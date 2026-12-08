/**
 * /api/gestao/missing-parts
 * ─────────────────────────────────────────────────────────────────────────────
 * Monitoramento de Peças & Insumos Faltantes (Demanda Não Atendida em Pronta Entrega).
 *
 * - GET: ranking consolidado das peças/insumos mais pedidas sem estoque,
 *   comparação macro vs. período anterior, lista de ocorrências com citação literal
 *   e suporte a download direto `?format=csv` ou `?format=xlsx` para Compras.
 * - PATCH: atualiza status de tratativa ('open' | 'sent_to_purchasing' | 'restocked' | 'false_positive')
 *   com nota opcional, preservando isolamento por tenantId e escopo do gestor.
 */

import { createFileRoute } from "@tanstack/react-router";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import * as XLSX from "xlsx";
import { db } from "../../../db";
import { aiMissingPartsSignals, conversations, operators, sectors } from "../../../db/schema";
import { requireSession, type AuthSessionContext } from "../../../lib/auth-session";
import { conversationReadCondition } from "../../../lib/access-control/conversation-access";
import { resolveGestaoScope, serializeGestaoScopeMeta } from "../../../lib/gestao-scope";
import { computeSafeDeltaPct, resolveGestaoPeriod } from "../../../lib/gestao-period";
import {
  getGestaoResponseCache,
  invalidateAllGestaoCachesForTenant,
} from "../../../lib/gestao-response-cache";
import {
  buildMissingPartUniqueModelMap,
  pickPreferredPartDisplayName,
  resolveMissingPartGroupKey,
} from "../../../lib/recurrence-taxonomy";

const missingPartsCache = getGestaoResponseCache<string>("gestao:missing-parts", {
  ttlMs: 20_000,
  staleWindowMs: 60_000,
  maxEntries: 80,
});

const VALID_STATUSES = new Set(["open", "sent_to_purchasing", "restocked", "false_positive"]);

const STATUS_LABELS_PT: Record<string, string> = {
  open: "Pendente",
  sent_to_purchasing: "Enviado a Compras",
  restocked: "Estoque Reposto",
  false_positive: "Falso Positivo",
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extraHeaders },
  });
}

function canAccessMissingParts(session: AuthSessionContext): boolean {
  if (session?.operator?.role === "admin") return true;
  if (session?.permissions?.views?.analytics === true) {
    const a = session.permissions.analytics || {};
    if (
      a.canAccessPerformance === true ||
      a.canAccessOverview === true ||
      a.canAccessAiReports === true ||
      a.canAccessQuality === true
    ) {
      return true;
    }
  }
  if (
    session?.permissions?.views?.monitor === true &&
    session?.permissions?.monitor?.canAccessAudits === true
  ) {
    return true;
  }
  return false;
}

function csvEscape(value: string | number | null | undefined): string {
  const str = String(value ?? "").replace(/\r?\n/g, " ");
  if (/[",;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const Route = createFileRoute("/api/gestao/missing-parts")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canAccessMissingParts(session)) {
          return json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return json({ error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" }, 403);
        }

        const rawPeriod = url.searchParams.get("period") || "30d";
        const statusFilter = (url.searchParams.get("status") || "active").trim().toLowerCase();
        const search = (url.searchParams.get("search") || "").trim().toLowerCase();
        const format = (url.searchParams.get("format") || "").trim().toLowerCase();
        const bypassCache =
          format === "csv" ||
          format === "xlsx" ||
          url.searchParams.get("fresh") === "1" ||
          url.searchParams.get("refresh") === "1";

        try {
          const gestaoScope = await resolveGestaoScope(session, url.searchParams);
          const period = resolveGestaoPeriod(rawPeriod);
          const readScope = conversationReadCondition(session);

          const computePayload = async () => {
            const scopedOpIds = gestaoScope.effectiveOperatorIds
              ? Array.from(gestaoScope.effectiveOperatorIds)
              : null;

            const buildScopeCond = () => {
              if (gestaoScope.requestedOperatorId) {
                return eq(aiMissingPartsSignals.operatorId, gestaoScope.requestedOperatorId);
              }
              if (gestaoScope.isFiltered) {
                const branches: Array<SQL | undefined> = [];
                if (scopedOpIds && scopedOpIds.length > 0) {
                  branches.push(inArray(aiMissingPartsSignals.operatorId, scopedOpIds));
                }
                if (gestaoScope.selectedSectorIds.length > 0) {
                  branches.push(
                    inArray(aiMissingPartsSignals.sectorId, gestaoScope.selectedSectorIds),
                  );
                }
                if (gestaoScope.includeUnassigned) {
                  branches.push(
                    and(
                      isNull(aiMissingPartsSignals.operatorId),
                      isNull(aiMissingPartsSignals.sectorId),
                    ),
                  );
                }
                return branches.length > 0 ? or(...branches) : sql`FALSE`;
              }
              return undefined;
            };

            const scopeCond = buildScopeCond();
            const convJoinCond = and(
              eq(conversations.id, aiMissingPartsSignals.conversationId),
              eq(conversations.tenantId, tenantId),
              readScope,
            );

            const fetchWindow = async (start: Date, end: Date) =>
              db
                .select({
                  id: aiMissingPartsSignals.id,
                  conversationId: aiMissingPartsSignals.conversationId,
                  auditId: aiMissingPartsSignals.auditId,
                  operatorId: aiMissingPartsSignals.operatorId,
                  sectorId: aiMissingPartsSignals.sectorId,
                  contactId: aiMissingPartsSignals.contactId,
                  contactName: aiMissingPartsSignals.contactName,
                  partNameRaw: aiMissingPartsSignals.partNameRaw,
                  partNameNormalized: aiMissingPartsSignals.partNameNormalized,
                  partType: aiMissingPartsSignals.partType,
                  machineModel: aiMissingPartsSignals.machineModel,
                  evidenceQuote: aiMissingPartsSignals.evidenceQuote,
                  confidence: aiMissingPartsSignals.confidence,
                  status: aiMissingPartsSignals.status,
                  statusNote: aiMissingPartsSignals.statusNote,
                  statusUpdatedAt: aiMissingPartsSignals.statusUpdatedAt,
                  detectedAt: aiMissingPartsSignals.detectedAt,
                })
                .from(aiMissingPartsSignals)
                .innerJoin(conversations, convJoinCond)
                .where(
                  and(
                    eq(aiMissingPartsSignals.tenantId, tenantId),
                    scopeCond,
                    gte(aiMissingPartsSignals.detectedAt, start),
                    lte(aiMissingPartsSignals.detectedAt, end),
                  ),
                )
                .orderBy(desc(aiMissingPartsSignals.detectedAt));

            const [curRows, prevRows, allOperators, allSectors] = await Promise.all([
              fetchWindow(period.currentStart, period.currentEnd),
              period.previousStart && period.previousEnd
                ? fetchWindow(period.previousStart, period.previousEnd)
                : Promise.resolve([]),
              db
                .select({ id: operators.id, name: operators.name })
                .from(operators)
                .where(eq(operators.tenantId, tenantId)),
              db
                .select({ id: sectors.id, name: sectors.name })
                .from(sectors)
                .where(eq(sectors.tenantId, tenantId)),
            ]);

            const opMap = new Map(allOperators.map((o) => [o.id, o.name]));
            const secMap = new Map(allSectors.map((s) => [s.id, s.name]));

            // Sinais válidos (excluindo falso positivo nos KPIs e ranking principal)
            const validCur = curRows.filter((r) => r.status !== "false_positive");
            const validPrev = prevRows.filter((r) => r.status !== "false_positive");

            const filteredRows = curRows.filter((r) => {
              if (statusFilter === "active" && r.status === "false_positive") return false;
              if (VALID_STATUSES.has(statusFilter) && r.status !== statusFilter) return false;
              if (search) {
                const hay = [
                  r.partNameRaw,
                  r.partNameNormalized,
                  r.machineModel || "",
                  r.contactName || "",
                  r.evidenceQuote || "",
                  r.operatorId ? opMap.get(r.operatorId) || "" : "",
                ]
                  .join(" ")
                  .toLowerCase();
                if (!hay.includes(search)) return false;
              }
              return true;
            });

            // Agrupamento consolidado por peça específica + modelo (unifica null quando há 1 modelo único)
            const uniqueModelMap = buildMissingPartUniqueModelMap([...validCur, ...validPrev]);
            const prevGroupCounts = new Map<string, number>();
            for (const r of validPrev) {
              const { groupKey: gKey } = resolveMissingPartGroupKey(
                r.partNameNormalized,
                r.machineModel,
                uniqueModelMap,
              );
              prevGroupCounts.set(gKey, (prevGroupCounts.get(gKey) ?? 0) + 1);
            }

            const groupMap = new Map<
              string,
              {
                key: string;
                partNameDisplay: string;
                partNameNormalized: string;
                partType: string;
                machineModel: string | null;
                count: number;
                openCount: number;
                sentToPurchasingCount: number;
                restockedCount: number;
                distinctContacts: Set<string>;
                operators: Set<string>;
                latestDetectedAt: Date;
                sampleQuote: string;
                signalIds: string[];
              }
            >();

            for (const r of validCur) {
              if (search) {
                const hay =
                  `${r.partNameRaw} ${r.machineModel || ""} ${r.contactName || ""}`.toLowerCase();
                if (!hay.includes(search)) continue;
              }
              const { groupKey: gKey, effectiveMachineModel } = resolveMissingPartGroupKey(
                r.partNameNormalized,
                r.machineModel,
                uniqueModelMap,
              );
              const existing = groupMap.get(gKey);
              const contactKey = r.contactId || r.contactName || r.conversationId;
              const opName = r.operatorId ? opMap.get(r.operatorId) || "Operador" : "Sem operador";
              if (existing) {
                existing.count++;
                existing.partNameDisplay = pickPreferredPartDisplayName(
                  existing.partNameDisplay,
                  r.partNameRaw,
                );
                if (!existing.machineModel && effectiveMachineModel) {
                  existing.machineModel = effectiveMachineModel;
                }
                if (r.status === "open") existing.openCount++;
                else if (r.status === "sent_to_purchasing") existing.sentToPurchasingCount++;
                else if (r.status === "restocked") existing.restockedCount++;
                existing.distinctContacts.add(contactKey);
                existing.operators.add(opName);
                existing.signalIds.push(r.id);
                if (r.detectedAt > existing.latestDetectedAt) {
                  existing.latestDetectedAt = r.detectedAt;
                  existing.sampleQuote = r.evidenceQuote;
                }
              } else {
                groupMap.set(gKey, {
                  key: gKey,
                  partNameDisplay: r.partNameRaw,
                  partNameNormalized: r.partNameNormalized,
                  partType: r.partType,
                  machineModel: effectiveMachineModel,
                  count: 1,
                  openCount: r.status === "open" ? 1 : 0,
                  sentToPurchasingCount: r.status === "sent_to_purchasing" ? 1 : 0,
                  restockedCount: r.status === "restocked" ? 1 : 0,
                  distinctContacts: new Set([contactKey]),
                  operators: new Set([opName]),
                  latestDetectedAt: r.detectedAt,
                  sampleQuote: r.evidenceQuote,
                  signalIds: [r.id],
                });
              }
            }

            const groupedRanking = Array.from(groupMap.values())
              .map((g) => {
                const prevCount = prevGroupCounts.get(g.key) ?? 0;
                const dominantStatus =
                  g.openCount > 0
                    ? "open"
                    : g.sentToPurchasingCount > 0
                      ? "sent_to_purchasing"
                      : "restocked";
                return {
                  key: g.key,
                  partNameDisplay: g.partNameDisplay,
                  partNameNormalized: g.partNameNormalized,
                  partType: g.partType,
                  machineModel: g.machineModel,
                  count: g.count,
                  prevCount,
                  delta: period.previousStart ? g.count - prevCount : null,
                  deltaPct: period.previousStart ? computeSafeDeltaPct(g.count, prevCount) : null,
                  distinctContactsCount: g.distinctContacts.size,
                  operators: Array.from(g.operators),
                  openCount: g.openCount,
                  sentToPurchasingCount: g.sentToPurchasingCount,
                  restockedCount: g.restockedCount,
                  dominantStatus,
                  latestDetectedAt: g.latestDetectedAt.toISOString(),
                  sampleQuote: g.sampleQuote,
                  signalIds: g.signalIds,
                };
              })
              .sort(
                (a, b) => b.count - a.count || b.distinctContactsCount - a.distinctContactsCount,
              );

            // Top máquina afetada por falta de peças
            const machineMissingCount = new Map<string, number>();
            for (const r of validCur) {
              if (!r.machineModel) continue;
              machineMissingCount.set(
                r.machineModel,
                (machineMissingCount.get(r.machineModel) ?? 0) + 1,
              );
            }
            const topAffectedMachine =
              Array.from(machineMissingCount.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

            const signals = filteredRows.slice(0, 120).map((r) => ({
              id: r.id,
              conversationId: r.conversationId,
              auditId: r.auditId,
              operatorId: r.operatorId,
              operatorName: r.operatorId ? (opMap.get(r.operatorId) ?? "Operador") : "Sem operador",
              sectorName:
                (r.sectorId ? secMap.get(r.sectorId) : null) ??
                (r.operatorId
                  ? gestaoScope.operatorSectorMap.get(r.operatorId)?.sectorName
                  : null) ??
                "Sem setor",
              contactName: r.contactName || "Cliente",
              partNameRaw: r.partNameRaw,
              partNameNormalized: r.partNameNormalized,
              partType: r.partType,
              machineModel: r.machineModel,
              evidenceQuote: r.evidenceQuote,
              confidence: r.confidence,
              status: r.status,
              statusNote: r.statusNote,
              statusUpdatedAt: r.statusUpdatedAt ? r.statusUpdatedAt.toISOString() : null,
              detectedAt: r.detectedAt.toISOString(),
            }));

            return {
              period: {
                periodKey: period.periodKey,
                currentLabel: period.currentLabel,
                previousLabel: period.previousLabel,
                comparisonBadge: period.comparisonBadge,
              },
              scopeMeta: serializeGestaoScopeMeta(gestaoScope),
              kpis: {
                totalSignals: validCur.length,
                prevTotalSignals: validPrev.length,
                deltaPct: period.previousStart
                  ? computeSafeDeltaPct(validCur.length, validPrev.length)
                  : null,
                distinctParts: new Set(validCur.map((r) => r.partNameNormalized)).size,
                openCount: validCur.filter((r) => r.status === "open").length,
                sentToPurchasingCount: validCur.filter((r) => r.status === "sent_to_purchasing")
                  .length,
                restockedCount: validCur.filter((r) => r.status === "restocked").length,
                falsePositiveCount: curRows.filter((r) => r.status === "false_positive").length,
                topAffectedMachine,
              },
              groupedRanking,
              signals,
            };
          };

          // Exportação CSV / Excel direta para o setor de Compras
          if (format === "csv" || format === "xlsx") {
            const data = await computePayload();
            const safeSlug = period.periodKey.replace(/[^a-zA-Z0-9_-]/g, "_");
            if (format === "csv") {
              const header = [
                "Peça / Insumo",
                "Tipo",
                "Máquina / Modelo",
                "Demandas (Período)",
                "Período Anterior",
                "Clientes Distintos",
                "Status",
                "Evidência Recente",
              ];
              const lines = [
                header.join(";"),
                ...data.groupedRanking.map((g) =>
                  [
                    csvEscape(g.partNameDisplay),
                    csvEscape(g.partType),
                    csvEscape(g.machineModel || "Não informada"),
                    g.count,
                    g.prevCount,
                    g.distinctContactsCount,
                    csvEscape(STATUS_LABELS_PT[g.dominantStatus] || g.dominantStatus),
                    csvEscape(g.sampleQuote),
                  ].join(";"),
                ),
              ];
              const bom = "\uFEFF";
              return new Response(bom + lines.join("\r\n"), {
                status: 200,
                headers: {
                  ...corsHeaders,
                  "Content-Type": "text/csv; charset=utf-8",
                  "Content-Disposition": `attachment; filename="pecas_faltantes_${safeSlug}.csv"`,
                },
              });
            }

            // XLSX com 2 abas: Ranking Consolidado + Ocorrências Detalhadas
            const wb = XLSX.utils.book_new();
            const rankingSheet = XLSX.utils.json_to_sheet(
              data.groupedRanking.map((g) => ({
                "Peça / Insumo": g.partNameDisplay,
                Tipo: g.partType,
                "Máquina / Modelo": g.machineModel || "Não informada",
                "Ocorrências (Atual)": g.count,
                "Ocorrências (Anterior)": g.prevCount,
                "Clientes Distintos": g.distinctContactsCount,
                Pendentes: g.openCount,
                "Em Compras": g.sentToPurchasingCount,
                Repostas: g.restockedCount,
                Operadores: g.operators.join(", "),
                "Trecho de Evidência": g.sampleQuote,
              })),
            );
            const detailSheet = XLSX.utils.json_to_sheet(
              data.signals.map((s) => ({
                Data: new Date(s.detectedAt).toLocaleString("pt-BR", {
                  timeZone: "America/Sao_Paulo",
                }),
                "Peça / Insumo": s.partNameRaw,
                Tipo: s.partType,
                "Máquina / Modelo": s.machineModel || "Não informada",
                Cliente: s.contactName,
                Operador: s.operatorName,
                Setor: s.sectorName,
                Status: STATUS_LABELS_PT[s.status] || s.status,
                Observação: s.statusNote || "",
                "Evidência Literal": s.evidenceQuote,
                "ID Conversa": s.conversationId,
              })),
            );
            XLSX.utils.book_append_sheet(wb, rankingSheet, "Ranking Peças Faltantes");
            XLSX.utils.book_append_sheet(wb, detailSheet, "Ocorrências Detalhadas");
            const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
            return new Response(new Uint8Array(buf), {
              status: 200,
              headers: {
                ...corsHeaders,
                "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "Content-Disposition": `attachment; filename="pecas_faltantes_${safeSlug}.xlsx"`,
              },
            });
          }

          const cacheKey = [
            gestaoScope.isLocked ? session.operator.id : "U",
            session.operator.role === "admin" ? "admin" : session.operator.id,
            gestaoScope.scopeKey,
            gestaoScope.requestedOperatorId ?? "all",
            period.periodKey,
            statusFilter,
            search || "nosrc",
          ].join("|");

          const { payload, status: cacheStatus } = await missingPartsCache.getOrCompute(
            tenantId,
            cacheKey,
            async () => JSON.stringify(await computePayload()),
            { bypassCache },
          );

          return new Response(payload, {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json",
              "X-Cache": cacheStatus,
            },
          });
        } catch (err: unknown) {
          console.error("[missing-parts] Erro:", err);
          return json(
            { error: "Não foi possível carregar o monitoramento de peças faltantes." },
            500,
          );
        }
      },

      PATCH: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        if (!canAccessMissingParts(session)) {
          return json({ error: "Permissão insuficiente.", code: "FORBIDDEN" }, 403);
        }

        try {
          const body = await request.json().catch(() => ({}));
          const status = String(body?.status || "").trim();
          if (!VALID_STATUSES.has(status)) {
            return json(
              {
                error:
                  "Status inválido. Use open, sent_to_purchasing, restocked ou false_positive.",
              },
              400,
            );
          }

          const ids: string[] = Array.isArray(body?.ids)
            ? body.ids.map(String).filter(Boolean)
            : body?.id
              ? [String(body.id)]
              : [];

          if (ids.length === 0) {
            return json({ error: "Informe ao menos um ID de sinal." }, 400);
          }

          const statusNote =
            typeof body?.statusNote === "string" ? body.statusNote.trim().slice(0, 300) : undefined;

          const updatePayload: Partial<typeof aiMissingPartsSignals.$inferInsert> = {
            status,
            statusUpdatedBy: session.operator.id,
            statusUpdatedAt: new Date(),
          };
          if (statusNote !== undefined) {
            updatePayload.statusNote = statusNote;
          }

          const updated = await db
            .update(aiMissingPartsSignals)
            .set(updatePayload)
            .where(
              and(
                eq(aiMissingPartsSignals.tenantId, tenantId),
                inArray(aiMissingPartsSignals.id, ids),
              ),
            )
            .returning({ id: aiMissingPartsSignals.id, status: aiMissingPartsSignals.status });

          invalidateAllGestaoCachesForTenant(tenantId);
          return json({ success: true, updatedCount: updated.length, updated });
        } catch (err: unknown) {
          console.error("[missing-parts] Erro no PATCH:", err);
          return json({ error: "Não foi possível atualizar o status da peça faltante." }, 500);
        }
      },
    },
  },
});
