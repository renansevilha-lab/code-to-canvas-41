// ============================================================================
// Promoção de REPETIÇÃO DIÁRIA vista a partir de UM anúncio (30/nov/2026, pedido do dono):
// os dias da mesma repetição aparecem como uma linha só — a do dia em andamento — e o preço
// dela vale para a repetição. Os dias seguintes só aparecem quando algo está fora: preço
// diferente, dia sem o produto ou lista da repetição (promo_recorrente.itens, de onde saem
// os dias novos) desatualizada. Só leitura e conta; quem escreve é a shopee-promocoes.
// ============================================================================

export interface ModeloApi { model_id: number; model_original_price?: number; model_promotion_price?: number }
export interface ItemApi { item_id: number; purchase_limit?: number; item_original_price?: number; item_promotion_price?: number; model_list?: ModeloApi[] }
export interface Desconto { discount_id: number; discount_name: string; start_time: number; end_time: number; status?: string }
export interface EmDesconto { desconto: Desconto; item: ItemApi }
/** Regra da repetição (promo_recorrente) com os descontos que pertencem a ela (origem + dias criados). */
export interface RegraRepeticao { id: number; nome: string; ativo: boolean; itens: ItemApi[]; descontos: number[] }

export interface DiaFora { desconto: Desconto; tipo: "preco" | "falta"; preco: number | null }
export interface LinhaDaPromo {
  x: EmDesconto;
  repeticao: null | {
    regra: RegraRepeticao;
    /** dias já programados depois deste */
    seguintes: Desconto[];
    /** dias lidos na Shopee que não seguem esta linha */
    fora: DiaFora[];
    /** dias que não deu para ler agora (não dá para dizer que estão certos) */
    naoLidos: number;
    /** preço na lista de onde saem os dias novos; null = o produto não está nela */
    precoNaLista: number | null;
  };
}

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
export const mesmoPreco = (a: number, b: number) => Math.abs(a - b) < 0.005;

/** Preço promocional do anúncio (ou da variação) neste item; null = não está nele ou veio sem preço. */
export function precoNoItem(item: ItemApi | undefined, modelId: number): number | null {
  if (!item) return null;
  const variacoes = (item.model_list ?? []).filter((m) => Number(m.model_id) > 0);
  if (modelId === 0 && variacoes.length) return null; // tem variações: o preço é de cada uma
  const v = modelId > 0 ? variacoes.find((m) => Number(m.model_id) === modelId)?.model_promotion_price : item.item_promotion_price;
  return n(v) > 0 ? n(v) : null;
}

/** Junta os dias da mesma repetição na linha do dia em andamento (ou do próximo dia, se hoje não há). */
export function linhasDaPromo(p: {
  achados: EmDesconto[]; descontos: Desconto[]; lidosIds: number[]; regras: RegraRepeticao[];
  itemId: number; modelId: number; agora: number;
}): LinhaDaPromo[] {
  const { achados, descontos, lidosIds, regras, itemId, modelId, agora } = p;
  const meus = achados
    .filter((a) => Number(a.item.item_id) === itemId && a.desconto.end_time > agora && (modelId === 0 || precoNoItem(a.item, modelId) != null))
    .sort((a, z) => a.desconto.start_time - z.desconto.start_time);
  const lidos = new Set(lidosIds);
  const feitas = new Set<number>();
  const saida: LinhaDaPromo[] = [];
  for (const x of meus) {
    const regra = regras.find((r) => r.descontos.includes(Number(x.desconto.discount_id)));
    if (!regra) { saida.push({ x, repeticao: null }); continue; }
    if (feitas.has(regra.id)) continue; // já representada pelo dia mais cedo (o em andamento, quando há)
    feitas.add(regra.id);
    const preco = precoNoItem(x.item, modelId);
    const daRegra = new Set(regra.descontos);
    const seguintes = descontos
      .filter((d) => daRegra.has(Number(d.discount_id)) && d.start_time > x.desconto.start_time && d.start_time > agora)
      .sort((a, z) => a.start_time - z.start_time);
    const fora: DiaFora[] = [];
    let naoLidos = 0;
    for (const d of seguintes) {
      if (preco == null || !lidos.has(Number(d.discount_id))) { naoLidos++; continue; }
      const la = meus.find((m) => Number(m.desconto.discount_id) === Number(d.discount_id));
      const pr = precoNoItem(la?.item, modelId);
      if (pr == null) fora.push({ desconto: d, tipo: "falta", preco: null });
      else if (!mesmoPreco(pr, preco)) fora.push({ desconto: d, tipo: "preco", preco: pr });
    }
    const naLista = regra.itens.find((i) => Number(i.item_id) === itemId);
    saida.push({ x, repeticao: { regra, seguintes, fora, naoLidos, precoNaLista: precoNoItem(naLista, modelId) } });
  }
  return saida;
}

/** A linha precisa ser igualada? (dia com outro preço ou sem o produto, ou lista da repetição desatualizada) */
export function precisaIgualar(l: LinhaDaPromo, modelId: number): boolean {
  if (!l.repeticao) return false;
  const preco = precoNoItem(l.x.item, modelId);
  if (preco == null) return false; // sem o preço desta linha não há com o que comparar
  const { fora, precoNaLista } = l.repeticao;
  return fora.length > 0 || precoNaLista == null || !mesmoPreco(precoNaLista, preco);
}
