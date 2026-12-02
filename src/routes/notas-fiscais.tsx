// Notas fiscais emitidas pelo PRÓPRIO sistema (emissor nfe-emissor, tabela nfe_emissao).
// Visual "Gestão Ottz" (estrutura do Tiny): busca grande, filtros em pílula, abas por situação com contagem,
// tabela densa direto no fundo, rodapé com páginas e totais. Só leitura; XML e DANFE vêm da edge function
// (módulo "arquivo", exige o módulo financeiro). Notas emitidas pelo Tiny NÃO aparecem aqui.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useMemo, useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, RefreshCw, FileDown, FileText, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";

type Situacao = "todas" | "autorizada" | "aguardando" | "rejeitada" | "cancelada";
type Periodo = "hoje" | "7d" | "30d" | "tudo";
type Busca = { situacao?: Situacao; periodo?: Periodo; q?: string; emitente?: string; ambiente?: "1" | "2"; pagina?: number };

export const Route = createFileRoute("/notas-fiscais")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    situacao: (["todas", "autorizada", "aguardando", "rejeitada", "cancelada"] as const).includes(s.situacao as Situacao) ? (s.situacao as Situacao) : undefined,
    periodo: (["hoje", "7d", "30d", "tudo"] as const).includes(s.periodo as Periodo) ? (s.periodo as Periodo) : undefined,
    q: typeof s.q === "string" && s.q ? s.q : undefined,
    emitente: typeof s.emitente === "string" && s.emitente ? s.emitente : undefined,
    ambiente: s.ambiente === "2" ? "2" : undefined,
    pagina: Number(s.pagina) > 1 ? Number(s.pagina) : undefined,
  }),
  component: NotasFiscais,
});

type Nota = {
  id: string; emitente_id: number; operacao: string; canal: string | null; pedido_ref: string; ambiente: number; serie: number; numero: number;
  chave: string | null; estado: string; c_stat: string | null; x_motivo: string | null; protocolo: string | null; v_nf: number | null;
  xml_path: string | null; criado_por: string | null; criado_em: string; autorizada_em: string | null; tentativas: number | null; dados: any;
};
type Emitente = { id: number; apelido: string; razao_social: string; fantasia: string | null };

const POR_PAGINA = 50;
const ESTADOS: Record<Exclude<Situacao, "todas">, string[]> = {
  autorizada: ["autorizada"], aguardando: ["enviando", "incerto", "pendente"], rejeitada: ["rejeitada"], cancelada: ["cancelada"],
};
const ROTULO: Record<string, { txt: string; cor: string }> = {
  autorizada: { txt: "Autorizada", cor: "#16A34A" }, enviando: { txt: "Enviando à SEFAZ", cor: "#D97706" }, incerto: { txt: "Aguardando SEFAZ", cor: "#D97706" },
  pendente: { txt: "Pendente", cor: "#D97706" }, rejeitada: { txt: "Rejeitada", cor: "#DC2626" }, cancelada: { txt: "Cancelada", cor: "#6B7280" },
};
const LOJA: Record<string, string> = { shopee_bumi: "Shopee Bumi", svl: "Tiny SVL", ottz: "Tiny Ottz" };

function desde(p: Periodo): string | null {
  const agora = new Date();
  if (p === "tudo") return null;
  if (p === "hoje") return `${agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })}T00:00:00-03:00`;
  return new Date(agora.getTime() - (p === "7d" ? 7 : 30) * 86400_000).toISOString();
}
const dataHora = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const docShopee = (n: Nota) => n.dados?.shopee as { ok?: boolean; status_nota?: string; envio?: string; upload?: string } | undefined;

function paginasVisiveis(atual: number, total: number): (number | null)[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const s = new Set([1, total, atual - 1, atual, atual + 1].filter((n) => n >= 1 && n <= total));
  const l = [...s].sort((a, b) => a - b); const out: (number | null)[] = [];
  l.forEach((n, i) => { if (i && n - l[i - 1] > 1) out.push(null); out.push(n); });
  return out;
}

async function baixarArquivo(n: Nota, tipo: "xml" | "danfe") {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (!token) { toast.error("Entre de novo para baixar"); return; }
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/nfe-emissor?modulo=arquivo&id=${n.id}&tipo=${tipo}`, { headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY } });
  if (!r.ok) { const j = await r.json().catch(() => null); toast.error(j?.erro ?? `Não foi possível baixar (${r.status})`); return; }
  const blob = await r.blob(); const url = URL.createObjectURL(blob);
  if (tipo === "danfe") window.open(url, "_blank");
  else { const a = document.createElement("a"); a.href = url; a.download = `${n.chave ?? n.numero}.xml`; a.click(); }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function NotasFiscais() {
  const busca = Route.useSearch();
  const navigate = useNavigate({ from: "/notas-fiscais" });
  const situacao = busca.situacao ?? "todas", periodo = busca.periodo ?? "30d", ambiente = Number(busca.ambiente ?? "1"), pagina = busca.pagina ?? 1;
  const [rascunho, setRascunho] = useState(busca.q ?? "");
  const [aberta, setAberta] = useState<string | null>(null);
  const muda = (p: Partial<Busca>) => navigate({ search: (s: Busca) => ({ ...s, pagina: undefined, ...p }), replace: true, resetScroll: false });
  useEffect(() => { const t = setTimeout(() => { if ((busca.q ?? "") !== rascunho.trim()) muda({ q: rascunho.trim() || undefined }); }, 400); return () => clearTimeout(t); }, [rascunho]); // eslint-disable-line react-hooks/exhaustive-deps

  const emitentesQ = useQuery({
    queryKey: ["nfe-emitentes"],
    queryFn: async () => { const { data, error } = await supabaseExternal.from("nfe_emitente").select("id, apelido, razao_social, fantasia").order("id"); if (error) throw error; return (data ?? []) as Emitente[]; },
    staleTime: 3600_000,
  });
  const emitentes = emitentesQ.data ?? [];
  const emitenteId = busca.emitente ? emitentes.find((e) => e.apelido === busca.emitente)?.id : undefined;

  // filtros comuns (sem a situação, para as contagens das abas)
  const base = (q: any) => {
    q = q.eq("ambiente", ambiente);
    const d = desde(periodo); if (d) q = q.gte("criado_em", d);
    if (emitenteId) q = q.eq("emitente_id", emitenteId);
    const t = (busca.q ?? "").replace(/[%,()]/g, " ").trim();
    if (t) {
      const dig = t.replace(/\D/g, "");
      const ors = [`pedido_ref.ilike.%${t}%`, `dados->>cliente.ilike.%${t}%`];
      if (dig.length === 44) ors.push(`chave.eq.${dig}`);
      else if (dig && dig.length <= 9 && dig === t) ors.push(`numero.eq.${Number(dig)}`);
      q = q.or(ors.join(","));
    }
    return q;
  };
  const chaveFiltro = [ambiente, periodo, emitenteId ?? 0, busca.q ?? ""];

  const contQ = useQuery({
    queryKey: ["nfe-contagens", ...chaveFiltro],
    enabled: !busca.emitente || emitentes.length > 0,
    queryFn: async () => {
      const { data, error } = await base(supabaseExternal.from("nfe_emissao").select("estado, v_nf")).limit(5000);
      if (error) throw error;
      const c: Record<Situacao, { n: number; v: number }> = { todas: { n: 0, v: 0 }, autorizada: { n: 0, v: 0 }, aguardando: { n: 0, v: 0 }, rejeitada: { n: 0, v: 0 }, cancelada: { n: 0, v: 0 } };
      for (const r of (data ?? []) as { estado: string; v_nf: number | null }[]) {
        c.todas.n++;
        for (const k of Object.keys(ESTADOS) as (keyof typeof ESTADOS)[]) if (ESTADOS[k].includes(r.estado)) { c[k].n++; c[k].v += Number(r.v_nf ?? 0); }
      }
      return c;
    },
    refetchInterval: 60_000,
  });

  const listaQ = useQuery({
    queryKey: ["nfe-lista", situacao, pagina, ...chaveFiltro],
    enabled: !busca.emitente || emitentes.length > 0,
    queryFn: async () => {
      let q = base(supabaseExternal.from("nfe_emissao").select("*", { count: "exact" }));
      if (situacao !== "todas") q = q.in("estado", ESTADOS[situacao]);
      const { data, error, count } = await q.order("numero", { ascending: false }).order("criado_em", { ascending: false }).range((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA - 1);
      if (error) throw error;
      return { linhas: (data ?? []) as Nota[], total: count ?? 0 };
    },
    refetchInterval: 60_000,
  });
  const linhas = listaQ.data?.linhas ?? [];
  const total = listaQ.data?.total ?? 0;
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const somaPagina = useMemo(() => linhas.reduce((a, n) => a + (n.estado === "autorizada" ? Number(n.v_nf ?? 0) : 0), 0), [linhas]);
  const nomeEmit = (id: number) => { const e = emitentes.find((x) => x.id === id); return e ? (e.fantasia || e.apelido.toUpperCase()) : String(id); };
  const cont = contQ.data;

  const abas: { k: Situacao; txt: string }[] = [
    { k: "todas", txt: "Todas" }, { k: "autorizada", txt: "Autorizadas" }, { k: "aguardando", txt: "Aguardando SEFAZ" }, { k: "rejeitada", txt: "Rejeitadas" }, { k: "cancelada", txt: "Canceladas" },
  ];

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="gz-title">Notas fiscais</h1>
          <span className="gz-nota">Notas emitidas pelo sistema (série própria). As notas emitidas pelo Tiny continuam no Tiny.</span>
        </div>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => { void listaQ.refetch(); void contQ.refetch(); }} disabled={listaQ.isFetching}>
          <RefreshCw className={cn("h-4 w-4", listaQ.isFetching && "animate-spin")} /> atualizar
        </button>
      </div>

      <div className="sticky z-10 -mx-4 md:-mx-10 px-4 md:px-10 py-2" style={{ top: "var(--topo, 69px)", background: "var(--pm-bg)" }}>
        <div className="flex flex-wrap items-center gap-2">
          <label className="gz-search">
            <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
            <input value={rascunho} onChange={(e) => setRascunho(e.target.value)} placeholder="Pesquise por número, pedido, cliente ou chave" aria-label="Pesquisar notas" />
          </label>
          {(["hoje", "7d", "30d", "tudo"] as Periodo[]).map((p) => (
            <button key={p} type="button" className="gz-chip" data-on={periodo === p} onClick={() => muda({ periodo: p === "30d" ? undefined : p })}>
              {p === "hoje" ? "Hoje" : p === "7d" ? "7 dias" : p === "30d" ? "30 dias" : "Tudo"}
            </button>
          ))}
          <span style={{ width: 1, height: 22, background: "var(--pm-b)" }} />
          <button type="button" className="gz-chip" data-on={!busca.emitente} onClick={() => muda({ emitente: undefined })}>Todas as empresas</button>
          {emitentes.map((e) => (
            <button key={e.id} type="button" className="gz-chip" data-on={busca.emitente === e.apelido} onClick={() => muda({ emitente: e.apelido })}>{e.fantasia || e.apelido.toUpperCase()}</button>
          ))}
          <button type="button" className="gz-chip gz-chip--ghost" data-on={ambiente === 2} onClick={() => muda({ ambiente: ambiente === 2 ? undefined : "2" })} title="Notas de teste (homologação da SEFAZ, sem valor fiscal)">
            {ambiente === 2 ? "Vendo notas de teste" : "Ver notas de teste"}
          </button>
        </div>
      </div>

      <div className="gz-tabs" role="tablist">
        {abas.map((a) => (
          <button key={a.k} type="button" role="tab" className="gz-tab" data-on={situacao === a.k} aria-selected={situacao === a.k} onClick={() => muda({ situacao: a.k === "todas" ? undefined : a.k })}>
            <span>{a.txt}</span>
            <small style={{ color: a.k === "rejeitada" && (cont?.rejeitada.n ?? 0) > 0 ? "#DC2626" : a.k === "aguardando" && (cont?.aguardando.n ?? 0) > 0 ? "#D97706" : undefined }}>{cont ? cont[a.k].n : "…"}</small>
          </button>
        ))}
      </div>

      {listaQ.error ? (
        <div className="gz-nota" style={{ color: "#DC2626" }}>Não foi possível ler as notas: {String((listaQ.error as Error).message)}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead>
              <tr>
                <th style={{ width: 28 }} />
                <th>Número</th><th>Emissão</th><th>Cliente</th><th>UF</th><th>Pedido</th><th>Loja</th><th>Empresa</th><th className="r">Valor</th><th>Situação</th><th>Marketplace</th><th className="r">Arquivos</th>
              </tr>
            </thead>
            <tbody>
              {listaQ.isLoading && <tr><td colSpan={12} className="gz-nota">Carregando…</td></tr>}
              {!listaQ.isLoading && !linhas.length && <tr><td colSpan={12} className="gz-nota">Nenhuma nota com esses filtros.</td></tr>}
              {linhas.map((n) => {
                const st = ROTULO[n.estado] ?? { txt: n.estado, cor: "#6B7280" };
                const sh = docShopee(n);
                const ab = aberta === n.id;
                return (
                  <Fragment key={n.id}>
                    <tr onClick={() => setAberta(ab ? null : n.id)} style={{ cursor: "pointer" }}>
                      <td>{ab ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" style={{ color: "var(--pm-t3)" }} />}</td>
                      <td style={{ fontWeight: 600 }}>{String(n.numero).padStart(6, "0")}<span className="gz-nota"> /{n.serie}</span></td>
                      <td>{dataHora(n.autorizada_em ?? n.criado_em)}</td>
                      <td style={{ maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n.dados?.cliente ?? "—"}</td>
                      <td>{n.dados?.uf ?? "—"}</td>
                      <td className="gz-code" style={{ fontSize: 13 }}>{n.pedido_ref}</td>
                      <td>{LOJA[n.canal ?? ""] ?? n.dados?.loja ?? n.canal ?? "—"}</td>
                      <td>{nomeEmit(n.emitente_id)}</td>
                      <td className="r">{n.v_nf != null ? formatBRL(Number(n.v_nf)) : "—"}</td>
                      <td><span className="gz-status" title={n.x_motivo ?? undefined}><i style={{ background: st.cor }} />{st.txt}</span></td>
                      <td>
                        {n.estado !== "autorizada" ? <span className="gz-nota">—</span>
                          : !sh ? <span className="gz-nota">{n.canal === "shopee_bumi" ? "não enviada" : "—"}</span>
                          : <span className="gz-status" title={[sh.upload, sh.status_nota, sh.envio].filter(Boolean).join(" · ")}><i style={{ background: sh.ok ? "#16A34A" : "#DC2626" }} />{sh.ok ? "Nota aceita" : "Recusada"}</span>}
                      </td>
                      <td className="r" onClick={(e) => e.stopPropagation()}>
                        {n.estado === "autorizada" && n.xml_path ? (
                          <span className="inline-flex gap-1">
                            <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} onClick={() => void baixarArquivo(n, "danfe")} title="Abrir a DANFE (PDF)"><FileText className="h-3.5 w-3.5" />DANFE</button>
                            <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} onClick={() => void baixarArquivo(n, "xml")} title="Baixar o XML"><FileDown className="h-3.5 w-3.5" />XML</button>
                          </span>
                        ) : <span className="gz-nota">—</span>}
                      </td>
                    </tr>
                    {ab && (
                      <tr>
                        <td />
                        <td colSpan={11} style={{ background: "var(--pm-s)" }}>
                          <div className="grid gap-x-8 gap-y-1 py-1" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", fontSize: 13 }}>
                            <div><span className="gz-nota">Chave de acesso </span><span className="gz-code">{n.chave ?? "—"}</span></div>
                            <div><span className="gz-nota">Protocolo </span>{n.protocolo ?? "—"}</div>
                            <div><span className="gz-nota">Natureza </span>{n.dados?.natureza ?? "Venda"}</div>
                            <div><span className="gz-nota">Cidade </span>{n.dados?.cidade ? `${n.dados.cidade}/${n.dados.uf}` : "—"}</div>
                            <div><span className="gz-nota">Pedido no Tiny </span>{n.dados?.numero_tiny ?? n.dados?.tiny_pedido_id ?? "—"}</div>
                            <div><span className="gz-nota">Emitida por </span>{n.criado_por === "automatico" ? "rotina automática" : n.criado_por ?? "—"}{(n.tentativas ?? 1) > 1 ? ` · ${n.tentativas} envios` : ""}</div>
                            <div style={{ gridColumn: "1 / -1" }}><span className="gz-nota">SEFAZ </span>{n.c_stat ? `${n.c_stat} — ` : ""}{n.x_motivo ?? "—"}</div>
                            {sh && <div style={{ gridColumn: "1 / -1" }}><span className="gz-nota">Shopee </span>{[sh.upload && `envio do XML: ${sh.upload}`, sh.status_nota && `nota: ${sh.status_nota}`, sh.envio && `coleta: ${sh.envio}`].filter(Boolean).join(" · ")}</div>}
                          </div>
                          {Array.isArray(n.dados?.itens) && n.dados.itens.length > 0 && (
                            <table className="gz-table" style={{ marginTop: 6 }}>
                              <thead><tr><th>SKU</th><th>Produto</th><th className="r">Qtd</th><th>CFOP</th><th className="r">Valor</th></tr></thead>
                              <tbody>
                                {n.dados.itens.map((i: any, k: number) => (
                                  <tr key={k}><td className="gz-code">{i.sku}</td><td>{i.nome ?? "—"}</td><td className="r">{i.qtd}</td><td>{i.cfop}</td><td className="r">{formatBRL(Number(i.valor ?? 0))}</td></tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="gz-nota">
          {total} nota{total === 1 ? "" : "s"}{situacao === "todas" || situacao === "autorizada" ? ` · autorizadas nesta página: ${formatBRL(somaPagina)}` : ""}
          {cont && cont.autorizada.n > 0 ? ` · total autorizado no filtro: ${formatBRL(cont.autorizada.v)}` : ""}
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
