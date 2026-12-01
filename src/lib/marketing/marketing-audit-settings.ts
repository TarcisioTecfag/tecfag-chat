import { eq } from "drizzle-orm";
import { db } from "../../db";
import {
  marketingAuditSettings,
  type MarketingAuditSettings,
  type NewMarketingAuditSettings,
} from "../../db/schema";

type SelectExecutor = Pick<typeof db, "select">;
type WriteExecutor = Pick<typeof db, "select" | "insert" | "update">;

export const DEFAULT_MARKETING_AUDIT_SETTINGS: Omit<
  MarketingAuditSettings,
  "tenantId" | "createdAt" | "updatedAt"
> = {
  enabled: false,
  attributionEnabled: true,
  attributionAutoMerge: true,
  windowBeforeSeconds: 30,
  windowAfterSeconds: 180,
  delayedRdLookbackMinutes: 60,
  cwrClassificationEnabled: true,
  cwrConfidenceThreshold: 0.85,
  triggerOnValueChange: true,
  triggerOnProductsChange: true,
  triggerOnOwnerChange: true,
  triggerOnDealWon: true,
  reevalDebounceSeconds: 20,
  bulkIgnoreThreshold: 10,
  cwrPipelineId: null,
  semiPersonnaliteFieldId: null,
  machineInterestFieldId: null,
  updatedBy: null,
};

export interface MarketingAuditSettingsPatch {
  enabled?: boolean;
  attributionEnabled?: boolean;
  attributionAutoMerge?: boolean;
  windowBeforeSeconds?: number;
  windowAfterSeconds?: number;
  delayedRdLookbackMinutes?: number;
  cwrClassificationEnabled?: boolean;
  cwrConfidenceThreshold?: number;
  triggerOnValueChange?: boolean;
  triggerOnProductsChange?: boolean;
  triggerOnOwnerChange?: boolean;
  triggerOnDealWon?: boolean;
  reevalDebounceSeconds?: number;
  bulkIgnoreThreshold?: number;
  cwrPipelineId?: string | null;
  semiPersonnaliteFieldId?: string | null;
  machineInterestFieldId?: string | null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function cleanNullableId(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}

function synthesizeDefaultSettings(tenantId: string): MarketingAuditSettings {
  const now = new Date();
  return {
    tenantId,
    ...DEFAULT_MARKETING_AUDIT_SETTINGS,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Lê as configurações de Auditoria MKT de um tenant (isolamento estrito por tenantId).
 * Caso ainda não exista registro salvo, retorna o padrão seguro (`enabled: false`) sem gravar.
 */
export async function getMarketingAuditSettings(
  tenantId: string,
  executor: SelectExecutor = db,
): Promise<MarketingAuditSettings> {
  const cleanTenant = tenantId.trim();
  if (!cleanTenant) {
    throw new Error("tenantId é obrigatório para consultar marketing_audit_settings.");
  }

  try {
    const [row] = await executor
      .select()
      .from(marketingAuditSettings)
      .where(eq(marketingAuditSettings.tenantId, cleanTenant))
      .limit(1);

    if (row) return row;
  } catch (err: unknown) {
    // Fallback defensivo se a tabela 0076 ainda não foi aplicada em banco de teste mínimo
    const errObj =
      err && typeof err === "object" ? (err as { code?: unknown; message?: unknown }) : null;
    const msg = err instanceof Error ? err.message : String(errObj?.message || "");
    if (errObj?.code === "42P01" || msg.includes("marketing_audit_settings")) {
      return synthesizeDefaultSettings(cleanTenant);
    }
    throw err;
  }

  return synthesizeDefaultSettings(cleanTenant);
}

/**
 * Cria ou atualiza atomicamente as configurações de Auditoria MKT do tenant.
 * Valida e normaliza limites numéricos para evitar janelas/thresholds inválidos.
 */
export async function upsertMarketingAuditSettings(
  tenantId: string,
  patch: MarketingAuditSettingsPatch,
  operatorId?: string | null,
  executor: WriteExecutor = db,
): Promise<MarketingAuditSettings> {
  const cleanTenant = tenantId.trim();
  if (!cleanTenant) {
    throw new Error("tenantId é obrigatório para atualizar marketing_audit_settings.");
  }

  const current = await getMarketingAuditSettings(cleanTenant, executor);
  const now = new Date();

  const nextValues: NewMarketingAuditSettings = {
    tenantId: cleanTenant,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    attributionEnabled:
      patch.attributionEnabled !== undefined
        ? Boolean(patch.attributionEnabled)
        : current.attributionEnabled,
    attributionAutoMerge:
      patch.attributionAutoMerge !== undefined
        ? Boolean(patch.attributionAutoMerge)
        : current.attributionAutoMerge,
    windowBeforeSeconds:
      patch.windowBeforeSeconds !== undefined
        ? clampInt(patch.windowBeforeSeconds, 0, 600, current.windowBeforeSeconds)
        : current.windowBeforeSeconds,
    windowAfterSeconds:
      patch.windowAfterSeconds !== undefined
        ? clampInt(patch.windowAfterSeconds, 10, 3600, current.windowAfterSeconds)
        : current.windowAfterSeconds,
    delayedRdLookbackMinutes:
      patch.delayedRdLookbackMinutes !== undefined
        ? clampInt(patch.delayedRdLookbackMinutes, 1, 1440, current.delayedRdLookbackMinutes)
        : current.delayedRdLookbackMinutes,
    cwrClassificationEnabled:
      patch.cwrClassificationEnabled !== undefined
        ? Boolean(patch.cwrClassificationEnabled)
        : current.cwrClassificationEnabled,
    cwrConfidenceThreshold:
      patch.cwrConfidenceThreshold !== undefined
        ? clampFloat(patch.cwrConfidenceThreshold, 0, 1, current.cwrConfidenceThreshold)
        : current.cwrConfidenceThreshold,
    triggerOnValueChange:
      patch.triggerOnValueChange !== undefined
        ? Boolean(patch.triggerOnValueChange)
        : current.triggerOnValueChange,
    triggerOnProductsChange:
      patch.triggerOnProductsChange !== undefined
        ? Boolean(patch.triggerOnProductsChange)
        : current.triggerOnProductsChange,
    triggerOnOwnerChange:
      patch.triggerOnOwnerChange !== undefined
        ? Boolean(patch.triggerOnOwnerChange)
        : current.triggerOnOwnerChange,
    triggerOnDealWon:
      patch.triggerOnDealWon !== undefined
        ? Boolean(patch.triggerOnDealWon)
        : current.triggerOnDealWon,
    reevalDebounceSeconds:
      patch.reevalDebounceSeconds !== undefined
        ? clampInt(patch.reevalDebounceSeconds, 0, 600, current.reevalDebounceSeconds)
        : current.reevalDebounceSeconds,
    bulkIgnoreThreshold:
      patch.bulkIgnoreThreshold !== undefined
        ? clampInt(patch.bulkIgnoreThreshold, 1, 500, current.bulkIgnoreThreshold)
        : current.bulkIgnoreThreshold,
    cwrPipelineId:
      patch.cwrPipelineId !== undefined
        ? (cleanNullableId(patch.cwrPipelineId) ?? null)
        : current.cwrPipelineId,
    semiPersonnaliteFieldId:
      patch.semiPersonnaliteFieldId !== undefined
        ? (cleanNullableId(patch.semiPersonnaliteFieldId) ?? null)
        : current.semiPersonnaliteFieldId,
    machineInterestFieldId:
      patch.machineInterestFieldId !== undefined
        ? (cleanNullableId(patch.machineInterestFieldId) ?? null)
        : current.machineInterestFieldId,
    updatedBy: operatorId !== undefined ? (cleanNullableId(operatorId) ?? null) : current.updatedBy,
    createdAt: current.createdAt || now,
    updatedAt: now,
  };

  const [saved] = await executor
    .insert(marketingAuditSettings)
    .values(nextValues)
    .onConflictDoUpdate({
      target: marketingAuditSettings.tenantId,
      set: {
        enabled: nextValues.enabled,
        attributionEnabled: nextValues.attributionEnabled,
        attributionAutoMerge: nextValues.attributionAutoMerge,
        windowBeforeSeconds: nextValues.windowBeforeSeconds,
        windowAfterSeconds: nextValues.windowAfterSeconds,
        delayedRdLookbackMinutes: nextValues.delayedRdLookbackMinutes,
        cwrClassificationEnabled: nextValues.cwrClassificationEnabled,
        cwrConfidenceThreshold: nextValues.cwrConfidenceThreshold,
        triggerOnValueChange: nextValues.triggerOnValueChange,
        triggerOnProductsChange: nextValues.triggerOnProductsChange,
        triggerOnOwnerChange: nextValues.triggerOnOwnerChange,
        triggerOnDealWon: nextValues.triggerOnDealWon,
        reevalDebounceSeconds: nextValues.reevalDebounceSeconds,
        bulkIgnoreThreshold: nextValues.bulkIgnoreThreshold,
        cwrPipelineId: nextValues.cwrPipelineId,
        semiPersonnaliteFieldId: nextValues.semiPersonnaliteFieldId,
        machineInterestFieldId: nextValues.machineInterestFieldId,
        updatedBy: nextValues.updatedBy,
        updatedAt: now,
      },
    })
    .returning();

  return saved;
}

/**
 * Feature-gate multi-tenant da Auditoria MKT (default = false; opt-in explícito por tenant).
 */
export async function isMarketingAuditEnabled(
  tenantId: string,
  executor: SelectExecutor = db,
): Promise<boolean> {
  const settings = await getMarketingAuditSettings(tenantId, executor);
  return Boolean(settings.enabled);
}
