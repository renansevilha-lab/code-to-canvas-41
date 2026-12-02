import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  LayoutDashboard,
  Megaphone,
  PackageCheck,
  Pin,
  PinOff,
  Search,
  Star,
  Users,
  Wallet,
  Wand2,
  X,
  type LucideIcon,
} from "lucide-react";
import { usePerfil } from "@/hooks/usePerfil";
import { cn } from "@/lib/utils";
import {
  CHAVE_FAVORITOS,
  CHAVE_ORDEM,
  COR_FAVORITOS,
  TB,
  aplicarOrdem,
  gravarLocal,
  lerLocal,
  localizarRota,
  semAcento,
  useAnomaliasAltas,
  type NavAba,
  type NavGroup,
  type NavItem,
  type OrdemMenu,
} from "@/components/AppSidebar";

// Ícone de cada módulo no trilho (pelo nome curto do grupo).
const ICONE_MODULO: Record<string, LucideIcon> = {
  "Visão": LayoutDashboard,
  "Operação": PackageCheck,
  "Canais": Megaphone,
  "Finanças": Wallet,
  "IA": Wand2,
  "Admin": Users,
};
const BUSCA = "__busca";
const FAVORITOS = "__favoritos";
const CHAVE_FIXO = "menu.trilho.fixo";
// no celular o painel sempre flutua (fixado, cobriria a tela toda)
const celular = () => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;

type Achado = { item: NavItem; aba: NavAba | null; grupo: NavGroup };

/**
 * Menu em trilho + painel (02/dez/2026, opção A das propostas, pedido do dono como 3ª escolha).
 * Trilho escuro à esquerda com Buscar, Favoritos e os módulos; clicar abre o painel com as
 * telas do módulo (nome inteiro, abas como sub-itens, estrela para favoritar). O painel pode
 * ficar FIXO (empurra o conteúdo; fica lembrado neste navegador) ou flutuar e fechar ao trocar
 * de tela. Mesmos favoritos, ordem e permissões dos outros menus.
 */
export function MenuTrilho() {
  const currentPath = useRouterState({ select: (r) => r.location.pathname });
  const navigate = useNavigate();
  const { temAcesso } = usePerfil();
  const anomalias = useAnomaliasAltas();

  const [favoritos, setFavoritos] = useState<string[]>([]);
  const [ordem, setOrdem] = useState<OrdemMenu | null>(null);
  const [carregado, setCarregado] = useState(false);
  const [fixo, setFixo] = useState(false);
  const [aberto, setAberto] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const caixaRef = useRef<HTMLDivElement>(null);
  const buscaRef = useRef<HTMLInputElement>(null);
  const fixoRef = useRef(false);
  const fixoAgora = () => fixoRef.current && !celular();

  const local = localizarRota(currentPath);
  const grupos = aplicarOrdem(ordem)
    .map((g) => ({ ...g, items: g.items.filter((it) => temAcesso(it.modulo)) }))
    .filter((g) => g.items.length > 0);

  useEffect(() => {
    const f = lerLocal<string[]>(CHAVE_FAVORITOS, []);
    setFavoritos(Array.isArray(f) ? f.filter((x) => typeof x === "string") : []);
    const o = lerLocal<OrdemMenu | null>(CHAVE_ORDEM, null);
    setOrdem(o && Array.isArray(o.grupos) && o.itens && typeof o.itens === "object" ? o : null);
    const fx = lerLocal<boolean>(CHAVE_FIXO, false) === true;
    setFixo(fx);
    fixoRef.current = fx;
    if (fx && !celular()) setAberto(localizarRota(window.location.pathname)?.grupo.label ?? FAVORITOS);
    setCarregado(true);
  }, []);
  useEffect(() => {
    if (carregado) gravarLocal(CHAVE_FAVORITOS, favoritos);
  }, [favoritos, carregado]);

  // trocar de tela: painel flutuante fecha; fixo continua
  useEffect(() => {
    if (!fixoAgora()) setAberto(null);
    setQ("");
  }, [currentPath]); // eslint-disable-line react-hooks/exhaustive-deps

  // clique fora / Esc fecham o flutuante; Ctrl+K abre a busca
  useEffect(() => {
    const clique = (e: MouseEvent) => {
      if (!fixoAgora() && caixaRef.current && !caixaRef.current.contains(e.target as Node)) setAberto(null);
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setQ("");
        if (!fixoAgora()) setAberto(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setAberto(BUSCA);
        setTimeout(() => buscaRef.current?.focus(), 0);
      }
    };
    document.addEventListener("mousedown", clique);
    document.addEventListener("keydown", tecla);
    return () => {
      document.removeEventListener("mousedown", clique);
      document.removeEventListener("keydown", tecla);
    };
  }, [fixo]);

  const alternar = (modo: string) => {
    if (aberto === modo && !fixoAgora()) setAberto(null);
    else setAberto(modo);
    if (modo === BUSCA) setTimeout(() => buscaRef.current?.focus(), 0);
  };
  const alternarFixo = () => {
    const nv = !fixo;
    setFixo(nv);
    fixoRef.current = nv;
    gravarLocal(CHAVE_FIXO, nv);
    if (nv && !aberto) setAberto(local?.grupo.label ?? FAVORITOS);
  };
  const fechar = () => {
    if (fixo && !celular()) {
      setFixo(false);
      fixoRef.current = false;
      gravarLocal(CHAVE_FIXO, false);
    }
    setAberto(null);
  };

  const badgeDe = (it: NavItem) => (it.badgeKey === "anomalias" && anomalias ? anomalias : null);
  const alternarFavorito = (url: string) =>
    setFavoritos((f) => (f.includes(url) ? f.filter((x) => x !== url) : [...f, url]));
  const todos = grupos.flatMap((g) => g.items.map((it) => ({ it, g })));
  const favs = favoritos
    .map((u) => todos.find((x) => x.it.url === u))
    .filter((x): x is { it: NavItem; g: NavGroup } => !!x);

  const termo = semAcento(q.trim());
  const achados: Achado[] = [];
  if (termo) {
    for (const g of grupos)
      for (const it of g.items) {
        if (semAcento(it.title).includes(termo)) achados.push({ item: it, aba: null, grupo: g });
        for (const a of it.abas ?? []) {
          if (a.url === it.url && semAcento(it.title).includes(termo)) continue;
          if (semAcento(a.nome).includes(termo)) achados.push({ item: it, aba: a, grupo: g });
        }
      }
  }
  const irPara = (url: string) => {
    setQ("");
    if (!fixoAgora()) setAberto(null);
    else setAberto(localizarRota(url)?.grupo.label ?? null);
    void navigate({ to: url });
  };

  const linhaItem = (it: NavItem, cor: string) => {
    const ativo = local?.item === it;
    const fav = favoritos.includes(it.url);
    const badge = badgeDe(it);
    return (
      <div key={it.url} className="group">
        <div className={cn("flex items-center rounded-lg", ativo ? "bg-accent text-accent-foreground" : "hover:bg-muted")}>
          <Link to={it.url} className={cn("flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-[14px]", ativo && "font-semibold")}>
            <it.icon className="h-4 w-4 shrink-0" style={{ color: ativo ? "currentColor" : cor }} />
            <span className="min-w-0 flex-1">{it.title}</span>
            {badge != null && (
              <span className="rounded-full bg-[var(--sb-badge-bg)] px-1.5 text-[10.5px] font-bold text-[color:var(--sb-badge-t)]">
                {badge > 99 ? "99+" : badge}
              </span>
            )}
          </Link>
          <button
            type="button"
            onClick={() => alternarFavorito(it.url)}
            title={fav ? "Tirar dos favoritos" : "Pôr nos favoritos"}
            aria-label={fav ? "Tirar dos favoritos" : "Pôr nos favoritos"}
            className={cn("mr-1 rounded p-1.5 transition-opacity", fav ? "opacity-100" : "opacity-0 focus:opacity-100 group-hover:opacity-100")}
          >
            <Star className="h-3.5 w-3.5" style={{ color: fav ? COR_FAVORITOS : undefined }} fill={fav ? COR_FAVORITOS : "none"} />
          </button>
        </div>
        {it.abas && it.abas.length > 1 && (
          <div className="mb-1 ml-[22px] border-l border-border pl-3">
            {it.abas.map((a) => (
              <Link
                key={a.url}
                to={a.url}
                className={cn(
                  "block rounded-md px-2 py-1 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground",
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

  const grupoAberto = grupos.find((g) => g.label === aberto) ?? null;
  const tituloPainel = aberto === BUSCA ? "Buscar tela" : aberto === FAVORITOS ? "Favoritos" : grupoAberto?.label ?? "";

  const botaoTrilho = (chave: string, rotulo: string, Icone: LucideIcon, cor: string, opts?: { atual?: boolean; badge?: number }) => {
    const on = aberto === chave;
    return (
      <button
        key={chave}
        type="button"
        onClick={() => alternar(chave)}
        aria-expanded={on}
        title={rotulo}
        className="relative flex w-full flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] font-semibold leading-tight transition-colors"
        style={{ background: on ? TB.on : undefined, color: on || opts?.atual ? "#FFFFFF" : TB.txt }}
        onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = TB.hv; }}
        onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = ""; }}
      >
        {opts?.atual && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r" style={{ background: cor }} />}
        <Icone className="h-[19px] w-[19px]" style={{ color: cor }} />
        <span className="max-w-full truncate">{rotulo}</span>
        {!!opts?.badge && (
          <span className="absolute right-2 top-1.5 min-w-[16px] rounded-full bg-red-500 px-1 text-[9.5px] font-bold leading-[16px] text-white">
            {opts.badge > 99 ? "99+" : opts.badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div ref={caixaRef} className="sticky top-0 z-40 flex h-screen shrink-0">
      {/* Trilho */}
      <nav className="flex h-full w-[76px] shrink-0 flex-col items-center gap-1 overflow-y-auto px-1.5 py-2.5 [scrollbar-width:none] md:w-[84px]" style={{ background: TB.bg }}>
        <Link to="/" title="Ottz Commerce" className="mb-2 flex h-9 w-9 items-center justify-center rounded-[10px] bg-primary text-[15px] font-bold text-white">
          O
        </Link>
        {botaoTrilho(BUSCA, "Buscar", Search, TB.txt2)}
        {botaoTrilho(FAVORITOS, "Favoritos", Star, COR_FAVORITOS)}
        <div className="my-1.5 h-px w-10" style={{ background: TB.on }} />
        {grupos.map((g) =>
          botaoTrilho(g.label, g.curto, ICONE_MODULO[g.curto] ?? LayoutDashboard, g.cor, {
            atual: local?.grupo.label === g.label,
            badge: g.items.reduce((s, it) => s + (badgeDe(it) ?? 0), 0),
          }),
        )}
      </nav>

      {/* Painel */}
      {aberto && (
        <div
          className={cn(
            "flex h-full w-[296px] flex-col border-r border-border bg-card text-card-foreground",
            fixo ? "absolute left-full top-0 shadow-xl md:static md:shadow-none" : "absolute left-full top-0 shadow-xl",
          )}
        >
          <div className="flex items-center gap-2 border-b border-border px-4 py-3">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ background: aberto === FAVORITOS ? COR_FAVORITOS : grupoAberto?.cor ?? "var(--muted-foreground)" }}
            />
            <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold">{tituloPainel}</span>
            <button
              type="button"
              onClick={alternarFixo}
              title={fixo ? "Soltar o painel (fecha ao trocar de tela)" : "Fixar o painel aberto"}
              aria-label={fixo ? "Soltar o painel" : "Fixar o painel"}
              className={cn("hidden rounded-md p-1.5 hover:bg-muted md:block", fixo && "text-primary")}
            >
              {fixo ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
            </button>
            <button type="button" onClick={fechar} title="Fechar" aria-label="Fechar o painel" className="rounded-md p-1.5 hover:bg-muted">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            {aberto === BUSCA && (
              <>
                <div className="relative mx-1 mb-2">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    ref={buscaRef}
                    value={q}
                    onChange={(e) => { setQ(e.target.value); setSel(0); }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, achados.length - 1)); }
                      if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
                      if (e.key === "Enter" && achados[sel]) irPara(achados[sel].aba?.url ?? achados[sel].item.url);
                    }}
                    placeholder="Nome da tela ou aba"
                    className="h-9 w-full rounded-lg border border-input bg-background pl-8 pr-2 text-[14px] outline-none focus:border-primary"
                  />
                </div>
                {!termo && <p className="px-3 py-2 text-[13px] text-muted-foreground">Digite parte do nome. Atalho: Ctrl+K.</p>}
                {termo && achados.length === 0 && <p className="px-3 py-2 text-[13px] text-muted-foreground">Nenhuma tela com esse nome.</p>}
                {achados.map((a, i) => (
                  <button
                    key={`${a.item.url}|${a.aba?.url ?? ""}`}
                    type="button"
                    onMouseEnter={() => setSel(i)}
                    onClick={() => irPara(a.aba?.url ?? a.item.url)}
                    className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left", i === sel ? "bg-muted" : "")}
                  >
                    <a.item.icon className="h-4 w-4 shrink-0" style={{ color: a.grupo.cor }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px]">{a.aba ? `${a.item.title} · ${a.aba.nome}` : a.item.title}</span>
                      <span className="block text-[11.5px] text-muted-foreground">{a.grupo.label}</span>
                    </span>
                  </button>
                ))}
              </>
            )}

            {aberto === FAVORITOS && (
              <>
                {favs.length === 0 && (
                  <p className="px-3 py-2 text-[13px] leading-relaxed text-muted-foreground">
                    Nenhum favorito ainda. Abra um módulo e clique na estrela ao lado da tela.
                  </p>
                )}
                {favs.map(({ it, g }) => linhaItem(it, g.cor))}
              </>
            )}

            {grupoAberto && grupoAberto.items.map((it) => linhaItem(it, grupoAberto.cor))}
          </div>
        </div>
      )}
    </div>
  );
}
