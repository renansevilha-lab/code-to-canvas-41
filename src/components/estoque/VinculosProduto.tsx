// Vínculos do produto na tela Estoque (15/dez/2026, pedido do dono):
//   1) vincular o produto ao ESTOQUE DO SISTEMA (controle só pelo sistema — o mesmo estoque_sistema_ativar de antes);
//   2) vincular o produto a ANÚNCIOS da Shopee e do Mercado Livre, que passam a receber o estoque do sistema a cada 10 min
//      (edge fn `estoque` v8: módulos vinculos, envio-config, ler-anuncio, vincular, desvincular; envio pelo cron
//      estoque-enviar-marketplaces). Anúncio com o mesmo SKU entra sozinho; o vínculo à mão serve para o que tem outro SKU.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Unlink, Store, Search } from "lucide-react";
import { toast } from "sonner";
import { chamarEstoque, N, VERMELHO, AMBAR, VERDE, ROXO } from "@/components/estoque/DetalheProduto";
import { dataHoraBR } from "@/lib/fiscal";

type Vinc = { id: number; marketplace: string; conta: string; item_id: string; model_id: string; sku: string; item_nome: string | null; model_nome: string | null; criado_por: string | null; criado_em: string };
type Anuncio = {
  mkt: "shopee" | "ml"; conta: string; conta_nome: string; item_id: string; nome: string | null; situacao: string | null; estoque?: number | null; logistica?: string | null; sku?: string | null;
  variacoes: { model_id: string; sku: string; nome: string | null; estoque: number | null; deste: boolean }[]; vinculos: Vinc[]; deste: boolean;
};
type Resp = {
  ok: boolean; erro?: string; sku: string; controlado: boolean; base?: string; unidades_do_kit?: number; saldo_base?: number; disponivel?: number;
  config?: { shopee: boolean; ml: boolean; reserva: number; atualizado_em?: string; atualizado_por?: string; existe: boolean };
  anuncios?: Anuncio[]; contas?: { shopee: Record<string, string>; ml: Record<string, string> };
};
type Lido = { ok: boolean; erro?: string; marketplace: string; conta: string; item_id: string; nome: string; situacao: string; sku: string | null; estoque: number | null; full?: number | null; logistica?: string | null;
  variacoes: { model_id: string; sku: string; nome: string | null; estoque: number | null }[]; variacoes_antigas?: boolean; sem_galpao?: boolean };

const campo: React.CSSProperties = { height: 34, padding: "0 10px", border: "1px solid var(--pm-bc)", borderRadius: 6, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" };
const cartao: React.CSSProperties = { border: "1px solid var(--pm-bc)", borderRadius: 10, padding: 14, background: "var(--pm-bg)" };
const NOME_MKT = { shopee: "Shopee", ml: "Mercado Livre" } as const;

export function VinculosProduto({ sku, tipo, controladoAqui, admin, abrirAtivar }: {
  sku: string; tipo: string; controladoAqui: boolean; admin: boolean; abrirAtivar: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["estoque-vinculos", sku], staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: async () => { const r = await chamarEstoque<Resp>({ modulo: "vinculos", sku }); if (!r.ok || !r.j) throw new Error((r.j as any)?.erro ?? `não foi possível ler (${r.status})`); return r.j; },
  });
  const recarregar = () => void qc.invalidateQueries({ queryKey: ["estoque-vinculos", sku] });
  const d = q.data;
  const fisico = tipo === "S";

  return (
    <section className="flex flex-col gap-3">
      <h3 className="gz-h2" style={{ fontSize: 14 }}>Vínculos</h3>
      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))" }}>
        {/* 1) estoque do sistema */}
        <div className="flex flex-col gap-2" style={cartao}>
          <span className="flex items-center gap-2" style={{ fontWeight: 600 }}><Link2 className="h-4 w-4" /> Estoque do sistema</span>
          {q.isLoading ? <span className="gz-nota">Lendo…</span> : d?.controlado ? (
            <>
              <span className="gz-status"><i style={{ background: VERDE }} />Vinculado</span>
              {d.base === sku
                ? <span className="gz-nota">O saldo deste produto é o do sistema ({N(d.saldo_base)} no galpão). Produção, vendas do galpão e envios ao Full entram e saem sozinhos.</span>
                : <span className="gz-nota">Este kit sai do estoque do sistema do produto <b>{d.base}</b> ({N(d.unidades_do_kit)} por kit): {N(d.saldo_base)} no galpão.</span>}
            </>
          ) : (
            <>
              <span className="gz-status"><i style={{ background: "var(--pm-t3)" }} />Não vinculado: o saldo é o do Tiny</span>
              {fisico ? (admin
                ? <button type="button" className="gz-btn gz-btn--outline" style={{ alignSelf: "flex-start" }} onClick={abrirAtivar}><Link2 className="h-4 w-4" /> Vincular ao estoque do sistema</button>
                : <span className="gz-nota">Só o administrador vincula um produto ao estoque do sistema.</span>)
                : <span className="gz-nota">{tipo === "K" ? "Kit não tem estoque próprio: vincule o produto da composição. Kit de um componente só segue o vínculo dele." : "Produto com variações: vincule cada variação."}</span>}
            </>
          )}
          {controladoAqui && <span className="gz-nota">O controle (saldo, extrato e contagem) fica no quadro roxo acima.</span>}
        </div>

        {/* 2) marketplaces */}
        <div className="flex flex-col gap-2" style={cartao}>
          <span className="flex items-center gap-2" style={{ fontWeight: 600 }}><Store className="h-4 w-4" /> Vínculo nos marketplaces</span>
          {q.isLoading ? <span className="gz-nota">Lendo…</span> : q.error ? <span className="gz-nota" style={{ color: VERMELHO }}>{String((q.error as Error).message)}</span>
            : !d?.controlado ? <span className="gz-nota">Primeiro vincule o produto ao estoque do sistema: é o saldo do sistema que vai aos anúncios. Enquanto isso, quem manda estoque aos marketplaces é o Tiny.</span>
            : <ConfigEnvio d={d} onFeito={recarregar} />}
        </div>
      </div>
      {d?.controlado && <ListaAnuncios d={d} sku={sku} onFeito={recarregar} />}
    </section>
  );
}

function ConfigEnvio({ d, onFeito }: { d: Resp; onFeito: () => void }) {
  const cf = d.config!;
  const [shopee, setShopee] = useState(cf.shopee);
  const [ml, setMl] = useState(cf.ml);
  const [reserva, setReserva] = useState(String(cf.reserva));
  const [ocupado, setOcupado] = useState(false);
  const ehBase = d.base === d.sku;
  const rv = Number(reserva);
  const mudou = shopee !== cf.shopee || ml !== cf.ml || rv !== cf.reserva;
  async function salvar() {
    if (!Number.isFinite(rv) || rv < 0) { toast.error("Reserva inválida"); return; }
    const txt = [shopee ? "Shopee: liga" : "Shopee: desliga", ml ? "Mercado Livre: liga" : "Mercado Livre: desliga"].join(" · ");
    if (!window.confirm(`Envio do estoque do ${d.base} aos anúncios\n\n${txt}\nReserva: ${N(rv)} unidades nunca anunciadas.\n\nVale na próxima rodada (a cada 10 minutos).`)) return;
    setOcupado(true);
    const r = await chamarEstoque<any>({ modulo: "envio-config", sku: d.base, shopee, ml, reserva: Math.floor(rv) });
    setOcupado(false);
    if (!r.ok) { toast.error(r.j?.erro ?? "Não foi possível salvar"); return; }
    toast.success("Configuração do envio salva");
    onFeito();
  }
  return (
    <>
      <span className="gz-nota">
        Disponível para anunciar: <b>{N(d.disponivel)}</b>{d.unidades_do_kit && d.unidades_do_kit > 1 ? ` kits (${N(d.unidades_do_kit)} por kit)` : ""} = saldo {N(d.saldo_base)} menos a reserva de {N(cf.reserva)}.
        A cada 10 minutos o sistema confere os anúncios abaixo e manda o número que mudou.
      </span>
      {!ehBase ? (
        <span className="gz-nota">Envio {cf.shopee ? "ligado" : "desligado"} na Shopee e {cf.ml ? "ligado" : "desligado"} no Mercado Livre. Para mudar, abra o produto <b>{d.base}</b>.</span>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="gz-filtros flex gap-1">
            <button type="button" className="gz-chip" data-on={shopee} onClick={() => setShopee(!shopee)}>Shopee {shopee ? "ligado" : "desligado"}</button>
            <button type="button" className="gz-chip" data-on={ml} onClick={() => setMl(!ml)}>Mercado Livre {ml ? "ligado" : "desligado"}</button>
          </div>
          <label className="flex flex-col gap-1" style={{ width: 120 }}><span className="gz-nota">Reserva</span>
            <input style={campo} inputMode="numeric" value={reserva} onChange={(e) => setReserva(e.target.value.replace(/\D/g, ""))} />
          </label>
          <button type="button" className="gz-btn gz-btn--primary" disabled={!mudou || ocupado} onClick={() => void salvar()}>{ocupado ? "Salvando…" : "Salvar"}</button>
        </div>
      )}
      {cf.atualizado_por && <span className="gz-nota">Última mudança: {cf.atualizado_por}{cf.atualizado_em ? `, ${dataHoraBR(cf.atualizado_em)}` : ""}</span>}
    </>
  );
}

function ListaAnuncios({ d, sku, onFeito }: { d: Resp; sku: string; onFeito: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [ocupado, setOcupado] = useState<number | null>(null);
  const lista = [...(d.anuncios ?? [])].sort((a, b) => Number(b.deste) - Number(a.deste));
  const cf = d.config!;
  async function desvincular(v: Vinc) {
    if (!window.confirm(`Tirar o vínculo do anúncio ${v.item_id}${v.model_nome ? ` (${v.model_nome})` : ""} com o ${v.sku}?\n\nO anúncio deixa de receber o estoque do sistema por este vínculo. O estoque que está lá agora não muda.`)) return;
    setOcupado(v.id);
    const r = await chamarEstoque<any>({ modulo: "desvincular", id: v.id });
    setOcupado(null);
    if (!r.ok) { toast.error(r.j?.erro ?? "Não foi possível desvincular"); return; }
    toast.success("Vínculo removido"); onFeito();
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span style={{ fontWeight: 600 }}>Anúncios que recebem o estoque {d.base !== sku ? `do ${d.base} e dos kits dele` : "deste produto e dos kits dele"}</span>
        <button type="button" className="gz-btn gz-btn--outline" onClick={() => setAberto(!aberto)}><Link2 className="h-4 w-4" /> {aberto ? "Fechar" : "Vincular anúncio"}</button>
      </div>
      {aberto && <NovoVinculo d={d} sku={sku} onFeito={() => { setAberto(false); onFeito(); }} />}
      {!lista.length ? <span className="gz-nota">Nenhum anúncio encontrado com estes SKUs. Use "Vincular anúncio" para ligar um anúncio pelo ID.</span> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>Marketplace</th><th>Anúncio</th><th>Variações deste estoque</th><th>Como entrou</th><th className="r">Envio</th></tr></thead>
            <tbody>{lista.map((a) => {
              const ligado = a.mkt === "shopee" ? cf.shopee : cf.ml;
              return (
                <tr key={`${a.mkt}-${a.conta}-${a.item_id}`} style={{ opacity: a.deste ? 1 : 0.75 }}>
                  <td style={{ whiteSpace: "nowrap" }}>{a.conta_nome}</td>
                  <td style={{ maxWidth: 360 }}>
                    <div>{a.nome ?? "—"}</div>
                    <span className="gz-nota">{a.item_id}{a.situacao ? ` · ${a.situacao}` : ""}{a.logistica === "fulfillment" ? " · Full (só a parte do galpão recebe)" : ""}</span>
                  </td>
                  <td className="gz-nota" style={{ maxWidth: 340 }}>
                    {a.mkt === "ml"
                      ? <>{a.sku ?? "—"}{a.estoque != null ? ` · ${N(a.estoque)} no anúncio` : ""}</>
                      : a.variacoes.length ? a.variacoes.map((v) => <span key={v.model_id} style={{ display: "block", fontWeight: v.deste ? 600 : 400 }}>{v.sku}{v.nome ? ` · ${v.nome}` : ""}{v.estoque != null ? ` · ${N(v.estoque)}` : ""}</span>) : "—"}
                  </td>
                  <td className="gz-nota">
                    {a.vinculos.length ? a.vinculos.map((v) => (
                      <span key={v.id} className="flex items-center gap-1" style={{ marginBottom: 2 }}>
                        à mão: {v.sku}{v.model_nome ? ` (${v.model_nome})` : ""}{v.criado_por ? ` · ${v.criado_por}` : ""}
                        <button type="button" className="gz-btn gz-btn--text" style={{ height: 22, padding: "0 4px" }} title="Tirar o vínculo" disabled={ocupado != null} onClick={() => void desvincular(v)}><Unlink className="h-3.5 w-3.5" /></button>
                      </span>
                    )) : "pelo SKU"}
                  </td>
                  <td className="r"><span className="gz-status"><i style={{ background: ligado ? VERDE : "var(--pm-t3)" }} />{ligado ? "ligado" : "desligado"}</span></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
      <span className="gz-nota">Anúncio com o mesmo SKU do produto (ou de um kit dele) recebe o estoque sozinho. No Mercado Livre só a parte do nosso galpão é atualizada; o estoque do Full é o do CD do ML.</span>
    </div>
  );
}

function NovoVinculo({ d, sku, onFeito }: { d: Resp; sku: string; onFeito: () => void }) {
  const contas = [
    ...Object.entries(d.contas?.shopee ?? {}).map(([id, nome]) => ({ mkt: "shopee" as const, id, nome })),
    ...Object.entries(d.contas?.ml ?? {}).map(([id, nome]) => ({ mkt: "ml" as const, id, nome })),
  ];
  const [conta, setConta] = useState(contas[0] ? `${contas[0].mkt}:${contas[0].id}` : "");
  const [item, setItem] = useState("");
  const [lido, setLido] = useState<Lido | null>(null);
  const [modelo, setModelo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [mkt, contaId] = conta.split(":") as ["shopee" | "ml", string];
  async function ler() {
    setOcupado(true); setLido(null); setModelo("");
    const r = await chamarEstoque<Lido>({ modulo: "ler-anuncio", marketplace: mkt, conta: contaId, item_id: item });
    setOcupado(false);
    if (!r.ok || !r.j) { toast.error((r.j as any)?.erro ?? "Não foi possível ler o anúncio"); return; }
    setLido(r.j);
    const igual = r.j.variacoes.find((v) => v.sku === sku);
    if (igual) setModelo(igual.model_id);
  }
  const precisaModelo = !!lido && lido.variacoes.length > 0;
  const varEscolhida = lido?.variacoes.find((v) => v.model_id === modelo) ?? null;
  const bloqueio = !lido ? null : lido.variacoes_antigas ? "Anúncio com variações no modelo antigo do ML: o envio não consegue atualizar." : lido.marketplace === "ml" && lido.sem_galpao ? "Este anúncio só tem estoque no Full: o sistema não manda nada para ele (o estoque é o do CD do ML)." : null;
  async function vincular() {
    if (!lido) return;
    if (precisaModelo && !modelo) { toast.error("Escolha a variação que vende este produto"); return; }
    const alvo = `${NOME_MKT[mkt]} · ${contas.find((c) => c.id === contaId)?.nome ?? contaId}\nAnúncio ${lido.item_id}: ${lido.nome}${varEscolhida ? `\nVariação: ${varEscolhida.nome ?? varEscolhida.model_id} (SKU no anúncio: ${varEscolhida.sku || "—"})` : ""}`;
    if (!window.confirm(`Vincular ao ${sku}?\n\n${alvo}\n\nA partir da próxima rodada (até 10 minutos) o estoque ${mkt === "ml" ? "do galpão neste anúncio" : "desta " + (varEscolhida ? "variação" : "oferta")} passa a ser o disponível do sistema: ${N(d.disponivel)}${d.base !== sku ? "" : ""}.`)) return;
    setOcupado(true);
    const r = await chamarEstoque<any>({ modulo: "vincular", marketplace: mkt, conta: contaId, item_id: lido.item_id, model_id: modelo, sku, item_nome: lido.nome, model_nome: varEscolhida?.nome ?? null });
    setOcupado(false);
    if (!r.ok) { toast.error(r.j?.erro ?? "Não foi possível vincular"); return; }
    toast.success("Anúncio vinculado"); onFeito();
  }
  return (
    <div className="flex flex-col gap-2" style={{ ...cartao, borderColor: ROXO }}>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1"><span className="gz-nota">Loja / conta</span>
          <select style={campo} value={conta} onChange={(e) => { setConta(e.target.value); setLido(null); }}>
            {contas.map((c) => <option key={`${c.mkt}:${c.id}`} value={`${c.mkt}:${c.id}`}>{c.nome}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 220 }}><span className="gz-nota">{mkt === "ml" ? "Código do anúncio (MLB…)" : "ID do anúncio (ou o link)"}</span>
          <input style={campo} value={item} onChange={(e) => { setItem(e.target.value); setLido(null); }} placeholder={mkt === "ml" ? "MLB1234567890" : "45572937140"} onKeyDown={(e) => { if (e.key === "Enter" && item.trim()) void ler(); }} />
        </label>
        <button type="button" className="gz-btn gz-btn--outline" disabled={!item.trim() || ocupado} onClick={() => void ler()}><Search className="h-4 w-4" /> {ocupado && !lido ? "Lendo…" : "Ler anúncio"}</button>
      </div>
      {lido && (
        <div className="flex flex-col gap-2">
          <span><b>{lido.nome}</b> <span className="gz-nota">· {lido.item_id} · {lido.situacao}{lido.marketplace === "ml" ? ` · galpão ${lido.estoque ?? "—"} · Full ${lido.full ?? 0}` : !precisaModelo ? ` · estoque ${N(lido.estoque)} · SKU ${lido.sku || "—"}` : ""}</span></span>
          {precisaModelo && (
            <label className="flex flex-col gap-1"><span className="gz-nota">Variação que vende o {sku}</span>
              <select style={campo} value={modelo} onChange={(e) => setModelo(e.target.value)}>
                <option value="">escolha…</option>
                {lido.variacoes.map((v) => <option key={v.model_id} value={v.model_id}>{v.nome ?? v.model_id} · SKU {v.sku || "—"} · estoque {N(v.estoque)}</option>)}
              </select>
            </label>
          )}
          {varEscolhida && varEscolhida.sku && varEscolhida.sku !== sku && <span className="gz-nota" style={{ color: AMBAR }}>O SKU desta variação no anúncio é {varEscolhida.sku}: o vínculo vale mais que ele.</span>}
          {bloqueio && <span className="gz-nota" style={{ color: VERMELHO }}>{bloqueio}</span>}
          <button type="button" className="gz-btn gz-btn--primary" style={{ alignSelf: "flex-start" }} disabled={ocupado || !!bloqueio || (precisaModelo && !modelo)} onClick={() => void vincular()}>{ocupado ? "Vinculando…" : `Vincular ao ${sku}`}</button>
        </div>
      )}
    </div>
  );
}
