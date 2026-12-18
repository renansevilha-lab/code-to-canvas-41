// ============================================================================
// Edge Function: tiktok-etiqueta v1 (09/dez/2026, pedido do dono: imprimir a etiqueta do TikTok na Separação)
// ----------------------------------------------------------------------------
// v2 (18/dez/2026): as duas lojas (ACZ 7496181924415506972 e Bumi 7494791062004466812), cada uma com o seu app;
// o pedido é procurado nas duas.
//   ?modulo=pdf&order_id=X  → etiqueta do pedido em PDF (base64) + rastreio. Pedido → package_id
//                              (GET /order/202309/orders) → GET /fulfillment/202309/packages/{id}/shipping_documents
//                              (SHIPPING_LABEL, A6 = 10×15). Pedido sem envio arranjado = liberado:false (não é erro).
//   POST ?modulo=imprimir {order_id, printer_id, zpl_b64}
//                           → o navegador converte o PDF em ZPL (src/lib/pdfZpl.ts) e manda aqui: entra na fila
//                              própria (print_enfileirar_se_proprio) e grava impressao_etiquetas (loja "TikTok"),
//                              o mesmo controle da Shopee e do ML (confirmação, preso e liberação do embalar).
// Só lê no TikTok; não confirma envio nem mexe no pedido.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { appDoToken, type AppTikTok } from "../_shared/tiktok-apps.ts";

const TT_HOST = "https://open-api.tiktokglobalshop.com";
const LOJAS = ["7496181924415506972", "7494791062004466812"]; // ACZ, Bumi
const db = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function hmacHex(key: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
type Ctx = { token: string; cipher: string; app: AppTikTok; shop: string };
async function assinar(app: AppTikTok, path: string, params: Record<string, string>, body = ""): Promise<string> {
  const chaves = Object.keys(params).filter((k) => k !== "sign" && k !== "access_token").sort();
  return await hmacHex(app.secret, app.secret + path + chaves.map((k) => k + params[k]).join("") + body + app.secret);
}
async function contexto(shop: string): Promise<Ctx> {
  const { data: l } = await db.from("tiktok_lojas").select("shop_cipher, open_id").eq("shop_id", shop).maybeSingle();
  if (!l?.shop_cipher) throw new Error(`loja do TikTok ${shop} não encontrada em tiktok_lojas`);
  const { data: t } = await db.from("oauth_tokens_tiktok").select("access_token, access_expires_at, app_ref").eq("open_id", l.open_id).maybeSingle();
  if (!t?.access_token) throw new Error("token do TikTok não encontrado");
  if (t.access_expires_at && Date.parse(String(t.access_expires_at)) < Date.now()) throw new Error("o token do TikTok venceu: rode o tiktok-refresh-token");
  const app = appDoToken(t.app_ref); if (!app) throw new Error("faltam as chaves do app do TikTok desta loja");
  return { token: String(t.access_token), cipher: String(l.shop_cipher), app, shop };
}
async function ttGet(c: Ctx, path: string, query: Record<string, string>) {
  const params: Record<string, string> = { app_key: c.app.key, timestamp: String(Math.floor(Date.now() / 1000)), shop_cipher: c.cipher, ...query };
  params.sign = await assinar(c.app, path, params);
  const url = new URL(TT_HOST + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url.toString(), { headers: { "x-tts-access-token": c.token, "Content-Type": "application/json" } });
  const txt = await r.text();
  let j: any = null; try { j = JSON.parse(txt); } catch { j = null; }
  return { http: r.status, code: j?.code ?? null, message: j?.message ?? null, data: j?.data ?? null };
}
function paraBase64(bytes: Uint8Array): string {
  let s = ""; const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) s += String.fromCharCode(...bytes.subarray(i, i + passo));
  return btoa(s);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const modulo = url.searchParams.get("modulo") || "pdf";
  try {
    if (modulo === "pdf") {
      const orderId = String(url.searchParams.get("order_id") || "").trim();
      if (!/^\d{10,25}$/.test(orderId)) return json({ erro: "informe order_id (número do pedido do TikTok)" }, 400);
      let c: Ctx | null = null; let ord: any = null; const falhasLoja: string[] = [];
      for (const shop of LOJAS) {
        try {
          const cx = await contexto(shop);
          const o = await ttGet(cx, "/order/202309/orders", { ids: orderId });
          if (o.code !== 0) { falhasLoja.push(`${shop}: ${o.message ?? o.http}`); continue; }
          if (o.data?.orders?.[0]) { c = cx; ord = o.data.orders[0]; break; }
        } catch (e) { falhasLoja.push(`${shop}: ${(e as Error).message}`); }
      }
      if (!c || !ord) return json({ erro: "pedido não encontrado nas lojas TikTok conectadas", detalhe: falhasLoja, order_id: orderId }, 404);
      const status = String(ord.status ?? "");
      if (["UNPAID", "ON_HOLD", "CANCELLED"].includes(status)) {
        return json({ liberado: false, order_id: orderId, status, motivo: status === "CANCELLED" ? "pedido cancelado no TikTok" : "pedido ainda não liberado para envio no TikTok" });
      }
      const pacotes = [...new Set<string>([
        ...((ord.packages ?? []) as any[]).map((p) => String(p.id)),
        ...((ord.line_items ?? []) as any[]).map((l) => String(l.package_id ?? "")).filter(Boolean),
      ])];
      if (!pacotes.length) return json({ liberado: false, order_id: orderId, status, motivo: "o TikTok ainda não criou o pacote deste pedido" });
      const etiquetas: { pacote: string; pdf_b64: string; rastreio: string | null; bytes: number }[] = [];
      const falhas: string[] = [];
      for (const pk of pacotes.slice(0, 5)) {
        const d = await ttGet(c, `/fulfillment/202309/packages/${pk}/shipping_documents`, { document_type: "SHIPPING_LABEL", document_size: "A6" });
        const docUrl = String(d.data?.doc_url ?? "");
        if (d.code !== 0 || !docUrl) { falhas.push(`${pk}: ${d.message ?? "sem documento"}`); continue; }
        const f = await fetch(docUrl);
        const buf = new Uint8Array(await f.arrayBuffer());
        const ehPdf = buf.length > 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;
        if (!f.ok || !ehPdf) { falhas.push(`${pk}: o arquivo da etiqueta não veio (HTTP ${f.status})`); continue; }
        etiquetas.push({ pacote: pk, pdf_b64: paraBase64(buf), rastreio: d.data?.tracking_number ? String(d.data.tracking_number) : null, bytes: buf.length });
      }
      if (!etiquetas.length) {
        // AWAITING_SHIPMENT sem envio arranjado: a etiqueta só existe depois do "Organizar envio" (Tiny ou painel)
        return json({ liberado: false, order_id: orderId, status, motivo: status === "AWAITING_SHIPMENT" ? "envio ainda não organizado no TikTok — a etiqueta sai depois que o Tiny/painel organizar o envio" : "o TikTok não devolveu a etiqueta", detalhe: falhas });
      }
      return json({ liberado: true, order_id: orderId, status, etiquetas, falhas });
    }

    if (modulo === "imprimir") {
      if (req.method !== "POST") return json({ erro: "use POST" }, 405);
      const b = await req.json().catch(() => ({})) as { order_id?: string; printer_id?: number | string; zpl_b64?: string };
      const orderId = String(b.order_id ?? "").trim();
      const printerId = Number(b.printer_id ?? 0);
      const zpl = String(b.zpl_b64 ?? "");
      if (!/^\d{10,25}$/.test(orderId)) return json({ erro: "order_id inválido" }, 400);
      if (!printerId) return json({ erro: "escolha a impressora" }, 400);
      if (!zpl || zpl.length > 3_000_000) return json({ erro: "etiqueta vazia ou grande demais" }, 400);
      try { if (!atob(zpl.slice(0, 400)).includes("^XA")) return json({ erro: "o arquivo enviado não é ZPL" }, 400); } catch { return json({ erro: "ZPL inválido" }, 400); }
      const { data: ped } = await db.from("tiktok_pedidos").select("id").eq("id", orderId).maybeSingle();
      // a loja da Bumi ainda não tem espelho de pedidos: vale o pedido estar na separação ou no Tiny
      const { data: sepOk } = ped ? { data: true } : await db.from("pedidos_tiny").select("numero_ecommerce").eq("numero_ecommerce", orderId).maybeSingle();
      if (!ped && !sepOk) return json({ erro: "pedido não está no espelho do TikTok nem no Tiny" }, 404);
      const { data: jobId, error: eJob } = await db.rpc("print_enfileirar_se_proprio", {
        p_printnode_id: printerId, p_b64: zpl, p_titulo: `TikTok ${orderId}`, p_origem: "tiktok-etiqueta",
      });
      if (eJob || !jobId) return json({ enviado: false, motivo: eJob?.message ?? "a impressora escolhida não está na fila própria" }, 409);
      const { data: sep } = await db.from("separacao_tiny").select("separacao_id, tag_lote").eq("numero_ecommerce", orderId).maybeSingle();
      const agora = new Date().toISOString();
      await db.from("impressao_etiquetas").insert({
        order_sn: orderId, separacao_id: sep?.separacao_id ?? null, tag_lote: sep?.tag_lote ?? null,
        loja: "TikTok", printnode_job_id: null, print_job_id: jobId, estado: "sent", enviado_em: agora, atualizado_em: agora,
      });
      return json({ enviado: true, order_id: orderId, print_job_id: jobId });
    }

    return json({ erro: `módulo ${modulo} não existe` }, 400);
  } catch (e) {
    return json({ erro: String((e as Error).message ?? e).slice(0, 300) }, 500);
  }
});
