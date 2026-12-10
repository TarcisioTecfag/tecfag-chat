/**
 * Lógica pura (sem IO/banco) para identificação, confirmação de empresa
 * ("Sua empresa é a 'xxx', certo?") e vínculo de clientes recorrentes na triagem.
 */
import {
  collectedValue,
  INDUSTRIAL_ROUTES,
  isValidTriageDocument,
  normalizeTriageText,
  resolveEffectiveIndustrialSubflow,
  type CollectedFields,
  type RequiredField,
} from "./industrial-policy.ts";

export interface KnownClientProfile {
  companyName: string;
  document?: string | null;
  contactName?: string | null;
  accountId?: string | null;
  contactId?: string | null;
  lastSector?: string | null;
  lastInterest?: string | null;
  source: "crm_account" | "contact_cnpj" | "contact_company" | "previous_triage";
}

const INTERNAL_DEAL_TITLE_PREFIX_PATTERN =
  /^(?:fagner|valentina|sdr|lead|triagem|atendimento)\s*[|\-–—:]\s*/i;

/**
 * Remove concatenações técnicas indevidas ao final do nome da empresa antes de persistir ou falar
 * com o cliente (ex.: "GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA + 10.832.644/0001-08"
 * -> "GROWTH SUPPLEMENTS - PRODUTOS ALIMENTICIOS LTDA").
 */
export function sanitizeKnownCompanyName(value?: string | null): string {
  if (typeof value !== "string") return "";
  let cleaned = value.trim();
  if (!cleaned) return "";
  // Remove sufixos "+ CNPJ/CPF", "- CNPJ/CPF", "(CNPJ/CPF)", "| CNPJ/CPF" ou CNPJ/CPF solto no final
  // (ex.: "51.811.910 ELI GOMES DA SILVA 51.811.910/0001-95" -> "51.811.910 ELI GOMES DA SILVA")
  cleaned = cleaned
    .replace(
      /\s*(?:\+|[-–—|]|[(])?\s*(?:(?:cnpj|cpf)\s*[:.]?\s*)?(?:\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})\s*[)]?\s*$/i,
      "",
    )
    .replace(
      /\s*(?:\+|[-–—|]|[(])\s*(?:(?:cnpj|cpf)\s*[:.]?\s*)?(?:\d{14}|\d{11})\s*[)]?\s*$/i,
      "",
    )
    .replace(/\s*\+\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned;
}

/**
 * Formata o nome da empresa para uso natural na fala do Fagner com o cliente:
 * - Remove sufixos "+ CNPJ" / CNPJ solto ao final
 * - Remove prefixos numéricos de MEI (ex.: "32.070.743 WILSON OLIVEIRA ARAGAO FILHO" -> "WILSON OLIVEIRA ARAGAO FILHO")
 * - Prefere o Nome Fantasia quando disponível e válido, sem alterar a razão social fiscal salva no CRM.
 */
export function formatCompanyNameForCustomerSpeech(
  razaoSocial?: string | null,
  nomeFantasia?: string | null,
  options?: { clientMentionedText?: string | null },
): string {
  const cleanRazao = sanitizeKnownCompanyName(razaoSocial);
  const cleanFantasia = sanitizeKnownCompanyName(nomeFantasia);
  const normalizedRazaoSpeech = cleanRazao
    ? (() => {
        const withoutMeiPrefix = cleanRazao
          .replace(/^(?:\d{2}\.\d{3}\.\d{3}|\d{8})\s*[-–—]?\s+/, "")
          .trim();
        return withoutMeiPrefix.length >= 3 && /[a-zA-ZÀ-ÿ]{3,}/.test(withoutMeiPrefix)
          ? withoutMeiPrefix
          : cleanRazao;
      })()
    : "";

  // W12 / C-6 (caso Patricia Tirotti — "PATRICIA TIROTTI LTDA" vs Fantasia legado "SISTEMAX"):
  // Se o cliente digitou explicitamente tokens da Razão Social no turno atual e NÃO citou o Nome Fantasia,
  // prioriza a Razão Social limpa para não causar estranhamento com um Fantasia antigo da Receita.
  if (cleanFantasia && isValidKnownCompanyName(cleanFantasia)) {
    const clientNorm = normalizeTriageText(options?.clientMentionedText || "");
    if (clientNorm && normalizedRazaoSpeech) {
      const stop =
        /^(?:ltda|eireli|me|epp|s\/a|sa|comercio|industria|servicos|produtos|distribuidora|solucoes|grupo|holding|de|da|do|das|dos|e)$/;
      const razaoTokens = normalizeTriageText(normalizedRazaoSpeech)
        .split(" ")
        .filter((t) => t.length >= 3 && !stop.test(t));
      const fantasiaTokens = normalizeTriageText(cleanFantasia)
        .split(" ")
        .filter((t) => t.length >= 3 && !stop.test(t));
      const clientMatchesRazao =
        razaoTokens.length > 0 &&
        razaoTokens.filter((t) => clientNorm.includes(t)).length >= Math.min(2, razaoTokens.length);
      const clientMatchesFantasia =
        fantasiaTokens.length > 0 && fantasiaTokens.some((t) => clientNorm.includes(t));
      if (clientMatchesRazao && !clientMatchesFantasia) {
        return normalizedRazaoSpeech;
      }
    }
    return cleanFantasia;
  }

  return normalizedRazaoSpeech;
}

const EXPLICIT_COMPANY_SELF_DECLARATION_STOP =
  /^(?:aqui|la|ai|cidade|regiao|capital|interior|sede|matriz|filial|fabrica|loja|empresa|firma|area|parte|equipe|equipe\s+de|setor|maquina|seladora|envasadora|dosadora|empacotadora|rotuladora|peca|pecas|assistencia|suporte|tecfag|valem|sp|rj|mg|pr|sc|rs|ba|pe|ce|go|df|es|pa|am|ma|mt|ms|pb|rn|al|se|pi|ro|rr|ap|ac|to|sao\s+paulo|rio\s+de\s+janeiro|belo\s+horizonte|curitiba|bauru|brasil)$/i;

/**
 * W12 / C-6 (caso Teppey — "falo da Frescatto" vs histórico "FRIGORIFICO JAHU LTDA"):
 * Extrai o nome da empresa quando o cliente se apresenta explicitamente por uma empresa
 * no turno atual ("falo da Frescatto", "sou da empresa X", "aqui é da X", "represento a X").
 */
export function extractExplicitDeclaredCompanyInText(raw?: string | null): string | null {
  const clean = String(raw || "").trim();
  if (!clean) return null;
  const match = clean.match(
    /\b(?:falo\s+d[ao]|aqui\s+[eé]\s+d[ao]|sou\s+da\s+empresa|falo\s+da\s+empresa|represento\s+a(?:\s+empresa)?|minha\s+empresa\s+[eé](?:\s+a)?)\s+([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9&./' -]{1,48}?)(?=[,.;:!?\n]|\s+(?:e\s+(?:estou|preciso|quero|gostaria|gostaríamos)|preciso|quero|gostaria|estou|estamos|temos|busco|procuro|sobre|para|pra|com|em|no|na)\b|$)/i,
  );
  if (!match) return null;
  const candidate = match[1].trim().replace(/[-–—]+$/, "").trim();
  const norm = normalizeTriageText(candidate);
  if (!norm || norm.length < 2) return null;
  if (EXPLICIT_COMPANY_SELF_DECLARATION_STOP.test(norm)) return null;
  if (!isValidKnownCompanyName(candidate)) return null;
  return candidate;
}

const CORPORATE_NAME_MARKER_PATTERN =
  /\b(?:ltda|eireli|me|epp|s\/a|s\.a\.|sa|industria|comercio|distribuidora|alimentos|embalagens|produtos|servicos|solucoes|equipamentos|maquinas|metalurgica|plasticos|quimica|farmaceutica|cosmeticos|frigorifico|laticinios|supermercado|atacadista|atacado|importacao|exportacao|engenharia|tecnologia|automacao|grupo|holding|coop|cooperativa|fazenda|agro|agropecuaria|padaria|panificadora|confeitaria|sorveteria|acaiteria|lavanderia|hotel|restaurante|clinica|hospital|laboratorio|oficina|assistencia)\b/i;

const STATUS_MOTTO_COMPANY_OR_NAME_PATTERN =
  /\b(?:deus\s+no\s+controle|fe\s+em\s+deus|jesus\s+e\s+fiel|so\s+deus|abencoad[oa]\s+por\s+deus|gratidao\s+a\s+deus|bom\s+dia|boa\s+tarde|boa\s+noite)\b/i;

export function isValidKnownCompanyName(value?: string | null): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 2) return false;
  // Nunca vazar prefixos internos de título de card ("FAGNER | ...", "VALENTINA | ...") como razão social.
  if (INTERNAL_DEAL_TITLE_PREFIX_PATTERN.test(trimmed)) return false;
  // Apelidos de perfil WhatsApp com emojis (ex.: "DEUS NO CONTROLE 😎") nunca são razão social.
  if (/\p{Extended_Pictographic}/u.test(trimmed)) return false;
  const normalized = normalizeTriageText(trimmed);
  if (!normalized) return false;
  if (
    /^(?:aguardando.*|nao informado|nao informada|pessoa fisica.*|vinculado ao cadastro|mantem.*|n\/a|nenhum|nenhuma|cliente|visitante|sem empresa|particular|autonomo|nao tenho|formulario contato|lead sem cadastro)$/i.test(
      normalized,
    )
  ) {
    return false;
  }
  if (!CORPORATE_NAME_MARKER_PATTERN.test(normalized) && STATUS_MOTTO_COMPANY_OR_NAME_PATTERN.test(normalized)) {
    return false;
  }
  const digitsOnly = trimmed.replace(/\D/g, "");
  if (digitsOnly.length >= 8 && digitsOnly.length === trimmed.replace(/[\s.()/+-]/g, "").length) {
    return false;
  }
  return true;
}

export function looksLikePersonalNameUsedAsCompany(
  companyName?: string | null,
  contactName?: string | null,
): boolean {
  if (!companyName || !contactName) return false;
  const normCompany = normalizeTriageText(companyName);
  const normContact = normalizeTriageText(contactName);
  if (!normCompany || !normContact) return false;
  if (CORPORATE_NAME_MARKER_PATTERN.test(normCompany)) return false;
  if (/^\d{2}\.\d{3}\.\d{3}\b/.test(companyName.trim())) return false; // MEI com CNPJ no nome
  if (normCompany === normContact) return true;
  // Detecta primeiro nome ou subconjunto estrito de tokens do nome pessoal do contato
  // (ex.: companyName="Alvaro", contactName="Alvaro S Neto" -> true;
  //  mas companyName="Danilo Geladinhos", contactName="Danilo" -> false pois "geladinhos" não está em contactName)
  const companyTokens = normCompany.split(/\s+/).filter((t) => t.length >= 2);
  const contactTokens = normContact.split(/\s+/).filter((t) => t.length >= 2);
  if (companyTokens.length > 0 && contactTokens.length > 0 && companyTokens.length <= contactTokens.length) {
    if (companyTokens.every((tok) => contactTokens.includes(tok))) {
      return true;
    }
  }
  return false;
}

export function isValidKnownContactName(value?: string | null): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 2) return false;
  if (/\p{Extended_Pictographic}/u.test(trimmed)) return false;
  if (INTERNAL_DEAL_TITLE_PREFIX_PATTERN.test(trimmed)) return false;
  const normalized = normalizeTriageText(trimmed);
  if (
    !normalized ||
    /^(?:cliente|visitante|lead|contato|whatsapp|sem nome|nao informado|aguardando.*)$/i.test(
      normalized,
    )
  ) {
    return false;
  }
  if (/^\+?\d[\d\s().-]{6,}$/.test(trimmed)) return false;
  // Evita propagar etiquetas sujas de agenda/CRM ("Sergio - 0022085 - PEÇAS - KLF", "Daniela - Audaxco 0023660")
  if (/\b0\d{4,}\b|\b\d{5,}\b/.test(trimmed)) return false;
  if ((trimmed.match(/\s+[-–—|]\s+/g) || []).length >= 2) return false;
  if (
    /\s[-–—|]\s*(?:pecas|maquinas|suporte|vendas|pos[\s-]?venda|venda\s+site|financeiro|personnalite|personalite|sdr|compras)\b/i.test(
      normalized,
    )
  ) {
    return false;
  }
  return true;
}

export function didBotAskCompanyConfirmation(
  botMessages: readonly string[],
  companyName: string,
): boolean {
  if (!Array.isArray(botMessages) || botMessages.length === 0) return false;
  const normCompany = normalizeTriageText(companyName);
  const companyTokens = normCompany
    .split(" ")
    .filter((token) => token.length >= 3 && !/^(?:ltda|eireli|me|epp|s\/a|sa|comercio|industria)$/.test(token));
  const primaryToken = companyTokens[0] || normCompany;

  return botMessages.some((msg) => {
    const normMsg = normalizeTriageText(msg || "");
    if (!normMsg) return false;
    const mentionsCompanyPhrase =
      /\b(?:sua empresa e a|continua sendo da empresa|voce fala da empresa|ainda e da empresa|empresa cadastrada e|vinculad[oa] a empresa|fala pela empresa)\b/.test(
        normMsg,
      );
    const mentionsCompanyName = Boolean(primaryToken && normMsg.includes(primaryToken));
    const hasConfirmationCue =
      (msg || "").includes("?") ||
      /\b(?:certo|correto|isso mesmo|confirma|pode confirmar)\b/.test(normMsg);
    return (mentionsCompanyPhrase || mentionsCompanyName) && hasConfirmationCue;
  });
}

export function evaluateKnownCompanyConfirmation(params: {
  clientText: string;
  recentBotMessages?: readonly string[];
  knownClient: KnownClientProfile | null | undefined;
  currentData?: CollectedFields | null;
}): "confirmed" | "rejected" | "pending" {
  const { knownClient, currentData } = params;
  if (!knownClient || !isValidKnownCompanyName(knownClient.companyName)) {
    return "pending";
  }

  if (
    currentData?._KNOWN_COMPANY_CONFIRMED?.status === "filled" &&
    Boolean(collectedValue(currentData, "EMPRESA"))
  ) {
    return "confirmed";
  }

  const text = normalizeTriageText(params.clientText || "");
  if (!text) return "pending";

  const botAsked = didBotAskCompanyConfirmation(
    params.recentBotMessages || [],
    knownClient.companyName,
  );

  const explicitCompanyRejection =
    /\b(?:nao e essa empresa|outra empresa|mudou de empresa|mudei de empresa|nao sou mais da|nao trabalho mais na|empresa errada)\b/.test(
      text,
    );
  if (explicitCompanyRejection) return "rejected";

  // W12 / C-6 (caso Teppey): cliente declarou explicitamente outra empresa no turno atual
  // ("falo da Frescatto") sem sobreposição com o cadastro histórico ("FRIGORIFICO JAHU LTDA").
  const declaredCompanyInTurn = extractExplicitDeclaredCompanyInText(params.clientText);
  if (declaredCompanyInTurn && !doesExtractedCompanyMatchKnownClient(declaredCompanyInTurn, knownClient)) {
    return "rejected";
  }

  if (botAsked) {
    const startsWithNo =
      /^(?:nao|não|negativo|errado|incorreto|opa nao|na verdade nao)\b/.test(text) &&
      !/\b(?:nao tenho duvida|nao precisa mudar)\b/.test(text);
    if (startsWithNo) return "rejected";

    const isAffirmative =
      /^(?:sim|isso|isso mesmo|certo|correto|exato|exatamente|positivo|confirmo|confirmado|essa mesma|esse mesmo|aquela mesma|aquele mesmo|sou sim|e sim|é sim|uhum|aham|ok|perfeito|pode prosseguir|prossegue|claro|com certeza)\b/.test(
        text,
      ) ||
      /\b(?:sim senhor|isso mesmo|esta correto|esta certo|e essa mesma|e esse mesmo|e aquela mesma|e aquele mesmo|e a mesma|e o mesmo|sou dessa empresa|pode seguir|pode prosseguir)\b/.test(
        text,
      );
    if (isAffirmative) return "confirmed";
  }

  const normCompany = normalizeTriageText(knownClient.companyName);
  const companyStopwords =
    /^(?:ltda|eireli|me|epp|s\/a|sa|comercio|industria|servicos|produtos|distribuidora|solucoes|grupo|holding|de|da|do|das|dos|e)$/;
  const significantTokens = normCompany
    .split(" ")
    .filter((w) => w.length >= 3 && !companyStopwords.test(w))
    .slice(0, 2);
  const escapeRegexToken = (token: string) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentionsKnownToken = significantTokens.some((tok) =>
    new RegExp(`\\b${escapeRegexToken(tok)}\\b`).test(text),
  );
  const hasCompanyConfirmCue =
    /\b(?:sim|isso|certo|correto|sou d[aoe]|falo d[aoe]|trabalho n[ao]|somos d[ao]|represento [ao]|aqui e d[ao]|minha empresa|nossa empresa|meu cnpj|nosso cnpj|ja tem meu cnpj|esse mesmo|essa mesma|aquele mesmo|aquela mesma|a mesma|o mesmo)\b/.test(
      text,
    ) ||
    (significantTokens.length > 0 &&
      new RegExp(`\\be\\s+(?:a\\s+|o\\s+)?${escapeRegexToken(significantTokens[0])}\\b`).test(
        text,
      ));
  if (
    mentionsKnownToken &&
    hasCompanyConfirmCue &&
    !/\b(?:nao sou|nao e|outra empresa|empresa errada)\b/.test(text)
  ) {
    return "confirmed";
  }

  return "pending";
}

/**
 * Verifica se o nome da empresa extraído pelo LLM corresponde à empresa já cadastrada
 * para o telefone/contato — proteção em profundidade para garantir que `_KNOWN_COMPANY_CONFIRMED`
 * e o CNPJ/CPF cadastrados sejam vinculados mesmo diante de confirmações informais/retratações.
 */
export function doesExtractedCompanyMatchKnownClient(
  extractedCompany?: string | null,
  knownClient?: KnownClientProfile | null,
): boolean {
  if (!extractedCompany || !knownClient || !isValidKnownCompanyName(knownClient.companyName)) {
    return false;
  }
  const normExt = normalizeTriageText(extractedCompany);
  const normKnown = normalizeTriageText(knownClient.companyName);
  if (!normExt || !normKnown) return false;
  if (normExt === normKnown) return true;
  const stop =
    /^(?:ltda|eireli|me|epp|s\/a|sa|comercio|industria|servicos|produtos|distribuidora|solucoes|grupo|holding|de|da|do|das|dos|e)$/;
  const extTokens = normExt.split(" ").filter((t) => t.length >= 3 && !stop.test(t));
  const knownTokens = normKnown.split(" ").filter((t) => t.length >= 3 && !stop.test(t));
  if (extTokens.length === 0 || knownTokens.length === 0) return false;
  const overlap = extTokens.filter((t) => knownTokens.includes(t));
  return overlap.length >= Math.min(2, knownTokens.length);
}

export function applyKnownClientConfirmationToData(
  data: CollectedFields,
  knownClient: KnownClientProfile,
  options?: { fillNameIfEmpty?: boolean },
): CollectedFields {
  const next: CollectedFields = { ...data };
  const cleanCompany = sanitizeKnownCompanyName(knownClient.companyName);
  if (isValidKnownCompanyName(cleanCompany)) {
    next.EMPRESA = {
      value: cleanCompany,
      status: "filled",
    };
    next._KNOWN_COMPANY_CONFIRMED = {
      value: "true",
      status: "filled",
    };
  }

  const existingDoc = collectedValue(next, "CNPJ OU CPF", "CNPJ", "CPF");
  if (!existingDoc && knownClient.document && knownClient.document.trim()) {
    next["CNPJ OU CPF"] = {
      value: knownClient.document.trim(),
      status: "filled",
    };
  }

  if (options?.fillNameIfEmpty !== false) {
    const existingName = collectedValue(next, "NOME COMPLETO");
    if (!existingName && isValidKnownContactName(knownClient.contactName)) {
      next["NOME COMPLETO"] = {
        value: knownClient.contactName!.trim(),
        status: "filled",
      };
    }
  }

  return next;
}

export interface ValidatedCnpjPayload {
  valid: boolean;
  cnpjFormatted?: string | null;
  razaoSocial?: string | null;
  details?: {
    razaoSocial?: string | null;
    nomeFantasia?: string | null;
    capitalSocial?: string | null;
    porte?: string | null;
    cnaePrincipal?: string | null;
  } | null;
}

/**
 * Persiste deterministicamente em `collectedData` um CNPJ matematicamente válido
 * enviado pelo cliente no lote (e sua razão social da Receita Federal), garantindo que
 * short-circuits do turno (ex.: consulta direta VTEX de preço/frete) ou omissão do LLM
 * nunca deixem `contacts.document`/`_RECEITA_FEDERAL` dessincronizados de `missingFields`.
 */
export function applyValidatedCnpjToCollectedData(
  currentData: CollectedFields,
  cnpjInfo: ValidatedCnpjPayload | null | undefined,
): CollectedFields {
  const next: CollectedFields = { ...currentData };
  if (!cnpjInfo?.valid) return next;

  const formattedDoc = String(cnpjInfo.cnpjFormatted || "").trim();
  if (formattedDoc && isValidTriageDocument(formattedDoc)) {
    next["CNPJ OU CPF"] = {
      value: formattedDoc,
      status: "filled",
    };
  }

  const rawRazao = String(cnpjInfo.razaoSocial || cnpjInfo.details?.razaoSocial || "").trim();
  const razao = sanitizeKnownCompanyName(rawRazao);
  const existingCompany = String(next["EMPRESA"]?.value || "").trim();
  const hasRealCompany =
    Boolean(existingCompany) &&
    !existingCompany.toLowerCase().includes("aguardando") &&
    !existingCompany.toLowerCase().includes("não informado") &&
    !existingCompany.toLowerCase().includes("nao informado") &&
    isValidKnownCompanyName(existingCompany);

  if (razao && !hasRealCompany && isValidKnownCompanyName(razao)) {
    next["EMPRESA"] = {
      value: razao,
      status: "filled",
    };
  }

  return next;
}

export function buildKnownClientPromptDirective(params: {
  knownClient: KnownClientProfile | null | undefined;
  confirmationStatus: "confirmed" | "rejected" | "pending";
  currentData: CollectedFields;
  subflow?: string | null;
  funnelStage?: string | null;
  targetFunnel?: string | null;
}): string {
  const { knownClient, confirmationStatus, currentData } = params;
  if (!knownClient || !isValidKnownCompanyName(knownClient.companyName)) {
    return "";
  }
  // Evita perguntar "Sua empresa é a Valdônio/André Silva/Marcos Rogério, certo?" quando o cadastro
  // salvou apenas o próprio nome pessoal do contato no campo de empresa sem marcador empresarial
  // (inclusive quando o documento salvo é apenas CPF de 11 dígitos e não um CNPJ de 14 dígitos).
  const docDigits = String(knownClient.document || "").replace(/\D/g, "");
  const hasCnpjDocument = docDigits.length === 14;
  const personalNameAsCompany = looksLikePersonalNameUsedAsCompany(
    knownClient.companyName,
    knownClient.contactName,
  );
  if (confirmationStatus === "pending" && !hasCnpjDocument && personalNameAsCompany) {
    return "";
  }

  const companyName = sanitizeKnownCompanyName(knownClient.companyName) || knownClient.companyName.trim();
  const docInfo = knownClient.document ? ` (CNPJ/CPF registrado: ${knownClient.document})` : "";
  const prevContext =
    knownClient.lastSector || knownClient.lastInterest
      ? ` Último atendimento registrado: ${[knownClient.lastSector, knownClient.lastInterest].filter(Boolean).join(" — ")}.`
      : "";

  if (confirmationStatus === "rejected") {
    return `\n\n[SISTEMA - VÍNCULO DE EMPRESA ANTERIOR RECUSADO PELO CLIENTE]: O telefone tinha vínculo anterior com "${companyName}", mas o cliente informou que NÃO fala por essa empresa. Caso o setor exija documento, solicite diretamente o CNPJ ou CPF atual (NUNCA peça "o nome da empresa ou o CNPJ", pois precisamos do número do CNPJ/CPF para o cadastro).`;
  }

  const alreadyConfirmed =
    confirmationStatus === "confirmed" ||
    currentData._KNOWN_COMPANY_CONFIRMED?.status === "filled" ||
    isValidTriageDocument(collectedValue(currentData, "CNPJ OU CPF", "CNPJ", "CPF"));

  if (alreadyConfirmed) {
    return `\n\n[SISTEMA - EMPRESA DO CLIENTE JÁ CONFIRMADA E VINCULADA]: Empresa confirmada: "${companyName}"${docInfo}.${prevContext}
REGRA ABSOLUTA: NÃO pergunte o CNPJ/CPF nem o nome da empresa novamente! Considere os campos "EMPRESA" ("${companyName}") e "CNPJ OU CPF" ("${knownClient.document || "Vinculado ao cadastro"}") como 100% preenchidos e validados. Ao citar a empresa na conversa ou em extractedData["EMPRESA"], use APENAS o nome limpo "${companyName}" (NUNCA concatene "+ CNPJ" ou códigos internos). Prossiga imediatamente apenas com as perguntas restantes do setor (ou conclua a triagem se os demais campos do setor já foram respondidos).`;
  }

  const effectiveSubflow = resolveEffectiveIndustrialSubflow({
    subflow: params.subflow,
    funnelStage: params.funnelStage,
    targetFunnel: params.targetFunnel,
    collectedData: currentData,
    company: companyName,
    document: knownClient.document,
  });
  const policyFields = effectiveSubflow
    ? new Set<RequiredField>(INDUSTRIAL_ROUTES[effectiveSubflow].fields as readonly RequiredField[])
    : null;
  const requiresDocument = !policyFields || policyFields.has("document");

  if (!requiresDocument) {
    return `\n\n[SISTEMA - CLIENTE JÁ CADASTRADO NA BASE]: Este número pertence a um cliente recorrente da empresa "${companyName}"${docInfo}.${prevContext} Como o setor atual não exige CNPJ, não peça CNPJ; mantenha a cordialidade e colete apenas nome e solicitação do setor. Ao citar a empresa, use APENAS o nome limpo "${companyName}" (nunca concatene "+ CNPJ").`;
  }

  if (personalNameAsCompany) {
    return `\n\n[SISTEMA - CLIENTE JÁ CADASTRADO NA BASE EM NOME PESSOAL (NÃO DIZER "SUA EMPRESA É A ${companyName}")]: Este número de telefone já possui cadastro vinculado ao nome pessoal "${companyName}"${docInfo}.${prevContext}
REGRA OBRIGATÓRIA:
1. NUNCA pergunte "Sua empresa é a ${companyName}, certo?" (pois "${companyName}" é o nome pessoal do cliente, não um nome empresarial!).
2. Em vez disso, confirme o cadastro de forma natural perguntando: "Vi aqui que já temos um cadastro no seu nome (${companyName}), continuamos por esse mesmo cadastro, certo?" — ou, se precisar do CNPJ da empresa atual, peça diretamente o CNPJ.
3. Assim que o cliente confirmar, prossiga imediatamente com o atendimento.`;
  }

  return `\n\n[SISTEMA - CLIENTE JÁ CADASTRADO NA BASE (NÃO PEDIR CNPJ)]: Este número de telefone já existe em nosso banco de dados vinculado à empresa "${companyName}"${docInfo}.${prevContext}
REGRA OBRIGATÓRIA DE CONFIRMAÇÃO RÁPIDA:
1. Você NÃO precisa pedir o CNPJ para este cliente!
2. Em vez de pedir o CNPJ, apenas confirme a empresa dizendo exatamente: "Sua empresa é a ${companyName}, certo?" (NUNCA acrescente "+ CNPJ" ou números ao nome da empresa nem na fala nem em extractedData["EMPRESA"]!).
3. Assim que o cliente responder "sim" (ou confirmar), prossiga imediatamente com o atendimento sem pedir CNPJ!`;
}
