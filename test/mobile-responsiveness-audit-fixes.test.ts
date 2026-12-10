import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function read(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Auditoria de Responsividade Mobile (375x812) — Regressão Estrutural (C-01..C-13, A-01..A-09, M-01..M-04, B-01)", () => {
  test("Base Global: SystemTooltip desativa travamento em telas touch/mobile, Sonner respeita mobileOffset e DeployNotificationModal cede espaço a modais", () => {
    const tooltip = read("src/components/ui/tooltip.tsx");
    expect(tooltip).toContain("isTouchOrMobileViewport");
    expect(tooltip).toContain("(hover: none), (pointer: coarse)");

    const sonner = read("src/components/ui/sonner.tsx");
    expect(sonner).toContain("mobileOffset");
    expect(sonner).toContain('bottom: "74px"');

    const deployModal = read("src/components/ui/DeployNotificationModal.tsx");
    expect(deployModal).toContain("hasBlockingDialog");
    expect(deployModal).toContain('[role="dialog"]');

    const appNavLink = read("src/components/ui/AppNavLink.tsx");
    expect(appNavLink).toContain("scrollElementIntoHorizontalStrip");
    expect(appNavLink).toContain("useHorizontalActiveTabScroll");
  });

  test("Camada Global: Login, MobileBottomNav e ProfileModal cumprem alvos de toque, autocomplete e ARIA", () => {
    const login = read("src/components/chat/Login.tsx");
    expect(login).toContain('autoComplete="email"');
    expect(login).toContain('autoComplete="current-password"');
    expect(login).toContain('role="switch"');
    expect(login).toContain("Ocultar senha");
    expect(login).toContain("Mostrar senha");

    const mobileNav = read("src/components/mobile/MobileBottomNav.tsx");
    expect(mobileNav).toContain("grid-cols-2 gap-2");
    expect(mobileNav).toContain("line-clamp-2");
    expect(mobileNav).toContain("min-h-11");

    const profileModal = read("src/components/chat/ProfileModal.tsx");
    expect(profileModal).toContain('role="dialog"');
    expect(profileModal).toContain('aria-modal="true"');
    expect(profileModal).toContain("Ocultar senha");
    expect(profileModal).toContain("Mostrar senha");
  });

  test("Frente 1 (Chat): cabeçalho mobile prioriza nome do contato (C-01), compositor 2 linhas w-full (C-04) e card CRM sem estouro (C-05 / A-02)", () => {
    const chatPanel = read("src/components/chat/ChatPanel.tsx");
    expect(chatPanel).toContain("Voltar para lista de conversas");
    expect(chatPanel).toContain("grid-cols-2 gap-2");
    expect(chatPanel).not.toMatch(/\stitle="/);

    const dealsPanel = read("src/components/crm/ConversationDealsPanel.tsx");
    expect(dealsPanel).toContain("flex-wrap");
    expect(dealsPanel).toContain("min-w-0");

    const sharedFiles = read("src/components/chat/SharedFiles.tsx");
    expect(sharedFiles).toContain('aria-label="Fechar painel de informações"');

    const chatList = read("src/components/chat/ChatList.tsx");
    expect(chatList).toContain("Filtrar WhatsApp");
    expect(chatList).toContain("Iniciar nova conversa na base de clientes");
  });

  test("Frente 2 (CRM, Tarefas, Clientes, Carteira, Início): abas mobile na Ficha CRM (C-02/C-03), Relatórios no CRM mobile (A-03), modais de Contato/Empresa sem corte (C-06/C-07) e 5 abas em Início (M-01)", () => {
    const dealModal = read("src/components/crm/DealDetailModal.tsx");
    expect(dealModal).toContain("Resumo & Campos");
    expect(dealModal).toContain("Etapa atual:");
    expect(dealModal).toContain("pb-24");

    const crmToolbar = read("src/components/crm/CrmToolbar.tsx");
    expect(crmToolbar).toContain("Relatórios");
    expect(crmToolbar).toContain("Configurações do Funil");

    const accountModal = read("src/components/crm/AccountDetailModal.tsx");
    expect(accountModal).toContain('role="dialog"');
    expect(accountModal).toContain("flex-col sm:flex-row");

    const homeView = read("src/components/commercial/CommercialHomeView.tsx");
    expect(homeView).toContain("Atrasadas");
    expect(homeView).toContain("Concluídas");
    expect(homeView).toContain("Fer.");
  });

  test("Frente 3 (Gestão Comercial, War Room BI, Ligações): cards mobile em Metas/Consultores (C-12/A-07), fix TypeError Safras (C-08), War Room mobile (C-09) e persona 100% dinâmica em Ligações (AGENTS.md)", () => {
    const goals = read("src/components/commercial/CommercialGoalsView.tsx");
    expect(goals).toContain("md:hidden");
    expect(goals).toContain("hidden md:block");

    const consultants = read("src/components/commercial/CommercialConsultantsView.tsx");
    expect(consultants).toContain("md:hidden");

    const safras = read("src/components/commercial/CommercialSafrasTableView.tsx");
    expect(safras).toContain("Math.max(0,");

    const voiceFiles = [
      "src/components/voice/LigacoesView.tsx",
      "src/components/voice/TestCallButton.tsx",
      "src/components/voice/DashboardTab.tsx",
      "src/components/voice/AgendaTab.tsx",
      "src/components/voice/CampanhasTab.tsx",
      "src/components/voice/ObjetivosTab.tsx",
    ];
    for (const file of voiceFiles) {
      const src = read(file);
      expect(src).not.toContain("TESTE: Valentina");
      expect(src).not.toContain("Atendidas por Valentina");
      expect(src).not.toContain("Objetivo da Valentina");
      expect(src).not.toMatch(/<input[^>]+type=["'](?:date|time|datetime-local)["']/);
    }
  });

  test("Frente 4 (Fagner/IA, Monitorar, Auditoria MKT): árvore recolhível e paginada em Conhecimento (C-13), paginação em Supervisor/Alertas (A-05), fim do R$R$ (A-06) e cards mobile em Auditoria MKT (C-10)", () => {
    const knowledge = read("src/components/valentina/KnowledgeTab.tsx");
    expect(knowledge).toContain("FILES_BATCH_SIZE");
    expect(knowledge).toContain("Trocar pasta");

    const supervisor = read("src/components/valentina/SupervisorTab.tsx");
    expect(supervisor).toContain("TIMELINE_PAGE_SIZE");

    const monitor = read("src/components/chat/MonitorView.tsx");
    expect(monitor).toContain("ALERTS_PAGE_SIZE");
    expect(monitor).not.toContain("Risco R${formatBrlCompact");
    expect(monitor).not.toContain("Risco R$ {formatBrlCompact");

    const mktAttr = read(
      "src/components/monitoring/marketing-audit/AttributionAndDeparaSubtab.tsx",
    );
    const mktCwr = read("src/components/monitoring/marketing-audit/CwrClassificationSubtab.tsx");
    expect(mktAttr).toContain("md:hidden");
    expect(mktCwr).toContain("md:hidden");
  });

  test("Frente 5 (Estatísticas, Acessos, Ajustes): Relatórios IA sem <main> aninhado nem estouro (C-11), cards mobile em SLA/Qualidade/Campos de Cadastro e RD Station min-w-0 (A-07/A-08)", () => {
    const reportsIa = read("src/components/reports/ReportsIATab.tsx");
    expect(reportsIa).not.toMatch(/<main[\s>]/);
    expect(reportsIa).toContain("min-w-0");

    const rdSettings = read("src/components/chat/RdMarketingSettings.tsx");
    expect(rdSettings).toContain("min-w-0 max-w-full");

    const customFieldsModal = read("src/components/crm/CustomFieldsSettingsModal.tsx");
    expect(customFieldsModal).toContain("md:hidden");

    const apiHub = read("src/components/chat/ApiAndMcpHubTab.tsx");
    expect(apiHub).toContain("grid-cols-1");
  });
});
