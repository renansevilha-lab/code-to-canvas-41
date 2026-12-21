// Busca única de Compras (21/dez/2026, pedido do dono): o mesmo botão, na Fila e em Notas de entrada,
// traz do Tiny as ordens e as notas de entrada que ainda não estão no sistema e lê a fila de notas da
// Receita das empresas cuja hora já chegou (a consulta à Receita nunca é forçada).
import { EXTERNAL_PUBLISHABLE_KEY, EXTERNAL_URL, supabaseExternal } from "@/integrations/supabase/external-client";
import { chamarEmissor } from "@/lib/fiscal";

const TZ = "America/Sao_Paulo";
const hora = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).replace(":", "h");

async function sync(qs: string): Promise<{ ok: boolean; d: Record<string, unknown> }> {
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/compras-sync?${qs}`, { method: "POST", headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` } });
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: r.ok && !d.erro, d: r.ok ? d : { ...d, erro: d.erro ?? `HTTP ${r.status}` } };
}

/** Uma frase por fonte: o que veio, ou por que não veio. Nunca lança erro. */
export async function buscarNotasEPedidos(opts: { ordens?: boolean } = {}): Promise<string[]> {
  const partes: string[] = [];

  if (opts.ordens !== false) {
    try {
      const { ok, d } = await sync("modulo=sync&dias=90&max=25");
      partes.push(ok ? `Pedidos do Tiny: ${d.inseridas ?? 0} novo(s), ${d.atualizadas ?? 0} atualizado(s)` : `Pedidos do Tiny: falhou (${d.erro})`);
    } catch (e) { partes.push(`Pedidos do Tiny: falhou (${(e as Error).message})`); }
  }

  // Notas de entrada do Tiny: 60 dias pela emissão, porque nota lançada no Tiny com atraso tem emissão antiga.
  try {
    const { ok, d } = await sync("modulo=nf&dias=60&max=12");
    partes.push(ok ? `Notas do Tiny: ${d.inseridas ?? 0} nova(s)` : `Notas do Tiny: falhou (${d.erro})`);
  } catch (e) { partes.push(`Notas do Tiny: falhou (${(e as Error).message})`); }

  // Receita: só para a empresa cuja próxima consulta já está liberada.
  try {
    const { data, error } = await supabaseExternal.from("nfe_dist_estado" as never).select("empresa, proxima_em").order("empresa");
    if (!error) {
      const agora = Date.now();
      for (const e of (data ?? []) as unknown as Array<{ empresa: string; proxima_em: string | null }>) {
        const nome = e.empresa.toUpperCase();
        if (e.proxima_em && Date.parse(e.proxima_em) > agora) { partes.push(`Receita ${nome}: aceita nova consulta às ${hora(e.proxima_em)}`); continue; }
        try {
          const r = await chamarEmissor({ modulo: "recebidas", so: "dist", empresa: e.empresa });
          const j = r ? await r.json().catch(() => null) : null;
          const res = (j?.dist ?? [])[0] as { notas?: number; completadas?: number; cStat?: string | null; xMotivo?: string | null } | undefined;
          if (!r || !r.ok || !res) partes.push(`Receita ${nome}: falhou (${j?.erro ?? (r ? `HTTP ${r.status}` : "sem login")})`);
          else if (res.cStat === "138" || res.cStat === "137") partes.push(`Receita ${nome}: ${res.notas ?? 0} nota(s) nova(s)${res.completadas ? `, ${res.completadas} com XML completo` : ""}`);
          else partes.push(`Receita ${nome}: ${res.xMotivo ?? res.cStat ?? "sem resposta"} (tenta de novo sozinha)`);
        } catch (err) { partes.push(`Receita ${nome}: falhou (${(err as Error).message})`); }
      }
    }
  } catch { /* quem não tem acesso à Receita fica só com o Tiny */ }

  return partes;
}
