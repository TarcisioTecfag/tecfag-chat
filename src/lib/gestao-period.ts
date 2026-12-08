/**
 * gestao-period.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Motor único de janelas temporais e estatísticas comparativas (America/Sao_Paulo)
 * para todos os módulos de Gestão & Estatísticas:
 *   - Performance / Desempenho & Ranking de Destaques
 *   - SLA & Tempos (Média + Mediana)
 *   - Qualidade & Recorrências (NPS IA, Recorrências, Peças Faltantes)
 *   - PDF de Apresentação Mensal & One-on-One
 *
 * Suporta:
 *   - "today" | "1d"
 *   - "this_week" (segunda 00:00 até agora/hoje vs. mesmo intervalo da semana passada)
 *   - "last_week" (segunda..domingo da semana anterior vs. semana retrasada)
 *   - "7d" | "15d" | "30d" | "90d"
 *   - "month" (mês atual dia 1..hoje vs. mesmo recorte 1..N do mês anterior)
 *   - "month:YYYY-MM" (mês fechado completo vs. mês anterior completo)
 *   - "all" (todo o histórico, sem comparação anterior)
 */

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

export const PT_MONTH_NAMES = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
] as const;

export const PT_MONTH_SHORT = [
  "Jan",
  "Fev",
  "Mar",
  "Abr",
  "Mai",
  "Jun",
  "Jul",
  "Ago",
  "Set",
  "Out",
  "Nov",
  "Dez",
] as const;

export const PT_WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;

export type GestaoPeriodKey =
  | "today"
  | "this_week"
  | "last_week"
  | "7d"
  | "15d"
  | "30d"
  | "month"
  | "90d"
  | "all"
  | `month:${string}`;

export interface GestaoPeriodDay {
  dateStr: string;
  weekdayLabel: string;
  shortDateLabel: string;
  displayLabel: string;
  start: Date;
  end: Date;
}

export interface ResolvedGestaoPeriod {
  periodKey: string;
  normalizedParam: string;
  isAllTime: boolean;
  isClosedMonth: boolean;
  daysCount: number;
  currentStart: Date;
  currentEnd: Date;
  previousStart: Date | null;
  previousEnd: Date | null;
  currentLabel: string;
  previousLabel: string | null;
  comparisonBadge: string | null;
  granularity: "hour" | "day" | "week";
  days: GestaoPeriodDay[];
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function getBrtDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  dow: number;
  dateStr: string;
} {
  const brt = new Date(date.getTime() - BRT_OFFSET_MS);
  const year = brt.getUTCFullYear();
  const month = brt.getUTCMonth() + 1;
  const day = brt.getUTCDate();
  const hour = brt.getUTCHours();
  const dow = brt.getUTCDay();
  return {
    year,
    month,
    day,
    hour,
    dow,
    dateStr: `${year}-${pad2(month)}-${pad2(day)}`,
  };
}

export function getBrtDayBounds(dateStr: string): GestaoPeriodDay {
  const start = new Date(`${dateStr}T00:00:00.000-03:00`);
  const end = new Date(`${dateStr}T23:59:59.999-03:00`);
  const [y, m, d] = dateStr.split("-").map(Number);
  const noonUtc = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0));
  const weekdayLabel = PT_WEEKDAYS[noonUtc.getUTCDay()] ?? "Dia";
  const shortDateLabel = `${pad2(d || 1)}/${pad2(m || 1)}`;
  return {
    dateStr,
    weekdayLabel,
    shortDateLabel,
    displayLabel: shortDateLabel,
    start,
    end,
  };
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function prevMonthYear(year: number, month1Based: number): { year: number; month: number } {
  if (month1Based <= 1) return { year: year - 1, month: 12 };
  return { year, month: month1Based - 1 };
}

function formatMonthLabel(year: number, month1Based: number): string {
  const name = PT_MONTH_NAMES[Math.max(0, Math.min(11, month1Based - 1))] ?? "Mês";
  return `${name} de ${year}`;
}

function formatMonthShortLabel(year: number, month1Based: number): string {
  const name = PT_MONTH_SHORT[Math.max(0, Math.min(11, month1Based - 1))] ?? "Mês";
  return `${name}/${year}`;
}

function buildDayList(startDateStr: string, endDateStr: string): GestaoPeriodDay[] {
  const startUtc = new Date(`${startDateStr}T12:00:00.000Z`);
  const endUtc = new Date(`${endDateStr}T12:00:00.000Z`);
  if (Number.isNaN(startUtc.getTime()) || Number.isNaN(endUtc.getTime()) || endUtc < startUtc) {
    return [getBrtDayBounds(startDateStr)];
  }
  const days: GestaoPeriodDay[] = [];
  const cursor = new Date(startUtc.getTime());
  let guard = 0;
  while (cursor <= endUtc && guard < 400) {
    const ds = `${cursor.getUTCFullYear()}-${pad2(cursor.getUTCMonth() + 1)}-${pad2(cursor.getUTCDate())}`;
    days.push(getBrtDayBounds(ds));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard++;
  }
  if (days.length <= 7) {
    for (const d of days) {
      d.displayLabel = `${d.weekdayLabel} (${d.shortDateLabel})`;
    }
  }
  return days;
}

function addDaysToDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function resolveGestaoPeriod(
  rawParam: string | null | undefined,
  now: Date = new Date(),
): ResolvedGestaoPeriod {
  const trimmed = (rawParam || "7d").trim().toLowerCase();
  const today = getBrtDateParts(now);

  // 1. Mês fechado / específico: month:YYYY-MM ou YYYY-MM
  const monthMatch = trimmed.match(/^(?:month:)?(\d{4})-(\d{2})$/);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const month = Number(monthMatch[2]);
    if (year >= 2020 && year <= 2100 && month >= 1 && month <= 12) {
      const lastDay = daysInMonth(year, month);
      const startStr = `${year}-${pad2(month)}-01`;
      const endStr = `${year}-${pad2(month)}-${pad2(lastDay)}`;
      const currentStart = new Date(`${startStr}T00:00:00.000-03:00`);
      const currentEnd = new Date(`${endStr}T23:59:59.999-03:00`);

      const prev = prevMonthYear(year, month);
      const prevLastDay = daysInMonth(prev.year, prev.month);
      const prevStart = new Date(`${prev.year}-${pad2(prev.month)}-01T00:00:00.000-03:00`);
      const prevEnd = new Date(
        `${prev.year}-${pad2(prev.month)}-${pad2(prevLastDay)}T23:59:59.999-03:00`,
      );

      const days = buildDayList(startStr, endStr);
      return {
        periodKey: `month:${year}-${pad2(month)}`,
        normalizedParam: `month:${year}-${pad2(month)}`,
        isAllTime: false,
        isClosedMonth: true,
        daysCount: days.length,
        currentStart,
        currentEnd,
        previousStart: prevStart,
        previousEnd: prevEnd,
        currentLabel: formatMonthLabel(year, month),
        previousLabel: formatMonthLabel(prev.year, prev.month),
        comparisonBadge: `vs. ${formatMonthShortLabel(prev.year, prev.month)}`,
        granularity: "day",
        days,
      };
    }
  }

  // 2. Hoje
  if (trimmed === "today" || trimmed === "1d") {
    const curBounds = getBrtDayBounds(today.dateStr);
    const prevStr = addDaysToDateStr(today.dateStr, -1);
    const prevBounds = getBrtDayBounds(prevStr);
    return {
      periodKey: "today",
      normalizedParam: "today",
      isAllTime: false,
      isClosedMonth: false,
      daysCount: 1,
      currentStart: curBounds.start,
      currentEnd: curBounds.end,
      previousStart: prevBounds.start,
      previousEnd: prevBounds.end,
      currentLabel: `Hoje (${curBounds.shortDateLabel})`,
      previousLabel: `Ontem (${prevBounds.shortDateLabel})`,
      comparisonBadge: "vs. ontem",
      granularity: "hour",
      days: [curBounds],
    };
  }

  // 3. Esta semana (Segunda-feira 00:00 BRT até Hoje 23:59 BRT vs. mesmo número de dias da semana passada)
  if (trimmed === "this_week") {
    const daysSinceMonday = today.dow === 0 ? 6 : today.dow - 1;
    const mondayStr = addDaysToDateStr(today.dateStr, -daysSinceMonday);
    const days = buildDayList(mondayStr, today.dateStr);
    const prevMondayStr = addDaysToDateStr(mondayStr, -7);
    const prevEndStr = addDaysToDateStr(today.dateStr, -7);
    return {
      periodKey: "this_week",
      normalizedParam: "this_week",
      isAllTime: false,
      isClosedMonth: false,
      daysCount: days.length,
      currentStart: new Date(`${mondayStr}T00:00:00.000-03:00`),
      currentEnd: new Date(`${today.dateStr}T23:59:59.999-03:00`),
      previousStart: new Date(`${prevMondayStr}T00:00:00.000-03:00`),
      previousEnd: new Date(`${prevEndStr}T23:59:59.999-03:00`),
      currentLabel: `Esta semana (${days[0].shortDateLabel} – ${days[days.length - 1].shortDateLabel})`,
      previousLabel: `Semana anterior (${getBrtDayBounds(prevMondayStr).shortDateLabel} – ${getBrtDayBounds(prevEndStr).shortDateLabel})`,
      comparisonBadge: "vs. semana anterior",
      granularity: "day",
      days,
    };
  }

  // 4. Semana passada (Segunda..Domingo fechado vs. semana retrasada)
  if (trimmed === "last_week") {
    const daysSinceMonday = today.dow === 0 ? 6 : today.dow - 1;
    const thisMondayStr = addDaysToDateStr(today.dateStr, -daysSinceMonday);
    const lastMondayStr = addDaysToDateStr(thisMondayStr, -7);
    const lastSundayStr = addDaysToDateStr(thisMondayStr, -1);
    const prevMondayStr = addDaysToDateStr(lastMondayStr, -7);
    const prevSundayStr = addDaysToDateStr(lastSundayStr, -7);
    const days = buildDayList(lastMondayStr, lastSundayStr);
    return {
      periodKey: "last_week",
      normalizedParam: "last_week",
      isAllTime: false,
      isClosedMonth: false,
      daysCount: 7,
      currentStart: new Date(`${lastMondayStr}T00:00:00.000-03:00`),
      currentEnd: new Date(`${lastSundayStr}T23:59:59.999-03:00`),
      previousStart: new Date(`${prevMondayStr}T00:00:00.000-03:00`),
      previousEnd: new Date(`${prevSundayStr}T23:59:59.999-03:00`),
      currentLabel: `Semana passada (${days[0].shortDateLabel} – ${days[days.length - 1].shortDateLabel})`,
      previousLabel: `Semana retrasada (${getBrtDayBounds(prevMondayStr).shortDateLabel} – ${getBrtDayBounds(prevSundayStr).shortDateLabel})`,
      comparisonBadge: "vs. semana retrasada",
      granularity: "day",
      days,
    };
  }

  // 5. Este mês (MTD: dia 1..hoje vs. dia 1..min(hoje, último dia mês anterior) do mês passado)
  if (trimmed === "month") {
    const startStr = `${today.year}-${pad2(today.month)}-01`;
    const days = buildDayList(startStr, today.dateStr);
    const prev = prevMonthYear(today.year, today.month);
    const prevCapDay = Math.min(today.day, daysInMonth(prev.year, prev.month));
    const prevStartStr = `${prev.year}-${pad2(prev.month)}-01`;
    const prevEndStr = `${prev.year}-${pad2(prev.month)}-${pad2(prevCapDay)}`;
    return {
      periodKey: "month",
      normalizedParam: "month",
      isAllTime: false,
      isClosedMonth: false,
      daysCount: days.length,
      currentStart: new Date(`${startStr}T00:00:00.000-03:00`),
      currentEnd: new Date(`${today.dateStr}T23:59:59.999-03:00`),
      previousStart: new Date(`${prevStartStr}T00:00:00.000-03:00`),
      previousEnd: new Date(`${prevEndStr}T23:59:59.999-03:00`),
      currentLabel: `${formatMonthLabel(today.year, today.month)} (até dia ${pad2(today.day)})`,
      previousLabel: `${formatMonthLabel(prev.year, prev.month)} (dias 01–${pad2(prevCapDay)})`,
      comparisonBadge: `vs. ${formatMonthShortLabel(prev.year, prev.month)} (MTD)`,
      granularity: "day",
      days,
    };
  }

  // 6. Todo o histórico
  if (trimmed === "all") {
    const startStr = addDaysToDateStr(today.dateStr, -89);
    const days = buildDayList(startStr, today.dateStr);
    return {
      periodKey: "all",
      normalizedParam: "all",
      isAllTime: true,
      isClosedMonth: false,
      daysCount: 365,
      currentStart: new Date("2020-01-01T00:00:00.000-03:00"),
      currentEnd: new Date(`${today.dateStr}T23:59:59.999-03:00`),
      previousStart: null,
      previousEnd: null,
      currentLabel: "Todo o histórico",
      previousLabel: null,
      comparisonBadge: null,
      granularity: "week",
      days,
    };
  }

  // 7. Janelas deslizantes: 7d, 15d, 30d, 90d
  const rollingDays = trimmed === "15d" ? 15 : trimmed === "30d" ? 30 : trimmed === "90d" ? 90 : 7;
  const normalizedKey =
    rollingDays === 15 ? "15d" : rollingDays === 30 ? "30d" : rollingDays === 90 ? "90d" : "7d";
  const startStr = addDaysToDateStr(today.dateStr, -(rollingDays - 1));
  const prevEndStr = addDaysToDateStr(startStr, -1);
  const prevStartStr = addDaysToDateStr(prevEndStr, -(rollingDays - 1));
  const days = buildDayList(startStr, today.dateStr);

  return {
    periodKey: normalizedKey,
    normalizedParam: normalizedKey,
    isAllTime: false,
    isClosedMonth: false,
    daysCount: rollingDays,
    currentStart: new Date(`${startStr}T00:00:00.000-03:00`),
    currentEnd: new Date(`${today.dateStr}T23:59:59.999-03:00`),
    previousStart: new Date(`${prevStartStr}T00:00:00.000-03:00`),
    previousEnd: new Date(`${prevEndStr}T23:59:59.999-03:00`),
    currentLabel: `Últimos ${rollingDays} dias`,
    previousLabel: `${rollingDays} dias anteriores`,
    comparisonBadge: `vs. ${rollingDays}d anteriores`,
    granularity: rollingDays > 45 ? "week" : "day",
    days,
  };
}

/**
 * Gera os últimos N meses fechados/correntes no formato `month:YYYY-MM` para seletores de UI.
 */
export function buildRecentMonthOptions(
  count = 12,
  now: Date = new Date(),
): Array<{ value: `month:${string}`; label: string; shortLabel: string; isCurrent: boolean }> {
  const today = getBrtDateParts(now);
  const items: Array<{
    value: `month:${string}`;
    label: string;
    shortLabel: string;
    isCurrent: boolean;
  }> = [];
  let y = today.year;
  let m = today.month;
  for (let i = 0; i < count; i++) {
    items.push({
      value: `month:${y}-${pad2(m)}`,
      label: formatMonthLabel(y, m),
      shortLabel: formatMonthShortLabel(y, m),
      isCurrent: i === 0,
    });
    const prev = prevMonthYear(y, m);
    y = prev.year;
    m = prev.month;
  }
  return items;
}

/**
 * Mediana real (em segundos) de uma amostra positiva de durações.
 * Imune a outliers extremos (ex.: atendimentos > 24h), fiel ao relatório executivo.
 */
export function computeMedianSeconds(rawTimes: (number | null | undefined)[]): number | null {
  const valid = rawTimes
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  if (valid.length % 2 === 1) return Math.round(valid[mid]);
  return Math.round((valid[mid - 1] + valid[mid]) / 2);
}

/**
 * Calcula variação percentual segura entre período atual e anterior.
 */
export function computeSafeDeltaPct(current: number, previous: number | null): number | null {
  if (previous === null || !Number.isFinite(previous) || previous <= 0) return null;
  if (previous < 5 && current >= 20) return null;
  const raw = Math.round(((current - previous) / previous) * 100);
  if (Math.abs(raw) > 999) return raw > 0 ? 999 : -999;
  return raw;
}

/**
 * Calcula o índice NPS clássico (-100 a +100) a partir de notas 0..10.
 * Promotores: 9-10 | Neutros: 7-8 | Detratores: 0-6
 */
export function computeNpsSummary(scores: Array<number | null | undefined>): {
  sampleCount: number;
  promoters: number;
  passives: number;
  detractors: number;
  promotersPct: number;
  passivesPct: number;
  detractorsPct: number;
  npsIndex: number | null;
  avgNps10: number | null;
  zone: "excelencia" | "qualidade" | "aperfeicoamento" | "critico" | "sem_dados";
} {
  const valid = scores
    .filter((s): s is number => typeof s === "number" && Number.isFinite(s))
    .map((s) => Math.max(0, Math.min(10, Math.round(s))));

  const sampleCount = valid.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      promoters: 0,
      passives: 0,
      detractors: 0,
      promotersPct: 0,
      passivesPct: 0,
      detractorsPct: 0,
      npsIndex: null,
      avgNps10: null,
      zone: "sem_dados",
    };
  }

  let promoters = 0;
  let passives = 0;
  let detractors = 0;
  let sum = 0;
  for (const s of valid) {
    sum += s;
    if (s >= 9) promoters++;
    else if (s >= 7) passives++;
    else detractors++;
  }

  const promotersPct = Math.round((promoters / sampleCount) * 1000) / 10;
  const passivesPct = Math.round((passives / sampleCount) * 1000) / 10;
  const detractorsPct = Math.round((detractors / sampleCount) * 1000) / 10;
  const npsIndex = Math.round(((promoters - detractors) / sampleCount) * 100);
  const avgNps10 = Math.round((sum / sampleCount) * 10) / 10;

  const zone =
    npsIndex >= 75
      ? "excelencia"
      : npsIndex >= 50
        ? "qualidade"
        : npsIndex >= 0
          ? "aperfeicoamento"
          : "critico";

  return {
    sampleCount,
    promoters,
    passives,
    detractors,
    promotersPct,
    passivesPct,
    detractorsPct,
    npsIndex,
    avgNps10,
    zone,
  };
}

export function classifyNpsBand(
  npsScore: number | null | undefined,
): "promoter" | "passive" | "detractor" | null {
  if (typeof npsScore !== "number" || !Number.isFinite(npsScore)) return null;
  const clamped = Math.max(0, Math.min(10, Math.round(npsScore)));
  if (clamped >= 9) return "promoter";
  if (clamped >= 7) return "passive";
  return "detractor";
}
