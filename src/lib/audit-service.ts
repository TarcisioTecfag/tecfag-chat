import { runtimeSingleton } from "./runtime-singleton";
/**
 * Audit Service — Pipeline de Auditoria Executiva de Atendimentos por IA
 *
 * Singleton que processa auditorias de atendimentos comerciais via Vertex AI (Gemini),
 * cruzando transcrição completa (incluindo transcrições de áudio), métricas de SLA e
 * contexto da negociação no CRM.
 */

import { db } from "../db";
import crypto from "node:crypto";
import {
  aiConversationAudits,
  aiMissingPartsSignals,
  messages,
  conversations,
  contacts,
  operators,
  responseTimeLogs,
  operatorDailyMetrics,
  tenants,
} from "../db/schema";
import { eq, and, isNotNull, sql, or, isNull, lte, notInArray } from "drizzle-orm";
import { isSdrTenant } from "./ai-persona";
import {
  getAuditPlaybookForProfile,
  buildAuditJsonSchema,
} from "./audit-playbook";
import {
  computeCycleBusinessSlaMetrics,
  parseAuditManagerAck,
  resolveFactualLongResponseGap,
  selectActiveAuditCycleMessages,
  shouldPreserveManagerAckOnReaudit,
  validateMissingPartSignalFactual,
} from "./audit-cycle-policy";
import { getBrtDateKey } from "./operator-presence";
import {
  resolveConversationAuditProfile,
  type SectorReportProfile,
} from "./gestao-scope";
import { classifyNpsBand } from "./gestao-period";
import {
  listActiveRecurrenceCategories,
  formatRecurrencePromptBlock,
  normalizeMachineModelForTenant,
  normalizePartName,
} from "./recurrence-taxonomy";

export type AuditPillarScores = {
  agility: number;
  qualification: number;
  objectionHandling: number;
  closingNextStep: number;
};

export type AuditRecurrencePayload = {
  categoryKey: string | null;
  subtheme: string | null;
  machineModel: string | null;
  issueResolved: boolean | null;
};

export type AuditMissingPartPayload = {
  partName: string;
  partType?: "peca" | "insumo" | "equipamento" | string;
  machineModel?: string | null;
  evidenceQuote: string;
  confidence?: number;
};

export type AuditResult = {
  performanceScore: number;
  npsScore?: number | null;
  npsReason?: string | null;
  clientSentiment: "satisfeito" | "neutro" | "frustrado";
  hadLongResponseGap: boolean;
  hadMissedObjection: boolean;
  hadRudeLanguage: boolean;
  hadNoFollowUp: boolean;
  pillarScores?: AuditPillarScores;
  detectedStage?: string;
  commercialRiskLevel?: "baixo" | "medio" | "alto" | "critico";
  recurrence?: AuditRecurrencePayload | null;
  missingParts?: AuditMissingPartPayload[] | null;
  summary: string;
  strengths: string;
  weaknesses: string;
  actionableInsight: string;
  coachingMessageSuggestion?: string;
};

function extractRows<T = any>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && Array.isArray((result as any).rows)) {
    return (result as any).rows as T[];
  }
  return [];
}

function clampScore(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function computeFallbackPillarScores(params: {
  performanceScore: number | null;
  hadLongResponseGap: boolean;
  hadMissedObjection: boolean;
  hadRudeLanguage: boolean;
  hadNoFollowUp: boolean;
  rawAiResponse?: any;
}): AuditPillarScores {
  const base = clampScore(params.performanceScore, 75);
  const rawPillars = params.rawAiResponse?.pillarScores;

  const defaultAgility = params.hadLongResponseGap ? Math.max(25, base - 22) : Math.min(100, base + 6);
  const defaultQual = params.hadRudeLanguage ? Math.max(30, base - 18) : base;
  const defaultObj = params.hadMissedObjection ? Math.max(25, base - 24) : Math.min(100, base + 4);
  const defaultClosing = params.hadNoFollowUp ? Math.max(25, base - 22) : Math.min(100, base + 5);

  return {
    agility: clampScore(rawPillars?.agility, defaultAgility),
    qualification: clampScore(rawPillars?.qualification, defaultQual),
    objectionHandling: clampScore(rawPillars?.objectionHandling, defaultObj),
    closingNextStep: clampScore(rawPillars?.closingNextStep, defaultClosing),
  };
}

export class AuditService {
  private static instance: AuditService;
  private jobInterval: ReturnType<typeof setInterval> | null = null;
  private inactiveScanInterval: ReturnType<typeof setInterval> | null = null;
  private initialScanTimeout: ReturnType<typeof setTimeout> | null = null;
  private isRunning = false;
  private isProcessing = false;
  private isInactiveScanning = false;
  private pendingImmediateRun = false;
  private initialAutoScanDoneByTenant = new Set<string>();

  private constructor() {
    console.log("[AuditService] Inicializado. Usará Vertex AI para auditorias multi-tenant.");
  }

  static getInstance(): AuditService {
    if (!AuditService.instance) {
      AuditService.instance = runtimeSingleton("AuditService", () => new AuditService());
    }
    return AuditService.instance;
  }

  /** Inicia o job de auditoria. Idempotente. */
  start() {
    if (this.isRunning) {
      this.triggerImmediateRun();
      return;
    }
    this.isRunning = true;

    console.log("[AuditService] Iniciando job de auditoria (intervalo: 3min)...");

    // Libera eventuais auditorias que ficaram em 'processing' de um container anterior
    void db
      .update(aiConversationAudits)
      .set({
        status: "pending",
        leaseToken: null,
        leaseUntil: null,
      })
      .where(eq(aiConversationAudits.status, "processing"))
      .then(() => {
        this.triggerImmediateRun();
      })
      .catch(() => {
        this.triggerImmediateRun();
      });

    this.jobInterval = setInterval(
      () => {
        this.runAuditBatch().catch((e) =>
          console.error("[AuditService] Erro no batch periódico:", e),
        );
      },
      3 * 60 * 1000,
    );

    // Varredura automática contínua (últimos 30 dias) a cada 15 min:
    // enfileira atendimentos finalizados OU conversas inativas há >= 24h sem NPS IA,
    // sem depender de clique manual do gestor e sem auditar chats ativos em andamento.
    this.initialScanTimeout = setTimeout(() => {
      this.initialScanTimeout = null;
      this.runInactiveAutoScan().catch((e) =>
        console.error("[AuditService] Erro no auto-scan inicial:", e),
      );
    }, 45_000);

    this.inactiveScanInterval = setInterval(
      () => {
        this.runInactiveAutoScan().catch((e) =>
          console.error("[AuditService] Erro no auto-scan 30d:", e),
        );
      },
      15 * 60 * 1000,
    );

    console.log(
      "[AuditService] ✓ Job iniciado (batch 3min + auto-scan 30d finalizados/24h a cada 15min).",
    );
  }

  stop() {
    if (this.jobInterval) clearInterval(this.jobInterval);
    if (this.inactiveScanInterval) clearInterval(this.inactiveScanInterval);
    if (this.initialScanTimeout) clearTimeout(this.initialScanTimeout);
    this.jobInterval = null;
    this.inactiveScanInterval = null;
    this.initialScanTimeout = null;
    this.isRunning = false;
  }

  /**
   * Varredura automática controlada dos últimos 30 dias.
   * Captura atendimentos já finalizados OU conversas inativas há >= 24h que ainda não
   * possuem NPS IA nativo (ou que receberam novas mensagens após a última auditoria),
   * limitando a 20 por tenant/ciclo para manter custo e carga da Vertex AI constantes.
   */
  async runInactiveAutoScan(): Promise<void> {
    if (this.isInactiveScanning) return;
    this.isInactiveScanning = true;
    try {
      const companies = await db.select({ id: tenants.id }).from(tenants);
      for (const { id: tenantId } of companies.filter((c) => isSdrTenant(c.id))) {
        const res = await db.execute(sql`
          WITH recent_conv_stats AS (
            SELECT
              m.conversation_id,
              COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type IN ('client', 'agent'))::int AS visible_cnt,
              COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'client')::int AS client_cnt,
              COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'agent')::int AS agent_cnt,
              MAX(m.sent_at) FILTER (WHERE m.is_internal_note = false AND m.sender_type IN ('client', 'agent')) AS last_msg_at
            FROM messages m
            WHERE m.tenant_id = ${tenantId}
              AND COALESCE(m.provider, '') <> 'rd_conversas'
              AND m.sent_at >= NOW() - INTERVAL '30 days'
            GROUP BY m.conversation_id
            HAVING COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type IN ('client', 'agent')) >= 3
               AND COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'client') >= 1
               AND COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'agent') >= 1
          )
          SELECT
            c.id AS conversation_id,
            c.operator_id,
            ct.name AS contact_name,
            COALESCE(s.report_profile, 'comercial') AS sector_profile
          FROM recent_conv_stats rcs
          JOIN conversations c
            ON c.id = rcs.conversation_id AND c.tenant_id = ${tenantId}
          LEFT JOIN contacts ct
            ON ct.id = c.contact_id AND ct.tenant_id = c.tenant_id
          LEFT JOIN sectors s
            ON s.id = c.sector_id AND s.tenant_id = c.tenant_id
          LEFT JOIN ai_conversation_audits a
            ON a.conversation_id = c.id AND a.tenant_id = c.tenant_id
          WHERE COALESCE(a.status, '') != 'dismissed_test'
            AND LOWER(TRIM(COALESCE(ct.name, ''))) NOT IN ('teste', 'test', 'contato teste')
            AND (
              c.queue_state = 'finalizados'
              OR rcs.last_msg_at <= NOW() - INTERVAL '24 hours'
            )
            AND (
              a.id IS NULL
              OR (a.status = 'done' AND a.nps_score IS NULL)
              OR (
                a.status = 'done'
                AND a.audited_at IS NOT NULL
                AND rcs.last_msg_at > a.audited_at + INTERVAL '30 minutes'
              )
              OR (
                a.status = 'error'
                AND (
                  (
                    COALESCE(a.error_message, '') NOT ILIKE '%muito curta%'
                    AND COALESCE(a.error_message, '') NOT ILIKE '%legado%'
                    AND COALESCE(a.error_message, '') NOT ILIKE '%rd_conversas%'
                    AND COALESCE(a.error_message, '') NOT ILIKE '%sem interação de consultor humano%'
                    AND COALESCE(a.audited_at, a.created_at) <= NOW() - INTERVAL '30 minutes'
                  )
                  OR rcs.last_msg_at > COALESCE(a.audited_at, a.created_at) + INTERVAL '10 minutes'
                )
              )
            )
          ORDER BY
            CASE
              WHEN a.id IS NULL THEN 0
              WHEN a.status = 'done' AND a.nps_score IS NULL THEN 1
              ELSE 2
            END,
            CASE WHEN COALESCE(s.report_profile, 'comercial') IN ('pos_venda', 'pecas') THEN 0 ELSE 1 END,
            rcs.last_msg_at DESC
          LIMIT 20
        `);

        const rows = extractRows<{
          conversation_id: string;
          operator_id: string | null;
          contact_name: string | null;
        }>(res);

        for (const row of rows) {
          await this.enqueueAudit({
            tenantId,
            conversationId: row.conversation_id,
            operatorId: row.operator_id,
            contactName: row.contact_name,
            force: false,
          });
        }
      }
    } catch (e: any) {
      console.warn("[AuditService] Aviso no runInactiveAutoScan:", e?.message);
    } finally {
      this.isInactiveScanning = false;
    }
  }

  /** Dispara um ciclo de processamento imediatamente em background sem bloquear a requisição. */
  triggerImmediateRun() {
    if (this.isProcessing) {
      this.pendingImmediateRun = true;
      return;
    }
    void this.runAuditBatch().catch((e) =>
      console.error("[AuditService] Erro no batch imediato:", e),
    );
  }

  /**
   * Auto-descoberta inicial por tenant: se o tenant ainda não possui nenhuma auditoria
   * registrada, varre automaticamente os atendimentos recentes elegíveis para popular
   * o painel da Diretoria sem exigir clique manual em "Finalizar".
   */
  async ensureInitialTenantScan(tenantId: string) {
    if (!isSdrTenant(tenantId)) return;
    if (this.initialAutoScanDoneByTenant.has(tenantId)) return;
    this.initialAutoScanDoneByTenant.add(tenantId);

    try {
      const existingCountRes = await db.execute(sql`
        SELECT COUNT(*)::int AS cnt
        FROM ai_conversation_audits
        WHERE tenant_id = ${tenantId}
      `);
      const cnt = Number(extractRows<{ cnt: number }>(existingCountRes)[0]?.cnt ?? 0);
      if (cnt === 0) {
        await this.scanAndEnqueueEligibleConversations(tenantId, { limit: 12 });
      }
    } catch (e: any) {
      console.warn(`[AuditService] Falha no ensureInitialTenantScan(${tenantId}):`, e?.message);
    }
  }

  /**
   * Processa até 5 auditorias pendentes por ciclo por tenant.
   */
  private async runAuditBatch() {
    if (this.isProcessing) {
      this.pendingImmediateRun = true;
      return;
    }
    this.isProcessing = true;

    try {
      const companies = await db.select({ id: tenants.id }).from(tenants);
      for (const { id: tenantId } of companies.filter((company) => isSdrTenant(company.id))) {
        const eligible = or(
          eq(aiConversationAudits.status, "pending"),
          and(
            eq(aiConversationAudits.status, "processing"),
            or(
              isNull(aiConversationAudits.leaseUntil),
              lte(aiConversationAudits.leaseUntil, new Date()),
            ),
          ),
        );
        const pending = await db
          .select()
          .from(aiConversationAudits)
          .where(and(eq(aiConversationAudits.tenantId, tenantId), eligible))
          .orderBy(aiConversationAudits.createdAt)
          .limit(6);

        if (pending.length === 0) {
          continue;
        }

        if (pending.length >= 6) {
          // Há mais itens na fila: agenda próximo lote contínuo ao término deste
          this.pendingImmediateRun = true;
        }

        console.log(`[AuditService] Processando ${pending.length} auditoria(s) no tenant ${tenantId}...`);

        const claimedAudits: Array<{
          audit: (typeof pending)[number];
          token: string;
        }> = [];

        for (const audit of pending) {
          const token = crypto.randomUUID();
          const [claimed] = await db
            .update(aiConversationAudits)
            .set({
              status: "processing",
              leaseToken: token,
              leaseUntil: new Date(Date.now() + 2 * 60_000),
            })
            .where(
              and(
                eq(aiConversationAudits.tenantId, tenantId),
                eq(aiConversationAudits.id, audit.id),
                eligible,
              ),
            )
            .returning({ id: aiConversationAudits.id });
          if (!claimed) continue;
          claimedAudits.push({ audit, token });
        }

        // Processa em sub-lotes paralelos de até 3 auditorias simultâneas
        const CONCURRENCY = 3;
        for (let i = 0; i < claimedAudits.length; i += CONCURRENCY) {
          const chunk = claimedAudits.slice(i, i + CONCURRENCY);
          await Promise.all(
            chunk.map(({ audit, token }) =>
              this.processAudit(
                audit.id,
                audit.conversationId,
                audit.tenantId,
                audit.operatorId,
                audit.contactName,
                token,
              ),
            ),
          );
        }
      }
    } finally {
      this.isProcessing = false;
      if (this.pendingImmediateRun) {
        this.pendingImmediateRun = false;
        setTimeout(() => this.triggerImmediateRun(), 250);
      }
    }
  }

  /**
   * Hidrata nome do contato e operador real da conversa quando ausentes.
   */
  private async resolveConversationMetadata(
    tenantId: string,
    conversationId: string,
    currentOperatorId: string | null,
    currentContactName: string | null,
  ): Promise<{
    operatorId: string | null;
    contactName: string | null;
    contactId: string | null;
    sectorId: string | null;
  }> {
    let operatorId = currentOperatorId;
    let contactName =
      currentContactName && currentContactName.trim() !== "" && currentContactName !== "Desconhecido"
        ? currentContactName.trim()
        : null;
    let contactId: string | null = null;
    let sectorId: string | null = null;

    try {
      const metaRes = await db.execute(sql`
        SELECT
          c.operator_id AS conv_operator_id,
          c.sector_id AS conv_sector_id,
          c.contact_id AS contact_id,
          ct.name AS contact_name,
          ct.wallet_operator_id AS wallet_operator_id
        FROM conversations c
        LEFT JOIN contacts ct
          ON ct.id = c.contact_id AND ct.tenant_id = c.tenant_id
        WHERE c.id = ${conversationId}
          AND c.tenant_id = ${tenantId}
        LIMIT 1
      `);
      const row = extractRows<{
        conv_operator_id: string | null;
        conv_sector_id: string | null;
        contact_id: string | null;
        contact_name: string | null;
        wallet_operator_id: string | null;
      }>(metaRes)[0];

      if (row) {
        contactId = row.contact_id ?? null;
        sectorId = row.conv_sector_id ?? null;
        if (!contactName && row.contact_name) {
          contactName = row.contact_name;
        }
        if (!operatorId) {
          operatorId = row.conv_operator_id || row.wallet_operator_id || null;
        }
      }

      if (!operatorId) {
        // Fallback: descobre o operador que mais enviou mensagens na conversa
        const opFromMsgRes = await db.execute(sql`
          SELECT o.id AS operator_id
          FROM messages m
          JOIN operators o
            ON o.tenant_id = m.tenant_id
           AND LOWER(TRIM(o.name)) = LOWER(TRIM(m.sender_name))
          WHERE m.tenant_id = ${tenantId}
            AND m.conversation_id = ${conversationId}
            AND m.sender_type = 'agent'
            AND m.is_internal_note = false
          GROUP BY o.id
          ORDER BY COUNT(*) DESC
          LIMIT 1
        `);
        const msgOp = extractRows<{ operator_id: string }>(opFromMsgRes)[0];
        if (msgOp?.operator_id) {
          operatorId = msgOp.operator_id;
        }
      }
    } catch (e: any) {
      console.warn("[AuditService] Erro ao resolver metadata da conversa:", e?.message);
    }

    return { operatorId, contactName, contactId, sectorId };
  }

  /**
   * Coleta contexto de CRM (Negociação, Empresa, Valor, Funil, Etapa, Status) para enriquecer o prompt da IA.
   */
  private async buildCrmContextForPrompt(
    tenantId: string,
    conversationId: string,
    contactId: string | null,
  ): Promise<string> {
    try {
      const contactClause = contactId
        ? sql`OR EXISTS (
            SELECT 1 FROM crm_deal_contacts dc
            WHERE dc.tenant_id = d.tenant_id
              AND dc.deal_id = d.id
              AND dc.contact_id = ${contactId}
          )`
        : sql``;

      const dealRes = await db.execute(sql`
        SELECT
          d.title,
          d.value,
          d.status,
          d.loss_reason,
          p.name AS pipeline_name,
          s.name AS stage_name,
          acc.name AS account_name
        FROM crm_deals d
        LEFT JOIN crm_pipelines p
          ON p.id = d.pipeline_id AND p.tenant_id = d.tenant_id
        LEFT JOIN crm_stages s
          ON s.id = d.stage_id AND s.tenant_id = d.tenant_id
        LEFT JOIN crm_accounts acc
          ON acc.id = d.account_id AND acc.tenant_id = d.tenant_id
        WHERE d.tenant_id = ${tenantId}
          AND (
            EXISTS (
              SELECT 1 FROM conversation_deal_contexts cdc
              WHERE cdc.tenant_id = d.tenant_id
                AND cdc.conversation_id = ${conversationId}
                AND cdc.current_deal_id = d.id
            )
            OR EXISTS (
              SELECT 1 FROM crm_conversation_deals ccd
              WHERE ccd.tenant_id = d.tenant_id
                AND ccd.conversation_id = ${conversationId}
                AND ccd.deal_id = d.id
                AND ccd.is_active = true
            )
            ${contactClause}
          )
        ORDER BY
          CASE d.status WHEN 'open' THEN 0 WHEN 'won' THEN 1 WHEN 'lost' THEN 2 ELSE 3 END,
          d.updated_at DESC
        LIMIT 2
      `);

      const rows = extractRows<{
        title: string;
        value: string | number | null;
        status: string;
        loss_reason: string | null;
        pipeline_name: string | null;
        stage_name: string | null;
        account_name: string | null;
      }>(dealRes);

      if (rows.length === 0) {
        return "Nenhuma negociação ativa vinculada no CRM para este atendimento.";
      }

      return rows
        .map((d, idx) => {
          const amountNum = Number(d.value ?? 0);
          const amountFmt =
            amountNum > 0
              ? amountNum.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
              : "Valor ainda não preenchido";
          const statusPt =
            d.status === "won"
              ? "VENDA GANHA"
              : d.status === "lost"
              ? `NEGOCIAÇÃO PERDIDA${d.loss_reason ? ` (Motivo: ${d.loss_reason})` : ""}`
              : d.status === "paused"
              ? "PAUSADA"
              : "EM ANDAMENTO";
          return (
            `Negociação ${idx + 1}: "${d.title}" | Empresa: ${d.account_name || "Não informada"} | ` +
            `Valor: ${amountFmt} | Funil: ${d.pipeline_name || "Padrão"} > Etapa: ${d.stage_name || "Inicial"} | Status CRM: ${statusPt}`
          );
        })
        .join("\n");
    } catch {
      return "Contexto de CRM indisponível.";
    }
  }

  /**
   * Coleta as regras aprendidas e correções registradas pela Diretoria no tenant
   * para calibrar continuamente as próximas avaliações da Vertex AI.
   */
  private async buildLearnedCalibrationContext(tenantId: string): Promise<string> {
    try {
      const rulesRes = await db.execute(sql`
        SELECT
          contact_name,
          performance_score,
          raw_ai_response->'directorReview'->>'verdict' AS verdict,
          raw_ai_response->'directorReview'->>'comment' AS comment,
          raw_ai_response->'directorReview'->>'learnedRule' AS learned_rule,
          (raw_ai_response->'directorReview'->>'originalAiScore')::int AS original_score,
          (raw_ai_response->'directorReview'->>'adjustedScore')::int AS adjusted_score,
          raw_ai_response->'directorReview'->>'reviewedByOperatorName' AS reviewer_name
        FROM ai_conversation_audits
        WHERE tenant_id = ${tenantId}
          AND status != 'dismissed_test'
          AND raw_ai_response->'directorReview' IS NOT NULL
          AND raw_ai_response->'directorReview'->>'verdict' IN ('rejected_wrong', 'approved_with_caveats')
          AND COALESCE(TRIM(raw_ai_response->'directorReview'->>'comment'), '') <> ''
        ORDER BY COALESCE(
          (raw_ai_response->'directorReview'->>'reviewedAt')::timestamptz,
          audited_at,
          created_at
        ) DESC
        LIMIT 15
      `);

      const rows = extractRows<{
        contact_name: string | null;
        performance_score: number | null;
        verdict: string;
        comment: string;
        learned_rule: string | null;
        original_score: number | null;
        adjusted_score: number | null;
        reviewer_name: string | null;
      }>(rulesRes);

      if (rows.length === 0) return "";

      const lines = rows.map((r, idx) => {
        const typeLabel =
          r.verdict === "rejected_wrong"
            ? "CORREÇÃO DE ERRO DA IA"
            : "RESSALVA DE CALIBRAÇÃO DA DIRETORIA";
        const scoreNote =
          r.original_score !== null &&
          r.adjusted_score !== null &&
          r.original_score !== r.adjusted_score
            ? ` (Nota corrigida pela Diretoria de ${r.original_score} para ${r.adjusted_score}/100)`
            : "";
        const ruleText = (r.learned_rule || r.comment || "").trim();
        return `${idx + 1}. [${typeLabel}${scoreNote} — Avaliador: ${r.reviewer_name || "Diretoria"}]: "${ruleText}"`;
      });

      return (
        `\n## MEMÓRIA DE APRENDIZADO & CALIBRAÇÃO DA DIRETORIA (REGRAS APRENDIDAS)\n` +
        `A Diretoria revisou auditorias anteriores e ensinou as seguintes diretrizes práticas de avaliação. ` +
        `Você DEVE absorver essas regras e nunca repetir os erros apontados abaixo:\n` +
        lines.join("\n") +
        `\n`
      );
    } catch (e: any) {
      console.warn("[AuditService] Aviso ao carregar regras aprendidas da Diretoria:", e?.message);
      return "";
    }
  }

  /**
   * Processa uma auditoria individual do início ao fim.
   */
  private async processAudit(
    auditId: string,
    conversationId: string,
    tenantId: string,
    initialOperatorId: string | null,
    initialContactName: string | null,
    leaseToken: string,
  ) {
    try {
      // Verifica se já existe revisão/calibração da Diretoria nesta auditoria (para preservá-la e usá-la na reavaliação)
      const existingAuditRows = await db
        .select({ rawAiResponse: aiConversationAudits.rawAiResponse })
        .from(aiConversationAudits)
        .where(
          and(
            eq(aiConversationAudits.id, auditId),
            eq(aiConversationAudits.tenantId, tenantId),
          ),
        )
        .limit(1);
      const existingRaw = (existingAuditRows[0]?.rawAiResponse as any) ?? null;
      const existingDirectorReview = existingRaw?.directorReview ?? null;
      const existingManagerAck = parseAuditManagerAck(existingRaw?.managerAck);

      const resolved = await this.resolveConversationMetadata(
        tenantId,
        conversationId,
        initialOperatorId,
        initialContactName,
      );
      const operatorId = resolved.operatorId;
      const contactName = resolved.contactName;

      // 1. Coleta a transcrição e recorta estritamente para o ciclo ativo nativo
      //    (exclui legado `rd_conversas` e chamados antigos separados por > 14 dias)
      const msgs = await db
        .select({
          senderType: messages.senderType,
          senderName: messages.senderName,
          content: messages.content,
          mediaInterpretation: messages.mediaInterpretation,
          sentAt: messages.sentAt,
          isInternalNote: messages.isInternalNote,
          provider: messages.provider,
        })
        .from(messages)
        .where(and(eq(messages.tenantId, tenantId), eq(messages.conversationId, conversationId)))
        .orderBy(messages.sentAt);

      const cycle = selectActiveAuditCycleMessages(msgs);

      if (!cycle.eligible || !cycle.cycleStartAt) {
        await db
          .update(aiConversationAudits)
          .set({
            operatorId,
            contactName,
            leaseToken: null,
            leaseUntil: null,
            status: "error",
            errorMessage:
              cycle.ineligibleReason ||
              "Transcrição muito curta para auditoria (menos de 3 mensagens visíveis entre cliente e consultor).",
          })
          .where(
            and(
              eq(aiConversationAudits.id, auditId),
              eq(aiConversationAudits.tenantId, tenantId),
              eq(aiConversationAudits.leaseToken, leaseToken),
            ),
          );
        return;
      }

      const visibleMsgs = cycle.cycleMessages;

      // 2. Coleta métricas de SLA do ciclo ativo + perfil do setor + contexto CRM em paralelo
      const [slaLogs, crmContext, learnedCalibrationContext, profileMeta, activeCategories] =
        await Promise.all([
          db
            .select({
              responseTimeSeconds: responseTimeLogs.responseTimeSeconds,
              isOverdue: responseTimeLogs.isOverdue,
            })
            .from(responseTimeLogs)
            .where(
              and(
                eq(responseTimeLogs.tenantId, tenantId),
                eq(responseTimeLogs.conversationId, conversationId),
                isNotNull(responseTimeLogs.responseTimeSeconds),
                sql`${responseTimeLogs.clientMessageAt} >= ${cycle.cycleStartAt.toISOString()}::timestamptz`,
              ),
            ),
          this.buildCrmContextForPrompt(tenantId, conversationId, resolved.contactId),
          this.buildLearnedCalibrationContext(tenantId),
          resolveConversationAuditProfile(tenantId, operatorId, resolved.sectorId),
          listActiveRecurrenceCategories(tenantId).catch(() => []),
        ]);

      const slaMetrics = computeCycleBusinessSlaMetrics(
        visibleMsgs,
        slaLogs,
        profileMeta.auditProfile,
      );

      // 3. Monta a transcrição formatada do ciclo ativo distinguindo CLIENTE, BOT AUTOMÁTICO e CONSULTOR
      const transcript = visibleMsgs
        .map((m) => {
          const role =
            m.senderType === "client"
              ? "CLIENTE"
              : m.senderType === "bot"
                ? "BOT AUTOMÁTICO"
                : "CONSULTOR";
          const time = new Date(m.sentAt).toLocaleString("pt-BR", {
            timeZone: "America/Sao_Paulo",
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          });
          const rawContent = m.content || "";
          const formattedContent = m.mediaInterpretation
            ? rawContent.startsWith("[MEDIA:audio]") || rawContent.startsWith("[LOCAL_MEDIA:audio:")
              ? `[Áudio transcrito: "${m.mediaInterpretation}"]`
              : `${rawContent} [Transcrição/Interpretação de mídia: "${m.mediaInterpretation}"]`
            : rawContent;
          return `[${time}] ${role} (${m.senderName}): ${formattedContent}`;
        })
        .join("\n");

      // 4. Monta as métricas de SLA (horário comercial), Contexto CRM e Memória de Aprendizado
      const slaContext = slaMetrics.formattedSlaContext;

      const specificDirectorInstruction =
        existingDirectorReview && existingDirectorReview.comment
          ? `\n## DIRETRIZ ESPECÍFICA DA DIRETORIA PARA ESTE ATENDIMENTO\n` +
            `O Diretor (${existingDirectorReview.reviewedByOperatorName || "Diretoria"}) revisou a avaliação anterior deste atendimento ` +
            `(${existingDirectorReview.verdict === "rejected_wrong" ? "apontando ERRO na avaliação anterior da IA" : "apontando RESSALVA importante"}) ` +
            `e registrou a seguinte orientação obrigatória: "${existingDirectorReview.comment}".` +
            (existingDirectorReview.adjustedScore !== null && existingDirectorReview.adjustedScore !== undefined
              ? ` Nota de referência indicada pelo Diretor: ${existingDirectorReview.adjustedScore}/100.`
              : "") +
            ` Refaça o diagnóstico absorvendo fielmente o apontamento do Diretor.\n`
          : "";

      // 5. Monta o prompt completo parametrizado por tenant + perfil do setor + taxonomia de recorrência
      const categoriesBlock =
        activeCategories.length > 0 ? formatRecurrencePromptBlock(activeCategories) : undefined;
      const prompt = buildAuditPrompt(
        tenantId,
        transcript,
        slaContext,
        crmContext,
        learnedCalibrationContext + specificDirectorInstruction,
        {
          auditProfile: profileMeta.auditProfile,
          sectorName: profileMeta.sectorName,
          categoriesBlock,
          primaryOperatorName: cycle.primaryHumanAgentName,
        },
      );

      // 6. Chama o Gemini passando o contexto de custo correto para o painel financeiro
      const result = await this.callGemini(prompt, tenantId, conversationId);
      if (!result) throw new Error("Vertex AI retornou resposta vazia ou inválida.");

      const finalPerformanceScore =
        existingDirectorReview?.adjustedScore !== null &&
        existingDirectorReview?.adjustedScore !== undefined
          ? clampScore(existingDirectorReview.adjustedScore, result.performanceScore)
          : result.performanceScore;

      // NPS Implícito IA (0..10) + faixa (promoter / passive / detractor)
      const fallbackNps = Math.max(0, Math.min(10, Math.round(finalPerformanceScore / 10)));
      const finalNpsScore =
        typeof result.npsScore === "number" && Number.isFinite(result.npsScore)
          ? Math.max(0, Math.min(10, Math.round(result.npsScore)))
          : fallbackNps;
      const finalNpsBand = classifyNpsBand(finalNpsScore);

      // Recorrência estruturada (Categoria validada contra taxonomia do tenant + Máquina normalizada)
      const rawCatKey =
        typeof result.recurrence?.categoryKey === "string"
          ? result.recurrence.categoryKey.trim().toLowerCase()
          : null;
      const matchedCategory = rawCatKey
        ? activeCategories.find((c) => c.key.toLowerCase() === rawCatKey) ?? null
        : null;
      const recurrenceCategoryKey = matchedCategory ? matchedCategory.key : null;
      const recurrenceCategoryLabel = matchedCategory ? matchedCategory.label : null;
      const recurrenceSubtheme =
        typeof result.recurrence?.subtheme === "string" && result.recurrence.subtheme.trim().length > 0
          ? result.recurrence.subtheme.trim().slice(0, 140)
          : null;
      const normalizedMachineModel = await normalizeMachineModelForTenant(
        tenantId,
        result.recurrence?.machineModel ?? null,
      );
      const issueResolved =
        typeof result.recurrence?.issueResolved === "boolean"
          ? result.recurrence.issueResolved
          : null;

      // Peças / Insumos Faltantes detectados com evidência literal do operador
      const rawMissingParts = Array.isArray(result.missingParts) ? result.missingParts : [];
      const validatedMissingParts: Array<{
        partNameRaw: string;
        partNameNormalized: string;
        partType: "peca" | "insumo" | "equipamento";
        machineModel: string | null;
        evidenceQuote: string;
        confidence: number;
      }> = [];
      const seenPartKeys = new Set<string>();
      for (const mp of rawMissingParts) {
        if (!mp || typeof mp !== "object") continue;
        const partNameRaw = typeof mp.partName === "string" ? mp.partName.trim().slice(0, 140) : "";
        const evidenceQuote =
          typeof mp.evidenceQuote === "string" ? mp.evidenceQuote.trim().slice(0, 280) : "";
        const confidence =
          typeof mp.confidence === "number" && Number.isFinite(mp.confidence)
            ? Math.max(0, Math.min(1, mp.confidence))
            : 0.8;
        if (partNameRaw.length < 2 || evidenceQuote.length < 5 || confidence < 0.65) continue;
        const factualCheck = validateMissingPartSignalFactual({
          partNameRaw,
          evidenceQuote,
          partType: mp.partType,
        });
        if (!factualCheck.valid) continue;
        const partNameNormalized = normalizePartName(partNameRaw, evidenceQuote);
        if (!partNameNormalized || seenPartKeys.has(partNameNormalized)) continue;
        seenPartKeys.add(partNameNormalized);
        const rawType = (mp.partType || "peca").toString().toLowerCase().trim();
        const partType: "peca" | "insumo" | "equipamento" =
          rawType === "insumo" ? "insumo" : rawType === "equipamento" ? "equipamento" : "peca";
        const mpMachine =
          (await normalizeMachineModelForTenant(tenantId, mp.machineModel ?? null)) ??
          normalizedMachineModel;
        validatedMissingParts.push({
          partNameRaw,
          partNameNormalized,
          partType,
          machineModel: mpMachine,
          evidenceQuote,
          confidence,
        });
      }

      const hadLongGap = resolveFactualLongResponseGap(
        result.hadLongResponseGap,
        slaMetrics,
        profileMeta.auditProfile,
      );
      const pillarScores = computeFallbackPillarScores({
        performanceScore: finalPerformanceScore,
        hadLongResponseGap: hadLongGap,
        hadMissedObjection: Boolean(result.hadMissedObjection),
        hadRudeLanguage: Boolean(result.hadRudeLanguage),
        hadNoFollowUp: Boolean(result.hadNoFollowUp),
        rawAiResponse: result,
      });

      const enrichedRawResponse: Record<string, any> = {
        ...result,
        calibrationVersion: 2,
        cycleMetrics: {
          cycleStartAt: cycle.cycleStartAt.toISOString(),
          cycleEndAt: cycle.cycleEndAt?.toISOString() ?? null,
          cycleMessageCount: visibleMsgs.length,
          droppedLegacyCount: cycle.droppedLegacyCount,
          droppedPriorCyclesCount: cycle.droppedPriorCyclesCount,
          primaryHumanAgentName: cycle.primaryHumanAgentName,
          medianBusinessSeconds: slaMetrics.medianBusinessSeconds,
          maxBusinessSeconds: slaMetrics.maxBusinessSeconds,
          overdueBusiness15mCount: slaMetrics.overdueBusiness15mCount,
          severeBusiness30mCount: slaMetrics.severeBusiness30mCount,
          severeBusiness60mCount: slaMetrics.severeBusiness60mCount,
          severeBusiness120mCount: slaMetrics.severeBusiness120mCount,
        },
        npsScore: finalNpsScore,
        npsBand: finalNpsBand,
        auditProfile: profileMeta.auditProfile,
        sectorId: profileMeta.sectorId,
        sectorName: profileMeta.sectorName,
        recurrence: {
          categoryKey: recurrenceCategoryKey,
          categoryLabel: recurrenceCategoryLabel,
          subtheme: recurrenceSubtheme,
          machineModel: normalizedMachineModel,
          issueResolved,
        },
        missingParts: validatedMissingParts,
        pillarScores,
      };
      if (existingDirectorReview) {
        enrichedRawResponse.directorReview = existingDirectorReview;
      }
      if (
        existingManagerAck &&
        shouldPreserveManagerAckOnReaudit(existingManagerAck, cycle.cycleEndAt)
      ) {
        enrichedRawResponse.managerAck = existingManagerAck;
      }

      // 7. Salva o resultado
      const completed = await db
        .update(aiConversationAudits)
        .set({
          operatorId,
          contactName,
          sectorId: profileMeta.sectorId,
          auditProfile: profileMeta.auditProfile,
          leaseToken: null,
          leaseUntil: null,
          status: "done",
          errorMessage: null,
          performanceScore: finalPerformanceScore,
          npsScore: finalNpsScore,
          npsBand: finalNpsBand,
          recurrenceCategoryKey,
          recurrenceCategoryLabel,
          recurrenceSubtheme,
          machineModel: normalizedMachineModel,
          issueResolved,
          hasMissingPartSignal: validatedMissingParts.length > 0,
          clientSentiment: result.clientSentiment,
          hadLongResponseGap: hadLongGap,
          hadMissedObjection: Boolean(result.hadMissedObjection),
          hadRudeLanguage: Boolean(result.hadRudeLanguage),
          hadNoFollowUp: Boolean(result.hadNoFollowUp),
          summary: result.summary,
          strengths: result.strengths,
          weaknesses: result.weaknesses,
          actionableInsight: result.actionableInsight,
          rawAiResponse: enrichedRawResponse as any,
          auditedAt: new Date(),
        })
        .where(
          and(
            eq(aiConversationAudits.id, auditId),
            eq(aiConversationAudits.tenantId, tenantId),
            eq(aiConversationAudits.leaseToken, leaseToken),
          ),
        )
        .returning({ id: aiConversationAudits.id });
      if (!completed.length) return;

      // 7b. Persiste sinais de Peças/Insumos Faltantes preservando status manual de tratativa
      //     e remove eventuais sinais 'open' obsoletos (ex.: falsos positivos removidos na re-auditoria)
      const currentValidPartKeys = validatedMissingParts.map((mp) => mp.partNameNormalized);
      if (currentValidPartKeys.length === 0) {
        await db
          .delete(aiMissingPartsSignals)
          .where(
            and(
              eq(aiMissingPartsSignals.tenantId, tenantId),
              eq(aiMissingPartsSignals.conversationId, conversationId),
              eq(aiMissingPartsSignals.status, "open"),
            ),
          )
          .catch((cleanErr: any) =>
            console.warn(`[AuditService] Aviso ao limpar sinais open obsoletos:`, cleanErr?.message),
          );
      } else {
        await db
          .delete(aiMissingPartsSignals)
          .where(
            and(
              eq(aiMissingPartsSignals.tenantId, tenantId),
              eq(aiMissingPartsSignals.conversationId, conversationId),
              eq(aiMissingPartsSignals.status, "open"),
              notInArray(aiMissingPartsSignals.partNameNormalized, currentValidPartKeys),
            ),
          )
          .catch((cleanErr: any) =>
            console.warn(`[AuditService] Aviso ao reconciliar sinais open:`, cleanErr?.message),
          );
      }

      if (validatedMissingParts.length > 0) {
        const lastMsgAt = visibleMsgs[visibleMsgs.length - 1]?.sentAt ?? new Date();
        for (const mp of validatedMissingParts) {
          const signalId = `mp-${tenantId}-${crypto
            .createHash("sha256")
            .update(`${conversationId}:${mp.partNameNormalized}`)
            .digest("hex")
            .slice(0, 16)}`;
          await db
            .insert(aiMissingPartsSignals)
            .values({
              id: signalId,
              tenantId,
              conversationId,
              auditId,
              operatorId,
              sectorId: profileMeta.sectorId,
              contactId: resolved.contactId,
              contactName,
              partNameRaw: mp.partNameRaw,
              partNameNormalized: mp.partNameNormalized,
              partType: mp.partType,
              machineModel: mp.machineModel,
              evidenceQuote: mp.evidenceQuote,
              confidence: mp.confidence,
              status: "open",
              detectedAt: lastMsgAt instanceof Date ? lastMsgAt : new Date(lastMsgAt),
              createdAt: new Date(),
            })
            .onConflictDoUpdate({
              target: [
                aiMissingPartsSignals.tenantId,
                aiMissingPartsSignals.conversationId,
                aiMissingPartsSignals.partNameNormalized,
              ],
              set: {
                auditId,
                operatorId,
                sectorId: profileMeta.sectorId,
                contactName,
                partNameRaw: mp.partNameRaw,
                partType: mp.partType,
                machineModel: mp.machineModel,
                evidenceQuote: mp.evidenceQuote,
                confidence: mp.confidence,
              },
            })
            .catch((mpErr: any) =>
              console.warn(`[AuditService] Aviso ao salvar sinal de peça faltante:`, mpErr?.message),
            );
        }
      }

      console.log(
        `[AuditService] ✓ Auditoria ${auditId} (${tenantId}) concluída — Score: ${finalPerformanceScore}/100`,
      );

      // 8. Atualiza métricas diárias do operador com cálculo real no banco
      if (operatorId) {
        await this.updateOperatorAuditMetrics(tenantId, operatorId).catch((metricErr: any) =>
          console.warn(
            `[AuditService] Aviso ao atualizar métricas diárias (${operatorId}):`,
            metricErr?.message,
          ),
        );
      }
    } catch (e: any) {
      console.error(`[AuditService] Erro ao processar auditoria ${auditId}:`, e?.message);
      await db
        .update(aiConversationAudits)
        .set({
          leaseToken: null,
          leaseUntil: null,
          status: "error",
          errorMessage: e?.message?.slice(0, 500) ?? "Erro desconhecido",
        })
        .where(
          and(
            eq(aiConversationAudits.id, auditId),
            eq(aiConversationAudits.tenantId, tenantId),
            eq(aiConversationAudits.leaseToken, leaseToken),
          ),
        );
    }
  }

  /**
   * Chama o Gemini via Vertex AI com suporte a JSON estruturado.
   */
  private async callGemini(
    prompt: string,
    tenantId: string,
    conversationId: string,
    attempt = 1,
  ): Promise<AuditResult | null> {
    try {
      const { vertexAi } = await import("./vertex-ai");
      const parsed = await vertexAi.generateStructuredJson<AuditResult>(
        prompt,
        "gemini-2.5-flash",
        undefined,
        {
          feature: "conversation_audit",
          tenantId,
          metadata: { conversationId },
          generationConfig: {
            maxOutputTokens: 8192,
            thinkingBudget: 0,
            temperature: 0.1,
          },
        },
      );
      if (!parsed) {
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 2000));
          return this.callGemini(prompt, tenantId, conversationId, attempt + 1);
        }
        return null;
      }

      parsed.performanceScore = clampScore(parsed.performanceScore, 70);

      if (
        parsed.clientSentiment !== "satisfeito" &&
        parsed.clientSentiment !== "neutro" &&
        parsed.clientSentiment !== "frustrado"
      ) {
        parsed.clientSentiment = "neutro";
      }

      return parsed;
    } catch (e: any) {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 2000));
        return this.callGemini(prompt, tenantId, conversationId, attempt + 1);
      }
      throw e;
    }
  }

  /**
   * Método público para recalcular métricas do consultor imediatamente após
   * ajuste de nota pela Diretoria ou descarte de atendimento de teste.
   */
  async recalculateOperatorMetrics(tenantId: string, operatorId: string | null) {
    if (!operatorId) return;
    await this.updateOperatorAuditMetrics(tenantId, operatorId);
  }

  /**
   * Recalcula com exatidão o score médio e os contadores de sentimento do operador no dia BRT
   * diretamente a partir das auditorias concluídas em `ai_conversation_audits`.
   */
  private async updateOperatorAuditMetrics(tenantId: string, operatorId: string) {
    const todayBrt = getBrtDateKey(new Date());
    const dayStartIso = new Date(`${todayBrt}T00:00:00.000-03:00`).toISOString();
    const dayEndIso = new Date(`${todayBrt}T23:59:59.999-03:00`).toISOString();

    const statsRes = await db.execute(sql`
      SELECT
        ROUND(AVG(performance_score))::int AS avg_score,
        COUNT(*) FILTER (WHERE client_sentiment = 'satisfeito')::int AS satisfied_cnt,
        COUNT(*) FILTER (WHERE client_sentiment = 'neutro')::int AS neutral_cnt,
        COUNT(*) FILTER (WHERE client_sentiment = 'frustrado')::int AS frustrated_cnt,
        COUNT(*)::int AS total_audited
      FROM ai_conversation_audits
      WHERE tenant_id = ${tenantId}
        AND operator_id = ${operatorId}
        AND status = 'done'
        AND audited_at >= ${dayStartIso}::timestamptz
        AND audited_at <= ${dayEndIso}::timestamptz
    `);

    const stats = extractRows<{
      avg_score: number | null;
      satisfied_cnt: number;
      neutral_cnt: number;
      frustrated_cnt: number;
      total_audited: number;
    }>(statsRes)[0];

    const existing = await db
      .select()
      .from(operatorDailyMetrics)
      .where(
        and(
          eq(operatorDailyMetrics.tenantId, tenantId),
          eq(operatorDailyMetrics.operatorId, operatorId),
          eq(operatorDailyMetrics.date, todayBrt),
        ),
      )
      .limit(1);

    if (!stats || stats.total_audited === 0) {
      if (existing.length > 0) {
        await db
          .update(operatorDailyMetrics)
          .set({
            avgPerformanceScore: null,
            satisfiedCount: 0,
            neutralCount: 0,
            frustratedCount: 0,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(operatorDailyMetrics.id, existing[0].id),
              eq(operatorDailyMetrics.tenantId, tenantId),
            ),
          );
      }
      return;
    }

    if (existing.length > 0) {
      await db
        .update(operatorDailyMetrics)
        .set({
          avgPerformanceScore: stats.avg_score,
          satisfiedCount: stats.satisfied_cnt,
          neutralCount: stats.neutral_cnt,
          frustratedCount: stats.frustrated_cnt,
          totalConversations: Math.max(existing[0].totalConversations, stats.total_audited),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(operatorDailyMetrics.id, existing[0].id),
            eq(operatorDailyMetrics.tenantId, tenantId),
          ),
        );
    } else {
      const op = await db
        .select({ name: operators.name })
        .from(operators)
        .where(and(eq(operators.id, operatorId), eq(operators.tenantId, tenantId)))
        .limit(1);

      await db.insert(operatorDailyMetrics).values({
        id: `odm-${tenantId}-${operatorId}-${todayBrt}`,
        tenantId,
        operatorId,
        operatorName: op[0]?.name ?? "Desconhecido",
        date: todayBrt,
        totalConversations: stats.total_audited,
        avgPerformanceScore: stats.avg_score,
        satisfiedCount: stats.satisfied_cnt,
        neutralCount: stats.neutral_cnt,
        frustratedCount: stats.frustrated_cnt,
        overdueCount: 0,
        updatedAt: new Date(),
      });
    }
  }

  /**
   * Enfileira uma conversa para auditoria de IA (suporta `tecfag` e `valem`).
   * Se já houver auditoria anterior com erro, ou se houver mensagens novas após `auditedAt`,
   * ou se `force: true`, re-enfileira para atualizar o diagnóstico.
   * Nunca re-enfileira automaticamente atendimentos descartados como teste (`dismissed_test`).
   */
  async enqueueAudit(params: {
    tenantId: string;
    conversationId: string;
    operatorId?: string | null;
    contactName?: string | null;
    force?: boolean;
  }): Promise<{ enqueued: boolean; auditId?: string }> {
    if (!isSdrTenant(params.tenantId)) {
      return { enqueued: false };
    }

    const resolved = await this.resolveConversationMetadata(
      params.tenantId,
      params.conversationId,
      params.operatorId ?? null,
      params.contactName ?? null,
    );

    const existing = await db
      .select({
        id: aiConversationAudits.id,
        status: aiConversationAudits.status,
        auditedAt: aiConversationAudits.auditedAt,
        npsScore: aiConversationAudits.npsScore,
      })
      .from(aiConversationAudits)
      .where(
        and(
          eq(aiConversationAudits.tenantId, params.tenantId),
          eq(aiConversationAudits.conversationId, params.conversationId),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      const curr = existing[0];
      if (curr.status === "dismissed_test" && !params.force) {
        return { enqueued: false, auditId: curr.id };
      }

      let shouldReaudit =
        Boolean(params.force) ||
        curr.status === "error" ||
        (curr.status === "done" && curr.npsScore === null);

      if (!shouldReaudit && curr.status === "done" && curr.auditedAt) {
        // Verifica se houve novas mensagens reais após a última auditoria
        const auditedAtIso =
          curr.auditedAt instanceof Date
            ? curr.auditedAt.toISOString()
            : new Date(curr.auditedAt).toISOString();
        const newerMsgRes = await db.execute(sql`
          SELECT COUNT(*)::int AS cnt
          FROM messages m
          WHERE m.tenant_id = ${params.tenantId}
            AND m.conversation_id = ${params.conversationId}
            AND m.is_internal_note = false
            AND m.sender_type IN ('client', 'agent')
            AND m.sent_at > ${auditedAtIso}::timestamptz
        `);
        const newerCount = Number(extractRows<{ cnt: number }>(newerMsgRes)[0]?.cnt ?? 0);
        if (newerCount >= 2) {
          shouldReaudit = true;
        }
      }

      if (!shouldReaudit) {
        return { enqueued: false, auditId: curr.id };
      }

      await db
        .update(aiConversationAudits)
        .set({
          operatorId: resolved.operatorId,
          contactName: resolved.contactName,
          status: "pending",
          errorMessage: null,
          leaseToken: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(aiConversationAudits.id, curr.id),
            eq(aiConversationAudits.tenantId, params.tenantId),
          ),
        );

      this.triggerImmediateRun();
      return { enqueued: true, auditId: curr.id };
    }

    const auditId = `audit-${params.conversationId}-${Date.now()}`;
    await db.insert(aiConversationAudits).values({
      id: auditId,
      tenantId: params.tenantId,
      conversationId: params.conversationId,
      operatorId: resolved.operatorId,
      contactName: resolved.contactName,
      status: "pending",
      createdAt: new Date(),
    });

    console.log(
      `[AuditService] Auditoria enfileirada para conversa ${params.conversationId} (tenant: ${params.tenantId})`,
    );

    this.triggerImmediateRun();
    return { enqueued: true, auditId };
  }

  /**
   * Enfileira automaticamente as conversas vinculadas a uma negociação do CRM quando ela é
   * marcada como Vendida (`won`) ou Perdida (`lost`).
   */
  async enqueueDealConversationsForAudit(params: {
    tenantId: string;
    dealId: string;
    operatorId?: string | null;
  }) {
    if (!isSdrTenant(params.tenantId)) return;
    try {
      const convsRes = await db.execute(sql`
        SELECT DISTINCT c.id AS conversation_id, c.operator_id, ct.name AS contact_name, c.updated_at
        FROM conversations c
        LEFT JOIN contacts ct
          ON ct.id = c.contact_id AND ct.tenant_id = c.tenant_id
        WHERE c.tenant_id = ${params.tenantId}
          AND (
            EXISTS (
              SELECT 1 FROM conversation_deal_contexts cdc
              WHERE cdc.tenant_id = c.tenant_id
                AND cdc.conversation_id = c.id
                AND cdc.current_deal_id = ${params.dealId}
            )
            OR EXISTS (
              SELECT 1 FROM crm_conversation_deals ccd
              WHERE ccd.tenant_id = c.tenant_id
                AND ccd.conversation_id = c.id
                AND ccd.deal_id = ${params.dealId}
                AND ccd.is_active = true
            )
            OR EXISTS (
              SELECT 1 FROM crm_deal_contacts dc
              WHERE dc.tenant_id = c.tenant_id
                AND dc.deal_id = ${params.dealId}
                AND dc.contact_id = c.contact_id
            )
          )
          AND (
            SELECT COUNT(*)
            FROM messages m
            WHERE m.tenant_id = c.tenant_id
              AND m.conversation_id = c.id
              AND m.is_internal_note = false
              AND m.sender_type IN ('client', 'agent')
          ) >= 3
        ORDER BY c.updated_at DESC
        LIMIT 3
      `);

      const rows = extractRows<{
        conversation_id: string;
        operator_id: string | null;
        contact_name: string | null;
        updated_at?: Date | string | null;
      }>(convsRes);

      for (const row of rows) {
        await this.enqueueAudit({
          tenantId: params.tenantId,
          conversationId: row.conversation_id,
          operatorId: row.operator_id || params.operatorId || null,
          contactName: row.contact_name,
          force: false,
        });
      }
    } catch (e: any) {
      console.warn("[AuditService] Erro ao enfileirar auditoria por fechamento de deal:", e?.message);
    }
  }

  /**
   * Varre conversas elegíveis do tenant (com diálogo real entre cliente e consultor >= 3 mensagens)
   * que ainda não possuem auditoria concluída (ou que receberam novas mensagens após a última auditoria)
   * e as enfileira para processamento imediato, ignorando atendimentos descartados como teste.
   */
  async scanAndEnqueueEligibleConversations(
    tenantId: string,
    options?: {
      limit?: number;
      operatorId?: string | null;
      operatorIds?: string[] | null;
      startDate?: Date | null;
      endDate?: Date | null;
      includeLegacyWithoutNps?: boolean;
      includeActiveInProgress?: boolean;
      force?: boolean;
    },
  ): Promise<{ enqueuedCount: number; pendingTotal: number }> {
    if (!isSdrTenant(tenantId)) {
      return { enqueuedCount: 0, pendingTotal: 0 };
    }

    const limit = Math.min(Math.max(options?.limit ?? 15, 1), 40);
    const operatorFilterSql = options?.operatorId
      ? sql`AND c.operator_id = ${options.operatorId}`
      : Array.isArray(options?.operatorIds) && options.operatorIds.length > 0
        ? sql`AND c.operator_id IN (${sql.join(
            options.operatorIds.map((id) => sql`${id}`),
            sql`, `,
          )})`
        : sql``;

    const msgWindowSql =
      options?.startDate && options?.endDate
        ? sql`AND m.sent_at >= ${options.startDate.toISOString()}::timestamptz AND m.sent_at <= ${options.endDate.toISOString()}::timestamptz`
        : sql``;

    const readinessFilterSql = options?.includeActiveInProgress
      ? sql``
      : sql`AND (c.queue_state = 'finalizados' OR cms.last_msg_at <= NOW() - INTERVAL '24 hours')`;

    const legacyWithoutNpsSql = options?.includeLegacyWithoutNps
      ? sql`OR (a.status = 'done' AND a.nps_score IS NULL)`
      : sql``;

    const candidatesRes = await db.execute(sql`
      WITH conv_msg_stats AS (
        SELECT
          m.conversation_id,
          COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type IN ('client', 'agent'))::int AS visible_cnt,
          COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'client')::int AS client_cnt,
          COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'agent')::int AS agent_cnt,
          MAX(m.sent_at) FILTER (WHERE m.is_internal_note = false AND m.sender_type IN ('client', 'agent')) AS last_msg_at
        FROM messages m
        WHERE m.tenant_id = ${tenantId}
          AND COALESCE(m.provider, '') <> 'rd_conversas'
          ${msgWindowSql}
        GROUP BY m.conversation_id
        HAVING COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type IN ('client', 'agent')) >= 3
           AND COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'client') >= 1
           AND COUNT(*) FILTER (WHERE m.is_internal_note = false AND m.sender_type = 'agent') >= 1
      )
      SELECT
        c.id AS conversation_id,
        c.operator_id,
        ct.name AS contact_name,
        cms.last_msg_at,
        a.id AS existing_audit_id,
        a.status AS existing_status,
        a.audited_at AS existing_audited_at
      FROM conv_msg_stats cms
      JOIN conversations c
        ON c.id = cms.conversation_id AND c.tenant_id = ${tenantId}
      LEFT JOIN contacts ct
        ON ct.id = c.contact_id AND ct.tenant_id = c.tenant_id
      LEFT JOIN ai_conversation_audits a
        ON a.conversation_id = c.id AND a.tenant_id = c.tenant_id
      WHERE 1=1
        ${operatorFilterSql}
        ${readinessFilterSql}
        AND COALESCE(a.status, '') != 'dismissed_test'
        AND LOWER(TRIM(COALESCE(ct.name, ''))) NOT IN ('teste', 'test', 'contato teste')
        AND (
          a.id IS NULL
          OR (
            a.status = 'error'
            AND (
              (
                COALESCE(a.error_message, '') NOT ILIKE '%muito curta%'
                AND COALESCE(a.error_message, '') NOT ILIKE '%legado%'
                AND COALESCE(a.error_message, '') NOT ILIKE '%rd_conversas%'
                AND COALESCE(a.error_message, '') NOT ILIKE '%sem interação de consultor humano%'
              )
              OR cms.last_msg_at > COALESCE(a.audited_at, a.created_at) + INTERVAL '10 minutes'
            )
          )
          OR (${Boolean(options?.force)} = true AND a.status = 'done')
          ${legacyWithoutNpsSql}
          OR (a.status = 'done' AND a.audited_at IS NOT NULL AND cms.last_msg_at > a.audited_at + INTERVAL '10 minutes')
        )
      ORDER BY
        CASE WHEN c.queue_state = 'finalizados' THEN 0 ELSE 1 END,
        cms.last_msg_at DESC NULLS LAST
      LIMIT ${limit}
    `);

    const candidates = extractRows<{
      conversation_id: string;
      operator_id: string | null;
      contact_name: string | null;
    }>(candidatesRes);

    let enqueuedCount = 0;
    for (const cand of candidates) {
      const res = await this.enqueueAudit({
        tenantId,
        conversationId: cand.conversation_id,
        operatorId: cand.operator_id,
        contactName: cand.contact_name,
        force: true,
      });
      if (res.enqueued) enqueuedCount++;
    }

    const pendingRes = await db.execute(sql`
      SELECT COUNT(*)::int AS cnt
      FROM ai_conversation_audits
      WHERE tenant_id = ${tenantId}
        AND status IN ('pending', 'processing')
    `);
    const pendingTotal = Number(extractRows<{ cnt: number }>(pendingRes)[0]?.cnt ?? 0);

    if (enqueuedCount > 0 || pendingTotal > 0) {
      this.triggerImmediateRun();
    }

    return { enqueuedCount, pendingTotal };
  }
}

// ── Prompt Builder ────────────────────────────────────────────────────────────
function buildAuditPrompt(
  tenantId: string,
  transcript: string,
  slaContext: string,
  crmContext: string,
  calibrationContext = "",
  options?: {
    auditProfile?: SectorReportProfile;
    sectorName?: string | null;
    categoriesBlock?: string;
    primaryOperatorName?: string | null;
  },
): string {
  const auditProfile = options?.auditProfile ?? "comercial";
  const playbook = getAuditPlaybookForProfile(tenantId, auditProfile);
  const jsonSchema = buildAuditJsonSchema({
    auditProfile,
    categoriesBlock: options?.categoriesBlock,
    detectMissingParts:
      auditProfile === "pecas" || auditProfile === "pos_venda" || auditProfile === "geral",
  });
  const roleTitle =
    auditProfile === "pos_venda"
      ? "Diretor de Qualidade de Pós-Venda & Suporte Técnico (QA & CX)"
      : auditProfile === "pecas"
        ? "Diretor de Qualidade de Peças de Reposição & Estoque (QA & CX)"
        : auditProfile === "financeiro"
          ? "Diretor de Qualidade de Atendimento Financeiro (QA & CX)"
          : "Diretor de Qualidade Comercial (QA) e Especialista em Vendas B2B";
  const sectorHeader = options?.sectorName ? ` (Setor: ${options.sectorName})` : "";
  const operatorFocusLine = options?.primaryOperatorName
    ? `\n**Consultor humano principal deste ciclo:** ${options.primaryOperatorName}.`
    : "";

  return `Você é um ${roleTitle}.
Sua missão é auditar com rigor técnico, justiça e visão executiva o atendimento abaixo realizado via WhatsApp${sectorHeader}.${operatorFocusLine}

${playbook}
${calibrationContext}
## REGRAS FACTUAIS OBRIGATÓRIAS (NUNCA VIOLAR)
1. **Horário comercial (Seg–Sex 08h00 às 18h00 BRT):** NUNCA penalize nem marque \`hadLongResponseGap = true\` por mensagens enviadas fora do expediente (antes das 08h, após as 18h, madrugada ou fim de semana) nem por pernoites combinados com o cliente.
2. **Separação BOT AUTOMÁTICO × CONSULTOR HUMANO:** Linhas marcadas como \`BOT AUTOMÁTICO\` pertencem à triagem automática do sistema — NÃO atribua falhas ou perguntas do bot à nota do consultor humano. Avalie o tempo de resposta humano a partir do momento em que o atendimento foi encaminhado ao consultor dentro do horário comercial.
3. **Separação Estoque/Logística da Empresa × Qualidade do Atendente:** Quando o problema for estrutural da empresa (falta de peça em pronta entrega, prazo de importação de 30–90 dias, atraso de transportadora), mas o operador humano foi transparente, empático, ágil e ofereceu alternativa ou encaminhamento claro, **NÃO rebaixe o operador para Detrator (0–6)** por culpa do estoque — dê nota justa (7–9 conforme a condução) e registre a falta de peça em \`missingParts\`.
4. **Foco estrito no ciclo atual:** Avalie exclusivamente o que ocorreu na transcrição fornecida abaixo. Não extrapole falhas sem evidência literal.

## DADOS DO ATENDIMENTO A ANALISAR

### Contexto no CRM / Funil
${crmContext}

### Métricas de Tempo de Resposta (SLA — Horário Comercial do Ciclo Atual)
${slaContext}

### Transcrição do Ciclo Atual do Atendimento
${transcript}

## INSTRUÇÃO EXECUTIVA
Analise o atendimento acima com base no Playbook do setor, nas Regras Factuais Obrigatórias, nas regras aprendidas com o feedback da Gestão (se presentes acima), no contexto do CRM e nas métricas de SLA em horário comercial.
- Seja específico: cite comportamentos, perguntas, acertos ou omissões concretas da conversa ao apontar Pontos Fortes e Falhas.
- Gere uma nota NPS implícita (0 a 10) fiel à experiência percebida pelo cliente com o atendimento prestado (agilidade útil, empatia, clareza e resolução).
- Classifique a recorrência (categoria + subtema + máquina/modelo se houver) e detecte com rigor qualquer declaração explícita do operador de falta de peça/insumo em pronta entrega.
- Gere um "actionableInsight" direto para a Gestão e uma "coachingMessageSuggestion" construtiva pronta para ser enviada como orientação interna ao operador.

${jsonSchema}`;
}

export const auditService = AuditService.getInstance();
