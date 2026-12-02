// Estoque: controle de estoque no app, no formato da tela de estoque do Tiny.
//   · Saldos: produtos físicos (simples e variações) com saldo, reservado e disponível do depósito Geral (espelho do
//     Tiny), o que está nos Fulls, venda de 30 dias e cobertura. Abrir a linha lê o Tiny AO VIVO (por depósito), mostra
//     os kits que levam o produto, o extrato do que o app lançou e deixa lançar entrada, saída ou balanço.
//   · Baixas das vendas: notas de venda emitidas pelo sistema e a saída delas no Tiny (rodada da noite, 21h).
// O estoque ainda é o do Tiny: tudo que se lança aqui vai para o depósito Geral de lá (edge function `estoque`).
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, RefreshCw, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { cn } from "@/lib/utils";
import { dataHoraBR, paginasVisiveis } from "@/lib/fiscal";

type Aba = "saldos" | "baixas";
type Filtro = "todos" | "negativo" | "zerado" | "reservado" | "sem_leitura";
type Ordem = "sku" | "menor" | "maior";
type Busca = { aba?: Aba; filtro?: Filtro; q?: string; pagina?: number; ordem?: Ordem; est?: string; dias?: number };
const FILTROS = ["todos", "negativo", "zerado", "reservado", "sem_leitura"] as const;
export const Route = createFileRoute("/estoque")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    aba: s.aba === "baixas" ? "baixas" : undefined,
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
const VERMELHO = "#DC2626", AMBAR = "#D97706", VERDE = "#059669";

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
            O estoque ainda é o do Tiny (depósito Geral). O que se lança aqui vai para lá; a saída das vendas com nota emitida pelo sistema é lançada toda noite, às 21h.
          </span>
        </div>
        <div className="gz-filtros flex gap-2">
          <button type="button" className="gz-chip" data-on={aba === "saldos"} onClick={() => muda({ aba: undefined, est: undefined })}>Saldos</button>
          <button type="button" className="gz-chip" data-on={aba === "baixas"} onClick={() => muda({ aba: "baixas", filtro: undefined, q: undefined, ordem: undefined })}>Baixas das vendas</button>
        </div>
      </div>
      {aba === "saldos" ? <Saldos busca={busca} muda={muda} /> : <Baixas busca={busca} muda={muda} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ Saldos
type Linha = { sku: string; nome: string | null; marca: string | null; foto: string | null; saldo_geral: number | null; reservado_geral: number | null; estoque_atualizado_em: string | null };
type Extra = { sku: string; full_amazon: number | null; full_ml: number | null; full_shopee: number | null; full_transito: number | null; un30: number | null; custo: number | null; cobertura_dias: number | null; situacao: string | null };
type Resumo = { valor_total: number; valor_geral: number; valor_full: number; parado: { valor: number }; ruptura?: { valor?: number; unidades_dia?: number; ruptura_empresa?: number }; atualizado_em?: string };

function Saldos({ busca, muda }: { busca: Busca; muda: (p: Partial<Busca>) => void }) {
  const qc = useQueryClient();
  const filtro: Filtro = busca.filtro ?? "todos", pagina = busca.pagina ?? 1, ordem: Ordem = busca.ordem ?? "sku";
  const [rascunho, setRascunho] = useState(busca.q ?? "");
  const [aberto, setAberto] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => { if ((busca.q ?? "") !== rascunho.trim()) muda({ q: rascunho.trim() || undefined }); }, 400); return () => clearTimeout(t); }, [rascunho]); // eslint-disable-line react-hooks/exhaustive-deps

  const aplicar = (q: any, f: Filtro) => {
    q = q.eq("tipo", "S");
    if (f === "negativo") q = q.lt("saldo_geral", 0);
    if (f === "zerado") q = q.eq("saldo_geral", 0);
    if (f === "reservado") q = q.gt("reservado_geral", 0);
    if (f === "sem_leitura") q = q.is("saldo_geral", null);
    const t = (busca.q ?? "").replace(/[%,()]/g, " ").trim();
    if (t) q = q.or(`sku.ilike.${t}%,nome.ilike.%${t.split(/\s+/).join("%")}%`);
    return q;
  };
  const contQ = useQuery({
    queryKey: ["estoque-cont", busca.q ?? ""],
    queryFn: async () => {
      const n = async (f: Filtro) => { const { count, error } = await aplicar(supabaseExternal.from("view_inventario_produtos").select("sku", { count: "exact", head: true }), f); if (error) throw error; return count ?? 0; };
      const v = await Promise.all(FILTROS.map((f) => n(f)));
      return Object.fromEntries(FILTROS.map((f, i) => [f, v[i]])) as Record<Filtro, number>;
    },
  });
  const listaQ = useQuery({
    queryKey: ["estoque-saldos", filtro, pagina, ordem, busca.q ?? ""],
    queryFn: async () => {
      let q = aplicar(supabaseExternal.from("view_inventario_produtos").select("sku, nome, marca, foto, saldo_geral, reservado_geral, estoque_atualizado_em"), filtro);
      q = ordem === "sku" ? q.order("sku") : q.order("saldo_geral", { ascending: ordem === "menor", nullsFirst: false }).order("sku");
      const { data, error } = await q.range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);
      if (error) throw error;
      const linhas = (data ?? []) as Linha[];
      const skus = linhas.map((l) => l.sku);
      const extra = new Map<string, Extra>();
      if (skus.length) {
        const { data: ex } = await supabaseExternal.from("mv_estoque_valor").select("sku, full_amazon, full_ml, full_shopee, full_transito, un30, custo, cobertura_dias, situacao").in("sku", skus);
        for (const e of (ex ?? []) as Extra[]) extra.set(e.sku, e);
      }
      // o que já saiu no app (venda com nota do sistema) e o espelho do Tiny ainda não mostra; sem a view, segue sem
      const pend = new Map<string, number>();
      if (skus.length) {
        const { data: pv, error: ePv } = await supabaseExternal.from("view_estoque_saida_pendente").select("sku, unidades").in("sku", skus);
        if (!ePv) for (const x of (pv ?? []) as { sku: string; unidades: number }[]) pend.set(x.sku, Number(x.unidades));
      }
      return { linhas, extra, pend };
    },
  });
  const resumoQ = useQuery({
    queryKey: ["estoque-resumo"], staleTime: 5 * 60_000,
    queryFn: async () => { const { data, error } = await supabaseExternal.rpc("dashboard_estoque_valor"); if (error) throw error; return data as Resumo; },
  });
  const linhas = listaQ.data?.linhas ?? [];
  const total = contQ.data?.[filtro] ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["estoque-saldos"] }); void qc.invalidateQueries({ queryKey: ["estoque-cont"] }); };
  const r = resumoQ.data;
  const abas: { k: Filtro; txt: string; cor?: string }[] = [
    { k: "todos", txt: "Todos" }, { k: "negativo", txt: "Saldo negativo", cor: VERMELHO }, { k: "zerado", txt: "Zerados", cor: AMBAR },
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
              <th className="r">Reservado</th><th className="r">Disponível</th><th className="r">Nos Fulls</th><th className="r">A caminho</th><th className="r">Venda 30 d</th><th className="r">Cobertura</th><th>Lido do Tiny</th>
            </tr></thead>
            <tbody>
              {listaQ.isLoading && <tr><td colSpan={10} className="gz-nota">Carregando…</td></tr>}
              {!listaQ.isLoading && !linhas.length && <tr><td colSpan={10} className="gz-nota">Nenhum produto com esses filtros.</td></tr>}
              {linhas.map((l) => {
                const e = listaQ.data?.extra.get(l.sku);
                const fulls = e ? Number(e.full_amazon ?? 0) + Number(e.full_ml ?? 0) + Number(e.full_shopee ?? 0) : null;
                const disp = l.saldo_geral == null ? null : Number(l.saldo_geral) - Number(l.reservado_geral ?? 0);
                const pend = listaQ.data?.pend.get(l.sku) ?? 0; // vendido com nota do sistema, ainda não baixado no saldo lido do Tiny
                const saldo = l.saldo_geral == null ? null : Number(l.saldo_geral) - pend;
                const reservado = l.reservado_geral == null ? null : Math.max(Number(l.reservado_geral) - pend, 0);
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
                      <td className="r" style={{ fontWeight: 600, color: saldo != null && saldo < 0 ? VERMELHO : undefined }} title={pend > 0 ? `No Tiny: ${N(l.saldo_geral)}. Já vendidas com nota do sistema e ainda não baixadas lá: ${N(pend)}` : undefined}>
                        {N(saldo)}{pend > 0 && <span className="gz-nota" style={{ display: "block", fontWeight: 400 }}>Tiny {N(l.saldo_geral)} − {N(pend)}</span>}
                      </td>
                      <td className="r">{N(reservado)}</td>
                      <td className="r" style={{ color: disp != null && disp < 0 ? VERMELHO : undefined }}>{N(disp)}</td>
                      <td className="r" title={e ? `Amazon ${N(e.full_amazon)} · Mercado Livre ${N(e.full_ml)} · Shopee ${N(e.full_shopee)}` : ""}>{fulls ? N(fulls) : "—"}</td>
                      <td className="r">{e?.full_transito ? N(e.full_transito) : "—"}</td>
                      <td className="r">{e?.un30 != null ? N(e.un30) : "—"}</td>
                      <td className="r" style={{ color: e?.cobertura_dias != null && e.cobertura_dias < 7 && Number(e.un30 ?? 0) > 0 ? VERMELHO : undefined }}>{e?.cobertura_dias != null ? `${N(e.cobertura_dias)} d` : "—"}</td>
                      <td className="gz-nota">{l.estoque_atualizado_em ? dataHoraBR(l.estoque_atualizado_em) : "nunca"}</td>
                    </tr>
                    {on && <tr><td colSpan={10} style={{ background: "var(--pm-s)", padding: 0 }}><DetalheProduto sku={l.sku} onMudou={recarregar} /></td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="gz-nota">{N(total)} produto{total === 1 ? "" : "s"} · saldo do depósito Geral na última leitura do Tiny, já sem as vendas com nota do sistema que o Tiny ainda não baixou (abra o produto para ler agora)</span>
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

function DetalheProduto({ sku, onMudou }: { sku: string; onMudou: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["estoque-produto", sku], staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: async () => { const r = await chamarEstoque<Detalhe>({ modulo: "produto", sku }); if (!r.ok || !r.j) throw new Error((r.j as any)?.erro ?? `não foi possível ler (${r.status})`); return r.j; },
  });
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["estoque-produto", sku] }); onMudou(); };
  if (q.isLoading) return <div className="gz-nota" style={{ padding: 16 }}>Lendo o Tiny agora…</div>;
  if (q.error || !q.data) return <div className="gz-nota" style={{ padding: 16, color: VERMELHO }}>{String((q.error as Error)?.message ?? "sem dados")}</div>;
  const d = q.data;
  const fisico = String(d.produto.tipo ?? "S") === "S";
  return (
    <div className="flex flex-col gap-5" style={{ padding: "16px 18px 20px" }}>
      <div className="grid gap-6" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))" }}>
        <section className="flex flex-col gap-2">
          <h3 className="gz-h2" style={{ fontSize: 14 }}>No Tiny agora, por depósito</h3>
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
      {fisico && d.tiny.ok && d.tiny.geral && <Lancar sku={sku} saldo={d.tiny.geral.saldo} onFeito={recarregar} />}
      <section className="flex flex-col gap-2">
        <h3 className="gz-h2" style={{ fontSize: 14 }}>O que o sistema lançou nos últimos {d.dias} dias</h3>
        {!d.extrato.length ? <span className="gz-nota">Nenhum lançamento do sistema neste produto no período.</span> : (
          <div className="overflow-x-auto">
            <table className="gz-table">
              <thead><tr><th>Quando</th><th>Tipo</th><th className="r">Quantidade</th><th>Origem</th><th>Referência</th><th>Quem</th><th>Observação</th></tr></thead>
              <tbody>{d.extrato.map((m, i) => {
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
