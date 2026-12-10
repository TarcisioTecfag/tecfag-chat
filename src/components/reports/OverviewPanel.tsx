import { useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, CalendarCheck, Repeat2, Sparkles, ThumbsUp } from "lucide-react";
import type { StoredReport, TrendKey } from "@/data/reports";
import {
  coverage,
  feedbackTotals,
  pendingApprovals,
  periodAverage,
  stageMeta,
  themeRanking,
  trendMeta,
  trendSeries,
  dailyReports,
} from "@/data/reports";
import { TrendChart } from "./TrendChart";
import { signalStyles } from "./signal";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildAppRoutePath, buildUrlWithSearchParams } from "@/lib/app-routes";
import { cn } from "@/lib/utils";

const keys: TrendKey[] = ["sla", "volume", "frt", "qa", "satisfied"];

export function OverviewPanel({
  onOpen,
  latest,
}: {
  onOpen: (id: string) => void;
  latest: StoredReport;
}) {
  const [active, setActive] = useState<TrendKey>("sla");
  const [range, setRange] = useState(30);
  const dataVersionKey = `${latest.id}|${latest.syncedAt}|${latest.kpis.volume}|${latest.reportProfile ?? ""}|${coverage.total}`;

  const series = useMemo(() => trendSeries(active, range), [active, range, dataVersionKey]);
  const meta = trendMeta[active];
  const current = periodAverage(active, 0, range);
  const previous = periodAverage(active, range, range * 2);
  const delta = previous ? ((current - previous) / previous) * 100 : 0;
  const good = meta.goodWhen === "up" ? delta >= 0 : delta <= 0;
  const themes = useMemo(() => themeRanking(range), [range, dataVersionKey]);
  const feedback = feedbackTotals();

  const heatmap = useMemo(() => dailyReports.slice(0, 70).reverse(), [dataVersionKey]);

  return (
    <div className="space-y-4 min-w-0 max-w-full">
      <section className="panel rounded-2xl p-4 sm:p-5 min-w-0 max-w-full">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3 min-w-0">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-semibold text-foreground break-words min-w-0">
              Panorama de {coverage.days} dias
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-muted-foreground break-words">
              {coverage.total} relatórios sintetizados ({coverage.daily} diários · {coverage.weekly}{" "}
              semanais) entre {coverage.firstDate} e {coverage.lastDate}.
            </p>
          </div>
          <div className="flex self-start sm:self-auto shrink-0 gap-1 rounded-lg border border-border bg-card/60 p-1">
            {[7, 30, 90].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={cn(
                  "min-h-9 md:min-h-7 inline-flex items-center justify-center rounded-md px-3 md:px-2.5 py-1 text-xs font-medium transition-colors",
                  range === r ? "bg-primary/12 text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {r}d
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[1.5fr_1fr] min-w-0">
          <div className="rounded-xl border border-border bg-card/40 p-4 min-w-0 max-w-full">
            <div className="flex flex-wrap items-center gap-1.5">
              {keys.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setActive(k)}
                  className={cn(
                    "min-h-9 md:min-h-7 inline-flex items-center justify-center rounded-full border px-3 md:px-2.5 py-1 text-[11px] font-medium transition-colors",
                    active === k
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {trendMeta[k].label}
                </button>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {active !== "volume" && current === 0 ? (
                <>
                  <span className="font-display text-3xl font-semibold text-muted-foreground/70">–</span>
                  <span className="text-xs font-medium text-muted-foreground">
                    Sem amostra no período ({range}d)
                  </span>
                </>
              ) : (
                <>
                  <span className="font-display text-3xl font-semibold text-foreground">
                    {meta.format(current)}
                  </span>
                  {previous > 0 ? (
                    <span className={cn("text-xs font-medium", good ? "text-positive" : "text-critical")}>
                      {delta >= 0 ? "+" : ""}
                      {delta.toFixed(1)}% vs. {range}d anteriores
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-muted-foreground">
                      Média dos últimos {range}d
                    </span>
                  )}
                </>
              )}
            </div>
            <TrendChart data={series} target={meta.target} goodWhen={meta.goodWhen} height={150} />
            <div className="mt-1 flex justify-between font-mono text-[10px] text-muted-foreground">
              <span>{series[0]?.date}</span>
              <span>{series[series.length - 1]?.date}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-1 min-w-0">
            <div className="rounded-xl border border-border bg-card/40 p-3 min-w-0">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <AlertTriangle className="size-3.5 text-warning shrink-0" /> Aguardando aprovação
              </p>
              <div className="mt-2 space-y-1.5">
                {pendingApprovals.slice(0, 4).map((r) => (
                  <AppNavLink
                    key={r.id}
                    href={buildUrlWithSearchParams(
                      buildAppRoutePath("analytics", { tabId: "reports" }),
                      { mode: "relatorio", report: r.id },
                    )}
                    onNavigate={() => onOpen(r.id)}
                    className="flex w-full min-h-10 items-center gap-2 rounded-lg border border-border bg-card/60 px-2.5 py-2 text-left transition-colors hover:border-primary/40 min-w-0 cursor-pointer"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                      {r.code}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                        signalStyles[stageMeta[r.stage].signal].chip,
                      )}
                    >
                      {stageMeta[r.stage].label}
                    </span>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                  </AppNavLink>
                ))}
                {!pendingApprovals.length && (
                  <p className="text-xs text-muted-foreground">Nenhuma pendência na fila.</p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card/40 p-3">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <CalendarCheck className="size-3.5 text-primary" /> Distribuição
              </p>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <Stat label="Enviados" value={coverage.sent} />
                <Stat label="Pendentes" value={pendingApprovals.length} tone="warning" />
                <Stat label="Semanais" value={coverage.weekly} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1.3fr_1fr] min-w-0 max-w-full">
        <div className="panel rounded-2xl p-4 min-w-0 max-w-full">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Sparkles className="size-4 text-primary" /> Linha do tempo de SLA (70 dias)
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Cada bloco é um relatório diário. Clique para abrir.
          </p>
          <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(14px,1fr))] gap-1">
            {heatmap.map((r) => {
              const noSample = r.kpis.volume === 0 && r.kpis.sla === 0;
              const tone = noSample
                ? "bg-muted-foreground/25"
                : r.kpis.sla >= 92
                ? "bg-positive"
                : r.kpis.sla >= 88
                ? "bg-warning"
                : "bg-critical";
              const tooltipText = noSample
                ? `${r.code} · Sem atendimentos registrados`
                : `${r.code} · SLA ${r.kpis.sla.toFixed(1)}% · ${r.kpis.volume} interações`;
              return (
                <SystemTooltip key={r.id} content={tooltipText}>
                  <AppNavLink
                    href={buildUrlWithSearchParams(
                      buildAppRoutePath("analytics", { tabId: "reports" }),
                      { mode: "relatorio", report: r.id },
                    )}
                    onNavigate={() => onOpen(r.id)}
                    aria-label={noSample ? `${r.code} Sem amostra` : `${r.code} SLA ${r.kpis.sla.toFixed(1)}%`}
                    className={cn(
                      "block h-5 w-full rounded-[3px] opacity-80 transition-all hover:scale-110 hover:opacity-100 cursor-pointer",
                      tone,
                    )}
                  />
                </SystemTooltip>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-positive" /> ≥ 92%
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-warning" /> 88–92%
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-critical" /> &lt; 88%
            </span>
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-muted-foreground/25" /> Sem amostra
            </span>
          </div>
        </div>

        <div className="panel rounded-2xl p-4 min-w-0 max-w-full">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Repeat2 className="size-4 text-warning shrink-0" /> Temas recorrentes ({range}d)
          </h3>
          <div className="mt-3 space-y-2">
            {themes.map((t) => (
              <div key={t.title}>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-foreground">{t.title}</span>
                  <span className="shrink-0 font-mono text-muted-foreground">{t.count}x</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                  <div
                    className={cn("h-full rounded-full", signalStyles[t.signal].bar)}
                    style={{ width: `${Math.min(100, (t.count / Math.max(1, dailyReports.slice(0, range).length)) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 rounded-xl border border-primary/25 bg-primary/[0.05] p-3">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-primary">
              <ThumbsUp className="size-3.5" /> Aprendizado da IA
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {feedback.up} avaliações úteis, {feedback.down} descartadas e {feedback.comments} comentários
              acumulados ajustaram o peso das recomendações desde {coverage.firstDate}.
            </p>
          </div>
        </div>
      </section>

      <AppNavLink
        href={buildUrlWithSearchParams(
          buildAppRoutePath("analytics", { tabId: "reports" }),
          { mode: "relatorio", report: latest.id },
        )}
        onNavigate={() => onOpen(latest.id)}
        className="panel flex w-full max-w-full min-w-0 items-center gap-3 rounded-2xl p-4 text-left transition-colors hover:border-primary/40 cursor-pointer"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Sparkles className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-foreground">
            Último relatório · {latest.code}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{latest.headline}</span>
        </span>
        <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
      </AppNavLink>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warning" }) {
  return (
    <div className="rounded-lg border border-border bg-card/60 p-2">
      <p className={cn("font-display text-lg", tone === "warning" ? "text-warning" : "text-foreground")}>
        {value}
      </p>
      <p className="text-[10px] uppercase text-muted-foreground">{label}</p>
    </div>
  );
}
