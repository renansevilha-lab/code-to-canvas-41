import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { formatBRL } from "@/lib/format";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { AMBER, GREEN, RED, Foto, chamarPromocoes, num, traduzirErroShopee } from "./comum";
import {
  TETO_KG, ehAreia, emLotes, falhasDaResposta, itemParaDesconto, limitePorPeso, modelosDoItem, pesoDoSkuKg,
  type ComponenteKit, type ItemAdd, type ItemDesc, type ProdutoPeso,
} from "./moverDiaria";

// ============================================================================
// Mover anúncios para a promoção DIÁRIA (07/dez/2026, pedido do dono: "as areias devem
// estar todas na promoção diária, com limite de compra pelo peso — pedido até 30 kg").
// Para cada anúncio escolhido: tira da promoção comum em que está (em andamento e
// programadas) e coloca no dia de HOJE da diária com o MESMO preço promocional; a
// shopee-promocoes (add-itens&propagar=1) leva para a lista da diária e para os dias já
// programados. Se a diária recusar, o anúncio volta para a promoção de antes.
// Limite de compra = quantas unidades da opção mais pesada cabem em 30 kg (moverDiaria.ts).
// Os anúncios que JÁ estão na diária podem ter só o limite ajustado.
// Sem função nova no servidor: usa list / detalhe / remover-item / add-itens / atualizar-itens.
// ============================================================================

interface Desc { discount_id: number; discount_name: string; start_time: number; end_time: number }
interface Origem { desconto: Desc; item: ItemDesc; emAndamento: boolean }
interface Linha {
  item_id: number; nome: string; imagem: string | null;
  origens: Origem[];              // promoções comuns em que está (a em andamento primeiro)
  naDiaria: ItemDesc | null;      // já está no dia de hoje da diária
  areia: boolean; vendas: number | null; kg: number; semPeso: boolean; opcoes: number;
  precoMin: number; precoMax: number; limiteHoje: number; limitePeso: number;
}
interface Carga { hoje: Desc; linhas: Linha[]; avisos: string[] }
type Tom = "ok" | "aviso" | "erro";
interface Resultado { tom: Tom; texto: string }

const COR: Record<Tom, string> = { ok: GREEN, aviso: AMBER, erro: RED };
const kgBR = (kg: number) => `${kg.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg`;
const diaBR = (iso: string) => iso.slice(0, 10).split("-").reverse().slice(0, 2).join("/");

async function emParalelo<T>(lista: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, lista.length) }, async () => {
    while (i < lista.length) { const x = lista[i++]; await fn(x); }
  }));
}

async function carregar(shopId: number, regraId: number): Promise<Carga> {
  const avisos: string[] = [];
  const { data: regs, error: e1 } = await supabaseExternal.from("promo_recorrente")
    .select("id, nome, origem_discount_id, hora_inicio").eq("shop_id", shopId);
  if (e1) throw e1;
  const regras = (regs ?? []) as Array<{ id: number; nome: string; origem_discount_id: number | null; hora_inicio: string }>;
  const regra = regras.find((r) => r.id === regraId);
  if (!regra) throw new Error("Promoção diária não encontrada.");
  const desde = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const { data: cri, error: e2 } = await supabaseExternal.from("promo_recorrente_criadas")
    .select("recorrente_id, dia, discount_id").in("recorrente_id", regras.map((r) => r.id)).gte("dia", desde).not("discount_id", "is", null);
  if (e2) throw e2;
  const idsDiarias = new Set<number>(); const idsDaRegra = new Set<number>();
  for (const r of regras) if (r.origem_discount_id) { idsDiarias.add(Number(r.origem_discount_id)); if (r.id === regraId) idsDaRegra.add(Number(r.origem_discount_id)); }
  for (const c of (cri ?? []) as Array<{ recorrente_id: number; discount_id: number }>) {
    idsDiarias.add(Number(c.discount_id)); if (c.recorrente_id === regraId) idsDaRegra.add(Number(c.discount_id));
  }

  const [on, up] = await Promise.all(["ongoing", "upcoming"].map((st) => chamarPromocoes(`modulo=list&shop_id=${shopId}&status=${st}`)));
  for (const l of [on, up]) if (l.erro) throw new Error(`A Shopee não devolveu a lista de promoções: ${l.erro.message ?? l.erro.error}`);
  const emAndamento = (on.descontos ?? []) as Desc[];
  const proximas = (up.descontos ?? []) as Desc[];
  const hoje = emAndamento.find((d) => idsDaRegra.has(Number(d.discount_id)));
  if (!hoje) throw new Error(`A promoção diária "${regra.nome}" não tem um dia em andamento agora (ela começa às ${String(regra.hora_inicio).slice(0, 5)}). Tente de novo depois desse horário.`);
  let comuns = [
    ...emAndamento.filter((d) => !idsDiarias.has(Number(d.discount_id))).map((d) => ({ d, emAndamento: true })),
    ...proximas.filter((d) => !idsDiarias.has(Number(d.discount_id))).map((d) => ({ d, emAndamento: false })),
  ];
  if (comuns.length > 15) { avisos.push(`A loja tem ${comuns.length} promoções comuns; li as 15 primeiras.`); comuns = comuns.slice(0, 15); }

  const detHoje = await chamarPromocoes(`modulo=detalhe&shop_id=${shopId}&discount_id=${hoje.discount_id}`);
  if (detHoje.erro) throw new Error(`Não consegui ler o dia de hoje da diária: ${detHoje.erro.message ?? detHoje.erro.error}`);
  const naDiaria = new Map<number, ItemDesc>();
  for (const it of (detHoje.itens ?? []) as ItemDesc[]) naDiaria.set(Number(it.item_id), it);

  const origens = new Map<number, Origem[]>();
  for (const c of comuns) {
    const det = await chamarPromocoes(`modulo=detalhe&shop_id=${shopId}&discount_id=${c.d.discount_id}`);
    if (det.erro) throw new Error(`Não consegui ler a promoção "${c.d.discount_name}": ${det.erro.message ?? det.erro.error}`);
    for (const it of (det.itens ?? []) as ItemDesc[]) {
      const id = Number(it.item_id);
      if (!origens.has(id)) origens.set(id, []);
      origens.get(id)!.push({ desconto: c.d, item: it, emAndamento: c.emAndamento });
    }
  }

  const itemIds = [...new Set([...origens.keys(), ...naDiaria.keys()])];
  const anuncios = new Map<number, { nome: string; sku_pai: string | null; imagem_url: string | null }>();
  const skuDoModelo = new Map<string, string>();
  for (const lote of emLotes(itemIds, 200)) {
    const { data, error } = await supabaseExternal.from("shopee_anuncios").select("item_id, nome, sku_pai, imagem_url").eq("shop_id", shopId).in("item_id", lote);
    if (error) throw error;
    for (const a of (data ?? []) as Array<{ item_id: number; nome: string; sku_pai: string | null; imagem_url: string | null }>) anuncios.set(Number(a.item_id), a);
  }
  for (const lote of emLotes(itemIds, 50)) { // 50 anúncios × até 16 opções cabe no corte de 1.000 linhas
    const { data, error } = await supabaseExternal.from("shopee_anuncios_variacao").select("item_id, model_id, sku").eq("shop_id", shopId).in("item_id", lote);
    if (error) throw error;
    for (const v of (data ?? []) as Array<{ item_id: number; model_id: number; sku: string | null }>) if (v.sku) skuDoModelo.set(`${v.item_id}:${v.model_id}`, v.sku);
  }

  const skusDoItem = (id: number, item: ItemDesc): Array<string | null> => {
    const ms = modelosDoItem(item);
    if (ms.length) return ms.map((m) => skuDoModelo.get(`${id}:${m.model_id}`) ?? null);
    return [anuncios.get(id)?.sku_pai ?? null];
  };
  const skus = new Set<string>();
  for (const id of itemIds) {
    const item = naDiaria.get(id) ?? origens.get(id)![0].item;
    for (const s of skusDoItem(id, item)) if (s) skus.add(s);
  }
  const produtos = new Map<string, ProdutoPeso>();
  async function lerProdutos(lista: string[]) {
    for (const lote of emLotes(lista, 300)) {
      const { data, error } = await supabaseExternal.from("produtos").select("sku, nome, tipo, peso_bruto, categoria").in("sku", lote);
      if (error) throw error;
      for (const p of (data ?? []) as ProdutoPeso[]) produtos.set(p.sku, p);
    }
  }
  await lerProdutos([...skus]);
  const kits = new Map<string, ComponenteKit[]>();
  const skusKit = [...skus].filter((s) => produtos.get(s)?.tipo === "K");
  for (const lote of emLotes(skusKit, 150)) {
    const { data, error } = await supabaseExternal.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", lote);
    if (error) throw error;
    for (const k of (data ?? []) as Array<{ sku_kit: string; sku_componente: string; quantidade: number }>) {
      if (!kits.has(k.sku_kit)) kits.set(k.sku_kit, []);
      kits.get(k.sku_kit)!.push({ sku_componente: k.sku_componente, quantidade: num(k.quantidade) });
    }
  }
  const faltam = new Set<string>();
  for (const cs of kits.values()) for (const c of cs) if (!produtos.has(c.sku_componente)) faltam.add(c.sku_componente);
  if (faltam.size) await lerProdutos([...faltam]);

  // vendas em 30 dias por SKU nesta loja (a mesma conta da tela de promoções); se falhar, a tela segue sem o número
  const vendasSku = new Map<string, number>();
  let vendasOk = true;
  for (const lote of emLotes([...skus], 120)) {
    const { data, error } = await supabaseExternal.rpc("promo_mc_base", { p_shop_id: shopId, p_skus: lote });
    if (error) { vendasOk = false; break; }
    for (const b of (data ?? []) as Array<{ sku: string; vendas_30d: number | null }>) vendasSku.set(b.sku, num(b.vendas_30d));
  }
  if (!vendasOk) avisos.push("Não consegui ler as vendas de 30 dias agora; todos os anúncios de areia vieram marcados.");

  const linhas: Linha[] = itemIds.map((id) => {
    const os = (origens.get(id) ?? []).slice().sort((a, z) => Number(z.emAndamento) - Number(a.emAndamento));
    const dia = naDiaria.get(id) ?? null;
    const item = dia ?? os[0].item;
    const lista = skusDoItem(id, item);
    const unicos = [...new Set(lista.filter((s): s is string => !!s))];
    const pesos = lista.map((s) => (s ? pesoDoSkuKg(s, produtos, kits) : 0));
    const semPeso = pesos.length === 0 || pesos.some((w) => !(w > 0));
    const kg = Math.max(0, ...pesos);
    const ms = modelosDoItem(item);
    const precos = ms.length ? ms.map((m) => m.preco) : [num(item.item_promotion_price)];
    const a = anuncios.get(id);
    return {
      item_id: id, nome: a?.nome ?? item.item_name ?? `Anúncio ${id}`, imagem: a?.imagem_url ?? null,
      origens: os, naDiaria: dia,
      areia: ehAreia(a?.nome ?? item.item_name, unicos.map((s) => produtos.get(s)?.categoria)),
      vendas: vendasOk ? unicos.reduce((t, s) => t + (vendasSku.get(s) ?? 0), 0) : null,
      kg, semPeso, opcoes: ms.length,
      precoMin: Math.min(...precos), precoMax: Math.max(...precos),
      limiteHoje: num(item.purchase_limit), limitePeso: semPeso ? 1 : limitePorPeso(kg),
    };
  });
  linhas.sort((a, z) => (z.vendas ?? 0) - (a.vendas ?? 0) || a.item_id - z.item_id);
  return { hoje, linhas, avisos };
}

export function MoverParaDiaria({ shopId, regra }: { shopId: number; regra: { id: number; nome: string } }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [soAreia, setSoAreia] = useState(true);
  const [sel, setSel] = useState<Set<number> | null>(null);
  const [limites, setLimites] = useState<Map<number, string>>(new Map());
  const [resultados, setResultados] = useState<Map<number, Resultado>>(new Map());
  const [avisosRodada, setAvisosRodada] = useState<string[]>([]);
  const [progresso, setProgresso] = useState<null | { feitos: number; total: number }>(null);
  const parar = useRef(false);

  const q = useQuery({
    queryKey: ["promo-shopee", "mover-diaria", shopId, regra.id],
    enabled: aberto, staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: () => carregar(shopId, regra.id),
  });
  const linhas = q.data?.linhas ?? [];
  const visiveis = useMemo(() => linhas.filter((l) => !soAreia || l.areia), [linhas, soAreia]);

  // marcação inicial: areia com venda (ou sem leitura de vendas) que está fora da diária;
  // dos que já estão na diária, os que têm o limite diferente do limite pelo peso
  useEffect(() => {
    if (!q.data || sel !== null) return;
    const s = new Set<number>();
    for (const l of q.data.linhas) {
      if (!l.areia) continue;
      if (l.naDiaria) { if (l.limiteHoje !== l.limitePeso) s.add(l.item_id); }
      else if (l.vendas == null || l.vendas > 0) s.add(l.item_id);
    }
    setSel(s);
  }, [q.data, sel]);

  const marcados = sel ?? new Set<number>();
  const limiteDe = (l: Linha): number => {
    const t = limites.get(l.item_id);
    if (t == null || t.trim() === "") return l.limitePeso;
    const v = Math.floor(Number(t));
    return Number.isFinite(v) && v >= 0 ? v : l.limitePeso;
  };
  const paraMover = visiveis.filter((l) => !l.naDiaria && marcados.has(l.item_id));
  const paraLimite = visiveis.filter((l) => l.naDiaria && marcados.has(l.item_id) && limiteDe(l) !== l.limiteHoje);
  const rodando = progresso !== null;
  const rotuloBotao = [
    paraMover.length ? `mover ${paraMover.length}` : "",
    paraLimite.length ? `ajustar o limite de ${paraLimite.length}` : "",
  ].filter(Boolean).join(" e ").replace(/^./, (c) => c.toUpperCase()) || "Nada marcado";

  function alternar(id: number, v: boolean) {
    const s = new Set(marcados); if (v) s.add(id); else s.delete(id); setSel(s);
  }
  function marcarTodos(v: boolean) {
    const s = new Set(marcados);
    for (const l of visiveis) { if (v) s.add(l.item_id); else s.delete(l.item_id); }
    setSel(s);
  }

  async function devolver(l: Linha, removidos: Array<{ origem: Origem; modelos: number[] }>): Promise<boolean> {
    let tudo = true;
    for (const r of removidos) {
      const so = new Set(r.modelos);
      const item: ItemDesc = so.has(0) ? r.origem.item : { ...r.origem.item, model_list: (r.origem.item.model_list ?? []).filter((m) => so.has(Number(m.model_id))) };
      const payload = itemParaDesconto(item, num(r.origem.item.purchase_limit));
      if (!payload) { tudo = false; continue; }
      try {
        const resp = await chamarPromocoes(`modulo=add-itens&shop_id=${shopId}&discount_id=${r.origem.desconto.discount_id}&confirmar=1`, { item_list: [payload] });
        if (falhasDaResposta(resp, [l.item_id]).length) tudo = false;
      } catch { tudo = false; }
    }
    return tudo;
  }

  async function executar() {
    if (!q.data || rodando) return;
    const hoje = q.data.hoje;
    const mover = paraMover.slice(); const ajustar = paraLimite.slice();
    if (mover.length === 0 && ajustar.length === 0) { toast.info("Nada marcado para mudar."); return; }
    const semLimite = [...mover, ...ajustar].filter((l) => limiteDe(l) === 0).length;
    const semPeso = [...mover, ...ajustar].filter((l) => l.semPeso && !limites.has(l.item_id)).length;
    if (!window.confirm([
      `Promoção diária "${regra.nome}" na Shopee:`,
      mover.length ? `• ${mover.length} anúncio(s) saem da promoção em que estão e entram na diária, com o mesmo preço promocional.` : "",
      ajustar.length ? `• ${ajustar.length} anúncio(s) que já estão na diária mudam só o limite de compra.` : "",
      `O limite de compra segue o peso (pedido de até ${TETO_KG} kg).`,
      semPeso ? `${semPeso} sem peso no cadastro entram com limite 1.` : "",
      semLimite ? `ATENÇÃO: ${semLimite} com limite 0 (sem limite).` : "",
      "", "Cada anúncio fica alguns segundos sem promoção durante a troca. Confirmar?",
    ].filter((x) => x !== "").join("\n"))) return;

    parar.current = false;
    const res = new Map<number, Resultado>();
    const avisos: string[] = [];
    const marcar = (id: number, tom: Tom, texto: string) => { res.set(id, { tom, texto }); setResultados(new Map(res)); };
    const total = mover.length + ajustar.length;
    let feitos = 0;
    setProgresso({ feitos, total }); setAvisosRodada([]);
    try {
      for (const lote of emLotes(mover, 6)) {
        if (parar.current) break;
        // 1) tirar da(s) promoção(ões) comum(ns), opção por opção
        const prontos: Array<{ l: Linha; removidos: Array<{ origem: Origem; modelos: number[] }> }> = [];
        await emParalelo(lote, 3, async (l) => {
          const removidos: Array<{ origem: Origem; modelos: number[] }> = [];
          let falha: string | null = null;
          for (const o of l.origens) {
            const alvos = modelosDoItem(o.item).map((m) => m.model_id);
            const feitosAqui: number[] = [];
            for (const mid of (alvos.length ? alvos : [0])) {
              try {
                const r = await chamarPromocoes(`modulo=remover-item&shop_id=${shopId}&discount_id=${o.desconto.discount_id}&item_id=${l.item_id}&model_id=${mid}&confirmar=1`, {});
                const f = falhasDaResposta(r, [l.item_id]);
                if (f.length) { falha = `não saiu de "${o.desconto.discount_name}": ${traduzirErroShopee(f[0].motivo)}`; break; }
                feitosAqui.push(mid);
              } catch (e) { falha = `não saiu de "${o.desconto.discount_name}": ${(e as Error).message}`; break; }
            }
            if (feitosAqui.length) removidos.push({ origem: o, modelos: feitosAqui });
            if (falha) break;
          }
          if (falha) {
            const voltou = removidos.length ? await devolver(l, removidos) : true;
            marcar(l.item_id, "erro", voltou ? `${falha}. Nada mudou.` : `${falha}. ATENÇÃO: parte dele ficou sem promoção, confira.`);
          } else prontos.push({ l, removidos });
        });
        // 2) pôr no dia de hoje da diária (o servidor leva para a lista e para os dias programados)
        if (prontos.length) {
          const itens: ItemAdd[] = []; const semPreco: typeof prontos = [];
          for (const p of prontos) {
            const it = itemParaDesconto(p.l.origens[0].item, limiteDe(p.l));
            if (it) itens.push(it); else semPreco.push(p);
          }
          for (const p of semPreco) {
            const voltou = await devolver(p.l, p.removidos);
            marcar(p.l.item_id, "erro", `sem preço promocional lido${voltou ? ". Voltou para a promoção de antes." : ". ATENÇÃO: ficou sem promoção."}`);
          }
          if (itens.length) {
            let r: any;
            try { r = await chamarPromocoes(`modulo=add-itens&shop_id=${shopId}&discount_id=${hoje.discount_id}&confirmar=1&propagar=1`, { item_list: itens }); }
            catch (e) { r = { erro: { message: `sem resposta (${(e as Error).message})` } }; }
            const falhas = falhasDaResposta(r, itens.map((i) => i.item_id));
            const dias = (r?.propagacao?.dias ?? []) as Array<{ dia: string; falhas: Array<{ item_id: number; motivo: string }> }>;
            if (r?.propagacao?.erro) avisos.push(`Os dias já programados podem não ter recebido um lote: ${r.propagacao.erro}`);
            for (const d of dias) if (d.falhas.some((f) => Number(f.item_id) === 0)) avisos.push(`O dia ${diaBR(d.dia)} não recebeu um lote por falta de tempo: adicione nele pela tela.`);
            for (const p of prontos) {
              if (semPreco.includes(p)) continue;
              const fs = falhas.filter((f) => f.item_id === p.l.item_id);
              if (fs.some((f) => f.model_id == null)) {
                const voltou = await devolver(p.l, p.removidos);
                marcar(p.l.item_id, "erro", `a diária recusou: ${traduzirErroShopee(fs[0].motivo)}${voltou ? ". Voltou para a promoção de antes." : ". ATENÇÃO: não voltou para a promoção de antes, confira."}`);
              } else if (fs.length) {
                marcar(p.l.item_id, "aviso", `entrou na diária, menos ${fs.length} opção(ões): ${traduzirErroShopee(fs[0].motivo)}`);
              } else {
                const ruins = dias.filter((d) => d.falhas.some((f) => Number(f.item_id) === p.l.item_id));
                if (ruins.length) marcar(p.l.item_id, "aviso", `entrou hoje; recusado no(s) dia(s) ${ruins.map((d) => diaBR(d.dia)).join(", ")}: ${ruins[0].falhas.find((f) => Number(f.item_id) === p.l.item_id)?.motivo ?? ""}`);
                else marcar(p.l.item_id, "ok", `na diária · limite ${limiteDe(p.l) || "sem limite"}`);
              }
            }
          }
        }
        feitos += lote.length; setProgresso({ feitos, total });
      }
      // 3) só o limite de quem já está na diária
      for (const lote of emLotes(ajustar, 15)) {
        if (parar.current) break;
        const itens = lote.map((l) => itemParaDesconto(l.naDiaria!, limiteDe(l))).filter((x): x is ItemAdd => !!x);
        let r: any;
        try { r = await chamarPromocoes(`modulo=atualizar-itens&shop_id=${shopId}&discount_id=${hoje.discount_id}&confirmar=1&propagar=1`, { item_list: itens }); }
        catch (e) { r = { erro: { message: `sem resposta (${(e as Error).message})` } }; }
        const falhas = falhasDaResposta(r, itens.map((i) => i.item_id));
        for (const l of lote) {
          const f = falhas.find((x) => x.item_id === l.item_id);
          if (f) marcar(l.item_id, "erro", `limite não mudou: ${traduzirErroShopee(f.motivo)}`);
          else marcar(l.item_id, "ok", `limite ${l.limiteHoje || "sem limite"} → ${limiteDe(l) || "sem limite"}`);
        }
        feitos += lote.length; setProgresso({ feitos, total });
      }
      const oks = [...res.values()].filter((x) => x.tom === "ok").length;
      const ruins = [...res.values()].filter((x) => x.tom !== "ok").length;
      if (ruins === 0 && avisos.length === 0) toast.success(`${oks} anúncio(s) atualizados na promoção diária`);
      else toast.warning(`${oks} certo(s) · ${ruins} com problema`, { description: "Veja o motivo em cada linha.", duration: 15000 });
    } finally {
      setAvisosRodada([...new Set(avisos)]);
      setProgresso(null); setSel(new Set()); setLimites(new Map());
      void qc.invalidateQueries({ queryKey: ["promo-shopee"] });
    }
  }

  return (
    <>
      <Button size="sm" variant="ghost" className="h-7 text-xs gap-1" onClick={() => { setSel(null); setResultados(new Map()); setAvisosRodada([]); setAberto(true); }}
        title="Tira anúncios da promoção comum e coloca nesta promoção diária, com o limite de compra pelo peso">
        <ArrowRightLeft className="h-3 w-3" /> Mover anúncios para cá
      </Button>
      <Dialog open={aberto} onOpenChange={(v) => { if (!rodando) setAberto(v); }}>
        <DialogContent className="max-w-6xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>Mover anúncios para a promoção diária “{regra.nome}”</DialogTitle>
            <DialogDescription>
              O anúncio sai da promoção em que está e entra na diária com o mesmo preço promocional. O limite de compra é o número de
              unidades da opção mais pesada que cabe em {TETO_KG} kg (você pode trocar na linha; 0 = sem limite).
            </DialogDescription>
          </DialogHeader>

          {q.isLoading || (q.isFetching && !q.data) ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-10 justify-center"><Loader2 className="h-4 w-4 animate-spin" /> Lendo as promoções na Shopee…</div>
          ) : q.error ? (
            <div className="text-sm py-6" style={{ color: RED }}>{(q.error as Error).message}</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5"><Switch checked={soAreia} onCheckedChange={setSoAreia} disabled={rodando} /> Só areias</label>
                <span className="text-muted-foreground">
                  {visiveis.filter((l) => !l.naDiaria).length} fora da diária · {visiveis.filter((l) => l.naDiaria).length} já nela ·
                  marcados: {paraMover.length} para mover, {paraLimite.length} para ajustar o limite
                </span>
                <div className="flex-1" />
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={rodando} onClick={() => marcarTodos(true)}>Marcar todos</Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={rodando} onClick={() => marcarTodos(false)}>Desmarcar</Button>
              </div>
              {[...(q.data?.avisos ?? []), ...avisosRodada].map((a) => (
                <div key={a} className="text-xs rounded px-2 py-1" style={{ background: `${AMBER}18`, color: AMBER }}>{a}</div>
              ))}
              <div className="overflow-auto border rounded-md flex-1 min-h-0">
                <table className="w-full text-[12.5px]">
                  <thead className="sticky top-0 bg-background z-10">
                    <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground border-b">
                      <th className="p-2 w-8" />
                      <th className="p-2">Anúncio</th>
                      <th className="p-2">Hoje está em</th>
                      <th className="p-2 text-right">Preço promocional</th>
                      <th className="p-2 text-right">Vendas 30 d</th>
                      <th className="p-2 text-right">Opção mais pesada</th>
                      <th className="p-2 text-right">Limite hoje</th>
                      <th className="p-2 text-right">Limite novo</th>
                      <th className="p-2">Resultado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiveis.length === 0 && (
                      <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">Nenhum anúncio em promoção para mostrar.</td></tr>
                    )}
                    {visiveis.map((l) => {
                      const r = resultados.get(l.item_id);
                      const novo = limiteDe(l);
                      return (
                        <tr key={l.item_id} className="border-b last:border-0 align-middle">
                          <td className="p-2"><Checkbox checked={marcados.has(l.item_id)} disabled={rodando} onCheckedChange={(v) => alternar(l.item_id, v === true)} /></td>
                          <td className="p-2">
                            <div className="flex items-center gap-2 min-w-[260px]">
                              <Foto url={l.imagem} size={36} />
                              <div className="min-w-0">
                                <div className="truncate max-w-[340px]" title={l.nome}>{l.nome}</div>
                                <div className="text-[11px] text-muted-foreground">{l.item_id}{l.opcoes ? ` · ${l.opcoes} opções` : ""}</div>
                              </div>
                            </div>
                          </td>
                          <td className="p-2 text-xs">
                            {l.naDiaria ? <span style={{ color: GREEN }}>já na diária</span>
                              : l.origens.map((o) => <div key={o.desconto.discount_id} className="truncate max-w-[180px]" title={o.desconto.discount_name}>{o.desconto.discount_name}{o.emAndamento ? "" : " (programada)"}</div>)}
                          </td>
                          <td className="p-2 text-right whitespace-nowrap">{l.precoMin === l.precoMax ? formatBRL(l.precoMin) : `${formatBRL(l.precoMin)} a ${formatBRL(l.precoMax)}`}</td>
                          <td className="p-2 text-right">{l.vendas == null ? "—" : l.vendas}</td>
                          <td className="p-2 text-right whitespace-nowrap" style={l.semPeso ? { color: AMBER } : undefined} title={l.semPeso ? "Alguma opção está sem peso no cadastro: o limite sugerido é 1" : undefined}>
                            {l.kg > 0 ? kgBR(l.kg) : "sem peso"}{l.semPeso && l.kg > 0 ? " ?" : ""}
                          </td>
                          <td className="p-2 text-right">{l.limiteHoje || "sem limite"}</td>
                          <td className="p-2 text-right">
                            <Input className="h-7 w-16 text-right ml-auto" inputMode="numeric" disabled={rodando}
                              value={limites.get(l.item_id) ?? String(l.limitePeso)}
                              onChange={(e) => { const m = new Map(limites); m.set(l.item_id, e.target.value.replace(/[^\d]/g, "")); setLimites(m); }}
                              style={novo !== l.limitePeso ? { borderColor: AMBER } : undefined} />
                          </td>
                          <td className="p-2 text-xs max-w-[260px]" style={r ? { color: COR[r.tom] } : undefined}>{r?.texto ?? ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center gap-3">
                {rodando && <span className="text-xs text-muted-foreground flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {progresso!.feitos} de {progresso!.total}…</span>}
                <div className="flex-1" />
                {rodando
                  ? <Button size="sm" variant="outline" onClick={() => { parar.current = true; }}>Parar depois deste lote</Button>
                  : <Button size="sm" variant="ghost" onClick={() => setAberto(false)}>Fechar</Button>}
                <Button size="sm" disabled={rodando || (paraMover.length === 0 && paraLimite.length === 0)} onClick={() => void executar()}>
                  {rotuloBotao}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
