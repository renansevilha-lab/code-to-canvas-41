// ============================================================================
// Edge Function: shopee-destravar v4 (02/dez/2026) — rotina diária, pedido do dono (v2: nota da Bumi pelo Tiny da SVL;
// v3: EMITE a NF do pedido aprovado e sem nota há 4 h+ — Ottz no Tiny Ottz, Bumi na cópia do Tiny SVL; cron às 07h;
// v4: NÃO emite pelo Tiny o pedido que já tem nota emitida pelo app (nfe_emissao) — a nota da Bumi passou a sair do app)
// ----------------------------------------------------------------------------
// Pedido Shopee FATURADO no Tiny que segue "aguardando confirmar o envio" na Shopee não tem
// rastreio nem etiqueta (o Tiny emitiu a NF e não chamou o ship_order). Em 12/nov eram 23 na
// Ottz e 14 na Bumi. Esta rotina, 1×/dia antes da bancada:
//   1. candidatos = pedidos (as duas lojas) READY_TO_SHIP no espelho, de 2 h a 10 dias, com o
//      pedido "faturada" no Tiny; fora Full, Retirada pelo Comprador e Turbo; 1 tentativa/dia;
//   2. confere AO VIVO (get_shipping_parameter): já confirmado → nada; coleta disponível →
//      ship_order no endereço padrão e no horário recomendado (o mesmo da shopee-ship);
//   3. a Shopee recusou por falta de nota e o pedido é da Ottz com a nota "pending" na Shopee →
//      manda o XML da NF (Tiny Ottz, upload_invoice_doc) e tenta confirmar UMA vez de novo.
//      Bumi (v2): a NF fica no Tiny da SVL — acha a nota pelos itens + "Ref. ao pedido" e manda o XML.
//      Nota que a Shopee recebeu e recusa → só avisa;
//   3b. (v3) pedido READY_TO_SHIP há 4 h+ com o pedido "aprovada" no Tiny e SEM nota (o faturamento
//      automático do Tiny não pegou — em 19–23/nov foram 18 da Bumi): gera a NF a partir do pedido
//      (POST /pedidos/{id}/gerar-nota-fiscal, modelo 55) e autoriza (POST /notas/{id}/emitir).
//      Ottz → no próprio pedido do Tiny Ottz (nunca se o canal for Bumi). Bumi → na CÓPIA do Tiny SVL,
//      achada pelo número da Shopee EXATO (numeroOrdemCompra) e só se a cópia não tem nota, não está
//      cancelada e tem o MESMO valor do pedido. Autorizada → segue o passo 2/3 (confirma o envio; XML
//      se a Shopee pedir). Rejeitada/divergente → não insiste, avisa. Teto de 60 emissões por dia.
//      (v4) pedido com nota do app em nfe_emissao (autorizada, enviando ou incerta) fica de fora.
//   4. registra cada pedido em debug_fulfillment (modulo shopee-destravar) e avisa no Discord
//      (canal pedidos) o que destravou e o que precisa de gente. Silêncio sem nada a fazer.
// A etiqueta sai sozinha depois: o pregerar (3 em 3 min) gera a de quem ganhou rastreio.
//   ?modulo=previa  → só lê (candidatos + o que faria)        ?modulo=rotina → executa
//   ?modulo=previa&testar=SN1,SN2 → só lê: o caminho do "sem nota" nesses pedidos (acha a cópia SVL etc.)
//   ?modulo=nota-pendente[&confirmar=1] (v15, 28/dez/2026, pedido do dono) → Ottz: a nota JÁ existe no Tiny e ficou
//      PENDENTE (situação 1, criada há 1 h+): transmite ESSA nota UMA vez (nunca cria outra); autorizada → XML + envio;
//      recusada → não insiste, avisa. Cron de hora em hora, 7h–21h. Sem confirmar = só lê.
// Chave publicável aceita (cron 1×/dia): só executa a regra fixa acima. Orçamento 22 s/chamada;
// o cron (174, 07h02–07h22 BRT) chama 5 vezes seguidas e cada chamada continua de onde a outra parou.
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SB_URL, SRK);
const SHOPEE_HOST = Deno.env.get("SHOPEE_HOST") || "https://partner.shopeemobile.com";
const TINY_HOST = Deno.env.get("TINY_API_HOST") || "https://api.tiny.com.br/public-api/v3";
const LOJAS: Record<number, string> = { 522186766: "Ottz", 759046323: "Bumi" };
const OTTZ = 522186766;
const ORCAMENTO_MS = 22_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
const ctxCache = new Map<number, Ctx>();
async function ctxShopee(shopId: number): Promise<Ctx> {
  if (ctxCache.has(shopId)) return ctxCache.get(shopId)!;
  const { data, error } = await db.from("oauth_tokens_shopee").select("shop_id, partner_id, access_token").eq("shop_id", shopId).single();
  if (error || !data) throw new Error(`token da Shopee não encontrado para a loja ${shopId}`);
  const cr = credShopee(data.partner_id as number);
  const c = { shopId: Number(data.shop_id), partnerId: cr.partner_id, partnerKey: cr.partner_key, token: data.access_token as string };
  ctxCache.set(shopId, c);
  return c;
}
async function urlLoja(c: Ctx, path: string): Promise<URL> {
  const ts = Math.floor(Date.now() / 1000);
  const url = new URL(`${SHOPEE_HOST}${path}`);
  url.searchParams.set("partner_id", String(c.partnerId));
  url.searchParams.set("timestamp", String(ts));
  url.searchParams.set("access_token", c.token);
  url.searchParams.set("shop_id", String(c.shopId));
  url.searchParams.set("sign", await hmacHex(c.partnerKey, `${c.partnerId}${path}${ts}${c.token}${c.shopId}`));
  return url;
}
async function lerJson(r: Response) {
  const txt = await r.text();
  try { return JSON.parse(txt); } catch { return { error: "resposta_nao_json", message: txt.slice(0, 300) }; }
}
async function sGet(c: Ctx, path: string, params: Record<string, string>) {
  const url = await urlLoja(c, path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return lerJson(await fetch(url.toString()));
}
async function sPost(c: Ctx, path: string, body: unknown) {
  const url = await urlLoja(c, path);
  return lerJson(await fetch(url.toString(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}

/** Coleta: endereço padrão (senão o de coleta, senão o 1º) e o horário recomendado. null = não há coleta. */
function escolherColeta(resp: any): { address_id: number; pickup_time_id: string } | null {
  const lista = (resp?.response?.pickup?.address_list ?? []) as any[];
  if (!resp?.response?.info_needed?.pickup || !lista.length) return null;
  const end = lista.find((a) => (a.address_flag ?? []).includes("default_address")) ?? lista.find((a) => (a.address_flag ?? []).includes("pickup_address")) ?? lista[0];
  const slots = (end.time_slot_list ?? []) as any[];
  const slot = slots.find((s) => (s.flags ?? []).includes("recommended")) ?? slots[0];
  if (!slot) return null;
  return { address_id: Number(end.address_id), pickup_time_id: String(slot.pickup_time_id) };
}

async function tinyToken(): Promise<string> {
  const { data } = await db.from("oauth_tokens_tiny").select("access_token").eq("conta", "ottz").order("atualizado_em", { ascending: false }).limit(1).single();
  if (!data?.access_token) throw new Error("token do Tiny não encontrado");
  return String(data.access_token);
}
/** Ottz: manda o XML da NF do Tiny à Shopee. Devolve o status da nota na Shopee depois (valid/pending/…). */
async function mandarXml(c: Ctx, orderSn: string): Promise<{ ok: boolean; detalhe: string }> {
  const { data: pt } = await db.from("pedidos_tiny").select("tiny_pedido_id").eq("numero_ecommerce", orderSn).maybeSingle();
  if (!pt?.tiny_pedido_id) return { ok: false, detalhe: "pedido fora do espelho do Tiny" };
  const x = await xmlDaNotaOttz(String(pt.tiny_pedido_id));
  if (!x.xml) return { ok: false, detalhe: x.detalhe, leitura: x.leitura } as { ok: boolean; detalhe: string };
  return await subirXml(c, orderSn, x.xml, x.rotulo);
}
/** XML da NF do pedido no Tiny da Ottz (v3, com nova tentativa no limite de chamadas).
 *  10/dez/2026: a versão antiga lia o pedido sem tratar o 429 e, com o Tiny ocupado, dizia "o pedido não tem NF" — 185
 *  pedidos faturados e COM nota ficaram sem os dados fiscais na Shopee. `leitura: true` = não deu para ler (tentar de novo). */
async function xmlDaNotaOttz(tinyPedidoId: string): Promise<{ xml?: string; rotulo: string; detalhe: string; leitura?: boolean }> {
  const tk = await tinyToken();
  const ped = await tinyFetch(tk, `/pedidos/${tinyPedidoId}`);
  if (!ped?.id) return { rotulo: "", detalhe: "não consegui ler o pedido no Tiny da Ottz", leitura: true };
  const idNota = ped?.notaFiscal?.id ?? ped?.idNotaFiscal;
  if (!idNota) return { rotulo: "", detalhe: "o pedido não tem NF no Tiny da Ottz" };
  if (String(ped?.notaFiscal?.situacao ?? "") !== "6" && String(ped?.notaFiscal?.situacao ?? "") !== "7") return { rotulo: "", detalhe: `NF ${ped?.notaFiscal?.numero} na situação ${ped?.notaFiscal?.situacao} no Tiny` };
  const xj = await tinyFetch(tk, `/notas/${idNota}/xml`);
  const xml = String(xj?.xmlNfe ?? "");
  if (!xml.includes("<nfeProc")) return { rotulo: "", detalhe: "o Tiny não devolveu o XML da NF", leitura: true };
  return { xml, rotulo: `NF ${ped?.notaFiscal?.numero}`, detalhe: "ok" };
}

// ---------------------------------------------------------------- Bumi: a NF fica no Tiny da SVL (v3)
// A conta SVL do Tiny recebe uma cópia SEM canal do pedido da Bumi e emite a NF lá; a nota não diz o
// pedido da Shopee na listagem, só na observação do detalhe ("Ref. ao pedido número <order_sn>").
// Caminho: itens do pedido (Tiny Ottz, kit aberto nos componentes) → notas da SVL do dia do pedido em
// diante com os MESMOS itens → detalhe de cada candidata até achar a observação → XML (v3 /notas/{id}/xml).
async function tinyFetch(token: string, path: string): Promise<any> {
  for (let t = 0; t < 3; t++) {
    const r = await fetch(`${TINY_HOST}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (r.status === 429) { await pausa(2500 * (t + 1)); continue; }
    return await r.json().catch(() => null);
  }
  return null;
}
async function tokenTiny(conta: string): Promise<string> {
  const { data } = await db.from("oauth_tokens_tiny").select("access_token").eq("conta", conta).order("atualizado_em", { ascending: false }).limit(1).single();
  if (!data?.access_token) throw new Error(`token do Tiny (${conta}) não encontrado`);
  return String(data.access_token);
}
const notasSvlCache = new Map<string, any[]>();
async function notasSvl(tk: string, de: string, ate: string): Promise<any[]> {
  const chave = `${de}|${ate}`;
  if (notasSvlCache.has(chave)) return notasSvlCache.get(chave)!;
  const todas: any[] = [];
  for (let off = 0; off < 1200; off += 100) {
    const j = await tinyFetch(tk, `/notas?tipo=S&dataInicial=${de}&dataFinal=${ate}&limit=100&offset=${off}`);
    const itens = (j?.itens ?? []) as any[];
    todas.push(...itens);
    if (itens.length < 100) break;
    await pausa(300);
  }
  notasSvlCache.set(chave, todas);
  return todas;
}
const assinaturaItens = (lista: { sku: string; q: number }[]) => {
  const m = new Map<string, number>();
  for (const i of lista) m.set(i.sku, (m.get(i.sku) ?? 0) + i.q);
  return [...m.entries()].sort().map(([s, q]) => `${s}x${q}`).join("+");
};
async function mandarXmlBumi(c: Ctx, orderSn: string): Promise<{ ok: boolean; detalhe: string }> {
  const { data: pt } = await db.from("pedidos_tiny").select("tiny_pedido_id").eq("numero_ecommerce", orderSn).maybeSingle();
  if (!pt?.tiny_pedido_id) return { ok: false, detalhe: "pedido fora do espelho do Tiny" };
  const ped = await tinyFetch(await tokenTiny("ottz"), `/pedidos/${pt.tiny_pedido_id}`);
  const itensPed = ((ped?.itens ?? []) as any[]).map((i) => ({ sku: String(i.produto?.sku ?? i.produto?.codigo ?? ""), q: Number(i.quantidade ?? 0) })).filter((i) => i.sku);
  if (!itensPed.length || !ped?.data) return { ok: false, detalhe: "não consegui ler os itens do pedido no Tiny" };
  // a NF da SVL abre o kit nos componentes
  const { data: kits } = await db.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", itensPed.map((i) => i.sku));
  const esperado: { sku: string; q: number }[] = [];
  for (const i of itensPed) {
    const comps = ((kits ?? []) as any[]).filter((k) => String(k.sku_kit) === i.sku);
    if (comps.length) for (const k of comps) esperado.push({ sku: String(k.sku_componente), q: i.q * (Number(k.quantidade) || 1) });
    else esperado.push(i);
  }
  const alvoNormal = assinaturaItens(itensPed), alvoAberto = assinaturaItens(esperado);
  const tk = await tokenTiny("svl");
  const de = String(ped.data).slice(0, 10);
  const ate = new Date(Math.min(Date.parse(`${de}T12:00:00Z`) + 3 * 86400_000, Date.now())).toISOString().slice(0, 10);
  const notas = await notasSvl(tk, de, ate);
  const cands = notas.filter((n) => ["6", "7"].includes(String(n.situacao)) && [alvoNormal, alvoAberto].includes(
    assinaturaItens(((n.itens ?? []) as any[]).map((i) => ({ sku: String(i.codigo ?? ""), q: Number(i.quantidade ?? 0) })))));
  if (!cands.length) return { ok: false, detalhe: `não achei no Tiny da SVL nota autorizada com os itens ${alvoAberto} (de ${de} a ${ate})` };
  // produto comum = dezenas de notas iguais no dia: olha primeiro as de MESMO valor do pedido no Tiny e as do dia do faturamento
  const valorPed = Number(ped.valorTotalProdutos ?? ped.valorTotalPedido ?? 0);
  const diaFat = String(ped.dataFaturamento ?? "").slice(0, 10);
  const peso = (n: any) => (Math.abs(Number(n.valor ?? 0) - valorPed) < 0.02 ? 0 : 2) + (diaFat && String(n.dataEmissao ?? "") === diaFat ? 0 : 1);
  const ordem = [...cands].sort((x, y) => peso(x) - peso(y));
  const limite = Date.now() + 12_000;
  let achada: any = null; let vistas = 0;
  for (const n of ordem.slice(0, 40)) {
    if (Date.now() > limite) break;
    const det = await tinyFetch(tk, `/notas/${n.id}`);
    vistas++;
    if (String(det?.observacoes ?? "").includes(orderSn)) { achada = det; break; }
    await pausa(300);
  }
  if (!achada) return { ok: false, detalhe: `olhei ${vistas} das ${cands.length} notas da SVL com os mesmos itens e nenhuma cita o pedido ${orderSn}` };
  const xj = await tinyFetch(tk, `/notas/${achada.id}/xml`);
  const xml = String(xj?.xmlNfe ?? "");
  if (!xml.includes("<nfeProc")) return { ok: false, detalhe: `o Tiny da SVL não devolveu o XML da NF ${achada.numero}` };
  return await subirXml(c, orderSn, xml, `NF ${achada.numero}/${achada.serie} (Tiny SVL)`);
}
/** Sobe o XML à Shopee e devolve se a nota ficou "valid". */
async function subirXml(c: Ctx, orderSn: string, xml: string, rotulo: string): Promise<{ ok: boolean; detalhe: string }> {
  const fd = new FormData();
  fd.append("order_sn", orderSn); fd.append("file_type", "4");
  fd.append("file", new Blob([xml], { type: "text/xml" }), `NFe-${orderSn}.xml`);
  const up = await lerJson(await fetch((await urlLoja(c, "/api/v2/order/upload_invoice_doc")).toString(), { method: "POST", body: fd }));
  if (up?.error) return { ok: false, detalhe: `a Shopee recusou o XML da ${rotulo}: ${up.error} ${up.message ?? ""}`.trim() };
  const det = await sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: orderSn, response_optional_fields: "invoice_data" });
  const st = det?.response?.order_list?.[0]?.invoice_data?.status ?? "?";
  return { ok: st === "valid", detalhe: `XML da ${rotulo} enviado; nota na Shopee: ${st}` };
}

// ---------------------------------------------------------------- v3: pedido SEM nota → emite a NF
const HORAS_SEM_NOTA = 4;
const LIMITE_EMISSOES_DIA = 60;
const LOG_NF = "shopee-destravar-nf";

async function tinyPost(token: string, path: string, body: unknown): Promise<{ status: number; j: any }> {
  for (let t = 0; t < 3; t++) {
    const r = await fetch(`${TINY_HOST}${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (r.status === 429) { await pausa(2500 * (t + 1)); continue; }
    return { status: r.status, j: await r.json().catch(() => null) };
  }
  return { status: 429, j: null };
}
const ordemDe = (p: any) => String(p?.numeroOrdemCompra || p?.ecommerce?.numeroPedidoEcommerce || "").trim().toUpperCase();
const temNota = (p: any) => !!(p?.idNotaFiscal || p?.notaFiscal?.id);
const cancelado = (p: any) => String(p?.situacao ?? "") === "2" || /cancel/i.test(String(p?.situacao ?? ""));
const valorDe = (p: any) => Number(p?.valorTotalPedido ?? p?.valor ?? 0);
const msgTiny = (j: any) => String(j?.mensagem ?? j?.message ?? (Array.isArray(j?.detalhes) ? j.detalhes.map((d: any) => d?.mensagem ?? d).join("; ") : "") ?? "").slice(0, 200) || JSON.stringify(j ?? {}).slice(0, 200);

/** Cópia do pedido Bumi no Tiny da SVL: só vale com o número da Shopee EXATO (numeroOrdemCompra). */
async function acharCopiaSvl(tk: string, orderSn: string, pedOttz: any): Promise<{ pedido: any | null; detalhe: string }> {
  // 1) filtro direto (se a cópia trouxer o número do e-commerce)
  const f = await tinyFetch(tk, `/pedidos?numeroPedidoEcommerce=${encodeURIComponent(orderSn)}&limit=5`);
  for (const p of ((f?.itens ?? []) as any[])) {
    const det = await tinyFetch(tk, `/pedidos/${p.id}`);
    if (ordemDe(det) === orderSn) return { pedido: det, detalhe: "achada pelo filtro" };
  }
  // 2) varre a lista do dia do pedido (order_sn começa com AAMMDD), pré-filtra por valor/CEP e confirma no detalhe
  const m = orderSn.match(/^(\d{2})(\d{2})(\d{2})/);
  const base = m ? Date.parse(`20${m[1]}-${m[2]}-${m[3]}T12:00:00Z`) : Date.parse(String(pedOttz?.data ?? "").slice(0, 10) + "T12:00:00Z");
  if (!Number.isFinite(base)) return { pedido: null, detalhe: "não consegui ler a data do pedido" };
  const d = (n: number) => new Date(Math.min(base + n * 86400_000, Date.now())).toISOString().slice(0, 10);
  const alvoC = Math.round(valorDe(pedOttz) * 100);
  const alvoCep = String(pedOttz?.cliente?.endereco?.cep ?? "").replace(/\D/g, "");
  const alvoDoc = String(pedOttz?.cliente?.cpfCnpj ?? "").replace(/\D/g, "");
  const cands: any[] = []; const vistos = new Set<string>();
  for (let off = 0, pag = 0; pag < 15; off += 100, pag++) {
    const j = await tinyFetch(tk, `/pedidos?dataInicial=${d(-1)}&dataFinal=${d(3)}&limit=100&offset=${off}`);
    const itens = (j?.itens ?? []) as any[];
    for (const p of itens) {
      if (vistos.has(String(p.id))) continue; vistos.add(String(p.id));
      const cep = String(p?.cliente?.endereco?.cep ?? "").replace(/\D/g, "");
      const doc = String(p?.cliente?.cpfCnpj ?? "").replace(/\D/g, "");
      const okDoc = !!alvoDoc && doc === alvoDoc;
      const okCep = !!alvoCep && cep === alvoCep, okValor = Math.round(Number(p.valor ?? 0) * 100) === alvoC;
      if (okDoc || okCep || okValor) cands.push({ ...p, _peso: (okDoc ? 0 : 4) + (okValor ? 0 : 2) + (okCep ? 0 : 1) });
    }
    if (itens.length < 100) break;
    await pausa(250);
  }
  cands.sort((a, b) => a._peso - b._peso);
  const ate = Date.now() + 14_000;
  for (const c of cands.slice(0, 30)) {
    if (Date.now() > ate) break;
    const det = await tinyFetch(tk, `/pedidos/${c.id}`);
    if (ordemDe(det) === orderSn) return { pedido: det, detalhe: `achada na lista (${cands.length} candidatas)` };
    await pausa(200);
  }
  return { pedido: null, detalhe: `nenhuma cópia no Tiny da SVL com o número ${orderSn} (${cands.length} candidatas por valor/CEP)` };
}

/** Gera a NF a partir do pedido e autoriza. Devolve o id da nota e a situação final. */
async function gerarEEmitir(tk: string, idPedido: number | string): Promise<{ ok: boolean; idNota: number | null; numero: string | null; detalhe: string }> {
  const g = await tinyPost(tk, `/pedidos/${idPedido}/gerar-nota-fiscal`, { modelo: 55 });
  const idNota = Number(g.j?.id ?? 0) || null;
  if (g.status >= 300 || !idNota) return { ok: false, idNota: null, numero: null, detalhe: `o Tiny não gerou a nota (HTTP ${g.status}): ${msgTiny(g.j)}` };
  const numero = g.j?.numero != null ? `${g.j.numero}/${g.j.serie ?? ""}` : null;
  await pausa(1500);
  const e = await tinyPost(tk, `/notas/${idNota}/emitir`, { enviarEmail: false });
  let sit = e.j?.situacao != null ? String(e.j.situacao) : null;
  if (!["2", "6", "7"].includes(sit ?? "")) {
    await pausa(3500);
    const rec = await tinyFetch(tk, `/notas/${idNota}`);
    if (rec?.situacao != null) sit = String(rec.situacao);
  }
  if (["2", "6", "7"].includes(sit ?? "")) return { ok: true, idNota, numero, detalhe: `NF ${numero ?? idNota} autorizada` };
  return { ok: false, idNota, numero, detalhe: `NF ${numero ?? idNota} gerada mas não autorizada (situação ${sit ?? "?"}): ${msgTiny(e.j)}` };
}

type SemNota = { order_sn: string; shop_id: number; envio: string };
/** v4: pedidos que já têm nota do app (nfe_emissao) — nunca emitir de novo pelo Tiny. Leitura falhou = null (não emite nada). */
async function comNotaDoApp(ids: string[]): Promise<Set<string> | null> {
  if (!ids.length) return new Set();
  const { data, error } = await db.from("nfe_emissao").select("pedido_ref").eq("ambiente", 1).in("estado", ["autorizada", "enviando", "incerto"]).in("pedido_ref", ids);
  if (error) return null;
  return new Set(((data ?? []) as any[]).map((x) => String(x.pedido_ref)));
}
async function candidatosSemNota(): Promise<SemNota[]> {
  const agora = Date.now();
  const { data: peds } = await db.from("pedidos").select("id, shop_id, opcao_envio, ship_by_date")
    .in("shop_id", Object.keys(LOJAS).map(Number)).eq("status_pedido", "READY_TO_SHIP")
    .gte("data_pedido", new Date(agora - 10 * 86400_000).toISOString()).lte("data_pedido", new Date(agora - HORAS_SEM_NOTA * 3600_000).toISOString())
    .order("ship_by_date", { ascending: true }).limit(500);
  const lista = ((peds ?? []) as any[]).filter((p) => !/full|retirada|turbo/i.test(String(p.opcao_envio ?? "")));
  if (!lista.length) return [];
  const { data: tiny } = await db.from("pedidos_tiny").select("numero_ecommerce, situacao, numero_nota_fiscal").in("numero_ecommerce", lista.map((p) => String(p.id)));
  const semNota = new Set(((tiny ?? []) as any[]).filter((t) => t.situacao === "aprovada" && !t.numero_nota_fiscal).map((t) => String(t.numero_ecommerce)));
  const doApp = await comNotaDoApp([...semNota]);
  if (!doApp) return [];
  const hoje = new Date(agora - 3 * 3600_000).toISOString().slice(0, 10);
  const { data: feitos } = await db.from("debug_fulfillment").select("etapa").in("modulo", ["shopee-destravar", LOG_NF]).gte("criado_em", `${hoje}T03:00:00Z`);
  const ja = new Set(((feitos ?? []) as any[]).map((x) => String(x.etapa)));
  return lista.filter((p) => semNota.has(String(p.id)) && !doApp.has(String(p.id)) && !ja.has(String(p.id)))
    .map((p) => ({ order_sn: String(p.id), shop_id: Number(p.shop_id), envio: String(p.opcao_envio ?? "") }));
}
async function emitidasHoje(): Promise<number> {
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const { count } = await db.from("debug_fulfillment").select("id", { count: "exact", head: true }).eq("modulo", LOG_NF).eq("status_http", 200).gte("criado_em", `${hoje}T03:00:00Z`);
  return count ?? 0;
}

/** v3: emite a NF do pedido sem nota e, autorizada, segue para confirmar o envio. */
async function tratarSemNota(p: SemNota, executar: boolean): Promise<Resultado & { nota?: any }> {
  const loja = LOJAS[p.shop_id] ?? String(p.shop_id);
  // v4: confere de novo na hora (a nota do app pode ter saído depois da lista)
  const doApp = await comNotaDoApp([p.order_sn]);
  if (!doApp || doApp.has(p.order_sn)) return { order_sn: p.order_sn, loja, resultado: "ja_tem_nota", detalhe: "o pedido já tem nota emitida pelo app" };
  const { data: pt } = await db.from("pedidos_tiny").select("tiny_pedido_id, marca_canal").eq("numero_ecommerce", p.order_sn).maybeSingle();
  if (!pt?.tiny_pedido_id) return { order_sn: p.order_sn, loja, resultado: "sem_nota_gente", detalhe: "pedido fora do espelho do Tiny" };
  const tkOttz = await tokenTiny("ottz");
  const pedOttz = await tinyFetch(tkOttz, `/pedidos/${pt.tiny_pedido_id}`);
  if (!pedOttz?.id) return { order_sn: p.order_sn, loja, resultado: "erro_leitura", detalhe: "não consegui ler o pedido no Tiny Ottz" };
  if (cancelado(pedOttz)) return { order_sn: p.order_sn, loja, resultado: "sem_nota_gente", detalhe: "o pedido está cancelado no Tiny" };
  const ehBumiCanal = /bumi/i.test(String(pt.marca_canal ?? "")) || /bumi/i.test(String(pedOttz?.ecommerce?.nome ?? ""));
  let tk: string; let alvo: any; let onde: string;
  if (p.shop_id === OTTZ) {
    if (ehBumiCanal) return { order_sn: p.order_sn, loja, resultado: "sem_nota_gente", detalhe: "loja Ottz mas canal Bumi no Tiny — não emito, conferir" };
    if (temNota(pedOttz)) return { order_sn: p.order_sn, loja, resultado: "ja_tem_nota", detalhe: "o pedido já tem nota no Tiny Ottz (o espelho ainda não viu)" };
    tk = tkOttz; alvo = pedOttz; onde = "Tiny Ottz";
  } else {
    tk = await tokenTiny("svl");
    const c = await acharCopiaSvl(tk, p.order_sn, pedOttz);
    if (!c.pedido) return { order_sn: p.order_sn, loja, resultado: "sem_nota_gente", detalhe: c.detalhe };
    if (cancelado(c.pedido)) return { order_sn: p.order_sn, loja, resultado: "sem_nota_gente", detalhe: `a cópia ${c.pedido.numeroPedido ?? c.pedido.id} está cancelada no Tiny SVL` };
    if (temNota(c.pedido)) return { order_sn: p.order_sn, loja, resultado: "ja_tem_nota", detalhe: `a cópia ${c.pedido.numeroPedido ?? c.pedido.id} já tem nota no Tiny SVL` };
    const vO = valorDe(pedOttz), vS = valorDe(c.pedido);
    if (!(vO > 0) || Math.abs(vO - vS) > 0.05) return { order_sn: p.order_sn, loja, resultado: "sem_nota_gente", detalhe: `valor diferente: pedido R$ ${vO.toFixed(2)} × cópia SVL R$ ${vS.toFixed(2)} — não emito` };
    alvo = c.pedido; onde = `Tiny SVL (cópia ${c.pedido.numeroPedido ?? c.pedido.id})`;
  }
  if (!executar) return { order_sn: p.order_sn, loja, resultado: "emitiria", detalhe: `emitiria a NF no ${onde}, R$ ${valorDe(alvo).toFixed(2)}` };
  const ge = await gerarEEmitir(tk, alvo.id);
  const nota = { onde, id_pedido: alvo.id, id_nota: ge.idNota, numero: ge.numero };
  await db.from("debug_fulfillment").insert({ modulo: LOG_NF, etapa: p.order_sn, status_http: ge.ok ? 200 : 409, resultado: { loja, ...nota, detalhe: ge.detalhe } });
  if (!ge.ok) return { order_sn: p.order_sn, loja, resultado: "nota_recusada", detalhe: `${onde}: ${ge.detalhe}`, nota };
  // autorizada: confirma o envio já (o XML vem desta nota se a Shopee pedir)
  await pausa(2000);
  let xmlPronto: { xml: string; rotulo: string } | undefined;
  try {
    const xj = await tinyFetch(tk, `/notas/${ge.idNota}/xml`);
    const xml = String(xj?.xmlNfe ?? "");
    if (xml.includes("<nfeProc")) xmlPronto = { xml, rotulo: `NF ${ge.numero ?? ge.idNota} (${onde})` };
  } catch { /* segue sem XML; a Shopee pode receber a nota pelo Tiny */ }
  const r = await tratar(p, true, xmlPronto);
  return { ...r, resultado: r.resultado === "confirmado" ? "nota_emitida_confirmado" : r.resultado === "ja_confirmado" ? "nota_emitida" : r.resultado,
    detalhe: `${ge.detalhe} no ${onde}; ${r.detalhe}`, nota };
}

// ---------------------------------------------------------------- v15: nota criada no Tiny e NÃO transmitida (Ottz)
const LOG_PEND = "shopee-nota-pendente";
const HORAS_NOTA_PENDENTE = 1;
const LIMITE_TRANSMISSOES_DIA = 60;
/** Hora em que o Tiny criou a nota (Brasília). null = sem hora na resposta. */
function criadaEm(n: any): number | null {
  const d = String(n?.dataEmissao ?? "").slice(0, 10), h = String(n?.horaEmissao ?? "").match(/\d{2}:\d{2}(:\d{2})?/)?.[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !h) return null;
  const t = Date.parse(`${d}T${h.length === 5 ? h + ":00" : h}-03:00`);
  return Number.isFinite(t) ? t : null;
}
async function notaPendente(executar: boolean): Promise<Response> {
  const inicio = Date.now(); const ORC = 38_000;
  const { data: peds, error: e1 } = await db.from("pedidos").select("id, opcao_envio, data_pedido").eq("shop_id", OTTZ).eq("status_pedido", "READY_TO_SHIP")
    .gte("data_pedido", new Date(inicio - 10 * 86400_000).toISOString()).lte("data_pedido", new Date(inicio - HORAS_NOTA_PENDENTE * 3600_000).toISOString())
    .order("ship_by_date", { ascending: true }).limit(500);
  if (e1) return json({ ok: false, erro: e1.message }, 500);
  const lista = ((peds ?? []) as any[]).filter((p) => !/full|retirada/i.test(String(p.opcao_envio ?? "")));
  const ids = lista.map((p) => String(p.id));
  if (!ids.length) return json({ ok: true, modulo: "nota-pendente", candidatos: 0, resultados: [] });
  const { data: tiny, error: e2 } = await db.from("pedidos_tiny").select("numero_ecommerce, situacao, tiny_pedido_id, marca_canal").in("numero_ecommerce", ids);
  if (e2) return json({ ok: false, erro: e2.message }, 500);
  // leitura do que já foi tentado falhou = não transmite nada
  const { data: logs, error: e3 } = await db.from("debug_fulfillment").select("id, etapa, status_http, resultado").eq("modulo", LOG_PEND).in("etapa", ids);
  if (e3) return json({ ok: false, erro: e3.message }, 500);
  const doApp = await comNotaDoApp(ids);
  if (!doApp) return json({ ok: false, erro: "não consegui ler as notas do app" }, 500);
  const logDe = new Map(((logs ?? []) as any[]).map((l) => [String(l.etapa), l]));
  const tinyDe = new Map(((tiny ?? []) as any[]).filter((t) => t.tiny_pedido_id && !["cancelada", "enviada", "entregue"].includes(String(t.situacao)) && !/bumi/i.test(String(t.marca_canal ?? "")))
    .map((t) => [String(t.numero_ecommerce), String(t.tiny_pedido_id)]));
  // log 200/409 = encerrado; 102/202 = transmitida e ainda sem resposta final (só confere, não transmite de novo)
  const cands = lista.filter((p) => tinyDe.has(String(p.id)) && !doApp.has(String(p.id)) && ![200, 409].includes(Number(logDe.get(String(p.id))?.status_http ?? 0)));
  const hoje = new Date(inicio - 3 * 3600_000).toISOString().slice(0, 10);
  const { count, error: e4 } = await db.from("debug_fulfillment").select("id", { count: "exact", head: true }).eq("modulo", LOG_PEND).gte("criado_em", `${hoje}T03:00:00Z`);
  if (e4) return json({ ok: false, erro: e4.message }, 500);
  let transmitidas = count ?? 0;
  const res: Resultado[] = [];
  let parou: string | null = null; let vistos = 0;
  const tk = cands.length ? await tinyToken() : "";
  const c = cands.length ? await ctxShopee(OTTZ) : null;
  for (const p of cands) {
    if (parou || Date.now() - inicio > ORC - 14_000) break;
    vistos++;
    const sn = String(p.id); const base = { order_sn: sn, loja: "Ottz" };
    let logId: number | null = logDe.get(sn)?.id ?? null;
    const fechar = async (status: number, r: Resultado, nota: any) => {
      res.push(r);
      if (logId != null) await db.from("debug_fulfillment").update({ status_http: status, resultado: { ...r, nota } }).eq("id", logId);
    };
    try {
      const ped = await tinyFetch(tk, `/pedidos/${tinyDe.get(sn)}`);
      if (!ped?.id) { res.push({ ...base, resultado: "leitura", detalhe: "não consegui ler o pedido no Tiny; tento na próxima hora" }); continue; }
      const nf = ped.notaFiscal; let sit = String(nf?.situacao ?? "");
      const nota = { id: nf?.id ?? null, numero: nf?.numero ?? null, serie: nf?.serie ?? null };
      const rot = `NF ${nota.numero}/${nota.serie ?? ""}`;
      if (!nf?.id || cancelado(ped)) continue;
      const jaTransmitida = logId != null;
      if (!jaTransmitida) {
        if (sit !== "1") continue; // só a pendente; autorizada segue pelas outras rotinas, rejeitada é com gente
        const criada = criadaEm(nf) ?? Date.parse(String(p.data_pedido)) + 3600_000; // sem hora: conta da venda, com 1 h a mais
        if (Date.now() - criada < HORAS_NOTA_PENDENTE * 3600_000) continue;
        const det = await sGet(c!, "/api/v2/order/get_order_detail", { order_sn_list: sn, response_optional_fields: "order_status" });
        const st = String(det?.response?.order_list?.[0]?.order_status ?? "");
        if (st !== "READY_TO_SHIP") { res.push({ ...base, resultado: "fora", detalhe: `na Shopee o pedido está ${st || "sem leitura"}` }); continue; }
        if (!executar) { res.push({ ...base, resultado: "transmitiria", detalhe: `${rot} pendente desde ${new Date(criada).toISOString()}` }); continue; }
        if (transmitidas >= LIMITE_TRANSMISSOES_DIA) { parou = `teto de ${LIMITE_TRANSMISSOES_DIA} transmissões por dia`; break; }
        const { data: ins, error: eIns } = await db.from("debug_fulfillment").insert({ modulo: LOG_PEND, etapa: sn, status_http: 102, resultado: { nota, detalhe: "transmitindo" } }).select("id").single();
        if (eIns || !ins) { parou = "não consegui registrar a tentativa"; break; }
        logId = ins.id; transmitidas++;
        // UMA chamada, sem tinyPost: ele repete no 429
        const r = await fetch(`${TINY_HOST}/notas/${nf.id}/emitir`, { method: "POST", headers: { Authorization: `Bearer ${tk}`, Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify({ enviarEmail: false }) });
        const j = await r.json().catch(() => null);
        if (r.status === 429) { // limite de chamadas: o Tiny não processou; libera para a próxima hora
          await db.from("debug_fulfillment").delete().eq("id", logId);
          parou = "limite de chamadas do Tiny"; break;
        }
        const msg = msgTiny(j);
        await pausa(3500);
        const rec = await tinyFetch(tk, `/notas/${nf.id}`);
        sit = String(rec?.situacao ?? "");
        if (!["6", "7"].includes(sit)) {
          if (/656|consumo indevido/i.test(msg)) parou = "SEFAZ 656 (consumo indevido)";
          if (r.status >= 400 || sit === "5" || sit === "10") { await fechar(409, { ...base, resultado: "nota_recusada", detalhe: `${rot} não autorizada: ${msg}` }, nota); continue; }
          await fechar(202, { ...base, resultado: "aguardando", detalhe: `${rot} transmitida, situação ${sit || "?"} no Tiny; confiro na próxima hora` }, nota); continue;
        }
      } else if (!["6", "7"].includes(sit)) {
        if (!executar) { res.push({ ...base, resultado: "aguardando", detalhe: `${rot} já transmitida, situação ${sit}` }); continue; }
        await fechar(409, { ...base, resultado: "nota_recusada", detalhe: `${rot} transmitida e não autorizada (situação ${sit} no Tiny): abrir a nota e ver o motivo` }, nota); continue;
      }
      if (!executar) { res.push({ ...base, resultado: "confirmaria", detalhe: `${rot} autorizada` }); continue; }
      const xj = await tinyFetch(tk, `/notas/${nf.id}/xml`);
      const xml = String(xj?.xmlNfe ?? "");
      const r = await tratar({ order_sn: sn, shop_id: OTTZ }, true, xml.includes("<nfeProc") ? { xml, rotulo: rot } : undefined);
      const ok = ["confirmado", "ja_confirmado"].includes(r.resultado);
      // nota autorizada e envio ainda não: fica 202 e volta na próxima hora (o shopee-xml-lote também tenta)
      await fechar(ok ? 200 : 202, ok ? { ...r, resultado: "nota_emitida", detalhe: `${rot} transmitida e autorizada; ${r.detalhe}` } : { ...r, resultado: "aguardando", detalhe: `${rot} autorizada; envio: ${r.detalhe}` }, nota);
    } catch (e) { res.push({ ...base, resultado: "erro", detalhe: String(e instanceof Error ? e.message : e).slice(0, 200) }); }
  }
  if (executar) await avisar(res, `nota criada no Tiny e parada há ${HORAS_NOTA_PENDENTE} h+`, "shopee-destravar · notas pendentes, de hora em hora");
  return json({ ok: true, modulo: "nota-pendente", executar, candidatos: cands.length, vistos, faltam: cands.length - vistos, parou, resultados: res });
}

type Resultado = { order_sn: string; loja: string; resultado: string; detalhe: string };

async function candidatos(): Promise<{ order_sn: string; shop_id: number; envio: string }[]> {
  const agora = Date.now();
  const { data: peds } = await db.from("pedidos").select("id, shop_id, opcao_envio")
    .in("shop_id", Object.keys(LOJAS).map(Number)).eq("status_pedido", "READY_TO_SHIP")
    .gte("data_pedido", new Date(agora - 10 * 86400_000).toISOString()).lte("data_pedido", new Date(agora - 2 * 3600_000).toISOString())
    .limit(500);
  const lista = ((peds ?? []) as any[]).filter((p) => !/full|retirada|turbo/i.test(String(p.opcao_envio ?? "")));
  if (!lista.length) return [];
  const { data: tiny } = await db.from("pedidos_tiny").select("numero_ecommerce, situacao").in("numero_ecommerce", lista.map((p) => String(p.id)));
  const faturados = new Set(((tiny ?? []) as any[]).filter((t) => t.situacao === "faturada").map((t) => String(t.numero_ecommerce)));
  // 1 tentativa por pedido por dia (dia de Brasília)
  const hoje = new Date(agora - 3 * 3600_000).toISOString().slice(0, 10);
  const { data: feitos } = await db.from("debug_fulfillment").select("etapa").eq("modulo", "shopee-destravar").gte("criado_em", `${hoje}T03:00:00Z`);
  const ja = new Set(((feitos ?? []) as any[]).map((x) => String(x.etapa)));
  return lista.filter((p) => faturados.has(String(p.id)) && !ja.has(String(p.id)))
    .map((p) => ({ order_sn: String(p.id), shop_id: Number(p.shop_id), envio: String(p.opcao_envio ?? "") }));
}

async function tratar(p: { order_sn: string; shop_id: number }, executar: boolean, xmlPronto?: { xml: string; rotulo: string }): Promise<Resultado> {
  const loja = LOJAS[p.shop_id] ?? String(p.shop_id);
  const c = await ctxShopee(p.shop_id);
  const par = await sGet(c, "/api/v2/logistics/get_shipping_parameter", { order_sn: p.order_sn });
  if (par?.error) {
    const msg = `${par.error} ${par.message ?? ""}`.trim();
    if (/not eligible|already|package/i.test(msg)) return { order_sn: p.order_sn, loja, resultado: "ja_confirmado", detalhe: msg };
    return { order_sn: p.order_sn, loja, resultado: "erro_leitura", detalhe: msg };
  }
  const coleta = escolherColeta(par);
  if (!coleta) return { order_sn: p.order_sn, loja, resultado: "sem_coleta", detalhe: `a Shopee não ofereceu coleta (pede: ${JSON.stringify(par?.response?.info_needed ?? {})})` };
  if (!executar) return { order_sn: p.order_sn, loja, resultado: "confirmaria", detalhe: `coleta endereço ${coleta.address_id}, horário ${coleta.pickup_time_id}` };
  let so = await sPost(c, "/api/v2/logistics/ship_order", { order_sn: p.order_sn, pickup: coleta });
  if (!so?.error) return { order_sn: p.order_sn, loja, resultado: "confirmado", detalhe: "envio confirmado" };
  const msg = `${so.error} ${so.message ?? ""}`.trim();
  if (!/lack_of_invoice/i.test(msg)) return { order_sn: p.order_sn, loja, resultado: "recusado", detalhe: msg };
  // falta de nota: só a Ottz tem a NF no Tiny que o app lê; e só se a Shopee está com a nota "pending"
  const det = await sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: p.order_sn, response_optional_fields: "invoice_data" });
  const stNota = det?.response?.order_list?.[0]?.invoice_data?.status ?? "?";
  if (stNota !== "pending") {
    return { order_sn: p.order_sn, loja, resultado: "nota_invalida", detalhe: `a Shopee não aceita a nota que recebeu (status ${stNota}): conferir a NF no Tiny${p.shop_id !== OTTZ ? " da SVL" : ""}. ${msg}` };
  }
  const x = xmlPronto ? await subirXml(c, p.order_sn, xmlPronto.xml, xmlPronto.rotulo)
    : p.shop_id === OTTZ ? await mandarXml(c, p.order_sn) : await mandarXmlBumi(c, p.order_sn);
  if (!x.ok) return { order_sn: p.order_sn, loja, resultado: (x as { leitura?: boolean }).leitura ? "erro_leitura" : "nota_invalida", detalhe: x.detalhe };
  await pausa(1500);
  so = await sPost(c, "/api/v2/logistics/ship_order", { order_sn: p.order_sn, pickup: coleta });
  if (!so?.error) return { order_sn: p.order_sn, loja, resultado: "confirmado", detalhe: `${x.detalhe}; envio confirmado` };
  return { order_sn: p.order_sn, loja, resultado: "recusado", detalhe: `${x.detalhe}; confirmação recusada: ${so.error} ${so.message ?? ""}`.trim() };
}

async function avisar(res: Resultado[], motivo = `pedido aprovado e sem nota há ${HORAS_SEM_NOTA} h+`, rodape = "shopee-destravar · rotina diária") {
  const ok = res.filter((r) => r.resultado === "confirmado");
  const emit = res.filter((r) => r.resultado.startsWith("nota_emitida"));
  const gente = res.filter((r) => ["nota_invalida", "recusado", "sem_coleta", "erro_leitura", "sem_nota_gente", "nota_recusada"].includes(r.resultado));
  if (!ok.length && !emit.length && !gente.length) return;
  const linhas: string[] = [];
  if (emit.length) linhas.push(`**${emit.length} nota(s) emitida(s) automaticamente** — ${motivo}:\n${emit.map((r) => `• ${r.loja} ${r.order_sn} — ${r.detalhe.slice(0, 140)}`).join("\n")}`);
  if (ok.length) linhas.push(`**${ok.length} destravado(s)** — envio confirmado na Shopee; a etiqueta sai em minutos pela Separação:\n${ok.map((r) => `• ${r.loja} ${r.order_sn}`).join("\n")}`);
  if (gente.length) linhas.push(`**${gente.length} precisa(m) de gente:**\n${gente.map((r) => `• ${r.loja} ${r.order_sn} — ${r.detalhe.slice(0, 160)}`).join("\n")}`);
  try {
    await fetch(`${SB_URL}/functions/v1/discord-notify`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SRK}` },
      body: JSON.stringify({ canal: "pedidos", nivel: gente.length ? "aviso" : "ok", rodape,
        titulo: "Shopee: pedidos travados (sem nota / sem envio confirmado)", descricao: linhas.join("\n\n").slice(0, 3900) }),
    });
  } catch { /* melhor-esforço */ }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const modulo = url.searchParams.get("modulo") || "previa";
  // ?modulo=nota&loja=ottz|svl&pedidos=A,B → só leitura: a nota que a Shopee tem de cada pedido (diagnóstico)
  if (modulo === "nota") {
    const shop = url.searchParams.get("loja") === "svl" ? 759046323 : OTTZ;
    const lista = (url.searchParams.get("pedidos") || "").split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^[0-9A-Z]{10,20}$/.test(s)).slice(0, 50);
    if (!lista.length) return json({ ok: false, erro: "informe pedidos" }, 400);
    const c = await ctxShopee(shop);
    const det = await sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: lista.join(","), response_optional_fields: "order_status,invoice_data,total_amount,package_list" });
    return json({ ok: !det?.error, erro: det?.error || null, pedidos: ((det?.response?.order_list ?? []) as any[]).map((o) => ({ order_sn: o.order_sn, status: o.order_status, total: o.total_amount, nota: o.invoice_data, pacote: o.package_list?.[0]?.logistics_status ?? null })) });
  }
  // ?modulo=xml-lote[&confirmar=1][&pedidos=A,B] → Ottz: pedido faturado no Tiny (COM nota) e com a nota "pending" na Shopee:
  // manda o XML da nota do Tiny à Shopee e, aceito, confirma o envio UMA vez. Sem confirmar = só a lista. Cada pedido
  // é tentado de novo depois de 15 min enquanto a Shopee recusar ("cannot accept invoices yet" no pico); log shopee-xml-lote.
  if (modulo === "xml-lote") {
    const inicio = Date.now(); const ORC = 40_000;
    const executar = url.searchParams.get("confirmar") === "1";
    const pedidosPedidos = (url.searchParams.get("pedidos") || "").split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^[0-9A-Z]{10,20}$/.test(s));
    let q = db.from("pedidos").select("id, opcao_envio, ship_by_date").eq("shop_id", OTTZ).eq("status_pedido", "READY_TO_SHIP");
    q = pedidosPedidos.length ? q.in("id", pedidosPedidos)
      : q.gte("data_pedido", new Date(Date.now() - 6 * 86400_000).toISOString()).lte("data_pedido", new Date(Date.now() - 30 * 60_000).toISOString());
    const { data: peds, error: ePeds } = await q.order("ship_by_date", { ascending: true }).limit(500);
    if (ePeds) return json({ ok: false, erro: ePeds.message }, 500);
    const lista = ((peds ?? []) as any[]).filter((p) => !/full|turbo/i.test(String(p.opcao_envio ?? "")));
    const ids = lista.map((p) => String(p.id));
    const { data: tiny, error: eTiny } = ids.length ? await db.from("pedidos_tiny").select("numero_ecommerce, situacao, tiny_pedido_id").in("numero_ecommerce", ids) : { data: [], error: null };
    if (eTiny) return json({ ok: false, erro: eTiny.message }, 500);
    const tinyDe = new Map(((tiny ?? []) as any[]).filter((t) => t.situacao === "faturada" && t.tiny_pedido_id).map((t) => [String(t.numero_ecommerce), String(t.tiny_pedido_id)]));
    const { data: logs } = ids.length ? await db.from("debug_fulfillment").select("etapa, status_http, criado_em").eq("modulo", "shopee-xml-lote").in("etapa", ids).gte("criado_em", new Date(Date.now() - 86400_000).toISOString()) : { data: [] };
    const recente = new Set(((logs ?? []) as any[]).filter((l) => Number(l.status_http) === 200 || Date.parse(l.criado_em) > Date.now() - 15 * 60_000).map((l) => String(l.etapa)));
    const cands = lista.filter((p) => tinyDe.has(String(p.id)) && !recente.has(String(p.id)));
    if (!executar) return json({ ok: true, modulo, candidatos: cands.length, pedidos: cands.slice(0, 300).map((p) => p.id) });
    const c = await ctxShopee(OTTZ);
    const res: Resultado[] = [];
    for (let i = 0; i < cands.length && Date.now() - inicio < ORC; i += 50) {
      const bloco = cands.slice(i, i + 50).map((p) => String(p.id));
      const det = await sGet(c, "/api/v2/order/get_order_detail", { order_sn_list: bloco.join(","), response_optional_fields: "order_status,invoice_data" });
      if (det?.error) return json({ ok: false, erro: `Shopee: ${det.error} ${det.message ?? ""}`, resultados: res }, 502);
      const vivo = new Map(((det?.response?.order_list ?? []) as any[]).map((o) => [String(o.order_sn), o]));
      for (const sn of bloco) {
        if (Date.now() - inicio > ORC) break;
        const o = vivo.get(sn);
        let r: Resultado;
        try {
          if (!o) r = { order_sn: sn, loja: "Ottz", resultado: "erro_leitura", detalhe: "a Shopee não devolveu o pedido" };
          else if (String(o.order_status) !== "READY_TO_SHIP") r = { order_sn: sn, loja: "Ottz", resultado: "ja_confirmado", detalhe: `status ${o.order_status} na Shopee` };
          else {
            let nota = o.invoice_data?.status === "valid" ? { ok: true, detalhe: "a Shopee já tinha a nota" } : null;
            if (!nota) {
              const x = await xmlDaNotaOttz(tinyDe.get(sn)!);
              nota = x.xml ? await subirXml(c, sn, x.xml, x.rotulo) : { ok: false, detalhe: x.detalhe };
            }
            if (!nota.ok) r = { order_sn: sn, loja: "Ottz", resultado: "nota_invalida", detalhe: nota.detalhe };
            else {
              const par = await sGet(c, "/api/v2/logistics/get_shipping_parameter", { order_sn: sn });
              const coleta = par?.error ? null : escolherColeta(par);
              if (!coleta) {
                const msg = par?.error ? `${par.error} ${par.message ?? ""}`.trim() : JSON.stringify(par?.response?.info_needed ?? {});
                r = { order_sn: sn, loja: "Ottz", resultado: /not eligible|already|package/i.test(msg) ? "ja_confirmado" : "sem_coleta", detalhe: `${nota.detalhe}; sem coleta: ${msg}` };
              } else {
                await pausa(800);
                const so = await sPost(c, "/api/v2/logistics/ship_order", { order_sn: sn, pickup: coleta });
                r = so?.error ? { order_sn: sn, loja: "Ottz", resultado: "recusado", detalhe: `${nota.detalhe}; confirmação recusada: ${so.error} ${so.message ?? ""}`.trim() }
                  : { order_sn: sn, loja: "Ottz", resultado: "confirmado", detalhe: `${nota.detalhe}; envio confirmado` };
              }
            }
          }
        } catch (e) { r = { order_sn: sn, loja: "Ottz", resultado: "erro", detalhe: String(e instanceof Error ? e.message : e).slice(0, 200) }; }
        res.push(r);
        // 200 = resolvido (nota aceita); o resto volta em 15 min
        const resolvido = ["confirmado", "ja_confirmado", "sem_coleta", "recusado"].includes(r.resultado);
        await db.from("debug_fulfillment").insert({ modulo: "shopee-xml-lote", etapa: sn, status_http: resolvido ? 200 : 409, resultado: r });
      }
    }
    const conta = (k: string) => res.filter((r) => r.resultado === k).length;
    return json({ ok: true, modulo, candidatos: cands.length, tratados: res.length, confirmados: conta("confirmado"), ja: conta("ja_confirmado"),
      sem_coleta: conta("sem_coleta"), recusados_envio: conta("recusado"), nota_recusada: conta("nota_invalida"), erros: conta("erro") + conta("erro_leitura"), resultados: res });
  }
  if (modulo === "nota-pendente") {
    try { return await notaPendente(url.searchParams.get("confirmar") === "1"); }
    catch (e) { return json({ ok: false, erro: String(e instanceof Error ? e.message : e) }, 500); }
  }
  if (modulo !== "previa" && modulo !== "rotina") return json({ ok: false, erro: "use ?modulo=previa ou rotina" }, 400);
  const inicio = Date.now();
  try {
    const lista = await candidatos();
    const res: Resultado[] = [];
    for (const p of lista) {
      if (Date.now() - inicio > ORCAMENTO_MS) break;
      let r: Resultado;
      try { r = await tratar(p, modulo === "rotina"); }
      catch (e) { r = { order_sn: p.order_sn, loja: LOJAS[p.shop_id] ?? "", resultado: "erro", detalhe: String(e instanceof Error ? e.message : e) }; }
      res.push(r);
      if (modulo === "rotina" && r.resultado !== "erro_leitura" && r.resultado !== "erro") {
        await db.from("debug_fulfillment").insert({ modulo: "shopee-destravar", etapa: p.order_sn, status_http: r.resultado === "confirmado" ? 200 : r.resultado === "ja_confirmado" ? 204 : 409, resultado: r });
      }
    }
    // v3: pedido aprovado e sem nota há 4 h+ → emite a NF (só começa um pedido novo com folga de tempo)
    // ?modulo=previa&testar=SN1,SN2 → roda o caminho do "sem nota" SÓ LEITURA nesses pedidos (diagnóstico)
    const testar = modulo === "previa" ? (url.searchParams.get("testar") || "").split(",").map((s) => s.trim().toUpperCase()).filter((s) => /^[0-9A-Z]{10,20}$/.test(s)).slice(0, 20) : [];
    let semNota: SemNota[];
    if (testar.length) {
      const { data: ps } = await db.from("pedidos").select("id, shop_id, opcao_envio").in("id", testar);
      semNota = ((ps ?? []) as any[]).map((p) => ({ order_sn: String(p.id), shop_id: Number(p.shop_id), envio: String(p.opcao_envio ?? "") }));
    } else semNota = await candidatosSemNota();
    let emitidas = await emitidasHoje();
    let tratadosSemNota = 0;
    for (const p of semNota) {
      if (Date.now() - inicio > (testar.length ? 50_000 : ORCAMENTO_MS - 12_000)) break;
      if (modulo === "rotina" && emitidas >= LIMITE_EMISSOES_DIA) {
        res.push({ order_sn: p.order_sn, loja: LOJAS[p.shop_id] ?? "", resultado: "sem_nota_gente", detalhe: `teto de ${LIMITE_EMISSOES_DIA} notas automáticas por dia atingido — faturar no Tiny` });
        tratadosSemNota++; continue;
      }
      let r: Resultado;
      try { r = await tratarSemNota(p, modulo === "rotina"); }
      catch (e) { r = { order_sn: p.order_sn, loja: LOJAS[p.shop_id] ?? "", resultado: "erro", detalhe: String(e instanceof Error ? e.message : e) }; }
      res.push(r); tratadosSemNota++;
      const tentouNota = !!(r as { nota?: { id_nota?: number | null } }).nota;
      if (tentouNota) emitidas++;
      // quem não chegou a gerar nota também conta como "tentado hoje" (quem gerou já gravou em LOG_NF)
      if (modulo === "rotina" && !tentouNota && !["erro_leitura", "erro", "emitiria"].includes(r.resultado)) {
        await db.from("debug_fulfillment").insert({ modulo: "shopee-destravar", etapa: p.order_sn, status_http: 409, resultado: r });
      }
    }
    if (modulo === "rotina") await avisar(res);
    const faltam = (lista.length + semNota.length) - res.length;
    return json({ ok: true, modulo, candidatos: lista.length, sem_nota: semNota.length, tratados: res.length, tratados_sem_nota: tratadosSemNota, faltam, resultados: res });
  } catch (e) {
    return json({ ok: false, erro: String(e instanceof Error ? e.message : e) }, 500);
  }
});
