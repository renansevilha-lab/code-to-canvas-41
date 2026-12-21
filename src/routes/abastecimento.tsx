// Abastecimento: compras, produção e reposição do Full numa conta só (docs/abastecimento.sql). A tela lê o relatório
// que o banco gera (abast_relatorio_atual) e só mostra: nada é pedido, produzido ou enviado por aqui. Os PDFs são os
// mesmos que vão por e-mail (src/components/abastecimento/abastecimentoPdf.ts).
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileDown, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { escreverEImprimir } from "@/components/producao/folhaControle";
import { usePerfil } from "@/hooks/usePerfil";
import { useFotos } from "@/components/relatorios/comum";
import { cn } from "@/lib/utils";
import { lerReaisBR } from "@/lib/numeroBR";
import {
  abastecimentoPdfHtml, dataCurta, ehDestaque, nomeConta, num, ordemClasse, passoFull, reais, rotuloUrgencia,
  type AbCurva, type AbFull, type AbMateria, type AbPayload, type AbUrgencia,
} from "@/components/abastecimento/abastecimentoPdf";

type Aba = "full" | "comprar" | "produzir" | "materia" | "contar" | "classes";
type FiltroClasse = "todas" | "principais" | "B" | "C";
const ABAS: Aba[] = ["full", "comprar", "produzir", "materia", "contar", "classes"];
const FILTROS: FiltroClasse[] = ["todas", "principais", "B", "C"];

export const Route = createFileRoute("/abastecimento")({
  validateSearch: (s: Record<string, unknown>): { aba?: Aba; classe?: FiltroClasse } => ({
    aba: ABAS.includes(s.aba as Aba) && s.aba !== "full" ? (s.aba as Aba) : undefined,
    classe: FILTROS.includes(s.classe as FiltroClasse) && s.classe !== "todas" ? (s.classe as FiltroClasse) : undefined,
  }),
  component: Abastecimento,
});

const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
type ComClasse = { curva: AbCurva; estrela?: boolean; estrategico?: boolean; queda?: boolean };
const passaClasse = (x: ComClasse, f: FiltroClasse) => f === "todas" || (f === "principais" ? ehDestaque(x) : !ehDestaque(x) && x.curva === f);
const COR_URG: Record<AbUrgencia, string> = { agora: "var(--pm-r)", semana: "var(--pm-am)", programar: "var(--pm-t3)", ok: "var(--pm-g)", sem_venda: "var(--pm-t3)" };

function Classe({ x }: { x: ComClasse }) {
  const base = { display: "inline-flex", alignItems: "center", height: 20, padding: "0 7px", borderRadius: 6, fontSize: 11.5, fontWeight: 700, whiteSpace: "nowrap" } as const;
  const curva = x.curva === "A" ? { background: "var(--pm-a)", color: "var(--pm-oa)" }
    : x.curva === "B" ? { background: "var(--pm-as)", color: "var(--pm-at)", border: "1px solid var(--pm-a)" }
    : { background: "var(--pm-gr)", color: "var(--pm-t2)", border: "1px solid var(--pm-b)" };
  return (
    <span className="inline-flex flex-wrap gap-1">
      <span style={{ ...base, ...curva }} title={`Curva ${x.curva}`}>{x.curva}</span>
      {x.estrela && <span style={{ ...base, border: "1px solid var(--pm-a)", color: "var(--pm-at)" }} title="Vendeu bem e cresceu 30% ou mais em 30 dias">Estrela</span>}
      {x.estrategico && <span style={{ ...base, border: "1px dashed var(--pm-bc)", color: "var(--pm-t)" }} title="Marcado como estratégico">Estratégico</span>}
      {x.queda && <span style={{ ...base, background: "var(--pm-ams)", color: "var(--pm-am)" }} title="Caiu 40% ou mais em 30 dias">Em queda</span>}
    </span>
  );
}

/** Foto pequena do produto; sem foto (ou se o endereço falhar) fica o quadro vazio, para as linhas não pularem. */
function Foto({ url, nome }: { url?: string; nome: string }) {
  const [falhou, setFalhou] = useState(false);
  const caixa = { width: 40, height: 40, borderRadius: 8, border: "1px solid var(--pm-b)", background: "var(--pm-gr)", flex: "none", objectFit: "cover" } as const;
  if (!url || falhou) return <span aria-hidden="true" style={{ ...caixa, display: "inline-block" }} />;
  return <img src={url} alt={nome} loading="lazy" decoding="async" referrerPolicy="no-referrer" style={caixa} onError={() => setFalhou(true)} />;
}
const Produto = ({ sku, nome, foto }: { sku: string; nome: string; foto?: string }) => (
  <div className="flex items-center gap-3" style={{ minWidth: 260 }}>
    <Foto key={foto ?? "sem"} url={foto} nome={nome} />
    <div><span className="gz-code" style={{ color: "var(--pm-t3)", marginRight: 6 }}>{sku}</span>{nome}</div>
  </div>
);
const dura = (d: number | null) => (d == null ? "—" : `${num(d)} d`);

/** Número que se edita na própria linha: clique, digite e Enter (ou saia do campo). Esc cancela. Vazio = volta ao padrão, quando permitido. */
function Editavel({ valor, texto, titulo, cor, inteiro = true, permiteVazio = false, onSalvar }: {
  valor: number | null; texto: string; titulo: string; cor?: string; inteiro?: boolean; permiteVazio?: boolean;
  onSalvar: (n: number | null) => Promise<boolean>;
}) {
  const [editando, setEditando] = useState(false);
  const [v, setV] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [cancelar, setCancelar] = useState(false);
  async function sair() {
    if (cancelar) { setCancelar(false); setEditando(false); return; }
    const t = v.trim();
    if (t === "") {
      if (permiteVazio && valor != null) { setSalvando(true); await onSalvar(null); setSalvando(false); }
      setEditando(false); return;
    }
    const n = lerReaisBR(t);
    if (!Number.isFinite(n) || n < 0 || (inteiro && !Number.isInteger(n))) { toast.error(inteiro ? "Digite um número inteiro, sem letras." : "Digite um número, por exemplo 1250 ou 1250,5."); return; }
    if (n === valor) { setEditando(false); return; }
    setSalvando(true);
    const ok = await onSalvar(n);
    setSalvando(false);
    if (ok) setEditando(false);
  }
  if (!editando) {
    return (
      <button type="button" title={titulo} onClick={() => { setV(valor == null ? "" : String(valor).replace(".", ",")); setEditando(true); }}
        style={{ border: 0, background: "none", padding: "2px 4px", margin: "-2px -4px", font: "inherit", fontWeight: "inherit", color: cor ?? "inherit", cursor: "pointer", borderBottom: "1px dashed var(--pm-bc)", borderRadius: 0 }}>
        {texto}
      </button>
    );
  }
  return (
    <input autoFocus value={v} disabled={salvando} inputMode="decimal" aria-label={titulo}
      onChange={(e) => setV(e.target.value)} onBlur={() => void sair()}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setCancelar(true); e.currentTarget.blur(); } }}
      style={{ width: 84, height: 30, padding: "0 8px", textAlign: "right", border: "1px solid var(--pm-a)", borderRadius: 6, background: "var(--pm-s)", color: "var(--pm-t)", font: "inherit" }} />
  );
}

function Abastecimento() {
  const { aba = "full", classe = "todas" } = Route.useSearch();
  const navigate = useNavigate({ from: "/abastecimento" });
  const qc = useQueryClient();
  const { perfil, temAcesso } = usePerfil();
  const admin = temAcesso("todos");
  const [busca, setBusca] = useState("");
  const [refazendo, setRefazendo] = useState(false);
  const [abertosC, setAbertosC] = useState<Record<string, boolean>>({});

  const q = useQuery({
    queryKey: ["abastecimento"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("abast_relatorio_atual");
      if (error) throw error;
      return (data ?? null) as AbPayload | null;
    },
    refetchInterval: 600_000,
    retry: false,
  });
  const p = q.data ?? null;

  async function refazer(classificar: boolean) {
    setRefazendo(true);
    const { data, error } = await supabaseExternal.rpc("abast_gerar", { p_classificar: classificar });
    setRefazendo(false);
    if (error) { toast.error(`Não foi possível refazer a conta: ${error.message}`); return; }
    qc.setQueryData(["abastecimento"], data as AbPayload);
    toast.success(classificar ? "Classificação e conta refeitas." : "Conta refeita com o estoque de agora.");
  }

  function pdf(qual: "fulfillment" | "compras") {
    if (!p) return;
    const w = window.open("", "_blank");
    if (!w) { toast.error("O navegador bloqueou a nova aba. Libere pop-ups para este site e tente de novo."); return; }
    escreverEImprimir(w, abastecimentoPdfHtml(p, qual));
  }

  async function marcarEstrategico(sku: string, valor: boolean) {
    const { error } = await supabaseExternal.from("abast_estrategico").upsert({ sku, estrategico: valor, por: perfil?.nome ?? null, em: new Date().toISOString() });
    if (error) { toast.error(error.message); return; }
    toast.success(valor ? "Marcado como estratégico." : "Tirado dos estratégicos.");
    await refazer(true);
  }

  async function gravar(fn: string, args: Record<string, unknown>, ok: string): Promise<boolean> {
    const { error } = await supabaseExternal.rpc(fn, args);
    if (error) { toast.error(error.message); return false; }
    const r = await supabaseExternal.rpc("abast_gerar", { p_classificar: false });
    if (r.error) { toast.error(`Gravado, mas não consegui refazer a conta: ${r.error.message}`); return true; }
    qc.setQueryData(["abastecimento"], r.data as AbPayload);
    toast.success(ok);
    return true;
  }
  const quem = perfil?.nome ?? null;
  const contarFabricado = (sku: string, n: number | null) => (n == null ? Promise.resolve(false) : gravar("abast_contar_fabricado", { p_sku: sku, p_qtd: n, p_por: quem }, "Contagem gravada. A conta já usa o número novo."));
  const contarInsumo = (id: number, n: number | null) => (n == null ? Promise.resolve(false) : gravar("abast_contar_insumo", { p_insumo: id, p_qtd: n, p_por: quem }, "Contagem da matéria-prima gravada."));
  const definirDias = (tipo: "produto" | "insumo", chave: string, n: number | null) =>
    n != null && (n < 1 || n > 365) ? (toast.error("Use de 1 a 365 dias."), Promise.resolve(false))
      : gravar("abast_definir_cobertura", { p_tipo: tipo, p_chave: chave, p_dias: n, p_por: quem }, n == null ? "Voltou ao padrão." : `Agora queremos ${n} dias de estoque.`);
  // função comum (não um componente novo a cada desenho, para o campo não perder o que está sendo digitado)
  const celulaDias = (tipo: "produto" | "insumo", chave: string, dias: number, proprio: boolean) => (
    <Editavel valor={dias} texto={`${dias} d`} permiteVazio cor={proprio ? "var(--pm-at)" : undefined}
      titulo={proprio ? "Dias de estoque escolhidos para este item. Apague o número para voltar ao padrão." : "Dias de estoque que queremos (padrão). Clique para mudar só neste item."}
      onSalvar={(n) => definirDias(tipo, chave, n)} />
  );

  const termo = semAcento(busca.trim());
  const bate = (sku: string, nome: string) => !termo || semAcento(`${sku} ${nome}`).includes(termo);

  const full = useMemo(() => (p?.full ?? []).filter((x) => x.cobre !== "ok" && passaClasse(x, classe) && bate(x.sku, x.produto)), [p, classe, termo]); // eslint-disable-line react-hooks/exhaustive-deps
  const contas = useMemo(() => {
    const m = new Map<string, { mk: string; empresa: string; venda: number; linhas: AbFull[] }>();
    for (const x of full) {
      const k = `${x.mk}|${x.empresa}`;
      if (!m.has(k)) m.set(k, { mk: x.mk, empresa: x.empresa, venda: p?.full_contas.find((c) => c.mk === x.mk && c.empresa === x.empresa)?.venda ?? 0, linhas: [] });
      m.get(k)!.linhas.push(x);
    }
    return [...m.values()].sort((a, b) => b.venda - a.venda).map((c) => ({ ...c, linhas: c.linhas.sort((a, b) => ordemClasse(a) - ordemClasse(b) || (b.venda_full ?? 0) - (a.venda_full ?? 0)) }));
  }, [full, p]);
  const comprar = useMemo(() => (p?.comprar ?? []).map((f) => ({ ...f, itens: f.itens.filter((i) => passaClasse(i, classe) && bate(i.sku, i.nome)) })).filter((f) => f.itens.length), [p, classe, termo]); // eslint-disable-line react-hooks/exhaustive-deps
  const produzir = useMemo(() => (p?.produzir ?? []).filter((x) => passaClasse(x, classe) && bate(x.sku, x.nome)), [p, classe, termo]); // eslint-disable-line react-hooks/exhaustive-deps
  const contar = useMemo(() => (p?.contar ?? []).filter((x) => passaClasse(x, classe) && bate(x.sku, x.nome)), [p, classe, termo]); // eslint-disable-line react-hooks/exhaustive-deps
  const materia = useMemo(() => (p?.materia ?? []).filter((m: AbMateria) => !termo || semAcento(m.nome).includes(termo)), [p, termo]);
  const produtos = useMemo(() => (p?.classes.produtos ?? []).filter((x) => passaClasse(x, classe) && bate(x.sku, x.nome)), [p, classe, termo]); // eslint-disable-line react-hooks/exhaustive-deps

  // fotos só dos produtos da aba aberta (a view tem milhares de linhas)
  const skusDaAba = useMemo(() => (
    aba === "full" ? full.map((x) => x.sku)
      : aba === "comprar" ? comprar.flatMap((f) => f.itens.map((i) => i.sku))
      : aba === "produzir" ? produzir.map((x) => x.sku)
      : aba === "materia" ? []
      : aba === "contar" ? contar.map((x) => x.sku)
      : produtos.map((x) => x.sku)
  ), [aba, full, comprar, produzir, contar, produtos]);
  const fotos = useFotos(skusDaAba);

  const nAba: Record<Aba, number> = { full: full.length, comprar: comprar.length, produzir: produzir.length, materia: materia.length, contar: contar.length, classes: produtos.length };
  const rotAba: Record<Aba, string> = { full: "Enviar ao Full", comprar: "Comprar", produzir: "Produzir", materia: "Matéria-prima", contar: "Contar", classes: "Classes" };
  const rotFiltro: Record<FiltroClasse, string> = { todas: "Todas as classes", principais: "A, Estrela e Estratégico", B: "Curva B", C: "Curva C" };
  const semFuncao = /does not exist|schema cache|PGRST202/i.test(String((q.error as { message?: string } | null)?.message ?? ""));
  const hora = p ? new Date(p.gerado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota" style={{ maxWidth: 720 }}>
          Compras, produção e reposição do Full numa conta só: o que cada Full precisa, mais o que o galpão vende, menos o que há em estoque e a caminho.
          São sugestões; nada é pedido, produzido ou enviado por esta tela.{p ? ` Conta feita em ${hora}.` : ""}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="gz-btn gz-btn--outline" onClick={() => pdf("fulfillment")} disabled={!p}><FileDown className="h-4 w-4" />PDF Fulfillment</button>
          <button type="button" className="gz-btn gz-btn--outline" onClick={() => pdf("compras")} disabled={!p}><FileDown className="h-4 w-4" />PDF Compras</button>
          <button type="button" className="gz-btn gz-btn--text" onClick={() => void refazer(false)} disabled={refazendo}>
            <RefreshCw className={cn("h-4 w-4", refazendo && "animate-spin")} /> refazer a conta
          </button>
        </div>
      </div>

      {q.isLoading ? <div className="gz-nota py-6">Carregando o abastecimento…</div>
        : semFuncao ? <div className="gz-nota py-6">Esta tela ainda está sendo ligada ao banco. Tente de novo em alguns minutos.</div>
        : q.error ? <div className="gz-nota py-6" style={{ color: "var(--pm-r)" }}>Não foi possível ler o abastecimento: {String((q.error as Error).message)}</div>
        : !p ? <div className="gz-nota py-6">Ainda não há conta feita hoje. Clique em "refazer a conta".</div>
        : (
          <>
            <div className="gz-kpis">
              <div className="gz-kpi"><span className="gz-nota">Curva A em falta ou no limite</span><b style={{ fontSize: 22, color: p.resumo.a_em_falta ? "var(--pm-r)" : undefined }}>{p.resumo.a_em_falta} de {p.resumo.curva_a}</b><span className="gz-nota">acaba antes de chegar reposição</span></div>
              <div className="gz-kpi"><span className="gz-nota">Full: curva A zerada no CD</span><b style={{ fontSize: 22, color: p.resumo.full_a_zerado ? "var(--pm-r)" : undefined }}>{num(p.resumo.full_a_zerado)}</b><span className="gz-nota">{num(p.resumo.full_unidades)} unidades prontas para enviar</span></div>
              <div className="gz-kpi"><span className="gz-nota">Fornecedores para pedir agora</span><b style={{ fontSize: 22 }}>{num(p.resumo.fornecedores_agora)}</b><span className="gz-nota">{reais(p.resumo.comprar_valor)} em pedidos sugeridos</span></div>
              <div className="gz-kpi"><span className="gz-nota">Sacos a produzir</span><b style={{ fontSize: 22 }}>{num(p.resumo.produzir_sacos)}</b><span className="gz-nota">em {p.resumo.produzir_itens} produtos fabricados</span></div>
              <div className="gz-kpi"><span className="gz-nota">Saldos para contar</span><b style={{ fontSize: 22, color: p.resumo.contar_destaque ? "var(--pm-am)" : undefined }}>{num(p.resumo.contar_destaque)}</b><span className="gz-nota">produtos principais sem saldo confiável</span></div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="gz-search" style={{ width: 340 }}>
                <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
                <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Pesquise por produto ou SKU" aria-label="Pesquisar produto" />
              </label>
              <div className="flex flex-wrap gap-2">
                {FILTROS.map((f) => (
                  <button key={f} type="button" className="gz-chip" data-on={classe === f}
                    onClick={() => navigate({ search: (s) => ({ ...s, classe: f === "todas" ? undefined : f }), replace: true, resetScroll: false })}>{rotFiltro[f]}</button>
                ))}
              </div>
            </div>

            <div className="gz-tabs" role="tablist">
              {ABAS.map((a) => (
                <button key={a} type="button" role="tab" aria-selected={aba === a} className="gz-tab" data-on={aba === a}
                  onClick={() => navigate({ search: (s) => ({ ...s, aba: a === "full" ? undefined : a }), replace: true, resetScroll: false })}>
                  <small>{rotAba[a]}</small><b>{nAba[a]}</b>
                </button>
              ))}
            </div>

            {aba === "full" && (
              <div className="flex flex-col gap-6">
                {p.envios_abertos.length > 0 && (
                  <span className="gz-nota">
                    Envios em aberto (já contam como "a caminho"): {p.envios_abertos.map((e) => `${nomeConta(e.mk, e.empresa)} ${e.numero} · ${num(e.total_unidades)} un${e.data_envio_agendada ? ` · coleta ${dataCurta(e.data_envio_agendada)}` : ""}`).join("  |  ")}
                  </span>
                )}
                {!contas.length && <div className="gz-nota py-4">Nenhum anúncio precisando de reposição com esse filtro.</div>}
                {contas.map((c) => (
                  <section key={`${c.mk}|${c.empresa}`} className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h2 className="gz-h2">{nomeConta(c.mk, c.empresa)} <span className="gz-nota" style={{ fontWeight: 400 }}>· {c.linhas.length} anúncios · {num(c.linhas.reduce((s, x) => s + (x.nao_repor ? 0 : x.sugestao), 0))} unidades para enviar</span></h2>
                      <a className="gz-link" href="/fulfillment?tab=reposicao">Montar o envio na Reposição</a>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="gz-table" style={{ minWidth: 980 }}>
                        <thead><tr><th>Produto</th><th>Classe</th><th className="r">Vende/dia</th><th className="r">No CD</th><th className="r">A caminho</th><th className="r">Dura</th><th className="r">Precisa</th><th className="r">Enviar</th><th className="r">Galpão</th><th>O que fazer</th></tr></thead>
                        <tbody>
                          {c.linhas.map((x) => (
                            <tr key={x.sku}>
                              <td><Produto sku={x.sku} nome={x.produto} foto={fotos.get(x.sku)} /></td>
                              <td><Classe x={x} /></td>
                              <td className="r">{num(x.und_dia, 1)}</td>
                              <td className="r" style={x.estoque_full === 0 ? { color: "var(--pm-r)", fontWeight: 600 } : undefined}>{num(x.estoque_full)}</td>
                              <td className="r">{num(x.em_transito + x.envio_aberto)}</td>
                              <td className="r">{dura(x.cobertura_dias)}</td>
                              <td className="r">{num(x.necessidade)}</td>
                              <td className="r" style={{ fontWeight: 700 }}>{x.nao_repor ? "—" : num(x.sugestao)}</td>
                              <td className="r" style={x.cobre === "sem_contagem" ? { color: "var(--pm-am)" } : undefined}>{x.cobre === "sem_contagem" ? "sem contagem" : num(Math.max(x.galpao, 0))}</td>
                              <td style={{ color: x.cobre === "sim" ? "var(--pm-g)" : x.cobre === "nao" ? "var(--pm-r)" : "var(--pm-am)", fontWeight: 500, minWidth: 220 }}>{passoFull(x)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ))}
              </div>
            )}

            {aba === "comprar" && (
              <div className="flex flex-col gap-6">
                {!comprar.length && <div className="gz-nota py-4">Nenhum pedido sugerido com esse filtro.</div>}
                {comprar.map((f) => {
                  const principais = f.itens.filter((i) => ehDestaque(i) || i.curva === "B");
                  const c = f.itens.filter((i) => !ehDestaque(i) && i.curva === "C");
                  const mostraC = !!abertosC[f.fornecedor] || !principais.length;
                  const linhas = mostraC ? [...principais, ...c] : principais;
                  return (
                    <section key={f.fornecedor} className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h2 className="gz-h2">
                          {f.fornecedor}{" "}
                          <span className="gz-status" style={{ marginLeft: 6 }}><i style={{ background: COR_URG[f.urgencia] }} />{rotuloUrgencia[f.urgencia]}</span>{" "}
                          <span className="gz-nota" style={{ fontWeight: 400 }}>· entrega em {f.prazo} dias · {num(f.itens.reduce((s, i) => s + i.sugestao, 0))} unidades · {reais(f.itens.reduce((s, i) => s + i.valor, 0))}</span>
                        </h2>
                        <a className="gz-link" href="/compras">Abrir Compras</a>
                      </div>
                      <span className="gz-nota">
                        {f.ordens.length
                          ? f.ordens.map((o) => `${o.situacao === "orcamento" ? "Rascunho" : "Pedido a caminho"} ${o.numero}${o.previsto ? `, previsto ${dataCurta(o.previsto)}` : ""}`).join(" · ")
                          : "Nenhum pedido aberto com este fornecedor."}
                      </span>
                      <div className="overflow-x-auto">
                        <table className="gz-table" style={{ minWidth: 900 }}>
                          <thead><tr><th>Produto</th><th>Classe</th><th className="r">Vende/dia</th><th className="r">Galpão</th><th className="r">Nos Fulls</th><th className="r">A caminho</th><th className="r">Dura</th><th className="r" title="Dias de estoque que queremos deste produto, fora o prazo de entrega">Queremos</th><th className="r">Pedir</th><th className="r">Valor</th></tr></thead>
                          <tbody>
                            {linhas.map((i) => (
                              <tr key={i.sku}>
                                <td><Produto sku={i.sku} nome={i.nome} foto={fotos.get(i.sku)} /></td>
                                <td><Classe x={i} /></td>
                                <td className="r">{num(i.venda_dia, 1)}</td>
                                <td className="r" style={i.confiavel ? undefined : { color: "var(--pm-am)" }} title={i.confiavel ? undefined : (i.saldo_motivo ?? "saldo não confiável")}>{num(i.galpao)}{i.confiavel ? "" : " ?"}</td>
                                <td className="r">{num(i.fulls)}</td>
                                <td className="r">{num(i.a_caminho)}{i.em_rascunho > 0 && <span className="gz-nota"> (+{num(i.em_rascunho)} em rascunho)</span>}</td>
                                <td className="r" style={{ color: COR_URG[i.urgencia], fontWeight: i.urgencia === "agora" ? 600 : 400 }}>{dura(i.cobertura_dias)}</td>
                                <td className="r">{celulaDias("produto", i.sku, i.queremos_dias, i.queremos_proprio)}</td>
                                <td className="r" style={{ fontWeight: 700 }}>{num(i.sugestao)}</td>
                                <td className="r">{reais(i.valor)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {c.length > 0 && principais.length > 0 && (
                        <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }} onClick={() => setAbertosC((s) => ({ ...s, [f.fornecedor]: !s[f.fornecedor] }))}>
                          {mostraC ? "Esconder" : "Mostrar"} os {c.length} produtos curva C para aproveitar o pedido ({reais(c.reduce((s, i) => s + i.valor, 0))})
                        </button>
                      )}
                    </section>
                  );
                })}
              </div>
            )}

            {aba === "produzir" && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="gz-nota">Clique no número do Galpão para digitar a contagem, e em Queremos para mudar quantos dias de estoque guardar. Produto "sem contagem": o número de sacos supõe o galpão zerado.</span>
                  <a className="gz-link" href="/producao">Abrir Produção</a>
                </div>
                {!produzir.length ? <div className="gz-nota py-4">Nada para produzir com esse filtro.</div> : (
                  <div className="overflow-x-auto">
                    <table className="gz-table" style={{ minWidth: 1040 }}>
                      <thead><tr><th>Produto</th><th>Classe</th><th className="r">Vende/dia</th><th className="r">Galpão</th><th className="r">Nos Fulls</th><th className="r">Ordem aberta</th><th className="r">Dura</th><th className="r" title="Dias de estoque que queremos deste produto, fora o prazo para produzir">Queremos</th><th className="r">Produzir</th><th>Farinha</th><th>Embalagem</th></tr></thead>
                      <tbody>
                        {produzir.map((x) => (
                          <tr key={x.sku}>
                            <td><Produto sku={x.sku} nome={x.nome} foto={fotos.get(x.sku)} /></td>
                            <td><Classe x={x} /></td>
                            <td className="r">{num(x.venda_dia, 1)}</td>
                            <td className="r">
                              <Editavel valor={x.confiavel ? x.galpao : null} texto={x.confiavel ? num(x.galpao) : "contar"} cor={x.confiavel ? undefined : "var(--pm-am)"}
                                titulo="Quantos sacos há no galpão agora. Conte com os pedidos do dia já embalados." onSalvar={(n) => contarFabricado(x.sku, n)} />
                            </td>
                            <td className="r">{num(x.fulls)}</td>
                            <td className="r">{num(x.ordem_aberta)}</td>
                            <td className="r" style={{ color: COR_URG[x.urgencia], fontWeight: x.urgencia === "agora" ? 600 : 400 }}>{dura(x.cobertura_dias)}</td>
                            <td className="r">{celulaDias("produto", x.sku, x.queremos_dias, x.queremos_proprio)}</td>
                            <td className="r" style={{ fontWeight: 700 }}>{num(x.sacos)} sacos</td>
                            <td style={x.farinha_ok ? undefined : { color: "var(--pm-r)" }}>{(x.farinha ?? "").replace("Farinha de mandioca ", "")}<div className="gz-nota">tem {num(x.farinha_saldo_kg)} kg, precisa {num(x.farinha_precisa_kg)}</div></td>
                            <td style={x.embalagem_ok ? undefined : { color: "var(--pm-r)" }}>{x.embalagem}<div className="gz-nota">saldo {num(x.embalagem_saldo)}</div></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {aba === "materia" && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="gz-nota" style={{ maxWidth: 820 }}>
                    Farinha, sacos e etiquetas. Clique no Saldo para digitar a contagem e em Queremos para escolher quantos dias guardar (padrão 30).
                    O uso por dia vem da venda dos produtos que usam cada uma.
                    {(p.materia_ordens ?? []).length > 0 && ` Pedidos de matéria-prima em aberto: ${(p.materia_ordens ?? []).map((o) => `${o.numero}${o.previsto ? `, previsto ${dataCurta(o.previsto)}` : ""}`).join(" · ")}.`}
                  </span>
                  <a className="gz-link" href="/producao?aba=entradas">Registrar entrada na Produção</a>
                </div>
                {!materia.length ? <div className="gz-nota py-4">Nenhuma matéria-prima com esse filtro.</div> : (
                  <div className="overflow-x-auto">
                    <table className="gz-table" style={{ minWidth: 940 }}>
                      <thead><tr><th>Matéria-prima</th><th className="r">Saldo</th><th className="r">Usa por dia</th><th className="r">Dura</th><th className="r" title="Dias de estoque que queremos, fora o prazo de entrega">Queremos</th><th className="r">Falta comprar</th><th>Usada em</th></tr></thead>
                      <tbody>
                        {materia.map((m) => (
                          <tr key={m.insumo_id}>
                            <td style={{ minWidth: 240 }}>{m.nome}<div className="gz-nota">{m.tipo === "farinha" ? "Farinha" : m.tipo === "embalagem" ? "Embalagem" : "Etiqueta"}</div></td>
                            <td className="r">
                              <Editavel valor={m.saldo_origem === "contagem" ? m.saldo : null} inteiro={m.unidade !== "kg"} texto={`${num(m.saldo)} ${m.unidade}`} cor={m.saldo < 0 ? "var(--pm-r)" : undefined}
                                titulo={`Quanto há agora, em ${m.unidade}`} onSalvar={(n) => contarInsumo(m.insumo_id, n)} />
                              <div className="gz-nota">{m.saldo_origem === "contagem" ? `contado${m.contado_em ? ` em ${dataCurta(m.contado_em.slice(0, 10))}` : ""}${m.contado_por ? ` por ${m.contado_por}` : ""}` : m.saldo < 0 ? "entrada sem registro" : "pelo registro, sem contagem"}</div>
                            </td>
                            <td className="r">{num(m.uso_dia, 1)} {m.unidade}</td>
                            <td className="r" style={{ color: COR_URG[m.urgencia], fontWeight: m.urgencia === "agora" ? 600 : 400 }}>{dura(m.dura_dias)}</td>
                            <td className="r">{celulaDias("insumo", String(m.insumo_id), m.queremos_dias, m.queremos_proprio)}</td>
                            <td className="r" style={{ fontWeight: 700 }}>{m.falta > 0 ? `${num(m.falta)} ${m.unidade}` : "—"}</td>
                            <td style={{ minWidth: 220 }}><span className="gz-nota">{m.produtos.length ? m.produtos.slice(0, 4).map((x) => `${x.sku} (${num(x.por_dia, 1)}/dia)`).join(" · ") + (m.produtos.length > 4 ? ` e mais ${m.produtos.length - 4}` : "") : "nenhum produto vendendo"}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <span className="gz-nota">"Falta comprar" cobre os dias que queremos mais {materia[0]?.prazo ?? 15} dias de prazo de entrega, e não desconta os pedidos de matéria-prima em aberto. A contagem daqui vale para o Abastecimento; as telas da Produção continuam mostrando o saldo pelo registro de entradas.</span>
              </div>
            )}

            {aba === "contar" && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="gz-nota">Produtos em que o sistema não confia no saldo. Enquanto não forem contados, as sugestões deles saem no escuro.</span>
                  <a className="gz-link" href="/fulfillment?tab=tarefas">Abrir uma tarefa de contagem</a>
                </div>
                {!contar.length ? <div className="gz-nota py-4">Nenhum saldo duvidoso com esse filtro.</div> : (
                  <div className="overflow-x-auto">
                    <table className="gz-table" style={{ minWidth: 820 }}>
                      <thead><tr><th>Produto</th><th>Classe</th><th className="r">Saldo no sistema</th><th className="r">Contagem</th><th>Por quê</th><th>Fila</th><th>Contar a cada</th></tr></thead>
                      <tbody>
                        {contar.map((x) => (
                          <tr key={x.sku}>
                            <td><Produto sku={x.sku} nome={x.nome} foto={fotos.get(x.sku)} /></td>
                            <td><Classe x={x} /></td>
                            <td className="r">{num(x.saldo_sistema)}</td>
                            <td className="r">
                              {x.fila === "produzir"
                                ? <Editavel valor={null} texto="contar" cor="var(--pm-am)" titulo="Quantos sacos há no galpão agora" onSalvar={(n) => contarFabricado(x.sku, n)} />
                                : <a className="gz-link" href="/estoque" title="Produto comprado: o saldo é o do Tiny e o ajuste é feito na tela de Estoque">ajustar em Estoque</a>}
                            </td>
                            <td>{x.motivo}</td>
                            <td>{x.fila === "produzir" ? "Produzir" : "Comprar"}</td>
                            <td>{x.contagem_dias} dias</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {aba === "classes" && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="gz-nota">
                    {p.classes.curvas.map((c) => `Curva ${c.curva}: ${c.n} produtos, ${num(c.pct, 1)}% da receita de 90 dias`).join(" · ")}.
                    {" "}Classificação de {new Date(p.classes.atualizado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}; refeita toda manhã.
                  </span>
                  {admin && <button type="button" className="gz-btn gz-btn--text" onClick={() => void refazer(true)} disabled={refazendo}>classificar de novo agora</button>}
                </div>
                <div className="overflow-x-auto">
                  <table className="gz-table" style={{ minWidth: 900 }}>
                    <thead><tr><th className="r">#</th><th>Produto</th><th>Classe</th><th className="r">Receita 90 d</th><th className="r">Peso</th><th className="r">30 d</th><th className="r">30 d antes</th><th>Como repõe</th>{admin && <th>Estratégico</th>}</tr></thead>
                    <tbody>
                      {produtos.map((x) => (
                        <tr key={x.sku}>
                          <td className="r" style={{ color: "var(--pm-t3)" }}>{x.posicao}</td>
                          <td><Produto sku={x.sku} nome={x.nome} foto={fotos.get(x.sku)} /></td>
                          <td><Classe x={x} /></td>
                          <td className="r">{reais(x.v90)}</td>
                          <td className="r">{num(x.pct, 1)}%</td>
                          <td className="r">{reais(x.v30)}</td>
                          <td className="r" style={{ color: "var(--pm-t3)" }}>{reais(x.v30ant)}</td>
                          <td>{x.fila === "produzir" ? "Produzir" : `Comprar${x.fornecedor ? ` · ${x.fornecedor}` : ""}`}</td>
                          {admin && (
                            <td>
                              <button type="button" className="gz-btn gz-btn--text" style={{ height: 28, padding: "0 8px" }} disabled={refazendo} onClick={() => void marcarEstrategico(x.sku, !x.estrategico)}>
                                {x.estrategico ? "tirar" : "marcar"}
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <span className="gz-nota">A lista mostra as curvas A e B e os produtos com selo. A curva C inteira aparece nas filas quando precisa de reposição.</span>
              </div>
            )}
          </>
        )}
    </div>
  );
}
