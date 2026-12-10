import React, { useState, useEffect } from "react";
import { useChat, updateDocumentTitle, updateFavicon } from "@/hooks/useChatState";
import { Eye, EyeOff, Camera } from "lucide-react";
import { toast } from "sonner";
import { motion } from "framer-motion";

export function Login() {
  const { login } = useChat();
  const [selectedTenant, setSelectedTenant] = useState<"tecfag" | "valem">(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("chat_tenant");
      if (saved === "valem" || saved === "tecfag") return saved;
    }
    return "tecfag";
  });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    updateDocumentTitle(selectedTenant);
    updateFavicon(selectedTenant);
  }, [selectedTenant]);

  const activeTenant = selectedTenant;
  const isValem = activeTenant === "valem";

  // Estilos de tema dinâmicos para harmonia de cores
  const themeStyles = activeTenant === "tecfag"
    ? ({
        "--primary": "#df3d3d", // Vermelho Tecfag
        "--primary-soft": "#fde8e8",
        "--primary-hover": "#c83232",
      } as React.CSSProperties)
    : ({
        "--primary": "#2dc4a0", // Verde Esmeralda Valem
        "--primary-soft": "#d8f1ea",
        "--primary-hover": "#24a383",
      } as React.CSSProperties);

  const handleEmailChange = (val: string) => {
    setEmail(val);
    const lower = val.toLowerCase();
    if (lower.includes("@valem")) {
      setSelectedTenant("valem");
    } else if (lower.includes("@tecfag")) {
      setSelectedTenant("tecfag");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      toast.error("Por favor, preencha todos os campos.");
      return;
    }

    setIsLoading(true);
    try {
      let serverError: string | null = null;
      const success = await login(selectedTenant, email, password, (msg) => {
        serverError = msg;
      });
      if (success) {
        toast.success(`Login efetuado com sucesso no ${selectedTenant === "tecfag" ? "Tecfag" : "Valem"}!`);
      } else {
        toast.error(serverError || "Credenciais inválidas para a empresa selecionada. Tente novamente.");
      }
    } catch (err) {
      toast.error("Ocorreu um erro ao tentar entrar.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleSignIn = () => {
    toast.info("A integração de login com o Google está em modo de demonstração.");
  };

  const panelTransition = {
    type: "spring" as const,
    stiffness: 90,
    damping: 17,
    mass: 1.1
  };

  return (
    <div
      className="fixed inset-0 h-full w-full bg-slate-950 md:bg-background flex flex-col md:grid md:grid-cols-5 text-foreground transition-all duration-500 select-none font-sans overflow-y-auto md:overflow-hidden"
      style={themeStyles}
    >
      {/* PAINEL DA ESQUERDA / TOPO MOBILE: Espaço para Foto & Citação */}
      <motion.div
        layout
        transition={panelTransition}
        className={`relative flex flex-col justify-between p-5 md:p-12 overflow-hidden bg-slate-950 text-white ${
          isValem ? "order-1 md:order-2" : "order-1 md:order-1"
        } md:col-span-2 h-[23vh] min-h-[172px] max-h-[215px] md:h-full md:min-h-full md:max-h-none`}
      >
        {/* Fundo com a foto do Tecfag */}
        <div 
          className={`absolute inset-0 z-0 bg-cover bg-[position:75%_12%] md:bg-center transition-all duration-1000 ease-out ${
            activeTenant === "tecfag" ? "opacity-100 scale-100 blur-0" : "opacity-0 scale-105 blur-[2px]"
          }`} 
          style={{ backgroundImage: "url('/bg_login.png')" }} 
        />
        {/* Fundo com a foto do Valem */}
        <div 
          className={`absolute inset-0 z-0 bg-cover bg-[position:50%_15%] md:bg-center transition-all duration-1000 ease-out ${
            activeTenant === "valem" ? "opacity-100 scale-100 blur-0" : "opacity-0 scale-105 blur-[2px]"
          }`} 
          style={{ backgroundImage: "url('/bg_login_valem.png')" }} 
        />
        {/* Camada de sobreposição escura (overlay) para garantir contraste do texto */}
        <div className="absolute inset-0 z-0 bg-black/40 md:bg-black/40" />

        {/* LOGO SUPERIOR */}
        <div className="relative z-10 flex items-center">
          <div className="flex items-center gap-1.5 mr-2.5 md:mr-3 bg-white/10 p-1.5 md:p-2 rounded-xl backdrop-blur-md border border-white/10">
            <svg className="h-4 w-4 md:h-5 md:w-5 text-white" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="8" cy="8" r="4" />
              <circle cx="16" cy="8" r="4" />
              <circle cx="8" cy="16" r="4" />
              <circle cx="16" cy="16" r="3" />
            </svg>
          </div>
          <span className="text-base md:text-lg font-bold tracking-tight transition-all duration-500">
            {activeTenant === "tecfag" ? "Tecfag Chat" : "Valem Chat"}
          </span>
        </div>

        {/* CITAÇÃO INFERIOR */}
        <div className="relative z-10 max-w-md mt-auto pt-2 md:pt-16 pb-8 md:pb-0 min-h-0 md:min-h-[160px] flex items-end">
          <div className="relative w-full">
            {/* Citação Tecfag */}
            <div className={`transition-all duration-700 transform ease-out ${
              activeTenant === "tecfag" ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4 pointer-events-none absolute inset-x-0 bottom-0"
            }`}>
              <blockquote className="text-xs sm:text-base md:text-2xl font-medium leading-snug md:leading-relaxed tracking-tight mb-1 md:mb-6 line-clamp-2 md:line-clamp-none">
                “Simplesmente todas as ferramentas que minha equipe e eu precisamos.”
              </blockquote>
              <div>
                <cite className="not-italic block font-bold text-xs md:text-sm text-white">Gilson Donato</cite>
                <span className="text-[10px] md:text-xs text-white/60">Chief Executive Officer da Tecfag Group</span>
              </div>
            </div>

            {/* Citação Valem */}
            <div className={`transition-all duration-700 transform ease-out ${
              activeTenant === "valem" ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4 pointer-events-none absolute inset-x-0 bottom-0"
            }`}>
              <blockquote className="text-xs sm:text-base md:text-2xl font-medium leading-snug md:leading-relaxed tracking-tight mb-1 md:mb-6 line-clamp-2 md:line-clamp-none">
                “Com experiência, vendemos rápido.<br className="hidden md:inline" />
                Com estratégia, vendemos muito.”
              </blockquote>
              <div>
                <cite className="not-italic block font-bold text-xs md:text-sm text-white">João Rodolfo Lanza</cite>
                <span className="text-[10px] md:text-xs text-white/60">Chief Operating Officer da Tecfag Group</span>
              </div>
            </div>
          </div>
        </div>
      </motion.div>

      {/* PAINEL DA DIREITA / WIDGET MOBILE: Formulário de Login */}
      <motion.div
        layout
        transition={panelTransition}
        className={`bg-card text-foreground ${
          isValem ? "order-2 md:order-1" : "order-2 md:order-2"
        } md:col-span-3 flex flex-col items-center justify-center p-6 sm:p-12 md:p-20 relative z-10 -mt-8 md:mt-0 rounded-t-[32px] md:rounded-none shadow-[0_-12px_40px_rgba(0,0,0,0.15)] md:shadow-none flex-1 min-h-fit md:h-full md:min-h-full border-l border-border`}
      >
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", damping: 25, stiffness: 220 }}
          className="w-full max-w-[420px] flex flex-col my-auto"
        >
          
          {/* Cabeçalho */}
          <div className="text-center md:text-left mb-4 md:mb-8">
            {/* Logo do Tenant */}
            <div className="relative h-12 md:h-16 w-full mb-3 md:mb-6 flex justify-center md:justify-start">
              {/* Logo Tecfag */}
              <img
                src="/logo_tecfag.png"
                alt="Tecfag Logo"
                className={`absolute h-12 md:h-16 w-auto object-contain rounded-xl shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-border bg-card p-1.5 md:p-2 transition-all duration-700 hover:scale-105 ${
                  activeTenant === "tecfag" ? "opacity-100 scale-100" : "opacity-0 scale-95 pointer-events-none"
                }`}
              />
              {/* Logo Valem */}
              <img
                src="/logo_valem.jpg"
                alt="Valem Logo"
                className={`absolute h-12 md:h-16 w-auto object-contain rounded-xl shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-border bg-card p-1.5 md:p-2 transition-all duration-700 hover:scale-105 ${
                  activeTenant === "valem" ? "opacity-100 scale-100" : "opacity-0 scale-95 pointer-events-none"
                }`}
              />
            </div>
            <h2 className="text-xl md:text-3xl font-extrabold tracking-tight text-foreground mb-1.5 md:mb-2.5">
              Boas-vindas de volta
            </h2>
            <p className="text-xs md:text-sm text-muted-foreground leading-relaxed">
              {activeTenant === "valem"
                ? "Valentina separou leads quentes para você"
                : "Fagner separou leads quentes para você"}
            </p>
          </div>

          {/* Seletor Explícito de Empresa / Tenant */}
          <div className="mb-3.5 md:mb-4">
            <label className="block text-[10px] font-extrabold uppercase text-muted-foreground tracking-wider mb-1.5 text-center md:text-left">
              Selecione a Empresa
            </label>
            <div className="grid grid-cols-2 gap-2 p-1 bg-muted/50 border border-border rounded-xl">
              <button
                type="button"
                onClick={() => setSelectedTenant("tecfag")}
                className={`flex items-center justify-center gap-2 min-h-11 md:min-h-0 py-2.5 px-3 rounded-lg text-xs font-bold transition-all duration-300 cursor-pointer ${
                  selectedTenant === "tecfag"
                    ? "bg-[#df3d3d] text-white shadow-md shadow-red-500/20"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${selectedTenant === "tecfag" ? "bg-white" : "bg-red-500"}`} />
                Tecfag
              </button>
              <button
                type="button"
                onClick={() => setSelectedTenant("valem")}
                className={`flex items-center justify-center gap-2 min-h-11 md:min-h-0 py-2.5 px-3 rounded-lg text-xs font-bold transition-all duration-300 cursor-pointer ${
                  selectedTenant === "valem"
                    ? "bg-[#2dc4a0] text-white shadow-md shadow-emerald-500/20"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${selectedTenant === "valem" ? "bg-white" : "bg-emerald-500"}`} />
                Valem
              </button>
            </div>
          </div>

          {/* Formulário */}
          <form onSubmit={handleSubmit} className="space-y-3 md:space-y-4">
            
            {/* Input E-mail */}
            <div className="relative border border-border rounded-xl px-4 py-2 md:px-4 md:py-2.5 bg-muted/30 transition-all duration-500 focus-within:border-[var(--primary)] focus-within:ring-2 focus-within:ring-[var(--primary)]/10">
              <label htmlFor="login-email" className="block text-[10px] font-extrabold uppercase text-muted-foreground tracking-wider mb-0.5">
                E-mail
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                inputMode="email"
                value={email}
                onChange={(e) => handleEmailChange(e.target.value)}
                placeholder={activeTenant === "valem" ? "atendente@valem.com.br" : "exemplo@tecfag.com.br"}
                required
                disabled={isLoading}
                className="block w-full text-sm text-foreground bg-transparent border-0 p-0 focus:ring-0 focus:outline-none placeholder:text-muted-foreground/50 transition-all duration-500"
              />
            </div>

            {/* Input Senha */}
            <div className="relative border border-border rounded-xl pl-4 pr-1.5 py-1.5 md:px-4 md:py-2.5 bg-muted/30 transition-all duration-500 focus-within:border-[var(--primary)] focus-within:ring-2 focus-within:ring-[var(--primary)]/10">
              <label htmlFor="login-password" className="block text-[10px] font-extrabold uppercase text-muted-foreground tracking-wider mb-0.5">
                Senha
              </label>
              <div className="flex items-center">
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  disabled={isLoading}
                  className="block w-full text-sm text-foreground bg-transparent border-0 p-0 focus:ring-0 focus:outline-none placeholder:text-muted-foreground/50 transition-all duration-500"
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                  onClick={() => setShowPassword(!showPassword)}
                  className="inline-flex items-center justify-center min-h-11 min-w-11 md:min-h-8 md:min-w-8 -my-1.5 md:my-0 rounded-lg text-muted-foreground hover:text-foreground focus:outline-none ml-1 transition-colors duration-500 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
                </button>
              </div>
            </div>

            {/* Esqueceu a Senha & Lembrar Dados de Acesso */}
            <div className="flex items-center justify-between gap-2 border-b border-line pb-1">
              <a
                href="https://teams.microsoft.com/l/chat/0/0?users=suporte2@tecfag.com.br&message=Olá,%20preciso%20de%20ajuda%20para%20recuperar%20minha%20senha%20no%20sistema."
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center min-h-11 text-xs font-bold text-[var(--primary)] hover:text-[var(--primary-hover)] transition-all duration-500"
              >
                Esqueceu a senha?
              </a>

              <div className="flex items-center gap-2">
                <span id="remember-access-label" className="text-xs text-muted-foreground font-medium">
                  Lembrar acesso
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={rememberMe}
                  aria-labelledby="remember-access-label"
                  aria-label="Lembrar dados de acesso"
                  onClick={() => setRememberMe(!rememberMe)}
                  className="inline-flex items-center justify-center min-h-11 min-w-11 cursor-pointer focus:outline-none"
                >
                  <span
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-all duration-500 ease-in-out ${
                      rememberMe ? "bg-[var(--primary)]" : "bg-muted"
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-500 ease-in-out ${
                        rememberMe ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </span>
                </button>
              </div>
            </div>

            {/* Botão Entrar */}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white text-sm font-bold min-h-12 py-3 px-4 rounded-xl md:rounded-2xl shadow-sm transition-all duration-500 ease-in-out focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/50 focus:ring-offset-2 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer mt-2 md:mt-6"
            >
              {isLoading ? "Entrando..." : "Entrar"}
            </button>
          </form>

          {/* Divisor OU */}
          <div className="flex items-center my-2.5 md:my-6">
            <div className="flex-1 h-[1px] bg-line"></div>
            <span className="px-3.5 text-[10px] font-extrabold text-muted-foreground uppercase tracking-wider">
              ou
            </span>
            <div className="flex-1 h-[1px] bg-line"></div>
          </div>

          {/* Botão Teams */}
          <a
            href="https://teams.microsoft.com/l/chat/0/0?users=suporte2@tecfag.com.br"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full flex items-center justify-center gap-3 bg-muted hover:bg-muted/80 text-foreground text-sm font-bold min-h-11 py-2.5 md:py-3.5 px-4 rounded-xl md:rounded-2xl border border-border transition-all duration-500 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:ring-offset-1 cursor-pointer decoration-none"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="currentColor" className="text-[#6264A7] transition-colors duration-500" viewBox="0 0 16 16">
              <path d="M9.186 4.797a2.42 2.42 0 1 0-2.86-2.448h1.178c.929 0 1.682.753 1.682 1.682zm-4.295 7.738h2.613c.929 0 1.682-.753 1.682-1.682V5.58h2.783a.7.7 0 0 1 .682.716v4.294a4.197 4.197 0 0 1-4.093 4.293c-1.618-.04-3-.99-3.667-2.35Zm10.737-9.372a1.674 1.674 0 1 1-3.349 0 1.674 1.674 0 0 1 3.349 0m-2.238 9.488-.12-.002a5.2 5.2 0 0 0 .381-2.07V6.306a1.7 1.7 0 0 0-.15-.725h1.792c.39 0 .707.317.707.707v3.765a2.6 2.6 0 0 1-2.598 2.598z"/>
              <path d="M.682 3.349h6.822c.377 0 .682.305.682.682v6.822a.68.68 0 0 1-.682.682H.682A.68.68 0 0 1 0 10.853V4.03c0-.377.305-.682.682-.682Zm5.206 2.596v-.72h-3.59v.72h1.357V9.66h.87V5.945z"/>
            </svg>
            <span>Suporte no Teams</span>
          </a>

          {/* Cadastro */}
          <div className="text-center mt-2 md:mt-8">
            <p className="text-xs text-muted-foreground font-medium flex items-center justify-center">
              <span>Não tem uma conta?</span>
              <a
                href="https://teams.microsoft.com/l/chat/0/0?users=suporte2@tecfag.com.br&message=Olá,%20gostaria%20de%20solicitar%20a%20criação%20de%20uma%20conta%20de%20operador%20no%20sistema."
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center min-h-11 px-1.5 font-bold text-[var(--primary)] hover:text-[var(--primary-hover)] transition-all duration-500 ml-0.5"
              >
                Cadastre-se
              </a>
            </p>
          </div>

        </motion.div>
      </motion.div>
    </div>
  );
}
