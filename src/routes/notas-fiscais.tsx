// Fiscal › Notas fiscais: histórico ÚNICO das notas — as emitidas pelo sistema (nfe_emissao) e as do Tiny
// (espelho fiscal_nfe: vendas, devoluções e compras) — pela view view_fiscal_notas.
// Visual "Gestão Ottz" (estrutura da tela de notas do Tiny): busca grande, filtros em pílula, abas por situação
// com contagem, tabela densa direto no fundo, rodapé com páginas e totais. Só leitura; XML e DANFE vêm da edge
// function nfe-emissor (módulo "arquivo", exige o módulo financeiro).
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, RefreshCw, FileDown, FileText, ChevronDown, ChevronRight } from "lucide-react";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EMPRESAS, abrirArquivoNota, dataHoraBR, diaBR, diasAtras, fmtNcm, hojeSP, nomeEmpresa, paginasVisiveis } from "@/lib/fiscal";

type Situacao = "todas" | "autorizada" | "aguardando" | "pendente" | "rejeitada" | "cancelada";
type Periodo = "hoje" | "7d" | "30d" | "90d" | "12m";
type Tipo = "venda" | "devolucao" | "compra";
type Busca = { situacao?: Situacao; periodo?: Periodo; q?: string; empresa?: string; tipo?: Tipo; origem?: "sistema" | "tiny"; pagina?: number };

const SITS: Situacao[] = ["todas", "autorizada", "aguardando", "pendente", "rejeitada", "cancelada"];
const PERS: Periodo[] = ["hoje", "7d", "30d", "90d", "12m"];
const um = <T extends string>(v: unknown, l: readonly T[]) => (l.includes(v as T) ? (v as T) : undefined);

export const Route = createFileRoute("/notas-fiscais")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    situacao: um(s.situacao, SITS),
    periodo: um(s.periodo, PERS),
    q: typeof s.q === "string" && s.q ? s.q : undefined,
    empresa: um(s.empresa, ["acz", "svl"] as const),
    tipo: um(s.tipo, ["venda", "devolucao", "compra"] as const),
    origem: um(s.origem, ["sistema", "tiny"] as const),
    pagina: Number(s.pagina) > 1 ? Number(s.pagina) : undefined,
  }),
  component: NotasFiscais,
});

type Nota = {
  origem: "sistema" | "tiny"; id: string; chave: string | null; empresa: string; operacao: string; numero: string; serie: string; dia: string; emissao: string;
  contraparte: string | null; uf: string | null; valor: number | null; situacao: string; pedido_ref: string | null; natureza: string | null; tem_xml: boolean;
  loja: string | null; marketplace_nota: string | null; motivo: string | null;
};

const POR_PAGINA = 50;
const ROTULO: Record<string, { txt: string; cor: string }> = {
  autorizada: { txt: "Autorizada", cor: "#16A34A" }, aguardando: { txt: "Aguardando SEFAZ", cor: "#D97706" }, pendente: { txt: "Pendente", cor: "#D97706" },
  rejeitada: { txt: "Rejeitada", cor: "#DC2626" }, cancelada: { txt: "Cancelada", cor: "#6B7280" },
};
const OPERACAO: Record<string, string> = { venda: "Venda", devolucao: "Devolução", compra: "Compra", entrada_propria: "Entrada própria" };
const ROTULO_PER: Record<Periodo, string> = { hoje: "Hoje", "7d": "7 dias", "30d": "30 dias", "90d": "90 dias", "12m": "12 meses" };
const DIAS: Record<Periodo, number> = { hoje: 0, "7d": 7, "30d": 30, "90d": 90, "12m": 365 };

function NotasFiscais() {
  const busca = Route.useSearch();
  const navigate = useNavigate({ from: "/notas-fiscais" });
  const situacao = busca.situacao ?? "todas", periodo = busca.periodo ?? "30d", pagina = busca.pagina ?? 1;
  const [rascunho, setRascunho] = useState(busca.q ?? "");
  const [aberta, setAberta] = useState<string | null>(null);
  const muda = (p: Partial<Busca>) => navigate({ search: (s: Busca) => ({ ...s, pagina: undefined, ...p }), replace: true, resetScroll: false });
  useEffect(() => { const t = setTimeout(() => { if ((busca.q ?? "") !== rascunho.trim()) muda({ q: rascunho.trim() || undefined }); }, 400); return () => clearTimeout(t); }, [rascunho]); // eslint-disable-line react-hooks/exhaustive-deps

  const texto = (busca.q ?? "").replace(/[%,()]/g, " ").trim();
  const digitos = texto.replace(/\D/g, "");
  const porChave = digitos.length === 44; // chave de acesso: procura em qualquer data
  const de = porChave ? null : diasAtras(DIAS[periodo]);
  const ate = porChave ? null : hojeSP();
  const filtros = { de, ate, empresa: busca.empresa ?? null, tipo: busca.tipo ?? null, origem: busca.origem ?? null, q: texto };

  const resumoQ = useQuery({
    queryKey: ["fiscal-notas-resumo", filtros],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("fiscal_notas_resumo", { p_de: de, p_ate: ate, p_empresa: filtros.empresa, p_operacao: filtros.tipo, p_origem: filtros.origem, p_busca: porChave ? digitos : texto || null });
      if (error) throw error;
      return (data ?? {}) as Record<string, { n: number; valor: number }>;
    },
    refetchInterval: 120_000,
  });
  const resumo = resumoQ.data;
  const nDe = (k: Situacao) => (!resumo ? null : k === "todas" ? Object.values(resumo).reduce((a, x) => a + x.n, 0) : (resumo[k]?.n ?? 0));

  const listaQ = useQuery({
    queryKey: ["fiscal-notas", situacao, pagina, filtros],
    queryFn: async () => {
      let q: any = supabaseExternal.from("view_fiscal_notas").select("*");
      if (de) q = q.gte("dia", de).lte("dia", ate);
      if (filtros.empresa) q = q.eq("empresa", filtros.empresa);
      if (filtros.tipo) q = q.eq("operacao", filtros.tipo);
      if (filtros.origem) q = q.eq("origem", filtros.origem);
      if (situacao !== "todas") q = q.eq("situacao", situacao);
      if (porChave) q = q.eq("chave", digitos);
      else if (texto) {
        const ors = [`pedido_ref.ilike.%${texto}%`, `contraparte.ilike.%${texto}%`];
        if (digitos && digitos === texto && digitos.length <= 9) ors.push(`numero.eq.${digitos.replace(/^0+/, "")}`);
        q = q.or(ors.join(","));
      }
      const { data, error } = await q.order("dia", { ascending: false }).order("emissao", { ascending: false }).range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);
      if (error) throw error;
      return (data ?? []) as Nota[];
    },
    refetchInterval: 120_000,
  });
  const linhas = listaQ.data ?? [];
  const total = nDe(situacao) ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const atualizar = () => { void listaQ.refetch(); void resumoQ.refetch(); };

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota">Todas as notas: as emitidas pelo sistema e as do Tiny (vendas, devoluções e compras).</span>
        <button type="button" className="gz-btn gz-btn--text" onClick={atualizar} disabled={listaQ.isFetching}>
          <RefreshCw className={cn("h-4 w-4", listaQ.isFetching && "animate-spin")} /> atualizar
        </button>
      </div>

      <div className="sticky z-10 -mx-4 md:-mx-10 px-4 md:px-10 py-2 flex flex-col gap-2" style={{ top: "var(--topo, 69px)", background: "var(--pm-bg)" }}>
        <div className="flex flex-wrap items-center gap-2">
          <label className="gz-search">
            <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
            <input value={rascunho} onChange={(e) => setRascunho(e.target.value)} placeholder="Pesquise por número, pedido, fornecedor ou chave de acesso" aria-label="Pesquisar notas" />
          </label>
          {PERS.map((p) => (
            <button key={p} type="button" className="gz-chip" data-on={periodo === p} disabled={porChave} onClick={() => muda({ periodo: p === "30d" ? undefined : p })}>{ROTULO_PER[p]}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="gz-chip" data-on={!busca.empresa} onClick={() => muda({ empresa: undefined })}>Todas as empresas</button>
          {EMPRESAS.map((e) => <button key={e.k} type="button" className="gz-chip" data-on={busca.empresa === e.k} onClick={() => muda({ empresa: e.k })}>{e.nome}</button>)}
          <span style={{ width: 1, height: 22, background: "var(--pm-b)" }} />
          <button type="button" className="gz-chip" data-on={!busca.tipo} onClick={() => muda({ tipo: undefined })}>Todos os tipos</button>
          {(["venda", "devolucao", "compra"] as Tipo[]).map((t) => <button key={t} type="button" className="gz-chip" data-on={busca.tipo === t} onClick={() => muda({ tipo: t })}>{t === "venda" ? "Vendas" : t === "devolucao" ? "Devoluções" : "Compras"}</button>)}
          <span style={{ width: 1, height: 22, background: "var(--pm-b)" }} />
          <button type="button" className="gz-chip" data-on={!busca.origem} onClick={() => muda({ origem: undefined })}>Sistema e Tiny</button>
          <button type="button" className="gz-chip" data-on={busca.origem === "sistema"} onClick={() => muda({ origem: "sistema" })}>Emitidas pelo sistema</button>
          <button type="button" className="gz-chip" data-on={busca.origem === "tiny"} onClick={() => muda({ origem: "tiny" })}>Tiny</button>
        </div>
      </div>

      <div className="gz-tabs" role="tablist">
        {SITS.map((k) => {
          const n = nDe(k);
          if (k !== "todas" && k !== situacao && n === 0) return null;
          return (
            <button key={k} type="button" role="tab" className="gz-tab" data-on={situacao === k} aria-selected={situacao === k} onClick={() => muda({ situacao: k === "todas" ? undefined : k })}>
              <span>{k === "todas" ? "Todas" : k === "autorizada" ? "Autorizadas" : k === "aguardando" ? "Aguardando SEFAZ" : k === "pendente" ? "Pendentes" : k === "rejeitada" ? "Rejeitadas" : "Canceladas"}</span>
              <small style={{ color: n && k === "rejeitada" ? "#DC2626" : n && (k === "aguardando" || k === "pendente") ? "#D97706" : undefined }}>{n ?? "…"}</small>
            </button>
          );
        })}
      </div>

      {listaQ.error || resumoQ.error ? (
        <div className="gz-nota" style={{ color: "#DC2626" }}>Não foi possível ler as notas: {String(((listaQ.error ?? resumoQ.error) as Error).message)}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead>
              <tr>
                <th style={{ width: 28 }} />
                <th>Número</th><th>Emissão</th><th>Destinatário / fornecedor</th><th>UF</th><th>Tipo</th><th>Empresa</th><th>Origem</th><th className="r">Valor</th><th>Situação</th><th className="r">Arquivos</th>
              </tr>
            </thead>
            <tbody>
              {listaQ.isLoading && <tr><td colSpan={11} className="gz-nota">Carregando…</td></tr>}
              {!listaQ.isLoading && !linhas.length && <tr><td colSpan={11} className="gz-nota">Nenhuma nota com esses filtros.</td></tr>}
              {linhas.map((n) => {
                const st = ROTULO[n.situacao] ?? { txt: n.situacao, cor: "#6B7280" };
                const chaveLinha = `${n.origem}:${n.id}`; const ab = aberta === chaveLinha;
                return (
                  <Fragment key={chaveLinha}>
                    <tr onClick={() => setAberta(ab ? null : chaveLinha)} style={{ cursor: "pointer" }}>
                      <td>{ab ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" style={{ color: "var(--pm-t3)" }} />}</td>
                      <td style={{ fontWeight: 600 }}>{String(n.numero ?? "").padStart(6, "0")}<span className="gz-nota"> /{n.serie}</span></td>
                      <td>{n.origem === "sistema" ? dataHoraBR(n.emissao) : diaBR(n.dia)}</td>
                      <td style={{ maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {n.contraparte ?? <span className="gz-nota" title="O espelho das notas do Tiny não guarda o nome do consumidor; está na DANFE">consumidor · ver DANFE</span>}
                        {n.pedido_ref && <span className="gz-nota gz-code" style={{ marginLeft: 8, fontSize: 12 }}>{n.pedido_ref}</span>}
                      </td>
                      <td>{n.uf ?? "—"}</td>
                      <td>{OPERACAO[n.operacao] ?? n.operacao}</td>
                      <td>{nomeEmpresa(n.empresa)}</td>
                      <td>{n.origem === "sistema" ? <span className="gz-status"><i style={{ background: "var(--pm-a)" }} />Sistema</span> : <span className="gz-nota">Tiny</span>}</td>
                      <td className="r">{n.valor != null ? formatBRL(Number(n.valor)) : "—"}</td>
                      <td>
                        <span className="gz-status" title={n.motivo ?? undefined}><i style={{ background: st.cor }} />{st.txt}</span>
                        {n.marketplace_nota && n.marketplace_nota !== "aceita" && <span className="gz-nota" style={{ marginLeft: 6, color: "#DC2626" }}>{n.marketplace_nota === "recusada" ? "Shopee recusou" : "não enviada à Shopee"}</span>}
                      </td>
                      <td className="r" onClick={(e) => e.stopPropagation()}>
                        {n.tem_xml && n.situacao !== "rejeitada" && n.situacao !== "aguardando" ? (
                          <span className="inline-flex gap-1">
                            <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} onClick={() => void abrirArquivoNota(n, "danfe")} title="Abrir a DANFE (PDF)"><FileText className="h-3.5 w-3.5" />DANFE</button>
                            <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} onClick={() => void abrirArquivoNota(n, "xml")} title="Baixar o XML"><FileDown className="h-3.5 w-3.5" />XML</button>
                          </span>
                        ) : <span className="gz-nota">—</span>}
                      </td>
                    </tr>
                    {ab && <tr><td /><td colSpan={10} style={{ background: "var(--pm-s)" }}><Detalhe nota={n} /></td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="gz-nota">
          {total} nota{total === 1 ? "" : "s"}
          {resumo?.autorizada ? ` · ${resumo.autorizada.n} autorizadas somam ${formatBRL(resumo.autorizada.valor)}` : ""}
          {resumo?.cancelada ? ` · canceladas ${formatBRL(resumo.cancelada.valor)}` : ""}
        </span>
        {paginas > 1 && (
          <nav className="gz-pager" aria-label="Páginas">
            <button type="button" disabled={pagina <= 1} onClick={() => muda({ pagina: pagina - 1 })} aria-label="Página anterior">‹</button>
            {paginasVisiveis(pagina, paginas).map((n, i) => n === null
              ? <span key={`g${i}`} style={{ color: "var(--pm-t3)", padding: "0 4px" }}>…</span>
              : <button key={n} type="button" data-on={n === pagina} onClick={() => muda({ pagina: n })}>{String(n).padStart(2, "0")}</button>)}
            <button type="button" disabled={pagina >= paginas} onClick={() => muda({ pagina: pagina + 1 })} aria-label="Próxima página">›</button>
          </nav>
        )}
      </div>
    </div>
  );
}

/** linha aberta: chave, protocolo, retorno da SEFAZ e do marketplace (nota do sistema) e os itens */
function Detalhe({ nota }: { nota: Nota }) {
  const q = useQuery({
    queryKey: ["fiscal-nota-detalhe", nota.origem, nota.id],
    queryFn: async () => {
      if (nota.origem === "sistema") {
        const { data, error } = await supabaseExternal.from("nfe_emissao").select("protocolo, c_stat, x_motivo, criado_por, tentativas, dados").eq("id", nota.id).maybeSingle();
        if (error) throw error;
        const d = (data ?? {}) as any;
        return { sis: d, itens: ((d.dados?.itens ?? []) as any[]).map((i) => ({ sku: i.sku, nome: i.nome, qtd: i.qtd, cfop: i.cfop, ncm: null, valor: i.valor })) };
      }
      const { data, error } = await supabaseExternal.from("fiscal_nfe_item").select("n, c_prod, x_prod, ncm, cfop, q_com, v_prod, v_desc").eq("chave", nota.id).order("n");
      if (error) throw error;
      return { sis: null, itens: ((data ?? []) as any[]).map((i) => ({ sku: i.c_prod, nome: i.x_prod, qtd: i.q_com, cfop: i.cfop, ncm: i.ncm, valor: Number(i.v_prod ?? 0) - Number(i.v_desc ?? 0) })) };
    },
    staleTime: 600_000,
  });
  const s = q.data?.sis; const sh = s?.dados?.shopee;
  return (
    <div className="py-1">
      <div className="grid gap-x-8 gap-y-1" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", fontSize: 13 }}>
        <div style={{ gridColumn: "1 / -1" }}><span className="gz-nota">Chave de acesso </span><span className="gz-code">{nota.chave ?? "—"}</span></div>
        <div><span className="gz-nota">Natureza </span>{nota.natureza ?? "—"}</div>
        {s && <div><span className="gz-nota">Protocolo </span>{s.protocolo ?? "—"}</div>}
        {s && <div><span className="gz-nota">Cidade </span>{s.dados?.cidade ? `${s.dados.cidade}/${s.dados.uf}` : "—"}</div>}
        {s && <div><span className="gz-nota">Emitida por </span>{s.criado_por === "automatico" ? "rotina automática" : (s.criado_por ?? "—")}{(s.tentativas ?? 1) > 1 ? ` · ${s.tentativas} envios` : ""}</div>}
        {s && <div style={{ gridColumn: "1 / -1" }}><span className="gz-nota">SEFAZ </span>{s.c_stat ? `${s.c_stat} — ` : ""}{s.x_motivo ?? "—"}</div>}
        {sh && <div style={{ gridColumn: "1 / -1" }}><span className="gz-nota">Shopee </span>{[sh.upload && `envio do XML: ${sh.upload}`, sh.status_nota && `nota: ${sh.status_nota}`, sh.envio && `coleta: ${sh.envio}`].filter(Boolean).join(" · ")}</div>}
      </div>
      {q.isLoading ? <div className="gz-nota">Carregando os itens…</div> : q.error ? <div className="gz-nota" style={{ color: "#DC2626" }}>Não foi possível ler os itens.</div> : (q.data?.itens.length ?? 0) > 0 && (
        <table className="gz-table" style={{ marginTop: 6 }}>
          <thead><tr><th>SKU</th><th>Produto</th><th>NCM</th><th className="r">Qtd</th><th>CFOP</th><th className="r">Valor</th></tr></thead>
          <tbody>
            {q.data!.itens.map((i, k) => (
              <tr key={k}><td className="gz-code">{i.sku}</td><td>{i.nome ?? "—"}</td><td>{i.ncm ? fmtNcm(i.ncm) : "—"}</td><td className="r">{Number(i.qtd)}</td><td>{i.cfop}</td><td className="r">{formatBRL(Number(i.valor ?? 0))}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
