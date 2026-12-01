import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { chamarVariacoesShopee } from "@/lib/iaAnuncio";
import { FotosVariacoes } from "@/components/ia/anuncio/FotosVariacoes";
import { listaDeExistentes, useExistentesAnuncio } from "@/components/ia/anuncio/Publicar";

// ============================================================================
// "Fotos das variações" quando o produto aberto NÃO é o pai (01/dez/2026, relato do dono: o 14764 é um kit, mas o
// anúncio dele na Shopee ganhou variações pelo "Variações num anúncio que já está no ar" — as opções são do pai 16863
// e o bloco de gerar só aparecia no pai). Lê o anúncio ao vivo, acha o pai das opções e mostra o mesmo bloco, só com as
// opções que estão no anúncio. O briefing vem do PAI (é criado se faltar): o do produto aberto fala da quantidade DELE
// ("kit com 5 pacotes, 20 kg") e poderia levar 5 pacotes para a foto de 8kg.
// ============================================================================

interface PaiDoAnuncio { sku: string; nome: string; skus: string[] }
interface Achado { pais: PaiDoAnuncio[]; semPai: string[]; falhas: string[] }

export function FotosVariacoesDoAnuncio({ sku, canal, empresa, item, tiposAtivos, modelos }: {
  sku: string; canal: string; empresa: string; item?: string;
  tiposAtivos: string[]; modelos: { id: string; label: string; custo_estimado_usd: number; padrao: boolean }[];
}) {
  const exQ = useExistentesAnuncio(sku);
  const lista = listaDeExistentes(exQ.data, "shopee", empresa) ?? [];
  const itens = [...new Set([...(item ? [item] : []), ...lista.map((e) => String(e.item_id))])].slice(0, 5);

  const q = useQuery({
    queryKey: ["ia-anuncio", "variacoes-do-anuncio", sku, empresa, itens.join(",")],
    // a resposta tem de ser deste anúncio/loja: nada de mostrar a anterior enquanto a nova não chega
    enabled: itens.length > 0, retry: false, staleTime: 60_000, placeholderData: undefined, gcTime: 0,
    queryFn: async (): Promise<Achado> => {
      const lidos = await Promise.allSettled(itens.map((id) => chamarVariacoesShopee("ler", { empresa, item_id: id })));
      const skus = new Set<string>();
      const falhas: string[] = [];
      lidos.forEach((l, i) => {
        if (l.status === "rejected") { falhas.push(`${itens[i]}: ${(l.reason as Error).message}`); return; }
        const anuncio = l.value.anuncio as { tem_variacao: boolean; variacoes?: { sku: string }[] };
        if (anuncio?.tem_variacao) for (const v of anuncio.variacoes ?? []) if (v.sku) skus.add(v.sku);
      });
      if (!skus.size) return { pais: [], semPai: [], falhas };
      const { data, error } = await supabaseExternal.from("produtos").select("sku, sku_pai").in("sku", [...skus]).eq("ativo", true);
      if (error) throw error;
      const linhas = (data ?? []) as { sku: string; sku_pai: string | null }[];
      const porPai = new Map<string, string[]>();
      for (const l of linhas) if (l.sku_pai) porPai.set(l.sku_pai, [...(porPai.get(l.sku_pai) ?? []), l.sku]);
      const semPai = linhas.filter((l) => !l.sku_pai && l.sku !== sku).map((l) => l.sku).sort();
      if (!porPai.size) return { pais: [], semPai, falhas };
      const { data: ps, error: ep } = await supabaseExternal.from("produtos").select("sku, nome").in("sku", [...porPai.keys()]);
      if (ep) throw ep;
      const nomes = new Map(((ps ?? []) as { sku: string; nome: string | null }[]).map((p) => [p.sku, p.nome ?? ""]));
      const pais = [...porPai].map(([pai, filhos]) => ({ sku: pai, nome: nomes.get(pai) ?? "", skus: filhos.sort() }));
      return { pais, semPai, falhas };
    },
  });

  if (!itens.length) return null;
  if (q.isLoading) {
    return (
      <Card><CardContent className="p-4 text-xs text-muted-foreground">
        <Loader2 className="inline h-3.5 w-3.5 animate-spin mr-1" />Vendo se o anúncio da Shopee tem variações…
      </CardContent></Card>
    );
  }
  const erros = q.isError ? [(q.error as Error).message] : (q.data?.falhas ?? []);
  const { pais = [], semPai = [] } = q.data ?? {};
  return (<>
    {pais.map((p) => (
      <FotosVariacoes key={`fva-${p.sku}-${p.skus.join(",")}`} sku={p.sku} nomePai={p.nome} canal={canal} empresa={empresa}
        briefing={null} criarBriefing naoAproveitarDe={sku} soSkus={p.skus} tiposAtivos={tiposAtivos} modelos={modelos} />
    ))}
    {semPai.length > 0 && (
      <Card><CardContent className="p-4 text-xs text-muted-foreground">
        Este anúncio da Shopee também tem opções que são produtos avulsos (sem produto com variações no cadastro). Para a foto de cada uma, abra o produto:{" "}
        {semPai.map((s, i) => (
          <span key={s}>{i > 0 && ", "}<Link to="/ia/gerar" search={{ sku: s, canal, empresa, aba: "fotos" }} className="font-mono underline">{s}</Link></span>
        ))}
      </CardContent></Card>
    )}
    {erros.length > 0 && (
      <Card><CardContent className="p-4 space-y-2 text-xs">
        <p className="text-destructive">Não consegui ler o anúncio na Shopee para mostrar as variações: {erros.join(" · ")}</p>
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={q.isFetching} onClick={() => void q.refetch()}>Tentar de novo</Button>
      </CardContent></Card>
    )}
  </>);
}
