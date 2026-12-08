/**
 * recurrence-taxonomy.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Taxonomia configurável de Recorrências + Normalização de Máquinas e Peças.
 *
 * - 100% isolado por tenantId.
 * - Bootstrap idempotente das 9 categorias padrão de Pós-Venda / Suporte /
 *   Administrativo / Peças sem sobrescrever customizações do gestor.
 * - Normaliza códigos de máquinas e nomes de peças/insumos para evitar
 *   fragmentação nos gráficos e rankings.
 */

import { and, asc, eq } from "drizzle-orm";
import { db } from "../db";
import { crmProducts, recurrenceCategories } from "../db/schema";
import { TECFAG_DEFAULT_CATALOG } from "./triage/tecfag-default-catalog";

export interface RecurrenceCategorySeed {
  key: string;
  label: string;
  description: string;
  appliesToProfiles: string[];
  color: string;
  sortOrder: number;
}

export const DEFAULT_RECURRENCE_CATEGORIES: RecurrenceCategorySeed[] = [
  {
    key: "defeito_tecnico",
    label: "Defeito / Manutenção Técnica",
    description:
      "Falha mecânica, elétrica, aquecimento, vazamento, erro de funcionamento ou necessidade de reparo em máquina/equipamento.",
    appliesToProfiles: ["pos_venda", "pecas", "geral"],
    color: "#dc2626",
    sortOrder: 10,
  },
  {
    key: "duvida_operacao",
    label: "Dúvida de Operação / Regulagem",
    description:
      "Configuração de parâmetros, ajuste de temperatura/tempo/peso, manual de uso ou orientação operacional.",
    appliesToProfiles: ["pos_venda", "geral"],
    color: "#2563eb",
    sortOrder: 20,
  },
  {
    key: "entrega_rastreio",
    label: "Entrega / Rastreio / Atraso",
    description:
      "Status de despacho, código de rastreio, atraso de transportadora, previsão de chegada ou avaria no transporte.",
    appliesToProfiles: ["pos_venda", "pecas", "geral"],
    color: "#d97706",
    sortOrder: 30,
  },
  {
    key: "cotacao_frete",
    label: "Cotação de Frete / Transporte",
    description:
      "Cálculo de frete, escolha de transportadora, retirada local, coleta ou custo de envio de máquina/peça.",
    appliesToProfiles: ["pos_venda", "pecas", "comercial", "geral"],
    color: "#7c3aed",
    sortOrder: 40,
  },
  {
    key: "pecas_insumos",
    label: "Peças / Insumos / Reposição",
    description:
      "Solicitação de peças de reposição, resistências, teflons, borrachas, placas, sensores, insumos ou disponibilidade em estoque.",
    appliesToProfiles: ["pos_venda", "pecas", "geral"],
    color: "#0891b2",
    sortOrder: 50,
  },
  {
    key: "garantia_devolucao",
    label: "Garantia / Troca / Devolução",
    description:
      "Acionamento de garantia, análise de devolução, troca de produto, estorno ou validação de sinistro.",
    appliesToProfiles: ["pos_venda", "geral"],
    color: "#e11d48",
    sortOrder: 60,
  },
  {
    key: "instalacao_video",
    label: "Instalação / Videochamada / Validação",
    description:
      "Agendamento de videochamada técnica, start-up, validação pós-faturamento ou acompanhamento de instalação.",
    appliesToProfiles: ["pos_venda", "geral"],
    color: "#059669",
    sortOrder: 70,
  },
  {
    key: "administrativo_fiscal",
    label: "NF / Boleto / Administrativo",
    description:
      "Segunda via de nota fiscal, XML/DANFE, boleto, cadastro, alteração de faturamento ou pendência administrativa.",
    appliesToProfiles: ["pos_venda", "financeiro", "geral"],
    color: "#475569",
    sortOrder: 80,
  },
  {
    key: "outros_pos_venda",
    label: "Outros / Solicitação Geral",
    description:
      "Demais solicitações de atendimento, pós-venda ou acompanhamento não enquadradas nas categorias acima.",
    appliesToProfiles: ["pos_venda", "pecas", "financeiro", "comercial", "geral"],
    color: "#64748b",
    sortOrder: 90,
  },
];

export type RecurrenceCategoryRow = typeof recurrenceCategories.$inferSelect;

const seededTenantsCache = new Set<string>();

/**
 * Garante que o tenant possua a taxonomia padrão inicial (executa 1 vez por processo se tabela vazia).
 * Nunca sobrescreve categorias criadas ou editadas pelo gestor.
 */
export async function ensureDefaultRecurrenceCategories(
  tenantId: string,
): Promise<RecurrenceCategoryRow[]> {
  const existing = await db
    .select()
    .from(recurrenceCategories)
    .where(eq(recurrenceCategories.tenantId, tenantId))
    .orderBy(asc(recurrenceCategories.sortOrder), asc(recurrenceCategories.label));

  if (existing.length > 0) {
    seededTenantsCache.add(tenantId);
    return existing;
  }

  if (!seededTenantsCache.has(tenantId)) {
    seededTenantsCache.add(tenantId);
    const now = new Date();
    for (const seed of DEFAULT_RECURRENCE_CATEGORIES) {
      await db
        .insert(recurrenceCategories)
        .values({
          id: `rcat-${tenantId}-${seed.key}`,
          tenantId,
          key: seed.key,
          label: seed.label,
          description: seed.description,
          appliesToProfiles: seed.appliesToProfiles,
          color: seed.color,
          sortOrder: seed.sortOrder,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  }

  return db
    .select()
    .from(recurrenceCategories)
    .where(eq(recurrenceCategories.tenantId, tenantId))
    .orderBy(asc(recurrenceCategories.sortOrder), asc(recurrenceCategories.label));
}

export async function listActiveRecurrenceCategories(
  tenantId: string,
): Promise<RecurrenceCategoryRow[]> {
  const all = await ensureDefaultRecurrenceCategories(tenantId);
  return all.filter((c) => c.isActive);
}

export function slugifyRecurrenceKey(input: string): string {
  const slug = (input || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return slug || `cat_${Date.now().toString(36)}`;
}

function compactAlnum(value: string): string {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

interface MachineCatalogEntry {
  canonical: string;
  compactKeys: string[];
}

let defaultCatalogIndex: MachineCatalogEntry[] | null = null;
const tenantProductIndexCache = new Map<
  string,
  { loadedAt: number; entries: MachineCatalogEntry[] }
>();

function buildDefaultCatalogIndex(): MachineCatalogEntry[] {
  if (defaultCatalogIndex) return defaultCatalogIndex;
  const entries: MachineCatalogEntry[] = [];
  for (const m of TECFAG_DEFAULT_CATALOG) {
    const code = (m.code || "").trim();
    const name = (m.name || "").trim();
    const canonical =
      code && name && !name.toUpperCase().includes(code.toUpperCase())
        ? `${code} (${name})`
        : code || name;
    if (!canonical) continue;
    const keys = new Set<string>();
    if (code) keys.add(compactAlnum(code));
    if (name) keys.add(compactAlnum(name));
    for (const al of m.aliases || []) {
      const c = compactAlnum(al);
      if (c.length >= 3) keys.add(c);
    }
    entries.push({
      canonical: code || name,
      compactKeys: Array.from(keys).filter((k) => k.length >= 3),
    });
  }
  defaultCatalogIndex = entries;
  return entries;
}

async function getTenantMachineCatalogIndex(tenantId: string): Promise<MachineCatalogEntry[]> {
  const cached = tenantProductIndexCache.get(tenantId);
  if (cached && Date.now() - cached.loadedAt < 5 * 60_000) {
    return cached.entries;
  }
  const entries: MachineCatalogEntry[] = [...buildDefaultCatalogIndex()];
  try {
    const prods = await db
      .select({ name: crmProducts.name, sku: crmProducts.sku })
      .from(crmProducts)
      .where(and(eq(crmProducts.tenantId, tenantId), eq(crmProducts.isActive, true)))
      .limit(400);
    for (const p of prods) {
      const sku = (p.sku || "").trim();
      const name = (p.name || "").trim();
      const keys: string[] = [];
      if (sku && compactAlnum(sku).length >= 3) keys.push(compactAlnum(sku));
      if (name && compactAlnum(name).length >= 4) keys.push(compactAlnum(name));
      if (keys.length > 0) {
        entries.push({
          canonical: sku && sku.length <= 24 ? sku.toUpperCase() : name,
          compactKeys: keys,
        });
      }
    }
  } catch {
    // Fallback silencioso para catálogo padrão
  }
  tenantProductIndexCache.set(tenantId, { loadedAt: Date.now(), entries });
  return entries;
}

/**
 * Normaliza menções a modelos/máquinas (ex.: "dz 600", "Seladora DZ-600", "tdm100p")
 * contra o catálogo do tenant para evitar fragmentação no ranking de recorrências.
 */
export async function normalizeMachineModelForTenant(
  tenantId: string,
  rawModel: string | null | undefined,
): Promise<string | null> {
  if (!rawModel) return null;
  const cleaned = rawModel.trim().replace(/\s+/g, " ");
  if (
    !cleaned ||
    cleaned.length < 2 ||
    /^(n\/a|na|nenhum|nenhuma|nao informado|não informado|desconhecid[oa]|null|undefined|geral|-|–)$/i.test(
      cleaned,
    )
  ) {
    return null;
  }

  const compactInput = compactAlnum(cleaned);
  if (compactInput.length < 2) return null;

  const index = await getTenantMachineCatalogIndex(tenantId);
  // 1. Match exato de código compacto
  for (const item of index) {
    if (item.compactKeys.includes(compactInput)) {
      return item.canonical;
    }
  }
  // 2. Match por inclusão (ex.: "Seladora a vácuo DZ-600" contém "DZ600")
  let bestMatch: { canonical: string; keyLen: number } | null = null;
  for (const item of index) {
    for (const key of item.compactKeys) {
      if (key.length >= 4 && compactInput.includes(key)) {
        if (!bestMatch || key.length > bestMatch.keyLen) {
          bestMatch = { canonical: item.canonical, keyLen: key.length };
        }
      }
    }
  }
  if (bestMatch) return bestMatch.canonical;

  // 3. Fallback padronizado: compacta códigos alfanuméricos de modelo
  //    (ex.: "FRD 1000" -> "FRD1000", "DGF 1000" -> "DGF1000", "FX-800" -> "FX800", "TDM 100f" -> "TDM100F")
  //    para eliminar fragmentação de espaços/hífens no ranking de máquinas.
  const modelCodeMatch = cleaned.match(
    /^([A-Za-z]{1,6})[\s-]+(\d{2,5})(?:[\s-]*([/A-Za-z0-9]{1,8}))?$/,
  );
  if (modelCodeMatch) {
    const [, prefix, digits, suffix] = modelCodeMatch;
    return `${prefix.toUpperCase()}${digits}${(suffix || "").replace(/\s+/g, "").toUpperCase()}`.slice(
      0,
      80,
    );
  }
  return cleaned.slice(0, 80);
}

/**
 * Normaliza nome de peça/insumo para agrupamento fiel em `ai_missing_parts_signals`.
 * Ex.: "Resistência de Selagem 300mm" e "resistencias de selagem 300 mm" → "resistencia de selagem 300mm"
 * Também unifica variações reais observadas na operação (prefixo "item 1", SKU interno,
 * sufixos "p/ sel. frd1000...", "suporte baquelite" / "baquelite", "bloco do ajuste superior").
 */
export function normalizePartName(raw: string, evidenceQuote?: string | null): string {
  const quoteNorm = (evidenceQuote || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const cleaned = (raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    // Remove prefixo "item 1", "item 02 -" e códigos internos de SKU tipo PAACSLSA012 / PAACMQSC026
    .replace(/^\s*item\s*#?\s*\d+\s*[-:–]?\s*/i, "")
    .replace(/\bpa[a-z]{2,6}\d{2,6}[a-z0-9]*\b/gi, " ")
    // Remove códigos entre parênteses como "(AS123-05-37)"
    .replace(/\([^)]*\d[^)]*\)/g, " ")
    // Remove sufixo de máquina ("p/ sel. frd1000/sf150", "para fql450a/t", "p/fxj")
    .replace(
      /\b(?:p\/|para)\s+(?:sel\.?|maquina|equipamento|[a-z]{2,5}\s*\d{2,5}[a-z0-9/-]*).*$/i,
      " ",
    )
    .replace(/\bp\/[a-z0-9/.-]+.*$/i, " ");

  const base = cleaned
    .replace(/(\d)\s+(mm|cm|m|v|w|a|kg|g|ml|l|pol)\b/g, "$1$2")
    .replace(/[^a-z0-9\s./-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!base) return "";

  // Singularização leve apenas nas palavras-chave mais comuns de peças/insumos
  let normalized = base
    .split(" ")
    .map((word) => {
      if (word.length <= 3) return word;
      if (word.endsWith("oes") && word.length > 5) return `${word.slice(0, -3)}ao`;
      if (word.endsWith("ais") && word.length > 5) return `${word.slice(0, -3)}al`;
      if (word.endsWith("eis") && word.length > 5) return `${word.slice(0, -3)}el`;
      if (word.endsWith("ns") && word.length > 4) return `${word.slice(0, -2)}m`;
      if (word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("is") && !/\d/.test(word)) {
        return word.slice(0, -1);
      }
      return word;
    })
    .join(" ")
    // Unifica preposições "do/da" em nomes compostos comuns (ex.: "bloco do ajuste superior" -> "bloco de ajuste superior")
    .replace(/\bbloco\s+d[oa]\s+ajuste\s+superior\b/g, "bloco de ajuste superior")
    .replace(/\bbloco\s+de\s+ajuste\s+superior\s+d[oe]\s+teflon\b/g, "bloco de ajuste superior")
    .replace(/\bsuporte\s+(?:de|da|do)\s+baquelite\b/g, "suporte baquelite")
    .trim();

  // Se a citação explícita fala em "suporte baquelite" ou o nome é "baquelite" / "suporte da resistencia" com baquelite na citação, unifica
  if (
    normalized === "baquelite" ||
    (normalized.includes("suporte") &&
      (normalized.includes("baquelite") || quoteNorm.includes("baquelite")))
  ) {
    normalized = "suporte baquelite";
  }

  return normalized.slice(0, 120);
}

/**
 * Substantivos de 1 palavra excessivamente genéricos ("placa", "motor", "sensor", etc.)
 * que NÃO devem mesclar registros sem modelo com um único modelo conhecido — pois
 * "placa" de uma máquina sem modelo pode ser completamente diferente de "placa (SM10H)".
 */
const GENERIC_SINGLE_WORD_PARTS = new Set([
  "placa",
  "motor",
  "sensor",
  "resistencia",
  "correia",
  "cabo",
  "bucha",
  "rolamento",
  "teflon",
  "engrenagem",
  "valvula",
  "chave",
  "botao",
  "fusivel",
  "display",
  "fonte",
  "kit",
  "peca",
  "insumo",
  "mola",
  "eixo",
  "polia",
  "lamina",
  "faca",
  "mangueira",
  "borracha",
  "anel",
  "selo",
  "bomba",
  "cilindro",
  "pistao",
  "bloco",
  "suporte",
]);

export function isGenericSingleWordPart(partNameNormalized: string): boolean {
  const clean = (partNameNormalized || "").trim().toLowerCase();
  if (!clean) return true;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length > 1) return false;
  return clean.length <= 4 || GENERIC_SINGLE_WORD_PARTS.has(clean);
}

/**
 * Mapeia nomes específicos de peças (ex.: "suporte baquelite", "bloco de ajuste superior")
 * que possuem EXATAMENTE um `machineModel` não-nulo conhecido no recorte, permitindo
 * consolidar ocorrências sem modelo (`null`) junto ao modelo único sem perder especificidade
 * de substantivos genéricos de 1 palavra ("placa", "motor").
 */
export function buildMissingPartUniqueModelMap(
  rows: Array<{ partNameNormalized: string; machineModel?: string | null }>,
): Map<string, string | null> {
  const modelsByPart = new Map<string, Set<string>>();
  for (const r of rows) {
    const part = (r.partNameNormalized || "").trim();
    const model = (r.machineModel || "").trim();
    if (!part || !model) continue;
    const set = modelsByPart.get(part) ?? new Set<string>();
    set.add(model);
    modelsByPart.set(part, set);
  }
  const uniqueMap = new Map<string, string | null>();
  for (const [part, models] of modelsByPart.entries()) {
    if (!isGenericSingleWordPart(part) && models.size === 1) {
      uniqueMap.set(part, Array.from(models)[0]);
    } else {
      uniqueMap.set(part, null);
    }
  }
  return uniqueMap;
}

/**
 * Resolve a chave de agrupamento e o modelo efetivo de uma ocorrência de peça faltante,
 * compartilhado entre API UI/CSV/XLSX, Deck 1:1 e MCP para paridade absoluta.
 */
export function resolveMissingPartGroupKey(
  partNameNormalized: string,
  machineModel: string | null | undefined,
  uniqueModelMap: Map<string, string | null>,
): { groupKey: string; effectiveMachineModel: string | null } {
  const part = (partNameNormalized || "").trim();
  const cleanModel = (machineModel || "").trim() || null;
  const effectiveMachineModel = cleanModel ?? uniqueModelMap.get(part) ?? null;
  return {
    groupKey: `${part}||${effectiveMachineModel || ""}`,
    effectiveMachineModel,
  };
}

function scorePartDisplayName(raw: string): number {
  const s = (raw || "").trim();
  if (!s) return -100;
  let score = 0;
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words.length <= 5) score += 25;
  else if (words.length === 1) score += 5;
  if (s.length >= 6 && s.length <= 36) score += 20;
  else if (s.length > 50) score -= 10;
  const hasLower = /[a-zà-ÿ]/.test(s);
  const hasUpper = /[A-ZÀ-Ý]/.test(s);
  if (hasLower && hasUpper)
    score += 20; // Title Case / legível
  else if (!hasLower && hasUpper) score -= 12; // ALL CAPS bruto de ERP
  if (/\b(?:p\/|pa[a-z]{2,6}\d{2,6})\b/i.test(s)) score -= 12;
  if (/[()]/.test(s)) score -= 6;
  return score;
}

/**
 * Escolhe o rótulo mais limpo e legível ao consolidar variações da mesma peça
 * (ex.: prefere "Suporte Baquelite" sobre "baquelite" ou "SUPORTE DA RESISTENCIA P/FQL450A/T").
 */
export function pickPreferredPartDisplayName(currentDisplay: string, candidateRaw: string): string {
  const cur = (currentDisplay || "").trim();
  const cand = (candidateRaw || "").trim();
  if (!cur) return cand;
  if (!cand) return cur;
  return scorePartDisplayName(cand) > scorePartDisplayName(cur) ? cand : cur;
}

export function formatRecurrencePromptBlock(categories: RecurrenceCategoryRow[]): string {
  const lines = categories.map(
    (c) => `- "${c.key}" (${c.label}): ${c.description || "Categoria operacional."}`,
  );
  return lines.join("\n");
}
