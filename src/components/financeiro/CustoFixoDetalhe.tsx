import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { toast } from "sonner";

import { L } from "@/components/dashboard/formato";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { lerReaisBR } from "@/lib/numeroBR";

// ============================================================================
// Painel financeiro › "O que compõe o custo fixo" como PLANILHA (02/dez/2026, pedido do dono).
// Linhas = fornecedores por categoria, colunas = últimos 6 meses + "Todo mês".
// Célula digitada vai para dre_custo_fixo_valor e é o que conta no DRE (os lançamentos do Tiny
// continuam no detalhe e entra um ajuste com a diferença). Apagar a célula volta ao valor do sistema.
// "Todo mês" = regra em dre_gastos_recorrentes (grupo_ref): vale em todo mês desde o início, no lugar dos
// lançamentos do Tiny (bônus de produção pago pelo Tiny continua à parte). Célula digitada vale mais que a regra.
// Banco: docs/dre-custo-fixo-planilha.sql, docs/dre-recorrente-por-fornecedor.sql e docs/dre-recorrente-substitui.sql.
// Teclado como planilha: setas movem, Enter/F2 ou digitar edita, Enter confirma e desce,
// Tab vai para a direita, Esc cancela, Delete volta ao valor do sistema.
// ============================================================================

export interface MesFixo { mes: string; fixo: number; ads: number; despesas: number }

const CATS: Array<[string, string]> = [
  ["Pessoal", "Pessoal"], ["Aluguel", "Aluguel"], ["Administrativas", "Administrativas"], ["Embalagem", "Embalagem"],
  ["Frete/Logística", "Frete e logística"], ["Financeiras", "Financeiras"], ["Pessoal/Creative (revisar)", "Pessoal/Creative (revisar)"],
  ["Outras / a classificar", "Outras / a classificar"],
];
const SO_LEITURA = new Set(["Bônus de produção (já no CMV)"]);
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const nomeMes = (m: string) => `${MESES[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const somaMes = (m: string, k: number) => { const [a, b] = m.split("-").map(Number); const t = a * 12 + (b - 1) + k; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };
const n = (v: unknown) => Number(v ?? 0);
const fmt = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONO = "pm-mono";
const sub: CSSProperties = { fontSize: 12, color: "var(--pm-t3)" };
const NUM_MESES = 6;
const MES_ATUAL = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
const BONUS = /b[oô]nus/i;

interface Lanc { mes: string; categoria: string; grupo: string; valor_total: number; status: string | null; descricao: string | null }
interface Digitado { categoria: string; grupo: string; mes: string; valor: number; por: string | null }
interface Regra { id: string; categoria: string; valor: number; mes_inicio: string; mes_fim: string | null; grupo_ref: string | null }
interface Linha { cat: string; grupo: string; nova?: boolean }

export function CustoFixoDetalhe({ m, parcial }: { m: MesFixo; ant: MesFixo | null; parcial: boolean }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const meses = useMemo(() => Array.from({ length: NUM_MESES }, (_, i) => somaMes(m.mes, i - NUM_MESES + 1)), [m.mes]);
  const COLS = NUM_MESES + 1; // + "Todo mês"

  const sisQ = useQuery({
    queryKey: ["financeiro", "planilha-sistema", ...meses],
    placeholderData: undefined,
    queryFn: async () => {
      const todos: Lanc[] = [];
      for (let de = 0; ; de += 1000) {
        const { data, error } = await supabaseExternal.from("view_dre_despesas_detalhe_sistema" as never)
          .select("mes,categoria,grupo,valor_total,status,descricao").in("mes", meses).in("categoria", CATS.map(([c]) => c)).eq("excluida", false)
          .order("mes").order("grupo").range(de, de + 999);
        if (error) throw error;
        todos.push(...((data ?? []) as unknown as Lanc[]));
        if ((data ?? []).length < 1000) break;
      }
      return todos;
    },
  });
  const digQ = useQuery({
    queryKey: ["financeiro", "planilha-digitado", ...meses],
    placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("dre_custo_fixo_valor" as never).select("categoria,grupo,mes,valor,por").in("mes", meses);
      if (error) throw error;
      return (data ?? []) as unknown as Digitado[];
    },
  });
  const regQ = useQuery({
    queryKey: ["financeiro", "fixo-regras"],
    placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("dre_gastos_recorrentes" as never).select("id,categoria,valor,mes_inicio,mes_fim,grupo_ref");
      if (error) throw error;
      return (data ?? []) as unknown as Regra[];
    },
  });
  const totQ = useQuery({
    queryKey: ["financeiro", "planilha-totais", ...meses],
    placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_dre_mensal" as never).select("mes,custos_full,acelera,custo_fixo_sem_ads,ads,total_despesas").in("mes", meses);
      if (error) throw error;
      return (data ?? []) as unknown as Array<Record<string, number | string>>;
    },
  });

  // edições locais por cima do banco (aparecem na hora; o banco confirma em seguida)
  const [local, setLocal] = useState<Record<string, number | null>>({});
  const [regraLocal, setRegraLocal] = useState<Record<string, number | null>>({});
  const [novas, setNovas] = useState<Linha[]>([]);
  const [fechadas, setFechadas] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<{ r: number; c: number } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [novaNome, setNovaNome] = useState<Record<string, string>>({});
  const gridRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (edit != null) inputRef.current?.focus(); }, [edit]);

  const chave = (cat: string, grupo: string, mes: string) => `${cat}|${grupo}|${mes}`;
  const sistema = useMemo(() => {
    const mp = new Map<string, number>();
    for (const l of sisQ.data ?? []) mp.set(chave(l.categoria, l.grupo, l.mes), n(mp.get(chave(l.categoria, l.grupo, l.mes))) + n(l.valor_total));
    return mp;
  }, [sisQ.data]);
  // bônus de produção pago pelo Tiny dentro do fornecedor: a regra "todo mês" não o substitui
  const bonusTiny = useMemo(() => {
    const mp = new Map<string, number>();
    for (const l of sisQ.data ?? []) if (BONUS.test(l.descricao ?? "")) mp.set(chave(l.categoria, l.grupo, l.mes), n(mp.get(chave(l.categoria, l.grupo, l.mes))) + n(l.valor_total));
    return mp;
  }, [sisQ.data]);
  const digitado = useMemo(() => {
    const mp = new Map<string, Digitado>();
    for (const d of digQ.data ?? []) mp.set(chave(d.categoria, d.grupo, d.mes), d);
    return mp;
  }, [digQ.data]);
  const regraDe = (cat: string, grupo: string) => (regQ.data ?? []).find((r) => r.grupo_ref === grupo && r.categoria === cat && (r.mes_fim == null || r.mes_fim >= m.mes));
  const regraNoMes = (cat: string, grupo: string, mes: string) => (mes > MES_ATUAL ? undefined
    : (regQ.data ?? []).find((r) => r.grupo_ref === grupo && r.categoria === cat && r.mes_inicio <= mes && (r.mes_fim == null || r.mes_fim >= mes)));
  // o que vale sem nada digitado: a regra "todo mês" (+ bônus do Tiny) ou o lançado no sistema
  const valorBase = (cat: string, grupo: string, mes: string): number | null => {
    const k = chave(cat, grupo, mes);
    const r = regraNoMes(cat, grupo, mes);
    if (r) return n(r.valor) + n(bonusTiny.get(k));
    return sistema.has(k) ? n(sistema.get(k)) : null;
  };

  const linhas = useMemo(() => {
    const porCat = new Map<string, Set<string>>();
    const add = (c: string, g: string) => { if (!porCat.has(c)) porCat.set(c, new Set()); porCat.get(c)!.add(g); };
    for (const l of sisQ.data ?? []) add(l.categoria, l.grupo);
    for (const d of digQ.data ?? []) add(d.categoria, d.grupo);
    for (const r of regQ.data ?? []) if (r.grupo_ref && (r.mes_fim == null || r.mes_fim >= meses[0])) add(r.categoria, r.grupo_ref);
    for (const x of novas) add(x.cat, x.grupo);
    return CATS.map(([cat, nome]) => ({
      cat, nome,
      grupos: [...(porCat.get(cat) ?? [])].sort((a, b) => {
        const t = (g: string) => meses.reduce((s, mm) => s + Math.abs(n(sistema.get(chave(cat, g, mm)))), 0);
        return t(b) - t(a) || a.localeCompare(b);
      }),
    }));
  }, [sisQ.data, digQ.data, regQ.data, novas, meses, sistema]);

  // linhas navegáveis (fornecedores visíveis e editáveis)
  const nav = useMemo(() => linhas.flatMap((c) => (fechadas.has(c.cat) ? [] : c.grupos.filter((g) => !SO_LEITURA.has(g)).map((g) => ({ cat: c.cat, grupo: g })))), [linhas, fechadas]);

  const valorCelula = (cat: string, grupo: string, mes: string) => {
    const k = chave(cat, grupo, mes);
    if (k in local) return local[k] ?? valorBase(cat, grupo, mes);
    const d = digitado.get(k);
    return d ? n(d.valor) : valorBase(cat, grupo, mes);
  };
  const ehDigitado = (cat: string, grupo: string, mes: string) => {
    const k = chave(cat, grupo, mes);
    return k in local ? local[k] != null : digitado.has(k);
  };
  const valorRegra = (cat: string, grupo: string) => {
    const k = `${cat}|${grupo}`;
    if (k in regraLocal) return regraLocal[k];
    const r = regraDe(cat, grupo);
    return r ? n(r.valor) : null;
  };

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["financeiro"] });
    void qc.invalidateQueries({ queryKey: ["dre"] });
  };

  async function salvarCelula(cat: string, grupo: string, mes: string, texto: string) {
    const k = chave(cat, grupo, mes);
    const t = texto.trim();
    const sis = n(valorBase(cat, grupo, mes));
    let v: number | null = null;
    if (t !== "") {
      v = lerReaisBR(t.startsWith("-") ? t.slice(1) : t);
      if (!Number.isFinite(v)) { toast.warning(`"${texto}" não é um valor. Use, por exemplo, 5.270,00`); return; }
      if (t.startsWith("-")) v = -v;
    }
    const antes = valorCelula(cat, grupo, mes);
    // igual ao sistema = não precisa guardar
    const apagar = v == null || Math.abs(v - sis) < 0.005;
    if (apagar && !ehDigitado(cat, grupo, mes)) return;
    if (!apagar && antes != null && Math.abs(v! - antes) < 0.005 && ehDigitado(cat, grupo, mes)) return;
    setLocal((s) => ({ ...s, [k]: apagar ? null : v }));
    const { error } = apagar
      ? await supabaseExternal.from("dre_custo_fixo_valor" as never).delete().eq("categoria", cat).eq("grupo", grupo).eq("mes", mes)
      : await supabaseExternal.from("dre_custo_fixo_valor" as never).upsert({ categoria: cat, grupo, mes, valor: v, por: perfil?.nome ?? null, em: new Date().toISOString() } as never, { onConflict: "categoria,grupo,mes" });
    if (error) {
      setLocal((s) => { const c = { ...s }; delete c[k]; return c; });
      toast.error(`Não salvei ${grupo} em ${nomeMes(mes)}: ${error.message}`);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["financeiro", "planilha-digitado"] });
    setLocal((s) => { const c = { ...s }; delete c[k]; return c; });
    recarregar();
  }

  async function salvarRegra(cat: string, grupo: string, texto: string) {
    const k = `${cat}|${grupo}`;
    const t = texto.trim();
    if (grupo.endsWith(" (recorrente)")) { toast.message("Este gasto já é recorrente (cadastrado no DRE em Gastos recorrentes). Para mudar o valor de um mês, digite na coluna do mês."); return; }
    const r = regraDe(cat, grupo);
    let v: number | null = null;
    if (t !== "") {
      v = lerReaisBR(t);
      if (!Number.isFinite(v) || v <= 0) { toast.warning(`"${texto}" não é um valor válido.`); return; }
    }
    if (v == null && !r) return;
    if (v != null && r && Math.abs(v - n(r.valor)) < 0.005) return;
    setRegraLocal((s) => ({ ...s, [k]: v }));
    let error: { message: string } | null = null;
    if (v == null && r) {
      const fim = somaMes(m.mes, -1);
      ({ error } = fim < r.mes_inicio
        ? await supabaseExternal.from("dre_gastos_recorrentes" as never).delete().eq("id", r.id)
        : await supabaseExternal.from("dre_gastos_recorrentes" as never).update({ mes_fim: fim, atualizado_em: new Date().toISOString() } as never).eq("id", r.id));
    } else if (r) {
      ({ error } = await supabaseExternal.from("dre_gastos_recorrentes" as never).update({ valor: v, atualizado_em: new Date().toISOString() } as never).eq("id", r.id));
    } else {
      ({ error } = await supabaseExternal.from("dre_gastos_recorrentes" as never).insert({
        descricao: grupo, categoria: cat, valor: v, mes_inicio: m.mes, grupo_ref: grupo,
        criado_por: perfil?.nome ?? null, observacao: "Criado na planilha do custo fixo (Painel financeiro): vale todo mês no lugar do Tiny",
      } as never));
    }
    if (error) {
      setRegraLocal((s) => { const c = { ...s }; delete c[k]; return c; });
      toast.error(`Não salvei "todo mês" de ${grupo}: ${error.message}`);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["financeiro", "fixo-regras"] });
    setRegraLocal((s) => { const c = { ...s }; delete c[k]; return c; });
    recarregar();
  }

  function textoAtual(r: number, c: number) {
    const l = nav[r];
    if (!l) return "";
    const v = c < NUM_MESES ? valorCelula(l.cat, l.grupo, meses[c]) : valorRegra(l.cat, l.grupo);
    return v == null ? "" : fmt(v);
  }
  function confirmar(texto: string) {
    if (!sel) return;
    const l = nav[sel.r];
    if (!l) return;
    if (sel.c < NUM_MESES) void salvarCelula(l.cat, l.grupo, meses[sel.c], texto);
    else void salvarRegra(l.cat, l.grupo, texto);
  }
  const mover = (dr: number, dc: number) => setSel((s) => (s ? { r: Math.max(0, Math.min(nav.length - 1, s.r + dr)), c: Math.max(0, Math.min(COLS - 1, s.c + dc)) } : s));

  function teclaGrade(e: KeyboardEvent<HTMLDivElement>) {
    if (edit != null || !sel) return;
    const k = e.key;
    if (k === "ArrowDown") { mover(1, 0); e.preventDefault(); }
    else if (k === "ArrowUp") { mover(-1, 0); e.preventDefault(); }
    else if (k === "ArrowRight" || (k === "Tab" && !e.shiftKey)) { mover(0, 1); e.preventDefault(); }
    else if (k === "ArrowLeft" || (k === "Tab" && e.shiftKey)) { mover(0, -1); e.preventDefault(); }
    else if (k === "Enter" || k === "F2") { setEdit(textoAtual(sel.r, sel.c)); e.preventDefault(); }
    else if (k === "Delete" || k === "Backspace") { confirmar(""); e.preventDefault(); }
    else if (k.length === 1 && /[\d,.\-]/.test(k) && !e.ctrlKey && !e.metaKey) { setEdit(k); e.preventDefault(); }
  }
  function teclaInput(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") { confirmar(edit ?? ""); setEdit(null); mover(1, 0); gridRef.current?.focus(); e.preventDefault(); }
    else if (e.key === "Tab") { confirmar(edit ?? ""); setEdit(null); mover(0, e.shiftKey ? -1 : 1); gridRef.current?.focus(); e.preventDefault(); }
    else if (e.key === "Escape") { setEdit(null); gridRef.current?.focus(); e.preventDefault(); }
  }

  if (sisQ.isLoading || digQ.isLoading) return <div style={sub}>Carregando a planilha do custo fixo…</div>;
  const erro = sisQ.error || digQ.error || regQ.error;
  if (erro) return <div style={{ ...sub, color: "var(--pm-r)" }}>Não consegui ler o custo fixo: {(erro as Error).message}</div>;

  const tot = (mes: string, k: string) => { const r = (totQ.data ?? []).find((x) => x.mes === mes); return r ? n(r[k]) : null; };
  const th: CSSProperties = { fontSize: 11, letterSpacing: "0.04em", textTransform: "uppercase", color: "var(--pm-t3)", fontWeight: 600, textAlign: "right", padding: "6px 8px", whiteSpace: "nowrap", borderBottom: "1px solid var(--pm-bc)", background: "var(--pm-s)", position: "sticky", top: 0, zIndex: 2 };
  const celBase: CSSProperties = { padding: 0, borderRight: "1px solid var(--pm-b)", borderBottom: "1px solid var(--pm-b)", textAlign: "right", whiteSpace: "nowrap", minWidth: 104 };
  const primeira: CSSProperties = { position: "sticky", left: 0, zIndex: 1, background: "var(--pm-s)", borderRight: "1px solid var(--pm-bc)", borderBottom: "1px solid var(--pm-b)", padding: "4px 8px", maxWidth: 300, minWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
  let rNav = -1;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ ...sub, padding: "0 2px" }}>
        Clique numa célula e digite o valor do mês (Enter confirma). O que você digitar é o que conta no DRE; células em roxo foram digitadas. Delete volta ao valor do sistema.
        A coluna <b>Todo mês</b> fixa o valor do fornecedor em todos os meses desde o mês aberto, no lugar do que foi lançado no Tiny (células em lilás claro).
      </div>
      <div ref={gridRef} tabIndex={0} onKeyDown={teclaGrade} style={{ overflow: "auto", maxHeight: 620, border: "1px solid var(--pm-bc)", borderRadius: 10, outline: "none" }}>
        <table style={{ borderCollapse: "separate", borderSpacing: 0, width: "100%", fontSize: 12.5 }}>
          <thead><tr>
            <th style={{ ...th, textAlign: "left", left: 0, zIndex: 3 }}>Fornecedor</th>
            {meses.map((mm) => <th key={mm} style={th}>{nomeMes(mm)}{mm === m.mes && parcial ? " (parcial)" : ""}</th>)}
            <th style={{ ...th, color: "var(--pm-at)" }}>Todo mês</th>
          </tr></thead>
          <tbody>
            {linhas.map((c) => {
              const aberta = !fechadas.has(c.cat);
              const subt = (mm: string) => c.grupos.reduce((s, g) => s + n(valorCelula(c.cat, g, mm)), 0);
              if (!c.grupos.length && !aberta) return null;
              return (
                <Fragment key={c.cat}>
                  <tr style={{ background: "var(--pm-s2)", fontWeight: 700 }}>
                    <td style={{ ...primeira, background: "var(--pm-s2)", cursor: "pointer" }} onClick={() => setFechadas((s) => { const x = new Set(s); if (x.has(c.cat)) x.delete(c.cat); else x.add(c.cat); return x; })}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>{aberta ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{c.nome}</span>
                    </td>
                    {meses.map((mm) => { const v = subt(mm); return <td key={mm} className={MONO} style={{ ...celBase, padding: "4px 8px" }}>{v ? fmt(v) : "—"}</td>; })}
                    <td style={{ ...celBase, padding: "4px 8px" }} />
                  </tr>
                  {aberta && c.grupos.map((g) => {
                    const ro = SO_LEITURA.has(g);
                    if (!ro) rNav++;
                    const r = ro ? -1 : rNav;
                    return (
                      <tr key={g}>
                        <td style={primeira} title={g}>{g}</td>
                        {[...meses.map((mm, ci) => ({ ci, mm })), { ci: NUM_MESES, mm: "" }].map(({ ci, mm }) => {
                          const regra = ci === NUM_MESES;
                          const v = regra ? valorRegra(c.cat, g) : valorCelula(c.cat, g, mm);
                          const dig = !regra && ehDigitado(c.cat, g, mm);
                          const fixo = !regra && !dig && !!regraNoMes(c.cat, g, mm);
                          const k = chave(c.cat, g, mm);
                          const selecionada = !ro && sel?.r === r && sel?.c === ci;
                          const editando = selecionada && edit != null;
                          const d = digitado.get(k);
                          const titulo = regra
                            ? (v != null ? `Vale ${L(v)} em todo mês desde ${nomeMes(regraDe(c.cat, g)?.mes_inicio ?? m.mes)}, no lugar do lançado no Tiny. Apague para parar.` : "Digite um valor para fixar todo mês")
                            : dig ? `Digitado${d?.por ? ` por ${d.por}` : ""} · sistema: ${sistema.has(k) ? L(n(sistema.get(k))) : "—"}`
                            : fixo ? `Valor fixo de todo mês · lançado no Tiny: ${sistema.has(k) ? L(n(sistema.get(k))) : "—"}${bonusTiny.has(k) ? ` (inclui bônus ${L(n(bonusTiny.get(k)))})` : ""}` : undefined;
                          return (
                            <td key={ci} title={titulo}
                              onClick={() => { if (ro) return; if (!selecionada) { if (edit != null) { confirmar(edit); setEdit(null); } setSel({ r, c: ci }); gridRef.current?.focus(); } else if (edit == null) setEdit(textoAtual(r, ci)); }}
                              onDoubleClick={() => { if (!ro) { setSel({ r, c: ci }); setEdit(textoAtual(r, ci)); } }}
                              style={{
                                ...celBase,
                                background: dig ? "var(--pm-as)" : regra || fixo ? "color-mix(in oklch, var(--pm-as) 45%, transparent)" : undefined,
                                outline: selecionada ? "2px solid var(--pm-a)" : undefined, outlineOffset: -2,
                                cursor: ro ? "default" : "cell", color: ro ? "var(--pm-t3)" : undefined,
                              }}>
                              {editando ? (
                                <input ref={inputRef} value={edit ?? ""} onChange={(e) => setEdit(e.target.value)} onKeyDown={teclaInput}
                                  onBlur={() => { if (edit != null) { confirmar(edit); setEdit(null); } }} inputMode="decimal"
                                  className={MONO} style={{ width: "100%", border: 0, outline: 0, background: "var(--pm-s)", color: "var(--pm-t)", textAlign: "right", padding: "4px 8px", fontSize: 12.5 }} />
                              ) : (
                                <div className={MONO} style={{ padding: "4px 8px", color: v == null ? "var(--pm-t3)" : undefined, fontWeight: dig ? 600 : 400 }}>{v == null ? "" : fmt(v)}</div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  {aberta && (
                    <tr>
                      <td style={{ ...primeira, padding: "2px 6px" }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <Plus size={12} style={{ color: "var(--pm-t3)", flex: "none" }} />
                          <input placeholder="Nova linha (ex.: Contador)" value={novaNome[c.cat] ?? ""}
                            onChange={(e) => setNovaNome((s) => ({ ...s, [c.cat]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key !== "Enter") return;
                              const nome = (novaNome[c.cat] ?? "").trim();
                              if (!nome) return;
                              if (c.grupos.includes(nome)) { toast.warning("Essa linha já existe nesta categoria."); return; }
                              setNovas((s) => [...s, { cat: c.cat, grupo: nome, nova: true }]);
                              setNovaNome((s) => ({ ...s, [c.cat]: "" }));
                              toast.message(`Linha "${nome}" criada: digite os valores dos meses (ela só fica salva quando tiver algum valor).`);
                            }}
                            style={{ border: 0, outline: 0, background: "transparent", color: "var(--pm-t2)", fontSize: 12, width: "100%" }} />
                        </span>
                      </td>
                      <td colSpan={COLS} style={{ borderBottom: "1px solid var(--pm-b)" }} />
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {[
              { nome: "Custos do Full (ML e Shopee)", k: "custos_full", forte: false },
              { nome: "Antecipação Shopee Acelera", k: "acelera", forte: false },
              { nome: "Custo fixo sem ADS", k: "custo_fixo_sem_ads", forte: true },
              { nome: "+ ADS", k: "ads", forte: false },
              { nome: "Custo fixo com ADS", k: "total_despesas", forte: true },
            ].map((t) => (
              <tr key={t.k} style={{ fontWeight: t.forte ? 700 : 400, background: t.forte ? "var(--pm-s2)" : undefined }}>
                <td style={{ ...primeira, background: t.forte ? "var(--pm-s2)" : "var(--pm-s)", color: t.forte ? "var(--pm-t)" : "var(--pm-t2)" }}>{t.nome}</td>
                {meses.map((mm) => { const v = tot(mm, t.k); return <td key={mm} className={MONO} style={{ ...celBase, padding: "4px 8px", color: t.forte ? undefined : "var(--pm-t2)" }}>{v ? fmt(v) : "—"}</td>; })}
                <td style={{ ...celBase }} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <span style={sub}>Contas a pagar entram no mês do vencimento. Os totais de baixo são do DRE e se atualizam depois de cada valor salvo.</span>
        <Link to="/dre" style={{ fontSize: 12, fontWeight: 500, color: "var(--pm-at)", textDecoration: "none" }}>Abrir o DRE completo ›</Link>
      </div>
    </div>
  );
}
