import {
  collectedValue,
  normalizeTriageText,
  type CollectedFields,
  type RequiredField,
} from "./industrial-policy.ts";

/**
 * Subfluxos onde não estamos tratando de venda/triagem de equipamentos/máquinas
 * (e portanto frases como "não fazemos emissão de boleto aqui" ou "não vendemos peças de terceiros"
 * não devem ser interpretadas como negativa indevida de portfólio de máquinas).
 */
const NON_COMMERCIAL_PORTFOLIO_SUBFLOWS = new Set([
  "5B_CURRICULO",
  "5C_COMPRAS",
  "3_AT_TERCEIROS",
  "2A_BOLETO",
  "2B_NF",
  "2C_OUTROS",
  "4A_RASTREAR",
  "4B_NF",
  "POS_VENDA",
  "3_AT",
]);

/**
 * Exceções legítimas: a Tecfag vende MÁQUINAS e LINHAS INDUSTRIAIS, não embalagens prontas,
 * sacos, bobinas, frascos ou insumos genéricos; também não informa preço/frete grátis fora da VTEX.
 */
const LEGITIMATE_NON_EQUIPMENT_DENIAL_RE =
  /\b(?:n[aã]o\s+(?:comercializamos|trabalhamos\s+com|vendemos|fabricamos|fornecemos|oferecemos)\s+(?:os?\s+|as?\s+|esse\s+tipo\s+de\s+)?(?:embalagens?\s+(?:prontas?|personalizadas?|vazias?|pl[aá]sticas?)|sacos?(?:\s+prontos?|\s+pl[aá]sticos?|\s+personalizados?)?|sacolas?|bobinas?(?:\s+de\s+filme|\s+personalizadas?)?|filmes?\s+pl[aá]sticos?|sach[eê]s?\s+(?:prontos?|vazios?|personalizados?)|potes?\s+(?:vazios?|pl[aá]sticos?)?|frascos?\s+(?:vazios?|pl[aá]sticos?)?|garrafas?\s+vazias?|r[oó]tulos?\s+(?:prontos?|personalizados?)?|caixas?\s+de\s+papel[aã]o|insumos?|mat[eé]ria[ -]?prima|ingredientes?|produtos?\s+aliment[ií]cios?|frete\s+gr[aá]tis|loca[cç][aã]o|aluguel|m[aá]quinas?\s+usadas?|seminovas?))\b/i;

/**
 * Padrões que indicam negativa indevida de portfólio de máquinas/linhas/processamento
 * quando nenhuma família bloqueada foi explicitamente cadastrada pelo tenant.
 */
const UNAUTHORIZED_DENIAL_PATTERNS: ReadonlyArray<{ code: string; regex: RegExp }> = [
  {
    code: "packaging_only_scope_claim",
    regex:
      /\b(?:nossa\s+especialidade|nosso\s+foco|trabalhamos\s+(?:apenas|somente|so|exclusivamente)|atuamos\s+(?:apenas|somente|so|exclusivamente)|somos\s+focados?\s+(?:apenas|somente|so|exclusivamente)|focados?\s+(?:apenas|somente|so|exclusivamente)|vendemos\s+(?:apenas|somente|so|exclusivamente)|comercializamos\s+(?:apenas|somente|so|exclusivamente))\b[^.!?]{0,110}\b(?:etapa\s+de\s+embalag\w*|embalag\w*\s+d[eo]s?\s+produtos?|ap[oó]s\s+a\s+fabricac\w*|embalar\s+os?\s+produtos?|somente\s+embalag\w*|apenas\s+embalag\w*)\b/i,
  },
  {
    code: "packaging_only_not_manufacturing",
    regex:
      /\b(?:apenas|somente|so|exclusivamente)\s+(?:para\s+(?:a\s+etapa\s+de\s+)?)?(?:soluc\w*\s+(?:para|de)\s+)?(?:maquinas?\s+de\s+)?embalag\w*(?:\s+e\s+envase)?\b[^.!?]{0,80}\b(?:nao\s+(?:para\s+)?(?:fabricac\w*|processamento|produc\w*)|apos\s+a\s+fabricac\w*)\b/i,
  },
  {
    code: "direct_equipment_or_process_denial",
    regex:
      /\b(?:nos\s+)?nao\s+(?:comercializamos|trabalhamos\s+com|vendemos|fornecemos|oferecemos|dispomos\s+de|temos|possuimos|atendemos(?:\s+com)?)\s+(?:esse\s+tipo\s+de\s+|ess[ae]s?\s+|est[ae]s?\s+|nenhum[a]?\s+)?(?:maquinas?|equipamentos?|linhas?|soluc\w*|processamento|fabricac\w*|produc\w*|extrusor\w*|formador\w*|laminador\w*|misturador\w*|forno\w*|prensa\w*|drageador\w*|cobrideir\w*|modelador\w*|cortador\w*|pingadeir\w*)\b/i,
  },
  {
    code: "inverted_equipment_or_process_denial",
    regex:
      /\b(?:maquinas?|equipamentos?|linhas?|soluc\w*|processamento|fabricac\w*|formac\w*|extrus\w*|modelag\w*|laminac\w*|assamento|mistura(?:dor\w*)?)\b[^.!?]{0,150}\b(?:nos\s+)?nao\s+(?:comercializamos|trabalhamos|vendemos|fornecemos|oferecemos|temos|atendemos)\b/i,
  },
  {
    code: "not_in_portfolio_or_catalog_claim",
    regex:
      /\b(?:nao\s+(?:faz(?:em)?\s+parte|consta(?:m)?|existe(?:m)?|esta(?:o)?)\s+(?:d[eo]|n[eo])\s+(?:nosso\s+)?(?:portfolio|catalogo|linha(?:\s+de\s+(?:equipamentos?|maquinas?|produtos?))?)|fora\s+d[eo]\s+(?:nosso\s+)?(?:portfolio|escopo|catalogo|linha)|nao\s+(?:foi|foram)\s+(?:localizad[oa]s?|encontrad[oa]s?)\s+no\s+(?:nosso\s+)?catalogo|esse\s+(?:modelo|equipamento)\s+nao\s+existe)\b/i,
  },
];

/**
 * Perguntas-pivô enviadas imediatamente após uma negativa falsa de fabricação
 * (ex.: "Você também busca uma máquina para embalar as bolachas depois de prontas?").
 */
const PACKAGING_PIVOT_QUESTION_RE =
  /\b(?:voce\s+(?:tambem\s+)?(?:busca|precisa|quer|procura)\s+(?:de\s+)?(?:uma?\s+)?(?:maquina|equipamento|solucao)\s+para\s+embalar|precisa(?:ria)?\s+tambem\s+(?:de\s+algo\s+)?para\s+embalar)\b/i;

function stripMarkdownEmphasis(text: string): string {
  return String(text || "").replace(/[*_~`]/g, "");
}

export function detectUnauthorizedPortfolioDenial(text: string): {
  denied: boolean;
  reasons: string[];
} {
  const cleaned = stripMarkdownEmphasis(text);
  const norm = normalizeTriageText(cleaned);
  if (!norm) return { denied: false, reasons: [] };

  // Remove trechos legítimos de "não vendemos embalagens/sacos/bobinas/insumos" antes de checar
  const withoutLegitimate = norm.replace(LEGITIMATE_NON_EQUIPMENT_DENIAL_RE, " ");
  const reasons: string[] = [];
  for (const { code, regex } of UNAUTHORIZED_DENIAL_PATTERNS) {
    if (regex.test(withoutLegitimate)) {
      reasons.push(code);
    }
  }
  return {
    denied: reasons.length > 0,
    reasons,
  };
}

function buildNextPendingFieldQuestion(params: {
  missingFields: readonly RequiredField[];
  knownCompanyToConfirm?: string | null;
}): string {
  const next = params.missingFields[0];
  switch (next) {
    case "name":
      return "Para eu encaminhar certinho ao nosso especialista, qual é o seu nome completo?";
    case "document":
      if (params.knownCompanyToConfirm?.trim()) {
        return `Para eu direcionar certinho ao nosso especialista, sua empresa é a ${params.knownCompanyToConfirm.trim()}, certo?`;
      }
      return "Para eu encaminhar certinho ao nosso especialista, pode me informar o CNPJ da empresa (ou CPF, caso seja pessoa física)?";
    case "application":
      return "Para nosso especialista indicar a melhor opção, me conta qual produto ou processo exatamente você pretende fazer?";
    case "production":
      return "Para nosso especialista dimensionar a solução ideal, qual seria a produção aproximada que você pretende atingir (por exemplo, em kg, pacotes ou unidades por hora ou por dia)?";
    case "request":
    default:
      return "Pode me passar mais detalhes do equipamento ou produção que você precisa para eu encaminhar ao nosso especialista?";
  }
}

export interface GuardIndustrialPortfolioDenialInput {
  messages: readonly string[];
  hasMatchedBlockedFamily: boolean;
  subflow?: string | null;
  missingFields?: readonly RequiredField[];
  collectedData?: CollectedFields;
  knownCompanyToConfirm?: string | null;
  hasCatalogMatches?: boolean;
}

export interface GuardIndustrialPortfolioDenialResult {
  messages: string[];
  intercepted: boolean;
  reasons: string[];
  shouldForceSpecialistReview: boolean;
}

/**
 * Guarda determinístico pós-LLM para impedir que o assistente afirme erroneamente que a empresa
 * "não comercializa" ou "não trabalha" com um equipamento/linha (ex.: fabricação de bolachas/biscoitos)
 * quando nenhuma família bloqueada foi explicitamente detectada no catálogo do tenant.
 */
export function guardIndustrialPortfolioDenial(
  input: GuardIndustrialPortfolioDenialInput,
): GuardIndustrialPortfolioDenialResult {
  const original = (input.messages || []).map((m) => String(m || "").trim()).filter(Boolean);

  if (original.length === 0 || input.hasMatchedBlockedFamily) {
    return {
      messages: original,
      intercepted: false,
      reasons: [],
      shouldForceSpecialistReview: false,
    };
  }

  const normalizedSubflow = String(input.subflow || "")
    .trim()
    .toUpperCase();
  if (normalizedSubflow && NON_COMMERCIAL_PORTFOLIO_SUBFLOWS.has(normalizedSubflow)) {
    return {
      messages: original,
      intercepted: false,
      reasons: [],
      shouldForceSpecialistReview: false,
    };
  }

  const allReasons = new Set<string>();
  const bubbleChecks = original.map((bubble) => {
    const check = detectUnauthorizedPortfolioDenial(bubble);
    for (const reason of check.reasons) allReasons.add(reason);
    return { bubble, denied: check.denied };
  });

  // Também checa o texto concatenado para capturar negativas divididas entre dois balões seguidos
  if (allReasons.size === 0 && original.length > 1) {
    const joinedCheck = detectUnauthorizedPortfolioDenial(original.join(" "));
    for (const reason of joinedCheck.reasons) allReasons.add(reason);
  }

  if (allReasons.size === 0) {
    return {
      messages: original,
      intercepted: false,
      reasons: [],
      shouldForceSpecialistReview: false,
    };
  }

  const missingFields = [...(input.missingFields || [])];
  const clientFirstName = collectedValue(input.collectedData || {}, "NOME COMPLETO")
    .split(/\s+/)[0]
    ?.trim();
  const greetingPrefix = clientFirstName ? `Perfeito, ${clientFirstName}!` : "Perfeito!";

  // Mantém apenas balões seguros que não sejam negativas nem a pergunta-pivô "também busca para embalar?"
  const keptSafe = bubbleChecks
    .filter(
      ({ bubble, denied }) =>
        !denied &&
        !PACKAGING_PIVOT_QUESTION_RE.test(normalizeTriageText(stripMarkdownEmphasis(bubble))) &&
        normalizeTriageText(bubble).length > 22,
    )
    .map(({ bubble }) => bubble);

  const consultativeLead = input.hasCatalogMatches
    ? `${greetingPrefix} Trabalhamos sim com soluções industriais nessa linha e nosso especialista técnico consegue avaliar a melhor opção para o seu projeto.`
    : `${greetingPrefix} Anotei exatamente o que você precisa para o nosso time especialista validar a viabilidade técnica e a melhor solução para o seu projeto.`;

  const rebuilt: string[] = [];
  if (keptSafe.length > 0 && keptSafe.length <= 1) {
    rebuilt.push(keptSafe[0]);
  }
  rebuilt.push(consultativeLead);

  if (missingFields.length > 0) {
    rebuilt.push(
      buildNextPendingFieldQuestion({
        missingFields,
        knownCompanyToConfirm: input.knownCompanyToConfirm,
      }),
    );
  } else {
    rebuilt.push(
      "Já estou encaminhando os detalhes do seu projeto para o nosso especialista dar continuidade ao atendimento.",
    );
  }

  return {
    messages: rebuilt.slice(0, 3),
    intercepted: true,
    reasons: Array.from(allReasons),
    shouldForceSpecialistReview: !input.hasCatalogMatches && missingFields.length === 0,
  };
}

/**
 * Impede encerramento silencioso em "Encerrado (Sem interesse)" quando o cliente responde apenas
 * uma recusa curta ("Não obrigado", "Não") logo após o bot ter negado portfólio ou redirecionado
 * indevidamente para embalagem — preservando o lead para revisão humana SDR.
 */
export function shouldBlockSilentDeclineAfterPortfolioDenial(params: {
  recentBotMessages: readonly string[];
  clientMessage: string;
  hasMatchedBlockedFamily?: boolean;
}): boolean {
  if (params.hasMatchedBlockedFamily) return false;
  const normClient = normalizeTriageText(params.clientMessage || "");
  if (!normClient) return false;

  // Se o cliente disse explicitamente que já comprou fora ou desistiu ativamente, respeita o encerramento.
  if (
    /\b(?:ja\s+(?:comprei|compramos|fechei|fechamos|adquiri)|pode\s+encerrar|desisti|nao\s+quero\s+mais)\b/.test(
      normClient,
    )
  ) {
    return false;
  }

  const lastBotWindow = (params.recentBotMessages || []).slice(-5);
  if (lastBotWindow.length === 0) return false;

  const joined = lastBotWindow.join(" ");
  const hadDenial =
    lastBotWindow.some((msg) => detectUnauthorizedPortfolioDenial(msg).denied) ||
    detectUnauthorizedPortfolioDenial(joined).denied;
  const hadPackagingPivot = lastBotWindow.some((msg) =>
    PACKAGING_PIVOT_QUESTION_RE.test(normalizeTriageText(stripMarkdownEmphasis(msg))),
  );

  return hadDenial || hadPackagingPivot;
}
