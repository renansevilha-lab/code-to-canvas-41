// ============================================================================
// Edge Function: nuvemshop-sync v2 (28/dez/2026)
// v2: frete e data de entrega. A API parou de mandar shipping_cost_*; agora só vêm em `fulfillments`, na consulta
// de UM pedido com ?aggregates=fulfillment_orders (a lista traz nulo). Ficam em raw.envio = {opcao, frete_cliente,
// frete_loja, entrega_min, entrega_max}; frete_loja = custo cheio do envio cadastrado na loja.
// ----------------------------------------------------------------------------
// Leva os pedidos da loja Nuvemshop (Bumi, store 8014425, app 53962) para
// nuvemshop_pedidos / nuvemshop_pedido_itens. Ver CLAUDE.md §5.8.1.
//
// Modos:
//   ?modo=fila (padrão)  consome nuvemshop_webhook_eventos pendentes: para cada
//                        pedido citado em order/*, GET /orders/{id} e upsert.
//                        Idempotente (a Nuvemshop duplica e embaralha avisos).
//   ?modo=varredura&horas=36  rede de segurança: GET /orders?updated_at_min=…
//                        (webhook pode falhar). Paginado, 200 por página.
//   ?modo=mapear (POST, corpo = pedido da API)  só mostra o que SERIA gravado,
//                        sem tocar no banco nem na API. Para validar o mapeamento.
//
// Depois de gravar chama nuvemshop_congelar_cmv() (CMV na data da venda).
// NÃO guarda dados pessoais: raw = pedido sem customer/contato/cobrança e com
// endereço reduzido a UF, cidade e CEP. Por isso os webhooks de LGPD não têm
// o que apagar (são só marcados como processados).
//
// Token: oauth_tokens_nuvemshop, escolhido pelo store_id do evento/loja —
// nunca "o mais recente" (CLAUDE.md §2.1). Limite da API: 2 req/s (balde 40).
// verify_jwt = true (chamado por cron com Bearer, como os syncs do TikTok).
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const API_BASE = "https://api.nuvemshop.com.br/2025-03";
const USER_AGENT = "Gestao Ottz Pet (https://ottz-pet-app.ottzpet.workers.dev)";
const ORCAMENTO_MS = 45_000;
const INTERVALO_MS = 550; // ~1,8 req/s, abaixo do limite de 2/s
const MAX_TENTATIVAS = 5;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "Content-Type": "application/json" } });
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Mapeamento pedido da API → linhas do banco
// ---------------------------------------------------------------------------
type Obj = Record<string, any>;

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const inteiro = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.trunc(n);
};
// Datas vêm como "2022-11-15T19:47:32+0000"; algumas como {date, timezone}.
const data = (v: unknown): string | null => {
  if (!v) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object" && (v as Obj).date) return `${(v as Obj).date} ${(v as Obj).timezone || "UTC"}`;
  return null;
};
const texto = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

// Só o que a gestão precisa. Fica de fora tudo que identifica o comprador.
const CAMPOS_PEDIDO = [
  "id", "number", "store_id", "status", "payment_status", "shipping_status", "cancel_reason",
  "storefront", "gateway", "gateway_name", "gateway_id", "payment_details", "subtotal", "discount",
  "discount_coupon", "discount_gateway", "total", "currency", "weight", "shipping_cost_owner",
  "shipping_cost_customer", "shipping_option", "shipping_option_code", "shipping_pickup_type",
  "shipping_carrier_name", "shipping", "created_at", "updated_at", "paid_at", "cancelled_at",
  "closed_at", "coupon", "promotional_discount", "app_id",
];
const CAMPOS_ITEM = [
  "id", "product_id", "variant_id", "name", "price", "compare_at_price", "quantity", "sku",
  "barcode", "weight", "free_shipping", "variant_values", "catalog_kit_id", "order_kit_id", "kit",
];

function semDadosPessoais(o: Obj): Obj {
  const r: Obj = {};
  for (const k of CAMPOS_PEDIDO) if (k in o) r[k] = o[k];
  const end = o.shipping_address || {};
  r.shipping_address = { province: end.province ?? null, city: end.city ?? null, zipcode: end.zipcode ?? null };
  r.products = (o.products || []).map((p: Obj) => {
    const i: Obj = {};
    for (const k of CAMPOS_ITEM) if (k in p) i[k] = p[k];
    return i;
  });
  return r;
}

function opcaoEnvio(o: Obj): string | null {
  const s = o.shipping_option;
  if (typeof s === "string") return s || null;
  if (s && typeof s === "object") return texto(s.name ?? s.code);
  return texto(o.shipping_carrier_name ?? o.shipping);
}

/** Envio do pedido (soma quando a loja divide em mais de um). null = a API não mandou. */
function envio(o: Obj): Obj | null {
  const fs = (Array.isArray(o.fulfillments) ? o.fulfillments : []).map((f: Obj) => f?.shipping).filter(Boolean);
  if (!fs.length) return null;
  const soma = (k: string) => {
    const v = fs.map((s: Obj) => num(s[k]?.value));
    return v.every((x: number | null) => x === null) ? null : v.reduce((a: number, x: number | null) => a + (x ?? 0), 0);
  };
  const dia = (k: string, ult: boolean) => { const d = fs.map((s: Obj) => texto(s[k])?.slice(0, 10)).filter(Boolean).sort(); return (ult ? d[d.length - 1] : d[0]) ?? null; };
  return {
    opcao: texto(fs[0].option?.name), frete_cliente: soma("consumer_cost"), frete_loja: soma("merchant_cost"),
    entrega_min: dia("min_delivery_date", false), entrega_max: dia("max_delivery_date", true),
  };
}

function mapear(o: Obj) {
  const env = envio(o);
  const end = o.shipping_address || {};
  const pd = o.payment_details || {};
  const pedido = {
    id: inteiro(o.id),
    store_id: inteiro(o.store_id),
    numero: inteiro(o.number),
    status: texto(o.status),
    payment_status: texto(o.payment_status),
    shipping_status: texto(o.shipping_status),
    cancel_reason: texto(o.cancel_reason),
    canal_origem: texto(o.storefront),
    gateway: texto(o.gateway),
    gateway_nome: texto(o.gateway_name),
    metodo_pagamento: texto(pd.method),
    parcelas: inteiro(pd.installments),
    subtotal: num(o.subtotal),
    desconto: num(o.discount),
    frete_cliente: num(o.shipping_cost_customer),
    frete_loja: num(o.shipping_cost_owner),
    total: num(o.total),
    moeda: texto(o.currency),
    envio_opcao: env?.opcao ?? opcaoEnvio(o),
    uf: texto(end.province),
    cidade: texto(end.city),
    cep: texto(end.zipcode),
    criado_em_ns: data(o.created_at),
    atualizado_em_ns: data(o.updated_at),
    pago_em: data(o.paid_at),
    cancelado_em: data(o.cancelled_at),
    raw: { ...semDadosPessoais(o), envio: env },
    sincronizado_em: new Date().toISOString(),
  };
  const itens = (o.products || []).map((p: Obj) => ({
    id: inteiro(p.id),
    pedido_id: pedido.id,
    product_id: inteiro(p.product_id),
    variant_id: inteiro(p.variant_id),
    sku: texto(p.sku),
    nome: texto(p.name),
    preco: num(p.price),
    quantidade: inteiro(p.quantity) ?? 1,
  }));
  return { pedido, itens };
}

// ---------------------------------------------------------------------------
// Banco e API
// ---------------------------------------------------------------------------
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

async function gravar(o: Obj) {
  const { pedido, itens } = mapear(o);
  if (!pedido.id || !pedido.store_id) throw new Error("pedido sem id ou store_id");
  if (itens.some((i: Obj) => !i.id)) throw new Error(`pedido ${pedido.id}: item sem id`);
  const e1 = await supabase.from("nuvemshop_pedidos").upsert(pedido, { onConflict: "id" });
  if (e1.error) throw new Error(`pedido ${pedido.id}: ${e1.error.message}`);
  // Upsert sem as colunas de CMV preserva o custo já congelado.
  if (itens.length) {
    const e2 = await supabase.from("nuvemshop_pedido_itens").upsert(itens, { onConflict: "id" });
    if (e2.error) throw new Error(`itens do pedido ${pedido.id}: ${e2.error.message}`);
  }
  // Pedido editado pode perder linhas: remove as que sumiram.
  const ids = itens.map((i: Obj) => i.id);
  let del = supabase.from("nuvemshop_pedido_itens").delete().eq("pedido_id", pedido.id);
  if (ids.length) del = del.not("id", "in", `(${ids.join(",")})`);
  const e3 = await del;
  if (e3.error) throw new Error(`limpar itens do pedido ${pedido.id}: ${e3.error.message}`);
  return pedido.id;
}

async function tokens(): Promise<Map<number, string>> {
  const { data, error } = await supabase.from("oauth_tokens_nuvemshop").select("store_id, access_token");
  if (error) throw new Error(`tokens: ${error.message}`);
  return new Map((data || []).map((t: Obj) => [Number(t.store_id), String(t.access_token)]));
}

function api(storeId: number, token: string, path: string) {
  return fetch(`${API_BASE}/${storeId}${path}`, {
    headers: { "Authorization": `Bearer ${token}`, "User-Agent": USER_AGENT },
  });
}

// ---------------------------------------------------------------------------
// Modos
// ---------------------------------------------------------------------------
async function modoFila(inicio: number) {
  const tk = await tokens();
  const { data: evs, error } = await supabase
    .from("nuvemshop_webhook_eventos")
    .select("id, store_id, evento, recurso_id, tentativas")
    .is("processado_em", null)
    .lt("tentativas", MAX_TENTATIVAS)
    .order("recebido_em", { ascending: true })
    .limit(500);
  if (error) throw new Error(`fila: ${error.message}`);

  const agora = () => new Date().toISOString();
  const res = { eventos: evs?.length || 0, pedidos_gravados: 0, ignorados: 0, erros: [] as string[], parou_por_tempo: false };

  // Eventos que não pedem busca: marca e segue.
  const outros = (evs || []).filter((e: Obj) => !String(e.evento).startsWith("order/"));
  if (outros.length) {
    await supabase.from("nuvemshop_webhook_eventos")
      .update({ processado_em: agora(), erro: null })
      .in("id", outros.map((e: Obj) => e.id));
    res.ignorados = outros.length;
  }

  // Pedidos: 1 busca por pedido, mesmo com vários avisos repetidos.
  const porPedido = new Map<string, Obj[]>();
  for (const e of (evs || []).filter((e: Obj) => String(e.evento).startsWith("order/"))) {
    const chave = `${e.store_id}:${e.recurso_id}`;
    if (!porPedido.has(chave)) porPedido.set(chave, []);
    porPedido.get(chave)!.push(e);
  }

  for (const [chave, lista] of porPedido) {
    if (Date.now() - inicio > ORCAMENTO_MS) { res.parou_por_tempo = true; break; }
    const [sid, rid] = chave.split(":").map(Number);
    const ids = lista.map((e) => e.id);
    const tentativas = Math.max(...lista.map((e) => e.tentativas || 0)) + 1;
    const falhar = async (msg: string, definitivo = false) => {
      res.erros.push(`${chave}: ${msg}`);
      await supabase.from("nuvemshop_webhook_eventos")
        .update(definitivo ? { processado_em: agora(), erro: msg, tentativas } : { erro: msg, tentativas })
        .in("id", ids);
    };
    const token = tk.get(sid);
    if (!token) { await falhar("sem token para esta loja"); continue; }
    if (!rid) { await falhar("evento sem id de pedido", true); continue; }

    const r = await api(sid, token, `/orders/${rid}?aggregates=fulfillment_orders`);
    await dormir(INTERVALO_MS);
    if (r.status === 404) { await falhar("pedido não encontrado na Nuvemshop", true); continue; }
    if (r.status === 429) { await falhar("limite da API (429)"); res.parou_por_tempo = true; break; }
    if (!r.ok) { await falhar(`HTTP ${r.status}`); continue; }
    try {
      await gravar(await r.json());
      res.pedidos_gravados++;
      await supabase.from("nuvemshop_webhook_eventos")
        .update({ processado_em: agora(), erro: null, tentativas })
        .in("id", ids);
    } catch (err) {
      await falhar((err as Error).message);
    }
  }
  return res;
}

async function modoVarredura(inicio: number, horas: number) {
  const tk = await tokens();
  const desde = new Date(Date.now() - horas * 3600_000).toISOString();
  const res = { desde, lojas: tk.size, pedidos_gravados: 0, paginas: 0, erros: [] as string[], parou_por_tempo: false };
  for (const [sid, token] of tk) {
    for (let pagina = 1; ; pagina++) {
      if (Date.now() - inicio > ORCAMENTO_MS) { res.parou_por_tempo = true; break; }
      const r = await api(sid, token, `/orders?updated_at_min=${encodeURIComponent(desde)}&per_page=200&page=${pagina}`);
      await dormir(INTERVALO_MS);
      // Loja sem pedido no período responde 404 "Last page is 0".
      if (r.status === 404) break;
      if (!r.ok) { res.erros.push(`loja ${sid} página ${pagina}: HTTP ${r.status}`); break; }
      const lista: Obj[] = await r.json();
      res.paginas++;
      for (const o of lista) {
        if (Date.now() - inicio > ORCAMENTO_MS) { res.parou_por_tempo = true; break; }
        try {
          // a lista não traz o envio: relê o pedido; sem ele não grava (apagaria o frete já guardado)
          const d = await api(sid, token, `/orders/${o.id}?aggregates=fulfillment_orders`);
          await dormir(INTERVALO_MS);
          if (!d.ok) throw new Error(`pedido ${o.id}: HTTP ${d.status}`);
          await gravar(await d.json()); res.pedidos_gravados++;
        }
        catch (err) { res.erros.push((err as Error).message); }
      }
      if (lista.length < 200) break;
    }
  }
  return res;
}

Deno.serve(async (req: Request) => {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return json(500, { erro: "secrets do Supabase ausentes" });
  const url = new URL(req.url);
  const modo = url.searchParams.get("modo") || "fila";
  const inicio = Date.now();

  try {
    if (modo === "mapear") {
      if (req.method !== "POST") return json(405, { erro: "mande o pedido no corpo (POST)" });
      return json(200, mapear(await req.json()));
    }
    let res: Obj;
    if (modo === "fila") res = await modoFila(inicio);
    else if (modo === "varredura") res = await modoVarredura(inicio, Number(url.searchParams.get("horas")) || 36);
    else return json(400, { erro: `modo desconhecido: ${modo}` });

    if ((res.pedidos_gravados || 0) > 0) {
      const { data, error } = await supabase.rpc("nuvemshop_congelar_cmv");
      res.cmv_congelados = error ? `erro: ${error.message}` : data;
    }
    res.ms = Date.now() - inicio;
    return json(200, res);
  } catch (err) {
    return json(500, { erro: (err as Error).message, ms: Date.now() - inicio });
  }
});
