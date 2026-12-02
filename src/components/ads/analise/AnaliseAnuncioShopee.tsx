// Análise do anúncio na Shopee — janela nova (01/dez/2026, opção B do dono; proposta em
// https://claude.ai/artifact/HcCB9eAo21dzrq6nNjCauK). Ordem: situação dos últimos 7 dias e o que fazer → números do
// período → dia a dia (dois gráficos com o mesmo eixo de dias, sem eixo duplo) → o que mudou → tabela recolhida.
// Ao lado (no celular, logo abaixo da situação) o painel "Ajustar campanha": meta de ROAS e orçamento, com conferência
// na Shopee antes de enviar (edge fn `shopee-ads-gestao`, slot `shopee-flashsale-probe`, módulo `editar`).
// Todos os números vêm da RPC `ads_analise_anuncio`; aqui só se exibe e compara.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, ExternalLink, Info, Lightbulb, Loader2, Sparkles, TrendingDown } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { lerDecimalBR, lerReaisBR, ORCAMENTO_MINIMO_SHOPEE } from "@/lib/numeroBR";
import { useTema } from "@/lib/tema";
import { DashboardPeriodFilter } from "@/components/DashboardPeriodFilter";
import { resolveRange, type PeriodRange } from "@/lib/dashboard/period";
import { chamarShopeeAds, textoOrcamento, useShopeeAdsConfig, type CampanhaConfig } from "@/components/ads/ShopeeAdsConfig";
import { CAMPO, dm, fmtCampo, varPct, x, type Analise, type Dia } from "@/components/ads/analise/comum";
import type { PropsAnalise } from "@/components/ads/AnaliseAnuncioAds";

const LOJA: Record<string, string> = { "522186766": "Ottz", "759046323": "Bumi" };
/** cores das séries validadas (claro × escuro) com o validador de paleta; texto sempre nos tokens de texto */
const CORES = {
  claro: { receita: "#2a5fd0", gasto: "#d1620f", roas: "#b8388f", tinta: "#22252e", empate: "#b8322a", grade: "#e4e1da", eixo: "#6b6f7a", fundo: "#ffffff" },
  escuro: { receita: "#5b8cf0", gasto: "#d9702e", roas: "#d65fb0", tinta: "#f1f1f4", empate: "#ff8a7a", grade: "#3a3a44", eixo: "#b4b4bf", fundo: "#26262d" },
};
const TOM_ICONE = { ruim: AlertTriangle, atencao: TrendingDown, oportunidade: Lightbulb, info: Info } as const;
const TOM_COR: Record<string, { fundo: string; icone: string }> = {
  ruim: { fundo: "var(--pm-rs)", icone: "var(--pm-r)" }, atencao: { fundo: "var(--pm-ams)", icone: "var(--pm-am)" },
  oportunidade: { fundo: "var(--pm-gs)", icone: "var(--pm-g)" }, info: { fundo: "var(--pm-s2)", icone: "var(--pm-t3)" },
};
const n2 = (v: number, c = 2) => v.toLocaleString("pt-BR", { minimumFractionDigits: c, maximumFractionDigits: c });
const ddmm = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
const sec = { padding: "20px 0", borderBottom: "1px solid var(--pm-b)" } as const;

export function AnaliseAnuncioShopee({ shopId, campaignId, nome, onFechar, periodo, topo }: PropsAnalise) {
  const [range, setRange] = useState<PeriodRange>(() => periodo ?? resolveRange("last30", undefined, undefined));
  const [novaMeta, setNovaMeta] = useState<number | null>(null);
  const [tema] = useTema();
  const C = tema === "escuro" ? CORES.escuro : CORES.claro;

  const q = useQuery({
    queryKey: ["ads-analise", "shopee", String(shopId ?? ""), String(campaignId), "", range.from, range.to],
    staleTime: 5 * 60_000, placeholderData: (anterior) => anterior,
    queryFn: async (): Promise<Analise> => {
      const { data, error } = await supabaseExternal.rpc("ads_analise_anuncio", { p_shop: Number(shopId), p_campaign: String(campaignId), p_dias: 30, p_de: range.from, p_ate: range.to });
      if (error) throw error;
      return data as Analise;
    },
  });
  const a = q.data;
  const itemId = a?.item_id ?? null;
  const linkQ = useQuery({
    queryKey: ["ads-analise-link", "shopee-v2", String(shopId ?? ""), itemId ?? ""],
    enabled: !!itemId, staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data } = await supabaseExternal.from("shopee_anuncios").select("sku_pai, imagem_url").eq("shop_id", Number(shopId)).eq("item_id", Number(itemId)).maybeSingle();
      const d = data as { sku_pai: string | null; imagem_url: string | null } | null;
      return { sku: d?.sku_pai ?? null, foto: d?.imagem_url ?? null, url: `https://shopee.com.br/product/${shopId}/${itemId}` };
    },
  });
  const cfgQ = useShopeeAdsConfig([{ campaign_id: campaignId, shop_id: shopId ?? null }]);
  const cfg = cfgQ.data?.porCampanha.get(String(campaignId));
  const impulsionado = !!(itemId && cfgQ.data?.impulsionados.has(String(itemId)));

  const skuIa = linkQ.data?.sku ?? (a?.skus?.length === 1 ? a.skus[0] : null);
  const empresaIa = Number(shopId) === 759046323 ? "svl" : "ottz";
  const per = a?.resumo.periodo; const ant = a?.resumo.anterior; const u7 = a?.resumo.u7;
  const eq = a?.margem.roas_equilibrio ?? null; const minMeta = a?.margem.meta_minima ?? null;
  const metaHoje = cfg?.roas_target ?? a?.config?.roas_target ?? null;
  const orcHoje = cfg?.budget ?? a?.config?.budget ?? null;
  const status = cfg?.status ?? a?.config?.status ?? null;
  const loja = LOJA[String(shopId ?? "")] ?? "Shopee";

  // mudanças dentro do período, numeradas em ordem de data, para marcar nos gráficos
  const marcas = useMemo(() => {
    if (!a || !per) return { porDia: new Map<string, string>(), porIndice: new Map<number, number>() };
    const dentro = a.mudancas.map((m, i) => ({ i, dia: isoBRT(m.quando) })).filter((m) => m.dia >= per.de && m.dia <= per.ate)
      .sort((p, q2) => (p.dia < q2.dia ? -1 : p.dia > q2.dia ? 1 : 0));
    const porIndice = new Map<number, number>(); const porDia = new Map<string, string>();
    dentro.forEach((m, k) => { porIndice.set(m.i, k + 1); porDia.set(m.dia, porDia.has(m.dia) ? `${porDia.get(m.dia)},${k + 1}` : String(k + 1)); });
    return { porDia, porIndice };
  }, [a, per]);
  const serie = (a?.dias ?? []).map((d) => ({ ...d, rotulo: dm(d.data), semVenda: d.gasto > 0 && d.receita === 0 }));
  const roasMax = Math.max(20, ...serie.map((d) => d.roas ?? 0), (metaHoje ?? 0) * 1.1);
  const eixoR = eixoRedondo(Math.max(0, ...serie.map((d) => Math.max(d.receita, d.gasto))));

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onFechar(); }}>
      <DialogContent className="pm-ui gz-ui block max-w-[1160px] w-[calc(100vw-16px)] max-h-[94vh] overflow-y-auto overflow-x-hidden p-0" style={{ background: "var(--pm-s)", color: "var(--pm-t)" }}>
        {/* cabeçalho */}
        <div style={{ display: "flex", gap: 16, alignItems: "flex-start", padding: "20px 48px 16px 24px" }} className="max-sm:!pl-4">
          <Foto src={linkQ.data?.foto ?? null} />
          <div style={{ minWidth: 0 }}>
            <DialogTitle style={{ margin: 0, fontSize: 18, lineHeight: "25px", fontWeight: 600, textWrap: "balance" } as React.CSSProperties}>{a?.nome ?? nome}</DialogTitle>
            <DialogDescription asChild>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", alignItems: "center", marginTop: 6, fontSize: 13, color: "var(--pm-t2)" }}>
                <SeloSituacao status={status} />
                {impulsionado && <span className="gz-status"><i style={{ background: "var(--pm-a)" }} />Impulsionado</span>}
                <span>Análise do anúncio · Shopee · {loja}</span>
                {a?.skus?.length ? <span>SKU {a.skus.join(", ")}</span> : null}
                {itemId && <span>Item {itemId}</span>}
                <span>Campanha {String(campaignId)}</span>
              </div>
            </DialogDescription>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", marginTop: 6, fontSize: 13 }}>
              {skuIa && (
                <Link to="/ia/gerar" search={{ sku: skuIa, canal: "shopee", empresa: empresaIa }} onClick={onFechar} style={linkSt}>
                  <Sparkles className="h-3.5 w-3.5" /> Abrir em IA · Anúncios
                </Link>
              )}
              {itemId && <a href={`https://shopee.com.br/product/${shopId}/${itemId}`} target="_blank" rel="noreferrer" style={linkSt}><ExternalLink className="h-3.5 w-3.5" /> Ver o anúncio na Shopee</a>}
            </div>
          </div>
        </div>

        {topo && <div style={{ padding: "0 24px 12px" }}>{topo}</div>}

        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 12px", alignItems: "center", padding: "10px 24px", borderBlock: "1px solid var(--pm-b)", background: "var(--pm-s2)", fontSize: 12.5, color: "var(--pm-t3)" }} className="max-sm:!px-4">
          <DashboardPeriodFilter value={range} onChange={setRange} />
          {per && <span>Período {dm(per.de)} a {dm(per.ate)}{ant ? ` · comparado com ${dm(ant.de)} a ${dm(ant.ate)}` : ""}</span>}
          {q.isFetching && !q.isLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label="Atualizando" />}
        </div>

        {q.isLoading ? (
          <div style={{ padding: "64px 0", textAlign: "center", color: "var(--pm-t3)" }}><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Calculando…</div>
        ) : q.isError || !a?.ok ? (
          <div style={{ padding: 24, color: "var(--pm-r)" }}>Não consegui analisar: {(q.error as Error)?.message ?? a?.erro}</div>
        ) : (
          <div style={{ opacity: q.isFetching ? 0.6 : 1, transition: "opacity .15s" }}>
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-x-7 px-4 sm:px-6">
              {/* situação */}
              <section style={sec} className="lg:col-start-1 lg:row-start-1 min-w-0">
                <Situacao a={a} eq={eq} minMeta={minMeta} metaHoje={metaHoje} novaMeta={novaMeta} />
              </section>

              {/* ajustar */}
              <aside className="lg:col-start-2 lg:row-start-1 lg:row-span-4 lg:self-start lg:sticky lg:top-4 my-5"
                style={{ border: "1px solid var(--pm-bc)", borderRadius: 12, padding: 16 }} aria-labelledby="ajustar-titulo">
                <Ajustar key={`${shopId}-${campaignId}`} cfg={cfg} carregando={cfgQ.isLoading} erroCfg={cfgQ.error as Error | null}
                  metaHoje={metaHoje} orcHoje={orcHoje} eq={eq} minMeta={minMeta} u7={u7} onMeta={setNovaMeta} />
              </aside>

              {/* números */}
              <section style={sec} className="lg:col-start-1 lg:row-start-2 min-w-0">
                <h2 className="gz-h2" style={{ marginBottom: 12 }}>Resultado do período</h2>
                <Numeros a={a} />
              </section>

              {/* dia a dia */}
              <section style={sec} className="lg:col-start-1 lg:row-start-3 min-w-0">
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "4px 16px", alignItems: "baseline" }}>
                  <h2 className="gz-h2">Dia a dia</h2>
                  <span className="gz-nota">Passe o mouse ou toque no gráfico para ver o dia. Os valores também estão na tabela.</span>
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, margin: "14px 0 2px" }}>Investimento e receita (R$)</div>
                <Legenda itens={[{ cor: C.receita, nome: "Receita do ADS" }, { cor: C.gasto, nome: "Investimento" }]} />
                <div style={{ height: 180 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={serie} syncId="analise-ads-shopee" margin={{ top: 22, right: 8, left: 0, bottom: 0 }} barGap={2}>
                      <CartesianGrid vertical={false} stroke={C.grade} />
                      <XAxis dataKey="rotulo" tick={{ fontSize: 11, fill: C.eixo }} tickLine={false} axisLine={{ stroke: C.grade }} minTickGap={18} />
                      <YAxis tick={{ fontSize: 11, fill: C.eixo }} width={44} tickLine={false} axisLine={false} domain={[0, eixoR[eixoR.length - 1]]} ticks={eixoR}
                        tickFormatter={(v) => Number(v).toLocaleString("pt-BR")} />
                      <Tooltip content={<DicaDia />} cursor={{ fill: "var(--pm-hv)" }} />
                      {[...marcas.porDia].map(([dia, num]) => (
                        <ReferenceLine key={dia} x={dm(dia)} stroke={C.eixo} label={<Marca texto={num} cor={C.tinta} fundo={C.fundo} />} />
                      ))}
                      <Bar dataKey="receita" name="Receita do ADS" fill={C.receita} radius={[3, 3, 0, 0]} maxBarSize={10} isAnimationActive={false} />
                      <Bar dataKey="gasto" name="Investimento" fill={C.gasto} radius={[3, 3, 0, 0]} maxBarSize={10} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, margin: "14px 0 2px" }}>ROAS por dia</div>
                <Legenda itens={[{ cor: C.roas, nome: "ROAS do dia", forma: "bola" }, { cor: C.roas, nome: "gastou e não vendeu", forma: "vazia" },
                  { cor: C.tinta, nome: "Meta", forma: "linha" }, ...(eq != null ? [{ cor: C.empate, nome: `Empate (${n2(eq)})`, forma: "linha" as const }] : [])]} />
                <div style={{ height: 200 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={serie} syncId="analise-ads-shopee" margin={{ top: 22, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid vertical={false} stroke={C.grade} />
                      <XAxis dataKey="rotulo" tick={{ fontSize: 11, fill: C.eixo }} tickLine={false} axisLine={{ stroke: C.grade }} minTickGap={18} />
                      <YAxis tick={{ fontSize: 11, fill: C.eixo }} width={44} tickLine={false} axisLine={false} domain={[0, Math.ceil(roasMax / 5) * 5]} />
                      <Tooltip content={<DicaDia />} cursor={{ stroke: "var(--pm-a)", strokeWidth: 1 }} />
                      {[...marcas.porDia].map(([dia, num]) => (
                        <ReferenceLine key={dia} x={dm(dia)} stroke={C.eixo} label={<Marca texto={num} cor={C.tinta} fundo={C.fundo} />} />
                      ))}
                      {eq != null && <ReferenceLine y={eq} stroke={C.empate} strokeWidth={2} />}
                      <Line dataKey="meta" name="Meta" type="stepAfter" stroke={C.tinta} strokeWidth={2} dot={false} activeDot={false} connectNulls={false} isAnimationActive={false} />
                      <Line dataKey="roas" name="ROAS" stroke="transparent" isAnimationActive={false} activeDot={false}
                        dot={(p: { cx?: number; cy?: number; index?: number; payload?: { semVenda: boolean; roas: number | null } }) => {
                          if (p.cx == null || p.cy == null || p.payload?.roas == null) return <g key={`r${p.index}`} />;
                          const vazia = p.payload.semVenda;
                          return <circle key={`r${p.index}`} cx={p.cx} cy={p.cy} r={vazia ? 3.5 : 4.5} fill={vazia ? C.fundo : C.roas} stroke={vazia ? C.roas : C.fundo} strokeWidth={2} />;
                        }} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
                {marcas.porDia.size > 0 && <p className="gz-nota" style={{ margin: "6px 0 0" }}>Os números nos gráficos marcam as mudanças da lista abaixo.</p>}
              </section>

              {/* mudanças */}
              <section style={{ ...sec, borderBottom: 0 }} className="lg:col-start-1 lg:row-start-4 min-w-0">
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "4px 16px", alignItems: "baseline", marginBottom: 6 }}>
                  <h2 className="gz-h2">O que mudou e o que veio depois</h2>
                  <span className="gz-nota">ROAS e gasto da campanha nos 7 dias antes e depois</span>
                </div>
                <Mudancas a={a} marcas={marcas.porIndice} />
              </section>
            </div>

            <Tabela dias={a.dias} eq={eq} />
            <p className="gz-nota" style={{ margin: 0, padding: "0 24px 20px" }}>
              Receita e ROAS = vendas que a Shopee atribui ao ADS; os últimos ~4 dias ainda podem mudar (a Shopee reatribui vendas).
              Empate = 100 ÷ margem de contribuição sem ADS (30 dias): abaixo dele, o ADS custa mais do que a margem paga.
              Margem depois do ADS = margem das vendas do anúncio − todo o ADS do anúncio, inclusive dos dias sem venda.
              Orçamento com * = valor registrado no dia pelo sync (aproximado). Meta de dias antes de 20/10/2026: sem registro (a Shopee não informa).
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const linkSt = { display: "inline-flex", alignItems: "center", gap: 5, color: "var(--pm-at)", fontWeight: 500, textDecoration: "underline", textUnderlineOffset: 3 } as const;

/** marcas do eixo em números redondos (0, 100, 200…) cobrindo o maior valor */
function eixoRedondo(max: number): number[] {
  if (!(max > 0)) return [0, 10];
  const bruto = max / 4; const pot = 10 ** Math.floor(Math.log10(bruto));
  const passo = [1, 2, 2.5, 5, 10].map((m) => m * pot).find((p) => p >= bruto) ?? 10 * pot;
  const n = Math.ceil(max / passo);
  return Array.from({ length: n + 1 }, (_, i) => Math.round(i * passo * 100) / 100);
}

/** dia (America/Sao_Paulo) de um instante */
function isoBRT(instante: string) {
  return new Date(instante).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

function Foto({ src }: { src: string | null }) {
  const [erro, setErro] = useState(false);
  const st = { width: 64, height: 64, borderRadius: 10, border: "1px solid var(--pm-b)", flex: "none", objectFit: "cover", background: "var(--pm-s2)" } as const;
  return src && !erro ? <img src={src} alt="" style={st} onError={() => setErro(true)} /> : <div style={st} aria-hidden="true" />;
}

function SeloSituacao({ status }: { status: string | null }) {
  if (!status) return null;
  const ativa = status === "ongoing"; const pausada = status === "paused";
  return <span className="gz-status"><i style={{ background: ativa ? "var(--pm-g)" : pausada ? "var(--pm-am)" : "var(--pm-t3)" }} />{ativa ? "Ativa" : pausada ? "Pausada" : status}</span>;
}

function Legenda({ itens }: { itens: { cor: string; nome: string; forma?: "bola" | "vazia" | "linha" }[] }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", fontSize: 12.5, color: "var(--pm-t2)" }}>
      {itens.map((i) => (
        <span key={i.nome} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <i aria-hidden="true" style={i.forma === "linha" ? { width: 16, height: 2, background: i.cor }
            : i.forma === "vazia" ? { width: 10, height: 10, borderRadius: "50%", border: `2px solid ${i.cor}` }
            : { width: 10, height: 10, borderRadius: i.forma === "bola" ? "50%" : 3, background: i.cor }} />
          {i.nome}
        </span>
      ))}
    </div>
  );
}

function Marca({ texto, cor, fundo, viewBox }: { texto: string; cor: string; fundo: string; viewBox?: { x?: number; y?: number } }) {
  const cx = viewBox?.x ?? 0; const cy = (viewBox?.y ?? 0) - 11; const r = texto.length > 1 ? 11 : 8;
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill={cor} />
      <text x={cx} y={cy + 4} textAnchor="middle" fontSize={10.5} fontWeight={600} fill={fundo}>{texto}</text>
    </g>
  );
}

function DicaDia({ active, payload }: { active?: boolean; payload?: { payload: Dia & { rotulo: string } }[] }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  const linhas: [string, string][] = [
    ["Investimento", formatBRL(d.gasto)], ["Receita do ADS", formatBRL(d.receita)], ["ROAS", d.roas == null ? "sem gasto" : n2(d.roas)],
    ["Pedidos do ADS", String(d.pedidos)], ["Meta", d.meta == null ? "sem registro" : n2(d.meta, 1)], ["Orçamento", textoOrcamento(d.orcamento)],
    ["Cliques", d.cliques.toLocaleString("pt-BR")], ["Impressões", d.impressoes.toLocaleString("pt-BR")],
  ];
  return (
    <div style={{ background: "var(--pm-s)", border: "1px solid var(--pm-bc)", borderRadius: 10, boxShadow: "var(--pm-shm)", padding: "10px 12px", fontSize: 12.5, lineHeight: "19px", minWidth: 180, color: "var(--pm-t)" }}>
      <b>{d.rotulo}</b>
      {linhas.map(([r, v]) => <div key={r} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}><span style={{ color: "var(--pm-t3)" }}>{r}</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{v}</b></div>)}
    </div>
  );
}

// ─────────────────────────────────────────────────────── situação dos últimos 7 dias
function Situacao({ a, eq, minMeta, metaHoje, novaMeta }: { a: Analise; eq: number | null; minMeta: number | null; metaHoje: number | null; novaMeta: number | null }) {
  const u7 = a.resumo.u7;
  // janela do diagnóstico no banco: os 7 dias completos até ontem
  const fim = new Date(); fim.setDate(fim.getDate() - 1); const ini = new Date(fim); ini.setDate(ini.getDate() - 6);
  const janela = `De ${ddmm(ini)} a ${ddmm(fim)}`;
  let titulo: string; let frase: string;
  if (!(u7.gasto > 0)) { titulo = "Sem investimento nos últimos 7 dias"; frase = `${janela} a campanha não gastou.`; }
  else if (eq == null) { titulo = "Sem margem calculada: não dá para saber o empate"; frase = `${janela}, cada R$ 1 investido trouxe R$ ${n2(u7.roas ?? 0)} em vendas.`; }
  else {
    const r = u7.roas ?? 0;
    titulo = r < eq ? "O ADS está abaixo do empate nos últimos 7 dias" : minMeta != null && r < minMeta ? "O ADS empata, mas com pouca folga" : "O ADS está se pagando nos últimos 7 dias";
    frase = `${janela}, cada R$ 1 investido trouxe R$ ${n2(r)} em vendas. Para o ADS se pagar, precisa trazer R$ ${n2(eq)}.`;
  }
  const escala = u7.gasto > 0 && (eq != null || metaHoje != null);
  const max = Math.max(u7.roas ?? 0, eq ?? 0, minMeta ?? 0, metaHoje ?? 0, novaMeta ?? 0) * 1.12 || 1;
  const p = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  const marcas: { v: number; cor: string; nome: string; alto?: boolean }[] = [
    ...(eq != null ? [{ v: eq, cor: "var(--pm-r)", nome: "Empate" }] : []),
    ...(minMeta != null ? [{ v: minMeta, cor: "var(--pm-am)", nome: "Meta mínima" }] : []),
    ...(metaHoje != null ? [{ v: metaHoje, cor: "var(--pm-t)", nome: "Meta hoje" }] : []),
    ...(novaMeta != null && novaMeta !== metaHoje ? [{ v: novaMeta, cor: "var(--pm-a)", nome: "Nova meta", alto: true }] : []),
  ];
  return (
    <>
      <h2 style={{ margin: 0, fontSize: 20, lineHeight: "27px", fontWeight: 600, textWrap: "balance", maxWidth: "36ch" } as React.CSSProperties}>{titulo}</h2>
      <p style={{ margin: "6px 0 0", maxWidth: "62ch", color: "var(--pm-t2)" }}>{frase}</p>
      {escala && (
        <div style={{ marginTop: 18 }}>
          <div role="img" aria-label={`ROAS em 7 dias ${n2(u7.roas ?? 0)}; ${marcas.map((m) => `${m.nome} ${n2(m.v, m.nome === "Empate" ? 2 : 1)}`).join("; ")}`}
            style={{ position: "relative", height: 10, borderRadius: 5, background: "var(--pm-s2)", border: "1px solid var(--pm-b)", margin: "10px 0 14px" }}>
            <b style={{ position: "absolute", left: -1, top: -1, bottom: -1, width: p(u7.roas ?? 0), borderRadius: 5, background: "var(--pm-st3)" }} />
            {marcas.map((m) => (
              <i key={m.nome} style={{ position: "absolute", top: m.alto ? -11 : -7, bottom: m.alto ? -11 : -7, left: p(m.v), width: 3, marginLeft: -1.5, borderRadius: 2, background: m.cor, boxShadow: "0 0 0 2px var(--pm-s)" }} />
            ))}
          </div>
          <ul style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", fontSize: 13, color: "var(--pm-t2)", margin: 0, padding: 0, listStyle: "none" }}>
            <li style={{ display: "inline-flex", gap: 7, alignItems: "center" }}><s style={{ width: 14, height: 8, borderRadius: 2, background: "var(--pm-st3)" }} />ROAS em 7 dias <b style={{ color: "var(--pm-t)" }}>{n2(u7.roas ?? 0)}</b></li>
            {marcas.map((m) => (
              <li key={m.nome} style={{ display: "inline-flex", gap: 7, alignItems: "center" }}><s style={{ width: 3, height: 14, borderRadius: 2, background: m.cor }} />{m.nome} <b style={{ color: "var(--pm-t)" }}>{n2(m.v, m.nome === "Empate" ? 2 : 1)}</b></li>
            ))}
          </ul>
        </div>
      )}
      {a.diagnostico.length > 0 ? (
        <ul style={{ listStyle: "none", margin: "16px 0 0", padding: 0, display: "grid", gap: 8 }}>
          {a.diagnostico.map((d, i) => {
            const Ic = TOM_ICONE[d.tom] ?? Info; const cor = TOM_COR[d.tom] ?? TOM_COR.info;
            return (
              <li key={i} style={{ display: "grid", gridTemplateColumns: "20px 1fr", gap: 10, padding: "10px 12px", borderRadius: 10, background: cor.fundo }}>
                <Ic className="h-5 w-5" style={{ color: cor.icone }} aria-hidden="true" />
                <div>
                  <strong style={{ display: "block", fontWeight: 600 }}>{d.titulo}</strong>
                  <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>{d.texto}</span>
                  {d.acao && <span style={{ display: "block", fontSize: 13, fontWeight: 500, marginTop: 4 }}>→ {d.acao}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      ) : <p className="gz-nota" style={{ margin: "14px 0 0" }}>Nada fora do normal nos últimos 7 dias.</p>}
      <p className="gz-nota" style={{ margin: "10px 0 0" }}>
        O diagnóstico usa sempre os últimos 7 dias completos ({formatBRL(u7.gasto)} investidos, {u7.pedidos} {u7.pedidos === 1 ? "pedido" : "pedidos"}), mesmo que você escolha outro período.
      </p>
    </>
  );
}

// ─────────────────────────────────────────────────────── números do período
function Numeros({ a }: { a: Analise }) {
  const per = a.resumo.periodo; const ant = a.resumo.anterior; const u7 = a.resumo.u7;
  const base = per ?? { gasto: u7.gasto, receita: u7.receita, roas: u7.roas, pedidos: u7.pedidos, margem_pos_ads: null } as NonNullable<typeof per>;
  const comp = (atual: number, antes: number | undefined, inverso = false) => {
    if (antes == null) return null;
    const v = varPct(atual, antes);
    if (v == null) return `antes ${formatBRL(antes)}`;
    const bom = v === 0 ? null : (v > 0) !== inverso;
    return <><span style={{ color: bom == null ? undefined : bom ? "var(--pm-g)" : "var(--pm-r)" }}>{v > 0 ? "+" : ""}{v}%</span> (antes {formatBRL(antes)})</>;
  };
  const mpa = base.margem_pos_ads; const semCusto = per?.dias_sem_custo ?? 0;
  const direto = per?.pedidos_direto; const outros = direto != null ? base.pedidos - direto : 0;
  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-3" style={{ gap: "18px 20px" }}>
        <Kpi rot="Investimento" val={formatBRL(base.gasto)} sub={comp(base.gasto, ant?.gasto, true)} />
        <Kpi rot="Receita do ADS" val={formatBRL(base.receita)} sub={comp(base.receita, ant?.receita)} />
        <Kpi rot="ROAS" val={base.roas != null ? n2(base.roas) : "—"} sub={ant?.roas != null ? `antes ${n2(ant.roas)}` : null} />
        <Kpi rot="Pedidos do ADS" val={String(base.pedidos)}
          sub={<>{ant ? `antes ${ant.pedidos}` : ""}{direto != null && outros > 0 ? `${ant ? " · " : ""}${direto} deste anúncio` : ""}</>} />
        <Kpi rot={semCusto > 0 ? "Margem depois do ADS (parcial)" : "Margem depois do ADS"} val={mpa != null ? formatBRL(mpa) : "—"} neg={mpa != null && mpa < 0}
          sub={<>
            {per?.margem != null && per.gasto_item != null ? `margem de ${formatBRL(per.margem)} − ADS de ${formatBRL(per.gasto_item)}` : ""}
            {semCusto > 0 && <span style={{ display: "block", color: "var(--pm-am)" }}>{semCusto} {semCusto === 1 ? "dia com venda sem custo cadastrado ficou" : "dias com venda sem custo cadastrado ficaram"} de fora</span>}
            {ant?.margem_pos_ads != null && <span style={{ display: "block" }}>antes {formatBRL(ant.margem_pos_ads)}</span>}
          </>} />
        <Kpi rot="Venda total do anúncio" val={per?.venda_total != null ? formatBRL(per.venda_total) : "—"}
          sub={a.margem.mc_pct != null ? `margem sem ADS de ${String(a.margem.mc_pct).replace(".", ",")}% (30 dias)` : "sem margem calculada"} />
      </div>
      {direto != null && outros > 0 && (
        <p className="gz-nota" style={{ margin: "14px 0 0" }}>
          A receita do ADS inclui compras de outros produtos da loja que a Shopee credita à campanha: foram {outros} dos {base.pedidos} pedidos.
          Por isso um ROAS perto do empate ainda pode dar prejuízo neste anúncio.
        </p>
      )}
    </>
  );
}

function Kpi({ rot, val, sub, neg }: { rot: string; val: string; sub?: ReactNode; neg?: boolean }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 13, color: "var(--pm-t3)" }}>{rot}</div>
      <div style={{ fontSize: 22, lineHeight: "30px", fontWeight: 600, whiteSpace: "nowrap", color: neg ? "var(--pm-r)" : undefined }}>{val}</div>
      {sub ? <div style={{ fontSize: 12.5, lineHeight: "18px", color: "var(--pm-t3)" }}>{sub}</div> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────── mudanças
function Mudancas({ a, marcas }: { a: Analise; marcas: Map<number, number> }) {
  if (a.mudancas.length === 0) {
    return <p className="gz-nota" style={{ margin: 0 }}>Nenhuma alteração registrada. O registro começou em {a.config?.primeira_vez ? new Date(a.config.primeira_vez).toLocaleDateString("pt-BR") : "20/10/2026"} (a Shopee não informa alterações passadas).</p>;
  }
  return (
    <>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {a.mudancas.map((m, i) => {
          const num = marcas.get(i);
          const origem = m.origem === "app" ? `Pelo sistema${m.quem ? ` (${m.quem})` : ""}`
            : m.origem === "retrato" ? "Visto no retrato diário (mudou entre a véspera e este dia)"
            : m.aproximada ? "Registro diário (data aproximada)" : "No painel da Shopee ou automático";
          const mede = (m.campo === "roas_target" || m.campo === "budget" || m.tipo === "anuncio") && m.antes;
          return (
            <li key={i} className="grid grid-cols-[70px_minmax(0,1fr)] sm:grid-cols-[70px_minmax(0,1fr)_minmax(0,230px)]" style={{ gap: "4px 14px", padding: "12px 0", borderTop: i ? "1px solid var(--pm-b)" : 0, fontSize: 13.5 }}>
              <span style={{ fontWeight: 600, display: "flex", gap: 6, alignItems: "flex-start", fontVariantNumeric: "tabular-nums" }}>
                {new Date(m.quando).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}
                {num != null && <span aria-label={`marca ${num} nos gráficos`} style={{ flex: "none", display: "inline-grid", placeItems: "center", width: 18, height: 18, borderRadius: "50%", background: "var(--pm-t)", color: "var(--pm-s)", fontSize: 11 }}>{num}</span>}
              </span>
              <span>
                {m.tipo === "anuncio" ? <span style={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: ".04em", color: "var(--pm-t3)", marginRight: 6 }}>anúncio</span> : null}
                {CAMPO[m.campo] ?? m.campo}{m.tipo === "anuncio" && m.descricao ? `: ${m.descricao}` : ""}
                {(m.de != null || m.para != null) && m.campo !== "descricao" && m.campo !== "anuncio_criado" && (
                  <>: {fmtCampo(m.campo, m.de)} → <b>{fmtCampo(m.campo, m.para)}</b></>
                )}
                <span style={{ display: "block", fontSize: 12.5, color: "var(--pm-t3)" }}>
                  {new Date(m.quando).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · {origem}
                </span>
              </span>
              <span className="col-start-2 sm:col-start-3" style={{ fontSize: 12.5, lineHeight: "18px", color: "var(--pm-t2)" }}>
                {mede ? (m.depois?.dias ? <>
                  ROAS {x(m.antes?.roas)}{m.antes?.dias && m.antes.dias < 7 ? ` (${m.antes.dias} dias)` : ""} → <b style={{ color: "var(--pm-t)" }}>{x(m.depois?.roas)}</b>{m.depois.dias < 7 ? ` (${m.depois.dias} dias)` : ""}<br />
                  Gasto {formatBRL(m.antes?.gasto ?? 0)} → <b style={{ color: "var(--pm-t)" }}>{formatBRL(m.depois?.gasto ?? 0)}</b>
                </> : "Ainda sem dias para medir o depois") : null}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="gz-nota" style={{ margin: "8px 0 0" }}>A comparação mostra o que aconteceu depois. Não prova que a mudança foi a causa.</p>
    </>
  );
}

// ─────────────────────────────────────────────────────── tabela por dia
function Tabela({ dias, eq }: { dias: Dia[]; eq: number | null }) {
  const linhas = [...dias].reverse().filter((d) => d.gasto > 0 || d.receita > 0 || d.meta != null);
  const th = { color: "var(--pm-t3)", fontWeight: 500, fontSize: 12.5, borderBottom: "1px solid var(--pm-b)", padding: 8, textAlign: "right", whiteSpace: "nowrap" } as const;
  const td = { padding: "7px 8px", borderBottom: "1px solid var(--pm-b)", textAlign: "right", whiteSpace: "nowrap" } as const;
  return (
    <details className="group px-4 sm:px-6" style={{ borderTop: "1px solid var(--pm-b)" }}>
      <summary className="flex flex-wrap items-center gap-2.5 cursor-pointer list-none py-4 [&::-webkit-details-marker]:hidden" style={{ fontWeight: 600 }}>
        <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" aria-hidden="true" />
        Tabela por dia <span className="gz-nota" style={{ fontWeight: 400 }}>{linhas.length} dias com dados, com impressões e cliques</span>
      </summary>
      <div style={{ overflowX: "auto", marginBottom: 16 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
          <thead><tr>
            <th style={{ ...th, textAlign: "left", paddingLeft: 0 }}>Dia</th><th style={th}>Impressões</th><th style={th}>Cliques</th><th style={th}>Investimento</th>
            <th style={th}>Receita ADS</th><th style={th}>Pedidos</th><th style={th}>ROAS</th><th style={th}>Meta</th><th style={th}>Orçamento (uso)</th>
            <th style={th} title="Venda total do anúncio (todas as campanhas e orgânico)">Venda do anúncio</th>
            <th style={th} title="Margem das vendas do anúncio menos todo o ADS dele no dia">Margem depois do ADS</th>
          </tr></thead>
          <tbody>
            {linhas.map((d) => {
              const abaixoEq = d.roas != null && eq != null && d.roas < eq;
              const abaixoMeta = d.meta != null && d.roas != null && d.roas < d.meta;
              return (
                <tr key={d.data}>
                  <td style={{ ...td, textAlign: "left", paddingLeft: 0 }}>{dm(d.data)}</td>
                  <td style={td}>{d.impressoes.toLocaleString("pt-BR")}</td>
                  <td style={td}>{d.cliques.toLocaleString("pt-BR")}</td>
                  <td style={td}>{formatBRL(d.gasto)}</td>
                  <td style={td}>{formatBRL(d.receita)}</td>
                  <td style={td} title={d.pedidos_direto != null ? `${d.pedidos_direto} deste anúncio` : undefined}>{d.pedidos}</td>
                  <td style={{ ...td, fontWeight: 600, color: abaixoEq ? "var(--pm-r)" : abaixoMeta ? "var(--pm-am)" : undefined }}>{d.roas == null ? "—" : n2(d.roas)}</td>
                  <td style={{ ...td, color: "var(--pm-t3)" }} title={d.meta_aproximada ? "do registro diário da campanha (aproximado)" : ""}>
                    {d.meta != null ? <>{d.meta_aproximada ? "≈" : ""}{n2(d.meta, 1)}</> : <span title="A Shopee não informa a meta de dias passados; o registro começou em 20/10/2026">sem registro</span>}
                  </td>
                  <td style={{ ...td, color: "var(--pm-t3)" }} title={d.orcamento_aproximado ? "valor registrado pelo sync do dia (aproximado)" : ""}>
                    {textoOrcamento(d.orcamento)}{d.uso_orcamento != null ? ` · ${d.uso_orcamento}%` : ""}{d.orcamento_aproximado ? "*" : ""}
                  </td>
                  <td style={td}>{d.venda_total != null ? formatBRL(d.venda_total) : "—"}</td>
                  <td style={{ ...td, color: d.margem_pos_ads != null && d.margem_pos_ads < 0 ? "var(--pm-r)" : d.sem_custo ? "var(--pm-am)" : undefined }}>
                    {d.sem_custo ? "sem custo" : d.margem_pos_ads != null ? formatBRL(d.margem_pos_ads) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

// ─────────────────────────────────────────────────────── ajustar campanha (meta de ROAS e orçamento)
interface Troca { campo: string; de: number | string | null; para: number | string | null }
interface Resultado { campo: string; ok: boolean; erro: string | null; mensagem: string | null }

function Ajustar({ cfg, carregando, erroCfg, metaHoje, orcHoje, eq, minMeta, u7, onMeta }: {
  cfg: (CampanhaConfig & { loja: string }) | undefined; carregando: boolean; erroCfg: Error | null;
  metaHoje: number | null; orcHoje: number | null; eq: number | null; minMeta: number | null;
  u7: Analise["resumo"]["u7"] | undefined; onMeta: (v: number | null) => void;
}) {
  const qc = useQueryClient();
  const [meta, setMeta] = useState(""); const [orc, setOrc] = useState("");
  const [fase, setFase] = useState<"editar" | "conferindo" | "conferido" | "enviando" | "feito">("editar");
  const [trocas, setTrocas] = useState<Troca[]>([]);
  const [pendencias, setPendencias] = useState<string[]>([]);
  const [resultados, setResultados] = useState<Resultado[] | null>(null);
  const [erro, setErro] = useState("");
  const [mexeu, setMexeu] = useState(false);

  // preenche com os valores de hoje enquanto a pessoa não digitou nada
  useEffect(() => {
    if (mexeu || !cfg) return;
    setMeta(cfg.roas_target != null ? n2(Number(cfg.roas_target), 1) : "");
    setOrc(cfg.budget != null ? n2(Number(cfg.budget)) : "");
  }, [cfg?.roas_target, cfg?.budget, mexeu]); // eslint-disable-line react-hooks/exhaustive-deps

  const temMeta = cfg?.bidding_method === "auto";
  const metaNum = lerDecimalBR(meta, 2); const orcNum = lerReaisBR(orc);
  const metaMudou = temMeta && !!meta.trim() && metaNum !== Number(cfg?.roas_target ?? NaN);
  const orcMudou = !!orc.trim() && orcNum !== Number(cfg?.budget ?? NaN);
  const erroMeta = temMeta && meta.trim() && !(metaNum > 0) ? "Use um número com até duas casas, por exemplo 9,5." : "";
  const erroOrc = !orcMudou ? "" : Number.isNaN(orcNum) ? "Use 60,00 ou 1.500,00." : orcNum < ORCAMENTO_MINIMO_SHOPEE ? "A Shopee pede pelo menos R$ 15,00 por dia." : "";
  const valido = !erroMeta && !erroOrc && (metaMudou || orcMudou);

  useEffect(() => { onMeta(temMeta && metaNum > 0 ? metaNum : null); }, [metaNum, temMeta]); // eslint-disable-line react-hooks/exhaustive-deps

  const corpo = () => ({
    modulo: "editar", loja: cfg!.loja, campaign_id: cfg!.campaign_id,
    ...(metaMudou ? { roas_target: metaNum } : {}),
    ...(orcMudou ? { budget: orcNum } : {}),
  });
  const rotulo = (c: string) => (c === "budget" ? "Orçamento por dia" : c === "roas_target" ? "Meta de ROAS" : c);
  const valor = (c: string, v: number | string | null) => (v == null ? "—" : c === "budget" ? textoOrcamento(Number(v)) : n2(Number(v), 1));
  const editar = (f: (s: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    f(e.target.value); setMexeu(true);
    if (fase !== "editar") { setFase("editar"); setTrocas([]); setResultados(null); }
    setPendencias([]); setErro("");
  };

  async function conferir() {
    setFase("conferindo"); setErro(""); setPendencias([]);
    try {
      const r = await chamarShopeeAds(corpo());
      if (r.pendencias?.length) { setPendencias(r.pendencias as string[]); setFase("editar"); return; }
      setTrocas((r.trocas ?? []) as Troca[]); setFase("conferido");
    } catch (e) { setErro((e as Error).message); setFase("editar"); }
  }
  async function confirmar() {
    setFase("enviando"); setErro("");
    try {
      const r = await chamarShopeeAds({ ...corpo(), confirmar: "1" });
      setResultados((r.resultados ?? []) as Resultado[]);
      if (r.pendencias?.length) setPendencias(r.pendencias as string[]);
      setFase("feito");
    } catch (e) {
      setErro(`${(e as Error).message}. Não deu para saber se a Shopee aplicou: os valores de hoje foram relidos, confira antes de tentar de novo.`);
      setFase("conferido");
    } finally {
      setMexeu(false);
      void qc.invalidateQueries({ predicate: (q) => /^ads/.test(String(q.queryKey[0])) });
    }
  }

  const campoSt = { display: "flex", alignItems: "center", border: "1px solid var(--pm-bc)", borderRadius: 10, background: "var(--pm-s)", marginTop: 6, height: 44, overflow: "hidden" } as const;
  const inputSt = { flex: 1, minWidth: 0, height: "100%", border: 0, background: "none", padding: "0 12px", fontSize: 18, fontWeight: 600, textAlign: "right", color: "var(--pm-t)", outline: "none" } as const;
  const dica = (texto: string, cor?: string) => texto ? <p style={{ margin: "6px 0 0", fontSize: 12.5, lineHeight: "18px", color: cor ?? "var(--pm-t3)" }}>{texto}</p> : null;

  const cabecalho = <><h2 id="ajustar-titulo" className="gz-h2">Ajustar campanha</h2><div className="gz-nota">Muda na Shopee e vale na hora</div></>;
  if (carregando && !cfg) return <>{cabecalho}<p className="gz-nota" style={{ marginTop: 14 }}><Loader2 className="h-3.5 w-3.5 animate-spin inline mr-1" />Lendo a campanha na Shopee…</p></>;
  if (!cfg) return <>{cabecalho}<p style={{ marginTop: 14, fontSize: 13, color: "var(--pm-r)" }}>Não consegui ler a campanha na Shopee{erroCfg ? `: ${erroCfg.message}` : ""}. Sem isso não dá para ajustar por aqui.</p></>;
  if (cfg.ad_type !== "manual") return <>{cabecalho}<p style={{ marginTop: 14, fontSize: 13, color: "var(--pm-t2)" }}>Campanha do tipo "{cfg.ad_type ?? "?"}": a Shopee só deixa alterar pelo sistema campanhas de anúncio de produto. Ajuste no painel da Shopee.</p></>;

  // meta: o que significa o valor digitado
  let dicaMeta = ""; let corMeta: string | undefined;
  if (erroMeta) { dicaMeta = erroMeta; corMeta = "var(--pm-r)"; }
  else if (eq != null && metaNum > 0 && metaNum < eq) { dicaMeta = `Abaixo do empate (${n2(eq)}): mesmo batendo a meta, o ADS custa mais do que a margem paga.`; corMeta = "var(--pm-r)"; }
  else if (minMeta != null && metaNum > 0 && metaNum < minMeta) { dicaMeta = `Acima do empate, mas abaixo da meta mínima (${n2(minMeta, 1)}): sobra pouca folga.`; corMeta = "var(--pm-am)"; }
  else if (eq != null) dicaMeta = `Empate ${n2(eq)}${minMeta != null ? ` e meta mínima ${n2(minMeta, 1)} (empate + 15%)` : ""}.`;
  // orçamento: está limitando ou não (últimos 7 dias)
  let dicaOrc = erroOrc;
  if (!dicaOrc && u7 && u7.gasto > 0 && orcHoje != null && orcHoje > 0) {
    const media = u7.gasto / 7; const esg = u7.dias_orcamento_esgotado ?? 0;
    dicaOrc = esg > 0 ? `O gasto chegou perto do limite (90% ou mais) em ${esg} dos últimos 7 dias.`
      : `Nos últimos 7 dias: média de ${formatBRL(media)} por dia, sem nenhum dia perto do limite. Não é o orçamento que está segurando a campanha.`;
  }

  return (
    <>
      {cabecalho}
      {temMeta ? (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
            <label htmlFor="ajuste-meta" style={{ fontWeight: 600 }}>Meta de ROAS</label>
            <span className="gz-nota">hoje <b style={{ color: "var(--pm-t)" }}>{metaHoje != null ? n2(metaHoje, 1) : "—"}</b></span>
          </div>
          <div style={{ ...campoSt, borderColor: erroMeta ? "var(--pm-r)" : "var(--pm-bc)" }}>
            <input id="ajuste-meta" inputMode="decimal" autoComplete="off" value={meta} onChange={editar(setMeta)} style={inputSt} aria-describedby="ajuste-meta-dica" />
          </div>
          <div id="ajuste-meta-dica" aria-live="polite">{dica(dicaMeta, corMeta)}</div>
          {minMeta != null && (
            <button type="button" onClick={() => { setMeta(n2(minMeta, 1)); setMexeu(true); setFase("editar"); setTrocas([]); setResultados(null); setPendencias([]); }}
              style={{ border: 0, background: "none", padding: "2px 0", color: "var(--pm-at)", fontWeight: 500, textDecoration: "underline", textUnderlineOffset: 3, cursor: "pointer", fontSize: 12.5 }}>
              Preencher com a meta mínima ({n2(minMeta, 1)})
            </button>
          )}
        </div>
      ) : <p className="gz-nota" style={{ marginTop: 14 }}>Esta campanha usa lance manual: não tem meta de ROAS.</p>}

      <div style={{ marginTop: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
          <label htmlFor="ajuste-orc" style={{ fontWeight: 600 }}>Orçamento por dia</label>
          <span className="gz-nota">hoje <b style={{ color: "var(--pm-t)" }}>{textoOrcamento(orcHoje)}</b></span>
        </div>
        <div style={{ ...campoSt, borderColor: erroOrc ? "var(--pm-r)" : "var(--pm-bc)" }}>
          <span style={{ paddingLeft: 12, color: "var(--pm-t3)" }}>R$</span>
          <input id="ajuste-orc" inputMode="decimal" autoComplete="off" value={orc} onChange={editar(setOrc)} style={inputSt} aria-describedby="ajuste-orc-dica" />
        </div>
        <div id="ajuste-orc-dica" aria-live="polite">{dica(dicaOrc, erroOrc ? "var(--pm-r)" : undefined)}</div>
      </div>

      <div aria-live="polite">
        {pendencias.length > 0 && (
          <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: "var(--pm-rs)", fontSize: 13 }}>
            <strong>A Shopee não deixa assim:</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{pendencias.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        )}
        {erro && <p role="alert" style={{ marginTop: 14, fontSize: 13, color: "var(--pm-r)" }}>{erro}</p>}
        {(fase === "conferido" || fase === "enviando") && trocas.length > 0 && (
          <div style={{ marginTop: 16, padding: 12, borderRadius: 10, background: "var(--pm-s2)" }}>
            <strong>Confira antes de enviar</strong>
            <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 6 }}>
              {trocas.map((t) => <li key={t.campo} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13.5 }}><span>{rotulo(t.campo)}</span><b style={{ fontVariantNumeric: "tabular-nums" }}>{valor(t.campo, t.de)} → {valor(t.campo, t.para)}</b></li>)}
            </ul>
            <p className="gz-nota" style={{ margin: "8px 0 0" }}>Vale na hora para o anúncio no ar.</p>
          </div>
        )}
        {fase === "feito" && resultados && (
          <div style={{ marginTop: 16, padding: 12, borderRadius: 10, background: "var(--pm-s2)" }}>
            <strong>{resultados.length && resultados.every((r) => r.ok) ? "Alteração feita e conferida" : resultados.some((r) => r.ok) ? "Só uma parte foi alterada" : "A Shopee não aceitou"}</strong>
            <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 8 }}>
              {resultados.map((r) => {
                const t = trocas.find((tt) => tt.campo === r.campo);
                return (
                  <li key={r.campo} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "2px 10px", fontSize: 13.5 }}>
                    <span>{rotulo(r.campo)}</span>
                    <b style={{ color: r.ok ? "var(--pm-g)" : "var(--pm-r)" }}>{r.ok ? "Alterado" : "Recusado"}</b>
                    <em style={{ fontStyle: "normal", fontSize: 12.5, gridColumn: "1 / -1", color: "var(--pm-t2)" }}>
                      {r.ok ? (t ? `${valor(r.campo, t.de)} → ${valor(r.campo, t.para)}` : "") : `Continua como estava. Shopee: ${r.mensagem || r.erro || "sem resposta"}`}
                    </em>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      <div style={{ display: "grid", gap: 8, marginTop: 16 }}>
        {fase === "conferido" || fase === "enviando" ? (
          <>
            <button type="button" className="gz-btn gz-btn--primary" style={{ height: 40 }} disabled={fase === "enviando"} onClick={() => void confirmar()}>
              {fase === "enviando" && <Loader2 className="h-4 w-4 animate-spin" />}Confirmar na Shopee
            </button>
            <button type="button" className="gz-btn gz-btn--outline" style={{ height: 40 }} disabled={fase === "enviando"} onClick={() => { setFase("editar"); setTrocas([]); }}>Voltar e editar</button>
          </>
        ) : fase === "feito" ? (
          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 40 }} onClick={() => { setFase("editar"); setResultados(null); setTrocas([]); setPendencias([]); }}>Fazer outro ajuste</button>
        ) : (
          <>
            <button type="button" className="gz-btn gz-btn--primary" style={{ height: 40 }} disabled={!valido || fase === "conferindo"} onClick={() => void conferir()}>
              {fase === "conferindo" && <Loader2 className="h-4 w-4 animate-spin" />}Conferir mudança
            </button>
            <span className="gz-nota">{erroMeta || erroOrc ? "Corrija o campo em vermelho." : valido ? "Conferir lê a campanha na Shopee e não muda nada." : "Mude a meta, o orçamento ou os dois."}</span>
          </>
        )}
      </div>
    </>
  );
}
