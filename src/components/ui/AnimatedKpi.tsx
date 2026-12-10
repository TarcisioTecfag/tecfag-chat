import React, { useEffect, useRef, useState } from "react";
import { formatInterpolatedMetric, parseSingleAnimatedMetric } from "@/lib/ui-motion";

export interface AnimatedKpiProps {
  value: string | number | null | undefined;
  className?: string;
  durationMs?: number;
  animateOnMount?: boolean;
}

export const AnimatedKpi = React.memo(function AnimatedKpi({
  value,
  className,
  durationMs = 380,
  animateOnMount = true,
}: AnimatedKpiProps) {
  const targetText = value === null || value === undefined ? "—" : String(value);
  const [display, setDisplay] = useState<string>(targetText);
  const prevNumericRef = useRef<number | null>(null);
  const prevTextRef = useRef<string>(targetText);
  const mountedRef = useRef<boolean>(false);

  useEffect(() => {
    const parsed = parseSingleAnimatedMetric(targetText);
    if (!parsed) {
      prevNumericRef.current = null;
      prevTextRef.current = targetText;
      setDisplay(targetText);
      mountedRef.current = true;
      return;
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (
      prefersReducedMotion ||
      typeof window === "undefined" ||
      typeof requestAnimationFrame !== "function"
    ) {
      prevNumericRef.current = parsed.target;
      prevTextRef.current = targetText;
      setDisplay(targetText);
      mountedRef.current = true;
      return;
    }

    const isFirstMount = !mountedRef.current;
    mountedRef.current = true;

    const fromValue = isFirstMount
      ? animateOnMount
        ? 0
        : parsed.target
      : (prevNumericRef.current ?? 0);

    prevNumericRef.current = parsed.target;

    if (fromValue === parsed.target && prevTextRef.current === targetText && !isFirstMount) {
      setDisplay(targetText);
      return;
    }
    prevTextRef.current = targetText;

    if (fromValue === parsed.target) {
      setDisplay(targetText);
      return;
    }

    let rafId = 0;
    const start = performance.now();
    const totalDuration = Math.max(160, durationMs);

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / totalDuration);
      if (progress >= 1) {
        setDisplay(targetText);
        return;
      }
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = fromValue + (parsed.target - fromValue) * eased;
      setDisplay(formatInterpolatedMetric(current, parsed));
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [targetText, durationMs, animateOnMount]);

  return (
    <span className={className ? `tabular-nums ${className}` : "tabular-nums"}>{display}</span>
  );
});
