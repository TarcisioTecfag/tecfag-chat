import React, { useState, useEffect } from "react";
import {
  X,
  Plus,
  Building2,
  DollarSign,
  Star,
  User,
  FileText,
  Layers,
  CheckCircle2,
  Loader2,
  Phone,
  Mail,
  Search,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { AccountPicker } from "./AccountPicker";
import { CustomFieldsEditor } from "./CustomFieldsEditor";
import { CatalogSelect } from "./CatalogSelect";
import {
  ContactPhonesEditor,
  createEmptyContactPhoneInput,
} from "./ContactPhonesEditor";
import { PhoneContactSuggestions } from "./PhoneContactSuggestions";
import type { ContactPhoneInput } from "@/lib/contact-phone-types";
import type { CrmAccountDTO } from "../../lib/crm/crm-types";
import {
  formatAccountDocumentInput,
  getInlineDocumentMismatch,
  validateAccountDocument,
  validateCnpj,
} from "../../lib/crm/account-validation";
import {
  useCheckDuplicateDocument,
  findDuplicateAccountByDocument,
} from "../../lib/crm/use-check-duplicate-document";
import { fetchCnpjInfo, type CnpjFullDetails } from "../../lib/valentina/cnpj-service";
import {
  buildAccountAddressFromCnpjDetails,
  createEmptyCnpjDetails,
} from "../../lib/crm/cnpj-account-mapper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { SystemTooltip } from "@/components/ui/tooltip";
import { SystemDateTimePicker } from "@/components/ui/system-date-time-picker";
import { PhoneCountryInput } from "@/components/ui/phone-country-input";
import { maskPhone, normalizeCanonicalPhone } from "@/lib/utils";
import {
  SERVICE_PRIORITY_OPTIONS,
  isServicePipeline,
  type PipelineMode,
  type ServicePriority,
} from "@/lib/crm/service-pipeline-policy";

interface StageOption {
  id: string;
  name: string;
  requiredFields?: string[];
}

interface PipelineOption {
  id: string;
  name: string;
  mode?: PipelineMode | string | null;
  stages: StageOption[];
}

interface OperatorOption {
  id: string;
  name: string;
}

interface CreateDealDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newDeal: any, createAnother: boolean, useAsCurrent?: boolean) => void | Promise<void>;
  offerUseAsCurrent?: boolean;
  pipelines: PipelineOption[];
  operators: OperatorOption[];
  defaultPipelineId?: string;
  defaultStageId?: string;
  defaultContactId?: string;
  defaultConversationId?: string;
  defaultAccountName?: string;
  currentOperatorId?: string;
}

// Máscaras de documento
function maskCpf(val: string): string {
  const digits = val.replace(/\D/g, "").slice(0, 11);
  return digits
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
}

function maskCnpj(val: string): string {
  const digits = val.replace(/\D/g, "").slice(0, 14);
  return digits
    .replace(/(\d{2})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1/$2")
    .replace(/(\d{4})(\d{1,2})$/, "$1-$2");
}

export function CreateDealDialog({
  isOpen,
  onClose,
  onSuccess,
  offerUseAsCurrent = false,
  pipelines,
  operators,
  defaultPipelineId,
  defaultStageId,
  defaultContactId,
  defaultConversationId,
  defaultAccountName,
  currentOperatorId,
}: CreateDealDialogProps) {
  const [title, setTitle] = useState("");
  const [useAsCurrent, setUseAsCurrent] = useState(false);
  const [pipelineId, setPipelineId] = useState(defaultPipelineId || pipelines[0]?.id || "");
  const [stageId, setStageId] = useState(defaultStageId || "");
  const [value, setValue] = useState("");
  const [source, setSource] = useState(defaultConversationId ? "chat" : "");
  const [campaign, setCampaign] = useState("");
  const [accountSegment, setAccountSegment] = useState("");
  const [selectedContacts, setSelectedContacts] = useState<
    Array<{ id: string; name: string; phone?: string | null; email?: string | null; accountId?: string | null }>
  >(defaultContactId ? [{ id: defaultContactId, name: "Contato do atendimento vinculado" }] : []);
  const [isAddingMoreContact, setIsAddingMoreContact] = useState(false);
  const [isCreatingNewContact, setIsCreatingNewContact] = useState(false);
  const [newContactName, setNewContactName] = useState("");
  const [newContactPhones, setNewContactPhones] = useState<ContactPhoneInput[]>([
    createEmptyContactPhoneInput("commercial", true),
  ]);
  const [newContactEmail, setNewContactEmail] = useState("");
  const [newContactCustomFields, setNewContactCustomFields] = useState<Record<string, unknown>>({});
  const [contactQuery, setContactQuery] = useState("");
  const [contactResults, setContactResults] = useState<Array<{ id: string; name: string; phone: string | null; email: string | null; accountId: string | null }>>([]);
  const [rating, setRating] = useState<number>(3);
  const [servicePriority, setServicePriority] = useState<ServicePriority>("normal");
  const [slaDueAt, setSlaDueAt] = useState<string>("");
  const [operatorId, setOperatorId] = useState(currentOperatorId || "");

  // Cliente / Comprador
  const [selectedAccount, setSelectedAccount] = useState<CrmAccountDTO | null>(null);
  const [isCreatingNewAccount, setIsCreatingNewAccount] = useState(false);
  const [contactOriginalAccount, setContactOriginalAccount] = useState<{ id: string; name: string } | null>(null);
  const [pendingAccountReplacement, setPendingAccountReplacement] = useState<{
    newAccount: CrmAccountDTO;
    contactName: string;
  } | null>(null);
  const [hasAccount, setHasAccount] = useState(!!defaultAccountName);
  const [accountType, setAccountType] = useState<"person" | "company">("company");
  const [accountName, setAccountName] = useState(defaultAccountName || "");
  const [accountTradeName, setAccountTradeName] = useState("");
  const [accountDocument, setAccountDocument] = useState("");
  const [accountPhone, setAccountPhone] = useState("");
  const [accountEmail, setAccountEmail] = useState("");

  const { duplicateAccount } = useCheckDuplicateDocument(
    accountDocument,
    isCreatingNewAccount && isOpen,
  );

  const [note, setNote] = useState("");
  const [dealCustomFields, setDealCustomFields] = useState<Record<string, unknown>>({});
  const [accountCustomFields, setAccountCustomFields] = useState<Record<string, unknown>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const showContactSearch = !isCreatingNewContact && (selectedContacts.length === 0 || isAddingMoreContact);

  useEffect(() => {
    if (defaultContactId) {
      setSelectedContacts([{ id: defaultContactId, name: "Contato do atendimento vinculado" }]);
    } else {
      setSelectedContacts([]);
    }
    setSelectedAccount(null);
    setContactOriginalAccount(null);
    setPendingAccountReplacement(null);
    setIsAddingMoreContact(false);
    setIsCreatingNewContact(false);
    setNewContactName("");
    setNewContactPhones([createEmptyContactPhoneInput("commercial", true)]);
    setNewContactEmail("");
    setNewContactCustomFields({});
    if (defaultConversationId) setSource("chat");
  }, [defaultContactId, defaultConversationId]);

  useEffect(() => {
    if (!isOpen || !showContactSearch || contactQuery.trim().length < 2) {
      setContactResults([]);
      return;
    }
    const timer = setTimeout(() => {
      fetch(`/api/crm/contacts?search=${encodeURIComponent(contactQuery.trim())}`)
        .then((response) => response.ok ? response.json() : { contacts: [] })
        .then((data) => {
          const list: Array<{ id: string; name: string; phone: string | null; email: string | null; accountId: string | null }> = data.contacts || [];
          const existingIds = new Set(selectedContacts.map((c) => c.id));
          setContactResults(list.filter((c) => !existingIds.has(c.id)));
        })
        .catch(() => setContactResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [contactQuery, isOpen, showContactSearch, selectedContacts]);

  const applyContactAccountToDeal = (
    contactId: string,
    contactNameLabel?: string,
    options?: { silent?: boolean },
  ) => {
    if (!contactId) return;
    fetch(`/api/contacts/${encodeURIComponent(contactId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.name) {
          setSelectedContacts((prev) =>
            prev.map((c) =>
              c.id === contactId
                ? {
                    ...c,
                    name: data.name,
                    phone: data.phone ?? c.phone,
                    email: data.email ?? c.email,
                    accountId: data.account?.id || c.accountId,
                  }
                : c,
            ),
          );
        }
        if (data?.account && data.account.id) {
          setContactOriginalAccount({ id: data.account.id, name: data.account.name });
          if (!selectedAccount && !isCreatingNewAccount) {
            setSelectedAccount(data.account);
            setHasAccount(true);
            if (!options?.silent) {
              toast.info(`Empresa "${data.account.name}" vinculada automaticamente pelo contato.`);
            }
          } else if (selectedAccount && selectedAccount.id !== data.account.id) {
            setPendingAccountReplacement({
              newAccount: data.account,
              contactName: data.name || contactNameLabel || "selecionado",
            });
          }
        }
      })
      .catch((err) => console.error("Erro ao carregar contato no dialog:", err));
  };

  const applyAccountContactsToDeal = (account: CrmAccountDTO | null) => {
    if (!account || !account.id) return;
    fetch(`/api/crm/accounts/${encodeURIComponent(account.id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const accountContacts: Array<{ id: string; name: string; phone?: string | null; email?: string | null }> =
          Array.isArray(data?.contacts) ? data.contacts : [];
        if (accountContacts.length > 0) {
          setSelectedContacts((prev) => {
            const existingIds = new Set(prev.map((c) => c.id));
            const toAdd = accountContacts
              .filter((c) => c.id && !existingIds.has(c.id))
              .map((c) => ({
                id: c.id,
                name: c.name || "Contato sem nome",
                phone: c.phone || null,
                email: c.email || null,
                accountId: account.id,
              }));
            if (toAdd.length > 0) {
              toast.info(
                toAdd.length === 1
                  ? `Contato "${toAdd[0].name}" vinculado automaticamente pela empresa.`
                  : `${toAdd.length} contatos vinculados automaticamente pela empresa.`,
              );
              return [...prev, ...toAdd];
            }
            return prev;
          });
        }
      })
      .catch((err) => console.error("Erro ao carregar contatos da empresa:", err));
  };

  // Busca conta vinculada ao contato pré-selecionado somente quando o modal é aberto
  useEffect(() => {
    if (isOpen && defaultContactId) {
      applyContactAccountToDeal(defaultContactId, undefined, { silent: true });
    }
  }, [isOpen, defaultContactId]);

  // Sincroniza pipeline e estágios
  useEffect(() => {
    if (defaultPipelineId) {
      setPipelineId(defaultPipelineId);
    } else if (pipelines.length > 0 && !pipelineId) {
      setPipelineId(pipelines[0].id);
    }
  }, [defaultPipelineId, pipelines]);

  const activePipeline = pipelines.find((p) => p.id === pipelineId) || pipelines[0];
  const isServiceMode = isServicePipeline(activePipeline);
  const stages = activePipeline?.stages || [];

  useEffect(() => {
    if (defaultStageId && stages.some((s) => s.id === defaultStageId)) {
      setStageId(defaultStageId);
    } else if (stages.length > 0 && (!stageId || !stages.some((s) => s.id === stageId))) {
      setStageId(stages[0].id);
    }
  }, [pipelineId, defaultStageId, stages]);

  useEffect(() => {
    if (defaultAccountName) {
      setAccountName(defaultAccountName);
      setHasAccount(true);
    }
  }, [defaultAccountName]);

  useEffect(() => {
    if (currentOperatorId && !operatorId) {
      setOperatorId(currentOperatorId);
    }
  }, [currentOperatorId]);

  const divergentWarning =
    contactOriginalAccount &&
    selectedAccount &&
    contactOriginalAccount.id !== selectedAccount.id
      ? `Atenção: Este contato está associado à empresa "${contactOriginalAccount.name}". A negociação será criada para "${selectedAccount.name}", preservando o histórico e os vínculos existentes sem sobrescrevê-los.`
      : null;

  const [accountCnpjDetails, setAccountCnpjDetails] = useState<CnpjFullDetails>(() =>
    createEmptyCnpjDetails(),
  );

  const handleDocumentChange = (val: string) => {
    const prevDigits = accountDocument.replace(/\D/g, "");
    const nextFormatted = formatAccountDocumentInput(val, accountType);
    const nextDigits = nextFormatted.replace(/\D/g, "");
    setAccountDocument(nextFormatted);
    if (
      accountType === "company" &&
      nextDigits.length === 14 &&
      nextDigits !== prevDigits &&
      validateCnpj(nextDigits)
    ) {
      void (async () => {
        try {
          const existing = await findDuplicateAccountByDocument(nextDigits);
          if (existing) {
            return;
          }
          const info = await fetchCnpjInfo(nextDigits);
          if (info && info.valid && info.details) {
            const d = info.details;
            if (d.razaoSocial) setAccountName((prev) => d.razaoSocial || prev);
            if (d.nomeFantasia) setAccountTradeName((prev) => d.nomeFantasia || prev);
            if (d.telefone) setAccountPhone((prev) => d.telefone || prev);
            if (d.email) setAccountEmail((prev) => d.email || prev);
            setAccountCnpjDetails((prev) => ({ ...prev, ...d }));
            toast.success("Dados da Receita Federal preenchidos automaticamente!");
          }
        } catch {
          // Silencioso no auto-lookup
        }
      })();
    }
  };

  const handleTypeChange = (newType: "person" | "company") => {
    setAccountType(newType);
    setAccountDocument((prev) => (prev ? formatAccountDocumentInput(prev, newType) : ""));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const createAnother = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-create-another") === "true";
    if (!title.trim()) {
      toast.error(isServiceMode ? "Por favor, informe o assunto / título do chamado." : "Por favor, informe o título da negociação.");
      return;
    }
    if (!stageId) {
      toast.error(isServiceMode ? "Selecione a etapa inicial do chamado." : "Selecione a etapa inicial da negociação.");
      return;
    }

    if (selectedContacts.length === 0 && !isCreatingNewContact) {
      toast.error(
        isServiceMode
          ? "Vincule um contato existente ou cadastre um novo contato para abrir o chamado."
          : "Vincule um contato existente ou cadastre um novo contato para criar a negociação.",
      );
      return;
    }
    if (isCreatingNewContact && !newContactName.trim()) {
      toast.error("Informe o nome completo do contato para vinculá-lo à negociação.");
      return;
    }

    const cleanDoc = accountDocument.replace(/\D/g, "");
    if (!selectedAccount && hasAccount && isCreatingNewAccount) {
      if (duplicateAccount) {
        toast.error(
          `Já existe uma empresa cadastrada com este ${accountType === "company" ? "CNPJ" : "CPF"} (${duplicateAccount.name}).`,
        );
        return;
      }
      if (!accountName.trim()) {
        toast.error("Informe a razão social ou nome completo do cliente.");
        return;
      }
      const docValidation = validateAccountDocument(accountType, accountDocument);
      if (!docValidation.valid) {
        toast.error(docValidation.error || "Documento inválido.");
        return;
      }
    }

    setIsSubmitting(true);
    try {
      // Valor comercial: se em branco, envia null; se preenchido, converte
      let dealValue: number | null = null;
      if (value.trim()) {
        const parsed = parseFloat(value.replace(/\./g, "").replace(",", "."));
        if (!isNaN(parsed)) {
          dealValue = parsed;
        }
      }

      // Payload atômico: cria conta + contato (quando novo) + negociação + nota na mesma transação
      const validNewPhones = isCreatingNewContact
        ? newContactPhones.filter((p) => (p.phone || "").replace(/\D/g, "").length > 0)
        : [];
      const primaryNewPhone =
        (validNewPhones.find((p) => p.isPrimary) || validNewPhones[0])?.phone || undefined;

      const payload: any = {
        title: title.trim(),
        pipelineId,
        stageId,
        operatorId: operatorId || null,
        value: isServiceMode ? null : dealValue,
        rating: isServiceMode ? null : rating,
        ...(isServiceMode
          ? {
              servicePriority,
              ...(slaDueAt ? { slaDueAt } : {}),
            }
          : {}),
        source: source || undefined,
        campaign: isServiceMode ? undefined : campaign.trim() || undefined,
        contactId: selectedContacts[0]?.id || undefined,
        contactIds: selectedContacts.length > 0 ? selectedContacts.map((c) => c.id) : undefined,
        ...(isCreatingNewContact && newContactName.trim()
          ? {
              contact: {
                name: newContactName.trim(),
                phone: primaryNewPhone,
                ...(validNewPhones.length > 0 ? { phones: validNewPhones } : {}),
                email: newContactEmail.trim() || undefined,
                customFields:
                  Object.keys(newContactCustomFields).length > 0
                    ? newContactCustomFields
                    : undefined,
              },
            }
          : {}),
        conversationId: defaultConversationId || undefined,
        initialNote: note.trim() || undefined,
        customFields: dealCustomFields,
      };

      if (selectedAccount) {
        payload.accountId = selectedAccount.id;
      } else if (hasAccount && isCreatingNewAccount && accountName.trim()) {
        payload.account = {
          name: accountName.trim(),
          type: accountType,
          tradeName: accountTradeName.trim() || undefined,
          segment: accountType === "company" ? accountSegment || undefined : undefined,
          document: cleanDoc || undefined,
          phone: normalizeCanonicalPhone(accountPhone) || undefined,
          email: accountEmail.trim() || undefined,
          address:
            accountType === "company"
              ? buildAccountAddressFromCnpjDetails(accountCnpjDetails, null)
              : undefined,
          customFields: accountCustomFields,
        };
      }

      const res = await fetch("/api/crm/deals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || "Erro ao criar negociação.");
      }

      const data = await res.json();
      toast.success(
        isServiceMode
          ? `Chamado${data.deal?.protocolNumber ? ` #${data.deal.protocolNumber}` : ""} aberto com sucesso!`
          : "Negociação criada com sucesso!",
      );
      await onSuccess(data.deal, createAnother, useAsCurrent);
      if (createAnother) {
        setTitle("");
        setValue("");
        setSource(defaultConversationId ? "chat" : "");
        setCampaign("");
        setNote("");
        setRating(3);
        setServicePriority("normal");
        setSlaDueAt("");
        setDealCustomFields({});
        setAccountCustomFields({});
        setIsAddingMoreContact(false);
        setIsCreatingNewContact(false);
        setNewContactName("");
        setNewContactPhones([createEmptyContactPhoneInput("commercial", true)]);
        setNewContactEmail("");
        setNewContactCustomFields({});
        setContactQuery("");
        setIsCreatingNewAccount(false);
      } else {
        onClose();
      }
    } catch (err: any) {
      console.error("[CreateDealDialog] Erro:", err);
      toast.error(err.message || "Falha ao criar negociação.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="flex h-full w-full max-w-[440px] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[440px] shadow-2xl border-l border-border"
      >
        {/* Header */}
        <SheetHeader className="flex h-16 shrink-0 flex-row items-center justify-between border-b border-border px-5 bg-card space-y-0">
          <SheetTitle id="create-deal-title" className="text-base font-bold text-foreground">
            {isServiceMode ? "Abrir Novo Chamado" : "Criar Negociação"}
          </SheetTitle>
        </SheetHeader>

        {/* Formulário */}
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="rounded-md border border-border border-l-4 border-l-primary bg-card px-3 py-2.5 text-[11px] text-foreground">
            <span className="font-semibold">
              {isServiceMode ? "Dados do chamado / atendimento" : "Dados da negociação"}
            </span>
            <p className="mt-0.5 text-muted-foreground">
              {isServiceMode
                ? "O número de protocolo e o prazo de SLA serão gerados automaticamente ao salvar."
                : "Preencha o cadastro inicial. Você poderá completar a ficha depois."}
            </p>
          </div>
          {/* Título da Negociação / Chamado */}
          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              {isServiceMode ? "Assunto / Título do chamado" : "Nome da negociação"}{" "}
              <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder={
                isServiceMode
                  ? "Ex: Seladora não aquece / Solicitação de peça em garantia"
                  : "Digite o nome da negociação"
              }
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-9 w-full rounded-lg border border-border bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              {isServiceMode ? "Canal de abertura" : "Fonte"}
            </label>
            <CatalogSelect kind="source" value={source} onChange={setSource} />
          </div>
          {!isServiceMode && (
            <div>
              <label className="block text-xs font-bold text-foreground mb-1">Campanha</label>
              <CatalogSelect kind="campaign" value={campaign} onChange={setCampaign} />
            </div>
          )}

          {/* Funil e Etapa */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-foreground mb-1">
                {isServiceMode ? "Funil de atendimento" : "Funil de vendas"}
              </label>
              <Select value={pipelineId} onValueChange={setPipelineId}>
                <SystemTooltip content={isServiceMode ? "Selecionar funil de atendimento" : "Selecionar funil de vendas"}>
                  <SelectTrigger className="h-9 w-full rounded-xl border border-border bg-muted/20 px-3 text-xs text-foreground font-semibold">
                    <SelectValue placeholder="Selecione um funil..." />
                  </SelectTrigger>
                </SystemTooltip>
                <SelectContent>
                  {pipelines.map((p) => (
                    <SelectItem key={p.id} value={p.id} className="text-xs font-medium">
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="block text-xs font-bold text-foreground mb-1">
                {isServiceMode ? "Etapa inicial do atendimento" : "Etapa do funil de vendas"}
              </label>
              <Select value={stageId} onValueChange={setStageId}>
                <SystemTooltip content="Selecionar etapa inicial do funil">
                  <SelectTrigger className="h-9 w-full rounded-xl border border-border bg-muted/20 px-3 text-xs text-foreground font-semibold">
                    <SelectValue placeholder="Selecione a etapa inicial..." />
                  </SelectTrigger>
                </SystemTooltip>
                <SelectContent>
                  {stages.map((s) => (
                    <SelectItem key={s.id} value={s.id} className="text-xs font-medium">
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Prioridade e SLA (Pós-Venda) OU Valor Comercial e Qualificação (Comercial) */}
          {isServiceMode ? (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Prioridade</label>
                <Select
                  value={servicePriority}
                  onValueChange={(val) => setServicePriority(val as ServicePriority)}
                >
                  <SystemTooltip content="Defina a criticidade operacional do chamado">
                    <SelectTrigger className="h-9 w-full rounded-xl border border-border bg-muted/20 px-3 text-xs text-foreground font-semibold">
                      <SelectValue placeholder="Selecione a prioridade..." />
                    </SelectTrigger>
                  </SystemTooltip>
                  <SelectContent>
                    {SERVICE_PRIORITY_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs font-medium">
                        <span className="inline-flex items-center gap-2">
                          <span className={`h-2 w-2 rounded-full ${opt.dotClass}`} />
                          <span>{opt.label}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-foreground">Prazo SLA (Opcional)</label>
                  <span className="text-[10px] text-muted-foreground italic">Vazio = SLA automático da etapa</span>
                </div>
                <SystemDateTimePicker
                  mode="datetime"
                  value={slaDueAt}
                  onChange={setSlaDueAt}
                  allowClear
                  placeholder="Automático pela etapa/funil"
                  tooltip="Definir prazo SLA manual para este chamado"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-foreground">Valor Comercial</label>
                  <span className="text-[10px] text-muted-foreground italic">Vazio = A combinar</span>
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-muted-foreground">
                    R$
                  </span>
                  <input
                    type="text"
                    placeholder="0,00"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    className="h-9 w-full rounded-xl border border-border bg-muted/20 pl-9 pr-3 text-xs text-foreground font-bold placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-foreground mb-1">Qualificação</label>
                <div className="flex h-9 items-center gap-1 px-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <SystemTooltip key={star} content={`Qualificação: ${star} ${star === 1 ? "estrela" : "estrelas"}`}>
                      <button
                        type="button"
                        aria-label={`${star} ${star === 1 ? "estrela" : "estrelas"}`}
                        onClick={() => setRating(star)}
                        className="p-1 hover:scale-110 transition-transform cursor-pointer"
                      >
                        <Star
                          className={`h-4 w-4 ${
                            rating >= star
                              ? "fill-primary text-primary"
                              : "text-muted-foreground/30"
                          }`}
                        />
                      </button>
                    </SystemTooltip>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Técnico / Vendedor Responsável */}
          <div>
            <label className="block text-xs font-bold text-foreground mb-1">
              {isServiceMode ? "Técnico / Responsável" : "Vendedor Responsável"}
            </label>
            <Select value={operatorId || "__none__"} onValueChange={(val) => setOperatorId(val === "__none__" ? "" : val)}>
              <SystemTooltip content={isServiceMode ? "Selecionar técnico responsável pelo chamado" : "Selecionar vendedor responsável pela negociação"}>
                <SelectTrigger className="h-9 w-full rounded-xl border border-border bg-muted/20 px-3 text-xs text-foreground font-semibold">
                  <SelectValue placeholder={isServiceMode ? "Selecione o técnico responsável..." : "Selecione o vendedor responsável..."} />
                </SelectTrigger>
              </SystemTooltip>
              <SelectContent>
                <SelectItem value="__none__" className="text-xs text-muted-foreground">
                  {isServiceMode ? "Sem técnico atribuído" : "Sem vendedor atribuído"}
                </SelectItem>
                {operators.map((op) => (
                  <SelectItem key={op.id} value={op.id} className="text-xs font-medium">
                    {op.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Seção do Cliente / Comprador */}
          <div data-tour="deal-create.account" className="border-t border-border/60 pt-3 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground block">
                Informações da empresa
              </span>
              {!isCreatingNewAccount ? (
                <button
                  type="button"
                  onClick={() => {
                    setIsCreatingNewAccount(true);
                    setSelectedAccount(null);
                    setHasAccount(true);
                  }}
                  className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
                >
                  + Adicionar empresa
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setIsCreatingNewAccount(false);
                    setAccountName("");
                    setAccountDocument("");
                  }}
                  className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                >
                  Voltar para busca
                </button>
              )}
            </div>

            {!isCreatingNewAccount ? (
              <div className="space-y-2">
                <AccountPicker
                  value={selectedAccount?.id || null}
                  selectedAccount={selectedAccount}
                  onSelectAccount={(acc) => {
                    setSelectedAccount(acc);
                    setHasAccount(!!acc);
                    if (acc) {
                      applyAccountContactsToDeal(acc);
                    }
                  }}
                  onAddNew={() => {
                    setIsCreatingNewAccount(true);
                    setSelectedAccount(null);
                    setHasAccount(true);
                  }}
                  divergentWarning={divergentWarning}
                />
              </div>
            ) : (
              <div className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-3 animate-in fade-in duration-150">
                {/* Seletor PF / PJ */}
                <div className="flex rounded-lg bg-muted/40 p-1 border border-border/60">
                  <button
                    type="button"
                    onClick={() => handleTypeChange("company")}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1 text-xs font-bold rounded-md transition-colors ${
                      accountType === "company"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Building2 className="h-3.5 w-3.5" />
                    <span>Pessoa Jurídica (PJ)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTypeChange("person")}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1 text-xs font-bold rounded-md transition-colors ${
                      accountType === "person"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <User className="h-3.5 w-3.5" />
                    <span>Pessoa Física (PF)</span>
                  </button>
                </div>

                {/* Nome / Razão Social */}
                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    {accountType === "company" ? "Razão Social / Nome da Empresa" : "Nome Completo do Cliente"} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder={accountType === "company" ? "Ex: Valem Embalagens Ltda" : "Ex: João Carlos da Silva"}
                    value={accountName}
                    onChange={(e) => setAccountName(e.target.value)}
                    className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>

                {/* Nome Fantasia (apenas PJ) */}
                {accountType === "company" && (
                  <div>
                    <label className="block text-[11px] font-semibold text-foreground mb-1">
                      Nome Fantasia (Opcional)
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Valem Válvulas"
                      value={accountTradeName}
                      onChange={(e) => setAccountTradeName(e.target.value)}
                      className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>
                )}
                {accountType === "company" && <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">Segmento</label>
                  <CatalogSelect kind="segment" value={accountSegment} onChange={setAccountSegment} />
                </div>}

                {/* Documento (CPF / CNPJ) */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-semibold text-foreground">
                      {accountType === "company" ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)"}{" "}
                      <span className="text-red-500">*</span>
                    </label>
                  </div>
                  <input
                    type="text"
                    required
                    placeholder={accountType === "company" ? "00.000.000/0000-00" : "000.000.000-00"}
                    value={accountDocument}
                    onChange={(e) => handleDocumentChange(e.target.value)}
                    className={`h-8 w-full rounded-lg border bg-card px-2.5 text-xs text-foreground font-mono placeholder:text-muted-foreground focus:outline-none focus:ring-1 ${
                      duplicateAccount
                        ? "border-rose-500 focus:ring-rose-500"
                        : "border-border focus:ring-primary"
                    }`}
                  />
                  {duplicateAccount && (
                    <div className="mt-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-[11px] text-rose-700 dark:text-rose-300 space-y-1.5">
                      <div className="flex items-start gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-rose-500" />
                        <div>
                          <p className="font-bold">
                            Já existe uma empresa cadastrada com este {accountType === "company" ? "CNPJ" : "CPF"}:{" "}
                            <span className="underline">{duplicateAccount.name}</span>
                          </p>
                          <p className="text-[10px] opacity-90 mt-0.5">
                            Não é permitido criar cadastros duplicados. Selecione a empresa já existente para prosseguir:
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const existingAcc: CrmAccountDTO = {
                            id: duplicateAccount.id,
                            name: duplicateAccount.name,
                            tradeName: duplicateAccount.tradeName || null,
                            document: duplicateAccount.document || null,
                            type: duplicateAccount.type || accountType,
                            phone: duplicateAccount.phone || null,
                            email: duplicateAccount.email || null,
                            segment: duplicateAccount.segment || null,
                          };
                          setSelectedAccount(existingAcc);
                          setHasAccount(true);
                          setIsCreatingNewAccount(false);
                          setAccountDocument("");
                          applyAccountContactsToDeal(existingAcc);
                          toast.success(`Empresa "${existingAcc.name}" aderida à negociação.`);
                        }}
                        className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[10px] font-bold text-primary-foreground hover:opacity-90 cursor-pointer"
                      >
                        Selecionar empresa existente ({duplicateAccount.name})
                      </button>
                    </div>
                  )}
                  {(() => {
                    const mismatch = getInlineDocumentMismatch(accountType, accountDocument);
                    if (!mismatch) return null;
                    return (
                      <div className="mt-1 space-y-1">
                        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          {mismatch.message}
                        </p>
                        <button
                          type="button"
                          onClick={() => handleTypeChange(mismatch.suggestedType)}
                          className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                        >
                          {mismatch.suggestedLabel}
                        </button>
                      </div>
                    );
                  })()}
                </div>

                {/* Contato (Telefone e E-mail) */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-foreground mb-1">Telefone / WhatsApp</label>
                    <PhoneCountryInput
                      size="sm"
                      value={accountPhone}
                      onChange={(val) => setAccountPhone(val)}
                      buttonClassName="h-8 bg-card border-border"
                      inputClassName="h-8 bg-card text-xs border-border"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-foreground mb-1">E-mail</label>
                    <div className="relative">
                      <Mail className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
                      <input
                        type="email"
                        placeholder="contato@empresa.com"
                        value={accountEmail}
                        onChange={(e) => setAccountEmail(e.target.value)}
                        className="h-8 w-full rounded-lg border border-border bg-card pl-7 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {hasAccount && isCreatingNewAccount && (
            <CustomFieldsEditor entity="company" values={accountCustomFields} onChange={setAccountCustomFields} create />
          )}

          <div className="border-t border-border/60 pt-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Informações do contato
              </span>
              <div className="flex items-center gap-3">
                {selectedContacts.length > 0 && !isAddingMoreContact && !isCreatingNewContact && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddingMoreContact(true);
                      setContactQuery("");
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline cursor-pointer"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Vincular mais contato</span>
                  </button>
                )}
                {!isCreatingNewContact ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingNewContact(true);
                      setIsAddingMoreContact(false);
                      const q = contactQuery.trim();
                      if (q && !newContactName) {
                        if (q.includes("@")) {
                          setNewContactEmail(q);
                        } else if (q.replace(/\D/g, "").length >= 8) {
                          setNewContactPhones([{ ...createEmptyContactPhoneInput("commercial", true), phone: maskPhone(q) }]);
                        } else {
                          setNewContactName(q);
                        }
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline cursor-pointer"
                  >
                    <span>+ Criar novo contato</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingNewContact(false);
                      setNewContactName("");
                      setNewContactPhones([createEmptyContactPhoneInput("commercial", true)]);
                      setNewContactEmail("");
                      setNewContactCustomFields({});
                    }}
                    className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                  >
                    Voltar para busca
                  </button>
                )}
              </div>
            </div>
            <label className="block text-xs font-bold text-foreground">
              {selectedContacts.length > 1 ? `Contatos vinculados (${selectedContacts.length})` : "Contato"}{" "}
              <span className="text-red-500">*</span>
            </label>

            {selectedContacts.length > 0 && (
              <div className="space-y-1.5">
                {selectedContacts.map((contact, idx) => (
                  <div
                    key={contact.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 pr-2">
                      <div className="flex items-center gap-1.5">
                        <User className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="font-semibold text-foreground truncate">
                          {contact.name || "Contato selecionado"}
                        </span>
                        {idx === 0 && (
                          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-primary shrink-0">
                            Principal
                          </span>
                        )}
                      </div>
                      {(contact.phone || contact.email) && (
                        <p className="text-[10px] text-muted-foreground truncate pl-5">
                          {contact.phone || contact.email}
                        </p>
                      )}
                    </div>
                    {!(defaultContactId && defaultContactId === contact.id && selectedContacts.length === 1) && (
                      <SystemTooltip content="Remover contato da negociação">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedContacts((prev) => prev.filter((c) => c.id !== contact.id));
                          }}
                          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-rose-500 transition-colors cursor-pointer shrink-0"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </SystemTooltip>
                    )}
                  </div>
                ))}
              </div>
            )}

            {isCreatingNewContact && (
              <div className="space-y-3 rounded-xl border border-border/70 bg-muted/10 p-3 animate-in fade-in duration-150">
                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Nome Completo do Contato <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Maria Fernanda Oliveira"
                    value={newContactName}
                    onChange={(e) => setNewContactName(e.target.value)}
                    className="h-8 w-full rounded-lg border border-border bg-card px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>

                <ContactPhonesEditor
                  compact
                  phones={newContactPhones}
                  onChange={setNewContactPhones}
                />

                <PhoneContactSuggestions
                  phone={(newContactPhones.find((p) => p.isPrimary) || newContactPhones[0])?.phone || ""}
                  name={newContactName}
                  endpoint="/api/crm/contacts"
                  onSelect={(existing) => {
                    setSelectedContacts((prev) =>
                      prev.some((c) => c.id === existing.id)
                        ? prev
                        : [
                            ...prev,
                            {
                              id: existing.id,
                              name: existing.name,
                              phone: existing.phone,
                              email: existing.email || null,
                              accountId: existing.accountId || null,
                            },
                          ],
                    );
                    setIsCreatingNewContact(false);
                    setNewContactName("");
                    setNewContactPhones([createEmptyContactPhoneInput("commercial", true)]);
                    setNewContactEmail("");
                    setNewContactCustomFields({});
                    applyContactAccountToDeal(existing.id, existing.name);
                    toast.success(`Contato existente "${existing.name}" vinculado à negociação.`);
                  }}
                />

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">E-mail (Opcional)</label>
                  <div className="relative">
                    <Mail className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-muted-foreground" />
                    <input
                      type="email"
                      placeholder="contato@empresa.com.br"
                      value={newContactEmail}
                      onChange={(e) => setNewContactEmail(e.target.value)}
                      className="h-8 w-full rounded-lg border border-border bg-card pl-7 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>
                </div>

                <CustomFieldsEditor
                  entity="contact"
                  values={newContactCustomFields}
                  onChange={setNewContactCustomFields}
                  create
                />
              </div>
            )}

            {showContactSearch && (
              <div className="relative space-y-1">
                <div className="flex items-center gap-1.5">
                  <input
                    value={contactQuery}
                    onChange={(event) => setContactQuery(event.target.value)}
                    placeholder={
                      selectedContacts.length > 0
                        ? "Buscar outro contato por nome, telefone ou e-mail..."
                        : "Buscar contato existente por nome, telefone ou e-mail *"
                    }
                    className="h-9 flex-1 rounded-lg border border-border bg-card px-3 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                  {selectedContacts.length > 0 && (
                    <SystemTooltip content="Cancelar inclusão de contato adicional">
                      <button
                        type="button"
                        onClick={() => {
                          setIsAddingMoreContact(false);
                          setContactQuery("");
                          setContactResults([]);
                        }}
                        className="h-9 rounded-lg border border-border bg-card px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                      >
                        Cancelar
                      </button>
                    </SystemTooltip>
                  )}
                </div>
                {contactQuery.trim().length >= 2 && (
                  <div className="absolute z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-lg border border-border bg-card shadow-lg">
                    {contactResults.length ? contactResults.map((contact) => (
                      <button
                        key={contact.id}
                        type="button"
                        onClick={() => {
                          setSelectedContacts((prev) =>
                            prev.some((c) => c.id === contact.id)
                              ? prev
                              : [
                                  ...prev,
                                  {
                                    id: contact.id,
                                    name: contact.name,
                                    phone: contact.phone,
                                    email: contact.email,
                                    accountId: contact.accountId,
                                  },
                                ],
                          );
                          setIsAddingMoreContact(false);
                          setContactQuery("");
                          setContactResults([]);
                          applyContactAccountToDeal(contact.id, contact.name);
                        }}
                        className="block w-full border-b border-border/50 px-3 py-2 text-left text-xs hover:bg-muted cursor-pointer"
                      >
                        <span className="block font-semibold">{contact.name}</span>
                        <span className="text-muted-foreground">{contact.phone || contact.email || "Sem telefone"}</span>
                      </button>
                    )) : (
                      <div className="px-3 py-2.5 space-y-1.5">
                        <p className="text-xs text-muted-foreground">Nenhum contato encontrado.</p>
                        <button
                          type="button"
                          onClick={() => {
                            const q = contactQuery.trim();
                            setIsCreatingNewContact(true);
                            setIsAddingMoreContact(false);
                            if (q.includes("@")) {
                              setNewContactEmail(q);
                            } else if (q.replace(/\D/g, "").length >= 8) {
                              setNewContactPhones([{ ...createEmptyContactPhoneInput("commercial", true), phone: maskPhone(q) }]);
                            } else {
                              setNewContactName(q);
                            }
                            setContactQuery("");
                            setContactResults([]);
                          }}
                          className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Cadastrar &ldquo;{contactQuery.trim()}&rdquo; como novo contato</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <CustomFieldsEditor entity="deal" pipelineId={pipelineId} values={dealCustomFields} onChange={setDealCustomFields}
            requiredIds={stages.find((stage) => stage.id === stageId)?.requiredFields || []} create />

          {/* Anotação Inicial */}
          <div>
            <label className="block text-xs font-bold text-foreground mb-1">Nota Inicial (Opcional)</label>
            <textarea
              rows={2}
              placeholder="Descreva detalhes preliminares da negociação (salva como atividade no histórico)..."
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-xl border border-border bg-muted/20 p-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary resize-none"
            />
          </div>

          {offerUseAsCurrent && (
            <label className="flex items-center gap-2 rounded-lg border border-primary/20 p-3 text-xs cursor-pointer">
              <SystemTooltip content={useAsCurrent ? "Desmarcar como negociação atual" : "Marcar como negociação atual deste atendimento"}>
                <span className="inline-flex items-center">
                  <Checkbox
                    checked={useAsCurrent}
                    onCheckedChange={(checked) => setUseAsCurrent(Boolean(checked))}
                  />
                </span>
              </SystemTooltip>
              <span>Criar e definir como negociação atual deste atendimento</span>
            </label>
          )}
          {/* Rodapé com botões de ação */}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-card p-3">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-2 rounded-lg text-xs font-semibold text-primary hover:bg-muted transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              data-create-another="true"
              disabled={isSubmitting || (isCreatingNewAccount && Boolean(duplicateAccount))}
              className="h-9 rounded-lg bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20 disabled:opacity-50 cursor-pointer"
            >
              Salvar e criar outra
            </button>
            <button
              type="submit"
              data-tour="deal-create.save"
              disabled={isSubmitting || (isCreatingNewAccount && Boolean(duplicateAccount))}
              className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Criando...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Criar</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Modal de Confirmação de Substituição de Empresa ao Adicionar Contato */}
        <Dialog
          open={Boolean(pendingAccountReplacement)}
          onOpenChange={(open) => {
            if (!open) setPendingAccountReplacement(null);
          }}
        >
          <DialogContent className="max-w-md border border-border bg-card text-foreground shadow-2xl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-sm font-bold text-foreground">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary shrink-0">
                  <Building2 className="h-4 w-4" />
                </div>
                <span>Substituir empresa vinculada?</span>
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-2.5 py-2 text-xs text-muted-foreground leading-relaxed">
              <p>
                O contato <strong className="text-foreground">{pendingAccountReplacement?.contactName}</strong> está vinculado à empresa{" "}
                <strong className="text-primary">{pendingAccountReplacement?.newAccount.name}</strong>.
              </p>
              <p>
                Esta negociação já possui a empresa{" "}
                <strong className="text-foreground">{selectedAccount?.name}</strong> alocada. Deseja prosseguir e substituir a empresa atual desta negociação?
              </p>
            </div>
            <DialogFooter className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                onClick={() => setPendingAccountReplacement(null)}
                className="h-8 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
              >
                Manter empresa atual
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pendingAccountReplacement) {
                    setSelectedAccount(pendingAccountReplacement.newAccount);
                    setHasAccount(true);
                    setIsCreatingNewAccount(false);
                    applyAccountContactsToDeal(pendingAccountReplacement.newAccount);
                    toast.success(`Empresa substituída por "${pendingAccountReplacement.newAccount.name}".`);
                  }
                  setPendingAccountReplacement(null);
                }}
                className="h-8 rounded-lg bg-primary px-3.5 text-xs font-bold text-primary-foreground hover:opacity-90 transition-opacity cursor-pointer"
              >
                Sim, substituir empresa
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}
