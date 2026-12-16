// Edge Function: shopee-ads-loja v2 (16/dez/2026) — gasto de ADS que NÃO está nas campanhas por produto.
//
// Motivo (dono): o Kit Esmectita da Bumi (50955595140) aparecia com ADS zero, mas gasta. O total diário da loja
// (shopee_ads_diario) da Bumi passa ~R$ 90/dia da soma das campanhas (shopee_ads_campanha): é a campanha GMV Max de
// LOJA ("GMS"), que não vem em get_product_level_campaign_id_list. Só LÊ a Shopee.
//   ?modulo=sonda&loja=ottz|svl&caminho=item|campanha[&de=DD-MM-YYYY&ate=DD-MM-YYYY][&metodo=GET|POST][&campanha=][&limit=]
//   ?modulo=capturar&loja=[&dias=4 | &de=AAAA-MM-DD&ate=AAAA-MM-DD] → grava shopee_ads_extra_diario (docs/metas-e-precos.sql):
//     GMV Max da loja por anúncio e dia + anúncio em grupo (shopee_ads_grupo: a Shopee não lista essas campanhas, o número
//     vem da tela do Seller Center; grupo com vários anúncios divide igual). Só leitura na Shopee; idempotente; para aos 24 s.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const HOST = "https://partner.shopeemobile.com";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const LOJAS: Record<string, number> = { ottz: 522186766, svl: 759046323 };
const CAMINHOS: Record<string, string> = {
  item: "/api/v2/ads/get_gms_item_performance",
  campanha: "/api/v2/ads/get_gms_campaign_performance",
};

async function hmac(msg: string, key: string) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)))).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// deno-lint-ignore no-explicit-any
async function chamar(sb: any, shop: number, caminho: string, metodo: string, params: Record<string, unknown>) {
  const { data, error } = await sb.from("oauth_tokens_shopee").select("partner_id, access_token, expires_at").eq("shop_id", shop).single();
  if (error || !data) throw new Error("token da loja não encontrado");
  if (new Date(data.expires_at) < new Date()) throw new Error("token da loja vencido");
  const pid = Number(data.partner_id);
  const key = (Deno.env.get(pid === 2037384 ? "SHOPEE_PARTNER_KEY_SVL" : "SHOPEE_PARTNER_KEY") || "").trim();
  const ts = Math.floor(Date.now() / 1000);
  const u = new URL(HOST + caminho);
  const q: Record<string, unknown> = { partner_id: pid, timestamp: ts, access_token: data.access_token, shop_id: shop, sign: await hmac(`${pid}${caminho}${ts}${data.access_token}${shop}`, key) };
  if (metodo === "GET") Object.assign(q, params);
  for (const [k, v] of Object.entries(q)) if (v != null && v !== "") u.searchParams.set(k, String(v));
  const r = await fetch(u, metodo === "POST" ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) } : {});
  const t = await r.text();
  try { return { http: r.status, ...JSON.parse(t) }; } catch { return { http: r.status, texto: t.slice(0, 400) }; }
}

const br = (iso: string) => iso.split("-").reverse().join("-");
const maisDias = (iso: string, n: number) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const espera = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function capturar(shop: number, p: URLSearchParams) {
  const t0 = Date.now();
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ontem = maisDias(new Date(Date.now() - 3 * 36e5).toISOString().slice(0, 10), -1);
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const ate = iso.test(p.get("ate") || "") ? p.get("ate")! : ontem;
  const de = iso.test(p.get("de") || "") ? p.get("de")! : maisDias(ate, 1 - Math.min(31, Math.max(1, Number(p.get("dias") || 4))));
  const { data: grupos, error: eg } = await sb.from("shopee_ads_grupo").select("campaign_id, item_ids").eq("shop_id", shop).eq("ativo", true);
  const seco = p.get("dry") === "1"; // só lê a Shopee e soma, não grava
  if (eg && !seco) throw new Error("shopee_ads_grupo: " + eg.message);
  const lista = eg ? [{ campaign_id: Number(p.get("grupo") || 0), item_ids: p.get("grupo") ? [Number(p.get("item") || 1)] : [] }] : (grupos ?? []);
  const erros: string[] = []; let linhas = 0; let gasto = 0; let parou: string | null = null;
  // deno-lint-ignore no-explicit-any
  const pedir = async (cam: string, met: string, par: Record<string, unknown>): Promise<any> => {
    // deno-lint-ignore no-explicit-any
    let r: any;
    for (let i = 0; i < 3; i++) { r = await chamar(sb, shop, cam, met, par); if (!r.error && r.http === 200) return r; if (!/rate|limit|internal|timeout/i.test(String(r.error) + r.message)) break; await espera(1200 * (i + 1)); }
    throw new Error(String(r?.error || r?.http) + " " + String(r?.message || "").slice(0, 160));
  };
  // anúncio em grupo: uma chamada cobre o período inteiro
  // deno-lint-ignore no-explicit-any
  const porDia = new Map<string, any[]>();
  for (const g of lista) {
    const itens = (g.item_ids ?? []) as number[];
    if (!itens.length) continue;
    try {
      const r = await pedir("/api/v2/ads/get_product_campaign_daily_performance", "GET", { start_date: br(de), end_date: br(ate), campaign_id_list: g.campaign_id });
      // deno-lint-ignore no-explicit-any
      const camps = (Array.isArray(r.response) ? r.response : [r.response]).flatMap((x: any) => x?.campaign_list ?? []);
      // deno-lint-ignore no-explicit-any
      for (const m of camps.flatMap((c: any) => c.metrics_list ?? [])) {
        const dia = br(String(m.date));
        for (const it of itens) {
          const q = itens.length; const l = porDia.get(dia) ?? []; porDia.set(dia, l);
          if (Number(m.expense) > 0 || Number(m.impression) > 0) l.push({ shop_id: shop, item_id: it, data: dia, tipo: "grupo", campaign_id: Number(g.campaign_id), gasto: Number(m.expense || 0) / q, impressoes: Math.round(Number(m.impression || 0) / q), cliques: Math.round(Number(m.clicks || 0) / q), gmv: Number(m.broad_gmv || 0) / q, pedidos: Math.round(Number(m.broad_order || 0) / q) });
        }
      }
    } catch (e) { erros.push("grupo " + g.campaign_id + ": " + (e as Error).message); }
  }
  for (let dia = de; dia <= ate; dia = maisDias(dia, 1)) {
    if (Date.now() - t0 > 24000) { parou = dia; break; }
    try {
      // deno-lint-ignore no-explicit-any
      const reg: any[] = porDia.get(dia) ?? [];
      for (let off = 0; off < 1000; off += 100) {
        const r = await pedir(CAMINHOS.item, "POST", { start_date: br(dia), end_date: br(dia), offset: off, limit: 100 });
        for (const x of r.response?.result_list ?? []) {
          const m = x.report ?? {};
          if (Number(m.expense) > 0 || Number(m.impression) > 0) reg.push({ shop_id: shop, item_id: x.item_id, data: dia, tipo: "gmv_loja", campaign_id: 0, gasto: Number(m.expense || 0), impressoes: Number(m.impression || 0), cliques: Number(m.clicks || 0), gmv: Number(m.broad_gmv || 0), pedidos: Number(m.broad_order || 0) });
        }
        if (!r.response?.has_next_page) break;
      }
      const agora = new Date().toISOString();
      if (reg.length && !seco) { const { error } = await sb.from("shopee_ads_extra_diario").upsert(reg.map((x) => ({ ...x, atualizado_em: agora }))); if (error) throw new Error("gravar: " + error.message); }
      linhas += reg.length; gasto += reg.reduce((s, x) => s + x.gasto, 0);
      await espera(250);
    } catch (e) { erros.push(dia + ": " + (e as Error).message); if (erros.length > 4) { parou = dia; break; } }
  }
  return { ok: !erros.length, shop, de, ate, linhas, gasto: Math.round(gasto * 100) / 100, parou_em: parou, erros, ms: Date.now() - t0 };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const p = new URL(req.url).searchParams;
  const shop = LOJAS[p.get("loja") || "svl"];
  if (p.get("modulo") === "capturar") {
    if (!shop) return json({ ok: false, erro: "loja inválida" }, 400);
    try { return json(await capturar(shop, p)); } catch (e) { return json({ ok: false, erro: (e as Error).message }, 500); }
  }
  const caminho = CAMINHOS[p.get("caminho") || "campanha"];
  if (!shop || !caminho) return json({ ok: false, erro: "loja ou caminho inválido" }, 400);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const params: Record<string, unknown> = { start_date: p.get("de"), end_date: p.get("ate") };
  if (p.get("campanha")) params.campaign_id = Number(p.get("campanha"));
  if (caminho.includes("item")) { params.offset = Number(p.get("offset") || 0); params.limit = Number(p.get("limit") || 50); }
  try { return json({ ok: true, params, resposta: await chamar(sb, shop, caminho, p.get("metodo") === "GET" ? "GET" : "POST", params) }); }
  catch (e) { return json({ ok: false, erro: (e as Error).message }, 500); }
});
