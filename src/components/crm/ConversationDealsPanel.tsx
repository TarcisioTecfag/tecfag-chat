import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Columns3,
  Plus,
  Link2,
  Unlink,
  CheckCircle2,
  XCircle,
  PauseCircle,
  ExternalLink,
  Loader2,
  Star,
  Building2,
  Check,
  Pencil,
  Save,
  X,
  User,
  DollarSign,
  Activity,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { toast } from "sonner";
import { CreateDealDialog } from "./CreateDealDialog";
import { ContactDealModal } from "./ContactDealPicker";
import type { ContactDealInput } from "@/lib/crm/contact-deal-input";
import { useChat } from "@/hooks/useChatState";
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
import { useNavigate } from "@tanstack/react-router";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildDealRoutePath } from "@/lib/app-routes";
import { SystemTooltip } from "@/components/ui/tooltip";
import { SystemDateTimePicker } from "@/components/ui/system-date-time-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getDealStatusOptions, DealStatusBadge } from "./deal-status-config";
import {
  computeServiceSlaSnapshot,
  getServicePriorityMeta,
  normalizePipelineMode,
  type PipelineMode,
} from "@/lib/crm/service-pipeline-policy";
import {
  changedCustomFieldValues,
  normalizeFieldOptions,
  normalizePipelineIds,
} from "./CustomFieldsEditor";
import { isCustomFieldInactive, normalizePipelineId } from "@/lib/crm/custom-field-common";
import { ConversationDealContext, useConversationDealContext } from "./ConversationDealContext";
import {
  fetchDealContext,
  invalidateDealContextCache,
  markConversationDealSatisfied,
} from "@/lib/crm/conversation-deal-client";
import { invalidateDealCache } from "@/lib/crm/deal-prefetch";
import { isTrashedDeal, sortContactDeals } from "@/lib/crm/conversation-deal-policy";
import { ManualTransferReasonFields } from "./ManualTransferReasonFields";
import {
  isManualTransferReasonRequired,
  validateManualTransferReason,
} from "@/lib/crm/manual-transfer-reason";

const conversationDealsCache = new Map<
  string,
  {
    deals: any[];
    customFieldDefinitions: CustomFieldDef[];
    contact: {
      id: string;
      name: string;
      accountId: string | null;
      accountName: string | null;
    } | null;
  }
>();

interface ConversationDealsPanelProps {
  conversationId: string;
  contactId?: string;
  customerName?: string;
  variant?: "sidebar" | "chat";
  readOnly?: boolean;
}

export interface CustomFieldDef {
  id: string;
  name: string;
  fieldType: string;
  options?: Array<{ id?: string; label?: string; value?: string }> | string[];
  required?: boolean;
  visibleOnCreate?: boolean;
  allPipelines?: boolean;
  pipelineIds?: string[];
  archivedAt?: string | null;
}

export interface DealEditForm {
  title: string;
  value: string;
  pipelineId: string;
  stageId: string;
  operatorId: string;
  status: "open" | "won" | "lost" | "paused";
  customFields: Record<string, any>;
  transferReasonCode?: string;
  transferReasonText?: string;
}

export function doesInlineDealEditChangeOwner(
  originalDeal: { operatorId?: string | null } | null | undefined,
  editFormOperatorId: string,
): boolean {
  const nextOperatorId =
    editFormOperatorId === "__none__" || !editFormOperatorId ? null : editFormOperatorId;
  const currentOperatorId = originalDeal?.operatorId ?? null;
  return nextOperatorId !== currentOperatorId;
}

export function normalizeCustomFieldDefs(raw: unknown): CustomFieldDef[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, any> => Boolean(f && typeof f === "object"))
    .map((f) => ({
      id: String(f.id || ""),
      name: String(f.name || ""),
      fieldType: String(f.fieldType || "text"),
      options: normalizeFieldOptions(f.options),
      required: Boolean(f.required),
      visibleOnCreate: f.visibleOnCreate !== false,
      allPipelines: Boolean(f.allPipelines),
      pipelineIds: normalizePipelineIds(f.pipelineIds),
      archivedAt: f.archivedAt ?? null,
    }))
    .filter((f) => Boolean(f.id && f.name));
}

export function doesDealFieldApplyToPipeline(
  def: CustomFieldDef,
  pipelineId?: string | null
): boolean {
  if (def.allPipelines) return true;
  const pIds = normalizePipelineIds(def.pipelineIds);
  if (pIds.length === 0) return true;
  if (!pipelineId) return false;
  const currentNorm = normalizePipelineId(pipelineId);
  return pIds.some(
    (id) =>
      id === pipelineId ||
      (currentNorm && normalizePipelineId(id) === currentNorm) ||
      (typeof id === "string" &&
        typeof pipelineId === "string" &&
        (id.includes(pipelineId) || pipelineId.includes(id)))
  );
}

export function normalizeDealCustomFields(raw: unknown): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, any>;
  }
  return {};
}

export function extractDealCustomFieldsByFieldId(
  rawCustomFields: unknown,
  definitions: CustomFieldDef[]
): Record<string, any> {
  const normalized = normalizeDealCustomFields(rawCustomFields);
  const byFieldId: Record<string, any> = {};
  for (const def of definitions) {
    const val =
      normalized[def.id] !== undefined
        ? normalized[def.id]
        : normalized[def.name] !== undefined
          ? normalized[def.name]
          : normalized[def.name.toLowerCase()] !== undefined
            ? normalized[def.name.toLowerCase()]
            : undefined;
    if (val !== undefined) {
      if (def.fieldType === "multiple") {
        byFieldId[def.id] = Array.isArray(val)
          ? val.map(String)
          : typeof val === "string" && val.trim()
            ? [val.trim()]
            : [];
      } else {
        byFieldId[def.id] = val;
      }
    }
  }
  return byFieldId;
}

export function buildDealUpdatePayload(
  originalDeal: any,
  editForm: DealEditForm,
  definitions: CustomFieldDef[]
): Record<string, any> {
  const payload: Record<string, any> = {
    title: editForm.title.trim(),
    value: editForm.value.trim() !== "" ? Number(editForm.value) : null,
    operatorId: editForm.operatorId === "__none__" ? null : editForm.operatorId,
  };

  if (doesInlineDealEditChangeOwner(originalDeal, editForm.operatorId)) {
    const cleanReasonCode =
      typeof editForm.transferReasonCode === "string" ? editForm.transferReasonCode.trim() : "";
    const cleanReasonText =
      typeof editForm.transferReasonText === "string" ? editForm.transferReasonText.trim() : "";
    if (cleanReasonCode) {
      payload.transferReasonCode = cleanReasonCode;
    }
    if (cleanReasonText) {
      payload.transferReasonText = cleanReasonText;
    }
  }

  if (editForm.pipelineId && editForm.pipelineId !== originalDeal?.pipelineId) {
    payload.pipelineId = editForm.pipelineId;
  }
  if (editForm.stageId && editForm.stageId !== originalDeal?.stageId) {
    payload.stageId = editForm.stageId;
  }
  if (editForm.status && editForm.status !== originalDeal?.status) {
    payload.status = editForm.status;
  }

  const initialCustomFields = extractDealCustomFieldsByFieldId(
    originalDeal?.customFields,
    definitions
  );
  const applicableIds = new Set(
    definitions
      .filter(
        (def) =>
          !isCustomFieldInactive(def) &&
          doesDealFieldApplyToPipeline(def, editForm.pipelineId || originalDeal?.pipelineId),
      )
      .map((def) => def.id)
  );
  const filteredCurrentCustomFields = Object.fromEntries(
    Object.entries(editForm.customFields || {}).filter(([id]) => applicableIds.has(id))
  );
  const changedCf = changedCustomFieldValues(initialCustomFields, filteredCurrentCustomFields);
  if (Object.keys(changedCf).length > 0) {
    payload.customFields = changedCf;
  }

  return payload;
}

export function ConversationDealsPanel({
  conversationId,
  contactId,
  customerName,
  variant = "sidebar",
  readOnly = false,
}: ConversationDealsPanelProps) {
  const { currentOperatorId, tenant } = useChat();
  const navigate = useNavigate();
  const conversationRef = useRef(conversationId);
  conversationRef.current = conversationId;
  const dealContext = useConversationDealContext(conversationId);
  const currentDealId = dealContext.data?.currentDeal?.id || null;

  const cachedEntry = conversationDealsCache.get(conversationId);
  const [loading, setLoading] = useState(!cachedEntry);
  const [deals, setDeals] = useState<any[]>(cachedEntry?.deals || []);
  const [customFieldDefinitions, setCustomFieldDefinitions] = useState<CustomFieldDef[]>(
    cachedEntry?.customFieldDefinitions || []
  );
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isLinkingOpen, setIsLinkingOpen] = useState(false);
  const [selectingDealId, setSelectingDealId] = useState<string | null>(null);

  useEffect(() => {
    if (!isLinkingOpen || typeof document === "undefined") return;
    const applyMobileLinkModalFixes = () => {
      const dialogEl = document.querySelector<HTMLElement>(
        '[data-crm-interactive-portal] [role="dialog"][aria-label*="Vincular negociação"]',
      );
      if (!dialogEl) return;
      dialogEl.setAttribute("role", "dialog");
      dialogEl.setAttribute("aria-modal", "true");
      dialogEl.classList.add("max-md:max-h-[88dvh]");

      const closeBtn = dialogEl.querySelector<HTMLButtonElement>(
        ":scope > div:first-child > div:first-child > button",
      );
      if (closeBtn) {
        if (!closeBtn.getAttribute("aria-label")) {
          closeBtn.setAttribute("aria-label", "Fechar");
        }
        closeBtn.classList.add("max-md:h-10", "max-md:w-10");
      }

      dialogEl.querySelectorAll<HTMLElement>(".md\\:grid-cols-12").forEach((gridEl) => {
        gridEl.classList.add("max-md:block", "max-md:overflow-y-auto");
        Array.from(gridEl.children).forEach((child) => {
          if (child instanceof HTMLElement) {
            child.classList.add("max-md:overflow-visible");
          }
        });
      });
    };

    applyMobileLinkModalFixes();
    const rafId = window.requestAnimationFrame(applyMobileLinkModalFixes);
    const observer = new MutationObserver(applyMobileLinkModalFixes);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [isLinkingOpen]);

  // Estados de Edição Inline
  const [editingDealId, setEditingDealId] = useState<string | null>(null);
  const [savingDealId, setSavingDealId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<DealEditForm>({
    title: "",
    value: "",
    pipelineId: "",
    stageId: "",
    operatorId: "__none__",
    status: "open",
    customFields: {},
    transferReasonCode: "",
    transferReasonText: "",
  });

  // Cards expandidos para ver todos os campos personalizados
  const [expandedDealIds, setExpandedDealIds] = useState<Set<string>>(new Set());

  // Dados para os modais e selects
  const [pipelines, setPipelines] = useState<any[]>([]);
  const [operators, setOperators] = useState<any[]>([]);

  // Estado para busca no modal de vincular existente
  const [searchDealsQuery, setSearchDealsQuery] = useState("");
  const [searchingDeals, setSearchingDeals] = useState(false);
  const [availableDealsToLink, setAvailableDealsToLink] = useState<any[]>([]);

  const [contactInfo, setContactInfo] = useState<{
    id: string;
    name: string;
    accountId: string | null;
    accountName: string | null;
  } | null>(cachedEntry?.contact || null);

  // Carrega pipelines e operadores
  useEffect(() => {
    fetch("/api/crm/pipelines")
      .then((res) => (res.ok ? res.json() : { pipelines: [] }))
      .then((data) => setPipelines(Array.isArray(data?.pipelines) ? data.pipelines : []))
      .catch(() => {});

    fetch("/api/operators")
      .then((res) => (res.ok ? res.json() : { operators: [] }))
      .then((data) =>
        setOperators(
          Array.isArray(data) ? data : Array.isArray(data?.operators) ? data.operators : []
        )
      )
      .catch(() => {});
  }, []);

  // Carrega negócios vinculados a esta conversa
  const fetchLinkedDeals = useCallback(async (notify = false, background = false) => {
    if (!conversationId) return;
    const existingCache = conversationDealsCache.get(conversationId);
    if (!background && !existingCache) setLoading(true);
    try {
      const res = await fetch(`/api/chats/${conversationId}/deals`);
      if (!res.ok) throw new Error("Erro ao carregar negociações da conversa.");
      const data = await res.json();
      if (conversationRef.current !== conversationId) return;
      const loadedDeals = sortContactDeals(
        (Array.isArray(data?.deals) ? data.deals : []).filter((d: any) => !isTrashedDeal(d)),
      );
      setDeals(loadedDeals);
      if (notify) window.dispatchEvent(new Event("crm-deals-changed"));

      let normalizedDefs = existingCache?.customFieldDefinitions || [];
      if (data?.customFieldDefinitions) {
        normalizedDefs = normalizeCustomFieldDefs(data.customFieldDefinitions);
        setCustomFieldDefinitions(normalizedDefs);
      } else {
        // Fallback para buscar definições (incluindo inativos para exibir histórico já preenchido)
        fetch("/api/crm/custom-fields?entity=deal&includeArchived=true", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : { fields: [] }))
          .then((fData) => setCustomFieldDefinitions(normalizeCustomFieldDefs(fData?.fields)))
          .catch(() => {});
      }

      if (data?.contact) {
        setContactInfo(data.contact);
      }

      conversationDealsCache.set(conversationId, {
        deals: loadedDeals,
        customFieldDefinitions: normalizedDefs,
        contact: data?.contact || existingCache?.contact || null,
      });

      // Se houver apenas 1 negócio, expande-o automaticamente
      if (loadedDeals.length === 1 && loadedDeals[0]?.id) {
        setExpandedDealIds(new Set([loadedDeals[0].id]));
      }
    } catch (err: any) {
      console.warn("[ConversationDealsPanel] Erro ao buscar deals:", err);
    } finally {
      if (conversationRef.current === conversationId && !background) setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    const cached = conversationDealsCache.get(conversationId);
    if (cached) {
      setDeals(cached.deals);
      setCustomFieldDefinitions(cached.customFieldDefinitions);
      setContactInfo(cached.contact);
      setLoading(false);
    } else {
      setLoading(true);
    }
    void fetchLinkedDeals(false, Boolean(cached));
    const refresh = () => { void fetchLinkedDeals(false, true); };
    const refreshAfterExternalMutation = () => {
      conversationDealsCache.clear();
      void fetchLinkedDeals(false, true);
    };
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("crm-deals-changed", refreshAfterExternalMutation);
    window.addEventListener("crm-custom-fields-changed", refreshAfterExternalMutation);
    window.addEventListener("conversation-deal-context-changed", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("crm-deals-changed", refreshAfterExternalMutation);
      window.removeEventListener("crm-custom-fields-changed", refreshAfterExternalMutation);
      window.removeEventListener("conversation-deal-context-changed", refresh);
    };
  }, [conversationId, fetchLinkedDeals]);

  // Alterna expansão de campos personalizados do deal
  const toggleExpand = (dealId: string) => {
    setExpandedDealIds((prev) => {
      const next = new Set(prev);
      if (next.has(dealId)) {
        next.delete(dealId);
      } else {
        next.add(dealId);
      }
      return next;
    });
  };

  // Iniciar edição inline de um deal
  const handleStartEdit = (deal: any) => {
    setEditingDealId(deal.id);
    setEditForm({
      title: deal.title || "",
      value: deal.value !== null && deal.value !== undefined ? String(deal.value) : "",
      pipelineId: deal.pipelineId || pipelines[0]?.id || "",
      stageId: deal.stageId || "",
      operatorId: deal.operatorId || "__none__",
      status: (deal.status as any) || "open",
      customFields: extractDealCustomFieldsByFieldId(deal.customFields, customFieldDefinitions),
      transferReasonCode: "",
      transferReasonText: "",
    });
  };

  // Cancelar edição inline
  const handleCancelEdit = () => {
    setEditingDealId(null);
  };

  useTrainingSurface("linked-deals", (step) => {
    if (loading) return false;
    if (step.id === "chat.linked-deal-edit" && deals[0]) {
      if (editingDealId !== deals[0].id) handleStartEdit(deals[0]);
    } else if (editingDealId) {
      setEditingDealId(null);
    }
    return true;
  });

  // Troca de funil no formulário de edição
  const handlePipelineChange = (newPipelineId: string) => {
    const selectedPipeline = pipelines.find((p) => p.id === newPipelineId);
    const stages = Array.isArray(selectedPipeline?.stages) ? selectedPipeline.stages : [];
    const firstStageId = stages[0]?.id || "";
    setEditForm((prev) => ({
      ...prev,
      pipelineId: newPipelineId,
      stageId: firstStageId,
    }));
  };

  // Salvar alterações inline
  const handleSaveEdit = async (dealId: string) => {
    if (!editForm.title.trim()) {
      toast.error("O título da negociação é obrigatório.");
      return;
    }

    const currentDeal = deals.find((d) => d.id === dealId);
    const ownerChanged = doesInlineDealEditChangeOwner(currentDeal, editForm.operatorId);
    if (ownerChanged && isManualTransferReasonRequired(tenant)) {
      const reasonCheck = validateManualTransferReason({
        reasonCode: editForm.transferReasonCode,
        reasonText: editForm.transferReasonText,
      });
      if (!reasonCheck.ok) {
        toast.error(reasonCheck.error);
        return;
      }
    }

    setSavingDealId(dealId);
    try {
      const payload = buildDealUpdatePayload(currentDeal, editForm, customFieldDefinitions);

      const res = await fetch(`/api/crm/deals/${dealId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: "Falha ao salvar" }));
        throw new Error(errData.error || "Erro ao atualizar negociação.");
      }

      invalidateDealCache(dealId);
      invalidateDealContextCache(conversationId);
      window.dispatchEvent(new Event("crm-deals-changed"));
      window.dispatchEvent(new Event("conversation-deal-context-changed"));
      toast.success("Negociação atualizada com sucesso!");
      setEditingDealId(null);
      fetchLinkedDeals(true);
    } catch (e: any) {
      toast.error(e.message || "Erro ao atualizar negociação.");
    } finally {
      setSavingDealId(null);
    }
  };

  // Desvincular conversa de um deal
  const handleUnlink = async (dealId: string) => {
    if (!confirm("Deseja realmente desvincular esta conversa da negociação?")) return;
    try {
      const res = await fetch(`/api/crm/deals/${dealId}/conversations`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId }),
      });
      if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error || "Falha ao desvincular conversa."); }
      toast.success("Conversa desvinculada da negociação.");
      fetchLinkedDeals(true);
    } catch (e: any) {
      toast.error(e.message || "Erro ao desvincular.");
    }
  };

  // Buscar negociações existentes para vincular
  const handleSearchDeals = async () => {
    setSearchingDeals(true);
    try {
      const params = new URLSearchParams();
      if (searchDealsQuery.trim()) {
        params.set("search", searchDealsQuery.trim());
      }
      params.set("limit", "15");
      const res = await fetch(`/api/crm/deals?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        const linkedIds = new Set(deals.filter(d => d.isLinked !== false).map((d) => d.id));
        const rawList = Array.isArray(data?.deals) ? data.deals : [];
        setAvailableDealsToLink(rawList.filter((d: any) => !linkedIds.has(d.id)));
      }
    } catch (e) {
      console.error("[ConversationDealsPanel] Erro ao buscar deals existentes:", e);
    } finally {
      setSearchingDeals(false);
    }
  };

  // Vincular negociação existente com aviso preventivo de divergência de conta
  const handleLinkExistingDeal = async (dealItem: any) => {
    if (
      dealItem.accountId &&
      contactInfo?.accountId &&
      dealItem.accountId !== contactInfo.accountId
    ) {
      const dealAccName = dealItem.account?.name || "Empresa da Negociação";
      const contactAccName = contactInfo.accountName || "Empresa do Contato";
      const proceed = window.confirm(
        `Aviso preventivo:\nA negociação "${dealItem.title}" pertence à empresa "${dealAccName}", mas o contato deste atendimento está vinculado à empresa "${contactAccName}".\n\nDeseja confirmar o vínculo desta negociação mesmo com empresas diferentes?`
      );
      if (!proceed) return;
    }

    try {
      const res = await fetch(`/api/crm/deals/${dealItem.id}/conversations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, isPrimary: deals.length === 0 }),
      });
      if (!res.ok) throw new Error("Falha ao vincular conversa.");

      if (tenant && currentOperatorId) {
        try {
          const freshCtx = await fetchDealContext(tenant, currentOperatorId, conversationId);
          const isEligibleDeal =
            !dealItem.status || dealItem.status === "open" || dealItem.status === "paused";
          if (!freshCtx.hasCurrentDeal && freshCtx.editable && isEligibleDeal) {
            const patchRes = await fetch(
              `/api/chats/${encodeURIComponent(conversationId)}/deal-context`,
              {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  dealId: dealItem.id,
                  expectedVersion: freshCtx.version,
                }),
              },
            );
            const patchData = await patchRes.json().catch(() => ({}));
            if (patchRes.ok) {
              markConversationDealSatisfied(conversationId, {
                id: dealItem.id,
                title: dealItem.title || "Negociação vinculada",
                status: dealItem.status,
                version: patchData?.version,
              });
            }
          } else if (freshCtx.hasCurrentDeal || freshCtx.gracePeriodActive) {
            markConversationDealSatisfied(conversationId);
          }
        } catch {}
      }

      toast.success("Negociação vinculada com sucesso!");
      setIsLinkingOpen(false);
      setSearchDealsQuery("");
      await Promise.all([fetchLinkedDeals(true), dealContext.refresh()]);
      window.dispatchEvent(new Event("conversation-deal-context-changed"));
    } catch (e: any) {
      toast.error(e.message || "Erro ao vincular.");
    }
  };

  // Helper para formatar e extrair valor de campo personalizado
  const getFieldValue = (
    rawCustomFields: Record<string, any> | undefined | null,
    field: CustomFieldDef
  ): string | null => {
    const customFields = normalizeDealCustomFields(rawCustomFields);
    const val =
      customFields[field.id] !== undefined
        ? customFields[field.id]
        : customFields[field.name] !== undefined
          ? customFields[field.name]
          : customFields[field.name.toLowerCase()] !== undefined
            ? customFields[field.name.toLowerCase()]
            : undefined;

    if (val === undefined || val === null || val === "") return null;

    const options = normalizeFieldOptions(field.options);

    if (Array.isArray(val)) {
      if (val.length === 0) return null;
      return val
        .map((item) => {
          if (options.length > 0) {
            const match = options.find(
              (o: any) =>
                (typeof o === "string" ? o : o.id || o.value) === item ||
                (typeof o === "string" ? o : o.label) === item
            );
            return match
              ? typeof match === "string"
                ? match
                : String((match as any).label || (match as any).value || item)
              : String(item);
          }
          return String(item);
        })
        .join(", ");
    }

    if (options.length > 0) {
      const match = options.find(
        (o: any) =>
          (typeof o === "string" ? o : o.id || o.value) === val ||
          (typeof o === "string" ? o : o.label) === val
      );
      if (match) {
        if (typeof match === "string") return match;
        const resolved = (match as any)?.label ?? (match as any)?.value ?? val;
        return resolved !== undefined && resolved !== null ? String(resolved) : null;
      }
    }

    return String(val);
  };

  // Selecionar uma oportunidade diretamente como a negociação atual deste atendimento
  const handleSelectAsCurrentDeal = async (deal: any) => {
    if (!conversationId || !deal?.id || selectingDealId) return;
    setSelectingDealId(deal.id);
    try {
      // Se a oportunidade do contato estiver desvinculada da conversa, vincula primeiro
      if (deal.isLinked === false) {
        const linkRes = await fetch(
          `/api/crm/deals/${encodeURIComponent(deal.id)}/conversations`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId, isPrimary: deals.length === 0 }),
          },
        );
        if (!linkRes.ok) {
          const errData = await linkRes.json().catch(() => ({}));
          throw new Error(errData.error || "Falha ao vincular negociação ao atendimento.");
        }
      }

      let resultVersion: number | undefined;
      if (tenant && currentOperatorId) {
        const freshCtx = await fetchDealContext(tenant, currentOperatorId, conversationId);
        if (freshCtx.editable) {
          const res = await fetch(
            `/api/chats/${encodeURIComponent(conversationId)}/deal-context`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                dealId: deal.id,
                expectedVersion: freshCtx.version,
              }),
            },
          );
          const result = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(result.error || "Falha ao selecionar negociação atual.");
          }
          resultVersion = result?.version;
        }
      }

      markConversationDealSatisfied(conversationId, {
        id: deal.id,
        title: deal.title || "Negociação selecionada",
        status: deal.status,
        version: resultVersion,
      });
      await Promise.all([fetchLinkedDeals(true, true), dealContext.refresh()]);
      window.dispatchEvent(new Event("conversation-deal-context-changed"));
      window.dispatchEvent(new Event("crm-deals-changed"));
      toast.success("As próximas ações serão registradas na negociação selecionada.");
    } catch (e: any) {
      toast.error(e?.message || "Não foi possível selecionar esta negociação.");
    } finally {
      setSelectingDealId(null);
    }
  };

  // Status badge helper padronizado (respeita modalidade do funil)
  const renderStatusBadge = (status?: string | null, mode: PipelineMode = "commercial") => (
    <DealStatusBadge status={status} mode={mode} size="xs" className="rounded-full" />
  );

  return (
    <div data-tour="linked-deals.list" className="space-y-3 bg-muted/40 p-3.5 rounded-2xl border border-line animate-fade-in">
      {/* Cabeçalho Geral do Bloco */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Columns3 className="h-3.5 w-3.5 text-primary" />
          <span className="text-xs font-bold text-foreground">Negociações CRM</span>
          <span className="flex h-4 items-center justify-center rounded-full bg-primary/10 px-1.5 text-[9px] font-bold text-primary">
            {deals.length}
          </span>
        </div>

        {!readOnly && (
        <div className="flex items-center gap-1">
          <SystemTooltip content="Vincular negociação existente">
            <button
              type="button"
              onClick={() => {
                handleSearchDeals();
                setIsLinkingOpen(true);
              }}
              data-tour="linked-deals.link" aria-label="Vincular negociação existente"
              className="flex h-9 w-9 md:h-6 md:w-6 items-center justify-center rounded-lg text-muted-foreground hover:bg-card hover:text-foreground transition-colors cursor-pointer"
            >
              <Link2 className="h-3.5 w-3.5 md:h-3 md:w-3" />
            </button>
          </SystemTooltip>
          <SystemTooltip content="Criar nova negociação para este atendimento">
            <button
              type="button"
              onClick={() => setIsCreateOpen(true)}
              data-tour="linked-deals.create" aria-label="Criar nova negociação para este atendimento"
              className="flex h-9 w-9 md:h-6 md:w-6 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer shadow-xs"
            >
              <Plus className="h-4 w-4 md:h-3.5 md:w-3.5" />
            </button>
          </SystemTooltip>
        </div>
        )}
      </div>

      <ConversationDealContext
        conversationId={conversationId}
        variant={variant === "chat" ? "default" : "sidebar-discreet"}
      />

      {/* Lista de Cards Vinculados */}
      {loading ? (
        <div className="flex items-center justify-center py-5">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
        </div>
      ) : deals.length === 0 ? (
        <div className="text-center py-4">
          <p className="text-[11px] text-muted-foreground/60 italic">
            {readOnly
              ? "Nenhuma negociação vinculada a este atendimento."
              : "Vincule uma negociação existente ou crie uma para iniciar o atendimento."}
          </p>
          <button
            onClick={() => setIsCreateOpen(true)}
            className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            <span>Criar primeira negociação</span>
          </button>
        </div>
      ) : (
        <div className={variant === "chat" ? "grid grid-cols-1 md:grid-cols-2 gap-3" : "space-y-3"}>
          {deals.map((deal, index) => {
            const isEditing = editingDealId === deal.id;
            const isSaving = savingDealId === deal.id;
            const isExpanded = expandedDealIds.has(deal.id);
            const isCurrentDeal = currentDealId === deal.id;
            const getSectionGroup = (st?: string | null) =>
              st === "open" ? "open" : st === "paused" ? "paused" : "history";
            const sectionGroup = getSectionGroup(deal.status);
            const showGroupHeader =
              index === 0 || getSectionGroup(deals[index - 1].status) !== sectionGroup;

            const rawValue = deal.value !== null && deal.value !== undefined ? Number(deal.value) : null;
            const formattedValue =
              rawValue !== null && !isNaN(rawValue)
                ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(rawValue)
                : "Sem valor";

            // Coleta os campos personalizados que possuem valor preenchido (ativos do funil + inativos com histórico)
            const filledCustomFields = customFieldDefinitions
              .filter(
                (def) =>
                  isCustomFieldInactive(def) ||
                  doesDealFieldApplyToPipeline(def, deal.pipelineId),
              )
              .map((def) => {
                const val = getFieldValue(deal.customFields, def);
                return { def, value: val };
              })
              .filter((item) => item.value !== null);

            // Estágios do funil atualmente selecionado na edição + modalidade do card
            const dealPipelineObj = pipelines.find((p) => p.id === deal.pipelineId);
            const dealPipelineMode = normalizePipelineMode(deal.pipelineMode || dealPipelineObj?.mode);
            const isServiceDeal = dealPipelineMode === "service";
            const dealPriorityMeta = isServiceDeal
              ? getServicePriorityMeta(deal.servicePriority)
              : null;
            const dealSlaSnapshot = isServiceDeal
              ? computeServiceSlaSnapshot(deal)
              : null;

            const currentEditPipeline = pipelines.find((p) => p.id === editForm.pipelineId);
            const editPipelineMode = normalizePipelineMode(currentEditPipeline?.mode);
            const currentEditStages = Array.isArray(currentEditPipeline?.stages)
              ? currentEditPipeline.stages
              : [];
            const inlineOwnerChanged =
              isEditing && doesInlineDealEditChangeOwner(deal, editForm.operatorId);
            const requiresInlineTransferReason = Boolean(
              inlineOwnerChanged && isManualTransferReasonRequired(tenant),
            );
            const inlineTransferReasonValidation = requiresInlineTransferReason
              ? validateManualTransferReason({
                  reasonCode: editForm.transferReasonCode,
                  reasonText: editForm.transferReasonText,
                })
              : null;
            const isSaveBlockedByTransferReason = Boolean(
              requiresInlineTransferReason && !inlineTransferReasonValidation?.ok,
            );
            const saveButtonTooltip = isSaveBlockedByTransferReason
              ? "Selecione um motivo na lista e complemente por escrito para transferir o responsável"
              : "Salvar alterações";

            return (
              <React.Fragment key={deal.id}>
                {showGroupHeader && (
                  <p className="col-span-full text-xs font-bold text-muted-foreground uppercase tracking-wider pt-0.5">
                    {sectionGroup === "open"
                      ? "Em andamento"
                      : sectionGroup === "paused"
                        ? "Pausadas — disponíveis para vínculo no atendimento"
                        : "Histórico — vendidas e perdidas"}
                  </p>
                )}
                <div
                  className={`group relative min-w-0 overflow-hidden rounded-2xl border bg-card p-3 shadow-xs transition-all duration-150 ${
                    isCurrentDeal
                      ? "border-red-500/80 ring-1 ring-red-500/25"
                      : "border-border/80 hover:border-primary/40"
                  } ${variant === "chat" && isEditing ? "md:col-span-2" : ""}`}
                >
                  {deal.isLinked === false && (
                    <p className="mb-2 text-[10px] text-muted-foreground">
                      Vínculo histórico — negociação desvinculada
                    </p>
                  )}
                  {isEditing ? (
                    /* ── MODO EDIÇÃO INLINE DO CARD ── */
                    <div data-tour="linked-deals.editor" className="space-y-3">
                      {/* Header da Edição */}
                      <div className="flex items-center justify-between border-b border-border/60 pb-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                          <Pencil className="h-3.5 w-3.5 text-primary" />
                          <span>Editar Negociação</span>
                        </div>
                      <div className="flex items-center gap-1">
                        <SystemTooltip content="Cancelar alterações">
                          <button
                            type="button"
                            aria-label="Cancelar alterações"
                            onClick={handleCancelEdit}
                            disabled={isSaving}
                            className="inline-flex min-h-9 min-w-9 md:min-h-0 md:min-w-0 items-center justify-center p-1 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </SystemTooltip>
                        <SystemTooltip content={saveButtonTooltip}>
                          <button
                            type="button"
                            aria-label="Salvar alterações"
                            data-training-save="true"
                            onClick={() => handleSaveEdit(deal.id)}
                            disabled={isSaving || isSaveBlockedByTransferReason}
                            className="inline-flex min-h-9 min-w-9 md:min-h-0 md:min-w-0 items-center justify-center p-1 rounded-lg text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                          </button>
                        </SystemTooltip>
                      </div>
                    </div>

                    {/* Formulário de Edição */}
                    <div className="space-y-2.5 text-xs">
                      {/* Título */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-muted-foreground uppercase">Título do Negócio</label>
                        <input
                          type="text"
                          value={editForm.title}
                          onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                          className="h-8 w-full rounded-lg border border-border bg-muted/20 px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                          placeholder="Nome da oportunidade..."
                        />
                      </div>

                      {/* Valor */}
                      <div className="space-y-1">
                        <label className="text-[10px] font-bold text-muted-foreground uppercase">Valor do Negócio (R$)</label>
                        <div className="relative flex items-center">
                          <DollarSign className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editForm.value}
                            onChange={(e) => setEditForm({ ...editForm, value: e.target.value.replace(/[^0-9.,]/g, "") })}
                            className="h-8 w-full rounded-lg border border-border bg-muted/20 pl-7 pr-14 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                            placeholder="0,00"
                          />
                          <div className="absolute right-1 flex items-center gap-0.5">
                            <SystemTooltip content="Diminuir valor (-100)">
                              <button
                                type="button"
                                aria-label="Diminuir valor"
                                onClick={() => {
                                  const cur = parseFloat(String(editForm.value || "0").replace(",", ".")) || 0;
                                  setEditForm({ ...editForm, value: String(Math.max(0, cur - 100)) });
                                }}
                                className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                              >
                                <ChevronDown className="h-3 w-3" />
                              </button>
                            </SystemTooltip>
                            <SystemTooltip content="Aumentar valor (+100)">
                              <button
                                type="button"
                                aria-label="Aumentar valor"
                                onClick={() => {
                                  const cur = parseFloat(String(editForm.value || "0").replace(",", ".")) || 0;
                                  setEditForm({ ...editForm, value: String(cur + 100) });
                                }}
                                className="flex h-6 w-5 items-center justify-center rounded border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                              >
                                <ChevronUp className="h-3 w-3" />
                              </button>
                            </SystemTooltip>
                          </div>
                        </div>
                      </div>

                      {/* Funil e Etapa */}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="text-[10px] font-bold text-muted-foreground uppercase">Funil</label>
                          <Select
                            value={editForm.pipelineId}
                            onValueChange={(val) => handlePipelineChange(val)}
                          >
                            <SystemTooltip content="Selecionar funil da negociação">
                              <SelectTrigger className="h-8 w-full bg-card text-xs">
                                <SelectValue placeholder="Selecione o funil..." />
                              </SelectTrigger>
                            </SystemTooltip>
                            <SelectContent>
                              {pipelines.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] font-bold text-muted-foreground uppercase">Etapa</label>
                          <Select
                            value={editForm.stageId}
                            onValueChange={(val) => setEditForm({ ...editForm, stageId: val })}
                          >
                            <SystemTooltip content="Selecionar etapa do funil">
                              <SelectTrigger className="h-8 w-full bg-card text-xs">
                                <SelectValue placeholder="Selecione a etapa..." />
                              </SelectTrigger>
                            </SystemTooltip>
                            <SelectContent>
                              {currentEditStages.map((s: any) => (
                                <SelectItem key={s.id} value={s.id}>
                                  {s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {/* Status e Responsável */}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <label className="text-[10px] font-bold text-muted-foreground uppercase">Status</label>
                          <Select
                            value={editForm.status}
                            onValueChange={(val: any) => setEditForm({ ...editForm, status: val })}
                          >
                            <SelectTrigger className="h-8 w-full bg-card text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {getDealStatusOptions(editPipelineMode).map((opt) => {
                                const OptionIcon = opt.icon;
                                return (
                                  <SelectItem key={opt.value} value={opt.value}>
                                    <span className="inline-flex items-center gap-2">
                                      <OptionIcon className={`h-3.5 w-3.5 shrink-0 ${opt.iconColor}`} />
                                      <span>{opt.label}</span>
                                    </span>
                                  </SelectItem>
                                );
                              })}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] font-bold text-muted-foreground uppercase">Responsável</label>
                          <Select
                            value={editForm.operatorId}
                            onValueChange={(val) => setEditForm({ ...editForm, operatorId: val })}
                          >
                            <SelectTrigger className="h-8 w-full bg-card text-xs">
                              <SelectValue placeholder="Selecione..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__">Sem responsável</SelectItem>
                              {operators.map((op) => (
                                <SelectItem key={op.id} value={op.id}>
                                  {op.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {/* R5: Motivo obrigatório ao transferir responsável do card pelo painel lateral do chat */}
                      {requiresInlineTransferReason && (
                        <ManualTransferReasonFields
                          compact
                          reasonCode={editForm.transferReasonCode || ""}
                          reasonText={editForm.transferReasonText || ""}
                          onReasonCodeChange={(val) =>
                            setEditForm((prev) => ({ ...prev, transferReasonCode: val }))
                          }
                          onReasonTextChange={(val) =>
                            setEditForm((prev) => ({ ...prev, transferReasonText: val }))
                          }
                          disabled={isSaving}
                        />
                      )}

                      {/* Campos Personalizados Ativos do Tenant */}
                      {customFieldDefinitions.some(
                        (def) =>
                          !isCustomFieldInactive(def) &&
                          doesDealFieldApplyToPipeline(def, editForm.pipelineId),
                      ) && (
                        <div className="space-y-2 border-t border-border/60 pt-2.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                            Campos Personalizados
                          </span>

                          {customFieldDefinitions
                            .filter(
                              (def) =>
                                !isCustomFieldInactive(def) &&
                                doesDealFieldApplyToPipeline(def, editForm.pipelineId),
                            )
                            .map((field) => {
                              const val =
                                editForm.customFields[field.id] ??
                                editForm.customFields[field.name] ??
                                "";
                              const options = normalizeFieldOptions(field.options);

                              if (field.fieldType === "single") {
                                const singleValue =
                                  typeof val === "string" && val.trim() !== ""
                                    ? val
                                    : Array.isArray(val) && val[0]
                                      ? String(val[0])
                                      : "__none__";
                                return (
                                  <div key={field.id} className="space-y-1">
                                    <label className="text-[9px] font-bold text-muted-foreground uppercase">
                                      {field.name}
                                    </label>
                                    <Select
                                      value={singleValue}
                                      onValueChange={(newVal) =>
                                        setEditForm((prev) => ({
                                          ...prev,
                                          customFields: {
                                            ...prev.customFields,
                                            [field.id]: newVal === "__none__" ? "" : newVal,
                                          },
                                        }))
                                      }
                                    >
                                      <SelectTrigger className="h-8 w-full bg-card text-xs">
                                        <SelectValue placeholder="Selecione uma opção..." />
                                      </SelectTrigger>
                                      <SelectContent>
                                        <SelectItem value="__none__">Não informado</SelectItem>
                                        {options.map((opt: any) => {
                                          const optId = typeof opt === "string" ? opt : opt.id || opt.value;
                                          const optLabel = typeof opt === "string" ? opt : opt.label || opt.value;
                                          if (!optId) return null;
                                          return (
                                            <SelectItem key={optId} value={optId}>
                                              {optLabel}
                                            </SelectItem>
                                          );
                                        })}
                                      </SelectContent>
                                    </Select>
                                  </div>
                                );
                              }

                              if (field.fieldType === "multiple") {
                                const selectedValues: string[] = Array.isArray(val)
                                  ? val.map(String)
                                  : typeof val === "string" && val.trim()
                                    ? [val.trim()]
                                    : [];
                                return (
                                  <div key={field.id} className="space-y-1">
                                    <label className="text-[9px] font-bold text-muted-foreground uppercase">
                                      {field.name}
                                    </label>
                                    <div className="flex flex-wrap gap-1.5 rounded-lg border border-border bg-card p-2">
                                      {options.length === 0 ? (
                                        <span className="text-[10px] text-muted-foreground italic">
                                          Nenhuma opção cadastrada
                                        </span>
                                      ) : (
                                        options.map((opt: any) => {
                                          const optId = typeof opt === "string" ? opt : opt.id || opt.value;
                                          const optLabel = typeof opt === "string" ? opt : opt.label || opt.value;
                                          if (!optId) return null;
                                          const isChecked = selectedValues.includes(optId);
                                          return (
                                            <button
                                              key={optId}
                                              type="button"
                                              onClick={() => {
                                                const next = isChecked
                                                  ? selectedValues.filter((item) => item !== optId)
                                                  : [...selectedValues, optId];
                                                setEditForm((prev) => ({
                                                  ...prev,
                                                  customFields: {
                                                    ...prev.customFields,
                                                    [field.id]: next,
                                                  },
                                                }));
                                              }}
                                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold transition cursor-pointer ${
                                                isChecked
                                                  ? "border-primary bg-primary/10 text-primary"
                                                  : "border-border bg-muted/20 text-muted-foreground hover:text-foreground"
                                              }`}
                                            >
                                              {isChecked && <Check className="h-2.5 w-2.5 shrink-0" />}
                                              <span>{optLabel}</span>
                                            </button>
                                          );
                                        })
                                      )}
                                    </div>
                                  </div>
                                );
                              }

                              if (field.fieldType === "date") {
                                return (
                                  <div key={field.id} className="space-y-1">
                                    <label className="text-[9px] font-bold text-muted-foreground uppercase">
                                      {field.name}
                                    </label>
                                    <SystemDateTimePicker
                                      mode="date"
                                      allowClear
                                      value={typeof val === "string" ? val : ""}
                                      onChange={(nextVal) =>
                                        setEditForm((prev) => ({
                                          ...prev,
                                          customFields: { ...prev.customFields, [field.id]: nextVal },
                                        }))
                                      }
                                      tooltip={`Selecionar data para ${field.name}`}
                                    />
                                  </div>
                                );
                              }

                              if (field.fieldType === "number") {
                                return (
                                  <div key={field.id} className="space-y-1">
                                    <label className="text-[9px] font-bold text-muted-foreground uppercase">
                                      {field.name}
                                    </label>
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      value={val !== null && val !== undefined ? String(val) : ""}
                                      onChange={(e) => {
                                        const raw = e.target.value;
                                        if (raw !== "" && !/^-?\d*([.,]\d*)?$/.test(raw)) return;
                                        setEditForm((prev) => ({
                                          ...prev,
                                          customFields: { ...prev.customFields, [field.id]: raw },
                                        }));
                                      }}
                                      className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                                      placeholder="0"
                                    />
                                  </div>
                                );
                              }

                              return (
                                <div key={field.id} className="space-y-1">
                                  <label className="text-[9px] font-bold text-muted-foreground uppercase">
                                    {field.name}
                                  </label>
                                  <input
                                    type="text"
                                    value={val !== null && val !== undefined ? String(val) : ""}
                                    onChange={(e) =>
                                      setEditForm((prev) => ({
                                        ...prev,
                                        customFields: { ...prev.customFields, [field.id]: e.target.value },
                                      }))
                                    }
                                    className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                                    placeholder="Preencher campo..."
                                  />
                                </div>
                              );
                            })}
                        </div>
                      )}

                      {/* Botões de Ação na Edição */}
                      <div className="flex items-center gap-2 pt-2">
                        <button
                          type="button"
                          onClick={handleCancelEdit}
                          disabled={isSaving}
                          className="flex-1 h-8 rounded-xl border border-border text-xs font-bold text-foreground hover:bg-muted transition cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <SystemTooltip content={saveButtonTooltip}>
                          <button
                            type="button"
                            data-training-save="true"
                            onClick={() => handleSaveEdit(deal.id)}
                            disabled={isSaving || isSaveBlockedByTransferReason}
                            className="flex-1 h-8 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition cursor-pointer flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                            <span>Salvar</span>
                          </button>
                        </SystemTooltip>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* ── MODO VISUALIZAÇÃO DO CARD (ENRIQUECIDO E ELEGANTE) ── */
                  <div className="space-y-2.5">
                    {/* Linha Superior: Status, Protocolo/Prioridade (Pós-Venda) ou Rating (Comercial) e Ações */}
                    <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        {renderStatusBadge(deal.status, dealPipelineMode)}

                        {isServiceDeal ? (
                          <>
                            {deal.protocolNumber && (
                              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[9px] font-bold text-foreground border border-border/60">
                                #{deal.protocolNumber}
                              </span>
                            )}
                            {dealPriorityMeta && (
                              <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-bold ${dealPriorityMeta.badgeClass}`}>
                                <span className={`h-1.5 w-1.5 rounded-full ${dealPriorityMeta.dotClass}`} />
                                {dealPriorityMeta.shortLabel}
                              </span>
                            )}
                          </>
                        ) : (
                          /* Estrelas de Qualificação */
                          deal.rating > 0 && (
                            <div className="flex items-center gap-0.5">
                              {Array.from({ length: Math.min(deal.rating, 5) }).map((_, i) => (
                                <Star key={i} className="h-2.5 w-2.5 fill-primary text-primary" />
                              ))}
                            </div>
                          )
                        )}
                      </div>

                      {/* Barra de Ações Rápidas + Botão "Escolher essa" */}
                      <div className="flex flex-wrap items-center gap-1 min-w-0 max-w-full ml-auto">
                        {(deal.status === "open" || deal.status === "paused") && (
                          isCurrentDeal ? (
                            <span className="inline-flex items-center gap-1 rounded-lg bg-red-600/15 border border-red-500/40 px-2 md:px-2.5 py-1 text-[10px] md:text-[11px] font-bold text-red-500 mr-0.5 max-w-full">
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                              <span className="truncate">Negociação atual</span>
                            </span>
                          ) : (
                            <SystemTooltip content="Definir esta oportunidade como a negociação atual deste atendimento">
                              <button
                                type="button"
                                onClick={() => void handleSelectAsCurrentDeal(deal)}
                                disabled={
                                  selectingDealId !== null ||
                                  (dealContext.data?.editable === false && deal.isLinked !== false)
                                }
                                className="inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-lg bg-red-600 hover:bg-red-700 active:bg-red-800 px-2.5 py-1 text-[11px] font-bold text-white shadow-xs transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed mr-0.5"
                              >
                                {selectingDealId === deal.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                                ) : (
                                  <Check className="h-3 w-3 shrink-0" />
                                )}
                                <span>Escolher essa</span>
                              </button>
                            </SystemTooltip>
                          )
                        )}

                        {!readOnly && (
                        <SystemTooltip content="Editar informações deste card">
                          <button
                            type="button"
                            onClick={() => handleStartEdit(deal)}
                            aria-label="Editar negociação"
                            className="inline-flex min-h-9 min-w-9 md:min-h-0 md:min-w-0 items-center justify-center p-1 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                          >
                            <Pencil className="h-3.5 w-3.5 md:h-3 md:w-3" />
                          </button>
                        </SystemTooltip>
                        )}

                        <SystemTooltip content="Abrir negociação no CRM">
                          <AppNavLink
                            href={buildDealRoutePath(deal.id, { from: "chat" })}
                            onNavigate={() =>
                              navigate({
                                to: "/crm/deals/$dealId",
                                params: { dealId: deal.id },
                                search: { from: "chat" },
                              })
                            }
                            aria-label="Abrir negociação no CRM"
                            className="inline-flex min-h-9 min-w-9 md:min-h-0 md:min-w-0 items-center justify-center p-1 rounded-lg text-muted-foreground hover:bg-muted hover:text-primary transition cursor-pointer"
                          >
                            <ExternalLink className="h-3.5 w-3.5 md:h-3 md:w-3" />
                          </AppNavLink>
                        </SystemTooltip>

                        {!readOnly && deal.isLinked !== false && <SystemTooltip content="Desvincular negociação deste atendimento">
                          <button
                            type="button"
                            onClick={() => handleUnlink(deal.id)}
                            aria-label="Desvincular negociação"
                            className="inline-flex min-h-9 min-w-9 md:min-h-0 md:min-w-0 items-center justify-center p-1 rounded-lg text-muted-foreground/60 hover:text-red-500 hover:bg-red-500/10 transition cursor-pointer"
                          >
                            <Unlink className="h-3.5 w-3.5 md:h-3 md:w-3" />
                          </button>
                        </SystemTooltip>}
                      </div>
                    </div>

                    {/* Título da Oportunidade */}
                    <div>
                      <AppNavLink
                        href={buildDealRoutePath(deal.id, { from: "chat" })}
                        onNavigate={() =>
                          navigate({
                            to: "/crm/deals/$dealId",
                            params: { dealId: deal.id },
                            search: { from: "chat" },
                          })
                        }
                        className="block text-xs font-bold text-foreground leading-snug hover:text-primary transition-colors cursor-pointer"
                      >
                        {deal.title}
                      </AppNavLink>
                    </div>

                    {/* Grade de Detalhes Básicos (Empresa, Valor, Funil/Etapa, Responsável) */}
                    <div className="grid grid-cols-2 gap-2 bg-muted/30 p-2.5 rounded-xl border border-border/50 text-[11px]">
                      {/* Empresa */}
                      <div className="space-y-0.5 min-w-0">
                        <span className="text-[9px] text-muted-foreground uppercase font-bold flex items-center gap-1">
                          <Building2 className="h-2.5 w-2.5 shrink-0" />
                          Empresa
                        </span>
                        <SystemTooltip content={deal.accountName || "Sem empresa associada"}>
                          <span className="text-xs font-semibold text-foreground truncate block cursor-default">
                            {deal.accountName || "Sem empresa"}
                          </span>
                        </SystemTooltip>
                      </div>

                      {/* SLA (Pós-Venda) ou Valor (Comercial) */}
                      <div className="space-y-0.5">
                        {isServiceDeal ? (
                          <>
                            <span className="text-[9px] text-muted-foreground uppercase font-bold flex items-center gap-1">
                              <Activity className="h-2.5 w-2.5 shrink-0 text-primary" />
                              SLA
                            </span>
                            <span
                              className={`text-xs font-bold block ${
                                dealSlaSnapshot?.state === "breached" || dealSlaSnapshot?.state === "missed"
                                  ? "text-primary"
                                  : dealSlaSnapshot?.state === "warning"
                                    ? "text-amber-600 dark:text-amber-400"
                                    : !dealSlaSnapshot || dealSlaSnapshot.state === "paused" || dealSlaSnapshot.state === "none"
                                      ? "text-muted-foreground"
                                      : "text-foreground"
                              }`}
                            >
                              {dealSlaSnapshot?.shortLabel || "Sem SLA"}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="text-[9px] text-muted-foreground uppercase font-bold flex items-center gap-1">
                              <DollarSign className="h-2.5 w-2.5 shrink-0 text-primary" />
                              Valor
                            </span>
                            <span className="text-xs font-bold text-primary block">
                              {formattedValue}
                            </span>
                          </>
                        )}
                      </div>

                      {/* Funil e Etapa */}
                      <div className="space-y-0.5 min-w-0 col-span-2 border-t border-border/40 pt-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[9px] text-muted-foreground uppercase font-bold">
                            Funil & Etapa
                          </span>
                          <span className="text-[10px] font-semibold text-foreground truncate">
                            {deal.pipelineName || "Funil Comercial"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: deal.stageColor || "var(--primary)" }}
                          />
                          <span className="text-xs font-medium text-foreground truncate">
                            {deal.stageName || "Etapa inicial"}
                          </span>
                        </div>
                      </div>

                      {/* Responsável */}
                      {deal.operatorName && (
                        <div className="space-y-0.5 min-w-0 col-span-2 border-t border-border/40 pt-1.5 flex items-center justify-between text-[10px]">
                          <span className="text-muted-foreground flex items-center gap-1 font-semibold">
                            <User className="h-2.5 w-2.5 shrink-0" />
                            Responsável:
                          </span>
                          <span className="font-bold text-foreground truncate">
                            {deal.operatorName}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Campos Personalizados (Estilo RD CRM, Enxuto e Detalhado) */}
                    {filledCustomFields.length > 0 ? (
                      <div className="border-t border-border/50 pt-2 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[9px] font-bold uppercase tracking-wider text-muted-foreground">
                            Campos Personalizados ({filledCustomFields.length})
                          </span>
                          {filledCustomFields.length > 2 && (
                            <button
                              type="button"
                              onClick={() => toggleExpand(deal.id)}
                              className="inline-flex items-center gap-0.5 text-[10px] font-bold text-primary hover:underline cursor-pointer"
                            >
                              <span>{isExpanded ? "Recolher" : `Ver mais (${filledCustomFields.length - 2})`}</span>
                              {isExpanded ? <ChevronUp className="h-2.5 w-2.5" /> : <ChevronDown className="h-2.5 w-2.5" />}
                            </button>
                          )}
                        </div>

                        {/* Listagem dos Campos Preenchidos */}
                        <div className="space-y-1">
                          {(isExpanded ? filledCustomFields : filledCustomFields.slice(0, 2)).map(
                            ({ def, value }) => (
                              <div
                                key={def.id}
                                className="flex items-start justify-between gap-2 text-[10px] py-0.5 border-b border-border/30 last:border-0"
                              >
                                <span className="text-muted-foreground font-semibold shrink-0 flex items-center gap-1">
                                  <span>{def.name}:</span>
                                  {isCustomFieldInactive(def) && (
                                    <span className="rounded border border-border/80 bg-muted px-1 py-0.2 text-[8px] font-semibold uppercase text-muted-foreground">
                                      Inativo
                                    </span>
                                  )}
                                </span>
                                <SystemTooltip content={value || ""}>
                                  <span className="font-bold text-foreground text-right truncate max-w-[65%] cursor-default">
                                    {value}
                                  </span>
                                </SystemTooltip>
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="border-t border-border/40 pt-1 flex items-center justify-between text-[10px]">
                        <span className="text-muted-foreground/60 italic">Nenhum campo personalizado</span>
                        <button
                          type="button"
                          onClick={() => handleStartEdit(deal)}
                          className="font-bold text-primary hover:underline cursor-pointer"
                        >
                          + Preencher
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Modal Detalhado para Vincular Negociação Existente */}
      <ContactDealModal
        open={isLinkingOpen}
        onOpenChange={setIsLinkingOpen}
        value={{}}
        onChange={() => {}}
        confirmLabel="Vincular Negociação ao Atendimento"
        contactContext={{
          contactId: contactId || contactInfo?.id || null,
          name: contactInfo?.name || customerName || undefined,
          accountId: contactInfo?.accountId || null,
          accountName: contactInfo?.accountName || null,
        }}
        onConfirm={async (confirmedSelection: ContactDealInput, meta) => {
          if (confirmedSelection.dealId) {
            await handleLinkExistingDeal(
              meta || {
                id: confirmedSelection.dealId,
                title: "Negociação selecionada",
              },
            );
          } else if (confirmedSelection.newDeal) {
            try {
              const res = await fetch("/api/crm/deals", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  ...confirmedSelection.newDeal,
                  contactId: contactId || contactInfo?.id || undefined,
                  accountId: contactInfo?.accountId || undefined,
                  conversationId,
                }),
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data.error || "Falha ao criar e vincular negociação.");
              const createdDealId = data?.deal?.id || data?.id;
              if (createdDealId && tenant && currentOperatorId) {
                try {
                  const freshCtx = await fetchDealContext(tenant, currentOperatorId, conversationId);
                  if (!freshCtx.hasCurrentDeal && freshCtx.editable) {
                    const patchRes = await fetch(
                      `/api/chats/${encodeURIComponent(conversationId)}/deal-context`,
                      {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          dealId: createdDealId,
                          expectedVersion: freshCtx.version,
                        }),
                      },
                    );
                    const patchData = await patchRes.json().catch(() => ({}));
                    if (patchRes.ok) {
                      markConversationDealSatisfied(conversationId, {
                        id: createdDealId,
                        title: confirmedSelection.newDeal.title || "Nova negociação",
                        version: patchData?.version,
                      });
                    }
                  } else if (freshCtx.hasCurrentDeal || freshCtx.gracePeriodActive) {
                    markConversationDealSatisfied(conversationId);
                  }
                } catch {}
              }
              toast.success("Nova negociação criada e vinculada com sucesso!");
              setIsLinkingOpen(false);
              await Promise.all([fetchLinkedDeals(true), dealContext.refresh()]);
              window.dispatchEvent(new Event("conversation-deal-context-changed"));
            } catch (e: any) {
              toast.error(e.message || "Erro ao criar negociação.");
            }
          }
        }}
      />

      {/* Modal de Criação de Negociação a partir do Chat */}
      <CreateDealDialog
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        offerUseAsCurrent
        onSuccess={async (newDeal, createAnother, useAsCurrent) => {
          await fetchLinkedDeals(true);
          if (useAsCurrent || !dealContext.data?.hasCurrentDeal) {
            try {
              const context = await fetchDealContext(tenant!, currentOperatorId!, conversationId);
              if (useAsCurrent || (!context.hasCurrentDeal && context.editable)) {
                const res = await fetch(`/api/chats/${encodeURIComponent(conversationId)}/deal-context`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dealId: newDeal.id, expectedVersion: context.version }) });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || "Não foi possível selecionar o card criado.");
                markConversationDealSatisfied(conversationId, {
                  id: newDeal.id,
                  title: newDeal.title || "Nova negociação",
                  version: data?.version,
                });
              }
            } catch (error) {
              if (useAsCurrent) {
                toast.error(`Card criado. ${error instanceof Error ? error.message : "Selecione a negociação atual no atendimento."}`);
              }
            }
          }
          await dealContext.refresh();
          window.dispatchEvent(new Event("conversation-deal-context-changed"));
          if (!createAnother) {
            navigate({
              to: "/crm/deals/$dealId",
              params: { dealId: newDeal.id },
              search: { from: "chat" },
            });
          }
        }}
        pipelines={pipelines}
        operators={operators}
        defaultContactId={contactId || contactInfo?.id}
        defaultConversationId={conversationId}
        defaultAccountName={customerName}
        currentOperatorId={currentOperatorId}
      />
    </div>
  );
}
