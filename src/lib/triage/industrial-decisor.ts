import { z } from "zod";
import {
  normalizeTriageText,
  resolveIndustrialRoute,
  type IndustrialRoute,
} from "./industrial-policy.ts";
import type { IndustrialMachine, IndustrialSettings } from "./industrial-settings.ts";
import {
  expandIndustrialSynonymTerms,
  hasExplicitCatalogModelToken,
  hasManufacturingProcessingIntent,
  isGenericCatalogCategoryPhrase,
  isManufacturingProcessingCatalogItem,
} from "./industrial-catalog-enrichment.ts";

export interface MachineDecision {
  status: "confirmed" | "review" | "not_offered";
  machineId: string | null;
  candidateMachineIds?: string[];
  line: IndustrialMachine["line"] | null;
  confidence: number;
  method: "exact_catalog" | "exact_catalog_line" | "vertex_catalog" | "vertex_catalog_line" | "rule";
  reason: string;
  catalogRevision: number;
  catalogFingerprint?: string;
  highCapitalSocialAlert?: boolean;
  capitalSocial?: number;
  lineCorrectedFromCatalog?: boolean;
}
export interface MachineDecisionInput {
  interest: string;
  application: string;
  production: string;
  /** Somente falas do cliente; respostas anteriores do bot não constituem evidência de intenção. */
  customerContext: string;
  capitalSocial?: number;
}
export function parseIndustrialCapital(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const text = value.replace(/R\$|\s/g, "");
  const normalized =
    /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(text) || /^\d+(?:,\d{1,2})?$/.test(text)
      ? text.replaceAll(".", "").replace(",", ".")
      : /^\d+(?:\.\d{1,2})?$/.test(text)
        ? text
        : "";
  return normalized ? Number(normalized) : undefined;
}
const suggestionSchema = z
  .object({
    machineId: z.string().min(1).max(160).nullable(),
    candidateMachineIds: z.array(z.string().min(1).max(160)).max(6).optional(),
    confidence: z.number().finite().min(0).max(1),
    reason: z.string().max(600),
  })
  .strict();

/**
 * Proteção defensiva enquanto o catálogo oficial não passa pela higienização completa:
 * itens etiquetados como PERSONNALITE cujo próprio nome declara máquina Manual, Semiautomática
 * ou de Pedal (ex.: "Seladora em L Manual" BSF-501, "FQS450 - SELADORA L SEMI AUTOMATICA COM TUNEL")
 * são reclassificados defensivamente para SEMI-INDUSTRIAL para evitar falsos Personnalité.
 */
export function resolveEffectiveCatalogLine(machine: IndustrialMachine): {
  line: IndustrialMachine["line"];
  corrected: boolean;
} {
  if (machine.line !== "PERSONNALITE") {
    return { line: machine.line, corrected: false };
  }
  const normName = normalizeTriageText(machine.name || "");
  const normCode = normalizeTriageText(`${machine.code || ""} ${machine.sku || ""} ${machine.name || ""}`);
  const isKnownBenchtopManualModel =
    /\b(?:a\s*-?\s*0?3|dgyf\s*-?\s*500\w*|hp\s*-?\s*351\w*)\b/.test(normCode);
  const isManualOrSemiName =
    (isKnownBenchtopManualModel ||
      /\b(?:manual|semi\s*automatic[ao]|semiautomatic[ao]|de\s+pedal)\b/.test(normName)) &&
    !/\b(?:termoformadora|blister|encapsuladora|prensa|comprimidos|goma|gummy|dragear|drageador\w*|supositorio\w*|biscoito\w*|bolacha\w*|alfajor\w*|extrusor\w*|laminador\w*|cobrideir\w*|forno\s+rotativo|linha\s+semi\s*automatica|envasadora\s+semi\s*automatica\s+(?:para\s+pos|de\s+liquidos\s+para\s+bags|de\s+tintas))\b/.test(
      normName,
    );
  if (isManualOrSemiName) {
    return { line: "SEMI-INDUSTRIAL", corrected: true };
  }
  return { line: machine.line, corrected: false };
}
const categories = [
  "seladora",
  "envasadora",
  "empacotadora",
  "dosadora",
  "enchedora",
  "rotuladora",
  "datador",
  "encapsuladora",
  "contadora",
  "termoformadora",
  "rosqueadeira",
  "arqueadora",
  "cintadora",
  "tunel",
  "fechadora",
  "montadora",
  "encaixotadora",
  "envolvedora",
  "paletizadora",
  "cortadora",
  "dispensador",
  "misturador",
  "moinho",
  "polidora",
  "esteira",
  "extrusora",
  "laminadora",
  "forno",
  "cobrideira",
  "drageadora",
  "prensa",
  "peneira",
];
const STOPWORDS = new Set([
  "para",
  "com",
  "sem",
  "por",
  "uma",
  "uns",
  "umas",
  "dos",
  "das",
  "nos",
  "nas",
  "quero",
  "preciso",
  "procuro",
  "busco",
  "gostaria",
  "orcamento",
  "cotacao",
  "comprar",
  "maquina",
  "maquinas",
  "equipamento",
  "equipamentos",
  "industrial",
  "industriais",
  "unidades",
  "unidade",
  "pacotes",
  "pacote",
  "embalagens",
  "embalagem",
  "dia",
  "hora",
  "minuto",
]);
const normalized = (text: string) =>
  normalizeTriageText(text)
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const termIn = (text: string, term: string) =>
  Boolean(term.trim()) && ` ${normalized(text)} `.includes(` ${normalized(term)} `);
function namedMachineCategories(text: string) {
  const words = normalized(text).split(" ");
  return categories.filter((category) =>
    words.some((word) => word === category || word === `${category}s`),
  );
}
export function machineCategories(text: string) {
  const norm = normalized(text);
  const explicit = namedMachineCategories(text);
  const words = norm.split(" ");
  const isVacuumSealerPhrase =
    words.includes("vacuo") &&
    !words.includes("emulsificador") &&
    !words.includes("forming") &&
    !words.includes("termoformadora") &&
    !words.includes("misturador") &&
    !words.includes("tanque") &&
    !explicit.includes("termoformadora") &&
    !explicit.includes("misturador");
  const synonyms: Record<string, string[]> = {
    seladora: ["selar", "selagem"],
    envasadora: ["envase", "envasar", "envasamento", "envazamento", "envaz", "bisnagueira", "bisnagueiras"],
    empacotadora: isVacuumSealerPhrase
      ? ["empacotar", "empacotamento", "flowpack"]
      : ["empacotar", "empacotamento", "embaladora", "flowpack"],
    dosadora: ["dosar", "dosagem"],
    enchedora: ["encher", "enchimento", "enchim"],
    rotuladora: ["rotular", "rotulagem"],
    datador: ["datar", "datacao", "codificadora", "codificador", "inkjet"],
    rosqueadeira: ["rosquear", "rosqueadora", "tampadora", "recravadeira"],
    termoformadora: ["blister", "termoformagem"],
    arqueadora: ["arquear", "arqueacao", "cintar", "cintadora"],
    cintadora: ["cintar", "arquear", "arqueadora"],
    tunel: ["encolhimento", "shrink"],
    fechadora: ["fechar", "fechamento"],
    montadora: ["montar", "montagem", "armadora"],
    encaixotadora: ["encaixotar", "encaixotamento"],
    envolvedora: ["envolver", "stretch", "estiravel"],
    esteira: ["esteiras", "roletes"],
    extrusora: ["extrusar", "extrusao", "extrusoras", "pingadeira"],
    laminadora: ["laminar", "laminacao", "laminadoras"],
    forno: ["fornos", "assamento"],
    cobrideira: ["cobridora", "cobrideiras", "cobridoras"],
    drageadora: ["dragear", "drageador", "drageadeira", "revestidora"],
    prensa: ["prensas", "compressora"],
    peneira: ["peneiras", "peneiradora", "peneirador", "peneirar"],
  };
  return Array.from(
    new Set([
      ...explicit,
      ...(isVacuumSealerPhrase ? ["seladora"] : []),
      ...Object.entries(synonyms)
        .filter(([, terms]) => terms.some((term) => words.includes(term)))
        .map(([category]) => category),
    ]),
  );
}

/**
 * Detecta quando o cliente descreve uma linha industrial integrada com múltiplos equipamentos
 * (ex.: "envasadora + rotuladora + datador + esteira" ou "2 linhas paralelas com envasadora,
 * rosqueadora, rotuladora e túnel"), que no catálogo individual não correspondem a 1 única máquina
 * mas pertencem claramente à divisão Personnalité.
 */
export function detectIntegratedPersonnaliteLine(
  input: MachineDecisionInput,
  revision: number,
): MachineDecision | null {
  const interestRaw = String(input.interest || "").trim();
  if (!interestRaw) return null;

  // Se o cliente está comparando alternativas ("envasadora ou dosadora", "seladora / empacotadora")
  // sem pista de linha integrada, NÃO é linha multi-máquina.
  const combinedIntegratedText = normalized(
    `${interestRaw} ${input.application} ${input.production} ${input.customerContext}`,
  );
  const hasIntegratedLineCue =
    /\b(?:linhas?\s+(?:completas?|integradas?|paralelas?|automatizadas?|automaticas?|de\s+(?:envase|producao|embalagem|envasamento|fabricacao|processamento))|(?:duas|2|tres|3)\s+linhas?\b|linha\s+industrial|projeto\s+integrado|integrar\s+(?:com|na\s+linha)|conjunto\s+(?:de\s+maquinas|completo|integrado)|equipamentos?\s+em\s+linha|solucao\s+completa\s+(?:de\s+)?(?:embalagem|envase|producao|empacotamento)|(?:seladora\s+automatica\s+em\s+l|selagem\s+lateral\s+continua|seladora\s+lateral\s+continua)|(?:[4-9]|\d{2,})\s*bicos\b)\b/i.test(
      combinedIntegratedText,
    ) ||
    (/\btunel\s+de\s+encolhimento\b/i.test(combinedIntegratedText) &&
      /\b(?:esteiras?|instalacao\s+e\s+treinamento|automatica|continua)\b/i.test(
        combinedIntegratedText,
      ));

  // Não classificar como Personnalité integrada se o cliente explicitamente pediu equipamento manual/bancada simples sem linha
  const explicitManualOnly =
    !hasIntegratedLineCue &&
    /\b(?:manual|de\s+bancada|de\s+mesa|pedal|portatil)\b/i.test(
      normalized(`${interestRaw} ${input.customerContext}`),
    );
  if (explicitManualOnly) return null;

  // Ignora segmentos puramente alternativos ("A ou B") sem adição ("+", "e", ",") quando não há pista de linha integrada
  const looksPureAlternativeChoice =
    !hasIntegratedLineCue &&
    /\bou\b|\//.test(interestRaw) &&
    !/[+,]|\be\b/.test(interestRaw);
  if (looksPureAlternativeChoice) return null;

  const interestCategories = machineCategories(interestRaw);
  const contextCategories = machineCategories(
    `${interestRaw} ${input.application}`,
  );
  const distinctCount = Math.max(interestCategories.length, contextCategories.length);

  if (distinctCount >= 3 || (distinctCount >= 2 && hasIntegratedLineCue)) {
    return {
      status: "confirmed",
      machineId: null,
      line: "PERSONNALITE",
      confidence: 0.95,
      method: "rule",
      reason: "integrated_multi_machine_line",
      catalogRevision: revision,
    };
  }

  return null;
}

const MULTI_FORMAT_TRAY_DEMAND_RE =
  /\b(?:delpak\s*g7v?|bandejas?\s+com\s+divisorias?|multi\s*formatos?|multiformatos?|gabarito\s*d?\d+|troca\s+de\s+gabarito|gabarito\s+intercambiavel|seladora\s+de\s+bandejas?\s+(?:automatica|semi|com\s+vacuo|atmosfera\s+modificada|map))\b/i;

const SINGLE_RING_TRAY_CATALOG_RE =
  /\b(?:corte\s+em\s+anel|sbv\s*210\s*r?)\b/i;

/**
 * Evita falso `catalog_confirmed` vinculando seladoras de bandejas multiformato / com divisórias /
 * gabarito intercambiável (ex.: Delpak G7/G7V, gabarito D120) à seladora manual simples de corte em anel (SBV210R / catalog-951).
 */
export function hasMultiFormatTraySealerConflict(
  input: MachineDecisionInput,
  machine: IndustrialMachine,
): boolean {
  const demandText = normalized(
    `${input.interest} ${input.application} ${input.customerContext}`,
  );
  if (!MULTI_FORMAT_TRAY_DEMAND_RE.test(demandText)) return false;
  const machineText = normalized(
    `${machine.id} ${machine.name} ${machine.code} ${(machine.aliases || []).join(" ")} ${machine.description || ""}`,
  );
  return machine.id === "catalog-951" || SINGLE_RING_TRAY_CATALOG_RE.test(machineText);
}

function parseLocaleDecimalNumber(raw: string): number {
  const s = raw.trim();
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(s)) {
    return Number(s.replaceAll(".", "").replace(",", "."));
  }
  return Number(s.replace(",", "."));
}

/**
 * W11.3 (caso Gabrielly — refil sabonete líquido 500ml a 1L vs ALF100-4B 5/100ML):
 * Extrai volumes individuais de embalagem/frasco/sachê/refil em mL pedidos pelo cliente,
 * ignorando volumes de produção agregada com período (ex.: "5.000 L/dia", "2000 litros por hora").
 */
export function extractRequestedPackagingVolumesMl(rawText: string): number[] {
  const clean = normalizeTriageText(String(rawText || ""));
  if (!clean) return [];
  const results: number[] = [];
  const unitRe =
    /(?:^|[^\d.])(\d+(?:[.,]\d{1,3})?)\s*(ml|mililitros?|litros?|l)\b(?:\s*(?:\/|\bpor\b)\s*(?:dia|hora|horas|h|min|minuto|minutos|mes|semana|turno))?/gi;

  for (const match of clean.matchAll(unitRe)) {
    const full = match[0] || "";
    // Ignora volumes agregados de produtividade com período ("5.000 l/dia", "2000 litros por hora")
    if (/(?:\/|\bpor\b)\s*(?:dia|hora|horas|h|min|minuto|minutos|mes|semana|turno)\b/i.test(full)) {
      continue;
    }
    const rawNum = match[1];
    const unit = (match[2] || "").toLowerCase();
    // Evita confundir a letra "l" isolada de "seladora em l" ou "formato l" sem número válido
    const value = parseLocaleDecimalNumber(rawNum);
    if (!Number.isFinite(value) || value <= 0) continue;
    const ml = unit.startsWith("ml") || unit.startsWith("mililitro") ? value : value * 1000;
    // Filtra valores plausíveis de embalagem unitária (1 ml a 50.000 ml = 50 L)
    if (ml >= 1 && ml <= 50_000) {
      results.push(ml);
    }
  }
  return results;
}

/**
 * W11.3: Extrai a faixa volumétrica (minMl / maxMl) declarada no nome/aliases da máquina
 * (ex.: "ALF100-4B - ENVASADORA AUTOM. 4 BICOS P/ LIQ. 5/100ML" -> { minMl: 5, maxMl: 100 }).
 */
export function extractMachineDosageRangeMl(
  machine: Pick<IndustrialMachine, "name" | "aliases">,
): { minMl: number; maxMl: number } | null {
  const source = normalizeTriageText(
    `${machine.name || ""} ${(machine.aliases || []).join(" ")}`,
  );
  if (!source) return null;

  let bestMin: number | null = null;
  let bestMax: number | null = null;
  const rangeRe =
    /\b(\d+(?:[.,]\d{1,2})?)\s*(?:\/|-|\ba\b)\s*(\d+(?:[.,]\d{1,2})?)\s*(ml|l|litros?)\b/gi;
  for (const match of source.matchAll(rangeRe)) {
    const lo = parseLocaleDecimalNumber(match[1]);
    const hi = parseLocaleDecimalNumber(match[2]);
    const unit = (match[3] || "").toLowerCase();
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= 0 || hi < lo) continue;
    const mult = unit === "ml" ? 1 : 1000;
    const minMl = lo * mult;
    const maxMl = hi * mult;
    if (bestMax === null || maxMl > bestMax) {
      bestMin = minMl;
      bestMax = maxMl;
    }
  }
  if (bestMin !== null && bestMax !== null) {
    return { minMl: bestMin, maxMl: bestMax };
  }
  return null;
}

/**
 * W11.3 (caso Gabrielly): Impede selecionar uma envasadora/dosadora cuja faixa volumétrica máxima
 * seja incompatível com o volume da embalagem solicitada pelo cliente
 * (ex.: cliente pede refil 500ml a 1L -> bloqueia ALF100-4B 5/100ML e ALF500-4B 50/500ML).
 */
export function hasVolumetricRangeConflict(
  input: MachineDecisionInput,
  machine: IndustrialMachine,
): boolean {
  const machineRange = extractMachineDosageRangeMl(machine);
  if (!machineRange) return false;
  const requested = extractRequestedPackagingVolumesMl(
    `${input.interest} ${input.application} ${input.customerContext}`,
  );
  if (!requested.length) return false;
  const requestedMaxMl = Math.max(...requested);
  if (requestedMaxMl > machineRange.maxMl * 1.25) {
    return true;
  }
  if (machineRange.minMl > 0 && requestedMaxMl < machineRange.minMl * 0.5) {
    return true;
  }
  return false;
}

function compatibleAnyCategory(interest: string, machine: IndustrialMachine) {
  const nameAndAliases = `${machine.name} ${(machine.aliases || []).join(" ")}`.trim();
  const literalName = namedMachineCategories(nameAndAliases);
  const fromName = literalName.length ? literalName : machineCategories(nameAndAliases);
  const offered = fromName.length ? fromName : namedMachineCategories(machine.description || "");
  const requested = machineCategories(interest);
  return !requested.length || requested.some((category) => offered.includes(category));
}
export function extractDistinctMachineCategories(text: string): string[] {
  return machineCategories(text);
}
function compatibleCategory(interest: string, machine: IndustrialMachine) {
  const nameAndAliases = `${machine.name} ${(machine.aliases || []).join(" ")}`.trim();
  const literalName = namedMachineCategories(nameAndAliases);
  const fromName = literalName.length ? literalName : machineCategories(nameAndAliases);
  const offered = fromName.length ? fromName : namedMachineCategories(machine.description || "");

  // Quando o interesse traz alternativas separadas por "/" ou "ou" (ex.: "Seladora / Empacotadora automática"),
  // aceita qualquer categoria alternativa compatível em vez de exigir que 1 máquina tenha ambos os nomes.
  const alternativeSegments = String(interest || "")
    .split(/\s*(?:\/|\bou\b)\s*/i)
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (alternativeSegments.length > 1) {
    const segmentCategoryGroups = alternativeSegments
      .map((segment) => machineCategories(segment))
      .filter((cats) => cats.length > 0);
    if (segmentCategoryGroups.length > 0) {
      return segmentCategoryGroups.some((group) =>
        group.every((category) => offered.includes(category)),
      );
    }
  }

  const requested = machineCategories(interest);
  return !requested.length || requested.every((category) => offered.includes(category));
}
function narrowBroadCandidates(
  candidates: IndustrialMachine[],
  input: MachineDecisionInput,
  hasExplicitCategory: boolean,
): IndustrialMachine[] {
  if (candidates.length <= 100) return candidates;
  const queryText = normalized(
    `${input.interest} ${input.application} ${input.production} ${input.customerContext}`,
  );
  const rawQueryTokens = Array.from(
    new Set(
      queryText
        .split(" ")
        .filter((token) => token.length >= 3 && !STOPWORDS.has(token)),
    ),
  );
  const queryTokens = expandIndustrialSynonymTerms(rawQueryTokens);
  const hasManufacturingIntent = hasManufacturingProcessingIntent(queryText);
  const scored = candidates.map((machine, index) => {
    const nameTokens = normalized(
      `${machine.name} ${machine.code} ${machine.sku} ${machine.aliases.join(" ")}`,
    );
    const descTokens = normalized(`${machine.description || ""} ${machine.production || ""}`);
    let score = 0;
    for (const token of queryTokens) {
      if (` ${nameTokens} `.includes(` ${token} `)) score += 4;
      else if (nameTokens.includes(token)) score += 2;
      else if (` ${descTokens} `.includes(` ${token} `)) score += 2;
      else if (descTokens.includes(token)) score += 1;
    }
    if (score > 0 && hasManufacturingIntent && isManufacturingProcessingCatalogItem(machine)) {
      score += 5;
    }
    return { machine, score, index };
  });
  const maxScore = scored.reduce((max, item) => Math.max(max, item.score), 0);
  if (!hasExplicitCategory && maxScore === 0) return [];
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, 100).map((item) => item.machine);
}
export function prepareMachineDecision(
  settings: IndustrialSettings,
  revision: number,
  input: MachineDecisionInput,
) {
  const review = (reason: string): MachineDecision => ({
    status: "review",
    machineId: null,
    line: null,
    confidence: 0,
    method: "rule",
    reason,
    catalogRevision: revision,
  });
  const blockedDecision = detectBlockedMachineFamily(settings, revision, input.interest);
  if (blockedDecision) return { decision: blockedDecision, candidates: [] };
  if (
    /\b(revenda|revender|revendedor\w*|licitacao|licitacoes|edital|editais|pregao|pregoes)\b/.test(
      normalized(input.customerContext),
    )
  )
    return { decision: review("resale_or_tender"), candidates: [] };
  const active = settings.catalog.filter((machine) => machine.active);
  if (!active.length) return { decision: review("catalog_empty"), candidates: [] };
  // W11.3 (caso Leonardo): linha integrada multi-máquina (ex.: seladora automática em L + túnel + esteiras)
  // prevalece sobre exact match parcial de 1 ou 2 componentes avulsos do catálogo.
  const integratedLineDecision = detectIntegratedPersonnaliteLine(input, revision);
  if (integratedLineDecision) {
    return { decision: integratedLineDecision, candidates: [] };
  }
  const exact = active.filter((machine) => {
    const isManufacturingItem = isManufacturingProcessingCatalogItem(machine);
    const eligibleAliases = (machine.aliases || []).filter(
      (alias) =>
        isManufacturingItem ||
        hasExplicitCatalogModelToken(alias) ||
        !isGenericCatalogCategoryPhrase(alias),
    );
    return [machine.code, machine.sku, machine.name, ...eligibleAliases]
      .filter((term) => term.length >= 3)
      .some((term) => {
        const referenceIn = (text: string) =>
          /^\d+$/.test(term)
            ? ["sku", "codigo", "cod", "modelo"].some((prefix) => termIn(text, `${prefix} ${term}`))
            : termIn(text, term);
        return referenceIn(input.interest) && referenceIn(input.customerContext);
      });
  });
  if (exact.length > 1) {
    const compatibleExact = exact.filter((machine) => compatibleCategory(input.interest, machine));
    if (compatibleExact.length > 0) {
      const resolvedExact = compatibleExact.map((machine) => ({
        machine,
        effective: resolveEffectiveCatalogLine(machine),
      }));
      const distinctLines = new Set(resolvedExact.map((item) => item.effective.line));
      const anyOverCapacity = resolvedExact.some((item) =>
        exceedsCatalogCapacity(input.production, item.machine.production),
      );
      if (distinctLines.size === 1 && !anyOverCapacity) {
        const [commonLine] = Array.from(distinctLines);
        const highCapitalSocialAlert =
          commonLine === "SEMI-INDUSTRIAL" && (input.capitalSocial || 0) >= 350_000;
        const decision: MachineDecision = {
          status: "confirmed",
          machineId: null,
          candidateMachineIds: resolvedExact.map((item) => item.machine.id),
          line: commonLine,
          confidence: 0.95,
          method: "exact_catalog_line",
          reason: "catalog_line_confirmed_model_tbd",
          catalogRevision: revision,
          highCapitalSocialAlert,
          ...(highCapitalSocialAlert ? { capitalSocial: input.capitalSocial } : {}),
          ...(resolvedExact.some((item) => item.effective.corrected)
            ? { lineCorrectedFromCatalog: true }
            : {}),
        };
        return {
          decision,
          candidates: [],
        };
      }
    }
    return { decision: review("ambiguous_exact_match"), candidates: [] };
  }
  if (exact.length === 1)
    return {
      decision: confirmMachine(exact[0], revision, input, "exact_catalog", 1),
      candidates: [],
    };
  const requested = machineCategories(input.interest);
  let rawCandidates = active.filter(
    (machine) =>
      (!requested.length || compatibleCategory(input.interest, machine)) &&
      !hasMultiFormatTraySealerConflict(input, machine) &&
      !hasVolumetricRangeConflict(input, machine),
  );
  // Quando o cliente descreve 2+ categorias combinadas (ex.: "Envasadora e rotuladora" ou
  // "Máquina para envasar e selar geladinho" com referência de seladora manual — casos Beto Montenegro e Cleider),
  // nenhuma máquina individual reúne todas as palavras no título. Faz fallback seguro para qualquer
  // uma das categorias solicitadas para o decisor avaliar a linha real (Semi vs Personnalité).
  if (!rawCandidates.length && requested.length >= 2) {
    const hadOnlyMultiFormatTrayConflict = active.some(
      (machine) =>
        compatibleCategory(input.interest, machine) &&
        hasMultiFormatTraySealerConflict(input, machine),
    );
    if (!hadOnlyMultiFormatTrayConflict) {
      rawCandidates = active.filter(
        (machine) =>
          compatibleAnyCategory(input.interest, machine) &&
          !hasMultiFormatTraySealerConflict(input, machine) &&
          !hasVolumetricRangeConflict(input, machine),
      );
    }
  }
  if (!rawCandidates.length) {
    const hadOnlyMultiFormatTrayConflict =
      requested.length > 0 &&
      active.some(
        (machine) =>
          compatibleCategory(input.interest, machine) &&
          hasMultiFormatTraySealerConflict(input, machine),
      );
    const hadOnlyVolumetricConflict =
      requested.length > 0 &&
      active.some(
        (machine) =>
          compatibleCategory(input.interest, machine) &&
          hasVolumetricRangeConflict(input, machine),
      );
    return {
      decision: review(
        hadOnlyMultiFormatTrayConflict
          ? "category_conflict"
          : hadOnlyVolumetricConflict
            ? "capacity_requires_review"
            : "no_category_match",
      ),
      candidates: [],
    };
  }
  const candidates = narrowBroadCandidates(rawCandidates, input, requested.length > 0);
  if (!candidates.length)
    return { decision: review("catalog_search_too_broad"), candidates: [] };
  return { decision: null, candidates };
}
export function detectBlockedMachineFamily(
  settings: IndustrialSettings,
  revision: number,
  interest: string,
): MachineDecision | null {
  const blocked = settings.blockedFamilies.find((family) =>
    family.terms.some((term) => termIn(interest, term)),
  );
  return blocked
    ? {
        status: "not_offered",
        machineId: null,
        line: null,
        confidence: 1,
        method: "rule",
        reason: `blocked_family:${blocked.id}`,
        catalogRevision: revision,
      }
    : null;
}
function confirmMachine(
  machine: IndustrialMachine,
  revision: number,
  input: MachineDecisionInput,
  method: MachineDecision["method"],
  confidence: number,
): MachineDecision {
  const { line: effectiveLine, corrected } = resolveEffectiveCatalogLine(machine);
  let reason = "catalog_confirmed";
  if (!compatibleCategory(input.interest, machine) || hasMultiFormatTraySealerConflict(input, machine)) {
    reason = "category_conflict";
  } else if (
    exceedsCatalogCapacity(input.production, machine.production) ||
    hasVolumetricRangeConflict(input, machine)
  ) {
    reason = "capacity_requires_review";
  }
  // Decisão 3: Capital Social >= R$ 350.000 NÃO derruba mais o destino para Análise e revisão humana;
  // vira alerta informativo no card de Aprovação SDR para o avaliador decidir se sobe para Personnalité.
  const highCapitalSocialAlert =
    effectiveLine === "SEMI-INDUSTRIAL" && (input.capitalSocial || 0) >= 350_000;
  return {
    status: reason === "catalog_confirmed" ? "confirmed" : "review",
    machineId: machine.id,
    line: effectiveLine,
    confidence,
    method,
    reason,
    catalogRevision: revision,
    highCapitalSocialAlert,
    ...(highCapitalSocialAlert ? { capitalSocial: input.capitalSocial } : {}),
    ...(corrected ? { lineCorrectedFromCatalog: true } : {}),
  };
}
/** Compara somente unidade e período compatíveis; não inventa jornada diária nem densidade. */
function exceedsCatalogCapacity(declared: string, catalog: string): boolean {
  const quantity = (raw: string) => {
    const text = raw
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    const match = text.match(
      /(\d+(?:[.,]\d+)*)(?:\s*(?:a|ate|[-–~])\s*(\d+(?:[.,]\d+)*))?\s*(embalagens?|emb|unidades?|unid|un|pecas?|kg|litros?|l)?\s*(?:\/|por\s+)\s*(minutos?|min|horas?|h|dias?|dia)\b/,
    );
    if (!match) return null;
    const value = parseIndustrialCapital(match[2] || match[1]);
    if (value === undefined) return null;
    const unit =
      match[3] === "kg" ? "mass" : /^(l|litro)/.test(match[3] || "") ? "liquid" : "units";
    const period = match[4].startsWith("dia") ? "day" : "hour";
    return { value: value * (match[4].startsWith("min") ? 60 : 1), unit, period };
  };
  const demand = quantity(declared),
    capacity = quantity(catalog);
  return Boolean(
    demand &&
    capacity &&
    demand.unit === capacity.unit &&
    demand.period === capacity.period &&
    demand.value > capacity.value,
  );
}
export function validateMachineSuggestion(
  raw: unknown,
  candidates: IndustrialMachine[],
  revision: number,
  input: MachineDecisionInput,
): MachineDecision {
  const result = suggestionSchema.safeParse(raw);
  if (!result.success) {
    return {
      status: "review",
      machineId: null,
      line: null,
      confidence: 0,
      method: "vertex_catalog",
      reason: "unconfirmed_model_match",
      catalogRevision: revision,
    };
  }

  const machine = result.data.machineId
    ? candidates.find((candidate) => candidate.id === result.data.machineId && candidate.active)
    : null;

  if (machine && result.data.confidence >= 0.95) {
    // A linha e o nome vêm do catálogo do tenant (com proteção defensiva p/ Manual/Semi);
    // o JSON do modelo só sugere um ID.
    return confirmMachine(machine, revision, input, "vertex_catalog", result.data.confidence);
  }

  // Decisão 3: múltiplos modelos compatíveis da MESMA linha no catálogo (sem conflito Semi x Personnalité)
  // já confirmam a LINHA para pré-preencher a Aprovação SDR (mantendo 100% da revisão humana SDR).
  const rawCandidateIds = Array.isArray(result.data.candidateMachineIds)
    ? Array.from(new Set(result.data.candidateMachineIds))
    : [];
  if (rawCandidateIds.length > 0 && result.data.confidence >= 0.85) {
    const matchedCandidates = rawCandidateIds
      .map((id) => candidates.find((candidate) => candidate.id === id && candidate.active))
      .filter((item): item is IndustrialMachine => Boolean(item))
      .filter((item) =>
        compatibleCategory(input.interest, item) ||
        (machineCategories(input.interest).length >= 2 && compatibleAnyCategory(input.interest, item)),
      );

    if (matchedCandidates.length > 0) {
      const resolved = matchedCandidates.map((item) => ({
        machine: item,
        effective: resolveEffectiveCatalogLine(item),
      }));
      const distinctLines = new Set(resolved.map((item) => item.effective.line));
      if (distinctLines.size > 1) {
        return {
          status: "review",
          machineId: null,
          candidateMachineIds: resolved.map((item) => item.machine.id),
          line: null,
          confidence: result.data.confidence,
          method: "vertex_catalog_line",
          reason: "ambiguous_line_conflict",
          catalogRevision: revision,
        };
      }
      const anyOverCapacity = resolved.some((item) =>
        exceedsCatalogCapacity(input.production, item.machine.production),
      );
      if (anyOverCapacity) {
        return {
          status: "review",
          machineId: null,
          candidateMachineIds: resolved.map((item) => item.machine.id),
          line: Array.from(distinctLines)[0],
          confidence: result.data.confidence,
          method: "vertex_catalog_line",
          reason: "capacity_requires_review",
          catalogRevision: revision,
        };
      }
      const [commonLine] = Array.from(distinctLines);
      const highCapitalSocialAlert =
        commonLine === "SEMI-INDUSTRIAL" && (input.capitalSocial || 0) >= 350_000;
      return {
        status: "confirmed",
        machineId: null,
        candidateMachineIds: resolved.map((item) => item.machine.id),
        line: commonLine,
        confidence: result.data.confidence,
        method: "vertex_catalog_line",
        reason: "catalog_line_confirmed_model_tbd",
        catalogRevision: revision,
        highCapitalSocialAlert,
        ...(highCapitalSocialAlert ? { capitalSocial: input.capitalSocial } : {}),
        ...(resolved.some((item) => item.effective.corrected)
          ? { lineCorrectedFromCatalog: true }
          : {}),
      };
    }
  }

  return {
    status: "review",
    machineId: null,
    line: null,
    confidence: 0,
    method: "vertex_catalog",
    reason: "unconfirmed_model_match",
    catalogRevision: revision,
  };
}
export function applyMachineDecision(
  route: IndustrialRoute,
  decision: MachineDecision,
): IndustrialRoute {
  if (!route.subflow || !["MAQUINAS", "PERSONNALITE"].includes(route.subflow)) return route;
  if (decision.status === "not_offered")
    return { ...route, needsReview: true, reason: "specialist_review" };
  if (decision.status !== "confirmed")
    return {
      ...(decision.line && decision.confidence >= 0.95
        ? resolveIndustrialRoute({
            collectedData: {},
            aiSubflow: route.subflow,
            machineEvidence: {
              source: "catalog",
              group: decision.line,
              confidence: decision.confidence,
            },
          })
        : route),
      needsReview: true,
      reason: "classification_pending",
    };
  return resolveIndustrialRoute({
    collectedData: {},
    aiSubflow: route.subflow,
    machineEvidence: { source: "catalog", group: decision.line!, confidence: decision.confidence },
  });
}
export async function decideIndustrialMachine(params: {
  settings: IndustrialSettings;
  revision: number;
  input: MachineDecisionInput;
  suggest: (candidates: IndustrialMachine[]) => Promise<unknown>;
}): Promise<MachineDecision> {
  const prepared = prepareMachineDecision(params.settings, params.revision, params.input);
  if (prepared.decision) return prepared.decision;
  try {
    return validateMachineSuggestion(
      await params.suggest(prepared.candidates),
      prepared.candidates,
      params.revision,
      params.input,
    );
  } catch {
    return {
      status: "review",
      machineId: null,
      line: null,
      confidence: 0,
      method: "vertex_catalog",
      reason: "decisor_unavailable",
      catalogRevision: params.revision,
    };
  }
}
