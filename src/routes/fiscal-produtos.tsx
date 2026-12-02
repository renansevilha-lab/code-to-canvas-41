// Fiscal › Produtos: cadastro fiscal do produto (o que o Tiny guarda hoje: NCM, CEST, origem, códigos de barras,
// unidade e pesos). Lista = view_fiscal_produtos (produtos que vão em nota: simples e variações; kit sai aberto).
// Os dados nascem da ÚLTIMA nota de venda de cada SKU (fonte "nota") ou do Tiny; editar aqui marca "manual".
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, RefreshCw, Pencil, DownloadCloud } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { cn } from "@/lib/utils";
import { ORIGEM_MERCADORIA, chamarEmissor, dataHoraBR, fmtNcm, paginasVisiveis } from "@/lib/fiscal";

type Filtro = "ativos" | "todos" | "sem_cadastro" | "pendencia";
type Busca = { filtro?: Filtro; q?: string; pagina?: number };
export const Route = createFileRoute("/fiscal-produtos")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    filtro: (["ativos", "todos", "sem_cadastro", "pendencia"] as const).includes(s.filtro as Filtro) ? (s.filtro as Filtro) : undefined,
    q: typeof s.q === "string" && s.q ? s.q : undefined,
    pagina: Number(s.pagina) > 1 ? Number(s.pagina) : undefined,
  }),
  component: FiscalProdutos,
});

type Prod = {
  sku: string; nome: string | null; tipo: string | null; ativo: boolean; ncm: string; cest: string | null; origem: string | null; gtin: string | null; gtin_embalagem: string | null;
  unidade: string | null; peso_liquido: number | null; peso_bruto: number | null; fonte: string | null; atualizado_em: string | null; editado_por: string | null; editado_em: string | null;
  sem_cadastro: boolean; ncm_invalido: boolean; sem_origem: boolean; regras_ncm: number;
};
const POR_PAGINA = 50;
const FONTE: Record<string, string> = { nota: "última nota", tiny: "Tiny", manual: "editado aqui" };

function FiscalProdutos() {
  const busca = Route.useSearch();
  const navigate = useNavigate({ from: "/fiscal-produtos" });
  const qc = useQueryClient();
  const { temAcesso } = usePerfil();
  const podeEditar = temAcesso("financeiro");
  const filtro = busca.filtro ?? "ativos", pagina = busca.pagina ?? 1;
  const [rascunho, setRascunho] = useState(busca.q ?? "");
  const [editando, setEditando] = useState<string | null>(null);
  const [trazendo, setTrazendo] = useState<string | null>(null);
  const muda = (p: Partial<Busca>) => navigate({ search: (s: Busca) => ({ ...s, pagina: undefined, ...p }), replace: true, resetScroll: false });
  useEffect(() => { const t = setTimeout(() => { if ((busca.q ?? "") !== rascunho.trim()) muda({ q: rascunho.trim() || undefined }); }, 400); return () => clearTimeout(t); }, [rascunho]); // eslint-disable-line react-hooks/exhaustive-deps

  const aplicar = (q: any, f: Filtro) => {
    if (f === "ativos") q = q.eq("ativo", true);
    if (f === "sem_cadastro") q = q.eq("ativo", true).eq("sem_cadastro", true);
    if (f === "pendencia") q = q.eq("ativo", true).or("ncm_invalido.eq.true,sem_origem.eq.true");
    const t = (busca.q ?? "").replace(/[%,()]/g, " ").trim();
    if (t) {
      const dig = t.replace(/\D/g, "");
      const ors = [`sku.ilike.${t}%`, `nome.ilike.%${t}%`];
      if (dig.length >= 4 && dig === t.replace(/\./g, "")) ors.push(`ncm.like.${dig}%`);
      q = q.or(ors.join(","));
    }
    return q;
  };
  const contQ = useQuery({
    queryKey: ["fiscal-produtos-cont", busca.q ?? ""],
    queryFn: async () => {
      const n = async (f: Filtro) => { const { count, error } = await aplicar(supabaseExternal.from("view_fiscal_produtos").select("sku", { count: "exact", head: true }), f); if (error) throw error; return count ?? 0; };
      const [ativos, todos, sem, pend] = await Promise.all([n("ativos"), n("todos"), n("sem_cadastro"), n("pendencia")]);
      return { ativos, todos, sem_cadastro: sem, pendencia: pend } as Record<Filtro, number>;
    },
  });
  const listaQ = useQuery({
    queryKey: ["fiscal-produtos", filtro, pagina, busca.q ?? ""],
    queryFn: async () => {
      const { data, error } = await aplicar(supabaseExternal.from("view_fiscal_produtos").select("*"), filtro).order("sku").range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);
      if (error) throw error;
      return (data ?? []) as Prod[];
    },
  });
  const linhas = listaQ.data ?? [];
  const total = contQ.data?.[filtro] ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["fiscal-produtos"] }); void qc.invalidateQueries({ queryKey: ["fiscal-produtos-cont"] }); };

  async function trazerDoTiny(p: Prod, forcar = false) {
    setTrazendo(p.sku);
    try {
      const r = await chamarEmissor({ modulo: "cadastro-tiny", sku: p.sku, ...(forcar ? { forcar: "1" } : {}) });
      if (!r) return;
      const j = await r.json().catch(() => null);
      if (r.status === 409 && !forcar) {
        if (window.confirm(`${p.sku} foi editado aqui. Trocar pelos dados que estão no Tiny?`)) await trazerDoTiny(p, true);
        return;
      }
      if (!r.ok || !j?.ok) { toast.error(j?.erro ?? `O Tiny não respondeu (${r.status})`); return; }
      toast.success(`${p.sku}: NCM ${fmtNcm(j.produto?.ncm)} · origem ${j.produto?.origem ?? "—"}`);
      recarregar();
    } finally { setTrazendo(null); }
  }

  const abas: { k: Filtro; txt: string }[] = [{ k: "ativos", txt: "Ativos" }, { k: "sem_cadastro", txt: "Sem cadastro fiscal" }, { k: "pendencia", txt: "Com pendência" }, { k: "todos", txt: "Todos" }];
  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota" style={{ maxWidth: 900 }}>
          Dados fiscais de cada produto que vai em nota (kit sai aberto nos componentes). Vieram da última nota de venda de cada produto ou do Tiny; o que for editado aqui fica marcado.
        </span>
        <button type="button" className="gz-btn gz-btn--text" onClick={recarregar} disabled={listaQ.isFetching}><RefreshCw className={cn("h-4 w-4", listaQ.isFetching && "animate-spin")} /> atualizar</button>
      </div>
      <div className="sticky z-10 -mx-4 md:-mx-10 px-4 md:px-10 py-2" style={{ top: "var(--topo, 69px)", background: "var(--pm-bg)" }}>
        <label className="gz-search">
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
          <input value={rascunho} onChange={(e) => setRascunho(e.target.value)} placeholder="Pesquise por SKU, nome ou NCM" aria-label="Pesquisar produtos" />
        </label>
      </div>
      <div className="gz-tabs" role="tablist">
        {abas.map((a) => (
          <button key={a.k} type="button" role="tab" className="gz-tab" data-on={filtro === a.k} onClick={() => muda({ filtro: a.k === "ativos" ? undefined : a.k })}>
            <span>{a.txt}</span>
            <small style={{ color: a.k !== "ativos" && a.k !== "todos" && (contQ.data?.[a.k] ?? 0) > 0 ? "#D97706" : undefined }}>{contQ.data ? contQ.data[a.k] : "…"}</small>
          </button>
        ))}
      </div>
      {listaQ.error ? <div className="gz-nota" style={{ color: "#DC2626" }}>Não foi possível ler os produtos: {String((listaQ.error as Error).message)}</div> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>SKU</th><th>Produto</th><th>NCM</th><th>CEST</th><th>Origem</th><th>Código de barras</th><th>Cód. barras embalagem</th><th>Un.</th><th className="r">Peso líq. / bruto (kg)</th><th>De onde veio</th><th className="r" /></tr></thead>
            <tbody>
              {listaQ.isLoading && <tr><td colSpan={11} className="gz-nota">Carregando…</td></tr>}
              {!listaQ.isLoading && !linhas.length && <tr><td colSpan={11} className="gz-nota">Nenhum produto com esses filtros.</td></tr>}
              {linhas.map((p) => (
                <Fragment key={p.sku}>
                  <tr style={{ opacity: p.ativo ? 1 : 0.55 }}>
                    <td className="gz-code" style={{ fontWeight: 600 }}>{p.sku}</td>
                    <td style={{ maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={p.nome ?? ""}>{p.nome ?? "—"}{!p.ativo && <span className="gz-nota"> · inativo</span>}</td>
                    <td style={{ color: p.sem_cadastro || p.ncm_invalido ? "#DC2626" : undefined }}>
                      {p.sem_cadastro ? "sem cadastro" : fmtNcm(p.ncm)}
                      {p.regras_ncm > 0 && <span className="gz-status" style={{ marginLeft: 6, height: 20 }} title="Este NCM tem regra de imposto própria (ver Configuração)">regra</span>}
                    </td>
                    <td>{p.cest || "—"}</td>
                    <td style={{ color: !p.sem_cadastro && p.sem_origem ? "#DC2626" : undefined }} title={ORIGEM_MERCADORIA[p.origem ?? ""] ?? ""}>{p.origem || "—"}</td>
                    <td>{p.gtin || "—"}</td><td>{p.gtin_embalagem || "—"}</td><td>{p.unidade || "—"}</td>
                    <td className="r">{p.peso_liquido ?? "—"} / {p.peso_bruto ?? "—"}</td>
                    <td className="gz-nota" title={p.editado_em ? `${p.editado_por ?? ""} · ${dataHoraBR(p.editado_em)}` : dataHoraBR(p.atualizado_em)}>{p.sem_cadastro ? "—" : (FONTE[p.fonte ?? ""] ?? p.fonte)}</td>
                    <td className="r">
                      {podeEditar && (
                        <span className="inline-flex gap-1">
                          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} disabled={trazendo === p.sku} onClick={() => void trazerDoTiny(p)} title="Copiar do Tiny os dados fiscais deste produto"><DownloadCloud className={cn("h-3.5 w-3.5", trazendo === p.sku && "animate-pulse")} />Tiny</button>
                          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} onClick={() => setEditando(editando === p.sku ? null : p.sku)}><Pencil className="h-3.5 w-3.5" />Editar</button>
                        </span>
                      )}
                    </td>
                  </tr>
                  {editando === p.sku && <tr><td colSpan={11} style={{ background: "var(--pm-s)" }}><Editor p={p} onFim={(salvou) => { setEditando(null); if (salvou) recarregar(); }} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="gz-nota">{total} produto{total === 1 ? "" : "s"}</span>
        {paginas > 1 && (
          <nav className="gz-pager" aria-label="Páginas">
            <button type="button" disabled={pagina <= 1} onClick={() => muda({ pagina: pagina - 1 })}>‹</button>
            {paginasVisiveis(pagina, paginas).map((n, i) => n === null ? <span key={`g${i}`} style={{ color: "var(--pm-t3)", padding: "0 4px" }}>…</span>
              : <button key={n} type="button" data-on={n === pagina} onClick={() => muda({ pagina: n })}>{String(n).padStart(2, "0")}</button>)}
            <button type="button" disabled={pagina >= paginas} onClick={() => muda({ pagina: pagina + 1 })}>›</button>
          </nav>
        )}
      </div>
    </div>
  );
}

const campo: React.CSSProperties = { height: 34, padding: "0 10px", border: "1px solid var(--pm-bc)", borderRadius: 6, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit", width: "100%" };
function Editor({ p, onFim }: { p: Prod; onFim: (salvou: boolean) => void }) {
  const { perfil } = usePerfil();
  const [f, setF] = useState({
    ncm: p.ncm ?? "", cest: p.cest ?? "", origem: p.origem ?? "0", gtin: p.gtin ?? "", gtin_embalagem: p.gtin_embalagem ?? "", unidade: p.unidade ?? "UN",
    peso_liquido: p.peso_liquido != null ? String(p.peso_liquido).replace(".", ",") : "", peso_bruto: p.peso_bruto != null ? String(p.peso_bruto).replace(".", ",") : "",
  });
  const [salvando, setSalvando] = useState(false);
  const dig = (v: string) => v.replace(/\D/g, "");
  const num = (v: string) => { const t = v.trim().replace(/\./g, "").replace(",", "."); return t === "" ? null : Number(t); };
  const erros: string[] = [];
  if (dig(f.ncm).length !== 8) erros.push("NCM tem 8 dígitos");
  if (f.cest.trim() && dig(f.cest).length !== 7) erros.push("CEST tem 7 dígitos");
  for (const [rot, v] of [["código de barras", f.gtin], ["código de barras da embalagem", f.gtin_embalagem]] as const) if (v.trim() && ![8, 12, 13, 14].includes(dig(v).length)) erros.push(`${rot} tem 8, 12, 13 ou 14 dígitos`);
  for (const [rot, v] of [["peso líquido", f.peso_liquido], ["peso bruto", f.peso_bruto]] as const) { const n = num(v); if (n !== null && (!Number.isFinite(n) || n < 0 || n > 1000)) erros.push(`${rot} inválido`); }
  if (!f.unidade.trim()) erros.push("informe a unidade");

  async function salvar() {
    setSalvando(true);
    const d = dig(f.ncm);
    const { error } = await supabaseExternal.from("produtos_fiscal").upsert({
      sku: p.sku, conta: "ottz", nome: p.nome, ncm: `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}`, cest: dig(f.cest) || null, origem: f.origem, gtin: dig(f.gtin) || null, gtin_embalagem: dig(f.gtin_embalagem) || null,
      unidade: f.unidade.trim().toUpperCase(), peso_liquido: num(f.peso_liquido), peso_bruto: num(f.peso_bruto), fonte: "manual", editado_por: perfil?.nome ?? null, editado_em: new Date().toISOString(), atualizado_em: new Date().toISOString(),
    }, { onConflict: "sku" });
    setSalvando(false);
    if (error) { toast.error("Não salvou: " + error.message); return; }
    toast.success(`Cadastro fiscal do ${p.sku} salvo`);
    onFim(true);
  }
  const C = ({ rot, k, largura = 150, dica }: { rot: string; k: keyof typeof f; largura?: number; dica?: string }) => (
    <label className="flex flex-col gap-1" style={{ width: largura }}><span className="gz-nota">{rot}</span><input style={campo} value={f[k]} placeholder={dica} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex flex-wrap items-end gap-3">
        {C({ rot: "NCM", k: "ncm", dica: "0000.00.00" })}
        {C({ rot: "CEST", k: "cest", dica: "opcional" })}
        <label className="flex flex-col gap-1" style={{ width: 300 }}><span className="gz-nota">Origem da mercadoria</span>
          <select style={campo} value={f.origem} onChange={(e) => setF({ ...f, origem: e.target.value })}>{Object.entries(ORIGEM_MERCADORIA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
        {C({ rot: "Código de barras (EAN)", k: "gtin", largura: 180 })}
        {C({ rot: "Cód. barras da embalagem", k: "gtin_embalagem", largura: 180, dica: "se diferente" })}
        {C({ rot: "Unidade", k: "unidade", largura: 80 })}
        {C({ rot: "Peso líquido (kg)", k: "peso_liquido", largura: 120 })}
        {C({ rot: "Peso bruto (kg)", k: "peso_bruto", largura: 120 })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="gz-btn gz-btn--primary" disabled={salvando || erros.length > 0} onClick={() => void salvar()}>{salvando ? "Salvando…" : "Salvar"}</button>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => onFim(false)}>Cancelar</button>
        {erros.length > 0 && <span className="gz-nota" style={{ color: "#DC2626" }}>{erros.join(" · ")}</span>}
        <span className="gz-nota">Mudar o NCM pode mudar o imposto da nota: confirme com a contabilidade.</span>
      </div>
    </div>
  );
}
