// ============================================================================
// Edge Function: tiktok-oauth v2 (18/dez/2026)
// Callback PUBLICO da autorizacao do TikTok Shop (verify_jwt DESLIGADO - o
// TikTok redireciona o navegador do vendedor para ca, sem header nosso).
// v2: dois apps (Ottz e Bumi). App privado so aceita a loja dona, entao cada
// conta de vendedor tem o seu app; o codigo recebido e trocado tentando cada app
// e o token grava qual app o emitiu (oauth_tokens_tiktok.app_ref).
// Fluxo: ?code=... -> troca por access/refresh token (auth.tiktok-shops.com)
//        -> lista as lojas autorizadas (shop_cipher e obrigatorio na API)
//        -> grava oauth_tokens_tiktok + tiktok_lojas (so service_role).
// Nunca devolve token na resposta. ?help=1 mostra os links de autorizacao.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { appsTikTok, type AppTikTok } from "../_shared/tiktok-apps.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const AUTH_HOST = "https://auth.tiktok-shops.com";
const API_HOST = "https://open-api.tiktokglobalshop.com";
const link = (a: AppTikTok) => `https://services.tiktokshop.com/open/authorize?service_id=${a.serviceId}`;

function texto(msg: string, status = 200): Response {
  return new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

async function hmacHex(key: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ttGet(app: AppTikTok, accessToken: string, path: string) {
  const params: Record<string, string> = { app_key: app.key, timestamp: String(Math.floor(Date.now() / 1000)) };
  const chaves = Object.keys(params).sort();
  params.sign = await hmacHex(app.secret, app.secret + path + chaves.map((k) => k + params[k]).join("") + app.secret);
  const url = new URL(API_HOST + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url.toString(), { headers: { "x-tts-access-token": accessToken, "Content-Type": "application/json" } });
  return await r.json().catch(() => null);
}

async function listarLojas(app: AppTikTok, accessToken: string): Promise<{ ok: boolean; lojas: any[]; erro?: string }> {
  const a = await ttGet(app, accessToken, "/authorization/202309/shops");
  if (a?.code === 0) return { ok: true, lojas: a.data?.shops ?? [] };
  const s = await ttGet(app, accessToken, "/seller/202309/shops");
  if (s?.code === 0) return { ok: true, lojas: s.data?.shops ?? [] };
  return { ok: false, lojas: [], erro: `${a?.code ?? "?"}: ${a?.message ?? "resposta invalida"}` };
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const apps = appsTikTok();
  if (url.searchParams.get("help") === "1") {
    return texto(`TikTok Shop - autorizacao\n\nAbra o link do app da sua conta, logado na conta de vendedor da loja:\n` +
      apps.map((a) => `- ${a.ref ?? "OTTZ"}: ${link(a)}`).join("\n") +
      `\n\nApps configurados: ${apps.map((a) => a.ref ?? "OTTZ").join(", ") || "nenhum"}`);
  }
  if (!apps.length) return texto("Faltam os secrets do app do TikTok (TIKTOK_APP_KEY / TIKTOK_APP_SECRET) no Supabase.", 500);

  const code = url.searchParams.get("code") || url.searchParams.get("auth_code");
  if (!code) return texto(`Nenhum codigo de autorizacao recebido.\nPara autorizar uma loja, abra o link do app da sua conta:\n${apps.map((a) => link(a)).join("\n")}`, 400);

  // 1) troca o code por tokens, tentando cada app (o code so vale no app que o gerou)
  let d: any = null, app: AppTikTok | null = null; const falhas: string[] = [];
  for (const a of apps) {
    const tUrl = new URL(AUTH_HOST + "/api/v2/token/get");
    tUrl.searchParams.set("app_key", a.key);
    tUrl.searchParams.set("app_secret", a.secret);
    tUrl.searchParams.set("auth_code", code);
    tUrl.searchParams.set("grant_type", "authorized_code");
    const tr = await fetch(tUrl.toString());
    const tj = await tr.json().catch(() => null);
    if (tj && tj.code === 0 && tj.data?.access_token) { d = tj.data; app = a; break; }
    falhas.push(`${a.ref ?? "OTTZ"}: ${tj?.code ?? tr.status} - ${tj?.message ?? "resposta invalida"}`);
  }
  if (!d || !app) {
    return texto(`Falha ao trocar o codigo por token no TikTok:\n${falhas.join("\n")}\nO codigo vale poucos minutos: autorize de novo pelo link.`, 502);
  }
  const segParaData = (v: unknown) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return new Date((n > 1e9 ? n : Math.floor(Date.now() / 1000) + n) * 1000).toISOString();
  };
  const openId: string = d.open_id || d.seller_name || "desconhecido";

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);
  const { error: e1 } = await supabase.from("oauth_tokens_tiktok").upsert({
    open_id: openId,
    seller_name: d.seller_name ?? null,
    seller_base_region: d.seller_base_region ?? null,
    access_token: d.access_token,
    access_expires_at: segParaData(d.access_token_expire_in) ?? new Date(Date.now() + 6 * 86400000).toISOString(),
    refresh_token: d.refresh_token,
    refresh_expires_at: segParaData(d.refresh_token_expire_in),
    granted_scopes: Array.isArray(d.granted_scopes) ? d.granted_scopes : null,
    app_ref: app.ref,
    atualizado_em: new Date().toISOString(),
  }, { onConflict: "open_id" });
  if (e1) return texto(`Token recebido, mas falhou ao gravar no banco: ${e1.message}. Autorize de novo.`, 500);

  // 2) lojas autorizadas (shop_cipher vai em toda chamada de pedido/produto)
  const lj = await listarLojas(app, d.access_token);
  let gravadas = 0;
  if (lj.ok && lj.lojas.length > 0) {
    const linhas = lj.lojas.map((s: any) => ({
      shop_id: String(s.id), open_id: openId, shop_cipher: s.cipher, nome: s.name ?? null,
      codigo: s.code ?? null, regiao: s.region ?? null, seller_type: s.seller_type ?? null,
      atualizado_em: new Date().toISOString(),
    })).filter((l: any) => l.shop_cipher);
    const { error: e2 } = await supabase.from("tiktok_lojas").upsert(linhas, { onConflict: "shop_id" });
    if (!e2) gravadas = linhas.length;
  }

  const nomes = lj.lojas.map((s: any) => `- ${s.name ?? s.id} (${s.region ?? "?"})`).join("\n");
  return texto(
    `TikTok Shop conectado!\n\nVendedor: ${d.seller_name ?? openId}\nApp: ${app.ref ?? "OTTZ"}\n` +
    (lj.ok ? `Lojas autorizadas (${gravadas}):\n${nomes || "(nenhuma)"}\n` : `Token salvo, mas a lista de lojas falhou: ${lj.erro}\n`) +
    `Permissoes concedidas: ${Array.isArray(d.granted_scopes) ? d.granted_scopes.length : "?"}\n\nPode fechar esta aba.`,
  );
});
