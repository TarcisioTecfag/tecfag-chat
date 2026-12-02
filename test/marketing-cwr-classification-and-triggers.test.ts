import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import crypto from "node:crypto";
import fs from "node:fs";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  agentFlowStates,
  contacts,
  conversations,
  crmConversationDeals,
  crmCustomFieldDefinitions,
  crmDealActivities,
  crmDealContacts,
  crmDealEvents,
  crmDealProducts,
  crmDeals,
  crmPipelines,
  crmProducts,
  crmStages,
  marketingAuditSettings,
  marketingCwrClassificationAudits,
  marketingDealClassificationState,
  messages,
  operators,
  sectors,
  tenants,
} from "../src/db/schema";
import {
  evaluateDealCwrClassification,
  matchCatalogMachinesPure,
  processDueCwrReevaluations,
  resolveClassificationAudit,
  scheduleCwrClassificationReeval,
  setDealClassificationLock,
} from "../src/lib/marketing/cwr-classification-reeval";
import {
  ensureCwrCustomFields,
  isCommercialClassificationPipeline,
  isCommercialCwrPipelineName,
  readDealCwrClassification,
  resolveCwrCustomFieldRefs,
  writeDealCwrClassification,
} from "../src/lib/marketing/cwr-custom-fields";
import {
  getMarketingAuditSettings,
  upsertMarketingAuditSettings,
} from "../src/lib/marketing/marketing-audit-settings";
import {
  approveIndustrialTriage,
  prepareIndustrialApproval,
  updatePendingApprovalClassification,
} from "../src/lib/triage/industrial-approval-store";
import {
  getAdaptiveIndustrialCollectedData,
  getIndustrialTargetFields,
  INDUSTRIAL_ALL_DISPLAY_FIELDS,
  type IndustrialRoute,
} from "../src/lib/triage/industrial-policy";
import type { IndustrialMachine } from "../src/lib/triage/industrial-settings";
import { convertLegacyMachineCatalog } from "../src/lib/triage/industrial-settings";
import defaultCatalogRaw from "../src/lib/triage/tecfag-default-catalog.json";
import { crmService } from "../src/lib/crm/crm-service";

function hasLocalPostgres(): boolean {
  if (!fs.existsSync(".env")) return false;
  const raw = fs.readFileSync(".env", "utf8");
  const m = raw.match(/^\s*DATABASE_URL\s*=\s*"?([^"\r\n]+)"?/m);
  if (!m?.[1]) return false;
  try {
    const u = new URL(m[1]);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

const RUN_DB_TESTS = hasLocalPostgres();

const SAMPLE_CATALOG: IndustrialMachine[] = [
  {
    id: "m-fr900",
    code: "1001",
    sku: "FR900-INOX",
    name: "Seladora Contínua Horizontal FR900 Inox",
    line: "SEMI-INDUSTRIAL",
    category: "Seladoras",
    aliases: ["FR900", "FR-900", "Seladora Continua FR900"],
    active: true,
  },
  {
    id: "m-ces5050",
    code: "1002",
    sku: "CES5050",
    name: "Seladora de Caixas Semiautomática CES5050",
    line: "SEMI-INDUSTRIAL",
    category: "Seladoras de Caixa",
    aliases: ["CES 5050", "Fechadora de Caixas CES5050"],
    active: true,
  },
  {
    id: "m-ap8060",
    code: "2001",
    sku: "AP8060-PERS",
    name: "Envasadora Automática Vertical Personnalité AP8060",
    line: "PERSONNALITE",
    category: "Envasadoras",
    aliases: ["AP8060", "AP-8060", "Envasadora Personnalite AP8060"],
    active: true,
  },
  {
    id: "m-fqs450",
    code: "2002",
    sku: "FQS450",
    name: "FQS450 - SELADORA L SEMI AUTOMATICA COM TUNEL",
    line: "PERSONNALITE", // propositalmente PERSONNALITE para testar proteção defensiva resolveEffectiveCatalogLine -> SEMI-INDUSTRIAL
    category: "Termoencolhíveis",
    aliases: ["FQS450", "FQS-450"],
    active: true,
  },
];

describe("CWR Classification — matching determinístico puro & política industrial", () => {
  it("classifica máquina SEMI-INDUSTRIAL por modelo/SKU com alta confiança", () => {
    const res = matchCatalogMachinesPure(SAMPLE_CATALOG, "Preciso de orçamento da FR900 Inox");
    expect(res.line).toBe("Semi");
    expect(res.catalogMachineId).toBe("m-fr900");
    expect(res.canonicalMachineName).toBe("Seladora Contínua Horizontal FR900 Inox");
    expect(res.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("classifica máquina PERSONNALITÉ por código ERP e respeita proteção defensiva resolveEffectiveCatalogLine para Semiautomática", () => {
    const byCode = matchCatalogMachinesPure(SAMPLE_CATALOG, [{ name: "Envasadora", code: "2001" }]);
    expect(byCode.line).toBe("Personnalité");
    expect(byCode.catalogMachineId).toBe("m-ap8060");
    expect(byCode.confidence).toBeGreaterThanOrEqual(0.95);

    const defensiveSemi = matchCatalogMachinesPure(SAMPLE_CATALOG, "Quero a FQS450 com túnel");
    expect(defensiveSemi.line).toBe("Semi");
    expect(defensiveSemi.catalogMachineId).toBe("m-fqs450");
  });

  it("valem nunca dispara agendamento CWR (isolamento multi-tenant) e origens internas são imunes a loop", async () => {
    // Estes guards retornam imediatamente antes de qualquer escrita no banco
    await expect(
      scheduleCwrClassificationReeval("valem", "deal-valem-any", "deal_won", { origin: "crm" }),
    ).resolves.toBeUndefined();
    await expect(
      scheduleCwrClassificationReeval("tecfag", "deal-any", "value_changed", {
        origin: "fagner_mkt_reeval",
      }),
    ).resolves.toBeUndefined();
    await expect(
      scheduleCwrClassificationReeval("tecfag", "deal-any", "products_changed", {
        origin: "sdr_hitl_approval",
      }),
    ).resolves.toBeUndefined();
    await expect(
      scheduleCwrClassificationReeval("tecfag", "deal-any", "owner_changed", {
        origin: "operator_delete_custody",
      }),
    ).resolves.toBeUndefined();
  });

  it("retorna 'Ambos' apenas quando itens distintos confirmam Semi e Personnalité", () => {
    const both = matchCatalogMachinesPure(SAMPLE_CATALOG, [
      { name: "Seladora Contínua Horizontal FR900 Inox" },
      { name: "Envasadora Automática Vertical Personnalité AP8060" },
    ]);
    expect(both.line).toBe("Ambos");
    expect(both.confidence).toBeGreaterThanOrEqual(0.9);
    expect(both.matches.length).toBeGreaterThanOrEqual(2);
  });

  it("não inventa 'Ambos' em texto genérico ambíguo e ignora itens de ruído (Frete/Peças)", () => {
    const generic = matchCatalogMachinesPure(SAMPLE_CATALOG, "Quero uma seladora");
    expect(generic.line).toBeNull();

    const noise = matchCatalogMachinesPure(SAMPLE_CATALOG, [
      { name: "Frete rodoviário CIF" },
      { name: "Resistência 220v" },
      { name: "Fita Teflon 50mm" },
    ]);
    expect(noise.line).toBeNull();
    expect(noise.matches.length).toBe(0);
  });

  it("catálogo real de 1.037+ máquinas faz match determinístico por código/modelo nas linhas Semi, Personnalité e Ambos", () => {
    const realCatalog = convertLegacyMachineCatalog(defaultCatalogRaw);
    expect(realCatalog.length).toBeGreaterThan(500);

    const sampleSemi = realCatalog.find((m) => m.active && m.line === "SEMI-INDUSTRIAL" && m.code);
    const samplePers = realCatalog.find(
      (m) =>
        m.active &&
        m.line === "PERSONNALITE" &&
        m.code &&
        !/manual|semi\s*automatic|pedal/i.test(m.name),
    );
    expect(sampleSemi).toBeDefined();
    expect(samplePers).toBeDefined();

    const matchedSemi = matchCatalogMachinesPure(realCatalog, [
      { name: sampleSemi!.name, code: sampleSemi!.code },
    ]);
    expect(matchedSemi.line).toBe("Semi");
    expect(matchedSemi.catalogMachineId).toBe(sampleSemi!.id);
    expect(matchedSemi.confidence).toBeGreaterThanOrEqual(0.95);

    const matchedPers = matchCatalogMachinesPure(realCatalog, [
      { name: samplePers!.name, code: samplePers!.code },
    ]);
    expect(matchedPers.line).toBe("Personnalité");
    expect(matchedPers.catalogMachineId).toBe(samplePers!.id);
    expect(matchedPers.confidence).toBeGreaterThanOrEqual(0.95);

    const matchedBoth = matchCatalogMachinesPure(realCatalog, [
      { name: sampleSemi!.name, code: sampleSemi!.code },
      { name: samplePers!.name, code: samplePers!.code },
    ]);
    expect(matchedBoth.line).toBe("Ambos");
    expect(matchedBoth.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("industrial-policy inclui SEMI - PERSONNALITÉ sem quebrar campos padrão nem subfluxos não-comerciais", () => {
    expect(INDUSTRIAL_ALL_DISPLAY_FIELDS).toContain("SEMI - PERSONNALITÉ");

    // Sem SEMI - PERSONNALITÉ preenchido, mantém os 7 campos base de coleta
    const withoutSemi = getIndustrialTargetFields({
      subflow: "MAQUINAS",
      collectedData: {
        "NOME COMPLETO": { value: "João", status: "filled" },
      },
    });
    expect(withoutSemi.length).toBe(7);
    expect(withoutSemi).not.toContain("SEMI - PERSONNALITÉ");

    // Quando preenchido (inclusive via alias), exibe e normaliza
    const withAlias = getAdaptiveIndustrialCollectedData({
      subflow: "MAQUINAS",
      collectedData: {
        "NOME COMPLETO": { value: "João", status: "filled" },
        "SEMI - PERSONALITÉ": { value: "Personnalité", status: "filled" },
        "MÁQUINA DE INTERESSE": { value: "AP8060", status: "filled" },
      },
    });
    expect(withAlias["SEMI - PERSONNALITÉ"]?.value).toBe("Personnalité");
    expect(withAlias["MÁQUINA / PEÇA / INTERESSE"]?.value).toBe("AP8060");

    // Subfluxo não-comercial sem SEMI preenchido omite o campo
    const pecas = getIndustrialTargetFields({
      subflow: "PECAS",
      collectedData: {
        "NOME COMPLETO": { value: "Carlos", status: "filled" },
        "MÁQUINA / PEÇA / INTERESSE": { value: "Resistência", status: "filled" },
      },
    });
    expect(pecas).not.toContain("SEMI - PERSONNALITÉ");
  });

  it("restringe escopo comercial estritamente a funis comerciais (exclui Peças, Suporte, Financeiro, Externo e Teste)", () => {
    expect(isCommercialCwrPipelineName("FUNIL CWR")).toBe(true);
    expect(isCommercialCwrPipelineName("FUNIL MÁQUINAS")).toBe(true);
    expect(isCommercialCwrPipelineName("FUNIL PERSONNALITÉ")).toBe(true);
    expect(isCommercialCwrPipelineName("FUNIL PROJETOS")).toBe(true);
    expect(isCommercialCwrPipelineName("FUNIL SDR")).toBe(true);

    expect(isCommercialCwrPipelineName("FUNIL PEÇAS")).toBe(false);
    expect(isCommercialCwrPipelineName("FUNIL SUPORTE TÉCNICO")).toBe(false);
    expect(isCommercialCwrPipelineName("FUNIL FINANCEIRO")).toBe(false);
    expect(isCommercialCwrPipelineName("FUNIL EXTERNO")).toBe(false);
    expect(isCommercialCwrPipelineName("FUNIL DE TESTE")).toBe(false);
    expect(isCommercialCwrPipelineName("FUNIL DE TESTES")).toBe(false);
    expect(isCommercialCwrPipelineName("Suporte Máquinas")).toBe(false);
    expect(isCommercialCwrPipelineName("Peças SDR")).toBe(false);

    const refs = {
      cwrPipelineId: "pipe-cwr",
      scopedPipelineIds: ["pipe-cwr", "pipe-maq", "pipe-pers", "pipe-proj", "pipe-sdr"],
    };
    expect(isCommercialClassificationPipeline("pipe-cwr", refs)).toBe(true);
    expect(isCommercialClassificationPipeline("pipe-maq", refs)).toBe(true);
    expect(isCommercialClassificationPipeline("pipe-pecas", refs)).toBe(false);
    expect(isCommercialClassificationPipeline("pipe-suporte", refs)).toBe(false);
    expect(isCommercialClassificationPipeline(null, refs)).toBe(false);
  });
});

describe.skipIf(!RUN_DB_TESTS)(
  "Integração PostgreSQL — CWR HITL, 4 Triggers, Debounce, Lock, Low-Confidence e Isolamento Valem",
  () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const tenantId = "tecfag";
    const valemTenantId = "valem";

    const op1Id = `op-cwr-1-${suffix}`;
    const op2Id = `op-cwr-2-${suffix}`;
    const sdrActorId = `op-cwr-sdr-${suffix}`;
    const sectorId = `sec-cwr-${suffix}`;

    const cwrPipeId = `pipe-cwr-t-${suffix}`;
    const cwrStageContatando = `stg-cwr-cont-${suffix}`;
    const maqPipeId = `pipe-maq-t-${suffix}`;
    const maqStageOpen = `stg-maq-open-${suffix}`;
    const maqStageWon = `stg-maq-won-${suffix}`;
    const otherPipeId = `pipe-other-t-${suffix}`;
    const otherStageOpen = `stg-other-open-${suffix}`;

    const valemPipeId = `pipe-vl-t-${suffix}`;
    const valemStageOpen = `stg-vl-open-${suffix}`;
    const valemOpId = `op-vl-t-${suffix}`;
    const valemDealId = `deal-vl-t-${suffix}`;

    const prodSemiId = `prod-semi-${suffix}`;
    const prodPersId = `prod-pers-${suffix}`;
    const blackFieldId = `cf-black-${suffix}`;

    const createdDealIds: string[] = [];
    const createdConvIds: string[] = [];
    const createdContactIds: string[] = [];
    const createdFlowIds: string[] = [];

    let hasMigration0076 = false;
    let previousTecfagSettings: typeof marketingAuditSettings.$inferSelect | null = null;
    let previousCwrPipeId: string | null = null;
    let createdCwrCustomFieldIds: string[] = [];

    beforeAll(async () => {
      // Verifica se migration 0076 está aplicada no Postgres local
      try {
        await db.execute(sql`SELECT 1 FROM marketing_audit_settings LIMIT 1`);
        await db.execute(sql`SELECT 1 FROM marketing_deal_classification_state LIMIT 1`);
        await db.execute(sql`SELECT 1 FROM marketing_cwr_classification_audits LIMIT 1`);
        hasMigration0076 = true;
      } catch {
        hasMigration0076 = false;
        return;
      }

      await db
        .insert(tenants)
        .values([
          { id: tenantId, name: "Tecfag", slug: tenantId, connectionType: "meta" },
          { id: valemTenantId, name: "Valem", slug: valemTenantId, connectionType: "baileys" },
        ])
        .onConflictDoNothing();

      // Snapshot de marketing_audit_settings atual da tecfag para restaurar ao final
      const [existingSettings] = await db
        .select()
        .from(marketingAuditSettings)
        .where(eq(marketingAuditSettings.tenantId, tenantId))
        .limit(1);
      previousTecfagSettings = existingSettings || null;

      // Verifica quais custom fields CWR já existiam antes do teste
      const refsBefore = await resolveCwrCustomFieldRefs(tenantId, { skipCache: true });

      // Operadores e setor de teste
      await db.insert(operators).values([
        {
          id: op1Id,
          tenantId,
          name: `Consultor 1 ${suffix}`,
          email: `cwr1-${suffix}@tecfag.test`,
          passwordHash: "hash-test",
          role: "agent",
          status: "disponivel",
          isOnline: true,
        },
        {
          id: op2Id,
          tenantId,
          name: `Consultor 2 ${suffix}`,
          email: `cwr2-${suffix}@tecfag.test`,
          passwordHash: "hash-test",
          role: "agent",
          status: "disponivel",
          isOnline: true,
        },
        {
          id: sdrActorId,
          tenantId,
          name: `SDR Admin ${suffix}`,
          email: `cwrsdr-${suffix}@tecfag.test`,
          passwordHash: "hash-test",
          role: "admin",
          status: "disponivel",
          isOnline: true,
        },
        {
          id: valemOpId,
          tenantId: valemTenantId,
          name: `Operador Valem ${suffix}`,
          email: `vl-${suffix}@valem.test`,
          passwordHash: "hash-test",
          role: "agent",
          status: "disponivel",
          isOnline: true,
        },
      ]);

      await db.insert(sectors).values({
        id: sectorId,
        tenantId,
        name: `Comercial Test ${suffix}`,
        operatorIds: [op1Id, op2Id],
      });

      // Pipelines de teste
      await db.insert(crmPipelines).values([
        { id: cwrPipeId, tenantId, name: `FUNIL CWR TEST ${suffix}`, orderIndex: 91, isDefault: false },
        { id: maqPipeId, tenantId, name: `FUNIL MÁQUINAS TEST ${suffix}`, orderIndex: 92, isDefault: false },
        { id: otherPipeId, tenantId, name: `FUNIL SUPORTE TEST ${suffix}`, orderIndex: 93, isDefault: false },
        { id: valemPipeId, tenantId: valemTenantId, name: `FUNIL VALEM TEST ${suffix}`, orderIndex: 91, isDefault: false },
      ]);

      await db.insert(crmStages).values([
        { id: cwrStageContatando, tenantId, pipelineId: cwrPipeId, name: "CONTATANDO", orderIndex: 0 },
        { id: maqStageOpen, tenantId, pipelineId: maqPipeId, name: "QUALIFICAÇÃO", orderIndex: 0 },
        { id: maqStageWon, tenantId, pipelineId: maqPipeId, name: "VENDA GANHA", orderIndex: 1, isWinStage: true },
        { id: otherStageOpen, tenantId, pipelineId: otherPipeId, name: "ABERTO", orderIndex: 0 },
        { id: valemStageOpen, tenantId: valemTenantId, pipelineId: valemPipeId, name: "ABERTO", orderIndex: 0 },
      ]);

      // Produtos de catálogo CRM para matching
      await db.insert(crmProducts).values([
        {
          id: prodSemiId,
          tenantId,
          name: "Seladora Contínua Horizontal FR900 Inox",
          sku: "FR900-INOX",
          unitPrice: "4500.00",
          isActive: true,
        },
        {
          id: prodPersId,
          tenantId,
          name: "Envasadora Automática Vertical Personnalité AP8060",
          sku: "AP8060-PERS",
          unitPrice: "85000.00",
          isActive: true,
        },
      ]);

      // Campo customizado 'Máquina Black' para teste de Layer 1b
      await db.insert(crmCustomFieldDefinitions).values({
        id: blackFieldId,
        tenantId,
        entityType: "deal",
        name: `Máquina Black`,
        fieldType: "text",
        options: [],
        pipelineIds: [],
        requiredRule: "never",
        orderIndex: 999,
      }).onConflictDoNothing();

      // Garante campos CWR e habilita marketing_audit_settings apontando para cwrPipeId
      const ensured = await ensureCwrCustomFields(tenantId, { operatorId: sdrActorId });
      if (!refsBefore.semiPersonnaliteField && ensured.semiPersonnaliteField) {
        createdCwrCustomFieldIds.push(ensured.semiPersonnaliteField.id);
      }
      if (!refsBefore.machineInterestField && ensured.machineInterestField) {
        createdCwrCustomFieldIds.push(ensured.machineInterestField.id);
      }

      previousCwrPipeId = previousTecfagSettings?.cwrPipelineId ?? null;
      await upsertMarketingAuditSettings(
        tenantId,
        {
          enabled: true,
          cwrClassificationEnabled: true,
          cwrConfidenceThreshold: 0.85,
          triggerOnValueChange: true,
          triggerOnProductsChange: true,
          triggerOnOwnerChange: true,
          triggerOnDealWon: true,
          reevalDebounceSeconds: 20,
          bulkIgnoreThreshold: 10,
          cwrPipelineId: cwrPipeId,
          semiPersonnaliteFieldId: ensured.semiPersonnaliteField?.id ?? null,
          machineInterestFieldId: ensured.machineInterestField?.id ?? null,
        },
        sdrActorId,
      );

      // Deal Valem para testar isolamento absoluto
      await db.insert(crmDeals).values({
        id: valemDealId,
        tenantId: valemTenantId,
        title: `Negócio Valem ${suffix}`,
        pipelineId: valemPipeId,
        stageId: valemStageOpen,
        originalPipelineId: valemPipeId,
        status: "open",
        operatorId: valemOpId,
        value: "1200.00",
        customFields: {},
      });
    });

    afterAll(async () => {
      if (!hasMigration0076) return;

      // Restaura marketing_audit_settings da tecfag
      if (previousTecfagSettings) {
        await db
          .update(marketingAuditSettings)
          .set({
            enabled: previousTecfagSettings.enabled,
            cwrClassificationEnabled: previousTecfagSettings.cwrClassificationEnabled,
            cwrConfidenceThreshold: previousTecfagSettings.cwrConfidenceThreshold,
            triggerOnValueChange: previousTecfagSettings.triggerOnValueChange,
            triggerOnProductsChange: previousTecfagSettings.triggerOnProductsChange,
            triggerOnOwnerChange: previousTecfagSettings.triggerOnOwnerChange,
            triggerOnDealWon: previousTecfagSettings.triggerOnDealWon,
            reevalDebounceSeconds: previousTecfagSettings.reevalDebounceSeconds,
            bulkIgnoreThreshold: previousTecfagSettings.bulkIgnoreThreshold,
            cwrPipelineId: previousCwrPipeId,
            semiPersonnaliteFieldId: previousTecfagSettings.semiPersonnaliteFieldId,
            machineInterestFieldId: previousTecfagSettings.machineInterestFieldId,
            updatedAt: previousTecfagSettings.updatedAt,
          })
          .where(eq(marketingAuditSettings.tenantId, tenantId));
      } else {
        await db.delete(marketingAuditSettings).where(eq(marketingAuditSettings.tenantId, tenantId));
      }

      const allDeals = [...createdDealIds, valemDealId];
      if (allDeals.length > 0) {
        await db.delete(marketingCwrClassificationAudits).where(inArray(marketingCwrClassificationAudits.dealId, allDeals));
        await db.delete(marketingDealClassificationState).where(inArray(marketingDealClassificationState.dealId, allDeals));
        await db.delete(crmDealProducts).where(inArray(crmDealProducts.dealId, allDeals));
        await db.delete(crmDealActivities).where(inArray(crmDealActivities.dealId, allDeals));
        await db.delete(crmDealEvents).where(inArray(crmDealEvents.dealId, allDeals));
        await db.delete(crmDealContacts).where(inArray(crmDealContacts.dealId, allDeals));
        await db.delete(crmConversationDeals).where(inArray(crmConversationDeals.dealId, allDeals));
        await db.delete(crmDeals).where(inArray(crmDeals.id, allDeals));
      }
      if (createdFlowIds.length > 0) {
        await db.delete(agentFlowStates).where(inArray(agentFlowStates.id, createdFlowIds));
      }
      if (createdConvIds.length > 0) {
        await db.delete(messages).where(inArray(messages.conversationId, createdConvIds));
        await db.delete(conversations).where(inArray(conversations.id, createdConvIds));
      }
      if (createdContactIds.length > 0) {
        await db.delete(contacts).where(inArray(contacts.id, createdContactIds));
      }

      await db.delete(crmProducts).where(inArray(crmProducts.id, [prodSemiId, prodPersId]));
      await db.delete(crmCustomFieldDefinitions).where(eq(crmCustomFieldDefinitions.id, blackFieldId));
      if (createdCwrCustomFieldIds.length > 0) {
        await db
          .delete(crmCustomFieldDefinitions)
          .where(inArray(crmCustomFieldDefinitions.id, createdCwrCustomFieldIds));
      }
      await db.delete(crmStages).where(inArray(crmStages.id, [cwrStageContatando, maqStageOpen, maqStageWon, otherStageOpen, valemStageOpen]));
      await db.delete(crmPipelines).where(inArray(crmPipelines.id, [cwrPipeId, maqPipeId, otherPipeId, valemPipeId]));
      await db.delete(sectors).where(eq(sectors.id, sectorId));
      await db.delete(operators).where(inArray(operators.id, [op1Id, op2Id, sdrActorId, valemOpId]));
    });

    async function createTestDeal(opts: {
      pipelineId?: string;
      originalPipelineId?: string;
      stageId?: string;
      operatorId?: string | null;
      customFields?: Record<string, unknown>;
      title?: string;
    }) {
      const id = `deal-cwr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      const contactId = `cont-cwr-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
      createdDealIds.push(id);
      createdContactIds.push(contactId);

      await db.insert(contacts).values({
        id: contactId,
        tenantId,
        name: `Cliente CWR ${suffix}`,
        phone: `55119${Math.floor(10000000 + Math.random() * 89999999)}`,
      });

      const pipe = opts.pipelineId ?? cwrPipeId;
      await db.insert(crmDeals).values({
        id,
        tenantId,
        title: opts.title ?? `Lead CWR ${suffix}`,
        pipelineId: pipe,
        originalPipelineId: opts.originalPipelineId ?? pipe,
        stageId: opts.stageId ?? cwrStageContatando,
        status: "open",
        operatorId: opts.operatorId === undefined ? op1Id : opts.operatorId,
        value: "1000.00",
        customFields: opts.customFields ?? {},
      });

      await db.insert(crmDealContacts).values({
        id: `dc-${crypto.randomUUID().slice(0, 8)}`,
        tenantId,
        dealId: id,
        contactId,
        role: "buyer",
        isPrimary: true,
      });

      return { dealId: id, contactId };
    }

    it("HITL pre-fill + edição SDR + aprovação grava custom fields no card e audita sdr_edit", async () => {
      if (!hasMigration0076) return;

      const convId = `conv-hitl-${suffix}`;
      const flowId = `flow-hitl-${suffix}`;
      const contactId = `cont-hitl-${suffix}`;
      const dealId = `deal-hitl-${suffix}`;
      createdConvIds.push(convId);
      createdFlowIds.push(flowId);
      createdContactIds.push(contactId);
      createdDealIds.push(dealId);

      await db.insert(contacts).values({
        id: contactId,
        tenantId,
        name: `Maria Indústria ${suffix}`,
        phone: `5511988887777`,
      });
      await db.insert(conversations).values({
        id: convId,
        tenantId,
        contactId,
        contactPhone: "5511988887777",
        queueState: "fila",
        operatorId: null,
      });
      await db.insert(crmDeals).values({
        id: dealId,
        tenantId,
        title: `Maria Indústria ${suffix}`,
        pipelineId: cwrPipeId,
        originalPipelineId: cwrPipeId,
        stageId: cwrStageContatando,
        status: "open",
        operatorId: null,
        customFields: {},
      });
      await db.insert(crmDealContacts).values({
        id: `dc-hitl-${suffix}`,
        tenantId,
        dealId,
        contactId,
        role: "buyer",
        isPrimary: true,
      });
      await db.insert(crmConversationDeals).values({
        id: `cd-hitl-${suffix}`,
        tenantId,
        conversationId: convId,
        dealId,
        origin: "auto_sdr",
        isActive: true,
      });
      await db.insert(agentFlowStates).values({
        id: flowId,
        tenantId,
        conversationId: convId,
        agentType: "sdr",
        currentStep: "Coleta",
        outcome: "in_progress",
        collectedData: {
          "NOME COMPLETO": { value: "Maria Indústria", status: "filled" },
          "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora Contínua FR900", status: "filled" },
        },
        metadata: { localCrmDealId: dealId },
      });

      const route: IndustrialRoute = {
        subflow: "MAQUINAS",
        funnelStage: "maquinas",
        targetFunnel: "Máquinas",
        funnel: "Máquinas",
        needsReview: true,
        reason: "review_catalog_test",
      };

      // 1. Fagner entra em awaiting_approval (mesmo como REVIEW) e preenche automaticamente SEMI + MÁQUINA
      const prepared = await prepareIndustrialApproval(
        db,
        { tenantId, conversationId: convId, flowId, cycle: "cycle-1" },
        {
          route,
          data: {
            "NOME COMPLETO": { value: "Maria Indústria", status: "filled" },
            "MÁQUINA / PEÇA / INTERESSE": { value: "Seladora Contínua Horizontal FR900 Inox", status: "filled" },
          },
          clientName: "Maria Indústria",
          companyName: "Alimentos Maria Ltda",
          contactId,
        },
      );

      expect(prepared.prepared).toBe(true);
      expect(prepared.suggestion?.suggestedSemiPersonnalite).toBe("Semi");
      expect(prepared.suggestion?.suggestedMachineOfInterest).toBeTruthy();

      const actor = { id: sdrActorId, name: "SDR Admin", role: "admin", canAccessSdr: true };

      // 2. SDR edita livremente antes de aprovar
      const edited = await updatePendingApprovalClassification(db, tenantId, actor, {
        conversationId: convId,
        semiPersonnalite: "Personnalité",
        machineOfInterest: "Envasadora Automática Vertical Personnalité AP8060",
      });
      expect(edited.success).toBe(true);
      expect(edited.semiPersonnalite).toBe("Personnalité");

      // 3. SDR aprova e transfere o lead para op1 no FUNIL MÁQUINAS
      const approved = await approveIndustrialTriage(db, tenantId, actor, {
        conversationId: convId,
        sectorId,
        operatorId: op1Id,
        pipelineId: maqPipeId,
        stageId: maqStageOpen,
        targetFunnel: "Máquinas",
        sendClientConfirmation: false,
      });

      expect(approved.success).toBe(true);
      expect(approved.deal?.dealId).toBe(dealId);

      // Verifica custom fields gravados no card
      const [dealAfter] = await db
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, dealId)));
      const refs = await resolveCwrCustomFieldRefs(tenantId, { skipCache: true });
      const parsedFields = readDealCwrClassification(
        refs,
        (dealAfter?.customFields as Record<string, unknown>) || {},
      );
      expect(parsedFields.semiPersonnalite).toBe("Personnalité");
      expect(parsedFields.machineOfInterest).toBe("Envasadora Automática Vertical Personnalité AP8060");

      // Verifica auditoria sdr_edit registrada
      const audits = await db
        .select()
        .from(marketingCwrClassificationAudits)
        .where(
          and(
            eq(marketingCwrClassificationAudits.tenantId, tenantId),
            eq(marketingCwrClassificationAudits.dealId, dealId),
          ),
        );
      expect(audits.length).toBeGreaterThanOrEqual(1);
      expect(audits[0].triggerType).toBe("sdr_edit");
      expect(audits[0].status).toBe("applied");
      expect(audits[0].previousLine).toBe("Semi");
      expect(audits[0].newLine).toBe("Personnalité");
    });

    it("agendamento de 4 triggers faz coalescing/debounce, respeita loop immunity, bulk guard, pre-transfer e isolamento Valem", async () => {
      if (!hasMigration0076) return;

      // Deal transferido que originou no FUNIL CWR (hoje movido para FUNIL MÁQUINAS)
      const { dealId } = await createTestDeal({
        pipelineId: maqPipeId,
        originalPipelineId: cwrPipeId,
        stageId: maqStageOpen,
        operatorId: op1Id,
      });

      // 1. Loop immunity: origens internas são ignoradas
      await scheduleCwrClassificationReeval(tenantId, dealId, "value_changed", {
        origin: "fagner_mkt_reeval",
      });
      await scheduleCwrClassificationReeval(tenantId, dealId, "products_changed", {
        origin: "sdr_hitl_approval",
      });
      await scheduleCwrClassificationReeval(tenantId, dealId, "owner_changed", {
        origin: "operator_delete_custody",
      });
      const [afterIgnored] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, dealId),
          ),
        );
      expect(afterIgnored).toBeUndefined();

      // 2. Bulk guard: batchSize >= 10 ignorado
      await scheduleCwrClassificationReeval(tenantId, dealId, "owner_changed", {
        origin: "crm_bulk_update",
        batchSize: 10,
      });
      const [afterBulk] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, dealId),
          ),
        );
      expect(afterBulk).toBeUndefined();

      // 3. Coalescing dos 4 triggers em 1 janela de debounce
      await scheduleCwrClassificationReeval(tenantId, dealId, "value_changed", { origin: "crm" });
      await scheduleCwrClassificationReeval(tenantId, dealId, "products_changed", { origin: "crm" });
      await scheduleCwrClassificationReeval(tenantId, dealId, "owner_changed", { origin: "crm" });
      await scheduleCwrClassificationReeval(tenantId, dealId, "deal_won", { origin: "crm" });

      const [state] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, dealId),
          ),
        );
      expect(state).toBeDefined();
      expect(state.nextReevalAt).not.toBeNull();
      const pending = Array.isArray(state.pendingTriggers) ? state.pendingTriggers : [];
      expect(pending).toContain("value_changed");
      expect(pending).toContain("products_changed");
      expect(pending).toContain("owner_changed");
      expect(pending).toContain("deal_won");

      // 4. Pre-transfer guard (sem operatorId): ignorado
      const { dealId: preTransferDeal } = await createTestDeal({
        pipelineId: cwrPipeId,
        originalPipelineId: cwrPipeId,
        operatorId: null,
      });
      await scheduleCwrClassificationReeval(tenantId, preTransferDeal, "value_changed", {
        origin: "crm",
      });
      const [preState] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, preTransferDeal),
          ),
        );
      expect(preState).toBeUndefined();

      // 5. Non-CWR guard (funil de suporte que nunca passou pelo CWR): ignorado
      const { dealId: nonCwrDeal } = await createTestDeal({
        pipelineId: otherPipeId,
        originalPipelineId: otherPipeId,
        stageId: otherStageOpen,
        operatorId: op1Id,
      });
      await scheduleCwrClassificationReeval(tenantId, nonCwrDeal, "deal_won", { origin: "crm" });
      const [nonCwrState] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, nonCwrDeal),
          ),
        );
      expect(nonCwrState).toBeUndefined();

      // 6. Isolamento absoluto do tenant Valem (zero impacto)
      await scheduleCwrClassificationReeval(valemTenantId, valemDealId, "deal_won", {
        origin: "crm",
      });
      const valemStates = await db
        .select()
        .from(marketingDealClassificationState)
        .where(eq(marketingDealClassificationState.tenantId, valemTenantId));
      expect(valemStates.length).toBe(0);
    });

    it("processDueCwrReevaluations aplica Layer 1 determinístico, respeita manual lock e enfileira baixa confiança para aprovação", async () => {
      if (!hasMigration0076) return;

      const { dealId } = await createTestDeal({
        pipelineId: maqPipeId,
        originalPipelineId: cwrPipeId,
        stageId: maqStageOpen,
        operatorId: op1Id,
      });

      // Classificação inicial como Semi
      await writeDealCwrClassification(
        tenantId,
        dealId,
        { semiPersonnalite: "Semi", machineOfInterest: "Seladora FR900" },
        { origin: "sdr_hitl_approval" },
      );

      // Adiciona produto Personnalité via crmService (testando também o hook real de addDealProduct!)
      await crmService.addDealProduct(tenantId, dealId, op1Id, {
        productId: prodPersId,
        name: "Envasadora Automática Vertical Personnalité AP8060",
        quantity: 1,
        unitPrice: 85000,
      });

      // Força vencimento imediato da janela de debounce
      await scheduleCwrClassificationReeval(tenantId, dealId, "products_changed", {
        origin: "crm_deal_product_added",
      });
      await db
        .update(marketingDealClassificationState)
        .set({ nextReevalAt: new Date(Date.now() - 5_000) })
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, dealId),
          ),
        );

      const batchResult = await processDueCwrReevaluations(15);
      expect(batchResult.processed).toBeGreaterThanOrEqual(1);
      expect(batchResult.applied).toBeGreaterThanOrEqual(1);

      // Verifica que os campos do card foram atualizados para Personnalité
      const [dealAfterProduct] = await db
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, dealId)));
      const refs = await resolveCwrCustomFieldRefs(tenantId, { skipCache: true });
      const parsedAfterProduct = readDealCwrClassification(
        refs,
        (dealAfterProduct?.customFields as Record<string, unknown>) || {},
      );
      expect(parsedAfterProduct.semiPersonnalite).toBe("Personnalité");

      // Testa Manual Lock -> novo trigger grava skipped_locked sem agendar reavaliação
      await setDealClassificationLock(tenantId, dealId, true, sdrActorId, "Travado pelo gestor MKT");
      await scheduleCwrClassificationReeval(tenantId, dealId, "deal_won", { origin: "crm" });

      const lockedAudits = await db
        .select()
        .from(marketingCwrClassificationAudits)
        .where(
          and(
            eq(marketingCwrClassificationAudits.tenantId, tenantId),
            eq(marketingCwrClassificationAudits.dealId, dealId),
            eq(marketingCwrClassificationAudits.status, "skipped_locked"),
          ),
        );
      expect(lockedAudits.length).toBe(1);

      const [lockedState] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, dealId),
          ),
        );
      expect(lockedState?.manualLocked).toBe(true);
      expect(lockedState?.nextReevalAt).toBeNull();

      // Testa Layer 1b (Máquina Black custom field) sem produtos
      const { dealId: blackDealId } = await createTestDeal({
        pipelineId: cwrPipeId,
        originalPipelineId: cwrPipeId,
        operatorId: op1Id,
        customFields: { [blackFieldId]: "CES5050" },
      });
      const blackEval = await evaluateDealCwrClassification(tenantId, blackDealId, {
        allowAi: false,
        catalogOverride: SAMPLE_CATALOG,
      });
      expect(blackEval.method).toBe("deterministic_black");
      expect(blackEval.line).toBe("Semi");
      expect(blackEval.catalogMachineId).toBe("m-ces5050");

      // Testa baixa confiança (< 0.85) -> pending_review + resolveClassificationAudit("approve") com override + lockAfter
      const { dealId: lowConfDealId } = await createTestDeal({
        pipelineId: maqPipeId,
        originalPipelineId: cwrPipeId,
        stageId: maqStageOpen,
        operatorId: op2Id,
      });
      const lowEval = await evaluateDealCwrClassification(tenantId, lowConfDealId, {
        allowAi: true,
        catalogOverride: SAMPLE_CATALOG,
        aiSuggestOverride: async () => ({
          line: "Personnalité",
          machineOfInterest: "Linha especial sob consulta",
          catalogMachineId: null,
          confidence: 0.62,
          rationale: "Informações parciais na conversa",
        }),
      });
      expect(lowEval.method).toBe("vertex_ai");
      expect(lowEval.confidence).toBe(0.62);
      expect(lowEval.line).toBe("Personnalité");

      // Insere auditoria pending_review e resolve com aprovação + override + lockAfter
      const reviewAuditId = `cwr-aud-rev-${suffix}`;
      await db.insert(marketingCwrClassificationAudits).values({
        id: reviewAuditId,
        tenantId,
        dealId: lowConfDealId,
        triggerType: "value_changed",
        status: "pending_review",
        previousLine: null,
        newLine: lowEval.line,
        previousMachine: null,
        newMachine: lowEval.machineOfInterest,
        confidence: lowEval.confidence,
        rationale: lowEval.rationale,
      });

      const resolved = await resolveClassificationAudit(tenantId, reviewAuditId, "approve", sdrActorId, {
        overrideLine: "Ambos",
        overrideMachine: "FR900 + AP8060",
        lockAfter: true,
        note: "Confirmado com consultor comercial",
      });
      expect(resolved.status).toBe("approved");
      expect(resolved.applied).toBe(true);

      const [lowDealAfter] = await db
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, lowConfDealId)));
      const parsedLowDeal = readDealCwrClassification(
        refs,
        (lowDealAfter?.customFields as Record<string, unknown>) || {},
      );
      expect(parsedLowDeal.semiPersonnalite).toBe("Ambos");
      expect(parsedLowDeal.machineOfInterest).toBe("FR900 + AP8060");

      const [lowStateAfter] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, lowConfDealId),
          ),
        );
      expect(lowStateAfter?.manualLocked).toBe(true);
    });

    it("regressão Letícia: nunca envia setor/nome do vendedor no prompt, lê mediaInterpretation de áudios e bloqueia/limpa cards em funis não-comerciais", async () => {
      if (!hasMigration0076) return;

      // 1. Regressão Manoel Bernardo: prompt NÃO contém ownerDivision/ownerSectors/ownerName e INCLUI transcrição de áudio
      const { dealId: audioDealId, contactId: audioContactId } = await createTestDeal({
        pipelineId: cwrPipeId,
        originalPipelineId: cwrPipeId,
        stageId: cwrStageContatando,
        operatorId: op1Id,
        title: `Manoel Áudio ${suffix}`,
      });
      const audioConvId = `conv-audio-cwr-${suffix}`;
      createdConvIds.push(audioConvId);
      await db.insert(conversations).values({
        id: audioConvId,
        tenantId,
        contactId: audioContactId,
        contactPhone: "554399998888",
        queueState: "meus",
        operatorId: op1Id,
      });
      await db.insert(crmConversationDeals).values({
        id: `cd-audio-${suffix}`,
        tenantId,
        conversationId: audioConvId,
        dealId: audioDealId,
        origin: "crm",
        isActive: true,
      });
      await db.insert(messages).values({
        id: `msg-audio-${suffix}`,
        tenantId,
        conversationId: audioConvId,
        senderType: "client",
        senderName: "Manoel Teste",
        content: "[MEDIA:audio]med_audio_test_123",
        mediaInterpretation:
          "Eu pretendo comprar duas máquinas para condimentos: uma manual para folha de louro e uma 100% automática para pimenta.",
        isInternalNote: false,
        sentAt: new Date(),
      });

      let capturedPrompt = "";
      const audioEval = await evaluateDealCwrClassification(tenantId, audioDealId, {
        triggerType: "owner_changed",
        allowAi: true,
        catalogOverride: SAMPLE_CATALOG,
        aiSuggestOverride: async (prompt) => {
          capturedPrompt = prompt;
          return {
            line: "Ambos",
            machineOfInterest: "Empacotadora manual + Empacotadora automática para condimentos",
            catalogMachineId: null,
            confidence: 0.92,
            rationale: "Cliente descreveu no áudio interesse em uma máquina manual e uma 100% automática.",
          };
        },
      });

      expect(audioEval.line).toBe("Ambos");
      expect(capturedPrompt).toContain("uma manual para folha de louro e uma 100% automática");
      expect(capturedPrompt).not.toContain("ownerDivision");
      expect(capturedPrompt).not.toContain("ownerSectors");
      expect(capturedPrompt).not.toContain("ownerName");
      expect(capturedPrompt).not.toContain(`Consultor 1 ${suffix}`);

      // 2. Regressão Nidia severo: card que NASCEU no FUNIL CWR mas foi movido para FUNIL SUPORTE TEST
      //    NÃO deve agendar reavaliação pelos 4 gatilhos
      const { dealId: movedToSupportDealId } = await createTestDeal({
        pipelineId: otherPipeId,
        originalPipelineId: cwrPipeId,
        stageId: otherStageOpen,
        operatorId: op1Id,
        title: `Nidia Suporte ${suffix}`,
      });
      await scheduleCwrClassificationReeval(tenantId, movedToSupportDealId, "owner_changed", {
        origin: "crm",
      });
      const [movedState] = await db
        .select()
        .from(marketingDealClassificationState)
        .where(
          and(
            eq(marketingDealClassificationState.tenantId, tenantId),
            eq(marketingDealClassificationState.dealId, movedToSupportDealId),
          ),
        );
      expect(movedState).toBeUndefined();

      // 3. Regressão HITL não-comercial: prepareIndustrialApproval em PECAS/3_AT retorna null
      //    e approveIndustrialTriage para FUNIL SUPORTE limpa campos CWR prévios sem gravar auditoria
      const supConvId = `conv-sup-hitl-${suffix}`;
      const supFlowId = `flow-sup-hitl-${suffix}`;
      const supContactId = `cont-sup-hitl-${suffix}`;
      const supDealId = `deal-sup-hitl-${suffix}`;
      createdConvIds.push(supConvId);
      createdFlowIds.push(supFlowId);
      createdContactIds.push(supContactId);
      createdDealIds.push(supDealId);

      await db.insert(contacts).values({
        id: supContactId,
        tenantId,
        name: `Nidia Teste ${suffix}`,
        phone: "5521999900001",
      });
      await db.insert(conversations).values({
        id: supConvId,
        tenantId,
        contactId: supContactId,
        contactPhone: "5521999900001",
        queueState: "fila",
        operatorId: null,
      });
      await db.insert(crmDeals).values({
        id: supDealId,
        tenantId,
        title: `Nidia Teste ${suffix}`,
        pipelineId: cwrPipeId,
        originalPipelineId: cwrPipeId,
        stageId: cwrStageContatando,
        status: "open",
        operatorId: null,
        customFields: {},
      });
      // Simula um card CWR que já tinha Semi gravado anteriormente
      await writeDealCwrClassification(
        tenantId,
        supDealId,
        { semiPersonnalite: "Semi", machineOfInterest: "Seladora DZ280/2SE" },
        { origin: "sdr_hitl_approval" },
      );
      await db.insert(crmDealContacts).values({
        id: `dc-sup-hitl-${suffix}`,
        tenantId,
        dealId: supDealId,
        contactId: supContactId,
        role: "buyer",
        isPrimary: true,
      });
      await db.insert(crmConversationDeals).values({
        id: `cd-sup-hitl-${suffix}`,
        tenantId,
        conversationId: supConvId,
        dealId: supDealId,
        origin: "auto_sdr",
        isActive: true,
      });
      await db.insert(agentFlowStates).values({
        id: supFlowId,
        tenantId,
        conversationId: supConvId,
        agentType: "sdr",
        currentStep: "Coleta",
        outcome: "in_progress",
        collectedData: {
          "NOME COMPLETO": { value: "Nidia Teste", status: "filled" },
          SOLICITAÇÃO: { value: "Verificar status de entrega do pedido 0087784", status: "filled" },
        },
        metadata: { localCrmDealId: supDealId },
      });

      const nonCommRoute: IndustrialRoute = {
        subflow: "POS_VENDA",
        funnelStage: "pos_venda",
        targetFunnel: "Pós-Venda",
        funnel: "Pós-Venda",
        needsReview: false,
        reason: "post_sale_test",
      };
      const preparedNonComm = await prepareIndustrialApproval(
        db,
        { tenantId, conversationId: supConvId, flowId: supFlowId, cycle: "cycle-sup" },
        {
          route: nonCommRoute,
          data: {
            "NOME COMPLETO": { value: "Nidia Teste", status: "filled" },
            SOLICITAÇÃO: { value: "Verificar status de entrega do pedido 0087784", status: "filled" },
          },
          clientName: "Nidia Teste",
          companyName: "",
          contactId: supContactId,
        },
      );
      expect(preparedNonComm.prepared).toBe(true);
      expect(preparedNonComm.suggestion?.suggestedSemiPersonnalite).toBeNull();
      expect(preparedNonComm.suggestion?.suggestedMachineOfInterest).toBeNull();

      const actor = { id: sdrActorId, name: "SDR Admin", role: "admin", canAccessSdr: true };
      const approvedNonComm = await approveIndustrialTriage(db, tenantId, actor, {
        conversationId: supConvId,
        sectorId,
        operatorId: op1Id,
        pipelineId: otherPipeId,
        stageId: otherStageOpen,
        targetFunnel: "Pós-Venda",
        sendClientConfirmation: false,
      });
      expect(approvedNonComm.success).toBe(true);

      const [supDealAfter] = await db
        .select()
        .from(crmDeals)
        .where(and(eq(crmDeals.tenantId, tenantId), eq(crmDeals.id, supDealId)));
      const refsAfter = await resolveCwrCustomFieldRefs(tenantId, { skipCache: true });
      const parsedSupAfter = readDealCwrClassification(
        refsAfter,
        (supDealAfter?.customFields as Record<string, unknown>) || {},
      );
      expect(parsedSupAfter.semiPersonnalite).toBeNull();
      expect(parsedSupAfter.machineOfInterest).toBeNull();

      const supAudits = await db
        .select()
        .from(marketingCwrClassificationAudits)
        .where(
          and(
            eq(marketingCwrClassificationAudits.tenantId, tenantId),
            eq(marketingCwrClassificationAudits.dealId, supDealId),
          ),
        );
      expect(supAudits.length).toBe(0);
    });
  },
);
