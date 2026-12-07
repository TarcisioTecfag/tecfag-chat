import { useCallback, useEffect, useState } from "react";
import type { Message } from "@/lib/mockData";

const base = import.meta.env.VITE_BACKEND_URL || "";
export type WhatsappConnection = {
  id: string;
  name: string;
  provider: "meta" | "baileys";
  corporate: boolean;
  ownerOperatorId?: string;
  phone?: string | null;
  status: string;
  enabled: boolean;
  capturePolicy?: "selected" | "all";
  error?: string | null;
  canSend?: boolean;
  canPair?: boolean;
  groupAccess?: Array<{ groupId: string; canRead: boolean; canSend: boolean }>;
};
type ConnectionState = {
  loaded: boolean;
  canUseNumberPicker: boolean;
  canSwitchDuringAttendance: boolean;
  hasOwnBaileysConnection: boolean;
  hasDisconnectedPersonalBaileys: boolean;
  dedicatedRoutingEnabled: boolean;
  isDedicatedBaileysUser: boolean;
  dedicatedConnectionId: string | null;
  enabled: boolean;
  canManage: boolean;
  encryptionReady: boolean;
  connections: WhatsappConnection[];
  accessGroups: Array<{ id: string; name: string }>;
};
const empty: ConnectionState = {
  loaded: false,
  canUseNumberPicker: false,
  canSwitchDuringAttendance: false,
  hasOwnBaileysConnection: false,
  hasDisconnectedPersonalBaileys: false,
  dedicatedRoutingEnabled: false,
  isDedicatedBaileysUser: false,
  dedicatedConnectionId: null,
  enabled: false,
  canManage: false,
  encryptionReady: false,
  connections: [],
  accessGroups: [],
};
const connectionsCacheByTenant = new Map<string, ConnectionState>();
const connectionsListenersByTenant = new Map<string, Set<(next: ConnectionState) => void>>();
const inFlightRefreshByTenant = new Map<string, Promise<ConnectionState>>();

function publishTenantConnections(tenantId: string, next: ConnectionState) {
  connectionsCacheByTenant.set(tenantId, next);
  const listeners = connectionsListenersByTenant.get(tenantId);
  if (listeners) {
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // Ignore subscriber errors during state broadcast
      }
    }
  }
}

export function clearWhatsappConnectionsCache() {
  connectionsCacheByTenant.clear();
  inFlightRefreshByTenant.clear();
}

export function useWhatsappConnections(tenantId: string) {
  const [state, setState] = useState<ConnectionState>(() =>
    tenantId ? connectionsCacheByTenant.get(tenantId) || empty : empty,
  );
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      if (!tenantId) {
        setState(empty);
        return;
      }
      let pending = inFlightRefreshByTenant.get(tenantId);
      if (!pending) {
        pending = (async () => {
          const response = await fetch(`${base}/api/whatsapp/connections`, {
            credentials: "include",
          });
          if (!response.ok) {
            const next: ConnectionState = { ...empty, loaded: true };
            publishTenantConnections(tenantId, next);
            return next;
          }
          const data = await response.json();
          const next: ConnectionState = { ...empty, ...data, loaded: true };
          publishTenantConnections(tenantId, next);
          return next;
        })().finally(() => {
          if (inFlightRefreshByTenant.get(tenantId) === pending) {
            inFlightRefreshByTenant.delete(tenantId);
          }
        });
        inFlightRefreshByTenant.set(tenantId, pending);
      }
      const next = await pending;
      if (!signal?.aborted) setState(next);
    },
    [tenantId],
  );
  useEffect(() => {
    if (!tenantId) {
      setState(empty);
      return;
    }
    let listeners = connectionsListenersByTenant.get(tenantId);
    if (!listeners) {
      listeners = new Set();
      connectionsListenersByTenant.set(tenantId, listeners);
    }
    listeners.add(setState);

    const controller = new AbortController();
    setState(connectionsCacheByTenant.get(tenantId) || empty);
    void refresh(controller.signal).catch(() => {});

    const onExternalRefresh = () => {
      if (document.visibilityState !== "hidden") {
        void refresh(controller.signal).catch(() => {});
      }
    };
    window.addEventListener("whatsapp:connections-changed", onExternalRefresh);
    window.addEventListener("chat:reconnected", onExternalRefresh);

    return () => {
      controller.abort();
      window.removeEventListener("whatsapp:connections-changed", onExternalRefresh);
      window.removeEventListener("chat:reconnected", onExternalRefresh);
      const currentListeners = connectionsListenersByTenant.get(tenantId);
      if (currentListeners) {
        currentListeners.delete(setState);
        if (currentListeners.size === 0) {
          connectionsListenersByTenant.delete(tenantId);
        }
      }
    };
  }, [refresh, tenantId]);
  return { ...state, refresh };
}

export async function whatsappConnectionAction(body: Record<string, unknown>) {
  const response = await fetch(`${base}/api/whatsapp/connections`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Não foi possível realizar a ação.");
  return data;
}

export function useContactWhatsappHistory(
  tenantId: string,
  conversationId: string | undefined,
  enabled: boolean,
) {
  const [state, setState] = useState<{
    scope: string;
    messages: Message[];
    cursor: string | null;
    error: string;
  }>({ scope: "", messages: [], cursor: null, error: "" });
  const [loading, setLoading] = useState(false);
  const scope = `${tenantId}:${conversationId}`;
  const load = useCallback(
    async (before?: string, signal?: AbortSignal) => {
      if (!enabled || !conversationId) return;
      setLoading(true);
      try {
        const query = new URLSearchParams({ conversationId });
        if (before) query.set("before", before);
        const response = await fetch(`${base}/api/whatsapp/contact-history?${query}`, {
          credentials: "include",
          signal,
        });
        if (!response.ok) throw new Error("Não foi possível atualizar o histórico autorizado.");
        const data = await response.json();
        if (signal?.aborted) return;
        setState((current) => {
          const visible = new Set<string>(data.visibleConversationIds);
          const previous =
            current.scope === scope
              ? current.messages.filter((m) => m.conversationId && visible.has(m.conversationId))
              : [];
          const byId = new Map(previous.map((m) => [m.id, m]));
          for (const message of data.messages) byId.set(message.id, message);
          return {
            scope,
            messages: [...byId.values()].sort(
              (a, b) =>
                (a.sentAtISO || "").localeCompare(b.sentAtISO || "") || a.id.localeCompare(b.id),
            ),
            cursor:
              before || current.scope !== scope || !current.cursor
                ? data.nextCursor
                : current.cursor,
            error: "",
          };
        });
      } catch (error) {
        if (!signal?.aborted)
          setState({
            scope,
            messages: [],
            cursor: null,
            error: error instanceof Error ? error.message : "Histórico indisponível.",
          });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [enabled, conversationId, scope],
  );
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== "hidden") void load(undefined, controller.signal);
    };
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    window.addEventListener("chat:reconnected", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("chat:reconnected", refresh);
    };
  }, [load, enabled]);
  return {
    messages: enabled && state.scope === scope ? state.messages : [],
    error: state.scope === scope ? state.error : "",
    hasMore: state.scope === scope && !!state.cursor,
    loading,
    loadMore: () => load(state.cursor || undefined),
  };
}
