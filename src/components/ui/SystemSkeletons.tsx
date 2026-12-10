import React from "react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * 0. App Shell Boot Skeleton — substitui o spinner solto na restauração inicial de sessão
 */
export const AppShellBootSkeleton = React.memo(function AppShellBootSkeleton() {
  return (
    <div
      className="fixed inset-0 flex h-full w-full gap-3 md:gap-5 p-3 md:p-5 bg-background overflow-hidden animate-fade-in"
      role="status"
      aria-label="Carregando ambiente"
    >
      {/* Rail lateral Desktop */}
      <div className="hidden md:flex h-full w-[68px] shrink-0 flex-col items-center justify-between rounded-3xl bg-card border border-border py-5 px-2">
        <Skeleton className="h-10 w-10 rounded-2xl" />
        <div className="flex flex-col items-center gap-3">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-10 w-10 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-10 w-10 rounded-full" />
      </div>

      {/* Área principal */}
      <div className="flex flex-1 h-full flex-col rounded-3xl bg-card border border-border p-4 md:p-6 gap-5 overflow-hidden">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-border/70">
          <div className="space-y-2">
            <Skeleton className="h-3.5 w-28 rounded" />
            <Skeleton className="h-6 w-56 rounded-lg" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-24 rounded-xl" />
            <Skeleton className="h-9 w-28 rounded-xl hidden sm:block" />
          </div>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="rounded-2xl border border-border/70 bg-muted/20 p-4 space-y-2.5"
            >
              <Skeleton className="h-3 w-24 rounded" />
              <Skeleton className="h-7 w-28 rounded-lg" />
              <Skeleton className="h-2 w-full rounded-full" />
            </div>
          ))}
        </div>
        <div className="flex-1 rounded-2xl border border-border/60 bg-muted/10 p-4 space-y-3 overflow-hidden">
          {[1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-3 rounded-xl bg-card/80 border border-border/50 p-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <Skeleton className="h-9 w-9 rounded-xl shrink-0" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-40 sm:w-56 rounded" />
                  <Skeleton className="h-2.5 w-24 sm:w-36 rounded" />
                </div>
              </div>
              <Skeleton className="h-6 w-16 rounded-full shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

/**
 * 1. Chat Messages Skeleton — balões de entrada e saída com Shimmer para o ChatPanel
 */
const CHAT_BUBBLE_SHAPES = [
  { outbound: false, width: "w-[68%] max-w-[340px]", lines: 2 },
  { outbound: true, width: "w-[56%] max-w-[290px]", lines: 2 },
  { outbound: false, width: "w-[74%] max-w-[390px]", lines: 3 },
  { outbound: true, width: "w-[48%] max-w-[250px]", lines: 1 },
  { outbound: false, width: "w-[62%] max-w-[320px]", lines: 2 },
  { outbound: true, width: "w-[64%] max-w-[330px]", lines: 2 },
] as const;

export const ChatMessagesSkeleton = React.memo(function ChatMessagesSkeleton() {
  return (
    <div
      className="flex flex-col gap-3.5 w-full py-4 px-2 sm:px-4 animate-fade-in"
      role="status"
      aria-label="Carregando histórico de mensagens"
    >
      <div className="flex justify-center my-1">
        <Skeleton className="h-5 w-28 rounded-full" />
      </div>
      {CHAT_BUBBLE_SHAPES.map((shape, idx) => (
        <div
          key={idx}
          className={`flex items-end gap-2.5 ${shape.outbound ? "justify-end" : "justify-start"}`}
        >
          {!shape.outbound && <Skeleton className="h-7 w-7 rounded-full shrink-0" />}
          <div
            className={`${shape.width} rounded-2xl p-3.5 space-y-2 border border-border/50 ${
              shape.outbound ? "bg-primary/5 rounded-br-sm" : "bg-card/90 rounded-bl-sm"
            }`}
          >
            <Skeleton className="h-3 w-full rounded" />
            {shape.lines >= 2 && <Skeleton className="h-3 w-4/5 rounded" />}
            {shape.lines >= 3 && <Skeleton className="h-3 w-3/5 rounded" />}
            <div className="flex justify-end pt-0.5">
              <Skeleton className="h-2 w-10 rounded" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
});

/**
 * 2. Compact Deal Cards Skeleton — para SharedFiles (Negociações CRM) e drawers de vínculo
 */
export const CompactDealCardsSkeleton = React.memo(function CompactDealCardsSkeleton({
  count = 2,
}: {
  count?: number;
}) {
  return (
    <div
      className="space-y-2.5 py-1 animate-fade-in"
      role="status"
      aria-label="Carregando negociações"
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-2xl border border-border/70 bg-muted/20 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3.5 w-36 rounded" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
          <Skeleton className="h-2.5 w-28 rounded" />
          <div className="flex items-center justify-between pt-1">
            <Skeleton className="h-3.5 w-20 rounded" />
            <Skeleton className="h-6 w-20 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  );
});

/**
 * 3. Deal Detail Page Skeleton — layout completo da Ficha da Negociação (/crm/deals/$dealId)
 */
export const DealDetailPageSkeleton = React.memo(function DealDetailPageSkeleton() {
  return (
    <div
      className="flex-1 min-h-0 flex flex-col bg-background overflow-hidden animate-fade-in"
      role="status"
      aria-label="Carregando ficha da negociação"
    >
      {/* Trilha de etapas */}
      <div className="shrink-0 border-b border-border bg-card/80 px-4 md:px-6 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1.5">
            <Skeleton className="h-5 w-52 sm:w-72 rounded-lg" />
            <Skeleton className="h-3 w-36 rounded" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-24 rounded-xl" />
            <Skeleton className="h-8 w-24 rounded-xl" />
          </div>
        </div>
        <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className={`h-7 rounded-lg ${i > 4 ? "hidden sm:block" : ""}`} />
          ))}
        </div>
      </div>

      {/* Corpo 2 colunas */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 md:p-6 overflow-hidden">
        {/* Coluna esquerda: Dados cadastrais & campos */}
        <div className="lg:col-span-4 rounded-2xl border border-border bg-card p-4 space-y-4 overflow-hidden">
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-32 rounded" />
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <Skeleton className="h-14 w-full rounded-xl" />
          <div className="space-y-3 pt-1">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="space-y-1.5">
                <Skeleton className="h-2.5 w-24 rounded" />
                <Skeleton className="h-8 w-full rounded-xl" />
              </div>
            ))}
          </div>
        </div>

        {/* Coluna direita: 10 abas + timeline */}
        <div className="lg:col-span-8 rounded-2xl border border-border bg-card p-4 flex flex-col gap-4 overflow-hidden">
          <div className="flex items-center gap-2 overflow-hidden pb-2 border-b border-border/70">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <Skeleton key={i} className="h-8 w-24 rounded-xl shrink-0" />
            ))}
          </div>
          <Skeleton className="h-20 w-full rounded-2xl" />
          <div className="space-y-3 flex-1 overflow-hidden">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="flex items-start gap-3 rounded-xl border border-border/60 p-3.5"
              >
                <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="flex items-center justify-between">
                    <Skeleton className="h-3.5 w-40 rounded" />
                    <Skeleton className="h-2.5 w-20 rounded" />
                  </div>
                  <Skeleton className="h-3 w-full rounded" />
                  <Skeleton className="h-3 w-2/3 rounded" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * 4. Table / List Skeleton — para DealList, Carteira, Histórico/Clientes de Ligações e Auditoria MKT
 */
export const DataTableSkeleton = React.memo(function DataTableSkeleton({
  rows = 7,
  columns = 5,
  showKpis = false,
}: {
  rows?: number;
  columns?: number;
  showKpis?: boolean;
}) {
  return (
    <div
      className="w-full space-y-4 animate-fade-in"
      role="status"
      aria-label="Carregando listagem"
    >
      {showKpis && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="rounded-2xl border border-border bg-card p-4 space-y-2">
              <Skeleton className="h-3 w-24 rounded" />
              <Skeleton className="h-7 w-24 rounded-lg" />
            </div>
          ))}
        </div>
      )}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 px-4 py-3 border-b border-border bg-muted/30">
          {Array.from({ length: Math.min(columns, 5) }).map((_, i) => (
            <Skeleton key={i} className={`h-3 w-20 rounded ${i >= 2 ? "hidden sm:block" : ""}`} />
          ))}
        </div>
        <div className="divide-y divide-border/60">
          {Array.from({ length: rows }).map((_, r) => (
            <div key={r} className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <Skeleton className="h-9 w-9 rounded-xl shrink-0" />
                <div className="space-y-1.5 min-w-0 flex-1">
                  <Skeleton className="h-3.5 w-40 sm:w-52 rounded" />
                  <Skeleton className="h-2.5 w-24 sm:w-32 rounded" />
                </div>
              </div>
              <div className="hidden md:flex items-center gap-6">
                <Skeleton className="h-4 w-24 rounded" />
                <Skeleton className="h-5 w-20 rounded-full" />
                <Skeleton className="h-4 w-20 rounded" />
              </div>
              <Skeleton className="h-7 w-20 rounded-lg shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
});

/**
 * 5. Analytics & Executive Dashboard Skeleton — para todas as 8 abas de Estatísticas, Gestão Comercial e Rodízio
 */
export const AnalyticsDashboardSkeleton = React.memo(function AnalyticsDashboardSkeleton({
  kpiCount = 4,
  showCharts = true,
}: {
  kpiCount?: number;
  showCharts?: boolean;
}) {
  return (
    <div
      className="w-full space-y-5 py-2 animate-fade-in"
      role="status"
      aria-label="Carregando indicadores"
    >
      <div
        className={`grid grid-cols-2 ${kpiCount >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"} gap-3 md:gap-4`}
      >
        {Array.from({ length: kpiCount }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-border bg-card p-4 md:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3 w-24 rounded" />
              <Skeleton className="h-7 w-7 rounded-xl" />
            </div>
            <Skeleton className="h-8 w-28 rounded-lg" />
            <Skeleton className="h-2.5 w-32 rounded" />
          </div>
        ))}
      </div>

      {showCharts && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-44 rounded" />
                <Skeleton className="h-2.5 w-28 rounded" />
              </div>
              <Skeleton className="h-7 w-20 rounded-lg" />
            </div>
            <div className="flex items-end gap-2.5 h-44 pt-4 px-2">
              {[48, 72, 60, 88, 54, 95, 66, 80].map((h, idx) => (
                <Skeleton key={idx} className="flex-1 rounded-t-lg" style={{ height: `${h}%` }} />
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-40 rounded" />
                <Skeleton className="h-2.5 w-32 rounded" />
              </div>
              <Skeleton className="h-7 w-24 rounded-lg" />
            </div>
            <div className="space-y-3 pt-2">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="space-y-1.5">
                  <div className="flex justify-between">
                    <Skeleton className="h-3 w-28 rounded" />
                    <Skeleton className="h-3 w-12 rounded" />
                  </div>
                  <Skeleton className="h-2.5 w-full rounded-full" />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <DataTableSkeleton rows={5} columns={5} />
    </div>
  );
});

/**
 * 6. Monitor Cockpit & Alerts Skeleton — para Monitorar (Ao Vivo, Alertas, Operadores, Auditorias IA, Auditoria MKT)
 */
export const MonitorCockpitSkeleton = React.memo(function MonitorCockpitSkeleton({
  cards = 6,
}: {
  cards?: number;
}) {
  return (
    <div
      className="w-full space-y-4 py-2 animate-fade-in"
      role="status"
      aria-label="Carregando monitoramento"
    >
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="rounded-2xl border border-border bg-card p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3 w-28 rounded" />
              <Skeleton className="h-5 w-5 rounded-lg" />
            </div>
            <Skeleton className="h-7 w-20 rounded-lg" />
            <Skeleton className="h-2 w-full rounded-full" />
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {Array.from({ length: cards }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Skeleton className="h-10 w-10 rounded-full shrink-0" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-32 rounded" />
                  <Skeleton className="h-2.5 w-20 rounded" />
                </div>
              </div>
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <Skeleton className="h-12 w-full rounded-xl" />
            <div className="flex items-center justify-between pt-1">
              <Skeleton className="h-3 w-24 rounded" />
              <Skeleton className="h-7 w-24 rounded-xl" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

/**
 * 7. Calendar / Weekly Grid Skeleton — para Tarefas (Semana / Mês) e Calendário Comercial
 */
export const CalendarGridSkeleton = React.memo(function CalendarGridSkeleton() {
  return (
    <div
      className="w-full space-y-3 py-2 animate-fade-in"
      role="status"
      aria-label="Carregando calendário"
    >
      <div className="grid grid-cols-7 gap-2">
        {[1, 2, 3, 4, 5, 6, 7].map((i) => (
          <Skeleton key={i} className="h-7 rounded-lg" />
        ))}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        {Array.from({ length: 14 }).map((_, i) => (
          <div
            key={i}
            className="rounded-2xl border border-border/70 bg-card p-3 space-y-2 min-h-[104px]"
          >
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-6 rounded" />
              <Skeleton className="h-3 w-8 rounded-full" />
            </div>
            <Skeleton className="h-6 w-full rounded-lg" />
            {i % 2 === 0 && <Skeleton className="h-6 w-4/5 rounded-lg" />}
          </div>
        ))}
      </div>
    </div>
  );
});

/**
 * 8. War Room Dark Skeleton — para /war-room/*
 */
export const WarRoomSkeleton = React.memo(function WarRoomSkeleton() {
  return (
    <div
      className="w-full h-full flex flex-col gap-4 p-4 md:p-6 animate-fade-in"
      role="status"
      aria-label="Carregando War Room BI"
    >
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="rounded-2xl border border-border/70 bg-card/80 p-5 space-y-3">
            <Skeleton className="h-3 w-28 rounded" />
            <Skeleton className="h-9 w-36 rounded-lg" />
            <Skeleton className="h-2 w-full rounded-full" />
          </div>
        ))}
      </div>
      <div className="flex-1 rounded-2xl border border-border/70 bg-card/70 p-5 space-y-3.5 overflow-hidden">
        <div className="flex items-center justify-between pb-2 border-b border-border/60">
          <Skeleton className="h-5 w-56 rounded" />
          <Skeleton className="h-7 w-28 rounded-xl" />
        </div>
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div
            key={i}
            className="flex items-center justify-between gap-4 py-2.5 border-b border-border/40"
          >
            <div className="flex items-center gap-3">
              <Skeleton className="h-8 w-8 rounded-full" />
              <Skeleton className="h-4 w-40 rounded" />
            </div>
            <Skeleton className="h-3 w-48 rounded-full hidden md:block" />
            <Skeleton className="h-5 w-24 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
});

/**
 * 9. Settings & Integration Form Skeleton — para as abas de Ajustes (/ajustes/*) e Relatórios Executivos
 */
export const SettingsPanelSkeleton = React.memo(function SettingsPanelSkeleton({
  blocks = 3,
}: {
  blocks?: number;
}) {
  return (
    <div
      className="w-full space-y-4 py-2 animate-fade-in"
      role="status"
      aria-label="Carregando configurações"
    >
      {Array.from({ length: blocks }).map((_, i) => (
        <div key={i} className="rounded-3xl border border-border bg-card p-5 md:p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <Skeleton className="h-11 w-11 rounded-2xl shrink-0" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-48 rounded" />
                <Skeleton className="h-3 w-64 max-w-full rounded" />
              </div>
            </div>
            <Skeleton className="h-9 w-28 rounded-xl shrink-0" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
          </div>
        </div>
      ))}
    </div>
  );
});
