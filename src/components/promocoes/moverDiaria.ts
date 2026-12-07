// ============================================================================
// Mover anúncios para a promoção DIÁRIA (07/dez/2026, pedido do dono): regras puras,
// sem imports, para a tela (MoverParaDiaria.tsx) e para o teste (scripts/teste-mover-diaria.mjs).
//
// Limite de compra da diária = quantas unidades cabem em 30 kg, pela opção MAIS PESADA
// do anúncio (o limite da Shopee é do anúncio inteiro, não de cada opção):
//   limite = max(1, piso(30 ÷ peso da opção mais pesada)); sem peso conhecido = 1.
// Peso de um produto = o MAIOR entre o peso do cadastro e o peso escrito no nome
// (o cadastro tem pesos errados para menos; na dúvida vale o mais pesado). Kit = soma da
// composição.
// ============================================================================

export const TETO_KG = 30;

export interface ProdutoPeso { sku: string; nome: string | null; tipo: string | null; peso_bruto: number | null; categoria?: string | null }
export interface ComponenteKit { sku_componente: string; quantidade: number }

export interface ModeloDesc { model_id: number; model_promotion_price?: number; model_original_price?: number; model_name?: string }
export interface ItemDesc {
  item_id: number; item_name?: string; purchase_limit?: number;
  item_promotion_price?: number; item_original_price?: number; model_list?: ModeloDesc[];
}
export type ItemAdd = { item_id: number; purchase_limit: number; item_promotion_price?: number; model_list?: Array<{ model_id: number; model_promotion_price: number }> };

const n = (v: unknown): number => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };

/** Peso (kg) escrito no nome: a última ocorrência de número + kg ou g. null = o nome não diz. */
export function pesoNoNomeKg(nome: string | null | undefined): number | null {
  if (!nome) return null;
  const re = /(\d+(?:[.,]\d+)?)\s*(kg|g)\b/gi;
  let ultimo: RegExpExecArray | null = null;
  for (let m = re.exec(nome); m; m = re.exec(nome)) ultimo = m;
  if (!ultimo) return null;
  const v = Number(ultimo[1].replace(",", "."));
  if (!Number.isFinite(v) || v <= 0) return null;
  return ultimo[2].toLowerCase() === "kg" ? v : v / 1000;
}

/** Peso de um produto que não é kit: o maior entre o cadastro e o nome. 0 = desconhecido. */
export function pesoSimplesKg(p: ProdutoPeso | undefined): number {
  if (!p) return 0;
  return Math.max(n(p.peso_bruto), pesoNoNomeKg(p.nome) ?? 0);
}

/** Peso de um SKU (kit = soma da composição; kit sem composição ou com componente sem peso = 0). */
export function pesoDoSkuKg(sku: string, produtos: Map<string, ProdutoPeso>, kits: Map<string, ComponenteKit[]>): number {
  const p = produtos.get(sku);
  const comp = kits.get(sku);
  if (p?.tipo === "K" || (comp && comp.length)) {
    if (!comp || comp.length === 0) return 0;
    let total = 0;
    for (const c of comp) {
      const w = pesoSimplesKg(produtos.get(c.sku_componente));
      if (w <= 0) return 0; // um componente sem peso = não dá para afirmar o peso do kit
      total += w * n(c.quantidade);
    }
    return Math.round(total * 1000) / 1000;
  }
  return pesoSimplesKg(p);
}

/** Limite de compra pelo peso da opção mais pesada. Sem peso = 1 (o mais seguro). */
export function limitePorPeso(kgMaisPesada: number, teto = TETO_KG): number {
  if (!(kgMaisPesada > 0)) return 1;
  return Math.max(1, Math.floor((teto + 1e-9) / kgMaisPesada));
}

const RE_AREIA = /(areia|granulado|s[ií]lica|bentonita|tofu)/i;
const RE_NAO_AREIA = /(caixa de areia|tapete|sacos? pl[aá]stic|aditivo|bandeja|p[oó] higi[eê]nico|roedor|sanit[aá]rio wc|autolimpante|caixa .*autom[aá]tica)/i;
/** O anúncio é de areia? (categoria de algum produto dele, ou o nome; fora caixas, tapetes, sacos e aditivo) */
export function ehAreia(nomeAnuncio: string | null | undefined, categorias: Array<string | null | undefined>): boolean {
  const nome = String(nomeAnuncio ?? "");
  if (RE_NAO_AREIA.test(nome)) return false;
  return categorias.some((c) => /areia/i.test(String(c ?? ""))) || RE_AREIA.test(nome);
}

/** Opções (variações de verdade) de um item de desconto, com preço promocional. */
export function modelosDoItem(item: ItemDesc): Array<{ model_id: number; preco: number }> {
  return (item.model_list ?? [])
    .filter((m) => n(m.model_id) > 0 && n(m.model_promotion_price) > 0)
    .map((m) => ({ model_id: n(m.model_id), preco: n(m.model_promotion_price) }));
}

/** Item no formato do add/update_discount_item, com os preços do desconto de origem e o limite dado. */
export function itemParaDesconto(item: ItemDesc, limite: number): ItemAdd | null {
  const ms = modelosDoItem(item);
  if (ms.length) return { item_id: n(item.item_id), purchase_limit: limite, model_list: ms.map((m) => ({ model_id: m.model_id, model_promotion_price: m.preco })) };
  const p = n(item.item_promotion_price);
  if (p <= 0) return null;
  return { item_id: n(item.item_id), purchase_limit: limite, item_promotion_price: p };
}

export interface FalhaAdd { item_id: number; model_id: number | null; motivo: string }
/** Recusas de uma resposta da shopee-promocoes (add-itens / atualizar-itens / remover-item). */
export function falhasDaResposta(r: any, itemIds: number[]): FalhaAdd[] {
  if (r?.erro) return itemIds.map((id) => ({ item_id: id, model_id: null, motivo: String(r.erro?.message || r.erro?.error || "recusado pela Shopee") }));
  const errs = (r?.response?.error_list ?? []) as Array<{ item_id?: number; model_id?: number; fail_message?: string; fail_error?: string }>;
  return errs.map((e) => ({ item_id: n(e.item_id), model_id: e.model_id ? n(e.model_id) : null, motivo: String(e.fail_message || e.fail_error || "recusado pela Shopee") }));
}

export function emLotes<T>(lista: T[], tamanho: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < lista.length; i += tamanho) out.push(lista.slice(i, i + tamanho));
  return out;
}
