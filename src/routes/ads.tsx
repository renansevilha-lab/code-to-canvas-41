// Central de ADS — Shopee, Mercado Livre e Amazon numa tela só (30/nov/2026, proposta aprovada pelo dono:
// https://claude.ai/artifact/FWqx3wBkYHc9isWPBqN7py). Primeiro o que pede decisão, com a ação na linha;
// depois a tabela enxuta; o resto dos números abre no painel lateral. Os gráficos ficam em "Dashboard".
// As telas antigas (/ads-shopee, /ads-ml, /ads-amazon) continuam no ar: testes A/B, produtos da campanha
// do ML e criar campanha na Amazon ainda moram lá.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ExternalLink, Loader2, Search, X } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL, formatNumber } from "@/lib/format";
import { lerDecimalBR, lerReaisBR, ORCAMENTO_MINIMO_SHOPEE } from "@/lib/numeroBR";
import { DashboardPeriodFilter } from "@/components/DashboardPeriodFilter";
import { resolveRange, type PeriodPreset, type PeriodRange } from "@/lib/dashboard/period";
import { AnaliseAnuncioAds } from "@/components/ads/AnaliseAnuncioAds";
import { SeloImpulsionado, useShopeeAdsConfig } from "@/components/ads/ShopeeAdsConfig";
import { BUCKET_COLOR, CLASSIF_ALL, CLASSIF_META, PERIODOS_VALIDOS, bucketRegra, type AnuncioRow, type Classificacao, type ConfigFaixas } from "@/components/ads/shopeeDefs";
import {
  ICONE_MKT, NOME_MKT, decisaoDeMeta, decisoesAmazon, executar, fotoDe, fotosDasLinhas, fx, linhaML, linhaShopee, linhasAmazon, n,
  podeAlterar, urlCampanhaML,
  type Aba, type CampanhaML, type Decisao, type ItemMeta, type Linha, type Mkt, type Mudanca, type PainelAmz, type Retorno,
} from "@/components/ads/central/dados";

const POR_PAGINA = 50;
const ABAS: { k: Aba; nome: string }[] = [{ k: "shopee", nome: "Shopee" }, { k: "ml", nome: "Mercado Livre" }, { k: "amazon", nome: "Amazon" }, { k: "todos", nome: "Todos" }];
const FILTROS: { k: string; nome: string; dica: string }[] = [
  { k: "", nome: "Todas", dica: "" },
  { k: "prejuizo", nome: "No prejuízo", dica: "Retorno abaixo do empate: o ADS custa mais do que a margem paga" },
  { k: "gasto_sem_venda", nome: "Gasto sem venda", dica: "Investiu e não vendeu no período" },
  { k: "abaixo_meta", nome: "Abaixo da meta", dica: "Retorno abaixo de 80% da meta de ROAS" },
  { k: "escalar", nome: "Pode crescer", dica: "Retorno bom com poucos cliques: dá para ganhar alcance" },
];
// Empresa: no banco da Shopee o nome é por loja. O ADS do Mercado Livre e o da Amazon só existem para a Ottz.
type Emp = "ottz" | "svl";
const EMPRESAS: { k: Emp | undefined; nome: string }[] = [{ k: undefined, nome: "Todas" }, { k: "ottz", nome: "Ottz" }, { k: "svl", nome: "SVL / Bumi" }];
const EMPRESA_SHOPEE: Record<Emp, { nome: string; shop: number }> = { ottz: { nome: "Ottz Pet", shop: 522186766 }, svl: { nome: "SVL Store", shop: 759046323 } };
const empresaDe = (l: Linha): Emp => l.lojaCod ?? "ottz";
type Ord = "inv" | "vd" | "roas" | "sobra" | "orc";
const ORD_SHOPEE: Record<Ord, string> = { inv: "investimento", vd: "vendas", roas: "roas", sobra: "mc", orc: "orcamento_diario" };

type Sp = {
  mk: Aba; ver: "campanhas" | "dashboard"; period: PeriodPreset; from?: string; to?: string;
  f: string; q: string; pagina: number; ord: Ord; dir: "asc" | "desc"; sg: boolean; c?: string; cl?: Classificacao; emp?: Emp;
};

export const Route = createFileRoute("/ads")({
  validateSearch: (s: Record<string, unknown>): Sp => ({
    mk: ABAS.some((a) => a.k === s.mk) ? (s.mk as Aba) : "shopee",
    ver: s.ver === "dashboard" ? "dashboard" : "campanhas",
    period: PERIODOS_VALIDOS.includes(s.period as PeriodPreset) ? (s.period as PeriodPreset) : "last7",
    from: typeof s.from === "string" ? s.from : undefined,
    to: typeof s.to === "string" ? s.to : undefined,
    f: FILTROS.some((x) => x.k === s.f) ? (s.f as string) : "",
    q: typeof s.q === "string" ? s.q : "",
    pagina: Math.max(1, Math.floor(Number(s.pagina) || 1)),
    ord: ["inv", "vd", "roas", "sobra", "orc"].includes(s.ord as string) ? (s.ord as Ord) : "inv",
    dir: s.dir === "asc" ? "asc" : "desc",
    sg: s.sg === true || s.sg === "true",
    c: typeof s.c === "string" && s.c ? s.c : undefined,
    emp: s.emp === "ottz" || s.emp === "svl" ? s.emp : undefined,
    cl: (CLASSIF_ALL as string[]).includes(s.cl as string) ? (s.cl as Classificacao) : undefined,
  }),
  component: AdsPage,
  errorComponent: ({ error }) => <div className="p-6 text-sm text-red-600">Erro ao carregar ADS: {error.message}</div>,
});

interface PainelShopee {
  total?: number; linhas?: AnuncioRow[]; situacoes?: Record<string, number>;
  resumo?: { classificacao_roas: string | null; anuncios: number | null; investimento: number | null; vendas: number | null }[];
  bolhas?: { investimento: number; roas: number; vendas: number; classif: string }[];
  mc?: { margem: number | null; gasto: number | null } | null;
}

// ─────────────────────────────────────────────────────────── peças pequenas
function Foto({ src, mkt, tam = 40 }: { src: string | null; mkt: Mkt; tam?: number }) {
  const [falhou, setFalhou] = useState(false);
  const caixa = { width: tam, height: tam, borderRadius: 8, border: "1px solid var(--pm-b)", background: "var(--pm-s2)", flex: "none" } as const;
  if (!src || falhou) return <span style={{ ...caixa, display: "grid", placeItems: "center" }}><img src={ICONE_MKT[mkt]} alt="" style={{ width: tam * 0.5, height: tam * 0.5, opacity: 0.75 }} /></span>;
  return <img src={src} alt="" loading="lazy" onError={() => setFalhou(true)} style={{ ...caixa, objectFit: "cover" }} />;
}
const Selo = ({ children }: { children: ReactNode }) => (
  <span style={{ fontSize: 11, fontWeight: 600, padding: "1px 7px", borderRadius: 5, background: "var(--pm-s2)", color: "var(--pm-t2)", whiteSpace: "nowrap" }}>{children}</span>
);
const cor = (v: number | null) => (v == null ? undefined : v < 0 ? "var(--pm-r)" : "var(--pm-g)");

function FiltroEmpresa({ valor, onValor }: { valor: Emp | undefined; onValor: (e: Emp | undefined) => void }) {
  return (
    <div role="group" aria-label="Empresa" style={{ display: "inline-flex", border: "1px solid var(--pm-bc)", borderRadius: 999, overflow: "hidden" }}>
      {EMPRESAS.map((e) => (
        <button key={e.nome} type="button" aria-pressed={valor === e.k} onClick={() => onValor(e.k)}
          style={{ border: 0, height: 30, padding: "0 14px", fontWeight: 500, whiteSpace: "nowrap", cursor: "pointer", background: valor === e.k ? "var(--pm-a)" : "var(--pm-s)", color: valor === e.k ? "var(--pm-oa)" : "var(--pm-t)" }}>
          {e.nome}
        </button>
      ))}
    </div>
  );
}

function BarraRoas({ l }: { l: Linha }) {
  const max = Math.max(l.roas ?? 0, l.meta ?? 0, l.eq ?? 0) * 1.15 || 1;
  const p = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  const c = l.eq != null && (l.roas ?? 0) < l.eq ? "var(--pm-r)" : l.meta != null && (l.roas ?? 0) < l.meta * 0.8 ? "var(--pm-am)" : "var(--pm-g)";
  return (
    <span style={{ position: "relative", display: "inline-block", width: 120, height: 8, borderRadius: 4, background: "var(--pm-s2)", verticalAlign: "middle", marginLeft: 8 }}
      title={`Retorno ${fx(l.roas)}${l.meta != null ? ` · meta ${fx(l.meta)}` : ""}${l.eq != null ? ` · empate ${fx(l.eq)}` : ""}`}>
      <i style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: p(l.roas ?? 0), borderRadius: 4, background: c }} />
      {l.meta != null && <i style={{ position: "absolute", top: -3, bottom: -3, left: p(l.meta), width: 2, background: "var(--pm-t)" }} />}
      {l.eq != null && <i style={{ position: "absolute", top: -3, bottom: -3, left: p(l.eq), width: 2, background: "var(--pm-r)" }} />}
    </span>
  );
}

function Chave({ ligada, bloqueada, dica, onClick }: { ligada: boolean; bloqueada?: boolean; dica: string; onClick: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={ligada} disabled={bloqueada} title={dica} aria-label={dica}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      style={{ position: "relative", width: 40, height: 22, borderRadius: 11, padding: 0, cursor: bloqueada ? "not-allowed" : "pointer", opacity: bloqueada ? 0.45 : 1,
        border: `1px solid ${ligada ? "var(--pm-g)" : "var(--pm-bc)"}`, background: ligada ? "var(--pm-g)" : "var(--pm-s2)" }}>
      <i style={{ position: "absolute", top: 2, left: ligada ? 20 : 2, width: 16, height: 16, borderRadius: "50%", background: ligada ? "#fff" : "var(--pm-bc)", transition: "left .15s" }} />
    </button>
  );
}

/** Confere no marketplace (nada muda) e, no segundo clique, envia uma vez. */
function ConfirmarAcao({ linha, inicial, campoMeta, onFeito, onCancelar }: {
  linha: Linha; inicial: Mudanca; campoMeta?: boolean; onFeito: (r: Retorno) => void; onCancelar: () => void;
}) {
  const [meta, setMeta] = useState(inicial.meta != null ? String(inicial.meta).replace(".", ",") : "");
  const mud = useMemo<Mudanca>(() => (campoMeta ? { ...inicial, meta: Number(meta.replace(",", ".")) || undefined } : inicial), [inicial, meta, campoMeta]);
  const assinatura = JSON.stringify(mud);
  const [previa, setPrevia] = useState<{ de: string; r: Retorno } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const conferida = previa?.de === assinatura && previa.r.ok;

  async function rodar(confirmar: boolean) {
    setOcupado(true); setErro("");
    try {
      const r = await executar(linha, mud, confirmar);
      if (confirmar && r.ok) { onFeito(r); return; }
      setPrevia({ de: confirmar ? "" : assinatura, r });
    } catch (e) { setErro((e as Error).message); } finally { setOcupado(false); }
  }
  useEffect(() => { void rodar(false); /* confere ao abrir */ }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div style={{ background: "var(--pm-s2)", borderRadius: 10, padding: "10px 12px", display: "flex", flexWrap: "wrap", gap: "8px 12px", alignItems: "center", fontSize: 13 }}>
      {campoMeta && (
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>Meta de ROAS: <b>{fx(linha.meta)}</b> →
          <input inputMode="decimal" value={meta} onChange={(e) => setMeta(e.target.value)} aria-label="Nova meta de ROAS"
            style={{ width: 84, height: 34, border: "1px solid var(--pm-bc)", borderRadius: 8, background: "var(--pm-s)", color: "var(--pm-t)", padding: "0 8px", textAlign: "right" }} />
        </label>
      )}
      {!campoMeta && previa?.r.linhas.map((t) => <span key={t}><b>{t}</b></span>)}
      {!campoMeta && !previa && !erro && <span style={{ color: "var(--pm-t3)" }}>Conferindo no {NOME_MKT[linha.mkt]}…</span>}
      {inicial.situacao === "pausada" && <span style={{ color: "var(--pm-t2)" }}>A campanha para de gastar na hora.</span>}
      {(previa?.r.pendencias ?? []).map((p) => <span key={p} style={{ color: "var(--pm-r)", flexBasis: "100%" }}>• {p}</span>)}
      {erro && <span style={{ color: "var(--pm-r)", flexBasis: "100%" }}>• {erro}</span>}
      <span style={{ display: "inline-flex", gap: 6, marginLeft: "auto" }}>
        <button type="button" className="gz-btn gz-btn--primary" disabled={ocupado || (campoMeta && !mud.meta)} onClick={() => void rodar(conferida)}>
          {ocupado && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{conferida ? `Confirmar no ${NOME_MKT[linha.mkt]}` : "Conferir"}
        </button>
        <button type="button" className="gz-btn gz-btn--text" onClick={onCancelar} disabled={ocupado}>Cancelar</button>
      </span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────── página
function AdsPage() {
  const sp = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const qc = useQueryClient();
  const set = (patch: Partial<Sp>) => navigate({ search: (a: Sp) => ({ ...a, ...("pagina" in patch || "c" in patch ? {} : { pagina: 1 }), ...patch }), replace: true, resetScroll: false });
  const range = resolveRange(sp.period, sp.from, sp.to);
  const temEmpresa = (m: Mkt) => m === "shopee" || sp.emp !== "svl";
  const quer = (m: Mkt) => (sp.mk === m || sp.mk === "todos") && temEmpresa(m);

  // ── leituras
  const shQ = useQuery({
    queryKey: ["ads-central", "shopee", range.from, range.to, sp.f, sp.q, sp.pagina, sp.ord, sp.dir, sp.sg, sp.cl ?? "", sp.emp ?? ""],
    enabled: quer("shopee"), staleTime: 2 * 60_000, placeholderData: (a) => a,
    queryFn: async (): Promise<PainelShopee> => {
      const { data, error } = await supabaseExternal.rpc("ads_shopee_painel", {
        p_de: range.from, p_ate: range.to, p_empresa: sp.emp ? EMPRESA_SHOPEE[sp.emp].nome : null, p_classif: sp.cl ? [sp.cl] : null,
        p_inv_min: null, p_inv_max: null, p_roas_min: null, p_roas_max: null, p_acos_min: null, p_acos_max: null,
        p_status: null, p_tem_gasto: !sp.sg, p_busca: sp.q.trim() || null, p_ordem: ORD_SHOPEE[sp.ord], p_dir: sp.dir,
        p_offset: (sp.pagina - 1) * POR_PAGINA, p_limit: POR_PAGINA, p_situacao: sp.f || null,
      });
      if (error) throw new Error(error.message);
      return (data ?? {}) as PainelShopee;
    },
  });
  const cfgQ = useShopeeAdsConfig(shQ.data?.linhas ?? []);
  const metasQ = useQuery({
    queryKey: ["ads-central", "metas"], staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("ads_metas_situacao");
      if (error) throw new Error(error.message);
      return ((data as { itens?: ItemMeta[] } | null)?.itens ?? []) as ItemMeta[];
    },
  });
  const mlQ = useQuery({
    queryKey: ["ads-central", "ml", range.from, range.to], enabled: quer("ml"), staleTime: 5 * 60_000, placeholderData: (a) => a,
    queryFn: async (): Promise<CampanhaML[]> => {
      const { data, error } = await supabaseExternal.functions.invoke("ml-sync-ads", { body: { date_from: range.from, date_to: range.to, persist: false } });
      if (error) throw new Error(error.message);
      const d = data as { erro?: string; lista?: CampanhaML[] };
      if (d?.erro) throw new Error(d.erro);
      return d?.lista ?? [];
    },
  });
  const amzQ = useQuery({
    queryKey: ["ads-central", "amazon", range.from, range.to], enabled: quer("amazon"), staleTime: 5 * 60_000, placeholderData: (a) => a,
    queryFn: async (): Promise<PainelAmz> => {
      const { data, error } = await supabaseExternal.rpc("amazon_ads_painel", { p_de: range.from, p_ate: range.to });
      if (error) throw new Error(error.message);
      return data as unknown as PainelAmz;
    },
  });

  // na SVL o Mercado Livre e a Amazon ficam de fora, mesmo que a leitura da Ottz ainda esteja guardada
  const mlDados = temEmpresa("ml") ? mlQ.data : undefined;
  const amzDados = temEmpresa("amazon") ? amzQ.data : undefined;

  // ── linhas num formato só
  const metaPorCampanha = useMemo(() => new Map((metasQ.data ?? []).filter((m) => m.mkt === "ml").map((m) => [String(m.campanha), m])), [metasQ.data]);
  const linhasSh = useMemo(() => (shQ.data?.linhas ?? []).map((a) => {
    const l = linhaShopee(a); const c = cfgQ.data?.porCampanha.get(l.campaignId);
    if (c) {
      l.meta = c.roas_target ?? l.meta; l.orc = c.budget ?? l.orc;
      l.situacao = c.status === "ongoing" ? "ativa" : c.status === "paused" ? "pausada" : l.situacao;
      l.aceitaMeta = c.ad_type === "manual" && c.bidding_method === "auto";
    }
    l.impulsionado = !!l.itemId && !!cfgQ.data?.impulsionados.has(l.itemId);
    return l;
  }), [shQ.data, cfgQ.data]);
  const buscaOk = (l: Linha) => !sp.q.trim() || `${l.nome} ${l.campaignId}`.toLowerCase().includes(sp.q.trim().toLowerCase());
  const filtroOk = (l: Linha) => !sp.f || (sp.f === "prejuizo" ? l.sobra != null && l.sobra < 0
    : sp.f === "gasto_sem_venda" ? l.inv >= 10 && l.vendas === 0
    : sp.f === "abaixo_meta" ? l.meta != null && (l.roas ?? 0) < l.meta * 0.8
    : l.eq != null && (l.roas ?? 0) >= l.eq * 1.3);
  const linhasMl = useMemo(() => (mlDados ?? []).map((c) => linhaML(c, metaPorCampanha.get(String(c.campaign_id))))
    .filter((l) => (sp.sg || l.inv > 0) && buscaOk(l) && filtroOk(l)), [mlDados, metaPorCampanha, sp.sg, sp.q, sp.f]); // eslint-disable-line react-hooks/exhaustive-deps
  const linhasAmzTodas = useMemo(() => linhasAmazon(amzDados, true), [amzDados]);
  const linhasAmz = useMemo(() => linhasAmzTodas.filter((l) => (sp.sg || l.inv > 0) && buscaOk(l) && filtroOk(l)), [linhasAmzTodas, sp.sg, sp.q, sp.f]); // eslint-disable-line react-hooks/exhaustive-deps
  const linhas = useMemo(() => {
    const juntas = [...(quer("shopee") ? linhasSh : []), ...(quer("ml") ? linhasMl : []), ...(quer("amazon") ? linhasAmz : [])];
    if (sp.mk === "shopee") return juntas; // a Shopee já vem ordenada e paginada do banco
    const v = (l: Linha) => (sp.ord === "inv" ? l.inv : sp.ord === "vd" ? l.vendas : sp.ord === "roas" ? l.roas : sp.ord === "sobra" ? l.sobra : l.orc);
    return [...juntas].sort((a, b) => {
      const x = v(a), y = v(b);
      if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
      return sp.dir === "asc" ? x - y : y - x;
    });
  }, [linhasSh, linhasMl, linhasAmz, sp.mk, sp.emp, sp.ord, sp.dir]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── fila "pede decisão" (diagnóstico do banco, 7 dias; Amazon = gastou e não vendeu no período)
  const [feitas, setFeitas] = useState<Record<string, string>>({});
  const [adiadas, setAdiadas] = useState<Record<string, number>>(() => { try { return JSON.parse(localStorage.getItem("ads.adiadas") ?? "{}"); } catch { return {}; } });
  const adiar = (chave: string, dias: number | null) => setAdiadas((a) => {
    const x = { ...a }; if (dias == null) delete x[chave]; else x[chave] = Date.now() + dias * 86_400_000;
    try { localStorage.setItem("ads.adiadas", JSON.stringify(x)); } catch { /* sem armazenamento */ }
    return x;
  });
  const decisoes = useMemo(() => {
    const d = [...(metasQ.data ?? []).map(decisaoDeMeta).filter((x): x is Decisao => !!x), ...decisoesAmazon(linhasAmzTodas)]
      .filter((x) => !sp.emp || empresaDe(x.linha) === sp.emp);
    return d.sort((a, b) => (a.tom === b.tom ? b.perda - a.perda : a.tom === "r" ? -1 : 1));
  }, [metasQ.data, linhasAmzTodas, sp.emp]);
  const pendentes = (m: Aba) => decisoes.filter((d) => (m === "todos" || d.linha.mkt === m) && !feitas[d.chave] && !((adiadas[d.chave] ?? 0) > Date.now()));
  const daAba = decisoes.filter((d) => sp.mk === "todos" || d.linha.mkt === sp.mk);
  const [verTodas, setVerTodas] = useState(false);
  const visiveis = daAba.filter((d) => feitas[d.chave] || !((adiadas[d.chave] ?? 0) > Date.now()));
  const naTela = verTodas ? visiveis : visiveis.slice(0, 6);
  const fotosQ = useQuery({
    queryKey: ["ads-central", "fotos", [...naTela.map((d) => d.chave), ...linhas.filter((l) => !l.foto && l.sku).map((l) => l.chave)].join(",")],
    enabled: naTela.length > 0 || linhas.length > 0, staleTime: 30 * 60_000, placeholderData: (a) => a,
    queryFn: () => fotosDasLinhas([...naTela.map((d) => d.linha), ...linhas]),
  });

  const [conf, setConf] = useState<string | null>(null); // decisão com a confirmação aberta
  const [pend, setPend] = useState<{ linha: Linha; mud: Mudanca } | null>(null); // confirmação em diálogo (chave e painel)
  const [analise, setAnalise] = useState<Linha | null>(null);
  const aberta = sp.c ? [...linhas, ...decisoes.map((d) => d.linha)].find((l) => l.chave === sp.c) ?? null : null;
  const depois = (msg: string) => {
    toast.success(msg);
    void qc.invalidateQueries({ queryKey: ["ads-shopee", "config"] });
    void qc.invalidateQueries({ queryKey: ["ads-central"] });
  };

  // ── números do topo
  const tot = useMemo(() => {
    const sh = (shQ.data?.resumo ?? []).reduce((s, r) => ({ inv: s.inv + n(r.investimento), vd: s.vd + n(r.vendas), n: s.n + n(r.anuncios) }), { inv: 0, vd: 0, n: 0 });
    const mc = shQ.data?.mc; const sobraSh = mc?.margem != null ? n(mc.margem) - n(mc.gasto) : null;
    const mlBase = (mlDados ?? []).map((c) => linhaML(c, metaPorCampanha.get(String(c.campaign_id))));
    const ml = { inv: mlBase.reduce((s, l) => s + l.inv, 0), vd: mlBase.reduce((s, l) => s + l.vendas, 0), n: mlBase.filter((l) => l.inv > 0).length };
    const comMargem = mlBase.filter((l) => l.sobra != null);
    const sobraMl = comMargem.length ? comMargem.reduce((s, l) => s + (l.sobra ?? 0), 0) : null;
    const az = { inv: n(amzDados?.total?.gasto), vd: n(amzDados?.total?.vendas), n: (amzDados?.campanhas ?? []).length };
    const por: Record<Mkt, { inv: number; vd: number; n: number; sobra: number | null; nota: string }> = {
      shopee: { ...sh, sobra: sobraSh, nota: "margem dos produtos anunciados menos o ADS" },
      ml: { ...ml, sobra: sobraMl, nota: comMargem.length < ml.n ? `das ${comMargem.length} campanhas com margem conhecida` : "margem das vendas do ADS menos o gasto" },
      amazon: { ...az, sobra: null, nota: "a margem da Amazon ainda não entra aqui" },
    };
    if (sp.mk !== "todos") return { ...por[sp.mk], por };
    const s = [por.shopee.sobra, por.ml.sobra].filter((x): x is number => x != null);
    return { inv: sh.inv + ml.inv + az.inv, vd: sh.vd + ml.vd + az.vd, n: sh.n + ml.n + az.n, sobra: s.length ? s.reduce((a, b) => a + b, 0) : null, nota: sp.emp === "svl" ? por.shopee.nota : "Shopee e Mercado Livre; a Amazon fica de fora", por };
  }, [shQ.data, mlDados, amzDados, metaPorCampanha, sp.mk, sp.emp]);

  const carregando = (quer("shopee") && shQ.isLoading) || (quer("ml") && mlQ.isLoading) || (quer("amazon") && amzQ.isLoading);
  const erros = [quer("shopee") && shQ.error && `Shopee: ${(shQ.error as Error).message}`, quer("ml") && mlQ.error && `Mercado Livre: ${(mlQ.error as Error).message}`,
    quer("amazon") && amzQ.error && `Amazon: ${(amzQ.error as Error).message}`].filter(Boolean) as string[];
  const totalSh = n(shQ.data?.total); const paginas = Math.max(1, Math.ceil(totalSh / POR_PAGINA));
  const ordenar = (k: Ord) => set(sp.ord === k ? { dir: sp.dir === "desc" ? "asc" : "desc" } : { ord: k, dir: "desc" });
  const Th = ({ k, children }: { k: Ord; children: ReactNode }) => (
    <th className="r"><button type="button" onClick={() => ordenar(k)} style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", color: sp.ord === k ? "var(--pm-t)" : "inherit" }}>
      {children}{sp.ord === k && (sp.dir === "desc" ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}</button></th>
  );
  // os mesmos filtros no topo e na tabela: valem para a página inteira
  const filtros = (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <div className="gz-filtros"><DashboardPeriodFilter value={range} onChange={(r: PeriodRange) => set({ period: r.preset, from: r.from, to: r.to })} /></div>
      <FiltroEmpresa valor={sp.emp} onValor={(emp) => set({ emp, c: undefined, pagina: 1 })} />
    </div>
  );
  const semDadosSvl = sp.emp === "svl" && (sp.mk === "ml" || sp.mk === "amazon");
  const trocando = (quer("shopee") && shQ.isPlaceholderData) || (quer("ml") && mlQ.isPlaceholderData) || (quer("amazon") && amzQ.isPlaceholderData);
  const pedirChave = (l: Linha) => setPend({ linha: l, mud: { situacao: l.situacao === "ativa" ? "pausada" : "ativa" } });

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14, color: "var(--pm-t)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "10px 16px", alignItems: "center", justifyContent: "space-between" }}>
        {filtros}
        <div style={{ display: "inline-flex", border: "1px solid var(--pm-bc)", borderRadius: 999, overflow: "hidden" }}>
          {(["campanhas", "dashboard"] as const).map((v) => (
            <button key={v} type="button" aria-pressed={sp.ver === v} onClick={() => set({ ver: v })}
              style={{ border: 0, height: 32, padding: "0 16px", fontWeight: 500, cursor: "pointer", background: sp.ver === v ? "var(--pm-a)" : "var(--pm-s)", color: sp.ver === v ? "var(--pm-oa)" : "var(--pm-t)" }}>
              {v === "campanhas" ? "Campanhas" : "Dashboard"}
            </button>
          ))}
        </div>
      </div>

      <div className="gz-tabs" role="tablist">
        {ABAS.map((a) => {
          const p = pendentes(a.k).length;
          return (
            <button key={a.k} type="button" role="tab" className="gz-tab" data-on={sp.mk === a.k} aria-selected={sp.mk === a.k} onClick={() => set({ mk: a.k, f: "", cl: undefined, c: undefined })}>
              <small style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {a.k !== "todos" && <img src={ICONE_MKT[a.k]} alt="" style={{ width: 16, height: 16 }} />}{a.nome}
                {p > 0 && <b style={{ fontSize: 12, fontWeight: 600, padding: "0 7px", borderRadius: 9, background: "var(--pm-s2)", color: "var(--pm-t2)" }} title="campanhas que pedem decisão">{p}</b>}
              </small>
            </button>
          );
        })}
      </div>

      {erros.map((e) => <div key={e} style={{ background: "var(--pm-rs)", color: "var(--pm-r)", borderRadius: 10, padding: "8px 12px", fontSize: 13 }}>{e}</div>)}

      {sp.emp === "svl" && sp.mk !== "shopee" && (
        <div style={{ background: "var(--pm-s2)", color: "var(--pm-t2)", borderRadius: 10, padding: "8px 12px", fontSize: 13 }}>
          {semDadosSvl ? `O sistema só lê o ADS da Ottz no ${NOME_MKT[sp.mk as Mkt]}. Não há dados da SVL aqui.` : "Na SVL, aparece só a Shopee: no Mercado Livre e na Amazon o sistema só lê o ADS da Ottz."}
        </div>
      )}

      <div className="gz-kpis" style={{ opacity: trocando ? 0.55 : 1 }}>
        <div className="gz-kpi"><span className="gz-nota">Investido em ADS</span><strong style={{ fontSize: 24, fontWeight: 600 }}>{formatBRL(tot.inv)}</strong><span className="gz-nota">{formatNumber(tot.n)} campanhas com gasto</span></div>
        <div className="gz-kpi"><span className="gz-nota">Vendas que vieram do ADS</span><strong style={{ fontSize: 24, fontWeight: 600 }}>{formatBRL(tot.vd)}</strong><span className="gz-nota">&nbsp;</span></div>
        <div className="gz-kpi"><span className="gz-nota">Retorno (ROAS)</span><strong style={{ fontSize: 24, fontWeight: 600 }}>{tot.inv > 0 ? fx(tot.vd / tot.inv) : "—"}</strong>
          <span className="gz-nota">{tot.inv > 0 ? `cada R$ 1 trouxe ${formatBRL(tot.vd / tot.inv)}` : " "}</span></div>
        <div className="gz-kpi"><span className="gz-nota">Sobrou depois do ADS</span><strong style={{ fontSize: 24, fontWeight: 600, color: cor(tot.sobra) }}>{tot.sobra == null ? "—" : formatBRL(tot.sobra)}</strong>
          <span className="gz-nota">{tot.nota}</span></div>
      </div>

      {sp.ver === "dashboard" ? (
        <Painel sp={sp} range={range} amz={amzDados} shopee={shQ.data} tot={tot.por} linhas={linhas}
          onFaixa={(c) => set({ ver: "campanhas", mk: "shopee", cl: c, f: "" })} />
      ) : (<>
        {/* pede decisão */}
        <section className="gz-secao">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "6px 12px" }}>
            <h2 className="gz-h2">Pede decisão</h2>
            <span className="gz-nota">
              {metasQ.isLoading ? "lendo o diagnóstico…" : metasQ.error ? `não consegui ler o diagnóstico: ${(metasQ.error as Error).message}`
                : pendentes(sp.mk).length ? `${pendentes(sp.mk).length} campanhas · ${formatBRL(pendentes(sp.mk).reduce((s, d) => s + d.perda, 0))} perdidos nos últimos 7 dias` : "nada pendente"}
            </span>
          </div>
          {naTela.length > 0 && (
            <div style={{ background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 12, overflow: "hidden" }}>
              {naTela.map((d, i) => {
                const l = d.linha; const feito = feitas[d.chave];
                return (
                  <div key={d.chave} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: "10px 16px", padding: "14px 16px", borderTop: i ? "1px solid var(--pm-b)" : 0, alignItems: "center" }}>
                    <div style={{ display: "flex", gap: 10, alignItems: "flex-start", minWidth: 0 }}>
                      <Foto src={fotoDe(l, fotosQ.data)} mkt={l.mkt} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 8px", alignItems: "center", fontWeight: 600 }}>
                          <i style={{ width: 8, height: 8, borderRadius: "50%", background: d.tom === "r" ? "var(--pm-r)" : "var(--pm-am)", flex: "none" }} />
                          <button type="button" onClick={() => set({ c: d.chave })} style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "inherit", cursor: "pointer", textAlign: "left" }}>{l.nome}</button>
                          <Selo>{l.loja}</Selo>
                        </div>
                        <p style={{ margin: "4px 0 0", color: "var(--pm-t2)", fontSize: 13, maxWidth: "76ch" }}>
                          {d.texto}{!podeAlterar(l) && " O Mercado Livre não deixa o sistema alterar: a mudança é feita no painel dele."}
                        </p>
                      </div>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "flex-end", alignItems: "center" }}>
                      {feito ? <span style={{ fontSize: 13, color: "var(--pm-g)", fontWeight: 600 }}>✓ {feito}</span>
                        : !podeAlterar(l) ? <a className="gz-btn gz-btn--primary" href={urlCampanhaML(l.campaignId)} target="_blank" rel="noreferrer">Abrir no Mercado Ads <ExternalLink className="h-3.5 w-3.5" /></a>
                        : d.acao ? <button type="button" className="gz-btn gz-btn--primary" onClick={() => setConf(conf === d.chave ? null : d.chave)}>{d.acao.rotulo}</button>
                        : <button type="button" className="gz-btn gz-btn--outline" onClick={() => set({ c: d.chave })}>Ver campanha</button>}
                      {!feito && <button type="button" className="gz-btn gz-btn--text" onClick={() => adiar(d.chave, 7)} title="Some desta lista por 7 dias">Agora não</button>}
                    </div>
                    {conf === d.chave && d.acao && (
                      <div style={{ gridColumn: "1 / -1" }}>
                        <ConfirmarAcao linha={l} campoMeta={d.acao.tipo === "meta"} inicial={d.acao.tipo === "meta" ? { meta: d.acao.para } : { situacao: "pausada" }}
                          onCancelar={() => setConf(null)}
                          onFeito={(r) => { setFeitas((f) => ({ ...f, [d.chave]: r.linhas.join(" · ") || "feito" })); setConf(null); depois(`${NOME_MKT[l.mkt]}: alteração aplicada`); }} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            {visiveis.length > 6 && <button type="button" className="gz-btn gz-btn--text" onClick={() => setVerTodas(!verTodas)}>{verTodas ? "Mostrar só as 6 primeiras" : `Ver todas (${visiveis.length})`}</button>}
            {daAba.length > visiveis.length && <button type="button" className="gz-btn gz-btn--text" onClick={() => daAba.forEach((d) => adiar(d.chave, null))}>Voltar a mostrar as {daAba.length - visiveis.length} adiadas</button>}
          </div>
        </section>

        {/* todas as campanhas */}
        <section className="gz-secao">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px", justifyContent: "space-between" }}>
            <h2 className="gz-h2">Todas as campanhas <span className="gz-nota" style={{ fontWeight: 400 }}>· clique na linha para ver o resto dos números e editar</span></h2>
            <label className="gz-search" style={{ width: 300, height: 34 }}><Search className="h-4 w-4" style={{ color: "var(--pm-t3)" }} />
              <input defaultValue={sp.q} placeholder="Buscar campanha" onKeyDown={(e) => { if (e.key === "Enter") set({ q: (e.target as HTMLInputElement).value }); }}
                onBlur={(e) => { if (e.target.value !== sp.q) set({ q: e.target.value }); }} />
            </label>
          </div>
          {filtros}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            {FILTROS.map((f) => {
              const c = f.k && sp.mk === "shopee" ? shQ.data?.situacoes?.[f.k] : undefined;
              return <button key={f.k} type="button" className="gz-chip" data-on={sp.f === f.k && !sp.cl} title={f.dica} onClick={() => set({ f: f.k, cl: undefined })}>{f.nome}{c != null && <span className="gz-nota">{c}</span>}</button>;
            })}
            {sp.cl && <button type="button" className="gz-chip" data-on="true" onClick={() => set({ cl: undefined })}>ROAS {CLASSIF_META[sp.cl].label.toLowerCase()} <X className="h-3 w-3" /></button>}
            <button type="button" className="gz-chip" data-on={sp.sg} onClick={() => set({ sg: !sp.sg })} title="Inclui as campanhas sem gasto no período, como as pausadas: é por aqui que se religa uma campanha">Mostrar também as sem gasto</button>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", fontSize: 12, color: "var(--pm-t3)" }}>
            <span><i style={{ display: "inline-block", width: 2, height: 10, background: "var(--pm-t)", marginRight: 5, verticalAlign: -1 }} />meta de ROAS</span>
            <span><i style={{ display: "inline-block", width: 2, height: 10, background: "var(--pm-r)", marginRight: 5, verticalAlign: -1 }} />ROAS de empate (abaixo dele dá prejuízo)</span>
            {sp.mk === "todos" && <span>Shopee: as {POR_PAGINA} da página (maior investimento primeiro)</span>}
          </div>
          <div style={{ overflowX: "auto", opacity: trocando ? 0.55 : 1 }} aria-busy={trocando}>
            <table className="gz-table" style={{ minWidth: 820 }}>
              <thead><tr><th>Campanha</th><Th k="inv">Investido</Th><Th k="vd">Receita</Th><Th k="roas">ROAS</Th>{sp.mk === "shopee" ? <th className="r" title="Margem das vendas que o ADS trouxe menos o gasto">Sobrou depois do ADS</th> : <Th k="sobra">Sobrou depois do ADS</Th>}<Th k="orc">Orçamento/dia</Th><th className="r">Ligado</th></tr></thead>
              <tbody>
                {linhas.map((l) => (
                  <tr key={l.chave} onClick={() => set({ c: l.chave })} style={{ cursor: "pointer", opacity: l.situacao === "ativa" || l.situacao == null ? 1 : 0.7 }}>
                    <td style={{ minWidth: 260 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        <Foto src={fotoDe(l, fotosQ.data)} mkt={l.mkt} />
                        <div style={{ minWidth: 0 }}>
                          <span style={{ fontWeight: 500, display: "block" }}>{l.nome} {l.impulsionado && <SeloImpulsionado />}</span>
                          <span className="gz-nota">{l.loja}{l.situacao === "pausada" ? " · pausada" : l.situacao === "encerrada" ? " · encerrada" : ""}</span>
                        </div>
                      </div>
                    </td>
                    <td className="r">{formatBRL(l.inv)}</td>
                    <td className="r">{formatBRL(l.vendas)}</td>
                    <td className="r" style={{ whiteSpace: "nowrap" }}><b>{fx(l.roas)}</b><BarraRoas l={l} /></td>
                    <td className="r" style={{ color: cor(l.sobra) }}>{l.sobra == null ? "—" : formatBRL(l.sobra)}</td>
                    <td className="r">{l.orc == null ? "—" : l.orc > 0 ? formatBRL(l.orc) : "sem limite"}</td>
                    <td className="r">
                      <Chave ligada={l.situacao === "ativa"} bloqueada={!podeAlterar(l) || l.situacao === "encerrada" || l.situacao == null}
                        dica={!podeAlterar(l) ? "O Mercado Livre não deixa o sistema ligar ou pausar" : l.situacao === "ativa" ? `Pausar ${l.nome}` : `Ligar ${l.nome}`} onClick={() => pedirChave(l)} />
                    </td>
                  </tr>
                ))}
                {!linhas.length && <tr><td colSpan={7} style={{ textAlign: "center", color: "var(--pm-t3)", padding: 28 }}>{carregando ? "Carregando…" : semDadosSvl ? "Sem dados de ADS da SVL neste marketplace." : "Nenhuma campanha com este filtro."}</td></tr>}
              </tbody>
            </table>
          </div>
          {quer("shopee") && paginas > 1 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "flex-end" }}>
              <span className="gz-nota">Shopee: {formatNumber(totalSh)} campanhas · página {sp.pagina} de {paginas}</span>
              <button type="button" className="gz-btn gz-btn--outline" disabled={sp.pagina <= 1} onClick={() => set({ pagina: sp.pagina - 1 })}>Anterior</button>
              <button type="button" className="gz-btn gz-btn--outline" disabled={sp.pagina >= paginas} onClick={() => set({ pagina: sp.pagina + 1 })}>Próxima</button>
            </div>
          )}
          <p className="gz-nota">Testes A/B, produtos de cada campanha do Mercado Livre e criação de campanha na Amazon continuam nas telas completas:{" "}
            <a href="/ads-shopee" className="gz-link">Shopee</a> · <a href="/ads-ml" className="gz-link">Mercado Livre</a> · <a href="/ads-amazon" className="gz-link">Amazon</a></p>
        </section>
      </>)}

      {/* 01/dez: na Shopee e no Mercado Livre o clique abre direto a análise (a da Shopee já ajusta meta e orçamento; o ML só
          muda no painel dele, por isso o atalho no topo); a Amazon segue no painel lateral */}
      {aberta && aberta.mkt === "shopee" && <AnaliseAnuncioAds key={aberta.chave} shopId={aberta.shopId} campaignId={aberta.campaignId} nome={aberta.nome} periodo={range} onFechar={() => set({ c: undefined })} />}
      {aberta && aberta.mkt === "ml" && <AnaliseAnuncioAds key={aberta.chave} campaignId={aberta.campaignId} nome={aberta.nome} ml={{}} periodo={range} onFechar={() => set({ c: undefined })}
        topo={<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <span>O Mercado Livre não aceita alteração pelo sistema: meta, orçamento e pausa mudam no painel dele.</span>
          <a className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:opacity-90" href={urlCampanhaML(aberta.campaignId)} target="_blank" rel="noreferrer">Abrir no Mercado Ads <ExternalLink className="h-3.5 w-3.5" /></a>
        </div>} />}
      {aberta && aberta.mkt === "amazon" && <Lateral l={aberta} foto={fotoDe(aberta, fotosQ.data)} onFechar={() => set({ c: undefined })} onAplicar={(mud) => setPend({ linha: aberta, mud })}
        onChave={() => pedirChave(aberta)} onAnalise={() => setAnalise(aberta)} />}

      <Dialog open={!!pend} onOpenChange={(o) => { if (!o) setPend(null); }}>
        <DialogContent className="max-w-lg pm-ui gz-ui">
          <DialogHeader><DialogTitle className="text-base">{pend?.linha.nome}</DialogTitle></DialogHeader>
          {pend && <ConfirmarAcao key={pend.linha.chave + JSON.stringify(pend.mud)} linha={pend.linha} inicial={pend.mud} onCancelar={() => setPend(null)}
            onFeito={(r) => { setPend(null); depois(`${NOME_MKT[pend.linha.mkt]}: ${r.linhas.join(" · ") || "alteração aplicada"}`); }} />}
        </DialogContent>
      </Dialog>

      {analise && (analise.mkt === "ml"
        ? <AnaliseAnuncioAds campaignId={analise.campaignId} nome={analise.nome} ml={{}} periodo={range} onFechar={() => setAnalise(null)} />
        : <AnaliseAnuncioAds shopId={analise.shopId} campaignId={analise.campaignId} nome={analise.nome} periodo={range} onFechar={() => setAnalise(null)} />)}
    </div>
  );
}

// ─────────────────────────────────────────────────────────── painel lateral
function Lateral({ l, foto, onFechar, onAplicar, onChave, onAnalise }: {
  l: Linha; foto: string | null; onFechar: () => void; onAplicar: (m: Mudanca) => void; onChave: () => void; onAnalise: () => void;
}) {
  const [meta, setMeta] = useState(""); const [orc, setOrc] = useState("");
  useEffect(() => { setMeta(l.meta != null ? String(l.meta).replace(".", ",") : ""); setOrc(l.orc != null ? String(l.orc).replace(".", ",") : ""); }, [l.chave, l.meta, l.orc]);
  useEffect(() => { const f = (e: KeyboardEvent) => { if (e.key === "Escape") onFechar(); }; window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, [onFechar]);
  // 01/dez: leitura pt-BR estrita (antes "60.50" virava 6050 e a meta "9.5" virava 95)
  const mud: Mudanca = {};
  const m = meta.trim() ? lerDecimalBR(meta, 2) : null, o = orc.trim() ? lerReaisBR(orc) : null;
  const minOrc = l.mkt === "shopee" ? ORCAMENTO_MINIMO_SHOPEE : 0.01;
  const erroMeta = l.mkt === "shopee" && l.aceitaMeta !== false && m != null && !(m > 0) ? "Meta inválida: use um número como 9,5." : "";
  const erroOrc = o == null || o === l.orc ? "" : Number.isNaN(o) ? "Valor inválido: use 60,00 ou 1.500,00." : o < minOrc ? `O mínimo é ${formatBRL(minOrc)} por dia.` : "";
  if (l.mkt === "shopee" && l.aceitaMeta !== false && m != null && !erroMeta && m !== l.meta) mud.meta = m;
  if (o != null && !erroOrc && o !== l.orc) mud.orc = o;
  const campo = { width: 100, height: 36, border: "1px solid var(--pm-bc)", borderRadius: 8, background: "var(--pm-s)", color: "var(--pm-t)", padding: "0 8px", textAlign: "right" } as const;
  const linhaCampo = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 0", borderTop: "1px solid var(--pm-b)" } as const;
  const dado = (rot: string, v: string) => <div style={{ background: "var(--pm-s2)", borderRadius: 10, padding: "8px 10px" }}><span className="gz-nota" style={{ display: "block" }}>{rot}</span><b>{v}</b></div>;
  return (
    <aside className="pm-ui gz-ui" style={{ position: "fixed", inset: "0 0 0 auto", width: "min(420px, 100%)", background: "var(--pm-s)", borderLeft: "1px solid var(--pm-b)", boxShadow: "-12px 0 32px rgba(0,0,0,.18)",
      padding: 18, display: "flex", flexDirection: "column", gap: 14, overflow: "auto", zIndex: 40, color: "var(--pm-t)", fontSize: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
        <div style={{ display: "flex", gap: 10, minWidth: 0 }}><Foto src={foto} mkt={l.mkt} tam={48} />
          <div style={{ minWidth: 0 }}><h2 className="gz-h2">{l.nome}</h2><span className="gz-nota">{l.loja} · campanha {l.campaignId}</span></div></div>
        <button type="button" className="gz-btn gz-btn--outline" onClick={onFechar}>Fechar</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {dado("Investido", formatBRL(l.inv))}{dado("Vendas do ADS", formatBRL(l.vendas))}
        {dado("Retorno (ROAS)", fx(l.roas))}{dado("Empate", l.eq != null ? fx(l.eq) : "sem margem conhecida")}
        {dado("Impressões", l.impressoes != null ? formatNumber(l.impressoes) : "—")}{dado("Cliques", l.cliques != null ? formatNumber(l.cliques) : "—")}
        {dado("Custo por clique", l.cpc != null ? formatBRL(l.cpc) : "—")}{dado("Taxa de clique", l.ctr != null ? `${l.ctr.toFixed(2).replace(".", ",")}%` : "—")}
        {dado("Pedidos", l.pedidos != null ? formatNumber(l.pedidos) : "—")}{dado("Sobrou depois do ADS", l.sobra != null ? formatBRL(l.sobra) : "—")}
      </div>
      <div>
        <h2 className="gz-h2" style={{ fontSize: 14 }}>Ajustar</h2>
        {podeAlterar(l) ? (<>
          {l.mkt === "shopee" && (l.aceitaMeta === false
            ? <p className="gz-nota" style={{ margin: "6px 0" }}>Esta campanha não usa meta de ROAS (lance manual).</p>
            : <div style={linhaCampo}><label htmlFor="ads-meta">Meta de ROAS</label><input id="ads-meta" inputMode="decimal" value={meta} onChange={(e) => setMeta(e.target.value)} style={campo} /></div>)}
          <div style={linhaCampo}><label htmlFor="ads-orc">Orçamento por dia (R$)</label><input id="ads-orc" inputMode="decimal" value={orc} onChange={(e) => setOrc(e.target.value)} style={campo} /></div>
          <div style={linhaCampo}><span>Situação: <b>{l.situacao === "ativa" ? "ligada" : l.situacao ?? "—"}</b></span>
            <Chave ligada={l.situacao === "ativa"} bloqueada={l.situacao === "encerrada" || l.situacao == null} dica={l.situacao === "ativa" ? "Pausar a campanha" : "Ligar a campanha"} onClick={onChave} /></div>
          {(erroMeta || erroOrc) && <p role="alert" style={{ margin: "6px 0 0", color: "var(--pm-r)", fontSize: 13 }}>{erroMeta || erroOrc}</p>}
          <div style={{ marginTop: 10 }}><button type="button" className="gz-btn gz-btn--primary" disabled={!Object.keys(mud).length || !!erroMeta || !!erroOrc} onClick={() => onAplicar(mud)}>Conferir e aplicar</button></div>
        </>) : (<>
          <p className="gz-nota" style={{ margin: "6px 0" }}>O Mercado Livre não aceita alteração pelo sistema. Meta de hoje: <b>{fx(l.meta)}</b>{l.eq != null && <>; para empatar precisa de <b>{fx(l.eq)}</b></>}.</p>
          <a className="gz-btn gz-btn--primary" href={urlCampanhaML(l.campaignId)} target="_blank" rel="noreferrer">Abrir no Mercado Ads <ExternalLink className="h-3.5 w-3.5" /></a>
        </>)}
      </div>
      {l.mkt === "amazon"
        ? <a href={`/ads-amazon?campanha=${l.campaignId}`} className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }}>Ver dia a dia na tela da Amazon</a>
        : <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }} onClick={onAnalise}>Ver dia a dia e o que mudou</button>}
    </aside>
  );
}

// ─────────────────────────────────────────────────────────── dashboard (os gráficos)
function Painel({ sp, range, amz, shopee, tot, linhas, onFaixa }: {
  sp: Sp; range: PeriodRange; amz: PainelAmz | undefined; shopee: PainelShopee | undefined;
  tot: Record<Mkt, { inv: number; vd: number; n: number; sobra: number | null }>; linhas: Linha[]; onFaixa: (c: Classificacao) => void;
}) {
  const quer = (m: Mkt) => (sp.mk === m || sp.mk === "todos") && (m === "shopee" || sp.emp !== "svl");
  const diasQ = useQuery({
    queryKey: ["ads-central", "dias", sp.mk, sp.emp ?? "", range.from, range.to], staleTime: 5 * 60_000, placeholderData: (a) => a,
    queryFn: async () => {
      const m = new Map<string, { inv: number; vd: number }>();
      const soma = (d: string, inv: unknown, vd: unknown) => { const x = m.get(d) ?? { inv: 0, vd: 0 }; x.inv += n(inv); x.vd += n(vd); m.set(d, x); };
      if (quer("shopee")) {
        let cons = supabaseExternal.from("shopee_ads_diario").select("data,gasto,gmv_direto").gte("data", range.from).lte("data", range.to);
        if (sp.emp) cons = cons.eq("shop_id", EMPRESA_SHOPEE[sp.emp].shop);
        const { data } = await cons;
        for (const r of (data ?? []) as { data: string; gasto: number; gmv_direto: number }[]) soma(r.data, r.gasto, r.gmv_direto);
      }
      if (quer("ml")) {
        const { data } = await supabaseExternal.from("ml_ads_diario").select("data,gasto,vendas_total").gte("data", range.from).lte("data", range.to);
        for (const r of (data ?? []) as { data: string; gasto: number; vendas_total: number }[]) soma(r.data, r.gasto, r.vendas_total);
      }
      return m;
    },
  });
  const faixasQ = useQuery({
    queryKey: ["ads-central", "faixas"], staleTime: 60 * 60_000,
    queryFn: async () => (await supabaseExternal.from("config_roas_faixas").select("roas_excelente,roas_bom,roas_ok,acos_alvo").eq("id", 1).maybeSingle()).data as ConfigFaixas | null,
  });
  const serie = useMemo(() => {
    const m = new Map(diasQ.data ?? []);
    if (quer("amazon")) for (const d of amz?.dias ?? []) { const x = m.get(d.data) ?? { inv: 0, vd: 0 }; m.set(d.data, { inv: x.inv + n(d.gasto), vd: x.vd + n(d.vendas) }); }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => ({ dia: `${d.slice(8, 10)}/${d.slice(5, 7)}`, investimento: v.inv, roas: v.inv > 0 ? v.vd / v.inv : 0 }));
  }, [diasQ.data, amz, sp.mk, sp.emp]); // eslint-disable-line react-hooks/exhaustive-deps
  const caixa = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 12, padding: 16, minWidth: 0 } as const;
  const linhaFx = { display: "grid", gridTemplateColumns: "auto 1fr auto auto", gap: "6px 12px", alignItems: "center", width: "100%", background: "none", border: 0, padding: "6px 0", font: "inherit", color: "inherit", textAlign: "left" } as const;

  const faixasShopee = CLASSIF_ALL.map((c) => {
    const rs = (shopee?.resumo ?? []).filter((r) => (r.classificacao_roas ?? "sem_dado") === c);
    return { c, qtd: rs.reduce((s, r) => s + n(r.anuncios), 0), inv: rs.reduce((s, r) => s + n(r.investimento), 0) };
  });
  const grupos = [
    { nome: "Dando lucro", dica: "retorno acima do empate", cor: "var(--pm-g)", ls: linhas.filter((l) => l.sobra != null && l.sobra >= 0) },
    { nome: "No prejuízo", dica: "retorno abaixo do empate", cor: "var(--pm-r)", ls: linhas.filter((l) => l.sobra != null && l.sobra < 0) },
    { nome: "Sem margem conhecida", dica: "o sistema não sabe o empate desta campanha", cor: "var(--pm-bc)", ls: linhas.filter((l) => l.sobra == null && l.inv > 0) },
  ];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 16 }}>
      <div style={caixa}>
        <h2 className="gz-h2">Investimento e ROAS por dia</h2>
        <div className="gz-nota">barras = investimento · linha = ROAS{quer("shopee") ? " · na Shopee, vendas diretas do anúncio" : ""}</div>
        <div style={{ height: 280, marginTop: 10 }}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={serie} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--pm-b)" />
              <XAxis dataKey="dia" tick={{ fontSize: 11 }} />
              <YAxis yAxisId="l" tick={{ fontSize: 11 }} tickFormatter={(v: number) => (v >= 1000 ? `R$ ${(v / 1000).toFixed(1).replace(".", ",")} mil` : `R$ ${v}`)} width={74} />
              <YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11 }} tickFormatter={(v: number) => `${v}x`} width={40} />
              <RTooltip formatter={(v, k) => (k === "roas" ? [fx(Number(v), 2), "ROAS"] : [formatBRL(Number(v)), "Investimento"])} />
              <Bar yAxisId="l" dataKey="investimento" fill="var(--pm-a)" radius={[3, 3, 0, 0]} />
              <Line yAxisId="r" dataKey="roas" stroke="var(--pm-g)" strokeWidth={2.5} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div style={caixa}>
        <h2 className="gz-h2">Para onde vai o investimento</h2>
        {sp.mk === "shopee" ? (<>
          <div className="gz-nota">por faixa de ROAS · clicar abre as campanhas já filtradas</div>
          <div style={{ display: "flex", height: 10, borderRadius: 6, overflow: "hidden", gap: 2, margin: "12px 0 6px" }}>
            {faixasShopee.filter((f) => f.inv > 0).map((f) => <i key={f.c} style={{ flex: f.inv, background: BUCKET_COLOR[f.c] }} />)}
          </div>
          {faixasShopee.map((f) => (
            <button key={f.c} type="button" onClick={() => onFaixa(f.c)} style={{ ...linhaFx, cursor: "pointer" }} className="pm-linha-hv">
              <i style={{ width: 10, height: 10, borderRadius: "50%", background: BUCKET_COLOR[f.c] }} />
              <span><b>{CLASSIF_META[f.c].label}</b> <span className="gz-nota">{bucketRegra(f.c, faixasQ.data ?? null)}</span></span>
              <b>{formatNumber(f.qtd)}</b><span style={{ minWidth: 90, textAlign: "right" }}>{formatBRL(f.inv)}</span>
            </button>
          ))}
          <Bolhas pts={shopee?.bolhas ?? []} />
        </>) : sp.mk === "todos" ? (<>
          <div className="gz-nota">por marketplace, no período</div>
          {(Object.keys(NOME_MKT) as Mkt[]).filter(quer).map((m) => (
            <div key={m} style={linhaFx}>
              <img src={ICONE_MKT[m]} alt="" style={{ width: 16, height: 16 }} />
              <span><b>{NOME_MKT[m]}</b> <span className="gz-nota">ROAS {tot[m].inv > 0 ? fx(tot[m].vd / tot[m].inv) : "—"} · sobrou {tot[m].sobra == null ? "—" : formatBRL(tot[m].sobra as number)}</span></span>
              <b>{formatNumber(tot[m].n)}</b><span style={{ minWidth: 90, textAlign: "right" }}>{formatBRL(tot[m].inv)}</span>
            </div>
          ))}
        </>) : (<>
          <div className="gz-nota">pelo resultado de cada campanha no período</div>
          {grupos.map((g) => (
            <div key={g.nome} style={linhaFx}>
              <i style={{ width: 10, height: 10, borderRadius: "50%", background: g.cor }} />
              <span><b>{g.nome}</b> <span className="gz-nota">{g.dica}</span></span>
              <b>{g.ls.length}</b><span style={{ minWidth: 90, textAlign: "right" }}>{formatBRL(g.ls.reduce((s, l) => s + l.inv, 0))}</span>
            </div>
          ))}
        </>)}
      </div>
    </div>
  );
}

/** Investimento × ROAS de cada anúncio da Shopee (o tamanho é a venda). */
function Bolhas({ pts }: { pts: { investimento: number; roas: number; vendas: number; classif: string }[] }) {
  const ps = pts.filter((p) => n(p.investimento) > 0);
  if (!ps.length) return null;
  const W = 520, H = 170, mx = Math.max(...ps.map((p) => n(p.investimento))), my = Math.max(...ps.map((p) => n(p.roas)), 1), mv = Math.max(...ps.map((p) => n(p.vendas)), 1);
  return (
    <svg viewBox={`0 0 ${W} ${H + 18}`} style={{ width: "100%", marginTop: 12 }} role="img" aria-label="Investimento e ROAS de cada anúncio">
      <line x1="0" y1={H} x2={W} y2={H} stroke="var(--pm-b)" />
      {ps.map((p, i) => (
        <circle key={i} cx={8 + (n(p.investimento) / mx) * (W - 24)} cy={H - 6 - (n(p.roas) / my) * (H - 16)} r={3 + Math.sqrt(n(p.vendas) / mv) * 9}
          fill={BUCKET_COLOR[(p.classif as Classificacao) in BUCKET_COLOR ? (p.classif as Classificacao) : "sem_dado"]} fillOpacity={0.55}>
          <title>{`${formatBRL(n(p.investimento))} investidos · ROAS ${fx(n(p.roas))} · ${formatBRL(n(p.vendas))} em vendas`}</title>
        </circle>
      ))}
      <text x="0" y={H + 14} fontSize="11" fill="var(--pm-t3)">menos investimento</text>
      <text x={W} y={H + 14} fontSize="11" fill="var(--pm-t3)" textAnchor="end">mais investimento · mais alto = ROAS maior</text>
    </svg>
  );
}
