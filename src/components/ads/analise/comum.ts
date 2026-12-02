// Tipos e formatação comuns às duas janelas de análise de ADS (Shopee e Mercado Livre).
// Os números vêm das RPCs `ads_analise_anuncio` (Shopee) e `ads_analise_anuncio_ml` — o front só exibe.
import { formatBRL } from "@/lib/format";
import { textoOrcamento } from "@/components/ads/ShopeeAdsConfig";

export interface Dia {
  data: string; gasto: number; receita: number; pedidos: number; impressoes: number; cliques: number;
  roas: number | null; meta: number | null; meta_conhecida: boolean; meta_aproximada?: boolean; orcamento: number | null; orcamento_aproximado: boolean;
  uso_orcamento: number | null; venda_total: number | null; margem: number | null; margem_pos_ads: number | null;
  /** Shopee (01/dez): pedidos em que o comprador levou o produto anunciado; e venda sem custo cadastrado (margem desconhecida) */
  pedidos_direto?: number; sem_custo?: boolean; gasto_item?: number | null;
}
export interface Bloco { gasto: number; receita: number; pedidos: number; roas: number | null; dias?: number }
export interface Periodo extends Bloco {
  de: string; ate: string; margem_pos_ads: number | null;
  /** Shopee (01/dez): venda e margem (sem ADS) do anúncio, gasto de ADS do anúncio, pedidos diretos e dias com venda sem custo */
  venda_total?: number | null; margem?: number | null; gasto_item?: number | null; pedidos_direto?: number; dias_sem_custo?: number;
}
export interface Mudanca {
  tipo?: "anuncio"; campo: string; de: string | null; para: string | null; descricao?: string | null; item_id?: string | null;
  quando: string; origem: string; quem: string | null; aproximada?: boolean; antes: Bloco; depois: Bloco;
}
export interface Analise {
  ok: boolean; erro?: string; nome: string | null; item_id: string | null;
  config: { roas_target: number | null; budget: number | null; status: string | null; bidding_method: string | null; ad_type?: string | null; primeira_vez: string } | null;
  margem: { mc_pct: number | null; confiavel: boolean | null; roas_equilibrio: number | null; meta_minima: number | null };
  resumo: { u7: Bloco & { dias_gasto: number; dias_orcamento_esgotado: number | null }; a7: Bloco; periodo?: Periodo; anterior?: Periodo | null };
  dias: Dia[];
  /** tipo "anuncio" (20/out): mudança no próprio anúncio — enviada pelo sistema (origem app) ou vista no retrato diário (origem retrato) */
  mudancas: Mudanca[];
  skus?: string[] | null;
  diagnostico: { tom: "ruim" | "atencao" | "oportunidade" | "info"; titulo: string; texto: string; acao: string | null }[];
}

export const x = (v: number | null | undefined, casas = 2) => (v == null ? "—" : `${Number(v).toFixed(casas).replace(".", ",")}x`);
export const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
export const varPct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
export const CAMPO: Record<string, string> = {
  roas_target: "Meta de ROAS", budget: "Orçamento", status: "Status", bidding_method: "Lance",
  anuncio_criado: "Anúncio", fotos: "Fotos", titulo: "Título", descricao: "Descrição", preco: "Preço cheio",
  preco_venda: "Preço de venda", promocao: "Promoção", status_anuncio: "Situação do anúncio",
};

export function fmtCampo(campo: string, v: string | null) {
  if (v == null || v === "") return "—";
  if (campo === "roas_target") return x(Number(v), 1);
  if (campo === "budget") return textoOrcamento(Number(v));
  if ((campo === "preco" || campo === "preco_venda") && !Number.isNaN(Number(v))) return formatBRL(Number(v));
  if (campo === "fotos") return `${v} fotos`;
  return v;
}
