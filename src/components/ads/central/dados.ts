// Central de ADS (30/nov/2026, proposta aprovada pelo dono): uma tela para Shopee, Mercado Livre e Amazon.
// Aqui ficam os tipos comuns, a leitura de cada marketplace num formato só e o envio das ações
// (meta de ROAS, orçamento, ligar/pausar). Nenhuma regra de margem é recalculada: o empate (ROAS de
// equilíbrio) e a margem vêm prontos do banco (ads_shopee_painel, ads_metas_situacao).
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { chamarShopeeAds } from "@/components/ads/ShopeeAdsConfig";
import { chamarGestao } from "@/components/ads/AmazonAdsGestao";
import type { AnuncioRow } from "@/components/ads/shopeeDefs";

export type Mkt = "shopee" | "ml" | "amazon";
export type Aba = Mkt | "todos";
export const NOME_MKT: Record<Mkt, string> = { shopee: "Shopee", ml: "Mercado Livre", amazon: "Amazon" };
export const ICONE_MKT: Record<Mkt, string> = { shopee: "/logos/shopee-icon.png", ml: "/logos/ml-icon.png", amazon: "/logos/amazon-icon.png" };
export const LOJA_POR_SHOP: Record<string, "ottz" | "svl"> = { "522186766": "ottz", "759046323": "svl" };

export type Situacao = "ativa" | "pausada" | "encerrada" | null;

export interface Linha {
  chave: string; mkt: Mkt; loja: string; lojaCod?: "ottz" | "svl";
  shopId?: string; campaignId: string; itemId?: string | null; sku?: string | null;
  nome: string; foto: string | null;
  inv: number; vendas: number; roas: number | null;
  meta: number | null; eq: number | null; sobra: number | null;
  orc: number | null; situacao: Situacao;
  impressoes: number | null; cliques: number | null; cpc: number | null; ctr: number | null; pedidos: number | null;
  impulsionado?: boolean;
  /** só Shopee: campanha com lance automático aceita meta de ROAS */
  aceitaMeta?: boolean;
}

export interface Decisao {
  chave: string; linha: Linha; tom: "r" | "a"; texto: string; perda: number;
  acao: { tipo: "meta"; para: number; rotulo: string } | { tipo: "pausar"; rotulo: string } | null;
}

export const n = (v: unknown): number => { const x = typeof v === "number" ? v : parseFloat(String(v ?? "")); return Number.isFinite(x) ? x : 0; };
export const nn = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
export const fx = (v: number | null | undefined, casas = 1) => (v == null ? "—" : `${v.toFixed(casas).replace(".", ",")}x`);
/** Quem pode ser alterado pelo sistema: o Mercado Livre recusa escrita em campanhas (401 do Mercado Ads). */
export const podeAlterar = (l: Linha) => l.mkt !== "ml";
export const urlCampanhaML = (id: string) => `https://ads.mercadolivre.com.br/product-ads/campaigns/${id}`;

const sitShopee = (s: string | null | undefined): Situacao => {
  const v = (s ?? "").toLowerCase();
  return v === "ongoing" ? "ativa" : v === "paused" ? "pausada" : v ? "encerrada" : null;
};
const sitGenerica = (s: string | null | undefined): Situacao => {
  const v = (s ?? "").toLowerCase();
  return v === "active" || v === "enabled" ? "ativa" : v === "paused" ? "pausada" : v ? "encerrada" : null;
};

// ───────────────────────────── Shopee
export function linhaShopee(a: AnuncioRow): Linha {
  const shop = String(a.shop_id ?? "");
  const inv = n(a.investimento), vendas = n(a.vendas), eq = nn(a.roas_equilibrio);
  return {
    chave: `shopee:${a.campaign_id}`, mkt: "shopee", loja: a.empresa ?? "Shopee", lojaCod: LOJA_POR_SHOP[shop],
    shopId: shop, campaignId: String(a.campaign_id), itemId: a.item_id != null ? String(a.item_id) : null, sku: a.sku_pai,
    nome: a.anuncio ?? String(a.campaign_id), foto: a.foto,
    inv, vendas, roas: nn(a.roas), meta: nn(a.meta), eq,
    // margem das vendas que o ADS trouxe menos o gasto (vendas ÷ empate − investido): a mesma conta da fila e
    // do filtro "No prejuízo". O cartão do topo usa a margem total dos produtos anunciados, que vem do banco.
    sobra: eq != null && eq > 0 ? vendas / eq - inv : null,
    orc: nn(a.orcamento_diario), situacao: sitShopee(a.status),
    impressoes: nn(a.impressoes), cliques: nn(a.cliques), cpc: nn(a.cpc), ctr: nn(a.ctr), pedidos: nn(a.pedidos),
  };
}

// ───────────────────────────── Mercado Livre
export interface CampanhaML {
  campaign_id: number; nome: string | null; status: string | null; acos_target: number | null; roas_target: number | null;
  budget: number | null; cliques: number | null; impressoes: number | null; gasto: number | null; cpc: number | null;
  vendas_total: number | null; acos: number | null; roas: number | null;
}
export interface ItemMeta {
  mkt: string; loja: string; campanha: string; anuncio: string | null; sku: string | null; nome: string | null; tom: string;
  meta: number | null; meta_minima: number | null; roas_7d: number | null; roas_equilibrio: number | null; mc_pct: number | null;
  gasto_7d: number | null; receita_7d: number | null; perda_7d: number | null; pedidos_7d: number | null;
  orcamento: number | null; status: string | null; sugestao: string | null; problemas: string[] | null;
}
export function linhaML(c: CampanhaML, m: ItemMeta | undefined): Linha {
  const inv = n(c.gasto), vendas = n(c.vendas_total);
  const eq = nn(m?.roas_equilibrio);
  return {
    chave: `ml:${c.campaign_id}`, mkt: "ml", loja: "ML Ottz", campaignId: String(c.campaign_id), sku: m?.sku?.split(",")[0]?.trim() || null,
    nome: c.nome ?? String(c.campaign_id), foto: null, inv, vendas, roas: nn(c.roas) ?? (inv > 0 ? vendas / inv : null),
    meta: nn(c.roas_target) ?? (c.acos_target ? 100 / Number(c.acos_target) : null), eq,
    // o ML não liga venda a anúncio: aqui é a margem das vendas que o ADS trouxe menos o gasto
    sobra: eq != null && eq > 0 ? vendas / eq - inv : null,
    orc: nn(c.budget), situacao: sitGenerica(c.status),
    impressoes: nn(c.impressoes), cliques: nn(c.cliques), cpc: nn(c.cpc),
    ctr: c.impressoes ? (n(c.cliques) / n(c.impressoes)) * 100 : null, pedidos: null,
  };
}

// ───────────────────────────── Amazon
export interface PainelAmz {
  total: { gasto: number; vendas: number; pedidos: number };
  dias: { data: string; gasto: number; vendas: number }[];
  campanhas: { campaign_id: string; nome: string | null; status: string | null; orcamento: number | null; gasto: number; vendas: number; pedidos: number;
    cliques: number; impressoes: number; roas: number | null; cpc: number | null; ctr: number | null }[];
  sem_gasto: { campaign_id: string; nome: string | null; status: string | null; orcamento: number | null }[];
}
export function linhasAmazon(p: PainelAmz | undefined, comSemGasto: boolean): Linha[] {
  if (!p) return [];
  const base = (c: { campaign_id: string; nome: string | null; status: string | null; orcamento: number | null }) => ({
    chave: `amazon:${c.campaign_id}`, mkt: "amazon" as const, loja: "Amazon ACZ", campaignId: c.campaign_id,
    nome: c.nome ?? c.campaign_id, foto: null, meta: null, eq: null, sobra: null, orc: nn(c.orcamento), situacao: sitGenerica(c.status),
  });
  const com = (p.campanhas ?? []).map((c): Linha => ({
    ...base(c), inv: n(c.gasto), vendas: n(c.vendas), roas: nn(c.roas), impressoes: nn(c.impressoes), cliques: nn(c.cliques),
    cpc: nn(c.cpc), ctr: nn(c.ctr), pedidos: nn(c.pedidos),
  }));
  const sem = comSemGasto ? (p.sem_gasto ?? []).map((c): Linha => ({
    ...base(c), inv: 0, vendas: 0, roas: null, impressoes: null, cliques: null, cpc: null, ctr: null, pedidos: null,
  })) : [];
  return [...com, ...sem];
}

// ───────────────────────────── fila "Pede decisão"
const brl = (v: number) => `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: v < 100 ? 2 : 0, maximumFractionDigits: v < 100 ? 2 : 0 })}`;
const um = (v: number) => v.toFixed(1).replace(".", ",");

/** Uma decisão por campanha a partir do que o banco já diagnosticou (ads_metas_situacao, 7 dias). */
export function decisaoDeMeta(m: ItemMeta): Decisao | null {
  if (m.tom !== "ruim" && m.tom !== "atencao") return null;
  const mkt: Mkt = m.mkt === "ml" ? "ml" : "shopee";
  const lojaCod = /bumi|svl/i.test(m.loja) ? "svl" : "ottz";
  const roas = nn(m.roas_7d), eq = nn(m.roas_equilibrio), meta = nn(m.meta), min = nn(m.meta_minima);
  const inv = n(m.gasto_7d), vendas = n(m.receita_7d), perda = Math.max(0, n(m.perda_7d));
  const linha: Linha = {
    chave: `${mkt}:${m.campanha}`, mkt, loja: m.loja, lojaCod: mkt === "shopee" ? lojaCod : undefined,
    shopId: mkt === "shopee" ? (lojaCod === "svl" ? "759046323" : "522186766") : undefined,
    campaignId: String(m.campanha), itemId: m.anuncio, sku: m.sku?.split(",")[0]?.trim() || null,
    nome: m.nome ?? String(m.campanha), foto: null, inv, vendas, roas, meta, eq,
    sobra: eq != null && eq > 0 ? vendas / eq - inv : null, orc: nn(m.orcamento),
    situacao: mkt === "shopee" ? sitShopee(m.status) : sitGenerica(m.status),
    impressoes: null, cliques: null, cpc: null, ctr: null, pedidos: nn(m.pedidos_7d), aceitaMeta: true,
  };
  const s = (m.sugestao ?? "").toLowerCase();
  const perdeu = perda > 0 ? ` Perdeu ${brl(perda)} em 7 dias.` : "";
  let texto: string; let acao: Decisao["acao"] = null;
  if (s.startsWith("subir a meta") && min != null) {
    texto = `Cada R$ 1 de ADS trouxe ${brl(roas ?? 0)} em vendas, e este produto só empata a partir de ${brl(eq ?? 0)}.${perdeu}`;
    acao = { tipo: "meta", para: min, rotulo: `Subir a meta para ${um(min)}` };
  } else if (s.includes("pausar")) {
    texto = `A meta já está acima do empate (${um(eq ?? 0)}), mas o retorno real ficou em ${um(roas ?? 0)}.${perdeu} Subir a meta não resolve: pausar ou rever preço e anúncio.`;
    acao = { tipo: "pausar", rotulo: "Pausar campanha" };
  } else if (s.includes("rever pre")) {
    texto = `Este produto não tem margem nem sem ADS: qualquer gasto aqui é prejuízo até o preço ou o custo mudar.${perdeu}`;
    acao = { tipo: "pausar", rotulo: "Pausar campanha" };
  } else if (s.includes("não entrega a meta") && roas != null && meta != null) {
    const alvo = Math.max(Math.floor(roas * 10) / 10, min ?? 0);
    texto = `Retorno de ${um(roas)}${eq != null ? ` para um empate de ${um(eq)}` : ""}, mas a plataforma não chega na meta de ${um(meta)}. Meta alta demais segura as vendas.`;
    acao = alvo > 0 && alvo < meta ? { tipo: "meta", para: alvo, rotulo: `Baixar a meta para ${um(alvo)}` } : null;
  } else {
    texto = m.sugestao ?? (m.problemas ?? []).join(" · ");
  }
  return { chave: linha.chave, linha, tom: m.tom === "ruim" ? "r" : "a", texto, perda, acao };
}

/** Amazon não entra no diagnóstico do banco: só o caso sem dúvida (gastou e não vendeu). */
export function decisoesAmazon(linhas: Linha[]): Decisao[] {
  return linhas.filter((l) => l.situacao === "ativa" && l.inv >= 15 && (l.pedidos ?? 0) === 0).map((l) => ({
    chave: l.chave, linha: l, tom: "r" as const, perda: l.inv,
    texto: `Gastou ${brl(l.inv)} e não vendeu nada no período.`,
    acao: { tipo: "pausar" as const, rotulo: "Pausar campanha" },
  }));
}

// ───────────────────────────── ações (prévia → confirmação → envio uma vez)
export interface Mudanca { meta?: number; orc?: number; situacao?: "ativa" | "pausada" }
export interface Retorno { ok: boolean; linhas: string[]; pendencias: string[] }

const rotCampo: Record<string, string> = { roas_target: "Meta de ROAS", budget: "Orçamento por dia", status: "Situação", orcamento: "Orçamento por dia", estado: "Situação" };
const rotValor = (campo: string, v: unknown) => {
  if (v == null) return "—";
  if (campo === "status" || campo === "estado") { const x = String(v).toLowerCase(); return x === "ongoing" || x === "enabled" ? "ligada" : x === "paused" ? "pausada" : String(v); }
  if (campo === "roas_target") return `${String(v).replace(".", ",")}x`;
  return Number(v) > 0 ? brl(Number(v)) : "sem limite";
};

/** Sem `confirmar` só confere no marketplace (nada muda). Com `confirmar`, envia uma vez. */
export async function executar(l: Linha, m: Mudanca, confirmar: boolean): Promise<Retorno> {
  if (l.mkt === "shopee") {
    if (!l.lojaCod) throw new Error("não sei de qual loja da Shopee é esta campanha");
    const r = await chamarShopeeAds({
      modulo: "editar", loja: l.lojaCod, campaign_id: l.campaignId,
      ...(m.meta != null ? { roas_target: String(m.meta) } : {}),
      ...(m.orc != null ? { budget: String(m.orc) } : {}),
      ...(m.situacao ? { status: m.situacao === "ativa" ? "ongoing" : "paused" } : {}),
      ...(confirmar ? { confirmar: "1" } : {}),
    });
    const trocas = (r.trocas ?? r.resultados ?? []) as { campo: string; de: unknown; para: unknown; ok?: boolean; mensagem?: string | null; erro?: string | null }[];
    const pend = [...((r.pendencias ?? []) as string[]), ...trocas.filter((t) => t.ok === false).map((t) => `${rotCampo[t.campo] ?? t.campo}: ${t.mensagem || t.erro || "a Shopee recusou"}`)];
    if (r.erro) pend.push(String(r.erro));
    return { ok: !!r.ok && !pend.length, pendencias: pend, linhas: trocas.map((t) => `${rotCampo[t.campo] ?? t.campo}: ${rotValor(t.campo, t.de)} → ${rotValor(t.campo, t.para)}`) };
  }
  if (l.mkt === "amazon") {
    const mudancas = [
      ...(m.orc != null ? [{ tipo: "campanha", id: l.campaignId, campo: "orcamento", para: m.orc }] : []),
      ...(m.situacao ? [{ tipo: "campanha", id: l.campaignId, campo: "estado", para: m.situacao === "ativa" ? "ENABLED" : "PAUSED" }] : []),
    ];
    if (!mudancas.length) return { ok: false, linhas: [], pendencias: ["na Amazon dá para mudar o orçamento e ligar ou pausar a campanha"] };
    const r = await chamarGestao({ acao: "editar", mudancas, ...(confirmar ? { confirmar: true } : {}) });
    const previa = (r.previa ?? []) as { campo: string; hoje: unknown; para: unknown }[];
    const linhas = (previa.length ? previa : mudancas.map((x) => ({ campo: x.campo, hoje: null, para: x.para })))
      .map((p) => `${rotCampo[p.campo] ?? p.campo}: ${rotValor(p.campo, p.hoje)} → ${rotValor(p.campo, p.para)}`);
    const pend = confirmar && !r.ok ? [`a Amazon recusou: ${JSON.stringify(r.resultados ?? r.erro ?? r).slice(0, 240)}`] : ((r.pendencias ?? []) as string[]);
    return { ok: confirmar ? !!r.ok : !pend.length, linhas, pendencias: pend };
  }
  throw new Error("o Mercado Livre não aceita alteração pelo sistema");
}

// ───────────────────────────── fotos da fila (a fila vem sem foto do banco)
export async function fotosDasLinhas(ls: Linha[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const itens = [...new Set(ls.filter((l) => l.mkt === "shopee" && l.itemId && !l.foto).map((l) => l.itemId as string))];
  const skus = [...new Set(ls.filter((l) => l.mkt !== "shopee" && l.sku && !l.foto).map((l) => l.sku as string))];
  if (itens.length) {
    const { data } = await supabaseExternal.from("shopee_anuncios").select("item_id,imagem_url").in("item_id", itens.slice(0, 200));
    for (const r of (data ?? []) as { item_id: number | string; imagem_url: string | null }[]) if (r.imagem_url) out[`item:${r.item_id}`] = r.imagem_url;
  }
  if (skus.length) {
    const { data } = await supabaseExternal.from("view_foto_produto").select("sku,foto").in("sku", skus.slice(0, 200));
    for (const r of (data ?? []) as { sku: string; foto: string | null }[]) if (r.foto) out[`sku:${r.sku}`] = r.foto;
  }
  return out;
}
export const fotoDe = (l: Linha, mapa: Record<string, string> | undefined) =>
  l.foto ?? (l.itemId ? mapa?.[`item:${l.itemId}`] : undefined) ?? (l.sku ? mapa?.[`sku:${l.sku}`] : undefined) ?? null;
