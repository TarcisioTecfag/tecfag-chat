import { describe, expect, it } from "bun:test";
import { crmDealActivities, crmDeals, messages } from "../src/db/schema";
import { extractAuditOriginFromStoredRecord } from "../src/lib/audit/audit-context";
import { formatDealEvent } from "../src/lib/crm/deal-event-format";
import {
  classifyDealActivityAuthor,
  RD_IMPORT_AUTHOR_LABEL,
  RD_MARKETING_AUTHOR_LABEL,
  resolveDealEventAuthor,
  resolveStructuredNoteDisplayTitle,
} from "../src/lib/crm/timeline-authorship";
import { getAiPersona } from "../src/lib/ai-persona";
import { appendIndustrialJournal } from "../src/lib/triage/industrial-triage-journal-store";

describe("CRM Timeline Authorship — isolamento multi-tenant e correção de autoria", () => {
  const fagner = getAiPersona("tecfag");
  const valentina = getAiPersona("valem");

  it("nunca atribui notas importadas do RD Station (note-rd-*) ao responsável humano do card", () => {
    const res = classifyDealActivityAuthor({
      id: "note-rd-6abce899ac90c3002851b4a3",
      title: "Histórico / Informações Complementares (RD Station)",
      description: "Problema: A correia nova quebrou/estourou imediatamente após a instalação.",
      operatorId: "op-1793810331796",
      operatorName: "Isabella Inhesta",
      operatorAvatar: "https://example.com/isabella.png",
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });

    expect(res.authorName).toBe(RD_IMPORT_AUTHOR_LABEL);
    expect(res.authorAvatar).toBeNull();
    expect(res.isRdImport).toBe(true);
    expect(res.isAiAuthor).toBe(false);
  });

  it("atribui 'Resumo da Triagem — Fagner' (chat-note-fappr-*) e 'Briefing final da triagem' (brief-*) à persona de IA do tenant", () => {
    const approvalSummaryTecfag = classifyDealActivityAuthor({
      id: "chat-note-fappr-33d064dbfed137c20111c8d792a8343e",
      title: `Resumo da Triagem — ${fagner.name}`,
      description: "📋 **Resumo da Triagem — Aprovação SDR**\nO cliente precisa de peça.",
      operatorId: null,
      operatorName: null,
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });
    expect(approvalSummaryTecfag.authorName).toBe("Fagner");
    expect(approvalSummaryTecfag.authorAvatar).toBe(fagner.avatarUrl);
    expect(approvalSummaryTecfag.isAiAuthor).toBe(true);

    const briefingTecfag = classifyDealActivityAuthor({
      id: "brief-triage-note-e5c7004efa2c50db85332b3a32fe1eb1e86244d6",
      title: "Briefing final da triagem",
      description: "BRIEFING FINAL DA TRIAGEM\nDestino: Peças",
      operatorId: null,
      operatorName: null,
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });
    expect(briefingTecfag.authorName).toBe("Fagner");
    expect(briefingTecfag.isAiAuthor).toBe(true);

    // Garante que o tenant valem usa Valentina (nunca Fagner)
    const briefingValem = classifyDealActivityAuthor({
      id: "brief-triage-note-valem-123",
      title: "Briefing final da triagem",
      description: "BRIEFING FINAL DA TRIAGEM",
      operatorId: null,
      operatorName: null,
      aiPersonaName: valentina.name,
      aiPersonaAvatarUrl: valentina.avatarUrl,
    });
    expect(briefingValem.authorName).toBe("Valentina");
    expect(briefingValem.authorAvatar).toBe(valentina.avatarUrl);
    expect(briefingValem.isAiAuthor).toBe(true);
  });

  it("preserva autoria humana na aprovação SDR e na revisão humana da triagem", () => {
    const sdrApprovalNote = classifyDealActivityAuthor({
      id: "act-note-1796989062148-e610ff",
      title: "Triagem Fagner aprovada por Isabella Inhesta",
      description: "Triagem realizada por Fagner (IA) e aprovada por Isabella Inhesta.",
      operatorId: "op-1793810331796",
      operatorName: "Isabella Inhesta",
      operatorAvatar: "https://example.com/isabella.png",
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });
    expect(sdrApprovalNote.authorName).toBe("Isabella Inhesta");
    expect(sdrApprovalNote.isAiAuthor).toBe(false);

    const humanReviewBrief = classifyDealActivityAuthor({
      id: "brief-triage-review-123",
      title: "Revisão humana da triagem",
      description: "Dados revisados por operador",
      operatorId: "op-1793810331796",
      operatorName: "Isabella Inhesta",
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });
    expect(humanReviewBrief.authorName).toBe("Isabella Inhesta");
    expect(humanReviewBrief.isAiAuthor).toBe(false);
  });

  it("resolve títulos estruturados para exibição na timeline sem alterar notas manuais genéricas", () => {
    expect(resolveStructuredNoteDisplayTitle({ title: "Anotação", isNote: true })).toEqual({
      noteTaskCompletionTitle: null,
      noteDisplayTitle: null,
    });

    expect(
      resolveStructuredNoteDisplayTitle({
        title: "Conclusão da tarefa: Ligar para cliente",
        isNote: true,
      }),
    ).toEqual({
      noteTaskCompletionTitle: "Ligar para cliente",
      noteDisplayTitle: null,
    });

    expect(
      resolveStructuredNoteDisplayTitle({
        title: "Resumo da Triagem — Fagner",
        isNote: true,
      }),
    ).toEqual({
      noteTaskCompletionTitle: null,
      noteDisplayTitle: "Resumo da Triagem — Fagner",
    });
  });

  it("impede que meta.actorName='Sistema' apague operador humano real em eventos de auditoria", () => {
    const ev = resolveDealEventAuthor({
      eventType: "created",
      operatorId: "op-maria",
      operatorName: null,
      actorType: "human",
      sourceChannel: "crm_ui",
      storedActorName: "Sistema",
      metadata: { actorName: "Sistema", actorType: "human", sourceChannel: "crm_ui" },
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
      lookupOperator: (id) =>
        id === "op-maria"
          ? { name: "Maria Vitoria", avatar: "https://example.com/maria.png" }
          : null,
    });

    expect(ev.authorName).toBe("Maria Vitoria");
    expect(ev.authorAvatar).toBe("https://example.com/maria.png");

    const extracted = extractAuditOriginFromStoredRecord(
      {
        actorType: "human",
        sourceChannel: "crm_ui",
        actorName: "Sistema",
        operatorId: "op-maria",
        operatorName: "Maria Vitoria",
        metadata: { actorName: "Sistema" },
      },
      "tecfag",
    );
    expect(extracted.actorName).toBe("Maria Vitoria");
  });

  it("atribui eventos de deduplicação RD Marketing (ev-rd-merge-*) a 'RD Marketing' e não à Isabella", () => {
    const ev = resolveDealEventAuthor({
      eventType: "note_added",
      operatorId: "op-1793810331796",
      operatorName: "Isabella Inhesta",
      metadata: { origin: "rd_webhook_dedup_sdr" },
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });

    expect(ev.authorName).toBe(RD_MARKETING_AUTHOR_LABEL);
    expect(ev.authorAvatar).toBeNull();
    expect(ev.isRdMarketingOrigin).toBe(true);
  });

  it("atribui eventos auto_sdr_cwr e auto_site_whatsapp_handoff à persona de IA e import_rd ao RD Station", () => {
    const cwrEv = resolveDealEventAuthor({
      eventType: "created",
      operatorId: null,
      metadata: { origin: "auto_sdr_cwr", actorType: "ai_sdr", actorName: "Fagner" },
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });
    expect(cwrEv.authorName).toBe("Fagner");
    expect(cwrEv.isAiOrigin).toBe(true);

    const rdImportEv = resolveDealEventAuthor({
      eventType: "created",
      operatorId: null,
      sourceChannel: "import",
      metadata: { origin: "import_rd", rdDealId: "6abce899ac90c3002851b4a3" },
      aiPersonaName: fagner.name,
      aiPersonaAvatarUrl: fagner.avatarUrl,
    });
    expect(rdImportEv.authorName).toBe(RD_IMPORT_AUTHOR_LABEL);
    expect(rdImportEv.isRdImportOrigin).toBe(true);
  });

  it("formata eventos created (import_rd) e note_added (rd_webhook_dedup_sdr) com textos claros", () => {
    const emptyStages = new Map<string, string>();
    const emptyOps = new Map<string, string>();

    const rdCreated = formatDealEvent(
      {
        eventType: "created",
        metadata: { origin: "import_rd", rdDealId: "6abce899ac90c3002851b4a3" },
      },
      emptyStages,
      emptyOps,
    );
    expect(rdCreated.title).toBe("Negociação importada do RD Station");
    expect(rdCreated.description).toBe("ID original RD: 6abce899ac90c3002851b4a3");

    const rdMerge = formatDealEvent(
      {
        eventType: "note_added",
        metadata: {
          origin: "rd_webhook_dedup_sdr",
          text: "Lead RD Marketing vinculado ao card já aberto pelo atendimento WhatsApp/SDR.",
        },
      },
      emptyStages,
      emptyOps,
    );
    expect(rdMerge.title).toBe("Conversão RD Marketing vinculada ao card");
    expect(rdMerge.description).toContain("Lead RD Marketing vinculado");
  });

  it("appendIndustrialJournal espelha 'Briefing final da triagem' via snapshot.dealId mesmo sem conversation_deal_contexts", async () => {
    const insertedActivities: Array<Record<string, unknown>> = [];
    const startedAt = "2026-12-10T15:23:18.000Z";
    const completedAt = "2026-12-10T15:29:01.000Z";

    const fakeTx = {
      select: () => ({
        from: (table: unknown) => {
          const chain: Record<string, unknown> = {
            innerJoin: () => chain,
            where: () => chain,
            orderBy: () => chain,
            limit: async () => {
              if (table === messages) return [];
              if (table === crmDeals) return [{ id: "deal-1796916245252-67fbd0" }];
              // conversations check
              return [{ id: "conv-rdc-559181870623" }];
            },
          };
          return chain;
        },
      }),
      insert: (table: unknown) => ({
        values: (val: Record<string, unknown>) => ({
          onConflictDoNothing: () => {
            if (table === crmDealActivities) {
              insertedActivities.push(val);
              return Promise.resolve();
            }
            return {
              returning: async () => [{ id: String(val.id) }],
            };
          },
        }),
      }),
    };

    const flowBefore = {
      id: "fs-sdr-tecfag-conv-rdc-559181870623",
      tenantId: "tecfag",
      conversationId: "conv-rdc-559181870623",
      startedAt,
      lastInteractionAt: startedAt,
      completedAt: null,
      outcome: "in_progress",
      currentStep: "Aguardando Aprovação SDR",
      collectedData: {
        "NOME COMPLETO": { value: "Girlene", status: "filled" },
      },
      metadata: { subflow: "PECAS", targetFunnel: "Peças" },
    };

    const flowAfter = {
      ...flowBefore,
      lastInteractionAt: completedAt,
      completedAt,
      outcome: "transferred",
      currentStep: "Concluído",
      metadata: {
        subflow: "PECAS",
        targetFunnel: "Peças",
        handoffReceipt: {
          cycle: startedAt,
          result: {
            status: "transferred",
            operator: { id: "op-keicy", name: "Keicy Cardoso" },
            deal: { dealId: "deal-1796916245252-67fbd0" },
          },
        },
      },
    };

    const savedId = await appendIndustrialJournal(
      fakeTx as unknown as Parameters<typeof appendIndustrialJournal>[0],
      flowBefore,
      flowAfter,
      "handoff",
      "approved:op-isabella",
    );

    expect(savedId).toBeTruthy();
    expect(insertedActivities.length).toBe(1);
    expect(insertedActivities[0]?.dealId).toBe("deal-1796916245252-67fbd0");
    expect(insertedActivities[0]?.title).toBe("Briefing final da triagem");
    expect(insertedActivities[0]?.operatorId).toBeNull();
    expect(String(insertedActivities[0]?.id)).toStartWith("brief-");
  });
});
