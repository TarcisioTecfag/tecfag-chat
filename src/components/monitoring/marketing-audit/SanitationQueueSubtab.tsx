import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Filter,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { buildDealRoutePath } from "@/lib/app-routes";
import type { WalletSanitationQueueDto } from "./types";

const PAGE_SIZE = 50;

const SECTOR_OPTIONS = [
  { value: "all", label: "Todos os setores" },
  { value: "MAQUINAS", label: "Máquinas (Semi)" },
  { value: "PERSONNALITE", label: "Personnalité" },
  { value: "PECAS", label: "Peças" },
  { value: "POS_VENDA", label: "Pós-Venda" },
  { value: "SUPORTE", label: "Suporte Técnico" },
  { value: "FINANCEIRO", label: "Financeiro" },
  { value: "SDR", label: "Pré-Vendas / SDR" },
] as const;

const STATUS_OPTIONS = [
  { value: "all", label: "Todos os status" },
  { value: "open", label: "Apenas abertos" },
  { value: "lost", label: "Perdidos" },
  { value: "won", label: "Ganhos" },
  { value: "paused", label: "Pausados" },
] as const;

function formatStatusBadge(status: string): { label: string; className: string } {
  switch (status) {
    case "open":
      return {
        label: "Aberto",
        className: "bg-primary/12 text-primary border-primary/25",
      };
    case "won":
      return {
        label: "Ganho",
        className: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25",
      };
    case "lost":
      return {
        label: "Perdido",
        className: "bg-muted text-muted-foreground border-border",
      };
    case "paused":
      return {
        label: "Pausado",
        className: "bg-warning/15 text-warning border-warning/35",
      };
    default:
      return {
        label: status,
        className: "bg-muted text-muted-foreground border-border",
      };
  }
}

export function SanitationQueueSubtab() {
  const [data, setData] = useState<WalletSanitationQueueDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [status, setStatus] = useState<string>("open");
  const [operatorId, setOperatorId] = useState<string>("all");
  const [walletSector, setWalletSector] = useState<string>("all");
  const [expectedSector, setExpectedSector] = useState<string>("all");
  const [searchInput, setSearchInput] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [page, setPage] = useState<number>(0);

  const fetchQueue = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set("status", status);
        if (operatorId !== "all") params.set("operatorId", operatorId);
        if (walletSector !== "all") params.set("walletSector", walletSector);
        if (expectedSector !== "all") params.set("expectedSector", expectedSector);
        if (searchTerm.trim()) params.set("search", searchTerm.trim());
        params.set("limit", String(PAGE_SIZE));
        params.set("offset", String(page * PAGE_SIZE));

        const res = await fetch(`/api/gestao/marketing-audit/sanitation?${params.toString()}`, {
          credentials: "include",
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(
            errBody?.error || "Não foi possível carregar a fila de saneamento de carteiras.",
          );
        }
        const payload: WalletSanitationQueueDto = await res.json();
        setData(payload);
      } catch (err) {
        setError(
          err instanceof Error && err.message
            ? err.message
            : "Erro ao consultar fila de saneamento.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [status, operatorId, walletSector, expectedSector, searchTerm, page],
  );

  useEffect(() => {
    void fetchQueue(false);
  }, [fetchQueue]);

  const handleExportCsv = useCallback(() => {
    const params = new URLSearchParams();
    params.set("format", "csv");
    params.set("status", status);
    if (operatorId !== "all") params.set("operatorId", operatorId);
    if (walletSector !== "all") params.set("walletSector", walletSector);
    if (expectedSector !== "all") params.set("expectedSector", expectedSector);
    if (searchTerm.trim()) params.set("search", searchTerm.trim());
    window.open(`/api/gestao/marketing-audit/sanitation?${params.toString()}`, "_blank");
    toast.success("Exportação CSV da fila de saneamento iniciada.");
  }, [status, operatorId, walletSector, expectedSector, searchTerm]);

  const totalPages = useMemo(() => {
    if (!data) return 1;
    return Math.max(1, Math.ceil(data.totalFilteredItems / PAGE_SIZE));
  }, [data]);

  const operatorOptions = useMemo(() => {
    return data?.byOperator || [];
  }, [data]);

  return (
    <div className="space-y-4 pb-4">
      {/* Banner Somente Leitura (Item 23) */}
      <div className="rounded-2xl border border-border border-l-2 border-l-primary bg-muted/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <Lock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
          <div className="space-y-0.5 min-w-0">
            <p className="text-xs font-extrabold text-foreground">
              Fila de Saneamento de Carteiras (Somente Visualização — N6)
            </p>
            <p className="text-[11px] text-muted-foreground leading-snug">
              {data?.readOnlyPolicyNotice ||
                "Lista os cards cujo setor/linha diverge do setor da carteira do vendedor. Nenhum card é redistribuído automaticamente sem autorização expressa da gerência."}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <SystemTooltip content="Exportar os cards filtrados da fila de saneamento em CSV">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 min-h-9 md:min-h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-foreground transition cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Exportar CSV</span>
            </button>
          </SystemTooltip>
          <SystemTooltip content="Atualizar estoque da fila de saneamento agora">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchQueue(true)}
              className="inline-flex items-center gap-1.5 min-h-9 md:min-h-8 px-3 rounded-xl border border-border bg-card hover:bg-muted text-xs font-bold text-muted-foreground hover:text-foreground transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-primary" : ""}`}
              />
              <span>Atualizar</span>
            </button>
          </SystemTooltip>
        </div>
      </div>

      {/* KPIs */}
      {data && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-border bg-card p-3.5">
            <p className="text-[11px] font-semibold text-muted-foreground">Cards analisados</p>
            <p className="text-xl font-extrabold text-foreground tabular-nums mt-0.5">
              {data.summary.totalDealsAnalyzed.toLocaleString("pt-BR")}
            </p>
            <p className="text-[10px] text-muted-foreground mt-0.5">
              Filtro status: {STATUS_OPTIONS.find((s) => s.value === status)?.label}
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-card p-3.5">
            <p className="text-[11px] font-semibold text-muted-foreground">Fora do setor (total)</p>
            <p className="text-xl font-extrabold text-destructive tabular-nums mt-0.5">
              {data.summary.totalMisaligned.toLocaleString("pt-BR")}
            </p>
            <p className="text-[10px] text-muted-foreground mt-0.5">
              {data.summary.affectedOperatorsCount} vendedor(es) impactado(s)
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-card p-3.5">
            <p className="text-[11px] font-semibold text-muted-foreground">
              Em aberto fora do setor
            </p>
            <p className="text-xl font-extrabold text-warning tabular-nums mt-0.5">
              {data.summary.misalignedOpen.toLocaleString("pt-BR")}
            </p>
            <p className="text-[10px] text-muted-foreground mt-0.5">
              Prioridade futura de saneamento
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-card p-3.5">
            <p className="text-[11px] font-semibold text-muted-foreground">
              Perdidos / Ganhos / Pausados
            </p>
            <p className="text-base font-extrabold text-foreground tabular-nums mt-1">
              {data.summary.misalignedLost.toLocaleString("pt-BR")} /{" "}
              {data.summary.misalignedWon.toLocaleString("pt-BR")} /{" "}
              {data.summary.misalignedPaused.toLocaleString("pt-BR")}
            </p>
            <p className="text-[10px] text-muted-foreground mt-0.5">Histórico fora do perfil</p>
          </div>
        </div>
      )}

      {/* Resumo por Vendedor + Matriz Setor Origem → Esperado */}
      {data && (data.byOperator.length > 0 || data.matrix.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* Por vendedor */}
          <div className="rounded-2xl border border-border bg-card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Users className="h-4 w-4 text-primary" />
                <h3 className="text-xs font-extrabold text-foreground">
                  Estoque por Vendedor (clique para filtrar)
                </h3>
              </div>
              {operatorId !== "all" && (
                <button
                  type="button"
                  onClick={() => {
                    setOperatorId("all");
                    setPage(0);
                  }}
                  className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                >
                  Limpar vendedor
                </button>
              )}
            </div>
            <div className="space-y-1.5 max-h-64 overflow-y-auto scrollbar-none">
              {data.byOperator.map((op) => {
                const selected = operatorId === op.operatorId;
                return (
                  <button
                    key={op.operatorId}
                    type="button"
                    onClick={() => {
                      setOperatorId(selected ? "all" : op.operatorId);
                      setPage(0);
                    }}
                    className={`w-full text-left rounded-xl border p-2.5 transition cursor-pointer ${
                      selected
                        ? "border-primary bg-primary/8"
                        : "border-border bg-muted/20 hover:bg-muted/45"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-foreground truncate">
                          {op.operatorName}
                        </p>
                        <p className="text-[10px] text-muted-foreground">
                          Carteira: {op.walletSectorLabel} · {op.misalignedPct}% da carteira
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-xs font-extrabold text-destructive tabular-nums">
                          {op.misalignedTotal.toLocaleString("pt-BR")}
                        </span>
                        <p className="text-[10px] text-warning font-semibold tabular-nums">
                          {op.misalignedOpen} aberto(s)
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {op.breakdownByExpectedSector.map((b) => (
                        <span
                          key={b.expectedSector}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-card border border-border text-[10px] font-semibold text-muted-foreground"
                        >
                          <ArrowRight className="h-2.5 w-2.5 text-primary" />
                          {b.expectedSectorLabel}:{" "}
                          <strong className="text-foreground">{b.count}</strong>
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Matriz Origem → Destino */}
          <div className="rounded-2xl border border-border bg-card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Filter className="h-4 w-4 text-primary" />
                <h3 className="text-xs font-extrabold text-foreground">
                  Setor da Carteira → Setor Esperado
                </h3>
              </div>
              {(walletSector !== "all" || expectedSector !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setWalletSector("all");
                    setExpectedSector("all");
                    setPage(0);
                  }}
                  className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                >
                  Limpar setores
                </button>
              )}
            </div>
            <div className="space-y-1.5 max-h-64 overflow-y-auto scrollbar-none">
              {data.matrix.map((cell) => {
                const selected =
                  walletSector === cell.walletSector && expectedSector === cell.expectedSector;
                return (
                  <button
                    key={`${cell.walletSector}-${cell.expectedSector}`}
                    type="button"
                    onClick={() => {
                      if (selected) {
                        setWalletSector("all");
                        setExpectedSector("all");
                      } else {
                        setWalletSector(cell.walletSector);
                        setExpectedSector(cell.expectedSector);
                      }
                      setPage(0);
                    }}
                    className={`w-full flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition cursor-pointer ${
                      selected
                        ? "border-primary bg-primary/8"
                        : "border-border bg-muted/20 hover:bg-muted/45"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-foreground min-w-0">
                      <span className="truncate">{cell.walletSectorLabel}</span>
                      <ArrowRight className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span className="truncate text-primary">{cell.expectedSectorLabel}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-xs tabular-nums">
                      <span className="font-extrabold text-foreground">
                        {cell.count.toLocaleString("pt-BR")}
                      </span>
                      <span className="text-[10px] font-semibold text-warning">
                        ({cell.openCount} ab.)
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Barra de Filtros (100% Design System customizado) */}
      <div className="rounded-2xl border border-border bg-card p-3 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setSearchTerm(searchInput);
                setPage(0);
              }
            }}
            placeholder="Buscar por título, vendedor, funil ou ID..."
            className="w-full h-9 md:h-8 pl-8 pr-3 rounded-xl border border-border bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>

        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v);
            setPage(0);
          }}
        >
          <SelectTrigger className="w-[150px] h-9 md:h-8 rounded-xl text-xs">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={operatorId}
          onValueChange={(v) => {
            setOperatorId(v);
            setPage(0);
          }}
        >
          <SelectTrigger className="w-[180px] h-9 md:h-8 rounded-xl text-xs">
            <SelectValue placeholder="Vendedor" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos os vendedores</SelectItem>
            {operatorOptions.map((op) => (
              <SelectItem key={op.operatorId} value={op.operatorId}>
                {op.operatorName} ({op.misalignedTotal})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={walletSector}
          onValueChange={(v) => {
            setWalletSector(v);
            setPage(0);
          }}
        >
          <SelectTrigger className="w-[165px] h-9 md:h-8 rounded-xl text-xs">
            <SelectValue placeholder="Setor da carteira" />
          </SelectTrigger>
          <SelectContent>
            {SECTOR_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={expectedSector}
          onValueChange={(v) => {
            setExpectedSector(v);
            setPage(0);
          }}
        >
          <SelectTrigger className="w-[165px] h-9 md:h-8 rounded-xl text-xs">
            <SelectValue placeholder="Setor esperado" />
          </SelectTrigger>
          <SelectContent>
            {SECTOR_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <button
          type="button"
          onClick={() => {
            setSearchTerm(searchInput);
            setPage(0);
          }}
          className="h-9 md:h-8 px-3 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 transition cursor-pointer"
        >
          Filtrar
        </button>
      </div>

      {/* Estado de carregamento / erro / lista */}
      {loading ? (
        <div className="rounded-2xl border border-border bg-card p-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span>Analisando coerência entre carteiras e setores...</span>
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-4 flex items-center gap-2 text-xs text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : !data || data.items.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
          Nenhum card fora do setor encontrado para os filtros aplicados.
        </div>
      ) : (
        <div className="rounded-2xl border border-border bg-card overflow-hidden">
          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                  <th className="py-2.5 px-3">Card / Funil</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Vendedor (Carteira)</th>
                  <th className="py-2.5 px-3">Setor Esperado</th>
                  <th className="py-2.5 px-3">Linha</th>
                  <th className="py-2.5 px-3">Motivo</th>
                  <th className="py-2.5 px-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {data.items.map((item) => {
                  const st = formatStatusBadge(item.status);
                  return (
                    <tr key={item.dealId} className="hover:bg-muted/25 transition">
                      <td className="py-2.5 px-3 max-w-[260px]">
                        <p className="font-bold text-foreground truncate">{item.title}</p>
                        <p className="text-[10px] text-muted-foreground truncate">
                          {item.pipelineName} · {item.stageName}
                        </p>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold ${st.className}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <p className="font-semibold text-foreground">{item.operatorName}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {item.walletSectorLabel}
                        </p>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/25 text-[10px] font-bold">
                          {item.expectedSectorLabel}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-[11px] font-semibold text-foreground">
                        {item.classifiedLine || "Sem classificação"}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-muted-foreground max-w-[240px]">
                        {item.mismatchReason}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <SystemTooltip content="Abrir card no CRM (Ctrl+Clique abre em nova guia)">
                          <AppNavLink
                            href={buildDealRoutePath(item.dealId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-background hover:bg-muted text-[11px] font-bold text-foreground transition"
                          >
                            <span>Abrir</span>
                            <ExternalLink className="h-3 w-3" />
                          </AppNavLink>
                        </SystemTooltip>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden divide-y divide-border">
            {data.items.map((item) => {
              const st = formatStatusBadge(item.status);
              return (
                <div key={item.dealId} className="p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground truncate">{item.title}</p>
                      <p className="text-[10px] text-muted-foreground truncate">
                        {item.pipelineName} · {item.stageName}
                      </p>
                    </div>
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0 ${st.className}`}
                    >
                      {st.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-semibold text-foreground">{item.operatorName}</span>
                    <span className="text-muted-foreground">({item.walletSectorLabel})</span>
                    <ArrowRight className="h-3 w-3 text-primary" />
                    <span className="font-bold text-primary">{item.expectedSectorLabel}</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">{item.mismatchReason}</p>
                  <AppNavLink
                    href={buildDealRoutePath(item.dealId)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-muted/30 text-xs font-bold text-foreground"
                  >
                    <span>Abrir Card</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </AppNavLink>
                </div>
              );
            })}
          </div>

          {/* Paginação */}
          <div className="border-t border-border bg-muted/20 px-3 py-2 flex items-center justify-between text-[11px] text-muted-foreground">
            <span>
              Mostrando {page * PAGE_SIZE + 1}–
              {Math.min((page + 1) * PAGE_SIZE, data.totalFilteredItems)} de{" "}
              <strong className="text-foreground">
                {data.totalFilteredItems.toLocaleString("pt-BR")}
              </strong>{" "}
              card(s) filtrado(s)
            </span>
            <div className="flex items-center gap-1.5">
              <SystemTooltip content="Página anterior">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="h-8 w-8 rounded-lg border border-border bg-card hover:bg-muted flex items-center justify-center disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
              </SystemTooltip>
              <span className="font-bold text-foreground tabular-nums px-1">
                {page + 1} / {totalPages}
              </span>
              <SystemTooltip content="Próxima página">
                <button
                  type="button"
                  disabled={page + 1 >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="h-8 w-8 rounded-lg border border-border bg-card hover:bg-muted flex items-center justify-center disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </SystemTooltip>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
