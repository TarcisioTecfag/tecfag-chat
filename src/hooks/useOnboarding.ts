import { createContext, useContext } from "react";
import type { OnboardingDemoRuntimeState } from "@/lib/onboarding/demo-runtime";
import type { ModuleProgressStats } from "@/lib/onboarding/module-progression";
import type {
  OnboardingCoverageReport,
  OnboardingEligibilityContext,
} from "@/lib/onboarding/policy";
import type {
  OnboardingProgressDTO,
  OperatorTourView,
  TourChapter,
  TourChapterId,
  TourCommand,
  TourStep,
} from "@/lib/onboarding/types";

export interface OnboardingPreTourSnapshot {
  activeView: OperatorTourView;
  selectedChatId: string | null;
  activeQueue: string;
  channelFilter: string;
  searchQuery: string;
  rightSidebarOpen: boolean;
  isProfileModalOpen: boolean;
  themeClass: "dark" | "light";
  urlHref: string;
}

export interface OnboardingContextValue {
  enabled: boolean;
  isLoading: boolean;
  isSaving: boolean;
  isRunnerActive: boolean;
  isDemoMode: boolean;
  isWelcomeOpen: boolean;
  setIsWelcomeOpen: (open: boolean) => void;
  isCompletionOpen: boolean;
  setIsCompletionOpen: (open: boolean) => void;
  isChapterDrawerOpen: boolean;
  setIsChapterDrawerOpen: (open: boolean) => void;
  progress: OnboardingProgressDTO | null;
  eligibilityContext: OnboardingEligibilityContext;
  coverage: OnboardingCoverageReport;
  chapters: readonly TourChapter[];
  applicableSteps: TourStep[];
  allApplicableSteps: TourStep[];
  currentStep: TourStep | null;
  currentStepIndex: number;
  currentChapter: TourChapter | null;
  activeModuleChapter: TourChapter | null;
  nextPendingChapter: TourChapter | null;
  scopedChapterId: TourChapterId | null;
  setScopedChapterId: (chapterId: TourChapterId | null) => void;
  isPeekingMascotVisible: boolean;
  completedModuleIds: TourChapterId[];
  moduleProgressById: Partial<Record<TourChapterId, ModuleProgressStats>>;
  demoState: OnboardingDemoRuntimeState;
  personaName: string;
  operatorFirstName: string;
  targetNotFoundReason: string | null;
  setTargetNotFoundReason: (reason: string | null) => void;
  interactiveReady: boolean;
  startTour: () => Promise<void>;
  startModuleTour: (
    chapterId?: TourChapterId,
    options?: { restart?: boolean },
  ) => Promise<void>;
  resumeTour: () => Promise<void>;
  pauseTour: () => Promise<void>;
  deferTour: (minutes?: number) => Promise<void>;
  deferModuleTour: () => Promise<void>;
  restartTour: () => Promise<void>;
  completeTour: () => Promise<boolean>;
  returnToRealOperation: () => void;
  openTourEntryModal: (
    chapterId?: TourChapterId,
    options?: { preferNextPending?: boolean },
  ) => void;
  nextStep: () => Promise<void>;
  prevStep: () => Promise<void>;
  goToStep: (stepId: string) => Promise<void>;
  goToChapter: (chapterId: TourChapterId, targetStepId?: string) => Promise<void>;
  dispatchCommand: (command: TourCommand) => Promise<boolean>;
  applyDemoCommand: (command: TourCommand) => void;
  satisfyCurrentInteractiveStep: (stepId: string, runId: string) => void;
}

export const OnboardingContext = createContext<OnboardingContextValue | null>(null);

let globalTourRunnerActive = false;

export function setGlobalTourRunnerActive(active: boolean): void {
  globalTourRunnerActive = active;
}

export function isGlobalTourRunnerActive(): boolean {
  return globalTourRunnerActive;
}

export function useOnboarding(): OnboardingContextValue {
  const ctx = useContext(OnboardingContext);
  if (!ctx) {
    throw new Error("useOnboarding deve ser usado dentro de <OnboardingProvider>.");
  }
  return ctx;
}

export function useOptionalOnboarding(): OnboardingContextValue | null {
  return useContext(OnboardingContext);
}
