// Estoque: controle de estoque no app, no formato da tela de estoque do Tiny.
//   · Saldos: produtos físicos (simples e variações) com saldo, reservado e disponível do depósito Geral (espelho do
//     Tiny), o que está nos Fulls, venda de 30 dias e cobertura. Abrir a linha lê o Tiny AO VIVO (por depósito), mostra
//     os kits que levam o produto, o extrato do que o app lançou e deixa lançar entrada, saída ou balanço.
//   · Matéria-prima: saldo da Produção (farinha nos big bags, sacos, etiquetas) e o valor parado nela.
//   · Baixas das vendas: notas de venda emitidas pelo sistema e a saída delas no Tiny (rodada da noite, 21h).
// O estoque é o do Tiny (o que se lança aqui vai para o depósito Geral de lá, edge function `estoque`), MENOS os produtos
// controlados só pelo sistema (07/dez, `estoque_sistema_sku`; o teste começa pelo 16069): neles o saldo é o do livro do
// app (`view_estoque_sistema_saldo`) — produção, vendas, envios ao Full, lançamentos e estornos — e nada vai ao Tiny.
// Ver docs/estoque-controle-sistema.sql.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, RefreshCw, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { cn } from "@/lib/utils";
import { dataHoraBR, paginasVisiveis } from "@/lib/fiscal";
import { usePerfil } from "@/hooks/usePerfil";

type Aba = "saldos" | "materia" | "baixas";
type Filtro = "todos" | "sistema" | "negativo" | "zerado" | "reservado" | "sem_leitura";
type Ordem = "sku" | "menor" | "maior";
type Busca = { aba?: Aba; filtro?: Filtro; q?: string; pagina?: number; ordem?: Ordem; est?: string; dias?: number };
const FILTROS = ["todos", "sistema", "negativo", "zerado", "reservado", "sem_leitura"] as const;
export const Route = createFileRoute("/estoque")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    aba: s.aba === "baixas" || s.aba === "materia" ? s.aba : undefined,
    filtro: (FILTROS as readonly string[]).includes(String(s.filtro)) && s.filtro !== "todos" ? (s.filtro as Filtro) : undefined,
    q: typeof s.q === "string" && s.q ? s.q : undefined,
    pagina: Number(s.pagina) > 1 ? Number(s.pagina) : undefined,
    ordem: s.ordem === "menor" || s.ordem === "maior" ? s.ordem : undefined,
    est: typeof s.est === "string" && s.est ? s.est : undefined,
    dias: [7, 15, 30, 90].includes(Number(s.dias)) && Number(s.dias) !== 15 ? Number(s.dias) : undefined,
  }),
  component: EstoquePage,
});

const POR_PAGINA = 50;
const N = (v: number | null | undefined, casas = 0) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: casas }));
const BRL = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const VERMELHO = "#DC2626", AMBAR = "#D97706", VERDE = "#059669", ROXO = "var(--pm-a)";
const lerNumero = (t: string) => Number(t.trim().replace(/\./g, "").replace(",", "."));

/** chama a edge function `estoque` com a sessão de quem está logado */
async function chamarEstoque<T = any>(corpo: Record<string, unknown>): Promise<{ ok: boolean; status: number; j: T | null }> {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { ok: false, status: 401, j: { erro: "Entre de novo para continuar" } as T };
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/estoque`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify(corpo),
  });
  const j = (await r.json().catch(() => null)) as T | null;
  return { ok: r.ok && (j as any)?.ok !== false, status: r.status, j };
}

function EstoquePage() {
  const busca = Route.useSearch();
  const navigate = useNavigate({ from: "/estoque" });
  const aba: Aba = busca.aba ?? "saldos";
  const muda = (p: Partial<Busca>) => navigate({ search: (s: Busca) => ({ ...s, pagina: undefined, ...p }), replace: true, resetScroll: false });
  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="gz-title">Estoque</h1>
          <span className="gz-nota" style={{ maxWidth: 900 }}>
            O estoque é o do Tiny (depósito Geral): o que se lança aqui vai para lá, e a saída das vendas com nota emitida pelo sistema é lançada toda noite, às 21h.
            Os produtos com o selo <b style={{ color: ROXO }}>pelo sistema</b> são controlados só aqui: produção, vendas, envios ao Full e estornos ficam no sistema e não vão ao Tiny.
          </span>
        </div>
        <div className="gz-filtros flex gap-2">
          <button type="button" className="gz-chip" data-on={aba === "saldos"} onClick={() => muda({ aba: undefined, est: undefined })}>Saldos</button>
          <button type="button" className="gz-chip" data-on={aba === "materia"} onClick={() => muda({ aba: "materia", filtro: undefined, q: undefined, ordem: undefined, est: undefined })}>Matéria-prima</button>
          <button type="button" className="gz-chip" data-on={aba === "baixas"} onClick={() => muda({ aba: "baixas", filtro: undefined, q: undefined, ordem: undefined })}>Baixas das vendas</button>
        </div>
      </div>
      {aba === "saldos" ? <Saldos busca={busca} muda={muda} /> : aba === "materia" ? <MateriaPrima /> : <Baixas busca={busca} muda={muda} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ Saldos
type Linha = { sku: string; nome: string | null; marca: string | null; foto: string | null; saldo_geral: number | null; reservado_geral: number | null; estoque_atualizado_em: string | null };
type Extra = { sku: string; full_amazon: number | null; full_ml: number | null; full_shopee: number | null; full_transito: number | null; un30: number | null; custo: number | null; cobertura_dias: number | null; situacao: string | null; valor_full: number | null };
type Resumo = { valor_total: number; valor_geral: number; valor_full: number; parado: { valor: number }; ruptura?: { valor?: number; unidades_dia?: number; ruptura_empresa?: number }; atualizado_em?: string };
/** produto controlado só pelo sistema e o saldo dele no livro do app */
type Sis = { sku: string; saldo: number; desde: string; obs: string | null; por: string | null; balanco_em: string | null; produzido_30d: number; saida_30d: number; ultimo_mov_em: string | null };

/** os produtos controlados pelo sistema (poucos): um mapa sku → saldo. Sem a view (ou sem acesso), segue vazio. */
function useEstoqueSistema() {
  return useQuery({
    queryKey: ["estoque-sistema"], staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_estoque_sistema_saldo" as never)
        .select("sku, saldo, desde, obs, por, balanco_em, produzido_30d, saida_30d, ultimo_mov_em");
      if (error) return new Map<string, Sis>();
      return new Map(((data ?? []) as Sis[]).map((s) => [s.sku, s]));
    },
  });
}

function Saldos({ busca, muda }: { busca: Busca; muda: (p: Partial<Busca>) => void }) {
  const qc = useQueryClient();
  const filtro: Filtro = busca.filtro ?? "todos", pagina = busca.pagina ?? 1, ordem: Ordem = busca.ordem ?? "sku";
  const [rascunho, setRascunho] = useState(busca.q ?? "");
  const [aberto, setAberto] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => { if ((busca.q ?? "") !== rascunho.trim()) muda({ q: rascunho.trim() || undefined }); }, 400); return () => clearTimeout(t); }, [rascunho]); // eslint-disable-line react-hooks/exhaustive-deps
  const sisQ = useEstoqueSistema();
  const sisSkus = useMemo(() => [...(sisQ.data?.keys() ?? [])].sort(), [sisQ.data]);

  const aplicar = (q: any, f: Filtro) => {
    q = q.eq("tipo", "S");
    if (f === "sistema") q = q.in("sku", sisSkus.length ? sisSkus : ["__nenhum__"]);
    if (f === "negativo") q = q.lt("saldo_geral", 0);
    if (f === "zerado") q = q.eq("saldo_geral", 0);
    if (f === "reservado") q = q.gt("reservado_geral", 0);
    if (f === "sem_leitura") q = q.is("saldo_geral", null);
    const t = (busca.q ?? "").replace(/[%,()]/g, " ").trim();
    if (t) q = q.or(`sku.ilike.${t}%,nome.ilike.%${t.split(/\s+/).join("%")}%`);
    return q;
  };
  const contQ = useQuery({
    queryKey: ["estoque-cont", busca.q ?? "", sisSkus.join(",")], enabled: sisQ.isFetched,
    queryFn: async () => {
      const n = async (f: Filtro) => { const { count, error } = await aplicar(supabaseExternal.from("view_inventario_produtos").select("sku", { count: "exact", head: true }), f); if (error) throw error; return count ?? 0; };
      const v = await Promise.all(FILTROS.map((f) => n(f)));
      return Object.fromEntries(FILTROS.map((f, i) => [f, v[i]])) as Record<Filtro, number>;
    },
  });
  const listaQ = useQuery({
    queryKey: ["estoque-saldos", filtro, pagina, ordem, busca.q ?? "", filtro === "sistema" ? sisSkus.join(",") : ""], enabled: filtro !== "sistema" || sisQ.isFetched,
    queryFn: async () => {
      let q = aplicar(supabaseExternal.from("view_inventario_produtos").select("sku, nome, marca, foto, saldo_geral, reservado_geral, estoque_atualizado_em"), filtro);
      q = ordem === "sku" ? q.order("sku") : q.order("saldo_geral", { ascending: ordem === "menor", nullsFirst: false }).order("sku");
      const { data, error } = await q.range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);
      if (error) throw error;
      const linhas = (data ?? []) as Linha[];
      const skus = linhas.map((l) => l.sku);
      const extra = new Map<string, Extra>();
      if (skus.length) {
        const { data: ex } = await supabaseExternal.from("mv_estoque_valor").select("sku, full_amazon, full_ml, full_shopee, full_transito, un30, custo, cobertura_dias, situacao, valor_full").in("sku", skus);
        for (const e of (ex ?? []) as Extra[]) extra.set(e.sku, e);
      }
      // custo do cadastro para quem não está no retrato de valor (sem estoque nem venda): a coluna Valor em estoque usa
      const custo = new Map<string, number>();
      if (skus.length) {
        const { data: cs } = await supabaseExternal.from("produtos").select("sku, custo").in("sku", skus);
        for (const c of (cs ?? []) as { sku: string; custo: number | null }[]) if (Number(c.custo) > 0) custo.set(c.sku, Number(c.custo));
      }
      // o que já saiu no app (venda com nota do sistema) e o espelho do Tiny ainda não mostra; sem a view, segue sem
      const pend = new Map<string, number>();
      if (skus.length) {
        const { data: pv, error: ePv } = await supabaseExternal.from("view_estoque_saida_pendente").select("sku, unidades").in("sku", skus);
        if (!ePv) for (const x of (pv ?? []) as { sku: string; unidades: number }[]) pend.set(x.sku, Number(x.unidades));
      }
      return { linhas, extra, pend, custo };
    },
  });
  const resumoQ = useQuery({
    queryKey: ["estoque-resumo"], staleTime: 5 * 60_000,
    queryFn: async () => { const { data, error } = await supabaseExternal.rpc("dashboard_estoque_valor"); if (error) throw error; return data as Resumo; },
  });
  const linhas = listaQ.data?.linhas ?? [];
  const total = contQ.data?.[filtro] ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["estoque-saldos"] }); void qc.invalidateQueries({ queryKey: ["estoque-cont"] }); void qc.invalidateQueries({ queryKey: ["estoque-sistema"] });
  };
  const r = resumoQ.data;
  const abas: { k: Filtro; txt: string; cor?: string }[] = [
    { k: "todos", txt: "Todos" }, { k: "sistema", txt: "Pelo sistema", cor: ROXO }, { k: "negativo", txt: "Saldo negativo", cor: VERMELHO }, { k: "zerado", txt: "Zerados", cor: AMBAR },
    { k: "reservado", txt: "Com reserva" }, { k: "sem_leitura", txt: "Sem leitura do Tiny" },
  ];
  const trocaOrdem = () => muda({ ordem: ordem === "sku" ? "menor" : ordem === "menor" ? "maior" : undefined });
  return (
    <>
      {r && (
        <div className="gz-kpis">
          <div className="gz-kpi"><span className="gz-nota">Estoque a custo</span><b style={{ fontSize: 20 }}>{BRL(r.valor_total)}</b><span className="gz-nota">empresa + Fulls</span></div>
          <div className="gz-kpi"><span className="gz-nota">Na empresa (Geral)</span><b style={{ fontSize: 20 }}>{BRL(r.valor_geral)}</b><span className="gz-nota">depósito do galpão</span></div>
          <div className="gz-kpi"><span className="gz-nota">Nos Fulls</span><b style={{ fontSize: 20 }}>{BRL(r.valor_full)}</b><span className="gz-nota">Amazon, Mercado Livre e Shopee</span></div>
          <div className="gz-kpi"><span className="gz-nota">Parado</span><b style={{ fontSize: 20, color: AMBAR }}>{BRL(r.parado?.valor)}</b><span className="gz-nota">excesso + sem giro</span></div>
          <div className="gz-kpi"><span className="gz-nota">Saldo negativo no Tiny</span><b style={{ fontSize: 20, color: (contQ.data?.negativo ?? 0) > 0 ? VERMELHO : undefined }}>{contQ.data ? N(contQ.data.negativo) : "…"}</b><span className="gz-nota">produtos a acertar por contagem</span></div>
        </div>
      )}
      <div className="sticky z-10 -mx-4 md:-mx-10 px-4 md:px-10 py-2 flex items-center gap-3" style={{ top: "var(--topo, 69px)", background: "var(--pm-bg)" }}>
        <label className="gz-search" style={{ flex: 1 }}>
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
          <input value={rascunho} onChange={(e) => setRascunho(e.target.value)} placeholder="Pesquise por SKU ou nome do produto" aria-label="Pesquisar produtos" />
        </label>
        <button type="button" className="gz-btn gz-btn--text" onClick={recarregar} disabled={listaQ.isFetching}><RefreshCw className={cn("h-4 w-4", listaQ.isFetching && "animate-spin")} /> atualizar</button>
      </div>
      <div className="gz-tabs" role="tablist">
        {abas.map((a) => (
          <button key={a.k} type="button" role="tab" className="gz-tab" data-on={filtro === a.k} onClick={() => muda({ filtro: a.k === "todos" ? undefined : a.k })}>
            <span>{a.txt}</span><small style={{ color: a.cor && (contQ.data?.[a.k] ?? 0) > 0 ? a.cor : undefined }}>{contQ.data ? contQ.data[a.k] : "…"}</small>
          </button>
        ))}
      </div>
      {listaQ.error ? <div className="gz-nota" style={{ color: VERMELHO }}>Não foi possível ler o estoque: {String((listaQ.error as Error).message)}</div> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr>
              <th style={{ width: 28 }} /><th>Produto</th>
              <th className="r"><button type="button" onClick={trocaOrdem} title="Ordenar pelo saldo" style={{ font: "inherit", color: ordem === "sku" ? "inherit" : "var(--pm-a)", background: "none", border: 0, cursor: "pointer", padding: 0 }}>Saldo {ordem === "menor" ? "↑" : ordem === "maior" ? "↓" : ""}</button></th>
              <th className="r">Reservado</th><th className="r">Disponível</th><th className="r">Nos Fulls</th>
              <th className="r" title="Galpão (saldo positivo) e Fulls, ao custo do cadastro">Valor em estoque</th>
              <th className="r">A caminho</th><th className="r">Venda 30 d</th><th className="r">Cobertura</th><th>Lido do Tiny</th>
            </tr></thead>
            <tbody>
              {listaQ.isLoading && <tr><td colSpan={11} className="gz-nota">Carregando…</td></tr>}
              {!listaQ.isLoading && !linhas.length && <tr><td colSpan={11} className="gz-nota">{filtro === "sistema" ? "Nenhum produto controlado pelo sistema com esses filtros." : "Nenhum produto com esses filtros."}</td></tr>}
              {linhas.map((l) => {
                const e = listaQ.data?.extra.get(l.sku);
                const s = sisQ.data?.get(l.sku); // controlado só pelo sistema: o saldo é o do livro do app
                const fulls = e ? Number(e.full_amazon ?? 0) + Number(e.full_ml ?? 0) + Number(e.full_shopee ?? 0) : null;
                const pend = s ? 0 : listaQ.data?.pend.get(l.sku) ?? 0; // vendido com nota do sistema, ainda não baixado no saldo lido do Tiny
                const saldo = s ? Number(s.saldo) : l.saldo_geral == null ? null : Number(l.saldo_geral) - pend;
                const reservado = s ? null : l.reservado_geral == null ? null : Math.max(Number(l.reservado_geral) - pend, 0);
                const disp = s ? Number(s.saldo) : l.saldo_geral == null ? null : Number(l.saldo_geral) - Number(l.reservado_geral ?? 0);
                const custo = e?.custo ?? listaQ.data?.custo.get(l.sku) ?? null;
                const valorGalpao = custo != null && saldo != null ? Math.max(saldo, 0) * Number(custo) : null;
                const valorFull = Number(e?.valor_full ?? 0);
                const valor = custo == null ? null : (valorGalpao ?? 0) + valorFull;
                const on = aberto === l.sku;
                return (
                  <Fragment key={l.sku}>
                    <tr onClick={() => setAberto(on ? null : l.sku)} style={{ cursor: "pointer" }}>
                      <td>{on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" style={{ color: "var(--pm-t3)" }} />}</td>
                      <td>
                        <span className="flex items-center gap-3" style={{ minWidth: 260 }}>
                          {l.foto ? <img src={l.foto} alt="" loading="lazy" style={{ width: 36, height: 36, borderRadius: 6, objectFit: "cover", flex: "none", border: "1px solid var(--pm-b)" }} onError={(ev) => { (ev.target as HTMLImageElement).style.visibility = "hidden"; }} />
                            : <span style={{ width: 36, height: 36, borderRadius: 6, background: "var(--pm-s)", flex: "none" }} />}
                          <span className="flex flex-col" style={{ minWidth: 0 }}>
                            <span style={{ maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={l.nome ?? ""}>{l.nome ?? "—"}</span>
                            <span className="gz-nota"><span className="gz-code">{l.sku}</span>{l.marca ? ` · ${l.marca}` : ""}</span>
                          </span>
                        </span>
                      </td>
                      <td className="r" style={{ fontWeight: 600, color: saldo != null && saldo < 0 ? VERMELHO : undefined }}
                        title={s ? `Saldo do sistema (produção − vendas − envios ao Full ± lançamentos). O Tiny diz ${N(l.saldo_geral)}, mas não vale para este produto.`
                          : pend > 0 ? `No Tiny: ${N(l.saldo_geral)}. Já vendidas com nota do sistema e ainda não baixadas lá: ${N(pend)}` : undefined}>
                        {N(saldo)}
                        {s ? <span className="gz-nota" style={{ display: "block", fontWeight: 400 }}>sistema · Tiny {N(l.saldo_geral)}</span>
                          : pend > 0 && <span className="gz-nota" style={{ display: "block", fontWeight: 400 }}>Tiny {N(l.saldo_geral)} − {N(pend)}</span>}
                      </td>
                      <td className="r">{N(reservado)}</td>
                      <td className="r" style={{ color: disp != null && disp < 0 ? VERMELHO : undefined }}>{N(disp)}</td>
                      <td className="r" title={e ? `Amazon ${N(e.full_amazon)} · Mercado Livre ${N(e.full_ml)} · Shopee ${N(e.full_shopee)}` : ""}>{fulls ? N(fulls) : "—"}</td>
                      <td className="r" style={{ fontWeight: 600, whiteSpace: "nowrap" }}
                        title={custo == null ? "Sem custo no cadastro" : `Galpão ${BRL(valorGalpao)} + Fulls ${BRL(valorFull)} · custo ${BRL(custo)}/un`}>
                        {valor == null ? <span className="gz-nota">sem custo</span> : valor > 0 ? BRL(valor) : "—"}
                      </td>
                      <td className="r">{e?.full_transito ? N(e.full_transito) : "—"}</td>
                      <td className="r">{e?.un30 != null ? N(e.un30) : "—"}</td>
                      <td className="r" style={{ color: e?.cobertura_dias != null && e.cobertura_dias < 7 && Number(e.un30 ?? 0) > 0 ? VERMELHO : undefined }}>{e?.cobertura_dias != null ? `${N(e.cobertura_dias)} d` : "—"}</td>
                      <td className="gz-nota">
                        {s ? <span className="gz-status" style={{ color: ROXO, fontWeight: 600 }}><i style={{ background: ROXO }} />pelo sistema</span>
                          : l.estoque_atualizado_em ? dataHoraBR(l.estoque_atualizado_em) : "nunca"}
                      </td>
                    </tr>
                    {on && <tr><td colSpan={11} style={{ background: "var(--pm-s)", padding: 0 }}><DetalheProduto sku={l.sku} sis={s ?? null} onMudou={recarregar} /></td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="gz-nota">{N(total)} produto{total === 1 ? "" : "s"} · saldo do depósito Geral na última leitura do Tiny, já sem as vendas com nota do sistema que o Tiny ainda não baixou (abra o produto para ler agora); nos produtos "pelo sistema", o saldo do sistema</span>
        {paginas > 1 && (
          <nav className="gz-pager" aria-label="Páginas">
            <button type="button" disabled={pagina <= 1} onClick={() => muda({ pagina: pagina - 1 })}>‹</button>
            {paginasVisiveis(pagina, paginas).map((n, i) => n === null ? <span key={`g${i}`} style={{ color: "var(--pm-t3)", padding: "0 4px" }}>…</span>
              : <button key={n} type="button" data-on={n === pagina} onClick={() => muda({ pagina: n })}>{String(n).padStart(2, "0")}</button>)}
            <button type="button" disabled={pagina >= paginas} onClick={() => muda({ pagina: pagina + 1 })}>›</button>
          </nav>
        )}
      </div>
    </>
  );
}

type Deposito = { id: number | null; nome: string; saldo: number; reservado: number; disponivel: number; desconsiderar: boolean };
type Mov = { em: string | null; tipo: string; qtd: number | null; origem: string; ref: string | null; por: string | null; obs: string | null; ok: boolean | null };
type Detalhe = {
  ok: boolean; erro?: string; dias: number;
  produto: { sku: string; nome: string; tipo: string | null; custo: number | null };
  tiny: { ok: boolean; erro?: string; saldo?: number; reservado?: number; disponivel?: number; depositos?: Deposito[]; geral?: Deposito | null };
  fulls: { marketplace: string; shop_id: number | null; warehouse: string | null; sku_marketplace: string | null; sellable: number | null; reserved: number | null; in_transit: number | null; unsellable: number | null; atualizado_em: string | null }[];
  kits_que_levam: { sku_kit: string; nome_kit: string | null; quantidade: number }[];
  extrato: Mov[];
};
const TIPO_MOV: Record<string, { txt: string; cor: string }> = { E: { txt: "Entrada", cor: VERDE }, S: { txt: "Saída", cor: VERMELHO }, B: { txt: "Balanço", cor: AMBAR } };
const MKT: Record<string, string> = { amazon: "Amazon", mercadolivre: "Mercado Livre", ml: "Mercado Livre", shopee: "Shopee" };

function DetalheProduto({ sku, sis, onMudou }: { sku: string; sis: Sis | null; onMudou: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const admin = !!perfil?.modulos.includes("todos");
  const q = useQuery({
    queryKey: ["estoque-produto", sku], staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: async () => { const r = await chamarEstoque<Detalhe>({ modulo: "produto", sku }); if (!r.ok || !r.j) throw new Error((r.j as any)?.erro ?? `não foi possível ler (${r.status})`); return r.j; },
  });
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["estoque-produto", sku] }); onMudou(); };
  if (q.isLoading) return <div className="gz-nota" style={{ padding: 16 }}>Lendo o Tiny agora…</div>;
  if (q.error || !q.data) return <div className="gz-nota" style={{ padding: 16, color: VERMELHO }}>{String((q.error as Error)?.message ?? "sem dados")}</div>;
  const d = q.data;
  const fisico = String(d.produto.tipo ?? "S") === "S";
  const extratoTiny = sis ? d.extrato.filter((m) => !String(m.origem).startsWith("sis_")) : d.extrato;
  return (
    <div className="flex flex-col gap-5" style={{ padding: "16px 18px 20px" }}>
      {sis && <PainelSistema sku={sku} sis={sis} custo={d.produto.custo} admin={admin} onMudou={recarregar} />}
      <div className="grid gap-6" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))" }}>
        <section className="flex flex-col gap-2">
          <h3 className="gz-h2" style={{ fontSize: 14 }}>No Tiny agora, por depósito{sis ? " (não vale para este produto)" : ""}</h3>
          {!d.tiny.ok ? <span className="gz-nota" style={{ color: VERMELHO }}>{d.tiny.erro}</span> : (
            <table className="gz-table">
              <thead><tr><th>Depósito</th><th className="r">Saldo</th><th className="r">Reservado</th><th className="r">Disponível</th></tr></thead>
              <tbody>
                {(d.tiny.depositos ?? []).map((x) => (
                  <tr key={`${x.id}-${x.nome}`} style={{ opacity: x.saldo === 0 && x.reservado === 0 ? 0.55 : 1 }}>
                    <td>{x.nome}{x.desconsiderar && <span className="gz-nota"> · não conta no saldo</span>}</td>
                    <td className="r" style={{ fontWeight: 600, color: x.saldo < 0 ? VERMELHO : undefined }}>{N(x.saldo)}</td><td className="r">{N(x.reservado)}</td><td className="r">{N(x.disponivel)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <span className="gz-nota">Custo no cadastro: {BRL(d.produto.custo)}. O Tiny envia aos marketplaces o disponível (saldo menos reservado).</span>
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="gz-h2" style={{ fontSize: 14 }}>Nos Fulls (lido dos marketplaces)</h3>
          {!d.fulls.length ? <span className="gz-nota">Este produto não está em nenhum Full com este código.</span> : (
            <table className="gz-table">
              <thead><tr><th>Onde</th><th className="r">Disponível</th><th className="r">Reservado</th><th className="r">A caminho</th><th className="r">Inutilizável</th></tr></thead>
              <tbody>{d.fulls.map((x, i) => (
                <tr key={i}><td title={x.sku_marketplace ?? ""}>{MKT[x.marketplace] ?? x.marketplace}{x.warehouse ? ` · ${x.warehouse}` : ""}</td><td className="r">{N(x.sellable)}</td><td className="r">{N(x.reserved)}</td><td className="r">{N(x.in_transit)}</td><td className="r" style={{ color: Number(x.unsellable ?? 0) > 0 ? AMBAR : undefined }}>{N(x.unsellable)}</td></tr>
              ))}</tbody>
            </table>
          )}
          {d.kits_que_levam.length > 0 && (
            <span className="gz-nota">
              {d.kits_que_levam.length} kit{d.kits_que_levam.length === 1 ? "" : "s"} saem deste estoque: {d.kits_que_levam.slice(0, 8).map((k) => `${k.sku_kit} (${N(k.quantidade)}×)`).join(", ")}{d.kits_que_levam.length > 8 ? "…" : ""}
            </span>
          )}
        </section>
      </div>
      {!sis && fisico && d.tiny.ok && d.tiny.geral && <Lancar sku={sku} saldo={d.tiny.geral.saldo} onFeito={recarregar} />}
      {!sis && fisico && admin && <AtivarSistema sku={sku} saldoTiny={d.tiny.geral?.saldo ?? null} onFeito={recarregar} />}
      <section className="flex flex-col gap-2">
        <h3 className="gz-h2" style={{ fontSize: 14 }}>{sis ? `O que o sistema lançou no Tiny nos últimos ${d.dias} dias (antes do controle pelo sistema)` : `O que o sistema lançou nos últimos ${d.dias} dias`}</h3>
        {!extratoTiny.length ? <span className="gz-nota">Nenhum lançamento do sistema neste produto no período.</span> : (
          <div className="overflow-x-auto">
            <table className="gz-table">
              <thead><tr><th>Quando</th><th>Tipo</th><th className="r">Quantidade</th><th>Origem</th><th>Referência</th><th>Quem</th><th>Observação</th></tr></thead>
              <tbody>{extratoTiny.map((m, i) => {
                const t = TIPO_MOV[m.tipo] ?? { txt: m.tipo, cor: "var(--pm-t3)" };
                return (
                  <tr key={i} style={{ opacity: m.ok === false ? 0.7 : 1 }}>
                    <td style={{ whiteSpace: "nowrap" }}>{dataHoraBR(m.em)}</td>
                    <td><span className="gz-status"><i style={{ background: t.cor }} />{t.txt}</span></td>
                    <td className="r" style={{ fontWeight: 600 }}>{m.tipo === "S" ? "−" : m.tipo === "E" ? "+" : "="}{N(m.qtd)}</td>
                    <td>{m.origem}</td><td className="gz-nota">{m.ref ?? "—"}</td><td className="gz-nota">{m.por ?? "—"}</td>
                    <td className="gz-nota" style={{ color: m.ok === false ? AMBAR : undefined }}>{m.obs ?? "—"}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        <span className="gz-nota">Só aparece o que saiu do sistema (vendas com nota do sistema, compras, envios ao Full, produção, contagem, falta e lançamentos feitos aqui). O que o Tiny baixou sozinho ou foi lançado na tela dele não aparece: a API do Tiny não entrega o extrato.</span>
      </section>
    </div>
  );
}

const campo: React.CSSProperties = { height: 34, padding: "0 10px", border: "1px solid var(--pm-bc)", borderRadius: 6, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" };
function Lancar({ sku, saldo, onFeito }: { sku: string; saldo: number; onFeito: () => void }) {
  const [tipo, setTipo] = useState<"E" | "S" | "B">("E");
  const [qtd, setQtd] = useState("");
  const [obs, setObs] = useState("");
  const [previa, setPrevia] = useState<{ saldo_hoje: number; saldo_depois: number; reservado: number; aviso: string | null; chave: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const n = Number(qtd.trim().replace(/\./g, "").replace(",", "."));
  const valido = qtd.trim() !== "" && Number.isFinite(n) && n >= 0 && (tipo === "B" || n > 0) && obs.trim().length >= 3;
  const chave = `${tipo}|${n}|${obs.trim()}`;
  const corpo = { modulo: "lancar", sku, tipo, quantidade: n, obs: obs.trim() };
  async function conferir() {
    setOcupado(true);
    const r = await chamarEstoque<any>(corpo);
    setOcupado(false);
    if (!r.ok) { toast.error(r.j?.erro ?? "Não foi possível conferir"); return; }
    setPrevia({ saldo_hoje: r.j.saldo_hoje, saldo_depois: r.j.saldo_depois, reservado: r.j.reservado, aviso: r.j.aviso ?? null, chave });
  }
  async function lancar() {
    if (!previa || previa.chave !== chave) return;
    setOcupado(true);
    const r = await chamarEstoque<any>({ ...corpo, confirmar: true });
    setOcupado(false);
    if (!r.ok) { toast.error(r.j?.erro ?? "O Tiny não aceitou o lançamento"); return; }
    toast.success(r.j?.nada ? "O saldo já era esse: nada foi lançado" : `Lançado no Tiny: saldo ${N(r.j?.saldo_antes)} → ${N(r.j?.saldo_depois)}`);
    setQtd(""); setObs(""); setPrevia(null); onFeito();
  }
  const pronta = previa && previa.chave === chave;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="gz-h2" style={{ fontSize: 14 }}>Lançar no estoque (depósito Geral do Tiny)</h3>
      <div className="flex flex-wrap items-end gap-3">
        <div className="gz-filtros flex gap-1">
          {(["E", "S", "B"] as const).map((t) => <button key={t} type="button" className="gz-chip" data-on={tipo === t} onClick={() => { setTipo(t); setPrevia(null); }}>{TIPO_MOV[t].txt}</button>)}
        </div>
        <label className="flex flex-col gap-1" style={{ width: 150 }}><span className="gz-nota">{tipo === "B" ? "Saldo que vai ficar" : "Quantidade"}</span>
          <input style={campo} inputMode="decimal" value={qtd} onChange={(e) => { setQtd(e.target.value); setPrevia(null); }} placeholder={tipo === "B" ? `hoje ${N(saldo)}` : "unidades"} />
        </label>
        <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 240 }}><span className="gz-nota">Motivo (vai na observação do lançamento no Tiny)</span>
          <input style={campo} value={obs} maxLength={200} onChange={(e) => { setObs(e.target.value); setPrevia(null); }} placeholder="ex.: avaria, contagem da prateleira, brinde" />
        </label>
        {!pronta ? <button type="button" className="gz-btn gz-btn--outline" disabled={!valido || ocupado} onClick={() => void conferir()}>{ocupado ? "Conferindo…" : "Conferir"}</button>
          : <button type="button" className="gz-btn gz-btn--primary" disabled={ocupado} onClick={() => void lancar()}>{ocupado ? "Lançando…" : "Confirmar no Tiny"}</button>}
      </div>
      {pronta && (
        <span className="gz-nota" style={{ color: previa.aviso ? AMBAR : undefined }}>
          Saldo do Geral: <b>{N(previa.saldo_hoje)}</b> → <b>{N(previa.saldo_depois)}</b> ({N(previa.reservado)} reservados){previa.aviso ? ` · ${previa.aviso}` : ""}
        </span>
      )}
      {tipo === "B" && <span className="gz-nota">Balanço troca o saldo pelo número digitado. Pedido já separado que ainda não baixou no Tiny está no saldo, mas não na prateleira.</span>}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ Controle pelo sistema
type MovSis = { id: number; tipo: "E" | "S" | "B"; quantidade: number; custo_unit: number | null; origem: string; ref: string | null; descricao: string | null; obs: string | null; por: string | null; em: string };
const ORIGEM_SIS: Record<string, string> = {
  sis_inicial: "Saldo de partida", sis_producao: "Produção", sis_venda: "Venda", sis_full: "Envio ao Full", sis_manual: "Lançamento", sis_estorno: "Estorno",
};

/** Produto controlado só pelo sistema: saldo, extrato com saldo linha a linha, estorno e lançamento (nada vai ao Tiny). */
function PainelSistema({ sku, sis, custo, admin, onMudou }: { sku: string; sis: Sis; custo: number | null; admin: boolean; onMudou: () => void }) {
  const qc = useQueryClient();
  const [ocupado, setOcupado] = useState<number | "sync" | "sair" | null>(null);
  const [todos, setTodos] = useState(false);
  const movQ = useQuery({
    queryKey: ["estoque-sis-mov", sku], staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("estoque_movimento" as never)
        .select("id, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em")
        .eq("sku", sku).like("origem", "sis_%").gte("em", sis.desde)
        .order("em", { ascending: true }).order("id", { ascending: true }).limit(2000);
      if (error) throw error;
      return (data ?? []) as MovSis[];
    },
  });
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["estoque-sis-mov", sku] }); onMudou(); };
  // saldo depois de cada lançamento (o balanço troca o saldo) e quem já foi estornado
  const linhas = useMemo(() => {
    const ms = movQ.data ?? [];
    const estornado = new Map<number, MovSis>();
    for (const m of ms) if (m.origem === "sis_estorno" && m.ref?.startsWith("m:")) estornado.set(Number(m.ref.slice(2)), m);
    let saldo = 0;
    const comSaldo = ms.map((m) => {
      const q = Number(m.quantidade);
      saldo = m.tipo === "B" ? q : m.tipo === "E" ? saldo + q : saldo - q;
      return { ...m, saldo, estorno: estornado.get(m.id) ?? null };
    });
    return comSaldo.reverse();
  }, [movQ.data]);
  const saldoAtual = Number(sis.saldo);

  async function estornar(m: MovSis) {
    const sinal = m.tipo === "E" ? -1 : 1;
    const depois = saldoAtual + sinal * Number(m.quantidade);
    const motivo = window.prompt(
      `Estornar "${m.descricao ?? ORIGEM_SIS[m.origem] ?? m.origem}" (${m.tipo === "E" ? "+" : "−"}${N(m.quantidade)})?\n\n` +
      `O saldo do sistema vai de ${N(saldoAtual)} para ${N(depois)}. Nada vai ao Tiny.\n\nEscreva o motivo:`,
    );
    if (motivo == null) return;
    if (motivo.trim().length < 3) { toast.error("Escreva o motivo (3 letras ou mais)"); return; }
    setOcupado(m.id);
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_estornar" as never, { p_id: m.id, p_motivo: motivo.trim() } as never);
    setOcupado(null);
    if (error) { toast.error(error.message); return; }
    toast.success(`Estornado. Saldo agora: ${N((data as { saldo?: number } | null)?.saldo ?? depois)}`);
    recarregar();
  }
  async function sincronizar() {
    setOcupado("sync");
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_sincronizar" as never, { p_sku: sku } as never);
    setOcupado(null);
    if (error) { toast.error(error.message); return; }
    const r = (data ?? {}) as { producao?: number; vendas?: number; envios_full?: number; estornos?: number };
    const n = (r.producao ?? 0) + (r.vendas ?? 0) + (r.envios_full ?? 0) + (r.estornos ?? 0);
    toast.success(n ? `Atualizado: ${r.producao ?? 0} lote(s), ${r.vendas ?? 0} venda(s), ${r.envios_full ?? 0} envio(s) ao Full, ${r.estornos ?? 0} estorno(s) automático(s)` : "Nada novo: o estoque do sistema já estava em dia");
    recarregar();
  }
  async function sair() {
    if (!window.confirm(`Voltar o ${sku} ao controle pelo Tiny?\n\nO saldo passa a ser o do Tiny de novo e o sistema para de lançar produção, vendas e envios deste produto. O histórico do sistema fica guardado.`)) return;
    setOcupado("sair");
    const { error } = await supabaseExternal.rpc("estoque_sistema_desativar" as never, { p_sku: sku } as never);
    setOcupado(null);
    if (error) { toast.error(error.message); return; }
    toast.success("O produto voltou ao controle pelo Tiny");
    onMudou();
  }

  const visiveis = todos ? linhas : linhas.slice(0, 30);
  return (
    <section className="flex flex-col gap-3" style={{ border: `1px solid ${ROXO}`, borderRadius: 10, padding: 14, background: "var(--pm-bg)" }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="gz-h2" style={{ fontSize: 15, color: ROXO }}>Estoque controlado pelo sistema</h3>
          <span className="gz-nota" style={{ maxWidth: 760 }}>
            Desde {dataHoraBR(sis.desde)}. Lote encerrado na Produção entra sozinho; vendas que saem do galpão (Shopee, Mercado Livre e TikTok, com os kits abertos) e envios ao Full marcados como enviados saem sozinhos, a cada 10 minutos.
            Pedido cancelado e lote reaberto são estornados sozinhos. Nada disso vai ao Tiny.
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="gz-btn gz-btn--outline" disabled={ocupado != null} onClick={() => void sincronizar()}>
            <RefreshCw className={cn("h-4 w-4", ocupado === "sync" && "animate-spin")} /> Atualizar agora
          </button>
          {admin && <button type="button" className="gz-btn gz-btn--text" disabled={ocupado != null} onClick={() => void sair()}>voltar ao Tiny</button>}
        </div>
      </div>
      <div className="gz-kpis">
        <div className="gz-kpi"><span className="gz-nota">Saldo no galpão</span><b style={{ fontSize: 22, color: saldoAtual < 0 ? VERMELHO : undefined }}>{N(saldoAtual)}</b><span className="gz-nota">{custo ? `${BRL(Math.max(saldoAtual, 0) * custo)} ao custo` : "sem custo no cadastro"}</span></div>
        <div className="gz-kpi"><span className="gz-nota">Produzido em 30 dias</span><b style={{ fontSize: 20 }}>{N(sis.produzido_30d)}</b><span className="gz-nota">lotes encerrados</span></div>
        <div className="gz-kpi"><span className="gz-nota">Saiu em 30 dias</span><b style={{ fontSize: 20 }}>{N(sis.saida_30d)}</b><span className="gz-nota">vendas do galpão e envios ao Full</span></div>
        <div className="gz-kpi"><span className="gz-nota">Última contagem</span><b style={{ fontSize: 16 }}>{sis.balanco_em ? dataHoraBR(sis.balanco_em) : "—"}</b><span className="gz-nota">o saldo parte dela</span></div>
      </div>
      <LancarSistema sku={sku} saldo={saldoAtual} onFeito={recarregar} />
      {movQ.error ? <span className="gz-nota" style={{ color: VERMELHO }}>Não foi possível ler o extrato: {String((movQ.error as Error).message)}</span> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>Quando</th><th>Tipo</th><th>Origem</th><th className="r">Quantidade</th><th className="r">Saldo</th><th>Descrição</th><th>Quem</th><th className="r" /></tr></thead>
            <tbody>
              {movQ.isLoading && <tr><td colSpan={8} className="gz-nota">Carregando…</td></tr>}
              {!movQ.isLoading && !linhas.length && <tr><td colSpan={8} className="gz-nota">Nenhum lançamento ainda.</td></tr>}
              {visiveis.map((m) => {
                const t = TIPO_MOV[m.tipo] ?? { txt: m.tipo, cor: "var(--pm-t3)" };
                const podeEstornar = (m.tipo === "E" || m.tipo === "S") && m.origem !== "sis_estorno" && !m.estorno;
                return (
                  <tr key={m.id} style={{ opacity: m.estorno ? 0.55 : 1 }}>
                    <td style={{ whiteSpace: "nowrap" }}>{dataHoraBR(m.em)}</td>
                    <td><span className="gz-status"><i style={{ background: t.cor }} />{t.txt}</span></td>
                    <td>{ORIGEM_SIS[m.origem] ?? m.origem}</td>
                    <td className="r" style={{ fontWeight: 600, textDecoration: m.estorno ? "line-through" : undefined }}>{m.tipo === "S" ? "−" : m.tipo === "E" ? "+" : "="}{N(m.quantidade)}</td>
                    <td className="r" style={{ color: m.saldo < 0 ? VERMELHO : undefined }}>{N(m.saldo)}</td>
                    <td className="gz-nota" style={{ maxWidth: 420 }}>
                      {m.descricao ?? "—"}{m.obs ? ` · ${m.obs}` : ""}
                      {m.estorno && <span style={{ display: "block", color: AMBAR }}>estornado em {dataHoraBR(m.estorno.em)} por {m.estorno.por ?? "—"}{m.estorno.obs ? `: ${m.estorno.obs}` : ""}</span>}
                    </td>
                    <td className="gz-nota">{m.por ?? "—"}</td>
                    <td className="r">
                      {podeEstornar && (
                        <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} disabled={ocupado != null} onClick={() => void estornar(m)}>
                          {ocupado === m.id ? "Estornando…" : "Estornar"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {linhas.length > 30 && (
        <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }} onClick={() => setTodos(!todos)}>
          {todos ? "mostrar só os 30 mais recentes" : `mostrar todos os ${linhas.length} lançamentos`}
        </button>
      )}
      <span className="gz-nota">
        Estornar lança o contrário agora (o lançamento original fica riscado). Balanço não se estorna: faça uma nova contagem.
        A venda sai do saldo na data do pedido; ao contar, conte também o que já foi vendido e ainda está na prateleira esperando a separação.
      </span>
    </section>
  );
}

function LancarSistema({ sku, saldo, onFeito }: { sku: string; saldo: number; onFeito: () => void }) {
  const [tipo, setTipo] = useState<"E" | "S" | "B">("E");
  const [qtd, setQtd] = useState("");
  const [obs, setObs] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const n = lerNumero(qtd);
  const valido = qtd.trim() !== "" && Number.isFinite(n) && n >= 0 && (tipo === "B" || n > 0) && obs.trim().length >= 3;
  const depois = tipo === "B" ? n : tipo === "E" ? saldo + n : saldo - n;
  async function lancar() {
    const txt = tipo === "B" ? `Contagem: o saldo do ${sku} passa a ser ${N(n)}` : `${TIPO_MOV[tipo].txt} de ${N(n)} no ${sku}`;
    if (!window.confirm(`${txt}?\n\nSaldo do sistema: ${N(saldo)} → ${N(depois)}. Fica só no sistema (não vai ao Tiny).\nMotivo: ${obs.trim()}`)) return;
    setOcupado(true);
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_lancar" as never, { p_sku: sku, p_tipo: tipo, p_qtd: n, p_obs: obs.trim() } as never);
    setOcupado(false);
    if (error) { toast.error(error.message); return; }
    const r = (data ?? {}) as { saldo_antes?: number; saldo_depois?: number };
    toast.success(`Lançado no sistema: saldo ${N(r.saldo_antes)} → ${N(r.saldo_depois)}`);
    setQtd(""); setObs(""); onFeito();
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="gz-filtros flex gap-1">
        {(["E", "S", "B"] as const).map((t) => <button key={t} type="button" className="gz-chip" data-on={tipo === t} onClick={() => setTipo(t)}>{t === "B" ? "Contagem" : TIPO_MOV[t].txt}</button>)}
      </div>
      <label className="flex flex-col gap-1" style={{ width: 150 }}><span className="gz-nota">{tipo === "B" ? "Saldo contado" : "Quantidade"}</span>
        <input style={campo} inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} placeholder={tipo === "B" ? `hoje ${N(saldo)}` : "unidades"} />
      </label>
      <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 240 }}><span className="gz-nota">Motivo</span>
        <input style={campo} value={obs} maxLength={200} onChange={(e) => setObs(e.target.value)} placeholder="ex.: contagem da prateleira, avaria, amostra" />
      </label>
      <button type="button" className="gz-btn gz-btn--primary" disabled={!valido || ocupado} onClick={() => void lancar()}>{ocupado ? "Lançando…" : "Lançar no sistema"}</button>
      {valido && <span className="gz-nota" style={{ width: "100%" }}>Saldo do sistema: <b>{N(saldo)}</b> → <b style={{ color: depois < 0 ? VERMELHO : undefined }}>{N(depois)}</b></span>}
    </div>
  );
}

/** Só o administrador: passar um produto para o controle pelo sistema, com o saldo contado de partida. */
function AtivarSistema({ sku, saldoTiny, onFeito }: { sku: string; saldoTiny: number | null; onFeito: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [qtd, setQtd] = useState("");
  const [obs, setObs] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const n = lerNumero(qtd);
  const valido = qtd.trim() !== "" && Number.isFinite(n) && n >= 0;
  async function ativar() {
    if (!window.confirm(
      `Passar o ${sku} para o controle pelo sistema, com saldo de partida ${N(n)}?\n\n` +
      `Daqui em diante a produção, as vendas e os envios ao Full deste produto entram e saem só no sistema; o Lançar no Tiny da Produção some para ele.\n` +
      `O saldo do Tiny (${N(saldoTiny)}) não é mexido e continua sendo o que o Tiny manda aos marketplaces.`,
    )) return;
    setOcupado(true);
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_ativar" as never, { p_sku: sku, p_saldo: n, p_obs: obs.trim() || null } as never);
    setOcupado(false);
    if (error) { toast.error(error.message); return; }
    toast.success(`${sku} agora é controlado pelo sistema (saldo ${N((data as { saldo?: number } | null)?.saldo ?? n)})`);
    onFeito();
  }
  if (!aberto) {
    return <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }} onClick={() => setAberto(true)}>Controlar este produto só pelo sistema…</button>;
  }
  return (
    <section className="flex flex-col gap-2">
      <h3 className="gz-h2" style={{ fontSize: 14 }}>Controlar só pelo sistema</h3>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1" style={{ width: 170 }}><span className="gz-nota">Saldo contado agora</span>
          <input style={campo} inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} placeholder={saldoTiny != null ? `Tiny diz ${N(saldoTiny)}` : "unidades"} />
        </label>
        <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 240 }}><span className="gz-nota">Observação (opcional)</span>
          <input style={campo} value={obs} maxLength={200} onChange={(e) => setObs(e.target.value)} placeholder="ex.: contagem da prateleira em 07/12" />
        </label>
        <button type="button" className="gz-btn gz-btn--primary" disabled={!valido || ocupado} onClick={() => void ativar()}>{ocupado ? "Ativando…" : "Ativar"}</button>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => setAberto(false)}>cancelar</button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ Matéria-prima
type Mp = { insumo_id: number; nome: string; tipo: string; unidade: string; custo_referencia: number | null; entradas: number; consumido: number; saldo: number; custo_medio: number | null; ultima_entrada: string | null };
type Bag = { id: number; codigo: string; insumo_id: number | null; insumo: string | null; fornecedor_nome: string | null; nf_numero: string | null; recebido_em: string | null; qtd_inicial_kg: number; custo_kg: number | null; saldo_kg: number; lote_aberto: string | null; a_classificar: boolean | null };
const TIPO_MP: Record<string, string> = { farinha: "Farinha", embalagem: "Embalagem", etiqueta: "Etiqueta" };

function MateriaPrima() {
  const [tipo, setTipo] = useState<string>("todos");
  const [aberto, setAberto] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ["estoque-mp"], staleTime: 60_000,
    queryFn: async () => {
      const desde = new Date(Date.now() - 30 * 86400_000).toISOString();
      const [mp, bags, cons] = await Promise.all([
        supabaseExternal.from("view_producao_estoque" as never).select("insumo_id, nome, tipo, unidade, custo_referencia, entradas, consumido, saldo, custo_medio, ultima_entrada"),
        supabaseExternal.from("view_producao_big_bag" as never).select("id, codigo, insumo_id, insumo, fornecedor_nome, nf_numero, recebido_em, qtd_inicial_kg, custo_kg, saldo_kg, lote_aberto, a_classificar").gt("saldo_kg", 0.5).order("recebido_em"),
        supabaseExternal.from("producao_consumo" as never).select("insumo_id, quantidade").gte("em", desde).limit(5000),
      ]);
      if (mp.error) throw mp.error;
      const consumo = new Map<number, number>();
      for (const c of (cons.data ?? []) as { insumo_id: number | null; quantidade: number }[]) if (c.insumo_id != null) consumo.set(c.insumo_id, (consumo.get(c.insumo_id) ?? 0) + Number(c.quantidade));
      return { mp: (mp.data ?? []) as Mp[], bags: (bags.data ?? []) as Bag[], consumo };
    },
  });
  const linhas = useMemo(() => {
    const d = q.data;
    if (!d) return [];
    return d.mp.map((m) => {
      const bags = d.bags.filter((b) => b.insumo_id === m.insumo_id);
      const custo = m.custo_medio ?? m.custo_referencia;
      // farinha: valor pelos big bags (custo de cada um); o resto: saldo positivo × custo médio (ou de referência)
      const valor = bags.length ? bags.reduce((a, b) => a + Number(b.saldo_kg) * Number(b.custo_kg ?? custo ?? 0), 0)
        : custo != null ? Math.max(Number(m.saldo), 0) * Number(custo) : null;
      const c30 = d.consumo.get(m.insumo_id) ?? 0;
      const cobertura = c30 > 0 && Number(m.saldo) > 0 ? Number(m.saldo) / (c30 / 30) : null;
      return { ...m, bags, custo, valor, c30, cobertura };
    }).sort((a, b) => (b.valor ?? 0) - (a.valor ?? 0));
  }, [q.data]);
  const semClasse = (q.data?.bags ?? []).filter((b) => b.insumo_id == null || b.a_classificar);
  const visiveis = tipo === "todos" ? linhas : linhas.filter((l) => l.tipo === tipo);
  const total = linhas.reduce((a, l) => a + (l.valor ?? 0), 0);
  const totalTipo = (t: string) => linhas.filter((l) => l.tipo === t).reduce((a, l) => a + (l.valor ?? 0), 0);
  const bagsComSaldo = (q.data?.bags ?? []).length;
  const kgFarinha = (q.data?.bags ?? []).reduce((a, b) => a + Number(b.saldo_kg), 0);
  const negativos = linhas.filter((l) => Number(l.saldo) < 0);
  const tipos = ["todos", ...Array.from(new Set(linhas.map((l) => l.tipo)))];
  const un = (v: number | null | undefined, u: string) => (v == null ? "—" : `${N(v, u === "kg" ? 1 : 0)} ${u}`);
  return (
    <>
      <div className="gz-kpis">
        <div className="gz-kpi"><span className="gz-nota">Matéria-prima a custo</span><b style={{ fontSize: 20 }}>{q.data ? BRL(total) : "…"}</b><span className="gz-nota">saldo da Produção (fica só no app)</span></div>
        <div className="gz-kpi"><span className="gz-nota">Farinha nos big bags</span><b style={{ fontSize: 20 }}>{q.data ? `${N(kgFarinha)} kg` : "…"}</b><span className="gz-nota">{bagsComSaldo} big bag{bagsComSaldo === 1 ? "" : "s"} com saldo · {BRL(totalTipo("farinha"))}</span></div>
        <div className="gz-kpi"><span className="gz-nota">Embalagens e etiquetas</span><b style={{ fontSize: 20 }}>{q.data ? BRL(totalTipo("embalagem") + totalTipo("etiqueta")) : "…"}</b><span className="gz-nota">pelo custo médio das entradas</span></div>
        <div className="gz-kpi"><span className="gz-nota">Saldo negativo</span><b style={{ fontSize: 20, color: negativos.length ? AMBAR : undefined }}>{q.data ? N(negativos.length) : "…"}</b><span className="gz-nota">entradas não registradas na Produção</span></div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="gz-filtros flex flex-wrap gap-2">
          {tipos.map((t) => <button key={t} type="button" className="gz-chip" data-on={tipo === t} onClick={() => setTipo(t)}>{t === "todos" ? "Todas" : TIPO_MP[t] ?? t} {t === "todos" ? linhas.length : linhas.filter((l) => l.tipo === t).length}</button>)}
        </div>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar</button>
      </div>
      {q.error ? <div className="gz-nota" style={{ color: VERMELHO }}>Não foi possível ler a matéria-prima: {String((q.error as Error).message)}</div> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr>
              <th style={{ width: 28 }} /><th>Matéria-prima</th><th>Tipo</th><th className="r">Saldo</th><th className="r">Custo</th><th className="r">Valor em estoque</th>
              <th className="r">Consumo 30 d</th><th className="r">Cobertura</th><th>Última entrada</th>
            </tr></thead>
            <tbody>
              {q.isLoading && <tr><td colSpan={9} className="gz-nota">Carregando…</td></tr>}
              {!q.isLoading && !visiveis.length && <tr><td colSpan={9} className="gz-nota">Nenhuma matéria-prima cadastrada na Produção.</td></tr>}
              {visiveis.map((m) => {
                const on = aberto === m.insumo_id;
                const neg = Number(m.saldo) < 0;
                return (
                  <Fragment key={m.insumo_id}>
                    <tr onClick={() => m.bags.length && setAberto(on ? null : m.insumo_id)} style={{ cursor: m.bags.length ? "pointer" : undefined }}>
                      <td>{m.bags.length ? (on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" style={{ color: "var(--pm-t3)" }} />) : null}</td>
                      <td>{m.nome}{m.bags.length > 0 && <span className="gz-nota"> · {m.bags.length} big bag{m.bags.length === 1 ? "" : "s"}</span>}</td>
                      <td className="gz-nota">{TIPO_MP[m.tipo] ?? m.tipo}</td>
                      <td className="r" style={{ fontWeight: 600, color: neg ? AMBAR : undefined }} title={neg ? `Entraram ${un(m.entradas, m.unidade)} e foram consumidas ${un(m.consumido, m.unidade)}: faltam entradas registradas em Produção › Entradas` : undefined}>
                        {un(m.saldo, m.unidade)}
                        {neg && <span className="gz-nota" style={{ display: "block", fontWeight: 400 }}>falta registrar entrada</span>}
                      </td>
                      <td className="r gz-nota" title={m.custo_medio == null ? "Custo de referência (sem entrada registrada)" : "Custo médio das entradas"}>{m.custo != null ? `${BRL(m.custo)}/${m.unidade}` : "—"}{m.custo_medio == null && m.custo != null ? " (ref.)" : ""}</td>
                      <td className="r" style={{ fontWeight: 600 }}>{m.valor != null && m.valor > 0 ? BRL(m.valor) : "—"}</td>
                      <td className="r">{m.c30 > 0 ? un(m.c30, m.unidade) : "—"}</td>
                      <td className="r">{m.cobertura != null ? `${N(m.cobertura)} d` : "—"}</td>
                      <td className="gz-nota">{m.ultima_entrada ? new Date(`${m.ultima_entrada}T12:00:00`).toLocaleDateString("pt-BR") : "—"}</td>
                    </tr>
                    {on && (
                      <tr><td colSpan={9} style={{ background: "var(--pm-s)", padding: "10px 18px 14px" }}>
                        <table className="gz-table">
                          <thead><tr><th>Big bag</th><th>Fornecedor · NF</th><th>Recebido</th><th className="r">Inicial</th><th className="r">Saldo</th><th className="r">Custo/kg</th><th className="r">Valor</th><th>Situação</th></tr></thead>
                          <tbody>{m.bags.map((b) => (
                            <tr key={b.id}>
                              <td className="gz-code">{b.codigo}</td>
                              <td className="gz-nota">{b.fornecedor_nome ?? "—"}{b.nf_numero ? ` · NF ${b.nf_numero}` : ""}</td>
                              <td className="gz-nota">{b.recebido_em ? new Date(`${b.recebido_em.slice(0, 10)}T12:00:00`).toLocaleDateString("pt-BR") : "—"}</td>
                              <td className="r">{N(b.qtd_inicial_kg)} kg</td>
                              <td className="r" style={{ fontWeight: 600 }}>{N(b.saldo_kg, 1)} kg</td>
                              <td className="r gz-nota">{b.custo_kg != null ? BRL(b.custo_kg) : "—"}</td>
                              <td className="r">{b.custo_kg != null ? BRL(Number(b.saldo_kg) * Number(b.custo_kg)) : "—"}</td>
                              <td className="gz-nota">{b.lote_aberto ? `no lote ${b.lote_aberto}` : "fechado"}</td>
                            </tr>
                          ))}</tbody>
                        </table>
                      </td></tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {semClasse.length > 0 && (
        <span className="gz-nota" style={{ color: AMBAR }}>
          {semClasse.length} big bag{semClasse.length === 1 ? "" : "s"} sem tipo de farinha ({semClasse.map((b) => b.codigo).join(", ")}): {N(semClasse.reduce((a, b) => a + Number(b.saldo_kg), 0))} kg fora da lista acima. Classifique em Produção › Entradas.
        </span>
      )}
      <span className="gz-nota">
        Saldo = entradas registradas na Produção − consumo dos lotes encerrados. A farinha vale pelo custo de cada big bag; sacos e etiquetas, pelo custo médio das entradas (sem entrada, pelo custo de referência da ficha).
        Os produtos do Tiny usados nas misturas (tofu, esmectita) ficam no estoque normal, na aba Saldos.
      </span>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ Baixas das vendas
type NotaBaixa = {
  id: string; numero: number; serie: number; pedido: string; canal: string | null; loja: string | null; valor: number; autorizada_em: string | null;
  itens: { sku: string; nome: string | null; qtd: number }[];
  baixa: { estado: string; em?: string | null; modo?: string | null; detalhe?: string | null; tentativas?: number; por?: string | null };
};
const ESTADOS: { k: string; txt: string; cor: string }[] = [
  { k: "pendente", txt: "Aguardando a noite", cor: "#94A3B8" }, { k: "ok", txt: "Baixado", cor: VERDE }, { k: "conferir", txt: "Conferir", cor: AMBAR },
  { k: "erro", txt: "Tiny recusou", cor: VERMELHO }, { k: "incerto", txt: "Sem resposta", cor: AMBAR }, { k: "pulado", txt: "Pedido cancelado", cor: VERMELHO }, { k: "enviando", txt: "Enviando", cor: "#94A3B8" },
];
const MODO: Record<string, string> = { pedido: "pelo pedido", manual: "saída manual", resolvido_a_mao: "resolvido à mão" };

function Baixas({ busca, muda }: { busca: Busca; muda: (p: Partial<Busca>) => void }) {
  const qc = useQueryClient();
  const dias = busca.dias ?? 15;
  const [agindo, setAgindo] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["estoque-baixas", dias], staleTime: 30_000,
    queryFn: async () => { const r = await chamarEstoque<{ resumo: Record<string, number>; notas: NotaBaixa[]; limite: boolean }>({ modulo: "lista", dias }); if (!r.ok || !r.j) throw new Error((r.j as any)?.erro ?? `não foi possível ler (${r.status})`); return r.j; },
  });
  const notas = q.data?.notas ?? [];
  const visiveis = busca.est ? notas.filter((n) => n.baixa.estado === busca.est) : notas;
  const aguardando = useMemo(() => {
    const m = new Map<string, { sku: string; nome: string | null; un: number; pedidos: number }>();
    for (const n of notas) if (n.baixa.estado === "pendente") for (const i of n.itens) { const x = m.get(i.sku) ?? { sku: i.sku, nome: i.nome, un: 0, pedidos: 0 }; x.un += i.qtd; x.pedidos++; if (!x.nome && i.nome) x.nome = i.nome; m.set(i.sku, x); }
    return [...m.values()].sort((a, b) => b.un - a.un);
  }, [notas]);
  const pedeGente = (q.data?.resumo.conferir ?? 0) + (q.data?.resumo.erro ?? 0) + (q.data?.resumo.incerto ?? 0);

  async function agir(n: NotaBaixa, modulo: "manual" | "resolver" | "reabrir") {
    const itens = n.itens.map((i) => `${i.qtd} × ${i.sku}`).join(", ");
    const pergunta = modulo === "manual" ? `Lançar no Tiny a SAÍDA de ${itens} (depósito Geral) da nota ${n.numero}?\n\nConfira antes no extrato do produto no Tiny se essa saída já não foi lançada.`
      : modulo === "resolver" ? `Marcar a nota ${n.numero} como resolvida, SEM lançar nada no Tiny?\n\nUse quando o estoque de ${itens} já saiu no Tiny.`
        : `Devolver a nota ${n.numero} para a rodada da noite?`;
    if (!window.confirm(pergunta)) return;
    setAgindo(n.id);
    const r = await chamarEstoque<any>({ modulo, id: n.id, confirmar: true });
    setAgindo(null);
    if (!r.ok) { toast.error(r.j?.erro ?? "Não deu certo"); } else toast.success(modulo === "manual" ? "Saída lançada no Tiny" : modulo === "resolver" ? "Marcada como resolvida" : "Voltou para a fila da noite");
    void qc.invalidateQueries({ queryKey: ["estoque-baixas"] });
  }

  return (
    <>
      <div className="gz-kpis">
        <div className="gz-kpi"><span className="gz-nota">Aguardando a rodada da noite</span><b style={{ fontSize: 20 }}>{q.data ? N(q.data.resumo.pendente ?? 0) : "…"}</b><span className="gz-nota">notas · {N(aguardando.reduce((a, x) => a + x.un, 0))} unidades em {aguardando.length} produto{aguardando.length === 1 ? "" : "s"}</span></div>
        <div className="gz-kpi"><span className="gz-nota">Baixadas no Tiny</span><b style={{ fontSize: 20 }}>{q.data ? N(q.data.resumo.ok ?? 0) : "…"}</b><span className="gz-nota">nos últimos {dias} dias</span></div>
        <div className="gz-kpi"><span className="gz-nota">Pedem conferência</span><b style={{ fontSize: 20, color: pedeGente > 0 ? AMBAR : undefined }}>{q.data ? N(pedeGente) : "…"}</b><span className="gz-nota">o Tiny recusou ou não respondeu</span></div>
        <div className="gz-kpi"><span className="gz-nota">Pedido cancelado com nota</span><b style={{ fontSize: 20, color: (q.data?.resumo.pulado ?? 0) > 0 ? VERMELHO : undefined }}>{q.data ? N(q.data.resumo.pulado ?? 0) : "…"}</b><span className="gz-nota">nada é baixado; a nota vai para a devolução automática</span></div>
      </div>
      {aguardando.length > 0 && (
        <span className="gz-nota">
          Ainda reservado no Tiny (sai hoje às 21h): {aguardando.slice(0, 10).map((x) => `${x.sku} ${N(x.un)} un`).join(" · ")}{aguardando.length > 10 ? ` · e mais ${aguardando.length - 10}` : ""}
        </span>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="gz-filtros flex flex-wrap gap-2">
          <button type="button" className="gz-chip" data-on={!busca.est} onClick={() => muda({ est: undefined })}>Todas {q.data ? notas.length : ""}</button>
          {ESTADOS.filter((e) => (q.data?.resumo[e.k] ?? 0) > 0).map((e) => (
            <button key={e.k} type="button" className="gz-chip" data-on={busca.est === e.k} onClick={() => muda({ est: busca.est === e.k ? undefined : e.k })}>{e.txt} {q.data?.resumo[e.k]}</button>
          ))}
        </div>
        <div className="gz-filtros flex items-center gap-2">
          {[7, 15, 30, 90].map((d) => <button key={d} type="button" className="gz-chip" data-on={dias === d} onClick={() => muda({ dias: d === 15 ? undefined : d })}>{d} dias</button>)}
          <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar</button>
        </div>
      </div>
      {q.error ? <div className="gz-nota" style={{ color: VERMELHO }}>Não foi possível ler as baixas: {String((q.error as Error).message)}</div> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>Nota</th><th>Pedido</th><th>Loja</th><th>Autorizada em</th><th>Produtos</th><th>Baixa no Tiny</th><th>Detalhe</th><th className="r" /></tr></thead>
            <tbody>
              {q.isLoading && <tr><td colSpan={8} className="gz-nota">Carregando…</td></tr>}
              {!q.isLoading && !visiveis.length && <tr><td colSpan={8} className="gz-nota">Nenhuma nota de venda do sistema neste período.</td></tr>}
              {visiveis.map((n) => {
                const e = ESTADOS.find((x) => x.k === n.baixa.estado) ?? { k: n.baixa.estado, txt: n.baixa.estado, cor: "#94A3B8" };
                const acao = ["conferir", "erro", "incerto"].includes(n.baixa.estado);
                return (
                  <tr key={n.id}>
                    <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{n.numero}<span className="gz-nota"> / {n.serie}</span></td>
                    <td className="gz-code">{n.pedido}</td>
                    <td>{n.loja ?? n.canal ?? "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{dataHoraBR(n.autorizada_em)}</td>
                    <td>{n.itens.map((i) => <span key={i.sku} title={i.nome ?? ""} style={{ display: "inline-block", marginRight: 10, whiteSpace: "nowrap" }}><b>{N(i.qtd)}</b> × <span className="gz-code">{i.sku}</span></span>)}</td>
                    <td><span className="gz-status"><i style={{ background: e.cor }} />{e.txt}</span></td>
                    <td className="gz-nota" style={{ maxWidth: 380 }}>
                      {n.baixa.estado === "ok" ? `${MODO[n.baixa.modo ?? ""] ?? ""} · ${dataHoraBR(n.baixa.em)}${n.baixa.por ? ` · ${n.baixa.por}` : ""}` : n.baixa.detalhe ?? (n.baixa.estado === "pendente" ? "sai na rodada das 21h" : "—")}
                    </td>
                    <td className="r" style={{ whiteSpace: "nowrap" }}>
                      {acao && (
                        <span className="inline-flex gap-1">
                          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} disabled={agindo === n.id} onClick={() => void agir(n, "manual")}>Lançar saída</button>
                          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} disabled={agindo === n.id} onClick={() => void agir(n, "resolver")}>Já saiu</button>
                          <button type="button" className="gz-btn gz-btn--text" style={{ height: 28, padding: "0 8px" }} disabled={agindo === n.id} onClick={() => void agir(n, "reabrir")}>tentar à noite</button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {q.data?.limite && <span className="gz-nota">Mostrando as 1.000 notas mais recentes do período.</span>}
    </>
  );
}
