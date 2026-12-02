export interface FormattedReason {
  title: string;
  description: string;
}

export function formatAttributionReason(
  reasonCode: string | null | undefined,
  context?: {
    primaryCampaign?: string | null;
    secondaryCampaign?: string | null;
    candidateCount?: number;
  },
): FormattedReason | null {
  const code = String(reasonCode || "").trim();
  if (!code) return null;

  switch (code) {
    case "ambiguous_rule_no_rd_match_yet": {
      const pair =
        context?.primaryCampaign && context?.secondaryCampaign
          ? `"${context.primaryCampaign}" ou "${context.secondaryCampaign}"`
          : "2 campanhas diferentes";
      return {
        title: "Frase compartilhada por 2 campanhas (sem formulário RD nos 3 min)",
        description: `Essa frase pode vir de ${pair}. Como nenhum formulário do RD chegou dentro dos 3 minutos automáticos, abra a análise para ver a conversa, conferir leads RD próximos e escolher a origem correta.`,
      };
    }
    case "multiple_rd_candidates_in_window":
    case "multiple_candidates_in_window":
    case "collision_multiple_candidates":
      return {
        title:
          context?.candidateCount && context.candidateCount >= 2
            ? `Empate entre ${context.candidateCount} leads do RD no mesmo DDD e horário`
            : "Empate entre 2 ou mais leads do RD no mesmo DDD e horário",
        description:
          "Mais de uma pessoa preencheu o formulário nesse fluxo e DDD quase ao mesmo tempo. Abra a análise para comparar a conversa com os leads candidatos e escolher o correto.",
      };
    case "multiple_wa_candidates_in_window":
      return {
        title: "Mais de uma conversa WhatsApp no mesmo DDD e horário",
        description:
          "O formulário do RD chegou, mas havia duas ou mais conversas recentes no mesmo DDD. Abra a análise para confirmar qual conversa pertence a este lead.",
      };
    case "auto_merge_disabled":
      return {
        title: "Correspondência pronta aguardando sua aprovação",
        description:
          "A unificação automática está desligada nas configurações — confira os dados lado a lado e aprove se for a mesma pessoa.",
      };
    case "phrase_only_no_rd_match_yet":
      return {
        title: "Campanha identificada pela frase inicial do WhatsApp",
        description:
          "Nenhum formulário do RD havia chegado no momento da mensagem; a campanha da frase foi aplicada e será enriquecida automaticamente caso o RD chegue depois.",
      };
    case "exact_phone_rd_confirmed":
      return {
        title: "Confirmado automaticamente pelo mesmo telefone no RD",
        description:
          "O webhook do RD Marketing chegou logo depois com o mesmo número do WhatsApp e completou a origem, campanha e UTMs no card.",
      };
    case "rd_delayed_auto_merged":
      return {
        title: "Unificado automaticamente quando o RD atrasado chegou",
        description:
          "O cliente chamou primeiro no WhatsApp e o formulário do RD chegou minutos depois; o sistema cruzou frase, DDD e horário e unificou sem duplicar.",
      };
    case "already_same_contact":
      return {
        title: "Mesmo contato já existente no CRM",
        description: "O telefone do formulário já correspondia ao mesmo contato do WhatsApp.",
      };
    default: {
      // Nunca exibir código snake_case cru na tela de Marketing
      if (/^[a-z0-9_]+$/i.test(code) && code.includes("_")) {
        return {
          title: "Aguardando conferência manual",
          description:
            "Abra a análise completa para comparar a conversa do cliente, os cards do CRM e as conversões do RD.",
        };
      }
      return {
        title: code,
        description: code,
      };
    }
  }
}

export function formatTimeDeltaBr(deltaSeconds: number | null | undefined): string {
  if (deltaSeconds === null || deltaSeconds === undefined || !Number.isFinite(deltaSeconds)) {
    return "—";
  }
  const abs = Math.abs(Math.round(deltaSeconds));
  const dir = deltaSeconds >= 0 ? "após o formulário" : "antes do formulário";
  if (abs < 60) return `${abs}s ${dir}`;
  const min = Math.floor(abs / 60);
  const remSec = abs % 60;
  if (min < 60) return remSec > 0 ? `${min}min ${remSec}s ${dir}` : `${min}min ${dir}`;
  const hrs = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${hrs}h ${remMin}min ${dir}` : `${hrs}h ${dir}`;
}

export function formatCurrencyBrl(value: number | null | undefined): string {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return "R$ 0,00";
  return num.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function formatDealStatusLabel(
  status: string | null | undefined,
  isArchived?: boolean,
): string {
  if (isArchived || status === "paused") return "Arquivado (Lixeira)";
  switch (status) {
    case "open":
      return "Em aberto";
    case "won":
      return "Vendido";
    case "lost":
      return "Perdido";
    default:
      return status || "—";
  }
}

export function buildReadableUtmList(input: {
  source?: string | null;
  campaign?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  utmTerm?: string | null;
  landingPage?: string | null;
}): Array<{ label: string; value: string; isUrl?: boolean }> {
  const rows: Array<{ label: string; value: string; isUrl?: boolean }> = [];
  if (input.source) rows.push({ label: "Fonte (CRM)", value: input.source });
  if (input.campaign) rows.push({ label: "Campanha (CRM)", value: input.campaign });
  if (input.utmSource) rows.push({ label: "Origem do Tráfego", value: input.utmSource });
  if (input.utmMedium) rows.push({ label: "Mídia", value: input.utmMedium });
  if (input.utmCampaign) rows.push({ label: "Campanha do Anúncio", value: input.utmCampaign });
  if (input.utmContent) rows.push({ label: "Anúncio / Criativo", value: input.utmContent });
  if (input.utmTerm) rows.push({ label: "Conjunto / Palavra-chave", value: input.utmTerm });
  if (input.landingPage) {
    rows.push({ label: "Página de Entrada", value: input.landingPage, isUrl: true });
  }
  return rows;
}
