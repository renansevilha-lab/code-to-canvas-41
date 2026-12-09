// ============================================================================
// Edge Function: shopee-vendas-historico v5 (09/dez/2026: levantamento de perdas — perdas-hist, perdas-dev2, perdas-travados, perdas-carteira) — só LÊ na Shopee
// ----------------------------------------------------------------------------
// Pedido do dono: histórico de faturamento de ANTES do Tiny. A conta Ottz só existe no Tiny
// desde 01/01/2025; a loja Ottz da Shopee devolve pedidos pela API desde 2021 (testado: jun/2021
// vazio, dez/2021 já com pedido). Lê os pedidos por dia de CRIAÇÃO e grava só os TOTAIS por
// loja × dia × situação em `shopee_vendas_dia` (nada de cliente nem de pedido).
// Dois valores por pedido: `valor` = total_amount (o que o comprador pagou, com frete) e `valor_itens` =
// soma de preço com desconto × quantidade dos itens (só produtos). Conferido em 28–31/01/2025 contra o Tiny:
// a quantidade de pedidos e de cancelados bate exatamente; o valor que casa com o Tiny está no cabeçalho da view.
// v2: até 4 dias lidos ao mesmo tempo no período de muito movimento (a v1 lia 4 dias por rodada de 40 s).
//
//   ?modulo=status                          → dias lidos/faltando
//   ?modulo=rodar[&loja=ottz]               → lê os próximos dias pendentes, do mais NOVO para o mais antigo
//   ?modulo=sonda&loja=ottz|svl&de=YYYY-MM-DD[&dias=15] → olhar um período sem gravar
//   ?modulo=sonda-dev&de= · sonda-pedido&order_sn= · sonda-carteira&de= → leitura para o levantamento de perdas
//
// Como lê: primeiro tenta o bloco de até 15 dias pendentes numa chamada (get_order_list aceita no
// máximo 15 dias); se coube em uma página (período de pouco movimento ou vazio), fecha os 15 dias de
// uma vez. Senão passa a ler dia a dia até o fim da rodada. Detalhe (get_order_detail) de 50 em 50,
// 3 em paralelo. Um bloco só é gravado quando TODOS os pedidos dele vieram com detalhe.
// A loja SVL/Bumi fica de fora da carga: ela já está no Tiny da SVL desde jun/2022 (conferido em
// 25/11/2024: 99 pedidos na Shopee = 99 no Tiny).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const SHOPEE_HOST = Deno.env.get("SHOPEE_HOST") || "https://partner.shopeemobile.com";
const LOJAS: Record<string, number> = { ottz: 522186766, svl: 759046323 };
/** o que a carga busca: até 31/01/2025 para sobrar um mês de conferência com o Tiny */
const ALVO: Record<string, { de: string; ate: string }> = { ottz: { de: "2020-01-01", ate: "2025-01-31" } };
const ORCAMENTO_MS = 40_000;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));
const somaDias = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const inicioBRT = (d: string) => Math.floor(Date.parse(`${d}T00:00:00-03:00`) / 1000);
const diaBRT = (seg: number) => new Date((seg - 3 * 3600) * 1000).toISOString().slice(0, 10);

async function hmacHex(key: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function credShopee(partnerId: number | string) {
  const id = String(partnerId);
  if (id === "2034179") return { partner_id: 2034179, partner_key: (Deno.env.get("SHOPEE_PARTNER_KEY") || "").trim() };
  if (id === "2037384") return { partner_id: 2037384, partner_key: (Deno.env.get("SHOPEE_PARTNER_KEY_SVL") || "").trim() };
  throw new Error(`sem credencial para partner_id ${id}`);
}
interface Ctx { shopId: number; partnerId: number; partnerKey: string; token: string }
async function ctxShopee(shopId: number): Promise<Ctx> {
  const { data, error } = await db.from("oauth_tokens_shopee").select("shop_id, partner_id, access_token").eq("shop_id", shopId).single();
  if (error || !data) throw new Error(`token da Shopee não encontrado para a loja ${shopId}`);
  const cr = credShopee(data.partner_id as number);
  return { shopId: Number(data.shop_id), partnerId: cr.partner_id, partnerKey: cr.partner_key, token: data.access_token as string };
}
async function sGet(c: Ctx, path: string, params: Record<string, string>): Promise<any> {
  for (let i = 0; ; i++) {
    const ts = Math.floor(Date.now() / 1000);
    const url = new URL(`${SHOPEE_HOST}${path}`);
    url.searchParams.set("partner_id", String(c.partnerId));
    url.searchParams.set("timestamp", String(ts));
    url.searchParams.set("access_token", c.token);
    url.searchParams.set("shop_id", String(c.shopId));
    url.searchParams.set("sign", await hmacHex(c.partnerKey, `${c.partnerId}${path}${ts}${c.token}${c.shopId}`));
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    let body: any;
    try { const r = await fetch(url.toString()); const txt = await r.text(); try { body = JSON.parse(txt); } catch { body = { error: "resposta_nao_json", message: txt.slice(0, 200) }; } }
    catch (e) { body = { error: "rede", message: String((e as Error)?.message ?? e) }; }
    // leitura: repetir é seguro. Só o que é passageiro (limite de chamadas, servidor, rede).
    if (body?.error && /rate|limit|server|rede|nao_json|timeout/i.test(String(body.error)) && i < 2) { await pausa(1500 * (i + 1)); continue; }
    return body;
  }
}

async function sPost(c: Ctx, path: string, body: unknown): Promise<any> {
  for (let i = 0; ; i++) {
    const ts = Math.floor(Date.now() / 1000);
    const url = new URL(`${SHOPEE_HOST}${path}`);
    url.searchParams.set("partner_id", String(c.partnerId)); url.searchParams.set("timestamp", String(ts));
    url.searchParams.set("access_token", c.token); url.searchParams.set("shop_id", String(c.shopId));
    url.searchParams.set("sign", await hmacHex(c.partnerKey, `${c.partnerId}${path}${ts}${c.token}${c.shopId}`));
    let out: any;
    try { const r = await fetch(url.toString(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const txt = await r.text(); try { out = JSON.parse(txt); } catch { out = { error: "resposta_nao_json", message: txt.slice(0, 200) }; } }
    catch (e) { out = { error: "rede", message: String((e as Error)?.message ?? e) }; }
    if (out?.error && /rate|limit|server|rede|nao_json|timeout/i.test(String(out.error)) && i < 2) { await pausa(1500 * (i + 1)); continue; }
    return out;
  }
}

/** order_sn dos pedidos CRIADOS de `de` a `ate` (dias de Brasília, no máximo 15). */
async function listar(c: Ctx, de: string, ate: string, maxPaginas: number, prazo: number): Promise<{ sns: string[]; mais: boolean; erro?: string }> {
  const sns: string[] = []; let cursor = "";
  for (let p = 0; p < maxPaginas; p++) {
    if (Date.now() > prazo) return { sns, mais: true, erro: "tempo" };
    const r = await sGet(c, "/api/v2/order/get_order_list", {
      time_range_field: "create_time", time_from: String(inicioBRT(de)), time_to: String(inicioBRT(somaDias(ate, 1)) - 1),
      page_size: "100", cursor, response_optional_fields: "order_status",
    });
    if (r?.error) return { sns, mais: true, erro: `${r.error} ${r.message ?? ""}`.trim() };
    for (const o of r?.response?.order_list ?? []) sns.push(String(o.order_sn));
    if (!r?.response?.more) return { sns, mais: false };
    cursor = String(r.response.next_cursor ?? "");
    if (!cursor) return { sns, mais: false };
  }
  return { sns, mais: true };
}

interface Ped { dia: string; status: string; valor: number; itens: number; frete: number }
async function detalhar(c: Ctx, sns: string[], prazo: number): Promise<{ peds: Ped[]; erro?: string }> {
  const peds: Ped[] = [];
  const lotes: string[][] = []; for (let i = 0; i < sns.length; i += 50) lotes.push(sns.slice(i, i + 50));
  for (let i = 0; i < lotes.length; i += 6) {
    if (Date.now() > prazo) return { peds, erro: "tempo" };
    const rs = await Promise.all(lotes.slice(i, i + 6).map((l) => sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: l.join(","), response_optional_fields: "total_amount,order_status,item_list,estimated_shipping_fee" })));
    for (const r of rs) {
      if (r?.error) return { peds, erro: `${r.error} ${r.message ?? ""}`.trim() };
      for (const o of r?.response?.order_list ?? []) {
        let itens = 0;
        for (const it of o.item_list ?? []) itens += Number(it.model_discounted_price ?? it.model_original_price ?? 0) * Number(it.model_quantity_purchased ?? 0);
        peds.push({ dia: diaBRT(Number(o.create_time)), status: String(o.order_status ?? ""), valor: Number(o.total_amount ?? 0), itens: Number.isFinite(itens) ? itens : 0, frete: Number(o.estimated_shipping_fee ?? 0) || 0 });
      }
    }
  }
  if (peds.length !== sns.length) return { peds, erro: `o detalhe devolveu ${peds.length} de ${sns.length} pedidos` };
  return { peds };
}

async function gravar(shop: number, dias: string[], peds: Ped[]): Promise<string | null> {
  const g = new Map<string, { shop_id: number; dia: string; status: string; pedidos: number; valor: number; valor_itens: number }>();
  const porDia = new Map<string, number>();
  for (const p of peds) {
    if (!dias.includes(p.dia)) continue;   // borda de fuso: fica para o bloco do próprio dia
    const k = `${p.dia}|${p.status}`; const x = g.get(k) ?? { shop_id: shop, dia: p.dia, status: p.status, pedidos: 0, valor: 0, valor_itens: 0 };
    x.pedidos++; x.valor += Number.isFinite(p.valor) ? p.valor : 0; x.valor_itens += p.itens; g.set(k, x);
    porDia.set(p.dia, (porDia.get(p.dia) ?? 0) + 1);
  }
  const del = await db.from("shopee_vendas_dia").delete().eq("shop_id", shop).in("dia", dias);
  if (del.error) return `banco: ${del.error.message}`;
  const linhas = [...g.values()].map((x) => ({ ...x, valor: Math.round(x.valor * 100) / 100, valor_itens: Math.round(x.valor_itens * 100) / 100, atualizado_em: new Date().toISOString() }));
  if (linhas.length) { const ins = await db.from("shopee_vendas_dia").insert(linhas); if (ins.error) return `banco: ${ins.error.message}`; }
  const est = await db.from("shopee_vendas_dia_estado").upsert(dias.map((d) => ({ shop_id: shop, dia: d, pedidos: porDia.get(d) ?? 0, concluido_em: new Date().toISOString(), erro: null })));
  return est.error ? `banco: ${est.error.message}` : null;
}

/** dias do alvo ainda não lidos, do mais novo para o mais antigo */
async function pendentes(loja: string): Promise<string[]> {
  const alvo = ALVO[loja]; const shop = LOJAS[loja];
  const est = new Map<string, any>();
  for (let off = 0; ; off += 1000) {
    const { data, error } = await db.from("shopee_vendas_dia_estado").select("dia, concluido_em, tentativas").eq("shop_id", shop).order("dia").range(off, off + 999);
    if (error) throw new Error(`banco: ${error.message}`);
    for (const r of data ?? []) est.set(String(r.dia), r);
    if (!data || data.length < 1000) break;
  }
  const out: string[] = [];
  for (let d = alvo.ate; d >= alvo.de; d = somaDias(d, -1)) { const e = est.get(d); if (!e?.concluido_em && (e?.tentativas ?? 0) < 6) out.push(d); }
  return out;
}
async function marcarErro(shop: number, dia: string, erro: string) {
  const { data } = await db.from("shopee_vendas_dia_estado").select("tentativas").eq("shop_id", shop).eq("dia", dia).maybeSingle();
  await db.from("shopee_vendas_dia_estado").upsert({ shop_id: shop, dia, erro: erro.slice(0, 300), tentativas: Number(data?.tentativas ?? 0) + 1 });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const modulo = u.searchParams.get("modulo") ?? "status";
  const loja = u.searchParams.get("loja") ?? "ottz";
  try {
    if (!LOJAS[loja]) return json({ ok: false, erro: "loja inválida (ottz | svl)" }, 400);

    if (modulo === "sonda") {
      const de = u.searchParams.get("de") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de)) return json({ ok: false, erro: "informe de=YYYY-MM-DD" }, 400);
      const dias = Math.min(15, Math.max(1, Number(u.searchParams.get("dias") ?? 15)));
      const c = await ctxShopee(LOJAS[loja]);
      const prazo = Date.now() + 20_000;
      const l = await listar(c, de, somaDias(de, dias - 1), 30, prazo);
      const d = l.erro ? { peds: [] as Ped[], erro: l.erro } : await detalhar(c, l.sns, prazo);
      const porStatus: Record<string, { pedidos: number; valor: number; itens: number; frete: number }> = {};
      const r2 = (n: number) => Math.round(n * 100) / 100;
      for (const p of d.peds) { const x = porStatus[p.status] ?? { pedidos: 0, valor: 0, itens: 0, frete: 0 }; x.pedidos++; x.valor = r2(x.valor + p.valor); x.itens = r2(x.itens + p.itens); x.frete = r2(x.frete + p.frete); porStatus[p.status] = x; }
      return json({ ok: !l.erro && !d.erro, loja, de, dias, pedidos: l.sns.length, erro: l.erro ?? d.erro ?? null, por_status: porStatus });
    }

    // v3 (09/dez/2026) — sondas SÓ DE LEITURA para o levantamento de pedidos perdidos pela logística.
    if (modulo === "sonda-dev") {
      // devoluções criadas em [de, de+dias): quantas e de que tipo (a API aceita 15 dias por chamada)
      const de = u.searchParams.get("de") ?? "";
      const dias = Math.min(15, Math.max(1, Number(u.searchParams.get("dias") ?? 15)));
      const c = await ctxShopee(LOJAS[loja]);
      const ini = inicioBRT(de), fim = inicioBRT(somaDias(de, dias)) - 1;
      const todos: any[] = []; let erro: string | null = null;
      for (let p = 0; p < 20; p++) {
        const r = await sGet(c, "/api/v2/returns/get_return_list", { page_no: String(p), page_size: "50", create_time_from: String(ini), create_time_to: String(fim) });
        if (r?.error) { erro = `${r.error} ${r.message ?? ""}`.trim(); break; }
        todos.push(...(r?.response?.return ?? []));
        if (!r?.response?.more) break;
      }
      const conta = (k: string) => todos.reduce((a: Record<string, number>, x: any) => { const v = String(x[k] ?? ""); a[v] = (a[v] ?? 0) + 1; return a; }, {});
      return json({ ok: !erro, loja, de, dias, erro, devolucoes: todos.length, por_status: conta("status"), por_motivo: conta("reason"), amostra: todos.slice(0, 3).map((x: any) => ({ return_sn: x.return_sn, order_sn: x.order_sn, status: x.status, reason: x.reason, refund_amount: x.refund_amount, needs_logistics: x.needs_logistics, create_time: x.create_time })) });
    }
    if (modulo === "sonda-pedido") {
      const sn = (u.searchParams.get("order_sn") ?? "").trim();
      const c = await ctxShopee(LOJAS[loja]);
      const det = await sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: sn, response_optional_fields: "order_status,cancel_by,cancel_reason,buyer_cancel_reason,package_list,shipping_carrier,total_amount,pay_time,create_time,update_time" });
      const o = det?.response?.order_list?.[0] ?? null;
      const tr = await sGet(c, "/api/v2/logistics/get_tracking_info", { order_sn: sn });
      const es = await sGet(c, "/api/v2/payment/get_escrow_detail", { order_sn: sn });
      const inc = es?.response?.order_income ?? {};
      const naoZero: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(inc)) if ((typeof v === "number" && v !== 0) || (typeof v === "string" && v)) naoZero[k] = v;
      return json({ loja, order_sn: sn, detalhe_erro: det?.error || null, pedido: o && { status: o.order_status, cancel_by: o.cancel_by, cancel_reason: o.cancel_reason, buyer_cancel_reason: o.buyer_cancel_reason, carrier: o.shipping_carrier, total: o.total_amount, criado: o.create_time, atualizado: o.update_time, pacotes: (o.package_list ?? []).map((p: any) => ({ logistics_status: p.logistics_status, carrier: p.shipping_carrier })) },
        rastreio_erro: tr?.error || null, rastreio: (tr?.response?.tracking_info ?? []).map((e: any) => [diaBRT(Number(e.update_time)), e.logistics_status, e.description]), rastreio_status: tr?.response?.logistics_status ?? null,
        escrow_erro: es?.error || null, escrow: naoZero });
    }
    if (modulo === "sonda-carteira") {
      const de = u.searchParams.get("de") ?? "";
      const c = await ctxShopee(LOJAS[loja]);
      const r = await sGet(c, "/api/v2/payment/get_wallet_transaction_list", { page_no: "0", page_size: "100", create_time_from: String(inicioBRT(de)), create_time_to: String(inicioBRT(somaDias(de, 14))) });
      const lista = r?.response?.transaction_list ?? [];
      const conta = lista.reduce((a: Record<string, number>, x: any) => { const v = String(x.transaction_type ?? ""); a[v] = (a[v] ?? 0) + 1; return a; }, {});
      return json({ loja, de, erro: r?.error || null, mensagem: r?.message || null, n: lista.length, mais: r?.response?.more ?? null, por_tipo: conta, amostra: lista.filter((x: any) => /lost|perdid|compens|adjust/i.test(JSON.stringify(x))).slice(0, 5) });
    }

    // v4 (09/dez/2026) — levantamento de pedidos reembolsados SEM o produto voltar, desde 2021.
    // Uma janela de 15 dias por chamada (devoluções CRIADAS na janela): detalhe do pedido (situação do pacote),
    // repasse (escrow: reembolso descontado e ajuste/compensação) e rastreio. Grava o resultado em
    // debug_fulfillment (modulo 'shopee-perdas-hist', etapa '<loja>:<de>'), substituindo a janela. Só LÊ na Shopee.
    // v5 (09/dez/2026) — devoluções COM o produto voltando (e as que não terminaram): detalhe da devolução
    // (situação da logística reversa, rastreio da volta, prazo) e o repasse do pedido. etapa '<loja>:<de>[:Nd]'.
    if (modulo === "perdas-dev2") {
      const de = u.searchParams.get("de") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de)) return json({ ok: false, erro: "informe de=YYYY-MM-DD" }, 400);
      const dias = Math.min(15, Math.max(1, Number(u.searchParams.get("dias") ?? 15)));
      const c = await ctxShopee(LOJAS[loja]);
      const prazo = Date.now() + 42_000;
      const ini = inicioBRT(de), fim = inicioBRT(somaDias(de, dias)) - 1;
      const rets: any[] = [];
      for (let p = 0; p < 40; p++) {
        const r = await sGet(c, "/api/v2/returns/get_return_list", { page_no: String(p), page_size: "50", create_time_from: String(ini), create_time_to: String(fim) });
        if (r?.error) return json({ ok: false, de, erro: `devoluções: ${r.error} ${r.message ?? ""}`.trim() }, 502);
        rets.push(...(r?.response?.return ?? []));
        if (!r?.response?.more) break;
      }
      const finais = ["ACCEPTED", "REFUND_PAID", "COMPLETED", "CANCELLED", "CLOSED"];
      const alvo = rets.filter((x) => x.needs_logistics === true && String(x.status) !== "CANCELLED" && String(x.status) !== "CLOSED" || !finais.includes(String(x.status)));
      const det = new Map<string, any>();
      for (let i = 0; i < alvo.length; i += 8) {
        if (Date.now() > prazo - 14_000) break;
        const rs = await Promise.all(alvo.slice(i, i + 8).map((x) => sGet(c, "/api/v2/returns/get_return_detail", { return_sn: String(x.return_sn) })));
        rs.forEach((r, k) => { if (!r?.error) det.set(String(alvo[i + k].return_sn), r?.response ?? {}); });
      }
      // rastreio da volta só de quem não chegou
      const voltas = new Map<string, any>();
      const naoChegou = alvo.filter((x) => { const d = det.get(String(x.return_sn)); return d && d.logistics_status && d.logistics_status !== "LOGISTICS_DELIVERY_DONE"; });
      for (let i = 0; i < naoChegou.length; i += 8) {
        if (Date.now() > prazo - 8_000) break;
        const rs = await Promise.all(naoChegou.slice(i, i + 8).map((x) => sGet(c, "/api/v2/returns/get_reverse_tracking_info", { return_sn: String(x.return_sn) })));
        rs.forEach((r, k) => { if (!r?.error) voltas.set(String(naoChegou[i + k].return_sn), r?.response ?? {}); });
      }
      const sns = [...new Set(alvo.map((x) => String(x.order_sn)))];
      const esc = new Map<string, any>();
      for (let i = 0; i < sns.length; i += 50) {
        if (Date.now() > prazo - 3_000) break;
        const r = await sPost(c, "/api/v2/payment/get_escrow_detail_batch", { order_sn_list: sns.slice(i, i + 50) });
        const resp = r?.response; const its: any[] = Array.isArray(resp) ? resp : (resp?.escrow_detail_list ?? resp?.list ?? []);
        for (const it of its) { const d = it?.escrow_detail ?? it; if (d?.order_sn && d?.order_income) esc.set(String(d.order_sn), d.order_income); }
      }
      const N = (v: any) => (v == null || v === "" ? null : Number(v));
      const linhas = alvo.map((x) => {
        const d = det.get(String(x.return_sn)); const v = voltas.get(String(x.return_sn)); const e = esc.get(String(x.order_sn));
        const evs: any[] = v?.tracking_info ?? [];
        const ult = evs[0];
        return {
          return_sn: String(x.return_sn), order_sn: String(x.order_sn), status: x.status, motivo: x.reason, criada: diaBRT(Number(x.create_time)),
          atualizada: x.update_time ? diaBRT(Number(x.update_time)) : null, reembolso: N(x.refund_amount), com_logistica: x.needs_logistics ?? null,
          texto: String(x.text_reason ?? "").slice(0, 140),
          ret_logistica: d?.logistics_status ?? null, ret_rastreio: d?.tracking_number ?? null,
          ret_prazo_vendedor: Number(d?.return_seller_due_date) > 0 ? diaBRT(Number(d.return_seller_due_date)) : null,
          ret_comp: d?.seller_compensation ? { status: d.seller_compensation.seller_compensation_status ?? null, valor: N(d.seller_compensation.seller_compensation_amount ?? d.seller_compensation.amount) } : null,
          itens: (d?.item ?? []).map((it: any) => `${it.variation_sku || it.item_sku || "?"} x${it.amount} ${String(it.name ?? "").slice(0, 60)}`).join(" + "),
          volta_status: v?.reverse_logistics_status ?? null, volta_n: evs.length,
          volta_ult: ult ? [diaBRT(Number(ult.update_time)), String(ult.tracking_description ?? ult.description ?? "").slice(0, 100)] : null,
          esc: e ? { escrow: N(e.escrow_amount), reembolso_vendedor: N(e.seller_return_refund), ajuste: N(e.total_adjustment_amount), frete_reverso: N(e.reverse_shipping_fee) } : null,
        };
      });
      const faltou = { detalhe: alvo.length - det.size, escrow: sns.length - esc.size, volta: naoChegou.length - voltas.size };
      const etapa = `${loja}:${de}` + (dias === 15 ? "" : `:${dias}d`);
      await db.from("debug_fulfillment").delete().eq("modulo", "shopee-perdas-dev2").eq("etapa", etapa);
      const ins = await db.from("debug_fulfillment").insert({ modulo: "shopee-perdas-dev2", etapa, status_http: faltou.detalhe || faltou.escrow || faltou.volta ? 206 : 200, resultado: { loja, de, dias, devolucoes: rets.length, alvo: alvo.length, faltou, linhas } });
      return json({ ok: !ins.error, de, dias, devolucoes: rets.length, alvo: alvo.length, faltou, banco: ins.error?.message ?? null });
    }
    // v5 — pedidos que nunca terminaram (SHIPPED, PROCESSED, TO_RETURN, IN_CANCEL) e os CANCELADOS depois de coletados.
    if (modulo === "perdas-travados") {
      const de = u.searchParams.get("de") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de)) return json({ ok: false, erro: "informe de=YYYY-MM-DD" }, 400);
      const dias = Math.min(15, Math.max(1, Number(u.searchParams.get("dias") ?? 15)));
      const c = await ctxShopee(LOJAS[loja]);
      const prazo = Date.now() + 42_000;
      const ini = inicioBRT(de), fim = inicioBRT(somaDias(de, dias)) - 1;
      // READY_TO_SHIP e INVOICE_PENDING ignoram o período na API (devolvem os pedidos de hoje): ficam de fora
      const STATUS = ["SHIPPED", "PROCESSED", "IN_CANCEL", "CANCELLED"];
      const errosLista: string[] = [];
      const lista: { sn: string; st: string }[] = [];
      for (const st of STATUS) {
        let cursor = "";
        for (let p = 0; p < 30; p++) {
          const r = await sGet(c, "/api/v2/order/get_order_list", { time_range_field: "create_time", time_from: String(ini), time_to: String(fim), page_size: "100", cursor, order_status: st });
          if (r?.error) { errosLista.push(`${st}: ${r.error} ${r.message ?? ""}`.trim()); break; }
          for (const o of r?.response?.order_list ?? []) lista.push({ sn: String(o.order_sn), st });
          if (!r?.response?.more) break;
          cursor = String(r.response.next_cursor ?? ""); if (!cursor) break;
        }
      }
      const ped = new Map<string, any>();
      const sns0 = [...new Set(lista.map((x) => x.sn))];
      const lotesP: string[][] = []; for (let i = 0; i < sns0.length; i += 50) lotesP.push(sns0.slice(i, i + 50));
      for (let i = 0; i < lotesP.length; i += 4) {
        if (Date.now() > prazo - 16_000) break;
        const rs = await Promise.all(lotesP.slice(i, i + 4).map((l) => sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: l.join(","), response_optional_fields: "order_status,package_list,item_list,total_amount,shipping_carrier,create_time,update_time,pay_time,cancel_by,cancel_reason,buyer_cancel_reason" })));
        for (const r of rs) { if (r?.error) continue; for (const o of r?.response?.order_list ?? []) ped.set(String(o.order_sn), o); }
      }
      // cancelado só interessa se o pacote chegou a ser coletado (perdido, falha, coletado)
      const coletado = (o: any) => /PICKUP_DONE|DELIVERY_FAILED|LOST|DELIVERY_DONE/.test(String(o?.package_list?.[0]?.logistics_status ?? ""));
      const alvo = sns0.filter((sn) => { const o = ped.get(sn); return o && (o.order_status !== "CANCELLED" || coletado(o)); });
      const esc = new Map<string, any>();
      for (let i = 0; i < alvo.length; i += 50) {
        if (Date.now() > prazo - 10_000) break;
        const r = await sPost(c, "/api/v2/payment/get_escrow_detail_batch", { order_sn_list: alvo.slice(i, i + 50) });
        const resp = r?.response; const its: any[] = Array.isArray(resp) ? resp : (resp?.escrow_detail_list ?? resp?.list ?? []);
        for (const it of its) { const d = it?.escrow_detail ?? it; if (d?.order_sn && d?.order_income) esc.set(String(d.order_sn), d.order_income); }
      }
      const trk = new Map<string, any>();
      for (let i = 0; i < alvo.length; i += 8) {
        if (Date.now() > prazo - 4_000) break;
        const rs = await Promise.all(alvo.slice(i, i + 8).map((sn) => sGet(c, "/api/v2/logistics/get_tracking_info", { order_sn: sn })));
        rs.forEach((r, k) => { if (!r?.error) trk.set(alvo[i + k], r?.response ?? {}); });
      }
      const N = (v: any) => (v == null || v === "" ? null : Number(v));
      const linhas = alvo.map((sn) => {
        const o = ped.get(sn); const e = esc.get(sn); const t = trk.get(sn); const evs: any[] = t?.tracking_info ?? []; const ult = evs[0];
        return {
          order_sn: sn, status: o.order_status, pedido_dia: diaBRT(Number(o.create_time)), atualizado: o.update_time ? diaBRT(Number(o.update_time)) : null,
          pago: o.pay_time ? diaBRT(Number(o.pay_time)) : null, total: N(o.total_amount), pacote: o.package_list?.[0]?.logistics_status ?? null,
          transportadora: o.shipping_carrier ?? o.package_list?.[0]?.shipping_carrier ?? null, cancel_by: o.cancel_by || null,
          cancel_motivo: String(o.cancel_reason || o.buyer_cancel_reason || "").slice(0, 100) || null,
          itens: (o.item_list ?? []).map((it: any) => `${it.model_sku || it.item_sku || "?"} x${it.model_quantity_purchased} ${String(it.item_name ?? "").slice(0, 60)}`).join(" + "),
          esc: e ? { escrow: N(e.escrow_amount), reembolso_vendedor: N(e.seller_return_refund), ajuste: N(e.total_adjustment_amount), custo: N(e.original_cost_of_goods_sold) } : null,
          rastreio_status: t?.logistics_status ?? null, rastreio_n: evs.length,
          ult_evento: ult ? [diaBRT(Number(ult.update_time)), ult.logistics_status, String(ult.description ?? "").slice(0, 100)] : null,
        };
      });
      const porStatus: Record<string, number> = {};
      for (const x of lista) porStatus[x.st] = (porStatus[x.st] ?? 0) + 1;
      const faltou = { pedido: sns0.length - ped.size, escrow: alvo.length - esc.size, rastreio: alvo.length - trk.size, lista: errosLista.length };
      const etapa = `${loja}:${de}` + (dias === 15 ? "" : `:${dias}d`);
      await db.from("debug_fulfillment").delete().eq("modulo", "shopee-perdas-travados").eq("etapa", etapa);
      const ins = await db.from("debug_fulfillment").insert({ modulo: "shopee-perdas-travados", etapa, status_http: faltou.pedido || faltou.escrow || faltou.rastreio || faltou.lista ? 206 : 200, resultado: { loja, de, dias, por_status: porStatus, alvo: alvo.length, faltou, erros_lista: errosLista, linhas } });
      return json({ ok: !ins.error, de, dias, por_status: porStatus, alvo: alvo.length, faltou, erros_lista: errosLista, banco: ins.error?.message ?? null });
    }

    if (modulo === "perdas-hist") {
      const de = u.searchParams.get("de") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de)) return json({ ok: false, erro: "informe de=YYYY-MM-DD" }, 400);
      const c = await ctxShopee(LOJAS[loja]);
      const prazo = Date.now() + 42_000;
      const dias = Math.min(15, Math.max(1, Number(u.searchParams.get("dias") ?? 15)));
      const t0 = Date.now();
      const ini = inicioBRT(de), fim = inicioBRT(somaDias(de, dias)) - 1;
      const rets: any[] = [];
      for (let p = 0; p < 40; p++) {
        const r = await sGet(c, "/api/v2/returns/get_return_list", { page_no: String(p), page_size: "50", create_time_from: String(ini), create_time_to: String(fim) });
        if (r?.error) return json({ ok: false, de, erro: `devoluções: ${r.error} ${r.message ?? ""}`.trim() }, 502);
        rets.push(...(r?.response?.return ?? []));
        if (!r?.response?.more) break;
      }
      const porStatus: Record<string, number> = {};
      for (const x of rets) porStatus[String(x.status)] = (porStatus[String(x.status)] ?? 0) + 1;
      const reemb = rets.filter((x) => ["ACCEPTED", "REFUND_PAID", "COMPLETED"].includes(String(x.status)));
      const sns = [...new Set(reemb.map((x) => String(x.order_sn)))];
      const lotes: string[][] = []; for (let i = 0; i < sns.length; i += 50) lotes.push(sns.slice(i, i + 50));
      // detalhe do pedido
      const ped = new Map<string, any>();
      for (const l of lotes) {
        const r = await sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: l.join(","), response_optional_fields: "order_status,package_list,item_list,total_amount,shipping_carrier,create_time,update_time" });
        if (r?.error) return json({ ok: false, de, erro: `pedido: ${r.error} ${r.message ?? ""}`.trim() }, 502);
        for (const o of r?.response?.order_list ?? []) ped.set(String(o.order_sn), o);
      }
      const tPedido = Date.now() - t0;
      // repasse (escrow): em lote de 50; o que o lote não trouxer vai 1 a 1
      const esc = new Map<string, any>();
      for (const l of lotes) {
        if (Date.now() > prazo - 10_000) break;
        const r = await sPost(c, "/api/v2/payment/get_escrow_detail_batch", { order_sn_list: l });
        const resp = r?.response; const its: any[] = Array.isArray(resp) ? resp : (resp?.escrow_detail_list ?? resp?.list ?? []);
        for (const it of its) { const d = it?.escrow_detail ?? it; if (d?.order_sn && d?.order_income) esc.set(String(d.order_sn), d.order_income); }
      }
      const semEsc = sns.filter((sn) => !esc.has(sn));
      for (let i = 0; i < semEsc.length; i += 8) {
        if (Date.now() > prazo - 8_000) break;
        const rs = await Promise.all(semEsc.slice(i, i + 8).map((sn) => sGet(c, "/api/v2/payment/get_escrow_detail", { order_sn: sn })));
        rs.forEach((r, k) => { if (!r?.error) esc.set(semEsc[i + k], r?.response?.order_income ?? {}); });
      }
      const tEscrow = Date.now() - t0;
      // rastreio só de quem não foi entregue
      const trk = new Map<string, any>();
      const semEntrega = sns.filter((sn) => { const pk = ped.get(sn)?.package_list?.[0]?.logistics_status; return pk && pk !== "LOGISTICS_DELIVERY_DONE"; });
      for (let i = 0; i < semEntrega.length; i += 8) {
        if (Date.now() > prazo - 4_000) break;
        const rs = await Promise.all(semEntrega.slice(i, i + 8).map((sn) => sGet(c, "/api/v2/logistics/get_tracking_info", { order_sn: sn })));
        rs.forEach((r, k) => { if (!r?.error) trk.set(semEntrega[i + k], r?.response ?? {}); });
      }
      const N = (v: any) => (v == null || v === "" ? null : Number(v));
      const linhas = reemb.map((x) => {
        const sn = String(x.order_sn); const o = ped.get(sn); const e = esc.get(sn); const t = trk.get(sn);
        const evs: any[] = t?.tracking_info ?? [];
        const ult = evs[0];
        const devolvido = evs.find((ev) => /RETURNED|DELIVERED_TO_SELLER/i.test(String(ev.logistics_status)) || /^Pedido devolvido|devolvido ao (vendedor|remetente)/i.test(String(ev.description)));
        const perdido = evs.find((ev) => /LOST/i.test(String(ev.logistics_status)) || /extraviad|descartad|perdid/i.test(String(ev.description)));
        return {
          return_sn: String(x.return_sn), order_sn: sn, status: x.status, motivo: x.reason, texto: String(x.text_reason ?? "").slice(0, 160),
          reembolso: N(x.refund_amount), com_logistica: x.needs_logistics ?? null, criada: diaBRT(Number(x.create_time)),
          pedido_status: o?.order_status ?? null, pedido_dia: o?.create_time ? diaBRT(Number(o.create_time)) : null, total: N(o?.total_amount),
          pacote: o?.package_list?.[0]?.logistics_status ?? null, transportadora: o?.shipping_carrier ?? o?.package_list?.[0]?.shipping_carrier ?? null,
          itens: (o?.item_list ?? []).map((it: any) => `${it.model_sku || it.item_sku || "?"} x${it.model_quantity_purchased} ${String(it.item_name ?? "").slice(0, 60)}`).join(" + "),
          esc: e ? { escrow: N(e.escrow_amount), apos_ajuste: N(e.escrow_amount_after_adjustment), ajuste: N(e.total_adjustment_amount), reembolso_vendedor: N(e.seller_return_refund), custo: N(e.original_cost_of_goods_sold), pago_comprador: N(e.buyer_total_amount), frete_reverso: N(e.reverse_shipping_fee) } : null,
          rastreio_status: t?.logistics_status ?? null, rastreio_n: evs.length,
          ult_evento: ult ? [diaBRT(Number(ult.update_time)), ult.logistics_status, String(ult.description ?? "").slice(0, 100)] : null,
          devolvido_em: devolvido ? diaBRT(Number(devolvido.update_time)) : null, perdido_em: perdido ? diaBRT(Number(perdido.update_time)) : null,
          coletado: evs.some((ev) => /PICKED_UP/i.test(String(ev.logistics_status))),
        };
      });
      const faltou = { escrow: sns.length - esc.size, rastreio: semEntrega.length - trk.size, pedido: sns.length - ped.size };
      const tempos = { pedido_ms: tPedido, escrow_ms: tEscrow, total_ms: Date.now() - t0 };
      const etapa = `${loja}:${de}` + (dias === 15 ? "" : `:${dias}d`);
      await db.from("debug_fulfillment").delete().eq("modulo", "shopee-perdas-hist").eq("etapa", etapa);
      const ins = await db.from("debug_fulfillment").insert({ modulo: "shopee-perdas-hist", etapa, status_http: faltou.escrow || faltou.rastreio || faltou.pedido ? 206 : 200, resultado: { loja, de, dias, devolucoes: rets.length, por_status: porStatus, reembolsadas: reemb.length, faltou, linhas } });
      return json({ ok: !ins.error, de, dias, devolucoes: rets.length, reembolsadas: reemb.length, faltou, tempos, banco: ins.error?.message ?? null });
    }
    // carteira: lançamentos que não são o repasse normal (compensação, ajuste, Acelera, reembolso), por janela de 15 dias
    if (modulo === "perdas-carteira") {
      const de = u.searchParams.get("de") ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de)) return json({ ok: false, erro: "informe de=YYYY-MM-DD" }, 400);
      const pag0 = Math.max(0, Number(u.searchParams.get("pagina") ?? 0));
      const c = await ctxShopee(LOJAS[loja]);
      const prazo = Date.now() + 40_000;
      const ini = inicioBRT(de), fim = inicioBRT(somaDias(de, 15)) - 1;
      const keep: any[] = []; let lidos = 0; let p = pag0; let mais = false; const tipos: Record<string, number> = {};
      for (; p < pag0 + 200; p++) {
        if (Date.now() > prazo) { mais = true; break; }
        const r = await sGet(c, "/api/v2/payment/get_wallet_transaction_list", { page_no: String(p), page_size: "100", create_time_from: String(ini), create_time_to: String(fim) });
        if (r?.error) return json({ ok: false, de, pagina: p, erro: `${r.error} ${r.message ?? ""}`.trim() }, 502);
        const l = r?.response?.transaction_list ?? []; lidos += l.length;
        for (const t of l) {
          const tp = String(t.transaction_type ?? ""); tipos[tp] = (tipos[tp] ?? 0) + 1;
          if (/^(ESCROW_VERIFIED_ADD|WITHDRAWAL_|SPM_)/.test(tp)) continue;
          keep.push({ id: String(t.transaction_id), tipo: tp, valor: Number(t.amount), dia: diaBRT(Number(t.create_time)), order_sn: t.order_sn || null, desc: String(t.description || t.reason || "").slice(0, 140) });
        }
        if (!r?.response?.more) { p++; break; }
        if (p === pag0 + 199) mais = true;
      }
      const etapa = `${loja}:${de}:p${pag0}`;
      await db.from("debug_fulfillment").delete().eq("modulo", "shopee-perdas-carteira").eq("etapa", etapa);
      const ins = await db.from("debug_fulfillment").insert({ modulo: "shopee-perdas-carteira", etapa, status_http: 200, resultado: { loja, de, pagina_ini: pag0, pagina_fim: p, mais, lidos, tipos, lancamentos: keep } });
      return json({ ok: !ins.error, de, lidos, guardados: keep.length, mais, proxima_pagina: mais ? p : null, tipos, banco: ins.error?.message ?? null });
    }

    if (!ALVO[loja]) return json({ ok: false, erro: `a carga não está ligada para a loja ${loja}` }, 400);
    const shop = LOJAS[loja];
    if (modulo === "status") {
      const pend = await pendentes(loja);
      const { data } = await db.from("shopee_vendas_dia_estado").select("dia, erro").eq("shop_id", shop).is("concluido_em", null).not("erro", "is", null).order("dia", { ascending: false }).limit(10);
      return json({ ok: true, loja, alvo: ALVO[loja], faltam: pend.length, proximo: pend[0] ?? null, com_erro: data ?? [] });
    }
    if (modulo !== "rodar") return json({ ok: false, erro: "modulo inválido (status | rodar | sonda)" }, 400);

    const prazo = Date.now() + ORCAMENTO_MS;
    const c = await ctxShopee(shop);
    const pend = await pendentes(loja);
    const feitos: unknown[] = [];
    let denso = false;
    while (pend.length && Date.now() < prazo - 5000) {
      const fim = pend[0];
      // bloco de dias pendentes consecutivos que termina em `fim` (até 15)
      let n = 1; while (n < 15 && pend[n] === somaDias(fim, -n)) n++;
      if (!denso && n > 1) {
        const ini = somaDias(fim, -(n - 1));
        const l = await listar(c, ini, fim, 1, prazo);
        if (l.erro) { if (l.erro !== "tempo") { await marcarErro(shop, fim, l.erro); feitos.push({ dia: fim, erro: l.erro }); } break; }
        if (!l.mais) {
          const d = await detalhar(c, l.sns, prazo);
          if (d.erro) { if (d.erro !== "tempo") { await marcarErro(shop, fim, d.erro); feitos.push({ dia: fim, erro: d.erro }); } break; }
          const dias = pend.slice(0, n);
          const e = await gravar(shop, dias, d.peds);
          if (e) { feitos.push({ de: ini, ate: fim, erro: e }); break; }
          pend.splice(0, n); feitos.push({ de: ini, ate: fim, pedidos: l.sns.length });
          continue;
        }
        denso = true;
      }
      // período de muito movimento: até 4 dias ao mesmo tempo, um dia por vez em cada linha
      const lote = pend.slice(0, 4);
      const rs = await Promise.all(lote.map(async (dia): Promise<{ dia: string; pedidos?: number; erro?: string; banco?: boolean }> => {
        const l = await listar(c, dia, dia, 40, prazo);
        if (l.erro || l.mais) return { dia, erro: l.erro ?? "mais de 4.000 pedidos no dia" };
        const d = await detalhar(c, l.sns, prazo);
        if (d.erro) return { dia, erro: d.erro };
        const e = await gravar(shop, [dia], d.peds);
        return e ? { dia, erro: e, banco: true } : { dia, pedidos: l.sns.length };
      }));
      let parar = false;
      for (const r of rs) {
        if (r.erro === "tempo") { parar = true; continue; }
        if (r.erro) { if (r.banco) parar = true; else await marcarErro(shop, r.dia, r.erro); }
        feitos.push(r);
        const i = pend.indexOf(r.dia); if (i >= 0 && !r.banco) pend.splice(i, 1);
      }
      if (parar) break;
    }
    return json({ ok: true, loja, feitos, faltam: pend.length });
  } catch (e) {
    return json({ ok: false, erro: String((e as Error)?.message ?? e) }, 500);
  }
});
