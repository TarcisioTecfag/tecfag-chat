// @ts-expect-error bun:test is provided by Bun runtime
import { describe, expect, test } from "bun:test";
import { formatTaskScheduleTooltip, getNextTaskDisplayMeta } from "../next-task-display";

describe("CRM Next Task Display Meta (DealCard & DealList)", () => {
  const now = new Date(2026, 11, 4, 14, 15, 0); // 04/12/2026 14:15 (local)

  test("marks overdue tasks from previous days as Atrasada", () => {
    const due = new Date(2026, 11, 3, 17, 0, 0);
    const meta = getNextTaskDisplayMeta({ title: "Cobrar Fechamento", dueDate: due }, now);

    expect(meta).toEqual({
      state: "overdue",
      prefix: "Atrasada",
      cleanTitle: "Cobrar Fechamento",
    });
  });

  test("marks tasks scheduled earlier today as Atrasada even if backend flags are stale", () => {
    const due = new Date(2026, 11, 4, 11, 30, 0);
    const meta = getNextTaskDisplayMeta(
      { title: "Ligar para cliente", dueDate: due, isOverdue: false, isToday: true },
      now,
    );

    expect(meta).toEqual({
      state: "overdue",
      prefix: "Atrasada",
      cleanTitle: "Ligar para cliente",
    });
  });

  test("shows only the time (HH:mm) for tasks scheduled later today", () => {
    const due = new Date(2026, 11, 4, 16, 45, 0);
    const meta = getNextTaskDisplayMeta(
      { title: "Hoje: Cobrar Fechamento", dueDate: due, isToday: false, isFuture: true },
      now,
    );

    expect(meta).toEqual({
      state: "today",
      prefix: "16:45",
      cleanTitle: "Cobrar Fechamento",
    });
  });

  test("shows only the time (HH:mm) when task is scheduled for the exact current minute today", () => {
    const due = new Date(2026, 11, 4, 14, 15, 0);
    const meta = getNextTaskDisplayMeta({ title: "Reunião de proposta", dueDate: due }, now);

    expect(meta).toEqual({
      state: "today",
      prefix: "14:15",
      cleanTitle: "Reunião de proposta",
    });
  });

  test("shows short date (dd/MM) for tasks scheduled for tomorrow", () => {
    const due = new Date(2026, 11, 5, 9, 0, 0);
    const meta = getNextTaskDisplayMeta({ title: "Cobrar Fechamento", dueDate: due }, now);

    expect(meta).toEqual({
      state: "future",
      prefix: "05/12",
      cleanTitle: "Cobrar Fechamento",
    });
  });

  test("shows short date (dd/MM) for tasks scheduled on subsequent days and next year", () => {
    const dueSameYear = new Date(2026, 11, 18, 15, 0, 0);
    expect(
      getNextTaskDisplayMeta({ title: "Follow-up técnico", dueDate: dueSameYear }, now),
    ).toEqual({
      state: "future",
      prefix: "18/12",
      cleanTitle: "Follow-up técnico",
    });

    const dueNextYear = new Date(2027, 0, 8, 10, 30, 0);
    expect(getNextTaskDisplayMeta({ title: "Retorno janeiro", dueDate: dueNextYear }, now)).toEqual(
      {
        state: "future",
        prefix: "08/01",
        cleanTitle: "Retorno janeiro",
      },
    );
  });

  test("handles tasks without dueDate and respects legacy overdue fallback", () => {
    expect(getNextTaskDisplayMeta({ title: "Enviar ficha", dueDate: null }, now)).toEqual({
      state: "unscheduled",
      prefix: null,
      cleanTitle: "Enviar ficha",
    });

    expect(
      getNextTaskDisplayMeta({ title: "Enviar ficha", dueDate: null, isOverdue: true }, now),
    ).toEqual({
      state: "overdue",
      prefix: "Atrasada",
      cleanTitle: "Enviar ficha",
    });
  });

  test("formats midnight time with 00:xx (h23) and preserves tooltip format", () => {
    const midnight = new Date(2026, 11, 4, 0, 5, 0);
    const earlierMidnight = new Date(2026, 11, 4, 0, 0, 0);
    expect(
      getNextTaskDisplayMeta({ title: "Plantão", dueDate: midnight }, earlierMidnight),
    ).toEqual({
      state: "today",
      prefix: "00:05",
      cleanTitle: "Plantão",
    });
    expect(formatTaskScheduleTooltip(midnight)).toBe("Programada para 04/12/2026 às 00:05");
  });
});
