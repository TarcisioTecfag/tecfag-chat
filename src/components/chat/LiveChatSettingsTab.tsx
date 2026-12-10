// ══════════════════════════════════════════════════════════════════════════════
// ⚙️ LIVE CHAT SETTINGS TAB — Aba "Live Chat" no SettingsView
// Credenciais Tray, comportamento do widget e script de instalação
// ══════════════════════════════════════════════════════════════════════════════

import React, { useState, useEffect } from "react";
import { Globe, CheckCircle2, AlertCircle, Copy, Check, Loader2, ExternalLink, Save, Settings, Code2, HelpCircle } from "lucide-react";
import { useChat } from "@/hooks/useChatState";
import { getAiPersona } from "@/lib/ai-persona";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { SiteChannelCard } from "./SiteChannelCard";
import { VtexStoreCard } from "./VtexStoreCard";

interface TrayConfig {
  apiAddress: string;
  consumerKey: string;
  consumerSecret: string;
  proactiveMessage: string;
  proactiveDelaySec: number;
  sessionTtlHours: number;
  attackQualifyScore: number;
  accessTokenExpiresAt?: string;
}

export function LiveChatSettingsTab() {
  const { tenant } = useChat();
  const persona = getAiPersona(tenant || "valem");
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const [form, setForm] = useState<TrayConfig>({
    apiAddress: "https://valemvalvulaseembalagens.corpsuite.com.br/web_api",
    consumerKey: "",
    consumerSecret: "",
    proactiveMessage: "Olá! Posso te ajudar com informações sobre nossos produtos?",
    proactiveDelaySec: 60,
    sessionTtlHours: 4,
    attackQualifyScore: 70,
  });

  const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "";

  useEffect(() => {
    if (persona.triagePolicy === "industrial") { setIsLoading(false); return; }
    const load = async () => {
      setIsLoading(true);
      try {
        const res = await fetch(`${BACKEND_URL}/api/livechat/tray-config?tenantId=${tenant}`);
        if (res.ok) {
          const data = await res.json();
          setConfigured(data.configured);
          if (data.config) {
            setForm((prev) => ({ ...prev, ...data.config }));
          }
        }
      } catch (e) {
        console.error("Erro ao carregar config Tray:", e);
      } finally {
        setIsLoading(false);
      }
    };
    load();
  }, [tenant, persona.triagePolicy]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/livechat/tray-config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: tenant, ...form }),
      });
      if (res.ok) {
        toast.success("Configurações salvas com sucesso!");
        setConfigured(!!form.consumerKey);
      } else {
        toast.error("Erro ao salvar configurações.");
      }
    } catch {
      toast.error("Erro de comunicação com o servidor.");
    } finally {
      setIsSaving(false);
    }
  };

  const PUBLIC_WIDGET_ORIGIN = (
    BACKEND_URL ||
    (typeof window !== "undefined" ? window.location.origin : "")
  ).replace(/\/+$/, "");
  const wsOrigin = PUBLIC_WIDGET_ORIGIN.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  const widgetBundle = persona.triagePolicy === "industrial" ? "site-chat" : "valem-chat";
  const testPageHref = persona.triagePolicy === "industrial" ? "/test-chat-tecfag.html" : "/test-chat.html";
  const widgetScript = `<!-- ${persona.company} — Chat do Site (${persona.name}) -->
<link rel="stylesheet" href="${PUBLIC_WIDGET_ORIGIN}/${widgetBundle}.css">
<script src="${PUBLIC_WIDGET_ORIGIN}/${widgetBundle}.iife.js"
  data-tenant="${tenant}"
  data-backend="${PUBLIC_WIDGET_ORIGIN}"
  data-ws="${wsOrigin}/ws/livechat"
  defer>
</script>`;

  const handleCopy = () => {
    navigator.clipboard.writeText(widgetScript);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast.success("Código copiado!");
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-40">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-5 w-full min-w-0 max-w-full pb-4 [&_button[aria-label^='Ajuda']]:inline-flex [&_button[aria-label^='Ajuda']]:min-h-10 [&_button[aria-label^='Ajuda']]:min-w-10 md:[&_button[aria-label^='Ajuda']]:min-h-7 md:[&_button[aria-label^='Ajuda']]:min-w-7 [&_button[aria-label^='Ajuda']]:items-center [&_button[aria-label^='Ajuda']]:justify-center [&_button[aria-label^='Ajuda']]:-my-2 md:[&_button[aria-label^='Ajuda']]:my-0 [&_span.cursor-help]:inline-flex [&_span.cursor-help]:min-h-9 [&_span.cursor-help]:min-w-9 md:[&_span.cursor-help]:min-h-6 md:[&_span.cursor-help]:min-w-6 [&_span.cursor-help]:items-center [&_span.cursor-help]:justify-center [&_span.cursor-help]:-my-1.5 md:[&_span.cursor-help]:my-0 [&_fieldset_label]:min-h-11 [&_fieldset_label]:py-2.5 [&_fieldset_label>div>div.h-4.w-4]:h-4.5 [&_fieldset_label>div>div.h-4.w-4]:w-4.5 [&_fieldset]:min-w-0 [&_fieldset]:max-w-full">
      {persona.triagePolicy === "industrial" && (
        <><SiteChannelCard personaName={persona.name} backendUrl={BACKEND_URL} /><VtexStoreCard key={tenant} backendUrl={BACKEND_URL} /></>
      )}
      {persona.triagePolicy !== "industrial" && <>
      {/* ── Card: Tray Commerce ────────────────────────────────────────── */}
      <div className="rounded-2xl bg-card border border-border p-4 sm:p-6 shadow-soft min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <Globe className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-foreground">Tray Commerce</h3>
              <p className="text-xs text-muted-foreground">Integração com a loja para busca de produtos no chat</p>
            </div>
          </div>
          {configured === null ? (
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-muted px-3 py-1 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> Verificando...
            </span>
          ) : configured ? (
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 text-xs font-semibold text-emerald-600">
              <CheckCircle2 className="h-3.5 w-3.5" /> Conectado
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500/10 border border-amber-500/20 px-3 py-1 text-xs font-semibold text-amber-600">
              <AlertCircle className="h-3.5 w-3.5" /> Não configurado
            </span>
          )}
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">API Address</label>
            <input
              type="text"
              value={form.apiAddress}
              onChange={(e) => setForm((p) => ({ ...p, apiAddress: e.target.value }))}
              placeholder="https://sujaloja.corpsuite.com.br/web_api"
              className="w-full min-h-10 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">Consumer Key</label>
              <input
                type="text"
                value={form.consumerKey}
                onChange={(e) => setForm((p) => ({ ...p, consumerKey: e.target.value }))}
                placeholder="Chave da Tray"
                className="w-full min-h-10 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">Consumer Secret</label>
              <input
                type="password"
                value={form.consumerSecret}
                onChange={(e) => setForm((p) => ({ ...p, consumerSecret: e.target.value }))}
                placeholder="••••••••"
                className="w-full min-h-10 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground flex items-start gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-500" />
            Para obter as credenciais: abra um chamado no suporte Tray → "INTEGRAÇÕES API" solicitando um aplicativo pontual.
          </p>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex min-h-10 md:min-h-9 w-full sm:w-auto items-center justify-center gap-2 px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-extrabold hover:bg-primary/90 transition cursor-pointer shadow-soft disabled:opacity-60"
          >
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Salvar e Conectar
          </button>
        </form>
      </div>

      {/* ── Card: Comportamento do Widget ─────────────────────────────── */}
      <div className="rounded-2xl bg-card border border-border p-4 sm:p-6 shadow-soft min-w-0 max-w-full">
        <div className="flex items-center gap-3 mb-5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Settings className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-foreground">Comportamento do Chat</h3>
            <p className="text-xs text-muted-foreground">Configure quando e como {persona.gender === "female" ? "a" : "o"} {persona.name} aborda os visitantes</p>
          </div>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">Mensagem proativa</label>
            <textarea
              value={form.proactiveMessage}
              onChange={(e) => setForm((p) => ({ ...p, proactiveMessage: e.target.value }))}
              rows={2}
              className="w-full rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">Timer proativo (s)</label>
              <input
                type="number"
                value={form.proactiveDelaySec}
                onChange={(e) => setForm((p) => ({ ...p, proactiveDelaySec: Number(e.target.value) }))}
                className="w-full min-h-10 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">TTL sessão (h)</label>
              <input
                type="number"
                value={form.sessionTtlHours}
                onChange={(e) => setForm((p) => ({ ...p, sessionTtlHours: Number(e.target.value) }))}
                className="w-full min-h-10 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-foreground mb-1.5">Score atacado (0–100)</label>
              <input
                type="number"
                value={form.attackQualifyScore}
                onChange={(e) => setForm((p) => ({ ...p, attackQualifyScore: Number(e.target.value) }))}
                min={0} max={100}
                className="w-full min-h-10 rounded-xl border border-border bg-muted/30 px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              <p className="text-[10px] text-muted-foreground mt-1">Mínimo para bridge WA</p>
            </div>
          </div>
        </div>
      </div>

      {/* ── Card: Script de instalação ────────────────────────────────── */}
      </>}
      <div className="rounded-2xl bg-card border border-border p-4 sm:p-6 shadow-soft space-y-4 min-w-0 max-w-full">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary border border-primary/20">
              <Code2 className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold text-foreground">Script de Instalação do Widget</h3>
                <SystemTooltip content="Este snippet carrega o botão flutuante de atendimento na vitrine da loja e captura automaticamente a URL e o contexto do produto visitado.">
                  <span className="text-muted-foreground hover:text-foreground cursor-help inline-flex min-h-9 min-w-9 md:min-h-6 md:min-w-6 items-center justify-center -my-1.5 md:my-0 shrink-0">
                    <HelpCircle className="h-3.5 w-3.5" />
                  </span>
                </SystemTooltip>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Insira este código antes do fechamento da tag <code className="rounded bg-muted px-1 py-0.5 text-[10px]">{"</head>"}</code> ou via Google Tag Manager / CMS da loja.
              </p>
            </div>
          </div>
          <span className="rounded-lg bg-muted/70 border border-border px-2.5 py-1 text-[11px] font-mono text-muted-foreground">
            Bundle: {widgetBundle}.iife.js
          </span>
        </div>

        <div className="relative space-y-2 sm:space-y-0">
          <pre className="w-full max-w-full min-w-0 bg-muted/40 rounded-xl p-4 sm:pr-32 text-[11px] font-mono text-foreground overflow-x-auto border border-border whitespace-pre-wrap break-all sm:break-normal leading-relaxed">
            {widgetScript}
          </pre>
          <SystemTooltip content="Copiar código HTML/JS do widget para a área de transferência">
            <button
              type="button"
              onClick={handleCopy}
              className="sm:absolute sm:top-3 sm:right-3 inline-flex min-h-10 sm:min-h-8 w-full sm:w-auto items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-card border border-border text-xs font-semibold hover:bg-muted transition cursor-pointer shadow-sm"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5 text-primary" />}
              {copied ? "Copiado!" : "Copiar código"}
            </button>
          </SystemTooltip>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-[11px] text-muted-foreground">
            Ambiente de homologação local disponível para validar o comportamento visual do widget antes de publicar na loja.
          </p>
          <SystemTooltip content="Abre o simulador do widget em uma nova aba para testar a experiência do visitante da loja.">
            <a
              href={testPageHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-10 sm:min-h-9 w-full sm:w-auto items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-muted text-foreground border border-border hover:bg-muted/80 transition cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5 text-primary" />
              Abrir página de teste
            </a>
          </SystemTooltip>
        </div>
      </div>
    </div>
  );
}
