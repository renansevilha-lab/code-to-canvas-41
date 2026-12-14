import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Component, type ErrorInfo, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { embalarNoSistema } from "@/lib/embalar";
import {
  PackageCheck,
  Zap,
  Copy,
  RefreshCw,
  Search,
  Check,
  Boxes as BoxesIcon,
  ImageOff,
  Hourglass,
  Loader2,
  CheckCircle2,
  Package,
  Tag as TagIcon,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Printer,
  AlertTriangle,
  MoreVertical,
  PackageX,
  Weight,
  UserCheck,
  StickyNote, MessageSquare } from "lucide-react";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MensagemLoteDialog, type AlvoMensagem } from "@/components/separacao/MensagemLoteDialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { MultiSkuPanel } from "@/components/separacao/MultiSkuPanel";
import { pickingListHtml, type PickPedido } from "@/components/separacao/pickingListHtml";
import { abrirAbaEspera, escreverEImprimir } from "@/components/producao/folhaControle";
import { FaltaEstoqueDialog, type AlvoFalta, desfazerZeramento, useConferenciaFalta, ConferenciaBadge } from "@/components/separacao/FaltaEstoqueDialog";
import { ExcessoPesoDialog, ExcessoPesoPainel, type AlvoExcesso, useExcessoPeso } from "@/components/separacao/ExcessoPeso";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import {
  supabaseExternal,
  EXTERNAL_URL,
  EXTERNAL_PUBLISHABLE_KEY,
} from "@/integrations/supabase/external-client";
import { formatNumber, formatBRL } from "@/lib/format";
import { usePerfil } from "@/hooks/usePerfil";
import { registrarSeparacaoLog } from "@/lib/separacaoLog";
import { type TagLoteRow, diasAtePrazo, acharLoteDaTag, imprimirIdentificadorApi } from "@/lib/identificador";
import { listarImpressoras } from "@/lib/impressoras";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { rotuloCanal } from "@/lib/canais";
import { useObsSeparacao, editarObsSeparacao, ObsLinha } from "@/lib/separacaoObs";
import { buscarMlFlex } from "@/lib/mlFlex";
import { pdfParaZpl } from "@/lib/pdfZpl";
import { useIsMobile } from "@/hooks/use-mobile";
import { idade, int as intBR, LOGO } from "@/components/dashboard/formato";
import {
  MONO, envioSep, MenuItens, ImpressoesHoje, type ImpressaoHoje, EscolhaImpressora, BotaoAtualizar, FaixaPedeAcao, BarraAbas, Segmento, ChipEnvioSep,
  BotaoFiltros, FiltrosAtivos, CabecalhoGrupo, LinhaFila, PainelImpressao, BarraSelecao,
  type CartaoAcao, type Alerta, type AcaoLinha, type ItemMenu, type Tom, type PainelImpressaoProps,
} from "@/components/separacao/ui/kit";
import { VisualNovoSep, HostDialogosSep, confirmarSep, ForcarEmbalarPm, DialogoPm, BotaoPm, CaixaPm } from "@/components/separacao/ui/dialogos";

// ============ Edge function helpers ============

interface TagLoteResponse {
  tag: string;
  grupo: string;
  pedidos_tagueados: number;
  pedidos_pulados: number;
  aviso: string | null;
  proximo_passo: string;
}

interface EmbalarLoteResponse {
  tag: string;
  embaladas: number;
  total: number;
  erros: unknown[];
}

async function callSeparacaoFn<T>(qs: string): Promise<T> {
  const url = `${EXTERNAL_URL}/functions/v1/tiny-separacao?${qs}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
  });
  const data = (await resp.json().catch(() => ({}))) as T & {
    error?: string;
    message?: string;
  };
  if (!resp.ok) {
    const err = new Error(
      (data as { error?: string; message?: string }).error ??
        (data as { message?: string }).message ??
        `HTTP ${resp.status}`,
    ) as Error & { status?: number; body?: unknown };
    err.status = resp.status;
    err.body = data;
    throw err;
  }
  return data as T;
}


// ============ Impressoras (impressão própria, sem PrintNode) ============

interface Impressora {
  printer_id: number;
  nome: string;
  computador: string;
  estado: "online" | "offline" | string;
  // marcada pela edge fn quando é a do config_impressora (default do sistema)
  configurada?: boolean;
}

const STORAGE_PRINTER = "separacao.printerId";

// Impressora offline: no visual novo é o diálogo desenhado; no antigo, window.confirm.
function confirmarImpressoraOffline(nome?: string): Promise<boolean> {
  return confirmarSep({
    perigo: true,
    kicker: "Impressora offline",
    titulo: `A ${nome ?? "impressora"} não responde`,
    resumo: "Se imprimir assim, as etiquetas ficam presas na fila do PC e saem quando ela voltar, sem aviso.",
    linhas: ["Se outra Zebra estiver online, troque no topo da tela (“Imprimindo em”)."],
    okTxt: "Imprimir assim mesmo",
  });
}

function useImpressoras() {
  return useQuery({
    queryKey: ["separacao", "impressoras"],
    // Nossas impressoras (agentes nas bancadas), sem PrintNode — lib/impressoras.
    queryFn: listarImpressoras,
    refetchInterval: 60_000,
  });
}

interface ImprimirResponse {
  modulo: string;
  tag: string;
  printnode_job_id: number;
  etiquetas_enviadas: number;
  pedidos_no_lote: number;
  etiquetas_prontas: number;
  ja_impressos_pulados?: number;
  pedidos_impressos?: string[];
  aviso: string | null;
  erro?: string;
  /** false = o servidor não imprimiu nada (lote com mais de 50 da loja, etiqueta ainda não gerada, já impresso...) */
  ok?: boolean;
  mensagem?: string;
}

// ---- botão único (14/set): reservar TAG → imprimir → aplicar no Tiny ----
interface ReservarTagResponse { tag: string; grupo: string; pedidos: number; pulados: number; order_sns: string[]; ficaram_para_proxima?: number; limite_por_loja?: number }
interface AplicarTagResponse {
  tag: string; pedidos_na_tag: number; impressos: number; ja_aplicados: number; aplicados: number;
  restantes: number; nao_impressos_liberados: number; finalizado: boolean; falhas: string[];
}

/** Chama a edge fn separacao-imprimir (GET sem corpo, POST com corpo JSON). */
async function callImprimirFn<T>(qs: string, body?: unknown): Promise<T> {
  const resp = await fetch(`${EXTERNAL_URL}/functions/v1/separacao-imprimir?${qs}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await resp.json().catch(() => ({}))) as T & { erro?: string };
  if (!resp.ok || data.erro) {
    const err = new Error(data.erro ?? `HTTP ${resp.status}`) as Error & { status?: number };
    err.status = resp.status;
    throw err;
  }
  return data;
}

function useTagsDoDia() {
  return useQuery({
    queryKey: ["separacao", "tags_lote", "hoje"],
    queryFn: async () => {
      const hoje = new Date().toISOString().slice(0, 10);
      const { data, error } = await supabaseExternal
        .from("tags_lote")
        .select("*")
        .eq("data", hoje)
        .order("sequencia", { ascending: true });
      if (error) throw error;
      return (data ?? []) as TagLoteRow[];
    },
    refetchInterval: 30_000,
  });
}

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("TAG copiada", { description: text });
  } catch {
    toast.error("Não foi possível copiar");
  }
}


interface PriorizadaRow {
  prioridade: number;
  tipo_grupo: string | null;
  ordem_envio: number;
  tipo_envio: string | null;
  sku: string | null;
  nome_produto: string | null;
  qtd_unidades: number | null;
  qtd_pedidos: number | null;
  total_unidades: number | null;
  tag_sugerida: string | null;
  foto_capa: string | null;
}

/**
 * Tira da tela, NA HORA, as separações recém-embaladas (27/nov/2026). Sem isto a
 * linha só sumia quando ~15 listas da Separação terminavam de recarregar.
 * Mexe só no cache do navegador; o recarregamento em segundo plano confirma.
 */
function tirarDaTelaOtimista(qc: ReturnType<typeof useQueryClient>, ids: number[]) {
  if (ids.length === 0) return;
  const set = new Set(ids);
  type Est = { porSep: Map<number, unknown>; porLinha: Map<string, { seps: number[]; total: number }>; hasSent: boolean };
  const est = qc.getQueryData<Est>(["separacao", "impressao_estados"]);
  const remPorLinha = new Map<string, number>();
  if (est?.porLinha) {
    const novo = new Map(est.porLinha);
    for (const [k, v] of est.porLinha) {
      const n = v.seps.filter((x) => set.has(x)).length;
      if (n === 0) continue;
      remPorLinha.set(k, n);
      novo.set(k, { ...v, seps: v.seps.filter((x) => !set.has(x)), total: Math.max(0, v.total - n) });
    }
    qc.setQueryData<Est>(["separacao", "impressao_estados"], { ...est, porLinha: novo });
  }
  qc.setQueryData<PriorizadaRow[]>(["separacao", "view_separacao_priorizada"], (old) =>
    old?.flatMap((r) => {
      const n = remPorLinha.get(linhaKeyDe(r));
      if (!n) return [r];
      const q = (r.qtd_pedidos ?? 0) - n;
      if (q <= 0) return [];
      return [{ ...r, qtd_pedidos: q, total_unidades: r.qtd_unidades != null ? q * r.qtd_unidades : r.total_unidades }];
    }),
  );
  qc.setQueriesData({ queryKey: ["separacao", "view_separacao_pedidos"] }, (old: unknown) =>
    Array.isArray(old) ? old.filter((p: { separacao_id?: number | null }) => !set.has(Number(p.separacao_id))) : old,
  );
}

function usePriorizadaRows() {
  return useQuery({
    queryKey: ["separacao", "view_separacao_priorizada"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_priorizada")
        .select("*")
        .order("prioridade", { ascending: true })
        .limit(5000);
      if (error) throw error;
      return (data ?? []) as PriorizadaRow[];
    },
  });
}

/**
 * Identidade de uma LINHA da fila. A linha é sku · envio · QUANTIDADE por
 * pedido (é o tag_sugerida das views, e é por ele que o tag-lote do servidor
 * seleciona). Agrupar só por sku|tipo_envio MISTURA linhas com quantidades
 * diferentes — bug real: pedido de 1un tratado dentro do grupo de 2un
 * (drill-down, selo de tag, imprimir e embalar da linha errados).
 */
function linhaKeyDe(r: {
  tag_sugerida?: string | null;
  sku?: string | null;
  sku_unico?: string | null;
  tipo_envio?: string | null;
}): string {
  return (
    r.tag_sugerida ??
    `${r.sku ?? r.sku_unico ?? ""}|${r.tipo_envio ?? ""}`
  );
}

/**
 * Lê tag_lote de todos os pedidos atualmente na fila de separação
 * (view_separacao_pedidos) e agrupa por linha (tag_sugerida).
 *
 * Fonte da verdade para decidir se a linha mostra selo de TAG ou botão
 * "Aplicar TAG". Nunca use lotesHoje (tags_lote) pra isso — aquilo é
 * histórico do dia e mantém tags de lotes já impressos, o que faz aparecer
 * tag velha em linhas com pedidos novos sem tag.
 */
interface TagsPorLinha {
  estado: "sem_tag" | "com_tag" | "tags_mistas" | "parcial";
  tag?: string;
  semTag: number;
  comTag: number;
  /** pedidos da linha com falta de estoque reportada (badge + filtro) */
  falta: number;
  /** empresas com pedido nesta linha ("ottz" | "bumi") — filtro por empresa */
  empresas: Set<string>;
}

// Empresa dona do pedido pela grafia do canal no Tiny (Shopee/ML/TikTok).
function empresaDe(marca: string | null): "ottz" | "bumi" | null {
  const m = (marca ?? "").toLowerCase();
  if (/ottz|acz/.test(m)) return "ottz";
  if (/bumi|svl|sevilla/.test(m)) return "bumi";
  return null;
}
/**
 * Peso por LINHA da fila (view_separacao_peso_linha).
 * O peso vem do cadastro do Tiny (produtos.peso_bruto) e a faixa do limite em
 * separacao_regra_peso (acima dele = time dos pesados). A tela só CLASSIFICA e
 * filtra: quem separou/embalou é quem FINALIZA a TAG (tags_lote.finalizada_por,
 * decisão do dono em 19/set) — não há atribuição prévia.
 * Pedido com item sem peso cadastrado fica "sem_peso".
 */
export interface PesoLinha {
  tag_sugerida: string;
  pedidos: number | null;
  peso_kg: number | null;
  peso_kg_min: number | null;
  peso_completo: boolean | null;
  faixa: "pesados" | "leves" | "sem_peso";
  /** banda para filtro: ate_limite (≤4) · entre (4–8] · acima (>8) · sem_peso */
  banda: "ate_limite" | "entre" | "acima" | "sem_peso";
  limite_kg: number | null;
  limite2_kg: number | null;
}

function usePesoPorLinha() {
  return useQuery({
    queryKey: ["separacao", "view_separacao_peso_linha"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_peso_linha")
        .select("tag_sugerida,pedidos,peso_kg,peso_kg_min,peso_completo,faixa,banda,limite_kg,limite2_kg")
        .limit(5000);
      if (error) throw error;
      const map = new Map<string, PesoLinha>();
      for (const r of (data ?? []) as PesoLinha[]) if (r.tag_sugerida) map.set(r.tag_sugerida, r);
      return map;
    },
  });
}

/** "773 g" · "4,0 kg" · "36 kg" */
export function fmtPeso(kg: number): string {
  if (kg < 1) return `${Math.round(kg * 1000)} g`;
  if (kg >= 10) return `${Math.round(kg)} kg`;
  return `${kg.toFixed(1).replace(".", ",")} kg`;
}

function PesoBadge({ info }: { info?: PesoLinha }) {
  if (!info) return null;
  if (info.faixa === "sem_peso") {
    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-sans font-medium px-2 py-0.5 rounded-full bg-muted text-muted-foreground"
        title="Algum item do pedido está sem peso no cadastro do Tiny. Sem peso o sistema não sabe de que time é a linha — cadastre o peso no Tiny."
      >
        <Weight className="h-3 w-3" /> sem peso
      </span>
    );
  }
  const pesado = info.faixa === "pesados";
  const kg = Number(info.peso_kg ?? 0);
  const faixaTxt = info.peso_kg_min != null && Number(info.peso_kg_min) !== kg
    ? `${fmtPeso(Number(info.peso_kg_min))} a ${fmtPeso(kg)}`
    : fmtPeso(kg);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[11px] font-sans font-medium px-2 py-0.5 rounded-full",
        pesado
          ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
          : "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300",
      )}
      title={`Peso do pedido: ${faixaTxt}${info.limite_kg != null ? ` · limite ${fmtPeso(Number(info.limite_kg))}` : ""}`}
    >
      <Weight className="h-3 w-3" /> {faixaTxt}
    </span>
  );
}

function useTagsPorLinha() {
  return useQuery({
    queryKey: ["separacao", "tags_por_linha"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_pedidos")
        .select("sku_unico, tipo_envio, tag_lote, tag_sugerida, falta_estoque_em, marca_canal")
        .limit(20000);
      if (error) throw error;
      const map = new Map<string, TagsPorLinha>();
      const buckets = new Map<string, { tags: Set<string>; sem: number; com: number; falta: number; empresas: Set<string> }>();
      for (const p of (data ?? []) as { sku_unico: string | null; tipo_envio: string | null; tag_lote: string | null; tag_sugerida: string | null; falta_estoque_em: string | null; marca_canal: string | null }[]) {
        const key = linhaKeyDe(p);
        const b = buckets.get(key) ?? { tags: new Set<string>(), sem: 0, com: 0, falta: 0, empresas: new Set<string>() };
        const emp = empresaDe(p.marca_canal);
        if (emp) b.empresas.add(emp);
        if (p.tag_lote) { b.tags.add(p.tag_lote); b.com++; }
        else { b.sem++; }
        if (p.falta_estoque_em) b.falta++;
        buckets.set(key, b);
      }
      for (const [key, b] of buckets) {
        const tagsArr = [...b.tags];
        let estado: TagsPorLinha["estado"];
        let tag: string | undefined;
        if (tagsArr.length === 0) estado = "sem_tag";
        else if (tagsArr.length === 1 && b.sem === 0) { estado = "com_tag"; tag = tagsArr[0]; }
        else if (tagsArr.length === 1 && b.sem > 0) { estado = "parcial"; tag = tagsArr[0]; }
        else estado = "tags_mistas";
        map.set(key, { estado, tag, semTag: b.sem, comTag: b.com, falta: b.falta, empresas: b.empresas });
      }
      return map;
    },
  });
}

// Mercado Livre Flex na fila: a fila só diz "ML"; quem é Flex (logistica_tipo
// self_service no espelho do ML) vem de src/lib/mlFlex.ts. Contagem por linha
// (mesma chave da priorizada) + o conjunto de separacao_id Flex.
interface FlexFila { porLinha: Map<string, number>; seps: Set<number>; total: number }
function useFlexPorLinha() {
  return useQuery({
    queryKey: ["separacao", "ml_flex"],
    refetchInterval: 120_000,
    queryFn: async (): Promise<FlexFila> => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_pedidos")
        .select("separacao_id, numero_ecommerce, tag_sugerida, sku_unico, tipo_envio")
        .eq("tipo_envio", "ML")
        .limit(2000);
      if (error) throw error;
      const linhas = (data ?? []) as { separacao_id: number | null; numero_ecommerce: string | null; tag_sugerida: string | null; sku_unico: string | null; tipo_envio: string | null }[];
      const flex = await buscarMlFlex(linhas.map((p) => p.numero_ecommerce));
      const porLinha = new Map<string, number>();
      const seps = new Set<number>();
      for (const p of linhas) {
        if (!p.numero_ecommerce || !flex.has(p.numero_ecommerce)) continue;
        const k = linhaKeyDe(p);
        porLinha.set(k, (porLinha.get(k) ?? 0) + 1);
        if (p.separacao_id != null) seps.add(p.separacao_id);
      }
      return { porLinha, seps, total: seps.size };
    },
  });
}

function FlexBadge({ n }: { n: number | undefined }) {
  if (!n) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] font-sans font-semibold px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-900 dark:bg-yellow-950/40 dark:text-yellow-300"
      title="Pedidos do Mercado Livre Flex nesta linha (entrega no mesmo dia pelo entregador do Flex)"
    >
      <Zap className="h-3 w-3" /> Flex ({n})
    </span>
  );
}

interface RiscoLinha { hoje: number; amanha: number }

// Pedidos ainda na fila que a Shopee cancela automaticamente hoje/amanhã,
// agregados por linha (view_risco_cancelamento_linhas — a chave de multi-SKU
// já vem no formato da priorizada, 'MULTI: a+b').
function useRiscoPorLinha() {
  return useQuery({
    queryKey: ["separacao", "risco_por_linha"],
    refetchInterval: 120_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_risco_cancelamento_linhas")
        .select("linha_key, cancela_hoje, cancela_amanha");
      if (error) throw error;
      const map = new Map<string, RiscoLinha>();
      for (const r of (data ?? []) as { linha_key: string | null; cancela_hoje: number; cancela_amanha: number }[]) {
        if (r.linha_key) map.set(r.linha_key, { hoje: Number(r.cancela_hoje), amanha: Number(r.cancela_amanha) });
      }
      return map;
    },
  });
}

function RiscoBadge({ info }: { info: RiscoLinha | undefined }) {
  if (!info || info.hoje + info.amanha === 0) return null;
  const hoje = info.hoje > 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[11px] font-sans font-semibold px-2 py-0.5 rounded-full",
        hoje
          ? "bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300"
          : "bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300",
      )}
      title="Pedidos desta linha que a Shopee cancela automaticamente se não forem despachados"
    >
      <AlertTriangle className="h-3 w-3" />
      {hoje ? `cancela hoje (${info.hoje})` : `cancela amanhã (${info.amanha})`}
      {hoje && info.amanha > 0 ? ` +${info.amanha} amanhã` : ""}
    </span>
  );
}

/**
 * Prazo de despacho (ship_by_date) por LINHA da fila (tag_sugerida). Guarda o
 * prazo MAIS PRÓXIMO (mínimo) do grupo — é o que decide a urgência da linha e
 * alimenta o filtro "prazo máximo de despacho".
 */
function usePrazosPorLinha() {
  return useQuery({
    queryKey: ["separacao", "prazos_por_linha"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_pedidos")
        .select("sku_unico, tipo_envio, tag_sugerida, ship_by_date")
        .limit(20000);
      if (error) throw error;
      const map = new Map<string, string>();
      for (const p of (data ?? []) as {
        sku_unico: string | null;
        tipo_envio: string | null;
        tag_sugerida: string | null;
        ship_by_date: string | null;
      }[]) {
        if (!p.ship_by_date) continue;
        const key = linhaKeyDe(p);
        const cur = map.get(key);
        if (!cur || p.ship_by_date < cur) map.set(key, p.ship_by_date);
      }
      return map;
    },
    refetchInterval: 60_000,
  });
}

// ============ Estado da impressão (impressao_etiquetas) ============

export type EstadoImpressao = "done" | "forcado" | "sent" | "error" | "ausente";


function rankEstado(e: EstadoImpressao): number {
  return e === "done" ? 4 : e === "forcado" ? 3 : e === "sent" ? 2 : e === "error" ? 1 : 0;
}

export interface AggImpressao {
  done: number;
  forcado: number;
  sent: number;
  error: number;
  ausente: number;
  total: number;
  seps: number[];
}

/**
 * Une view_separacao_pedidos + impressao_etiquetas para dizer, por SKU/tipo_envio
 * (linha da fila) e por separacao_id, em que estado está a impressão.
 * Polling curto (5s) enquanto houver 'sent' — o backend confirma em poucos segundos.
 */
function useImpressaoEstados() {
  return useQuery({
    queryKey: ["separacao", "impressao_estados"],
    queryFn: async () => {
      const { data: peds, error: e1 } = await supabaseExternal
        .from("view_separacao_pedidos")
        .select("separacao_id, sku_unico, tipo_envio, tag_sugerida")
        .limit(20000);
      if (e1) throw e1;
      const sepList = (peds ?? []) as {
        separacao_id: number | null;
        sku_unico: string | null;
        tipo_envio: string | null;
        tag_sugerida: string | null;
      }[];
      const sepIds = sepList.map((p) => p.separacao_id).filter((n): n is number => n != null);

      const porSep = new Map<number, EstadoImpressao>();
      // pega em chunks pra evitar URL gigante
      const chunk = 500;
      for (let i = 0; i < sepIds.length; i += chunk) {
        const slice = sepIds.slice(i, i + chunk);
        const { data: imps, error: e2 } = await supabaseExternal
          .from("impressao_etiquetas")
          .select("separacao_id, estado")
          .in("separacao_id", slice);
        if (e2) throw e2;
        for (const r of (imps ?? []) as { separacao_id: number; estado: string }[]) {
          const est = (r.estado as EstadoImpressao) ?? "ausente";
          const cur = porSep.get(r.separacao_id) ?? "ausente";
          if (rankEstado(est) > rankEstado(cur)) porSep.set(r.separacao_id, est);
        }
      }

      const porLinha = new Map<string, AggImpressao>();
      for (const p of sepList) {
        const key = linhaKeyDe(p);
        const agg =
          porLinha.get(key) ??
          ({ done: 0, forcado: 0, sent: 0, error: 0, ausente: 0, total: 0, seps: [] } as AggImpressao);
        agg.total++;
        if (p.separacao_id != null) agg.seps.push(p.separacao_id);
        const est: EstadoImpressao =
          p.separacao_id != null ? (porSep.get(p.separacao_id) ?? "ausente") : "ausente";
        agg[est]++;
        porLinha.set(key, agg);
      }

      const hasSent = [...porSep.values()].some((e) => e === "sent");
      return { porSep, porLinha, hasSent };
    },
    refetchInterval: (q) => {
      const d = q.state.data as { hasSent?: boolean } | undefined;
      return d?.hasSent ? 5_000 : 30_000;
    },
  });
}

/**
 * Deriva o estado do botão "Embalar" para uma linha de SKU.
 * - liberado: todos done/forcado
 * - aguardando: nenhum liberado ainda mas há 'sent'
 * - parcial: há liberados E bloqueados/aguardando
 * - bloqueado: nenhum liberado, sem sent (só error/ausente)
 */
export type EstadoBotao = "liberado" | "aguardando" | "parcial" | "bloqueado" | "vazio";
function estadoBotaoLinha(a: AggImpressao | undefined): EstadoBotao {
  if (!a || a.total === 0) return "vazio";
  const liberados = a.done + a.forcado;
  if (liberados === a.total) return "liberado";
  if (liberados > 0) return "parcial";
  if (a.sent > 0) return "aguardando";
  return "bloqueado";
}

// ============ Dialog: Forçar embalar ============

interface ForcarDialogProps {
  open: boolean;
  titulo: string;
  descricao: React.ReactNode;
  onCancel: () => void;
  onConfirm: (nome: string, motivo: string) => void;
  loading?: boolean;
}
function ForcarEmbalarDialog({
  open,
  titulo,
  descricao,
  onCancel,
  onConfirm,
  loading,
}: ForcarDialogProps) {
  const [nome, setNome] = useState("");
  const [motivo, setMotivo] = useState("");
  const [confirmado, setConfirmado] = useState(false);
  const podeConfirmar = nome.trim().length >= 2 && confirmado;
  const novoVisual = useContext(VisualNovoSep);
  const { perfil } = usePerfil();
  if (novoVisual) {
    return (
      <ForcarEmbalarPm
        aberto={open}
        titulo={titulo}
        resumo={descricao}
        quemPadrao={perfil?.nome ?? null}
        carregando={loading}
        onCancelar={onCancel}
        onConfirmar={onConfirm}
      />
    );
  }
  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          onCancel();
          setNome("");
          setMotivo("");
          setConfirmado(false);
        }
      }}
    >
      <AlertDialogContent className="border-destructive">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-destructive flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" /> {titulo}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm">
              <div>{descricao}</div>
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                Esta ação pula a trava de segurança "só embala quem imprimiu".
                Use só quando a etiqueta física já saiu mas o sistema não confirmou.
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Quem está forçando *</label>
                <Input
                  autoFocus
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  placeholder="Seu nome"
                  className="h-8"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium">Motivo (opcional)</label>
                <Input
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  placeholder="Ex.: impressora imprimiu mas não confirmou"
                  className="h-8"
                />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={confirmado}
                  onChange={(e) => setConfirmado(e.target.checked)}
                />
                Confirmo que a etiqueta física já saiu e quero forçar o embalado.
              </label>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            disabled={!podeConfirmar || loading}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={(e) => {
              e.preventDefault();
              onConfirm(nome.trim(), motivo.trim());
            }}
          >
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : "Forçar embalar"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function useFullCount() {
  return useQuery({
    queryKey: ["separacao", "full_count"],
    queryFn: async () => {
      const { count, error } = await supabaseExternal
        .from("pedidos_tiny")
        .select("*", { count: "exact", head: true })
        .or("marca_canal.ilike.*Fulfillment*,marca_canal.ilike.*Full*")
        .in("situacao", ["preparando_envio", "aprovada"]);
      if (error) return 0;
      return count ?? 0;
    },
  });
}

interface SeparacaoTotais {
  id: number;
  aguardando_separacao: number | null;
  em_separacao: number | null;
  separadas_hoje: number | null;
  embaladas_hoje: number | null;
  atualizado_em: string | null;
}

function useSeparacaoTotais() {
  return useQuery({
    queryKey: ["separacao", "separacao_totais"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("separacao_totais")
        .select("*")
        .eq("id", 1)
        .single();
      if (error) throw error;
      return data as SeparacaoTotais;
    },
  });
}

function tempoRelativo(iso: string | null): string {
  if (!iso) return "—";
  const then = new Date(iso).getTime();
  const now = Date.now();
  if (!Number.isFinite(then)) return "—";
  const diffMin = Math.floor(Math.max(0, now - then) / 60000);
  if (diffMin < 1) return "agora mesmo";
  if (diffMin === 1) return "1 minuto";
  if (diffMin < 60) return `${diffMin} minutos`;
  const h = Math.floor(diffMin / 60);
  if (h === 1) return "1 hora";
  if (h < 24) return `${h} horas`;
  const d = Math.floor(h / 24);
  if (d === 1) return "1 dia";
  return `${d} dias`;
}

interface SyncTinyResponse {
  total_na_fila?: number;
  revertidas_para_fila?: number;
  novos_detalhados?: number;
  pendentes_detalhe?: number;
}

function useSyncTiny() {
  const queryClient = useQueryClient();
  const [syncing, setSyncing] = useState(false);

  const handleSyncTiny = async () => {
    setSyncing(true);
    try {
      const resp = await fetch(
        `${EXTERNAL_URL}/functions/v1/tiny-separacao?modulo=sync&max=150`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
        },
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as SyncTinyResponse;
      const total = json.total_na_fila ?? 0;
      const rev = json.revertidas_para_fila ?? 0;
      const novos = json.novos_detalhados ?? 0;
      const pend = json.pendentes_detalhe ?? 0;
      toast.success(
        `Fila atualizada: ${formatNumber(total)} na fila, ${formatNumber(rev)} voltaram, ${formatNumber(novos)} novos`,
        pend > 0
          ? { description: `Ainda faltam ${formatNumber(pend)} — clique em Atualizar novamente.` }
          : undefined,
      );
      await queryClient.invalidateQueries({ queryKey: ["separacao"] });
    } catch {
      toast.error("Não foi possível sincronizar agora");
    } finally {
      setSyncing(false);
    }
  };
  return { syncing, handleSyncTiny };
}

function AtualizarDoTinyButton() {
  const { syncing, handleSyncTiny } = useSyncTiny();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={handleSyncTiny}
      disabled={syncing}
      className="gap-2"
    >
      {syncing ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Sincronizando com o Tiny...
        </>
      ) : (
        <>
          <RefreshCw className="h-3.5 w-3.5" />
          Atualizar do Tiny
        </>
      )}
    </Button>
  );
}

// Força o processo do cron (aplica a TAG + APROVA no Tiny os pedidos Shopee em
// aberto) sob demanda, sem esperar os 5 min. Depois puxa a separação recém-criada
// pra fila do app (aprovar gera a separação no Tiny).
function useProcessarAbertos() {
  const queryClient = useQueryClient();
  const [rodando, setRodando] = useState(false);

  const handle = async () => {
    setRodando(true);
    try {
      const resp = await fetch(
        `${EXTERNAL_URL}/functions/v1/tiny-separacao?modulo=processar-abertos&canal=shopee`,
        { method: "POST", headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` } },
      );
      const d = (await resp.json().catch(() => ({}))) as {
        tags_aplicadas?: number; aprovados?: number; erro?: string; erros?: string[];
        abertos_no_tiny_live?: number; espelhados_na_hora?: number;
      };
      if (!resp.ok || d.erro) throw new Error(d.erro ?? `HTTP ${resp.status}`);
      const aprov = d.aprovados ?? 0;
      const tags = d.tags_aplicadas ?? 0;
      if (aprov === 0 && tags === 0) {
        // v33 da funcao: o botao agora CONFERE O TINY AO VIVO e espelha na hora
        // o que faltar. Se abertos_no_tiny_live=0, e zero MESMO (nao e atraso
        // do espelho). Se >0 e nada processou, sao pedidos que o proprio Tiny
        // ainda nao deixou processar (sem itens/forma de envio definida).
        const aoVivo = d.abertos_no_tiny_live;
        if (aoVivo === 0) {
          toast.info("Nenhum pedido em aberto no Tiny agora", {
            description: "Conferido ao vivo na API do Tiny. Se o pedido acabou de cair na Shopee, o próprio Tiny ainda não o importou.",
            duration: 8000,
          });
        } else {
          toast.info(`${aoVivo ?? "?"} pedido(s) em aberto no Tiny, nenhum processável agora`, {
            description: "Aguardando o Tiny completar os dados (itens/forma de envio). O robô tenta de novo a cada 5 min.",
            duration: 9000,
          });
        }
      } else {
        toast.success(
          `${formatNumber(aprov)} pedido(s) aprovado(s) · ${formatNumber(tags)} tag(s)`,
          d.erros?.length ? { description: `${d.erros.length} com erro (ver logs)` } : undefined,
        );
        // aprovar gera a separação no Tiny -> puxa pra fila do app
        await fetch(`${EXTERNAL_URL}/functions/v1/tiny-separacao?modulo=sync&max=150`,
          { method: "POST", headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` } });
      }
      await queryClient.invalidateQueries({ queryKey: ["separacao"] });
    } catch (e) {
      toast.error("Falha ao processar abertos", { description: (e as Error).message });
    } finally {
      setRodando(false);
    }
  };
  return { rodando, handle };
}

function ProcessarAbertosButton() {
  const { rodando, handle } = useProcessarAbertos();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={handle}
      disabled={rodando}
      className="gap-2"
      title="Aplica a tag e aprova no Tiny os pedidos Shopee em aberto AGORA, sem esperar o cron (5 min)."
    >
      {rodando ? (
        <>
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Processando abertos...
        </>
      ) : (
        <>
          <Zap className="h-3.5 w-3.5" />
          Processar abertos
        </>
      )}
    </Button>
  );
}

// Saúde do pipeline de etiquetas (salvaguarda pós-colapso do 9.9): quantos
// pedidos a despachar hoje, quantos já têm etiqueta pré-gerada no cache e
// quantos estão em erro. Fonte: view_etiquetas_saude (mesma do Discord).
interface SaudeEtiquetasRow {
  loja: string;
  a_despachar_hoje: number;
  elegiveis_total: number;
  com_etiqueta: number;
  aguardando_geracao: number;
  em_erro: number;
  geradas_30min: number;
}

interface RiscoCancelRow { loja: string; cancela_em: string; dias_para_cancelar: number; pedidos: number; aguardando_coleta: number; na_fila: number; valor: number }

// Risco de cancelamento automático (Shopee): arranjado e não coletado;
// cancela_em = ship_by + 3 dias (view_risco_cancelamento_resumo).
function useRiscoCancelResumo() {
  return useQuery({
    queryKey: ["separacao", "risco-cancelamento"],
    refetchInterval: 120_000,
    staleTime: 60_000,
    queryFn: async (): Promise<RiscoCancelRow[]> => {
      const { data, error } = await supabaseExternal
        .from("view_risco_cancelamento_resumo").select("*").lte("dias_para_cancelar", 1);
      if (error) throw error;
      return (data ?? []) as RiscoCancelRow[];
    },
  });
}

function useSaudeEtiquetas() {
  return useQuery({
    queryKey: ["separacao", "saude-etiquetas"],
    refetchInterval: 60_000,
    staleTime: 30_000,
    queryFn: async (): Promise<SaudeEtiquetasRow[]> => {
      const { data, error } = await supabaseExternal
        .from("view_etiquetas_saude").select("*").order("shop_id");
      if (error) throw error;
      return (data ?? []) as SaudeEtiquetasRow[];
    },
  });
}

function SaudeEtiquetasFaixa() {
  const riscoQ = useRiscoCancelResumo();
  const { data } = useSaudeEtiquetas();
  const linhas = data ?? [];
  if (linhas.length === 0) return null;
  const ritmo = linhas.reduce((a, b) => a + Number(b.geradas_30min), 0);
  const totalErro = linhas.reduce((a, b) => a + Number(b.em_erro), 0);
  const totalFila = linhas.reduce((a, b) => a + Number(b.aguardando_geracao) + Number(b.em_erro), 0);
  const parado = totalFila >= 25 && ritmo === 0;
  return (
    <Card className={cn("px-4 py-2.5", parado && "border-destructive")}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
          Etiquetas do dia
        </span>
        {linhas.map((l) => {
          const pct = l.elegiveis_total > 0 ? Math.round((Number(l.com_etiqueta) / Number(l.elegiveis_total)) * 100) : 100;
          return (
            <span key={l.loja} className="text-[12.5px] tabular-nums">
              <b>{l.loja}</b>: {formatNumber(l.a_despachar_hoje)} a despachar ·{" "}
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                {formatNumber(l.com_etiqueta)} prontas ({pct}%)
              </span>
              {" "}· <span className="text-amber-700 dark:text-amber-400">{formatNumber(l.aguardando_geracao)} gerando</span>
              {Number(l.em_erro) > 0 && (
                <> · <span className="font-semibold text-destructive">{formatNumber(l.em_erro)} em erro</span></>
              )}
            </span>
          );
        })}
        <span className={cn("text-[11.5px] ml-auto", parado ? "font-bold text-destructive" : "text-muted-foreground")}>
          {parado
            ? "⚠️ geração PARADA há 30 min — avise o financeiro/TI"
            : `ritmo: ${formatNumber(ritmo)} geradas/30min`}
        </span>
        {totalErro > 0 && !parado && (
          <span className="text-[11px] text-muted-foreground">
            (erros são retentados sozinhos; o watchdog avisa no Discord se travar)
          </span>
        )}
      </div>
      {(() => {
        const r = riscoQ.data ?? [];
        if (r.length === 0) return null;
        const hoje = r.filter((x) => Number(x.dias_para_cancelar) <= 0);
        const amanha = r.filter((x) => Number(x.dias_para_cancelar) === 1);
        const soma = (xs: RiscoCancelRow[], k: keyof RiscoCancelRow) => xs.reduce((a, b) => a + Number(b[k] ?? 0), 0);
        const bloco = (rot: string, xs: RiscoCancelRow[], urgente: boolean) => xs.length === 0 ? null : (
          <span className={cn("text-[12.5px] tabular-nums", urgente ? "font-bold text-destructive" : "text-amber-700 dark:text-amber-400")}>
            {rot}: <b>{formatNumber(soma(xs, "pedidos"))}</b> pedidos
            <span className="font-normal text-muted-foreground"> ({formatNumber(soma(xs, "aguardando_coleta"))} embalados aguardando coleta · {formatNumber(soma(xs, "na_fila"))} na fila · {formatBRL(soma(xs, "valor"))})</span>
          </span>
        );
        return (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 mt-1.5 pt-1.5 border-t border-border/60">
            <span className="text-[11px] font-bold uppercase tracking-wide text-destructive">⚠ Cancelamento automático Shopee</span>
            {bloco("Cancela HOJE", hoje, true)}
            {bloco("Cancela amanhã", amanha, false)}
            <span className="text-[11px] text-muted-foreground">pedido arranjado sem coleta até a data é cancelado — cobrar SPX / priorizar</span>
          </div>
        );
      })()}
    </Card>
  );
}

function SeparacaoTotaisCards() {
  const { data, isLoading, error } = useSeparacaoTotais();


  const cards = [
    {
      key: "aguardando",
      label: "Aguardando separação",
      value: data?.aguardando_separacao ?? 0,
      icon: Hourglass,
      bg: "bg-primary/[0.06] dark:bg-primary/10",
      text: "text-primary",
      border: "border-primary/20",
    },
    {
      key: "em_separacao",
      label: "Em separação",
      value: data?.em_separacao ?? 0,
      icon: Loader2,
      bg: "bg-amber-50 dark:bg-amber-950/30",
      text: "text-amber-700 dark:text-amber-300",
      border: "border-amber-200 dark:border-amber-900",
    },
    {
      key: "separadas_hoje",
      label: "Separadas hoje",
      value: data?.separadas_hoje ?? 0,
      icon: CheckCircle2,
      bg: "bg-green-50 dark:bg-green-950/30",
      text: "text-green-700 dark:text-green-300",
      border: "border-green-200 dark:border-green-900",
    },
    {
      key: "embaladas_hoje",
      label: "Embaladas hoje",
      value: data?.embaladas_hoje ?? 0,
      icon: Package,
      bg: "bg-emerald-50 dark:bg-emerald-950/40",
      text: "text-emerald-800 dark:text-emerald-300",
      border: "border-emerald-200 dark:border-emerald-900",
    },
  ];

  if (error) {
    return (
      <Card className="p-3 border-destructive text-destructive text-xs">
        Erro ao carregar totais: {(error as Error).message}
      </Card>
    );
  }

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-[14px]">
        {cards.map((c) => (
          <Card
            key={c.key}
            className={cn("p-4 border", c.bg, c.border)}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className={cn("text-[12px] font-semibold truncate", c.text)}>
                  {c.label}
                </p>
                {isLoading ? (
                  <Skeleton className="h-9 w-16 mt-1.5" />
                ) : (
                  <p className={cn("text-[34px] font-semibold tracking-[-0.035em] tabular-nums leading-none mt-1.5", c.text)}>
                    {formatNumber(c.value)}
                  </p>
                )}
              </div>
              <c.icon className={cn("h-5 w-5 shrink-0", c.text)} />
            </div>
          </Card>
        ))}
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Atualizado há {tempoRelativo(data?.atualizado_em ?? null)}
        </p>
        <AtualizarDoTinyButton />
      </div>
    </div>
  );
}

const ENVIO_HEADER: Record<
  string,
  { bg: string; text: string; label: string; icon?: boolean }
> = {
  ER: { bg: "#EF4444", text: "#FFFFFF", label: "ENTREGA RÁPIDA (ER) — PRIORIDADE", icon: true },
  SPX: { bg: "#EE4D2D", text: "#FFFFFF", label: "SHOPEE EXPRESS (SPX)" },
  ML: { bg: "#FFE600", text: "#111827", label: "MERCADO LIVRE (ML)" },
};

// Cor por quantidade de unidades por pedido (1un/2un/3un…) — ajuda a bancada a
// não confundir a quantidade na hora de embalar/imprimir. Escala fixa por nº.
function corUnidades(n: number): string {
  switch (n) {
    case 1: return "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200";
    case 2: return "bg-blue-500 text-white";
    case 3: return "bg-amber-500 text-white";
    case 4: return "bg-fuchsia-600 text-white";
    case 5: return "bg-emerald-600 text-white";
    default: return "bg-red-600 text-white";
  }
}
function UnBadge({ n, className }: { n: number; className?: string }) {
  const q = Number(n) || 1;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 font-mono font-bold tabular-nums leading-none",
        corUnidades(q),
        className,
      )}
      title={`${q} unidade${q === 1 ? "" : "s"} por pedido`}
    >
      {q}un
    </span>
  );
}

// ============ Prazo de despacho (ship_by_date) ============
// Diferença em DIAS (por data em São Paulo) entre o prazo de despacho e hoje.
// O ship_by_date é o fim do dia-limite (23:59 SP), então comparamos por DIA.
// Faixas EXCLUSIVAS do filtro de prazo (cada linha cai numa só).
const FAIXAS_PRAZO: Array<{ id: string; label: string; curto: string }> = [
  { id: "vencidos", label: "⚠ Vencidos", curto: "Vencidos" },
  { id: "0", label: "Vence hoje", curto: "Hoje" },
  { id: "1", label: "Amanhã", curto: "Amanhã" },
  { id: "2", label: "Em 2 dias", curto: "2d" },
  { id: "3", label: "Em 3 dias", curto: "3d" },
  { id: "5", label: "4 a 5 dias", curto: "4-5d" },
  { id: "mais", label: "6+ dias", curto: "6d+" },
  { id: "sem", label: "Sem prazo", curto: "s/ prazo" },
];
function faixaPrazo(dias: number | null): string {
  if (dias === null) return "sem";
  if (dias < 0) return "vencidos";
  if (dias <= 3) return String(dias);
  if (dias <= 5) return "5";
  return "mais";
}


type PrazoNivel = "vencido" | "hoje" | "amanha" | "proximo" | "ok";
function nivelPrazo(dias: number | null): PrazoNivel | null {
  if (dias === null) return null;
  if (dias < 0) return "vencido";
  if (dias === 0) return "hoje";
  if (dias === 1) return "amanha";
  if (dias <= 3) return "proximo";
  return "ok";
}

const PRAZO_ESTILO: Record<PrazoNivel, string> = {
  vencido: "bg-red-100 text-red-800 border-red-300 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800",
  hoje: "bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800",
  amanha: "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800",
  proximo: "bg-yellow-50 text-yellow-800 border-yellow-200 dark:bg-yellow-950/30 dark:text-yellow-300 dark:border-yellow-900",
  ok: "bg-muted text-muted-foreground border-transparent",
};

function fmtPrazoData(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit",
  });
}

// Selo do prazo de despacho, com cor de urgência.
function PrazoBadge({ iso, className }: { iso: string | null | undefined; className?: string }) {
  const dias = diasAtePrazo(iso);
  const nivel = nivelPrazo(dias);
  if (!iso || nivel === null) {
    return <span className={cn("text-[10px] text-muted-foreground", className)}>—</span>;
  }
  const rotulo =
    nivel === "vencido" ? `Vencido · ${fmtPrazoData(iso)}`
    : nivel === "hoje" ? `Hoje · ${fmtPrazoData(iso)}`
    : nivel === "amanha" ? `Amanhã · ${fmtPrazoData(iso)}`
    : fmtPrazoData(iso);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums whitespace-nowrap",
        PRAZO_ESTILO[nivel],
        className,
      )}
      title={`Prazo de despacho: ${new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`}
    >
      {(nivel === "vencido" || nivel === "hoje") && <AlertTriangle className="h-2.5 w-2.5" />}
      {rotulo}
    </span>
  );
}

// Chip de envio: filtro + contagem. Ativo assume a cor da transportadora.
function ChipEnvio({
  label,
  count,
  color,
  textColor,
  active,
  isER,
  onClick,
}: {
  label: string;
  count: number;
  color?: string;
  textColor?: string;
  active: boolean;
  isER?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const bg = color ?? "#0E1114";
  const fg = textColor ?? "#FFFFFF";
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex items-center gap-2 rounded-[9px] border pl-3.5 pr-2 py-[7px] text-[12.5px] font-semibold transition-[filter]",
        active ? "border-transparent hover:brightness-[.97]" : "bg-card text-secondary-foreground border-border hover:border-[#C9CFD8]",
      )}
      style={active ? { background: bg, color: fg } : undefined}
    >
      {isER && <Zap className="h-3 w-3" />}
      <span>{label}</span>
      <span
        className={cn(
          "rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold font-mono tabular-nums",
          !active && "bg-muted text-muted-foreground",
        )}
        style={active ? { background: "rgba(255,255,255,.22)" } : undefined}
      >
        {formatNumber(count)}
      </span>
    </button>
  );
}

function ProdutoFoto({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className="w-20 h-20 rounded-md bg-muted flex flex-col items-center justify-center text-muted-foreground shrink-0">
        <ImageOff className="h-5 w-5" />
        <span className="text-[9px] mt-0.5">sem foto</span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className="w-20 h-20 rounded-md object-cover bg-muted shrink-0"
    />
  );
}

// ============ Impressão helpers (compartilhados) ============

interface PedidoSepRow {
  separacao_id: number | null;
  tag_lote: string | null;
  numero_ecommerce: string | null;
  marca_canal: string | null;
  tipo_envio: string | null;
  sku_unico: string | null;
  venda_numero: string | null;
  ship_by_date?: string | null;
  days_to_ship?: number | null;
  embalado_em?: string | null;
  impresso_em?: string | null;
  falta_estoque_em?: string | null;
  falta_estoque_por?: string | null;
}

/** Qual LOJA Shopee — só faz sentido quando marcaToCanal() === "shopee". */
function marcaToLoja(m: string | null): "ottz" | "svl" | "tiktok" | null {
  if (!m) return null;
  const s = m.toLowerCase();
  // TikTok PRIMEIRO: o canal se chama "TikTok Shop l Bumi Pet" e casaria o
  // "bumi" da SVL logo abaixo, mandando pedido TikTok para a etiqueta Shopee.
  if (s.includes("tiktok")) return "tiktok";
  if (s.includes("ottz")) return "ottz";
  // "Bumi Pet [Shopee]" = a SVL renomeada no Tiny (mesmo shop 759046323).
  // Sem esta grafia o botão de imprimir morria com "TikTok não usa etiqueta"
  // e o fluxo por SKU pulava os lotes da SVL em silêncio.
  if (s.includes("svl") || s.includes("sevilla") || s.includes("bumi")) return "svl";
  return null;
}

/**
 * Qual MARKETPLACE — decide a rota de impressão (Shopee = ZPL pelo
 * shopee-sync-ads; ML = PDF pelo ml-etiqueta). Antes disso "Mercado Livre
 * (Ottz Pet)" casava o "ottz" do marcaToLoja e ia parar na rota da Shopee.
 */
/**
 * A etiqueta do ML sai pelo token da conta OTTZ. Os pedidos "[SVLL] Mercado
 * Livre" sao da segunda conta, que NAO esta integrada — a API do ML responde
 * 403 e nao ha o que fazer pelo app (tem que imprimir pelo painel do ML).
 * Saber disso aqui evita o operador clicar e tomar erro na bancada.
 */
function mlContaIntegrada(m: string | null): boolean {
  const s = (m ?? "").toLowerCase();
  return !(s.includes("svl") || s.includes("sevilla") || s.includes("bumi"));
}

function marcaToCanal(m: string | null): "shopee" | "mercadolivre" | "tiktok" | "outro" {
  if (!m) return "outro";
  const s = m.toLowerCase();
  if (s.includes("tiktok")) return "tiktok";
  if (s.includes("mercado livre") || s.includes("mercadolivre") || s.includes("meli")) {
    return "mercadolivre";
  }
  if (s.includes("shopee")) return "shopee";
  return "outro";
}

async function imprimirLoteApi(
  loja: "ottz" | "svl",
  tag: string,
  printerId: number,
  printerNome?: string,
  forcar = false,
): Promise<{ enviadas: number; jaPulados: number; impressos: string[] }> {
  const url =
    `${EXTERNAL_URL}/functions/v1/shopee-sync-ads` +
    `?modulo=imprimir&loja=${loja}&tag=${encodeURIComponent(tag)}&printer_id=${printerId}` +
    (forcar ? "&forcar=1" : "");
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
  });
  const data = (await resp.json().catch(() => ({}))) as ImprimirResponse;
  if (!resp.ok || data.erro) {
    toast.error(`Falha ao imprimir lote ${tag}`, {
      description: data.erro ?? `HTTP ${resp.status}`,
    });
    return { enviadas: 0, jaPulados: 0, impressos: [] };
  }
  // ok:false = nada saiu (ex.: mais de 50 pedidos da loja, etiqueta ainda não
  // gerada pela Shopee, todos já impressos). Antes virava toast de sucesso com 0.
  if (data.ok === false) {
    const jaPulados = data.ja_impressos_pulados ?? 0;
    const titulo = `Lote ${tag} · ${loja === "ottz" ? "Ottz" : "Bumi"}: nenhuma etiqueta impressa`;
    if (jaPulados > 0) toast.info(titulo, { description: data.mensagem ?? "Todos já tinham sido impressos.", duration: 8000 });
    else toast.warning(titulo, { description: data.mensagem ?? "O servidor não informou o motivo.", duration: 15000 });
    return { enviadas: 0, jaPulados, impressos: [] };
  }
  if ((data.etiquetas_prontas ?? 0) < (data.pedidos_no_lote ?? 0)) {
    toast.warning(
      `Lote ${tag}: ${data.etiquetas_enviadas} de ${data.pedidos_no_lote} etiquetas`,
      {
        description:
          data.aviso ?? "Alguns pedidos não tinham etiqueta pronta na Shopee.",
        duration: 10000,
      },
    );
  } else {
    toast.success(
      `Lote ${tag}: ${data.etiquetas_enviadas} etiqueta(s) enviadas`,
      { description: printerNome ?? "" },
    );
  }
  return { enviadas: data.etiquetas_enviadas ?? 0, jaPulados: data.ja_impressos_pulados ?? 0, impressos: data.pedidos_impressos ?? [] };
}

/**
 * O `imprimir` devolve assim que ENTREGA os jobs ao PrintNode — a impressora
 * ainda está trabalhando. Para a barra refletir a impressão de verdade, consulta
 * o PrintNode (confirmar-impressao, o mesmo módulo do cron) a cada 4 s até a
 * fila de jobs 'sent' zerar (ou 2 min). `impressas` = jobs confirmados nesta
 * espera; `pendentes` = ainda na fila.
 */
async function aguardarImpressora(
  onTick: (impressas: number, pendentes: number) => void,
  cancelado: () => boolean,
  maxMs = 120_000,
): Promise<void> {
  const inicio = Date.now();
  let impressas = 0;
  while (Date.now() - inicio < maxMs && !cancelado()) {
    try {
      const resp = await fetch(`${EXTERNAL_URL}/functions/v1/shopee-sync-ads?modulo=confirmar-impressao`, {
        headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
      });
      const d = (await resp.json().catch(() => ({}))) as { jobs_done?: number; jobs_ainda_sent?: number; nota?: string };
      impressas += d.jobs_done ?? 0;
      const pendentes = d.jobs_ainda_sent ?? 0;
      onTick(impressas, pendentes);
      if (pendentes === 0) return;
    } catch { /* tenta de novo */ }
    await new Promise((r) => setTimeout(r, 4000));
  }
}

async function imprimirPedidoApi(
  loja: "ottz" | "svl",
  orderSn: string,
  printerId: number,
  printerNome?: string,
) {
  const url =
    `${EXTERNAL_URL}/functions/v1/shopee-sync-ads` +
    `?modulo=imprimir&loja=${loja}&order_sn=${encodeURIComponent(orderSn)}&printer_id=${printerId}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
  });
  const data = (await resp.json().catch(() => ({}))) as ImprimirResponse;
  if (!resp.ok || data.erro) {
    toast.error(`Falha ao imprimir ${orderSn}`, {
      description: data.erro ?? `HTTP ${resp.status}`,
    });
    return;
  }
  if ((data.etiquetas_prontas ?? 0) < (data.pedidos_no_lote ?? 1)) {
    toast.warning(`Etiqueta ${orderSn} não estava pronta na Shopee`, {
      description: data.aviso ?? "Pedido não foi impresso.",
      duration: 10000,
    });
  } else {
    toast.success(`Etiqueta ${orderSn} enviada`, {
      description: printerNome ?? "",
    });
  }
}

/**
 * Etiqueta do Mercado Livre. Rota separada da Shopee de propósito: o ML entrega
 * PDF (o PrintNode imprime nativamente) e a Shopee entrega ZPL. Não há lote —
 * o ML dá uma etiqueta por envio, então aqui é sempre um pedido por vez.
 * O envio só tem etiqueta quando o ML libera (`ready_to_ship`). Antes disso a
 * função devolve 200 com `liberado: false` — é ESTADO do pedido, não erro do
 * app. (Era 409, e o monitor de erros da tela acusava "Runtime error" na
 * bancada por um pedido que o ML apenas ainda segura.) Continuamos aceitando
 * 409 para não depender da ordem do deploy front × função.
 */
async function imprimirPedidoMlApi(
  orderId: string,
  printerId: number,
  printerNome?: string,
): Promise<boolean> {
  const url =
    `${EXTERNAL_URL}/functions/v1/ml-etiqueta` +
    `?modulo=imprimir&order_id=${encodeURIComponent(orderId)}&printer_id=${printerId}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
  });
  const data = (await resp.json().catch(() => ({}))) as {
    erro?: string; enviado?: boolean; liberado?: boolean; motivo?: string;
    status?: string; substatus?: string; dica?: string;
  };
  if (resp.status === 409 || data.liberado === false) {
    toast.warning(`ML ${orderId}: envio ainda não liberado`, {
      description: data.dica ?? data.motivo ?? `status ${data.status ?? "?"}`,
      duration: 10000,
    });
    return false;
  }
  if (!resp.ok || data.erro) {
    toast.error(`Falha ao imprimir ML ${orderId}`, {
      description: data.erro ?? `HTTP ${resp.status}`,
    });
    return false;
  }
  if (data.enviado === false) {
    toast.warning(`ML ${orderId}: não foi para a impressora`, {
      description: data.motivo ?? "a impressora recusou o trabalho",
    });
    return false;
  }
  toast.success(`Etiqueta ML ${orderId} enviada`, { description: printerNome ?? "" });
  return true;
}

/**
 * TikTok: só a loja da ACZ ("TikTok Shop ACZ") está conectada ao app. A "TikTok
 * Shop l Bumi Pet" não autorizou o app — essa segue pelo painel do TikTok.
 */
function tiktokIntegrado(m: string | null): boolean {
  const s = (m ?? "").toLowerCase();
  return s.includes("tiktok") && s.includes("acz");
}

/**
 * Etiqueta do TikTok (09/dez/2026): o tiktok-etiqueta devolve o PDF 10×15 do
 * pacote; aqui ele vira ZPL (lib/pdfZpl, o mesmo das etiquetas da Amazon) e
 * volta para a função, que põe na fila da impressora e grava o mesmo controle
 * de impressão da Shopee e do ML (confirmação, preso, liberação do embalar).
 */
async function imprimirPedidoTiktokApi(
  orderId: string,
  printerId: number,
  printerNome?: string,
): Promise<boolean> {
  const base = `${EXTERNAL_URL}/functions/v1/tiktok-etiqueta`;
  const headers = { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}`, apikey: EXTERNAL_PUBLISHABLE_KEY };
  const resp = await fetch(`${base}?modulo=pdf&order_id=${encodeURIComponent(orderId)}`, { headers });
  const data = (await resp.json().catch(() => ({}))) as {
    erro?: string; liberado?: boolean; motivo?: string; status?: string;
    etiquetas?: { pacote: string; pdf_b64: string }[];
  };
  if (data.liberado === false) {
    toast.warning(`TikTok ${orderId}: etiqueta ainda não disponível`, { description: data.motivo ?? `status ${data.status ?? "?"}`, duration: 10000 });
    return false;
  }
  if (!resp.ok || data.erro || !data.etiquetas?.length) {
    toast.error(`Falha ao buscar a etiqueta TikTok ${orderId}`, { description: data.erro ?? `HTTP ${resp.status}` });
    return false;
  }
  let enviadas = 0;
  for (const e of data.etiquetas) {
    const bin = atob(e.pdf_b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const { zpl } = await pdfParaZpl(bytes);
    const zplB64 = btoa(unescape(encodeURIComponent(zpl)));
    const r = await fetch(`${base}?modulo=imprimir`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ order_id: orderId, printer_id: printerId, zpl_b64: zplB64 }),
    });
    const j = (await r.json().catch(() => ({}))) as { enviado?: boolean; motivo?: string; erro?: string };
    if (!r.ok || !j.enviado) {
      toast.error(`TikTok ${orderId}: não foi para a impressora`, { description: j.erro ?? j.motivo ?? `HTTP ${r.status}` });
      continue;
    }
    enviadas++;
  }
  if (enviadas === 0) return false;
  toast.success(`Etiqueta TikTok ${orderId} enviada`, { description: printerNome ?? "" });
  return true;
}

/**
 * Etiquetas do ML de uma lista de pedidos, uma a uma — o ML nao tem lote na API
 * (cada envio tem a sua etiqueta). Usado pelos dois caminhos da tela: o
 * botao do painel de lotes e o "Imprimir etiqueta" da fila (por SKU).
 * Pedidos da conta SVL sao contados a parte: a integracao e da conta Ottz.
 */
async function imprimirMlPedidos(
  pedidos: { numero_ecommerce: string; marca_canal: string | null }[],
  printerId: number,
  printerNome?: string,
): Promise<{ ok: number; semConta: number; okSns: string[] }> {
  let ok = 0, semConta = 0;
  const okSns: string[] = [];
  for (const p of pedidos) {
    const ehTiktok = marcaToCanal(p.marca_canal) === "tiktok";
    if (ehTiktok ? !tiktokIntegrado(p.marca_canal) : !mlContaIntegrada(p.marca_canal)) { semConta++; continue; }
    try {
      const foi = ehTiktok
        ? await imprimirPedidoTiktokApi(p.numero_ecommerce, printerId, printerNome)
        : await imprimirPedidoMlApi(p.numero_ecommerce, printerId, printerNome);
      if (foi) { ok++; okSns.push(p.numero_ecommerce); }
    } catch {
      /* imprimirPedidoMlApi ja avisa o operador; segue para o proximo */
    }
  }
  return { ok, semConta, okSns };
}

// ============ Pedidos individuais expandidos (por SKU) ============

interface PedidosDoSkuProps {
  sku: string | null;
  tipoEnvio: string | null;
  tagSugerida: string | null;
  imprimindoKey: string | null;
  embalandoKey: string | null;
  onImprimir: (p: PedidoSepRow) => void;
  onEmbalar: (p: PedidoSepRow, forcado?: { nome: string; motivo: string }) => void;
  estadosPorSep?: Map<number, EstadoImpressao>;
  /** separacao_id dos pedidos ML Flex (selo na linha do pedido). */
  flexSeps?: Set<number>;
  /** filtro ML Flex ligado: mostra só os pedidos Flex da linha. */
  soFlex?: boolean;
}

function PedidosDoSku({
  sku,
  tipoEnvio,
  tagSugerida,
  imprimindoKey,
  embalandoKey,
  onImprimir,
  onEmbalar,
  estadosPorSep,
  flexSeps,
  soFlex,
}: PedidosDoSkuProps) {
  const qc = useQueryClient();
  const novo = useContext(VisualNovoSep);
  const [forcar, setForcar] = useState<PedidoSepRow | null>(null);
  const { perfil } = usePerfil();
  const obsQ = useObsSeparacao();
  const [reportando, setReportando] = useState<number | null>(null);
  const [alvoFalta, setAlvoFalta] = useState<AlvoFalta | null>(null);
  const [alvoPeso, setAlvoPeso] = useState<AlvoExcesso | null>(null);

  /**
   * Reportar falta de estoque: abre o FaltaEstoqueDialog (confirmação com o
   * saldo do Tiny; produto simples zera o Geral, kit pergunta o componente).
   * Backend: separacao-falta v6 — separada da tiny-separacao de propósito.
   */
  function reportarFalta(p: PedidoSepRow) {
    if (p.separacao_id == null) { toast.error("Sem separacao_id"); return; }
    setReportando(p.separacao_id);
    setAlvoFalta({
      filtro: `separacao_id=${p.separacao_id}`,
      rotulo: `Pedido ${p.numero_ecommerce ?? p.separacao_id} · SKU ${p.sku_unico ?? "?"}`,
      sku: p.sku_unico ?? null,
      via: "menu_pedido",
      log: { order_sn: p.numero_ecommerce, separacao_id: p.separacao_id },
    });
  }
  const { data, isLoading, error } = useQuery({
    queryKey: ["separacao", "view_separacao_pedidos", sku, tipoEnvio, tagSugerida],
    enabled: !!sku,
    queryFn: async () => {
      let q = supabaseExternal.from("view_separacao_pedidos").select("*");
      // a linha é sku·envio·qtd (tag_sugerida). Filtrar só por sku+envio
      // mistura pedidos de quantidades diferentes no drill-down (pedido de
      // 1un aparecendo dentro do grupo de 2un).
      if (tagSugerida) {
        q = q.eq("tag_sugerida", tagSugerida);
      } else {
        if (sku) q = q.eq("sku_unico", sku);
        if (tipoEnvio) q = q.eq("tipo_envio", tipoEnvio);
      }
      const { data: d, error: e } = await q.limit(1000);
      if (e) throw e;
      return (d ?? []) as PedidoSepRow[];
    },
  });

  if (isLoading) {
    return (
      <div className="pl-8 py-2">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="pl-8 py-2 text-xs text-destructive">
        Erro: {(error as Error).message}
      </div>
    );
  }
  const pedidos = (data ?? []).filter((p) => !soFlex || (p.separacao_id != null && !!flexSeps?.has(p.separacao_id)));
  if (pedidos.length === 0) {
    return (
      <div className="pl-8 py-2 text-xs text-muted-foreground">
        Nenhum pedido encontrado.
      </div>
    );
  }
  if (novo) {
    const cols = "minmax(150px,1.3fr) minmax(110px,1fr) 100px 90px minmax(150px,1fr) 40px";
    const obsDe = (p: PedidoSepRow) => obsQ.data?.get(`pedido|${p.separacao_id}`);
    return (
      <div style={{ overflowX: "auto" }}>
        <FaltaEstoqueDialog
          alvo={alvoFalta}
          por={perfil?.nome ?? null}
          onClose={() => { setAlvoFalta(null); setReportando(null); }}
          onFeito={() => { void qc.invalidateQueries({ queryKey: ["separacao"] }); }}
        />
        <ExcessoPesoDialog alvo={alvoPeso} onClose={() => setAlvoPeso(null)} />
        <div style={{ minWidth: 660 }}>
          <div style={{ display: "grid", gridTemplateColumns: cols, gap: 10, padding: "6px 10px", background: "var(--pm-s2)", borderRadius: 8, fontSize: 11, color: "var(--pm-t3)", fontWeight: 500 }}>
            <span>Pedido</span><span>Loja</span><span>Prazo</span><span>TAG</span><span>Impressão</span><span />
          </div>
          {pedidos.map((p, i) => {
            const loja = marcaToLoja(p.marca_canal);
            const canal = marcaToCanal(p.marca_canal);
            const mlNaoIntegrado = canal === "mercadolivre" && !mlContaIntegrada(p.marca_canal);
            const ttNaoIntegrado = canal === "tiktok" && !tiktokIntegrado(p.marca_canal);
            const semEtiqueta = ttNaoIntegrado || canal === "outro" || mlNaoIntegrado || (canal === "shopee" && (loja === null || loja === "tiktok"));
            const key = `ped:${p.numero_ecommerce}`;
            const ocupado = imprimindoKey === key || embalandoKey === key || reportando === p.separacao_id;
            const estado: EstadoImpressao = p.separacao_id != null ? (estadosPorSep?.get(p.separacao_id) ?? "ausente") : "ausente";
            const liberado = estado === "done" || estado === "forcado";
            const imp = estado === "done" ? { t: "✓ confirmada", c: "var(--pm-g)" }
              : estado === "forcado" ? { t: "✓ forçada", c: "var(--pm-g)" }
              : estado === "sent" ? { t: "enviada · sem confirmação", c: "var(--pm-am)" }
              : estado === "error" ? { t: "erro na impressão", c: "var(--pm-r)" }
              : { t: semEtiqueta ? (ttNaoIntegrado ? "etiqueta pelo TikTok" : mlNaoIntegrado ? "pelo painel do ML" : "sem etiqueta pelo app") : "sem etiqueta", c: "var(--pm-t3)" };
            const dias = diasAtePrazo(p.ship_by_date);
            const prazo = !p.ship_by_date || dias === null ? "—" : dias < 0 ? `venceu ${fmtPrazoData(p.ship_by_date)}` : dias === 0 ? "hoje" : dias === 1 ? "amanhã" : fmtPrazoData(p.ship_by_date);
            const logo = canal === "mercadolivre" ? LOGO.mercadolivre : canal === "tiktok" ? LOGO.tiktok : canal === "shopee" ? LOGO.shopee : null;
            const obs = obsDe(p);
            const flex = p.separacao_id != null && !!flexSeps?.has(p.separacao_id);
            const menu: ItemMenu[] = [
              {
                t: ttNaoIntegrado ? "Etiqueta: TikTok da Bumi, use o painel do TikTok" : mlNaoIntegrado ? "Etiqueta: conta SVL, use o painel do ML" : "Imprimir só este",
                disabled: semEtiqueta || imprimindoKey !== null, onClick: () => onImprimir(p),
              },
              { t: "Marcar este embalado", sub: liberado ? undefined : estado === "sent" ? "aguardando a impressora" : "imprima antes", disabled: !liberado || embalandoKey !== null, onClick: () => onEmbalar(p) },
              { t: "Reportar falta de estoque…", disabled: reportando !== null || p.separacao_id == null, onClick: () => reportarFalta(p) },
              {
                t: "Reportar excesso de peso…", sub: "passou do peso do canal", disabled: p.separacao_id == null,
                onClick: () => { const id = p.separacao_id; if (id != null) setAlvoPeso({ rotulo: `pedido ${p.numero_ecommerce ?? id}`, ids: async () => [id] }); },
              },
              ...(p.falta_estoque_em && p.sku_unico ? [{
                t: "Estoque voltou", sub: "desfaz o balanço 0 no Tiny",
                onClick: () => { void desfazerZeramento(String(p.sku_unico), perfil?.nome ?? null).then((ok) => { if (ok) void qc.invalidateQueries({ queryKey: ["separacao"] }); }); },
              }] : []),
              {
                t: obs ? "Editar observação…" : "Observação…", disabled: p.separacao_id == null,
                onClick: () => {
                  const chave = String(p.separacao_id);
                  void editarObsSeparacao("pedido", chave, obs?.texto, perfil?.nome ?? null)
                    .then((mudou) => { if (mudou) void qc.invalidateQueries({ queryKey: ["separacao", "obs"] }); });
                },
              },
              ...(!liberado ? [{ t: "Forçar embalar este…", sub: "sem confirmação da impressora", perigo: true, disabled: embalandoKey !== null, onClick: () => setForcar(p) }] : []),
            ];
            return (
              <div key={`${p.numero_ecommerce}-${i}`} style={{ display: "grid", gridTemplateColumns: cols, gap: 10, alignItems: "center", padding: "5px 10px", borderTop: i ? "1px solid var(--pm-b)" : undefined, fontSize: 12 }}>
                <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span style={MONO}>{p.numero_ecommerce ?? "—"}</span>
                    {flex && <span style={{ fontSize: 10.5, fontWeight: 600, padding: "0 6px", borderRadius: 5, background: "var(--pm-ams)", color: "var(--pm-am)" }}>Flex</span>}
                    {p.falta_estoque_em && <span style={{ fontSize: 10.5, fontWeight: 600, padding: "0 6px", borderRadius: 5, background: "var(--pm-rs)", color: "var(--pm-r)" }} title={p.falta_estoque_por ? `por ${p.falta_estoque_por}` : undefined}>sem estoque</span>}
                  </span>
                  {obs && <ObsLinha obs={obs} />}
                </span>
                <span style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
                  {logo && <span style={{ display: "inline-block", width: 13, height: 13, borderRadius: 3, background: `#fff url(${logo}) center/contain no-repeat`, flex: "none" }} />}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{rotuloCanal(p.marca_canal)}</span>
                </span>
                <span style={{ color: dias !== null && dias < 0 ? "var(--pm-r)" : "var(--pm-t2)", fontWeight: dias !== null && dias <= 0 ? 600 : 400 }}>{prazo}</span>
                <span style={{ ...MONO, color: "var(--pm-t2)" }}>{p.tag_lote ?? "—"}</span>
                <span style={{ fontWeight: 600, color: imp.c }}>{imp.t}</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" title="Ações do pedido" disabled={ocupado} style={{ width: 32, height: 32, borderRadius: 8, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-t2)" }}>
                      {ocupado ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MoreVertical className="h-3.5 w-3.5" />}
                    </button>
                  </DropdownMenuTrigger>
                  <MenuItens itens={menu} largura={240} />
                </DropdownMenu>
              </div>
            );
          })}
        </div>
        <ForcarEmbalarDialog
          open={forcar !== null}
          titulo={`Forçar embalar o pedido ${forcar?.numero_ecommerce ?? ""}?`}
          descricao={<>A impressão deste pedido não foi confirmada{forcar?.tag_lote ? ` (lote ${forcar.tag_lote})` : ""}. Ele fica como “embalado forçado”, com seu nome e o motivo.</>}
          loading={embalandoKey === `ped:${forcar?.numero_ecommerce}`}
          onCancel={() => setForcar(null)}
          onConfirm={(nome, motivo) => { if (forcar) onEmbalar(forcar, { nome, motivo }); setForcar(null); }}
        />
      </div>
    );
  }

  return (
    <div className="ml-8 mt-1 mb-2 border-l-2 border-muted pl-3">
      <FaltaEstoqueDialog
        alvo={alvoFalta}
        por={perfil?.nome ?? null}
        onClose={() => { setAlvoFalta(null); setReportando(null); }}
        onFeito={() => { void qc.invalidateQueries({ queryKey: ["separacao"] }); }}
      />
      <table className="w-full text-xs">
        <thead className="text-[10px] uppercase text-muted-foreground">
          <tr className="border-b">
            <th className="w-7 py-1"></th>
            <th className="text-left py-1 pr-2 font-medium">Pedido</th>
            <th className="text-left py-1 pr-2 font-medium">Canal</th>
            <th className="text-left py-1 pr-2 font-medium">Prazo despacho</th>
            <th className="text-left py-1 pr-2 font-medium">Lote</th>
            <th className="text-left py-1 pr-2 font-medium">Impressão</th>
          </tr>
        </thead>
        <tbody>
          {pedidos.map((p, i) => {
            const loja = marcaToLoja(p.marca_canal);
            const canal = marcaToCanal(p.marca_canal);
            const isTiktok = canal === "tiktok" && !tiktokIntegrado(p.marca_canal);
            // Canal que o app não sabe etiquetar (Temu, etc.) — botão desligado
            // em vez de deixar clicar e falhar na cara do operador.
            const mlNaoIntegrado = canal === "mercadolivre" && !mlContaIntegrada(p.marca_canal);
            const semEtiqueta = isTiktok || canal === "outro" || mlNaoIntegrado ||
              (canal === "shopee" && (loja === null || loja === "tiktok"));
            const key = `ped:${p.numero_ecommerce}`;
            const busyImp = imprimindoKey === key;
            const busyEmb = embalandoKey === key;
            const estado: EstadoImpressao =
              p.separacao_id != null
                ? (estadosPorSep?.get(p.separacao_id) ?? "ausente")
                : "ausente";
            const liberado = estado === "done" || estado === "forcado";
            const aguardando = estado === "sent";
            const bloqueado = estado === "error" || estado === "ausente";
            return (
              <tr key={`${p.numero_ecommerce}-${i}`} className="border-b last:border-0">
                {/* Menu de ações à esquerda, como no Tiny — as ações saíram da
                    coluna da direita para cá (pedido do dono, 24/ago). */}
                <td className="py-1 pr-1 w-7">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 w-6 p-0"
                        disabled={busyImp || busyEmb || reportando === p.separacao_id}
                        title="Ações do pedido"
                      >
                        {busyImp || busyEmb || reportando === p.separacao_id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <MoreVertical className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-60">
                      <DropdownMenuItem
                        disabled={semEtiqueta || imprimindoKey !== null}
                        onClick={() => onImprimir(p)}
                      >
                        <Printer className="h-3.5 w-3.5 mr-2" />
                        {isTiktok
                          ? "Etiqueta (TikTok da Bumi — use o painel)"
                          : mlNaoIntegrado
                            ? "Etiqueta (conta SVL — use o painel ML)"
                            : canal === "mercadolivre"
                              ? "Imprimir etiqueta (ML)"
                              : "Imprimir etiqueta"}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!liberado || embalandoKey !== null}
                        onClick={() => onEmbalar(p)}
                      >
                        <Package className="h-3.5 w-3.5 mr-2" />
                        {liberado
                          ? "Marcar embalado"
                          : aguardando
                            ? "Embalado — aguardando impressão"
                            : "Embalado — imprima antes"}
                      </DropdownMenuItem>
                      {bloqueado && (
                        <DropdownMenuItem
                          disabled={embalandoKey !== null}
                          onClick={() => setForcar(p)}
                          className="text-destructive focus:text-destructive"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 mr-2" />
                          Forçar embalado…
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={reportando !== null || p.separacao_id == null}
                        onClick={() => void reportarFalta(p)}
                        className="text-amber-700 dark:text-amber-400 focus:text-amber-700"
                      >
                        <PackageX className="h-3.5 w-3.5 mr-2" />
                        Reportar falta de estoque
                      </DropdownMenuItem>
                      {p.falta_estoque_em && p.sku_unico ? (
                        <DropdownMenuItem
                          onClick={() => {
                            void desfazerZeramento(String(p.sku_unico), perfil?.nome ?? null)
                              .then((ok) => { if (ok) void qc.invalidateQueries({ queryKey: ["separacao"] }); });
                          }}
                        >
                          <PackageCheck className="h-3.5 w-3.5 mr-2" />
                          Estoque voltou (desfazer balanço no Tiny)
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        disabled={p.separacao_id == null}
                        onClick={() => {
                          const chave = String(p.separacao_id);
                          void editarObsSeparacao("pedido", chave,
                            obsQ.data?.get(`pedido|${chave}`)?.texto, perfil?.nome ?? null,
                          ).then((mudou) => { if (mudou) void qc.invalidateQueries({ queryKey: ["separacao", "obs"] }); });
                        }}
                      >
                        <StickyNote className="h-3.5 w-3.5 mr-2" />
                        {obsQ.data?.get(`pedido|${p.separacao_id}`) ? "Editar observação…" : "Adicionar observação…"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
                <td className="py-1 pr-2 font-mono">
                  <div className="flex flex-col gap-0.5">
                  <span className="inline-flex items-center gap-1.5">
                    {p.numero_ecommerce ?? "—"}
                    {p.separacao_id != null && flexSeps?.has(p.separacao_id) && (
                      <span
                        className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-900 dark:bg-yellow-950/40 dark:text-yellow-300 font-sans font-semibold"
                        title="Mercado Livre Flex — sai no mesmo dia pelo entregador do Flex"
                      >
                        <Zap className="h-2.5 w-2.5" /> Flex
                      </span>
                    )}
                    {p.falta_estoque_em && (
                      <span
                        className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 font-sans"
                        title={`Falta de estoque reportada${p.falta_estoque_por ? ` por ${p.falta_estoque_por}` : ""}`}
                      >
                        <PackageX className="h-2.5 w-2.5" /> sem estoque
                      </span>
                    )}
                  </span>
                  <ObsLinha obs={obsQ.data?.get(`pedido|${p.separacao_id}`)} />
                  </div>
                </td>
                <td className="py-1 pr-2">
                  <span
                    className={cn(
                      "text-[10px] px-1.5 py-0.5 rounded",
                      isTiktok
                        ? "bg-black text-white"
                        : canal === "mercadolivre"
                          ? "bg-yellow-100 text-yellow-900 dark:bg-yellow-950/40 dark:text-yellow-300"
                          : loja === "svl"
                            ? "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                            : "bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300",
                    )}
                  >
                    {rotuloCanal(p.marca_canal)}
                  </span>
                </td>
                <td className="py-1 pr-2">
                  <PrazoBadge iso={p.ship_by_date} />
                </td>
                <td className="py-1 pr-2 font-mono">{p.tag_lote ?? "—"}</td>
                <td className="py-1 pr-2">
                  {estado === "done" && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300">
                      <Check className="h-2.5 w-2.5" /> impresso
                    </span>
                  )}
                  {estado === "forcado" && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300">
                      <Check className="h-2.5 w-2.5" /> forçado
                    </span>
                  )}
                  {estado === "sent" && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                      <Hourglass className="h-2.5 w-2.5" /> aguardando
                    </span>
                  )}
                  {estado === "error" && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300">
                      <AlertTriangle className="h-2.5 w-2.5" /> erro
                    </span>
                  )}
                  {estado === "ausente" && (
                    <span className="text-[10px] text-muted-foreground">sem impressão</span>
                  )}
                </td>
                              </tr>
            );
          })}
        </tbody>
      </table>
      <ForcarEmbalarDialog
        open={forcar !== null}
        titulo={`Forçar embalado do pedido ${forcar?.numero_ecommerce ?? ""}`}
        descricao={
          <p>
            A impressão deste pedido não foi confirmada
            {forcar?.tag_lote ? (
              <> (lote <span className="font-mono">{forcar.tag_lote}</span>)</>
            ) : null}
            . Ao confirmar, ele será marcado como embalado no Tiny mesmo sem
            confirmação de etiqueta.
          </p>
        }
        loading={embalandoKey === `ped:${forcar?.numero_ecommerce}`}
        onCancel={() => setForcar(null)}
        onConfirm={(nome, motivo) => {
          if (forcar) onEmbalar(forcar, { nome, motivo });
          setForcar(null);
        }}
      />
    </div>
  );
}

// ============ Etiqueta identificadora do lote (ZPL) ============

const STORAGE_IDENT = "separacao.identificadorLote";

// ============ Lotes do dia panel ============

interface LotesDoDiaProps {
  printerId: number;
  setPrinterId: (id: number) => void;
  impressoras: Impressora[];
  loadingImpressoras: boolean;
  impressoraSelecionada: Impressora | undefined;
  /** aba própria "Lotes do dia" (visual novo): já abre expandido */
  abertoInicial?: boolean;
}

function LotesDoDia({
  printerId,
  setPrinterId,
  impressoras,
  loadingImpressoras,
  impressoraSelecionada,
  abertoInicial,
}: LotesDoDiaProps) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const { data: lotes, isLoading, error } = useTagsDoDia();
  const [ajudaAberta, setAjudaAberta] = useState(false);
  // Recolhido por definição (pedido do dono, 24/ago): a tela abre direto na
  // fila; o painel expande no clique quando o operador precisa dele.
  const [corpoAberto, setCorpoAberto] = useState(!!abertoInicial);
  const [confirmar, setConfirmar] = useState<TagLoteRow | null>(null);
  const [embalando, setEmbalando] = useState<string | null>(null);
  const [imprimindo, setImprimindo] = useState<string | null>(null);
  const [lojaPorTag, setLojaPorTag] = useState<Record<string, "ottz" | "svl">>({});
  const [imprimindoIdent, setImprimindoIdent] = useState<string | null>(null);
  const [selLotes, setSelLotes] = useState<Set<string>>(new Set());
  const [embalandoLote, setEmbalandoLote] = useState(false);
  const [reportandoFalta, setReportandoFalta] = useState<string | null>(null);
  const [alvoFalta, setAlvoFalta] = useState<AlvoFalta | null>(null);
  const [alvoPeso, setAlvoPeso] = useState<AlvoExcesso | null>(null);
  const obsQ = useObsSeparacao();

  /**
   * Reportar falta de estoque do LOTE inteiro: marcador "FALTA ESTOQUE" em
   * cada pedido ainda na fila + UM aviso agregado no Discord (separacao-falta
   * v2, modo ?tag=). Evita o um-por-um quando a prateleira está vazia.
   */
  function reportarFaltaLote(lote: TagLoteRow) {
    setReportandoFalta(lote.tag);
    setAlvoFalta({
      filtro: `tag=${encodeURIComponent(lote.tag)}`,
      rotulo: `Lote ${lote.tag} · ${lote.sku ?? "?"} · ${lote.qtd_pedidos} pedido(s)`,
      sku: lote.sku ?? null,
      via: "menu_lote",
      log: { tag: lote.tag },
    });
  }
  const [identificadorAtivo, setIdentificadorAtivo] = useState<boolean>(() => {
    try { return localStorage.getItem(STORAGE_IDENT) === "1"; } catch { return false; }
  });

  // Imprime a etiqueta identificadora de UM lote (ZPL cru via fulfillment-inbound
  // -> PrintNode). No modo automático pula lote de 1 pedido (não faz sentido).
  const [msgLote, setMsgLote] = useState<string | null>(null);

  async function imprimirIdentificador(lote: TagLoteRow, opts?: { auto?: boolean }) {
    if (opts?.auto && lote.qtd_pedidos < 2) return; // evita piscar o spinner à toa
    setImprimindoIdent(lote.tag);
    try {
      await imprimirIdentificadorApi(lote, printerId, opts);
    } finally {
      setImprimindoIdent(null);
    }
  }

  function lojaDoLote(lote: TagLoteRow): "ottz" | "svl" {
    if (lojaPorTag[lote.tag]) return lojaPorTag[lote.tag];
    const g = (lote.grupo_origem ?? "").toLowerCase();
    if (g.includes("svl") || g.includes("sevilla")) return "svl";
    return "ottz";
  }

  /**
   * Etiquetas de um lote do MERCADO LIVRE, pedido a pedido.
   *
   * A Shopee entrega o lote inteiro numa chamada (ZPL de N etiquetas). O ML nao
   * tem lote: cada envio tem a sua etiqueta (PDF), entao aqui e um laco. Sem
   * isso o botao "Imprimir" do painel de lotes mandava TUDO para a rota da
   * Shopee, que filtra por marca_canal e simplesmente ignorava os pedidos do ML
   * — o lote saia vazio e a bancada ficava sem etiqueta, sem erro visivel.
   */
  async function imprimirLoteMl(tag: string, pedidos: { numero_ecommerce: string; marca_canal: string | null }[]) {
    const { ok, semConta } = await imprimirMlPedidos(pedidos, printerId, impressoraSelecionada?.nome);
    if (ok > 0) {
      void registrarSeparacaoLog({
        evento: "etiqueta_impressa", usuario: perfil?.nome ?? null,
        tag, detalhe: { canal: "mercadolivre", enviadas: ok, via: "lote-ml" },
      });
    }
    if (semConta > 0) {
      toast.warning(`${semConta} pedido(s) da conta SVL do ML nao saem pelo app`, {
        description: "A integracao e da conta Ottz. Imprima esses pelo painel do ML.",
        duration: 10000,
      });
    }
    return ok;
  }

  async function imprimirLote(lote: TagLoteRow, forcar = false) {
    if (imprimindo) return;
    setImprimindo(lote.tag);
    try {
      // Um lote pode ter pedidos do ML (a fila mistura os canais). Descobrimos a
      // composicao ANTES de escolher a rota — o canal esta no pedido, nao no lote.
      const { data: pedsLote } = await supabaseExternal
        .from("separacao_tiny")
        .select("numero_ecommerce, marca_canal")
        .eq("tag_lote", lote.tag);
      const lista = (pedsLote ?? []).filter(
        (p): p is { numero_ecommerce: string; marca_canal: string | null } =>
          typeof p.numero_ecommerce === "string" && p.numero_ecommerce.length > 5,
      );
      const doMl = lista.filter((p) => marcaToCanal(p.marca_canal) === "mercadolivre");
      const daShopee = lista.filter((p) => marcaToCanal(p.marca_canal) === "shopee");

      if (doMl.length > 0) {
        const impressas = await imprimirLoteMl(lote.tag, doMl);
        if (daShopee.length === 0) {
          if (impressas > 0) {
            toast.success(`Lote ${lote.tag}: ${impressas} etiqueta(s) do Mercado Livre enviadas`, {
              description: impressoraSelecionada?.nome ?? "",
            });
            if (identificadorAtivo) await imprimirIdentificador(lote, forcar ? {} : { auto: true });
          }
          await qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
          return;
        }
        // lote misto: as do ML ja sairam, segue para as da Shopee abaixo
      }

      // A TAG pode ter pedidos das DUAS lojas (a fila junta Ottz e Bumi na mesma
      // linha) e a Shopee imprime por loja: uma chamada por loja presente, e a
      // identificadora só depois da última. Antes saía só a loja "do lote".
      const lojasNoLote = Array.from(new Set(
        daShopee.map((p) => marcaToLoja(p.marca_canal)).filter((l): l is "ottz" | "svl" => l === "ottz" || l === "svl"),
      ));
      const lojas: ("ottz" | "svl")[] = lojasNoLote.length > 0 ? lojasNoLote : [lojaDoLote(lote)];
      let loteImpresso = false;
      for (const loja of lojas) {
      const url =
        `${EXTERNAL_URL}/functions/v1/shopee-sync-ads` +
        `?modulo=imprimir&loja=${loja}` +
        `&tag=${encodeURIComponent(lote.tag)}` +
        `&printer_id=${printerId}` +
        (forcar ? `&forcar=1` : ``);
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
      });
      const data = (await resp.json().catch(() => ({}))) as ImprimirResponse;
      if (!resp.ok || data.erro) {
        toast.error(`Erro ao imprimir (${loja === "ottz" ? "Ottz" : "Bumi"})`, {
          description: data.erro ?? `HTTP ${resp.status}`,
        });
        continue;
      }
      if (data.ok === false) {
        const titulo = `Lote ${lote.tag} · ${loja === "ottz" ? "Ottz" : "Bumi"}: nenhuma etiqueta impressa`;
        if ((data.ja_impressos_pulados ?? 0) > 0) {
          loteImpresso = true;
          toast.info(titulo, { description: data.mensagem ?? "Todos já tinham sido impressos.", duration: 8000 });
        } else {
          toast.warning(titulo, { description: data.mensagem ?? "O servidor não informou o motivo.", duration: 15000 });
        }
        continue;
      }
      if (data.etiquetas_prontas < data.pedidos_no_lote) {
        toast.warning(
          `Lote ${data.tag} · ${loja === "ottz" ? "Ottz" : "Bumi"}: ${data.etiquetas_enviadas} de ${data.pedidos_no_lote} etiquetas`,
          {
            description:
              data.aviso ??
              "Alguns pedidos não tinham etiqueta pronta na Shopee e não foram impressos.",
            duration: 10000,
          },
        );
      } else {
        toast.success(
          `Lote ${data.tag} · ${loja === "ottz" ? "Ottz" : "Bumi"} enviado para impressão (${data.etiquetas_enviadas} etiquetas)`,
          { description: impressoraSelecionada?.nome ?? "" },
        );
      }
      if ((data.etiquetas_enviadas ?? 0) > 0) {
        void registrarSeparacaoLog({
          evento: "etiqueta_impressa", usuario: perfil?.nome ?? null,
          tag: lote.tag, sku: lote.sku,
          detalhe: { loja, enviadas: data.etiquetas_enviadas, forcar, via: "lote" },
        });
      }
      if ((data.etiquetas_enviadas ?? 0) > 0 || (data.ja_impressos_pulados ?? 0) > 0) loteImpresso = true;
      }
      // Etiqueta identificadora junto do lote (se ligado e teve envio).
      // AWAIT (não void): como é um job SEPARADO no PrintNode, disparar em segundo
      // plano corria com o envio — a identificadora saía no meio/antes ou se perdia.
      // Await garante que ela entre na fila DEPOIS das etiquetas de envio do lote.
      // Normal: modo auto (com dedup de 60s contra a duplicada). Reimpressão
      // forçada: deliberada, SEM dedup (o operador quer o controle na pilha).
      // Identificadora quando o lote foi impresso AGORA (enviadas>0) OU já estava
      // todo impresso (ja_impressos_pulados>0 — o v51 pulou etiquetas já enviadas).
      // Nos dois casos o lote está pronto e merece o controle. Conta pela TAG.
      if (identificadorAtivo && loteImpresso) {
        await imprimirIdentificador(lote, forcar ? {} : { auto: true });
      }
      await qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
    } catch (e) {
      toast.error("Erro ao imprimir", { description: (e as Error).message });
    } finally {
      setImprimindo(null);
    }
  }

  async function marcarEmbalado(lote: TagLoteRow) {
    setEmbalando(lote.tag);
    try {
      // v41: marca no sistema na hora; o Tiny recebe pela fila (embalar-fila).
      const r = await embalarNoSistema({ tag: lote.tag, por: perfil?.nome ?? null });
      if (r.marcados === 0) {
        toast.error("Nenhum pedido deste lote teve etiqueta impressa e confirmada", {
          description: "Imprima as etiquetas e aguarde a confirmação, ou use o forçar no pedido.",
        });
        return;
      }
      const data = { tag: lote.tag, embaladas: r.marcados, total: r.total,
        erros: r.bloqueados.length ? [`${r.bloqueados.length} sem impressão confirmada (ficaram na fila)`] : [] };
      if (data.erros && data.erros.length > 0) {
        toast.warning(
          `${data.embaladas} de ${data.total} embalados — ${data.erros.length} erro(s)`,
          { description: JSON.stringify(data.erros).slice(0, 200) },
        );
      } else {
        toast.success(
          `${data.embaladas} de ${data.total} pedidos marcados como embalados`,
          { description: `Lote ${data.tag}` },
        );
      }
      if ((data.embaladas ?? 0) > 0) {
        void registrarSeparacaoLog({
          evento: "embalado", usuario: perfil?.nome ?? null,
          tag: lote.tag, sku: lote.sku,
          detalhe: { embaladas: data.embaladas, total: data.total, via: "lote" },
        });
      }
      // recarrega em segundo plano — NÃO bloqueia a UI. O await aqui segurava
      // o estado "embalando" (que desabilita os botões) por vários segundos
      // enquanto a lista de 5000 linhas recarregava.
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    } catch (e) {
      const err = e as Error;
      toast.error("Erro ao marcar embalado", { description: err.message });
    } finally {
      setEmbalando(null);
      setConfirmar(null);
    }
  }

  function toggleLote(tag: string, on: boolean) {
    setSelLotes((prev) => { const n = new Set(prev); if (on) n.add(tag); else n.delete(tag); return n; });
  }

  // Marca EMBALADO no Tiny os lotes selecionados de uma vez (loop no embalar-lote,
  // que respeita a trava de impressao confirmada — os sem etiqueta confirmada caem
  // em "com pendencia"; use o botao individual + forcar se precisar).
  async function marcarEmbaladoVarios() {
    const tags = [...selLotes];
    if (tags.length === 0 || embalandoLote) return;
    if (!(await confirmarSep({
      kicker: "Lotes do dia · embalar no Tiny",
      titulo: `Marcar ${tags.length} lote(s) como embalado?`,
      resumo: "Só os pedidos com etiqueta confirmada pela impressora são marcados; os outros ficam como pendência.",
      linhas: ["Não tem desfazer no Tiny."],
      okTxt: `Embalar ${tags.length} lote(s)`,
    }))) return;
    setEmbalandoLote(true);
    let okLotes = 0, totalEmb = 0;
    const comPendencia: string[] = [];
    try {
      for (const tag of tags) {
        try {
          const r = await embalarNoSistema({ tag, por: perfil?.nome ?? null });
          const data = { embaladas: r.marcados, total: r.total,
            erros: r.bloqueados.length || r.marcados === 0 ? ["pendencia"] : [] };
          okLotes++;
          totalEmb += data.embaladas ?? 0;
          if ((data.embaladas ?? 0) > 0) {
            void registrarSeparacaoLog({
              evento: "embalado", usuario: perfil?.nome ?? null,
              tag, detalhe: { embaladas: data.embaladas, total: data.total, via: "lote-varios" },
            });
          }
          if (data.erros && data.erros.length > 0) comPendencia.push(tag);
        } catch {
          comPendencia.push(tag);
        }
      }
      toast.success(`${formatNumber(totalEmb)} pedido(s) embalado(s) em ${okLotes} lote(s)`,
        comPendencia.length ? { description: `${comPendencia.length} lote(s) com pendência (sem impressão confirmada): ${comPendencia.slice(0, 6).join(", ")}` } : undefined);
      setSelLotes(new Set());
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    } finally {
      setEmbalandoLote(false);
    }
  }

  // ---- visual novo (design "Separação · Lotes do dia", 22/out/2026) ----
  const novoVisual = useContext(VisualNovoSep);
  const [dia, setDia] = useState<"hoje" | "ontem">("hoje");
  const ontemQ = useQuery({
    queryKey: ["separacao", "tags_lote", "ontem"],
    enabled: novoVisual && dia === "ontem",
    queryFn: async () => {
      const d = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const { data, error } = await supabaseExternal.from("tags_lote").select("*").eq("data", d).order("sequencia", { ascending: false });
      if (error) throw error;
      return (data ?? []) as TagLoteRow[];
    },
  });
  const lotesVis = dia === "hoje" ? [...(lotes ?? [])].sort((a, b) => b.sequencia - a.sequencia) : (ontemQ.data ?? []);
  const tagsVis = lotesVis.map((l) => l.tag);
  const extraQ = useQuery({
    queryKey: ["separacao", "lotes-extra", dia, tagsVis.join(",")],
    enabled: novoVisual && tagsVis.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const skus = [...new Set(lotesVis.map((l) => l.sku).filter((x): x is string => !!x && x !== "MULTI"))];
      const [prods, peds] = await Promise.all([
        skus.length ? supabaseExternal.from("produtos").select("sku, nome").in("sku", skus) : Promise.resolve({ data: [] as { sku: string; nome: string | null }[] }),
        supabaseExternal.from("separacao_tiny").select("tag_lote, marca_canal").in("tag_lote", tagsVis).limit(5000),
      ]);
      const nomes = new Map<string, string>();
      for (const p of (prods.data ?? []) as { sku: string; nome: string | null }[]) if (p.nome) nomes.set(p.sku, p.nome);
      const lojas = new Map<string, Set<string>>();
      for (const p of (peds.data ?? []) as { tag_lote: string | null; marca_canal: string | null }[]) {
        if (!p.tag_lote) continue;
        const e = empresaDe(p.marca_canal);
        const set = lojas.get(p.tag_lote) ?? new Set<string>();
        if (e) set.add(e);
        lojas.set(p.tag_lote, set);
      }
      return { nomes, lojas };
    },
  });

  if (novoVisual) {
    const hhmm = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).replace(":", "h") : "";
    const finalizadas = lotesVis.filter((l) => l.finalizada_em);
    const porPessoa = new Map<string, number>();
    for (const l of finalizadas) if (l.finalizada_por) porPessoa.set(l.finalizada_por, (porPessoa.get(l.finalizada_por) ?? 0) + 1);
    const cols = "96px minmax(220px,1.6fr) 70px 110px 200px minmax(130px,1fr) 44px";
    const ddmm = (offset: number) => new Date(Date.now() - offset * 86_400_000).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });
    const carregandoVis = dia === "hoje" ? isLoading : ontemQ.isLoading;
    const erroVis = (dia === "hoje" ? error : ontemQ.error) as Error | null;
    const pendentesVis = lotesVis.filter((l) => l.status !== "embalada");
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <FaltaEstoqueDialog
          alvo={alvoFalta}
          por={perfil?.nome ?? null}
          onClose={() => { setAlvoFalta(null); setReportandoFalta(null); }}
          onFeito={() => { void qc.invalidateQueries({ queryKey: ["separacao"] }); }}
        />
        <ExcessoPesoDialog alvo={alvoPeso} onClose={() => setAlvoPeso(null)} />
        <MensagemLoteDialog alvo={msgLote ? { tipo: "tag", tag: msgLote, rotulo: `lote ${msgLote}` } : null} onClose={() => setMsgLote(null)} enviadoPor={perfil?.nome ?? null} />
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px" }}>
          <Segmento<"hoje" | "ontem">
            valor={dia}
            onValor={setDia}
            altura={32}
            ops={[{ id: "hoje", nome: `Hoje · ${ddmm(0)}` }, { id: "ontem", nome: `Ontem · ${ddmm(1)}` }]}
          />
          <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>
            {lotesVis.length} TAGs · {finalizadas.length} finalizadas · {formatNumber(lotesVis.reduce((a, l) => a + Number(l.qtd_pedidos ?? 0), 0))} pedidos
          </span>
          <div style={{ flex: 1 }} />
          {porPessoa.size > 0 && (
            <span style={{ fontSize: 12.5 }}>
              <span style={{ color: "var(--pm-t3)" }}>Finalizadas {dia === "hoje" ? "hoje" : "ontem"}: </span>
              {[...porPessoa.entries()].sort((a, b) => b[1] - a[1]).map(([nome, n]) => (
                <span key={nome} style={{ marginRight: 8 }}><b style={{ fontWeight: 600 }}>{nome}</b> <span style={{ ...MONO, fontWeight: 600 }}>{n}</span></span>
              ))}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              const v = !identificadorAtivo;
              setIdentificadorAtivo(v);
              try { localStorage.setItem(STORAGE_IDENT, v ? "1" : "0"); } catch { /* noop */ }
            }}
            title="Etiqueta identificadora no fim de cada lote de 2+ pedidos (Fila e Lotes do dia)"
            style={{ display: "flex", alignItems: "center", gap: 8, height: 34, padding: "0 10px", borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12, color: "var(--pm-t)" }}
          >
            <span style={{ width: 30, height: 18, borderRadius: 9, background: identificadorAtivo ? "var(--pm-a)" : "var(--pm-bs)", position: "relative", flex: "none" }}>
              <i style={{ position: "absolute", top: 2, left: identificadorAtivo ? 14 : 2, width: 14, height: 14, borderRadius: "50%", background: "var(--pm-s)", boxShadow: "var(--pm-sh)" }} />
            </span>
            Identificadora no fim do lote
          </button>
        </div>

        {selLotes.size > 0 && (
          <BarraSelecao
            linhas={selLotes.size}
            pedidos={lotesVis.filter((l) => selLotes.has(l.tag)).reduce((a, l) => a + Number(l.qtd_pedidos ?? 0), 0)}
            onLimpar={() => setSelLotes(new Set())}
            botoes={[{ t: embalandoLote ? "Embalando…" : `Marcar ${selLotes.size} lote(s) embalado(s)`, tipo: "primario", disabled: embalandoLote, onClick: () => void marcarEmbaladoVarios() }]}
          />
        )}

        {carregandoVis && <div style={{ height: 300, borderRadius: 14, background: "var(--pm-s)", border: "1px solid var(--pm-b)" }} />}
        {erroVis && <div style={{ padding: "10px 14px", borderRadius: 12, background: "var(--pm-rs)", border: "1px solid var(--pm-r)", color: "var(--pm-r)", fontSize: 12.5 }}>Não deu para ler os lotes: {erroVis.message}</div>}
        {!carregandoVis && !erroVis && lotesVis.length === 0 && (
          <div style={{ padding: "32px 16px", borderRadius: 14, background: "var(--pm-s)", border: "1px solid var(--pm-b)", textAlign: "center", fontSize: 13, color: "var(--pm-t2)" }}>
            {dia === "hoje" ? "Nenhum lote hoje ainda. A TAG nasce quando alguém clica em Imprimir etiqueta na Fila." : "Nenhum lote ontem."}
          </div>
        )}
        {!carregandoVis && lotesVis.length > 0 && (
          <div style={{ background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)", overflowX: "auto" }}>
            <div style={{ minWidth: 860 }}>
              <div style={{ display: "grid", gridTemplateColumns: `28px ${cols}`, gap: 10, padding: "8px 14px", background: "var(--pm-s2)", fontSize: 11, color: "var(--pm-t3)", fontWeight: 500, borderRadius: "14px 14px 0 0", alignItems: "center" }}>
                <input
                  type="checkbox"
                  aria-label="Selecionar os lotes não embalados"
                  checked={pendentesVis.length > 0 && pendentesVis.every((l) => selLotes.has(l.tag))}
                  onChange={(e) => setSelLotes(e.target.checked ? new Set(pendentesVis.map((l) => l.tag)) : new Set())}
                  style={{ width: 16, height: 16, accentColor: "var(--pm-a)" }}
                />
                <span>TAG</span><span>Produto / bloco</span><span style={{ textAlign: "right" }}>Pedidos</span><span>Loja</span><span>Status</span><span>Quem · quando</span><span />
              </div>
              {lotesVis.map((l) => {
                const embalada = l.status === "embalada";
                const finalizada = !!l.finalizada_em;
                const mUn = /^(.*?)(\d+)un\s*$/.exec(l.grupo_origem ?? "");
                const multi = (l.sku ?? "") === "MULTI";
                const env = envioSep(l.tipo_envio);
                const nome = multi ? `Multi SKU: ${l.grupo_origem ?? ""}` : extraQ.data?.nomes.get(l.sku ?? "") ?? l.sku ?? l.grupo_origem ?? "—";
                const bloco = multi ? `bloco multi · ${env.curto}` : `${mUn ? `${mUn[2]} un por pedido · ` : ""}${env.curto}`;
                const lj = extraQ.data?.lojas.get(l.tag);
                const loja = !lj || lj.size === 0 ? "—" : lj.has("ottz") && lj.has("bumi") ? "Ottz e Bumi" : lj.has("bumi") ? "Bumi" : "Ottz";
                const st = finalizada ? { t: "✓ Finalizada", bg: "var(--pm-gs)", c: "var(--pm-g)" }
                  : embalada ? { t: "Embalada · aguarda finalizar", bg: "var(--pm-ams)", c: "var(--pm-am)" }
                  : l.status === "imprimindo" ? { t: "Imprimindo…", bg: "var(--pm-as)", c: "var(--pm-at)" }
                  : l.impresso_em ? { t: "Impressa · aguarda embalar", bg: "var(--pm-s2)", c: "var(--pm-t)" }
                  : { t: "Aguardando impressão", bg: "var(--pm-s2)", c: "var(--pm-t2)" };
                const quem = finalizada ? `${l.finalizada_por ?? "—"} · ${hhmm(l.finalizada_em)}`
                  : embalada ? `embalada ${hhmm(l.embalado_em)}`
                  : l.impresso_em ? `impressa ${hhmm(l.impresso_em)}`
                  : `criada ${hhmm(l.criado_em)}`;
                const obs = obsQ.data?.get(`lote|${l.tag}`);
                const ocupado = imprimindo === l.tag || embalando === l.tag || imprimindoIdent === l.tag || reportandoFalta === l.tag;
                const menu: ItemMenu[] = [
                  { t: "Copiar TAG", onClick: () => void copyToClipboard(l.tag) },
                  ...(!embalada ? [
                    { t: "Imprimir as etiquetas do lote", sub: "a que já saiu não sai de novo", disabled: imprimindo !== null, onClick: () => void imprimirLote(l) },
                    { t: "Marcar embalado", sub: "só pedidos com etiqueta confirmada", disabled: embalando !== null, onClick: () => setConfirmar(l) },
                  ] : []),
                  { t: l.impresso_em ? "Reimprimir identificadora" : "Imprimir identificadora", sub: `sai na ${impressoraSelecionada?.nome ?? "impressora"}`, disabled: imprimindoIdent !== null, onClick: () => void imprimirIdentificador(l) },
                  { t: "Mensagem aos clientes", sub: "pelo chat da Shopee", onClick: () => setMsgLote(l.tag) },
                  { t: obs ? "Editar observação…" : "Observação…", onClick: () => { void editarObsSeparacao("lote", l.tag, obs?.texto, perfil?.nome ?? null).then((mudou) => { if (mudou) void qc.invalidateQueries({ queryKey: ["separacao", "obs"] }); }); } },
                  ...(!embalada ? [{ t: "Reportar falta de estoque (lote)…", disabled: reportandoFalta !== null, onClick: () => reportarFaltaLote(l) }] : []),
                  {
                    t: "Reportar excesso de peso (lote)…", sub: "passou do peso do canal",
                    onClick: () => setAlvoPeso({
                      rotulo: `lote ${l.tag}`,
                      ids: async () => {
                        const { data: d, error: e } = await supabaseExternal.from("separacao_tiny").select("separacao_id").eq("tag_lote", l.tag);
                        if (e) throw e;
                        return (d ?? []).map((x) => Number(x.separacao_id));
                      },
                    }),
                  },
                  ...(!embalada ? [{
                    t: "Reimprimir (forçar)…", sub: "gera etiqueta em dobro", perigo: true, disabled: imprimindo !== null,
                    onClick: () => {
                      void confirmarSep({
                        perigo: true,
                        kicker: "Reimprimir (forçar) · gera etiqueta em dobro",
                        titulo: `Reimprimir as etiquetas do lote ${l.tag}?`,
                        resumo: `${l.qtd_pedidos} etiqueta(s) de envio + a identificadora, na ${impressoraSelecionada?.nome ?? "impressora"}. Se as primeiras estiverem na bancada, o pacote recebe duas.`,
                        linhas: ["Use só se as etiquetas travaram, não saíram ou foram perdidas."],
                        check: "Conferi: as etiquetas originais não estão na bancada",
                        okTxt: "Reimprimir o lote",
                      }).then((ok) => { if (ok) void imprimirLote(l, true); });
                    },
                  }] : []),
                ];
                return (
                  <div key={l.id} style={{ display: "grid", gridTemplateColumns: `28px ${cols}`, gap: 10, alignItems: "center", padding: "8px 14px", borderTop: "1px solid var(--pm-b)", fontSize: 12.5 }}>
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${l.tag}`}
                      disabled={embalada}
                      checked={selLotes.has(l.tag)}
                      onChange={(e) => toggleLote(l.tag, e.target.checked)}
                      style={{ width: 16, height: 16, accentColor: "var(--pm-a)", opacity: embalada ? 0.3 : 1 }}
                    />
                    <button type="button" onClick={() => void copyToClipboard(l.tag)} title="Copiar TAG" style={{ ...MONO, border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer", fontSize: 14, fontWeight: 700, color: finalizada ? "var(--pm-g)" : "var(--pm-t)" }}>{l.tag}</button>
                    <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <i style={{ width: 4, height: 28, borderRadius: 2, background: env.cor, flex: "none" }} />
                      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                        <span title={nome} style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{nome}</span>
                        <span style={{ fontSize: 11, color: "var(--pm-t3)" }}>{bloco}</span>
                        {obs && <ObsLinha obs={obs} />}
                      </span>
                    </span>
                    <span style={{ ...MONO, textAlign: "right" }}>
                      {formatNumber(l.qtd_pedidos)}
                      {l.qtd_pulados > 0 && <span style={{ display: "block", fontSize: 10.5, color: "var(--pm-am)" }}>+{l.qtd_pulados} pulados</span>}
                    </span>
                    <span style={{ color: "var(--pm-t2)" }}>{loja}</span>
                    <span style={{ justifySelf: "start", fontSize: 12, fontWeight: 600, padding: "3px 9px", borderRadius: 7, background: st.bg, color: st.c, whiteSpace: "nowrap" }}>{st.t}</span>
                    <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{quem}</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" title="Ações do lote" style={{ width: 36, height: 36, borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-t2)" }}>
                          {ocupado ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreVertical className="h-4 w-4" />}
                        </button>
                      </DropdownMenuTrigger>
                      <MenuItens itens={menu} largura={270} />
                    </DropdownMenu>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <DialogoPm
          aberto={confirmar !== null}
          onFechar={() => { if (!embalando) setConfirmar(null); }}
          kicker="Lotes do dia · embalar no Tiny"
          titulo={`Marcar o lote ${confirmar?.tag ?? ""} como embalado?`}
          rodape={<>
            <BotaoPm onClick={() => setConfirmar(null)} disabled={embalando !== null}>Cancelar</BotaoPm>
            <BotaoPm tipo="primario" disabled={embalando !== null} onClick={() => { if (confirmar) void marcarEmbalado(confirmar); }}>{embalando ? "Embalando…" : "Marcar embalado"}</BotaoPm>
          </>}
        >
          <CaixaPm>{confirmar?.qtd_pedidos ?? 0} pedido(s) saem da fila e passam para EMBALADO no Tiny.</CaixaPm>
          <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>Só os pedidos com etiqueta confirmada pela impressora; os outros ficam como pendência. Não tem desfazer no Tiny.</span>
        </DialogoPm>
      </div>
    );
  }

  const lotesPendentes = (lotes ?? []).filter((l) => l.status !== "embalada");

  return (
    <Card className="p-4 space-y-3">
      <FaltaEstoqueDialog
        alvo={alvoFalta}
        por={perfil?.nome ?? null}
        onClose={() => { setAlvoFalta(null); setReportandoFalta(null); }}
        onFeito={() => { void qc.invalidateQueries({ queryKey: ["separacao"] }); }}
      />
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <button
          type="button"
          onClick={() => setCorpoAberto((v) => !v)}
          className="flex items-center gap-2 text-left"
          title={corpoAberto ? "Recolher" : "Expandir"}
        >
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", !corpoAberto && "-rotate-90")} />
          <TagIcon className="h-4 w-4 text-primary" />
          <h2 className="font-semibold text-sm">Lotes do dia</h2>
          {lotes && lotes.length > 0 && (
            <Badge variant="secondary">{lotes.length}</Badge>
          )}
        </button>
        {/* Quem separou/embalou hoje = quem finalizou a TAG no /monitoramento */}
        {(() => {
          const porPessoa = new Map<string, { lotes: number; pedidos: number }>();
          for (const l of lotes ?? []) {
            if (!l.finalizada_por) continue;
            const cur = porPessoa.get(l.finalizada_por) ?? { lotes: 0, pedidos: 0 };
            cur.lotes += 1;
            cur.pedidos += Number(l.qtd_pedidos ?? 0);
            porPessoa.set(l.finalizada_por, cur);
          }
          if (porPessoa.size === 0) return null;
          const lista = Array.from(porPessoa.entries()).sort((a, b) => b[1].pedidos - a[1].pedidos);
          return (
            <div className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
              <span className="text-muted-foreground">Finalizadas hoje:</span>
              {lista.map(([nome, v]) => (
                <span
                  key={nome}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300 font-medium"
                  title={`${nome} finalizou ${v.lotes} lote(s) · ${v.pedidos} pedido(s)`}
                >
                  <UserCheck className="h-3 w-3" />
                  {nome}
                  <span className="font-mono tabular-nums opacity-80">{formatNumber(v.pedidos)}</span>
                </span>
              ))}
            </div>
          );
        })()}
        {/* fora do <button> do cabecalho: clique dentro do dialogo borbulhava e recolhia o painel */}
        <MensagemLoteDialog alvo={msgLote ? { tipo: "tag", tag: msgLote, rotulo: `lote ${msgLote}` } : null} onClose={() => setMsgLote(null)} enviadoPor={perfil?.nome ?? null} />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setAjudaAberta((v) => !v)}
          className="text-xs h-7"
        >
          Como usar
          {ajudaAberta ? (
            <ChevronUp className="h-3 w-3 ml-1" />
          ) : (
            <ChevronDown className="h-3 w-3 ml-1" />
          )}
        </Button>
      </div>

      {corpoAberto && (<div className="space-y-3">
      {/* Impressora */}
      <div className="flex items-center gap-2 flex-wrap text-xs">
        <Printer className="h-4 w-4 text-muted-foreground" />
        <span className="text-muted-foreground">Impressora:</span>
        <Select
          value={printerId ? String(printerId) : undefined}
          onValueChange={(v) => setPrinterId(Number(v))}
          disabled={loadingImpressoras}
        >
          <SelectTrigger className="h-8 w-[380px] text-xs">
            <SelectValue placeholder={loadingImpressoras ? "Carregando..." : "Selecione a impressora"} />
          </SelectTrigger>
          <SelectContent>
            {(impressoras ?? []).map((p) => (
              <SelectItem key={p.printer_id} value={String(p.printer_id)}>
                <span className="flex items-center gap-1.5">
                  {p.configurada && (
                    <span title="Configurada no sistema (padrão)" className="text-emerald-600">★</span>
                  )}
                  <span>{p.nome} — {p.computador}</span>
                  <span className={p.estado === "online" ? "text-emerald-600" : "text-amber-600"}>
                    ({p.estado})
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground">ID {p.printer_id}</span>
                </span>
              </SelectItem>
            ))}
            {!loadingImpressoras && (impressoras ?? []).length === 0 && (
              <SelectItem value="_" disabled>
                Nenhuma Zebra encontrada
              </SelectItem>
            )}
          </SelectContent>
        </Select>
        {impressoraSelecionada && (
          <span className="inline-flex items-center gap-1.5">
            <span className="font-mono px-1.5 py-0.5 rounded bg-muted text-foreground">
              ID {impressoraSelecionada.printer_id}
            </span>
            {impressoraSelecionada.configurada ? (
              <span className="text-emerald-600" title="É a impressora configurada como padrão no sistema">
                ★ configurada
              </span>
            ) : (
              <span className="text-muted-foreground" title="Impressão sai nesta, mas o padrão do sistema é outra (★)">
                ≠ padrão do sistema
              </span>
            )}
          </span>
        )}
        {impressoraSelecionada?.estado === "offline" && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            <AlertTriangle className="h-3 w-3" />
            Impressora offline — o job pode ficar preso na fila até ela reconectar.
          </span>
        )}
      </div>

      {/* Etiqueta identificadora do lote */}
      <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
        <input
          type="checkbox"
          className="h-4 w-4 accent-primary"
          checked={identificadorAtivo}
          onChange={(e) => {
            setIdentificadorAtivo(e.target.checked);
            try { localStorage.setItem(STORAGE_IDENT, e.target.checked ? "1" : "0"); } catch { /* noop */ }
          }}
        />
        <span className="text-muted-foreground">
          Imprimir <strong className="text-foreground">etiqueta identificadora</strong> ao final do lote
          <span className="text-muted-foreground"> (só 2+ pedidos)</span>
        </span>
      </label>

      {ajudaAberta && (
        <div className="text-xs bg-muted/40 rounded-md p-3 space-y-1 text-muted-foreground">
          <p><strong className="text-foreground">1.</strong> Escolha a impressora acima (só precisa uma vez).</p>
          <p><strong className="text-foreground">2.</strong> Na fila, clique em <strong>Imprimir etiqueta</strong> num bloco → a TAG (ex.: <span className="font-mono">1307-01</span>) é criada na hora, as etiquetas saem e o marcador vai para o Tiny só nos pedidos impressos.</p>
          <p><strong className="text-foreground">3.</strong> Aqui no painel, clique em <strong>Imprimir</strong> — as etiquetas saem na Zebra.</p>
          <p><strong className="text-foreground">4.</strong> Etiqueta que a impressora confirmou já conta como embalada (no sistema na hora, no Tiny logo depois), no nome de quem imprimiu. Cada um usa o próprio usuário.</p>
        </div>
      )}

      {isLoading && <Skeleton className="h-16 w-full" />}

      {error && (
        <div className="text-xs text-destructive">
          Erro ao carregar lotes: {(error as Error).message}
        </div>
      )}

      {!isLoading && !error && (lotes?.length ?? 0) === 0 && (
        <p className="text-xs text-muted-foreground">
          Nenhum lote hoje ainda. Clique em <strong>Imprimir etiqueta</strong> num bloco abaixo pra começar — a TAG é criada ao imprimir.
        </p>
      )}

      {!isLoading && lotes && lotes.length > 0 && (
        <div>
          {selLotes.size > 0 && (
            <div className="flex items-center gap-2 mb-2 p-2 rounded-md bg-primary/10 border border-primary/30 flex-wrap">
              <span className="text-sm font-medium">{selLotes.size} lote(s) selecionado(s)</span>
              <Button size="sm" onClick={() => void marcarEmbaladoVarios()} disabled={embalandoLote} className="gap-1.5">
                {embalandoLote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                Marcar embalado no Tiny (em massa)
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSelLotes(new Set())}>Limpar</Button>
            </div>
          )}
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs uppercase text-muted-foreground">
              <tr className="border-b">
                <th className="py-2 pr-1 w-7"></th>
                <th className="py-2 pr-2 w-6">
                  <input
                    type="checkbox"
                    className="align-middle cursor-pointer"
                    checked={lotesPendentes.length > 0 && lotesPendentes.every((l) => selLotes.has(l.tag))}
                    onChange={(e) => setSelLotes(e.target.checked ? new Set(lotesPendentes.map((l) => l.tag)) : new Set())}
                    title="Selecionar todos os aguardando impressão"
                  />
                </th>
                <th className="text-left py-2 pr-3 font-medium">TAG</th>
                <th className="text-left py-2 pr-3 font-medium">Bloco</th>
                <th className="text-right py-2 pr-3 font-medium">Pedidos</th>
                <th className="text-left py-2 pr-3 font-medium">Status</th>
                <th className="text-right py-2 font-medium">Ação</th>
              </tr>
            </thead>
            <tbody>
              {lotes.map((l) => {
                const embalada = l.status === "embalada";
                return (
                  <tr key={l.id} className="border-b last:border-0">
                    {/* Menu de ações à esquerda, como nos pedidos (24/ago).
                        Só ações secundárias — imprimir/embalar do lote seguem
                        nos botões da coluna Ação, que a bancada usa o dia todo. */}
                    <td className="py-2 pr-1 w-7">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 w-6 p-0"
                            disabled={reportandoFalta === l.tag}
                            title="Ações do lote"
                          >
                            {reportandoFalta === l.tag ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <MoreVertical className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="w-64">
                          <DropdownMenuItem onClick={() => void copyToClipboard(l.tag)}>
                            <Copy className="h-3.5 w-3.5 mr-2" />
                            Copiar TAG
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={imprimindoIdent !== null}
                            onClick={() => void imprimirIdentificador(l)}
                          >
                            <TagIcon className="h-3.5 w-3.5 mr-2" />
                            Imprimir etiqueta identificadora
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setMsgLote(l.tag)}>
                            <MessageSquare className="h-3.5 w-3.5 mr-2" />
                            Mensagem aos clientes (Shopee)
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            disabled={embalada || reportandoFalta !== null}
                            onClick={() => void reportarFaltaLote(l)}
                            className="text-amber-700 dark:text-amber-400 focus:text-amber-700"
                          >
                            <PackageX className="h-3.5 w-3.5 mr-2" />
                            Reportar falta de estoque (lote)
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => {
                              void editarObsSeparacao("lote", l.tag,
                                obsQ.data?.get(`lote|${l.tag}`)?.texto, perfil?.nome ?? null,
                              ).then((mudou) => { if (mudou) void qc.invalidateQueries({ queryKey: ["separacao", "obs"] }); });
                            }}
                          >
                            <StickyNote className="h-3.5 w-3.5 mr-2" />
                            {obsQ.data?.get(`lote|${l.tag}`) ? "Editar observação…" : "Adicionar observação…"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                    <td className="py-2 pr-2">
                      {!embalada && (
                        <input
                          type="checkbox"
                          className="align-middle cursor-pointer"
                          checked={selLotes.has(l.tag)}
                          onChange={(e) => toggleLote(l.tag, e.target.checked)}
                        />
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-base font-semibold tabular-nums">
                          {l.tag}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => copyToClipboard(l.tag)}
                          title="Copiar tag"
                        >
                          <Copy className="h-3 w-3" />
                        </Button>
                      </div>
                      <ObsLinha obs={obsQ.data?.get(`lote|${l.tag}`)} />
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">
                      {(() => {
                        const m = /^(.*?)(\d+)un\s*$/.exec(l.grupo_origem ?? "");
                        if (!m) return <span className="font-mono">{l.grupo_origem}</span>;
                        return (
                          <span className="inline-flex items-center gap-1.5 font-mono">
                            <span>{m[1]}</span>
                            <UnBadge n={Number(m[2])} className="text-[11px]" />
                          </span>
                        );
                      })()}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatNumber(l.qtd_pedidos)}
                      {l.qtd_pulados > 0 && (
                        <span className="text-xs text-amber-600 ml-1">
                          (+{l.qtd_pulados} pulados)
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {embalada ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300">
                          <CheckCircle2 className="h-3 w-3" /> Embalada
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                          <Hourglass className="h-3 w-3" /> Aguardando impressão
                        </span>
                      )}
                      {l.impresso_em && (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-green-700 dark:text-green-400 ml-2"
                          title={`Impresso em ${new Date(l.impresso_em).toLocaleString("pt-BR")}`}
                        >
                          <Check className="h-3 w-3" /> Impresso
                        </span>
                      )}
                      {l.finalizada_por && (
                        <span
                          className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300 ml-2"
                          title={`Separou/embalou: ${l.finalizada_por}${l.finalizada_em ? ` · finalizada às ${new Date(l.finalizada_em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : ""}`}
                        >
                          <UserCheck className="h-3 w-3" /> {l.finalizada_por}
                        </span>
                      )}
                    </td>
                    <td className="py-2 text-right">
                      {!embalada && (
                        <div className="flex items-center justify-end gap-2 flex-wrap">
                          <Select
                            value={lojaDoLote(l)}
                            onValueChange={(v) =>
                              setLojaPorTag((prev) => ({
                                ...prev,
                                [l.tag]: v as "ottz" | "svl",
                              }))
                            }
                          >
                            <SelectTrigger className="h-8 w-[90px] text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="ottz">Ottz</SelectItem>
                              <SelectItem value="svl">SVL</SelectItem>
                            </SelectContent>
                          </Select>
                          <Button
                            size="sm"
                            variant="default"
                            disabled={imprimindo === l.tag || imprimindo !== null}
                            onClick={() => void imprimirLote(l)}
                          >
                            {imprimindo === l.tag ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <>
                                <Printer className="h-3 w-3 mr-1" />
                                Imprimir
                              </>
                            )}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={imprimindo !== null}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Reimprimir as etiquetas de envio do lote ${l.tag} (+ a identificadora)? ` +
                                    `Use só se travaram/não saíram — pode gerar etiquetas duplicadas.`,
                                )
                              ) {
                                void imprimirLote(l, true);
                              }
                            }}
                            title="Reimprime as etiquetas de envio já impressas deste lote (forçar)"
                          >
                            <Printer className="h-3 w-3 mr-1" />
                            Reimprimir
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={imprimindoIdent === l.tag}
                            onClick={() => void imprimirIdentificador(l)}
                            title="Imprimir a etiqueta identificadora deste lote"
                          >
                            {imprimindoIdent === l.tag ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <>
                                <TagIcon className="h-3 w-3 mr-1" />
                                Identificador
                              </>
                            )}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={embalando === l.tag}
                            onClick={() => setConfirmar(l)}
                          >
                            {embalando === l.tag ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              "Marcar embalado"
                            )}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}
      </div>)}

      <AlertDialog
        open={confirmar !== null}
        onOpenChange={(o) => !o && setConfirmar(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Marcar o lote{" "}
              <span className="font-mono">{confirmar?.tag}</span> como embalado?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  <strong>{confirmar?.qtd_pedidos ?? 0} pedidos</strong> sairão
                  da fila de separação e passarão para <strong>EMBALADO</strong>{" "}
                  no Tiny.
                </p>
                <p className="text-amber-600 dark:text-amber-400">
                  ⚠️ Só faça isso depois de imprimir as etiquetas. Esta ação
                  não pode ser desfeita.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={embalando !== null}>
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={embalando !== null}
              onClick={(e) => {
                e.preventDefault();
                if (confirmar) void marcarEmbalado(confirmar);
              }}
            >
              Confirmar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}


type VisualSep = "novo" | "antigo";
type TurnoSep = "leves" | "pesados" | "todos";
const STORAGE_TURNO = "separacao.turno";

function FilaPriorizada({ visual = "antigo", onVisual }: { visual?: VisualSep; onVisual?: (v: VisualSep) => void } = {}) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const filaQ = usePriorizadaRows();
  const { data: rows, isLoading, error } = filaQ;
  const { data: fullCount } = useFullCount();
  const { data: lotesHoje } = useTagsDoDia();
  const { data: tagsPorLinha } = useTagsPorLinha();
  const { data: prazosPorLinha } = usePrazosPorLinha();
  const { data: riscoPorLinha } = useRiscoPorLinha();
  const { data: impressaoEstados } = useImpressaoEstados();
  const { data: impressorasData, isLoading: loadingImpressoras } = useImpressoras();
  const impressoras = impressorasData ?? [];
  // escolha do operador persiste entre reloads (não é troca de usuário)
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
  // se a seleção salva não existe mais na lista (ex.: default antigo inválido),
  // cai na impressora CONFIGURADA no sistema; senão, na primeira online.
  useEffect(() => {
    if (!impressoras.length) return;
    if (impressoras.some((p) => p.printer_id === printerId)) return;
    const conf = impressoras.find((p) => p.configurada);
    const online = impressoras.find((p) => p.estado === "online");
    setPrinterId((conf ?? online ?? impressoras[0]).printer_id);
  }, [impressoras, printerId]);
  const impressoraSelecionada = useMemo(
    () => impressoras.find((p) => p.printer_id === printerId),
    [impressoras, printerId],
  );
  const [selectedEnvios, setSelectedEnvios] = useState<string[] | null>(null);
  const [buscaSku, setBuscaSku] = useState("");
  // ---- Busca por Nº DO PEDIDO (ML, Shopee, venda Tiny) ----
  // A fila é agregada por SKU·envio·qtd: o número do pedido NÃO está nas
  // linhas. Quando o texto parece um número de pedido (≥6 caracteres
  // alfanuméricos, com dígito, sem espaço — ML "2000017…", Shopee
  // "260814A9DYB4…", venda Tiny), consultamos a fila real
  // (view_separacao_pedidos) e mapeamos cada pedido encontrado para a SUA
  // linha (tag_sugerida / sku+envio). A regex também é o que torna o termo
  // seguro para interpolar no .or() do PostgREST (só alnum e hífen).
  const buscaTermo = buscaSku.trim();
  const pareceNumPedido = /^[0-9A-Za-z-]{6,}$/.test(buscaTermo) && /\d/.test(buscaTermo);
  const [buscaPedidoTermo, setBuscaPedidoTermo] = useState("");
  useEffect(() => {
    if (!pareceNumPedido) { setBuscaPedidoTermo(""); return; }
    const t = setTimeout(() => setBuscaPedidoTermo(buscaTermo), 300);
    return () => clearTimeout(t);
  }, [buscaTermo, pareceNumPedido]);
  const buscaPedidoQ = useQuery({
    queryKey: ["separacao", "busca-pedido", buscaPedidoTermo],
    enabled: buscaPedidoTermo.length >= 6,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_pedidos")
        .select("numero_ecommerce, venda_numero, sku_unico, tipo_envio, tag_sugerida, tag_lote, marca_canal, qtd_skus")
        .or(`numero_ecommerce.ilike.%${buscaPedidoTermo}%,venda_numero.ilike.%${buscaPedidoTermo}%`)
        .limit(30);
      if (error) throw error;
      return (data ?? []) as Array<{
        numero_ecommerce: string | null; venda_numero: string | null;
        sku_unico: string | null; tipo_envio: string | null;
        tag_sugerida: string | null; tag_lote: string | null;
        marca_canal: string | null; qtd_skus: number | null;
      }>;
    },
  });
  const pedidoHits = buscaPedidoTermo.length >= 6 ? (buscaPedidoQ.data ?? null) : null;
  // Linhas da fila onde os pedidos encontrados moram. Pedido multi-SKU não tem
  // linha própria (sku_unico null) — fica só no aviso, sem filtrar a lista.
  const pedidoLinhas = useMemo(() => {
    if (!pedidoHits) return null;
    const set = new Set<string>();
    for (const h of pedidoHits) {
      if (h.tag_sugerida || h.sku_unico) set.add(linhaKeyDe(h));
    }
    return set;
  }, [pedidoHits]);
  // filtro por prazo máximo de despacho: "todos" | "vencidos" | "0"(hoje) | "1" | "2" | "3" | "5" (dias)
  // Prazo: multi-seleção de FAIXAS exclusivas (vazio = todos). Ex.: marcar
  // "Vencidos" + "Vence hoje" mostra só o que precisa sair hoje.
  const [prazoFiltro, setPrazoFiltro] = useState<string[]>([]);
  // Filtro "sem estoque": mostra so linhas com falta reportada (badge ambar).
  const [soSemEstoque, setSoSemEstoque] = useState(false);
  // Filtro "risco de cancelamento": "hoje" = só linhas com pedido que a Shopee
  // cancela HOJE; "amanha" = amanhã. Null = sem filtro.
  const [riscoFiltro, setRiscoFiltro] = useState<null | "hoje" | "amanha">(null);
  // Filtro "ML Flex": só linhas com pedido do Mercado Livre Flex (e, no
  // drill-down, só os pedidos Flex da linha).
  const [soFlex, setSoFlex] = useState(false);
  const { data: flexFila } = useFlexPorLinha();
  // Filtro por empresa (Ottz / Bumi): linha entra se tem pedido da empresa.
  // Combinações multi-SKU não têm empresa mapeada (chave genérica) e passam.
  const [empresaFiltro, setEmpresaFiltro] = useState<null | "ottz" | "bumi">(null);
  // Filtro por banda de peso do pedido — multi-seleção (vazio = todas):
  // até 4 kg · 4 a 8 kg · acima de 8 kg · sem peso (limites vêm do banco).
  const [bandasPeso, setBandasPeso] = useState<Set<string>>(new Set());
  const pesoPorLinha = usePesoPorLinha().data;
  const [aplicando, setAplicando] = useState<string | null>(null);
  const [bloqueados, setBloqueados] = useState<Set<string>>(new Set());
  const [selGrupos, setSelGrupos] = useState<Set<string>>(new Set());
  const [aplicandoLote, setAplicandoLote] = useState(false);
  const [imprimindoKey, setImprimindoKey] = useState<string | null>(null);
  // impressão em massa: aplica TAG + imprime cada linha filtrada, na ordem de
  // prioridade da fila. Sequencial de propósito (uma impressora, um fluxo).
  const [massa, setMassa] = useState<{
    atual: number; total: number; linha: string; modo?: "embalar"; etiquetas?: number; previstas?: number;
    fase?: "impressora" | "concluido"; impressas?: number; pendentes?: number;
  } | null>(null);
  // contador de impressão (igual ao da aba A enviar): lote k/n da linha e
  // etiquetas que o servidor confirmou ter enviado à impressora
  const [impProg, setImpProg] = useState<{
    rotulo: string; etapa: string; loteAtual: number; lotesTotal: number; etiquetas: number;
    fase: "enviando" | "impressora" | "concluido"; impressas?: number; pendentes?: number;
  } | null>(null);
  const fecharEsperaRef = useRef(false);
  const massaEtiqRef = useRef(0);
  const cancelarMassaRef = useRef(false);
  const pausaMassaRef = useRef(false);
  const [massaPausada, setMassaPausada] = useState(false);
  const [embalandoKey, setEmbalandoKey] = useState<string | null>(null);
  const [expandedSku, setExpandedSku] = useState<Set<string>>(new Set());
  const [forcarSku, setForcarSku] = useState<PriorizadaRow | null>(null);

  // ---- visual novo (design "Separação", 22/out/2026) ----
  const novo = visual === "novo";
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const [aba, setAba] = useState<"fila" | "multi" | "lotes" | "peso">("fila");
  // "Meu turno": leves (até 4 kg) · pesados (acima de 4 kg) · todos. Linha sem
  // peso no cadastro aparece nos dois turnos (não dá para saber de quem é).
  const [turno, setTurno] = useState<TurnoSep>(() => {
    try {
      const v = localStorage.getItem(STORAGE_TURNO);
      return v === "leves" || v === "pesados" ? v : "todos";
    } catch { return "todos"; }
  });
  useEffect(() => { try { localStorage.setItem(STORAGE_TURNO, turno); } catch { /* noop */ } }, [turno]);
  const [soPresa, setSoPresa] = useState(false);
  const [atualizandoFila, setAtualizandoFila] = useState(false);
  const saudeQ = useSaudeEtiquetas();
  const riscoResQ = useRiscoCancelResumo();
  const totaisSepQ = useSeparacaoTotais();
  const syncTiny = useSyncTiny();
  const abertos = useProcessarAbertos();
  // "Impressões de hoje" (topo): o que saiu hoje por TAG, do registro da separação
  const impHojeQ = useQuery({
    queryKey: ["separacao", "impressoes-hoje"],
    enabled: novo,
    refetchInterval: 60_000,
    queryFn: async (): Promise<ImpressaoHoje[]> => {
      const dia = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
      const desde = new Date(`${dia}T00:00:00-03:00`).toISOString();
      const { data, error } = await supabaseExternal
        .from("separacao_log")
        .select("criado_em, usuario, tag, sku, detalhe")
        .eq("evento", "etiqueta_impressa")
        .gte("criado_em", desde)
        .order("criado_em", { ascending: false })
        .limit(1000);
      if (error) throw error;
      const m = new Map<string, ImpressaoHoje>();
      for (const r of (data ?? []) as { criado_em: string; usuario: string | null; tag: string | null; sku: string | null; detalhe: { enviadas?: number; forcar?: boolean } | null }[]) {
        if (!r.tag) continue;
        const env = Number(r.detalhe?.enviadas ?? 0);
        const cur = m.get(r.tag) ?? {
          tag: r.tag, sku: r.sku, quem: r.usuario, etiquetas: 0, forcada: false, vazias: 0,
          hora: new Date(r.criado_em).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).replace(":", "h"),
        };
        cur.etiquetas += env;
        if (r.detalhe?.forcar) cur.forcada = true;
        if (env === 0) cur.vazias++;
        m.set(r.tag, cur);
      }
      return [...m.values()];
    },
  });
  const bandasEfetivas = useMemo<Set<string>>(() => {
    if (!novo) return bandasPeso;
    if (turno === "leves") return new Set(["ate_limite", "sem_peso"]);
    if (turno === "pesados") return new Set(["entre", "acima", "sem_peso"]);
    return new Set();
  }, [novo, turno, bandasPeso]);

  function toggleExpand(key: string) {
    setExpandedSku((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  const [reportandoLinha, setReportandoLinha] = useState<string | null>(null);
  const [alvoFalta, setAlvoFalta] = useState<AlvoFalta | null>(null);
  const [alvoPeso, setAlvoPeso] = useState<AlvoExcesso | null>(null);
  const excessoQ = useExcessoPeso();
  const confFaltaQ = useConferenciaFalta();

  const [msgLinha, setMsgLinha] = useState<AlvoMensagem | null>(null);
  const obsSepQ = useObsSeparacao();

  /**
   * Reportar falta de estoque da LINHA inteira da fila (todos os pedidos do
   * grupo sku·envio·qtd, mesmo sem lote ainda). Passa o grupo EXATO
   * (tag_sugerida) — o fallback sku+envio mistura quantidades: medido, a linha
   * de 8 pedidos viraria 12 sem ele.
   */
  function reportarFaltaLinha(item: PriorizadaRow) {
    const chave = `${item.sku}|${item.tipo_envio}`;
    const filtro = item.tag_sugerida
      ? `grupo=${encodeURIComponent(item.tag_sugerida)}`
      : `sku=${encodeURIComponent(item.sku ?? "")}&envio=${encodeURIComponent(item.tipo_envio ?? "")}`;
    setReportandoLinha(chave);
    setAlvoFalta({
      filtro,
      rotulo: `Linha ${item.sku ?? "?"} · ${item.tipo_envio ?? ""} — ${item.qtd_pedidos ?? "?"} pedido(s)`,
      sku: item.sku ?? null,
      via: "menu_linha",
      log: { grupo: item.tag_sugerida },
    });
  }

  /** Excesso de peso da LINHA: os mesmos pedidos que o drill-down mostra (grupo exato). */
  function reportarExcessoLinha(item: PriorizadaRow) {
    setAlvoPeso({
      rotulo: `${item.sku ?? "?"} · ${item.tipo_envio ?? ""} (${item.qtd_pedidos ?? "?"} pedido${item.qtd_pedidos === 1 ? "" : "s"})`,
      ids: async () => {
        const base = supabaseExternal.from("view_separacao_pedidos").select("separacao_id");
        const { data: d, error: e } = await (item.tag_sugerida
          ? base.eq("tag_sugerida", item.tag_sugerida)
          : base.eq("sku_unico", item.sku ?? "").eq("tipo_envio", item.tipo_envio ?? ""));
        if (e) throw e;
        return (d ?? []).map((x) => Number(x.separacao_id));
      },
    });
  }

  // Conta, por linha, os pedidos com impressão CONFIRMADA (done/forcado) — a
  // mesma regra do botão "Embalar N/M" da linha (embalarPorSku sem forçar).
  function pedidosImpressosDaLinha(item: PriorizadaRow): number {
    const agg = impressaoEstados?.porLinha.get(linhaKeyDe(item));
    return (agg?.seps ?? []).filter((id) => {
      const e = impressaoEstados?.porSep.get(id) ?? "ausente";
      return e === "done" || e === "forcado";
    }).length;
  }

  // "Embalar todos os impressos": marca embalado no Tiny, linha a linha (ordem
  // de prioridade), SÓ os pedidos com impressão confirmada. Quem não tem
  // etiqueta confirmada não é tocado — para isso existe o "Forçar restante".
  async function embalarTodosImpressos(base: PriorizadaRow[] = filteredRows) {
    if (massa) return;
    const alvo = base.filter((r) => pedidosImpressosDaLinha(r) > 0);
    const totalPed = alvo.reduce((s2, r) => s2 + pedidosImpressosDaLinha(r), 0);
    if (alvo.length === 0) {
      toast.info("Nenhum pedido com impressão confirmada no filtro atual");
      return;
    }
    if (!(await confirmarSep({
      kicker: "Embalar em massa · Tiny",
      titulo: `Marcar ${totalPed} pedido(s) como embalados?`,
      resumo: `${alvo.length} linha(s) · ${totalPed} pedido(s) com etiqueta impressa e confirmada, na ordem de prioridade.`,
      linhas: ["Pedido sem impressão confirmada não é tocado: para esses existe o “Forçar embalar”."],
      okTxt: `Embalar ${totalPed} pedido(s)`,
    }))) return;
    cancelarMassaRef.current = false;
    pausaMassaRef.current = false;
    setMassaPausada(false);
    let feitas = 0;
    try {
      for (let i = 0; i < alvo.length; i++) {
        while (pausaMassaRef.current && !cancelarMassaRef.current) {
          await new Promise((r) => setTimeout(r, 400));
        }
        if (cancelarMassaRef.current) break;
        const item = alvo[i];
        setMassa({ atual: i + 1, total: alvo.length, linha: `${item.sku ?? "?"} · ${item.tipo_envio ?? ""}`, modo: "embalar" });
        try { await embalarPorSku(item); feitas++; } catch { /* embalarPorSku já avisa */ }
      }
    } finally {
      setMassa(null);
      setMassaPausada(false);
      pausaMassaRef.current = false;
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    }
    toast.success(cancelarMassaRef.current
      ? `Embalagem em massa interrompida — ${feitas} linha(s) processadas.`
      : `Embalagem em massa concluída: ${feitas} de ${alvo.length} linha(s) (${totalPed} pedidos).`);
    void registrarSeparacaoLog({
      evento: "embalado", usuario: perfil?.nome ?? null,
      detalhe: { via: "massa", linhas: alvo.length, feitas, pedidos: totalPed },
    });
  }

  async function imprimirTudoEmMassa(linhasPedidas: PriorizadaRow[], opts?: { forcar?: boolean }) {
    if (massa || linhasPedidas.length === 0) return;
    if (impressoraSelecionada?.estado === "offline") {
      toast.error("Impressora offline", { description: "Escolha uma impressora online antes de imprimir em massa." });
      return;
    }
    // Combinações multi-SKU não têm TAG por bloco (o tag-lote só resolve linha
    // de SKU único — a tag_sugerida delas é o genérico "MULTI SKU"): ficam de
    // fora do modo em massa e seguem pelo fluxo próprio.
    const multis = linhasPedidas.filter((r) => r.tipo_grupo === "multi").length;
    const linhas = linhasPedidas.filter((r) => r.tipo_grupo !== "multi");
    if (linhas.length === 0) {
      toast.warning("Só combinações multi-SKU no filtro", { description: "Elas não entram no modo em massa — use o fluxo normal." });
      return;
    }
    const totalPedidos = linhas.reduce((s2, r) => s2 + (r.qtd_pedidos ?? 0), 0);
    const semTag = linhas.filter((r) => {
      const info = tagsPorLinha?.get(linhaKeyDe(r));
      return !info || info.estado !== "com_tag";
    }).length;
    const notas = [
      ...(semTag > 0 ? [`${semTag} linha(s) ainda sem TAG: a TAG nasce ao imprimir e é marcada no Tiny só nos pedidos que saírem.`] : []),
      "Shopee sai por loja (Ottz, depois Bumi) e a identificadora de cada lote sai por último.",
      ...(multis > 0 ? [`${multis} combinação(ões) Multi SKU ficam de fora: vão pela aba Multi SKU.`] : []),
    ];
    if (!(await confirmarSep(opts?.forcar
      ? {
        perigo: true,
        kicker: "Reimprimir (forçar) · gera etiqueta em dobro",
        titulo: `Reimprimir ${linhas.length} linha(s)?`,
        resumo: `Vai sair DE NOVO toda etiqueta já impressa destas linhas (${totalPedidos} pedidos). Se as anteriores ainda estiverem na bancada, o pacote recebe duas etiquetas (risco de extravio/devolução).`,
        linhas: ["Use só se as etiquetas foram perdidas, rasgadas ou saíram na impressora errada.", ...notas],
        check: "Conferi: as etiquetas originais não estão na bancada",
        okTxt: `Reimprimir ${totalPedidos} etiquetas`,
      }
      : {
        kicker: `Impressão em massa · ${impressoraSelecionada?.nome ?? "impressora"}`,
        titulo: `Imprimir ${linhas.length} linha(s)?`,
        resumo: `${linhas.length} linha(s) · ${totalPedidos} pedido(s), na ordem de prioridade da fila.`,
        linhas: [...notas, "Etiqueta já impressa não sai de novo (proteção automática)."],
        okTxt: `Imprimir ${totalPedidos} etiquetas`,
      }))) return;
    cancelarMassaRef.current = false;
    pausaMassaRef.current = false;
    setMassaPausada(false);
    let feitas = 0, comErro = 0;
    massaEtiqRef.current = 0;
    fecharEsperaRef.current = false;
    try {
      for (let i = 0; i < linhas.length; i++) {
        // pausa: segura ANTES de começar a próxima linha (nunca no meio de uma)
        while (pausaMassaRef.current && !cancelarMassaRef.current) {
          await new Promise((r) => setTimeout(r, 400));
        }
        if (cancelarMassaRef.current) break;
        const item = linhas[i];
        setMassa((m) => ({ atual: i + 1, total: linhas.length, linha: `${item.sku ?? "?"} · ${item.tipo_envio ?? ""}`, etiquetas: m?.etiquetas ?? 0, previstas: totalPedidos }));
        try {
          await imprimirComTag(item, { emMassa: true, forcar: !!opts?.forcar });
          feitas++;
        } catch {
          comErro++;
        }
      }
      // tudo entregue ao PrintNode — agora a barra acompanha a IMPRESSORA
      if (massaEtiqRef.current > 0) {
        setMassa((m) => (m ? { ...m, fase: "impressora", impressas: 0, pendentes: massaEtiqRef.current } : m));
        await aguardarImpressora(
          (impressas, pendentes) => setMassa((m) => (m ? { ...m, fase: pendentes === 0 ? "concluido" : "impressora", impressas, pendentes } : m)),
          () => fecharEsperaRef.current,
        );
        if (!fecharEsperaRef.current) await new Promise((r) => setTimeout(r, 2500));
      }
    } finally {
      setMassa(null);
      setMassaPausada(false);
      pausaMassaRef.current = false;
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    }
    if (cancelarMassaRef.current) {
      toast.info(`Impressão em massa cancelada — ${feitas} linha(s) processadas antes de parar.`);
    } else {
      toast.success(`Impressão em massa concluída: ${feitas} de ${linhas.length} linha(s)`, {
        description: (comErro > 0 ? `${comErro} linha(s) com erro — confira os avisos acima. ` : "")
          + (multis > 0 ? `${multis} multi-SKU ficaram de fora.` : "Tudo processado na ordem de prioridade."),
        duration: 10000,
      });
    }
    void registrarSeparacaoLog({
      evento: "etiqueta_impressa", usuario: perfil?.nome ?? null,
      detalhe: { via: "massa", linhas: linhas.length, feitas, com_erro: comErro, multis_pulados: multis, forcar: !!opts?.forcar },
    });
  }

  async function imprimirPorSku(item: PriorizadaRow, opts?: { emMassa?: boolean; forcar?: boolean }): Promise<{ impressos: string[] } | undefined> {
    const key = `sku:${item.sku}:${item.tipo_envio}`;
    if (!opts?.emMassa && imprimindoKey) return undefined;
    if (!opts?.emMassa && impressoraSelecionada?.estado === "offline") {
      if (!(await confirmarImpressoraOffline(impressoraSelecionada?.nome))) return undefined;
    }
    setImprimindoKey(key);
    // quem saiu de fato (Shopee: pedidos_impressos do lote; ML: um a um) — é o
    // que o botão único usa para aplicar a TAG no Tiny só nos impressos.
    const impressos: string[] = [];
    try {
      let qImp = supabaseExternal
        .from("view_separacao_pedidos")
        .select("tag_lote, marca_canal, numero_ecommerce");
      // a linha é sku·envio·qtd (tag_sugerida) — filtrar só por sku+envio
      // imprimiria também os lotes das outras quantidades
      if (item.tag_sugerida) qImp = qImp.eq("tag_sugerida", item.tag_sugerida);
      else qImp = qImp.eq("sku_unico", item.sku ?? "").eq("tipo_envio", item.tipo_envio ?? "");
      const { data, error: e1 } = await qImp;
      if (e1) throw e1;
      const groups = new Map<string, { loja: "ottz" | "svl"; tag: string }>();
      // O ML sai por OUTRA rota (ml-etiqueta), pedido a pedido — a API do ML não
      // tem lote. Antes esses pedidos eram apenas PULADOS aqui: o botão avisava
      // "nada para imprimir" e nenhuma requisição chegava a sair do navegador.
      const mlPorTag = new Map<string, { numero_ecommerce: string; marca_canal: string | null }[]>();
      let skTiktok = 0, skNoLote = 0;
      for (const p of (data ?? []) as PedidoSepRow[]) {
        const canal = marcaToCanal(p.marca_canal);
        if (canal === "mercadolivre" || (canal === "tiktok" && tiktokIntegrado(p.marca_canal))) {
          if (!p.numero_ecommerce) { skNoLote++; continue; }
          const chave = p.tag_lote ?? "";
          const atual = mlPorTag.get(chave) ?? [];
          atual.push({ numero_ecommerce: p.numero_ecommerce, marca_canal: p.marca_canal });
          mlPorTag.set(chave, atual);
          continue;
        }
        // Shopee: a impressão é por lote, na API da Shopee. O filtro por canal
        // evita que um pedido ML case o "ottz" do nome e entre num lote Shopee.
        if (canal !== "shopee") { skTiktok++; continue; }
        const loja = marcaToLoja(p.marca_canal);
        if (loja === "tiktok" || loja === null) { skTiktok++; continue; }
        if (!p.tag_lote) { skNoLote++; continue; }
        groups.set(`${loja}|${p.tag_lote}`, { loja, tag: p.tag_lote });
      }
      if (groups.size === 0 && mlPorTag.size === 0) {
        toast.warning("Nada para imprimir", {
          description: skNoLote > 0
            ? "Nenhum pedido com TAG aplicada ainda."
            : "Nenhum pedido com etiqueta pelo app neste SKU.",
        });
        return;
      }
      let identOn = false;
      try { identOn = localStorage.getItem(STORAGE_IDENT) === "1"; } catch { /* noop */ }
      // contador visível: lote k/n desta linha e etiquetas enviadas (acumula na massa)
      const rotulo = `${item.sku ?? "?"} · ${item.tipo_envio ?? ""}`;
      const lotesTotal = groups.size + mlPorTag.size;
      let loteAtual = 0, etiq = 0;
      // etapa = TAG · loja (a mesma TAG pode ter pedidos da Ottz E da Bumi — a
      // Shopee imprime por loja, então uma TAG pode ser 2 chamadas)
      let etapa = "";
      const proximoLote = (rot: string) => { loteAtual++; etapa = rot; setImpProg({ rotulo, etapa, loteAtual, lotesTotal, etiquetas: etiq, fase: "enviando" }); };
      const contar = (n: number) => {
        etiq += n;
        setImpProg({ rotulo, etapa, loteAtual, lotesTotal, etiquetas: etiq, fase: "enviando" });
        if (opts?.emMassa && n > 0) {
          massaEtiqRef.current += n;
          setMassa((m) => (m ? { ...m, etiquetas: (m.etiquetas ?? 0) + n } : m));
        }
      };
      setImpProg({ rotulo, etapa: "", loteAtual: 0, lotesTotal, etiquetas: 0, fase: "enviando" });
      // Agrupa por TAG: a mesma TAG pode ter pedidos da Ottz, da Bumi e do ML.
      // A identificadora sai UMA vez por TAG, só depois da ÚLTIMA parte — antes
      // ela saía logo após a parte da Ottz e ficava no meio da pilha da Bumi.
      const porTag = new Map<string, { shopee: ("ottz" | "svl")[]; ml: { numero_ecommerce: string; marca_canal: string | null }[] }>();
      const entradaTag = (tag: string) => {
        let e = porTag.get(tag);
        if (!e) { e = { shopee: [], ml: [] }; porTag.set(tag, e); }
        return e;
      };
      for (const g of groups.values()) entradaTag(g.tag).shopee.push(g.loja);
      for (const [tag, peds] of mlPorTag.entries()) entradaTag(tag).ml = peds;

      for (const [tag, partes] of porTag.entries()) {
        let loteImpresso = false; // enviou agora OU já estava todo impresso
        for (const loja of partes.shopee) {
          proximoLote(`${tag} · ${loja === "ottz" ? "Ottz" : "Bumi"}`);
          // imprime o lote — a dedup no backend (v51) pula quem já saiu (done/sent),
          // então reimprimir NÃO duplica e o reprocessamento só retenta os pendentes.
          const { enviadas, jaPulados, impressos: snsLoja } = await imprimirLoteApi(loja, tag, printerId, impressoraSelecionada?.nome, !!opts?.forcar);
          impressos.push(...snsLoja);
          contar(enviadas);
          if (enviadas > 0 || jaPulados > 0) loteImpresso = true;
          void registrarSeparacaoLog({
            evento: "etiqueta_impressa", usuario: perfil?.nome ?? null,
            tag, sku: item.sku, detalhe: { loja, enviadas, jaPulados, via: "sku", forcar: !!opts?.forcar },
          });
        }
        // Mercado Livre: uma etiqueta por pedido (o ML não tem lote).
        if (partes.ml.length > 0) {
          // Mesma regra de ouro da Shopee: etiqueta ML já impressa NÃO sai de
          // novo (o ML não tem lote nem dedup no servidor — a trava é aqui).
          // Só a ação "Reimprimir (forçar)" passa por cima, com aviso.
          let pedidos = partes.ml;
          proximoLote(`${tag || "sem TAG"} · ML`);
          if (!opts?.forcar) {
            const sns = pedidos.map((p) => p.numero_ecommerce);
            const { data: ja } = await supabaseExternal
              .from("impressao_etiquetas").select("order_sn")
              .in("order_sn", sns).in("estado", ["done", "sent", "forcado", "preso"]);
            const jaSet = new Set(((ja ?? []) as { order_sn: string }[]).map((r) => r.order_sn));
            const pulados = pedidos.filter((p) => jaSet.has(p.numero_ecommerce)).length;
            pedidos = pedidos.filter((p) => !jaSet.has(p.numero_ecommerce));
            if (pulados > 0) {
              loteImpresso = true;
              toast.info(`${pulados} pedido(s) ML já impresso(s) — pulados`, {
                description: "Para sair de novo, use ⋮ → Reimprimir etiquetas (forçar).",
              });
            }
          }
          if (pedidos.length > 0) {
            const { ok, semConta, okSns } = await imprimirMlPedidos(pedidos, printerId, impressoraSelecionada?.nome);
            impressos.push(...okSns);
            contar(ok);
            if (ok > 0) {
              loteImpresso = true;
              void registrarSeparacaoLog({
                evento: "etiqueta_impressa", usuario: perfil?.nome ?? null,
                tag: tag || null, sku: item.sku,
                detalhe: { canal: "mercadolivre", enviadas: ok, via: "sku-ml" },
              });
            }
            if (semConta > 0) {
              toast.warning(`${semConta} pedido(s) da conta SVL do ML não saem pelo app`, {
                description: "A integração é da conta Ottz. Imprima esses pelo painel do ML.",
                duration: 10000,
              });
            }
          }
        }
        // identificadora da TAG — AWAIT (não void): entra na fila do PrintNode
        // DEPOIS de todas as partes (Ottz, Bumi, ML) e antes da próxima TAG.
        if (identOn && tag && loteImpresso) {
          const loteRow = await acharLoteDaTag(tag, lotesHoje);
          if (loteRow) await imprimirIdentificadorApi(loteRow, printerId, { auto: true });
          else toast.warning(`Identificadora da TAG ${tag} não saiu`, { description: "Lote não encontrado — imprima pelo painel Lotes do dia." });
        }
      }
      if (skTiktok > 0) toast.info(`${skTiktok} pedido(s) sem etiqueta pelo app ignorados`);
      if (skNoLote > 0) toast.warning(`${skNoLote} pedido(s) sem TAG ignorados`);
      // avulso: segura a barra até a impressora terminar (na massa quem espera é o laço)
      if (!opts?.emMassa && etiq > 0) {
        fecharEsperaRef.current = false;
        setImpProg({ rotulo, etapa, loteAtual, lotesTotal, etiquetas: etiq, fase: "impressora", impressas: 0, pendentes: etiq });
        await aguardarImpressora(
          (impressas, pendentes) => setImpProg({ rotulo, etapa, loteAtual, lotesTotal, etiquetas: etiq, fase: pendentes === 0 ? "concluido" : "impressora", impressas, pendentes }),
          () => fecharEsperaRef.current,
        );
        if (!fecharEsperaRef.current) await new Promise((r) => setTimeout(r, 2500));
      }
      // recarrega em segundo plano — NÃO bloqueia a UI. O await aqui segurava
      // o estado "embalando" (que desabilita os botões) por vários segundos
      // enquanto a lista de 5000 linhas recarregava.
      void qc.invalidateQueries({ queryKey: ["separacao"] });
      return { impressos };
    } catch (e) {
      toast.error("Erro ao imprimir", { description: (e as Error).message });
      return { impressos };
    } finally {
      setImprimindoKey(null);
      setImpProg(null);
    }
  }

  /**
   * BOTÃO ÚNICO (14/set): imprime e aplica a TAG num clique, nesta ordem:
   *   1) reserva a TAG no sistema (só banco, instantâneo) — a linha já sai com
   *      TAG no espelho, então a impressão pela TAG funciona como sempre;
   *   2) imprime (caminho normal: Shopee por lote, ML pedido a pedido,
   *      identificadora no fim);
   *   3) aplica o marcador no Tiny SÓ nos pedidos que saíram (o Tiny é 1 chamada
   *      por pedido e era isso que atrasava; agora vem depois do papel). Quem não
   *      saiu perde a TAG e volta para a fila.
   * Linha que já tem TAG: só imprime (comportamento antigo).
   */
  async function imprimirComTag(item: PriorizadaRow, opts?: { emMassa?: boolean; forcar?: boolean }) {
    const info = tagsPorLinha?.get(linhaKeyDe(item));
    const precisaTag = !info || info.estado !== "com_tag";
    let tagNova: string | null = null;
    if (precisaTag) {
      if (!item.tag_sugerida || item.tipo_grupo === "multi") {
        toast.warning("Esta linha não gera TAG automática", { description: "Combinação multi-SKU: imprima pedido a pedido." });
        return;
      }
      if (!opts?.emMassa && impressoraSelecionada?.estado === "offline") {
        if (!(await confirmarImpressoraOffline(impressoraSelecionada?.nome))) return;
      }
      try {
        const r = await callImprimirFn<ReservarTagResponse>(
          `modulo=reservar&grupo=${encodeURIComponent(item.tag_sugerida)}&por=${encodeURIComponent(perfil?.nome ?? "")}`,
        );
        tagNova = r.tag;
        void registrarSeparacaoLog({
          evento: "tag_aplicada", usuario: perfil?.nome ?? null,
          tag: r.tag, detalhe: { grupo: item.tag_sugerida, pedidos_tagueados: r.pedidos, via: "imprimir" },
        });
        if (r.pulados > 0) toast.info(`${r.pulados} pedido(s) já tinham TAG hoje e ficaram de fora`);
        if ((r.ficaram_para_proxima ?? 0) > 0) {
          toast.info(`${r.ficaram_para_proxima} pedido(s) ficaram para a próxima TAG`, {
            description: `A Shopee imprime no máximo ${r.limite_por_loja ?? 50} pedidos por loja de cada vez. Clique em Imprimir de novo nesta linha depois desta TAG.`,
            duration: 12000,
          });
        }
      } catch (e) {
        const err = e as Error & { status?: number };
        if (err.status === 409) toast.warning("Todos os pedidos desta linha já têm TAG hoje", { description: err.message });
        else if (err.status === 404) toast.warning("Nada para imprimir", { description: err.message });
        else toast.error("Não consegui reservar a TAG", { description: err.message });
        return;
      }
      void qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
      void qc.invalidateQueries({ queryKey: ["separacao", "tags_por_linha"] });
    }
    const res = await imprimirPorSku(item, opts);
    if (!tagNova) return;
    // 3) marcador no Tiny só para quem saiu — em segundo plano visual (spinner na linha)
    setAplicando(item.tag_sugerida ?? tagNova);
    try {
      let restantes = 1, guard = 0, aplicados = 0, liberados = 0, impressosNaTag = 0;
      let falhas: string[] = [];
      while (restantes > 0 && guard++ < 12) {
        const a = await callImprimirFn<AplicarTagResponse>(
          `modulo=aplicar&tag=${encodeURIComponent(tagNova)}`,
          { order_sns_ok: res?.impressos ?? [], por: perfil?.nome ?? null },
        );
        restantes = a.restantes;
        aplicados += a.aplicados;
        liberados = a.nao_impressos_liberados;
        impressosNaTag = a.impressos;
        falhas = a.falhas ?? [];
        if (falhas.length > 0) break;
      }
      if (impressosNaTag === 0) {
        toast.warning(`TAG ${tagNova}: nenhuma etiqueta saiu — TAG desfeita, pedidos seguem na fila`);
      } else {
        toast.success(`TAG ${tagNova} aplicada no Tiny em ${aplicados} pedido(s) impresso(s)`, {
          description: liberados > 0 ? `${liberados} pedido(s) sem etiqueta voltaram para a fila sem TAG` : undefined,
          action: { label: "Copiar tag", onClick: () => void copyToClipboard(tagNova as string) },
          duration: 8000,
        });
      }
      if (falhas.length > 0) {
        toast.error(`TAG ${tagNova}: ${falhas.length} falha(s) ao marcar no Tiny`, {
          description: `${falhas[0]} — clique em Imprimir de novo: as etiquetas não repetem e a TAG é reaplicada.`,
          duration: 12000,
        });
      }
    } catch (e) {
      toast.error("Etiquetas saíram, mas a TAG não foi aplicada no Tiny", {
        description: `${(e as Error).message} — clique em Imprimir de novo (as etiquetas não repetem).`,
        duration: 12000,
      });
    } finally {
      setAplicando(null);
      void qc.invalidateQueries({ queryKey: ["separacao", "tags_por_linha"] });
      void qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    }
  }

  async function embalarPorSku(
    item: PriorizadaRow,
    forcado?: { nome: string; motivo: string },
  ) {
    const key = `sku:${item.sku}:${item.tipo_envio}`;
    if (embalandoKey) return;
    const linhaKey = linhaKeyDe(item);
    const agg = impressaoEstados?.porLinha.get(linhaKey);
    const seps = agg?.seps ?? [];
    // Sem "forcar", só embala as separações cujo estado é done/forcado.
    const alvos = forcado
      ? seps
      : seps.filter((id) => {
          const e = impressaoEstados?.porSep.get(id) ?? "ausente";
          return e === "done" || e === "forcado";
        });
    if (alvos.length === 0) {
      toast.warning("Nada pra embalar", {
        description: forcado
          ? "Nenhum pedido nesta linha."
          : "Nenhum pedido teve impressão confirmada ainda.",
      });
      return;
    }
    setEmbalandoKey(key);
    try {
      // v41: marca no sistema na hora; o Tiny recebe pela fila (embalar-fila).
      const r = await embalarNoSistema({
        ids: alvos, forcar: !!forcado,
        por: forcado?.nome ?? perfil?.nome ?? null, motivo: forcado?.motivo ?? null,
      });
      const bloq = new Set(r.bloqueados);
      tirarDaTelaOtimista(qc, alvos.filter((id) => !bloq.has(id)));
      for (const id of alvos) {
        if (bloq.has(id)) continue;
        void registrarSeparacaoLog({
          evento: "embalado", usuario: perfil?.nome ?? null,
          separacao_id: id, sku: item.sku, detalhe: { via: "sku", forcado: !!forcado },
        });
      }
      if (r.marcados < alvos.length) {
        toast.warning(`${r.marcados}/${alvos.length} embalados — os outros já saíram da fila ou estão sem impressão confirmada`);
      } else {
        toast.success(`${r.marcados} pedido(s) marcados como embalados`, { description: "O Tiny é atualizado em segundo plano." });
      }
      // recarrega em segundo plano — NÃO bloqueia a UI. O await aqui segurava
      // o estado "embalando" (que desabilita os botões) por vários segundos
      // enquanto a lista de 5000 linhas recarregava.
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    } catch (e) {
      toast.error("Erro ao marcar embalado", { description: (e as Error).message });
    } finally {
      setEmbalandoKey(null);
    }
  }

  async function imprimirPedido(p: PedidoSepRow) {
    const key = `ped:${p.numero_ecommerce}`;
    const canal = marcaToCanal(p.marca_canal);
    const loja = marcaToLoja(p.marca_canal);
    if (canal === "tiktok" && !tiktokIntegrado(p.marca_canal)) {
      toast.error("TikTok da Bumi não está conectado ao app", { description: "Imprima este pedido pelo painel do TikTok.", duration: 8000 });
      return;
    }
    if (canal === "outro") {
      toast.error(`Canal sem etiqueta pelo app: ${rotuloCanal(p.marca_canal)}`);
      return;
    }
    if (canal === "shopee" && (!loja || loja === "tiktok")) {
      toast.error(`Loja Shopee não reconhecida em "${rotuloCanal(p.marca_canal)}"`);
      return;
    }
    if (canal === "mercadolivre" && !mlContaIntegrada(p.marca_canal)) {
      toast.error("Conta SVL do Mercado Livre não integrada", {
        description: "A etiqueta sai pelo token da Ottz. Imprima este pedido pelo painel do ML.",
        duration: 8000,
      });
      return;
    }
    if (!p.numero_ecommerce) { toast.error("Sem número do pedido"); return; }
    if (imprimindoKey) return;
    if (impressoraSelecionada?.estado === "offline") {
      if (!(await confirmarImpressoraOffline(impressoraSelecionada?.nome))) return;
    }
    setImprimindoKey(key);
    try {
      if (canal === "tiktok") {
        await imprimirPedidoTiktokApi(p.numero_ecommerce, printerId, impressoraSelecionada?.nome);
      } else if (canal === "mercadolivre") {
        await imprimirPedidoMlApi(p.numero_ecommerce, printerId, impressoraSelecionada?.nome);
      } else {
        await imprimirPedidoApi(loja as "ottz" | "svl", p.numero_ecommerce, printerId, impressoraSelecionada?.nome);
      }
      void registrarSeparacaoLog({
        evento: "etiqueta_impressa", usuario: perfil?.nome ?? null,
        order_sn: p.numero_ecommerce, separacao_id: p.separacao_id, sku: p.sku_unico,
        detalhe: { loja, canal, via: "pedido" },
      });
      // recarrega em segundo plano — NÃO bloqueia a UI. O await aqui segurava
      // o estado "embalando" (que desabilita os botões) por vários segundos
      // enquanto a lista de 5000 linhas recarregava.
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    } catch (e) {
      toast.error("Erro ao imprimir", { description: (e as Error).message });
    } finally {
      setImprimindoKey(null);
    }
  }

  async function embalarPedido(
    p: PedidoSepRow,
    forcado?: { nome: string; motivo: string },
  ) {
    const key = `ped:${p.numero_ecommerce}`;
    if (embalandoKey || p.separacao_id == null) {
      if (p.separacao_id == null) toast.error("Sem separacao_id");
      return;
    }
    setEmbalandoKey(key);
    try {
      // v41: marca no sistema na hora; o Tiny recebe pela fila (embalar-fila).
      const r = await embalarNoSistema({
        ids: [p.separacao_id], forcar: !!forcado,
        por: forcado?.nome ?? perfil?.nome ?? null, motivo: forcado?.motivo ?? null,
      });
      if (r.marcados === 0) {
        const err = new Error(r.bloqueados.length ? "impressão não confirmada" : "pedido já saiu da fila") as Error & { status?: number };
        if (r.bloqueados.length) err.status = 409;
        throw err;
      }
      tirarDaTelaOtimista(qc, [p.separacao_id]);
      void registrarSeparacaoLog({
        evento: "embalado", usuario: perfil?.nome ?? null,
        order_sn: p.numero_ecommerce, separacao_id: p.separacao_id, sku: p.sku_unico,
        detalhe: { via: "pedido", forcado: !!forcado },
      });
      toast.success(
        forcado
          ? `Pedido ${p.numero_ecommerce} embalado (forçado)`
          : `Pedido ${p.numero_ecommerce} marcado como embalado`,
      );
      // recarrega em segundo plano — NÃO bloqueia a UI. O await aqui segurava
      // o estado "embalando" (que desabilita os botões) por vários segundos
      // enquanto a lista de 5000 linhas recarregava.
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    } catch (e) {
      const err = e as Error & { status?: number; body?: unknown };
      if (err.status === 409) {
        toast.error("Bloqueado: impressão não confirmada", {
          description:
            "Imprima a etiqueta primeiro, ou use ⚠️ Forçar embalar se a etiqueta física já saiu.",
        });
      } else {
        toast.error("Erro ao marcar embalado", { description: err.message });
      }
    } finally {
      setEmbalandoKey(null);
    }
  }

  const lotesPorTag = useMemo(() => {
    const m = new Map<string, TagLoteRow>();
    (lotesHoje ?? []).forEach((l) => m.set(l.tag, l));
    return m;
  }, [lotesHoje]);

  async function aplicarTag(grupo: string) {
    if (aplicando || bloqueados.has(grupo)) return;
    setAplicando(grupo);
    try {
      const data = await callSeparacaoFn<TagLoteResponse>(
        `modulo=tag-lote&grupo=${encodeURIComponent(grupo)}`,
      );
      void registrarSeparacaoLog({
        evento: "tag_aplicada", usuario: perfil?.nome ?? null,
        tag: data.tag, detalhe: { grupo, pedidos_tagueados: data.pedidos_tagueados },
      });
      toast.success(`TAG ${data.tag} aplicada em ${data.pedidos_tagueados} pedidos`, {
        description: `${data.proximo_passo}${data.aviso ? ` · ${data.aviso}` : ""}`,
        action: {
          label: "Copiar tag",
          onClick: () => void copyToClipboard(data.tag),
        },
        duration: 8000,
      });
      if (data.pedidos_pulados > 0 && data.aviso) {
        toast.warning(`${data.pedidos_pulados} pedidos pulados`, {
          description: data.aviso,
        });
      }
      await qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
    } catch (e) {
      const err = e as Error & { status?: number };
      if (err.status === 409) {
        toast.warning("Todos os pedidos já receberam tag hoje", {
          description: err.message,
        });
      } else if (err.status === undefined) {
        // Falha de rede — a requisição pode ter chegado ao servidor mesmo assim.
        // Bloqueia novo clique automático pra evitar criar lote duplicado sobre pedidos já tagueados.
        setBloqueados((prev) => {
          const next = new Set(prev);
          next.add(grupo);
          return next;
        });
        toast.error("Falha de rede ao aplicar TAG", {
          description:
            "Verifique no painel de Lotes se a TAG foi criada antes de tentar de novo.",
          duration: 12000,
        });
        await qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
      } else {
        toast.error("Erro ao aplicar TAG", { description: err.message });
      }
    } finally {
      setAplicando(null);
    }
  }

  function toggleGrupo(grupo: string, on: boolean) {
    setSelGrupos((prev) => { const n = new Set(prev); if (on) n.add(grupo); else n.delete(grupo); return n; });
  }

  // Aplica TAG em vários blocos selecionados de uma vez (loop no tag-lote) — pra
  // não perder tempo aplicando TAG a TAG no início do dia.
  async function aplicarTagVarios() {
    // linhas já tagueadas podem ser selecionadas (para "Imprimir selecionados"),
    // mas não precisam de nova TAG — ficam de fora aqui.
    const jaComTag = new Set(
      (rows ?? [])
        .filter((r) => r.tag_sugerida && tagsPorLinha?.get(linhaKeyDe(r))?.estado === "com_tag")
        .map((r) => r.tag_sugerida as string),
    );
    const grupos = [...selGrupos].filter((g) => g && !bloqueados.has(g) && !jaComTag.has(g));
    if (aplicandoLote) return;
    if (grupos.length === 0) {
      if (selGrupos.size > 0) toast.info("Os blocos selecionados já têm TAG", { description: "Use \"Imprimir selecionados\"." });
      return;
    }
    setAplicandoLote(true);
    let okTags = 0, totalPed = 0;
    const comErro: string[] = [];
    try {
      for (const grupo of grupos) {
        try {
          const data = await callSeparacaoFn<TagLoteResponse>(`modulo=tag-lote&grupo=${encodeURIComponent(grupo)}`);
          okTags++;
          totalPed += data.pedidos_tagueados ?? 0;
          void registrarSeparacaoLog({
            evento: "tag_aplicada", usuario: perfil?.nome ?? null,
            tag: data.tag, detalhe: { grupo, pedidos_tagueados: data.pedidos_tagueados, via: "varios" },
          });
        } catch (e) {
          const err = e as Error & { status?: number };
          if (err.status !== 409) comErro.push(grupo); // 409 = já tagueados hoje, ok
        }
      }
      toast.success(`${okTags} TAG(s) aplicada(s) · ${formatNumber(totalPed)} pedidos`,
        comErro.length ? { description: `${comErro.length} bloco(s) com erro` } : undefined);
      setSelGrupos(new Set());
      await qc.invalidateQueries({ queryKey: ["separacao", "tags_lote", "hoje"] });
    } finally {
      setAplicandoLote(false);
    }
  }

  function desbloquear(grupo: string) {
    setBloqueados((prev) => {
      const next = new Set(prev);
      next.delete(grupo);
      return next;
    });
  }



  const enviosDisponiveis = useMemo(() => {
    const set = new Set<string>();
    (rows ?? []).forEach((r) => r.tipo_envio && set.add(r.tipo_envio));
    return Array.from(set).sort((a, b) => {
      if (a === "ER") return -1;
      if (b === "ER") return 1;
      return a.localeCompare(b);
    });
  }, [rows]);

  const enviosAtivos = selectedEnvios ?? enviosDisponiveis;
  const enviosAtivosSet = useMemo(() => new Set(enviosAtivos), [enviosAtivos]);

  function toggleEnvio(env: string, aditivo = false) {
    if (aditivo) {
      // Ctrl/Cmd+clique: liga/desliga o canal mantendo os demais (multi)
      const base = selectedEnvios ?? enviosDisponiveis;
      setSelectedEnvios(base.includes(env) ? base.filter((e) => e !== env) : [...base, env]);
      return;
    }
    // clique normal ISOLA o canal (mostra só ele); clicar de novo volta a todos
    if (selectedEnvios && selectedEnvios.length === 1 && selectedEnvios[0] === env) {
      setSelectedEnvios(null);
    } else {
      setSelectedEnvios([env]);
    }
  }

  const filteredRows = useMemo(() => {
    const q = buscaSku.trim().toLowerCase();
    return (rows ?? []).filter((r) => {
      if (r.tipo_envio && !enviosAtivosSet.has(r.tipo_envio)) return false;
      if (soSemEstoque && (tagsPorLinha?.get(linhaKeyDe(r))?.falta ?? 0) === 0) return false;
      if (soFlex && (flexFila?.porLinha.get(linhaKeyDe(r)) ?? 0) === 0) return false;
      if (riscoFiltro) {
        const ri = riscoPorLinha?.get(linhaKeyDe(r));
        if (!ri || (riscoFiltro === "hoje" ? ri.hoje : ri.amanha) === 0) return false;
      }
      if (empresaFiltro) {
        const emp = tagsPorLinha?.get(linhaKeyDe(r))?.empresas;
        if (emp && emp.size > 0 && !emp.has(empresaFiltro)) return false;
      }
      if (q) {
        const hit =
          (r.sku ?? "").toLowerCase().includes(q) ||
          (r.nome_produto ?? "").toLowerCase().includes(q) ||
          (pedidoLinhas?.has(linhaKeyDe(r)) ?? false);
        if (!hit) return false;
      }
      if (prazoFiltro.length > 0) {
        const dias = diasAtePrazo(prazosPorLinha?.get(linhaKeyDe(r)) ?? null);
        if (!prazoFiltro.includes(faixaPrazo(dias))) return false;
      }
      if (bandasEfetivas.size > 0) {
        const pi = pesoPorLinha?.get(linhaKeyDe(r));
        if (!bandasEfetivas.has(pi?.banda ?? "sem_peso")) return false;
      }
      if (soPresa && (impressaoEstados?.porLinha.get(linhaKeyDe(r))?.sent ?? 0) === 0) return false;
      return true;
    });
  }, [rows, enviosAtivosSet, buscaSku, prazoFiltro, prazosPorLinha, soSemEstoque, soFlex, flexFila, riscoFiltro, riscoPorLinha, empresaFiltro, tagsPorLinha, pedidoLinhas, bandasEfetivas, pesoPorLinha, soPresa, impressaoEstados]);

  const unitarios = useMemo(
    () => filteredRows.filter((r) => (r.tipo_grupo ?? "unitario") === "unitario"),
    [filteredRows],
  );
  const multis = useMemo(
    () => filteredRows.filter((r) => r.tipo_grupo === "multi"),
    [filteredRows],
  );

  const grupos = useMemo(() => {
    const map = new Map<
      string,
      { tipo_envio: string; ordem: number; items: PriorizadaRow[] }
    >();
    for (const r of unitarios) {
      const key = r.tipo_envio ?? "—";
      const cur = map.get(key);
      if (cur) cur.items.push(r);
      else map.set(key, { tipo_envio: key, ordem: r.ordem_envio ?? 99, items: [r] });
    }
    return Array.from(map.values()).sort((a, b) => a.ordem - b.ordem);
  }, [unitarios]);

  // ---------------------------------------------------------------- picking list em PDF (SKU único)
  // 14/dez/2026: o mesmo da aba Multi SKU. Linhas = as da tela (filtros aplicados); os pedidos de
  // cada linha são lidos na hora e o filtro de empresa e de prazo vale também por pedido.
  const [pdfMontagemUnico, setPdfMontagemUnico] = useState<boolean>(() => {
    try { return localStorage.getItem("separacao.fila.pdfMontagem") === "1"; } catch { return false; }
  });
  useEffect(() => { try { localStorage.setItem("separacao.fila.pdfMontagem", pdfMontagemUnico ? "1" : "0"); } catch { /* noop */ } }, [pdfMontagemUnico]);
  const [gerandoPdf, setGerandoPdf] = useState(false);
  async function imprimirPickingPdfUnico() {
    const linhas = unitarios;
    if (linhas.length === 0) { toast.info("Nenhuma linha de SKU único nestes filtros"); return; }
    const w = abrirAbaEspera();
    if (!w) { toast.error("O navegador bloqueou a nova aba: libere pop-ups para este site"); return; }
    setGerandoPdf(true);
    try {
      const ordem = new Map(linhas.map((r, i) => [linhaKeyDe(r), { i, r }]));
      const { data, error } = await supabaseExternal
        .from("view_separacao_pedidos")
        .select("numero_ecommerce, venda_numero, sku_unico, tipo_envio, tag_sugerida, tag_lote, marca_canal, ship_by_date, qtd_unidades, qtd_skus")
        .limit(20000);
      if (error) throw error;
      type P = { numero_ecommerce: string | null; venda_numero: string | null; sku_unico: string | null; tipo_envio: string | null; tag_sugerida: string | null; tag_lote: string | null; marca_canal: string | null; ship_by_date: string | null; qtd_unidades: number | null; qtd_skus: number | null };
      const peds: (PickPedido & { _o: number })[] = [];
      for (const p of (data ?? []) as P[]) {
        if ((p.qtd_skus ?? 1) > 1) continue;
        const l = ordem.get(linhaKeyDe(p));
        if (!l) continue;
        const emp = empresaDe(p.marca_canal);
        if (empresaFiltro && emp && emp !== empresaFiltro) continue;
        const dias = diasAtePrazo(p.ship_by_date);
        if (prazoFiltro.length > 0 && !prazoFiltro.includes(faixaPrazo(dias))) continue;
        peds.push({
          _o: l.i, numero: p.numero_ecommerce, tiny: p.venda_numero, envio: p.tipo_envio ?? l.r.tipo_envio,
          loja: emp === "ottz" ? "Ottz" : emp === "bumi" ? "Bumi" : rotuloCanal(p.marca_canal),
          prazo: p.ship_by_date, diasPrazo: dias, tag: p.tag_lote, chave: linhaKeyDe(p),
          itens: [{ sku: l.r.sku ?? p.sku_unico ?? "", nome: l.r.nome_produto, qtd: Number(p.qtd_unidades ?? l.r.qtd_unidades ?? 0), foto: l.r.foto_capa }],
        });
      }
      if (soFlex) {
        // no filtro ML Flex a linha da tela mostra só os pedidos Flex: aqui também
        const flex = await buscarMlFlex(peds.map((p) => p.numero));
        for (let i = peds.length - 1; i >= 0; i--) if (!peds[i].numero || !flex.has(peds[i].numero!)) peds.splice(i, 1);
      }
      peds.sort((a, b) => a._o - b._o || (a.diasPrazo ?? 999) - (b.diasPrazo ?? 999));
      if (peds.length === 0) { w.close(); toast.info("Nenhum pedido encontrado para estas linhas"); return; }
      const filtros: string[] = [];
      if (selectedEnvios) filtros.push(`Envio: ${selectedEnvios.join(", ")}`);
      if (empresaFiltro) filtros.push(`Empresa: ${empresaFiltro === "ottz" ? "Ottz" : "Bumi"}`);
      if (prazoFiltro.length) filtros.push(`Prazo: ${prazoFiltro.map((id) => FAIXAS_PRAZO.find((f) => f.id === id)?.label ?? id).join(", ")}`);
      if (riscoFiltro) filtros.push(riscoFiltro === "hoje" ? "Cancela hoje" : "Cancela amanhã");
      if (soSemEstoque) filtros.push("Sem estoque");
      if (soFlex) filtros.push("ML Flex");
      if (soPresa) filtros.push("Aguardando a impressora");
      if (novo && turno !== "todos") filtros.push(turno === "leves" ? "Turno: leves (até 4 kg)" : "Turno: pesados (acima de 4 kg)");
      else if (!novo && bandasPeso.size > 0) filtros.push(`Peso: ${[...bandasPeso].join(", ")}`);
      if (buscaSku.trim()) filtros.push(`Busca: “${buscaSku.trim()}”`);
      const agora = new Date();
      escreverEImprimir(w, pickingListHtml({
        titulo: "SKU ÚNICO", onde: "Separação › Fila",
        impressoEm: `${agora.toLocaleDateString("pt-BR")} ${agora.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`,
        impressoPor: perfil?.nome ?? null, filtros, observacao: null, separado: {},
        montagem: pdfMontagemUnico, pedidos: peds.map(({ _o, ...p }) => p),
      }));
    } catch (e) {
      w.close();
      toast.error("Não deu para montar a picking list", { description: (e as Error).message });
    } finally { setGerandoPdf(false); }
  }

  const totais = useMemo(() => {
    return {
      tags: filteredRows.length,
      pedidos: filteredRows.reduce((s, r) => s + (r.qtd_pedidos ?? 0), 0),
      unidades: filteredRows.reduce((s, r) => s + Number(r.total_unidades ?? 0), 0),
    };
  }, [filteredRows]);

  // =========================================================================
  // VISUAL NOVO (design "Separação" do Claude Design, 22/out/2026). Só muda a
  // apresentação: imprimir, TAG, embalar, falta de estoque e os filtros são as
  // MESMAS funções de cima. O visual antigo fica no menu "Atualizar".
  // =========================================================================
  if (novo) {
    const soma = (xs: PriorizadaRow[], k: "qtd_pedidos" | "total_unidades") => xs.reduce((a, r) => a + Number(r[k] ?? 0), 0);
    const todosUnit = (rows ?? []).filter((r) => (r.tipo_grupo ?? "unitario") === "unitario");
    const multisTodos = (rows ?? []).filter((r) => r.tipo_grupo === "multi");
    const pedMulti = soma(multisTodos, "qtd_pedidos");
    const prazoIso = (r: PriorizadaRow) => prazosPorLinha?.get(linhaKeyDe(r)) ?? null;
    const nomeImp = impressoraSelecionada?.nome ?? "impressora";

    // Leva para a aba Fila com UM filtro ligado (os outros saem, turno = todos).
    const irFila = (f: { prazo?: string[]; risco?: "hoje" | "amanha"; semEst?: boolean; presa?: boolean }) => {
      setAba("fila");
      setSelectedEnvios(null);
      setPrazoFiltro(f.prazo ?? []);
      setRiscoFiltro(f.risco ?? null);
      setSoSemEstoque(!!f.semEst);
      setSoFlex(false);
      setSoPresa(!!f.presa);
      setEmpresaFiltro(null);
      setBuscaSku("");
      setTurno("todos");
    };

    // ---------------- Pede ação ----------------
    const cartoes: CartaoAcao[] = [];
    const emDia: string[] = [];
    const saude = saudeQ.data ?? [];
    const ritmo = saude.reduce((a, b) => a + Number(b.geradas_30min), 0);
    const totalErro = saude.reduce((a, b) => a + Number(b.em_erro), 0);
    const semEtiqueta = saude.reduce((a, b) => a + Number(b.aguardando_geracao) + Number(b.em_erro), 0);
    const parado = semEtiqueta >= 25 && ritmo === 0;
    if (parado) {
      cartoes.push({ chave: "parada", tom: "r", label: "Geração de etiquetas parada", n: `${intBR(semEtiqueta)} sem etiqueta`, ctx: "nenhuma etiqueta nova em 30 min · avise o TI" });
    }
    const vencidas = todosUnit.filter((r) => { const d = diasAtePrazo(prazoIso(r)); return d !== null && d < 0; });
    if (vencidas.length > 0) {
      const desde = vencidas.map(prazoIso).filter((x): x is string => !!x).sort()[0];
      const envs = [...new Set(vencidas.map((r) => envioSep(r.tipo_envio).curto))].join(", ");
      cartoes.push({
        chave: "vencido", tom: "r", label: "Prazo vencido", n: `${intBR(soma(vencidas, "qtd_pedidos"))} pedidos`,
        ctx: `${envs}${desde ? ` · desde ${fmtPrazoData(desde)}` : ""} · ${vencidas.length} linha${vencidas.length === 1 ? "" : "s"}`,
        onClick: () => irFila({ prazo: ["vencidos"] }),
      });
    } else emDia.push("nenhum prazo vencido");
    const risco = riscoResQ.data ?? [];
    const blocoRisco = (rot: string, xs: RiscoCancelRow[], tom: Tom, id: "hoje" | "amanha", comValor: boolean) => {
      if (xs.length === 0) return;
      const s2 = (k: keyof RiscoCancelRow) => xs.reduce((a, b) => a + Number(b[k] ?? 0), 0);
      const naFila = s2("na_fila");
      cartoes.push({
        chave: `cancela-${id}`, tom, label: rot, n: comValor ? `${intBR(s2("pedidos"))} · ${formatBRL(s2("valor"))}` : `${intBR(s2("pedidos"))} pedidos`,
        ctx: `${[...new Set(xs.map((x) => x.loja))].join(", ")} · ${intBR(naFila)} na fila · ${intBR(s2("aguardando_coleta"))} embalados esperando coleta`,
        onClick: naFila > 0 ? () => irFila({ risco: id }) : () => void navigate({ to: "/risco-cancelamento" }),
      });
    };
    const cancHoje = risco.filter((x) => Number(x.dias_para_cancelar) <= 0);
    const cancAmanha = risco.filter((x) => Number(x.dias_para_cancelar) === 1);
    blocoRisco("Cancela hoje", cancHoje, "r", "hoje", true);
    blocoRisco("Cancela amanhã", cancAmanha, "a", "amanha", false);
    if (cancHoje.length === 0) emDia.push("nada cancela hoje");
    if (!parado && totalErro > 0) {
      cartoes.push({
        chave: "etiquetas", tom: "a", label: "Etiquetas com erro", n: intBR(totalErro),
        ctx: saude.map((l) => `${l.loja} ${intBR(Number(l.com_etiqueta))}/${intBR(Number(l.elegiveis_total))} prontas${Number(l.em_erro) > 0 ? ` · ${intBR(Number(l.em_erro))} em erro` : ""}`).join(" · ") + " · o sistema tenta de novo sozinho",
      });
    } else if (!parado && saude.length > 0) emDia.push("etiquetas geradas");
    let enviadasSemConf = 0, linhasSent = 0;
    for (const r of todosUnit) {
      const s3 = impressaoEstados?.porLinha.get(linhaKeyDe(r))?.sent ?? 0;
      if (s3 > 0) { enviadasSemConf += s3; linhasSent++; }
    }
    if (enviadasSemConf > 0 && !imprimindoKey && !massa) {
      cartoes.push({
        chave: "presa", tom: "a", label: "Aguardando a impressora", n: `${intBR(enviadasSemConf)} etiqueta${enviadasSemConf === 1 ? "" : "s"}`,
        ctx: `${linhasSent} linha${linhasSent === 1 ? "" : "s"} · enviadas e ainda sem confirmação da impressora`,
        onClick: () => irFila({ presa: true }),
      });
    } else if (enviadasSemConf === 0) emDia.push("impressora confirmando tudo");
    let falta = 0;
    const faltaNomes: string[] = [];
    for (const r of todosUnit) {
      const f = tagsPorLinha?.get(linhaKeyDe(r))?.falta ?? 0;
      if (f > 0) { falta += f; if (faltaNomes.length < 2) faltaNomes.push(r.nome_produto ?? r.sku ?? "?"); }
    }
    if (falta > 0) {
      cartoes.push({ chave: "falta", tom: "a", label: "Falta de estoque", n: `${intBR(falta)} pedidos`, ctx: faltaNomes.join(" · "), onClick: () => irFila({ semEst: true }) });
    }
    const pesoPendentes = (excessoQ.data ?? []).filter((a) => a.situacao === "pendente").length;
    if (pesoPendentes > 0) {
      cartoes.push({ chave: "peso", tom: "a", label: "Excesso de peso", n: `${intBR(pesoPendentes)} anúncio${pesoPendentes === 1 ? "" : "s"}`, ctx: "pedidos passaram do peso do canal · conferir o peso do anúncio", onClick: () => setAba("peso") });
    }
    if (pedMulti > 0) {
      cartoes.push({ chave: "multi", tom: "n", label: "Multi SKU pendentes", n: `${intBR(pedMulti)} pedidos`, ctx: `${multisTodos.length} combinações · fora da impressão em massa`, onClick: () => setAba("multi") });
    }
    const ordemTom: Record<Tom, number> = { r: 0, a: 1, n: 2, g: 3 };
    cartoes.sort((a, b) => ordemTom[a.tom] - ordemTom[b.tom]);

    // ---------------- topo ----------------
    const filaIdade = filaQ.dataUpdatedAt ? idade(new Date(filaQ.dataUpdatedAt).toISOString()).txt : null;
    const tinyIso = totaisSepQ.data?.atualizado_em ?? null;
    const opcoesImp = impressoras.map((p) => ({ id: p.printer_id, nome: p.nome, online: p.estado !== "offline" }));
    const selImp = opcoesImp.find((o) => o.id === printerId);
    const outraOnline = opcoesImp.find((o) => o.online && o.id !== printerId);
    const atualizarFilaNovo = async () => {
      setAtualizandoFila(true);
      try { await qc.invalidateQueries({ queryKey: ["separacao"] }); } finally { setAtualizandoFila(false); }
    };

    // ---------------- turno, envio, filtros ----------------
    const pedPorBanda = (bandas: string[]) => todosUnit
      .filter((r) => bandas.includes(pesoPorLinha?.get(linhaKeyDe(r))?.banda ?? "sem_peso"))
      .reduce((a, r) => a + Number(r.qtd_pedidos ?? 0), 0);
    const envios = [...new Set(todosUnit.map((r) => r.tipo_envio ?? "—"))]
      .sort((a, b) => (todosUnit.find((r) => (r.tipo_envio ?? "—") === a)?.ordem_envio ?? 99) - (todosUnit.find((r) => (r.tipo_envio ?? "—") === b)?.ordem_envio ?? 99));
    const envioUnico = selectedEnvios && selectedEnvios.length === 1 ? selectedEnvios[0] : null;
    const togPrazo = (id: string) => setPrazoFiltro((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    const grupoFiltros = [
      { nome: "Prazo", ops: [["vencidos", "Vencidos"], ["0", "Vence hoje"], ["1", "Amanhã"]].map(([id, nome]) => ({ id, nome, on: prazoFiltro.includes(id), onClick: () => togPrazo(id) })) },
      {
        nome: "Risco", ops: [
          { id: "hoje", nome: "Cancela hoje", on: riscoFiltro === "hoje", onClick: () => setRiscoFiltro((v) => (v === "hoje" ? null : "hoje")) },
          { id: "amanha", nome: "Cancela amanhã", on: riscoFiltro === "amanha", onClick: () => setRiscoFiltro((v) => (v === "amanha" ? null : "amanha")) },
          { id: "semEst", nome: "Sem estoque", on: soSemEstoque, onClick: () => setSoSemEstoque((v) => !v) },
          { id: "presa", nome: "Aguardando a impressora", on: soPresa, onClick: () => setSoPresa((v) => !v) },
        ],
      },
      { nome: "Envio", ops: [{ id: "flex", nome: "ML Flex", on: soFlex, onClick: () => setSoFlex((v) => !v) }] },
    ];
    const nAtivos = prazoFiltro.length + (riscoFiltro ? 1 : 0) + (soSemEstoque ? 1 : 0) + (soPresa ? 1 : 0) + (soFlex ? 1 : 0);
    const nomePrazo: Record<string, string> = Object.fromEntries(FAIXAS_PRAZO.map((f) => [f.id, f.id === "vencidos" ? "Prazo vencido" : f.id === "0" ? "Vence hoje" : f.label]));
    const ativos: Array<{ nome: string; onClick: () => void }> = [
      ...prazoFiltro.map((id) => ({ nome: nomePrazo[id] ?? id, onClick: () => togPrazo(id) })),
      ...(riscoFiltro ? [{ nome: riscoFiltro === "hoje" ? "Cancela hoje" : "Cancela amanhã", onClick: () => setRiscoFiltro(null) }] : []),
      ...(soSemEstoque ? [{ nome: "Sem estoque", onClick: () => setSoSemEstoque(false) }] : []),
      ...(soPresa ? [{ nome: "Aguardando a impressora", onClick: () => setSoPresa(false) }] : []),
      ...(soFlex ? [{ nome: "ML Flex", onClick: () => setSoFlex(false) }] : []),
      ...(buscaSku.trim() ? [{ nome: `“${buscaSku.trim()}”`, onClick: () => setBuscaSku("") }] : []),
    ];
    const limparFiltros = () => { setPrazoFiltro([]); setRiscoFiltro(null); setSoSemEstoque(false); setSoPresa(false); setSoFlex(false); setBuscaSku(""); };

    // ---------------- uma linha da fila ----------------
    const linhaFila = (item: PriorizadaRow) => {
      const key = linhaKeyDe(item);
      const skuKey = `${item.sku}|${item.tipo_envio}`;
      const keyBusy = `sku:${item.sku}:${item.tipo_envio}`;
      const busyImprimir = imprimindoKey === keyBusy;
      const busyEmbalar = embalandoKey === keyBusy;
      const info = tagsPorLinha?.get(key);
      const agg = impressaoEstados?.porLinha.get(key);
      const estBtn = estadoBotaoLinha(agg);
      const liberados = (agg?.done ?? 0) + (agg?.forcado ?? 0);
      const total = agg?.total ?? 0;
      const enviadas = agg?.sent ?? 0;
      const grupo = item.tag_sugerida ?? "";
      const env = envioSep(item.tipo_envio);
      const canal = item.tipo_envio === "ML" ? "mercadolivre" : item.tipo_envio === "TIKTOK" ? "tiktok" : "shopee";
      const emp = info?.empresas ?? new Set<string>();
      const empTxt = emp.has("ottz") && emp.has("bumi") ? "Ottz e Bumi" : emp.has("bumi") ? "Bumi" : emp.has("ottz") ? "Ottz" : "";
      const lojaTxt = canal === "mercadolivre" ? `ML ${empTxt}`.trim() : canal === "tiktok" ? "TikTok" : (empTxt || "Shopee");
      const iso = prazoIso(item);
      const dias = diasAtePrazo(iso);
      const prazo: { t: string; tom: Tom } = !iso || dias === null ? { t: "sem prazo", tom: "n" }
        : dias < 0 ? { t: `Vencido · ${fmtPrazoData(iso)}`, tom: "r" }
        : dias === 0 ? { t: "Hoje", tom: "a" }
        : dias === 1 ? { t: "Amanhã", tom: "n" }
        : { t: fmtPrazoData(iso), tom: "n" };
      const alertas: Alerta[] = [];
      const ri = riscoPorLinha?.get(key);
      if (ri?.hoje) alertas.push({ chave: "ch", t: `cancela hoje (${ri.hoje})`, tom: "r" });
      if (ri?.amanha) alertas.push({ chave: "ca", t: `cancela amanhã (${ri.amanha})`, tom: "a" });
      const f = info?.falta ?? 0;
      if (f > 0) {
        const c = confFaltaQ.data?.get(item.sku ?? "");
        const conf = !c || c.desfeito_em ? "" : !c.conferido_em ? " · conferindo Shopee" : c.shopee_zerada ? " · Shopee zerada" : ` · Shopee ainda com ${c.resultado?.total_vivo ?? "?"}`;
        alertas.push({ chave: "falta", t: `sem estoque (${f})${conf}`, tom: "r" });
      }
      const nFlex = flexFila?.porLinha.get(key) ?? 0;
      if (nFlex > 0) alertas.push({ chave: "flex", t: `Flex (${nFlex}) · motoboy hoje`, tom: "a" });
      const pi = pesoPorLinha?.get(key);
      if (!pi || pi.faixa === "sem_peso") alertas.push({ chave: "peso", t: "peso faltando no cadastro", tom: "a" });
      else if (turno === "todos") {
        const kg = Number(pi.peso_kg ?? 0);
        alertas.push({ chave: "peso", t: `${pi.faixa === "pesados" ? "pesado" : "leve"} · ${fmtPeso(kg)}/pedido`, tom: "contorno" });
      }
      const tagAtual = info && info.estado !== "sem_tag" ? info.tag ?? null : null;
      const lote = tagAtual ? lotesPorTag.get(tagAtual) : undefined;
      let tagNota: React.ReactNode = null;
      if (aplicando === grupo) tagNota = <span style={{ fontSize: 10.5, color: "var(--pm-at)" }}>marcando no Tiny…</span>;
      else if (info?.estado === "parcial") tagNota = <span style={{ fontSize: 10.5, color: "var(--pm-am)" }}>{info.semTag} sem TAG</span>;
      else if (info?.estado === "tags_mistas") tagNota = <span style={{ fontSize: 10.5, color: "var(--pm-am)" }}>TAGs diferentes</span>;
      if (bloqueados.has(grupo)) {
        tagNota = (
          <span style={{ fontSize: 10.5, color: "var(--pm-am)", maxWidth: 96 }}>
            confira em Lotes do dia{" "}
            <button type="button" onClick={() => desbloquear(grupo)} style={{ border: 0, background: "transparent", color: "var(--pm-at)", textDecoration: "underline", cursor: "pointer", padding: 0, fontSize: 10.5 }}>liberar</button>
          </span>
        );
      }
      const tudo = total > 0 && liberados === total;
      const passos: [string, string, string] = [
        tagAtual || liberados > 0 || enviadas > 0 ? "var(--pm-g)" : "var(--pm-a)",
        tudo ? "var(--pm-g)" : liberados > 0 || enviadas > 0 ? "var(--pm-a)" : "var(--pm-sk)",
        tudo ? "var(--pm-a)" : "var(--pm-sk)",
      ];
      const travado = imprimindoKey !== null || aplicando !== null || massa !== null;
      let acao: AcaoLinha;
      let nota: React.ReactNode = null;
      if (busyImprimir) {
        const ip = impProg;
        acao = ip && ip.fase !== "enviando"
          ? { tipo: "progresso", texto: `Imprimindo… ${ip.impressas ?? 0}/${ip.etiquetas}`, pct: ip.etiquetas ? ((ip.impressas ?? 0) / ip.etiquetas) * 100 : 0 }
          : { tipo: "progresso", texto: `Enviando… ${ip?.etiquetas ?? 0}`, pct: ip && ip.lotesTotal ? (ip.loteAtual / ip.lotesTotal) * 60 : 10 };
        nota = "a impressora confirma uma a uma";
      } else if (aplicando === grupo) {
        acao = { tipo: "progresso", texto: "Marcando a TAG no Tiny…", pct: 90 };
      } else if (estBtn === "aguardando") {
        acao = { tipo: "progresso", texto: `Imprimindo… ${liberados}/${total}`, pct: total ? (liberados / total) * 100 : 0 };
        nota = `${enviadas} enviada${enviadas === 1 ? "" : "s"} · a impressora confirma uma a uma`;
      } else if (estBtn === "liberado") {
        acao = { tipo: "embalar", rotulo: "Marcar embalado", onClick: () => void embalarPorSku(item), ocupado: busyEmbalar, disabled: embalandoKey !== null };
      } else if (estBtn === "parcial") {
        acao = { tipo: "embalar", rotulo: `Embalar ${liberados}/${total}`, onClick: () => void embalarPorSku(item), ocupado: busyEmbalar, disabled: embalandoKey !== null };
        nota = enviadas > 0
          ? `${enviadas} aguardando a impressora`
          : (
            <>
              {total - liberados} sem etiqueta ·{" "}
              <button type="button" disabled={travado} onClick={() => void imprimirComTag(item)} style={{ border: 0, background: "transparent", color: "var(--pm-at)", textDecoration: "underline", cursor: "pointer", padding: 0, fontSize: 10.5 }}>imprimir os que faltam</button>
            </>
          );
      } else {
        acao = { tipo: "imprimir", rotulo: "Imprimir etiqueta", onClick: () => void imprimirComTag(item), disabled: travado };
        if (canal === "tiktok") nota = "TikTok: ACZ sai pelo app, Bumi pelo painel do TikTok";
        else if ((agg?.error ?? 0) > 0) nota = `${agg?.error} com erro na impressão · imprima de novo`;
      }
      const obs = obsSepQ.data?.get(`linha|${key}`);
      const menu: ItemMenu[] = [
        {
          t: obs ? "Editar observação…" : "Observação…", sub: "aparece na linha e no lote",
          onClick: () => {
            void editarObsSeparacao("linha", key, obs?.texto, perfil?.nome ?? null)
              .then((mudou) => { if (mudou) void qc.invalidateQueries({ queryKey: ["separacao", "obs"] }); });
          },
        },
        { t: "Reportar falta de estoque…", sub: "lê o saldo no Tiny", onClick: () => reportarFaltaLinha(item), disabled: reportandoLinha !== null },
        { t: "Reportar excesso de peso…", sub: "passou do peso do canal", onClick: () => reportarExcessoLinha(item) },
        ...(f > 0 && item.sku ? [{
          t: "Estoque voltou", sub: "desfaz o balanço 0 no Tiny",
          onClick: () => { void desfazerZeramento(String(item.sku), perfil?.nome ?? null).then((ok) => { if (ok) void qc.invalidateQueries({ queryKey: ["separacao"] }); }); },
        }] : []),
        {
          t: "Mensagem aos clientes", sub: canal === "shopee" ? "pelo chat da Shopee" : "só pedidos da Shopee",
          onClick: () => setMsgLinha({ tipo: "linha", sku: item.sku ?? null, tipoEnvio: item.tipo_envio ?? null, tagSugerida: item.tag_sugerida ?? null, rotulo: `${item.sku ?? "?"} · ${item.tipo_envio ?? ""} (${formatNumber(Number(item.qtd_pedidos ?? 0))} pedidos)` }),
        },
        ...((info?.estado ?? "sem_tag") !== "sem_tag" ? [{
          t: "Reimprimir (forçar)…", sub: "gera etiqueta em dobro", perigo: true, disabled: imprimindoKey !== null,
          onClick: () => {
            void confirmarSep({
              perigo: true,
              kicker: "Reimprimir (forçar) · gera etiqueta em dobro",
              titulo: `Reimprimir as etiquetas de ${tagAtual ?? item.sku ?? "esta linha"}?`,
              resumo: `Estas etiquetas já saíram${liberados > 0 ? ` (${liberados} confirmadas)` : ""}. Reimprimir gera etiqueta em dobro se a primeira estiver na bancada.`,
              linhas: [`${item.nome_produto ?? item.sku ?? ""} · ${formatNumber(Number(item.qtd_pedidos ?? 0))} pedidos · sai na ${nomeImp}.`, "Use só se a etiqueta foi perdida, rasgada ou saiu na impressora errada."],
              check: "Conferi: a etiqueta original não está na bancada",
              okTxt: "Reimprimir etiquetas",
            }).then((ok) => { if (ok) void imprimirPorSku(item, { forcar: true }); });
          },
        }] : []),
        ...(total > 0 && estBtn !== "liberado" ? [{ t: "Forçar embalar…", sub: "sem confirmação da impressora", perigo: true, disabled: embalandoKey !== null, onClick: () => setForcarSku(item) }] : []),
      ];
      return (
        <LinhaFila
          key={`${item.prioridade}-${item.sku}-${item.tipo_envio}-${item.qtd_unidades}`}
          n={item.prioridade}
          cor={env.cor}
          foto={item.foto_capa}
          nome={item.nome_produto ?? item.sku ?? "—"}
          sku={item.sku ?? "—"}
          logo={LOGO[canal] ?? null}
          lojaTxt={lojaTxt}
          obs={obs ? <ObsLinha obs={obs} /> : null}
          unPorPedido={Number(item.qtd_unidades ?? 1)}
          pedidos={Number(item.qtd_pedidos ?? 0)}
          unidades={Number(item.total_unidades ?? 0)}
          prazo={prazo}
          alertas={alertas}
          tag={tagAtual ? { texto: tagAtual, embalada: lote?.status === "embalada", onCopiar: () => void copyToClipboard(tagAtual) } : null}
          tagNota={tagNota}
          passos={passos}
          acao={acao}
          nota={nota}
          sel={!!grupo && selGrupos.has(grupo)}
          selDisabled={!grupo || bloqueados.has(grupo)}
          onSel={() => toggleGrupo(grupo, !selGrupos.has(grupo))}
          menu={menu}
          menuOcupado={reportandoLinha === skuKey}
          aberto={expandedSku.has(skuKey)}
          onExpandir={() => toggleExpand(skuKey)}
          mobile={isMobile}
        >
          <PedidosDoSku
            sku={item.sku}
            tipoEnvio={item.tipo_envio}
            tagSugerida={item.tag_sugerida}
            imprimindoKey={imprimindoKey}
            embalandoKey={embalandoKey}
            onImprimir={imprimirPedido}
            onEmbalar={embalarPedido}
            estadosPorSep={impressaoEstados?.porSep}
            flexSeps={flexFila?.seps}
            soFlex={soFlex}
          />
        </LinhaFila>
      );
    };

    // ---------------- seleção ----------------
    const selRows = (rows ?? []).filter((r) => r.tag_sugerida && selGrupos.has(r.tag_sugerida));
    const selPed = soma(selRows, "qtd_pedidos");
    const selEmb = selRows.reduce((a, r) => a + pedidosImpressosDaLinha(r), 0);

    // ---------------- painel de impressão ----------------
    let painel: PainelImpressaoProps | null = null;
    if (massa && massa.fase) {
      const imp = massa.impressas ?? 0;
      const tot = imp + (massa.pendentes ?? 0);
      const fim = massa.fase === "concluido";
      painel = {
        titulo: `Impressão · ${nomeImp}`, sub: "todas as linhas já foram entregues à impressora",
        status: fim ? "Impressora concluiu" : "Impressora imprimindo", statusTom: fim ? "g" : "t",
        prog: `${intBR(imp)} / ${intBR(tot)}`, pct: tot ? (imp / tot) * 100 : 100, barTom: fim ? "g" : "a",
        texto: `${intBR(massa.etiquetas ?? 0)} etiquetas enviadas · faltam ${intBR(massa.pendentes ?? 0)} na impressora`,
        botoes: fim ? [] : [{ t: "Fechar · a impressora segue sozinha", primario: true, onClick: () => { fecharEsperaRef.current = true; } }],
        mobile: isMobile,
      };
    } else if (massa) {
      const emb = massa.modo === "embalar";
      painel = {
        titulo: emb ? "Embalando no Tiny" : `Impressão · ${nomeImp}`,
        sub: emb ? "só pedidos com etiqueta confirmada" : "Shopee por loja · identificadora por último",
        status: massaPausada ? `Pausada na linha ${massa.atual} de ${massa.total}` : `${emb ? "Embalando" : "Imprimindo"} linha ${massa.atual} de ${massa.total}`,
        statusTom: massaPausada ? "a" : "t",
        prog: emb ? `${massa.atual} / ${massa.total}` : `${intBR(massa.etiquetas ?? 0)} / ${intBR(massa.previstas ?? 0)}`,
        pct: (massa.atual / Math.max(1, massa.total)) * 100, barTom: "a",
        texto: <><span style={MONO}>{massa.linha}</span>{impProg?.etapa ? <> · <span style={MONO}>{impProg.etapa}</span></> : null}</>,
        botoes: [
          { t: massaPausada ? "Continuar" : "Pausar", onClick: () => { pausaMassaRef.current = !pausaMassaRef.current; setMassaPausada(pausaMassaRef.current); } },
          { t: "Parar após esta linha", perigo: true, onClick: () => { cancelarMassaRef.current = true; pausaMassaRef.current = false; } },
        ],
        mobile: isMobile,
      };
    } else if (impProg) {
      const enviando = impProg.fase === "enviando";
      const fim = impProg.fase === "concluido";
      painel = {
        titulo: `Impressão · ${nomeImp}`, sub: impProg.rotulo,
        status: enviando ? "Enviando à impressora" : fim ? "Impressora concluiu" : "Impressora imprimindo",
        statusTom: fim ? "g" : "t",
        prog: enviando ? `${intBR(impProg.etiquetas)} etiquetas` : `${intBR(impProg.impressas ?? 0)} / ${intBR(impProg.etiquetas)}`,
        pct: enviando ? (impProg.lotesTotal ? (impProg.loteAtual / impProg.lotesTotal) * 100 : 0) : impProg.etiquetas ? ((impProg.impressas ?? 0) / impProg.etiquetas) * 100 : 100,
        barTom: fim ? "g" : "a",
        texto: enviando
          ? <>{impProg.etapa ? <span style={MONO}>{impProg.etapa}</span> : "preparando"}{impProg.lotesTotal > 1 ? ` · parte ${impProg.loteAtual} de ${impProg.lotesTotal}` : ""}</>
          : `faltam ${intBR(impProg.pendentes ?? 0)} na fila · ${intBR(impProg.impressas ?? 0)} confirmadas`,
        botoes: impProg.fase === "impressora" ? [{ t: "Fechar · a impressora segue sozinha", primario: true, onClick: () => { fecharEsperaRef.current = true; } }] : [],
        mobile: isMobile,
      };
    }

    const caixa = { padding: "10px 14px", borderRadius: 12, background: "var(--pm-s)", border: "1px solid var(--pm-b)", fontSize: 12.5 } as const;
    const pedFila = soma(todosUnit, "qtd_pedidos");
    const lojaSel: "todas" | "ottz" | "bumi" = empresaFiltro ?? "todas";

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingBottom: painel ? 200 : 24 }}>
        <FaltaEstoqueDialog
          alvo={alvoFalta}
          por={perfil?.nome ?? null}
          onClose={() => { setAlvoFalta(null); setReportandoLinha(null); }}
          onFeito={() => { void qc.invalidateQueries({ queryKey: ["separacao"] }); }}
        />
        <MensagemLoteDialog alvo={msgLinha} onClose={() => setMsgLinha(null)} enviadoPor={perfil?.nome ?? null} />
        <ExcessoPesoDialog alvo={alvoPeso} onClose={() => setAlvoPeso(null)} />

        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <h1 style={{ margin: 0, fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em" }}>Separação</h1>
            <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>
              {atualizandoFila || filaQ.isFetching ? "atualizando a fila…" : [
                filaIdade ? `fila lida ${filaIdade}` : null,
                tinyIso ? `Tiny sincronizado há ${tempoRelativo(tinyIso)}` : null,
              ].filter(Boolean).join(" · ")}
            </span>
          </div>
          <div style={{ flex: 1 }} />
          <EscolhaImpressora opcoes={opcoesImp} selecionada={selImp} onEscolher={setPrinterId} carregando={loadingImpressoras} />
          <ImpressoesHoje itens={impHojeQ.data ?? []} carregando={impHojeQ.isLoading} />
          <BotaoAtualizar
            onAtualizar={() => void atualizarFilaNovo()}
            girando={atualizandoFila || syncTiny.syncing || abertos.rodando}
            itens={[
              { t: syncTiny.syncing ? "Atualizando do Tiny…" : "Atualizar do Tiny", sub: "relê a fila de separação · ~30 s", onClick: () => void syncTiny.handleSyncTiny(), disabled: syncTiny.syncing },
              { t: abertos.rodando ? "Processando abertos…" : "Processar abertos agora", sub: "aplica a TAG e aprova no Tiny os pedidos Shopee em aberto", onClick: () => void abertos.handle(), disabled: abertos.rodando },
              { t: "Usar o visual antigo", sub: "a tela de antes, com tudo que ela tinha", onClick: () => onVisual?.("antigo") },
            ]}
          />
        </header>

        {selImp && !selImp.online && (
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px", padding: "10px 14px", borderRadius: 12, background: "var(--pm-rs)", border: "1px solid var(--pm-r)" }}>
            <b style={{ color: "var(--pm-r)", fontWeight: 600 }}>A {selImp.nome} está offline</b>
            <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>As etiquetas ficam presas na fila até você trocar ou ela voltar.</span>
            <div style={{ flex: 1 }} />
            {outraOnline && (
              <button type="button" onClick={() => setPrinterId(outraOnline.id)} style={{ height: 38, padding: "0 12px", borderRadius: 9, border: 0, background: "var(--pm-a)", color: "var(--pm-oa)", cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
                Trocar para {outraOnline.nome}
              </button>
            )}
          </div>
        )}

        <FaixaPedeAcao cartoes={cartoes} emDia={emDia} carregando={isLoading} />

        <BarraAbas
          ativa={aba}
          abas={[
            { id: "fila", nome: "Fila", n: pedFila, onClick: () => setAba("fila") },
            { id: "multi", nome: "Multi SKU", n: pedMulti, onClick: () => setAba("multi") },
            { id: "lotes", nome: "Lotes do dia", n: lotesHoje?.length ?? null, onClick: () => setAba("lotes") },
            { id: "peso", nome: "Excesso de peso", n: pesoPendentes, onClick: () => setAba("peso") },
            { id: "monitor", nome: "Monitoramento", onClick: () => void navigate({ to: "/monitoramento" }) },
            { id: "hist", nome: "Histórico", onClick: () => void navigate({ to: "/historico-separacao", search: { modo: "tag" } }) },
          ]}
          direita={aba === "fila" ? (
            <>
              <span style={{ fontSize: 12, fontWeight: 600 }}>Meu turno</span>
              <Segmento<TurnoSep>
                altura={32}
                valor={turno}
                onValor={setTurno}
                ops={[
                  { id: "leves", nome: "Leves", sub: `até 4 kg · ${intBR(pedPorBanda(["ate_limite", "sem_peso"]))}` },
                  { id: "pesados", nome: "Pesados", sub: `acima de 4 kg · ${intBR(pedPorBanda(["entre", "acima", "sem_peso"]))}` },
                  { id: "todos", nome: "Todos", sub: intBR(pedFila) },
                ]}
              />
            </>
          ) : null}
        />

        {aba === "multi" && <MultiSkuPanel />}
        {aba === "peso" && <ExcessoPesoPainel />}
        {aba === "lotes" && (
          <LotesDoDia
            printerId={printerId}
            setPrinterId={setPrinterId}
            impressoras={impressoras}
            loadingImpressoras={loadingImpressoras}
            impressoraSelecionada={impressoraSelecionada}
            abertoInicial
          />
        )}

        {aba === "fila" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                <ChipEnvioSep nome="Todos" n={pedFila} on={!envioUnico} onClick={() => setSelectedEnvios(null)} />
                {envios.map((e) => (
                  <ChipEnvioSep
                    key={e}
                    nome={envioSep(e).curto}
                    cor={envioSep(e).cor}
                    n={soma(todosUnit.filter((r) => (r.tipo_envio ?? "—") === e), "qtd_pedidos")}
                    on={envioUnico === e}
                    onClick={() => setSelectedEnvios(envioUnico === e ? null : [e])}
                  />
                ))}
              </div>
              <Segmento<"todas" | "ottz" | "bumi">
                valor={lojaSel}
                onValor={(v) => setEmpresaFiltro(v === "todas" ? null : v)}
                ops={[{ id: "todas", nome: "Ottz e Bumi" }, { id: "ottz", nome: "Ottz" }, { id: "bumi", nome: "Bumi" }]}
              />
              <span style={{ display: "flex", alignItems: "center", gap: 6, height: 34, padding: "0 10px", borderRadius: 9, background: "var(--pm-as)", color: "var(--pm-at)", fontSize: 12, fontWeight: 600 }}>
                {turno === "pesados" ? "Peso: acima de 4 kg · meu turno" : turno === "leves" ? "Peso: até 4 kg · meu turno" : "Peso: todos"}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: 6, height: 34, padding: "0 10px", borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", flex: "1 1 200px", maxWidth: 320 }}>
                <Search className="h-3.5 w-3.5" style={{ color: "var(--pm-t3)" }} />
                <input
                  value={buscaSku}
                  onChange={(e) => setBuscaSku(e.target.value)}
                  placeholder="SKU, nome ou nº do pedido"
                  style={{ border: 0, outline: "none", background: "transparent", flex: 1, minWidth: 0, fontSize: 12.5, color: "var(--pm-t)" }}
                />
              </div>
              <BotaoFiltros grupos={grupoFiltros} nAtivos={nAtivos} nVis={filteredRows.length} onLimpar={limparFiltros} />
              <BotaoPm style={{ height: 34, fontSize: 12 }} disabled={unitarios.length === 0 || gerandoPdf} onClick={() => void imprimirPickingPdfUnico()}>
                <Printer className="h-3.5 w-3.5" /> {gerandoPdf ? "Montando…" : `Picking list (PDF) · ${intBR(unitarios.reduce((s, r) => s + Number(r.qtd_pedidos ?? 0), 0))} pedidos`}
              </BotaoPm>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--pm-t2)", cursor: "pointer" }}>
                <input type="checkbox" checked={pdfMontagemUnico} onChange={(e) => setPdfMontagemUnico(e.target.checked)} /> incluir montagem dos pedidos
              </label>
            </div>
            <FiltrosAtivos itens={ativos} />

            {pedidoHits && pedidoHits.length > 0 && (
              <div style={{ ...caixa, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 12px", fontSize: 12 }}>
                <span style={{ color: "var(--pm-t3)" }}>Pedido na fila:</span>
                {pedidoHits.slice(0, 5).map((h) => (
                  <span key={`${h.numero_ecommerce}-${h.venda_numero}`} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <b style={MONO}>{h.numero_ecommerce ?? h.venda_numero}</b>
                    <span style={{ color: "var(--pm-t3)" }}>{rotuloCanal(h.marca_canal)}</span>
                    {h.tag_lote ? <b style={{ ...MONO, padding: "1px 6px", borderRadius: 5, background: "var(--pm-t)", color: "var(--pm-s)" }}>{h.tag_lote}</b> : <span style={{ color: "var(--pm-am)", fontWeight: 600 }}>sem TAG</span>}
                    {(h.qtd_skus ?? 1) > 1 && <span style={{ color: "var(--pm-t3)" }}>(multi SKU · aba Multi SKU)</span>}
                  </span>
                ))}
                {pedidoHits.length > 5 && <span style={{ color: "var(--pm-t3)" }}>+{pedidoHits.length - 5}</span>}
              </div>
            )}
            {pedidoHits && pedidoHits.length === 0 && !buscaPedidoQ.isLoading && (
              <div style={{ ...caixa, borderStyle: "dashed", color: "var(--pm-t2)", fontSize: 12 }}>
                Nenhum pedido na fila com esse número. Pode já ter sido separado (veja o Histórico) ou ainda não veio do Tiny.
              </div>
            )}

            {isLoading && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {[1, 2, 3, 4, 5].map((k) => (
                  <div key={k} style={{ height: 70, borderRadius: 12, background: "var(--pm-s)", border: "1px solid var(--pm-b)", display: "flex", alignItems: "center", gap: 12, padding: "0 14px" }}>
                    <div style={{ width: 52, height: 52, borderRadius: 9, background: "var(--pm-sk)" }} />
                    <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ width: "40%", height: 12, borderRadius: 5, background: "var(--pm-sk)" }} />
                      <div style={{ width: "20%", height: 10, borderRadius: 5, background: "var(--pm-sk)" }} />
                    </div>
                    <div style={{ width: 180, height: 44, borderRadius: 10, background: "var(--pm-sk)" }} />
                  </div>
                ))}
              </div>
            )}
            {error && (
              <div style={{ ...caixa, background: "var(--pm-rs)", border: "1px solid var(--pm-r)", color: "var(--pm-r)" }}>
                Não deu para ler a fila agora: {(error as Error).message}.{" "}
                <button type="button" onClick={() => void atualizarFilaNovo()} style={{ border: 0, background: "transparent", color: "var(--pm-at)", textDecoration: "underline", cursor: "pointer" }}>tentar de novo</button>
              </div>
            )}
            {!isLoading && !error && grupos.length === 0 && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "48px 16px", borderRadius: 14, background: "var(--pm-s)", border: "1px solid var(--pm-b)", textAlign: "center" }}>
                <b style={{ fontSize: 20, fontWeight: 600 }}>Nada para separar 🎉</b>
                <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>
                  {todosUnit.length === 0
                    ? "A fila do galpão está zerada. Pedidos novos aparecem aqui sozinhos."
                    : "Nenhuma linha com estes filtros no seu turno. Troque para “Todos” ou limpe os filtros."}
                </span>
              </div>
            )}

            {grupos.map((g) => {
              const env = envioSep(g.tipo_envio);
              const doEnvio = todosUnit.filter((r) => (r.tipo_envio ?? "—") === g.tipo_envio);
              const selecionaveis = g.items.map((r) => r.tag_sugerida).filter((x): x is string => !!x && !bloqueados.has(x));
              const todosSel = selecionaveis.length > 0 && selecionaveis.every((x) => selGrupos.has(x));
              return (
                <div key={g.tipo_envio} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <CabecalhoGrupo
                    cor={env.cor}
                    nome={env.nome}
                    prio={env.prio}
                    tot={`${doEnvio.length} linhas · ${intBR(soma(doEnvio, "qtd_pedidos"))} pedidos · ${intBR(soma(doEnvio, "total_unidades"))} un`}
                    vis={`${g.items.length} no seu filtro`}
                    acao={selecionaveis.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setSelGrupos((prev) => {
                          const n2 = new Set(prev);
                          for (const x of selecionaveis) { if (todosSel) n2.delete(x); else n2.add(x); }
                          return n2;
                        })}
                        style={{ height: 26, padding: "0 8px", borderRadius: 7, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", fontSize: 11.5, color: "var(--pm-at)", fontWeight: 500 }}
                      >
                        {todosSel ? "tirar a seleção" : `selecionar as ${selecionaveis.length}`}
                      </button>
                    ) : null}
                  />
                  {g.items.map(linhaFila)}
                </div>
              );
            })}

            {pedMulti > 0 && (
              <button
                type="button"
                onClick={() => setAba("multi")}
                style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 10px", padding: "10px 14px", borderRadius: 12, border: "1px dashed var(--pm-bs)", background: "transparent", cursor: "pointer", textAlign: "left", fontSize: 12.5, color: "var(--pm-t2)" }}
              >
                <b style={{ fontWeight: 600, color: "var(--pm-t)" }}>Multi SKU</b>
                {multisTodos.length} combinações · {intBR(pedMulti)} pedidos ficam na aba Multi SKU, fora da impressão em massa
                <span style={{ color: "var(--pm-at)", fontWeight: 500 }}>Abrir Multi SKU →</span>
              </button>
            )}

            {selGrupos.size > 0 && !painel && (
              <BarraSelecao
                linhas={selRows.length}
                pedidos={selPed}
                onLimpar={() => setSelGrupos(new Set())}
                botoes={[
                  ...(selEmb > 0 ? [{ t: `Embalar impressos · ${intBR(selEmb)}`, tipo: "contorno" as const, onClick: () => void embalarTodosImpressos(selRows), disabled: massa !== null }] : []),
                  { t: "Reimprimir (forçar)", tipo: "perigo" as const, onClick: () => void imprimirTudoEmMassa(selRows, { forcar: true }), disabled: massa !== null },
                  { t: `Imprimir ${selRows.length} linhas (${intBR(selPed)} pedidos)`, tipo: "primario" as const, onClick: () => void imprimirTudoEmMassa(selRows), disabled: massa !== null },
                ]}
              />
            )}
          </div>
        )}

        {painel && <PainelImpressao {...painel} />}

        <ForcarEmbalarDialog
          open={forcarSku !== null}
          titulo={`Forçar embalado — ${forcarSku?.sku ?? ""} · ${forcarSku?.tipo_envio ?? ""}`}
          descricao={(() => {
            const agg = impressaoEstados?.porLinha.get(forcarSku ? linhaKeyDe(forcarSku) : "");
            return (
              <p>
                <strong>{agg?.total ?? 0}</strong> pedido(s) nesta linha serão marcados como embalados no Tiny — incluindo{" "}
                <strong>{(agg?.error ?? 0) + (agg?.ausente ?? 0)}</strong> sem confirmação de impressão e <strong>{agg?.sent ?? 0}</strong> ainda aguardando.
              </p>
            );
          })()}
          loading={embalandoKey === `sku:${forcarSku?.sku}:${forcarSku?.tipo_envio}`}
          onCancel={() => setForcarSku(null)}
          onConfirm={(nome, motivo) => {
            if (forcarSku) void embalarPorSku(forcarSku, { nome, motivo });
            setForcarSku(null);
          }}
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <Card className="p-4 border-destructive text-destructive text-sm">
        Erro ao carregar fila priorizada: {(error as Error).message}
      </Card>
    );
  }

  if ((rows?.length ?? 0) === 0) {
    return (
      <Card className="p-12 text-center">
        <PackageCheck className="h-12 w-12 mx-auto text-muted-foreground/50 mb-3" />
        <p className="text-muted-foreground">Fila vazia. Nada pra separar.</p>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <FaltaEstoqueDialog
        alvo={alvoFalta}
        por={perfil?.nome ?? null}
        onClose={() => { setAlvoFalta(null); setReportandoLinha(null); }}
        onFeito={() => { void qc.invalidateQueries({ queryKey: ["separacao"] }); }}
      />
      {massa && massa.fase ? (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-card border shadow-lg">
          {massa.fase === "concluido"
            ? <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            : <Loader2 className="h-4 w-4 animate-spin text-primary" />}
          <span className="text-sm font-medium tabular-nums">
            {massa.fase === "concluido" ? "Impressora concluiu" : "Impressora imprimindo"} — <b>{massa.etiquetas ?? 0}</b> etiqueta(s) enviada(s)
            <span className="ml-2 text-muted-foreground">
              · faltam <b className="text-foreground">{massa.pendentes ?? 0}</b> na fila · {massa.impressas ?? 0} confirmada(s)
            </span>
          </span>
          {massa.fase !== "concluido" && (
            <Button size="sm" variant="ghost" onClick={() => { fecharEsperaRef.current = true; }}>Fechar</Button>
          )}
        </div>
      ) : massa && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-card border shadow-lg">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          <span className="text-sm font-medium tabular-nums">
            {massaPausada ? "PAUSADO em" : massa.modo === "embalar" ? "Embalando linha" : "Imprimindo lote"} {massa.atual}/{massa.total} — <span className="font-mono">{massa.linha}</span>
            {massa.modo !== "embalar" && (
              <span className="ml-2 text-muted-foreground">
                · <b className="text-foreground">{massa.etiquetas ?? 0}</b> etiqueta(s) enviada(s){massa.previstas ? ` · ${massa.previstas} pedido(s) no filtro` : ""}
                {impProg?.etapa ? <> · <span className="font-mono">{impProg.etapa}</span></> : null}
              </span>
            )}
          </span>
          <Button size="sm" variant={massaPausada ? "default" : "secondary"}
            onClick={() => { pausaMassaRef.current = !pausaMassaRef.current; setMassaPausada(pausaMassaRef.current); }}>
            {massaPausada ? "Retomar" : "Pausar"}
          </Button>
          <Button size="sm" variant="destructive" onClick={() => { cancelarMassaRef.current = true; pausaMassaRef.current = false; }}>
            Parar após esta linha
          </Button>
        </div>
      )}
      {impProg && !massa && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-card border shadow-lg">
          {impProg.fase === "concluido"
            ? <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            : <Loader2 className="h-4 w-4 animate-spin text-primary" />}
          <span className="text-sm font-medium tabular-nums">
            {impProg.fase === "enviando" ? (
              <>
                Enviando <span className="font-mono">{impProg.rotulo}</span>
                {impProg.etapa ? <> — <span className="font-mono">{impProg.etapa}</span>{impProg.lotesTotal > 1 ? ` (${impProg.loteAtual}/${impProg.lotesTotal})` : ""}</> : null}
                <span className="ml-2 text-muted-foreground">· <b className="text-foreground">{impProg.etiquetas}</b> etiqueta(s) enviada(s)</span>
              </>
            ) : (
              <>
                {impProg.fase === "concluido" ? "Impressora concluiu" : "Impressora imprimindo"} <span className="font-mono">{impProg.rotulo}</span>
                <span className="ml-2 text-muted-foreground">
                  · <b className="text-foreground">{impProg.etiquetas}</b> enviada(s) · faltam <b className="text-foreground">{impProg.pendentes ?? 0}</b> na fila · {impProg.impressas ?? 0} confirmada(s)
                </span>
              </>
            )}
          </span>
          {impProg.fase === "impressora" && (
            <Button size="sm" variant="ghost" onClick={() => { fecharEsperaRef.current = true; }}>Fechar</Button>
          )}
        </div>
      )}
      {selGrupos.size > 0 && !massa && !impProg && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-card border shadow-lg">
          <span className="text-sm font-medium">{selGrupos.size} bloco(s) selecionado(s)</span>
          <Button size="sm" onClick={() => void aplicarTagVarios()} disabled={aplicandoLote} className="gap-1.5">
            {aplicandoLote ? <Loader2 className="h-4 w-4 animate-spin" /> : <TagIcon className="h-4 w-4" />}
            Aplicar TAG em massa
          </Button>
          <Button size="sm" variant="outline" className="gap-1.5"
            disabled={massa !== null}
            onClick={() => void imprimirTudoEmMassa((rows ?? []).filter((r) => r.tag_sugerida && selGrupos.has(r.tag_sugerida)))}
            title="Aplica TAG (se faltar) e imprime só os blocos selecionados, na ordem de prioridade">
            <Printer className="h-4 w-4" /> Imprimir selecionados
          </Button>
          <Button size="sm" variant="ghost" className="gap-1.5 text-destructive hover:text-destructive"
            disabled={massa !== null}
            onClick={() => void imprimirTudoEmMassa((rows ?? []).filter((r) => r.tag_sugerida && selGrupos.has(r.tag_sugerida)), { forcar: true })}
            title="Reimprime as etiquetas dos blocos selecionados MESMO que já tenham saído (aviso antes)">
            <AlertTriangle className="h-4 w-4" /> Reimprimir selecionados (forçar)
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelGrupos(new Set())}>Limpar</Button>
        </div>
      )}
      <SeparacaoTotaisCards />
      <SaudeEtiquetasFaixa />
      <MensagemLoteDialog alvo={msgLinha} onClose={() => setMsgLinha(null)} enviadoPor={perfil?.nome ?? null} />
      <LotesDoDia
        printerId={printerId}
        setPrinterId={setPrinterId}
        impressoras={impressoras}
        loadingImpressoras={loadingImpressoras}
        impressoraSelecionada={impressoraSelecionada}
      />


      {/* Chips de envio (filtro + contagem) + busca — os chips SÃO o filtro */}
      <div className="flex flex-wrap items-center gap-2">
        <ChipEnvio
          label="Todos"
          count={totais.pedidos}
          active={selectedEnvios === null || selectedEnvios.length === enviosDisponiveis.length}
          onClick={() => setSelectedEnvios(null)}
        />
        {enviosDisponiveis.map((env) => {
          const cfg = ENVIO_HEADER[env];
          const grupo = grupos.find((g) => g.tipo_envio === env);
          const pedidos = grupo ? grupo.items.reduce((s, r) => s + (r.qtd_pedidos ?? 0), 0) : 0;
          return (
            <ChipEnvio
              key={env}
              label={env}
              count={pedidos}
              color={cfg?.bg}
              textColor={cfg?.text}
              active={enviosAtivosSet.has(env)}
              isER={env === "ER"}
              onClick={(e) => toggleEnvio(env, e.ctrlKey || e.metaKey)}
            />
          );
        })}
        {multis.length > 0 && (
          <span className="flex items-center gap-2 rounded-[9px] border border-border bg-card pl-3.5 pr-2 py-[7px] text-[12.5px] font-semibold text-secondary-foreground">
            MULTI
            <span className="rounded-md bg-muted text-muted-foreground px-1.5 py-0.5 text-[11.5px] font-mono tabular-nums">
              {formatNumber(multis.reduce((s, r) => s + (r.qtd_pedidos ?? 0), 0))}
            </span>
          </span>
        )}
        {(() => {
          // total de PEDIDOS com falta reportada (todas as linhas, sem filtro)
          let f = 0;
          for (const v of tagsPorLinha?.values() ?? []) f += v.falta;
          if (f === 0 && !soSemEstoque) return null;
          return (
            <button
              type="button"
              onClick={() => setSoSemEstoque((v) => !v)}
              className={cn(
                "flex items-center gap-2 rounded-[9px] border pl-3 pr-2 py-[7px] text-[12.5px] font-semibold transition-colors",
                soSemEstoque
                  ? "bg-amber-500 border-amber-500 text-white"
                  : "bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800",
              )}
              title="Só linhas com falta de estoque reportada"
            >
              <PackageX className="h-3.5 w-3.5" />
              SEM ESTOQUE
              <span
                className={cn(
                  "rounded-md px-1.5 py-0.5 text-[11.5px] font-mono tabular-nums",
                  soSemEstoque ? "bg-white/25 text-white" : "bg-amber-100 text-amber-800 dark:bg-amber-900/50",
                )}
              >
                {formatNumber(f)}
              </span>
            </button>
          );
        })()}
        {(() => {
          let hoje = 0, amanha = 0;
          for (const v of riscoPorLinha?.values() ?? []) { hoje += v.hoje; amanha += v.amanha; }
          const chip = (id: "hoje" | "amanha", rotulo: string, n: number, corOn: string, corOff: string, corN: string) => {
            if (n === 0 && riscoFiltro !== id) return null;
            const on = riscoFiltro === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setRiscoFiltro(on ? null : id)}
                className={cn("flex items-center gap-2 rounded-[9px] border pl-3 pr-2 py-[7px] text-[12.5px] font-semibold transition-colors", on ? corOn : corOff)}
                title={`Pedidos ainda na fila que a Shopee cancela automaticamente ${id === "hoje" ? "HOJE" : "amanhã"} se não forem despachados. Embalados que só esperam coleta não estão na fila — veja a faixa acima.`}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {rotulo}
                <span className={cn("rounded-md px-1.5 py-0.5 text-[11.5px] font-mono tabular-nums", on ? "bg-white/25 text-white" : corN)}>
                  {formatNumber(n)}
                </span>
              </button>
            );
          };
          return (
            <>
              {chip("hoje", "CANCELA HOJE", hoje,
                "bg-red-600 border-red-600 text-white",
                "bg-red-50 border-red-300 text-red-700 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800",
                "bg-red-100 text-red-800 dark:bg-red-900/50")}
              {chip("amanha", "CANCELA AMANHÃ", amanha,
                "bg-orange-500 border-orange-500 text-white",
                "bg-orange-50 border-orange-300 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800",
                "bg-orange-100 text-orange-800 dark:bg-orange-900/50")}
            </>
          );
        })()}
        {(flexFila?.total ?? 0) > 0 || soFlex ? (
          <button
            type="button"
            onClick={() => setSoFlex((v) => !v)}
            className={cn(
              "flex items-center gap-2 rounded-[9px] border pl-3 pr-2 py-[7px] text-[12.5px] font-semibold transition-colors",
              soFlex
                ? "bg-yellow-400 border-yellow-400 text-yellow-950"
                : "bg-yellow-50 border-yellow-300 text-yellow-900 dark:bg-yellow-950/40 dark:text-yellow-300 dark:border-yellow-800",
            )}
            title="Só pedidos do Mercado Livre Flex (entrega no mesmo dia pelo entregador do Flex)"
          >
            <Zap className="h-3.5 w-3.5" />
            ML FLEX
            <span className={cn("rounded-md px-1.5 py-0.5 text-[11.5px] font-mono tabular-nums", soFlex ? "bg-white/40" : "bg-yellow-100 dark:bg-yellow-900/50")}>
              {formatNumber(flexFila?.total ?? 0)}
            </span>
          </button>
        ) : null}
        {/* filtro por empresa: linha entra se tem pedido da empresa */}
        <div className="inline-flex rounded-[9px] border bg-card p-0.5">
          {([["ottz", "Ottz"], ["bumi", "Bumi"]] as const).map(([id, rot]) => (
            <button
              key={id}
              type="button"
              onClick={() => setEmpresaFiltro((v) => (v === id ? null : id))}
              className={cn("px-2.5 py-1.5 text-xs font-semibold rounded-md transition",
                empresaFiltro === id ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground")}
              title={`Só linhas com pedido da ${rot} (Shopee, ML e TikTok da empresa)`}
            >
              {rot}
            </button>
          ))}
        </div>
        {/* filtro por banda de peso — multi-seleção; limites (4 e 8 kg) vêm do banco */}
        {(() => {
          const cont: Record<string, number> = { ate_limite: 0, entre: 0, acima: 0, sem_peso: 0 };
          for (const v of pesoPorLinha?.values() ?? []) cont[v.banda ?? "sem_peso"] = (cont[v.banda ?? "sem_peso"] ?? 0) + Number(v.pedidos ?? 0);
          const primeiro = pesoPorLinha?.values().next().value;
          const lim1 = primeiro?.limite_kg != null ? fmtPeso(Number(primeiro.limite_kg)) : "4 kg";
          const lim2 = primeiro?.limite2_kg != null ? fmtPeso(Number(primeiro.limite2_kg)) : "8 kg";
          const botao = (id: string, rot: string, dica: string) => {
            const n = cont[id] ?? 0;
            if (id === "sem_peso" && n === 0 && !bandasPeso.has(id)) return null;
            const on = bandasPeso.has(id);
            return (
              <button
                key={id}
                type="button"
                onClick={() => setBandasPeso((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id); else next.add(id);
                  return next;
                })}
                className={cn("px-2.5 py-1.5 text-xs font-semibold rounded-md transition inline-flex items-center gap-1.5",
                  on ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground")}
                title={`${dica} — clique para combinar bandas`}
              >
                {rot}
                <span className="font-mono tabular-nums opacity-70">{formatNumber(n)}</span>
              </button>
            );
          };
          return (
            <div className="inline-flex rounded-[9px] border bg-card p-0.5">
              <span className="self-center pl-2 pr-1 text-[11px] font-semibold text-muted-foreground">
                <Weight className="h-3.5 w-3.5 inline" />
              </span>
              {botao("ate_limite", `Até ${lim1}`, `Pedidos de até ${lim1} (peso do cadastro do Tiny)`)}
              {botao("entre", `${lim1} a ${lim2}`, `Pedidos acima de ${lim1} até ${lim2}`)}
              {botao("acima", `Acima de ${lim2}`, `Pedidos acima de ${lim2}`)}
              {botao("sem_peso", "Sem peso", "Pedido com item sem peso no cadastro do Tiny")}
            </div>
          );
        })()}
        {fullCount != null && fullCount > 0 && (
          <span
            className="rounded-[9px] border border-dashed border-border bg-muted/40 px-3 py-[7px] text-[11.5px] text-muted-foreground"
            title="Full é separado pelo marketplace, não no galpão"
          >
            Full (fora do galpão): {formatNumber(fullCount)}
          </span>
        )}
        <div className="flex-1" />
        <Button
          size="sm"
          variant="outline"
          className="h-9 gap-1.5"
          disabled={massa !== null || filteredRows.length === 0}
          onClick={() => void imprimirTudoEmMassa(filteredRows)}
          title="Aplica as TAGs que faltam e imprime todos os lotes do filtro atual, na ordem de prioridade"
        >
          {massa ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
          Imprimir tudo ({formatNumber(totais.pedidos)})
        </Button>
        {(() => {
          const n = filteredRows.reduce((s2, r) => s2 + pedidosImpressosDaLinha(r), 0);
          return (
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5"
              disabled={massa !== null || n === 0}
              onClick={() => void embalarTodosImpressos()}
              title="Marca como embalado no Tiny todos os pedidos do filtro com etiqueta impressa e confirmada"
            >
              <Package className="h-3.5 w-3.5" />
              Embalar impressos ({formatNumber(n)})
            </Button>
          );
        })()}
        <span className="text-[12px] text-muted-foreground tabular-nums hidden md:inline">
          {formatNumber(totais.tags)} TAGs · {formatNumber(totais.pedidos)} pedidos · {formatNumber(totais.unidades)} un.
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              className={cn(
                "h-9 min-w-[168px] justify-start text-sm bg-card font-normal",
                prazoFiltro.length > 0 && "border-primary text-primary font-medium",
              )}
              title="Filtra os SKUs pelo prazo de despacho mais próximo do grupo — pode marcar mais de uma faixa"
            >
              <Hourglass className="h-3.5 w-3.5 mr-1 shrink-0" />
              {prazoFiltro.length === 0
                ? "Prazo: todos"
                : FAIXAS_PRAZO.filter((f) => prazoFiltro.includes(f.id)).map((f) => f.curto).join(" + ")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuCheckboxItem
              checked={prazoFiltro.length === 0}
              onCheckedChange={() => setPrazoFiltro([])}
              onSelect={(e) => e.preventDefault()}
            >
              Todos os prazos
            </DropdownMenuCheckboxItem>
            {FAIXAS_PRAZO.map((f) => (
              <DropdownMenuCheckboxItem
                key={f.id}
                checked={prazoFiltro.includes(f.id)}
                onCheckedChange={(on) =>
                  setPrazoFiltro((prev) => (on ? [...prev, f.id] : prev.filter((x) => x !== f.id)))
                }
                onSelect={(e) => e.preventDefault()}
              >
                {f.label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="relative w-full sm:w-auto sm:min-w-[240px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={buscaSku}
            onChange={(e) => setBuscaSku(e.target.value)}
            placeholder="Buscar por SKU, nome ou nº do pedido…"
            className="pl-8 h-9 text-sm bg-card"
          />
        </div>
      </div>

      {/* Resultado da busca por nº de pedido: diz ONDE o pedido está (linha/TAG). */}
      {pedidoHits && pedidoHits.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap text-xs bg-card border rounded-lg px-3 py-2">
          <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          {pedidoHits.slice(0, 5).map((h) => (
            <span key={`${h.numero_ecommerce}-${h.venda_numero}`} className="inline-flex items-center gap-1.5">
              <span className="font-mono font-semibold">{h.numero_ecommerce ?? h.venda_numero}</span>
              <span className="text-muted-foreground">· {rotuloCanal(h.marca_canal)} ·</span>
              {h.tag_lote ? (
                <span className="font-mono font-bold px-1.5 py-0.5 rounded bg-foreground text-background">{h.tag_lote}</span>
              ) : (
                <span className="text-amber-600 font-medium">sem TAG</span>
              )}
              {(h.qtd_skus ?? 1) > 1 && (
                <span className="text-muted-foreground">(multi-SKU — fora das linhas)</span>
              )}
            </span>
          ))}
          {pedidoHits.length > 5 && (
            <span className="text-muted-foreground">+{pedidoHits.length - 5} pedido(s)</span>
          )}
        </div>
      )}
      {pedidoHits && pedidoHits.length === 0 && !buscaPedidoQ.isLoading && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground bg-card border border-dashed rounded-lg px-3 py-2">
          <Search className="h-3.5 w-3.5 shrink-0" />
          Nenhum pedido na fila com esse número — pode já ter sido separado (veja o Histórico de Separação) ou ainda não sincronizou do Tiny.
        </div>
      )}

      {/* Blocos unitários por envio */}
      {grupos.map((g) => {
        const cfg = ENVIO_HEADER[g.tipo_envio];
        const bg = cfg?.bg ?? "#6B7280";
        const color = cfg?.text ?? "#FFFFFF";
        const label = cfg?.label ?? g.tipo_envio;
        const tags = g.items.length;
        const pedidos = g.items.reduce((s, r) => s + (r.qtd_pedidos ?? 0), 0);
        const unidades = g.items.reduce(
          (s, r) => s + Number(r.total_unidades ?? 0),
          0,
        );
        return (
          <div key={g.tipo_envio} className="space-y-2">
            <div
              className="rounded-[12px] px-4 py-3 flex items-center justify-between gap-4 border"
              style={{ backgroundColor: `${bg}14`, borderColor: `${bg}33` }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className="inline-flex items-center gap-1 font-mono font-bold text-[11.5px] tracking-[0.04em] px-2 py-1 rounded-md shrink-0"
                  style={{ backgroundColor: bg, color }}
                >
                  {cfg?.icon && <Zap className="h-3 w-3" />}
                  {g.tipo_envio}
                </span>
                <span className="text-[14px] font-semibold text-foreground truncate">{label}</span>
              </div>
              <div className="text-[12px] text-muted-foreground font-mono tabular-nums shrink-0">
                {formatNumber(tags)} TAGs · {formatNumber(pedidos)} pedidos · {formatNumber(unidades)} unidades
              </div>
            </div>

            <div className="grid gap-2">
              {g.items.map((item) => {
                const isER = item.tipo_envio === "ER";
                const skuKey = `${item.sku}|${item.tipo_envio}`;
                const busyImprimir = imprimindoKey === `sku:${item.sku}:${item.tipo_envio}`;
                const busyEmbalar = embalandoKey === `sku:${item.sku}:${item.tipo_envio}`;
                const isExpanded = expandedSku.has(skuKey);
                return (
                  <div key={`${item.prioridade}-${item.sku}-${item.tipo_envio}-${item.qtd_unidades}`}>
                  <Card
                    className={cn(
                      "p-3 flex items-center gap-4",
                      isER && "border-destructive/40",
                    )}
                  >
                    {/* Menu de ações da LINHA (⋮), como no Tiny — primeira
                        coisa da linha (24/ago). */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0 shrink-0"
                          disabled={reportandoLinha === skuKey}
                          title="Ações da linha"
                        >
                          {reportandoLinha === skuKey ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <MoreVertical className="h-4 w-4" />
                          )}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-64">
                        <DropdownMenuItem
                          onClick={() => setMsgLinha({
                            tipo: "linha",
                            sku: item.sku ?? null,
                            tipoEnvio: item.tipo_envio ?? null,
                            tagSugerida: item.tag_sugerida ?? null,
                            rotulo: `${item.sku ?? "?"} · ${item.tipo_envio ?? ""} (${formatNumber(item.qtd_pedidos ?? 0)} pedidos)`,
                          })}
                        >
                          <MessageSquare className="h-4 w-4 mr-2" />
                          Mensagem aos clientes (Shopee)
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={reportandoLinha !== null}
                          onClick={() => void reportarFaltaLinha(item)}
                          className="text-amber-700 dark:text-amber-400 focus:text-amber-700"
                        >
                          <PackageX className="h-4 w-4 mr-2" />
                          Reportar falta de estoque ({formatNumber(item.qtd_pedidos ?? 0)} pedidos)
                        </DropdownMenuItem>
                        {(tagsPorLinha?.get(linhaKeyDe(item))?.falta ?? 0) > 0 && item.sku ? (
                          <DropdownMenuItem
                            onClick={() => {
                              void desfazerZeramento(String(item.sku), perfil?.nome ?? null)
                                .then((ok) => { if (ok) void qc.invalidateQueries({ queryKey: ["separacao"] }); });
                            }}
                          >
                            <PackageCheck className="h-4 w-4 mr-2" />
                            Estoque voltou (desfazer balanço no Tiny)
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem
                          onClick={() => {
                            const chave = linhaKeyDe(item);
                            void editarObsSeparacao("linha", chave,
                              obsSepQ.data?.get(`linha|${chave}`)?.texto, perfil?.nome ?? null,
                            ).then((mudou) => { if (mudou) void qc.invalidateQueries({ queryKey: ["separacao", "obs"] }); });
                          }}
                        >
                          <StickyNote className="h-4 w-4 mr-2" />
                          {obsSepQ.data?.get(`linha|${linhaKeyDe(item)}`) ? "Editar observação…" : "Adicionar observação…"}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          disabled={imprimindoKey !== null}
                          onClick={() => {
                            // Reimpressão FORÇADA: ignora a proteção contra etiqueta
                            // em dobro. Só para etiqueta perdida/rasgada.
                            if (!window.confirm(
                              `ATENÇÃO — reimprimir ${item.sku ?? ""} · ${item.tipo_envio ?? ""}

` +
                              `Vai sair DE NOVO etiqueta que JÁ FOI IMPRESSA. Se a anterior ainda existir, ` +
                              `o pacote pode receber duas etiquetas (risco de extravio/devolução).

` +
                              `Use só se as etiquetas anteriores foram perdidas, rasgadas ou saíram na impressora errada.

` +
                              `Confirmar a reimpressão?`,
                            )) return;
                            void imprimirPorSku(item, { forcar: true });
                          }}
                        >
                          <Printer className="h-4 w-4 mr-2" />
                          Reimprimir etiquetas (forçar)…
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    {/* Checkbox à esquerda, como no Tiny (pedido do dono,
                        24/ago). Mesma semântica do antigo "marcar p/ TAG em
                        massa" que ficava no bloco da TAG à direita. */}
                    {(() => {
                      const grupoSel = item.tag_sugerida ?? "";
                      const infoSel = tagsPorLinha?.get(linhaKeyDe(item));
                      const jaTemTag = (infoSel?.estado ?? "sem_tag") === "com_tag";
                      return (
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-primary shrink-0 cursor-pointer disabled:opacity-30 disabled:cursor-default"
                          checked={selGrupos.has(grupoSel)}
                          disabled={!grupoSel || bloqueados.has(grupoSel)}
                          onChange={(ev) => toggleGrupo(grupoSel, ev.target.checked)}
                          title={jaTemTag ? "Já tem TAG — selecione para imprimir" : "Marcar p/ TAG em massa ou imprimir"}
                        />
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => toggleExpand(skuKey)}
                      className="p-1 rounded hover:bg-muted shrink-0"
                      title={isExpanded ? "Recolher" : "Ver pedidos"}
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </button>
                    <div className="text-2xl md:text-3xl font-bold text-muted-foreground w-14 text-center tabular-nums shrink-0">
                      #{item.prioridade}
                    </div>
                    <ProdutoFoto src={item.foto_capa} alt={item.sku ?? "produto"} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 font-mono text-sm md:text-base font-semibold">
                        <span>{item.sku ?? "—"}</span>
                        <span className="text-muted-foreground">·</span>
                        <span>{item.tipo_envio ?? ""}</span>
                        <span className="text-muted-foreground">·</span>
                        <UnBadge n={item.qtd_unidades ?? 1} />
                        {(() => {
                          const f = tagsPorLinha?.get(linhaKeyDe(item))?.falta ?? 0;
                          if (f <= 0) return null;
                          return (
                            <>
                              <span
                                className="inline-flex items-center gap-1 text-[11px] font-sans font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                                title={`${f} pedido(s) desta linha com falta de estoque reportada`}
                              >
                                <PackageX className="h-3 w-3" /> sem estoque ({f})
                              </span>
                              <ConferenciaBadge c={confFaltaQ.data?.get(item.sku ?? "")} />
                            </>
                          );
                        })()}
                        <RiscoBadge info={riscoPorLinha?.get(linhaKeyDe(item))} />
                        <FlexBadge n={flexFila?.porLinha.get(linhaKeyDe(item))} />
                        <PesoBadge info={pesoPorLinha?.get(linhaKeyDe(item))} />
                      </div>
                      <div
                        className="text-sm text-muted-foreground truncate"
                        title={item.nome_produto ?? ""}
                      >
                        {item.nome_produto ?? "—"}
                      </div>
                      <ObsLinha obs={obsSepQ.data?.get(`linha|${linhaKeyDe(item)}`)} />
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <div className="flex flex-col items-center gap-0.5 w-24">
                        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Prazo</span>
                        <PrazoBadge iso={prazosPorLinha?.get(linhaKeyDe(item)) ?? null} />
                      </div>
                      <div
                        className={cn(
                          "px-4 py-2 rounded-lg font-bold text-lg md:text-xl tabular-nums",
                          isER
                            ? "bg-destructive text-destructive-foreground"
                            : "bg-primary text-primary-foreground",
                        )}
                      >
                        {formatNumber(item.qtd_pedidos ?? 0)} pedidos
                      </div>
                      <div className="text-right text-xs text-muted-foreground w-20">
                        <div className="font-semibold text-sm text-foreground tabular-nums">
                          {formatNumber(Number(item.total_unidades ?? 0))}
                        </div>
                        unidades
                      </div>
                      {(() => {
                        const grupo = item.tag_sugerida ?? "";
                        // Fonte da verdade: tag_lote dos pedidos ATUAIS da linha
                        // (view_separacao_pedidos), não lotesHoje. Isso evita mostrar
                        // tag velha quando pedidos novos entraram sem tag.
                        const linhaKey = linhaKeyDe(item);
                        const info = tagsPorLinha?.get(linhaKey);
                        const estado = info?.estado ?? "sem_tag";
                        const tagAtual = info?.tag;
                        const lote = tagAtual ? lotesPorTag.get(tagAtual) : undefined;

                        if (estado === "com_tag" && tagAtual) {
                          return (
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(tagAtual)}
                              className={cn(
                                "inline-flex items-center gap-1 font-mono font-semibold text-sm px-3 py-2 rounded-md w-28 justify-center",
                                lote?.status === "embalada"
                                  ? "bg-green-100 text-green-800 dark:bg-green-950/40 dark:text-green-300"
                                  : "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
                              )}
                              title="Copiar tag"
                            >
                              <TagIcon className="h-3 w-3" />
                              {tagAtual}
                            </button>
                          );
                        }
                        // sem_tag, parcial ou tags_mistas → a TAG nasce ao clicar em
                        // Imprimir (botão único, 14/set): reserva no sistema, imprime,
                        // marca no Tiny só quem saiu. Aqui só o estado.
                        return (
                          <div className="flex flex-col items-end gap-1">
                            <div
                              className="inline-flex items-center justify-center gap-1 text-[10px] text-muted-foreground w-28 px-2 py-2 rounded-md border border-dashed leading-tight text-center"
                              title="A TAG é criada quando você clica em Imprimir etiqueta e marcada no Tiny só nos pedidos que saírem"
                            >
                              {aplicando === grupo ? (
                                <><Loader2 className="h-3 w-3 animate-spin" /> TAG no Tiny…</>
                              ) : (
                                <><TagIcon className="h-3 w-3" /> TAG ao imprimir</>
                              )}
                            </div>
                            {estado === "parcial" && tagAtual && (
                              <div className="text-[10px] text-amber-700 dark:text-amber-400 max-w-[220px] text-right leading-tight">
                                {info?.comTag} c/ TAG <span className="font-mono">{tagAtual}</span>, {info?.semTag} sem TAG
                              </div>
                            )}
                            {estado === "tags_mistas" && (
                              <div className="text-[10px] text-amber-700 dark:text-amber-400 max-w-[220px] text-right leading-tight">
                                Pedidos com TAGs diferentes nesta linha
                              </div>
                            )}
                            {bloqueados.has(grupo) && (
                              <div className="text-[10px] text-amber-700 dark:text-amber-400 max-w-[220px] text-right leading-tight">
                                Verifique no painel de Lotes se a TAG foi criada antes de tentar de novo.
                                <button
                                  type="button"
                                  onClick={() => desbloquear(grupo)}
                                  className="ml-1 underline"
                                >
                                  Reabilitar
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      <div className="flex flex-col gap-1">
                        <Button
                          size="sm"
                          variant="default"
                          disabled={busyImprimir || imprimindoKey !== null || aplicando !== null}
                          onClick={() => void imprimirComTag(item)}
                          className="w-36"
                          title="Um clique: cria a TAG (se a linha ainda não tem), imprime as etiquetas e marca a TAG no Tiny só nos pedidos que saírem"
                        >
                          {busyImprimir ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <>
                              <Printer className="h-3 w-3 mr-1" />
                              Imprimir etiqueta
                            </>
                          )}
                        </Button>
                        {/* Reimpressão FORÇADA visível (o item do menu ⋮ não era
                            encontrado pela operação). Só em linha que já tem TAG. */}
                        {(() => {
                          const estTag = tagsPorLinha?.get(linhaKeyDe(item))?.estado ?? "sem_tag";
                          if (estTag === "sem_tag") return null;
                          return (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="w-36 text-destructive hover:text-destructive text-xs h-7"
                              disabled={busyImprimir || imprimindoKey !== null}
                              title="Imprime DE NOVO etiquetas já impressas desta linha (fura a proteção contra duplicata)"
                              onClick={() => {
                                if (!window.confirm(
                                  `ATENÇÃO — reimprimir ${item.sku ?? ""} · ${item.tipo_envio ?? ""}

` +
                                  `Vai sair DE NOVO etiqueta que JÁ FOI IMPRESSA. Se a anterior ainda existir, ` +
                                  `o pacote pode receber duas etiquetas (risco de extravio/devolução).

` +
                                  `Use só se as etiquetas anteriores foram perdidas, rasgadas ou saíram na impressora errada.

` +
                                  `Confirmar a reimpressão?`,
                                )) return;
                                void imprimirPorSku(item, { forcar: true });
                              }}
                            >
                              <Printer className="h-3 w-3 mr-1" />
                              Reimprimir (forçar)
                            </Button>
                          );
                        })()}
                        {(() => {
                          const linhaKey = linhaKeyDe(item);
                          const agg = impressaoEstados?.porLinha.get(linhaKey);
                          const estBtn = estadoBotaoLinha(agg);
                          const liberados = (agg?.done ?? 0) + (agg?.forcado ?? 0);
                          const total = agg?.total ?? 0;
                          const bloq = (agg?.error ?? 0) + (agg?.ausente ?? 0);
                          const aguard = agg?.sent ?? 0;

                          if (estBtn === "vazio") {
                            return (
                              <Button size="sm" variant="outline" disabled className="w-36">
                                <Package className="h-3 w-3 mr-1" />
                                Marcar embalado
                              </Button>
                            );
                          }
                          if (estBtn === "aguardando") {
                            return (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled
                                className="w-36 bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300"
                                title={`${aguard} pedido(s) aguardando confirmação de impressão`}
                              >
                                <Hourglass className="h-3 w-3 mr-1" />
                                Aguardando {aguard}
                              </Button>
                            );
                          }
                          if (estBtn === "bloqueado") {
                            return (
                              <div className="flex flex-col gap-1">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled
                                  className="w-36 opacity-60"
                                  title="Nenhuma etiqueta confirmada — imprima antes"
                                >
                                  <Package className="h-3 w-3 mr-1" />
                                  Bloqueado ({bloq})
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="w-36 text-destructive hover:text-destructive text-xs h-7"
                                  disabled={busyEmbalar || embalandoKey !== null}
                                  onClick={() => setForcarSku(item)}
                                >
                                  <AlertTriangle className="h-3 w-3 mr-1" />
                                  Forçar embalar
                                </Button>
                              </div>
                            );
                          }
                          // liberado ou parcial
                          return (
                            <div className="flex flex-col gap-1">
                              <Button
                                size="sm"
                                variant={estBtn === "liberado" ? "default" : "secondary"}
                                disabled={busyEmbalar || embalandoKey !== null}
                                onClick={() => void embalarPorSku(item)}
                                className="w-36"
                                title={
                                  estBtn === "liberado"
                                    ? "Todos os pedidos com impressão confirmada"
                                    : `Só ${liberados} de ${total} pedidos serão embalados agora`
                                }
                              >
                                {busyEmbalar ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <>
                                    <Package className="h-3 w-3 mr-1" />
                                    {estBtn === "liberado"
                                      ? "Marcar embalado"
                                      : `Embalar ${liberados}/${total}`}
                                  </>
                                )}
                              </Button>
                              {estBtn === "parcial" && (bloq > 0 || aguard > 0) && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="w-36 text-destructive hover:text-destructive text-xs h-7"
                                  disabled={busyEmbalar || embalandoKey !== null}
                                  onClick={() => setForcarSku(item)}
                                  title={`${bloq} bloqueado(s), ${aguard} aguardando`}
                                >
                                  <AlertTriangle className="h-3 w-3 mr-1" />
                                  Forçar restante
                                </Button>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    </div>
                  </Card>
                  {isExpanded && (
                    <PedidosDoSku
                      sku={item.sku}
                      tipoEnvio={item.tipo_envio}
                      tagSugerida={item.tag_sugerida}
                      imprimindoKey={imprimindoKey}
                      embalandoKey={embalandoKey}
                      onImprimir={imprimirPedido}
                      onEmbalar={embalarPedido}
                      estadosPorSep={impressaoEstados?.porSep}
                      flexSeps={flexFila?.seps}
                      soFlex={soFlex}
                    />
                  )}
                  </div>

                );
              })}
            </div>
          </div>
        );
      })}

      {/* Bloco Multi-SKU */}
      {multis.length > 0 && (
        <div className="space-y-2">
          <div className="rounded-md px-4 py-3 flex items-center justify-between gap-4 bg-purple-600 text-white">
            <div className="flex items-center gap-2 font-semibold text-sm md:text-base">
              <BoxesIcon className="h-4 w-4" />
              📦 MÚLTIPLOS SKUs
            </div>
            <div className="text-xs md:text-sm opacity-90">
              {formatNumber(multis.length)} combinações ·{" "}
              {formatNumber(multis.reduce((s, r) => s + (r.qtd_pedidos ?? 0), 0))} pedidos
            </div>
          </div>
          <div className="grid gap-2">
            {multis.map((item) => (
              <Card
                key={`multi-${item.prioridade}-${item.sku}-${item.tipo_envio}`}
                className="p-3 flex items-center gap-4 border-purple-300/60 dark:border-purple-900/60"
              >
                <div className="text-2xl md:text-3xl font-bold text-muted-foreground w-14 text-center tabular-nums shrink-0">
                  #{item.prioridade}
                </div>
                <div className="w-20 h-20 rounded-md bg-purple-50 dark:bg-purple-950/30 flex flex-col items-center justify-center text-purple-700 dark:text-purple-300 shrink-0 border border-purple-200 dark:border-purple-900">
                  <BoxesIcon className="h-6 w-6" />
                  <span className="text-[9px] mt-0.5">combo</span>
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm md:text-base font-semibold break-words">
                    {item.nome_produto ?? item.sku ?? "—"}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1 flex items-center gap-2">
                    <span
                      className="inline-block px-2 py-0.5 rounded-full text-[10px] font-medium"
                      style={{
                        backgroundColor:
                          ENVIO_HEADER[item.tipo_envio ?? ""]?.bg ?? "#6B7280",
                        color:
                          ENVIO_HEADER[item.tipo_envio ?? ""]?.text ?? "#FFFFFF",
                      }}
                    >
                      {item.tipo_envio ?? "—"}
                    </span>
                    <span className="font-mono">{item.sku ?? ""}</span>
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <RiscoBadge info={riscoPorLinha?.get(linhaKeyDe(item))} />
                  <FlexBadge n={flexFila?.porLinha.get(linhaKeyDe(item))} />
                  <div className="px-4 py-2 rounded-lg font-bold text-lg md:text-xl tabular-nums bg-purple-600 text-white">
                    {formatNumber(item.qtd_pedidos ?? 0)} pedidos
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      <ForcarEmbalarDialog
        open={forcarSku !== null}
        titulo={`Forçar embalado — ${forcarSku?.sku ?? ""} · ${forcarSku?.tipo_envio ?? ""}`}
        descricao={
          (() => {
            const linhaKey = forcarSku ? linhaKeyDe(forcarSku) : "";
            const agg = impressaoEstados?.porLinha.get(linhaKey);
            const bloq = (agg?.error ?? 0) + (agg?.ausente ?? 0);
            const aguard = agg?.sent ?? 0;
            const total = agg?.total ?? 0;
            return (
              <p>
                <strong>{total}</strong> pedido(s) nesta linha serão marcados
                como embalados no Tiny — incluindo <strong>{bloq}</strong> sem
                confirmação de impressão e <strong>{aguard}</strong> ainda
                aguardando.
              </p>
            );
          })()
        }
        loading={embalandoKey === `sku:${forcarSku?.sku}:${forcarSku?.tipo_envio}`}
        onCancel={() => setForcarSku(null)}
        onConfirm={(nome, motivo) => {
          if (forcarSku) void embalarPorSku(forcarSku, { nome, motivo });
          setForcarSku(null);
        }}
      />
    </div>
  );
}

export const Route = createFileRoute("/separacao")({
  component: SeparacaoPage,
});

interface SeparacaoRow {
  separacao_id: number;
  numero_pedido: string | null;
  numero_ecommerce: string | null;
  marca_canal: string | null;
  tipo: "unitario" | "multi_sku" | string;
  sku: string | null;
  nome_produto: string | null;
  qtd_unidades: number | null;
  tipo_envio: string | null;
  tag_sugerida: string | null;
  data_criacao: string | null;
  detalhado_em: string | null;
}

const ENVIO_COLOR: Record<string, string> = {
  ER: "#EF4444",
  SPX: "#EE4D2D",
  ML: "#FFE600",
  TEMU: "#F97316",
  SHEIN: "#111827",
  TIKTOK: "#000000",
};

function envioColor(t: string | null): string {
  if (!t) return "#9CA3AF";
  return ENVIO_COLOR[t] ?? "#9CA3AF";
}

function EnvioDot({ tipo }: { tipo: string | null }) {
  return (
    <span
      className="inline-block h-2.5 w-2.5 rounded-full shrink-0"
      style={{ backgroundColor: envioColor(tipo) }}
      aria-hidden
    />
  );
}

function useSeparacaoRows() {
  return useQuery({
    queryKey: ["separacao", "view_separacao_analise"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal
        .from("view_separacao_analise")
        .select("*")
        .limit(10000);
      if (error) throw error;
      return (data ?? []) as SeparacaoRow[];
    },
  });
}

const STORAGE_VISUAL = "separacao.visual";

/**
 * Rede de segurança do visual novo: se ele quebrar na tela (erro de render),
 * a bancada cai sozinha no visual antigo em vez de ficar sem a Separação.
 */
class ProtecaoVisualNovo extends Component<{ children: ReactNode; reserva: (erro: string) => ReactNode }, { erro: string | null }> {
  state = { erro: null as string | null };
  static getDerivedStateFromError(e: Error) { return { erro: e?.message ?? String(e) }; }
  componentDidCatch(e: Error, info: ErrorInfo) { console.error("Separação (visual novo) quebrou", e, info.componentStack); }
  render() { return this.state.erro ? this.props.reserva(this.state.erro) : this.props.children; }
}

function SeparacaoPage() {
  const [visual, setVisualState] = useState<VisualSep>(() => {
    try { return localStorage.getItem(STORAGE_VISUAL) === "antigo" ? "antigo" : "novo"; } catch { return "novo"; }
  });
  const setVisual = (v: VisualSep) => {
    setVisualState(v);
    try { localStorage.setItem(STORAGE_VISUAL, v); } catch { /* noop */ }
  };
  if (visual === "novo") {
    return (
      <ProtecaoVisualNovo reserva={(erro) => <SeparacaoAntiga onVisual={setVisual} aviso={erro} />}>
        <VisualNovoSep.Provider value>
          <div className="pm-ui w-full px-4 md:px-8 py-5">
            <FilaPriorizada visual="novo" onVisual={setVisual} />
          </div>
          <HostDialogosSep />
        </VisualNovoSep.Provider>
      </ProtecaoVisualNovo>
    );
  }
  return <SeparacaoAntiga onVisual={setVisual} />;
}

function SeparacaoAntiga({ onVisual, aviso }: { onVisual: (v: VisualSep) => void; aviso?: string }) {
  const { data: rows, isLoading, error, refetch, isFetching } = useSeparacaoRows();
  const qc = useQueryClient();
  const [selectedEnvios, setSelectedEnvios] = useState<string[] | null>(null);
  const [busca, setBusca] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const enviosDisponiveis = useMemo(() => {
    const set = new Set<string>();
    (rows ?? []).forEach((r) => r.tipo_envio && set.add(r.tipo_envio));
    return Array.from(set).sort((a, b) => {
      if (a === "ER") return -1;
      if (b === "ER") return 1;
      return a.localeCompare(b);
    });
  }, [rows]);

  const enviosAtivos = selectedEnvios ?? enviosDisponiveis;
  const enviosAtivosSet = useMemo(() => new Set(enviosAtivos), [enviosAtivos]);

  const filtered = useMemo(() => {
    return (rows ?? []).filter((r) =>
      r.tipo_envio ? enviosAtivosSet.has(r.tipo_envio) : true,
    );
  }, [rows, enviosAtivosSet]);

  // KPIs
  const totalPedidos = filtered.length;
  const totalUnidades = filtered.reduce((s, r) => s + (r.qtd_unidades ?? 0), 0);
  const totalUnitarios = filtered.filter((r) => r.tipo === "unitario").length;
  const totalMulti = filtered.filter((r) => r.tipo === "multi_sku").length;
  const totalER = filtered.filter((r) => r.tipo_envio === "ER").length;

  // Picking list agrupada por SKU + tipo_envio
  const pickingList = useMemo(() => {
    const map = new Map<
      string,
      {
        sku: string;
        nome_produto: string | null;
        tipo_envio: string | null;
        qtd_pedidos: number;
        unidades: number;
      }
    >();
    for (const r of filtered) {
      if (r.tipo !== "unitario" || !r.sku) continue;
      const key = `${r.sku}||${r.tipo_envio ?? ""}`;
      const cur = map.get(key);
      if (cur) {
        cur.qtd_pedidos += 1;
        cur.unidades += r.qtd_unidades ?? 0;
      } else {
        map.set(key, {
          sku: r.sku,
          nome_produto: r.nome_produto,
          tipo_envio: r.tipo_envio,
          qtd_pedidos: 1,
          unidades: r.qtd_unidades ?? 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      const aER = a.tipo_envio === "ER" ? 1 : 0;
      const bER = b.tipo_envio === "ER" ? 1 : 0;
      if (aER !== bER) return bER - aER;
      return b.qtd_pedidos - a.qtd_pedidos;
    });
  }, [filtered]);

  // Lista de pedidos individuais
  const pedidos = useMemo(() => {
    const q = busca.trim().toLowerCase();
    const list = filtered.filter((r) => {
      if (!q) return true;
      return (
        (r.numero_pedido ?? "").toLowerCase().includes(q) ||
        (r.numero_ecommerce ?? "").toLowerCase().includes(q) ||
        (r.sku ?? "").toLowerCase().includes(q)
      );
    });
    return list.sort((a, b) => {
      const aER = a.tipo_envio === "ER" ? 1 : 0;
      const bER = b.tipo_envio === "ER" ? 1 : 0;
      if (aER !== bER) return bER - aER;
      const ad = a.data_criacao ?? "";
      const bd = b.data_criacao ?? "";
      return ad.localeCompare(bd);
    });
  }, [filtered, busca]);

  function toggleEnvio(env: string, aditivo = false) {
    if (aditivo) {
      // Ctrl/Cmd+clique: liga/desliga o canal mantendo os demais (multi)
      const base = selectedEnvios ?? enviosDisponiveis;
      setSelectedEnvios(base.includes(env) ? base.filter((e) => e !== env) : [...base, env]);
      return;
    }
    // clique normal ISOLA o canal (mostra só ele); clicar de novo volta a todos
    if (selectedEnvios && selectedEnvios.length === 1 && selectedEnvios[0] === env) {
      setSelectedEnvios(null);
    } else {
      setSelectedEnvios([env]);
    }
  }

  async function copiarTag(id: string, tag: string) {
    try {
      await navigator.clipboard.writeText(tag);
      setCopiedId(id);
      toast.success("TAG copiada", { description: tag });
      setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1500);
    } catch {
      toast.error("Não foi possível copiar");
    }
  }

  async function atualizarFila() {
    try {
      await qc.invalidateQueries({ queryKey: ["separacao"] });
      await refetch();
      toast.success("Fila atualizada");
    } catch (e) {
      toast.error("Erro ao atualizar fila", {
        description: (e as Error).message,
      });
    }
  }

  return (
    <div className="w-full px-6 md:px-8 py-6 space-y-[18px]">
      {aviso && (
        <Card className="p-3 border-amber-400 bg-amber-50 text-amber-900 text-sm dark:bg-amber-950/30 dark:text-amber-200">
          O visual novo da Separação deu erro e a tela voltou para o antigo. Avise quem cuida do sistema: <span className="font-mono">{aviso}</span>
        </Card>
      )}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <p className="text-sm text-muted-foreground">
          Fila de pedidos aguardando separação no galpão (Full excluído).
        </p>
        <div className="flex items-center gap-2 flex-wrap">
          <Button size="sm" variant="ghost" onClick={() => onVisual("novo")} title="Volta para a tela nova da Separação">
            Usar o visual novo
          </Button>
          <ProcessarAbertosButton />
          <AtualizarDoTinyButton />
          <Button onClick={atualizarFila} disabled={isFetching} variant="outline">
            <RefreshCw className={cn("h-4 w-4 mr-2", isFetching && "animate-spin")} />
            Atualizar fila
          </Button>
        </div>
      </div>

      <Tabs defaultValue="priorizada" className="space-y-4">
        <TabsList>
          <TabsTrigger value="priorizada">Fila Priorizada</TabsTrigger>
          <TabsTrigger value="multi">
            Multi SKU
            {(() => {
              const n = (rows ?? []).filter((r) => r.tipo === "multi_sku").length;
              return n > 0 ? <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10.5px] font-bold bg-purple-600 text-white">{n}</span> : null;
            })()}
          </TabsTrigger>
          <TabsTrigger value="detalhado">Detalhado</TabsTrigger>
        </TabsList>

        <TabsContent value="priorizada" className="space-y-4 mt-2">
          <FilaPriorizada />
        </TabsContent>

        <TabsContent value="multi" className="space-y-4 mt-2">
          <MultiSkuPanel />
        </TabsContent>

        <TabsContent value="detalhado" className="space-y-6 mt-2">
      {/* KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-[14px]">

        <Card className="p-4 flex flex-col gap-1.5">
          <div className="text-[12px] font-semibold text-muted-foreground">Total a separar</div>
          {isLoading ? (
            <Skeleton className="h-7 w-24" />
          ) : (
            <>
              <div className="text-[26px] font-semibold tracking-[-0.03em] tabular-nums leading-none">
                {formatNumber(totalPedidos)} <span className="text-sm font-normal text-muted-foreground">pedidos</span>
              </div>
              <div className="text-[11.5px] text-muted-foreground">{formatNumber(totalUnidades)} unidades</div>
            </>
          )}
        </Card>
        <Card className="p-4 flex flex-col gap-1.5">
          <div className="text-[12px] font-semibold text-muted-foreground">Unitários</div>
          {isLoading ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <div className="text-[26px] font-semibold tracking-[-0.03em] tabular-nums leading-none">{formatNumber(totalUnitarios)}</div>
          )}
        </Card>
        <Card className="p-4 flex flex-col gap-1.5">
          <div className="text-[12px] font-semibold text-muted-foreground flex items-center gap-1.5">
            <BoxesIcon className="h-3.5 w-3.5" /> Multi SKU
          </div>
          {isLoading ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <div className="text-[26px] font-semibold tracking-[-0.03em] tabular-nums leading-none">{formatNumber(totalMulti)}</div>
          )}
        </Card>
        <Card className="p-4 flex flex-col gap-1.5 border-destructive/40 bg-destructive/5">
          <div className="text-[12px] font-semibold flex items-center gap-1.5 text-destructive">
            <Zap className="h-3.5 w-3.5" /> Entrega Rápida (ER)
          </div>
          {isLoading ? (
            <Skeleton className="h-7 w-16" />
          ) : (
            <div className="text-[26px] font-semibold tracking-[-0.03em] tabular-nums leading-none text-destructive">
              {formatNumber(totalER)} <span className="text-sm font-normal">⚡</span>
            </div>
          )}
        </Card>
      </div>

      {/* Filtro tipo de envio */}
      <div className="flex flex-wrap gap-2 items-center">
        <span className="text-xs text-muted-foreground mr-1">Tipo de envio:</span>
        <Button
          size="sm"
          variant={selectedEnvios === null || selectedEnvios.length === enviosDisponiveis.length ? "default" : "outline"}
          onClick={() => setSelectedEnvios(null)}
        >
          Todos
        </Button>
        {enviosDisponiveis.map((env) => {
          const active = enviosAtivosSet.has(env);
          const isER = env === "ER";
          return (
            <Button
              key={env}
              size="sm"
              variant={active ? (isER ? "destructive" : "default") : "outline"}
              onClick={(e) => toggleEnvio(env, e.ctrlKey || e.metaKey)}
              className={cn(isER && !active && "border-destructive/50 text-destructive hover:bg-destructive/10")}
            >
              {isER && <Zap className="h-3 w-3 mr-1" />}
              {!isER && <EnvioDot tipo={env} />}
              <span className={isER ? "" : "ml-1.5"}>{env}</span>
            </Button>
          );
        })}
      </div>

      {/* Empty state */}
      {!isLoading && !error && (rows?.length ?? 0) === 0 && (
        <Card className="p-12 text-center">
          <PackageCheck className="h-12 w-12 mx-auto text-muted-foreground/50 mb-3" />
          <p className="text-muted-foreground">
            Nenhum pedido aguardando separação no momento.
          </p>
        </Card>
      )}

      {error && (
        <Card className="p-4 border-destructive text-destructive text-sm">
          Erro ao carregar: {(error as Error).message}
        </Card>
      )}

      {/* Picking list */}
      {!isLoading && pickingList.length > 0 && (
        <Card className="overflow-hidden">
          <div className="px-4 py-3 border-b flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-sm">Resumo por SKU (picking list)</h2>
              <p className="text-xs text-muted-foreground">
                Somente unitários. ER destacado e ordenado primeiro.
              </p>
            </div>
            <Badge variant="secondary">{pickingList.length} linhas</Badge>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">SKU</th>
                  <th className="text-left px-4 py-2 font-medium">Produto</th>
                  <th className="text-left px-4 py-2 font-medium">Envio</th>
                  <th className="text-right px-4 py-2 font-medium">Nº Pedidos</th>
                  <th className="text-right px-4 py-2 font-medium">Unidades</th>
                </tr>
              </thead>
              <tbody>
                {pickingList.map((row, i) => {
                  const isER = row.tipo_envio === "ER";
                  return (
                    <tr
                      key={`${row.sku}-${row.tipo_envio}-${i}`}
                      className={cn(
                        "border-t",
                        isER ? "bg-destructive/5 hover:bg-destructive/10" : "hover:bg-muted/30",
                      )}
                    >
                      <td className="px-4 py-2 font-mono text-xs">{row.sku}</td>
                      <td className="px-4 py-2">{row.nome_produto ?? "—"}</td>
                      <td className="px-4 py-2">
                        <span className="inline-flex items-center gap-1.5">
                          {isER ? (
                            <Zap className="h-3 w-3 text-destructive" />
                          ) : (
                            <EnvioDot tipo={row.tipo_envio} />
                          )}
                          <span className={cn(isER && "font-semibold text-destructive")}>
                            {row.tipo_envio ?? "—"}
                          </span>
                        </span>
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums">
                        {formatNumber(row.qtd_pedidos)}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums font-medium">
                        {formatNumber(row.unidades)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Lista de pedidos individuais */}
      {!isLoading && (rows?.length ?? 0) > 0 && (
        <Card className="overflow-hidden">
          <div className="px-4 py-3 border-b flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="font-semibold text-sm">Pedidos individuais</h2>
              <p className="text-xs text-muted-foreground">
                Copie a TAG sugerida pra colar no Tiny.
              </p>
            </div>
            <div className="relative w-full max-w-xs">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder="Buscar por pedido ou SKU..."
                className="pl-8 h-8 text-sm"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Nº Pedido</th>
                  <th className="text-left px-4 py-2 font-medium">Canal</th>
                  <th className="text-left px-4 py-2 font-medium">Tipo</th>
                  <th className="text-left px-4 py-2 font-medium">Envio</th>
                  <th className="text-left px-4 py-2 font-medium">TAG Sugerida</th>
                  <th className="w-10"></th>
                </tr>
              </thead>
              <tbody>
                {pedidos.slice(0, 500).map((r) => {
                  const isER = r.tipo_envio === "ER";
                  const isMulti = r.tipo === "multi_sku";
                  const id = String(r.separacao_id);
                  return (
                    <tr
                      key={id}
                      className={cn(
                        "border-t",
                        isER ? "bg-destructive/5 hover:bg-destructive/10" : "hover:bg-muted/30",
                      )}
                    >
                      <td className="px-4 py-2 font-mono text-xs">
                        {r.numero_pedido ?? r.numero_ecommerce ?? "—"}
                      </td>
                      <td className="px-4 py-2 text-xs">{rotuloCanal(r.marca_canal)}</td>
                      <td className="px-4 py-2">
                        {isMulti ? (
                          <Badge variant="secondary" className="text-[10px]">
                            <BoxesIcon className="h-3 w-3 mr-1" />
                            multi
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">unitário</span>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        <span className="inline-flex items-center gap-1.5">
                          {isER ? (
                            <Zap className="h-3 w-3 text-destructive" />
                          ) : (
                            <EnvioDot tipo={r.tipo_envio} />
                          )}
                          <span
                            className={cn(
                              "text-xs",
                              isER && "font-semibold text-destructive",
                            )}
                          >
                            {r.tipo_envio ?? "—"}
                          </span>
                        </span>
                      </td>
                      <td className="px-4 py-2">
                        <code
                          className={cn(
                            "font-mono text-xs px-2 py-1 rounded",
                            isMulti
                              ? "bg-muted text-muted-foreground"
                              : isER
                                ? "bg-destructive/10 text-destructive"
                                : "bg-muted",
                          )}
                        >
                          {r.tag_sugerida ?? "—"}
                        </code>
                      </td>
                      <td className="px-2 py-2">
                        {r.tag_sugerida && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => copiarTag(id, r.tag_sugerida!)}
                            title="Copiar TAG"
                          >
                            {copiedId === id ? (
                              <Check className="h-3.5 w-3.5 text-green-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pedidos.length > 500 && (
              <div className="px-4 py-2 text-xs text-muted-foreground border-t">
                Mostrando 500 de {formatNumber(pedidos.length)} pedidos. Refine a busca ou o filtro.
              </div>
            )}
          </div>
        </Card>
      )}

      {isLoading && (
        <div className="space-y-3">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
