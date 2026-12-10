import { describe, expect, test } from "bun:test";
import {
  buildDealUpdatePayload,
  doesDealFieldApplyToPipeline,
  doesInlineDealEditChangeOwner,
  extractDealCustomFieldsByFieldId,
  normalizeCustomFieldDefs,
  normalizeDealCustomFields,
  type CustomFieldDef,
} from "../src/components/crm/ConversationDealsPanel";
import {
  isManualTransferReasonRequired,
  validateManualTransferReason,
} from "../src/lib/crm/manual-transfer-reason";
import { parseJsonArray, validateFieldValues } from "../src/lib/crm/custom-fields";

describe("ConversationDealsPanel inline edit resilience", () => {
  test("normalizes customFieldDefinitions when options and pipelineIds arrive as JSON strings from PostgreSQL", () => {
    const rawFromApi = [
      {
        id: "cf-segmento",
        name: "Segmento",
        fieldType: "single",
        options: JSON.stringify([
          { id: "opt-ind", label: "Indústria" },
          { id: "opt-com", label: "Comércio" },
        ]),
        allPipelines: false,
        pipelineIds: JSON.stringify(["pipe-tecfag-vendas"]),
      },
      {
        id: "cf-interesse",
        name: "Interesses",
        fieldType: "multiple",
        options: '[{"id":"opt-1","label":"Seladora"},{"id":"opt-2","label":"Envasadora"}]',
        allPipelines: true,
        pipelineIds: "[]",
      },
    ];

    const normalized = normalizeCustomFieldDefs(rawFromApi);
    expect(normalized).toHaveLength(2);
    expect(Array.isArray(normalized[0].options)).toBe(true);
    expect(normalized[0].options).toEqual([
      { id: "opt-ind", label: "Indústria" },
      { id: "opt-com", label: "Comércio" },
    ]);
    expect(Array.isArray(normalized[0].pipelineIds)).toBe(true);
    expect(normalized[0].pipelineIds).toEqual(["pipe-tecfag-vendas"]);

    // Verify .map() works without throwing TypeError: n.map is not a function
    const mappedLabels = (normalized[0].options as any[]).map((o) => o.label);
    expect(mappedLabels).toEqual(["Indústria", "Comércio"]);
  });

  test("doesDealFieldApplyToPipeline handles serialized pipelineIds and normalized pipeline slugs", () => {
    const def: CustomFieldDef = {
      id: "cf-1",
      name: "Origem Técnica",
      fieldType: "text",
      allPipelines: false,
      pipelineIds: JSON.stringify(["pipe-tecfag-comercial-2-0"]) as unknown as string[],
    };

    expect(doesDealFieldApplyToPipeline(def, "pipe-comercial")).toBe(true);
    expect(doesDealFieldApplyToPipeline(def, "pipe-outro")).toBe(false);
  });

  test("extractDealCustomFieldsByFieldId normalizes JSON string customFields and converts multiple fields to string arrays", () => {
    const defs: CustomFieldDef[] = [
      {
        id: "cf-1",
        name: "Urgência",
        fieldType: "single",
        options: [{ id: "alta", label: "Alta" }],
        allPipelines: true,
      },
      {
        id: "cf-2",
        name: "Máquinas",
        fieldType: "multiple",
        options: [
          { id: "m1", label: "Seladora" },
          { id: "m2", label: "Datador" },
        ],
        allPipelines: true,
      },
    ];

    const rawCustomFields = JSON.stringify({
      Urgência: "alta",
      "cf-2": "m1",
      legacy_rd_key: "ignored",
    });

    expect(normalizeDealCustomFields(rawCustomFields)).toEqual({
      Urgência: "alta",
      "cf-2": "m1",
      legacy_rd_key: "ignored",
    });

    const extracted = extractDealCustomFieldsByFieldId(rawCustomFields, defs);
    expect(extracted).toEqual({
      "cf-1": "alta",
      "cf-2": ["m1"],
    });
  });

  test("buildDealUpdatePayload sends only changed stage/pipeline/status and changed custom fields", () => {
    const defs: CustomFieldDef[] = [
      {
        id: "cf-1",
        name: "Urgência",
        fieldType: "single",
        options: [
          { id: "alta", label: "Alta" },
          { id: "baixa", label: "Baixa" },
        ],
        allPipelines: true,
      },
    ];

    const originalDeal = {
      id: "deal-1",
      title: "Negócio Antigo",
      value: "1500.00",
      pipelineId: "pipe-1",
      stageId: "stg-1",
      operatorId: "op-1",
      status: "open",
      customFields: {
        "cf-1": "alta",
        legacy_unmapped_field: "valor-antigo",
      },
    };

    // Case 1: Only title and value edited — stageId, pipelineId, status and customFields are omitted
    const payloadTitleOnly = buildDealUpdatePayload(
      originalDeal,
      {
        title: "Negócio Atualizado",
        value: "2500",
        pipelineId: "pipe-1",
        stageId: "stg-1",
        operatorId: "op-1",
        status: "open",
        customFields: { "cf-1": "alta" },
      },
      defs
    );

    expect(payloadTitleOnly).toEqual({
      title: "Negócio Atualizado",
      value: 2500,
      operatorId: "op-1",
    });
    expect(payloadTitleOnly.stageId).toBeUndefined();
    expect(payloadTitleOnly.status).toBeUndefined();
    expect(payloadTitleOnly.customFields).toBeUndefined();

    // Case 2: Custom field and stage changed — included in payload
    const payloadWithChanges = buildDealUpdatePayload(
      originalDeal,
      {
        title: "Negócio Atualizado",
        value: "2500",
        pipelineId: "pipe-1",
        stageId: "stg-2",
        operatorId: "__none__",
        status: "won",
        customFields: { "cf-1": "baixa" },
      },
      defs
    );

    expect(payloadWithChanges).toEqual({
      title: "Negócio Atualizado",
      value: 2500,
      operatorId: null,
      stageId: "stg-2",
      status: "won",
      customFields: { "cf-1": "baixa" },
    });
  });

  test("backend validateFieldValues handles definitions whose options and pipelineIds are JSON strings", () => {
    const definitions: any[] = [
      {
        id: "cf-single",
        tenantId: "tecfag",
        entityType: "deal",
        name: "Canal",
        fieldType: "single",
        options: JSON.stringify([{ id: "opt-whats", label: "WhatsApp" }]),
        required: false,
        requiredRule: "always",
        requiredFromStageId: null,
        isUnique: false,
        visibleOnCreate: true,
        allPipelines: false,
        pipelineIds: JSON.stringify(["pipe-1"]),
        sortOrder: 0,
        createdAt: new Date(),
        archivedAt: null,
      },
    ];

    expect(parseJsonArray(definitions[0].options)).toEqual([
      { id: "opt-whats", label: "WhatsApp" },
    ]);

    const validated = validateFieldValues(
      definitions,
      { "cf-single": "opt-whats" },
      { pipelineId: "pipe-1" }
    );
    expect(validated).toEqual({ "cf-single": "opt-whats" });
  });

  test("permite editar livremente valor, etapa e campos customizados de negociação pausada sem exigir retomada de status", () => {
    const defs: CustomFieldDef[] = [
      {
        id: "cf-obs",
        name: "Observação Comercial",
        fieldType: "text",
        allPipelines: true,
      },
    ];

    const pausedDeal = {
      id: "deal-paused-1",
      title: "Envasadora Pausada",
      value: "12000.00",
      pipelineId: "pipe-1",
      stageId: "stg-1",
      operatorId: "op-1",
      status: "paused",
      customFields: { "cf-obs": "Aguardando retorno" },
    };

    const payloadKeepPaused = buildDealUpdatePayload(
      pausedDeal,
      {
        title: "Envasadora Pausada (Revisada)",
        value: "14900",
        pipelineId: "pipe-1",
        stageId: "stg-2",
        operatorId: "op-1",
        status: "paused",
        customFields: { "cf-obs": "Novo valor enviado mesmo pausada" },
      },
      defs,
    );

    expect(payloadKeepPaused).toEqual({
      title: "Envasadora Pausada (Revisada)",
      value: 14900,
      operatorId: "op-1",
      stageId: "stg-2",
      customFields: { "cf-obs": "Novo valor enviado mesmo pausada" },
    });
    expect(payloadKeepPaused.status).toBeUndefined();

    const payloadDirectWin = buildDealUpdatePayload(
      pausedDeal,
      {
        title: "Envasadora Pausada",
        value: "14900",
        pipelineId: "pipe-1",
        stageId: "stg-2",
        operatorId: "op-1",
        status: "won",
        customFields: { "cf-obs": "Aguardando retorno" },
      },
      defs,
    );

    expect(payloadDirectWin.status).toBe("won");
    expect(payloadDirectWin.value).toBe(14900);
  });

  test("R5 inline owner transfer: includes transferReasonCode/Text only when operator changes and enforces tecfag vs valem isolation", () => {
    const originalDeal = {
      id: "deal-r5",
      title: "Pedro Gomes",
      value: "0",
      pipelineId: "pipe-1793994432208-hydey",
      stageId: "stg-1793994508179-bvbn",
      operatorId: "op-sdr",
      status: "open",
      customFields: {},
    };

    expect(doesInlineDealEditChangeOwner(originalDeal, "op-sdr")).toBe(false);
    expect(doesInlineDealEditChangeOwner(originalDeal, "op-seller")).toBe(true);
    expect(doesInlineDealEditChangeOwner(originalDeal, "__none__")).toBe(true);
    expect(doesInlineDealEditChangeOwner({ operatorId: null }, "__none__")).toBe(false);
    expect(doesInlineDealEditChangeOwner({ operatorId: null }, "op-seller")).toBe(true);

    // Tenant isolation: industrial (tecfag) requires reason, valem does not
    expect(isManualTransferReasonRequired("tecfag")).toBe(true);
    expect(isManualTransferReasonRequired("valem")).toBe(false);

    // When owner changes with valid R5 reason, payload carries transferReasonCode and transferReasonText
    const payloadOwnerChanged = buildDealUpdatePayload(
      originalDeal,
      {
        title: "Pedro Gomes",
        value: "0",
        pipelineId: "pipe-1793994432208-hydey",
        stageId: "stg-1794403548284-0wds",
        operatorId: "op-seller",
        status: "open",
        customFields: {},
        transferReasonCode: "qualificacao_sdr_concluida",
        transferReasonText: "  Lead qualificado para máquina semi  ",
      },
      [],
    );
    expect(payloadOwnerChanged.operatorId).toBe("op-seller");
    expect(payloadOwnerChanged.stageId).toBe("stg-1794403548284-0wds");
    expect(payloadOwnerChanged.transferReasonCode).toBe("qualificacao_sdr_concluida");
    expect(payloadOwnerChanged.transferReasonText).toBe("Lead qualificado para máquina semi");

    const check = validateManualTransferReason({
      reasonCode: payloadOwnerChanged.transferReasonCode,
      reasonText: payloadOwnerChanged.transferReasonText,
    });
    expect(check.ok).toBe(true);

    // When owner does NOT change, residual transfer reason fields are NOT sent
    const payloadSameOwner = buildDealUpdatePayload(
      originalDeal,
      {
        title: "Pedro Gomes (Editado)",
        value: "0",
        pipelineId: "pipe-1793994432208-hydey",
        stageId: "stg-1793994508179-bvbn",
        operatorId: "op-sdr",
        status: "open",
        customFields: {},
        transferReasonCode: "qualificacao_sdr_concluida",
        transferReasonText: "Texto residual",
      },
      [],
    );
    expect(payloadSameOwner.transferReasonCode).toBeUndefined();
    expect(payloadSameOwner.transferReasonText).toBeUndefined();
  });
});
