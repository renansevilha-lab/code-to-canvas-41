import { SyncStatusFooter } from "@/components/SyncStatusFooter";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ExternalLink,
  Search,
  Package as PackageIcon,
  ChevronDown,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { format, parseISO, subDays } from "date-fns";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL, formatNumber, formatPercent } from "@/lib/format";
import { rangeToSPIso } from "@/lib/date";
import { usePerfil } from "@/hooks/usePerfil";
import { DashboardPeriodFilter } from "@/components/DashboardPeriodFilter";
import { EditorPrecoPromo } from "@/components/pedidos/EditorPrecoPromo";
import {
  periodoAnterior,
  resolveRange,
  rotuloComparacao,
  type PeriodPreset,
  type PeriodRange,
} from "@/lib/dashboard/period";


// ─────────────────────────────────────────────────────────────────────────────
// Tipos

type Cobertura = "completo" | "parcial" | "sem_dado";

interface PedidoIntegrado {
  order_sn: string;
  marketplace: string;
  
  shop_id: number | null;
  empresa: string | null;
  canal: string | null;
  data_pedido: string | null;
  data_pagamento_shopee: string | null;
  status_pedido: string | null;
  uf: string | null;
  cidade: string | null;
  venda_bruta: number | null;
  venda: number | null;
  taxa_comissao: number | null;
  taxa_servico: number | null;
  ajuste_acao_comercial: number | null;
  comissao_afiliados: number | null;
  comissao_total: number | null;
  custo_prod: number | null;
  imposto: number | null;
  custo_total: number | null;
  recebido_estimado: number | null;
  margem: number | null;
  mc_pct: number | null;
  qtd_itens: number | null;
  itens_sem_cmv: number | null;
  cobertura_cmv: Cobertura | null;
  skus: string | null;
  primeiro_produto_nome: string | null;
  primeiro_produto_foto: string | null;
  primeira_marca: string | null;
  primeira_categoria: string | null;
  /** modo de envio: Shopee = opção de envio (Entrega Rápida, Shopee Xpress, Full…);
   *  ML = Full / Flex / Agência / Coleta (de logistica_tipo) */
  modo_envio: string | null;
}

interface KpiDiaRow {
  dia: string | null;
  canal: string | null;
  empresa: string | null;
  marketplace: string | null;
  pedidos: number | null;
  venda: number | null;
  comissao_total: number | null;
  custo_prod: number | null;
  imposto: number | null;
  custo_total: number | null;
  recebido_estimado: number | null;
  margem: number | null;
  itens: number | null;
  itens_sem_cmv: number | null;
}

// Colunas retornadas na listagem — apenas o que a tabela + drawer usam.
const LIST_COLUMNS =
  "order_sn,marketplace,empresa,canal,data_pedido,status_pedido,uf,cidade,venda,custo_prod,comissao_total,taxa_comissao,taxa_servico,ajuste_acao_comercial,comissao_afiliados,recebido_estimado,imposto,margem,mc_pct,qtd_itens,cobertura_cmv,skus,itens_sem_cmv,primeiro_produto_nome,primeiro_produto_foto,modo_envio";

// ─────────────────────────────────────────────────────────────────────────────
// Colunas da tabela — o operador escolhe o que ver (menu "Colunas"); a escolha
// fica no localStorage. "produto" e "status" são fixas.

type ColunaId =
  | "pedido" | "data" | "empresa" | "canal" | "modo" | "uf" | "itens"
  | "receita" | "cmv" | "comissao" | "imposto" | "recebido" | "margem" | "mc";

const COLUNAS: Array<{ id: ColunaId; label: string; padrao: boolean }> = [
  { id: "pedido", label: "Nº do pedido", padrao: true },
  { id: "data", label: "Data", padrao: true },
  { id: "empresa", label: "Empresa", padrao: true },
  { id: "canal", label: "Canal", padrao: true },
  { id: "modo", label: "Modo de envio", padrao: true },
  { id: "uf", label: "UF", padrao: false },
  { id: "itens", label: "Itens", padrao: false },
  { id: "receita", label: "Receita", padrao: true },
  { id: "cmv", label: "CMV", padrao: true },
  { id: "comissao", label: "Comissões + frete", padrao: false },
  { id: "imposto", label: "Imposto", padrao: false },
  { id: "recebido", label: "Recebido (escrow)", padrao: false },
  { id: "margem", label: "Margem", padrao: true },
  { id: "mc", label: "MC%", padrao: true },
];
const COLUNAS_PADRAO: ColunaId[] = COLUNAS.filter((c) => c.padrao).map((c) => c.id);
const STORAGE_COLUNAS = "pedidos-integrados.colunas";

function lerColunasSalvas(): ColunaId[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_COLUNAS);
    if (!raw) return COLUNAS_PADRAO;
    const ids = new Set(COLUNAS.map((c) => c.id as string));
    const lidas = (JSON.parse(raw) as string[]).filter((x) => ids.has(x)) as ColunaId[];
    return lidas.length ? lidas : COLUNAS_PADRAO;
  } catch {
    return COLUNAS_PADRAO;
  }
}

// A Shopee trocou "Shopee Xpress" por "Shopee Express" em 07/12/2026: e o mesmo envio, e os pedidos
// de antes ficaram com o nome antigo. Quem filtra por um leva o outro junto.
function modosComNomeAntigo(modos: string[]): string[] {
  const tem = modos.includes("Shopee Express") || modos.includes("Shopee Xpress");
  return tem ? Array.from(new Set([...modos, "Shopee Express", "Shopee Xpress"])) : modos;
}

// Modos de envio conhecidos, por marketplace (o filtro também aceita o que
// vier na URL). Shopee: `shipping_carrier` cru; ML: rótulo de logistica_tipo.
const MODO_OPTIONS: Array<{ value: string; marketplace: "shopee" | "mercadolivre" }> = [
  { value: "Entrega Rápida", marketplace: "shopee" },
  { value: "Shopee Express", marketplace: "shopee" },
  { value: "Full", marketplace: "shopee" },
  { value: "Retirada pelo Comprador", marketplace: "shopee" },
  { value: "Turbo", marketplace: "shopee" },
  { value: "Flex", marketplace: "mercadolivre" },
  { value: "Agência", marketplace: "mercadolivre" },
  { value: "Coleta", marketplace: "mercadolivre" },
];



// ─────────────────────────────────────────────────────────────────────────────
// Route

const VALID_PRESETS: PeriodPreset[] = ["today", "yesterday", "last7", "last30", "mtd", "prev_month", "last90", "custom"];

type SearchParams = {
  period: PeriodPreset;
  from?: string;
  to?: string;
  pagina: number;
  empresas: string[];
  canais: string[];
  statuses: string[];
  modos: string[];
  cobertura: CoberturaFilter;
  q: string;
  sort: SortKey;
  dir: "asc" | "desc";
};

function stringArraySearch(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function intSearch(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.floor(parsed)) : fallback;
}

export const Route = createFileRoute("/pedidos-integrados")({
  validateSearch: (s: Record<string, unknown>): SearchParams => ({
    period: VALID_PRESETS.includes(s.period as PeriodPreset)
      ? (s.period as PeriodPreset)
      : "last30",
    from: typeof s.from === "string" ? s.from : undefined,
    to: typeof s.to === "string" ? s.to : undefined,
    pagina: intSearch(s.pagina ?? s.page, 1),
    empresas: stringArraySearch(s.empresas),
    canais: stringArraySearch(s.canais),
    statuses: stringArraySearch(s.statuses).length ? stringArraySearch(s.statuses) : [...DEFAULT_STATUSES],
    modos: stringArraySearch(s.modos),
    cobertura: ["todos", "completo", "incompletos"].includes(s.cobertura as string)
      ? (s.cobertura as CoberturaFilter)
      : "todos",
    q: typeof s.q === "string" ? s.q : "",
    sort: ["data_pedido", "venda", "custo_prod", "comissao_total", "imposto", "margem", "mc_pct"].includes(s.sort as string)
      ? (s.sort as SortKey)
      : "data_pedido",
    dir: s.dir === "asc" ? "asc" : "desc",
  }),
  component: PedidosIntegradosPage,
});

// ─────────────────────────────────────────────────────────────────────────────
// Constantes

const STATUS_OPTIONS: { value: string; label: string; marketplace: "shopee" | "mercadolivre" }[] = [
  { value: "PROCESSED", label: "Processando (Shopee)", marketplace: "shopee" },
  { value: "READY_TO_SHIP", label: "Pronto para envio (Shopee)", marketplace: "shopee" },
  { value: "SHIPPED", label: "Enviado (Shopee)", marketplace: "shopee" },
  { value: "TO_CONFIRM_RECEIVE", label: "Aguardando confirmação (Shopee)", marketplace: "shopee" },
  { value: "COMPLETED", label: "Concluído (Shopee)", marketplace: "shopee" },
  { value: "PAID", label: "Pago (ML)", marketplace: "mercadolivre" },
  { value: "PARTIALLY_REFUNDED", label: "Devolução parcial (ML)", marketplace: "mercadolivre" },
];

const DEFAULT_STATUSES = STATUS_OPTIONS.map((s) => s.value);

const STATUS_COLORS: Record<string, string> = {
  PROCESSED: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  SHIPPED: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30",
  READY_TO_SHIP: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30",
  TO_CONFIRM_RECEIVE: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
  COMPLETED: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  PAID: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  PARTIALLY_REFUNDED: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  UNPAID: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  CANCELLED: "bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30",
};

const STATUS_LABELS: Record<string, string> = Object.fromEntries(
  STATUS_OPTIONS.map((s) => [s.value, s.label]),
);

const EMPRESAS_FALLBACK: string[] = ["ACZ Pet", "SVL Store"];

const MARKETPLACE_COLORS: Record<string, string> = {
  shopee: "#EE4D2D",
  mercadolivre: "#FFE600",
  amazon: "#2E9E8F",
  tiktok: "#FE2C55",
};

function marketplaceFromCanal(canal: string | null | undefined): "shopee" | "mercadolivre" | null {
  if (!canal) return null;
  const c = canal.toLowerCase();
  if (c.includes("shopee")) return "shopee";
  if (c.includes("mercado livre") || c.includes("mercadolivre")) return "mercadolivre";
  return null;
}

function colorForCanal(canal: string | null | undefined, mk?: string | null): string | null {
  const m =
    marketplaceFromCanal(canal) ??
    mk?.toLowerCase() ??
    (canal?.toLowerCase().includes("amazon") ? "amazon" : undefined);
  return m ? MARKETPLACE_COLORS[m] ?? null : null;
}

type CoberturaFilter = "todos" | "completo" | "incompletos";
type SortKey =
  | "data_pedido"
  | "venda"
  | "custo_prod"
  | "comissao_total"
  | "imposto"
  | "margem"
  | "mc_pct";

const PAGE_SIZE = 50;

// ─────────────────────────────────────────────────────────────────────────────
// Page

function PedidosIntegradosPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });

  const page = search.pagina as number;
  const empresas = search.empresas as string[];
  const canais = search.canais as string[];
  const statuses = search.statuses as string[];
  const modos = search.modos as string[];
  const cobertura = search.cobertura as CoberturaFilter;
  const searchText = search.q as string;
  const sortKey = search.sort as SortKey;
  const sortDir = search.dir as "asc" | "desc";

  const range = useMemo<PeriodRange>(
    () => resolveRange(search.period, search.from, search.to),
    [search.period, search.from, search.to],
  );

  const [canaisOptions, setCanaisOptions] = useState<string[]>([]);
  const [empresasOptions, setEmpresasOptions] = useState<string[]>(EMPRESAS_FALLBACK);
  const [searchDraft, setSearchDraft] = useState(searchText);

  const queryClient = useQueryClient();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [colunas, setColunas] = useState<ColunaId[]>(() =>
    typeof window === "undefined" ? COLUNAS_PADRAO : lerColunasSalvas(),
  );
  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_COLUNAS, JSON.stringify(colunas)); } catch { /* noop */ }
  }, [colunas]);
  const visiveis = useMemo(() => new Set<ColunaId>(colunas), [colunas]);
  // 1 (chevron) + produto + colunas escolhidas + status
  const nCols = 3 + visiveis.size;

  const updateSearch = (next: Partial<SearchParams>) => {
    navigate({ search: { ...search, ...next }, replace: true });
  };

  useEffect(() => {
    setSearchDraft(searchText);
  }, [searchText]);

  // debounce da busca antes de gravar na URL e disparar a query
  useEffect(() => {
    const next = searchDraft.trim().toLowerCase();
    if (next === searchText) return;
    const t = setTimeout(() => {
      updateSearch({ q: next, pagina: 1 });
    }, 250);
    return () => clearTimeout(t);
  }, [searchDraft, searchText]);

  // Datas ISO do período atual e do período anterior (mês a mês quando o período é
  // um mês — regra única em periodoAnterior, src/lib/dashboard/period.ts)
  const { fromIso, toIso, prevFrom, prevTo } = useMemo(() => {
    const iso = rangeToSPIso(range.from, range.to);
    const ant = periodoAnterior(search.period, range.from, range.to);
    return { fromIso: iso.fromIso, toIso: iso.toIso, prevFrom: ant.from, prevTo: ant.to };
  }, [range.from, range.to, search.period]);
  const comparado = rotuloComparacao({ from: prevFrom, to: prevTo });

  const empresasKey = useMemo(() => [...empresas].sort().join("|"), [empresas]);
  const canaisKey = useMemo(() => [...canais].sort().join("|"), [canais]);
  const statusesKey = useMemo(() => [...statuses].sort().join("|"), [statuses]);

  // ─── KPI agregado no banco (view_kpi_pedidos_dia) — período atual ───────
  const kpiQuery = useQuery({
    queryKey: ["pi-kpi-dia", range.from, range.to, empresasKey, canaisKey],
    queryFn: async (): Promise<KpiDiaRow[]> => {
      let q = supabaseExternal
        .from("view_kpi_pedidos_dia")
        .select(
          "dia,canal,empresa,marketplace,pedidos,venda,comissao_total,custo_prod,imposto,custo_total,recebido_estimado,margem,itens,itens_sem_cmv",
        )
        .gte("dia", range.from)
        .lte("dia", range.to);
      if (empresas.length) q = q.in("empresa", empresas);
      if (canais.length) q = q.in("canal", canais);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as KpiDiaRow[];
    },
  });

  // Contagem de pedidos por canal para as abas da tabela (só filtro de empresa: o canal é o que a aba escolhe).
  const abasCanalQuery = useQuery({
    queryKey: ["pi-abas-canal", range.from, range.to, empresasKey],
    queryFn: async () => {
      let q = supabaseExternal
        .from("view_kpi_pedidos_dia")
        .select("canal,pedidos")
        .gte("dia", range.from)
        .lte("dia", range.to);
      if (empresas.length) q = q.in("empresa", empresas);
      const { data, error } = await q;
      if (error) throw error;
      const soma = new Map<string, number>();
      for (const r of (data ?? []) as Array<{ canal: string | null; pedidos: number | null }>) {
        if (!r.canal) continue;
        soma.set(r.canal, (soma.get(r.canal) ?? 0) + Number(r.pedidos ?? 0));
      }
      const lista = [...soma.entries()].map(([canal, pedidos]) => ({ canal, pedidos })).sort((a, b) => b.pedidos - a.pedidos);
      return { canais: lista, total: lista.reduce((s, x) => s + x.pedidos, 0) };
    },
  });
  const abasCanal = abasCanalQuery.data ?? null;

  const prevKpiQuery = useQuery({
    queryKey: ["pi-kpi-dia-prev", prevFrom, prevTo, empresasKey, canaisKey],
    queryFn: async (): Promise<KpiDiaRow[]> => {
      let q = supabaseExternal
        .from("view_kpi_pedidos_dia")
        .select("pedidos,venda,custo_total,margem")
        .gte("dia", prevFrom)
        .lte("dia", prevTo);
      if (empresas.length) q = q.in("empresa", empresas);
      if (canais.length) q = q.in("canal", canais);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as KpiDiaRow[];
    },
  });

  // ─── Options de filtro (canais/empresas) — vem do próprio kpi_dia ─────
  useQuery({
    queryKey: ["pi-filter-options"],
    staleTime: 30 * 60 * 1000,
    queryFn: async () => {
      const { data } = await supabaseExternal
        .from("view_kpi_pedidos_dia")
        .select("canal,empresa")
        .limit(2000);
      if (data) {
        const cset = new Set<string>();
        const eset = new Set<string>();
        for (const r of data as { canal: string | null; empresa: string | null }[]) {
          if (r.canal) cset.add(r.canal);
          if (r.empresa) eset.add(r.empresa);
        }
        const cs = [...cset].sort((a, b) => a.localeCompare(b, "pt-BR"));
        const es = [...eset].sort((a, b) => a.localeCompare(b, "pt-BR"));
        if (cs.length) setCanaisOptions(cs);
        if (es.length) setEmpresasOptions(es);
      }
      return true;
    },
  });

  // ─── Lista paginada (view_margem_pedido_v2) — apenas página atual ─────
  const listQuery = useQuery({
    queryKey: [
      "pi-list",
      fromIso,
      toIso,
      page,
      sortKey,
      sortDir,
      empresasKey,
      canaisKey,
      statusesKey,
      modos.join("|"),
      cobertura,
      searchText,
    ],
    queryFn: async () => {
      const start = (page - 1) * PAGE_SIZE;
      const end = start + PAGE_SIZE - 1;
      let q = supabaseExternal
        .from("view_margem_pedido_v2")
        .select(LIST_COLUMNS, { count: "exact" })
        .gte("data_pedido", fromIso)
        .lte("data_pedido", toIso);
      if (empresas.length) q = q.in("empresa", empresas);
      if (canais.length) q = q.in("canal", canais);
      if (statuses.length && statuses.length !== DEFAULT_STATUSES.length) {
        q = q.in("status_pedido", statuses);
      }
      if (modos.length) q = q.in("modo_envio", modosComNomeAntigo(modos));
      if (cobertura === "completo") q = q.eq("cobertura_cmv", "completo");
      else if (cobertura === "incompletos") q = q.neq("cobertura_cmv", "completo");
      if (searchText) {
        const esc = searchText.replace(/[,%()]/g, " ").trim();
        if (esc) q = q.or(`order_sn.ilike.%${esc}%,primeiro_produto_nome.ilike.%${esc}%`);
      }
      q = q.order(sortKey, { ascending: sortDir === "asc" }).range(start, end);
      const { data, error, count } = await q;
      if (error) throw error;
      return { rows: (data ?? []) as unknown as PedidoIntegrado[], count: count ?? 0 };
    },
  });

  const loading = kpiQuery.isLoading || listQuery.isLoading;
  const error =
    (kpiQuery.error as Error | null)?.message ??
    (listQuery.error as Error | null)?.message ??
    null;

  // Derived selected marketplaces (para o filtro de status)
  const selectedMarketplaces = useMemo(() => {
    const set = new Set<string>();
    const src = canais.length ? canais : canaisOptions;
    for (const c of src) {
      const m = marketplaceFromCanal(c);
      if (m) set.add(m);
    }
    return [...set];
  }, [canais, canaisOptions]);

  const kpis = useMemo(() => aggregateKpiDia(kpiQuery.data ?? []), [kpiQuery.data]);
  const prevKpis = useMemo(
    () => aggregateKpiDia(prevKpiQuery.data ?? []),
    [prevKpiQuery.data],
  );

  const paged = listQuery.data?.rows ?? [];
  const totalRows = listQuery.data?.count ?? 0;
  const variacoes = useVariacoes(paged);
  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));

  // chart data (agregado no banco)
  const dailySeries = useMemo(() => buildDailyFromKpi(kpiQuery.data ?? []), [kpiQuery.data]);
  const marketplaceShare = useMemo(
    () => buildMarketplaceShareFromKpi(kpiQuery.data ?? []),
    [kpiQuery.data],
  );
  const empresaResumo = useMemo(
    () => buildEmpresaResumoFromKpi(kpiQuery.data ?? []),
    [kpiQuery.data],
  );

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ["pi-kpi-dia"] });
    queryClient.invalidateQueries({ queryKey: ["pi-kpi-dia-prev"] });
    queryClient.invalidateQueries({ queryKey: ["pi-list"] });
  };


  const updatePeriod = (next: PeriodRange) => {
    updateSearch({ period: next.preset, from: next.from, to: next.to, pagina: 1 });
  };

  const updateEmpresas = (next: string[]) => {
    updateSearch({ empresas: next, pagina: 1 });
  };

  const updateCanais = (next: string[]) => {
    updateSearch({ canais: next, pagina: 1 });
  };

  const updateModos = (next: string[]) => {
    updateSearch({ modos: next, pagina: 1 });
  };

  const updateStatuses = (next: string[]) => {
    updateSearch({ statuses: next, pagina: 1 });
  };

  const updateCobertura = (next: CoberturaFilter) => {
    updateSearch({ cobertura: next, pagina: 1 });
  };

  const goToPage = (next: number) => {
    updateSearch({ pagina: Math.max(1, Math.min(totalPages, next)) });
  };

  const toggleSort = (key: SortKey) => {
    const nextDir = sortKey === key && sortDir === "desc" ? "asc" : "desc";
    updateSearch({ sort: key, dir: nextDir });
  };

  return (
    <TooltipProvider delayDuration={200}>
      <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
        {/* Visual "Gestão Ottz" (28/nov/2026): trilha + título + ações, busca grande, filtros em pílula,
            abas por canal com a contagem de pedidos, números em faixa, tabela densa direto no fundo. */}
        {/* trilha e título já estão no topo do app (Pedidos & Operação / Pedidos Integrados): aqui só o estado e a ação */}
        <div className="flex flex-wrap items-center justify-end gap-2 -mb-2">
          <SyncStatusFooter area="pedidos_integrados" />
          <button type="button" className="gz-btn gz-btn--text" onClick={refreshAll} disabled={loading}>
            <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
            atualizar
          </button>
        </div>

        {/* Busca + filtros (fixos ao rolar) */}
        <div className="sticky top-0 z-10 -mx-4 md:-mx-10 px-4 md:px-10 py-2" style={{ background: "var(--pm-bg)" }}>
          <div className="gz-filtros flex flex-wrap items-center gap-2">
            <label className="gz-search">
              <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
              <input
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                placeholder="Pesquise por pedido ou produto"
                aria-label="Pesquisar pedidos"
              />
            </label>
            <DashboardPeriodFilter value={range} onChange={updatePeriod} />

            <EmpresaFilter value={empresas} options={empresasOptions} onChange={updateEmpresas} />
            <CanalFilter value={canais} options={canaisOptions} onChange={updateCanais} />
            <StatusFilter value={statuses} onChange={updateStatuses} marketplaces={selectedMarketplaces} />
            <ModoFilter value={modos} onChange={updateModos} marketplaces={selectedMarketplaces} />
            <CoberturaSegment value={cobertura} onChange={updateCobertura} />
            <ColunasMenu value={colunas} onChange={setColunas} />
            {(empresas.length > 0 || canais.length > 0 || modos.length > 0) && (
              <button
                type="button"
                className="gz-chip gz-chip--ghost"
                onClick={() => {
                  updateSearch({ empresas: [], canais: [], modos: [], pagina: 1 });
                }}
              >
                <span aria-hidden="true">⊖</span> limpar filtros
              </button>
            )}
          </div>


          {(empresas.length > 0 || canais.length > 0 || modos.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              {empresas.map((e) => (
                <Badge key={`e-${e}`} variant="secondary" className="gap-1 pl-2 pr-1 py-0.5 text-[11px]">
                  <span className="text-muted-foreground">Empresa:</span>
                  <span className="font-medium">{e}</span>
                  <button
                    onClick={() => updateEmpresas(empresas.filter((x) => x !== e))}
                    className="ml-0.5 rounded-sm hover:bg-muted-foreground/20 px-1"
                    aria-label={`Remover ${e}`}
                  >
                    ×
                  </button>
                </Badge>
              ))}
              {canais.map((c) => (
                <Badge key={`c-${c}`} variant="secondary" className="gap-1 pl-2 pr-1 py-0.5 text-[11px]">
                  <MarketplaceDot canal={c} size={8} />
                  <span className="font-medium">{c}</span>
                  <button
                    onClick={() => updateCanais(canais.filter((x) => x !== c))}
                    className="ml-0.5 rounded-sm hover:bg-muted-foreground/20 px-1"
                    aria-label={`Remover ${c}`}
                  >
                    ×
                  </button>
                </Badge>
              ))}
              {modos.map((m) => (
                <Badge key={`m-${m}`} variant="secondary" className="gap-1 pl-2 pr-1 py-0.5 text-[11px]">
                  <span className="text-muted-foreground">Envio:</span>
                  <span className="font-medium">{m}</span>
                  <button
                    onClick={() => updateModos(modos.filter((x) => x !== m))}
                    className="ml-0.5 rounded-sm hover:bg-muted-foreground/20 px-1"
                    aria-label={`Remover ${m}`}
                  >
                    ×
                  </button>
                </Badge>
              ))}
            </div>
          )}
        </div>

        {error && (
          <Card className="p-4 border-red-500/40 bg-red-500/5 text-sm text-red-600 dark:text-red-300">
            Erro ao carregar pedidos: {error}
          </Card>
        )}

        {/* KPIs — comparação mês a mês quando o período é um mês (periodoAnterior) */}
        <section className="gz-kpis">
          <KpiCard
            label="Receita Total"
            value={formatBRL(kpis.receita)}
            comparado={comparado}
            delta={pctDelta(kpis.receita, prevKpis.receita)}
            loading={loading}
          />
          <KpiCard
            label="Custo Total"
            value={formatBRL(kpis.custo)}
            comparado={comparado}
            delta={pctDelta(kpis.custo, prevKpis.custo)}
            invertColor
            loading={loading}
          />
          <KpiCard
            label="Margem Total"
            value={formatBRL(kpis.margem)}
            valueClassName={
              kpis.margem >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-red-600 dark:text-red-400"
            }
            comparado={comparado}
            delta={pctDelta(kpis.margem, prevKpis.margem)}
            loading={loading}
          />
          <KpiCard
            label="MC% Média"
            value={formatPercent((kpis.mcPct ?? 0) * 100, 1)}
            comparado={comparado}
            delta={pctDelta(kpis.mcPct, prevKpis.mcPct)}
            loading={loading}
          />
          <KpiCard
            label="Pedidos"
            value={formatNumber(kpis.qtd)}
            comparado={comparado}
            delta={pctDelta(kpis.qtd, prevKpis.qtd)}
            loading={loading}
          />
          <KpiCard
            label="Cobertura CMV"
            value={formatPercent(kpis.cobertura * 100, 0)}
            badge={
              kpis.cobertura > 0.8
                ? { label: "ótima", tone: "ok" }
                : kpis.cobertura > 0.5
                  ? { label: "parcial", tone: "warn" }
                  : { label: "baixa", tone: "bad" }
            }
            loading={loading}
          />
        </section>

        <EmpresaSubResumo groups={empresaResumo} loading={loading} />


        {/* Charts */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-5 border-t border-border">
          <div className="gz-secao">
            <h2 className="gz-h2">Margem ao longo do tempo</h2>
            <p className="gz-nota" style={{ margin: 0 }}>
              Receita (barra) × Margem (linha) por dia
            </p>
            <div className="h-64">
              {loading ? (
                <Skeleton className="h-full w-full" />
              ) : dailySeries.length === 0 ? (
                <EmptyChart />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={dailySeries}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => formatBRL(v, { compact: true })} />
                    <RTooltip
                      contentStyle={{ fontSize: 12 }}
                      formatter={(v: unknown) => formatBRL(Number(v) || 0)}
                    />
                    <Bar dataKey="receita" fill="var(--color-primary)" opacity={0.6} name="Receita" />
                    <Line
                      type="monotone"
                      dataKey="margem"
                      stroke="var(--color-success)"
                      strokeWidth={2}
                      dot={false}
                      name="Margem"
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          <div className="gz-secao">
            <h2 className="gz-h2">Distribuição por marketplace</h2>
            <p className="gz-nota" style={{ margin: 0 }}>Receita por canal</p>
            <div className="h-64">
              {loading ? (
                <Skeleton className="h-full w-full" />
              ) : marketplaceShare.length === 0 ? (
                <EmptyChart />
              ) : (
                <div className="h-full flex flex-col">
                  <div className="flex-1 min-h-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={marketplaceShare}
                          dataKey="value"
                          nameKey="name"
                          innerRadius={45}
                          outerRadius={80}
                          paddingAngle={2}
                        >
                          {marketplaceShare.map((entry, i) => (
                            <Cell
                              key={i}
                              fill={
                                colorForCanal(entry.name, entry.marketplace) ??
                                DONUT_COLORS[i % DONUT_COLORS.length]
                              }
                            />
                          ))}
                        </Pie>
                        <RTooltip formatter={(v: unknown) => formatBRL(Number(v) || 0)} contentStyle={{ fontSize: 12 }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 pt-2 justify-center text-[12.5px]">
                    {marketplaceShare.map((s) => (
                      <span key={s.name} className="inline-flex items-center gap-1.5">
                        <MarketplaceDot canal={s.name} marketplace={s.marketplace} size={8} />
                        <span>{s.name}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>


        {/* Tabela */}
        <div className="gz-secao pt-5 border-t border-border">
          <h2 className="gz-h2">
            Pedidos{" "}
            <span className="font-normal" style={{ color: "var(--pm-t3)" }}>({formatNumber(totalRows)})</span>
          </h2>

          {/* Abas por canal com a contagem de pedidos do período (todas as situações; o clique filtra o canal) */}
          <div className="gz-tabs" role="tablist" aria-label="Canal">
            <button
              type="button"
              role="tab"
              className="gz-tab"
              data-on={canais.length === 0}
              aria-selected={canais.length === 0}
              onClick={() => updateCanais([])}
            >
              todos
              <small>{abasCanal ? formatNumber(abasCanal.total) : "…"}</small>
            </button>
            {(abasCanal?.canais ?? []).map((c) => {
              const on = canais.length === 1 && canais[0] === c.canal;
              return (
                <button
                  key={c.canal}
                  type="button"
                  role="tab"
                  className="gz-tab"
                  data-on={on}
                  aria-selected={on}
                  onClick={() => updateCanais(on ? [] : [c.canal])}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <MarketplaceDot canal={c.canal} size={8} />
                    {c.canal}
                  </span>
                  <small>{formatNumber(c.pedidos)}</small>
                </button>
              );
            })}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-[13px] text-muted-foreground border-b border-border">
                <tr>
                  <th className="w-10 px-2.5 py-2.5" />
                  <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">Produto</th>
                  {visiveis.has("pedido") && <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">Pedido</th>}
                  {visiveis.has("data") && <Th label="Data" k="data_pedido" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} />}
                  {visiveis.has("empresa") && <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">Empresa</th>}
                  {visiveis.has("canal") && <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">Canal</th>}
                  {visiveis.has("modo") && <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">Envio</th>}
                  {visiveis.has("uf") && <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">UF</th>}
                  {visiveis.has("itens") && <th className="text-right font-medium px-2.5 py-2.5 whitespace-nowrap">Itens</th>}
                  {visiveis.has("receita") && <Th label="Receita" k="venda" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="right" />}
                  {visiveis.has("cmv") && <Th label="CMV" k="custo_prod" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="right" />}
                  {visiveis.has("comissao") && <Th label="Comissões" k="comissao_total" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="right" />}
                  {visiveis.has("imposto") && <Th label="Imposto" k="imposto" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="right" />}
                  {visiveis.has("recebido") && <th className="text-right font-medium px-2.5 py-2.5 whitespace-nowrap">Recebido</th>}
                  {visiveis.has("margem") && <Th label="Margem" k="margem" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="right" />}
                  {visiveis.has("mc") && <Th label="MC%" k="mc_pct" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="right" />}
                  <th className="text-left font-medium px-2.5 py-2.5 whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i} className="border-t border-border">
                      <td colSpan={nCols} className="px-3 py-3">
                        <Skeleton className="h-6 w-full" />
                      </td>
                    </tr>
                  ))
                ) : paged.length === 0 ? (
                  <tr>
                    <td colSpan={nCols} className="px-3 py-12 text-center text-sm text-muted-foreground">
                      Nenhum pedido encontrado com os filtros selecionados
                    </td>
                  </tr>
                ) : (
                  paged.map((p) => (
                    <PedidoRow
                      key={p.order_sn}
                      p={p}
                      variacoes={variacoes}
                      visiveis={visiveis}
                      nCols={nCols}
                      expanded={expandedId === p.order_sn}
                      onToggle={() =>
                        setExpandedId((id) => (id === p.order_sn ? null : p.order_sn))
                      }
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>

          {!loading && totalRows > 0 && (
            <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-4 px-2 py-3 border-t border-border" style={{ background: "var(--pm-bg)" }}>
              <nav className="gz-pager" aria-label="Páginas">
                <button type="button" disabled={page <= 1} onClick={() => goToPage(page - 1)} aria-label="Página anterior">‹</button>
                {paginasVisiveis(page, totalPages).map((n, i) =>
                  n === null ? (
                    <span key={`g${i}`} style={{ color: "var(--pm-t3)", padding: "0 4px" }}>…</span>
                  ) : (
                    <button key={n} type="button" data-on={n === page} aria-current={n === page ? "page" : undefined} onClick={() => goToPage(n)}>
                      {String(n).padStart(2, "0")}
                    </button>
                  ),
                )}
                <button type="button" disabled={page >= totalPages} onClick={() => goToPage(page + 1)} aria-label="Próxima página">›</button>
              </nav>
              <div className="flex gap-8 ml-auto">
                <div>
                  <b className="block text-[15px] font-semibold tabular-nums" style={{ color: "var(--pm-t)" }}>{formatNumber(totalRows)}</b>
                  <span className="text-[12px] font-medium" style={{ color: "var(--pm-t3)" }}>pedidos na lista</span>
                </div>
                <div>
                  <b className="block text-[15px] font-semibold tabular-nums" style={{ color: "var(--pm-t)" }}>{page} de {totalPages}</b>
                  <span className="text-[12px] font-medium" style={{ color: "var(--pm-t3)" }}>página ({PAGE_SIZE} por página)</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Subcomponents

function MarketplaceDot({ canal, marketplace, size = 10 }: { canal?: string | null; marketplace?: string | null; size?: number }) {
  const color = colorForCanal(canal ?? null, marketplace ?? null);
  if (!color) return null;
  return (
    <span
      aria-hidden
      className="inline-block rounded-full shrink-0"
      style={{ width: size, height: size, backgroundColor: color, boxShadow: "0 0 0 1px rgba(0,0,0,0.08) inset" }}
    />
  );
}

// Cores por modo de envio — Full/Flex/coleta são o que muda a operação.
const MODO_ESTILO: Record<string, string> = {
  "Full": "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
  "Flex": "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
  "Entrega Rápida": "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
  "Shopee Xpress": "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30",
  "Shopee Express": "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30",
  "Agência": "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30",
  "Coleta": "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30",
  "Retirada pelo Comprador": "bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/30",
};

function ModoEnvioPill({ modo }: { modo: string | null }) {
  if (!modo) return <span className="text-muted-foreground text-[12px]">—</span>;
  return (
    <span
      className={cn(
        "text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap border",
        MODO_ESTILO[modo] ?? "border-border text-muted-foreground",
      )}
    >
      {modo}
    </span>
  );
}

function ModoFilter({
  value,
  onChange,
  marketplaces,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  marketplaces: string[];
}) {
  const visible = MODO_OPTIONS.filter(
    (m) => marketplaces.length === 0 || marketplaces.includes(m.marketplace),
  );
  // valores vindos da URL que não estão na lista fixa continuam marcáveis
  const extras = value.filter((v) => !MODO_OPTIONS.some((m) => m.value === v));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 bg-card">
          <span className="font-medium">Envio</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {value.length === 0 ? "Todos" : value.length}
          </Badge>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Modo de envio</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {visible.map((m) => (
          <DropdownMenuCheckboxItem
            key={m.value}
            checked={value.includes(m.value)}
            onCheckedChange={(c) => onChange(c ? [...value, m.value] : value.filter((x) => x !== m.value))}
          >
            <span className="inline-flex items-center gap-2">
              <ModoEnvioPill modo={m.value} />
              <span className="text-[11px] text-muted-foreground">
                {m.marketplace === "shopee" ? "Shopee" : "Mercado Livre"}
              </span>
            </span>
          </DropdownMenuCheckboxItem>
        ))}
        {extras.map((m) => (
          <DropdownMenuCheckboxItem
            key={m}
            checked
            onCheckedChange={() => onChange(value.filter((x) => x !== m))}
          >
            {m}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ColunasMenu({ value, onChange }: { value: ColunaId[]; onChange: (v: ColunaId[]) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 bg-card" title="Escolher as colunas da tabela">
          <span className="font-medium">Colunas</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">{value.length}</Badge>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuLabel>Colunas visíveis</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {COLUNAS.map((c) => (
          <DropdownMenuCheckboxItem
            key={c.id}
            checked={value.includes(c.id)}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) =>
              onChange(on ? COLUNAS.filter((x) => x.id === c.id || value.includes(x.id)).map((x) => x.id) : value.filter((x) => x !== c.id))
            }
          >
            {c.label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={false} onSelect={(e) => e.preventDefault()} onCheckedChange={() => onChange(COLUNAS_PADRAO)}>
          Restaurar padrão
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EmpresaFilter({
  value,
  options,
  onChange,
}: {
  value: string[];
  options: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 bg-card">
          <span className="font-medium">Empresa</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {value.length === 0 ? "Todas" : value.length}
          </Badge>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>Empresas</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.map((e) => (
          <DropdownMenuCheckboxItem
            key={e}
            checked={value.includes(e)}
            onCheckedChange={(c) => {
              onChange(c ? [...value, e] : value.filter((x) => x !== e));
            }}
          >
            {e}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CanalFilter({
  value,
  options,
  onChange,
}: {
  value: string[];
  options: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 bg-card">
          <span className="font-medium">Canal</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {value.length === 0 ? "Todos" : value.length}
          </Badge>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Canais</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {options.length === 0 ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">Sem canais</div>
        ) : (
          options.map((c) => (
            <DropdownMenuCheckboxItem
              key={c}
              checked={value.includes(c)}
              onCheckedChange={(chk) => {
                onChange(chk ? [...value, c] : value.filter((x) => x !== c));
              }}
            >
              <span className="inline-flex items-center gap-2">
                <MarketplaceDot canal={c} />
                {c}
              </span>
            </DropdownMenuCheckboxItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function StatusFilter({
  value,
  onChange,
  marketplaces,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  marketplaces: string[];
}) {
  const visible = STATUS_OPTIONS.filter(
    (s) => marketplaces.length === 0 || marketplaces.includes(s.marketplace),
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 bg-card">
          <span className="font-medium">Status</span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {value.length}
          </Badge>
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Status do pedido</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {visible.map((s) => (
          <DropdownMenuCheckboxItem
            key={s.value}
            checked={value.includes(s.value)}
            onCheckedChange={(c) =>
              onChange(c ? [...value, s.value] : value.filter((x) => x !== s.value))
            }
          >
            {s.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CoberturaSegment({
  value,
  onChange,
}: {
  value: CoberturaFilter;
  onChange: (v: CoberturaFilter) => void;
}) {
  const opts: { id: CoberturaFilter; label: string }[] = [
    { id: "todos", label: "Todos" },
    { id: "completo", label: "Com CMV" },
    { id: "incompletos", label: "Sem CMV" },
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

function KpiCard({
  label,
  value,
  delta,
  valueClassName,
  badge,
  invertColor,
  loading,
  comparado,
}: {
  label: string;
  value: string;
  comparado?: string;
  delta?: number | null;
  valueClassName?: string;
  badge?: { label: string; tone: "ok" | "warn" | "bad" };
  invertColor?: boolean;
  loading?: boolean;
}) {
  const positive = delta != null && delta > 0;
  const negative = delta != null && delta < 0;
  const isGood = invertColor ? negative : positive;
  const isBad = invertColor ? positive : negative;
  return (
    <div className="gz-kpi">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      {loading ? (
        <Skeleton className="h-7 w-28" />
      ) : (
        <span className={cn("text-[24px] leading-[30px] font-semibold tracking-[-0.01em] tabular-nums", valueClassName)}>
          {value}
        </span>
      )}
      <div className="flex items-center gap-2 min-h-[18px]">
        {delta != null && Number.isFinite(delta) ? (
          <span
            className={cn(
              "text-[13px] font-semibold",
              isGood && "text-emerald-600 dark:text-emerald-400",
              isBad && "text-red-600 dark:text-red-400",
              !isGood && !isBad && "text-muted-foreground",
            )}
          >
            {positive ? "↑" : negative ? "↓" : ""} {Math.abs(delta).toFixed(1).replace(".", ",")}%
            {comparado && <span className="ml-1 font-normal text-muted-foreground">vs {comparado}</span>}
          </span>
        ) : !badge ? (
          <span className="text-[13px] text-muted-foreground">vs. {comparado ?? "anterior"}</span>
        ) : null}
        {badge && (
          <span
            className={cn(
              "text-[12px] font-semibold px-2 py-0.5 rounded-full",
              badge.tone === "ok" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
              badge.tone === "warn" && "bg-amber-500/15 text-amber-700 dark:text-amber-300",
              badge.tone === "bad" && "bg-red-500/15 text-red-700 dark:text-red-300",
            )}
          >
            {badge.label}
          </span>
        )}
      </div>
    </div>
  );
}

function Th({
  label,
  k,
  sortKey,
  sortDir,
  onClick,
  align = "left",
}: {
  label: string;
  k: SortKey;
  sortKey: SortKey;
  sortDir: "asc" | "desc";
  onClick: (k: SortKey) => void;
  align?: "left" | "right";
}) {
  const active = sortKey === k;
  return (
    <th className={cn("font-medium px-2.5 py-2.5 whitespace-nowrap", align === "right" ? "text-right" : "text-left")}>
      <button
        onClick={() => onClick(k)}
        className={cn(
          "inline-flex items-center gap-1 hover:text-foreground transition",
          align === "right" && "flex-row-reverse",
          active && "text-foreground",
        )}
      >
        {label}
        {active ? (
          sortDir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-40" />
        )}
      </button>
    </th>
  );
}

/** Nome da variação (ex.: "8KG") dos SKUs da página: no Tiny a variação se chama "<nome do pai> - <opção>".
 *  Lê só os SKUs visíveis (produtos é grande; corte de 1.000 do PostgREST). */
function useVariacoes(rows: PedidoIntegrado[]): Map<string, string> {
  const skus = useMemo(
    () => [...new Set(rows.flatMap((r) => (r.skus ?? "").split(",").map((x) => x.trim()).filter(Boolean)))].sort(),
    [rows],
  );
  const q = useQuery({
    queryKey: ["pi-variacoes", skus],
    enabled: skus.length > 0,
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const mapa = new Map<string, string>();
      const { data: vs } = await supabaseExternal.from("produtos").select("sku, nome, sku_pai").in("sku", skus).not("sku_pai", "is", null);
      const lista = (vs ?? []) as Array<{ sku: string; nome: string | null; sku_pai: string | null }>;
      const pais = [...new Set(lista.map((v) => v.sku_pai as string))];
      if (!pais.length) return mapa;
      const { data: ps } = await supabaseExternal.from("produtos").select("sku, nome").in("sku", pais);
      const nomePai = new Map(((ps ?? []) as Array<{ sku: string; nome: string | null }>).map((x) => [x.sku, x.nome ?? ""]));
      for (const v of lista) {
        const pai = nomePai.get(v.sku_pai as string);
        const nome = v.nome ?? "";
        let op = pai && nome.startsWith(pai + " - ") ? nome.slice(pai.length + 3) : (nome.match(/ - ([^-]+)$/)?.[1] ?? "");
        op = op.trim();
        if (op) mapa.set(v.sku, op);
      }
      return mapa;
    },
  });
  return q.data ?? new Map();
}

function PedidoRow({
  p,
  variacoes,
  visiveis,
  nCols,
  expanded,
  onToggle,
}: {
  p: PedidoIntegrado;
  variacoes: Map<string, string>;
  visiveis: Set<ColunaId>;
  nCols: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const cmvMissing = p.cobertura_cmv !== "completo";
  const semCusto = p.cobertura_cmv === "sem_dado";
  return (
    <>
      <tr
        onClick={onToggle}
        className={cn(
          "border-t border-border hover:bg-muted/40 cursor-pointer transition-colors",
          expanded && "bg-primary/[0.04]",
          semCusto && "opacity-60",
        )}
      >
        <td className="px-3 py-2.5">
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", expanded && "rotate-180")} />
        </td>
        <td className="px-3 py-2.5 max-w-[280px]">
          <div className="flex items-center gap-2.5">
            <ProductThumb url={p.primeiro_produto_foto} />
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium">
                {p.primeiro_produto_nome ?? "—"}
                {(p.qtd_itens ?? 1) > 1 && (
                  <span className="text-muted-foreground font-normal"> + {(p.qtd_itens ?? 1) - 1}</span>
                )}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {p.skus
                  ? p.skus.split(",").map((x) => x.trim()).filter(Boolean).map((sku, i) => (
                      <span key={sku + i}>
                        {i > 0 && ", "}
                        <span className="font-mono">{sku}</span>
                        {variacoes.get(sku) && (
                          <span className="ml-1 rounded bg-muted px-1 py-px text-[10.5px] font-semibold text-foreground/80">{variacoes.get(sku)}</span>
                        )}
                      </span>
                    ))
                  : "—"}
              </div>
            </div>
          </div>
        </td>
        {visiveis.has("pedido") && (
          <td className="px-3 py-2.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="font-mono text-[12px] text-muted-foreground">{p.order_sn.slice(0, 10)}…</span>
              </TooltipTrigger>
              <TooltipContent>{p.order_sn}</TooltipContent>
            </Tooltip>
          </td>
        )}
        {visiveis.has("data") && (
          <td className="px-3 py-2.5 text-[12px] whitespace-nowrap text-muted-foreground">
            {p.data_pedido ? format(parseISO(p.data_pedido), "dd/MM HH:mm") : "—"}
          </td>
        )}
        {visiveis.has("empresa") && (
          <td className="px-3 py-2.5 text-[12.5px] whitespace-nowrap">{p.empresa ?? "—"}</td>
        )}
        {visiveis.has("canal") && (
          <td className="px-3 py-2.5 text-[12.5px]">
            <span className="inline-flex items-center gap-1.5">
              <MarketplaceDot canal={p.canal} marketplace={p.marketplace} />
              <span className="whitespace-nowrap">{p.canal ?? p.marketplace}</span>
            </span>
          </td>
        )}
        {visiveis.has("modo") && (
          <td className="px-3 py-2.5">
            <ModoEnvioPill modo={p.modo_envio} />
          </td>
        )}
        {visiveis.has("uf") && (
          <td className="px-3 py-2.5 text-[12px] text-muted-foreground">{p.uf ?? "—"}</td>
        )}
        {visiveis.has("itens") && (
          <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px] text-muted-foreground">{p.qtd_itens ?? "—"}</td>
        )}
        {visiveis.has("receita") && (
          <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px]">{formatBRL(p.venda ?? 0)}</td>
        )}
        {visiveis.has("cmv") && (
          <td
            className={cn(
              "px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px] text-muted-foreground",
              cmvMissing && "italic",
            )}
          >
            {p.custo_prod != null ? formatBRL(p.custo_prod) : "—"}
          </td>
        )}
        {visiveis.has("comissao") && (
          <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px] text-muted-foreground">
            {p.comissao_total != null ? formatBRL(p.comissao_total) : "—"}
          </td>
        )}
        {visiveis.has("imposto") && (
          <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px] text-muted-foreground">
            {p.imposto != null ? formatBRL(p.imposto) : "—"}
          </td>
        )}
        {visiveis.has("recebido") && (
          <td className="px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px]">
            {p.recebido_estimado != null ? formatBRL(p.recebido_estimado) : "—"}
          </td>
        )}
        {visiveis.has("margem") && (
          <td
            className={cn(
              "px-3 py-2.5 text-right tabular-nums font-mono text-[12.5px] font-semibold",
              p.margem == null
                ? "text-muted-foreground"
                : p.margem >= 0
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-red-600 dark:text-red-400",
            )}
          >
            {p.margem != null ? formatBRL(p.margem) : "—"}
          </td>
        )}
        {visiveis.has("mc") && (
          <td className="px-3 py-2.5 text-right">
            {p.mc_pct != null ? <McPill mc={p.mc_pct} /> : <span className="text-muted-foreground">—</span>}
          </td>
        )}
        <td className="px-3 py-2.5">
          <div className="flex items-center gap-1.5">
            <span
              className={cn(
                "text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap border",
                STATUS_COLORS[p.status_pedido ?? ""] ?? "border-border text-muted-foreground",
              )}
            >
              {STATUS_LABELS[p.status_pedido ?? ""] ?? p.status_pedido ?? "—"}
            </span>
            <CoberturaIcon cobertura={p.cobertura_cmv} />
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="bg-muted/25 border-t border-border">
          <td colSpan={nCols} className="px-6 py-5">
            <PedidoExpandido p={p} />
          </td>
        </tr>
      )}
    </>
  );
}

const COMP_CORES: Record<string, string> = {
  Margem: "#0E8A5F",
  CMV: "#64748B",
  Comissão: "var(--color-primary)",
  Imposto: "#E0A72E",
  Outros: "#94A3B8",
};

function PedidoExpandido({ p }: { p: PedidoIntegrado }) {
  const venda = Number(p.venda ?? 0);
  const partes = [
    { label: "Margem", val: Number(p.margem ?? 0) },
    { label: "CMV", val: Number(p.custo_prod ?? 0) },
    { label: "Comissão", val: Number(p.comissao_total ?? 0) },
    { label: "Imposto", val: Number(p.imposto ?? 0) },
  ];
  const somaPos = partes.reduce((a, b) => a + Math.max(0, b.val), 0);
  const outros = venda - somaPos;
  if (outros > 0.01) partes.push({ label: "Outros", val: outros });
  const base = Math.max(somaPos + Math.max(0, outros), venda, 1);

  const qtd = p.qtd_itens ?? 1;
  const shopee = marketplaceFromCanal(p.canal) === "shopee";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_1fr] gap-8">
      {/* Composição da receita */}
      <div className="flex flex-col gap-3">
        <div className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
          Composição da receita
        </div>
        <div className="flex h-8 rounded-lg overflow-hidden gap-0.5">
          {partes.map((part) => {
            const w = (Math.max(0, part.val) / base) * 100;
            if (w <= 0) return null;
            return (
              <div
                key={part.label}
                className="flex items-center justify-center text-white text-[10.5px] font-semibold font-mono"
                style={{ width: `${w}%`, background: COMP_CORES[part.label] }}
                title={`${part.label}: ${formatBRL(part.val)}`}
              >
                {w >= 9 ? `${w.toFixed(0)}%` : ""}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {partes.map((part) => (
            <div key={part.label} className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-sm" style={{ background: COMP_CORES[part.label] }} />
              <span className="text-[12px] text-muted-foreground">{part.label}</span>
              <span className="text-[12px] font-semibold font-mono tabular-nums">{formatBRL(part.val)}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Detalhes do pedido */}
      <div className="flex flex-col gap-3">
        <div className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
          Detalhes do pedido
        </div>
        <div className="grid grid-cols-2 gap-x-5 gap-y-3">
          <Meta label="Data do pedido" value={p.data_pedido ? format(parseISO(p.data_pedido), "dd/MM/yyyy HH:mm") : "—"} />
          <Meta label="Quantidade" value={`${qtd} ${qtd === 1 ? "item" : "itens"}`} />
          <Meta label="Ticket unitário" value={qtd > 0 ? formatBRL(venda / qtd) : "—"} />
          <Meta label="Destino" value={`${p.cidade ?? "—"}/${p.uf ?? "—"}`} />
          <Meta label="Recebido estimado" value={p.recebido_estimado != null ? formatBRL(p.recebido_estimado) : "—"} />
          <Meta
            label="Cobertura CMV"
            value={
              p.cobertura_cmv === "completo"
                ? "Completa"
                : `${p.cobertura_cmv ?? "—"}${p.itens_sem_cmv ? ` · ${p.itens_sem_cmv} sem custo` : ""}`
            }
          />
        </div>

        {p.cobertura_cmv !== "completo" && p.marketplace !== "amazon" && p.marketplace !== "tiktok" && <PuxarCustoTiny pedido={p} />}
        {/* Reprocessar CMV por periodo vale para QUALQUER pedido — corrigir custo
            errado e justamente em pedido com cobertura completa. Antes ficava
            dentro do PuxarCustoTiny (so incompletos) e nunca aparecia (11/set). */}
        {/* TikTok: o CMV e congelado em tiktok_pedido_itens no sync — o reprocessamento
            por periodo (pedido_item_cmv) nao alcanca esses pedidos. */}
        {p.marketplace !== "tiktok" && (
          <div className="mt-4 rounded-md border border-border p-3">
            <CustoManual pedido={p} skus={(p.skus ?? "").split(",").map((x) => x.trim()).filter(Boolean)} />
          </div>
        )}

        <EditorPrecoPromo pedido={p} />

        {shopee && (
          <a
            href={`https://seller.shopee.com.br/portal/sale/order/${p.order_sn}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-[12px] text-primary hover:underline mt-1"
          >
            Ver no Shopee Seller Center
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>
    </div>
  );
}

function McPill({ mc }: { mc: number }) {
  const pct = mc * 100;
  const tone =
    pct > 15
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
      : pct >= 0
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
        : "bg-red-500/15 text-red-700 dark:text-red-300";
  return (
    <span className={cn("inline-block rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums", tone)}>
      {formatPercent(pct, 1)}
    </span>
  );
}

function CoberturaIcon({ cobertura }: { cobertura: Cobertura | null }) {
  if (cobertura === "completo") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <CheckCircle2 className="h-4 w-4 text-emerald-500 mx-auto" />
        </TooltipTrigger>
        <TooltipContent>Cobertura completa de CMV</TooltipContent>
      </Tooltip>
    );
  }
  if (cobertura === "parcial") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <AlertTriangle className="h-4 w-4 text-amber-500 mx-auto" />
        </TooltipTrigger>
        <TooltipContent>Cálculo parcial — algum item sem CMV</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <XCircle className="h-4 w-4 text-muted-foreground mx-auto" />
      </TooltipTrigger>
      <TooltipContent>Algum SKU não tem custo cadastrado no Tiny</TooltipContent>
    </Tooltip>
  );
}

function ProductThumb({ url }: { url: string | null }) {
  const [erro, setErro] = useState(false);
  if (!url || erro) {
    return (
      <div className="h-10 w-10 rounded bg-muted flex items-center justify-center">
        <PackageIcon className="h-4 w-4 text-muted-foreground" />
      </div>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      className="h-10 w-10 rounded object-cover bg-muted"
      onError={() => setErro(true)}
    />
  );
}

function EmptyChart() {
  return (
    <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
      Sem dados no período
    </div>
  );
}

function PuxarCustoTiny({ pedido }: { pedido: PedidoIntegrado }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  const skus = (pedido.skus ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const puxar = async () => {
    if (skus.length === 0) return;
    setBusy(true);
    try {
      // Re-detalha cada SKU no Tiny (repopula produtos/produto_kits). A view de
      // margem recalcula o custo sozinha na próxima leitura.
      const resultados = await Promise.all(
        skus.map((sku) =>
          supabaseExternal.functions.invoke("tiny-sync-produtos", {
            body: { modulo: "detalhar", sku },
          }),
        ),
      );
      const erro = resultados.find((r) => r.error)?.error;
      if (erro) {
        toast.error("Falha ao puxar custo", { description: erro.message });
        return;
      }
      toast.success("Custo puxado do Tiny", { description: "Recalculando margem…" });
      await queryClient.invalidateQueries({ queryKey: ["pi-list"] });
      await queryClient.invalidateQueries({ queryKey: ["pi-kpi-dia"] });
    } catch (e) {
      toast.error("Erro ao puxar custo", { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-md border border-border p-3 flex flex-col gap-3">
      <div>
        <p className="text-xs text-muted-foreground mb-2">
          Pedido sem custo (CMV). Se o produto já tem custo cadastrado no Tiny, puxe agora para
          recalcular a margem.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="w-full gap-2"
          onClick={puxar}
          disabled={busy || skus.length === 0}
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Puxar custo do Tiny
        </Button>
      </div>
    </div>
  );
}

/**
 * Custo por PERÍODO (10/set/2026). Antes, o custo manual (cmv_manual) só valia
 * para pedidos ainda NÃO congelados — e o cron congela todo pedido em 15 min,
 * então na prática o manual não mudava nada já lançado. Agora a RPC
 * `reprocessar_cmv_periodo` grava o custo com vigência (opcional) E recongela
 * o CMV dos pedidos do SKU (e dos kits que o contêm) entre as duas datas, com
 * o custo vigente NA DATA de cada pedido. Como o DRE lê a mesma view de
 * margem, ele muda junto; o KPI do topo (materializado) acompanha em ≤20 min.
 */
function CustoManual({ pedido, skus }: { pedido: PedidoIntegrado; skus: string[] }) {
  const queryClient = useQueryClient();
  const { perfil } = usePerfil();
  const [rodando, setRodando] = useState<string | null>(null);
  const [valores, setValores] = useState<Record<string, string>>({});
  const dataPedido = (pedido.data_pedido ?? new Date().toISOString()).slice(0, 10);
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const [desde, setDesde] = useState(dataPedido);
  const [ate, setAte] = useState(hoje);

  const reprocessar = async (sku: string, comCusto: boolean) => {
    let custo: number | null = null;
    if (comCusto) {
      custo = Number((valores[sku] ?? "").replace(",", "."));
      if (!Number.isFinite(custo) || custo <= 0) {
        toast.error("Informe um custo válido (ex.: 14,40)");
        return;
      }
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || ate < desde) {
      toast.error("Informe o período (data final ≥ inicial)");
      return;
    }
    setRodando(sku + (comCusto ? ":custo" : ":cadastro"));
    try {
      const { data, error } = await supabaseExternal.rpc("reprocessar_cmv_periodo", {
        p_sku: sku, p_de: desde, p_ate: ate, p_custo: custo,
        p_por: perfil?.nome ?? null, p_obs: `definido no pedido ${pedido.order_sn}`,
      });
      if (error) throw error;
      const r = (Array.isArray(data) ? data[0] : data) as
        { pares: number; pedidos: number; sem_custo: number; custo_manual_gravado: boolean } | undefined;
      const periodo = `${desde.split("-").reverse().join("/")} a ${ate.split("-").reverse().join("/")}`;
      toast.success(`CMV do SKU ${sku} reprocessado — ${r?.pedidos ?? 0} pedido(s) em ${periodo}`, {
        description: (comCusto
          ? `Custo R$ ${custo!.toFixed(2).replace(".", ",")} gravado com vigência desde ${desde.split("-").reverse().join("/")}. `
          : "Recalculado pelo custo do cadastro (ou manual vigente na data). ") +
          (r?.sem_custo ? `${r.sem_custo} item(ns) ficaram sem custo. ` : "") +
          "DRE e lista já refletem; o KPI do topo atualiza em até 20 min.",
        duration: 10000,
      });
      void queryClient.invalidateQueries({ queryKey: ["pi-list"] });
      void queryClient.invalidateQueries({ queryKey: ["pi-kpi-dia"] });
      void queryClient.invalidateQueries({ queryKey: ["pi-kpi-dia-prev"] });
      void queryClient.invalidateQueries({ queryKey: ["dre"] });
    } catch (e) {
      toast.error("Falha ao reprocessar o CMV", { description: (e as Error).message });
    } finally {
      setRodando(null);
    }
  };

  if (skus.length === 0) return null;
  return (
    <div className="border-t border-border pt-3 flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        <b>Reprocessar o CMV por período:</b> informe um custo novo (vale a partir da data inicial,
        para todos os pedidos do SKU) ou recalcule pelo custo do cadastro. Pedidos fora do período não mudam.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-muted-foreground whitespace-nowrap">De</span>
        <Input type="date" value={desde} max={ate} onChange={(e) => setDesde(e.target.value)} className="h-8 w-[150px] text-xs" />
        <span className="text-[11px] text-muted-foreground whitespace-nowrap">até</span>
        <Input type="date" value={ate} min={desde} onChange={(e) => setAte(e.target.value)} className="h-8 w-[150px] text-xs" />
      </div>
      {skus.map((sku) => (
        <div key={sku} className="flex flex-wrap items-center gap-2">
          <span className="text-[11.5px] font-mono font-semibold w-[64px] shrink-0">{sku}</span>
          <span className="text-[11px] text-muted-foreground">R$</span>
          <Input
            value={valores[sku] ?? ""}
            onChange={(e) => setValores((v) => ({ ...v, [sku]: e.target.value }))}
            placeholder="custo un."
            inputMode="decimal"
            className="h-8 w-[100px] text-xs font-mono"
          />
          <Button
            variant="outline" size="sm" className="h-8 text-xs"
            disabled={rodando != null || !(valores[sku] ?? "").trim()}
            onClick={() => void reprocessar(sku, true)}
            title="Grava o custo com vigência desde a data inicial e recongela o CMV dos pedidos do período"
          >
            {rodando === sku + ":custo" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Salvar e reprocessar"}
          </Button>
          <Button
            variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground"
            disabled={rodando != null}
            onClick={() => void reprocessar(sku, false)}
            title="Recalcula o período com o custo do cadastro do Tiny (ou manual já vigente na data), sem gravar custo novo"
          >
            {rodando === sku + ":cadastro" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Reprocessar pelo cadastro"}
          </Button>
        </div>
      ))}
    </div>
  );
}

function Meta({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="text-[12.5px] font-medium break-words">{value}</div>
    </div>
  );
}

type EmpresaResumo = { empresa: string; receita: number; margem: number; mcPct: number };

function EmpresaSubResumo({ groups, loading }: { groups: EmpresaResumo[]; loading: boolean }) {
  if (loading || groups.length === 0) return null;

  return (
    <div className="gz-secao">
      <h2 className="gz-h2">Resumo por empresa</h2>
      <div className="overflow-x-auto">
        <table className="gz-table">
          <thead>
            <tr>
              <th>Empresa</th>
              <th className="r">Receita</th>
              <th className="r">Margem</th>
              <th className="r">MC%</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.empresa}>
                <td className="font-medium">{g.empresa}</td>
                <td className="text-right tabular-nums">{formatBRL(g.receita)}</td>
                <td
                  className={cn(
                    "text-right tabular-nums font-medium",
                    g.margem >= 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-red-600 dark:text-red-400",
                  )}
                >
                  {formatBRL(g.margem)}
                </td>
                <td className="text-right tabular-nums">{formatPercent(g.mcPct * 100, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}


// ─────────────────────────────────────────────────────────────────────────────
// Helpers

const DONUT_COLORS = ["var(--color-primary)", "hsl(25 95% 55%)", "hsl(280 70% 60%)", "hsl(160 70% 45%)"];

/** Páginas mostradas no rodapé: 1, as vizinhas da atual e a última; null = reticências. */
function paginasVisiveis(atual: number, total: number): Array<number | null> {
  const set = new Set<number>([1, total, atual - 1, atual, atual + 1]);
  if (atual <= 3) [2, 3, 4].forEach((n) => set.add(n));
  if (atual >= total - 2) [total - 3, total - 2, total - 1].forEach((n) => set.add(n));
  const ns = [...set].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
  const out: Array<number | null> = [];
  ns.forEach((n, i) => {
    if (i > 0 && n - ns[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

function aggregateKpiDia(rows: KpiDiaRow[]) {
  let receita = 0, custo = 0, margem = 0, pedidos = 0, itens = 0, semCmv = 0;
  for (const r of rows) {
    receita += Number(r.venda ?? 0) || 0;
    custo += Number(r.custo_total ?? 0) || 0;
    margem += Number(r.margem ?? 0) || 0;
    pedidos += Number(r.pedidos ?? 0) || 0;
    itens += Number(r.itens ?? 0) || 0;
    semCmv += Number(r.itens_sem_cmv ?? 0) || 0;
  }
  const mcPct = receita > 0 ? margem / receita : 0;
  const cobertura = itens > 0 ? (itens - semCmv) / itens : 0;
  return { receita, custo, margem, mcPct, qtd: pedidos, cobertura };
}

function pctDelta(curr: number, prev: number): number | null {
  if (!prev || !Number.isFinite(prev) || prev === 0) return null;
  return ((curr - prev) / Math.abs(prev)) * 100;
}

function buildDailyFromKpi(rows: KpiDiaRow[]) {
  const map = new Map<string, { date: string; receita: number; margem: number }>();
  for (const r of rows) {
    if (!r.dia) continue;
    const day = r.dia.slice(0, 10);
    const e = map.get(day) ?? { date: day.slice(5), receita: 0, margem: 0 };
    e.receita += Number(r.venda ?? 0) || 0;
    e.margem += Number(r.margem ?? 0) || 0;
    map.set(day, e);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, v]) => v);
}

function buildMarketplaceShareFromKpi(
  rows: KpiDiaRow[],
): { name: string; value: number; marketplace: string | null }[] {
  const map = new Map<string, { value: number; marketplace: string | null }>();
  for (const r of rows) {
    const key = r.canal ?? r.marketplace ?? "—";
    const cur = map.get(key) ?? { value: 0, marketplace: r.marketplace ?? null };
    cur.value += Number(r.venda ?? 0) || 0;
    map.set(key, cur);
  }
  return Array.from(map.entries()).map(([name, v]) => ({
    name,
    value: v.value,
    marketplace: v.marketplace,
  }));
}

function buildEmpresaResumoFromKpi(rows: KpiDiaRow[]): EmpresaResumo[] {
  const map = new Map<string, { receita: number; margem: number }>();
  for (const r of rows) {
    const key = r.empresa ?? "—";
    const g = map.get(key) ?? { receita: 0, margem: 0 };
    g.receita += Number(r.venda ?? 0) || 0;
    g.margem += Number(r.margem ?? 0) || 0;
    map.set(key, g);
  }
  return Array.from(map.entries())
    .filter(([k, g]) => k !== "—" && g.receita > 0)
    .sort(([a], [b]) => a.localeCompare(b, "pt-BR"))
    .map(([empresa, g]) => ({
      empresa,
      receita: g.receita,
      margem: g.margem,
      mcPct: g.receita > 0 ? g.margem / g.receita : 0,
    }));
}

