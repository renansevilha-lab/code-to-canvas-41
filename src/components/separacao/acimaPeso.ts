// Pedidos da fila acima do peso do envio e quanto mandar (docs/pedido-acima-do-peso.sql). Sem a função no banco = nada na tela.
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import type { AcimaPeso } from "@/components/separacao/ui/kit";

export function useAcimaPeso() {
  return useQuery({
    queryKey: ["sep-acima-peso"], staleTime: 2 * 60_000, refetchInterval: 3 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("separacao_acima_peso" as never);
      if (error && error.code !== "PGRST202") throw error;
      const porLinha = new Map<string, { a: AcimaPeso; n: number }>(), porSep = new Map<number, AcimaPeso>();
      for (const r of (data ?? []) as unknown as { separacao_id: number; tag_sugerida: string | null; info: AcimaPeso }[]) {
        porSep.set(Number(r.separacao_id), r.info);
        if (r.tag_sugerida) porLinha.set(r.tag_sugerida, { a: r.info, n: (porLinha.get(r.tag_sugerida)?.n ?? 0) + 1 });
      }
      return { porLinha, porSep };
    },
  });
}
