// Entrega o relatório do Agente de Abastecimento (docs/abastecimento.sql) para a tarefa local que gera os PDFs do e-mail.
// Só responde com uma senha de uso único criada no banco por abast_token_download() (vale 10 minutos, uma leitura).
// Sem a senha, ou com senha vencida ou já usada, responde 403 e não devolve nada.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

Deno.serve(async (req: Request) => {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  if (!/^[0-9a-f]{48}$/.test(token)) return json({ erro: "senha inválida" }, 403);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data, error } = await sb.rpc("abast_download_usar", { p_token: token });
  if (error) return json({ erro: "falha ao ler o relatório" }, 500);
  if (!data) return json({ erro: "senha vencida ou já usada" }, 403);
  return json(data);
});
