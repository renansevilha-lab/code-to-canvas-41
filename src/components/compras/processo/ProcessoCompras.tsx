// Tela principal de Compras e recebimento como processo (21/dez/2026, escolha do dono):
// Fila do que fazer (padrão) · Por fornecedor · Esteira por etapa (reserva).
// As três leem as mesmas linhas (dados.ts); só a apresentação muda.
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { confirmarSep } from "@/components/separacao/ui/dialogos";
import { Spinner } from "@/components/separacao/ui/kit";
import type { AbFornecedor } from "@/components/abastecimento/abastecimentoPdf";
import { type OrdemQuadro, diaMes, rotuloOrdem } from "../ui/defs";
import { BotaoR, Busca, cartaoR, mini, tnum } from "../ui/pecas";
import {
  ETAPAS7, GRUPOS, type GrupoId, type LinhaProc, type Papel, type Sit, dinheiroCurto, ligarNotasAoPedido, temNotaDe, useProcessoCompras,
} from "./dados";
import { MontarPedido } from "./MontarPedido";

export type VisaoProc = "fila" | "fornecedor" | "esteira";

export interface ProcessoComprasProps {
  ordens: OrdemQuadro[];
  carregando: boolean;
  erro: string | null;
  visao: VisaoProc;
  veValor: boolean;
  autor: string | null;
  sincronizando: boolean;
  onSincronizar: () => void;
  /** comoCompra = abre a tela da compra mesmo se ainda for rascunho (já tem nota do fornecedor) */
  onAbrir: (tinyId: number, comoCompra?: boolean) => void;
  onChegou: (o: OrdemQuadro) => void;
  onNovaEntrada: () => void;
  onIrNotas: (busca?: string) => void;
}

const CHAVE_PAPEL = "compras.papel";
const lerPapel = (): Papel => {
  try { const v = localStorage.getItem(CHAVE_PAPEL); return v === "comprar" || v === "receber" || v === "fechar" ? v : "tudo"; } catch { return "tudo"; }
};
const corTom = (t: LinhaProc["tom"]) => (t === "bad" ? "var(--pm-r)" : t === "warn" ? "var(--pm-am)" : "var(--pm-t2)");

function Passos({ p }: { p: Sit[] }) {
  return (
    <span role="img" aria-label={`${p.filter((x) => x === 1).length} de 7 etapas feitas`} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
      {p.map((x, i) => (
        <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
          {i > 0 && <span style={{ width: 7, height: 2, background: "var(--pm-b)" }} />}
          <span title={`${ETAPAS7[i]}: ${x === 1 ? "feito" : x === 2 ? "agora" : x === 3 ? "com problema" : "falta"}`}
            style={{
              width: 11, height: 11, borderRadius: "50%", boxSizing: "border-box",
              border: `2px solid ${x === 1 ? "var(--pm-g)" : x === 2 ? "var(--pm-a)" : x === 3 ? "var(--pm-r)" : "var(--pm-bc)"}`,
              background: x === 1 ? "var(--pm-g)" : x === 2 ? "var(--pm-as)" : x === 3 ? "var(--pm-rs)" : "transparent",
            }} />
        </span>
      ))}
    </span>
  );
}

export function ProcessoCompras(p: ProcessoComprasProps) {
  const proc = useProcessoCompras(p.ordens);
  const [papel, setPapelSt] = useState<Papel>(lerPapel);
  const [busca, setBusca] = useState("");
  const [montar, setMontar] = useState<AbFornecedor | null>(null);
  const [ligando, setLigando] = useState<string | null>(null);
  const setPapel = (v: Papel) => { setPapelSt(v); try { localStorage.setItem(CHAVE_PAPEL, v); } catch { /* sem storage */ } };

  const papelDe = (g: GrupoId) => GRUPOS.find((x) => x.id === g)!.papel;
  const q = busca.trim().toLowerCase();
  const visiveis = useMemo(() => proc.linhas.filter((l) =>
    (papel === "tudo" || papelDe(l.grupo) === papel)
    && (!q || `${l.fornecedor} ${l.rotulo} ${l.oq}`.toLowerCase().includes(q))),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [proc.linhas, papel, q]);
  const cont = (pp: Papel) => proc.linhas.filter((l) => pp === "tudo" || papelDe(l.grupo) === pp).length;

  function abrir(l: LinhaProc) {
    if (l.tipo === "ordem" && l.ordem) p.onAbrir(l.ordem.tiny_id, temNotaDe(l.ordem, proc.ligadas));
    else if (l.tipo === "sugestao" && l.forn) {
      if (/^sem fornecedor/i.test(l.fornecedor)) window.location.assign("/abastecimento?aba=comprar");
      else setMontar(l.forn);
    } else if (l.tipo === "nota") p.onIrNotas(l.notas?.[0]?.numero);
  }

  async function agir(l: LinhaProc) {
    if (l.tipo === "ordem" && l.ordem && l.grupo === "caminho" && l.acao === "Chegou") {
      if (!temNotaDe(l.ordem, proc.ligadas)) {
        const ok = await confirmarSep({
          kicker: rotuloOrdem(l.ordem), titulo: "A carga chegou sem a nota ligada?",
          resumo: "A conferência vale pela nota. Sem ela, a contagem vai ser comparada com o pedido até a nota ser ligada a esta compra.",
          okTxt: "Chegou, começar a conferência",
        });
        if (!ok) return;
      }
      p.onChegou(l.ordem);
      return;
    }
    if (l.tipo === "nota" && l.pedidoSugerido && l.notas) {
      const ped = l.pedidoSugerido;
      const ok = await confirmarSep({
        kicker: l.fornecedor, titulo: `Ligar ${l.notas.length === 1 ? "a nota" : "as notas"} ao pedido ${rotuloOrdem(ped)}?`,
        resumo: "A partir daqui a compra segue a nota: a conferência, o estoque, as contas e o custo usam o que o fornecedor faturou.",
        linhas: l.notas.map((n) => `NF ${n.numero} · ${diaMes(n.dia)}${p.veValor ? ` · ${dinheiroCurto(n.valor)}` : ""}`),
        aviso: ped.kanban_status === "orcamento" ? "O rascunho passa para A caminho, porque a nota prova que o pedido foi feito." : undefined,
        okTxt: "Ligar ao pedido",
      });
      if (!ok) return;
      setLigando(l.chave);
      const erro = await ligarNotasAoPedido(l.notas, ped, p.autor);
      setLigando(null);
      if (erro) { toast.error("Não consegui ligar a nota", { description: erro }); return; }
      toast.success("Nota ligada ao pedido", { description: "Abra a compra para aplicar a nota à conferência." });
      proc.recarregar();
      p.onAbrir(ped.tiny_id, true);
      return;
    }
    abrir(l);
  }

  const botao = (l: LinhaProc, pequeno = true) => (
    <BotaoR pequeno={pequeno} tom={l.destaque || l.tom === "bad" ? "primario" : "contorno"} disabled={ligando === l.chave}
      onClick={(e) => { e.stopPropagation(); void agir(l); }}>
      {ligando === l.chave && <Spinner size={12} />} {l.acao}
    </BotaoR>
  );
  const valor = (l: LinhaProc) => (p.veValor && l.valor
    ? <span title={l.valorDe === "nota" ? "Valor da nota" : l.valorDe === "falta" ? "Falta calculada pelo Abastecimento" : "Valor do pedido (ainda sem nota)"}>{dinheiroCurto(l.valor)}</span>
    : null);

  const topo = (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <div role="group" aria-label="Meu papel" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {([["tudo", "Tudo"], ["comprar", "Comprar"], ["receber", "Receber"], ["fechar", "Fechar"]] as Array<[Papel, string]>).map(([id, nome]) => {
          const on = papel === id;
          return (
            <button key={id} type="button" aria-pressed={on} onClick={() => setPapel(id)} className={on ? undefined : "pm-hv"}
              style={{
                border: `1px solid ${on ? "var(--pm-a)" : "var(--pm-bc)"}`, background: on ? "var(--pm-a)" : "var(--pm-s)", color: on ? "var(--pm-oa)" : "var(--pm-t)",
                borderRadius: 999, padding: "6px 13px", fontFamily: "inherit", fontSize: 13, fontWeight: 500, cursor: "pointer", ...tnum,
              }}>
              {nome} {cont(id)}
            </button>
          );
        })}
      </div>
      <Busca valor={busca} onValor={setBusca} placeholder="Fornecedor, pedido ou nota" largura={280} />
      <span style={{ flex: 1 }} />
      <BotaoR pequeno onClick={p.onSincronizar} disabled={p.sincronizando} title="Busca agora os pedidos e as notas novas do Tiny e as notas da Receita, sem esperar as rotinas automáticas">
        {p.sincronizando ? <><Spinner size={12} /> Buscando…</> : "Buscar notas e pedidos"}
      </BotaoR>
      <BotaoR pequeno onClick={p.onNovaEntrada} title="Mercadoria que chegou sem pedido: abre a compra a partir do XML da nota">Dar entrada por nota</BotaoR>
    </div>
  );

  const avisos = (
    <>
      {p.erro && <div style={{ ...cartaoR, padding: "10px 14px", color: "var(--pm-r)" }}>Não consegui ler as compras: {p.erro}</div>}
      {proc.abastErro && <div style={{ ...mini, color: "var(--pm-am)" }}>Não consegui ler a falta do Abastecimento ({proc.abastErro}). A fila mostra só pedidos e notas.</div>}
      {proc.notasErro && <div style={{ ...mini, color: "var(--pm-am)" }}>Não consegui ler as notas sem pedido ({proc.notasErro}).</div>}
    </>
  );
  const rodape = (
    <div style={{ ...mini, display: "flex", gap: 14, flexWrap: "wrap" }}>
      {proc.abastDia && <span>Falta por fornecedor: conta do Abastecimento de {diaMes(proc.abastDia)}.</span>}
      {proc.notasPequenas > 0 && (
        <button type="button" onClick={() => p.onIrNotas()} style={{ border: 0, background: "none", padding: 0, color: "var(--pm-at)", cursor: "pointer", fontFamily: "inherit", fontSize: 11.5, textDecoration: "underline" }}>
          Mais {proc.notasPequenas} {proc.notasPequenas === 1 ? "nota pequena" : "notas pequenas"} sem pedido (abaixo de R$ 500)
        </button>
      )}
      <span>Bolinhas: {ETAPAS7.join(" · ")}.</span>
    </div>
  );
  const vazio = !p.carregando && !proc.carregando && visiveis.length === 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {topo}
      {avisos}
      {(p.carregando || proc.carregando) && visiveis.length === 0 && <div style={{ ...cartaoR, padding: 24, ...mini }}><Spinner size={13} /> Carregando as compras…</div>}
      {vazio && <div style={{ ...cartaoR, padding: 24, color: "var(--pm-g)", fontWeight: 500 }}>{q ? "Nada encontrado para esta busca." : "Nada pendente neste papel."}</div>}
      {visiveis.length > 0 && (p.visao === "fila" ? <Fila linhas={visiveis} veValor={p.veValor} abrir={abrir} botao={botao} valor={valor} />
        : p.visao === "esteira" ? <Esteira linhas={visiveis} veValor={p.veValor} abrir={abrir} valor={valor} />
          : <PorFornecedor linhas={visiveis} veValor={p.veValor} abrir={abrir} />)}
      {rodape}
      <MontarPedido forn={montar} autor={p.autor} veValor={p.veValor} onFechar={() => setMontar(null)}
        onCriado={(id) => { setMontar(null); proc.recarregar(); p.onAbrir(id); }} />
      <style>{`
        .pm-ui .pc-linha{ display:grid; grid-template-columns:minmax(170px,1.2fr) minmax(220px,2.4fr) 128px 92px 178px; gap:12px; align-items:center; padding:9px 16px; border-top:1px solid var(--pm-b); cursor:pointer; }
        .pm-ui .pc-linha.sv{ grid-template-columns:minmax(170px,1.2fr) minmax(220px,2.4fr) 128px 178px; }
        .pm-ui .pc-linha:hover{ background:var(--pm-hv, var(--pm-s2)); }
        .pm-ui .pc-ac{ justify-self:end; }
        @media (max-width: 880px){
          .pm-ui .pc-linha, .pm-ui .pc-linha.sv{ grid-template-columns:1fr auto; row-gap:4px; }
          .pm-ui .pc-oq{ grid-column:1 / -1; order:3; } .pm-ui .pc-pp{ order:4; } .pm-ui .pc-ac{ order:5; }
        }
        .pm-ui .pc-cartao:hover, .pm-ui .pc-mini:hover{ border-color:var(--pm-a) !important; }
      `}</style>
    </div>
  );
}

type PropsVisao = { linhas: LinhaProc[]; veValor: boolean; abrir: (l: LinhaProc) => void };

export function Fila({ linhas, veValor, abrir, botao, valor }: PropsVisao & { botao: (l: LinhaProc) => React.ReactNode; valor: (l: LinhaProc) => React.ReactNode }) {
  return (
    <section style={{ ...cartaoR, overflow: "hidden" }}>
      {GRUPOS.map((g) => {
        const ls = linhas.filter((l) => l.grupo === g.id);
        if (!ls.length) return null;
        const soma = ls.reduce((s, l) => s + (l.valor ?? 0), 0);
        return (
          <div key={g.id}>
            <div title={g.dica} style={{ display: "flex", alignItems: "baseline", gap: 10, padding: "12px 16px 7px", background: "var(--pm-s2)", borderTop: "1px solid var(--pm-b)" }}>
              <span style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--pm-t2)" }}>{g.nome}</span>
              <span style={{ ...mini, ...tnum }}>{ls.length}{veValor && soma > 0 ? ` · ${dinheiroCurto(soma)}` : ""}</span>
            </div>
            {ls.map((l) => (
              <div key={l.chave} className={`pc-linha${veValor ? "" : " sv"}`} role="button" tabIndex={0}
                onClick={() => abrir(l)} onKeyDown={(e) => { if (e.key === "Enter") abrir(l); }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13.5, overflowWrap: "anywhere" }}>{l.fornecedor}</div>
                  <div style={mini}>{l.rotulo}</div>
                </div>
                <div className="pc-oq" style={{ color: corTom(l.tom), fontSize: 13 }}>{l.oq}</div>
                <div className="pc-pp"><Passos p={l.passos} /></div>
                {veValor && <div style={{ textAlign: "right", fontWeight: 600, ...tnum }}>{valor(l)}</div>}
                <div className="pc-ac">{botao(l)}</div>
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}

const COLUNAS5: Array<{ nome: string; grupos: GrupoId[] }> = [
  { nome: "Precisa comprar", grupos: ["precisa"] },
  { nome: "Pedido", grupos: ["enviar", "caminho"] },
  { nome: "Nota sem pedido", grupos: ["nota"] },
  { nome: "No galpão", grupos: ["galpao"] },
  { nome: "Falta fechar", grupos: ["fechar"] },
];

export function Esteira({ linhas, veValor, abrir, valor }: PropsVisao & { valor: (l: LinhaProc) => React.ReactNode }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(230px, 1fr))", gap: 12, minWidth: 1200, alignItems: "start" }}>
        {COLUNAS5.map((c) => {
          const ls = linhas.filter((l) => c.grupos.includes(l.grupo));
          const soma = ls.reduce((s, l) => s + (l.valor ?? 0), 0);
          return (
            <div key={c.nome} style={{ background: "var(--pm-s2)", borderRadius: 16, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "2px 4px" }}>
                <span style={{ fontWeight: 600 }}>{c.nome}</span>
                <span style={{ ...mini, ...tnum }}>{ls.length}{veValor && soma > 0 ? ` · ${dinheiroCurto(soma)}` : ""}</span>
              </div>
              {ls.map((l) => (
                <button key={l.chave} type="button" className="pc-cartao" onClick={() => abrir(l)}
                  style={{ ...cartaoR, borderRadius: 12, boxShadow: "none", padding: "9px 11px", display: "flex", flexDirection: "column", gap: 4, textAlign: "left", cursor: "pointer", fontFamily: "inherit", color: "var(--pm-t)" }}>
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 8, fontWeight: 600, fontSize: 13 }}>
                    <span style={{ overflowWrap: "anywhere" }}>{l.fornecedor}</span>
                    {veValor && <span style={tnum}>{valor(l)}</span>}
                  </span>
                  <span style={mini}>{l.rotulo}{l.grupo === "enviar" ? " · rascunho" : l.grupo === "caminho" ? " · enviado" : ""}</span>
                  <span style={{ fontSize: 12.5, color: corTom(l.tom) }}>{l.oq}</span>
                  <Passos p={l.passos} />
                </button>
              ))}
              {ls.length === 0 && <span style={{ ...mini, padding: "6px 4px" }}>Nada aqui.</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function PorFornecedor({ linhas, veValor, abrir }: PropsVisao) {
  const forns = useMemo(() => {
    const m = new Map<string, LinhaProc[]>();
    for (const l of linhas) m.set(l.fornecedor, [...(m.get(l.fornecedor) ?? []), l]);
    return [...m.entries()].map(([nome, ls]) => ({
      nome, ls,
      falta: ls.find((l) => l.tipo === "sugestao")?.valor ?? Math.max(0, ...ls.map((l) => l.faltaHoje ?? 0)),
      peso: ls.reduce((s, l) => s + (l.valor ?? 0), 0),
    })).sort((a, b) => b.peso - a.peso);
  }, [linhas]);
  const th: React.CSSProperties = { fontSize: 11, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--pm-t3)", textAlign: "left", fontWeight: 700, padding: "9px 10px", borderBottom: "1px solid var(--pm-b)", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { padding: "10px", borderBottom: "1px solid var(--pm-b)", verticalAlign: "top", fontSize: 12.5 };
  const mini2 = (l: LinhaProc, texto: React.ReactNode) => (
    <button key={l.chave} type="button" className="pc-mini" onClick={() => abrir(l)}
      style={{
        border: `1px solid ${l.tom === "bad" ? "var(--pm-r)" : l.tom === "warn" ? "var(--pm-am)" : "var(--pm-b)"}`,
        background: l.tom === "bad" ? "var(--pm-rs)" : l.tom === "warn" ? "var(--pm-ams)" : "var(--pm-s)",
        color: "var(--pm-t)", borderRadius: 10, padding: "5px 9px", fontFamily: "inherit", fontSize: 12.5, cursor: "pointer", textAlign: "left", lineHeight: 1.35,
      }}>{texto}</button>
  );
  const curta = (l: LinhaProc) => {
    if (l.grupo === "enviar") return "rascunho não enviado";
    if (l.grupo === "fechar") return l.oq.replace(/^Recebida em [\d/]+\. /, "").replace(/\.$/, "");
    return l.oq.split(". ")[0].replace(/\.$/, "");
  };
  return (
    <section style={{ ...cartaoR, overflow: "hidden" }}>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1040 }}>
          <thead><tr><th style={th}>Fornecedor</th>{COLUNAS5.map((c) => <th key={c.nome} style={th}>{c.nome === "Nota sem pedido" ? "Nota" : c.nome}</th>)}</tr></thead>
          <tbody>
            {forns.map((f) => (
              <tr key={f.nome}>
                <td style={{ ...td, fontWeight: 600, fontSize: 13.5 }}>{f.nome}</td>
                {COLUNAS5.map((c, i) => {
                  const ls = f.ls.filter((l) => c.grupos.includes(l.grupo));
                  const sug = ls.find((l) => l.tipo === "sugestao");
                  return (
                    <td key={c.nome} style={td}>
                      <div style={{ display: "flex", flexDirection: "column", gap: 5, alignItems: "flex-start" }}>
                        {i === 0 && !sug && f.falta > 0 && (
                          <span style={{ ...mini, ...tnum }} title="Falta de hoje pelo Abastecimento; o pedido ao lado ainda não foi enviado">
                            {veValor ? dinheiroCurto(f.falta) : "tem falta"} · veja o pedido
                          </span>
                        )}
                        {ls.map((l) => mini2(l, l.tipo === "sugestao"
                          ? <><b style={tnum}>{veValor && l.valor ? dinheiroCurto(l.valor) : "Tem falta"}</b> · {l.rotulo.split(" · ")[0]}</>
                          : <><b>{l.rotulo.split(" · ")[0]}</b>{veValor && l.valor ? <span style={tnum}> · {dinheiroCurto(l.valor)}</span> : null}<br />{curta(l)}</>))}
                        {ls.length === 0 && !(i === 0 && f.falta > 0) && <span style={{ color: "var(--pm-bc)" }}>·</span>}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
