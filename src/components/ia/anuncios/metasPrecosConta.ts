// Metas e preços: tipos do painel (precos_metas_painel) e a conta da margem enquanto o preço é digitado.
// A conta é a mesma do banco (docs/metas-e-precos.sql, precos_metas_calcular): tarifa da Shopee + imposto + ajuste + custo.
import { comissaoShopee, type Tarifa } from "@/components/promocoes/comum";

export interface Opcao { v: string; s: string | null; n: string; p: number; po: number; e: number; c: number; u: number; np: number; q: number }
export interface Anuncio {
  shop_id: number; item_id: string; loja: string; nome: string | null; foto: string | null; grupo: "preco" | "custo" | "alvo"; onda: number | null;
  receita: number; pedidos: number; margem_sem_taxa: number; ads_pct: number; margem_hoje: number | null; margem_depois: number | null; reajuste: number | null;
  tolerancia: number | null; custo_corte: number | null; imposto: number; ajuste: number; base_sku: string | null; base_nome: string | null; base_marca: string | null;
  base_custo: number | null; fabricado: boolean; vars: Opcao[];
}
export interface MudancaPreco { v: string; s?: string | null; n?: string; de: number; para: number }
export interface Medicao {
  id: number; shop_id: number; item_id: string; nome: string | null; foto: string | null; onda: number | null; mudancas: MudancaPreco[]; reajuste: number | null; tolerancia: number | null;
  estado: "enviando" | "medindo" | "recusado" | "mantido" | "voltou"; inicio: string | null; medir_ate: string | null; veredito: string | null; erro: string | null; criado_por: string | null; criado_em: string;
  resultado: null | { dias: number; queda: number | null; pedidos: number; esperado: number; antes7: number; parecidos: number; margem_dia_antes: number; margem_dia_depois: number; mexeu_ads: boolean; sem_estoque: boolean };
}
export interface Resumo { anuncios: number; receita: number; margem: number; margem_sem_taxa: number; ads: number; ads_rs: number; sobra: number }
export interface Painel {
  config: { mc_alvo: number; ads_alvo: number; teto_aumento: number; queda_tipica: number; dias_medicao: number };
  atualizado_em: string | null; resumo: Record<string, Resumo> | null; grupos: Record<string, { n: number; receita: number }> | null; ads_sem_anuncio: number;
  linhas: Anuncio[]; medicoes: Medicao[]; equipe: { id: string; nome: string }[];
  custos: Record<string, { decisao: string; responsavel_id: string; responsavel: string; prazo: string; obs: string | null; tarefa_id: string | null; tarefa_status: string | null }>;
}

export const pct1 = (v: number | null | undefined, casas = 1) => (v == null || !Number.isFinite(Number(v)) ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas }));
export const reais = (v: number | null | undefined) => `R$ ${pct1(v, 2)}`;
export const reais0 = (v: number | null | undefined) => `R$ ${pct1(v, 0)}`;
export const nomeLoja = (shop: number) => (Number(shop) === 759046323 ? "Bumi" : "Ottz");
export const chaveDe = (x: { shop_id: number; item_id: string }) => `${x.shop_id}:${x.item_id}`;

/** O que sobra de uma unidade vendida a `preco`, antes do ADS; null sem tabela de tarifa. */
function sobra(x: Anuncio, preco: number, custo: number, tarifa: Tarifa[] | undefined): number | null {
  const f = comissaoShopee(preco, tarifa)?.faixa;
  return f ? preco * (1 - f.pct - Number(x.imposto) - Number(x.ajuste)) - f.fixo_unidade - custo : null;
}
/** Margem % no preço; null sem custo ou sem tabela. */
export function margemNoPreco(x: Anuncio, preco: number, custo: number, tarifa: Tarifa[] | undefined): number | null {
  if (!(custo > 0) || !(preco > 0)) return null;
  const s = sobra(x, preco, custo, tarifa);
  return s == null ? null : (100 * s) / preco;
}

export function calcular(x: Anuncio, precos: Record<string, number>, tarifa: Tarifa[] | undefined) {
  const k = chaveDe(x);
  const opcoes = x.vars.map((v) => ({ ...v, novo: precos[`${k}:${v.v}`] ?? Number(v.np) }));
  const temVenda = opcoes.some((v) => v.u > 0);
  const soma = (f: (v: (typeof opcoes)[number]) => number) => opcoes.reduce((s, v) => s + (temVenda ? v.u : 1) * f(v), 0);
  const r0 = soma((v) => v.p), r1 = soma((v) => v.novo);
  const m0 = soma((v) => sobra(x, v.p, v.c, tarifa) ?? 0), m1 = soma((v) => sobra(x, v.novo, v.c, tarifa) ?? 0);
  const ads = Number(x.ads_pct) / 100; const u0 = m0 - ads * r0, u1 = m1 - ads * r1;
  return {
    opcoes, mudam: opcoes.filter((v) => Math.abs(v.novo - v.p) > 0.004),
    hoje: r0 > 0 && tarifa ? (100 * m0) / r0 : null, depois: r1 > 0 && tarifa ? (100 * m1) / r1 : null,
    reajuste: r0 > 0 ? 100 * (r1 / r0 - 1) : 0,
    tolerancia: u0 > 0 && u1 > 0 ? Math.max(0, Math.round(100 * (1 - u0 / u1))) : null,
  };
}
