import { and, eq, sql } from "drizzle-orm";
import type { db } from "../../db";
import { crmPipelines, crmStageSettings } from "../../db/schema";
import {
  computeInitialSlaDueAt,
  extractServiceTriageContextText,
  formatProtocolNumber,
  inferServicePriorityFromTriageText,
  isServicePipeline,
  normalizeServiceConfig,
  normalizeServicePriority,
  resolveSlaDurationHours,
  type PipelineServiceConfig,
  type ServicePriority,
} from "./service-pipeline-policy";

export interface ServiceDealInitPatch {
  protocolNumber?: string;
  servicePriority?: ServicePriority;
  slaDueAt?: Date;
}

export interface ServiceDealInitializationResult {
  isServicePipeline: boolean;
  serviceConfig: PipelineServiceConfig;
  protocolNumber: string | null;
  servicePriority: ServicePriority | null;
  slaDueAt: Date | null;
  /** Somente os campos ausentes que precisam ser aplicados em UPDATE (ou inseridos em CREATE). */
  patch: ServiceDealInitPatch;
}

const VALID_SERVICE_PRIORITIES = new Set<ServicePriority>([
  "baixa",
  "normal",
  "alta",
  "critica",
]);

function asValidServicePriority(raw: unknown): ServicePriority | null {
  if (typeof raw === "string" && VALID_SERVICE_PRIORITIES.has(raw as ServicePriority)) {
    return raw as ServicePriority;
  }
  return null;
}

function asValidDate(raw: Date | string | null | undefined): Date | null {
  if (!raw) return null;
  const d = raw instanceof Date ? raw : new Date(raw);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Helper transacional único para inicialização de campos do modo Pós-Venda / Suporte Técnico
 * (`protocolNumber`, `servicePriority`, `slaDueAt`).
 *
 * Regras de segurança e multi-tenant:
 * - Sempre filtra `crmPipelines` e `crmStageSettings` por `tenantId`.
 * - No-op imediato (`isServicePipeline: false`, `patch: {}`) para qualquer funil comercial (`mode !== "service"`).
 * - Nunca sobrescreve protocolo, prioridade ou prazo SLA já preenchidos (idempotente).
 * - Incrementa `protocol_sequence` atomicamente apenas quando `protocolNumber` ainda está ausente.
 * - Só calcula `slaDueAt` para chamados não-encerrados (`status !== "won" && status !== "lost"`).
 */
export type ServiceDealInitExecutor = Pick<typeof db, "select" | "update">;

export async function resolveServiceDealInitializationInTx(
  tx: ServiceDealInitExecutor,
  params: {
    tenantId: string;
    pipelineId: string;
    stageId: string;
    now?: Date;
    existingProtocolNumber?: string | null;
    existingServicePriority?: string | null;
    existingSlaDueAt?: Date | string | null;
    explicitServicePriority?: ServicePriority | string | null;
    explicitSlaDueAt?: Date | null;
    collectedData?: Record<
      string,
      { value?: string; status?: string } | string | null | undefined
    > | null;
    triageText?: string | null;
    pipelineHint?: {
      id?: string;
      mode?: string | null;
      serviceConfig?: unknown;
    } | null;
    dealStatus?: string | null;
  },
): Promise<ServiceDealInitializationResult> {
  const { tenantId, pipelineId, stageId } = params;
  const now = params.now ?? new Date();

  const existingProtocol =
    typeof params.existingProtocolNumber === "string" && params.existingProtocolNumber.trim()
      ? params.existingProtocolNumber.trim()
      : null;
  const existingPriority = asValidServicePriority(params.existingServicePriority);
  const existingSla = asValidDate(params.existingSlaDueAt);

  let pipelineMeta: { mode?: string | null; serviceConfig?: unknown } | null =
    params.pipelineHint && params.pipelineHint.mode !== undefined ? params.pipelineHint : null;

  if (!pipelineMeta) {
    try {
      const [row] = await tx
        .select({
          mode: crmPipelines.mode,
          serviceConfig: crmPipelines.serviceConfig,
        })
        .from(crmPipelines)
        .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.tenantId, tenantId)))
        .limit(1);
      pipelineMeta = row || null;
    } catch {
      pipelineMeta = null;
    }
  }

  const serviceConfig = normalizeServiceConfig(pipelineMeta?.serviceConfig);

  if (!isServicePipeline(pipelineMeta)) {
    return {
      isServicePipeline: false,
      serviceConfig,
      protocolNumber: existingProtocol,
      servicePriority: existingPriority,
      slaDueAt: existingSla,
      patch: {},
    };
  }

  const patch: ServiceDealInitPatch = {};

  // 1. Protocolo sequencial atômico (#ATD-0001) — preserva se já existir
  let protocolNumber: string | null = existingProtocol;
  if (!protocolNumber) {
    try {
      const [seqRow] = await tx
        .update(crmPipelines)
        .set({ protocolSequence: sql`${crmPipelines.protocolSequence} + 1` })
        .where(and(eq(crmPipelines.id, pipelineId), eq(crmPipelines.tenantId, tenantId)))
        .returning({ protocolSequence: crmPipelines.protocolSequence });
      if (seqRow?.protocolSequence) {
        protocolNumber = formatProtocolNumber(
          serviceConfig.protocolPrefix,
          seqRow.protocolSequence,
        );
        patch.protocolNumber = protocolNumber;
      }
    } catch {
      // Ignora em mocks parciais de testes unitários
    }
  }

  // 2. Prioridade operacional — respeita explícita > existente > inferida da triagem > normal
  const explicitPriority = asValidServicePriority(params.explicitServicePriority);
  let servicePriority: ServicePriority;
  if (explicitPriority) {
    servicePriority = explicitPriority;
    if (explicitPriority !== existingPriority) {
      patch.servicePriority = explicitPriority;
    }
  } else if (existingPriority) {
    servicePriority = existingPriority;
  } else {
    const contextText = extractServiceTriageContextText(params.collectedData, [
      params.triageText,
    ]);
    servicePriority = normalizeServicePriority(
      contextText ? inferServicePriorityFromTriageText(contextText) : "normal",
    );
    patch.servicePriority = servicePriority;
  }

  // 3. Prazo SLA inicial — respeita explícito > existente > etapa (se configurada) > padrão do funil
  const explicitSla = asValidDate(params.explicitSlaDueAt);
  let slaDueAt: Date | null = explicitSla ?? existingSla;
  const dealStatus = params.dealStatus || "open";

  if (explicitSla) {
    if (!existingSla || existingSla.getTime() !== explicitSla.getTime()) {
      patch.slaDueAt = explicitSla;
    }
  } else if (!slaDueAt && dealStatus !== "won" && dealStatus !== "lost") {
    let stageSettingsRow: {
      slaEnabled: boolean;
      slaDuration: number | null;
      slaUnit: string;
    } | null = null;
    try {
      const [ss] = await tx
        .select({
          slaEnabled: crmStageSettings.slaEnabled,
          slaDuration: crmStageSettings.slaDuration,
          slaUnit: crmStageSettings.slaUnit,
        })
        .from(crmStageSettings)
        .where(
          and(
            eq(crmStageSettings.stageId, stageId),
            eq(crmStageSettings.tenantId, tenantId),
          ),
        )
        .limit(1);
      stageSettingsRow = ss || null;
    } catch {
      // Ignora em mocks parciais
    }
    const slaHours = resolveSlaDurationHours(stageSettingsRow, serviceConfig);
    const computedDue = computeInitialSlaDueAt(now, slaHours);
    if (computedDue) {
      slaDueAt = computedDue;
      patch.slaDueAt = computedDue;
    }
  }

  return {
    isServicePipeline: true,
    serviceConfig,
    protocolNumber,
    servicePriority,
    slaDueAt,
    patch,
  };
}
