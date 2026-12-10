import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  EyeOff,
  History,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { getAiPersona } from "@/lib/ai-persona";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type McpAccessLevel = "read" | "read_write";

interface McpKeyLimits {
  rateLimitPerMin?: number | null;
  maxConcurrent?: number | null;
  maxHeavyConcurrent?: number | null;
}

interface McpDefaultLimits {
  rateLimitPerMin: number;
  tenantRateLimitPerMin: number;
  maxConcurrentPerKey: number;
  maxConcurrentGlobal: number;
  maxHeavyConcurrentPerKey: number;
  maxHeavyConcurrentGlobal: number;
}

interface McpNamedKey {
  id: string;
  label: string;
  token: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  usageCount: number;
  active: boolean;
  accessLevel?: McpAccessLevel;
  limits?: McpKeyLimits;
}

type McpAuditEventType = "query" | "action" | "connection" | "config_change";

interface McpAuditLogEntry {
  id: string;
  timestamp: string;
  keyId: string;
  keyLabel: string;
  toolName: string;
  toolLabel: string;
  argumentsSummary: string;
  argumentsRaw: Record<string, unknown>;
  resultSummary: string;
  status: "success" | "error";
  latencyMs: number;
  eventType?: McpAuditEventType;
  transport?: string;
  clientName?: string;
  clientIp?: string;
  responseBytes?: number;
  responsePreview?: string;
}

function resolveLogEventType(entry: McpAuditLogEntry): McpAuditEventType {
  if (
    entry.eventType === "query" ||
    entry.eventType === "action" ||
    entry.eventType === "connection" ||
    entry.eventType === "config_change"
  ) {
    return entry.eventType;
  }
  if (entry.toolName.startsWith("config_")) return "config_change";
  if (entry.toolName.startsWith("mcp_")) return "connection";
  return "query";
}

function formatByteSize(bytes?: number): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

interface McpToolItem {
  name: string;
  access?: "read" | "write";
  description: string;
}

interface McpSettingsResponse {
  ok: boolean;
  tenantId: "tecfag" | "valem";
  enabled: boolean;
  primaryToken: string;
  primaryTokenUpdatedAt: string | null;
  primaryAccessLevel?: McpAccessLevel;
  isDefaultPrimaryToken: boolean;
  namedKeys: McpNamedKey[];
  auditLogs?: McpAuditLogEntry[];
  defaultLimits?: McpDefaultLimits;
  tools: McpToolItem[];
}

const PRODUCTION_BASE_URL = "https://tecfagchat.up.railway.app";

export function McpSettingsTab() {
  const { tenant, sessionRole } = useChat();
  const activeTenant: "tecfag" | "valem" = tenant === "valem" ? "valem" : "tecfag";
  const aiPersona = getAiPersona(activeTenant);
  const companyLabel = activeTenant === "valem" ? "Valem" : "Tecfag";

  const [loading, setLoading] = useState(true);
  const [refreshingLogs, setRefreshingLogs] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [primaryToken, setPrimaryToken] = useState(
    activeTenant === "valem"
      ? "mcp_vl_3c7a1f8b4e2d0c5a3f6e7b1d9c2a4e8f"
      : "mcp_tf_8f4e2a9c1d7b6e3f5a0c2d4e8b1f7a3c",
  );
  const [primaryTokenUpdatedAt, setPrimaryTokenUpdatedAt] = useState<string | null>(null);
  const [primaryAccessLevel, setPrimaryAccessLevel] = useState<McpAccessLevel>("read");
  const [isDefaultPrimaryToken, setIsDefaultPrimaryToken] = useState(true);
  const [namedKeys, setNamedKeys] = useState<McpNamedKey[]>([]);
  const [defaultLimits, setDefaultLimits] = useState<McpDefaultLimits>({
    rateLimitPerMin: 180,
    tenantRateLimitPerMin: 300,
    maxConcurrentPerKey: 8,
    maxConcurrentGlobal: 12,
    maxHeavyConcurrentPerKey: 4,
    maxHeavyConcurrentGlobal: 6,
  });
  const [editingLimitsKeyId, setEditingLimitsKeyId] = useState<string | null>(null);
  const [limitsDraft, setLimitsDraft] = useState<{
    rateLimitPerMin: string;
    maxConcurrent: string;
    maxHeavyConcurrent: string;
  }>({ rateLimitPerMin: "", maxConcurrent: "", maxHeavyConcurrent: "" });
  const [savingKeyLimits, setSavingKeyLimits] = useState(false);
  const [auditLogs, setAuditLogs] = useState<McpAuditLogEntry[]>([]);
  const [tools, setTools] = useState<McpToolItem[]>([]);

  const [showPrimaryToken, setShowPrimaryToken] = useState(true);
  const [useProductionDomain, setUseProductionDomain] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [guideClient, setGuideClient] = useState<"claude" | "antigravity" | "codex">("claude");

  const [newKeyLabel, setNewKeyLabel] = useState("");
  const [newKeyAccessLevel, setNewKeyAccessLevel] = useState<McpAccessLevel>("read");
  const [creatingKey, setCreatingKey] = useState(false);
  const [updatingPrimaryAccess, setUpdatingPrimaryAccess] = useState(false);
  const [rotatingPrimary, setRotatingPrimary] = useState(false);
  const [togglingEnabled, setTogglingEnabled] = useState(false);

  const [selectedKeyFilter, setSelectedKeyFilter] = useState<string>("all");
  const [selectedEventType, setSelectedEventType] = useState<"all" | McpAuditEventType>("all");
  const [logSearch, setLogSearch] = useState("");
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [clearingLogs, setClearingLogs] = useState(false);
  const auditSectionRef = useRef<HTMLDivElement | null>(null);

  const [testingConnection, setTestingConnection] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs?: number;
    toolsCount?: number;
    protocolVersion?: string;
    sampleOverview?: Record<string, unknown> | null;
    error?: string;
  } | null>(null);

  const isLocalhost = useMemo(() => {
    if (typeof window === "undefined") return false;
    return (
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1"
    );
  }, []);

  const effectiveBaseUrl = useMemo(() => {
    if (typeof window === "undefined") return PRODUCTION_BASE_URL;
    if (isLocalhost && useProductionDomain) {
      return PRODUCTION_BASE_URL;
    }
    return window.location.origin;
  }, [isLocalhost, useProductionDomain]);

  const buildConnectorUrl = (token: string) =>
    `${effectiveBaseUrl}/api/mcp?token=${encodeURIComponent(token)}`;

  const primaryConnectorUrl = useMemo(
    () => buildConnectorUrl(primaryToken),
    [effectiveBaseUrl, primaryToken],
  );

  const buildWhatsappInstructions = (url: string, personLabel?: string) => {
    const header = personLabel
      ? `*Conector IA (${companyLabel} Chat & CRM) — ${personLabel}*`
      : `*Conector IA (${companyLabel} Chat & CRM — ${aiPersona.name})*`;
    return [
      header,
      "",
      "Para conectar o seu Claude diretamente ao nosso sistema (Conversas, Triagens, CRM e Métricas de Vendas):",
      "",
      "1. Abra o *Claude* (em claude.ai ou no app Claude Desktop).",
      "2. Vá em *Settings (Configurações)* -> *Integrations / Connectors* -> clique em *Add Custom Connector*.",
      `3. Em Nome, coloque: *${companyLabel} Chat & CRM*`,
      "4. Em URL do Servidor MCP, cole exatamente este link:",
      url,
      "",
      `Pronto! Depois é só perguntar em português (ex: _"Como está o faturamento fechado deste mês, o pacing da meta e o panorama da triagem do ${aiPersona.name}?"_).`,
    ].join("\n");
  };

  const antigravityJsonSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            [`${activeTenant}-chat`]: {
              serverUrl: primaryConnectorUrl,
            },
          },
        },
        null,
        2,
      ),
    [activeTenant, primaryConnectorUrl],
  );

  const codexCliSnippet = useMemo(
    () => `codex mcp add ${activeTenant}-chat --url "${primaryConnectorUrl}"`,
    [activeTenant, primaryConnectorUrl],
  );

  const loadMcpSettings = async (silent = false) => {
    if (silent) {
      setRefreshingLogs(true);
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch("/api/settings/mcp", { credentials: "include" });
      if (res.ok) {
        const data = (await res.json()) as McpSettingsResponse;
        setEnabled(data.enabled);
        setPrimaryToken(data.primaryToken);
        setPrimaryTokenUpdatedAt(data.primaryTokenUpdatedAt);
        setPrimaryAccessLevel(data.primaryAccessLevel === "read_write" ? "read_write" : "read");
        setIsDefaultPrimaryToken(data.isDefaultPrimaryToken);
        setNamedKeys(Array.isArray(data.namedKeys) ? data.namedKeys : []);
        if (data.defaultLimits) {
          setDefaultLimits(data.defaultLimits);
        }
        setAuditLogs(Array.isArray(data.auditLogs) ? data.auditLogs : []);
        setTools(Array.isArray(data.tools) ? data.tools : []);
        setLastSyncedAt(new Date().toISOString());
      }
    } catch (err) {
      console.error("Erro ao carregar configurações do MCP:", err);
    } finally {
      setLoading(false);
      setRefreshingLogs(false);
    }
  };

  useEffect(() => {
    setTestResult(null);
    setSelectedKeyFilter("all");
    setSelectedEventType("all");
    void loadMcpSettings(false);
  }, [activeTenant]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      void loadMcpSettings(true);
    }, 8000);
    return () => clearInterval(interval);
  }, [autoRefresh, activeTenant]);

  const copyToClipboard = async (text: string, id: string, successLabel: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success(successLabel);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2500);
    } catch {
      toast.error("Não foi possível copiar para a área de transferência.");
    }
  };

  const handleToggleEnabled = async () => {
    if (togglingEnabled) return;
    setTogglingEnabled(true);
    try {
      const nextState = !enabled;
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "toggle_enabled", enabled: nextState }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setEnabled(nextState);
        if (Array.isArray(data.settings?.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        toast.success(
          nextState
            ? `Conector MCP remoto ativado para ${companyLabel}.`
            : `Conector MCP remoto pausado para ${companyLabel}.`,
        );
      } else {
        toast.error(data.error || "Erro ao alterar status do conector MCP.");
      }
    } catch {
      toast.error("Erro de comunicação ao alterar status do MCP.");
    } finally {
      setTogglingEnabled(false);
    }
  };

  const handleRotatePrimaryToken = async () => {
    if (rotatingPrimary) return;
    setRotatingPrimary(true);
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "rotate_primary_token" }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setPrimaryToken(data.settings.primaryToken);
        setPrimaryTokenUpdatedAt(data.settings.primaryTokenUpdatedAt);
        setIsDefaultPrimaryToken(false);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        toast.success("Novo Link Principal gerado com sucesso!");
      } else {
        toast.error(data.error || "Não foi possível rotacionar o link principal.");
      }
    } catch {
      toast.error("Erro ao gerar novo token principal.");
    } finally {
      setRotatingPrimary(false);
    }
  };

  const handleRestoreDefaultToken = async () => {
    if (rotatingPrimary) return;
    setRotatingPrimary(true);
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "restore_default_token" }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setPrimaryToken(data.settings.primaryToken);
        setPrimaryTokenUpdatedAt(data.settings.primaryTokenUpdatedAt);
        setIsDefaultPrimaryToken(true);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        toast.success("Token padrão original restaurado com sucesso!");
      } else {
        toast.error(data.error || "Não foi possível restaurar o token padrão.");
      }
    } catch {
      toast.error("Erro ao restaurar o token padrão.");
    } finally {
      setRotatingPrimary(false);
    }
  };

  const handleCreateNamedKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanLabel = newKeyLabel.trim();
    if (!cleanLabel || creatingKey) return;
    setCreatingKey(true);
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "create_named_key",
          label: cleanLabel,
          accessLevel: newKeyAccessLevel,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setNamedKeys(data.settings.namedKeys || []);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        setNewKeyLabel("");
        setNewKeyAccessLevel("read");
        if (data.createdKey?.token) {
          const url = buildConnectorUrl(data.createdKey.token);
          await navigator.clipboard.writeText(url).catch(() => {});
          toast.success(
            `Link criado para "${cleanLabel}" (${newKeyAccessLevel === "read_write" ? "Leitura + Escrita" : "Somente Leitura"}) e já copiado!`,
          );
        } else {
          toast.success(`Link individual criado para "${cleanLabel}".`);
        }
      } else {
        toast.error(data.error || "Erro ao criar link individual.");
      }
    } catch {
      toast.error("Erro ao criar link individual.");
    } finally {
      setCreatingKey(false);
    }
  };

  const handleTogglePrimaryAccessLevel = async () => {
    if (updatingPrimaryAccess) return;
    const nextLevel: McpAccessLevel = primaryAccessLevel === "read_write" ? "read" : "read_write";
    setUpdatingPrimaryAccess(true);
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "set_primary_access_level",
          accessLevel: nextLevel,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setPrimaryAccessLevel(
          data.settings.primaryAccessLevel === "read_write" ? "read_write" : "read",
        );
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        toast.success(
          nextLevel === "read_write"
            ? "Link Principal liberado para Leitura + Escrita."
            : "Link Principal restrito para Somente Leitura.",
        );
      } else {
        toast.error(data.error || "Erro ao atualizar permissão do link principal.");
      }
    } catch {
      toast.error("Erro ao atualizar permissão do link principal.");
    } finally {
      setUpdatingPrimaryAccess(false);
    }
  };

  const handleToggleNamedKeyAccessLevel = async (
    keyId: string,
    label: string,
    currentLevel?: McpAccessLevel,
  ) => {
    const nextLevel: McpAccessLevel = currentLevel === "read_write" ? "read" : "read_write";
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "set_named_key_access_level",
          keyId,
          accessLevel: nextLevel,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setNamedKeys(data.settings.namedKeys || []);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        toast.success(
          nextLevel === "read_write"
            ? `"${label}" agora tem permissão de Leitura + Escrita.`
            : `"${label}" voltou para Somente Leitura.`,
        );
      } else {
        toast.error(data.error || "Erro ao atualizar permissão do link.");
      }
    } catch {
      toast.error("Erro ao atualizar permissão do link.");
    }
  };

  const openLimitsEditor = (item: McpNamedKey) => {
    setEditingLimitsKeyId(item.id);
    setLimitsDraft({
      rateLimitPerMin: item.limits?.rateLimitPerMin ? String(item.limits.rateLimitPerMin) : "",
      maxConcurrent: item.limits?.maxConcurrent ? String(item.limits.maxConcurrent) : "",
      maxHeavyConcurrent: item.limits?.maxHeavyConcurrent
        ? String(item.limits.maxHeavyConcurrent)
        : "",
    });
  };

  const handleSaveNamedKeyLimits = async (
    keyId: string,
    label: string,
    resetToDefault = false,
  ) => {
    if (savingKeyLimits) return;
    setSavingKeyLimits(true);
    try {
      const payloadLimits = resetToDefault
        ? null
        : {
            rateLimitPerMin: limitsDraft.rateLimitPerMin.trim()
              ? Number(limitsDraft.rateLimitPerMin)
              : null,
            maxConcurrent: limitsDraft.maxConcurrent.trim()
              ? Number(limitsDraft.maxConcurrent)
              : null,
            maxHeavyConcurrent: limitsDraft.maxHeavyConcurrent.trim()
              ? Number(limitsDraft.maxHeavyConcurrent)
              : null,
          };
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "set_named_key_limits",
          keyId,
          limits: payloadLimits,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setNamedKeys(data.settings.namedKeys || []);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        setEditingLimitsKeyId(null);
        toast.success(
          resetToDefault
            ? `Limites de "${label}" restaurados para o padrão do servidor.`
            : `Limites individuais de "${label}" atualizados com sucesso.`,
        );
      } else {
        toast.error(data.error || "Erro ao salvar limites do link.");
      }
    } catch {
      toast.error("Erro ao salvar limites do link.");
    } finally {
      setSavingKeyLimits(false);
    }
  };

  const handleToggleNamedKey = async (keyId: string, currentActive: boolean) => {
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          action: "toggle_named_key",
          keyId,
          active: !currentActive,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setNamedKeys(data.settings.namedKeys || []);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        toast.success(!currentActive ? "Link individual ativado." : "Link individual pausado.");
      }
    } catch {
      toast.error("Erro ao atualizar status do link.");
    }
  };

  const handleDeleteNamedKey = async (keyId: string, label: string) => {
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "delete_named_key", keyId }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.settings) {
        setNamedKeys(data.settings.namedKeys || []);
        if (Array.isArray(data.settings.auditLogs)) {
          setAuditLogs(data.settings.auditLogs);
        }
        if (selectedKeyFilter === keyId) {
          setSelectedKeyFilter("all");
        }
        toast.success(`Link de "${label}" revogado permanentemente.`);
      }
    } catch {
      toast.error("Erro ao revogar link.");
    }
  };

  const handleClearAuditLogs = async () => {
    if (clearingLogs) return;
    setClearingLogs(true);
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "clear_audit_logs" }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setAuditLogs(Array.isArray(data.settings?.auditLogs) ? data.settings.auditLogs : []);
        toast.success("Histórico de auditoria limpo com sucesso.");
      }
    } catch {
      toast.error("Erro ao limpar histórico de auditoria.");
    } finally {
      setClearingLogs(false);
    }
  };

  const handleTestConnection = async () => {
    if (testingConnection) return;
    setTestingConnection(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/settings/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "test_connection" }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setTestResult({
          ok: true,
          latencyMs: data.latencyMs,
          toolsCount: data.toolsCount,
          protocolVersion: data.protocolVersion,
          sampleOverview: data.sampleOverview,
        });
        if (Array.isArray(data.auditLogs)) {
          setAuditLogs(data.auditLogs);
        }
        toast.success(`Conector MCP validado em ${data.latencyMs}ms!`);
      } else {
        setTestResult({
          ok: false,
          error: data.error || "Falha ao validar conector MCP.",
        });
      }
    } catch {
      setTestResult({
        ok: false,
        error: "Erro de rede ao testar o endpoint /api/mcp.",
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const focusPersonHistory = (keyId: string) => {
    setSelectedKeyFilter(keyId);
    auditSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const eventTypeCounts = useMemo(() => {
    let queries = 0;
    let actions = 0;
    let connections = 0;
    let configs = 0;
    for (const log of auditLogs) {
      const evType = resolveLogEventType(log);
      if (evType === "query") queries += 1;
      else if (evType === "action") actions += 1;
      else if (evType === "connection") connections += 1;
      else if (evType === "config_change") configs += 1;
    }
    return {
      all: auditLogs.length,
      query: queries,
      action: actions,
      connection: connections,
      config_change: configs,
    };
  }, [auditLogs]);

  const filteredAuditLogs = useMemo(() => {
    return auditLogs.filter((entry) => {
      if (selectedKeyFilter !== "all" && entry.keyId !== selectedKeyFilter) {
        return false;
      }
      const evType = resolveLogEventType(entry);
      if (selectedEventType !== "all" && evType !== selectedEventType) {
        return false;
      }
      if (logSearch.trim()) {
        const q = logSearch.trim().toLowerCase();
        const hay = [
          entry.keyLabel,
          entry.toolName,
          entry.toolLabel,
          entry.argumentsSummary,
          entry.resultSummary,
          entry.clientName || "",
          entry.transport || "",
          entry.clientIp || "",
          entry.responsePreview || "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [auditLogs, selectedKeyFilter, selectedEventType, logSearch]);

  const filterOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string; count: number }>();
    map.set("primary", {
      id: "primary",
      label: `Link Principal (${companyLabel})`,
      count: 0,
    });
    for (const k of namedKeys) {
      map.set(k.id, { id: k.id, label: k.label, count: 0 });
    }
    for (const log of auditLogs) {
      const existing = map.get(log.keyId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(log.keyId, {
          id: log.keyId,
          label: log.keyLabel,
          count: 1,
        });
      }
    }
    return Array.from(map.values());
  }, [auditLogs, companyLabel, namedKeys]);

  const samplePrompts = [
    `Como está o faturamento fechado deste mês na ${companyLabel}, o pacing da meta e o ranking por consultor?`,
    `Me mostre o panorama da triagem do ${aiPersona.name} nos últimos 7 dias e se há algum alerta de handoff.`,
    `Busque as últimas negociações ganhas na ${companyLabel} e me traga os detalhes e valores.`,
    `Liste as pastas da Base de Conhecimento da ${companyLabel} e teste o RAG para "${activeTenant === "valem" ? "válvula spray" : "seladora"}".`,
    `Qual o status atual da escala do rodízio e quais operadores estão online agora?`,
  ];

  const maskedPrimaryUrl = useMemo(() => {
    if (showPrimaryToken) return primaryConnectorUrl;
    const prefix = primaryToken.slice(0, 11);
    const suffix = primaryToken.slice(-4);
    return `${effectiveBaseUrl}/api/mcp?token=${prefix}••••••••••••••••••••${suffix}`;
  }, [effectiveBaseUrl, primaryConnectorUrl, primaryToken, showPrimaryToken]);

  return (
    <div className="space-y-6 w-full">
      {/* 1. CABEÇALHO E STATUS DO CONECTOR MCP */}
      <div className="rounded-2xl bg-card p-6 border border-border shadow-soft space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-primary">
                Model Context Protocol (MCP) · {companyLabel}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-foreground border border-border">
                <Shield className="h-3 w-3 text-primary" />
                Permissão por Chave (Leitura / Escrita)
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-mono text-muted-foreground border border-border">
                tenant: {activeTenant}
              </span>
            </div>
            <h3 className="text-lg font-extrabold text-foreground">
              Conector Remoto Universal (Claude, Antigravity, Codex & Cursor)
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed max-w-3xl">
              Gere links exclusivos por pessoa da operação para conectarem o{" "}
              <strong className="text-foreground">Claude</strong>,{" "}
              <strong className="text-foreground">Antigravity</strong> ou{" "}
              <strong className="text-foreground">Codex</strong> diretamente às conversas, triagens
              do <strong className="text-foreground">{aiPersona.name}</strong>, Base de Conhecimento
              (RAG), CRM, Webhooks e métricas comerciais da{" "}
              <strong className="text-foreground">{companyLabel}</strong> — com auditoria completa
              de tudo que foi consultado ou alterado em cada link.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <SystemTooltip content="Executar diagnóstico real de inicialização e listagem das ferramentas MCP ativas">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testingConnection || loading}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-muted hover:bg-muted/80 text-foreground text-xs font-bold border border-border transition cursor-pointer active:scale-[0.98] disabled:opacity-60"
              >
                {testingConnection ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                ) : (
                  <Activity className="h-3.5 w-3.5 text-primary" />
                )}
                Testar Conector Agora
              </button>
            </SystemTooltip>

            <SystemTooltip
              content={
                enabled
                  ? "Conector MCP ativo para este tenant. Clique para pausar todos os acessos externos."
                  : "Conector MCP pausado. Clique para reativar os links deste tenant."
              }
            >
              <button
                type="button"
                onClick={handleToggleEnabled}
                disabled={togglingEnabled || sessionRole !== "admin"}
                className={`inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  enabled
                    ? "bg-primary/10 text-primary border-primary/25"
                    : "bg-muted text-muted-foreground border-border"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    enabled ? "bg-primary animate-pulse" : "bg-muted-foreground"
                  }`}
                />
                {enabled ? "Conector Ativo" : "Conector Pausado"}
              </button>
            </SystemTooltip>
          </div>
        </div>

        {/* Resultado do Diagnóstico ao Vivo */}
        {testResult && (
          <div
            className={`rounded-xl p-4 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              testResult.ok
                ? "bg-muted/50 border-primary/30 text-foreground"
                : "bg-red-500/10 border-red-500/20 text-red-600 dark:text-red-400"
            }`}
          >
            <div className="flex items-start sm:items-center gap-2.5">
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 text-primary shrink-0 mt-0.5 sm:mt-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 sm:mt-0" />
              )}
              <div>
                {testResult.ok ? (
                  <div className="font-bold">
                    Handshake JSON-RPC 2.0 concluído com sucesso ({testResult.latencyMs}ms) ·{" "}
                    <span className="text-primary">
                      {testResult.toolsCount} ferramentas prontas
                    </span>{" "}
                    (Protocolo {testResult.protocolVersion})
                  </div>
                ) : (
                  <div className="font-bold">{testResult.error}</div>
                )}
                {testResult.ok && testResult.sampleOverview && (
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Leitura verificada no tenant{" "}
                    <strong className="text-foreground uppercase">{activeTenant}</strong>:{" "}
                    {Number(testResult.sampleOverview.totalConversations ?? 0)} conversas
                    analisadas nos últimos 7 dias (
                    {Number(testResult.sampleOverview.inAutomationNow ?? 0)} em automação,{" "}
                    {Number(testResult.sampleOverview.transferredCount ?? 0)} transferidas).
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 2. CAIXA DO LINK ÚNICO PRINCIPAL */}
        <div className="rounded-2xl bg-muted/30 border border-border p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Link2 className="h-4 w-4 text-primary" />
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
                Link Único Principal — {companyLabel}
              </h4>
              {isDefaultPrimaryToken && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-muted text-muted-foreground border border-border">
                  Token Oficial Padrão
                </span>
              )}
              <span
                className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                  primaryAccessLevel === "read_write"
                    ? "bg-primary/10 text-primary border-primary/25"
                    : "bg-muted text-muted-foreground border-border"
                }`}
              >
                {primaryAccessLevel === "read_write" ? (
                  <>
                    <Pencil className="h-2.5 w-2.5" />
                    Leitura + Escrita
                  </>
                ) : (
                  <>
                    <Lock className="h-2.5 w-2.5" />
                    Somente Leitura
                  </>
                )}
              </span>
            </div>

            {isLocalhost && (
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="text-muted-foreground">Domínio do link:</span>
                <button
                  type="button"
                  onClick={() => setUseProductionDomain(true)}
                  className={`px-2.5 py-1 rounded-lg font-bold transition cursor-pointer ${
                    useProductionDomain
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Produção (Railway)
                </button>
                <button
                  type="button"
                  onClick={() => setUseProductionDomain(false)}
                  className={`px-2.5 py-1 rounded-lg font-bold transition cursor-pointer ${
                    !useProductionDomain
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                >
                  Localhost
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
            <div className="relative flex-1 flex items-center rounded-xl bg-card border border-border px-3.5 py-2.5">
              <input
                type="text"
                readOnly
                value={maskedPrimaryUrl}
                onClick={(e) => (e.target as HTMLInputElement).select()}
                className="w-full bg-transparent text-xs font-mono text-foreground focus:outline-none select-all pr-8"
              />
              <SystemTooltip
                content={showPrimaryToken ? "Ocultar token na tela" : "Mostrar token completo"}
              >
                <button
                  type="button"
                  onClick={() => setShowPrimaryToken((v) => !v)}
                  className="absolute right-2.5 p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
                >
                  {showPrimaryToken ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </SystemTooltip>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <SystemTooltip content="Copiar a URL completa para colar direto no Claude (Add Custom Connector)">
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      primaryConnectorUrl,
                      "primary-url",
                      `Link Único da ${companyLabel} copiado!`,
                    )
                  }
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-extrabold shadow-soft hover:opacity-90 transition cursor-pointer active:scale-[0.98]"
                >
                  {copiedId === "primary-url" ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                  {copiedId === "primary-url" ? "Link Copiado!" : "Copiar Link Único"}
                </button>
              </SystemTooltip>

              <SystemTooltip content="Copiar mensagem pronta com o link e o passo a passo para enviar no WhatsApp de quem vai testar">
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      buildWhatsappInstructions(primaryConnectorUrl),
                      "primary-wa",
                      "Instruções + Link copiados para enviar no WhatsApp!",
                    )
                  }
                  className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-card hover:bg-muted text-foreground text-xs font-bold border border-border transition cursor-pointer active:scale-[0.98]"
                >
                  {copiedId === "primary-wa" ? (
                    <Check className="h-4 w-4 text-primary" />
                  ) : (
                    <MessageSquare className="h-4 w-4 text-primary" />
                  )}
                  Copiar Passo a Passo (WhatsApp)
                </button>
              </SystemTooltip>

              <SystemTooltip content="Filtrar o histórico abaixo para ver tudo o que foi puxado usando o Link Principal">
                <button
                  type="button"
                  onClick={() => focusPersonHistory("primary")}
                  className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-card hover:bg-muted text-foreground text-xs font-semibold border border-border transition cursor-pointer"
                >
                  <History className="h-3.5 w-3.5 text-primary" />
                  Ver Histórico
                </button>
              </SystemTooltip>

              {sessionRole === "admin" && (
                <SystemTooltip
                  content={
                    primaryAccessLevel === "read_write"
                      ? "Restringir o Link Principal para Somente Leitura (bloqueia ações de escrita)"
                      : "Permitir que o Link Principal execute ações de escrita no CRM, Chat, Tarefas e Templates"
                  }
                >
                  <button
                    type="button"
                    onClick={handleTogglePrimaryAccessLevel}
                    disabled={updatingPrimaryAccess}
                    className={`inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                      primaryAccessLevel === "read_write"
                        ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/15"
                        : "bg-card hover:bg-muted text-muted-foreground hover:text-foreground border-border"
                    }`}
                  >
                    {updatingPrimaryAccess ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : primaryAccessLevel === "read_write" ? (
                      <Pencil className="h-3.5 w-3.5" />
                    ) : (
                      <Lock className="h-3.5 w-3.5" />
                    )}
                    {primaryAccessLevel === "read_write" ? "Modo: Leitura + Escrita" : "Modo: Somente Leitura"}
                  </button>
                </SystemTooltip>
              )}

              {sessionRole === "admin" && (
                <SystemTooltip content="Gerar um novo código de token principal (invalida o token anterior)">
                  <button
                    type="button"
                    onClick={handleRotatePrimaryToken}
                    disabled={rotatingPrimary}
                    className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-card hover:bg-muted text-muted-foreground hover:text-foreground text-xs font-semibold border border-border transition cursor-pointer"
                  >
                    {rotatingPrimary ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Gerar Novo
                  </button>
                </SystemTooltip>
              )}

              {sessionRole === "admin" && !isDefaultPrimaryToken && (
                <SystemTooltip content="Restaurar o token padrão original deste tenant">
                  <button
                    type="button"
                    onClick={handleRestoreDefaultToken}
                    disabled={rotatingPrimary}
                    className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-card hover:bg-muted text-muted-foreground hover:text-foreground text-xs font-semibold border border-border transition cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restaurar Padrão
                  </button>
                </SystemTooltip>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              Este link trava automaticamente todas as consultas no tenant{" "}
              <strong className="text-foreground uppercase">{activeTenant}</strong> (zero risco de
              misturar dados entre empresas).
            </span>
            {primaryTokenUpdatedAt && (
              <span>
                Última rotação:{" "}
                {new Date(primaryTokenUpdatedAt).toLocaleString("pt-BR", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 3. GERADOR DE LINKS INDIVIDUAIS POR PESSOA DA OPERAÇÃO */}
      <div className="rounded-2xl bg-card p-6 border border-border shadow-soft space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" />
              <h4 className="text-sm font-extrabold text-foreground">
                Links Individuais por Pessoa / Equipe ({companyLabel})
              </h4>
            </div>
            <p className="text-xs text-muted-foreground">
              Gere um link exclusivo com o nome de cada pessoa que vai usar. Tudo o que ela
              perguntar e puxar no Claude/IA fica registrado com o nome dela no{" "}
              <strong className="text-foreground">Histórico de Auditoria</strong> abaixo.
            </p>
          </div>
        </div>

        {/* Formulário para Gerar Novo Link Nomeado */}
        <form onSubmit={handleCreateNamedKey} className="flex flex-col lg:flex-row gap-3">
          <input
            type="text"
            placeholder="Nome da pessoa ou setor (ex: João - Comercial, Diretoria, Analista Teste)..."
            value={newKeyLabel}
            onChange={(e) => setNewKeyLabel(e.target.value)}
            className="flex-1 h-10 rounded-xl bg-muted/40 border border-border px-4 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
          />
          <div className="inline-flex h-10 rounded-xl bg-muted/40 border border-border p-1 shrink-0">
            <SystemTooltip content="Permite apenas consultas e relatórios; bloqueia ações de edição">
              <button
                type="button"
                onClick={() => setNewKeyAccessLevel("read")}
                className={`inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-bold transition cursor-pointer ${
                  newKeyAccessLevel === "read"
                    ? "bg-card text-foreground shadow-soft border border-border"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Lock className="h-3 w-3" />
                Somente Leitura
              </button>
            </SystemTooltip>
            <SystemTooltip content="Permite consultas e ações reais (CRM, Chat, Tarefas, Templates e Setores)">
              <button
                type="button"
                onClick={() => setNewKeyAccessLevel("read_write")}
                className={`inline-flex items-center gap-1.5 px-3 rounded-lg text-xs font-bold transition cursor-pointer ${
                  newKeyAccessLevel === "read_write"
                    ? "bg-primary text-primary-foreground shadow-soft"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Pencil className="h-3 w-3" />
                Leitura + Escrita
              </button>
            </SystemTooltip>
          </div>
          <button
            type="submit"
            disabled={!newKeyLabel.trim() || creatingKey || sessionRole !== "admin"}
            className="inline-flex h-10 items-center justify-center gap-2 px-5 rounded-xl bg-primary text-primary-foreground text-xs font-extrabold shadow-soft hover:opacity-90 transition cursor-pointer active:scale-[0.98] disabled:opacity-50 shrink-0"
          >
            {creatingKey ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            Gerar Link Individual
          </button>
        </form>

        {/* Lista de Links Individuais Criados */}
        {namedKeys.length === 0 ? (
          <div className="rounded-xl bg-muted/20 border border-dashed border-border p-6 text-center space-y-1">
            <p className="text-xs font-bold text-foreground">
              Nenhum link individual separado foi criado ainda
            </p>
            <p className="text-[11px] text-muted-foreground">
              Digite o nome de uma pessoa no campo acima e clique em{" "}
              <strong>Gerar Link Individual</strong> para rastrear separadamente tudo o que ela
              consultar.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {namedKeys.map((item) => {
              const itemUrl = buildConnectorUrl(item.token);
              return (
                <div
                  key={item.id}
                  className={`rounded-xl border p-4 transition-all ${
                    item.active
                      ? "bg-muted/20 border-border"
                      : "bg-muted/10 border-border/50 opacity-65"
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-extrabold text-foreground">
                          {item.label}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                            item.active
                              ? "bg-primary/10 text-primary border-primary/25"
                              : "bg-muted text-muted-foreground border-border"
                          }`}
                        >
                          {item.active ? "Ativo" : "Pausado"}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                            item.accessLevel === "read_write"
                              ? "bg-primary/10 text-primary border-primary/25"
                              : "bg-muted text-muted-foreground border-border"
                          }`}
                        >
                          {item.accessLevel === "read_write" ? (
                            <>
                              <Pencil className="h-2.5 w-2.5" />
                              Leitura + Escrita
                            </>
                          ) : (
                            <>
                              <Lock className="h-2.5 w-2.5" />
                              Somente Leitura
                            </>
                          )}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          Criado por {item.createdBy} em{" "}
                          {new Date(item.createdAt).toLocaleDateString("pt-BR")}
                        </span>
                        <span className="text-[11px] font-mono text-muted-foreground bg-muted px-2 py-0.5 rounded-md">
                          {item.usageCount || 0} consultas
                          {item.lastUsedAt
                            ? ` · última em ${new Date(item.lastUsedAt).toLocaleString("pt-BR", {
                                dateStyle: "short",
                                timeStyle: "short",
                              })}`
                            : " · ainda não utilizado"}
                        </span>
                        {item.limits &&
                          (item.limits.rateLimitPerMin ||
                            item.limits.maxConcurrent ||
                            item.limits.maxHeavyConcurrent) && (
                            <SystemTooltip content="Limites customizados ativos para esta chave (sempre respeitando o teto global do banco)">
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25">
                                <SlidersHorizontal className="h-2.5 w-2.5" />
                                {[
                                  item.limits.rateLimitPerMin
                                    ? `${item.limits.rateLimitPerMin}/min`
                                    : null,
                                  item.limits.maxConcurrent
                                    ? `${item.limits.maxConcurrent} sim`
                                    : null,
                                  item.limits.maxHeavyConcurrent
                                    ? `${item.limits.maxHeavyConcurrent} pesadas`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </SystemTooltip>
                          )}
                      </div>

                      <div className="text-[11px] font-mono text-muted-foreground truncate">
                        {itemUrl}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            itemUrl,
                            `key-url-${item.id}`,
                            `Link de "${item.label}" copiado!`,
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition cursor-pointer"
                      >
                        {copiedId === `key-url-${item.id}` ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        Copiar Link
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            buildWhatsappInstructions(itemUrl, item.label),
                            `key-wa-${item.id}`,
                            `Convite de WhatsApp para "${item.label}" copiado!`,
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-card hover:bg-muted text-foreground text-xs font-semibold border border-border transition cursor-pointer"
                      >
                        {copiedId === `key-wa-${item.id}` ? (
                          <Check className="h-3.5 w-3.5 text-primary" />
                        ) : (
                          <MessageSquare className="h-3.5 w-3.5 text-primary" />
                        )}
                        WhatsApp
                      </button>

                      <SystemTooltip content={`Filtrar o histórico abaixo apenas pelas consultas de ${item.label}`}>
                        <button
                          type="button"
                          onClick={() => focusPersonHistory(item.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-card hover:bg-muted text-foreground text-xs font-semibold border border-border transition cursor-pointer"
                        >
                          <History className="h-3.5 w-3.5 text-primary" />
                          Histórico
                        </button>
                      </SystemTooltip>

                      {sessionRole === "admin" && (
                        <>
                          <SystemTooltip
                            content={
                              item.accessLevel === "read_write"
                                ? "Rebaixar para Somente Leitura (revoga sessões ativas desta chave)"
                                : "Liberar ações de escrita (CRM, Chat, Tarefas, Templates e Setores) para esta chave"
                            }
                          >
                            <button
                              type="button"
                              onClick={() =>
                                handleToggleNamedKeyAccessLevel(
                                  item.id,
                                  item.label,
                                  item.accessLevel,
                                )
                              }
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                                item.accessLevel === "read_write"
                                  ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/15"
                                  : "bg-card hover:bg-muted text-muted-foreground hover:text-foreground border-border"
                              }`}
                            >
                              {item.accessLevel === "read_write" ? (
                                <>
                                  <Pencil className="h-3 w-3" />
                                  Editável
                                </>
                              ) : (
                                <>
                                  <Lock className="h-3 w-3" />
                                  Leitura
                                </>
                              )}
                            </button>
                          </SystemTooltip>

                          <Popover
                            open={editingLimitsKeyId === item.id}
                            onOpenChange={(open) => {
                              if (open) openLimitsEditor(item);
                              else if (editingLimitsKeyId === item.id) setEditingLimitsKeyId(null);
                            }}
                          >
                            <SystemTooltip content="Definir limites individuais de taxa (req/min) e concorrência para esta chave">
                              <PopoverTrigger asChild>
                                <button
                                  type="button"
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                                    item.limits &&
                                    (item.limits.rateLimitPerMin ||
                                      item.limits.maxConcurrent ||
                                      item.limits.maxHeavyConcurrent)
                                      ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/15"
                                      : "bg-card hover:bg-muted text-muted-foreground hover:text-foreground border-border"
                                  }`}
                                >
                                  <SlidersHorizontal className="h-3 w-3" />
                                  Limites
                                </button>
                              </PopoverTrigger>
                            </SystemTooltip>
                            <PopoverContent align="end" className="w-80 p-4 space-y-3">
                              <div className="space-y-0.5">
                                <p className="text-xs font-extrabold text-foreground">
                                  Limites da chave: {item.label}
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  Deixe em branco para herdar o padrão do servidor. O teto global (
                                  {defaultLimits.maxConcurrentGlobal} sim /{" "}
                                  {defaultLimits.maxHeavyConcurrentGlobal} pesadas) sempre protege o
                                  banco.
                                </p>
                              </div>

                              <div className="space-y-2.5">
                                <div className="space-y-1">
                                  <label className="block text-[11px] font-bold text-foreground">
                                    Requisições por minuto (padrão: {defaultLimits.rateLimitPerMin})
                                  </label>
                                  <input
                                    type="number"
                                    min={1}
                                    max={5000}
                                    placeholder={String(defaultLimits.rateLimitPerMin)}
                                    value={limitsDraft.rateLimitPerMin}
                                    onChange={(e) =>
                                      setLimitsDraft((prev) => ({
                                        ...prev,
                                        rateLimitPerMin: e.target.value,
                                      }))
                                    }
                                    className="w-full h-8 rounded-lg bg-muted/40 border border-border px-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                                  />
                                </div>

                                <div className="grid grid-cols-2 gap-2">
                                  <div className="space-y-1">
                                    <label className="block text-[11px] font-bold text-foreground">
                                      Simultâneas (padrão: {defaultLimits.maxConcurrentPerKey})
                                    </label>
                                    <input
                                      type="number"
                                      min={1}
                                      max={defaultLimits.maxConcurrentGlobal}
                                      placeholder={String(defaultLimits.maxConcurrentPerKey)}
                                      value={limitsDraft.maxConcurrent}
                                      onChange={(e) =>
                                        setLimitsDraft((prev) => ({
                                          ...prev,
                                          maxConcurrent: e.target.value,
                                        }))
                                      }
                                      className="w-full h-8 rounded-lg bg-muted/40 border border-border px-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="block text-[11px] font-bold text-foreground">
                                      Pesadas (padrão: {defaultLimits.maxHeavyConcurrentPerKey})
                                    </label>
                                    <input
                                      type="number"
                                      min={1}
                                      max={defaultLimits.maxHeavyConcurrentGlobal}
                                      placeholder={String(defaultLimits.maxHeavyConcurrentPerKey)}
                                      value={limitsDraft.maxHeavyConcurrent}
                                      onChange={(e) =>
                                        setLimitsDraft((prev) => ({
                                          ...prev,
                                          maxHeavyConcurrent: e.target.value,
                                        }))
                                      }
                                      className="w-full h-8 rounded-lg bg-muted/40 border border-border px-2.5 text-xs text-foreground focus:outline-none focus:border-primary"
                                    />
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={savingKeyLimits}
                                  onClick={() =>
                                    handleSaveNamedKeyLimits(item.id, item.label, true)
                                  }
                                  className="px-2.5 py-1.5 rounded-lg bg-muted hover:bg-muted/80 text-[11px] font-bold text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
                                >
                                  Usar Padrão
                                </button>
                                <button
                                  type="button"
                                  disabled={savingKeyLimits}
                                  onClick={() =>
                                    handleSaveNamedKeyLimits(item.id, item.label, false)
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-[11px] font-bold hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                                >
                                  {savingKeyLimits && (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  )}
                                  Salvar Limites
                                </button>
                              </div>
                            </PopoverContent>
                          </Popover>

                          <button
                            type="button"
                            onClick={() => handleToggleNamedKey(item.id, item.active)}
                            className="px-2.5 py-1.5 rounded-lg bg-card hover:bg-muted text-xs font-semibold text-muted-foreground hover:text-foreground border border-border transition cursor-pointer"
                          >
                            {item.active ? "Pausar" : "Ativar"}
                          </button>

                          <SystemTooltip content="Revogar e excluir este link permanentemente">
                            <button
                              type="button"
                              onClick={() => handleDeleteNamedKey(item.id, item.label)}
                              className="p-1.5 rounded-lg bg-card hover:bg-red-500/10 text-muted-foreground hover:text-red-500 border border-border transition cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </SystemTooltip>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. HISTÓRICO DE CONSULTAS & AUDITORIA POR LINK / PESSOA */}
      <div
        ref={auditSectionRef}
        className="rounded-2xl bg-card p-6 border border-border shadow-soft space-y-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-border pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              <h4 className="text-sm font-extrabold text-foreground">
                Histórico de Consultas & Auditoria por Link / Pessoa
              </h4>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-muted text-muted-foreground border border-border">
                {filteredAuditLogs.length} registro(s)
              </span>
              {lastSyncedAt && (
                <span className="text-[10px] font-mono text-muted-foreground">
                  · Sincronizado às{" "}
                  {new Date(lastSyncedAt).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                  })}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Rastreamento completo de <strong className="text-foreground">conexões</strong>,{" "}
              <strong className="text-foreground">consultas e envio de informações</strong> e{" "}
              <strong className="text-foreground">alterações de segurança/chaves</strong> no Link
              Único e links individuais.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Buscar pessoa, ferramenta, IP ou dado..."
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                className="h-9 w-60 rounded-xl bg-muted/40 border border-border pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary"
              />
            </div>

            <SystemTooltip content="Atualização automática a cada 8 segundos enquanto esta aba estiver aberta">
              <button
                type="button"
                onClick={() => setAutoRefresh((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  autoRefresh
                    ? "bg-primary/10 text-primary border-primary/30"
                    : "bg-muted/40 text-muted-foreground border-border hover:text-foreground"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    autoRefresh ? "bg-primary animate-pulse" : "bg-muted-foreground/50"
                  }`}
                />
                {autoRefresh ? "Ao vivo (8s)" : "Auto-sync off"}
              </button>
            </SystemTooltip>

            <button
              type="button"
              onClick={() => loadMcpSettings(true)}
              disabled={refreshingLogs}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-muted hover:bg-muted/80 text-foreground text-xs font-bold border border-border transition cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingLogs ? "animate-spin" : ""}`} />
              Atualizar
            </button>

            {sessionRole === "admin" && auditLogs.length > 0 && (
              <SystemTooltip content="Limpar registros antigos de auditoria deste tenant">
                <button
                  type="button"
                  onClick={handleClearAuditLogs}
                  disabled={clearingLogs}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-card hover:bg-red-500/10 text-muted-foreground hover:text-red-500 text-xs font-semibold border border-border transition cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Limpar
                </button>
              </SystemTooltip>
            )}
          </div>
        </div>

        {/* Filtros por Tipo de Evento + Pessoa / Link */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
            <button
              type="button"
              onClick={() => setSelectedEventType("all")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                selectedEventType === "all"
                  ? "bg-foreground text-background border-foreground"
                  : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
              }`}
            >
              Todos os Eventos ({eventTypeCounts.all})
            </button>
            <button
              type="button"
              onClick={() => setSelectedEventType("query")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                selectedEventType === "query"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
              }`}
            >
              Consultas ({eventTypeCounts.query})
            </button>
            <button
              type="button"
              onClick={() => setSelectedEventType("action")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                selectedEventType === "action"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
              }`}
            >
              Ações / Escrita ({eventTypeCounts.action})
            </button>
            <button
              type="button"
              onClick={() => setSelectedEventType("connection")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                selectedEventType === "connection"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
              }`}
            >
              Conexões & Handshakes ({eventTypeCounts.connection})
            </button>
            <button
              type="button"
              onClick={() => setSelectedEventType("config_change")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                selectedEventType === "config_change"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
              }`}
            >
              Alterações de Configuração ({eventTypeCounts.config_change})
            </button>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
            <button
              type="button"
              onClick={() => setSelectedKeyFilter("all")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                selectedKeyFilter === "all"
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
              }`}
            >
              Todos os Links ({auditLogs.length})
            </button>
            {filterOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSelectedKeyFilter(opt.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap border ${
                  selectedKeyFilter === opt.id
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-muted/40 text-muted-foreground hover:text-foreground border-border"
                }`}
              >
                {opt.label} ({opt.count})
              </button>
            ))}
          </div>
        </div>

        {/* Tabela / Lista de Consultas Auditadas */}
        {filteredAuditLogs.length === 0 ? (
          <div className="rounded-xl bg-muted/20 border border-dashed border-border p-8 text-center space-y-1.5">
            <Clock className="h-5 w-5 text-muted-foreground mx-auto" />
            <p className="text-xs font-bold text-foreground">
              Nenhum evento registrado para o filtro selecionado
            </p>
            <p className="text-[11px] text-muted-foreground max-w-md mx-auto">
              Assim que alguém se conectar pelo Link Único, fizer uma consulta no
              Claude/Antigravity/Codex ou alterar configurações, o registro completo aparecerá aqui
              automaticamente.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
            {filteredAuditLogs.map((log) => {
              const isExpanded = expandedLogId === log.id;
              const evType = resolveLogEventType(log);
              const formattedBytes = formatByteSize(log.responseBytes);
              const eventTypeBadge =
                evType === "config_change"
                  ? {
                      label: "Alteração Config",
                      cls: "bg-amber-500/10 text-amber-500 border-amber-500/25",
                    }
                  : evType === "action"
                    ? {
                        label: "Ação / Escrita",
                        cls: "bg-primary/10 text-primary border-primary/25",
                      }
                    : evType === "connection"
                      ? {
                          label: "Conexão / Acesso",
                          cls: "bg-sky-500/10 text-sky-500 border-sky-500/25",
                        }
                      : {
                          label: "Consulta / Leitura",
                          cls: "bg-emerald-500/10 text-emerald-500 border-emerald-500/25",
                        };

              return (
                <div
                  key={log.id}
                  className="rounded-xl bg-muted/20 hover:bg-muted/35 border border-border p-3.5 transition space-y-2.5"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span
                        className={`text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-md border ${eventTypeBadge.cls}`}
                      >
                        {eventTypeBadge.label}
                      </span>

                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-primary/10 text-primary border border-primary/25 text-xs font-extrabold">
                        <Users className="h-3 w-3" />
                        {log.keyLabel}
                      </span>

                      <span className="text-xs font-extrabold text-foreground">
                        {log.toolLabel}
                      </span>

                      <code className="text-[11px] font-mono text-muted-foreground bg-muted px-2 py-0.5 rounded">
                        {log.toolName}
                      </code>

                      {log.clientName && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-card text-muted-foreground border border-border">
                          {log.clientName}
                        </span>
                      )}

                      {log.transport && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-card text-muted-foreground border border-border">
                          {log.transport}
                        </span>
                      )}

                      {log.clientIp && log.clientIp !== "direto" && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-card text-muted-foreground border border-border">
                          IP: {log.clientIp}
                        </span>
                      )}

                      {formattedBytes && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-muted text-foreground border border-border">
                          {formattedBytes} enviados
                        </span>
                      )}

                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                          log.status === "success"
                            ? "bg-muted text-foreground border-border"
                            : "bg-red-500/10 text-red-500 border-red-500/20"
                        }`}
                      >
                        {log.status === "success" ? "OK" : "Erro"} · {log.latencyMs}ms
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] font-mono text-muted-foreground">
                        {new Date(log.timestamp).toLocaleString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>

                      <button
                        type="button"
                        onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                        className="px-2.5 py-1 rounded-lg bg-card hover:bg-muted text-[11px] font-semibold text-muted-foreground hover:text-foreground border border-border transition cursor-pointer"
                      >
                        {isExpanded ? "Ocultar detalhes" : "Ver detalhes & dados"}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg bg-card/70 border border-border/70 px-3 py-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                        O que foi solicitado / Filtros recebidos:
                      </span>
                      <span className="font-mono text-[11px] text-foreground">
                        {log.argumentsSummary}
                      </span>
                    </div>

                    <div className="rounded-lg bg-card/70 border border-border/70 px-3 py-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                        Resumo da resposta / Dados enviados:
                      </span>
                      <span className="font-semibold text-[11px] text-foreground">
                        {log.resultSummary}
                      </span>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5 pt-1 ui-collapse-enter">
                      <div className="rounded-lg bg-card border border-border p-3 space-y-1.5">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground block">
                          Parâmetros / Filtros Brutos Recebidos:
                        </span>
                        <pre className="text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-60">
                          {JSON.stringify(log.argumentsRaw || {}, null, 2)}
                        </pre>
                      </div>

                      <div className="rounded-lg bg-card border border-border p-3 space-y-1.5">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground block">
                          Preview dos Dados Enviados / Resposta:
                        </span>
                        <pre className="text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-60 whitespace-pre-wrap">
                          {log.responsePreview || log.resultSummary || "Sem preview adicional."}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. COMO CONECTAR (CLAUDE / ANTIGRAVITY / CODEX) + CATÁLOGO DAS 10 FERRAMENTAS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Guia Universal de Conexão */}
        <div className="rounded-2xl bg-card p-6 border border-border shadow-soft space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <h4 className="text-sm font-extrabold text-foreground">
                Como Conectar em Qualquer IA (Mesmo Link)
              </h4>
            </div>

            <div className="flex items-center gap-1 bg-muted/50 p-1 rounded-xl border border-border">
              <button
                type="button"
                onClick={() => setGuideClient("claude")}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  guideClient === "claude"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Claude
              </button>
              <button
                type="button"
                onClick={() => setGuideClient("antigravity")}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  guideClient === "antigravity"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Antigravity / Cursor
              </button>
              <button
                type="button"
                onClick={() => setGuideClient("codex")}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  guideClient === "codex"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Codex
              </button>
            </div>
          </div>

          {guideClient === "claude" && (
            <ol className="space-y-3 text-xs text-muted-foreground">
              <li className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-primary/15 text-primary font-extrabold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <div>
                  Abra o <strong className="text-foreground">Claude</strong> no navegador (
                  <code className="text-foreground font-mono">claude.ai</code>) ou no aplicativo{" "}
                  <strong className="text-foreground">Claude Desktop</strong>.
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-primary/15 text-primary font-extrabold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <div>
                  Acesse <strong className="text-foreground">Settings (Configurações)</strong>{" "}
                  $\rightarrow${" "}
                  <strong className="text-foreground">Integrations / Connectors</strong> e clique
                  no botão <strong className="text-foreground">Add Custom Connector</strong>.
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-primary/15 text-primary font-extrabold text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <div>
                  Informe o nome{" "}
                  <strong className="text-foreground">{companyLabel} Chat & CRM</strong> e cole o{" "}
                  <strong className="text-foreground">Link Único</strong> (principal ou individual
                  da pessoa).
                </div>
              </li>
            </ol>
          )}

          {guideClient === "antigravity" && (
            <div className="space-y-3 text-xs text-muted-foreground">
              <p>
                No <strong className="text-foreground">Antigravity</strong>,{" "}
                <strong className="text-foreground">Cursor</strong> ou{" "}
                <strong className="text-foreground">Windsurf</strong>, basta colar este bloco no{" "}
                <code className="text-foreground font-mono">mcp_config.json</code> apontando para o
                mesmo Link Único:
              </p>
              <div className="relative">
                <pre className="rounded-xl bg-muted/40 border border-border p-3.5 text-[11px] font-mono text-foreground overflow-x-auto">
                  {antigravityJsonSnippet}
                </pre>
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      antigravityJsonSnippet,
                      "copy-ag-json",
                      "JSON para Antigravity/Cursor copiado!",
                    )
                  }
                  className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold cursor-pointer"
                >
                  {copiedId === "copy-ag-json" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copiar JSON (Antigravity / Cursor)
                </button>
              </div>
            </div>
          )}

          {guideClient === "codex" && (
            <div className="space-y-3 text-xs text-muted-foreground">
              <p>
                No <strong className="text-foreground">OpenAI Codex</strong>, execute o comando
                abaixo no terminal (usando o mesmo Link Único):
              </p>
              <div className="space-y-2">
                <pre className="rounded-xl bg-muted/40 border border-border p-3.5 text-[11px] font-mono text-foreground overflow-x-auto">
                  {codexCliSnippet}
                </pre>
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(codexCliSnippet, "copy-codex-cmd", "Comando do Codex copiado!")
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold cursor-pointer"
                >
                  {copiedId === "copy-codex-cmd" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Terminal className="h-3.5 w-3.5" />
                  )}
                  Copiar Comando Codex
                </button>
              </div>
            </div>
          )}

          <div className="pt-2 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Exemplos prontos para testar na IA (clique para copiar):
            </div>
            <div className="space-y-1.5">
              {samplePrompts.map((prompt, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() =>
                    copyToClipboard(prompt, `prompt-${idx}`, "Pergunta de exemplo copiada!")
                  }
                  className="w-full text-left p-2.5 rounded-xl bg-muted/30 hover:bg-muted/60 border border-border text-xs text-foreground flex items-center justify-between gap-2 transition cursor-pointer group"
                >
                  <span className="truncate">&ldquo;{prompt}&rdquo;</span>
                  {copiedId === `prompt-${idx}` ? (
                    <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-muted-foreground group-hover:text-foreground shrink-0" />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Catálogo Dinâmico das Ferramentas Habilitadas */}
        <div className="rounded-2xl bg-card p-6 border border-border shadow-soft space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" />
              <h4 className="text-sm font-extrabold text-foreground">
                {tools.length > 0
                  ? `${tools.length} Ferramentas Habilitadas no Conector`
                  : "Ferramentas Habilitadas no Conector"}
              </h4>
            </div>
            <span className="text-[11px] font-mono text-muted-foreground">
              {tools.length > 0
                ? `${tools.filter((t) => t.access !== "write").length} Leitura · ${tools.filter((t) => t.access === "write").length} Escrita`
                : "Leitura & Escrita por chave"}
            </span>
          </div>

          <div className="space-y-2 max-h-[310px] overflow-y-auto pr-1">
            {(tools.length > 0
              ? tools
              : [
                  {
                    name: "search_conversations",
                    access: "read" as const,
                    description:
                      "Busca e filtra conversas de atendimento por nome, telefone, CNPJ, fila ou vendedor.",
                  },
                  {
                    name: "get_conversation_messages",
                    access: "read" as const,
                    description:
                      "Lê o histórico cronológico completo de mensagens e notas de uma conversa.",
                  },
                  {
                    name: "get_fagner_triage_overview",
                    access: "read" as const,
                    description: `Panorama em tempo real da triagem automática do ${aiPersona.name} e diagnósticos de handoff.`,
                  },
                  {
                    name: "get_fagner_triage_history",
                    access: "read" as const,
                    description:
                      "Histórico de ciclos de triagem, briefing consolidado e notas progressivas.",
                  },
                  {
                    name: "search_crm_deals",
                    access: "read" as const,
                    description:
                      "Pesquisa negociações do CRM por cliente, funil, etapa, consultor ou status.",
                  },
                  {
                    name: "get_crm_deal_details",
                    access: "read" as const,
                    description:
                      "Ficha 360º da negociação com empresa, Receita Federal, produtos, propostas e atividades.",
                  },
                  {
                    name: "search_crm_accounts",
                    access: "read" as const,
                    description:
                      "Busca empresas (crm_accounts) com dados completos da Receita Federal, QSA e CNAE.",
                  },
                  {
                    name: "search_contacts",
                    access: "read" as const,
                    description: "Busca contatos individuais e carteira de clientes.",
                  },
                  {
                    name: "get_sales_and_commercial_metrics",
                    access: "read" as const,
                    description:
                      "Métricas de vendas fechadas no mês, meta, pacing de dias úteis, ranking e motivos de perda.",
                  },
                  {
                    name: "get_rodizio_and_operators_status",
                    access: "read" as const,
                    description: "Status dos operadores, setores e escala local da aba Fluxos.",
                  },
                ]
            ).map((tool) => (
              <div
                key={tool.name}
                className="rounded-xl bg-muted/25 border border-border p-3 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs font-mono font-bold text-primary">
                    {tool.name}
                  </code>
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                      tool.access === "write"
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {tool.access === "write" ? "Escrita" : "Leitura"}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  {tool.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
