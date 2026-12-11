export type CommercialSalesPeriod =
  { mode: "month"; month: string } | { mode: "all"; month: "all" };

export type CommercialSaleProductItem = {
  id: string;
  name: string;
  quantity: number;
  totalPrice: number;
};

export type CommercialSaleItem = {
  id: string;
  title: string;
  value: number;
  status: string;
  pipelineId: string;
  pipelineName: string | null;
  stageId: string;
  stageName: string | null;
  source: string | null;
  campaign: string | null;
  entryChannel: string | null;
  rating: number;
  rdDealId: string | null;
  createdAt: string | null;
  closedAt: string | null;
  closedDay: string;
  closedMonth: string;
  closedTime: string;
  hasExplicitClosedAt: boolean;
  cycleDays: number | null;
  accountId: string | null;
  accountName: string | null;
  accountLegalName: string | null;
  accountDocument: string | null;
  accountDocumentType: string | null;
  accountType: string | null;
  accountPhone: string | null;
  accountEmail: string | null;
  accountCity: string | null;
  accountState: string | null;
  contactId: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  contactRole: string | null;
  additionalContactsCount: number;
  conversationId: string | null;
  products: CommercialSaleProductItem[];
};

export type CommercialSalesMonthSummary = {
  month: string;
  count: number;
  totalValue: number;
};

export type CommercialConsultantSalesResponse = {
  asOf: string;
  today: string;
  currentMonth: string;
  previousMonth: string;
  periodMode: "month" | "all";
  month: string;
  consultant: {
    id: string;
    name: string;
    avatar: string | null;
    division: string | null;
  };
  summary: {
    salesCount: number;
    totalValue: number;
    averageTicket: number;
    highestSaleValue: number;
    activeDaysCount: number;
    activeMonthsCount: number;
    goalConfigured: boolean;
    goalTargetValue: number;
    goalAttainmentPercent: number;
    allTimeSalesCount: number;
    allTimeTotalValue: number;
    earliestMonth: string | null;
    truncated: boolean;
  };
  availableMonths: CommercialSalesMonthSummary[];
  sales: CommercialSaleItem[];
};

export class CommercialSalesPeriodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommercialSalesPeriodError";
  }
}

export const MONTH_NAMES_PT = [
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

export const MONTH_SHORT_PT = [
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

const WEEKDAY_NAMES_PT = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
] as const;

const MONTH_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidMonthKey(value: string): boolean {
  return MONTH_KEY_REGEX.test(value);
}

export function stepMonthKey(month: string, delta: number): string {
  if (!isValidMonthKey(month)) {
    throw new CommercialSalesPeriodError("Período mensal inválido. Use o formato AAAA-MM.");
  }
  const [year, monthNumber] = month.split("-").map(Number);
  const d = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function getPreviousMonthKey(month: string): string {
  return stepMonthKey(month, -1);
}

export function getNextMonthKey(month: string): string {
  return stepMonthKey(month, 1);
}

export function parseCommercialSalesPeriod(
  raw: string | null | undefined,
  currentMonth: string,
): CommercialSalesPeriod {
  const normalized = (raw || "").trim().toLowerCase();
  if (!normalized) {
    return { mode: "month", month: currentMonth };
  }
  if (normalized === "all") {
    return { mode: "all", month: "all" };
  }
  if (!isValidMonthKey(normalized)) {
    throw new CommercialSalesPeriodError(
      'Parâmetro "month" inválido. Informe AAAA-MM (ex: 2026-11) ou "all".',
    );
  }
  return { mode: "month", month: normalized };
}

export function extractAccountLocation(address: unknown): {
  city: string | null;
  state: string | null;
} {
  if (!address || typeof address !== "object" || Array.isArray(address)) {
    return { city: null, state: null };
  }
  const obj = address as Record<string, unknown>;
  const rawCity = obj.city ?? obj.cidade ?? obj.municipio ?? null;
  const rawState = obj.state ?? obj.uf ?? obj.estado ?? null;
  const city = typeof rawCity === "string" && rawCity.trim() ? rawCity.trim() : null;
  const state = typeof rawState === "string" && rawState.trim() ? rawState.trim() : null;
  return { city, state };
}

export function computeSaleCycleDays(
  createdAt: Date | null | undefined,
  effectiveClosedAt: Date | null | undefined,
): number | null {
  if (!createdAt || !effectiveClosedAt) return null;
  const createdMs = createdAt.getTime();
  const closedMs = effectiveClosedAt.getTime();
  if (!Number.isFinite(createdMs) || !Number.isFinite(closedMs)) return null;
  const diffDays = Math.floor((closedMs - createdMs) / 86_400_000);
  return diffDays >= 0 ? diffDays : 0;
}

export function formatMonthLabelPt(monthKey: string): string {
  if (monthKey === "all") return "Todos os meses";
  if (!isValidMonthKey(monthKey)) return monthKey;
  const [year, m] = monthKey.split("-").map(Number);
  return `${MONTH_NAMES_PT[m - 1]} de ${year}`;
}

export function formatShortMonthLabelPt(monthKey: string): string {
  if (monthKey === "all") return "Todos";
  if (!isValidMonthKey(monthKey)) return monthKey;
  const [year, m] = monthKey.split("-").map(Number);
  return `${MONTH_SHORT_PT[m - 1]}/${String(year).slice(-2)}`;
}

export function formatDayDateBr(dayKey: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return dayKey;
  return `${dayKey.slice(8, 10)}/${dayKey.slice(5, 7)}/${dayKey.slice(0, 4)}`;
}

export function formatDayHeaderPt(dayKey: string): {
  shortDate: string;
  weekday: string;
  longLabel: string;
} {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
    return { shortDate: dayKey, weekday: "", longLabel: dayKey };
  }
  const [year, month, day] = dayKey.split("-").map(Number);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const weekday = WEEKDAY_NAMES_PT[utcDate.getUTCDay()] || "";
  const monthName = (MONTH_NAMES_PT[month - 1] || "").toLowerCase();
  return {
    shortDate: `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`,
    weekday,
    longLabel: `${weekday}, ${day} de ${monthName} de ${year}`,
  };
}

export function formatDocumentBr(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  return raw.trim() || null;
}

export function sortCommercialSalesChronologically<
  T extends { closedDay: string; closedTime: string; closedAt: string | null; id: string },
>(items: readonly T[], direction: "desc" | "asc" = "desc"): T[] {
  const factor = direction === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    const dayCmp = a.closedDay.localeCompare(b.closedDay);
    if (dayCmp !== 0) return dayCmp * factor;

    const timeCmp = a.closedTime.localeCompare(b.closedTime);
    if (timeCmp !== 0) return timeCmp * factor;

    const aMs = a.closedAt ? Date.parse(a.closedAt) : 0;
    const bMs = b.closedAt ? Date.parse(b.closedAt) : 0;
    const safeA = Number.isFinite(aMs) ? aMs : 0;
    const safeB = Number.isFinite(bMs) ? bMs : 0;
    if (safeA !== safeB) return (safeA - safeB) * factor;

    return a.id.localeCompare(b.id) * factor;
  });
}

export type CommercialSalesDayGroup = {
  day: string;
  shortDate: string;
  weekday: string;
  longLabel: string;
  count: number;
  totalValue: number;
  sales: CommercialSaleItem[];
};

export type CommercialSalesMonthGroup = {
  month: string;
  label: string;
  count: number;
  totalValue: number;
  days: CommercialSalesDayGroup[];
};

export function groupSalesByDateHierarchy(
  sales: readonly CommercialSaleItem[],
  direction: "desc" | "asc" = "desc",
): CommercialSalesMonthGroup[] {
  const ordered = sortCommercialSalesChronologically(sales, direction);
  const monthGroups: CommercialSalesMonthGroup[] = [];
  const monthMap = new Map<string, CommercialSalesMonthGroup>();

  for (const sale of ordered) {
    const monthKey = sale.closedMonth || sale.closedDay.slice(0, 7);
    let monthGroup = monthMap.get(monthKey);
    if (!monthGroup) {
      monthGroup = {
        month: monthKey,
        label: formatMonthLabelPt(monthKey),
        count: 0,
        totalValue: 0,
        days: [],
      };
      monthMap.set(monthKey, monthGroup);
      monthGroups.push(monthGroup);
    }
    monthGroup.count += 1;
    monthGroup.totalValue += Number(sale.value || 0);

    const lastDayGroup = monthGroup.days[monthGroup.days.length - 1];
    if (lastDayGroup && lastDayGroup.day === sale.closedDay) {
      lastDayGroup.count += 1;
      lastDayGroup.totalValue += Number(sale.value || 0);
      lastDayGroup.sales.push(sale);
    } else {
      const header = formatDayHeaderPt(sale.closedDay);
      monthGroup.days.push({
        day: sale.closedDay,
        shortDate: header.shortDate,
        weekday: header.weekday,
        longLabel: header.longLabel,
        count: 1,
        totalValue: Number(sale.value || 0),
        sales: [sale],
      });
    }
  }

  return monthGroups;
}
