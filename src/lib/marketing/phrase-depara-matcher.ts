import crypto from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db";
import {
  marketingPhraseDeparaRules,
  rdMarketingFlows,
  type MarketingPhraseDeparaRule,
} from "../../db/schema";
import { normalizeRdDealSource } from "./crm-attribution";

export type PhraseDeparaRuleType = "rd_conversion" | "fixed_source";
export type PhraseDeparaMatchType = "exact" | "prefix" | "contains";

export interface PhraseDeparaSeedEntry {
  phrase: string;
  ruleType: PhraseDeparaRuleType;
  primaryCampaign: string;
  secondaryCampaign?: string | null;
  fixedSource?: string | null;
  ambiguousRequiresReview?: boolean;
  priority: number;
  notes?: string | null;
}

export interface PhraseDeparaMatchResult {
  rule: MarketingPhraseDeparaRule;
  matchType: PhraseDeparaMatchType;
  normalizedText: string;
  matchedPhrase: string;
  score: number;
}

export interface CreatePhraseDeparaRuleInput {
  phrase: string;
  ruleType?: PhraseDeparaRuleType;
  primaryCampaign: string;
  secondaryCampaign?: string | null;
  rdFlowIds?: string[];
  fixedSource?: string | null;
  ambiguousRequiresReview?: boolean;
  priority?: number;
  enabled?: boolean;
  notes?: string | null;
}

export interface UpdatePhraseDeparaRuleInput {
  phrase?: string;
  ruleType?: PhraseDeparaRuleType;
  primaryCampaign?: string;
  secondaryCampaign?: string | null;
  rdFlowIds?: string[];
  fixedSource?: string | null;
  ambiguousRequiresReview?: boolean;
  priority?: number;
  enabled?: boolean;
  notes?: string | null;
}

/**
 * Normaliza texto de frase do WhatsApp para matching resiliente de De-Para:
 * - Remove prefixos de URL/clique de anúncio no início (ex.: `Site:https://fb.me/...`, `Link:https://...`)
 * - NFD sem acentos + minúsculas
 * - Substitui pontuação e caracteres especiais por espaços
 * - Colapsa espaços extras
 * - Canoniza `datecfag` -> `da tecfag` (unifica typos reais como `daTecfag` e `da Tecfag`)
 */
export function normalizePhraseForDepara(raw: string): string {
  if (typeof raw !== "string") return "";

  let cleaned = raw.trim();
  if (!cleaned) return "";

  // Remove um ou mais prefixos de URL / link de anúncio no início da mensagem
  const leadingUrlRe = /^(?:(?:site|link|url|an[uú]ncio|p[aá]gina)\s*:\s*)?https?:\/\/\S+[\s|:-]*/i;
  while (leadingUrlRe.test(cleaned)) {
    cleaned = cleaned.replace(leadingUrlRe, "").trim();
  }

  return cleaned
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\bdatecfag\b/g, "da tecfag")
    .replace(/\bdotecfag\b/g, "do tecfag")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Converte uma fonte fixa do De-Para (ex.: `Busca Paga | metaads`, `Busca Paga | google-rede-pesquisa`)
 * para a taxonomia canônica do RD CRM / `crm-attribution.ts`.
 */
export function canonicalizeDeparaFixedSource(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const pipeMatch = trimmed.match(/^(.+?)\s*\|\s*(.+)$/);
  if (pipeMatch) {
    const category = pipeMatch[1].trim();
    const sub = pipeMatch[2].trim();
    const catNorm = category
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    if (catNorm === "busca paga") {
      return (
        normalizeRdDealSource({
          utmSource: sub,
          utmMedium: "cpc",
          channel: "paid search",
          entryChannel: "whatsapp",
        }) || trimmed
      );
    }
    if (catNorm === "busca organica") {
      return (
        normalizeRdDealSource({
          utmSource: sub,
          utmMedium: "organic",
          channel: "organic search",
          entryChannel: "whatsapp",
        }) || trimmed
      );
    }
    if (catNorm === "social") {
      return (
        normalizeRdDealSource({
          utmSource: sub,
          utmMedium: "social",
          entryChannel: "whatsapp",
        }) || trimmed
      );
    }
  }

  return (
    normalizeRdDealSource({
      explicitSource: trimmed,
      entryChannel: "whatsapp",
    }) || trimmed
  );
}

/**
 * 12 regras únicas de `depara.txt` (Softgel deduplicada) + variação real de produção
 * sem `"da"` (`equipamentos Tecfag Personnalité`) que corresponde à regra #13 (`Site Personnalité`).
 * Prioridades menores garantem que frases mais específicas (ex.: Personnalité, Semi, Grupo)
 * sempre vençam a frase genérica `Site Tecfag`.
 */
export const DEFAULT_PHRASE_DEPARA_SEED: ReadonlyArray<PhraseDeparaSeedEntry> = [
  {
    phrase:
      "Olá! Gostaria de saber mais sobre a linha de equipamentos para fabricação de cápsulas Softgel.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | LP Softgel",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #1 (Softgel — deduplicada da #12)",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre os túneis de encolhimento daTecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | LP Túneis",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #2 (aceita daTecfag e da Tecfag)",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre as Fechadoras de Caixas daTecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | Fechamento de Caixas",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #3 (aceita daTecfag e da Tecfag)",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre as soluções do Grupo Tecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | Site Grupo Tecfag",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #4",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre as Seladoras em L daTecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | LP Seladoras em L",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #5 (aceita daTecfag e da Tecfag)",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre as soluções da Tecfag Personnalité.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | LP Personnalité",
    secondaryCampaign: "Botão Whatsapp | Site Personnalité",
    fixedSource: null,
    ambiguousRequiresReview: true,
    priority: 40,
    notes: "De-Para #7 (2 campanhas possíveis: LP Personnalité ou Site Personnalité)",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre as soluções semi-automáticas da Tecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | LP Semi",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #8",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre os equipamentos da Tecfag Personnalité.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | Site Personnalité",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #13",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre os equipamentos Tecfag Personnalité.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | Site Personnalité",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 55,
    notes: "Variação real sem 'da' correspondente à regra De-Para #13 (Site Personnalité)",
  },
  {
    phrase:
      "Olá! Vim através do Fagner e gostaria de mais informações sobre as soluções da Tecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "CRM | Fagner",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 50,
    notes: "De-Para #9",
  },
  {
    phrase: "Olá! Posso ter mais informações sobre isso?",
    ruleType: "fixed_source",
    primaryCampaign: "SITE TECFAG",
    secondaryCampaign: null,
    fixedSource: canonicalizeDeparaFixedSource("Busca Paga | metaads") || "Busca Paga | Meta",
    ambiguousRequiresReview: false,
    priority: 80,
    notes: "De-Para #10 — Fonte fixa Meta Ads (normalizada para Busca Paga | Meta)",
  },
  {
    phrase:
      "Pesquisei vocês no vocês no Google e gostaria de mais informações sobre os equipamentos Tecfag.",
    ruleType: "fixed_source",
    primaryCampaign: "SITE TECFAG",
    secondaryCampaign: null,
    fixedSource:
      canonicalizeDeparaFixedSource("Busca Paga | google-rede-pesquisa") ||
      "Busca Paga | google-rede-pesquisa",
    ambiguousRequiresReview: false,
    priority: 80,
    notes: "De-Para #11 — Fonte fixa Google Rede de Pesquisa (typo ao vivo preservado)",
  },
  {
    phrase: "Olá! Gostaria de saber mais sobre as soluções da Tecfag.",
    ruleType: "rd_conversion",
    primaryCampaign: "Botão Whatsapp | Site Tecfag",
    secondaryCampaign: null,
    fixedSource: null,
    ambiguousRequiresReview: false,
    priority: 120,
    notes: "De-Para #6 (genérica — prioridade posterior às frases específicas)",
  },
];

/**
 * Avalia uma mensagem de entrada do WhatsApp contra a lista de regras De-Para ativas.
 * Suporta match exato, por prefixo (ex.: sufixos `.sim`, ` datador`) e por conteúdo delimitado
 * por fronteira de palavra. Ordena por `priority ASC` e `normalizedPhrase.length DESC`.
 */
export function matchPhraseAgainstDeparaRules(
  rawText: string,
  rules: MarketingPhraseDeparaRule[],
): PhraseDeparaMatchResult | null {
  const normalizedText = normalizePhraseForDepara(rawText);
  if (!normalizedText || !Array.isArray(rules) || rules.length === 0) return null;

  const prepared = rules
    .filter((r) => r && r.enabled !== false)
    .map((rule) => ({
      rule,
      norm: normalizePhraseForDepara(rule.normalizedPhrase || rule.phrase),
      priority: Number.isFinite(Number(rule.priority)) ? Number(rule.priority) : 100,
    }))
    .filter((item) => item.norm.length > 0)
    .sort((a, b) => a.priority - b.priority || b.norm.length - a.norm.length);

  if (prepared.length === 0) return null;

  const paddedInput = ` ${normalizedText} `;

  for (const candidate of prepared) {
    if (normalizedText === candidate.norm) {
      return {
        rule: candidate.rule,
        matchType: "exact",
        normalizedText,
        matchedPhrase: candidate.norm,
        score: 1.0,
      };
    }
    if (normalizedText.startsWith(`${candidate.norm} `)) {
      return {
        rule: candidate.rule,
        matchType: "prefix",
        normalizedText,
        matchedPhrase: candidate.norm,
        score: 0.95,
      };
    }
    if (paddedInput.includes(` ${candidate.norm} `)) {
      return {
        rule: candidate.rule,
        matchType: "contains",
        normalizedText,
        matchedPhrase: candidate.norm,
        score: 0.9,
      };
    }
  }

  return null;
}

function normalizeCampaignMatchKey(raw: string | null | undefined): string {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s*\|\s*/g, " | ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolve dinamicamente os `rd_marketing_flows.id` de um tenant cujo `settings.name`
 * corresponde à campanha primária ou secundária da regra De-Para (case/accent-insensitive).
 */
export async function resolveRdFlowIdsForCampaigns(
  tenantId: string,
  campaigns: Array<string | null | undefined>,
  executor: Pick<typeof db, "select"> = db,
): Promise<string[]> {
  const targetKeys = new Set(campaigns.map((c) => normalizeCampaignMatchKey(c)).filter(Boolean));
  if (targetKeys.size === 0) return [];

  const flows = await executor
    .select({
      id: rdMarketingFlows.id,
      settings: rdMarketingFlows.settings,
    })
    .from(rdMarketingFlows)
    .where(eq(rdMarketingFlows.tenantId, tenantId));

  const matchedIds: string[] = [];
  for (const flow of flows) {
    const flowName = normalizeCampaignMatchKey(flow.settings?.name);
    if (!flowName) continue;
    if (targetKeys.has(flowName)) {
      matchedIds.push(flow.id);
    }
  }
  return Array.from(new Set(matchedIds));
}

export async function listPhraseDeparaRules(
  tenantId: string,
  opts?: { onlyEnabled?: boolean; executor?: Pick<typeof db, "select"> },
): Promise<MarketingPhraseDeparaRule[]> {
  const cleanTenant = tenantId.trim();
  const executor = opts?.executor ?? db;
  const conditions = [eq(marketingPhraseDeparaRules.tenantId, cleanTenant)];
  if (opts?.onlyEnabled) {
    conditions.push(eq(marketingPhraseDeparaRules.enabled, true));
  }

  try {
    return await executor
      .select()
      .from(marketingPhraseDeparaRules)
      .where(and(...conditions))
      .orderBy(asc(marketingPhraseDeparaRules.priority), asc(marketingPhraseDeparaRules.createdAt));
  } catch (err: unknown) {
    const code =
      err && typeof err === "object" && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "42P01") return [];
    throw err;
  }
}

/**
 * Popula de forma idempotente as regras padrão do De-Para no tenant,
 * resolvendo dinamicamente os `rdFlowIds` a partir de `rd_marketing_flows` do próprio tenant.
 */
export async function seedDefaultPhraseDeparaRules(
  tenantId: string,
): Promise<{ inserted: number; skipped: number; rules: MarketingPhraseDeparaRule[] }> {
  const cleanTenant = tenantId.trim();
  if (!cleanTenant) {
    throw new Error("tenantId é obrigatório para semear regras De-Para.");
  }

  const [existingRules, flows] = await Promise.all([
    listPhraseDeparaRules(cleanTenant),
    db
      .select({ id: rdMarketingFlows.id, settings: rdMarketingFlows.settings })
      .from(rdMarketingFlows)
      .where(eq(rdMarketingFlows.tenantId, cleanTenant)),
  ]);

  const flowIdsByName = new Map<string, string[]>();
  for (const flow of flows) {
    const key = normalizeCampaignMatchKey(flow.settings?.name);
    if (!key) continue;
    const list = flowIdsByName.get(key) ?? [];
    list.push(flow.id);
    flowIdsByName.set(key, list);
  }

  const existingByNorm = new Set(
    existingRules.map((r) => normalizePhraseForDepara(r.normalizedPhrase || r.phrase)),
  );

  let inserted = 0;
  let skipped = 0;
  const now = new Date();

  for (const entry of DEFAULT_PHRASE_DEPARA_SEED) {
    const normPhrase = normalizePhraseForDepara(entry.phrase);
    if (!normPhrase || existingByNorm.has(normPhrase)) {
      skipped++;
      continue;
    }

    const rdFlowIds =
      entry.ruleType === "rd_conversion"
        ? Array.from(
            new Set([
              ...(flowIdsByName.get(normalizeCampaignMatchKey(entry.primaryCampaign)) ?? []),
              ...(entry.secondaryCampaign
                ? (flowIdsByName.get(normalizeCampaignMatchKey(entry.secondaryCampaign)) ?? [])
                : []),
            ]),
          )
        : [];

    await db.insert(marketingPhraseDeparaRules).values({
      id: `dp-${crypto.randomUUID().slice(0, 12)}`,
      tenantId: cleanTenant,
      phrase: entry.phrase.trim(),
      normalizedPhrase: normPhrase,
      ruleType: entry.ruleType,
      primaryCampaign: entry.primaryCampaign.trim(),
      secondaryCampaign: entry.secondaryCampaign?.trim() || null,
      rdFlowIds,
      fixedSource:
        entry.ruleType === "fixed_source" ? canonicalizeDeparaFixedSource(entry.fixedSource) : null,
      ambiguousRequiresReview: Boolean(entry.ambiguousRequiresReview),
      priority: entry.priority,
      enabled: true,
      notes: entry.notes || null,
      createdAt: now,
      updatedAt: now,
    });

    existingByNorm.add(normPhrase);
    inserted++;
  }

  const rules = await listPhraseDeparaRules(cleanTenant);
  return { inserted, skipped, rules };
}

export async function createPhraseDeparaRule(
  tenantId: string,
  input: CreatePhraseDeparaRuleInput,
): Promise<MarketingPhraseDeparaRule> {
  const cleanTenant = tenantId.trim();
  const phrase = String(input.phrase || "").trim();
  const normalizedPhrase = normalizePhraseForDepara(phrase);
  const primaryCampaign = String(input.primaryCampaign || "").trim();
  if (!cleanTenant) throw new Error("tenantId é obrigatório.");
  if (!normalizedPhrase) throw new Error("Informe uma frase válida para a regra De-Para.");
  if (!primaryCampaign) throw new Error("Informe a campanha principal da regra De-Para.");

  const ruleType: PhraseDeparaRuleType =
    input.ruleType === "fixed_source" ? "fixed_source" : "rd_conversion";
  const secondaryCampaign = input.secondaryCampaign?.trim() || null;

  let rdFlowIds: string[] = [];
  if (ruleType === "rd_conversion") {
    if (Array.isArray(input.rdFlowIds) && input.rdFlowIds.length > 0) {
      rdFlowIds = Array.from(
        new Set(input.rdFlowIds.map((id) => String(id).trim()).filter(Boolean)),
      );
    } else {
      rdFlowIds = await resolveRdFlowIdsForCampaigns(cleanTenant, [
        primaryCampaign,
        secondaryCampaign,
      ]);
    }
  }

  const fixedSource =
    ruleType === "fixed_source" ? canonicalizeDeparaFixedSource(input.fixedSource) : null;
  if (ruleType === "fixed_source" && !fixedSource) {
    throw new Error("Informe a fonte fixa para regras do tipo 'fixed_source'.");
  }

  const now = new Date();
  const [created] = await db
    .insert(marketingPhraseDeparaRules)
    .values({
      id: `dp-${crypto.randomUUID().slice(0, 12)}`,
      tenantId: cleanTenant,
      phrase,
      normalizedPhrase,
      ruleType,
      primaryCampaign,
      secondaryCampaign,
      rdFlowIds,
      fixedSource,
      ambiguousRequiresReview: Boolean(input.ambiguousRequiresReview),
      priority: Number.isFinite(Number(input.priority)) ? Math.trunc(Number(input.priority)) : 100,
      enabled: input.enabled !== false,
      notes: input.notes?.trim() || null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  return created;
}

export async function updatePhraseDeparaRule(
  tenantId: string,
  ruleId: string,
  patch: UpdatePhraseDeparaRuleInput,
): Promise<MarketingPhraseDeparaRule | null> {
  const cleanTenant = tenantId.trim();
  const cleanRuleId = ruleId.trim();
  if (!cleanTenant || !cleanRuleId) return null;

  const [existing] = await db
    .select()
    .from(marketingPhraseDeparaRules)
    .where(
      and(
        eq(marketingPhraseDeparaRules.tenantId, cleanTenant),
        eq(marketingPhraseDeparaRules.id, cleanRuleId),
      ),
    )
    .limit(1);

  if (!existing) return null;

  const nextPhrase = patch.phrase !== undefined ? String(patch.phrase).trim() : existing.phrase;
  const nextNorm = normalizePhraseForDepara(nextPhrase);
  if (!nextNorm) throw new Error("Frase inválida para a regra De-Para.");

  const nextRuleType: PhraseDeparaRuleType =
    patch.ruleType !== undefined
      ? patch.ruleType === "fixed_source"
        ? "fixed_source"
        : "rd_conversion"
      : existing.ruleType === "fixed_source"
        ? "fixed_source"
        : "rd_conversion";

  const nextPrimaryCampaign =
    patch.primaryCampaign !== undefined
      ? String(patch.primaryCampaign).trim()
      : existing.primaryCampaign;
  if (!nextPrimaryCampaign) throw new Error("Campanha principal não pode ficar vazia.");

  const nextSecondaryCampaign =
    patch.secondaryCampaign !== undefined
      ? patch.secondaryCampaign?.trim() || null
      : existing.secondaryCampaign;

  const nextRdFlowIds =
    nextRuleType === "fixed_source"
      ? []
      : patch.rdFlowIds !== undefined
        ? Array.from(new Set(patch.rdFlowIds.map((id) => String(id).trim()).filter(Boolean)))
        : existing.rdFlowIds;

  const nextFixedSource =
    nextRuleType === "fixed_source"
      ? canonicalizeDeparaFixedSource(
          patch.fixedSource !== undefined ? patch.fixedSource : existing.fixedSource,
        )
      : null;

  const [updated] = await db
    .update(marketingPhraseDeparaRules)
    .set({
      phrase: nextPhrase,
      normalizedPhrase: nextNorm,
      ruleType: nextRuleType,
      primaryCampaign: nextPrimaryCampaign,
      secondaryCampaign: nextSecondaryCampaign,
      rdFlowIds: nextRdFlowIds,
      fixedSource: nextFixedSource,
      ambiguousRequiresReview:
        patch.ambiguousRequiresReview !== undefined
          ? Boolean(patch.ambiguousRequiresReview)
          : existing.ambiguousRequiresReview,
      priority:
        patch.priority !== undefined && Number.isFinite(Number(patch.priority))
          ? Math.trunc(Number(patch.priority))
          : existing.priority,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled,
      notes: patch.notes !== undefined ? patch.notes?.trim() || null : existing.notes,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(marketingPhraseDeparaRules.tenantId, cleanTenant),
        eq(marketingPhraseDeparaRules.id, cleanRuleId),
      ),
    )
    .returning();

  return updated ?? null;
}

export async function deletePhraseDeparaRule(tenantId: string, ruleId: string): Promise<boolean> {
  const cleanTenant = tenantId.trim();
  const cleanRuleId = ruleId.trim();
  if (!cleanTenant || !cleanRuleId) return false;

  const deleted = await db
    .delete(marketingPhraseDeparaRules)
    .where(
      and(
        eq(marketingPhraseDeparaRules.tenantId, cleanTenant),
        eq(marketingPhraseDeparaRules.id, cleanRuleId),
      ),
    )
    .returning({ id: marketingPhraseDeparaRules.id });

  return deleted.length > 0;
}
