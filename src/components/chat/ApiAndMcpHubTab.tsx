import React from "react";
import { BookOpen, Key, Shield } from "lucide-react";
import { SystemTooltip } from "@/components/ui/tooltip";
import { AppNavLink } from "@/components/ui/AppNavLink";
import { buildAppRoutePath } from "@/lib/app-routes";
import { McpSettingsTab } from "./McpSettingsTab";
import { ApiLibrarySettingsTab } from "./ApiLibrarySettingsTab";

export type ApiMcpHubSection = "keys" | "library";

interface ApiAndMcpHubTabProps {
  activeSection: ApiMcpHubSection;
  onChangeSection: (section: ApiMcpHubSection) => void;
}

export function ApiAndMcpHubTab({
  activeSection,
  onChangeSection,
}: ApiAndMcpHubTabProps) {
  return (
    <div className="space-y-6 w-full min-w-0 max-w-full">
      {/* Navegação unificada interna: Chaves/Permissões/Auditoria + Biblioteca/Docs/Playground */}
      <div className="rounded-2xl bg-card border border-border p-3 shadow-soft flex flex-col lg:flex-row lg:items-center justify-between gap-3 min-w-0 max-w-full">
        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
            <Shield className="h-4 w-4 text-primary" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-foreground break-words sm:truncate">
              Central de API &amp; Conector MCP
            </h3>
            <p className="text-[11px] text-muted-foreground leading-snug sm:truncate">
              Gerencie chaves, permissões (Somente Leitura vs. Leitura + Escrita), auditoria e documentação no mesmo lugar.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:inline-flex items-stretch sm:items-center gap-1.5 rounded-xl bg-muted/40 border border-border p-1 w-full sm:w-auto min-w-0 shrink-0">
          <SystemTooltip content="Gerenciar Link Principal, Links Individuais, permissões de Leitura/Escrita e Histórico de Auditoria">
            <AppNavLink
              href={buildAppRoutePath("settings", { tabId: "mcp" })}
              isActive={activeSection === "keys"}
              onNavigate={() => onChangeSection("keys")}
              className={`inline-flex min-h-10 sm:min-h-8 w-full sm:w-auto items-center justify-start sm:justify-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition cursor-pointer sm:whitespace-nowrap ${
                activeSection === "keys"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Key className="h-3.5 w-3.5 shrink-0" />
              <span>Chaves, Permissões &amp; Auditoria</span>
            </AppNavLink>
          </SystemTooltip>

          <SystemTooltip content="Explorar catálogo REST, 68 ferramentas MCP, Webhooks, snippets prontos, Playground ao vivo e exportar PDF">
            <AppNavLink
              href={buildAppRoutePath("settings", { tabId: "api" })}
              isActive={activeSection === "library"}
              onNavigate={() => onChangeSection("library")}
              className={`inline-flex min-h-10 sm:min-h-8 w-full sm:w-auto items-center justify-start sm:justify-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition cursor-pointer sm:whitespace-nowrap ${
                activeSection === "library"
                  ? "bg-primary text-primary-foreground shadow-soft"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" />
              <span>Biblioteca de API &amp; Playground</span>
            </AppNavLink>
          </SystemTooltip>
        </div>
      </div>

      <div className="w-full min-w-0 max-w-full">
        {activeSection === "keys" ? <McpSettingsTab /> : <ApiLibrarySettingsTab />}
      </div>
    </div>
  );
}
