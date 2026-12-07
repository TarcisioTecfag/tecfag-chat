import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { AlertTriangle, Check, Loader2, QrCode, RefreshCw, Smartphone, X } from "lucide-react";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { useWhatsappConnections, whatsappConnectionAction } from "@/hooks/useWhatsappConnections";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SystemTooltip } from "@/components/ui/tooltip";

const base = import.meta.env.VITE_BACKEND_URL || "";

export function WhatsappNumberPicker({
  conversationId,
  version,
  connectionId,
  onPrepared,
  onChoosing,
  compact = false,
}: {
  conversationId: string;
  version: number;
  connectionId?: string | null;
  onPrepared: (id: string, queueState: string, operatorId?: string | null) => Promise<void>;
  onChoosing?: (choosing: boolean) => void;
  compact?: boolean;
}) {
  const { tenant, sessionRole, currentOperatorId } = useChat();
  const {
    enabled,
    connections,
    refresh,
    canUseNumberPicker,
    canSwitchDuringAttendance,
    isDedicatedBaileysUser,
  } = useWhatsappConnections(tenant);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(connectionId || "corporate");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pairingId, setPairingId] = useState<string | null>(null);
  const [qr, setQr] = useState("");
  const [pairError, setPairError] = useState("");
  const [startingPair, setStartingPair] = useState(false);

  useEffect(() => () => onChoosing?.(false), [onChoosing]);

  useEffect(() => {
    if (!open) {
      setPairingId(null);
      setQr("");
      setPairError("");
      return;
    }
  }, [open]);

  useEffect(() => {
    if (!pairingId) return;
    const controller = new AbortController();
    let working = false;
    setQr("");
    setPairError("");
    const poll = async () => {
      if (working) return;
      working = true;
      try {
        const response = await fetch(
          `${base}/api/whatsapp/connections?id=${encodeURIComponent(pairingId)}`,
          { credentials: "include", signal: controller.signal },
        );
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Conexão indisponível.");
        const image = data.qr ? await QRCode.toDataURL(data.qr, { width: 220, margin: 2 }) : "";
        if (controller.signal.aborted) return;
        setQr(image);
        setPairError(data.error || "");
        if (data.status === "connected") {
          setPairingId(null);
          setQr("");
          setPairError("");
          toast.success("WhatsApp reconectado com sucesso.");
          await refresh();
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setQr("");
          setPairError(cause instanceof Error ? cause.message : "Falha ao consultar QR Code.");
        }
      } finally {
        working = false;
      }
    };
    void poll();
    const timer = window.setInterval(poll, 2_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [pairingId, refresh]);

  const available = connections.filter(
    (row) =>
      row.enabled &&
      row.canSend === true &&
      row.status === "connected" &&
      !(isDedicatedBaileysUser && row.corporate),
  );
  const personalConnections = connections.filter(
    (row) => !row.corporate && row.enabled && row.canSend === true,
  );
  const ownDisconnectedPersonal = personalConnections.filter(
    (row) =>
      row.status !== "connected" &&
      (sessionRole !== "admin" || row.ownerOperatorId === currentOperatorId),
  );
  const hasConnectedPersonalBaileys = personalConnections.some(
    (row) => row.status === "connected",
  );
  const hasDisconnectedPersonalBaileys = ownDisconnectedPersonal.length > 0;
  const showDisconnectedBadge =
    sessionRole !== "admin" && hasDisconnectedPersonalBaileys && !hasConnectedPersonalBaileys;

  const allowedToSeePicker =
    sessionRole === "admin" ||
    (isDedicatedBaileysUser
      ? available.length > 1 || hasDisconnectedPersonalBaileys
      : canUseNumberPicker || hasConnectedPersonalBaileys || hasDisconnectedPersonalBaileys);
  if (!enabled || !allowedToSeePicker) return null;

  const current = connections.find((row) => row.id === (connectionId || "corporate"));
  const pairingConnection = pairingId
    ? connections.find((row) => row.id === pairingId) || null
    : null;

  const triggerRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh();
    } catch {
      toast.error("Não foi possível atualizar os números.");
    } finally {
      setRefreshing(false);
    }
  };

  const startReconnect = async (targetId: string, resetAuth = false) => {
    setStartingPair(true);
    setPairError("");
    try {
      await whatsappConnectionAction({
        action: "connect",
        connectionId: targetId,
        ...(resetAuth ? { resetAuth: true } : {}),
      });
      setPairingId(targetId);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "Não foi possível iniciar o pareamento.";
      setPairError(msg);
      toast.error(msg);
    } finally {
      setStartingPair(false);
    }
  };

  const chooseOpen = (value: boolean) => {
    if (busy) return;
    setSelected(connectionId || "corporate");
    setOpen(value);
    onChoosing?.(value);
    if (value) void triggerRefresh();
  };

  const tooltipText = showDisconnectedBadge
    ? `WhatsApp desconectado (${ownDisconnectedPersonal[0]?.name || "pessoal"}) · Clique para reconectar`
    : `Escolher número de WhatsApp${current ? ` · ${current.name}` : ""}`;

  return (
    <Popover open={open} onOpenChange={chooseOpen}>
      <SystemTooltip content={tooltipText}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-tour="chat.sender"
            aria-label={
              showDisconnectedBadge
                ? "WhatsApp pessoal desconectado — abrir opções"
                : "Escolher número de WhatsApp"
            }
            className={
              compact
                ? `relative rounded-lg p-1.5 transition-colors cursor-pointer ${
                    showDisconnectedBadge
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`
                : `relative grid h-8 w-8 md:h-9 md:w-9 place-items-center rounded-xl border transition cursor-pointer ${
                    showDisconnectedBadge
                      ? "border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20"
                      : "border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted"
                  }`
            }
          >
            <Smartphone className="h-4 w-4" />
            {showDisconnectedBadge && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-card animate-pulse"
              />
            )}
          </button>
        </PopoverTrigger>
      </SystemTooltip>
      <PopoverContent
        align="end"
        className="w-[320px] max-w-[calc(100vw-24px)] space-y-3 rounded-xl p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-bold">Número para este atendimento</h4>
          <SystemTooltip content="Verificar status dos números agora">
            <button
              type="button"
              aria-label="Atualizar status dos números"
              disabled={refreshing || busy}
              onClick={() => void triggerRefresh()}
              className="grid h-7 w-7 place-items-center rounded-lg border border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-primary" : ""}`} />
            </button>
          </SystemTooltip>
        </div>

        {ownDisconnectedPersonal.length > 0 && (
          <div
            role="alert"
            className="space-y-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-950 dark:text-amber-100"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 space-y-1">
                <p className="font-bold leading-snug">
                  Seu WhatsApp pessoal está desconectado
                </p>
                {ownDisconnectedPersonal.map((row) => (
                  <div key={row.id} className="space-y-1.5 pt-1">
                    <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                      <span className="font-semibold">{row.name}</span>
                      {row.phone ? ` (${row.phone})` : ""}
                      {" — "}
                      {row.error ||
                        "Sessão desconectada no aparelho. Abra o WhatsApp no celular e leia o QR Code novamente para alternar entre números."}
                    </p>
                    {row.canPair && pairingId !== row.id && (
                      <button
                        type="button"
                        disabled={startingPair || busy}
                        onClick={() => void startReconnect(row.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700 transition cursor-pointer disabled:opacity-50"
                      >
                        {startingPair ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <QrCode className="h-3.5 w-3.5" />
                        )}
                        <span>Reconectar / Ler QR</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {pairingId && (
          <div className="space-y-2.5 rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-bold text-primary">
                <QrCode className="h-3.5 w-3.5" />
                <span>QR Code · {pairingConnection?.name || "WhatsApp"}</span>
              </span>
              <SystemTooltip content="Fechar QR Code">
                <button
                  type="button"
                  aria-label="Fechar QR Code"
                  onClick={() => {
                    setPairingId(null);
                    setQr("");
                    setPairError("");
                  }}
                  className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </SystemTooltip>
            </div>
            {qr ? (
              <div className="flex flex-col items-center gap-2">
                <div className="rounded-xl bg-white p-2.5 shadow-xs border border-border/50">
                  <img
                    src={qr}
                    alt="QR Code para reconectar seu WhatsApp"
                    width={184}
                    height={184}
                    className="rounded-md object-contain"
                  />
                </div>
                <p className="text-center text-[11px] text-muted-foreground leading-relaxed">
                  No celular, abra <strong>WhatsApp → Aparelhos conectados → Conectar um aparelho</strong> e aponte a câmera.
                </p>
              </div>
            ) : pairError ? (
              <div className="space-y-2">
                <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                  {pairError}
                </p>
                <button
                  type="button"
                  disabled={startingPair}
                  onClick={() => void startReconnect(pairingId, true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                >
                  {startingPair ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Gerar novo QR Code</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-4 text-center gap-2">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <p className="text-[11px] text-muted-foreground">Gerando QR Code…</p>
              </div>
            )}
          </div>
        )}

        <div role="radiogroup" aria-label="Números disponíveis" className="space-y-1">
          {available.map((row) => (
            <button
              type="button"
              role="radio"
              aria-checked={selected === row.id}
              key={row.id}
              disabled={busy}
              onClick={() => setSelected(row.id)}
              className={`flex w-full items-center justify-between gap-2 rounded-lg border p-2.5 text-left text-xs cursor-pointer ${selected === row.id ? "border-primary bg-primary/10" : "border-border hover:bg-muted"}`}
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold">{row.name}</span>
                <span className="block truncate text-muted-foreground">
                  {row.phone || (row.corporate ? "Número da empresa" : "Número da equipe")}
                </span>
              </span>
              {selected === row.id && <Check className="h-4 w-4 shrink-0 text-primary" />}
            </button>
          ))}
        </div>
        {!available.length && !ownDisconnectedPersonal.length && (
          <p className="text-xs text-muted-foreground">
            Nenhum número conectado disponível para o seu acesso.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {sessionRole === "admin"
            ? "Como administrador, você pode escolher outro número a qualquer momento. Cada número mantém seu próprio atendimento e responsável."
            : showDisconnectedBadge
              ? "Assim que seu WhatsApp pessoal reconectar, você poderá alternar livremente entre ele e o número da empresa."
              : canSwitchDuringAttendance
                ? "Escolha por qual número conectado deseja falar com este contato. Cada número mantém seu próprio atendimento sincronizado."
                : "Salve a escolha e depois capture o atendimento. Para trocar durante um atendimento, finalize-o primeiro."}
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => chooseOpen(false)}
            className="rounded-lg border border-border px-3 py-2 text-xs cursor-pointer"
          >
            {showDisconnectedBadge ? "Fechar" : "Cancelar"}
          </button>
          {!showDisconnectedBadge && (
            <button
              type="button"
              disabled={busy || !available.some((row) => row.id === selected)}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-primary-foreground disabled:opacity-50 cursor-pointer"
              onClick={async () => {
                setBusy(true);
                try {
                  const result = await whatsappConnectionAction({
                    action: "prepare",
                    sourceConversationId: conversationId,
                    expectedVersion: version,
                    connectionId: selected,
                  });
                  await onPrepared(result.conversationId, result.queueState, result.operatorId);
                  setOpen(false);
                  onChoosing?.(false);
                  toast.success(
                    result.queueState === "meus"
                      ? "Conversa do número selecionado aberta."
                      : "Número salvo. Capture o atendimento para iniciar.",
                  );
                } catch (cause) {
                  toast.error(
                    cause instanceof Error ? cause.message : "Não foi possível salvar o número.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Salvar
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
