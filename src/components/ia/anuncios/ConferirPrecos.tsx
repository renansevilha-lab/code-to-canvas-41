// Metas e preços — conferência e envio dos preços à Shopee (16/dez/2026).
// 1) lê AO VIVO em qual promoção ("Minha Promoção") cada anúncio está e o preço de agora (mesma leitura da aba Preço e
//    promoção); 2) mostra de → para com o que impede; 3) só com o clique em Enviar chama shopee-promocoes
//    atualizar-itens&propagar=1 (os dias seguintes da promoção diária acompanham), um anúncio por vez e sem repetir.
// A medição é aberta no banco ANTES do envio: se a resposta se perder, o anúncio fica em "Em medição" pedindo conferência.
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { chamarPromocoes, traduzirErroShopee } from "@/components/promocoes/comum";
import { acharDescontos } from "@/components/ia/anuncio/PrecoPromocao";
import type { EmDesconto } from "@/components/promocoes/repeticao";
import { nomeLoja, pct1, reais } from "@/components/ia/anuncios/metasPrecosConta";

export interface PedidoPreco {
  shop_id: number; item_id: string; nome: string | null; foto: string | null; onda: number | null; reajuste: number; tolerancia: number | null;
  /** voltar = id da medição que está sendo desfeita */
  voltar?: number;
  mudancas: { v: string; s: string | null; n: string; de: number; para: number; e: number | null; margem: number | null }[];
}
interface Pronto { ped: PedidoPreco; alvo: EmDesconto | null; diaria: boolean; motivo: string | null; linhas: { v: string; s: string | null; n: string; agora: number; para: number; margem: number | null; nota: string | null; vai: boolean }[]; relampago: number | null }
type Resultado = { ok: boolean; txt: string };

const btn: CSSProperties = { height: 38, padding: "0 18px", borderRadius: 19, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", fontSize: 13.5, fontWeight: 500, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 };
const btnP: CSSProperties = { ...btn, border: "1px solid var(--pm-a)", background: "var(--pm-a)", color: "var(--pm-oa)", fontWeight: 600 };
const td: CSSProperties = { padding: "8px 6px", borderBottom: "1px solid var(--pm-b)", fontSize: 13.5, fontVariantNumeric: "tabular-nums" };
const mini: CSSProperties = { fontSize: 12, color: "var(--pm-t3)" };
const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
const chave = (p: PedidoPreco) => `${p.shop_id}:${p.item_id}`;
const dia = (seg: number) => new Date(seg * 1000).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });

function montar(ped: PedidoPreco, achados: EmDesconto[], diarias: Set<number>, erro: string | null, relampago: number | null): Pronto {
  const agora = Math.floor(Date.now() / 1000);
  const alvo = achados.find((a) => String(a.item.item_id) === ped.item_id && a.desconto.start_time <= agora && a.desconto.end_time > agora) ?? null;
  const base = { ped, alvo, diaria: !!alvo && diarias.has(Number(alvo.desconto.discount_id)), relampago };
  if (!alvo) return { ...base, linhas: [], motivo: erro ? `Não consegui ler as promoções da Shopee: ${erro}` : "Este anúncio não está em nenhuma promoção da loja agora. Ponha em Minha Promoção antes de mudar o preço por aqui." };
  const modelos = (alvo.item.model_list ?? []).filter((m) => Number(m.model_id) > 0);
  const linhas = ped.mudancas.map((q) => {
    const m = modelos.length ? modelos.find((z) => String(z.model_id) === q.v) : null;
    const vivo = modelos.length ? n(m?.model_promotion_price) : n(alvo.item.item_promotion_price);
    const cheio = modelos.length ? n(m?.model_original_price) : n(alvo.item.item_original_price);
    let nota: string | null = null; let vai = true;
    if (!(vivo > 0)) { vai = false; nota = "esta opção não está na promoção"; }
    else if (Math.abs(vivo - q.para) < 0.005) { vai = false; nota = "já está com este preço"; }
    else if (cheio > 0 && q.para >= cheio) { vai = false; nota = `precisa ser menor que o preço cheio (${reais(cheio)})`; }
    else if (Math.abs(vivo / q.de - 1) > 0.005) nota = `o preço mudou desde hoje cedo (era ${reais(q.de)})`;
    return { v: q.v, s: q.s, n: q.n, agora: vivo || q.de, para: q.para, margem: q.margem, nota, vai };
  });
  return { ...base, linhas, motivo: linhas.some((l) => l.vai) ? null : "Nenhum preço deste anúncio pode ser enviado." };
}

export function ConferirPrecos({ pedidos, alvo, onFechar }: { pedidos: PedidoPreco[]; alvo: number; onFechar: (enviou: boolean) => void }) {
  const qc = useQueryClient();
  const [tirados, setTirados] = useState<Set<string>>(new Set());
  const [enviando, setEnviando] = useState<string | null>(null);
  const [res, setRes] = useState<Record<string, Resultado>>({});
  const [momento] = useState(() => Date.now());
  const travado = useRef(false);
  const voltando = !!pedidos[0]?.voltar;
  const acabou = Object.keys(res).length > 0 && !enviando;

  const leituraQ = useQuery({
    queryKey: ["metas-precos", "conferir", momento], gcTime: 0, staleTime: Infinity, retry: false, placeholderData: undefined,
    queryFn: async (): Promise<Pronto[]> => {
      // leitura sempre nova: preço guardado de outra tela não serve para escrever
      await Promise.all([["promo-shopee", "detalhe-cru"], ["promo-shopee", "item-promo"], ["promo-shopee", "lista"]].map((k) => qc.invalidateQueries({ queryKey: k, refetchType: "none" })));
      const saida: Pronto[] = [];
      for (const shop of [...new Set(pedidos.map((x) => x.shop_id))]) {
        const meus = pedidos.filter((x) => x.shop_id === shop);
        const rel = await supabaseExternal.from("flashsale_programacao").select("item_id, preco_promo").eq("shop_id", shop).eq("ativo", true).in("item_id", meus.map((x) => Number(x.item_id)));
        const relPor = new Map<string, number>();
        for (const f of (rel.data ?? []) as { item_id: number; preco_promo: number }[]) relPor.set(String(f.item_id), Math.min(relPor.get(String(f.item_id)) ?? Infinity, n(f.preco_promo)));
        for (let i = 0; i < meus.length; i += 50) {
          const lote = meus.slice(i, i + 50);
          const a = await acharDescontos(qc, shop, lote.map((x) => Number(x.item_id)));
          const diarias = new Set(a.regras.flatMap((r) => r.descontos.map(Number)));
          saida.push(...lote.map((x) => montar(x, a.achados, diarias, a.erro, relPor.get(x.item_id) ?? null)));
        }
      }
      return pedidos.map((x) => saida.find((s) => chave(s.ped) === chave(x))!).filter(Boolean);
    },
  });
  const lista = leituraQ.data ?? [];
  const vao = useMemo(() => lista.filter((x) => !x.motivo && !tirados.has(chave(x.ped))), [lista, tirados]);
  const nPrecos = vao.reduce((s, x) => s + x.linhas.filter((l) => l.vai).length, 0);
  const zerados = vao.filter((x) => x.ped.mudancas.some((m) => m.e != null && m.e <= 0)).length;
  const foraDaOnda = !voltando && vao.some((x) => x.ped.onda !== 1);

  const fechar = () => { if (!enviando) onFechar(Object.keys(res).length > 0); };
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if (e.key === "Escape") fechar(); };
    window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f);
  });

  async function enviarUm(x: Pronto): Promise<Resultado> {
    const { ped, alvo: d } = x; const desconto = d!.desconto.discount_id;
    const novos = x.linhas.filter((l) => l.vai);
    const mud = novos.map((l) => ({ v: l.v, s: l.s, n: l.n, de: l.agora, para: l.para }));
    let id: number | null = null;
    if (!ped.voltar) {
      const a = await supabaseExternal.rpc("preco_medicao_abrir" as never, { p_shop: ped.shop_id, p_item: ped.item_id, p_mudancas: mud, p_reajuste: Math.round(ped.reajuste * 100) / 100, p_tolerancia: ped.tolerancia, p_discount: desconto } as never);
      if (a.error) return { ok: false, txt: `Não enviado: ${a.error.message}` };
      id = Number(a.data);
    }
    const modelos = (d!.item.model_list ?? []).filter((m) => Number(m.model_id) > 0); const lim = n(d!.item.purchase_limit);
    // o anúncio vai inteiro (todas as opções da promoção); só as escolhidas mudam de preço
    const item = modelos.length
      ? { item_id: d!.item.item_id, purchase_limit: lim, model_list: modelos.map((m) => ({ model_id: m.model_id, model_promotion_price: novos.find((l) => l.v === String(m.model_id))?.para ?? n(m.model_promotion_price) })) }
      : { item_id: d!.item.item_id, purchase_limit: lim, item_promotion_price: novos[0].para };
    let r: any;
    try { r = await chamarPromocoes(`modulo=atualizar-itens&shop_id=${ped.shop_id}&discount_id=${desconto}&confirmar=1&propagar=1`, { item_list: [item] }); }
    catch (e) { return { ok: false, txt: ped.voltar ? `Sem resposta da Shopee: confira o preço no anúncio. (${(e as Error).message})` : `Sem resposta da Shopee: ficou em "Em medição" para você conferir. (${(e as Error).message})` }; }
    const recusas = (r.response?.error_list ?? []) as { model_id?: number; fail_message?: string; fail_error?: string }[];
    const geral = r.erro ? (typeof r.erro === "string" ? r.erro : `${r.erro.error ?? ""} ${r.erro.message ?? ""}`.trim()) : "";
    const tudoRecusado = !!geral || recusas.some((e) => !n(e.model_id));
    const aceitos = tudoRecusado ? [] : mud.filter((m) => !recusas.some((e) => String(e.model_id) === m.v));
    const motivo = geral || recusas.map((e) => e.fail_message ?? e.fail_error ?? "").filter(Boolean).join(" · ");
    const ok = aceitos.length > 0; const texto = motivo ? traduzirErroShopee(motivo) : null;
    const g = ped.voltar
      ? (ok && !recusas.length ? await supabaseExternal.rpc("preco_medicao_decidir" as never, { p_id: ped.voltar, p_acao: "voltou" } as never) : { error: null })
      : await supabaseExternal.rpc("preco_medicao_enviada" as never, { p_id: id, p_ok: ok, p_mudancas: ok ? aceitos : null, p_erro: texto } as never);
    if (!ok) return { ok: false, txt: `A Shopee recusou: ${texto ?? "sem motivo"}` };
    const dias = (r.propagacao?.dias ?? []) as { falhas?: unknown[] }[]; const falhou = r.propagacao?.erro || dias.some((z) => z.falhas?.length);
    return {
      ok: true, txt: [recusas.length ? `${aceitos.length} de ${mud.length} preços aceitos (${texto})` : ped.voltar ? "Preço de volta" : "Preço enviado, medição começou",
        falhou ? "nem todos os próximos dias da promoção acompanharam: confira em Preço e promoção" : null, g.error ? `o registro falhou: ${g.error.message}` : null].filter(Boolean).join(" · "),
    };
  }
  async function enviarTudo() {
    if (travado.current) return; travado.current = true;
    for (const x of vao) {
      setEnviando(chave(x.ped));
      let r: Resultado; try { r = await enviarUm(x); } catch (e) { r = { ok: false, txt: (e as Error).message }; }
      setRes((s) => ({ ...s, [chave(x.ped)]: r }));
    }
    setEnviando(null);
    void qc.invalidateQueries({ queryKey: ["promo-shopee"] });
  }

  return createPortal(
    <div className="pm-ui" onMouseDown={(e) => { if (e.target === e.currentTarget) fechar(); }} style={{ position: "fixed", inset: 0, background: "var(--pm-ov)", zIndex: 80, display: "flex", justifyContent: "flex-end" }}>
      <div role="dialog" aria-modal="true" aria-label="Conferir preços" style={{ background: "var(--pm-s)", width: "min(660px, 100%)", height: "100%", display: "flex", flexDirection: "column", boxShadow: "var(--pm-shl)", color: "var(--pm-t)" }}>
        <header style={{ padding: "18px 22px 12px", borderBottom: "1px solid var(--pm-b)" }}>
          <h2 style={{ margin: "0 0 2px", fontSize: 18, lineHeight: "24px", fontWeight: 700 }}>
            {acabou ? `${Object.values(res).filter((x) => x.ok).length} de ${Object.keys(res).length} anúncios ${voltando ? "com o preço de volta" : "enviados"}` : leituraQ.isLoading ? "Lendo os preços na Shopee…" : voltando ? "Voltar ao preço anterior" : `Conferir ${nPrecos} preço${nPrecos === 1 ? "" : "s"} em ${vao.length} anúncio${vao.length === 1 ? "" : "s"}`}
          </h2>
          <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>Muda só o preço da promoção em andamento. O preço cheio fica igual.</span>
        </header>
        <div style={{ flex: 1, overflow: "auto", padding: "10px 22px 20px" }}>
          {leituraQ.isLoading && <p style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--pm-t2)" }}><Loader2 className="h-4 w-4 animate-spin" />Conferindo {pedidos.length} anúncio{pedidos.length > 1 ? "s" : ""}.</p>}
          {leituraQ.isError && <p style={{ color: "var(--pm-r)" }}>Não consegui ler a Shopee: {(leituraQ.error as Error).message} <button type="button" style={{ ...btn, height: 32 }} onClick={() => void leituraQ.refetch()}>Tentar de novo</button></p>}
          {!leituraQ.isLoading && !acabou && !enviando && !voltando && vao.length > 0 && (
            <ul style={{ margin: "6px 0 12px", padding: "0 0 0 18px", fontSize: 13.5, lineHeight: "20px" }}>
              <li>Por 7 dias, não mexa na meta de ROAS nem no orçamento destes anúncios. O sistema avisa se alguém mexer.</li>
              {zerados > 0 && <li style={{ color: "var(--pm-r)" }}>{zerados} anúncio{zerados > 1 ? "s têm" : " tem"} opção sem estoque. Isso estraga a medição: melhor deixar para depois.</li>}
              {foraDaOnda && <li style={{ color: "var(--pm-am)" }}>Há anúncios fora da onda 1. A ideia é esperar o resultado dela primeiro.</li>}
            </ul>
          )}
          {lista.map((x) => {
            const k = chave(x.ped); const fora = tirados.has(k); const r = res[k];
            return (
              <section key={k} style={{ padding: "12px 0", opacity: fora ? 0.55 : 1 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b style={{ fontWeight: 600, fontSize: 14 }}>{x.ped.nome ?? x.ped.item_id}</b>
                    <div style={mini}>{nomeLoja(x.ped.shop_id)}{x.alvo ? ` · ${x.alvo.desconto.discount_name} · ${x.diaria ? "promoção diária: vale também para os próximos dias" : `até ${dia(x.alvo.desconto.end_time)}`}` : ""}</div>
                  </div>
                  {enviando === k ? <Loader2 className="h-4 w-4 animate-spin" /> : !acabou && !enviando && !x.motivo && pedidos.length > 1 && (
                    <button type="button" style={{ ...btn, height: 28, padding: "0 10px", fontSize: 12 }} onClick={() => setTirados((s) => { const z = new Set(s); if (z.has(k)) z.delete(k); else z.add(k); return z; })}>{fora ? "Incluir" : "Tirar"}</button>
                  )}
                </div>
                {x.motivo && <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--pm-r)" }}>{x.motivo}</p>}
                {r && <p style={{ margin: "6px 0 0", fontSize: 13, fontWeight: 600, color: r.ok ? "var(--pm-g)" : "var(--pm-r)" }}>{r.txt}</p>}
                {x.linhas.length > 0 && !fora && (
                  <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 4 }}>
                    <tbody>
                      {x.linhas.map((l) => (
                        <tr key={l.v} style={{ color: l.vai ? undefined : "var(--pm-t3)" }}>
                          <td style={td}>{l.n} <span style={mini}>{l.s}</span>{l.nota && <div style={{ ...mini, color: l.vai ? "var(--pm-am)" : "var(--pm-t3)" }}>{l.nota}</div>}</td>
                          <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>{reais(l.agora)} → <b>{l.vai ? reais(l.para) : "não muda"}</b></td>
                          <td style={{ ...td, textAlign: "right", width: 110, color: l.margem == null ? "var(--pm-t3)" : l.margem >= alvo - 0.05 ? "var(--pm-g)" : "var(--pm-am)" }}>{l.margem == null ? "" : `margem ${pct1(l.margem)}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {x.relampago != null && !fora && !x.motivo && !voltando && <p style={{ ...mini, margin: "6px 0 0", color: "var(--pm-am)" }}>Também está na relâmpago programada, a partir de {reais(x.relampago)}. Nos dias de relâmpago vale aquele preço: ajuste em Promoções › Relâmpago se quiser.</p>}
              </section>
            );
          })}
        </div>
        <footer style={{ padding: "14px 22px", borderTop: "1px solid var(--pm-b)", display: "flex", gap: 10, justifyContent: "flex-end", alignItems: "center" }}>
          {enviando && <span style={{ ...mini, marginRight: "auto" }}>Enviando {Object.keys(res).length + 1} de {vao.length}. Não feche a página.</span>}
          {acabou ? <button type="button" style={btnP} onClick={fechar}>Concluir</button> : (
            <>
              <button type="button" style={btn} disabled={!!enviando} onClick={fechar}>Cancelar</button>
              <button type="button" style={{ ...btnP, opacity: vao.length && !enviando ? 1 : 0.5 }} disabled={!vao.length || !!enviando} onClick={() => void enviarTudo()}>{voltando ? "Voltar o preço na Shopee" : "Enviar à Shopee"}</button>
            </>
          )}
        </footer>
      </div>
    </div>, document.body);
}
