import { useEffect, useRef } from "react";

export interface ParsedSingleMetric {
  prefix: string;
  suffix: string;
  target: number;
  decimals: number;
  decimalSeparator: "," | ".";
  useThousandsDot: boolean;
}

/**
 * Faz o parse seguro apenas de métricas numéricas únicas (ex.: "R$ 597.101", "R$ 4,00M", "71%", "15,7%", "-7", "210").
 * Strings compostas como datas ("10/12/2026"), razões ("4/8"), durações ("12h 30m") ou placeholders ("—", "–")
 * retornam `null` e são exibidas estaticamente sem risco de distorção.
 */
export function parseSingleAnimatedMetric(raw: string): ParsedSingleMetric | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "-" || trimmed === "–" || trimmed === "—") {
    return null;
  }

  const numberMatches = trimmed.match(/-?\d+(?:[.,]\d+)*/g);
  if (!numberMatches || numberMatches.length !== 1) {
    return null;
  }

  const token = numberMatches[0];
  const idx = trimmed.indexOf(token);
  if (idx < 0) return null;

  const prefix = trimmed.slice(0, idx);
  const suffix = trimmed.slice(idx + token.length);

  const isNegative = token.startsWith("-");
  const unsigned = isNegative ? token.slice(1) : token;

  let normalized = unsigned;
  let decimals = 0;
  let decimalSeparator: "," | "." = ",";
  let useThousandsDot = false;

  if (unsigned.includes(",") && unsigned.includes(".")) {
    const parts = unsigned.split(",");
    if (parts.length !== 2) return null;
    useThousandsDot = true;
    decimalSeparator = ",";
    decimals = parts[1].length;
    normalized = parts[0].replace(/\./g, "") + "." + parts[1];
  } else if (unsigned.includes(",")) {
    const parts = unsigned.split(",");
    if (parts.length !== 2) return null;
    decimalSeparator = ",";
    decimals = parts[1].length;
    normalized = parts[0] + "." + parts[1];
  } else if (unsigned.includes(".")) {
    const parts = unsigned.split(".");
    const isThousandsOnly = parts.slice(1).every((p) => p.length === 3);
    if (isThousandsOnly) {
      useThousandsDot = true;
      decimals = 0;
      normalized = unsigned.replace(/\./g, "");
    } else if (parts.length === 2) {
      decimalSeparator = ".";
      decimals = parts[1].length;
      normalized = unsigned;
    } else {
      return null;
    }
  }

  const numeric = Number(normalized) * (isNegative ? -1 : 1);
  if (!Number.isFinite(numeric)) return null;

  return {
    prefix,
    suffix,
    target: numeric,
    decimals,
    decimalSeparator,
    useThousandsDot,
  };
}

export function formatInterpolatedMetric(current: number, spec: ParsedSingleMetric): string {
  const sign = current < 0 ? "-" : "";
  const abs = Math.abs(current);
  const fixed = abs.toFixed(spec.decimals);
  const [intPartRaw, decPart] = fixed.split(".");

  const intPart = spec.useThousandsDot
    ? intPartRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
    : intPartRaw;

  const numberText =
    spec.decimals > 0 && decPart !== undefined
      ? `${sign}${intPart}${spec.decimalSeparator}${decPart}`
      : `${sign}${intPart}`;

  return `${spec.prefix}${numberText}${spec.suffix}`;
}

/**
 * Fecha modais customizados ao pressionar `Escape` sem interferir em composições IME.
 */
export function useEscapeToClose(enabled: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled]);
}
