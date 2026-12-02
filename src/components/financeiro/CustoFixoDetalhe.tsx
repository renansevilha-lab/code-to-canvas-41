import { Fragment, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Repeat } from "lucide-react";
import { toast } from "sonner";

import { L, ddmm } from "@/components/dashboard/formato";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { lerReaisBR } from "@/lib/numeroBR";

// ============================================================================
// Painel financeiro › "O que compõe o custo fixo" (02/dez/2026, pedido do dono):
// cada categoria abre os fornecedores, cada fornecedor abre os lançamentos, e um
// fornecedor pode virar "repetir todo mês" — regra em dre_gastos_recorrentes com
// grupo_ref = grupo do fornecedor. A regra conta em todo mês desde o início, menos
// nos meses que já têm o lançamento real desse fornecedor (o real vale; não conta
// em dobro). Regra no banco: docs/dre-recorrente-por-fornecedor.sql.
// ============================================================================

export interface MesFixo { mes: string; fixo: number; ads: number; despesas: number }

// Colunas da view_dre_mensal que formam o custo_fixo_sem_ads → categoria do DRE (null = não abre).
const FIXAS: Array<[string, string, string | null]> = [
  ["pessoal", "Pessoal", "Pessoal"], ["aluguel", "Aluguel", "Aluguel"], ["administrativas", "Administrativas", "Administrativas"],
  ["embalagem", "Embalagem", "Embalagem"], ["frete_logistica", "Frete e logística", "Frete/Logística"],
  ["financeiras", "Financeiras", "Financeiras"], ["creative_revisar", "Pessoal/Creative (revisar)", "Pessoal/Creative (revisar)"],
  ["outras", "Outras / a classificar", "Outras / a classificar"],
  ["custos_full", "Custos do Full (ML e Shopee)", null], ["acelera", "Antecipação Shopee Acelera", null],
];

interface Lanc { mes: string; categoria: string; fornecedor_nome: string | null; descricao: string | null; valor_total: number; data_vencimento: string | null; status: string | null; tiny_id: number | null; grupo: string }
interface Regra { id: string; descricao: string; categoria: string; valor: number; mes_inicio: string; mes_fim: string | null; grupo_ref: string | null }

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const nomeMes = (m: string) => `${MESES[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const n = (v: unknown) => Number(v ?? 0);
const MONO = "pm-mono";
const rot: CSSProperties = { fontSize: 11, letterSpacing: "0.05em", textTransform: "uppercase", color: "var(--pm-t3)", fontWeight: 600 };
const sub: CSSProperties = { fontSize: 12, color: "var(--pm-t3)" };
const btn: CSSProperties = { border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t2)", borderRadius: 8, height: 26, padding: "0 10px", cursor: "pointer", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" };
const btnA: CSSProperties = { ...btn, background: "var(--pm-a)", borderColor: "var(--pm-a)", color: "var(--pm-on-a, #fff)" };
const campo: CSSProperties = { border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", borderRadius: 8, height: 28, padding: "0 8px", fontSize: 12.5 };
const mesAnterior = (m: string) => { const [a, b] = m.split("-").map(Number); return b === 1 ? `${a - 1}-12` : `${a}-${String(b - 1).padStart(2, "0")}`; };
const val = (v: number | null) => (v == null ? "—" : L(v));

export function CustoFixoDetalhe({ m, ant, parcial }: { m: MesFixo; ant: MesFixo | null; parcial: boolean }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const meses = [m.mes, ...(ant ? [ant.mes] : [])];
  const [catAberta, setCatAberta] = useState<string | null>(null);
  const [grupoAberto, setGrupoAberto] = useState<string | null>(null);
  const [repetir, setRepetir] = useState<{ cat: string; grupo: string; valor: string; inicio: string } | null>(null);
  const [salvando, setSalvando] = useState(false);

  const totQ = useQuery({
    queryKey: ["financeiro", "fixo-categoria", ...meses],
    placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_dre_mensal" as never).select(["mes", ...FIXAS.map(([k]) => k)].join(",")).in("mes", meses);
      if (error) throw error;
      return (data ?? []) as unknown as Array<Record<string, number | string>>;
    },
  });
  const lancQ = useQuery({
    queryKey: ["financeiro", "fixo-lancamentos", ...meses],
    placeholderData: undefined,
    queryFn: async () => {
      const cats = FIXAS.map(([, , c]) => c).filter(Boolean) as string[];
      const todos: Lanc[] = [];
      for (let de = 0; ; de += 1000) {
        const { data, error } = await supabaseExternal.from("view_dre_despesas_detalhe" as never)
          .select("mes,categoria,fornecedor_nome,descricao,valor_total,data_vencimento,status,tiny_id,grupo")
          .in("mes", meses).in("categoria", cats).eq("excluida", false)
          .order("valor_total", { ascending: false }).range(de, de + 999);
        if (error) throw error;
        todos.push(...((data ?? []) as unknown as Lanc[]));
        if ((data ?? []).length < 1000) break;
      }
      return todos;
    },
  });
  const regrasQ = useQuery({
    queryKey: ["financeiro", "fixo-regras"],
    placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("dre_gastos_recorrentes" as never).select("id,descricao,categoria,valor,mes_inicio,mes_fim,grupo_ref");
      if (error) throw error;
      return (data ?? []) as unknown as Regra[];
    },
  });

  if (totQ.isLoading) return <div style={sub}>Carregando o custo fixo por categoria…</div>;
  if (totQ.error) return <div style={{ ...sub, color: "var(--pm-r)" }}>Não consegui ler o custo fixo: {(totQ.error as Error).message}</div>;

  const total = (mes: string | undefined, k: string) => { const r = (totQ.data ?? []).find((x) => x.mes === mes); return r && n(r[k]) !== 0 ? n(r[k]) : null; };
  const lancs = lancQ.data ?? [];
  const regras = regrasQ.data ?? [];
  const regraAtiva = (grupo: string) => regras.find((r) => r.grupo_ref === grupo && (r.mes_fim == null || r.mes_fim >= m.mes));

  const grupos = (cat: string) => {
    const mapa = new Map<string, { grupo: string; atual: number | null; ant: number | null; itens: Lanc[] }>();
    for (const l of lancs.filter((x) => x.categoria === cat)) {
      const g = mapa.get(l.grupo) ?? { grupo: l.grupo, atual: null, ant: null, itens: [] };
      if (l.mes === m.mes) g.atual = n(g.atual) + n(l.valor_total); else g.ant = n(g.ant) + n(l.valor_total);
      g.itens.push(l);
      mapa.set(l.grupo, g);
    }
    return [...mapa.values()].sort((a, b) => Math.max(n(b.atual), n(b.ant)) - Math.max(n(a.atual), n(a.ant)));
  };

  async function salvarRegra(cat: string) {
    if (!repetir) return;
    const v = lerReaisBR(repetir.valor);
    if (!(v > 0)) { toast.warning("Informe o valor de cada mês."); return; }
    if (!/^\d{4}-\d{2}$/.test(repetir.inicio)) { toast.warning("Informe o mês de início."); return; }
    setSalvando(true);
    try {
      const { error } = await supabaseExternal.from("dre_gastos_recorrentes" as never).insert({
        descricao: repetir.grupo, categoria: cat, valor: v, mes_inicio: repetir.inicio, grupo_ref: repetir.grupo,
        criado_por: perfil?.nome ?? null, observacao: "Criado no Painel financeiro (repetir todo mês)",
      } as never);
      if (error) throw error;
      toast.success(`${repetir.grupo}: ${L(v)} contando todo mês desde ${nomeMes(repetir.inicio)}.`);
      setRepetir(null);
      void qc.invalidateQueries({ queryKey: ["financeiro"] });
      void qc.invalidateQueries({ queryKey: ["dre"] });
    } catch (e) {
      toast.error(`Não consegui salvar: ${(e as Error).message}`);
    } finally { setSalvando(false); }
  }
  async function pararRegra(r: Regra) {
    const fim = mesAnterior(m.mes);
    if (!window.confirm(`Parar de repetir "${r.grupo_ref}"? Ele deixa de contar a partir de ${nomeMes(m.mes)}; os meses anteriores ficam como estão.`)) return;
    const { error } = fim < r.mes_inicio
      ? await supabaseExternal.from("dre_gastos_recorrentes" as never).delete().eq("id", r.id)
      : await supabaseExternal.from("dre_gastos_recorrentes" as never).update({ mes_fim: fim, atualizado_em: new Date().toISOString() } as never).eq("id", r.id);
    if (error) { toast.error(`Não consegui parar: ${error.message}`); return; }
    toast.success("Parou de repetir.");
    void qc.invalidateQueries({ queryKey: ["financeiro"] });
    void qc.invalidateQueries({ queryKey: ["dre"] });
  }

  const td: CSSProperties = { padding: "6px 8px", textAlign: "right", whiteSpace: "nowrap" };
  const linhasCat = FIXAS.map(([k, nome, cat]) => ({ k, nome, cat, atual: total(m.mes, k), ant: total(ant?.mes, k) })).filter((l) => l.atual != null || l.ant != null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
        <thead><tr>
          <th />
          <th style={{ ...rot, textAlign: "right", padding: "4px 8px" }}>{nomeMes(m.mes)}{parcial ? " (parcial)" : ""}</th>
          {ant && <th style={{ ...rot, textAlign: "right", padding: "4px 8px" }}>{nomeMes(ant.mes)}</th>}
        </tr></thead>
        <tbody>
          {linhasCat.map((l) => {
            const abre = l.cat != null;
            const aberta = catAberta === l.k;
            return (
              <Fragment key={l.k}>
                <tr className={abre ? "pm-linha-hv" : undefined} onClick={abre ? () => { setCatAberta(aberta ? null : l.k); setGrupoAberto(null); setRepetir(null); } : undefined}
                  style={{ borderTop: "1px solid var(--pm-b)", cursor: abre ? "pointer" : undefined, background: aberta ? "var(--pm-s2)" : undefined }}>
                  <td style={{ padding: "6px 8px", color: "var(--pm-t2)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      {abre ? (aberta ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : <span style={{ width: 14 }} />}
                      {l.nome}
                    </span>
                  </td>
                  <td className={MONO} style={td}>{val(l.atual)}</td>
                  {ant && <td className={MONO} style={{ ...td, color: "var(--pm-t3)" }}>{val(l.ant)}</td>}
                </tr>
                {aberta && l.cat && (
                  <tr><td colSpan={ant ? 3 : 2} style={{ padding: "2px 0 8px 22px", background: "var(--pm-s2)" }}>
                    {lancQ.isLoading ? <div style={{ ...sub, padding: 6 }}>Carregando os lançamentos…</div>
                      : lancQ.error ? <div style={{ ...sub, color: "var(--pm-r)", padding: 6 }}>Não consegui ler os lançamentos: {(lancQ.error as Error).message}</div>
                      : <GruposCategoria
                          cat={l.cat} lista={grupos(l.cat)} temAnt={!!ant} mesAtual={m.mes} mesAnt={ant?.mes ?? null}
                          grupoAberto={grupoAberto} setGrupoAberto={setGrupoAberto} regraAtiva={regraAtiva}
                          repetir={repetir?.cat === l.cat ? repetir : null} setRepetir={setRepetir}
                          salvando={salvando} salvar={() => salvarRegra(l.cat!)} parar={pararRegra} />}
                  </td></tr>
                )}
              </Fragment>
            );
          })}
          {[
            { nome: "Custo fixo sem ADS", atual: n(m.fixo), ant: ant ? n(ant.fixo) : null, forte: true },
            { nome: "+ ADS", atual: n(m.ads), ant: ant ? n(ant.ads) : null, forte: false },
            { nome: "Custo fixo com ADS", atual: n(m.despesas), ant: ant ? n(ant.despesas) : null, forte: true },
          ].map((l) => (
            <tr key={l.nome} style={{ borderTop: "1px solid var(--pm-b)", fontWeight: l.forte ? 700 : 400 }}>
              <td style={{ padding: "6px 8px 6px 28px", color: l.forte ? "var(--pm-t)" : "var(--pm-t2)" }}>{l.nome}</td>
              <td className={MONO} style={td}>{val(l.atual)}</td>
              {ant && <td className={MONO} style={{ ...td, color: "var(--pm-t3)" }}>{val(l.ant)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ ...sub, padding: "0 8px" }}>
        Clique numa categoria para ver os fornecedores. As contas a pagar entram no mês do vencimento.{parcial ? " O valor já inclui as que vencem até o fim do mês e muda conforme novas contas são lançadas." : ""}
        {" "}Um fornecedor marcado para repetir todo mês conta o valor combinado nos meses em que a conta ainda não foi lançada; quando a conta real entra, vale a real.
      </div>
      <Link to="/dre" style={{ fontSize: 12, fontWeight: 500, color: "var(--pm-at)", textDecoration: "none", padding: "6px 8px" }}>Abrir o DRE completo ›</Link>
    </div>
  );
}

function GruposCategoria(p: {
  cat: string; lista: Array<{ grupo: string; atual: number | null; ant: number | null; itens: Lanc[] }>; temAnt: boolean; mesAtual: string; mesAnt: string | null;
  grupoAberto: string | null; setGrupoAberto: (g: string | null) => void; regraAtiva: (g: string) => Regra | undefined;
  repetir: { cat: string; grupo: string; valor: string; inicio: string } | null; setRepetir: (r: { cat: string; grupo: string; valor: string; inicio: string } | null) => void;
  salvando: boolean; salvar: () => void; parar: (r: Regra) => void;
}) {
  if (!p.lista.length) return <div style={{ ...sub, padding: 6 }}>Nenhum lançamento nestes meses.</div>;
  const td: CSSProperties = { padding: "5px 8px", textAlign: "right", whiteSpace: "nowrap" };
  return (
    <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12.5 }}>
      <tbody>
        {p.lista.map((g) => {
          const aberto = p.grupoAberto === g.grupo;
          const regra = p.regraAtiva(g.grupo);
          const editando = p.repetir?.grupo === g.grupo;
          const recorrenteSemRegra = g.itens.some((i) => i.status === "recorrente") && !regra;
          const ultimo = g.ant ?? g.atual ?? 0;
          const inicioPadrao = g.ant != null && p.mesAnt ? p.mesAnt : p.mesAtual;
          return (
            <Fragment key={g.grupo}>
              <tr style={{ borderTop: "1px solid var(--pm-b)" }}>
                <td style={{ padding: "5px 8px", color: "var(--pm-t2)", width: "100%" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="pm-hv" onClick={() => p.setGrupoAberto(aberto ? null : g.grupo)}
                      style={{ display: "inline-flex", alignItems: "center", gap: 5, border: 0, background: "transparent", color: "inherit", cursor: "pointer", padding: 0, textAlign: "left", fontSize: 12.5 }}>
                      {aberto ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>{g.grupo}</span>
                      <span style={sub}>· {g.itens.filter((i) => i.status !== "recorrente").length} lanç.</span>
                    </button>
                    {regra && (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span style={{ borderRadius: 999, padding: "1px 8px", fontSize: 11, fontWeight: 600, background: "var(--pm-as, var(--pm-s2))", color: "var(--pm-at)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <Repeat size={11} /> todo mês · {L(n(regra.valor))} desde {nomeMes(regra.mes_inicio)}
                        </span>
                        <button type="button" className="pm-hv" style={{ ...btn, height: 22, fontSize: 11 }} onClick={() => p.parar(regra)}>Parar</button>
                      </span>
                    )}
                    {recorrenteSemRegra && <span style={sub}>(gasto recorrente cadastrado no DRE)</span>}
                    {!regra && !recorrenteSemRegra && !editando && (
                      <button type="button" className="pm-hv" style={{ ...btn, height: 22, fontSize: 11 }}
                        onClick={() => p.setRepetir({ cat: p.cat, grupo: g.grupo, valor: ultimo.toFixed(2).replace(".", ","), inicio: inicioPadrao })}>
                        <Repeat size={11} /> Repetir todo mês
                      </button>
                    )}
                  </span>
                  {editando && p.repetir && (
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 6, padding: "8px 10px", border: "1px solid var(--pm-b)", borderRadius: 10, background: "var(--pm-s)" }}>
                      <span style={{ fontSize: 12 }}>Contar todo mês</span>
                      <label style={{ ...sub, display: "inline-flex", alignItems: "center", gap: 4 }}>R$
                        <input style={{ ...campo, width: 100 }} inputMode="decimal" value={p.repetir.valor}
                          onChange={(e) => p.setRepetir({ ...p.repetir!, valor: e.target.value })} />
                      </label>
                      <label style={{ ...sub, display: "inline-flex", alignItems: "center", gap: 4 }}>desde
                        <input type="month" style={campo} value={p.repetir.inicio} onChange={(e) => p.setRepetir({ ...p.repetir!, inicio: e.target.value })} />
                      </label>
                      <button type="button" className="pm-hv-a" style={btnA} disabled={p.salvando} onClick={p.salvar}>{p.salvando ? "Salvando…" : "Salvar"}</button>
                      <button type="button" className="pm-hv" style={btn} onClick={() => p.setRepetir(null)}>Cancelar</button>
                      <span style={{ ...sub, flexBasis: "100%" }}>Nos meses em que a conta deste fornecedor já estiver lançada, vale a conta real e o valor acima não entra.</span>
                    </div>
                  )}
                </td>
                <td className={MONO} style={td}>{val(g.atual)}</td>
                {p.temAnt && <td className={MONO} style={{ ...td, color: "var(--pm-t3)" }}>{val(g.ant)}</td>}
              </tr>
              {aberto && g.itens
                .slice().sort((a, b) => (b.mes + (b.data_vencimento ?? "")).localeCompare(a.mes + (a.data_vencimento ?? "")))
                .map((i, ix) => (
                  <tr key={`${i.tiny_id ?? "r"}-${i.mes}-${ix}`} style={{ color: "var(--pm-t3)" }}>
                    <td style={{ padding: "3px 8px 3px 30px", fontSize: 12 }}>
                      {i.status === "recorrente" ? <span style={{ fontStyle: "italic" }}>{nomeMes(i.mes)} · repetido (conta ainda não lançada)</span>
                        : <>{i.data_vencimento ? `vence ${ddmm(i.data_vencimento)}` : nomeMes(i.mes)} · {i.descricao || i.fornecedor_nome || "sem descrição"}{i.status ? ` · ${i.status}` : ""}</>}
                    </td>
                    <td className={MONO} style={{ ...td, fontSize: 12 }}>{i.mes === p.mesAtual ? L(n(i.valor_total)) : ""}</td>
                    {p.temAnt && <td className={MONO} style={{ ...td, fontSize: 12 }}>{i.mes === p.mesAnt ? L(n(i.valor_total)) : ""}</td>}
                  </tr>
                ))}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
