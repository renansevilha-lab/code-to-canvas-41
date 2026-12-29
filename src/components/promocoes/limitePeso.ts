import { supabaseExternal } from "@/integrations/supabase/external-client";
import {
  ehAreia, emLotes, limitePorPeso, pesoDoSkuKg, type ComponenteKit, type ProdutoPeso,
} from "./moverDiaria";

// ============================================================================
// Limite de compra pelo peso ao cadastrar um anúncio numa promoção (29/dez/2026, pedido do dono):
// sem limite, o cliente levava 2 kits de 20 kg no preço promocional e o pedido passava do limite
// do envio. O limite da Shopee é do ANÚNCIO inteiro: vale a opção mais pesada, no teto de 30 kg.
//   · opção sem peso no cadastro: areia = 1 (mais seguro); outro produto = sem limite (0)
//   · anúncio com tudo abaixo de 1 kg = sem limite (0): o peso não é problema
// ============================================================================

export interface LimitePeso { limite: number; kg: number; semPeso: boolean }

export async function limitesPeloPeso(
  anuncios: Array<{ item_id: number; nome: string; skus: Array<string | null> }>,
): Promise<Map<number, LimitePeso>> {
  const produtos = new Map<string, ProdutoPeso>();
  async function lerProdutos(lista: string[]) {
    for (const lote of emLotes(lista, 200)) {
      const { data, error } = await supabaseExternal.from("produtos").select("sku, nome, tipo, peso_bruto, categoria").in("sku", lote);
      if (error) throw error;
      for (const p of (data ?? []) as ProdutoPeso[]) produtos.set(p.sku, p);
    }
  }
  const skus = [...new Set(anuncios.flatMap((a) => a.skus).filter((s): s is string => !!s))];
  await lerProdutos(skus);

  const kits = new Map<string, ComponenteKit[]>();
  for (const lote of emLotes(skus.filter((s) => produtos.get(s)?.tipo === "K"), 150)) {
    const { data, error } = await supabaseExternal.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", lote);
    if (error) throw error;
    for (const k of (data ?? []) as Array<{ sku_kit: string; sku_componente: string; quantidade: number }>) {
      if (!kits.has(k.sku_kit)) kits.set(k.sku_kit, []);
      kits.get(k.sku_kit)!.push({ sku_componente: k.sku_componente, quantidade: Number(k.quantidade) || 0 });
    }
  }
  const faltam = new Set<string>();
  for (const cs of kits.values()) for (const c of cs) if (!produtos.has(c.sku_componente)) faltam.add(c.sku_componente);
  if (faltam.size) await lerProdutos([...faltam]);

  const out = new Map<number, LimitePeso>();
  for (const a of anuncios) {
    const pesos = a.skus.map((s) => (s ? pesoDoSkuKg(s, produtos, kits) : 0));
    const semPeso = pesos.length === 0 || pesos.some((w) => !(w > 0));
    const kg = Math.max(0, ...pesos);
    const areia = ehAreia(a.nome, a.skus.map((s) => (s ? produtos.get(s)?.categoria : null)));
    const limite = semPeso && areia ? 1 : kg >= 1 ? limitePorPeso(kg) : 0;
    out.set(a.item_id, { limite, kg, semPeso });
  }
  return out;
}
