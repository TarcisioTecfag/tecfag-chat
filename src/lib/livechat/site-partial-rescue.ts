import {
  assessIndustrialReadiness,
  INDUSTRIAL_REVIEW_FUNNEL,
  INDUSTRIAL_ROUTES,
  isIndustrialSubflow,
  type CollectedFields,
  type IndustrialRoute,
  type RequiredField,
  type TriageStage,
} from "../triage/industrial-policy";

const VALID_REQUIRED_FIELDS = new Set<RequiredField>([
  "name",
  "document",
  "request",
  "application",
  "production",
]);

function normalizeMissingFields(raw: unknown): RequiredField[] {
  if (!Array.isArray(raw)) return [];
  const out: RequiredField[] = [];
  for (const item of raw) {
    if (typeof item === "string" && VALID_REQUIRED_FIELDS.has(item as RequiredField)) {
      if (!out.includes(item as RequiredField)) {
        out.push(item as RequiredField);
      }
    }
  }
  return out;
}

export interface SitePartialRescueContext {
  hasRealInterest: boolean;
  interestText: string;
  routeForWhatsapp: IndustrialRoute | null;
  routeForFallbackApproval: IndustrialRoute;
  missingFields: RequiredField[];
}

/**
 * Extrai a rota parcial e os campos faltantes reais de uma triagem do Site abandonada
 * pelo visitante no meio da coleta:
 * - Preserva `subflow` / `targetFunnel` / `missingFields` reais ao migrar para o WhatsApp;
 * - No fallback de aprovação humana (quando não é possível enviar no WhatsApp), mantém
 *   `reason: "site_partial_abandonment"` e os campos faltantes reais para nunca fingir 100% concluído.
 */
export function resolveSitePartialRescueContext(
  meta: Record<string, unknown> | null | undefined,
  collectedData: CollectedFields,
): SitePartialRescueContext {
  const safeMeta = meta || {};
  const interestText = String(
    collectedData["MÁQUINA / PEÇA / INTERESSE"]?.value ||
      collectedData["SOLICITAÇÃO"]?.value ||
      collectedData["PRODUTO DE INTERESSE"]?.value ||
      "",
  ).trim();
  const hasRealInterest = interestText.length >= 2 && !/^aguardando/i.test(interestText);

  const rawSubflow = safeMeta.subflow;
  const subflow = isIndustrialSubflow(rawSubflow) ? rawSubflow : null;
  const metaMissing = normalizeMissingFields(safeMeta.missingFields);

  if (subflow) {
    const policy = INDUSTRIAL_ROUTES[subflow];
    const funnelStage = (
      typeof safeMeta.funnelStage === "string" && safeMeta.funnelStage.trim()
        ? safeMeta.funnelStage.trim()
        : policy.stage
    ) as TriageStage;
    const routeForWhatsapp: IndustrialRoute = {
      subflow,
      funnelStage,
      targetFunnel: policy.funnel,
      needsReview: false,
      reason: "previous_route",
    };
    const computedMissing = assessIndustrialReadiness(routeForWhatsapp, collectedData).missing;
    const missingFields = metaMissing.length > 0 ? metaMissing : computedMissing;

    const routeForFallbackApproval: IndustrialRoute = {
      subflow,
      funnelStage,
      targetFunnel: policy.funnel,
      needsReview: true,
      reason: "site_partial_abandonment",
    };
    return {
      hasRealInterest,
      interestText,
      routeForWhatsapp,
      routeForFallbackApproval,
      missingFields,
    };
  }

  return {
    hasRealInterest,
    interestText,
    routeForWhatsapp: null,
    routeForFallbackApproval: {
      subflow: "5A_CLIENTE",
      funnelStage: "outros",
      targetFunnel: INDUSTRIAL_REVIEW_FUNNEL,
      needsReview: true,
      reason: "site_partial_abandonment",
    },
    missingFields: metaMissing,
  };
}

export function formatSitePartialWhatsappFallbackReason(reason?: string | null): string {
  const code = String(reason || "")
    .trim()
    .toLowerCase();
  if (!code) return "não foi possível retomar automaticamente pelo WhatsApp";
  if (code === "missing_phone") return "visitante não informou telefone válido para WhatsApp";
  if (code === "site_whatsapp_mid_triage_template_not_approved") {
    return "template oficial de continuação do Site não está aprovado/configurado";
  }
  if (code === "meta_template_send_failed" || code === "whatsapp_free_text_send_failed") {
    return "falha no disparo automático para o WhatsApp (Meta)";
  }
  if (code === "site_conversation_unavailable") {
    return "conversa do Site já estava encerrada ou atribuída";
  }
  return "não foi possível migrar automaticamente para o WhatsApp";
}
