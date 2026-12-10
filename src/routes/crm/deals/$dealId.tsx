import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Suspense, useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { DealDetailPageSkeleton } from "@/components/ui/SystemSkeletons";
import { useChat } from "@/hooks/useChatState";
import { Login } from "@/components/chat/Login";
import { fetchPipelinesCached, getCachedPipelinesSync } from "@/lib/crm/deal-prefetch";
import { lazyWithRetry } from "@/lib/lazy-retry";

const DealDetailModal = lazyWithRetry(
  () => import("@/components/crm/DealDetailModal"),
  "DealDetailModal",
);

const DEAL_ROUTE_TABS = new Set([
  "history",
  "tasks",
  "conversations",
  "evidence",
  "deals",
  "freight",
  "products",
  "files",
  "questionnaires",
  "emails",
]);

export type DealRouteFrom = "chat" | "crm" | "valentina" | "tasks" | "contacts";

export interface DealRouteSearch {
  from?: DealRouteFrom;
  tab?: string;
}

export const Route = createFileRoute("/crm/deals/$dealId")({
  validateSearch: (search: Record<string, unknown>): DealRouteSearch => {
    const from: DealRouteFrom =
      search.from === "chat"
        ? "chat"
        : search.from === "valentina"
          ? "valentina"
          : search.from === "tasks"
            ? "tasks"
            : search.from === "contacts"
              ? "contacts"
              : "crm";
    const tab =
      typeof search.tab === "string" && DEAL_ROUTE_TABS.has(search.tab)
        ? search.tab
        : undefined;
    return tab ? { from, tab } : { from };
  },
  component: DealPage,
});

function DealPage() {
  const { dealId } = Route.useParams();
  const { from, tab } = Route.useSearch();
  const navigate = useNavigate();
  const {
    tenant,
    isAuthenticated,
    operators: globalOperators,
    refreshConversations,
    setActiveView,
    setSelectedChatId,
    activeChat,
  } = useChat();
  const [sessionChecked, setSessionChecked] = useState(() => Boolean(isAuthenticated));
  const [authorized, setAuthorized] = useState(() => Boolean(isAuthenticated));
  const [pipelines, setPipelines] = useState<
    Array<{ id: string; stages: Array<{ id: string; name: string; orderIndex: number }> }>
  >(() => getCachedPipelinesSync() || []);
  const [operators, setOperators] = useState<Array<{ id: string; name: string; avatar?: string | null }>>(
    () => (Array.isArray(globalOperators) && globalOperators.length > 0 ? globalOperators : []),
  );

  useEffect(() => {
    if (isAuthenticated) {
      setAuthorized(true);
      setSessionChecked(true);
      return;
    }
    let active = true;
    fetch("/api/auth/session", { credentials: "include" })
      .then((response) => {
        if (!response.ok) throw new Error("Sessão inválida");
        return response.json();
      })
      .then(() => {
        if (active) setAuthorized(true);
      })
      .catch(() => {
        if (active) setAuthorized(false);
      })
      .finally(() => {
        if (active) setSessionChecked(true);
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated]);

  useEffect(() => {
    if (!authorized && !isAuthenticated) return;
    fetchPipelinesCached()
      .then((cachedList) => {
        if (Array.isArray(cachedList)) setPipelines(cachedList);
      })
      .catch(() => {});

    if (Array.isArray(globalOperators) && globalOperators.length > 0) {
      setOperators(globalOperators);
    } else {
      fetch("/api/operators")
        .then((response) => (response.ok ? response.json() : { operators: [] }))
        .then((operatorData) => {
          setOperators(Array.isArray(operatorData) ? operatorData : operatorData.operators || []);
        })
        .catch(() => {});
    }
  }, [authorized, isAuthenticated, globalOperators]);

  const operatorsMap = useMemo(
    () => new Map(operators.map((operator) => [operator.id, operator.name])),
    [operators],
  );
  const stages = pipelines.flatMap((pipeline) => pipeline.stages || []);
  const themeStyles = (
    tenant === "tecfag"
      ? { "--primary": "#df3d3d", "--primary-soft": "rgba(223, 61, 61, 0.15)" }
      : { "--primary": "#2dc4a0", "--primary-soft": "rgba(45, 196, 160, 0.15)" }
  ) as CSSProperties;

  const backPath =
    from === "chat"
      ? "/chat"
      : from === "valentina"
        ? "/ia/rodizio"
        : from === "tasks"
          ? "/tarefas/mes"
          : from === "contacts"
            ? "/clientes/empresas"
            : "/negociacoes/quadro";

  const goBack = () => {
    const targetView =
      from === "chat"
        ? "chat"
        : from === "valentina"
          ? "valentina"
          : from === "tasks"
            ? "tasks"
            : from === "contacts"
              ? "contacts"
              : "crm";
    setActiveView(targetView);
    navigate({ to: backPath as any });
  };

  const openConversation = async (conversationId: string) => {
    await refreshConversations(conversationId);
    setSelectedChatId(conversationId);
    setActiveView("chat");
    navigate({ to: "/chat/$chatKey", params: { chatKey: conversationId } });
  };

  if (!sessionChecked && !isAuthenticated) {
    return (
      <div className="fixed inset-0 flex h-full w-full flex-col bg-background">
        <DealDetailPageSkeleton />
      </div>
    );
  }

  if (!authorized && !isAuthenticated) return <Login />;

  return (
    <main
      className="crm-deal-route fixed inset-0 h-full w-full overflow-hidden bg-background"
      style={{
        ...themeStyles,
        paddingTop: "var(--safe-top, env(safe-area-inset-top, 0px))",
        paddingBottom: "var(--safe-bottom, env(safe-area-inset-bottom, 0px))",
      }}
    >
      <Suspense
        fallback={
          <div className="fixed inset-0 flex h-full w-full items-center justify-center bg-background">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
          </div>
        }
      >
        <DealDetailModal
          isOpen
          dealId={dealId}
          initialTab={tab as any}
          backHref={backPath}
          preferredContactId={from === "chat" ? activeChat?.contactId : undefined}
          onClose={goBack}
          onDealUpdated={() => {}}
          onOpenConversation={openConversation}
          onOpenDeal={(targetDealId: string) => {
            if (!targetDealId || targetDealId === dealId) return;
            navigate({
              to: "/crm/deals/$dealId",
              params: { dealId: targetDealId },
              search: { from },
            });
          }}
          pipelineStages={stages}
          operatorsMap={operatorsMap}
          operators={operators}
          backLabel={
            from === "chat"
              ? "Voltar ao atendimento"
              : from === "tasks"
                ? "Voltar às tarefas"
                : from === "contacts"
                  ? "Voltar a Clientes"
                  : "Voltar ao CRM"
          }
        />
      </Suspense>
    </main>
  );
}
