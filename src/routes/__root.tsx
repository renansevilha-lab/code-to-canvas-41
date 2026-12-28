import { Outlet, Link, createRootRoute, HeadContent, Scripts, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";


import { Check, LayoutPanelLeft, Moon, PanelLeft, PanelTop, PanelsTopLeft, Sun } from "lucide-react";
import { SCRIPT_TEMA, useTema } from "@/lib/tema";
import appCss from "../styles.css?url";
import { AbasDaTela, MenuTopo, crumbDaRota } from "@/components/AppSidebar";
import { MenuLateral } from "@/components/MenuLateral";
import { MenuTrilho } from "@/components/MenuTrilho";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toaster } from "@/components/ui/sonner";
import { AuthGate } from "@/components/AuthGate";
import { AvisoSiteAntigo } from "@/components/AvisoSiteAntigo";
import { useLogoutInatividade } from "@/hooks/useLogoutInatividade";
import { useAuth } from "@/hooks/useAuth";
import { PerfilProvider, usePerfil } from "@/hooks/usePerfil";
import { UsuarioLogado } from "@/components/UsuarioLogado";
import { PerfilGate } from "@/components/PerfilGate";
import { Button } from "@/components/ui/button";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Página não encontrada</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          A página que você procura não existe ou foi movida.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Voltar ao início
          </Link>
        </div>
      </div>
    </div>
  );
}

const FAVICON_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>" +
  "<rect width='64' height='64' rx='14' fill='#6E56CF'/>" +
  "<circle cx='32' cy='32' r='14' fill='none' stroke='white' stroke-width='7'/></svg>";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Ottz Commerce" },
      { name: "description", content: "Ottz Commerce — gestão de vendas, separação, compras e finanças multi-canal." },
      { name: "author", content: "Ottz Pet" },
      { property: "og:title", content: "Ottz Commerce" },
      { property: "og:description", content: "Gestão de vendas, separação, compras e finanças multi-canal." },
      { property: "og:type", content: "website" },
      { name: "robots", content: "noindex, nofollow" },
    ],
    links: [
      // Ícone da aba: o mesmo "O" roxo do menu lateral, embutido (sem arquivo).
      { rel: "icon", type: "image/svg+xml", href: `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}` },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Barlow+Condensed:wght@600;700&family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap",
      },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
});

// Boundary de render: impede que um erro em uma tela apague o app inteiro
// (tela branca). Mostra uma mensagem recuperável mantendo o shell/sidebar.
// Reseta ao trocar de rota (key={pathname} no uso).
class RouteErrorBoundary extends Component<{ children: ReactNode }, { erro: Error | null }> {
  state: { erro: Error | null } = { erro: null };
  static getDerivedStateFromError(erro: Error) {
    return { erro };
  }
  componentDidCatch(erro: Error) {
    // eslint-disable-next-line no-console
    console.error("[render] erro nesta tela:", erro);
  }
  render() {
    if (this.state.erro) {
      return (
        <div className="w-full px-6 md:px-8 py-20 flex flex-col items-center justify-center text-center gap-3">
          <div className="h-12 w-12 rounded-2xl bg-destructive/10 text-destructive flex items-center justify-center text-2xl font-semibold">!</div>
          <h2 className="text-lg font-semibold text-foreground">Algo deu errado nesta tela</h2>
          <p className="text-sm text-muted-foreground max-w-md">
            Um erro inesperado interrompeu o carregamento. Recarregue a página; se continuar, avise o suporte.
          </p>
          <p className="text-[11px] font-mono text-muted-foreground/70 max-w-lg break-words">{this.state.erro.message}</p>
          <Button size="sm" className="mt-2" onClick={() => window.location.reload()}>
            Recarregar
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SCRIPT_TEMA }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

// QueryClient criado UMA vez no nível de módulo — nunca recriado em re-render.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      refetchOnMount: false,
      refetchOnReconnect: false,
      staleTime: 5 * 60 * 1000,
      gcTime: 30 * 60 * 1000,
      retry: 1,
      placeholderData: (previousData: unknown) => previousData,
    },
  },
});

function RootComponent() {
  return (
    <QueryClientProvider client={queryClient}>
      <AvisoSiteAntigo />
      <AuthGate>
        <PerfilProvider>
          <AppShell />
        </PerfilProvider>
      </AuthGate>
      <ToasterComTema />
    </QueryClientProvider>
  );
}


function ToasterComTema() {
  const [tema] = useTema();
  return <Toaster position="top-right" richColors theme={tema === "escuro" ? "dark" : "light"} />;
}

function BotaoTema() {
  const [tema, setTema] = useTema();
  const escuro = tema === "escuro";
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setTema(escuro ? "claro" : "escuro")}
      title={escuro ? "Usar o tema claro" : "Usar o tema escuro"}
      aria-label={escuro ? "Usar o tema claro" : "Usar o tema escuro"}
      className="shrink-0 h-9 w-9"
    >
      {escuro ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
    </Button>
  );
}

type EstiloMenu = "topo" | "trilho" | "lateral";
const ESTILOS: Array<{ id: EstiloMenu; nome: string; desc: string; Icone: typeof PanelTop }> = [
  { id: "topo", nome: "Menu no topo", desc: "Módulos na barra de cima", Icone: PanelTop },
  { id: "trilho", nome: "Trilho com painel", desc: "Ícones à esquerda, telas no painel", Icone: LayoutPanelLeft },
  { id: "lateral", nome: "Menu lateral antigo", desc: "A lista de antes", Icone: PanelLeft },
];

// Escolha do menu (02/dez/2026, pedido do dono): topo (padrão), trilho com painel ou o lateral antigo.
function EscolhaMenu({ estilo, onTrocar }: { estilo: EstiloMenu; onTrocar: (e: EstiloMenu) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" title="Escolher o menu" aria-label="Escolher o menu" className="shrink-0 h-9 w-9">
          <PanelsTopLeft className="h-[18px] w-[18px]" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Como você quer o menu</DropdownMenuLabel>
        {ESTILOS.map(({ id, nome, desc, Icone }) => (
          <DropdownMenuItem key={id} onSelect={() => onTrocar(id)} className="gap-2.5 py-2">
            <Icone className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px] font-medium">{nome}</span>
              <span className="block text-[11.5px] text-muted-foreground">{desc}</span>
            </span>
            {estilo === id && <Check className="h-4 w-4 shrink-0 text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AppShell() {
  const { user, signOutLocal } = useAuth();
  // Sessão do Supabase se renova sozinha: sem isto ninguém nunca é desconectado.
  // 2 h parado de dia, 1 h à noite (18h–7h). No Monitor da TV, que fica ligado sem ninguém mexer, só à noite.
  // Exceção: login que só tem o módulo "tv" (o da TV da expedição) fica ligado sem interação.
  const { perfil } = usePerfil();
  const soTv = !!perfil && perfil.modulos.length > 0 && perfil.modulos.every((m) => m === "tv");
  // Só depois de ler o perfil: antes disso não dá para saber se é o login da TV.
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const noMonitor = pathname === "/monitor" || pathname.startsWith("/tv-expedicao");
  useLogoutInatividade(user && perfil && !soTv ? user.id : null, user?.last_sign_in_at, noMonitor, signOutLocal);
  const { grupo, titulo } = crumbDaRota(pathname);
  // Título da aba = tela atual (várias abas do sistema abertas ficam distinguíveis).
  useEffect(() => {
    document.title = titulo ? `${titulo} · Ottz Commerce` : "Ottz Commerce";
  }, [titulo]);
  const email = user?.email ?? "";

  // Menu em barra no topo (02/dez/2026, decisão do dono) — ver MenuTopo. O trilho com painel
  // (MenuTrilho) e o menu lateral de antes ficam como opção de cada pessoa ("menu.estilo" =
  // "trilho" | "lateral", neste navegador). Lido depois de montar para não divergir do SSR.
  const [estilo, setEstilo] = useState<EstiloMenu>("topo");
  const [navAberto, setNavAberto] = useState(true);
  useEffect(() => {
    try {
      const e = localStorage.getItem("menu.estilo");
      setEstilo(e === "lateral" || e === "trilho" ? e : "topo");
      setNavAberto(localStorage.getItem("nav.aberto") !== "0");
    } catch { /* noop */ }
  }, []);
  function trocarEstilo(novo: EstiloMenu) {
    setEstilo(novo);
    try { localStorage.setItem("menu.estilo", novo); } catch { /* noop */ }
  }
  function toggleNav() {
    setNavAberto((v) => {
      const nv = !v;
      try { localStorage.setItem("nav.aberto", nv ? "1" : "0"); } catch { /* noop */ }
      return nv;
    });
  }
  // no trilho e no menu lateral, o cabeçalho é que publica a altura em --topo (o MenuTopo faz isso sozinho)
  const cabecalhoRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = cabecalhoRef.current;
    if (estilo === "topo" || !el) return;
    const pub = () => document.documentElement.style.setProperty("--topo", `${Math.round(el.getBoundingClientRect().height)}px`);
    pub();
    const ro = new ResizeObserver(pub);
    ro.observe(el);
    return () => ro.disconnect();
  }, [estilo]);

  const usuarioLogado = user && (
    <UsuarioLogado key={user.id} id={user.id} avatarPath={(user.user_metadata?.avatar_path as string | undefined) ?? null} nome={perfil?.nome ?? null} email={email} administrador={!!perfil?.modulos.includes("todos")} onSair={() => void signOutLocal()} />
  );
  const conteudo = (
    <main className="flex-1 min-w-0">
      <PerfilGate>
        <AbasDaTela />
        <RouteErrorBoundary key={pathname}>
          <Outlet />
        </RouteErrorBoundary>
      </PerfilGate>
    </main>
  );

  // Monitor (TV): tela cheia, sem menu nem cabeçalho. Igualdade exata: "/monitoramento" é outra tela.
  if (noMonitor) {
    return (
      <PerfilGate>
        <RouteErrorBoundary key={pathname}>
          <Outlet />
        </RouteErrorBoundary>
      </PerfilGate>
    );
  }

  if (estilo === "lateral") {
    return (
      <div className="min-h-screen flex w-full bg-background">
        {navAberto && <MenuLateral onTrocar={() => trocarEstilo("topo")} />}
        <div className="flex-1 flex flex-col min-w-0">
          <header ref={cabecalhoRef} className="sticky top-0 z-30 flex items-center gap-3 border-b border-border px-8 py-3.5 bg-background/85 backdrop-blur">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleNav}
              title={navAberto ? "Recolher menu" : "Expandir menu"}
              aria-label={navAberto ? "Recolher menu" : "Expandir menu"}
              className="shrink-0 -ml-2 h-9 w-9"
            >
              <PanelLeft className="h-5 w-5" />
            </Button>
            <div className="flex-1 min-w-0 flex flex-col gap-0.5">
              <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground font-medium">
                <span>{grupo}</span>
                <span className="opacity-50">/</span>
                <span className="text-foreground">{titulo}</span>
              </div>
              <h1 className="text-[21px] font-semibold tracking-tight text-foreground leading-none">{titulo}</h1>
            </div>
            <EscolhaMenu estilo={estilo} onTrocar={trocarEstilo} />
            <BotaoTema />
            {usuarioLogado}
          </header>
          {conteudo}
        </div>
      </div>
    );
  }

  if (estilo === "trilho") {
    return (
      <div className="min-h-screen flex w-full bg-background">
        <MenuTrilho />
        <div className="flex-1 flex flex-col min-w-0">
          <header ref={cabecalhoRef} className="sticky top-0 z-30 flex items-center gap-3 border-b border-border px-4 md:px-8 py-3.5 bg-background/85 backdrop-blur">
            <div className="flex-1 min-w-0 flex flex-col gap-0.5">
              <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground font-medium">
                <span className="truncate">{grupo}</span>
                <span className="opacity-50">/</span>
                <span className="truncate text-foreground">{titulo}</span>
              </div>
              <h1 className="truncate text-[21px] font-semibold tracking-tight text-foreground leading-none">{titulo}</h1>
            </div>
            <EscolhaMenu estilo={estilo} onTrocar={trocarEstilo} />
            <BotaoTema />
            {usuarioLogado}
          </header>
          {conteudo}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex w-full flex-col bg-background">
      <MenuTopo
        direita={
          <>
            <EscolhaMenu estilo={estilo} onTrocar={trocarEstilo} />
            <BotaoTema />
            {usuarioLogado}
          </>
        }
      />
      <div className="flex-1 flex flex-col min-w-0">{conteudo}</div>
    </div>
  );
}
