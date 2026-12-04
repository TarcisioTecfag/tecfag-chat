// Singletons de formatação de data e horário da próxima tarefa (evita instanciar Intl por card)
const TASK_SCHEDULE_DATE_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});

const TASK_SHORT_DATE_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
});

const TASK_SCHEDULE_TIME_FORMATTER = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface NextTaskScheduleInput {
  title: string;
  dueDate?: string | Date | null;
  isOverdue?: boolean;
  isToday?: boolean;
  isFuture?: boolean;
}

export type NextTaskScheduleState = "overdue" | "today" | "future" | "unscheduled";

export interface NextTaskDisplayMeta {
  state: NextTaskScheduleState;
  /** Prefixo curto exibido no card/lista: "Atrasada", "HH:mm", "dd/MM" ou null quando sem prazo */
  prefix: string | null;
  /** Título limpo da tarefa (sem prefixo legado "Hoje: ") */
  cleanTitle: string;
}

function parseTaskDueDate(dueDate?: string | Date | null): Date | null {
  if (!dueDate) return null;
  const parsed = dueDate instanceof Date ? dueDate : new Date(dueDate);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isSameLocalCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatTaskScheduleTooltip(dueDate?: string | Date | null): string {
  const parsed = parseTaskDueDate(dueDate);
  if (!parsed) return "Sem data e horário programados";
  return `Programada para ${TASK_SCHEDULE_DATE_FORMATTER.format(parsed)} às ${TASK_SCHEDULE_TIME_FORMATTER.format(parsed)}`;
}

/**
 * Classifica e formata o rótulo curto da próxima tarefa para exibição em cards (Kanban) e tabela (Lista):
 * - Atrasada (data/horário < agora): "Atrasada"
 * - Hoje (mesmo dia local e ainda no prazo): apenas horário "HH:mm"
 * - Amanhã ou dias seguintes: apenas data curta "dd/MM"
 * - Sem data válida: sem prefixo (exceto se flag legada `isOverdue` vier marcada)
 */
export function getNextTaskDisplayMeta(
  task: NextTaskScheduleInput,
  now: Date = new Date(),
): NextTaskDisplayMeta {
  const rawTitle = typeof task.title === "string" ? task.title : "";
  const cleanTitle = rawTitle.replace(/^Hoje:\s*/i, "").trim() || rawTitle.trim();
  const parsedDue = parseTaskDueDate(task.dueDate);

  if (parsedDue) {
    if (parsedDue.getTime() < now.getTime()) {
      return {
        state: "overdue",
        prefix: "Atrasada",
        cleanTitle,
      };
    }

    if (isSameLocalCalendarDay(parsedDue, now)) {
      return {
        state: "today",
        prefix: TASK_SCHEDULE_TIME_FORMATTER.format(parsedDue),
        cleanTitle,
      };
    }

    return {
      state: "future",
      prefix: TASK_SHORT_DATE_FORMATTER.format(parsedDue),
      cleanTitle,
    };
  }

  if (task.isOverdue) {
    return {
      state: "overdue",
      prefix: "Atrasada",
      cleanTitle,
    };
  }

  return {
    state: "unscheduled",
    prefix: null,
    cleanTitle,
  };
}
