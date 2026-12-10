/** Regras de triagem industrial compartilháveis por Site e WhatsApp. Sem IO. */
export const INDUSTRIAL_POLICY_VERSION = "industrial-v3";
export const INDUSTRIAL_REVIEW_FUNNEL = "Análise e revisão humana";
export const INDUSTRIAL_CURRICULUM_SOLIDES_URL = "https://grupotecfag.vagas.solides.com.br";
export const INDUSTRIAL_SUPPLIERS_EMAIL = "adm@tecfag.com.br";
export type TriageStage =
  | "triagem"
  | "assistencia_tecnica"
  | "pos_venda"
  | "maquinas"
  | "personalite"
  | "financeiro"
  | "pecas"
  | "outros"
  | "sem_resposta";
export type CollectedFields = Record<string, { value?: string; status?: string }>;

export const INDUSTRIAL_ROUTES = {
  MAQUINAS: {
    stage: "maquinas",
    funnel: "Máquinas",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request", "application", "production"],
  },
  PERSONNALITE: {
    stage: "personalite",
    funnel: "Personnalité",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request", "application", "production"],
  },
  PECAS: {
    stage: "pecas",
    funnel: "Peças",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request"],
  },
  "2A_BOLETO": {
    stage: "financeiro",
    funnel: "Financeiro",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request"],
  },
  "2B_NF": {
    stage: "financeiro",
    funnel: "Financeiro",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request"],
  },
  "2C_OUTROS": {
    stage: "financeiro",
    funnel: "Financeiro",
    createsDeal: false,
    action: "handoff",
    fields: ["name", "request"],
  },
  "3_AT": {
    stage: "assistencia_tecnica",
    funnel: "Assistência Técnica",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "request"],
  },
  "3_AT_TERCEIROS": {
    stage: "outros",
    funnel: "Assistência Técnica (Terceiros)",
    createsDeal: false,
    action: "inform",
    fields: [],
  },
  "4A_RASTREAR": {
    stage: "pos_venda",
    funnel: "Pós-Venda",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request"],
  },
  "4B_NF": {
    stage: "pos_venda",
    funnel: "Pós-Venda",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request"],
  },
  POS_VENDA: {
    stage: "pos_venda",
    funnel: "Pós-Venda",
    createsDeal: true,
    action: "handoff",
    fields: ["name", "document", "request"],
  },
  "5A_CLIENTE": {
    stage: "outros",
    funnel: INDUSTRIAL_REVIEW_FUNNEL,
    createsDeal: false,
    action: "review",
    fields: [],
  },
  "5B_CURRICULO": {
    stage: "outros",
    funnel: "Currículos",
    createsDeal: false,
    action: "inform",
    fields: [],
  },
  "5C_COMPRAS": {
    stage: "outros",
    funnel: "Compras / Fornecedores",
    createsDeal: false,
    action: "inform",
    fields: [],
  },
} as const;

export type IndustrialSubflow = keyof typeof INDUSTRIAL_ROUTES;
export type IndustrialFunnel = (typeof INDUSTRIAL_ROUTES)[IndustrialSubflow]["funnel"];
export const INDUSTRIAL_FUNNELS = [
  ...new Set(
    Object.values(INDUSTRIAL_ROUTES)
      .filter((route) => route.action !== "inform")
      .map((route) => route.funnel),
  ),
];

/** Compatibilidade somente do núcleo industrial; não altera a política dos demais tenants. */
const LEGACY_INDUSTRIAL_FUNNELS: Record<string, string> = {
  "Fin. Boleto": "Financeiro",
  "Fin. Nota Fiscal": "Financeiro",
  "Fin. Outros": "Financeiro",
  "Pós-Venda Rastreio": "Pós-Venda",
  "Pós-Venda - NF do Pedido": "Pós-Venda",
  "Pós-Venda Geral": "Pós-Venda",
  "Pós venda": "Pós-Venda",
  "Pos venda": "Pós-Venda",
  "Suporte Técnico": "Assistência Técnica",
  "Suporte Tecnico": "Assistência Técnica",
  "Atendimento Geral": INDUSTRIAL_REVIEW_FUNNEL,
};
export function normalizeIndustrialFunnel(value: string): string {
  const normalized = normalizeTriageText(value);
  return (
    Object.entries(LEGACY_INDUSTRIAL_FUNNELS).find(
      ([name]) => normalizeTriageText(name) === normalized,
    )?.[1] ||
    INDUSTRIAL_FUNNELS.find((name) => normalizeTriageText(name) === normalized) ||
    value
  );
}
export function normalizeIndustrialFunnels(values: readonly string[]): string[] {
  return [
    ...new Set(values.filter((value) => typeof value === "string").map(normalizeIndustrialFunnel)),
  ];
}
export type RequiredField = "name" | "document" | "request" | "application" | "production";
export interface SystemOperatorCandidate {
  id: string;
  name: string;
  email?: string;
  funnels?: string[];
  sectorName?: string;
  isOnLeave?: boolean;
  /**
   * Indica se o operador participa ativamente da escala de atendimento/rodízio do tenant.
   * Quando explicitamente `false` (ex.: operador removido da escala ou com carteira limpa),
   * NUNCA pode ser oferecido proativamente nem receber transferência nominal direta sem revisão SDR.
   */
  isInActiveFlow?: boolean;
  status?: string;
}
export type DirectOperatorIntent =
  | "direct_transfer"
  | "confirm_absent_transfer"
  | "offer_transfer"
  | "past_reference_only"
  | "ambiguous_homonym"
  | "not_found";
export interface DirectOperatorAiDecision {
  intent?: DirectOperatorIntent | null;
  citedName?: string | null;
  matchedOperatorId?: string | null;
  matchedOperatorName?: string | null;
}
export interface DirectOperatorTarget {
  id: string;
  name: string;
  isAbsent: boolean;
  primaryFunnel: IndustrialFunnel | null;
}
export interface ResolvedDirectOperator {
  status:
    | "matched"
    | "offer_transfer"
    | "operator_absent"
    | "operator_out_of_flow"
    | "past_reference_only"
    | "ambiguous_homonym"
    | "not_found"
    | "none";
  citedName: string | null;
  operator: DirectOperatorTarget | null;
  homonyms?: Array<{ id: string; name: string; funnels: string[] }>;
}
export interface IndustrialRoute {
  subflow: IndustrialSubflow | null;
  funnelStage: TriageStage;
  targetFunnel: IndustrialFunnel | null;
  needsReview: boolean;
  reason:
    | "intent"
    | "declared_route"
    | "previous_route"
    | "unknown"
    | "human_requested"
    | "direct_operator_requested"
    | "direct_operator_not_found"
    | "direct_operator_out_of_flow"
    | "specialist_review"
    | "site_partial_abandonment"
    | "third_party_contact_referral"
    | "classification_pending";
  targetOperator?: DirectOperatorTarget | null;
}

export function normalizeTriageText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function collectedValue(data: CollectedFields, ...keys: string[]): string {
  for (const key of keys) {
    const entry = data[key];
    if (entry?.status === "pending" || typeof entry?.value !== "string") continue;
    const value = entry.value.trim();
    const normalized = normalizeTriageText(value);
    if (
      normalized &&
      !/^(?:aguardando.*|nao informado|nao informada|mantem.*|n\/a|nenhum|nenhuma|true|false|sim|nao)$/i.test(
        normalized,
      )
    )
      return value;
  }
  return "";
}

export function isIndustrialSubflow(value: unknown): value is IndustrialSubflow {
  return typeof value === "string" && Object.hasOwn(INDUSTRIAL_ROUTES, value);
}

/** Identifica subfluxos puramente informativos/não-lead (currículos, fornecedores/parcerias e manutenção de equipamentos de terceiros). */
export function isIndustrialInformativeSubflow(value?: string | null): boolean {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return code === "5B_CURRICULO" || code === "5C_COMPRAS" || code === "3_AT_TERCEIROS";
}

function declaredSubflow(value?: string | null): IndustrialSubflow | null {
  if (isIndustrialSubflow(value)) return value;
  const normalized = normalizeTriageText(value || "");
  // Rótulos antigos preservam o assunto específico; o destino novo continua unificado.
  const legacy: Record<string, IndustrialSubflow> = {
    "Fin. Boleto": "2A_BOLETO",
    "Fin. Nota Fiscal": "2B_NF",
    "Fin. Outros": "2C_OUTROS",
    "Pós-Venda Rastreio": "4A_RASTREAR",
    "Pós-Venda - NF do Pedido": "4B_NF",
    "Pós-Venda Geral": "POS_VENDA",
    "Atendimento Geral": "5A_CLIENTE",
    Financeiro: "2C_OUTROS",
    "Pós-Venda": "POS_VENDA",
  };
  const old = Object.entries(legacy).find(([name]) => normalizeTriageText(name) === normalized);
  if (old) return old[1];
  return (
    (Object.keys(INDUSTRIAL_ROUTES) as IndustrialSubflow[]).find(
      (key) => normalizeTriageText(INDUSTRIAL_ROUTES[key].funnel) === normalized,
    ) || null
  );
}

/** Não confundir solicitação de manual com compra de "seladora manual". */
function isTechnicalDocument(text: string): boolean {
  if (/\b(?:esquema|diagrama) eletric\w*\b/.test(text)) return true;
  return (
    /\bmanua(?:l|is)\b/.test(text) &&
    (/\b(?:do|da|o|um|seu|pdf|copia|instrucoes|tecnico) manual\b/.test(text) ||
      /\bmanual (?:d[aoe]|de instrucoes|tecnico)\b/.test(text) ||
      (/\b(?:preciso|quero|envia|enviar|manda|mandar|perdi|solicito)\b/.test(text) &&
        !/\b(?:seladora|envasadora|dosadora|rotuladora|maquina|arqueadora|embaladora) manual\b/.test(
          text,
        )))
  );
}

/**
 * Remove menções de "peça(s)" / "insumo(s)" que representam o produto que o cliente embala,
 * o ramo de atuação (ex.: autopeças, frigorífico, laticínios), dimensões físicas ou unidade de
 * produtividade — evitando confundir compra de máquina com setor de Peças de reposição.
 */
export function stripNonReplacementPartsContext(normalizedText: string): string {
  if (!normalizedText) return "";
  return normalizedText
    // 1. Objeto de verbo/substantivo de embalagem ou processamento ("embalar peças de carro", "embalagem de peças")
    .replace(
      /\b(?:embalar|empacotar|ensacar|selar|envasar|dosar|rotular|datar|codificar|encaixotar|enfardar|encolher|processar|plastificar|etiquetar|contar|(?:embalagem|embalagens)\s+(?:de|para))\s+(?:as\s+|os\s+|umas?\s+|uns\s+|minhas?\s+|meus?\s+|nossas?\s+|nossos?\s+|varias?\s+|diversas?\s+|\d+(?:[.,]\d+)?\s+)?(?:pecas?|insumos?|correias?|sensores?|resistencias?|roletes?)\b(?:\s+(?:de|da|do|das|dos|automotiv[ao]s?|plastic[ao]s?|metalic[ao]s?|agricolas?|hospitalares?|alimentici[ao]s?|pequen[ao]s?|grandes?|usinad[ao]s?|injetad[ao]s?|avuls[ao]s?)(?:\s+[a-z0-9]+){0,2})?/g,
      " ",
    )
    // 2. "peças (pequenas) para embalar/empacotar/selar..."
    .replace(
      /\b(?:pecas?|insumos?)(?:\s+(?:pequen[ao]s?|grandes?|avuls[ao]s?|divers[ao]s?|variad[ao]s?|individuais?|automotiv[ao]s?|plastic[ao]s?|metalic[ao]s?))?\s+para\s+(?:embalar|empacotar|ensacar|selar|envasar|dosar|rotular|datar|codificar|encaixotar|enfardar|encolher|plastificar|etiquetar)\b/g,
      " ",
    )
    // 3. Máquina/solução/linha PARA peças ("máquina para peças automotivas", "seladora a vácuo para peças")
    .replace(
      /\b(?:maquinas?|equipamentos?|soluc(?:ao|oes)|linhas?|seladoras?|envasadoras?|dosadoras?|empacotadoras?|rotuladoras?|embaladoras?|datador\w*|tuneis|tunel|personnalite|personalite)\s+(?:[a-z0-9]+\s+){0,4}para\s+(?:as\s+|os\s+)?(?:pecas?|insumos?)\b/g,
      (match) => match.replace(/\bpara\s+(?:as\s+|os\s+)?(?:pecas?|insumos?)\b$/, ""),
    )
    // 4. Unidade de produtividade/contagem ("500 peças por hora", "300 peças/dia", "quantas peças", "10 a 20 peças")
    .replace(
      /\b(?:\d+(?:[.,]\d+)*(?:\s*(?:a|ate|mil))?\s*(?:\d+(?:[.,]\d+)*)?|quantas?|cerca de \d+|aproximadamente \d+)\s*pecas?\s*(?:\/|por\s+|ao\s+|na\s+|no\s+|a\s+)(?:min(?:uto)?s?|h|hr|horas?|dias?|semanas?|mes(?:es)?|turnos?|lotes?|caixas?|pacotes?|embalagens?|sacos?)\b/g,
      " ",
    )
    .replace(/\bquantas?\s+pecas?\b/g, " ")
    // 5. Medidas / peso / diagnóstico incerto ("altura da peça", "a peça pesa 30g", "não sabemos se alguma peça danificada")
    .replace(
      /\b(?:altura|largura|comprimento|espessura|tamanho|dimens(?:ao|oes)|medidas?|peso)\s+(?:aproximad[ao]s?\s+)?(?:da|das|de cada)\s+pecas?\b/g,
      " ",
    )
    .replace(
      /\b(?:a|as|cada|essa|essas|esta|estas|nossa|nossas)\s+pecas?\s+(?:tem|mede|medem|pesa|pesam|possui|possuem|e de|sao de)\b/g,
      " ",
    )
    .replace(
      /\b(?:nao\s+(?:sabemos|sei)|talvez|pode\s+ser|ver\s+se|verificar\s+se)\s+(?:se\s+)?(?:e\s+|ha\s+|tem\s+)?(?:alguma\s+|uma\s+)?pecas?\s+(?:danificad[ao]s?|quebrad[ao]s?|queimad[ao]s?|com\s+defeito|solta|gasta)\b/g,
      " ",
    )
    // 6. Ramos / produtos não-reposição ("auto peças", "peças de carro/carne/queijo/roupa", "insumos agrícolas")
    .replace(
      /\b(?:auto\s*pecas?|moto\s*pecas?|pecas?\s+(?:automotiv[ao]s?|de\s+(?:carro|carros|moto|motos|caminhao|caminhoes|veiculo|veiculos|automovel|automoveis|bicicleta|bicicletas|roupa|roupas|vestuario|tecido|carne|carnes|queijo|queijos|frango|peixe|bacalhau|frios|embutidos|madeira|plastico|metal|ferro|aco|aluminio|vidro|ceramica|borracha|decoracao|artesanato|bijuteria|joia|joias|moveis|relogio|ferragem|ferragens|eletronica|eletronicas)|intim[ao]s?|plastic[ao]s?|metalic[ao]s?|usinad[ao]s?|injetad[ao]s?|textil|texteis|confeccao))\b/g,
      " ",
    )
    .replace(
      /\binsumos?\s+(?:agricolas?|agropecuarios?|veterinarios?|alimenticios?|hospitalares?|farmaceuticos?|quimicos?|odontologicos?|cosmeticos?|de\s+construcao)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

const REPLACEMENT_PARTS_ANY_RE =
  /\b(?:pecas?|insumos?|consumiveis|reposicao|ribbon|ink ?roll|teflon|resistencia(?:s)?|correias?|roletes?|sensor(?:es)?|clp)\b/;

const REPLACEMENT_PARTS_EXPLICIT_RE =
  /\b(?:reposicao|consumiveis|ribbon|ink ?roll|teflon|resistencia(?:s)?|correias?|roletes?|sensor(?:es)?|clp|pistao|vedac(?:ao|oes))\b/;

const REPLACEMENT_PARTS_PHRASE_RE =
  /\b(?:(?:pecas?|insumos?)\s+(?:de\s+reposicao|(?:para|pra)\s+(?:a\s+|o\s+|minha\s+|meu\s+|nossa\s+|nosso\s+)?(?:maquina|seladora|envasadora|dosadora|empacotadora|rotuladora|embaladora|datador\w*|tunel|equipamento|linha)|d[ao]\s+(?:minha\s+|meu\s+|nossa\s+|nosso\s+)?(?:maquina|seladora|envasadora|dosadora|empacotadora|rotuladora|embaladora|datador\w*|tunel|equipamento))|(?:setor|departamento|area|equipe|vendedor|cotacao|orcamento)\s+de\s+pecas|(?:preciso|quero|gostaria|comprar|cotar|trocar|substituir)\s+(?:de\s+)?(?:uma?\s+|umas?\s+|algumas?\s+)?pecas?)\b/;

/** Não confundir compra de máquina para embalar peças/insumos com compra de peças de reposição. */
export function isReplacementPartsIntent(raw: string): boolean {
  const cleaned = stripNonReplacementPartsContext(normalizeTriageText(raw));
  if (!cleaned) return false;
  return REPLACEMENT_PARTS_ANY_RE.test(cleaned);
}

/**
 * Indica intenção inequívoca de peça de reposição/consumível (capaz de sobrepor um fluxo comercial
 * já classificado pelo LLM, diferente de uma resposta ambígua como apenas "Peças").
 */
export function isExplicitReplacementPartsIntent(raw: string): boolean {
  const cleaned = stripNonReplacementPartsContext(normalizeTriageText(raw));
  if (!cleaned) return false;
  return REPLACEMENT_PARTS_EXPLICIT_RE.test(cleaned) || REPLACEMENT_PARTS_PHRASE_RE.test(cleaned);
}

/**
 * Detecta linguagem comercial de pré-compra (condição de pagamento, boleto parcelado, desconto PIX,
 * prazo de entrega, pronta entrega, frete ou "esteira transportadora") para impedir que regex
 * sequestre vendas novas para Financeiro ou Pós-Venda.
 */
export function isPrePurchaseCommercialInquiry(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text) return false;
  return (
    /\b(?:cotacao|orcamento|proposta|quanto custa|valor d[ao]|preco d[ao]|quero comprar|gostaria de comprar|tenho interesse)\b/.test(
      text,
    ) ||
    /\b(?:condic(?:ao|oes)\s+de\s+pagamento|formas?\s+de\s+pagamento|desconto\s+(?:no|via|a\s+vista|pix)|pagamento\s+(?:via|no)\s+pix|no\s+boleto\s+em\s+\d+x|boleto\s+parcelado|aceita(?:m)?\s+boleto|parcela(?:r|mento|do))\b/.test(
      text,
    ) ||
    /\b(?:prazo\s+de\s+entrega|pronta\s+entrega|frete\s+para|valor\s+do\s+frete|esteira\s+transportadora)\b/.test(
      text,
    )
  );
}

function isExplicitBoletoBillingIntent(text: string): boolean {
  if (!/\b(?:boleto|cobranca|inadimplencia)\b/.test(text)) return false;
  // Pergunta comercial de pagamento/parcelamento em cotação NÃO é setor Financeiro (2A_BOLETO)
  const isCommercialQuoteBoleto =
    /\b(?:no\s+boleto\s+em\s+\d+x|boleto\s+parcelado|aceita(?:m)?\s+boleto|pagar\s+(?:no|por|via)\s+boleto|fazer\s+no\s+boleto|condic(?:ao|oes)\s+de\s+pagamento|formas?\s+de\s+pagamento|parcelamento\s+no\s+boleto)\b/.test(
      text,
    ) ||
    (/\b(?:cotacao|orcamento|quanto\s+(?:fica|custa|da)|valor\s+d[ao]|quero\s+comprar)\b/.test(
      text,
    ) &&
      !/\b(?:segunda\s+via|2a\s+via|2\s+via|vencido|venceu|em\s+aberto|atraso|atualizar|reemitir|prorrogar|cobranca|inadimplencia)\b/.test(
        text,
      ));
  return !isCommercialQuoteBoleto;
}

/**
 * Detecta relato de problema/erro ao finalizar uma compra ou pagamento no checkout do site
 * (ex.: "acabei de fazer uma compra e o site voltou para os dados do cartão").
 * Na operação da Tecfag, acompanhamento de pedidos/compras no e-commerce é tratado por Pós-Venda (`POS_VENDA`).
 */
export function isEcommerceCheckoutIssue(raw: string): boolean {
  const text = normalizeTriageText(String(raw || ""));
  if (!text) return false;
  if (/\b(?:estorn\w*|reembols\w*|ressarc\w*|2a?\s*via|segunda\s+via|boleto\s+vencido)\b/.test(text)) {
    return false;
  }
  const hasCheckoutOrSiteContext =
    /\b(?:no\s+site|pelo\s+site|o\s+site|site\s+(?:voltou|travou|deu\s+erro|nao\s+concluiu|caiu)|checkout|carrinho|compra\s+online|loja\s+virtual)\b/.test(
      text,
    );
  const hasPurchaseAndPaymentGlitch =
    /\b(?:acabei\s+de\s+(?:fazer|finalizar|concluir)\s+(?:uma?\s+)?compra|fiz\s+(?:uma?\s+)?compra|fazer\s+(?:uma?\s+)?compra|tentativa\s+de\s+compra|conclui[dr]\w*\s+(?:a\s+)?compra)\b/.test(
      text,
    ) &&
    /\b(?:dados\s+do\s+cartao|cartao(?:\s+de\s+credito)?|voltou\s+(?:a|para|pra)\s+parte|nao\s+(?:concluiu|finalizou|aprovou|confirmou|gerou)|erro|problema|imprevisto|travou|nao\s+aparece\s+o\s+pedido)\b/.test(
      text,
    );
  return hasCheckoutOrSiteContext && hasPurchaseAndPaymentGlitch;
}

function isExplicitFinancialOtherIntent(text: string): boolean {
  if (isEcommerceCheckoutIssue(text)) return false;
  // "pagamento" solto em "condição de pagamento" / "pagamento via PIX" é comercial, NÃO Financeiro
  const hasStrongFinanceTerm =
    /\b(?:setor\s+financeiro|departamento\s+financeiro|falar\s+com\s+(?:o\s+)?financeiro|\bfinanceiro\b|comprovante(?:\s+de\s+pagamento)?|fatura\b|prorrogacao|baixa\s+de\s+pagamento|duplicidade\s+de\s+pagamento|erro\s+no\s+pagamento|ja\s+efetuei\s+o\s+pagamento|ja\s+paguei)\b/.test(
      text,
    );
  if (!hasStrongFinanceTerm) return false;
  // Mesmo citando "financeiro", se for pergunta de condição/cotação sem cobrança/comprovante, não forçar 2C_OUTROS
  if (
    isPrePurchaseCommercialInquiry(text) &&
    !/\b(?:setor\s+financeiro|departamento\s+financeiro|falar\s+com\s+(?:o\s+)?financeiro|comprovante|prorrogacao|ja\s+paguei|fatura|estorn\w*|reembols\w*)\b/.test(
      text,
    )
  ) {
    return false;
  }
  return true;
}

function isExplicitOrderTrackingContext(text: string): boolean {
  // Remove explicitamente "esteira transportadora" e "prazo de entrega / pronta entrega" antes de testar
  const sanitized = text
    .replace(/\besteira\s+transportadora\b/g, " ")
    .replace(/\b(?:prazo\s+de\s+entrega|pronta\s+entrega|valor\s+da\s+entrega|frete\s+e\s+entrega)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!sanitized) return false;
  return /\b(?:rastre\w*|codigo\s+de\s+rastre\w*|meu\s+pedido|nosso\s+pedido|numero\s+do\s+pedido|pedido\s+\d|pedido\s+(?:chegou|existente)|status\s+d[ao]\s+(?:meu\s+|nosso\s+)?(?:pedido|entrega)|ainda\s+nao\s+recebi\s+(?:a|as|o|os|minha|meu|nada)?\s*(?:maquina|seladora|envasadora|equipamento|encomenda|pedido|peca|mercadoria)|nao\s+recebi\s+(?:a|as|o|os|minha|meu)\s*(?:maquina|seladora|envasadora|equipamento|encomenda|pedido|peca|mercadoria)|nao\s+chegou|ainda\s+nao\s+chegou|cade\s+(?:meu|o|a|as|os)\s+(?:pedido|maquina|seladora|envasadora|equipamento|encomenda)|entrega\s+do\s+(?:meu|nosso)\s+(?:pedido|equipamento|maquina)|previsao\s+de\s+entrega\s+do\s+(?:meu|nosso)\s+pedido|data\s+prevista\s+de\s+entrega\s+do\s+pedido|nota\s+fiscal\s+do\s+pedido|danfe)\b/.test(
    sanitized,
  );
}

function isSupplierOrPartnershipOffer(text: string): boolean {
  const hasCommercialBuyingAsk =
    /\b(?:quero\s+comprar|gostaria\s+de\s+comprar|quero\s+adquirir|preciso\s+de\s+(?:uma?\s+)?(?:maquina|seladora|envasadora|empacotadora|dosadora|rotuladora|datador\w*|tunel|esteira|fechadora|rosqueadeira|arqueadora|peca\s+de\s+reposicao)|orcamento\s+de\s+(?:uma?\s+)?(?:maquina|seladora|envasadora|empacotadora|dosadora|rotuladora|peca)|cotacao\s+de\s+(?:uma?\s+)?(?:maquina|seladora|envasadora|empacotadora|dosadora|rotuladora|peca))\b/.test(
      text,
    );
  const hasOwnMachineFailureAsk =
    /\b(?:minha\s+maquina|nossa\s+maquina|minha\s+seladora|nossa\s+seladora|parou\s+de\s+(?:funcionar|esquentar|selar|ligar)|esta\s+com\s+defeito|quebrou|queimou|nao\s+liga|nao\s+esquenta|garantia)\b/.test(
      text,
    );
  const hasShowroomOrDemoVisitAsk =
    /\b(?:showroom|demonstracao|testar\s+(?:a\s+|o\s+|uma\s+|meu\s+|nosso\s+)?(?:maquina|equipamento|produto|embalagem|seladora|envasadora)|conhecer\s+(?:as\s+|a\s+|os\s+|o\s+|uma\s+)?(?:maquinas?|seladoras?|envasadoras?|equipamentos?|linha|showroom)|ver\s+(?:a\s+|as\s+|uma\s+)?(?:maquina|maquinas|seladora|envasadora|equipamento)\s+(?:funcionando|pessoalmente|de\s+perto))\b/.test(
      text,
    );
  if (
    /\b(?:sou fornecedor|somos fornecedores|cadastrar como fornecedor|cadastro de fornecedor|nos cadastrar como fornecedor|fornecer para voces|fornecer pra voces|fornecer para a empresa|fornecer produtos|fornecer insumos|fornecer materiais)\b/.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /\b(?:oferecer|ofertar|apresentar|divulgar)\s+(?:os\s+|as\s+|nossos?\s+|nossas?\s+|meus?\s+|minhas?\s+|uns?\s+|umas?\s+|a\s+nossa\s+|a\s+minha\s+)?(?:produtos?|servicos?|insumos?|materiais?|materia[\s-]?prima|embalagens?|frete|fretes|transporte|logistica|solucoes|catalogo|portfolio|tabela(?:\s+de\s+frete)?|empresa|trabalho)\b/.test(
      text,
    ) &&
    !hasCommercialBuyingAsk &&
    !hasOwnMachineFailureAsk &&
    !hasShowroomOrDemoVisitAsk
  ) {
    return true;
  }
  if (
    /\b(?:vender|comercializar|fornecer)\s+(?:os\s+|as\s+|nossos?\s+|nossas?\s+|meus?\s+|minhas?\s+)?(?:insumos?|produtos?|materiais?|materia[\s-]?prima|servicos?|embalagens?|frete)\s*(?:para\s+(?:voces|a\s+empresa|a\s+tecfag)|pra\s+voces)?\b/.test(
      text,
    ) &&
    !/\b(?:eu\s+vendo|a\s+gente\s+vende|nos\s+vendemos|vendo\s+(?:bolos?|salgados?|doces?|marmitas?|queijos?|cafe|mel|temperos?|suplementos?|cosmeticos?|roupas?|alimentos?))\b/.test(
      text,
    ) &&
    !hasCommercialBuyingAsk
  ) {
    return true;
  }
  if (
    /\b(?:(?:fazer|propor|fechar|firmar|buscar|ver|conversar\s+sobre|falar\s+(?:de|sobre)|tratar\s+(?:de|sobre)|apresentar|oferecer|discutir)\s+(?:uma\s+)?(?:possivel\s+)?parceria|proposta\s+de\s+parceria|parceria\s+(?:comercial|tecnica|de\s+engenharia|de\s+manutencao|de\s+assistencia|de\s+servicos?|de\s+representacao|logistica|de\s+frete|de\s+transporte|de\s+negocios|estrategica|com\s+voces)|(?:ser|tornar[\s-]?se|virar)\s+(?:um\s+)?parceiro|parceiros?\s+de\s+voces)\b/.test(
      text,
    )
  ) {
    return true;
  }
  // Prestador de serviços / fornecedor B2B (ex.: engenharia, painéis elétricos, CLP/IHM, NR-12,
  // automação, manutenção terceirizada) pedindo contato do responsável técnico/engenharia/compras
  // ou visita para apresentar serviços/empresa, sem busca por compra de máquina/peça nem defeito próprio.
  if (
    !hasCommercialBuyingAsk &&
    !hasOwnMachineFailureAsk &&
    !hasShowroomOrDemoVisitAsk &&
    /\b(?:prestamos\s+servicos?|oferecemos\s+servicos?|trabalhamos\s+com\s+(?:paineis\s+eletricos|automacao|programacao\s+de\s+clp|clp|ihm|adequacao\s+nr\s*12|nr\s*12|engenharia|manutencao\s+industrial|usinagem|caldeiraria|terceirizacao|consultoria|transporte|frete|logistica|marketing|software)|somos\s+(?:uma\s+empresa\s+de\s+(?:engenharia|automacao|servicos|consultoria|manutencao)|representantes?\s+(?:comerciais?|de)))\b/.test(
      text,
    ) &&
    /\b(?:contato\s+do\s+responsavel\s+(?:tecnico|da\s+engenharia|de\s+engenharia|de\s+compras|de\s+manutencao)|falar\s+com\s+(?:o\s+|a\s+)?responsavel\s+(?:tecnico|da\s+engenharia|de\s+engenharia|de\s+compras)|(?:fazer|agendar|marcar)\s+uma\s+visita(?:\s+(?:rapida|tecnica|comercial|de\s+apresentacao))?|visita\s+(?:rapida|comercial|de\s+apresentacao)\b|nos\s+credenciar|credenciamento\s+de\s+fornecedor)\b/.test(
      text,
    )
  ) {
    return true;
  }
  const mentionsCarrierOffering =
    /\b(?:somos\s+(?:uma\s+|da\s+)?transportadora|(?:sou|falo|trabalho|represento)\s+(?:da|na|pela|de\s+uma)\s+transportadora)\b/.test(
      text,
    ) ||
    (/\btransportadora\b/.test(text) &&
      !isExplicitOrderTrackingContext(text) &&
      /\b(?:parceria|oferecer|ofertar|apresentar|cotacao\s+de\s+frete|tabela\s+de\s+frete|servicos?\s+de\s+(?:frete|transporte|logistica)|atender\s+voces|trabalhar\s+com\s+voces|coleta\s+e\s+entrega|rotas|cargas|fretes|logistica)\b/.test(
        text,
      ));
  if (mentionsCarrierOffering && !isExplicitOrderTrackingContext(text)) {
    return true;
  }
  if (
    /\b(?:falar\s+com\s+(?:o\s+)?(?:setor|departamento|responsavel)\s+de\s+compras|falar\s+com\s+(?:o\s+)?comprador|contato\s+do\s+setor\s+de\s+compras|e-?mail\s+do\s+setor\s+de\s+compras)\b/.test(
      text,
    ) &&
    !/\b(?:quero\s+comprar|gostaria\s+de\s+comprar|orcamento|cotacao)\b/.test(text)
  ) {
    return true;
  }
  return false;
}

function isCurriculumOrJobIntent(text: string): boolean {
  if (/\b(?:curriculos?|curriculum)\b/.test(text)) return true;
  if (/\b(?:enviar|mandar|anexar|deixar|cadastrar|encaminhar)\s+(?:meu\s+|o\s+|um\s+)?cv\b/.test(text)) {
    return true;
  }
  if (
    /\b(?:vagas?\s+(?:de\s+emprego|abertas?|disponive(?:l|is)|na\s+(?:empresa|tecfag))|oportunidade\s+de\s+(?:emprego|trabalho)|processo\s+seletivo|trabalhe\s+conosco|me\s+candidatar|candidatura\s+(?:a|para)\s+vaga|solides)\b/.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /\b(?:trabalhar\s+(?:na|com)\s+(?:voces|a\s+tecfag|tecfag|a\s+empresa)|(?:quero|queria|gostaria\s+de|busco|procuro|tem\s+vaga\s+para)\s+trabalhar\s+(?:ai|com\s+voces|na\s+tecfag|na\s+empresa))\b/.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /\b(?:vagas?\b|setor\s+de\s+rh|departamento\s+de\s+rh|falar\s+com\s+o\s+rh|recursos\s+humanos)\b/.test(
      text,
    ) &&
    !/\b(?:maquina|seladora|envasadora|empacotadora|dosadora|peca|boleto|nota\s+fiscal|rastreio|defeito|manutencao)\b/.test(
      text,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Marcas concorrentes / fabricantes terceiros de máquinas de embalagem, envase e alimentação
 * (zero colisão com o catálogo Tecfag e sem incluir fabricantes de componentes internos como
 * WEG, Delta, Schneider, Autonics, Omron, SMC ou Festo).
 */
const THIRD_PARTY_EQUIPMENT_BRANDS_RE =
  /\b(?:cetro|registron|sulpack|selovac|polivac|r\.?\s*baiao|kawamac|indumak|masipack|henkelman|multivac|orved|skymsen|gastromaq|g\.?\s*paniz|vevor|imeco|fastpack|ulma|fabrima|delgo|profills|packmaq|barbi|bermar|progas|metvisa|braesi|nagano|jhm)\b/;

const INTERNAL_COMPONENT_BRANDS = new Set([
  "tecfag",
  "grupo",
  "personnalite",
  "personalite",
  "weg",
  "delta",
  "schneider",
  "omron",
  "autonics",
  "festo",
  "smc",
  "siemens",
  "chint",
  "abb",
  "mitsubishi",
  "allen",
  "danfoss",
  "sick",
  "keyence",
  "balluff",
  "novas",
  "novus",
  "coel",
  "full",
  "ageon",
  "nao",
  "desconhecido",
  "desconhecida",
  "ilegivel",
  "proprio",
  "outro",
  "outra",
  "nacional",
  "importado",
  "importada",
  "china",
  "chinesa",
]);

const EXPLICIT_THIRD_PARTY_EQUIPMENT_DECLARATION_RE =
  /\b(?:(?:maquina|equipamento|seladora|envasadora|dosadora|empacotadora|rotuladora|datador\w*|embaladora|tunel|arqueadora|fechadora)\s+(?:e\s+|eh\s+)?(?:d[ae]\s+)?(?:outra\s+marca|outro\s+fabricante|terceiros?|outra\s+empresa|concorrente)|(?:manutencao|assistencia|suporte|conserto|reparo)\s+(?:em|de|para|pra)\s+(?:maquinas?|equipamentos?)\s+(?:de\s+)?(?:outra\s+marca|outro\s+fabricante|terceiros?|outras?\s+marcas?|outros?\s+fabricantes?)|nao\s+(?:e|eh)\s+(?:da\s+|de\s+)?tecfag|nao\s+foi\s+(?:comprad[ao]|adquirid[ao]|fabricad[ao])\s+(?:na|com\s+a|pela|com\s+voces)\s*(?:tecfag)?|comprei\s+(?:de|em|com)\s+(?:outra\s+marca|outro\s+fabricante|outra\s+empresa|terceiros?)|(?:maquina|equipamento)\s+nao\s+(?:e|eh)\s+(?:de\s+voces|da\s+tecfag))\b/;

const MACHINE_NAMEPLATE_MANUFACTURER_RE =
  /\b(?:etiqueta|placa|foto)\b[^.\n]{0,90}\b(?:seladora|maquina|equipamento|envasadora|dosadora|empacotadora|rotuladora|datador\w*|embaladora|tunel|arqueadora|fechadora)\b[^.\n]{0,70}\b(?:da\s+marca|marca|do\s+fabricante|fabricante)\s+([a-z][a-z0-9]{2,})\b/;

const COURTESY_ASSISTANCE_PHRASE_RE =
  /\b(?:muito\s+)?(?:obrigad[oa]|valeu|vlw|obg|bgd|agradeco|agradecemos|grat[oa]|gratidao)\s+(?:pela\s+|pelo\s+|por\s+(?:toda\s+)?(?:a\s+|o\s+)?)?(?:sua\s+|vossa\s+)?(?:assistencia|ajuda|atencao|suporte|orientacao|disponibilidade|prontidao)\b/g;

/**
 * Remove expressões puras de agradecimento/cortesia que usam "assistência"/"suporte" como sinônimo
 * de "atenção/ajuda" (ex.: "Muito obrigado pela assistência"), evitando falso positivo de 3_AT
 * ou reabertura indevida de atendimento encerrado.
 */
export function stripCourtesyAssistancePhrases(normalizedText: string): string {
  if (!normalizedText) return "";
  return normalizedText.replace(COURTESY_ASSISTANCE_PHRASE_RE, " ").replace(/\s+/g, " ").trim();
}

const MAINTENANCE_OR_SUPPORT_CONTEXT_RE =
  /\b(?:defeito|conserto|consertar|arrumar|reparo|reparar|garantia|assistencia(?:\s+tecnica)?|suporte\s+(?:tecnico|para|pra|de|em)|(?:dao|da|damos|dar|faz(?:em)?|fazer|prestam?|prestar|oferecem?|oferecer)\s+suporte|manutencao|nao\s+(?:liga|funciona|sela|corta|esquenta|aquece|puxa|vacuo)|parou\s+de\s+(?:funcionar|esquentar|aquecer|selar|ligar)|maquina\s+parada|quebrou|queimou|fita\s+(?:arrebenta|rompendo|quebrando)|(?:embalagen?s?|solda|saco|pacote)\b.{0,28}\bestourando\b|como\s+(?:faco|fazer)\s+(?:para|pra)\s+(?:testar|trocar|regular|ajustar|consertar|arrumar|instalar)|test(?:ar|e\s+d[ae])\s+(?:a\s+|o\s+)?(?:resistencia|sensor|termostato|placa|motor|bomba|seladora|maquina)|falar\s+com\s+(?:o\s+|a\s+|um\s+|uma\s+)?tecnic[oa]|preciso\s+de\s+(?:um\s+|uma\s+)?tecnic[oa]|regulagem)\b/;

const NEW_MACHINE_PURCHASE_INTENT_RE =
  /\b(?:quero\s+comprar|gostaria\s+de\s+comprar|quero\s+adquirir|orcamento\s+de\s+(?:uma?\s+)?(?:maquina|seladora|envasadora|dosadora|empacotadora|rotuladora|datador\w*|embaladora|tunel|arqueadora|fechadora)|cotacao\s+de\s+(?:uma?\s+)?(?:maquina|seladora|envasadora|dosadora|empacotadora|rotuladora)|(?:parecid[ao]|similar|equivalente)\s+(?:com\s+a|a)\b|quero\s+(?:uma?\s+)?(?:maquina|seladora|envasadora)\s+(?:nova|da\s+tecfag|de\s+voces)|substituir\s+(?:a\s+minha\s+)?(?:maquina|seladora))\b/;

const PARTS_PURCHASE_INTENT_RE =
  /\b(?:comprar|adquirir|cotar|cotacao|orcamento|preco|valor|quanto\s+(?:custa|fica|sai|e|eh)|voces\s+vendem|vcs\s+vendem|tem\s+(?:para|pra)\s+vender|venda\s+de|preciso\s+de\s+(?:uma?\s+|umas?\s+|\d+\s+)?(?:pecas?|resistencias?|teflon|correias?|ribbons?|sensores?|borrachas?|vedacoes?|pistoes?|molas?))\b/;

/**
 * Identifica se o texto (ou descrição multimodal de foto/etiqueta) evidencia claramente que o
 * EQUIPAMENTO/MÁQUINA pertence a outro fabricante / terceiro (ex.: Cetro, Registron, Sulpack,
 * Selovac ou declaração explícita "não é da Tecfag" / "outra marca"), sem confundir marcas de
 * componentes internos (WEG, Delta, Autonics, Schneider, Omron, SMC, Festo) nem máquinas Tecfag.
 */
export function detectThirdPartyEquipmentOrigin(raw: string): {
  isThirdParty: boolean;
  brand: string | null;
} {
  const text = normalizeTriageText(String(raw || ""));
  if (!text) return { isThirdParty: false, brand: null };

  const brandMatch = text.match(THIRD_PARTY_EQUIPMENT_BRANDS_RE);
  if (brandMatch) {
    const brand = brandMatch[0].trim();
    const negatedRe = new RegExp(`\\bnao\\s+(?:e|eh)\\s+(?:da\\s+|de\\s+)?${brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    if (!negatedRe.test(text)) {
      return { isThirdParty: true, brand };
    }
  }

  if (EXPLICIT_THIRD_PARTY_EQUIPMENT_DECLARATION_RE.test(text)) {
    return { isThirdParty: true, brand: null };
  }

  const nameplateMatch = text.match(MACHINE_NAMEPLATE_MANUFACTURER_RE);
  if (nameplateMatch && nameplateMatch[1]) {
    const candidate = nameplateMatch[1].trim().toLowerCase();
    if (candidate.length >= 3 && !INTERNAL_COMPONENT_BRANDS.has(candidate)) {
      return { isThirdParty: true, brand: candidate };
    }
  }

  return { isThirdParty: false, brand: null };
}

/**
 * Indica se a demanda atual é de manutenção / assistência técnica / suporte / manual para
 * equipamento claramente de terceiro (outro fabricante), devendo encerrar de forma cordial
 * em `3_AT_TERCEIROS` sem direcionar ao Suporte Técnico — preservando 100% compras de
 * máquinas novas (`MAQUINAS`) e compras/orçamentos de peças de reposição (`PECAS`).
 */
export function isThirdPartyEquipmentMaintenanceIntent(params: {
  text?: string | null;
  mediaDescription?: string | null;
  interest?: string | null;
  existingSubflow?: IndustrialSubflow | null;
  aiSubflow?: IndustrialSubflow | null;
}): boolean {
  const currentText = normalizeTriageText(String(params.text || ""));
  const combinedOrigin = [params.text, params.mediaDescription, params.interest]
    .filter((v) => typeof v === "string" && v.trim())
    .join(" ");
  const normalizedCombined = normalizeTriageText(combinedOrigin);

  // Nunca bloqueia compra de máquina nova (ex.: "quero uma seladora parecida com a Cetro SA1000")
  if (currentText && NEW_MACHINE_PURCHASE_INTENT_RE.test(currentText)) {
    return false;
  }

  // Nunca bloqueia compra/cotação de peça de reposição (ex.: "quero comprar resistência pra seladora Cetro")
  const currentTextForSupport = stripCourtesyAssistancePhrases(currentText);
  const combinedTextForSupport = stripCourtesyAssistancePhrases(normalizedCombined);
  const hasCurrentPartsPurchase =
    Boolean(currentText) &&
    PARTS_PURCHASE_INTENT_RE.test(currentText) &&
    isReplacementPartsIntent(currentText) &&
    !MAINTENANCE_OR_SUPPORT_CONTEXT_RE.test(currentTextForSupport);
  if (hasCurrentPartsPurchase) {
    return false;
  }

  if (params.aiSubflow === "3_AT_TERCEIROS") {
    return true;
  }

  const origin = detectThirdPartyEquipmentOrigin(combinedOrigin);
  if (!origin.isThirdParty) {
    return false;
  }

  // Só dispara em contexto real de assistência técnica / manutenção / suporte / manual
  const hasSupportContext =
    params.existingSubflow === "3_AT" ||
    params.aiSubflow === "3_AT" ||
    isTechnicalDocument(normalizedCombined) ||
    MAINTENANCE_OR_SUPPORT_CONTEXT_RE.test(combinedTextForSupport);

  if (!hasSupportContext) {
    return false;
  }

  // Se o cliente pivotou explicitamente para compra de peça de reposição ou máquina nova, respeita o pivot
  if (
    params.aiSubflow === "PECAS" ||
    params.aiSubflow === "MAQUINAS" ||
    params.aiSubflow === "PERSONNALITE"
  ) {
    return false;
  }

  return true;
}

function textSubflow(raw: string): IndustrialSubflow | null {
  const withoutEmails = String(raw || "").replace(
    /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi,
    " ",
  );
  const text = normalizeTriageText(withoutEmails);
  if (!text) return null;
  if (isCurriculumOrJobIntent(text)) return "5B_CURRICULO";
  if (isSupplierOrPartnershipOffer(text)) return "5C_COMPRAS";

  const pendingReturn =
    /\b(?:quero|queria|preciso|vou|gostaria de|como faco para) (?:fazer (?:a |uma )?)?(?:devolver|devolucao|cancelar)\b/.test(
      text,
    );
  const returned = /\b(?:devolvi|devolvemos|devolvid[oa]s?|ja devol\w*)\b/.test(text);
  if (
    /\b(?:estorn\w*|reembols\w*|ressarc\w*|restituicao|dinheiro de volta)\b/.test(text) ||
    (returned && /\b(?:dinheiro|valor|pagamento|credito)\b/.test(text))
  ) {
    return pendingReturn && !returned ? "POS_VENDA" : "2C_OUTROS";
  }
  if (pendingReturn || /\b(?:devolucao|cancelamento (?:do|de) pedido)\b/.test(text))
    return "POS_VENDA";
  if (isEcommerceCheckoutIssue(text)) return "POS_VENDA";
  if (isExplicitBoletoBillingIntent(text)) return "2A_BOLETO";
  if (/\b(?:nota fiscal|nf|danfe|xml)\b/.test(text)) {
    return /\b(?:pedido|compra|entrega|rastre\w*)\b/.test(text) ? "4B_NF" : "2B_NF";
  }
  if (isExplicitFinancialOtherIntent(text)) return "2C_OUTROS";
  if (isTechnicalDocument(text)) {
    return detectThirdPartyEquipmentOrigin(text).isThirdParty ? "3_AT_TERCEIROS" : "3_AT";
  }
  const textForSupport = stripCourtesyAssistancePhrases(text);
  const hasExplicitFailureOrSupport =
    /\b(?:defeito|conserto|consertar|arrumar|reparo|reparar|garantia|assistencia|suporte\s+(?:tecnico|para|pra|de|em)|(?:dao|da|damos|dar|faz(?:em)?|fazer|prestam?|prestar|oferecem?|oferecer)\s+suporte|nao (?:liga|funciona|sela|corta|esquenta|aquece|puxa)|parou de (?:funcionar|esquentar|aquecer|selar|ligar)|maquina parada|quebrou|queimou|fita (?:arrebenta|rompendo|quebrando)|(?:embalagen?s?|solda|saco|pacote)\b.{0,28}\bestourando\b|como (?:faco|fazer) (?:para|pra) (?:testar|trocar|regular|ajustar|consertar|arrumar|instalar)|test(?:ar|e d[ae]) (?:a |o )?(?:resistencia|sensor|termostato|placa|motor|bomba|seladora|maquina)|\bfalar\s+com\s+(?:o\s+|a\s+|um\s+|uma\s+)?tecnic[oa]\b|\bpreciso\s+de\s+(?:um\s+|uma\s+)?tecnic[oa]\b)\b/.test(
      textForSupport,
    );
  const mentionsMaintenanceOnlyAsRecipient =
    /\bmanutencao\b/.test(text) &&
    !hasExplicitFailureOrSupport &&
    (/(?:setor|departamento|equipe|pessoal|gerente|coordenador|responsavel|e-?mail)\s+(?:de|da)\s+manutencao|\bda\s+manutencao\b/.test(
      text,
    ) ||
      /\b(?:agradece(?:mos)?\s+(?:o\s+)?(?:seu\s+)?contato|assim\s+que\s+possivel\s+respond|horario\s+comercial|mensagem\s+automatica)\b/.test(
        text,
      )) &&
    (/\b(?:oferta|black\s*friday|apresentacao|catalogo|cotacao|orcamento|proposta|comprar|adquirir|seladoras?|envasadoras?|maquinas?)\b/.test(
      text,
    ) ||
      /\b(?:agradece(?:mos)?\s+(?:o\s+)?(?:seu\s+)?contato|assim\s+que\s+possivel\s+respond|horario\s+comercial|mensagem\s+automatica)\b/.test(
        text,
      ));
  if (
    (hasExplicitFailureOrSupport || /\bmanutencao\b/.test(text)) &&
    !mentionsMaintenanceOnlyAsRecipient
  ) {
    if (!/\b(?:quero comprar|gostaria de comprar|quero adquirir)\b/.test(text)) {
      return detectThirdPartyEquipmentOrigin(text).isThirdParty ? "3_AT_TERCEIROS" : "3_AT";
    }
  }
  if (isExplicitOrderTrackingContext(text)) return "4A_RASTREAR";
  if (isExistingCommercialProposalInquiry(text)) {
    return "5A_CLIENTE";
  }
  const boughtElsewhere =
    /\b(?:comprei|compramos|adquiri|adquirimos|fechei|fechamos|fiz(?:emos)? a compra)\s+(?:na\s+shopee|no\s+mercado\s*livre|na\s+amazon|na\s+magalu|com\s+outr[ao]|em\s+outr[ao]|por\s+fora|no\s+concorrente|na\s+concorrencia)\b/.test(
      text,
    );
  if (
    !boughtElsewhere &&
    /\b(?:pos venda|comprei|compramos|efetuamos um pedido|fizemos um pedido)\b/.test(text)
  )
    return "POS_VENDA";
  if (isReplacementPartsIntent(text)) return "PECAS";
  if (
    /\b(?:maquinas?|esteiras?|seladoras?|envasadoras?|dosadoras?|empacotadoras?|rotuladoras?|embaladoras?|datador\w*|encapsuladoras?|fechadoras?|rosqueadeiras?|arqueadoras?|tuneis|tunel|personnalite|personalite|orcamento|cotacao|quero comprar)\b/.test(
      text,
    )
  )
    return "MAQUINAS";
  return null;
}

/**
 * Override estrito de segurança: dispara APENAS para intenções 100% inequívocas
 * que realmente podem prevalecer sobre o subfluxo declarado pelo Gemini
 * (currículo, fornecedor, estorno/devolução, 2ª via boleto, NF/DANFE/XML, defeito/suporte técnico
 * explícito, rastreio explícito de pedido já comprado ou proposta já emitida).
 * NUNCA dispara por palavras comerciais soltas ("pagamento", "entrega", "transportadora", "peças de carro").
 */
function strictHardOverrideSubflow(
  raw: string,
  existingSubflow?: IndustrialSubflow | null,
): IndustrialSubflow | null {
  const withoutEmails = String(raw || "").replace(
    /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi,
    " ",
  );
  const text = normalizeTriageText(withoutEmails);
  if (!text) return null;
  if (isCurriculumOrJobIntent(text)) return "5B_CURRICULO";
  if (isSupplierOrPartnershipOffer(text)) return "5C_COMPRAS";

  const pendingReturn =
    /\b(?:quero|queria|preciso|vou|gostaria de|como faco para) (?:fazer (?:a |uma )?)?(?:devolver|devolucao|cancelar)\b/.test(
      text,
    );
  const returned = /\b(?:devolvi|devolvemos|devolvid[oa]s?|ja devol\w*)\b/.test(text);
  if (
    /\b(?:estorn\w*|reembols\w*|ressarc\w*|restituicao|dinheiro de volta)\b/.test(text) ||
    (returned && /\b(?:dinheiro|valor|pagamento|credito)\b/.test(text))
  ) {
    return pendingReturn && !returned ? "POS_VENDA" : "2C_OUTROS";
  }
  if (pendingReturn || /\b(?:devolucao|cancelamento (?:do|de) pedido)\b/.test(text)) {
    return "POS_VENDA";
  }
  if (isEcommerceCheckoutIssue(text)) return "POS_VENDA";
  if (isExplicitBoletoBillingIntent(text)) return "2A_BOLETO";
  if (/\b(?:nota fiscal|nf|danfe|xml)\b/.test(text) && !/\b(?:emite|emitir|com)\s+nota\s+fiscal\b/.test(text)) {
    return /\b(?:pedido|compra|entrega|rastre\w*)\b/.test(text) ? "4B_NF" : "2B_NF";
  }
  if (isExplicitFinancialOtherIntent(text)) return "2C_OUTROS";
  if (isTechnicalDocument(text)) {
    return detectThirdPartyEquipmentOrigin(text).isThirdParty ? "3_AT_TERCEIROS" : "3_AT";
  }
  const hasExplicitFailureOrSupport =
    /\b(?:defeito|conserto|consertar|arrumar|reparo|reparar|garantia|assistencia tecnica|suporte\s+(?:tecnico|para|pra|de|em)|(?:dao|da|damos|dar|faz(?:em)?|fazer|prestam?|prestar|oferecem?|oferecer)\s+suporte|nao (?:liga|funciona|sela|corta|esquenta|aquece|puxa)|parou de (?:funcionar|esquentar|aquecer|selar|ligar)|maquina parada|quebrou|queimou|fita (?:arrebenta|rompendo|quebrando)|como (?:faco|fazer) (?:para|pra) (?:testar|trocar|regular|ajustar|consertar|arrumar|instalar)|test(?:ar|e d[ae]) (?:a |o )?(?:resistencia|sensor|termostato|placa|motor|bomba|seladora|maquina))\b/.test(
      text,
    );
  const mentionsMaintenanceOnlyAsRecipient =
    /\bmanutencao\b/.test(text) &&
    !hasExplicitFailureOrSupport &&
    (/(?:setor|departamento|equipe|pessoal|gerente|coordenador|responsavel|e-?mail)\s+(?:de|da)\s+manutencao|\bda\s+manutencao\b/.test(
      text,
    ) ||
      /\b(?:agradece(?:mos)?\s+(?:o\s+)?(?:seu\s+)?contato|assim\s+que\s+possivel\s+respond|horario\s+comercial|mensagem\s+automatica)\b/.test(
        text,
      )) &&
    (/\b(?:oferta|black\s*friday|apresentacao|catalogo|cotacao|orcamento|proposta|comprar|adquirir|seladoras?|envasadoras?|maquinas?)\b/.test(
      text,
    ) ||
      /\b(?:agradece(?:mos)?\s+(?:o\s+)?(?:seu\s+)?contato|assim\s+que\s+possivel\s+respond|horario\s+comercial|mensagem\s+automatica)\b/.test(
        text,
      ));
  if (
    (hasExplicitFailureOrSupport || /\bmanutencao\b/.test(text)) &&
    !mentionsMaintenanceOnlyAsRecipient &&
    !/\b(?:quero comprar|gostaria de comprar|quero adquirir)\b/.test(text)
  ) {
    return detectThirdPartyEquipmentOrigin(text).isThirdParty ? "3_AT_TERCEIROS" : "3_AT";
  }
  if (isExplicitOrderTrackingContext(text)) return "4A_RASTREAR";
  if (isExistingCommercialProposalInquiry(text)) return "5A_CLIENTE";
  // Peças só faz hard-override se for intenção explícita de reposição E não estiver em suporte técnico nem falando de máquina para embalar peças
  if (
    existingSubflow !== "3_AT" &&
    isExplicitReplacementPartsIntent(text) &&
    !/\b(?:embalar|empacotar|selar|envasar|dosar|rotular|personnalite|personalite)\b/.test(text)
  ) {
    return "PECAS";
  }
  return null;
}

export function isPastPersonReference(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text) return false;
  return (
    /\b(?:ja|eu ja|cheguei a|costumava|vivia) (?:falei|conversei|falar|conversar|tratei|negociei) (?:antes |uma vez |outra vez )?(?:com|pelo|pela)\b/.test(
      text,
    ) ||
    /\b(?:falei|conversei|comprei|fechei|negociei|tratei) (?:com|pelo|pela) (?:o |a )?[a-z]{3,}\b.*\b(?:ontem|antes|passad[oa]|semana|mes|ano|uma vez|outra vez|da ultima vez|anteriormente)\b/.test(
      text,
    ) ||
    /\b(?:ontem|antes|semana passada|mes passado|ano passado|uma vez|da ultima vez) (?:eu )?(?:falei|conversei|comprei|tratei|falar|conversar) com\b/.test(
      text,
    )
  );
}

/**
 * Detecta cliente referenciando proposta/orçamento comercial já emitido (ex.: "proposta comercial 0022524-01",
 * "na proposta já consta isso") — nesses casos NÃO faz sentido exigir aplicação/produção do zero.
 */
export function isExistingCommercialProposalInquiry(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text) return false;
  return (
    /\b(?:proposta|orcamento|cotacao)\s+(?:comercial\s+)?(?:n(?:o|umero)?\.?\s*)?\d[\d./-]{2,}\b/.test(
      text,
    ) ||
    /\b(?:na|nessa|nesta|da|essa|esta)\s+proposta\s+(?:ja\s+)?(?:consta|tem|esta|estao|enviei|passei|informei)\b/.test(
      text,
    ) ||
    /\bcom\s+quem\s+(?:converso|falo|trato)\s+sobre\s+(?:a|essa|esta|minha|nossa)\s+(?:proposta|cotacao)\b/.test(
      text,
    )
  );
}

/** Detecta pedido genérico de atendimento humano (sem citar nome de pessoa específica). */
export function requestsGenericHuman(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (/\bnao (?:quero|preciso|desejo) (?:falar|conversar|ser transferido)\b/.test(text))
    return false;
  return (
    /\b(?:quero|prefiro|preciso|posso|gostaria de|pode me|me) (?:falar|conversar|passar|transferir|transfere|passa|conecte|conectar)\b.*\b(?:humano|humana|atendente|alguem|equipe)\b/.test(
      text,
    ) ||
    /\b(?:nao quero|pare de) (?:falar|conversar) com (?:robo|ia|bot)\b/.test(text) ||
    /\b(?:preciso|quero)\s+(?:apenas|so|somente)\s+(?:falar|conversar)\s+com\s+(?:o|a|um|uma)?\s*(?:consultor|vendedor|especialista|atendente|responsavel)\b/.test(
      text,
    ) ||
    /\b(?:so|apenas|somente)\s+(?:preciso|quero)\s+(?:falar|conversar)\s+com\s+(?:o|a|um|uma)?\s*(?:consultor|vendedor|especialista|atendente|responsavel)\b/.test(
      text,
    )
  );
}

export function requestsHuman(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (/\bnao (?:quero|preciso|desejo) (?:falar|conversar|ser transferido)\b/.test(text))
    return false;
  if (isPastPersonReference(text)) return false;
  return (
    requestsGenericHuman(raw) ||
    /\b(?:quero|prefiro|preciso|posso|gostaria de|pode me|me) (?:falar|conversar|passar|transferir|transfere|passa|conecte|conectar)\b.*\b(?:pessoa)\b/.test(
      text,
    ) ||
    /\b(?:falar|conversar|transfere|transferir|passa) (?:diretamente )?(?:com|para|pra) (?:o |a |um |uma )?(?!(?:vendedor|consultor|especialista|suporte|assistencia|tecnico|tecnica|tecnicos|manutencao|garantia|peca|pecas|maquina|maquinas|comercial|vendas|venda|engenharia|projetos|projeto|orcamento|cotacao|financeiro|pos|fagner|valentina|setor|departamento|area|compras|comprador|rh|recursos|administrativo|adm|logistica|entrega|sac|ouvidoria|atendimento|diretoria|gerencia|gerente|supervisor|supervisora)\b)[a-z]{3,}(?:\b|$)/.test(
      text,
    )
  );
}

const STOPWORDS_PERSON_NAME = new Set(["sr", "sra", "dr", "dra", "de", "da", "do", "dos", "das", "o", "a"]);

function extractNameTokens(rawName: string): string[] {
  return normalizeTriageText(rawName)
    .replace(/\s*-\s*\d+\s*$/, "")
    .split(" ")
    .filter((token) => token.length >= 2 && !STOPWORDS_PERSON_NAME.has(token));
}

function levenshteinWithinOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    edits++;
    if (edits > 1) return false;
    if (a.length > b.length) {
      i++;
    } else if (b.length > a.length) {
      j++;
    } else {
      i++;
      j++;
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

function tokenMatchesApproximately(citedToken: string, opToken: string): boolean {
  if (citedToken === opToken) return true;
  if (citedToken.length >= 3 && opToken.startsWith(citedToken)) return true;
  if (citedToken.length >= 4 && opToken.length >= 4 && levenshteinWithinOne(citedToken, opToken)) {
    return true;
  }
  return false;
}

function findOperatorMatchesByName(
  rawCited: string,
  systemOperators: readonly SystemOperatorCandidate[],
): SystemOperatorCandidate[] {
  const citedTokens = extractNameTokens(rawCited);
  if (citedTokens.length === 0) return [];
  const normCitedFull = citedTokens.join(" ");

  const exactMatches = systemOperators.filter((op) => {
    const opTokens = extractNameTokens(op.name);
    if (opTokens.length === 0) return false;
    const normOpFull = opTokens.join(" ");
    if (normOpFull === normCitedFull) return true;
    if (citedTokens.length === 1) {
      return opTokens[0] === citedTokens[0];
    }
    return citedTokens.every((token) => opTokens.includes(token));
  });

  if (exactMatches.length > 0) {
    const exactFullMatches =
      citedTokens.length > 1
        ? exactMatches.filter((op) => extractNameTokens(op.name).join(" ") === normCitedFull)
        : [];
    return exactFullMatches.length === 1 ? exactFullMatches : exactMatches;
  }

  return systemOperators.filter((op) => {
    const opTokens = extractNameTokens(op.name);
    if (opTokens.length === 0) return false;
    if (citedTokens.length === 1) {
      return opTokens.some((opTok) => tokenMatchesApproximately(citedTokens[0], opTok));
    }
    return citedTokens.every((token) =>
      opTokens.some((opTok) => tokenMatchesApproximately(token, opTok)),
    );
  });
}

function toDirectOperatorTarget(chosen: SystemOperatorCandidate): DirectOperatorTarget {
  const normalizedFunnels = normalizeIndustrialFunnels(chosen.funnels || []);
  const primaryFunnel =
    (normalizedFunnels.find((f) =>
      (INDUSTRIAL_FUNNELS as readonly string[]).includes(f),
    ) as IndustrialFunnel | undefined) || null;
  const isAbsent = Boolean(
    chosen.isOnLeave === true || normalizeTriageText(chosen.status || "") === "ausente",
  );
  return {
    id: chosen.id,
    name: chosen.name,
    isAbsent,
    primaryFunnel,
  };
}

/**
 * Cruza a interpretação contextual inteligente do Gemini (`directOperatorRequest`) com a lista
 * real de todos os usuários/operadores cadastrados no tenant (`operators` + `flowOperators`).
 * Prioriza o `matchedOperatorId` resolvido semanticamente pelo Gemini (validado estritamente
 * contra os operadores do tenant), com fallback tolerante a grafia/apelidos.
 */
export function resolveDirectOperatorRequest(
  aiDecision: DirectOperatorAiDecision | null | undefined,
  systemOperators: readonly SystemOperatorCandidate[],
): ResolvedDirectOperator {
  if (!aiDecision || !aiDecision.intent) {
    return { status: "none", citedName: null, operator: null };
  }
  const rawCited = (aiDecision.citedName || aiDecision.matchedOperatorName || "").trim();

  if (aiDecision.intent === "past_reference_only") {
    return {
      status: "past_reference_only",
      citedName: rawCited || null,
      operator: null,
    };
  }

  if (aiDecision.intent === "not_found") {
    return {
      status: "not_found",
      citedName: rawCited || null,
      operator: null,
    };
  }

  if (aiDecision.intent === "ambiguous_homonym") {
    const homonymMatches = findOperatorMatchesByName(rawCited, systemOperators);
    return {
      status: "ambiguous_homonym",
      citedName: rawCited || null,
      operator: null,
      homonyms: homonymMatches.map((op) => ({
        id: op.id,
        name: op.name,
        funnels: normalizeIndustrialFunnels(op.funnels || []),
      })),
    };
  }

  // Prioridade 1: ID validado escolhido semanticamente pelo Gemini dentro do mesmo tenant
  const idMatch = aiDecision.matchedOperatorId
    ? systemOperators.find((op) => op.id === aiDecision.matchedOperatorId) || null
    : null;

  let chosen: SystemOperatorCandidate | null = idMatch;

  // Prioridade 2: fallback por nome (exato ou aproximado) se o Gemini não informou ID válido
  if (!chosen) {
    const nameMatches = findOperatorMatchesByName(rawCited, systemOperators);
    if (nameMatches.length > 1) {
      return {
        status: "ambiguous_homonym",
        citedName: rawCited || null,
        operator: null,
        homonyms: nameMatches.map((op) => ({
          id: op.id,
          name: op.name,
          funnels: normalizeIndustrialFunnels(op.funnels || []),
        })),
      };
    }
    chosen = nameMatches.length === 1 ? nameMatches[0] : null;
  }

  if (!chosen) {
    return {
      status: "not_found",
      citedName: rawCited || null,
      operator: null,
    };
  }

  const target = toDirectOperatorTarget(chosen);

  // Operador explicitamente fora da escala ativa de atendimento (`isInActiveFlow === false`,
  // ex.: carteira limpa / removido do rodízio):
  // - NUNCA pode ser oferecido proativamente por histórico (`offer_transfer` -> segue triagem normal);
  // - NUNCA pode receber transferência direta automática ignorando aprovação SDR (`direct_transfer` -> revisão humana).
  if (chosen.isInActiveFlow === false) {
    if (aiDecision.intent === "offer_transfer") {
      return {
        status: "past_reference_only",
        citedName: rawCited || chosen.name,
        operator: null,
      };
    }
    return {
      status: "operator_out_of_flow",
      citedName: rawCited || chosen.name,
      operator: target,
    };
  }

  // Operador ausente: pergunta primeiro se o cliente quer falar com outro consultor ou aguardar,
  // transferindo direto somente se o cliente já confirmou (`confirm_absent_transfer`).
  if (target.isAbsent && aiDecision.intent !== "confirm_absent_transfer") {
    return {
      status: "operator_absent",
      citedName: rawCited || chosen.name,
      operator: target,
    };
  }

  // Menção em aberto ("estava falando com o Victor"): oferece a transferência antes de transferir.
  if (aiDecision.intent === "offer_transfer") {
    return {
      status: "offer_transfer",
      citedName: rawCited || chosen.name,
      operator: target,
    };
  }

  return {
    status: "matched",
    citedName: rawCited || chosen.name,
    operator: target,
  };
}

export interface PendingDirectOperatorOffer {
  operatorId: string;
  operatorName: string;
  citedName: string;
  kind: "offer_transfer" | "operator_absent";
  offeredAt?: string;
}

const DIRECT_OPERATOR_OFFER_AFFIRMATIVE_RE =
  /^(?:(?:ola|oi|bom dia|boa tarde|boa noite)[\s,!.]*)?(?:sim|pode(?:\s+sim)?|pode\s+transferir|pode\s+passar|pode\s+me\s+transferir|pode\s+me\s+passar|pode\s+encaminhar|pode\s+ser|por\s+favor|pfv|pf|quero\s+sim|claro|com\s+certeza|isso(?:\s+mesmo)?|ok|okay|beleza|blz|perfeito|combinado|aguardo(?:\s+sim)?|prefiro\s+aguardar|vou\s+aguardar|espero(?:\s+sim)?|manda\s+pra\s+el[ea]|passa\s+pra\s+el[ea]|transfere(?:\s+pra\s+el[ea])?)(?:[\s,!.]*(?:por\s+favor|pfv|pf|obrigad[oa]|valeu|sim|muito\s+obrigad[oa]|pode\s+transferir|pode\s+passar|pra\s+el[ea]|para\s+el[ea]|por\s+gentileza|aguardo|espero)){0,3}[!.?]*$/;

const DIRECT_OPERATOR_OFFER_REJECTION_RE =
  /\b(?:nao|outro\s+(?:consultor|vendedor|atendente)|outra\s+pessoa|qualquer\s+(?:um|outro|consultor|vendedor)|pode\s+ser\s+outro|prefiro\s+outro|nao\s+precisa|deixa|cancel|outro\s+assunto)\b/;

/**
 * Resolve deterministicamente a confirmação curta do cliente ("Pode sim por favor", "Sim", "Aguardo")
 * no turno imediatamente seguinte a uma oferta explícita de transferência nominal (`offer_transfer` /
 * `operator_absent`), evitando que a omissão de `directOperatorRequest` pelo LLM jogue o cliente de
 * volta ao questionário de triagem (caso Weslley / Jhordan Rueda).
 */
export function resolvePendingDirectOperatorOfferReply(params: {
  pendingOffer: PendingDirectOperatorOffer | null | undefined;
  clientText: string;
  aiDecision: DirectOperatorAiDecision | null | undefined;
  systemOperators: readonly SystemOperatorCandidate[];
}): ResolvedDirectOperator | null {
  const { pendingOffer, clientText, aiDecision, systemOperators } = params;
  if (!pendingOffer?.operatorId) return null;
  // Se o LLM já devolveu uma decisão nominal explícita, deixa a resolução principal prevalecer.
  if (aiDecision?.intent) return null;
  const text = normalizeTriageText(clientText || "");
  if (!text || text.length > 90) return null;
  if (DIRECT_OPERATOR_OFFER_REJECTION_RE.test(text)) return null;
  if (!DIRECT_OPERATOR_OFFER_AFFIRMATIVE_RE.test(text)) return null;

  return resolveDirectOperatorRequest(
    {
      intent: pendingOffer.kind === "operator_absent" ? "confirm_absent_transfer" : "direct_transfer",
      citedName: pendingOffer.citedName || pendingOffer.operatorName,
      matchedOperatorId: pendingOffer.operatorId,
      matchedOperatorName: pendingOffer.operatorName,
    },
    systemOperators,
  );
}

/** Autorização por destino unificado, incluindo os nomes industriais anteriores. */
export function isEligibleIndustrialOperator(
  operator: {
    id: string;
    funnels: string[];
    isParticipating: boolean;
    isOnLeave: boolean;
    isPenalized?: boolean;
  },
  target: string,
  systemOperatorIds: ReadonlySet<string>,
): boolean {
  const normalized = normalizeTriageText(normalizeIndustrialFunnel(target));
  return (
    Boolean(normalized) &&
    systemOperatorIds.has(operator.id) &&
    operator.isParticipating === true &&
    operator.isOnLeave === false &&
    operator.isPenalized !== true &&
    Array.isArray(operator.funnels) &&
    operator.funnels.some(
      (funnel) =>
        typeof funnel === "string" &&
        normalizeTriageText(normalizeIndustrialFunnel(funnel)) === normalized,
    )
  );
}

export interface ResolveIndustrialRouteInput {
  text?: string;
  /** Descrição multimodal (ex.: etiqueta/foto de máquina lida pelo Gemini neste turno). */
  mediaDescription?: string | null;
  aiSubflow?: string | null;
  aiFunnelStage?: string | null;
  aiTargetFunnel?: string | null;
  collectedData: CollectedFields;
  existingSubflow?: string | null;
  existingStage?: string | null;
  existingFunnel?: string | null;
  /** Evidência produzida pelo servidor/catálogo ou revisão, nunca copiada do JSON do LLM. */
  machineEvidence?: {
    source: "catalog" | "manual_review";
    group: "PERSONNALITE" | "SEMI-INDUSTRIAL";
    confidence: number;
  };
  /** Resolução validada pelo servidor de pedido nominal de transferência direta. */
  directOperator?: ResolvedDirectOperator | null;
}

export function resolveIndustrialRoute(input: ResolveIndustrialRouteInput): IndustrialRoute {
  if (input.directOperator?.status === "matched" && input.directOperator.operator) {
    const targetOp = input.directOperator.operator;
    const subflowFromFunnel = targetOp.primaryFunnel ? declaredSubflow(targetOp.primaryFunnel) : null;
    const effectiveSubflow: IndustrialSubflow = subflowFromFunnel || "5A_CLIENTE";
    return {
      subflow: effectiveSubflow,
      funnelStage: INDUSTRIAL_ROUTES[effectiveSubflow].stage,
      targetFunnel: targetOp.primaryFunnel || INDUSTRIAL_ROUTES[effectiveSubflow].funnel,
      needsReview: false,
      reason: "direct_operator_requested",
      targetOperator: targetOp,
    };
  }
  if (input.directOperator?.status === "not_found") {
    // Mesmo quando não localiza o usuário apontado, o Fagner para imediatamente a triagem
    // para não ficar forçando barra, acionando revisão humana (awaiting_approval).
    return routeFor("5A_CLIENTE", "direct_operator_not_found", true);
  }
  if (input.directOperator?.status === "operator_out_of_flow") {
    // Operador citado está fora da escala ativa: nunca bypassa aprovação SDR nem joga em caixa inativa.
    return routeFor("5A_CLIENTE", "direct_operator_out_of_flow", true);
  }
  const fromCurrentText = textSubflow(input.text || "");
  const suppressNominalHumanRegex =
    input.directOperator?.status === "past_reference_only" ||
    input.directOperator?.status === "offer_transfer" ||
    input.directOperator?.status === "operator_absent" ||
    input.directOperator?.status === "ambiguous_homonym";
  // Fluxos informativos não-lead (currículos/RH e fornecedores/parcerias) encerram com orientação
  // oficial (Sólides / adm@tecfag.com.br) mesmo quando a pessoa diz "falar com o setor de compras"
  // ou "falar com alguém do RH", sem abrir fila humana nem aprovação SDR.
  if (
    !isIndustrialInformativeSubflow(fromCurrentText) &&
    (suppressNominalHumanRegex
      ? requestsGenericHuman(input.text || "")
      : requestsHuman(input.text || ""))
  ) {
    return routeFor("5A_CLIENTE", "human_requested", true);
  }
  const interest = collectedValue(
    input.collectedData,
    "MÁQUINA / PEÇA / INTERESSE",
    "SOLICITAÇÃO",
    "QUAL O TIPO DE PRODUTO?",
    "PRODUTO DE INTERESSE",
  );
  const existing =
    declaredSubflow(input.existingSubflow) ||
    declaredSubflow(input.existingFunnel) ||
    declaredSubflow(collectedValue(input.collectedData, "SETOR / FUNIL DE DESTINO", "SETOR"));
  const declared = declaredSubflow(input.aiSubflow) || declaredSubflow(input.aiTargetFunnel);
  const hardCurrent = strictHardOverrideSubflow(input.text || "", existing);
  const fromFields = textSubflow(interest);
  const commercial = new Set<IndustrialSubflow>(["MAQUINAS", "PERSONNALITE"]);

  // Proteção contra falso PECAS do próprio LLM quando o cliente quer máquina p/ embalar peças
  // (ex.: "embalar peças de carro") ou está em manutenção técnica ("não sabemos se alguma peça danificada").
  let effectiveDeclared = declared;
  if (declared === "PECAS") {
    const rawCombined = normalizeTriageText(`${input.text || ""} ${interest}`);
    const hasExplicitPart =
      isExplicitReplacementPartsIntent(input.text || "") ||
      isExplicitReplacementPartsIntent(interest);
    const interestIsMachine = fromFields !== null && commercial.has(fromFields);
    const interestIsSupport = fromFields === "3_AT";
    const mentionsPartsWordOnlyAsProductOrDamage =
      /\b(?:pecas?|insumos?)\b/.test(rawCombined) && !isReplacementPartsIntent(rawCombined);
    if (!hasExplicitPart && existing === "3_AT" && (interestIsSupport || mentionsPartsWordOnlyAsProductOrDamage)) {
      effectiveDeclared = "3_AT";
    } else if (!hasExplicitPart && interestIsMachine && existing && commercial.has(existing)) {
      effectiveDeclared = existing;
    } else if (
      !hasExplicitPart &&
      mentionsPartsWordOnlyAsProductOrDamage &&
      /\b(?:embalar|empacotar|selar|envasar|dosar|rotular|maquina|equipamento|solucao|linha|personnalite)\b/.test(
        rawCombined,
      )
    ) {
      effectiveDeclared = "MAQUINAS";
    }
  }

  // Manutenção / assistência técnica / suporte / manual para equipamento claramente de terceiro
  // (identificado por texto, áudio ou foto/etiqueta em mediaDescription/interesse):
  // encerra cordialmente em 3_AT_TERCEIROS sem abrir Aprovação SDR nem direcionar ao Suporte Técnico.
  if (
    isThirdPartyEquipmentMaintenanceIntent({
      text: input.text,
      mediaDescription: input.mediaDescription,
      interest,
      existingSubflow: existing,
      aiSubflow: declared,
    })
  ) {
    return routeFor("3_AT_TERCEIROS", declared === "3_AT_TERCEIROS" ? "declared_route" : "intent");
  }

  // Nova hierarquia de autoridade (Decisão 1):
  // 1) hardCurrent: override estrito apenas p/ casos 100% inequívocos (currículo, fornecedor, estorno, 2ª via boleto, defeito explícito, rastreio de pedido já comprado).
  // 2) effectiveDeclared: classificação semântica do Gemini no contexto completo da conversa (SOBERANA sobre regex fraco).
  // 3) strictFieldOverride: apenas quando Gemini retornou null e o interesse já tem intenção inequívoca.
  // 4) Fallback heurístico (fromCurrentText / fromFields) + estabilidade da rota anterior (existing).
  const strictFieldOverride = !effectiveDeclared
    ? strictHardOverrideSubflow(interest, existing)
    : null;

  const effectiveFallbackText =
    fromCurrentText === "PECAS" &&
    existing &&
    (commercial.has(existing) || existing === "3_AT") &&
    !isExplicitReplacementPartsIntent(input.text || "")
      ? null
      : fromCurrentText;

  let subflow =
    hardCurrent ||
    effectiveDeclared ||
    strictFieldOverride ||
    effectiveFallbackText ||
    fromFields ||
    null;
  let reason: IndustrialRoute["reason"] = hardCurrent
    ? "intent"
    : effectiveDeclared
      ? "declared_route"
      : strictFieldOverride || effectiveFallbackText || fromFields
        ? "intent"
        : "declared_route";

  if (!subflow) {
    subflow = existing;
    reason = "previous_route";
  }
  if (input.aiFunnelStage === "sem_resposta" && !fromCurrentText && !declared && !fromFields) {
    return {
      subflow: null,
      funnelStage: "sem_resposta",
      targetFunnel: null,
      needsReview: false,
      reason: "unknown",
    };
  }
  if (!subflow) {
    const other = input.aiFunnelStage === "outros" && !suppressNominalHumanRegex;
    if (other) return routeFor("5A_CLIENTE", "unknown", true);
    return {
      subflow: null,
      funnelStage: other ? "outros" : "triagem",
      targetFunnel: null,
      needsReview: other,
      reason: "unknown",
    };
  }
  if (commercial.has(subflow)) {
    const evidence = input.machineEvidence;
    const trusted =
      evidence &&
      ["catalog", "manual_review"].includes(evidence.source) &&
      Number.isFinite(evidence.confidence) &&
      evidence.confidence >= 0.7 &&
      evidence.confidence <= 1;
    if (trusted)
      return routeFor(evidence.group === "PERSONNALITE" ? "PERSONNALITE" : "MAQUINAS", reason);
    const mentionsPremium =
      subflow === "PERSONNALITE" ||
      /\b(?:personnalite|personalite)\b/.test(
        normalizeTriageText(`${input.text || ""} ${interest}`),
      );
    return routeFor(
      "MAQUINAS",
      mentionsPremium ? "classification_pending" : reason,
      mentionsPremium,
    );
  }
  return routeFor(subflow, reason);
}

function routeFor(
  subflow: IndustrialSubflow,
  reason: IndustrialRoute["reason"],
  needsReview = false,
): IndustrialRoute {
  return {
    subflow,
    funnelStage: INDUSTRIAL_ROUTES[subflow].stage,
    targetFunnel: INDUSTRIAL_ROUTES[subflow].funnel,
    needsReview: needsReview || subflow === "5A_CLIENTE",
    reason,
  };
}

/** Validação local de CPF/CNPJ; não prova titularidade nem situação cadastral. */
export function isValidTriageDocument(raw: string): boolean {
  if (!/^[\d.\s/()-]+$/.test(raw)) return false;
  const digits = raw.replace(/\D/g, "");
  if (![11, 14].includes(digits.length) || /^(\d)\1+$/.test(digits)) return false;
  const check = (body: string, weights: number[]) => {
    const sum = [...body].reduce(
      (total, digit, index) => total + Number(digit) * weights[index],
      0,
    );
    return sum % 11 < 2 ? 0 : 11 - (sum % 11);
  };
  const weights =
    digits.length === 11 ? [10, 9, 8, 7, 6, 5, 4, 3, 2] : [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const body = digits.slice(0, -2);
  const first = check(body, weights);
  const second = check(body + first, digits.length === 11 ? [11, ...weights] : [6, ...weights]);
  return digits.endsWith(`${first}${second}`);
}

/**
 * Detecta tentativa de CPF/CNPJ com erro de digitação ou dígito faltante/sobrando no turno do cliente
 * (W10.6 — casos Jhonatan CPF `12157730601` com dígito verificador inválido e Luiz Carlos CNPJ
 * `1999952300011` com 13 dígitos), evitando confundir números de telefone celular/WhatsApp com CPF.
 */
export function detectInvalidDocumentCandidateInText(
  raw: string,
  options?: { botAskedDocumentRecently?: boolean },
): { kind: "cpf" | "cnpj"; digits: string } | null {
  const text = String(raw || "").trim();
  if (!text) return null;

  // 1. Padrões explícitos formatados de CNPJ (12-15 dígitos com barra ou pontos)
  const formattedCnpjMatches = text.match(/\b\d{2}\.?\d{3}\.?\d{3}\/\d{4}-?\d{1,3}\b/g) || [];
  for (const m of formattedCnpjMatches) {
    const digits = m.replace(/\D/g, "");
    if (digits.length >= 12 && digits.length <= 15 && !isValidTriageDocument(m)) {
      return { kind: "cnpj", digits };
    }
  }

  // 2. Padrões explícitos formatados de CPF (com pontos e traço)
  const formattedCpfMatches = text.match(/\b\d{3}\.\d{3}\.\d{3}[-\s]?\d{1,3}\b/g) || [];
  for (const m of formattedCpfMatches) {
    const digits = m.replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 12 && !isValidTriageDocument(m)) {
      return { kind: "cpf", digits };
    }
  }

  // 3. Sequências numéricas puras (11 ou 13-15 dígitos) fora de contexto explícito de telefone/CEP/pedido
  const normLower = normalizeTriageText(text);
  const mentionsPhoneContext =
    /\b(?:whats|zap|celular|telefone|fone|ligar|contato|numero\s+de\s+telefone)\b/.test(normLower);
  const rawDigitMatches = Array.from(text.matchAll(/(?<!\d)\d{11,15}(?!\d)/g));
  for (const match of rawDigitMatches) {
    const token = match[0];
    const matchIndex = match.index ?? 0;
    if (isValidTriageDocument(token)) continue;
    // Telefone com DDI Brasil (55 + 2 DDD + 8-9 dígitos = 12-13 dígitos começando com 55)
    if (token.startsWith("55") && (token.length === 12 || token.length === 13) && mentionsPhoneContext) {
      continue;
    }

    // W12 / C-4 (caso Igor Matos Abreu — "pedido: # 1680070522422-01"):
    // Ignora números de pedido VTEX (13 dígitos + "-01"), protocolo, rastreio, OS ou NF/chave,
    // exceto quando imediatamente rotulados como CPF/CNPJ.
    const beforeSlice = text.slice(Math.max(0, matchIndex - 36), matchIndex);
    const afterSlice = text.slice(matchIndex + token.length, matchIndex + token.length + 12);
    const normBefore = normalizeTriageText(beforeSlice);
    const explicitlyLabeledAsDoc = /\b(?:cnpj|cpf)\s*[:#-]?\s*$/.test(normBefore);
    if (!explicitlyLabeledAsDoc) {
      const hasVtexOrderSuffix = /^-\d{2}\b/.test(afterSlice);
      const hasOrderOrProtocolPrefix =
        /(?:#|\b(?:pedido|n[°ºo.]?\s*(?:do\s+)?pedido|numero\s+do\s+pedido|ordem|os|protocolo|rastreio|rastreamento|codigo\s+de\s+rastreio|nota\s+fiscal|nf-?e?|danfe|boleto|codigo\s+de\s+barras|venda))\b/i.test(
          beforeSlice,
        ) ||
        /\b(?:pedido|ordem|protocolo|rastreio|rastreamento|nota\s+fiscal|danfe|boleto|venda)\b/.test(
          normBefore,
        );
      if (hasOrderOrProtocolPrefix || (hasVtexOrderSuffix && token.length === 13)) {
        continue;
      }
    }

    if (token.length === 13 || token.length === 14 || token.length === 15) {
      // Ignora telefone DDI 55 + DDD + 9xxxx-xxxx mesmo sem palavra "whatsapp"
      if (token.length === 13 && /^55[1-9][1-9]9\d{8}$/.test(token)) continue;
      return { kind: "cnpj", digits: token };
    }
    if (token.length === 11) {
      // Celular brasileiro típico: [DDD 11..99] + 9 + 8 dígitos
      const looksLikeBrMobile = /^[1-9][1-9]9\d{8}$/.test(token);
      if (looksLikeBrMobile && (!options?.botAskedDocumentRecently || mentionsPhoneContext)) {
        continue;
      }
      if (mentionsPhoneContext && !options?.botAskedDocumentRecently) continue;
      return { kind: "cpf", digits: token };
    }
  }

  return null;
}

/**
 * W12 / C-4 (caso CLAUDEMIR — CPF 886.460.709-53):
 * Detecta se as mensagens do bot afirmam falsamente que anotaram/registraram/confirmaram
 * o CPF/CNPJ (tanto na forma "CPF registrado" quanto "Anotei seu CPF").
 */
export function messagesFalselyConfirmInvalidDocument(messages: readonly string[]): boolean {
  const joined = messages
    .map((m) => String(m || "").trim())
    .filter(Boolean)
    .join(" ");
  if (!joined) return false;
  const norm = normalizeTriageText(joined);
  return (
    /\b(?:documento|cpf|cnpj)\s+(?:registrad[oa]|anotad[oa]|confirmad[oa]|recebid[oa]\s+com\s+sucesso|salvo|validad[oa])\b/.test(
      norm,
    ) ||
    /\b(?:anotei|registrei|salvei|confirmei|recebi)\s+(?:o\s+|a\s+|os\s+|as\s+|seu\s+|sua\s+|teu\s+|tua\s+)?(?:numero\s+d[eo]\s+)?(?:cpf|cnpj|documento)\b/.test(
      norm,
    )
  );
}

/**
 * W12 / C-1 (caso Diego Giacomelli — "Tinha 1 número errado mesmo"):
 * Verifica se o bot acabou de pedir ao cliente para conferir/corrigir um dígito de CNPJ/CPF.
 */
export function botRecentlyAskedDocumentVerification(botMessages: readonly string[]): boolean {
  return (botMessages || []).slice(-3).some((msg) => {
    const norm = normalizeTriageText(msg || "");
    if (!norm) return false;
    const mentionsDoc = /\b(?:cnpj|cpf|documento|digito|digitos)\b/.test(norm);
    const mentionsErrorOrCheck =
      /\b(?:faltou|faltando|trocou|incorret[oa]|invalid[oa]|erro|confer(?:ir|e|a)|corrig(?:ir|e|a)|digitacao)\b/.test(
        norm,
      );
    return mentionsDoc && mentionsErrorOrCheck;
  });
}

/**
 * W11.1 (caso Raimundo Albino — CPF 81206503253):
 * Verifica se a resposta gerada pelo LLM efetivamente pediu ao cliente para conferir/corrigir
 * o CPF/CNPJ inválido, em vez de dizer falsamente "Documento registrado" ou "Anotei seu CPF".
 */
export function messagesAskToVerifyInvalidDocument(messages: readonly string[]): boolean {
  const joined = messages
    .map((m) => String(m || "").trim())
    .filter(Boolean)
    .join(" ");
  if (!joined) return false;
  const norm = normalizeTriageText(joined);
  // Se o bot afirmou que registrou/anotou/confirmou o documento, não está pedindo correção válida
  if (messagesFalselyConfirmInvalidDocument(messages)) {
    return false;
  }
  const mentionsDoc = /\b(?:cpf|cnpj|documento|digitos?)\b/.test(norm);
  const asksCorrection =
    /\b(?:confer(?:ir|e|a)|corrig(?:ir|e|a)|verific(?:ar|a|ue)|invalid[oa]|faltou|faltando|trocou|incorret[oa]|incomplet[oa]|digitacao|envi(?:ar|e)\s+(?:novamente|de\s+novo)|pass(?:ar|e)\s+(?:novamente|de\s+novo)|mand(?:ar|e)\s+(?:novamente|de\s+novo)|revis(?:ar|e))\b/.test(
      norm,
    );
  return mentionsDoc && asksCorrection;
}

/**
 * W11.1: Impede persistir CPF/CNPJ numericamente inválido (reprovado no módulo 11)
 * em `collectedData` durante a 1ª tentativa de validação (`invalidDocRetryCount < 1`).
 */
export function shouldBlockInvalidIndustrialDocumentPersistence(
  rawValue: string,
  invalidDocRetryCount: number,
): boolean {
  if (invalidDocRetryCount >= 1) return false;
  const trimmed = String(rawValue || "").trim();
  if (!trimmed) return false;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 8) return false;
  return !isValidTriageDocument(trimmed);
}

/**
 * W11.1: Diretiva pré-LLM para CPF/CNPJ com dígitos verificadores inválidos ou incompletos.
 */
export function buildInvalidDocumentPromptDirective(candidate: {
  kind: "cpf" | "cnpj";
  digits: string;
}): string {
  const label = candidate.kind.toUpperCase();
  return `\n⚠️ ALERTA DE ${label} INVÁLIDO (${candidate.digits}): O ${label} informado pelo cliente POSSUI ERRO MATEMÁTICO nos dígitos verificadores ou está incompleto.
É ESTRITAMENTE PROIBIDO DIZER "Documento registrado", INVENTAR NOME DE EMPRESA OU MARCAR 'CNPJ OU CPF' COMO PREENCHIDO!
- NÃO inclua 'CNPJ OU CPF' nem 'CNPJ' em \`extractedData\`.
- Informe o cliente com simpatia que o ${label} (${candidate.digits}) parece ter algum dígito faltando ou trocado na digitação e peça a gentileza de conferir e reenviar antes de prosseguir.`;
}

/**
 * W11.8 (caso Luís Fernando → Guilherme):
 * Detecta promessas indevidas de notificar/transferir diretamente para um operador nominal
 * que está fora da escala automática (`operator_out_of_flow`) ou não localizado (`not_found`).
 */
export function claimsOutOfFlowNominalOperatorPromise(
  messages: readonly string[],
  citedNames: readonly (string | null | undefined)[] = [],
): boolean {
  const joined = messages
    .map((m) => String(m || "").trim())
    .filter(Boolean)
    .join(" ");
  if (!joined) return false;
  const norm = normalizeTriageText(joined);

  if (
    /\b(?:esta\s+disponivel|ja\s+(?:estou\s+te\s+)?transferindo|transferi\s+para|sera\s+notificad[oa]|vai\s+ser\s+notificad[oa]|vou\s+notificar|ja\s+notifiquei|vou\s+avisar|ja\s+avisei|estou\s+avisando|estou\s+notificando)\b/.test(
      norm,
    )
  ) {
    return true;
  }

  const firstNames = Array.from(
    new Set(
      citedNames
        .map((n) => normalizeTriageText(String(n || "").trim().split(/\s+/)[0] || ""))
        .filter((n) => n.length >= 3),
    ),
  );
  for (const name of firstNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const promiseRe = new RegExp(
      `\\b(?:(?:o|a)\\s+)?${escaped}\\s+(?:sera|vai|ira|ja\\s+foi|esta\\s+sendo)\\s+(?:notificad[oa]|avisad[oa]|acionad[oa]|encaminhad[oa]|atender|retornar|entrar\\s+em\\s+contato|te\\s+atender|te\\s+chamar|falar\\s+com\\s+voce|dar\\s+continuidade)\\b|\\b(?:encaminh(?:ei|ando|ar)|direcion(?:ei|ando|ar)|transfer(?:i|indo|ir)|pass(?:ei|ando|ar)|notific(?:ar|ando|ei)|avis(?:ar|ando|ei))\\s+(?:seu\\s+atendimento\\s+|voce\\s+|o\\s+atendimento\\s+)?(?:para|ao|a|o)\\s+${escaped}\\b`,
      "i",
    );
    if (promiseRe.test(norm)) {
      return true;
    }
  }
  return false;
}

export const INDUSTRIAL_ALL_DISPLAY_FIELDS = [
  "NOME COMPLETO",
  "EMPRESA",
  "CNPJ OU CPF",
  "RAMO / O QUE EMBALA",
  "MÁQUINA / PEÇA / INTERESSE",
  "SEMI - PERSONNALITÉ",
  "VOLUME / PRODUÇÃO",
  "SETOR / FUNIL DE DESTINO",
] as const;

export type IndustrialDisplayField = (typeof INDUSTRIAL_ALL_DISPLAY_FIELDS)[number];

export interface AdaptiveIndustrialFieldContext {
  subflow?: string | null;
  funnelStage?: string | null;
  targetFunnel?: string | null;
  collectedData?: CollectedFields | null;
  company?: string | null;
  document?: string | null;
  isCompleted?: boolean;
  text?: string;
}

export function resolveEffectiveIndustrialSubflow(
  ctx: AdaptiveIndustrialFieldContext,
): IndustrialSubflow | null {
  const data = ctx.collectedData || {};
  const fromExplicit = declaredSubflow(ctx.subflow);
  if (fromExplicit) return fromExplicit;

  const fromDataSector = declaredSubflow(
    collectedValue(data, "SETOR / FUNIL DE DESTINO", "SETOR"),
  );
  if (fromDataSector) return fromDataSector;

  const fromTargetFunnel = declaredSubflow(ctx.targetFunnel);
  if (fromTargetFunnel) return fromTargetFunnel;

  const stage = normalizeTriageText(ctx.funnelStage || "");
  if (stage === "maquinas") return "MAQUINAS";
  if (stage === "personalite") return "PERSONNALITE";
  if (stage === "pecas") return "PECAS";
  if (stage === "assistencia tecnica") return "3_AT";
  if (stage === "pos venda") return "POS_VENDA";
  if (stage === "financeiro") {
    const hasDoc = Boolean(
      collectedValue(data, "CNPJ OU CPF", "CNPJ", "CPF") ||
        (ctx.document && ctx.document.trim()) ||
        data._KNOWN_COMPANY_CONFIRMED?.status === "filled",
    );
    return hasDoc ? "2A_BOLETO" : "2C_OUTROS";
  }
  if (stage === "outros") return "5A_CLIENTE";

  return resolveIndustrialRoute({
    text: ctx.text,
    collectedData: data,
    existingSubflow: ctx.subflow,
    existingStage: ctx.funnelStage,
    existingFunnel: ctx.targetFunnel,
  }).subflow;
}

/**
 * Retorna a lista de campos do painel "Dados Coletados" adaptada ao setor/subfluxo da triagem.
 * Setores não-comerciais (Peças, Assistência Técnica, Financeiro, Pós-Venda, Outros) exibem
 * apenas os campos pertinentes ao seu fluxo (mais quaisquer campos extras já preenchidos).
 */
export function getIndustrialTargetFields(
  ctx: AdaptiveIndustrialFieldContext,
): IndustrialDisplayField[] {
  const data = ctx.collectedData || {};
  const subflow = resolveEffectiveIndustrialSubflow(ctx);
  const hasSemiPersonnaliteValue = Boolean(
    collectedValue(
      data,
      "SEMI - PERSONNALITÉ",
      "SEMI - PERSONALITÉ",
      "SEMI - PERSONNALITE",
      "SEMI_PERSONNALITE",
      "LINHA COMERCIAL",
      "MODALIDADE",
    ),
  );

  if (!subflow || subflow === "MAQUINAS" || subflow === "PERSONNALITE") {
    return hasSemiPersonnaliteValue
      ? [...INDUSTRIAL_ALL_DISPLAY_FIELDS]
      : INDUSTRIAL_ALL_DISPLAY_FIELDS.filter((f) => f !== "SEMI - PERSONNALITÉ");
  }

  const policyFields = new Set<RequiredField>(
    INDUSTRIAL_ROUTES[subflow].fields as readonly RequiredField[],
  );

  const hasCompanyValue = Boolean(
    collectedValue(data, "EMPRESA") || (ctx.company && ctx.company.trim()),
  );
  const hasDocValue = Boolean(
    collectedValue(data, "CNPJ OU CPF", "CNPJ", "CPF") ||
      (ctx.document && ctx.document.trim()) ||
      data._KNOWN_COMPANY_CONFIRMED?.status === "filled",
  );
  const hasApplicationValue = Boolean(collectedValue(data, "RAMO / O QUE EMBALA"));
  const hasProductionValue = Boolean(collectedValue(data, "VOLUME / PRODUÇÃO"));
  const hasNameValue = Boolean(collectedValue(data, "NOME COMPLETO"));
  const hasRequestValue = Boolean(
    collectedValue(
      data,
      "MÁQUINA / PEÇA / INTERESSE",
      "MÁQUINA DE INTERESSE",
      "MAQUINA DE INTERESSE",
      "SOLICITAÇÃO",
      "QUAL O TIPO DE PRODUTO?",
      "PRODUTO DE INTERESSE",
    ),
  );

  const result: IndustrialDisplayField[] = [];

  if (policyFields.has("name") || hasNameValue || (!ctx.isCompleted && policyFields.size === 0)) {
    result.push("NOME COMPLETO");
  }

  if (policyFields.has("document") || hasCompanyValue) {
    result.push("EMPRESA");
  }

  if (policyFields.has("document") || hasDocValue) {
    result.push("CNPJ OU CPF");
  }

  if (policyFields.has("application") || hasApplicationValue) {
    result.push("RAMO / O QUE EMBALA");
  }

  if (
    policyFields.has("request") ||
    hasRequestValue ||
    (!ctx.isCompleted && policyFields.size === 0)
  ) {
    result.push("MÁQUINA / PEÇA / INTERESSE");
  }

  if (hasSemiPersonnaliteValue) {
    result.push("SEMI - PERSONNALITÉ");
  }

  if (policyFields.has("production") || hasProductionValue) {
    result.push("VOLUME / PRODUÇÃO");
  }

  result.push("SETOR / FUNIL DE DESTINO");
  return result;
}

/**
 * Normaliza o dicionário `collectedData` para exibição e cálculo de progresso:
 * - Remove chaves internas iniciadas por `_`
 * - Preenche `EMPRESA` quando já conhecida no cadastro/sessão (ou "Pessoa Física (CPF)" quando CPF válido sem empresa)
 * - Preenche `CNPJ OU CPF` quando já conhecido no vínculo ou confirmado pelo cadastro
 * - Preenche `SETOR / FUNIL DE DESTINO` a partir da rota identificada
 */
export function getAdaptiveIndustrialCollectedData(
  ctx: AdaptiveIndustrialFieldContext,
): CollectedFields {
  const raw = ctx.collectedData || {};
  const subflow = resolveEffectiveIndustrialSubflow(ctx);
  const targetFields = getIndustrialTargetFields(ctx);

  const normalized: CollectedFields = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (key.startsWith("_")) continue;
    normalized[key] = entry ? { ...entry } : { value: "Aguardando...", status: "pending" };
  }

  const nameVal = collectedValue(raw, "NOME COMPLETO");
  const companyVal =
    collectedValue(raw, "EMPRESA") || (ctx.company && ctx.company.trim() ? ctx.company.trim() : "");
  const docVal =
    collectedValue(raw, "CNPJ OU CPF", "CNPJ", "CPF") ||
    (ctx.document && ctx.document.trim() ? ctx.document.trim() : "");
  const appVal = collectedValue(raw, "RAMO / O QUE EMBALA");
  const reqVal = collectedValue(
    raw,
    "MÁQUINA DE INTERESSE",
    "MAQUINA DE INTERESSE",
    "MÁQUINA / PEÇA / INTERESSE",
    "SOLICITAÇÃO",
    "QUAL O TIPO DE PRODUTO?",
    "PRODUTO DE INTERESSE",
  );
  const semiPersonnaliteVal = collectedValue(
    raw,
    "SEMI - PERSONNALITÉ",
    "SEMI - PERSONALITÉ",
    "SEMI - PERSONNALITE",
    "SEMI_PERSONNALITE",
    "LINHA COMERCIAL",
    "MODALIDADE",
  );
  const prodVal = collectedValue(raw, "VOLUME / PRODUÇÃO");
  const routeFunnel =
    collectedValue(raw, "SETOR / FUNIL DE DESTINO", "SETOR") ||
    (ctx.targetFunnel && ctx.targetFunnel.trim() ? ctx.targetFunnel.trim() : "") ||
    (subflow ? INDUSTRIAL_ROUTES[subflow].funnel : "");

  const isCpfOnly =
    Boolean(docVal) &&
    docVal.replace(/\D/g, "").length === 11 &&
    isValidTriageDocument(docVal) &&
    !companyVal;

  const isKnownCompanyConfirmed =
    raw._KNOWN_COMPANY_CONFIRMED?.status === "filled" && Boolean(companyVal);

  const resolvedValues: Record<IndustrialDisplayField, string> = {
    "NOME COMPLETO": nameVal,
    EMPRESA: companyVal || (isCpfOnly && ctx.isCompleted ? "Pessoa Física (CPF)" : ""),
    "CNPJ OU CPF": docVal || (isKnownCompanyConfirmed ? "Vinculado ao cadastro" : ""),
    "RAMO / O QUE EMBALA": appVal,
    "MÁQUINA / PEÇA / INTERESSE": reqVal,
    "SEMI - PERSONNALITÉ": semiPersonnaliteVal,
    "VOLUME / PRODUÇÃO": prodVal,
    "SETOR / FUNIL DE DESTINO": routeFunnel,
  };

  const result: CollectedFields = {};
  for (const field of targetFields) {
    const val = resolvedValues[field];
    if (val) {
      result[field] = { value: val, status: "filled" };
    } else {
      result[field] = { value: "Aguardando...", status: "pending" };
    }
  }

  return result;
}

export function computeIndustrialTriageProgress(ctx: AdaptiveIndustrialFieldContext): {
  filledCount: number;
  totalCount: number;
  percentage: number;
  targetFields: IndustrialDisplayField[];
  adaptiveData: CollectedFields;
} {
  const targetFields = getIndustrialTargetFields(ctx);
  const adaptiveData = getAdaptiveIndustrialCollectedData(ctx);
  const totalCount = targetFields.length || 1;
  const filledCount = targetFields.filter((key) =>
    Boolean(collectedValue(adaptiveData, key)),
  ).length;

  const percentage = Math.min(100, Math.round((filledCount / totalCount) * 100));

  return {
    filledCount,
    totalCount,
    percentage,
    targetFields,
    adaptiveData,
  };
}

export function assessIndustrialReadiness(
  route: IndustrialRoute,
  data: CollectedFields,
): {
  ready: boolean;
  missing: RequiredField[];
  action: "collect" | "handoff" | "inform" | "review";
  createsDeal: boolean;
} {
  if (route.reason === "direct_operator_requested" && route.targetOperator?.id) {
    return { ready: true, missing: [], action: "handoff", createsDeal: false };
  }
  if (!route.subflow)
    return {
      ready: false,
      missing: [],
      action: route.needsReview ? "review" : "collect",
      createsDeal: false,
    };
  const policy = INDUSTRIAL_ROUTES[route.subflow];
  const hasVerifiedKnownCompany =
    data._KNOWN_COMPANY_CONFIRMED?.status === "filled" &&
    Boolean(collectedValue(data, "EMPRESA"));
  const available: Record<RequiredField, boolean> = {
    name: Boolean(collectedValue(data, "NOME COMPLETO")),
    document:
      isValidTriageDocument(collectedValue(data, "CNPJ OU CPF", "CNPJ", "CPF")) ||
      hasVerifiedKnownCompany,
    request: Boolean(
      collectedValue(
        data,
        "MÁQUINA / PEÇA / INTERESSE",
        "SOLICITAÇÃO",
        "QUAL O TIPO DE PRODUTO?",
        "PRODUTO DE INTERESSE",
      ),
    ),
    application: Boolean(collectedValue(data, "RAMO / O QUE EMBALA")),
    production: Boolean(collectedValue(data, "VOLUME / PRODUÇÃO")),
  };
  const missing = (policy.fields as readonly RequiredField[]).filter((key) => !available[key]);
  if (route.reason === "site_partial_abandonment")
    return { ready: false, missing, action: "review", createsDeal: false };
  if (
    route.reason === "human_requested" ||
    route.reason === "specialist_review" ||
    route.reason === "third_party_contact_referral" ||
    route.reason === "direct_operator_not_found" ||
    route.reason === "direct_operator_out_of_flow"
  )
    return { ready: true, missing: [], action: "review", createsDeal: false };
  return {
    ready: missing.length === 0,
    missing,
    action: missing.length ? "collect" : route.needsReview ? "review" : policy.action,
    createsDeal: policy.createsDeal && !route.needsReview,
  };
}

/** Critérios de conclusão separados das palavras de despedida produzidas pelo modelo. */
export function canFinishIndustrialTriage(params: {
  route: IndustrialRoute;
  data: CollectedFields;
  isCompleted?: boolean;
  hasPendingQuestion?: boolean;
}): boolean {
  const ready = assessIndustrialReadiness(params.route, params.data);
  if (
    params.route.reason === "human_requested" ||
    params.route.reason === "specialist_review" ||
    params.route.reason === "third_party_contact_referral" ||
    params.route.reason === "direct_operator_not_found" ||
    params.route.reason === "direct_operator_out_of_flow" ||
    (params.route.reason === "direct_operator_requested" && Boolean(params.route.targetOperator?.id))
  )
    return true;
  if (ready.action === "inform") return true;
  return ready.ready && params.isCompleted === true && !params.hasPendingQuestion;
}

const INVALID_PERSON_NAME_EXACT = new Set([
  "em reuniao",
  "ocupado",
  "ausente",
  "disponivel",
  "online",
  "offline",
  "nome privado",
  "privado",
  "cliente",
  "cliente whatsapp",
  "contato",
  "visitante",
  "usuario",
  "lead",
  "whatsapp",
  "sem nome",
  "nao informado",
  "nao informada",
  "comercial",
  "financeiro",
  "vendas",
  "compras",
  "atendimento",
  "suporte",
  "sac",
  "adm",
  "admin",
  "administrativo",
  "rh",
  "ti",
  "marketing",
  "recepcao",
  "escritorio",
  "empresa",
]);

const INVALID_PERSON_NAME_MOTTO_PATTERN =
  /\b(?:deus\s+no\s+controle|fe\s+em\s+deus|jesus\s+e\s+fiel|so\s+deus|abencoad[oa]\s+por\s+deus|gratidao\s+a\s+deus)\b/i;

const CRM_DIRTY_CONTACT_TAG_PATTERN =
  /(?:^(?:fagner|valentina|sdr|lead|triagem|atendimento)\s*[|\-–—:]|\b0\d{4,}\b|\b\d{5,}\b|\s[-–—|]\s*(?:pecas|maquinas|suporte|vendas|pos[\s-]?venda|venda\s+site|financeiro|personnalite|personalite|sdr|compras|atendimento|cliente)\b)/i;

/**
 * Valida se um valor representa um nome humano plausível (impedindo que apelidos/status
 * de perfil do WhatsApp como "Em Reuniao", ".", "DEUS NO CONTROLE 😎", rótulos sujos de
 * agenda/CRM como "Sergio - 0022085 - PEÇAS - KLF", e-mails ou telefones virem NOME COMPLETO).
 */
export function isValidIndustrialPersonName(raw?: string | null): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  if (clean.includes("@")) return false;
  // Rejeita nomes com emojis (ex.: "DEUS NO CONTROLE 😎", "Bem Natural 💚")
  if (/\p{Extended_Pictographic}/u.test(clean)) return false;
  const digitsOnly = clean.replace(/[\s().+-]/g, "");
  if (/^\d{6,20}$/.test(digitsOnly)) return false;
  const normalized = normalizeTriageText(clean);
  if (!normalized || normalized.length < 2) return false;
  if (INVALID_PERSON_NAME_EXACT.has(normalized)) return false;
  if (INVALID_PERSON_NAME_MOTTO_PATTERN.test(normalized)) return false;
  if (CRM_DIRTY_CONTACT_TAG_PATTERN.test(normalized)) return false;
  // Rejeita nomes de contato com múltiplos separadores de etiqueta ("Nome - Código - Empresa")
  if ((clean.match(/\s+[-–—|]\s+/g) || []).length >= 2) return false;
  // Rejeita apenas pontuação/símbolos/emojis sem ao menos 2 letras reais
  const lettersOnly = clean.replace(/[^\p{L}]/gu, "");
  if (lettersOnly.length < 2) return false;
  return true;
}

/**
 * Detecta resistência explícita do cliente à pergunta de produtividade/volume quando os demais
 * dados comerciais (nome, empresa/CNPJ, máquina e aplicação) já foram fornecidos — evitando
 * loops repetitivos de cobrança de produção (ex.: "me passa as opções e suas capacidades",
 * "sem mais perguntas", "não importa quanto produzo").
 */
export function isClientResistingProductionQuestion(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text || text.length > 260) return false;
  // Se trouxe um número com unidade/cadência real de produção, não é resistência — é resposta válida!
  if (
    /\b\d[\d.,]*\s*(?:mil\s+)?(?:un(?:id(?:ade)?s?)?|pcs?|pecas?|pacotes?|sacos?|potes?|frascos?|garrafas?|caixas?|capsulas?|saches?|kg|quilos?|litros?|l)\s*(?:\/|\bpor\b|\bao\b|\bna\b|\bno\b)\s*(?:min(?:uto)?|h|hr|hora|dia|semana|mes|turno)\b/.test(
      text,
    )
  ) {
    return false;
  }
  return (
    /\b(?:sem\s+mais\s+perguntas|chega\s+de\s+perguntas|nao\s+quero\s+responder\s+mais)\b/.test(text) ||
    /\b(?:me\s+(?:passa|manda|envia|mostra)|passa|manda|mostra)\s+(?:as\s+|os\s+)?(?:opcoes|modelos|maquinas|equipamentos|catalogo)\s*(?:e\s+(?:as\s+|suas\s+)?capacidades|que\s+(?:eu\s+)?vejo|pra\s+eu\s+ver|para\s+eu\s+ver|primeiro)\b/.test(
      text,
    ) ||
    /\b(?:nao\s+importa\s+(?:quanto|a\s+producao|o\s+volume)|prefiro\s+ver\s+as\s+opcoes|depois\s+vejo\s+(?:a\s+)?(?:producao|media)|nao\s+sei\s+(?:informar|dizer)\s+(?:a\s+)?(?:producao|produtividade|media|volume)|nao\s+tenho\s+(?:como\s+saber|essa\s+estimativa|uma\s+estimativa|estimativa\s+agora|media\s+definida))\b/.test(
      text,
    )
  );
}

/**
 * Detecta resposta mínima/frustrada enviada logo após resistência à produtividade
 * (ex.: ".", "...", "nao sei", "nao tenho media").
 */
export function isTerseProductionFrustrationTurn(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  const text = normalizeTriageText(clean);
  if (!/[a-z0-9]/.test(text)) return true; // ex.: ".", "...", "?"
  return /^(?:nao sei|sei nao|nao tenho|nao tenho media|nao tenho uma media correta|tanto faz|pula|pode seguir|sem mais perguntas|ja disse|ja falei)$/.test(
    text,
  );
}

/**
 * Detecta respostas excessivamente vagas para `VOLUME / PRODUÇÃO` sem números nem escala real
 * (ex.: "muito", "muito trigo", "bastante", "pouco", "muita coisa"), evitando marcar o campo
 * como preenchido antes de o cliente informar uma ordem de grandeza aproximada.
 */
export function isVagueIndustrialProductionValue(raw?: string | null): boolean {
  const normalized = normalizeTriageText(String(raw || ""));
  if (!normalized) return true;
  // Qualquer dígito numérico (ex.: "3000/h", "50 por dia") ou declaração explícita de desconhecimento/escala já é válida
  if (/\d/.test(normalized)) return false;
  if (
    /\b(?:nao sei|nao sei informar|nao tenho como saber|sem estimativa|nao tenho estimativa|nao tenho media|nao tenho uma media|ainda nao tenho essa informacao|nao tenho essa informacao|nao informado|a definir com especialista|ainda nao sei|ainda nao defini|comecando agora|iniciando|artesanal|escala industrial|pequena producao|producao pequena|producao baixa|producao menor|media producao|alta producao|grande producao|pequena escala|media escala|alta escala|grande escala|baixo volume|volume baixo|medio volume|alto volume|grande volume|pequeno porte|demanda pequena|demanda baixa|baixa demanda|quantidade pequena|quantidade baixa|quantidade nao e tao grande|nao e tao grande|nao e grande)\b/.test(
      normalized,
    )
  ) {
    return false;
  }
  return /^(?:muit[oa]s?|bastante|pouc[oa]s?|vari[oa]s?|um pouco|demais|bem pouco|muita coisa|bastante coisa|grande quantidade|alta quantidade|em grande quantidade)(?:\s+[a-z]{2,}){0,3}$/.test(
    normalized,
  );
}

/**
 * Detecta quando o cliente informa objetivamente que não sabe ou não possui a informação de
 * produtividade/volume ("ainda não tenho essa informação", "não tenho estimativa", etc.), além
 * da recusa explícita já tratada por `isClientResistingProductionQuestion`.
 */
export function isClientUnableOrRefusingProduction(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text || text.length > 320) return false;
  if (
    /\b\d[\d.,]*\s*(?:mil\s+)?(?:un(?:id(?:ade)?s?)?|pcs?|pecas?|pacotes?|sacos?|potes?|frascos?|garrafas?|caixas?|capsulas?|saches?|kg|quilos?|litros?|l)\s*(?:\/|\bpor\b|\bao\b|\bna\b|\bno\b)\s*(?:min(?:uto)?|h|hr|hora|dia|semana|mes|turno)\b/.test(
      text,
    )
  ) {
    return false;
  }
  if (isClientResistingProductionQuestion(raw)) return true;
  return (
    /\b(?:ainda\s+)?nao\s+tenho\s+(?:essa\s+|esta\s+)?(?:informacao|media|estimativa|previsao|dado|numero|ideia)\b/.test(
      text,
    ) ||
    /\bnao\s+(?:sei|sabemos)\s+(?:ainda|informar|dizer|estimar|a\s+media|o\s+volume|a\s+producao|a\s+produtividade|quanto)\b/.test(
      text,
    ) ||
    /\b(?:nao\s+faco\s+ideia|sem\s+(?:media|estimativa|previsao)\s*(?:de\s+producao|ainda)?|ainda\s+nao\s+defini(?:mos)?|nao\s+temos\s+(?:essa\s+)?(?:informacao|media|estimativa))\b/.test(
      text,
    )
  );
}

/**
 * Detecta quando o cliente recusa continuar respondendo ao questionário de qualificação, já é
 * cliente recorrente pronto para comprar/Pix de modelo conhecido, ou pede contato humano por
 * ligação/celular — devendo escalar imediatamente para Análise e revisão humana sem forçar barra.
 */
export function isClientRefusingAdditionalQualification(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean || clean.length > 420) return false;
  if (isClientDecliningTriage(clean) || isAutomatedBotOrUraMessage({ text: clean })) {
    return false;
  }
  if (isClientResistingProductionQuestion(clean)) return true;
  const text = normalizeTriageText(clean);
  if (!text) return false;

  // 1. Recusa explícita de continuar questionário / informar dados (CNPJ, CPF, volume, etc.)
  if (
    /\b(?:nao\s+(?:quero|vou|posso|desejo|tenho\s+interesse\s+em)\s+(?:passar|informar|fornecer|dar|compartilhar|enviar|responder)|prefiro\s+nao\s+(?:passar|informar|fornecer|dar|compartilhar|enviar|responder)|nao\s+estou\s+com\s+(?:o\s+)?(?:cnpj|cpf)|sem\s+(?:o\s+)?(?:cnpj|cpf)\s+(?:agora|aqui|facil)|muitas\s+perguntas|para\s+de\s+perguntar|chega\s+de\s+perguntas|sem\s+mais\s+perguntas|burocratic[oa]\s+assim|(?:so|somente|apenas)\s+(?:quero|preciso)\s+(?:d?[oa]\s+|de\s+um\s+)?(?:preco|valor|orcamento|cotacao|falar\s+com\s+(?:um\s+)?(?:vendedor|consultor|humano|atendente))|preciso\s+(?:so|somente|apenas)\s+(?:d?[oa]\s+|de\s+um\s+)?(?:preco|valor|orcamento|cotacao))\b/.test(
      text,
    )
  ) {
    return true;
  }

  // Não sequestra solicitações genuínas de assistência técnica/defeito ou peças de reposição
  const isSupportOrPartsContext =
    /\b(?:defeito|quebrou|nao\s+(?:liga|funciona|sela|corta|esquenta)|manual|assistencia\s+tecnica|suporte\s+tecnico|peca\s+de\s+reposicao|pecas\s+de\s+reposicao|resistencia|teflon|correia)\b/.test(
      text,
    );

  // 2. Cliente recorrente que já possui/conhece a máquina e dispensa triagem técnica (Paulo/DB, Ricardo)
  if (!isSupportOrPartsContext) {
    const ownsMultipleOrPrior =
      /\b(?:ja\s+)?(?:tenho|temos|uso|usamos|possuo|possuimos|comprei|compramos)\s+(?:varias?|diversas?|uma|duas|tres|\d+)\s+(?:maquinas?|seladoras?|envasadoras?|dosadoras?|rotuladoras?|empacotadoras?|equipamentos?)\b/.test(
        text,
      );
    const recurrentBypassCue =
      /\b(?:ja\s+conheco|conheco\s+o\s+produto|de\s+reserva|mais\s+uma|desculpe|nao\s+precisa\s+de|so\s+quero|so\s+preciso)\b/.test(
        text,
      );
    const knowsProductOrIsClient =
      /\b(?:ja\s+conheco\s+(?:o\s+produto|a\s+maquina|o\s+equipamento|os\s+equipamentos)|ja\s+sou\s+cliente|ja\s+somos\s+clientes?)\b/.test(
        text,
      );
    const commercialBypassCue =
      /\b(?:tenho\s+\d+|varias?\s+(?:seladoras?|maquinas?|envasadoras?)|so\s+(?:quero|preciso)|desculpe|preco|valor|proposta|pix|orcamento|cotacao|comprar\s+mais\s+uma)\b/.test(
        text,
      );
    if (
      (ownsMultipleOrPrior && recurrentBypassCue) ||
      (knowsProductOrIsClient && commercialBypassCue)
    ) {
      return true;
    }
  }

  // 3. Pronto para pagar / pedido explícito de chave Pix (Ricardo Wennek)
  if (
    /\b(?:ja\s+me\s+)?(?:manda|envia|passa)\s+(?:(?:o|a)\s+)?(?:chave\s+)?pix\b/.test(text) ||
    /\bchave\s+pix\b.*\b(?:ja\s+faco|ja\s+pago|vou\s+pagar|fechar|comprar)\b/.test(text)
  ) {
    return true;
  }

  // 4. Pedido explícito de contato por ligação / celular (Luiz Ernani)
  if (
    /\b(?:poderia|pode|consegue|prefiro\s+que)\s+me\s+(?:chamar|ligar)\s+(?:via\s+|no\s+|por\s+|pelo\s+)?(?:celular|telefone|ligacao|whats(?:app)?)\b/.test(
      text,
    ) ||
    /\b(?:me\s+liga|liga\s+(?:pra|para)\s+mim|quero\s+(?:falar|conversar)\s+(?:por|ao)\s+telefone|prefiro\s+(?:falar|conversar)\s+por\s+(?:telefone|ligacao))\b/.test(
      text,
    )
  ) {
    return true;
  }

  return false;
}

/** Verifica se o próprio Fagner já perguntou um determinado campo obrigatório neste ciclo. */
export function botAlreadyAskedMissingField(
  botMessages: readonly string[],
  field: RequiredField,
): boolean {
  const pattern = (() => {
    switch (field) {
      case "production":
        return /\b(?:producao|produtividade|volume\s+de\s+producao|volume\s+aproximado|quantos?\s+(?:pacotes?|sacos?|frascos?|unidades?|potes?|kg|quilos?|packs?|kits?|caixas?)\s+(?:por|\/))\b/;
      case "document":
        return /\b(?:cnpj|cpf|nome\s+da\s+sua\s+empresa|para\s+qual\s+empresa)\b/;
      case "application":
        return /\b(?:o\s+que\s+(?:exatamente\s+)?(?:voce\s+)?(?:vai|pretende|precisa)\s+(?:embalar|envasar|selar|produzir|processar|rotular|datar)|qual\s+(?:sera\s+a\s+|e\s+a\s+)?aplicacao|qual\s+produto\s+voce\s+pretende)\b/;
      case "name":
        return /\b(?:qual\s+(?:e\s+)?(?:o\s+)?seu\s+nome|como\s+(?:voce\s+)?se\s+chama)\b/;
      case "request":
        return /\b(?:qual\s+(?:maquina|equipamento|peca|solucao)|como\s+posso\s+te\s+ajudar)\b/;
      default:
        return null;
    }
  })();
  if (!pattern) return false;
  return botMessages.some((msg) => {
    const text = normalizeTriageText(String(msg || ""));
    return Boolean(text && pattern.test(text));
  });
}

/** Verifica se o próprio Fagner já pediu literalmente o número de CNPJ ou CPF (não apenas nome da empresa). */
export function botAlreadyAskedExplicitDocumentNumber(botMessages: readonly string[]): boolean {
  return botMessages.some((msg) => {
    const text = normalizeTriageText(String(msg || ""));
    return Boolean(text && /\b(?:cnpj|cpf)\b/.test(text));
  });
}

/**
 * Rejeita meta-rótulos de recusa/engano/opt-out que o LLM ocasionalmente grava em `MÁQUINA / PEÇA / INTERESSE`
 * (ex.: "Recusa de oferta Black Friday", "Solicitação de remoção de número do cadastro (opt-out)",
 * "Retorno de campanha de reengajamento (seladora atual é suficiente)") para que nunca sejam
 * confundidos com um lead comercial ativo em `hasProduct` / `hasActiveCommercialLead`.
 */
export function isNonDemandInterestPlaceholder(raw?: string | null): boolean {
  const text = normalizeTriageText(String(raw || ""));
  if (!text) return true;
  return (
    /^(?:aguardando\b|nao informado\b|n\/a$|nenhum[a]?$|-+$|nenhum\s+equipamento\b)/.test(text) ||
    /\b(?:recusa\s+de\s+oferta|recusou\s+(?:a\s+)?(?:oferta|contato(?:\s+comercial)?)|sem\s+interesse|nao\s+(?:tem|temos|tenho)\s+(?:mais\s+)?interesse|desistenci[ao]|contato\s+(?:equivocado|incorreto)|numero\s+errado|engano\b|cobranca\s+(?:indevida|de\s+terceiros)|\(cobranca\)|spam\b|encerramento\s+de\s+operacao|encerrou\s+(?:a\s+)?operacao|ja\s+comprou(?:\s+fora|\s+com\s+outro)?|ja\s+(?:finalizou|realizou)\s+a\s+compra|ja\s+(?:possui|consertou)\s+o\s+equipamento|ja\s+foi\s+atendid[oa]|opt[\s-]*out\b|(?:solicitacao\s+de\s+)?remocao\s+(?:de\s+numero|da\s+lista|do\s+cadastro|de\s+contato)|reclamacao\s+e\s+solicitacao\s+de\s+remocao|funcionario\s+do\s+decisor|retorno\s+de\s+campanha(?:\s+de\s+reengajamento)?|seladora\s+atual\s+e\s+suficiente|projeto\s+(?:futuro|parado|cancelado)|virada\s+do\s+ano|planos\s+de\s+compra\s+para\s+o\s+proximo\s+ano)\b/.test(
      text,
    )
  );
}

/**
 * Detecta meta-rótulos operacionais de conversa ("Vídeo de máquina e análise de desconto",
 * "Reenvio de vídeo", "Análise de desconto") que não identificam o equipamento real e NÃO
 * devem sobrescrever `MÁQUINA / PEÇA / INTERESSE` nem poluir `MÁQUINA DE INTERESSE` (caso PORTARIA).
 */
export function isMetaOperationalInterestPlaceholder(raw?: string | null): boolean {
  const text = normalizeTriageText(String(raw || ""));
  if (!text) return false;
  const hasConcreteEquipment =
    /\b(?:seladora|envasadora|dosadora|empacotadora|rotuladora|datador|tunel|esteira|rosqueadeira|arqueadora|fechadora|termoformadora|encapsuladora|prensa|misturador|peneira|forno|extrusora|laminadora|cobrideira|drageadora|frd|frp|dz\d|hzk|tdm|dgf|fx\d|hp\d|sbv|bsf|vsf|as\d)\b/.test(
      text,
    );
  if (hasConcreteEquipment) return false;
  return (
    /^(?:reenvio|envio|pedido|solicitacao)\s+de\s+videos?\b/.test(text) ||
    /\b(?:video\s+de\s+maquina|reenvio\s+de\s+video|arquivo\s+nao\s+abre|video\s+nao\s+abre|analise\s+de\s+desconto)\b/.test(
      text,
    )
  );
}

/**
 * Detecta quando o cliente está apenas pedindo reenvio de vídeo/mídia que não abriu no celular,
 * sem indicar troca de equipamento nem de setor comercial.
 */
export function isVideoResendOrMediaNotOpeningRequest(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text || text.length > 260) return false;
  return (
    /\b(?:video|arquivo|foto|pdf|audio)\b/.test(text) &&
    /\b(?:enviar\s+de\s+novo|mandar\s+de\s+novo|reenviar|reenvia|nao\s+(?:esta\s+)?abrindo|nao\s+abre|nao\s+consegui\s+abrir|nao\s+carregou)\b/.test(
      text,
    )
  );
}

/**
 * Detecta mensagens de número errado / cobrança de terceiros (ex.: assessorias de cobrança
 * procurando outro titular de contrato/financiamento/veículo) para encerramento limpo sem
 * poluir a fila de aprovação SDR.
 */
export function isThirdPartyWrongNumberOrDebtCollection(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text) return false;
  const hasDebtCollectorCue =
    /\b(?:paschoalotto|stellantis|assessoria\s+de\s+cobranca|central\s+de\s+negociacao|financiamento\s+de\s+veiculo|contrato\s+(?:em\s+atraso|vencido|bancario)|acordo\s+de\s+divida|quitacao\s+de\s+parcelas?|regularizacao\s+do\s+seu\s+contrato|banco\s+(?:pan|bv|santander|bradesco|itau|safra|daycoval))\b/.test(
      text,
    );
  const hasWrongRecipientCue =
    /\b(?:caso\s+nao\s+conheca|se\s+nao\s+for\s+voce|falo\s+com\s+[a-z]{3,}(?:\s+[a-z]{2,}){1,4}\s*\?|voce\s+conhece\s+[a-z]{3,}|desconsidere\s+esta\s+mensagem|contato\s+equivocado|numero\s+errado)\b/.test(
      text,
    );
  const hasTecfagDemand = ACTIVE_DEMAND_CUE_PATTERN.test(stripCourtesyAssistancePhrases(text));
  if (hasTecfagDemand) return false;
  return hasDebtCollectorCue || (hasWrongRecipientCue && /\b(?:cobranca|divida|parcela|contrato|financeiro|acordo|boleto)\b/.test(text));
}

/**
 * Detecta pedido comercial de revenda ou licitação citando explicitamente o contexto de revenda/edital,
 * onde perguntar "o que você vai embalar e qual a sua produção diária?" cria atrito indevido.
 */
export function isResaleOrTenderCommercialRequest(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text) return false;
  return /\b(?:para\s+revenda|pra\s+revenda|desconto\s+para\s+revenda|preco\s+de\s+revenda|somos\s+revend\w*|revendedor\w*|licitacao|licitacoes|edital|pregao\s+(?:eletronico|presencial)?)\b/.test(
    text,
  );
}

const ACTIVE_DEMAND_CUE_PATTERN =
  /\b(?:maquina|maquinas|seladora|seladoras|envasadora|envasadoras|dosadora|dosadoras|empacotadora|empacotadoras|rotuladora|rotuladoras|datador|peca|pecas|teflon|resistencia|correia|borracha|pistao|vedacao|boleto|nota fiscal|nf|rastreio|entrega|nao recebi|ainda nao recebi|nao chegou|defeito|manutencao|assistencia|orcamento|cotacao|preco|valor|quero comprar|preciso de|manda (?:a )?foto|envia (?:a )?foto|mande foto|consegue verificar|voces vendem|vcs vendem|segmento de|linha de)\b/;

/**
 * Detecta se o cliente fez uma pergunta informativa/institucional junto com a recusa
 * (ex.: "Agora não mais. Já fiz a compra com outra empresa. Vcs são de onde"), permitindo
 * responder a dúvida rapidamente e ainda encerrar limpo sem aprovação/transferência.
 */
export function hasClientFactualQuestionInDecline(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text) return false;
  return (
    raw.includes("?") ||
    /\b(?:vcs sao de onde|voces sao de onde|de onde voces sao|onde voces ficam|onde fica|qual cidade|qual endereco|qual telefone|qual o site|qual site|tem garantia|qual a garantia|tem assistencia)\b/.test(
      text,
    )
  );
}

/**
 * Detecta relato ativo de defeito, falha ou necessidade de Assistência Técnica / suporte em equipamento
 * (ex.: "a seladora parou de fazer vaco com pouco tempo de uso e não consegui arrumar"),
 * excluindo casos em que o cliente informa que JÁ resolveu/consertou o problema ("consegui consertar os meus").
 */
export function hasActiveTechnicalSupportComplaint(raw: string): boolean {
  const text = stripCourtesyAssistancePhrases(normalizeTriageText(raw));
  if (!text) return false;
  const alreadyResolvedOwnEquipment =
    /(?<!\bnao\s)\b(?:ja\s+)?(?:consegui|conseguimos)\s+(?:arrumar|consertar|resolver)\b/.test(
      text,
    ) || /\b(?:ja\s+resolvi(?:do)?|ja\s+foi\s+resolvido|ja\s+consert(?:ei|amos))\b/.test(text);
  if (alreadyResolvedOwnEquipment) return false;
  return /\b(?:parou\s+de\s+(?:fazer|funcionar|selar|ligar|esquentar|envasar|dosar|puxar|trabalhar|rodar)|nao\s+(?:esta\s+)?(?:fazendo|faz)\s+vacu?o|nao\s+consegui\s+(?:arrumar|consertar|resolver|fazer\s+funcionar)|nao\s+funciona|nao\s+liga|com\s+defeito|apresentou\s+(?:um\s+)?(?:defeito|problema)|quebrou|estragou|queimou|vazando|precis(?:o|amos)\s+de\s+(?:assistencia|suporte|manutencao|conserto)|assistencia\s+tecnica|suporte\s+tecnico|chamado\s+de\s+suporte)\b/.test(
    text,
  );
}

const ACTIVE_BUYING_ASK_PATTERN =
  /\b(?:quero\s+comprar|preciso\s+de\s+uma?|me\s+passa\s+o?\s*(?:valor|preco|orcamento)|quanto\s+custa|faz\s+um?\s*orcamento|quero\s+cotacao|voces\s+vendem|vcs\s+vendem|para\s+ter\s+um?\s*orcamento|preciso\s+(?:so|somente|apenas)\s+(?:do|de\s+um)\s+(?:orcamento|valor|preco))\b/;

/**
 * Detecta adiamento sazonal/futuro distante ou projeto parado/cancelado sem pedido de orçamento/preço agora
 * (ex.: "Voltamos a falar em final de janeiro", "Entro em contato no início do ano",
 * "Negociação está em standby, retomar na segunda quinzena de janeiro", "Projeto parado / ficou pro futuro"),
 * evitando fila SDR indevida e loops de follow-up para quem só vai retomar meses depois.
 * Preserva reagendamentos curtos da semana (ex.: "até sexta-feira ligo") e pedidos de orçamento para planejamento.
 */
export function isFutureSeasonalDeferredContact(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text || text.length > 480) return false;
  if (hasActiveTechnicalSupportComplaint(raw)) return false;
  const asksForCurrentQuote =
    /\b(?:orcamento|cotacao|preco|valor|quanto\s+custa|me\s+passa|manda\s+os?\s+(?:valores?|precos?|videos?|fotos?)|quero\s+(?:ver|saber|comprar)|para\s+(?:me\s+)?planejar)\b/.test(
      text,
    );
  if (asksForCurrentQuote) return false;
  return (
    /\b(?:(?:no\s+)?inicio\s+do\s+ano\s+(?:faremos|faco|fazemos|entraremos|entro|entrarei)\s+(?:em\s+|o\s+)?contato|(?:em\s+(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|(?:no\s+)?ano\s+que\s+vem|(?:no\s+)?proximo\s+ano|mais\s+pra\s+frente)\s+(?:faremos|faco|fazemos|entraremos|entro|entrarei|retomamos|retomo|voltamos)\s+(?:em\s+|o\s+|a\s+)?(?:contato|falar|conversar)|(?:faremos|entraremos|entro|entrarei|entrara|retomo|retomaremos|retorno|volto|voltamos|voltaremos)\s+(?:em\s+|o\s+|a\s+)?(?:contato|falar|conversar)(?:\s+(?:contigo|com\s+voces?))?\s+(?:no\s+inicio\s+do\s+ano|no\s+ano\s+que\s+vem|no\s+proximo\s+ano|futuramente|mais\s+pra\s+frente|(?:em|na|no)\s+(?:final\s+de\s+|inicio\s+de\s+|comeco\s+de\s+|meados\s+de\s+|segunda\s+quinzena\s+de\s+|primeira\s+quinzena\s+de\s+)?(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)))\b/.test(
      text,
    ) ||
    /\b(?:retomar(?:mos)?\s+(?:as\s+conversas|o\s+contato|a\s+negociacao|o\s+projeto)\s+(?:em|na|no)\s+(?:segunda\s+quinzena|primeira\s+quinzena|inicio|final|comeco|janeiro|fevereiro|marco|abril|maio|junho|ano\s+que\s+vem|proximo\s+ano)|(?:negociacao|projeto)\s+(?:esta\s+|ficou\s+)?(?:em\s+stand\s*-?\s*by|parado|cancelado|suspenso|arquivado|engavetado|nao\s+foi\s+(?:para|pra)\s+frente)|(?:o\s+projeto|a\s+compra)[^.!?]{0,45}\bfoi\s+cancelad[oa]\b|(?:ficou|deixei|deixamos)\s+(?:p(?:ara|ra)?|p)\s+o\s+futuro|esperando\s+o\s+(?:proximo\s+ano|ano\s+que\s+vem|inicio\s+do\s+ano)|no\s+momento\s+nao\s+(?:dara|vamos\s+dar|vou\s+dar|daremos)\s+andamento|mais\s+pra\s+frente\s+(?:a\s+gente\s+se\s+fala|conversamos|retomamos|volto\s+a\s+falar)|compra\s+planejada\s+para\s+['"]?virada\s+do\s+ano|so\s+(?:na|para\s+a)\s+virada\s+do\s+ano)\b/.test(
      text,
    ) ||
    /\b(?:assim\s+que\s+(?:resolverem|decidirem|definirem|precisar(?:mos)?|tiver(?:mos)?\s+(?:novidades?|demanda))|surgindo\s+demanda|quando\s+(?:as\s+vendas\s+aumentarem|surgir\s+demanda|precisar|tiver\s+demanda))[^.!?]{0,50}\b(?:entro|entrarei|entraremos|entrara|retorno|volto|voltamos|chamo|falo)\b/.test(
      text,
    ) ||
    /\b(?:antes\s+disso\s+nao\s+consigo\s+dar\s+(?:segmento|seguimento|andamento)|quando\s+possivel\s+vamos\s+negociar[^.!?]{0,30}por\s+agora\s+nao|(?:so|apenas)\s+(?:estava\s+)?(?:fazendo\s+uma\s+)?pesquisa\s+para\s+(?:uma\s+)?possibilidade\s+futura)\b/.test(
      text,
    )
  );
}

/**
 * Detecta pedido explícito de opt-out / remoção da lista OU número incorreto / ex-funcionário
 * SEM indicação de novo número de telefone/vCard para contato comercial.
 * Nunca descarta indicações comerciais de terceiros/novo número (ex.: Peter/Sooro, IMECA).
 */
export function isClientOptOutOrWrongContactWithoutReferral(
  raw: string,
  options?: { botAskedDocumentVerificationRecently?: boolean },
): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  if (extractThirdPartyContactReferral(clean)) return false;

  // W12 / C-1 (caso Diego Giacomelli — "07.986.618/0001-11 Tinha 1 número errado mesmo"):
  // Se o cliente enviou um CNPJ ou CPF matematicamente válido no mesmo lote, está ativamente
  // concluindo o cadastro — JAMAIS descartar como número errado / opt-out.
  const docCandidates =
    clean.match(
      /(?:\b\d{2}\.?\d{3}\.?\d{3}[/.]?\d{4}-?\d{2}\b|\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b|(?<!\d)\d{11}(?!\d)|(?<!\d)\d{14}(?!\d))/g,
    ) || [];
  if (docCandidates.some((cand) => isValidTriageDocument(cand))) return false;

  // Se o contato forneceu um telefone (8-13 dígitos) para continuidade comercial, NÃO descartar!
  if (/(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?9?\d{4}[-\s]?\d{4}/.test(clean)) return false;
  const text = normalizeTriageText(clean);
  if (!text || text.length > 1800) return false;
  if (hasActiveTechnicalSupportComplaint(clean)) return false;
  if (ACTIVE_BUYING_ASK_PATTERN.test(text)) return false;

  const hasOptOutCue =
    /\b(?:tira|tire|retira|retire|remov[ae]|exclu[ai]|apag[au]e?)\s+(?:o\s+)?(?:meu\s+)?(?:nome|numero|contato|telefone|celular|cadastro)\b/.test(
      text,
    ) ||
    /\b(?:nao\s+me\s+(?:envi[ae]|mand[ae]|cham[ae]|escrev[ae]|procur[ae]|lig[au]e?)\s+mais(?:\s+mensag(?:em|ens))?|par[ae]\s+de\s+(?:me\s+)?(?:mandar|enviar)\s+mensag(?:em|ens)|nunca\s+mais\s+(?:eu\s+)?compro|nao\s+quero\s+mais\s+receber\s+(?:mensag(?:em|ens)|contato|comunicac(?:ao|oes))|remocao\s+d[eo]\s+(?:meu\s+)?(?:numero|contato)|sair\s+da\s+lista)\b/.test(
      text,
    );

  const hasLeftCompanyOrWrongPersonCue =
    /\b(?:sai\s+da\s+empresa|nao\s+faco\s+(?:mais\s+)?parte\s+da\s+empresa|nao\s+trabalho\s+mais\s+(?:la|na\s+empresa|nessa\s+empresa)|me\s+desliguei\s+da\s+empresa|esse\s+chip\s+(?:ta|esta)\s+em\s+nome\s+de|sou\s+(?:so\s+|apenas\s+)?(?:um\s+)?(?:peao|funcionario\s+dele)|contato\s+incorreto)\b/.test(
      text,
    );

  const isDocumentDigitTypoCorrection =
    options?.botAskedDocumentVerificationRecently === true ||
    /\b(?:\d+|um|uma|algum|alguns|dois|tres)\s+numer[oa]s?\s+(?:errad[oa]s?|trocad[oa]s?|a\s+mais|a\s+menos|faltando)\b/.test(
      text,
    ) ||
    /\b(?:cnpj|cpf|documento|digito|digitos|digitacao|digitei|escrevi|corrigi|corrigido|corrigindo)\b/.test(
      text,
    );

  const hasWrongPhoneNumberCue =
    !isDocumentDigitTypoCorrection && /\b(?:numero\s+errado|numero\s+trocado)\b/.test(text);

  return hasOptOutCue || hasLeftCompanyOrWrongPersonCue || hasWrongPhoneNumberCue;
}

/**
 * Detecta desistência/recusa educada explícita do cliente (ex.: "Não, agradeço", "Não temos interesse",
 * "sem demanda", "deixa quieto", "já comprei / já finalizei a compra", "já fui atendida",
 * "consegui consertar os meus", "no momento não precisamos", ou resumo de áudio equivalente)
 * sem nova demanda comercial/suporte na mesma mensagem.
 */
export function isClientDecliningTriage(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text || text.length > 520) return false;

  // Se o cliente relatou defeito/falha técnica ativa (ex.: "seladora parou de fazer vácuo e não consegui arrumar"
  // + "mas no momento não tenho interesse em outra"), NUNCA encerrar como "Sem interesse" — é caso de 3_AT!
  if (hasActiveTechnicalSupportComplaint(raw)) return false;

  // Retorno futuro distante / projeto parado ou cancelado sem pedido de orçamento/preço agora
  if (isFutureSeasonalDeferredContact(raw)) return true;

  // Recusa específica de compartilhar CPF/CNPJ/dados ("não tenho interesse em compartilhar o cpf")
  // ou planejamento de compra futura mantendo interesse no orçamento NÃO é desistência da triagem.
  const isRefusingDataSharingNotBuying =
    /\bnao\s+(?:tenho|temos)\s+interesse\s+em\s+(?:compartilhar|passar|informar|fornecer|dar|enviar)\s+(?:(?:o|os|a|as|meu|minha|nosso|nossa)\s+)?(?:cpf|cnpj|documento|dados)\b/.test(
      text,
    ) ||
    (/\bnao\s+(?:tenho|temos)\s+interesse\b/.test(text) &&
      /\b(?:somente\s+(?:no\s+)?(?:ano|mes)\s+que\s+vem|comeco\s+do\s+mes\s+que\s+vem|para\s+(?:me\s+)?planejar|para\s+ter\s+um?\s*orcamento|preciso\s+(?:so|somente|apenas)\s+(?:do|de\s+um)\s+orcamento)\b/.test(
        text,
      ));

  // Desistência/recusa inequívoca (inclusive plural, áudio e quando acompanhada de frustração mencionando "máquina"/"vendedor")
  const hasExplicitWalkAway =
    !isRefusingDataSharingNotBuying &&
    (/\b(?:vamos\s+deixar\s+quieto|deix[ae]r?\s+quieto|deix[ae]r?\s+pra\s+la|(?:pode|podemos)\s+encerrar|desisti|nao\s+quero\s+mais|nao\s+preciso\s+mais|nao\s+precisamos\s+mais|nao\s+(?:tenho|temos|tem|tendo|estou|estamos)\s+(?:mais\s+|com\s+)?interesse|sem\s+interesse|sem\s+demanda(?:\s+de\s+nada)?|nao\s+(?:tem|ha)\s+necessidade|nao\s+(?:sera|e)\s+necessario(?:\s+atendimento)?|pode\s+esquecer|esquece\s+isso|(?:ja\s+)?(?:estou|estamos)\s+bem\s+servid[oa]s?|(?:estou|estamos)\s+sendo\s+bem\s+atendid[oa]s?|ja\s+fui\s+atendid[oa](?:\s+anteriormente)?)\b/.test(
      text,
    ) ||
      /\b(?:(?:no|neste|nesse)\s+momento\s+nao\s+(?:precisamos|preciso|precisa|vamos\s+(?:querer|adquirir|comprar|fechar|dar\s+andamento)|quero(?:\s+testar)?|tenho|temos|estamos\s+com\s+interesse)|nao\s+(?:preciso|precisamos|precisa)\s+(?:dela|dele|de\s+(?:um|uma|outro|outra|novo|nova)\s+(?:equipamento|maquina|datador|seladora|envasadora|dosadora|tunel|rotuladora)|no\s+momento|por\s+enquanto|por\s+agora)|por\s+agora\s+nao|por\s+enquanto\s+ta\s+bem\s+completa)\b/.test(
        text,
      ) ||
      /\b(?:encerramos|fechamos|encerraram)\s+(?:a\s+|as\s+|nossa\s+|nossas\s+)?(?:operacao|operacoes|empresa|fabrica|loja|producao|atividades?)\b/.test(
        text,
      ) ||
      /\b(?:nao\s+estamos\s+mais\s+operando|nao\s+estou\s+mais\s+(?:utilizando|usando|produzindo)|mudei\s+de\s+ramo|parei\s+de\s+(?:produzir|trabalhar|vender|fabricar)|(?:maquinaria|maquina)\s+nao\s+(?:daria|me\s+atende|serviria|compensaria))\b/.test(
        text,
      ));
  const hasActiveBuyingAsk = ACTIVE_BUYING_ASK_PATTERN.test(text);
  if (hasExplicitWalkAway && !hasActiveBuyingAsk) {
    return true;
  }

  const hasNewDemand = ACTIVE_DEMAND_CUE_PATTERN.test(stripCourtesyAssistancePhrases(text));
  const hasFollowOnNeedWithMachine =
    /\b(?:peca|pecas|borracha|vedacao|pistao|resistencia|teflon|correia|defeito|quebrou|nao\s+funciona|nao\s+liga|nao\s+recebi|ainda\s+nao\s+recebi|rastreio|manda\s+(?:a\s+)?foto|envia\s+(?:a\s+)?foto|aproveitando|mas\s+(?:quero|preciso|gostaria)|agora\s+(?:quero|preciso)|outra\s+maquina|mais\s+uma|outros?\s+produtos?)\b/.test(
      text,
    );

  // Cliente informa que a máquina atual é suficiente / já possui os equipamentos / já consertou os próprios
  const hasAlreadySolvedOrSufficientEquipment =
    /\b(?:(?:ja\s+)?(?:possui|possuo|possuimos|tenho|temos)\s+(?:os?\s+\d*\s*)?(?:equipamento|equipamentos|equipamento|maquina|maquinas|tunel|seladora|envasadora|datador)|esta\s+(?:sendo\s+|nos\s+)?(?:suficiente|atendendo(?:\s+super\s+bem|\s+bem)?)|(?<!\bnao\s)(?:ja\s+)?(?:consegui|conseguimos)\s+(?:consertar|arrumar)\s+(?:os?\s+meus?|as?\s+minhas?|a\s+minha|o\s+meu|o\s+equipamento|a\s+maquina))\b/.test(
      text,
    );
  if (hasAlreadySolvedOrSufficientEquipment && !hasActiveBuyingAsk && !hasFollowOnNeedWithMachine) {
    return true;
  }

  // Cliente informa explicitamente que já comprou em outra empresa / marketplace concorrente
  const hasBoughtElsewhere =
    /\b(?:ja\s+)?(?:comprei|compramos|adquiri|adquirimos|fechei|fechamos|fiz(?:emos)?\s+a\s+compra)\s+(?:na\s+shopee|no\s+mercado\s*livre|na\s+amazon|na\s+magalu|com\s+outr[ao]\s*(?:empresa|fornecedor|loja|vendedor)?|em\s+outr[ao]\s*(?:empresa|lugar|loja|fornecedor)?|por\s+fora|no\s+concorrente|na\s+concorrencia)\b/.test(
      text,
    );
  if (hasBoughtElsewhere && !hasNewDemand) {
    return true;
  }

  // Cliente informa que já comprou/finalizou a compra da máquina/equipamento/produto procurado
  // (inclusive em transcrição de áudio) sem pedir peça, manutenção, foto ou outro equipamento.
  const hasAlreadyBoughtTargetMachine =
    /\b(?:(?:eu\s+|nos\s+)?ja\s+(?:comprei|compramos|adquiri|adquirimos|comprou)\s+(?:a\s+|o\s+)?(?:maquina|equipamento|seladora|envasadora|dosadora|empacotadora|rotuladora|datador|tunel|rosqueadeira|arqueadora|fechadora)(?:\s+que\s+(?:eu\s+)?(?:estava|estavamos|estava)\s+(?:procurando|buscando|precisando|cotando))?|ja\s+(?:finaliz(?:ei|amos)\s+a\s+compra|fiz(?:emos)?\s+(?:a\s+)?(?:compra|aquisicao)(?:\s+do\s+produto)?|realizou\s+a\s+compra)|ja\s+comprei\s*,?\s*deixa\s+para\s+a\s+proxima)\b/.test(
      text,
    );
  if (hasAlreadyBoughtTargetMachine && !hasActiveBuyingAsk && !hasFollowOnNeedWithMachine) {
    return true;
  }

  if (text.length > 200) return false;
  if (hasNewDemand) return false;

  return (
    /^(?:nao|n)\s*,?\s*(?:muito\s+)?(?:obrigad[oa]|agradeco|valeu|bgd|obg)(?:\s+(?:pela|pelo|por)\s+(?:toda\s+(?:a\s+)?)?(?:sua\s+)?(?:assistencia|ajuda|atencao|suporte|orientacao|retorno))?[!.]*$/.test(
      text,
    ) ||
    /^(?:obrigad[oa]|agradeco)(?:\s+(?:pela|pelo|por)\s+(?:toda\s+(?:a\s+)?)?(?:sua\s+)?(?:assistencia|ajuda|atencao|suporte|orientacao|retorno))?\s*,?\s*(?:mas\s+)?nao(?:\s+(?:preciso|quero|tenho interesse))?[!.]*$/.test(
      text,
    ) ||
    /\b(?:mas|mais)\s+no\s+momento\s+(?:agradeco|obrigad[oa]|nao(?:\s+preciso|\s+quero|\s+tenho)?)\b/.test(
      text,
    ) ||
    /^(?:(?:oi|ola|bom dia|boa tarde|boa noite)[\s,!]*)?(?:no\s+momento\s+nao|agora\s+nao(?:\s+mais)?|por\s+enquanto\s+nao|no\s+momento\s+nao\s+(?:preciso|precisamos|quero|tenho|temos|possuo\s+nenhuma\s+solicitacao(?:\s+em\s+andamento)?)|agora\s+nao\s+(?:preciso|precisamos|quero))(?:\s*,?\s*(?:muito\s+)?(?:obrigad[oa]|obeigad[oa]|onrigad[oa]|agradeco|valeu|obg))?[!.]*$/.test(
      text,
    ) ||
    /\b(?:ja\s+resolvi(?:do)?|ja\s+resolvemos(?:\s+ja)?|ja\s+foi\s+resolvido|ja\s+comprei\s+em\s+outro|ja\s+fui\s+atendid[oa]|ja\s+estou\s+sendo\s+atendid[oa]|ja\s+estamos\s+sendo\s+atendid[oa]s|nao\s+precisa\s+mais|por\s+enquanto\s+nao(?:[\s,]*(?:obrigad[oa]|obeigad[oa]|agradeco))?|no\s+momento\s+nao\b)\b/.test(
      text,
    ) ||
    /^(?:(?:muito\s+)?(?:obrigad[oa]|agradeco|valeu|oi|ola|bom dia|boa tarde|boa noite)[\s,!]*)?(?:mas\s+)?(?:eu\s+)?ja\s+(?:comprei|compramos|adquiri|adquirimos)\b/.test(
      text,
    )
  );
}

/**
 * Decide se uma despedida cordial gerada pelo próprio Fagner (`cordialClosingFromBot`)
 * pode encerrar o ciclo limpo mesmo quando `collectedData` já tem produto/empresa pré-preenchidos
 * (ex.: lead de campanha outbound / cliente recorrente que recusou com frase suave ou cortesia final),
 * em vez de forçar escalonamento indevido para `5A_CLIENTE` / `Análise e revisão humana`.
 * Mantém a trava de resgate ativa para leads que ainda trouxeram pedido comercial, dúvida, CNPJ ou defeito técnico.
 */
export function shouldAllowCordialClosingOverActiveLead(params: {
  clientText?: string | null;
  mediaDescription?: string | null;
  botMessages: readonly string[];
  hasMediaInBatch?: boolean;
  escalateToHumanReview?: boolean;
}): boolean {
  if (params.escalateToHumanReview === true) return false;
  const clientText = String(params.clientText || "").trim();
  const mediaText = String(params.mediaDescription || "").trim();
  const combinedClient = [clientText, mediaText].filter(Boolean).join("\n");

  if (hasActiveTechnicalSupportComplaint(combinedClient)) return false;
  if (extractThirdPartyContactReferral(combinedClient)) return false;

  const normClient = normalizeTriageText(combinedClient);
  if (ACTIVE_BUYING_ASK_PATTERN.test(normClient)) return false;
  // Se o cliente enviou CNPJ/CPF (11 ou 14 dígitos) ou pergunta ativa no turno, é coleta/demanda viva
  if (/\d{11,14}/.test(combinedClient.replace(/[.\-/]/g, ""))) return false;
  if (clientText.includes("?")) return false;

  // 1) Resposta puramente de cortesia / despedida curta do cliente (ex.: "Igual para você", "Agradeço", "Obrigado!")
  if (
    !params.hasMediaInBatch &&
    clientText &&
    (isPurePoliteClosingReply(clientText) || isPostCloseCourtesyOnlyMessage(clientText))
  ) {
    return true;
  }

  // 2) O próprio bot redigiu despedida inequívoca de adiamento/sem necessidade/remoção (sem promessa de handoff)
  const joinedBot = normalizeTriageText((params.botMessages || []).join(" "));
  if (!joinedBot) return false;
  const botClaimsHandoff =
    /\b(?:ja\s+(?:estou\s+|vou\s+)?(?:direcionando|encaminhando|transferindo)|nossa\s+equipe\s+(?:dara\s+continuidade|entrara\s+em\s+contato)|nosso\s+especialista\s+(?:dara\s+continuidade|entrara\s+em\s+contato))\b/.test(
      joinedBot,
    );
  if (botClaimsHandoff) return false;

  const botExplicitlyClosesNoDemand =
    /\b(?:quando\s+(?:precisar(?:em)?|decidir(?:em)?\s+retomar|a\s+demanda\s+aumentar|o\s+projeto\s+for\s+retomado|surgir\s+uma\s+nova\s+necessidade|tiverem\s+novidades|chegar\s+o\s+momento|estiver\s+pronto\s+para\s+reavaliar)|(?:se|caso)\s+precisar(?:em)?\s+de\s+(?:algo|qualquer\s+(?:outro|outra|solucao|equipamento))\s+no\s+futuro|qualquer\s+(?:outra\s+)?necessidade\s+futura|retomarmos\s+o\s+contato\s+(?:em|na|no)|nao\s+ha\s+outra\s+necessidade\s+no\s+momento|ja\s+conseguiu\s+resolver|remocao\s+do\s+seu\s+numero|nao\s+te\s+incomode\s+mais)\b/.test(
      joinedBot,
    );

  if (!botExplicitlyClosesNoDemand) return false;
  // Ainda bloqueia se o turno do cliente tiver pedido comercial concreto (ex.: "preciso de outros produtos de vcs")
  if (/\b(?:preciso\s+de\s+outros?\s+produtos?|quero\s+(?:ver|cotar|comprar|saber)|gostaria\s+de\s+(?:um\s+)?orcamento)\b/.test(normClient)) {
    return false;
  }
  return true;
}

/**
 * Detecta respostas de cortesia pura / despedida curta sem nova demanda comercial
 * (ex.: "Obrigada! Igualmente 🥰", "Para vc também!", "Igual para você", "Deus abençoe", "Certo obrigado", "Beleza")
 * para impedir que reaberturas cordiais virem falsos cards em `awaiting_approval` (casos 2D, Nezio, Ana, Ronaldo Junior).
 */
export function isPurePoliteClosingReply(raw: string): boolean {
  const withoutEmoji = String(raw || "").replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, " ");
  const text = normalizeTriageText(withoutEmoji);
  if (!text || text.length > 90) return false;
  if (raw.includes("?") || ACTIVE_DEMAND_CUE_PATTERN.test(stripCourtesyAssistancePhrases(text))) return false;
  return /^(?:(?:muito\s+)?(?:obrigad[oa](?:\s+eu)?|obeigad[oa]|onrigad[oa]|agradeco|grato|grata|valeu(?:\s+demais)?|obg|bgd|igualmente|igual\s+p(?:ara|ra)\s+v(?:oce|c)|p(?:ara|ra)\s+v(?:oce|c)\s+(?:tambem|tbm)|v(?:oce|c)\s+(?:tambem|tbm)|deus\s+(?:te\s+|lhe\s+)?abencoe|fique\s+com\s+deus|fica\s+com\s+deus|tenha\s+um[a]?\s+(?:otim[oa]|bom|boa)\s+(?:dia|tarde|noite|semana|trabalho|final\s+de\s+ano|final\s+de\s+semana)|bom\s+(?:dia|trabalho|final\s+de\s+ano|final\s+de\s+semana)|boa\s+(?:tarde|noite|semana)|boas\s+festas|otim[oa]\s+(?:dia|tarde|noite|semana|final\s+de\s+ano|final\s+de\s+semana)|tudo\s+(?:de\s+bom|certo|bem)|certo|beleza|blz|combinado|ok|perfeito|disponha|imagina|amem|abraco|abracos|tmj)(?:[\s,!.;-]*)){1,5}$/.test(
    text,
  );
}

/**
 * Detecta quando a própria resposta redigida pelo bot já encerrou informativamente direcionando
 * para o e-mail de fornecedores (`adm@tecfag.com.br` -> `5C_COMPRAS`) ou para o portal Sólides
 * (`grupotecfag.vagas.solides.com.br` -> `5B_CURRICULO`) sem pergunta pendente (caso Anna Cler),
 * impedindo que o fluxo permaneça preso em `collecting` com outro setor (ex.: `Financeiro`).
 */
export function detectInformativeSubflowFromBotMessages(
  botMessages: readonly string[],
): "5C_COMPRAS" | "5B_CURRICULO" | null {
  if (!Array.isArray(botMessages) || botMessages.length === 0) return null;
  if (hasPendingTriageQuestion(botMessages)) return null;
  const joined = botMessages.join(" ").toLowerCase();
  const suppliersEmail = INDUSTRIAL_SUPPLIERS_EMAIL.toLowerCase();
  const curriculumHost = INDUSTRIAL_CURRICULUM_SOLIDES_URL.replace(/^https?:\/\//i, "").toLowerCase();
  if (joined.includes(suppliersEmail)) return "5C_COMPRAS";
  if (joined.includes(curriculumHost)) return "5B_CURRICULO";
  return null;
}

const TECFAG_URL_ACCENT_MAP: Record<string, string> = {
  semiautomatica: "semiautomática",
  semiautomaticas: "semiautomáticas",
  automatica: "automática",
  automaticas: "automáticas",
  vacuo: "vácuo",
  induccion: "indução",
  inducao: "indução",
  continua: "contínua",
  continuas: "contínuas",
  pneumatica: "pneumática",
  pneumaticas: "pneumáticas",
  eletrica: "elétrica",
  eletricas: "elétricas",
  liquidos: "líquidos",
  graos: "grãos",
  pos: "pós",
  pecas: "peças",
  maquinas: "máquinas",
  tunel: "túnel",
  tuneis: "túneis",
  capsulas: "cápsulas",
  saches: "sachês",
  termosseladoras: "termosseladoras",
};

/**
 * Extrai a categoria/equipamento legível de uma URL oficial da loja Tecfag enviada pelo cliente
 * (ex.: "https://www.tecfag.com.br/arqueadoras/arqueadoras-semiautomaticas" -> "Arqueadoras semiautomáticas"),
 * garantindo preenchimento imediato de `MÁQUINA / PEÇA / INTERESSE` (caso Fernando).
 */
export function extractTecfagStoreCategoryFromUrl(raw: string): string | null {
  const matches = String(raw || "").match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const candidate of matches) {
    const cleaned = candidate.replace(/[).,;]+$/, "");
    try {
      const parsed = new URL(cleaned);
      if (!/(?:^|\.)(?:tecfag\.com\.br|lojatecfag\.com\.br)$/i.test(parsed.hostname)) continue;
      const segments = parsed.pathname
        .split("/")
        .map((s) => decodeURIComponent(s).trim())
        .filter((s) => s && !/^(?:p|produto|produtos|categoria|categorias|busca|search|loja|home|index)$/i.test(s));
      if (segments.length === 0) continue;
      // Prefere o último segmento mais específico (ex.: "arqueadoras-semiautomaticas")
      const slug = segments[segments.length - 1];
      const words = slug
        .replace(/[_-]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter((w) => w.length > 0);
      if (words.length === 0) continue;
      const formatted = words
        .map((w, idx) => {
          const lower = w.toLowerCase();
          const mapped = TECFAG_URL_ACCENT_MAP[lower] || lower;
          if (idx === 0) return mapped.charAt(0).toLocaleUpperCase("pt-BR") + mapped.slice(1);
          return mapped;
        })
        .join(" ");
      if (formatted.length >= 4) return formatted;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Detecta quando o próprio bot acabou de instruir o cliente a anexar/enviar um arquivo no chat
 * (ex.: "Agora é só anexar o arquivo do pedido de compra aqui no chat") SEM que a mídia ainda
 * tenha sido recebida neste turno — impedindo escalação prematura antes da chegada/leitura do anexo (caso Maiara).
 */
export function isAwaitingPromisedClientAttachment(params: {
  botMessages: readonly string[];
  hasMediaInBatch: boolean;
}): boolean {
  if (params.hasMediaInBatch) return false;
  const joined = normalizeTriageText((params.botMessages || []).join(" "));
  if (!joined) return false;
  return /\b(?:agora\s+e\s+so\s+(?:anexar|enviar|mandar)|pode\s+(?:anexar|enviar|mandar)\s+(?:o\s+|a\s+|os\s+|as\s+)?(?:arquivo|pdf|documento|pedido(?:\s+de\s+compra)?|comprovante|foto|nota|nf)\s+(?:diretamente\s+)?aqui|anexe\s+(?:o\s+|a\s+)?(?:arquivo|pdf|documento|pedido(?:\s+de\s+compra)?|comprovante|foto)\s+(?:diretamente\s+)?aqui|assim\s+que\s+(?:voce\s+)?(?:enviar|anexar|mandar|recebermos)\s+(?:o\s+|a\s+)?(?:arquivo|pdf|documento|pedido|comprovante|foto))\b/.test(
    joined,
  );
}

/**
 * Detecta promessa vaga/indevida do bot de enviar ou "verificar" vídeos diretamente no chat
 * sem informar que vídeos são enviados pelo especialista comercial (caso Nelson Filho).
 */
export function promisesBotWillSendVideo(raw: string): boolean {
  const text = normalizeTriageText(raw);
  if (!text || !/\bvideos?\b/.test(text)) return false;
  // Se já explica de forma transparente que não envia vídeos ou que o especialista enviará, está correto!
  if (
    /\b(?:nao\s+(?:consigo|posso|tenho\s+como)\s+(?:enviar|mandar|reenviar)|especialista|equipe|consultor|vendedor)\b/.test(
      text,
    )
  ) {
    return false;
  }
  return /\b(?:posso\s+(?:verificar|ver|checar|conferir|mandar|enviar)\s+(?:os?\s+)?videos?|(?:vou|ja\s+vou|posso)\s+(?:te\s+)?(?:enviar|mandar|passar)\s+(?:os?\s+)?videos?|segue(?:m)?\s+(?:o\s+|os\s+)?videos?)\b/.test(
    text,
  );
}

/**
 * Detecta balão de texto puro que simula um anexo de documento/PDF
 * (ex.: "📄 Documento: AS323 - MANUAL.pdf" ou "[MEDIA:document]..."), nunca permitido
 * em mensagens outbound de texto pois o cliente recebe apenas texto sem arquivo anexado.
 */
export function isFakeDocumentAttachmentBubble(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  return (
    /^(?:(?:📄|📎|📁|🗂️?)\s*)?(?:documento|arquivo|anexo|pdf)\s*:\s*\S+/iu.test(clean) ||
    /^\[MEDIA:document\]/i.test(clean)
  );
}

/**
 * Detecta promessa falsa de que o assistente está anexando/enviando um arquivo PDF/manual
 * neste turno de texto (sem ferramenta real de anexo), evitando loops de "não veio o manual".
 */
export function claimsSendingDocumentFile(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return false;
  if (isFakeDocumentAttachmentBubble(clean)) return true;
  const text = normalizeTriageText(clean);
  if (/\b(?:nossa\s+equipe|o\s+especialista|o\s+suporte|setor\s+de)\s+(?:vai\s+|pode\s+|ira\s+)?(?:te\s+)?(?:enviar|mandar|disponibilizar)\b/.test(text)) {
    return false;
  }
  return (
    /\b(?:vou\s+(?:te\s+)?enviar|vou\s+envia\s*lo|estou\s+(?:te\s+)?enviando|enviei|segue\s+(?:em\s+anexo|o\s+manual|o\s+pdf|o\s+arquivo|o\s+documento))\b[^.!?]{0,80}\b(?:manual|pdf|arquivo|documento|catalogo)\b/.test(
      text,
    ) ||
    /\b(?:manual|catalogo|documento)\b[^.!?]{0,60}\b(?:em\s+pdf|em\s+anexo)\b/.test(text) &&
      /\b(?:vou\s+(?:te\s+)?enviar|estou\s+(?:te\s+)?enviando|enviei|enviando\s+novamente)\b/.test(text)
  );
}

const POST_CLOSE_COURTESY_MULTIWORD_PHRASES = [
  "tenha um bom dia",
  "tenha um otimo dia",
  "tenha uma boa tarde",
  "tenha uma otima tarde",
  "tenha uma boa noite",
  "tenha uma otima noite",
  "tenha uma boa semana",
  "tenha uma otima semana",
  "tenha um otimo final de semana",
  "tenha um bom final de semana",
  "tenha um otimo final de ano",
  "tenha um bom final de ano",
  "otimo final de semana",
  "bom final de semana",
  "otimo fim de semana",
  "bom fim de semana",
  "otimo final de ano",
  "bom final de ano",
  "feliz ano novo",
  "feliz natal",
  "boas festas",
  "por toda a assistencia",
  "por toda assistencia",
  "pela assistencia",
  "pela ajuda",
  "pelo suporte",
  "pelo atendimento",
  "pela orientacao",
  "pelo retorno",
  "pela atencao",
  "pelo contato",
  "pela gentileza",
  "deus te abencoe",
  "deus lhe abencoe",
  "deus abencoe",
  "fique com deus",
  "fica com deus",
  "vai com deus",
  "igual para voce",
  "igual pra voce",
  "igual para vc",
  "igual pra vc",
  "para voce tambem",
  "pra voce tambem",
  "para vc tambem",
  "pra vc tambem",
  "para voce tbm",
  "pra voce tbm",
  "para vc tbm",
  "pra vc tbm",
  "voce tambem",
  "vc tambem",
  "vc tbm",
  "tudo de bom",
  "tudo certo",
  "tudo bem",
  "tudo otimo",
  "ta bom",
  "ta otimo",
  "ta certo",
  "bom trabalho",
  "otimo trabalho",
  "otima semana",
  "boa semana",
  "valeu demais",
  "obrigada eu",
  "obrigado eu",
  "bom dia",
  "boa tarde",
  "boa noite",
  "ate mais",
  "de nada",
];

const POST_CLOSE_COURTESY_SINGLE_TOKENS = new Set([
  "a",
  "eh",
  "ta",
  "okay",
  "certo",
  "beleza",
  "blz",
  "joia",
  "show",
  "perfeito",
  "combinado",
  "entendido",
  "entendi",
  "tranquilo",
  "valeu",
  "vlw",
  "obg",
  "bgd",
  "muito",
  "obrigado",
  "obrigada",
  "obeigado",
  "obeigada",
  "onrigado",
  "onrigada",
  "agradeco",
  "grato",
  "grata",
  "igualmente",
  "otimo",
  "otima",
  "abraco",
  "abracos",
  "tchau",
  "disponha",
  "imagina",
  "amem",
  "tmj",
  "sucesso",
  "excelente",
  "maravilha",
  "fechado",
  "positivo",
  "top",
  "sim",
  "nao",
]);

/**
 * Detecta mensagens curtas puramente de cortesia/despedida após um encerramento automático
 * (ex.: "Ok", "Obrigada", "Obrigado 🙂", "Deus abençoe", "Igual para você", "Ah ta joia", "Tenha um bom dia"),
 * que NÃO devem reabrir o fluxo.
 * Implementação estritamente linear O(N) para eliminar qualquer risco de backtracking (ReDoS).
 */
export function isPostCloseCourtesyOnlyMessage(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return true;
  // Remove emojis, variation selectors e ZWJ ANTES de tokenizar para que "Obrigado 🙂" ou "certo obrigado🤝"
  // não falhem no check de tokens (caso Carlos Pimentel / victor).
  const withoutEmoji = clean.replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, " ");
  const text = normalizeTriageText(withoutEmoji);
  // Apenas emojis/pontuação sem letras ou dígitos (ex.: "👍", "🙏", "🤝👍")
  if (!/[a-z0-9]/.test(text)) return true;
  if (text.length > 90) return false;
  if (clean.includes("?") || ACTIVE_DEMAND_CUE_PATTERN.test(stripCourtesyAssistancePhrases(text))) {
    return false;
  }

  const words = text
    .replace(/[\s,!.;:\-()]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (words.length === 0) return true;

  let idx = 0;
  while (idx < words.length) {
    let matchedPhraseLen = 0;
    for (const phrase of POST_CLOSE_COURTESY_MULTIWORD_PHRASES) {
      const parts = phrase.split(" ");
      if (idx + parts.length <= words.length) {
        let matches = true;
        for (let k = 0; k < parts.length; k++) {
          if (words[idx + k] !== parts[k]) {
            matches = false;
            break;
          }
        }
        if (matches) {
          matchedPhraseLen = parts.length;
          break;
        }
      }
    }
    if (matchedPhraseLen > 0) {
      idx += matchedPhraseLen;
      continue;
    }
    const token = words[idx];
    if (POST_CLOSE_COURTESY_SINGLE_TOKENS.has(token) || /^(?:ah+|ok+)$/.test(token)) {
      idx += 1;
      continue;
    }
    return false;
  }
  return true;
}

/** Identifica números 0800 brasileiros (URAs corporativas que nunca devem ser respondidas). */
export function isTollFree0800Phone(phone?: string | null): boolean {
  const digits = String(phone || "").replace(/\D/g, "");
  return /^550?800\d{6,8}$/.test(digits) || /^0?800\d{6,8}$/.test(digits);
}

/**
 * Detecta mensagens vindas de URAs/bots automáticos externos, pesquisas NPS ou números 0800
 * (ex.: Grupo Caçola 558007222652, bot NPS DSM) para evitar loop bot-a-bot e card falso no FUNIL CWR.
 */
export function isAutomatedBotOrUraMessage(params: {
  phone?: string | null;
  text?: string | null;
}): boolean {
  if (isTollFree0800Phone(params.phone)) {
    return true;
  }
  const raw = String(params.text || "")
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/[*_~`]/g, "");
  const text = normalizeTriageText(raw);
  if (!text) return false;

  if (
    /\b(?:finalizar autoatendimento|nao entendi,\s*poderia repetir|(?:desculpe,\s*)?nao entendi sua resposta|como nao entendi sua resposta,\s*estarei te direcionando|seja bem vindo ao atendimento automatico|atendimento eletronico|digite um numero entre \d+ e \d+|digite uma nota (?:de|entre) \d+|obrigado\s+nome privado\s+por entrar em contato)\b/.test(
      text,
    )
  ) {
    return true;
  }

  // W11.5 (caso Alelo 551140037779): URAs corporativas que encerram por inatividade
  // ("Parece que você não pode falar agora, por isso vou encerrar o atendimento. Sempre que precisar, é só dizer 'oi'. A Alelo agradece...")
  // ou solicitam digitação de CNPJ alfanumérico/formatado em autoatendimento
  // ("Por favor, digite o CNPJ da sua empresa. Alguns CNPJs podem conter números e letras. Exemplo: 12ABC345000175").
  const hasCorporateUraIdleClose =
    /\b(?:parece que voce nao pode falar agora|nao recebi sua resposta|por falta de interacao|como nao recebemos sua resposta)\b/.test(
      text,
    ) &&
    /\b(?:encerrar (?:o|seu) atendimento|finalizar (?:o|seu) atendimento|atendimento encerrado)\b/.test(
      text,
    );
  const hasCorporateUraReopenHint =
    /\b(?:vou encerrar (?:o|seu) atendimento|estou encerrando (?:o|seu) atendimento|encerramos (?:o|seu) atendimento)\b/.test(
      text,
    ) &&
    /\b(?:sempre que precisar|e so dizer\s+oi|basta enviar\s+oi|mande um\s+oi|agradece o seu contato)\b/.test(
      text,
    );
  const hasCorporateUraCnpjPrompt =
    /\b(?:por favor,\s*)?digite o\s+(?:cnpj|cpf)\s+da sua empresa\b/.test(text) &&
    /\b(?:alguns cnpjs podem conter|numeros e letras|exemplo:\s*[a-z0-9]{8,}|sem pontos|apenas numeros|somente numeros)\b/.test(
      text,
    );
  if (hasCorporateUraIdleClose || hasCorporateUraReopenHint || hasCorporateUraCnpjPrompt) {
    return true;
  }

  // Pesquisa de satisfação / NPS automática (ex.: "Como você avalia o atendimento recebido? 1 = Péssimo a 5 = Excelente")
  const hasSurveyHeader =
    /\b(?:como voce avalia (?:o|nosso) atendimento|deixe sua avaliacao|avalie (?:o|nosso) atendimento|pesquisa de satisfacao)\b/.test(
      text,
    );
  const hasSurveyScale =
    /\b(?:pessimo|excelente|neutro|vou encerrar seu atendimento por aqui|1\s*(?:=|a|-)\s*5|0\s*(?:=|a|-)\s*10)\b/.test(
      text,
    );
  if (hasSurveyHeader && hasSurveyScale) {
    return true;
  }

  // Mensagens automáticas de ausência / saudação / loja / mudança de número do WhatsApp Business
  // (ex.: "<Empresa> agradece seu contato. Como podemos ajudar?",
  // "Agradecemos sua mensagem. Não estamos disponíveis no momento...",
  // "Seja bem-vindo(a) à X! Recebemos sua mensagem e, em breve, um de nossos atendentes...",
  // "A X agora terá atendimento pelo WhatsApp da marca irmã... chame no número...")
  const hasExplicitAwayHeader =
    /\b(?:mensagem automatica|resposta automatica|fora do horario de atendimento|horario de atendimento|nao estamos disponive(?:l|is)|no momento nao (?:estamos disponive(?:l|is)|podemos responder))\b/.test(
      text,
    ) &&
    /\b(?:agradec(?:e|emos)|obrigad[oa]\s+pel[oa]\s+(?:seu\s+)?contato|segunda\s+a\s+sexta|horario comercial|retornaremos|retorno sera realizado|entraremos em contato|assim que possivel|em breve|compreensao|deixe seu pedido|como podemos)\b/.test(
      text,
    );
  const hasGreetingAutoReply =
    /\b(?:agradec(?:e|emos)\s+(?:o\s+|a\s+)?(?:seu\s+contato|sua\s+mensagem)|obrigad[oa]\s+por\s+entrar\s+em\s+contato)\b/.test(
      text,
    ) &&
    /\b(?:como podemos\s+(?:lhe\s+|te\s+)?ajudar|assim que possivel\s+(?:respond|retorn)|em breve\s+(?:respond|retorn)|entraremos em contato\s+(?:assim que possivel|em breve)|nosso retorno sera realizado|em horario comercial|responderemos\s+(?:(?:a\s+)?sua\s+mensagem\s+)?(?:assim que possivel|em breve|o mais breve possivel)|responderei\s+(?:sua mensagem|assim que possivel|em breve|o mais breve possivel)|lista de espera|nao estamos disponive(?:l|is))\b/.test(
      text,
    );
  const hasWelcomeAutoReply =
    /\bseja(?:m)?\s+bem[\s-]*vind[oa]s?(?:\s*\([ao]\))?\b/.test(text) &&
    /\b(?:recebemos sua mensagem|um de nossos atendentes|como podemos\s+(?:lhe\s+|te\s+)?ajudar|faca seu pedido|cardapio|carrinho virtual|instadelivery|goomer|ifood|trabalhamos com|melhor atender voce|e um prazer ter voce por aqui|e um prazer atende)\b/.test(
      text,
    );
  const hasNumberChangeAutoReply =
    /\b(?:agora tera atendimento pelo whatsapp|novo numero de atendimento|este numero nao recebe mais mensagens)\b/.test(
      text,
    ) &&
    /\b(?:chame no numero|entre em contato pelo numero|para receber atendimento|atendimento pelo whatsapp)\b/.test(
      text,
    );
  const hasOutOfOfficeAwayReply =
    /\b(?:estarei|estou|ficarei)\s+(?:fora\s+de\s+area|fora\s+do\s+escritorio|ausente|em\s+ferias|de\s+ferias|sem\s+sinal)\b/.test(
      text,
    ) &&
    /\b(?:pode falar direto|fale com|chame no|pelo whatsapp|assim que (?:voltar|retornar|possivel)|retorno\s+(?:em|na|no|dia)|de\s+(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)\s+a\s+(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)|\d{1,2}\s*(?:a|\/)\s*\d{1,2})\b/.test(
      text,
    );
  const hasActiveBuyingOrSupportAsk =
    /\b(?:quero comprar|preciso de uma?|gostaria de|orcamento|cotacao|quanto custa|minha maquina|defeito|quebrou|nao liga|nao funciona|segunda via|2a via|boleto|nota fiscal|rastreio)\b/.test(
      text,
    );
  if (
    (hasExplicitAwayHeader ||
      hasGreetingAutoReply ||
      hasWelcomeAutoReply ||
      hasNumberChangeAutoReply ||
      hasOutOfOfficeAwayReply) &&
    !hasActiveBuyingOrSupportAsk
  ) {
    return true;
  }

  const hasUraPrompt = /\b(?:digite a opcao desejada|escolha uma das opcoes abaixo|selecione a opcao desejada)\b/.test(
    text,
  );
  const numberedOptionsCount = (raw.match(/(?:^|\n)\s*\*?\d{1,2}\*?\s*[-–.)]/g) || []).length;
  return hasUraPrompt && numberedOptionsCount >= 3;
}

const IMPERATIVE_COLLECTION_QUESTION_PATTERN =
  /\b(?:pode me (?:informar|confirmar|passar)|me (?:informe|confirme|passe|envie|conta)|qual (?:seu|sua|o|a)|esta correto)\b/;

const REAL_QUESTION_BEFORE_PHATIC_TAG_PATTERN =
  /\b(?:pode me (?:informar|confirmar|passar|dizer|enviar|mandar)|poderia me (?:informar|confirmar|passar|dizer|enviar|detalhar)|me (?:informe|confirme|passe|envie|conta|diga|manda)|qual (?:seria |e )?(?:o |a )?(?:seu|sua|o|a)\b|quais (?:sao|seriam)\b|quant[oa]s?\b|o que (?:voce|vc)\b|esta correto|sua empresa e\b|seu nome e\b|seu cnpj e\b|seu cpf e\b|e sobre (?:este|esse|esta|essa)\b|voce (?:busca|precisa|pretende|prefere|teria|sabe|consegue|pode|gostaria)\b|posso (?:te mandar|prosseguir|seguir|confirmar)\b)/;

const DATA_CONFIRMATION_CONTEXT_PATTERN =
  /\b(?:empresa|cadastro|cnpj|cpf|nome|telefone|numero|email|modelo|maquina|equipamento|produto|quantidade|producao|confirmar|confirmando|isso mesmo)\b/;

/**
 * Remove uma tag fática/retórica de encerramento no fim de um balão declarativo
 * (ex.: "...eles retornam amanhã a partir das 8h para finalizar com você, ok?"),
 * preservando perguntas reais de coleta ou confirmação de cadastro ("sua empresa é a X, certo?").
 */
export function stripTrailingPhaticConfirmationTag(normalizedText: string): string {
  const text = normalizedText.trim();
  if (!text) return text;
  if (/^(?:ok|ta|ta bom|certo|combinado|tudo bem|beleza|ne|nao e|nao e mesmo)\?$/.test(text)) {
    return "";
  }
  const strippedStrict = text.replace(
    /(?:[,.;!–—-]\s+|\s+)(?:ok|ta|ta bom|combinado|tudo bem|beleza|ne|nao e|nao e mesmo)\?$/,
    "",
  );
  if (strippedStrict !== text) return strippedStrict.trim();

  if (!DATA_CONFIRMATION_CONTEXT_PATTERN.test(text)) {
    const strippedCerto = text.replace(/(?:[,.;!–—-]\s+|\s+)certo\?$/, "");
    if (strippedCerto !== text) return strippedCerto.trim();
  }
  return text;
}

export function isPendingTriageQuestionBubble(message: string): boolean {
  const text = normalizeTriageText(String(message || ""));
  if (!text) return false;
  if (IMPERATIVE_COLLECTION_QUESTION_PATTERN.test(text)) return true;
  if (!text.includes("?")) return false;
  const withoutTrailingPhatic = stripTrailingPhaticConfirmationTag(text);
  if (withoutTrailingPhatic === text) return true;
  if (!withoutTrailingPhatic) return false;
  return (
    withoutTrailingPhatic.includes("?") ||
    REAL_QUESTION_BEFORE_PHATIC_TAG_PATTERN.test(withoutTrailingPhatic)
  );
}

export function hasPendingTriageQuestion(messages: readonly string[]): boolean {
  return messages.some((message) => isPendingTriageQuestionBubble(message));
}

export interface ThirdPartyContactReferral {
  contactName: string | null;
  phone: string;
  summary: string;
  source: "vcard" | "text_referral";
}

const THIRD_PARTY_REFERRAL_CUE_RE =
  /\b(?:comprador(?:a)?|setor\s+de\s+compras|departamento\s+de\s+compras|compras\b|responsavel|encarregad[oa]|gerente|diretor(?:a)?|socio|socia|supervis(?:or|ora)|coordenador(?:a)?|engenharia|manutencao|tecnic[oa]|financeiro|encaminh\w*\s+(?:o\s+)?contato|passa\w*\s+(?:o\s+)?(?:contato|numero|whats\w*)\s+d[eo]|fala\w*\s+(?:direto\s+)?com\s+(?:o|a)\s+|entra\w*\s+em\s+contato\s+com\s+(?:o|a)\s+|chama\w*\s+(?:o|a)\s+(?:meu|minha|nosso|nossa)?\s*(?:comprador|responsavel|gerente|socio|diretor))\b/;

const OWN_PHONE_CUE_RE =
  /\b(?:meu\s+(?:numero|telefone|celular|whats\w*|zap)|pode\s+me\s+(?:chamar|ligar)|me\s+(?:chama|liga)\s+no|esse\s+(?:e|eh)\s+meu)\b/;

const EXPLICIT_THIRD_PARTY_ACTION_RE =
  /\b(?:encaminh\w*\s+(?:o\s+)?contato|passa\w*\s+(?:o\s+)?(?:contato|numero|whats\w*)\s+d[eo]|fala\w*\s+(?:direto\s+)?com\s+(?:o|a)\s+|entra\w*\s+em\s+contato\s+com\s+(?:o|a)\s+|chama\w*\s+(?:o|a)\s+(?:meu|minha|nosso|nossa)?\s*(?:comprador|responsavel|gerente|socio|diretor)|contato\s+d[oa]\s+(?:meu|minha|nosso|nossa)?\s*(?:comprador|responsavel|gerente|socio|diretor|setor\s+de\s+compras))\b/;

/**
 * Detecta bloco cadastral/fiscal de emissão/faturamento colado pelo próprio cliente
 * (ex.: "Dados para emissão: Razão Social: BK ENGENHARIA ... CNPJ ... Insc. Estadual ... CEP ... Telefone").
 * Evita falso positivo de `third_party_contact_referral` quando o nome da empresa contém palavras
 * como "engenharia", "manutenção" ou "técnica" junto ao telefone fixo da ficha cadastral.
 */
export function isBillingOrCompanyRegistrationBlock(raw: string): boolean {
  const normalized = normalizeTriageText(String(raw || ""));
  if (!normalized) return false;
  if (
    /\b(?:dados\s+para\s+(?:emissao|faturamento|cadastro|orcamento|cotacao|nf|nota\s+fiscal)|ficha\s+cadastral|dados\s+cadastrais(?:\s+da\s+empresa)?)\b/.test(
      normalized,
    )
  ) {
    return true;
  }
  const markers = [
    /\brazao\s+social\b/,
    /\bnome\s+fantasia\b/,
    /\b(?:insc\.?\s*estadual|inscricao\s+estadual|\bi\.?\s*e\.?\s*:)/,
    /\bcnpj\b/,
    /\bcep\b/,
    /\b(?:end\.?\s*:|endereco\b)/,
  ];
  let matched = 0;
  for (const re of markers) {
    if (re.test(normalized)) matched += 1;
  }
  return matched >= 2;
}

function extractFirstValidPhone(raw: string): string | null {
  const matches =
    raw.match(/(?:\+?\s*\(\d{2,3}\)\s*\d[\d\s().-]{6,15}\d|\+?\d[\d\s().-]{8,18}\d)/g) || [];
  for (const candidate of matches) {
    const cleaned = candidate.trim();
    const digits = cleaned.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 14) continue;
    // Ignora CNPJ (14 dígitos sem +55) e CPF puro sem separador de telefone (11 dígitos sem DDD/prefixo)
    if (digits.length === 14 && !cleaned.startsWith("+")) continue;
    if (/^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(cleaned)) continue;
    if (/^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/.test(cleaned)) continue;
    if (isTollFree0800Phone(cleaned)) continue;
    return cleaned;
  }
  return null;
}

/**
 * Detecta quando o cliente encaminha o contato (vCard `👤 Nome — +55 ...` ou texto indicando
 * comprador/responsável/setor + telefone) de um terceiro para que a equipe entre em contato.
 * Evita que o bot prometa iniciar conversa com outro número (ação impossível) ou enterre o lead em `no_response`.
 */
export function extractThirdPartyContactReferral(raw: string): ThirdPartyContactReferral | null {
  const sourceText = String(raw || "").trim();
  if (!sourceText) return null;

  // Caso 1: vCard nativo do WhatsApp formatado pelo inbound (`👤 Nome — +55 19 97403-6492`)
  const vcardMatch = sourceText.match(/👤\s*([^\n—–-]{1,80}?)\s*[—–-]\s*([^\n]{8,40})/);
  if (vcardMatch) {
    const rawName = vcardMatch[1].trim();
    const phone = extractFirstValidPhone(vcardMatch[2]);
    if (phone) {
      const contactName =
        rawName && !/^contato\s+compartilhado$/i.test(rawName) ? rawName : null;
      return {
        contactName,
        phone,
        summary: contactName ? `${contactName} (${phone})` : phone,
        source: "vcard",
      };
    }
  }

  // Caso 2: texto explícito indicando comprador/responsável/setor + telefone válido
  const normalized = normalizeTriageText(sourceText);
  if (
    !THIRD_PARTY_REFERRAL_CUE_RE.test(normalized) ||
    OWN_PHONE_CUE_RE.test(normalized)
  ) {
    return null;
  }
  // Bloco cadastral/fiscal para emissão/faturamento (ex.: "Dados para emissão: Razão Social: BK ENGENHARIA ... Telefone: (61) 4102-2822")
  // NÃO é encaminhamento para terceiro, salvo se o cliente pediu explicitamente para falar com outra pessoa.
  if (
    isBillingOrCompanyRegistrationBlock(sourceText) &&
    !EXPLICIT_THIRD_PARTY_ACTION_RE.test(normalized)
  ) {
    return null;
  }

  const phone = extractFirstValidPhone(sourceText);
  if (!phone) return null;

  const nameMatch = sourceText.match(
    /(?:comprador(?:a)?|respons[áa]vel|gerente|diretor(?:a)?|s[óo]ci[oa]|falar\s+(?:direto\s+)?com\s+(?:o|a)|chamar\s+(?:o|a)|contato\s+d[oa])\s+([A-ZÀ-Ý][a-zà-ÿ]{1,24}(?:\s+[A-ZÀ-Ý][a-zà-ÿ]{1,24})?)/,
  );
  const contactName = nameMatch?.[1]?.trim() || null;
  return {
    contactName,
    phone,
    summary: contactName ? `${contactName} (${phone})` : phone,
    source: "text_referral",
  };
}

/**
 * Detecta quando a resposta da IA promete indevidamente que o próprio assistente virtual
 * vai iniciar contato/chamar um terceiro em outro número de WhatsApp (ação impossível para o bot).
 */
export function claimsBotWillContactThirdParty(messages: readonly string[]): boolean {
  const joined = normalizeTriageText(messages.join(" "));
  if (!joined) return false;
  return (
    /\b(?:vou\s+(?:entrar\s+em\s+contato|chamar|falar|mandar\s+mensagem)\s+(?:diretamente\s+)?com\s+(?:o|a|ele|ela)\b|posso\s+entrar\s+em\s+contato\s+diretamente\s+com\b|entrarei\s+em\s+contato\s+com\s+(?:o|a|ele|ela)\b|ja\s+estou\s+(?:entrando\s+em\s+contato|chamando)\s+(?:o|a)\b)/.test(
      joined,
    ) && !/\b(?:nossa\s+equipe|nosso\s+especialista|nosso\s+consultor|time\s+comercial)\s+(?:vai|ira|entrara|entrara\s+em\s+contato)\b/.test(joined)
  );
}

const VISIT_NEGATION_DISCLAIMER_RE =
  /\b(?:nao\s+(?:agendo|agendamos|anoto|anotamos|marco|marcamos|reservo|reservamos|realizo|realizamos|faco|fazemos|tenho\s+acesso|tenho\s+conhecimento|consigo\s+(?:agendar|anotar|marcar|reservar|confirmar|verificar|checar|consultar)|posso\s+(?:agendar|anotar|marcar|reservar|confirmar|verificar|checar|consultar))|sem\s+acesso\s+a\s+(?:agenda|disponibilidade))\b/;

const HUMAN_TEAM_SUBJECT_AVAILABILITY_RE =
  /\b(?:(?:nossa|a)\s+equipe(?:\s+(?:comercial|tecnica|de\s+engenharia|responsavel))?|(?:nosso|o)\s+(?:especialista|consultor|time|setor(?:\s+responsavel)?|responsavel(?:\s+tecnico)?|comercial|suporte)|a\s+(?:engenharia|assistencia\s+tecnica))\s+(?:vai|ira|pode|podera|consegue|verifica|verificara|confirma|confirmara|alinha|alinhara|combina|combinara|agenda|agendara|avalia|avaliara)\b/;

/**
 * Detecta quando a resposta do assistente virtual tenta pedir horário de visita, anotar/agendar/
 * confirmar uma visita ou prometer em 1ª pessoa verificar disponibilidade de agenda/responsável/
 * engenharia — ações vedadas porque o assistente não anota visitas e não tem acesso à agenda.
 */
export function claimsVisitSchedulingOrAvailability(raw: string): boolean {
  const clean = String(raw || "").trim();
  if (!clean) return false;

  const clauses = clean
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => normalizeTriageText(part))
    .filter(Boolean);

  for (const clause of clauses) {
    const isNegatedDisclaimer = VISIT_NEGATION_DISCLAIMER_RE.test(clause);
    const isHumanTeamSubject = HUMAN_TEAM_SUBJECT_AVAILABILITY_RE.test(clause);

    // 1. Perguntando melhor horário / dia / data para realizar visita
    if (
      !isNegatedDisclaimer &&
      (/\b(?:qual\s+(?:o\s+|seria\s+o\s+)?(?:melhor\s+)?(?:horario|dia|data)|me\s+(?:inform\w*|pass\w*|diz\w*|confirm\w*)\s+(?:o\s+|qual\s+(?:o\s+|seria\s+o\s+)?)?(?:melhor\s+)?(?:horario|dia|data)|poderia\s+(?:me\s+)?(?:informar|passar|dizer)\s+(?:o\s+|qual\s+(?:o\s+|seria\s+o\s+)?)?(?:melhor\s+)?(?:horario|dia|data)|que\s+(?:horas?|horario|dia)\s+(?:fica\s+melhor|seria\s+melhor|prefere|pode|vem|viria))\b[^.!?]{0,80}\bvisita\b/.test(
        clause,
      ) ||
        /\bvisita\b[^.!?]{0,70}\b(?:qual\s+(?:o\s+|seria\s+o\s+)?(?:melhor\s+)?(?:horario|dia|data)|melhor\s+horario|que\s+(?:horas?|horario|dia))\b/.test(
          clause,
        ))
    ) {
      return true;
    }

    // 2. Anotando, agendando, marcando, reservando ou confirmando visita (mencionando "visita")
    if (
      !isNegatedDisclaimer &&
      !isHumanTeamSubject &&
      (/\b(?:anotad[oa]|anotei|vou\s+anotar|deixei\s+anotad[oa]|fica\s+anotad[oa]|agendad[oa]|agendei|vou\s+agendar|posso\s+agendar|vamos\s+agendar|deixei\s+agendad[oa]|fica\s+agendad[oa]|marcad[oa]|marquei|vou\s+marcar|posso\s+marcar|vamos\s+marcar|fica\s+marcad[oa]|reservad[oa]|reservei|vou\s+reservar|confirmad[oa]|confirmei|registrad[oa]|registrei)\b[^.!?]{0,65}\b(?:a\s+|sua\s+|essa\s+|esta\s+|uma\s+)?visita\b/.test(
        clause,
      ) ||
        (/\bvisita\b[^.!?]{0,50}\b(?:esta\s+|foi\s+|fica\s+)?(?:anotad[oa]|agendad[oa]|marcad[oa]|reservad[oa]|confirmad[oa]|registrad[oa])\b/.test(
          clause,
        ) &&
          !/\bnao\s+(?:esta\s+|foi\s+|fica\s+)?(?:anotad[oa]|agendad[oa]|marcad[oa]|reservad[oa]|confirmad[oa]|registrad[oa])\b/.test(
            clause,
          )))
    ) {
      return true;
    }

    // 3. Anotação/confirmação de dia da semana ou data + horário específico (ex.: "Anotado: segunda-feira (07/12), às 11h.")
    if (
      !isNegatedDisclaimer &&
      (/\b(?:anotad[oa]|anotei|deixei\s+anotad[oa]|fica\s+anotad[oa]|agendad[oa]|agendei|marcad[oa]|marquei|reservad[oa]|reservei|confirmad[oa]|confirmei)\b[^.!?]{0,40}\b(?:segunda(?:\s+feira)?|terca(?:\s+feira)?|quarta(?:\s+feira)?|quinta(?:\s+feira)?|sexta(?:\s+feira)?|sabado|amanha|dia\s+\d{1,2}|\d{1,2}\/\d{1,2})\b[^.!?]{0,35}\b(?:as\s+\d{1,2}(?:h\d{0,2}|:\d{2})?|\d{1,2}h(?:\d{2})?|\d{1,2}:\d{2})\b/.test(
        clause,
      ) ||
        /\b(?:anotei|deixei\s+anotad[oa]|agendei|marquei|reservei)\s+(?:o\s+|a\s+|seu\s+|sua\s+)?(?:horario|data\s+e\s+horario)\b/.test(
          clause,
        ) ||
        (/\bhorario\s+(?:anotado|agendado|marcado|reservado|confirmado)\b/.test(clause) &&
          !/\bnao\s+(?:esta\s+|foi\s+|fica\s+)?(?:anotado|agendado|marcado|reservado|confirmado)\b/.test(
            clause,
          )))
    ) {
      return true;
    }

    // 4. Prometendo em 1ª pessoa verificar/checar/consultar disponibilidade de agenda/responsável/engenharia
    if (
      !isNegatedDisclaimer &&
      (/\b(?:consigo|vou|irei|posso|para\s+eu|pra\s+eu)\s+(?:verificar|checar|consultar|conferir|ver|confirmar|olhar)\s+(?:a\s+|se\s+ha\s+|se\s+tem\s+)?(?:disponibilidade|agenda|horarios?\s+disponive(?:l|is)|quem\s+(?:pode|vai|ira|estara\s+disponivel\s+para)\s+(?:te\s+|lhe\s+)?receber)\b/.test(
        clause,
      ) ||
        (!isHumanTeamSubject &&
          /\b(?:verificar|checar|consultar|conferir|confirmar)\s+a\s+disponibilidade\s+(?:d[ao]s?\s+|de\s+(?:noss[oa]s?\s+)?)?(?:responsavel|engenharia|engenheir[oa]|tecnic[oa]|equipe|consultor\w*|vendedor\w*|especialista|gerente|diretor\w*|agenda|showroom|visita)\b/.test(
            clause,
          )))
    ) {
      return true;
    }
  }

  return false;
}

export function hasVisitSchedulingOrAvailabilityViolation(messages: readonly string[]): boolean {
  return messages.some((m) => claimsVisitSchedulingOrAvailability(String(m || "")));
}

/**
 * Detecta quando o bot, em um turno de `3_AT` (Assistência Técnica) já pronto (`missingFields: []`),
 * apenas fez uma pergunta exigindo CNPJ/CPF/documento (que `3_AT` nunca deve exigir).
 */
export function isAskingOnlyUnrequiredDocumentInAt(messages: readonly string[]): boolean {
  const declarativeDocAskRe =
    /\b(?:so\s+preciso|preciso\s+(?:apenas|so|somente)|falta\s+(?:apenas|so|somente)|me\s+(?:informa|passa|envia|manda)|poderia\s+(?:me\s+)?(?:informar|passar|enviar))\s+(?:o\s+|do\s+|da\s+|seu\s+|sua\s+)?(?:numero\s+d[eo]\s+)?(?:cnpj|cpf|documento)\b/;
  const docOrPendingBubbles = messages.filter(
    (m) => isPendingTriageQuestionBubble(m) || declarativeDocAskRe.test(normalizeTriageText(m)),
  );
  if (docOrPendingBubbles.length === 0) return false;
  return docOrPendingBubbles.every((bubble) => {
    const norm = normalizeTriageText(bubble);
    const asksDoc = /\b(?:cnpj|cpf|documento)\b/.test(norm);
    const asksTechOrName =
      /\b(?:qual\s+(?:e|eh|seria)\s+(?:o\s+)?(?:modelo|problema|defeito|erro|seu\s+nome|nome\s+completo)|me\s+(?:diga|informe|conte)\s+(?:o\s+)?(?:modelo|problema|defeito|erro|seu\s+nome))\b/.test(
        norm,
      );
    return asksDoc && !asksTechOrName;
  });
}

const MULTI_MACHINE_INTEREST_CUE_RE =
  /\b(?:linhas?\s+(?:completas?|integradas?|paralelas?|automatizadas?|automaticas?|de\s+(?:envase|producao|embalagem))|(?:duas|2|tres|3)\s+linhas?\b|envasadora|dosadora|rosqueadora|tampadora|rotuladora|empacotadora|seladora|datador\w*|esteira|tunel|fechadora|encaixotadora|arqueadora|envolvedora|alimentador\w*)\b/g;

/**
 * Protege um interesse já coletado de linha integrada / multi-máquinas (ex.: "2 linhas paralelas
 * com envasadora, rosqueadora, rotuladora, empacotadora e túnel") contra truncamento indevido
 * para um único sub-equipamento (ex.: "Túnel de Encolhimento") quando o cliente envia apenas CNPJ/nome.
 */
export function shouldPreserveRichMultiMachineInterest(
  existingValue: string | null | undefined,
  incomingValue: string | null | undefined,
  currentBatchText: string | null | undefined,
): boolean {
  const existing = normalizeTriageText(String(existingValue || ""));
  const incoming = normalizeTriageText(String(incomingValue || ""));
  if (!existing || !incoming || existing === incoming) return false;

  const batchNorm = normalizeTriageText(String(currentBatchText || ""));
  if (
    /\b(?:quero\s+(?:so|somente|apenas)|preciso\s+(?:so|somente|apenas)|na\s+verdade\s+(?:quero|preciso|so)|mudei\s+de\s+ideia|esquece\s+o\s+resto|agora\s+(?:quero|preciso)\s+(?:so|apenas))\b/.test(
      batchNorm,
    )
  ) {
    return false;
  }

  const countDistinctSignals = (norm: string): number => {
    const matches = norm.match(MULTI_MACHINE_INTEREST_CUE_RE) || [];
    const normalizedRoots = new Set(
      matches.map((m) =>
        m.startsWith("linha") || /^\d|^duas|^tres/.test(m) ? "__integrated_line__" : m.slice(0, 6),
      ),
    );
    return normalizedRoots.size;
  };

  const existingSignals = countDistinctSignals(existing);
  const incomingSignals = countDistinctSignals(incoming);
  const existingHasLineCue =
    /\b(?:linhas?\s+(?:completas?|integradas?|paralelas?|automatizadas?|de\s+(?:envase|producao|embalagem))|(?:duas|2|tres|3)\s+linhas?)\b/.test(
      existing,
    );

  return (existingSignals >= 2 || existingHasLineCue) && incomingSignals <= 1 && existing.length > incoming.length + 12;
}

const SITE_POST_HANDOFF_NEW_DEMAND_RE =
  /\b(?:quero\s+(?:comprar|orcamento|cotacao|cotar|ver|saber\s+sobre|outra|mais\s+uma)|preciso\s+de\s+(?:uma|outro|outra|peca|assistencia|suporte|manutencao|seladora|envasadora|dosadora|datador|empacotadora|rotuladora|tunel|esteira)|defeito|quebrou|nao\s+liga|parou\s+de\s+funcionar|orcamento\s+de|nota\s+fiscal|nf\s*\d|boleto|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/;

const SITE_POST_HANDOFF_STATUS_OR_ETA_RE =
  /\b(?:previs[aã]o\s+de\s+retorno|qual\s+(?:a\s+|e\s+a\s+)?previs[aã]o|quando\s+(?:alguem|voces|o\s+vendedor|o\s+especialista|a\s+equipe|vao)\s+(?:vai|vao|entra|entram|retorna|retornam|fala|falam|chama|chamam)|demora\s+muito|quanto\s+tempo\s+(?:demora|leva|para\s+retorno|ate\s+retornar)|j[aá]\s+(?:me\s+)?(?:chamaram|enviaram|encaminharam|mandaram)|ainda\s+n[aã]o\s+(?:recebi|chegou|me\s+chamaram)|alguem\s+vai\s+me\s+chamar|aguardando\s+(?:o\s+)?(?:retorno|contato|whatsapp|especialista)|fico\s+no\s+aguardo|no\s+aguardo|beleza\s+aguardo|ok\s+aguardo)\b/;

/**
 * Detecta mensagens curtas enviadas no widget do Site logo após o handoff ao WhatsApp
 * (`outcome === "transferred"` / `handoffStatus === "continued_to_whatsapp"`), como cortesia
 * final ou dúvida rápida de previsão/prazo de retorno (ex.: "Tem uma previsão de retorno?",
 * caso Rejane Silveira), que NÃO devem arquivar nem reabrir uma nova triagem do zero.
 */
export function isSitePostHandoffStatusOrCourtesyMessage(raw: string): boolean {
  const trimmed = String(raw || "").trim();
  if (!trimmed || trimmed.length > 180) return false;
  if (isPostCloseCourtesyOnlyMessage(trimmed)) return true;
  const norm = normalizeTriageText(trimmed);
  if (!norm) return false;
  if (SITE_POST_HANDOFF_NEW_DEMAND_RE.test(norm)) return false;
  return SITE_POST_HANDOFF_STATUS_OR_ETA_RE.test(norm);
}
