import { useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, RefreshCw, Repeat, Zap } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { usePerfil } from "@/hooks/usePerfil";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import {
  calcMc, chamarPromocoes, corMc, Foto, LOJAS, num, tetoRelampago, tituloMc, traduzirErroShopee, useTarifaShopee,
  type McBase, type Tarifa,
} from "@/components/promocoes/comum";
import {
  linhasDaPromo, mesmoPreco, precisaIgualar, type Desconto, type EmDesconto, type ItemApi, type LinhaDaPromo, type RegraRepeticao,
} from "@/components/promocoes/repeticao";

// ============================================================================
// Aba "Preço e promoção" do anúncio (12/out/2026, pedido do dono) — começa pela SHOPEE.
// Para o SKU aberto mostra, por loja, os anúncios dele (e as variações), o preço atual, a
// margem de contribuição nesse preço e:
//   - as promoções "Minha Promoção" (descontos da loja) em que o anúncio está, com o preço
//     promocional EDITÁVEL — mesma chamada da tela Promoções (`shopee-promocoes
//     ?modulo=atualizar-itens`, com `propagar=1`: se o desconto é de uma promoção diária, os
//     dias seguintes acompanham). Promoção de repetição diária aparece só com o DIA em
//     andamento (30/nov/2026): o preço vale para a repetição inteira, e a linha avisa — com
//     botão para igualar — quando algum dia programado ficou com outro preço ou sem o produto;
//   - a OFERTA RELÂMPAGO diária: o preço fica em `flashsale_programacao` e vale para as
//     próximas relâmpagos que o app cria (a de hoje, já criada na Shopee, não muda — a API
//     não deixa trocar o preço de item que já está numa relâmpago).
// A MC usa a mesma regra da tela Promoções (`promo_mc_base` + tabela de comissão vigente).
// Nada aqui muda o preço CHEIO do anúncio: isso é no envio do anúncio.
// ============================================================================

interface Linha {
  item_id: number; model_id: number; sku: string; anuncio: string; opcao: string; status: string | null; imagem: string | null;
  preco: number; cheio: number; estoque: number | null;
}
interface Programada { id: string; item_id: number; model_id: number; preco_promo: number; ativo: boolean }

const brl = (v: number) => formatBRL(v);
const paraNumero = (s: string) => Number(String(s).replace(/\./g, "").replace(",", "."));
const dia = (seg: number) => new Date(seg * 1000).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const diaCurto = (seg: number) => new Date(seg * 1000).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
const agoraSeg = () => Math.floor(Date.now() / 1000);
const COLS_ANUNCIO = "item_id, nome, status, sku_pai, tem_variacao, preco_min, preco_max, estoque_total, imagem_url";

// ---------------------------------------------------------------------------- promoções do anúncio (13/nov/2026)
// Antes: a cada abertura (e a cada preço salvo) a tela lia a lista de descontos e o DETALHE de até 15
// descontos inteiros, um atrás do outro — ~17 chamadas à Shopee para achar um anúncio. Agora pergunta à
// Shopee em quais promoções ESTE anúncio está (get_item_promotion, 1 chamada) e lê só o detalhe dessas
// (normalmente 1; promoção diária = até 4), em paralelo. Lista, promoções do item e detalhe ficam
// guardados por loja (valem para o próximo pedido/SKU aberto). Se a resposta da Shopee não casar com a
// lista de descontos, cai na varredura antiga — só que em paralelo e com o que já está guardado.
interface PromoDoItem { promotion_id?: number; promotion_type?: string; promotion_staging?: string }
const GUARDA = 10 * 60_000;
const chaveLista = (shopId: number, st: string) => ["promo-shopee", "lista", shopId, st];
const chavePromosItem = (shopId: number) => ["promo-shopee", "item-promo", shopId];
const chaveDetalhe = (shopId: number, id?: number) => (id == null ? ["promo-shopee", "detalhe-cru", shopId] : ["promo-shopee", "detalhe-cru", shopId, id]);
const textoErro = (e: any) => (typeof e === "string" ? e : `${e?.error ?? ""} ${e?.message ?? ""}`.trim() || "erro da Shopee");

function lerLista(qc: QueryClient, shopId: number, st: "ongoing" | "upcoming"): Promise<Desconto[]> {
  return qc.fetchQuery({
    queryKey: chaveLista(shopId, st), staleTime: GUARDA,
    queryFn: async () => {
      const r = await chamarPromocoes(`modulo=list&shop_id=${shopId}&status=${st}`);
      if (r.erro) throw new Error(textoErro(r.erro));
      return (r.descontos ?? []) as Desconto[];
    },
  });
}
function lerPromosDosItens(qc: QueryClient, shopId: number, ids: number[]): Promise<PromoDoItem[]> {
  const lista = [...ids].sort((a, z) => a - z).slice(0, 50);
  return qc.fetchQuery({
    queryKey: [...chavePromosItem(shopId), lista.join(",")], staleTime: GUARDA,
    queryFn: async () => {
      const r = await chamarPromocoes(`modulo=item-promo&shop_id=${shopId}&item_ids=${lista.join(",")}`);
      if (r.erro) throw new Error(textoErro(r.erro));
      const vivas: PromoDoItem[] = [];
      for (const it of (r.response?.success_list ?? []) as { promotion?: PromoDoItem[] }[]) {
        for (const pr of it.promotion ?? []) if (pr.promotion_staging === "ongoing" || pr.promotion_staging === "upcoming") vivas.push(pr);
      }
      return vivas;
    },
  });
}
function lerItensDoDesconto(qc: QueryClient, shopId: number, discountId: number): Promise<ItemApi[]> {
  return qc.fetchQuery({
    queryKey: chaveDetalhe(shopId, discountId), staleTime: GUARDA,
    queryFn: async () => {
      const r = await chamarPromocoes(`modulo=detalhe&shop_id=${shopId}&discount_id=${discountId}`);
      if (r.erro) throw new Error(textoErro(r.erro));
      return (r.itens ?? []) as ItemApi[];
    },
  });
}
/** Repetições diárias da loja: a regra, os produtos/preços de onde saem os dias novos e os descontos dela. */
const chaveRepeticao = (shopId: number) => ["promo-shopee", "repeticao-loja", shopId];
function lerRepeticoes(qc: QueryClient, shopId: number): Promise<RegraRepeticao[]> {
  return qc.fetchQuery({
    queryKey: chaveRepeticao(shopId), staleTime: GUARDA,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("promo_recorrente").select("id, nome, ativo, itens, origem_discount_id").eq("shop_id", shopId);
      if (error) throw error;
      const regras = (data ?? []) as any[];
      if (!regras.length) return [];
      const desde = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      const c = await supabaseExternal.from("promo_recorrente_criadas").select("recorrente_id, discount_id")
        .in("recorrente_id", regras.map((r) => r.id)).gte("dia", desde).not("discount_id", "is", null);
      if (c.error) throw c.error;
      return regras.map((r) => ({
        id: Number(r.id), nome: String(r.nome ?? ""), ativo: !!r.ativo, itens: (Array.isArray(r.itens) ? r.itens : []) as ItemApi[],
        descontos: [r.origem_discount_id, ...((c.data ?? []) as any[]).filter((x) => x.recorrente_id === r.id).map((x) => x.discount_id)].filter(Boolean).map(Number),
      }));
    },
  });
}
interface Achados {
  achados: EmDesconto[]; lidos: number; total: number; erro: string | null; varredura: boolean;
  descontos: Desconto[]; lidosIds: number[]; regras: RegraRepeticao[]; erroRepeticao: string | null;
}
export async function acharDescontos(qc: QueryClient, shopId: number, ids: number[]): Promise<Achados> {
  const [on, up, promos, rep] = await Promise.allSettled([
    lerLista(qc, shopId, "ongoing"), lerLista(qc, shopId, "upcoming"), lerPromosDosItens(qc, shopId, ids), lerRepeticoes(qc, shopId),
  ]);
  const regras = rep.status === "fulfilled" ? rep.value : [];
  const erroRepeticao = rep.status === "fulfilled" ? null : (rep.reason as Error).message;
  let erro: string | null = null;
  const descontos: Desconto[] = [];
  if (on.status === "fulfilled") descontos.push(...on.value.map((d) => ({ ...d, status: "ongoing" }))); else erro = (on.reason as Error).message;
  if (up.status === "fulfilled") descontos.push(...up.value.map((d) => ({ ...d, status: "upcoming" }))); else erro = (up.reason as Error).message;
  let alvoDesc: Desconto[]; let varredura = false;
  if (promos.status === "fulfilled") {
    const idsPromo = new Set(promos.value.map((p) => Number(p.promotion_id)));
    alvoDesc = descontos.filter((d) => idsPromo.has(Number(d.discount_id)));
    // o anúncio está em promoção que não é relâmpago e nenhuma casou com a lista de descontos: confere pelo caminho antigo
    const idsDesc = new Set(descontos.map((d) => Number(d.discount_id)));
    const semPar = promos.value.some((p) => !idsDesc.has(Number(p.promotion_id)) && !/flash/i.test(String(p.promotion_type ?? "")));
    if (!alvoDesc.length && semPar) { alvoDesc = descontos.slice(0, 15); varredura = true; }
  } else { alvoDesc = descontos.slice(0, 15); varredura = true; }
  // anúncio num dia da repetição: lê também os outros dias dela, para dizer com certeza onde ele falta
  if (!varredura) {
    const naRepeticao = new Set(regras.filter((r) => alvoDesc.some((d) => r.descontos.includes(Number(d.discount_id)))).flatMap((r) => r.descontos));
    const jaAlvo = new Set(alvoDesc.map((d) => d.discount_id));
    alvoDesc = [...alvoDesc, ...descontos.filter((d) => naRepeticao.has(Number(d.discount_id)) && !jaAlvo.has(d.discount_id))];
  }
  const alvo = new Set(ids);
  const achados: EmDesconto[] = []; const lidosIds: number[] = []; let lidos = 0;
  for (let i = 0; i < alvoDesc.length; i += 4) {
    const lote = alvoDesc.slice(i, i + 4);
    const rs = await Promise.allSettled(lote.map((d) => lerItensDoDesconto(qc, shopId, d.discount_id)));
    rs.forEach((r, k) => {
      if (r.status !== "fulfilled") { erro = (r.reason as Error).message; return; }
      lidos++; lidosIds.push(Number(lote[k].discount_id));
      for (const it of r.value) if (alvo.has(Number(it.item_id))) achados.push({ desconto: lote[k], item: it });
    });
  }
  return { achados, lidos, total: varredura ? descontos.length : lidos, erro, varredura, descontos, lidosIds, regras, erroRepeticao };
}

export function PrecoPromocao({ sku, empresa, soDaEmpresa, semRodape, focoNoSku }: { sku: string; empresa: string; soDaEmpresa?: boolean; semRodape?: boolean; focoNoSku?: boolean }) {
  // a loja da tela vem primeiro; a outra aparece logo abaixo (soDaEmpresa = só a loja da empresa — Pedidos Integrados)
  const daEmpresa = empresa === "svl" ? 759046323 : 522186766;
  const lojas = [...LOJAS].sort((a, z) => Number(z.shop_id === daEmpresa) - Number(a.shop_id === daEmpresa)).filter((l) => !soDaEmpresa || l.shop_id === daEmpresa);
  return (
    <div className="space-y-4">
      {lojas.map((l) => <Loja key={l.shop_id} sku={sku} shopId={l.shop_id} nome={l.nome} focoNoSku={focoNoSku} />)}
      {!semRodape && (
        <p className="text-[11px] text-muted-foreground">
          Mercado Livre, Amazon e TikTok entram depois — por enquanto as promoções deles continuam nas telas próprias.
        </p>
      )}
    </div>
  );
}

function Loja({ sku, shopId, nome, focoNoSku }: { sku: string; shopId: number; nome: string; focoNoSku?: boolean }) {
  const qc = useQueryClient();
  const [todasVariacoes, setTodasVariacoes] = useState(false);
  const tarifa = useTarifaShopee().data;
  const quem = usePerfil().perfil?.nome ?? null;
  const chave = ["ia-anuncio", "preco-promo", sku, shopId];

  // 1) anúncios e variações deste SKU no espelho e base de MC (a programação da relâmpago é a consulta 3)
  const baseQ = useQuery({
    queryKey: chave,
    queryFn: async () => {
      const [a, v] = await Promise.all([
        supabaseExternal.from("shopee_anuncios").select(COLS_ANUNCIO).eq("shop_id", shopId).eq("sku_pai", sku).in("status", ["NORMAL", "UNLIST"]),
        supabaseExternal.from("shopee_anuncios_variacao").select("item_id, model_id, sku, nome_variacao, preco, preco_original, estoque").eq("shop_id", shopId).eq("sku", sku),
      ]);
      if (a.error) throw a.error;
      const doSku = (a.data ?? []) as any[];
      const idsDoSku = new Set(doSku.map((x) => Number(x.item_id)));
      const soVariacao = ((v.data ?? []) as any[]).filter((x) => !idsDoSku.has(Number(x.item_id)));
      const idsFora = [...new Set(soVariacao.map((x) => Number(x.item_id)))];
      const [pais, todas] = await Promise.all([
        idsFora.length ? supabaseExternal.from("shopee_anuncios").select(COLS_ANUNCIO).eq("shop_id", shopId).in("item_id", idsFora).in("status", ["NORMAL", "UNLIST"]) : Promise.resolve({ data: [] as any[] }),
        // anúncio cujo SKU principal é este produto: entram TODAS as variações dele
        idsDoSku.size ? supabaseExternal.from("shopee_anuncios_variacao").select("item_id, model_id, sku, nome_variacao, preco, preco_original, estoque").eq("shop_id", shopId).in("item_id", [...idsDoSku]) : Promise.resolve({ data: [] as any[] }),
      ]);
      const anuncios = new Map<number, any>([...doSku, ...((pais.data ?? []) as any[])].map((x) => [Number(x.item_id), x]));
      const linhas: Linha[] = [];
      const deVariacao = (x: any): Linha | null => {
        const an = anuncios.get(Number(x.item_id));
        if (!an) return null;
        return {
          item_id: Number(x.item_id), model_id: Number(x.model_id), sku: String(x.sku ?? ""), anuncio: an.nome ?? "", opcao: String(x.nome_variacao ?? ""),
          status: an.status, imagem: an.imagem_url, preco: num(x.preco), cheio: num(x.preco_original) || num(x.preco), estoque: x.estoque == null ? null : num(x.estoque),
        };
      };
      for (const an of doSku) {
        const vs = ((todas.data ?? []) as any[]).filter((x) => Number(x.item_id) === Number(an.item_id));
        if (vs.length) { for (const x of vs) { const l = deVariacao(x); if (l) linhas.push(l); } continue; }
        linhas.push({
          item_id: Number(an.item_id), model_id: 0, sku, anuncio: an.nome ?? "", opcao: "", status: an.status, imagem: an.imagem_url,
          preco: num(an.preco_min), cheio: num(an.preco_max) || num(an.preco_min), estoque: an.estoque_total == null ? null : num(an.estoque_total),
        });
      }
      for (const x of soVariacao) { const l = deVariacao(x); if (l) linhas.push(l); }
      linhas.sort((p, q) => p.item_id - q.item_id || p.preco - q.preco);

      const skus = [...new Set(linhas.map((l) => l.sku).filter(Boolean))];
      const ids = [...new Set(linhas.map((l) => l.item_id))];
      const [mc, nomes] = await Promise.all([
        skus.length ? supabaseExternal.rpc("promo_mc_base", { p_shop_id: shopId, p_skus: skus }) : Promise.resolve({ data: [] }),
        skus.length ? supabaseExternal.from("produtos").select("sku, nome").in("sku", skus) : Promise.resolve({ data: [] }),
      ]);
      return {
        linhas, ids,
        bases: new Map(((mc.data ?? []) as McBase[]).map((b) => [b.sku, b])),
        nomes: new Map(((nomes.data ?? []) as { sku: string; nome: string | null }[]).map((p) => [p.sku, p.nome ?? ""])),
      };
    },
  });
  // Aberto a partir de um pedido: só a variação vendida (as outras do anúncio ficam a um clique).
  const todas = baseQ.data?.linhas ?? [];
  const doSku = todas.filter((l) => l.sku === sku);
  const filtra = !!focoNoSku && !todasVariacoes && doSku.length > 0 && doSku.length < todas.length;
  const visiveis = filtra ? doSku : todas;
  const ids = [...new Set(visiveis.map((l) => l.item_id))];
  const chaveDesc = [...chave, "descontos", ids.join(",")];
  const chaveProg = [...chave, "relampago", ids.join(",")];

  // 2) em quais descontos da loja (em andamento e programados) estes anúncios estão — lido ao vivo na Shopee
  const descQ = useQuery({
    queryKey: chaveDesc,
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
    placeholderData: undefined, // trocar de variação/anúncio não pode mostrar a promoção do anterior
    queryFn: () => acharDescontos(qc, shopId, ids),
  });

  // 3) programação da relâmpago diária destes anúncios (só banco; salvar relê só isto)
  const progQ = useQuery({
    queryKey: chaveProg,
    enabled: ids.length > 0,
    placeholderData: undefined,
    queryFn: async () => {
      const [prog, cfg] = await Promise.all([
        supabaseExternal.from("flashsale_programacao").select("id, item_id, model_id, preco_promo, ativo").eq("shop_id", shopId).in("item_id", ids),
        supabaseExternal.from("flashsale_config").select("automacao_ativa").eq("shop_id", shopId).maybeSingle(),
      ]);
      if (prog.error) throw prog.error;
      return {
        programadas: ((prog.data ?? []) as any[]).map((p) => ({ id: String(p.id), item_id: Number(p.item_id), model_id: Number(p.model_id), preco_promo: num(p.preco_promo), ativo: !!p.ativo })) as Programada[],
        automacao: !!(cfg.data as any)?.automacao_ativa,
      };
    },
  });

  if (baseQ.isLoading) return <Card><CardContent className="p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Shopee · {nome}…</CardContent></Card>;
  if (baseQ.isError) return <Card><CardContent className="p-4 text-sm text-destructive">Shopee · {nome}: {(baseQ.error as Error).message}</CardContent></Card>;
  const d = baseQ.data!;
  // "Atualizar": esquece o que estava guardado da Shopee para esta loja e lê tudo de novo
  const recarregar = () => {
    qc.removeQueries({ queryKey: chavePromosItem(shopId) });
    qc.removeQueries({ queryKey: chaveDetalhe(shopId) });
    qc.removeQueries({ queryKey: chaveRepeticao(shopId) });
    for (const st of ["ongoing", "upcoming"]) void qc.invalidateQueries({ queryKey: chaveLista(shopId, st), refetchType: "none" });
    void qc.invalidateQueries({ queryKey: chave });
  };
  // Preço da promoção trocado: corrige o que está guardado em vez de ler a Shopee inteira de novo
  const descontoMudou = (discountId: number, item: ItemApi, propagou: boolean) => {
    const troca = (it: ItemApi) => (Number(it.item_id) === Number(item.item_id) ? item : it);
    qc.setQueryData<ItemApi[]>(chaveDetalhe(shopId, discountId), (v) => v?.map(troca));
    qc.setQueryData<Achados>(chaveDesc, (v) => v && { ...v, achados: v.achados.map((a) => (a.desconto.discount_id === discountId ? { ...a, item: troca(a.item) } : a)) });
    void qc.invalidateQueries({ queryKey: ["promo-shopee", "detalhe", shopId, discountId], refetchType: "none" });
    if (propagou) {
      // promoção de repetição: a lista dela e os próximos dias podem ter mudado — relê isso
      void qc.invalidateQueries({ queryKey: chaveRepeticao(shopId), refetchType: "none" });
      void qc.invalidateQueries({ queryKey: chavePromosItem(shopId), refetchType: "none" });
      void qc.invalidateQueries({ queryKey: ["promo-shopee", "recorrentes", shopId], refetchType: "none" });
      void qc.invalidateQueries({ queryKey: chaveDetalhe(shopId), refetchType: "none", predicate: (q) => q.queryKey[3] !== discountId });
      void descQ.refetch();
    }
  };
  const relampagoMudou = () => {
    void qc.invalidateQueries({ queryKey: chaveProg });
    void qc.invalidateQueries({ queryKey: ["flashsale", "prog-loja", shopId], refetchType: "none" });
  };
  const programadas = progQ.data?.programadas ?? [];

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">Shopee · {nome}</h2>
          <span className="text-xs text-muted-foreground">{d.linhas.length ? `${ids.length} anúncio(s)` : "sem anúncio deste SKU nesta loja"}</span>
          <div className="flex-1" />
          {descQ.isFetching && <span className="text-[11px] text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin inline mr-1" />lendo as promoções na Shopee…</span>}
          {d.linhas.length > 0 && (
            <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" disabled={descQ.isFetching} onClick={recarregar}>
              <RefreshCw className="h-3.5 w-3.5" />Atualizar
            </Button>
          )}
        </div>
        {descQ.data?.erro && <p className="text-xs text-destructive">Promoções: {descQ.data.erro}</p>}
        {descQ.isError && <p className="text-xs text-destructive">Promoções: {(descQ.error as Error).message}</p>}
        {descQ.data?.erroRepeticao && (
          <p className="text-[11px] text-amber-600">Não consegui ler a repetição diária ({descQ.data.erroRepeticao}); por isso os dias aparecem separados.</p>
        )}
        {descQ.data?.varredura && descQ.data.total > descQ.data.lidos && (
          <p className="text-[11px] text-amber-600">A loja tem {descQ.data.total} descontos abertos; li os {descQ.data.lidos} primeiros.</p>
        )}

        {visiveis.map((l) => (
          <LinhaPreco key={`${l.item_id}-${l.model_id}`} l={l} shopId={shopId} base={d.bases.get(l.sku)} tarifa={tarifa} nomeSku={d.nomes.get(l.sku) ?? ""}
            promos={descQ.data ? linhasDaPromo({ ...descQ.data, itemId: l.item_id, modelId: l.model_id, agora: agoraSeg() }) : []} lendo={descQ.isLoading} relendo={descQ.isFetching}
            programada={programadas.find((p) => p.item_id === l.item_id && p.model_id === l.model_id) ?? null} automacao={!!progQ.data?.automacao}
            quem={quem} onDescontoMudou={descontoMudou} onRelampagoMudou={relampagoMudou} />
        ))}
        {focoNoSku && doSku.length > 0 && doSku.length < todas.length && (
          <button type="button" className="text-[11.5px] text-primary hover:underline" onClick={() => setTodasVariacoes((v) => !v)}>
            {todasVariacoes ? "Mostrar só a variação deste pedido" : `Mostrar também as outras ${todas.length - doSku.length} variações/anúncios deste produto`}
          </button>
        )}
      </CardContent>
    </Card>
  );
}

function SeloMc({ base, preco, tarifa }: { base: McBase | undefined; preco: number; tarifa: Tarifa[] | undefined }) {
  const mc = calcMc(base, preco, tarifa);
  if (!mc) return <span className="text-[11px] text-muted-foreground" title={tituloMc(base, mc)}>MC —</span>;
  return (
    <span className="text-[11.5px] font-medium tabular-nums" style={{ color: corMc(mc.pct) }} title={tituloMc(base, mc)}>
      MC {brl(mc.mc)} · {(mc.pct * 100).toFixed(1).replace(".", ",")}%
    </span>
  );
}

function LinhaPreco({ l, shopId, base, tarifa, nomeSku, promos, lendo, relendo, programada, automacao, quem, onDescontoMudou, onRelampagoMudou }: {
  l: Linha; shopId: number; base: McBase | undefined; tarifa: Tarifa[] | undefined; nomeSku: string; promos: LinhaDaPromo[]; lendo: boolean; relendo: boolean;
  programada: Programada | null; automacao: boolean; quem: string | null;
  onDescontoMudou: (discountId: number, item: ItemApi, propagou: boolean) => void; onRelampagoMudou: () => void;
}) {
  const teto = tetoRelampago(l.preco, base?.menor_preco_7d);
  return (
    <div className="rounded-lg border p-3 space-y-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <Foto url={l.imagem} size={40} />
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="truncate text-sm font-medium" title={l.anuncio}>{l.anuncio || `Anúncio ${l.item_id}`}</div>
          <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-1.5">
            <span className="font-mono">{l.sku}</span>
            {l.model_id > 0 && <span className="truncate max-w-[280px]" title={nomeSku}>· {nomeSku || `variação ${l.opcao}`}</span>}
            {l.status === "UNLIST" && <Badge variant="outline" className="text-[9.5px] py-0 px-1">fora do ar</Badge>}
            <a className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline" target="_blank" rel="noreferrer"
              href={`https://shopee.com.br/product/${shopId}/${l.item_id}`}>ver<ExternalLink className="h-3 w-3" /></a>
          </div>
        </div>
        <div className="text-right">
          <div className="text-sm font-semibold tabular-nums">{brl(l.preco)}</div>
          {l.cheio > l.preco + 0.005 && <div className="text-[11px] text-muted-foreground line-through tabular-nums">{brl(l.cheio)}</div>}
        </div>
        <div className="w-[150px] text-right"><SeloMc base={base} preco={l.preco} tarifa={tarifa} /><div className="text-[10.5px] text-muted-foreground">no preço de hoje</div></div>
        <div className="w-[70px] text-right text-xs text-muted-foreground">{l.estoque != null ? `${l.estoque} un.` : "—"}</div>
      </div>

      {/* Minha Promoção (descontos da loja) */}
      {lendo && <div className="text-[11px] text-muted-foreground pl-[52px]">procurando as promoções deste anúncio…</div>}
      {!lendo && promos.length === 0 && <div className="text-[11px] text-muted-foreground pl-[52px]">Fora das promoções da loja (em andamento ou programadas).</div>}
      {promos.map((p) => (
        <EditarDesconto key={p.x.desconto.discount_id} p={p} relendo={relendo} l={l} shopId={shopId} base={base} tarifa={tarifa} onMudou={onDescontoMudou} />
      ))}

      {/* Oferta relâmpago diária */}
      <EditarRelampago l={l} shopId={shopId} base={base} tarifa={tarifa} programada={programada} automacao={automacao} teto={teto} quem={quem} onMudou={onRelampagoMudou} />
    </div>
  );
}

function EditarDesconto({ p, relendo, l, shopId, base, tarifa, onMudou }: {
  p: LinhaDaPromo; relendo: boolean; l: Linha; shopId: number; base: McBase | undefined; tarifa: Tarifa[] | undefined;
  onMudou: (discountId: number, item: ItemApi, propagou: boolean) => void;
}) {
  const { x, repeticao: rep } = p;
  const modelo = l.model_id > 0 ? (x.item.model_list ?? []).find((m) => Number(m.model_id) === l.model_id) : null;
  const atual = l.model_id > 0 ? num(modelo?.model_promotion_price) : num(x.item.item_promotion_price);
  const cheio = l.model_id > 0 ? num(modelo?.model_original_price) || l.cheio : num(x.item.item_original_price) || l.cheio;
  const [txt, setTxt] = useState("");
  const [salvando, setSalvando] = useState(false);
  // variação que não está neste desconto: nada a editar
  if (l.model_id > 0 && !modelo) return null;
  const novo = txt.trim() ? paraNumero(txt) : atual;
  const mudou = txt.trim() !== "" && Math.abs(novo - atual) > 0.004;
  const invalido = mudou && (!(novo > 0) || novo >= cheio);

  const andamento = x.desconto.start_time <= agoraSeg();
  const diasProgramados = rep?.seguintes.length
    ? `${rep.seguintes.length} dia(s) já programado(s), até ${diaCurto(rep.seguintes[rep.seguintes.length - 1].start_time)}` : "";

  async function aplicar() {
    const mcNova = calcMc(base, novo, tarifa);
    if (!window.confirm(`Mudar na Shopee o preço desta promoção?\n\n${x.desconto.discount_name}\n${l.sku}: ${brl(atual)} → ${brl(novo)}${mcNova ? `\nMC estimada ${brl(mcNova.mc)} (${(mcNova.pct * 100).toFixed(1).replace(".", ",")}%)` : ""}${rep ? `\n\nPromoção de repetição "${rep.regra.nome}": o preço vale para ${andamento ? "hoje" : diaCurto(x.desconto.start_time)}${diasProgramados ? `, para os ${diasProgramados}` : ""}${rep.regra.ativo ? " e para os próximos que a repetição criar." : ". A repetição está pausada e não cria dias novos."}` : ""}`)) return;
    setSalvando(true);
    try {
      const lim = num(x.item.purchase_limit);
      // o anúncio vai inteiro (todas as variações do desconto); só a alterada muda de preço
      const item = (x.item.model_list ?? []).length
        ? { item_id: x.item.item_id, purchase_limit: lim, model_list: (x.item.model_list ?? []).map((m) => ({ model_id: m.model_id, model_promotion_price: Number(m.model_id) === l.model_id ? novo : num(m.model_promotion_price) })) }
        : { item_id: x.item.item_id, purchase_limit: lim, item_promotion_price: novo };
      const r = await chamarPromocoes(`modulo=atualizar-itens&shop_id=${shopId}&discount_id=${x.desconto.discount_id}&confirmar=1&propagar=1`, { item_list: [item] });
      const recusas = ((r.response?.error_list ?? []) as { model_id?: number; fail_message?: string; fail_error?: string }[]);
      const erroGeral = r.erro ? (typeof r.erro === "string" ? r.erro : `${r.erro.error ?? ""} ${r.erro.message ?? ""}`.trim()) : "";
      if (erroGeral || recusas.length) {
        toast.error("A Shopee não aceitou", { description: traduzirErroShopee(erroGeral || recusas.map((e) => e.fail_message ?? e.fail_error ?? "").join(" · ")), duration: 15000 });
      } else {
        const dias = (r.propagacao?.dias ?? []) as DiaPropagado[];
        const recusados = dias.filter((z) => z.falhas?.length);
        if (r.propagacao?.erro || recusados.length) {
          toast.warning(`Preço trocado para ${brl(novo)}, mas a repetição não acompanhou em todos os dias`, { description: r.propagacao?.erro ?? textoRecusas(recusados), duration: 15000 });
        } else {
          toast.success(`Promoção atualizada: ${brl(novo)}`, { description: dias.length ? `Também nos ${dias.length} próximos dia(s) da repetição.` : undefined });
        }
        setTxt("");
        const itemNovo: ItemApi = (x.item.model_list ?? []).length
          ? { ...x.item, model_list: (x.item.model_list ?? []).map((m) => (Number(m.model_id) === l.model_id ? { ...m, model_promotion_price: novo } : m)) }
          : { ...x.item, item_promotion_price: novo };
        onMudou(x.desconto.discount_id, itemNovo, !!rep || !!r.propagacao);
      }
    } catch (e) { toast.error("Não consegui atualizar a promoção", { description: (e as Error).message, duration: 12000 }); }
    finally { setSalvando(false); }
  }

  // Leva o preço desta linha para os dias programados que ficaram de fora e para a lista da repetição.
  // A 1ª chamada vai com propagar=1 (é ela que atualiza a lista e os demais dias); as outras cobrem o
  // que sobrar. Só esta variação vai no pedido, para não mexer no preço das outras.
  async function igualar() {
    if (!rep) return;
    const listaFora = rep.precoNaLista == null || !mesmoPreco(rep.precoNaLista, atual);
    const texto = [
      ...rep.fora.map((f) => `${diaCurto(f.desconto.start_time)}: ${f.tipo === "falta" ? "entra por" : `${brl(f.preco ?? 0)} →`} ${brl(atual)}`),
      ...(listaFora ? [`Dias que a repetição ainda vai criar: ${rep.precoNaLista == null ? "entra por" : `${brl(rep.precoNaLista)} →`} ${brl(atual)}`] : []),
    ].join("\n");
    if (!window.confirm(`Mudar na Shopee a repetição "${rep.regra.nome}"?\n\n${l.sku}\n${texto}`)) return;
    setSalvando(true);
    const erros: string[] = [];
    try {
      const lim = num(x.item.purchase_limit);
      const item = l.model_id > 0
        ? { item_id: x.item.item_id, purchase_limit: lim, model_list: [{ model_id: l.model_id, model_promotion_price: atual }] }
        : { item_id: x.item.item_id, purchase_limit: lim, item_promotion_price: atual };
      // nenhum dia fora, só a lista desatualizada: regrava o mesmo preço no dia da linha para a lista acompanhar
      const passos: { id: number; dia: string; tipo: "preco" | "falta" }[] = rep.fora.length
        ? rep.fora.map((f) => ({ id: f.desconto.discount_id, dia: diaCurto(f.desconto.start_time), tipo: f.tipo }))
        : [{ id: x.desconto.discount_id, dia: diaCurto(x.desconto.start_time), tipo: "preco" }];
      let levou: { novos?: number; alterados?: number } | null = null;
      for (const [i, f] of passos.entries()) {
        if (num(f.tipo === "falta" ? levou?.novos : levou?.alterados) > 0) continue; // a 1ª chamada já levou a este dia
        const r = await chamarPromocoes(`modulo=${f.tipo === "falta" ? "add-itens" : "atualizar-itens"}&shop_id=${shopId}&discount_id=${f.id}&confirmar=1${i === 0 ? "&propagar=1" : ""}`, { item_list: [item] });
        const recusas = ((r.response?.error_list ?? []) as { fail_message?: string; fail_error?: string }[]).map((e) => e.fail_message ?? e.fail_error ?? "recusado");
        const motivo = r.erro ? textoErro(r.erro) : recusas.join(" · ");
        if (motivo) erros.push(`${f.dia}: ${traduzirErroShopee(motivo)}`);
        if (i === 0) {
          levou = r.propagacao ?? null;
          if (r.propagacao?.erro) erros.push(String(r.propagacao.erro));
        }
      }
    } catch (e) { erros.push((e as Error).message); }
    finally { setSalvando(false); }
    if (erros.length) toast.warning("A repetição não ficou igual em todos os dias", { description: erros.join("\n"), duration: 15000 });
    else toast.success("Repetição atualizada", { description: "Relendo os dias na Shopee para conferir." });
    onMudou(x.desconto.discount_id, x.item, true);
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pl-[52px]">
      <Badge variant="secondary" className="text-[10px] py-0 px-1.5">{andamento ? "em andamento" : "programada"}</Badge>
      <div className="min-w-0 flex-1 basis-[200px]">
        <div className="truncate text-xs font-medium" title={x.desconto.discount_name}>{x.desconto.discount_name}</div>
        <div className="text-[10.5px] text-muted-foreground">{dia(x.desconto.start_time)} → {dia(x.desconto.end_time)} · {andamento ? "hoje" : "preço"} {brl(atual)}</div>
        {rep && <AvisoRepeticao p={p} modelId={l.model_id} atual={atual} andamento={andamento} diasProgramados={diasProgramados} salvando={salvando} relendo={relendo} onIgualar={() => void igualar()} />}
      </div>
      <Input className="h-8 w-[110px] text-right tabular-nums" inputMode="decimal" placeholder={atual.toFixed(2).replace(".", ",")} value={txt} disabled={salvando}
        onChange={(e) => setTxt(e.target.value)} />
      <div className="w-[150px] text-right"><SeloMc base={base} preco={novo} tarifa={tarifa} /></div>
      <Button size="sm" className="h-8" disabled={!mudou || invalido || salvando} onClick={() => void aplicar()}
        title={invalido ? `O preço da promoção precisa ser menor que o preço cheio (${brl(cheio)})` : undefined}>
        {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : "Aplicar"}
      </Button>
    </div>
  );
}

interface DiaPropagado { dia: string; falhas?: { motivo?: string }[] }
const textoRecusas = (dias: DiaPropagado[]) =>
  dias.map((z) => `${z.dia.split("-").reverse().slice(0, 2).join("/")}: ${traduzirErroShopee([...new Set((z.falhas ?? []).map((f) => f.motivo ?? ""))].join(" · "))}`).join("\n");

/** Uma linha sobre a repetição: segue igual nos dias programados, ou o que está fora (com o botão para igualar). */
function AvisoRepeticao({ p, modelId, atual, andamento, diasProgramados, salvando, relendo, onIgualar }: {
  p: LinhaDaPromo; modelId: number; atual: number; andamento: boolean; diasProgramados: string; salvando: boolean; relendo: boolean; onIgualar: () => void;
}) {
  const rep = p.repeticao!;
  // enquanto relê, o que está guardado pode ser de antes da troca: não acusa diferença nem oferece igualar
  if (relendo) {
    return <div className="text-[10.5px] text-muted-foreground flex items-center gap-1"><Repeat className="h-3 w-3 shrink-0" />Repete todo dia · conferindo os próximos dias…</div>;
  }
  const pausada = rep.regra.ativo ? "" : " · repetição pausada";
  const naoConferi = rep.naoLidos ? `não consegui conferir ${rep.naoLidos} dia(s)` : "";
  if (!precisaIgualar(p, modelId)) {
    return (
      <div className="text-[10.5px] text-muted-foreground flex items-center gap-1">
        <Repeat className="h-3 w-3 shrink-0" />
        <span>
          Repete todo dia{diasProgramados ? ` · ${diasProgramados}${naoConferi ? "" : ", no mesmo preço"}` : ""}{pausada}
          {naoConferi && <span className="text-amber-600"> · {naoConferi}</span>}
        </span>
      </div>
    );
  }
  const precos = rep.fora.filter((f) => f.tipo === "preco").map((f) => `${diaCurto(f.desconto.start_time)} (${brl(f.preco ?? 0)})`);
  const faltas = rep.fora.filter((f) => f.tipo === "falta").map((f) => diaCurto(f.desconto.start_time));
  const soNesteDia = rep.precoNaLista == null && rep.naoLidos === 0 && faltas.length === rep.seguintes.length;
  const textos = soNesteDia ? ["este produto está só neste dia e ainda não se repete"] : [
    precos.length ? `outro preço em ${precos.join(", ")}` : "",
    faltas.length ? `fora da promoção em ${faltas.join(", ")}` : "",
    rep.precoNaLista == null ? "ainda não entra nos dias que a repetição vai criar"
      : mesmoPreco(rep.precoNaLista, atual) ? "" : `os dias que a repetição vai criar sairiam a ${brl(rep.precoNaLista)}`,
    naoConferi,
  ].filter(Boolean);
  return (
    <div className="text-[10.5px] text-amber-600 flex items-start gap-1">
      <Repeat className="h-3 w-3 shrink-0 mt-0.5" />
      <span className="min-w-0">
        Repetição: {textos.join(" · ")}{pausada}{" "}
        <button type="button" className="font-medium text-primary hover:underline disabled:opacity-50 whitespace-nowrap" disabled={salvando} onClick={onIgualar}>
          {rep.precoNaLista == null ? "Pôr na repetição" : `Igualar ao preço de ${andamento ? "hoje" : diaCurto(p.x.desconto.start_time)}`}
        </button>
      </span>
    </div>
  );
}

function EditarRelampago({ l, shopId, base, tarifa, programada, automacao, teto, quem, onMudou }: {
  l: Linha; shopId: number; base: McBase | undefined; tarifa: Tarifa[] | undefined; programada: Programada | null; automacao: boolean;
  teto: { teto: number; motivo: string } | null; quem: string | null; onMudou: () => void;
}) {
  const atual = programada?.preco_promo ?? 0;
  const [txt, setTxt] = useState("");
  const [salvando, setSalvando] = useState(false);
  const sugerido = teto?.teto ?? 0;
  const novo = txt.trim() ? paraNumero(txt) : (programada ? atual : sugerido);
  const mudou = programada ? txt.trim() !== "" && Math.abs(novo - atual) > 0.004 : novo > 0;
  // mesma guarda do robô: preço relâmpago abaixo do preço de hoje e não menos que a metade dele
  const invalido = !(novo > 0) || novo >= l.preco || novo < l.preco * 0.5;

  async function salvar(ativo?: boolean) {
    setSalvando(true);
    try {
      const agora = new Date().toISOString();
      const r = programada
        ? await supabaseExternal.from("flashsale_programacao").update(ativo === undefined ? { preco_promo: novo, atualizado_em: agora } : { ativo, atualizado_em: agora }).eq("id", programada.id)
        : await supabaseExternal.from("flashsale_programacao").insert({
          shop_id: shopId, item_id: l.item_id, model_id: l.model_id, item_nome: l.anuncio, model_nome: l.opcao || null, sku: l.sku, imagem: l.imagem,
          preco_original: l.preco, preco_promo: novo, estoque_promo: 1000, ativo: true, criado_por: quem, atualizado_em: agora,
        });
      if (r.error) throw r.error;
      toast.success(ativo === undefined ? `Relâmpago diária: ${brl(novo)}` : ativo ? "Voltou para a relâmpago diária" : "Saiu da relâmpago diária", {
        description: ativo === false ? undefined : "Vale a partir da próxima relâmpago que o app criar (a de hoje não muda).",
      });
      setTxt(""); onMudou();
    } catch (e) { toast.error("Não consegui salvar", { description: (e as Error).message, duration: 12000 }); }
    finally { setSalvando(false); }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pl-[52px]">
      <Badge variant="outline" className="text-[10px] py-0 px-1.5 gap-1"><Zap className="h-3 w-3" />relâmpago diária</Badge>
      <div className="min-w-0 flex-1 basis-[200px] text-[10.5px] text-muted-foreground">
        {programada
          ? <>{programada.ativo ? "na programação" : "pausada"} · hoje {brl(atual)}{!automacao && " · a criação automática desta loja está desligada"}</>
          : <>fora da programação{teto ? <> · sugestão {brl(teto.teto)} <span title={teto.motivo}>(teto estimado)</span></> : null}</>}
      </div>
      <Input className="h-8 w-[110px] text-right tabular-nums" inputMode="decimal" placeholder={(programada ? atual : sugerido).toFixed(2).replace(".", ",")} value={txt}
        disabled={salvando} onChange={(e) => setTxt(e.target.value)} />
      <div className="w-[150px] text-right"><SeloMc base={base} preco={novo} tarifa={tarifa} /></div>
      <Button size="sm" variant={programada ? "default" : "outline"} className="h-8" disabled={!mudou || invalido || salvando} onClick={() => void salvar()}
        title={invalido ? `O preço relâmpago precisa ficar abaixo do preço de hoje (${brl(l.preco)}) e não menos que a metade dele` : undefined}>
        {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : programada ? "Salvar" : "Pôr na relâmpago"}
      </Button>
      {programada && (
        <Button size="sm" variant="ghost" className="h-8 text-xs" disabled={salvando} onClick={() => void salvar(!programada.ativo)}>
          {programada.ativo ? "Pausar" : "Reativar"}
        </Button>
      )}
    </div>
  );
}
