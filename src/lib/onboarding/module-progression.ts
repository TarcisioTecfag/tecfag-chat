import type {
  OnboardingRunStatus,
  TourChapter,
  TourChapterId,
  TourStep,
} from "./types";

export const VIEW_TO_CHAPTER_ID: Partial<Record<string, TourChapterId>> = {
  commercialHome: "home",
  chat: "chat",
  crm: "crm",
  tasks: "tasks",
  contacts: "contacts",
  wallet: "wallet",
};

export interface ModuleProgressStats {
  chapterId: TourChapterId;
  totalSteps: number;
  completedSteps: number;
  remainingSteps: number;
  pct: number;
  isCompleted: boolean;
  isInProgress: boolean;
  nextStepIndex: number;
  nextStepId: string | null;
}

/**
 * Returns the linear steps that belong to a module tour, excluding control-only steps
 * (such as welcome.start, finish.complete, finish.return) when instructional steps exist.
 */
export function getModuleTourSteps(
  chapterId: TourChapterId,
  allApplicableSteps: readonly TourStep[],
): TourStep[] {
  const chapterSteps = allApplicableSteps.filter((step) => step.chapterId === chapterId);
  const instructional = chapterSteps.filter((step) => !step.isControlStep);
  return instructional.length > 0 ? instructional : chapterSteps;
}

/**
 * Computes exact completion metrics for a single module chapter based on persisted completedStepIds.
 */
export function computeModuleProgressStats(
  chapterId: TourChapterId,
  allApplicableSteps: readonly TourStep[],
  completedStepIds: Iterable<string>,
  currentStepId?: string | null,
): ModuleProgressStats {
  const steps = getModuleTourSteps(chapterId, allApplicableSteps);
  const completedSet = new Set(completedStepIds);
  const totalSteps = steps.length;
  const completedSteps = steps.filter((step) => completedSet.has(step.id)).length;
  const remainingSteps = Math.max(0, totalSteps - completedSteps);
  const pct =
    totalSteps === 0 ? 0 : Math.min(100, Math.round((completedSteps / totalSteps) * 100));
  const isCompleted = totalSteps > 0 && remainingSteps === 0;
  const isInProgress = completedSteps > 0 && remainingSteps > 0;

  const nextStepId = resolveModuleResumeStepId({
    chapterId,
    allApplicableSteps,
    completedStepIds: completedSet,
    currentStepId,
    mode: "resume",
  });
  const nextStepIdx = nextStepId ? steps.findIndex((step) => step.id === nextStepId) : -1;

  return {
    chapterId,
    totalSteps,
    completedSteps,
    remainingSteps,
    pct,
    isCompleted,
    isInProgress,
    nextStepIndex: nextStepIdx >= 0 ? nextStepIdx : 0,
    nextStepId,
  };
}

/**
 * Resolves the step ID where a module tour should begin:
 * - mode="restart": explicitly starts from step 1 of the module.
 * - mode="resume": preserves saved progress — resumes at currentStepId if it is an unfinished
 *   step in this module, otherwise at the first unfinished step in this module, and only falls
 *   back to step 1 when the entire module is already 100% completed (review mode).
 */
export function resolveModuleResumeStepId(params: {
  chapterId: TourChapterId;
  allApplicableSteps: readonly TourStep[];
  completedStepIds: Iterable<string>;
  currentStepId?: string | null;
  mode?: "resume" | "restart";
}): string | null {
  const { chapterId, allApplicableSteps, completedStepIds, currentStepId, mode = "resume" } =
    params;
  const moduleSteps = getModuleTourSteps(chapterId, allApplicableSteps);
  if (moduleSteps.length === 0) return null;

  if (mode === "restart") {
    return moduleSteps[0].id;
  }

  const completedSet = new Set(completedStepIds);

  if (
    currentStepId &&
    moduleSteps.some((step) => step.id === currentStepId) &&
    !completedSet.has(currentStepId)
  ) {
    return currentStepId;
  }

  const firstUnfinished = moduleSteps.find((step) => !completedSet.has(step.id));
  if (firstUnfinished) {
    return firstUnfinished.id;
  }

  return moduleSteps[0].id;
}

/**
 * Derives the authoritative list of completed chapter IDs from server progress
 * (never solely from browser localStorage).
 */
export function resolveAuthoritativeCompletedChapterIds(params: {
  eligibleChapters: readonly TourChapter[];
  allApplicableSteps: readonly TourStep[];
  completedStepIds: Iterable<string>;
  serverCompletedChapterIds?: readonly TourChapterId[] | null;
  status?: OnboardingRunStatus | null;
  completionPct?: number | null;
}): TourChapterId[] {
  const {
    eligibleChapters,
    allApplicableSteps,
    completedStepIds,
    serverCompletedChapterIds,
    status,
    completionPct,
  } = params;

  const eligibleIds = eligibleChapters.map((ch) => ch.id);
  if (status === "completed" || (typeof completionPct === "number" && completionPct >= 100)) {
    return eligibleIds;
  }

  const eligibleSet = new Set<TourChapterId>(eligibleIds);
  const completedSet = new Set<TourChapterId>();

  for (const id of serverCompletedChapterIds ?? []) {
    if (eligibleSet.has(id)) {
      completedSet.add(id);
    }
  }

  const doneSteps = new Set(completedStepIds);
  for (const chapter of eligibleChapters) {
    const stats = computeModuleProgressStats(chapter.id, allApplicableSteps, doneSteps);
    if (stats.isCompleted) {
      completedSet.add(chapter.id);
    }
  }

  return eligibleIds.filter((id) => completedSet.has(id));
}

/**
 * Finds the next eligible chapter that is still pending completion.
 * Includes the "profile" chapter once sidebar modules are finished so operators can reach 100%.
 */
export function resolveNextPendingChapterId(params: {
  eligibleChapters: readonly TourChapter[];
  completedChapterIds: readonly TourChapterId[];
  preferredChapterId?: TourChapterId | null;
  excludeChapterId?: TourChapterId | null;
}): TourChapterId | null {
  const { eligibleChapters, completedChapterIds, preferredChapterId, excludeChapterId } = params;
  const completedSet = new Set(completedChapterIds);

  if (
    preferredChapterId &&
    preferredChapterId !== excludeChapterId &&
    eligibleChapters.some((ch) => ch.id === preferredChapterId) &&
    !completedSet.has(preferredChapterId)
  ) {
    return preferredChapterId;
  }

  const nextPending = eligibleChapters.find(
    (ch) => ch.id !== excludeChapterId && !completedSet.has(ch.id),
  );
  return nextPending?.id ?? null;
}

/**
 * Resolves which chapter should be focused when opening the entry modal from
 * Profile, the peeking mascot, or a direct module visit.
 */
export function resolveEntryChapterId(params: {
  explicitChapterId?: TourChapterId;
  preferNextPending?: boolean;
  activeViewChapterId: TourChapterId;
  eligibleChapters: readonly TourChapter[];
  completedChapterIds: readonly TourChapterId[];
  inProgressChapterId?: TourChapterId | null;
}): TourChapterId {
  const {
    explicitChapterId,
    preferNextPending = false,
    activeViewChapterId,
    eligibleChapters,
    completedChapterIds,
    inProgressChapterId,
  } = params;

  if (explicitChapterId && eligibleChapters.some((ch) => ch.id === explicitChapterId)) {
    return explicitChapterId;
  }

  if (preferNextPending) {
    const completedSet = new Set(completedChapterIds);
    // If the user is currently on a module that still has unfinished steps, keep it in focus.
    if (
      eligibleChapters.some((ch) => ch.id === activeViewChapterId) &&
      !completedSet.has(activeViewChapterId)
    ) {
      return activeViewChapterId;
    }
    // Otherwise prefer any module already started (in progress), then the next pending module
    // (including "profile" once all sidebar modules are done).
    const nextPending = resolveNextPendingChapterId({
      eligibleChapters,
      completedChapterIds,
      preferredChapterId: inProgressChapterId ?? undefined,
    });
    if (nextPending) return nextPending;
  }

  return activeViewChapterId;
}
