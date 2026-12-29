import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BarChart3,
  Factory,
  Calculator,
  Megaphone,
  Wallet,
  TrendingUp,
  LayoutDashboard,
  Receipt,
  ClipboardCheck,
  Boxes,
  PackageCheck,
  Tv,
  ShoppingCart,
  Store,
  Target,
  AlertTriangle,
  Truck,
  FileBarChart,
  FileText,
  Warehouse,
  PackagePlus,
  RotateCcw,
  Zap,
  Telescope,
  UsersRound,
  Mail,
  MessageCircle,
  Users,
  ListChecks,
  ChevronDown,
  Sparkles,
  Wand2,
  ImageIcon,
  Star,
  Search,
  Menu as MenuIcon,
  type LucideIcon,
} from "lucide-react";
import { usePerfil } from "@/hooks/usePerfil";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { cn } from "@/lib/utils";

export interface NavAba {
  nome: string;
  url: string;
}
export interface NavItem {
  title: string;
  url: string;
  icon: LucideIcon;
  modulo: string;
  badgeKey?: "anomalias";
  // Telas que viraram ABAS deste item (14/out/2026, pedido do dono: menu menor). A 1ª é a
  // própria `url`. Cada tela segue sendo uma rota (filtros na URL, links antigos valem);
  // a barra de abas aparece no topo do conteúdo (AbasDaTela, no __root).
  abas?: NavAba[];
}
export interface NavGroup {
  label: string;
  curto: string; // nome do módulo na barra do topo
  cor: string; // cor do grupo no menu (rótulo, barra e ícones) — contraste sobre o fundo escuro
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Visão",
    curto: "Visão",
    cor: "#38BDF8",
    items: [
      { title: "Dashboard", url: "/", icon: LayoutDashboard, modulo: "dashboard" },
      { title: "Vendas por produto", url: "/vendas", icon: BarChart3, modulo: "dashboard" },
      { title: "Decisões", url: "/decisoes", icon: ListChecks, modulo: "todos" },
      { title: "Relatórios", url: "/relatorios", icon: FileText, modulo: "dashboard" },
      { title: "Metas", url: "/metas", icon: Target, modulo: "dashboard" },
      { title: "Tendências", url: "/tendencias", icon: TrendingUp, modulo: "dashboard" },
      { title: "Anomalias", url: "/anomalias", icon: AlertTriangle, modulo: "dashboard", badgeKey: "anomalias" },
    ],
  },
  {
    label: "Pedidos & Operação",
    curto: "Operação",
    cor: "#FBBF24",
    items: [
      { title: "Pedidos Integrados", url: "/pedidos-integrados", icon: Boxes, modulo: "separacao" },
      { title: "Abastecimento", url: "/abastecimento", icon: Boxes, modulo: "galpao" },
      { title: "Pedidos B2B", url: "/pedidos-b2b", icon: Store, modulo: "financeiro" },
      { title: "Clientes B2B", url: "/clientes-b2b", icon: UsersRound, modulo: "financeiro" },
      { title: "Clientes B2C", url: "/clientes-b2c", icon: Users, modulo: "financeiro" },
      { title: "Entregas da loja", url: "/entregas-loja", icon: Truck, modulo: "galpao" },
      { title: "E-mail marketing", url: "/email-marketing", icon: Mail, modulo: "financeiro" },
      { title: "Tarefas", url: "/tarefas", icon: ListChecks, modulo: "livre" },
      {
        title: "Separação", url: "/separacao", icon: PackageCheck, modulo: "galpao",
        abas: [
          { nome: "Fila", url: "/separacao" },
          { nome: "Monitoramento", url: "/monitoramento" },
          { nome: "Histórico", url: "/historico-separacao" },
        ],
      },
      { title: "Monitor", url: "/monitor", icon: Tv, modulo: "tv" },
      {
        title: "Pedidos Shopee a enviar", url: "/a-enviar", icon: Truck, modulo: "galpao",
        abas: [
          { nome: "A enviar", url: "/a-enviar" },
          { nome: "Risco de cancelamento", url: "/risco-cancelamento" },
        ],
      },
      { title: "Estoque", url: "/estoque", icon: Boxes, modulo: "galpao" },
      { title: "Fulfillment", url: "/fulfillment", icon: Warehouse, modulo: "galpao" },
      { title: "Compras & Recebimento", url: "/compras", icon: PackagePlus, modulo: "galpao" },
      { title: "Produção", url: "/producao", icon: Factory, modulo: "galpao" },
      { title: "Devoluções", url: "/devolucoes", icon: RotateCcw, modulo: "devolucoes" },
      { title: "Central de Atendimento", url: "/atendimento", icon: MessageCircle, modulo: "devolucoes" },
      {
        title: "Equipe", url: "/processos", icon: ClipboardCheck, modulo: "galpao",
        abas: [
          { nome: "Manual de Operação", url: "/processos" },
          { nome: "Rotinas da Operação", url: "/rotinas" },
          { nome: "Registro de horas", url: "/registro-horas" },
        ],
      },
    ],
  },
  {
    label: "Mídia & Canais",
    curto: "Canais",
    cor: "#F472B6",
    items: [
      {
        title: "ADS", url: "/ads", icon: Megaphone, modulo: "ads",
        abas: [
          { nome: "Campanhas", url: "/ads" },
          { nome: "Saúde dos anúncios ML", url: "/saude-ml" },
        ],
      },
      { title: "Promoções", url: "/promocoes", icon: Zap, modulo: "ads" },
      { title: "Pesquisa de produtos", url: "/pesquisa-produtos", icon: Telescope, modulo: "ads" },
      { title: "Afiliados TikTok", url: "/afiliados-tiktok", icon: UsersRound, modulo: "ads" },
      { title: "Amazon", url: "/amazon", icon: ShoppingCart, modulo: "produtos" },
    ],
  },
  {
    label: "Financeiro",
    curto: "Finanças",
    cor: "#34D399",
    items: [
      { title: "Painel financeiro", url: "/financeiro", icon: FileBarChart, modulo: "financeiro" },
      { title: "DRE", url: "/dre", icon: FileBarChart, modulo: "financeiro" },
      { title: "Fluxo de Caixa", url: "/fluxo-caixa", icon: Wallet, modulo: "financeiro" },
      { title: "Contas a Pagar", url: "/contas-pagar", icon: Receipt, modulo: "financeiro" },
      {
        title: "Fiscal", url: "/notas-fiscais", icon: FileText, modulo: "financeiro",
        abas: [
          { nome: "Notas fiscais", url: "/notas-fiscais" },
          { nome: "Impostos", url: "/fiscal-impostos" },
          { nome: "Produtos", url: "/fiscal-produtos" },
          { nome: "Configuração", url: "/fiscal-config" },
        ],
      },
      { title: "Reprocessar CMV", url: "/reprocessar-cmv", icon: Calculator, modulo: "financeiro" },
    ],
  },
  {
    label: "IA · Anúncios",
    curto: "IA",
    cor: "oklch(0.8 0.12 300)",
    items: [
      { title: "Anúncios", url: "/ia/anuncios", icon: Wand2, modulo: "ia" },
      { title: "Peças da marca", url: "/ia/pecas", icon: ImageIcon, modulo: "ia" },
      {
        title: "Configuração da IA", url: "/ia/prompts", icon: Sparkles, modulo: "ia",
        abas: [
          { nome: "Prompts", url: "/ia/prompts" },
          { nome: "Contextos", url: "/ia/contextos" },
        ],
      },
    ],
  },
  {
    label: "Administração",
    curto: "Admin",
    cor: "#A78BFA",
    items: [
      { title: "Usuários e acessos", url: "/usuarios", icon: Users, modulo: "todos" },
    ],
  },
];

export const CHAVE_FAVORITOS = "menu.favoritos";
export const COR_FAVORITOS = "#FACC15";
export const CHAVE_ORDEM = "menu.ordem";

// Ordem do menu escolhida pela pessoa (26/nov/2026, pedido do dono): grupos e itens
// arrastáveis, item pode ir para outro grupo. Fica neste navegador, como os favoritos.
export type OrdemMenu = { grupos: string[]; itens: Record<string, string[]> };

export function aplicarOrdem(ordem: OrdemMenu | null): NavGroup[] {
  if (!ordem) return NAV_GROUPS;
  const porUrl = new Map<string, NavItem>();
  NAV_GROUPS.forEach((g) => g.items.forEach((it) => porUrl.set(it.url, it)));
  const usados = new Set<string>();
  const labels = [
    ...ordem.grupos.filter((l) => NAV_GROUPS.some((g) => g.label === l)),
    ...NAV_GROUPS.map((g) => g.label).filter((l) => !ordem.grupos.includes(l)),
  ];
  const grupos = labels.map((l) => {
    const base = NAV_GROUPS.find((g) => g.label === l)!;
    const items: NavItem[] = [];
    for (const u of ordem.itens[l] ?? []) {
      const it = porUrl.get(u);
      if (it && !usados.has(u)) { items.push(it); usados.add(u); }
    }
    return { ...base, items };
  });
  // item novo (ou que não estava na ordem salva) fica no grupo de origem, no fim
  NAV_GROUPS.forEach((g) => g.items.forEach((it) => {
    if (!usados.has(it.url)) grupos.find((x) => x.label === g.label)!.items.push(it);
  }));
  return grupos;
}
type Local = { grupo: NavGroup; item: NavItem; aba: NavAba | null };

/** Item (e aba) da rota atual: a url mais longa que casa ganha ("/produtos-margem" ≠ "/produtos"). */
export function localizarRota(pathname: string): Local | null {
  let melhor: (Local & { len: number }) | null = null;
  for (const g of NAV_GROUPS) {
    for (const it of g.items) {
      const alvos: Array<{ url: string; aba: NavAba | null }> = it.abas?.length
        ? it.abas.map((a) => ({ url: a.url, aba: a }))
        : [{ url: it.url, aba: null }];
      for (const a of alvos) {
        const casa = a.url === "/" ? pathname === "/" : pathname.startsWith(a.url);
        if (casa && (!melhor || a.url.length > melhor.len)) melhor = { grupo: g, item: it, aba: a.aba, len: a.url.length };
      }
    }
  }
  return melhor;
}

// Título + grupo da rota atual (usado no header do shell).
export function crumbDaRota(pathname: string): { grupo: string; titulo: string } {
  const l = localizarRota(pathname);
  if (!l) return { grupo: "Ottz Commerce", titulo: "Painel" };
  const primeira = !l.aba || l.aba.url === l.item.abas?.[0]?.url;
  return { grupo: l.grupo.label, titulo: primeira ? l.item.title : `${l.item.title} · ${l.aba!.nome}` };
}

/** Barra de abas no topo do conteúdo quando a tela atual é uma aba de um item do menu. */
export function AbasDaTela() {
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const l = localizarRota(pathname);
  if (!l?.aba || !l.item.abas) return null;
  return (
    <div className="px-6 md:px-8 pt-4">
      <div className="inline-flex h-10 max-w-full items-center gap-1 overflow-x-auto rounded-md border border-input bg-card p-1 text-foreground">
        {l.item.abas.map((a) => {
          const ativo = a.url === l.aba!.url;
          return (
            <Link
              key={a.url}
              to={a.url}
              className={cn(
                "inline-flex items-center whitespace-nowrap rounded-sm px-4 py-1.5 text-sm font-medium transition-all",
                ativo ? "bg-primary text-primary-foreground font-semibold" : "hover:bg-accent",
              )}
            >
              {a.nome}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

export function lerLocal<T>(chave: string, padrao: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(chave) ?? "null");
    return v ?? padrao;
  } catch {
    return padrao;
  }
}
export function gravarLocal(chave: string, valor: unknown) {
  try {
    localStorage.setItem(chave, JSON.stringify(valor));
  } catch {
    /* sem armazenamento: só não lembra */
  }
}

/** Contagem de anomalias de severidade alta (selo no item Anomalias), relida a cada 5 min. */
export function useAnomaliasAltas() {
  const [anomaliasCount, setAnomaliasCount] = useState(0);
  useEffect(() => {
    let cancel = false;
    const buscar = async () => {
      try {
        const { count } = await supabaseExternal
          .from("view_anomalias")
          .select("*", { count: "exact", head: true })
          .eq("severidade", "alta");
        if (!cancel && typeof count === "number") setAnomaliasCount(count);
      } catch {
        /* silencioso */
      }
    };
    void buscar();
    const interval = setInterval(() => void buscar(), 5 * 60 * 1000);
    return () => { cancel = true; clearInterval(interval); };
  }, []);
  return anomaliasCount;
}

const TODOS = "__todos";
export const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Cores da barra do topo: escura nos dois temas (como o Tiny), as cores dos grupos aparecem nela.
export const TB = { bg: "#151A21", txt: "#D5DBE4", txt2: "#9AA3B2", hv: "#262C36", on: "#2F3642" };

type Achado = { item: NavItem; aba: NavAba | null; grupo: NavGroup };

/**
 * Menu do app em barra no topo (02/dez/2026, decisão do dono: "barra no topo, mas mantenha
 * alguns favoritos para acesso rápido"). Linha escura: módulos (cada um abre um quadro com as
 * telas e as abas), busca de telas (Ctrl+K) e o que o shell passar à direita. Linha clara:
 * onde a pessoa está + os favoritos como atalhos. Mede a própria altura e publica em
 * `--topo` no <html> — o que for sticky nas telas usa `top: var(--topo)`.
 */
export function MenuTopo({ direita }: { direita?: ReactNode }) {
  const currentPath = useRouterState({ select: (router) => router.location.pathname });
  const navigate = useNavigate();
  const { temAcesso } = usePerfil();

  const [favoritos, setFavoritos] = useState<string[]>([]);
  const [ordem, setOrdem] = useState<OrdemMenu | null>(null);
  const [carregado, setCarregado] = useState(false);
  const [aberto, setAberto] = useState<string | null>(null);
  const [posQuadro, setPosQuadro] = useState(0);
  const [q, setQ] = useState("");
  const [buscaAberta, setBuscaAberta] = useState(false);
  const [sel, setSel] = useState(0);
  const caixaRef = useRef<HTMLDivElement>(null);
  const linha1Ref = useRef<HTMLDivElement>(null);
  const buscaRef = useRef<HTMLInputElement>(null);
  const tempo = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const f = lerLocal<string[]>(CHAVE_FAVORITOS, []);
    setFavoritos(Array.isArray(f) ? f.filter((x) => typeof x === "string") : []);
    const o = lerLocal<OrdemMenu | null>(CHAVE_ORDEM, null);
    setOrdem(o && Array.isArray(o.grupos) && o.itens && typeof o.itens === "object" ? o : null);
    setCarregado(true);
  }, []);
  useEffect(() => {
    if (carregado) gravarLocal(CHAVE_FAVORITOS, favoritos);
  }, [favoritos, carregado]);

  // altura do topo para as telas com cabeçalho grudado
  useEffect(() => {
    const el = caixaRef.current;
    if (!el) return;
    const pub = () => document.documentElement.style.setProperty("--topo", `${Math.round(el.getBoundingClientRect().height)}px`);
    pub();
    const ro = new ResizeObserver(pub);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // trocar de tela fecha tudo
  useEffect(() => {
    setAberto(null);
    setBuscaAberta(false);
    setQ("");
  }, [currentPath]);

  // fora do menu / Esc fecha; Ctrl+K abre a busca
  useEffect(() => {
    const clique = (e: MouseEvent) => {
      if (caixaRef.current && !caixaRef.current.contains(e.target as Node)) {
        setAberto(null);
        setBuscaAberta(false);
      }
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setAberto(null); setBuscaAberta(false); setQ(""); buscaRef.current?.blur(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAberto(null);
        buscaRef.current?.focus();
        setBuscaAberta(true);
      }
    };
    document.addEventListener("mousedown", clique);
    document.addEventListener("keydown", tecla);
    return () => { document.removeEventListener("mousedown", clique); document.removeEventListener("keydown", tecla); };
  }, []);

  const anomaliasCount = useAnomaliasAltas();

  const grupos = aplicarOrdem(ordem)
    .map((g) => ({ ...g, items: g.items.filter((it) => temAcesso(it.modulo)) }))
    .filter((g) => g.items.length > 0);
  const local = localizarRota(currentPath);
  const { grupo: crumbGrupo, titulo } = crumbDaRota(currentPath);
  const badgeDe = (it: NavItem) => (it.badgeKey === "anomalias" && anomaliasCount ? anomaliasCount : null);

  const alternarFavorito = (url: string) =>
    setFavoritos((f) => (f.includes(url) ? f.filter((x) => x !== url) : [...f, url]));
  const todos = grupos.flatMap((g) => g.items.map((it) => ({ it, g })));
  const favs = favoritos.map((u) => todos.find((x) => x.it.url === u)).filter((x): x is { it: NavItem; g: NavGroup } => !!x);

  // busca: telas e abas, sem acento
  const termo = semAcento(q.trim());
  const achados: Achado[] = [];
  if (termo) {
    for (const g of grupos) for (const it of g.items) {
      if (semAcento(it.title).includes(termo)) achados.push({ item: it, aba: null, grupo: g });
      for (const a of it.abas ?? []) {
        if (a.url === it.url && semAcento(it.title).includes(termo)) continue;
        if (semAcento(a.nome).includes(termo)) achados.push({ item: it, aba: a, grupo: g });
      }
    }
  }
  const irPara = (url: string) => {
    setBuscaAberta(false);
    setQ("");
    buscaRef.current?.blur();
    void navigate({ to: url });
  };

  const abrir = (label: string, botao: HTMLElement) => {
    const base = linha1Ref.current?.getBoundingClientRect().left ?? 0;
    setPosQuadro(botao.getBoundingClientRect().left - base);
    setAberto(label);
    setBuscaAberta(false);
  };
  const cancelarTempo = () => { if (tempo.current) clearTimeout(tempo.current); tempo.current = null; };

  const grupoAberto = grupos.find((g) => g.label === aberto) ?? null;
  const larguraQuadro = aberto === TODOS ? 420 : grupoAberto && grupoAberto.items.length > 4 ? 600 : 340;

  const itemDoQuadro = (it: NavItem) => {
    const ativo = local?.item === it;
    const fav = favoritos.includes(it.url);
    const badge = badgeDe(it);
    return (
      <div key={it.url} className="group py-0.5">
        <div className={cn("flex items-center rounded-lg", ativo ? "bg-accent text-accent-foreground" : "hover:bg-muted")}>
          <Link to={it.url} className={cn("flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-[14px]", ativo && "font-semibold")}>
            <it.icon className="h-4 w-4 shrink-0" style={{ color: ativo ? "currentColor" : undefined }} />
            <span className="min-w-0 flex-1">{it.title}</span>
            {badge != null && (
              <span className="rounded-full bg-[var(--sb-badge-bg)] px-1.5 text-[10.5px] font-bold text-[color:var(--sb-badge-t)]">{badge > 99 ? "99+" : badge}</span>
            )}
          </Link>
          <button
            type="button"
            onClick={() => alternarFavorito(it.url)}
            title={fav ? "Tirar do acesso rápido" : "Pôr no acesso rápido"}
            aria-label={fav ? "Tirar do acesso rápido" : "Pôr no acesso rápido"}
            className={cn("mr-1 rounded p-1.5 transition-opacity", fav ? "opacity-100" : "opacity-0 focus:opacity-100 group-hover:opacity-100")}
          >
            <Star className="h-3.5 w-3.5" style={{ color: fav ? COR_FAVORITOS : undefined }} fill={fav ? COR_FAVORITOS : "none"} />
          </button>
        </div>
        {it.abas && it.abas.length > 1 && (
          <div className="ml-[34px] flex flex-wrap gap-x-1 pb-1">
            {it.abas.map((a) => (
              <Link
                key={a.url}
                to={a.url}
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground",
                  local?.aba?.url === a.url && "font-semibold text-foreground",
                )}
              >
                {a.nome}
              </Link>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={caixaRef} className="sticky top-0 z-40" onMouseLeave={() => { cancelarTempo(); if (aberto) tempo.current = setTimeout(() => setAberto(null), 280); }} onMouseEnter={cancelarTempo}>
      {/* Linha 1: módulos */}
      <div ref={linha1Ref} className="relative flex h-12 items-center gap-1 px-3 md:px-5" style={{ background: TB.bg, color: TB.txt }}>
        <Link to="/" className="mr-2 flex shrink-0 items-center gap-2.5" title="Ottz Commerce">
          <span className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-primary text-[14px] font-bold text-white">O</span>
          <span className="hidden text-[13.5px] font-semibold tracking-tight text-white xl:inline">Ottz Commerce</span>
        </Link>
        <button
          type="button"
          aria-expanded={aberto === TODOS}
          onClick={(e) => (aberto === TODOS ? setAberto(null) : abrir(TODOS, e.currentTarget))}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13.5px] font-semibold md:hidden"
          style={{ background: aberto === TODOS ? TB.on : undefined, color: "#FFFFFF" }}
        >
          <MenuIcon className="h-4 w-4" />
          Menu
        </button>
        <div className="flex-1 md:hidden" />
        <nav className="hidden min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] md:flex">
          {grupos.map((g) => {
            const on = aberto === g.label;
            const atual = local?.grupo.label === g.label;
            const badge = g.items.reduce((s, it) => s + (badgeDe(it) ?? 0), 0);
            return (
              <button
                key={g.label}
                type="button"
                aria-expanded={on}
                onClick={(e) => (on ? setAberto(null) : abrir(g.label, e.currentTarget))}
                onMouseEnter={(e) => {
                  cancelarTempo();
                  const b = e.currentTarget;
                  tempo.current = setTimeout(() => abrir(g.label, b), aberto ? 60 : 160);
                }}
                className="relative flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13.5px] font-semibold transition-colors"
                style={{ background: on ? TB.on : undefined, color: on || atual ? "#FFFFFF" : TB.txt }}
                onMouseOver={(e) => { if (!on) e.currentTarget.style.background = TB.hv; }}
                onMouseOut={(e) => { if (!on) e.currentTarget.style.background = ""; }}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: g.cor }} />
                {g.curto}
                {badge > 0 && (
                  <span className="rounded-full bg-[#E5484D] px-1.5 text-[10px] font-bold leading-4 text-white">{badge > 99 ? "99+" : badge}</span>
                )}
                <ChevronDown className={cn("h-3.5 w-3.5 opacity-70 transition-transform", on && "rotate-180")} />
                {atual && <span className="absolute inset-x-2.5 -bottom-[7px] h-[3px] rounded-full" style={{ background: g.cor }} />}
              </button>
            );
          })}
        </nav>

        {/* Busca */}
        <div className="relative ml-1 shrink-0">
          <label className="flex h-8 w-[150px] items-center gap-2 rounded-lg px-2.5 md:w-[230px]" style={{ background: TB.hv, color: TB.txt2 }}>
            <Search className="h-4 w-4 shrink-0" />
            <input
              ref={buscaRef}
              value={q}
              onChange={(e) => { setQ(e.target.value); setSel(0); setBuscaAberta(true); setAberto(null); }}
              onFocus={() => { setBuscaAberta(true); setAberto(null); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, achados.length - 1)); }
                if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
                if (e.key === "Enter" && achados[sel]) irPara((achados[sel].aba ?? achados[sel].item).url);
              }}
              placeholder="Buscar tela"
              aria-label="Buscar tela"
              className="w-full min-w-0 bg-transparent text-[13.5px] text-white outline-none placeholder:text-[#9AA3B2]"
            />
            <kbd className="hidden whitespace-nowrap rounded border border-white/15 px-1 text-[10px] md:inline">Ctrl K</kbd>
          </label>
          {buscaAberta && termo && (
            <div className="absolute right-0 top-10 z-50 w-[min(360px,calc(100vw-24px))] overflow-hidden rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl">
              {achados.length === 0 ? (
                <p className="px-3 py-2 text-[13px] text-muted-foreground">Nenhuma tela com “{q.trim()}”.</p>
              ) : (
                achados.slice(0, 12).map((a, i) => {
                  const url = (a.aba ?? a.item).url;
                  return (
                    <button
                      key={url + i}
                      type="button"
                      onMouseEnter={() => setSel(i)}
                      onClick={() => irPara(url)}
                      className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13.5px]", i === sel && "bg-accent text-accent-foreground")}
                    >
                      <a.item.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        {a.item.title}
                        {a.aba && <span className="text-muted-foreground"> · {a.aba.nome}</span>}
                      </span>
                      <span className="shrink-0 text-[11.5px] text-muted-foreground">{a.grupo.curto}</span>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
        <div className="ml-1 flex shrink-0 items-center gap-1 [&_button]:text-[#D5DBE4] [&_button:hover]:bg-[#262C36] [&_button:hover]:text-white">{direita}</div>

        {aberto === TODOS && (
          <div className="absolute left-2 right-2 top-12 z-50 max-h-[75vh] overflow-y-auto rounded-b-xl border border-t-0 border-border bg-popover pb-2 text-popover-foreground shadow-xl">
            {grupos.map((g) => (
              <div key={g.label}>
                <div className="flex items-center gap-2 px-4 pb-1 pt-3 text-[12px] font-bold text-muted-foreground">
                  <span className="h-2 w-2 rounded-full" style={{ background: g.cor }} />
                  {g.label}
                </div>
                <div className="px-2">{g.items.map(itemDoQuadro)}</div>
              </div>
            ))}
          </div>
        )}

        {/* Quadro do módulo */}
        {grupoAberto && (
          <div
            className="absolute top-12 z-50 overflow-hidden rounded-b-xl border border-t-0 border-border bg-popover text-popover-foreground shadow-xl"
            style={{
              width: `min(${larguraQuadro}px, calc(100vw - 16px))`,
              left: `clamp(8px, ${posQuadro}px, calc(100vw - ${larguraQuadro}px - 8px))`,
            }}
          >
            <div className="h-[3px]" style={{ background: grupoAberto.cor }} />
            <div className="px-4 pb-1 pt-3 text-[12px] font-bold text-muted-foreground">{grupoAberto.label}</div>
            <div className={cn("grid gap-x-2 px-2 pb-2", grupoAberto.items.length > 4 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1")}>
              {grupoAberto.items.map(itemDoQuadro)}
            </div>
          </div>
        )}
      </div>

      {/* Linha 2: onde estou + acesso rápido */}
      <div className="flex min-h-[56px] flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border bg-background/90 px-4 py-2 backdrop-blur md:px-8">
        <div className="flex min-w-0 max-w-full flex-col gap-0.5">
          <div className="text-[11.5px] font-medium text-muted-foreground">{crumbGrupo}</div>
          <h1 className="truncate text-[19px] font-semibold leading-tight tracking-tight text-foreground">{titulo}</h1>
        </div>
        <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto md:ml-auto [scrollbar-width:none]">
          {favs.length > 0 && (
            <span className="flex shrink-0 items-center gap-1 pr-1 text-[11.5px] font-medium text-muted-foreground">
              <Star className="h-3.5 w-3.5" style={{ color: COR_FAVORITOS }} fill={COR_FAVORITOS} />
              <span className="hidden lg:inline">Acesso rápido</span>
            </span>
          )}
          {favs.map(({ it }) => {
            const ativo = local?.item === it;
            return (
              <Link
                key={it.url}
                to={it.url}
                title={it.title}
                className={cn(
                  "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors",
                  ativo ? "border-primary bg-primary text-primary-foreground" : "border-input bg-card text-foreground hover:bg-muted",
                )}
              >
                <it.icon className="h-3.5 w-3.5 shrink-0" />
                {it.title}
              </Link>
            );
          })}
          {carregado && favs.length === 0 && (
            <span className="hidden text-[12px] text-muted-foreground md:inline">
              Para o acesso rápido: abra um módulo no topo e clique na estrela da tela.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
