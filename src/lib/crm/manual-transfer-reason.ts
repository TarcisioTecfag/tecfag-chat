import { getAiPersona } from "../ai-persona";

export const MANUAL_TRANSFER_REASONS = [
  {
    code: "perfil_linha_diferente",
    label: "Lead pertence a outra linha / setor (Semi × Personnalité / Peças / Suporte)",
  },
  {
    code: "carteira_cliente_existente",
    label: "Cliente já pertence à carteira / atendimento de outro vendedor",
  },
  {
    code: "redistribuicao_carga_ou_ausencia",
    label: "Redistribuição de carteira / férias / ausência",
  },
  {
    code: "especialidade_tecnica_ou_projeto",
    label: "Necessita especialista técnico ou consultor de projetos",
  },
  {
    code: "qualificacao_sdr_concluida",
    label: "Qualificação SDR concluída — passagem ao comercial",
  },
  {
    code: "solicitacao_do_cliente",
    label: "Solicitação direta do cliente",
  },
  {
    code: "outro",
    label: "Outro motivo (especificar abaixo)",
  },
] as const;

export type ManualTransferReasonCode =
  (typeof MANUAL_TRANSFER_REASONS)[number]["code"];

export const MIN_MANUAL_TRANSFER_TEXT_LENGTH = 5;

export interface ManualTransferReasonPayload {
  reasonCode: ManualTransferReasonCode;
  reasonText: string;
}

export interface ValidatedManualTransferReason {
  reasonCode: ManualTransferReasonCode;
  reasonLabel: string;
  reasonText: string;
  formattedReason: string;
}

/**
 * Motivo obrigatório em transferências manuais (R5) é aplicado automaticamente
 * em tenants com política comercial industrial (sem alterar a operação em produção da Valem).
 */
export function isManualTransferReasonRequired(tenantId: string | null | undefined): boolean {
  if (!tenantId) return false;
  return getAiPersona(tenantId).triagePolicy === "industrial";
}

export function getManualTransferReasonLabel(
  code: string | null | undefined,
): string | null {
  if (!code) return null;
  const clean = code.trim();
  const found = MANUAL_TRANSFER_REASONS.find((item) => item.code === clean);
  return found?.label ?? null;
}

export function validateManualTransferReason(input: {
  reasonCode?: string | null;
  reasonText?: string | null;
}):
  | { ok: true; value: ValidatedManualTransferReason }
  | { ok: false; code: "TRANSFER_REASON_REQUIRED"; error: string } {
  const cleanCode = typeof input.reasonCode === "string" ? input.reasonCode.trim() : "";
  const cleanText = typeof input.reasonText === "string" ? input.reasonText.trim() : "";
  const matched = MANUAL_TRANSFER_REASONS.find((item) => item.code === cleanCode);

  if (!matched) {
    return {
      ok: false,
      code: "TRANSFER_REASON_REQUIRED",
      error:
        "Informe o motivo da transferência: selecione uma opção da lista e complemente por escrito antes de concluir.",
    };
  }

  if (cleanText.length < MIN_MANUAL_TRANSFER_TEXT_LENGTH) {
    return {
      ok: false,
      code: "TRANSFER_REASON_REQUIRED",
      error: `Complemente o motivo da transferência por escrito (mínimo de ${MIN_MANUAL_TRANSFER_TEXT_LENGTH} caracteres).`,
    };
  }

  return {
    ok: true,
    value: {
      reasonCode: matched.code,
      reasonLabel: matched.label,
      reasonText: cleanText,
      formattedReason: `${matched.label} — ${cleanText}`,
    },
  };
}
