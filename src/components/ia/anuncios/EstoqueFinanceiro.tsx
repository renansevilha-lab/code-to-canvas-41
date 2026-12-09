// Aba Anúncios — visão "Estoque" (09/dez/2026, pedido do dono): o estoque pelo lado financeiro — quanto dinheiro está
// parado, lento ou sem giro, produto a produto — com atalho para editar o anúncio, abrir todos os anúncios da família
// do produto e alterar o estoque ali mesmo.
// Só apresentação: a classificação, a cobertura e a última venda vêm do banco (view_estoque_financeiro e _resumo,
// docs/estoque-financeiro.sql; base mv_estoque_valor, refeita às 08h52 e 18h52). Alterar estoque = o mesmo painel da
// tela Estoque (src/components/estoque/DetalheProduto.tsx: Tiny ao vivo por depósito, Fulls, extrato e lançamento).
import { type CSSProperties, Fragment, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Layers, Loader2, Package, PencilLine, Search } from "lucide-react";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { int } from "@/components/dashboard/formato";
import { SeletorVisao, type BuscaVisao, type Visao } from "@/components/ia/anuncios/Acompanhamento";
import { DetalheProduto, useEstoqueSistema } from "@/components/estoque/DetalheProduto";

type Linha = {
  sku: string; nome: string | null; marca: string | null; foto: string | null; custo: number | null;
  geral: number | null; geral_fonte: string | null; geral_em: string | null; fulls: number | null; full_transito: number | null;
  estoque_total: number | null; valor_geral: number | null; valor_full: number | null; valor_total: number | null;
  un30: number | null; cobertura_dias: number | null; ultima_venda: string | null; dias_sem_venda: number | null;
  giro: "parado" | "lento" | "sem_giro" | "ok"; pelo_sistema: boolean | null; n_kits: number | null; ativo: boolean | null;
};
type Resumo = { giro: string | null; produtos: number; valor: number; unidades: number; lidos_no_cadastro: number; valor_lido_no_cadastro: number; sem_custo: number; calculado_em: string | null };

const POR_PAGINA = 50;
const COLS = "sku, nome, marca, foto, custo, geral, geral_fonte, geral_em, fulls, full_transito, estoque_total, valor_geral, valor_full, valor_total, un30, cobertura_dias, ultima_venda, dias_sem_venda, giro, pelo_sistema, n_kits, ativo";

// situação do giro (regra no banco): sem giro = 0 vendido em 30 dias; parado = estoque para mais de 120 dias; lento = 60 a 120
const GIROS: { id: string; nome: string; dica: string; cor: string }[] = [
  { id: "parados", nome: "Parado, lento e sem giro", dica: "Tudo que gira devagar ou não gira", cor: "var(--pm-t)" },
  { id: "parado", nome: "Parado", dica: "Vende, mas o estoque dura mais de 120 dias", cor: "var(--pm-r)" },
  { id: "sem_giro", nome: "Sem giro", dica: "Tem estoque e não vendeu nada em 30 dias", cor: "var(--pm-r)" },
  { id: "lento", nome: "Lento", dica: "O estoque dura de 60 a 120 dias", cor: "var(--pm-am)" },
  { id: "ok", nome: "Girando bem", dica: "Até 60 dias de estoque", cor: "var(--pm-g)" },
  { id: "todos", nome: "Todos com estoque", dica: "Todos os produtos com estoque", cor: "var(--pm-t)" },
];
const ROTULO: Record<string, { nome: string; cor: string }> = {
  parado: { nome: "Parado", cor: "var(--pm-r)" }, sem_giro: { nome: "Sem giro", cor: "var(--pm-r)" },
  lento: { nome: "Lento", cor: "var(--pm-am)" }, ok: { nome: "Girando", cor: "var(--pm-g)" },
};
const ORDENS = [
  { id: "valor", nome: "Mais dinheiro parado" }, { id: "dias", nome: "Mais tempo sem vender" },
  { id: "cobertura", nome: "Maior cobertura" }, { id: "estoque", nome: "Mais unidades" }, { id: "nome", nome: "Nome" },
];
const SEM_VENDA = [
  { id: "", nome: "Qualquer" }, { id: "60", nome: "Mais de 60 dias" }, { id: "90", nome: "Mais de 90 dias" },
  { id: "180", nome: "Mais de 180 dias" }, { id: "nunca", nome: "Sem venda desde jun/2025" },
];
const LEITURA: Record<string, string> = { estoque_tiny: "Tiny (depósito Geral)", cadastro: "cadastro do produto", sistema: "estoque do sistema" };

const num = (v: unknown) => Number(v ?? 0);
const brl = (v: unknown) => num(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const brl2 = (v: unknown) => num(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : null);
const horaBR = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
/** busca no filtro or= do PostgREST: tira o que quebra a sintaxe (vírgula, parênteses, aspas) */
const limpaBusca = (t: string) => t.replace(/[,()"'\\%*]/g, " ").trim();

const cartao: CSSProperties = { background: "var(--pm-s)", border: "1px solid var(--pm-bs)", borderRadius: 14, boxShadow: "var(--pm-sh)" };
const btnSec: CSSProperties = {
  height: 32, padding: "0 10px", borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)",
  fontSize: 12, fontWeight: 600, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 5, textDecoration: "none", whiteSpace: "nowrap",
};
const btnPri: CSSProperties = { ...btnSec, border: "1px solid var(--pm-a)", background: "var(--pm-a)", color: "var(--pm-oa)" };
const chip = (on: boolean): CSSProperties => ({
  height: 34, padding: "0 12px", borderRadius: 17, border: `1px solid ${on ? "var(--pm-a)" : "var(--pm-bc)"}`, background: on ? "var(--pm-a)" : "var(--pm-s)",
  color: on ? "var(--pm-oa)" : "var(--pm-t)", fontSize: 12.5, fontWeight: on ? 600 : 500, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap",
});
const campoCx: CSSProperties = { display: "flex", alignItems: "center", gap: 6, height: 38, padding: "0 10px", border: "1px solid var(--pm-bc)", borderRadius: 10, fontSize: 12, color: "var(--pm-t2)", background: "var(--pm-s)" };
const selectCx: CSSProperties = { border: 0, background: "transparent", fontSize: 12.5, fontWeight: 600, color: "var(--pm-t)", cursor: "pointer", outline: "none", height: 34 };
const th: CSSProperties = { padding: "9px 10px", fontSize: 11, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--pm-t2)", textAlign: "left", whiteSpace: "nowrap", borderBottom: "1px solid var(--pm-bs)", position: "sticky", top: 0, background: "var(--pm-s)" };
const td: CSSProperties = { padding: "9px 10px", fontSize: 12.5, borderBottom: "1px solid var(--pm-bs)", verticalAlign: "middle" };
const tdN: CSSProperties = { ...td, textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };

export function EstoqueFinanceiro({ busca, set }: { busca: BuscaVisao; set: (x: Partial<BuscaVisao>) => void }) {
  const { q, gi, lei, sv, eo, loc, p } = busca;
  const giro = gi ?? "parados";
  const ordem = eo ?? "valor";
  const pagina = p ?? 1;
  const [digitado, setDigitado] = useState(q ?? "");
  const enviado = useRef(q ?? "");
  useEffect(() => { if ((q ?? "") !== enviado.current) { enviado.current = q ?? ""; setDigitado(q ?? ""); } }, [q]);
  useEffect(() => {
    const t = setTimeout(() => { if ((q ?? "") !== digitado.trim()) { enviado.current = digitado.trim(); set({ q: digitado.trim() || undefined, p: undefined }); } }, 350);
    return () => clearTimeout(t);
  }, [digitado]); // eslint-disable-line react-hooks/exhaustive-deps
  const [aberto, setAberto] = useState<string | null>(null);
  const sisQ = useEstoqueSistema();

  const resumoQ = useQuery({
    queryKey: ["estoque-financeiro", "resumo"], staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_estoque_financeiro_resumo" as never).select("*");
      if (error) throw error;
      return (data ?? []) as Resumo[];
    },
  });
  const listaQ = useQuery({
    queryKey: ["estoque-financeiro", "lista", giro, q ?? "", lei ?? "", sv ?? "", loc ?? "", ordem, pagina],
    placeholderData: (ant) => ant, staleTime: 2 * 60_000,
    queryFn: async () => {
      let qr = supabaseExternal.from("view_estoque_financeiro" as never).select(COLS, { count: "exact" });
      if (giro === "parados") qr = qr.in("giro", ["parado", "lento", "sem_giro"]);
      else if (giro !== "todos") qr = qr.eq("giro", giro);
      const b = limpaBusca(q ?? "");
      if (b) qr = qr.or(`sku.ilike.%${b}%,nome.ilike.%${b}%,marca.ilike.%${b}%`);
      if (lei) qr = qr.eq("geral_fonte", lei);
      if (sv === "nunca") qr = qr.is("ultima_venda", null);
      else if (sv) qr = qr.gt("dias_parado", Number(sv));
      if (loc === "galpao") qr = qr.gt("valor_geral", 0);
      else if (loc === "fulls") qr = qr.gt("fulls", 0);
      if (ordem === "dias") qr = qr.order("dias_parado", { ascending: false }).order("valor_total", { ascending: false, nullsFirst: false });
      else if (ordem === "cobertura") qr = qr.order("cobertura_dias", { ascending: false, nullsFirst: false });
      else if (ordem === "estoque") qr = qr.order("estoque_total", { ascending: false });
      else if (ordem === "nome") qr = qr.order("nome", { ascending: true });
      else qr = qr.order("valor_total", { ascending: false, nullsFirst: false });
      const { data, error, count } = await qr.order("sku").range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);
      if (error) throw error;
      return { linhas: (data ?? []) as unknown as Linha[], total: count ?? 0 };
    },
  });

  const res = resumoQ.data ?? [];
  const r = (g: string | null) => res.find((x) => x.giro === g);
  const tot = r(null);
  const pct = (v: number | undefined) => (tot && num(tot.valor) > 0 && v != null ? `${Math.round((num(v) / num(tot.valor)) * 100)}% do estoque` : "");
  const total = listaQ.data?.total ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const cards = [
    { id: "parado", nome: "Parado", sub: "estoque para mais de 120 dias", cor: "var(--pm-r)" },
    { id: "sem_giro", nome: "Sem giro", sub: "nenhuma venda em 30 dias", cor: "var(--pm-r)" },
    { id: "lento", nome: "Lento", sub: "60 a 120 dias de estoque", cor: "var(--pm-am)" },
  ];
  const sg = r("sem_giro");

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 14, padding: "16px 24px 96px", maxWidth: 1440, margin: "0 auto", color: "var(--pm-t)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "10px 16px" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <h1 style={{ margin: 0, fontSize: 21, fontWeight: 700, letterSpacing: "-0.02em" }}>Anúncios</h1>
          <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>
            {tot ? <>Estoque a custo: {brl(tot.valor)} em {int(tot.produtos)} produtos · empresa e Fulls · atualizado {horaBR(tot.calculado_em)}</> : "O estoque pelo lado financeiro: quanto está parado e onde"}
          </span>
        </div>
        <div style={{ flex: 1 }} />
        {(listaQ.isFetching || resumoQ.isFetching) && <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--pm-t2)" }} />}
        <SeletorVisao ver="estoque" onVer={(v: Visao) => set({ ver: v === "noar" ? undefined : v, p: undefined, q: undefined })} />
      </div>

      {(resumoQ.isError || listaQ.isError) && (
        <div style={{ ...cartao, padding: 14, borderColor: "var(--pm-r)", color: "var(--pm-r)", fontSize: 13 }}>
          Não consegui ler o estoque: {((resumoQ.error ?? listaQ.error) as Error)?.message}{" "}
          <button type="button" style={{ ...btnSec, marginLeft: 8 }} onClick={() => { void resumoQ.refetch(); void listaQ.refetch(); }}>Tentar de novo</button>
        </div>
      )}

      {/* quanto está parado — clicar filtra a lista */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10 }}>
        <button type="button" onClick={() => set({ gi: giro === "todos" ? undefined : "todos", p: undefined })} title="Ver todos os produtos com estoque"
          style={{ textAlign: "left", cursor: "pointer", background: giro === "todos" ? "var(--pm-as)" : "var(--pm-s)", border: giro === "todos" ? "1.5px solid var(--pm-a)" : "1px solid var(--pm-bs)", borderRadius: 14, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>Estoque total a custo</span>
          <b style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.1 }}>{tot ? brl(tot.valor) : "…"}</b>
          <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{tot ? `${int(tot.produtos)} produtos com estoque` : ""}</span>
        </button>
        {cards.map((c) => {
          const x = r(c.id);
          const on = giro === c.id;
          return (
            <button key={c.id} type="button" onClick={() => set({ gi: on ? undefined : c.id, p: undefined })} title={on ? "Tirar o filtro" : "Filtrar a lista"}
              style={{ textAlign: "left", cursor: "pointer", background: on ? "var(--pm-as)" : "var(--pm-s)", border: on ? "1.5px solid var(--pm-a)" : "1px solid var(--pm-bs)", borderRadius: 14, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 4 }}>
              <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{c.nome} · {c.sub}</span>
              <b style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.1, color: c.cor }}>{x ? brl(x.valor) : "…"}</b>
              <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{x ? `${int(x.produtos)} produtos · ${pct(x.valor)}` : ""}</span>
            </button>
          );
        })}
      </div>

      {/* filtros */}
      <div style={{ ...cartao, padding: 10, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {GIROS.map((g) => (
          <button key={g.id} type="button" style={chip(giro === g.id)} title={g.dica} onClick={() => set({ gi: g.id === "parados" ? undefined : g.id, p: undefined })}>{g.nome}</button>
        ))}
        <div style={{ ...campoCx, flex: "1 1 220px", minWidth: 200 }}>
          <Search className="h-4 w-4" />
          <input value={digitado} onChange={(e) => setDigitado(e.target.value)} placeholder="SKU, produto ou marca"
            style={{ border: 0, outline: "none", background: "transparent", flex: 1, minWidth: 0, fontSize: 13, color: "var(--pm-t)" }} />
        </div>
        <label style={campoCx}>Sem vender há
          <select style={selectCx} value={sv ?? ""} onChange={(e) => set({ sv: e.target.value || undefined, p: undefined })}>
            {SEM_VENDA.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
          </select>
        </label>
        <label style={campoCx}>Onde
          <select style={selectCx} value={loc ?? ""} onChange={(e) => set({ loc: e.target.value || undefined, p: undefined })}>
            <option value="">Empresa e Fulls</option><option value="galpao">Com estoque na empresa</option><option value="fulls">Com estoque nos Fulls</option>
          </select>
        </label>
        <label style={campoCx}>Leitura
          <select style={selectCx} value={lei ?? ""} onChange={(e) => set({ lei: e.target.value || undefined, p: undefined })}>
            <option value="">Toda</option><option value="estoque_tiny">Depósito Geral do Tiny</option><option value="cadastro">Só no cadastro (conferir)</option><option value="sistema">Estoque do sistema</option>
          </select>
        </label>
        <label style={campoCx}>Ordem
          <select style={selectCx} value={ordem} onChange={(e) => set({ eo: e.target.value === "valor" ? undefined : e.target.value, p: undefined })}>
            {ORDENS.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
          </select>
        </label>
      </div>

      {sg && num(sg.lidos_no_cadastro) > 0 && (giro === "sem_giro" || giro === "parados") && !lei && (
        <div style={{ fontSize: 12, color: "var(--pm-t2)", padding: "0 4px" }}>
          {int(sg.lidos_no_cadastro)} produtos sem giro ({brl(sg.valor_lido_no_cadastro)}) não têm leitura do depósito Geral: o saldo vem do cadastro e pode estar velho. Conte antes de liquidar.{" "}
          <button type="button" style={{ border: 0, background: "none", color: "var(--pm-a)", cursor: "pointer", fontSize: 12, fontWeight: 600, padding: 0 }} onClick={() => set({ lei: "cadastro", p: undefined })}>ver só esses</button>
        </div>
      )}

      {/* lista */}
      <div style={{ ...cartao, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1080 }}>
            <thead>
              <tr>
                <th style={{ ...th, width: 28 }} />
                <th style={th}>Produto</th>
                <th style={th}>Situação</th>
                <th style={{ ...th, textAlign: "right" }}>Empresa</th>
                <th style={{ ...th, textAlign: "right" }}>Fulls</th>
                <th style={{ ...th, textAlign: "right" }}>Custo un.</th>
                <th style={{ ...th, textAlign: "right" }}>Valor parado</th>
                <th style={{ ...th, textAlign: "right" }}>Vendas 30 d</th>
                <th style={{ ...th, textAlign: "right" }}>Cobertura</th>
                <th style={th}>Última venda</th>
                <th style={{ ...th, textAlign: "right" }}>Ações</th>
              </tr>
            </thead>
            <tbody>
              {listaQ.isLoading && <tr><td colSpan={11} style={{ ...td, color: "var(--pm-t2)" }}>Carregando…</td></tr>}
              {!listaQ.isLoading && !listaQ.data?.linhas.length && (
                <tr><td colSpan={11} style={{ ...td, color: "var(--pm-t2)", padding: 18 }}>Nenhum produto com esses filtros.</td></tr>
              )}
              {listaQ.data?.linhas.map((x) => {
                const on = aberto === x.sku;
                const rot = ROTULO[x.giro] ?? { nome: x.giro, cor: "var(--pm-t2)" };
                const semCusto = !num(x.custo);
                return (
                  <Fragment key={x.sku}>
                    <tr style={{ background: on ? "var(--pm-as)" : undefined }}>
                      <td style={td}>
                        <button type="button" onClick={() => setAberto(on ? null : x.sku)} title={on ? "Fechar" : "Alterar estoque e ver o detalhe"}
                          style={{ border: 0, background: "none", cursor: "pointer", color: "var(--pm-t2)", display: "flex", padding: 2 }}>
                          {on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                      </td>
                      <td style={{ ...td, minWidth: 280 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          {x.foto ? <img src={x.foto} alt="" loading="lazy" style={{ width: 40, height: 40, borderRadius: 8, objectFit: "cover", flex: "none", background: "var(--pm-bg)" }} onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} />
                            : <span style={{ width: 40, height: 40, borderRadius: 8, background: "var(--pm-bg)", flex: "none", display: "grid", placeItems: "center", color: "var(--pm-t3)" }}><Package className="h-4 w-4" /></span>}
                          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                            <span style={{ fontWeight: 600, lineHeight: 1.3 }}>{x.nome ?? x.sku}</span>
                            <span style={{ fontSize: 11.5, color: "var(--pm-t2)" }}>
                              <span className="pm-mono">{x.sku}</span>{x.marca ? ` · ${x.marca}` : ""}
                              {x.pelo_sistema && <span style={{ color: "var(--pm-a)", fontWeight: 600 }}> · estoque pelo sistema</span>}
                              {x.geral_fonte === "cadastro" && <span title={`Saldo lido em ${LEITURA.cadastro}, não no depósito Geral`} style={{ color: "var(--pm-am)" }}> · saldo do cadastro</span>}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td style={td}><span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, color: rot.cor, whiteSpace: "nowrap" }}><i style={{ width: 7, height: 7, borderRadius: 4, background: rot.cor, display: "inline-block" }} />{rot.nome}</span></td>
                      <td style={tdN}>{int(num(x.geral))}</td>
                      <td style={tdN} title={x.full_transito ? `${int(num(x.full_transito))} a caminho` : undefined}>{num(x.fulls) ? int(num(x.fulls)) : "—"}</td>
                      <td style={tdN}>{semCusto ? <span style={{ color: "var(--pm-am)" }}>sem custo</span> : brl2(x.custo)}</td>
                      <td style={{ ...tdN, fontWeight: 700 }} title={`Empresa ${brl2(x.valor_geral)} · Fulls ${brl2(x.valor_full)}`}>{brl(x.valor_total)}</td>
                      <td style={tdN}>{int(num(x.un30))}</td>
                      <td style={tdN}>{x.cobertura_dias != null ? `${int(num(x.cobertura_dias))} dias` : "—"}</td>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>
                        {x.ultima_venda ? <>{dataBR(x.ultima_venda)}<span style={{ display: "block", fontSize: 11, color: "var(--pm-t2)" }}>há {int(num(x.dias_sem_venda))} dias</span></>
                          : <span style={{ color: "var(--pm-t2)" }}>sem venda desde jun/2025</span>}
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                          <Link to="/ia/gerar" search={{ sku: x.sku, canal: "shopee", empresa: "ottz" }} style={btnPri} title="Abrir o anúncio deste produto para editar">
                            <PencilLine className="h-3.5 w-3.5" />Editar anúncio
                          </Link>
                          <Link to="/ia/anuncios" search={{ ver: "produtos", fam: x.sku }} style={btnSec}
                            title={num(x.n_kits) ? `O produto, os ${int(num(x.n_kits))} kits que o levam e os anúncios com variações` : "O produto e os anúncios que o usam"}>
                            <Layers className="h-3.5 w-3.5" />Família{num(x.n_kits) ? ` · ${int(num(x.n_kits))} kits` : ""}
                          </Link>
                          <button type="button" style={on ? { ...btnSec, borderColor: "var(--pm-a)", color: "var(--pm-a)" } : btnSec} onClick={() => setAberto(on ? null : x.sku)}>
                            Alterar estoque
                          </button>
                        </div>
                      </td>
                    </tr>
                    {on && (
                      <tr>
                        <td colSpan={11} style={{ padding: 0, borderBottom: "1px solid var(--pm-bs)", background: "var(--pm-bg)" }}>
                          <div className="gz-ui" style={{ fontSize: 14 }}>
                            <DetalheProduto sku={x.sku} sis={sisQ.data?.get(x.sku) ?? null} onMudou={() => { void listaQ.refetch(); void sisQ.refetch(); }} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: "10px 14px", borderTop: "1px solid var(--pm-bs)", fontSize: 12, color: "var(--pm-t2)" }}>
          <span>{int(total)} produto{total === 1 ? "" : "s"}{paginas > 1 ? ` · página ${pagina} de ${paginas}` : ""}</span>
          <div style={{ flex: 1 }} />
          {paginas > 1 && (
            <>
              <button type="button" style={btnSec} disabled={pagina <= 1} onClick={() => set({ p: pagina - 1 > 1 ? pagina - 1 : undefined })}>‹ Anterior</button>
              <button type="button" style={btnSec} disabled={pagina >= paginas} onClick={() => set({ p: pagina + 1 })}>Próxima ›</button>
            </>
          )}
        </div>
      </div>

      <details style={{ fontSize: 12.5, color: "var(--pm-t2)", lineHeight: 1.55 }}>
        <summary style={{ cursor: "pointer", fontWeight: 600, color: "var(--pm-t)" }}>Como é calculado</summary>
        <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
          <li><b>Estoque</b>: depósito Geral do Tiny (ou o saldo do sistema, nos produtos controlados por ele) mais os Fulls da Amazon, Mercado Livre e Shopee, inclusive a caminho, com kit aberto nos componentes. Valor = unidades × custo do cadastro. Refeito às 08h52 e às 18h52.</li>
          <li><b>Parado</b>: vende, mas o estoque dura mais de 120 dias no ritmo dos últimos 30 dias. <b>Lento</b>: 60 a 120 dias. <b>Sem giro</b>: tem estoque e não vendeu nenhuma unidade em 30 dias.</li>
          <li><b>Vendas 30 d</b> vêm dos pedidos dos marketplaces; a <b>última venda</b>, dos pedidos do Tiny em qualquer canal (desde jun/2025). Por isso um sem giro pode mostrar uma venda recente por outro canal.</li>
          <li><b>Família</b> abre a lista de produtos com o produto, os kits que o levam e os anúncios com variações. <b>Editar anúncio</b> abre o anúncio do próprio produto. <b>Alterar estoque</b> lança entrada, saída ou balanço no depósito Geral do Tiny (ou no estoque do sistema), com conferência antes.</li>
          {sg && num(sg.sem_custo) > 0 && <li>{int(sg.sem_custo)} produtos sem giro estão sem custo no cadastro e entram com valor zero.</li>}
          <li>Insumos (fita, envelope, etiqueta) aparecem como sem giro porque não são vendidos.</li>
        </ul>
      </details>
    </div>
  );
}
