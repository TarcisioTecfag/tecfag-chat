import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, CheckCircle2, Clock, Play, RotateCcw, Sparkles, X } from "lucide-react";
import { SystemTooltip } from "@/components/ui/tooltip";
import { useOnboarding } from "@/hooks/useOnboarding";
import { getAiPersona } from "@/lib/ai-persona";

export function OnboardingWelcomeDialog() {
  const {
    isWelcomeOpen,
    chapters,
    activeModuleChapter,
    nextPendingChapter,
    completedModuleIds,
    moduleProgressById,
    setScopedChapterId,
    personaName,
    operatorFirstName,
    eligibilityContext,
    startModuleTour,
    deferModuleTour,
  } = useOnboarding();

  const isTecfag = eligibilityContext.tenantId === "tecfag";
  const persona = getAiPersona(eligibilityContext.tenantId);
  const mascotSrc = isTecfag
    ? "/fagner-onboarding-768.png"
    : persona.avatarFullUrl || persona.avatarHdUrl || persona.avatarUrl;
  const mascotSrcSet = isTecfag
    ? "/fagner-onboarding-512.png 1x, /fagner-onboarding-768.png 1.5x, /fagner-onboarding.png 2x"
    : undefined;

  const moduleTitle = activeModuleChapter?.shortTitle || activeModuleChapter?.title || "Início";
  const moduleStats = activeModuleChapter
    ? moduleProgressById[activeModuleChapter.id]
    : undefined;
  const totalSteps = moduleStats?.totalSteps ?? 0;
  const completedSteps = moduleStats?.completedSteps ?? 0;
  const isModuleCompleted = Boolean(moduleStats?.isCompleted);
  const isModuleInProgress = Boolean(moduleStats?.isInProgress);
  const nextStepNumber = (moduleStats?.nextStepIndex ?? 0) + 1;
  const completedModulesCount = completedModuleIds.length;
  const totalModulesCount = chapters.length;
  const pendingModulesCount = Math.max(0, totalModulesCount - completedModulesCount);
  const hasPreviousProgress = completedModulesCount > 0 || isModuleInProgress;

  React.useEffect(() => {
    if (!isWelcomeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void deferModuleTour();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isWelcomeOpen, deferModuleTour]);

  return (
    <AnimatePresence>
      {isWelcomeOpen && (
        <motion.div
          key="onboarding-welcome-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          onClick={() => void deferModuleTour()}
          className="fixed inset-0 z-[10110] flex items-center justify-center bg-black/60 dark:bg-black/75 p-4 backdrop-blur-sm"
        >
          <motion.div
            key={`onboarding-welcome-card-${activeModuleChapter?.id || "default"}`}
            data-tour="onboarding.welcome-modal"
            initial={{ opacity: 0, scale: 0.86, y: 28 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 18 }}
            transition={{ type: "spring", stiffness: 320, damping: 25 }}
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-md overflow-hidden rounded-3xl border border-border bg-card text-card-foreground shadow-card"
          >
            {/* Botão Fechar */}
            <div className="absolute right-4 top-4 z-20">
              <SystemTooltip content="Fazer mais tarde">
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.08, rotate: 90 }}
                  whileTap={{ scale: 0.92 }}
                  transition={{ type: "spring", stiffness: 360, damping: 20 }}
                  onClick={() => void deferModuleTour()}
                  className="rounded-xl border border-border bg-card/85 p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </motion.button>
              </SystemTooltip>
            </div>

            {/* Ilustração Animada do Fagner */}
            <div className="relative flex flex-col items-center justify-end overflow-hidden bg-gradient-to-b from-primary/20 via-muted/35 to-card px-6 pt-5">
              <motion.div
                animate={{
                  scale: [1, 1.15, 1],
                  opacity: [0.45, 0.75, 0.45],
                }}
                transition={{ duration: 3.5, repeat: Infinity, ease: "easeInOut" }}
                className="pointer-events-none absolute top-5 h-36 w-36 rounded-full bg-primary/25 blur-3xl"
              />

              <motion.div
                animate={{ y: [0, -8, 0], opacity: [0.4, 0.95, 0.4], rotate: [0, 12, 0] }}
                transition={{ duration: 2.8, repeat: Infinity, ease: "easeInOut" }}
                className="pointer-events-none absolute left-10 top-7 text-primary/70"
              >
                <Sparkles className="h-4 w-4" />
              </motion.div>
              <motion.div
                animate={{ y: [0, -10, 0], opacity: [0.35, 0.85, 0.35], rotate: [0, -15, 0] }}
                transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut", delay: 0.7 }}
                className="pointer-events-none absolute right-12 top-10 text-primary/60"
              >
                <Sparkles className="h-3.5 w-3.5" />
              </motion.div>

              <motion.div
                initial={{ opacity: 0, y: 30, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: "spring", stiffness: 260, damping: 20, delay: 0.05 }}
                className="relative z-10"
              >
                <motion.img
                  src={mascotSrc}
                  srcSet={mascotSrcSet}
                  alt={persona.name}
                  decoding="async"
                  draggable={false}
                  animate={{ y: [0, -5, 0] }}
                  transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
                  className="h-40 w-auto object-contain select-none pointer-events-none"
                  onError={(e) => {
                    const img = e.currentTarget as HTMLImageElement;
                    img.srcset = "";
                    img.src = persona.avatarUrl;
                  }}
                />
              </motion.div>
            </div>

            {/* Conteúdo contextual + checklist de módulos */}
            <div className="space-y-3 px-6 pt-3 pb-4 text-center">
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary-soft px-3 py-0.5 text-xs font-bold text-primary">
                  <Sparkles className="h-3 w-3 animate-pulse" />
                  <span>Módulo: {moduleTitle}</span>
                </span>
                {totalModulesCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                    {completedModulesCount}/{totalModulesCount} módulos salvos
                  </span>
                )}
              </div>

              <h2 className="text-lg font-bold text-foreground leading-snug">
                {isModuleCompleted
                  ? `Módulo ${moduleTitle} já concluído!`
                  : isModuleInProgress
                    ? `Continuar módulo ${moduleTitle}`
                    : hasPreviousProgress
                      ? `Próximo módulo: ${moduleTitle}`
                      : `Olá, ${operatorFirstName}! Seja bem-vindo!`}
              </h2>

              <p className="text-xs leading-relaxed text-muted-foreground">
                {isModuleCompleted ? (
                  nextPendingChapter ? (
                    <>
                      Todas as <strong className="text-foreground">{totalSteps} etapas</strong> de{" "}
                      <strong className="text-foreground">{moduleTitle}</strong> já estão salvas.
                      Ainda restam{" "}
                      <strong className="text-foreground">{pendingModulesCount} módulo(s)</strong>{" "}
                      — o próximo é{" "}
                      <strong className="text-foreground">{nextPendingChapter.shortTitle}</strong>.
                    </>
                  ) : (
                    <>
                      Você concluiu todos os{" "}
                      <strong className="text-foreground">{totalModulesCount} módulos</strong> do
                      treinamento. Pode rever{" "}
                      <strong className="text-foreground">{moduleTitle}</strong> quando quiser.
                    </>
                  )
                ) : isModuleInProgress ? (
                  <>
                    Você já concluiu{" "}
                    <strong className="text-foreground">
                      {completedSteps} de {totalSteps} etapas
                    </strong>{" "}
                    deste módulo. Seu progresso está salvo — vamos retomar exatamente da{" "}
                    <strong className="text-foreground">etapa {nextStepNumber}</strong>.
                  </>
                ) : hasPreviousProgress ? (
                  <>
                    Seu progresso anterior já está salvo (
                    <strong className="text-foreground">
                      {completedModulesCount} de {totalModulesCount} módulos
                    </strong>{" "}
                    concluídos). Cada área do sistema tem seu próprio tour guiado independente.
                  </>
                ) : (
                  <>
                    Eu sou {persona.gender === "female" ? "a" : "o"}{" "}
                    <strong className="text-foreground">{personaName}</strong>. O treinamento é
                    dividido em{" "}
                    <strong className="text-foreground">
                      {totalModulesCount} módulos independentes
                    </strong>{" "}
                    e cada etapa fica salva automaticamente.
                  </>
                )}
              </p>

              {!isModuleCompleted && totalSteps > 0 && (
                <p className="text-[11px] text-muted-foreground/85">
                  {isModuleInProgress
                    ? `Faltam ${Math.max(0, totalSteps - completedSteps)} etapas neste módulo (dados fictícios, sem alterar atendimentos reais).`
                    : `${totalSteps} etapas guiadas com dados fictícios. Você pode pausar e continuar de onde parou a qualquer momento.`}
                </p>
              )}

              {/* Checklist clicável de módulos para deixar 100% claro o que está salvo e o que falta */}
              {chapters.length > 1 && (
                <div className="rounded-2xl border border-border bg-background/60 p-2.5 text-left">
                  <div className="mb-1.5 flex items-center justify-between px-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                      Progresso por módulo
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      Clique para escolher
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {chapters.map((chapter) => {
                      const stats = moduleProgressById[chapter.id];
                      const done = Boolean(stats?.isCompleted);
                      const partial = Boolean(stats?.isInProgress);
                      const selected = activeModuleChapter?.id === chapter.id;
                      const tooltipText = done
                        ? `${chapter.title}: concluído (${stats?.totalSteps ?? 0}/${stats?.totalSteps ?? 0})`
                        : partial
                          ? `${chapter.title}: ${stats?.completedSteps}/${stats?.totalSteps} etapas salvas`
                          : `${chapter.title}: pendente (${stats?.totalSteps ?? 0} etapas)`;

                      return (
                        <SystemTooltip key={chapter.id} content={tooltipText}>
                          <button
                            type="button"
                            onClick={() => setScopedChapterId(chapter.id)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition cursor-pointer ${
                              selected
                                ? "border-primary bg-primary-soft text-primary"
                                : done
                                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/15"
                                  : partial
                                    ? "border-primary/35 bg-card text-foreground hover:bg-muted"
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

            {/* Ações */}
            <div className="flex items-center gap-2.5 border-t border-border bg-muted/25 px-6 py-4">
              {isModuleCompleted && nextPendingChapter ? (
                <>
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.02, y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() =>
                      void startModuleTour(activeModuleChapter?.id, { restart: true })
                    }
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Rever {moduleTitle}</span>
                  </motion.button>

                  <motion.button
                    type="button"
                    data-tour="onboarding.start-tour"
                    whileHover={{ scale: 1.03, y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() =>
                      void startModuleTour(nextPendingChapter.id, { restart: false })
                    }
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground shadow-soft transition hover:opacity-95 cursor-pointer"
                  >
                    <span>Ir para {nextPendingChapter.shortTitle}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </motion.button>
                </>
              ) : (
                <>
                  <motion.button
                    type="button"
                    data-tour="onboarding.defer-tour"
                    whileHover={{ scale: 1.02, y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() => void deferModuleTour()}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground cursor-pointer"
                  >
                    <Clock className="h-3.5 w-3.5" />
                    <span>{isModuleCompleted ? "Fechar" : "Fazer mais tarde"}</span>
                  </motion.button>

                  {isModuleInProgress && (
                    <SystemTooltip content="Reiniciar este módulo da etapa 1 (mantém etapas já salvas)">
                      <motion.button
                        type="button"
                        whileHover={{ scale: 1.05 }}
                        whileTap={{ scale: 0.95 }}
                        aria-label="Reiniciar este módulo da etapa 1"
                        onClick={() =>
                          void startModuleTour(activeModuleChapter?.id, { restart: true })
                        }
                        className="flex items-center justify-center rounded-xl border border-border bg-card p-2.5 text-muted-foreground transition hover:bg-muted hover:text-foreground cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </motion.button>
                    </SystemTooltip>
                  )}

                  <motion.button
                    type="button"
                    data-tour="onboarding.start-tour"
                    whileHover={{ scale: 1.03, y: -1 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={() =>
                      void startModuleTour(activeModuleChapter?.id, {
                        restart: isModuleCompleted,
                      })
                    }
                    className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground shadow-soft transition hover:opacity-95 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>
                      {isModuleCompleted
                        ? "Rever módulo"
                        : isModuleInProgress
                          ? `Continuar (${nextStepNumber}/${totalSteps})`
                          : "Fazer agora"}
                    </span>
                  </motion.button>
                </>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
