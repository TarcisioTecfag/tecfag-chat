import { CustomFieldsEditor } from "@/components/crm/CustomFieldsEditor";
import {
  ContactDealPicker,
  ContactDealModal,
  isContactDealInputComplete,
  type DealPreviewItem,
} from "@/components/crm/ContactDealPicker";
import { ContactDealResolutionDialog } from "@/components/crm/ContactDealResolutionDialog";
import {
  PhoneContactSuggestions,
  SelectedExistingContactBanner,
  type ExistingPhoneContact,
} from "@/components/crm/PhoneContactSuggestions";
import type { ContactDealInput } from "@/lib/crm/contact-deal-input";
import { SystemTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ContactPhonesEditor,
  ContactPhoneTypeBadge,
  ContactPhoneChatLauncher,
  createEmptyContactPhoneInput,
  ensureEditablePhonesList,
} from "@/components/crm/ContactPhonesEditor";
import { ContactEmailsEditor } from "@/components/crm/ContactEmailsEditor";
import {
  type ContactPhoneInput,
  type ContactPhoneItem,
  getContactPhoneTypeLabel,
} from "@/lib/contact-phone-types";
import React, { useState, useMemo, useEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useChat } from "@/hooks/useChatState";
import { useTabNavigation } from "@/hooks/useTabNavigation";
import { WhatsappLogo, InstagramLogo, MessengerLogo, SiteLogo } from "./ChatList";
import { CustomerJourneyModal } from "./CustomerJourneyModal";
import { formatPhoneNumber, formatCPF, formatCNPJ, maskPhone } from "@/lib/utils";
import { PhoneCountryInput } from "@/components/ui/phone-country-input";
import { motion, AnimatePresence } from "framer-motion";
import {
  Search,
  Plus,
  User,
  Users,
  Briefcase,
  Globe,
  Phone,
  Mail,
  Building,
  Tag,
  MessageSquare,
  MessagesSquare,
  Edit2,
  Trash2,
  X,
  Check,
  UserPlus,
  ArrowRight,
  Shield,
  Building2,
  Loader2,
  MousePointerClick,
  RefreshCw,
  MapPin,
  ExternalLink,
  DollarSign,
  Clock,
  Star,
  AlertCircle,
  Bot,
} from "lucide-react";
import { resolveContactAttendanceDisplay } from "@/lib/contacts/contact-attendance-status";
import { DealStatusBadge } from "@/components/crm/deal-status-config";
import { Channel, Conversation, QueueType } from "@/lib/mockData";
import { usePermissions } from "@/hooks/usePermissions";
import { toast } from "sonner";
import { AccountPicker } from "@/components/crm/AccountPicker";
import { AccountDetailModal } from "@/components/crm/AccountDetailModal";
import { CatalogSelect } from "@/components/crm/CatalogSelect";
import type { CrmAccountDTO } from "@/lib/crm/crm-types";
import {
  formatAccountDocumentInput,
  getInlineDocumentMismatch,
  validateAccountDocument,
  validateCnpj,
} from "@/lib/crm/account-validation";
import { fetchCnpjInfo, type CnpjFullDetails } from "@/lib/valentina/cnpj-service";
import {
  buildAccountAddressFromCnpjDetails,
  createEmptyCnpjDetails,
} from "@/lib/crm/cnpj-account-mapper";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";

type CompanyListItem = {
  id: string;
  name: string;
  tradeName: string | null;
  type: "company" | "person";
  segment: string | null;
  document: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  contactsCount: number;
  dealsCount: number;
  createdAt?: string | null;
};

type ContactLinkedDealItem = {
  id: string;
  title: string;
  status: string;
  value: string | number | null;
  pipelineId?: string | null;
  stageId?: string | null;
  pipelineName?: string | null;
  stageName?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  lossReason?: string | null;
  pausedReason?: string | null;
  rating?: number | null;
  source?: string | null;
  campaign?: string | null;
  closedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

function sortContactLinkedDeals(deals: ContactLinkedDealItem[]): ContactLinkedDealItem[] {
  return [...deals].sort((a, b) => {
    const aOpen = a.status === "open" ? 0 : 1;
    const bOpen = b.status === "open" ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    const timeA = new Date(a.createdAt || a.updatedAt || 0).getTime() || 0;
    const timeB = new Date(b.createdAt || b.updatedAt || 0).getTime() || 0;
    return timeB - timeA || a.id.localeCompare(b.id);
  });
}

type ContactListItem = {
  id: string;
  name: string;
  phone: string;
  phones: ContactPhoneItem[];
  whatsappUsername: string;
  email: string;
  emails: string[];
  accountId: string | null;
  accountName: string | null;
  accountDocument: string | null;
  accountType: string | null;
  cnpj: string;
  cpf: string;
  avatar: string | null;
  initials?: string;
  initialsBg?: string;
  tags: string[];
  channel: Channel | "livechat";
  siteVisitorId?: string | null;
  hasSiteJourney?: boolean;
  operatorId: string | null;
  walletOperatorId: string | null;
  responsibleName: string;
  latestConversationId: string | null;
  latestQueueState: string | null;
  latestTriageState: string | null;
  latestTriageLabel: string | null;
  latestTriageTargetFunnel: string | null;
  dealsCount: number;
  linkedDeals: ContactLinkedDealItem[];
};

// ─── helper de highlight ──────────────────────────────────────────────────
function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <span>{text}</span>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const parts = text.split(regex);
  return (
    <span>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <mark key={i} className="bg-yellow-300 text-yellow-900 rounded px-0.5 not-italic font-bold">{part}</mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </span>
  );
}

function ContactAvatar({ avatar, name, initials, initialsBg, size = "h-9 w-9" }: { avatar?: string | null; name: string; initials?: string; initialsBg?: string; size?: string }) {
  const [imgError, setImgError] = useState(false);
  const displayInitials = initials || name.slice(0, 2).toUpperCase() || "U";

  if (avatar && !imgError) {
    return (
      <img
        src={avatar}
        alt=""
        className={`${size} rounded-full object-cover border border-border shrink-0`}
        onError={() => setImgError(true)}
      />
    );
  }

  return (
    <div
      className={`grid ${size} place-items-center rounded-full text-xs font-bold text-primary bg-primary/10 border border-primary/20 shrink-0`}
    >
      {displayInitials}
    </div>
  );
}

import {
  buildAppRoutePath,
  buildChatRoutePath,
  buildDealRoutePath,
  buildUrlWithSearchParams,
  getInitialTabFromUrl,
  readUrlSearchParam,
  useSyncModuleTabWithUrl,
  useSyncSearchParamWithState,
} from "@/lib/app-routes";
import {
  AppNavLink,
  MotionAppNavLink,
  handleMiddleClickAuxOpen,
  handleMiddleClickMouseDown,
  handleModifiedNewTabClick,
} from "@/components/ui/AppNavLink";

const CONTACT_CHANNEL_TABS = ["all", "whatsapp", "instagram", "messenger", "livechat", "companies"] as const;
type ContactsViewTab = (typeof CONTACT_CHANNEL_TABS)[number];

export function ContactsView() {
  const {
    tenant,
    conversations,
    createContact,
    refreshConversations,
    setActiveQueue,
    setSelectedChatId,
    setActiveView,
    operators,
    currentGroup,
  } = useChat();

  const navigate = useNavigate();
  const { canCreateContact, canEditContact, permissions } = usePermissions();

  const [search, setSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState<ContactsViewTab>(() =>
    getInitialTabFromUrl("contacts", "all", CONTACT_CHANNEL_TABS),
  );

  const isCompaniesView = channelFilter === "companies";

  const channelTabs: ContactsViewTab[] = useMemo(
    () => ["all", "whatsapp", "instagram", "messenger", "livechat", "companies"],
    [],
  );

  useTabNavigation({
    tabs: channelTabs,
    activeTab: channelFilter,
    onChange: setChannelFilter,
  });

  useSyncModuleTabWithUrl({
    viewId: "contacts",
    activeTab: channelFilter,
    setActiveTab: setChannelFilter,
    allowedTabs: channelTabs,
  });
  const [newContactCustomFields, setNewContactCustomFields] = useState<Record<string, unknown>>({});
  const [contactDealInput, setContactDealInput] = useState<ContactDealInput>({});
  const [selectedDealMeta, setSelectedDealMeta] = useState<DealPreviewItem | null>(null);
  const [showDealModalOnSave, setShowDealModalOnSave] = useState(false);
  const [existingContact, setExistingContact] = useState<ExistingPhoneContact | null>(null);
  const [pendingDealContactId, setPendingDealContactId] = useState<string | null>(null);
  const [pendingDealPhoneTarget, setPendingDealPhoneTarget] = useState<{
    contactPhoneId?: string | null;
    phone?: string | null;
  } | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingContact, setEditingContact] = useState<ContactListItem | null>(null);
  const [dealsDrawerContact, setDealsDrawerContact] = useState<ContactListItem | null>(null);
  const [contactDealsList, setContactDealsList] = useState<ContactLinkedDealItem[]>([]);
  const [loadingContactDeals, setLoadingContactDeals] = useState(false);
  const [dealsDrawerStatusFilter, setDealsDrawerStatusFilter] = useState<
    "all" | "open" | "lost" | "won" | "paused"
  >("all");
  const [journeyTarget, setJourneyTarget] = useState<{
    contactId: string;
    visitorId?: string | null;
    name: string;
  } | null>(() => {
    const initialJourney = readUrlSearchParam("journey");
    return initialJourney ? { contactId: initialJourney, name: "" } : null;
  });
  const initialDealsContactIdRef = useRef<string | null>(readUrlSearchParam("deals") ?? null);
  const [contactRows, setContactRows] = useState<ContactListItem[]>([]);
  const [totalContacts, setTotalContacts] = useState(0);
  const [loadingContacts, setLoadingContacts] = useState(() => !isCompaniesView);
  const [savingContact, setSavingContact] = useState(false);
  const [newAccount, setNewAccount] = useState<CrmAccountDTO | null>(null);
  const [editAccount, setEditAccount] = useState<CrmAccountDTO | null>(null);
  const [editAccountId, setEditAccountId] = useState<string | null>(null);
  const contactsRequestRevision = useRef(0);

  // ── Estados da Visão de Empresas (crm_accounts) ──────────────────────────
  const [companyRows, setCompanyRows] = useState<CompanyListItem[]>([]);
  const [totalCompanies, setTotalCompanies] = useState(0);
  const [loadingCompanies, setLoadingCompanies] = useState(() => isCompaniesView);
  const COMPANY_TYPE_FILTERS = ["all", "company", "person"] as const;
  const [companyTypeFilter, setCompanyTypeFilter] = useState<"all" | "company" | "person">(() =>
    readUrlSearchParam<"all" | "company" | "person">("type", {
      allowed: COMPANY_TYPE_FILTERS,
      fallback: "all",
    }) || "all",
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(() =>
    readUrlSearchParam("account") ?? null,
  );

  useSyncSearchParamWithState("account", selectedAccountId, (next) =>
    setSelectedAccountId(next || null),
  );

  useSyncSearchParamWithState("journey", journeyTarget?.contactId ?? null, (next) =>
    setJourneyTarget(next ? { contactId: next, name: "" } : null),
  );

  useSyncSearchParamWithState("deals", dealsDrawerContact?.id ?? null, (next) => {
    if (!next) {
      setDealsDrawerContact(null);
      return;
    }
    const existing = contactRows.find((row) => row.id === next);
    if (existing) {
      openContactDealsDrawer(existing);
    } else {
      initialDealsContactIdRef.current = next;
    }
  });

  useSyncSearchParamWithState<"all" | "company" | "person">(
    "type",
    isCompaniesView ? companyTypeFilter : null,
    setCompanyTypeFilter,
    {
      defaultValue: "all",
      allowed: COMPANY_TYPE_FILTERS,
      enabled: isCompaniesView,
    },
  );
  const [showAddCompanyDrawer, setShowAddCompanyDrawer] = useState(false);
  const [standaloneCompanyForm, setStandaloneCompanyForm] = useState({
    name: "",
    tradeName: "",
    segment: "",
    document: "",
    type: "company" as "company" | "person",
    phone: "",
    email: "",
    website: "",
    notes: "",
  });
  const [standaloneCnpjDetails, setStandaloneCnpjDetails] = useState<CnpjFullDetails>(() =>
    createEmptyCnpjDetails(),
  );
  const [standaloneCompanyCustomFields, setStandaloneCompanyCustomFields] = useState<
    Record<string, unknown>
  >({});
  const [isSearchingStandaloneCnpj, setIsSearchingStandaloneCnpj] = useState(false);
  const lastAutoQueriedStandaloneCnpjRef = useRef("");
  const [savingStandaloneCompany, setSavingStandaloneCompany] = useState(false);
  const companiesRequestRevision = useRef(0);

  const loadContacts = async (offset = 0, signal?: AbortSignal) => {
    const revision = contactsRequestRevision.current;
    const params = new URLSearchParams({ limit: "50", offset: String(offset) });
    if (search.trim()) params.set("search", search.trim());
    if (channelFilter !== "all" && channelFilter !== "companies") params.set("channel", channelFilter);
    const response = await fetch(`/api/contacts?${params}`, { credentials: "include", signal });
    if (!response.ok) throw new Error("Não foi possível carregar a base de clientes.");
    const result = await response.json();
    if (revision !== contactsRequestRevision.current) return;
    const rows: ContactListItem[] = (result.contacts || []).map((item: any) => ({
      id: item.id,
      name: item.name,
      phone: item.phone || "",
      phones: Array.isArray(item.phones) ? item.phones : [],
      whatsappUsername: item.whatsappUsername || "",
      email: item.email || "",
      emails: Array.isArray(item.emails) ? item.emails : item.email ? [item.email] : [],
      accountId: item.accountId || null,
      accountName: item.accountName || null,
      accountDocument: item.accountDocument || null,
      accountType: item.accountType || null,
      cnpj: item.cnpj || "",
      cpf: item.cpf || "",
      avatar: item.avatar || null,
      tags: item.tags || [],
      channel: item.mainChannel || "whatsapp",
      siteVisitorId: item.siteVisitorId || (item.id.startsWith("cont-lc-") ? item.id.slice("cont-lc-".length) : null),
      hasSiteJourney: Boolean(item.hasSiteJourney || item.mainChannel === "livechat" || item.id.startsWith("cont-lc-")),
      operatorId: item.latestOperatorId || null,
      walletOperatorId: item.walletOperatorId || null,
      responsibleName: item.responsibleName || "Na Fila",
      latestConversationId: item.latestConversationId || null,
      latestQueueState: item.latestQueueState || null,
      latestTriageState: item.latestTriageState || null,
      latestTriageLabel: item.latestTriageLabel || null,
      latestTriageTargetFunnel: item.latestTriageTargetFunnel || null,
      dealsCount: Number(item.dealsCount || (Array.isArray(item.linkedDeals) ? item.linkedDeals.length : 0)),
      linkedDeals: sortContactLinkedDeals(Array.isArray(item.linkedDeals) ? item.linkedDeals : []),
    }));
    setContactRows((previous) => offset === 0 ? rows : [...previous, ...rows]);
    setTotalContacts(result.total || 0);
  };

  const openContactDealsDrawer = (contact: ContactListItem) => {
    setDealsDrawerContact(contact);
    setDealsDrawerStatusFilter("all");
    setContactDealsList(sortContactLinkedDeals(contact.linkedDeals || []));
  };

  useEffect(() => {
    const pendingId = initialDealsContactIdRef.current;
    if (!pendingId || dealsDrawerContact?.id === pendingId) return;
    const match = contactRows.find((row) => row.id === pendingId);
    if (match) {
      initialDealsContactIdRef.current = null;
      openContactDealsDrawer(match);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/contacts/${encodeURIComponent(pendingId)}`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data?.contact) return;
        const c = data.contact;
        const deals = sortContactLinkedDeals(Array.isArray(data.deals) ? data.deals : []);
        initialDealsContactIdRef.current = null;
        setDealsDrawerContact({
          id: c.id,
          name: c.name || "Contato",
          phone: c.phone || "",
          phones: Array.isArray(c.phones) ? c.phones : [],
          whatsappUsername: c.whatsappUsername || "",
          email: c.email || "",
          emails: Array.isArray(c.emails) ? c.emails : [],
          accountId: c.accountId || null,
          accountName: c.accountName || null,
          accountDocument: c.accountDocument || null,
          accountType: c.accountType || null,
          cnpj: c.cnpj || "",
          cpf: c.cpf || "",
          avatar: c.avatar || null,
          tags: Array.isArray(c.tags) ? c.tags : [],
          channel: c.mainChannel || "whatsapp",
          operatorId: c.latestOperatorId || null,
          walletOperatorId: c.walletOperatorId || null,
          responsibleName: c.responsibleName || "Na Fila",
          latestConversationId: c.latestConversationId || null,
          latestQueueState: c.latestQueueState || null,
          latestTriageState: c.latestTriageState || null,
          latestTriageLabel: c.latestTriageLabel || null,
          latestTriageTargetFunnel: c.latestTriageTargetFunnel || null,
          dealsCount: deals.length,
          linkedDeals: deals,
        });
        setDealsDrawerStatusFilter("all");
        setContactDealsList(deals);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [contactRows, dealsDrawerContact?.id]);

  useEffect(() => {
    if (!dealsDrawerContact) return;
    const controller = new AbortController();
    const targetContactId = dealsDrawerContact.id;
    setLoadingContactDeals(true);
    fetch(`/api/contacts/${encodeURIComponent(targetContactId)}`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data) return;
        if (Array.isArray(data.deals)) {
          const sorted = sortContactLinkedDeals(data.deals);
          setContactDealsList(sorted);
          setContactRows((prev) =>
            prev.map((row) =>
              row.id === targetContactId
                ? { ...row, dealsCount: sorted.length, linkedDeals: sorted }
                : row,
            ),
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingContactDeals(false);
        }
      });
    return () => controller.abort();
  }, [dealsDrawerContact?.id]);

  const loadCompanies = async (offset = 0, signal?: AbortSignal) => {
    const revision = companiesRequestRevision.current;
    const params = new URLSearchParams({ limit: "50", offset: String(offset) });
    if (search.trim()) params.set("search", search.trim());
    if (companyTypeFilter !== "all") params.set("type", companyTypeFilter);
    const response = await fetch(`/api/crm/accounts?${params}`, { credentials: "include", signal });
    if (!response.ok) throw new Error("Não foi possível carregar as empresas cadastradas.");
    const result = await response.json();
    if (revision !== companiesRequestRevision.current) return;
    const rows: CompanyListItem[] = (result.accounts || []).map((item: any) => ({
      id: item.id,
      name: item.name || "Empresa sem nome",
      tradeName: item.tradeName || null,
      type: item.type === "person" ? "person" : "company",
      segment: item.segment || null,
      document: item.document || null,
      phone: item.phone || null,
      email: item.email || null,
      website: item.website || null,
      contactsCount: Number(item.contactsCount || 0),
      dealsCount: Number(item.dealsCount || 0),
      createdAt: item.createdAt || null,
    }));
    setCompanyRows((previous) => (offset === 0 ? rows : [...previous, ...rows]));
    setTotalCompanies(result.total || 0);
  };

  useEffect(() => {
    if (isCompaniesView) return;
    const controller = new AbortController();
    contactsRequestRevision.current += 1;
    setLoadingContacts(true);
    const timer = window.setTimeout(() => {
      loadContacts(0, controller.signal)
        .catch((error) => { if (!controller.signal.aborted) toast.error(error.message); })
        .finally(() => { if (!controller.signal.aborted) setLoadingContacts(false); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [tenant, search, channelFilter, isCompaniesView]);

  useEffect(() => {
    if (!isCompaniesView) return;
    const controller = new AbortController();
    companiesRequestRevision.current += 1;
    setLoadingCompanies(true);
    const timer = window.setTimeout(() => {
      loadCompanies(0, controller.signal)
        .catch((error) => { if (!controller.signal.aborted) toast.error(error.message); })
        .finally(() => { if (!controller.signal.aborted) setLoadingCompanies(false); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [tenant, search, companyTypeFilter, isCompaniesView]);

  // ── Global Conversation Search ──────────────────────────────────────────
  const [showSearchModal, setShowSearchModal] = useState(false);
  const [globalSearch, setGlobalSearch] = useState("");
  useTrainingSurface("contacts", (step) => {
    const company = step.surface.startsWith("contacts.account") || step.surface === "contacts.company-create" || step.id === "contacts.companies";
    setChannelFilter(company ? "companies" : "all");
    setShowAddModal(step.surface === "contacts.create-drawer" || step.surface === "contacts.deal-picker");
    setExistingContact(step.id === "contacts.duplicate" && contactRows[0] ? { id: contactRows[0].id, name: contactRows[0].name, phone: contactRows[0].phone, email: contactRows[0].email, accountId: contactRows[0].accountId, accountName: contactRows[0].accountName } : null);
    setShowAddCompanyDrawer(step.surface === "contacts.company-create");
    setShowSearchModal(step.id === "contacts.conversation-search");
    if (step.id === "contacts.edit" && contactRows[0]) startEditing(contactRows[0]);
    else setEditingContact(null);
    setSelectedAccountId(step.surface === "contacts.account-detail" ? companyRows[0]?.id || null : null);
    if (step.id === "contacts.journey" && contactRows[0]) setJourneyTarget({ contactId: contactRows[0].id, name: contactRows[0].name, visitorId: contactRows[0].siteVisitorId });
    else setJourneyTarget(null);
    return company ? companyRows.length > 0 : contactRows.length > 0;
  });
  const [searchConversations, setSearchConversations] = useState<Conversation[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const globalSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!showSearchModal) return;
    const controller = new AbortController();
    setSearchConversations([]);
    setSearchLoading(true);
    fetch("/api/chats?limit=150&includeRecent=1", { credentials: "include", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Não foi possível carregar as mensagens para busca.");
        return response.json();
      })
      .then((items) => { if (Array.isArray(items)) setSearchConversations(items); })
      .catch((error) => { if (!controller.signal.aborted) toast.error(error.message); })
      .finally(() => { if (!controller.signal.aborted) setSearchLoading(false); });
    return () => controller.abort();
  }, [showSearchModal, tenant]);

  useEffect(() => {
    if (showSearchModal) {
      setTimeout(() => {
        globalSearchRef.current?.focus();
        globalSearchRef.current?.select();
      }, 80);
    } else {
      setGlobalSearch("");
    }
  }, [showSearchModal]);

  useEffect(() => {
    const consumePendingSearch = (explicitQuery?: string) => {
      let pendingQuery: string | null = explicitQuery ?? null;
      if (pendingQuery === null) {
        try {
          pendingQuery = sessionStorage.getItem("open_global_conversation_search");
          if (pendingQuery !== null) {
            sessionStorage.removeItem("open_global_conversation_search");
          }
        } catch {}
      }
      if (pendingQuery !== null) {
        setChannelFilter("all");
        setShowSearchModal(true);
        setGlobalSearch(pendingQuery);
      }
    };
    consumePendingSearch();
    const onOpenGlobalSearch = (evt: Event) => {
      const detail = (evt as CustomEvent<{ query?: string }>).detail;
      try {
        sessionStorage.removeItem("open_global_conversation_search");
      } catch {}
      consumePendingSearch(detail?.query ?? "");
    };
    window.addEventListener("open-global-conversation-search", onOpenGlobalSearch);
    return () => window.removeEventListener("open-global-conversation-search", onOpenGlobalSearch);
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowSearchModal(false);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const globalResults = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    if (!q) return [];
    return searchConversations
      .filter((conv) => currentGroup.allowedChannels.includes(conv.channel))
      .map((conv) => {
        const matchedMessages = conv.messages.filter((m) =>
          m.text.toLowerCase().includes(q)
        );
        return matchedMessages.length > 0 ? { conv, matchedMessages } : null;
      })
      .filter(Boolean) as { conv: Conversation; matchedMessages: Conversation["messages"] }[];
  }, [globalSearch, searchConversations, currentGroup.allowedChannels]);

  const [addForm, setAddForm] = useState<{
    name: string;
    phone: string;
    phones: ContactPhoneInput[];
    email: string;
    emails: string[];
    channel: Channel;
  }>({
    name: "",
    phone: "",
    phones: [createEmptyContactPhoneInput("commercial", true)],
    email: "",
    emails: [""],
    channel: "whatsapp" as Channel,
  });

  const [editForm, setEditForm] = useState<{
    name: string;
    phone: string;
    phones: ContactPhoneInput[];
    whatsappUsername: string;
    email: string;
    emails: string[];
    tagsInput: string;
  }>({
    name: "",
    phone: "",
    phones: [createEmptyContactPhoneInput("commercial", true)],
    whatsappUsername: "",
    email: "",
    emails: [""],
    tagsInput: "",
  });

  // Criação rápida de empresa dentro do Drawer de Contato
  const [creatingCompany, setCreatingCompany] = useState(false);
  const [companyForm, setCompanyForm] = useState({
    name: "",
    tradeName: "",
    document: "",
    type: "company" as "company" | "person",
    phone: "",
    email: "",
  });
  const [savingCompany, setSavingCompany] = useState(false);

  const handleSaveQuickCompany = async () => {
    if (!companyForm.name.trim()) {
      toast.error("Informe o nome ou razão social da empresa.");
      return;
    }
    const docValidation = validateAccountDocument(companyForm.type, companyForm.document);
    if (!docValidation.valid) {
      toast.error(docValidation.error || "Documento inválido.");
      return;
    }
    setSavingCompany(true);
    try {
      const response = await fetch("/api/crm/accounts", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: companyForm.name.trim(),
          type: companyForm.type,
          tradeName: companyForm.tradeName.trim() || undefined,
          document: companyForm.document.replace(/\D/g, ""),
          phone: companyForm.phone.trim() || undefined,
          email: companyForm.email.trim() || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível criar a empresa.");
      const createdAcc: CrmAccountDTO = data.account;
      if (editingContact) {
        setEditAccount(createdAcc);
        setEditAccountId(createdAcc.id);
      } else {
        setNewAccount(createdAcc);
      }
      setCreatingCompany(false);
      toast.success(`Empresa "${createdAcc.name}" cadastrada e vinculada!`);
    } catch (err: any) {
      toast.error(err?.message || "Erro ao cadastrar empresa.");
    } finally {
      setSavingCompany(false);
    }
  };

  const filteredContacts = contactRows;

  const handleStartChat = async (
    contactId: string,
    selection?: ContactDealInput,
    phoneTarget?: { contactPhoneId?: string | null; phone?: string | null },
  ) => {
    try {
      const response = await fetch(`/api/contacts/${encodeURIComponent(contactId)}/conversations`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(selection || {}),
          ...(phoneTarget?.contactPhoneId ? { contactPhoneId: phoneTarget.contactPhoneId } : {}),
          ...(phoneTarget?.phone ? { phone: phoneTarget.phone } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok && result.code === "DEAL_REQUIRED") {
        setPendingDealContactId(contactId);
        setPendingDealPhoneTarget(phoneTarget || null);
        return false;
      }
      if (!response.ok) throw new Error(result.error || "Não foi possível abrir o atendimento.");
      await refreshConversations(result.conversationId);
      const canViewClosedTab = permissions?.chat?.canViewQueueClosed === true;
      const canViewBotTab = permissions?.chat?.canViewQueueBot === true;
      const canViewWaitingTab = permissions?.chat?.canViewQueueWaiting === true;
      const canViewAllTab =
        permissions?.chat?.restrictToOwnChats !== true &&
        permissions?.chat?.canViewQueueAll === true;
      const queue: QueueType = result.lookupReadOnly
        ? "meus"
        : result.readOnly
          ? result.queueState === "fila"
            ? canViewWaitingTab
              ? "fila"
              : "meus"
            : result.queueState === "automacao"
              ? canViewBotTab
                ? "automacao"
                : "meus"
              : result.queueState === "finalizados"
                ? canViewClosedTab
                  ? "finalizados"
                  : "meus"
                : canViewAllTab
                  ? "todos"
                  : "meus"
          : "meus";
      setActiveQueue(queue);
      setSelectedChatId(result.conversationId);
      setActiveView("chat");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Falha ao iniciar atendimento.", {
        duration: 7000,
      });
      return false;
    }
  };

  const handleOpenFromSearch = (id: string) => {
    setShowSearchModal(false);
    setActiveQueue("todos");
    setSelectedChatId(id);
    setActiveView("chat");
  };

  const executeSaveContact = async (dealSelection: ContactDealInput) => {
    if (!addForm.name.trim()) return;
    setSavingContact(true);
    try {
      if (existingContact) {
        if (await handleStartChat(existingContact.id, dealSelection)) {
          setShowAddModal(false);
          setExistingContact(null);
          setContactDealInput({});
          setSelectedDealMeta(null);
          setShowDealModalOnSave(false);
        }
        return;
      }
      const validPhones = addForm.phones.filter((p) => (p.phone || "").replace(/\D/g, "").length >= 8);
      const primaryPhoneValue =
        (validPhones.find((p) => p.isPrimary) || validPhones[0])?.phone || addForm.phone;
      const cleanAddEmails = addForm.emails.map((e) => e.trim()).filter(Boolean);
      const primaryAddEmail = cleanAddEmails[0] || addForm.email.trim();
      const result = await createContact(
        addForm.name,
        primaryPhoneValue,
        primaryAddEmail,
        selectedDealMeta?.account?.id ||
          (dealSelection.newDeal as { accountId?: string | null } | undefined)?.accountId ||
          newAccount?.id ||
          null,
        addForm.channel,
        dealSelection,
        newContactCustomFields,
        validPhones,
        cleanAddEmails,
      );
      setAddForm({
        name: "",
        phone: "",
        phones: [createEmptyContactPhoneInput("commercial", true)],
        email: "",
        emails: [""],
        channel: "whatsapp",
      });
      setNewAccount(null);
      setContactDealInput({});
      setSelectedDealMeta(null);
      setShowDealModalOnSave(false);
      setNewContactCustomFields({});
      setExistingContact(null);
      setShowAddModal(false);
      if (!result.chatReady) {
        try {
          await loadContacts(0);
        } catch (error) {
          console.warn("Contato criado, mas a lista não atualizou:", error);
        }
        toast.warning("Contato criado. Abra o atendimento pela lista de contatos.");
        return;
      }
      setActiveQueue(result.queueState);
      setSelectedChatId(result.conversationId);
      setActiveView("chat");
    } catch (error) {
      const duplicate = error as Error & { code?: string; contactId?: string; contact?: ExistingPhoneContact };
      if (duplicate.code === "CONTACT_EXISTS" && duplicate.contactId) {
        setExistingContact(
          duplicate.contact || { id: duplicate.contactId, name: addForm.name, phone: addForm.phone },
        );
        setShowDealModalOnSave(true);
        toast.info("Este contato já existe e foi selecionado. Confirme a negociação para continuar.");
      } else {
        toast.error(error instanceof Error ? error.message : "Não foi possível criar o contato.");
      }
    } finally {
      setSavingContact(false);
    }
  };

  const handleCreateContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addForm.name.trim()) return;
    if (!isContactDealInputComplete(contactDealInput)) {
      setShowDealModalOnSave(true);
      return;
    }
    await executeSaveContact(contactDealInput);
  };

  const startEditing = (c: ContactListItem) => {
    setEditingContact(c);
    setEditAccount(
      c.accountId
        ? {
            id: c.accountId,
            tenantId: tenant || "",
            name: c.accountName || "Empresa vinculada",
            tradeName: null,
            document: c.accountDocument || null,
            type: (c.accountType as "company" | "person") || "company",
          }
        : null
    );
    setEditAccountId(c.accountId);
    setCreatingCompany(false);
    const editablePhones = ensureEditablePhonesList(c.phones, c.phone);
    const primaryPhone =
      (editablePhones.find((p) => p.isPrimary) || editablePhones[0])?.phone || c.phone || "";
    const editableEmails =
      Array.isArray(c.emails) && c.emails.length > 0
        ? c.emails
        : c.email
          ? [c.email]
          : [""];
    setEditForm({
      name: c.name,
      phone: primaryPhone ? maskPhone(primaryPhone) : "",
      phones: editablePhones.map((p) => ({
        ...p,
        phone: p.phone ? maskPhone(p.phone) : "",
      })),
      whatsappUsername: c.whatsappUsername || "",
      email: editableEmails[0] || "",
      emails: [...editableEmails],
      tagsInput: c.tags.join(", "),
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingContact) return;
    const tagsArray = editForm.tagsInput.split(",").map((t) => t.trim()).filter((t) => t.length > 0);
    const validPhones = editForm.phones.filter((p) => (p.phone || "").replace(/\D/g, "").length >= 8);
    const primaryPhoneValue =
      (validPhones.find((p) => p.isPrimary) || validPhones[0])?.phone || editForm.phone;
    const cleanEmails = editForm.emails.map((em) => em.trim()).filter(Boolean);
    const primaryEmailValue = cleanEmails[0] || "";
    setSavingContact(true);
    try {
      const response = await fetch(`/api/contacts/${encodeURIComponent(editingContact.id)}`, {
        method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editForm.name,
          phone: primaryPhoneValue,
          phones: validPhones,
          whatsappUsername: editForm.whatsappUsername,
          email: primaryEmailValue,
          emails: cleanEmails,
          accountId: editAccountId,
          tags: tagsArray,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Não foi possível salvar o contato.");
      setEditingContact(null);
      toast.success("Contato atualizado.");
      try {
        await loadContacts(0);
        if (editingContact.latestConversationId) await refreshConversations(editingContact.latestConversationId);
      } catch (error) {
        console.warn("Contato atualizado, mas a visualização não atualizou:", error);
        toast.warning("Contato salvo. Atualize a página para ver os dados mais recentes.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível salvar o contato.");
    } finally {
      setSavingContact(false);
    }
  };

  const openStandaloneCompanyDrawer = (initialQuery?: string) => {
    const trimmed = (initialQuery || "").trim();
    const digits = trimmed.replace(/\D/g, "");
    const looksLikeDoc =
      digits.length >= 11 && digits.length <= 14 && /^[\d.\-/\s]+$/.test(trimmed);
    const inferredType: "company" | "person" =
      looksLikeDoc && digits.length === 11 ? "person" : "company";

    lastAutoQueriedStandaloneCnpjRef.current = "";
    setStandaloneCompanyForm({
      name: looksLikeDoc ? "" : trimmed,
      tradeName: "",
      segment: "",
      document: looksLikeDoc ? formatAccountDocumentInput(digits, inferredType) : "",
      type: inferredType,
      phone: "",
      email: "",
      website: "",
      notes: "",
    });
    setStandaloneCnpjDetails(createEmptyCnpjDetails());
    setStandaloneCompanyCustomFields({});
    setShowAddCompanyDrawer(true);
  };

  const queryReceitaForStandaloneCompany = async (
    rawDocument?: string,
    options?: { silent?: boolean },
  ) => {
    const cleanDoc = (rawDocument ?? standaloneCompanyForm.document).replace(/\D/g, "");
    if (cleanDoc.length !== 14) {
      if (!options?.silent) {
        toast.warning("Informe um CNPJ válido com 14 dígitos para consultar a Receita Federal.");
      }
      return;
    }
    if (!validateCnpj(cleanDoc)) {
      if (!options?.silent) {
        toast.error("CNPJ matematicamente inválido (dígitos verificadores não conferem).");
      }
      return;
    }
    setIsSearchingStandaloneCnpj(true);
    try {
      const info = await fetchCnpjInfo(cleanDoc);
      if (info && info.valid && info.details) {
        const d = info.details;
        setStandaloneCompanyForm((prev) => ({
          ...prev,
          name: d.razaoSocial || prev.name,
          tradeName: d.nomeFantasia || prev.tradeName,
          phone: d.telefone ? maskPhone(d.telefone) : prev.phone,
          email: d.email || prev.email,
        }));
        setStandaloneCnpjDetails((prev) => ({
          ...prev,
          razaoSocial: d.razaoSocial || prev.razaoSocial,
          nomeFantasia: d.nomeFantasia || prev.nomeFantasia,
          situacaoCadastral: d.situacaoCadastral || prev.situacaoCadastral,
          dataAbertura: d.dataAbertura || prev.dataAbertura,
          capitalSocial: d.capitalSocial || prev.capitalSocial,
          naturezaJuridica: d.naturezaJuridica || prev.naturezaJuridica,
          porte: d.porte || prev.porte,
          atividadePrincipal: d.atividadePrincipal || prev.atividadePrincipal,
          atividadesSecundarias: d.atividadesSecundarias || prev.atividadesSecundarias,
          logradouro: d.logradouro || prev.logradouro,
          numero: d.numero || prev.numero,
          complemento: d.complemento || prev.complemento,
          bairro: d.bairro || prev.bairro,
          municipio: d.municipio || prev.municipio,
          uf: d.uf || prev.uf,
          cep: d.cep || prev.cep,
          telefone: d.telefone || prev.telefone,
          email: d.email || prev.email,
          qsa: d.qsa || prev.qsa,
        }));
        toast.success("Dados da Receita Federal preenchidos automaticamente!");
      } else if (!options?.silent) {
        toast.error(info?.erro || "CNPJ não localizado na Receita Federal.");
      }
    } catch {
      if (!options?.silent) {
        toast.error("Erro ao consultar CNPJ na Receita Federal.");
      }
    } finally {
      setIsSearchingStandaloneCnpj(false);
    }
  };

  useEffect(() => {
    if (!showAddCompanyDrawer || standaloneCompanyForm.type !== "company") return;
    const cleanDigits = standaloneCompanyForm.document.replace(/\D/g, "");
    if (cleanDigits.length < 14) {
      lastAutoQueriedStandaloneCnpjRef.current = "";
      return;
    }
    if (
      cleanDigits.length === 14 &&
      validateCnpj(cleanDigits) &&
      cleanDigits !== lastAutoQueriedStandaloneCnpjRef.current
    ) {
      lastAutoQueriedStandaloneCnpjRef.current = cleanDigits;
      void queryReceitaForStandaloneCompany(cleanDigits, { silent: false });
    }
  }, [showAddCompanyDrawer, standaloneCompanyForm.type, standaloneCompanyForm.document]);

  const handleCreateStandaloneCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!standaloneCompanyForm.name.trim()) {
      toast.error("Informe o nome ou razão social da empresa.");
      return;
    }
    const docValidation = validateAccountDocument(standaloneCompanyForm.type, standaloneCompanyForm.document);
    if (!docValidation.valid) {
      toast.error(docValidation.error || "Documento inválido.");
      return;
    }
    setSavingStandaloneCompany(true);
    try {
      const addressPayload =
        standaloneCompanyForm.type === "company"
          ? buildAccountAddressFromCnpjDetails(standaloneCnpjDetails, null)
          : undefined;
      const response = await fetch("/api/crm/accounts", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: standaloneCompanyForm.name.trim(),
          type: standaloneCompanyForm.type,
          tradeName: standaloneCompanyForm.tradeName.trim() || undefined,
          segment: standaloneCompanyForm.segment || undefined,
          document: standaloneCompanyForm.document.replace(/\D/g, ""),
          phone: standaloneCompanyForm.phone.trim() || undefined,
          email: standaloneCompanyForm.email.trim() || undefined,
          website: standaloneCompanyForm.website.trim() || undefined,
          notes: standaloneCompanyForm.notes.trim() || undefined,
          address: addressPayload,
          customFields: standaloneCompanyCustomFields,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível cadastrar a empresa.");
      const createdAcc: CrmAccountDTO = data.account;
      if (showAddModal) setNewAccount(createdAcc);
      if (editingContact) {
        setEditAccount(createdAcc);
        setEditAccountId(createdAcc.id);
      }
      setShowAddCompanyDrawer(false);
      lastAutoQueriedStandaloneCnpjRef.current = "";
      setStandaloneCompanyForm({
        name: "",
        tradeName: "",
        segment: "",
        document: "",
        type: "company",
        phone: "",
        email: "",
        website: "",
        notes: "",
      });
      setStandaloneCnpjDetails(createEmptyCnpjDetails());
      setStandaloneCompanyCustomFields({});
      toast.success(`Empresa "${createdAcc.name}" cadastrada com sucesso!`);
      await loadCompanies(0);
    } catch (err: any) {
      toast.error(err?.message || "Erro ao cadastrar empresa.");
    } finally {
      setSavingStandaloneCompany(false);
    }
  };

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col rounded-3xl bg-chat-panel p-3.5 sm:p-5 md:p-8 shadow-soft relative overflow-hidden select-none">

      {pendingDealContactId && (
        <ContactDealResolutionDialog
          key={pendingDealContactId}
          contactId={pendingDealContactId}
          onClose={() => {
            setPendingDealContactId(null);
            setPendingDealPhoneTarget(null);
          }}
          onSuccess={() => {
            const id = pendingDealContactId;
            const target = pendingDealPhoneTarget;
            setPendingDealContactId(null);
            setPendingDealPhoneTarget(null);
            void handleStartChat(id, undefined, target || undefined);
          }}
        />
      )}
      {/* Header */}
      <header className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 sm:gap-4 mb-3 sm:mb-5 shrink-0">
        <div className="min-w-0">
          <span className="text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-primary">Cadastro Geral</span>
          <h2 className="text-lg sm:text-2xl font-bold text-foreground mt-0.5 leading-tight">
            {isCompaniesView
              ? `Empresas Cadastradas — ${tenant === "tecfag" ? "Tecfag" : "Valem"}`
              : `Base de Clientes — ${tenant === "tecfag" ? "Tecfag" : "Valem"}`}
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 sm:mt-1">
            {isCompaniesView
              ? "Consulte, edite ou cadastre empresas e contas vinculadas aos contatos e negociações."
              : "Veja, edite ou crie contatos para iniciar conversas ativas multicanais."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          {/* Abas simétricas Contatos / Empresas */}
          <div
            role="tablist"
            aria-label="Alternar entre Contatos e Empresas"
            className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto items-center gap-1 rounded-xl border border-border bg-muted/60 p-1 shadow-2xs"
          >
            <AppNavLink
              href={buildAppRoutePath("contacts", { tabId: "all" })}
              role="tab"
              aria-selected={!isCompaniesView}
              isActive={!isCompaniesView}
              onNavigate={() => {
                if (contactRows.length === 0) setLoadingContacts(true);
                setChannelFilter("all");
              }}
              className={`inline-flex min-h-10 sm:min-h-9 items-center justify-center gap-1.5 sm:gap-2 rounded-lg px-3.5 sm:px-4 text-xs sm:text-sm font-bold transition cursor-pointer whitespace-nowrap ${
                !isCompaniesView
                  ? "bg-card text-primary shadow-xs ring-1 ring-border/80"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Users className="h-4 w-4 shrink-0" />
              <span>Contatos</span>
            </AppNavLink>
            <AppNavLink
              href={buildAppRoutePath("contacts", { tabId: "companies" })}
              role="tab"
              aria-selected={isCompaniesView}
              isActive={isCompaniesView}
              data-tour="contacts.tab-companies"
              onNavigate={() => {
                if (companyRows.length === 0) setLoadingCompanies(true);
                setChannelFilter("companies");
              }}
              className={`inline-flex min-h-10 sm:min-h-9 items-center justify-center gap-1.5 sm:gap-2 rounded-lg px-3.5 sm:px-4 text-xs sm:text-sm font-bold transition cursor-pointer whitespace-nowrap ${
                isCompaniesView
                  ? "bg-card text-primary shadow-xs ring-1 ring-border/80"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Building2 className="h-4 w-4 shrink-0" />
              <span>Empresas</span>
            </AppNavLink>
          </div>

          {/* Botão separado: Buscar nas Conversas + CTA Principal */}
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              aria-label="Buscar nas Conversas"
              onClick={() => setShowSearchModal(true)}
              className="inline-flex min-h-10 h-10 flex-1 sm:flex-none items-center justify-center gap-1.5 sm:gap-2 rounded-xl border border-border bg-card px-3 sm:px-4 text-xs sm:text-sm font-semibold text-foreground transition hover:bg-muted cursor-pointer shadow-soft whitespace-nowrap"
            >
              <MessagesSquare className="h-4 w-4 text-primary shrink-0" />
              <span>Buscar nas Conversas</span>
            </button>
            {/* Botao Novo Contato */}
            {canCreateContact && (
              <button
                type="button"
                data-tour="contacts.new-contact"
                onClick={() => {
                  setCreatingCompany(false);
                  setNewAccount(null);
                  setExistingContact(null);
                  setContactDealInput({});
                  setSelectedDealMeta(null);
                  setShowDealModalOnSave(false);
                  setAddForm({
                    name: "",
                    phone: "",
                    phones: [createEmptyContactPhoneInput("commercial", true)],
                    email: "",
                    emails: [""],
                    channel: "whatsapp",
                  });
                  setShowAddModal(true);
                }}
                className="inline-flex min-h-10 h-10 flex-1 sm:flex-none items-center justify-center gap-1.5 sm:gap-2 rounded-xl bg-primary px-3 sm:px-5 text-xs sm:text-sm font-semibold text-primary-foreground transition hover:opacity-90 cursor-pointer shadow-soft whitespace-nowrap"
              >
                <UserPlus className="h-4 w-4 shrink-0" />
                <span>Novo Contato</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Filters Row */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-4 mb-3 sm:mb-5 bg-card p-3 sm:p-4 rounded-2xl border border-border shadow-soft shrink-0">
        <div className="relative w-full sm:w-80">
          {(isCompaniesView ? loadingCompanies : loadingContacts) ? (
            <Loader2 className="absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-primary" />
          ) : (
            <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" strokeWidth={2} />
          )}
          <input
            data-tour="contacts.search"
            placeholder={
              isCompaniesView
                ? "Filtrar por razão social, fantasia, CNPJ, telefone..."
                : "Filtrar por nome, CNPJ, tag, telefone..."
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-10 w-full rounded-xl bg-muted px-4 pr-10 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
          />
        </div>
        {isCompaniesView ? (
          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs text-muted-foreground font-semibold mr-1">Tipo:</span>
            <MotionAppNavLink
              href={buildAppRoutePath("contacts", { tabId: "companies" })}
              whileTap={{ scale: 0.92 }}
              onNavigate={() => setCompanyTypeFilter("all")}
              className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                companyTypeFilter === "all"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              Todas
            </MotionAppNavLink>
            <MotionAppNavLink
              href={buildUrlWithSearchParams(buildAppRoutePath("contacts", { tabId: "companies" }), { type: "company" })}
              whileTap={{ scale: 0.92 }}
              onNavigate={() => setCompanyTypeFilter("company")}
              className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                companyTypeFilter === "company"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              PJ (CNPJ)
            </MotionAppNavLink>
            <MotionAppNavLink
              href={buildUrlWithSearchParams(buildAppRoutePath("contacts", { tabId: "companies" }), { type: "person" })}
              whileTap={{ scale: 0.92 }}
              onNavigate={() => setCompanyTypeFilter("person")}
              className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                companyTypeFilter === "person"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              PF (CPF)
            </MotionAppNavLink>
            {canCreateContact && (
              <button
                type="button"
                onClick={() => openStandaloneCompanyDrawer()}
                className="sm:ml-2 inline-flex min-h-9 h-9 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 text-xs font-bold text-primary hover:bg-primary/20 transition cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Nova Empresa
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
            <span className="text-xs text-muted-foreground font-semibold mr-1">Canal:</span>
            <MotionAppNavLink
              href={buildAppRoutePath("contacts", { tabId: "all" })}
              data-tour="contacts.tab-all"
              whileTap={{ scale: 0.92 }}
              onNavigate={() => setChannelFilter("all")}
              className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                channelFilter === "all"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
              }`}
            >
              Todos
            </MotionAppNavLink>
            <SystemTooltip content="Apenas WhatsApp">
              <MotionAppNavLink
                href={buildAppRoutePath("contacts", { tabId: "whatsapp" })}
                data-tour="contacts.tab-whatsapp"
                aria-label="Filtrar canal WhatsApp"
                whileTap={{ scale: 0.92 }}
                onNavigate={() => setChannelFilter("whatsapp")}
                className={`grid h-9 w-9 place-items-center rounded-full transition cursor-pointer ${
                  channelFilter === "whatsapp"
                    ? "bg-primary text-primary-foreground shadow-soft"
                    : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
                }`}
              >
                <WhatsappLogo className="h-4.5 w-4.5" />
              </MotionAppNavLink>
            </SystemTooltip>
            <SystemTooltip content="Apenas Instagram">
              <MotionAppNavLink
                href={buildAppRoutePath("contacts", { tabId: "instagram" })}
                data-tour="contacts.tab-instagram"
                aria-label="Filtrar canal Instagram"
                whileTap={{ scale: 0.92 }}
                onNavigate={() => setChannelFilter("instagram")}
                className={`grid h-9 w-9 place-items-center rounded-full transition cursor-pointer ${
                  channelFilter === "instagram"
                    ? "bg-primary text-primary-foreground shadow-soft"
                    : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
                }`}
              >
                <InstagramLogo className="h-4.5 w-4.5" />
              </MotionAppNavLink>
            </SystemTooltip>
            <SystemTooltip content="Apenas Messenger">
              <MotionAppNavLink
                href={buildAppRoutePath("contacts", { tabId: "messenger" })}
                data-tour="contacts.tab-messenger"
                aria-label="Filtrar canal Messenger"
                whileTap={{ scale: 0.92 }}
                onNavigate={() => setChannelFilter("messenger")}
                className={`grid h-9 w-9 place-items-center rounded-full transition cursor-pointer ${
                  channelFilter === "messenger"
                    ? "bg-primary text-primary-foreground shadow-soft"
                    : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
                }`}
              >
                <MessengerLogo className="h-4.5 w-4.5" />
              </MotionAppNavLink>
            </SystemTooltip>
            <SystemTooltip content="Apenas Site (Live Chat)">
              <MotionAppNavLink
                href={buildAppRoutePath("contacts", { tabId: "livechat" })}
                data-tour="contacts.tab-site"
                aria-label="Filtrar canal Site (Live Chat)"
                whileTap={{ scale: 0.92 }}
                onNavigate={() => setChannelFilter("livechat")}
                className={`grid h-9 w-9 place-items-center rounded-full transition cursor-pointer ${
                  channelFilter === "livechat"
                    ? "bg-primary text-primary-foreground shadow-soft"
                    : "bg-muted text-muted-foreground hover:bg-border hover:text-primary"
                }`}
              >
                <SiteLogo className="h-4.5 w-4.5" />
              </MotionAppNavLink>
            </SystemTooltip>
          </div>
        )}
      </div>

      {/* Main Table (Desktop View) */}
      <div className="hidden md:flex flex-1 bg-card rounded-2xl border border-border shadow-soft overflow-hidden flex-col">
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          {isCompaniesView ? (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground bg-muted/40">
                  <th className="py-4 px-6">Empresa / Razão Social</th>
                  <th className="py-4 px-4">CNPJ / Documento</th>
                  <th className="py-4 px-4">Segmento</th>
                  <th className="py-4 px-4">Contato</th>
                  <th className="py-4 px-4">Vínculos</th>
                  <th className="py-4 px-6 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className={`divide-y divide-line transition-opacity duration-150 ${loadingCompanies && companyRows.length > 0 ? "opacity-60 pointer-events-none" : "opacity-100"}`}>
                {loadingCompanies && companyRows.length === 0 ? (
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={`skel-comp-${idx}`} className="animate-in fade-in duration-150">
                      <td className="py-3.5 px-6">
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-9 w-9 rounded-xl shrink-0" />
                          <div className="space-y-1">
                            <Skeleton className="h-3.5 w-36 rounded" />
                            <Skeleton className="h-2.5 w-24 rounded" />
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4"><Skeleton className="h-4 w-28 rounded" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-4 w-20 rounded" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-3.5 w-28 rounded" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-4 w-24 rounded" /></td>
                      <td className="py-3.5 px-6 text-right"><Skeleton className="h-7 w-24 rounded-lg ml-auto" /></td>
                    </tr>
                  ))
                ) : companyRows.length > 0 ? (
                  companyRows.map((acc) => {
                    const accountHref = buildUrlWithSearchParams(
                      buildAppRoutePath("contacts", { tabId: "companies" }),
                      { account: acc.id },
                    );
                    return (
                    <tr
                      key={acc.id}
                      onClick={(e) => {
                        if (handleModifiedNewTabClick(e, accountHref)) return;
                        setSelectedAccountId(acc.id);
                      }}
                      onMouseDown={(e) => handleMiddleClickMouseDown(e, accountHref)}
                      onAuxClick={(e) => handleMiddleClickAuxOpen(e, accountHref)}
                      className="group/company-row hover:bg-muted/10 transition text-xs font-semibold text-foreground/90 cursor-pointer"
                    >
                      <td className="py-3.5 px-6">
                        <div className="flex items-center gap-3">
                          <div className="grid h-9 w-9 place-items-center rounded-xl bg-primary/10 text-primary border border-primary/20 shrink-0">
                            {acc.type === "company" ? <Building2 className="h-4.5 w-4.5" /> : <User className="h-4.5 w-4.5" />}
                          </div>
                          <div className="min-w-0">
                            <span className="block font-bold text-foreground truncate max-w-[260px] transition-colors group-hover/company-row:text-primary">{acc.name}</span>
                            <span className="text-[10px] text-muted-foreground font-medium block truncate max-w-[260px]">
                              {acc.tradeName ? `Fantasia: ${acc.tradeName}` : acc.type === "company" ? "Pessoa Jurídica" : "Pessoa Física"}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-primary/10 border border-primary/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-primary">
                            {acc.type === "company" ? "PJ" : "PF"}
                          </span>
                          {acc.document ? (
                            <span className="font-mono text-xs text-foreground">
                              {acc.type === "company" ? formatCNPJ(acc.document) : formatCPF(acc.document)}
                            </span>
                          ) : (
                            <span className="text-muted-foreground italic font-medium">Não informado</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {acc.segment ? (
                          <span className="rounded-lg bg-muted px-2 py-1 text-[10px] font-bold text-foreground border border-border">
                            {acc.segment}
                          </span>
                        ) : (
                          <span className="text-muted-foreground italic font-medium text-[11px]">Não informado</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 space-y-0.5">
                        {acc.phone ? (
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <Phone className="h-3 w-3 shrink-0" />
                            <span>{formatPhoneNumber(acc.phone)}</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 text-muted-foreground/60 italic">
                            <Phone className="h-3 w-3 shrink-0" />
                            <span>Sem telefone</span>
                          </div>
                        )}
                        {acc.email && (
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <Mail className="h-3 w-3 shrink-0" />
                            <span className="truncate max-w-[160px]">{acc.email}</span>
                          </div>
                        )}
                        {acc.website && (
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <Globe className="h-3 w-3 shrink-0" />
                            <span className="truncate max-w-[160px]">{acc.website}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 rounded-md bg-muted/70 border border-border px-2 py-0.5 text-[10px] font-bold text-foreground">
                            <Users className="h-3 w-3 text-primary" />
                            {acc.contactsCount} {acc.contactsCount === 1 ? "contato" : "contatos"}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md bg-muted/70 border border-border px-2 py-0.5 text-[10px] font-bold text-foreground">
                            <Briefcase className="h-3 w-3 text-primary" />
                            {acc.dealsCount} {acc.dealsCount === 1 ? "negociação" : "negociações"}
                          </span>
                        </div>
                      </td>
                      <td className="py-3.5 px-6 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-2">
                          <SystemTooltip content="Abrir ficha completa, contatos e negociações da empresa">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedAccountId(acc.id);
                              }}
                              onMouseDown={(e) => {
                                e.stopPropagation();
                                handleMiddleClickMouseDown(e, accountHref);
                              }}
                              onAuxClick={(e) => {
                                e.stopPropagation();
                                handleMiddleClickAuxOpen(e, accountHref);
                              }}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                              Ver Empresa
                            </button>
                          </SystemTooltip>
                        </div>
                      </td>
                    </tr>
                    );
                  })
                ) : !loadingCompanies ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-xs text-muted-foreground font-medium">
                      Nenhuma empresa encontrada com os filtros aplicados.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line text-[11px] font-extrabold uppercase tracking-wider text-muted-foreground bg-muted/40">
                  <th className="py-4 px-6">Nome / Cliente</th>
                  <th className="py-4 px-4">Canal</th>
                  <th className="py-4 px-4">Contato</th>
                  <th className="py-4 px-4">CNPJ</th>
                  <th className="py-4 px-4">Marcadores (Tags)</th>
                  <th className="py-4 px-4">Responsável</th>
                  <th className="py-4 px-6 text-right">Acoes</th>
                </tr>
              </thead>
              <tbody className={`divide-y divide-line transition-opacity duration-150 ${loadingContacts && filteredContacts.length > 0 ? "opacity-60 pointer-events-none" : "opacity-100"}`}>
                {loadingContacts && filteredContacts.length === 0 ? (
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={`skel-${idx}`} className="animate-in fade-in duration-150">
                      <td className="py-3.5 px-6">
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-9 w-9 rounded-full shrink-0" />
                          <div className="space-y-1">
                            <Skeleton className="h-3.5 w-28 rounded" />
                            <Skeleton className="h-2.5 w-16 rounded" />
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4"><Skeleton className="h-5 w-20 rounded-full" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-3.5 w-28 rounded" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-3.5 w-24 rounded" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-4 w-16 rounded" /></td>
                      <td className="py-3.5 px-4"><Skeleton className="h-4 w-20 rounded" /></td>
                      <td className="py-3.5 px-6 text-right"><Skeleton className="h-7 w-20 rounded-lg ml-auto" /></td>
                    </tr>
                  ))
                ) : filteredContacts.length > 0 ? (
                  filteredContacts.map((c) => (
                    <tr key={c.id} className="hover:bg-muted/10 transition text-xs font-semibold text-foreground/90">
                      <td className="py-3.5 px-6">
                        <div className="flex items-center gap-3">
                          <ContactAvatar avatar={c.avatar} name={c.name} initials={c.initials} initialsBg={c.initialsBg} size="h-9 w-9" />
                          <div>
                            <span className="block font-bold text-foreground">{c.name}</span>
                            <span className="text-[10px] text-muted-foreground font-medium">Cadastrado</span>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold text-white shadow-soft ${c.channel === "whatsapp" ? "bg-emerald-500" : c.channel === "instagram" ? "bg-gradient-to-tr from-yellow-500 to-purple-600" : c.channel === "livechat" ? "bg-sky-500" : "bg-blue-600"}`}>
                            {c.channel === "whatsapp" && <><WhatsappLogo className="h-3 w-3" /> WhatsApp</>}
                            {c.channel === "instagram" && <><InstagramLogo className="h-3 w-3" /> Instagram</>}
                            {c.channel === "messenger" && <><MessengerLogo className="h-3 w-3" /> Messenger</>}
                            {c.channel === "livechat" && <><SiteLogo className="h-3 w-3" /> Site</>}
                          </span>
                          {c.channel !== "livechat" && c.hasSiteJourney && (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <AppNavLink
                                  href={buildUrlWithSearchParams(
                                    buildAppRoutePath("contacts", { tabId: channelFilter }),
                                    { journey: c.id },
                                  )}
                                  onNavigate={() => setJourneyTarget({ contactId: c.id, visitorId: c.siteVisitorId, name: c.name })}
                                  className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[9px] font-extrabold text-sky-600 dark:text-sky-400 hover:bg-sky-500/20 transition cursor-pointer"
                                >
                                  <SiteLogo className="h-2.5 w-2.5" />
                                  Site
                                </AppNavLink>
                              </TooltipTrigger>
                              <TooltipContent side="top">Vínculo com Visitante do Site — Clique para ver Jornada</TooltipContent>
                            </Tooltip>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 space-y-1">
                        {(() => {
                          const primaryObj =
                            c.phones.find((p) => p.isPrimary) || c.phones[0];
                          const extraPhones = c.phones.filter(
                            (p) => primaryObj && p.id !== primaryObj.id,
                          );
                          const displayPhone = primaryObj?.phone || c.phone;
                          return (
                            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                              <Phone className="h-3 w-3 shrink-0" />
                              <span className="font-mono text-foreground">
                                {displayPhone ? formatPhoneNumber(displayPhone) : "Número não informado"}
                              </span>
                              {primaryObj && (
                                <ContactPhoneTypeBadge
                                  type={primaryObj.type}
                                  label={primaryObj.label}
                                  isPrimary={primaryObj.isPrimary}
                                  size="xs"
                                />
                              )}
                              {extraPhones.length > 0 && (
                                <SystemTooltip
                                  content={
                                    <div className="space-y-1 py-0.5">
                                      <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                        Outros números deste contato
                                      </p>
                                      {extraPhones.map((ep) => (
                                        <div
                                          key={ep.id || ep.phone}
                                          className="flex items-center justify-between gap-3 text-[11px]"
                                        >
                                          <span className="font-mono font-bold text-popover-foreground">
                                            {formatPhoneNumber(ep.phone)}
                                          </span>
                                          <span className="text-[10px] text-primary font-semibold">
                                            {getContactPhoneTypeLabel(ep.type, ep.label)}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  }
                                >
                                  <span className="inline-flex items-center rounded-md bg-primary/10 border border-primary/25 px-1.5 py-0.5 text-[10px] font-bold text-primary cursor-default">
                                    +{extraPhones.length}
                                  </span>
                                </SystemTooltip>
                              )}
                            </div>
                          );
                        })()}
                        {c.whatsappUsername && c.channel === "whatsapp" && (
                          <div className="text-primary font-semibold">@{c.whatsappUsername}</div>
                        )}
                        {c.email && (
                          <div className="flex items-center gap-1.5 text-muted-foreground">
                            <Mail className="h-3 w-3" />
                            <span className="truncate max-w-[150px]">{c.email}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {c.accountName ? (
                          c.accountId ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <AppNavLink
                                  href={buildUrlWithSearchParams(
                                    buildAppRoutePath("contacts", { tabId: "companies" }),
                                    { account: c.accountId },
                                  )}
                                  onNavigate={() => setSelectedAccountId(c.accountId)}
                                  className="group/company block text-left cursor-pointer focus:outline-none"
                                >
                                  <div className="flex items-center gap-1 text-foreground transition-colors group-hover/company:text-primary">
                                    <Building className="h-3 w-3 text-muted-foreground transition-colors group-hover/company:text-primary shrink-0" />
                                    <span className="transition-colors group-hover/company:text-primary">
                                      {c.accountName}
                                    </span>
                                  </div>
                                  {c.accountDocument && (
                                    <span className="block text-[10px] text-muted-foreground font-mono">
                                      {c.accountType === "company" ? formatCNPJ(c.accountDocument) : formatCPF(c.accountDocument)}
                                    </span>
                                  )}
                                </AppNavLink>
                              </TooltipTrigger>
                              <TooltipContent side="top">Abrir ficha da empresa</TooltipContent>
                            </Tooltip>
                          ) : (
                            <div>
                              <div className="flex items-center gap-1 text-foreground">
                                <Building className="h-3 w-3 text-muted-foreground shrink-0" />
                                {c.accountName}
                              </div>
                              {c.accountDocument && (
                                <span className="block text-[10px] text-muted-foreground font-mono">
                                  {c.accountType === "company" ? formatCNPJ(c.accountDocument) : formatCPF(c.accountDocument)}
                                </span>
                              )}
                            </div>
                          )
                        ) : (
                          <span className="text-muted-foreground italic font-medium">Nenhum</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap gap-1 max-w-[180px]">
                          {c.tags.map((tag) => (
                            <span key={tag} className="rounded bg-primary-soft/50 px-1.5 py-0.5 text-[9px] font-bold text-primary border border-primary/10">{tag}</span>
                          ))}
                          {c.tags.length === 0 && <span className="text-muted-foreground italic font-medium text-[10px]">Sem tags</span>}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {(() => {
                          const opName = c.operatorId ? operators.find(o => o.id === c.operatorId)?.name : null;
                          const walletOpName = c.walletOperatorId ? operators.find(o => o.id === c.walletOperatorId)?.name : null;
                          const attendance = resolveContactAttendanceDisplay({
                            tenantId: tenant,
                            operatorId: c.operatorId,
                            operatorName: opName,
                            walletOperatorName: walletOpName,
                            responsibleName: c.responsibleName,
                            latestQueueState: c.latestQueueState,
                            latestTriageState: c.latestTriageState,
                            latestTriageLabel: c.latestTriageLabel,
                            latestTriageTargetFunnel: c.latestTriageTargetFunnel,
                          });

                          if (attendance.tone === "awaiting_approval") {
                            return (
                              <SystemTooltip content={attendance.tooltip || "Aguardando aprovação do SDR"}>
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-orange-500/30 bg-orange-500/15 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-orange-700 dark:text-orange-300">
                                  <Clock className="h-3 w-3 shrink-0" />
                                  {attendance.label}
                                </span>
                              </SystemTooltip>
                            );
                          }

                          if (attendance.tone === "automation") {
                            return (
                              <SystemTooltip content={attendance.tooltip || "Atendimento na automação"}>
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-sky-700 dark:text-sky-300">
                                  <Bot className="h-3 w-3 shrink-0" />
                                  {attendance.label}
                                </span>
                              </SystemTooltip>
                            );
                          }

                          if (attendance.tone === "queue") {
                            return (
                              <SystemTooltip content={attendance.tooltip || "Conversa aberta na fila de espera do chat aguardando captura por um operador."}>
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                                  <MessagesSquare className="h-3 w-3 shrink-0" />
                                  {attendance.label}
                                </span>
                              </SystemTooltip>
                            );
                          }

                          if (attendance.tone === "unassigned") {
                            return (
                              <SystemTooltip content={attendance.tooltip || "Contato sem responsável atribuído."}>
                                <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                                  <User className="h-3 w-3 shrink-0 opacity-70" />
                                  {attendance.label}
                                </span>
                              </SystemTooltip>
                            );
                          }

                          const operatorBadge = (
                            <span className="inline-flex items-center gap-1.5 font-bold text-foreground">
                              <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
                              {attendance.label}
                            </span>
                          );

                          return attendance.tooltip ? (
                            <SystemTooltip content={attendance.tooltip}>
                              {operatorBadge}
                            </SystemTooltip>
                          ) : (
                            operatorBadge
                          );
                        })()}
                      </td>
                      <td className="py-3.5 px-6 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {(c.hasSiteJourney || c.channel === "livechat") && (
                            <SystemTooltip content="Ver Jornada do Cliente no Site (Páginas, Cliques e Tempo)">
                              <AppNavLink
                                href={buildUrlWithSearchParams(
                                  buildAppRoutePath("contacts", { tabId: channelFilter }),
                                  { journey: c.id },
                                )}
                                onNavigate={() => setJourneyTarget({ contactId: c.id, visitorId: c.siteVisitorId, name: c.name })}
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/25 bg-primary/10 px-2.5 text-[11px] font-bold text-primary hover:bg-primary/20 transition cursor-pointer"
                              >
                                <MousePointerClick className="h-3.5 w-3.5" />
                                Jornada
                              </AppNavLink>
                            </SystemTooltip>
                          )}
                          <SystemTooltip
                            content={
                              c.dealsCount > 0
                                ? `Ver negociações vinculadas (${c.dealsCount})`
                                : "Ver negociações vinculadas"
                            }
                          >
                            <AppNavLink
                              href={buildUrlWithSearchParams(
                                buildAppRoutePath("contacts", { tabId: channelFilter }),
                                { deals: c.id },
                              )}
                              onNavigate={() => openContactDealsDrawer(c)}
                              aria-label="Ver negociações vinculadas"
                              className="grid h-8 w-8 place-items-center rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
                            >
                              <Briefcase className="h-3.5 w-3.5" />
                            </AppNavLink>
                          </SystemTooltip>
                          {canEditContact && (
                            <SystemTooltip content="Editar Cadastro">
                              <button
                                type="button"
                                aria-label={`Editar cadastro de ${c.name}`}
                                onClick={() => startEditing(c)}
                                className="grid h-8 w-8 place-items-center rounded-lg border border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </button>
                            </SystemTooltip>
                          )}
                          <div data-tour="contacts.attend">
                            <ContactPhoneChatLauncher
                              phones={c.phones}
                              fallbackPhone={c.phone}
                              contactId={c.id}
                              conversationId={c.latestConversationId}
                              triggerLabel="Conversar"
                              onSelectPhone={(target) => handleStartChat(c.id, undefined, target)}
                            />
                          </div>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : !loadingContacts ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-xs text-muted-foreground font-medium">
                      Nenhum cliente encontrado com os filtros aplicados.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Mobile Native Cards View (Exibido apenas em telas menores) */}
      <div className="flex flex-1 min-h-0 flex-col gap-3 overflow-y-auto md:hidden mt-1 pr-0.5 pb-14">
        {isCompaniesView ? (
          loadingCompanies && companyRows.length === 0 ? (
            Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={`mobile-skel-comp-${idx}`}
                className="bg-card rounded-2xl p-4 border border-border shadow-soft flex flex-col gap-3 shrink-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <Skeleton className="h-10 w-10 rounded-xl shrink-0" />
                    <div className="space-y-1.5">
                      <Skeleton className="h-3.5 w-36 rounded" />
                      <Skeleton className="h-2.5 w-24 rounded" />
                    </div>
                  </div>
                  <Skeleton className="h-5 w-10 rounded-md" />
                </div>
                <Skeleton className="h-16 w-full rounded-xl" />
                <div className="flex items-center justify-between pt-1">
                  <Skeleton className="h-5 w-20 rounded-md" />
                  <Skeleton className="h-9 w-28 rounded-xl" />
                </div>
              </div>
            ))
          ) : companyRows.length > 0 ? (
            companyRows.map((acc) => {
              const accountHref = buildUrlWithSearchParams(
                buildAppRoutePath("contacts", { tabId: "companies" }),
                { account: acc.id },
              );
              return (
              <div
                key={acc.id}
                onClick={(e) => {
                  if (handleModifiedNewTabClick(e, accountHref)) return;
                  setSelectedAccountId(acc.id);
                }}
                onMouseDown={(e) => handleMiddleClickMouseDown(e, accountHref)}
                onAuxClick={(e) => handleMiddleClickAuxOpen(e, accountHref)}
                className="bg-card rounded-2xl p-4 border border-border shadow-soft flex flex-col gap-3 cursor-pointer shrink-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="grid h-10 w-10 place-items-center rounded-xl bg-primary/10 text-primary border border-primary/20 shrink-0">
                      {acc.type === "company" ? <Building2 className="h-5 w-5" /> : <User className="h-5 w-5" />}
                    </div>
                    <div className="min-w-0">
                      <span className="block font-bold text-sm text-foreground leading-tight truncate">{acc.name}</span>
                      <span className="text-[10px] text-muted-foreground font-medium block truncate">
                        {acc.tradeName ? `Fantasia: ${acc.tradeName}` : acc.type === "company" ? "Pessoa Jurídica" : "Pessoa Física"}
                      </span>
                    </div>
                  </div>
                  <span className="rounded-md bg-primary/10 border border-primary/20 px-2 py-0.5 text-[10px] font-bold uppercase text-primary shrink-0">
                    {acc.type === "company" ? "PJ" : "PF"}
                  </span>
                </div>

                <div className="bg-muted/40 rounded-xl p-3 text-xs space-y-1.5 border border-border/50">
                  {acc.document && (
                    <div className="font-mono text-foreground font-semibold">
                      {acc.type === "company" ? formatCNPJ(acc.document) : formatCPF(acc.document)}
                    </div>
                  )}
                  {acc.phone && (
                    <div className="flex items-center gap-1.5 text-muted-foreground">
                      <Phone className="h-3.5 w-3.5 text-primary" />
                      <span>{formatPhoneNumber(acc.phone)}</span>
                    </div>
                  )}
                  {acc.email && (
                    <div className="flex items-center gap-1.5 text-muted-foreground text-[11px]">
                      <Mail className="h-3 w-3" />
                      <span className="truncate">{acc.email}</span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60">
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold text-foreground">
                      <Users className="h-3 w-3 text-primary" />
                      {acc.contactsCount}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[10px] font-bold text-foreground">
                      <Briefcase className="h-3 w-3 text-primary" />
                      {acc.dealsCount}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Ver empresa ${acc.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (handleModifiedNewTabClick(e, accountHref)) return;
                      setSelectedAccountId(acc.id);
                    }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      handleMiddleClickMouseDown(e, accountHref);
                    }}
                    onAuxClick={(e) => {
                      e.stopPropagation();
                      handleMiddleClickAuxOpen(e, accountHref);
                    }}
                    className="min-h-10 py-2 px-3.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold inline-flex items-center gap-1.5 shadow-soft hover:opacity-95 transition cursor-pointer"
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                    <span>Ver Empresa</span>
                  </button>
                </div>
              </div>
              );
            })
          ) : (
            <div className="p-8 text-center text-xs text-muted-foreground font-medium bg-card rounded-2xl border border-border">
              Nenhuma empresa encontrada com os filtros aplicados.
            </div>
          )
        ) : loadingContacts && filteredContacts.length === 0 ? (
          Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={`mobile-skel-contact-${idx}`}
              className="bg-card rounded-2xl p-4 border border-border shadow-soft flex flex-col gap-3 shrink-0"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-10 w-10 rounded-full shrink-0" />
                  <div className="space-y-1.5">
                    <Skeleton className="h-3.5 w-32 rounded" />
                    <Skeleton className="h-2.5 w-20 rounded" />
                  </div>
                </div>
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
              <Skeleton className="h-14 w-full rounded-xl" />
              <div className="flex items-center gap-2 pt-1">
                <Skeleton className="h-9 flex-1 rounded-xl" />
                <Skeleton className="h-9 flex-1 rounded-xl" />
              </div>
            </div>
          ))
        ) : filteredContacts.length > 0 ? (
          filteredContacts.map((c) => {
            const opName = c.operatorId ? operators.find(o => o.id === c.operatorId)?.name : null;
            const walletOpName = c.walletOperatorId ? operators.find(o => o.id === c.walletOperatorId)?.name : null;
            const attendance = resolveContactAttendanceDisplay({
              tenantId: tenant,
              operatorId: c.operatorId,
              operatorName: opName,
              walletOperatorName: walletOpName,
              responsibleName: c.responsibleName,
              latestQueueState: c.latestQueueState,
              latestTriageState: c.latestTriageState,
              latestTriageLabel: c.latestTriageLabel,
              latestTriageTargetFunnel: c.latestTriageTargetFunnel,
            });
            const dotClass =
              attendance.tone === "awaiting_approval"
                ? "bg-orange-500"
                : attendance.tone === "automation"
                  ? "bg-sky-500"
                  : attendance.tone === "queue"
                    ? "bg-amber-500"
                    : attendance.tone === "unassigned"
                      ? "bg-muted-foreground/50"
                      : "bg-emerald-500";
            const statusTextClass =
              attendance.tone === "awaiting_approval"
                ? "text-orange-600 dark:text-orange-400 font-semibold"
                : attendance.tone === "automation"
                  ? "text-sky-600 dark:text-sky-400 font-semibold"
                  : attendance.tone === "queue"
                    ? "text-amber-600 dark:text-amber-400 font-semibold"
                    : "text-muted-foreground font-medium";

            const mobileStatusLabel = (
              <span className={`inline-flex items-center gap-1.5 text-[10px] ${statusTextClass}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
                {attendance.mobileLabel}
              </span>
            );

            return (
              <div key={c.id} className="bg-card rounded-2xl p-4 border border-border shadow-soft flex flex-col gap-3">
                {/* Linha Topo: Avatar + Nome + Badge Canal */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <ContactAvatar avatar={c.avatar} name={c.name} initials={c.initials} initialsBg={c.initialsBg} size="h-10 w-10" />
                    <div>
                      <span className="block font-bold text-sm text-foreground leading-tight">{c.name}</span>
                      {attendance.tooltip ? (
                        <SystemTooltip content={attendance.tooltip}>
                          {mobileStatusLabel}
                        </SystemTooltip>
                      ) : (
                        mobileStatusLabel
                      )}
                    </div>
                  </div>
                  <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold text-white ${c.channel === "whatsapp" ? "bg-emerald-500" : c.channel === "instagram" ? "bg-gradient-to-tr from-yellow-500 to-purple-600" : c.channel === "livechat" ? "bg-sky-500" : "bg-blue-600"}`}>
                    {c.channel === "whatsapp" && <WhatsappLogo className="h-3 w-3" />}
                    {c.channel === "instagram" && <InstagramLogo className="h-3 w-3" />}
                    {c.channel === "messenger" && <MessengerLogo className="h-3 w-3" />}
                    {c.channel === "livechat" && <SiteLogo className="h-3 w-3" />}
                    <span className="capitalize">{c.channel === "livechat" ? "Site" : c.channel}</span>
                  </span>
                </div>

                {/* Dados do contato e cliente vinculado */}
                <div className="bg-muted/40 rounded-xl p-3 text-xs space-y-1.5 border border-border/50">
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span className="flex items-center gap-1.5 flex-wrap">
                      <Phone className="h-3.5 w-3.5 text-primary" />
                      <span className="font-semibold text-foreground">{c.phone ? formatPhoneNumber(c.phone) : "Número não informado"}</span>
                      {c.phones.length > 1 && (
                        <span className="inline-flex items-center rounded-md bg-primary/10 border border-primary/25 px-1.5 py-0.5 text-[10px] font-bold text-primary">
                          +{c.phones.length - 1}
                        </span>
                      )}
                    </span>
                    {c.accountName && (
                      <span className="text-[10px] text-emerald-600 font-mono bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-100">
                        {c.accountName}
                      </span>
                    )}
                  </div>
                  {c.email && (
                    <div className="flex items-center gap-1.5 text-muted-foreground text-[11px]">
                      <Mail className="h-3 w-3" />
                      <span className="truncate">{c.email}</span>
                    </div>
                  )}
                  {c.whatsappUsername && c.channel === "whatsapp" && <div className="font-semibold text-primary">@{c.whatsappUsername}</div>}
                </div>

                {/* Tags */}
                {c.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {c.tags.map((tag) => (
                      <span key={tag} className="rounded-full bg-primary-soft/60 px-2 py-0.5 text-[10px] font-bold text-primary border border-primary/20">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                {/* Ações */}
                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/60">
                  {(c.hasSiteJourney || c.channel === "livechat") && (
                    <AppNavLink
                      href={buildUrlWithSearchParams(
                        buildAppRoutePath("contacts", { tabId: channelFilter }),
                        { journey: c.id },
                      )}
                      onNavigate={() => setJourneyTarget({ contactId: c.id, visitorId: c.siteVisitorId, name: c.name })}
                      className="flex-1 min-h-10 py-2 px-3 rounded-xl border border-primary/25 bg-primary/10 hover:bg-primary/20 text-primary text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                    >
                      <MousePointerClick className="h-3.5 w-3.5" />
                      <span>Jornada</span>
                    </AppNavLink>
                  )}
                  <AppNavLink
                    href={buildUrlWithSearchParams(
                      buildAppRoutePath("contacts", { tabId: channelFilter }),
                      { deals: c.id },
                    )}
                    onNavigate={() => openContactDealsDrawer(c)}
                    className="flex-1 min-h-10 py-2 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                  >
                    <Briefcase className="h-3.5 w-3.5" />
                    <span>Negociações{c.dealsCount > 0 ? ` (${c.dealsCount})` : ""}</span>
                  </AppNavLink>
                  {canEditContact && (
                    <button
                      type="button"
                      onClick={() => startEditing(c)}
                      className="flex-1 min-h-10 py-2 px-3 rounded-xl border border-border bg-card hover:bg-muted text-foreground text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                      <span>Editar</span>
                    </button>
                  )}
                  <ContactPhoneChatLauncher
                    phones={c.phones}
                    fallbackPhone={c.phone}
                    contactId={c.id}
                    conversationId={c.latestConversationId}
                    triggerLabel="Iniciar Chat"
                    className="flex-1 min-h-10 py-2 px-3 rounded-xl justify-center whitespace-nowrap"
                    onSelectPhone={(target) => handleStartChat(c.id, undefined, target)}
                  />
                </div>
              </div>
            );
          })
        ) : (
          <div className="p-8 text-center text-xs text-muted-foreground font-medium bg-card rounded-2xl border border-border">
            Nenhum cliente encontrado com os filtros aplicados.
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 pt-2.5 shrink-0 text-xs text-muted-foreground">
        {isCompaniesView ? (
          <>
            <span>
              {loadingCompanies
                ? "Carregando empresas..."
                : `${companyRows.length} de ${totalCompanies} empresas`}
            </span>
            {companyRows.length < totalCompanies && (
              <button
                type="button"
                disabled={loadingCompanies}
                onClick={async () => {
                  setLoadingCompanies(true);
                  try {
                    await loadCompanies(companyRows.length);
                  } catch (error) {
                    toast.error(error instanceof Error ? error.message : "Erro ao carregar empresas.");
                  } finally {
                    setLoadingCompanies(false);
                  }
                }}
                className="rounded-lg border border-border px-3 py-2 font-semibold text-primary hover:bg-muted disabled:opacity-50"
              >
                Carregar mais
              </button>
            )}
          </>
        ) : (
          <>
            <span>{loadingContacts ? "Carregando contatos..." : `${contactRows.length} de ${totalContacts} contatos`}</span>
            {loadingContacts && contactRows.length > 0 && (
              <span className="inline-block h-1.5 w-20 rounded-full bg-muted overflow-hidden sdr-sync-bar" aria-hidden="true" />
            )}
            {contactRows.length < totalContacts && (
              <button type="button" disabled={loadingContacts} onClick={async () => {
                setLoadingContacts(true);
                try { await loadContacts(contactRows.length); }
                catch (error) { toast.error(error instanceof Error ? error.message : "Erro ao carregar contatos."); }
                finally { setLoadingContacts(false); }
              }} className="rounded-lg border border-border px-3 py-2 font-semibold text-primary hover:bg-muted disabled:opacity-50">
                Carregar mais
              </button>
            )}
          </>
        )}
      </div>

      {/* MODAL: BUSCA GLOBAL DE CONVERSAS */}
      <AnimatePresence>
        {showSearchModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setShowSearchModal(false)}
            className="fixed inset-0 z-[120] flex items-start justify-center bg-black/50 backdrop-blur-sm p-3 sm:p-4 pt-14 sm:pt-20"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: -12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: -12 }}
              transition={{ type: "spring", damping: 28, stiffness: 320 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl rounded-3xl bg-card border border-border shadow-2xl flex flex-col overflow-hidden"
              style={{ maxHeight: "75vh" }}
            >
              {/* Search Input Bar */}
              <div className="flex items-center gap-3 px-5 py-4 border-b border-border bg-card">
                <Search className="h-5 w-5 text-primary shrink-0" strokeWidth={2.5} />
                <input
                  ref={globalSearchRef}
                  data-tour="contacts.conversation-search"
                  type="text"
                  value={globalSearch}
                  onChange={(e) => setGlobalSearch(e.target.value)}
                  placeholder="Digite aqui o que esta procurando..."
                  className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none font-medium"
                />
                {globalSearch && (
                  <button onClick={() => setGlobalSearch("")} className="grid h-6 w-6 place-items-center rounded-full hover:bg-muted text-muted-foreground transition cursor-pointer shrink-0">
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
                <button onClick={() => setShowSearchModal(false)} className="grid h-7 w-7 place-items-center rounded-full hover:bg-muted text-muted-foreground transition cursor-pointer shrink-0 ml-1">
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Results */}
              <div className="flex-1 overflow-y-auto scrollbar-thin">

                {/* Estado inicial */}
                {!globalSearch.trim() && (
                  <div className="flex flex-col items-center justify-center py-16 text-center px-6">
                    <div className="h-14 w-14 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
                      <MessagesSquare className="h-7 w-7 text-primary" strokeWidth={1.5} />
                    </div>
                    <p className="text-sm font-bold text-foreground">Busca em todas as conversas</p>
                    <p className="text-xs text-muted-foreground mt-1.5 max-w-sm">
                      Pesquise por qualquer palavra, frase ou trecho de mensagem em todos os atendimentos registrados no sistema.
                    </p>
                  </div>
                )}

                {globalSearch.trim() && searchLoading && (
                  <div className="py-16 text-center text-xs font-semibold text-muted-foreground">Carregando mensagens para busca...</div>
                )}

                {/* Sem resultados */}
                {globalSearch.trim() && !searchLoading && globalResults.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-16 text-center px-6">
                    <div className="h-14 w-14 rounded-2xl bg-muted flex items-center justify-center mb-4">
                      <Search className="h-7 w-7 text-muted-foreground/50" strokeWidth={1.5} />
                    </div>
                    <p className="text-sm font-bold text-foreground">Nenhum atendimento encontrado</p>
                    <p className="text-xs text-muted-foreground mt-1.5">
                      Nao encontramos mensagens com <span className="font-semibold text-foreground">"{globalSearch}"</span>.
                    </p>
                  </div>
                )}

                {/* Lista de resultados */}
                {!searchLoading && globalResults.length > 0 && (
                  <div className="p-3 space-y-2">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground px-2 py-1">
                      {globalResults.length} atendimento{globalResults.length !== 1 ? "s" : ""} encontrado{globalResults.length !== 1 ? "s" : ""}
                    </p>
                    {globalResults.map(({ conv, matchedMessages }) => (
                      <div key={conv.id} className="rounded-2xl border border-border bg-card/60 hover:bg-muted/30 transition overflow-hidden">
                        {/* Header do resultado */}
                        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border/50">
                          <div className="flex items-center gap-3 min-w-0">
                            <ContactAvatar avatar={conv.avatar} name={conv.name} initials={conv.initials} initialsBg={conv.initialsBg} size="h-9 w-9" />
                            <div className="min-w-0">
                              <span className="block font-bold text-sm text-foreground truncate">{conv.name}</span>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-bold text-white ${conv.channel === "whatsapp" ? "bg-emerald-500" : conv.channel === "instagram" ? "bg-gradient-to-tr from-yellow-500 to-purple-600" : "bg-blue-600"}`}>
                                  {conv.channel === "whatsapp" && <WhatsappLogo className="h-2.5 w-2.5" />}
                                  {conv.channel === "instagram" && <InstagramLogo className="h-2.5 w-2.5" />}
                                  {conv.channel === "messenger" && <MessengerLogo className="h-2.5 w-2.5" />}
                                  {conv.channel === "whatsapp" ? "WhatsApp" : conv.channel === "instagram" ? "Instagram" : "Messenger"}
                                </span>
                                <span className="text-[10px] text-muted-foreground font-medium">
                                  {matchedMessages.length} mensagem{matchedMessages.length !== 1 ? "ns" : ""}
                                </span>
                              </div>
                            </div>
                          </div>
                          <AppNavLink
                            href={buildChatRoutePath(conv.id)}
                            onNavigate={() => handleOpenFromSearch(conv.id)}
                            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft"
                          >
                            Abrir Atendimento
                            <ArrowRight className="h-3.5 w-3.5" />
                          </AppNavLink>
                        </div>
                        {/* Mensagens encontradas */}
                        <div className="divide-y divide-border/40">
                          {matchedMessages.slice(0, 3).map((msg) => (
                            <div key={msg.id} className="px-4 py-2.5 flex items-start gap-2.5">
                              <div className={`mt-0.5 shrink-0 rounded-full h-1.5 w-1.5 ${msg.side === "in" ? "bg-emerald-500" : "bg-primary"}`} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-baseline gap-2 mb-0.5">
                                  <span className="text-[10px] font-extrabold text-muted-foreground truncate">{msg.author}</span>
                                  <span className="text-[9px] text-muted-foreground/60 shrink-0">{msg.time}</span>
                                </div>
                                <p className="text-xs text-foreground/80 leading-relaxed line-clamp-2">
                                  <HighlightedText text={msg.text} query={globalSearch} />
                                </p>
                              </div>
                            </div>
                          ))}
                          {matchedMessages.length > 3 && (
                            <div className="px-4 py-2 text-[10px] text-muted-foreground font-medium">
                              + {matchedMessages.length - 3} mensagem{matchedMessages.length - 3 !== 1 ? "ns" : ""} com esta palavra
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* DRAWER: NOVO CONTATO */}
      <Sheet
        open={showAddModal}
        onOpenChange={(open) => {
          setShowAddModal(open);
          if (!open) {
            setCreatingCompany(false);
          }
        }}
      >
        <SheetContent
          side="right"
          className="z-[120] [&>button.absolute]:hidden flex h-full w-full max-w-[500px] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[500px] shadow-2xl border-l border-border"
        >
          <SheetHeader className="flex h-16 shrink-0 flex-row items-center justify-between border-b border-border px-4 sm:px-6 bg-card space-y-0">
            <SheetTitle className="text-base font-extrabold text-foreground flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-primary shrink-0" />
              Cadastrar Novo Contato
            </SheetTitle>
            <SheetClose asChild>
              <button
                type="button"
                aria-label="Fechar"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </SheetClose>
          </SheetHeader>

          <form data-tour="contact-create.form" onSubmit={handleCreateContact} className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden">
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 pb-20 sm:pb-6 space-y-4 text-xs">
              {existingContact && (
                <SelectedExistingContactBanner
                  contact={existingContact}
                  onClear={() => {
                    setExistingContact(null);
                  }}
                />
              )}

              <div className="space-y-1">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Nome Completo *</label>
                <input
                  type="text"
                  required
                  placeholder="Ex: João da Silva"
                  data-tour="contact-create.core"
                  disabled={!!existingContact}
                  value={addForm.name}
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                  className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent disabled:opacity-60"
                />
              </div>

              <ContactPhonesEditor
                disabled={!!existingContact}
                phones={addForm.phones}
                onChange={(nextPhones) => {
                  const primary =
                    (nextPhones.find((p) => p.isPrimary) || nextPhones[0])?.phone || "";
                  setAddForm({ ...addForm, phones: nextPhones, phone: primary });
                }}
              />

              {!existingContact && (
                <PhoneContactSuggestions
                  phone={addForm.phone}
                  name={addForm.name}
                  onSelect={(contact) => {
                    setExistingContact(contact);
                    setCreatingCompany(false);
                    setNewAccount(null);
                    setAddForm((form) => ({
                      ...form,
                      name: contact.name,
                      phone: contact.phone ? maskPhone(contact.phone) : form.phone,
                      email: contact.email || form.email,
                    }));
                  }}
                />
              )}

              {!existingContact && (
                <div data-tour="contact-create.account" className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Empresa / cliente vinculado</label>
                    <button
                      type="button"
                      onClick={() => openStandaloneCompanyDrawer()}
                      className="text-[10px] font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="h-3 w-3" />
                      Nova empresa
                    </button>
                  </div>
                  <AccountPicker
                    value={newAccount?.id || null}
                    selectedAccount={newAccount}
                    onSelectAccount={setNewAccount}
                    lookupUrl="/api/contacts/account-options"
                    placeholder="Buscar empresa por nome ou CNPJ..."
                    onAddNew={(query) => openStandaloneCompanyDrawer(query)}
                  />
                </div>
              )}

              <ContactDealPicker
                value={contactDealInput}
                onChange={setContactDealInput}
                selectedDealMeta={selectedDealMeta}
                onSelectedDealMetaChange={setSelectedDealMeta}
                contactContext={{
                  contactId: existingContact?.id || null,
                  name: existingContact?.name || addForm.name,
                  phone: existingContact?.phone || addForm.phone,
                  accountId: existingContact?.accountId || selectedDealMeta?.account?.id || newAccount?.id || null,
                  accountName: existingContact?.accountName || selectedDealMeta?.account?.name || newAccount?.name || null,
                  linkedDeals: existingContact?.linkedDeals,
                }}
              />

              <div className="space-y-1.5">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">E-mails</label>
                <ContactEmailsEditor
                  disabled={!!existingContact}
                  emails={addForm.emails}
                  placeholder="Ex: joao@empresa.com"
                  onChange={(nextEmails) =>
                    setAddForm({ ...addForm, emails: nextEmails, email: nextEmails[0] || "" })
                  }
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Canal Principal de Envio</label>
                <div className="flex gap-2">
                  {(["whatsapp", "instagram", "messenger"] as Channel[]).map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => setAddForm({ ...addForm, channel: ch })}
                      className={`flex-1 flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition cursor-pointer ${
                        addForm.channel === ch
                          ? "bg-primary border-primary text-primary-foreground shadow-soft"
                          : "bg-card border-border text-muted-foreground hover:bg-muted"
                      }`}
                    >
                      {ch === "whatsapp" && <WhatsappLogo className="h-3.5 w-3.5" />}
                      {ch === "instagram" && <InstagramLogo className="h-3.5 w-3.5" />}
                      {ch === "messenger" && <MessengerLogo className="h-3.5 w-3.5" />}
                      <span className="capitalize">{ch === "whatsapp" ? "WhatsApp" : ch}</span>
                    </button>
                  ))}
                </div>
              </div>

              {!existingContact && (
                <CustomFieldsEditor
                  entity="contact"
                  values={newContactCustomFields}
                  onChange={setNewContactCustomFields}
                  create
                />
              )}
            </div>

            <div className="shrink-0 border-t border-border bg-card px-4 sm:px-6 py-3.5 sm:py-4 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 sm:gap-3">
              <button
                type="button"
                onClick={() => {
                  setShowAddModal(false);
                  setCreatingCompany(false);
                }}
                className="min-h-11 sm:min-h-10 h-11 sm:h-10 w-full sm:w-auto rounded-xl border border-border bg-card px-5 text-xs font-bold text-muted-foreground hover:bg-muted transition cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingContact || creatingCompany}
                data-tour="contact-create.save"
                className="min-h-11 sm:min-h-10 h-11 sm:h-10 w-full sm:w-auto justify-center rounded-xl bg-primary px-6 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft disabled:opacity-50 flex items-center gap-2"
              >
                {savingContact && <Loader2 className="h-4 w-4 animate-spin shrink-0" />}
                {savingContact
                  ? "Salvando..."
                  : existingContact
                    ? isContactDealInputComplete(contactDealInput)
                      ? "Vincular e Iniciar Chat"
                      : "Escolher Negociação e Iniciar Chat"
                    : isContactDealInputComplete(contactDealInput)
                      ? "Criar e Iniciar Chat"
                      : "Escolher Negociação e Salvar"}
              </button>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      <ContactDealModal
        open={showDealModalOnSave}
        onOpenChange={setShowDealModalOnSave}
        value={contactDealInput}
        onChange={setContactDealInput}
        onSelectDealMeta={setSelectedDealMeta}
        confirmLabel={existingContact ? "Vincular e Iniciar Atendimento" : "Confirmar e Criar Contato"}
        submitting={savingContact}
        contactContext={{
          contactId: existingContact?.id || null,
          name: existingContact?.name || addForm.name,
          phone: existingContact?.phone || addForm.phone,
          accountId: existingContact?.accountId || newAccount?.id || null,
          accountName: existingContact?.accountName || newAccount?.name || null,
          linkedDeals: existingContact?.linkedDeals,
        }}
        onConfirm={async (confirmedDeal, meta) => {
          setContactDealInput(confirmedDeal);
          setSelectedDealMeta(meta || null);
          await executeSaveContact(confirmedDeal);
        }}
      />

      {/* DRAWER: EDITAR CONTATO */}
      <Sheet
        open={editingContact !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingContact(null);
            setCreatingCompany(false);
          }
        }}
      >
        <SheetContent
          side="right"
          className="z-[120] [&>button.absolute]:hidden flex h-full w-full max-w-[500px] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[500px] shadow-2xl border-l border-border"
        >
          <SheetHeader className="flex h-16 shrink-0 flex-row items-center justify-between border-b border-border px-4 sm:px-6 bg-card space-y-0">
            <SheetTitle className="text-base font-extrabold text-foreground flex items-center gap-2">
              <Edit2 className="h-4.5 w-4.5 text-primary shrink-0" />
              Editar Cadastro de Cliente
            </SheetTitle>
            <SheetClose asChild>
              <button
                type="button"
                aria-label="Fechar"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </SheetClose>
          </SheetHeader>

          {editingContact && (
            <form data-tour="contacts.editor" onSubmit={handleSaveEdit} className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden">
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 pb-20 sm:pb-6 space-y-4 text-xs">
                {(editingContact.hasSiteJourney || editingContact.channel === "livechat") && (
                  <div className="flex items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/5 p-3.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
                        <MousePointerClick className="h-4.5 w-4.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-foreground">Jornada do Cliente no Site</p>
                        <p className="text-[10px] text-muted-foreground truncate">
                          Páginas visitadas, tempo, rolagem e cliques rastreados
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setJourneyTarget({
                          contactId: editingContact.id,
                          visitorId: editingContact.siteVisitorId,
                          name: editingContact.name,
                        })
                      }
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-[11px] font-bold text-primary-foreground shadow-soft hover:opacity-90 transition cursor-pointer"
                    >
                      <SiteLogo className="h-3.5 w-3.5" />
                      Ver Jornada
                    </button>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Nome Completo *</label>
                  <input
                    type="text"
                    required
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                  />
                </div>

                <ContactPhonesEditor
                  phones={editForm.phones}
                  onChange={(nextPhones) => {
                    const primary =
                      (nextPhones.find((p) => p.isPrimary) || nextPhones[0])?.phone || "";
                    setEditForm({ ...editForm, phones: nextPhones, phone: primary });
                  }}
                />

                {editingContact.channel === "whatsapp" && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Nome de usuário no WhatsApp</label>
                    <input
                      type="text"
                      placeholder="@usuario"
                      value={editForm.whatsappUsername}
                      onChange={(e) => setEditForm({ ...editForm, whatsappUsername: e.target.value })}
                      className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                    />
                    <p className="text-[10px] text-muted-foreground">O nome é para identificação. O envio depende do identificador recebido do WhatsApp ou do telefone.</p>
                  </div>
                )}

                {/* Seção da Empresa / Cliente Vinculado */}
                {creatingCompany ? (
                  <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 space-y-3.5 animate-in fade-in zoom-in-95 duration-150">
                    <div className="flex items-center justify-between border-b border-primary/20 pb-2.5">
                      <div className="flex items-center gap-2">
                        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/20 text-primary">
                          <Building2 className="h-4 w-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-foreground">Nova Empresa / Conta</p>
                          <p className="text-[10px] text-muted-foreground">Cadastre para vincular ao contato</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCreatingCompany(false)}
                        className="text-[11px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        Voltar à busca
                      </button>
                    </div>

                    {/* Tipo PJ ou PF */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setCompanyForm((prev) => ({ ...prev, type: "company" }))}
                        className={`min-h-10 py-2 px-3 rounded-lg border text-xs font-bold transition cursor-pointer ${
                          companyForm.type === "company"
                            ? "bg-primary text-primary-foreground border-primary shadow-xs"
                            : "bg-card border-border text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        Pessoa Jurídica (PJ)
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompanyForm((prev) => ({ ...prev, type: "person" }))}
                        className={`min-h-10 py-2 px-3 rounded-lg border text-xs font-bold transition cursor-pointer ${
                          companyForm.type === "person"
                            ? "bg-primary text-primary-foreground border-primary shadow-xs"
                            : "bg-card border-border text-muted-foreground hover:bg-muted"
                        }`}
                      >
                        Pessoa Física (PF)
                      </button>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">
                        {companyForm.type === "company" ? "Razão Social / Nome da Empresa *" : "Nome Completo *"}
                      </label>
                      <input
                        type="text"
                        required
                        autoFocus
                        placeholder={companyForm.type === "company" ? "Ex: Tecfag Máquinas Ltda" : "Ex: Maria Oliveira"}
                        value={companyForm.name}
                        onChange={(e) => setCompanyForm((prev) => ({ ...prev, name: e.target.value }))}
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                    </div>

                    {companyForm.type === "company" && (
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Nome Fantasia</label>
                        <input
                          type="text"
                          placeholder="Ex: Tecfag"
                          value={companyForm.tradeName}
                          onChange={(e) => setCompanyForm((prev) => ({ ...prev, tradeName: e.target.value }))}
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                    )}

                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">
                        {companyForm.type === "company" ? "CNPJ *" : "CPF *"}
                      </label>
                      <input
                        type="text"
                        required
                        placeholder={companyForm.type === "company" ? "00.000.000/0000-00" : "000.000.000-00"}
                        value={companyForm.document}
                        onChange={(e) =>
                          setCompanyForm((prev) => ({
                            ...prev,
                            document: formatAccountDocumentInput(e.target.value, prev.type),
                          }))
                        }
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground font-mono focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                      {(() => {
                        const mismatch = getInlineDocumentMismatch(companyForm.type, companyForm.document);
                        if (!mismatch) return null;
                        return (
                          <div className="mt-1 space-y-1">
                            <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                              {mismatch.message}
                            </p>
                            <button
                              type="button"
                              onClick={() =>
                                setCompanyForm((prev) => ({
                                  ...prev,
                                  type: mismatch.suggestedType,
                                  document: formatAccountDocumentInput(prev.document, mismatch.suggestedType),
                                }))
                              }
                              className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                            >
                              {mismatch.suggestedLabel}
                            </button>
                          </div>
                        );
                      })()}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Telefone</label>
                        <PhoneCountryInput
                          size="sm"
                          value={companyForm.phone}
                          onChange={(phone) => setCompanyForm((prev) => ({ ...prev, phone }))}
                          buttonClassName="h-9 rounded-l-xl bg-card border-border"
                          inputClassName="h-9 rounded-r-xl bg-card px-3 text-xs text-foreground border-border"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">E-mail</label>
                        <input
                          type="email"
                          placeholder="contato@empresa.com"
                          value={companyForm.email}
                          onChange={(e) => setCompanyForm((prev) => ({ ...prev, email: e.target.value }))}
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end gap-2 pt-2 border-t border-primary/20">
                      <button
                        type="button"
                        onClick={() => setCreatingCompany(false)}
                        className="min-h-9 h-9 rounded-lg border border-border bg-card px-3 text-xs font-semibold text-muted-foreground hover:bg-muted cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={savingCompany || !companyForm.name.trim()}
                        onClick={handleSaveQuickCompany}
                        className="min-h-9 h-9 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer flex items-center gap-1.5 shadow-xs"
                      >
                        {savingCompany && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {savingCompany ? "Cadastrando..." : "Salvar e Vincular"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Empresa / cliente vinculado</label>
                      <button
                        type="button"
                        onClick={() => openStandaloneCompanyDrawer()}
                        className="text-[10px] font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        Nova empresa
                      </button>
                    </div>
                    <AccountPicker
                      value={editAccountId}
                      selectedAccount={editAccount || undefined}
                      onSelectAccount={(account) => {
                        setEditAccount(account);
                        setEditAccountId(account?.id || null);
                      }}
                      lookupUrl="/api/contacts/account-options"
                      placeholder="Buscar empresa por nome ou CNPJ..."
                      onAddNew={(initialQuery) => openStandaloneCompanyDrawer(initialQuery)}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">E-mails</label>
                  <ContactEmailsEditor
                    emails={editForm.emails}
                    onChange={(nextEmails) =>
                      setEditForm({ ...editForm, emails: nextEmails, email: nextEmails[0] || "" })
                    }
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Tags (Separadas por vírgula)</label>
                  <input
                    type="text"
                    placeholder="Ex: Prioridade, Máquinas, Pós-Venda"
                    value={editForm.tagsInput}
                    onChange={(e) => setEditForm({ ...editForm, tagsInput: e.target.value })}
                    className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                  />
                </div>
              </div>

              <div className="shrink-0 border-t border-border bg-card px-4 sm:px-6 py-3.5 sm:py-4 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setEditingContact(null);
                    setCreatingCompany(false);
                  }}
                  className="min-h-11 sm:min-h-10 h-11 sm:h-10 w-full sm:w-auto rounded-xl border border-border bg-card px-5 text-xs font-bold text-muted-foreground hover:bg-muted transition cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingContact || creatingCompany}
                  className="min-h-11 sm:min-h-10 h-11 sm:h-10 w-full sm:w-auto justify-center rounded-xl bg-primary px-6 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft disabled:opacity-50 flex items-center gap-2"
                >
                  {savingContact && <Loader2 className="h-4 w-4 animate-spin shrink-0" />}
                  {savingContact ? "Salvando..." : "Salvar Cadastro"}
                </button>
              </div>
            </form>
          )}
        </SheetContent>
      </Sheet>

      {/* DRAWER: CADASTRAR NOVA EMPRESA */}
      <Sheet open={showAddCompanyDrawer} onOpenChange={setShowAddCompanyDrawer}>
        <SheetContent
          side="right"
          className="z-[125] [&>button.absolute]:hidden flex h-full w-full max-w-[640px] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[640px] shadow-2xl border-l border-border"
        >
          <SheetHeader className="flex h-16 shrink-0 flex-row items-center justify-between border-b border-border px-4 sm:px-6 bg-card space-y-0">
            <SheetTitle className="text-base font-extrabold text-foreground flex items-center gap-2">
              <Building2 className="h-5 w-5 text-primary shrink-0" />
              Cadastrar Nova Empresa
            </SheetTitle>
            <SheetClose asChild>
              <button
                type="button"
                aria-label="Fechar"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </SheetClose>
          </SheetHeader>

          <form data-tour="account-create.form" onSubmit={handleCreateStandaloneCompany} className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden">
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 pb-20 sm:pb-6 space-y-4 text-xs">
              <div className="space-y-1.5">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Tipo de Cadastro</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setStandaloneCompanyForm((prev) => ({ ...prev, type: "company" }))}
                    className={`min-h-10 py-2 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                      standaloneCompanyForm.type === "company"
                        ? "bg-primary text-primary-foreground border-primary shadow-soft"
                        : "bg-card border-border text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    Pessoa Jurídica (PJ)
                  </button>
                  <button
                    type="button"
                    onClick={() => setStandaloneCompanyForm((prev) => ({ ...prev, type: "person" }))}
                    className={`min-h-10 py-2 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                      standaloneCompanyForm.type === "person"
                        ? "bg-primary text-primary-foreground border-primary shadow-soft"
                        : "bg-card border-border text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    Pessoa Física (PF)
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">
                    {standaloneCompanyForm.type === "company" ? "CNPJ * (preenchimento automático na Receita)" : "CPF *"}
                  </label>
                  {standaloneCompanyForm.type === "company" && isSearchingStandaloneCnpj && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-primary">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Consultando Receita Federal...
                    </span>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    required
                    placeholder={standaloneCompanyForm.type === "company" ? "00.000.000/0000-00" : "000.000.000-00"}
                    value={standaloneCompanyForm.document}
                    onChange={(e) =>
                      setStandaloneCompanyForm((prev) => ({
                        ...prev,
                        document: formatAccountDocumentInput(e.target.value, prev.type),
                      }))
                    }
                    className="min-h-10 h-10 w-full sm:flex-1 rounded-xl bg-muted px-3.5 text-xs text-foreground font-mono focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                  />
                  {standaloneCompanyForm.type === "company" && (
                    <button
                      type="button"
                      disabled={isSearchingStandaloneCnpj}
                      onClick={() => void queryReceitaForStandaloneCompany(standaloneCompanyForm.document, { silent: false })}
                      className="inline-flex min-h-10 h-10 w-full sm:w-auto shrink-0 items-center justify-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3.5 text-[11px] font-bold text-primary hover:bg-primary/20 transition cursor-pointer disabled:opacity-50"
                    >
                      {isSearchingStandaloneCnpj ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Consultar Receita
                    </button>
                  )}
                </div>
                {(() => {
                  const mismatch = getInlineDocumentMismatch(standaloneCompanyForm.type, standaloneCompanyForm.document);
                  if (!mismatch) return null;
                  return (
                    <div className="mt-1 space-y-1">
                      <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">{mismatch.message}</p>
                      <button
                        type="button"
                        onClick={() =>
                          setStandaloneCompanyForm((prev) => ({
                            ...prev,
                            type: mismatch.suggestedType,
                            document: formatAccountDocumentInput(prev.document, mismatch.suggestedType),
                          }))
                        }
                        className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                      >
                        {mismatch.suggestedLabel}
                      </button>
                    </div>
                  );
                })()}
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">
                  {standaloneCompanyForm.type === "company" ? "Razão Social / Nome da Empresa *" : "Nome Completo *"}
                </label>
                <input
                  type="text"
                  required
                  placeholder={standaloneCompanyForm.type === "company" ? "Ex: Tecfag Máquinas Ltda" : "Ex: Maria Oliveira"}
                  value={standaloneCompanyForm.name}
                  onChange={(e) => setStandaloneCompanyForm((prev) => ({ ...prev, name: e.target.value }))}
                  className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                />
              </div>

              <div className={`grid gap-3 ${standaloneCompanyForm.type === "company" ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"}`}>
                {standaloneCompanyForm.type === "company" && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Nome Fantasia</label>
                    <input
                      type="text"
                      placeholder="Ex: Tecfag"
                      value={standaloneCompanyForm.tradeName}
                      onChange={(e) => setStandaloneCompanyForm((prev) => ({ ...prev, tradeName: e.target.value }))}
                      className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Segmento</label>
                  <CatalogSelect
                    kind="segment"
                    value={standaloneCompanyForm.segment || null}
                    onChange={(value) => setStandaloneCompanyForm((prev) => ({ ...prev, segment: value || "" }))}
                    placeholder="Selecionar segmento..."
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Telefone</label>
                  <PhoneCountryInput
                    value={standaloneCompanyForm.phone}
                    onChange={(phone) => setStandaloneCompanyForm((prev) => ({ ...prev, phone }))}
                    buttonClassName="h-10 rounded-l-xl bg-muted border-border"
                    inputClassName="h-10 rounded-r-xl bg-muted px-3.5 text-xs text-foreground border-border"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-extrabold uppercase text-muted-foreground">E-mail</label>
                  <input
                    type="email"
                    placeholder="contato@empresa.com"
                    value={standaloneCompanyForm.email}
                    onChange={(e) => setStandaloneCompanyForm((prev) => ({ ...prev, email: e.target.value }))}
                    className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Website</label>
                <input
                  type="text"
                  placeholder="https://empresa.com.br"
                  value={standaloneCompanyForm.website}
                  onChange={(e) => setStandaloneCompanyForm((prev) => ({ ...prev, website: e.target.value }))}
                  className="h-10 w-full rounded-xl bg-muted px-3.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent"
                />
              </div>

              {standaloneCompanyForm.type === "company" && (
                <div className="rounded-2xl border border-border bg-muted/20 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-[10px] font-extrabold uppercase tracking-wider text-primary flex items-center gap-1.5">
                        <Building2 className="h-3.5 w-3.5" />
                        Dados da Receita Federal & Endereço Comercial
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        Preenchidos automaticamente ao digitar o CNPJ ou editáveis manualmente.
                      </p>
                    </div>
                    {standaloneCnpjDetails.situacaoCadastral && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase border ${
                          standaloneCnpjDetails.situacaoCadastral.toUpperCase().includes("ATIVA")
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
                            : "border-amber-500/30 bg-amber-500/10 text-amber-500"
                        }`}
                      >
                        {standaloneCnpjDetails.situacaoCadastral}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Situação Cadastral</label>
                      <input
                        type="text"
                        placeholder="Ex: ATIVA"
                        value={standaloneCnpjDetails.situacaoCadastral}
                        onChange={(e) =>
                          setStandaloneCnpjDetails((prev) => ({ ...prev, situacaoCadastral: e.target.value }))
                        }
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Data de Abertura</label>
                      <input
                        type="text"
                        placeholder="AAAA-MM-DD ou DD/MM/AAAA"
                        value={standaloneCnpjDetails.dataAbertura}
                        onChange={(e) =>
                          setStandaloneCnpjDetails((prev) => ({ ...prev, dataAbertura: e.target.value }))
                        }
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Capital Social</label>
                      <input
                        type="text"
                        placeholder="R$ 0,00"
                        value={standaloneCnpjDetails.capitalSocial}
                        onChange={(e) =>
                          setStandaloneCnpjDetails((prev) => ({ ...prev, capitalSocial: e.target.value }))
                        }
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Natureza Jurídica</label>
                      <input
                        type="text"
                        placeholder="Ex: Sociedade Empresária Limitada"
                        value={standaloneCnpjDetails.naturezaJuridica}
                        onChange={(e) =>
                          setStandaloneCnpjDetails((prev) => ({ ...prev, naturezaJuridica: e.target.value }))
                        }
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Porte da Empresa</label>
                      <input
                        type="text"
                        placeholder="Ex: ME, EPP, DEMAIS"
                        value={standaloneCnpjDetails.porte}
                        onChange={(e) =>
                          setStandaloneCnpjDetails((prev) => ({ ...prev, porte: e.target.value }))
                        }
                        className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Atividade Principal (CNAE)</label>
                    <input
                      type="text"
                      placeholder="Ex: 2829-1/99 - Fabricação de outras máquinas e equipamentos"
                      value={standaloneCnpjDetails.atividadePrincipal}
                      onChange={(e) =>
                        setStandaloneCnpjDetails((prev) => ({ ...prev, atividadePrincipal: e.target.value }))
                      }
                      className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-extrabold uppercase text-muted-foreground">
                      Atividades Secundárias (uma por linha)
                    </label>
                    <textarea
                      rows={2}
                      placeholder="CNAEs secundários..."
                      value={standaloneCnpjDetails.atividadesSecundarias || ""}
                      onChange={(e) =>
                        setStandaloneCnpjDetails((prev) => ({
                          ...prev,
                          atividadesSecundarias: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl bg-card px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border resize-y"
                    />
                  </div>

                  <div className="pt-2 border-t border-border/60 space-y-3">
                    <p className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-primary" />
                      Endereço Comercial
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div className="sm:col-span-3 space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Logradouro</label>
                        <input
                          type="text"
                          placeholder="Rua, Avenida, Rodovia..."
                          value={standaloneCnpjDetails.logradouro || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, logradouro: e.target.value }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Número</label>
                        <input
                          type="text"
                          placeholder="S/N"
                          value={standaloneCnpjDetails.numero || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, numero: e.target.value }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Complemento</label>
                        <input
                          type="text"
                          placeholder="Sala, Galpão, Bloco..."
                          value={standaloneCnpjDetails.complemento || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, complemento: e.target.value }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Bairro / Distrito</label>
                        <input
                          type="text"
                          placeholder="Bairro"
                          value={standaloneCnpjDetails.bairro || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, bairro: e.target.value }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div className="sm:col-span-2 space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Cidade / Município</label>
                        <input
                          type="text"
                          placeholder="Cidade"
                          value={standaloneCnpjDetails.municipio || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, municipio: e.target.value }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">UF</label>
                        <input
                          type="text"
                          maxLength={2}
                          placeholder="UF"
                          value={standaloneCnpjDetails.uf || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, uf: e.target.value.toUpperCase() }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground uppercase focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-extrabold uppercase text-muted-foreground">CEP</label>
                        <input
                          type="text"
                          placeholder="00000-000"
                          value={standaloneCnpjDetails.cep || ""}
                          onChange={(e) =>
                            setStandaloneCnpjDetails((prev) => ({ ...prev, cep: e.target.value }))
                          }
                          className="h-9 w-full rounded-xl bg-card px-3 text-xs text-foreground font-mono focus:outline-none focus:ring-1 focus:ring-primary border border-border"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-border/60 space-y-1">
                    <label className="text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <Users className="h-3.5 w-3.5 text-primary" />
                      Quadro Societário / Administradores (QSA)
                    </label>
                    <textarea
                      rows={2}
                      placeholder="Um sócio/administrador por linha"
                      value={standaloneCnpjDetails.qsa || ""}
                      onChange={(e) =>
                        setStandaloneCnpjDetails((prev) => ({
                          ...prev,
                          qsa: e.target.value,
                        }))
                      }
                      className="w-full rounded-xl bg-card px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-border resize-y"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <label className="text-[10px] font-extrabold uppercase text-muted-foreground">Observações Internas</label>
                <textarea
                  rows={3}
                  placeholder="Notas sobre a empresa, ramo de atividade, condições..."
                  value={standaloneCompanyForm.notes}
                  onChange={(e) => setStandaloneCompanyForm((prev) => ({ ...prev, notes: e.target.value }))}
                  className="w-full rounded-xl bg-muted px-3.5 py-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary border border-transparent resize-y"
                />
              </div>

              <CustomFieldsEditor
                entity="company"
                values={standaloneCompanyCustomFields}
                onChange={setStandaloneCompanyCustomFields}
                create
              />
            </div>

            <div className="shrink-0 border-t border-border bg-card px-4 sm:px-6 py-3.5 sm:py-4 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 sm:gap-3">
              <button
                type="button"
                onClick={() => setShowAddCompanyDrawer(false)}
                className="min-h-11 sm:min-h-10 h-11 sm:h-10 w-full sm:w-auto rounded-xl border border-border bg-card px-5 text-xs font-bold text-muted-foreground hover:bg-muted transition cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingStandaloneCompany}
                className="min-h-11 sm:min-h-10 h-11 sm:h-10 w-full sm:w-auto justify-center rounded-xl bg-primary px-6 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer shadow-soft disabled:opacity-50 flex items-center gap-2"
              >
                {savingStandaloneCompany && <Loader2 className="h-4 w-4 animate-spin shrink-0" />}
                {savingStandaloneCompany ? "Cadastrando..." : "Salvar Empresa"}
              </button>
            </div>
          </form>
        </SheetContent>
      </Sheet>

      {/* DRAWER: NEGOCIAÇÕES VINCULADAS DO CONTATO */}
      <Sheet
        open={dealsDrawerContact !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDealsDrawerContact(null);
          }
        }}
      >
        <SheetContent
          side="right"
          className="z-[120] [&>button.absolute]:hidden flex h-full w-full max-w-[520px] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-[520px] shadow-2xl border-l border-border"
        >
          <SheetHeader className="flex h-16 shrink-0 flex-row items-center justify-between border-b border-border px-4 sm:px-6 bg-card space-y-0">
            <SheetTitle className="text-base font-extrabold text-foreground flex items-center gap-2">
              <Briefcase className="h-4.5 w-4.5 text-primary shrink-0" />
              Negociações Vinculadas
              {contactDealsList.length > 0 && (
                <span className="inline-flex h-5 items-center justify-center rounded-full bg-primary/10 px-2 text-[11px] font-bold text-primary">
                  {contactDealsList.length}
                </span>
              )}
            </SheetTitle>
            <SheetClose asChild>
              <button
                type="button"
                aria-label="Fechar"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </SheetClose>
          </SheetHeader>

          {dealsDrawerContact && (
            <div className="flex min-h-0 flex-1 flex-col justify-between overflow-hidden">
              {/* Subheader do Contato + Filtros de Status */}
              <div className="shrink-0 border-b border-border bg-muted/20 px-6 py-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <ContactAvatar
                      avatar={dealsDrawerContact.avatar}
                      name={dealsDrawerContact.name}
                      initials={dealsDrawerContact.initials}
                      initialsBg={dealsDrawerContact.initialsBg}
                      size="h-10 w-10"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-foreground truncate">
                        {dealsDrawerContact.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground mt-0.5">
                        {dealsDrawerContact.phone && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Phone className="h-3 w-3 text-primary" />
                            {formatPhoneNumber(dealsDrawerContact.phone)}
                          </span>
                        )}
                        {dealsDrawerContact.accountName && (
                          <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                            <Building2 className="h-3 w-3 text-primary shrink-0" />
                            <span className="truncate">{dealsDrawerContact.accountName}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {loadingContactDeals && (
                    <Loader2 className="h-4 w-4 animate-spin text-primary shrink-0" />
                  )}
                </div>

                {(() => {
                  const openCount = contactDealsList.filter((d) => d.status === "open").length;
                  const lostCount = contactDealsList.filter((d) => d.status === "lost").length;
                  const wonCount = contactDealsList.filter((d) => d.status === "won").length;
                  const pausedCount = contactDealsList.filter((d) => d.status === "paused").length;

                  return (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDealsDrawerStatusFilter("all")}
                        className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                          dealsDrawerStatusFilter === "all"
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : "bg-card border border-border text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        Todas ({contactDealsList.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDealsDrawerStatusFilter("open")}
                        className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                          dealsDrawerStatusFilter === "open"
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : "bg-card border border-border text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        Em andamento ({openCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDealsDrawerStatusFilter("lost")}
                        className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                          dealsDrawerStatusFilter === "lost"
                            ? "bg-primary text-primary-foreground shadow-xs"
                            : "bg-card border border-border text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        Perdidas ({lostCount})
                      </button>
                      {wonCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setDealsDrawerStatusFilter("won")}
                          className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                            dealsDrawerStatusFilter === "won"
                              ? "bg-primary text-primary-foreground shadow-xs"
                              : "bg-card border border-border text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          Vendidas ({wonCount})
                        </button>
                      )}
                      {pausedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setDealsDrawerStatusFilter("paused")}
                          className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider transition cursor-pointer ${
                            dealsDrawerStatusFilter === "paused"
                              ? "bg-primary text-primary-foreground shadow-xs"
                              : "bg-card border border-border text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          Pausadas ({pausedCount})
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Lista de Negociações (Em andamento sempre primeiro) */}
              <div className="flex-1 overflow-y-auto px-6 py-5 space-y-3 scrollbar-thin">
                {loadingContactDeals && contactDealsList.length === 0 ? (
                  <div className="space-y-3">
                    {Array.from({ length: 3 }).map((_, idx) => (
                      <div
                        key={`skel-deal-${idx}`}
                        className="rounded-2xl border border-border bg-muted/20 p-4 space-y-2.5"
                      >
                        <div className="flex items-center justify-between">
                          <Skeleton className="h-4 w-24 rounded-full" />
                          <Skeleton className="h-4 w-16 rounded" />
                        </div>
                        <Skeleton className="h-4 w-48 rounded" />
                        <Skeleton className="h-12 w-full rounded-xl" />
                      </div>
                    ))}
                  </div>
                ) : (() => {
                  const orderedDeals = sortContactLinkedDeals(contactDealsList).filter((d) =>
                    dealsDrawerStatusFilter === "all" ? true : d.status === dealsDrawerStatusFilter,
                  );

                  if (orderedDeals.length === 0) {
                    return (
                      <div className="flex flex-col items-center justify-center py-14 text-center px-4 rounded-2xl border border-dashed border-border bg-muted/10">
                        <div className="grid h-12 w-12 place-items-center rounded-2xl bg-primary/10 text-primary mb-3">
                          <Briefcase className="h-6 w-6" />
                        </div>
                        <p className="text-sm font-bold text-foreground">
                          {dealsDrawerStatusFilter === "all"
                            ? "Nenhuma negociação vinculada"
                            : "Nenhuma negociação neste filtro"}
                        </p>
                        <p className="text-xs text-muted-foreground mt-1 max-w-xs">
                          {dealsDrawerStatusFilter === "all"
                            ? "Este contato ainda não possui negociações em andamento ou perdidas vinculadas no CRM."
                            : "Altere o filtro acima para visualizar todas as negociações vinculadas a este contato."}
                        </p>
                      </div>
                    );
                  }

                  return orderedDeals.map((deal, index) => {
                    const isOpenDeal = deal.status === "open";
                    const prevIsOpen = index > 0 ? orderedDeals[index - 1].status === "open" : null;
                    const showSectionHeader =
                      dealsDrawerStatusFilter === "all" && (index === 0 || prevIsOpen !== isOpenDeal);

                    const rawVal =
                      deal.value !== null && deal.value !== undefined && deal.value !== ""
                        ? Number(deal.value)
                        : null;
                    const formattedValue =
                      rawVal !== null && !Number.isNaN(rawVal)
                        ? new Intl.NumberFormat("pt-BR", {
                            style: "currency",
                            currency: "BRL",
                          }).format(rawVal)
                        : "Sem valor";

                    const createdDateLabel = deal.createdAt
                      ? new Date(deal.createdAt).toLocaleDateString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                        })
                      : null;

                    const closedDateLabel = deal.closedAt
                      ? new Date(deal.closedAt).toLocaleDateString("pt-BR", {
                          day: "2-digit",
                          month: "2-digit",
                          year: "numeric",
                        })
                      : null;

                    return (
                      <React.Fragment key={deal.id}>
                        {showSectionHeader && (
                          <div className="flex items-center justify-between pt-1 pb-0.5">
                            <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-muted-foreground">
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  isOpenDeal ? "bg-emerald-500" : "bg-destructive/80"
                                }`}
                              />
                              {isOpenDeal ? "Em andamento" : "Perdidas e encerradas"}
                            </span>
                          </div>
                        )}

                        <div
                          onClick={(e) => {
                            if ((e.target as HTMLElement | null)?.closest("a, button")) return;
                            const dealHref = buildDealRoutePath(deal.id, { from: "crm" });
                            if (handleModifiedNewTabClick(e, dealHref)) return;
                            setDealsDrawerContact(null);
                            navigate({
                              to: "/crm/deals/$dealId",
                              params: { dealId: deal.id },
                              search: { from: "crm" },
                            });
                          }}
                          onMouseDown={(e) => {
                            if ((e.target as HTMLElement | null)?.closest("a, button")) return;
                            handleMiddleClickMouseDown(
                              e,
                              buildDealRoutePath(deal.id, { from: "crm" }),
                            );
                          }}
                          onAuxClick={(e) => {
                            if ((e.target as HTMLElement | null)?.closest("a, button")) return;
                            handleMiddleClickAuxOpen(e, buildDealRoutePath(deal.id, { from: "crm" }));
                          }}
                          className={`group rounded-2xl border bg-card p-3.5 shadow-xs transition cursor-pointer ${
                            isOpenDeal
                              ? "border-border hover:border-primary/50"
                              : "border-border/70 bg-muted/10 hover:border-primary/40"
                          }`}
                        >
                          {/* Topo: Status Badge + Estrelas + Ação Abrir no CRM */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <DealStatusBadge
                                status={deal.status}
                                size="xs"
                                className="rounded-full"
                              />
                              {Number(deal.rating || 0) > 0 && (
                                <div className="flex items-center gap-0.5">
                                  {Array.from({
                                    length: Math.min(Number(deal.rating || 0), 5),
                                  }).map((_, idx) => (
                                    <Star
                                      key={idx}
                                      className="h-2.5 w-2.5 fill-primary text-primary"
                                    />
                                  ))}
                                </div>
                              )}
                            </div>

                            <SystemTooltip content="Abrir ficha completa da negociação no CRM">
                              <AppNavLink
                                href={buildDealRoutePath(deal.id, { from: "crm" })}
                                stopPropagation
                                onNavigate={() => {
                                  setDealsDrawerContact(null);
                                  navigate({
                                    to: "/crm/deals/$dealId",
                                    params: { dealId: deal.id },
                                    search: { from: "crm" },
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2 py-1 text-[10px] font-bold text-muted-foreground group-hover:text-primary group-hover:border-primary/30 transition cursor-pointer"
                              >
                                <span>Abrir CRM</span>
                                <ExternalLink className="h-3 w-3" />
                              </AppNavLink>
                            </SystemTooltip>
                          </div>

                          {/* Título da Negociação */}
                          <h4 className="mt-2 text-xs font-bold text-foreground group-hover:text-primary transition-colors leading-snug">
                            {deal.title}
                          </h4>

                          {/* Grade de Detalhes: Valor + Funil / Etapa + Empresa + Responsável */}
                          <div className="mt-2.5 grid grid-cols-2 gap-2 rounded-xl border border-border/50 bg-muted/30 p-2.5 text-[11px]">
                            <div className="space-y-0.5 min-w-0">
                              <span className="text-[9px] font-bold uppercase text-muted-foreground flex items-center gap-1">
                                <DollarSign className="h-2.5 w-2.5 text-primary shrink-0" />
                                Valor
                              </span>
                              <span className="block text-xs font-bold text-primary truncate">
                                {formattedValue}
                              </span>
                            </div>

                            <div className="space-y-0.5 min-w-0">
                              <span className="text-[9px] font-bold uppercase text-muted-foreground flex items-center gap-1">
                                <Building2 className="h-2.5 w-2.5 shrink-0" />
                                Empresa
                              </span>
                              <span className="block text-xs font-semibold text-foreground truncate">
                                {deal.accountName || dealsDrawerContact.accountName || "Sem empresa"}
                              </span>
                            </div>

                            <div className="col-span-2 border-t border-border/40 pt-1.5 flex items-center justify-between gap-2">
                              <span className="text-[10px] font-semibold text-muted-foreground truncate">
                                {deal.pipelineName || "Funil Comercial"}
                              </span>
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-foreground truncate">
                                <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
                                {deal.stageName || "Etapa"}
                              </span>
                            </div>

                            {(deal.operatorName || createdDateLabel) && (
                              <div className="col-span-2 border-t border-border/40 pt-1.5 flex items-center justify-between gap-2 text-[10px]">
                                <span className="inline-flex items-center gap-1 text-muted-foreground font-semibold truncate">
                                  <User className="h-2.5 w-2.5 shrink-0" />
                                  {deal.operatorName || "Sem responsável"}
                                </span>
                                {createdDateLabel && (
                                  <span className="inline-flex items-center gap-1 text-muted-foreground shrink-0">
                                    <Clock className="h-2.5 w-2.5" />
                                    Criada em {createdDateLabel}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Motivo de Perda / Data de Fechamento */}
                          {deal.status === "lost" && (deal.lossReason || closedDateLabel) && (
                            <div className="mt-2 flex items-start justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-2.5 py-1.5 text-[10px] text-destructive">
                              <span className="inline-flex items-center gap-1 font-semibold">
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                {deal.lossReason
                                  ? `Motivo da perda: ${deal.lossReason}`
                                  : "Negociação perdida"}
                              </span>
                              {closedDateLabel && (
                                <span className="shrink-0 font-medium opacity-80">
                                  {closedDateLabel}
                                </span>
                              )}
                            </div>
                          )}

                          {deal.status === "paused" && deal.pausedReason && (
                            <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                              <AlertCircle className="h-3 w-3 shrink-0" />
                              <span>Motivo da pausa: {deal.pausedReason}</span>
                            </div>
                          )}
                        </div>
                      </React.Fragment>
                    );
                  });
                })()}
              </div>

              {/* Rodapé da Gaveta */}
              <div className="shrink-0 border-t border-border bg-card px-6 py-4 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setDealsDrawerContact(null)}
                  className="h-10 rounded-xl border border-border bg-card px-5 text-xs font-bold text-muted-foreground hover:bg-muted transition cursor-pointer"
                >
                  Fechar
                </button>
                <ContactPhoneChatLauncher
                  phones={dealsDrawerContact.phones}
                  fallbackPhone={dealsDrawerContact.phone}
                  triggerLabel="Conversar"
                  onSelectPhone={(target) => {
                    const cid = dealsDrawerContact.id;
                    setDealsDrawerContact(null);
                    void handleStartChat(cid, undefined, target);
                  }}
                />
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* MODAL: FICHA DETALHADA DA EMPRESA */}
      <AccountDetailModal
        accountId={selectedAccountId}
        isOpen={selectedAccountId !== null}
        onClose={() => setSelectedAccountId(null)}
        onAccountUpdated={() => {
          void loadCompanies(0);
          void loadContacts(0);
        }}
        onOpenDeal={(dealId) => {
          setSelectedAccountId(null);
          navigate({ to: "/crm/deals/$dealId", params: { dealId }, search: { from: "crm" } });
        }}
        onOpenChat={(conversationId) => {
          setSelectedAccountId(null);
          setActiveQueue("todos");
          setSelectedChatId(conversationId);
          setActiveView("chat");
        }}
      />

      {/* MODAL: JORNADA DO CLIENTE NO SITE (PÁGINAS, CLIQUES, TEMPO E ROLLAGEM) */}
      <CustomerJourneyModal
        open={journeyTarget !== null}
        contactId={journeyTarget?.contactId}
        visitorId={journeyTarget?.visitorId}
        initialName={journeyTarget?.name}
        onClose={() => setJourneyTarget(null)}
        onOpenChat={(conversationId) => {
          setJourneyTarget(null);
          setActiveQueue("todos");
          setSelectedChatId(conversationId);
          setActiveView("chat");
        }}
      />

    </section>
  );
}
import { useTrainingSurface } from "@/hooks/useTrainingSurface";
