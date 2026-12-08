/**
 * reports-v2.ts — API REST para Relatórios IA v2
 *
 * Retorna StoredReport[] com a shape exata que o frontend insight-navigator espera.
 * Também suporta sub-actions: coverage, trend, themes, pending.
 * Se o banco ainda não tiver relatórios compilados para o tenant mas houver dados
 * operacionais/comerciais reais, compila automaticamente o histórico inicial.
 *
 * REGRA: tenantId obrigatório em TODAS as queries.
 */

import { createFileRoute } from "@tanstack/react-router";
import { db } from "../../../db";
import {
  aiReports,
  aiReportVersions,
  aiReportFeedback,
  conversations,
  crmDeals,
} from "../../../db/schema";
import { eq, desc, and } from "drizzle-orm";
import { requireSession } from "../../../lib/auth-session";
import {
  buildStoredReport,
  REPORT_BUILDER_VERSION,
  type ReportScopeFilter,
} from "../../../lib/report-builder";
import { resolveGestaoScope } from "../../../lib/gestao-scope";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function getWeekString(d: Date) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function getBrtDateString(date: Date): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(date);
}

function isBrtWeekend(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const dow = new Date(`${dateStr}T12:00:00.000-03:00`).getUTCDay();
  return dow === 0 || dow === 6;
}

export function reportRowNeedsHeal(
  row: { stage?: string | null; reportData?: unknown; period?: string | null; type?: string | null },
  scopeKey: string,
  expectedProfile: string,
  expectedPipelineIds?: string[],
): boolean {
  if (scopeKey === "all") return false;
  if (row.stage !== "rascunho") return false;
  const data = (row.reportData as Record<string, any>) || {};
  const builderVer = Number(data?.builderVersion ?? 0);
  const vol = Number(data?.kpis?.volume ?? 0);
  const prof = data?.reportProfile as string | undefined;
  if (builderVer < REPORT_BUILDER_VERSION) return true;
  if (vol === 0) return true;
  if (prof !== expectedProfile) return true;
  if (Array.isArray(expectedPipelineIds)) {
    const actualKey = Array.isArray(data?.linkedPipelineIds)
      ? [...data.linkedPipelineIds].sort().join(",")
      : "";
    const expectedKey = [...expectedPipelineIds].sort().join(",");
    if (actualKey !== expectedKey) return true;
  }
  return false;
}

// Evita reexecutar auto-cura de rascunhos no mesmo escopo/perfil/dia em toda requisição
const ensuredScopeKeysToday = new Set<string>();

/**
 * Compila automaticamente relatórios reais dos últimos dias úteis/ativos e semana atual
 * quando o tenant possui operação ativa (conversas ou negociações CRM) mas
 * ainda não tem registros em ai_reports.
 *
 * Também auto-corrige rascunhos automáticos escopados que tenham ficado zerados
 * (bug histórico anterior em lastMessageTime / conv-rdc-* finalizados) ou com perfil
 * operacional desatualizado (ex.: Pós-Venda/Suporte gerado antes do perfil pos_venda)
 * e remove rascunhos vazios de fim de semana (sábado/domingo sem expediente).
 */
async function ensureRealReportsCompiled(
  tenantId: string,
  scope?: ReportScopeFilter | null,
): Promise<void> {
  const scopeKey = scope?.scopeKey || "all";
  const scopeLabel = scopeKey !== "all" ? (scope?.scopeLabel ?? null) : null;
  const scopeSectorIds = scopeKey !== "all" && Array.isArray(scope?.sectorIds) ? scope.sectorIds : [];
  const expectedProfile = scope?.reportProfile ?? "comercial";
  const expectedPipelineIds = Array.isArray(scope?.pipelineIds)
    ? [...scope.pipelineIds].sort()
    : [];
  const now = new Date();
  const todayBrt = getBrtDateString(now);
  const memoKey = `${tenantId}|${scopeKey}|${expectedProfile}|p:${expectedPipelineIds.join(",")}|v${REPORT_BUILDER_VERSION}|${todayBrt}`;
  if (ensuredScopeKeysToday.has(memoKey)) return;

  let healedCount = 0;
  let createdCount = 0;
  let deletedWeekendCount = 0;

  try {
    const [hasConv] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.tenantId, tenantId))
      .limit(1);

    const [hasDeal] = await db
      .select({ id: crmDeals.id })
      .from(crmDeals)
      .where(eq(crmDeals.tenantId, tenantId))
      .limit(1);

    if (!hasConv && !hasDeal) return;

    // 1. Limpa rascunhos vazios de fim de semana ou antigos desatualizados que já existam no escopo
    if (scopeKey !== "all") {
      const existingAllScoped = await db
        .select()
        .from(aiReports)
        .where(and(eq(aiReports.tenantId, tenantId), eq(aiReports.scopeKey, scopeKey)));

      for (const row of existingAllScoped) {
        if (!reportRowNeedsHeal(row, scopeKey, expectedProfile, expectedPipelineIds)) continue;
        const weekend = row.type === "daily" && isBrtWeekend(row.period);
        const anchor =
          row.type === "daily" && /^\d{4}-\d{2}-\d{2}$/.test(row.period)
            ? new Date(`${row.period}T18:00:00.000-03:00`)
            : now;

        const { storedReport, markdown } = await buildStoredReport(
          tenantId,
          row.type === "weekly" ? "weekly" : "daily",
          row.period,
          anchor,
          { skipAi: true, scope },
        );

        if (weekend && storedReport.kpis.volume === 0) {
          await db
            .delete(aiReportVersions)
            .where(
              and(
                eq(aiReportVersions.tenantId, tenantId),
                eq(aiReportVersions.reportId, row.id),
              ),
            );
          await db
            .delete(aiReports)
            .where(and(eq(aiReports.tenantId, tenantId), eq(aiReports.id, row.id)));
          deletedWeekendCount++;
          continue;
        }

        const targetVersion = row.currentVersion || "v1";
        const healedData = {
          ...storedReport,
          id: row.id,
          currentVersion: targetVersion,
          stage: "rascunho" as const,
        };

        await db
          .update(aiReports)
          .set({
            scopeLabel,
            scopeSectorIds,
            reportMarkdown: markdown,
            reportData: healedData as any,
            headline: healedData.headline,
            summary: healedData.summary,
            confidence: healedData.confidence,
          })
          .where(and(eq(aiReports.tenantId, tenantId), eq(aiReports.id, row.id)));

        await db
          .update(aiReportVersions)
          .set({ reportData: healedData as any })
          .where(
            and(
              eq(aiReportVersions.tenantId, tenantId),
              eq(aiReportVersions.reportId, row.id),
              eq(aiReportVersions.version, targetVersion),
            ),
          );
        healedCount++;
      }
    }

    // 2. Garante compilação dos últimos dias úteis/ativos sem gerar rascunho vazio em fim de semana
    const targetActiveDays = scopeKey === "all" ? 7 : 4;
    const maxLookbackDays = scopeKey === "all" ? 10 : 9;
    let activeDaysReady = 0;

    for (let i = 0; i < maxLookbackDays && activeDaysReady < targetActiveDays; i++) {
      const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const dateStr = getBrtDateString(d);
      const weekend = isBrtWeekend(dateStr);

      const existing = await db.query.aiReports.findFirst({
        where: and(
          eq(aiReports.tenantId, tenantId),
          eq(aiReports.type, "daily"),
          eq(aiReports.period, dateStr),
          eq(aiReports.scopeKey, scopeKey),
        ),
      });

      if (existing) {
        const existingVol = Number((existing.reportData as any)?.kpis?.volume ?? 0);
        if (!weekend || existingVol > 0) activeDaysReady++;
        continue;
      }

      const anchor = new Date(`${dateStr}T18:00:00.000-03:00`);
      const { storedReport, markdown } = await buildStoredReport(
        tenantId,
        "daily",
        dateStr,
        anchor,
        { skipAi: true, scope },
      );

      if (weekend && storedReport.kpis.volume === 0) {
        continue;
      }

      await db
        .insert(aiReports)
        .values({
          id: storedReport.id,
          tenantId,
          type: "daily",
          period: dateStr,
          scopeKey,
          scopeLabel,
          scopeSectorIds,
          reportMarkdown: markdown,
          reportData: storedReport as any,
          stage: "rascunho",
          currentVersion: "v1",
          headline: storedReport.headline,
          summary: storedReport.summary,
          confidence: storedReport.confidence,
          generatedAt: anchor,
        })
        .onConflictDoNothing();

      await db
        .insert(aiReportVersions)
        .values({
          id: `rev-init-${storedReport.id}-v1`,
          reportId: storedReport.id,
          tenantId,
          version: "v1",
          createdAt: storedReport.versions[0]?.createdAt ?? storedReport.syncedAt,
          author: storedReport.versions[0]?.author ?? "IA Executiva",
          note: "Primeira síntese automática do ciclo.",
          stage: "rascunho",
          reportData: storedReport as any,
        })
        .onConflictDoNothing();

      createdCount++;
      activeDaysReady++;
    }

    // 3. Garante o consolidado semanal da semana atual
    const weekStr = getWeekString(now);
    const existingWeekly = await db.query.aiReports.findFirst({
      where: and(
        eq(aiReports.tenantId, tenantId),
        eq(aiReports.type, "weekly"),
        eq(aiReports.period, weekStr),
        eq(aiReports.scopeKey, scopeKey),
      ),
    });

    if (!existingWeekly) {
      const { storedReport, markdown } = await buildStoredReport(
        tenantId,
        "weekly",
        weekStr,
        now,
        { skipAi: true, scope },
      );

      await db
        .insert(aiReports)
        .values({
          id: storedReport.id,
          tenantId,
          type: "weekly",
          period: weekStr,
          scopeKey,
          scopeLabel,
          scopeSectorIds,
          reportMarkdown: markdown,
          reportData: storedReport as any,
          stage: "rascunho",
          currentVersion: "v1",
          headline: storedReport.headline,
          summary: storedReport.summary,
          confidence: storedReport.confidence,
          generatedAt: now,
        })
        .onConflictDoNothing();

      await db
        .insert(aiReportVersions)
        .values({
          id: `rev-init-${storedReport.id}-v1`,
          reportId: storedReport.id,
          tenantId,
          version: "v1",
          createdAt: storedReport.versions[0]?.createdAt ?? storedReport.syncedAt,
          author: storedReport.versions[0]?.author ?? "IA Executiva",
          note: "Consolidado semanal compilado automaticamente.",
          stage: "rascunho",
          reportData: storedReport as any,
        })
        .onConflictDoNothing();
      createdCount++;
    }

    if (ensuredScopeKeysToday.size > 500) {
      ensuredScopeKeysToday.clear();
    }
    ensuredScopeKeysToday.add(memoKey);

    if (healedCount > 0 || createdCount > 0 || deletedWeekendCount > 0) {
      console.log(
        `[gestao/reports-v2] Compile/heal ok: tenant=${tenantId} scope=${scopeKey} profile=${expectedProfile} healed=${healedCount} created=${createdCount} deletedEmptyWeekends=${deletedWeekendCount}`,
      );
    }
  } catch (err: any) {
    console.warn("[gestao/reports-v2] Aviso ao compilar relatórios iniciais:", err?.message);
  }
}

export const Route = createFileRoute("/api/gestao/reports-v2")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: corsHeaders }),

      GET: async ({ request }) => {
        const auth = await requireSession(request);
        if ("response" in auth) return auth.response;
        const { session } = auth;
        const tenantId = session.tenantId;

        const canAccess =
          session.permissions?.views?.analytics === true &&
          session.permissions?.analytics?.canAccessAiReports === true;
        if (!canAccess) {
          return new Response(
            JSON.stringify({
              error: "Permissão insuficiente para acessar relatórios de IA.",
              code: "FORBIDDEN",
            }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        const url = new URL(request.url);
        const queryTenantId = url.searchParams.get("tenantId");
        if (queryTenantId && queryTenantId !== tenantId) {
          return new Response(
            JSON.stringify({ error: "Acesso negado ao tenant especificado.", code: "FORBIDDEN" }),
            { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } },
          );
        }

        const action = url.searchParams.get("action");

        try {
          const gestaoScope = await resolveGestaoScope(session, url.searchParams);
          const targetScopeKey = gestaoScope.scopeKey || "all";
          const reportScope: ReportScopeFilter | null =
            targetScopeKey !== "all"
              ? {
                  scopeKey: targetScopeKey,
                  scopeLabel: gestaoScope.scopeLabel,
                  sectorIds: gestaoScope.selectedSectorIds,
                  operatorIds: gestaoScope.effectiveOperatorIds
                    ? Array.from(gestaoScope.effectiveOperatorIds)
                    : [],
                  pipelineIds: gestaoScope.linkedPipelineIds,
                  includeUnassigned: gestaoScope.includeUnassigned,
                  reportProfile: gestaoScope.scopeReportProfile,
                }
              : null;

          let baseReports = await db
            .select()
            .from(aiReports)
            .where(
              and(
                eq(aiReports.tenantId, tenantId),
                eq(aiReports.scopeKey, targetScopeKey),
              ),
            )
            .orderBy(desc(aiReports.period), desc(aiReports.generatedAt))
            .limit(200);

          const expectedProfile = reportScope?.reportProfile ?? "comercial";
          const expectedPipelineIds = reportScope?.pipelineIds ?? [];
          const needsHealOrCompile =
            baseReports.length === 0 ||
            baseReports.some((r) =>
              reportRowNeedsHeal(r, targetScopeKey, expectedProfile, expectedPipelineIds),
            );

          if (needsHealOrCompile) {
            await ensureRealReportsCompiled(tenantId, reportScope);
            baseReports = await db
              .select()
              .from(aiReports)
              .where(
                and(
                  eq(aiReports.tenantId, tenantId),
                  eq(aiReports.scopeKey, targetScopeKey),
                ),
              )
              .orderBy(desc(aiReports.period), desc(aiReports.generatedAt))
              .limit(200);
          }

          // Deduplica por (type, period) caso existam seeds antigos com IDs duplicados
          const seenKeys = new Set<string>();
          baseReports = baseReports.filter((r) => {
            const key = `${r.type}:${r.period}`;
            if (seenKeys.has(key)) return false;
            seenKeys.add(key);
            return true;
          });

          // ─── COVERAGE ──────────────────────────────────────────────────
          if (action === "coverage") {
            const rows = baseReports;
            const total = rows.length;
            const daily = rows.filter((r) => r.type === "daily").length;
            const weekly = rows.filter((r) => r.type === "weekly").length;
            const sent = rows.filter((r) => r.stage === "enviado").length;

            const pad = (n: number) => String(n).padStart(2, "0");
            const fmtBr = (d: Date | null) => {
              if (!d) return "—";
              return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
            };

            return json({
              days: daily,
              total,
              daily,
              weekly,
              firstDate: fmtBr(rows.length > 0 ? rows[rows.length - 1].generatedAt : null),
              lastDate: fmtBr(rows.length > 0 ? rows[0].generatedAt : null),
              sent,
            });
          }

          // ─── PENDING ───────────────────────────────────────────────────
          if (action === "pending") {
            const pending = baseReports.filter((r) => r.stage !== "enviado");
            const results = pending.map((row) => row.reportData ?? minimalReport(row));
            return json(results);
          }

          // ─── DEFAULT: GET ALL REPORTS ───────────────────────────────────
          if (baseReports.length === 0) {
            return json([]);
          }

          const allVersions = await db
            .select()
            .from(aiReportVersions)
            .where(eq(aiReportVersions.tenantId, tenantId));

          const allFeedback = await db
            .select()
            .from(aiReportFeedback)
            .where(eq(aiReportFeedback.tenantId, tenantId));

          const enrichedReports = baseReports.map((row) => {
            const base = (row.reportData as any) ?? minimalReport(row);

            // Deduplica versões por label ("v1", "v2"...) mantendo a mais recente
            const rawVersions = allVersions.filter((v) => v.reportId === row.id);
            const byVersionName = new Map<string, any>();
            for (const v of rawVersions) {
              byVersionName.set(v.version, {
                version: v.version,
                createdAt: v.createdAt,
                author: v.author,
                note: v.note,
                stage: v.stage,
                reportData: v.reportData ?? null,
              });
            }
            const reportVersions = [...byVersionName.values()];

            const reportFeedbacks = allFeedback.filter((f) => f.reportId === row.id);
            const feedbackSummary = {
              up: reportFeedbacks.filter((f) => f.vote === "up").length,
              down: reportFeedbacks.filter((f) => f.vote === "down").length,
              comments: reportFeedbacks.filter((f) => f.comment && f.comment.trim() !== "").length,
            };

            const userFeedbackEntries = reportFeedbacks.map((f) => ({
              version: f.version,
              sectionId: f.sectionId,
              vote: (f.vote === "up" || f.vote === "down" ? f.vote : null) as "up" | "down" | null,
              comment: f.comment ?? "",
            }));

            return {
              ...base,
              id: row.id,
              scopeKey: row.scopeKey ?? "all",
              scopeLabel: row.scopeLabel ?? base.scopeLabel ?? null,
              stage: row.stage,
              currentVersion: row.currentVersion,
              versions: reportVersions.length > 0 ? reportVersions : (base.versions ?? []),
              feedbackSummary,
              userFeedback: userFeedbackEntries,
            };
          });

          return json(enrichedReports);
        } catch (e: any) {
          console.error("[gestao/reports-v2] Erro GET:", e);
          return json({ error: "Erro interno", details: e.message }, 500);
        }
      },
    },
  },
});

function minimalReport(row: any) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = row.generatedAt ?? new Date();
  return {
    id: row.id,
    kind: row.type === "weekly" ? "Semanal" : "Diário",
    code: row.period,
    date: row.period,
    period: row.period,
    generatedAt: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`,
    syncedAt: `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    confidence: row.confidence ?? 85,
    headline: row.headline ?? "Relatório do período",
    summary: row.summary ?? "",
    metrics: [],
    sentiment: [],
    volumeSeries: [],
    highlights: [],
    gaps: [],
    actions: [],
    sources: [],
    stage: row.stage ?? "rascunho",
    currentVersion: row.currentVersion ?? "v1",
    versions: [],
    review: [],
    themes: [],
    kpis: { volume: 0, sla: 100, frt: 0, qa: 8, satisfied: 85 },
    feedbackSummary: { up: 0, down: 0, comments: 0 },
    userFeedback: [],
  };
}
