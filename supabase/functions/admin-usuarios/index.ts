// ============================================================================
// Edge Function: admin-usuarios v3
//   Gestão de acessos (perfis_usuario). Só administradores (modulos ~ 'todos').
//   verify_jwt=true: exige login; além disso valida que o CHAMADOR é admin.
//   modulo=listar   -> todos os logins (auth.users) + perfil (modulos/ativo)
//                      + pessoa da equipe ligada (equipe_membro_login) + lista
//                      de pessoas da equipe
//   modulo=salvar   body {user_id, nome, modulos[], ativo, membro_id?} -> upsert
//                      perfil (e liga/desliga a pessoa da equipe se membro_id vier)
//   modulo=remover  body {user_id} -> apaga o perfil (revoga acesso; login fica)
//   modulo=criar    body {email, senha, nome, modulos[], ativo, membro_id?}
//                      -> cria o login JÁ CONFIRMADO + perfil (+ pessoa da equipe).
//                      "email" sem @ vira <usuario>@ottzpet.com.br.
//   modulo=senha    body {user_id, senha} -> define a senha nova do login.
//
// v2 (15/ago): `perfis_usuario.nome` e NOT NULL e SEM default; nome vazio cai
//   no prefixo do e-mail do usuario alvo (e, em ultimo caso, em "Usuario").
// v3 (15/dez/2026, pedido do dono): criar login e trocar senha pelo app. A
//   senha nunca é gravada em tabela nem devolvida; só vai ao Auth do Supabase.
// ============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const DOMINIO_PADRAO = "ottzpet.com.br";
const SENHA_MIN = 6;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function normalizarEmail(v: unknown): string | null {
  let s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!s) return null;
  if (!s.includes("@")) s = `${s}@${DOMINIO_PADRAO}`;
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : null;
}

function validarSenha(v: unknown): string | null {
  if (typeof v !== "string") return `a senha precisa ter pelo menos ${SENHA_MIN} caracteres`;
  if (v.length < SENHA_MIN) return `a senha precisa ter pelo menos ${SENHA_MIN} caracteres`;
  if (v.length > 72) return "a senha pode ter no máximo 72 caracteres";
  if (v.trim() !== v) return "a senha não pode começar nem terminar com espaço";
  return null;
}

function traduzErroAuth(msg: string): string {
  const m = (msg || "").toLowerCase();
  if (m.includes("already") && (m.includes("registered") || m.includes("exists"))) return "já existe um login com esse e-mail";
  if (m.includes("password") && m.includes("weak")) return "senha fraca demais para o Supabase: use letras e números";
  if (m.includes("password") && m.includes("characters")) return `a senha precisa ter pelo menos ${SENHA_MIN} caracteres`;
  return msg;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const admin = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false } });

  // Identifica o chamador pelo JWT e exige que seja admin (modulos inclui 'todos').
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ erro: "sem token" }, 401);
  const { data: userData, error: uErr } = await admin.auth.getUser(token);
  const caller = userData?.user;
  if (uErr || !caller) return json({ erro: "token invalido" }, 401);

  const { data: perfilCaller } = await admin
    .from("perfis_usuario").select("modulos, ativo").eq("user_id", caller.id).maybeSingle();
  const isAdmin = !!perfilCaller?.ativo &&
    Array.isArray((perfilCaller as any)?.modulos) &&
    (perfilCaller as any).modulos.includes("todos");
  if (!isAdmin) return json({ erro: "acesso restrito a administradores" }, 403);

  const url = new URL(req.url);
  let body: any = {};
  try { body = await req.json(); } catch { /* */ }
  const modulo = url.searchParams.get("modulo") || body?.modulo || "listar";

  const lerModulos = (v: unknown): string[] =>
    Array.isArray(v) ? (v as unknown[]).filter((m): m is string => typeof m === "string") : [];

  // Liga (ou desliga, com membro_id vazio) a pessoa da equipe ao login.
  async function ligarMembro(user_id: string, membro_id: unknown): Promise<string | null> {
    if (membro_id === undefined) return null; // não mexe
    if (membro_id === null || membro_id === "") {
      const { error } = await admin.from("equipe_membro_login").delete().eq("user_id", user_id);
      return error ? error.message : null;
    }
    if (typeof membro_id !== "string") return "membro_id inválido";
    const { error } = await admin.from("equipe_membro_login")
      .upsert({ user_id, membro_id }, { onConflict: "user_id" });
    return error ? error.message : null;
  }

  if (modulo === "listar") {
    const { data: perfis } = await admin
      .from("perfis_usuario").select("user_id, nome, modulos, ativo, criado_em");
    const pMap = new Map<string, any>((perfis || []).map((p: any) => [p.user_id, p]));
    const { data: ligs } = await admin.from("equipe_membro_login").select("user_id, membro_id");
    const lMap = new Map<string, string>((ligs || []).map((l: any) => [l.user_id, l.membro_id]));
    const { data: membros } = await admin
      .from("equipe_membros").select("id, nome, ativo, ordem").order("ordem");
    const { data: list, error: lErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (lErr) return json({ erro: lErr.message }, 500);
    const usuarios = (list?.users || []).map((u: any) => {
      const p = pMap.get(u.id);
      return {
        user_id: u.id,
        email: u.email ?? null,
        criado_login: u.created_at ?? null,
        ultimo_login: u.last_sign_in_at ?? null,
        nome: p?.nome ?? null,
        modulos: (p?.modulos ?? []) as string[],
        ativo: !!p?.ativo,
        tem_perfil: !!p,
        membro_id: lMap.get(u.id) ?? null,
      };
    }).sort((a, b) => (a.email || "").localeCompare(b.email || ""));
    const equipe = (membros || [])
      .filter((m: any) => m.ativo !== false)
      .map((m: any) => ({ id: m.id, nome: m.nome }));
    return json({ modulo: "listar", usuarios, equipe, eu: caller.id, dominio_padrao: DOMINIO_PADRAO });
  }

  if (modulo === "salvar") {
    const user_id = body?.user_id;
    if (!user_id) return json({ erro: "envie user_id" }, 400);
    const modulos = lerModulos(body?.modulos);
    const ativo = body?.ativo !== false;

    let nome = typeof body?.nome === "string" ? body.nome.trim() : "";
    if (!nome) {
      try {
        const { data: alvo } = await admin.auth.admin.getUserById(user_id);
        const email = alvo?.user?.email || "";
        nome = email ? email.split("@")[0] : "";
      } catch { /* segue para o fallback generico */ }
      if (!nome) nome = "Usuario";
    }

    // Trava anti-lockout: um admin nao pode remover o proprio 'todos' nem se desativar.
    if (user_id === caller.id && (!modulos.includes("todos") || !ativo)) {
      return json({ erro: "voce nao pode remover o proprio acesso de administrador" }, 400);
    }
    const { error } = await admin.from("perfis_usuario").upsert(
      { user_id, nome, modulos, ativo, atualizado_em: new Date().toISOString() },
      { onConflict: "user_id" },
    );
    if (error) return json({ erro: error.message }, 500);
    const errMembro = await ligarMembro(user_id, body?.membro_id);
    if (errMembro) return json({ erro: `acesso salvo, mas a pessoa da equipe não foi ligada: ${errMembro}` }, 500);
    return json({ modulo: "salvar", ok: true, nome });
  }

  if (modulo === "remover") {
    const user_id = body?.user_id;
    if (!user_id) return json({ erro: "envie user_id" }, 400);
    if (user_id === caller.id) return json({ erro: "voce nao pode remover o proprio acesso" }, 400);
    const { error } = await admin.from("perfis_usuario").delete().eq("user_id", user_id);
    if (error) return json({ erro: error.message }, 500);
    return json({ modulo: "remover", ok: true });
  }

  if (modulo === "criar") {
    const email = normalizarEmail(body?.email);
    if (!email) return json({ erro: "e-mail inválido" }, 400);
    const errSenha = validarSenha(body?.senha);
    if (errSenha) return json({ erro: errSenha }, 400);
    const modulos = lerModulos(body?.modulos);
    if (modulos.length === 0) return json({ erro: "marque pelo menos um módulo" }, 400);
    const ativo = body?.ativo !== false;
    let nome = typeof body?.nome === "string" ? body.nome.trim() : "";
    if (!nome) nome = email.split("@")[0];

    const { data: criado, error: cErr } = await admin.auth.admin.createUser({
      email,
      password: body.senha,
      email_confirm: true,
      user_metadata: { nome, criado_por: caller.email ?? caller.id },
    });
    if (cErr || !criado?.user) return json({ erro: traduzErroAuth(cErr?.message || "falha ao criar o login") }, 400);
    const user_id = criado.user.id;

    const { error: pErr } = await admin.from("perfis_usuario").upsert(
      { user_id, nome, modulos, ativo, atualizado_em: new Date().toISOString() },
      { onConflict: "user_id" },
    );
    if (pErr) {
      // Não deixa login órfão sem perfil: desfaz a criação.
      await admin.auth.admin.deleteUser(user_id).catch(() => {});
      return json({ erro: `falha ao gravar o acesso (login desfeito): ${pErr.message}` }, 500);
    }
    const errMembro = await ligarMembro(user_id, body?.membro_id);
    return json({
      modulo: "criar", ok: true, user_id, email, nome,
      aviso: errMembro ? `login criado, mas a pessoa da equipe não foi ligada: ${errMembro}` : null,
    });
  }

  if (modulo === "senha") {
    const user_id = body?.user_id;
    if (!user_id || typeof user_id !== "string") return json({ erro: "envie user_id" }, 400);
    const errSenha = validarSenha(body?.senha);
    if (errSenha) return json({ erro: errSenha }, 400);
    const { error } = await admin.auth.admin.updateUserById(user_id, { password: body.senha });
    if (error) return json({ erro: traduzErroAuth(error.message) }, 400);
    return json({ modulo: "senha", ok: true });
  }

  return json({ erro: "modulo desconhecido" }, 400);
});
