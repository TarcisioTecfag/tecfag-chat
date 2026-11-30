import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { CheckCircle2, Sparkles } from "lucide-react";
import { useChat } from "@/hooks/useChatState";
import { useOptionalOnboarding } from "@/hooks/useOnboarding";
import { getAiPersona } from "@/lib/ai-persona";
import { AiAvatar } from "@/components/ui/AiAvatar";
import {
  isPersonalPendingQueueEnabled,
  PENDING_QUEUE_ANNOUNCEMENT_KEY,
} from "@/lib/chat-pending-queue";
import { placeTourCard } from "@/lib/onboarding/spotlight-layout";

interface FilaFeatureWizardSpotlightProps {
  embedded?: boolean;
  canSeeFilaTab: boolean;
}

interface TargetRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Pop-up wizard pós-deploy: na primeira abertura do módulo Chat por cada usuário
 * da Tecfag com acesso à aba Fila, o Fagner foca (spotlight) direto na aba Fila,
 * explica rapidamente a nova função e persiste a confirmação no banco por operador.
 */
export function FilaFeatureWizardSpotlight({
  embedded = false,
  canSeeFilaTab,
}: FilaFeatureWizardSpotlightProps) {
  const {
    tenant,
    isAuthenticated,
    isRestoringSession,
    currentOperatorId,
    activeView,
    chatListReady,
    seenFeatureAnnouncements,
    ackFeatureAnnouncement,
  } = useChat();
  const onboarding = useOptionalOnboarding();

  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const [cardHeight, setCardHeight] = useState(240);
  const [submitting, setSubmitting] = useState(false);
  const [viewport, setViewport] = useState({
    width: typeof window === "undefined" ? 1280 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight,
  });
  const cardRef = useRef<HTMLDivElement | null>(null);

  const alreadySeen = Boolean(seenFeatureAnnouncements?.[PENDING_QUEUE_ANNOUNCEMENT_KEY]);
  const onboardingBusy = Boolean(
    onboarding?.isRunnerActive || onboarding?.isWelcomeOpen || onboarding?.isCompletionOpen,
  );

  const shouldShow = Boolean(
    !embedded &&
    isAuthenticated &&
    !isRestoringSession &&
    currentOperatorId &&
    chatListReady &&
    activeView === "chat" &&
    canSeeFilaTab &&
    isPersonalPendingQueueEnabled(tenant) &&
    !alreadySeen &&
    !onboardingBusy,
  );

  useEffect(() => {
    if (!shouldShow || typeof window === "undefined") {
      setTargetRect(null);
      return;
    }

    const measure = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      const el = document.querySelector<HTMLElement>('[data-tour="chat.queue-waiting"]');
      if (!el) {
        setTargetRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        setTargetRect(null);
        return;
      }
      setTargetRect({
        top: r.top,
        left: r.left,
        width: r.width,
        height: r.height,
      });
    };

    const rafId = window.requestAnimationFrame(measure);
    const timer = window.setTimeout(measure, 180);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [shouldShow]);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) setCardHeight(h);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shouldShow]);

  if (typeof document === "undefined" || !shouldShow || !targetRect) return null;

  const persona = getAiPersona(tenant);
  const pad = 7;
  const box = {
    top: Math.max(4, targetRect.top - pad),
    left: Math.max(4, targetRect.left - pad),
    width: targetRect.width + pad * 2,
    height: targetRect.height + pad * 2,
  };
  const cardWidth = Math.min(340, Math.max(260, viewport.width - 24));
  const placement = placeTourCard(box, viewport, { width: cardWidth, height: cardHeight });

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await ackFeatureAnnouncement(PENDING_QUEUE_ANNOUNCEMENT_KEY);
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      <motion.div
        key="fila-feature-wizard"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        className="fixed inset-0 z-[10070]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fila-wizard-title"
      >
        {/* Recorte spotlight destacando exclusivamente a aba Fila */}
        <div
          className="fixed rounded-xl pointer-events-none transition-all duration-200"
          style={{
            top: box.top,
            left: box.left,
            width: box.width,
            height: box.height,
            boxShadow: "0 0 0 9999px rgba(9, 9, 11, 0.68)",
          }}
        >
          <span className="absolute -inset-1 rounded-xl border-2 border-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.25)] animate-pulse" />
        </div>

        {/* Camada invisível bloqueando cliques acidentais fora até clicar Ok */}
        <div className="fixed inset-0" aria-hidden="true" />

        {/* Card enxuto do Fagner */}
        <motion.div
          ref={cardRef}
          initial={{ opacity: 0, y: 10, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.96 }}
          transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
          style={{
            position: "fixed",
            top: placement.top,
            left: placement.left,
            width: placement.width,
          }}
          className="rounded-2xl border border-border bg-card p-4 text-foreground shadow-2xl"
        >
          <div className="flex items-start gap-3">
            <div className="relative shrink-0">
              <AiAvatar
                tenantId={tenant ?? undefined}
                className="h-10 w-10 rounded-full border-2 border-primary/40 shadow-xs"
              />
              <span className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full bg-primary text-primary-foreground border border-card">
                <Sparkles className="h-2.5 w-2.5" />
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="rounded-md bg-primary/12 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-primary">
                  Novidade · {persona.name}
                </span>
              </div>
              <h3
                id="fila-wizard-title"
                className="mt-1 text-sm font-bold leading-snug text-foreground"
              >
                A função da aba Fila mudou!
              </h3>
            </div>
          </div>

          <div className="mt-3 space-y-2 text-xs leading-relaxed text-muted-foreground">
            <p>
              Agora a <strong className="text-foreground">Fila</strong> é um filtro rápido das suas
              pendências — sem tirar nenhum atendimento da aba{" "}
              <strong className="text-foreground">Meus</strong>.
            </p>
            <p>
              Aqui aparecem apenas{" "}
              <strong className="text-foreground">leads que você ainda não respondeu</strong> e{" "}
              <strong className="text-foreground">
                leads transferidos que ainda não receberam a 1ª mensagem
              </strong>
              , com o contador sempre atualizado.
            </p>
            <p>
              Assim que você responder ao cliente, ele sai automaticamente da{" "}
              <strong className="text-foreground">Fila</strong>.
            </p>
          </div>

          <div className="mt-4 flex justify-end">
            <button
              type="button"
              autoFocus
              disabled={submitting}
              onClick={() => void handleConfirm()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground shadow-soft hover:opacity-90 transition cursor-pointer disabled:opacity-60"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Ok, entendi</span>
            </button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>,
    document.body,
  );
}
