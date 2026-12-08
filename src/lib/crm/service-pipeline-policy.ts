/**
 * service-pipeline-policy.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Motor central e 100% puro da Modalidade de Funil Pós-Venda / Suporte Técnico.
 *
 * Centraliza:
 *  - Normalização de modalidade (`commercial` | `service`) e `serviceConfig`
 *  - Formatação de Protocolo / OS (ex.: `ATD-0042` / `OS-0042`)
 *  - Metadados de Prioridade operacional (`baixa` | `normal` | `alta` | `critica`)
 *  - Cálculo de SLA em horas/dias com suporte a pausa/retomada no status `paused` (Aguardando)
 *  - Cálculo de Tempo Médio de Resolução líquido (TMA/TTR descontando pausas)
 *  - Detecção de retenção/reversão de cliente
 */

export type PipelineMode = "commercial" | "service";
export type ServicePriority = "baixa" | "normal" | "alta" | "critica";
export type SlaDurationUnit = "hours" | "days";

export interface PipelineServiceConfig {
  protocolPrefix: string;
  defaultSlaHours: number;
  pauseSlaOnWaiting: boolean;
  requireResolutionOutcome: boolean;
  csatEnabled: boolean;
  csatCooldownHours: number;
  csatMessageTemplate: string | null;
  conversionTargetPipelineIds: string[];
}

export const DEFAULT_PIPELINE_SERVICE_CONFIG: PipelineServiceConfig = {
  protocolPrefix: "ATD",
  defaultSlaHours: 48,
  pauseSlaOnWaiting: true,
  requireResolutionOutcome: true,
  csatEnabled: false,
  csatCooldownHours: 72,
  csatMessageTemplate: null,
  conversionTargetPipelineIds: [],
};

export function normalizePipelineMode(raw: unknown): PipelineMode {
  return raw === "service" ? "service" : "commercial";
}

export function isServicePipeline(
  pipeline: { mode?: string | null } | null | undefined,
): boolean {
  return normalizePipelineMode(pipeline?.mode) === "service";
}

export function normalizeServiceConfig(raw: unknown): PipelineServiceConfig {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const rawPrefix =
    typeof obj.protocolPrefix === "string"
      ? obj.protocolPrefix.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 8)
      : "";
  const rawSlaHours = Number(obj.defaultSlaHours);
  const rawCooldown = Number(obj.csatCooldownHours);
  const rawTargets = Array.isArray(obj.conversionTargetPipelineIds)
    ? Array.from(
        new Set(
          obj.conversionTargetPipelineIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0,
          ),
        ),
      )
    : [];

  return {
    protocolPrefix: rawPrefix || DEFAULT_PIPELINE_SERVICE_CONFIG.protocolPrefix,
    defaultSlaHours:
      Number.isFinite(rawSlaHours) && rawSlaHours >= 1 && rawSlaHours <= 8760
        ? Math.round(rawSlaHours)
        : DEFAULT_PIPELINE_SERVICE_CONFIG.defaultSlaHours,
    pauseSlaOnWaiting:
      typeof obj.pauseSlaOnWaiting === "boolean"
        ? obj.pauseSlaOnWaiting
        : DEFAULT_PIPELINE_SERVICE_CONFIG.pauseSlaOnWaiting,
    requireResolutionOutcome:
      typeof obj.requireResolutionOutcome === "boolean"
        ? obj.requireResolutionOutcome
        : DEFAULT_PIPELINE_SERVICE_CONFIG.requireResolutionOutcome,
    csatEnabled: typeof obj.csatEnabled === "boolean" ? obj.csatEnabled : false,
    csatCooldownHours:
      Number.isFinite(rawCooldown) && rawCooldown >= 1 && rawCooldown <= 720
        ? Math.round(rawCooldown)
        : DEFAULT_PIPELINE_SERVICE_CONFIG.csatCooldownHours,
    csatMessageTemplate:
      typeof obj.csatMessageTemplate === "string" && obj.csatMessageTemplate.trim()
        ? obj.csatMessageTemplate.trim().slice(0, 1000)
        : null,
    conversionTargetPipelineIds: rawTargets,
  };
}

export function formatProtocolNumber(prefix: string, sequence: number): string {
  const cleanPrefix =
    (prefix || "ATD").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "ATD";
  const seq = Math.max(1, Math.floor(sequence));
  return `${cleanPrefix}-${String(seq).padStart(4, "0")}`;
}

export function normalizeServicePriority(raw: unknown): ServicePriority {
  if (raw === "baixa" || raw === "normal" || raw === "alta" || raw === "critica") {
    return raw;
  }
  return "normal";
}

export interface ServicePriorityMeta {
  value: ServicePriority;
  label: string;
  shortLabel: string;
  order: number;
  badgeClass: string;
  dotClass: string;
}

export const SERVICE_PRIORITY_MAP: Record<ServicePriority, ServicePriorityMeta> = {
  critica: {
    value: "critica",
    label: "Crítica / Máquina Parada",
    shortLabel: "Crítica",
    order: 0,
    badgeClass:
      "bg-primary/15 text-primary border-primary/35",
    dotClass: "bg-primary",
  },
  alta: {
    value: "alta",
    label: "Alta",
    shortLabel: "Alta",
    order: 1,
    badgeClass:
      "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/30",
    dotClass: "bg-amber-500",
  },
  normal: {
    value: "normal",
    label: "Normal",
    shortLabel: "Normal",
    order: 2,
    badgeClass:
      "bg-muted text-foreground/80 border-border",
    dotClass: "bg-foreground/45",
  },
  baixa: {
    value: "baixa",
    label: "Baixa",
    shortLabel: "Baixa",
    order: 3,
    badgeClass:
      "bg-muted/60 text-muted-foreground border-border/70",
    dotClass: "bg-muted-foreground/50",
  },
};

export const SERVICE_PRIORITY_OPTIONS: ServicePriorityMeta[] = [
  SERVICE_PRIORITY_MAP.critica,
  SERVICE_PRIORITY_MAP.alta,
  SERVICE_PRIORITY_MAP.normal,
  SERVICE_PRIORITY_MAP.baixa,
];

export function getServicePriorityMeta(raw?: string | null): ServicePriorityMeta {
  return SERVICE_PRIORITY_MAP[normalizeServicePriority(raw)];
}

export function resolveSlaDurationHours(
  stageSettings?: {
    slaEnabled?: boolean | null;
    slaDuration?: number | null;
    slaUnit?: string | null;
  } | null,
  serviceConfig?: Partial<PipelineServiceConfig> | null,
): number | null {
  if (
    stageSettings?.slaEnabled &&
    typeof stageSettings.slaDuration === "number" &&
    stageSettings.slaDuration > 0
  ) {
    const unit: SlaDurationUnit = stageSettings.slaUnit === "days" ? "days" : "hours";
    return unit === "days" ? stageSettings.slaDuration * 24 : stageSettings.slaDuration;
  }
  const fallbackHours = Number(serviceConfig?.defaultSlaHours);
  if (Number.isFinite(fallbackHours) && fallbackHours > 0) {
    return fallbackHours;
  }
  return DEFAULT_PIPELINE_SERVICE_CONFIG.defaultSlaHours;
}

export function computeInitialSlaDueAt(
  baseDate: Date,
  durationHours: number | null,
): Date | null {
  if (!durationHours || !Number.isFinite(durationHours) || durationHours <= 0) return null;
  return new Date(baseDate.getTime() + durationHours * 3600 * 1000);
}

/**
 * Calcula novo estado de SLA ao transicionar status de um chamado de serviço.
 * - `open -> paused`: registra `slaPausedAt`
 * - `paused -> open | won | lost`: acumula tempo pausado em `slaPausedTotalSeconds`
 *   e estende `slaDueAt` pelo tempo pausado (quando `pauseSlaOnWaiting = true`).
 */
export function computeSlaTransitionPatch(params: {
  previousStatus: string;
  nextStatus: string;
  slaDueAt?: Date | string | null;
  slaPausedAt?: Date | string | null;
  slaPausedTotalSeconds?: number | null;
  pauseSlaOnWaiting?: boolean;
  now?: Date;
}): {
  slaDueAt?: Date | null;
  slaPausedAt?: Date | null;
  slaPausedTotalSeconds?: number;
} {
  const now = params.now ?? new Date();
  const pauseEnabled = params.pauseSlaOnWaiting !== false;
  const currentPausedTotal = Math.max(0, Number(params.slaPausedTotalSeconds ?? 0) || 0);
  const currentDue = params.slaDueAt ? new Date(params.slaDueAt) : null;
  const currentPausedAt = params.slaPausedAt ? new Date(params.slaPausedAt) : null;

  if (params.previousStatus !== "paused" && params.nextStatus === "paused") {
    if (!pauseEnabled) return {};
    return {
      slaPausedAt: now,
    };
  }

  if (params.previousStatus === "paused" && params.nextStatus !== "paused") {
    if (!currentPausedAt || !Number.isFinite(currentPausedAt.getTime())) {
      return { slaPausedAt: null };
    }
    const deltaSeconds = Math.max(
      0,
      Math.floor((now.getTime() - currentPausedAt.getTime()) / 1000),
    );
    const nextPausedTotal = currentPausedTotal + deltaSeconds;
    const nextDue =
      pauseEnabled && currentDue && Number.isFinite(currentDue.getTime())
        ? new Date(currentDue.getTime() + deltaSeconds * 1000)
        : currentDue;
    return {
      slaDueAt: nextDue,
      slaPausedAt: null,
      slaPausedTotalSeconds: nextPausedTotal,
    };
  }

  return {};
}

export type ServiceSlaState =
  | "none"
  | "paused"
  | "ok"
  | "warning"
  | "breached"
  | "met"
  | "missed";

export interface ServiceSlaSnapshot {
  state: ServiceSlaState;
  dueAt: Date | null;
  remainingSeconds: number | null;
  overdueSeconds: number | null;
  label: string;
  shortLabel: string;
  isOverdue: boolean;
  isWarning: boolean;
  isPaused: boolean;
}

export function formatSlaCompactDuration(totalSeconds: number): string {
  const abs = Math.max(0, Math.round(Math.abs(totalSeconds)));
  if (abs < 60) return "<1m";
  const mins = Math.floor(abs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function computeServiceSlaSnapshot(
  deal: {
    status?: string | null;
    createdAt?: Date | string | null;
    closedAt?: Date | string | null;
    slaDueAt?: Date | string | null;
    slaPausedAt?: Date | string | null;
    slaPausedTotalSeconds?: number | null;
  },
  options?: {
    fallbackSlaHours?: number | null;
    now?: Date;
  },
): ServiceSlaSnapshot {
  const now = options?.now ?? new Date();
  const status = deal.status || "open";
  const created = deal.createdAt ? new Date(deal.createdAt) : null;
  const pausedTotal = Math.max(0, Number(deal.slaPausedTotalSeconds ?? 0) || 0);

  let due: Date | null = deal.slaDueAt ? new Date(deal.slaDueAt) : null;
  if ((!due || !Number.isFinite(due.getTime())) && created && Number.isFinite(created.getTime())) {
    const hours = options?.fallbackSlaHours;
    if (typeof hours === "number" && hours > 0) {
      due = new Date(created.getTime() + hours * 3600 * 1000 + pausedTotal * 1000);
    }
  }

  if (!due || !Number.isFinite(due.getTime())) {
    return {
      state: "none",
      dueAt: null,
      remainingSeconds: null,
      overdueSeconds: null,
      label: "Sem prazo SLA",
      shortLabel: "Sem SLA",
      isOverdue: false,
      isWarning: false,
      isPaused: false,
    };
  }

  // Chamado já finalizado ou cancelado: compara closedAt vs dueAt
  if (status === "won" || status === "lost") {
    const closed = deal.closedAt ? new Date(deal.closedAt) : now;
    const diffSeconds = Math.round((due.getTime() - closed.getTime()) / 1000);
    if (diffSeconds >= 0) {
      return {
        state: "met",
        dueAt: due,
        remainingSeconds: diffSeconds,
        overdueSeconds: 0,
        label: "Finalizado no prazo SLA",
        shortLabel: "SLA cumprido",
        isOverdue: false,
        isWarning: false,
        isPaused: false,
      };
    }
    const overdue = Math.abs(diffSeconds);
    return {
      state: "missed",
      dueAt: due,
      remainingSeconds: 0,
      overdueSeconds: overdue,
      label: `Finalizado com ${formatSlaCompactDuration(overdue)} de atraso`,
      shortLabel: `Atrasou ${formatSlaCompactDuration(overdue)}`,
      isOverdue: true,
      isWarning: false,
      isPaused: false,
    };
  }

  // Chamado pausado (Aguardando): congela o tempo restante na data de pausa
  if (status === "paused") {
    const refTime = deal.slaPausedAt ? new Date(deal.slaPausedAt) : now;
    const refMs = Number.isFinite(refTime.getTime()) ? refTime.getTime() : now.getTime();
    const remSec = Math.round((due.getTime() - refMs) / 1000);
    return {
      state: "paused",
      dueAt: due,
      remainingSeconds: Math.max(0, remSec),
      overdueSeconds: remSec < 0 ? Math.abs(remSec) : 0,
      label:
        remSec >= 0
          ? `SLA pausado (${formatSlaCompactDuration(remSec)} restantes)`
          : `SLA pausado (${formatSlaCompactDuration(Math.abs(remSec))} em atraso)`,
      shortLabel: "SLA pausado",
      isOverdue: remSec < 0,
      isWarning: false,
      isPaused: true,
    };
  }

  // Chamado em atendimento ativo
  const diffSec = Math.round((due.getTime() - now.getTime()) / 1000);
  if (diffSec < 0) {
    const overdue = Math.abs(diffSec);
    return {
      state: "breached",
      dueAt: due,
      remainingSeconds: 0,
      overdueSeconds: overdue,
      label: `SLA estourado há ${formatSlaCompactDuration(overdue)}`,
      shortLabel: `Atrasado ${formatSlaCompactDuration(overdue)}`,
      isOverdue: true,
      isWarning: false,
      isPaused: false,
    };
  }

  // Janela de atenção: <= 25% do prazo total ou <= 4 horas
  const totalWindowSec =
    created && Number.isFinite(created.getTime())
      ? Math.max(3600, Math.round((due.getTime() - created.getTime()) / 1000))
      : 48 * 3600;
  const isWarning = diffSec <= Math.max(4 * 3600, totalWindowSec * 0.25);

  return {
    state: isWarning ? "warning" : "ok",
    dueAt: due,
    remainingSeconds: diffSec,
    overdueSeconds: 0,
    label: `Vence em ${formatSlaCompactDuration(diffSec)}`,
    shortLabel: `${isWarning ? "Vence" : "Prazo"} ${formatSlaCompactDuration(diffSec)}`,
    isOverdue: false,
    isWarning,
    isPaused: false,
  };
}

/**
 * Tempo efetivo de resolução em segundos (descontando o tempo pausado em Aguardando).
 */
export function computeEffectiveResolutionSeconds(deal: {
  createdAt?: Date | string | null;
  closedAt?: Date | string | null;
  updatedAt?: Date | string | null;
  slaPausedTotalSeconds?: number | null;
}): number | null {
  if (!deal.createdAt) return null;
  const start = new Date(deal.createdAt).getTime();
  const endRef = deal.closedAt ?? deal.updatedAt;
  if (!endRef) return null;
  const end = new Date(endRef).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const rawSeconds = Math.floor((end - start) / 1000);
  const paused = Math.max(0, Number(deal.slaPausedTotalSeconds ?? 0) || 0);
  return Math.max(0, rawSeconds - paused);
}

const RETENTION_OUTCOME_REGEX = /(retid[oa]|revers[aã]o|revertid[oa]|devolu[cç][aã]o\s+evitada|cancelamento\s+evitado|cliente\s+mantido)/i;

export function isRetentionOutcome(
  outcome?: string | null,
  explicitFlag?: boolean | null,
): boolean {
  if (explicitFlag === true) return true;
  if (!outcome) return false;
  return RETENTION_OUTCOME_REGEX.test(outcome);
}

const SERVICE_PRIORITY_NEGATED_STOP_RE =
  /\b(?:nao|nem)\s+(?:esta|ta|ficou)\s+(?:totalmente\s+|completamente\s+)?parad[ao]\b/;

const SERVICE_PRIORITY_CRITICAL_RE =
  /\b(?:(?:maquina|equipamento|seladora|envasadora|dosadora|empacotadora|rotuladora|datador\w*|embaladora|arqueadora|esteira|tunel|linha|producao|fabrica|operacao)\s+(?:esta\s+|ta\s+|ficou\s+|totalmente\s+|completamente\s+|toda\s+)?(?:parad[ao]s?|parou(?:\s+de\s+funcionar)?|travad[ao]s?|travou|queimou|queimad[ao]|nao\s+(?:liga|funciona|sela|envasa|anda|aquece)|sem\s+funcionar)|parou\s+de\s+funcionar|parou\s+tudo|parou\s+a\s+producao|parou\s+a\s+linha|parada\s+total|producao\s+parada|linha\s+parada|maquina\s+parada|equipamento\s+parado|emergencia|prioridade\s+critica)\b/;

const SERVICE_PRIORITY_HIGH_RE =
  /\b(?:urgent[ei]\w*|urgencia|prioridade\s+alta|com\s+pressa|muito\s+atrasad[ao]|entrega\s+atrasada|pedido\s+atrasado|nao\s+chegou|nao\s+recebemos|nao\s+recebi|veio\s+(?:quebrad[ao]|danificad[ao]|errad[ao]|faltando)|avaria|curto[\s-]circuito|faisca|fumaca|vazando|vazamento|choque)\b/;

/**
 * Normaliza texto livre de triagem (remove acentos e caixa) para inferência determinística
 * de prioridade operacional sem chamadas extras de IA.
 */
function normalizeServiceTriageText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extrai apenas os campos preenchidos relevantes da triagem (ignorando metadados `_...`
 * e placeholders como `Aguardando...`) para compor o contexto textual de prioridade.
 */
export function extractServiceTriageContextText(
  collectedData?: Record<string, { value?: string; status?: string } | string | null | undefined> | null,
  extraTexts?: ReadonlyArray<string | null | undefined>,
): string {
  const parts: string[] = [];

  if (collectedData && typeof collectedData === "object") {
    for (const [key, entry] of Object.entries(collectedData)) {
      if (!key || key.startsWith("_")) continue;
      if (typeof entry === "string") {
        const trimmed = entry.trim();
        if (trimmed && trimmed !== "Aguardando...") parts.push(trimmed);
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      if (entry.status === "pending") continue;
      const val = typeof entry.value === "string" ? entry.value.trim() : "";
      if (val && val !== "Aguardando...") {
        parts.push(val);
      }
    }
  }

  if (Array.isArray(extraTexts)) {
    for (const item of extraTexts) {
      if (typeof item === "string" && item.trim()) {
        parts.push(item.trim());
      }
    }
  }

  return parts.join(" | ");
}

/**
 * Infere a prioridade inicial de um chamado Pós-Venda / Suporte Técnico a partir do relato
 * já coletado na triagem do cliente:
 * - `critica`: máquina/equipamento/linha/produção parada, parou de funcionar ou não liga/aquece
 * - `alta`: urgência explícita, atraso de entrega/pedido não recebido, avaria/curto/vazamento
 * - `normal`: padrão para demais atendimentos
 */
export function inferServicePriorityFromTriageText(rawText?: string | null): ServicePriority {
  if (!rawText || typeof rawText !== "string") return "normal";
  const normalized = normalizeServiceTriageText(rawText);
  if (!normalized) return "normal";

  if (
    !SERVICE_PRIORITY_NEGATED_STOP_RE.test(normalized) &&
    SERVICE_PRIORITY_CRITICAL_RE.test(normalized)
  ) {
    return "critica";
  }

  if (SERVICE_PRIORITY_HIGH_RE.test(normalized)) {
    return "alta";
  }

  return "normal";
}
