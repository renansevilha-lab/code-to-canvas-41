// Pedidos B2B: os pedidos que os lojistas montam no catálogo de atacado (catalogo.bumipet.com.br). O catálogo grava em
// catalogo_pedidos (docs/catalogo-pedidos.sql) no toque em "Enviar no WhatsApp"; aqui a equipe completa os dados, muda a
// situação e gera o PDF no layout da ordem de compra. Nada vai ao Tiny.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, FileDown, Mail, MessageCircle, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { escreverEImprimir } from "@/components/producao/folhaControle";
import { EnviarEmail } from "@/components/pedidos-b2b/EnviarEmail";
import { cidadeUf, fmtCnpjB2B, fmtWhats, pedidoVendaHtml, subtotal, type PedidoB2B, type StatusPedidoB2B } from "@/components/pedidos-b2b/pedidoVenda";
import { formatBRL } from "@/lib/format";
import { dataHoraBR } from "@/lib/fiscal";
import { cn } from "@/lib/utils";

type Aba = "todos" | StatusPedidoB2B;
const ABAS: Aba[] = ["todos", "novo", "confirmado", "enviado", "cancelado"];
const ROTULO: Record<StatusPedidoB2B, { um: string; varios: string; cor: string }> = {
  novo: { um: "Novo", varios: "Novos", cor: "#D97706" },
  confirmado: { um: "Confirmado", varios: "Confirmados", cor: "#2563EB" },
  enviado: { um: "Enviado", varios: "Enviados", cor: "#16A34A" },
  cancelado: { um: "Cancelado", varios: "Cancelados", cor: "#6B7280" },
};

export const Route = createFileRoute("/pedidos-b2b")({
  validateSearch: (s: Record<string, unknown>): { situacao?: Aba } => ({
    situacao: ABAS.includes(s.situacao as Aba) && s.situacao !== "todos" ? (s.situacao as Aba) : undefined,
  }),
  component: PedidosB2B,
});

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Abre a aba no clique (antes de qualquer await) e escreve o pedido nela. */
async function abrirPdf(p: PedidoB2B) {
  const w = window.open("", "_blank");
  if (!w) { toast.error("O navegador bloqueou a nova aba. Libere pop-ups para este site e tente de novo."); return; }
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Gerando o pedido…</title><p style="font-family:system-ui;padding:24px;color:#555">Gerando o pedido…</p>`);
  const { data } = await supabaseExternal.from("produtos").select("sku, foto_capa").in("sku", p.itens.map((i) => i.sku));
  const fotos = Object.fromEntries(((data ?? []) as { sku: string; foto_capa: string | null }[]).map((x) => [x.sku, x.foto_capa]));
  escreverEImprimir(w, pedidoVendaHtml(p, fotos, `${window.location.origin}/logos/logotipo-bumi.png`));
}

function PedidosB2B() {
  const { situacao = "todos" } = Route.useSearch();
  const navigate = useNavigate({ from: "/pedidos-b2b" });
  const [busca, setBusca] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["pedidos-b2b"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("catalogo_pedidos").select("*").order("criado_em", { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as PedidoB2B[];
    },
    refetchInterval: 120_000,
    retry: false,
  });
  const semTabela = /schema cache|does not exist|PGRST205/i.test(String((q.error as { message?: string; code?: string } | null)?.message ?? "") + String((q.error as { code?: string } | null)?.code ?? ""));
  const todos = q.data ?? [];
  const t = semAcento(busca.trim());
  const achados = useMemo(() => todos.filter((p) => !t || semAcento([p.codigo, p.nome, p.loja, p.cidade, p.uf, p.email, p.cnpj, p.whatsapp, ...p.itens.map((i) => `${i.sku} ${i.nome}`)].filter(Boolean).join(" ")).includes(t)), [todos, t]);
  const nDe = (a: Aba) => (a === "todos" ? achados.length : achados.filter((p) => p.status === a).length);
  const linhas = situacao === "todos" ? achados : achados.filter((p) => p.status === situacao);
  const somaValida = linhas.filter((p) => p.status !== "cancelado").reduce((s, p) => s + Number(p.total), 0);

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota">Pedidos que os lojistas montaram no <a className="gz-link" href="https://catalogo.bumipet.com.br" target="_blank" rel="noopener noreferrer">catálogo de atacado da Bumi</a>.</span>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}>
          <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar
        </button>
      </div>
      <label className="gz-search">
        <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Pesquise por cliente, loja, CNPJ, código ou produto" aria-label="Pesquisar pedidos" />
      </label>
      <div className="gz-tabs" role="tablist">
        {ABAS.map((a) => (
          <button key={a} type="button" role="tab" aria-selected={situacao === a} className="gz-tab" data-on={situacao === a}
            onClick={() => navigate({ search: { situacao: a === "todos" ? undefined : a }, replace: true, resetScroll: false })}>
            <small>{a === "todos" ? "Todos" : ROTULO[a].varios}</small><b>{q.isLoading ? "…" : nDe(a)}</b>
          </button>
        ))}
      </div>

      {q.isLoading ? <div className="gz-nota py-6">Carregando os pedidos…</div>
        : semTabela ? <div className="gz-nota py-6">Esta tela fica pronta hoje (17/12), depois das 22h45. Até lá os pedidos chegam pelo WhatsApp e por e-mail.</div>
        : q.error ? <div className="gz-nota py-6" style={{ color: "#DC2626" }}>Não foi possível ler os pedidos: {String((q.error as Error).message)}</div>
        : !linhas.length ? <div className="gz-nota py-6">{todos.length ? "Nenhum pedido com esse filtro." : "Nenhum pedido ainda. Quando um lojista enviar pelo catálogo, ele aparece aqui."}</div>
        : (
          <div className="overflow-x-auto">
            <table className="gz-table" style={{ minWidth: 860 }}>
              <thead><tr><th style={{ width: 28 }} /><th>Quando</th><th>Código</th><th>Cliente</th><th>Cidade</th><th className="r">Itens</th><th className="r">Total</th><th>Situação</th><th /></tr></thead>
              <tbody>
                {linhas.map((p) => {
                  const on = aberto === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr>
                        <td><button type="button" className="gz-btn gz-btn--text" style={{ padding: 4, height: 28 }} aria-expanded={on} aria-label={on ? "Fechar o pedido" : "Abrir o pedido"} onClick={() => setAberto(on ? null : p.id)}>{on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button></td>
                        <td style={{ whiteSpace: "nowrap" }}>{dataHoraBR(p.criado_em)}</td>
                        <td className="gz-code" style={{ whiteSpace: "nowrap" }}>{p.codigo}</td>
                        <td><div style={{ fontWeight: 600 }}>{p.loja || p.nome}</div><div className="gz-nota">{[p.loja ? p.nome : "loja não informada", p.cnpj ? fmtCnpjB2B(p.cnpj) : null].filter(Boolean).join(" · ")}</div></td>
                        <td>{cidadeUf(p) || <span className="gz-nota">não informada</span>}</td>
                        <td className="r">{p.itens.length}</td>
                        <td className="r" style={{ fontWeight: 600 }}>{formatBRL(Number(p.total))}</td>
                        <td><span className="gz-status"><i style={{ background: ROTULO[p.status].cor }} />{ROTULO[p.status].um}</span></td>
                        <td className="r"><button type="button" className="gz-btn gz-btn--outline" style={{ height: 30 }} onClick={() => void abrirPdf(p)}><FileDown className="h-4 w-4" />PDF</button></td>
                      </tr>
                      {on && <tr><td /><td colSpan={8} style={{ background: "var(--pm-s)" }}><Detalhe key={p.atualizado_em} p={p} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      {linhas.length > 0 && <span className="gz-nota">{linhas.length} pedido{linhas.length === 1 ? "" : "s"} · {formatBRL(somaValida)}{situacao === "todos" ? " sem os cancelados" : ""}</span>}
    </div>
  );
}

const CAMPOS = [
  ["loja", "Loja", 120], ["cidade", "Cidade", 80], ["uf", "UF", 2], ["frete", "Frete", 30], ["pagamento", "Pagamento", 200], ["previsao", "Previsão de entrega", 100],
] as const;
type Campo = (typeof CAMPOS)[number][0] | "observacoes";

function Detalhe({ p }: { p: PedidoB2B }) {
  const qc = useQueryClient();
  const inicial = (): Record<Campo, string> => ({ loja: p.loja ?? "", cidade: p.cidade ?? "", uf: p.uf ?? "", frete: p.frete ?? "", pagamento: p.pagamento ?? "", previsao: p.previsao ?? "", observacoes: p.observacoes ?? "" });
  const [f, setF] = useState(inicial);
  const [salvando, setSalvando] = useState(false);
  const [email, setEmail] = useState(false);
  const mudou = JSON.stringify(f) !== JSON.stringify(inicial());

  async function gravar(d: Record<string, string | null>, ok: string) {
    setSalvando(true);
    const { data, error } = await supabaseExternal.from("catalogo_pedidos").update(d).eq("id", p.id).select("id");
    setSalvando(false);
    if (error || !data?.length) { toast.error(error?.message ?? "Seu acesso não permite mudar pedidos."); return; }
    toast.success(ok);
    await qc.invalidateQueries({ queryKey: ["pedidos-b2b"] });
  }
  const salvar = () => {
    if (f.uf.trim() && !/^[A-Za-z]{2}$/.test(f.uf.trim())) { toast.error("UF com duas letras, por exemplo SP."); return; }
    void gravar(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, (k === "uf" ? v.toUpperCase() : v).trim() || null])), "Dados salvos. O próximo PDF já sai com eles.");
  };
  const caixa = { width: "100%", minHeight: 34, padding: "6px 10px", border: "1px solid var(--pm-bc)", borderRadius: 8, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" } as const;
  const passos: StatusPedidoB2B[] = p.status === "cancelado" ? ["novo"] : (["novo", "confirmado", "enviado", "cancelado"] as StatusPedidoB2B[]).filter((s) => s !== p.status);

  return (
    <div className="flex flex-col gap-5 py-3 pr-2">
      <div className="flex flex-wrap items-center gap-2">
        {p.whatsapp && <a className="gz-btn gz-btn--outline" href={`https://wa.me/${p.whatsapp.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer"><MessageCircle className="h-4 w-4" />{fmtWhats(p.whatsapp)}</a>}
        {p.email && <a className="gz-link" href={`mailto:${p.email}`}>{p.email}</a>}
        <button type="button" className="gz-btn gz-btn--outline" disabled={!p.email || mudou || p.status === "cancelado"} onClick={() => setEmail(true)}
          title={!p.email ? "O pedido não tem e-mail" : mudou ? "Salve os dados antes" : p.status === "cancelado" ? "Pedido cancelado" : undefined}><Mail className="h-4 w-4" />{p.email_enviado_em ? "Enviar de novo por e-mail" : "Enviar por e-mail"}</button>
        {p.email_enviado_em && <span className="gz-nota">E-mail enviado em {dataHoraBR(p.email_enviado_em)}{p.email_enviado_por ? ` por ${p.email_enviado_por}` : ""}</span>}
        {email && <EnviarEmail p={p} fechar={() => setEmail(false)} enviado={() => void qc.invalidateQueries({ queryKey: ["pedidos-b2b"] })} />}
        <span className="gz-nota">Tabela {p.tabela}{p.envios > 1 ? ` · o cliente tocou em enviar ${p.envios} vezes` : ""}{p.atualizado_por ? ` · última mudança: ${p.atualizado_por}, ${dataHoraBR(p.atualizado_em)}` : ""}</span>
      </div>
      <table className="gz-table">
        <thead><tr><th>SKU</th><th>Produto</th><th className="r">Quantidade</th><th className="r">Preço un.</th><th className="r">Total</th></tr></thead>
        <tbody>
          {p.itens.map((i) => (
            <tr key={i.sku}><td className="gz-code">{i.sku}</td><td>{i.nome}</td>
              <td className="r">{i.unidade === "fardo" ? `${i.qtd} ${Number(i.qtd) === 1 ? "fardo" : "fardos"} · ` : ""}{i.unidades} un</td>
              <td className="r">{formatBRL(Number(i.preco_un))}</td><td className="r">{formatBRL(subtotal(i))}</td></tr>
          ))}
        </tbody>
      </table>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); salvar(); }}>
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          {CAMPOS.map(([k, rot, max]) => (
            <label key={k} className="flex flex-col gap-1"><span className="gz-nota">{rot}</span>
              <input value={f[k]} maxLength={max} placeholder={k === "pagamento" || k === "previsao" ? "A combinar" : ""} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={caixa} />
            </label>
          ))}
        </div>
        <label className="flex flex-col gap-1"><span className="gz-nota">Observações (saem no PDF)</span>
          <textarea value={f.observacoes} maxLength={2000} rows={2} onChange={(e) => setF({ ...f, observacoes: e.target.value })} style={caixa} />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="gz-btn gz-btn--primary" disabled={!mudou || salvando}>Salvar dados</button>
          <span style={{ width: 1, height: 22, background: "var(--pm-b)" }} />
          <span className="gz-nota">Mudar para</span>
          {passos.map((s) => (
            <button key={s} type="button" className="gz-btn gz-btn--outline" disabled={salvando || mudou} title={mudou ? "Salve os dados antes" : undefined}
              onClick={() => void gravar({ status: s }, `Pedido ${p.codigo}: ${ROTULO[s].um.toLowerCase()}`)}><i style={{ width: 8, height: 8, borderRadius: 9, background: ROTULO[s].cor }} />{ROTULO[s].um}</button>
          ))}
        </div>
      </form>
    </div>
  );
}
