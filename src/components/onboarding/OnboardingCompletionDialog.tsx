import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, CheckCircle2, RotateCcw, Sparkles, X } from "lucide-react";
import { SystemTooltip } from "@/components/ui/tooltip";
import { useOnboarding } from "@/hooks/useOnboarding";
import { getAiPersona } from "@/lib/ai-persona";

export function OnboardingCompletionDialog() {
  const {
    isCompletionOpen,
    coverage,
    chapters,
    progress,
    currentStep,
    activeModuleChapter,
    nextPendingChapter,
    completedModuleIds,
    moduleProgressById,
    applicableSteps,
    personaName,
    operatorFirstName,
    eligibilityContext,
    completeTour,
    returnToRealOperation,
    startModuleTour,
  } = useOnboarding();

  const isTecfag = eligibilityContext.tenantId === "tecfag";
  const persona = getAiPersona(eligibilityContext.tenantId);
  const mascotSrc = isTecfag
    ? "/fagner-onboarding-768.png"
    : persona.avatarFullUrl || persona.avatarHdUrl || persona.avatarUrl;
  const mascotSrcSet = isTecfag
    ? "/fagner-onboarding-512.png 1x, /fagner-onboarding-768.png 1.5x, /fagner-onboarding.png 2x"
    : undefined;

  const isCompleted = progress?.status === "completed";
  const isAllDone = isCompleted || coverage.canComplete || !nextPendingChapter;
  const moduleTitle = activeModuleChapter?.shortTitle || activeModuleChapter?.title || "Módulo";
  const moduleStats = activeModuleChapter
    ? moduleProgressById[activeModuleChapter.id]
    : undefined;
  const moduleTotal = moduleStats?.totalSteps ?? applicableSteps.length;
  const moduleDone = moduleStats?.completedSteps ?? applicableSteps.length;
  const remainingModules = Math.max(0, chapters.length - completedModuleIds.length);

  return (
    <AnimatePresence>
      {isCompletionOpen && (
        <motion.div
          key="onboarding-completion-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          className="fixed inset-0 z-[10110] flex items-center justify-center bg-black/60 dark:bg-black/75 p-4 backdrop-blur-sm"
        >
          <motion.div
            key={`onboarding-completion-card-${activeModuleChapter?.id || "default"}`}
            data-tour="onboarding.summary"
            initial={{ opacity: 0, scale: 0.84, y: 32 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 18 }}
            transition={{ type: "spring", stiffness: 310, damping: 24 }}
            className="relative w-full max-w-md overflow-hidden rounded-3xl border border-border bg-card text-card-foreground shadow-card"
          >
            <div className="absolute right-4 top-4 z-20">
              <SystemTooltip content="Fechar resumo">
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.08, rotate: 90 }}
                  whileTap={{ scale: 0.92 }}
                  transition={{ type: "spring", stiffness: 360, damping: 20 }}
                  onClick={returnToRealOperation}
                  className="rounded-xl border border-border bg-card/85 p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </motion.button>
              </SystemTooltip>
            </div>

            <div className="relative flex flex-col items-center justify-end overflow-hidden bg-gradient-to-b from-primary/20 via-muted/35 to-card px-6 pt-5">
              <motion.div
                animate={{
                  scale: [1, 1.18, 1],
                  opacity: [0.45, 0.8, 0.45],
                }}
                transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
                className="pointer-events-none absolute top-4 h-36 w-36 rounded-full bg-primary/25 blur-3xl"
              />

              <motion.div
                animate={{ y: [0, -10, 0], opacity: [0.45, 1, 0.45], rotate: [0, 18, 0] }}
                transition={{ duration: 2.5, repeat: Infinity, ease: "easeInOut" }}
                className="pointer-events-none absolute left-10 top-7 text-primary/70"
              >
                <Sparkles className="h-4 w-4" />
              </motion.div>
              <motion.div
                animate={{ y: [0, -12, 0], opacity: [0.4, 0.95, 0.4], rotate: [0, -18, 0] }}
                transition={{ duration: 2.9, repeat: Infinity, ease: "easeInOut", delay: 0.5 }}
                className="pointer-events-none absolute right-12 top-9 text-primary"
              >
                <Sparkles className="h-4 w-4" />
              </motion.div>

              <motion.div
                initial={{ opacity: 0, y: 30, scale: 0.88 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: "spring", stiffness: 270, damping: 18, delay: 0.05 }}
                className="relative z-10"
              >
                <motion.img
                  src={mascotSrc}
                  srcSet={mascotSrcSet}
                  alt={persona.name}
                  decoding="async"
                  draggable={false}
                  animate={{ y: [0, -5, 0] }}
                  transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
                  className="h-36 w-auto object-contain select-none pointer-events-none"
                  onError={(e) => {
                    const img = e.currentTarget as HTMLImageElement;
                    img.srcset = "";
                    img.src = persona.avatarUrl;
                  }}
                />
              </motion.div>
            </div>

            <div className="space-y-3 px-6 pt-3 pb-4 text-center">
              <div className="flex justify-center">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-3 py-0.5 text-[11px] font-bold ${
                    isAllDone
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      : "border-primary/25 bg-primary-soft text-primary"
                  }`}
                >
                  {isAllDone ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <Sparkles className="h-3 w-3 animate-pulse" />
                  )}
                  <span>
                    {isAllDone
                      ? "Treinamento 100% Concluído"
                      : `Módulo ${moduleTitle} Salvo e Concluído`}
                  </span>
                </span>
              </div>

              <h2 className="text-lg font-bold text-foreground">
                Parabéns, {operatorFirstName}!
              </h2>

              <p className="text-xs leading-relaxed text-muted-foreground">
                {isAllDone ? (
                  <>
                    Você concluiu todos os{" "}
                    <strong className="text-foreground">{chapters.length} módulos</strong> do
                    treinamento com {personaName}. Tudo foi salvo na sua conta.
                  </>
                ) : (
                  <>
                    As{" "}
                    <strong className="text-foreground">
                      {moduleDone} etapas de {moduleTitle}
                    </strong>{" "}
                    foram salvas com sucesso.{" "}
                    {remainingModules === 1 && nextPendingChapter ? (
                      <>
                        Falta apenas o último módulo:{" "}
                        <strong className="text-foreground">
                          {nextPendingChapter.shortTitle}
                        </strong>
                        .
                      </>
                    ) : (
                      <>
                        Ainda restam{" "}
                        <strong className="text-foreground">{remainingModules} módulos</strong>{" "}
                        independentes que você pode fazer agora ou quando entrar em cada tela.
                      </>
                    )}
                  </>
                )}
              </p>

              <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                <div className="rounded-2xl border border-border bg-background/60 p-2.5 text-center">
                  <div className="text-base font-bold text-primary">
                    {moduleDone}/{moduleTotal}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Etapas de {moduleTitle}
                  </div>
                </div>
                <div className="rounded-2xl border border-border bg-background/60 p-2.5 text-center">
                  <div className="text-base font-bold text-primary">
                    {completedModuleIds.length}/{chapters.length} mód. ({coverage.completionPct}%)
                  </div>
                  <div className="text-[11px] text-muted-foreground">Progresso Geral</div>
                </div>
              </div>

              {/* Mapa visual de todos os módulos */}
              {chapters.length > 1 && (
                <div className="rounded-2xl border border-border bg-background/60 p-2.5 text-left">
                  <div className="mb-1.5 flex items-center justify-between px-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Status dos módulos
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {isAllDone ? "Todos concluídos" : "Clique para iniciar"}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {chapters.map((chapter) => {
                      const stats = moduleProgressById[chapter.id];
                      const done = Boolean(stats?.isCompleted);
                      const partial = Boolean(stats?.isInProgress);
                      const isNext = nextPendingChapter?.id === chapter.id;

                      return (
                        <SystemTooltip
                          key={chapter.id}
                          content={
                            done
                              ? `${chapter.title}: concluído (${stats?.totalSteps ?? 0}/${stats?.totalSteps ?? 0})`
                              : `${chapter.title}: iniciar (${stats?.completedSteps ?? 0}/${stats?.totalSteps ?? 0})`
                          }
                        >
                          <button
                            type="button"
                            onClick={() =>
                              void startModuleTour(chapter.id, { restart: done })
                            }
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition cursor-pointer ${
                              done
                                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/15"
                                : isNext
                                  ? "border-primary/50 bg-primary-soft text-primary hover:opacity-90"
                                  : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
                            }`}
                          >
                            {done && <CheckCircle2 className="h-3 w-3 shrink-0" />}
                            <span>{chapter.shortTitle}</span>
                            {partial && stats && (
                              <span className="text-[10px] opacity-80">
                                ({stats.completedSteps}/{stats.totalSteps})
                              </span>
                            )}
                          </button>
                        </SystemTooltip>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/25 px-6 py-4">
              <SystemTooltip content="Rever este módulo a partir da etapa 1">
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.03, y: -1 }}
                  whileTap={{ scale: 0.97 }}
                  onClick={() =>
                    void startModuleTour(activeModuleChapter?.id, { restart: true })
                  }
                  className="flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Refazer</span>
                </motion.button>
              </SystemTooltip>

              <div className="flex flex-wrap items-center gap-2">
                {!isCompleted &&
                  (coverage.canComplete || currentStep?.id === "finish.complete") && (
                    <motion.button
                      type="button"
                      data-tour="onboarding.complete-tour"
                      whileHover={{ scale: 1.03, y: -1 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={() => void completeTour()}
                      className="flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-bold text-primary shadow-soft transition hover:bg-primary/15 cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      <span>Confirmar 100%</span>
                    </motion.button>
                  )}

                {nextPendingChapter && !isAllDone ? (
                  <>
                    <motion.button
                      type="button"
                      data-tour="onboarding.return-to-operation"
                      whileHover={{ scale: 1.02, y: -1 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={returnToRealOperation}
                      className="flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted cursor-pointer"
                    >
                      <span>Depois</span>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.03, y: -1 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={() =>
                        void startModuleTour(nextPendingChapter.id, { restart: false })
                      }
                      className="flex items-center gap-1.5 rounded-xl bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground shadow-soft transition hover:opacity-95 cursor-pointer"
                    >
                      <span>Próximo: {nextPendingChapter.shortTitle}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </motion.button>
                  </>
                ) : (
                  <motion.button
                    type="button"
                    data-tour="onboarding.return-to-operation"
                    whileHover={{ scale: 1.03, y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={returnToRealOperation}
                    className="flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground shadow-soft transition hover:opacity-95 cursor-pointer"
                  >
                    <span>Voltar para Minha Operação</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </motion.button>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
