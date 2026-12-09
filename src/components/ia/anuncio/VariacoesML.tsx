import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ExternalLink, Layers, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { calcularPreco, chamarPublicar, chamarVariacoes, type IaRascunho } from "@/lib/iaAnuncio";

// ============================================================================
// Produto com variações no MERCADO LIVRE (28/out/2026, pedido do dono). As nossas contas estão no modelo
// "User Products": não existe anúncio com array de variações — cada variação é um anúncio próprio, e o ML junta
// na mesma página os anúncios com o MESMO nome de família e a mesma marca. O que diferencia uma da outra vai na
// quantidade do pacote (UNITS_PER_PACK) e num atributo personalizado com a grade do Tiny (ex. "Tipo: Sílica
// Grossa"). O texto e as fotos são os do anúncio do pai; SKU, peso, cadastro e preço são de cada variação
// (anuncio-publicar v15, opcoes.variacao). Um anúncio por vez, com confirmação; para no primeiro recusado.
// 09/dez/2026 (pedido do dono, "ainda não funciona muito bem"): nome próprio no Mercado Livre (o family_name aceita
// ~60 caracteres; o título do anúncio é o da Shopee, que aceita 120) salvo em memoria_calculo.titulos_loja
// ["mercado_livre:<empresa>"] e mandado em opcoes.titulo (anuncio-publicar v22); as características que o ML pede
// (Marca etc.) aparecem depois de conferir, preenchíveis, e vão em opcoes.atributos para todas as variações; o que
// falta em todas aparece uma vez só, acima da tabela.
// ============================================================================

interface Linha {
  sku: string; nome: string; valores: string[]; qtd: number | null;
  preco: string; incluir: boolean;
}
interface AtributoMl { id: string; nome: string; obrigatorio: boolean; valor: string; opcoes: string[]; dica: string | null }
interface Conferido { pendencias: string[]; avisos: string[]; existentes: { item_id: string; url?: string | null }[]; titulo?: string; atributos?: AtributoMl[]; limiteTitulo?: number; ean?: string | null; eanOrigem?: string | null; eanMotivo?: string | null }
interface Feito { sku: string; ok: boolean; item_id?: string; url?: string; erro?: string; pausado?: boolean }

const ehQuantidade = (grade: string, valores: string[]) =>
  /quant|qtd|unid/i.test(grade) || (valores.length > 0 && valores.every((v) => /^\s*\d+\s*(un|unid\w*|x)?\.?\s*$/i.test(v)));
const numero = (s: string) => { const n = Number(String(s).replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : null; };
const limpa = (t: string) => t.replace(/\s+/g, " ").trim();
/** Corta no limite sem partir palavra (e sem terminar em conectivo). */
function encurtar(t: string, max: number): string {
  const s = limpa(t);
  if (s.length <= max) return s;
  let corte = s.slice(0, max + 1).replace(/\s+\S*$/, "");
  corte = corte.replace(/\s+(de|da|do|para|com|e|em|a|o|p\/|c\/)$/i, "");
  return corte || s.slice(0, max);
}
// pendência que só faz sentido explicar aqui
const explica = (p: string) =>
  /aprove ao menos 1 foto/.test(p) ? "nenhuma foto aprovada neste produto: aprove as fotos na aba Fotos (as variações usam as fotos do produto pai)"
  : /family_name\.length_invalid/i.test(p) ? null // o mesmo do "título com N caracteres"
  : /invalid_product_identifier/i.test(p) ? "o Mercado Livre recusou o código de barras (já usado em anúncio de outra marca): este produto precisa de EAN próprio"
  : p;

export function VariacoesML({ sku, empresa, rascunho }: { sku: string; empresa: string; rascunho: IaRascunho | null }) {
  const [linhas, setLinhas] = useState<Linha[] | null>(null);
  const [pausado, setPausado] = useState(false); // nascem no ar (25/nov/2026, decisão do dono)
  const [conf, setConf] = useState<Record<string, Conferido | { erro: string }>>({});
  const [confDe, setConfDe] = useState<string | null>(null); // o pedido que foi conferido (muda = conferir de novo)
  const [ocupado, setOcupado] = useState<"" | "conferindo" | "enviando">("");
  const [feitos, setFeitos] = useState<Feito[]>([]);
  const qc = useQueryClient();
  // nome no Mercado Livre: o salvo para esta conta (se feito a partir do título atual) ou o título do anúncio
  const chaveNome = `mercado_livre:${empresa}`;
  const tituloAtual = limpa(rascunho?.titulo ?? "");
  const salvoNome = rascunho?.memoria_calculo?.titulos_loja?.[chaveNome] as { titulo?: string; base?: string } | undefined;
  const nomeInicial = salvoNome?.titulo && limpa(salvoNome.base ?? "") === tituloAtual ? salvoNome.titulo : tituloAtual;
  const [nomeMl, setNomeMl] = useState(nomeInicial);
  const [nomeSalvo, setNomeSalvo] = useState(nomeInicial);
  useEffect(() => { setNomeMl(nomeInicial); setNomeSalvo(nomeInicial); }, [nomeInicial]);
  const [limiteTitulo, setLimiteTitulo] = useState(60);
  // características que o ML pede (Marca, Modelo…): vêm da conferência e valem para todas as variações
  const [atrDef, setAtrDef] = useState<AtributoMl[]>([]);
  const [atrs, setAtrs] = useState<Record<string, string>>({});

  // grade do Tiny (nomes e valores de cada variação), composição do kit e cadastro
  const baseQ = useQuery({
    queryKey: ["ia-anuncio", "ml-variacoes", sku],
    placeholderData: undefined, staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data: filhas } = await supabaseExternal.from("produtos").select("sku, nome").eq("sku_pai", sku).eq("ativo", true).order("sku");
      const fs = (filhas ?? []) as { sku: string; nome: string | null }[];
      let grades: string[] = []; let porSku = new Map<string, string[]>();
      try {
        const g = (await chamarVariacoes("grade", { sku_pai: sku })) as { grades?: string[]; variacoes?: { sku: string; valores: string[] }[] };
        grades = g.grades ?? [];
        porSku = new Map((g.variacoes ?? []).map((v) => [v.sku, v.valores]));
      } catch { /* sem a grade do Tiny: os valores saem do nome da variação */ }
      const { data: kits } = fs.length
        ? await supabaseExternal.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", fs.map((f) => f.sku))
        : { data: [] };
      const qtdKit = new Map<string, number>();
      for (const s of fs.map((f) => f.sku)) {
        const cs = ((kits ?? []) as { sku_kit: string; sku_componente: string; quantidade: number }[]).filter((k) => k.sku_kit === s);
        if (cs.length === 1) qtdKit.set(s, Number(cs[0].quantidade) || 1);
      }
      return { grades, filhas: fs.map((f) => ({ sku: f.sku, nome: f.nome ?? f.sku, valores: porSku.get(f.sku) ?? [], qtd: qtdKit.get(f.sku) ?? null })) };
    },
  });

  // preço sugerido de cada variação no Mercado Livre (margem padrão do canal)
  useEffect(() => {
    const b = baseQ.data;
    if (!b || linhas) return;
    let vivo = true;
    void (async () => {
      const precos = await Promise.all(b.filhas.map(async (f) => {
        try { return (await calcularPreco(f.sku, "mercado_livre", empresa, null)).preco_sugerido ?? null; } catch { return null; }
      }));
      if (!vivo) return;
      setLinhas(b.filhas.map((f, i) => {
        const valores = f.valores.length ? f.valores : (f.nome.split(" - ").slice(1));
        return { sku: f.sku, nome: f.nome, valores, qtd: f.qtd, preco: precos[i] != null ? String(precos[i]).replace(".", ",") : "", incluir: true };
      }));
    })();
    return () => { vivo = false; };
  }, [baseQ.data, empresa, linhas]);

  const grades = baseQ.data?.grades ?? [];
  // o que vai como atributo: quantidade → UNITS_PER_PACK; o resto → atributo personalizado com o nome da grade
  const atributosDe = (l: Linha) => {
    const extras: { name: string; value_name: string }[] = [];
    let qtd = l.qtd;
    l.valores.forEach((v, i) => {
      const g = grades[i] ?? (l.valores.length > 1 ? `Opção ${i + 1}` : "Tipo");
      const colunaVals = (linhas ?? []).map((x) => x.valores[i] ?? "");
      if (ehQuantidade(g, colunaVals)) { const n = Number(String(v).replace(/\D/g, "")); if (n > 0) qtd = qtd ?? n; return; }
      if (v.trim()) extras.push({ name: g, value_name: v.trim() });
    });
    return { extras, qtd };
  };
  const escolhidas = (linhas ?? []).filter((l) => l.incluir);
  const assinatura = (l: Linha) => { const a = atributosDe(l); return `${a.qtd ?? ""}|${a.extras.map((x) => `${x.name}=${x.value_name}`).join(";")}`; };
  const repetidas = escolhidas.filter((l, i) => escolhidas.findIndex((o) => assinatura(o) === assinatura(l)) !== i);
  const pedido = JSON.stringify({ pausado, nome: limpa(nomeMl), atrs, l: escolhidas.map((l) => [l.sku, l.preco, assinatura(l)]) });
  const conferidoAgora = confDe === pedido;

  const opcoes = (l: Linha) => {
    const a = atributosDe(l);
    const digitados = Object.fromEntries(Object.entries(atrs).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    return {
      modo: "criar", preco: numero(l.preco), estoque: 1, fora_do_ar: pausado,
      titulo: limpa(nomeMl) || undefined,
      variacao: { sku: l.sku, atributos_extra: a.extras },
      atributos: { ...digitados, ...(a.qtd ? { UNITS_PER_PACK: String(a.qtd) } : {}) },
    };
  };
  const destino = { canal: "mercado_livre", empresa };

  async function conferir() {
    if (!rascunho) return;
    setOcupado("conferindo"); setConf({}); setFeitos([]);
    const out: Record<string, Conferido | { erro: string }> = {};
    for (const l of escolhidas) {
      try {
        const r = (await chamarPublicar("previa", { rascunho_id: rascunho.id, destino, opcoes: opcoes(l) })) as any;
        out[l.sku] = { pendencias: r.pendencias ?? [], avisos: r.avisos ?? [], existentes: r.existentes ?? [], titulo: r.previa?.titulo,
          atributos: (r.previa?.atributos ?? []) as AtributoMl[], limiteTitulo: Number(r.previa?.limites?.titulo) || undefined,
          ean: r.previa?.ean ?? null, eanOrigem: r.previa?.ean_origem ?? null, eanMotivo: r.previa?.ean_motivo ?? null };
      } catch (e) { out[l.sku] = { erro: (e as Error).message }; }
      setConf({ ...out });
    }
    // as características da 1ª conferência que respondeu: o que já veio preenchido vira o valor inicial
    const primeira = Object.values(out).find((c): c is Conferido => !("erro" in c) && (c.atributos?.length ?? 0) > 0);
    if (primeira) {
      const defs = (primeira.atributos ?? []).filter((x) => x.id !== "UNITS_PER_PACK");
      setAtrDef(defs);
      setAtrs((atual) => {
        const novo = { ...atual };
        for (const x of defs) {
          if (novo[x.id] != null) continue;
          if (x.valor) novo[x.id] = x.valor;
          else if (x.id === "BRAND" && /bumi/i.test(nomeMl)) novo[x.id] = "Bumi Pet Care";
          else if (x.id === "BRAND" && /ottz/i.test(nomeMl)) novo[x.id] = "Ottz Pet";
        }
        return novo;
      });
    }
    const lim = Object.values(out).find((c): c is Conferido => !("erro" in c) && !!c.limiteTitulo)?.limiteTitulo;
    if (lim) setLimiteTitulo(lim);
    setConfDe(pedido); setOcupado("");
  }

  async function salvarNome() {
    if (!rascunho) return;
    const titulo = limpa(nomeMl);
    try {
      const { data: atual, error: e1 } = await supabaseExternal.from("ia_rascunho").select("memoria_calculo").eq("id", rascunho.id).single();
      if (e1) throw e1;
      const mc = ((atual as { memoria_calculo?: Record<string, any> } | null)?.memoria_calculo ?? {}) as Record<string, any>;
      const tl = { ...(mc.titulos_loja ?? {}) };
      if (!titulo || titulo === tituloAtual) delete tl[chaveNome];
      else tl[chaveNome] = { titulo, base: tituloAtual, em: new Date().toISOString(), manual: true };
      const { error } = await supabaseExternal.from("ia_rascunho").update({ memoria_calculo: { ...mc, titulos_loja: tl } }).eq("id", rascunho.id);
      if (error) throw error;
      setNomeSalvo(titulo);
      toast.success("Nome no Mercado Livre salvo", { description: "Só para o Mercado Livre desta conta; o título do anúncio não muda." });
      void qc.invalidateQueries({ queryKey: ["ia-anuncio"] });
    } catch (e) { toast.error("Não salvei o nome", { description: (e as Error).message }); }
  }

  const prontas = escolhidas.filter((l) => { const c = conf[l.sku]; return c && !("erro" in c) && c.pendencias.length === 0; });
  // o que falta em TODAS as variações aparece uma vez só, acima da tabela
  const pendComuns = useMemo(() => {
    const cs = escolhidas.map((l) => conf[l.sku]).filter((c): c is Conferido => !!c && !("erro" in c));
    if (cs.length < 2) return new Set<string>();
    return new Set(cs[0].pendencias.filter((p) => cs.every((c) => c.pendencias.includes(p))));
  }, [conf, escolhidas]);
  const nomeLen = limpa(nomeMl).length;
  const podeEnviar = !!rascunho && conferidoAgora && escolhidas.length > 0 && prontas.length === escolhidas.length && repetidas.length === 0;

  async function criar() {
    if (!rascunho || !podeEnviar) return;
    const lista = escolhidas.map((l) => { const a = atributosDe(l); return `• ${l.sku} — ${[...a.extras.map((x) => x.value_name), a.qtd ? `${a.qtd} un` : ""].filter(Boolean).join(" · ")} — ${formatBRL(numero(l.preco) ?? 0)}`; });
    if (!window.confirm([`Criar ${escolhidas.length} anúncio(s) no Mercado Livre (${empresa === "svl" ? "SVL" : "Ottz"}), um por variação?`, "",
      ...lista, "", `Mesmo nome de família ("${rascunho.titulo ?? ""}"): o Mercado Livre junta todos na mesma página.`,
      pausado ? "Nascem PAUSADOS (estoque 1); ative no Mercado Livre depois de conferir." : "Nascem NO AR, com estoque 1, antes de o Tiny assumir o estoque pelo SKU."].join("\n"))) return;
    setOcupado("enviando");
    const out: Feito[] = [];
    for (const l of escolhidas) {
      try {
        const r = (await chamarPublicar("enviar", { rascunho_id: rascunho.id, destino, opcoes: opcoes(l), confirmar: true })) as any;
        if (r.ok === false || !r.item_id) { out.push({ sku: l.sku, ok: false, erro: r.erro ?? "recusado" }); setFeitos([...out]); break; }
        out.push({ sku: l.sku, ok: true, item_id: r.item_id, url: r.url, pausado: r.fora_do_ar });
      } catch (e) { out.push({ sku: l.sku, ok: false, erro: (e as Error).message }); setFeitos([...out]); break; }
      setFeitos([...out]);
    }
    setOcupado("");
    const ok = out.filter((x) => x.ok).length;
    if (ok === escolhidas.length) toast.success(`${ok} anúncio(s) criado(s) no Mercado Livre`, { description: "Um por variação, mesmo nome de família." });
    else toast.error(`Parou na variação ${out[out.length - 1]?.sku}: ${ok} de ${escolhidas.length} criado(s)`, { duration: 20000 });
    setConfDe(null);
  }

  const mudar = (s: string, p: Partial<Linha>) => setLinhas((ls) => (ls ?? []).map((l) => (l.sku === s ? { ...l, ...p } : l)));

  return (
    <Card><CardContent className="p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-medium"><Layers className="h-4 w-4" />Variações no Mercado Livre</div>
      <p className="text-xs text-muted-foreground">
        No Mercado Livre não existe um anúncio com lista de variações: cada variação vira um anúncio próprio, com o mesmo nome
        de família, e o Mercado Livre junta todos na mesma página. Texto e fotos são os deste anúncio; SKU, peso e preço são de
        cada variação. O que diferencia uma da outra vai na quantidade do pacote e na grade do Tiny{grades.length ? ` (${grades.join(" · ")})` : ""}.
      </p>
      {!rascunho && <p className="text-xs text-amber-700 dark:text-amber-400">Gere ou escreva o texto do anúncio antes (o título vira o nome da família).</p>}
      {rascunho && (
        <div className="space-y-1">
          <label className="text-xs font-medium">Nome no Mercado Livre <span className="font-normal text-muted-foreground">(nome da família, igual em todas as variações; só vale para o Mercado Livre)</span></label>
          <div className="flex flex-wrap items-center gap-2">
            <Input className="h-8 text-xs flex-1 min-w-[260px]" value={nomeMl} disabled={!!ocupado} onChange={(e) => setNomeMl(e.target.value)} />
            <span className={`text-xs tabular-nums ${nomeLen > limiteTitulo ? "text-destructive font-medium" : "text-muted-foreground"}`}>{nomeLen}/{limiteTitulo}</span>
            {nomeLen > limiteTitulo && <Button size="sm" variant="outline" className="h-8" disabled={!!ocupado} onClick={() => setNomeMl(encurtar(nomeMl, limiteTitulo))}>Encurtar</Button>}
            <Button size="sm" variant="outline" className="h-8" disabled={!!ocupado || limpa(nomeMl) === limpa(nomeSalvo)} onClick={() => void salvarNome()}>Salvar nome</Button>
          </div>
          {tituloAtual && limpa(nomeMl) !== tituloAtual && <p className="text-[11px] text-muted-foreground">Título do anúncio (Shopee e demais): {tituloAtual}</p>}
          {nomeLen > limiteTitulo && <p className="text-[11px] text-destructive">O Mercado Livre aceita até {limiteTitulo} caracteres no nome. Encurte aqui; o título da Shopee continua o mesmo.</p>}
        </div>
      )}
      {atrDef.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium">Características pedidas pelo Mercado Livre <span className="font-normal text-muted-foreground">(valem para todas as variações)</span></div>
          <div className="grid gap-2 sm:grid-cols-2">
            {atrDef.map((x) => (
              <div key={x.id} className="space-y-0.5">
                <label className="text-[11px] text-muted-foreground">{x.nome}{x.obrigatorio ? <span className="text-destructive"> *</span> : null}{x.dica ? <> · {x.dica}</> : null}</label>
                <Input className={`h-8 text-xs ${x.obrigatorio && !(atrs[x.id] ?? "").trim() ? "border-destructive" : ""}`} list={x.opcoes.length ? `atr-ml-${x.id}` : undefined}
                  value={atrs[x.id] ?? ""} disabled={!!ocupado} onChange={(e) => setAtrs((a) => ({ ...a, [x.id]: e.target.value }))}
                  placeholder={x.opcoes.length ? "escolha ou digite" : ""} />
                {x.opcoes.length > 0 && <datalist id={`atr-ml-${x.id}`}>{x.opcoes.map((o) => <option key={o} value={o} />)}</datalist>}
              </div>
            ))}
          </div>
        </div>
      )}
      {baseQ.isLoading || (baseQ.data && !linhas) ? <div className="text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin inline mr-1" />Lendo as variações…</div> : null}
      {baseQ.isError && <p className="text-xs text-destructive">Não consegui ler as variações: {(baseQ.error as Error).message}</p>}
      {linhas && linhas.length === 0 && <p className="text-xs text-muted-foreground">Este produto não tem variações ativas no cadastro.</p>}

      {linhas && linhas.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="text-left text-muted-foreground">
                <th className="py-1 pr-2" /><th className="py-1 pr-2">SKU</th><th className="py-1 pr-2">Diferença</th><th className="py-1 pr-2">Qtd. pacote</th>
                <th className="py-1 pr-2">Preço</th><th className="py-1 pr-2">EAN</th><th className="py-1">Conferência</th>
              </tr></thead>
              <tbody>
                {linhas.map((l) => {
                  const a = atributosDe(l);
                  const c = conf[l.sku];
                  const f = feitos.find((x) => x.sku === l.sku);
                  return (
                    <tr key={l.sku} className="border-t align-top">
                      <td className="py-1.5 pr-2"><Checkbox checked={l.incluir} disabled={!!ocupado} onCheckedChange={(v) => mudar(l.sku, { incluir: v === true })} /></td>
                      <td className="py-1.5 pr-2 font-mono">{l.sku}</td>
                      <td className="py-1.5 pr-2">{a.extras.length ? a.extras.map((x) => `${x.name}: ${x.value_name}`).join(" · ") : <span className="text-muted-foreground">—</span>}</td>
                      <td className="py-1.5 pr-2 tabular-nums">{a.qtd ?? "—"}</td>
                      <td className="py-1.5 pr-2"><Input className="h-7 w-24 text-right tabular-nums text-xs" inputMode="decimal" value={l.preco} disabled={!!ocupado}
                        onChange={(e) => mudar(l.sku, { preco: e.target.value })} placeholder="preço" /></td>
                      <td className="py-1.5 pr-2">
                        {!c || "erro" in c ? <span className="text-muted-foreground">—</span>
                          : c.ean ? <span className="font-mono" title={c.eanOrigem === "base" ? "o do produto base (1 unidade dele)" : "código próprio deste produto"}>{c.ean}</span>
                          : <span className="text-amber-700 dark:text-amber-400" title={c.eanMotivo ?? ""}>ainda não temos EAN</span>}
                      </td>
                      <td className="py-1.5 space-y-0.5">
                        {f ? (f.ok
                          ? <span className="text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5" />criado {f.item_id}{f.pausado ? " · pausado" : ""}
                              {f.url && <a href={f.url} target="_blank" rel="noreferrer" className="inline-flex"><ExternalLink className="h-3 w-3" /></a>}</span>
                          : <span className="text-destructive">{f.erro}</span>)
                          : !c ? <span className="text-muted-foreground">—</span>
                          : "erro" in c ? <span className="text-destructive">{c.erro}</span>
                          : <>
                              {c.pendencias.length === 0 ? <span className="text-emerald-700 dark:text-emerald-400">pronto para criar</span> : null}
                              {c.pendencias.length > 0 && c.pendencias.every((x) => pendComuns.has(x)) ? <span className="text-destructive">ver o que falta acima</span> : null}
                              {c.pendencias.filter((x) => !pendComuns.has(x)).map((x) => explica(x)).filter(Boolean).map((x) => <div key={x!} className="text-destructive">• {x}</div>)}
                              {c.existentes.length > 0 && <div className="text-amber-700 dark:text-amber-400">• já há {c.existentes.length} anúncio(s) com este SKU nesta conta: criar gera duplicado</div>}
                            </>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pendComuns.size > 0 && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs space-y-0.5">
              <div className="font-medium text-destructive">Falta em todas as variações</div>
              {[...pendComuns].map((x) => explica(x)).filter(Boolean).map((x) => <div key={x!} className="text-destructive">• {x}</div>)}
              <div className="text-muted-foreground">Corrija acima e clique em "Conferir no Mercado Livre" de novo.</div>
            </div>
          )}
          {repetidas.length > 0 && (
            <p className="text-xs text-destructive flex items-start gap-1"><AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              {repetidas.map((l) => l.sku).join(", ")}: mesma quantidade e mesma grade de outra variação — o Mercado Livre não teria como diferenciar.</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={!rascunho || !!ocupado || escolhidas.length === 0} onClick={() => void conferir()}>
              {ocupado === "conferindo" ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}Conferir no Mercado Livre
            </Button>
            <Button size="sm" disabled={!podeEnviar || !!ocupado} onClick={() => void criar()}>
              {ocupado === "enviando" ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}Criar {escolhidas.length} anúncio(s) no Mercado Livre
            </Button>
            {!conferidoAgora && Object.keys(conf).length > 0 && !ocupado && <span className="text-xs text-muted-foreground">mudou algo: confira de novo</span>}
          </div>
        </>
      )}
    </CardContent></Card>
  );
}
