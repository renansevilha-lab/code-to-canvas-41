// pedido-b2b-email v1 (28/dez/2026) — manda ao lojista o resumo do pedido do catálogo B2B com o PDF em anexo (Resend).
// POST {modo, pedido_id, atualizado_em}, com login do módulo financeiro:
//   previa  só leitura: destinatário, assunto, HTML e PDF (base64)
//   teste   o mesmo e-mail, SÓ para quem está logado
//   enviar  para o e-mail do pedido. Exige o atualizado_em da prévia: se o pedido mudou depois dela, recusa.
// Sem login, só com pedido de uso único (bumi_email_pedidos, modo "teste", campanha "pedido:B2B-XXXXXX", vale 10 min):
//   POST ?pedido=<id> manda o teste ao dono da conta. Por esse caminho nunca sai e-mail a cliente.
// As respostas vão para o e-mail do dono (decisão dele em 28/12). Secret: RESEND_API_KEY.
import { createClient } from "npm:@supabase/supabase-js@2";
import { gerarPdf, type Pedido } from "./pdf.ts";
import { mensagem } from "./mensagem.ts";

const REMETENTE = "Bumi Pet Care <oi@envios.bumipet.com.br>";
const DONO = "b44568dc-4af6-4ec9-9393-e8f0c28d636d";
const LOGO = "https://ottz-pet-app.ottzpet.workers.dev/logos/logotipo-bumi.png";
const FONTES = "https://cdn.jsdelivr.net/fontsource/fonts";
const URL_SB = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const b64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const cache = new Map<string, Uint8Array>();
async function baixar(url: string) {
  if (cache.has(url)) return cache.get(url)!;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const u = new Uint8Array(await r.arrayBuffer());
    cache.set(url, u);
    return u;
  } catch { return null; }
}

async function fotos(skus: string[]) {
  const ler = async () => ((await db.from("produto_miniaturas").select("sku, jpeg_b64").in("sku", skus)).data ?? []) as { sku: string; jpeg_b64: string }[];
  let m = await ler();
  const faltam = skus.filter((s) => !m.some((x) => x.sku === s));
  if (faltam.length) {
    try { await fetch(`${URL_SB}/functions/v1/produto-miniaturas`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skus: faltam, lado: 180 }), signal: AbortSignal.timeout(20000) }); m = await ler(); } catch { /* sai "sem foto" */ }
  }
  return Object.fromEntries(m.map((x) => [x.sku, Uint8Array.from(atob(x.jpeg_b64), (c) => c.charCodeAt(0))]));
}

async function montar(p: Pedido) {
  const [regular, negrito, titulo, logo, fs] = await Promise.all([
    baixar(`${FONTES}/figtree@5.2.8/latin-400-normal.ttf`), baixar(`${FONTES}/figtree@5.2.8/latin-800-normal.ttf`),
    baixar(`${FONTES}/anton@5.2.5/latin-400-normal.ttf`), baixar(LOGO), fotos(p.itens.map((i) => i.sku)),
  ]);
  return { ...mensagem(p), pdf: b64(await gerarPdf(p, { regular, negrito, titulo, logo, fotos: fs })), arquivo: `Pedido-${p.codigo}.pdf` };
}

async function emailDoDono() {
  const { data, error } = await db.auth.admin.getUserById(DONO);
  if (error || !data.user?.email) throw new Error("não achei o e-mail que recebe as respostas");
  return data.user.email;
}
async function lerPedido(coluna: "id" | "codigo", valor: string) {
  const { data, error } = await db.from("catalogo_pedidos").select("*").eq(coluna, valor).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("pedido não encontrado");
  return data as Pedido;
}

async function mandar(p: Pedido, para: string, teste: boolean, chave: string) {
  const m = await montar(p);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json", "Idempotency-Key": chave },
    body: JSON.stringify({ from: REMETENTE, to: para, reply_to: await emailDoDono(), subject: teste ? `[TESTE] ${m.assunto}` : m.assunto, html: m.html, text: m.texto, attachments: [{ filename: m.arquivo, content: m.pdf }] }),
    signal: AbortSignal.timeout(25000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error("resend", r.status, j?.name, j?.message); throw new Error(`o Resend recusou o envio (${r.status} ${j?.name ?? ""})`); }
  return String(j.id ?? "");
}

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, erro: "use POST" }, 405);
  try {
    const uso = new URL(req.url).searchParams.get("pedido");
    if (uso) {
      if (!/^[0-9a-f-]{36}$/i.test(uso)) return json({ ok: false, erro: "não autorizado" }, 401);
      const { data: t } = await db.from("bumi_email_pedidos").update({ usado_em: new Date().toISOString() }).eq("id", uso).eq("modo", "teste").like("campanha", "pedido:%")
        .is("usado_em", null).gt("criado_em", new Date(Date.now() - 600000).toISOString()).select().maybeSingle();
      if (!t) return json({ ok: false, erro: "não autorizado" }, 401);
      const id = await mandar(await lerPedido("codigo", t.campanha.slice(7)), await emailDoDono(), true, `teste-${uso}`);
      await db.from("bumi_email_pedidos").update({ resposta: { ok: true, id } }).eq("id", uso);
      return json({ ok: true, enviado_para: "dono da conta" });
    }

    const c = createClient(URL_SB, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false } });
    const { data: quem } = await c.auth.getUser((req.headers.get("Authorization") ?? "").replace(/^Bearer /i, ""));
    if (!quem?.user) return json({ ok: false, erro: "Faça login de novo." }, 401);
    if ((await c.rpc("tem_modulo", { p_modulo: "financeiro" })).data !== true) return json({ ok: false, erro: "Seu acesso não permite enviar pedidos." }, 403);

    const { modo, pedido_id, atualizado_em } = await req.json().catch(() => ({}));
    const p = await lerPedido("id", String(pedido_id ?? ""));
    const para = (p.email ?? "").trim();
    if (modo === "previa") { const m = await montar(p); return json({ ok: true, para: para || null, assunto: m.assunto, html: m.html, pdf: m.pdf, arquivo: m.arquivo, atualizado_em: p.atualizado_em }); }
    if (modo === "teste") {
      if (!quem.user.email) throw new Error("seu usuário não tem e-mail");
      await mandar(p, quem.user.email, true, `teste-${crypto.randomUUID()}`);
      return json({ ok: true });
    }
    if (modo !== "enviar") return json({ ok: false, erro: "modo desconhecido" }, 400);
    if (!EMAIL.test(para)) return json({ ok: false, erro: "Este pedido não tem um e-mail válido." }, 400);
    if (p.status === "cancelado") return json({ ok: false, erro: "Este pedido está cancelado." }, 400);
    if (p.atualizado_em !== atualizado_em) return json({ ok: false, erro: "O pedido mudou depois da prévia. Abra a prévia de novo." }, 409);
    // a mesma versão do pedido nunca sai duas vezes por clique repetido
    await mandar(p, para, false, `pedido-b2b-${p.id}-${p.atualizado_em}`);
    const { data: perfil } = await db.from("perfis_usuario").select("nome").eq("user_id", quem.user.id).maybeSingle();
    const nome = String(perfil?.nome ?? "usuário");
    const { error } = await db.from("catalogo_pedidos").update({ email_enviado_em: new Date().toISOString(), email_enviado_por: nome, atualizado_por: nome }).eq("id", p.id);
    return json({ ok: true, aviso: error ? "O e-mail saiu, mas não consegui anotar isso no pedido." : null });
  } catch (e) {
    console.error(e);
    return json({ ok: false, erro: (e as Error).message }, 500);
  }
});
