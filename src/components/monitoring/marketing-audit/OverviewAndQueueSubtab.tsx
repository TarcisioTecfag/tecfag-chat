import React, { useMemo } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Coins,
  GitMerge,
  HelpCircle,
  History,
  Settings2,
  ShieldAlert,
  Sparkles,
  Tag,
} from "lucide-react";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildAppRoutePath, buildUrlWithSearchParams } from "@/lib/app-routes";
import {
  formatBrlFromUsd,
  formatUsd,
  normalizeCwrDistribution,
  type BackfillJobType,
  type MarketingAuditOverviewResponse,
  type MarketingAuditSettingsSectionId,
  type MarketingAuditSubtabId,
} from "./types";

interface OverviewAndQueueSubtabProps {
  overview: MarketingAuditOverviewResponse | null;
  aiPersonaName: string;
  onNavigateSubtab: (subtab: MarketingAuditSubtabId) => void;
  onNavigateSettings: (section: MarketingAuditSettingsSectionId) => void;
  onNavigateBackfill: (preferredType?: BackfillJobType) => void;
}

export function OverviewAndQueueSubtab({
  overview,
  aiPersonaName,
  onNavigateSubtab,
  onNavigateSettings,
  onNavigateBackfill,
}: OverviewAndQueueSubtabProps) {
  const kpis = overview?.kpis;
  const dist = useMemo(
    () => normalizeCwrDistribution(kpis?.cwrDistribution),
    [kpis?.cwrDistribution],
  );

  const duplicatesPrevented = kpis?.duplicatesPreventedCount ?? kpis?.autoMergedCount ?? 0;
  const classifiedCount = Math.max(0, dist.total - dist.unclassified);
  const classifiedPct = dist.total > 0 ? Math.round((classifiedCount / dist.total) * 100) : 0;
  const cwrFieldsReady = Boolean(overview?.cwrFieldsProvisioned?.ready);
  const pendingAttr = kpis?.pendingAttributionReviews ?? 0;
  const pendingCwr = kpis?.pendingClassificationReviews ?? 0;

  // Paleta 100% harmônica com o tema do sistema (sem roxo/verde/azul fora de contexto)
  const distSegments = [
    {
      key: "personnalite",
      label: "Personnalité",
      count: dist.personnalite,
      barClass: "bg-primary",
      dotClass: "bg-primary",
    },
    {
      key: "semi",
      label: "Semi",
      count: dist.semi,
      barClass: "bg-foreground/75",
      dotClass: "bg-foreground/75",
    },
    {
      key: "ambos",
      label: "Ambos",
      count: dist.ambos,
      barClass: "bg-primary/50",
      dotClass: "bg-primary/50",
    },
    {
      key: "naoSeAplica",
      label: "Não se aplica",
      count: dist.naoSeAplica,
      barClass: "bg-muted-foreground/45",
      dotClass: "bg-muted-foreground/45",
    },
    {
      key: "unclassified",
      label: "Sem classificação",
      count: dist.unclassified,
      barClass: "bg-muted-foreground/20",
      dotClass: "bg-muted-foreground/30",
    },
  ];

  const mktBase = buildAppRoutePath("monitor", { tabId: "marketing_audit" });
  const guideSteps: Array<{
    title: string;
    owner: string;
    description: string;
    icon: React.ElementType;
    href: string;
    onClick: () => void;
    tooltip: string;
  }> = [
    {
      title: "Campanhas & Duplicidades",
      owner: "RD Marketing × WhatsApp",
      description:
        "Confere origem e campanha dos leads, acompanha unificações de contatos duplicados e revisa casos ambíguos.",
      icon: GitMerge,
      href: buildUrlWithSearchParams(mktBase, { subtab: "attribution" }),
      onClick: () => onNavigateSubtab("attribution"),
      tooltip: "Abrir a visão dedicada de Campanhas & Duplicidades",
    },
    {
      title: "Semi × Personnalité",
      owner: "Classificação Funil CWR",
      description: `Acompanha a linha comercial e a máquina de interesse definidas pelo ${aiPersonaName} e pelos 4 gatilhos.`,
      icon: Sparkles,
      href: buildUrlWithSearchParams(mktBase, { subtab: "classification" }),
      onClick: () => onNavigateSubtab("classification"),
      tooltip: "Abrir a visão dedicada de Semi × Personnalité",
    },
    {
      title: "Preencher Passado",
      owner: "Cards antigos do CRM",
      description:
        "Roda simulação sem alterar nada e preenche retroativamente cards antigos sem campanha ou sem classificação.",
      icon: History,
      href: buildUrlWithSearchParams(mktBase, { subtab: "backfill", job: "cwr_classification" }),
      onClick: () => onNavigateBackfill("cwr_classification"),
      tooltip: "Abrir o preenchimento retroativo de cards antigos",
    },
    {
      title: "Configurações",
      owner: "Regras, Gatilhos & BI",
      description:
        "Centraliza janelas de tempo, tabela De-Para de frases, os 4 gatilhos automáticos e integrações (API/Webhook/MCP).",
      icon: Settings2,
      href: buildUrlWithSearchParams(mktBase, { subtab: "settings" }),
      onClick: () => onNavigateSettings("general"),
      tooltip: "Abrir a aba dedicada de Configurações",
    },
  ];

  return (
    <div className="space-y-4 pb-6">
      {/* Guia rápido: quem olha onde */}
      <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-primary shrink-0" />
            <div>
              <h3 className="text-xs font-extrabold text-foreground">
                Como este painel está organizado
              </h3>
              <p className="text-[11px] text-muted-foreground">
                Cada frente tem sua própria aba operacional, separada das configurações técnicas —
                clique em qualquer bloco para ir direto.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {guideSteps.map((step) => {
            const Icon = step.icon;
            return (
              <SystemTooltip key={step.title} content={step.tooltip}>
                <AppNavLink
                  href={step.href}
                  onNavigate={step.onClick}
                  className="text-left rounded-xl border border-border bg-muted/20 hover:bg-muted/45 hover:border-primary/35 p-3 transition cursor-pointer flex flex-col justify-between gap-2 group"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-foreground">
                        <Icon className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>{step.title}</span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition shrink-0" />
                    </div>
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      {step.owner}
                    </p>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    {step.description}
                  </p>
                </AppNavLink>
              </SystemTooltip>
            );
          })}
        </div>
      </div>

      {/* Dois blocos completamente separados lado a lado: Campanhas (Gustavo) × CWR (Letícia) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* FRENTE 1: Campanhas & Duplicidades (RD × WhatsApp) */}
        <div className="rounded-2xl border border-border bg-card flex flex-col justify-between overflow-hidden">
          <div className="px-4 py-3.5 border-b border-line bg-muted/20 flex items-start justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary border border-primary/20">
                  <GitMerge className="h-3.5 w-3.5" />
                </span>
                <h3 className="text-xs font-extrabold text-foreground">
                  Campanhas &amp; Duplicidades
                </h3>
                <span className="px-2 py-0.5 rounded-md border border-border bg-card text-[10px] font-bold text-muted-foreground">
                  RD Marketing × WhatsApp
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Cruza frase inicial, DDD e horário (3 min) para atribuir fonte/campanha e unificar
                contatos que mudaram de número.
              </p>
            </div>

            {pendingAttr > 0 ? (
              <SystemTooltip content="Há correspondências ambíguas aguardando sua decisão na aba Campanhas & Duplicidades">
                <AppNavLink
                  href={buildUrlWithSearchParams(mktBase, { subtab: "attribution" })}
                  onNavigate={() => onNavigateSubtab("attribution")}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-warning/15 text-warning border border-warning/35 text-[10px] font-extrabold cursor-pointer hover:bg-warning/20 transition"
                >
                  <ShieldAlert className="h-3 w-3" />
                  <span>{pendingAttr} pendente(s)</span>
                </AppNavLink>
              </SystemTooltip>
            ) : (
              <SystemTooltip content="Nenhuma pendência de revisão nesta frente">
                <span className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-muted/60 text-muted-foreground border border-border text-[10px] font-bold">
                  <CheckCircle2 className="h-3 w-3 text-primary" />
                  Em dia
                </span>
              </SystemTooltip>
            )}
          </div>

          <div className="p-4 space-y-3 flex-1">
            <div className="grid grid-cols-2 gap-2.5">
              <SystemTooltip content="Contatos e negociações duplicadas unificados automaticamente preservando todos os telefones e e-mails">
                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    Duplicidades Evitadas
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xl font-extrabold text-foreground tabular-nums">
                      {duplicatesPrevented.toLocaleString("pt-BR")}
                    </span>
                    <span className="text-[10px] text-muted-foreground">unificações</span>
                  </div>
                </div>
              </SystemTooltip>

              <SystemTooltip content="Total de capturas registradas pelo motor (unificações, fontes fixas e campanhas por frase)">
                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    Eventos Auditados
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xl font-extrabold text-foreground tabular-nums">
                      {(kpis?.totalAttributionAudits ?? 0).toLocaleString("pt-BR")}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      ({kpis?.fixedSourceAppliedCount ?? 0} fixas ·{" "}
                      {kpis?.phraseOnlyAppliedCount ?? 0} frase)
                    </span>
                  </div>
                </div>
              </SystemTooltip>

              <SystemTooltip content="Negociações criadas nos últimos 30 dias que ainda estão sem campanha preenchida no CRM">
                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <Tag className="h-3 w-3 text-primary" />
                    Sem Campanha (30d)
                  </span>
                  <div className="flex items-baseline gap-2">
                    <span className="text-xl font-extrabold text-foreground tabular-nums">
                      {(kpis?.dealsMissingCampaign30d ?? 0).toLocaleString("pt-BR")}
                    </span>
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      {(kpis?.dealsMissingSource30d ?? 0).toLocaleString("pt-BR")} s/ fonte
                    </span>
                  </div>
                </div>
              </SystemTooltip>

              <SystemTooltip content="Quantidade de frases iniciais cadastradas e ativas na tabela De-Para">
                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    Regras De-Para Ativas
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xl font-extrabold text-foreground tabular-nums">
                      {(kpis?.activeDeparaRulesCount ?? 0).toLocaleString("pt-BR")}
                    </span>
                    <span className="text-[10px] text-muted-foreground">frases monitoradas</span>
                  </div>
                </div>
              </SystemTooltip>
            </div>
          </div>

          <div className="px-4 py-3 border-t border-line bg-muted/15 flex flex-wrap items-center justify-between gap-2">
            <SystemTooltip content="Ajustar janelas de tempo, auto-merge, simulador e tabela De-Para">
              <AppNavLink
                href={buildUrlWithSearchParams(mktBase, { subtab: "settings", section: "attribution_depara" })}
                onNavigate={() => onNavigateSettings("attribution_depara")}
                className="inline-flex items-center gap-1.5 min-h-10 md:min-h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer"
              >
                <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
                <span>Regras &amp; De-Para</span>
              </AppNavLink>
            </SystemTooltip>

            <SystemTooltip content="Abrir fila de revisão e histórico completo de Campanhas & Duplicidades">
              <AppNavLink
                href={buildUrlWithSearchParams(mktBase, { subtab: "attribution" })}
                onNavigate={() => onNavigateSubtab("attribution")}
                className="inline-flex items-center gap-1.5 min-h-10 md:min-h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer"
              >
                <span>Abrir Campanhas &amp; Duplicidades</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </AppNavLink>
            </SystemTooltip>
          </div>
        </div>

        {/* FRENTE 2: Semi × Personnalité (Funil CWR) */}
        <div className="rounded-2xl border border-border bg-card flex flex-col justify-between overflow-hidden">
          <div className="px-4 py-3.5 border-b border-line bg-muted/20 flex items-start justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary border border-primary/20">
                  <Sparkles className="h-3.5 w-3.5" />
                </span>
                <h3 className="text-xs font-extrabold text-foreground">Semi × Personnalité</h3>
                <span className="px-2 py-0.5 rounded-md border border-border bg-card text-[10px] font-bold text-muted-foreground">
                  Funil CWR · {aiPersonaName}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Preenche automaticamente <strong>SEMI - PERSONNALITÉ</strong> e{" "}
                <strong>MÁQUINA DE INTERESSE</strong> na triagem e reavalia nos 4 gatilhos
                comerciais.
              </p>
            </div>

            {pendingCwr > 0 ? (
              <SystemTooltip content="Há classificações com confiança abaixo do mínimo aguardando validação">
                <AppNavLink
                  href={buildUrlWithSearchParams(mktBase, { subtab: "classification" })}
                  onNavigate={() => onNavigateSubtab("classification")}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-warning/15 text-warning border border-warning/35 text-[10px] font-extrabold cursor-pointer hover:bg-warning/20 transition"
                >
                  <ShieldAlert className="h-3 w-3" />
                  <span>{pendingCwr} pendente(s)</span>
                </AppNavLink>
              </SystemTooltip>
            ) : (
              <SystemTooltip content="Nenhuma revisão de classificação pendente">
                <span className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-muted/60 text-muted-foreground border border-border text-[10px] font-bold">
                  <CheckCircle2 className="h-3 w-3 text-primary" />
                  Em dia
                </span>
              </SystemTooltip>
            )}
          </div>

          <div className="p-4 space-y-3.5 flex-1">
            {/* Barra de distribuição tonal */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-foreground">
                  Distribuição no Funil CWR ({classifiedCount.toLocaleString("pt-BR")} classificados
                  · {classifiedPct}%)
                </span>
                <span className="text-muted-foreground tabular-nums">
                  Total: {dist.total.toLocaleString("pt-BR")}
                </span>
              </div>

              <div className="h-2.5 w-full rounded-full bg-muted overflow-hidden flex">
                {dist.total > 0 ? (
                  distSegments
                    .filter((s) => s.count > 0)
                    .map((seg) => {
                      const pct = (seg.count / dist.total) * 100;
                      return (
                        <SystemTooltip
                          key={seg.key}
                          content={`${seg.label}: ${seg.count.toLocaleString("pt-BR")} cards (${pct.toFixed(1)}%)`}
                        >
                          <div
                            className={`${seg.barClass} h-full transition-all`}
                            style={{ width: `${Math.max(pct, 1.5)}%` }}
                          />
                        </SystemTooltip>
                      );
                    })
                ) : (
                  <div className="w-full h-full bg-muted" />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {distSegments.map((seg) => {
                  const pct = dist.total > 0 ? (seg.count / dist.total) * 100 : 0;
                  return (
                    <span
                      key={seg.key}
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border border-border bg-muted/25 text-[10px] font-semibold text-foreground"
                    >
                      <span className={`h-2 w-2 rounded-full ${seg.dotClass}`} />
                      <span className="text-muted-foreground">{seg.label}:</span>
                      <span className="font-bold tabular-nums">
                        {seg.count.toLocaleString("pt-BR")}
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        ({pct.toFixed(1)}%)
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <SystemTooltip content="Status dos campos personalizados SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE no CRM">
                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    Campos no CRM
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 rounded-full ${cwrFieldsReady ? "bg-primary" : "bg-warning"}`}
                    />
                    <span className="text-xs font-extrabold text-foreground">
                      {cwrFieldsReady ? "Prontos nos 5 funis" : "Aguardando criação"}
                    </span>
                  </div>
                </div>
              </SystemTooltip>

              <SystemTooltip content="Consumo mensal da inteligência artificial (Vertex AI) nas reavaliações CWR">
                <div className="rounded-xl border border-border bg-muted/20 p-3 space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
                    <Coins className="h-3 w-3 text-primary" />
                    Custo IA (Mês)
                  </span>
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-base font-extrabold text-foreground tabular-nums">
                      {formatBrlFromUsd(kpis?.monthAiCostUsd)}
                    </span>
                    <span className="text-[10px] text-muted-foreground tabular-nums">
                      ({formatUsd(kpis?.monthAiCostUsd)} · {kpis?.monthAiCalls ?? 0} chamadas)
                    </span>
                  </div>
                </div>
              </SystemTooltip>
            </div>
          </div>

          <div className="px-4 py-3 border-t border-line bg-muted/15 flex flex-wrap items-center justify-between gap-2">
            <SystemTooltip content="Ajustar confiança mínima e ligar/desligar os 4 gatilhos pós-transferência">
              <AppNavLink
                href={buildUrlWithSearchParams(mktBase, { subtab: "settings", section: "cwr_triggers" })}
                onNavigate={() => onNavigateSettings("cwr_triggers")}
                className="inline-flex items-center gap-1.5 min-h-10 md:min-h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer"
              >
                <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
                <span>Gatilhos &amp; Confiança</span>
              </AppNavLink>
            </SystemTooltip>

            <SystemTooltip content="Abrir fila de revisão, distribuição e histórico completo do Funil CWR">
              <AppNavLink
                href={buildUrlWithSearchParams(mktBase, { subtab: "classification" })}
                onNavigate={() => onNavigateSubtab("classification")}
                className="inline-flex items-center gap-1.5 min-h-10 md:min-h-8 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-bold transition cursor-pointer"
              >
                <span>Abrir Semi × Personnalité</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </AppNavLink>
            </SystemTooltip>
          </div>
        </div>
      </div>

      {/* Faixa inferior dedicada ao Preenchimento do Passado */}
      <div className="rounded-2xl border border-border bg-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="h-9 w-9 rounded-xl bg-muted border border-border flex items-center justify-center shrink-0 text-primary">
            <History className="h-4 w-4" />
          </div>
          <div className="space-y-0.5 min-w-0">
            <h4 className="text-xs font-extrabold text-foreground">
              Quer preencher os cards antigos que entraram antes da ativação?
            </h4>
            <p className="text-[11px] text-muted-foreground leading-snug">
              Existem{" "}
              <strong className="text-foreground tabular-nums">
                {dist.unclassified.toLocaleString("pt-BR")}
              </strong>{" "}
              cards sem classificação Semi/Personnalité no CWR e{" "}
              <strong className="text-foreground tabular-nums">
                {(kpis?.dealsMissingCampaign30d ?? 0).toLocaleString("pt-BR")}
              </strong>{" "}
              cards sem campanha nos últimos 30 dias. Na aba{" "}
              <strong className="text-foreground">Preencher Passado</strong> você roda primeiro uma
              simulação sem alterar nada no CRM.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <SystemTooltip content="Simular preenchimento retroativo de Semi × Personnalité nos cards antigos">
            <AppNavLink
              href={buildUrlWithSearchParams(mktBase, { subtab: "backfill", job: "cwr_classification" })}
              onNavigate={() => onNavigateBackfill("cwr_classification")}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-primary" />
              <span>Simular CWR (Passado)</span>
            </AppNavLink>
          </SystemTooltip>

          <SystemTooltip content="Simular preenchimento retroativo de campanhas De-Para nos cards antigos">
            <AppNavLink
              href={buildUrlWithSearchParams(mktBase, { subtab: "backfill", job: "rd_wa_attribution" })}
              onNavigate={() => onNavigateBackfill("rd_wa_attribution")}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer"
            >
              <GitMerge className="h-3.5 w-3.5 text-primary" />
              <span>Simular Campanhas (Passado)</span>
            </AppNavLink>
          </SystemTooltip>
        </div>
      </div>
    </div>
  );
}
