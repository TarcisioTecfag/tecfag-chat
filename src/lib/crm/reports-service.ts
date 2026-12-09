import { z } from "zod";
import type postgres from "postgres";
import { client as defaultSqlClient } from "../../db";
import { getAiPersona } from "../ai-persona";
import { buildPhoneSearchTerms } from "../utils";
import { parseFlexibleDateBound } from "../marketing/crm-reporting-service";
import type { AuthSessionContext } from "../auth-session";

export type ReportSqlClient = postgres.Sql;
type SqlFragment = postgres.PendingQuery<postgres.Row[]>;
type SqlRow = postgres.Row;

// ═══════════════════════════════════════════════════════════════════════════
// 📊 CENTRAL DE RELATÓRIOS DO CRM — Motor Multi-Tenant com Streaming Seguro
// ═══════════════════════════════════════════════════════════════════════════

export const CRM_REPORT_XLSX_MAX_ROWS = 100_000;
export const CRM_REPORT_MAX_IDENTIFIERS = 50_000;
export const CRM_REPORT_EXCEL_MAX_CELL_CHARS = 32_760;
const CONVERSATION_STREAM_BATCH_SIZE = 150;
const MESSAGE_STREAM_CHUNK_SIZE = 5_000;

export type CrmReportId =
  | "conversations_full_history"
  | "deals_full_export"
  | "rodizio_transfers"
  | "post_transfer_sla"
  | "triage_funnel_hitl"
  | "marketing_attribution_roi"
  | "quality_nps_recurrences"
  | "stalled_pipeline_followup";
export type CrmReportExportFormat = "xlsx" | "csv" | "json";
export type ConversationReportChannelFilter =
  "all" | "whatsapp_official" | "whatsapp_baileys" | "site";
export type ConversationReportDateTarget = "message" | "conversation";

export interface CrmReportCatalogItem {
  id: CrmReportId;
  title: string;
  shortTitle: string;
  description: string;
  badge: string;
  supportedFormats: CrmReportExportFormat[];
}

export function getCrmReportsCatalog(tenantId: string): CrmReportCatalogItem[] {
  const aiPersona = getAiPersona(tenantId);
  return [
    {
      id: "conversations_full_history",
      title: "Histórico Completo de Conversas e Mensagens",
      shortTitle: "Histórico de Conversas",
      description: `Exportação direta do banco de dados sem o limite de 200 mensagens da API. Traz 100% das mensagens cronológicas de cada conversa com data/hora, quem mandou (Lead, Vendedor, ${aiPersona.name} ou Sistema), texto completo, ID da conversa, telefone e nome do lead.`,
      badge: "Sem limite de 200 msgs",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "deals_full_export",
      title: "Extração Completa de Negociações do CRM",
      shortTitle: "Negociações do CRM",
      description:
        "Extração integral das negociações do CRM com todos os campos padrão e personalizados decodificados, empresa, contatos, anotações, tarefas/atividades, arquivos anexados, produtos, propostas, e-mails, questionários, cotações de frete, conversas vinculadas e histórico de movimentações.",
      badge: "Completo + Multi-Abas",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "rodizio_transfers",
      title: `Transferências do Rodízio & SDR (${aiPersona.name})`,
      shortTitle: "Transferências do Rodízio",
      description:
        "Relatório executivo completo de todos os leads efetivamente transferidos no período (incluindo já finalizados), com cliente, empresa, telefone, máquina de interesse, fonte e campanha do card CRM, SDR aprovador, operador destino, setor do operador, evolução diária por operador, links clicáveis do card e da conversa, e resumo consolidado em Excel formatado.",
      badge: "Excel Formatado + Links",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "post_transfer_sla",
      title: "SLA Pós-Transferência & Leads Sem Resposta (h=0)",
      shortTitle: "SLA Pós-Transf. & h=0",
      description:
        "Mede o tempo real de 1ª resposta humana (corrido e horário comercial 08h–18h) após cada transferência do rodízio, destaca a fila prioritária de leads no vácuo (h=0), alerta janelas Meta 24h expirando/expiradas e entrega ranking por operador/setor com links clicáveis.",
      badge: "Fila h=0 + Meta 24h",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "triage_funnel_hitl",
      title: `Funil de Triagem IA & Assertividade HITL (${aiPersona.name})`,
      shortTitle: "Funil Triagem IA & HITL",
      description:
        "Funil completo de triagens engajadas (WhatsApp + Site, separando outbound frio): conversão por desfecho, assertividade HITL (Setor, Linha e Operador sugeridos pela IA vs. aprovação do SDR), completude média, motivos de auto-descarte/abandono e ponte Site → WhatsApp.",
      badge: "IA × SDR + Funil Real",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "marketing_attribution_roi",
      title: "Atribuição de Marketing & ROI por Fonte / Campanha",
      shortTitle: "Marketing & ROI",
      description:
        "Funil ponta a ponta por Fonte × Campanha × UTM: leads gerados, classificação Semi × Personnalité, propostas emitidas, pipeline aberto, vendas ganhas (R$), ticket médio, máquina mais pedida e resumo de deduplicações RD × WhatsApp.",
      badge: "Fonte × Campanha × R$",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "quality_nps_recurrences",
      title: "Qualidade, NPS Implícito IA & Matriz Máquina × Recorrências",
      shortTitle: "Qualidade, NPS & Máquinas",
      description:
        "Planilha executiva manipulável em Excel complementar ao Deck 1:1: ranking de Índice NPS IA e Score QA por operador/setor, base completa de atendimentos auditados (com status Visto/Pendente e links), Matriz Máquina × Recorrência e consolidação de Peças Faltantes.",
      badge: "NPS + Matriz + Peças",
      supportedFormats: ["xlsx", "csv", "json"],
    },
    {
      id: "stalled_pipeline_followup",
      title: "Carteira Parada & Disciplina de Follow-up",
      shortTitle: "Carteira Parada & Tarefas",
      description:
        "Auditoria completa da carteira aberta: cards parados há X+ dias sem atividade no CRM ou chat, valor em risco (R$), cards sem próxima tarefa agendada, ranking de tarefas atrasadas vs. concluídas por vendedor e gargalos por funil/etapa com links clicáveis.",
      badge: "Valor em Risco + Tarefas",
      supportedFormats: ["xlsx", "csv", "json"],
    },
  ];
}

// ─── Permissões ─────────────────────────────────────────────────────────────

export function canAccessCrmReports(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): boolean {
  if (!session?.operator) return false;
  if (session.operator.role === "admin") return true;
  return Boolean(
    session.permissions?.crm?.canExportDeals && session.permissions?.chat?.canViewAllChats,
  );
}

export function canAccessDealsReport(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): boolean {
  if (!session?.operator) return false;
  if (session.operator.role === "admin") return true;
  return Boolean(
    session.permissions?.crm?.canExportDeals && session.permissions?.crm?.canViewAllDeals,
  );
}

export function canAccessRodizioTransfersReport(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): boolean {
  if (!session?.operator) return false;
  if (session.operator.role === "admin") return true;
  return Boolean(
    session.permissions?.valentina?.canAccessRodizio ||
      session.permissions?.valentina?.canManageRodizio ||
      canAccessCrmReports(session) ||
      canAccessDealsReport(session),
  );
}

export function canAccessExecutiveReport(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
  reportId:
    | "post_transfer_sla"
    | "triage_funnel_hitl"
    | "marketing_attribution_roi"
    | "quality_nps_recurrences"
    | "stalled_pipeline_followup",
): boolean {
  if (!session?.operator) return false;
  if (session.operator.role === "admin") return true;
  const p = session.permissions;
  switch (reportId) {
    case "post_transfer_sla":
      return Boolean(canAccessRodizioTransfersReport(session) || p?.analytics?.canAccessSla);
    case "triage_funnel_hitl":
      return Boolean(
        canAccessRodizioTransfersReport(session) ||
          p?.valentina?.canAccessSdr ||
          p?.valentina?.canManageSdr,
      );
    case "marketing_attribution_roi":
      return Boolean(canAccessDealsReport(session) || p?.monitor?.canAccessMarketingAudit);
    case "quality_nps_recurrences":
      return Boolean(
        canAccessCrmReports(session) ||
          p?.analytics?.canAccessQuality ||
          p?.monitor?.canAccessAudits,
      );
    case "stalled_pipeline_followup":
      return Boolean(canAccessDealsReport(session));
  }
}

export function canAccessAnyCrmReport(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): boolean {
  return (
    canAccessCrmReports(session) ||
    canAccessDealsReport(session) ||
    canAccessRodizioTransfersReport(session) ||
    canAccessExecutiveReport(session, "post_transfer_sla") ||
    canAccessExecutiveReport(session, "triage_funnel_hitl") ||
    canAccessExecutiveReport(session, "marketing_attribution_roi") ||
    canAccessExecutiveReport(session, "quality_nps_recurrences") ||
    canAccessExecutiveReport(session, "stalled_pipeline_followup")
  );
}

export function getAllowedCrmReportIds(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): CrmReportId[] {
  const allowed: CrmReportId[] = [];
  if (canAccessCrmReports(session)) allowed.push("conversations_full_history");
  if (canAccessDealsReport(session)) allowed.push("deals_full_export");
  if (canAccessRodizioTransfersReport(session)) allowed.push("rodizio_transfers");
  if (canAccessExecutiveReport(session, "post_transfer_sla")) allowed.push("post_transfer_sla");
  if (canAccessExecutiveReport(session, "triage_funnel_hitl")) allowed.push("triage_funnel_hitl");
  if (canAccessExecutiveReport(session, "marketing_attribution_roi")) {
    allowed.push("marketing_attribution_roi");
  }
  if (canAccessExecutiveReport(session, "quality_nps_recurrences")) {
    allowed.push("quality_nps_recurrences");
  }
  if (canAccessExecutiveReport(session, "stalled_pipeline_followup")) {
    allowed.push("stalled_pipeline_followup");
  }
  return allowed;
}

export function requireExecutiveReportAccess(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
  reportId:
    | "post_transfer_sla"
    | "triage_funnel_hitl"
    | "marketing_attribution_roi"
    | "quality_nps_recurrences"
    | "stalled_pipeline_followup",
): Response | null {
  if (canAccessExecutiveReport(session, reportId)) return null;
  return Response.json(
    {
      error: "Permissão insuficiente para acessar ou exportar este relatório executivo.",
      code: "FORBIDDEN",
    },
    { status: 403 },
  );
}

export function requireRodizioTransfersReportAccess(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): Response | null {
  if (canAccessRodizioTransfersReport(session)) return null;
  return Response.json(
    {
      error: "Permissão insuficiente para acessar ou exportar o relatório de transferências do rodízio.",
      code: "FORBIDDEN",
    },
    { status: 403 },
  );
}

export function requireCrmReportsAccess(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): Response | null {
  if (canAccessCrmReports(session)) return null;
  return Response.json(
    {
      error: "Permissão insuficiente para acessar ou exportar relatórios de conversas.",
      code: "FORBIDDEN",
    },
    { status: 403 },
  );
}

export function requireDealsReportAccess(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): Response | null {
  if (canAccessDealsReport(session)) return null;
  return Response.json(
    {
      error: "Permissão insuficiente para exportar o relatório completo de negociações do CRM.",
      code: "FORBIDDEN",
    },
    { status: 403 },
  );
}

export function requireAnyCrmReportAccess(
  session: Pick<AuthSessionContext, "operator" | "permissions"> | null | undefined,
): Response | null {
  if (canAccessAnyCrmReport(session)) return null;
  return Response.json(
    {
      error: "Permissão insuficiente para acessar ou exportar relatórios do sistema.",
      code: "FORBIDDEN",
    },
    { status: 403 },
  );
}

// ─── Validação dos Filtros (Zod) ────────────────────────────────────────────

export const conversationReportFilterSchema = z.object({
  pipelineId: z.string().trim().max(120).optional().nullable(),
  stageId: z.string().trim().max(120).optional().nullable(),
  stageName: z.string().trim().max(180).optional().nullable(),
  dealStatus: z.enum(["all", "open", "won", "lost", "paused"]).optional().default("all"),
  campaign: z.string().trim().max(240).optional().nullable(),
  source: z.string().trim().max(240).optional().nullable(),
  dealQuery: z.string().trim().max(200).optional().nullable(),
  onlyWithDeals: z.boolean().optional().default(false),

  queueStates: z
    .array(z.enum(["automacao", "fila", "meus", "finalizados"]))
    .max(4)
    .optional()
    .default([]),
  channel: z
    .enum(["all", "whatsapp_official", "whatsapp_baileys", "site"])
    .optional()
    .default("all"),
  operatorId: z.string().trim().max(120).optional().nullable(),
  sectorId: z.string().trim().max(120).optional().nullable(),
  search: z.string().trim().max(200).optional().nullable(),

  dateTarget: z.enum(["message", "conversation"]).optional().default("message"),
  dateFrom: z.string().trim().max(40).optional().nullable(),
  dateTo: z.string().trim().max(40).optional().nullable(),

  senderTypes: z
    .array(z.enum(["client", "agent", "bot", "system"]))
    .max(4)
    .optional()
    .default([]),
  includeInternalNotes: z.boolean().optional().default(true),
  includeSystemMessages: z.boolean().optional().default(true),
  includeEmptyConversations: z.boolean().optional().default(false),
  includeTestContacts: z.boolean().optional().default(false),

  identifiers: z.array(z.string().max(160)).max(CRM_REPORT_MAX_IDENTIFIERS).optional().default([]),
});

export type ConversationReportFilters = z.infer<typeof conversationReportFilterSchema>;

export const conversationReportExportRequestSchema = z.object({
  format: z.enum(["xlsx", "csv", "json"]).default("csv"),
  filters: conversationReportFilterSchema.default({}),
});

export type ConversationReportExportRequest = z.infer<typeof conversationReportExportRequestSchema>;

// ─── Helpers Puros de Formatação & Classificação ────────────────────────────

const brtPartsFormatter = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

export interface FormattedTimestampBrt {
  full: string;
  date: string;
  time: string;
  iso: string;
}

export function formatUtcIsoToBrtParts(
  raw: string | Date | null | undefined,
): FormattedTimestampBrt {
  if (!raw) {
    return { full: "", date: "", time: "", iso: "" };
  }
  const isoInput =
    raw instanceof Date
      ? raw.toISOString()
      : /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw.trim())
        ? `${raw.trim().replace(" ", "T")}Z`
        : raw.trim();
  const parsed = new Date(isoInput);
  if (Number.isNaN(parsed.getTime())) {
    return { full: "", date: "", time: "", iso: "" };
  }
  const parts = brtPartsFormatter.formatToParts(parsed);
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const day = getPart("day");
  const month = getPart("month");
  const year = getPart("year");
  const rawHour = getPart("hour");
  const hour = rawHour === "24" ? "00" : rawHour;
  const minute = getPart("minute");
  const second = getPart("second");

  const date = `${day}/${month}/${year}`;
  const time = `${hour}:${minute}:${second}`;
  return {
    full: `${date} ${time}`,
    date,
    time,
    iso: parsed.toISOString(),
  };
}

export interface MappedSenderRole {
  code: "lead" | "vendedor" | "ia" | "sistema" | "outro";
  label: string;
}

export function mapMessageSenderRole(
  senderType: string | null | undefined,
  tenantId: string,
): MappedSenderRole {
  const normalized = String(senderType || "")
    .trim()
    .toLowerCase();
  if (normalized === "client") {
    return { code: "lead", label: "Lead" };
  }
  if (normalized === "agent") {
    return { code: "vendedor", label: "Vendedor" };
  }
  if (normalized === "bot") {
    const persona = getAiPersona(tenantId);
    return { code: "ia", label: persona.name };
  }
  if (normalized === "system") {
    return { code: "sistema", label: "Sistema" };
  }
  return { code: "outro", label: normalized || "Outro" };
}

export function resolveConversationChannelLabel(
  conversationId: string | null | undefined,
  mainChannel: string | null | undefined,
  whatsappConnectionId: string | null | undefined,
): string {
  const convId = String(conversationId || "");
  const channel = String(mainChannel || "")
    .trim()
    .toLowerCase();
  if (convId.startsWith("conv-lc-") || channel === "livechat" || channel === "site") {
    return "Site (Live Chat)";
  }
  if (whatsappConnectionId && String(whatsappConnectionId).trim()) {
    return "WhatsApp (Conexão Individual)";
  }
  if (channel === "instagram") return "Instagram";
  if (channel === "messenger") return "Messenger";
  return "WhatsApp Oficial";
}

export function formatQueueStateLabel(queueState: string | null | undefined): string {
  switch (
    String(queueState || "")
      .trim()
      .toLowerCase()
  ) {
    case "meus":
      return "Em Atendimento (Meus)";
    case "fila":
      return "Na Fila";
    case "automacao":
      return "Automação (IA)";
    case "finalizados":
      return "Finalizados";
    default:
      return String(queueState || "");
  }
}

export function formatMessageDirectionLabel(direction: string | null | undefined): string {
  const norm = String(direction || "")
    .trim()
    .toLowerCase();
  if (norm === "inbound") return "Recebida";
  if (norm === "outbound") return "Enviada";
  return norm;
}

export interface ParsedIdentifierFilters {
  hasInput: boolean;
  submittedCount: number;
  conversationIds: string[];
  contactIds: string[];
  dealIds: string[];
  rdDealIds: string[];
  emails: string[];
  phoneTerms: string[];
  validPhoneInputs: number;
  hasAnyValidMatcher: boolean;
}

export function parseIdentifierFilterList(
  rawIdentifiers: string[] | undefined,
): ParsedIdentifierFilters {
  const input = Array.isArray(rawIdentifiers) ? rawIdentifiers : [];
  const cleaned = input.map((item) => String(item ?? "").trim()).filter((item) => item.length > 0);

  if (cleaned.length === 0) {
    return {
      hasInput: false,
      submittedCount: 0,
      conversationIds: [],
      contactIds: [],
      dealIds: [],
      rdDealIds: [],
      emails: [],
      phoneTerms: [],
      validPhoneInputs: 0,
      hasAnyValidMatcher: false,
    };
  }

  const conversationIdSet = new Set<string>();
  const contactIdSet = new Set<string>();
  const dealIdSet = new Set<string>();
  const rdDealIdSet = new Set<string>();
  const emailSet = new Set<string>();
  const phoneTermSet = new Set<string>();
  let validPhoneInputs = 0;

  for (const item of cleaned) {
    const lower = item.toLowerCase();
    if (lower.startsWith("conv-")) {
      conversationIdSet.add(item);
      continue;
    }
    if (lower.startsWith("cont-") || /^c-\d+/.test(lower)) {
      contactIdSet.add(item);
      continue;
    }
    if (lower.startsWith("deal-")) {
      dealIdSet.add(item);
      continue;
    }
    if (/^[0-9a-f]{24}$/i.test(item)) {
      rdDealIdSet.add(lower);
      continue;
    }
    if (item.includes("@") && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item)) {
      emailSet.add(lower);
      continue;
    }

    const digits = item.replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 16) {
      validPhoneInputs += 1;
      phoneTermSet.add(digits);
      for (const term of buildPhoneSearchTerms(item)) {
        if (term) phoneTermSet.add(term);
      }
      if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
        phoneTermSet.add(digits.slice(2));
      } else if (digits.length === 10 || digits.length === 11) {
        phoneTermSet.add(`55${digits}`);
      }
    }
  }

  const conversationIds = Array.from(conversationIdSet);
  const contactIds = Array.from(contactIdSet);
  const dealIds = Array.from(dealIdSet);
  const rdDealIds = Array.from(rdDealIdSet);
  const emails = Array.from(emailSet);
  const phoneTerms = Array.from(phoneTermSet);

  return {
    hasInput: true,
    submittedCount: cleaned.length,
    conversationIds,
    contactIds,
    dealIds,
    rdDealIds,
    emails,
    phoneTerms,
    validPhoneInputs,
    hasAnyValidMatcher:
      conversationIds.length > 0 ||
      contactIds.length > 0 ||
      dealIds.length > 0 ||
      rdDealIds.length > 0 ||
      emails.length > 0 ||
      phoneTerms.length > 0,
  };
}

/**
 * Escapa célula RFC 4180 para CSV brasileiro compatível com Microsoft Excel (delimitador ';').
 * Mantém quebras de linha dentro de aspas (Excel preserva a mensagem completa em uma única célula).
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const normalized = String(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (
    normalized.includes(";") ||
    normalized.includes(",") ||
    normalized.includes('"') ||
    normalized.includes("\n")
  ) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

/**
 * Remove caracteres de controle XML ilegais e respeita o limite máximo de 32.767 caracteres
 * por célula do formato OOXML (.xlsx), evitando aviso de planilha corrompida no Excel.
 */
export function sanitizeXlsxCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  if (cleaned.length <= CRM_REPORT_EXCEL_MAX_CELL_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, CRM_REPORT_EXCEL_MAX_CELL_CHARS - 25)}… [truncado limite Excel]`;
}

export const CONVERSATION_REPORT_TABULAR_HEADERS = [
  "ID da Conversa",
  "ID do Contato",
  "Nome do Lead",
  "Telefone do Lead",
  "E-mail do Lead",
  "Empresa",
  "CNPJ / CPF",
  "Canal",
  "Status da Fila",
  "Operador Atual",
  "Setor",
  "Funis Vinculados",
  "Etapas Vinculadas",
  "Campanhas",
  "ID da Mensagem",
  "Data e Hora (BRT)",
  "Data (BRT)",
  "Hora (BRT)",
  "Data/Hora ISO (UTC)",
  "Quem Mandou",
  "Nome do Remetente",
  "Nota Interna",
  "Texto da Mensagem",
  "Interpretação de Mídia",
  "Direção",
  "Status da Mensagem",
] as const;

export function buildConversationReportFilename(
  tenantId: string,
  format: CrmReportExportFormat,
  now: Date = new Date(),
): string {
  const safeTenant = String(tenantId || "tenant")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  const parts = formatUtcIsoToBrtParts(now);
  const dateToken = parts.date
    ? parts.date.split("/").reverse().join("-")
    : now.toISOString().slice(0, 10);
  const timeToken = parts.time ? parts.time.replace(/:/g, "").slice(0, 4) : "0000";
  return `relatorio_conversas_${safeTenant}_${dateToken}_${timeToken}.${format}`;
}

// ─── Construtor SQL Multi-Tenant Seguro ─────────────────────────────────────

function joinSqlAnd(sql: ReportSqlClient, parts: SqlFragment[]): SqlFragment {
  return parts.reduce((acc, curr, idx) => (idx === 0 ? curr : sql`${acc} AND ${curr}`));
}

function joinSqlOr(sql: ReportSqlClient, parts: SqlFragment[]): SqlFragment {
  return parts.reduce((acc, curr, idx) => (idx === 0 ? curr : sql`${acc} OR ${curr}`));
}

interface ResolvedDateBounds {
  startIso: string | null;
  endIso: string | null;
}

function resolveFilterDates(filters: ConversationReportFilters): ResolvedDateBounds {
  const startIso = filters.dateFrom ? parseFlexibleDateBound(filters.dateFrom, "start") : null;
  const endIso = filters.dateTo ? parseFlexibleDateBound(filters.dateTo, "end") : null;
  if (filters.dateFrom && !startIso) {
    throw new Error("Data inicial inválida. Use o formato YYYY-MM-DD.");
  }
  if (filters.dateTo && !endIso) {
    throw new Error("Data final inválida. Use o formato YYYY-MM-DD.");
  }
  if (startIso && endIso && new Date(startIso).getTime() > new Date(endIso).getTime()) {
    throw new Error("A data inicial não pode ser posterior à data final.");
  }
  return { startIso, endIso };
}

function toPgNaiveUtcTimestampString(isoUtc: string): string {
  return new Date(isoUtc).toISOString().replace(/Z$/i, "");
}

function buildMessageFilterParts(
  sql: ReportSqlClient,
  tenantId: string,
  filters: ConversationReportFilters,
  dates: ResolvedDateBounds,
  alias: "m" | "" = "m",
): SqlFragment[] {
  const parts: SqlFragment[] = [
    alias === "m" ? sql`m.tenant_id = ${tenantId}` : sql`tenant_id = ${tenantId}`,
  ];

  if (!filters.includeInternalNotes) {
    parts.push(alias === "m" ? sql`m.is_internal_note = false` : sql`is_internal_note = false`);
  }
  if (!filters.includeSystemMessages) {
    parts.push(alias === "m" ? sql`m.sender_type <> 'system'` : sql`sender_type <> 'system'`);
  }
  if (filters.senderTypes.length > 0) {
    parts.push(
      alias === "m"
        ? sql`m.sender_type = ANY(${filters.senderTypes}::text[])`
        : sql`sender_type = ANY(${filters.senderTypes}::text[])`,
    );
  }
  if (filters.dateTarget === "message") {
    if (dates.startIso) {
      const ts = toPgNaiveUtcTimestampString(dates.startIso);
      parts.push(
        alias === "m" ? sql`m.sent_at >= ${ts}::timestamp` : sql`sent_at >= ${ts}::timestamp`,
      );
    }
    if (dates.endIso) {
      const ts = toPgNaiveUtcTimestampString(dates.endIso);
      parts.push(
        alias === "m" ? sql`m.sent_at <= ${ts}::timestamp` : sql`sent_at <= ${ts}::timestamp`,
      );
    }
  }

  return parts;
}

function buildConversationFilterWhere(
  sql: ReportSqlClient,
  tenantId: string,
  filters: ConversationReportFilters,
  dates: ResolvedDateBounds,
  parsedIdentifiers: ParsedIdentifierFilters,
): SqlFragment {
  const conditions: SqlFragment[] = [sql`conv.tenant_id = ${tenantId}`];

  if (!filters.includeTestContacts) {
    conditions.push(sql`COALESCE(c.is_test, false) = false`);
  }

  if (filters.queueStates.length > 0) {
    conditions.push(sql`conv.queue_state = ANY(${filters.queueStates}::text[])`);
  }

  if (filters.channel === "whatsapp_official") {
    conditions.push(
      sql`conv.id NOT LIKE 'conv-lc-%' AND COALESCE(c.main_channel, 'whatsapp') = 'whatsapp' AND conv.whatsapp_connection_id IS NULL`,
    );
  } else if (filters.channel === "whatsapp_baileys") {
    conditions.push(sql`conv.whatsapp_connection_id IS NOT NULL`);
  } else if (filters.channel === "site") {
    conditions.push(sql`(conv.id LIKE 'conv-lc-%' OR c.main_channel IN ('livechat', 'site'))`);
  }

  if (filters.operatorId) {
    if (filters.operatorId === "__unassigned__") {
      conditions.push(sql`conv.operator_id IS NULL`);
    } else {
      conditions.push(sql`conv.operator_id = ${filters.operatorId}`);
    }
  }

  if (filters.sectorId) {
    if (filters.sectorId === "__unassigned__") {
      conditions.push(sql`conv.sector_id IS NULL`);
    } else {
      conditions.push(sql`conv.sector_id = ${filters.sectorId}`);
    }
  }

  if (filters.search) {
    const pattern = `%${filters.search}%`;
    conditions.push(
      sql`(
        conv.id ILIKE ${pattern}
        OR COALESCE(c.name, '') ILIKE ${pattern}
        OR COALESCE(c.phone, '') ILIKE ${pattern}
        OR COALESCE(conv.contact_phone, '') ILIKE ${pattern}
        OR COALESCE(c.email, '') ILIKE ${pattern}
        OR EXISTS (
          SELECT 1 FROM crm_accounts acc_s
          WHERE acc_s.tenant_id = ${tenantId}
            AND acc_s.id = c.account_id
            AND (COALESCE(acc_s.name, '') ILIKE ${pattern} OR COALESCE(acc_s.trade_name, '') ILIKE ${pattern} OR COALESCE(acc_s.document, '') ILIKE ${pattern})
        )
      )`,
    );
  }

  if (filters.dateTarget === "conversation") {
    if (dates.startIso) {
      const ts = toPgNaiveUtcTimestampString(dates.startIso);
      conditions.push(sql`conv.last_message_time >= ${ts}::timestamp`);
    }
    if (dates.endIso) {
      const ts = toPgNaiveUtcTimestampString(dates.endIso);
      conditions.push(sql`conv.last_message_time <= ${ts}::timestamp`);
    }
  }

  // Filtros de CRM (funil, etapa, campanha, fonte, status ou busca em negociação)
  const hasCrmFilter = Boolean(
    filters.onlyWithDeals ||
    filters.pipelineId ||
    filters.stageId ||
    filters.stageName ||
    (filters.dealStatus && filters.dealStatus !== "all") ||
    filters.campaign ||
    filters.source ||
    filters.dealQuery,
  );

  if (hasCrmFilter) {
    const dealConditions: SqlFragment[] = [sql`d.tenant_id = ${tenantId}`];
    if (!filters.includeTestContacts) {
      dealConditions.push(sql`COALESCE(d.is_test, false) = false`);
    }
    if (filters.pipelineId) {
      dealConditions.push(sql`d.pipeline_id = ${filters.pipelineId}`);
    }
    if (filters.stageId) {
      dealConditions.push(sql`d.stage_id = ${filters.stageId}`);
    }
    if (filters.stageName) {
      const upperName = filters.stageName.trim().toUpperCase();
      dealConditions.push(
        sql`EXISTS (
          SELECT 1 FROM crm_stages st_f
          WHERE st_f.tenant_id = ${tenantId}
            AND st_f.id = d.stage_id
            AND UPPER(TRIM(st_f.name)) = ${upperName}
        )`,
      );
    }
    if (filters.dealStatus && filters.dealStatus !== "all") {
      dealConditions.push(sql`d.status = ${filters.dealStatus}`);
    }
    if (filters.campaign) {
      dealConditions.push(sql`COALESCE(d.campaign, '') ILIKE ${`%${filters.campaign}%`}`);
    }
    if (filters.source) {
      dealConditions.push(sql`COALESCE(d.source, '') ILIKE ${`%${filters.source}%`}`);
    }
    if (filters.dealQuery) {
      const p = `%${filters.dealQuery}%`;
      dealConditions.push(
        sql`(COALESCE(d.title, '') ILIKE ${p} OR COALESCE(d.campaign, '') ILIKE ${p} OR COALESCE(d.source, '') ILIKE ${p})`,
      );
    }

    const dealWhere = joinSqlAnd(sql, dealConditions);
    conditions.push(
      sql`(
        EXISTS (
          SELECT 1
          FROM crm_conversation_deals cd
          JOIN crm_deals d ON d.id = cd.deal_id AND d.tenant_id = cd.tenant_id
          WHERE cd.tenant_id = ${tenantId}
            AND cd.conversation_id = conv.id
            AND cd.is_active = true
            AND ${dealWhere}
        )
        OR EXISTS (
          SELECT 1
          FROM crm_deal_contacts dc
          JOIN crm_deals d ON d.id = dc.deal_id AND d.tenant_id = dc.tenant_id
          WHERE dc.tenant_id = ${tenantId}
            AND dc.contact_id = conv.contact_id
            AND ${dealWhere}
        )
      )`,
    );
  }

  // Filtro por lista de identificadores (telefones / convId / contactId / dealId)
  if (parsedIdentifiers.hasInput) {
    if (!parsedIdentifiers.hasAnyValidMatcher) {
      conditions.push(sql`1 = 0`);
    } else {
      const idOrParts: SqlFragment[] = [];
      if (parsedIdentifiers.conversationIds.length > 0) {
        idOrParts.push(sql`conv.id = ANY(${parsedIdentifiers.conversationIds}::text[])`);
      }
      if (parsedIdentifiers.contactIds.length > 0) {
        idOrParts.push(sql`conv.contact_id = ANY(${parsedIdentifiers.contactIds}::text[])`);
      }
      if (parsedIdentifiers.phoneTerms.length > 0) {
        idOrParts.push(
          sql`regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.phoneTerms}::text[])`,
        );
        idOrParts.push(
          sql`regexp_replace(COALESCE(conv.contact_phone, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.phoneTerms}::text[])`,
        );
        idOrParts.push(
          sql`EXISTS (
            SELECT 1 FROM contact_phones cp
            WHERE cp.tenant_id = ${tenantId}
              AND cp.contact_id = conv.contact_id
              AND (
                cp.phone_identity = ANY(${parsedIdentifiers.phoneTerms}::text[])
                OR regexp_replace(COALESCE(cp.phone, ''), '[^0-9]', '', 'g') = ANY(${parsedIdentifiers.phoneTerms}::text[])
              )
          )`,
        );
      }
      if (parsedIdentifiers.dealIds.length > 0) {
        idOrParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_conversation_deals cd_id
            WHERE cd_id.tenant_id = ${tenantId}
              AND cd_id.conversation_id = conv.id
              AND cd_id.is_active = true
              AND cd_id.deal_id = ANY(${parsedIdentifiers.dealIds}::text[])
          )`,
        );
        idOrParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_deal_contacts dc_id
            WHERE dc_id.tenant_id = ${tenantId}
              AND dc_id.contact_id = conv.contact_id
              AND dc_id.deal_id = ANY(${parsedIdentifiers.dealIds}::text[])
          )`,
        );
      }
      if (parsedIdentifiers.rdDealIds.length > 0) {
        idOrParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_conversation_deals cd_rd
            JOIN crm_deals d_rd ON d_rd.id = cd_rd.deal_id AND d_rd.tenant_id = cd_rd.tenant_id
            WHERE cd_rd.tenant_id = ${tenantId}
              AND cd_rd.conversation_id = conv.id
              AND cd_rd.is_active = true
              AND LOWER(COALESCE(d_rd.rd_deal_id, '')) = ANY(${parsedIdentifiers.rdDealIds}::text[])
          )`,
        );
        idOrParts.push(
          sql`EXISTS (
            SELECT 1 FROM crm_deal_contacts dc_rd
            JOIN crm_deals d_rd ON d_rd.id = dc_rd.deal_id AND d_rd.tenant_id = dc_rd.tenant_id
            WHERE dc_rd.tenant_id = ${tenantId}
              AND dc_rd.contact_id = conv.contact_id
              AND LOWER(COALESCE(d_rd.rd_deal_id, '')) = ANY(${parsedIdentifiers.rdDealIds}::text[])
          )`,
        );
      }
      if (parsedIdentifiers.emails.length > 0) {
        idOrParts.push(
          sql`LOWER(TRIM(COALESCE(c.email, ''))) = ANY(${parsedIdentifiers.emails}::text[])`,
        );
      }
      conditions.push(sql`(${joinSqlOr(sql, idOrParts)})`);
    }
  }

  return joinSqlAnd(sql, conditions);
}

function buildConversationExportWhere(
  sql: ReportSqlClient,
  tenantId: string,
  filters: ConversationReportFilters,
  dates: ResolvedDateBounds,
  parsedIdentifiers: ParsedIdentifierFilters,
  msgWhere: SqlFragment,
): SqlFragment {
  const base = buildConversationFilterWhere(sql, tenantId, filters, dates, parsedIdentifiers);
  const shouldPushDownMessageExists =
    !filters.includeEmptyConversations &&
    ((filters.dateTarget === "message" && Boolean(dates.startIso || dates.endIso)) ||
      filters.senderTypes.length > 0);
  if (!shouldPushDownMessageExists) {
    return base;
  }
  return sql`${base} AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = conv.id AND ${msgWhere})`;
}

// ─── 1. Opções e Metadados de Filtros ───────────────────────────────────────

export interface CrmReportOptionsResponse {
  tenantId: string;
  aiPersonaName: string;
  reports: CrmReportCatalogItem[];
  allowedReportIds: CrmReportId[];
  pipelines: Array<{
    id: string;
    name: string;
    color: string;
    dealsCount: number;
    stages: Array<{ id: string; name: string; dealsCount: number }>;
  }>;
  distinctStageNames: Array<{ name: string; dealsCount: number }>;
  operators: Array<{ id: string; name: string }>;
  sectors: Array<{ id: string; name: string }>;
  campaigns: string[];
  sources: string[];
  lossReasons: string[];
  totals: {
    totalConversations: number;
    totalMessages: number;
    totalDeals: number;
  };
  limits: {
    xlsxMaxRows: number;
    xlsxMaxDeals: number;
    xlsxMaxDealTotalRows: number;
    xlsxMaxRodizioTransfers: number;
    maxIdentifiers: number;
  };
}

export async function getCrmReportOptions(
  tenantId: string,
  sql: ReportSqlClient = defaultSqlClient,
  scopeOptions?: {
    allowedReportIds?: CrmReportId[];
    authorizedPipelineIds?: string[] | null;
  },
): Promise<CrmReportOptionsResponse> {
  const aiPersona = getAiPersona(tenantId);
  const authorizedPipelineIds = scopeOptions?.authorizedPipelineIds ?? null;

  const [
    pipelineRows,
    stageRows,
    dealStageCounts,
    operatorRows,
    sectorRows,
    campaignRows,
    sourceRows,
    lossReasonRows,
    totalRows,
  ] = await Promise.all([
    sql`
      SELECT id, name, color, order_index
      FROM crm_pipelines
      WHERE tenant_id = ${tenantId}
      ORDER BY order_index ASC, name ASC
    `,
    sql`
      SELECT id, pipeline_id, name, order_index
      FROM crm_stages
      WHERE tenant_id = ${tenantId}
      ORDER BY order_index ASC, name ASC
    `,
    sql`
      SELECT pipeline_id, stage_id, COUNT(*)::int AS cnt
      FROM crm_deals
      WHERE tenant_id = ${tenantId} AND COALESCE(is_test, false) = false
      GROUP BY pipeline_id, stage_id
    `,
    sql`
      SELECT id, name
      FROM operators
      WHERE tenant_id = ${tenantId}
      ORDER BY name ASC
    `,
    sql`
      SELECT id, name
      FROM sectors
      WHERE tenant_id = ${tenantId}
      ORDER BY name ASC
    `,
    sql`
      SELECT DISTINCT TRIM(campaign) AS value
      FROM crm_deals
      WHERE tenant_id = ${tenantId}
        AND COALESCE(is_test, false) = false
        AND campaign IS NOT NULL
        AND TRIM(campaign) <> ''
      ORDER BY value ASC
      LIMIT 500
    `,
    sql`
      SELECT DISTINCT TRIM(source) AS value
      FROM crm_deals
      WHERE tenant_id = ${tenantId}
        AND COALESCE(is_test, false) = false
        AND source IS NOT NULL
        AND TRIM(source) <> ''
      ORDER BY value ASC
      LIMIT 500
    `,
    Promise.resolve(
      sql`
      SELECT DISTINCT TRIM(loss_reason) AS value
      FROM crm_deals
      WHERE tenant_id = ${tenantId}
        AND COALESCE(is_test, false) = false
        AND loss_reason IS NOT NULL
        AND TRIM(loss_reason) <> ''
      ORDER BY value ASC
      LIMIT 500
    `,
    ).catch(() => [] as SqlRow[]),
    sql`
      SELECT
        (SELECT COUNT(*)::int FROM conversations conv JOIN contacts c ON c.id = conv.contact_id AND c.tenant_id = conv.tenant_id WHERE conv.tenant_id = ${tenantId} AND COALESCE(c.is_test, false) = false) AS total_conversations,
        (SELECT COUNT(*)::int FROM messages WHERE tenant_id = ${tenantId}) AS total_messages,
        (SELECT COUNT(*)::int FROM crm_deals WHERE tenant_id = ${tenantId} AND COALESCE(is_test, false) = false) AS total_deals
    `,
  ]);

  const allowedPipelineSet = Array.isArray(authorizedPipelineIds)
    ? new Set(authorizedPipelineIds)
    : null;

  const stageCountMap = new Map<string, number>();
  const pipelineCountMap = new Map<string, number>();
  for (const row of dealStageCounts) {
    const pid = String(row.pipeline_id);
    if (allowedPipelineSet && !allowedPipelineSet.has(pid)) continue;
    const cnt = Number(row.cnt || 0);
    stageCountMap.set(String(row.stage_id), cnt);
    pipelineCountMap.set(pid, (pipelineCountMap.get(pid) || 0) + cnt);
  }

  const stagesByPipeline = new Map<
    string,
    Array<{ id: string; name: string; dealsCount: number }>
  >();
  const stageNameAgg = new Map<string, { name: string; dealsCount: number }>();

  for (const st of stageRows) {
    const stageId = String(st.id);
    const pipelineId = String(st.pipeline_id);
    if (allowedPipelineSet && !allowedPipelineSet.has(pipelineId)) continue;
    const stageName = String(st.name || "").trim();
    const dealsCount = stageCountMap.get(stageId) || 0;

    if (!stagesByPipeline.has(pipelineId)) stagesByPipeline.set(pipelineId, []);
    stagesByPipeline.get(pipelineId)!.push({ id: stageId, name: stageName, dealsCount });

    if (stageName) {
      const upperKey = stageName.toUpperCase();
      const prev = stageNameAgg.get(upperKey);
      if (prev) {
        prev.dealsCount += dealsCount;
      } else {
        stageNameAgg.set(upperKey, { name: stageName, dealsCount });
      }
    }
  }

  const pipelines = pipelineRows
    .filter((p: SqlRow) => !allowedPipelineSet || allowedPipelineSet.has(String(p.id)))
    .map((p: SqlRow) => ({
      id: String(p.id),
      name: String(p.name),
      color: String(p.color || "#0284c7"),
      dealsCount: pipelineCountMap.get(String(p.id)) || 0,
      stages: stagesByPipeline.get(String(p.id)) || [],
    }));

  const distinctStageNames = Array.from(stageNameAgg.values()).sort(
    (a, b) => b.dealsCount - a.dealsCount || a.name.localeCompare(b.name, "pt-BR"),
  );

  const allCatalog = getCrmReportsCatalog(tenantId);
  const allowedIds =
    scopeOptions?.allowedReportIds && scopeOptions.allowedReportIds.length > 0
      ? scopeOptions.allowedReportIds
      : allCatalog.map((r) => r.id);
  const filteredCatalog = allCatalog.filter((r) => allowedIds.includes(r.id));

  const authorizedDealsTotal = allowedPipelineSet
    ? Array.from(pipelineCountMap.values()).reduce((sum, n) => sum + n, 0)
    : Number(totalRows[0]?.total_deals ?? 0);

  return {
    tenantId,
    aiPersonaName: aiPersona.name,
    reports: filteredCatalog,
    allowedReportIds: allowedIds,
    pipelines,
    distinctStageNames,
    operators: operatorRows.map((op: SqlRow) => ({ id: String(op.id), name: String(op.name) })),
    sectors: sectorRows.map((s: SqlRow) => ({ id: String(s.id), name: String(s.name) })),
    campaigns: campaignRows.map((r: SqlRow) => String(r.value)).filter(Boolean),
    sources: sourceRows.map((r: SqlRow) => String(r.value)).filter(Boolean),
    lossReasons: lossReasonRows.map((r: SqlRow) => String(r.value)).filter(Boolean),
    totals: {
      totalConversations: Number(totalRows[0]?.total_conversations ?? 0),
      totalMessages: Number(totalRows[0]?.total_messages ?? 0),
      totalDeals: authorizedDealsTotal,
    },
    limits: {
      xlsxMaxRows: CRM_REPORT_XLSX_MAX_ROWS,
      xlsxMaxDeals: 15_000,
      xlsxMaxDealTotalRows: 120_000,
      xlsxMaxRodizioTransfers: 50_000,
      maxIdentifiers: CRM_REPORT_MAX_IDENTIFIERS,
    },
  };
}

// ─── 2. Prévia & Estimativa Rápida ──────────────────────────────────────────

export interface ConversationReportSampleRow {
  conversationId: string;
  leadName: string;
  leadPhone: string;
  channel: string;
  sentAtBrt: string;
  senderRoleLabel: string;
  senderName: string;
  isInternalNote: boolean;
  text: string;
}

export interface ConversationReportPreviewResult {
  tenantId: string;
  aiPersonaName: string;
  totalConversations: number;
  conversationsWithMessages: number;
  totalMessages: number;
  totalExportRows: number;
  senderBreakdown: {
    lead: number;
    vendedor: number;
    ai: number;
    sistema: number;
    internalNotes: number;
  };
  identifierStats: {
    hasInput: boolean;
    submittedCount: number;
    validPhoneInputs: number;
    conversationIds: number;
    contactIds: number;
    dealIds: number;
    rdDealIds: number;
    emails: number;
    matchedConversations: number;
  };
  xlsxAllowed: boolean;
  xlsxMaxRows: number;
  recommendedFormat: CrmReportExportFormat;
  sampleRows: ConversationReportSampleRow[];
}

export async function previewConversationsFullHistoryReport(
  tenantId: string,
  rawFilters: Partial<ConversationReportFilters>,
  sql: ReportSqlClient = defaultSqlClient,
): Promise<ConversationReportPreviewResult> {
  const filters = conversationReportFilterSchema.parse(rawFilters);
  const dates = resolveFilterDates(filters);
  const parsedIdentifiers = parseIdentifierFilterList(filters.identifiers);
  const aiPersona = getAiPersona(tenantId);

  const convWhere = buildConversationFilterWhere(sql, tenantId, filters, dates, parsedIdentifiers);
  const msgParts = buildMessageFilterParts(sql, tenantId, filters, dates, "m");
  const msgWhere = joinSqlAnd(sql, msgParts);

  const [statsRow] = await sql`
    WITH matched_convs AS (
      SELECT conv.id
      FROM conversations conv
      JOIN contacts c ON c.id = conv.contact_id AND c.tenant_id = conv.tenant_id
      WHERE ${convWhere}
    ),
    msg_stats AS (
      SELECT
        COUNT(DISTINCT m.conversation_id)::int AS conversations_with_messages,
        COUNT(*)::int AS total_messages,
        COUNT(*) FILTER (WHERE m.sender_type = 'client')::int AS lead_messages,
        COUNT(*) FILTER (WHERE m.sender_type = 'agent')::int AS vendor_messages,
        COUNT(*) FILTER (WHERE m.sender_type = 'bot')::int AS ai_messages,
        COUNT(*) FILTER (WHERE m.sender_type = 'system')::int AS system_messages,
        COUNT(*) FILTER (WHERE m.is_internal_note = true)::int AS internal_notes
      FROM messages m
      JOIN matched_convs mc ON mc.id = m.conversation_id
      WHERE ${msgWhere}
    )
    SELECT
      (SELECT COUNT(*)::int FROM matched_convs) AS total_conversations,
      ms.conversations_with_messages,
      ms.total_messages,
      ms.lead_messages,
      ms.vendor_messages,
      ms.ai_messages,
      ms.system_messages,
      ms.internal_notes
    FROM msg_stats ms
  `;

  const totalConversations = Number(statsRow?.total_conversations ?? 0);
  const conversationsWithMessages = Number(statsRow?.conversations_with_messages ?? 0);
  const totalMessages = Number(statsRow?.total_messages ?? 0);
  const emptyConversationsCount = Math.max(0, totalConversations - conversationsWithMessages);
  const totalExportRows = filters.includeEmptyConversations
    ? totalMessages + emptyConversationsCount
    : totalMessages;

  // Amostra rápida de até 6 mensagens reais do recorte
  const sampleDbRows =
    totalMessages > 0
      ? await sql`
          WITH sample_convs AS (
            SELECT
              conv.id,
              conv.contact_phone,
              conv.whatsapp_connection_id,
              c.name AS contact_name,
              c.phone AS contact_phone_primary,
              c.main_channel
            FROM conversations conv
            JOIN contacts c ON c.id = conv.contact_id AND c.tenant_id = conv.tenant_id
            WHERE ${convWhere}
              AND EXISTS (
                SELECT 1 FROM messages m
                WHERE m.conversation_id = conv.id AND ${msgWhere}
              )
            ORDER BY conv.last_message_time DESC NULLS LAST, conv.id ASC
            LIMIT 10
          )
          SELECT
            sc.id AS conversation_id,
            sc.contact_name,
            COALESCE(NULLIF(TRIM(sc.contact_phone), ''), sc.contact_phone_primary, '') AS lead_phone,
            sc.main_channel,
            sc.whatsapp_connection_id,
            m.sender_type,
            m.sender_name,
            m.is_internal_note,
            m.content,
            to_char(m.sent_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sent_at_iso
          FROM sample_convs sc
          JOIN messages m ON m.conversation_id = sc.id
          WHERE ${msgWhere}
          ORDER BY m.sent_at DESC, m.id DESC
          LIMIT 6
        `
      : [];

  const sampleRows: ConversationReportSampleRow[] = sampleDbRows.map((row: SqlRow) => {
    const ts = formatUtcIsoToBrtParts(String(row.sent_at_iso ?? ""));
    const role = mapMessageSenderRole(String(row.sender_type ?? ""), tenantId);
    return {
      conversationId: String(row.conversation_id),
      leadName: String(row.contact_name || ""),
      leadPhone: String(row.lead_phone || ""),
      channel: resolveConversationChannelLabel(
        String(row.conversation_id ?? ""),
        String(row.main_channel ?? ""),
        row.whatsapp_connection_id ? String(row.whatsapp_connection_id) : null,
      ),
      sentAtBrt: ts.full,
      senderRoleLabel: role.label,
      senderName: String(row.sender_name || ""),
      isInternalNote: Boolean(row.is_internal_note),
      text: String(row.content || ""),
    };
  });

  const xlsxAllowed = totalExportRows <= CRM_REPORT_XLSX_MAX_ROWS;

  return {
    tenantId,
    aiPersonaName: aiPersona.name,
    totalConversations,
    conversationsWithMessages,
    totalMessages,
    totalExportRows,
    senderBreakdown: {
      lead: Number(statsRow?.lead_messages ?? 0),
      vendedor: Number(statsRow?.vendor_messages ?? 0),
      ai: Number(statsRow?.ai_messages ?? 0),
      sistema: Number(statsRow?.system_messages ?? 0),
      internalNotes: Number(statsRow?.internal_notes ?? 0),
    },
    identifierStats: {
      hasInput: parsedIdentifiers.hasInput,
      submittedCount: parsedIdentifiers.submittedCount,
      validPhoneInputs: parsedIdentifiers.validPhoneInputs,
      conversationIds: parsedIdentifiers.conversationIds.length,
      contactIds: parsedIdentifiers.contactIds.length,
      dealIds: parsedIdentifiers.dealIds.length,
      rdDealIds: parsedIdentifiers.rdDealIds.length,
      emails: parsedIdentifiers.emails.length,
      matchedConversations: totalConversations,
    },
    xlsxAllowed,
    xlsxMaxRows: CRM_REPORT_XLSX_MAX_ROWS,
    recommendedFormat: xlsxAllowed ? "xlsx" : "csv",
    sampleRows,
  };
}

// ─── 3. Motor de Leitura em Lotes por Keyset Cursor (Zero OOM) ──────────────

interface ConversationBatchRow {
  conversationId: string;
  contactId: string;
  leadName: string;
  leadPhone: string;
  leadEmail: string;
  accountName: string;
  accountDocument: string;
  channel: string;
  queueState: string;
  queueStateLabel: string;
  operatorName: string;
  sectorName: string;
  createdAtIso: string;
  lastMessageTimeIso: string;
  linkedDeals: Array<{
    dealId: string;
    title: string;
    status: string;
    pipelineName: string;
    stageName: string;
    campaign: string;
    source: string;
  }>;
  pipelineNamesJoined: string;
  stageNamesJoined: string;
  campaignsJoined: string;
}

interface MessageBatchRow {
  id: string;
  conversationId: string;
  sentAtIso: string;
  sentAtCursor: string;
  senderType: string;
  senderName: string;
  isInternalNote: boolean;
  content: string;
  mediaInterpretation: string;
  provider: string;
  direction: string;
  status: string;
}

async function fetchConversationBatchWithDeals(
  sql: ReportSqlClient,
  tenantId: string,
  convWhere: SqlFragment,
  lastConvId: string,
  batchSize: number,
): Promise<ConversationBatchRow[]> {
  const convRows = await sql`
    SELECT
      conv.id AS conversation_id,
      conv.contact_id,
      conv.contact_phone,
      conv.whatsapp_connection_id,
      conv.queue_state,
      to_char(conv.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
      to_char(conv.last_message_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_message_time_iso,
      c.name AS contact_name,
      c.phone AS contact_phone_primary,
      c.email AS contact_email,
      c.cnpj AS contact_cnpj,
      c.cpf AS contact_cpf,
      c.main_channel,
      acc.name AS account_name,
      acc.trade_name AS account_trade_name,
      acc.document AS account_document,
      op.name AS operator_name,
      s.name AS sector_name
    FROM conversations conv
    JOIN contacts c ON c.id = conv.contact_id AND c.tenant_id = conv.tenant_id
    LEFT JOIN crm_accounts acc ON acc.id = c.account_id AND acc.tenant_id = conv.tenant_id
    LEFT JOIN operators op ON op.id = conv.operator_id AND op.tenant_id = conv.tenant_id
    LEFT JOIN sectors s ON s.id = conv.sector_id AND s.tenant_id = conv.tenant_id
    WHERE ${convWhere}
      ${lastConvId ? sql`AND conv.id > ${lastConvId}` : sql``}
    ORDER BY conv.id ASC
    LIMIT ${batchSize}
  `;

  if (!convRows || convRows.length === 0) return [];

  const convIds = convRows.map((r: SqlRow) => String(r.conversation_id));
  const contactIds = Array.from(new Set(convRows.map((r: SqlRow) => String(r.contact_id))));

  // Busca deals vinculados diretamente à conversa OU via contato em 1 única consulta
  const [directDealRows, contactDealRows] = await Promise.all([
    sql`
      SELECT
        cd.conversation_id,
        d.id AS deal_id,
        d.title,
        d.status,
        d.campaign,
        d.source,
        p.name AS pipeline_name,
        st.name AS stage_name
      FROM crm_conversation_deals cd
      JOIN crm_deals d ON d.id = cd.deal_id AND d.tenant_id = cd.tenant_id
      LEFT JOIN crm_pipelines p ON p.id = d.pipeline_id AND p.tenant_id = d.tenant_id
      LEFT JOIN crm_stages st ON st.id = d.stage_id AND st.tenant_id = d.tenant_id
      WHERE cd.tenant_id = ${tenantId}
        AND cd.is_active = true
        AND cd.conversation_id = ANY(${convIds}::text[])
        AND COALESCE(d.is_test, false) = false
      ORDER BY d.updated_at DESC
    `,
    sql`
      SELECT
        dc.contact_id,
        d.id AS deal_id,
        d.title,
        d.status,
        d.campaign,
        d.source,
        p.name AS pipeline_name,
        st.name AS stage_name
      FROM crm_deal_contacts dc
      JOIN crm_deals d ON d.id = dc.deal_id AND d.tenant_id = dc.tenant_id
      LEFT JOIN crm_pipelines p ON p.id = d.pipeline_id AND p.tenant_id = d.tenant_id
      LEFT JOIN crm_stages st ON st.id = d.stage_id AND st.tenant_id = d.tenant_id
      WHERE dc.tenant_id = ${tenantId}
        AND dc.contact_id = ANY(${contactIds}::text[])
        AND COALESCE(d.is_test, false) = false
      ORDER BY d.updated_at DESC
    `,
  ]);

  const dealsByConv = new Map<string, Map<string, ConversationBatchRow["linkedDeals"][number]>>();
  const dealsByContact = new Map<string, Array<ConversationBatchRow["linkedDeals"][number]>>();

  for (const row of directDealRows) {
    const cid = String(row.conversation_id);
    if (!dealsByConv.has(cid)) dealsByConv.set(cid, new Map());
    dealsByConv.get(cid)!.set(String(row.deal_id), {
      dealId: String(row.deal_id),
      title: String(row.title || ""),
      status: String(row.status || ""),
      pipelineName: String(row.pipeline_name || ""),
      stageName: String(row.stage_name || ""),
      campaign: String(row.campaign || ""),
      source: String(row.source || ""),
    });
  }

  for (const row of contactDealRows) {
    const contactId = String(row.contact_id);
    if (!dealsByContact.has(contactId)) dealsByContact.set(contactId, []);
    dealsByContact.get(contactId)!.push({
      dealId: String(row.deal_id),
      title: String(row.title || ""),
      status: String(row.status || ""),
      pipelineName: String(row.pipeline_name || ""),
      stageName: String(row.stage_name || ""),
      campaign: String(row.campaign || ""),
      source: String(row.source || ""),
    });
  }

  return convRows.map((r: SqlRow) => {
    const conversationId = String(r.conversation_id);
    const contactId = String(r.contact_id);
    const mergedDeals = new Map<string, ConversationBatchRow["linkedDeals"][number]>(
      dealsByConv.get(conversationId) || [],
    );
    for (const d of dealsByContact.get(contactId) || []) {
      if (!mergedDeals.has(d.dealId)) {
        mergedDeals.set(d.dealId, d);
      }
    }
    const linkedDeals = Array.from(mergedDeals.values());
    const pipelineNames = Array.from(
      new Set(linkedDeals.map((d) => d.pipelineName).filter(Boolean)),
    );
    const stageNames = Array.from(new Set(linkedDeals.map((d) => d.stageName).filter(Boolean)));
    const campaigns = Array.from(new Set(linkedDeals.map((d) => d.campaign).filter(Boolean)));

    const primaryPhone =
      String(r.contact_phone || "").trim() || String(r.contact_phone_primary || "").trim();
    const accountName = String(r.account_name || r.account_trade_name || "").trim();
    const accountDocument = String(
      r.account_document || r.contact_cnpj || r.contact_cpf || "",
    ).trim();

    return {
      conversationId,
      contactId,
      leadName: String(r.contact_name || "").trim(),
      leadPhone: primaryPhone,
      leadEmail: String(r.contact_email || "").trim(),
      accountName,
      accountDocument,
      channel: resolveConversationChannelLabel(
        conversationId,
        r.main_channel ? String(r.main_channel) : null,
        r.whatsapp_connection_id ? String(r.whatsapp_connection_id) : null,
      ),
      queueState: String(r.queue_state || ""),
      queueStateLabel: formatQueueStateLabel(r.queue_state ? String(r.queue_state) : null),
      operatorName: String(r.operator_name || "").trim(),
      sectorName: String(r.sector_name || "").trim(),
      createdAtIso: String(r.created_at_iso || ""),
      lastMessageTimeIso: String(r.last_message_time_iso || ""),
      linkedDeals,
      pipelineNamesJoined: pipelineNames.join(" | "),
      stageNamesJoined: stageNames.join(" | "),
      campaignsJoined: campaigns.join(" | "),
    };
  });
}

async function* iterateBatchMessagesByConversation(
  sql: ReportSqlClient,
  msgWhere: SqlFragment,
  conversationIds: string[],
): AsyncGenerator<MessageBatchRow[]> {
  if (conversationIds.length === 0) return;

  let cursorConvId = "";
  let cursorSentAt = "";
  let cursorMsgId = "";

  while (true) {
    const rows = await sql`
      SELECT
        m.id,
        m.conversation_id,
        m.sender_type,
        m.sender_name,
        m.is_internal_note,
        m.content,
        m.media_interpretation,
        m.provider,
        m.direction,
        m.status,
        to_char(m.sent_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sent_at_iso,
        to_char(m.sent_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS sent_at_cursor
      FROM messages m
      WHERE ${msgWhere}
        AND m.conversation_id = ANY(${conversationIds}::text[])
        ${
          cursorConvId
            ? sql`AND (m.conversation_id, m.sent_at, m.id) > (${cursorConvId}, ${cursorSentAt}::timestamp, ${cursorMsgId})`
            : sql``
        }
      ORDER BY m.conversation_id ASC, m.sent_at ASC, m.id ASC
      LIMIT ${MESSAGE_STREAM_CHUNK_SIZE}
    `;

    if (!rows || rows.length === 0) break;

    const mapped: MessageBatchRow[] = rows.map((row: SqlRow) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      sentAtIso: String(row.sent_at_iso || ""),
      sentAtCursor: String(row.sent_at_cursor || ""),
      senderType: String(row.sender_type || ""),
      senderName: String(row.sender_name || ""),
      isInternalNote: Boolean(row.is_internal_note),
      content: String(row.content ?? ""),
      mediaInterpretation: String(row.media_interpretation ?? ""),
      provider: String(row.provider ?? ""),
      direction: String(row.direction ?? ""),
      status: String(row.status ?? ""),
    }));

    yield mapped;

    if (rows.length < MESSAGE_STREAM_CHUNK_SIZE) break;
    const last = mapped[mapped.length - 1];
    cursorConvId = last.conversationId;
    cursorSentAt = last.sentAtCursor;
    cursorMsgId = last.id;
  }
}

function buildTabularRowValues(
  conv: ConversationBatchRow,
  msg: MessageBatchRow | null,
  tenantId: string,
): string[] {
  if (!msg) {
    return [
      conv.conversationId,
      conv.contactId,
      conv.leadName,
      conv.leadPhone,
      conv.leadEmail,
      conv.accountName,
      conv.accountDocument,
      conv.channel,
      conv.queueStateLabel,
      conv.operatorName,
      conv.sectorName,
      conv.pipelineNamesJoined,
      conv.stageNamesJoined,
      conv.campaignsJoined,
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ];
  }

  const ts = formatUtcIsoToBrtParts(msg.sentAtIso);
  const role = mapMessageSenderRole(msg.senderType, tenantId);

  return [
    conv.conversationId,
    conv.contactId,
    conv.leadName,
    conv.leadPhone,
    conv.leadEmail,
    conv.accountName,
    conv.accountDocument,
    conv.channel,
    conv.queueStateLabel,
    conv.operatorName,
    conv.sectorName,
    conv.pipelineNamesJoined,
    conv.stageNamesJoined,
    conv.campaignsJoined,
    msg.id,
    ts.full,
    ts.date,
    ts.time,
    ts.iso,
    role.label,
    msg.senderName,
    msg.isInternalNote ? "Sim" : "Não",
    msg.content,
    msg.mediaInterpretation,
    formatMessageDirectionLabel(msg.direction),
    msg.status,
  ];
}

// ─── 4. Exportação Streaming CSV (UTF-8 BOM, ';' para Microsoft Excel) ──────

export interface StreamCompletionStats {
  totalConversations: number;
  totalMessages: number;
  cancelled: boolean;
}

export function createConversationsCsvStream(
  tenantId: string,
  rawFilters: Partial<ConversationReportFilters>,
  sql: ReportSqlClient = defaultSqlClient,
  onComplete?: (stats: StreamCompletionStats) => void | Promise<void>,
): ReadableStream<Uint8Array> {
  const filters = conversationReportFilterSchema.parse(rawFilters);
  const dates = resolveFilterDates(filters);
  const parsedIdentifiers = parseIdentifierFilterList(filters.identifiers);
  const msgWhere = joinSqlAnd(sql, buildMessageFilterParts(sql, tenantId, filters, dates, "m"));
  const convWhere = buildConversationExportWhere(
    sql,
    tenantId,
    filters,
    dates,
    parsedIdentifiers,
    msgWhere,
  );
  const encoder = new TextEncoder();

  let cancelled = false;
  let exportedConversationsCount = 0;
  let exportedMessagesCount = 0;
  let completionNotified = false;

  const notifyComplete = async (wasCancelled: boolean) => {
    if (completionNotified) return;
    completionNotified = true;
    try {
      await onComplete?.({
        totalConversations: exportedConversationsCount,
        totalMessages: exportedMessagesCount,
        cancelled: wasCancelled,
      });
    } catch (err) {
      console.warn("[CRM Reports CSV] Falha ao registrar conclusão da exportação:", err);
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // BOM UTF-8 + Cabeçalho ';' (abre direto no Excel PT-BR preservando acentos)
        controller.enqueue(
          encoder.encode(
            `\uFEFF${CONVERSATION_REPORT_TABULAR_HEADERS.map(escapeCsvCell).join(";")}\r\n`,
          ),
        );

        let lastConvId = "";

        while (!cancelled) {
          const convBatch = await fetchConversationBatchWithDeals(
            sql,
            tenantId,
            convWhere,
            lastConvId,
            CONVERSATION_STREAM_BATCH_SIZE,
          );
          if (convBatch.length === 0) break;

          const convMap = new Map<string, ConversationBatchRow>();
          const convIds: string[] = [];
          for (const c of convBatch) {
            convMap.set(c.conversationId, c);
            convIds.push(c.conversationId);
          }

          const convsWithMsgs = new Set<string>();

          for await (const msgChunk of iterateBatchMessagesByConversation(sql, msgWhere, convIds)) {
            if (cancelled) break;
            const lines: string[] = [];
            for (const msg of msgChunk) {
              const conv = convMap.get(msg.conversationId);
              if (!conv) continue;
              convsWithMsgs.add(msg.conversationId);
              const cells = buildTabularRowValues(conv, msg, tenantId);
              lines.push(cells.map(escapeCsvCell).join(";"));
              exportedMessagesCount += 1;
            }
            if (lines.length > 0) {
              controller.enqueue(encoder.encode(`${lines.join("\r\n")}\r\n`));
            }
          }

          exportedConversationsCount += convsWithMsgs.size;

          if (filters.includeEmptyConversations && !cancelled) {
            const emptyLines: string[] = [];
            for (const conv of convBatch) {
              if (!convsWithMsgs.has(conv.conversationId)) {
                const cells = buildTabularRowValues(conv, null, tenantId);
                emptyLines.push(cells.map(escapeCsvCell).join(";"));
                exportedConversationsCount += 1;
              }
            }
            if (emptyLines.length > 0) {
              controller.enqueue(encoder.encode(`${emptyLines.join("\r\n")}\r\n`));
            }
          }

          lastConvId = convBatch[convBatch.length - 1].conversationId;
          if (convBatch.length < CONVERSATION_STREAM_BATCH_SIZE) break;
        }

        if (!cancelled) {
          await notifyComplete(false);
          controller.close();
        } else {
          await notifyComplete(true);
        }
      } catch (err) {
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel() {
      cancelled = true;
      void notifyComplete(true);
    },
  });
}

// ─── 5. Exportação Streaming JSON (Agrupado por Conversa, Memória O(1)) ─────

export function createConversationsJsonStream(
  tenantId: string,
  rawFilters: Partial<ConversationReportFilters>,
  sql: ReportSqlClient = defaultSqlClient,
  onComplete?: (stats: StreamCompletionStats) => void | Promise<void>,
): ReadableStream<Uint8Array> {
  const filters = conversationReportFilterSchema.parse(rawFilters);
  const dates = resolveFilterDates(filters);
  const parsedIdentifiers = parseIdentifierFilterList(filters.identifiers);
  const msgWhere = joinSqlAnd(sql, buildMessageFilterParts(sql, tenantId, filters, dates, "m"));
  const convWhere = buildConversationExportWhere(
    sql,
    tenantId,
    filters,
    dates,
    parsedIdentifiers,
    msgWhere,
  );
  const aiPersona = getAiPersona(tenantId);
  const encoder = new TextEncoder();

  let cancelled = false;
  let exportedConversationsCount = 0;
  let exportedMessagesCount = 0;
  let completionNotified = false;

  const notifyComplete = async (wasCancelled: boolean) => {
    if (completionNotified) return;
    completionNotified = true;
    try {
      await onComplete?.({
        totalConversations: exportedConversationsCount,
        totalMessages: exportedMessagesCount,
        cancelled: wasCancelled,
      });
    } catch (err) {
      console.warn("[CRM Reports JSON] Falha ao registrar conclusão da exportação:", err);
    }
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const exportedAt = new Date().toISOString();
        const headerJson = JSON.stringify({
          report: "conversations_full_history",
          tenantId,
          aiPersonaName: aiPersona.name,
          exportedAt,
          exportedAtBrt: formatUtcIsoToBrtParts(exportedAt).full,
          filters: {
            pipelineId: filters.pipelineId || null,
            stageId: filters.stageId || null,
            stageName: filters.stageName || null,
            dealStatus: filters.dealStatus,
            campaign: filters.campaign || null,
            source: filters.source || null,
            dealQuery: filters.dealQuery || null,
            queueStates: filters.queueStates,
            channel: filters.channel,
            operatorId: filters.operatorId || null,
            sectorId: filters.sectorId || null,
            search: filters.search || null,
            dateTarget: filters.dateTarget,
            dateFrom: filters.dateFrom || null,
            dateTo: filters.dateTo || null,
            senderTypes: filters.senderTypes,
            includeInternalNotes: filters.includeInternalNotes,
            includeSystemMessages: filters.includeSystemMessages,
            includeEmptyConversations: filters.includeEmptyConversations,
            identifiersSubmittedCount: parsedIdentifiers.submittedCount,
          },
        });

        // Remove '}' final para abrir o array "conversations": [
        controller.enqueue(encoder.encode(`${headerJson.slice(0, -1)},"conversations":[`));

        let lastConvId = "";

        const emitConversationStart = (conv: ConversationBatchRow) => {
          const prefix = exportedConversationsCount > 0 ? "," : "";
          const convMeta = JSON.stringify({
            conversationId: conv.conversationId,
            contactId: conv.contactId,
            leadName: conv.leadName,
            leadPhone: conv.leadPhone,
            leadEmail: conv.leadEmail || null,
            accountName: conv.accountName || null,
            accountDocument: conv.accountDocument || null,
            channel: conv.channel,
            queueState: conv.queueState,
            queueStateLabel: conv.queueStateLabel,
            operatorName: conv.operatorName || null,
            sectorName: conv.sectorName || null,
            createdAt: conv.createdAtIso || null,
            lastMessageTime: conv.lastMessageTimeIso || null,
            linkedDeals: conv.linkedDeals,
          });
          exportedConversationsCount += 1;
          return `${prefix}${convMeta.slice(0, -1)},"messages":[`;
        };

        const serializeMessage = (msg: MessageBatchRow, isFirstInConv: boolean) => {
          const ts = formatUtcIsoToBrtParts(msg.sentAtIso);
          const role = mapMessageSenderRole(msg.senderType, tenantId);
          exportedMessagesCount += 1;
          const json = JSON.stringify({
            messageId: msg.id,
            sentAt: ts.iso || null,
            sentAtBrt: ts.full || null,
            senderRole: role.code,
            senderRoleLabel: role.label,
            senderType: msg.senderType,
            senderName: msg.senderName,
            isInternalNote: msg.isInternalNote,
            text: msg.content,
            mediaInterpretation: msg.mediaInterpretation || null,
            provider: msg.provider || null,
            direction: msg.direction || null,
            status: msg.status || null,
          });
          return isFirstInConv ? json : `,${json}`;
        };

        while (!cancelled) {
          const convBatch = await fetchConversationBatchWithDeals(
            sql,
            tenantId,
            convWhere,
            lastConvId,
            CONVERSATION_STREAM_BATCH_SIZE,
          );
          if (convBatch.length === 0) break;

          const convMap = new Map<string, ConversationBatchRow>();
          const convIds: string[] = [];
          for (const c of convBatch) {
            convMap.set(c.conversationId, c);
            convIds.push(c.conversationId);
          }

          let openConvId: string | null = null;
          let openConvMsgCount = 0;
          const emittedConvIds = new Set<string>();

          const closeOpenConv = (): string => {
            if (!openConvId) return "";
            const chunk = `],"totalMessages":${openConvMsgCount}}`;
            openConvId = null;
            openConvMsgCount = 0;
            return chunk;
          };

          for await (const msgChunk of iterateBatchMessagesByConversation(sql, msgWhere, convIds)) {
            if (cancelled) break;
            let buffer = "";

            for (const msg of msgChunk) {
              const conv = convMap.get(msg.conversationId);
              if (!conv) continue;

              if (openConvId !== msg.conversationId) {
                buffer += closeOpenConv();
                buffer += emitConversationStart(conv);
                openConvId = msg.conversationId;
                openConvMsgCount = 0;
                emittedConvIds.add(msg.conversationId);
              }

              buffer += serializeMessage(msg, openConvMsgCount === 0);
              openConvMsgCount += 1;
            }

            if (buffer.length > 0) {
              controller.enqueue(encoder.encode(buffer));
            }
          }

          let tailBuffer = closeOpenConv();

          if (filters.includeEmptyConversations && !cancelled) {
            for (const conv of convBatch) {
              if (!emittedConvIds.has(conv.conversationId)) {
                tailBuffer += `${emitConversationStart(conv)}],"totalMessages":0}`;
              }
            }
          }

          if (tailBuffer.length > 0 && !cancelled) {
            controller.enqueue(encoder.encode(tailBuffer));
          }

          lastConvId = convBatch[convBatch.length - 1].conversationId;
          if (convBatch.length < CONVERSATION_STREAM_BATCH_SIZE) break;
        }

        if (!cancelled) {
          controller.enqueue(
            encoder.encode(
              `],"summary":{"totalConversationsExported":${exportedConversationsCount},"totalMessagesExported":${exportedMessagesCount}}}`,
            ),
          );
          await notifyComplete(false);
          controller.close();
        } else {
          await notifyComplete(true);
        }
      } catch (err) {
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel() {
      cancelled = true;
      void notifyComplete(true);
    },
  });
}

// ─── 6. Exportação Excel (.xlsx) com Proteção de Memória ────────────────────

export class CrmReportLimitError extends Error {
  readonly code = "XLSX_ROW_LIMIT_EXCEEDED";
  readonly statusCode = 422;
  readonly totalRows: number;
  readonly maxRows: number;

  constructor(totalRows: number, maxRows: number) {
    super(
      `O recorte selecionado possui ${totalRows.toLocaleString("pt-BR")} linhas, acima do limite seguro de ${maxRows.toLocaleString("pt-BR")} linhas para geração de planilha .xlsx. Selecione o formato CSV para Excel (.csv) ou JSON (.json) em streaming ilimitado, ou refine os filtros.`,
    );
    this.totalRows = totalRows;
    this.maxRows = maxRows;
  }
}

export async function generateConversationsXlsxBuffer(
  tenantId: string,
  rawFilters: Partial<ConversationReportFilters>,
  generatedByName: string,
  sql: ReportSqlClient = defaultSqlClient,
): Promise<{
  buffer: Buffer;
  totalConversations: number;
  totalMessages: number;
  totalRows: number;
}> {
  const filters = conversationReportFilterSchema.parse(rawFilters);
  const preview = await previewConversationsFullHistoryReport(tenantId, filters, sql);

  if (preview.totalExportRows > CRM_REPORT_XLSX_MAX_ROWS) {
    throw new CrmReportLimitError(preview.totalExportRows, CRM_REPORT_XLSX_MAX_ROWS);
  }

  const dates = resolveFilterDates(filters);
  const parsedIdentifiers = parseIdentifierFilterList(filters.identifiers);
  const msgWhere = joinSqlAnd(sql, buildMessageFilterParts(sql, tenantId, filters, dates, "m"));
  const convWhere = buildConversationExportWhere(
    sql,
    tenantId,
    filters,
    dates,
    parsedIdentifiers,
    msgWhere,
  );

  const rows: string[][] = [[...CONVERSATION_REPORT_TABULAR_HEADERS]];
  let lastConvId = "";
  let totalConversationsExported = 0;
  let totalMessagesExported = 0;

  while (true) {
    const convBatch = await fetchConversationBatchWithDeals(
      sql,
      tenantId,
      convWhere,
      lastConvId,
      CONVERSATION_STREAM_BATCH_SIZE,
    );
    if (convBatch.length === 0) break;

    const convMap = new Map<string, ConversationBatchRow>();
    const convIds: string[] = [];
    for (const c of convBatch) {
      convMap.set(c.conversationId, c);
      convIds.push(c.conversationId);
    }

    const convsWithMsgs = new Set<string>();

    for await (const msgChunk of iterateBatchMessagesByConversation(sql, msgWhere, convIds)) {
      for (const msg of msgChunk) {
        const conv = convMap.get(msg.conversationId);
        if (!conv) continue;
        convsWithMsgs.add(msg.conversationId);
        rows.push(buildTabularRowValues(conv, msg, tenantId).map(sanitizeXlsxCell));
        totalMessagesExported += 1;
      }
    }

    totalConversationsExported += convsWithMsgs.size;

    if (filters.includeEmptyConversations) {
      for (const conv of convBatch) {
        if (!convsWithMsgs.has(conv.conversationId)) {
          rows.push(buildTabularRowValues(conv, null, tenantId).map(sanitizeXlsxCell));
          totalConversationsExported += 1;
        }
      }
    }

    lastConvId = convBatch[convBatch.length - 1].conversationId;
    if (convBatch.length < CONVERSATION_STREAM_BATCH_SIZE) break;
  }

  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const wsMessages = XLSX.utils.aoa_to_sheet(rows);

  const colWidths = [
    28, 26, 26, 18, 26, 28, 18, 22, 22, 22, 18, 26, 26, 24, 28, 20, 13, 11, 25, 14, 22, 12, 65, 45,
    12, 14,
  ];
  wsMessages["!cols"] = colWidths.map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, wsMessages, "Mensagens");

  const aiPersona = getAiPersona(tenantId);
  const nowBrt = formatUtcIsoToBrtParts(new Date()).full;
  const summaryRows: Array<[string, string | number]> = [
    ["Relatório", "Histórico Completo de Conversas e Mensagens"],
    ["Empresa / Tenant", tenantId],
    ["Persona de IA", aiPersona.name],
    ["Gerado em (BRT)", nowBrt],
    ["Gerado por", generatedByName],
    ["Conversas exportadas", totalConversationsExported],
    ["Mensagens exportadas", totalMessagesExported],
    ["Mensagens do Lead", preview.senderBreakdown.lead],
    ["Mensagens de Vendedores", preview.senderBreakdown.vendedor],
    [`Mensagens de ${aiPersona.name}`, preview.senderBreakdown.ai],
    ["Mensagens do Sistema", preview.senderBreakdown.sistema],
    ["Notas Internas", preview.senderBreakdown.internalNotes],
    ["Filtro — Período inicial", filters.dateFrom || "Todo o histórico"],
    ["Filtro — Período final", filters.dateTo || "Todo o histórico"],
    ["Filtro — Campanha", filters.campaign || "Todas"],
    ["Filtro — Fonte", filters.source || "Todas"],
    ["Filtro — Etapa", filters.stageName || filters.stageId || "Todas"],
    [
      "Filtro — Lista de leads/IDs",
      parsedIdentifiers.submittedCount > 0
        ? `${parsedIdentifiers.submittedCount} itens`
        : "Não aplicado",
    ],
  ];

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 30 }, { wch: 50 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Resumo");

  const arrayBuffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  return {
    buffer: arrayBuffer,
    totalConversations: totalConversationsExported,
    totalMessages: totalMessagesExported,
    totalRows: Math.max(0, rows.length - 1),
  };
}
