// ============================================================================
// Edge Function: logmanager v1 (28/dez/2026)
// ----------------------------------------------------------------------------
// Integração com o LogManager (entrega no mesmo dia, transportadora SOS Envios
// Express), SÓ para os pedidos da loja Nuvemshop. Docs: logmanager.readme.io
//
//   POST (sem módulo)   = aviso de mudança de status mandado pelo LogManager.
//                         Ele não assina a chamada, então o aviso é só um SINAL:
//                         quem for usar o status tem de reler o pedido na API.
//                         Não guarda nome/documento de quem recebeu nem posição.
//   GET ?modulo=status  = diz se a chave já está cadastrada (sim/não, nunca o valor).
//
// Chave: secret LOGMANAGER_API_KEY. verify_jwt = false (o LogManager não manda login).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const curto = (v: unknown, n: number) => (v === null || v === undefined ? null : String(v).slice(0, n));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const modulo = new URL(req.url).searchParams.get("modulo") || "";

  if (modulo === "status") return json({ ok: true, chave_cadastrada: !!Deno.env.get("LOGMANAGER_API_KEY") });

  if (req.method !== "POST" || modulo) return json({ ok: true, servico: "logmanager" });

  const txt = await req.text();
  if (txt.length > 6000) return json({ ok: false, erro: "corpo grande demais" }, 413);
  let b: any = null;
  try { b = JSON.parse(txt); } catch { return json({ ok: true, ignorado: "sem JSON" }); }
  const pedido = curto(b?.orderId, 60);
  const status = curto(b?.status, 40);
  if (!pedido || !status || b?.carrierId !== "LOGMANAGER" || !/^[\w.\-]+$/.test(pedido)) return json({ ok: true, ignorado: "sem pedido" });

  const { error } = await sb.from("debug_fulfillment").insert({
    modulo: "logmanager-status", etapa: pedido, status_http: 200,
    resultado: { status, processado_em: curto(b.processedAt, 25), tem_comprovante: !!b.url_comprovante },
  });
  if (error) return json({ ok: false, erro: "não gravei o aviso" }, 500);
  return json({ ok: true });
});
