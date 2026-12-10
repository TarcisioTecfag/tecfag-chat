import React from "react";
import { motion, type HTMLMotionProps } from "framer-motion";
import { isOpenInNewTabModifier } from "@/lib/app-routes";

export interface AppNavLinkProps
  extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  onNavigate?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  disabled?: boolean;
  /** Impede propagação para containers pai clicáveis (ex.: botão dentro de um card clicável). */
  stopPropagation?: boolean;
  /** Sinaliza explicitamente que esta aba/link está ativo para auto-centralização horizontal no mobile. */
  isActive?: boolean;
}

/**
 * Centraliza horizontalmente uma aba ativa dentro do ancestral rolável horizontal mais próximo
 * sem provocar saltos verticais na página.
 */
export function scrollElementIntoHorizontalStrip(el: HTMLElement | null): void {
  if (!el || typeof window === "undefined") return;
  let parent = el.parentElement;
  let depth = 0;
  while (parent && depth < 4) {
    const overflowX = window.getComputedStyle(parent).overflowX;
    if (
      (overflowX === "auto" || overflowX === "scroll") &&
      parent.scrollWidth > parent.clientWidth + 4
    ) {
      const parentRect = parent.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const delta =
        elRect.left - parentRect.left - (parentRect.width / 2 - elRect.width / 2);
      if (Math.abs(delta) > 8) {
        parent.scrollTo({
          left: Math.max(0, parent.scrollLeft + delta),
          behavior: "smooth",
        });
      }
      return;
    }
    parent = parent.parentElement;
    depth += 1;
  }
}

function isHrefCurrentlyActive(href: string): boolean {
  if (typeof window === "undefined" || !href || !href.startsWith("/")) return false;
  try {
    const url = new URL(href, window.location.origin);
    if (url.pathname !== window.location.pathname) return false;
    if (url.search && url.search !== window.location.search) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Hook utilitário para barras de sub-abas baseadas em `<button>` (sem URL própria):
 * rola suavemente o item `[data-active-tab="true"]` ou `[aria-selected="true"]` para a área visível.
 */
export function useHorizontalActiveTabScroll<T extends HTMLElement = HTMLDivElement>(
  activeKey: string | number | boolean | null | undefined,
): React.RefObject<T | null> {
  const containerRef = React.useRef<T | null>(null);
  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(
      '[data-active-tab="true"], [aria-selected="true"], [aria-current="page"]',
    );
    if (activeEl) {
      scrollElementIntoHorizontalStrip(activeEl);
    }
  }, [activeKey]);
  return containerRef;
}

/**
 * Link semântico `<a href>` para abas, módulos e atalhos de navegação:
 * - Clique esquerdo simples: evita reload (`preventDefault`) e executa `onNavigate` em 0 ms (SPA).
 * - `Ctrl+Click` / `Cmd+Click` / botão do meio (scroll) / botão direito "Abrir em nova guia":
 *   deixa o navegador abrir a URL nativamente em uma nova guia sem substituir a atual.
 */
export const AppNavLink = React.forwardRef<HTMLAnchorElement, AppNavLinkProps>(
  function AppNavLink(
    {
      href,
      onNavigate,
      onClick,
      onAuxClick,
      onMouseDown,
      disabled = false,
      draggable = false,
      stopPropagation = false,
      isActive,
      ...rest
    },
    ref,
  ) {
    const innerRef = React.useRef<HTMLAnchorElement | null>(null);
    const setRefs = React.useCallback(
      (node: HTMLAnchorElement | null) => {
        innerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) (ref as React.MutableRefObject<HTMLAnchorElement | null>).current = node;
      },
      [ref],
    );

    const resolvedActive =
      isActive ??
      (rest["aria-current"] === "page" || isHrefCurrentlyActive(href));

    React.useEffect(() => {
      if (!resolvedActive || !innerRef.current) return;
      const frame = window.requestAnimationFrame(() => {
        scrollElementIntoHorizontalStrip(innerRef.current);
      });
      return () => window.cancelAnimationFrame(frame);
    }, [resolvedActive, href, rest.className]);
    const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation) {
        event.stopPropagation();
      }
      if (disabled) {
        event.preventDefault();
        return;
      }
      if (isOpenInNewTabModifier(event.nativeEvent)) {
        // Deixa o navegador abrir em nova guia/janela nativamente
        return;
      }
      event.preventDefault();
      onClick?.(event);
      if (!event.defaultPrevented || onNavigate) {
        onNavigate?.(event);
      }
    };

    const handleAuxClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation) {
        event.stopPropagation();
      }
      onAuxClick?.(event);
    };

    const handleMouseDown = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation && event.button === 1) {
        event.stopPropagation();
      }
      onMouseDown?.(event);
    };

    return (
      <a
        ref={setRefs}
        href={disabled ? undefined : href}
        draggable={draggable}
        aria-disabled={disabled || undefined}
        aria-current={resolvedActive ? "page" : rest["aria-current"]}
        tabIndex={disabled ? -1 : rest.tabIndex}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        onMouseDown={handleMouseDown}
        {...rest}
      />
    );
  },
);

export interface MotionAppNavLinkProps
  extends Omit<HTMLMotionProps<"a">, "href"> {
  href: string;
  onNavigate?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
  disabled?: boolean;
  stopPropagation?: boolean;
}

/**
 * Versão animada (`motion.a`) do `AppNavLink` para itens com animações Framer Motion (ex.: Sidebar).
 */
export const MotionAppNavLink = React.forwardRef<HTMLAnchorElement, MotionAppNavLinkProps>(
  function MotionAppNavLink(
    {
      href,
      onNavigate,
      onClick,
      onAuxClick,
      onMouseDown,
      disabled = false,
      draggable = false,
      stopPropagation = false,
      ...rest
    },
    ref,
  ) {
    const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation) {
        event.stopPropagation();
      }
      if (disabled) {
        event.preventDefault();
        return;
      }
      if (isOpenInNewTabModifier(event.nativeEvent)) {
        return;
      }
      event.preventDefault();
      onClick?.(event);
      onNavigate?.(event);
    };

    const handleAuxClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation) {
        event.stopPropagation();
      }
      onAuxClick?.(event);
    };

    const handleMouseDown = (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation && event.button === 1) {
        event.stopPropagation();
      }
      onMouseDown?.(event);
    };

    return (
      <motion.a
        ref={ref}
        href={disabled ? undefined : href}
        draggable={draggable}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : rest.tabIndex}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        onMouseDown={handleMouseDown}
        {...rest}
      />
    );
  },
);

const INTERACTIVE_DESCENDANT_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [role="menuitem"], [data-no-new-tab="true"]';

function isClickInsideNestedInteractive(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
): boolean {
  if (!(target instanceof Element) || !(currentTarget instanceof Element)) return false;
  const interactive = target.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return Boolean(interactive && interactive !== currentTarget && currentTarget.contains(interactive));
}

export function openHrefInNewTab(href: string): boolean {
  if (typeof window === "undefined" || !href) return false;
  window.open(href, "_blank", "noopener");
  return true;
}

/**
 * Trata clique com Ctrl/Cmd/Shift em containers complexos (ex.: cards do Kanban ou itens da lista de chat
 * que contêm botões internos e portanto não podem ser envolvidos por `<a>`).
 * Retorna `true` se abriu em nova guia (o caller deve dar `return` e não disparar a ação na guia atual).
 */
export function handleModifiedNewTabClick(
  event: React.MouseEvent<HTMLElement>,
  href: string | null | undefined,
): boolean {
  if (!href) return false;
  if (!(event.ctrlKey || event.metaKey || event.shiftKey)) return false;
  if (isClickInsideNestedInteractive(event.target, event.currentTarget)) return false;
  event.preventDefault();
  event.stopPropagation();
  return openHrefInNewTab(href);
}

/**
 * Handler para `onMouseDown` em containers complexos: impede o autoscroll nativo ao clicar com o scroll (botão do meio).
 */
export function handleMiddleClickMouseDown(
  event: React.MouseEvent<HTMLElement>,
  href: string | null | undefined,
): void {
  if (!href || event.button !== 1) return;
  if (isClickInsideNestedInteractive(event.target, event.currentTarget)) return;
  event.preventDefault();
}

/**
 * Handler para `onAuxClick` em containers complexos: abre a URL em nova guia ao clicar com o scroll (botão do meio).
 */
export function handleMiddleClickAuxOpen(
  event: React.MouseEvent<HTMLElement>,
  href: string | null | undefined,
): boolean {
  if (!href || event.button !== 1) return false;
  if (isClickInsideNestedInteractive(event.target, event.currentTarget)) return false;
  event.preventDefault();
  event.stopPropagation();
  return openHrefInNewTab(href);
}
