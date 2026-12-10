import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { Users, Zap, Layers, CircleDollarSign, Clock, HelpCircle } from "lucide-react";
import { PerdasCategory, PerdasPeriodData, PerdasPeriodKey } from "@/lib/commercial/perdas-data";

export interface CommercialPerdasTableViewProps {
  periods: Record<PerdasPeriodKey, PerdasPeriodData>;
  initialPeriod?: PerdasPeriodKey;
  selectedPeriod?: PerdasPeriodKey;
  onSelectPeriod?: (period: PerdasPeriodKey) => void;
  onCategoryClick?: (category: PerdasCategory) => void;
}

// ─── SVG DONUT CHART VECTORIAL & PURO (FIEL À VERSÃO ORIGINAL) ───
function DonutChart({ total, categories }: { total: number; categories: PerdasCategory[] }) {
  const strokeWidth = 14;
  const radius = 36;
  const circumference = 2 * Math.PI * radius; // ~226.195

  const slices = useMemo(() => {
    let currentOffset = 0; // Com rotate-[-90deg], o offset 0 começa exatamente às 12 horas
    return categories.map((cat) => {
      const sliceLength = (cat.percent / 100) * circumference;
      const slice = {
        key: cat.key,
        color: cat.colorHex,
        dashArray: `${Math.max(1.2, sliceLength)} ${circumference - Math.max(1.2, sliceLength)}`,
        dashOffset: -currentOffset,
      };
      currentOffset += sliceLength;
      return slice;
    });
  }, [categories, circumference]);

  return (
    <div className="relative flex items-center justify-center select-none w-[110px] h-[110px] sm:w-[124px] sm:h-[124px] xl:w-[136px] xl:h-[136px]">
      <svg viewBox="0 0 100 100" className="w-full h-full rotate-[-90deg] transform">
        {/* Trilho base */}
        <circle
          cx="50"
          cy="50"
          r={radius}
          fill="transparent"
          stroke="currentColor"
          className="text-slate-200 dark:text-[#18181b]"
          strokeWidth={strokeWidth}
        />
        {/* Fatias coloridas do Donut */}
        {slices.map((slice) => (
          <circle
            key={slice.key}
            cx="50"
            cy="50"
            r={radius}
            fill="transparent"
            stroke={slice.color}
            strokeWidth={strokeWidth}
            strokeDasharray={slice.dashArray}
            strokeDashoffset={slice.dashOffset}
            strokeLinecap="butt"
          />
        ))}
      </svg>
      {/* Totalizador central em destaque (sem ponto, formato idêntico ao original) */}
      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
        <span className="font-mono text-2xl sm:text-3xl xl:text-4xl font-black text-slate-900 dark:text-white tracking-tight leading-none">
          {total}
        </span>
      </div>
    </div>
  );
}

// ─── ÍCONE DINÂMICO POR CATEGORIA ───
function CategoryIcon({ iconName, colorHex }: { iconName: string; colorHex: string }) {
  const iconProps = { className: "h-3.5 w-3.5 sm:h-4 sm:w-4", style: { color: colorHex } };
  switch (iconName) {
    case "users":
      return <Users {...iconProps} />;
    case "zap":
      return <Zap {...iconProps} />;
    case "layers":
      return <Layers {...iconProps} />;
    case "dollar":
      return <CircleDollarSign {...iconProps} />;
    case "clock":
      return <Clock {...iconProps} />;
    default:
      return <HelpCircle {...iconProps} />;
  }
}

export const CommercialPerdasTableView = React.memo(function CommercialPerdasTableView({
  periods,
  initialPeriod = "mes_atual",
  selectedPeriod: controlledPeriod,
  onSelectPeriod,
  onCategoryClick,
}: CommercialPerdasTableViewProps) {
  const [internalPeriod, setInternalPeriod] = useState<PerdasPeriodKey>(initialPeriod);
  const activePeriodKey = controlledPeriod ?? internalPeriod;

  const handlePeriodChange = (key: PerdasPeriodKey) => {
    setInternalPeriod(key);
    onSelectPeriod?.(key);
  };

  const activePeriodData: PerdasPeriodData = periods[activePeriodKey];

  const periodKeys: PerdasPeriodKey[] = ["mes_atual", "mes_passado", "geral_historico"];

  return (
    <div className="flex h-auto md:h-full w-full flex-col justify-start md:justify-between overflow-visible md:overflow-hidden select-none gap-2.5 md:gap-0">
      {/* ─── HEADER DA SEÇÃO: PERDAS DO MÊS & MOTIVOS DE PERDA ─── */}
      <div className="mb-0.5 md:mb-1.5 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono font-bold uppercase tracking-[.18em] text-red-600 dark:text-[#df3d3d]">
            ⬎ PERDAS DO MÊS & MOTIVOS DE PERDA
          </span>
        </div>
      </div>

      {/* ─── CONTAINER PRINCIPAL: 1 COLUNA NO MOBILE (< md) / COLUNA DONUT + PAINEL CATEGORIAS NO DESKTOP (md+) ─── */}
      <div className="flex-1 min-h-0 w-full grid grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)] lg:grid-cols-[215px_minmax(0,1fr)] gap-2.5 sm:gap-3 overflow-visible md:overflow-hidden">
        {/* ─── COLUNA LATERAL ESQUERDA: 3 CARDS DE HORIZONTE TEMPORAL ─── */}
        <div className="w-full grid grid-cols-1 sm:grid-cols-3 md:flex md:flex-col md:justify-between gap-2 sm:gap-2.5 shrink-0 h-auto md:h-full">
          {periodKeys.map((pKey) => {
            const pData = periods[pKey];
            if (!pData) return null;
            const isSelected = activePeriodKey === pKey;

            return (
              <motion.button
                key={pKey}
                type="button"
                whileHover={{ scale: 1.018, x: 2 }}
                whileTap={{ scale: 0.982 }}
                transition={{ duration: 0.15 }}
                onClick={() => handlePeriodChange(pKey)}
                className={`flex-1 w-full rounded-[4px] p-2.5 sm:p-3 xl:p-3.5 flex flex-col items-center justify-between transition-colors cursor-pointer text-center relative ${
                  isSelected
                    ? "border border-red-500/80 shadow-[0_0_14px_rgba(239,68,68,0.25)] bg-red-50/40 dark:bg-zinc-950"
                    : "border border-slate-200 hover:border-slate-300 bg-white dark:border-zinc-800/80 dark:hover:border-zinc-700 dark:bg-zinc-950/60"
                }`}
              >
                {/* Donut Chart com Total Central */}
                <div className="my-auto flex items-center justify-center">
                  <DonutChart total={pData.totalCount} categories={pData.categories} />
                </div>

                {/* Textos Informativos Inferiores */}
                <div className="mt-1.5 flex flex-col items-center justify-center leading-tight shrink-0">
                  <span className="font-mono text-xs sm:text-[13px] font-black tracking-wider text-emerald-600 dark:text-emerald-400 uppercase">
                    {pData.title}
                  </span>
                  <span className="font-mono text-[9.5px] sm:text-[10.5px] text-slate-500 dark:text-zinc-500 mt-0.5">
                    {pData.subtitlePeriod}
                  </span>
                  <span
                    className={`font-mono text-[9px] sm:text-[10px] mt-0.5 font-bold ${
                      pKey === "mes_atual"
                        ? "text-cyan-600 dark:text-cyan-400"
                        : pKey === "mes_passado"
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-slate-500 dark:text-zinc-500"
                    }`}
                  >
                    {pData.subtitleMetric}
                  </span>
                </div>
              </motion.button>
            );
          })}
        </div>

        {/* ─── PAINEL DIREITO: MOTIVOS DE PERDA MAPEADOS ─── */}
        <div className="flex-1 min-w-0 w-full h-auto md:h-full rounded-[4px] border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#0c0d12] p-3 sm:p-3.5 flex flex-col justify-between overflow-visible md:overflow-hidden">
          {/* Cabeçalho do Painel Direito */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-200 dark:border-zinc-800/70 pb-2 mb-2.5 md:mb-2 shrink-0">
            <span className="font-mono text-[10px] sm:text-[11px] font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wide">
              MOTIVOS DE PERDA MAPEADOS • {activePeriodData.title} ({activePeriodData.totalCount}{" "}
              PERDAS)
            </span>
            <span className="font-mono text-[9px] sm:text-[10px] text-slate-500 dark:text-zinc-500">
              Filtro Selecionado: {activePeriodData.headerFilterLabel}
            </span>
          </div>

          {/* Lista das 5 Categorias de Perda */}
          <div className="flex-1 min-h-0 flex flex-col justify-around gap-3 md:gap-2 overflow-visible md:overflow-hidden">
            {activePeriodData.categories.map((category) => {
              return (
                <motion.div
                  key={category.key}
                  whileHover={{ scale: 1.004 }}
                  transition={{ duration: 0.12 }}
                  onClick={() => onCategoryClick?.(category)}
                  className="flex flex-col justify-center rounded-[2px] transition-colors cursor-pointer group min-w-0"
                >
                  {/* Linha Superior: Ícone + Nome da Categoria (Esquerda) e Contagem + Pill % (Direita) */}
                  <div className="flex items-center justify-between gap-2 mb-1 min-w-0">
                    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
                      <span className="shrink-0">
                        <CategoryIcon iconName={category.iconName} colorHex={category.colorHex} />
                      </span>
                      <span className="font-mono text-[11px] sm:text-xs xl:text-sm font-bold text-slate-900 group-hover:text-slate-700 dark:text-white tracking-wide dark:group-hover:text-zinc-200 truncate">
                        {category.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 whitespace-nowrap">
                      <span className="font-mono text-[11px] sm:text-xs xl:text-sm font-black text-slate-900 dark:text-white">
                        {category.count} perdas
                      </span>
                      <span
                        className="shrink-0 rounded-[2px] px-1.5 py-0.5 font-mono text-[9.5px] sm:text-[10.5px] font-black text-white tracking-wide shadow-xs"
                        style={{ backgroundColor: category.colorHex }}
                      >
                        {category.percent.toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  {/* Barra de Progresso Fina */}
                  <div className="w-full h-1 sm:h-1.5 bg-slate-100 dark:bg-zinc-900 rounded-full overflow-hidden mb-1.5">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.max(category.percent, 0.4)}%` }}
                      transition={{ duration: 0.5, ease: "easeOut" }}
                      className="h-full rounded-full"
                      style={{
                        backgroundColor: category.colorHex,
                      }}
                    />
                  </div>

                  {/* Tags Subordinadas dos Motivos Específicos com Contadores Táteis */}
                  <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
                    {category.subReasons.map((sub, sIdx) => (
                      <motion.div
                        key={sIdx}
                        whileHover={{ scale: 1.03 }}
                        transition={{ duration: 0.1 }}
                        className="rounded-[2px] bg-slate-50 border border-slate-200 px-1.5 py-0.5 flex items-center gap-1.5 text-[9px] sm:text-[10px] font-mono text-slate-700 hover:border-slate-300 dark:bg-zinc-900/90 dark:border-zinc-800/80 dark:text-zinc-300 dark:hover:border-zinc-700 transition-colors"
                      >
                        <span className="text-slate-400 dark:text-zinc-500">•</span>
                        <span className="truncate max-w-[260px] sm:max-w-[340px] xl:max-w-none">
                          {sub.label}
                        </span>
                        <span
                          className="rounded-[2px] px-1 py-0.1 font-mono text-[8.5px] sm:text-[9px] font-black text-white"
                          style={{ backgroundColor: category.colorHex }}
                        >
                          {sub.count}
                        </span>
                      </motion.div>
                    ))}
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
