import { useEffect, useState, useMemo, useRef } from "react";
import {
  Copy,
  Check,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Info,
  Sparkles,
  ChevronDown,
  ChevronUp,
  ArrowRight,
  ArrowRightLeft,
  Target,
  GitBranch,
  User,
  Users,
  UserCheck,
  Layers,
  Megaphone,
  Play,
  CheckCircle2,
  AlertCircle,
  Calendar,
  Clock,
  ExternalLink,
  ShieldCheck,
  Sliders,
  CheckCircle,
  AlertTriangle,
  XCircle,
  Search,
  X,
  Bookmark,
  PauseCircle,
  FileText,
  Send,
  Wrench,
  Timer,
  Ban,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  availablePaths,
  attributionForLead,
  conversionForLead,
  DEFAULT_RD_TEMPLATE_DELAY_MINUTES,
  defaultMappings,
  extractLeads,
  MAX_RD_TEMPLATE_DELAY_MINUTES,
  MIN_RD_TEMPLATE_DELAY_MINUTES,
  mappingSourceAlternatives,
  standardTargets,
  type FlowSettings,
  type Mapping,
} from "@/lib/rd-marketing/mapping";
import { getAiPersona } from "@/lib/ai-persona";
import { rememberRdMarketingFlow, restoreRdMarketingFlow } from "@/lib/rd-marketing/selection";
import { RdMarketingDiagnostics } from "./RdMarketingDiagnostics";
import { RdMarketingConnection } from "./RdMarketingConnection";
import { RdMarketingSyncSettings } from "./RdMarketingSyncSettings";
import { ComprehensiveTemplateCreator } from "./ComprehensiveTemplateCreator";
import { MetaTemplateManagerModal } from "./MetaTemplateManagerModal";

type Field = {
  id: string;
  name: string;
  fieldType: string;
  options: { id: string; label: string }[];
};

type Options = {
  pipelines: { id: string; name: string }[];
  stages: { id: string; name: string; pipelineId: string }[];
  owners: { id: string; name: string }[];
  fields: Record<"contact" | "company" | "deal", Field[]>;
};

type Flow = { id: string; settings: FlowSettings; webhookUrl?: string | null };

type Log = {
  id: string;
  flowId: string;
  status: string;
  dealId?: string;
  message: string;
  createdAt: string;
};

type PreviewResult = Record<"contact" | "company" | "deal", Record<string, unknown>>;
type InboxEvent = {
  id: string;
  flowId: string;
  status: string;
  errorMessage?: string;
  attempts: number;
  outcomes: { index: number; status: string; error?: string }[];
};

type StaleFlowTemplate = {
  flowId: string;
  flowName: string;
  enabled: boolean;
  configuredTemplateId: string;
  staleTemplateName: string | null;
  staleTemplateStatus: string | null;
  suggestedTemplate: {
    metaTemplateId: string;
    name: string;
    language: string;
  } | null;
};

type PendingTemplateDispatch = {
  dealId: string;
  dealTitle: string;
  flowId: string;
  flowName: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  stageName: string;
  createdAt: string;
  warningMessage: string;
  flowTemplateStatus: "approved" | "auto_healable" | "missing";
  resolvedTemplateId: string | null;
  resolvedTemplateName: string | null;
};

type ScheduledTemplateDispatch = {
  id: string;
  flowId: string;
  flowName: string;
  dealId: string;
  dealTitle: string | null;
  contactId: string;
  contactName: string;
  contactPhone: string | null;
  whatsappTemplateId: string;
  templateName: string | null;
  delayMinutes: number;
  status: string;
  scheduledFor: string;
  triggeredAt: string;
};

interface CustomSelectOption {
  value: string;
  label: string;
  description?: string;
  tooltip?: string;
  icon?: React.ComponentType<{ className?: string }>;
  badge?: React.ReactNode;
  group?: string;
  onDelete?: (e: React.MouseEvent) => void;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  placeholder?: string;
  tooltip?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  icon?: React.ComponentType<{ className?: string }>;
  className?: string;
  triggerClassName?: string;
  disabled?: boolean;
}

// Componente de Menu Suspenso 100% Estilizado com Suporte a Tooltip em cada Opção
function CustomSelect({
  value,
  onChange,
  options,
  placeholder = "Selecione uma opção...",
  tooltip,
  searchable = false,
  searchPlaceholder = "Buscar opção...",
  icon: TriggerIcon,
  className = "",
  triggerClassName = "",
  disabled = false,
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  const selectedOption = options.find((opt) => opt.value === value);

  const filteredOptions = useMemo(() => {
    if (!search.trim()) return options;
    const lower = search.toLowerCase();
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(lower) ||
        (opt.description && opt.description.toLowerCase().includes(lower)) ||
        (opt.group && opt.group.toLowerCase().includes(lower)),
    );
  }, [options, search]);

  const grouped = useMemo(() => {
    const map = new Map<string, CustomSelectOption[]>();
    for (const opt of filteredOptions) {
      const g = opt.group || "";
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(opt);
    }
    return map;
  }, [filteredOptions]);

  const triggerButton = (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setOpen((prev) => !prev)}
      className={cn(
        "flex h-10 w-full items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground shadow-xs transition-all hover:border-primary/50 focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer",
        triggerClassName,
        className,
      )}
    >
      <div className="flex items-center gap-2 truncate">
        {selectedOption?.icon ? (
          <selectedOption.icon className="h-4 w-4 shrink-0 text-primary" />
        ) : TriggerIcon ? (
          <TriggerIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : null}
        <span className={cn("truncate", !selectedOption && "text-muted-foreground")}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        {selectedOption?.badge && <span className="shrink-0">{selectedOption.badge}</span>}
      </div>
      <ChevronDown
        className={cn(
          "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
          open && "rotate-180",
        )}
      />
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SystemTooltip content={tooltip}>
        <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      </SystemTooltip>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-[min(260px,calc(100vw-2rem))] max-w-[min(460px,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-1.5 shadow-card z-[9999]"
      >
        {searchable && (
          <div className="p-1 border-b border-border mb-1">
            <div className="relative flex items-center">
              <Search className="absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full h-8 pl-8 pr-7 rounded-lg bg-muted/40 border border-border text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                autoFocus
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2 text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="max-h-60 overflow-y-auto space-y-1 p-0.5 scrollbar-thin">
          {filteredOptions.length === 0 ? (
            <div className="p-3 text-center text-xs text-muted-foreground">
              Nenhuma opção encontrada
            </div>
          ) : (
            Array.from(grouped.entries()).map(([groupName, groupOptions]) => (
              <div key={groupName} className="space-y-0.5">
                {groupName && (
                  <div className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground bg-muted/30 rounded-lg">
                    {groupName}
                  </div>
                )}
                {groupOptions.map((opt) => {
                  const isSelected = opt.value === value;
                  const itemNode = (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                        setSearch("");
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-left transition-colors cursor-pointer",
                        isSelected
                          ? "bg-primary/10 text-primary font-bold"
                          : "text-foreground hover:bg-muted/70 hover:text-foreground",
                      )}
                    >
                      <div className="flex items-center gap-2 truncate">
                        {opt.icon && (
                          <opt.icon
                            className={cn(
                              "h-4 w-4 shrink-0",
                              isSelected ? "text-primary" : "text-muted-foreground",
                            )}
                          />
                        )}
                        <span className="truncate">{opt.label}</span>
                        {opt.badge && <span className="shrink-0">{opt.badge}</span>}
                      </div>
                      <div className="flex items-center gap-2">
                        {opt.onDelete && (
                          <button
                            type="button"
                            className="p-2 rounded-lg text-muted-foreground hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 transition-all cursor-pointer z-50 pointer-events-auto"
                            onClick={(e) => {
                              e.stopPropagation();
                              opt.onDelete!(e);
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                        {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                      </div>
                    </button>
                  );

                  if (opt.tooltip) {
                    return (
                      <SystemTooltip key={opt.value} content={opt.tooltip} side="right">
                        {itemNode}
                      </SystemTooltip>
                    );
                  }
                  return itemNode;
                })}
              </div>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const blank = (): FlowSettings => ({
  name: "",
  enabled: true,
  pipelineId: "",
  stageId: "",
  operatorId: null,
  deduplication: "event",
  eventIdPath: "rd_conversion.id",
  whatsappTemplateId: null,
  whatsappTemplateDelayEnabled: false,
  whatsappTemplateDelayMinutes: DEFAULT_RD_TEMPLATE_DELAY_MINUTES,
  attributionConversion: "last",
  campaignFromFlow: false,
  requireAttribution: true,
  mappings: defaultMappings.map((m) => ({ ...m })),
});

const sample = JSON.stringify(
  {
    leads: [
      {
        uuid: "lead-exemplo",
        name: "Contato de Exemplo",
        email: "contato@empresa.com.br",
        mobile_phone: "11999990000",
        cf_produto: "Seladora Automática Contínua",
        first_conversion: {
          conversion_origin: { source: "Google Ads", campaign: "Campanha Institucional" },
        },
        last_conversion: {
          created_at: new Date().toISOString(),
          content: { identificador: "pedido-de-orcamento-site" },
          conversion_origin: { source: "Google", campaign: "Oferta Máquinas Outubro" },
        },
      },
    ],
  },
  null,
  2,
);

function formatFullDate(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    return d.toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return isoString;
  }
}

function formatRelativeTime(isoString: string): string {
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return "";
    const diffMs = Date.now() - d.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return "agora há pouco";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `há ${diffMin} min`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `há ${diffHours}h`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return "ontem";
    return `há ${diffDays} dias`;
  } catch {
    return "";
  }
}

const QUICK_RD_FIELDS = [
  { field: "name", label: "Nome", desc: "Nome completo do lead" },
  { field: "email", label: "E-mail", desc: "Endereço de e-mail corporativo" },
  { field: "mobile_phone", label: "WhatsApp / Celular", desc: "Telefone com DDD" },
  { field: "company_name", label: "Empresa", desc: "Razão social ou fantasia" },
  { field: "job_title", label: "Cargo", desc: "Função ou ocupação" },
  { field: "cf_produto", label: "cf_produto", desc: "Campo personalizado de produto" },
];

export function RdMarketingSettings({ tenant }: { tenant: string }) {
  const aiPersona = useMemo(() => getAiPersona(tenant), [tenant]);
  const [flows, setFlows] = useState<Flow[]>([]);
  const [logs, setLogs] = useState<Log[]>([]);
  const [events, setEvents] = useState<InboxEvent[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [metaTemplates, setMetaTemplates] = useState<Record<string, any>>({});
  const [staleFlowTemplates, setStaleFlowTemplates] = useState<StaleFlowTemplate[]>([]);
  const [pendingTemplateDispatches, setPendingTemplateDispatches] = useState<
    PendingTemplateDispatch[]
  >([]);
  const [scheduledTemplateDispatches, setScheduledTemplateDispatches] = useState<
    ScheduledTemplateDispatch[]
  >([]);
  const [actingScheduleId, setActingScheduleId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [repairingTemplates, setRepairingTemplates] = useState(false);
  const [dispatchingDealId, setDispatchingDealId] = useState<string | null>(null);
  const [dispatchingAll, setDispatchingAll] = useState(false);
  const [id, setId] = useState("");

  const [form, setForm] = useState<FlowSettings>(blank);
  const [url, setUrl] = useState("");
  const [payload, setPayload] = useState(sample);
  const [preview, setPreview] = useState<PreviewResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [copied, setCopied] = useState(false);
  const [simulatorOpen, setSimulatorOpen] = useState(false);
  const [createTemplateOpen, setCreateTemplateOpen] = useState(false);
  const [isOfficialManagerOpen, setIsOfficialManagerOpen] = useState(false);
  const [refreshingLogs, setRefreshingLogs] = useState(false);
  const webhookCardRef = useRef<HTMLDivElement | null>(null);

  async function load(signal?: AbortSignal) {
    const response = await fetch("/api/settings/rd-marketing", { signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    if (!Array.isArray(data.flows) || !Array.isArray(data.logs) || !data.options)
      throw new Error("Não foi possível carregar as integrações salvas. Recarregue a página.");
    if (!signal?.aborted) {
      setFlows(data.flows);
      setLogs(data.logs);
      setEvents(data.events || []);
      setOptions(data.options);
      setMetaTemplates(data.metaTemplates || {});
      setStaleFlowTemplates(Array.isArray(data.staleFlowTemplates) ? data.staleFlowTemplates : []);
      setPendingTemplateDispatches(
        Array.isArray(data.pendingTemplateDispatches) ? data.pendingTemplateDispatches : [],
      );
      setScheduledTemplateDispatches(
        Array.isArray(data.scheduledTemplateDispatches) ? data.scheduledTemplateDispatches : [],
      );
    }
    return data as {
      flows: Flow[];
      logs: Log[];
      options: Options;
      metaTemplates: Record<string, any>;
      staleFlowTemplates?: StaleFlowTemplate[];
      pendingTemplateDispatches?: PendingTemplateDispatch[];
      scheduledTemplateDispatches?: ScheduledTemplateDispatch[];
    };
  }

  useEffect(() => {
    const controller = new AbortController();
    setOptions(null);
    setFlows([]);
    setLogs([]);
    setEvents([]);
    setStaleFlowTemplates([]);
    setPendingTemplateDispatches([]);
    setScheduledTemplateDispatches([]);
    setId("");
    setForm(blank());
    setUrl("");
    setPreview(null);
    setLoadError("");
    setPayload(sample);
    load(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        const flow = restoreRdMarketingFlow(tenant, data.flows);
        if (flow) {
          setId(flow.id);
          setForm(structuredClone(flow.settings));
          setUrl(flow.webhookUrl || "");
          rememberRdMarketingFlow(tenant, flow.id);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setLoadError(error.message);
      });
    return () => controller.abort();
  }, [tenant]);

  async function handleRepairTemplates(overrides?: Record<string, string>) {
    setRepairingTemplates(true);
    try {
      const response = await fetch("/api/settings/rd-marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "repair_templates",
          applyAutoHeal: true,
          ...(overrides ? { overrides } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Falha ao corrigir templates.");
      const repairedCount = Array.isArray(data.repairedFlows) ? data.repairedFlows.length : 0;
      const remainingCount = Array.isArray(data.staleFlows) ? data.staleFlows.length : 0;
      if (repairedCount > 0) {
        toast.success(
          `${repairedCount} fluxo(s) atualizado(s) para o template aprovado na Meta.${
            remainingCount > 0 ? ` Restam ${remainingCount} fluxo(s) para selecionar manualmente.` : ""
          }`,
        );
      } else {
        toast.info(
          remainingCount > 0
            ? `${remainingCount} fluxo(s) ainda precisam de seleção manual do template aprovado.`
            : "Todos os fluxos já estão com templates aprovados.",
        );
      }
      const reloaded = await load();
      if (id) {
        const current = reloaded.flows.find((f) => f.id === id);
        if (current) setForm(structuredClone(current.settings));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao corrigir templates.");
    } finally {
      setRepairingTemplates(false);
    }
  }

  async function handleDispatchPendingTemplates(dealIds?: string[]) {
    const isSingle = Array.isArray(dealIds) && dealIds.length === 1;
    if (isSingle) setDispatchingDealId(dealIds[0]);
    else setDispatchingAll(true);
    try {
      const response = await fetch("/api/settings/rd-marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "dispatch_pending_templates",
          ...(dealIds ? { dealIds } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Falha ao disparar templates.");
      const okCount = Number(data.dispatchedCount || 0);
      const failCount = Number(data.failedCount || 0);
      if (okCount > 0) {
        toast.success(
          `${okCount} mensagem(ns) enviada(s) e movida(s) para CONTATANDO.${
            failCount > 0 ? ` ${failCount} não puderam ser enviadas (verifique o template do fluxo).` : ""
          }`,
        );
      } else if (failCount > 0) {
        const firstReason = data.results?.[0]?.reason || "verifique o template do fluxo";
        toast.error(`Nenhum envio concluído (${firstReason}).`);
      } else {
        toast.info("Nenhum lead pendente para disparo.");
      }
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao enviar templates.");
    } finally {
      setDispatchingDealId(null);
      setDispatchingAll(false);
    }
  }

  useEffect(() => {
    if (scheduledTemplateDispatches.length === 0) return;
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [scheduledTemplateDispatches.length]);

  async function handleCancelScheduledTemplate(scheduleId: string) {
    setActingScheduleId(scheduleId);
    try {
      const response = await fetch("/api/settings/rd-marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "cancel_scheduled_template", scheduleId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Falha ao cancelar agendamento.");
      toast.success("Agendamento cancelado com sucesso.");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao cancelar agendamento.");
    } finally {
      setActingScheduleId(null);
    }
  }

  async function handleSendScheduledTemplateNow(scheduleId: string) {
    setActingScheduleId(scheduleId);
    try {
      const response = await fetch("/api/settings/rd-marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send_scheduled_template_now", scheduleId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Falha ao disparar template.");
      if (data.dispatched) {
        toast.success(
          `Template${data.templateName ? ` '${data.templateName}'` : ""} enviado imediatamente.`,
        );
      } else {
        toast.warning(`Disparo não realizado (${data.reason || data.outcome || "bloqueado"}).`);
      }
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao disparar template.");
    } finally {
      setActingScheduleId(null);
    }
  }

  const change = (patch: Partial<FlowSettings>) => {
    setForm((old) => ({ ...old, ...patch }));
    setPreview(null);
  };

  const changeMapping = (index: number, patch: Partial<Mapping>) =>
    change({
      mappings: form.mappings.map((mapping, i) =>
        i === index ? { ...mapping, ...patch } : mapping,
      ),
    });

  async function perform(action: "save" | "preview" | "rotate" | "delete", deleteId?: string) {
    setBusy(true);
    try {
      if (action === "delete") {
        const response = await fetch("/api/settings/rd-marketing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "delete", id: deleteId }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        await load();
        setId("");
        setForm(blank());
        setUrl("");
        setCopied(false);
        toast.success("Fluxo excluído com sucesso.");
        return;
      }

      const wasNew = action === "save" && !id;
      const response = await fetch("/api/settings/rd-marketing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          id: id || undefined,
          settings: form,
          payload: action === "preview" ? JSON.parse(payload) : undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (action === "preview") {
        setPreview(data.results);
        toast.success("Simulação executada com sucesso!");
      } else {
        const activeId = data.id || id;
        if (data.id) {
          setId(data.id);
          rememberRdMarketingFlow(tenant, data.id);
        }
        const refreshed = await load();
        const refreshedFlow = refreshed.flows.find((f) => f.id === activeId);
        const nextUrl = data.webhookUrl || refreshedFlow?.webhookUrl || "";
        setUrl(nextUrl);
        setCopied(false);
        if ((wasNew || action === "rotate") && nextUrl) {
          requestAnimationFrame(() => {
            webhookCardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
          });
        }
        toast.success(
          action === "save"
            ? "Fluxo de integração salvo com sucesso."
            : "Nova URL gerada com sucesso! Atualize o webhook no RD Marketing.",
        );
      }
    } catch (error) {
      if (action === "preview") setPreview(null);
      toast.error(error instanceof Error ? error.message : "Falha na operação.");
    } finally {
      setBusy(false);
    }
  }

  const handleCopyUrl = (textToCopy: string) => {
    navigator.clipboard
      .writeText(textToCopy)
      .then(() => {
        setCopied(true);
        toast.success("URL do webhook copiada para a área de transferência!");
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => toast.error("Não foi possível copiar. Selecione e copie o texto manualmente."));
  };

  const handleRefreshLogs = async () => {
    setRefreshingLogs(true);
    try {
      await load();
      toast.success("Histórico de recebimentos atualizado.");
    } catch (e: any) {
      toast.error(e.message || "Erro ao atualizar histórico.");
    } finally {
      setTimeout(() => setRefreshingLogs(false), 400);
    }
  };

  const updateSimulationTimestamp = () => {
    try {
      const parsed = JSON.parse(payload);
      if (parsed.leads?.[0]?.last_conversion) {
        parsed.leads[0].last_conversion.created_at = new Date().toISOString();
        setPayload(JSON.stringify(parsed, null, 2));
        toast.success("Data e hora atualizadas no JSON de teste.");
      }
    } catch {
      toast.error("JSON inválido no campo de teste.");
    }
  };

  let paths: string[] = [];
  try {
    const lead = extractLeads(JSON.parse(payload))[0];
    paths = availablePaths({
      ...lead,
      rd_attribution: attributionForLead(lead, form),
      rd_conversion: conversionForLead(lead),
    });
  } catch {
    /* Validação contextual */
  }

  const customTargets = options
    ? Object.entries(options.fields).flatMap(([entity, fields]) =>
        fields.map((field) => ({
          value: `${entity}.customFields.${field.id}`,
          label: `${entity === "contact" ? "Contato" : entity === "company" ? "Empresa" : "Negociação"} · ${field.name}`,
          field,
        })),
      )
    : [];

  const selectedFlow = flows.find((f) => f.id === id);

  // OPÇÕES PARA OS MENUS SUSPENSOS CUSTOMIZADOS (RADIX)
  const flowOptionsList: CustomSelectOption[] = useMemo(() => {
    const list: CustomSelectOption[] = [
      {
        value: "",
        label: "Criar Novo Fluxo de Integração",
        icon: Plus,
        tooltip: "Iniciar configuração de um novo fluxo e gerar URL de webhook exclusiva",
      },
    ];
    for (const f of flows) {
      const delayActive = Boolean(
        f.settings.whatsappTemplateId && f.settings.whatsappTemplateDelayEnabled,
      );
      const delayMins = f.settings.whatsappTemplateDelayMinutes ?? DEFAULT_RD_TEMPLATE_DELAY_MINUTES;
      list.push({
        value: f.id,
        label: f.settings.name || "Fluxo sem nome",
        icon: f.settings.enabled ? CheckCircle2 : PauseCircle,
        badge: (
          <span className="inline-flex items-center gap-1">
            {delayActive && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20">
                Delay {delayMins}m
              </span>
            )}
            <span
              className={cn(
                "px-2 py-0.5 rounded-full text-[10px] font-bold",
                f.settings.enabled
                  ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                  : "bg-muted text-muted-foreground border border-border",
              )}
            >
              {f.settings.enabled ? "Ativo" : "Pausado"}
            </span>
          </span>
        ),
        tooltip: f.settings.enabled
          ? "Fluxo ativo recebendo leads e criando cards no CRM"
          : "Fluxo pausado (novos webhooks não geram cards)",
        onDelete: (e) => {
          e.preventDefault();
          if (confirm(`Tem certeza que deseja excluir o fluxo '${f.settings.name || f.id}'?`)) {
            perform("delete", f.id);
          }
        },
      });
    }
    return list;
  }, [flows]);

  const pipelineOptionsList: CustomSelectOption[] = useMemo(() => {
    if (!options) return [];
    return [
      {
        value: "",
        label: "Selecione um Funil Comercial...",
        tooltip: "Escolha para qual pipeline do CRM os leads devem ir",
      },
      ...options.pipelines.map((p) => ({
        value: p.id,
        label: p.name,
        icon: Target,
        tooltip: `Direcionar negociações para o funil ${p.name}`,
      })),
    ];
  }, [options]);

  const stageOptionsList: CustomSelectOption[] = useMemo(() => {
    if (!options) return [];
    const filtered = options.stages.filter((s) => s.pipelineId === form.pipelineId);
    return [
      {
        value: "",
        label: form.pipelineId ? "Selecione a Etapa Inicial..." : "Escolha o funil primeiro",
        tooltip: "Selecione a fase inicial onde o novo card será alocado",
      },
      ...filtered.map((s) => ({
        value: s.id,
        label: s.name,
        icon: GitBranch,
        tooltip: `Inserir o novo negócio na etapa ${s.name}`,
      })),
    ];
  }, [options, form.pipelineId]);

  const ownerOptionsList: CustomSelectOption[] = useMemo(() => {
    if (!options) return [];
    return [
      {
        value: "",
        label: "Sem responsável inicial (Triagem / Rodízio)",
        icon: Users,
        tooltip:
          "O card entra sem vendedor fixo, disponível para triagem da equipe ou distribuição automática por rodízio",
      },
      ...options.owners.map((o) => ({
        value: o.id,
        label: o.name,
        icon: User,
        tooltip: `Atribuir este card diretamente ao consultor ${o.name}`,
      })),
    ];
  }, [options]);

  const deduplicationOptionsList: CustomSelectOption[] = [
    {
      value: "event",
      label: "Um card por conversão (Recomendado — Padrão)",
      icon: Layers,
      tooltip:
        "Cada preenchimento de formulário cria uma nova oportunidade comercial no funil, mantendo o histórico de contatos unificado",
    },
    {
      value: "lead",
      label: "Apenas um card por lead (Ignora novas conversões)",
      icon: UserCheck,
      tooltip:
        "Mantém apenas uma oportunidade ativa no CRM por lead. Novas conversões do mesmo contato não gerarão novos negócios",
    },
  ];

  const templateOptionsList: CustomSelectOption[] = useMemo(() => {
    return [
      {
        value: "",
        label: "Nenhum (Apenas criar card no CRM)",
        icon: XCircle,
        tooltip: "Não enviar mensagem automática após a criação do card.",
      },
      ...Object.entries(metaTemplates).map(([id, tpl]) => ({
        value: id,
        label: tpl.name ? `${tpl.name} (${tpl.language})` : "Template sem nome",
        icon: FileText,
        tooltip: tpl.name ? `Template Meta aprovado: ${tpl.name}` : "Template não carregado corretamente",
      })),
    ];
  }, [metaTemplates]);

  const attributionOptionsList: CustomSelectOption[] = [
    {
      value: "last",
      label: "Última Conversão (Recomendado — Canal recente que gerou o contato)",
      icon: Clock,
      tooltip:
        "Grava no CRM a campanha e fonte da conversão mais recente anterior à oportunidade (ideal para medir ROI de campanhas ativas)",
    },
    {
      value: "first",
      label: "Primeira Conversão (Primeiro ponto de contato histórico do lead)",
      icon: Calendar,
      tooltip: "Grava no CRM a primeira campanha e fonte que atraiu o lead originalmente",
    },
  ];

  const mappingTargetOptionsList: CustomSelectOption[] = useMemo(() => {
    const list: CustomSelectOption[] = [];
    for (const [val, label] of Object.entries(standardTargets)) {
      list.push({
        value: val,
        label,
        group: "Campos Padrão do CRM",
        icon: FileText,
        tooltip: `Mapear para ${label} no CRM`,
      });
    }
    for (const target of customTargets) {
      list.push({
        value: target.value,
        label: target.label,
        group: "Campos Personalizados",
        icon: Sliders,
        tooltip: `Campo personalizado: ${target.field.name} (${target.field.fieldType})`,
      });
    }
    return list;
  }, [customTargets]);

  if (loadError)
    return (
      <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive shadow-soft flex items-start gap-3">
        <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
        <div>
          <h4 className="font-bold text-base">Falha ao carregar parâmetros do RD Marketing</h4>
          <p className="mt-1 text-xs text-muted-foreground">{loadError}</p>
        </div>
      </div>
    );

  if (!options)
    return (
      <div className="flex flex-col items-center justify-center p-12 bg-card border border-border rounded-3xl shadow-soft min-h-[220px]">
        <Loader2 className="h-8 w-8 animate-spin text-primary mb-3" />
        <span className="text-sm font-semibold text-foreground">
          Carregando integração RD Marketing...
        </span>
        <span className="text-xs text-muted-foreground mt-1">
          Carregando funis, etapas, vendedores e mapeamento
        </span>
      </div>
    );

  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: "easeOut" }}
      className="w-full min-w-0 max-w-full space-y-6"
    >
      <div className="w-full min-w-0 max-w-full space-y-6 [&_section]:min-w-0 [&_section]:max-w-full [&_section]:overflow-hidden [&_section]:p-4 sm:[&_section]:p-6 [&_fieldset]:min-w-0 [&_fieldset]:max-w-full [&_input]:min-w-0">
        <RdMarketingConnection key={tenant} />
        <RdMarketingSyncSettings key={`sync:${tenant}`} />
      </div>
      {/* 1. CABEÇALHO DA INTEGRAÇÃO COM BARRA DE SELEÇÃO DE FLUXO */}
      <ComprehensiveTemplateCreator open={createTemplateOpen} onOpenChange={setCreateTemplateOpen} onCreated={load} />
      <MetaTemplateManagerModal open={isOfficialManagerOpen} onOpenChange={setIsOfficialManagerOpen} tenant={tenant} />
      <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-soft transition-all min-w-0 max-w-full">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 border-b border-border pb-6 min-w-0">
          <div className="flex items-start gap-4 min-w-0">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground font-black text-sm select-none shadow-soft shrink-0">
              RD
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-primary">
                  Integração Oficial de Leads
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 border border-primary/20 px-2.5 py-0.5 text-[11px] font-bold text-primary">
                  <Sparkles className="h-3 w-3" />
                  {tenant.toUpperCase()}
                </span>
              </div>
              <h3 className="text-lg sm:text-xl font-extrabold text-foreground mt-0.5 break-words">
                RD Station Marketing → CRM Tecfag
              </h3>
              <p className="text-xs text-muted-foreground mt-1 max-w-2xl leading-relaxed">
                Capture leads instantaneamente via Webhook da RD Station. Os dados recebidos geram
                automaticamente contatos, empresas e oportunidades no funil selecionado sem
                duplicidades.
              </p>
            </div>
          </div>

          {/* Status Geral do Fluxo Atual */}
          {selectedFlow && (
            <div className="flex items-center gap-3 bg-muted/40 border border-border rounded-2xl p-3 shrink-0 self-start lg:self-auto">
              <div className="text-left lg:text-right">
                <div className="text-[11px] font-bold text-muted-foreground uppercase">
                  Status do Fluxo
                </div>
                <div className="text-xs font-extrabold text-foreground flex items-center lg:justify-end gap-1.5 mt-0.5">
                  <span
                    className={cn(
                      "h-2 w-2 rounded-full",
                      selectedFlow.settings.enabled
                        ? "bg-emerald-500 animate-pulse"
                        : "bg-muted-foreground",
                    )}
                  />
                  {selectedFlow.settings.enabled ? "Recebendo Leads" : "Fluxo Pausado"}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* BARRA DE CONTROLE: SELETOR DE FLUXO COM CUSTOMSELECT E BOTÃO NOVO FLUXO */}
        <div className="pt-5 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3 min-w-0">
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3">
            <div className="relative flex-1 min-w-0 sm:min-w-[220px] max-w-full sm:max-w-md">
              <CustomSelect
                value={id}
                disabled={busy}
                onChange={(selectedId) => {
                  const flow = flows.find((f) => f.id === selectedId);
                  setId(flow?.id || "");
                  setForm(flow ? structuredClone(flow.settings) : blank());
                  if (flow) rememberRdMarketingFlow(tenant, flow.id);
                  setUrl(flow?.webhookUrl || "");
                  setCopied(false);
                  setPreview(null);
                }}
                options={flowOptionsList}
                placeholder="Selecione um Fluxo de Integração..."
                tooltip="Selecione um fluxo existente para editar suas regras ou inicie um novo"
                searchable={flows.length > 4}
                searchPlaceholder="Buscar fluxo..."
              />
            </div>

            <SystemTooltip content="Iniciar a criação de uma nova URL de webhook e regras para uma campanha ou landing page diferente">
              <button
                type="button"
                disabled={busy}
                className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-muted/60 hover:bg-muted text-foreground text-xs font-bold transition-all border border-border hover:border-primary/40 cursor-pointer disabled:opacity-50"
                onClick={() => {
                  setId("");
                  setForm(blank());
                  setUrl("");
                  setCopied(false);
                  setPreview(null);
                  toast.info("Configurando um novo fluxo. Defina o nome e as regras abaixo.");
                }}
              >
                <Plus className="h-4 w-4 text-primary" />
                Novo Fluxo
              </button>
            </SystemTooltip>
            <button
              type="button"
              className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-muted/60 hover:bg-muted text-foreground text-xs font-bold transition-all border border-border hover:border-primary/40 cursor-pointer"
              onClick={() => setIsOfficialManagerOpen(true)}
            >
              Gerenciar Templates Oficial
            </button>
            <SystemTooltip content="Criar um novo template de mensagem aprovado pela Meta">
              <button
                type="button"
                className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-xl bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold transition-all border border-primary/20 cursor-pointer shadow-soft active:scale-[0.98]"
                onClick={() => setCreateTemplateOpen(true)}
              >
                <Plus className="h-4 w-4" />
                Novo Template
              </button>
            </SystemTooltip>
          </div>

          {/* Atalho Rápido de Salvar no Topo */}
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <SystemTooltip content="Salva e sincroniza as definições do fluxo ativo no servidor">
              <button
                type="button"
                disabled={busy || !form.name.trim()}
                className="h-10 w-full sm:w-auto px-5 inline-flex items-center justify-center gap-2 rounded-xl bg-primary text-primary-foreground text-xs font-extrabold shadow-soft transition-all hover:opacity-90 active:scale-[0.98] cursor-pointer disabled:opacity-50"
                onClick={() => perform("save")}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {id ? "Salvar Alterações" : "Criar e Gerar Webhook"}
              </button>
            </SystemTooltip>
          </div>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {flows.length} {flows.length === 1 ? "integração salva" : "integrações salvas"} no servidor
        para esta empresa.
      </p>

      {/* CARD: WEBHOOK & URL DE INTEGRAÇÃO (SEMPRE VISÍVEL AO SELECIONAR UM FLUXO SALVO) */}
      <div ref={webhookCardRef} className="w-full min-w-0 max-w-full">
        {url && (
          <motion.div
            key={url}
            initial={{ opacity: 0, scale: 0.99 }}
            animate={{ opacity: 1, scale: 1 }}
            className="space-y-3 rounded-3xl border border-primary/40 bg-primary/5 p-4 sm:p-6 shadow-soft min-w-0 max-w-full"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-foreground font-black text-xs shrink-0">
                  URL
                </div>
                <div>
                  <h4 className="font-extrabold text-sm text-foreground">
                    URL do Webhook para o RD Station Marketing
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    Copie e cole esta URL sempre que precisar configurar ou revisar o fluxo no RD
                    Marketing.
                  </p>
                </div>
              </div>

              <span
                className={cn(
                  "text-[11px] font-bold px-2.5 py-0.5 rounded-full border",
                  form.enabled
                    ? "text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                    : "text-muted-foreground bg-muted border-border",
                )}
              >
                {form.enabled ? "Pronto para receber" : "Fluxo pausado"}
              </span>
            </div>

            <div className="flex items-center gap-2 min-w-0">
              <input
                aria-label="URL da integração"
                readOnly
                onClick={(e) => e.currentTarget.select()}
                className="w-full min-w-0 h-11 rounded-2xl border border-primary/30 bg-background px-4 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 shadow-sm"
                value={url}
              />
              <SystemTooltip content={copied ? "URL copiada!" : "Copiar URL do Webhook"}>
                <button
                  type="button"
                  aria-label="Copiar URL"
                  onClick={() => handleCopyUrl(url)}
                  className="h-11 px-4 inline-flex items-center justify-center gap-1.5 rounded-2xl bg-primary text-primary-foreground font-bold text-xs shadow-soft transition-all hover:opacity-90 active:scale-[0.98] cursor-pointer shrink-0"
                >
                  {copied ? <Check className="h-4 w-4 text-white" /> : <Copy className="h-4 w-4" />}
                  <span>{copied ? "Copiado" : "Copiar"}</span>
                </button>
              </SystemTooltip>
            </div>

            <div className="rounded-xl bg-card/60 border border-primary/20 p-3 text-xs text-muted-foreground space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <Bookmark className="h-4 w-4 text-primary" />
                <span>Como configurar no painel do RD Station Marketing:</span>
              </div>
              <p>
                1. No RD Station, acesse <strong>Automações</strong> ou{" "}
                <strong>Fluxos de Automação</strong>.
              </p>
              <p>
                2. Adicione a ação <strong>"Enviar Leads para Integração"</strong> (Webhook).
              </p>
              <p>
                3. Cole a URL acima. Cada novo lead qualificado será importado automaticamente para
                o funil do CRM Tecfag.
              </p>
            </div>
          </motion.div>
        )}

        {id && !url && (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-5 text-xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-sm text-foreground">
                    URL indisponível para este fluxo legado: {form.name}
                  </p>
                  <p className="text-muted-foreground leading-relaxed">
                    Este fluxo foi criado antes do salvamento da URL no sistema (o token antigo foi
                    gravado apenas como hash irreversível). A URL configurada no RD Marketing{" "}
                    <strong>continua funcionando normalmente</strong>.
                  </p>
                  <p className="text-muted-foreground leading-relaxed">
                    Caso precise copiar a URL novamente aqui, clique em{" "}
                    <strong>Gerar Nova URL de Segurança</strong>: a nova URL ficará sempre salva e
                    disponível ao abrir este fluxo (substituindo a anterior no RD Marketing).
                  </p>
                </div>
              </div>
              <SystemTooltip content="Gera uma nova URL que ficará sempre salva neste fluxo, invalidando o link antigo">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "Deseja gerar uma nova URL? O webhook anterior configurado no RD Station deixará de funcionar imediatamente, mas a nova URL ficará sempre disponível aqui para cópia.",
                      )
                    ) {
                      perform("rotate");
                    }
                  }}
                  className="h-10 px-4 inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-background hover:bg-muted text-foreground text-xs font-bold transition-all cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-amber-500" />
                  Gerar Nova URL de Segurança
                </button>
              </SystemTooltip>
            </div>
          </div>
        )}
      </div>

      <fieldset disabled={busy} className="w-full min-w-0 max-w-full space-y-6 disabled:opacity-75">
        {/* 2. CARD: DESTINO & REGRAS DO FLUXO COM CUSTOMSELECTS */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.05 }}
          className="rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-soft space-y-5 min-w-0 max-w-full"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Target className="h-4 w-4" />
              </div>
              <div>
                <h4 className="text-sm font-extrabold text-foreground">
                  1. Destino e Regras do Fluxo no CRM
                </h4>
                <p className="text-xs text-muted-foreground">
                  Nomeie o fluxo e escolha para qual funil e etapa comercial os cards serão
                  enviados.
                </p>
              </div>
            </div>

            {/* Switch de Ativação do Fluxo */}
            <div className="flex items-center gap-3 bg-muted/30 border border-border/80 px-3.5 py-2 rounded-2xl">
              <div className="flex flex-col text-right">
                <span className="text-xs font-bold text-foreground">
                  {form.enabled ? "Fluxo Ativo" : "Fluxo Pausado"}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {form.enabled ? "Criando cards no CRM" : "Webhook suspenso"}
                </span>
              </div>
              <SystemTooltip
                content={
                  form.enabled
                    ? "Clique para pausar o fluxo (novos leads não criarão oportunidades no CRM)"
                    : "Clique para ativar o fluxo e permitir que leads recebidos criem cards imediatamente"
                }
              >
                <div className="flex items-center">
                  <Switch
                    checked={form.enabled}
                    onCheckedChange={(checked) => change({ enabled: checked })}
                    aria-label="Ativar recebimento de leads"
                  />
                </div>
              </SystemTooltip>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {/* Nome do Fluxo */}
            <div className="space-y-1.5 md:col-span-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  Nome de Identificação do Fluxo
                  <span className="text-destructive">*</span>
                </label>
                <SystemTooltip content="Identificador para a sua equipe localizar facilmente este formulário ou campanha de origem">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <input
                className="w-full h-10 rounded-xl border border-border bg-background px-3.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
                maxLength={120}
                value={form.name}
                onChange={(e) => change({ name: e.target.value })}
                placeholder="Ex.: Formulário Orçamento Site / Landing Page Seladoras Outubro"
              />
            </div>

            {/* Funil de Destino (CustomSelect) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Target className="h-3.5 w-3.5 text-primary" />
                  Funil Comercial de Destino
                  <span className="text-destructive">*</span>
                </label>
                <SystemTooltip content="O funil do CRM Tecfag para onde os leads deste webhook serão direcionados">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <CustomSelect
                value={form.pipelineId}
                onChange={(val) => change({ pipelineId: val, stageId: "" })}
                options={pipelineOptionsList}
                placeholder="Selecione um Funil Comercial..."
                tooltip="Selecione o funil comercial no CRM Tecfag"
                searchable={pipelineOptionsList.length > 5}
                searchPlaceholder="Buscar funil..."
                icon={Target}
              />
            </div>

            {/* Etapa Inicial (CustomSelect) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <GitBranch className="h-3.5 w-3.5 text-primary" />
                  Etapa Inicial do Funil
                  <span className="text-destructive">*</span>
                </label>
                <SystemTooltip content="A etapa inicial do funil onde o novo negócio será criado (ex: Para Triar, Abordagem Inicial)">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <CustomSelect
                value={form.stageId}
                onChange={(val) => change({ stageId: val })}
                options={stageOptionsList}
                placeholder={
                  form.pipelineId ? "Selecione a Etapa Inicial..." : "Escolha o funil primeiro"
                }
                tooltip="Selecione a etapa inicial deste funil"
                disabled={!form.pipelineId}
                searchable={stageOptionsList.length > 5}
                searchPlaceholder="Buscar etapa..."
                icon={GitBranch}
              />
            </div>

            {/* Responsável Padrão (CustomSelect com Busca) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5 text-primary" />
                  Vendedor / Responsável Padrão
                </label>
                <SystemTooltip content="Colaborador que assumirá o card. Deixe 'Sem responsável' caso queira distribuição manual ou por rodízio">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <CustomSelect
                value={form.operatorId || ""}
                onChange={(val) => change({ operatorId: val || null })}
                options={ownerOptionsList}
                placeholder="Sem responsável inicial (Triagem / Rodízio)"
                tooltip="Selecione o vendedor responsável ou deixe sem responsável para triagem"
                searchable={true}
                searchPlaceholder="Buscar vendedor / consultor..."
                icon={User}
              />
            </div>

            {/* Regra de Criação de Cards (CustomSelect) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-primary" />
                  Estratégia de Deduplicação e Cards
                </label>
                <SystemTooltip content="Define se cada conversão de formulário vira uma nova negociação ou se reutiliza o lead existente">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <CustomSelect
                value={form.deduplication}
                onChange={(val) =>
                  change({
                    deduplication: val as FlowSettings["deduplication"],
                    eventIdPath:
                      val === "event" && !form.eventIdPath ? "rd_conversion.id" : form.eventIdPath,
                  })
                }
                options={deduplicationOptionsList}
                placeholder="Selecione a estratégia de cards..."
                tooltip="Escolha a estratégia de criação de cards no CRM"
                icon={Layers}
              />
            </div>

            {/* Template WhatsApp (CustomSelect) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 text-primary" />
                  Template Automático de WhatsApp
                </label>
                <SystemTooltip content="Template aprovado pela Meta enviado automaticamente após criação do card">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <CustomSelect
                value={form.whatsappTemplateId || ""}
                onChange={(val) =>
                  change({
                    whatsappTemplateId: val || null,
                    ...(val ? {} : { whatsappTemplateDelayEnabled: false }),
                  })
                }
                options={templateOptionsList}
                placeholder="Selecione um template..."
                tooltip="Template aprovado pela Meta que será enviado ao cliente"
                searchable={true}
                searchPlaceholder="Buscar template..."
                icon={FileText}
              />
              {form.whatsappTemplateId && !metaTemplates[form.whatsappTemplateId] && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold">
                      Template salvo ({form.whatsappTemplateId}) não está aprovado ou foi excluído na Meta.
                    </p>
                    <p className="opacity-90">
                      Selecione um template aprovado acima e salve o fluxo para reativar os disparos automáticos.
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Atraso Condicional do Template WhatsApp */}
            <div className="space-y-2 rounded-2xl bg-muted/30 border border-border/80 p-3.5 flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Timer className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="text-xs font-bold text-foreground">
                      Atraso condicional antes do disparo
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    {form.whatsappTemplateId
                      ? form.whatsappTemplateDelayEnabled
                        ? `Aguarda ${form.whatsappTemplateDelayMinutes ?? DEFAULT_RD_TEMPLATE_DELAY_MINUTES} min após o webhook. Se o cliente mandar mensagem no WhatsApp nesse período (ou já tiver conversa ativa), o template é cancelado; se não mandar, envia como ativo e aciona ${aiPersona.name} quando responder.`
                        : "Desativado: o template é enviado instantaneamente ao receber o webhook."
                      : "Selecione um template WhatsApp ao lado para habilitar o atraso condicional."}
                  </p>
                </div>

                <SystemTooltip
                  content={
                    !form.whatsappTemplateId
                      ? "Selecione primeiro um template aprovado pela Meta"
                      : form.whatsappTemplateDelayEnabled
                        ? "Desativar atraso (voltar ao envio imediato). Não altera a URL do webhook."
                        : "Ativar espera antes de enviar o template (cancela se o cliente mandar mensagem antes). Não altera a URL do webhook."
                  }
                >
                  <div className="flex items-center pt-0.5 shrink-0">
                    <Switch
                      disabled={!form.whatsappTemplateId}
                      checked={Boolean(form.whatsappTemplateId && form.whatsappTemplateDelayEnabled)}
                      onCheckedChange={(checked) =>
                        change({
                          whatsappTemplateDelayEnabled: checked,
                          whatsappTemplateDelayMinutes:
                            form.whatsappTemplateDelayMinutes ?? DEFAULT_RD_TEMPLATE_DELAY_MINUTES,
                        })
                      }
                      aria-label="Ativar atraso condicional para envio do template"
                    />
                  </div>
                </SystemTooltip>
              </div>

              {form.whatsappTemplateId && form.whatsappTemplateDelayEnabled && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
                  <label className="text-[11px] font-bold text-foreground flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5 text-sky-500" />
                    Tempo de espera (minutos)
                  </label>
                  <div className="flex items-center gap-2">
                    <SystemTooltip
                      content={`Informe entre ${MIN_RD_TEMPLATE_DELAY_MINUTES} e ${MAX_RD_TEMPLATE_DELAY_MINUTES} minutos (padrão: ${DEFAULT_RD_TEMPLATE_DELAY_MINUTES} min)`}
                    >
                      <input
                        type="number"
                        aria-label="Tempo de atraso em minutos"
                        min={MIN_RD_TEMPLATE_DELAY_MINUTES}
                        max={MAX_RD_TEMPLATE_DELAY_MINUTES}
                        step={1}
                        value={
                          form.whatsappTemplateDelayMinutes ?? DEFAULT_RD_TEMPLATE_DELAY_MINUTES
                        }
                        onChange={(e) => {
                          const raw = Number(e.target.value);
                          if (!Number.isFinite(raw)) {
                            change({
                              whatsappTemplateDelayMinutes: DEFAULT_RD_TEMPLATE_DELAY_MINUTES,
                            });
                            return;
                          }
                          change({
                            whatsappTemplateDelayMinutes: Math.max(
                              MIN_RD_TEMPLATE_DELAY_MINUTES,
                              Math.min(MAX_RD_TEMPLATE_DELAY_MINUTES, Math.trunc(raw)),
                            ),
                          });
                        }}
                        className="w-20 h-8 rounded-xl border border-border bg-background px-2.5 text-xs font-bold text-center text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    </SystemTooltip>
                    <span className="text-[11px] font-semibold text-muted-foreground">min</span>
                  </div>
                </div>
              )}
            </div>

            {/* Campo Identificador do Evento (Quando por evento) */}
            {form.deduplication === "event" && (
              <div className="space-y-1.5 md:col-span-2 rounded-2xl bg-muted/30 border border-border/80 p-3.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                    Campo Identificador de Evento Único (Anti-duplicidade)
                  </label>
                  <Badge variant="outline" className="text-[10px] font-mono">
                    rd_conversion.id (automático)
                  </Badge>
                </div>
                <input
                  className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
                  list="rd-marketing-paths"
                  value={form.eventIdPath}
                  onChange={(e) => change({ eventIdPath: e.target.value })}
                  placeholder="rd_conversion.id"
                />
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Identifica cada conversão de forma determinística pela data e pelo formulário.
                  Tentativas duplicadas de reenvio do mesmo webhook não geram cards duplicados,
                  enquanto o contato e a empresa são reutilizados de forma inteligente.
                </p>
              </div>
            )}
          </div>
        </motion.div>

        {/* 3. CARD: ATRIBUIÇÃO DE MARKETING (FONTE E CAMPANHA) */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.1 }}
          className="rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-soft space-y-5 min-w-0 max-w-full"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Megaphone className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h4 className="text-sm font-extrabold text-foreground">
                  2. Atribuição de Marketing (Fonte & Campanha)
                </h4>
                <p className="text-xs text-muted-foreground">
                  Configure como a origem do lead (Google, Meta, E-mail) e a campanha são associadas
                  à negociação.
                </p>
              </div>
            </div>

            {/* Botão de Mapeamento Automático Inteligente */}
            <SystemTooltip content="Adiciona automaticamente as variáveis de Fonte e Campanha padrão ao mapeamento de campos do CRM">
              <button
                type="button"
                className="inline-flex min-h-10 sm:min-h-8 items-center justify-center gap-1.5 text-xs font-extrabold text-primary bg-primary/10 hover:bg-primary/20 border border-primary/20 px-3.5 py-1.5 rounded-xl transition-all cursor-pointer shadow-xs active:scale-[0.98]"
                onClick={() => {
                  change({
                    mappings: [
                      ...form.mappings.filter(
                        (mapping) => !["deal.source", "deal.campaign"].includes(mapping.target),
                      ),
                      ...defaultMappings
                        .filter((mapping) =>
                          ["deal.source", "deal.campaign"].includes(mapping.target),
                        )
                        .map((mapping) => ({ ...mapping })),
                    ],
                  });
                  toast.success("Mapeamento automático de Fonte e Campanha aplicado!");
                }}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Mapeamento Automático de Fonte/Campanha
              </button>
            </SystemTooltip>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {/* Conversão Usada na Atribuição (CustomSelect) */}
            <div className="space-y-1.5 md:col-span-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  Momento de Conversão para Atribuição
                </label>
                <SystemTooltip content="Define qual conversão do histórico do lead terá seus dados de UTM Source e Campaign gravados no card">
                  <span className="text-muted-foreground hover:text-foreground cursor-pointer">
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <CustomSelect
                value={form.attributionConversion || "last"}
                onChange={(val) => change({ attributionConversion: val as "first" | "last" })}
                options={attributionOptionsList}
                placeholder="Escolha o momento de conversão..."
                tooltip="Defina o modelo de atribuição (primeira ou última conversão)"
                icon={Clock}
              />
            </div>

            {/* Toggle 1: Nome do fluxo como campanha */}
            <div className="flex items-center justify-between p-3.5 rounded-2xl bg-muted/30 border border-border/80">
              <div className="space-y-0.5 pr-2">
                <label className="text-xs font-bold text-foreground block cursor-pointer">
                  Usar nome do fluxo como Campanha
                </label>
                <p className="text-[11px] text-muted-foreground">
                  Substitui a tag UTM de campanha pelo nome configurado neste fluxo.
                </p>
              </div>
              <SystemTooltip content="Quando ativo, o nome deste fluxo substitui a campanha da conversão nos campos automáticos do CRM">
                <div className="flex items-center">
                  <Switch
                    checked={!!form.campaignFromFlow}
                    onCheckedChange={(checked) => change({ campaignFromFlow: checked })}
                    aria-label="Usar nome deste fluxo como campanha"
                  />
                </div>
              </SystemTooltip>
            </div>

            {/* Toggle 2: Exigir Fonte e Campanha */}
            <div className="flex items-center justify-between p-3.5 rounded-2xl bg-muted/30 border border-border/80">
              <div className="space-y-0.5 pr-2">
                <label className="text-xs font-bold text-foreground block cursor-pointer">
                  Exigir Fonte e Campanha no Card
                </label>
                <p className="text-[11px] text-muted-foreground">
                  Garante que nenhum card seja criado sem parâmetros de origem válidos.
                </p>
              </div>
              <SystemTooltip content="Se o webhook do RD não contiver detalhes de campanha, configure uma campanha fixa ou mapeie o campo">
                <div className="flex items-center">
                  <Switch
                    checked={!!form.requireAttribution}
                    onCheckedChange={(checked) => change({ requireAttribution: checked })}
                    aria-label="Exigir Fonte e Campanha antes de criar o card"
                  />
                </div>
              </SystemTooltip>
            </div>
          </div>
        </motion.div>

        {/* 4. CARD: MAPEAMENTO DE DADOS (DE/PARA RD MARKETING ➔ CRM TECFAG) */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.15 }}
          className="rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-soft space-y-5 min-w-0 max-w-full"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <ArrowRightLeft className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-sm font-extrabold text-foreground">
                    3. Mapeamento de Campos (De / Para)
                  </h4>
                  <Badge variant="secondary" className="text-[10px] font-bold">
                    {form.mappings.length} campos mapeados
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Associe quais campos do RD Station Marketing preencherão os dados de Contato,
                  Empresa e Negociação.
                </p>
              </div>
            </div>

            <SystemTooltip content="Adiciona uma nova linha de correspondência de campo">
              <button
                type="button"
                className="inline-flex min-h-10 sm:min-h-9 items-center justify-center gap-1.5 text-xs font-extrabold text-primary-foreground bg-primary hover:bg-primary/90 px-4 py-2 rounded-xl transition-all cursor-pointer shadow-soft active:scale-[0.98] shrink-0"
                onClick={() =>
                  change({
                    mappings: [...form.mappings, { source: "", target: "deal.initialNote" }],
                  })
                }
              >
                <Plus className="h-4 w-4" />
                Adicionar Campo
              </button>
            </SystemTooltip>
          </div>

          {/* CHIPS DE ATALHO RÁPIDO PARA CAMPOS POPULARES DO RD */}
          <div className="rounded-2xl bg-muted/20 border border-border/80 p-3.5 space-y-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground block">
              Sugestões rápidas de campos do RD Station:
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_RD_FIELDS.map((item) => (
                <SystemTooltip key={item.field} content={`${item.desc} (clique para adicionar)`}>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-[11px] font-mono font-medium px-2.5 py-1 rounded-xl bg-background border border-border hover:border-primary/40 text-foreground transition-all cursor-pointer shadow-2xs hover:bg-muted/40"
                    onClick={() => {
                      const exists = form.mappings.some((m) => m.source === item.field);
                      if (exists) {
                        toast.info(`O campo ${item.field} já está na lista.`);
                        return;
                      }
                      change({
                        mappings: [
                          ...form.mappings,
                          {
                            source: item.field,
                            target:
                              item.field === "company_name"
                                ? "company.name"
                                : item.field === "email"
                                  ? "contact.email"
                                  : item.field === "mobile_phone"
                                    ? "contact.phone"
                                    : item.field === "name"
                                      ? "contact.name"
                                      : "deal.initialNote",
                          },
                        ],
                      });
                      toast.success(`Campo ${item.field} adicionado ao mapeamento.`);
                    }}
                  >
                    <Plus className="h-3 w-3 text-primary" />
                    {item.label}
                  </button>
                </SystemTooltip>
              ))}
            </div>
          </div>

          <datalist id="rd-marketing-paths">
            {paths.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>

          {/* TABELA / LISTA DE MAPEAMENTO DE CAMPOS COM CUSTOMSELECT */}
          <div className="space-y-3">
            <div className="hidden md:grid md:grid-cols-[1.2fr_auto_1.6fr_1fr_auto] gap-3 px-3 text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground">
              <span>Campo no RD Station</span>
              <span className="w-5 text-center flex items-center justify-center">
                <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
              </span>
              <span>Inserir no CRM Tecfag</span>
              <span>Valor Padrão (Fallback Opcional)</span>
              <span className="w-8 text-center">Ações</span>
            </div>

            <AnimatePresence initial={false}>
              {form.mappings.map((mapping, index) => {
                const custom = customTargets.find(
                  (target) => target.value === mapping.target,
                )?.field;
                return (
                  <motion.div
                    key={`${index}-${mapping.target}`}
                    initial={{ opacity: 0, height: 0, y: -6 }}
                    animate={{ opacity: 1, height: "auto", y: 0 }}
                    exit={{ opacity: 0, height: 0, y: -6 }}
                    transition={{ duration: 0.2 }}
                    className="space-y-3 rounded-2xl border border-border bg-card/60 hover:bg-card hover:border-primary/30 p-3.5 transition-all shadow-2xs"
                  >
                    <div className="grid items-center gap-3 md:grid-cols-[1.2fr_auto_1.6fr_1fr_auto]">
                      {/* Campo de Origem */}
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-muted-foreground md:hidden">
                          Campo no RD Station
                        </label>
                        <SystemTooltip content="Nome da chave/variável enviada no webhook (ex: name, email, mobile_phone, cf_produto)">
                          <input
                            aria-label={`Campo de origem ${index + 1}`}
                            className="w-full h-10 rounded-xl border border-border bg-background px-3 text-xs font-mono text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
                            list="rd-marketing-paths"
                            value={mapping.source}
                            onChange={(e) => changeMapping(index, { source: e.target.value })}
                            placeholder="Ex.: cf_produto"
                          />
                        </SystemTooltip>
                      </div>

                      {/* Seta Visual */}
                      <div className="hidden md:flex items-center justify-center w-5 text-muted-foreground">
                        <ArrowRight className="h-4 w-4 text-primary" />
                      </div>

                      {/* Campo de Destino com CustomSelect */}
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-muted-foreground md:hidden">
                          Inserir no CRM
                        </label>
                        <CustomSelect
                          value={mapping.target}
                          onChange={(val) =>
                            changeMapping(index, { target: val, valueMap: undefined })
                          }
                          options={mappingTargetOptionsList}
                          placeholder="Selecione o campo de destino no CRM..."
                          tooltip="Campo de contato, empresa ou negócio onde os dados serão salvos"
                          searchable={true}
                          searchPlaceholder="Buscar campo do CRM..."
                          icon={FileText}
                        />
                      </div>

                      {/* Valor Padrão (Fallback) */}
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-muted-foreground md:hidden">
                          Valor padrão se vier vazio
                        </label>
                        <SystemTooltip content="Valor preenchido caso o formulário seja enviado com este campo em branco">
                          <input
                            className="w-full h-10 rounded-xl border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
                            value={
                              Array.isArray(mapping.fallback)
                                ? JSON.stringify(mapping.fallback)
                                : (mapping.fallback ?? "")
                            }
                            onChange={(e) => {
                              let value: Mapping["fallback"] = e.target.value || undefined;
                              if (custom?.fieldType === "multiple") {
                                try {
                                  const parsed = JSON.parse(e.target.value);
                                  if (Array.isArray(parsed)) value = parsed;
                                } catch {
                                  /* Mantém edição */
                                }
                              }
                              changeMapping(index, { fallback: value });
                            }}
                            placeholder={
                              custom?.fieldType === "multiple" ? '["opcao-id"]' : "Se vier vazio..."
                            }
                          />
                        </SystemTooltip>
                      </div>

                      {/* Botão de Excluir Linha */}
                      <div className="flex items-center justify-end md:justify-center">
                        <SystemTooltip content="Remover este campo do mapeamento">
                          <button
                            type="button"
                            aria-label={`Remover mapeamento ${index + 1}`}
                            className="h-9 w-9 inline-flex items-center justify-center rounded-xl text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-all cursor-pointer"
                            onClick={() =>
                              change({ mappings: form.mappings.filter((_, i) => i !== index) })
                            }
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </SystemTooltip>
                      </div>
                    </div>

                    <label className="block space-y-1 text-xs text-muted-foreground">
                      <span>Campos alternativos, em ordem (se o campo principal vier vazio)</span>
                      <input
                        aria-label={`Campos alternativos ${index + 1}`}
                        className="w-full h-9 rounded-xl border border-border bg-background px-3 text-xs font-mono"
                        value={mappingSourceAlternatives(mapping).join(", ")}
                        placeholder="Ex.: personal_phone, cf_whatsapp"
                        onChange={(e) =>
                          changeMapping(index, {
                            sourceAlternatives: e.target.value.trim()
                              ? e.target.value.split(",").map((path) => path.trim())
                              : [],
                          })
                        }
                        onBlur={() =>
                          changeMapping(index, {
                            sourceAlternatives: mappingSourceAlternatives(mapping).filter(Boolean),
                          })
                        }
                      />
                      {mapping.target === "contact.phone" && (
                        <button
                          type="button"
                          className="block text-primary hover:underline"
                          onClick={() =>
                            changeMapping(index, {
                              source: "mobile_phone",
                              sourceAlternatives: ["personal_phone"],
                            })
                          }
                        >
                          Usar celular ou telefone padrão do RD
                        </button>
                      )}
                    </label>

                    {/* MAPEAMENTO DE VALORES PARA CAMPOS SELECT COM OPÇÕES */}
                    {!!custom?.options.length && (
                      <div className="mt-2 space-y-2 rounded-xl bg-muted/30 border border-border p-3 text-xs">
                        <div className="flex items-center gap-1.5 text-muted-foreground font-semibold">
                          <Sliders className="h-3.5 w-3.5 text-primary" />
                          <span>Correspondência de Opções do CRM para "{custom.name}":</span>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3">
                          {custom.options.map((option) => (
                            <div key={option.id} className="space-y-1">
                              <span className="text-[11px] font-bold text-foreground block truncate">
                                {option.label}
                              </span>
                              <SystemTooltip
                                content={`Digite como o valor de '${option.label}' chega no payload do RD`}
                              >
                                <input
                                  className="w-full h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-primary/40"
                                  placeholder="Valor no RD"
                                  value={
                                    Object.entries(mapping.valueMap || {}).find(
                                      ([, value]) => value === option.id,
                                    )?.[0] || ""
                                  }
                                  onChange={(e) => {
                                    const valueMap = Object.fromEntries(
                                      Object.entries(mapping.valueMap || {}).filter(
                                        ([, value]) => value !== option.id,
                                      ),
                                    );
                                    if (e.target.value) valueMap[e.target.value] = option.id;
                                    changeMapping(index, { valueMap });
                                  }}
                                />
                              </SystemTooltip>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </motion.div>

        {/* 5. CARD: SIMULADOR INTERATIVO & VALIDAÇÃO DE PAYLOAD */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.2 }}
          className="rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-soft space-y-4 min-w-0 max-w-full"
        >
          <div
            className="flex items-center justify-between cursor-pointer select-none"
            onClick={() => setSimulatorOpen(!simulatorOpen)}
          >
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Play className="h-4 w-4" />
              </div>
              <div>
                <h4 className="text-sm font-extrabold text-foreground">
                  4. Simulador e Validador de Integração
                </h4>
                <p className="text-xs text-muted-foreground">
                  Cole um exemplo de JSON recebido do RD Station para testar os mapeamentos sem
                  alterar dados reais.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-muted-foreground">
                {simulatorOpen ? "Recolher" : "Expandir"}
              </span>
              <div className="p-1 rounded-lg hover:bg-muted text-muted-foreground transition">
                {simulatorOpen ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </div>
            </div>
          </div>

          <AnimatePresence>
            {simulatorOpen && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.22 }}
                className="space-y-4 pt-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <SystemTooltip content="Carrega o formato padrão do webhook enviado pelo RD Station">
                      <button
                        type="button"
                        className="text-xs font-semibold text-muted-foreground hover:text-foreground px-2.5 py-1 rounded-xl bg-muted/40 border border-border transition-all cursor-pointer"
                        onClick={() => {
                          setPayload(sample);
                          setPreview(null);
                          toast.info("JSON padrão restaurado.");
                        }}
                      >
                        Restaurar Modelo Padrão
                      </button>
                    </SystemTooltip>

                    <SystemTooltip content="Atualiza o campo last_conversion.created_at para o momento atual">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground px-2.5 py-1 rounded-xl bg-muted/40 border border-border transition-all cursor-pointer"
                        onClick={updateSimulationTimestamp}
                      >
                        <Clock className="h-3 w-3 text-primary" />
                        Atualizar Data/Hora para Agora
                      </button>
                    </SystemTooltip>
                  </div>

                  <SystemTooltip content="Executa o motor de mapeamento sem gravar nada no banco de dados">
                    <button
                      type="button"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-primary text-primary-foreground px-3.5 py-1.5 text-xs font-bold shadow-soft transition-all hover:opacity-90 active:scale-[0.98] cursor-pointer disabled:opacity-50"
                      onClick={() => perform("preview")}
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      Simular Importação
                    </button>
                  </SystemTooltip>
                </div>

                <div className="relative">
                  <textarea
                    aria-label="Exemplo de dados do RD Marketing"
                    className="w-full h-52 rounded-2xl border border-border bg-muted/30 p-3.5 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all resize-y"
                    value={payload}
                    onChange={(e) => {
                      setPayload(e.target.value);
                      setPreview(null);
                    }}
                  />
                </div>

                {/* RESULTADOS DA SIMULAÇÃO */}
                {preview !== null && (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="space-y-3 pt-2 border-t border-border"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        Resultado da Prévia ({preview.length} lead(s) processado(s)):
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        Nenhum registro real foi gravado.
                      </span>
                    </div>

                    {preview.map((result, leadIndex) => (
                      <div key={leadIndex} className="grid gap-3 md:grid-cols-3">
                        {(["contact", "company", "deal"] as const).map((entity) => (
                          <div
                            key={entity}
                            className="rounded-2xl bg-card border border-border/80 p-3.5 shadow-2xs space-y-2"
                          >
                            <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
                              <h5 className="font-extrabold text-xs text-foreground flex items-center gap-1.5">
                                {entity === "contact" ? (
                                  <>
                                    <User className="h-3.5 w-3.5 text-primary" />
                                    Contato
                                  </>
                                ) : entity === "company" ? (
                                  <>
                                    <Target className="h-3.5 w-3.5 text-primary" />
                                    Empresa
                                  </>
                                ) : (
                                  <>
                                    <Layers className="h-3.5 w-3.5 text-primary" />
                                    Negociação
                                  </>
                                )}
                              </h5>
                              <Badge variant="outline" className="text-[10px]">
                                Lead {leadIndex + 1}
                              </Badge>
                            </div>

                            <dl className="space-y-1.5 text-xs">
                              {Object.entries(result[entity])
                                .flatMap(([field, value]) =>
                                  field === "customFields"
                                    ? Object.entries(value as Record<string, unknown>).map(
                                        ([key, customValue]) => [
                                          options.fields[entity].find(
                                            (definition) => definition.id === key,
                                          )?.name || key,
                                          customValue,
                                        ],
                                      )
                                    : [
                                        [
                                          standardTargets[
                                            `${entity}.${field}` as keyof typeof standardTargets
                                          ]?.split(" · ")[1] || field,
                                          value,
                                        ],
                                      ],
                                )
                                .filter(
                                  ([, value]) =>
                                    value !== "" && value !== null && value !== undefined,
                                )
                                .map(([label, value], idx) => (
                                  <div
                                    key={idx}
                                    className="flex flex-col bg-muted/20 p-1.5 rounded-lg border border-border/50"
                                  >
                                    <dt className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                      {String(label)}
                                    </dt>
                                    <dd className="mt-0.5 font-medium text-foreground break-words text-xs">
                                      {Array.isArray(value) ? value.join(", ") : String(value)}
                                    </dd>
                                  </div>
                                ))}
                            </dl>
                          </div>
                        ))}
                      </div>
                    ))}
                  </motion.div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>

        {/* 6. BARRA DE AÇÕES INFERIOR */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 min-w-0">
          <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
            <SystemTooltip content="Salva todas as configurações de destino, atribuição e mapeamento deste fluxo">
              <button
                type="button"
                disabled={busy || !form.name.trim()}
                className="h-12 w-full sm:w-auto px-6 inline-flex items-center justify-center gap-2 rounded-2xl bg-primary text-primary-foreground text-xs font-extrabold shadow-soft transition-all hover:opacity-90 active:scale-[0.98] cursor-pointer disabled:opacity-50"
                onClick={() => perform("save")}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Salvar Configurações do Fluxo
              </button>
            </SystemTooltip>

            {id && (
              <SystemTooltip content="Gera uma nova chave de segurança para este fluxo, invalidando o link de webhook antigo">
                <button
                  type="button"
                  disabled={busy}
                  className="h-12 w-full sm:w-auto px-5 inline-flex items-center justify-center gap-2 rounded-2xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold transition-all cursor-pointer disabled:opacity-50 shadow-2xs"
                  onClick={() => {
                    if (
                      confirm(
                        "Deseja gerar uma nova URL? O webhook anterior configurado no RD Station deixará de funcionar imediatamente.",
                      )
                    ) {
                      perform("rotate");
                    }
                  }}
                >
                  <RefreshCw className="h-4 w-4 text-muted-foreground" />
                  Gerar Nova URL de Segurança
                </button>
              </SystemTooltip>
            )}
          </div>
        </div>
      </fieldset>

      {id && (
        <div className="w-full min-w-0 max-w-full [&_section]:min-w-0 [&_section]:max-w-full [&_section]:overflow-hidden [&_section]:p-4 sm:[&_section]:p-6 [&_section>div]:min-w-0 [&_section>div]:max-w-full [&_.overflow-x-auto]:w-full [&_.overflow-x-auto]:max-w-full [&_.overflow-x-auto]:min-w-0 [&_table]:min-w-[420px]">
          <RdMarketingDiagnostics tenant={tenant} flowId={id} />
        </div>
      )}

      {/* 7.2. CARD: TEMPLATES AGENDADOS (AGUARDANDO JANELA DE RESPOSTA DO CLIENTE) */}
      {scheduledTemplateDispatches.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.18 }}
          className="rounded-3xl border border-sky-500/30 bg-sky-500/5 p-4 sm:p-6 shadow-soft space-y-4 min-w-0 max-w-full"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-500/20 pb-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
                <Timer className="h-4 w-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-extrabold text-foreground">
                    Templates Agendados (Aguardando Mensagem do Cliente)
                  </h4>
                  <Badge
                    variant="secondary"
                    className="text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/25"
                  >
                    {scheduledTemplateDispatches.length} na fila
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Se o cliente enviar mensagem no WhatsApp antes do horário previsto, o disparo é
                  cancelado automaticamente.
                </p>
              </div>
            </div>

            <SystemTooltip content="Atualizar fila de templates agendados">
              <button
                type="button"
                disabled={busy || refreshingLogs}
                onClick={handleRefreshLogs}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-foreground bg-background/80 hover:bg-muted border border-border px-3 py-1.5 rounded-xl transition-all cursor-pointer"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5 text-sky-500", refreshingLogs && "animate-spin")}
                />
                Atualizar
              </button>
            </SystemTooltip>
          </div>

          <div className="space-y-2">
            {scheduledTemplateDispatches.map((item) => {
              const isActing = actingScheduleId === item.id;
              const isProcessing = item.status === "processing";
              const scheduledMs = new Date(item.scheduledFor).getTime();
              const remainingSec = Math.max(0, Math.ceil((scheduledMs - nowTick) / 1000));
              const remainingLabel = isProcessing
                ? "Enviando..."
                : remainingSec <= 0
                  ? "Disparando em instantes"
                  : remainingSec < 60
                    ? `em ${remainingSec}s`
                    : `em ${Math.ceil(remainingSec / 60)} min`;
              const scheduledTimeShort = formatFullDate(item.scheduledFor).split(" ")[1] || "";

              return (
                <div
                  key={item.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-2xl border border-border bg-card/85 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-foreground">{item.contactName}</span>
                      {item.contactPhone && (
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {item.contactPhone}
                        </Badge>
                      )}
                      <Badge
                        variant="secondary"
                        className="text-[10px] font-bold bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/20"
                      >
                        <Clock className="h-2.5 w-2.5 mr-1" />
                        {remainingLabel}
                        {scheduledTimeShort ? ` · previsto ${scheduledTimeShort.slice(0, 5)}` : ""}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Fluxo: <span className="font-semibold text-foreground">{item.flowName}</span>{" "}
                      · Template:{" "}
                      <span className="font-semibold text-sky-600 dark:text-sky-400">
                        {item.templateName || item.whatsappTemplateId}
                      </span>{" "}
                      · Atraso: {item.delayMinutes} min
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <SystemTooltip content={`Abrir negociação ${item.dealTitle || item.dealId} no CRM`}>
                      <a
                        href={`/crm/deals/${item.dealId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-xl border border-border bg-muted/50 hover:bg-muted px-2.5 py-1.5 text-[11px] font-bold text-foreground"
                      >
                        Card
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </SystemTooltip>
                    <SystemTooltip content="Disparar este template agora sem aguardar o restante do atraso">
                      <button
                        type="button"
                        disabled={isActing || isProcessing || busy}
                        onClick={() => handleSendScheduledTemplateNow(item.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground px-3 py-1.5 text-[11px] font-bold transition-all cursor-pointer disabled:opacity-50"
                      >
                        {isActing ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Send className="h-3 w-3" />
                        )}
                        Enviar agora
                      </button>
                    </SystemTooltip>
                    <SystemTooltip content="Cancelar este envio agendado (o template não será enviado)">
                      <button
                        type="button"
                        disabled={isActing || isProcessing || busy}
                        onClick={() => handleCancelScheduledTemplate(item.id)}
                        className="inline-flex items-center gap-1 rounded-xl border border-border bg-background hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30 px-2.5 py-1.5 text-[11px] font-bold text-muted-foreground transition-all cursor-pointer disabled:opacity-50"
                      >
                        <Ban className="h-3 w-3" />
                        Cancelar
                      </button>
                    </SystemTooltip>
                  </div>
                </div>
              );
            })}
          </div>
        </motion.div>
      )}

      {/* 7.5. CARD: SAÚDE DOS TEMPLATES META & LEADS SEM DISPARO EM CONTATAR */}
      {(staleFlowTemplates.length > 0 || pendingTemplateDispatches.length > 0) && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.2 }}
          className="rounded-3xl border border-amber-500/30 bg-amber-500/5 p-4 sm:p-6 shadow-soft space-y-5 min-w-0 max-w-full"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/20 pb-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div>
                <h4 className="text-sm font-extrabold text-foreground">
                  Recuperação de Templates WhatsApp & Leads em CONTATAR
                </h4>
                <p className="text-xs text-muted-foreground">
                  Corrija fluxos com template antigo/excluído na Meta e reenvie as mensagens automáticas pendentes movendo os cards para CONTATANDO.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {staleFlowTemplates.some((f) => f.suggestedTemplate) && (
                <SystemTooltip content="Atualiza automaticamente todos os fluxos cujo template antigo possui substituto aprovado com o mesmo nome na Meta">
                  <button
                    type="button"
                    disabled={repairingTemplates || dispatchingAll}
                    onClick={() => handleRepairTemplates()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white px-3.5 py-2 text-xs font-bold transition-all cursor-pointer disabled:opacity-60"
                  >
                    {repairingTemplates ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wrench className="h-3.5 w-3.5" />
                    )}
                    Auto-corrigir fluxos (
                    {staleFlowTemplates.filter((f) => f.suggestedTemplate).length})
                  </button>
                </SystemTooltip>
              )}

              {pendingTemplateDispatches.some((item) => item.resolvedTemplateId) && (
                <SystemTooltip content="Envia o template oficial aprovado pela Meta para todos os leads prontos abaixo e move cada card automaticamente de CONTATAR para CONTATANDO">
                  <button
                    type="button"
                    disabled={dispatchingAll || Boolean(dispatchingDealId) || repairingTemplates}
                    onClick={() =>
                      handleDispatchPendingTemplates(
                        pendingTemplateDispatches
                          .filter((item) => Boolean(item.resolvedTemplateId))
                          .map((item) => item.dealId),
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 text-xs font-bold transition-all cursor-pointer disabled:opacity-60"
                  >
                    {dispatchingAll ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    Enviar para todos (
                    {pendingTemplateDispatches.filter((item) => Boolean(item.resolvedTemplateId)).length}
                    ) e mover p/ CONTATANDO
                  </button>
                </SystemTooltip>
              )}
            </div>
          </div>

          {staleFlowTemplates.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-foreground">
                Fluxos com template inexistente ou não aprovado na Meta ({staleFlowTemplates.length})
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {staleFlowTemplates.map((stale) => (
                  <div
                    key={stale.flowId}
                    className="flex items-center justify-between gap-2 rounded-2xl border border-amber-500/25 bg-card/80 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-bold text-foreground truncate">{stale.flowName}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        ID antigo: <span className="font-mono">{stale.configuredTemplateId}</span>
                        {stale.staleTemplateName ? ` (${stale.staleTemplateName})` : ""}
                      </p>
                      {stale.suggestedTemplate ? (
                        <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                          Substituto aprovado: {stale.suggestedTemplate.name}
                        </p>
                      ) : (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400">
                          Selecione um template aprovado manualmente neste fluxo.
                        </p>
                      )}
                    </div>
                    <SystemTooltip content="Abrir este fluxo no formulário acima para escolher um template aprovado">
                      <button
                        type="button"
                        onClick={() => {
                          const target = flows.find((f) => f.id === stale.flowId);
                          if (target) {
                            setId(target.id);
                            setForm(structuredClone(target.settings));
                            setUrl(target.webhookUrl || "");
                            rememberRdMarketingFlow(tenant, target.id);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }
                        }}
                        className="shrink-0 rounded-xl border border-border bg-muted/60 hover:bg-muted px-2.5 py-1.5 text-[11px] font-bold text-foreground cursor-pointer transition-all"
                      >
                        Editar fluxo
                      </button>
                    </SystemTooltip>
                  </div>
                ))}
              </div>
            </div>
          )}

          {pendingTemplateDispatches.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-foreground">
                Leads em CONTATAR aguardando envio do template ({pendingTemplateDispatches.length})
              </p>
              <div className="space-y-2">
                {pendingTemplateDispatches.map((item) => {
                  const isSending = dispatchingDealId === item.dealId;
                  const canSend = Boolean(item.resolvedTemplateId);
                  return (
                    <div
                      key={item.dealId}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-2xl border border-border bg-card/80 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-foreground">{item.contactName}</span>
                          <Badge variant="outline" className="text-[10px] font-mono">
                            {item.contactPhone}
                          </Badge>
                          <Badge
                            variant="secondary"
                            className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20"
                          >
                            {item.stageName}
                          </Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          Fluxo: <span className="font-semibold text-foreground">{item.flowName}</span> ·{" "}
                          {canSend ? (
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                              Template pronto: {item.resolvedTemplateName}
                            </span>
                          ) : (
                            <span className="text-destructive font-semibold">
                              Atualize o template do fluxo antes de enviar
                            </span>
                          )}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <SystemTooltip content={`Abrir card ${item.dealTitle} no CRM`}>
                          <a
                            href={`/crm/deals/${item.dealId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-xl border border-border bg-muted/50 hover:bg-muted px-2.5 py-1.5 text-[11px] font-bold text-foreground"
                          >
                            Card
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </SystemTooltip>
                        <SystemTooltip
                          content={
                            canSend
                              ? `Enviar template '${item.resolvedTemplateName}' via WhatsApp oficial e mover card para CONTATANDO`
                              : "Defina um template aprovado neste fluxo para habilitar o disparo"
                          }
                        >
                          <button
                            type="button"
                            disabled={!canSend || isSending || dispatchingAll}
                            onClick={() => handleDispatchPendingTemplates([item.dealId])}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground px-3 py-1.5 text-[11px] font-bold transition-all cursor-pointer disabled:opacity-50"
                          >
                            {isSending ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Send className="h-3 w-3" />
                            )}
                            Enviar e mover
                          </button>
                        </SystemTooltip>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </motion.div>
      )}

      {/* 8. CARD: HISTÓRICO DE EVENTOS E RECEBIMENTOS (LOGS) */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.25 }}
        className="rounded-3xl border border-border bg-card p-4 sm:p-6 shadow-soft space-y-4 min-w-0 max-w-full"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Clock className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-extrabold text-foreground">
                Últimos Recebimentos de Webhook
              </h4>
              <p className="text-xs text-muted-foreground">
                Auditoria em tempo real das notificações recebidas da RD Station para este tenant.
              </p>
            </div>
          </div>

          <SystemTooltip content="Recarregar eventos de webhook recentes">
            <button
              type="button"
              disabled={busy || refreshingLogs}
              className="inline-flex min-h-9 items-center gap-1.5 text-xs font-bold text-foreground bg-muted/60 hover:bg-muted border border-border px-3.5 py-1.5 rounded-xl transition-all cursor-pointer shrink-0"
              onClick={handleRefreshLogs}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5 text-primary", refreshingLogs && "animate-spin")}
              />
              Atualizar
            </button>
          </SystemTooltip>
        </div>

        {events.some((event) => event.status !== "processed") && (
          <div className="space-y-2 mb-4">
            <h5 className="text-sm font-semibold">Recebimentos pendentes e falhas</h5>
            {events
              .filter((event) => event.status !== "processed")
              .map((event) => (
                <div key={event.id} className="rounded-xl border p-3 text-xs space-y-2">
                  <p>
                    {flows.find((flow) => flow.id === event.flowId)?.settings.name || "Fluxo"} ·{" "}
                    {event.status === "error" ? "Requer revisão" : "Aguardando processamento"} ·{" "}
                    {event.attempts} tentativa(s)
                  </p>
                  {event.errorMessage && <p>{event.errorMessage}</p>}
                  {event.outcomes
                    .filter((item) => item.error)
                    .map((item) => (
                      <p key={item.index}>
                        Item {item.index + 1}: {item.error}
                      </p>
                    ))}
                  {event.status === "error" && (
                    <button
                      type="button"
                      disabled={busy}
                      className="underline"
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const response = await fetch("/api/settings/rd-marketing", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "replay",
                              eventId: event.id,
                              useCurrentSettings: true,
                            }),
                          });
                          const data = await response.json();
                          if (!response.ok) throw new Error(data.error);
                          toast.success(
                            "Reprocessamento programado com a configuração atual do fluxo.",
                          );
                          await load();
                        } catch (error) {
                          toast.error(
                            error instanceof Error ? error.message : "Falha ao reprocessar.",
                          );
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Reprocessar com a configuração atual
                    </button>
                  )}
                </div>
              ))}
          </div>
        )}
        {!logs.length ? (
          <div className="flex flex-col items-center justify-center p-8 bg-muted/20 border border-border/80 rounded-2xl text-center">
            <Clock className="h-8 w-8 text-muted-foreground/50 mb-2" />
            <p className="text-xs font-semibold text-muted-foreground">
              Nenhum recebimento registrado recentemente.
            </p>
            <p className="text-[11px] text-muted-foreground/80 mt-0.5">
              Quando o RD Station disparar o webhook deste fluxo, os eventos aparecerão listados
              aqui.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {logs.map((log) => {
              const flowName =
                flows.find((f) => f.id === log.flowId)?.settings.name || "Fluxo Geral";
              const isSuccess = log.status === "created";
              const isDuplicate = log.status === "duplicate";
              const isWarning = log.status === "warning";
              const isQueued = log.status === "queued";
              const isScheduled = log.status === "scheduled";
              const isCancelled = log.status === "cancelled";

              return (
                <div
                  key={log.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-border bg-card/60 p-3.5 hover:bg-card transition-all shadow-2xs"
                >
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5">
                      {isSuccess ? (
                        <CheckCircle className="h-4 w-4 text-emerald-500" />
                      ) : isScheduled ? (
                        <Timer className="h-4 w-4 text-sky-500" />
                      ) : isCancelled ? (
                        <Ban className="h-4 w-4 text-muted-foreground" />
                      ) : isDuplicate || isWarning ? (
                        <AlertTriangle className="h-4 w-4 text-amber-500" />
                      ) : isQueued ? (
                        <RefreshCw className="h-4 w-4 text-sky-500" />
                      ) : (
                        <XCircle className="h-4 w-4 text-destructive" />
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={
                            isSuccess
                              ? "default"
                              : isDuplicate || isWarning || isQueued || isScheduled || isCancelled
                                ? "secondary"
                                : "destructive"
                          }
                          className={cn(
                            "text-[10px] font-bold",
                            isSuccess
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                              : isScheduled || isQueued
                                ? "bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20"
                                : isCancelled
                                  ? "bg-muted text-muted-foreground border border-border"
                                  : isDuplicate || isWarning
                                    ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                                    : "bg-destructive/10 text-destructive border border-destructive/20",
                          )}
                        >
                          {isSuccess
                            ? "Card / Template OK"
                            : isScheduled
                              ? "Template Agendado"
                              : isCancelled
                                ? "Template Cancelado"
                                : isDuplicate
                                  ? "Reenvio Ignorado"
                                  : isWarning
                                    ? "Aviso de Template"
                                    : isQueued
                                      ? "Reprocessamento Solicitado"
                                      : "Falha de Processamento"}
                        </Badge>
                        <span className="text-xs font-bold text-foreground">{flowName}</span>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">{log.message}</p>
                    </div>
                  </div>

                  {/* Informações de Data / Hora com Tooltip do Sistema */}
                  <div className="flex flex-wrap items-center justify-end gap-3 min-w-0 self-end sm:self-center">
                    {log.dealId && (
                      <SystemTooltip content={`Ver negociação ${log.dealId} no CRM`}>
                        <a
                          href={`/crm/deals/${log.dealId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline bg-primary/10 border border-primary/20 px-2 py-0.5 rounded-lg"
                        >
                          Card #{log.dealId}
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </SystemTooltip>
                    )}

                    <SystemTooltip
                      content={
                        <div className="flex flex-col gap-0.5 text-xs">
                          <div className="flex items-center gap-1.5 font-bold">
                            <Calendar className="h-3 w-3 text-primary" />
                            <span>{formatFullDate(log.createdAt)}</span>
                          </div>
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <Clock className="h-3 w-3" />
                            <span>{formatRelativeTime(log.createdAt)}</span>
                          </div>
                        </div>
                      }
                    >
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground bg-muted/40 border border-border px-2.5 py-1 rounded-xl cursor-default">
                        <Clock className="h-3 w-3 text-primary" />
                        <span>{formatFullDate(log.createdAt).split(" ")[0]}</span>
                        <span className="font-mono">
                          {formatFullDate(log.createdAt).split(" ")[1]}
                        </span>
                      </div>
                    </SystemTooltip>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </motion.div>
    </motion.section>
  );
}
