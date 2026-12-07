import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { useChat } from "@/hooks/useChatState";
import { useWhatsappConnections, whatsappConnectionAction } from "@/hooks/useWhatsappConnections";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SystemTooltip } from "@/components/ui/tooltip";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Filter,
  Layers,
  Loader2,
  Plus,
  PowerOff,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  User,
  X,
} from "lucide-react";

const base = import.meta.env.VITE_BACKEND_URL || "";

const CAPTURE_POLICY_OPTIONS = [
  {
    value: "selected" as const,
    label: "Somente contatos selecionados para este número",
    shortLabel: "Somente contatos selecionados",
    description:
      "Iniciar uma conversa por este número seleciona o contato para sincronização. Outros contatos não serão armazenados.",
    Icon: Filter,
  },
  {
    value: "all" as const,
    label: "Integrar todas as conversas individuais da conta",
    shortLabel: "Conta integralmente integrada",
    description:
      "Todas as conversas individuais e o histórico disponibilizado pelo WhatsApp poderão ser armazenados e consultados pelas pessoas autorizadas.",
    Icon: Layers,
  },
] as const;

export function WhatsappConnectionsPanel({ compact = false }: { compact?: boolean }) {
  const { tenant, operators, currentOperatorId } = useChat();
  const { enabled, canManage, encryptionReady, connections, dedicatedRoutingEnabled, refresh } =
    useWhatsappConnections(tenant);

  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [capture, setCapture] = useState<"selected" | "all">("selected");
  const [busy, setBusy] = useState(false);
  const [togglingDedicatedRouting, setTogglingDedicatedRouting] = useState(false);
  const [pairing, setPairing] = useState<string | null>(null);
  const [qr, setQr] = useState("");
  const [pairError, setPairError] = useState("");

  // Estados dos Menus Suspensos Customizados (Popover)
  const [ownerPopoverOpen, setOwnerPopoverOpen] = useState(false);
  const [ownerSearch, setOwnerSearch] = useState("");
  const [capturePopoverOpen, setCapturePopoverOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    setPairing(null);
    setQr("");
    setPairError("");
    setConfirmDeleteId(null);
  }, [tenant]);

  useEffect(() => {
    if (!pairing) return;
    const controller = new AbortController();
    let working = false;
    setQr("");
    setPairError("");
    const poll = async () => {
      if (working) return;
      working = true;
      try {
        const response = await fetch(
          `${base}/api/whatsapp/connections?id=${encodeURIComponent(pairing)}`,
          { credentials: "include", signal: controller.signal },
        );
        const data = await response.json();
        if (!response.ok) throw Error(data.error || "Conexão indisponível.");
        const image = data.qr ? await QRCode.toDataURL(data.qr, { width: 256, margin: 2 }) : "";
        if (controller.signal.aborted) return;
        setQr(image);
        setPairError(data.error || "");
        if (data.status === "connected") {
          setPairing(null);
          toast.success("WhatsApp conectado.");
          await refresh();
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setQr("");
          setPairError(e instanceof Error ? e.message : "Falha ao consultar QR.");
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
  }, [pairing, refresh]);

  const action = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await whatsappConnectionAction(body);
      await refresh();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Falha na conexão.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sellerConnections = useMemo(() => connections.filter((c) => !c.corporate), [connections]);

  const connectedCount = useMemo(
    () => sellerConnections.filter((c) => c.status === "connected").length,
    [sellerConnections],
  );

  const selectedOwnerId = owner || currentOperatorId || operators[0]?.id || "";
  const selectedOwnerObj = useMemo(
    () => operators.find((o) => o.id === selectedOwnerId),
    [operators, selectedOwnerId],
  );

  const filteredOperators = useMemo(() => {
    const q = ownerSearch.trim().toLowerCase();
    if (!q) return operators;
    return operators.filter(
      (o) => o.name.toLowerCase().includes(q) || (o.email && o.email.toLowerCase().includes(q)),
    );
  }, [operators, ownerSearch]);

  const selectedCaptureOption =
    CAPTURE_POLICY_OPTIONS.find((opt) => opt.value === capture) || CAPTURE_POLICY_OPTIONS[0];

  if (!enabled) return null;

  return (
    <section
      className={
        compact
          ? "rounded-2xl border border-border bg-card p-4 shadow-soft space-y-4"
          : "rounded-2xl border border-border bg-card p-6 shadow-soft space-y-5"
      }
    >
      {/* Cabeçalho do Card */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border/70 pb-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary border border-primary/20 shadow-2xs">
            <QrCode className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm md:text-base font-extrabold text-foreground">
                WhatsApps da equipe
              </h3>
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 border border-primary/20 px-2.5 py-0.5 text-[10px] font-bold text-primary">
                {connectedCount}/{sellerConnections.length} conectado(s)
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
              Cada número funciona junto com o WhatsApp da empresa. O titular conecta a própria
              conta pelo QR. Somente o usuário vinculado e os administradores masters podem escolher
              este número para enviar mensagens.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <SystemTooltip content="Atualizar status das conexões da equipe">
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={busy}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-muted/40 px-3 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${busy ? "animate-spin text-primary" : "text-muted-foreground"}`}
              />
              <span>Atualizar</span>
            </button>
          </SystemTooltip>
        </div>
      </div>

      {/* Interruptor: Fluxo exclusivo de WhatsApp dedicado (Baileys) */}
      {(canManage || dedicatedRoutingEnabled) && (
        <div
          className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-3.5 text-xs transition-all ${
            dedicatedRoutingEnabled
              ? "border-emerald-500/30 bg-emerald-500/[0.05]"
              : "border-border bg-muted/25"
          }`}
        >
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div
              className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border mt-0.5 ${
                dedicatedRoutingEnabled
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                  : "bg-muted border-border text-muted-foreground"
              }`}
            >
              {dedicatedRoutingEnabled ? (
                <ShieldCheck className="h-4 w-4" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-extrabold text-foreground">
                  Fluxo exclusivo para WhatsApps dedicados (Baileys)
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                    dedicatedRoutingEnabled
                      ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "border-border bg-muted text-muted-foreground"
                  }`}
                >
                  {dedicatedRoutingEnabled ? "Ativo" : "Desativado (Modo padrão)"}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {dedicatedRoutingEnabled
                  ? "Ativado: transferências e triagens para vendedores com Baileys vinculado caem direto no número dedicado deles, transferências entre canais ocorrem automaticamente e o envio pelo WhatsApp Oficial fica bloqueado para esses operadores."
                  : "Desativado: o sistema opera no modo tradicional (transferências permanecem no canal atual e vendedores com Baileys podem usar o WhatsApp Oficial normalmente). Ative quando quiser virar para o fluxo exclusivo."}
              </p>
            </div>
          </div>

          {canManage && (
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
              <SystemTooltip
                content={
                  dedicatedRoutingEnabled
                    ? "Desativar fluxo exclusivo e voltar imediatamente ao comportamento padrão anterior"
                    : "Ativar fluxo exclusivo para todos os vendedores com Baileys vinculado"
                }
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={dedicatedRoutingEnabled}
                  aria-label="Alternar fluxo exclusivo para WhatsApps dedicados"
                  disabled={togglingDedicatedRouting || busy}
                  onClick={async () => {
                    const nextEnabled = !dedicatedRoutingEnabled;
                    setTogglingDedicatedRouting(true);
                    try {
                      await whatsappConnectionAction({
                        action: "set-dedicated-routing",
                        enabled: nextEnabled,
                      });
                      await refresh();
                      toast.success(
                        nextEnabled
                          ? "Fluxo exclusivo de WhatsApp dedicado ATIVADO."
                          : "Fluxo exclusivo DESATIVADO — sistema restaurado ao modo padrão anterior.",
                      );
                    } catch (e) {
                      toast.error(
                        e instanceof Error
                          ? e.message
                          : "Não foi possível alterar a configuração.",
                      );
                    } finally {
                      setTogglingDedicatedRouting(false);
                    }
                  }}
                  className={`inline-flex h-8 items-center gap-2 rounded-xl border px-3 text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                    dedicatedRoutingEnabled
                      ? "border-emerald-500/40 bg-emerald-600 text-white hover:bg-emerald-700"
                      : "border-border bg-card text-foreground hover:bg-muted"
                  }`}
                >
                  {togglingDedicatedRouting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <span
                      className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                        dedicatedRoutingEnabled ? "bg-white/30 justify-end" : "bg-muted-foreground/30 justify-start"
                      }`}
                    >
                      <span className="h-3 w-3 rounded-full bg-white shadow-xs" />
                    </span>
                  )}
                  <span>{dedicatedRoutingEnabled ? "Ativado" : "Desativado"}</span>
                </button>
              </SystemTooltip>
            </div>
          )}
        </div>
      )}

      {/* Lista de Conexões Cadastradas */}
      {sellerConnections.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 p-4 flex items-center gap-3 text-xs text-muted-foreground">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="space-y-0.5">
            <p className="font-bold text-foreground">Nenhum WhatsApp da equipe cadastrado ainda</p>
            <p className="text-[11px] text-muted-foreground">
              {canManage
                ? 'Preencha os campos abaixo e clique em "Adicionar conexão". Em seguida, o botão "Conectar / QR" aparecerá aqui para leitura no celular.'
                : 'Solicite ao administrador para vincular o seu número. Assim que liberado, o botão "Conectar / QR" aparecerá aqui.'}
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {sellerConnections.map((c) => {
            const isConnected = c.status === "connected";
            const isPairingThis = pairing === c.id;
            const ownerOperator = operators.find((o) => o.id === c.ownerOperatorId);

            return (
              <div
                key={c.id}
                className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-3.5 text-xs transition-all ${
                  isPairingThis
                    ? "border-primary/50 bg-primary/5 ring-2 ring-primary/15"
                    : isConnected
                      ? "border-emerald-500/25 bg-emerald-500/[0.03]"
                      : "border-border bg-muted/20 hover:bg-muted/35"
                }`}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div
                    className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl border mt-0.5 ${
                      isConnected
                        ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400"
                        : "bg-muted border-border text-muted-foreground"
                    }`}
                  >
                    <Smartphone className="h-4 w-4" />
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="text-xs sm:text-sm font-extrabold text-foreground truncate">
                        {c.name}
                      </strong>

                      <SystemTooltip
                        content={
                          isConnected
                            ? "Sessão WhatsApp Web pareada e operacional"
                            : "Aparelho desconectado — clique em Conectar / QR para parear"
                        }
                      >
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold border ${
                            isConnected
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25"
                              : "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/25"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isConnected ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                            }`}
                          />
                          {isConnected ? "Conectado" : "Desconectado"}
                        </span>
                      </SystemTooltip>

                      <SystemTooltip
                        content={
                          c.capturePolicy === "all"
                            ? "Todas as conversas individuais desta conta são sincronizadas"
                            : "Apenas contatos selecionados/iniciados por este número são sincronizados"
                        }
                      >
                        <span className="inline-flex items-center gap-1 rounded-lg bg-muted/80 border border-border/70 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                          {c.capturePolicy === "all" ? (
                            <Layers className="h-3 w-3 text-primary shrink-0" />
                          ) : (
                            <Filter className="h-3 w-3 text-primary shrink-0" />
                          )}
                          {c.capturePolicy === "all"
                            ? "Conta integralmente integrada"
                            : "Somente contatos selecionados"}
                        </span>
                      </SystemTooltip>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      <span className="font-mono font-semibold text-foreground/85">
                        {c.phone || "Número ainda não pareado"}
                      </span>
                      {ownerOperator && (
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3 w-3 text-primary/80" />
                          <span>Titular: {ownerOperator.name}</span>
                        </span>
                      )}
                    </div>

                    {c.error && (
                      <p
                        role="alert"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-500/10 border border-red-500/20 px-2.5 py-1 text-[11px] font-semibold text-red-600 dark:text-red-400 mt-1"
                      >
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{c.error}</span>
                      </p>
                    )}
                  </div>
                </div>

                {/* Botões de Ação */}
                {(c.canPair || canManage) && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0 self-end sm:self-center">
                    {c.canPair && (
                      <SystemTooltip content="Gerar e exibir o QR Code para conectar o WhatsApp pelo celular">
                        <button
                          type="button"
                          className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shadow-2xs ${
                            isConnected
                              ? "border border-border bg-card text-foreground hover:bg-muted"
                              : "bg-primary text-primary-foreground hover:opacity-90 shadow-soft"
                          }`}
                          disabled={busy || !c.enabled}
                          onClick={async () => {
                            if (await action({ action: "connect", connectionId: c.id })) {
                              setPairing(c.id);
                            }
                          }}
                        >
                          <QrCode className="h-3.5 w-3.5 shrink-0" />
                          <span>Conectar / QR</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {c.canPair && (isConnected || isPairingThis || Boolean(c.error)) && (
                      <SystemTooltip content="Desconectar e limpar a sessão salva deste número sem remover o cadastro">
                        <button
                          type="button"
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 text-xs font-bold text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                          disabled={busy}
                          onClick={async () => {
                            if (await action({ action: "disconnect", connectionId: c.id })) {
                              if (pairing === c.id) {
                                setPairing(null);
                                setQr("");
                              }
                              toast.success("Sessão desconectada.");
                            }
                          }}
                        >
                          <PowerOff className="h-3.5 w-3.5 shrink-0" />
                          <span>{isConnected ? "Desconectar" : "Limpar sessão"}</span>
                        </button>
                      </SystemTooltip>
                    )}

                    {canManage && (
                      <Popover
                        open={confirmDeleteId === c.id}
                        onOpenChange={(open) => setConfirmDeleteId(open ? c.id : null)}
                      >
                        <SystemTooltip content="Excluir permanentemente esta conexão Baileys">
                          <PopoverTrigger asChild>
                            <button
                              type="button"
                              aria-label={`Excluir conexão ${c.name}`}
                              disabled={busy}
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-500/20 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="h-3.5 w-3.5 shrink-0" />
                              <span>Excluir</span>
                            </button>
                          </PopoverTrigger>
                        </SystemTooltip>
                        <PopoverContent
                          align="end"
                          sideOffset={6}
                          className="w-[300px] max-w-[calc(100vw-24px)] rounded-2xl border border-border bg-card p-4 shadow-2xl space-y-3 z-[220]"
                        >
                          <div className="space-y-1">
                            <p className="text-xs font-extrabold text-foreground">
                              Excluir conexão &ldquo;{c.name}&rdquo;?
                            </p>
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                              A sessão Baileys será encerrada e removida da lista. Os contatos e
                              negociações do CRM permanecem preservados.
                            </p>
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-8 rounded-lg border border-border bg-muted/40 px-3 text-xs font-semibold text-foreground hover:bg-muted transition cursor-pointer disabled:opacity-50"
                            >
                              Cancelar
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                if (await action({ action: "delete", connectionId: c.id })) {
                                  if (pairing === c.id) {
                                    setPairing(null);
                                    setQr("");
                                  }
                                  setConfirmDeleteId(null);
                                  toast.success("Conexão Baileys excluída com sucesso.");
                                }
                              }}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-700 transition cursor-pointer disabled:opacity-50"
                            >
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                              <span>Confirmar exclusão</span>
                            </button>
                          </div>
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Painel de Leitura do QR Code Ativo */}
      {pairing && (
        <div className="rounded-2xl border border-primary/30 bg-primary/5 p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-border/60 pb-3">
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-primary" />
              <span className="text-xs font-extrabold uppercase tracking-wider text-primary">
                Pareamento via QR Code
              </span>
            </div>
            <SystemTooltip content="Fechar painel de leitura do QR Code">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer"
                onClick={() => {
                  setPairing(null);
                  setQr("");
                }}
              >
                <X className="h-3.5 w-3.5" />
                <span>Fechar QR</span>
              </button>
            </SystemTooltip>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center">
            <div className="flex flex-col items-center justify-center rounded-2xl bg-card/80 border border-border p-5">
              {qr ? (
                <div className="bg-white p-3.5 rounded-2xl shadow-soft border border-border/40">
                  <img
                    className="mx-auto rounded-lg object-contain"
                    src={qr}
                    alt="QR de pareamento do seu WhatsApp"
                    width={220}
                    height={220}
                  />
                </div>
              ) : pairError ? (
                <div className="flex flex-col items-center justify-center py-6 text-center space-y-3">
                  <AlertCircle className="h-8 w-8 text-red-500" />
                  <p className="text-xs font-semibold text-foreground max-w-[260px]">
                    Não foi possível restaurar a sessão anterior
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (!pairing) return;
                      setPairError("");
                      await action({ action: "connect", connectionId: pairing, resetAuth: true });
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-bold text-primary-foreground hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                    <span>Limpar sessão e gerar novo QR</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-8 text-center space-y-2.5">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <p className="text-xs font-semibold text-foreground">
                    Gerando QR ou restaurando sessão…
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Aguarde alguns instantes enquanto o código seguro é preparado.
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-3 text-xs">
              <h4 className="text-sm font-extrabold text-foreground">
                Como conectar o celular do titular:
              </h4>
              <ol className="list-decimal list-inside space-y-2 text-muted-foreground leading-relaxed">
                <li>
                  No celular, abra o <strong className="text-foreground">WhatsApp</strong>.
                </li>
                <li>
                  Toque em <strong className="text-foreground">Aparelhos conectados</strong> e
                  depois em <strong className="text-foreground">Conectar um aparelho</strong>.
                </li>
                <li>Aponte a câmera do celular para ler este QR Code.</li>
              </ol>
              <p className="rounded-xl bg-card/70 border border-border/70 p-3 text-[11px] text-muted-foreground leading-relaxed">
                No celular, abra Aparelhos conectados e leia este QR. A integração recebe os eventos
                da conta; a política escolhida determina o que será armazenado.
              </p>
              {pairError && (
                <p
                  role="alert"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-red-500/10 border border-red-500/20 p-3 text-xs font-semibold text-red-600 dark:text-red-400"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{pairError}</span>
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Formulário: Adicionar número de vendedor */}
      {canManage && (
        <form
          className="space-y-4 border-t border-border/70 pt-5"
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              await action({
                action: "create",
                name,
                ownerOperatorId: selectedOwnerId,
                capturePolicy: capture,
              })
            ) {
              setName("");
            }
          }}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="grid h-6 w-6 place-items-center rounded-lg bg-primary/10 text-primary">
                <Plus className="h-3.5 w-3.5" />
              </div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-foreground">
                Adicionar número da equipe
              </p>
            </div>
            <span className="text-[11px] text-muted-foreground hidden sm:inline">
              Após adicionar, clique em &quot;Conectar / QR&quot; na conexão criada acima
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {/* 1. Nome da Conexão */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                Identificação do Número
              </label>
              <SystemTooltip content="Informe um nome fácil de identificar (ex.: WhatsApp do João)">
                <div className="relative">
                  <Smartphone className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    aria-label="Nome da conexão"
                    required
                    maxLength={80}
                    className="h-10 w-full rounded-xl border border-border bg-muted/40 pl-9 pr-3 text-xs font-medium text-foreground placeholder:text-muted-foreground focus:border-primary focus:bg-background focus:outline-none focus:ring-1 focus:ring-primary transition-all"
                    placeholder="Ex.: WhatsApp do João"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              </SystemTooltip>
            </div>

            {/* 2. Titular da Conexão — Menu Suspenso Customizado (Popover) */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                Funcionário / Vendedor Titular
              </label>
              <Popover open={ownerPopoverOpen} onOpenChange={setOwnerPopoverOpen}>
                <SystemTooltip content="Selecione o titular que irá conectar o QR Code deste WhatsApp">
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="Titular da conexão"
                      className="h-10 w-full flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 hover:bg-muted/70 hover:border-primary/40 px-3 text-xs font-semibold text-foreground focus:outline-none focus:ring-1 focus:ring-primary transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <User className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="truncate">
                          {selectedOwnerObj?.name || "Selecionar titular"}
                        </span>
                      </div>
                      <ChevronDown
                        className={`h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform duration-200 ${
                          ownerPopoverOpen ? "rotate-180 text-primary" : ""
                        }`}
                      />
                    </button>
                  </PopoverTrigger>
                </SystemTooltip>

                <PopoverContent
                  align="start"
                  sideOffset={6}
                  className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-2 rounded-2xl border border-border bg-card shadow-2xl z-[220] space-y-2"
                >
                  {operators.length > 5 && (
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={ownerSearch}
                        onChange={(e) => setOwnerSearch(e.target.value)}
                        placeholder="Buscar funcionário..."
                        className="h-8 w-full rounded-lg border border-border/70 bg-muted/40 pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>
                  )}

                  <div className="max-h-56 overflow-y-auto space-y-0.5 scrollbar-thin pr-0.5">
                    {filteredOperators.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        Nenhum funcionário encontrado.
                      </p>
                    ) : (
                      filteredOperators.map((op) => {
                        const isSelected = op.id === selectedOwnerId;
                        return (
                          <button
                            key={op.id}
                            type="button"
                            onClick={() => {
                              setOwner(op.id);
                              setOwnerPopoverOpen(false);
                              setOwnerSearch("");
                            }}
                            className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition-all cursor-pointer text-left ${
                              isSelected
                                ? "bg-primary/10 text-primary font-bold"
                                : "text-foreground hover:bg-muted font-medium"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <div
                                className={`grid h-6 w-6 shrink-0 place-items-center rounded-lg text-[10px] font-bold ${
                                  isSelected
                                    ? "bg-primary text-primary-foreground"
                                    : "bg-muted text-muted-foreground"
                                }`}
                              >
                                {op.name.slice(0, 2).toUpperCase()}
                              </div>
                              <div className="min-w-0">
                                <div className="truncate">{op.name}</div>
                                {op.email && (
                                  <div className="text-[10px] text-muted-foreground truncate font-normal">
                                    {op.email}
                                  </div>
                                )}
                              </div>
                            </div>
                            {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </PopoverContent>
              </Popover>
            </div>

            {/* 3. Política de Captura — Menu Suspenso Customizado (Popover) */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground block">
                Conversas Armazenadas
              </label>
              <Popover open={capturePopoverOpen} onOpenChange={setCapturePopoverOpen}>
                <SystemTooltip content="Defina quais conversas deste número serão integradas e salvas no sistema">
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="Conversas armazenadas"
                      className="h-10 w-full flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 hover:bg-muted/70 hover:border-primary/40 px-3 text-xs font-semibold text-foreground focus:outline-none focus:ring-1 focus:ring-primary transition-all cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <selectedCaptureOption.Icon className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="truncate">{selectedCaptureOption.label}</span>
                      </div>
                      <ChevronDown
                        className={`h-3.5 w-3.5 text-muted-foreground shrink-0 transition-transform duration-200 ${
                          capturePopoverOpen ? "rotate-180 text-primary" : ""
                        }`}
                      />
                    </button>
                  </PopoverTrigger>
                </SystemTooltip>

                <PopoverContent
                  align="end"
                  sideOffset={6}
                  className="w-[var(--radix-popover-trigger-width)] min-w-[300px] p-2 rounded-2xl border border-border bg-card shadow-2xl z-[220] space-y-1"
                >
                  {CAPTURE_POLICY_OPTIONS.map((opt) => {
                    const isSelected = capture === opt.value;
                    const Icon = opt.Icon;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setCapture(opt.value);
                          setCapturePopoverOpen(false);
                        }}
                        className={`w-full flex items-start gap-2.5 rounded-xl p-2.5 text-left transition-all cursor-pointer ${
                          isSelected
                            ? "bg-primary/10 border border-primary/25"
                            : "hover:bg-muted border border-transparent"
                        }`}
                      >
                        <div
                          className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg mt-0.5 ${
                            isSelected
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div
                            className={`text-xs ${
                              isSelected
                                ? "font-bold text-primary"
                                : "font-semibold text-foreground"
                            }`}
                          >
                            {opt.label}
                          </div>
                          <p className="text-[10px] text-muted-foreground leading-relaxed">
                            {opt.description}
                          </p>
                        </div>
                        {isSelected && <Check className="h-4 w-4 text-primary shrink-0 mt-1" />}
                      </button>
                    );
                  })}
                </PopoverContent>
              </Popover>
            </div>
          </div>

          {/* Rodapé do Formulário: Resumo da Política + Botão Adicionar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-muted/30 border border-border/60 p-3">
            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-[11px] leading-relaxed">{selectedCaptureOption.description}</p>
                {!encryptionReady && (
                  <p className="text-xs font-semibold text-destructive flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      A chave de proteção das novas conexões precisa ser configurada no servidor.
                    </span>
                  </p>
                )}
              </div>
            </div>

            <SystemTooltip
              content={
                !encryptionReady
                  ? "Configure a chave de criptografia no servidor antes de criar conexões"
                  : "Cadastrar este número e liberar o botão Conectar / QR"
              }
            >
              <button
                type="submit"
                disabled={busy || !encryptionReady}
                className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-xs font-extrabold text-primary-foreground shadow-soft transition hover:opacity-90 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span>Adicionar conexão</span>
              </button>
            </SystemTooltip>
          </div>
        </form>
      )}
    </section>
  );
}
