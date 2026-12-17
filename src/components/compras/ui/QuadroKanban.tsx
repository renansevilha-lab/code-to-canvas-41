// Quadro de Compras no visual novo em colunas, estilo Trello (16/dez/2026, pedido do dono):
// Orçamento → Aguardando → Conferência → Divergência → Recebida → Concluída, etiquetas
// coloridas no cartão, filtro por etiqueta e arrastar entre colunas. Clicar no cartão
// abre o cartão expandido (CartaoOrdem) com a linha do tempo, os produtos, os botões e a
// discussão (compras_apontamentos). Só apresentação: quem grava é a rota.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, CheckCircle2, Clock, ExternalLink, MessageSquare, Truck, X } from "lucide-react";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL, formatNumber } from "@/lib/format";
import { Spinner } from "@/components/separacao/ui/kit";
import {
  type ColunaId, type OrdemQuadro, type PassoFechar, COLUNAS, ETIQUETAS_FILTRO, colunaDe, diaHora, diaMes,
  etapaAtual, etiquetasDe, faltaTexto, fornecedorDe, nfCurta, hojeBRT, num, passoConcluivel, passosDe, passosEmAberto, proximoPasso, rotuloOrdem,
} from "./defs";
import { Apontamentos } from "./Apontamentos";
import { BotaoR, EtiquetaR, ParKV, Progresso, Trilha, cartaoR, kicker, mini, tnum } from "./pecas";

export interface QuadroKanbanProps {
  ordens: OrdemQuadro[];
  busca: string;
  ehAdm: boolean;
  autor: string | null;
  onAbrir: (tinyId: number) => void;
  onChegou: (o: OrdemQuadro) => void;
  onFeitoNoTiny: (o: OrdemQuadro, passo: PassoFechar) => void;
  onMover: (o: OrdemQuadro, coluna: ColunaId) => void;
  onArquivar: (o: OrdemQuadro) => void;
}

const PAGINA_FECHADAS = 30;
const NOME_PASSO: Record<PassoFechar, string> = { estoque: "estoque", contas: "contas a pagar", custo: "custo" };

export function QuadroKanban(p: QuadroKanbanProps) {
  const [filtros, setFiltros] = useState<string[]>([]);
  const [dragId, setDragId] = useState<number | null>(null);
  const [sobre, setSobre] = useState<ColunaId | null>(null);
  const [verFechadas, setVerFechadas] = useState(PAGINA_FECHADAS);
  const [abertoId, setAbertoId] = useState<number | null>(null);
  const hoje = hojeBRT();

  const cartoes = useMemo(() => p.ordens.map((o) => {
    const coluna = colunaDe(o);
    return { o, coluna, etq: etiquetasDe(o, coluna, hoje) };
  }), [p.ordens, hoje]);

  const contagem = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of cartoes) for (const id of new Set(c.etq.map((e) => e.id))) m[id] = (m[id] ?? 0) + 1;
    return m;
  }, [cartoes]);

  const termo = p.busca.trim().toLowerCase();
  const visiveis = cartoes.filter((c) => {
    if (filtros.length > 0 && !c.etq.some((e) => filtros.includes(e.id))) return false;
    if (!termo) return true;
    return `${rotuloOrdem(c.o)} ${c.o.numero ?? ""} ${fornecedorDe(c.o)} ${c.o.nf_numero ?? ""}`.toLowerCase().includes(termo);
  });

  const aberto = abertoId === null ? null : cartoes.find((c) => c.o.tiny_id === abertoId) ?? null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* filtro por etiqueta */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        {ETIQUETAS_FILTRO.map((f) => {
          const on = filtros.includes(f.id);
          return (
            <button key={f.id} type="button" className="pm-hv"
              onClick={() => setFiltros((x) => (on ? x.filter((y) => y !== f.id) : [...x, f.id]))}
              style={{
                fontSize: 11.5, fontWeight: 500, padding: "3px 9px", borderRadius: 999, cursor: "pointer", fontFamily: "inherit",
                display: "inline-flex", alignItems: "center", gap: 6,
                ...(on ? { background: "var(--pm-t)", color: "var(--pm-s)", border: "1px solid var(--pm-t)" } : { background: "transparent", color: "var(--pm-t2)", border: "1px solid var(--pm-bc)" }),
              }}>
              <span style={{ width: 6, height: 6, borderRadius: 6, background: f.cor }} />
              {f.nome} <span style={{ opacity: 0.7, ...tnum }}>{contagem[f.id] ?? 0}</span>
            </button>
          );
        })}
        {filtros.length > 0 && <BotaoR pequeno tom="fantasma" onClick={() => setFiltros([])}><X size={12} /> limpar</BotaoR>}
      </div>

      {/* colunas */}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${COLUNAS.length}, minmax(220px, 1fr))`, gap: 8, overflowX: "auto", paddingBottom: 6, alignItems: "start" }}>
        {COLUNAS.map((col) => {
          let lista = visiveis.filter((c) => c.coluna === col.id);
          const total = lista.length;
          if (col.id === "fechada") {
            lista = [...lista]
              .sort((a, b) => (b.o.recebido_em ?? b.o.data_pedido ?? "").localeCompare(a.o.recebido_em ?? a.o.data_pedido ?? ""))
              .slice(0, verFechadas);
          } else if (col.id === "aguardando") {
            lista = [...lista].sort((a, b) => (a.o.data_prevista ?? "9999").localeCompare(b.o.data_prevista ?? "9999"));
          }
          const over = dragId !== null && sobre === col.id;
          return (
            <div key={col.id}
              onDragOver={(e) => { e.preventDefault(); if (sobre !== col.id) setSobre(col.id); }}
              onDragLeave={() => { if (sobre === col.id) setSobre(null); }}
              onDrop={(e) => {
                e.preventDefault();
                setSobre(null);
                const id = Number(e.dataTransfer.getData("text/plain") || dragId);
                const c = cartoes.find((x) => x.o.tiny_id === id);
                if (c && c.coluna !== col.id) p.onMover(c.o, col.id);
              }}
              style={{
                background: "var(--pm-s2)", borderRadius: 12, padding: 6, display: "flex", flexDirection: "column", gap: 6, minHeight: 160,
                outline: over ? "2px dashed var(--pm-a)" : undefined,
              }}>
              <div title={col.dica} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 4px 2px" }}>
                <span style={{ width: 8, height: 8, borderRadius: 8, background: col.cor, flexShrink: 0 }} />
                <span style={{ fontWeight: 600, fontSize: 12.5 }}>{col.nome}</span>
                <span style={{ ...mini, fontWeight: 600, ...tnum }}>{total}</span>
              </div>
              {total === 0 && (
                <div style={{ ...mini, textAlign: "center", padding: "12px 8px" }}>
                  {col.id === "fechada" ? "Arraste aqui o que já foi fechado" : "Nenhuma ordem"}
                </div>
              )}
              {lista.map(({ o, etq }) => (
                <CartaoMini key={o.tiny_id} o={o} etq={etq} coluna={col.id} ehAdm={p.ehAdm}
                  arrastando={dragId === o.tiny_id}
                  onDragStart={(ev) => { ev.dataTransfer.setData("text/plain", String(o.tiny_id)); ev.dataTransfer.effectAllowed = "move"; setDragId(o.tiny_id); }}
                  onDragEnd={() => { setDragId(null); setSobre(null); }}
                  onClick={() => { if (dragId === null) setAbertoId(o.tiny_id); }} />
              ))}
              {col.id === "fechada" && total > lista.length && (
                <BotaoR pequeno tom="fantasma" onClick={() => setVerFechadas((n) => n + PAGINA_FECHADAS)}>
                  Mostrar mais ({total - lista.length})
                </BotaoR>
              )}
            </div>
          );
        })}
      </div>

      {aberto && (
        <CartaoOrdem o={aberto.o} coluna={aberto.coluna} etq={aberto.etq} ehAdm={p.ehAdm} autor={p.autor}
          onFechar={() => setAbertoId(null)}
          onAbrir={() => { setAbertoId(null); p.onAbrir(aberto.o.tiny_id); }}
          onChegou={() => p.onChegou(aberto.o)}
          onFeitoNoTiny={(x) => p.onFeitoNoTiny(aberto.o, x)}
          onMover={(c) => p.onMover(aberto.o, c)}
          onArquivar={() => { setAbertoId(null); p.onArquivar(aberto.o); }} />
      )}
    </div>
  );
}

function CartaoMini({ o, etq, coluna, ehAdm, arrastando, onDragStart, onDragEnd, onClick }: {
  o: OrdemQuadro; etq: ReturnType<typeof etiquetasDe>; coluna: ColunaId; ehAdm: boolean; arrastando: boolean;
  onDragStart: (e: React.DragEvent) => void; onDragEnd: () => void; onClick: () => void;
}) {
  const ped = num(o.ped) || num(o.itens_qtd), rec = num(o.rec);
  const alertas = etq.filter((e) => e.nivel === "alerta");
  const falta = faltaTexto(etq);
  const app = etq.find((e) => e.id === "app");
  const nf = nfCurta(o.nf_numero);
  const contando = o.kanban_status === "conferencia" || o.kanban_status === "divergente";
  return (
    <div draggable onDragStart={onDragStart} onDragEnd={onDragEnd} onClick={onClick}
      role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onClick(); }}
      className="pm-linha-hv"
      style={{
        background: "var(--pm-s)", borderRadius: 8, padding: "8px 10px",
        boxShadow: "0 1px 1px rgba(9,30,66,.15)", cursor: "grab", display: "flex", flexDirection: "column", gap: 4,
        opacity: arrastando ? 0.4 : 1,
      }}>
      {alertas.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {alertas.map((e, i) => <EtiquetaR key={`${e.id}-${i}`} {...e} />)}
        </div>
      )}
      <div style={{ fontWeight: 600, fontSize: 12.5, lineHeight: 1.3, overflowWrap: "anywhere" }}>{fornecedorDe(o)}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, ...mini, ...tnum }}>
        <span title={app?.dica} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {rotuloOrdem(o)}{nf ? ` · NF ${nf}` : ""}{app ? ` · ${app.txt.toLowerCase()}` : ""}
        </span>
        <span style={{ flex: 1 }} />
        {num(o.apont_n) > 0 && (
          <span title={o.apont_ultimo ?? undefined} style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
            <MessageSquare size={11} />{num(o.apont_n)}
          </span>
        )}
        {o.kanban_status === "concluida" && o.recebido_em ? (
          <span style={{ flexShrink: 0 }}>{diaMes(o.recebido_em)}</span>
        ) : o.data_prevista ? (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 2, flexShrink: 0 }}><Clock size={11} />{diaMes(o.data_prevista)}</span>
        ) : null}
      </div>
      {falta && coluna === "concluida" && <div style={{ fontSize: 11, color: "var(--pm-am)" }}>Falta: {falta}</div>}
      {coluna !== "fechada" && coluna !== "concluida" && (
        <div style={{ display: "flex", justifyContent: "space-between", ...mini, ...tnum }}>
          <span>{contando ? `${formatNumber(rec)} / ${formatNumber(ped)} un` : `${formatNumber(ped)} un`}</span>
          {ehAdm && num(o.total_pedido) > 0 && <span>{formatBRL(num(o.total_pedido))}</span>}
        </div>
      )}
      {contando && ped > 0 && (
        <div style={{ height: 3, borderRadius: 3, background: "var(--pm-b)", overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${Math.min(100, (rec / ped) * 100)}%`, background: "var(--pm-t3)" }} />
        </div>
      )}
    </div>
  );
}

interface ItemCartao { id: string; sku: string | null; descricao: string | null; quantidade: number; qtd_nf: number | null; qtd_recebida: number; so_na_nf: boolean | null }

/** Cartão expandido (como o cartão aberto do Trello). */
function CartaoOrdem({ o, coluna, etq, ehAdm, autor, onFechar, onAbrir, onChegou, onFeitoNoTiny, onMover, onArquivar }: {
  o: OrdemQuadro; coluna: ColunaId; etq: ReturnType<typeof etiquetasDe>; ehAdm: boolean; autor: string | null;
  onFechar: () => void; onAbrir: () => void; onChegou: () => void;
  onFeitoNoTiny: (p: PassoFechar) => void; onMover: (c: ColunaId) => void; onArquivar: () => void;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onFechar(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onFechar]);

  const itensQ = useQuery({
    queryKey: ["compras", "cartao-itens", o.tiny_id],
    queryFn: async (): Promise<ItemCartao[]> => {
      const { data, error } = await supabaseExternal.from("compra_ordem_itens")
        .select("id, sku, descricao, quantidade, qtd_nf, qtd_recebida, so_na_nf")
        .eq("ordem_tiny_id", o.tiny_id).order("descricao");
      if (error) throw error;
      return (data ?? []) as ItemCartao[];
    },
  });

  const ped = num(o.ped) || num(o.itens_qtd), rec = num(o.rec);
  const passos = passosDe(o);
  const conferida = o.kanban_status === "concluida" || o.kanban_status === "divergente";
  const abertos = conferida ? passosEmAberto(o) : [];
  const col = COLUNAS.find((c) => c.id === coluna)!;
  const principal = coluna === "aguardando" ? "Chegou" : proximoPasso(o);

  return (
    <div className="pm-ui" onClick={onFechar}
      style={{ position: "fixed", inset: 0, zIndex: 60, background: "var(--pm-ov, rgba(9,30,66,.45))", display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "40px 12px", overflowY: "auto" }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ ...cartaoR, borderRadius: 16, width: "min(980px, 100%)", color: "var(--pm-t)", fontSize: 13, display: "flex", flexDirection: "column" }}>
        {/* cabeçalho */}
        <div style={{ padding: "16px 20px 12px", borderBottom: "1px solid var(--pm-b)", display: "flex", gap: 12, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span style={{ ...kicker, color: col.cor }}>{col.nome}</span>
              <span style={{ ...mini, fontWeight: 600 }}>{rotuloOrdem(o)}</span>
            </div>
            <div style={{ fontSize: 18, fontWeight: 600, overflowWrap: "anywhere" }}>{fornecedorDe(o)}</div>
            {etq.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                {etq.map((e, i) => <EtiquetaR key={`${e.id}-${i}`} {...e} />)}
              </div>
            )}
          </div>
          <button type="button" onClick={onFechar} className="pm-hv" aria-label="Fechar"
            style={{ border: 0, background: "transparent", color: "var(--pm-t2)", cursor: "pointer", padding: 6, borderRadius: 8 }}>
            <X size={18} />
          </button>
        </div>

        <div className="cp-cartao-corpo" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 250px", gap: 18, padding: "16px 20px 20px" }}>
          {/* esquerda: andamento, produtos e discussão */}
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
            <section>
              <div style={{ ...kicker, marginBottom: 10 }}>Andamento</div>
              <Trilha passos={passos} detalhe podeConcluir={(x) => passoConcluivel(o, x)}
                onConcluir={(x) => { if (passoConcluivel(o, x)) onFeitoNoTiny(x.id); }} />
            </section>

            <section>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
                <span style={kicker}>Produtos</span>
                <span style={{ ...mini, ...tnum }}>{formatNumber(rec)} de {formatNumber(ped)} un conferidas</span>
              </div>
              <Progresso feito={rec} total={ped} />
              {itensQ.isLoading ? (
                <div style={{ ...mini, display: "flex", gap: 6, alignItems: "center", marginTop: 8 }}><Spinner size={12} /> Lendo os produtos…</div>
              ) : (itensQ.data ?? []).length === 0 ? (
                <div style={{ ...mini, marginTop: 8 }}>Nenhum produto nesta ordem.</div>
              ) : (
                <div style={{ marginTop: 8, border: "1px solid var(--pm-b)", borderRadius: 10, overflow: "hidden" }}>
                  {(itensQ.data ?? []).map((it, i) => {
                    const esp = it.qtd_nf != null ? num(it.qtd_nf) : num(it.quantidade);
                    const r = num(it.qtd_recebida);
                    const dif = r - esp;
                    return (
                      <div key={it.id} style={{
                        display: "grid", gridTemplateColumns: "70px minmax(0,1fr) auto", gap: 10, alignItems: "center",
                        padding: "6px 10px", borderTop: i ? "1px solid var(--pm-b)" : undefined, fontSize: 12,
                      }}>
                        <span style={{ ...mini, fontWeight: 600, ...tnum }}>{it.sku ?? "—"}</span>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={it.descricao ?? undefined}>
                          {it.descricao ?? "—"}{it.so_na_nf ? " · só na nota" : ""}
                        </span>
                        <span style={{ ...tnum, fontWeight: 600, color: conferida && dif !== 0 ? "var(--pm-r)" : undefined }}>
                          {formatNumber(r)} / {formatNumber(esp)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section>
              <div style={{ ...kicker, marginBottom: 6 }}>Discussão</div>
              <Apontamentos ordemTinyId={o.tiny_id} autor={autor} etapa={etapaAtual(o)}
                antiga={o.observacao_recebimento} podeApagar={ehAdm} />
            </section>
          </div>

          {/* direita: ações */}
          <aside style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={kicker}>Ações</div>
              <BotaoR tom="primario" style={{ justifyContent: "center" }}
                onClick={coluna === "aguardando" ? onChegou : onAbrir}>
                {principal} ›
              </BotaoR>
              <BotaoR style={{ justifyContent: "center" }} onClick={onAbrir} title="Conferência, nota, estoque, contas e custo">
                <ExternalLink size={13} /> Abrir a ordem completa
              </BotaoR>
              {abertos.map((x) => (
                <BotaoR key={x} pequeno style={{ justifyContent: "center" }} onClick={() => onFeitoNoTiny(x)}
                  title="Registra que este passo foi feito direto no Tiny; nada é lançado no Tiny">
                  Já fiz no Tiny: {NOME_PASSO[x]}
                </BotaoR>
              ))}
              {o.kanban_status === "concluida" && (
                <BotaoR pequeno tom="fantasma" style={{ justifyContent: "center" }} onClick={onArquivar}>
                  <Archive size={13} /> Arquivar
                </BotaoR>
              )}
            </section>

            <section style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={kicker}>Mover para</div>
              <select value={coluna} onChange={(e) => onMover(e.target.value as ColunaId)}
                style={{
                  fontFamily: "inherit", fontSize: 13, padding: "7px 10px", borderRadius: 10, border: "1px solid var(--pm-bc)",
                  background: "var(--pm-s)", color: "var(--pm-t)",
                }}>
                {COLUNAS.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
              </select>
            </section>

            <section>
              <div style={{ ...kicker, marginBottom: 4 }}>Detalhes</div>
              <ParKV k="Pedido" v={diaMes(o.data_pedido) || "—"} />
              <ParKV k="Previsão" v={o.data_prevista ? diaMes(o.data_prevista) : "—"} />
              <ParKV k="Nota" v={o.nf_numero ? `NF ${o.nf_numero}` : o.tem_nf ? "aplicada" : "—"} />
              <ParKV k="Chegou" v={o.conferencia_iniciada_em ? diaHora(o.conferencia_iniciada_em) : "—"} />
              <ParKV k="Conferida" v={o.recebido_em ? `${diaHora(o.recebido_em)}${o.recebido_por ? ` · ${o.recebido_por}` : ""}` : "—"} />
              <ParKV k="Produtos" v={formatNumber(num(o.n_itens))} />
              {ehAdm && <ParKV k="Valor" v={formatBRL(num(o.total_pedido))} ultimo />}
            </section>
          </aside>
        </div>
        <style>{`@media (max-width: 760px){ .pm-ui .cp-cartao-corpo { grid-template-columns: 1fr !important; } }`}</style>
      </div>
    </div>
  );
}
