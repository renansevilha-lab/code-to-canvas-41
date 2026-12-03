import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Archive, ArchiveRestore, CalendarClock, Check, ChevronLeft, ChevronRight, ClipboardCheck,
  ClipboardList, EyeOff, Eye, Camera, ImagePlus, ListChecks, Loader2, Lock, Package as PackageIcon, Pencil, Plus, RefreshCw, Search, Trash2, User, X,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { FotosTarefa, apagarFotosTarefa, enviarFotosTarefa } from "./FotosTarefa";
import { ProtecaoPacking } from "./ui/Packing";
import { useAuth } from "@/hooks/useAuth";
import { ConversaTarefa } from "@/components/tarefas/Conversa";
import {
  type ChecklistItem, type MembroEquipe, type StatusTarefa, type Tarefa, type TipoTarefa,
  AREAS_PADRAO, ID_EQUIPE, corPessoa, sextaSP, solicitanteDe, somaDias, useEquipeTarefas, useEsquemaTarefas,
} from "@/lib/tarefas";

// ============================================================================
// Fulfillment › Tarefas (06/out/2026, pedido do dono): quadro A fazer /
// Fazendo / Feito com contagem de inventário e organização de estoque.
// - Contagem: produtos escolhidos por busca + filtros (fornecedor, marca,
//   categoria, só com saldo); a pessoa conta por SKU (contagem cega por padrão);
//   divergência contado × sistema vem pronta das views. O ajuste no Tiny
//   (balanço no depósito Geral) só sai pelo botão, com prévia AO VIVO e
//   confirmação — edge fn fulfillment-tarefas.
// - Organização / outra: descrição + checklist.
// - Fotos (09/out/2026): na criação e no detalhe de qualquer tarefa — FotosTarefa.tsx
//   (bucket fulfillment-docs, pasta tarefas/<id>/, reduzidas no navegador).
// - Responsável (equipe_membros) e prazo; aviso no Discord (canal fulfilment)
//   ao criar e ao concluir.
// Tabelas: fulfillment_tarefas / fulfillment_tarefa_itens. Views:
// view_fulfillment_tarefas, view_fulfillment_tarefa_itens,
// view_inventario_produtos, view_inventario_filtros.
// ============================================================================

type Tipo = TipoTarefa;
type Status = StatusTarefa;
interface ItemTarefa {
  id: number; tarefa_id: string; sku: string; nome: string | null; fornecedor: string | null; ordem: number;
  qtd_sistema: number | null; qtd_contada: number | null; contado_em: string | null; contado_por: string | null;
  obs: string | null; ajuste_status: "lancado" | "igual" | "erro" | null; ajuste_erro: string | null;
  ajuste_saldo_antes: number | null; ajuste_em: string | null; diferenca: number | null; foto: string | null;
}
interface ProdutoInv {
  sku: string; nome: string | null; fornecedor: string | null; marca: string | null; categoria: string | null;
  foto: string | null; saldo_geral: number | null;
}
interface Membro { id: string; nome: string }

// Mesmas cores do quadro de Envios (fulfillment.tsx STAGES): cor forte no cabeçalho e
// na faixa do cartão, fundo tingido na coluna.
const STATUS: { id: Status; label: string; cor: string; tint: string }[] = [
  { id: "a_fazer", label: "A fazer", cor: "#B7791F", tint: "#FDF6EA" },
  { id: "fazendo", label: "Fazendo", cor: "#2F6FB0", tint: "#EEF5FC" },
  { id: "feito", label: "Feito", cor: "#0E8A5F", tint: "#EBF7F1" },
];
const TIPOS: { id: Tipo; label: string; cls: string; cor: string }[] = [
  { id: "contagem", label: "Contagem de inventário", cls: "bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300", cor: "#7A5CC7" },
  { id: "organizacao", label: "Organização de estoque", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300", cor: "#2F6FB0" },
  { id: "outro", label: "Tarefa", cls: "bg-slate-100 text-slate-700 dark:bg-slate-800/50 dark:text-slate-300", cor: "#5C6470" },
];
const tipoDe = (t: string) => TIPOS.find((x) => x.id === t) ?? TIPOS[2];
const n = (x: unknown) => { const v = Number(x ?? 0); return Number.isFinite(v) ? v : 0; };
const ddmm = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "");
const hojeSP = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const fmtQtd = (x: number | null | undefined) => (x == null ? "—" : formatNumber(x, Number.isInteger(x) ? 0 : 2));

async function chamarEdge(modulo: string, body: Record<string, unknown>, extra = ""): Promise<any> {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sessão expirada — entre de novo no app.");
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/fulfillment-tarefas?modulo=${modulo}${extra}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.erro ?? `HTTP ${r.status}`);
  return j;
}
/** Aviso no Discord é melhor-esforço: falha não trava a tarefa. */
export function avisar(tarefaId: string, evento: "criada" | "concluida") {
  chamarEdge("avisar", { tarefa_id: tarefaId, evento }).catch(() => { /* silencioso */ });
}

function Foto({ url, size = 36 }: { url?: string | null; size?: number }) {
  if (!url) {
    return (
      <div style={{ width: size, height: size }} className="rounded bg-muted flex items-center justify-center shrink-0">
        <PackageIcon className="h-4 w-4 text-muted-foreground" />
      </div>
    );
  }
  return <img src={url} alt="" loading="lazy" style={{ width: size, height: size }} className="rounded object-cover border shrink-0 bg-muted" />;
}

function useEquipe() {
  return useQuery({
    queryKey: ["fulfillment", "equipe"],
    staleTime: 30 * 60_000,
    queryFn: async (): Promise<Membro[]> => {
      const { data, error } = await supabaseExternal.from("equipe_membros").select("id, nome").eq("ativo", true).order("ordem");
      if (error) throw error;
      return (data ?? []) as Membro[];
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Quadro

export function TarefasTab({ ativo }: { ativo: boolean }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const [nova, setNova] = useState(false);
  const [abertaId, setAbertaId] = useState<string | null>(null);
  const [filtroTipo, setFiltroTipo] = useState<"todos" | Tipo>("todos");
  const [filtroResp, setFiltroResp] = useState<string>("todos");
  const [arquivadas, setArquivadas] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<Status | null>(null);

  const q = useQuery({
    queryKey: ["fulfillment", "tarefas", arquivadas],
    enabled: ativo,
    queryFn: async (): Promise<Tarefa[]> => {
      let qq = supabaseExternal.from("view_fulfillment_tarefas").select("*").order("criado_em", { ascending: false }).limit(500);
      qq = arquivadas ? qq.not("arquivado_em", "is", null) : qq.is("arquivado_em", null);
      const { data, error } = await qq;
      if (error) throw error;
      return (data ?? []) as Tarefa[];
    },
  });

  const lista = useMemo(() => (q.data ?? []).filter((t) =>
    (filtroTipo === "todos" || t.tipo === filtroTipo) &&
    (filtroResp === "todos" || (filtroResp === "_sem" ? !t.responsavel : t.responsavel === filtroResp)),
  ), [q.data, filtroTipo, filtroResp]);
  const responsaveis = useMemo(() => [...new Set((q.data ?? []).map((t) => t.responsavel).filter(Boolean) as string[])].sort(), [q.data]);

  async function mover(t: Tarefa, para: Status) {
    if (t.status === para) return;
    if (para === "feito") { setAbertaId(t.id); toast.info("Confira e conclua pela tarefa"); return; }
    const agora = new Date().toISOString();
    const campos: Record<string, unknown> = { status: para, atualizado_em: agora };
    if (para === "fazendo" && !t.status.startsWith("fazendo")) campos.iniciado_em = agora;
    if (t.status === "feito") { campos.concluido_em = null; campos.concluido_por = null; }
    const { error } = await supabaseExternal.from("fulfillment_tarefas").update(campos).eq("id", t.id);
    if (error) { toast.error("Não foi possível mover", { description: error.message }); return; }
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] });
  }

  const contagem = (s: Status) => lista.filter((t) => t.status === s);
  const resumo = [
    { rotulo: "A fazer", valor: contagem("a_fazer").length, cor: "#B7791F" },
    { rotulo: "Fazendo", valor: contagem("fazendo").length, cor: "#2F6FB0" },
    { rotulo: "Atrasadas", valor: lista.filter((t) => t.atrasada && t.status !== "feito").length, cor: "#C9432F" },
    { rotulo: "Feitas", valor: contagem("feito").length, cor: "#0E8A5F" },
  ];

  const antigo = (
    <div className="flex flex-col gap-4">
      {!arquivadas && (
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
          {resumo.map((c) => (
            <div key={c.rotulo} className="bg-card rounded-xl px-4 py-3" style={{ border: "1px solid #E6E8EC", borderLeft: `4px solid ${c.cor}` }}>
              <div className="text-[11.5px] text-[#8B93A1]">{c.rotulo}</div>
              <div className="text-[22px] font-semibold tracking-[-0.02em] leading-tight" style={{ color: c.rotulo === "Atrasadas" && c.valor > 0 ? c.cor : undefined }}>
                {c.valor} <span className="text-[13px] font-normal text-[#8B93A1]">tarefa{c.valor === 1 ? "" : "s"}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={filtroTipo} onValueChange={(v) => setFiltroTipo(v as typeof filtroTipo)}>
            <SelectTrigger className="h-9 w-[210px] bg-card"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos os tipos</SelectItem>
              {TIPOS.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filtroResp} onValueChange={setFiltroResp}>
            <SelectTrigger className="h-9 w-[180px] bg-card"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos os responsáveis</SelectItem>
              <SelectItem value="_sem">Sem responsável</SelectItem>
              {responsaveis.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" onClick={() => setArquivadas((a) => !a)}>
            {arquivadas ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
            {arquivadas ? "Voltar ao quadro" : "Arquivadas"}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={cn("h-3.5 w-3.5", q.isFetching && "animate-spin")} /> Atualizar
          </Button>
          <Button size="sm" className="gap-1.5" onClick={() => setNova(true)}>
            <Plus className="h-4 w-4" /> Nova tarefa
          </Button>
        </div>
      </div>

      {q.error ? (
        <div className="rounded-xl border bg-card p-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4" /> {(q.error as Error).message}
        </div>
      ) : q.isLoading ? (
        <div className="grid gap-3 md:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-64 rounded-xl" />)}</div>
      ) : arquivadas ? (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {lista.length === 0 && <div className="text-sm text-muted-foreground">Nenhuma tarefa arquivada.</div>}
          {lista.map((t) => <CardTarefa key={t.id} t={t} corEtapa={STATUS.find((x) => x.id === t.status)?.cor ?? "#5C6470"} onAbrir={() => setAbertaId(t.id)} />)}
        </div>
      ) : (
        <>
          <p className="text-[12.5px] text-[#8B93A1] -mt-1">
            {lista.filter((t) => t.status !== "feito").length} tarefa(s) aberta(s) · arraste os cartões entre as colunas (ou use as setas) para mudar a etapa
          </p>
          <div className="grid gap-3.5 overflow-x-auto pb-1.5 items-start" style={{ gridTemplateColumns: "repeat(3, minmax(240px, 1fr))" }}>
            {STATUS.map((s, idx) => {
              const doStatus = contagem(s.id);
              const over = !!dragId && dragOver === s.id;
              return (
                <div
                  key={s.id}
                  onDragOver={(e) => { e.preventDefault(); if (dragOver !== s.id) setDragOver(s.id); }}
                  onDragLeave={() => { if (dragOver === s.id) setDragOver(null); }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const tid = e.dataTransfer.getData("text/plain") || dragId;
                    const t = lista.find((x) => x.id === tid);
                    setDragId(null); setDragOver(null);
                    if (t) void mover(t, s.id);
                  }}
                  className="flex flex-col gap-2.5 min-h-[180px] rounded-[14px] p-1.5 pb-2.5 min-w-0"
                  style={{
                    background: over ? "#F7F6FD" : s.tint,
                    border: over ? "1.5px dashed var(--color-primary)" : `1.5px solid ${s.tint}`,
                    boxShadow: "0 1px 3px rgba(16,20,26,.03)",
                  }}
                >
                  <div className="flex items-center gap-2 px-2 py-2 -mx-1.5 -mt-1.5 rounded-t-[10px]" style={{ background: s.cor }}>
                    <span className="h-[7px] w-[7px] rounded-full bg-white shrink-0" />
                    <span className="text-[11.5px] font-bold uppercase tracking-wide text-white">{s.label}</span>
                    <div className="flex-1" />
                    <span className="text-[11px] font-bold text-white font-mono px-2 py-0.5 rounded-full" style={{ background: "rgba(255,255,255,.28)" }}>
                      {doStatus.length}
                    </span>
                  </div>
                  {doStatus.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#C9CFD8] py-5 px-4 flex flex-col items-center gap-1.5 text-center" style={{ background: "rgba(255,255,255,.5)" }}>
                      <span className="text-[#B8BEC8] text-base">◌</span>
                      <span className="text-[12px] font-medium text-[#8B93A1]">Nenhuma tarefa</span>
                      {s.id === "a_fazer" && <span className="text-[11px] text-[#A6ADBA]">Clique em Nova tarefa para criar</span>}
                    </div>
                  ) : (
                    doStatus.map((t) => (
                      <CardTarefa key={t.id} t={t} corEtapa={s.cor} arrastando={dragId === t.id}
                        onArrastar={(id) => setDragId(id)} onSoltar={() => { setDragId(null); setDragOver(null); }}
                        onAbrir={() => { if (!dragId) setAbertaId(t.id); }}
                        onEsquerda={idx > 0 ? () => void mover(t, STATUS[idx - 1].id) : undefined}
                        onDireita={idx < STATUS.length - 1 ? () => void mover(t, STATUS[idx + 1].id) : undefined} />
                    ))
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {nova && (
        <NovaTarefa
          onFechar={() => setNova(false)}
          onCriada={(id) => { setNova(false); setAbertaId(id); void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] }); }}
          criadoPor={perfil?.nome ?? "app"}
        />
      )}
      {abertaId && <DetalheTarefa id={abertaId} onFechar={() => setAbertaId(null)} />}
    </div>
  );

  return (
    <ProtecaoPacking antigo={antigo}>
      <QuadroNovo
        todas={q.data ?? []} lista={lista} carregando={q.isLoading} erro={q.error ? (q.error as Error).message : null} atualizando={q.isFetching}
        filtroTipo={filtroTipo} setFiltroTipo={setFiltroTipo} filtroResp={filtroResp} setFiltroResp={setFiltroResp} responsaveis={responsaveis}
        arquivadas={arquivadas} setArquivadas={setArquivadas}
        onAtualizar={() => void q.refetch()} onNova={() => setNova(true)} onAbrir={setAbertaId} onMover={(t, para) => void mover(t, para)}
      />
      {nova && (
        <NovaTarefa
          onFechar={() => setNova(false)}
          onCriada={(id) => { setNova(false); setAbertaId(id); void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] }); }}
          criadoPor={perfil?.nome ?? "app"}
        />
      )}
      {abertaId && <DetalheTarefa id={abertaId} onFechar={() => setAbertaId(null)} />}
    </ProtecaoPacking>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Visual novo (Claude Design, Fulfillment-Tarefas e Fulfillment-Contagem, 22/out/2026).
// Só apresentação: os dados, o mover e os diálogos são os de sempre. Tokens --pm-* (.pm-ui).
// Se quebrar, a tela antiga aparece no lugar (ProtecaoPacking).

const MONO_T = "pm-mono";
const iniciais = (nome: string | null | undefined) =>
  (nome ?? "?").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().slice(0, 2).toUpperCase() || "?";
const segBtn = (on: boolean): CSSProperties => ({
  border: 0, cursor: "pointer", height: 28, padding: "0 11px", borderRadius: 6, fontSize: 12.5,
  fontWeight: on ? 600 : 500, background: on ? "var(--pm-a)" : "transparent", color: on ? "var(--pm-oa)" : "var(--pm-t2)",
});

function IcTipo({ tipo }: { tipo: Tipo }) {
  const p = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (tipo === "contagem") return <svg {...p}><rect x="8" y="2" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="M12 11h4" /><path d="M12 16h4" /><path d="M8 11h.01" /><path d="M8 16h.01" /></svg>;
  if (tipo === "organizacao") return <svg {...p}><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" /></svg>;
  return <svg {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="1.5" fill="currentColor" /></svg>;
}

function QuadroNovo({ todas, lista, carregando, erro, atualizando, filtroTipo, setFiltroTipo, filtroResp, setFiltroResp, responsaveis,
  arquivadas, setArquivadas, onAtualizar, onNova, onAbrir, onMover }: {
  todas: Tarefa[]; lista: Tarefa[]; carregando: boolean; erro: string | null; atualizando: boolean;
  filtroTipo: "todos" | Tipo; setFiltroTipo: (t: "todos" | Tipo) => void;
  filtroResp: string; setFiltroResp: (r: string) => void; responsaveis: string[];
  arquivadas: boolean; setArquivadas: (v: boolean) => void;
  onAtualizar: () => void; onNova: () => void; onAbrir: (id: string) => void; onMover: (t: Tarefa, para: Status) => void;
}) {
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<Status | null>(null);
  const [verFeitas, setVerFeitas] = useState(false);
  const abertas = (s: Status) => lista.filter((t) => t.status === s);
  const aFazer = todas.filter((t) => t.status === "a_fazer");
  const fazendo = todas.filter((t) => t.status === "fazendo");
  const atrasadas = todas.filter((t) => t.atrasada && t.status !== "feito").length;
  const feitas = todas.filter((t) => t.status === "feito").length;
  const nomesFazendo = [...new Set(fazendo.map((t) => t.responsavel).filter(Boolean) as string[])];
  const kpis = [
    { label: "A fazer", v: aFazer.length, cor: "var(--pm-t)", sub: `${aFazer.filter((t) => !t.prazo).length} sem prazo` },
    { label: "Fazendo", v: fazendo.length, cor: "var(--pm-t)", sub: nomesFazendo.length ? nomesFazendo.join(nomesFazendo.length === 2 ? " e " : ", ") : "ninguém agora" },
    { label: "Atrasadas", v: atrasadas, cor: atrasadas ? "var(--pm-r)" : "var(--pm-t)", sub: "prazo vencido" },
    { label: "Feitas", v: feitas, cor: "var(--pm-t)", sub: "concluídas, no quadro" },
  ];
  const semResp = todas.some((t) => !t.responsavel);
  const pessoas = [
    { id: "todos", nome: "Todos", ini: "Todos" },
    ...responsaveis.map((r) => ({ id: r, nome: r, ini: iniciais(r) })),
    ...(semResp ? [{ id: "_sem", nome: "Sem responsável", ini: "—" }] : []),
  ];

  const card = (t: Tarefa, idx: number) => {
    const contagem = t.tipo === "contagem";
    const total = contagem ? n(t.n_itens) : n(t.n_checklist);
    const feitos = contagem ? n(t.n_contados) : n(t.n_checklist_feitos);
    const atras = t.atrasada && t.status !== "feito";
    const prog = !total ? "" : contagem
      ? `${feitos} de ${total} SKUs contados${n(t.n_divergentes) > 0 ? ` · ${t.n_divergentes} ${n(t.n_divergentes) === 1 ? "divergência" : "divergências"}` : ""}${t.ajuste_em ? " · ajuste lançado" : ""}`
      : `${feitos} de ${total} itens do checklist`;
    return (
      <div key={t.id} draggable={!arquivadas}
        onDragStart={(e) => { e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; setDrag(t.id); }}
        onDragEnd={() => { setDrag(null); setOver(null); }}
        style={{ background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 12, boxShadow: "var(--pm-sh)", padding: 10, display: "flex", flexDirection: "column", gap: 7, cursor: arquivadas ? "default" : "grab", opacity: drag === t.id ? 0.45 : 1 }}>
        <button type="button" onClick={() => { if (!drag) onAbrir(t.id); }}
          style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer", display: "flex", flexDirection: "column", gap: 7, color: "inherit" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 24, height: 24, borderRadius: 7, background: "var(--pm-s2)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-t2)", flex: "none" }}><IcTipo tipo={t.tipo} /></span>
            <span style={{ fontSize: 11.5, color: "var(--pm-t3)", fontWeight: 500 }}>{tipoDe(t.tipo).label}</span>
            <div style={{ flex: 1 }} />
            {contagem && t.contagem_cega && <span style={{ fontSize: 10.5, fontWeight: 600, padding: "1px 6px", borderRadius: 4, border: "1px solid var(--pm-bs)", color: "var(--pm-t2)" }}>cega</span>}
          </div>
          <span style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.3, textWrap: "pretty" }}>{t.titulo}</span>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <span style={{ width: 24, height: 24, borderRadius: "50%", background: "var(--pm-s2)", border: "1px solid var(--pm-b)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, fontWeight: 600, color: "var(--pm-t2)", flex: "none" }}>{t.responsavel ? iniciais(t.responsavel) : "—"}</span>
            <span style={{ fontSize: 12, color: "var(--pm-t2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.responsavel ?? "sem responsável"}</span>
            <div style={{ flex: 1 }} />
            <span style={{ fontSize: 11.5, fontWeight: atras ? 600 : 400, color: atras ? "var(--pm-r)" : "var(--pm-t3)", whiteSpace: "nowrap" }}>
              {t.status === "feito" && t.concluido_em ? `feita ${ddmm(t.concluido_em)}` : t.prazo ? `prazo ${ddmm(t.prazo)}${atras ? " · atrasada" : ""}` : "sem prazo"}
            </span>
          </div>
          {!!total && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ height: 5, borderRadius: 3, background: "var(--pm-sk)", overflow: "hidden" }}>
                <i style={{ display: "block", height: "100%", width: `${Math.min(100, (feitos / total) * 100)}%`, background: feitos >= total ? "var(--pm-g)" : "var(--pm-a)" }} />
              </div>
              <span style={{ fontSize: 11.5, color: "var(--pm-t2)" }}>{prog}</span>
            </div>
          )}
        </button>
        {!arquivadas && (
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" onClick={() => { if (idx > 0) onMover(t, STATUS[idx - 1].id); }} disabled={idx === 0} title="Voltar etapa" aria-label="Voltar etapa"
              style={{ width: 34, height: 34, borderRadius: 8, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: idx === 0 ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", opacity: idx === 0 ? 0.4 : 1, color: "var(--pm-t2)" }}>
              <ChevronLeft className="h-4 w-4" />
            </button>
            {idx < 2 && (
              <button type="button" onClick={() => onMover(t, STATUS[idx + 1].id)}
                style={{ flex: 1, height: 34, borderRadius: 8, border: "1px solid var(--pm-bs)", background: "var(--pm-s2)", cursor: "pointer", fontSize: 12, fontWeight: 600, color: "var(--pm-t)" }}>
                {idx === 0 ? "Começar ›" : "Concluir ›"}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 12, color: "var(--pm-t)", fontSize: 13, lineHeight: 1.4, fontVariantNumeric: "tabular-nums" }}>
      {!arquivadas && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,160px),1fr))", gap: 10 }}>
          {kpis.map((k) => (
            <div key={k.label} style={{ background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)", padding: "12px 14px", display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--pm-t2)" }}>{k.label}</span>
              <span className={MONO_T} style={{ fontSize: 21, fontWeight: 600, color: carregando ? "var(--pm-t3)" : k.cor }}>{carregando ? "—" : k.v}</span>
              <span style={{ fontSize: 11.5, color: "var(--pm-t3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{k.sub}</span>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px" }}>
        <div style={{ display: "flex", gap: 2, padding: 2, background: "var(--pm-s2)", border: "1px solid var(--pm-b)", borderRadius: 8, flexWrap: "wrap" }}>
          {([["todos", "Todas"], ["contagem", "Contagem"], ["organizacao", "Organização"], ["outro", "Outra"]] as const).map(([id, nome]) => (
            <button key={id} type="button" onClick={() => setFiltroTipo(id)} style={segBtn(filtroTipo === id)}>{nome}</button>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          {pessoas.map((p) => {
            const on = filtroResp === p.id;
            return (
              <button key={p.id} type="button" onClick={() => setFiltroResp(p.id)} title={p.nome}
                style={{ height: 30, minWidth: 30, padding: "0 8px", borderRadius: 15, border: `1.5px solid ${on ? "var(--pm-a)" : "var(--pm-bs)"}`, background: on ? "var(--pm-a)" : "var(--pm-s)", cursor: "pointer", fontSize: 11.5, fontWeight: 600, color: on ? "var(--pm-oa)" : "var(--pm-t2)" }}>
                {p.ini}
              </button>
            );
          })}
        </div>
        <span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>Tarefas são do galpão: o filtro de empresa e marketplace não se aplica.</span>
        <div style={{ flex: 1 }} />
        <button type="button" onClick={() => setArquivadas(!arquivadas)}
          style={{ height: 34, padding: "0 12px", borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12.5, color: "var(--pm-t2)", display: "flex", alignItems: "center", gap: 6 }}>
          {arquivadas ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}{arquivadas ? "Voltar ao quadro" : "Arquivadas"}
        </button>
        <button type="button" onClick={onAtualizar} disabled={atualizando} title="Atualizar" aria-label="Atualizar"
          style={{ width: 34, height: 34, borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-t2)" }}>
          <RefreshCw className={cn("h-4 w-4", atualizando && "animate-spin")} />
        </button>
        <button type="button" onClick={onNova}
          style={{ display: "flex", alignItems: "center", gap: 6, height: 34, padding: "0 14px", borderRadius: 9, border: 0, background: "var(--pm-a)", color: "var(--pm-oa)", cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
          <Plus className="h-4 w-4" /> Nova tarefa
        </button>
      </div>

      {erro ? (
        <div style={{ padding: 14, borderRadius: 12, background: "var(--pm-rs)", color: "var(--pm-r)", fontSize: 12.5, fontWeight: 500 }}>{erro}</div>
      ) : carregando ? (
        <div style={{ height: 360, borderRadius: 14, background: "var(--pm-s2)", border: "1px solid var(--pm-b)" }} />
      ) : arquivadas ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(min(100%,280px),1fr))", gap: 10, alignItems: "start" }}>
          {lista.length === 0
            ? <span style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>Nenhuma tarefa arquivada.</span>
            : lista.map((t) => card(t, Math.max(0, STATUS.findIndex((s) => s.id === t.status))))}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,280px),1fr))", gap: 10, alignItems: "start" }}>
          {STATUS.map((s, idx) => {
            const cs = abertas(s.id);
            const ehFeito = s.id === "feito";
            const alvo = !!drag && over === s.id;
            return (
              <div key={s.id}
                onDragOver={(e) => { e.preventDefault(); if (over !== s.id) setOver(s.id); }}
                onDragLeave={() => { if (over === s.id) setOver(null); }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = e.dataTransfer.getData("text/plain") || drag;
                  setDrag(null); setOver(null);
                  const t = lista.find((x) => x.id === id);
                  if (t) onMover(t, s.id);
                }}
                style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8, borderRadius: 14, background: alvo ? "var(--pm-as)" : "var(--pm-s2)", border: `1px ${alvo ? "dashed" : "solid"} ${alvo ? "var(--pm-a)" : "var(--pm-b)"}`, minHeight: 260 }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, padding: "4px 4px 2px" }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>{s.label}</span>
                  <span className={MONO_T} style={{ fontSize: 11.5, color: "var(--pm-t2)" }}>{cs.length}</span>
                </div>
                {ehFeito ? (
                  <>
                    <button type="button" onClick={() => setVerFeitas((v) => !v)} disabled={cs.length === 0}
                      style={{ textAlign: "left", cursor: cs.length ? "pointer" : "default", padding: 10, borderRadius: 12, border: "1px dashed var(--pm-bs)", background: "transparent", display: "flex", flexDirection: "column", gap: 2, color: "inherit" }}>
                      <span className={MONO_T} style={{ fontSize: 15, fontWeight: 600 }}>{cs.length}</span>
                      <span style={{ fontSize: 11.5, color: "var(--pm-t2)" }}>{cs.length === 1 ? "tarefa feita" : "tarefas feitas"} · arraste para cá para concluir</span>
                      {cs.length > 0 && <span style={{ fontSize: 11.5, color: "var(--pm-at)", fontWeight: 600 }}>{verFeitas ? "Esconder ↑" : "Ver todas →"}</span>}
                    </button>
                    {verFeitas && cs.map((t) => card(t, idx))}
                  </>
                ) : cs.length === 0 ? (
                  <div style={{ padding: "18px 10px", borderRadius: 12, border: "1px dashed var(--pm-bs)", textAlign: "center", fontSize: 12, color: "var(--pm-t3)" }}>
                    Nenhuma tarefa{s.id === "a_fazer" ? " · clique em Nova tarefa para criar" : ""}
                  </div>
                ) : cs.map((t) => card(t, idx))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function CardTarefa({ t, corEtapa, onAbrir, onEsquerda, onDireita, onArrastar, onSoltar, arrastando }: {
  t: Tarefa; corEtapa: string; onAbrir: () => void; onEsquerda?: () => void; onDireita?: () => void;
  onArrastar?: (id: string) => void; onSoltar?: () => void; arrastando?: boolean;
}) {
  const tp = tipoDe(t.tipo);
  const contagem = t.tipo === "contagem";
  const total = contagem ? n(t.n_itens) : n(t.n_checklist);
  const feitos = contagem ? n(t.n_contados) : n(t.n_checklist_feitos);
  const atrasada = t.atrasada && t.status !== "feito";
  return (
    <div
      draggable={!!onArrastar}
      onDragStart={(ev) => { ev.dataTransfer.setData("text/plain", t.id); ev.dataTransfer.effectAllowed = "move"; onArrastar?.(t.id); }}
      onDragEnd={() => onSoltar?.()}
      onClick={onAbrir}
      className={cn("bg-card rounded-xl p-3 pl-2.5 flex flex-col gap-2 hover:bg-muted/30 transition-colors", onArrastar ? "cursor-grab" : "cursor-pointer")}
      style={{ border: "1px solid #E6E8EC", borderLeft: `4px solid ${corEtapa}`, opacity: arrastando ? 0.4 : 1, boxShadow: "0 1px 2px rgba(16,20,26,.04)" }}
    >
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full shrink-0" style={{ background: tp.cor }} />
        <span className="text-[11px] font-semibold text-[#6C7481] truncate">{tp.label}</span>
        <div className="flex-1" />
        {onArrastar && <span className="text-[#C9CFD8] text-xs tracking-tighter">⠿</span>}
      </div>
      <span className="text-[13.5px] font-semibold leading-snug">{t.titulo}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-[11.5px] font-medium px-2 py-0.5 rounded-lg bg-[#F4F5F7] text-[#4B5462]">
          <User className="h-3 w-3" />{t.responsavel ?? "sem responsável"}
        </span>
        {t.prazo && (
          <span className="inline-flex items-center gap-1 text-[11.5px] font-bold font-mono px-2 py-0.5 rounded-lg"
            style={{ background: atrasada ? "#FBEDEA" : "#F4F5F7", color: atrasada ? "#C9432F" : "#6C7481" }}>
            <CalendarClock className="h-3 w-3" />{atrasada ? "atrasada · " : ""}{ddmm(t.prazo)}
          </span>
        )}
      </div>
      {total > 0 && (
        <div className="flex flex-col gap-1">
          <span className="h-1.5 rounded-full bg-[#EEF0F3] overflow-hidden">
            <span className="block h-full rounded-full" style={{ width: `${Math.min(100, (feitos / total) * 100)}%`, background: corEtapa }} />
          </span>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {contagem ? `${feitos} de ${total} SKUs contados` : `${feitos} de ${total} itens`}
            {contagem && n(t.n_divergentes) > 0 && <span className="text-amber-700 dark:text-amber-400 font-semibold"> · {t.n_divergentes} divergência(s)</span>}
            {contagem && t.ajuste_em && <span className="text-emerald-700 dark:text-emerald-400"> · ajuste lançado</span>}
          </span>
        </div>
      )}
      {(onEsquerda || onDireita) && (
        <div className="flex justify-between border-t border-[#EEF0F3] pt-1.5 -mb-1">
          <Button variant="ghost" size="icon" className="h-7 w-7" disabled={!onEsquerda} aria-label="Voltar etapa"
            onClick={(ev) => { ev.stopPropagation(); onEsquerda?.(); }}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7" disabled={!onDireita} aria-label="Avançar etapa"
            onClick={(ev) => { ev.stopPropagation(); onDireita?.(); }}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Escolha de produtos (busca + filtros) — usada ao criar e para adicionar depois

function SeletorProdutos({ selecionados, onChange, jaNaTarefa }: {
  selecionados: Map<string, ProdutoInv>;
  onChange: (m: Map<string, ProdutoInv>) => void;
  jaNaTarefa?: Set<string>;
}) {
  const [busca, setBusca] = useState("");
  const [buscaDeb, setBuscaDeb] = useState("");
  const [forn, setForn] = useState("_todos");
  const [marca, setMarca] = useState("_todos");
  const [cat, setCat] = useState("_todos");
  const [comSaldo, setComSaldo] = useState(false);
  useEffect(() => { const t = setTimeout(() => setBuscaDeb(busca.trim()), 300); return () => clearTimeout(t); }, [busca]);

  const filtrosQ = useQuery({
    queryKey: ["fulfillment", "inv-filtros"],
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_inventario_filtros").select("campo, valor, n").order("valor");
      if (error) throw error;
      const rows = (data ?? []) as { campo: string; valor: string; n: number }[];
      return {
        fornecedor: rows.filter((r) => r.campo === "fornecedor"),
        marca: rows.filter((r) => r.campo === "marca"),
        categoria: rows.filter((r) => r.campo === "categoria"),
      };
    },
  });

  const algumFiltro = buscaDeb.length >= 2 || forn !== "_todos" || marca !== "_todos" || cat !== "_todos";
  const LIMITE = 300;
  const prodQ = useQuery({
    queryKey: ["fulfillment", "inv-produtos", buscaDeb, forn, marca, cat, comSaldo],
    enabled: algumFiltro,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<ProdutoInv[]> => {
      let qq = supabaseExternal.from("view_inventario_produtos").select("sku, nome, fornecedor, marca, categoria, foto, saldo_geral")
        .eq("tipo", "S"); // contagem só de produto simples (o pai de variações não tem estoque próprio)
      if (forn !== "_todos") qq = qq.eq("fornecedor", forn);
      if (marca !== "_todos") qq = qq.eq("marca", marca);
      if (cat !== "_todos") qq = qq.eq("categoria", cat);
      if (comSaldo) qq = qq.gt("saldo_geral", 0);
      if (buscaDeb.length >= 2) {
        const termo = buscaDeb.replace(/[%,()]/g, " ").trim();
        qq = qq.or(`nome.ilike.%${termo}%,sku.ilike.%${termo}%`);
      }
      const { data, error } = await qq.order("nome").limit(LIMITE + 1);
      if (error) throw error;
      return (data ?? []) as ProdutoInv[];
    },
  });
  const resultados = (prodQ.data ?? []).slice(0, LIMITE);
  const disponiveis = resultados.filter((p) => !jaNaTarefa?.has(p.sku));
  const todosMarcados = disponiveis.length > 0 && disponiveis.every((p) => selecionados.has(p.sku));

  function alternar(p: ProdutoInv) {
    const m = new Map(selecionados);
    if (m.has(p.sku)) m.delete(p.sku); else m.set(p.sku, p);
    onChange(m);
  }
  function alternarTodos() {
    const m = new Map(selecionados);
    if (todosMarcados) disponiveis.forEach((p) => m.delete(p.sku));
    else disponiveis.forEach((p) => m.set(p.sku, p));
    onChange(m);
  }

  const SelFiltro = ({ valor, set, rotulo, itens }: {
    valor: string; set: (v: string) => void; rotulo: string; itens: { valor: string; n: number }[] | undefined;
  }) => (
    <Select value={valor} onValueChange={set}>
      <SelectTrigger className="h-9 bg-card"><SelectValue placeholder={rotulo} /></SelectTrigger>
      <SelectContent className="max-h-72">
        <SelectItem value="_todos">{rotulo}: todos</SelectItem>
        {(itens ?? []).map((i) => <SelectItem key={i.valor} value={i.valor}>{i.valor} ({i.n})</SelectItem>)}
      </SelectContent>
    </Select>
  );

  return (
    <div className="flex flex-col gap-3 min-w-0">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative sm:col-span-2 lg:col-span-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar nome ou SKU…" className="pl-8 h-9 bg-card" />
        </div>
        <SelFiltro valor={forn} set={setForn} rotulo="Fornecedor" itens={filtrosQ.data?.fornecedor} />
        <SelFiltro valor={marca} set={setMarca} rotulo="Marca" itens={filtrosQ.data?.marca} />
        <SelFiltro valor={cat} set={setCat} rotulo="Categoria" itens={filtrosQ.data?.categoria} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={comSaldo} onCheckedChange={setComSaldo} /> Só com saldo no depósito Geral
        </label>
        {algumFiltro && disponiveis.length > 0 && (
          <Button variant="outline" size="sm" onClick={alternarTodos}>
            {todosMarcados ? "Desmarcar os filtrados" : `Selecionar os ${disponiveis.length} filtrados`}
          </Button>
        )}
      </div>

      <div className="rounded-lg border min-h-[240px] max-h-[60vh] overflow-y-auto divide-y bg-card">
        {!algumFiltro ? (
          <div className="p-4 text-sm text-muted-foreground">Escolha um fornecedor, marca ou categoria, ou busque pelo nome/SKU. Só aparecem produtos simples.</div>
        ) : prodQ.isLoading ? (
          <div className="p-4 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Buscando…</div>
        ) : prodQ.error ? (
          <div className="p-4 text-sm text-destructive">{(prodQ.error as Error).message}</div>
        ) : resultados.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">Nenhum produto com esses filtros.</div>
        ) : resultados.map((p) => {
          const ja = jaNaTarefa?.has(p.sku);
          return (
            <label key={p.sku} className={cn("flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-muted/40", ja && "opacity-50 cursor-default")}>
              <Checkbox checked={ja || selecionados.has(p.sku)} disabled={ja} onCheckedChange={() => alternar(p)} />
              <Foto url={p.foto} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm truncate" title={p.nome ?? ""}>{p.nome ?? "—"}</span>
                <span className="block text-[11px] text-muted-foreground truncate">
                  <span className="font-mono">{p.sku}</span>{p.fornecedor ? ` · ${p.fornecedor}` : ""}{ja ? " · já está na tarefa" : ""}
                </span>
              </span>
              <span className="text-xs tabular-nums text-muted-foreground whitespace-nowrap" title="Saldo no depósito Geral (espelho do Tiny)">
                Geral {fmtQtd(p.saldo_geral)}
              </span>
            </label>
          );
        })}
      </div>
      {(prodQ.data?.length ?? 0) > LIMITE && (
        <div className="text-[11px] text-muted-foreground">Mostrando os primeiros {LIMITE}. Refine a busca para ver o resto.</div>
      )}
      {selecionados.size > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold">{selecionados.size} selecionado(s):</span>
          {[...selecionados.values()].slice(0, 12).map((p) => (
            <Badge key={p.sku} variant="secondary" className="gap-1 font-mono text-[11px]">
              {p.sku}
              <button type="button" onClick={() => alternar(p)} aria-label={`Tirar ${p.sku}`}><X className="h-3 w-3" /></button>
            </Badge>
          ))}
          {selecionados.size > 12 && <span className="text-xs text-muted-foreground">+{selecionados.size - 12}</span>}
          <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => onChange(new Map())}>limpar</Button>
        </div>
      )}
    </div>
  );
}

async function inserirItens(tarefaId: string, produtos: ProdutoInv[], ordemInicial = 0) {
  const linhas = produtos.map((p, i) => ({
    tarefa_id: tarefaId, sku: p.sku, nome: p.nome, fornecedor: p.fornecedor,
    qtd_sistema: p.saldo_geral, ordem: ordemInicial + i,
  }));
  for (let i = 0; i < linhas.length; i += 500) {
    const { error } = await supabaseExternal.from("fulfillment_tarefa_itens").insert(linhas.slice(i, i + 500));
    if (error) throw error;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Nova tarefa

function EditorChecklist({ itens, onChange }: { itens: ChecklistItem[]; onChange: (c: ChecklistItem[]) => void }) {
  const [novo, setNovo] = useState("");
  function add() {
    const t = novo.trim();
    if (!t) return;
    onChange([...itens, { texto: t, feito: false }]);
    setNovo("");
  }
  return (
    <div className="flex flex-col gap-1.5">
      {itens.map((c, i) => (
        <div key={i} className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5">
          <Checkbox checked={c.feito} onCheckedChange={(v) => onChange(itens.map((x, j) => (j === i ? { ...x, feito: !!v } : x)))} />
          <span className={cn("flex-1 text-sm", c.feito && "line-through text-muted-foreground")}>{c.texto}</span>
          <button type="button" onClick={() => onChange(itens.filter((_, j) => j !== i))} aria-label="Remover item" className="text-muted-foreground hover:text-destructive">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <Input value={novo} onChange={(e) => setNovo(e.target.value)} placeholder="Novo item (ex.: etiquetar a prateleira B)"
          className="h-9 bg-card" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button type="button" variant="outline" size="sm" onClick={add} className="h-9"><Plus className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Peças comuns dos dois diálogos (03/dez/2026): pessoa por botão, área e atalhos de prazo

/** O que o quadro já sabe ao abrir "Nova tarefa" (pessoa da raia, lembrete pessoal, área do Fulfillment…). */
export interface InicialTarefa { tipo?: Tipo; resp?: string | null; area?: string | null; privada?: boolean; euId?: string | null }

function EscolhaPessoa({ equipe, valor, onChange, euId }: { equipe: MembroEquipe[]; valor: string; onChange: (id: string) => void; euId?: string | null }) {
  const pessoas = equipe.filter((m) => m.id !== ID_EQUIPE);
  const ordenadas = euId ? [...pessoas.filter((m) => m.id === euId), ...pessoas.filter((m) => m.id !== euId)] : pessoas;
  const botao = (id: string, rotulo: string, ini: string, cor: { bg: string; fg: string }) => (
    <button key={id} type="button" aria-pressed={valor === id} onClick={() => onChange(id)}
      className={cn("inline-flex items-center gap-2 h-10 rounded-full border pl-1.5 pr-3.5 text-sm font-semibold",
        valor === id ? "border-primary bg-primary/10 text-primary" : "bg-card hover:bg-muted/50")}>
      <span aria-hidden="true" className="inline-grid place-items-center rounded-full text-[11px] font-bold" style={{ width: 28, height: 28, background: cor.bg, color: cor.fg }}>{ini}</span>
      {rotulo}
    </button>
  );
  return (
    <div className="flex flex-wrap gap-2">
      {ordenadas.map((m) => botao(m.id, m.id === euId ? "Eu" : m.nome, iniciais(m.nome), corPessoa(m.id, equipe)))}
      {botao("_sem", "Qualquer um da equipe", "EQ", corPessoa(null, equipe))}
    </div>
  );
}

const chipCls = (on: boolean) => cn("inline-flex items-center gap-1.5 h-8 rounded-full border px-3 text-[13px] font-medium whitespace-nowrap",
  on ? "border-primary bg-primary/10 text-primary" : "bg-card hover:bg-muted/50");

function AtalhosPrazo({ valor, onChange }: { valor: string; onChange: (iso: string) => void }) {
  const hoje = hojeSP();
  const atalhos: Array<[string, string]> = [["Sem prazo", ""], ["Hoje", hoje], ["Amanhã", somaDias(hoje, 1)], ["Sexta", sextaSP()]];
  const vistos = new Set<string>();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {atalhos.filter(([, iso]) => (vistos.has(iso) ? false : (vistos.add(iso), true))).map(([nome, iso]) => (
        <button key={nome} type="button" aria-pressed={valor === iso} className={chipCls(valor === iso)} onClick={() => onChange(iso)}>{nome}</button>
      ))}
      <Input type="date" value={valor} onChange={(e) => onChange(e.target.value)} className="h-8 w-[150px] bg-card" aria-label="Escolher data" />
    </div>
  );
}

function EscolhaArea({ valor, onChange }: { valor: string; onChange: (a: string) => void }) {
  const fora = !!valor && !AREAS_PADRAO.includes(valor);
  const [outra, setOutra] = useState(fora);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {AREAS_PADRAO.map((a) => (
        <button key={a} type="button" aria-pressed={valor === a} className={chipCls(valor === a)}
          onClick={() => { setOutra(false); onChange(valor === a ? "" : a); }}>{a}</button>
      ))}
      {outra ? (
        <Input autoFocus value={fora ? valor : ""} onChange={(e) => onChange(e.target.value)} maxLength={40} placeholder="Nome da área" className="h-8 w-[170px] bg-card" aria-label="Outra área" />
      ) : (
        <button type="button" className={chipCls(false)} onClick={() => { setOutra(true); onChange(""); }}><Plus className="h-3.5 w-3.5" /> Outra</button>
      )}
    </div>
  );
}

function Marca({ id, titulo, dica, checked, onChange }: { id: string; titulo: string; dica: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2.5 py-1.5 cursor-pointer">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(!!v)} className="mt-0.5" />
      <span className="flex flex-col">
        <span className="text-sm font-semibold">{titulo}</span>
        <span className="text-xs text-muted-foreground">{dica}</span>
      </span>
    </label>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Nova tarefa

export function NovaTarefa({ onFechar, onCriada, criadoPor, inicial }: { onFechar: () => void; onCriada: (id: string, tipo: Tipo) => void; criadoPor: string; inicial?: InicialTarefa }) {
  const equipeQ = useEquipeTarefas();
  const equipe = equipeQ.data ?? [];
  const esquema = useEsquemaTarefas();
  const { user } = useAuth();
  const [tipo, setTipo] = useState<Tipo>(inicial?.tipo ?? "contagem");
  const [titulo, setTitulo] = useState("");
  const [descricao, setDescricao] = useState("");
  const [resp, setResp] = useState(inicial?.resp ?? "_sem");
  const [prazo, setPrazo] = useState("");
  const [area, setArea] = useState(inicial?.area ?? "");
  const [urgente, setUrgente] = useState(false);
  const [privada, setPrivada] = useState(!!inicial?.privada);
  const [avisarDiscord, setAvisarDiscord] = useState(true);
  const [cega, setCega] = useState(true);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [selecionados, setSelecionados] = useState<Map<string, ProdutoInv>>(new Map());
  const [fotos, setFotos] = useState<File[]>([]);
  const [salvando, setSalvando] = useState(false);
  const podePrivada = esquema && !!user?.id && tipo !== "contagem";

  // título sugerido para a contagem: o fornecedor dominante da seleção
  const sugestao = useMemo(() => {
    if (tipo !== "contagem" || selecionados.size === 0) return "";
    const cont = new Map<string, number>();
    for (const p of selecionados.values()) if (p.fornecedor) cont.set(p.fornecedor, (cont.get(p.fornecedor) ?? 0) + 1);
    const top = [...cont.entries()].sort((a, b) => b[1] - a[1])[0];
    const base = top && top[1] === selecionados.size ? top[0].split(" ").slice(0, 3).join(" ") : `${selecionados.size} SKUs`;
    return `Contagem — ${base} · ${ddmm(hojeSP())}`;
  }, [tipo, selecionados]);

  async function salvar() {
    const tituloFinal = (titulo.trim() || sugestao).trim();
    if (!tituloFinal) { toast.error("Escreva o que precisa ser feito"); return; }
    if (tipo === "contagem" && selecionados.size === 0) { toast.error("Escolha ao menos um produto para contar"); return; }
    setSalvando(true);
    try {
      const ehPrivada = podePrivada && privada;
      const respFinal = ehPrivada ? (inicial?.euId ?? null) : resp === "_sem" ? null : resp;
      const membro = equipe.find((m) => m.id === respFinal);
      const novos = esquema
        ? { area: area.trim() || (tipo !== "outro" ? "Galpão" : null), urgente, privada_de: ehPrivada ? user!.id : null, solicitante_id: inicial?.euId ?? null }
        : {};
      const { data, error } = await supabaseExternal.from("fulfillment_tarefas").insert({
        tipo, titulo: tituloFinal, descricao: descricao.trim() || null,
        responsavel_id: membro?.id ?? null, responsavel: membro?.nome ?? null,
        prazo: prazo || null, checklist: tipo === "contagem" ? [] : checklist, contagem_cega: cega,
        criado_por: criadoPor, ...novos,
      }).select("id").single();
      if (error) throw error;
      const id = (data as { id: string }).id;
      if (tipo === "contagem") {
        try { await inserirItens(id, [...selecionados.values()]); }
        catch (e) {
          await supabaseExternal.from("fulfillment_tarefas").delete().eq("id", id);
          throw e;
        }
      }
      if (fotos.length) {
        // a tarefa já existe: falha na foto não desfaz a tarefa, só avisa
        try { await enviarFotosTarefa(id, fotos, criadoPor); }
        catch (e) { toast.warning("Tarefa criada, mas alguma foto não subiu", { description: (e as Error).message }); }
      }
      if (!ehPrivada && avisarDiscord) avisar(id, "criada");
      toast.success(ehPrivada ? "Lembrete criado" : "Tarefa criada", { description: !ehPrivada && membro ? `Com ${membro.nome}` : undefined });
      onCriada(id, tipo);
    } catch (e) {
      toast.error("Não foi possível criar a tarefa", { description: (e as Error).message });
    } finally {
      setSalvando(false);
    }
  }

  const rotulo = "text-xs font-semibold text-muted-foreground";
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onFechar(); }}>
      <DialogContent className={cn("w-[calc(100vw-1.5rem)] max-h-[94vh] overflow-y-auto overflow-x-hidden grid-cols-[minmax(0,1fr)]", tipo === "contagem" ? "max-w-6xl" : "max-w-2xl")}>
        <DialogHeader>
          <DialogTitle>Nova tarefa</DialogTitle>
          <DialogDescription>Aparece no quadro de quem recebe e no quadro da empresa.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 min-w-0">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="nt-titulo" className={rotulo}>O que precisa ser feito</label>
            <Input id="nt-titulo" autoFocus value={titulo} onChange={(e) => setTitulo(e.target.value)} className="h-11 bg-card text-[15px]"
              placeholder={sugestao || (tipo === "organizacao" ? "Ex.: reorganizar a prateleira B" : tipo === "contagem" ? "Título da contagem" : "Ex.: comprar fita adesiva transparente")} />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className={rotulo}>Tipo</span>
            <div className="flex flex-wrap gap-2">
              {([["outro", "Tarefa"], ["contagem", "Contagem de estoque"], ["organizacao", "Organização"]] as const).map(([id, nome]) => (
                <button key={id} type="button" aria-pressed={tipo === id} className={chipCls(tipo === id)} onClick={() => setTipo(id)}>
                  {id === "contagem" ? <ClipboardCheck className="h-3.5 w-3.5" /> : id === "organizacao" ? <ListChecks className="h-3.5 w-3.5" /> : <ClipboardList className="h-3.5 w-3.5" />}
                  {nome}
                </button>
              ))}
            </div>
          </div>

          {!(podePrivada && privada) && (
            <div className="flex flex-col gap-1.5">
              <span className={rotulo}>Para quem</span>
              <EscolhaPessoa equipe={equipe} valor={resp} onChange={setResp} euId={inicial?.euId} />
            </div>
          )}

          {esquema && (
            <div className="flex flex-col gap-1.5">
              <span className={rotulo}>Área{tipo !== "outro" && !area ? " (sem escolher, fica Galpão)" : ""}</span>
              <EscolhaArea valor={area} onChange={setArea} />
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <span className={rotulo}>Prazo</span>
            <AtalhosPrazo valor={prazo} onChange={setPrazo} />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="nt-desc" className={rotulo}>Descrição (opcional)</label>
            <Textarea id="nt-desc" value={descricao} onChange={(e) => setDescricao(e.target.value)} rows={2} className="bg-card"
              placeholder={tipo === "contagem" ? "Ex.: contar só a prateleira do galpão de cima" : "Detalhes, quantidade, modelo, onde comprar…"} />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className={rotulo}>Fotos (opcional)</span>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm cursor-pointer hover:bg-muted/50">
                <Camera className="h-4 w-4" /> Tirar foto
                <input type="file" accept="image/*" capture="environment" className="hidden"
                  onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; setFotos((x) => [...x, ...f]); }} />
              </label>
              <label className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm cursor-pointer hover:bg-muted/50">
                <ImagePlus className="h-4 w-4" /> Escolher fotos
                <input type="file" accept="image/*" multiple className="hidden"
                  onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; setFotos((x) => [...x, ...f]); }} />
              </label>
              {fotos.map((f, i) => (
                <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-xs max-w-[180px]">
                  <span className="truncate">{f.name}</span>
                  <button type="button" className="text-muted-foreground hover:text-foreground" title="Tirar" onClick={() => setFotos((x) => x.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button>
                </span>
              ))}
            </div>
          </div>

          {tipo === "contagem" ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-sm font-semibold">Produtos a contar</span>
                <label className="flex items-center gap-2 text-xs text-muted-foreground" title="Quem conta não vê o saldo do sistema — evita contar 'para bater'">
                  <Switch checked={cega} onCheckedChange={setCega} /> Contagem cega (esconde o saldo do sistema)
                </label>
              </div>
              <SeletorProdutos selecionados={selecionados} onChange={setSelecionados} />
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-semibold">Lista de passos (opcional)</span>
              <EditorChecklist itens={checklist} onChange={setChecklist} />
            </div>
          )}

          <div className="flex flex-col border-t pt-2">
            {esquema && <Marca id="nt-urg" titulo="Urgente" dica="Sobe para o topo do quadro de quem recebe." checked={urgente} onChange={setUrgente} />}
            {podePrivada && <Marca id="nt-priv" titulo="Só eu vejo" dica="Lembrete pessoal: não aparece no quadro da empresa nem avisa ninguém." checked={privada} onChange={setPrivada} />}
            {!(podePrivada && privada) && <Marca id="nt-disc" titulo="Avisar no Discord" dica="Marca a pessoa no canal da equipe." checked={avisarDiscord} onChange={setAvisarDiscord} />}
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onFechar}>Cancelar</Button>
          <Button onClick={() => void salvar()} disabled={salvando} className="gap-1.5">
            {salvando && <Loader2 className="h-4 w-4 animate-spin" />}
            Criar tarefa{tipo === "contagem" && selecionados.size > 0 ? ` (${selecionados.size} SKUs)` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Detalhe da tarefa

export function DetalheTarefa({ id, onFechar, euId, euNome }: { id: string; onFechar: () => void; euId?: string | null; euNome?: string }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const { user } = useAuth();
  const equipeQ = useEquipeTarefas();
  const equipe = equipeQ.data ?? [];
  const esquema = useEsquemaTarefas();
  const quem = euNome ?? perfil?.nome ?? "app";
  const [confirmarConcluir, setConfirmarConcluir] = useState(false);
  const [confirmarExcluir, setConfirmarExcluir] = useState(false);
  const [editandoTitulo, setEditandoTitulo] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const tQ = useQuery({
    queryKey: ["fulfillment", "tarefa", id],
    queryFn: async (): Promise<Tarefa | null> => {
      const { data, error } = await supabaseExternal.from("view_fulfillment_tarefas").select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data as Tarefa | null;
    },
  });
  const t = tQ.data;

  function recarregar() {
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefa", id] });
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] });
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefa-itens", id] });
  }

  async function atualizar(campos: Record<string, unknown>, msg?: string) {
    setSalvando(true);
    const { error } = await supabaseExternal.from("fulfillment_tarefas").update({ ...campos, atualizado_em: new Date().toISOString() }).eq("id", id);
    setSalvando(false);
    if (error) { toast.error("Não foi possível salvar", { description: error.message }); return false; }
    if (msg) toast.success(msg);
    recarregar();
    return true;
  }

  async function concluir() {
    setConfirmarConcluir(false);
    const ok = await atualizar({ status: "feito", concluido_em: new Date().toISOString(), concluido_por: quem }, "Tarefa concluída");
    if (ok && !t?.privada_de) avisar(id, "concluida");
  }

  async function excluir() {
    setConfirmarExcluir(false);
    const { error } = await supabaseExternal.from("fulfillment_tarefas").delete().eq("id", id);
    if (error) { toast.error("Não foi possível excluir", { description: error.message }); return; }
    void apagarFotosTarefa(id).catch(() => { /* melhor-esforço */ });
    toast.success("Tarefa excluída");
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] });
    onFechar();
  }

  const faltaContar = t?.tipo === "contagem" ? n(t.n_itens) - n(t.n_contados) : 0;
  const pediu = t ? solicitanteDe(t, equipe) : null;
  const hoje = hojeSP();
  const rotulo = "text-[11px] font-medium text-muted-foreground";
  const areas = t?.area && !AREAS_PADRAO.includes(t.area) ? [...AREAS_PADRAO, t.area] : AREAS_PADRAO;

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onFechar(); }}>
      <DialogContent className={cn("w-[calc(100vw-1rem)] max-h-[94vh] overflow-y-auto p-4 sm:p-6", t?.tipo === "contagem" ? "max-w-4xl" : "max-w-2xl")}>
        {!t ? (
          <div className="py-10 flex justify-center text-muted-foreground">
            <DialogTitle className="sr-only">Tarefa</DialogTitle>
            {tQ.isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : "Tarefa não encontrada."}
          </div>
        ) : (
          <>
            <DialogHeader className="text-left">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={cn("text-[10.5px] font-semibold px-2 py-0.5 rounded-full", tipoDe(t.tipo).cls)}>{tipoDe(t.tipo).label}</span>
                {t.urgente && <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300">Urgente</span>}
                {t.privada_de && <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold px-2 py-0.5 rounded-full bg-muted text-muted-foreground"><Lock className="h-3 w-3" /> Só eu vejo</span>}
              </div>
              {editandoTitulo && <DialogTitle className="sr-only">{t.titulo}</DialogTitle>}
              {editandoTitulo ? (
                <Input autoFocus defaultValue={t.titulo} maxLength={200} className="h-10 text-base font-semibold" aria-label="Título da tarefa"
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditandoTitulo(false); }}
                  onBlur={(e) => { const v = e.target.value.trim(); setEditandoTitulo(false); if (v && v !== t.titulo) void atualizar({ titulo: v }); }} />
              ) : (
                <DialogTitle className="text-lg leading-snug pr-6 flex items-start gap-2">
                  <span>{t.titulo}</span>
                  <button type="button" className="mt-1 text-muted-foreground hover:text-foreground shrink-0" aria-label="Editar o título" onClick={() => setEditandoTitulo(true)}><Pencil className="h-3.5 w-3.5" /></button>
                </DialogTitle>
              )}
              <DialogDescription>
                {pediu ? `Pedido por ${pediu.nome}` : `Criada por ${t.criado_por ?? "—"}`} em {new Date(t.criado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                {t.concluido_em ? ` · concluída por ${t.concluido_por ?? "—"}` : ""}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-wrap gap-2">
              {t.status === "a_fazer" && (
                <Button size="sm" variant="outline" disabled={salvando} onClick={() => void atualizar({ status: "fazendo", iniciado_em: new Date().toISOString() }, "Tarefa iniciada")}>Começar</Button>
              )}
              {t.status === "fazendo" && (
                <Button size="sm" variant="ghost" disabled={salvando} onClick={() => void atualizar({ status: "a_fazer" }, "Voltou para A fazer")}>Voltar para A fazer</Button>
              )}
              {t.status !== "feito" ? (
                <Button size="sm" disabled={salvando} className="gap-1.5" onClick={() => setConfirmarConcluir(true)}><Check className="h-4 w-4" /> Concluir</Button>
              ) : (
                <Button size="sm" variant="outline" disabled={salvando} onClick={() => void atualizar({ status: "fazendo", concluido_em: null, concluido_por: null }, "Tarefa reaberta")}>Reabrir</Button>
              )}
              <div className="flex-1" />
              {t.arquivado_em ? (
                <Button size="sm" variant="ghost" className="gap-1.5" onClick={() => void atualizar({ arquivado_em: null, arquivado_por: null }, "Tarefa voltou ao quadro")}><ArchiveRestore className="h-4 w-4" /> Desarquivar</Button>
              ) : (
                <Button size="sm" variant="ghost" className="gap-1.5" onClick={async () => { if (await atualizar({ arquivado_em: new Date().toISOString(), arquivado_por: quem }, "Tarefa arquivada")) onFechar(); }}><Archive className="h-4 w-4" /> Arquivar</Button>
              )}
              <Button size="sm" variant="ghost" className="gap-1.5 text-destructive hover:text-destructive" aria-label="Excluir a tarefa" onClick={() => setConfirmarExcluir(true)}><Trash2 className="h-4 w-4" /></Button>
            </div>

            <div className="flex flex-wrap items-end gap-x-4 gap-y-3 rounded-lg border bg-muted/30 px-3 py-3">
              {!t.privada_de && (
                <div className="flex flex-col gap-1">
                  <span className={rotulo}>Com quem</span>
                  <Select value={t.responsavel_id ?? "_sem"} onValueChange={(v) => {
                    const m = equipe.find((x) => x.id === v);
                    void atualizar({ responsavel_id: m?.id ?? null, responsavel: m?.nome ?? null }, m ? `Passada para ${m.nome}` : "Ficou sem dono");
                  }}>
                    <SelectTrigger className="h-9 w-[190px] bg-card"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_sem">Qualquer um da equipe</SelectItem>
                      {equipe.filter((m) => m.id !== ID_EQUIPE).map((m) => <SelectItem key={m.id} value={m.id}>{m.id === euId ? `${m.nome} (eu)` : m.nome}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {esquema && (
                <div className="flex flex-col gap-1">
                  <span className={rotulo}>Área</span>
                  <Select value={t.area ?? "_sem"} onValueChange={(v) => void atualizar({ area: v === "_sem" ? null : v })}>
                    <SelectTrigger className="h-9 w-[190px] bg-card"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_sem">Sem área</SelectItem>
                      {areas.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="flex flex-col gap-1">
                <span className={rotulo}>Prazo</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input key={t.prazo ?? "sem"} type="date" className={cn("h-9 w-[150px] bg-card", t.atrasada && "border-red-400 text-red-700 dark:text-red-400")}
                    defaultValue={t.prazo ?? ""} onBlur={(e) => { if ((e.target.value || null) !== t.prazo) void atualizar({ prazo: e.target.value || null }); }} />
                  {([["Hoje", hoje], ["Amanhã", somaDias(hoje, 1)], ["Sexta", sextaSP()]] as Array<[string, string]>).map(([nome, iso]) => (
                    <button key={nome} type="button" className={chipCls(t.prazo === iso)} onClick={() => void atualizar({ prazo: iso })}>{nome}</button>
                  ))}
                  {t.prazo && <button type="button" className={chipCls(false)} onClick={() => void atualizar({ prazo: null })}>Tirar prazo</button>}
                </div>
              </div>
              {esquema && (
                <label className="flex items-center gap-2 h-9 text-sm">
                  <Switch checked={!!t.urgente} onCheckedChange={(v) => void atualizar({ urgente: v })} /> Urgente
                </label>
              )}
              {esquema && t.tipo !== "contagem" && user?.id && (!t.privada_de || t.privada_de === user.id) && (
                <label className="flex items-center gap-2 h-9 text-sm" title="Lembrete pessoal: some do quadro da empresa">
                  <Switch checked={!!t.privada_de} onCheckedChange={(v) => void atualizar({ privada_de: v ? user.id : null }, v ? "Agora só você vê" : "Voltou para o quadro da empresa")} /> Só eu vejo
                </label>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="dt-desc" className={rotulo}>Descrição</label>
              <Textarea id="dt-desc" key={`d-${t.id}-${t.descricao ?? ""}`} defaultValue={t.descricao ?? ""} rows={t.descricao ? Math.min(6, t.descricao.split("\n").length + 1) : 2} className="bg-card"
                placeholder="Detalhes, quantidade, modelo, onde comprar…"
                onBlur={(e) => { const v = e.target.value.trim() || null; if (v !== (t.descricao ?? null)) void atualizar({ descricao: v }); }} />
            </div>

            {t.tipo === "contagem" ? (
              <Contagem tarefa={t} onMudou={recarregar} />
            ) : (
              <div className="flex flex-col gap-2">
                <span className="text-sm font-semibold">Lista de passos</span>
                <EditorChecklist itens={t.checklist ?? []} onChange={(c) => void atualizar({ checklist: c })} />
              </div>
            )}

            <FotosTarefa tarefaId={t.id} autor={quem} />

            {esquema && <ConversaTarefa tarefa={t} equipe={equipe} euId={euId ?? null} euNome={quem} userId={user?.id ?? null} />}

            <AlertDialog open={confirmarConcluir} onOpenChange={setConfirmarConcluir}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Concluir a tarefa?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t.tipo === "contagem" && faltaContar > 0
                      ? `Ainda faltam ${faltaContar} SKU(s) sem contagem — eles ficam de fora do ajuste. `
                      : ""}
                    {t.tipo === "contagem"
                      ? "Concluir NÃO mexe no Tiny: o ajuste de estoque é um passo separado, com prévia, mais abaixo. "
                      : ""}
                    {t.privada_de ? "" : "Um aviso vai para o Discord."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Voltar</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void concluir()}>Concluir</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <AlertDialog open={confirmarExcluir} onOpenChange={setConfirmarExcluir}>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Excluir a tarefa?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Apaga a tarefa, as contagens, a conversa e as fotos dela. Não desfaz ajuste já lançado no Tiny. Para só tirar do quadro, use Arquivar.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Voltar</AlertDialogCancel>
                  <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => void excluir()}>Excluir</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Contagem

type FiltroItens = "todos" | "faltam" | "divergentes";

function Contagem({ tarefa, onMudou }: { tarefa: Tarefa; onMudou: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const [cega, setCega] = useState(tarefa.contagem_cega);
  const [filtro, setFiltro] = useState<FiltroItens>(tarefa.status === "feito" ? "todos" : "faltam");
  // no filtro "Faltam", o item que acabou de ser contado fica na tela até ir ao próximo
  const [recente, setRecente] = useState<number | null>(null);
  const [busca, setBusca] = useState("");
  const [adicionar, setAdicionar] = useState(false);
  const [novos, setNovos] = useState<Map<string, ProdutoInv>>(new Map());
  const [ajuste, setAjuste] = useState(false);
  const inputs = useRef(new Map<number, HTMLInputElement>());

  const itensQ = useQuery({
    queryKey: ["fulfillment", "tarefa-itens", tarefa.id],
    queryFn: async (): Promise<ItemTarefa[]> => {
      const { data, error } = await supabaseExternal.from("view_fulfillment_tarefa_itens").select("*")
        .eq("tarefa_id", tarefa.id).order("ordem").order("id").limit(2000);
      if (error) throw error;
      return (data ?? []) as ItemTarefa[];
    },
  });
  const itens = itensQ.data ?? [];
  const termo = busca.trim().toLowerCase();
  const visiveis = itens.filter((i) =>
    (filtro === "todos" || (filtro === "faltam" ? i.qtd_contada == null : i.diferenca != null && i.diferenca !== 0)) &&
    (!termo || i.sku.toLowerCase().includes(termo) || (i.nome ?? "").toLowerCase().includes(termo)),
  );
  const mostrarSistema = !cega || tarefa.status === "feito";

  async function salvarContagem(item: ItemTarefa, valor: string) {
    const txt = valor.trim().replace(",", ".");
    const nova = txt === "" ? null : Number(txt);
    if (nova != null && (!Number.isFinite(nova) || nova < 0)) { toast.error("Quantidade inválida"); return; }
    if (nova === item.qtd_contada) return;
    const { error } = await supabaseExternal.from("fulfillment_tarefa_itens").update({
      qtd_contada: nova, contado_em: nova == null ? null : new Date().toISOString(), contado_por: nova == null ? null : (perfil?.nome ?? "app"),
    }).eq("id", item.id);
    if (error) { toast.error("Não salvou a contagem", { description: error.message }); return; }
    // otimista na lista; o resto (contadores do card) recarrega em segundo plano
    qc.setQueryData<ItemTarefa[]>(["fulfillment", "tarefa-itens", tarefa.id], (old) => (old ?? []).map((x) => x.id === item.id
      ? { ...x, qtd_contada: nova, diferenca: nova == null || x.qtd_sistema == null ? null : nova - x.qtd_sistema }
      : x));
    if (tarefa.status === "a_fazer") {
      await supabaseExternal.from("fulfillment_tarefas").update({ status: "fazendo", iniciado_em: new Date().toISOString() }).eq("id", tarefa.id);
    }
    onMudou();
  }

  function proximo(idx: number) {
    const prox = visiveis[idx + 1];
    if (prox) inputs.current.get(prox.id)?.focus();
  }

  async function adicionarProdutos() {
    try {
      await inserirItens(tarefa.id, [...novos.values()], (itens.at(-1)?.ordem ?? 0) + 1);
      toast.success(`${novos.size} produto(s) adicionado(s)`);
      setNovos(new Map());
      setAdicionar(false);
      void itensQ.refetch();
      onMudou();
    } catch (e) { toast.error("Não foi possível adicionar", { description: (e as Error).message }); }
  }

  async function removerItem(item: ItemTarefa) {
    const { error } = await supabaseExternal.from("fulfillment_tarefa_itens").delete().eq("id", item.id);
    if (error) { toast.error("Não foi possível remover", { description: error.message }); return; }
    void itensQ.refetch();
    onMudou();
  }

  async function alternarCega(v: boolean) {
    setCega(v);
    await supabaseExternal.from("fulfillment_tarefas").update({ contagem_cega: v }).eq("id", tarefa.id);
  }

  const contados = itens.filter((i) => i.qtd_contada != null).length;

  // ── visual novo (design "Contagem"): cartões grandes para o celular, Enter vai ao próximo
  const faltam = itens.length - contados;
  const nDiv = itens.filter((i) => i.diferenca != null && i.diferenca !== 0).length;
  const visNovo = itens.filter((i) =>
    (filtro === "todos" || (filtro === "faltam" ? i.qtd_contada == null || i.id === recente : i.diferenca != null && i.diferenca !== 0)) &&
    (!termo || i.sku.toLowerCase().includes(termo) || (i.nome ?? "").toLowerCase().includes(termo)),
  );
  function proximoNovo(idx: number) {
    const prox = visNovo[idx + 1];
    if (prox) { setRecente(prox.id); inputs.current.get(prox.id)?.focus(); } else setRecente(null);
  }
  const btnLinha: CSSProperties = { height: 36, padding: "0 12px", borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12.5, color: "var(--pm-t)", display: "flex", alignItems: "center", gap: 6 };
  const novo = (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 10, color: "var(--pm-t)", fontSize: 13, lineHeight: 1.4, fontVariantNumeric: "tabular-nums", background: "transparent" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>Contagem</span>
        <span style={{ fontSize: 10.5, fontWeight: 600, padding: "1px 6px", borderRadius: 4, border: "1px solid var(--pm-bs)", color: "var(--pm-t2)" }}>
          {mostrarSistema ? "sistema visível" : "contagem cega"}
        </span>
        <div style={{ flex: 1 }} />
        {tarefa.status !== "feito" && (
          <button type="button" onClick={() => void alternarCega(!cega)} title="Contagem cega: quem conta não vê o saldo do sistema" style={btnLinha}>
            <span style={{ width: 30, height: 18, borderRadius: 9, background: cega ? "var(--pm-bs)" : "var(--pm-a)", position: "relative", flex: "none" }}>
              <i style={{ position: "absolute", top: 2, left: cega ? 2 : 14, width: 14, height: 14, borderRadius: "50%", background: "#fff", boxShadow: "var(--pm-sh)" }} />
            </span>
            Mostrar sistema
          </button>
        )}
        {tarefa.status !== "feito" && (
          <button type="button" onClick={() => setAdicionar((a) => !a)} style={btnLinha}><Plus className="h-4 w-4" /> Produtos</button>
        )}
        {contados > 0 && (
          <button type="button" onClick={() => setAjuste(true)}
            style={{ ...btnLinha, border: 0, background: "var(--pm-a)", color: "var(--pm-oa)", fontWeight: 600 }}>
            Conferir com o Tiny e ajustar
          </button>
        )}
      </div>

      {adicionar && (
        <div style={{ borderRadius: 12, border: "1px solid var(--pm-b)", background: "var(--pm-s2)", padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          <SeletorProdutos selecionados={novos} onChange={setNovos} jaNaTarefa={new Set(itens.map((i) => i.sku))} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" style={btnLinha} onClick={() => { setAdicionar(false); setNovos(new Map()); }}>Cancelar</button>
            <button type="button" disabled={novos.size === 0} onClick={() => void adicionarProdutos()}
              style={{ ...btnLinha, border: 0, background: novos.size ? "var(--pm-a)" : "var(--pm-bs)", color: "var(--pm-oa)", fontWeight: 600 }}>
              Adicionar {novos.size || ""}
            </button>
          </div>
        </div>
      )}

      <div style={{ position: "sticky", top: 0, zIndex: 4, background: "var(--pm-s)", padding: "8px 0", display: "flex", flexDirection: "column", gap: 8, borderBottom: "1px solid var(--pm-b)" }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span className={MONO_T} style={{ fontSize: 22, fontWeight: 600 }}>{contados}</span>
          <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>de {itens.length} contados</span>
          {mostrarSistema && nDiv > 0 && <span style={{ fontSize: 12, fontWeight: 600, color: "var(--pm-am)" }}>· {nDiv} {nDiv === 1 ? "divergente" : "divergentes"}</span>}
          <div style={{ flex: 1 }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: faltam ? "var(--pm-t)" : "var(--pm-g)" }}>{faltam ? `faltam ${faltam}` : "tudo contado ✓"}</span>
        </div>
        <div style={{ height: 8, borderRadius: 4, background: "var(--pm-sk)", overflow: "hidden" }}>
          <i style={{ display: "block", height: "100%", width: `${itens.length ? Math.round((contados / itens.length) * 100) : 0}%`, background: faltam ? "var(--pm-a)" : "var(--pm-g)" }} />
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <div style={{ display: "flex", gap: 2, padding: 2, background: "var(--pm-s2)", border: "1px solid var(--pm-b)", borderRadius: 10, flex: "1 1 300px" }}>
            {([["faltam", `Faltam ${faltam}`], ["todos", `Todos ${itens.length}`], ["divergentes", mostrarSistema ? `Divergentes ${nDiv}` : "Divergentes"]] as const).map(([id, nome]) => {
              const off = id === "divergentes" && !mostrarSistema;
              const on = filtro === id;
              return (
                <button key={id} type="button" disabled={off} onClick={() => { setFiltro(id); setRecente(null); }}
                  title={off ? "Ligue Mostrar sistema para ver as divergências" : undefined}
                  style={{ flex: 1, border: 0, cursor: off ? "default" : "pointer", height: 40, borderRadius: 8, fontSize: 12.5, fontWeight: on ? 600 : 500, background: on ? "var(--pm-a)" : "transparent", color: on ? "var(--pm-oa)" : "var(--pm-t2)", opacity: off ? 0.45 : 1 }}>
                  {nome}
                </button>
              );
            })}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, height: 40, padding: "0 10px", borderRadius: 10, border: "1px solid var(--pm-b)", background: "var(--pm-s)", flex: "0 1 220px", minWidth: 160 }}>
            <Search className="h-3.5 w-3.5" style={{ color: "var(--pm-t3)" }} />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar na lista"
              style={{ border: 0, outline: "none", background: "transparent", flex: 1, minWidth: 0, fontSize: 12.5, color: "var(--pm-t)" }} />
          </div>
        </div>
      </div>

      {itensQ.isLoading ? (
        <div style={{ height: 200, borderRadius: 14, background: "var(--pm-sk)" }} />
      ) : visNovo.length === 0 ? (
        <div style={{ padding: "24px 14px", borderRadius: 14, border: "1px dashed var(--pm-bs)", textAlign: "center", fontSize: 13, color: "var(--pm-t2)" }}>
          {filtro === "faltam" && itens.length ? "Tudo contado. Pode concluir a tarefa." : "Nada nesta lista."}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(min(100%,300px),1fr))", gap: 10 }}>
          {visNovo.map((i, idx) => {
            const ok = i.qtd_contada != null;
            const dif = i.diferenca;
            const travado = !!i.ajuste_status && i.ajuste_status !== "erro";
            return (
              <div key={i.id} style={{ background: "var(--pm-s)", border: `1.5px solid ${ok ? "var(--pm-g)" : "var(--pm-b)"}`, borderRadius: 16, boxShadow: "var(--pm-sh)", padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                  {i.foto
                    ? <img src={i.foto} alt="" loading="lazy" style={{ width: 72, height: 72, flex: "none", borderRadius: 12, objectFit: "cover", background: "#fff", border: "1px solid var(--pm-b)" }} />
                    : <span style={{ width: 72, height: 72, flex: "none", borderRadius: 12, background: "var(--pm-s2)", border: "1px solid var(--pm-b)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, fontWeight: 600, color: "var(--pm-t3)" }}>{iniciais(i.nome)}</span>}
                  <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0, flex: 1 }}>
                    <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.3, textWrap: "pretty" }}>{i.nome ?? "—"}</span>
                    <span className={MONO_T} style={{ fontSize: 12, color: "var(--pm-t3)" }}>SKU {i.sku}</span>
                    {mostrarSistema && (
                      <span style={{ fontSize: 12, color: "var(--pm-t2)" }} title="Saldo no depósito Geral quando a tarefa foi criada (espelho do Tiny)">
                        sistema <b className={MONO_T} style={{ fontWeight: 600 }}>{fmtQtd(i.qtd_sistema)}</b> ·{" "}
                        <b className={MONO_T} style={{ fontWeight: 600, color: dif == null ? "var(--pm-t3)" : dif === 0 ? "var(--pm-g)" : "var(--pm-r)" }}>
                          {dif == null ? "não contado" : dif === 0 ? "bate" : `${dif > 0 ? "+" : "−"}${fmtQtd(Math.abs(dif))}`}
                        </b>
                      </span>
                    )}
                    {i.ajuste_status === "lancado" && <span style={{ fontSize: 11.5, color: "var(--pm-g)", fontWeight: 600 }}>ajustado no Tiny ({fmtQtd(i.ajuste_saldo_antes)} → {fmtQtd(i.qtd_contada)})</span>}
                    {i.ajuste_status === "igual" && <span style={{ fontSize: 11.5, color: "var(--pm-g)", fontWeight: 600 }}>Tiny já batia</span>}
                    {i.ajuste_status === "erro" && <span style={{ fontSize: 11.5, color: "var(--pm-r)", fontWeight: 600 }} title={i.ajuste_erro ?? ""}>erro no ajuste</span>}
                  </div>
                  {ok ? (
                    <span style={{ width: 26, height: 26, flex: "none", borderRadius: "50%", background: "var(--pm-g)", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}><Check className="h-3.5 w-3.5" strokeWidth={3} /></span>
                  ) : tarefa.status !== "feito" ? (
                    <button type="button" onClick={() => void removerItem(i)} aria-label={`Tirar ${i.sku} da contagem`} title="Tirar da contagem"
                      style={{ width: 28, height: 28, flex: "none", borderRadius: 7, border: 0, background: "transparent", cursor: "pointer", color: "var(--pm-t3)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                      <X className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 12.5, color: "var(--pm-t2)", width: 60 }}>Contado</span>
                  <input
                    ref={(el) => { if (el) inputs.current.set(i.id, el); else inputs.current.delete(i.id); }}
                    key={`${i.id}-${i.qtd_contada ?? ""}`}
                    defaultValue={i.qtd_contada ?? ""}
                    inputMode="decimal"
                    enterKeyHint="next"
                    placeholder="—"
                    disabled={travado}
                    onFocus={(e) => { setRecente(i.id); e.target.select(); }}
                    onBlur={(e) => void salvarContagem(i, e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); proximoNovo(idx); } }}
                    className={MONO_T}
                    style={{ flex: 1, minWidth: 0, height: 56, borderRadius: 12, border: `1.5px solid ${ok ? "var(--pm-g)" : "var(--pm-bs)"}`, background: travado ? "var(--pm-s2)" : "var(--pm-s)", padding: "0 14px", fontSize: 26, fontWeight: 600, textAlign: "center", color: "var(--pm-t)", outline: "none" }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {mostrarSistema && (
        <span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>
          "Sistema" é o saldo do depósito Geral quando a tarefa foi criada. Antes de ajustar, o app relê o saldo atual no Tiny.
        </span>
      )}
      {ajuste && <AjusteTiny tarefa={tarefa} onFechar={() => setAjuste(false)} onAplicado={() => { void itensQ.refetch(); onMudou(); }} />}
    </div>
  );

  const antigo = (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-semibold">Contagem</span>
          <span className="text-muted-foreground tabular-nums">{contados} de {itens.length} SKUs</span>
          {mostrarSistema && n(tarefa.n_divergentes) > 0 && (
            <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 hover:bg-amber-100">{tarefa.n_divergentes} divergente(s)</Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tarefa.status !== "feito" && (
            <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" onClick={() => void alternarCega(!cega)}
              title="Contagem cega: quem conta não vê o saldo do sistema">
              {cega ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />} {cega ? "Mostrar sistema" : "Esconder sistema"}
            </Button>
          )}
          {tarefa.status !== "feito" && (
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setAdicionar((a) => !a)}>
              <Plus className="h-4 w-4" /> Produtos
            </Button>
          )}
          {contados > 0 && (
            <Button size="sm" variant={tarefa.status === "feito" ? "default" : "outline"} className="gap-1.5" onClick={() => setAjuste(true)}>
              <RefreshCw className="h-4 w-4" /> Conferir com o Tiny e ajustar
            </Button>
          )}
        </div>
      </div>

      {adicionar && (
        <div className="rounded-lg border p-3 flex flex-col gap-3 bg-muted/20">
          <SeletorProdutos selecionados={novos} onChange={setNovos} jaNaTarefa={new Set(itens.map((i) => i.sku))} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setAdicionar(false); setNovos(new Map()); }}>Cancelar</Button>
            <Button size="sm" disabled={novos.size === 0} onClick={() => void adicionarProdutos()}>Adicionar {novos.size || ""}</Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(["todos", "faltam", "divergentes"] as FiltroItens[]).filter((f) => f !== "divergentes" || mostrarSistema).map((f) => (
          <Button key={f} size="sm" variant={filtro === f ? "default" : "outline"} className="h-8" onClick={() => setFiltro(f)}>
            {f === "todos" ? "Todos" : f === "faltam" ? `Faltam contar (${itens.length - contados})` : "Divergentes"}
          </Button>
        ))}
        <div className="relative flex-1 min-w-[160px] max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar na lista…" className="pl-8 h-8" />
        </div>
      </div>

      {itensQ.isLoading ? (
        <Skeleton className="h-40 rounded-lg" />
      ) : (
        <div className="rounded-lg border divide-y">
          {visiveis.length === 0 && <div className="p-4 text-sm text-muted-foreground">Nada nesta lista.</div>}
          {visiveis.map((i, idx) => {
            const dif = i.diferenca;
            return (
              <div key={i.id} className="flex items-center gap-3 px-3 py-2">
                <Foto url={i.foto} size={44} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-snug line-clamp-2" title={i.nome ?? ""}>{i.nome ?? "—"}</div>
                  <div className="text-[11px] text-muted-foreground truncate">
                    <span className="font-mono">{i.sku}</span>
                    {i.fornecedor ? ` · ${i.fornecedor}` : ""}
                    {i.ajuste_status === "lancado" && <span className="text-emerald-700 dark:text-emerald-400"> · ajustado no Tiny ({fmtQtd(i.ajuste_saldo_antes)} → {fmtQtd(i.qtd_contada)})</span>}
                    {i.ajuste_status === "igual" && <span className="text-emerald-700 dark:text-emerald-400"> · Tiny já batia</span>}
                    {i.ajuste_status === "erro" && <span className="text-red-600 dark:text-red-400" title={i.ajuste_erro ?? ""}> · erro no ajuste</span>}
                  </div>
                </div>
                {mostrarSistema && (
                  <div className="hidden sm:flex flex-col items-end text-[11px] text-muted-foreground w-20 shrink-0" title="Saldo no depósito Geral quando a tarefa foi criada (espelho do Tiny)">
                    <span>sistema</span>
                    <span className="tabular-nums text-sm text-foreground">{fmtQtd(i.qtd_sistema)}</span>
                  </div>
                )}
                <Input
                  ref={(el) => { if (el) inputs.current.set(i.id, el); else inputs.current.delete(i.id); }}
                  key={`${i.id}-${i.qtd_contada ?? ""}`}
                  defaultValue={i.qtd_contada ?? ""}
                  inputMode="decimal"
                  placeholder="contado"
                  disabled={!!i.ajuste_status && i.ajuste_status !== "erro"}
                  className="w-24 h-11 text-center text-base tabular-nums shrink-0"
                  onBlur={(e) => void salvarContagem(i, e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); proximo(idx); } }}
                />
                {mostrarSistema && (
                  <span className={cn("w-14 text-right text-sm font-semibold tabular-nums shrink-0",
                    dif == null ? "text-muted-foreground" : dif === 0 ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
                    {dif == null ? "" : dif === 0 ? "ok" : `${dif > 0 ? "+" : ""}${fmtQtd(dif)}`}
                  </span>
                )}
                {tarefa.status !== "feito" && i.qtd_contada == null && (
                  <button type="button" onClick={() => void removerItem(i)} className="text-muted-foreground hover:text-destructive shrink-0" aria-label={`Tirar ${i.sku} da contagem`}>
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {mostrarSistema && (
        <p className="text-[11px] text-muted-foreground">
          "Sistema" é o saldo do depósito Geral quando a tarefa foi criada. Antes de ajustar, o app relê o saldo atual no Tiny.
        </p>
      )}

      {ajuste && <AjusteTiny tarefa={tarefa} onFechar={() => setAjuste(false)} onAplicado={() => { void itensQ.refetch(); onMudou(); }} />}
    </div>
  );
  return <ProtecaoPacking antigo={antigo}>{novo}</ProtecaoPacking>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Ajuste no Tiny (prévia ao vivo → confirmação → balanço)

interface LinhaPrevia {
  sku: string; nome: string | null; contada: number; sistema_na_criacao: number | null; ajuste_status: string | null;
  saldo?: number; reservado?: number; disponivel?: number; diferenca?: number; erro?: string;
}

function AjusteTiny({ tarefa, onFechar, onAplicado }: { tarefa: Tarefa; onFechar: () => void; onAplicado: () => void }) {
  const { perfil } = usePerfil();
  const [linhas, setLinhas] = useState<LinhaPrevia[] | null>(null);
  const [lendo, setLendo] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [confirmar, setConfirmar] = useState(false);
  const [aplicando, setAplicando] = useState(false);
  const [progresso, setProgresso] = useState<{ feitos: number; total: number } | null>(null);
  const [resultado, setResultado] = useState<{ lancados: number; iguais: number; erros: number } | null>(null);

  async function ler() {
    setLendo(true); setErro(null); setResultado(null);
    try {
      const acc: LinhaPrevia[] = [];
      let pendentes: string[] | undefined;
      for (let rodada = 0; rodada < 20; rodada++) {
        const r = await chamarEdge("ajuste-preview", { tarefa_id: tarefa.id, ...(pendentes ? { skus: pendentes } : {}) });
        acc.push(...(r.linhas ?? []));
        setLinhas([...acc]);
        if (!r.restantes?.length) break;
        pendentes = r.restantes;
      }
      setLinhas(acc);
      setMarcados(new Set(acc.filter((l) => l.diferenca != null && l.diferenca !== 0 && !l.erro && l.ajuste_status !== "lancado").map((l) => l.sku)));
    } catch (e) { setErro((e as Error).message); }
    finally { setLendo(false); }
  }
  useEffect(() => { void ler(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function aplicar() {
    setConfirmar(false); setAplicando(true);
    let pend = [...marcados];
    const total = pend.length;
    const tot = { lancados: 0, iguais: 0, erros: 0 };
    try {
      for (let rodada = 0; rodada < 30 && pend.length > 0; rodada++) {
        const r = await chamarEdge("ajuste-aplicar", { tarefa_id: tarefa.id, skus: pend, por: perfil?.nome ?? "app" }, "&confirmar=1");
        for (const x of r.resultados ?? []) {
          if (x.status === "lancado") tot.lancados++; else if (x.status === "igual") tot.iguais++; else tot.erros++;
        }
        pend = r.restantes ?? [];
        setProgresso({ feitos: total - pend.length, total });
      }
      setResultado(tot);
      if (tot.erros) toast.warning(`Ajuste com ${tot.erros} erro(s)`, { description: `${tot.lancados} lançado(s) no Tiny` });
      else toast.success(`Ajuste lançado no Tiny — ${tot.lancados} SKU(s)`);
      onAplicado();
      await ler();
    } catch (e) {
      toast.error("O ajuste parou", { description: (e as Error).message });
    } finally { setAplicando(false); setProgresso(null); }
  }

  const divergentes = (linhas ?? []).filter((l) => l.diferenca != null && l.diferenca !== 0);
  const iguais = (linhas ?? []).filter((l) => l.diferenca === 0);
  const comErro = (linhas ?? []).filter((l) => l.erro);

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !aplicando) onFechar(); }}>
      <DialogContent className="max-w-3xl w-[calc(100vw-1rem)] max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Conferir com o Tiny e ajustar</DialogTitle>
          <DialogDescription>
            Saldo do depósito <b>Geral</b> lido agora no Tiny × quantidade contada. Só os marcados recebem balanço — o saldo
            passa a ser exatamente o contado. Os depósitos Full não são tocados.
          </DialogDescription>
        </DialogHeader>

        {erro && <div className="text-sm text-destructive flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> {erro}</div>}
        {lendo && <div className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Lendo o Tiny… {linhas ? `${linhas.length} SKU(s)` : ""}</div>}
        {resultado && (
          <div className="rounded-md border border-emerald-300/60 bg-emerald-500/5 px-3 py-2 text-sm">
            Lançado: {resultado.lancados} · já batia: {resultado.iguais}{resultado.erros ? ` · erro: ${resultado.erros}` : ""}
          </div>
        )}

        {linhas && !lendo && (
          <div className="flex flex-col gap-3">
            <div className="text-xs text-muted-foreground">
              {divergentes.length} divergente(s) · {iguais.length} batendo{comErro.length ? ` · ${comErro.length} com erro de leitura` : ""}
            </div>
            <div className="rounded-md border border-amber-300/60 bg-amber-500/5 px-3 py-2 text-xs text-amber-900 dark:text-amber-300 flex gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>Pedido já separado ou embalado que ainda não saiu do saldo no Tiny não está na prateleira. Se a separação andou durante a contagem, confira esses SKUs antes de ajustar.</span>
            </div>
            {divergentes.length > 0 && (
              <div className="rounded-lg border overflow-x-auto">
                <table className="w-full text-sm min-w-[560px]">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-muted-foreground border-b bg-muted/40">
                      <th className="py-2 px-3 w-8">
                        <Checkbox checked={divergentes.every((l) => marcados.has(l.sku))}
                          onCheckedChange={(v) => setMarcados(v ? new Set(divergentes.filter((l) => l.ajuste_status !== "lancado").map((l) => l.sku)) : new Set())} />
                      </th>
                      <th className="py-2 px-3">Produto</th>
                      <th className="py-2 px-3 text-right">Tiny agora</th>
                      <th className="py-2 px-3 text-right">Contado</th>
                      <th className="py-2 px-3 text-right">Diferença</th>
                    </tr>
                  </thead>
                  <tbody>
                    {divergentes.map((l) => (
                      <tr key={l.sku} className="border-b last:border-0">
                        <td className="py-1.5 px-3">
                          <Checkbox checked={marcados.has(l.sku)} onCheckedChange={(v) => {
                            const m = new Set(marcados); if (v) m.add(l.sku); else m.delete(l.sku); setMarcados(m);
                          }} />
                        </td>
                        <td className="py-1.5 px-3">
                          <div className="truncate max-w-[280px]" title={l.nome ?? ""}>{l.nome ?? "—"}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">{l.sku}{l.ajuste_status === "lancado" ? " · já ajustado" : ""}</div>
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums">
                          {fmtQtd(l.saldo)}{n(l.reservado) > 0 && <div className="text-[11px] text-muted-foreground">{fmtQtd(l.reservado)} reservado</div>}
                        </td>
                        <td className="py-1.5 px-3 text-right tabular-nums font-semibold">{fmtQtd(l.contada)}</td>
                        <td className={cn("py-1.5 px-3 text-right tabular-nums font-semibold", n(l.diferenca) > 0 ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
                          {n(l.diferenca) > 0 ? "+" : ""}{fmtQtd(l.diferenca)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {comErro.length > 0 && (
              <div className="text-xs text-red-700 dark:text-red-400 flex flex-col gap-0.5">
                {comErro.map((l) => <span key={l.sku}><span className="font-mono">{l.sku}</span>: {l.erro}</span>)}
              </div>
            )}
            {divergentes.length === 0 && comErro.length === 0 && (
              <div className="text-sm text-emerald-700 dark:text-emerald-400 flex items-center gap-2"><Check className="h-4 w-4" /> Tudo o que foi contado bate com o Tiny.</div>
            )}
          </div>
        )}

        {progresso && (
          <div className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Lançando no Tiny… {progresso.feitos} de {progresso.total}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onFechar} disabled={aplicando}>Fechar</Button>
          <Button variant="outline" onClick={() => void ler()} disabled={lendo || aplicando} className="gap-1.5">
            <RefreshCw className={cn("h-4 w-4", lendo && "animate-spin")} /> Reler
          </Button>
          <Button onClick={() => setConfirmar(true)} disabled={lendo || aplicando || marcados.size === 0}>
            Lançar ajuste ({marcados.size})
          </Button>
        </DialogFooter>

        <AlertDialog open={confirmar} onOpenChange={setConfirmar}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Lançar balanço no Tiny para {marcados.size} SKU(s)?</AlertDialogTitle>
              <AlertDialogDescription>
                O saldo do depósito Geral de cada SKU marcado vira a quantidade contada. O Tiny repassa o estoque aos anúncios
                dos marketplaces. O app relê o saldo antes de cada lançamento e pula quem já bate. Não há desfazer automático.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Voltar</AlertDialogCancel>
              <AlertDialogAction onClick={() => void aplicar()}>Lançar ajuste</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
