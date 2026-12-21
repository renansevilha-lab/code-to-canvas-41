// Dentro da ordem, no visual novo (16/nov/2026): cabeçalho fixo com a linha do tempo
// (data, hora e quem em cada etapa) e um botão principal; itens em linha contando na
// unidade em que a carga chega (fardo/caixa) com bipe por código de barras; lateral
// com próximos passos, nota, observações e apontamentos e o histórico do fornecedor.
// Só apresentação: a lógica e os diálogos (nota, estoque, contas, custo) são os da rota.
import { type ReactNode, useMemo, useRef, useState } from "react";
import { ChevronLeft, MoreHorizontal } from "lucide-react";

import { formatBRL, formatNumber } from "@/lib/format";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MenuItens, Spinner } from "@/components/separacao/ui/kit";
import {
  type OrdemQuadro, type Passo, conferida, diaMes, faltaFechar, passoConcluivel, diasEntre, ehSugestao, etapaAtual, fornecedorDe, num, passosDe, rotuloOrdem,
} from "./defs";
import { Apontamentos } from "./Apontamentos";
import { BotaoR, FotoR, ParKV, Pilulas, Progresso, SeloR, Trilha, cartaoR, kicker, mini, tnum } from "./pecas";
import { imprimirOrdemCompra } from "./ordemCompraPdf";
import { folhaConferenciaHtml } from "./folhaConferenciaHtml";
import { escreverEImprimir } from "@/components/producao/folhaControle";
import { toast } from "sonner";

const dataBR = (iso: string | null | undefined) => {
  if (!iso) return null;
  const [a, m, d] = iso.slice(0, 10).split("-");
  return a && m && d ? `${d}/${m}/${a}` : null;
};

export interface ItemTela {
  id: string;
  sku: string | null;
  descricao: string | null;
  gtin: string | null;
  quantidade: number;
  qtd_recebida: number;
  conferido: boolean;
  emb_tipo: string | null;
  emb_unidades: number | null;
  qtd_nf: number | null;
  so_na_nf: boolean;
}
export interface EmbTela { emb_tipo: string | null; emb_unidades: number | null }

export interface OrdemNovaProps {
  ordem: OrdemQuadro;
  itens: ItemTela[];
  fotos: Record<string, string>;
  embalagens: Record<string, EmbTela>;
  /** ordens do quadro, para o histórico do fornecedor */
  ordens: OrdemQuadro[];
  ehAdm: boolean;
  autor: string | null;
  salvandoFim: boolean;
  onVoltar: () => void;
  onQtd: (item: ItemTela, qtd: number) => void;
  onConcluir: () => void;
  onArquivar: () => void;
  onExcluir: () => void;
  onAplicarXml: () => void;
  onNfNumero: (v: string | null) => void;
  onFeitoNoTiny: (passo: "estoque" | "contas" | "custo") => void;
  onUsarAntigo: () => void;
  /** botões-diálogo que já existem (cada um abre o seu fluxo) */
  slotEstoque: ReactNode;
  slotContas: ReactNode;
  slotCusto: ReactNode;
  /** painéis que já existem */
  slotDivergencia: ReactNode;
  slotConciliacao: ReactNode;
  /** cartão completo do item (embalagem, pallet, modelo do SKU) — o de sempre */
  renderDetalhe: (item: ItemTela) => ReactNode;
  // ---- processo único (21/dez/2026): a nota manda; sugestão, pedido, nota e recebido lado a lado ----
  /** quantidade sugerida pelo Abastecimento por SKU, quando a compra nasceu de uma sugestão */
  sugeridos?: Record<string, number>;
  /** produtos sugeridos que ficaram fora do pedido */
  sugeridosFora?: Array<{ sku: string; produto: string; sugestao: number }>;
  /** notas ligadas a esta compra (Tiny ou Receita), aplicadas ou não */
  notasLigadas?: Array<{ numero: string; valor: number; dia: string | null }>;
  materiaPrima?: boolean;
  onChegou?: () => void;
  /** abre o diálogo que aplica a nota ligada (produto e quantidade de cada linha); serve também para rever */
  onAplicarNota?: () => void;
  onEsperarSaldo?: (saldo: Array<{ id: string; falta: number }>) => void;
}

type Filtro = "faltam" | "todos" | "dif";

const alvoDe = (i: ItemTela) => (i.qtd_nf != null ? num(i.qtd_nf) : num(i.quantidade));

export function OrdemNova(p: OrdemNovaProps) {
  const { ordem, itens } = p;
  const [filtro, setFiltro] = useState<Filtro>("faltam");
  const [abertos, setAbertos] = useState<Record<string, boolean>>({});
  const [modo, setModo] = useState<"contar" | "comparar">(ordem.kanban_status === "conferencia" ? "contar" : "comparar");
  const [bipe, setBipe] = useState("");
  const [bipeMsg, setBipeMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const bipeRef = useRef<HTMLInputElement>(null);

  const ped = itens.reduce((s, i) => s + alvoDe(i), 0);
  const rec = itens.reduce((s, i) => s + num(i.qtd_recebida), 0);
  const completo = ped > 0 && itens.every((i) => num(i.qtd_recebida) === alvoDe(i));
  const pelaNf = itens.some((i) => i.qtd_nf != null);
  const jaConferida = conferida(ordem);
  const passosBase = passosDe({ ...ordem, ped, rec });
  const temSugestao = !!p.sugeridos && Object.keys(p.sugeridos).length > 0;
  const passos: Passo[] = temSugestao
    ? [{ id: "sugestao", nome: "Sugestão", nomeLongo: "Precisa comprar", estado: "ok", quando: ordem.data_pedido, quem: null, nota: null }, ...passosBase]
    : passosBase;
  const notasLig = p.notasLigadas ?? [];
  const st = ordem.kanban_status;
  // A nota manda: sem nota aplicada, a contagem compara com o pedido — e a tela avisa.
  const criadaPelaNota = ordem.tiny_id < 0 && (ordem.numero ?? "").startsWith("NF-"); // as quantidades já são as da nota
  const semNotaAplicada = !pelaNf && !criadaPelaNota && !jaConferida && (st !== "orcamento" || notasLig.length > 0);
  const notaEsperando = !pelaNf && !criadaPelaNota && notasLig.length > 0; // nota ligada e ainda não aplicada
  const passoFechar = jaConferida ? faltaFechar(ordem) : null;
  const saldo = (pelaNf || jaConferida)
    ? itens.filter((i) => !i.so_na_nf).map((i) => ({ i, falta: num(i.quantidade) - (pelaNf ? num(i.qtd_nf) : num(i.qtd_recebida)) })).filter((x) => x.falta > 0)
    : [];
  const nfTxt = notasLig.length ? notasLig.map((n) => n.numero).join(", ") : null;

  const embDe = (i: ItemTela): { un: number; tipo: string } | null => {
    const lemb = i.sku ? p.embalagens[i.sku] : undefined;
    const un = num(i.emb_unidades ?? lemb?.emb_unidades);
    const tipo = i.emb_tipo ?? lemb?.emb_tipo ?? null;
    if (un > 1 && tipo !== "unidade") return { un, tipo: tipo === "fardo" ? "fardo" : "caixa" };
    return null;
  };

  const cont = {
    faltam: itens.filter((i) => num(i.qtd_recebida) !== alvoDe(i)).length,
    todos: itens.length,
    dif: itens.filter((i) => (num(i.qtd_recebida) > 0 && num(i.qtd_recebida) !== alvoDe(i)) || i.so_na_nf || (i.qtd_nf != null && num(i.qtd_nf) !== num(i.quantidade))).length,
  };
  // Mantém na tela o item recém-contado mesmo que ele saia do filtro "Faltam".
  const [fixos, setFixos] = useState<Record<string, boolean>>({});
  const visiveis = useMemo(() => {
    const filtrados = itens.filter((i) => {
      if (filtro === "todos" || fixos[i.id]) return true;
      const r = num(i.qtd_recebida), a = alvoDe(i);
      if (filtro === "faltam") return r !== a;
      return (r > 0 && r !== a) || i.so_na_nf || (i.qtd_nf != null && num(i.qtd_nf) !== num(i.quantidade));
    });
    return filtrados;
  }, [itens, filtro, fixos]);

  const contar = (i: ItemTela, qtd: number) => { setFixos((f) => ({ ...f, [i.id]: true })); p.onQtd(i, Math.max(0, qtd)); };

  function bipar() {
    const cod = bipe.trim();
    if (!cod) return;
    const item = itens.find((i) => (i.gtin && i.gtin.trim() === cod) || (i.sku && i.sku.trim() === cod));
    setBipe("");
    if (!item) { setBipeMsg({ ok: false, t: `Código ${cod} não está nesta ordem` }); return; }
    const e = embDe(item);
    const soma = e ? e.un : 1;
    contar(item, num(item.qtd_recebida) + soma);
    setBipeMsg({ ok: true, t: `+${soma} un · ${item.descricao ?? item.sku}` });
    bipeRef.current?.focus();
  }

  // Folha de conferência em papel (07/dez/2026): abre numa aba e manda imprimir — tudo já está na tela.
  function imprimirFolha() {
    const w = window.open("", "_blank");
    if (!w) { toast.error("O navegador bloqueou a nova aba", { description: "Libere pop-ups para este site e tente de novo." }); return; }
    const html = folhaConferenciaHtml({
      ordem: rotuloOrdem(ordem),
      fornecedor: fornecedorDe(ordem),
      pedidoEm: dataBR(ordem.data_pedido),
      previsao: dataBR(ordem.data_prevista),
      nota: ordem.nf_numero ? (ordem.nf_numero.length > 12 ? ordem.nf_numero.slice(25, 34).replace(/^0+/, "") || ordem.nf_numero : ordem.nf_numero) : null,
      impressoEm: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      itens: [...itens]
        .sort((a, b) => (a.descricao ?? a.sku ?? "").localeCompare(b.descricao ?? b.sku ?? "", "pt-BR"))
        .map((i) => {
          const e = embDe(i);
          return {
            sku: i.sku, produto: i.descricao ?? i.sku ?? "Produto", gtin: i.gtin, foto: i.sku ? p.fotos[i.sku] ?? null : null,
            pedido: num(i.quantidade), nota: i.qtd_nf != null ? num(i.qtd_nf) : null,
            emb: e ? { tipo: e.tipo === "fardo" ? "fardo" as const : "caixa" as const, un: e.un } : null,
            soNaNota: i.so_na_nf,
          };
        }),
    });
    escreverEImprimir(w, html);
  }

  // ---- histórico do fornecedor (ordens já recebidas dele no quadro) ----
  const hist = useMemo(() => {
    const chave = (o: OrdemQuadro) => (o.fornecedor_id ? `id:${o.fornecedor_id}` : `n:${fornecedorDe(o).toUpperCase().slice(0, 12)}`);
    const meus = p.ordens.filter((o) => o.tiny_id !== ordem.tiny_id && chave(o) === chave(ordem) && o.kanban_status !== "excluida");
    const recebidas = meus.filter((o) => o.recebido_em && o.data_pedido && o.tiny_id > 0);
    const prazos = recebidas.map((o) => diasEntre(o.data_pedido as string, o.recebido_em as string)).filter((d) => d >= 0 && d < 200);
    const comPrev = recebidas.filter((o) => o.data_prevista);
    const noPrazo = comPrev.filter((o) => diasEntre(o.data_prevista as string, o.recebido_em as string) <= 0).length;
    return {
      n: meus.length,
      prazo: prazos.length ? Math.round(prazos.reduce((s, d) => s + d, 0) / prazos.length) : null,
      nPrazo: prazos.length,
      noPrazo, comPrev: comPrev.length,
      diverg: meus.filter((o) => o.kanban_status === "divergente" || o.divergencia_oc_nf).length,
    };
  }, [p.ordens, ordem]);

  const principal = !jaConferida
    ? (notaEsperando && p.onAplicarNota
      ? { t: "Aplicar a nota antes de conferir", on: p.onAplicarNota }
      : { t: completo ? "Concluir conferência" : rec > 0 ? "Concluir com diferença" : "Concluir conferência", on: p.onConcluir })
    : null;

  const feitoBtn = (passo: "estoque" | "contas" | "custo") => (
    <BotaoR pequeno tom="fantasma" onClick={() => p.onFeitoNoTiny(passo)} title="Marca este passo como já feito direto no Tiny, sem lançar nada">Já fiz no Tiny</BotaoR>
  );
  const linhaPasso = (nome: string, em: string | null, por: string | null) =>
    em ? <span><SeloR tom="g">feito {diaMes(em)}</SeloR>{por ? <span style={mini}> {por}</span> : null}</span> : <SeloR tom="n">pendente</SeloR>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* cabeçalho fixo */}
      <section style={{ ...cartaoR, padding: "14px 16px", position: "sticky", top: "var(--topo, 69px)", zIndex: 5 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <BotaoR pequeno onClick={p.onVoltar}><ChevronLeft size={13} /> Quadro</BotaoR>
          <div style={{ flex: 1, minWidth: 200 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{rotuloOrdem(ordem)} · {fornecedorDe(ordem)}</span>
              {ordem.tiny_id < 0 && <SeloR tom="z">{ehSugestao(ordem) ? "sugestão de compra" : "entrada por nota"}</SeloR>}
              {ordem.kanban_status === "divergente" && <SeloR tom="r">divergência</SeloR>}
              {ordem.kanban_status === "orcamento" && <SeloR tom="n">orçamento</SeloR>}
            </div>
            <div style={mini}>
              pedido {diaMes(ordem.data_pedido)}
              {ordem.data_prevista ? ` · previsto ${diaMes(ordem.data_prevista)}` : ""}
              {ordem.nf_numero ? ` · nota ${ordem.nf_numero.length > 12 ? `…${ordem.nf_numero.slice(-9)}` : ordem.nf_numero}` : ""}
              {` · ${itens.length} ${itens.length === 1 ? "produto" : "produtos"}`}
              {p.ehAdm && num(ordem.total_pedido) > 0 ? ` · ${formatBRL(num(ordem.total_pedido))}` : ""}
            </div>
          </div>
          <div style={{ minWidth: 170 }}>
            <div style={mini}>Conferido{pelaNf ? " (pela nota)" : ""}</div>
            <b style={tnum}>{formatNumber(rec)} / {formatNumber(ped)} un</b>
            <Progresso feito={rec} total={ped} cor={rec > ped ? "var(--pm-am)" : undefined} />
          </div>
          {principal && (
            <BotaoR tom="primario" onClick={principal.on} disabled={p.salvandoFim || itens.length === 0}>
              {p.salvandoFim && <Spinner size={13} />} {principal.t}
            </BotaoR>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Mais ações" className="pm-hv"
                style={{ border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", borderRadius: 999, padding: "6px 11px", cursor: "pointer", display: "inline-flex" }}>
                <MoreHorizontal size={14} />
              </button>
            </DropdownMenuTrigger>
            <MenuItens itens={[
              { t: "Folha de conferência", sub: "Para imprimir e anotar a contagem da carga à mão", onClick: imprimirFolha },
              { t: "Imprimir PDF", sub: "Ordem no modelo Bumi, para o fornecedor",
                onClick: () => void imprimirOrdemCompra(ordem.tiny_id).catch((e) => toast.error("Não deu para gerar o PDF", { description: (e as Error).message })) },
              { t: "Arquivar", sub: "Tira do quadro; nada muda no Tiny", onClick: p.onArquivar },
              ...(p.ehAdm ? [{ t: "Excluir do app", sub: "Não exclui no Tiny", onClick: p.onExcluir, perigo: true }] : []),
              { t: "Usar o visual antigo", onClick: p.onUsarAntigo },
            ]} />
          </DropdownMenu>
        </div>
        <div style={{ marginTop: 14 }}><Trilha passos={passos} detalhe podeConcluir={(x) => passoConcluivel(ordem, x)}
          onConcluir={(x) => { if (passoConcluivel(ordem, x)) p.onFeitoNoTiny(x.id); }} /></div>
      </section>

      {p.slotDivergencia}

      {semNotaAplicada && (
        <section style={{ ...cartaoR, padding: "12px 16px", borderColor: "var(--pm-am)", background: "var(--pm-ams)" }}>
          <b>{notasLig.length ? `A nota ${nfTxt} está ligada, mas ainda não foi aplicada.` : "Esta compra ainda não tem nota aplicada."}</b>{" "}
          <span style={{ color: "var(--pm-t2)" }}>
            A conferência, o estoque, as contas e o custo valem pela nota do fornecedor. Até ela ser aplicada, a contagem compara com o pedido.
          </span>
          {notaEsperando && p.onAplicarNota && (
            <div style={{ marginTop: 8 }}><BotaoR tom="primario" onClick={p.onAplicarNota}>Aplicar a nota {nfTxt}</BotaoR></div>
          )}
        </section>
      )}
      {semNotaAplicada && p.slotConciliacao}

      <div className="cp-duas" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 330px", gap: 14, alignItems: "start" }}>
        {/* itens */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
          <section style={cartaoR}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--pm-b)", flexWrap: "wrap" }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>Itens</span>
              <Pilulas<"contar" | "comparar"> valor={modo} onValor={setModo} ops={[
                { id: "comparar", nome: "Pedido × nota × recebido" }, { id: "contar", nome: "Contar a carga" },
              ]} />
              {modo === "contar" && <Pilulas<Filtro> valor={filtro} onValor={(v) => { setFiltro(v); setFixos({}); }} ops={[
                { id: "faltam", nome: `Faltam ${cont.faltam}` }, { id: "todos", nome: `Todos ${cont.todos}` }, { id: "dif", nome: `Com diferença ${cont.dif}` },
              ]} />}
              <div style={{ flex: "1 1 220px", maxWidth: 360, display: modo === "contar" ? "flex" : "none", flexDirection: "column", gap: 2 }}>
                <input ref={bipeRef} value={bipe} onChange={(e) => setBipe(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") bipar(); }}
                  placeholder="Bipe o código de barras para contar" aria-label="Bipar código de barras"
                  style={{ border: "1px solid var(--pm-bc)", borderRadius: 999, padding: "8px 14px", background: "var(--pm-s)", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 13, width: "100%" }} />
                {bipeMsg && <span style={{ fontSize: 11.5, color: bipeMsg.ok ? "var(--pm-g)" : "var(--pm-r)", paddingLeft: 14 }}>{bipeMsg.t}</span>}
              </div>
              {itens.length > 0 && (
                <BotaoR pequeno onClick={imprimirFolha} title="Folha em papel para o conferente anotar a contagem, avarias e ocorrências">Folha de conferência</BotaoR>
              )}
            </div>

            {itens.length === 0 && (
              <div style={{ padding: 24, ...mini }}>Itens ainda não sincronizados. Use “Atualizar do Tiny” no quadro.</div>
            )}
            {modo === "comparar" && itens.length > 0 && (
              <TabelaComparar itens={itens} fotos={p.fotos} sugeridos={p.sugeridos} fora={p.sugeridosFora ?? []} pelaNf={pelaNf}
                contado={jaConferida || rec > 0} embDe={embDe} />
            )}
            {modo === "contar" && itens.length > 0 && visiveis.length === 0 && (
              <div style={{ padding: 24, color: "var(--pm-g)", fontWeight: 500 }}>
                {filtro === "faltam" ? "Tudo contado. Nenhum item faltando." : "Nenhum item com diferença."}
              </div>
            )}

            {modo === "contar" && visiveis.map((i, idx) => {
              const alvo = alvoDe(i), r = num(i.qtd_recebida);
              const e = embDe(i);
              const emPacote = e ? r / e.un : r;
              const pacTxt = Number.isInteger(emPacote) ? String(emPacote) : emPacote.toFixed(2).replace(".", ",");
              const nfDifere = i.qtd_nf != null && num(i.qtd_nf) !== num(i.quantidade);
              const aberto = !!abertos[i.id];
              return (
                <div key={i.id} style={{ borderBottom: idx === visiveis.length - 1 ? undefined : "1px solid var(--pm-b)" }}>
                  <div className="cp-item" style={{ display: "grid", gridTemplateColumns: "46px minmax(200px,1.6fr) minmax(150px,.9fr) auto minmax(150px,auto)", gap: 14, alignItems: "center", padding: "12px 16px" }}>
                    <FotoR url={i.sku ? p.fotos[i.sku] : undefined} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500, overflowWrap: "anywhere" }}>{i.descricao ?? "Sem descrição"}</div>
                      <div style={mini}>
                        {i.sku ? `SKU ${i.sku}` : "sem SKU"}{i.gtin ? ` · EAN ${i.gtin}` : ""}{e ? ` · ${e.tipo} de ${e.un}` : ""}
                      </div>
                      {(i.so_na_nf || nfDifere) && (
                        <div style={{ marginTop: 2 }}>
                          <SeloR tom={i.so_na_nf ? "z" : "a"}>
                            {i.so_na_nf ? "só na nota, não está na ordem"
                              : num(i.qtd_nf) === 0 ? `não veio na nota · ordem ${formatNumber(num(i.quantidade))} un`
                                : `ordem ${formatNumber(num(i.quantidade))} · nota ${formatNumber(num(i.qtd_nf))} un`}
                          </SeloR>
                        </div>
                      )}
                    </div>
                    <div>
                      <div style={mini}>Esperado{i.qtd_nf != null ? " pela nota" : ""}</div>
                      <b style={tnum}>{formatNumber(alvo)} un</b>
                      {e && <span style={mini}> = {formatNumber(alvo / e.un, Number.isInteger(alvo / e.un) ? 0 : 1)} {e.tipo}{alvo / e.un === 1 ? "" : "s"}</span>}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                      <Contador valor={pacTxt} rotulo={e ? `${e.tipo}s contados` : "unidades contadas"}
                        onMenos={() => contar(i, r - (e ? e.un : 1))} onMais={() => contar(i, r + (e ? e.un : 1))}
                        onDigitado={(n) => contar(i, Math.round(n * (e ? e.un : 1)))} />
                      <span style={mini}>{e ? `${e.tipo}s · ${formatNumber(r)} un` : "unidades"}</span>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center" }}>
                      {r === alvo && i.conferido ? <SeloR tom="g">completo</SeloR>
                        : r > alvo ? <SeloR tom="r">+{formatNumber(r - alvo)} un</SeloR>
                          : r > 0 ? <SeloR tom="a">faltam {formatNumber(alvo - r)}</SeloR> : null}
                      {r !== alvo && <BotaoR pequeno onClick={() => contar(i, alvo)}>Veio tudo</BotaoR>}
                      <BotaoR pequeno tom="fantasma" onClick={() => setAbertos((a) => ({ ...a, [i.id]: !aberto }))}
                        title="Encaixotamento, pallet e contagem por unidade">{aberto ? "Fechar" : "Embalagem"}</BotaoR>
                    </div>
                  </div>
                  {aberto && <div style={{ padding: "0 16px 14px" }}>{p.renderDetalhe(i)}</div>}
                </div>
              );
            })}
          </section>

          {!semNotaAplicada && p.slotConciliacao}
        </div>

        {/* lateral */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
          <section style={{ ...cartaoR, padding: "14px 16px", borderColor: "var(--pm-a)", background: "var(--pm-as)" }}>
            <div style={{ ...kicker, marginBottom: 6, color: "var(--pm-at)" }}>Próximo passo</div>
            {st === "orcamento" ? (
              <div><b>Enviar o pedido ao fornecedor.</b> Ainda é um orçamento: nada foi pedido.</div>
            ) : st === "aguardando" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {pelaNf ? <div><b>Marcar a chegada.</b> A nota {nfTxt ?? ordem.nf_numero ?? ""} já está aplicada: quando a carga chegar, a conferência segue a nota.</div>
                  : notasLig.length ? <div><b>Aplicar a nota à conferência.</b> A nota {nfTxt} já chegou e está ligada a esta compra. Use o painel da nota, acima dos itens.</div>
                    : <div><b>Aguardar a nota.</b> {ordem.data_prevista ? `Entrega prevista para ${diaMes(ordem.data_prevista)}.` : "Sem previsão de entrega."} Quando a nota do fornecedor aparecer, ligue aqui: é ela que vale para conferir.</div>}
                {p.onChegou && <div><BotaoR pequeno tom={pelaNf ? "primario" : "contorno"} onClick={() => { p.onChegou?.(); setModo("contar"); }}>Chegou no galpão</BotaoR></div>}
              </div>
            ) : st === "conferencia" ? (
              <div><b>{pelaNf ? "Conferir a carga pela nota." : "Ligar a nota e conferir a carga."}</b> {formatNumber(rec)} de {formatNumber(ped)} unidades contadas. Em Contar a carga, toque em Veio tudo quando a quantidade bater.</div>
            ) : st === "divergente" ? (
              <div><b>Resolver a diferença.</b> A contagem não bateu com {pelaNf ? "a nota" : "o pedido"}. Acerte a contagem ou registre o que houve em Observações e conclua de novo.</div>
            ) : passoFechar === "estoque" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div><b>{p.materiaPrima ? "Dar entrada na Produção." : "Lançar o estoque."}</b> {p.materiaPrima ? "Matéria-prima não vai ao estoque do Tiny: vira big bag ou saldo de insumo na Produção." : "Entra o que foi contado, em unidades."}</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>{p.slotEstoque}{feitoBtn("estoque")}</div>
              </div>
            ) : passoFechar === "contas" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div><b>Lançar as contas a pagar.</b> As parcelas vêm da nota.</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>{p.slotContas}{feitoBtn("contas")}</div>
              </div>
            ) : passoFechar === "custo" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div><b>Formar o custo.</b> É o que fecha a compra. Enquanto isso, as vendas saem com o custo antigo.</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>{p.slotCusto}{feitoBtn("custo")}</div>
              </div>
            ) : (
              <div><b>Compra fechada.</b> Estoque, contas e custo feitos.</div>
            )}
          </section>

          {saldo.length > 0 && (
            <section style={{ ...cartaoR, padding: "14px 16px" }}>
              <div style={{ ...kicker, marginBottom: 6 }}>Ficou para trás</div>
              {saldo.slice(0, 6).map((x) => (
                <ParKV key={x.i.id} k={x.i.descricao ?? x.i.sku ?? "Produto"} v={`${formatNumber(x.falta)} un`} />
              ))}
              {saldo.length > 6 && <div style={mini}>e mais {saldo.length - 6}</div>}
              <div style={{ ...mini, marginTop: 8 }}>
                Estava no pedido e não veio {pelaNf ? "na nota" : "na carga"}. Depois que esta compra for concluída, a falta volta sozinha para Precisa comprar.
              </div>
              {p.onEsperarSaldo && (
                <div style={{ marginTop: 8 }}>
                  <BotaoR pequeno onClick={() => p.onEsperarSaldo?.(saldo.map((x) => ({ id: x.i.id, falta: x.falta })))}
                    title="Abre uma compra A caminho só com o que não veio, para esperar outra nota do mesmo fornecedor">Esperar outra nota</BotaoR>
                </div>
              )}
            </section>
          )}

          <section style={{ ...cartaoR, padding: "14px 16px" }}>
            <div style={{ ...kicker, marginBottom: 6 }}>Fechamento</div>
            <ParKV k={p.materiaPrima ? "Entrada na Produção" : "Estoque no Tiny"} v={linhaPasso("estoque", ordem.estoque_lancado_em, ordem.estoque_lancado_por)} />
            <ParKV k="Contas a pagar" v={linhaPasso("contas", ordem.contas_lancadas_em, ordem.contas_lancadas_por)} />
            <ParKV k="Custo do produto" v={linhaPasso("custo", ordem.custo_em, ordem.custo_por)} ultimo />
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
              {passoFechar !== "estoque" && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>{p.slotEstoque}{!ordem.estoque_lancado_em && feitoBtn("estoque")}</div>}
              {passoFechar !== "contas" && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>{p.slotContas}{!ordem.contas_lancadas_em && feitoBtn("contas")}</div>}
              {passoFechar !== "custo" && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>{p.slotCusto}{!ordem.custo_em && feitoBtn("custo")}</div>}
            </div>
          </section>

          <section style={{ ...cartaoR, padding: "14px 16px" }}>
            <div style={{ ...kicker, marginBottom: 6 }}>Nota fiscal</div>
            <NfNumero valor={ordem.nf_numero} onCommit={p.onNfNumero} />
            {ordem.nf_em && <div style={{ ...mini, marginTop: 4 }}>nota aplicada em {diaMes(ordem.nf_em)}</div>}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
              {notasLig.length > 0 && p.onAplicarNota && (
                <BotaoR pequeno tom={pelaNf ? "contorno" : "primario"} onClick={p.onAplicarNota}
                  title="Abre as linhas da nota para escolher o produto nosso e as unidades de cada uma. Aplicar de novo substitui o que valia.">
                  {pelaNf ? "Rever produtos e quantidades da nota" : `Aplicar a nota ${nfTxt}`}
                </BotaoR>
              )}
              <BotaoR pequeno onClick={p.onAplicarXml} title="Lê o arquivo XML da nota do fornecedor e aplica à compra">Aplicar nota pelo arquivo XML</BotaoR>
            </div>
          </section>

          <Apontamentos ordemTinyId={ordem.tiny_id} autor={p.autor} etapa={etapaAtual({ ...ordem, ped, rec })}
            antiga={ordem.observacao_recebimento} podeApagar={p.ehAdm} />

          <section style={{ ...cartaoR, padding: "14px 16px" }}>
            <div style={{ ...kicker, marginBottom: 6 }}>Fornecedor</div>
            {hist.n === 0 ? <span style={mini}>Primeira ordem deste fornecedor no quadro.</span> : (
              <>
                <ParKV k="Prazo real de entrega" v={hist.prazo != null ? `${hist.prazo} ${hist.prazo === 1 ? "dia" : "dias"} (${hist.nPrazo} ${hist.nPrazo === 1 ? "ordem" : "ordens"})` : "sem registro"} />
                <ParKV k="Entregas no prazo" v={hist.comPrev ? `${hist.noPrazo} de ${hist.comPrev}` : "sem previsão informada"} />
                <ParKV k="Ordens com divergência" v={`${hist.diverg} de ${hist.n}`} ultimo />
              </>
            )}
          </section>
        </div>
      </div>
      <style>{`
        @media (max-width: 1000px){ .pm-ui .cp-duas { grid-template-columns: 1fr !important; } }
        @media (max-width: 900px){ .pm-ui .cp-item { grid-template-columns: 46px 1fr !important; } }
      `}</style>
    </div>
  );
}

/** Sugerido, pedido, nota e recebido lado a lado, por produto. A referência é a NOTA. */
function TabelaComparar({ itens, fotos, sugeridos, fora, pelaNf, contado, embDe }: {
  itens: ItemTela[]; fotos: Record<string, string>; sugeridos?: Record<string, number>;
  fora: Array<{ sku: string; produto: string; sugestao: number }>;
  pelaNf: boolean; contado: boolean; embDe: (i: ItemTela) => { un: number; tipo: string } | null;
}) {
  const temSug = !!sugeridos && Object.keys(sugeridos).length > 0;
  const th: React.CSSProperties = { fontSize: 11, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--pm-t3)", fontWeight: 700, padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--pm-b)", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--pm-b)", verticalAlign: "middle", ...tnum };
  const vazio = <span style={{ color: "var(--pm-bc)" }}>·</span>;
  const ordenados = [...itens].sort((a, b) => Number(a.so_na_nf) - Number(b.so_na_nf));
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 720 }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: "left" }}>Produto</th>
            {temSug && <th style={th}>Sugerido</th>}
            <th style={th}>Pedido</th>
            <th style={{ ...th, color: "var(--pm-at)" }} title="A nota é a referência da conferência e do fechamento">Nota</th>
            <th style={th}>Recebido</th>
            <th style={{ ...th, textAlign: "left" }}>Situação</th>
          </tr>
        </thead>
        <tbody>
          {ordenados.map((i) => {
            const q = num(i.quantidade), nf = i.qtd_nf != null ? num(i.qtd_nf) : null, r = num(i.qtd_recebida);
            const alvo = nf != null ? nf : q;
            const e = embDe(i);
            const selos: ReactNode[] = [];
            if (i.so_na_nf) selos.push(<SeloR key="a" tom="z">só na nota</SeloR>);
            else if (pelaNf && nf === 0) selos.push(<SeloR key="a" tom="r">não veio na nota</SeloR>);
            else if (nf != null && nf !== q) selos.push(<SeloR key="a" tom="a">{nf > q ? `nota trouxe ${formatNumber(nf - q)} a mais que o pedido` : `${formatNumber(q - nf)} a menos que o pedido`}</SeloR>);
            if (contado && !(pelaNf && nf === 0 && r === 0)) {
              if (r === alvo) selos.push(<SeloR key="b" tom="g">contagem igual {nf != null ? "à nota" : "ao pedido"}</SeloR>);
              else if (r > alvo) selos.push(<SeloR key="b" tom="r">contou {formatNumber(r - alvo)} a mais</SeloR>);
              else if (r > 0) selos.push(<SeloR key="b" tom="a">faltam {formatNumber(alvo - r)} na contagem</SeloR>);
            }
            return (
              <tr key={i.id}>
                <td style={{ ...td, textAlign: "left" }}>
                  <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 220 }}>
                    <FotoR url={i.sku ? fotos[i.sku] : undefined} tam={38} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500, overflowWrap: "anywhere" }}>{i.descricao ?? "Sem descrição"}</div>
                      <div style={mini}>{i.sku ?? "sem SKU"}{e ? ` · ${e.tipo} de ${e.un}` : ""}</div>
                    </div>
                  </div>
                </td>
                {temSug && <td style={td}>{i.sku && sugeridos?.[i.sku] != null ? formatNumber(sugeridos[i.sku]) : vazio}</td>}
                <td style={td}>{i.so_na_nf ? vazio : formatNumber(q)}</td>
                <td style={{ ...td, background: "var(--pm-as)", fontWeight: 600 }}>
                  {nf != null ? formatNumber(nf) : vazio}
                  {nf != null && nf > 0 && e && <div style={{ ...mini, fontWeight: 400 }}>{formatNumber(nf / e.un, Number.isInteger(nf / e.un) ? 0 : 1)} {e.tipo}{nf / e.un === 1 ? "" : "s"}</div>}
                </td>
                <td style={td}>{contado ? formatNumber(r) : vazio}</td>
                <td style={{ ...td, textAlign: "left" }}><div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>{selos.length ? selos : vazio}</div></td>
              </tr>
            );
          })}
          {fora.map((x) => (
            <tr key={`fora-${x.sku}`} style={{ color: "var(--pm-t3)" }}>
              <td style={{ ...td, textAlign: "left" }}>
                <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 220 }}>
                  <FotoR url={fotos[x.sku]} tam={38} />
                  <div><div>{x.produto}</div><div style={mini}>{x.sku}</div></div>
                </div>
              </td>
              <td style={td}>{formatNumber(x.sugestao)}</td>
              <td style={td}>{vazio}</td><td style={{ ...td, background: "var(--pm-as)" }}>{vazio}</td><td style={td}>{vazio}</td>
              <td style={{ ...td, textAlign: "left" }}><SeloR tom="n">sugerido, ficou fora do pedido</SeloR></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ ...mini, padding: "8px 16px 12px" }}>Quantidades em unidades. A coluna Nota é a referência: a conferência e o fechamento seguem o que o fornecedor faturou.</div>
    </div>
  );
}

function Contador({ valor, rotulo, onMenos, onMais, onDigitado }: {
  valor: string; rotulo: string; onMenos: () => void; onMais: () => void; onDigitado: (n: number) => void;
}) {
  const [txt, setTxt] = useState<string | null>(null);
  const commit = (v: string) => {
    setTxt(null);
    const n = Number(v.replace(",", "."));
    if (Number.isFinite(n) && n >= 0) onDigitado(n);
  };
  const bt: React.CSSProperties = { border: 0, background: "transparent", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 16, fontWeight: 600, width: 36, height: 36, cursor: "pointer" };
  return (
    <div style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--pm-bc)", borderRadius: 999, overflow: "hidden", background: "var(--pm-s)" }}>
      <button type="button" className="pm-hv" style={bt} onClick={onMenos} aria-label="menos">−</button>
      <input value={txt ?? valor} aria-label={rotulo} inputMode="decimal"
        onChange={(e) => setTxt(e.target.value)} onFocus={(e) => e.target.select()}
        onBlur={(e) => { if (txt != null) commit(e.target.value); }}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        style={{ width: 68, border: 0, background: "transparent", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 14, fontWeight: 700, textAlign: "center", ...tnum }} />
      <button type="button" className="pm-hv" style={bt} onClick={onMais} aria-label="mais">+</button>
    </div>
  );
}

function NfNumero({ valor, onCommit }: { valor: string | null; onCommit: (v: string | null) => void }) {
  const [txt, setTxt] = useState<string | null>(null);
  return (
    <input value={txt ?? valor ?? ""} placeholder="Número ou chave da nota" aria-label="Número ou chave da nota"
      onChange={(e) => setTxt(e.target.value)}
      onBlur={() => { if (txt != null && txt.trim() !== (valor ?? "")) onCommit(txt.trim() || null); setTxt(null); }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      style={{ width: "100%", border: "1px solid var(--pm-bc)", borderRadius: 999, padding: "7px 13px", background: "var(--pm-s)", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 13 }} />
  );
}
