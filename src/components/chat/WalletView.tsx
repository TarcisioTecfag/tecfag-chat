import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, SystemTooltip } from "@/components/ui/tooltip";
import React, { useState, useRef, useEffect } from "react";
import { useChat } from "@/hooks/useChatState";
import { usePermissions } from "@/hooks/usePermissions";
import { useTabNavigation } from "@/hooks/useTabNavigation";
import { WhatsappLogo, InstagramLogo, MessengerLogo } from "./ChatList";
import {
  formatPhoneNumber,
  formatCPF,
  formatCNPJ,
  resolveTemplateVariables,
  formatQuickShortcut,
  matchesQuickResponseSearch,
} from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import {
  Search,
  Plus,
  User,
  Globe,
  Phone,
  Mail,
  Building,
  Tag,
  MessageSquare,
  Edit2,
  Trash2,
  X,
  PlusCircle,
  Briefcase,
  LayoutTemplate,
  Check,
  ChevronRight,
  ExternalLink,
  UserMinus,
  Shield,
  Bot,
  AlertTriangle,
  Clock,
} from "lucide-react";
import { Conversation, OperatorTemplate, QuickResponse } from "@/lib/mockData";
import { toast } from "sonner";
import { getAiPersona } from "@/lib/ai-persona";
import { AiAvatar } from "@/components/ui/AiAvatar";

import {
  buildAppRoutePath,
  buildChatRoutePath,
  getInitialTabFromUrl,
  useSyncModuleTabWithUrl,
} from "@/lib/app-routes";
import { AppNavLink, MotionAppNavLink } from "@/components/ui/AppNavLink";

const WALLET_TABS = ["wallet", "templates"] as const;

export function WalletView() {
  const {
    tenant,
    conversations,
    operators,
    currentOperatorId,
    operatorProfile,
    templates,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    quickResponses,
    createQuickResponse,
    updateQuickResponse,
    deleteQuickResponse,
    updateContactWallet,
    setSelectedChatId,
    setActiveView,
    setActiveQueue,
  } = useChat();
  const { canManageGlobalTemplates } = usePermissions();

  const aiPersona = getAiPersona(tenant || "valem");

  const [activeTab, setActiveTab] = useState<"wallet" | "templates">(() =>
    getInitialTabFromUrl("wallet", "wallet", WALLET_TABS),
  );
  const [templateScopeFilter, setTemplateScopeFilter] = useState<"all" | "personal" | "global">("all");

  useTabNavigation({
    tabs: WALLET_TABS,
    activeTab,
    onChange: setActiveTab,
  });

  useSyncModuleTabWithUrl({
    viewId: "wallet",
    activeTab,
    setActiveTab,
    allowedTabs: WALLET_TABS,
  });

  // KPI de inatividade — busca do servidor isolado para o operador logado (apenas para a aba carteira)
  const [inactivityKpi, setInactivityKpi] = useState<{ over50Count: number; over60Count: number } | null>(null);
  const [search, setSearch] = useState("");
  
  // Custom Modals
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");
  const [modalScope, setModalScope] = useState<"personal" | "global">("personal");
  const [editingTemplate, setEditingTemplate] = useState<OperatorTemplate | null>(null);
  const [editingGlobalQr, setEditingGlobalQr] = useState<QuickResponse | null>(null);
  const [templateForm, setTemplateForm] = useState({
    title: "",
    description: "",
    text: "",
  });

  const [confirmRemoveClient, setConfirmRemoveClient] = useState<Conversation | null>(null);
  const [confirmDeleteTemplateId, setConfirmDeleteTemplateId] = useState<string | null>(null);
  const [confirmDeleteScope, setConfirmDeleteScope] = useState<"personal" | "global">("personal");
  useTrainingSurface("wallet", (step) => {
    const templateStep = step.id.startsWith("wallet.template");
    setActiveTab(templateStep ? "templates" : "wallet");
    const editor = ["wallet.template-edit", "wallet.template-vars"].includes(step.id);
    setShowModal(editor);
    if (editor && templates[0]) {
      setModalMode("edit");
      setModalScope("personal");
      setEditingTemplate(templates[0]);
      setTemplateForm({ title: templates[0].title, description: "", text: templates[0].text });
    }
    setConfirmRemoveClient(step.id === "wallet.remove" ? conversations.find((c) => c.id.startsWith("demo:")) || null : null);
    setConfirmDeleteTemplateId(step.id === "wallet.template-delete" ? templates[0]?.id || null : null);
    return !templateStep || templates.length > 0;
  });

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleInsertTag = (tag: string) => {
    const textarea = textareaRef.current;
    if (!textarea) {
      setTemplateForm((prev) => ({ ...prev, text: `${prev.text}${tag}` }));
      return;
    }

    const start = textarea.selectionStart ?? templateForm.text.length;
    const end = textarea.selectionEnd ?? templateForm.text.length;
    const currentText = templateForm.text;

    const newText = currentText.substring(0, start) + tag + currentText.substring(end);
    setTemplateForm({ ...templateForm, text: newText });

    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + tag.length, start + tag.length);
    }, 50);
  };

  const isAiContactRow = (c: Conversation) =>
    c.id === "valentina" ||
    c.id === "fagner" ||
    c.contactId === "valentina" ||
    c.contactId === "fagner" ||
    c.phone === "IA";

  // Filter clients in the wallet (walletOperatorId === currentOperatorId), excluding internal AI channel
  const walletClients = conversations.filter((c) => {
    const isInWallet = c.walletOperatorId === currentOperatorId && !isAiContactRow(c);
    if (!isInWallet) return false;

    if (search.trim() !== "") {
      const q = search.toLowerCase();
      const matchName = c.name.toLowerCase().includes(q);
      const matchPhone = c.phone?.toLowerCase().includes(q) || false;
      const matchEmail = c.email?.toLowerCase().includes(q) || false;
      const matchCnpj = c.cnpj?.toLowerCase().includes(q) || false;
      const matchCpf = c.cpf?.toLowerCase().includes(q) || false;
      return matchName || matchPhone || matchEmail || matchCnpj || matchCpf;
    }
    return true;
  });

  const realWalletClients = conversations.filter(
    (c) => c.walletOperatorId === currentOperatorId && !isAiContactRow(c)
  );

  useEffect(() => {
    if (activeTab !== "wallet" || !tenant || !currentOperatorId) return;
    const params = new URLSearchParams({
      tenantId: tenant,
      operatorId: currentOperatorId,
    });
    fetch(`/api/contacts/check-inactivity?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.over50Count === "number" && typeof data.over60Count === "number") {
          setInactivityKpi({ over50Count: data.over50Count, over60Count: data.over60Count });
        }
      })
      .catch(() => {}); // silencia erros de rede — KPI é informativo
  }, [activeTab, tenant, currentOperatorId, realWalletClients.length]);

  // Filter templates of the operator and global quick responses
  const filteredTemplates =
    templateScopeFilter === "global"
      ? []
      : templates.filter((tpl) => matchesQuickResponseSearch(tpl.title, tpl.text, search));

  const filteredGlobalQrs =
    templateScopeFilter === "personal"
      ? []
      : (quickResponses || []).filter((qr) =>
          matchesQuickResponseSearch(`${qr.shortcut} ${qr.description || ""}`, qr.text, search)
        );

  // Stats (apenas clientes reais da carteira, sem contar o contato fixo da IA)
  const activeAttendancesCount = realWalletClients.filter(
    (c) => c.queue === "meus" && c.operatorId === currentOperatorId
  ).length;

  const handleOpenCreateModal = () => {
    setModalMode("create");
    setModalScope("personal");
    setEditingTemplate(null);
    setEditingGlobalQr(null);
    setTemplateForm({ title: "", description: "", text: "" });
    setShowModal(true);
  };

  const handleOpenEditModal = (tpl: OperatorTemplate) => {
    setModalMode("edit");
    setModalScope("personal");
    setEditingTemplate(tpl);
    setEditingGlobalQr(null);
    setTemplateForm({ title: tpl.title, description: "", text: tpl.text });
    setShowModal(true);
  };

  const handleOpenEditGlobalModal = (qr: QuickResponse) => {
    setModalMode("edit");
    setModalScope("global");
    setEditingGlobalQr(qr);
    setEditingTemplate(null);
    setTemplateForm({
      title: qr.shortcut,
      description: qr.description || "",
      text: qr.text,
    });
    setShowModal(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawTitle = templateForm.title.trim();
    const rawText = templateForm.text.trim();
    if (!rawTitle || !rawText) return;

    if (modalScope === "global" && canManageGlobalTemplates) {
      const formattedShortcut = rawTitle.startsWith("/") ? rawTitle : `/${rawTitle}`;
      if (modalMode === "create") {
        await createQuickResponse({
          shortcut: formattedShortcut,
          text: rawText,
          description: templateForm.description.trim() || undefined,
        });
      } else if (modalMode === "edit" && editingGlobalQr?.id) {
        await updateQuickResponse(editingGlobalQr.id, {
          shortcut: formattedShortcut,
          text: rawText,
          description: templateForm.description.trim() || undefined,
        });
      }
    } else {
      if (modalMode === "create") {
        await createTemplate(rawTitle, rawText);
      } else if (modalMode === "edit" && editingTemplate) {
        await updateTemplate(editingTemplate.id, rawTitle, rawText);
      }
    }

    setShowModal(false);
  };

  const getAttendanceStatus = (c: Conversation) => {
    if (c.queue === "finalizados") {
      return { text: "Sem atendimento ativo", color: "text-muted-foreground bg-muted/50 border-muted-foreground/20" };
    }
    if (c.queue === "fila") {
      return { text: "Aguardando na fila", color: "text-amber-500 bg-amber-500/10 border-amber-500/20" };
    }
    if (c.queue === "meus") {
      if (c.operatorId === currentOperatorId) {
        return { text: "Atendimento com você", color: "text-primary bg-primary-soft border-primary/20" };
      } else {
        const op = operators.find((o) => o.id === c.operatorId);
        return { text: `Atendimento com ${op?.name ?? "outro"}`, color: "text-amber-500 bg-amber-500/10 border-amber-500/20" };
      }
    }
    return { text: "Em automação", color: "text-blue-500 bg-blue-500/10 border-blue-500/20" };
  };

  const handleGoToChat = (c: Conversation) => {
    setSelectedChatId(c.id);
    setActiveView("chat");
    if (c.queue === "meus" && c.operatorId === currentOperatorId) {
      setActiveQueue("meus");
    } else if (c.queue === "fila") {
      setActiveQueue("fila");
    }
  };

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col gap-4 p-4 lg:p-6 overflow-hidden">
        {/* Header Banner */}
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between shrink-0">
          <div>
            <h1 className="text-xl font-bold text-foreground">Minha Carteira & Templates</h1>
            <p className="text-xs text-muted-foreground">
              Gerencie seus clientes vinculados e configure suas respostas rápidas personalizadas.
            </p>
          </div>

          {/* Tab Toggle */}
          <div className="flex items-center gap-1 rounded-2xl bg-muted/60 p-1 border border-border self-start sm:self-auto">
            <MotionAppNavLink
              href={buildAppRoutePath("wallet", { tabId: "wallet" })}
              whileTap={{ scale: 0.95 }}
              onNavigate={() => setActiveTab("wallet")}
              className={`flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === "wallet"
                  ? "bg-card text-foreground shadow-soft"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Briefcase className="h-4 w-4" />
              Clientes da Carteira
            </MotionAppNavLink>
            <MotionAppNavLink
              href={buildAppRoutePath("wallet", { tabId: "templates" })}
              data-tour="profile.personal-templates-tab"
              whileTap={{ scale: 0.95 }}
              onNavigate={() => setActiveTab("templates")}
              className={`flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === "templates"
                  ? "bg-card text-foreground shadow-soft"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <LayoutTemplate className="h-4 w-4" />
              Meus Templates
            </MotionAppNavLink>
          </div>
        </div>

        {/* Stats KPI Section (Visible in Wallet Tab) */}
        {activeTab === "wallet" && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 shrink-0">
            <div
              data-tour="wallet.summary-total"
              className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-soft text-primary border border-border">
                <Briefcase className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Clientes em Carteira
                </div>
                <div className="text-lg font-bold text-foreground">{realWalletClients.length}</div>
              </div>
            </div>

            <div
              data-tour="wallet.summary-active"
              className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-500 border border-border">
                <MessageSquare className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Atendimentos Ativos
                </div>
                <div className="text-lg font-bold text-foreground">{activeAttendancesCount}</div>
              </div>
            </div>

            <div
              data-tour="wallet.summary-waiting"
              className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/10 text-blue-500 border border-border">
                <LayoutTemplate className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  Meus Templates
                </div>
                <div className="text-lg font-bold text-foreground">{templates.length}</div>
              </div>
            </div>

            {/* KPI de Inatividade ≥50 dias — sempre visível */}
            <div data-tour="wallet.inactivity" className={`flex items-center gap-3 rounded-2xl border p-3.5 shadow-soft col-span-1 sm:col-span-3 transition-colors ${
              inactivityKpi === null
                ? "border-border bg-muted/30 animate-pulse"
                : inactivityKpi.over50Count > 0
                  ? "border-amber-500/30 bg-amber-500/5"
                  : "border-emerald-500/20 bg-emerald-500/5"
            }`}>
              <div className={`flex h-10 w-10 items-center justify-center rounded-xl border shrink-0 ${
                inactivityKpi === null
                  ? "bg-muted text-muted-foreground border-border"
                  : inactivityKpi.over50Count > 0
                    ? "bg-amber-500/15 text-amber-500 border-amber-500/20"
                    : "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
              }`}>
                <Clock className="h-5 w-5" />
              </div>
              <div className="flex-1 min-w-0">
                <div className={`text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 ${
                  inactivityKpi === null
                    ? "text-muted-foreground"
                    : inactivityKpi.over50Count > 0
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-600 dark:text-emerald-400"
                }`}>
                  {inactivityKpi === null ? (
                    <span>Carregando dados de inatividade...</span>
                  ) : inactivityKpi.over50Count > 0 ? (
                    <><AlertTriangle className="h-3 w-3" /> Clientes sem contato há mais de 50 dias</>
                  ) : (
                    <><Clock className="h-3 w-3" /> Inatividade da Carteira</>
                  )}
                </div>
                <div className="text-sm font-medium mt-0.5">
                  {inactivityKpi === null ? (
                    <span className="text-muted-foreground text-xs">Verificando...</span>
                  ) : inactivityKpi.over50Count > 0 ? (
                    <span className="text-amber-700 dark:text-amber-300">
                      <span className="text-lg font-bold">{inactivityKpi.over50Count}</span> cliente{inactivityKpi.over50Count !== 1 ? "s" : ""} em risco de inatividade
                      {inactivityKpi.over60Count > 0 && (
                        <span className="ml-2 text-[10px] font-semibold bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/20 rounded-full px-2 py-0.5">
                          {inactivityKpi.over60Count} acima de 60 dias → serão removidos da carteira automaticamente
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-1.5">
                      <Check className="h-3.5 w-3.5 shrink-0" />
                      <span>Todos os clientes da carteira estão ativos. Nenhum com +50 dias sem contato.</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Action Bar (Search & Create) */}
        <div className="flex items-center justify-between gap-3 shrink-0">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              placeholder={
                activeTab === "wallet"
                  ? "Buscar cliente por nome, telefone ou CNPJ/CPF..."
                  : "Buscar template por título ou conteúdo..."
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-2xl border border-border bg-muted/40 py-2.5 pl-10 pr-4 text-xs text-foreground placeholder:text-muted-foreground outline-none transition focus:border-primary focus:bg-card focus:shadow-soft"
            />
            {search && (
              <button
                onClick={() => setSearch("")}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {activeTab === "templates" && (
            <button
              onClick={handleOpenCreateModal}
              className="flex items-center gap-2 rounded-2xl bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground transition-all hover:opacity-95 active:scale-98 shadow-soft cursor-pointer"
            >
              <PlusCircle className="h-4 w-4" />
              Criar Template
            </button>
          )}
        </div>

        {/* Main Content Area */}
        <div className="flex-1 overflow-y-auto scrollbar-thin pr-1">
          <AnimatePresence mode="wait">
            {activeTab === "wallet" ? (
              <motion.div
                key="wallet-tab"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                className="h-full"
              >
                {walletClients.length > 0 ? (
                  <>
                    {/* Desktop Table View */}
                    <div className="hidden md:block overflow-x-auto rounded-2xl border border-border bg-card">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-line bg-muted/30 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                            <th className="p-4">Cliente</th>
                            <th className="p-4">Canais / Contato</th>
                            <th className="p-4">CPF / CNPJ</th>
                            <th className="p-4">Status de Atendimento</th>
                            <th className="p-4 text-right">Ação</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line text-xs">
                          {walletClients.map((c) => {
                            const statusInfo = getAttendanceStatus(c);
                            const isAiContact = c.id === "valentina" || c.id === "fagner" || c.contactId === "valentina" || c.contactId === "fagner" || c.name.toLowerCase().includes(aiPersona.name.toLowerCase()) || c.name.toLowerCase().includes("valentina") || c.name.toLowerCase().includes("fagner");
                            const initials = c.name
                              .split(" ")
                              .map((w) => w[0])
                              .join("")
                              .toUpperCase()
                              .substring(0, 2);

                            return (
                              <tr key={c.id} className="hover:bg-muted/20 transition-colors">
                                <td className="p-4">
                                  <div className="flex items-center gap-3">
                                    {isAiContact ? (
                                      <AiAvatar
                                        tenantId={tenant}
                                        className="h-9 w-9 rounded-xl border border-border"
                                      />
                                    ) : c.avatar ? (
                                      <img
                                        src={c.avatar}
                                        alt={c.name}
                                        className="h-9 w-9 rounded-xl object-cover border border-border"
                                      />
                                    ) : (
                                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-soft text-xs font-bold text-primary border border-border">
                                        {initials}
                                      </div>
                                    )}
                                    <div>
                                      <div className="font-semibold text-foreground flex items-center gap-1.5">
                                        {c.name}
                                        {isAiContact && (
                                          <span className="inline-flex items-center gap-1 bg-primary/15 text-primary text-[9px] font-black px-1.5 py-0.5 rounded-md border border-primary/20">
                                            <Bot className="h-2.5 w-2.5" /> IA
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[10px] text-muted-foreground flex items-center gap-1 mt-0.5">
                                        {c.channel === "whatsapp" && <WhatsappLogo className="h-3 w-3 inline text-emerald-500" />}
                                        {c.channel === "instagram" && <InstagramLogo className="h-3 w-3 inline text-pink-500" />}
                                        {c.channel === "messenger" && <MessengerLogo className="h-3 w-3 inline text-blue-500" />}
                                        <span className="capitalize">{c.channel}</span>
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="p-4">
                                  <div className="flex flex-col gap-0.5">
                                    {c.phone && (
                                      <span className="font-medium text-foreground flex items-center gap-1">
                                        <Phone className="h-3 w-3 text-muted-foreground" />
                                        {formatPhoneNumber(c.phone)}
                                      </span>
                                    )}
                                    {c.email && (
                                      <span className="text-muted-foreground flex items-center gap-1">
                                        <Mail className="h-3 w-3 text-muted-foreground" />
                                        {c.email}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="p-4">
                                  {c.cnpj ? (
                                    <span className="font-medium text-foreground flex items-center gap-1">
                                      <Building className="h-3.5 w-3.5 text-muted-foreground" />
                                      {formatCNPJ(c.cnpj)}
                                    </span>
                                  ) : c.cpf ? (
                                    <span className="font-medium text-foreground flex items-center gap-1">
                                      <User className="h-3.5 w-3.5 text-muted-foreground" />
                                      {formatCPF(c.cpf)}
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground italic">-</span>
                                  )}
                                </td>
                                <td className="p-4">
                                  <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold ${statusInfo.color}`}>
                                    {statusInfo.text}
                                  </span>
                                </td>
                                <td className="p-4 text-right">
                                  <div className="flex items-center justify-end gap-2">
                                    {!isAiContact && (
                                      <button
                                        onClick={() => setConfirmRemoveClient(c)}
                                        className="inline-flex items-center gap-1 rounded-xl bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300 px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer border border-red-200 dark:border-red-800"
                                      >
                                        <UserMinus className="h-3.5 w-3.5" />
                                        Remover
                                      </button>
                                    )}
                                    <AppNavLink
                                      href={buildChatRoutePath(c.id)}
                                      onNavigate={() => handleGoToChat(c)}
                                      className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition hover:opacity-90 shadow-soft cursor-pointer"
                                    >
                                      <MessageSquare className="h-3.5 w-3.5" />
                                      Atendimento
                                    </AppNavLink>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Native Cards View */}
                    <div className="flex flex-col gap-3 md:hidden">
                      {walletClients.map((c) => {
                        const statusInfo = getAttendanceStatus(c);
                        const isAiContact = c.id === "valentina" || c.id === "fagner" || c.contactId === "valentina" || c.contactId === "fagner" || c.name.toLowerCase().includes(aiPersona.name.toLowerCase()) || c.name.toLowerCase().includes("valentina") || c.name.toLowerCase().includes("fagner");
                        const initials = c.name
                          .split(" ")
                          .map((w) => w[0])
                          .join("")
                          .toUpperCase()
                          .substring(0, 2);

                        return (
                          <div key={c.id} className="bg-card rounded-2xl p-4 border border-border shadow-soft flex flex-col gap-3">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-3">
                                {isAiContact ? (
                                  <AiAvatar
                                    tenantId={tenant}
                                    className="h-10 w-10 rounded-xl border border-border"
                                  />
                                ) : c.avatar ? (
                                  <img src={c.avatar} alt="" className="h-10 w-10 rounded-xl object-cover border border-border" />
                                ) : (
                                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-soft text-xs font-bold text-primary border border-border">
                                    {initials}
                                  </div>
                                )}
                                <div>
                                  <span className="font-bold text-sm text-foreground flex items-center gap-1.5">
                                    {c.name}
                                    {isAiContact && (
                                      <span className="inline-flex items-center gap-1 bg-primary/15 text-primary text-[9px] font-black px-1.5 py-0.5 rounded-md border border-primary/20">
                                        <Bot className="h-2.5 w-2.5" /> IA
                                      </span>
                                    )}
                                  </span>
                                  <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[9px] font-bold ${statusInfo.color}`}>
                                    {statusInfo.text}
                                  </span>
                                </div>
                              </div>

                              <span className="text-[10px] font-bold text-muted-foreground flex items-center gap-1 capitalize">
                                {c.channel === "whatsapp" && <WhatsappLogo className="h-3 w-3 text-emerald-500" />}
                                {c.channel}
                              </span>
                            </div>

                            <div className="bg-muted/40 rounded-xl p-3 text-xs space-y-1 border border-border/50">
                              {c.phone && (
                                <div className="flex items-center justify-between text-muted-foreground">
                                  <span className="flex items-center gap-1">
                                    <Phone className="h-3 w-3 text-primary" />
                                    <span className="font-semibold text-foreground">{formatPhoneNumber(c.phone)}</span>
                                  </span>
                                  {c.cnpj && <span className="font-mono text-[10px]">{formatCNPJ(c.cnpj)}</span>}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-2 pt-1 border-t border-border/60">
                              {!isAiContact && (
                                <button
                                  onClick={() => setConfirmRemoveClient(c)}
                                  className="flex-1 py-2 px-3 rounded-xl border border-red-200 text-red-600 bg-red-50 text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
                                >
                                  <UserMinus className="h-3.5 w-3.5" />
                                  <span>Remover</span>
                                </button>
                              )}
                              <AppNavLink
                                href={buildChatRoutePath(c.id)}
                                onNavigate={() => handleGoToChat(c)}
                                className="flex-1 py-2 px-3 rounded-xl bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center gap-1.5 shadow-soft hover:opacity-90 transition cursor-pointer"
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                                <span>Ir para Atendimento</span>
                              </AppNavLink>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card p-6 text-center">
                    <Briefcase className="h-10 w-10 text-muted-foreground/40 mb-3" />
                    <h3 className="text-sm font-semibold text-foreground">Sua carteira está vazia</h3>
                    <p className="text-xs text-muted-foreground max-w-sm mt-1">
                      Clientes serão vinculados automaticamente a você assim que você capturar ou iniciar um atendimento para eles.
                    </p>
                  </div>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="templates-tab"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                className="h-full space-y-4"
              >
                {/* Filtro de escopo sincronizado com Respostas Rápidas do Chat */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-2.5 shadow-2xs">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setTemplateScopeFilter("all")}
                      className={`px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                        templateScopeFilter === "all"
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "bg-muted/60 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      Todos ({templates.length + (quickResponses?.length || 0)})
                    </button>
                    <button
                      type="button"
                      onClick={() => setTemplateScopeFilter("personal")}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                        templateScopeFilter === "personal"
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "bg-muted/60 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <User className="h-3.5 w-3.5" />
                      <span>Meus Templates ({templates.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTemplateScopeFilter("global")}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold transition cursor-pointer ${
                        templateScopeFilter === "global"
                          ? "bg-primary text-primary-foreground shadow-2xs"
                          : "bg-muted/60 text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Globe className="h-3.5 w-3.5" />
                      <span>Globais da Equipe ({quickResponses?.length || 0})</span>
                    </button>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    Digite <strong className="font-mono text-primary">/atalho</strong> no Chat para usar qualquer template
                  </span>
                </div>

                {filteredTemplates.length > 0 || filteredGlobalQrs.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredTemplates.map((tpl) => {
                      const shortcutBadge = formatQuickShortcut(tpl.title);
                      const hasVars = /\{\{.*?\}\}|<<\s*[123]\s*>>/.test(tpl.text);
                      const previewText = hasVars
                        ? resolveTemplateVariables(tpl.text, {
                            clientName: "João Silva",
                            operatorName: operatorProfile.name || "Operador",
                            tenantId: tenant,
                          })
                        : null;
                      return (
                        <div
                          key={tpl.id}
                          className="group flex flex-col justify-between rounded-2xl border border-border bg-card p-4 shadow-soft transition-all hover:shadow-md hover:border-primary/30"
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="rounded-lg bg-primary/10 border border-primary/20 px-2 py-0.5 text-[11px] font-bold text-primary font-mono">
                                    {shortcutBadge}
                                  </span>
                                  <span className="inline-flex items-center gap-1 rounded-lg bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                                    <User className="h-3 w-3" />
                                    Individual
                                  </span>
                                </div>
                                <h3 className="font-bold text-sm text-foreground group-hover:text-primary transition-colors truncate">
                                  {tpl.title}
                                </h3>
                              </div>
                              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                                <SystemTooltip content="Editar Template">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditModal(tpl)}
                                    className="p-1 text-muted-foreground hover:text-foreground rounded-lg hover:bg-muted transition cursor-pointer"
                                  >
                                    <Edit2 className="h-3.5 w-3.5" />
                                  </button>
                                </SystemTooltip>
                                <SystemTooltip content="Excluir Template">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteScope("personal");
                                      setConfirmDeleteTemplateId(tpl.id);
                                    }}
                                    className="p-1 text-muted-foreground hover:text-red-500 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </SystemTooltip>
                              </div>
                            </div>

                            <p className="text-xs text-muted-foreground leading-relaxed line-clamp-4 bg-muted/30 p-3 rounded-xl border border-border/50 font-mono">
                              {tpl.text}
                            </p>

                            {previewText && (
                              <div className="rounded-xl bg-primary/5 border border-primary/15 px-3 py-2">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-primary mb-0.5">
                                  Prévia no envio:
                                </div>
                                <p className="text-[11px] text-foreground/90 leading-relaxed line-clamp-3">
                                  {previewText}
                                </p>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}

                    {filteredGlobalQrs.map((qr) => {
                      const shortcutBadge = qr.shortcut.startsWith("/") ? qr.shortcut : `/${qr.shortcut}`;
                      const hasVars = /\{\{.*?\}\}|<<\s*[123]\s*>>/.test(qr.text);
                      const previewText = hasVars
                        ? resolveTemplateVariables(qr.text, {
                            clientName: "João Silva",
                            operatorName: operatorProfile.name || "Operador",
                            tenantId: tenant,
                          })
                        : null;
                      return (
                        <div
                          key={qr.id || qr.shortcut}
                          className="group flex flex-col justify-between rounded-2xl border border-border bg-card p-4 shadow-soft transition-all hover:shadow-md hover:border-primary/30"
                        >
                          <div className="space-y-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="rounded-lg bg-primary/10 border border-primary/20 px-2 py-0.5 text-[11px] font-bold text-primary font-mono">
                                    {shortcutBadge}
                                  </span>
                                  <span className="inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                                    <Globe className="h-3 w-3" />
                                    Global
                                  </span>
                                </div>
                                {qr.description && (
                                  <h3 className="font-bold text-sm text-foreground group-hover:text-primary transition-colors truncate">
                                    {qr.description}
                                  </h3>
                                )}
                              </div>
                              {canManageGlobalTemplates && (
                                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                                  <SystemTooltip content="Editar Resposta Global">
                                    <button
                                      type="button"
                                      onClick={() => handleOpenEditGlobalModal(qr)}
                                      className="p-1 text-muted-foreground hover:text-foreground rounded-lg hover:bg-muted transition cursor-pointer"
                                    >
                                      <Edit2 className="h-3.5 w-3.5" />
                                    </button>
                                  </SystemTooltip>
                                  <SystemTooltip content="Excluir Resposta Global">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (qr.id) {
                                          setConfirmDeleteScope("global");
                                          setConfirmDeleteTemplateId(qr.id);
                                        }
                                      }}
                                      className="p-1 text-muted-foreground hover:text-red-500 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition cursor-pointer"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </SystemTooltip>
                                </div>
                              )}
                            </div>

                            <p className="text-xs text-muted-foreground leading-relaxed line-clamp-4 bg-muted/30 p-3 rounded-xl border border-border/50 font-mono">
                              {qr.text}
                            </p>

                            {previewText && (
                              <div className="rounded-xl bg-primary/5 border border-primary/15 px-3 py-2">
                                <div className="text-[10px] font-bold uppercase tracking-wider text-primary mb-0.5">
                                  Prévia no envio:
                                </div>
                                <p className="text-[11px] text-foreground/90 leading-relaxed line-clamp-3">
                                  {previewText}
                                </p>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card p-6 text-center">
                    <LayoutTemplate className="h-10 w-10 text-muted-foreground/40 mb-3" />
                    <h3 className="text-sm font-semibold text-foreground">Nenhum template encontrado</h3>
                    <p className="text-xs text-muted-foreground max-w-sm mt-1 mb-4">
                      Crie respostas rápidas para economizar tempo no atendimento do dia a dia.
                    </p>
                    <button
                      onClick={handleOpenCreateModal}
                      className="flex items-center gap-2 rounded-2xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-soft transition hover:opacity-95 cursor-pointer"
                    >
                      <PlusCircle className="h-4 w-4" />
                      Criar Meu Primeiro Template
                    </button>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* ── MODAL SISTEMA: Confirmação de Remoção de Cliente ─────────────────── */}
        {confirmRemoveClient && (
          <div data-tour="wallet.remove-dialog" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-fadeIn">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="w-full max-w-md rounded-3xl border border-border bg-card p-6 shadow-2xl space-y-4"
            >
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-2xl bg-amber-500/15 text-amber-600 grid place-items-center shrink-0">
                  <UserMinus className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-foreground">Remover Cliente da Carteira</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Deseja remover <strong className="text-foreground">{confirmRemoveClient.name}</strong> da sua carteira?
                  </p>
                </div>
              </div>

              <div className="bg-muted/40 rounded-2xl p-3 border border-border/60 text-[11px] text-muted-foreground leading-relaxed">
                Quando o cliente enviar mensagem no WhatsApp, ele não entrará em "Meus", mas sim na automação {aiPersona.gender === "female" ? "da" : "do"} <strong>{aiPersona.name} IA</strong>.
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
                <button
                  onClick={() => setConfirmRemoveClient(null)}
                  className="px-4 py-2 rounded-2xl border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button data-training-save="true"
                  onClick={async () => {
                    const client = confirmRemoveClient;
                    setConfirmRemoveClient(null);
                    if (client) {
                      const contactId = client.contactId || client.id;
                      await updateContactWallet(contactId, null);
                      toast.success(`${client.name} foi removido da carteira! Retornado para ${aiPersona.gender === "female" ? "a" : "o"} ${aiPersona.name} IA.`);
                    }
                  }}
                  className="px-4 py-2 rounded-2xl bg-red-600 hover:bg-red-700 text-xs font-extrabold text-white transition cursor-pointer shadow-soft"
                >
                  Remover Cliente
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* ── MODAL SISTEMA: Confirmação de Exclusão de Template ───────────────── */}
        {confirmDeleteTemplateId && (
          <div data-tour="wallet.template-delete" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs animate-fadeIn">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="w-full max-w-md rounded-3xl border border-border bg-card p-6 shadow-2xl space-y-4"
            >
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-2xl bg-red-500/15 text-red-600 grid place-items-center shrink-0">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-foreground">Excluir Resposta Rápida</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Tem certeza que deseja excluir este template? Esta ação não pode ser desfeita.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
                <button
                  onClick={() => setConfirmDeleteTemplateId(null)}
                  className="px-4 py-2 rounded-2xl border border-border bg-card hover:bg-muted text-xs font-semibold text-foreground transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button data-training-save="true"
                  onClick={async () => {
                    const id = confirmDeleteTemplateId;
                    const scope = confirmDeleteScope;
                    setConfirmDeleteTemplateId(null);
                    if (id) {
                      if (scope === "global") {
                        await deleteQuickResponse(id);
                      } else {
                        await deleteTemplate(id);
                      }
                      toast.success("Template excluído com sucesso!");
                    }
                  }}
                  className="px-4 py-2 rounded-2xl bg-red-600 hover:bg-red-700 text-xs font-extrabold text-white transition cursor-pointer shadow-soft"
                >
                  Excluir Template
                </button>
              </div>
            </motion.div>
          </div>
        )}

        {/* Create/Edit Template Modal */}
        {showModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs animate-fadeIn">
            <div className="w-full max-w-lg rounded-3xl border border-border bg-card p-6 shadow-xl animate-scaleIn">
              <div className="flex items-center justify-between border-b border-line pb-4 mb-4">
                <h2 className="text-base font-bold text-foreground">
                  {modalMode === "create" ? "Novo Template / Resposta Rápida" : "Editar Template / Resposta Rápida"}
                </h2>
                <button
                  onClick={() => setShowModal(false)}
                  className="rounded-xl p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form data-tour="wallet.template-editor" onSubmit={handleSaveTemplate} className="space-y-4">
                {canManageGlobalTemplates && modalMode === "create" && (
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-muted/60 border border-border">
                    <button
                      type="button"
                      onClick={() => setModalScope("personal")}
                      className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold transition cursor-pointer ${
                        modalScope === "personal"
                          ? "bg-card text-primary shadow-2xs border border-border/60"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <User className="h-3.5 w-3.5" />
                      <span>Meu Template (Individual)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalScope("global")}
                      className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl text-xs font-bold transition cursor-pointer ${
                        modalScope === "global"
                          ? "bg-card text-primary shadow-2xs border border-border/60"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <Globe className="h-3.5 w-3.5" />
                      <span>Global (Toda a Equipe)</span>
                    </button>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold text-foreground">
                      {modalScope === "global" ? "Atalho Rápido (ex: /saudacao)" : "Título do Template (Atalho)"}
                    </label>
                    {templateForm.title.trim() && (
                      <span className="text-[11px] font-mono font-bold text-primary">
                        Atalho no Chat: {formatQuickShortcut(templateForm.title)}
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    placeholder={modalScope === "global" ? "Ex: /saudacao" : "Ex: Saudação Inicial"}
                    value={templateForm.title}
                    onChange={(e) => setTemplateForm({ ...templateForm, title: e.target.value })}
                    className="w-full rounded-2xl border border-border bg-muted/40 px-3.5 py-2 text-xs text-foreground outline-none focus:border-primary focus:bg-card"
                    required
                  />
                </div>

                {modalScope === "global" && (
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5">
                      Descrição Curta (Opcional)
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Boas-vindas ao cliente"
                      value={templateForm.description}
                      onChange={(e) => setTemplateForm({ ...templateForm, description: e.target.value })}
                      className="w-full rounded-2xl border border-border bg-muted/40 px-3.5 py-2 text-xs text-foreground outline-none focus:border-primary focus:bg-card"
                    />
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1.5 flex-wrap gap-1">
                    <label className="block text-xs font-semibold text-foreground">
                      Conteúdo da Mensagem
                    </label>
                    <span className="text-[10px] text-muted-foreground">Clique para inserir variáveis dinâmicas:</span>
                  </div>

                  {/* Variable Tags */}
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    <SystemTooltip content="Insere automaticamente o nome do cliente">
                      <button
                        type="button"
                        onClick={() => handleInsertTag("{{nome}}")}
                        className="rounded-lg bg-primary-soft/60 hover:bg-primary-soft border border-primary/20 px-2.5 py-1 text-[10px] font-bold text-primary transition cursor-pointer"
                      >
                        + {"{{nome}}"} Cliente
                      </button>
                    </SystemTooltip>
                    <SystemTooltip content={`Insere automaticamente seu nome (${operatorProfile.name || "Operador"})`}>
                      <button
                        type="button"
                        onClick={() => handleInsertTag("{{operador}}")}
                        className="rounded-lg bg-primary-soft/60 hover:bg-primary-soft border border-primary/20 px-2.5 py-1 text-[10px] font-bold text-primary transition cursor-pointer"
                      >
                        + {"{{operador}}"} Meu Nome
                      </button>
                    </SystemTooltip>
                    <SystemTooltip content="Insere automaticamente o nome da nossa empresa">
                      <button
                        type="button"
                        onClick={() => handleInsertTag("{{empresa}}")}
                        className="rounded-lg bg-primary-soft/60 hover:bg-primary-soft border border-primary/20 px-2.5 py-1 text-[10px] font-bold text-primary transition cursor-pointer"
                      >
                        + {"{{empresa}}"} Empresa
                      </button>
                    </SystemTooltip>
                  </div>

                  <textarea
                    ref={textareaRef}
                    data-tour="wallet.template-variables"
                    rows={5}
                    placeholder="Olá! {{nome}}, meu nome é {{operador}} faço parte do time da {{empresa}}, como posso te ajudar hoje?"
                    value={templateForm.text}
                    onChange={(e) => setTemplateForm({ ...templateForm, text: e.target.value })}
                    className="w-full rounded-2xl border border-border bg-muted/40 p-3.5 text-xs font-mono text-foreground outline-none focus:border-primary focus:bg-card resize-none"
                    required
                  />

                  {templateForm.text.trim() && (
                    <div className="mt-2.5 rounded-2xl bg-primary/5 border border-primary/15 px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-primary mb-1">
                        Prévia de como será enviado no Chat:
                      </div>
                      <p className="text-xs text-foreground leading-relaxed">
                        {resolveTemplateVariables(templateForm.text, {
                          clientName: "João Silva",
                          operatorName: operatorProfile.name || "Operador",
                          tenantId: tenant,
                        })}
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
                  <button
                    type="button"
                    onClick={() => setShowModal(false)}
                    className="rounded-2xl border border-border px-4 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    data-training-save="true"
                    className="rounded-2xl bg-primary px-5 py-2 text-xs font-semibold text-primary-foreground hover:opacity-95 cursor-pointer shadow-soft"
                  >
                    Salvar Template
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
