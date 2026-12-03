import { BotaoSincronizar } from "@/components/BotaoSincronizar";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Warehouse,
  PackagePlus,
  Search,
  AlertTriangle,
  RefreshCw,
  Package as PackageIcon,
  Truck,
  Upload,
  Plus,
  Minus,
  Check,
  ChevronLeft,
  ChevronRight,
  CalendarClock,
  Loader2,
  Trash2,
  Send,
  Printer,
  FileText,
  Pencil,
  Archive,
  ArchiveRestore,
  ClipboardList,
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { LancarEstoqueEmMassa } from "@/components/fulfillment/LancarEstoqueEmMassa";
import { PlanoAmazonDialog, PlanosAmazonLista, type ItemReposicao } from "@/components/fulfillment/PlanoAmazon";
import { MargemFullCell, chaveMargem, useMargemFull } from "@/components/fulfillment/MargemFull";
import { arredondarCaixa, chaveCaixa, useCaixasAmazon } from "@/components/fulfillment/CaixaReposicao";
import { TarefasTab } from "@/components/fulfillment/TarefasTab";
import { QuadroTarefas } from "@/components/tarefas/QuadroTarefas";
import { CabecalhoFulfillment, Migalhas, nomeConta, usePainelFulfillment, type Destino, type EmpF } from "@/components/fulfillment/ui/Cabecalho";
import { ConfirmacaoPm, ETAPAS, QuadroEnvios, idxEtapa, type EnvioQ } from "@/components/fulfillment/ui/QuadroEnvios";
import { ConferenciaTab } from "@/components/fulfillment/ui/Conferencia";
import { ImportarEnviosAmazon, NotaRemessaML, RecebimentoAmazon } from "@/components/fulfillment/EnviosIntegracao";
import { EncaixotamentoAmazon } from "@/components/fulfillment/EncaixotamentoAmazon";
import { PackingNovo, ProtecaoPacking } from "@/components/fulfillment/ui/Packing";
import { NovoEnvioNovo } from "@/components/fulfillment/ui/NovoEnvio";
import { ReposicaoNova } from "@/components/fulfillment/ui/Reposicao";
import { InventarioNovo } from "@/components/fulfillment/ui/Inventario";
import { chaveIds, useIdsAnuncio } from "@/components/fulfillment/idsAnuncio";
import { confirmarSep, temHostSep } from "@/components/separacao/ui/dialogos";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  supabaseExternal,
  EXTERNAL_URL,
  EXTERNAL_PUBLISHABLE_KEY,
} from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { listarImpressoras } from "@/lib/impressoras";
import { pdfParaZpl } from "@/lib/pdfZpl";

// ─────────────────────────────────────────────────────────────────────────────
// Tipos

interface TinyDisp {
  disponivel: number;
  sincronizado: boolean;
  em: string | null;
}

interface InventarioRow {
  marketplace: string;
  shop_id: number | null;
  warehouse: string;
  sku_marketplace: string;
  sku: string | null;
  titulo: string | null;
  sellable: number | string | null;
  reserved: number | string | null;
  in_transit: number | string | null;
  unsellable: number | string | null;
  atualizado_em: string | null;
}

interface ReposicaoRow {
  marketplace: string;
  shop_id: number | null;
  empresa: string | null;
  sku: string;
  produto: string | null;
  eh_kit: boolean | null;
  und_dia: number | string | null;
  unidades_30d: number | string | null;
  estoque_full: number | string | null;
  em_transito: number | string | null;
  em_envio_aberto?: number | string | null;
  cobertura_atual_dias: number | string | null;
  cobertura_alvo_dias: number | string | null;
  estoque_empresa: number | string | null;
  estoque_sincronizado: boolean | null;
  necessidade: number | string | null;
  sugestao_envio: number | string | null;
  estoque_atualizado_em: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constantes / helpers

// Envios Full: além dos 3 integrados (estoque/reposição), a equipe manda
// remessa para os outros canais — entram só no quadro de Envios (packing).
const MKT_LABEL: Record<string, string> = {
  amazon: "Amazon",
  mercadolivre: "Mercado Livre",
  shopee: "Shopee",
  tiktok: "TikTok Shop",
  temu: "Temu",
  shein: "Shein",
  olist: "Olist",
  magalu: "Magalu",
};
const MKT_COLOR: Record<string, string> = {
  amazon: "#232F3E",
  mercadolivre: "#FFE600",
  shopee: "#EE4D2D",
  tiktok: "#111111",
  temu: "#F97316",
  shein: "#3B3B3B",
  olist: "#1E88E5",
  magalu: "#0086FF",
};
const MKT_ORDER = ["amazon", "mercadolivre", "shopee", "tiktok", "temu", "shein", "olist", "magalu"];

// Cores do design (paleta Claude Design) por marketplace — para barras/badges.
function MKT_COR(mkt: string): string {
  if (mkt === "shopee") return "#6E56CF";
  if (mkt === "mercadolivre") return "#E0A72E";
  if (mkt === "amazon") return "#2E9E8F";
  return "#8A93A3";
}
function MKT_SOFT(mkt: string): string {
  if (mkt === "shopee") return "#F1EEFC";
  if (mkt === "mercadolivre") return "#FDF6E6";
  if (mkt === "amazon") return "#EAF6F4";
  return "#F2F3F6";
}

type MktFiltro = "todos" | "amazon" | "mercadolivre" | "shopee";
type SubTab = "inventario" | "reposicao" | "envios" | "conferencia" | "tarefas";

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : 0;
};

const rowKey = (r: { marketplace: string; shop_id?: number | null; sku: string }) => `${r.marketplace}|${r.shop_id ?? 0}|${r.sku}`;
// Empresa dona de cada conta (as contas NÃO compartilham estoque no CD).
const EMPRESA_POR_SHOP: Record<number, string> = {
  522186766: "ACZ Pet", 1107117809: "ACZ Pet", 900001: "ACZ Pet",
  759046323: "SVL Store", 1299638625: "SVL Store", 900002: "SVL Store",
};
type EmpFiltro = "todas" | "ACZ Pet" | "SVL Store";
const EMPRESA_CURTA = (e: string | null | undefined) => (e === "SVL Store" ? "SVL" : e === "ACZ Pet" ? "Ottz" : e ?? "");

// Busca a melhor foto por SKU (view_foto_produto = fallback Tiny-novo > Shopee CDN
// > ML CDN > Tiny-antigo) apenas dos SKUs visíveis, em lotes ≤300 para nunca
// esbarrar no corte de 1.000 linhas do PostgREST. Lookup por SKU, não agregação.
function useFotos(skus: (string | null | undefined)[]) {
  const chave = useMemo(
    () => Array.from(new Set(skus.filter((s): s is string => !!s))).sort(),
    [skus],
  );
  return useQuery({
    queryKey: ["fulfillment", "fotos", chave],
    enabled: chave.length > 0,
    staleTime: 30 * 60 * 1000,
    queryFn: async (): Promise<Record<string, string>> => {
      const map: Record<string, string> = {};
      for (let i = 0; i < chave.length; i += 300) {
        const lote = chave.slice(i, i + 300);
        const { data, error } = await supabaseExternal
          .from("view_foto_produto")
          .select("sku,foto")
          .in("sku", lote);
        if (error) throw error;
        for (const r of (data ?? []) as { sku: string; foto: string | null }[]) {
          if (r.foto) map[r.sku] = r.foto;
        }
      }
      return map;
    },
  });
}

function Thumb({ url, alt }: { url?: string | null; alt?: string }) {
  if (!url) {
    return (
      <div className="h-9 w-9 rounded bg-muted flex items-center justify-center shrink-0">
        <PackageIcon className="h-4 w-4 text-muted-foreground" />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={alt ?? ""}
      loading="lazy"
      className="h-9 w-9 rounded object-cover bg-muted shrink-0"
      onError={(e) => {
        (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
      }}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Route

// envio = id do envio aberto (tela de packing) ou "novo" (novo envio): as telas de dentro têm endereço.
type SearchParams = { tab: SubTab; mkt: MktFiltro; emp: EmpFiltro; q: string; somenteSugestao: boolean; envio?: string };

export const Route = createFileRoute("/fulfillment")({
  validateSearch: (s: Record<string, unknown>): SearchParams => ({
    // Envios é a aba padrão (pedido do dono, 17/set): é o quadro que a equipe usa todo dia.
    tab: s.tab === "inventario" ? "inventario" : s.tab === "reposicao" ? "reposicao" : s.tab === "tarefas" ? "tarefas" : s.tab === "conferencia" ? "conferencia" : "envios",
    emp: (["todas", "ACZ Pet", "SVL Store"].includes(s.emp as string) ? (s.emp as EmpFiltro) : "todas"),
    mkt: (["todos", "amazon", "mercadolivre", "shopee"].includes(s.mkt as string)
      ? (s.mkt as MktFiltro)
      : "todos"),
    q: typeof s.q === "string" ? s.q : "",
    somenteSugestao: s.somenteSugestao === false || s.somenteSugestao === "false" ? false : true,
    envio: typeof s.envio === "string" && s.envio ? s.envio : undefined,
  }),
  component: FulfillmentPage,
});

// ─────────────────────────────────────────────────────────────────────────────
// Page

function FulfillmentPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  const tab = search.tab;
  const mkt = search.mkt;
  const q = search.q;
  const somenteSugestao = search.somenteSugestao;

  const update = (next: Partial<SearchParams>) =>
    navigate({ search: { ...search, ...next }, replace: true });

  const invQuery = useQuery({
    queryKey: ["fulfillment", "inventario", mkt],
    queryFn: async (): Promise<InventarioRow[]> => {
      // paginado: o PostgREST corta em 1.000 linhas (eram 899 em 22/out e crescendo)
      const todas: InventarioRow[] = [];
      for (let de = 0; ; de += 1000) {
        let query = supabaseExternal
          .from("estoque_fulfillment")
          .select(
            "marketplace,shop_id,warehouse,sku_marketplace,sku,titulo,sellable,reserved,in_transit,unsellable,atualizado_em",
          )
          .order("sellable", { ascending: false })
          .order("sku_marketplace")
          .range(de, de + 999);
        if (mkt !== "todos") query = query.eq("marketplace", mkt);
        const { data, error } = await query;
        if (error) throw error;
        todas.push(...((data ?? []) as InventarioRow[]));
        if ((data ?? []).length < 1000) break;
      }
      return todas;
    },
    enabled: tab === "inventario",
  });

  // Disponível no Tiny (depósito Geral; kit = quantos dá para montar) por SKU: o MESMO número da
  // coluna da Reposição (view_reposicao_full.estoque_empresa), para o Inventário. Só leitura.
  const tinyQuery = useQuery({
    queryKey: ["fulfillment", "tiny-disponivel"],
    queryFn: async (): Promise<Map<string, TinyDisp>> => {
      const { data, error } = await supabaseExternal
        .from("view_reposicao_full")
        .select("sku,estoque_empresa,estoque_sincronizado,estoque_atualizado_em");
      if (error) throw error;
      const m = new Map<string, TinyDisp>();
      for (const r of (data ?? []) as Array<{ sku: string | null; estoque_empresa: number | string | null; estoque_sincronizado: boolean | null; estoque_atualizado_em: string | null }>) {
        if (!r.sku || m.has(r.sku)) continue;
        m.set(r.sku, { disponivel: num(r.estoque_empresa), sincronizado: r.estoque_sincronizado !== false, em: r.estoque_atualizado_em });
      }
      return m;
    },
    enabled: tab === "inventario",
  });

  const repQuery = useQuery({
    queryKey: ["fulfillment", "reposicao", mkt],
    queryFn: async (): Promise<ReposicaoRow[]> => {
      let query = supabaseExternal
        .from("view_reposicao_full")
        .select(
          "marketplace,shop_id,empresa,sku,produto,eh_kit,und_dia,unidades_30d,estoque_full,em_transito,em_envio_aberto,cobertura_atual_dias,cobertura_alvo_dias,estoque_empresa,estoque_sincronizado,necessidade,sugestao_envio,estoque_atualizado_em,prazo_envio_dias,cobertura_base_dias,peso_kg",
        )
        .order("sugestao_envio", { ascending: false });
      if (mkt !== "todos") query = query.eq("marketplace", mkt);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as ReposicaoRow[];
    },
    enabled: tab === "reposicao",
  });

  // destaque = envio que a faixa "Pede ação" mandou olhar (o quadro rola até ele)
  const [destaque, setDestaque] = useState<string | null>(null);
  const irPara = (d: Destino) => {
    setDestaque(d.destaque ?? null);
    navigate({ search: { ...search, tab: d.aba, envio: undefined }, replace: true });
  };
  const abrirEnvio = (id: string | null) => navigate({ search: { ...search, tab: "envios", envio: id ?? undefined } });
  const dentro = tab === "envios" && !!search.envio;
  const envioAbertoQ = useQuery({
    queryKey: ["fulfillment", "envio-rotulo", search.envio],
    enabled: dentro && search.envio !== "novo",
    queryFn: async () => {
      const { data } = await supabaseExternal.from("fulfillment_envios").select("numero, marketplace, empresa").eq("id", search.envio as string).maybeSingle();
      return data as { numero: string | null; marketplace: string; empresa: string | null } | null;
    },
  });
  const rotuloEnvio = envioAbertoQ.data?.numero
    ? (/^\d+$/.test(envioAbertoQ.data.numero) ? `#${envioAbertoQ.data.numero}` : envioAbertoQ.data.numero)
    : "Envio";

  return (
    <TooltipProvider delayDuration={200}>
      <div className="w-full flex flex-col gap-[18px] px-6 md:px-8 py-6">
        {dentro ? (
          <Migalhas
            onVoltar={() => abrirEnvio(null)}
            itens={[
              { t: "Fulfillment", onClick: () => abrirEnvio(null) },
              { t: "Envios", onClick: () => abrirEnvio(null) },
              search.envio === "novo"
                ? { t: "Novo envio" }
                : { t: envioAbertoQ.data ? `${rotuloEnvio} · ${nomeConta(envioAbertoQ.data.marketplace, envioAbertoQ.data.empresa)}` : rotuloEnvio, mono: true },
            ]}
          />
        ) : (
          <CabecalhoFulfillment
            emp={search.emp}
            mkt={mkt}
            aba={tab}
            onEmp={(e) => update({ emp: e })}
            onMkt={(m) => update({ mkt: m })}
            onAba={(a) => { setDestaque(null); update({ tab: a }); }}
            onIr={irPara}
            busca={(tab === "reposicao" || tab === "inventario") ? (
              <div className="relative w-full max-w-[300px]">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => update({ q: e.target.value })}
                  placeholder="Produto, SKU ou nº do anúncio (MLB, ASIN…)"
                  className="pl-8 h-8 bg-card text-[12.5px]"
                />
              </div>
            ) : null}
          />
        )}

        {tab === "reposicao" && (
          <ReposicaoTab
            rows={(repQuery.data ?? []).filter((r) => search.emp === "todas" || (r.empresa ?? EMPRESA_POR_SHOP[r.shop_id ?? 0]) === search.emp)}
            loading={repQuery.isLoading}
            error={(repQuery.error as Error | null)?.message ?? null}
            busca={q}
            somenteSugestao={somenteSugestao}
            onToggleSugestao={(v) => update({ somenteSugestao: v })}
            emp={search.emp}
            onNovoEnvio={() => abrirEnvio("novo")}
          />
        )}

        {tab === "inventario" && (
          <InventarioTab
            rows={(invQuery.data ?? []).filter((r) => search.emp === "todas" || EMPRESA_POR_SHOP[r.shop_id ?? 0] === search.emp)}
            loading={invQuery.isLoading}
            error={(invQuery.error as Error | null)?.message ?? null}
            busca={q}
            tiny={tinyQuery.data}
            mkt={mkt}
            emp={search.emp}
          />
        )}

        {tab === "envios" && (
          <EnviosTab
            emp={search.emp}
            mkt={mkt}
            destaque={destaque}
            envio={search.envio ?? null}
            onEnvio={abrirEnvio}
            onReposicao={() => irPara({ aba: "reposicao" })}
          />
        )}

        {tab === "conferencia" && <ConferenciaTab emp={search.emp} mkt={mkt} onAbrirEnvio={abrirEnvio} />}

        {tab === "tarefas" && (
          <ProtecaoPacking antigo={<TarefasTab ativo />}>
            <QuadroTarefas escopo="galpao" />
          </ProtecaoPacking>
        )}
      </div>
    </TooltipProvider>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Reposição

type ColRepo = "produto" | "canal" | "vendas" | "mc" | "estoque" | "transito" | "envio" | "cobertura" | "necessidade" | "sugestao" | "tiny";

function ReposicaoTab({
  rows,
  loading,
  error,
  busca,
  somenteSugestao,
  onToggleSugestao,
  emp,
  onNovoEnvio,
}: {
  rows: ReposicaoRow[];
  loading: boolean;
  error: string | null;
  busca: string;
  somenteSugestao: boolean;
  onToggleSugestao: (v: boolean) => void;
  emp: EmpF;
  onNovoEnvio: () => void;
}) {
  // seleção e quantidade a enviar — estado de trabalho (ação em andamento)
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [qtd, setQtd] = useState<Record<string, number>>({});
  const [envioAberto, setEnvioAberto] = useState(false);
  // envio à Amazon pela API (plano criado daqui; não cria envio no app)
  const [planoAmazon, setPlanoAmazon] = useState<{ chave: number; empresa: string | null; itens?: ItemReposicao[]; planoId?: string } | null>(null);
  const { data: fotos = {} } = useFotos(rows.map((r) => r.sku));
  const { data: margens } = useMargemFull();
  const { data: caixas } = useCaixasAmazon();
  const caixaDe = (r: ReposicaoRow) => (r.marketplace === "amazon" ? caixas?.get(chaveCaixa(r.shop_id, r.sku)) : undefined);

  // ordenar por coluna (clique no título; de novo inverte; 3º clique volta à ordem do motor)
  const [ordem, setOrdem] = useState<{ col: ColRepo; dir: 1 | -1 } | null>(null);
  const clicarOrdem = (col: ColRepo) =>
    setOrdem((o) => (!o || o.col !== col ? { col, dir: col === "produto" || col === "canal" ? 1 : -1 } : o.dir === -1 && col !== "produto" && col !== "canal" ? { col, dir: 1 } : o.dir === 1 && (col === "produto" || col === "canal") ? { col, dir: -1 } : null));

  // busca também pelo número do anúncio no marketplace (MLB, ASIN, SKU da Amazon, id da Shopee)
  const idsQ = useIdsAnuncio(busca.trim().length > 0);
  const filtradas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    const ids = idsQ.data;
    const lista = rows.filter((r) => {
      if (somenteSugestao && num(r.sugestao_envio) <= 0) return false;
      if (!termo) return true;
      return (
        (r.produto ?? "").toLowerCase().includes(termo) ||
        (r.sku ?? "").toLowerCase().includes(termo) ||
        (ids?.get(chaveIds(r.shop_id, r.sku)) ?? "").includes(termo)
      );
    });
    if (!ordem) return lista;
    const val = (r: ReposicaoRow): number | string => {
      switch (ordem.col) {
        case "produto": return (r.produto ?? "").toLowerCase();
        case "canal": return `${MKT_LABEL[r.marketplace] ?? r.marketplace} ${r.empresa ?? ""}`;
        case "vendas": return num(r.unidades_30d);
        case "mc": { const m = margens?.get(chaveMargem(r.shop_id, r.sku)); return m?.mc_pct_full != null ? Number(m.mc_pct_full) : -1e9; }
        case "estoque": return num(r.estoque_full);
        case "transito": return num(r.em_transito);
        case "envio": return num(r.em_envio_aberto);
        case "cobertura": return num(r.cobertura_atual_dias);
        case "necessidade": return num(r.necessidade);
        case "sugestao": return num(r.sugestao_envio);
        case "tiny": return num(r.estoque_empresa);
      }
    };
    return [...lista].sort((a, b) => {
      const va = val(a), vb = val(b);
      const c = typeof va === "string" ? va.localeCompare(vb as string) : (va as number) - (vb as number);
      return c * ordem.dir;
    });
  }, [rows, busca, somenteSugestao, ordem, margens, idsQ.data]);
  const th = (col: ColRepo, rotulo: string, alinhar: "left" | "right", dica?: string) => (
    <th className={cn("font-semibold px-3 py-3", alinhar === "right" ? "text-right" : "text-left")} title={dica} aria-sort={ordem?.col === col ? (ordem.dir === 1 ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={() => clicarOrdem(col)}
        className={cn("inline-flex items-center gap-1 uppercase tracking-wide hover:text-foreground", ordem?.col === col && "text-foreground")}
      >
        {rotulo}
        <span className={cn("text-[10px]", ordem?.col === col ? "opacity-100" : "opacity-35")}>{ordem?.col === col ? (ordem.dir === 1 ? "▲" : "▼") : "⇅"}</span>
      </button>
    </th>
  );

  const valorAEnviar = (r: ReposicaoRow) => {
    const k = rowKey(r);
    if (qtd[k] !== undefined) return qtd[k];
    const cx = caixaDe(r);
    return cx ? arredondarCaixa(num(r.sugestao_envio), cx.un, num(r.estoque_empresa)) : num(r.sugestao_envio);
  };

  const selecionadas = useMemo(
    () => filtradas.filter((r) => sel[rowKey(r)] && valorAEnviar(r) > 0),
    [filtradas, sel, qtd, caixas],
  );
  const totalUnidades = selecionadas.reduce((s, r) => s + valorAEnviar(r), 0);

  const repKpis = useMemo(() => {
    let abaixo = 0, sugeridas = 0;
    for (const r of filtradas) {
      if (num(r.cobertura_atual_dias) < num(r.cobertura_alvo_dias)) abaixo++;
      sugeridas += num(r.sugestao_envio);
    }
    return { abaixo, sugeridas };
  }, [filtradas]);

  const todasMarcadas = filtradas.length > 0 && filtradas.every((r) => sel[rowKey(r)]);
  const marcarTodas = (v: boolean) => {
    const next: Record<string, boolean> = { ...sel };
    for (const r of filtradas) next[rowKey(r)] = v;
    setSel(next);
  };

  if (error) {
    return (
      <Card className="p-4 border-red-500/40 bg-red-500/5 text-sm text-red-600 dark:text-red-300">
        Erro ao carregar reposição: {error}
      </Card>
    );
  }

  const antigo = (
    <div className="flex flex-col gap-4">
      <section className="grid grid-cols-2 xl:grid-cols-4 gap-[14px]">
        <InvKpi label="SKUs abaixo da cobertura-alvo" value={repKpis.abaixo} loading={loading} color="var(--color-destructive)" />
        <InvKpi label="Unidades sugeridas" value={repKpis.sugeridas} loading={loading} color="var(--color-primary)" />
      </section>

      <PlanosAmazonLista onAbrir={(planoId, empresa) => setPlanoAmazon({ chave: Date.now(), empresa, planoId })} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer">
          <Checkbox
            checked={somenteSugestao}
            onCheckedChange={(c) => onToggleSugestao(c === true)}
          />
          Mostrar só itens com sugestão de envio
        </label>
        <span className="text-xs text-muted-foreground">
          {loading ? "Carregando..." : `${formatNumber(filtradas.length)} SKUs`}
        </span>
      </div>

      <Card className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-3 w-10">
                  <Checkbox
                    checked={todasMarcadas}
                    onCheckedChange={(c) => marcarTodas(c === true)}
                    aria-label="Selecionar todos"
                  />
                </th>
                {th("produto", "Produto", "left")}
                {th("canal", "Canal", "left")}
                {th("vendas", "Vendas 30d", "right", "Unidades vendidas nos últimos 30 dias NESTE canal e conta, só as que saíram do CD (Full/FBA) — a mesma base da cobertura e da sugestão. Embaixo, a média por dia.")}
                {th("mc", "MC 30d Full", "right", "Margem de contribuição média dos últimos 30 dias nas vendas que saíram do Full/FBA nesta conta (recebido − custo − imposto, sem ADS e sem armazenagem). Embaixo: margem por unidade e a margem das vendas FORA do Full, para comparar.")}
                {th("estoque", "Estoque CD", "right")}
                {th("transito", "Em trânsito", "right")}
                {th("envio", "Em envio", "right", "Unidades planejadas nos envios ABERTOS da aba Envios (separando/embalar/etiquetas/pronto) — já descontadas da necessidade e da sugestão. Envio marcado como enviado sai daqui e vira Em trânsito no sync.")}
                {th("cobertura", "Cobertura", "right")}
                {th("necessidade", "Necessidade", "right")}
                {th("sugestao", "Sugestão", "right")}
                <th className="text-right font-semibold px-3 py-3">A enviar</th>
                {th("tiny", "Disponível Tiny", "right", "Disponível no depósito Geral do Tiny (saldo − reservado). Kit = quantos dá para montar com os componentes.")}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i} className="border-t">
                    <td colSpan={13} className="px-3 py-3">
                      <Skeleton className="h-6 w-full" />
                    </td>
                  </tr>
                ))
              ) : filtradas.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-3 py-12 text-center text-sm text-muted-foreground">
                    Nenhum item para reposição com os filtros atuais
                  </td>
                </tr>
              ) : (
                filtradas.map((r) => {
                  const k = rowKey(r);
                  const enviar = valorAEnviar(r);
                  const cx = caixaDe(r);
                  const estoqueEmpresa = num(r.estoque_empresa);
                  const semEstoque = enviar > estoqueEmpresa;
                  return (
                    <tr key={k} className={cn("border-t hover:bg-accent/40 transition", sel[k] && "bg-accent/30")}>
                      <td className="px-3 py-2">
                        <Checkbox
                          checked={!!sel[k]}
                          onCheckedChange={(c) => setSel((s) => ({ ...s, [k]: c === true }))}
                        />
                      </td>
                      <td className="px-3 py-2 max-w-[340px]">
                        <div className="flex items-center gap-2.5">
                          <Thumb url={fotos[r.sku]} alt={r.produto ?? ""} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate">{r.produto ?? "—"}</span>
                              {r.eh_kit && (
                                <Badge variant="secondary" className="h-4 px-1 text-[10px] shrink-0">
                                  kit
                                </Badge>
                              )}
                            </div>
                            <span className="font-mono text-[11px] text-muted-foreground">{r.sku}</span>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className="text-[11px] font-semibold px-2 py-0.5 rounded-[5px] whitespace-nowrap"
                          style={{ background: MKT_SOFT(r.marketplace), color: MKT_COR(r.marketplace) }}
                        >
                          {MKT_LABEL[r.marketplace] ?? r.marketplace}
                        </span>
                        <div className="text-[10.5px] text-muted-foreground mt-0.5">{EMPRESA_CURTA(r.empresa ?? EMPRESA_POR_SHOP[r.shop_id ?? 0])}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px]">
                        <div className={num(r.unidades_30d) > 0 ? "font-semibold" : "text-muted-foreground"}>{formatNumber(num(r.unidades_30d))}</div>
                        <div className="text-[10.5px] text-muted-foreground">{num(r.und_dia).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}/dia</div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <MargemFullCell m={margens?.get(chaveMargem(r.shop_id, r.sku))} />
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px] font-semibold">{formatNumber(num(r.estoque_full))}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px] text-[#4A7BD9]">
                        {formatNumber(num(r.em_transito))}
                      </td>
                      <td className={cn("px-3 py-2.5 text-right tabular-nums font-mono text-[13px]", num(r.em_envio_aberto) > 0 ? "text-[#7A5CC7] font-semibold" : "text-muted-foreground")}>
                        {formatNumber(num(r.em_envio_aberto))}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <CoberturaPill dias={num(r.cobertura_atual_dias)} alvo={num(r.cobertura_alvo_dias)} />
                      </td>
                      <td className={cn("px-3 py-2.5 text-right tabular-nums font-mono text-[13px]", num(r.necessidade) > 0 ? "text-destructive font-semibold" : "text-muted-foreground")}>
                        {formatNumber(num(r.necessidade))}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px] font-semibold">
                        {formatNumber(num(r.sugestao_envio))}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Input
                          type="number"
                          min={0}
                          value={enviar}
                          onChange={(e) =>
                            setQtd((prev) => ({ ...prev, [k]: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))
                          }
                          className={cn(
                            "h-8 w-20 text-right tabular-nums ml-auto",
                            cx && enviar > 0 && enviar % cx.un !== 0 && "border-amber-500 text-amber-700 dark:text-amber-400",
                          )}
                        />
                        {cx && cx.un > 1 && (
                          <div
                            className={cn(
                              "text-[10.5px] mt-0.5 whitespace-nowrap",
                              enviar > 0 && enviar % cx.un !== 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
                            )}
                            title={`Modelo de caixa da Amazon: ${cx.nome ?? `caixa com ${cx.un}`}`}
                          >
                            {enviar > 0 && enviar % cx.un !== 0
                              ? `não fecha caixa de ${cx.un}`
                              : `${formatNumber(enviar / cx.un)} cx de ${cx.un}`}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {semEstoque ? (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                {formatNumber(estoqueEmpresa)}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>
                              Disponível no Tiny ({formatNumber(estoqueEmpresa)}) menor que a quantidade a enviar
                              ({formatNumber(enviar)})
                            </TooltipContent>
                          </Tooltip>
                        ) : (
                          <span className="text-muted-foreground">{formatNumber(estoqueEmpresa)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {selecionadas.length > 0 && (
          <div className="flex items-center justify-between px-4 py-3 border-t bg-muted/30">
            <span className="text-sm">
              <strong>{selecionadas.length}</strong> SKUs · <strong>{formatNumber(totalUnidades)}</strong> unidades
            </span>
            <Button size="sm" className="gap-2" onClick={() => setEnvioAberto(true)}>
              <PackagePlus className="h-4 w-4" /> Montar envio
            </Button>
          </div>
        )}
      </Card>

      <EnvioSheet
        aberto={envioAberto}
        onFechar={() => setEnvioAberto(false)}
        onAmazon={(empresa, its) => {
          setEnvioAberto(false);
          setPlanoAmazon({ chave: Date.now(), empresa, itens: its.map((i) => ({ sku: i.sku, quantidade: i.quantidade, titulo: i.produto })) });
        }}
        itens={selecionadas.map((r) => ({
          marketplace: r.marketplace,
          empresa: r.empresa ?? EMPRESA_POR_SHOP[r.shop_id ?? 0] ?? null,
          sku: r.sku,
          produto: r.produto,
          foto: fotos[r.sku] ?? null,
          quantidade: valorAEnviar(r),
        }))}
      />
    </div>
  );

  return (
    <>
      <ProtecaoPacking antigo={antigo}>
        <ReposicaoNova
          rows={rows.filter((r) => {
            const termo = busca.trim().toLowerCase();
            return !termo || (r.produto ?? "").toLowerCase().includes(termo) || (r.sku ?? "").toLowerCase().includes(termo);
          })}
          loading={loading}
          emp={emp}
          fotos={fotos}
          margens={margens}
          caixas={caixas}
          planos={<PlanosAmazonLista onAbrir={(planoId, empresa) => setPlanoAmazon({ chave: Date.now(), empresa, planoId })} />}
          onAmazon={(empresa, its) => setPlanoAmazon({ chave: Date.now(), empresa, itens: its })}
          onNovoEnvio={onNovoEnvio}
        />
      </ProtecaoPacking>
      {planoAmazon && (
        <PlanoAmazonDialog
          key={planoAmazon.chave}
          aberto
          onFechar={() => setPlanoAmazon(null)}
          empresa={planoAmazon.empresa}
          itens={planoAmazon.itens}
          planoId={planoAmazon.planoId ?? null}
        />
      )}
    </>
  );
}

function EnvioSheet({
  aberto,
  onFechar,
  itens,
  onAmazon,
}: {
  aberto: boolean;
  onFechar: () => void;
  itens: { marketplace: string; empresa: string | null; sku: string; produto: string | null; foto: string | null; quantidade: number }[];
  onAmazon?: (empresa: string | null, itens: { sku: string; produto: string | null; quantidade: number }[]) => void;
}) {
  // Um bloco por canal E empresa: o envio vai para o CD da conta certa.
  const porCanal = useMemo(() => {
    const map = new Map<string, typeof itens>();
    for (const it of itens) {
      const k = `${it.marketplace}|${it.empresa ?? ""}`;
      const arr = map.get(k) ?? [];
      arr.push(it);
      map.set(k, arr);
    }
    const chaves = [...map.keys()].sort((a, b) => {
      const [ma, ea] = a.split("|"); const [mb, eb] = b.split("|");
      return (MKT_ORDER.indexOf(ma) - MKT_ORDER.indexOf(mb)) || ea.localeCompare(eb);
    });
    return chaves.map((k) => ({ marketplace: k.split("|")[0], empresa: k.split("|")[1] || null, itens: map.get(k)! }));
  }, [itens]);

  return (
    <Sheet open={aberto} onOpenChange={(o) => !o && onFechar()}>
      <SheetContent className="w-full sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <PackagePlus className="h-5 w-5" /> Envio Full — rascunho
          </SheetTitle>
        </SheetHeader>

        <div className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
          <strong>Amazon:</strong> "Criar envio na Amazon" monta o plano lá pela API (caixas pelos modelos) até a escolha do
          destino. Mercado Livre e Shopee: confira e copie a lista para criar o envio no marketplace.
        </div>

        <div className="mt-4 space-y-5">
          {porCanal.map(({ marketplace, empresa, itens }) => {
            const total = itens.reduce((s, i) => s + i.quantidade, 0);
            return (
              <div key={`${marketplace}|${empresa ?? ""}`}>
                <div className="flex items-center justify-between mb-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                    <MktDot marketplace={marketplace} />
                    {empresa && <span className="text-xs text-muted-foreground font-normal">· {EMPRESA_CURTA(empresa)}</span>}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {itens.length} SKUs · {formatNumber(total)} un.
                  </span>
                </div>
                {marketplace === "amazon" && onAmazon && (
                  <Button size="sm" className="mb-2 w-full gap-2 bg-[#FF9900] text-black hover:bg-[#FF9900]/90" onClick={() => onAmazon(empresa, itens)}>
                    <Send className="h-4 w-4" /> Criar envio na Amazon{empresa ? ` · ${EMPRESA_CURTA(empresa)}` : ""}
                  </Button>
                )}
                <div className="space-y-1">
                  {itens.map((i) => (
                    <div key={`${marketplace}|${i.sku}`} className="flex items-center justify-between gap-2 text-sm py-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <Thumb url={i.foto} alt={i.produto ?? ""} />
                        <div className="min-w-0">
                          <div className="truncate">{i.produto ?? "—"}</div>
                          <span className="font-mono text-[11px] text-muted-foreground">{i.sku}</span>
                        </div>
                      </div>
                      <span className="tabular-nums font-medium shrink-0">{formatNumber(i.quantidade)}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <Button
          variant="outline"
          className="w-full mt-6 gap-2"
          onClick={() => {
            const linhas = itens.map((i) => `${i.marketplace}\t${i.empresa ?? ""}\t${i.sku}\t${i.quantidade}`).join("\n");
            navigator.clipboard?.writeText(`marketplace\tempresa\tsku\tquantidade\n${linhas}`);
          }}
        >
          Copiar lista (TSV)
        </Button>
      </SheetContent>
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Inventário

function InventarioTab({
  rows,
  loading,
  error,
  busca,
  tiny,
  mkt,
  emp,
}: {
  rows: InventarioRow[];
  loading: boolean;
  error: string | null;
  busca: string;
  tiny?: Map<string, TinyDisp>;
  mkt: string;
  emp: string;
}) {
  // quando o Tiny foi lido por último (a leitura roda de manhã, 05h–08h)
  const tinyLidoEm = useMemo(() => {
    let max: string | null = null;
    for (const t of tiny?.values() ?? []) if (t.em && (!max || t.em > max)) max = t.em;
    return max;
  }, [tiny]);
  const { data: fotos = {} } = useFotos(rows.map((r) => r.sku));
  const filtradas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return rows;
    return rows.filter(
      (r) =>
        (r.titulo ?? "").toLowerCase().includes(termo) ||
        (r.sku ?? "").toLowerCase().includes(termo) ||
        (r.sku_marketplace ?? "").toLowerCase().includes(termo),
    );
  }, [rows, busca]);

  const totais = useMemo(() => {
    let sellable = 0, reserved = 0, inTransit = 0, unsellable = 0;
    for (const r of filtradas) {
      sellable += num(r.sellable);
      reserved += num(r.reserved);
      inTransit += num(r.in_transit);
      unsellable += num(r.unsellable);
    }
    return { sellable, reserved, inTransit, unsellable };
  }, [filtradas]);

  // Estoque sellable por marketplace — para a barra de participação.
  const mktShare = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of filtradas) map.set(r.marketplace, (map.get(r.marketplace) ?? 0) + num(r.sellable));
    const total = totais.sellable || 1;
    return [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([mkt, val]) => ({ mkt, val, pct: (val / total) * 100, color: MKT_COR(mkt) }));
  }, [filtradas, totais.sellable]);

  if (error) {
    return (
      <Card className="p-4 border-red-500/40 bg-red-500/5 text-sm text-red-600 dark:text-red-300">
        Erro ao carregar inventário: {error}
      </Card>
    );
  }

  // visual novo (design "Inventário"); a tabela antiga fica de reserva se o novo quebrar
  const filtroBusca = busca.trim().toLowerCase();
  return (
    <ProtecaoPacking antigo={antigo()}>
      <InventarioNovo rows={filtroBusca ? filtradas : rows} loading={loading} mkt={mkt} emp={emp} fotos={fotos} tiny={tiny} />
    </ProtecaoPacking>
  );

  function antigo() {
  return (
    <div className="flex flex-col gap-4">
      <section className="grid grid-cols-2 md:grid-cols-4 gap-[14px]">
        <InvKpi label="Disponível" value={totais.sellable} loading={loading} color="var(--color-success)" />
        <InvKpi label="Reservado" value={totais.reserved} loading={loading} muted color="var(--color-warning)" />
        <InvKpi label="Em trânsito" value={totais.inTransit} loading={loading} muted color="var(--color-chart-4)" />
        <InvKpi label="Inutilizável" value={totais.unsellable} loading={loading} muted color="var(--color-destructive)" />
      </section>

      {mktShare.length > 0 && (
        <Card className="p-5 flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-[14.5px] font-semibold tracking-[-0.015em]">Estoque sellable por marketplace</span>
            <span className="text-[12px] text-muted-foreground">Participação das unidades disponíveis nos CDs do canal</span>
          </div>
          <div className="flex h-2.5 rounded-md overflow-hidden gap-0.5">
            {mktShare.map((m) => (
              <div key={m.mkt} style={{ width: `${m.pct}%`, background: m.color }} />
            ))}
          </div>
          <div className="flex items-center gap-x-6 gap-y-2 flex-wrap">
            {mktShare.map((m) => (
              <div key={m.mkt} className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: m.color }} />
                <span className="text-[12.5px] font-medium">{MKT_LABEL[m.mkt] ?? m.mkt}</span>
                <span className="text-[12.5px] text-muted-foreground font-mono tabular-nums">{formatNumber(m.val)} un</span>
                <span className="text-[12px] font-semibold font-mono tabular-nums" style={{ color: m.color }}>{m.pct.toFixed(0)}%</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="overflow-hidden p-0">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="text-[14.5px] font-semibold tracking-[-0.015em]">
            Estoque nos CDs{" "}
            <span className="text-muted-foreground font-normal">({formatNumber(filtradas.length)})</span>
          </h3>
          {tinyLidoEm && (
            <span className="text-[12px] text-muted-foreground">
              Disponível no Tiny lido em {format(parseISO(tinyLidoEm), "dd/MM HH:mm")}
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="text-left font-semibold px-3 py-3">Produto</th>
                <th className="text-left font-semibold px-3 py-3">Canal</th>
                <th className="text-left font-semibold px-3 py-3">CD</th>
                <th className="text-right font-semibold px-3 py-3">Sellable</th>
                <th className="text-right font-semibold px-3 py-3">Reservado</th>
                <th className="text-right font-semibold px-3 py-3">Em trânsito</th>
                <th className="text-right font-semibold px-3 py-3">Inutilizável</th>
                <th
                  className="text-right font-semibold px-3 py-3"
                  title="Disponível no depósito Geral do Tiny (saldo − reservado). Kit = quantos dá para montar com os componentes. É o estoque da empresa para mandar ao CD."
                >
                  Disponível Tiny
                </th>
                <th className="text-left font-semibold px-3 py-3">Atualizado</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i} className="border-t">
                    <td colSpan={9} className="px-3 py-3">
                      <Skeleton className="h-6 w-full" />
                    </td>
                  </tr>
                ))
              ) : filtradas.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-3 py-12 text-center text-sm text-muted-foreground">
                    Nenhum item de estoque encontrado
                  </td>
                </tr>
              ) : (
                filtradas.map((r) => {
                  const semSku = !r.sku;
                  return (
                    <tr
                      key={`${r.marketplace}|${r.shop_id}|${r.sku_marketplace}|${r.warehouse}`}
                      className={cn("border-t hover:bg-accent/40 transition", semSku && "opacity-70")}
                    >
                      <td className="px-3 py-2 max-w-[360px]">
                        <div className="flex items-center gap-2.5">
                          <Thumb url={r.sku ? fotos[r.sku] : null} alt={r.titulo ?? ""} />
                          <div className="min-w-0">
                            <div className="truncate">{r.titulo ?? "—"}</div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {r.sku ?? r.sku_marketplace}
                              </span>
                              {semSku && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Badge
                                      variant="outline"
                                      className="h-4 px-1 text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-300"
                                    >
                                      sem SKU
                                    </Badge>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Item do CD sem SKU interno mapeado — não entra na reposição
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className="text-[11px] font-semibold px-2 py-0.5 rounded-[5px] whitespace-nowrap"
                          style={{ background: MKT_SOFT(r.marketplace), color: MKT_COR(r.marketplace) }}
                        >
                          {MKT_LABEL[r.marketplace] ?? r.marketplace}
                        </span>
                        <div className="text-[10.5px] text-muted-foreground mt-0.5">{EMPRESA_CURTA(EMPRESA_POR_SHOP[r.shop_id ?? 0])}</div>
                      </td>
                      <td className="px-3 py-2.5 text-[12.5px] whitespace-nowrap text-secondary-foreground">{r.warehouse}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px] font-semibold">{formatNumber(num(r.sellable))}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px] text-secondary-foreground">
                        {formatNumber(num(r.reserved))}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px] text-[#4A7BD9]">
                        {formatNumber(num(r.in_transit))}
                      </td>
                      <td className={cn("px-3 py-2.5 text-right tabular-nums font-mono text-[13px]", num(r.unsellable) > 0 ? "text-destructive" : "text-muted-foreground")}>
                        {formatNumber(num(r.unsellable))}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[13px]">
                        {(() => {
                          const t = r.sku ? tiny?.get(r.sku) : undefined;
                          if (!tiny) return <span className="text-muted-foreground">…</span>;
                          if (!t || !t.sincronizado) {
                            return (
                              <span className="text-muted-foreground" title="Este SKU não está na leitura de estoque do Tiny (SKUs da reposição)">—</span>
                            );
                          }
                          return (
                            <span className={cn("font-semibold", t.disponivel <= 0 ? "text-destructive" : "text-foreground")}>
                              {formatNumber(t.disponivel)}
                            </span>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2 text-xs text-muted-foreground whitespace-nowrap">
                        {r.atualizado_em ? format(parseISO(r.atualizado_em), "dd/MM HH:mm") : "—"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Subcomponentes

function MktSegment({ value, onChange }: { value: MktFiltro; onChange: (v: MktFiltro) => void }) {
  const opts: { id: MktFiltro; label: string }[] = [
    { id: "todos", label: "Todos" },
    { id: "amazon", label: "Amazon" },
    { id: "mercadolivre", label: "Mercado Livre" },
    { id: "shopee", label: "Shopee" },
  ];
  return (
    <div className="inline-flex rounded-md border bg-card p-0.5">
      {opts.map((o) => (
        <button
          key={o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "px-2.5 py-1 text-xs font-medium rounded-sm transition",
            value === o.id ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function EmpSegment({ value, onChange }: { value: EmpFiltro; onChange: (v: EmpFiltro) => void }) {
  const opts: { id: EmpFiltro; label: string }[] = [
    { id: "todas", label: "Ambas" },
    { id: "ACZ Pet", label: "Ottz / ACZ" },
    { id: "SVL Store", label: "SVL / Bumi" },
  ];
  return (
    <div className="inline-flex rounded-md border bg-card p-0.5" title="Empresa dona da conta no marketplace — o estoque no CD não é compartilhado">
      {opts.map((o) => (
        <button
          key={o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "px-2.5 py-1 text-xs font-medium rounded-sm transition",
            value === o.id ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function MktDot({ marketplace }: { marketplace: string }) {
  const color = MKT_COLOR[marketplace] ?? "#94a3b8";
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap">
      <span
        aria-hidden
        className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
        style={{ backgroundColor: color, boxShadow: "0 0 0 1px rgba(0,0,0,0.08) inset" }}
      />
      {MKT_LABEL[marketplace] ?? marketplace}
    </span>
  );
}

function CoberturaPill({ dias, alvo }: { dias: number; alvo: number }) {
  const ratio = alvo > 0 ? dias / alvo : 1;
  const tone =
    ratio < 0.34
      ? "bg-red-500/15 text-red-700 dark:text-red-300"
      : ratio < 0.67
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
        : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("inline-block rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums", tone)}>
          {dias.toFixed(1).replace(".", ",")} d
        </span>
      </TooltipTrigger>
      <TooltipContent>Cobertura atual vs. alvo de {formatNumber(alvo)} dias</TooltipContent>
    </Tooltip>
  );
}

function InvKpi({
  label,
  value,
  loading,
  muted,
  color,
}: {
  label: string;
  value: number;
  loading: boolean;
  muted?: boolean;
  color?: string;
}) {
  return (
    <Card className="relative overflow-hidden p-0">
      {color && <div className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ background: color }} />}
      <div className="p-4 pl-5 flex flex-col gap-1.5">
        <span className="text-[12px] font-semibold text-muted-foreground">{label}</span>
        {loading ? (
          <Skeleton className="h-7 w-20" />
        ) : (
          <span className={cn("text-[26px] font-semibold tracking-[-0.03em] tabular-nums leading-none", muted && "text-muted-foreground")}>
            {formatNumber(value)}
          </span>
        )}
      </div>
    </Card>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Envios / Packing de fulfillment
//
// O marketplace não expõe o inbound pendente por API (validado). O contorno:
// ao criar o envio no Seller Center, o operador sobe o PDF de "instruções de
// preparação"; a edge fn `fulfillment-inbound` lê SKU/qtd/título (posicional,
// casa com produtos) e o app vira um checklist visual de separação (packing).

interface Envio {
  id: string;
  marketplace: string;
  empresa: string | null;
  numero: string | null;
  centro: string | null;
  status: string;
  total_unidades: number | null;
  observacao: string | null;
  data_envio_agendada: string | null;
  etiquetas_zpl: string | null;
  criado_por: string | null;
  criado_em: string;
  atualizado_em: string;
  estoque_lancado_em: string | null;
  estoque_lancado_por: string | null;
  arquivado_em: string | null;
  arquivado_por: string | null;
}
interface EnvioItem {
  id: string;
  envio_id: string;
  sku: string | null;
  sku_origem: string | null;
  ean: string | null;
  titulo: string | null;
  qtd_planejada: number;
  qtd_separada: number;
  conferido: boolean;
  ordem: number | null;
}
interface ParsedItem {
  sku: string;
  sku_origem: string | null; // SKU original do PDF (preservado quando o operador corrige o sku)
  ean: string | null;
  titulo: string | null;
  titulo_pdf: string | null;
  qtd: number | null;
  /** quantidade como veio no PDF (a tela compara com a editada) */
  qtd_pdf?: number | null;
  no_cadastro: boolean;
  tem_foto: boolean;
  ordem: number;
}

// Etapas do Kanban de envios (espelha o Trello). A ordem define o avanço ←/→.
// 'separando' é a 1a etapa (compatível com envios já existentes).
const STAGES: Array<{ id: string; label: string; curto: string; cls: string; col: string; tint: string }> = [
  { id: "separando", label: "Verificar Estoque / Separar", curto: "Separando", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300", col: "#B7791F", tint: "#FDF6EA" },
  { id: "embalar", label: "Embalar", curto: "Embalar", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300", col: "#2F6FB0", tint: "#EEF5FC" },
  { id: "etiquetas", label: "Etiquetas de Volume / Finalização", curto: "Etiquetas", cls: "bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300", col: "#7A5CC7", tint: "#F4F1FB" },
  { id: "pronto_envio", label: "Pronto para Envio", curto: "Pronto", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300", col: "#0E8A5F", tint: "#EBF7F1" },
  { id: "enviado", label: "Enviado", curto: "Enviado", cls: "bg-slate-100 text-slate-700 dark:bg-slate-800/50 dark:text-slate-300", col: "#5C6470", tint: "#F2F3F5" },
];
const STAGE_MAP: Record<string, (typeof STAGES)[number] & { idx: number }> = Object.fromEntries(
  STAGES.map((s, i) => [s.id, { ...s, idx: i }]),
);
function stageDe(status: string) {
  return STAGE_MAP[status] ?? { ...STAGES[0], idx: 0 };
}

const DOC_TIPOS: Array<{ id: string; label: string }> = [
  { id: "danfe", label: "DANFE" },
  { id: "folha_envio", label: "Folha de envio" },
  { id: "etiquetas", label: "Etiquetas" },
  { id: "etiqueta_produto", label: "Etiqueta de produtos (Amazon)" },
  { id: "preparacao", label: "Prep. (SKUs)" },
  { id: "outro", label: "Outro" },
];
const DOC_TIPO_LABEL: Record<string, string> = Object.fromEntries(DOC_TIPOS.map((t) => [t.id, t.label]));

// Adivinha o tipo do documento pelo NOME do arquivo (best-effort; o operador corrige
// no seletor de cada linha se errar). Ordem importa: específico antes do genérico.
function detectarTipoDoc(nome: string): string {
  const n = (nome || "").toLowerCase();
  if (/danfe|nf-?e|nota.?fiscal/.test(n)) return "danfe";
  if (/fnsku|amazon|product.?label|etiqueta.?(de.?)?produto|unit.?label/.test(n)) return "etiqueta_produto";
  if (/etiqueta|volume|\blabels?\b|\.zpl/.test(n)) return "etiquetas";
  if (/prepar|instru|romaneio|packing|conte[úu]do|content/.test(n)) return "preparacao";
  if (/folha|remessa|\benvio\b|shipment/.test(n)) return "folha_envio";
  return "outro";
}

interface EnvioDoc {
  id: string;
  tipo: string;
  nome: string | null;
  mime: string | null;
  tamanho: number | null;
  criado_em: string;
  // arquivo no Storage (bucket fulfillment-docs). Nulo = legado em conteudo_base64.
  storage_path: string | null;
}

// Documentos dos envios moram no Storage (12/set/2026): 21 MB de PDF em base64
// dentro do Postgres ajudaram a estourar o teto de 500 MB do plano. A linha em
// fulfillment_envio_docs é só metadado + storage_path.
const DOCS_BUCKET = "fulfillment-docs";
function caminhoDoc(envioId: string, nome: string): string {
  const slug = (nome || "doc").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "doc";
  return `${envioId}/${crypto.randomUUID().slice(0, 8)}-${slug}`;
}
async function subirDocStorage(envioId: string, file: File, tipo: string): Promise<void> {
  const path = caminhoDoc(envioId, file.name);
  const mime = file.type || "application/pdf";
  const { error: eUp } = await supabaseExternal.storage.from(DOCS_BUCKET).upload(path, file, { contentType: mime, upsert: false });
  if (eUp) throw new Error(`upload: ${eUp.message}`);
  const { error } = await supabaseExternal.from("fulfillment_envio_docs").insert({
    envio_id: envioId, tipo, nome: file.name, mime, tamanho: file.size, storage_path: path,
  });
  if (error) {
    await supabaseExternal.storage.from(DOCS_BUCKET).remove([path]);
    throw error;
  }
}
// Bytes do documento: Storage quando há storage_path; senão o base64 legado.
async function baixarDocBytes(d: Pick<EnvioDoc, "id" | "storage_path" | "mime">): Promise<{ bytes: Uint8Array; mime: string }> {
  if (d.storage_path) {
    const { data, error } = await supabaseExternal.storage.from(DOCS_BUCKET).download(d.storage_path);
    if (error || !data) throw new Error(error?.message ?? "arquivo não encontrado no Storage");
    return { bytes: new Uint8Array(await data.arrayBuffer()), mime: data.type || d.mime || "application/pdf" };
  }
  const { data, error } = await supabaseExternal
    .from("fulfillment_envio_docs").select("conteudo_base64, mime").eq("id", d.id).single();
  if (error || !data?.conteudo_base64) throw error ?? new Error("documento sem conteúdo");
  const bin = atob(data.conteudo_base64 as string);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime: (data.mime as string) || d.mime || "application/pdf" };
}
function bytesParaBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
// Apaga os arquivos de um envio no Storage (antes de apagar as linhas).
async function removerArquivosDoEnvio(envioId: string): Promise<void> {
  const { data } = await supabaseExternal.storage.from(DOCS_BUCKET).list(envioId, { limit: 1000 });
  if (data && data.length > 0) {
    await supabaseExternal.storage.from(DOCS_BUCKET).remove(data.map((o) => `${envioId}/${o.name}`));
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:.*;base64,/, ""));
    r.onerror = () => reject(new Error("falha ao ler arquivo"));
    r.readAsDataURL(file);
  });
}

// Impressoras Zebra (fila própria, as mesmas das etiquetas Shopee). A escolha compartilha
// o localStorage com a tela de Separação, então a impressora selecionada lá vale aqui.
const STORAGE_PRINTER = "separacao.printerId";
interface ImpressoraFF {
  printer_id: number;
  nome: string;
  computador: string;
  estado: string;
  configurada?: boolean;
}
function useImpressorasFF(enabled: boolean) {
  return useQuery({
    queryKey: ["fulfillment", "impressoras"],
    enabled,
    refetchInterval: 60_000,
    queryFn: listarImpressoras,
  });
}

// Soma de cópias no ZPL (^PQ<n>) — quantas etiquetas físicas sairão.
function contarCopiasZpl(zpl: string | null | undefined): number {
  if (!zpl) return 0;
  let total = 0;
  for (const m of String(zpl).matchAll(/\^PQ(\d+)/g)) total += parseInt(m[1], 10) || 0;
  return total || (String(zpl).match(/\^XA/g) || []).length;
}

// Cada etiqueta do ML é um bloco ^XA…^XZ com "SKU: <x>" dentro. Fatia por SKU
// para permitir imprimir produto a produto.
function dividirZplPorSku(zpl: string | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!zpl) return map;
  for (const m of String(zpl).matchAll(/\^XA[\s\S]*?\^XZ/g)) {
    const bloco = m[0];
    const sku = (bloco.match(/SKU:\s*([A-Za-z0-9._\-]+)/) || [])[1];
    if (sku) map.set(sku, bloco);
  }
  return map;
}
// Troca a quantidade de cópias (^PQ<n>) de um bloco de etiqueta.
function comQuantidadeZpl(bloco: string, qty: number): string {
  return bloco.replace(/\^PQ\d+/, `^PQ${Math.max(1, qty)}`);
}

function Barra({ valor, total }: { valor: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((valor / total) * 100)) : 0;
  const cheio = total > 0 && valor >= total;
  return (
    <div className="h-2 rounded-full bg-muted overflow-hidden">
      <div
        className={cn("h-full transition-all", cheio ? "bg-emerald-500" : "bg-primary")}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

interface PreviaTiny {
  plano?: Array<{ sku: string; nome: string | null; embalado: number; entrada_full: number }>;
  avisos?: Array<{ sku: string; motivo: string }>;
  deposito_full?: { nome: string };
  ja_lancado_em?: string | null;
}

// Envios no design novo (22/out/2026): o quadro/lista é o QuadroEnvios; aqui ficam as leituras e
// as escritas (mover etapa, arquivar, lançar no Tiny) e as telas de dentro, com endereço na URL
// (?envio=<id> = packing, ?envio=novo = novo envio).
function EnviosTab({ emp, mkt, destaque, envio, onEnvio, onReposicao }: {
  emp: EmpFiltro; mkt: MktFiltro; destaque: string | null; envio: string | null; onEnvio: (id: string | null) => void; onReposicao: () => void;
}) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  // Arquivados ficam fora do quadro (e do resumo do Discord — a view filtra),
  // mas continuam no banco: arquivar e reversivel, excluir nao.
  const [mostrarArquivados, setMostrarArquivados] = useState(false);
  const [dlg, setDlg] = useState<null | { tipo: "enviado" | "tiny"; id: string; previa?: PreviaTiny | null; erro?: string | null; ocupado?: boolean }>(null);
  const painelQ = usePainelFulfillment(emp, mkt);

  const enviosQ = useQuery({
    queryKey: ["fulfillment", "envios"],
    queryFn: async (): Promise<Envio[]> => {
      const { data, error } = await supabaseExternal
        .from("fulfillment_envios")
        .select("*")
        .order("criado_em", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Envio[];
    },
  });

  const progressoQ = useQuery({
    queryKey: ["fulfillment", "envios-progresso"],
    queryFn: async (): Promise<Map<string, { plan: number; sep: number; itens: number; skus: { sku: string; qtd: number }[] }>> => {
      const { data, error } = await supabaseExternal
        .from("fulfillment_envio_itens")
        .select("envio_id, sku, qtd_planejada, qtd_separada");
      if (error) throw error;
      const map = new Map<string, { plan: number; sep: number; itens: number; skus: { sku: string; qtd: number }[] }>();
      for (const r of (data ?? []) as { envio_id: string; sku: string | null; qtd_planejada: number; qtd_separada: number }[]) {
        const g = map.get(r.envio_id) ?? { plan: 0, sep: 0, itens: 0, skus: [] };
        g.plan += num(r.qtd_planejada);
        g.sep += num(r.qtd_separada);
        g.itens += 1;
        if (r.sku) g.skus.push({ sku: r.sku, qtd: num(r.qtd_planejada) });
        map.set(r.envio_id, g);
      }
      // Miniaturas do cartão: os SKUs de maior quantidade primeiro.
      for (const g of map.values()) g.skus.sort((a, b) => b.qtd - a.qtd);
      return map;
    },
  });

  const recarregar = () => {
    qc.invalidateQueries({ queryKey: ["fulfillment", "envios"] });
    qc.invalidateQueries({ queryKey: ["fulfillment", "envios-progresso"] });
    qc.invalidateQueries({ queryKey: ["fulfillment", "painel"] });
  };

  const todos = enviosQ.data ?? [];
  const noFiltro = (e: Envio) => (emp === "todas" || (e.empresa ?? "ACZ Pet") === emp) && (mkt === "todos" || e.marketplace === mkt);
  const envios = todos.filter((e) => !e.arquivado_em && noFiltro(e));
  const arquivados = todos.filter((e) => !!e.arquivado_em && noFiltro(e));

  // Fotos só dos até 3 SKUs exibidos por cartão (lookup por SKU, lotes ≤300).
  // Fica antes dos returns antecipados (packing/novo) pela regra dos hooks.
  const skusMiniatura = useMemo(
    () => envios.flatMap((e) => (progressoQ.data?.get(e.id)?.skus ?? []).slice(0, 3).map((x) => x.sku)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enviosQ.data, progressoQ.data, emp, mkt],
  );
  const { data: fotosCard = {} } = useFotos(skusMiniatura);

  if (envio === "novo") {
    return (
      <NovoEnvio
        onCancelar={() => onEnvio(null)}
        onCriado={(id) => {
          recarregar();
          onEnvio(id);
        }}
        onQuadro={() => { recarregar(); onEnvio(null); }}
        onReposicao={onReposicao}
        onImportado={recarregar}
      />
    );
  }
  if (envio) {
    return (
      <PackingEnvio
        envioId={envio}
        onVoltar={() => {
          recarregar();
          onEnvio(null);
        }}
      />
    );
  }

  async function gravarEtapa(id: string, stageId: string) {
    qc.setQueryData<Envio[]>(["fulfillment", "envios"], (old) =>
      (old ?? []).map((x) => (x.id === id ? { ...x, status: stageId } : x)),
    );
    const { error } = await supabaseExternal
      .from("fulfillment_envios")
      .update({ status: stageId, atualizado_em: new Date().toISOString() })
      .eq("id", id);
    if (error) toast.error("Falha ao mover", { description: error.message });
    recarregar();
  }

  function moverPara(id: string, stageId: string) {
    const e = todos.find((x) => x.id === id);
    if (!e || e.status === stageId) return;
    // "Enviado" pede confirmação: dali em diante o Tiny precisa receber o lançamento de estoque
    if (stageId === "enviado") { setDlg({ tipo: "enviado", id }); return; }
    void gravarEtapa(id, stageId);
  }

  async function definirArquivado(e: Envio, arquivar: boolean) {
    const rotulo = e.numero ? `#${e.numero}` : "(sem número)";
    const patch = arquivar
      ? { arquivado_em: new Date().toISOString(), arquivado_por: perfil?.nome ?? null }
      : { arquivado_em: null, arquivado_por: null };
    // Otimista: o cartão muda de lista na hora; o banco confirma em seguida.
    qc.setQueryData<Envio[]>(["fulfillment", "envios"], (old) =>
      (old ?? []).map((x) => (x.id === e.id ? { ...x, ...patch } : x)),
    );
    const { error } = await supabaseExternal
      .from("fulfillment_envios")
      .update({ ...patch, atualizado_em: new Date().toISOString() })
      .eq("id", e.id);
    if (error) {
      toast.error(arquivar ? "Falha ao arquivar" : "Falha ao desarquivar", { description: error.message });
      recarregar();
      return;
    }
    if (arquivar) {
      toast.success(`Envio ${rotulo} arquivado`, {
        action: { label: "Desfazer", onClick: () => void definirArquivado(e, false) },
      });
    } else {
      toast.success(`Envio ${rotulo} voltou para o quadro`);
    }
    qc.invalidateQueries({ queryKey: ["fulfillment", "painel"] });
  }

  async function abrirLancamento(id: string) {
    setDlg({ tipo: "tiny", id, previa: undefined });
    try {
      const { data, error } = await supabaseExternal.functions.invoke("fulfillment-estoque", { body: { modulo: "preview", envio_id: id } });
      if (error) throw new Error(error.message);
      setDlg((d) => (d && d.id === id ? { ...d, previa: data as PreviaTiny } : d));
    } catch (err) {
      setDlg((d) => (d && d.id === id ? { ...d, previa: null, erro: (err as Error).message } : d));
    }
  }

  async function confirmar() {
    if (!dlg) return;
    const e = todos.find((x) => x.id === dlg.id);
    if (!e) { setDlg(null); return; }
    if (dlg.tipo === "enviado") {
      setDlg(null);
      await gravarEtapa(e.id, "enviado");
      toast.success(`${e.numero ?? "Envio"} marcado como enviado`, { description: "Próximo passo: lançar o estoque no Tiny." });
      return;
    }
    const plano = dlg.previa?.plano ?? [];
    if (plano.length === 0) { setDlg(null); return; }
    setDlg({ ...dlg, ocupado: true, erro: null });
    try {
      const { data, error } = await supabaseExternal.functions.invoke("fulfillment-estoque", {
        body: { modulo: "lancar", envio_id: e.id, confirmar: 1, lancado_por: perfil?.nome ?? "app" },
      });
      if (error) throw new Error(error.message);
      const r = data as { ok?: boolean; movimentos?: number; erros?: string[]; erro?: string };
      if (r?.ok) {
        toast.success(`Estoque de ${e.numero ?? "envio"} lançado no Tiny`, { description: `${r.movimentos ?? 0} movimento(s)` });
        setDlg(null);
      } else {
        setDlg({ ...dlg, ocupado: false, erro: r?.erro ?? (r?.erros ?? []).slice(0, 3).join(" | ") ?? "erro no Tiny" });
      }
    } catch (err) {
      setDlg({ ...dlg, ocupado: false, erro: (err as Error).message });
    } finally {
      recarregar();
    }
  }

  const prog = (id: string) => progressoQ.data?.get(id);
  const paraQuadro: EnvioQ[] = envios.map((e) => {
    const p = prog(e.id);
    return {
      id: e.id, numero: e.numero, marketplace: e.marketplace, empresa: e.empresa, centro: e.centro, status: e.status,
      data: e.data_envio_agendada, plan: p?.plan ?? num(e.total_unidades), sep: p?.sep ?? 0, itens: p?.itens ?? 0,
      skus: p?.skus ?? [], lancadoEm: e.estoque_lancado_em, lancadoPor: e.estoque_lancado_por,
      observacao: e.observacao, atualizadoEm: e.atualizado_em,
    };
  });
  const painelEnv = painelQ.data && !("erro" in (painelQ.data.envios as object)) ? (painelQ.data.envios as { enviados_30d: number }) : null;

  // ---------------- diálogo (marcar enviado / lançar no Tiny)
  let dialogo: React.ReactNode = null;
  if (dlg) {
    const e = todos.find((x) => x.id === dlg.id);
    const p = e ? prog(e.id) : undefined;
    if (e) {
      const rot = e.numero ? (/^\d+$/.test(e.numero) ? `#${e.numero}` : e.numero) : "(sem nº)";
      const conta = nomeConta(e.marketplace, e.empresa);
      const sep = p?.sep ?? 0;
      const plan = p?.plan ?? num(e.total_unidades);
      if (dlg.tipo === "enviado") {
        const falta = Math.max(0, plan - sep);
        dialogo = (
          <ConfirmacaoPm
            kicker={`${conta} · ${e.centro || "CD a definir"}`}
            titulo={`Marcar ${rot} como enviado?`}
            linhas={[
              `${formatNumber(sep)} un em ${p?.itens ?? 0} ${p?.itens === 1 ? "item saem" : "itens saem"} na coleta${e.data_envio_agendada ? ` de ${format(parseISO(e.data_envio_agendada), "dd/MM")}` : ""}.`,
              "O envio vai para “Enviado”. O próximo passo é lançar o estoque no Tiny: até lá, o Tiny segue vendendo essas unidades.",
            ]}
            aviso={falta > 0 ? `Faltam ${formatNumber(falta)} un. Elas vão constar como não enviadas.` : null}
            okLabel={falta > 0 ? `Marcar enviado com ${formatNumber(falta)} un faltando` : "Marcar enviado"}
            onOk={() => void confirmar()}
            onCancelar={() => setDlg(null)}
          />
        );
      } else {
        const pv = dlg.previa;
        const plano = pv?.plano ?? [];
        const total = plano.reduce((t, it) => t + (it.entrada_full || 0), 0);
        const linhas: React.ReactNode[] = pv === undefined ? [] : plano.length === 0
          ? [pv?.ja_lancado_em ? "O estoque deste envio já foi lançado no Tiny. Nada a fazer." : "Nenhum item embalado pendente de lançamento (ou produto sem cadastro no Tiny)."]
          : [
              `Vai transferir ${formatNumber(total)} un de ${plano.length} ${plano.length === 1 ? "produto" : "produtos"} do depósito Geral para o depósito ${pv?.deposito_full?.nome ?? "Full"}.`,
              ...plano.slice(0, 8).map((it) => <span key={it.sku}><span className="pm-mono">{it.sku}</span>{it.nome ? ` · ${it.nome.slice(0, 48)}` : ""} — <b>{formatNumber(it.entrada_full)} un</b></span>),
              ...(plano.length > 8 ? [`e mais ${plano.length - 8} produtos`] : []),
              ...(pv?.avisos ?? []).map((a) => `Fica de fora: ${a.sku} (${a.motivo})`),
              "Kit é lançado nos componentes. Lançar de novo não duplica: o app só lança o que ainda falta.",
            ];
        dialogo = (
          <ConfirmacaoPm
            kicker="Escreve no Tiny · não dá para desfazer pelo app"
            titulo={`Lançar o estoque de ${rot} no Tiny?`}
            carregando={pv === undefined}
            linhas={linhas}
            erro={dlg.erro}
            ocupado={dlg.ocupado}
            okLabel={plano.length ? `Lançar ${formatNumber(total)} un no Tiny` : "Fechar"}
            onOk={() => void confirmar()}
            onCancelar={() => setDlg(null)}
          />
        );
      }
    }
  }

  const botao = (primario?: boolean): React.CSSProperties => ({
    display: "flex", alignItems: "center", gap: 6, height: 34, padding: "0 12px", borderRadius: 9, cursor: "pointer", fontSize: 12.5,
    border: primario ? 0 : "1px solid var(--pm-b)", background: primario ? "var(--pm-a)" : "var(--pm-s)",
    color: primario ? "var(--pm-oa)" : "var(--pm-t2)", fontWeight: primario ? 600 : 500,
  });

  if (mostrarArquivados) {
    return (
      <div className="flex flex-col gap-3">
        <div className="pm-ui flex flex-wrap items-center gap-2">
          <span style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>{arquivados.length} envio(s) arquivado(s) — fora do quadro e do resumo diário</span>
          <div className="flex-1" />
          <button type="button" style={botao()} onClick={() => setMostrarArquivados(false)}>← Voltar ao quadro</button>
        </div>
        {arquivados.length === 0 ? (
          <Card className="p-10 text-center text-sm text-muted-foreground">
            Nenhum envio arquivado com o filtro atual. Use o ícone <Archive className="inline h-3.5 w-3.5 -mt-0.5" /> no cartão para tirar um envio do quadro.
          </Card>
        ) : (
          <div className="flex flex-col gap-2">
            {arquivados.map((e) => {
              const st = ETAPAS[idxEtapa(e.status)];
              const p = prog(e.id);
              return (
                <div key={e.id} onClick={() => onEnvio(e.id)}
                  className="pm-ui bg-card rounded-xl px-3.5 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 cursor-pointer hover:bg-muted/40"
                  style={{ border: "1px solid var(--pm-b)", borderLeft: `4px solid ${st.cor}` }}>
                  <span className="text-[12.5px] font-semibold font-mono">{e.numero ? `#${e.numero}` : "(s/ nº)"}</span>
                  <span className="text-[11.5px] text-muted-foreground">{nomeConta(e.marketplace, e.empresa)}{e.centro ? ` · ${e.centro}` : ""}</span>
                  <span className="text-[11px] font-medium">{st.nome}</span>
                  <span className="text-[11.5px] font-mono">{formatNumber(p?.sep ?? 0)} / {formatNumber(p?.plan ?? num(e.total_unidades))} un</span>
                  <span className="text-[11.5px] text-muted-foreground font-mono">{e.data_envio_agendada ? `coleta ${format(parseISO(e.data_envio_agendada), "dd/MM")}` : "sem data"}</span>
                  <div className="flex-1" />
                  {e.arquivado_em && (
                    <span className="text-[11px] text-muted-foreground">
                      arquivado {format(parseISO(e.arquivado_em), "dd/MM 'às' HH:mm")}{e.arquivado_por ? ` por ${e.arquivado_por}` : ""}
                    </span>
                  )}
                  <Button size="sm" variant="outline" className="gap-1.5 h-7" onClick={(ev) => { ev.stopPropagation(); void definirArquivado(e, false); }}>
                    <ArchiveRestore className="h-3.5 w-3.5" /> Desarquivar
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <QuadroEnvios
        envios={paraQuadro}
        fotos={fotosCard}
        carregando={enviosQ.isLoading}
        erro={enviosQ.error ? (enviosQ.error as Error).message : progressoQ.error ? (progressoQ.error as Error).message : null}
        onTentar={recarregar}
        destaque={destaque}
        enviados30d={painelEnv?.enviados_30d ?? null}
        onAbrir={(id) => onEnvio(id)}
        onMover={moverPara}
        onArquivar={(id) => { const e = todos.find((x) => x.id === id); if (e) void definirArquivado(e, true); }}
        onLancar={(id) => void abrirLancamento(id)}
        acoes={
          <>
            <LancarEstoqueEmMassa
              envios={envios}
              embalado={(id) => prog(id)?.sep ?? 0}
              nomeUsuario={perfil?.nome ?? null}
              onConcluido={recarregar}
            />
            <button type="button" style={botao()} onClick={() => setMostrarArquivados(true)}>
              <Archive className="h-3.5 w-3.5" /> Arquivados{arquivados.length ? ` · ${arquivados.length}` : ""}
            </button>
            <ImportarEnviosAmazon onImportado={recarregar} />
            <button type="button" style={botao(true)} onClick={() => onEnvio("novo")}>
              <Plus className="h-3.5 w-3.5" /> Novo envio
            </button>
          </>
        }
      />
      {dialogo}
    </>
  );
}

function NovoEnvio({ onCancelar, onCriado, onQuadro, onReposicao, onImportado }: {
  onCancelar: () => void; onCriado: (id: string) => void; onQuadro: () => void; onReposicao: () => void; onImportado: () => void;
}) {
  const { perfil } = usePerfil();
  const [arquivoPdf, setArquivoPdf] = useState<string | null>(null);
  const [lidoEm, setLidoEm] = useState<string | null>(null);
  const [zplNome, setZplNome] = useState<string | null>(null);
  const [marketplace, setMarketplace] = useState("mercadolivre");
  const [empresa, setEmpresa] = useState<string>("");
  const [numero, setNumero] = useState("");
  const [centro, setCentro] = useState("");
  // data agendada da coleta/entrega no CD — opcional na criação (antes só
  // dava para preencher depois, dentro do envio)
  const [dataAgendada, setDataAgendada] = useState("");
  const [itens, setItens] = useState<ParsedItem[]>([]);
  const [totalPdf, setTotalPdf] = useState<number | null>(null);
  // Quantos produtos o PDF declara ("Produtos do envio: N") + aviso da leitura. A soma
  // sozinha engana: linha fantasma + quantidade faltando podem fechar o total (25/set).
  const [produtosPdf, setProdutosPdf] = useState<number | null>(null);
  const [avisoLeitura, setAvisoLeitura] = useState<string | null>(null);
  const [etiquetasZpl, setEtiquetasZpl] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const zplRef = useRef<HTMLInputElement>(null);

  const { data: fotos } = useFotos(itens.map((i) => i.sku));
  const somaQtd = itens.reduce((s, i) => s + (Number(i.qtd) || 0), 0);
  const linhasBatem = produtosPdf == null || itens.length === produtosPdf;
  const confere = (totalPdf == null || somaQtd === totalPdf) && linhasBatem;

  async function lerPdf(file: File) {
    setParsing(true);
    setArquivoPdf(file.name);
    try {
      const b64 = await fileToBase64(file);
      const { data, error } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { pdf_base64: b64 },
      });
      if (error) throw new Error(error.message);
      if ((data as { erro?: string })?.erro) throw new Error((data as { erro?: string }).erro);
      const d = data as { itens?: ParsedItem[]; total?: number; numero?: string; aviso?: string; produtos_esperados?: number };
      const parsed = d.itens ?? [];
      // Guarda o SKU original do PDF em sku_origem para preservar quando o operador corrigir o sku.
      setItens(parsed.map((p) => ({ ...p, sku_origem: p.sku_origem ?? p.sku, qtd_pdf: p.qtd })));
      setLidoEm(new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).replace(":", "h"));
      setTotalPdf(d.total ?? null);
      setProdutosPdf(d.produtos_esperados ?? null);
      setAvisoLeitura(d.aviso ?? null);
      if (d.numero && !numero) setNumero(String(d.numero));
      if (d.aviso) toast.warning(d.aviso);
      else toast.success(`PDF lido: ${parsed.length} itens · ${d.total} unidades`);
    } catch (e) {
      toast.error("Falha ao ler o PDF", { description: (e as Error).message });
    } finally {
      setParsing(false);
    }
  }

  function setQtd(idx: number, v: string) {
    const n = v === "" ? null : Math.max(0, parseInt(v, 10) || 0);
    setItens((prev) => prev.map((it, i) => (i === idx ? { ...it, qtd: n } : it)));
  }
  function setSku(idx: number, v: string) {
    setItens((prev) => prev.map((it, i) => (i === idx ? { ...it, sku: v } : it)));
  }
  // Ao sair do campo de SKU: re-resolve título e "fora do cadastro" pelo produto
  // do SKU corrigido (a foto re-resolve sozinha, pois useFotos depende da lista).
  async function resolverSku(idx: number) {
    const alvo = itens[idx];
    const sku = (alvo?.sku ?? "").trim();
    setItens((prev) => prev.map((x, i) => (i === idx ? { ...x, sku } : x)));
    if (!sku) return;
    const { data: prod } = await supabaseExternal
      .from("produtos").select("nome").eq("sku", sku).maybeSingle();
    const nome = (prod as { nome?: string } | null)?.nome ?? null;
    // no_cadastro = "está NO cadastro" (true = existe em produtos).
    setItens((prev) => prev.map((x, i) =>
      i === idx ? { ...x, titulo: nome ?? x.titulo_pdf, no_cadastro: !!prod } : x));
  }
  function remover(idx: number) {
    setItens((prev) => prev.filter((_, i) => i !== idx));
  }

  /** navegar = tela antiga (abre o envio na hora); a nova mostra o "criado" e deixa escolher. */
  async function salvar(navegar = true): Promise<{ id: string; atualizado: boolean } | null> {
    if (itens.length === 0) {
      toast.warning("Suba a lista (PDF) antes de salvar.");
      return null;
    }
    setSalvando(true);
    try {
      // Re-upload do MESMO envio (nº já existe e não foi arquivado): em vez de
      // duplicar, atualiza produtos/quantidades pela RPC — que preserva a
      // qtd_separada e avisa no Discord o que mudou (lógica no banco).
      if (numero.trim()) {
        const { data: existentes } = await supabaseExternal
          .from("fulfillment_envios")
          .select("id, status, total_unidades")
          .eq("marketplace", marketplace)
          .eq("numero", numero.trim())
          .is("arquivado_em", null)
          .order("criado_em", { ascending: false })
          .limit(1);
        const existente = (existentes ?? [])[0] as { id: string; status: string; total_unidades: number } | undefined;
        if (existente) {
          const atualizar = await confirmarSep({
            kicker: `${MKT_LABEL[marketplace] ?? marketplace} · envio já existe`,
            titulo: `Atualizar o envio ${numero.trim()} com esta lista?`,
            resumo: `Ele já está no quadro (${stageDe(existente.status).curto}, ${existente.total_unidades} un planejadas).`,
            linhas: ["O que já foi separado é preservado; a equipe recebe no Discord o que mudou.", "Cancelar = voltar sem salvar."],
            okTxt: "Atualizar o envio existente",
          });
          if (!atualizar) { setSalvando(false); return null; }
          const { data: diff, error } = await supabaseExternal.rpc("fulfillment_atualizar_envio", {
            p_envio_id: existente.id,
            p_itens: itens.map((it, i) => ({
              sku: (it.sku ?? "").trim() || null,
              sku_origem: it.sku_origem ?? null,
              ean: it.ean ?? null,
              titulo: it.titulo ?? it.titulo_pdf ?? null,
              qtd: Number(it.qtd) || 0,
              ordem: it.ordem ?? i,
            })),
            p_editado_por: perfil?.nome ?? null,
          });
          if (error) throw error;
          const d = diff as { alterados: unknown[]; adicionados: unknown[]; removidos: unknown[]; total_unidades: number };
          const mudou = (d.alterados?.length ?? 0) + (d.adicionados?.length ?? 0) + (d.removidos?.length ?? 0);
          toast.success(mudou === 0
            ? "Nada mudou — o envio já estava igual à lista."
            : `Envio atualizado: ${d.alterados?.length ?? 0} qtd alterada(s), ${d.adicionados?.length ?? 0} novo(s), ${d.removidos?.length ?? 0} removido(s) · ${d.total_unidades} un. Separação preservada; aviso enviado no Discord.`,
            { duration: 9000 });
          if (navegar) onCriado(existente.id);
          return { id: existente.id, atualizado: true };
        }
      }
      const { data: env, error: e1 } = await supabaseExternal
        .from("fulfillment_envios")
        .insert({
          marketplace,
          empresa: empresa || null,
          numero: numero || null,
          centro: centro || null,
          data_envio_agendada: dataAgendada || null,
          status: "separando",
          total_unidades: somaQtd,
          etiquetas_zpl: etiquetasZpl,
          criado_por: perfil?.nome ?? null,
        })
        .select("id")
        .single();
      if (e1) throw e1;
      const envioId = (env as { id: string }).id;
      const linhas = itens.map((it, i) => ({
        envio_id: envioId,
        sku: (it.sku ?? "").trim() || null,
        sku_origem: it.sku_origem ?? null,
        ean: it.ean,
        titulo: it.titulo ?? it.titulo_pdf,
        qtd_planejada: Number(it.qtd) || 0,
        qtd_separada: 0,
        ordem: it.ordem ?? i,
      }));
      const { error: e2 } = await supabaseExternal.from("fulfillment_envio_itens").insert(linhas);
      if (e2) throw e2;
      toast.success("Envio criado — bora separar!");
      if (navegar) onCriado(envioId);
      return { id: envioId, atualizado: false };
    } catch (e) {
      toast.error("Erro ao salvar o envio", { description: (e as Error).message });
      return null;
    } finally {
      setSalvando(false);
    }
  }

  async function anexarZpl(f: File) {
    try {
      const txt = await f.text();
      setEtiquetasZpl(txt);
      setZplNome(f.name);
      toast.success(`Etiquetas anexadas · ${contarCopiasZpl(txt)} etiquetas`);
    } catch {
      toast.error("Falha ao ler o arquivo de etiquetas");
    }
  }

  const antigo = (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" className="gap-1 -ml-2" onClick={onCancelar}>
          <ChevronLeft className="h-4 w-4" /> Voltar
        </Button>
        <h2 className="text-lg font-semibold">Novo envio</h2>
      </div>

      <Card className="p-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Marketplace</label>
            <Select value={marketplace} onValueChange={setMarketplace}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mercadolivre">Mercado Livre</SelectItem>
                <SelectItem value="amazon">Amazon</SelectItem>
                <SelectItem value="shopee">Shopee</SelectItem>
                <SelectItem value="tiktok">TikTok Shop</SelectItem>
                <SelectItem value="temu">Temu</SelectItem>
                <SelectItem value="shein">Shein</SelectItem>
                <SelectItem value="olist">Olist</SelectItem>
                <SelectItem value="magalu">Magalu</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Empresa</label>
            <Select value={empresa || "-"} onValueChange={(v) => setEmpresa(v === "-" ? "" : v)}>
              <SelectTrigger className="h-9"><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="-">—</SelectItem>
                <SelectItem value="ACZ Pet">ACZ Pet</SelectItem>
                <SelectItem value="SVL Store">SVL Store</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Número do envio</label>
            <Input value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="ex: 72900192" className="h-9" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Centro (CD)</label>
            <Input value={centro} onChange={(e) => setCentro(e.target.value)} placeholder="ex: Perus - BRRC01" className="h-9" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Data do envio (coleta)</label>
            <Input type="date" value={dataAgendada} onChange={(e) => setDataAgendada(e.target.value)} className="h-9" />
          </div>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void lerPdf(f);
            e.currentTarget.value = "";
          }}
        />
        <input
          ref={zplRef}
          type="file"
          accept=".txt,.zpl,text/plain"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.currentTarget.value = "";
            if (!f) return;
            try {
              const txt = await f.text();
              setEtiquetasZpl(txt);
              toast.success(`Etiquetas anexadas · ${contarCopiasZpl(txt)} etiquetas`);
            } catch {
              toast.error("Falha ao ler o arquivo de etiquetas");
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="gap-2" onClick={() => fileRef.current?.click()} disabled={parsing}>
            {parsing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {itens.length ? "Trocar PDF" : "Subir PDF de preparação"}
          </Button>
          <Button variant="outline" className="gap-2" onClick={() => zplRef.current?.click()}>
            <Printer className="h-4 w-4" />
            {etiquetasZpl ? "Trocar etiquetas" : "Subir etiquetas (ZPL, opcional)"}
          </Button>
          {etiquetasZpl && (
            <span className="text-xs text-emerald-600 inline-flex items-center gap-1">
              <FileText className="h-3.5 w-3.5" /> {contarCopiasZpl(etiquetasZpl)} etiquetas prontas
            </span>
          )}
        </div>
      </Card>

      {itens.length > 0 && (
        <Card className="p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground bg-muted/40">
                <tr>
                  <th className="text-left font-medium py-2 px-3">Produto</th>
                  <th className="text-left font-medium px-2">SKU</th>
                  <th className="text-right font-medium px-2 w-28">Qtd</th>
                  <th className="px-2 w-10"></th>
                </tr>
              </thead>
              <tbody>
                {itens.map((it, i) => (
                  <tr key={`it-${it.ordem}-${i}`} className="border-t border-border/50">
                    <td className="py-1.5 px-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <Thumb url={fotos?.[it.sku]} alt={it.titulo ?? it.sku} />
                        <div className="min-w-0">
                          <div className="truncate">{it.titulo ?? it.titulo_pdf ?? "—"}</div>
                          {!it.no_cadastro && <span className="text-[10px] text-amber-600">SKU fora do cadastro</span>}
                        </div>
                      </div>
                    </td>
                    <td className="px-2">
                      <Input
                        value={it.sku}
                        onChange={(e) => setSku(i, e.target.value)}
                        onBlur={() => void resolverSku(i)}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur(); }}
                        title="Corrija o SKU se o PDF veio errado (ex.: SKU da Amazon)"
                        className={cn("h-8 w-28 font-mono text-xs", !it.no_cadastro && "border-amber-500")}
                      />
                    </td>
                    <td className="px-2 text-right">
                      <Input
                        value={it.qtd ?? ""}
                        onChange={(e) => setQtd(i, e.target.value)}
                        inputMode="numeric"
                        className={cn("h-8 w-20 text-right tabular-nums ml-auto", it.qtd == null && "border-amber-500")}
                      />
                    </td>
                    <td className="px-2 text-center">
                      <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => remover(i)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 border-t bg-card">
            <div className="text-sm">
              <span className="text-muted-foreground">Total: </span>
              <span className="font-semibold tabular-nums">{formatNumber(somaQtd)} un</span>
              {totalPdf != null && (
                <span className={cn("ml-2 text-xs", confere ? "text-emerald-600" : "text-amber-600")}>
                  {confere
                    ? "✓ confere com o PDF"
                    : !linhasBatem
                      ? `≠ ${itens.length} linhas, o PDF tem ${produtosPdf} produtos`
                      : `≠ PDF diz ${formatNumber(totalPdf)}`}
                </span>
              )}
              {avisoLeitura && !confere && (
                <div className="mt-1 text-xs text-amber-600">⚠ {avisoLeitura}</div>
              )}
            </div>
            <Button className="gap-2" onClick={() => void salvar()} disabled={salvando}>
              {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Criar envio e separar
            </Button>
          </div>
        </Card>
      )}
    </div>
  );

  return (
    <ProtecaoPacking antigo={antigo}>
      <NovoEnvioNovo
        marketplace={marketplace}
        empresa={empresa}
        onConta={(m, e) => { setMarketplace(m); setEmpresa(e); }}
        numero={numero} onNumero={setNumero}
        centro={centro} onCentro={setCentro}
        data={dataAgendada} onData={setDataAgendada}
        itens={itens}
        fotos={fotos ?? {}}
        totalPdf={totalPdf} produtosPdf={produtosPdf} avisoLeitura={avisoLeitura}
        lendo={parsing} arquivo={arquivoPdf} lidoEm={lidoEm}
        onPdf={(f) => void lerPdf(f)}
        onQtd={setQtd} onSku={setSku} onSkuPronto={(i) => void resolverSku(i)} onRemover={remover}
        nEtiquetas={etiquetasZpl ? contarCopiasZpl(etiquetasZpl) : 0} zplNome={zplNome} onZpl={(f) => void anexarZpl(f)}
        salvando={salvando}
        onCriar={() => salvar(false)}
        onAbrir={onCriado}
        onQuadro={onQuadro}
        onReposicao={onReposicao}
        importarAmazon={<ImportarEnviosAmazon onImportado={onImportado} />}
      />
    </ProtecaoPacking>
  );
}

function PackingEnvio({ envioId, onVoltar }: { envioId: string; onVoltar: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const [enviando, setEnviando] = useState(false);
  const [imprimindo, setImprimindo] = useState(false);
  const zplRef = useRef<HTMLInputElement>(null);
  // "Atualizar por PDF": re-upload da lista de preparação DENTRO do envio.
  const pdfAtualizarRef = useRef<HTMLInputElement>(null);
  const [atualizandoPdf, setAtualizandoPdf] = useState(false);

  const { data: impressoras = [] } = useImpressorasFF(true);
  const [printerId, setPrinterId] = useState<number>(() => {
    if (typeof window === "undefined") return 0;
    const v = Number(window.localStorage.getItem(STORAGE_PRINTER));
    return Number.isFinite(v) && v > 0 ? v : 0;
  });
  useEffect(() => {
    if (typeof window !== "undefined" && printerId > 0) {
      window.localStorage.setItem(STORAGE_PRINTER, String(printerId));
    }
  }, [printerId]);
  useEffect(() => {
    if (!impressoras.length) return;
    if (impressoras.some((p) => p.printer_id === printerId)) return;
    const conf = impressoras.find((p) => p.configurada);
    const online = impressoras.find((p) => p.estado === "online");
    setPrinterId((conf ?? online ?? impressoras[0]).printer_id);
  }, [impressoras, printerId]);

  const envioQ = useQuery({
    queryKey: ["fulfillment", "envio", envioId],
    queryFn: async (): Promise<Envio | null> => {
      const { data, error } = await supabaseExternal.from("fulfillment_envios").select("*").eq("id", envioId).single();
      if (error) throw error;
      return (data ?? null) as Envio | null;
    },
  });
  const itensQ = useQuery({
    queryKey: ["fulfillment", "envio-itens", envioId],
    queryFn: async (): Promise<EnvioItem[]> => {
      const { data, error } = await supabaseExternal
        .from("fulfillment_envio_itens").select("*").eq("envio_id", envioId).order("ordem", { ascending: true });
      if (error) throw error;
      return (data ?? []) as EnvioItem[];
    },
  });

  // Campos editáveis "dentro do envio": data agendada + observações + etapa.
  const [dataAg, setDataAg] = useState("");
  const [obs, setObs] = useState("");
  // Lançamento de estoque no Tiny + adição manual de item.
  const [lancandoEstoque, setLancandoEstoque] = useState(false);
  const [novoSku, setNovoSku] = useState("");
  const [novoQtd, setNovoQtd] = useState("");
  const [addingItem, setAddingItem] = useState(false);
  useEffect(() => {
    const e = envioQ.data;
    if (e) { setDataAg(e.data_envio_agendada ?? ""); setObs(e.observacao ?? ""); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [envioQ.data?.id]);

  async function salvarMeta(patch: Partial<Envio>) {
    const { error } = await supabaseExternal
      .from("fulfillment_envios")
      .update({ ...patch, atualizado_em: new Date().toISOString() })
      .eq("id", envioId);
    if (error) { toast.error("Falha ao salvar", { description: error.message }); return; }
    qc.setQueryData<Envio | null>(["fulfillment", "envio", envioId], (o) => (o ? ({ ...o, ...patch } as Envio) : o));
    qc.invalidateQueries({ queryKey: ["fulfillment", "envios"] });
  }

  // Documentos anexados (DANFE, folha de envio, etiquetas...). PDFs pequenos em base64.
  const docsQ = useQuery({
    queryKey: ["fulfillment", "envio-docs", envioId],
    queryFn: async (): Promise<EnvioDoc[]> => {
      const { data, error } = await supabaseExternal
        .from("fulfillment_envio_docs")
        .select("id, tipo, nome, mime, tamanho, criado_em, storage_path")
        .eq("envio_id", envioId)
        .order("criado_em", { ascending: false });
      if (error) throw error;
      return (data ?? []) as EnvioDoc[];
    },
  });
  const [tipoDoc, setTipoDoc] = useState("danfe");
  const [subindoDoc, setSubindoDoc] = useState(false);
  const docRef = useRef<HTMLInputElement>(null);
  const etiqPdfRef = useRef<HTMLInputElement>(null);
  const [arrastando, setArrastando] = useState(false);
  const [subindoVarios, setSubindoVarios] = useState(false);

  async function subirDoc(file: File, tipoOverride?: string) {
    setSubindoDoc(true);
    try {
      await subirDocStorage(envioId, file, tipoOverride ?? tipoDoc);
      toast.success(`"${file.name}" anexado`);
      docsQ.refetch();
    } catch (e) {
      toast.error("Falha ao anexar", { description: (e as Error).message });
    } finally {
      setSubindoDoc(false);
    }
  }
  // Sobe VÁRIOS de uma vez, detectando o tipo de cada pelo nome do arquivo.
  async function subirVarios(files: File[]) {
    const arr = files.filter((f) => f && f.size > 0);
    if (arr.length === 0) return;
    setSubindoVarios(true);
    const resumo: Record<string, number> = {};
    try {
      for (const f of arr) {
        const tipo = detectarTipoDoc(f.name);
        try {
          await subirDocStorage(envioId, f, tipo);
          resumo[tipo] = (resumo[tipo] ?? 0) + 1;
        } catch (e) {
          toast.error(`Falha em "${f.name}"`, { description: (e as Error).message });
        }
      }
      const total = Object.values(resumo).reduce((a, b) => a + b, 0);
      const partes = Object.entries(resumo).map(([t, n]) => `${n} ${DOC_TIPO_LABEL[t] ?? t}`);
      if (total > 0) toast.success(`${total} documento(s) anexado(s)`, { description: partes.join(" · ") });
      docsQ.refetch();
    } finally {
      setSubindoVarios(false);
    }
  }
  async function atualizarTipoDoc(id: string, tipo: string) {
    const { error } = await supabaseExternal.from("fulfillment_envio_docs").update({ tipo }).eq("id", id);
    if (error) { toast.error("Falha ao mudar o tipo", { description: error.message }); return; }
    docsQ.refetch();
  }
  const [imprimindoDoc, setImprimindoDoc] = useState<string | null>(null);
  /**
   * Imprime um documento anexado direto na Zebra. Caso real: etiqueta de
   * produtos da AMAZON só existe em PDF — o time abria o arquivo e imprimia na
   * mão. Sem PrintNode (05/nov): o PDF vira ZPL aqui no navegador (lib/pdfZpl,
   * uma etiqueta por página) e vai pela fila própria, como as outras.
   */
  async function imprimirDoc(d: EnvioDoc): Promise<boolean> {
    if (!printerId) { toast.warning("Escolha a impressora."); return false; }
    const imp = impressoras.find((p) => p.printer_id === printerId);
    const ok = await confirmarSep({
      kicker: `Impressão · ${imp?.nome ?? `impressora ${printerId}`}`,
      titulo: `Imprimir "${d.nome ?? "documento"}"?`,
      resumo: `${DOC_TIPO_LABEL[d.tipo] ?? "Documento"} em PDF, direto na ${imp?.nome ?? `impressora ${printerId}`}.`,
      okTxt: "Imprimir",
    });
    if (!ok) return false;
    let impresso = false;
    setImprimindoDoc(d.id);
    try {
      const { bytes } = await baixarDocBytes(d);
      const ehPdf = new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
      const zpl = ehPdf ? (await pdfParaZpl(bytes)).zpl : new TextDecoder().decode(bytes);
      if (!/\^XA/i.test(zpl)) throw new Error("o arquivo não é PDF nem ZPL");
      const { data: r, error: e2 } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { modulo: "imprimir", zpl, printer_id: printerId, title: d.nome ?? "Documento" },
      });
      if (e2) throw new Error(e2.message);
      if (!(r as { ok?: boolean })?.ok) throw new Error(JSON.stringify((r as { resposta?: unknown })?.resposta ?? r));
      toast.success(`"${d.nome}" enviado à impressora`);
      impresso = true;
    } catch (e) {
      toast.error("Falha ao imprimir", { description: (e as Error).message });
    } finally {
      setImprimindoDoc(null);
    }
    return impresso;
  }

  async function abrirDoc(d: EnvioDoc) {
    try {
      const { bytes, mime } = await baixarDocBytes(d);
      const blob = new Blob([bytes as BlobPart], { type: mime });
      const urlObj = URL.createObjectURL(blob);
      window.open(urlObj, "_blank");
      setTimeout(() => URL.revokeObjectURL(urlObj), 60_000);
    } catch (e) {
      toast.error("Falha ao abrir", { description: (e as Error).message });
    }
  }
  async function excluirDoc(d: EnvioDoc, jaConfirmado = false) {
    if (!jaConfirmado && !window.confirm(`Excluir "${d.nome ?? "documento"}"?`)) return;
    const { error } = await supabaseExternal.from("fulfillment_envio_docs").delete().eq("id", d.id);
    if (error) { toast.error("Falha ao excluir", { description: error.message }); return; }
    if (d.storage_path) await supabaseExternal.storage.from(DOCS_BUCKET).remove([d.storage_path]);
    docsQ.refetch();
  }

  const itens = itensQ.data ?? [];
  const { data: fotos } = useFotos(itens.map((i) => i.sku));
  const plan = itens.reduce((s, i) => s + i.qtd_planejada, 0);
  const sep = itens.reduce((s, i) => s + i.qtd_separada, 0);
  const tudoSeparado = plan > 0 && sep >= plan;

  // SKUs sem id_tiny no cadastro: não entram no lançamento de estoque (o cartão avisa)
  const skusItens = useMemo(() => [...new Set(itens.map((i) => i.sku).filter((s): s is string => !!s))].sort(), [itens]);
  const cadastroQ = useQuery({
    queryKey: ["fulfillment", "envio-cadastro", skusItens.join(",")],
    enabled: skusItens.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabaseExternal.from("produtos").select("sku, id_tiny").in("sku", skusItens);
      if (error) throw error;
      const comTiny = new Set(((data ?? []) as Array<{ sku: string; id_tiny: number | null }>).filter((r) => r.id_tiny).map((r) => r.sku));
      return new Set(skusItens.filter((s) => !comTiny.has(s)));
    },
  });

  const zplPorSku = useMemo(() => dividirZplPorSku(envioQ.data?.etiquetas_zpl), [envioQ.data?.etiquetas_zpl]);
  const [imprimindoSku, setImprimindoSku] = useState<string | null>(null);

  async function imprimirSku(sku: string | null, qty: number, jaConfirmado = false) {
    if (!sku) return;
    const bloco = zplPorSku.get(sku);
    if (!bloco) {
      toast.warning("Não há etiqueta deste SKU no arquivo anexado.");
      return;
    }
    if (!printerId) {
      toast.warning("Escolha a impressora.");
      return;
    }
    if (qty <= 0) return;
    const imp = impressoras.find((p) => p.printer_id === printerId);
    if (!jaConfirmado && !window.confirm(`Imprimir ${qty} etiqueta(s) do SKU ${sku} na ${imp?.nome ?? `impressora ${printerId}`}?`)) return;
    setImprimindoSku(sku);
    try {
      const { data, error } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { modulo: "imprimir", zpl: comQuantidadeZpl(bloco, qty), printer_id: printerId, title: `Etiqueta ${sku}` },
      });
      if (error) throw new Error(error.message);
      if (!(data as { ok?: boolean })?.ok) throw new Error(JSON.stringify((data as { resposta?: unknown })?.resposta ?? data));
      toast.success(`Enviado à impressora · ${qty} etiqueta(s) do SKU ${sku}`);
    } catch (e) {
      toast.error("Falha ao imprimir", { description: (e as Error).message });
    } finally {
      setImprimindoSku(null);
    }
  }

  async function setSeparada(item: EnvioItem, novo: number) {
    // Sem teto no planejado: a quantidade EMBALADA pode diferir/exceder o
    // planejado (é ela que vira estoque no Tiny).
    const clamped = Math.max(0, novo);
    const conferido = clamped >= item.qtd_planejada;
    qc.setQueryData<EnvioItem[]>(["fulfillment", "envio-itens", envioId], (old) =>
      (old ?? []).map((r) => (r.id === item.id ? { ...r, qtd_separada: clamped, conferido } : r)),
    );
    const { error } = await supabaseExternal
      .from("fulfillment_envio_itens")
      .update({ qtd_separada: clamped, conferido })
      .eq("id", item.id);
    if (error) {
      toast.error("Falha ao salvar", { description: error.message });
      itensQ.refetch();
    }
  }

  // Corrige o SKU de um item já criado (ex.: PDF da Amazon veio com o SKU
  // errado). Preserva o SKU original em sku_origem, re-resolve o título pelo
  // cadastro e persiste. Update otimista. A foto re-resolve sozinha (useFotos).
  async function trocarSku(item: EnvioItem, novoSkuRaw: string) {
    const novoSku = (novoSkuRaw ?? "").trim();
    if (!novoSku || novoSku === item.sku) return;
    const { data: prod } = await supabaseExternal
      .from("produtos").select("nome, id_tiny").eq("sku", novoSku).maybeSingle();
    const nome = (prod as { nome?: string } | null)?.nome ?? null;
    const origem = item.sku_origem ?? item.sku;
    const titulo = nome ?? item.titulo;
    qc.setQueryData<EnvioItem[]>(["fulfillment", "envio-itens", envioId], (old) =>
      (old ?? []).map((r) => (r.id === item.id ? { ...r, sku: novoSku, sku_origem: origem, titulo } : r)),
    );
    const { error } = await supabaseExternal
      .from("fulfillment_envio_itens")
      .update({ sku: novoSku, sku_origem: origem, titulo })
      .eq("id", item.id);
    if (error) {
      toast.error("Falha ao trocar o SKU", { description: error.message });
      itensQ.refetch();
      return;
    }
    if (!prod) toast.warning(`SKU ${novoSku} não está no cadastro — trocado assim mesmo (sem id_tiny não lança estoque).`);
    else if (!(prod as { id_tiny?: number }).id_tiny) toast.warning(`SKU ${novoSku} sem id_tiny — não será lançado no estoque.`);
    else toast.success(`SKU alterado para ${novoSku}.`);
  }

  /** ficar = visual novo: confirma no diálogo e continua no envio (próximo passo: lançar no Tiny). */
  async function marcarEnviado(ficar = false) {
    if (ficar) {
      const faltando = itens.filter((i) => i.qtd_separada < i.qtd_planejada);
      const falta = faltando.reduce((s, i) => s + (i.qtd_planejada - i.qtd_separada), 0);
      const completos = itens.length - faltando.length;
      const rot = envio?.numero ? (/^\d+$/.test(envio.numero) ? `#${envio.numero}` : envio.numero) : "este envio";
      const ok = await confirmarSep({
        kicker: `${nomeConta(envio?.marketplace ?? "", envio?.empresa)}${envio?.data_envio_agendada ? ` · coleta ${format(parseISO(envio.data_envio_agendada), "dd/MM")}` : ""}`,
        titulo: falta > 0 ? "Marcar enviado com itens faltando?" : `Marcar ${rot} como enviado?`,
        resumo: `${formatNumber(sep)} un em ${completos}${falta > 0 ? ` de ${itens.length} itens completos` : " itens"} saem na coleta.`,
        aviso: falta > 0 ? `Faltam ${formatNumber(falta)} un em ${faltando.length} ${faltando.length === 1 ? "item" : "itens"}. Elas vão constar como não enviadas e ficam no depósito Geral.` : undefined,
        lista: falta > 0 ? {
          colSit: "Falta",
          itens: faltando.map((i) => ({ nome: i.titulo ?? "—", sku: `SKU ${i.sku ?? "—"}`, un: `${formatNumber(i.qtd_separada)} / ${formatNumber(i.qtd_planejada)}`, sit: `−${formatNumber(i.qtd_planejada - i.qtd_separada)} un`, cor: "var(--pm-r)" })),
        } : undefined,
        linhas: ["Depois, o próximo passo é lançar o estoque no Tiny."],
        perigo: falta > 0,
        okTxt: falta > 0 ? `Marcar enviado com ${formatNumber(falta)} un faltando` : "Marcar enviado",
      });
      if (!ok) return;
    }
    setEnviando(true);
    try {
      const { error } = await supabaseExternal
        .from("fulfillment_envios")
        .update({ status: "enviado", atualizado_em: new Date().toISOString() })
        .eq("id", envioId);
      if (error) throw error;
      toast.success("Envio marcado como enviado ✈️");
      if (ficar) {
        qc.setQueryData<Envio | null>(["fulfillment", "envio", envioId], (o) => (o ? { ...o, status: "enviado" } : o));
        qc.invalidateQueries({ queryKey: ["fulfillment", "envios"] });
        qc.invalidateQueries({ queryKey: ["fulfillment", "envios-progresso"] });
      } else onVoltar();
    } catch (e) {
      toast.error("Erro ao marcar enviado", { description: (e as Error).message });
    } finally {
      setEnviando(false);
    }
  }

  // Adiciona um item manual ao envio (SKU + qtd). Busca título no cadastro; a
  // qtd entra como planejada E separada (é um item que você decidiu embalar).
  async function addItemManual() {
    const sku = novoSku.trim();
    const qtd = Math.max(0, parseInt(novoQtd, 10) || 0);
    if (!sku) { toast.warning("Informe o SKU."); return; }
    if (qtd <= 0) { toast.warning("Informe uma quantidade > 0."); return; }
    setAddingItem(true);
    try {
      const { data: prod } = await supabaseExternal
        .from("produtos").select("sku, nome, id_tiny").eq("sku", sku).maybeSingle();
      const ordemMax = itens.reduce((m, i) => Math.max(m, i.ordem ?? 0), 0);
      const { error } = await supabaseExternal.from("fulfillment_envio_itens").insert({
        envio_id: envioId,
        sku,
        titulo: (prod as { nome?: string } | null)?.nome ?? null,
        qtd_planejada: qtd,
        qtd_separada: qtd,
        conferido: true,
        ordem: ordemMax + 1,
      });
      if (error) throw error;
      if (!prod) toast.warning(`SKU ${sku} não está no cadastro — adicionado mesmo assim (sem id_tiny não lança estoque).`);
      else if (!(prod as { id_tiny?: number }).id_tiny) toast.warning(`SKU ${sku} sem id_tiny — não será lançado no estoque.`);
      else toast.success(`Item ${sku} adicionado (${qtd} un).`);
      setNovoSku(""); setNovoQtd("");
      itensQ.refetch();
    } catch (e) {
      toast.error("Falha ao adicionar item", { description: (e as Error).message });
    } finally {
      setAddingItem(false);
    }
  }

  // Lança o EMBALADO (qtd_separada) no Tiny: transferência Geral → depósito Full
  // do marketplace. Faz preview (dry) primeiro e pede confirmação com o plano.
  async function lancarEstoque() {
    setLancandoEstoque(true);
    try {
      const { data: prev, error: e1 } = await supabaseExternal.functions.invoke("fulfillment-estoque", {
        body: { modulo: "preview", envio_id: envioId },
      });
      if (e1) throw new Error(e1.message);
      const pv = prev as {
        plano?: Array<{ sku: string; embalado: number; entrada_full: number }>;
        avisos?: Array<{ sku: string; motivo: string }>;
        deposito_full?: { nome: string };
        ja_lancado_em?: string | null;
      };
      const plano = pv?.plano ?? [];
      const avisos = pv?.avisos ?? [];
      if (plano.length === 0) {
        toast.info("Nada a lançar", {
          description: pv?.ja_lancado_em
            ? "Estoque deste envio já foi lançado."
            : "Nenhum item com quantidade embalada pendente (ou sem id_tiny).",
        });
        return;
      }
      const totalUn = plano.reduce((s, it) => s + (it.entrada_full || 0), 0);
      const nomeSku = (sku: string) => itens.find((i) => i.sku === sku)?.titulo ?? sku;
      const dep = pv?.deposito_full?.nome ?? "depósito Full";
      const ok = await confirmarSep({
        kicker: "Escreve no Tiny · não dá para desfazer pelo app",
        corKicker: "var(--pm-am)",
        titulo: "Lançar estoque no Tiny",
        resumo: `Vai transferir ${formatNumber(totalUn)} un de ${plano.length} ${plano.length === 1 ? "item" : "itens"} do depósito Geral para o ${dep}. A mesma quantidade é baixada do Geral.`,
        aviso: avisos.length
          ? `${avisos.length} ${avisos.length === 1 ? "item fica" : "itens ficam"} de fora: ${avisos.map((a) => `${nomeSku(a.sku)} (${a.motivo})`).join("; ")}. Corrija e lance esses depois.`
          : undefined,
        lista: {
          colSit: "No Tiny",
          itens: [
            ...avisos.map((a) => ({ nome: nomeSku(a.sku), sku: `SKU ${a.sku}`, un: formatNumber(itens.find((i) => i.sku === a.sku)?.qtd_separada ?? 0), sit: "fica de fora", cor: "var(--pm-r)", fundo: "var(--pm-rs)" })),
            ...plano.map((it) => ({ nome: nomeSku(it.sku), sku: `SKU ${it.sku}`, un: formatNumber(it.entrada_full || it.embalado), sit: "transfere" })),
          ],
        },
        okTxt: `Lançar ${formatNumber(totalUn)} un no Tiny`,
      });
      if (!ok) return;

      const { data: res, error: e2 } = await supabaseExternal.functions.invoke("fulfillment-estoque", {
        body: { modulo: "lancar", envio_id: envioId, confirmar: 1, forcar: 1, lancado_por: "app" },
      });
      if (e2) throw new Error(e2.message);
      const r = res as { ok?: boolean; movimentos?: number; erros?: string[] };
      if (r?.ok) toast.success(`Estoque lançado · ${r.movimentos} movimento(s) no Tiny`);
      else toast.error("Lançamento com erros", { description: (r?.erros ?? []).slice(0, 3).join(" | ") });
      envioQ.refetch();
      if (temHostSep()) {
        const hora = new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });
        void confirmarSep({
          kicker: `Tiny · lançado às ${hora}`,
          corKicker: r?.ok ? "var(--pm-g)" : "var(--pm-r)",
          titulo: r?.ok ? `${formatNumber(totalUn)} un transferidas para o ${dep}` : "O Tiny recusou parte do lançamento",
          resumo: r?.ok
            ? `${r.movimentos ?? plano.length} movimento(s) gravados no Tiny.${avisos.length ? ` ${avisos.length} ${avisos.length === 1 ? "item ficou" : "itens ficaram"} de fora.` : ""}`
            : (r?.erros ?? []).slice(0, 5).join(" · ") || "Sem detalhe do erro.",
          lista: {
            colSit: "Resultado",
            itens: [
              ...avisos.map((a) => ({ nome: nomeSku(a.sku), sku: `SKU ${a.sku}`, un: formatNumber(itens.find((i) => i.sku === a.sku)?.qtd_separada ?? 0), sit: "fora", cor: "var(--pm-r)", fundo: "var(--pm-rs)" })),
              ...plano.map((it) => ({ nome: nomeSku(it.sku), sku: `SKU ${it.sku}`, un: formatNumber(it.entrada_full || it.embalado), sit: r?.ok ? "✓ lançado" : "conferir", cor: r?.ok ? "var(--pm-g)" : "var(--pm-am)" })),
            ],
          },
          semCancelar: true,
          okTxt: "Fechar",
        });
      }
    } catch (e) {
      toast.error("Falha ao lançar estoque", { description: (e as Error).message });
    } finally {
      setLancandoEstoque(false);
    }
  }

  async function anexarEtiquetas(file: File) {
    try {
      const txt = await file.text();
      const { error } = await supabaseExternal
        .from("fulfillment_envios")
        .update({ etiquetas_zpl: txt, atualizado_em: new Date().toISOString() })
        .eq("id", envioId);
      if (error) throw error;
      toast.success(`Etiquetas anexadas · ${contarCopiasZpl(txt)} etiquetas`);
      envioQ.refetch();
    } catch (e) {
      toast.error("Falha ao anexar etiquetas", { description: (e as Error).message });
    }
  }

  async function imprimirEtiquetas(): Promise<boolean> {
    const zpl = envioQ.data?.etiquetas_zpl;
    if (!zpl) {
      toast.warning("Este envio não tem etiquetas anexadas.");
      return false;
    }
    if (!printerId) {
      toast.warning("Escolha a impressora.");
      return false;
    }
    const copias = contarCopiasZpl(zpl);
    const imp = impressoras.find((p) => p.printer_id === printerId);
    const ok = await confirmarSep({
      kicker: `Impressão em massa · ${imp?.nome ?? `impressora ${printerId}`}`,
      titulo: `Imprimir ${copias} etiquetas de volume?`,
      resumo: `Vai mandar o arquivo de etiquetas do envio, com ${copias} etiquetas, para a ${imp?.nome ?? `impressora ${printerId}`}.`,
      linhas: ["As etiquetas de produto saem por item, pelo botão de impressora em cada cartão."],
      okTxt: `Imprimir ${copias} etiquetas`,
    });
    if (!ok) return false;
    let impresso = false;
    setImprimindo(true);
    try {
      const { data, error } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { modulo: "imprimir", zpl, printer_id: printerId, title: `Etiquetas ${envioQ.data?.numero ?? envioId}` },
      });
      if (error) throw new Error(error.message);
      if (!(data as { ok?: boolean })?.ok) {
        throw new Error(JSON.stringify((data as { resposta?: unknown })?.resposta ?? data));
      }
      toast.success(`Enviado à impressora · ${copias} etiquetas`);
      impresso = true;
    } catch (e) {
      toast.error("Falha ao imprimir", { description: (e as Error).message });
    } finally {
      setImprimindo(false);
    }
    return impresso;
  }

  const envio = envioQ.data;
  const temEtiquetas = !!envio?.etiquetas_zpl;
  const st = envio ? stageDe(envio.status) : null;

  /**
   * Atualiza ESTE envio com um novo PDF de preparação (o marketplace mudou o
   * plano). O merge roda no banco (RPC fulfillment_atualizar_envio): qtd nova
   * por SKU preservando o que já foi separado; item novo entra; item que saiu
   * do plano fica com planejado 0 se já tinha separação. A própria RPC avisa
   * no Discord o diff, marcando a equipe.
   */
  async function atualizarPorPdf(file: File) {
    setAtualizandoPdf(true);
    try {
      const b64 = await fileToBase64(file);
      const { data, error } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { pdf_base64: b64 },
      });
      if (error) throw new Error(error.message);
      if ((data as { erro?: string })?.erro) throw new Error((data as { erro?: string }).erro);
      const d = data as { itens?: ParsedItem[]; total?: number; numero?: string };
      const parsed = d.itens ?? [];
      if (parsed.length === 0) throw new Error("O PDF não trouxe itens.");
      const numPdf = d.numero ? String(d.numero) : null;
      const avisoNumero = numPdf && envio?.numero && numPdf !== envio.numero
        ? `\n\nATENÇÃO: o PDF é do envio ${numPdf}, mas você está no ${envio.numero}. Confirme se é o arquivo certo.`
        : "";
      const ok = await confirmarSep({
        kicker: "Atualizar pelo PDF do marketplace",
        titulo: `Atualizar o envio ${envio?.numero ? `#${envio.numero}` : ""} com este PDF?`,
        resumo: `${parsed.length} itens · ${d.total ?? "?"} unidades planejadas.`,
        linhas: ["O que já foi separado é preservado; a equipe recebe no Discord o que mudou."],
        aviso: avisoNumero ? avisoNumero.trim() : undefined,
        okTxt: "Atualizar o envio",
      });
      if (!ok) return;
      const { data: diff, error: e2 } = await supabaseExternal.rpc("fulfillment_atualizar_envio", {
        p_envio_id: envioId,
        p_itens: parsed.map((it, i) => ({
          sku: (it.sku ?? "").trim() || null,
          sku_origem: it.sku_origem ?? it.sku ?? null,
          ean: it.ean ?? null,
          titulo: it.titulo ?? it.titulo_pdf ?? null,
          qtd: Number(it.qtd) || 0,
          ordem: it.ordem ?? i,
        })),
        p_editado_por: perfil?.nome ?? null,
      });
      if (e2) throw e2;
      const r = diff as { alterados: unknown[]; adicionados: unknown[]; removidos: unknown[]; total_unidades: number };
      const mudou = (r.alterados?.length ?? 0) + (r.adicionados?.length ?? 0) + (r.removidos?.length ?? 0);
      toast.success(mudou === 0
        ? "Nada mudou — o envio já estava igual ao PDF."
        : `Envio atualizado: ${r.alterados?.length ?? 0} qtd alterada(s), ${r.adicionados?.length ?? 0} novo(s), ${r.removidos?.length ?? 0} fora do plano · ${r.total_unidades} un planejadas`,
        { duration: 9000 });
      envioQ.refetch();
      itensQ.refetch();
      qc.invalidateQueries({ queryKey: ["fulfillment", "envios"] });
      qc.invalidateQueries({ queryKey: ["fulfillment", "envios-progresso"] });
    } catch (e) {
      toast.error("Falha ao atualizar pelo PDF", { description: (e as Error).message });
    } finally {
      setAtualizandoPdf(false);
    }
  }

  async function excluirEnvio() {
    const rotulo = envio?.numero ? `#${envio.numero}` : "";
    const nDocs = docsQ.data?.length ?? 0;
    const ok = await confirmarSep({
      kicker: `Apaga no app · não mexe no ${MKT_LABEL[envio?.marketplace ?? ""] ?? "marketplace"} nem no Tiny`,
      titulo: `Excluir o envio ${rotulo}?`,
      resumo: `Apaga os ${itens.length} itens, a contagem de ${formatNumber(sep)} un e ${nDocs === 1 ? "o documento" : `os ${nDocs} documentos`} deste envio. Não dá para desfazer.`,
      linhas: ["O envio continua existindo no painel do marketplace. Para separar de novo, será preciso subir o PDF outra vez."],
      perigo: true,
      okTxt: "Excluir envio",
    });
    if (!ok) return;
    try {
      await removerArquivosDoEnvio(envioId);
      await supabaseExternal.from("fulfillment_envio_docs").delete().eq("envio_id", envioId);
      await supabaseExternal.from("fulfillment_envio_itens").delete().eq("envio_id", envioId);
      const { error } = await supabaseExternal.from("fulfillment_envios").delete().eq("id", envioId);
      if (error) throw error;
      toast.success("Envio excluído");
      qc.invalidateQueries({ queryKey: ["fulfillment", "envios"] });
      qc.invalidateQueries({ queryKey: ["fulfillment", "envios-progresso"] });
      onVoltar();
    } catch (e) {
      toast.error("Falha ao excluir", { description: (e as Error).message });
    }
  }

  const antigo = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="gap-1 -ml-2" onClick={onVoltar}>
          <ChevronLeft className="h-4 w-4" /> Voltar
        </Button>
        {envio && (
          <div className="flex items-center gap-2 min-w-0">
            <span aria-hidden className="h-2.5 w-2.5 rounded-full shrink-0" style={{ backgroundColor: MKT_COLOR[envio.marketplace] ?? "#888" }} />
            <h2 className="text-lg font-semibold truncate">{envio.numero ? `#${envio.numero}` : "Envio"}</h2>
            {st && <Badge variant="secondary" className={st.cls}>{st.curto}</Badge>}
            <span className="text-sm text-muted-foreground truncate">
              {MKT_LABEL[envio.marketplace] ?? envio.marketplace}
              {envio.centro ? ` · ${envio.centro}` : ""}
            </span>
          </div>
        )}
        <input
          ref={pdfAtualizarRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void atualizarPorPdf(f); }}
        />
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 ml-auto"
          disabled={atualizandoPdf}
          title="O marketplace mudou o envio? Suba o novo PDF de preparação: produtos e quantidades são atualizados, a separação já feita é preservada e a equipe é avisada no Discord do que mudou."
          onClick={() => pdfAtualizarRef.current?.click()}
        >
          {atualizandoPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Atualizar por PDF
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 text-muted-foreground hover:text-destructive"
          onClick={() => void excluirEnvio()}
        >
          <Trash2 className="h-4 w-4" /> Excluir envio
        </Button>
      </div>

      {envio && (
        <Card className="p-3 grid gap-3 sm:grid-cols-[190px_180px_1fr] items-start">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Etapa</label>
            <select
              className="h-9 w-full rounded-md border bg-card px-2 text-sm"
              value={stageDe(envio.status).id}
              onChange={(ev) => void salvarMeta({ status: ev.target.value })}
            >
              {STAGES.map((s) => <option key={s.id} value={s.id}>{s.curto}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground flex items-center gap-1"><CalendarClock className="h-3 w-3" /> Data de envio agendada</label>
            <Input
              type="date"
              value={dataAg}
              onChange={(ev) => setDataAg(ev.target.value)}
              onBlur={() => { if ((envio.data_envio_agendada ?? "") !== dataAg) void salvarMeta({ data_envio_agendada: dataAg || null }); }}
              className="h-9"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Observações</label>
            <textarea
              rows={2}
              value={obs}
              onChange={(ev) => setObs(ev.target.value)}
              onBlur={() => { if ((envio.observacao ?? "") !== obs) void salvarMeta({ observacao: obs || null }); }}
              placeholder="Transportadora, nº de volumes, pendências, etc."
              className="w-full rounded-md border bg-card px-2 py-1.5 text-sm resize-y min-h-[38px]"
            />
          </div>
        </Card>
      )}


      {envio?.marketplace === "amazon" && /^FBA[0-9A-Z]{6,}$/.test(envio.numero ?? "") && envio.status !== "enviado" && (
        <EncaixotamentoAmazon numero={envio.numero!} />
      )}

      {envio?.marketplace === "amazon" && /^FBA[0-9A-Z]{6,}$/.test(envio.numero ?? "") && envio.status === "enviado" && (
        <RecebimentoAmazon numero={envio.numero!} empresa={envio.empresa} />
      )}

      <Card className="p-3 space-y-2">
        {envio?.marketplace === "mercadolivre" && envio.numero && (
          <NotaRemessaML envioId={envioId} onAnexado={() => void docsQ.refetch()} />
        )}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-semibold flex items-center gap-1.5">
            <FileText className="h-4 w-4" /> Documentos
            {docsQ.data && docsQ.data.length > 0 && <span className="text-muted-foreground font-normal">({docsQ.data.length})</span>}
          </h3>
          <div className="flex items-center gap-2">
            <select className="h-8 rounded-md border bg-card px-2 text-xs" value={tipoDoc} onChange={(e) => setTipoDoc(e.target.value)}>
              {DOC_TIPOS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
            <input
              ref={docRef}
              type="file"
              accept="application/pdf,.pdf,image/*"
              multiple
              className="hidden"
              onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.currentTarget.value = ""; if (fs.length) void subirVarios(fs); }}
            />
            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={subindoDoc || subindoVarios} onClick={() => docRef.current?.click()}>
              {subindoDoc || subindoVarios ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Anexar PDFs
            </Button>
          </div>
        </div>
        <div
          onDragOver={(e) => { e.preventDefault(); if (!arrastando) setArrastando(true); }}
          onDragLeave={() => setArrastando(false)}
          onDrop={(e) => { e.preventDefault(); setArrastando(false); const fs = Array.from(e.dataTransfer.files ?? []); if (fs.length) void subirVarios(fs); }}
          onClick={() => docRef.current?.click()}
          className={`rounded-md border border-dashed p-3 text-center text-xs cursor-pointer transition-colors ${arrastando ? "border-primary bg-primary/5 text-primary" : "text-muted-foreground hover:bg-muted/40"}`}
        >
          {subindoVarios
            ? <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Anexando e identificando…</span>
            : "Arraste todos os documentos aqui de uma vez — o sistema identifica cada um (DANFE, etiquetas, folha de envio, preparação…)"}
        </div>
        {docsQ.data && docsQ.data.length > 0 ? (
          <div className="divide-y">
            {docsQ.data.map((d) => (
              <div key={d.id} className="flex items-center gap-2 py-1.5 text-sm">
                <select value={d.tipo} onChange={(e) => void atualizarTipoDoc(d.id, e.target.value)}
                  title="Tipo detectado — corrija aqui se errou"
                  className="h-6 rounded border bg-card px-1 text-[10px] shrink-0 max-w-[150px]">
                  {DOC_TIPOS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  {!DOC_TIPO_LABEL[d.tipo] && <option value={d.tipo}>{d.tipo}</option>}
                </select>
                <span className="truncate flex-1">{d.nome ?? "documento"}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">{d.tamanho ? `${Math.round(d.tamanho / 1024)} KB` : ""}</span>
                {(d.mime ?? "").includes("pdf") && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs gap-1"
                    disabled={imprimindoDoc !== null}
                    title="Imprimir este PDF direto na impressora selecionada"
                    onClick={() => void imprimirDoc(d)}>
                    {imprimindoDoc === d.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Printer className="h-3 w-3" />}
                    Imprimir
                  </Button>
                )}
                <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void abrirDoc(d)}>Abrir</Button>
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => void excluirDoc(d)}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nenhum documento. Anexe a DANFE, a folha de envio, as etiquetas...</p>
        )}
      </Card>

      <Card className="p-4 space-y-2 sticky top-2 z-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm">
            <span className="text-muted-foreground">Separado: </span>
            <span className="font-semibold tabular-nums">{formatNumber(sep)} / {formatNumber(plan)} un</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={zplRef}
              type="file"
              accept=".txt,.zpl,text/plain"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.currentTarget.value = "";
                if (f) void anexarEtiquetas(f);
              }}
            />
            {/* Seletor SEMPRE visível: vale para etiquetas ZPL, PDFs e etiqueta por SKU
                (antes só aparecia com ZPL anexado e o Full imprimia "às cegas" na
                impressora escolhida na Separação — mesmo localStorage). */}
            <Select value={printerId ? String(printerId) : undefined} onValueChange={(v) => setPrinterId(Number(v))}>
                  <SelectTrigger className="h-9 w-[240px] text-xs">
                    <SelectValue placeholder="Impressora" />
                  </SelectTrigger>
                  <SelectContent>
                    {impressoras.map((p) => (
                      <SelectItem key={p.printer_id} value={String(p.printer_id)}>
                        <span className="flex items-center gap-1.5">
                          {p.configurada && <span className="text-emerald-600">★</span>}
                          <span>{p.nome} — {p.computador}</span>
                          <span className={p.estado === "online" ? "text-emerald-600" : "text-amber-600"}>({p.estado})</span>
                          <span className="font-mono text-[10px] text-muted-foreground">ID {p.printer_id}</span>
                        </span>
                      </SelectItem>
                    ))}
                    {impressoras.length === 0 && (
                      <SelectItem value="_" disabled>Nenhuma Zebra</SelectItem>
                    )}
                  </SelectContent>
                </Select>
            {temEtiquetas ? (
              <>
                <Button variant="outline" size="sm" className="gap-2 h-9" onClick={() => void imprimirEtiquetas()} disabled={imprimindo}>
                  {imprimindo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
                  Imprimir etiquetas ({contarCopiasZpl(envio?.etiquetas_zpl)})
                </Button>
              </>
            ) : (
              <Button variant="outline" size="sm" className="gap-2 h-9" onClick={() => zplRef.current?.click()}>
                <Printer className="h-4 w-4" /> Subir etiquetas (ZPL)
              </Button>
            )}
            <input
              ref={etiqPdfRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void subirDoc(f, "etiqueta_produto"); }}
            />
            <Button variant="outline" size="sm" className="gap-2 h-9" disabled={subindoDoc} onClick={() => etiqPdfRef.current?.click()}
              title="Amazon só deixa baixar a etiqueta de produtos em PDF. Suba aqui; imprima abrindo o PDF (Ctrl+P).">
              {subindoDoc ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              Etiqueta de produtos (PDF)
            </Button>
            <Button
              size="sm"
              className="gap-2 h-9"
              variant={tudoSeparado ? "default" : "outline"}
              disabled={enviando || envio?.status === "enviado"}
              onClick={() => void marcarEnviado()}
            >
              {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              {envio?.status === "enviado" ? "Enviado" : "Marcar enviado"}
            </Button>
            {sep > 0 && (
              <Button
                size="sm"
                variant={envio?.estoque_lancado_em ? "outline" : "default"}
                className="gap-2 h-9"
                disabled={lancandoEstoque}
                onClick={() => void lancarEstoque()}
                title={
                  envio?.estoque_lancado_em
                    ? `Estoque lançado em ${format(parseISO(envio.estoque_lancado_em), "dd/MM/yyyy HH:mm")}`
                    : "Lança o EMBALADO no depósito Full do Tiny (transferência do Geral). Pode lançar parcial; relança só o que faltar."
                }
              >
                {lancandoEstoque ? <Loader2 className="h-4 w-4 animate-spin" /> : <Warehouse className="h-4 w-4" />}
                {envio?.estoque_lancado_em ? "Estoque lançado ✓" : "Lançar estoque no Tiny"}
              </Button>
            )}
          </div>
          {(() => {
            const etiqProd = (docsQ.data ?? []).filter((d) => d.tipo === "etiqueta_produto");
            if (etiqProd.length === 0) return null;
            return (
              <div className="mt-2 rounded-md border bg-muted/40 p-2 space-y-1">
                <div className="text-[11px] font-medium text-muted-foreground flex items-center gap-1.5"><FileText className="h-3.5 w-3.5" /> Etiquetas de produtos (PDF)</div>
                {etiqProd.map((d) => (
                  <div key={d.id} className="flex items-center gap-2 text-sm">
                    <span className="truncate flex-1">{d.nome ?? "etiqueta.pdf"}</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">{d.tamanho ? `${Math.round(d.tamanho / 1024)} KB` : ""}</span>
                    <Button variant="outline" size="sm" className="h-7 text-xs gap-1" disabled={imprimindoDoc !== null} onClick={() => void imprimirDoc(d)}>{imprimindoDoc === d.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />} Imprimir</Button>
                    <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void abrirDoc(d)}>Abrir</Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => void excluirDoc(d)}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
        <Barra valor={sep} total={plan} />
      </Card>

      <Card className="p-3 flex flex-wrap items-end gap-2">
        <div className="text-sm font-medium mr-1 self-center">Adicionar item</div>
        <div className="flex flex-col gap-1">
          <label className="text-[11px] text-muted-foreground">SKU</label>
          <Input
            value={novoSku}
            onChange={(e) => setNovoSku(e.target.value)}
            placeholder="ex.: 15984"
            className="h-9 w-40"
            onKeyDown={(e) => { if (e.key === "Enter") void addItemManual(); }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[11px] text-muted-foreground">Qtd</label>
          <Input
            value={novoQtd}
            onChange={(e) => setNovoQtd(e.target.value.replace(/[^\d]/g, ""))}
            inputMode="numeric"
            placeholder="0"
            className="h-9 w-24 text-center tabular-nums"
            onKeyDown={(e) => { if (e.key === "Enter") void addItemManual(); }}
          />
        </div>
        <Button size="sm" className="h-9 gap-1.5" disabled={addingItem} onClick={() => void addItemManual()}>
          {addingItem ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Adicionar
        </Button>
        <span className="text-[11px] text-muted-foreground self-center">
          A quantidade entra como embalada (é o que vira estoque no lançamento).
        </span>
      </Card>

      {itensQ.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {itens.map((it) => (
            <CardItemPacking
              key={it.id}
              it={it}
              url={it.sku ? fotos?.[it.sku] : undefined}
              onSet={(novo) => void setSeparada(it, novo)}
              onTrocarSku={(novo) => void trocarSku(it, novo)}
              temEtiqueta={!!it.sku && zplPorSku.has(it.sku)}
              imprimindo={imprimindoSku === it.sku}
              onImprimir={(qty) => void imprimirSku(it.sku, qty)}
            />
          ))}
        </div>
      )}
    </div>
  );

  if (!envio) {
    return envioQ.isError ? antigo : <Skeleton className="h-64 w-full" />;
  }
  const amazonFba = envio.marketplace === "amazon" && /^FBA[0-9A-Z]{6,}$/.test(envio.numero ?? "");
  const docVolumePdf = (docsQ.data ?? []).find((d) => d.tipo === "etiquetas" && (d.mime ?? "").includes("pdf"));
  return (
    <ProtecaoPacking antigo={antigo}>
      <PackingNovo
        envio={envio}
        itens={itens}
        carregandoItens={itensQ.isLoading}
        fotos={fotos ?? {}}
        semCadastro={cadastroQ.data ?? new Set<string>()}
        impressoras={impressoras}
        printerId={printerId}
        onPrinter={setPrinterId}
        onSet={(it, n) => void setSeparada(it as EnvioItem, n)}
        onTrocarSku={(it, sku) => void trocarSku(it as EnvioItem, sku)}
        nEtiquetasVolume={temEtiquetas ? contarCopiasZpl(envio.etiquetas_zpl) : 0}
        temEtiquetaVolume={temEtiquetas || !!docVolumePdf}
        imprimindoVolume={imprimindo || (!!docVolumePdf && imprimindoDoc === docVolumePdf.id)}
        onImprimirVolume={() => (temEtiquetas ? imprimirEtiquetas() : docVolumePdf ? imprimirDoc(docVolumePdf) : Promise.resolve(false))}
        onSubirZpl={(f) => void anexarEtiquetas(f)}
        temEtiquetaSku={(sku) => !!sku && zplPorSku.has(sku)}
        imprimindoSku={imprimindoSku}
        onImprimirSku={(sku, n) => void imprimirSku(sku, n, true)}
        docs={docsQ.data ?? []}
        carregandoDocs={docsQ.isLoading}
        erroDocs={docsQ.isError}
        onTentarDocs={() => void docsQ.refetch()}
        subindoDocs={subindoDoc || subindoVarios}
        onSubirDocs={(fs) => void subirVarios(fs)}
        tiposDoc={DOC_TIPOS}
        onTipoDoc={(id, tipo) => void atualizarTipoDoc(id, tipo)}
        imprimindoDoc={imprimindoDoc}
        onImprimirDoc={(d) => void imprimirDoc(d as EnvioDoc)}
        onAbrirDoc={(d) => void abrirDoc(d as EnvioDoc)}
        onExcluirDoc={(d) => void excluirDoc(d as EnvioDoc, true)}
        extraDocs={envio.marketplace === "mercadolivre" && envio.numero ? <NotaRemessaML envioId={envioId} onAnexado={() => void docsQ.refetch()} /> : null}
        obs={obs}
        onObs={setObs}
        onSalvarObs={() => { if ((envio.observacao ?? "") !== obs) void salvarMeta({ observacao: obs || null }); }}
        dataAg={dataAg}
        onDataAg={setDataAg}
        onSalvarDataAg={() => { if ((envio.data_envio_agendada ?? "") !== dataAg) void salvarMeta({ data_envio_agendada: dataAg || null }); }}
        onEtapa={(status) => void salvarMeta({ status })}
        enviando={enviando}
        onMarcarEnviado={() => void marcarEnviado(true)}
        lancando={lancandoEstoque}
        onLancar={() => void lancarEstoque()}
        atualizandoPdf={atualizandoPdf}
        onAtualizarPdf={(f) => void atualizarPorPdf(f)}
        novoSku={novoSku}
        onNovoSku={setNovoSku}
        novoQtd={novoQtd}
        onNovoQtd={setNovoQtd}
        adicionando={addingItem}
        onAdicionar={() => void addItemManual()}
        onExcluirEnvio={() => void excluirEnvio()}
        extraTopo={amazonFba && envio.status !== "enviado" ? <EncaixotamentoAmazon numero={envio.numero!} /> : null}
        extraBaixo={amazonFba && envio.status === "enviado" ? <RecebimentoAmazon numero={envio.numero!} empresa={envio.empresa} /> : null}
      />
    </ProtecaoPacking>
  );
}

// Card de item no packing: contador com +/− E campo digitável (o operador pode
// bater a quantidade separada direto). Estado local do texto sincroniza com o
// valor persistido; commit no blur/Enter (clamp entre 0 e o planejado).
function CardItemPacking({
  it,
  url,
  onSet,
  onTrocarSku,
  temEtiqueta,
  imprimindo,
  onImprimir,
}: {
  it: EnvioItem;
  url?: string;
  onSet: (novo: number) => void;
  onTrocarSku: (novoSku: string) => void;
  temEtiqueta: boolean;
  imprimindo: boolean;
  onImprimir: (qty: number) => void;
}) {
  const [txt, setTxt] = useState(String(it.qtd_separada));
  useEffect(() => {
    setTxt(String(it.qtd_separada));
  }, [it.qtd_separada]);
  const [editSku, setEditSku] = useState(false);
  const [skuTxt, setSkuTxt] = useState(it.sku ?? "");
  useEffect(() => {
    setSkuTxt(it.sku ?? "");
  }, [it.sku]);
  const commitSku = () => {
    const v = skuTxt.trim();
    setEditSku(false);
    if (v && v !== (it.sku ?? "")) onTrocarSku(v);
    else setSkuTxt(it.sku ?? "");
  };
  const [qtdImp, setQtdImp] = useState(String(it.qtd_planejada));
  useEffect(() => {
    setQtdImp(String(it.qtd_planejada));
  }, [it.qtd_planejada]);

  const completo = it.qtd_planejada > 0 && it.qtd_separada >= it.qtd_planejada;
  const commit = () => {
    // Sem teto no planejado — o embalado pode exceder o previsto.
    const n = Math.max(0, parseInt(txt, 10) || 0);
    setTxt(String(n));
    if (n !== it.qtd_separada) onSet(n);
  };

  return (
    <Card className={cn("p-3 flex gap-3 transition-colors", completo && "border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/20")}>
      <div className="shrink-0">
        {url ? (
          <img
            src={url}
            alt={it.titulo ?? ""}
            loading="lazy"
            className="h-16 w-16 rounded object-cover bg-muted"
            onError={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = "hidden")}
          />
        ) : (
          <div className="h-16 w-16 rounded bg-muted flex items-center justify-center">
            <PackageIcon className="h-6 w-6 text-muted-foreground" />
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1 flex flex-col">
        <div className="text-sm font-medium leading-tight line-clamp-2">{it.titulo ?? "—"}</div>
        <div className="text-xs text-muted-foreground font-mono mt-0.5 flex items-center gap-1">
          {editSku ? (
            <>
              <Input
                value={skuTxt}
                onChange={(e) => setSkuTxt(e.target.value)}
                autoFocus
                onBlur={commitSku}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                  if (e.key === "Escape") { setSkuTxt(it.sku ?? ""); setEditSku(false); }
                }}
                className="h-6 w-24 font-mono text-xs px-1"
              />
              <Button variant="ghost" size="icon" className="h-6 w-6" onMouseDown={(e) => e.preventDefault()} onClick={commitSku} title="Confirmar SKU">
                <Check className="h-3.5 w-3.5" />
              </Button>
            </>
          ) : (
            <>
              <span>SKU {it.sku ?? "—"}</span>
              <button type="button" onClick={() => setEditSku(true)} className="opacity-50 hover:opacity-100" title="Corrigir SKU (ex.: veio errado da Amazon)">
                <Pencil className="h-3 w-3" />
              </button>
            </>
          )}
        </div>
        <div className="mt-auto flex items-center gap-1.5 pt-2">
          <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => onSet(it.qtd_separada - 1)} disabled={it.qtd_separada <= 0}>
            <Minus className="h-4 w-4" />
          </Button>
          <div className="flex items-center gap-1 tabular-nums font-semibold">
            <Input
              value={txt}
              onChange={(e) => setTxt(e.target.value.replace(/[^\d]/g, ""))}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
              }}
              inputMode="numeric"
              className="h-8 w-14 text-center tabular-nums px-1"
            />
            <span className="text-muted-foreground font-normal">/ {it.qtd_planejada}</span>
          </div>
          <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => onSet(it.qtd_separada + 1)}>
            <Plus className="h-4 w-4" />
          </Button>
          {completo ? (
            <span className="ml-auto inline-flex items-center gap-1 text-xs text-emerald-600 font-medium">
              <Check className="h-4 w-4" /> OK
            </span>
          ) : (
            <Button variant="ghost" size="sm" className="ml-auto h-8 text-xs" onClick={() => onSet(it.qtd_planejada)}>
              completar
            </Button>
          )}
        </div>

        {/* Impressão de etiqueta deste produto, com quantidade escolhível */}
        <div className="flex items-center gap-1.5 pt-2 mt-1 border-t border-border/50">
          <span className="text-[11px] text-muted-foreground">Etiquetas:</span>
          <Input
            value={qtdImp}
            onChange={(e) => setQtdImp(e.target.value.replace(/[^\d]/g, ""))}
            inputMode="numeric"
            disabled={!temEtiqueta}
            className="h-7 w-14 text-center tabular-nums px-1"
          />
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            disabled={!temEtiqueta || imprimindo}
            title={temEtiqueta
              ? "Imprimir etiquetas deste produto"
              : "Sem ZPL deste SKU. Amazon (PDF): use o botão Imprimir do arquivo em Documentos"}
            onClick={() => onImprimir(Math.max(1, parseInt(qtdImp, 10) || 0))}
          >
            {imprimindo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
            Imprimir
          </Button>
        </div>
      </div>
    </Card>
  );
}
