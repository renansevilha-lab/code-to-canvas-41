// ============================================================================
// Edge Function: separacao-excesso-peso v1 (30/nov/2026) — Separação
// ----------------------------------------------------------------------------
// Pedido do dono: botão "Reportar excesso de peso" — pedido que passou do peso permitido no canal — e alterar
// o anúncio na Shopee / no Mercado Livre para não acontecer de novo.
// Por que acontece (98 de 107 pedidos, com o peso do anúncio lido em 30/nov; ver CLAUDE.md §5.5.1.1): a Shopee soma o peso DECLARADO no anúncio (o da
// variação, quando há) e só oferece o envio se a soma cabe no limite do canal (get_channel_list: Entrega Rápida
// 10 kg, Turbo 18, Xpress/Retirada 30). Anúncio declarando menos que o real = carrinho acima do limite.
// A correção é pôr no anúncio o peso REAL (cadastro; kit = soma da composição). Só AUMENTA, nunca diminui.
// TRAVA: areia cujo peso no cadastro não bate com o do nome (15679 "4kg" com 2 kg no espelho) fica SEM peso real
// e não é corrigida — acertar no Tiny e reler (produtos-peso?modulo=sku&sku=X).
//
//   POST {modulo:"previa",   separacao_ids}              → por pedido: envio, limite, peso real × somado no anúncio. Só lê.
//   POST {modulo:"reportar", separacao_ids, observacao}  → grava em separacao_log ('excesso_peso', 1 por pedido) e
//                                                          avisa no Discord (canal pedidos) só dos pedidos novos.
//   POST {modulo:"lista"}                                → anúncios reportados (120 dias) e a situação de cada um.
//   POST {modulo:"anuncio",  chave}                      → o anúncio AO VIVO: peso de hoje × real, e o que muda.
//   POST {modulo:"corrigir", chave, modelos, confirmar}  → grava o peso real. Uma chamada, sem repetir; relê depois.
//   POST {modulo:"resolver", chave, observacao}          → "resolvi pelo painel" (não escreve no marketplace).
// Acesso: sessão de usuário; galpao (ou ia) lê e reporta; corrigir/resolver = módulo ia (o mesmo dos anúncios).
// Sem tabela nova: reportes e resoluções são eventos de separacao_log. Cada escrita vai a debug_fulfillment
// (modulo 'excesso-peso').
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const db = createClient(SB_URL, SRK);
const HOST = "https://partner.shopeemobile.com";
const ML = "https://api.mercadolibre.com";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Diferença que não conta (embalagem, arredondamento do cadastro). */
const TOL = 0.05;
const LOJA: Record<string, string> = { "522186766": "Shopee · Ottz", "759046323": "Shopee · Bumi", "1107117809": "Mercado Livre · Ottz", "1299638625": "Mercado Livre · SVL" };
const MAX_PEDIDOS = 50;
const MAX_ML = 8;
// deno-lint-ignore no-explicit-any
type J = any;

// ------------------------------------------------------------------ acesso
/** Ensaio sem login: SÓ leitura (previa/anuncio/lista), chave guardada só como hash, vence em 01/12 03:00 UTC. */
const ENSAIO = { hash: "18e310ef8ecb32f011a621675978db02f8b3ddc4d8cd9362eef88df7df81ed72", ate: Date.parse("2026-12-01T03:00:00Z") };
async function ensaio(req: Request): Promise<boolean> {
  const k = req.headers.get("x-ensaio");
  if (!k || Date.now() > ENSAIO.ate) return false;
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(k)));
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("") === ENSAIO.hash;
}
async function acesso(req: Request, modulos: string[]): Promise<{ nome: string } | Response> {
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  let pl: Record<string, unknown> = {};
  try { pl = JSON.parse(atob(bearer.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch { /* sem jwt */ }
  if (pl.role !== "authenticated") return json({ erro: "faça login no app (sessão de usuário exigida)" }, 401);
  const u = createClient(SB_URL, ANON || SRK, { global: { headers: { Authorization: `Bearer ${bearer}` } } });
  for (const m of modulos) {
    const { data } = await u.rpc("tem_modulo", { p_modulo: m });
    if (data === true) {
      const { data: p } = await db.from("perfis_usuario").select("nome").eq("user_id", String(pl.sub ?? "")).maybeSingle();
      return { nome: String(p?.nome ?? pl.email ?? "usuário") };
    }
  }
  return json({ erro: modulos.includes("galpao") ? "sem acesso à Separação" : "só quem tem o módulo IA · Anúncios altera o anúncio" }, 403);
}

// ------------------------------------------------------------------ Shopee
interface Ctx { shop: number; pid: number; key: string; tk: string }
async function hmac(m: string, k: string) {
  const e = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", e.encode(k), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, e.encode(m)))).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function ctxShopee(shop: number): Promise<Ctx> {
  const { data, error } = await db.from("oauth_tokens_shopee").select("partner_id, access_token, expires_at").eq("shop_id", shop).single();
  if (error || !data) throw new Error("não consegui ler a conexão com a Shopee — tente de novo");
  if (new Date(data.expires_at) < new Date()) throw new Error("a conexão com a Shopee venceu");
  const svl = String(data.partner_id) === "2037384";
  return { shop, pid: Number(data.partner_id), key: (Deno.env.get(svl ? "SHOPEE_PARTNER_KEY_SVL" : "SHOPEE_PARTNER_KEY") || "").trim(), tk: String(data.access_token) };
}
async function urlShopee(c: Ctx, path: string, p: Record<string, unknown> = {}) {
  const ts = Math.floor(Date.now() / 1000);
  const u = new URL(HOST + path);
  const q = { partner_id: c.pid, timestamp: ts, access_token: c.tk, shop_id: c.shop, sign: await hmac(`${c.pid}${path}${ts}${c.tk}${c.shop}`, c.key), ...p };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v));
  return u.toString();
}
async function sGet(c: Ctx, path: string, p: Record<string, unknown> = {}): Promise<J> {
  const r = await (await fetch(await urlShopee(c, path, p))).json().catch(() => ({ error: "resposta inválida" }));
  if (r?.error) throw new Error(`Shopee: ${r.error} ${r.message ?? ""}`.trim());
  return r;
}
/** Escrita: UMA vez, sem repetir. */
async function sPost(c: Ctx, path: string, corpo: unknown): Promise<J> {
  const resp = await fetch(await urlShopee(c, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
  return await resp.json().catch(() => ({ error: `resposta inválida (HTTP ${resp.status})` }));
}
interface Canal { id: string; nome: string; limite: number | null }
async function canaisShopee(c: Ctx): Promise<Canal[]> {
  const r = await sGet(c, "/api/v2/logistics/get_channel_list");
  return ((r.response?.logistics_channel_list ?? []) as J[]).map((x) => ({
    id: String(x.logistics_channel_id), nome: String(x.logistics_channel_name),
    limite: Number(x.weight_limit?.item_max_weight) > 0 ? Number(x.weight_limit.item_max_weight) : null,
  }));
}

/** Uma variação (model_id "0" = anúncio sem variações). */
interface Modelo { model_id: string; sku: string | null; anuncio_kg: number | null; real_kg: number | null; problema?: Problema | null }
/** Por que não há peso real: o produto do cadastro (no kit, o componente) a acertar. */
interface Problema { sku: string; texto: string }
interface Anuncio {
  marketplace: "shopee" | "ml"; shop_id: string; item_id: string; nome: string; foto: string | null; link: string | null;
  canais: Canal[]; modelos: Modelo[]; bloqueio: string | null;
}
async function anunciosShopee(c: Ctx, ids: number[], canais: Canal[]): Promise<Map<string, Anuncio>> {
  const out = new Map<string, Anuncio>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await sGet(c, "/api/v2/product/get_item_base_info", { item_id_list: ids.slice(i, i + 50).join(",") });
    const itens = (r.response?.item_list ?? []) as J[];
    for (let k = 0; k < itens.length; k += 4) {
      await Promise.all(itens.slice(k, k + 4).map(async (it) => {
        const id = String(it.item_id);
        const base = Number(it.weight) > 0 ? Number(it.weight) : null;
        let modelos: Modelo[] = [{ model_id: "0", sku: it.item_sku || null, anuncio_kg: base, real_kg: null }];
        if (it.has_model) {
          const m = await sGet(c, "/api/v2/product/get_model_list", { item_id: it.item_id });
          modelos = ((m.response?.model ?? []) as J[]).map((x) => ({
            model_id: String(x.model_id), sku: x.model_sku || null,
            anuncio_kg: Number(x.weight) > 0 ? Number(x.weight) : base, real_kg: null,
          }));
        }
        const ligados = new Set(((it.logistic_info ?? []) as J[]).filter((l) => l.enabled).map((l) => String(l.logistic_id)));
        out.set(id, {
          marketplace: "shopee", shop_id: String(c.shop), item_id: id, nome: String(it.item_name ?? id),
          foto: it.image?.image_url_list?.[0] ?? null, link: `https://shopee.com.br/product/${c.shop}/${id}`,
          canais: canais.filter((x) => ligados.has(x.id)), modelos, bloqueio: null,
        });
      }));
    }
  }
  return out;
}

// ------------------------------------------------------------------ Mercado Livre
async function tokenMl(uid: string): Promise<string> {
  const { data } = await db.from("oauth_tokens_ml").select("access_token, expires_at").eq("user_id", Number(uid)).maybeSingle();
  if (!data) throw new Error("não consegui ler a conexão com o Mercado Livre — tente de novo");
  if (new Date(data.expires_at as string) < new Date()) throw new Error("a conexão com o Mercado Livre venceu (renova sozinha em até 30 min)");
  return String(data.access_token);
}
async function ml(token: string, metodo: string, path: string, corpo?: unknown): Promise<{ status: number; body: J }> {
  const r = await fetch(`${ML}${path}`, {
    method: metodo, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(corpo ? { "Content-Type": "application/json" } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
/** "4000 g" | "4 kg" → kg */
function emKg(v: unknown): number | null {
  const m = String(v ?? "").replace(",", ".").match(/([\d.]+)\s*(kg|g)/i);
  return m ? Number(m[1]) / (m[2].toLowerCase() === "g" ? 1000 : 1) : null;
}
async function anuncioMl(token: string, uid: string, mlb: string): Promise<Anuncio> {
  const r = await ml(token, "GET", `/items/${mlb}`);
  if (r.status !== 200 || !r.body) throw new Error(`não consegui ler o anúncio ${mlb} no Mercado Livre (HTTP ${r.status})`);
  if (String(r.body.seller_id) !== uid) throw new Error(`o anúncio ${mlb} não é desta conta`);
  const at = new Map<string, J>(((r.body.attributes ?? []) as J[]).map((a) => [String(a.id), a.value_name]));
  const medido = at.get("PACKAGE_DATA_SOURCE") === "MEASUREMENT";
  const sku = at.get("SELLER_SKU") ?? r.body.seller_custom_field ?? null;
  return {
    marketplace: "ml", shop_id: uid, item_id: mlb, nome: String(r.body.title ?? mlb), foto: r.body.secure_thumbnail ?? null, link: r.body.permalink ?? null,
    canais: [], modelos: [{ model_id: "0", sku: sku ? String(sku) : null, anuncio_kg: emKg((medido ? at.get("PACKAGE_WEIGHT") : null) ?? at.get("SELLER_PACKAGE_WEIGHT")), real_kg: null }],
    bloqueio: medido ? "O Mercado Livre usa o peso que ele mesmo mediu neste anúncio: mudar o nosso não tem efeito. Limite a quantidade por compra no painel do ML."
      : r.body.shipping?.logistic_type === "fulfillment" ? "Anúncio no Full: o peso da embalagem é controlado pelo Mercado Livre. Limite a quantidade por compra no painel do ML."
      : (r.body.variations ?? []).length ? "Anúncio com variações no modelo antigo do ML: ajuste pelo painel." : null,
  };
}

// ------------------------------------------------------------------ peso real (cadastro; kit = composição)
/** Peso que o NOME promete, só para areia/granulado (no resto o "kg" pode ser do animal): "5X4KG" = 20; faixa = nada. */
function kgDoNome(nome: string): number | null {
  if (!/areia|granulado|s[ií]lica|farinha/i.test(nome) || /kg\s*(a|e|ou|at[eé])\s*\d/i.test(nome)) return null;
  const n = (v: string) => Number(v.replace(",", "."));
  const x = nome.match(/(\d+)\s*x\s*(\d+(?:[.,]\d+)?)\s*kg/i);
  if (x) return Number(x[1]) * n(x[2]);
  const k = [...nome.matchAll(/(\d+(?:[.,]\d+)?)\s*kg/gi)].pop();
  return k ? n(k[1]) : null;
}
async function pesosReais(skus: (string | null)[]): Promise<{ kg: Map<string, number>; problema: Map<string, Problema> }> {
  const lista = [...new Set(skus.filter((s): s is string => !!s))];
  const out = { kg: new Map<string, number>(), problema: new Map<string, Problema>() };
  if (!lista.length) return out;
  const { data: ks, error: e1 } = await db.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", lista);
  const comps = ((ks ?? []) as J[]).map((k) => String(k.sku_componente));
  const { data: ps, error: e2 } = await db.from("produtos").select("sku, nome, tipo, peso_bruto").in("sku", [...new Set([...lista, ...comps])]);
  if (e1 || e2) throw new Error("não consegui ler o peso no cadastro — tente de novo");
  const p = new Map<string, J>(((ps ?? []) as J[]).map((x) => [String(x.sku), x]));
  const fmt = (v: number) => String(r2(v)).replace(".", ",");
  /** Peso de um produto que não é kit, ou o motivo de não ter. */
  const simples = (sku: string): number | Problema => {
    const x = p.get(sku);
    if (!x) return { sku, texto: `${sku} não está no cadastro` };
    const peso = Number(x.peso_bruto) || 0;
    if (peso <= 0) return { sku, texto: `${sku} está sem peso no cadastro` };
    const nome = kgDoNome(String(x.nome ?? ""));
    if (nome != null && Math.abs(peso - nome) > Math.max(0.5, nome * 0.15)) {
      return { sku, texto: `${sku} está com ${fmt(peso)} kg no cadastro, mas o nome diz ${fmt(nome)} kg` };
    }
    return peso;
  };
  for (const s of lista) {
    let total: number | Problema = 0;
    if (p.get(s)?.tipo === "K") {
      // kit: o peso do próprio cadastro vem errado do Tiny (8 kg com 4,01) — vale a soma da composição
      const c = ((ks ?? []) as J[]).filter((k) => String(k.sku_kit) === s);
      if (!c.length) total = { sku: s, texto: `${s} é kit sem composição no cadastro` };
      for (const k of c) {
        const v = simples(String(k.sku_componente));
        if (typeof v !== "number") { total = v; break; }
        total = (total as number) + Number(k.quantidade) * v;
      }
    } else total = simples(s);
    if (typeof total === "number") out.kg.set(s, r2(total)); else out.problema.set(s, total);
  }
  return out;
}
const abaixo = (m: { anuncio_kg: number | null; real_kg: number | null }) => m.real_kg != null && m.anuncio_kg != null && m.anuncio_kg < m.real_kg - TOL;
async function comPesoReal(anuncios: Anuncio[]) {
  const reais = await pesosReais(anuncios.flatMap((a) => a.modelos.map((m) => m.sku)));
  for (const a of anuncios) for (const m of a.modelos) {
    m.real_kg = m.sku ? reais.kg.get(m.sku) ?? null : null;
    m.problema = m.sku ? reais.problema.get(m.sku) ?? null : { sku: "", texto: "variação sem SKU no anúncio" };
  }
}

// ------------------------------------------------------------------ prévia dos pedidos
interface ItemPed { item_id: string; model_id: string; sku: string | null; qtd: number; anuncio_kg: number | null; real_kg: number | null }
interface Ped {
  separacao_id: number; order_sn: string | null; marca_canal: string | null; marketplace: string; shop_id: string | null; loja: string;
  envio: string | null; limite_kg: number | null; peso_real_kg: number | null; peso_anuncio_kg: number | null;
  acima: boolean | null; produtos: string; itens: ItemPed[]; chaves: string[]; criado: string | null; aviso: string | null; ja_reportado: boolean;
}
function canalDe(marca: string | null): { marketplace: string; shop_id: string | null } {
  const s = (marca ?? "").toLowerCase();
  if (s.includes("tiktok")) return { marketplace: "tiktok", shop_id: null };
  if (s.includes("mercado livre")) return { marketplace: "ml", shop_id: s.includes("svl") ? "1299638625" : "1107117809" };
  if (s.includes("shopee")) return { marketplace: "shopee", shop_id: /bumi|sevilla|svl/.test(s) ? "759046323" : "522186766" };
  return { marketplace: "outro", shop_id: null };
}
const chaveDe = (a: { marketplace: string; shop_id: string | null; item_id: string }) => `${a.marketplace}:${a.shop_id}:${a.item_id}`;

async function lerShopee(shop: string, ps: Ped[], anuncios: Map<string, Anuncio>) {
  const c = await ctxShopee(Number(shop));
  const [r, canais] = await Promise.all([
    sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: ps.map((p) => p.order_sn).join(","), response_optional_fields: "item_list,package_list,shipping_carrier" }),
    canaisShopee(c),
  ]);
  const ord = new Map<string, J>(((r.response?.order_list ?? []) as J[]).map((o) => [String(o.order_sn), o]));
  const itemIds = [...new Set([...ord.values()].flatMap((o) => ((o.item_list ?? []) as J[]).map((i) => Number(i.item_id))))];
  const vivos = await anunciosShopee(c, itemIds, canais);
  await comPesoReal([...vivos.values()]);
  for (const a of vivos.values()) anuncios.set(chaveDe(a), a);
  for (const p of ps) {
    const o = ord.get(p.order_sn!);
    if (!o) { p.aviso = "a Shopee não devolveu este pedido"; continue; }
    const pacotes = (o.package_list ?? []) as J[];
    const canal = canais.find((x) => x.id === String(pacotes[0]?.logistics_channel_id ?? "")) ?? canais.find((x) => x.nome === o.shipping_carrier);
    p.envio = o.shipping_carrier || canal?.nome || null;
    p.limite_kg = canal?.limite ?? null;
    if (o.create_time) p.criado = new Date(Number(o.create_time) * 1000).toISOString();
    if (pacotes.length > 1) p.aviso = `o pedido sai em ${pacotes.length} pacotes: o limite vale para cada um`;
    p.itens = ((o.item_list ?? []) as J[]).map((i) => {
      const a = vivos.get(String(i.item_id));
      const m = a?.modelos.find((x) => x.model_id === String(i.model_id ?? "0"));
      return {
        item_id: String(i.item_id), model_id: String(i.model_id ?? "0"), sku: i.model_sku || i.item_sku || null,
        qtd: Number(i.model_quantity_purchased) || 0, anuncio_kg: m?.anuncio_kg ?? null, real_kg: m?.real_kg ?? null,
      };
    });
  }
}

/** A API do ML não informa o limite de peso do envio: mostra real × declarado. */
async function lerMl(p: Ped, anuncios: Map<string, Anuncio>) {
  const uid = p.shop_id!;
  const tk = await tokenMl(uid);
  const ordens: J[] = [];
  const o1 = await ml(tk, "GET", `/orders/${p.order_sn}`);
  if (o1.status === 200) ordens.push(o1.body);
  else {
    // pedido de carrinho: o Tiny registra pelo pack_id
    const pk = await ml(tk, "GET", `/packs/${p.order_sn}`);
    for (const x of ((pk.body?.orders ?? []) as J[]).slice(0, 5)) {
      const o = await ml(tk, "GET", `/orders/${x.id}`);
      if (o.status === 200) ordens.push(o.body);
    }
  }
  if (!ordens.length) { p.aviso = "o Mercado Livre não devolveu este pedido"; return; }
  p.criado = ordens[0].date_created ?? p.criado;
  const env = ordens[0].shipping?.id ? await ml(tk, "GET", `/shipments/${ordens[0].shipping.id}`) : null;
  const tipo = String(env?.body?.logistic_type ?? "");
  p.envio = ({ self_service: "Flex", xd_drop_off: "Agência", drop_off: "Agência", cross_docking: "Coleta", fulfillment: "Full" } as Record<string, string>)[tipo] ?? (tipo || null);
  for (const oi of ordens.flatMap((o) => (o.order_items ?? []) as J[])) {
    const mlb = String(oi.item?.id);
    const ch = chaveDe({ marketplace: "ml", shop_id: uid, item_id: mlb });
    if (!anuncios.has(ch)) {
      const a = await anuncioMl(tk, uid, mlb);
      if (!a.modelos[0].sku) a.modelos[0].sku = oi.item?.seller_sku ?? null;
      await comPesoReal([a]);
      anuncios.set(ch, a);
    }
    const m = anuncios.get(ch)!.modelos[0];
    p.itens.push({ item_id: mlb, model_id: "0", sku: oi.item?.seller_sku ?? m.sku, qtd: Number(oi.quantity) || 0, anuncio_kg: m.anuncio_kg, real_kg: m.real_kg });
  }
}

async function montar(ids: number[]): Promise<{ pedidos: Ped[]; anuncios: Map<string, Anuncio> }> {
  const { data, error } = await db.from("separacao_tiny").select("separacao_id, numero_ecommerce, marca_canal, itens_json, data_criacao").in("separacao_id", ids);
  if (error) throw new Error("não consegui ler os pedidos — tente de novo");
  const { data: reps, error: e2 } = await db.from("separacao_log").select("separacao_id, detalhe").eq("evento", "excesso_peso").in("separacao_id", ids);
  if (e2) throw new Error("não consegui ler os reportes anteriores — tente de novo");
  // reporte em que o anúncio não pôde ser lido não conta: deixa reportar de novo para identificar o anúncio
  const ja = new Set(((reps ?? []) as J[])
    .filter((x) => (x.detalhe?.anuncios ?? []).length > 0 || !["shopee", "ml"].includes(x.detalhe?.marketplace))
    .map((x) => Number(x.separacao_id)));
  const linhas = (data ?? []) as J[];
  const fisicos = (s: J) => ((s.itens_json ?? []) as J[]).map((i) => ({ sku: i.produto?.sku ? String(i.produto.sku) : null, qtd: Number(i.quantidade) || 0 }));
  const reais = await pesosReais(linhas.flatMap((s) => fisicos(s).map((i) => i.sku)));
  const pedidos: Ped[] = linhas.map((s) => {
    const f = fisicos(s);
    const completo = f.length > 0 && f.every((i) => i.sku && reais.kg.has(i.sku));
    const prob = f.map((i) => (i.sku ? reais.problema.get(i.sku) : undefined)).find(Boolean);
    const canal = canalDe(s.marca_canal);
    return {
      separacao_id: Number(s.separacao_id), order_sn: s.numero_ecommerce ?? null, marca_canal: s.marca_canal ?? null, ...canal,
      loja: canal.shop_id ? LOJA[canal.shop_id] : s.marca_canal ?? "?",
      envio: null, limite_kg: null, peso_anuncio_kg: null, acima: null,
      peso_real_kg: completo ? r2(f.reduce((a, i) => a + i.qtd * reais.kg.get(i.sku!)!, 0)) : null,
      produtos: f.map((i) => `${i.sku ?? "?"} ×${i.qtd}`).join(" + "),
      itens: [], chaves: [], criado: s.data_criacao ?? null,
      aviso: completo ? null : `peso real não calculado: ${prob?.texto ?? "produto sem peso no cadastro"}`, ja_reportado: ja.has(Number(s.separacao_id)),
    };
  });
  const anuncios = new Map<string, Anuncio>();
  await Promise.all(["522186766", "759046323"].map(async (shop) => {
    const ps = pedidos.filter((p) => p.marketplace === "shopee" && p.shop_id === shop && p.order_sn);
    if (ps.length) await lerShopee(shop, ps, anuncios).catch((e) => { for (const p of ps) p.aviso = (e as Error).message; });
  }));
  const dosMl = pedidos.filter((p) => p.marketplace === "ml" && p.order_sn);
  for (const p of dosMl.slice(MAX_ML)) p.aviso = "não lido no Mercado Livre: muitos de uma vez, reporte em grupos menores";
  for (const p of dosMl.slice(0, MAX_ML)) await lerMl(p, anuncios).catch((e) => { p.aviso = (e as Error).message; });

  for (const p of pedidos) {
    if (p.itens.length && p.itens.every((i) => i.anuncio_kg != null)) p.peso_anuncio_kg = r2(p.itens.reduce((a, i) => a + i.qtd * i.anuncio_kg!, 0));
    if (p.limite_kg != null && p.peso_real_kg != null) p.acima = p.peso_real_kg > p.limite_kg + TOL;
    // anúncio a corrigir: o que declara menos que o real; se nenhum, todos (para alguém olhar)
    const culpados = p.itens.filter(abaixo);
    p.chaves = [...new Set((culpados.length ? culpados : p.itens).map((i) => chaveDe({ marketplace: p.marketplace, shop_id: p.shop_id, item_id: i.item_id })))];
  }
  return { pedidos, anuncios };
}

// ------------------------------------------------------------------ reportes (separacao_log)
const kg = (n: number | null | undefined) => (n == null ? "?" : `${String(r2(n)).replace(".", ",")} kg`);
async function avisarDiscord(novos: Ped[], anuncios: Map<string, Anuncio>, por: string, obs: string | null): Promise<boolean> {
  const linhas = novos.slice(0, 15).map((p) =>
    `**${p.order_sn ?? p.separacao_id}** · ${p.loja} · ${p.envio ?? "envio não lido"}${p.limite_kg ? ` (limite ${kg(p.limite_kg)})` : ""}\n` +
    `${p.produtos} → real **${kg(p.peso_real_kg)}** · no anúncio ${kg(p.peso_anuncio_kg)}`);
  if (novos.length > 15) linhas.push(`… e mais ${novos.length - 15} pedido(s)`);
  const alvo = [...new Set(novos.flatMap((p) => p.chaves))].map((c) => anuncios.get(c)).filter((a): a is Anuncio => !!a);
  if (alvo.length) linhas.push(`**Anúncios a corrigir** (Separação › Excesso de peso)\n${alvo.slice(0, 8).map((a) => `• ${LOJA[a.shop_id]} · ${a.nome.slice(0, 70)}`).join("\n")}`);
  if (obs) linhas.push(`Observação: ${obs}`);
  linhas.push(`Reportado por ${por}`);
  try {
    const r = await fetch(`${SB_URL}/functions/v1/discord-notify`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SRK}` },
      body: JSON.stringify({
        canal: "pedidos", nivel: "aviso", rodape: "Separação · excesso de peso",
        titulo: `Excesso de peso: ${novos.length} pedido${novos.length === 1 ? "" : "s"}`, descricao: linhas.join("\n\n").slice(0, 3900),
      }),
    });
    return r.ok;
  } catch { return false; }
}

interface Reportado {
  chave: string; marketplace: string; shop_id: string; loja: string; item_id: string; nome: string; foto: string | null; link: string | null;
  situacao: "pendente" | "resolvido"; pedidos: number; ultimo_em: string; envios: string[]; observacao: string | null;
  abaixo: { sku: string | null; anuncio_kg: number | null; real_kg: number | null }[];
  resolvido_em: string | null; resolvido_por: string | null; resolucao: string | null;
}
async function lista(): Promise<Reportado[]> {
  const desde = new Date(Date.now() - 120 * 86400000).toISOString();
  const eventos: J[] = [];
  for (let de = 0; de < 5000; de += 1000) {
    const { data, error } = await db.from("separacao_log").select("id, evento, usuario, separacao_id, detalhe, criado_em")
      .in("evento", ["excesso_peso", "excesso_peso_resolvido"]).gte("criado_em", desde).order("id", { ascending: true }).range(de, de + 999);
    if (error) throw new Error("não consegui ler os reportes — tente de novo");
    eventos.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  const out = new Map<string, Reportado>();
  const vistos = new Set<string>();
  for (const e of eventos) {
    const d = e.detalhe ?? {};
    if (e.evento === "excesso_peso_resolvido") {
      const x = out.get(String(d.chave));
      if (x) { x.situacao = "resolvido"; x.resolvido_em = e.criado_em; x.resolvido_por = e.usuario; x.resolucao = d.resolucao ?? null; }
      continue;
    }
    for (const a of (d.anuncios ?? []) as J[]) {
      const ch = String(a.chave);
      const x: Reportado = out.get(ch) ?? {
        chave: ch, marketplace: a.marketplace, shop_id: a.shop_id, loja: LOJA[a.shop_id] ?? a.marketplace, item_id: a.item_id, nome: a.nome, foto: a.foto ?? null, link: a.link ?? null,
        situacao: "pendente", pedidos: 0, ultimo_em: e.criado_em, envios: [], observacao: null, abaixo: [], resolvido_em: null, resolvido_por: null, resolucao: null,
      };
      if (!vistos.has(`${ch}|${e.separacao_id}`)) { vistos.add(`${ch}|${e.separacao_id}`); x.pedidos++; }
      x.ultimo_em = e.criado_em; x.nome = a.nome; x.abaixo = a.abaixo ?? [];
      if (d.observacao) x.observacao = d.observacao;
      if (d.envio && !x.envios.includes(d.envio)) x.envios.push(d.envio);
      // pedido feito ANTES da correção não reabre; feito depois, reabre
      if (x.situacao === "resolvido" && d.criado && x.resolvido_em && new Date(d.criado) > new Date(x.resolvido_em)) x.situacao = "pendente";
      out.set(ch, x);
    }
  }
  return [...out.values()].sort((a, b) =>
    a.situacao === b.situacao ? b.pedidos - a.pedidos || b.ultimo_em.localeCompare(a.ultimo_em) : a.situacao === "pendente" ? -1 : 1);
}

// ------------------------------------------------------------------ anúncio: ler e corrigir
async function lerChave(chave: string): Promise<Anuncio> {
  const [mkt, shop, item] = chave.split(":");
  if (!LOJA[shop] || !item) throw new Error("anúncio inválido");
  let a: Anuncio | undefined;
  if (mkt === "shopee" && /^\d+$/.test(item)) {
    const c = await ctxShopee(Number(shop));
    a = (await anunciosShopee(c, [Number(item)], await canaisShopee(c))).get(item);
  } else if (mkt === "ml" && /^MLB\d+$/.test(item)) a = await anuncioMl(await tokenMl(shop), shop, item);
  if (!a) throw new Error("não achei este anúncio no marketplace");
  await comPesoReal([a]);
  return a;
}
function visao(a: Anuncio) {
  return {
    ...a, chave: chaveDe(a), loja: LOJA[a.shop_id],
    modelos: a.modelos.map((m) => ({
      ...m, corrigir: abaixo(m),
      // quantas unidades cabem em cada envio ligado no anúncio, hoje e com o peso certo (0 = deixa de ser oferecido)
      cabem: a.canais.filter((c) => c.limite != null && m.real_kg).map((c) => ({
        envio: c.nome, limite: c.limite, depois: Math.floor(c.limite! / m.real_kg! + 1e-9), hoje: m.anuncio_kg ? Math.floor(c.limite! / m.anuncio_kg + 1e-9) : null,
      })),
    })),
  };
}
async function corrigir(chave: string, modelos: string[], quem: string) {
  const a = await lerChave(chave);
  if (a.bloqueio) return json({ erro: a.bloqueio }, 400);
  // o servidor decide o valor: só variação pedida, só se está abaixo do real, só para cima
  const alvo = a.modelos.filter((m) => modelos.includes(m.model_id) && abaixo(m));
  if (!alvo.length) return json({ erro: "nada a corrigir: o peso do anúncio já está igual ou acima do real (ou o produto está sem peso confiável no cadastro)" }, 400);
  let resposta: J, enviado: J, erro: string | null = null;
  if (a.marketplace === "shopee") {
    const c = await ctxShopee(Number(a.shop_id));
    const semVariacao = alvo[0].model_id === "0";
    enviado = semVariacao ? { item_id: Number(a.item_id), weight: alvo[0].real_kg }
      : { item_id: Number(a.item_id), model: alvo.map((m) => ({ model_id: Number(m.model_id), weight: m.real_kg })) };
    resposta = await sPost(c, semVariacao ? "/api/v2/product/update_item" : "/api/v2/product/update_model", enviado);
    const falha = ((resposta?.response?.failure_list ?? []) as J[])[0];
    erro = resposta?.error ? `${resposta.error} ${resposta.message ?? ""}`.trim() : falha ? String(falha.failed_reason ?? "recusado") : null;
  } else {
    enviado = { attributes: [{ id: "SELLER_PACKAGE_WEIGHT", value_name: `${Math.round(alvo[0].real_kg! * 1000)} g` }] };
    const r = await ml(await tokenMl(a.shop_id), "PUT", `/items/${a.item_id}`, enviado);
    resposta = r.status < 300 ? { status: r.status } : { status: r.status, ...r.body };
    if (r.status >= 300) erro = [r.body?.message, ...((r.body?.cause ?? []) as J[]).map((x) => x?.message)].filter(Boolean).join(" · ") || `HTTP ${r.status}`;
  }
  // relê: "ok" da API não prova que gravou
  let depois: Anuncio | null = null;
  const bateu = () => !!depois && alvo.every((m) => {
    const d = depois!.modelos.find((x) => x.model_id === m.model_id);
    return d?.anuncio_kg != null && Math.abs(d.anuncio_kg - m.real_kg!) <= TOL;
  });
  for (let t = 0; !erro && t < 3 && !bateu(); t++) { await sleep(2000); depois = await lerChave(chave).catch(() => null); }
  const conferido = !erro && bateu();
  await db.from("debug_fulfillment").insert({
    modulo: "excesso-peso", etapa: `${chave}:corrigir`, status_http: erro ? 400 : conferido ? 200 : 202,
    resultado: { quem, antes: alvo, enviado, resposta, conferido },
  });
  if (erro) return json({ erro: `o marketplace recusou: ${erro}. O anúncio segue pendente.` }, 400);
  if (!conferido) return json({ ok: true, conferido: false, mensagem: "Enviado, mas na releitura o peso novo ainda não apareceu. O anúncio segue pendente: abra de novo em alguns minutos antes de reenviar." });
  const faltam = depois!.modelos.filter((m) => abaixo(m) || m.real_kg == null).length;
  let gravado = true;
  if (!faltam) {
    const { error } = await db.from("separacao_log").insert({
      evento: "excesso_peso_resolvido", usuario: quem,
      detalhe: { chave, resolucao: "peso corrigido pelo app", de_para: alvo.map((m) => ({ model_id: m.model_id, sku: m.sku, de: m.anuncio_kg, para: m.real_kg })) },
    });
    gravado = !error;
  }
  return json({ ok: true, conferido: true, corrigidos: alvo.length, faltam, gravado });
}

// ------------------------------------------------------------------ entrada
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body: J = await req.json().catch(() => ({}));
    const modulo = String(body.modulo ?? "");
    const soLeitura = ["previa", "anuncio", "lista"].includes(modulo);
    const q = soLeitura && await ensaio(req) ? { nome: "ensaio" }
      : await acesso(req, modulo === "corrigir" || modulo === "resolver" ? ["ia"] : ["galpao", "ia"]);
    if (q instanceof Response) return q;

    if (modulo === "lista") return json({ ok: true, anuncios: await lista() });
    if (modulo === "previa" || modulo === "reportar") {
      const ids = [...new Set(((body.separacao_ids ?? []) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (!ids.length) return json({ erro: "nenhum pedido informado" }, 400);
      if (ids.length > MAX_PEDIDOS) return json({ erro: `no máximo ${MAX_PEDIDOS} pedidos por vez` }, 400);
      const { pedidos, anuncios } = await montar(ids);
      if (!pedidos.length) return json({ erro: "não achei estes pedidos" }, 404);
      if (modulo === "previa") {
        return json({
          ok: true, pedidos,
          anuncios: [...anuncios.values()].map((a) => ({ chave: chaveDe(a), nome: a.nome, loja: LOJA[a.shop_id], abaixo: a.modelos.filter(abaixo).length })),
        });
      }
      const obs = String(body.observacao ?? "").trim().slice(0, 300) || null;
      const novos = pedidos.filter((p) => !p.ja_reportado);
      if (novos.length) {
        const { error } = await db.from("separacao_log").insert(novos.map((p) => ({
          evento: "excesso_peso", usuario: q.nome, order_sn: p.order_sn, separacao_id: p.separacao_id, sku: p.itens[0]?.sku ?? null,
          detalhe: {
            marketplace: p.marketplace, shop_id: p.shop_id, envio: p.envio, limite_kg: p.limite_kg, peso_real_kg: p.peso_real_kg, peso_anuncio_kg: p.peso_anuncio_kg,
            produtos: p.produtos, itens: p.itens, criado: p.criado, observacao: obs, aviso: p.aviso,
            anuncios: p.chaves.map((c) => anuncios.get(c)).filter((a): a is Anuncio => !!a).map((a) => ({
              chave: chaveDe(a), marketplace: a.marketplace, shop_id: a.shop_id, item_id: a.item_id, nome: a.nome, foto: a.foto, link: a.link,
              abaixo: a.modelos.filter(abaixo).map((m) => ({ sku: m.sku, anuncio_kg: m.anuncio_kg, real_kg: m.real_kg })),
            })),
          },
        })));
        if (error) return json({ erro: "não consegui gravar o reporte — tente de novo" }, 503);
      }
      const discord = novos.length ? await avisarDiscord(novos, anuncios, q.nome, obs) : false;
      return json({ ok: true, reportados: novos.length, ja_reportados: pedidos.length - novos.length, sem_anuncio: novos.filter((p) => !p.chaves.length).length, discord });
    }

    const chave = String(body.chave ?? "");
    if (modulo === "anuncio") return json({ ok: true, anuncio: visao(await lerChave(chave)) });
    if (modulo === "corrigir") {
      if (body.confirmar !== true) return json({ erro: "falta confirmar" }, 400);
      return await corrigir(chave, ((body.modelos ?? []) as unknown[]).map(String), q.nome);
    }
    if (modulo === "resolver") {
      const obs = String(body.observacao ?? "").trim().slice(0, 300);
      if (!obs) return json({ erro: "conte o que foi feito" }, 400);
      if (!(await lista()).some((x) => x.chave === chave)) return json({ erro: "este anúncio não está na lista" }, 404);
      const { error } = await db.from("separacao_log").insert({ evento: "excesso_peso_resolvido", usuario: q.nome, detalhe: { chave, resolucao: obs } });
      return error ? json({ erro: "não consegui gravar — tente de novo" }, 503) : json({ ok: true });
    }
    return json({ erro: "módulo desconhecido" }, 400);
  } catch (e) {
    return json({ erro: (e as Error).message ?? "erro inesperado" }, 500);
  }
});
