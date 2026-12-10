import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseSingleAnimatedMetric } from "../src/lib/ui-motion";

const read = (relPath: string) => readFileSync(resolve(__dirname, "..", relPath), "utf-8");

describe("Auditoria de Animações, Transições, Contadores KPI e Skeleton Loaders (Shimmer GPU)", () => {
  it("parseia corretamente KPIs monetários, percentuais, inteiros e negativos em pt-BR sem corromper razões ou datas", () => {
    expect(parseSingleAnimatedMetric("R$ 597.101")).toEqual({
      prefix: "R$ ",
      suffix: "",
      target: 597101,
      decimals: 0,
      decimalSeparator: ",",
      useThousandsDot: true,
    });

    expect(parseSingleAnimatedMetric("R$ 4,00M")).toEqual({
      prefix: "R$ ",
      suffix: "M",
      target: 4,
      decimals: 2,
      decimalSeparator: ",",
      useThousandsDot: false,
    });

    expect(parseSingleAnimatedMetric("15,7%")).toEqual({
      prefix: "",
      suffix: "%",
      target: 15.7,
      decimals: 1,
      decimalSeparator: ",",
      useThousandsDot: false,
    });

    expect(parseSingleAnimatedMetric("-7")).toEqual({
      prefix: "",
      suffix: "",
      target: -7,
      decimals: 0,
      decimalSeparator: ",",
      useThousandsDot: false,
    });

    // Strings compostas ou placeholders nunca devem ser interpolados como número único
    expect(parseSingleAnimatedMetric("—")).toBeNull();
    expect(parseSingleAnimatedMetric("–")).toBeNull();
    expect(parseSingleAnimatedMetric("4/8")).toBeNull();
    expect(parseSingleAnimatedMetric("10/12/2026")).toBeNull();
    expect(parseSingleAnimatedMetric("12h 30m")).toBeNull();
  });

  it("padroniza Shimmer GPU na primitiva Skeleton e corrige classes CSS de animação em styles.css com suporte a reduced-motion", () => {
    const skeletonCode = read("src/components/ui/skeleton.tsx");
    expect(skeletonCode).toContain("sdr-skeleton");

    const stylesCode = read("src/styles.css");
    expect(stylesCode).toContain(".sdr-skeleton");
    expect(stylesCode).toContain(".animate-fadeIn");
    expect(stylesCode).toContain(".animate-scaleIn");
    expect(stylesCode).toContain(".ui-tab-enter");
    expect(stylesCode).toContain(".ui-modal-backdrop");
    expect(stylesCode).toContain(".ui-modal-panel");
    expect(stylesCode).toContain(".ui-collapse-enter");
    expect(stylesCode).toContain("prefers-reduced-motion: reduce");
  });

  it("respeita 100% do Design System e isolamento multi-tenant nos novos módulos de UI", () => {
    for (const file of [
      "src/components/ui/AnimatedKpi.tsx",
      "src/components/ui/SystemSkeletons.tsx",
      "src/components/ui/skeleton.tsx",
    ]) {
      const src = read(file);
      expect(src).not.toMatch(/\btitle="/);
      expect(src).not.toMatch(/<select\b/);
      expect(src).not.toMatch(/type=["'](?:date|time|datetime-local)["']/);
      expect(src).not.toMatch(/["'](?:valem|tecfag|Valentina|Fagner)["']/);
    }
  });

  it("cobre todos os estados de carregamento prioritários mapeados na auditoria com Skeleton Loaders", () => {
    expect(read("src/routes/index.tsx")).toContain("AppShellBootSkeleton");
    expect(read("src/components/chat/ChatPanel.tsx")).toContain("ChatMessagesSkeleton");
    expect(read("src/components/crm/ConversationDealsPanel.tsx")).toContain(
      "CompactDealCardsSkeleton",
    );
    expect(read("src/routes/crm/deals/$dealId.tsx")).toContain("DealDetailPageSkeleton");
    expect(read("src/components/crm/DealDetailModal.tsx")).toContain("DealDetailPageSkeleton");
    expect(read("src/components/crm/DealList.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/crm/CrmView.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/chat/TasksView.tsx")).toContain("CalendarGridSkeleton");
    expect(read("src/components/chat/WalletView.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/commercial/CommercialManagementView.tsx")).toContain(
      "AnalyticsDashboardSkeleton",
    );
    expect(read("src/components/commercial/CommercialSettingsPanel.tsx")).toContain(
      "SettingsPanelSkeleton",
    );
    expect(read("src/components/commercial/CommercialBiView.tsx")).toContain("WarRoomSkeleton");
    expect(read("src/components/voice/DashboardTab.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/voice/HistoricoTab.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/voice/ClientesTab.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/voice/ObjetivosTab.tsx")).toContain("Skeleton");
    expect(read("src/components/valentina/RodizioTab.tsx")).toContain("AnalyticsDashboardSkeleton");
    expect(read("src/components/valentina/FluxosTab.tsx")).toContain("Skeleton");
    expect(read("src/components/valentina/SupervisorTab.tsx")).toContain("DataTableSkeleton");
    expect(read("src/components/chat/MonitorView.tsx")).toContain("MonitorCockpitSkeleton");
    expect(read("src/components/chat/MonitorView.tsx")).toContain("AnalyticsDashboardSkeleton");
    expect(read("src/components/monitoring/marketing-audit/MarketingAuditTab.tsx")).toContain(
      "MonitorCockpitSkeleton",
    );
    expect(read("src/components/chat/OperatorsRankingTab.tsx")).toContain("MonitorCockpitSkeleton");
    expect(read("src/components/chat/AnalyticsView.tsx")).toContain("AnalyticsDashboardSkeleton");
    expect(read("src/components/chat/QualityAndRecurrencesTab.tsx")).toContain(
      "AnalyticsDashboardSkeleton",
    );
    expect(read("src/components/chat/CrmAnalyticsTab.tsx")).toContain("AnalyticsDashboardSkeleton");
    expect(read("src/components/chat/ContactsAnalyticsTab.tsx")).toContain(
      "AnalyticsDashboardSkeleton",
    );
    expect(read("src/components/chat/IntelipostSettingsTab.tsx")).toContain(
      "SettingsPanelSkeleton",
    );
    expect(read("src/components/chat/LiveChatSettingsTab.tsx")).toContain("SettingsPanelSkeleton");
    expect(read("src/components/chat/SiteChannelCard.tsx")).toContain("SettingsPanelSkeleton");
    expect(read("src/components/chat/WebhookSettingsTab.tsx")).toContain("SettingsPanelSkeleton");
    expect(read("src/components/crm/CrmExecutiveReportPanel.tsx")).toContain("DataTableSkeleton");
  });
});
