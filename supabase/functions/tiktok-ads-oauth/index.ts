// ============================================================================
// Edge Function: tiktok-ads-oauth v1 (03/dez/2026)
// ----------------------------------------------------------------------------
// Conecta a conta de ANÚNCIOS do TikTok (TikTok API for Business / Marketing
// API — separada da API do TikTok Shop) pelo app "Bumi Pet Care Gestao".
//
// Fluxo:
// 1. ?help=1[&conta=ottz] -> redireciona para a tela de autorização do TikTok
//    (business-api.tiktok.com/portal/auth). O state é assinado (HMAC com o
//    secret do app, validade 30 min): callback forjado é recusado.
// 2. O TikTok volta aqui com ?auth_code=..&state=..
// 3. Troca o auth_code pelo access_token (POST /open_api/v1.3/oauth2/access_token/;
//    o token da Marketing API não vence, só cai se a autorização for revogada),
//    lista as contas de anúncio autorizadas (/oauth2/advertiser/get/) e grava em
//    oauth_tokens_tiktok_ads (só service_role).
//
// A resposta é TEXTO simples: o Supabase não serve HTML das edge functions.
// verify_jwt DESLIGADO: o redirect do TikTok vem sem Authorization. Depois de
// qualquer deploy pelo MCP, conferir que "Enforce JWT verification" segue desligado.
// Secrets (o dono cadastra quando o app for aprovado): TIKTOK_ADS_APP_ID, TIKTOK_ADS_SECRET.
// Redirect cadastrado no app: https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/tiktok-ads-oauth
// ARMADILHA: advertiser_id passa de 2^53 — o JSON é lido com os números grandes
// convertidos em texto antes do parse.
// ============================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const APP_ID = (Deno.env.get("TIKTOK_ADS_APP_ID") || "").trim();
const SECRET = (Deno.env.get("TIKTOK_ADS_SECRET") || "").trim();

const API = "https://business-api.tiktok.com/open_api/v1.3";
const AUTH_URL = "https://business-api.tiktok.com/portal/auth";
const REDIRECT_URI = "https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/tiktok-ads-oauth";
const CONTAS: Record<string, string> = { ottz: "ACZ Pet / Bumi Pet Care", svl: "SVL Store" };

function texto(titulo: string, corpo: string, ok: boolean): Response {
  return new Response(`${ok ? "OK" : "ERRO"} - ${titulo}\n\n${corpo}\n`, {
    status: ok ? 200 : 400,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

// Números com 16+ dígitos viram texto antes do JSON.parse (ids do TikTok).
function lerJson(txt: string): any {
  try {
    return JSON.parse(txt.replace(/([\[,:]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"'));
  } catch {
    return null;
  }
}

async function hmac(msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
  return Array.from(sig.slice(0, 16)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function gerarState(conta: string) {
  const ts = Date.now().toString(36);
  return `${conta}.${ts}.${await hmac(`${conta}.${ts}`)}`;
}
async function validarState(state: string): Promise<string | null> {
  const [conta, ts, sig] = state.split(".");
  if (!conta || !ts || !sig || !CONTAS[conta]) return null;
  if (Date.now() - parseInt(ts, 36) > 30 * 60 * 1000) return null;
  return (await hmac(`${conta}.${ts}`)) === sig ? conta : null;
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);

  if (!APP_ID || !SECRET) {
    return texto(
      "Falta configurar",
      "O app da TikTok Marketing API ainda não tem as chaves cadastradas.\n" +
        "Quando o TikTok aprovar o app \"Bumi Pet Care Gestao\", copie o App ID e o Secret (business-api.tiktok.com > My Apps)\n" +
        "e cadastre no Supabase (Edge Functions > Secrets) como TIKTOK_ADS_APP_ID e TIKTOK_ADS_SECRET.\n\n" +
        `Endereço de retorno cadastrado no app: ${REDIRECT_URI}`,
      false,
    );
  }

  // 1) Início: manda direto para a tela de autorização do TikTok
  if (url.searchParams.get("help") === "1") {
    const conta = url.searchParams.get("conta") || "ottz";
    if (!CONTAS[conta]) return texto("Conta inválida", "Use ?help=1&conta=ottz ou ?help=1&conta=svl.", false);
    const link = `${AUTH_URL}?app_id=${encodeURIComponent(APP_ID)}&state=${encodeURIComponent(await gerarState(conta))}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
    return new Response(null, { status: 302, headers: { Location: link, "Cache-Control": "no-store" } });
  }

  // 2) Volta do TikTok
  const authCode = url.searchParams.get("auth_code") || url.searchParams.get("code");
  if (!authCode) {
    return texto("Aguardando autorização",
      `Para conectar a conta de anúncios, abra:\n${REDIRECT_URI}?help=1&conta=ottz\n\n(entre no TikTok for Business com o usuário dono das contas de anúncio)`, false);
  }
  const conta = await validarState(url.searchParams.get("state") || "");
  if (!conta) return texto("Link vencido ou inválido", `Comece de novo por ${REDIRECT_URI}?help=1 e autorize em até 30 minutos.`, false);

  // 3) Troca o auth_code pelo token
  const tr = await fetch(`${API}/oauth2/access_token/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: APP_ID, secret: SECRET, auth_code: authCode }),
  });
  const tok = lerJson(await tr.text());
  const token = tok?.data?.access_token;
  if (!tr.ok || tok?.code !== 0 || !token) {
    return texto("Erro ao trocar o código", `HTTP ${tr.status} - código ${tok?.code ?? "?"}: ${tok?.message ?? "sem resposta legível"}`, false);
  }
  const ids: string[] = (tok.data.advertiser_ids || []).map((x: unknown) => String(x));

  // Nomes das contas de anúncio autorizadas
  const ar = await fetch(`${API}/oauth2/advertiser/get/?app_id=${encodeURIComponent(APP_ID)}&secret=${encodeURIComponent(SECRET)}`, {
    headers: { "Access-Token": token },
  });
  const adv = lerJson(await ar.text());
  const lista: any[] = Array.isArray(adv?.data?.list) ? adv.data.list : [];
  const advertisers = lista.map((a) => ({ id: String(a.advertiser_id), nome: a.advertiser_name ?? null }));

  const sb = createClient(SUPABASE_URL, SRK);
  const { error } = await sb.from("oauth_tokens_tiktok_ads").upsert({
    conta,
    access_token: token,
    advertiser_ids: ids.length ? ids : advertisers.map((a) => a.id),
    advertisers,
    scope: tok.data.scope ?? null,
    atualizado_em: new Date().toISOString(),
  }, { onConflict: "conta" });
  if (error) return texto("Erro ao salvar o token", error.message, false);

  const linhas = advertisers.length
    ? advertisers.map((a) => `- ${a.nome ?? "(sem nome)"} - id ${a.id}`).join("\n")
    : ids.map((id) => `- id ${id}`).join("\n") || "- nenhuma conta de anúncio veio na autorização";
  return texto(`Anúncios do TikTok conectados - ${CONTAS[conta]}`,
    `Contas de anúncio autorizadas:\n${linhas}\n\nPode fechar esta aba.`, true);
});
