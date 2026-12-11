/**
 * Helpers puros e multi-tenant para resolver autoria e títulos estruturados
 * na linha do tempo de negociações do CRM (eventos de auditoria e atividades/notas).
 *
 * Compartilhado entre backend (CrmService) e frontend (DealDetailModal)
 * para garantir consistência absoluta entre API e interface, respeitando
 * a persona de IA de cada tenant (Fagner no Tecfag, Valentina na Valem).
 */

export const RD_IMPORT_AUTHOR_LABEL = "RD Station (Importação)";
export const RD_MARKETING_AUTHOR_LABEL = "RD Marketing";

const GENERIC_SYSTEM_ACTOR_NAMES = new Set([
  "sistema",
  "system",
  "crm",
  "operador",
  "automação",
  "automacao",
]);

const GENERIC_NOTE_TITLES = new Set([
  "",
  "anotação",
  "anotacao",
  "nota",
  "nota comercial",
  "nota do atendimento",
  "nota inicial",
]);

export function isGenericSystemActorName(name: string | null | undefined): boolean {
  const clean = String(name || "")
    .trim()
    .toLowerCase();
  if (!clean) return true;
  return GENERIC_SYSTEM_ACTOR_NAMES.has(clean);
}

export function isRdImportActivity(params: { id?: string | null; title?: string | null }): boolean {
  const idStr = String(params.id || "")
    .trim()
    .toLowerCase();
  const titleStr = String(params.title || "")
    .trim()
    .toLowerCase();
  if (idStr.startsWith("note-rd-")) return true;
  if (titleStr.includes("(rd station)")) return true;
  if (titleStr.includes("histórico / informações complementares (rd")) return true;
  if (titleStr.includes("historico / informacoes complementares (rd")) return true;
  return false;
}

export function isRdMarketingActivity(params: {
  id?: string | null;
  title?: string | null;
  description?: string | null;
  actorName?: string | null;
}): boolean {
  const idStr = String(params.id || "")
    .trim()
    .toLowerCase();
  const titleStr = String(params.title || "").trim();
  const descStr = String(params.description || "").trim();
  const actorStr = String(params.actorName || "").trim();
  if (actorStr === RD_MARKETING_AUTHOR_LABEL || actorStr === "Automação RD Station Marketing") {
    return true;
  }
  if (idStr.startsWith("act-rdret-")) return true;
  if (titleStr.includes("RD Marketing")) return true;
  if (descStr.startsWith("Conversão RD Marketing:")) return true;
  return false;
}

export function isAiSdrActivity(params: {
  id?: string | null;
  title?: string | null;
  description?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  actorName?: string | null;
  aiPersonaName: string;
}): boolean {
  const idStr = String(params.id || "")
    .trim()
    .toLowerCase();
  const titleStr = String(params.title || "").trim();
  const titleLower = titleStr.toLowerCase();
  const descStr = String(params.description || "").trim();
  const actorStr = String(params.actorName || "").trim();
  const personaLower = String(params.aiPersonaName || "")
    .trim()
    .toLowerCase();
  const hasHumanOperator = Boolean(params.operatorId || params.operatorName);

  if (actorStr && personaLower && actorStr.toLowerCase() === personaLower) {
    return true;
  }
  // Nota interna de aprovação gerada pela IA (chat-note-fappr-*)
  if (idStr.startsWith("chat-note-fappr-") || idStr.startsWith("note-fappr-")) {
    return true;
  }
  // Briefing final da triagem espelhado automaticamente (sem revisão humana)
  if (idStr.startsWith("brief-") && !hasHumanOperator && !titleLower.startsWith("revisão humana")) {
    return true;
  }
  if (titleStr.includes("Triagem SDR")) {
    return true;
  }
  if (
    !hasHumanOperator &&
    (titleLower.startsWith("resumo da triagem") || titleLower === "briefing final da triagem")
  ) {
    return true;
  }
  if (!hasHumanOperator && descStr.toLowerCase().includes("triado automaticamente pel")) {
    return true;
  }
  if (titleStr === "Responder o contato" && !hasHumanOperator) {
    return true;
  }
  return false;
}

export function resolveStructuredNoteDisplayTitle(params: {
  title?: string | null;
  isNote?: boolean;
}): {
  noteTaskCompletionTitle: string | null;
  noteDisplayTitle: string | null;
} {
  if (!params.isNote) {
    return { noteTaskCompletionTitle: null, noteDisplayTitle: null };
  }
  const titleStr = String(params.title || "").trim();
  if (/^Conclusão da tarefa:\s*/i.test(titleStr)) {
    const taskTitle = titleStr.replace(/^Conclusão da tarefa:\s*/i, "").trim() || null;
    return { noteTaskCompletionTitle: taskTitle, noteDisplayTitle: null };
  }
  if (GENERIC_NOTE_TITLES.has(titleStr.toLowerCase())) {
    return { noteTaskCompletionTitle: null, noteDisplayTitle: null };
  }
  return { noteTaskCompletionTitle: null, noteDisplayTitle: titleStr };
}

export function classifyDealActivityAuthor(params: {
  id?: string | null;
  title?: string | null;
  description?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  operatorAvatar?: string | null;
  actorName?: string | null;
  actorAvatar?: string | null;
  aiPersonaName: string;
  aiPersonaAvatarUrl?: string | null;
  lookupOperatorName?: (operatorId: string) => string | null | undefined;
}): {
  authorName: string;
  authorAvatar: string | null;
  isAiAuthor: boolean;
  isRdImport: boolean;
  isRdMarketing: boolean;
} {
  // 1. Notas históricas importadas do RD Station nunca pertencem ao responsável atual do card
  if (isRdImportActivity({ id: params.id, title: params.title })) {
    return {
      authorName: RD_IMPORT_AUTHOR_LABEL,
      authorAvatar: null,
      isAiAuthor: false,
      isRdImport: true,
      isRdMarketing: false,
    };
  }

  // 2. Notas/tarefas criadas pela IA de triagem do tenant (Fagner / Valentina)
  if (
    isAiSdrActivity({
      id: params.id,
      title: params.title,
      description: params.description,
      operatorId: params.operatorId,
      operatorName: params.operatorName,
      actorName: params.actorName,
      aiPersonaName: params.aiPersonaName,
    })
  ) {
    return {
      authorName: params.aiPersonaName,
      authorAvatar: params.aiPersonaAvatarUrl || null,
      isAiAuthor: true,
      isRdImport: false,
      isRdMarketing: false,
    };
  }

  // 3. Notas/tarefas de automação RD Marketing
  if (
    isRdMarketingActivity({
      id: params.id,
      title: params.title,
      description: params.description,
      actorName: params.actorName,
    })
  ) {
    return {
      authorName: RD_MARKETING_AUTHOR_LABEL,
      authorAvatar: null,
      isAiAuthor: false,
      isRdImport: false,
      isRdMarketing: true,
    };
  }

  // 4. Operador humano real ou fallback "Sistema"
  const resolvedOperatorName =
    (params.operatorName && params.operatorName.trim()) ||
    (params.operatorId && params.lookupOperatorName
      ? params.lookupOperatorName(params.operatorId)?.trim() || null
      : null);

  const explicitActorName =
    params.actorName && params.actorName.trim() ? params.actorName.trim() : null;
  const authorName =
    (explicitActorName && !isGenericSystemActorName(explicitActorName)
      ? explicitActorName
      : null) ||
    resolvedOperatorName ||
    explicitActorName ||
    "Sistema";

  return {
    authorName,
    authorAvatar: params.actorAvatar || params.operatorAvatar || null,
    isAiAuthor: false,
    isRdImport: false,
    isRdMarketing: false,
  };
}

export function resolveDealEventAuthor(params: {
  eventType?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  operatorAvatar?: string | null;
  actorType?: string | null;
  sourceChannel?: string | null;
  storedActorName?: string | null;
  metadata?: Record<string, unknown> | null;
  dealSource?: string | null;
  aiPersonaName: string;
  aiPersonaAvatarUrl?: string | null;
  lookupOperator?: (
    operatorId: string,
  ) => { name: string; avatar?: string | null } | null | undefined;
}): {
  authorName: string;
  authorAvatar: string | null;
  isAiOrigin: boolean;
  isRdImportOrigin: boolean;
  isRdMarketingOrigin: boolean;
} {
  const meta = (
    params.metadata && typeof params.metadata === "object" ? params.metadata : {}
  ) as Record<string, unknown>;
  const originStr = String(meta.origin || "")
    .trim()
    .toLowerCase();
  const metaActorName = typeof meta.actorName === "string" ? meta.actorName.trim() : "";
  const storedActorName =
    typeof params.storedActorName === "string" ? params.storedActorName.trim() : "";
  const metaActorType =
    typeof meta.actorType === "string" ? meta.actorType.trim().toLowerCase() : "";
  const rowActorType =
    typeof params.actorType === "string" ? params.actorType.trim().toLowerCase() : "";
  const sourceChannel = String(params.sourceChannel || meta.sourceChannel || "")
    .trim()
    .toLowerCase();
  const personaLower = String(params.aiPersonaName || "")
    .trim()
    .toLowerCase();

  // 1. Origem IA (Fagner / Valentina)
  const isAiOrigin =
    params.eventType === "deal_ai_priority_calculated" ||
    originStr === "auto_sdr" ||
    originStr.startsWith("auto_sdr_") ||
    originStr === "auto_site_whatsapp_handoff" ||
    originStr === "rodizio_reassignment" ||
    metaActorType === "ai_sdr" ||
    metaActorType === "ai" ||
    rowActorType === "ai" ||
    (personaLower.length > 0 && metaActorName.toLowerCase() === personaLower) ||
    metaActorName.startsWith("IA ");

  if (isAiOrigin) {
    return {
      authorName: params.aiPersonaName,
      authorAvatar: params.aiPersonaAvatarUrl || null,
      isAiOrigin: true,
      isRdImportOrigin: false,
      isRdMarketingOrigin: false,
    };
  }

  // 2. Origem Importação RD Station
  const isRdImportOrigin =
    originStr === "import_rd" ||
    originStr === "rd_crm_migration" ||
    sourceChannel === "import" ||
    metaActorName === RD_IMPORT_AUTHOR_LABEL ||
    metaActorName === "Importação RD Station";

  if (isRdImportOrigin) {
    return {
      authorName: RD_IMPORT_AUTHOR_LABEL,
      authorAvatar: null,
      isAiOrigin: false,
      isRdImportOrigin: true,
      isRdMarketingOrigin: false,
    };
  }

  // 3. Origem RD Station Marketing (webhook / retorno / dedup)
  const isRdMarketingOrigin =
    metaActorType === "rd_marketing" ||
    originStr === "rd_webhook_dedup_sdr" ||
    originStr === "rd_returning_client" ||
    meta.source === "rd_marketing" ||
    Boolean(meta.marketingOrigin) ||
    metaActorName === "Automação RD Station Marketing" ||
    metaActorName === RD_MARKETING_AUTHOR_LABEL ||
    (params.eventType === "created" &&
      !params.operatorId &&
      Boolean(params.dealSource && params.dealSource.toLowerCase().includes("rd")));

  if (isRdMarketingOrigin) {
    return {
      authorName: RD_MARKETING_AUTHOR_LABEL,
      authorAvatar: null,
      isAiOrigin: false,
      isRdImportOrigin: false,
      isRdMarketingOrigin: true,
    };
  }

  // 4. Origem MCP (nunca creditar à vendedora de destino)
  if (sourceChannel === "mcp") {
    const mcpLabel = storedActorName || metaActorName || "MCP";
    return {
      authorName: mcpLabel,
      authorAvatar: null,
      isAiOrigin: false,
      isRdImportOrigin: false,
      isRdMarketingOrigin: false,
    };
  }

  // 5. Operador humano real — NUNCA permitir que "Sistema" em meta.actorName sobrescreva um operatorId válido
  const lookedUpOp =
    params.operatorId && params.lookupOperator ? params.lookupOperator(params.operatorId) : null;
  const realHumanName =
    (params.operatorName && !isGenericSystemActorName(params.operatorName)
      ? params.operatorName.trim()
      : null) || (lookedUpOp?.name ? lookedUpOp.name.trim() : null);
  const realHumanAvatar =
    (typeof meta.actorAvatar === "string" && meta.actorAvatar.trim()
      ? meta.actorAvatar.trim()
      : null) ||
    params.operatorAvatar ||
    lookedUpOp?.avatar ||
    null;

  const nonGenericMetaName = !isGenericSystemActorName(metaActorName) ? metaActorName : null;
  const nonGenericStoredName = !isGenericSystemActorName(storedActorName) ? storedActorName : null;

  const authorName =
    nonGenericMetaName ||
    realHumanName ||
    nonGenericStoredName ||
    metaActorName ||
    storedActorName ||
    "Sistema";

  return {
    authorName,
    authorAvatar:
      authorName === realHumanName
        ? realHumanAvatar
        : typeof meta.actorAvatar === "string"
          ? meta.actorAvatar
          : realHumanAvatar,
    isAiOrigin: false,
    isRdImportOrigin: false,
    isRdMarketingOrigin: false,
  };
}
