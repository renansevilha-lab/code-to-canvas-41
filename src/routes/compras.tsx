import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Archive, ArrowLeft, Boxes, Check, CheckCircle2, FileText, FileUp, Layers, Loader2,
  Clock, MessageSquare, Package as PackageIcon, PackagePlus, RefreshCw, Search, Trash2, Truck, X,
} from "lucide-react";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatBRL, formatNumber } from "@/lib/format";
import {
  supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY,
} from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { ConciliacaoNf } from "@/components/compras/ConciliacaoNf";
import { EntradaNfXml } from "@/components/compras/EntradaNfXml";
import { NovaEntradaNf } from "@/components/compras/NovaEntradaNf";
import { LancarEstoqueTiny } from "@/components/compras/LancarEstoqueTiny";
import { ContasDaNf } from "@/components/compras/ContasDaNf";
import { FormacaoCusto } from "@/components/compras/FormacaoCusto";
import type { NfPronta } from "@/components/compras/EntradaNfXml";
import { ProtecaoPacking } from "@/components/fulfillment/ui/Packing";
import { HostDialogosSep, confirmarSep } from "@/components/separacao/ui/dialogos";
import { ProcessoCompras } from "@/components/compras/processo/ProcessoCompras";
import { type NfXml, parseNfe } from "@/lib/nfe";
import { chamarEmissor } from "@/lib/fiscal";
import { carregarNfTiny } from "@/lib/nfTiny";
import { BotaoR } from "@/components/compras/ui/pecas";
import { ordemEhMateriaPrima } from "@/components/compras/processo/dados";
import { EntradaPorNf, type NotaParaEntrada } from "@/components/producao/EntradaPorNf";
import { NotasEntrada } from "@/components/compras/ui/NotasEntrada";
import { NotasServico } from "@/components/compras/ui/NotasServico";
import { OrdemNova, type ItemTela } from "@/components/compras/ui/OrdemNova";
import { RascunhoCompra, ehRascunhoSugestao } from "@/components/compras/ui/RascunhoCompra";
import { EtiquetaR, Pilulas } from "@/components/compras/ui/pecas";
import {
  type ColunaId, type OrdemQuadro, ETIQUETAS_FILTRO, colunaDe, diaMes, ehSugestao, etiquetasDe, faltaTexto, hojeBRT, nfCurta, passosEmAberto, rotuloOrdem,
} from "@/components/compras/ui/defs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// ============================================================================
// Compras & Recebimento de Mercadorias — kanban integrado às ORDENS DE COMPRA
// do Tiny (espelho: compras_ordens / compra_ordem_itens, sync pela edge fn
// compras-sync a cada 30 min). O kanban é o fluxo FÍSICO do recebimento — o
// Tiny não modela conferência de chegada; a situação do Tiny é só um selo.
// Abrir um card = conferência no estilo do packing do Fulfillment: contar o
// que chegou por item + apontar o encaixotamento (caixa/fardo com N) e a
// amarração do pallet (lastro × altura). A embalagem é lembrada por SKU
// (produto_embalagem) e pré-preenche a próxima compra.
// ============================================================================

interface Ordem {
  tiny_id: number;
  numero: string | null;
  data_pedido: string | null;
  data_prevista: string | null;
  situacao_tiny: string | null;
  fornecedor_nome: string | null;
  fornecedor_fantasia: string | null;
  fornecedor_id: number | null;
  categoria: string | null;
  total_pedido: number | null;
  itens_qtd: number | null;
  kanban_status: string;
  recebido_em: string | null;
  recebido_por: string | null;
  arquivada_em: string | null;
  observacao_recebimento: string | null;
  nf_numero: string | null;
  estoque_lancado_em: string | null;
  estoque_lancado_por: string | null;
  contas_lancadas_em: string | null;
  contas_lancadas_por: string | null;
  // Divergência OC × NF (gravada pela RPC compras_aplicar_nf). null = sem NF aplicada.
  divergencia_oc_nf: boolean | null;
  divergencia_oc_nf_detalhe: DivergenciaItem[] | null;
  divergencia_oc_nf_nfs: string | null;
  divergencia_oc_nf_em: string | null;
  divergencia_oc_nf_por: string | null;
  // 16/nov/2026: datas da linha do tempo
  conferencia_iniciada_em?: string | null;
  conferencia_iniciada_por?: string | null;
  custo_ok_em?: string | null;
  custo_ok_por?: string | null;
}

interface DivergenciaItem {
  item_id: string;
  sku: string | null;
  descricao: string | null;
  qtd_oc: number;
  qtd_nf: number;
  dif: number;
  tipo: "qtd" | "nao_veio" | "so_na_nf";
}

interface ItemOrdem {
  id: string;
  ordem_tiny_id: number;
  tiny_produto_id: number | null;
  sku: string | null;
  descricao: string | null;
  gtin: string | null;
  quantidade: number;
  preco: number | null;
  qtd_recebida: number;
  conferido: boolean;
  emb_tipo: string | null;
  emb_unidades: number | null;
  pallet_lastro: number | null;
  pallet_altura: number | null;
  pallets: number | null;
  observacao: string | null;
  qtd_nf: number | null; // unidades das NFs aplicadas; null = vale a quantidade da OC
  so_na_nf: boolean;
}

interface EmbalagemSku {
  sku: string;
  emb_tipo: string | null;
  emb_unidades: number | null;
  pallet_lastro: number | null;
  pallet_altura: number | null;
}

const num = (x: unknown): number => {
  const n = Number(x ?? 0);
  return Number.isFinite(n) ? n : 0;
};

// Quantidade que vale para a conferência: a da NF quando há NF aplicada à OC
// (compras_aplicar_nf), senão a da ordem de compra.
const esperado = (i: { qtd_nf: number | null; quantidade: number }): number =>
  i.qtd_nf != null ? num(i.qtd_nf) : num(i.quantidade);

// Situação da ordem NO TINY (selo informativo; o fluxo do kanban é nosso).
const SIT_TINY: Record<string, { label: string; cls: string }> = {
  "0": { label: "Em aberto", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" },
  "1": { label: "Atendida", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" },
  "2": { label: "Cancelada", cls: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300" },
  "3": { label: "Em andamento", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300" },
};

// Entrada criada no app a partir da NF (tiny_id negativo — não existe no Tiny).
// Selos "E" (estoque lançado no Tiny pelo app) e "C" (contas da NF lançadas).
function SelosEC({ o }: { o: Pick<Ordem, "estoque_lancado_em" | "estoque_lancado_por" | "contas_lancadas_em" | "contas_lancadas_por"> }) {
  if (!o.estoque_lancado_em && !o.contas_lancadas_em) return null;
  const quando = (d: string) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  const cls = "h-5 w-5 rounded-full text-[10px] font-extrabold flex items-center justify-center shrink-0";
  return (
    <span className="flex items-center gap-1">
      {o.estoque_lancado_em && (
        <span className={cn(cls, "bg-emerald-600 text-white")}
          title={`Estoque lançado no Tiny${o.estoque_lancado_por ? ` por ${o.estoque_lancado_por}` : ""} em ${quando(o.estoque_lancado_em)}`}>E</span>
      )}
      {o.contas_lancadas_em && (
        <span className={cn(cls, "bg-sky-600 text-white")}
          title={`Contas a pagar da NF lançadas${o.contas_lancadas_por ? ` (${o.contas_lancadas_por})` : ""} em ${quando(o.contas_lancadas_em)}`}>C</span>
      )}
    </span>
  );
}

const SELO_APP = "bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300";
// Divergência OC × NF gravada na ordem.
const SELO_DIV = "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300";

// Colunas do quadro (visual antigo, estilo Trello — 16/dez/2026). "Recebida" =
// carga conferida com estoque, contas ou custo ainda em aberto; "Concluída" =
// tudo fechado (ou recebida há mais de 60 dias, fechada no Tiny antes do app).
const STAGES: Array<{ id: string; label: string; curto: string; col: string; tint: string }> = [
  { id: "orcamento", label: "Em orçamento", curto: "Orçamento", col: "#5C6470", tint: "#F2F3F5" },
  { id: "aguardando", label: "Aguardando chegada", curto: "Aguardando", col: "#B7791F", tint: "#FDF6EA" },
  { id: "conferencia", label: "Em conferência", curto: "Conferência", col: "#2F6FB0", tint: "#EEF5FC" },
  { id: "divergente", label: "Divergência", curto: "Divergência", col: "#C9432F", tint: "#FBEFED" },
  { id: "concluida", label: "Recebida · falta fechar", curto: "Recebida", col: "#0E8A5F", tint: "#EBF7F1" },
  { id: "fechada", label: "Concluída", curto: "Concluída", col: "#3F4A5A", tint: "#EEF0F3" },
];

const EMB_TIPOS: Array<{ id: string; label: string }> = [
  { id: "caixa", label: "Caixa" },
  { id: "fardo", label: "Fardo" },
  { id: "unidade", label: "Unidade solta" },
];

function fornecedorDe(o: Pick<Ordem, "fornecedor_fantasia" | "fornecedor_nome">): string {
  return o.fornecedor_fantasia?.trim() || o.fornecedor_nome?.trim() || "—";
}
function dataBR(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function useFotos(skus: (string | null)[]) {
  const chave = useMemo(
    () => Array.from(new Set(skus.filter((s): s is string => !!s))).sort(),
    [skus],
  );
  return useQuery({
    queryKey: ["compras", "fotos", chave],
    enabled: chave.length > 0,
    staleTime: 30 * 60 * 1000,
    queryFn: async (): Promise<Record<string, string>> => {
      const map: Record<string, string> = {};
      for (let i = 0; i < chave.length; i += 300) {
        const lote = chave.slice(i, i + 300);
        const { data } = await supabaseExternal
          .from("produtos").select("sku, foto_capa").in("sku", lote);
        for (const r of (data ?? []) as { sku: string; foto_capa: string | null }[]) {
          if (r.foto_capa) map[r.sku] = r.foto_capa;
        }
      }
      return map;
    },
  });
}

function Foto({ url, className }: { url?: string | null; className?: string }) {
  const [erro, setErro] = useState(false);
  if (!url || erro) {
    return (
      <div className={cn("rounded-[10px] bg-muted flex items-center justify-center shrink-0", className)}>
        <PackageIcon className="h-5 w-5 text-muted-foreground" />
      </div>
    );
  }
  return (
    <img src={url} alt="" loading="lazy" onError={() => setErro(true)}
      className={cn("rounded-[10px] object-cover bg-muted shrink-0", className)} />
  );
}

// ============================================================================
// Página
// ============================================================================

const CHAVE_VISUAL = "compras.visual";
function lerVisualNovo(): boolean {
  try { return localStorage.getItem(CHAVE_VISUAL) !== "antigo"; } catch { return true; }
}

function ComprasPage() {
  const [novo, setNovo] = useState(lerVisualNovo);
  const trocar = (v: boolean) => {
    try { localStorage.setItem(CHAVE_VISUAL, v ? "novo" : "antigo"); } catch { /* sem storage */ }
    setNovo(v);
  };
  const antigo = <ComprasPageAntiga onUsarNovo={() => trocar(true)} />;
  if (!novo) return antigo;
  return (
    <ProtecaoPacking antigo={antigo}>
      <ComprasPageNova onUsarAntigo={() => trocar(false)} />
    </ProtecaoPacking>
  );
}

// Atualiza do Tiny: ordens de compra + notas de entrada (com a conciliação).
async function sincronizarComTiny(): Promise<string> {
  const resp = await fetch(
    `${EXTERNAL_URL}/functions/v1/compras-sync?modulo=sync&dias=90&max=25`,
    { method: "POST", headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` } },
  );
  const d = (await resp.json().catch(() => ({}))) as { inseridas?: number; atualizadas?: number; erro?: string };
  if (!resp.ok || d.erro) throw new Error(d.erro ?? `HTTP ${resp.status}`);
  let nfTxt = "";
  try {
    const rn = await fetch(
      `${EXTERNAL_URL}/functions/v1/compras-sync?modulo=nf&dias=60&max=12`,
      { method: "POST", headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` } },
    );
    const dn = (await rn.json().catch(() => ({}))) as { inseridas?: number; conciliadas?: number; erro?: string };
    if (rn.ok && !dn.erro) nfTxt = ` · notas: ${dn.inseridas ?? 0} nova(s), ${dn.conciliadas ?? 0} ligada(s)`;
  } catch { /* as notas também vêm pela rotina automática */ }
  return `${d.inseridas ?? 0} ordem(ns) nova(s) · ${d.atualizadas ?? 0} atualizada(s)${nfTxt}`;
}

const NOME_PASSO_TINY: Record<"estoque" | "contas" | "custo", string> = {
  estoque: "o estoque", contas: "as contas a pagar", custo: "o custo do produto",
};
function patchFeitoNoTiny(passo: "estoque" | "contas" | "custo", nome: string | null | undefined): Record<string, string> {
  const em = new Date().toISOString();
  const por = `${nome ?? "alguém"} (feito no Tiny)`;
  if (passo === "estoque") return { estoque_lancado_em: em, estoque_lancado_por: por };
  if (passo === "contas") return { contas_lancadas_em: em, contas_lancadas_por: por };
  return { custo_ok_em: em, custo_ok_por: por };
}

type AbaCompras = "fila" | "fornecedor" | "esteira" | "notas" | "servicos";
const CHAVE_ABA = "compras.aba";
function lerAbaCompras(): AbaCompras {
  try { const v = localStorage.getItem(CHAVE_ABA); return v === "fornecedor" || v === "esteira" ? v : "fila"; } catch { return "fila"; }
}

function ComprasPageNova({ onUsarAntigo }: { onUsarAntigo: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const ehAdm = !!perfil?.modulos.includes("todos");
  const [confId, setConfIdSt] = useState<number | null>(null);
  // rascunho que já tem nota do fornecedor abre na tela da compra (aplicar a nota, conferir), não na do rascunho
  const [comoCompra, setComoCompra] = useState(false);
  const setConfId = (id: number | null, forcar = false) => { setComoCompra(forcar); setConfIdSt(id); };
  const [aba, setAbaSt] = useState<AbaCompras>(lerAbaCompras);
  const [buscaNotas, setBuscaNotas] = useState<string | undefined>(undefined);
  const setAba = (v: AbaCompras) => {
    setAbaSt(v);
    if (v !== "notas") setBuscaNotas(undefined);
    if (v === "fila" || v === "fornecedor" || v === "esteira") { try { localStorage.setItem(CHAVE_ABA, v); } catch { /* sem storage */ } }
  };
  // Notas de serviço (e a recarga da Flash) têm valores de pessoal: só financeiro.
  const veServicos = ehAdm || !!perfil?.modulos.includes("financeiro");
  const [novaNf, setNovaNf] = useState(false);
  const [sincronizando, setSincronizando] = useState(false);

  const quadroQ = useQuery({
    queryKey: ["compras", "quadro"],
    queryFn: async (): Promise<OrdemQuadro[]> => {
      const { data, error } = await supabaseExternal
        .from("view_compras_quadro").select("*")
        .is("arquivada_em", null)
        .order("data_pedido", { ascending: false })
        .limit(600);
      if (error) throw error;
      return (data ?? []) as OrdemQuadro[];
    },
  });
  const ordens = useMemo(() => quadroQ.data ?? [], [quadroQ.data]);

  // Contagem das notas de entrada dos últimos 30 dias (sem frete e retorno do Full).
  const notasNQ = useQuery({
    queryKey: ["compras", "notas-n"],
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<{ total: number; sem: number }> => {
      const d = new Date(`${hojeBRT()}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 30);
      const de = d.toISOString().slice(0, 10);
      const base = () => supabaseExternal.from("view_compras_notas_entrada")
        .select("tiny_id", { count: "exact", head: true }).eq("ignorar", false).gte("data_emissao", de);
      // "Sem ordem" não conta nota que já entrou como matéria-prima na Produção (07/dez/2026).
      const [t, s] = await Promise.all([base(), base().is("ordem_tiny_id", null).eq("materia_prima", false)]);
      if (t.error) throw t.error;
      return { total: t.count ?? 0, sem: s.count ?? 0 };
    },
  });

  async function sincronizar() {
    setSincronizando(true);
    try {
      const txt = await sincronizarComTiny();
      toast.success("Atualizado do Tiny", { description: txt });
      await qc.invalidateQueries({ queryKey: ["compras"] });
    } catch (e) {
      toast.error("Não consegui atualizar do Tiny", { description: (e as Error).message });
    } finally {
      setSincronizando(false);
    }
  }

  async function chegou(o: OrdemQuadro) {
    const { error } = await supabaseExternal.from("compras_ordens").update({
      kanban_status: "conferencia",
      conferencia_iniciada_em: new Date().toISOString(),
      conferencia_iniciada_por: perfil?.nome ?? null,
    }).eq("tiny_id", o.tiny_id);
    if (error) { toast.error("Não consegui marcar a chegada", { description: error.message }); return; }
    void qc.invalidateQueries({ queryKey: ["compras"] });
    setConfId(o.tiny_id);
  }

  async function feitoNoTiny(o: OrdemQuadro, passo: "estoque" | "contas" | "custo") {
    const ok = await confirmarSep({
      kicker: rotuloOrdem(o), titulo: `Concluir a etapa: ${NOME_PASSO_TINY[passo]} já foi feito no Tiny?`,
      resumo: "O app só registra que este passo foi feito fora dele. Nada é lançado no Tiny.",
      okTxt: "Concluir etapa",
    });
    if (!ok) return;
    const { error } = await supabaseExternal.from("compras_ordens").update(patchFeitoNoTiny(passo, perfil?.nome)).eq("tiny_id", o.tiny_id);
    if (error) { toast.error("Não consegui salvar", { description: error.message }); return; }
    void qc.invalidateQueries({ queryKey: ["compras"] });
  }

  // Quadro em colunas (16/dez/2026): mover o cartão. Concluída com etapa em aberto
  // pergunta antes e marca as etapas como feitas no Tiny (nada vai ao Tiny).
  async function mover(o: OrdemQuadro, coluna: ColunaId) {
    const patch: Record<string, unknown> = {};
    const local: Partial<OrdemQuadro> = {};
    if (coluna === "fechada") {
      const falta = passosEmAberto(o);
      if (falta.length > 0) {
        const ok = await confirmarSep({
          kicker: rotuloOrdem(o), titulo: "Mover para Concluída?",
          resumo: "Ainda falta:", linhas: falta.map((x) => NOME_PASSO_TINY[x]),
          aviso: "Ao confirmar, essas etapas ficam marcadas como já feitas no Tiny. Nada é lançado no Tiny.",
          okTxt: "Concluir",
        });
        if (!ok) return;
      }
      patch.kanban_status = "concluida"; local.kanban_status = "concluida";
      for (const x of falta) {
        const f = patchFeitoNoTiny(x, perfil?.nome);
        Object.assign(patch, f);
        if (x === "custo") Object.assign(local, { custo_em: f.custo_ok_em, custo_por: f.custo_ok_por });
        else Object.assign(local, f);
      }
    } else {
      patch.kanban_status = coluna; local.kanban_status = coluna;
      if (coluna === "conferencia" && !o.conferencia_iniciada_em) {
        patch.conferencia_iniciada_em = new Date().toISOString();
        patch.conferencia_iniciada_por = perfil?.nome ?? null;
      }
    }
    qc.setQueryData<OrdemQuadro[]>(["compras", "quadro"], (old) =>
      (old ?? []).map((x) => (x.tiny_id === o.tiny_id ? { ...x, ...local } : x)));
    const { error } = await supabaseExternal.from("compras_ordens").update(patch).eq("tiny_id", o.tiny_id);
    if (error) toast.error("Não consegui mover", { description: error.message });
    void qc.invalidateQueries({ queryKey: ["compras"] });
  }

  async function arquivar(o: OrdemQuadro) {
    const ok = await confirmarSep({
      kicker: rotuloOrdem(o), titulo: "Arquivar esta ordem?", resumo: "Ela sai do quadro. Nada muda no Tiny.", okTxt: "Arquivar",
    });
    if (!ok) return;
    qc.setQueryData<OrdemQuadro[]>(["compras", "quadro"], (old) => (old ?? []).filter((x) => x.tiny_id !== o.tiny_id));
    const { error } = await supabaseExternal.from("compras_ordens").update({ arquivada_em: new Date().toISOString() }).eq("tiny_id", o.tiny_id);
    if (error) toast.error("Não consegui arquivar", { description: error.message });
    void qc.invalidateQueries({ queryKey: ["compras"] });
  }

  return (
    <div className="pm-ui" style={{ color: "var(--pm-t)", fontSize: 13, padding: "18px 24px 40px", display: "flex", flexDirection: "column", gap: 14, maxWidth: 1600, margin: "0 auto" }}>
      <HostDialogosSep />
      <NovaEntradaNf open={novaNf} onOpenChange={setNovaNf} onCriada={(id) => { void qc.invalidateQueries({ queryKey: ["compras"] }); setConfId(id); }} />
      {confId !== null && !comoCompra && ehRascunhoSugestao(ordens.find((o) => o.tiny_id === confId)) ? (
        <RascunhoCompra tinyId={confId} onVoltar={() => { setConfId(null); void qc.invalidateQueries({ queryKey: ["compras", "quadro"] }); }} />
      ) : confId !== null ? (
        <ConferenciaOrdem tinyId={confId} onVoltar={() => { setConfId(null); void qc.invalidateQueries({ queryKey: ["compras", "quadro"] }); }}
          novo ordens={ordens} onUsarAntigo={onUsarAntigo} />
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <h1 style={{ fontSize: 18, fontWeight: 600, margin: 0, letterSpacing: "-.01em" }}>Compras e Recebimento</h1>
              <div style={{ fontSize: 12, color: "var(--pm-t3)" }}>Da falta de estoque ao custo formado: pedido, nota, conferência e fechamento de cada compra</div>
            </div>
            <Pilulas<AbaCompras> valor={aba} onValor={setAba} ops={[
              { id: "fila" as const, nome: "Fila do que fazer" },
              { id: "fornecedor" as const, nome: "Por fornecedor" },
              { id: "esteira" as const, nome: "Esteira" },
              { id: "notas" as const, nome: `Notas de entrada${notasNQ.data ? ` · ${notasNQ.data.total}` : ""}` },
              ...(veServicos ? [{ id: "servicos" as const, nome: "Notas de serviço" }] : []),
            ]} />
            <button type="button" onClick={onUsarAntigo}
              style={{ border: 0, background: "none", color: "var(--pm-t3)", cursor: "pointer", fontFamily: "inherit", fontSize: 12, textDecoration: "underline" }}>
              visual antigo
            </button>
          </div>
          {aba === "fila" || aba === "fornecedor" || aba === "esteira" ? (
            <ProcessoCompras
              visao={aba} ordens={ordens} carregando={quadroQ.isLoading} erro={quadroQ.error ? (quadroQ.error as Error).message : null}
              veValor={veServicos} autor={perfil?.nome ?? null}
              sincronizando={sincronizando} onSincronizar={() => void sincronizar()}
              onAbrir={(id, forcar) => setConfId(id, !!forcar)} onChegou={(o) => void chegou(o)}
              onNovaEntrada={() => setNovaNf(true)} onIrNotas={(b) => { setBuscaNotas(b); setAbaSt("notas"); }}
            />
          ) : aba === "servicos" && veServicos ? (
            <NotasServico autor={perfil?.nome ?? null} ehAdm={ehAdm} />
          ) : (
            <NotasEntrada key={buscaNotas ?? "todas"} buscaInicial={buscaNotas} ordens={ordens} autor={perfil?.nome ?? null} onAbrirOrdem={(id) => setConfId(id, true)} onDarEntrada={() => setNovaNf(true)} />
          )}
        </>
      )}
    </div>
  );
}

function ComprasPageAntiga({ onUsarNovo }: { onUsarNovo: () => void }) {
  const [confId, setConfId] = useState<number | null>(null);
  return (
    <div className="flex flex-col gap-3 px-4 py-3 max-w-[1700px] mx-auto">
      {confId === null ? (
        <QuadroCompras onAbrir={setConfId} onUsarNovo={onUsarNovo} />
      ) : (
        <>
          <button type="button" onClick={onUsarNovo} className="self-end text-xs text-muted-foreground underline">usar o visual novo</button>
          <ConferenciaOrdem tinyId={confId} onVoltar={() => setConfId(null)} />
        </>
      )}
    </div>
  );
}

// ============================================================================
// Kanban
// ============================================================================

const PAGINA_FECHADAS = 30;

function QuadroCompras({ onAbrir, onUsarNovo }: { onAbrir: (tinyId: number) => void; onUsarNovo: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  // Valor da compra e informacao de gestao: so ADM (modulo "todos") ve R$.
  const ehAdm = !!perfil?.modulos.includes("todos");
  const [dragId, setDragId] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [novaNf, setNovaNf] = useState(false);
  const [busca, setBusca] = useState("");
  const [filtros, setFiltros] = useState<string[]>([]);
  const [verFechadas, setVerFechadas] = useState(PAGINA_FECHADAS);

  // Mesma fonte do visual novo: a view já traz nota, custo e progresso por ordem.
  const ordensQ = useQuery({
    queryKey: ["compras", "quadro"],
    queryFn: async (): Promise<OrdemQuadro[]> => {
      const { data, error } = await supabaseExternal
        .from("view_compras_quadro").select("*")
        .is("arquivada_em", null)
        .order("data_pedido", { ascending: false })
        .limit(600);
      if (error) throw error;
      return (data ?? []) as OrdemQuadro[];
    },
  });
  const ordens = useMemo(() => ordensQ.data ?? [], [ordensQ.data]);
  const hoje = hojeBRT();

  function patchLocal(tinyId: number, patch: Partial<OrdemQuadro>) {
    qc.setQueryData<OrdemQuadro[]>(["compras", "quadro"], (old) =>
      (old ?? []).map((o) => (o.tiny_id === tinyId ? { ...o, ...patch } : o)),
    );
  }

  async function gravar(tinyId: number, patch: Record<string, unknown>, local: Partial<OrdemQuadro>, erroTxt: string) {
    patchLocal(tinyId, local);
    const { error } = await supabaseExternal.from("compras_ordens").update(patch).eq("tiny_id", tinyId);
    if (error) toast.error(erroTxt, { description: error.message });
    void qc.invalidateQueries({ queryKey: ["compras"] });
  }

  async function moverPara(tinyId: number, coluna: string) {
    const atual = ordens.find((o) => o.tiny_id === tinyId);
    if (!atual || colunaDe(atual) === coluna) return;
    if (coluna !== "fechada") {
      // "Recebida" grava 'concluida'; se a ordem já está toda fechada, ela continua em Concluída.
      await gravar(tinyId, { kanban_status: coluna }, { kanban_status: coluna }, "Falha ao mover");
      return;
    }
    // Concluída: carga recebida e estoque, contas e custo fechados.
    const falta = passosEmAberto(atual);
    if (falta.length > 0) {
      const ok = window.confirm(
        `Mover ${rotuloOrdem(atual)} para Concluída?\n\n` +
        `Ainda falta: ${falta.map((p) => NOME_PASSO_TINY[p]).join(", ")}.\n` +
        `Ao confirmar, essas etapas ficam marcadas como já feitas no Tiny. Nada é lançado no Tiny.`,
      );
      if (!ok) return;
    }
    const patch: Record<string, unknown> = { kanban_status: "concluida" };
    const local: Partial<OrdemQuadro> = { kanban_status: "concluida" };
    for (const p of falta) {
      const f = patchFeitoNoTiny(p, perfil?.nome);
      Object.assign(patch, f);
      if (p === "estoque") Object.assign(local, f);
      if (p === "contas") Object.assign(local, f);
      if (p === "custo") Object.assign(local, { custo_em: f.custo_ok_em, custo_por: f.custo_ok_por });
    }
    await gravar(tinyId, patch, local, "Falha ao concluir");
  }

  async function arquivar(o: OrdemQuadro) {
    qc.setQueryData<OrdemQuadro[]>(["compras", "quadro"], (old) =>
      (old ?? []).filter((x) => x.tiny_id !== o.tiny_id),
    );
    const { error } = await supabaseExternal
      .from("compras_ordens")
      .update({ arquivada_em: new Date().toISOString() })
      .eq("tiny_id", o.tiny_id);
    if (error) {
      toast.error("Falha ao arquivar", { description: error.message });
      void qc.invalidateQueries({ queryKey: ["compras"] });
    }
  }

  async function sincronizar() {
    setSincronizando(true);
    try {
      const txt = await sincronizarComTiny();
      toast.success("Sincronizado com o Tiny", { description: txt });
      await qc.invalidateQueries({ queryKey: ["compras"] });
    } catch (e) {
      toast.error("Falha ao sincronizar", { description: (e as Error).message });
    } finally {
      setSincronizando(false);
    }
  }

  // Etiquetas e coluna de cada ordem, calculadas uma vez.
  const cartoes = useMemo(() => ordens.map((o) => {
    const coluna = colunaDe(o);
    return { o, coluna, etq: etiquetasDe(o, coluna, hoje) };
  }), [ordens, hoje]);

  const contagemFiltro = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of cartoes) for (const id of new Set(c.etq.map((e) => e.id))) m[id] = (m[id] ?? 0) + 1;
    return m;
  }, [cartoes]);

  const termo = busca.trim().toLowerCase();
  const visiveis = cartoes.filter((c) => {
    if (filtros.length > 0 && !c.etq.some((e) => filtros.includes(e.id))) return false;
    if (!termo) return true;
    const alvo = `${c.o.numero ?? ""} ${c.o.tiny_id} ${c.o.fornecedor_nome ?? ""} ${c.o.fornecedor_fantasia ?? ""} ${c.o.nf_numero ?? ""}`.toLowerCase();
    return alvo.includes(termo);
  });

  const orcamentos = ordens.filter((o) => o.kanban_status === "orcamento");
  const abertas = ordens.filter((o) => ["aguardando", "conferencia", "divergente"].includes(o.kanban_status));
  const aFechar = cartoes.filter((c) => c.coluna === "concluida").length;
  const totalUn = abertas.reduce((s, o) => s + Math.max(0, num(o.ped) - num(o.rec)), 0);

  return (
    <>
      {/* Topo numa linha: título, números, busca e ações */}
      <div className="flex items-center gap-x-4 gap-y-2 flex-wrap">
        <h1 className="text-base font-bold tracking-tight flex items-center gap-1.5 whitespace-nowrap">
          <PackagePlus className="h-4 w-4 text-primary" /> Compras & Recebimento
        </h1>
        <span className="text-[12px] text-muted-foreground whitespace-nowrap">
          <b className="text-foreground tabular-nums">{orcamentos.length}</b> orçamento ·{" "}
          <b className="text-foreground tabular-nums">{abertas.length}</b> a caminho/conferindo ·{" "}
          <b className="text-foreground tabular-nums">{aFechar}</b> a fechar ·{" "}
          <b className="text-foreground tabular-nums">{formatNumber(totalUn)}</b> un a receber
        </span>
        <div className="flex-1" />
        <div className="relative">
          <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Fornecedor, OC ou NF"
            className="h-8 w-[200px] pl-8 text-[12.5px]" />
        </div>
        <Button size="sm" variant="outline" onClick={() => setNovaNf(true)} className="h-8 gap-1.5"
          title="Mercadoria chegou com nota e sem ordem de compra: cria a entrada a partir do XML da NF-e">
          <FileUp className="h-3.5 w-3.5" /> Entrada por NF
        </Button>
        <Button variant="outline" size="sm" onClick={() => void sincronizar()} disabled={sincronizando} className="h-8 gap-1.5">
          {sincronizando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Atualizar
        </Button>
        <button type="button" onClick={onUsarNovo} className="text-[11px] text-muted-foreground underline whitespace-nowrap">visual novo</button>
      </div>
      <NovaEntradaNf open={novaNf} onOpenChange={setNovaNf} onCriada={onAbrir} />

      {/* Filtro por etiqueta (neutro: a cor fica só no pontinho) */}
      <div className="flex items-center gap-1.5 flex-wrap -mt-1">
        {ETIQUETAS_FILTRO.map((f) => {
          const on = filtros.includes(f.id);
          return (
            <button key={f.id} type="button"
              onClick={() => setFiltros((x) => (on ? x.filter((y) => y !== f.id) : [...x, f.id]))}
              className={cn(
                "text-[11px] font-medium px-2 py-[3px] rounded-full whitespace-nowrap flex items-center gap-1.5 border transition-colors",
                on ? "bg-foreground text-background border-foreground" : "bg-transparent text-muted-foreground border-border hover:text-foreground",
              )}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: f.cor }} />
              {f.nome} <span className="tabular-nums opacity-70">{contagemFiltro[f.id] ?? 0}</span>
            </button>
          );
        })}
        {(filtros.length > 0 || termo) && (
          <button type="button" onClick={() => { setFiltros([]); setBusca(""); }}
            className="text-[11px] text-muted-foreground underline flex items-center gap-1 ml-1">
            <X className="h-3 w-3" /> limpar
          </button>
        )}
      </div>

      {ordensQ.isLoading && (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando ordens…
        </div>
      )}
      {ordensQ.error && (
        <div className="text-sm text-red-600">Não consegui ler as ordens: {(ordensQ.error as Error).message}</div>
      )}

      {!ordensQ.isLoading && (
        <div
          className="grid gap-2.5 overflow-x-auto pb-1.5 items-start"
          style={{ gridTemplateColumns: `repeat(${STAGES.length}, minmax(220px, 1fr))` }}
        >
          {STAGES.map((stage) => {
            let doStage = visiveis.filter((c) => c.coluna === stage.id);
            const total = doStage.length;
            if (stage.id === "fechada") {
              doStage = [...doStage]
                .sort((a, b) => (b.o.recebido_em ?? b.o.data_pedido ?? "").localeCompare(a.o.recebido_em ?? a.o.data_pedido ?? ""))
                .slice(0, verFechadas);
            }
            const over = dragId !== null && dragOver === stage.id;
            return (
              <div
                key={stage.id}
                onDragOver={(e) => { e.preventDefault(); if (dragOver !== stage.id) setDragOver(stage.id); }}
                onDragLeave={() => { if (dragOver === stage.id) setDragOver(null); }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = Number(e.dataTransfer.getData("text/plain") || dragId);
                  setDragOver(null);
                  if (id) void moverPara(id, stage.id);
                }}
                className="flex flex-col gap-1.5 min-h-[160px] rounded-[10px] p-1.5 bg-muted/60"
                style={{ outline: over ? "1.5px dashed var(--color-primary)" : undefined }}
              >
                <div className="flex items-center gap-1.5 px-1.5 pt-0.5 pb-1" title={stage.label}>
                  <span className="h-2 w-2 rounded-full shrink-0" style={{ background: stage.col }} />
                  <span className="text-[12px] font-semibold">{stage.curto}</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{total}</span>
                </div>

                {total === 0 ? (
                  <div className="text-[11.5px] text-muted-foreground text-center py-4">
                    {stage.id === "fechada" ? "Arraste aqui o que já foi fechado" : "Nenhuma ordem"}
                  </div>
                ) : (
                  doStage.map(({ o, etq }) => {
                    const ped = num(o.ped) || num(o.itens_qtd);
                    const rec = num(o.rec);
                    const alertas = etq.filter((e) => e.nivel === "alerta");
                    const falta = faltaTexto(etq);
                    const contando = o.kanban_status === "conferencia" || o.kanban_status === "divergente";
                    const app = etq.find((e) => e.id === "app");
                    const nf = nfCurta(o.nf_numero);
                    return (
                      <div
                        key={o.tiny_id}
                        draggable
                        onDragStart={(ev) => { ev.dataTransfer.setData("text/plain", String(o.tiny_id)); ev.dataTransfer.effectAllowed = "move"; setDragId(o.tiny_id); }}
                        onDragEnd={() => { setDragId(null); setDragOver(null); }}
                        onClick={() => { if (!dragId) onAbrir(o.tiny_id); }}
                        className="group bg-card rounded-[8px] px-2.5 py-2 flex flex-col gap-1 cursor-grab shadow-[0_1px_1px_rgba(9,30,66,.15)] hover:shadow-[0_1px_4px_rgba(9,30,66,.2)] transition-shadow"
                        style={{ opacity: dragId === o.tiny_id ? 0.4 : 1 }}
                      >
                        {alertas.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {alertas.map((e, i) => <EtiquetaR key={`${e.id}-${i}`} {...e} />)}
                          </div>
                        )}
                        <span className="text-[12.5px] font-semibold leading-snug line-clamp-2">{fornecedorDe(o)}</span>
                        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="font-mono truncate" title={app?.dica}>
                            {rotuloOrdem(o)}{nf ? ` · NF ${nf}` : ""}{app ? ` · ${app.txt.toLowerCase()}` : ""}
                          </span>
                          <div className="flex-1" />
                          {num(o.apont_n) > 0 && (
                            <span className="flex items-center gap-0.5 shrink-0" title={o.apont_ultimo ?? undefined}>
                              <MessageSquare className="h-3 w-3" />{num(o.apont_n)}
                            </span>
                          )}
                          {o.kanban_status === "concluida" && o.recebido_em ? (
                            <span className="shrink-0">{diaMes(o.recebido_em)}</span>
                          ) : o.data_prevista ? (
                            <span className="shrink-0 flex items-center gap-0.5"><Clock className="h-3 w-3" />{diaMes(o.data_prevista)}</span>
                          ) : null}
                        </div>
                        {falta && stage.id === "concluida" && (
                          <span className="text-[11px] text-amber-700 dark:text-amber-400">Falta: {falta}</span>
                        )}
                        {stage.id !== "fechada" && stage.id !== "concluida" && (
                          <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                            <span>{contando ? `${formatNumber(rec)} / ${formatNumber(ped)} un` : `${formatNumber(ped)} un`}</span>
                            {ehAdm && num(o.total_pedido) > 0 && <span>{formatBRL(num(o.total_pedido))}</span>}
                          </div>
                        )}
                        {contando && ped > 0 && (
                          <div className="h-1 rounded bg-muted overflow-hidden">
                            <div className="h-full rounded bg-foreground/40" style={{ width: `${Math.min(100, (rec / ped) * 100)}%` }} />
                          </div>
                        )}
                        {stage.id === "fechada" && (
                          <button
                            onClick={(e) => { e.stopPropagation(); void arquivar(o); }}
                            className="hidden group-hover:block text-[11px] text-muted-foreground hover:text-foreground text-left hover:underline"
                          >
                            Arquivar
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
                {stage.id === "fechada" && total > doStage.length && (
                  <button type="button" onClick={() => setVerFechadas((n) => n + PAGINA_FECHADAS)}
                    className="text-[11.5px] font-medium text-muted-foreground hover:text-foreground py-1 rounded-md hover:bg-background/60">
                    Mostrar mais ({total - doStage.length})
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

// ============================================================================
// Conferência de uma ordem (estilo packing do Fulfillment)
// ============================================================================

interface NotaDaCompra {
  numero: string; valor: number; dia: string | null; tiny: NotaParaEntrada | null;
  nfTinyId: number | null; chave: string | null; completo: boolean;
}

function ConferenciaOrdem({ tinyId, onVoltar, novo, ordens, onUsarAntigo }: {
  tinyId: number; onVoltar: () => void;
  /** visual novo (OrdemNova); a tela de sempre fica de reserva */
  novo?: boolean; ordens?: OrdemQuadro[]; onUsarAntigo?: () => void;
}) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const ehAdm = !!perfil?.modulos.includes("todos");
  const [salvandoFim, setSalvandoFim] = useState(false);
  const [xmlAberto, setXmlAberto] = useState(false);
  const [nfPronta, setNfPronta] = useState<NfPronta | null>(null);
  const [xmlPronto, setXmlPronto] = useState<NfXml | null>(null);
  const autoAplicou = useRef<number | null>(null);
  const [excluindo, setExcluindo] = useState(false);
  const [confirmaExcluir, setConfirmaExcluir] = useState(false);

  const ordemQ = useQuery({
    queryKey: ["compras", "ordem", tinyId],
    queryFn: async (): Promise<Ordem | null> => {
      const { data, error } = await supabaseExternal
        .from("compras_ordens").select("*").eq("tiny_id", tinyId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as Ordem | null;
    },
  });

  const itensQ = useQuery({
    queryKey: ["compras", "itens", tinyId],
    queryFn: async (): Promise<ItemOrdem[]> => {
      const { data, error } = await supabaseExternal
        .from("compra_ordem_itens").select("*")
        .eq("ordem_tiny_id", tinyId)
        .order("descricao");
      if (error) throw error;
      return (data ?? []) as ItemOrdem[];
    },
  });

  const linhaQ = useQuery({
    queryKey: ["compras", "quadro-ordem", tinyId],
    enabled: !!novo,
    queryFn: async (): Promise<OrdemQuadro | null> => {
      const { data, error } = await supabaseExternal
        .from("view_compras_quadro").select("*").eq("tiny_id", tinyId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as OrdemQuadro | null;
    },
  });

  const itens = useMemo(() => itensQ.data ?? [], [itensQ.data]);
  const skus = useMemo(() => itens.map((i) => i.sku), [itens]);
  const fotosQ = useFotos(skus);

  // Embalagem lembrada por SKU — pré-preenche o que o item ainda não tem.
  const embQ = useQuery({
    queryKey: ["compras", "embalagem", skus],
    enabled: skus.some(Boolean),
    queryFn: async (): Promise<Record<string, EmbalagemSku>> => {
      const lista = skus.filter((s): s is string => !!s);
      const map: Record<string, EmbalagemSku> = {};
      for (let i = 0; i < lista.length; i += 300) {
        const { data } = await supabaseExternal
          .from("produto_embalagem").select("*").in("sku", lista.slice(i, i + 300));
        for (const r of (data ?? []) as EmbalagemSku[]) map[r.sku] = r;
      }
      return map;
    },
  });

  const ordem = ordemQ.data;
  const ped = itens.reduce((s, i) => s + esperado(i), 0);
  const rec = itens.reduce((s, i) => s + num(i.qtd_recebida), 0);
  const pct = ped > 0 ? Math.min(100, (rec / ped) * 100) : 0;
  const completo = ped > 0 && rec >= ped && itens.every((i) => num(i.qtd_recebida) === esperado(i));
  const pelaNf = itens.some((i) => i.qtd_nf != null);

  // Processo único (21/dez/2026): o que o Abastecimento sugeriu para esta compra e as notas ligadas a ela.
  const sugQ = useQuery({
    queryKey: ["compras", "sugestao-da-ordem", tinyId],
    enabled: !!novo && tinyId < 0,
    queryFn: async (): Promise<Array<{ sku: string; produto: string; sugestao: number }>> => {
      const { data, error } = await supabaseExternal.from("compras_sugestoes" as never).select("itens").eq("ordem_tiny_id", tinyId).limit(1);
      if (error) return [];
      const bruto = ((data ?? []) as unknown as Array<{ itens: Array<{ sku?: string; produto?: string; sugestao?: number }> | null }>)[0]?.itens ?? [];
      return bruto.filter((x) => x.sku && num(x.sugestao) > 0).map((x) => ({ sku: String(x.sku), produto: x.produto ?? String(x.sku), sugestao: num(x.sugestao) }));
    },
  });
  const notasLigQ = useQuery({
    queryKey: ["compras", "notas-da-ordem", tinyId],
    enabled: !!novo,
    queryFn: async (): Promise<NotaDaCompra[]> => {
      const out: NotaDaCompra[] = [];
      const t = await supabaseExternal.from("compras_nf_entrada")
        .select("tiny_id, numero, serie, chave_acesso, data_emissao, fornecedor_nome, fornecedor_cnpj, valor, valor_frete, itens_qtd")
        .eq("ordem_tiny_id", tinyId).eq("ignorar", false);
      type NfT = { tiny_id: number; numero: string | null; serie: string | null; chave_acesso: string | null; data_emissao: string | null; fornecedor_nome: string | null; fornecedor_cnpj: string | null; valor: number | null; valor_frete: number | null; itens_qtd: number | null };
      for (const n of (t.data ?? []) as NfT[]) {
        out.push({ numero: (n.numero ?? "").replace(/^0+/, "") || "s/n", valor: num(n.valor), dia: n.data_emissao, tiny: { tipo: "tiny", nota: n }, nfTinyId: n.tiny_id, chave: n.chave_acesso, completo: false });
      }
      const r = await supabaseExternal.from("nfe_recebidas" as never).select("chave, valor, dh_emi, completo").eq("ordem_tiny_id", tinyId);
      for (const n of ((r.error ? [] : r.data ?? []) as unknown as Array<{ chave: string; valor: number | null; dh_emi: string | null; completo: boolean | null }>)) {
        const numero = String(Number(n.chave.slice(25, 34)));
        const ja = out.find((x) => x.numero === numero);
        if (ja) { ja.chave = ja.chave ?? n.chave; ja.completo = ja.completo || !!n.completo; }
        else out.push({ numero, valor: num(n.valor), dia: n.dh_emi ? n.dh_emi.slice(0, 10) : null, tiny: null, nfTinyId: null, chave: n.chave, completo: !!n.completo });
      }
      // nota do Tiny que a Receita também entregou: o XML completo traz a unidade (fardo, caixa)
      const semXml = out.filter((x) => x.chave && !x.completo).map((x) => x.chave as string);
      if (semXml.length) {
        const c = await supabaseExternal.from("nfe_recebidas" as never).select("chave, completo").in("chave", semXml);
        for (const x of ((c.error ? [] : c.data ?? []) as unknown as Array<{ chave: string; completo: boolean | null }>)) {
          const alvo = out.find((o) => o.chave === x.chave);
          if (alvo) alvo.completo = !!x.completo;
        }
      }
      return out;
    },
  });
  const [mpAberto, setMpAberto] = useState(false);

  // Notas ligadas a esta compra que ainda não foram aplicadas (a nota manda na conferência e no estoque).
  // (número anotado na compra; chave de 44 dígitos vira o número da nota)
  const jaAplicadas = new Set((ordem?.nf_numero ?? "").split(/[,;\s]+/).map((x) => x.replace(/\D/g, ""))
    .map((d) => (d.length === 44 ? String(Number(d.slice(25, 34))) : d.replace(/^0+/, ""))).filter(Boolean));
  // compra criada a partir da própria nota ("Dar entrada por nota"): as quantidades já são as da nota
  const criadaPelaNota = tinyId < 0 && (ordem?.numero ?? "").startsWith("NF-");
  const notaPendente = pelaNf || criadaPelaNota ? null : (notasLigQ.data ?? []).find((n) => !jaAplicadas.has(n.numero)) ?? null;

  useEffect(() => {
    if (!novo || !ordem || !notaPendente || itensQ.isLoading || autoAplicou.current === tinyId) return;
    if (ordem.kanban_status === "concluida" || ordem.kanban_status === "divergente") return;
    autoAplicou.current = tinyId;
    void aplicarNotaLigada();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novo, tinyId, ordem?.kanban_status, notaPendente?.numero, itensQ.isLoading]);

  // nota aplicada a um rascunho: o pedido foi feito, sai de orçamento
  useEffect(() => {
    if (novo && ordem && pelaNf && ordem.kanban_status === "orcamento") {
      void salvarOrdem({ kanban_status: "aguardando" }).then(() => qc.invalidateQueries({ queryKey: ["compras", "quadro"] }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novo, pelaNf, ordem?.kanban_status]);


  function patchLocal(id: string, patch: Partial<ItemOrdem>) {
    qc.setQueryData<ItemOrdem[]>(["compras", "itens", tinyId], (old) =>
      (old ?? []).map((r) => (r.id === id ? { ...r, ...patch } : r)),
    );
  }

  // qtd recebida: update otimista (igual ao packing do Fulfillment)
  async function setRecebida(item: ItemOrdem, qtd: number) {
    const clamped = Math.max(0, qtd);
    patchLocal(item.id, { qtd_recebida: clamped, conferido: true });
    const { error } = await supabaseExternal
      .from("compra_ordem_itens")
      .update({ qtd_recebida: clamped, conferido: true, atualizado_em: new Date().toISOString() })
      .eq("id", item.id);
    if (error) {
      toast.error("Falha ao salvar quantidade", { description: error.message });
      void qc.invalidateQueries({ queryKey: ["compras", "itens", tinyId] });
    } else {
      void qc.invalidateQueries({ queryKey: ["compras", "progresso"] });
      // primeira contagem = início da conferência (data da etapa na linha do tempo)
      const o = ordemQ.data;
      if (o && !o.conferencia_iniciada_em && o.kanban_status !== "concluida" && o.kanban_status !== "divergente") {
        void salvarOrdem({
          conferencia_iniciada_em: new Date().toISOString(),
          conferencia_iniciada_por: perfil?.nome ?? null,
          ...(o.kanban_status === "aguardando" ? { kanban_status: "conferencia" } : {}),
        });
      }
    }
  }

  // Embalagem/amarração desta CHEGADA: grava só no item. O cadastro do SKU
  // (que pré-preenche as próximas compras) é salvo pelo botão explícito —
  // padrão errado se propagaria em silêncio.
  async function salvarEmbalagem(item: ItemOrdem, patch: Partial<ItemOrdem>) {
    patchLocal(item.id, patch);
    const { error } = await supabaseExternal
      .from("compra_ordem_itens")
      .update({ ...patch, atualizado_em: new Date().toISOString() })
      .eq("id", item.id);
    if (error) toast.error("Falha ao salvar embalagem", { description: error.message });
  }

  // Salva o MODELO de encaixotamento do SKU para as futuras compras.
  async function salvarPadrao(item: ItemOrdem, padrao: Omit<EmbalagemSku, "sku">) {
    if (!item.sku) { toast.error("Item sem SKU — não dá para salvar modelo"); return; }
    const { error } = await supabaseExternal.from("produto_embalagem").upsert({
      sku: item.sku, ...padrao,
      atualizado_em: new Date().toISOString(),
      atualizado_por: perfil?.nome ?? null,
    }, { onConflict: "sku" });
    if (error) { toast.error("Falha ao salvar modelo", { description: error.message }); return; }
    toast.success(`Modelo de encaixotamento salvo — SKU ${item.sku}`, {
      description: "As próximas compras deste produto virão pré-preenchidas.",
    });
    void qc.invalidateQueries({ queryKey: ["compras", "embalagem"] });
  }

  // NF vinculada / observação do recebimento (cabeçalho da ordem).
  async function salvarOrdem(patch: Partial<Ordem>) {
    qc.setQueryData<Ordem | null>(["compras", "ordem", tinyId], (old) => (old ? { ...old, ...patch } : old));
    const { error } = await supabaseExternal
      .from("compras_ordens").update(patch).eq("tiny_id", tinyId);
    if (error) toast.error("Falha ao salvar", { description: error.message });
  }

  async function concluir() {
    if (!ordem) return;
    const divergente = !completo;
    if (divergente && !window.confirm(
      `Recebido ${formatNumber(rec)} de ${formatNumber(ped)} unidades${pelaNf ? " da NF" : ""} — há divergência. Concluir mesmo assim (vai para a coluna Divergência)?`,
    )) return;
    setSalvandoFim(true);
    try {
      const { error } = await supabaseExternal.from("compras_ordens").update({
        kanban_status: divergente ? "divergente" : "concluida",
        recebido_em: new Date().toISOString(),
        recebido_por: perfil?.nome ?? null,
      }).eq("tiny_id", tinyId);
      if (error) throw error;
      toast.success(divergente ? "Conferência concluída com divergência" : "Recebimento concluído", {
        description: `OC #${ordem.numero} · ${formatNumber(rec)}/${formatNumber(ped)} un`,
      });
      void qc.invalidateQueries({ queryKey: ["compras"] });
      onVoltar();
    } catch (e) {
      toast.error("Falha ao concluir", { description: (e as Error).message });
    } finally {
      setSalvandoFim(false);
    }
  }

  // Arquivar: some do quadro (o sync do Tiny não desarquiva).
  async function arquivarOrdem() {
    if (!ordem) return;
    if (!window.confirm(`Arquivar a OC #${ordem.numero ?? tinyId}? Ela sai do quadro; nada muda no Tiny.`)) return;
    const { error } = await supabaseExternal.from("compras_ordens")
      .update({ arquivada_em: new Date().toISOString() }).eq("tiny_id", tinyId);
    if (error) { toast.error("Falha ao arquivar", { description: error.message }); return; }
    toast.success(`OC #${ordem.numero ?? tinyId} arquivada`);
    void qc.invalidateQueries({ queryKey: ["compras"] });
    onVoltar();
  }

  // Excluir do app. A OC é espelho do Tiny: um DELETE seria reinserido pelo
  // compras-sync na rodada seguinte (janela de 90 dias). Por isso é exclusão
  // lógica — kanban_status 'excluida' + arquivada, campos que o sync não toca.
  // As NFs casadas com ela voltam a ficar livres. Não exclui no Tiny.
  async function excluirOrdem() {
    if (!ordem) return;
    setExcluindo(true);
    try {
      const { error } = await supabaseExternal.from("compras_ordens").update({
        kanban_status: "excluida",
        arquivada_em: new Date().toISOString(),
        observacao_recebimento: [ordem.observacao_recebimento?.trim(), `Excluída do app${perfil?.nome ? ` por ${perfil.nome}` : ""}`]
          .filter(Boolean).join(" · "),
      }).eq("tiny_id", tinyId);
      if (error) throw error;
      await supabaseExternal.from("compras_nf_entrada").update({
        ordem_tiny_id: null, match_metodo: null, match_score: null,
        conciliado_por: perfil?.nome ?? null, conciliado_em: new Date().toISOString(),
      }).eq("ordem_tiny_id", tinyId);
      toast.success(`OC #${ordem.numero ?? tinyId} excluída do app`);
      void qc.invalidateQueries({ queryKey: ["compras"] });
      onVoltar();
    } catch (e) {
      toast.error("Falha ao excluir", { description: (e as Error).message });
    } finally {
      setExcluindo(false);
      setConfirmaExcluir(false);
    }
  }

  if (ordemQ.isLoading || itensQ.isLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando ordem…
      </div>
    );
  }
  if (!ordem) {
    return (
      <Card className="p-8 text-center">
        <span className="text-sm text-muted-foreground">Ordem não encontrada.</span>
        <div className="mt-4"><Button variant="outline" onClick={onVoltar}>Voltar</Button></div>
      </Card>
    );
  }

  const sit = SIT_TINY[ordem.situacao_tiny ?? ""] ?? null;

  const dialogos = (
    <>
      <EntradaNfXml ordem={ordem} itens={itens} open={xmlAberto} nfPronta={nfPronta} xmlPronto={xmlPronto}
        onOpenChange={(o) => { setXmlAberto(o); if (!o) { setNfPronta(null); setXmlPronto(null); } }} />

      <AlertDialog open={confirmaExcluir} onOpenChange={setConfirmaExcluir}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir a OC #{ordem.numero ?? tinyId}?</AlertDialogTitle>
            <AlertDialogDescription>
              A ordem sai do quadro e da conferência e não volta com a sincronização. As NFs casadas com
              ela ficam livres para vincular a outra ordem. <b>Não exclui no Tiny</b> — se a ordem estiver
              errada lá, exclua ou cancele também no Tiny.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={excluindo}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void excluirOrdem(); }} disabled={excluindo}
              className="bg-red-600 hover:bg-red-700 text-white">
              {excluindo && <Loader2 className="h-4 w-4 animate-spin mr-2" />} Excluir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  const antigo = (
    <>
      {/* Cabeçalho da conferência */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onVoltar} className="gap-1.5 -ml-2">
            <ArrowLeft className="h-4 w-4" /> Quadro
          </Button>
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-extrabold font-mono">OC #{ordem.numero ?? tinyId}</h1>
              {sit && <span className={cn("text-[10.5px] font-bold px-2 py-0.5 rounded-full", sit.cls)}>{sit.label} no Tiny</span>}
              {tinyId < 0 && <span className={cn("text-[10.5px] font-bold px-2 py-0.5 rounded-full", SELO_APP)}>{ehSugestao({ tiny_id: tinyId, numero: ordem.numero }) ? "Sugestão de compra · só no app" : "Entrada por NF · só no app"}</span>}
            </div>
            <span className="text-sm text-muted-foreground">
              {fornecedorDe(ordem)} · pedido {dataBR(ordem.data_pedido)}
              {ordem.data_prevista ? ` · previsto ${dataBR(ordem.data_prevista)}` : ""}
              {ehAdm ? ` · ${formatBRL(num(ordem.total_pedido))}` : ""}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex flex-col items-end">
            <span className="text-lg font-extrabold tabular-nums leading-none">
              {formatNumber(rec)} <span className="text-muted-foreground font-semibold text-sm">/ {formatNumber(ped)} un{pelaNf ? " da NF" : ""}</span>
            </span>
            <div className="h-1.5 w-36 rounded bg-muted overflow-hidden mt-1.5">
              <div className="h-full rounded" style={{ width: `${pct}%`, background: completo ? "#0E8A5F" : "#B7791F" }} />
            </div>
          </div>
          <ContasDaNf ordemTinyId={tinyId} fornecedorId={ordem.fornecedor_id} />
          <FormacaoCusto ordemTinyId={tinyId} numero={ordem.numero} />
          <LancarEstoqueTiny ordemTinyId={tinyId} numero={ordem.numero} lancadoEm={ordem.estoque_lancado_em} lancadoPor={ordem.estoque_lancado_por} />
          <Button variant="outline" size="sm" onClick={() => void arquivarOrdem()} className="gap-1.5" title="Tirar do quadro (nada muda no Tiny)">
            <Archive className="h-4 w-4" /> Arquivar
          </Button>
          {ehAdm && (
            <Button variant="outline" size="sm" onClick={() => setConfirmaExcluir(true)} disabled={excluindo}
              className="gap-1.5 text-red-700 hover:text-red-700 dark:text-red-400" title="Excluir esta ordem do app">
              {excluindo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />} Excluir
            </Button>
          )}
          <Button onClick={() => void concluir()} disabled={salvandoFim || itens.length === 0} className="gap-2">
            {salvandoFim ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
            {completo ? "Concluir recebimento" : "Concluir com divergência"}
          </Button>
        </div>
      </div>

      {/* NF vinculada + observação do recebimento */}
      <Card className="p-3 flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground whitespace-nowrap">NF vinculada</span>
          <CampoTexto
            valor={ordem.nf_numero}
            placeholder="nº ou chave da nota…"
            onCommit={(v) => void salvarOrdem({ nf_numero: v })}
            className="w-[300px]"
          />
          <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={() => setXmlAberto(true)} disabled={itens.length === 0}
            title="Nova entrada de recebimento lendo o XML da NF-e do fornecedor">
            <FileUp className="h-3.5 w-3.5" /> Aplicar NF pelo XML
          </Button>
        </div>
        <div className="flex items-center gap-2 flex-1 min-w-[280px]">
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground whitespace-nowrap">Observação</span>
          <CampoTexto
            valor={ordem.observacao_recebimento}
            placeholder="ex.: chegou em 2 entregas, caixa amassada…"
            onCommit={(v) => void salvarOrdem({ observacao_recebimento: v })}
            className="flex-1"
          />
        </div>
      </Card>

      {/* Divergência OC × NF gravada na ordem (as quantidades da NF valem para a conferência) */}
      <DivergenciaOcNf ordem={ordem} />

      {/* NF do fornecedor × OC (conciliação) */}
      <ConciliacaoNf ordemTinyId={tinyId} onAplicar={(nf) => { setNfPronta(nf); setXmlAberto(true); }} />

      {dialogos}

      {/* Itens */}
      <div className="flex flex-col gap-3">
        {itens.map((it) => (
          <ItemConferencia
            key={it.id}
            item={it}
            foto={it.sku ? fotosQ.data?.[it.sku] : undefined}
            lembrada={it.sku ? embQ.data?.[it.sku] : undefined}
            onQtd={(q) => void setRecebida(it, q)}
            onEmb={(patch) => void salvarEmbalagem(it, patch)}
            onSalvarPadrao={(padrao) => void salvarPadrao(it, padrao)}
          />
        ))}
        {itens.length === 0 && (
          <Card className="p-8 text-center text-sm text-muted-foreground">
            Itens ainda não sincronizados — use "Atualizar do Tiny" no quadro.
          </Card>
        )}
      </div>
    </>
  );

  if (!novo) return antigo;

  // Linha do tempo: a view dá as datas da nota e do custo; os campos vivos da ordem vencem.
  const v = linhaQ.data;
  const oq: OrdemQuadro = {
    tiny_id: tinyId, numero: ordem.numero, data_pedido: ordem.data_pedido, data_prevista: ordem.data_prevista,
    situacao_tiny: ordem.situacao_tiny, fornecedor_id: ordem.fornecedor_id, fornecedor_nome: ordem.fornecedor_nome,
    fornecedor_fantasia: ordem.fornecedor_fantasia, categoria: ordem.categoria, total_pedido: ordem.total_pedido,
    itens_qtd: ordem.itens_qtd, kanban_status: ordem.kanban_status, recebido_em: ordem.recebido_em,
    recebido_por: ordem.recebido_por, arquivada_em: ordem.arquivada_em, observacao_recebimento: ordem.observacao_recebimento,
    nf_numero: ordem.nf_numero, criado_em: v?.criado_em ?? null,
    divergencia_oc_nf: ordem.divergencia_oc_nf, divergencia_oc_nf_detalhe: ordem.divergencia_oc_nf_detalhe,
    divergencia_oc_nf_nfs: ordem.divergencia_oc_nf_nfs,
    estoque_lancado_em: ordem.estoque_lancado_em, estoque_lancado_por: ordem.estoque_lancado_por,
    contas_lancadas_em: ordem.contas_lancadas_em, contas_lancadas_por: ordem.contas_lancadas_por,
    conferencia_iniciada_em: ordem.conferencia_iniciada_em ?? null, conferencia_iniciada_por: ordem.conferencia_iniciada_por ?? null,
    custo_em: ordem.custo_ok_em ?? v?.custo_em ?? null, custo_por: ordem.custo_ok_por ?? v?.custo_por ?? null,
    nf_em: v?.nf_em ?? null,
    // nota de verdade: número gravado, entrada criada pela nota, nota aplicada ou ligada (a view marca toda ordem do app como "com nota")
    tem_nf: !!ordem.nf_numero || (tinyId < 0 && (ordem.numero ?? "").startsWith("NF-")) || (tinyId > 0 && !!v?.tem_nf) || pelaNf || (notasLigQ.data?.length ?? 0) > 0,
    ped, rec, n_itens: itens.length, conferidos: itens.filter((i) => i.conferido).length,
    apont_n: v?.apont_n ?? 0, apont_ultimo: v?.apont_ultimo ?? null, apont_ultimo_em: v?.apont_ultimo_em ?? null,
  };

  async function feitoNoTiny(passo: "estoque" | "contas" | "custo") {
    const ok = await confirmarSep({
      kicker: rotuloOrdem(oq), titulo: `Concluir a etapa: ${NOME_PASSO_TINY[passo]} já foi feito no Tiny?`,
      resumo: "O app só registra que este passo foi feito fora dele. Nada é lançado no Tiny.",
      okTxt: "Concluir etapa",
    });
    if (!ok) return;
    await salvarOrdem(patchFeitoNoTiny(passo, perfil?.nome) as Partial<Ordem>);
    void qc.invalidateQueries({ queryKey: ["compras", "quadro"] });
  }

  const porId = new Map(itens.map((i) => [i.id, i]));
  const materiaPrima = ordemEhMateriaPrima(oq);
  const skusPedido = new Set(itens.map((i) => i.sku).filter(Boolean) as string[]);
  const sugeridos = Object.fromEntries((sugQ.data ?? []).map((x) => [x.sku, x.sugestao]));
  const sugeridosFora = (sugQ.data ?? []).filter((x) => !skusPedido.has(x.sku));

  // Abre o diálogo que aplica a nota: XML completo da Receita quando existe (traz a unidade: fardo, caixa),
  // senão a nota do espelho do Tiny, senão pede o arquivo XML. Com a nota já aplicada, serve para rever o vínculo.
  async function aplicarNotaLigada() {
    const lista = notasLigQ.data ?? [];
    const n = lista.find((x) => !jaAplicadas.has(x.numero)) ?? lista[0];
    if (!n) { setXmlAberto(true); return; }
    try {
      if (n.chave && n.completo) {
        const r = await chamarEmissor({ modulo: "arquivo", tipo: "xml", chave: n.chave });
        if (!r) return;
        if (!r.ok) throw new Error(`não consegui ler o XML (erro ${r.status})`);
        setNfPronta(null); setXmlPronto(parseNfe(await r.text())); setXmlAberto(true);
      } else if (n.nfTinyId != null) {
        setXmlPronto(null); setNfPronta(await carregarNfTiny(n.nfTinyId)); setXmlAberto(true);
      } else {
        toast.warning(`O XML completo da nota ${n.numero} ainda não chegou da Receita`, { description: "Se tiver o arquivo XML, suba agora; senão, tente de novo mais tarde." });
        setNfPronta(null); setXmlPronto(null); setXmlAberto(true);
      }
    } catch (e) {
      toast.error("Não consegui abrir a nota", { description: (e as Error).message });
    }
  }

  async function chegouAqui() {
    await salvarOrdem({ kanban_status: "conferencia", conferencia_iniciada_em: new Date().toISOString(), conferencia_iniciada_por: perfil?.nome ?? null });
    void qc.invalidateQueries({ queryKey: ["compras", "quadro"] });
  }

  // O que estava no pedido e não veio: abre uma compra "A caminho" só com o saldo, para esperar outra nota.
  async function esperarSaldo(saldo: Array<{ id: string; falta: number }>) {
    if (!ordem) return;
    const linhas = saldo.map((s) => ({ it: porId.get(s.id), falta: s.falta })).filter((x) => x.it) as Array<{ it: ItemOrdem; falta: number }>;
    if (linhas.length === 0) return;
    const numero = `${ordem.numero ?? tinyId}-S`;
    const ja = await supabaseExternal.from("compras_ordens").select("tiny_id").eq("numero", numero).neq("kanban_status", "excluida").limit(1);
    if (ja.data && ja.data.length) { toast.error(`Já existe a compra ${numero} com o saldo desta`); return; }
    const ok = await confirmarSep({
      kicker: rotuloOrdem(oq), titulo: "Abrir uma compra com o que não veio?",
      resumo: "Cria uma compra A caminho, do mesmo fornecedor, só com o saldo. Ela espera a próxima nota.",
      linhas: linhas.map((x) => `${x.it.descricao ?? x.it.sku} · ${formatNumber(x.falta)} un`), okTxt: "Criar a compra do saldo",
    });
    if (!ok) return;
    const novoId = -Math.floor(Date.now() / 1000);
    const total = linhas.reduce((s, x) => s + x.falta * num(x.it.preco), 0);
    const cab = await supabaseExternal.from("compras_ordens").insert({
      tiny_id: novoId, numero, data_pedido: ordem.data_pedido, data_prevista: null, fornecedor_id: ordem.fornecedor_id,
      fornecedor_nome: ordem.fornecedor_nome, fornecedor_fantasia: ordem.fornecedor_fantasia, categoria: ordem.categoria,
      total_produtos: Math.round(total * 100) / 100, total_pedido: Math.round(total * 100) / 100, frete: 0,
      observacoes: `Saldo da compra ${rotuloOrdem(oq)}: o que estava no pedido e não veio na nota.`,
      itens_qtd: linhas.reduce((s, x) => s + x.falta, 0), kanban_status: "aguardando",
    } as never);
    if (cab.error) { toast.error("Não consegui criar a compra do saldo", { description: cab.error.message }); return; }
    const its = await supabaseExternal.from("compra_ordem_itens").insert(linhas.map((x) => ({
      ordem_tiny_id: novoId, tiny_produto_id: x.it.tiny_produto_id, sku: x.it.sku, descricao: x.it.descricao, gtin: x.it.gtin, quantidade: x.falta, preco: x.it.preco,
    })) as never);
    if (its.error) { toast.error("A compra do saldo ficou sem itens", { description: its.error.message }); return; }
    toast.success(`Compra ${numero} criada com o saldo`, { description: "Ela aparece em A caminho, esperando a próxima nota." });
    void qc.invalidateQueries({ queryKey: ["compras"] });
  }

  async function fecharEntradaMp() {
    setMpAberto(false);
    if (!ordem || ordem.estoque_lancado_em) return;
    const ok = await confirmarSep({
      kicker: rotuloOrdem(oq), titulo: "A entrada na Produção foi registrada?",
      resumo: "Marca a etapa de estoque desta compra como feita. Matéria-prima não vai ao estoque do Tiny.", okTxt: "Sim, marcar como feita",
    });
    if (!ok) return;
    await salvarOrdem({ estoque_lancado_em: new Date().toISOString(), estoque_lancado_por: `${perfil?.nome ?? "alguém"} (entrada na Produção)` });
    void qc.invalidateQueries({ queryKey: ["compras", "quadro"] });
  }

  return (
    <ProtecaoPacking antigo={antigo}>
      <OrdemNova
        sugeridos={sugeridos} sugeridosFora={sugeridosFora} materiaPrima={materiaPrima}
        notasLigadas={(notasLigQ.data ?? []).map((n) => ({ numero: n.numero, valor: n.valor, dia: n.dia }))}
        onChegou={() => void chegouAqui()} onEsperarSaldo={(s) => void esperarSaldo(s)} onAplicarNota={() => void aplicarNotaLigada()}
        ordem={oq} itens={itens as ItemTela[]} fotos={fotosQ.data ?? {}} embalagens={embQ.data ?? {}}
        ordens={ordens ?? []} ehAdm={ehAdm} autor={perfil?.nome ?? null} salvandoFim={salvandoFim}
        onVoltar={onVoltar}
        onQtd={(it, q) => { const real = porId.get(it.id); if (real) void setRecebida(real, q); }}
        onConcluir={() => void concluir()}
        onArquivar={() => void arquivarOrdem()}
        onExcluir={() => setConfirmaExcluir(true)}
        onAplicarXml={() => setXmlAberto(true)}
        onNfNumero={(nf) => void salvarOrdem({ nf_numero: nf })}
        onFeitoNoTiny={(passo) => void feitoNoTiny(passo)}
        onUsarAntigo={() => onUsarAntigo?.()}
        slotEstoque={notaPendente
          ? <BotaoR pequeno tom="primario" onClick={() => void aplicarNotaLigada()} title="O estoque entra pelo que a nota traz">Aplicar a nota {notaPendente.numero} antes do estoque</BotaoR>
          : materiaPrima
          ? <BotaoR pequeno tom={ordem.estoque_lancado_em ? "contorno" : "primario"} onClick={() => setMpAberto(true)}>Entrada na Produção</BotaoR>
          : <LancarEstoqueTiny ordemTinyId={tinyId} numero={ordem.numero} lancadoEm={ordem.estoque_lancado_em} lancadoPor={ordem.estoque_lancado_por} semNota={!pelaNf && !criadaPelaNota} />}
        slotContas={<ContasDaNf ordemTinyId={tinyId} fornecedorId={ordem.fornecedor_id} />}
        slotCusto={<FormacaoCusto ordemTinyId={tinyId} numero={ordem.numero} />}
        slotDivergencia={<DivergenciaOcNf ordem={ordem} />}
        slotConciliacao={<ConciliacaoNf ordemTinyId={tinyId} onAplicar={(nf) => { setNfPronta(nf); setXmlAberto(true); }} />}
        renderDetalhe={(it) => {
          const real = porId.get(it.id);
          if (!real) return null;
          return (
            <ItemConferencia
              item={real}
              foto={real.sku ? fotosQ.data?.[real.sku] : undefined}
              lembrada={real.sku ? embQ.data?.[real.sku] : undefined}
              onQtd={(q) => void setRecebida(real, q)}
              onEmb={(patch) => void salvarEmbalagem(real, patch)}
              onSalvarPadrao={(padrao) => void salvarPadrao(real, padrao)}
            />
          );
        }}
      />
      {dialogos}
      <EntradaPorNf aberto={mpAberto} inicial={mpAberto ? (notasLigQ.data ?? []).find((n) => n.tiny)?.tiny ?? null : null} onFechar={() => void fecharEntradaMp()} />
    </ProtecaoPacking>
  );
}

// ---- divergência OC × NF gravada na ordem ----------------------------------

function DivergenciaOcNf({ ordem }: { ordem: Ordem }) {
  if (ordem.divergencia_oc_nf == null) return null;
  const quando = ordem.divergencia_oc_nf_em
    ? new Date(ordem.divergencia_oc_nf_em).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
      })
    : null;
  const rodape = `NF ${ordem.divergencia_oc_nf_nfs ?? "—"}${quando ? ` · ${quando}` : ""}${ordem.divergencia_oc_nf_por ? ` · ${ordem.divergencia_oc_nf_por}` : ""}`;
  if (!ordem.divergencia_oc_nf) {
    return (
      <Card className="p-3 flex items-center gap-2 text-sm border-emerald-300 dark:border-emerald-900 bg-emerald-500/5">
        <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
        <span className="font-semibold text-emerald-800 dark:text-emerald-300">OC e NF conferem</span>
        <span className="text-xs text-muted-foreground">· a conferência usa as quantidades da NF · {rodape}</span>
      </Card>
    );
  }
  const det = ordem.divergencia_oc_nf_detalhe ?? [];
  const rotulo: Record<string, string> = { qtd: "qtd diferente", nao_veio: "não veio na NF", so_na_nf: "só na NF" };
  return (
    <Card className="p-3 flex flex-col gap-2 border-red-300 dark:border-red-900 bg-red-500/5">
      <div className="flex items-center gap-2 flex-wrap">
        <AlertTriangle className="h-4 w-4 text-red-700 dark:text-red-400 shrink-0" />
        <span className="text-sm font-bold text-red-800 dark:text-red-300">Divergência OC × NF em {det.length} item(ns)</span>
        <span className="text-xs text-muted-foreground">· a conferência usa as quantidades da NF · {rodape}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[10px] uppercase text-muted-foreground border-b">
              <th className="py-1 pr-2 font-medium">SKU</th>
              <th className="py-1 pr-2 font-medium">Produto</th>
              <th className="py-1 pr-2 font-medium text-right">Qtd OC</th>
              <th className="py-1 pr-2 font-medium text-right">Qtd NF</th>
              <th className="py-1 pr-2 font-medium text-right">Diferença</th>
              <th className="py-1 font-medium">Situação</th>
            </tr>
          </thead>
          <tbody>
            {det.map((d) => (
              <tr key={d.item_id} className="border-b last:border-0">
                <td className="py-1 pr-2 font-mono">{d.sku || "—"}</td>
                <td className="py-1 pr-2 max-w-[320px] truncate" title={d.descricao ?? ""}>{d.descricao ?? "—"}</td>
                <td className="py-1 pr-2 text-right tabular-nums">{formatNumber(num(d.qtd_oc))}</td>
                <td className="py-1 pr-2 text-right tabular-nums font-semibold">{formatNumber(num(d.qtd_nf))}</td>
                <td className={cn("py-1 pr-2 text-right tabular-nums font-semibold",
                  num(d.dif) < 0 ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400")}>
                  {num(d.dif) > 0 ? "+" : ""}{formatNumber(num(d.dif))}
                </td>
                <td className="py-1 text-muted-foreground">{rotulo[d.tipo] ?? d.tipo}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ---- linha de item: entrada unitária + entrada por encaixotamento -----------

function ItemConferencia({
  item, foto, lembrada, onQtd, onEmb, onSalvarPadrao,
}: {
  item: ItemOrdem;
  foto?: string;
  lembrada?: EmbalagemSku;
  onQtd: (qtd: number) => void;
  onEmb: (patch: Partial<ItemOrdem>) => void;
  onSalvarPadrao: (padrao: Omit<EmbalagemSku, "sku">) => void;
}) {
  // efetivo = o que está no item; se vazio, o lembrado do SKU (pré-preenchido)
  const embTipo = item.emb_tipo ?? lembrada?.emb_tipo ?? null;
  const embUnid = item.emb_unidades ?? lembrada?.emb_unidades ?? null;
  const lastro = item.pallet_lastro ?? lembrada?.pallet_lastro ?? null;
  const altura = item.pallet_altura ?? lembrada?.pallet_altura ?? null;

  const alvo = esperado(item);
  const ok = num(item.qtd_recebida) === alvo && item.conferido;
  const nfDifere = item.qtd_nf != null && num(item.qtd_nf) !== num(item.quantidade);
  const caixasPorPallet = lastro && altura ? lastro * altura : null;
  const rotuloEmb = embTipo === "fardo" ? "fardo" : "caixa";

  // entrada por encaixotamento: caixas <-> unidades (a fonte é sempre qtd_recebida)
  const podeCaixa = !!embUnid && embUnid > 0 && embTipo !== "unidade";
  const caixasAtuais = podeCaixa ? num(item.qtd_recebida) / (embUnid as number) : 0;
  const caixasFmt = podeCaixa
    ? String(Number.isInteger(caixasAtuais) ? caixasAtuais : Number(caixasAtuais.toFixed(2)))
    : "";

  // modelo já salvo no cadastro do SKU e igual ao apontado aqui?
  const padraoIgual = !!lembrada &&
    (lembrada.emb_tipo ?? null) === embTipo &&
    (lembrada.emb_unidades ?? null) === embUnid &&
    (lembrada.pallet_lastro ?? null) === lastro &&
    (lembrada.pallet_altura ?? null) === altura;

  const [txt, setTxt] = useState<string | null>(null);
  const mostra = txt ?? String(num(item.qtd_recebida));
  function commit(v: string) {
    setTxt(null);
    const n = Number(v.replace(",", "."));
    if (Number.isFinite(n) && n >= 0) onQtd(n);
  }

  const [txtCx, setTxtCx] = useState<string | null>(null);
  const mostraCx = txtCx ?? caixasFmt;
  function commitCx(v: string) {
    setTxtCx(null);
    if (!podeCaixa) return;
    const n = Number(v.replace(",", "."));
    if (Number.isFinite(n) && n >= 0) onQtd(Math.round(n * (embUnid as number)));
  }

  return (
    <Card className={cn("p-3.5 flex flex-col gap-3", ok && "border-emerald-300 dark:border-emerald-900")}>
      <div className="flex items-center gap-3.5 flex-wrap">
        <Foto url={foto} className="w-[54px] h-[54px]" />
        <div className="flex flex-col gap-0.5 min-w-0 flex-[1_1_260px]">
          <span className="text-[13px] font-semibold leading-snug line-clamp-2">{item.descricao ?? "—"}</span>
          <span className="text-[11px] text-muted-foreground font-mono">
            SKU {item.sku || "—"}{item.gtin ? ` · EAN ${item.gtin}` : ""}
          </span>
          {(item.so_na_nf || nfDifere) && (
            <span className={cn("self-start text-[10.5px] font-bold px-2 py-0.5 rounded-full", item.so_na_nf ? SELO_APP : SELO_DIV)}>
              {item.so_na_nf
                ? `Só na NF · ${formatNumber(num(item.qtd_nf))} un (não está na OC)`
                : num(item.qtd_nf) === 0
                  ? `Não veio na NF · OC ${formatNumber(num(item.quantidade))} un`
                  : `OC ${formatNumber(num(item.quantidade))} · NF ${formatNumber(num(item.qtd_nf))} un (vale a NF)`}
            </span>
          )}
        </div>

        {/* ENTRADA UNITÁRIA */}
        <div className="flex flex-col gap-1">
          <span className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground">Entrada unitária</span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-9 w-9 p-0 text-base font-bold"
              onClick={() => onQtd(num(item.qtd_recebida) - 1)} disabled={num(item.qtd_recebida) <= 0}>−</Button>
            <Input
              value={mostra}
              onChange={(e) => setTxt(e.target.value)}
              onBlur={(e) => commit(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              className="h-9 w-[74px] text-center font-mono font-bold tabular-nums"
              inputMode="numeric"
            />
            <Button variant="outline" size="sm" className="h-9 w-9 p-0 text-base font-bold"
              onClick={() => onQtd(num(item.qtd_recebida) + 1)}>+</Button>
            <span className="text-[12px] text-muted-foreground font-mono whitespace-nowrap">
              / {formatNumber(alvo)} un{item.qtd_nf != null ? " (NF)" : ""}
            </span>
            <Button
              variant={ok ? "default" : "outline"} size="sm" className="h-9 gap-1.5"
              onClick={() => onQtd(alvo)}
              title={item.qtd_nf != null ? "Recebeu tudo — marca a quantidade da NF" : "Recebeu tudo — marca a quantidade pedida"}
            >
              <Check className="h-3.5 w-3.5" /> Tudo
            </Button>
          </div>
        </div>
      </div>

      {/* encaixotamento + entrada por caixa + amarração */}
      <div className="flex items-end gap-x-5 gap-y-2.5 flex-wrap rounded-lg bg-muted/50 px-3 py-2.5">
        <div className="flex flex-col gap-1">
          <span className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
            <Boxes className="h-3 w-3" /> Encaixotamento
          </span>
          <div className="flex items-center gap-2">
            <Select
              value={embTipo ?? undefined}
              onValueChange={(v) => onEmb({ emb_tipo: v })}
            >
              <SelectTrigger className="h-8 w-[130px] text-xs bg-card"><SelectValue placeholder="Tipo…" /></SelectTrigger>
              <SelectContent>
                {EMB_TIPOS.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
            {embTipo !== "unidade" && (
              <>
                <span className="text-xs text-muted-foreground">com</span>
                <CampoNum valor={embUnid} onCommit={(n) => onEmb({ emb_unidades: n })} largura="w-[64px]" />
                <span className="text-xs text-muted-foreground">un</span>
              </>
            )}
          </div>
        </div>

        {/* ENTRADA POR ENCAIXOTAMENTO: digitou 3 caixas de 8 = 24 un recebidas */}
        <div className="flex flex-col gap-1">
          <span className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground">
            Entrada por {rotuloEmb}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 w-8 p-0 text-sm font-bold"
              disabled={!podeCaixa || num(item.qtd_recebida) <= 0}
              onClick={() => onQtd(Math.max(0, num(item.qtd_recebida) - (embUnid as number)))}
              title={`− 1 ${rotuloEmb} (${embUnid ?? "?"} un)`}>−</Button>
            <Input
              value={mostraCx}
              disabled={!podeCaixa}
              placeholder="cx"
              onChange={(e) => setTxtCx(e.target.value)}
              onBlur={(e) => commitCx(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              className="h-8 w-[64px] text-center font-mono font-bold tabular-nums bg-card"
              inputMode="numeric"
            />
            <Button variant="outline" size="sm" className="h-8 w-8 p-0 text-sm font-bold"
              disabled={!podeCaixa}
              onClick={() => onQtd(num(item.qtd_recebida) + (embUnid as number))}
              title={`+ 1 ${rotuloEmb} (${embUnid ?? "?"} un)`}>+</Button>
            {podeCaixa ? (
              <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                × {embUnid} un = <b className="font-mono">{formatNumber(num(item.qtd_recebida))}</b> un
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground italic">defina o tipo e "com N un"</span>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1">
            <Layers className="h-3 w-3" /> Amarração do pallet
          </span>
          <div className="flex items-center gap-2">
            <CampoNum valor={lastro} onCommit={(n) => onEmb({ pallet_lastro: n })} largura="w-[58px]" placeholder="lastro" />
            <span className="text-xs text-muted-foreground">×</span>
            <CampoNum valor={altura} onCommit={(n) => onEmb({ pallet_altura: n })} largura="w-[58px]" placeholder="alt." />
            {caixasPorPallet !== null && (
              <span className="text-[11px] font-bold font-mono px-2 py-1 rounded bg-card border whitespace-nowrap">
                {caixasPorPallet} cx/pallet
              </span>
            )}
            <span className="text-xs text-muted-foreground ml-2">pallets:</span>
            <CampoNum valor={item.pallets} onCommit={(n) => onEmb({ pallets: n })} largura="w-[58px]" />
          </div>
        </div>

        {/* modelo do SKU para futuras compras */}
        <div className="flex items-center gap-2 pb-0.5 ml-auto">
          {padraoIgual ? (
            <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1 whitespace-nowrap">
              <Check className="h-3.5 w-3.5" /> modelo do SKU salvo
            </span>
          ) : (
            <Button
              variant="outline" size="sm" className="h-8 text-xs gap-1.5"
              disabled={!item.sku || (!embTipo && !embUnid && !lastro && !altura)}
              onClick={() => onSalvarPadrao({
                emb_tipo: embTipo, emb_unidades: embUnid,
                pallet_lastro: lastro, pallet_altura: altura,
              })}
              title="Grava este encaixotamento como modelo do SKU — as próximas compras vêm pré-preenchidas"
            >
              Salvar modelo p/ futuras compras
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

// input de texto com commit no blur/Enter
function CampoTexto({
  valor, onCommit, placeholder, className,
}: {
  valor: string | null;
  onCommit: (v: string | null) => void;
  placeholder?: string;
  className?: string;
}) {
  const [txt, setTxt] = useState<string | null>(null);
  const mostra = txt ?? (valor ?? "");
  function commit(v: string) {
    setTxt(null);
    const limpo = v.trim();
    if (limpo === (valor ?? "")) return;
    onCommit(limpo === "" ? null : limpo);
  }
  return (
    <Input
      value={mostra}
      placeholder={placeholder}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      className={cn("h-8 text-xs bg-card", className)}
    />
  );
}

// input numérico pequeno com commit no blur/Enter
function CampoNum({
  valor, onCommit, largura, placeholder,
}: {
  valor: number | null | undefined;
  onCommit: (n: number | null) => void;
  largura?: string;
  placeholder?: string;
}) {
  const [txt, setTxt] = useState<string | null>(null);
  const mostra = txt ?? (valor != null ? String(valor) : "");
  function commit(v: string) {
    setTxt(null);
    const limpo = v.trim();
    if (limpo === "") { onCommit(null); return; }
    const n = Number(limpo.replace(",", "."));
    if (Number.isFinite(n) && n >= 0) onCommit(n);
  }
  return (
    <Input
      value={mostra}
      placeholder={placeholder}
      onChange={(e) => setTxt(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      className={cn("h-8 text-center font-mono text-xs bg-card", largura)}
      inputMode="numeric"
    />
  );
}

export const Route = createFileRoute("/compras")({
  component: ComprasPage,
});
