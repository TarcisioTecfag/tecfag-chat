export interface EnrichableCatalogEntry {
  id: string;
  name: string;
  sku?: string;
  code?: string;
  line?: string;
  production?: string;
  description?: string;
  aliases?: string[];
  active?: boolean;
}

export interface CrmProductCatalogRow {
  name: string;
  sku?: string | null;
  description?: string | null;
  category?: string | null;
  isActive?: boolean | null;
}

function normalizeLookupKey(raw?: string | null): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

const GENERIC_CATEGORY_LEAD_NOUN_RE =
  /^(?:maquinas?|equipamentos?|linhas?|conjuntos?|sistemas?|seladoras?|selador(?:es)?|envasadoras?|envazadoras?|empacotadoras?|embaladoras?|dosadoras?|dosador(?:es)?|enchedoras?|rotuladoras?|rotulador(?:es)?|etiquetadoras?|datador(?:es|as)?|codificador(?:es|as)?|esteiras?|rosqueadeiras?|rosqueadoras?|tampadoras?|recravadeiras?|tune(?:l|is)|arqueadoras?|arqueador(?:es)?|cintadoras?|fechadoras?|montadoras?|armadoras?|formadoras?|encaixotadoras?|enfardadoras?|encartuchadeiras?|envolvedoras?|envolvedor(?:es)?|paletizador(?:es|as)?|robos?|cortadoras?|dispensador(?:es)?|misturador(?:es|as)?|batedeiras?|masseiras?|moinhos?|polidoras?|extrusoras?|laminadoras?|fornos?|cobrideiras?|cobridoras?|drageadoras?|drageador(?:es)?|drageadeiras?|revestidoras?|prensas?|prensadoras?|compressoras?|granulador(?:es)?|peneiras?|peneiradoras?|encapsuladoras?|contadoras?|termoformadoras?|blister(?:s|eiras?)?|flow|insersoras?|insersor(?:es)?|inspecionadoras?|aplicadoras?|grampeador(?:es|as)?|chillers?|mesas?|tanques?|desempoeirador(?:es)?|alimentador(?:es)?|elevador(?:es)?|checkweighers?|detector(?:es)?|termoencolhive(?:l|is)|lavadoras?|secadoras?|esterilizador(?:es|as)?|frasqueiras?|descarregador(?:es)?|acumulador(?:es|as)?|posicionador(?:es|as)?|orientador(?:es)?|enroladoras?|bobinadoras?|desbobinadoras?)\b/i;

const MEASUREMENT_OR_SPEC_TOKEN_RE =
  /^\d+(?:[.,]\d+)?(?:mm|cm|m|ml|l|g|kg|v|w|hz|kw|bar|rpm|pcs?|un|h|min|seg|s)$/i;

/**
 * Identifica se um texto contém um código alfanumérico real de modelo (ex.: `FL2000B`, `DGYF-500A`,
 * `PH29`, `TC-20`, `BS-20`, `HW450`), ignorando medidas/especificações como `50cm`, `500ml` ou `220V`.
 */
export function hasExplicitCatalogModelToken(raw?: string | null): boolean {
  const clean = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  if (!clean) return false;
  const tokens = clean.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  for (const token of tokens) {
    if (!/[a-zA-Z]/.test(token) || !/\d/.test(token)) continue;
    if (MEASUREMENT_OR_SPEC_TOKEN_RE.test(token)) continue;
    if (token.length >= 3) return true;
  }
  return /\b[a-zA-Z]{1,6}\s*[-/]\s*\d{2,5}[a-zA-Z0-9]*\b/.test(clean);
}

/**
 * Retorna true quando o termo representa uma descrição genérica de categoria de máquina
 * (ex.: "Seladora de Indução", "Túnel de Encolhimento", "Rotuladora Semiautomática",
 * "Misturador Ribbon Blender") em vez de uma marca/linha comercial própria (ex.: "Flavor Line",
 * "Biocup", "Performance PH29").
 */
export function isGenericCatalogCategoryPhrase(raw?: string | null): boolean {
  const normalized = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s/+]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return false;
  return GENERIC_CATEGORY_LEAD_NOUN_RE.test(normalized);
}

export function extractCommercialBrandLead(productName: string): string | null {
  const trimmed = String(productName || "").trim();
  if (!trimmed) return null;
  const dashMatch = trimmed.match(/^([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s/+]{2,42}?)\s*[-–—]\s+/);
  if (dashMatch && dashMatch[1]) {
    const candidate = dashMatch[1].trim();
    if (candidate.length >= 4 && !isGenericCatalogCategoryPhrase(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Hidrata metadados faltantes (`description` vazia e `aliases` comerciais) do catálogo industrial
 * a partir dos produtos ativos do CRM (`crm_products`, já filtrado por `tenantId`) e, opcionalmente,
 * de um catálogo padrão de referência.
 *
 * Regras de segurança:
 * - Nunca reativa itens com `active === false`.
 * - Nunca sobrescreve descrições customizadas já preenchidas (>= 30 chars) no catálogo do tenant.
 * - Preserva todos os aliases já existentes, apenas acrescentando nomes comerciais novos sem duplicar.
 */
export function enrichCatalogEntriesWithCrmProducts<T extends EnrichableCatalogEntry>(
  catalog: readonly T[],
  crmProductsRows: readonly CrmProductCatalogRow[],
  fallbackCatalog?: readonly EnrichableCatalogEntry[],
): T[] {
  if (!Array.isArray(catalog) || catalog.length === 0) return [];

  const crmByKey = new Map<string, CrmProductCatalogRow>();
  for (const row of crmProductsRows || []) {
    if (!row || row.isActive === false) continue;
    const skuKey = normalizeLookupKey(row.sku);
    if (skuKey.length >= 3 && !crmByKey.has(skuKey)) {
      crmByKey.set(skuKey, row);
    }
  }

  const fallbackByCode = new Map<string, EnrichableCatalogEntry>();
  for (const fb of fallbackCatalog || []) {
    if (!fb) continue;
    const codeKey = normalizeLookupKey(fb.code);
    if (codeKey.length >= 4 && !fallbackByCode.has(codeKey)) {
      fallbackByCode.set(codeKey, fb);
    }
  }

  return catalog.map((item) => {
    if (!item || item.active === false) return item;

    const codeKey = normalizeLookupKey(item.code);
    const skuKey = normalizeLookupKey(item.sku);
    const crmMatch =
      (codeKey ? crmByKey.get(codeKey) : undefined) || (skuKey ? crmByKey.get(skuKey) : undefined);
    const fbMatch = codeKey ? fallbackByCode.get(codeKey) : undefined;

    if (!crmMatch && !fbMatch) return item;

    const currentDesc = String(item.description || "").trim();
    let nextDesc = currentDesc;
    if (currentDesc.length < 30) {
      const crmDesc = String(crmMatch?.description || "")
        .replace(/\s+/g, " ")
        .trim();
      const fbDesc = String(fbMatch?.description || "")
        .replace(/\s+/g, " ")
        .trim();
      const candidateDesc = crmDesc.length >= 30 ? crmDesc : fbDesc.length >= 30 ? fbDesc : "";
      if (candidateDesc) {
        nextDesc = candidateDesc.slice(0, 1400);
      }
    }

    const existingAliases = Array.isArray(item.aliases) ? item.aliases.filter(Boolean) : [];
    const seenAliasNorm = new Set<string>([
      normalizeLookupKey(item.name),
      ...existingAliases.map((a) => normalizeLookupKey(a)),
    ]);
    const extraAliases: string[] = [];

    const pushAlias = (raw?: string | null) => {
      const val = String(raw || "").trim();
      if (val.length < 3 || val.length > 200) return;
      const key = normalizeLookupKey(val);
      if (!key || seenAliasNorm.has(key)) return;
      seenAliasNorm.add(key);
      extraAliases.push(val);
    };

    if (crmMatch?.name) {
      pushAlias(crmMatch.name);
      pushAlias(extractCommercialBrandLead(crmMatch.name));
    }
    if (Array.isArray(fbMatch?.aliases)) {
      for (const alias of fbMatch.aliases) {
        pushAlias(alias);
      }
    }

    if (nextDesc === currentDesc && extraAliases.length === 0) {
      return item;
    }

    return {
      ...item,
      description: nextDesc,
      aliases: [...existingAliases, ...extraAliases].slice(0, 30),
    };
  });
}

/**
 * Grupos bidirecionais de sinônimos comerciais/populares do portfólio industrial.
 * Resolve divergências lexicais comuns entre a fala do cliente e o nome técnico do catálogo
 * (ex.: "bolacha" → "biscoito", "pingadeira" → "extrusora/dosadora", "gummy" → "goma").
 */
export const INDUSTRIAL_CATALOG_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ["bolacha", "bolachas", "biscoito", "biscoitos", "cookie", "cookies", "sequilho", "sequilhos"],
  ["pingadeira", "extrusora", "extrusoras", "formadora"],
  ["gummy", "gummies", "goma", "gomas"],
  ["barrinha", "barrinhas", "barra", "barras"],
  ["comprimido", "comprimidos", "pastilha", "pastilhas", "tablete", "tabletes"],
  ["batedeira", "masseira", "misturador", "misturadora"],
  ["cobridora", "cobrideira"],
  ["drageador", "drageadora", "drageadeira", "revestidora"],
  ["bisnaga", "bisnagas", "bisnagueira", "bisnagueiras", "tubo", "tubos"],
  ["peneira", "peneiras", "peneiradora", "peneirador", "vibratoria", "classificadora"],
];

const SYNONYM_LOOKUP = (() => {
  const map = new Map<string, readonly string[]>();
  for (const group of INDUSTRIAL_CATALOG_SYNONYM_GROUPS) {
    for (const term of group) {
      map.set(term, group);
    }
  }
  return map;
})();

/**
 * Expande termos normalizados com seus sinônimos de domínio sem alterar termos fora do mapa.
 */
export function expandIndustrialSynonymTerms(terms: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const raw of terms) {
    const term = String(raw || "")
      .trim()
      .toLowerCase();
    if (!term) continue;
    expanded.add(term);
    const group = SYNONYM_LOOKUP.get(term);
    if (group) {
      for (const syn of group) expanded.add(syn);
    }
  }
  return Array.from(expanded);
}

const MANUFACTURING_QUERY_INTENT_RE =
  /\b(?:fabricar|fabricacao|produzir\s+(?:a\s+)?massa|dar\s+forma|moldar|modelar|extrusar|extrusora|laminar|laminadora|assar|forno|misturar\s+(?:a\s+)?massa|misturador|batedeira|masseira|pingadeira|formadora|dragear|prensar)\b/;

const MANUFACTURING_CATALOG_ITEM_RE =
  /\b(?:fabricacao|fabr\.?|extrusor\w*|formador\w*|laminador\w*|misturador\w*|forno|prensa|drageador\w*|revestidor\w*|cobrideir\w*|cobridor\w*|molde|granulador\w*|compressora|flavor\s+(?:plus\s+)?line|max\s+sensation)\b/;

export function hasManufacturingProcessingIntent(normalizedQuery: string): boolean {
  if (!normalizedQuery) return false;
  return MANUFACTURING_QUERY_INTENT_RE.test(normalizedQuery);
}

export function isManufacturingProcessingCatalogItem(item: {
  name?: string;
  description?: string;
  aliases?: readonly string[];
}): boolean {
  const combined = `${item.name || ""} ${(item.aliases || []).join(" ")} ${item.description || ""}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return MANUFACTURING_CATALOG_ITEM_RE.test(combined);
}
