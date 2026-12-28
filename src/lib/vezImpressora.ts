// Vez na impressora (28/dez/2026): duas pessoas mandando lotes para a MESMA impressora se
// misturavam (a parte de uma entrava entre a Ottz, a Bumi e a identificadora da outra). Agora
// quem pede a vez manda a TAG inteira e só então solta; os outros esperam na ordem do pedido.
// A vez cai sozinha 90 s depois do último sinal da tela (print_vez_pedir, docs/impressora-vez.sql).
// Se o banco não responder, imprime sem a vez: a reserva nunca pode parar a bancada.
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";

export interface Vez { soltar: () => void }
interface RespostaVez { minha: boolean; por: string | null; rotulo: string | null; na_frente: number }

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pedir(printerId: number, token: string, rotulo: string): Promise<RespostaVez | null> {
  try {
    const { data, error } = await supabaseExternal.rpc("print_vez_pedir" as never, { p_printer: printerId, p_token: token, p_rotulo: rotulo } as never);
    return error ? null : (data as unknown as RespostaVez);
  } catch { return null; }
}
const soltarNoBanco = (token: string) => {
  void supabaseExternal.rpc("print_vez_soltar" as never, { p_token: token } as never).then(() => undefined, () => undefined);
};

/** Espera a vez e devolve quem solta; null = a pessoa cancelou a espera. */
export async function pegarVez(printerId: number, rotulo: string): Promise<Vez | null> {
  const token = crypto.randomUUID();
  const aviso = `vez-${token}`;
  let cancelado = false, falhas = 0;
  for (;;) {
    const r = await pedir(printerId, token, rotulo);
    if (cancelado) { soltarNoBanco(token); toast.dismiss(aviso); toast.info(`${rotulo}: impressão cancelada`); return null; }
    if (!r && ++falhas >= 3) break; // banco sem resposta: segue sem a vez
    if (r) {
      falhas = 0;
      if (r.minha) break;
      toast.loading(`${rotulo}: esperando a vez na impressora`, {
        id: aviso, duration: Infinity,
        description: `${r.por ?? "Outra pessoa"} está imprimindo${r.rotulo ? ` ${r.rotulo}` : ""}.${r.na_frente > 1 ? ` ${r.na_frente} na sua frente.` : ""} A sua sai em seguida.`,
        action: { label: "Cancelar", onClick: () => { cancelado = true; } },
      });
    }
    await dormir(1500);
  }
  toast.dismiss(aviso);
  const sinal = setInterval(() => { void pedir(printerId, token, rotulo); }, 20_000);
  let solto = false;
  return { soltar: () => { if (solto) return; solto = true; clearInterval(sinal); soltarNoBanco(token); } };
}

/** Roda `fn` com a impressora reservada. false = a pessoa cancelou a espera (nada foi impresso). */
export async function comVez(printerId: number, rotulo: string, fn: () => Promise<void>): Promise<boolean> {
  const vez = await pegarVez(printerId, rotulo);
  if (!vez) return false;
  try { await fn(); return true; } finally { vez.soltar(); }
}

/** Manda um ZPL avulso para a impressora (etiqueta de produto, big bag, volumes), respeitando a vez. */
export async function enviarZpl(printerId: number, zpl: string, title: string): Promise<{ data: unknown; error: { message: string } | null }> {
  let r: { data: unknown; error: { message: string } | null } = { data: null, error: { message: "impressão cancelada" } };
  await comVez(printerId, title, async () => {
    r = await supabaseExternal.functions.invoke("fulfillment-inbound", { body: { modulo: "imprimir", zpl, printer_id: printerId, title } });
  });
  return r;
}

let nomeLido: { id: string; nome: string } | null = null;
/** Nome de quem está logado (o do cadastro de usuários), para a etiqueta identificadora. */
export async function nomeDeQuemImprime(): Promise<string | null> {
  try {
    const { data: s } = await supabaseExternal.auth.getSession();
    const id = s.session?.user.id;
    if (!id) return null;
    if (nomeLido?.id === id) return nomeLido.nome;
    const { data } = await supabaseExternal.from("perfis_usuario").select("nome").eq("user_id", id).maybeSingle();
    const nome = ((data as { nome?: string | null } | null)?.nome ?? "").trim() || (s.session?.user.email ?? "").split("@")[0];
    if (!nome) return null;
    nomeLido = { id, nome };
    return nome;
  } catch { return null; }
}
