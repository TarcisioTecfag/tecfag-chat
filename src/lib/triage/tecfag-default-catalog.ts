import defaultCatalogData from "./tecfag-default-catalog.json";
import {
  DESTINATION_KEYS,
  INDUSTRIAL_DESTINATIONS,
  resolveIndustrialDestination,
  setIndustrialDestination,
  setIndustrialSectorDestination,
  type IndustrialDestinationKey,
  type IndustrialMachine,
  type IndustrialSettings,
} from "./industrial-settings";

import type { NonWorkingCalendarDay } from "./industrial-business-hours";

export interface IndustrialChoices {
  sectors: { id: string; name: string }[];
  pipelines: { id: string; name: string }[];
  stages: { id: string; name: string; pipelineId: string }[];
  serverNowIso?: string;
  upcomingNonWorkingDays?: NonWorkingCalendarDay[];
}

export const TECFAG_DEFAULT_CATALOG: IndustrialMachine[] =
  defaultCatalogData as IndustrialMachine[];

export function getDefaultIndustrialCatalog(): IndustrialMachine[] {
  return TECFAG_DEFAULT_CATALOG.map((item) => ({
    ...item,
    aliases: [...(item.aliases || [])],
  }));
}

function norm(text: string): string {
  return (text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export const MACHINE_CATEGORY_OPTIONS = [
  { value: "ALL", label: "Todas as Categorias" },
  { value: "Seladoras", label: "Seladoras" },
  { value: "Empacotadoras & Flow Pack", label: "Empacotadoras & Flow Pack" },
  { value: "Envasadoras & Dosadoras", label: "Envasadoras & Dosadoras" },
  { value: "Rotuladoras", label: "Rotuladoras" },
  { value: "Datadores & Codificadores", label: "Datadores & Codificadores" },
  { value: "Arqueadoras & Cintadoras", label: "Arqueadoras & Cintadoras" },
  { value: "Encapsuladoras & Contadoras", label: "Encapsuladoras & Contadoras" },
  { value: "Termoformadoras & Blister", label: "Termoformadoras & Blister" },
  { value: "Rosqueadeiras & Tampadoras", label: "Rosqueadeiras & Tampadoras" },
  { value: "Túneis & Encolhimento", label: "Túneis & Encolhimento" },
  { value: "Encaixotadoras & Fechadoras", label: "Encaixotadoras & Fechadoras" },
  { value: "Outros Equipamentos", label: "Outros Equipamentos" },
] as const;

export function inferMachineCategory(machine: IndustrialMachine): string {
  const n = norm(`${machine.name} ${machine.code}`);
  if (/\b(seladora|selar|selagem)\b/.test(n) || n.includes("pamqsl")) {
    return "Seladoras";
  }
  if (
    /\b(empacotadora|flow\s*pack|enfardadeira|embaladora)\b/.test(n) ||
    n.includes("pamqfp") ||
    n.includes("pamqgp")
  ) {
    return "Empacotadoras & Flow Pack";
  }
  if (
    /\b(envasadora|dosadora|enchedora|envase|dosador)\b/.test(n) ||
    n.includes("pamqev") ||
    n.includes("pamqds")
  ) {
    return "Envasadoras & Dosadoras";
  }
  if (/\b(rotuladora|rotulador|rotulagem)\b/.test(n) || n.includes("pamqrt")) {
    return "Rotuladoras";
  }
  if (/\b(datador|datadora|codificador|inkjet|laser)\b/.test(n) || n.includes("pamqdt")) {
    return "Datadores & Codificadores";
  }
  if (/\b(arqueadora|arquear|cintar|cintadora)\b/.test(n) || n.includes("pamqar")) {
    return "Arqueadoras & Cintadoras";
  }
  if (/\b(encapsuladora|contadora|drageadeira|blister)\b/.test(n)) {
    return "Encapsuladoras & Contadoras";
  }
  if (/\b(termoformadora|skin|vacuum\s*forming)\b/.test(n)) {
    return "Termoformadoras & Blister";
  }
  if (/\b(rosqueadeira|tampadora|recravadeira)\b/.test(n)) {
    return "Rosqueadeiras & Tampadoras";
  }
  if (/\b(tunel|encolhimento| Valvula|strech|stretch|envolvedora)\b/i.test(n)) {
    return "Túneis & Encolhimento";
  }
  if (/\b(encaixotadora|armadora|fechadora\s*de\s*caixa|paletizadora)\b/.test(n)) {
    return "Encaixotadoras & Fechadoras";
  }
  return "Outros Equipamentos";
}

export const DESTINATION_DETAILS: Record<
  IndustrialDestinationKey,
  {
    title: string;
    subtitle: string;
    whenTriggered: string;
    flowBadge: string;
    fluxosFolderName: string;
    sectorKeywords: string[];
    pipelineKeywords: string[];
    stageKeywords?: string[];
  }
> = {
  MAQUINAS: {
    title: "Máquinas (Linha Semi-Industrial)",
    subtitle: "Demandas comerciais de equipamentos Semi-Industriais confirmados no catálogo",
    whenTriggered:
      "Acionado quando o Decisor IA confirma um equipamento ativo da linha Semi-Industrial com confiança ≥ 95% e capacidade compatível.",
    flowBadge: "Fluxo 1 • Comercial",
    fluxosFolderName: "Pasta Máquinas",
    sectorKeywords: ["maquinas", "maquina", "comercial", "vendas", "tecfag"],
    pipelineKeywords: ["funil cwr", "cwr", "funil maquinas", "maquinas", "semi"],
    stageKeywords: ["atender", "leads recebidos", "recebido", "triagem", "entrada", "novo"],
  },
  PERSONNALITE: {
    title: "Personnalité (Projetos Industriais)",
    subtitle: "Equipamentos industriais de alta capacidade e linhas completas Personnalité",
    whenTriggered:
      "Acionado quando o Decisor IA confirma um equipamento ativo da linha Personnalité com confiança ≥ 95% e capacidade compatível.",
    flowBadge: "Fluxo 1 • Industrial",
    fluxosFolderName: "Pasta Personnalité",
    sectorKeywords: ["personnalite", "personalite", "projetos", "comercial", "tecfag"],
    pipelineKeywords: ["funil cwr", "cwr", "personnalite", "personalite", "projetos"],
    stageKeywords: ["atender", "leads recebidos", "recebido", "triagem", "entrada", "novo"],
  },
  PECAS: {
    title: "Peças & Insumos de Reposição",
    subtitle: "Solicitações de peças, componentes, bobinas, teflon e resistência",
    whenTriggered:
      "Acionado quando o cliente solicita compra de peças de reposição ou componentes avulsos para equipamentos.",
    flowBadge: "Fluxo 1 • Peças",
    fluxosFolderName: "Pasta Peças",
    sectorKeywords: ["pecas", "peca", "pos-venda", "assistencia", "comercial", "tecfag"],
    pipelineKeywords: ["pecas", "insumos"],
    stageKeywords: ["leads recebidos", "recebido", "triagem", "entrada", "novo"],
  },
  FINANCEIRO: {
    title: "Financeiro (Boleto, NF e Cobrança)",
    subtitle: "2ª via de boleto, XML/Nota Fiscal financeira, renegociação e comprovantes",
    whenTriggered:
      "Unifica os assuntos 2A (Boleto), 2B (Nota Fiscal) e 2C (Outros assuntos financeiros) na Pasta Financeiro da escala de Fluxos.",
    flowBadge: "Fluxo 2 • Financeiro",
    fluxosFolderName: "Pasta Financeiro",
    sectorKeywords: ["financeiro", "cobranca", "faturamento", "administrativo", "comercial"],
    pipelineKeywords: ["financeiro", "cobranca"],
    stageKeywords: ["contato", "leads recebidos", "recebido", "triagem", "entrada", "novo"],
  },
  "3_AT": {
    title: "Assistência Técnica & Suporte",
    subtitle: "Manutenção, conserto, garantia, dúvidas técnicas e regulagem de máquina",
    whenTriggered:
      "Acionado quando o cliente relata defeito técnico, precisa de suporte operacional ou manutenção de máquina já adquirida.",
    flowBadge: "Fluxo 3 • Suporte Técnico",
    fluxosFolderName: "Pasta Assistência Técnica",
    sectorKeywords: ["suporte", "assistencia", "tecnica", "manutencao", "pos-venda", "comercial"],
    pipelineKeywords: ["suporte tecnico", "suporte", "assistencia", "tecnica", "pos-venda", "pos venda"],
    stageKeywords: ["triagem", "leads recebidos", "recebido", "entrada", "novo"],
  },
  POS_VENDA: {
    title: "Pós-Venda (Rastreio, Entrega e Pedidos)",
    subtitle: "Status de entrega, rastreio de transportadora, NF de pedido e trocas",
    whenTriggered:
      "Unifica os assuntos 4A (Rastrear Pedido), 4B (NF do Pedido) e Pós-Venda geral na Pasta Pós-Venda da escala de Fluxos.",
    flowBadge: "Fluxo 4 • Pós-Venda",
    fluxosFolderName: "Pasta Pós-Venda",
    sectorKeywords: ["pos-venda", "pos venda", "logistica", "atendimento", "suporte", "comercial"],
    pipelineKeywords: ["suporte tecnico", "suporte", "pos-venda", "pos venda", "entrega"],
    stageKeywords: ["triagem", "leads recebidos", "recebido", "entrada", "novo"],
  },
  REVIEW: {
    title: "Análise e Revisão Humana (Especialista SDR)",
    subtitle: "Triagens em análise quando o Fagner não teve certeza do destino ou que exigem validação humana",
    whenTriggered:
      "Acionado quando o Fagner não tem certeza da classificação, em casos de licitação/revenda, capital social ≥ R$ 350 mil em equipamento Semi-Industrial, máquina não comercializada, capacidade acima do catálogo ou quando o cliente pede atendente humano. Abre o card no Funil e Etapa configurados abaixo (ex: Funil SDR).",
    flowBadge: "Fluxo 5 • Revisão Humana",
    fluxosFolderName: "Pasta Análise e revisão humana",
    sectorKeywords: ["sdr", "analise", "revisao", "recepcao", "triagem", "atendimento", "comercial", "tecfag"],
    pipelineKeywords: ["funil sdr", "sdr", "triagem", "analise", "revisao"],
    stageKeywords: ["analise", "revisao", "triagem", "leads recebidos", "recebido"],
  },
};

function findBestPipelineByKeywords(
  pipelines: { id: string; name: string }[],
  keywords: string[],
) {
  for (const kw of keywords) {
    const kwNorm = norm(kw);
    if (!kwNorm) continue;
    const exact = pipelines.find((p) => norm(p.name) === kwNorm);
    if (exact) return exact;
    const partial = pipelines.find((p) => norm(p.name).includes(kwNorm));
    if (partial) return partial;
  }
  return undefined;
}

function findBestStageByKeywords(
  stages: { id: string; name: string; pipelineId: string }[],
  keywords: string[],
) {
  for (const kw of keywords) {
    const kwNorm = norm(kw);
    if (!kwNorm) continue;
    const exact = stages.find((st) => norm(st.name) === kwNorm);
    if (exact) return exact;
    const partial = stages.find((st) => norm(st.name).includes(kwNorm));
    if (partial) return partial;
  }
  return undefined;
}

export function resolveAutomaticSectorId(
  key: IndustrialDestinationKey,
  sectors: { id: string; name: string }[],
  existingSectorId?: string,
): string {
  if (existingSectorId && sectors.some((s) => s.id === existingSectorId)) {
    return existingSectorId;
  }
  const meta = DESTINATION_DETAILS[key];
  for (const kw of meta.sectorKeywords) {
    const kwNorm = norm(kw);
    const matched = sectors.find((s) => norm(s.name).includes(kwNorm));
    if (matched) return matched.id;
  }
  return sectors[0]?.id || existingSectorId || "";
}

export function autoMatchIndustrialDestinations(
  choices: IndustrialChoices,
  currentSettings: IndustrialSettings,
  overwriteExisting = false,
): IndustrialSettings {
  if (!choices.sectors.length) return currentSettings;

  let next = { ...currentSettings };

  for (const key of DESTINATION_KEYS) {
    const existing = resolveIndustrialDestination(next, key);
    const hasPipeline = Boolean(existing.destination?.pipelineId && existing.destination?.stageId);
    if (!overwriteExisting && existing.configured && !existing.conflict && existing.destination?.sectorId && hasPipeline) {
      continue;
    }

    const meta = DESTINATION_DETAILS[key];
    const policy = INDUSTRIAL_DESTINATIONS[key];

    const matchedSectorId = resolveAutomaticSectorId(
      key,
      choices.sectors,
      overwriteExisting ? undefined : existing.destination?.sectorId,
    );
    if (!matchedSectorId) continue;

    // 2. Encontrar melhor funil CRM respeitando estritamente a prioridade de pipelineKeywords
    let matchedPipeline = findBestPipelineByKeywords(choices.pipelines, meta.pipelineKeywords);
    if (!matchedPipeline && choices.pipelines.length > 0) {
      matchedPipeline = choices.pipelines[0];
    }

    if (!matchedPipeline) {
      if (!policy.createsDeal) {
        next = setIndustrialDestination(next, key, {
          sectorId: matchedSectorId,
        });
      }
      continue;
    }

    // 3. Encontrar melhor etapa de entrada daquele funil respeitando a prioridade de stageKeywords
    const stagesForPipeline = choices.stages.filter((st) => st.pipelineId === matchedPipeline!.id);
    const defaultStageKeywords =
      meta.stageKeywords && meta.stageKeywords.length > 0
        ? meta.stageKeywords
        : key === "REVIEW"
          ? ["analise", "revisao", "triagem", "leads recebidos", "recebido"]
          : ["leads recebidos", "recebido", "triagem", "entrada", "novo"];
    let matchedStage = findBestStageByKeywords(stagesForPipeline, defaultStageKeywords);
    if (!matchedStage && stagesForPipeline.length > 0) {
      matchedStage = stagesForPipeline[0];
    }

    if (matchedStage) {
      next = setIndustrialDestination(next, key, {
        sectorId: matchedSectorId,
        pipelineId: matchedPipeline.id,
        stageId: matchedStage.id,
      });
    } else if (!policy.createsDeal) {
      next = setIndustrialDestination(next, key, {
        sectorId: matchedSectorId,
      });
    }
  }

  // 4. Vincular automaticamente setores extras fora das 7 áreas oficiais quando houver funil equivalente (ex.: Projetos → FUNIL PROJETOS / ABORDAGEM)
  const boundSectorIds = new Set(
    DESTINATION_KEYS.map((key) => resolveIndustrialDestination(next, key).destination?.sectorId).filter(
      (id): id is string => Boolean(id),
    ),
  );
  for (const sector of choices.sectors) {
    if (boundSectorIds.has(sector.id)) continue;
    const existingExtra = next.sectorDestinations?.[sector.id];
    if (!overwriteExisting && existingExtra?.pipelineId && existingExtra?.stageId) continue;

    const sectorNorm = norm(sector.name);
    if (!sectorNorm.includes("projeto")) continue;

    const projetosPipeline = findBestPipelineByKeywords(choices.pipelines, [
      "funil projetos",
      "projetos",
    ]);
    if (!projetosPipeline) continue;
    const projetosStages = choices.stages.filter((st) => st.pipelineId === projetosPipeline.id);
    const projetosStage =
      findBestStageByKeywords(projetosStages, [
        "abordagem",
        "leads recebidos",
        "triagem",
        "entrada",
      ]) || projetosStages[0];
    if (projetosStage) {
      next = setIndustrialSectorDestination(next, sector.id, {
        pipelineId: projetosPipeline.id,
        stageId: projetosStage.id,
      });
    }
  }

  return next;
}
