// ============================================================================
// Edge Function: tiktok-refresh-token v5 (18/dez/2026)
// Renova o access_token do TikTok Shop (validade ~7 dias). Regra da casa:
// renovar com folga (1/3 da validade) -> renova quem vence em < 5 dias.
// ?forcar=1 renova todos. Cron diario. Nunca devolve token na resposta.
// v5: cada conta usa o app que emitiu o token (oauth_tokens_tiktok.app_ref;
//     null = app da Ottz, BUMI = TIKTOK_APP_KEY_BUMI). Ver _shared/tiktok-apps.ts.
// v2: ?modulo=lojas relista as lojas autorizadas de cada conta (grava tiktok_lojas).
// v3: lojas cai para GET /seller/202309/shops quando /authorization nega.
//     ?modulo=explorar&path=/x[&cipher=][&k=v...][&conta=<seller_name>] = GET assinado (leitura).
//     &legado=1 = token na query (API /api/...). v4: &post=<json> = POST de leitura.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { appDoToken, appsTikTok, type AppTikTok } from "../_shared/tiktok-apps.ts";

const AUTH_HOST = "https://auth.tiktok-shops.com";
const API_HOST = "https://open-api.tiktokglobalshop.com";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

const segParaData = (v: unknown) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date((n > 1e9 ? n : Math.floor(Date.now() / 1000) + n) * 1000).toISOString();
};

async function hmacHex(key: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ttGet(app: AppTikTok, accessToken: string, path: string, extra: Record<string, string> = {}) {
  const params: Record<string, string> = { app_key: app.key, timestamp: String(Math.floor(Date.now() / 1000)), ...extra };
  const chaves = Object.keys(params).filter((k) => k !== "sign" && k !== "access_token").sort();
  params.sign = await hmacHex(app.secret, app.secret + path + chaves.map((k) => k + params[k]).join("") + app.secret);
  const url = new URL(API_HOST + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url.toString(), { headers: { "x-tts-access-token": accessToken, "Content-Type": "application/json" } });
  const j = await r.json().catch(() => null);
  return { http: r.status, body: j };
}

async function ttPost(app: AppTikTok, accessToken: string, path: string, extra: Record<string, string>, body: string) {
  const params: Record<string, string> = { app_key: app.key, timestamp: String(Math.floor(Date.now() / 1000)), ...extra };
  const chaves = Object.keys(params).filter((k) => k !== "sign" && k !== "access_token").sort();
  params.sign = await hmacHex(app.secret, app.secret + path + chaves.map((k) => k + params[k]).join("") + body + app.secret);
  const url = new URL(API_HOST + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url.toString(), { method: "POST", headers: { "x-tts-access-token": accessToken, "Content-Type": "application/json" }, body });
  const j = await r.json().catch(() => null);
  return { http: r.status, body: j };
}

async function listarLojas(app: AppTikTok, accessToken: string): Promise<{ ok: boolean; lojas: any[]; fonte?: string; erro?: string }> {
  const a = await ttGet(app, accessToken, "/authorization/202309/shops");
  if (a.body?.code === 0) return { ok: true, lojas: a.body.data?.shops ?? [], fonte: "authorization" };
  const s = await ttGet(app, accessToken, "/seller/202309/shops");
  if (s.body?.code === 0) return { ok: true, lojas: s.body.data?.shops ?? [], fonte: "seller" };
  return { ok: false, lojas: [], erro: `authorization: ${a.body?.code} ${a.body?.message ?? ""} | seller: ${s.body?.code} ${s.body?.message ?? ""}` };
}

Deno.serve(async (req: Request) => {
  if (!appsTikTok().length) return json({ erro: "faltam TIKTOK_APP_KEY / TIKTOK_APP_SECRET" }, 500);
  const url = new URL(req.url);
  const forcar = url.searchParams.get("forcar") === "1";
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const modulo = url.searchParams.get("modulo");

  if (modulo === "explorar") {
    const path = url.searchParams.get("path") || "";
    if (!path.startsWith("/")) return json({ erro: "path deve comecar com /" }, 400);
    let q = supabase.from("oauth_tokens_tiktok").select("access_token, seller_name, app_ref").limit(1);
    const conta = url.searchParams.get("conta");
    if (conta) q = q.eq("seller_name", conta);
    const { data: c, error } = await q.maybeSingle();
    if (error || !c) return json({ erro: "nenhuma conta TikTok" }, 404);
    const app = appDoToken(c.app_ref);
    if (!app) return json({ erro: `sem as chaves do app ${c.app_ref ?? "OTTZ"}` }, 500);
    const extra: Record<string, string> = {};
    for (const [k, v] of url.searchParams.entries()) {
      if (["modulo", "path", "legado", "post", "conta"].includes(k)) continue;
      extra[k === "cipher" ? "shop_cipher" : k] = v;
    }
    if (url.searchParams.get("legado") === "1") extra.access_token = c.access_token;
    const post = url.searchParams.get("post");
    const r = post !== null ? await ttPost(app, c.access_token, path, extra, post) : await ttGet(app, c.access_token, path, extra);
    return json({ conta: c.seller_name, app: c.app_ref ?? "OTTZ", path, ...r });
  }

  if (modulo === "lojas") {
    const { data: contas, error } = await supabase.from("oauth_tokens_tiktok").select("open_id, seller_name, access_token, app_ref");
    if (error) return json({ erro: `leitura: ${error.message}` }, 503);
    const out: any[] = [];
    for (const c of contas ?? []) {
      const app = appDoToken(c.app_ref);
      if (!app) { out.push({ conta: c.seller_name ?? c.open_id, ok: false, erro: `sem as chaves do app ${c.app_ref ?? "OTTZ"}` }); continue; }
      const lj = await listarLojas(app, c.access_token);
      if (!lj.ok) { out.push({ conta: c.seller_name ?? c.open_id, ok: false, erro: lj.erro }); continue; }
      const linhas = lj.lojas.map((s: any) => ({
        shop_id: String(s.id), open_id: c.open_id, shop_cipher: s.cipher, nome: s.name ?? null,
        codigo: s.code ?? null, regiao: s.region ?? null, seller_type: s.seller_type ?? null,
        atualizado_em: new Date().toISOString(),
      })).filter((l: any) => l.shop_cipher);
      let gravadas = 0;
      if (linhas.length) {
        const { error: e2 } = await supabase.from("tiktok_lojas").upsert(linhas, { onConflict: "shop_id" });
        if (e2) { out.push({ conta: c.seller_name, ok: false, erro: `gravar: ${e2.message}` }); continue; }
        gravadas = linhas.length;
      }
      out.push({ conta: c.seller_name ?? c.open_id, app: c.app_ref ?? "OTTZ", ok: true, fonte: lj.fonte, lojas: lj.lojas.map((s: any) => ({ id: s.id, nome: s.name, regiao: s.region, tem_cipher: !!s.cipher })), gravadas });
    }
    return json({ modulo: "lojas", contas: out });
  }

  const { data: linhas, error } = await supabase
    .from("oauth_tokens_tiktok").select("open_id, seller_name, refresh_token, access_expires_at, app_ref");
  if (error) return json({ erro: `leitura: ${error.message}` }, 503);
  if (!linhas || linhas.length === 0) return json({ nota: "nenhuma conta TikTok autorizada", renovadas: 0 });

  const limite = Date.now() + 5 * 86400000;
  const resultados: any[] = [];
  for (const l of linhas) {
    if (!forcar && new Date(l.access_expires_at).getTime() > limite) {
      resultados.push({ conta: l.seller_name ?? l.open_id, status: "em_dia", expira: l.access_expires_at });
      continue;
    }
    const app = appDoToken(l.app_ref);
    if (!app) { resultados.push({ conta: l.seller_name ?? l.open_id, status: "erro", erro: `sem as chaves do app ${l.app_ref ?? "OTTZ"}` }); continue; }
    const u = new URL(AUTH_HOST + "/api/v2/token/refresh");
    u.searchParams.set("app_key", app.key);
    u.searchParams.set("app_secret", app.secret);
    u.searchParams.set("refresh_token", l.refresh_token);
    u.searchParams.set("grant_type", "refresh_token");
    const r = await fetch(u.toString());
    const j = await r.json().catch(() => null);
    if (!j || j.code !== 0 || !j.data?.access_token) {
      resultados.push({ conta: l.seller_name ?? l.open_id, status: "erro", erro: `${j?.code ?? r.status}: ${j?.message ?? "resposta invalida"}` });
      continue;
    }
    const d = j.data;
    const { error: eUp } = await supabase.from("oauth_tokens_tiktok").update({
      access_token: d.access_token,
      access_expires_at: segParaData(d.access_token_expire_in) ?? new Date(Date.now() + 6 * 86400000).toISOString(),
      refresh_token: d.refresh_token ?? l.refresh_token,
      refresh_expires_at: segParaData(d.refresh_token_expire_in),
      granted_scopes: Array.isArray(d.granted_scopes) ? d.granted_scopes : undefined,
      atualizado_em: new Date().toISOString(),
    }).eq("open_id", l.open_id);
    resultados.push({ conta: l.seller_name ?? l.open_id, app: l.app_ref ?? "OTTZ", status: eUp ? "erro_gravar" : "renovado", erro: eUp?.message });
  }
  const erros = resultados.filter((x) => x.status !== "renovado" && x.status !== "em_dia");
  return json({ renovadas: resultados.filter((x) => x.status === "renovado").length, resultados }, erros.length ? 500 : 200);
});
