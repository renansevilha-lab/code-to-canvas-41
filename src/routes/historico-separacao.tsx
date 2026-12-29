import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Component, type ErrorInfo, type ReactNode, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Loader2, PackageSearch, Search } from "lucide-react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { LotesOuAnterior } from "@/components/separacao/LotesSeparacao";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { rotuloCanal } from "@/lib/canais";

// ============================================================================
// Histórico de Separação — registro visual e auditável do que aconteceu com cada
// LOTE (TAG) e cada PEDIDO. Import do design "Histórico de Separação.dc.html"
// (Claude Design), portado para o tema do app. Fonte de dados:
//   view_separacao_historico_tags     (cartões por TAG)
//   view_separacao_historico_pedidos  (linhas por pedido tagueado)
//   view_separacao_log_enriquecido    (log cru p/ a timeline expandida)
// ============================================================================

// ---- paleta de acento (do design; funciona em tema claro/escuro) ----
const PALETTE = ["#2F6FB0", "#7A5CC7", "#DB6B1F", "#0E8A5F", "#B7791F", "#0891B2", "#BE4B8F"];
const GREEN = "#0E8A5F", AMBER = "#B7791F", BLUE = "#2F6FB0", ROXO = "#7A5CC7";
const ENVIO_STYLE: Record<string, string> = { ER: "#3FA9F5", SPX: "#FF6A39", ML: "#FFD400" };

const EV_LABEL: Record<string, string> = {
  tag_aplicada: "TAG aplicada", etiqueta_impressa: "Etiqueta impressa",
  embalado: "Embalado", tag_finalizada: "TAG finalizada",
  falta_estoque: "Falta de estoque", excesso_peso: "Excesso de peso",
};
const EV_ICON: Record<string, string> = {
  tag_aplicada: "🏷", etiqueta_impressa: "🖨", embalado: "📦", tag_finalizada: "✓",
  falta_estoque: "⚠", excesso_peso: "⚠",
};
const EV_COLOR: Record<string, string> = {
  tag_aplicada: BLUE, etiqueta_impressa: AMBER, embalado: ROXO, tag_finalizada: GREEN,
  falta_estoque: AMBER, excesso_peso: AMBER,
};

const num = (x: unknown): number => {
  const n = Number(x ?? 0);
  return Number.isFinite(n) ? n : 0;
};

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}
function personColor(nome: string | null): string {
  if (!nome) return "#6C7481";
  return PALETTE[hashStr(nome) % PALETTE.length];
}
function envioColor(code: string | null): string {
  return ENVIO_STYLE[(code ?? "").toUpperCase()] ?? "#6C7481";
}
function canalColor(nome: string | null): string {
  const n = (nome ?? "").toLowerCase();
  if (n.includes("shopee") || n.includes("sevilla")) return "#EE4D2D";
  if (n.includes("mercado")) return "#C79A00";
  if (n.includes("amazon")) return "#FF9900";
  return "#6E56CF";
}

// Hora HH:MM no fuso de São Paulo (os timestamps das views são timestamptz).
// Em período de vários dias, prefixa a data (dd/MM) para não confundir.
function hm(iso: string | null, comData = false): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const h = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  if (!comData) return h;
  const dia = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  return `${dia} ${h}`;
}

// Dia de hoje (SP) em YYYY-MM-DD, deslocado por `offset` dias.
function diaComOffset(offset: number): string {
  const hojeSP = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const [y, m, d] = hojeSP.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d, 12));
  base.setUTCDate(base.getUTCDate() + offset);
  return base.toISOString().slice(0, 10);
}
// ---- períodos (dia / semana / mês / personalizado) ----
type Periodo = "dia" | "semana" | "mes" | "personalizado";
const hojeSP = () => diaComOffset(0);
function isoDe(dt: Date): string { return dt.toISOString().slice(0, 10); }
function dataUTC(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}
// Intervalo [ini, fim] (datas SP, inclusive) do período deslocado por `offset`.
function intervalo(periodo: Periodo, offset: number, cIni: string, cFim: string): [string, string] {
  if (periodo === "personalizado") return cIni <= cFim ? [cIni, cFim] : [cFim, cIni];
  if (periodo === "dia") { const d = diaComOffset(offset); return [d, d]; }
  const base = dataUTC(hojeSP());
  if (periodo === "semana") {
    // semana de segunda a domingo
    const dow = (base.getUTCDay() + 6) % 7;
    base.setUTCDate(base.getUTCDate() - dow + offset * 7);
    const fim = new Date(base);
    fim.setUTCDate(fim.getUTCDate() + 6);
    return [isoDe(base), isoDe(fim)];
  }
  const ini = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + offset, 1, 12));
  const fim = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + offset + 1, 0, 12));
  return [isoDe(ini), isoDe(fim)];
}
function labelIntervalo(periodo: Periodo, ini: string, fim: string): string {
  if (periodo === "dia") return labelDia(ini, ini === hojeSP());
  if (periodo === "mes") {
    return dataUTC(ini).toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
  }
  const f = (x: string) =>
    dataUTC(x).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", timeZone: "UTC" }).replace(".", "");
  return `${f(ini)} – ${f(fim)}`;
}
// Busca paginada: um mês passa de 1.000 linhas (corte do PostgREST) — sem isso
// o histórico ficaria silenciosamente incompleto.
// `ordem` = colunas com chave única: paginar sem ordem estável repete/pula linhas.
async function buscarTudo<T>(view: string, ini: string, fim: string, ordem: string[]): Promise<T[]> {
  const PAG = 1000;
  const out: T[] = [];
  for (let de = 0; ; de += PAG) {
    let q = supabaseExternal.from(view).select("*").gte("dia", ini).lte("dia", fim);
    for (const c of ordem) q = q.order(c, { ascending: true });
    const { data, error } = await q.range(de, de + PAG - 1);
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < PAG) break;
  }
  return out;
}
const LIMITE_LISTA = 150;

function labelDia(dia: string, isToday: boolean): string {
  const [y, m, d] = dia.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  const s = dt.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", timeZone: "UTC" });
  return (isToday ? "Hoje, " : "") + s;
}

function detalheTexto(evento: string, detalhe: Record<string, unknown> | null): string {
  const d = (detalhe ?? {}) as Record<string, unknown>;
  if (evento === "tag_aplicada")
    return d.pedidos_tagueados != null ? `${d.pedidos_tagueados} pedido(s) na TAG` : "TAG aplicada ao lote";
  if (evento === "etiqueta_impressa") {
    const via = d.via ? ` · ${d.via}` : "";
    if (d.enviadas != null) return `${d.enviadas} etiqueta(s)${via}`;
    return `Etiqueta impressa${via}`;
  }
  if (evento === "embalado") {
    if (d.embaladas != null) return `${d.embaladas} embalado(s)`;
    return d.forcado ? "Embalado (forçado)" : "Pedido embalado";
  }
  if (evento === "tag_finalizada") return "Lote finalizado — só monitoramento";
  if (evento === "falta_estoque") return "Marcador FALTA ESTOQUE no Tiny + aviso no Discord";
  if (evento === "excesso_peso") return "Passou do peso do canal + aviso no Discord";
  return "";
}

// ---- tipos das views ----
interface TagRow {
  tag: string; sku: string | null; foto_capa: string | null;
  aplicada_em: string | null; aplicada_por: string | null;
  primeira_impressao_em: string | null; ultima_impressao_em: string | null;
  qtd_impressoes: number | string; impressa_por: string[] | null;
  embalado_em: string | null; embalada_por: string[] | null;
  finalizada_em: string | null; finalizada_por: string | null;
  ultimo_evento_em: string | null; dia: string;
}
interface PedidoRow {
  separacao_id: number; numero_ecommerce: string | null; venda_numero: string | null;
  sku: string | null; nome_produto: string | null; qtd_unidades: number | string;
  marca_canal: string | null; forma_envio: string | null; tag_lote: string | null;
  situacao: number | null; foto_capa: string | null;
  aplicada_em: string | null; aplicada_por: string | null;
  impressao_em: string | null; impressa_por: string | null;
  embalado_em: string | null; embalado_por: string | null;
  finalizada_em: string | null; finalizada_por: string | null; dia: string;
}
interface LogRow {
  id: number; criado_em: string; evento: string; usuario: string | null;
  tag: string | null; order_sn: string | null; separacao_id: number | null;
  sku: string | null; detalhe: Record<string, unknown> | null; foto_capa: string | null;
  dia?: string;
}
interface ResumoEmbalados {
  total: number;
  operadores: string[];
  totPessoa: Map<string, number>;
  dias: Array<{ dia: string; total: number; porPessoa: Map<string, number> }>;
}

// ---- mini componentes ----
function Foto({ url, nome, size }: { url: string | null; nome: string | null; size: number }) {
  const [erro, setErro] = useState(false);
  const ok = !!url && !erro;
  const iniciais = (nome ?? "?").split(" ").filter((w) => w.length > 2).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return (
    <div
      className="rounded-[10px] shrink-0 overflow-hidden flex items-center justify-center bg-muted text-muted-foreground"
      style={{ width: size, height: size }}
    >
      {ok ? (
        <img src={url!} alt={nome ?? ""} loading="lazy" className="w-full h-full object-cover" onError={() => setErro(true)} />
      ) : (
        <span className="text-xs font-extrabold">{iniciais}</span>
      )}
    </div>
  );
}

function PessoaBadge({ nome }: { nome: string }) {
  const c = personColor(nome);
  return (
    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap"
      style={{ background: c + "18", color: c }}>{nome}</span>
  );
}

function LogTimeline({ eventos, chaveLabel, comData }: { eventos: LogRow[]; chaveLabel: string; comData?: boolean }) {
  return (
    <div className="border-t border-border bg-muted/50 px-5 py-4 flex flex-col">
      <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground mb-2">
        Log completo — {chaveLabel}
      </span>
      {eventos.length === 0 && (
        <span className="text-xs text-muted-foreground py-2">Sem eventos registrados.</span>
      )}
      {eventos.map((ev) => {
        const c = EV_COLOR[ev.evento] ?? "#6C7481";
        return (
          <div key={ev.id} className="flex items-start gap-3 py-2 border-b border-border last:border-b-0">
            <span className={cn("text-[12.5px] font-bold font-mono shrink-0", comData ? "w-[92px]" : "w-[46px]")}>{hm(ev.criado_em, comData)}</span>
            <span className="w-[22px] h-[22px] rounded-md shrink-0 flex items-center justify-center text-[11px]"
              style={{ background: c + "1c", color: c }}>{EV_ICON[ev.evento] ?? "•"}</span>
            <div className="flex flex-col gap-1 flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-semibold">{EV_LABEL[ev.evento] ?? ev.evento}</span>
                {ev.usuario && <PessoaBadge nome={ev.usuario} />}
              </div>
              <span className="text-xs text-muted-foreground">{detalheTexto(ev.evento, ev.detalhe)}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

type Modo = "tag" | "pedido";
type EventoFiltro = "todos" | "aplicada" | "impressao" | "embalado" | "finalizada" | "forcado";

function useHistorico() {
  const { modo } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const setModo = (m: Modo) => navigate({ search: (p) => ({ ...p, modo: m }), replace: true });

  const [periodo, setPeriodo] = useState<Periodo>("dia");
  const [dayOffset, setDayOffset] = useState(0);
  const [cIni, setCIni] = useState(() => diaComOffset(-6));
  const [cFim, setCFim] = useState(() => diaComOffset(0));
  const [limite, setLimite] = useState(LIMITE_LISTA);
  const [search, setSearch] = useState("");
  const [eventoFiltro, setEventoFiltro] = useState<EventoFiltro>("todos");
  const [pessoaFiltro, setPessoaFiltro] = useState<string | null>(null);
  const [expTag, setExpTag] = useState<Set<string>>(new Set());
  const [expPed, setExpPed] = useState<Set<number>>(new Set());

  const [ini, fim] = intervalo(periodo, dayOffset, cIni, cFim);
  const multi = ini !== fim;
  const incluiHoje = ini <= hojeSP() && hojeSP() <= fim;
  const isToday = periodo !== "personalizado" && dayOffset === 0;
  const trocarPeriodo = (p: Periodo) => { setPeriodo(p); setDayOffset(0); setLimite(LIMITE_LISTA); };

  // Tela de auditoria: precisa refletir o que acabou de acontecer (ex.: uma TAG
  // finalizada agora no Monitoramento). Por isso força refetch ao abrir/voltar
  // o foco e a cada 30s — sem isso herda o "não recarrega" do QueryClient do app
  // e a finalização recém-feita não aparece sem reload manual.
  // Período longo (semana/mês) é consulta pesada: atualiza a cada 30s só no
  // modo dia com hoje; nos demais, só ao abrir a tela.
  const frescor = {
    staleTime: 0,
    refetchOnMount: "always" as const,
    refetchOnWindowFocus: !multi,
    refetchInterval: !multi && incluiHoje ? 30000 : (false as const),
  };

  const tagsQ = useQuery({
    queryKey: ["historico-sep", "tags", ini, fim],
    queryFn: () => buscarTudo<TagRow>("view_separacao_historico_tags", ini, fim, ["dia", "tag"]),
    ...frescor,
  });
  const pedidosQ = useQuery({
    queryKey: ["historico-sep", "pedidos", ini, fim],
    queryFn: () => buscarTudo<PedidoRow>("view_separacao_historico_pedidos", ini, fim, ["separacao_id"]),
    ...frescor,
  });
  const logQ = useQuery({
    queryKey: ["historico-sep", "log", ini, fim],
    queryFn: () => buscarTudo<LogRow>("view_separacao_log_enriquecido", ini, fim, ["criado_em", "id"]),
    ...frescor,
  });

  const tags = useMemo(() => tagsQ.data ?? [], [tagsQ.data]);
  const pedidos = useMemo(() => pedidosQ.data ?? [], [pedidosQ.data]);
  const log = useMemo(() => logQ.data ?? [], [logQ.data]);

  const carregando = tagsQ.isLoading || pedidosQ.isLoading;

  // log agrupado por TAG e por pedido (para as timelines expandidas)
  const logPorTag = useMemo(() => {
    const m = new Map<string, LogRow[]>();
    for (const ev of log) {
      if (!ev.tag) continue;
      const arr = m.get(ev.tag) ?? [];
      arr.push(ev);
      m.set(ev.tag, arr);
    }
    return m;
  }, [log]);
  function logDoPedido(p: PedidoRow): LogRow[] {
    return log.filter(
      (ev) => ev.separacao_id === p.separacao_id || (ev.tag === p.tag_lote && ev.separacao_id == null),
    );
  }

  // "Só forçados e reimpressões": TAG/pedido com evento forçado no log
  const forcados = useMemo(() => {
    const tagsF = new Set<string>(), sepsF = new Set<number>();
    for (const ev of log) {
      const d = (ev.detalhe ?? {}) as Record<string, unknown>;
      if (d.forcar !== true && d.forcado !== true) continue;
      if (ev.tag) tagsF.add(ev.tag);
      if (ev.separacao_id != null) sepsF.add(ev.separacao_id);
    }
    return { tagsF, sepsF };
  }, [log]);

  const contadores = useMemo(() => {
    const total = tags.length;
    const finalizadas = tags.filter((t) => !!t.finalizada_em).length;
    return { total, finalizadas, em_aberto: total - finalizadas };
  }, [tags]);

  // Pedidos EMBALADOS por dia e por operador, pelo log (evento "embalado").
  // Cada pedido conta uma vez (vale o último registro dele); registro antigo sem
  // separacao_id e com detalhe.embaladas (lote inteiro) conta esse número.
  const embalados = useMemo<ResumoEmbalados>(() => {
    const ultimo = new Map<number, LogRow>();
    const soltos: LogRow[] = [];
    for (const ev of log) {
      if (ev.evento !== "embalado") continue;
      if (ev.separacao_id == null) { soltos.push(ev); continue; }
      const ant = ultimo.get(ev.separacao_id);
      if (!ant || ant.criado_em < ev.criado_em) ultimo.set(ev.separacao_id, ev);
    }
    const porDia = new Map<string, Map<string, number>>();
    const somar = (ev: LogRow, n: number) => {
      const dia = ev.dia ?? ev.criado_em.slice(0, 10);
      const quem = ev.usuario ?? "sem nome";
      const m = porDia.get(dia) ?? new Map<string, number>();
      m.set(quem, (m.get(quem) ?? 0) + n);
      porDia.set(dia, m);
    };
    for (const ev of ultimo.values()) somar(ev, 1);
    for (const ev of soltos) {
      const n = Number(((ev.detalhe ?? {}) as Record<string, unknown>).embaladas ?? 1);
      somar(ev, Number.isFinite(n) && n > 0 ? n : 1);
    }
    const totPessoa = new Map<string, number>();
    for (const m of porDia.values()) for (const [p, n] of m) totPessoa.set(p, (totPessoa.get(p) ?? 0) + n);
    const operadores = Array.from(totPessoa.entries()).sort((x, y) => y[1] - x[1]).map(([p]) => p);
    const dias = Array.from(porDia.keys()).sort().reverse().map((dia) => {
      const m = porDia.get(dia)!;
      let total = 0;
      for (const n of m.values()) total += n;
      return { dia, total, porPessoa: m };
    });
    let total = 0;
    for (const n of totPessoa.values()) total += n;
    return { total, operadores, totPessoa, dias };
  }, [log]);

  const pessoas = useMemo(() => {
    const s = new Set<string>();
    for (const ev of log) if (ev.usuario) s.add(ev.usuario);
    return Array.from(s).sort();
  }, [log]);

  // ---- filtros ----
  const q = search.trim().toLowerCase();
  const filteredTags = useMemo(() => {
    let out = tags;
    if (q) out = out.filter((t) => t.tag.toLowerCase().includes(q) || (t.sku ?? "").toLowerCase().includes(q));
    if (pessoaFiltro)
      out = out.filter((t) =>
        [t.aplicada_por, ...(t.impressa_por ?? []), ...(t.embalada_por ?? []), t.finalizada_por]
          .filter(Boolean).includes(pessoaFiltro),
      );
    if (eventoFiltro === "forcado") out = out.filter((t) => forcados.tagsF.has(t.tag));
    else if (eventoFiltro !== "todos")
      out = out.filter((t) =>
        eventoFiltro === "aplicada" ? !!t.aplicada_em
          : eventoFiltro === "impressao" ? num(t.qtd_impressoes) > 0
            : eventoFiltro === "embalado" ? !!t.embalado_em
              : !!t.finalizada_em,
      );
    return out.slice().sort((a, b) => (b.ultimo_evento_em ?? "").localeCompare(a.ultimo_evento_em ?? ""));
  }, [tags, q, pessoaFiltro, eventoFiltro, forcados]);

  const filteredPedidos = useMemo(() => {
    let out = pedidos;
    if (q)
      out = out.filter((p) =>
        (p.tag_lote ?? "").toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q) ||
        (p.numero_ecommerce ?? "").toLowerCase().includes(q) || (p.venda_numero ?? "").toLowerCase().includes(q),
      );
    if (pessoaFiltro)
      out = out.filter((p) =>
        [p.aplicada_por, p.impressa_por, p.embalado_por, p.finalizada_por].filter(Boolean).includes(pessoaFiltro),
      );
    if (eventoFiltro === "forcado") out = out.filter((p) => forcados.sepsF.has(p.separacao_id) || (!!p.tag_lote && forcados.tagsF.has(p.tag_lote)));
    else if (eventoFiltro !== "todos")
      out = out.filter((p) =>
        eventoFiltro === "aplicada" ? !!p.aplicada_em
          : eventoFiltro === "impressao" ? !!p.impressao_em
            : eventoFiltro === "embalado" ? !!p.embalado_em
              : !!p.finalizada_em,
      );
    return out.slice().sort((a, b) => (b.aplicada_em ?? "").localeCompare(a.aplicada_em ?? ""));
  }, [pedidos, q, pessoaFiltro, eventoFiltro, forcados]);

  const isDayEmpty = !carregando && tags.length === 0 && pedidos.length === 0;
  const listaVazia = modo === "tag" ? filteredTags.length === 0 : filteredPedidos.length === 0;
  const isFilterEmpty = !isDayEmpty && !carregando && listaVazia;

  function toggleTag(tag: string) {
    setExpTag((prev) => { const n = new Set(prev); n.has(tag) ? n.delete(tag) : n.add(tag); return n; });
  }
  function togglePed(id: number) {
    setExpPed((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  }
  function limparFiltros() { setSearch(""); setEventoFiltro("todos"); setPessoaFiltro(null); }
  function irParaTag(tag: string) { setModo("tag"); setSearch(tag); }

  return { modo, setModo, periodo, trocarPeriodo, dayOffset, setDayOffset, cIni, setCIni, cFim, setCFim, limite, setLimite, search, setSearch, eventoFiltro, setEventoFiltro, pessoaFiltro, setPessoaFiltro, expTag, expPed, ini, fim, multi, incluiHoje, isToday, tagsQ, pedidosQ, logQ, tags, pedidos, log, carregando, logPorTag, logDoPedido, contadores, embalados, pessoas, q, filteredTags, filteredPedidos, isDayEmpty, listaVazia, isFilterEmpty, toggleTag, togglePed, limparFiltros, irParaTag };
}

function HistoricoAntigo() {
  const { modo, setModo, periodo, trocarPeriodo, dayOffset, setDayOffset, cIni, setCIni, cFim, setCFim, limite, setLimite, search, setSearch, eventoFiltro, setEventoFiltro, pessoaFiltro, setPessoaFiltro, expTag, expPed, ini, fim, multi, incluiHoje, isToday, tagsQ, pedidosQ, logQ, tags, pedidos, log, carregando, logPorTag, logDoPedido, contadores, embalados, pessoas, q, filteredTags, filteredPedidos, isDayEmpty, listaVazia, isFilterEmpty, toggleTag, togglePed, limparFiltros, irParaTag } = useHistorico();
  return (
    <div className="flex flex-col gap-5 p-1">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-0.5">
        <h1 className="text-xl font-extrabold tracking-tight">Histórico de Separação</h1>
        <span className="text-sm text-muted-foreground">Quem fez o quê, e quando</span>
      </div>

      {/* Toggle de modo */}
      <div className="inline-flex items-center gap-1 bg-muted rounded-xl p-1 w-fit">
        {(["tag", "pedido"] as Modo[]).map((m) => (
          <button key={m} onClick={() => setModo(m)}
            className={cn("px-4 py-2 rounded-lg text-sm font-bold transition-colors",
              modo === m ? "bg-card shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {m === "tag" ? "Por TAG (lote)" : "Por pedido"}
          </button>
        ))}
      </div>

      {/* Dia + contadores */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center gap-1 bg-muted rounded-xl p-1">
            {([["dia", "Dia"], ["semana", "Semana"], ["mes", "Mês"], ["personalizado", "Personalizado"]] as [Periodo, string][]).map(([id, rot]) => (
              <button key={id} onClick={() => trocarPeriodo(id)}
                className={cn("px-3 py-1.5 rounded-lg text-[13px] font-bold transition-colors",
                  periodo === id ? "bg-card shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground")}>
                {rot}
              </button>
            ))}
          </div>
          {periodo === "personalizado" ? (
            <div className="flex items-center gap-1.5 bg-card border border-border rounded-xl px-2.5 py-1.5">
              <input type="date" value={cIni} max={hojeSP()}
                onChange={(e) => { if (e.target.value) { setCIni(e.target.value); setLimite(LIMITE_LISTA); } }}
                className="bg-transparent text-sm font-semibold outline-0" />
              <span className="text-muted-foreground text-sm">até</span>
              <input type="date" value={cFim} max={hojeSP()}
                onChange={(e) => { if (e.target.value) { setCFim(e.target.value); setLimite(LIMITE_LISTA); } }}
                className="bg-transparent text-sm font-semibold outline-0" />
            </div>
          ) : (
            <div className="flex items-center gap-1 bg-card border border-border rounded-xl p-1">
              <button onClick={() => { setDayOffset((v) => v - 1); setLimite(LIMITE_LISTA); }}
                className="px-3 py-2 rounded-lg text-base font-bold hover:bg-muted transition-colors">‹</button>
              <span className="text-sm font-bold px-2 min-w-[190px] text-center whitespace-nowrap capitalize">{labelIntervalo(periodo, ini, fim)}</span>
              <button onClick={() => { setDayOffset((v) => v + 1); setLimite(LIMITE_LISTA); }} disabled={isToday}
                className="px-3 py-2 rounded-lg text-base font-bold hover:bg-muted transition-colors disabled:opacity-30">›</button>
              {!isToday && (
                <button onClick={() => { setDayOffset(0); setLimite(LIMITE_LISTA); }}
                  className="ml-1 px-2.5 py-1.5 rounded-lg text-xs font-bold border border-border text-primary hover:bg-muted transition-colors">
                  {periodo === "dia" ? "hoje" : periodo === "semana" ? "esta semana" : "este mês"}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {[
            { label: multi ? "TAGs no período" : "TAGs no dia", value: contadores.total, color: undefined as string | undefined },
            { label: "Finalizadas", value: contadores.finalizadas, color: GREEN },
            { label: "Em aberto", value: contadores.em_aberto, color: AMBER },
          ].map((c) => (
            <Card key={c.label} className="px-4 py-2.5 flex flex-col gap-0.5 min-w-[96px]">
              <span className="text-xl font-extrabold tabular-nums leading-none" style={c.color ? { color: c.color } : undefined}>{c.value}</span>
              <span className="text-[11px] text-muted-foreground font-semibold">{c.label}</span>
            </Card>
          ))}
        </div>
      </div>

      {/* Busca + filtros */}
      <div className="flex items-center gap-2.5 flex-wrap">
        <div className="flex-[0_1_280px] min-w-[210px] flex items-center gap-2 bg-card border border-border rounded-lg px-3 py-2.5">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por TAG, pedido ou SKU"
            className="border-0 outline-0 bg-transparent text-sm flex-1 min-w-0" />
        </div>
        <select value={eventoFiltro} onChange={(e) => setEventoFiltro(e.target.value as EventoFiltro)}
          className="border border-border bg-card rounded-lg px-3 py-2.5 text-sm font-medium cursor-pointer">
          <option value="todos">Todos os eventos</option>
          <option value="aplicada">TAG aplicada</option>
          <option value="impressao">Etiquetas impressas</option>
          <option value="embalado">Embalado</option>
          <option value="finalizada">Finalizada</option>
        </select>
        {pessoas.length > 0 && (
          <>
            <div className="w-px self-stretch bg-border" />
            <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">Pessoa:</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {pessoas.map((nome) => {
                const sel = pessoaFiltro === nome;
                const c = personColor(nome);
                return (
                  <button key={nome} onClick={() => setPessoaFiltro(sel ? null : nome)}
                    className="flex items-center gap-1.5 rounded-full text-[12.5px] font-semibold px-2.5 py-1.5 border-[1.5px] transition-colors"
                    style={{ borderColor: sel ? c : "hsl(var(--border))", background: sel ? c + "18" : "transparent", color: sel ? c : undefined }}>
                    <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: c }} />
                    {nome}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {carregando && (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando histórico…
        </div>
      )}

      {isDayEmpty && (
        <Card className="border-dashed py-16 px-8 flex flex-col items-center gap-2.5 text-center">
          <PackageSearch className="h-8 w-8 text-muted-foreground" />
          <span className="text-[14.5px] font-semibold">Nenhuma separação registrada {multi ? "neste período" : "neste dia"}</span>
          <span className="text-[13px] text-muted-foreground">Escolha outro período ou volte para hoje</span>
        </Card>
      )}

      {isFilterEmpty && (
        <Card className="border-dashed py-14 px-8 flex flex-col items-center gap-3.5 text-center">
          <span className="text-sm text-muted-foreground">Nenhum resultado encontrado com esses filtros</span>
          <button onClick={limparFiltros}
            className="border border-border bg-card rounded-lg px-4 py-2 text-[13px] font-semibold hover:bg-muted transition-colors">Limpar filtros</button>
        </Card>
      )}

      {/* MODO TAG */}
      {modo === "tag" && !isDayEmpty && !isFilterEmpty && (
        <div className="flex flex-col gap-3.5">
          {filteredTags.slice(0, limite).map((t) => {
            const expanded = expTag.has(t.tag);
            const imprOk = num(t.qtd_impressoes) > 0;
            const embOk = !!t.embalado_em;
            const finOk = !!t.finalizada_em;
            const imprTime = imprOk
              ? hm(t.primeira_impressao_em, multi) + (t.ultima_impressao_em !== t.primeira_impressao_em ? ` → ${hm(t.ultima_impressao_em, multi)}` : "")
              : "—";
            const marcos = [
              { label: "TAG aplicada", color: BLUE, done: !!t.aplicada_em, time: hm(t.aplicada_em, multi), sub: null as string | null, pessoas: t.aplicada_por ? [t.aplicada_por] : [] },
              { label: "Etiquetas impressas", color: AMBER, done: imprOk, time: imprTime, sub: imprOk ? `${num(t.qtd_impressoes)} ${num(t.qtd_impressoes) === 1 ? "impressão" : "impressões"}` : null, pessoas: t.impressa_por ?? [] },
              { label: "Embalado", color: ROXO, done: embOk, time: hm(t.embalado_em, multi), sub: null, pessoas: t.embalada_por ?? [] },
              { label: "Finalizada", color: GREEN, done: finOk, time: hm(t.finalizada_em, multi), sub: null, pessoas: t.finalizada_por ? [t.finalizada_por] : [] },
            ];
            return (
              <Card key={t.tag} className="overflow-hidden border-[1.5px] p-0">
                <div onClick={() => toggleTag(t.tag)} className="cursor-pointer p-5 flex flex-col gap-4">
                  <div className="flex items-center gap-3.5 flex-wrap">
                    <Foto url={t.foto_capa} nome={t.sku} size={52} />
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-[11px] font-semibold text-muted-foreground">SKU {t.sku ?? "—"}</span>
                      <span className="text-[12.5px] font-extrabold font-mono px-2.5 py-0.5 rounded-md w-fit bg-foreground text-background">{t.tag}</span>
                    </div>
                    <div className="flex-1" />
                    {finOk ? (
                      <span className="text-xs font-bold px-3 py-1 rounded-full whitespace-nowrap" style={{ background: GREEN + "18", color: GREEN }}>✓ Finalizada</span>
                    ) : (
                      <span className="text-xs font-bold px-3 py-1 rounded-full whitespace-nowrap" style={{ background: AMBER + "18", color: AMBER }}>Em aberto</span>
                    )}
                    <span className="text-sm text-muted-foreground transition-transform" style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)" }}>⌄</span>
                  </div>

                  <div className="flex flex-wrap">
                    {marcos.map((m) => (
                      <div key={m.label}
                        className={cn("flex-[1_1_220px] min-w-[210px] px-4 flex flex-col gap-2 border-l-2", !m.done && "border-border")}
                        style={m.done ? { borderLeftColor: m.color } : undefined}>
                        <div className="flex items-center gap-2">
                          <span className={cn("w-6 h-6 rounded-md shrink-0 flex items-center justify-center text-[12.5px]", !m.done && "bg-muted text-muted-foreground")}
                            style={m.done ? { background: m.color + "1c", color: m.color } : undefined}>
                            {m.label === "TAG aplicada" ? "🏷" : m.label === "Etiquetas impressas" ? "🖨" : m.label === "Embalado" ? "📦" : "✓"}
                          </span>
                          <span className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground">{m.label}</span>
                        </div>
                        <span className={cn("text-[17px] font-extrabold font-mono tracking-tight", !m.done && "text-muted-foreground")}
                          style={m.done && m.label === "Finalizada" ? { color: GREEN } : undefined}>{m.time}</span>
                        {m.sub && <span className="text-[11.5px] text-muted-foreground">{m.sub}</span>}
                        <div className="flex flex-wrap gap-1.5">
                          {m.pessoas.map((nome) => <PessoaBadge key={nome} nome={nome} />)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                {expanded && <LogTimeline eventos={logPorTag.get(t.tag) ?? []} chaveLabel={t.tag} comData={multi} />}
              </Card>
            );
          })}
          <MostrarMais total={filteredTags.length} limite={limite} onMais={() => setLimite((v) => v + LIMITE_LISTA)} />
        </div>
      )}

      {/* MODO PEDIDO */}
      {modo === "pedido" && !isDayEmpty && !isFilterEmpty && (
        <div className="flex flex-col gap-2.5">
          {filteredPedidos.slice(0, limite).map((p) => {
            const expanded = expPed.has(p.separacao_id);
            const finOk = !!p.finalizada_em;
            const marcos = [
              { label: "TAG aplicada", time: p.aplicada_em, pessoa: p.aplicada_por },
              { label: "Impressão", time: p.impressao_em, pessoa: p.impressa_por },
              { label: "Embalado", time: p.embalado_em, pessoa: p.embalado_por },
              { label: "Finalizada", time: p.finalizada_em, pessoa: p.finalizada_por },
            ];
            return (
              <Card key={p.separacao_id} className="overflow-hidden border-[1.5px] p-0">
                <div onClick={() => togglePed(p.separacao_id)} className="cursor-pointer p-3.5 flex items-stretch flex-wrap gap-4">
                  <div className="flex items-center gap-3 flex-[1_1_260px] min-w-[230px]">
                    <Foto url={p.foto_capa} nome={p.sku} size={44} />
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Produto</span>
                      <span className="text-[11.5px] font-semibold truncate max-w-[220px]">{p.nome_produto ?? "—"}</span>
                      <span className="text-[11px] text-muted-foreground font-mono">SKU {p.sku ?? "—"} · {num(p.qtd_unidades)}un</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 flex-[0_0_170px] justify-center">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Pedido</span>
                    <span className="text-sm font-extrabold font-mono">{p.numero_ecommerce ?? "—"}</span>
                    <span className="text-[11px] text-muted-foreground font-mono">venda {p.venda_numero ?? "—"}</span>
                    <div className="flex gap-1.5 mt-0.5">
                      {p.marca_canal && <span className="text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap" style={{ background: canalColor(p.marca_canal) + "20", color: canalColor(p.marca_canal) }}>{rotuloCanal(p.marca_canal)}</span>}
                      {p.forma_envio && <span className="text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap" style={{ background: envioColor(p.forma_envio) + "20", color: envioColor(p.forma_envio) }}>{p.forma_envio}</span>}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1 flex-[0_0_110px] justify-center">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">TAG</span>
                    <button onClick={(e) => { e.stopPropagation(); if (p.tag_lote) irParaTag(p.tag_lote); }}
                      className="font-mono text-[12.5px] font-extrabold px-2.5 py-1 rounded-md w-fit bg-foreground text-background hover:opacity-80 transition-opacity">
                      {p.tag_lote ?? "—"}
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-3.5 flex-[2_1_460px]">
                    {marcos.map((m) => (
                      <div key={m.label} className="flex flex-col gap-0.5 flex-[1_1_100px] min-w-[100px] justify-center">
                        <span className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">{m.label}</span>
                        <span className={cn("text-[12.5px] font-bold font-mono", !m.time && "text-muted-foreground")}>{hm(m.time, multi)}</span>
                        {m.pessoa && <PessoaBadge nome={m.pessoa} />}
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 ml-auto">
                    <span className="text-[11.5px] font-bold px-3 py-1 rounded-full whitespace-nowrap"
                      style={{ background: (finOk ? GREEN : AMBER) + "18", color: finOk ? GREEN : AMBER }}>
                      {finOk ? "✓ Finalizada" : "Em aberto"}
                    </span>
                    <span className="text-[13px] text-muted-foreground transition-transform" style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)" }}>⌄</span>
                  </div>
                </div>
                {expanded && <LogTimeline eventos={logDoPedido(p)} chaveLabel={`pedido ${p.numero_ecommerce ?? p.separacao_id}`} comData={multi} />}
              </Card>
            );
          })}
          <MostrarMais total={filteredPedidos.length} limite={limite} onMais={() => setLimite((v) => v + LIMITE_LISTA)} />
        </div>
      )}
    </div>
  );
}

// ============================================================================
// VISUAL NOVO (design "Separação · Histórico", 22/out/2026): mesma leitura
// (useHistorico); cada TAG/pedido vira uma fila de etapas com hora e quem,
// e reimpressão/embalado forçados aparecem em vermelho. O antigo fica de reserva.
// ============================================================================

const MONO_H = { fontFamily: "'JetBrains Mono', ui-monospace, monospace" } as const;

interface Etapa { chave: string; nome: string; hora: string | null; quem: string; forcada?: boolean }

function ChipsEtapas({ etapas, comData }: { etapas: Etapa[]; comData: boolean }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
      {etapas.map((e, i) => {
        const pend = !e.hora;
        const cor = e.forcada ? "var(--pm-r)" : pend ? "var(--pm-t3)" : e.chave === "finalizada" ? "var(--pm-g)" : "var(--pm-t2)";
        return (
          <div key={e.chave + i} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ display: "flex", flexDirection: "column", padding: "5px 9px", borderRadius: 9, border: `1px ${pend ? "dashed" : "solid"} ${e.forcada ? "var(--pm-r)" : pend ? "var(--pm-bs)" : "var(--pm-b)"}`, background: e.forcada ? "var(--pm-rs)" : "var(--pm-s)", minWidth: 104 }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: cor }}>{e.nome}</span>
              <span style={{ fontSize: 11.5, color: "var(--pm-t2)" }}>
                <span style={{ ...MONO_H, fontWeight: 600, color: "var(--pm-t)" }}>{pend ? "—" : hm(e.hora, comData)}</span> {pend ? "pendente" : e.quem}
              </span>
            </div>
            {i < etapas.length - 1 && <span style={{ color: "var(--pm-t3)" }}>→</span>}
          </div>
        );
      })}
    </div>
  );
}

const ehForcado = (ev: LogRow) => {
  const d = (ev.detalhe ?? {}) as Record<string, unknown>;
  return d.forcar === true || d.forcado === true;
};
function etapasForcadas(eventos: LogRow[]): Etapa[] {
  return eventos.filter(ehForcado).map((ev) => {
    const d = (ev.detalhe ?? {}) as Record<string, unknown>;
    const reimp = ev.evento === "etiqueta_impressa";
    const extra = reimp && d.enviadas != null ? ` · ${d.enviadas} etiqueta(s)` : "";
    return { chave: `f${ev.id}`, nome: reimp ? "reimpressão (forçar)" : "embalado forçado", hora: ev.criado_em, quem: `${ev.usuario ?? "—"}${extra}`, forcada: true };
  });
}

function FotoH({ url, nome }: { url: string | null; nome: string | null }) {
  const [erro, setErro] = useState(false);
  const caixa = { width: 40, height: 40, flex: "none" as const, borderRadius: 8, border: "1px solid var(--pm-b)", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" };
  if (!url || erro) return <span style={{ ...caixa, background: "var(--pm-s2)", fontSize: 11, fontWeight: 600, color: "var(--pm-t3)" }}>{(nome ?? "?").slice(0, 2)}</span>;
  return <span style={{ ...caixa, background: "#fff" }}><img src={url} alt={nome ?? ""} loading="lazy" onError={() => setErro(true)} style={{ width: "100%", height: "100%", objectFit: "contain" }} /></span>;
}

function Seg<T extends string>({ ops, valor, onValor }: { ops: Array<[T, string]>; valor: T; onValor: (v: T) => void }) {
  return (
    <div style={{ display: "flex", gap: 2, padding: 2, background: "var(--pm-s2)", borderRadius: 9 }}>
      {ops.map(([id, nome]) => {
        const on = id === valor;
        return (
          <button key={id} type="button" onClick={() => onValor(id)}
            style={{ border: 0, cursor: "pointer", height: 32, padding: "0 12px", borderRadius: 7, fontSize: 12.5, fontWeight: on ? 600 : 500, background: on ? "var(--pm-s)" : "transparent", color: on ? "var(--pm-t)" : "var(--pm-t2)", boxShadow: on ? "var(--pm-sh)" : "none" }}>
            {nome}
          </button>
        );
      })}
    </div>
  );
}

function HistoricoNovo() {
  const h = useHistorico();
  const { modo, setModo, periodo, trocarPeriodo, setDayOffset, cIni, setCIni, cFim, setCFim, limite, setLimite, search, setSearch,
    eventoFiltro, setEventoFiltro, pessoaFiltro, setPessoaFiltro, expTag, expPed, ini, fim, multi, isToday, carregando,
    logPorTag, logDoPedido, contadores, embalados, pessoas, filteredTags, filteredPedidos, isDayEmpty, isFilterEmpty, toggleTag, togglePed,
    limparFiltros, irParaTag } = h;
  const campo = { height: 36, borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", padding: "0 10px", fontSize: 12.5, color: "var(--pm-t)" } as const;
  const cartao = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 12, boxShadow: "var(--pm-sh)" } as const;
  const vazio = (t: ReactNode) => <div style={{ padding: 24, borderRadius: 12, border: "1px dashed var(--pm-bs)", textAlign: "center", color: "var(--pm-t2)" }}>{t}</div>;

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 10, padding: "16px clamp(12px, 2vw, 28px) 32px" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0, fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em" }}>Histórico da separação</h1>
        <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>quem fez o quê, e quando</span>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>
          <b style={MONO_H}>{contadores.total}</b> TAGs {multi ? "no período" : "no dia"} · <b style={{ ...MONO_H, color: "var(--pm-g)" }}>{contadores.finalizadas}</b> finalizadas · <b style={{ ...MONO_H, color: "var(--pm-am)" }}>{contadores.em_aberto}</b> em aberto
        </span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px" }}>
        <Seg<Modo> valor={modo} onValor={setModo} ops={[["tag", "Por TAG"], ["pedido", "Por pedido"]]} />
        <Seg<Periodo> valor={periodo} onValor={trocarPeriodo} ops={[["dia", "Dia"], ["semana", "Semana"], ["mes", "Mês"], ["personalizado", "Personalizado"]]} />
        {periodo === "personalizado" ? (
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="date" value={cIni} max={hojeSP()} onChange={(e) => { if (e.target.value) { setCIni(e.target.value); setLimite(LIMITE_LISTA); } }} style={campo} />
            <span style={{ color: "var(--pm-t3)" }}>até</span>
            <input type="date" value={cFim} max={hojeSP()} onChange={(e) => { if (e.target.value) { setCFim(e.target.value); setLimite(LIMITE_LISTA); } }} style={campo} />
          </span>
        ) : (
          <span style={{ display: "flex", alignItems: "center", gap: 2, padding: 2, borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)" }}>
            <button type="button" onClick={() => { setDayOffset((v) => v - 1); setLimite(LIMITE_LISTA); }} style={{ border: 0, background: "transparent", cursor: "pointer", width: 30, height: 30, fontSize: 16, color: "var(--pm-t)" }}>‹</button>
            <span style={{ fontSize: 12.5, fontWeight: 600, minWidth: 150, textAlign: "center", textTransform: "capitalize" }}>{labelIntervalo(periodo, ini, fim)}</span>
            <button type="button" disabled={isToday} onClick={() => { setDayOffset((v) => v + 1); setLimite(LIMITE_LISTA); }} style={{ border: 0, background: "transparent", cursor: isToday ? "default" : "pointer", width: 30, height: 30, fontSize: 16, color: "var(--pm-t)", opacity: isToday ? 0.3 : 1 }}>›</button>
            {!isToday && (
              <button type="button" onClick={() => { setDayOffset(0); setLimite(LIMITE_LISTA); }} style={{ border: 0, background: "var(--pm-as)", color: "var(--pm-at)", cursor: "pointer", height: 28, padding: "0 8px", borderRadius: 7, fontSize: 11.5, fontWeight: 600 }}>
                {periodo === "dia" ? "hoje" : periodo === "semana" ? "esta semana" : "este mês"}
              </button>
            )}
          </span>
        )}
        <select value={pessoaFiltro ?? ""} onChange={(e) => setPessoaFiltro(e.target.value || null)} style={campo}>
          <option value="">Todas as pessoas</option>
          {pessoas.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <select value={eventoFiltro} onChange={(e) => setEventoFiltro(e.target.value as EventoFiltro)} style={campo}>
          <option value="todos">Todos os eventos</option>
          <option value="aplicada">TAG aplicada</option>
          <option value="impressao">Etiquetas impressas</option>
          <option value="embalado">Embalado</option>
          <option value="finalizada">Finalizada</option>
          <option value="forcado">Só forçados e reimpressões</option>
        </select>
        <div style={{ ...campo, display: "flex", alignItems: "center", gap: 6, flex: "1 1 180px", maxWidth: 280 }}>
          <Search className="h-3.5 w-3.5" style={{ color: "var(--pm-t3)" }} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={modo === "pedido" ? "nº do pedido, TAG ou SKU" : "TAG ou SKU, ex.: 2210-04"}
            style={{ ...MONO_H, border: 0, outline: "none", background: "transparent", flex: 1, minWidth: 0, fontSize: 12.5, color: "var(--pm-t)" }} />
        </div>
      </div>

      {!h.logQ.isLoading && <PainelEmbalados e={embalados} multi={multi} pessoaFiltro={pessoaFiltro} onPessoa={setPessoaFiltro} />}

      {carregando && <div style={{ ...cartao, height: 240, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-t3)", gap: 8 }}><Loader2 className="h-4 w-4 animate-spin" /> Lendo o histórico…</div>}
      {isDayEmpty && vazio(`Nenhuma separação registrada ${multi ? "neste período" : "neste dia"}.`)}
      {isFilterEmpty && vazio(<>Nada com esses filtros. <button type="button" onClick={limparFiltros} style={{ border: 0, background: "transparent", color: "var(--pm-at)", textDecoration: "underline", cursor: "pointer" }}>Limpar filtros</button></>)}

      {modo === "tag" && !carregando && !isDayEmpty && !isFilterEmpty && (
        <>
          {filteredTags.slice(0, limite).map((t) => {
            const ev = logPorTag.get(t.tag) ?? [];
            const fin = !!t.finalizada_em;
            const nImp = num(t.qtd_impressoes);
            const etapas: Etapa[] = [
              { chave: "aplicada", nome: "TAG aplicada", hora: t.aplicada_em, quem: t.aplicada_por ?? "" },
              { chave: "impressa", nome: nImp > 1 ? `impressa · ${nImp}×` : "impressa", hora: t.primeira_impressao_em, quem: (t.impressa_por ?? []).join(", ") },
              ...etapasForcadas(ev),
              { chave: "embalada", nome: "embalada", hora: t.embalado_em, quem: (t.embalada_por ?? []).join(", ") },
              { chave: "finalizada", nome: "finalizada", hora: t.finalizada_em, quem: t.finalizada_por ?? "" },
            ];
            const aberto = expTag.has(t.tag);
            return (
              <div key={t.tag} style={{ ...cartao, borderLeft: `4px solid ${fin ? "var(--pm-g)" : "var(--pm-am)"}`, overflow: "hidden" }}>
                <div onClick={() => toggleTag(t.tag)} style={{ cursor: "pointer", padding: "10px 14px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 18px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 170 }}>
                    <FotoH url={t.foto_capa} nome={t.sku} />
                    <span style={{ display: "flex", flexDirection: "column" }}>
                      <span style={{ ...MONO_H, fontSize: 16, fontWeight: 700 }}>{t.tag}</span>
                      <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>SKU {t.sku ?? "—"}{multi ? ` · ${t.dia.slice(8, 10)}/${t.dia.slice(5, 7)}` : ""}</span>
                    </span>
                  </div>
                  <ChipsEtapas etapas={etapas} comData={multi} />
                  <ChevronDown className="h-4 w-4" style={{ color: "var(--pm-t3)", transform: aberto ? "rotate(180deg)" : "none" }} />
                </div>
                {aberto && <LogTimeline eventos={ev} chaveLabel={t.tag} comData={multi} />}
              </div>
            );
          })}
          <MostrarMais total={filteredTags.length} limite={limite} onMais={() => setLimite((v) => v + LIMITE_LISTA)} />
        </>
      )}

      {modo === "pedido" && !carregando && !isDayEmpty && !isFilterEmpty && (
        <>
          {filteredPedidos.slice(0, limite).map((p) => {
            const ev = logDoPedido(p);
            const fin = !!p.finalizada_em;
            const etapas: Etapa[] = [
              { chave: "aplicada", nome: "TAG aplicada", hora: p.aplicada_em, quem: p.aplicada_por ?? "" },
              { chave: "impressa", nome: "impressa", hora: p.impressao_em, quem: p.impressa_por ?? "" },
              ...etapasForcadas(ev),
              { chave: "embalada", nome: "embalada", hora: p.embalado_em, quem: p.embalado_por ?? "" },
              { chave: "finalizada", nome: "finalizada", hora: p.finalizada_em, quem: p.finalizada_por ?? "" },
            ];
            const aberto = expPed.has(p.separacao_id);
            return (
              <div key={p.separacao_id} style={{ ...cartao, borderLeft: `4px solid ${fin ? "var(--pm-g)" : "var(--pm-am)"}`, overflow: "hidden" }}>
                <div onClick={() => togglePed(p.separacao_id)} style={{ cursor: "pointer", padding: "10px 14px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 18px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 220, maxWidth: 320 }}>
                    <FotoH url={p.foto_capa} nome={p.nome_produto} />
                    <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                      <span style={{ ...MONO_H, fontSize: 14, fontWeight: 700 }}>{p.numero_ecommerce ?? `venda ${p.venda_numero ?? "—"}`}</span>
                      <span title={p.nome_produto ?? ""} style={{ fontSize: 12, color: "var(--pm-t2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {num(p.qtd_unidades)} un · {p.nome_produto ?? p.sku ?? "—"}
                      </span>
                      <span style={{ fontSize: 11, color: "var(--pm-t3)" }}>
                        {rotuloCanal(p.marca_canal)}{p.forma_envio ? ` · ${p.forma_envio}` : ""}
                        {p.tag_lote && (
                          <> · <button type="button" onClick={(e) => { e.stopPropagation(); irParaTag(p.tag_lote as string); }} style={{ ...MONO_H, border: 0, background: "transparent", padding: 0, color: "var(--pm-at)", fontWeight: 700, cursor: "pointer" }}>{p.tag_lote}</button></>
                        )}
                      </span>
                    </span>
                  </div>
                  <ChipsEtapas etapas={etapas} comData={multi} />
                  <ChevronDown className="h-4 w-4" style={{ color: "var(--pm-t3)", transform: aberto ? "rotate(180deg)" : "none" }} />
                </div>
                {aberto && <LogTimeline eventos={ev} chaveLabel={`pedido ${p.numero_ecommerce ?? p.separacao_id}`} comData={multi} />}
              </div>
            );
          })}
          <MostrarMais total={filteredPedidos.length} limite={limite} onMais={() => setLimite((v) => v + LIMITE_LISTA)} />
        </>
      )}
    </div>
  );
}

class ProtecaoHistorico extends Component<{ children: ReactNode }, { erro: string | null }> {
  state = { erro: null as string | null };
  static getDerivedStateFromError(e: Error) { return { erro: e?.message ?? String(e) }; }
  componentDidCatch(e: Error, info: ErrorInfo) { console.error("Histórico (visual novo) quebrou", e, info.componentStack); }
  render() {
    if (!this.state.erro) return this.props.children;
    return (
      <div className="flex flex-col gap-3">
        <Card className="p-3 border-amber-400 bg-amber-50 text-amber-900 text-sm dark:bg-amber-950/30 dark:text-amber-200">
          O visual novo do Histórico deu erro e voltou para o antigo: <span className="font-mono">{this.state.erro}</span>
        </Card>
        <HistoricoAntigo />
      </div>
    );
  }
}

// Pedidos embalados no período: total, por operador e (em mais de um dia) por dia.
// Clicar no operador filtra a lista pela pessoa.
function PainelEmbalados({ e, multi, pessoaFiltro, onPessoa }: {
  e: ResumoEmbalados; multi: boolean; pessoaFiltro: string | null; onPessoa: (p: string | null) => void;
}) {
  const cartao = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 12, boxShadow: "var(--pm-sh)", padding: "12px 14px" } as const;
  const fDia = (d: string) => {
    const [a, m, dd] = d.split("-").map(Number);
    return new Date(Date.UTC(a, m - 1, dd, 12)).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });
  };
  const th = { textAlign: "right", padding: "6px 10px", fontSize: 11.5, fontWeight: 600, color: "var(--pm-t2)", whiteSpace: "nowrap" } as const;
  const td = { textAlign: "right", padding: "6px 10px", fontSize: 12.5, ...MONO_H } as const;
  return (
    <div style={cartao}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>📦 Pedidos embalados</span>
        <b style={{ ...MONO_H, fontSize: 18, color: ROXO }}>{e.total.toLocaleString("pt-BR")}</b>
        <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>{multi ? `em ${e.dias.length} dia(s) com embalagem` : "no dia"}</span>
        <div style={{ flex: 1 }} />
        {e.operadores.map((p) => {
          const ativo = pessoaFiltro === p;
          const n = e.totPessoa.get(p) ?? 0;
          return (
            <button key={p} type="button" onClick={() => onPessoa(ativo ? null : p)} title={ativo ? "Tirar o filtro" : `Filtrar a lista por ${p}`}
              style={{ display: "flex", alignItems: "center", gap: 6, height: 30, padding: "0 10px", borderRadius: 999, cursor: "pointer",
                border: `1px solid ${ativo ? personColor(p) : "var(--pm-bc, var(--pm-b))"}`, background: ativo ? personColor(p) + "1f" : "transparent", color: "var(--pm-t)" }}>
              <span style={{ width: 8, height: 8, borderRadius: 999, background: personColor(p) }} />
              <span style={{ fontSize: 12.5 }}>{p}</span>
              <b style={{ ...MONO_H, fontSize: 12.5 }}>{n.toLocaleString("pt-BR")}</b>
              {e.total > 0 && <span style={{ fontSize: 11, color: "var(--pm-t3)" }}>{Math.round((n / e.total) * 100)}%</span>}
            </button>
          );
        })}
        {e.total === 0 && <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>Nenhum pedido embalado registrado.</span>}
      </div>
      {multi && e.dias.length > 0 && (
        <div style={{ overflowX: "auto", marginTop: 10 }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid var(--pm-b)" }}>
                <th style={{ ...th, textAlign: "left" }}>Dia</th>
                {e.operadores.map((p) => <th key={p} style={th}>{p}</th>)}
                <th style={th}>Total</th>
              </tr>
            </thead>
            <tbody>
              {e.dias.map((d) => (
                <tr key={d.dia} style={{ borderBottom: "1px solid var(--pm-b)" }}>
                  <td style={{ ...td, textAlign: "left", fontFamily: "inherit", textTransform: "capitalize" }}>{fDia(d.dia)}</td>
                  {e.operadores.map((p) => <td key={p} style={{ ...td, color: d.porPessoa.get(p) ? "var(--pm-t)" : "var(--pm-t3)" }}>{(d.porPessoa.get(p) ?? 0).toLocaleString("pt-BR")}</td>)}
                  <td style={{ ...td, fontWeight: 700 }}>{d.total.toLocaleString("pt-BR")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function HistoricoPage() {
  return <ProtecaoHistorico><LotesOuAnterior modo="historico" anterior={<HistoricoNovo />} /></ProtecaoHistorico>;
}

function MostrarMais({ total, limite, onMais }: { total: number; limite: number; onMais: () => void }) {
  if (total <= limite) return null;
  return (
    <div className="flex items-center justify-center gap-3 py-2">
      <span className="text-[12.5px] text-muted-foreground">Mostrando {limite} de {total}</span>
      <button onClick={onMais}
        className="border border-border bg-card rounded-lg px-4 py-2 text-[13px] font-semibold hover:bg-muted transition-colors">
        Mostrar mais {Math.min(LIMITE_LISTA, total - limite)}
      </button>
    </div>
  );
}

export const Route = createFileRoute("/historico-separacao")({
  validateSearch: (s: Record<string, unknown>): { modo: Modo } => ({
    modo: s.modo === "pedido" ? "pedido" : "tag",
  }),
  component: HistoricoPage,
});
