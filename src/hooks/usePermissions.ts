// ══════════════════════════════════════════════════════════════════════════════
// 🛡️ HOOK usePermissions — Acesso Reativo a Permissões no Frontend
// ══════════════════════════════════════════════════════════════════════════════

import { useMemo } from "react";
import { useChat } from "./useChatState";
import { canMonitorAllSiteVisitors } from "@/lib/access-control/channel-permissions";
import {
  GroupPermissions,
  ViewId,
  ValentinaTabId,
  MonitorTabId,
  AnalyticsTabId,
  SettingsTabId,
  LigacoesTabId,
  hasCrmPermission,
  normalizeGroupPermissions,
} from "@/lib/rbac";

export function usePermissions() {
  const { currentGroup, tenant, sessionPermissions, sessionRole, isCommercialConsultant, currentOperatorId } = useChat();

  // Session permissions are the authority; editable names/emails never grant access.
  const permissions: GroupPermissions = useMemo(() => {
    const sessionBased = sessionPermissions ?? normalizeGroupPermissions(currentGroup);
    return sessionBased;
  }, [currentGroup, sessionPermissions, sessionRole]);

  // Checagem de Módulos (Menu Lateral)
  const canAccessView = (viewId: ViewId): boolean => {
    if (viewId === "commercialHome") {
      return tenant === "tecfag" && Boolean(isCommercialConsultant) && permissions.views.commercialHome;
    }
    if (!permissions?.views) return false;
    return !!permissions.views[viewId];
  };

  // Checagem de Sub-abas da Valentina IA
  const canAccessValentinaTab = (tabId: ValentinaTabId): boolean => {
    if (!canAccessView("valentina")) return false;
    const v = permissions.valentina;
    if (!v) return true;
    switch (tabId) {
      case "chat": return v.canAccessChat;
      case "sdr": return v.canAccessSdr;
      case "site": return v.canAccessSdr;
      case "rodizio": return v.canAccessRodizio;
      case "fluxos": return v.canAccessRodizio;
      case "supervisor": return v.canAccessSupervisor;
      case "vendedor": return v.canAccessChat; // assistente do vendedor usa canAccessChat
      case "knowledge": return v.canAccessKnowledge;
      default: return true;
    }
  };

  // Checagem de Sub-abas do Monitoramento
  const canAccessMonitorTab = (tabId: MonitorTabId): boolean => {
    if (!canAccessView("monitor")) return false;
    const m = permissions.monitor;
    if (!m) return true;
    switch (tabId) {
      case "live": return m.canAccessLive;
      case "alerts": return m.canAccessAlerts;
      case "operators": return m.canAccessRanking;
      case "audits": return m.canAccessAudits;
      case "tasks": return m.canAccessTeamTasks;
      case "site": return canMonitorAllSiteVisitors({ tenantId: tenant ?? "", operator: { id: currentOperatorId }, accessGroup: currentGroup, permissions });
      case "marketing_audit": return sessionRole === "admin" || Boolean(m.canAccessMarketingAudit);
      default: return true;
    }
  };

  // Checagem de Sub-abas de Estatísticas / Analytics
  const canAccessAnalyticsTab = (tabId: AnalyticsTabId): boolean => {
    if (!canAccessView("analytics")) return false;
    const a = permissions.analytics;
    if (!a) return true;
    switch (tabId) {
      case "overview": return a.canAccessOverview;
      case "performance": return a.canAccessPerformance;
      case "quality": return a.canAccessQuality ?? (a.canAccessPerformance || a.canAccessOverview || a.canAccessAiReports);
      case "sla": return a.canAccessSla;
      case "contacts": return a.canAccessContacts;
      case "crm": return a.canAccessCrm !== false;
      case "reports": return a.canAccessAiReports;
      case "costs": return a.canAccessCosts;
      default: return true;
    }
  };

  // Checagem de Sub-abas de Ajustes / Configurações
  const canAccessSettingsTab = (tabId: SettingsTabId): boolean => {
    if (!canAccessView("settings")) return false;
    const s = permissions.settings;
    if (!s) return true;
    switch (tabId) {
      case "whatsapp": return s.canManageWhatsapp;
      case "voz": return s.canManageVoiceSettings;
      case "rd": return s.canManageRdCrmSettings;
      case "crm": return permissions.crm.canViewCrm;
      case "email": return s.canManageEmailSmtp;
      case "livechat": return s.canManageLiveChatSettings;
      default: return true;
    }
  };

  // Checagem de Sub-abas de Ligações / Voz
  const canAccessLigacoesTab = (tabId: LigacoesTabId): boolean => {
    if (!canAccessView("ligacoes")) return false;
    const l = permissions.ligacoes;
    if (!l) return true;
    switch (tabId) {
      case "dashboard": return l.canAccessDashboard;
      case "agenda": return l.canAccessAgenda;
      case "historico": return l.canAccessHistory;
      case "clientes": return l.canAccessClients !== false;
      case "campanhas": return l.canManageCampaigns;
      case "objetivos": return l.canManageObjectives;
      default: return true;
    }
  };

  const hasPermission = (section: keyof GroupPermissions | string, key: string): boolean => {
    if (key === "canManageGlobalQuickResponses") {
      return Boolean(permissions?.security?.canManageGlobalTemplates);
    }
    const groupSection = (permissions as Record<string, Record<string, unknown>> | undefined)?.[section];
    return Boolean(groupSection?.[key]);
  };

  return {
    permissions,
    hasPermission,
    canAccessView,
    canAccessValentinaTab,
    canAccessMonitorTab,
    canAccessAnalyticsTab,
    canAccessSettingsTab,
    canAccessLigacoesTab,

    // Atalhos diretos de Chat
    canCaptureChat: permissions.chat.canCaptureChat,
    canTransferChat: permissions.chat.canTransferChat,
    canFinishChat: permissions.chat.canFinishChat,
    canViewAllChats: permissions.chat.canViewAllChats,
    canOverrideChat: permissions.chat.canOverrideChat,
    canSendInternalNotes: permissions.chat.canSendInternalNotes,
    canEditClientInfo: permissions.chat.canEditClientInfo,
    canManageTags: permissions.chat.canManageTags,
    canManageRdCrm: permissions.chat.canManageRdCrm,
    canChangeWallet: permissions.chat.canChangeWallet,
    canChangeWalletOperator: permissions.chat.canChangeWallet,
    canDeleteMessages: permissions.chat.canDeleteMessages,

    // Atalhos de Contatos
    contactScope: permissions.contacts.contactScope,
    canCreateContact: permissions.contacts.canCreateContact,
    canEditContact: permissions.contacts.canEditContact,
    canDeleteContact: permissions.contacts.canDeleteContact,
    canExportContacts: permissions.contacts.canExportContacts,

    // Atalhos de Gestão de Usuários
    canManageUsers: permissions.security.canManageUsers,
    canResetUserPasswords: permissions.security.canResetUserPasswords,
    canImpersonateUsers: permissions.security.canImpersonateUsers,
    canManageAccessGroups: permissions.security.canManageAccessGroups,
    canManageSectors: permissions.security.canManageSectors,
    canManageWallets: permissions.security.canManageWallets,
    canManageGlobalTemplates: permissions.security.canManageGlobalTemplates,

    // Atalhos da Valentina
    canManageSdr: permissions.valentina.canManageSdr,
    canManageRodizio: permissions.valentina.canManageRodizio,
    canManageKnowledge: permissions.valentina.canManageKnowledge,

    // Atalhos de Ligações
    canTriggerTestCall: permissions.ligacoes.canTriggerTestCall,
    canManageCampaigns: permissions.ligacoes.canManageCampaigns,
    canManageObjectives: permissions.ligacoes.canManageObjectives,

    // Atalhos de Monitoramento & Auditoria MKT
    canAccessMarketingAudit:
      sessionRole === "admin" || Boolean(permissions.monitor?.canAccessMarketingAudit),
    canManageMarketingAudit:
      sessionRole === "admin" || Boolean(permissions.monitor?.canManageMarketingAudit),

    // Atalhos do CRM
    canViewCrm: hasCrmPermission(permissions, "canViewCrm", sessionRole ?? undefined),
    canViewAllDeals: hasCrmPermission(permissions, "canViewAllDeals", sessionRole ?? undefined),
    canCreateDeals: hasCrmPermission(permissions, "canCreateDeals", sessionRole ?? undefined),
    canEditDeals: hasCrmPermission(permissions, "canEditDeals", sessionRole ?? undefined),
    canMoveStages: hasCrmPermission(permissions, "canMoveStages", sessionRole ?? undefined),
    canCloseDeals: hasCrmPermission(permissions, "canCloseDeals", sessionRole ?? undefined),
    canManagePipelines: hasCrmPermission(permissions, "canManagePipelines", sessionRole ?? undefined),
    canManageProducts: hasCrmPermission(permissions, "canManageProducts", sessionRole ?? undefined),
    canManageProposals: hasCrmPermission(permissions, "canManageProposals", sessionRole ?? undefined),
    canDeleteDeals: hasCrmPermission(permissions, "canDeleteDeals", sessionRole ?? undefined),
    canExportDeals: hasCrmPermission(permissions, "canExportDeals", sessionRole ?? undefined),
  };
}
