import { Outlet, Link, createRootRoute, HeadContent, Scripts, useRouterState } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Component, useEffect, useState, type ReactNode } from "react";


import { LogOut, Moon, Sun } from "lucide-react";
import { SCRIPT_TEMA, useTema } from "@/lib/tema";
import appCss from "../styles.css?url";
import { AbasDaTela, MenuTopo, crumbDaRota } from "@/components/AppSidebar";
import { Toaster } from "@/components/ui/sonner";
import { AuthGate } from "@/components/AuthGate";
import { AvisoSiteAntigo } from "@/components/AvisoSiteAntigo";
import { useLogoutInatividade } from "@/hooks/useLogoutInatividade";
import { useAuth } from "@/hooks/useAuth";
import { PerfilProvider } from "@/hooks/usePerfil";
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

function AppShell() {
  const { user, signOut } = useAuth();
  // Sessão do Supabase se renova sozinha: sem isto ninguém nunca é desconectado.
  // Só age fora do expediente (18h–7h) para não derrubar a bancada no meio do dia.
  useLogoutInatividade(signOut);
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const { titulo } = crumbDaRota(pathname);
  // Título da aba = tela atual (várias abas do sistema abertas ficam distinguíveis).
  useEffect(() => {
    document.title = titulo ? `${titulo} · Ottz Commerce` : "Ottz Commerce";
  }, [titulo]);
  const email = user?.email ?? "";
  // Menu em barra no topo (02/dez/2026, decisão do dono) — ver MenuTopo.
  return (
    <div className="min-h-screen flex w-full flex-col bg-background">
      <MenuTopo
        direita={
          <>
            <BotaoTema />
            {user && (
              <Button variant="ghost" size="sm" onClick={() => signOut()} title={email ? `Sair (${email})` : "Sair"}>
                <LogOut className="h-4 w-4" />
                <span className="ml-1.5 hidden sm:inline">Sair</span>
              </Button>
            )}
          </>
        }
      />
      <div className="flex-1 flex flex-col min-w-0">
        <main className="flex-1 min-w-0">
          <PerfilGate>
            <AbasDaTela />
            <RouteErrorBoundary key={pathname}>
              <Outlet />
            </RouteErrorBoundary>
          </PerfilGate>
        </main>
      </div>
    </div>
  );
}
