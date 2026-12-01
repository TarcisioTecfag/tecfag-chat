import React, { useMemo, useState } from "react";
import { Check, Code2, Copy, ExternalLink, Globe, Terminal, Webhook } from "lucide-react";
import { toast } from "sonner";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildAppRoutePath } from "@/lib/app-routes";

interface BiIntegrationsSubtabProps {
  aiPersonaName: string;
}

function getBaseOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "";
}

export function BiIntegrationsSubtab({ aiPersonaName }: BiIntegrationsSubtabProps) {
  const origin = useMemo(() => getBaseOrigin(), []);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(`${label} copiado para a área de transferência.`);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      toast.error("Não foi possível copiar o conteúdo.");
    }
  };

  const restEndpoints = [
    {
      id: "deals-missing-campaign",
      method: "GET",
      path: "/api/v1/marketing/deals?missing_campaign=true",
      summary:
        "Lista negociações com campanha ausente (suporta também missing_source=true e machine_line=Semi|Personnalité|Ambos|unclassified). Retorna machine_line, machine_of_interest, classification_locked e attribution_audit_status no nível raiz.",
    },
    {
      id: "attribution-audit",
      method: "GET",
      path: "/api/v1/marketing/attribution-audit?limit=200",
      summary:
        "Trilha de leitura das atribuições RD × WhatsApp, unificações de contatos/cards, fontes fixas e fila de revisão. Paginação por cursor e filtro incremental updated_since.",
    },
    {
      id: "classification-audit",
      method: "GET",
      path: "/api/v1/marketing/classification-audit?limit=200",
      summary:
        "Trilha de leitura das classificações SEMI - PERSONNALITÉ e MÁQUINA DE INTERESSE (triagem, 4 gatilhos e retroativo). Paginação por cursor e updated_since.",
    },
    {
      id: "audit-batch",
      method: "GET",
      path: "/api/v1/marketing/audit-batch?limit=50",
      summary:
        "Lote enriquecido (deals, histórico de etapas, atividades, triagens e transcrições) para auditorias analíticas e painéis de BI.",
    },
  ];

  const webhookEvents = [
    {
      event: "deal.updated",
      badge: "Enriquecido",
      description:
        "Payload aditivo com customFields, customFieldsByLabel, utms, products, machineLine e machineOfInterest — disparado também ao alterar produtos e em atualizações em lote.",
    },
    {
      event: "marketing.attribution_applied",
      badge: "Novo",
      description:
        "Disparado em tempo real quando o motor aplica atribuição RD × WhatsApp, fonte fixa De-Para ou resolução manual.",
    },
    {
      event: "marketing.classification_updated",
      badge: "Novo",
      description: `Disparado quando ${aiPersonaName}, a aprovação de triagem ou o preenchimento retroativo atualiza SEMI - PERSONNALITÉ ou MÁQUINA DE INTERESSE.`,
    },
    {
      event: "contact.merged",
      badge: "Novo",
      description:
        "Disparado quando dois contatos duplicados (ex.: telefone RD + telefone WhatsApp) são unificados preservando telefones e e-mails.",
    },
  ];

  const mcpTools = [
    {
      name: "get_marketing_audit_settings",
      access: "Leitura",
      description:
        "Consulta configuração atual, status dos campos CWR, fluxos RD e KPIs resumidos da Auditoria MKT.",
    },
    {
      name: "get_marketing_attribution_audit",
      access: "Leitura",
      description:
        "Consulta logs de atribuição RD × WhatsApp, correspondências automáticas, fontes fixas e pendências.",
    },
    {
      name: "get_marketing_classification_audit",
      access: "Leitura",
      description:
        "Consulta a trilha de classificação CWR (SEMI/Personnalité e Máquina de Interesse), método, confiança e trava.",
    },
    {
      name: "list_marketing_depara_rules",
      access: "Leitura",
      description:
        "Lista todas as regras De-Para de frases iniciais do WhatsApp, campanhas mapeadas e fluxos RD vinculados.",
    },
    {
      name: "get_marketing_backfill_status",
      access: "Leitura",
      description:
        "Retorna andamento, contadores catálogo vs IA, custo estimado/real e prévia dos lotes retroativos.",
    },
    {
      name: "update_marketing_audit_settings",
      access: "Escrita",
      description:
        "Ativa/desativa o módulo, ajusta janelas RD×WA, liga/desliga os 4 gatilhos CWR e cria campos/regras padrão.",
    },
    {
      name: "manage_marketing_depara_rule",
      access: "Escrita",
      description:
        "Cria, edita, remove, sincroniza regras padrão ou testa frases reais (simulate) na tabela De-Para.",
    },
    {
      name: "resolve_marketing_attribution_audit",
      access: "Escrita",
      description:
        "Aprova unificação/atribuição, aplica só frase ou descarta itens pendentes da fila RD × WhatsApp.",
    },
    {
      name: "resolve_marketing_classification_audit",
      access: "Escrita",
      description:
        "Aprova ou rejeita sugestões pendentes da fila CWR, com suporte a ajuste manual e trava posterior.",
    },
    {
      name: "manage_deal_cwr_classification",
      access: "Escrita",
      description:
        "Trava, destrava, reavalia sob demanda ou grava classificação manual auditada em um card específico.",
    },
    {
      name: "run_marketing_backfill",
      access: "Escrita",
      description:
        "Dispara simulação (Dry-Run), aplica lote revisado, pausa, retoma ou cancela execuções retroativas.",
    },
    {
      name: "search_crm_deals",
      access: "Leitura",
      description:
        "Estendido com filtros missingCampaign, missingSource e machineLine + retorno normalizado de linha e máquina.",
    },
    {
      name: "batch_upsert_crm_deals",
      access: "Escrita",
      description:
        "Estendido com paridade completa de UTMs e resolução automática de rótulos em campos customizados.",
    },
  ];

  return (
    <div className="space-y-4">
      {/* Atalhos */}
      <div className="rounded-2xl border border-border bg-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-xs font-extrabold text-foreground">
            Integrações Técnicas para BI, n8n e Agentes de IA
          </h4>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            As chaves de API, assinaturas de Webhooks e tokens MCP são gerenciados em{" "}
            <strong className="text-foreground">Ajustes</strong>. Use os atalhos ao lado para
            configurar credenciais.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SystemTooltip content="Abrir gerenciamento de chaves e documentação completa da API REST">
            <AppNavLink
              href={buildAppRoutePath("settings", { tabId: "api" })}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-background hover:bg-muted text-xs font-bold text-foreground transition"
            >
              <Globe className="h-3.5 w-3.5 text-primary" />
              <span>Biblioteca de API</span>
              <ExternalLink className="h-3 w-3 text-muted-foreground" />
            </AppNavLink>
          </SystemTooltip>
          <SystemTooltip content="Abrir configuração de URLs e eventos de Webhook em tempo real">
            <AppNavLink
              href={buildAppRoutePath("settings", { tabId: "webhook" })}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-background hover:bg-muted text-xs font-bold text-foreground transition"
            >
              <Webhook className="h-3.5 w-3.5 text-primary" />
              <span>Webhooks</span>
              <ExternalLink className="h-3 w-3 text-muted-foreground" />
            </AppNavLink>
          </SystemTooltip>
          <SystemTooltip content="Abrir chaves e configuração do Conector MCP">
            <AppNavLink
              href={buildAppRoutePath("settings", { tabId: "mcp" })}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-border bg-background hover:bg-muted text-xs font-bold text-foreground transition"
            >
              <Terminal className="h-3.5 w-3.5 text-primary" />
              <span>Conector MCP</span>
              <ExternalLink className="h-3 w-3 text-muted-foreground" />
            </AppNavLink>
          </SystemTooltip>
        </div>
      </div>

      {/* 1. REST API v1 */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-muted/20">
          <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
            <Globe className="h-3.5 w-3.5 text-primary" />
            REST API v1 (Power BI, Looker Studio, Kondado, ETL)
          </h4>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Autenticação via header{" "}
            <code className="text-[10px]">Authorization: Bearer &lt;TOKEN&gt;</code> ou{" "}
            <code className="text-[10px]">x-api-key</code>
          </p>
        </div>

        <div className="divide-y divide-line">
          {restEndpoints.map((ep) => {
            const fullUrl = `${origin}${ep.path}`;
            const curlCmd = `curl -sS "${fullUrl}" -H "Authorization: Bearer $API_TOKEN"`;
            return (
              <div key={ep.id} className="p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-2 py-0.5 rounded-md bg-primary/12 text-primary border border-primary/25 text-[10px] font-extrabold">
                      {ep.method}
                    </span>
                    <code className="text-xs font-mono font-bold text-foreground truncate">
                      {ep.path}
                    </code>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <SystemTooltip content="Copiar URL completa do endpoint">
                      <button
                        type="button"
                        onClick={() => void handleCopy(`url-${ep.id}`, fullUrl, "URL")}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-background hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer"
                      >
                        {copiedKey === `url-${ep.id}` ? (
                          <Check className="h-3 w-3 text-primary" />
                        ) : (
                          <Copy className="h-3 w-3 text-muted-foreground" />
                        )}
                        <span>URL</span>
                      </button>
                    </SystemTooltip>
                    <SystemTooltip content="Copiar comando cURL pronto para testar">
                      <button
                        type="button"
                        onClick={() => void handleCopy(`curl-${ep.id}`, curlCmd, "Comando cURL")}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border bg-background hover:bg-muted text-[11px] font-bold text-foreground transition cursor-pointer"
                      >
                        {copiedKey === `curl-${ep.id}` ? (
                          <Check className="h-3 w-3 text-primary" />
                        ) : (
                          <Code2 className="h-3 w-3 text-muted-foreground" />
                        )}
                        <span>cURL</span>
                      </button>
                    </SystemTooltip>
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground leading-relaxed">{ep.summary}</p>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Webhooks */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-muted/20">
          <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
            <Webhook className="h-3.5 w-3.5 text-primary" />
            Eventos de Webhook em Tempo Real (HMAC-SHA256)
          </h4>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Entregues com assinatura <code className="text-[10px]">X-Webhook-Signature</code> e
            retentativa automática (até 6 tentativas)
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-4">
          {webhookEvents.map((ev) => (
            <div
              key={ev.event}
              className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <code className="text-xs font-mono font-extrabold text-foreground truncate">
                    {ev.event}
                  </code>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0 ${
                      ev.badge === "Novo"
                        ? "bg-primary/12 text-primary border-primary/25"
                        : "bg-muted text-muted-foreground border-border"
                    }`}
                  >
                    {ev.badge}
                  </span>
                </div>
                <SystemTooltip content="Copiar nome do evento">
                  <button
                    type="button"
                    onClick={() => void handleCopy(`wh-${ev.event}`, ev.event, "Evento Webhook")}
                    className="p-1 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0"
                  >
                    {copiedKey === `wh-${ev.event}` ? (
                      <Check className="h-3 w-3 text-primary" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </SystemTooltip>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">{ev.description}</p>
            </div>
          ))}
        </div>
      </div>

      {/* 3. Ferramentas MCP */}
      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-line bg-muted/20">
          <h4 className="text-xs font-extrabold text-foreground flex items-center gap-1.5">
            <Terminal className="h-3.5 w-3.5 text-primary" />
            Ferramentas MCP (Agentes de IA &amp; Automação)
          </h4>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Disponíveis no servidor MCP oficial da plataforma com controle de acesso por chave
            (leitura ou leitura + escrita)
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-4">
          {mcpTools.map((tool) => (
            <div
              key={tool.name}
              className="rounded-xl border border-border bg-muted/20 p-3 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <code className="text-xs font-mono font-extrabold text-foreground truncate">
                    {tool.name}
                  </code>
                  <span
                    className={`shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-bold border ${
                      tool.access === "Escrita"
                        ? "bg-primary/12 text-primary border-primary/25"
                        : "bg-muted text-muted-foreground border-border"
                    }`}
                  >
                    {tool.access}
                  </span>
                </div>
                <SystemTooltip content="Copiar nome da ferramenta MCP">
                  <button
                    type="button"
                    onClick={() => void handleCopy(`mcp-${tool.name}`, tool.name, "Tool MCP")}
                    className="p-1 rounded-lg border border-border bg-card hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0"
                  >
                    {copiedKey === `mcp-${tool.name}` ? (
                      <Check className="h-3 w-3 text-primary" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                </SystemTooltip>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {tool.description}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
