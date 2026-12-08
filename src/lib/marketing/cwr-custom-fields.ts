import crypto from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { crmCustomFieldDefinitions, crmDealEvents, crmDeals, crmPipelines } from "../../db/schema";
import {
  resolveAuditOrigin,
  type AuditActorType,
  type AuditSourceChannel,
} from "../audit/audit-context";
import {
  diffCustomFieldValues,
  listCustomFields,
  normalizeCustomFieldDefinition,
  parseJsonArray,
  type CustomFieldDefinition,
} from "../crm/custom-fields";
import { CrmNotFoundError } from "../crm/crm-service";
import { runtimeSingleton } from "../runtime-singleton";
import {
  getMarketingAuditSettings,
  upsertMarketingAuditSettings,
} from "./marketing-audit-settings";

export const CWR_SEMI_PERSONNALITE_FIELD_NAME = "SEMI - PERSONNALITÉ";
export const CWR_MACHINE_INTEREST_FIELD_NAME = "MÁQUINA DE INTERESSE";

export const CWR_SEMI_PERSONNALITE_OPTIONS = [
  "Semi",
  "Personnalité",
  "Ambos",
  "Não se aplica / Indefinido",
] as const;

export type CwrMachineLineLabel = (typeof CWR_SEMI_PERSONNALITE_OPTIONS)[number];

const CANONICAL_SEMI_PERSONNALITE_OPTION_DEFS: ReadonlyArray<{
  id: string;
  label: CwrMachineLineLabel;
}> = [
  { id: "opt-cwr-semi", label: "Semi" },
  { id: "opt-cwr-personnalite", label: "Personnalité" },
  { id: "opt-cwr-ambos", label: "Ambos" },
  { id: "opt-cwr-nao-se-aplica", label: "Não se aplica / Indefinido" },
];

export interface CwrCustomFieldRefs {
  tenantId: string;
  cwrPipelineId: string | null;
  scopedPipelineIds: string[];
  semiPersonnaliteField: CustomFieldDefinition | null;
  machineInterestField: CustomFieldDefinition | null;
}

export interface DealCwrClassificationValues {
  semiPersonnalite: CwrMachineLineLabel | null;
  semiPersonnaliteOptionId: string | null;
  machineOfInterest: string | null;
}

export interface WriteDealCwrClassificationInput {
  semiPersonnalite?: CwrMachineLineLabel | string | null;
  machineOfInterest?: string | null;
}

export type CwrDbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type CwrDbExecutor = typeof db | CwrDbTransaction;

export interface WriteDealCwrClassificationOptions {
  ensureFields?: boolean;
  operatorId?: string | null;
  actorType?: AuditActorType;
  actorName?: string | null;
  sourceChannel?: AuditSourceChannel;
  origin?: string;
  reason?: string | null;
  tx?: CwrDbExecutor;
}

export interface WriteDealCwrClassificationResult {
  changed: boolean;
  dealId: string;
  before: DealCwrClassificationValues;
  after: DealCwrClassificationValues;
  customFields: Record<string, unknown>;
  diffs: ReturnType<typeof diffCustomFieldValues>;
  refs: CwrCustomFieldRefs;
}

const CACHE_TTL_MS = 30_000;
const cwrRefsCache = runtimeSingleton(
  "CwrCustomFieldRefsCache",
  () => new Map<string, { refs: CwrCustomFieldRefs; expiresAt: number }>(),
);

function normText(raw: unknown): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function invalidateCwrCustomFieldsCache(tenantId?: string): void {
  if (tenantId) {
    cwrRefsCache.delete(tenantId);
  } else {
    cwrRefsCache.clear();
  }
}

/**
 * Normaliza qualquer variação textual (IA, catálogo, formulário, edição humana)
 * para um dos 4 rótulos canônicos de `SEMI - PERSONNALITÉ`.
 */
export function normalizeCwrLineLabel(raw: unknown): CwrMachineLineLabel | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const exactMatch = CWR_SEMI_PERSONNALITE_OPTIONS.find(
    (opt) => opt.toLocaleLowerCase("pt-BR") === trimmed.toLocaleLowerCase("pt-BR"),
  );
  if (exactMatch) return exactMatch;

  const n = normText(trimmed);
  if (!n) return null;

  if (
    n === "ambos" ||
    n === "both" ||
    n === "misto" ||
    (n.includes("semi") && (n.includes("personnalit") || n.includes("personalit")))
  ) {
    return "Ambos";
  }

  if (
    n === "nao se aplica indefinido" ||
    n === "nao se aplica" ||
    n === "indefinido" ||
    n === "nao aplicavel" ||
    n === "n a" ||
    n === "na" ||
    n === "outro" ||
    n === "outros" ||
    n === "nenhum" ||
    n === "nenhuma"
  ) {
    return "Não se aplica / Indefinido";
  }

  if (
    n === "semi" ||
    n === "semi industrial" ||
    n === "semi automatica" ||
    n === "semi automatico" ||
    n === "semiautomatica" ||
    n === "semiautomatico" ||
    n === "maquinas" ||
    n === "funil maquinas"
  ) {
    return "Semi";
  }

  if (
    n === "personnalite" ||
    n === "personalite" ||
    n === "linha personnalite" ||
    n === "linha personalite" ||
    n === "funil personnalite" ||
    n === "funil personalite" ||
    n === "industrial" ||
    n === "automatica" ||
    n === "automatico"
  ) {
    return "Personnalité";
  }

  return null;
}

/**
 * Converte um rótulo canônico (ou variação/ID) para o `option.id` salvo no campo `SEMI - PERSONNALITÉ`.
 */
export function mapLineLabelToOptionId(
  field: CustomFieldDefinition | null | undefined,
  label: CwrMachineLineLabel | string | null | undefined,
): string | null {
  if (!field || !label) return null;
  const raw = String(label).trim();
  if (!raw) return null;

  const options = parseJsonArray<{ id: string; label: string }>(field.options);
  if (options.length === 0) return null;

  // 1. Se já veio como ID exato de opção válida
  const exactById = options.find((o) => o.id === raw);
  if (exactById) return exactById.id;

  // 2. Match pelo rótulo normalizado canônico
  const canonical = normalizeCwrLineLabel(raw);
  if (canonical) {
    const byCanonical = options.find(
      (o) =>
        normalizeCwrLineLabel(o.label) === canonical || normText(o.label) === normText(canonical),
    );
    if (byCanonical) return byCanonical.id;
  }

  // 3. Fallback por igualdade normalizada simples
  const rawNorm = normText(raw);
  const byNorm = options.find((o) => normText(o.label) === rawNorm);
  return byNorm?.id ?? null;
}

/**
 * Converte o valor armazenado em `crm_deals.custom_fields[fieldId]` (ID da opção ou texto legado)
 * de volta para o rótulo canônico `CwrMachineLineLabel`.
 */
export function mapOptionIdToLineLabel(
  field: CustomFieldDefinition | null | undefined,
  value: unknown,
): CwrMachineLineLabel | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();

  if (field) {
    const options = parseJsonArray<{ id: string; label: string }>(field.options);
    const matched = options.find((o) => o.id === raw);
    if (matched) {
      return normalizeCwrLineLabel(matched.label);
    }
  }

  return normalizeCwrLineLabel(raw);
}

function isSemiPersonnaliteFieldName(name: string): boolean {
  const n = normText(name);
  return n.includes("semi") && (n.includes("personnalit") || n.includes("personalit"));
}

function isMachineInterestFieldName(name: string): boolean {
  const n = normText(name);
  return (
    n === "maquina de interesse" ||
    n === "maquina interesse" ||
    (n.includes("maquina") && n.includes("interesse"))
  );
}

/**
 * Determina se o nome de um funil pertence ao escopo comercial elegível para classificação
 * `SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE` (exclui explicitamente Peças, Suporte/AT,
 * Pós-Venda, Financeiro, Externo, Teste, Arquivo e Histórico).
 */
export function isCommercialCwrPipelineName(name: string | null | undefined): boolean {
  const n = normText(name);
  if (!n) return false;
  if (
    n.includes("teste") ||
    n.includes("arquivo") ||
    n.includes("historico") ||
    n.includes("peca") ||
    n.includes("suporte") ||
    n.includes("assistencia") ||
    n.includes("pos venda") ||
    n.includes("posvenda") ||
    n.includes("financeiro") ||
    n.includes("externo")
  ) {
    return false;
  }
  return (
    n.includes("cwr") ||
    n.includes("war room") ||
    n.includes("maquina") ||
    n.includes("personnalit") ||
    n.includes("personalit") ||
    n.includes("projeto") ||
    n.includes("sdr")
  );
}

/**
 * Verifica se o `pipelineId` ATUAL de um card pertence aos funis comerciais elegíveis
 * para classificação CWR (`FUNIL CWR`, `FUNIL MÁQUINAS`, `FUNIL PERSONNALITÉ`, `FUNIL PROJETOS`, `FUNIL SDR`).
 * Nunca permite classificar cards atualmente em Peças, Suporte Técnico, Financeiro, Externo ou Teste.
 */
export function isCommercialClassificationPipeline(
  pipelineId: string | null | undefined,
  refs: Pick<CwrCustomFieldRefs, "cwrPipelineId" | "scopedPipelineIds">,
): boolean {
  const cleanId = typeof pipelineId === "string" ? pipelineId.trim() : "";
  if (!cleanId) return false;
  if (Array.isArray(refs.scopedPipelineIds) && refs.scopedPipelineIds.length > 0) {
    return refs.scopedPipelineIds.includes(cleanId) || refs.cwrPipelineId === cleanId;
  }
  return Boolean(refs.cwrPipelineId && refs.cwrPipelineId === cleanId);
}

async function discoverTenantCommercialPipelines(
  tenantId: string,
  executor: Pick<typeof db, "select">,
): Promise<{ cwrPipelineId: string | null; scopedPipelineIds: string[] }> {
  const pipelines = await executor
    .select({ id: crmPipelines.id, name: crmPipelines.name })
    .from(crmPipelines)
    .where(eq(crmPipelines.tenantId, tenantId))
    .orderBy(asc(crmPipelines.orderIndex), asc(crmPipelines.createdAt));

  const cwrPipeline =
    pipelines.find((p) => normText(p.name) === "funil cwr") ||
    pipelines.find((p) => {
      const n = normText(p.name);
      return (
        (n.includes("cwr") || n.includes("war room")) &&
        !n.includes("teste") &&
        !n.includes("arquivo")
      );
    }) ||
    null;

  const scopedSet = new Set<string>();
  if (cwrPipeline) scopedSet.add(cwrPipeline.id);

  for (const p of pipelines) {
    if (isCommercialCwrPipelineName(p.name)) {
      scopedSet.add(p.id);
    }
  }

  return {
    cwrPipelineId: cwrPipeline?.id ?? null,
    scopedPipelineIds: Array.from(scopedSet),
  };
}

/**
 * Consulta read-only (com cache curto por tenant) das definições de campos personalizados
 * `SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE` e dos funis comerciais do tenant.
 * Não cria registros no banco.
 */
export async function resolveCwrCustomFieldRefs(
  tenantId: string,
  options?: { executor?: Pick<typeof db, "select">; skipCache?: boolean },
): Promise<CwrCustomFieldRefs> {
  const cleanTenant = tenantId.trim();
  const executor = options?.executor ?? db;
  const canUseCache = !options?.skipCache && executor === db;

  if (canUseCache) {
    const cached = cwrRefsCache.get(cleanTenant);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.refs;
    }
  }

  const [settings, dealFields, pipelineDiscovery] = await Promise.all([
    getMarketingAuditSettings(cleanTenant, executor),
    listCustomFields(cleanTenant, "deal", executor, { status: "active" }),
    discoverTenantCommercialPipelines(cleanTenant, executor),
  ]);

  const semiPersonnaliteField =
    (settings.semiPersonnaliteFieldId
      ? dealFields.find((f) => f.id === settings.semiPersonnaliteFieldId) || null
      : null) ||
    dealFields.find((f) => isSemiPersonnaliteFieldName(f.name)) ||
    null;

  const machineInterestField =
    (settings.machineInterestFieldId
      ? dealFields.find((f) => f.id === settings.machineInterestFieldId) || null
      : null) ||
    dealFields.find((f) => isMachineInterestFieldName(f.name)) ||
    null;

  const refs: CwrCustomFieldRefs = {
    tenantId: cleanTenant,
    cwrPipelineId: settings.cwrPipelineId || pipelineDiscovery.cwrPipelineId,
    scopedPipelineIds: pipelineDiscovery.scopedPipelineIds,
    semiPersonnaliteField,
    machineInterestField,
  };

  if (canUseCache) {
    cwrRefsCache.set(cleanTenant, { refs, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  return refs;
}

/**
 * Garante idempotentemente a existência dos dois campos personalizados no CRM do tenant:
 * - `SEMI - PERSONNALITÉ` (`single`, 4 opções canônicas)
 * - `MÁQUINA DE INTERESSE` (`text`)
 * Escopados dinamicamente ao `FUNIL CWR` + funis comerciais irmãos (resolvidos por nome dentro do tenant),
 * salvando os IDs resolvidos em `marketing_audit_settings` sem alterar `enabled`.
 */
export async function ensureCwrCustomFields(
  tenantId: string,
  options?: { operatorId?: string | null; executor?: CwrDbExecutor },
): Promise<CwrCustomFieldRefs> {
  const cleanTenant = tenantId.trim();
  if (!cleanTenant) {
    throw new Error("tenantId é obrigatório para garantir os campos personalizados CWR.");
  }

  const run = async (tx: CwrDbExecutor): Promise<CwrCustomFieldRefs> => {
    if (typeof tx.execute === "function") {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${cleanTenant}), hashtext('ensure_cwr_custom_fields'))`,
      );
    }

    const [settings, activeFields, pipelineDiscovery] = await Promise.all([
      getMarketingAuditSettings(cleanTenant, tx),
      listCustomFields(cleanTenant, "deal", tx, { status: "active" }),
      discoverTenantCommercialPipelines(cleanTenant, tx),
    ]);

    const cwrPipelineId = settings.cwrPipelineId || pipelineDiscovery.cwrPipelineId;
    const scopedPipelineIds = Array.from(
      new Set([...(cwrPipelineId ? [cwrPipelineId] : []), ...pipelineDiscovery.scopedPipelineIds]),
    );
    const shouldUseAllPipelines = scopedPipelineIds.length === 0;
    const now = new Date();
    const maxSortOrder = activeFields.reduce(
      (acc, f) => Math.max(acc, Number(f.sortOrder || 0)),
      0,
    );

    // 1. Campo SEMI - PERSONNALITÉ (single)
    let semiField =
      (settings.semiPersonnaliteFieldId
        ? activeFields.find((f) => f.id === settings.semiPersonnaliteFieldId) || null
        : null) ||
      activeFields.find((f) => isSemiPersonnaliteFieldName(f.name)) ||
      null;

    if (!semiField) {
      const [createdSemi] = await tx
        .insert(crmCustomFieldDefinitions)
        .values({
          id: `cf-cwr-semi-${crypto.randomUUID().slice(0, 8)}`,
          tenantId: cleanTenant,
          entityType: "deal",
          name: CWR_SEMI_PERSONNALITE_FIELD_NAME,
          fieldType: "single",
          options: CANONICAL_SEMI_PERSONNALITE_OPTION_DEFS.map((o) => ({
            id: o.id,
            label: o.label,
          })),
          required: false,
          requiredRule: "always",
          requiredFromStageId: null,
          isUnique: false,
          visibleOnCreate: true,
          allPipelines: shouldUseAllPipelines,
          pipelineIds: shouldUseAllPipelines ? [] : scopedPipelineIds,
          sortOrder: maxSortOrder + 1,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      semiField = normalizeCustomFieldDefinition(createdSemi);
    } else {
      const existingOptions = parseJsonArray<{ id: string; label: string }>(semiField.options);
      const nextOptions = [...existingOptions];
      let optionsChanged = false;
      for (const canonicalOpt of CANONICAL_SEMI_PERSONNALITE_OPTION_DEFS) {
        const alreadyExists = nextOptions.some(
          (o) =>
            o.id === canonicalOpt.id ||
            normalizeCwrLineLabel(o.label) === canonicalOpt.label ||
            normText(o.label) === normText(canonicalOpt.label),
        );
        if (!alreadyExists) {
          nextOptions.push({ id: canonicalOpt.id, label: canonicalOpt.label });
          optionsChanged = true;
        }
      }

      const existingPipelines = parseJsonArray<string>(semiField.pipelineIds);
      const nextPipelines = semiField.allPipelines
        ? existingPipelines
        : Array.from(new Set([...existingPipelines, ...scopedPipelineIds]));
      const pipelinesChanged =
        !semiField.allPipelines && nextPipelines.length !== existingPipelines.length;

      if (optionsChanged || pipelinesChanged) {
        const [updatedSemi] = await tx
          .update(crmCustomFieldDefinitions)
          .set({
            ...(optionsChanged ? { options: nextOptions } : {}),
            ...(pipelinesChanged ? { pipelineIds: nextPipelines } : {}),
            updatedAt: now,
          })
          .where(
            and(
              eq(crmCustomFieldDefinitions.tenantId, cleanTenant),
              eq(crmCustomFieldDefinitions.id, semiField.id),
            ),
          )
          .returning();
        if (updatedSemi) semiField = normalizeCustomFieldDefinition(updatedSemi);
      }
    }

    // 2. Campo MÁQUINA DE INTERESSE (text)
    let machineField =
      (settings.machineInterestFieldId
        ? activeFields.find((f) => f.id === settings.machineInterestFieldId) || null
        : null) ||
      activeFields.find((f) => isMachineInterestFieldName(f.name)) ||
      null;

    if (!machineField) {
      const [createdMachine] = await tx
        .insert(crmCustomFieldDefinitions)
        .values({
          id: `cf-cwr-machine-${crypto.randomUUID().slice(0, 8)}`,
          tenantId: cleanTenant,
          entityType: "deal",
          name: CWR_MACHINE_INTEREST_FIELD_NAME,
          fieldType: "text",
          options: [],
          required: false,
          requiredRule: "always",
          requiredFromStageId: null,
          isUnique: false,
          visibleOnCreate: true,
          allPipelines: shouldUseAllPipelines,
          pipelineIds: shouldUseAllPipelines ? [] : scopedPipelineIds,
          sortOrder: maxSortOrder + 2,
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      machineField = normalizeCustomFieldDefinition(createdMachine);
    } else {
      const existingPipelines = parseJsonArray<string>(machineField.pipelineIds);
      const nextPipelines = machineField.allPipelines
        ? existingPipelines
        : Array.from(new Set([...existingPipelines, ...scopedPipelineIds]));
      const pipelinesChanged =
        !machineField.allPipelines && nextPipelines.length !== existingPipelines.length;

      if (pipelinesChanged) {
        const [updatedMachine] = await tx
          .update(crmCustomFieldDefinitions)
          .set({
            pipelineIds: nextPipelines,
            updatedAt: now,
          })
          .where(
            and(
              eq(crmCustomFieldDefinitions.tenantId, cleanTenant),
              eq(crmCustomFieldDefinitions.id, machineField.id),
            ),
          )
          .returning();
        if (updatedMachine) machineField = normalizeCustomFieldDefinition(updatedMachine);
      }
    }

    // 3. Persistir referências em marketing_audit_settings (preservando `enabled` atual)
    await upsertMarketingAuditSettings(
      cleanTenant,
      {
        cwrPipelineId,
        semiPersonnaliteFieldId: semiField.id,
        machineInterestFieldId: machineField.id,
      },
      options?.operatorId,
      tx,
    );

    const refs: CwrCustomFieldRefs = {
      tenantId: cleanTenant,
      cwrPipelineId,
      scopedPipelineIds,
      semiPersonnaliteField: semiField,
      machineInterestField: machineField,
    };
    cwrRefsCache.set(cleanTenant, { refs, expiresAt: Date.now() + CACHE_TTL_MS });
    return refs;
  };

  if (options?.executor) {
    return run(options.executor);
  }
  return db.transaction((tx) => run(tx));
}

/**
 * Lê os valores atuais de `SEMI - PERSONNALITÉ` e `MÁQUINA DE INTERESSE` de `deal.customFields`.
 */
export function readDealCwrClassification(
  refs: Pick<CwrCustomFieldRefs, "semiPersonnaliteField" | "machineInterestField">,
  dealCustomFields: unknown,
): DealCwrClassificationValues {
  const cf = parseJsonObject(dealCustomFields);

  let semiRaw: unknown = null;
  if (refs.semiPersonnaliteField) {
    semiRaw = cf[refs.semiPersonnaliteField.id] ?? cf[refs.semiPersonnaliteField.name] ?? null;
  } else {
    semiRaw = cf[CWR_SEMI_PERSONNALITE_FIELD_NAME] ?? null;
  }

  let machineRaw: unknown = null;
  if (refs.machineInterestField) {
    machineRaw = cf[refs.machineInterestField.id] ?? cf[refs.machineInterestField.name] ?? null;
  } else {
    machineRaw = cf[CWR_MACHINE_INTEREST_FIELD_NAME] ?? null;
  }

  const semiLabel = mapOptionIdToLineLabel(refs.semiPersonnaliteField, semiRaw);
  const semiOptionId =
    refs.semiPersonnaliteField && semiLabel
      ? mapLineLabelToOptionId(refs.semiPersonnaliteField, semiRaw as string) ||
        mapLineLabelToOptionId(refs.semiPersonnaliteField, semiLabel)
      : typeof semiRaw === "string" && semiRaw.trim()
        ? semiRaw.trim()
        : null;

  const machineOfInterest =
    typeof machineRaw === "string" && machineRaw.trim() ? machineRaw.trim() : null;

  return {
    semiPersonnalite: semiLabel,
    semiPersonnaliteOptionId: semiOptionId,
    machineOfInterest,
  };
}

/**
 * Atualiza `SEMI - PERSONNALITÉ` e/ou `MÁQUINA DE INTERESSE` diretamente em `crm_deals.custom_fields`
 * e registra evento `custom_fields_changed` auditável em `crm_deal_events` com flag `skipCwrReeval: true`
 * para impedir qualquer loop infinito de reavaliação.
 */
export async function writeDealCwrClassification(
  tenantId: string,
  dealId: string,
  values: WriteDealCwrClassificationInput,
  options?: WriteDealCwrClassificationOptions,
): Promise<WriteDealCwrClassificationResult> {
  const cleanTenant = tenantId.trim();
  const cleanDealId = dealId.trim();
  if (!cleanTenant || !cleanDealId) {
    throw new Error("tenantId e dealId são obrigatórios para gravar classificação CWR.");
  }

  const run = async (tx: CwrDbExecutor): Promise<WriteDealCwrClassificationResult> => {
    const refs =
      options?.ensureFields !== false
        ? await ensureCwrCustomFields(cleanTenant, {
            operatorId: options?.operatorId,
            executor: tx,
          })
        : await resolveCwrCustomFieldRefs(cleanTenant, { executor: tx, skipCache: true });

    const [deal] = await tx
      .select({
        id: crmDeals.id,
        customFields: crmDeals.customFields,
        version: crmDeals.version,
      })
      .from(crmDeals)
      .where(and(eq(crmDeals.tenantId, cleanTenant), eq(crmDeals.id, cleanDealId)))
      .for("update")
      .limit(1);

    if (!deal) {
      throw new CrmNotFoundError(
        `Negociação '${cleanDealId}' não encontrada no tenant '${cleanTenant}'.`,
      );
    }

    const currentCf = parseJsonObject(deal.customFields);
    const before = readDealCwrClassification(refs, currentCf);
    const nextCf: Record<string, unknown> = { ...currentCf };

    if (values.semiPersonnalite !== undefined && refs.semiPersonnaliteField) {
      if (values.semiPersonnalite === null || String(values.semiPersonnalite).trim() === "") {
        nextCf[refs.semiPersonnaliteField.id] = null;
      } else {
        const optionId = mapLineLabelToOptionId(
          refs.semiPersonnaliteField,
          values.semiPersonnalite,
        );
        if (!optionId) {
          throw new Error(
            `Valor inválido para ${CWR_SEMI_PERSONNALITE_FIELD_NAME}: '${String(values.semiPersonnalite)}'.`,
          );
        }
        nextCf[refs.semiPersonnaliteField.id] = optionId;
      }
    }

    if (values.machineOfInterest !== undefined && refs.machineInterestField) {
      if (values.machineOfInterest === null || values.machineOfInterest.trim() === "") {
        nextCf[refs.machineInterestField.id] = null;
      } else {
        nextCf[refs.machineInterestField.id] = values.machineOfInterest.trim().slice(0, 500);
      }
    }

    const trackedDefs: CustomFieldDefinition[] = [
      refs.semiPersonnaliteField,
      refs.machineInterestField,
    ].filter((d): d is CustomFieldDefinition => Boolean(d));

    const diffs = diffCustomFieldValues(trackedDefs, currentCf, nextCf);
    const after = readDealCwrClassification(refs, nextCf);

    if (diffs.length === 0) {
      return {
        changed: false,
        dealId: cleanDealId,
        before,
        after,
        customFields: currentCf,
        diffs,
        refs,
      };
    }

    const now = new Date();
    await tx
      .update(crmDeals)
      .set({
        customFields: nextCf,
        version: sql`${crmDeals.version} + 1`,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(and(eq(crmDeals.tenantId, cleanTenant), eq(crmDeals.id, cleanDealId)));

    const originTag = options?.origin?.trim() || "marketing_cwr_classification";
    const rawOperatorId = options?.operatorId ?? null;
    const isSyntheticActorId = Boolean(
      rawOperatorId && (rawOperatorId.startsWith("mcp:") || rawOperatorId.startsWith("system:")),
    );
    const fkSafeInputOperatorId = isSyntheticActorId ? null : rawOperatorId;
    const resolvedOrigin = resolveAuditOrigin({
      tenantId: cleanTenant,
      operatorId: fkSafeInputOperatorId,
      operatorName: options?.actorName ?? null,
      metadata: { origin: originTag },
      override: {
        ...(options?.actorType
          ? { actorType: options.actorType }
          : isSyntheticActorId
            ? { actorType: "system" }
            : {}),
        ...(options?.sourceChannel
          ? { sourceChannel: options.sourceChannel }
          : rawOperatorId?.startsWith("mcp:")
            ? { sourceChannel: "mcp" }
            : {}),
        ...(options?.actorName ? { actorName: options.actorName } : {}),
        ...(fkSafeInputOperatorId !== null ? { actorOperatorId: fkSafeInputOperatorId } : {}),
      },
    });

    const candidateEventOpId = fkSafeInputOperatorId ?? resolvedOrigin.actorOperatorId ?? null;
    const safeEventOperatorId =
      candidateEventOpId &&
      !candidateEventOpId.startsWith("mcp:") &&
      !candidateEventOpId.startsWith("system:")
        ? candidateEventOpId
        : null;

    await tx.insert(crmDealEvents).values({
      id: `ev-cwr-cf-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      tenantId: cleanTenant,
      dealId: cleanDealId,
      eventType: "custom_fields_changed",
      operatorId: safeEventOperatorId,
      actorType: resolvedOrigin.actorType,
      sourceChannel: resolvedOrigin.sourceChannel,
      actorName: resolvedOrigin.actorName,
      clientIp: resolvedOrigin.clientIp,
      mcpKeyId: resolvedOrigin.mcpKeyId,
      mcpKeyLabel: resolvedOrigin.mcpKeyLabel,
      metadata: {
        changes: diffs,
        origin: originTag,
        skipCwrReeval: true,
        ...(options?.reason ? { reason: options.reason } : {}),
      },
      createdAt: now,
    });

    return {
      changed: true,
      dealId: cleanDealId,
      before,
      after,
      customFields: nextCf,
      diffs,
      refs,
    };
  };

  if (options?.tx) {
    return run(options.tx);
  }
  return db.transaction((tx) => run(tx));
}
