// Tarefas: quadro pessoal ("Minhas") + quadro da empresa + concluídas (03/dez/2026, proposta aprovada pelo dono em
// https://claude.ai/artifact/Hiy3ETkGdkzkwXLyRSYLFJ, opção A em tudo). Usado em /tarefas (tudo) e na aba Tarefas do
// Fulfillment (escopo "galpao"). Os diálogos (nova tarefa, tarefa aberta, contagem, ajuste no Tiny) são os de
// fulfillment/TarefasTab.tsx. Campos novos (área, urgente, só eu vejo, quem pediu, conversa) aparecem quando o banco
// já tem docs/tarefas-reforma.sql — até lá a tela esconde o que depende deles.
import { type CSSProperties, type DragEvent, type ReactNode, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRightLeft, CalendarDays, Check, ChevronDown, Clock, Lock, MessageSquare, Plus, RefreshCw, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { DetalheTarefa, NovaTarefa, avisar, type InicialTarefa } from "@/components/fulfillment/TarefasTab";
import {
  type MembroEquipe, type StatusTarefa, type Tarefa, type TipoTarefa,
  ID_EQUIPE, PARADA_DIAS, areaDe, corArea, corPessoa, ddmm, diasDesde, diasParada, ehGalpao, estaParada, hojeSP, iniciais,
  ordemTarefas, rotuloHa, rotuloPrazo, semDono, sextaSP, solicitanteDe, somaDias, temComentarioNovo,
  useEquipeTarefas, useEsquemaTarefas, useEu,
} from "@/lib/tarefas";

export type AbaTarefas = "minhas" | "empresa" | "concluidas";
export type GrupoTarefas = "pessoa" | "area" | "nenhum";
export interface EstadoTarefas { aba: AbaTarefas; p?: string; g?: GrupoTarefas; t?: string }
type Foco = "atrasadas" | "paradas" | "semprazo";

const n = (x: unknown) => { const v = Number(x ?? 0); return Number.isFinite(v) ? v : 0; };
const SEM_DONO = "_sem";
const ROTULO_FOCO: Record<Foco, string> = { atrasadas: "atrasadas", paradas: `paradas há ${PARADA_DIAS} dias ou mais`, semprazo: "sem prazo" };
const passaFoco = (t: Tarefa, f: Foco | null) =>
  !f || (f === "atrasadas" ? t.atrasada : f === "paradas" ? estaParada(t) : !t.prazo);
const donoId = (t: Tarefa) => (semDono(t) ? SEM_DONO : (t.responsavel_id as string));

const titSecao: CSSProperties = { margin: 0, fontSize: 13, lineHeight: "18px", fontWeight: 700, letterSpacing: "0.02em", textTransform: "uppercase", color: "var(--pm-t2)" };
const contador: CSSProperties = { fontSize: 12, fontWeight: 700, color: "var(--pm-t2)", background: "var(--pm-s2)", borderRadius: 999, padding: "0 8px", lineHeight: "20px" };
const pilula = (bg: string, fg: string): CSSProperties => ({ display: "inline-flex", alignItems: "center", gap: 5, height: 24, padding: "0 9px", borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", border: 0 });
const seletor: CSSProperties = { height: 32, borderRadius: 999, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", padding: "0 10px", fontSize: 13.5, fontFamily: "inherit", maxWidth: "100%" };

/** o que os cartões e as raias precisam saber e fazer */
interface Ctx {
  equipe: MembroEquipe[]; euId: string | null;
  drag: string | null; setDrag: (id: string | null) => void; over: string | null; setOver: (k: string | null) => void;
  abrir: (id: string) => void;
  mover: (t: Tarefa, para: StatusTarefa, pessoa?: string | null) => void;
  prazo: (t: Tarefa, iso: string | null) => void;
  achar: (id: string) => Tarefa | undefined;
}

function Avatar({ id, nome, equipe, size = 24 }: { id: string | null | undefined; nome: string | null | undefined; equipe: MembroEquipe[]; size?: number }) {
  const c = corPessoa(id, equipe);
  return (
    <span aria-hidden="true" style={{ display: "inline-grid", placeItems: "center", width: size, height: size, borderRadius: "50%", background: c.bg, color: c.fg, fontSize: Math.round(size * 0.42), fontWeight: 700, flex: "none" }}>
      {iniciais(nome)}
    </span>
  );
}

function MarcaArea({ t }: { t: Tarefa }) {
  const area = areaDe(t);
  const tipo = t.tipo === "contagem" ? "Contagem" : t.tipo === "organizacao" ? "Organização" : null;
  const texto = [area, tipo].filter(Boolean).join(" · ") || "Tarefa";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, lineHeight: "16px", fontWeight: 600, color: "var(--pm-t3)", minWidth: 0 }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 2, background: corArea(area), flex: "none" }} />
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{texto}</span>
    </span>
  );
}

/** Prazo do cartão: mostra o prazo (ou "Definir prazo") e abre os atalhos. */
function PrazoChip({ t, onPrazo }: { t: Tarefa; onPrazo: (iso: string | null) => void }) {
  const [aberto, setAberto] = useState(false);
  const hoje = hojeSP();
  const atras = t.atrasada && t.status !== "feito";
  const escolher = (iso: string | null) => { setAberto(false); if (iso !== t.prazo) onPrazo(iso); };
  const atalhos: Array<[string, string]> = [["Hoje", hoje], ["Amanhã", somaDias(hoje, 1)], ["Sexta", sextaSP()], ["Em 7 dias", somaDias(hoje, 7)]];
  const vistos = new Set<string>();
  const bt = "h-8 rounded-full border px-3 text-[13px] font-medium hover:bg-muted";
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        {t.prazo ? (
          <button type="button" style={{ ...pilula(atras ? "var(--pm-rs)" : "var(--pm-s2)", atras ? "var(--pm-r)" : "var(--pm-t2)"), cursor: "pointer" }} title="Mudar o prazo">
            <CalendarDays className="h-3.5 w-3.5" />{atras ? `atrasada · ${rotuloPrazo(t.prazo)}` : `até ${rotuloPrazo(t.prazo)}`}
          </button>
        ) : (
          <button type="button" style={{ ...pilula("transparent", "var(--pm-t2)"), border: "1px dashed var(--pm-bc)", fontWeight: 500, cursor: "pointer" }}>
            <CalendarDays className="h-3.5 w-3.5" />Definir prazo
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3">
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-muted-foreground">Prazo</span>
          <div className="flex flex-wrap gap-1.5 max-w-[260px]">
            {atalhos.filter(([, iso]) => (vistos.has(iso) ? false : (vistos.add(iso), true))).map(([nome, iso]) => (
              <button key={nome} type="button" className={cn(bt, t.prazo === iso && "border-primary bg-primary/10 text-primary")} onClick={() => escolher(iso)}>{nome}</button>
            ))}
          </div>
          <input type="date" defaultValue={t.prazo ?? ""} aria-label="Escolher data" className="h-9 rounded-md border bg-background px-2 text-sm"
            onChange={(e) => { if (e.target.value) escolher(e.target.value); }} />
          {t.prazo && <button type="button" className={cn(bt, "self-start")} onClick={() => escolher(null)}>Tirar prazo</button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Cartao({ t, ctx, mostrarDono }: { t: Tarefa; ctx: Ctx; mostrarDono?: boolean }) {
  const { equipe, euId } = ctx;
  const pediu = solicitanteDe(t, equipe);
  const contagem = t.tipo === "contagem";
  const total = contagem ? n(t.n_itens) : n(t.n_checklist);
  const feitos = contagem ? n(t.n_contados) : n(t.n_checklist_feitos);
  const parada = estaParada(t) ? diasParada(t) : 0;
  const quem = pediu
    ? (pediu.id === t.responsavel_id ? `criada ${rotuloHa(t.criado_em)}` : `${pediu.id === euId ? "Você pediu" : `${pediu.nome} pediu`} · ${rotuloHa(t.criado_em)}`)
    : `${t.criado_por ?? "—"} · ${rotuloHa(t.criado_em)}`;
  const comentarios = n(t.n_comentarios);
  const novo = comentarios > 0 && temComentarioNovo(t);
  return (
    <article draggable
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; ctx.setDrag(t.id); }}
      onDragEnd={() => { ctx.setDrag(null); ctx.setOver(null); }}
      style={{ background: "var(--pm-s)", border: `1px solid ${t.urgente ? "var(--pm-r)" : "var(--pm-b)"}`, borderRadius: 12, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8, cursor: "grab", opacity: ctx.drag === t.id ? 0.45 : 1, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
        <MarcaArea t={t} />
        {t.urgente && <span style={pilula("var(--pm-rs)", "var(--pm-r)")}>Urgente</span>}
      </div>
      <button type="button" onClick={() => { if (!ctx.drag) ctx.abrir(t.id); }}
        style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 15, lineHeight: "21px", fontWeight: 600, overflowWrap: "anywhere" }}>
        {t.titulo}
      </button>
      {total > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ height: 6, borderRadius: 3, background: "var(--pm-s2)", overflow: "hidden" }}>
            <div style={{ height: 6, width: `${Math.min(100, (feitos / total) * 100)}%`, background: feitos >= total ? "var(--pm-g)" : "var(--pm-a)" }} />
          </div>
          <span style={{ fontSize: 12, lineHeight: "16px", color: "var(--pm-t2)" }}>
            {contagem ? `${feitos} de ${total} produtos contados` : `${feitos} de ${total} passos`}
            {contagem && n(t.n_divergentes) > 0 ? ` · ${t.n_divergentes} com diferença` : ""}
          </span>
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, lineHeight: "18px", color: "var(--pm-t2)", minWidth: 0 }}>
        {mostrarDono
          ? <><Avatar id={semDono(t) ? null : t.responsavel_id} nome={semDono(t) ? "EQ" : t.responsavel} equipe={equipe} size={22} /><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{semDono(t) ? "sem dono" : `com ${t.responsavel}`} · {quem}</span></>
          : <>{pediu && <Avatar id={pediu.id} nome={pediu.nome} equipe={equipe} size={22} />}<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{quem}</span></>}
        {comentarios > 0 && (
          <span title={novo ? "Comentário novo" : "Comentários"} style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 3, fontWeight: novo ? 700 : 500, color: novo ? "var(--pm-at)" : "var(--pm-t3)", flex: "none" }}>
            <MessageSquare className="h-3.5 w-3.5" />{comentarios}
          </span>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <PrazoChip t={t} onPrazo={(iso) => ctx.prazo(t, iso)} />
        {parada > 0 && <span style={pilula("var(--pm-ams)", "var(--pm-am)")}><Clock className="h-3.5 w-3.5" />parada há {parada} dias</span>}
        <span style={{ flex: 1 }} />
        {t.status === "a_fazer" && <button type="button" className="gz-btn gz-btn--outline" style={{ height: 30, fontSize: 13 }} onClick={() => ctx.mover(t, "fazendo")}>Começar</button>}
        {t.status === "fazendo" && <button type="button" className="gz-btn gz-btn--outline" style={{ height: 30, fontSize: 13 }} onClick={() => ctx.mover(t, "feito")}><Check className="h-3.5 w-3.5" />Concluir</button>}
      </div>
    </article>
  );
}

function LinhaFeita({ t, ctx, mostrarDono }: { t: Tarefa; ctx: Ctx; mostrarDono?: boolean }) {
  const pediu = solicitanteDe(t, ctx.equipe);
  const dia = t.concluido_em ? rotuloHa(t.concluido_em) : "";
  return (
    <button type="button" onClick={() => ctx.abrir(t.id)}
      style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "10px 12px", background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 12, textAlign: "left", cursor: "pointer", fontFamily: "inherit", color: "inherit", minWidth: 0 }}>
      <span style={{ color: "var(--pm-g)", display: "inline-flex", marginTop: 2, flex: "none" }}><Check className="h-4 w-4" /></span>
      <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
        <span style={{ fontSize: 14, lineHeight: "20px", fontWeight: 500, color: "var(--pm-t2)", overflowWrap: "anywhere" }}>{t.titulo}</span>
        <span style={{ fontSize: 12, lineHeight: "16px", color: "var(--pm-t3)" }}>
          {dia}{mostrarDono && t.responsavel ? ` · ${t.responsavel}` : ""}{pediu && pediu.id !== t.responsavel_id ? ` · pedido por ${pediu.nome}` : ""}
        </span>
      </span>
    </button>
  );
}

/** célula de coluna que aceita soltar um cartão (muda a etapa e, na raia de outra pessoa, o dono) */
function Alvo({ chave, status, pessoa, ctx, children, estilo }: { chave: string; status: StatusTarefa; pessoa?: string | null; ctx: Ctx; children: ReactNode; estilo?: CSSProperties }) {
  const ativo = !!ctx.drag && ctx.over === chave;
  return (
    <div
      onDragOver={(e: DragEvent) => { if (!ctx.drag) return; e.preventDefault(); if (ctx.over !== chave) ctx.setOver(chave); }}
      onDragLeave={() => { if (ctx.over === chave) ctx.setOver(null); }}
      onDrop={(e: DragEvent) => {
        e.preventDefault();
        const id = e.dataTransfer.getData("text/plain") || ctx.drag;
        ctx.setDrag(null); ctx.setOver(null);
        const t = id ? ctx.achar(id) : undefined;
        if (t) ctx.mover(t, status, pessoa);
      }}
      style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, minHeight: 44, borderRadius: 12, outline: ativo ? "2px dashed var(--pm-a)" : "none", outlineOffset: 3, background: ativo ? "var(--pm-as)" : undefined, ...estilo }}>
      {children}
    </div>
  );
}

function TituloColuna({ nome, qtd }: { nome: string; qtd: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "0 2px" }}>
      <h3 style={titSecao}>{nome}</h3><span style={contador}>{qtd}</span>
    </div>
  );
}
const Vazio = ({ children }: { children: ReactNode }) => <span style={{ fontSize: 12.5, color: "var(--pm-t3)", padding: "6px 2px" }}>{children}</span>;

/** "Você: Fulano · trocar" — em login de bancada a pessoa escolhe o nome */
function QuemSouEu({ equipe, euId, doLogin, trocar }: { equipe: MembroEquipe[]; euId: string | null; doLogin: string | null; trocar: (id: string | null) => void }) {
  const [aberto, setAberto] = useState(false);
  const pessoas = equipe.filter((m) => m.id !== ID_EQUIPE);
  const eu = pessoas.find((m) => m.id === euId);
  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger asChild>
        <button type="button" className="gz-chip" style={{ paddingLeft: 5, height: 36 }} title="Trocar de pessoa neste computador">
          <Avatar id={eu?.id} nome={eu?.nome ?? "?"} equipe={equipe} size={26} />
          {eu ? eu.nome : "Quem é você?"}<ChevronDown className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-2">
        <div className="flex flex-col gap-0.5">
          <span className="px-2 py-1 text-xs font-semibold text-muted-foreground">Quem está usando este computador</span>
          {pessoas.map((m) => (
            <button key={m.id} type="button" onClick={() => { trocar(m.id === doLogin ? null : m.id); setAberto(false); }}
              className={cn("flex items-center gap-2 rounded-md px-2 py-2 text-sm text-left hover:bg-muted", m.id === euId && "bg-muted font-semibold")}>
              <span aria-hidden="true" className="inline-grid place-items-center rounded-full text-[10.5px] font-bold" style={{ width: 24, height: 24, background: corPessoa(m.id, equipe).bg, color: corPessoa(m.id, equipe).fg }}>{iniciais(m.nome)}</span>
              {m.nome}{m.id === doLogin ? <span className="ml-auto text-xs text-muted-foreground">este login</span> : null}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

export function QuadroTarefas({ escopo = "tudo", estado, muda }: {
  escopo?: "tudo" | "galpao"; estado?: EstadoTarefas; muda?: (p: Partial<EstadoTarefas>) => void;
}) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const equipeQ = useEquipeTarefas();
  const equipe = useMemo(() => equipeQ.data ?? [], [equipeQ.data]);
  const esquema = useEsquemaTarefas();
  const { euId, euNome, doLogin, trocar } = useEu(equipe, esquema);
  const [interno, setInterno] = useState<EstadoTarefas>({ aba: escopo === "galpao" ? "empresa" : "minhas" });
  const st = estado ?? interno;
  const mudar = (p: Partial<EstadoTarefas>) => (muda ? muda(p) : setInterno((s) => ({ ...s, ...p })));
  const [nova, setNova] = useState<InicialTarefa | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["fulfillment", "tarefas", false],
    queryFn: async (): Promise<Tarefa[]> => {
      const { data, error } = await supabaseExternal.from("view_fulfillment_tarefas").select("*").is("arquivado_em", null).order("criado_em", { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as Tarefa[];
    },
  });
  const todas = useMemo(() => (q.data ?? []).filter((t) => (escopo === "galpao" ? ehGalpao(t) : true)), [q.data, escopo]);
  const publicas = useMemo(() => todas.filter((t) => !t.privada_de), [todas]);
  const privadas = useMemo(() => todas.filter((t) => !!t.privada_de), [todas]);
  const recarregar = () => void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] });

  async function mover(t: Tarefa, para: StatusTarefa, pessoa?: string | null) {
    const atual = semDono(t) ? null : t.responsavel_id;
    const mudaPessoa = pessoa !== undefined && (pessoa ?? null) !== atual;
    if (t.status === para && !mudaPessoa) return;
    if (para === "feito" && t.status !== "feito" && t.tipo === "contagem") {
      mudar({ t: t.id });
      toast.info("Confira a contagem e conclua pela tarefa");
      return;
    }
    const agora = new Date().toISOString();
    const campos: Record<string, unknown> = { atualizado_em: agora };
    if (t.status !== para) {
      campos.status = para;
      if (para === "fazendo" && !t.iniciado_em) campos.iniciado_em = agora;
      if (para === "feito") { campos.concluido_em = agora; campos.concluido_por = euNome; }
      if (t.status === "feito") { campos.concluido_em = null; campos.concluido_por = null; }
    }
    let passada: string | null = null;
    if (mudaPessoa) {
      const m = equipe.find((x) => x.id === pessoa);
      campos.responsavel_id = m?.id ?? null;
      campos.responsavel = m?.nome ?? null;
      passada = m?.nome ?? "a equipe (sem dono)";
    }
    const { error } = await supabaseExternal.from("fulfillment_tarefas").update(campos).eq("id", t.id);
    if (error) { toast.error("Não foi possível mover a tarefa", { description: error.message }); return; }
    if (para === "feito" && t.status !== "feito") {
      toast.success("Tarefa concluída");
      if (!t.privada_de) avisar(t.id, "concluida");
    } else if (passada) toast.success(`Passada para ${passada}`);
    recarregar();
  }
  async function prazo(t: Tarefa, iso: string | null) {
    const { error } = await supabaseExternal.from("fulfillment_tarefas").update({ prazo: iso, atualizado_em: new Date().toISOString() }).eq("id", t.id);
    if (error) { toast.error("Não foi possível salvar o prazo", { description: error.message }); return; }
    recarregar();
  }
  async function criarRapida(titulo: string, para: string | null, prazoIso: string): Promise<boolean> {
    const m = equipe.find((x) => x.id === para && x.id !== ID_EQUIPE);
    const novos = esquema ? { solicitante_id: euId, area: escopo === "galpao" ? "Galpão" : null } : {};
    const { data, error } = await supabaseExternal.from("fulfillment_tarefas").insert({
      tipo: "outro" as TipoTarefa, titulo, responsavel_id: m?.id ?? null, responsavel: m?.nome ?? null,
      prazo: prazoIso || null, checklist: [], contagem_cega: true, criado_por: perfil?.nome ?? euNome, ...novos,
    }).select("id").single();
    if (error) { toast.error("Não foi possível criar a tarefa", { description: error.message }); return false; }
    if (m && m.id !== euId) avisar((data as { id: string }).id, "criada");
    toast.success(m && m.id !== euId ? `Tarefa criada para ${m.nome}` : "Tarefa criada");
    recarregar();
    return true;
  }

  const ctx: Ctx = {
    equipe, euId, drag, setDrag, over, setOver,
    abrir: (id) => mudar({ t: id }),
    mover: (t, para, pessoa) => void mover(t, para, pessoa),
    prazo: (t, iso) => void prazo(t, iso),
    achar: (id) => todas.find((x) => x.id === id),
  };
  const abrirNova = (ini: InicialTarefa = {}) =>
    setNova({ tipo: "outro", resp: euId ?? "_sem", euId, area: escopo === "galpao" ? "Galpão" : "", ...ini });

  const abertasPublicas = publicas.filter((t) => t.status !== "feito");
  const minhasAbertas = abertasPublicas.filter((t) => t.responsavel_id === euId);
  const feitas = todas.filter((t) => t.status === "feito");
  const abas: Array<{ k: AbaTarefas; nome: string; qtd: number }> = [
    { k: "minhas", nome: "Minhas", qtd: minhasAbertas.length },
    { k: "empresa", nome: escopo === "galpao" ? "Galpão" : "Empresa", qtd: abertasPublicas.length },
    { k: "concluidas", nome: "Concluídas", qtd: feitas.length },
  ];

  return (
    <div className="pm-ui gz-ui flex flex-col gap-5" style={{ fontSize: 14, lineHeight: "20px", color: "var(--pm-t)", fontVariantNumeric: "tabular-nums" }}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2" style={{ borderBottom: "1px solid var(--pm-b)" }}>
        <div className="gz-tabs" role="tablist" style={{ borderBottom: 0 }}>
          {abas.map((a) => (
            <button key={a.k} type="button" role="tab" aria-selected={st.aba === a.k} className="gz-tab" data-on={st.aba === a.k} onClick={() => mudar({ aba: a.k })}>
              <span>{a.nome}</span><small>{q.isLoading ? "…" : a.qtd}</small>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pb-2">
          {escopo === "galpao" && <Link to="/tarefas" className="gz-btn gz-btn--text" style={{ color: "var(--pm-at)" }}>Todas as tarefas da empresa</Link>}
          <QuemSouEu equipe={equipe} euId={euId} doLogin={doLogin} trocar={trocar} />
          <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching} aria-label="Atualizar"><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /></button>
          <button type="button" className="gz-btn gz-btn--primary" style={{ height: 36 }} onClick={() => abrirNova(st.aba === "empresa" && st.p && st.p !== SEM_DONO ? { resp: st.p } : {})}><Plus className="h-4 w-4" />Nova tarefa</button>
        </div>
      </div>

      {q.error ? (
        <div style={{ padding: 14, borderRadius: 12, background: "var(--pm-rs)", color: "var(--pm-r)", fontWeight: 500 }}>Não foi possível ler as tarefas: {(q.error as Error).message}</div>
      ) : q.isLoading ? (
        <div style={{ height: 320, borderRadius: 14, background: "var(--pm-s2)" }} />
      ) : st.aba === "minhas" ? (
        <AbaMinhas ctx={ctx} equipe={equipe} euId={euId} euNome={euNome} trocar={trocar} publicas={publicas} privadas={privadas} esquema={esquema}
          onRapida={criarRapida} onNova={abrirNova} onVerConcluidas={() => mudar({ aba: "concluidas" })} />
      ) : st.aba === "empresa" ? (
        <AbaEmpresa ctx={ctx} equipe={equipe} publicas={publicas} esquema={esquema} escopo={escopo}
          pessoa={st.p ?? null} onPessoa={(p) => mudar({ p: p ?? undefined })} grupo={st.g ?? "pessoa"} onGrupo={(g) => mudar({ g: g === "pessoa" ? undefined : g })} onNova={abrirNova} />
      ) : (
        <AbaConcluidas ctx={ctx} feitas={feitas} />
      )}

      {nova && (
        <NovaTarefa inicial={nova} criadoPor={perfil?.nome ?? euNome} onFechar={() => setNova(null)}
          onCriada={(id, tipo) => { setNova(null); recarregar(); if (tipo === "contagem") mudar({ t: id }); }} />
      )}
      {st.t && <DetalheTarefa id={st.t} euId={euId} euNome={euNome} onFechar={() => mudar({ t: undefined })} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Minhas

function AbaMinhas({ ctx, equipe, euId, euNome, trocar, publicas, privadas, esquema, onRapida, onNova, onVerConcluidas }: {
  ctx: Ctx; equipe: MembroEquipe[]; euId: string | null; euNome: string; trocar: (id: string | null) => void;
  publicas: Tarefa[]; privadas: Tarefa[]; esquema: boolean;
  onRapida: (titulo: string, para: string | null, prazo: string) => Promise<boolean>; onNova: (ini?: InicialTarefa) => void; onVerConcluidas: () => void;
}) {
  const [foco, setFoco] = useState<Foco | null>(null);
  const [dePediu, setDePediu] = useState<string | null>(null);
  const [rapida, setRapida] = useState("");
  const [rapidaPara, setRapidaPara] = useState<string>("_eu");
  const [rapidaPrazo, setRapidaPrazo] = useState("");
  const [criando, setCriando] = useState(false);
  const pessoas = equipe.filter((m) => m.id !== ID_EQUIPE);

  if (!euId) {
    return (
      <section style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 640 }}>
        <h2 className="gz-h2">Quem é você?</h2>
        <p style={{ margin: 0, color: "var(--pm-t2)" }}>Este login não está ligado a ninguém da equipe. Escolha o seu nome para ver as suas tarefas neste computador.</p>
        <div className="flex flex-wrap gap-2">
          {pessoas.map((m) => (
            <button key={m.id} type="button" className="gz-chip" style={{ height: 44, paddingLeft: 6, fontWeight: 600 }} onClick={() => trocar(m.id)}>
              <Avatar id={m.id} nome={m.nome} equipe={equipe} size={30} />{m.nome}
            </button>
          ))}
        </div>
      </section>
    );
  }

  const minhas = publicas.filter((t) => t.responsavel_id === euId);
  const abertas = minhas.filter((t) => t.status !== "feito");
  const atrasadas = abertas.filter((t) => t.atrasada);
  const paradas = abertas.filter(estaParada);
  const semPrazo = abertas.filter((t) => !t.prazo);
  const filtra = (t: Tarefa) => passaFoco(t, foco) && (!dePediu || solicitanteDe(t, equipe)?.id === dePediu);
  const aFazer = abertas.filter((t) => t.status === "a_fazer" && filtra(t)).sort(ordemTarefas);
  const fazendo = abertas.filter((t) => t.status === "fazendo" && filtra(t)).sort(ordemTarefas);
  const feitasSemana = minhas.filter((t) => t.status === "feito" && diasDesde(t.concluido_em) <= 7)
    .sort((a, b) => ((a.concluido_em ?? "") < (b.concluido_em ?? "") ? 1 : -1));
  const totalFeitas = minhas.filter((t) => t.status === "feito").length;

  // quem pediu as minhas abertas
  const porPediu = new Map<string, number>();
  for (const t of abertas) { const p = solicitanteDe(t, equipe); if (p && p.id !== euId) porPediu.set(p.id, (porPediu.get(p.id) ?? 0) + 1); }
  // o que eu pedi e está com outra pessoa
  const pediOutros = publicas.filter((t) => t.status !== "feito" && t.responsavel_id !== euId && solicitanteDe(t, equipe)?.id === euId).sort(ordemTarefas);
  const lembretes = privadas.filter((t) => t.status !== "feito").sort(ordemTarefas);

  const partes = [`${abertas.filter((t) => t.status === "a_fazer").length} a fazer`, `${abertas.filter((t) => t.status === "fazendo").length} em andamento`];
  if (atrasadas.length) partes.push(`${atrasadas.length} ${atrasadas.length === 1 ? "atrasada" : "atrasadas"}`);
  if (abertas.length && semPrazo.length === abertas.length) partes.push("nenhuma com prazo");

  const atencao: Array<{ k: Foco; cor: string; titulo: string; detalhe: string }> = [];
  if (atrasadas.length) atencao.push({ k: "atrasadas", cor: "var(--pm-r)", titulo: `${atrasadas.length} com o prazo vencido`, detalhe: atrasadas.slice(0, 3).map((t) => t.titulo).join(" · ") });
  if (paradas.length) atencao.push({ k: "paradas", cor: "oklch(0.62 0.14 65)", titulo: `${paradas.length} ${paradas.length === 1 ? "parada" : "paradas"} há ${PARADA_DIAS} dias ou mais`, detalhe: paradas.slice(0, 3).map((t) => t.titulo).join(" · ") });
  if (semPrazo.length) atencao.push({ k: "semprazo", cor: "var(--pm-bc)", titulo: semPrazo.length === abertas.length ? `Nenhuma das ${abertas.length} tem prazo` : `${semPrazo.length} sem prazo`, detalhe: "Sem prazo, nada aparece como atrasado para quem pediu." });

  async function enviarRapida() {
    const t = rapida.trim();
    if (!t || criando) return;
    setCriando(true);
    const ok = await onRapida(t, rapidaPara === "_eu" ? euId : rapidaPara === SEM_DONO ? null : rapidaPara, rapidaPrazo);
    setCriando(false);
    if (ok) setRapida("");
  }
  const hoje = hojeSP();

  return (
    <div className="flex flex-col gap-5">
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 700, letterSpacing: "-0.01em" }}>
          {abertas.length === 0 ? `${euNome}, nada em aberto com você` : `${euNome}, ${abertas.length} ${abertas.length === 1 ? "tarefa está" : "tarefas estão"} com você`}
        </h2>
        {abertas.length > 0 && <p style={{ margin: 0, color: "var(--pm-t2)" }}>{partes.join(" · ")}</p>}
      </div>

      {atencao.length > 0 && (
        <section style={{ display: "flex", flexDirection: "column" }}>
          <h3 style={{ ...titSecao, marginBottom: 8 }}>Pede atenção</h3>
          {atencao.map((a) => (
            <div key={a.k} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "10px 0", borderTop: "1px solid var(--pm-b)" }}>
              <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: a.cor, flex: "none" }} />
              <div style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={{ fontSize: 14.5, fontWeight: 600 }}>{a.titulo}</span>
                <span style={{ fontSize: 13, color: "var(--pm-t2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.detalhe}</span>
              </div>
              <button type="button" className="gz-btn gz-btn--text" style={{ color: "var(--pm-at)", fontWeight: 600 }} onClick={() => setFoco(foco === a.k ? null : a.k)}>
                {foco === a.k ? "Mostrar todas" : "Ver só essas"}
              </button>
            </div>
          ))}
        </section>
      )}

      <form onSubmit={(e) => { e.preventDefault(); void enviarRapida(); }} style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <input value={rapida} onChange={(e) => setRapida(e.target.value)} maxLength={200} aria-label="Nova tarefa"
          placeholder="Escreva uma tarefa e aperte Enter"
          style={{ flex: "1 1 320px", minWidth: 0, height: 44, boxSizing: "border-box", padding: "0 16px", border: "1px solid var(--pm-bc)", borderRadius: 999, background: "var(--pm-s)", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 15 }} />
        <select value={rapidaPara} onChange={(e) => setRapidaPara(e.target.value)} aria-label="Para quem" style={seletor}>
          <option value="_eu">Para: eu</option>
          {pessoas.filter((m) => m.id !== euId).map((m) => <option key={m.id} value={m.id}>Para: {m.nome}</option>)}
          <option value={SEM_DONO}>Para: qualquer um</option>
        </select>
        <select value={rapidaPrazo} onChange={(e) => setRapidaPrazo(e.target.value)} aria-label="Prazo" style={seletor}>
          <option value="">Sem prazo</option>
          <option value={hoje}>Prazo: hoje</option>
          <option value={somaDias(hoje, 1)}>Prazo: amanhã</option>
          {sextaSP() !== hoje && sextaSP() !== somaDias(hoje, 1) && <option value={sextaSP()}>Prazo: sexta</option>}
        </select>
        <button type="submit" className="gz-btn gz-btn--outline" style={{ height: 36 }} disabled={!rapida.trim() || criando}>Adicionar</button>
      </form>

      {(foco || dePediu) && (
        <div className="flex flex-wrap items-center gap-2">
          <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>Mostrando só:</span>
          {foco && <button type="button" className="gz-chip" data-on="true" onClick={() => setFoco(null)}>{ROTULO_FOCO[foco]} <X className="h-3.5 w-3.5" /></button>}
          {dePediu && <button type="button" className="gz-chip" data-on="true" onClick={() => setDePediu(null)}>pedidas por {equipe.find((m) => m.id === dePediu)?.nome} <X className="h-3.5 w-3.5" /></button>}
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 28, alignItems: "flex-start" }}>
        <div style={{ flex: "999 1 640px", minWidth: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 16, alignItems: "start" }}>
          <section style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            <TituloColuna nome="A fazer" qtd={aFazer.length} />
            <Alvo chave="eu|a_fazer" status="a_fazer" ctx={ctx}>
              {aFazer.length === 0 ? <Vazio>Nada para começar.</Vazio> : aFazer.map((t) => <Cartao key={t.id} t={t} ctx={ctx} />)}
            </Alvo>
          </section>
          <section style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            <TituloColuna nome="Fazendo" qtd={fazendo.length} />
            <Alvo chave="eu|fazendo" status="fazendo" ctx={ctx}>
              {fazendo.length === 0 ? <Vazio>Nada em andamento.</Vazio> : fazendo.map((t) => <Cartao key={t.id} t={t} ctx={ctx} />)}
            </Alvo>
          </section>
          <section style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            <TituloColuna nome="Feito esta semana" qtd={feitasSemana.length} />
            <Alvo chave="eu|feito" status="feito" ctx={ctx}>
              {feitasSemana.length === 0 ? <Vazio>Arraste para cá ou use Concluir.</Vazio> : feitasSemana.map((t) => <LinhaFeita key={t.id} t={t} ctx={ctx} />)}
            </Alvo>
            {totalFeitas > feitasSemana.length && (
              <div><button type="button" className="gz-btn gz-btn--text" style={{ color: "var(--pm-at)", fontWeight: 600 }} onClick={onVerConcluidas}>Ver todas as concluídas</button></div>
            )}
          </section>
        </div>

        <aside style={{ flex: "1 1 280px", maxWidth: 360, display: "flex", flexDirection: "column", gap: 18, minWidth: 0 }}>
          {porPediu.size > 0 && (
            <BlocoLateral titulo="Quem pediu">
              {[...porPediu.entries()].sort((a, b) => b[1] - a[1]).map(([id, qtd]) => {
                const m = equipe.find((x) => x.id === id);
                return (
                  <button key={id} type="button" aria-pressed={dePediu === id} onClick={() => setDePediu(dePediu === id ? null : id)}
                    style={{ fontFamily: "inherit", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, width: "100%", height: 44, padding: "0 10px", border: `1px solid ${dePediu === id ? "var(--pm-a)" : "var(--pm-b)"}`, borderRadius: 12, background: dePediu === id ? "var(--pm-as)" : "var(--pm-s)", color: "var(--pm-t)", fontSize: 14, fontWeight: 600, textAlign: "left" }}>
                    <Avatar id={id} nome={m?.nome} equipe={equipe} size={26} />
                    <span style={{ flex: "1 1 auto" }}>{m?.nome}</span>
                    <span style={{ fontSize: 13, fontWeight: 500, color: "var(--pm-t2)" }}>{qtd} {qtd === 1 ? "aberta" : "abertas"}</span>
                  </button>
                );
              })}
            </BlocoLateral>
          )}
          <BlocoLateral titulo="Pedi para outros" qtd={pediOutros.length}>
            {pediOutros.length === 0
              ? <p style={{ margin: 0, fontSize: 13.5, color: "var(--pm-t2)" }}>Nenhuma tarefa sua com outra pessoa agora. O que você passar para alguém aparece aqui, com o andamento.</p>
              : pediOutros.map((t) => (
                <button key={t.id} type="button" onClick={() => ctx.abrir(t.id)}
                  style={{ fontFamily: "inherit", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, width: "100%", minHeight: 52, padding: "8px 10px", border: "1px solid var(--pm-b)", borderRadius: 12, background: "var(--pm-s)", color: "var(--pm-t)", textAlign: "left" }}>
                  <Avatar id={semDono(t) ? null : t.responsavel_id} nome={semDono(t) ? "EQ" : t.responsavel} equipe={equipe} size={26} />
                  <span style={{ flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontSize: 14, fontWeight: 600, overflowWrap: "anywhere" }}>{t.titulo}</span>
                    <span style={{ fontSize: 12, color: t.atrasada ? "var(--pm-r)" : "var(--pm-t2)" }}>
                      {semDono(t) ? "sem dono" : `com ${t.responsavel}`}{t.prazo ? ` · ${t.atrasada ? "atrasada, " : "até "}${rotuloPrazo(t.prazo)}` : ""}
                    </span>
                  </span>
                  <span style={pilula(t.status === "fazendo" ? "var(--pm-as)" : "var(--pm-s2)", t.status === "fazendo" ? "var(--pm-at)" : "var(--pm-t2)")}>{t.status === "fazendo" ? "Fazendo" : "A fazer"}</span>
                </button>
              ))}
            <div><button type="button" className="gz-btn gz-btn--outline" onClick={() => onNova({ resp: SEM_DONO })}><ArrowRightLeft className="h-4 w-4" />Passar uma tarefa</button></div>
          </BlocoLateral>
          {esquema && (
            <BlocoLateral titulo="Só eu vejo" qtd={lembretes.length} icone={<Lock className="h-3.5 w-3.5" />}>
              {lembretes.length === 0
                ? <p style={{ margin: 0, fontSize: 13.5, color: "var(--pm-t2)" }}>Lembretes pessoais ficam aqui e não entram no quadro da empresa.</p>
                : lembretes.map((t) => (
                  <div key={t.id} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, padding: "6px 10px", border: "1px solid var(--pm-b)", borderRadius: 12, background: "var(--pm-s)" }}>
                    <button type="button" aria-label={`Concluir: ${t.titulo}`} onClick={() => ctx.mover(t, "feito")}
                      style={{ width: 22, height: 22, borderRadius: 6, border: "1.5px solid var(--pm-bc)", background: "var(--pm-s)", cursor: "pointer", flex: "none" }} />
                    <button type="button" onClick={() => ctx.abrir(t.id)} style={{ flex: "1 1 auto", minWidth: 0, border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer", fontFamily: "inherit", color: "var(--pm-t)", fontSize: 14, fontWeight: 500, overflowWrap: "anywhere" }}>
                      {t.titulo}
                    </button>
                    {t.prazo && <span style={{ fontSize: 12, color: t.atrasada ? "var(--pm-r)" : "var(--pm-t2)", whiteSpace: "nowrap" }}>{rotuloPrazo(t.prazo)}</span>}
                  </div>
                ))}
              <div><button type="button" className="gz-btn gz-btn--outline" onClick={() => onNova({ privada: true })}><Plus className="h-4 w-4" />Novo lembrete</button></div>
            </BlocoLateral>
          )}
        </aside>
      </div>
    </div>
  );
}

function BlocoLateral({ titulo, qtd, icone, children }: { titulo: string; qtd?: number; icone?: ReactNode; children: ReactNode }) {
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10, paddingBottom: 18, borderBottom: "1px solid var(--pm-b)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h3 style={{ ...titSecao, display: "flex", alignItems: "center", gap: 6 }}>{icone}{titulo}</h3>
        {!!qtd && <span style={contador}>{qtd}</span>}
      </div>
      {children}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Empresa

function AbaEmpresa({ ctx, equipe, publicas, esquema, escopo, pessoa, onPessoa, grupo, onGrupo, onNova }: {
  ctx: Ctx; equipe: MembroEquipe[]; publicas: Tarefa[]; esquema: boolean; escopo: "tudo" | "galpao";
  pessoa: string | null; onPessoa: (p: string | null) => void; grupo: GrupoTarefas; onGrupo: (g: GrupoTarefas) => void; onNova: (ini?: InicialTarefa) => void;
}) {
  const [foco, setFoco] = useState<Foco | null>(null);
  const [tipo, setTipo] = useState<"todos" | TipoTarefa>("todos");
  const [area, setArea] = useState<string>("todas");
  const [busca, setBusca] = useState("");
  const pessoas = equipe.filter((m) => m.id !== ID_EQUIPE);
  const abertas = publicas.filter((t) => t.status !== "feito");
  const areas = [...new Set(publicas.map((t) => areaDe(t)).filter((a): a is string => !!a))].sort();
  const termo = busca.trim().toLowerCase();
  const filtra = (t: Tarefa) =>
    (tipo === "todos" || t.tipo === tipo) && (area === "todas" || (areaDe(t) ?? "_sem") === area) &&
    (!termo || t.titulo.toLowerCase().includes(termo) || (t.descricao ?? "").toLowerCase().includes(termo));
  const base = publicas.filter(filtra);
  const vivas = base.filter((t) => t.status !== "feito" && passaFoco(t, foco));
  const feitas7 = base.filter((t) => t.status === "feito" && diasDesde(t.concluido_em) <= 7)
    .sort((a, b) => ((a.concluido_em ?? "") < (b.concluido_em ?? "") ? 1 : -1));
  const nAbertas = (id: string) => abertas.filter((t) => donoId(t) === id).length;
  const semDonoTem = abertas.some(semDono);
  const col = (lista: Tarefa[], s: StatusTarefa) => lista.filter((t) => t.status === s).sort(ordemTarefas);

  const grade: CSSProperties = { flex: "999 1 560px", minWidth: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: 12, alignItems: "start" };
  const lateral: CSSProperties = { flex: "1 1 150px", maxWidth: 190, display: "flex", flexDirection: "column", gap: 10, minWidth: 0 };

  function celulas(chave: string, lista: Tarefa[], feitas: Tarefa[], pessoaId: string | null | undefined, mostrarDono: boolean) {
    const a = col(lista, "a_fazer"), f = col(lista, "fazendo");
    return (
      <div style={grade}>
        <Alvo chave={`${chave}|a_fazer`} status="a_fazer" pessoa={pessoaId} ctx={ctx}>
          {a.length === 0 ? <Vazio>nada aqui</Vazio> : a.map((t) => <Cartao key={t.id} t={t} ctx={ctx} mostrarDono={mostrarDono} />)}
        </Alvo>
        <Alvo chave={`${chave}|fazendo`} status="fazendo" pessoa={pessoaId} ctx={ctx}>
          {f.length === 0 ? <Vazio>nada aqui</Vazio> : f.map((t) => <Cartao key={t.id} t={t} ctx={ctx} mostrarDono={mostrarDono} />)}
        </Alvo>
        <Alvo chave={`${chave}|feito`} status="feito" pessoa={pessoaId} ctx={ctx}>
          {feitas.length === 0 ? <Vazio>nada aqui</Vazio> : feitas.slice(0, 5).map((t) => <LinhaFeita key={t.id} t={t} ctx={ctx} mostrarDono={mostrarDono} />)}
          {feitas.length > 5 && <Vazio>e mais {feitas.length - 5}</Vazio>}
        </Alvo>
      </div>
    );
  }

  // raias: por pessoa (com "sem dono" no fim), por área ou nenhuma
  type Raia = { chave: string; titulo: string; avatar?: { id: string | null; nome: string }; pessoaId?: string | null; lista: Tarefa[]; feitas: Tarefa[]; nova: InicialTarefa };
  let raias: Raia[] = [];
  if (grupo === "pessoa") {
    const ids = [...pessoas.map((m) => m.id), SEM_DONO].filter((id) => !pessoa || pessoa === id);
    raias = ids.map((id) => {
      const m = pessoas.find((x) => x.id === id);
      return {
        chave: id, titulo: m?.nome ?? "Sem dono", avatar: { id: m?.id ?? null, nome: m?.nome ?? "EQ" }, pessoaId: m?.id ?? null,
        lista: vivas.filter((t) => donoId(t) === id), feitas: foco ? [] : feitas7.filter((t) => donoId(t) === id), nova: { resp: m?.id ?? SEM_DONO },
      };
    });
  } else {
    const doFiltro = (t: Tarefa) => !pessoa || donoId(t) === pessoa;
    const v = vivas.filter(doFiltro), fe = foco ? [] : feitas7.filter(doFiltro);
    if (grupo === "area") {
      const chaves = [...new Set([...v, ...fe].map((t) => areaDe(t) ?? "_sem"))].sort((a, b) => (a === "_sem" ? 1 : b === "_sem" ? -1 : a.localeCompare(b)));
      raias = chaves.map((k) => ({
        chave: `a:${k}`, titulo: k === "_sem" ? "Sem área" : k, lista: v.filter((t) => (areaDe(t) ?? "_sem") === k), feitas: fe.filter((t) => (areaDe(t) ?? "_sem") === k),
        nova: { area: k === "_sem" ? "" : k },
      }));
    } else {
      raias = [{ chave: "tudo", titulo: "", lista: v, feitas: fe, nova: {} }];
    }
  }
  const nCol = (s: StatusTarefa) => raias.reduce((x, r) => x + r.lista.filter((t) => t.status === s).length, 0);
  const nFeitas = raias.reduce((x, r) => x + r.feitas.length, 0);
  const cont = { atrasadas: abertas.filter((t) => t.atrasada).length, semprazo: abertas.filter((t) => !t.prazo).length, paradas: abertas.filter(estaParada).length };

  return (
    <div className="flex flex-col gap-4">
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, lineHeight: "28px", fontWeight: 700, letterSpacing: "-0.01em" }}>
          {escopo === "galpao" ? "Tarefas do galpão" : "Tudo o que está aberto na empresa"}
        </h2>
        <p style={{ margin: 0, color: "var(--pm-t2)" }}>
          {abertas.length} {abertas.length === 1 ? "aberta" : "abertas"}
          {cont.atrasadas ? ` · ${cont.atrasadas} ${cont.atrasadas === 1 ? "atrasada" : "atrasadas"}` : ""}
          {cont.semprazo ? ` · ${cont.semprazo} sem prazo` : ""}
          {" · "}arraste um cartão para mudar a etapa ou passar para outra pessoa
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="gz-chip" data-on={!pessoa} style={{ height: 36, fontWeight: 600 }} onClick={() => onPessoa(null)}>Todos <span style={{ fontWeight: 500 }}>{abertas.length}</span></button>
        {pessoas.map((m) => (
          <button key={m.id} type="button" className="gz-chip" data-on={pessoa === m.id} style={{ height: 36, paddingLeft: 5, gap: 8, fontWeight: 600 }} onClick={() => onPessoa(pessoa === m.id ? null : m.id)}>
            <Avatar id={m.id} nome={m.nome} equipe={equipe} size={26} />{m.nome}<span style={{ fontWeight: 500, color: "var(--pm-t2)" }}>{nAbertas(m.id)}</span>
          </button>
        ))}
        {semDonoTem && (
          <button type="button" className="gz-chip" data-on={pessoa === SEM_DONO} style={{ height: 36, fontWeight: 600 }} onClick={() => onPessoa(pessoa === SEM_DONO ? null : SEM_DONO)}>
            Sem dono <span style={{ fontWeight: 500, color: "var(--pm-t2)" }}>{nAbertas(SEM_DONO)}</span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>Agrupar por</span>
        <div role="group" aria-label="Agrupar por" style={{ display: "inline-flex", border: "1px solid var(--pm-bc)", borderRadius: 999, overflow: "hidden", background: "var(--pm-s)" }}>
          {(([["pessoa", "Pessoa"], ["area", "Área"], ["nenhum", "Sem grupo"]] as Array<[GrupoTarefas, string]>).filter(([g]) => g !== "area" || esquema || areas.length > 1)).map(([g, nome]) => (
            <button key={g} type="button" aria-pressed={grupo === g} onClick={() => onGrupo(g)}
              style={{ fontFamily: "inherit", cursor: "pointer", height: 32, padding: "0 14px", border: 0, background: grupo === g ? "var(--pm-a)" : "transparent", color: grupo === g ? "var(--pm-oa)" : "var(--pm-t)", fontSize: 13.5, fontWeight: grupo === g ? 600 : 500 }}>
              {nome}
            </button>
          ))}
        </div>
        <span aria-hidden="true" style={{ width: 1, height: 20, background: "var(--pm-b)", margin: "0 4px" }} />
        {areas.length > 1 && (
          <select value={area} onChange={(e) => setArea(e.target.value)} aria-label="Área" style={seletor}>
            <option value="todas">Todas as áreas</option>
            {areas.map((a) => <option key={a} value={a}>{a}</option>)}
            <option value="_sem">Sem área</option>
          </select>
        )}
        <select value={tipo} onChange={(e) => setTipo(e.target.value as typeof tipo)} aria-label="Tipo" style={seletor}>
          <option value="todos">Todos os tipos</option>
          <option value="outro">Tarefa</option>
          <option value="contagem">Contagem de estoque</option>
          <option value="organizacao">Organização</option>
        </select>
        {(["atrasadas", "semprazo", "paradas"] as Foco[]).filter((f) => cont[f] > 0).map((f) => (
          <button key={f} type="button" className="gz-chip" data-on={foco === f} onClick={() => setFoco(foco === f ? null : f)}>
            {f === "atrasadas" ? "Atrasadas" : f === "semprazo" ? "Sem prazo" : `Paradas há ${PARADA_DIAS}+ dias`} · {cont[f]}
          </button>
        ))}
        <label style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 8, height: 36, padding: "0 14px", border: "1px solid var(--pm-bc)", borderRadius: 999, background: "var(--pm-s)", color: "var(--pm-t2)" }}>
          <Search className="h-4 w-4" />
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar tarefa" aria-label="Buscar tarefa"
            style={{ border: 0, outline: 0, background: "transparent", fontFamily: "inherit", fontSize: 13.5, color: "var(--pm-t)", width: 150 }} />
        </label>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, padding: grupo === "nenhum" ? 0 : "0 14px" }}>
        {grupo !== "nenhum" && <div style={{ flex: "1 1 150px", maxWidth: 190 }} />}
        <div style={{ ...grade, alignItems: "center" }}>
          <TituloColuna nome="A fazer" qtd={nCol("a_fazer")} />
          <TituloColuna nome="Fazendo" qtd={nCol("fazendo")} />
          <TituloColuna nome="Feito em 7 dias" qtd={nFeitas} />
        </div>
      </div>

      {raias.map((r) => {
        const vazia = r.lista.length === 0 && r.feitas.length === 0;
        if (grupo === "nenhum") return <div key={r.chave} style={{ display: "flex" }}>{celulas(r.chave, r.lista, r.feitas, undefined, true)}</div>;
        if (vazia && !ctx.drag) {
          return (
            <section key={r.chave} style={{ border: "1px solid var(--pm-b)", borderRadius: 16, padding: "10px 14px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              {r.avatar && <Avatar id={r.avatar.id} nome={r.avatar.nome} equipe={equipe} size={28} />}
              <span style={{ fontSize: 14.5, fontWeight: 700 }}>{r.titulo}</span>
              <span style={{ flex: "1 1 200px", fontSize: 13, color: "var(--pm-t2)" }}>
                {r.chave === SEM_DONO ? "Tarefas sem dono ficam aqui até alguém pegar." : foco ? "Nada neste filtro." : "Nada em aberto."}
              </span>
              <button type="button" className="gz-btn gz-btn--outline" onClick={() => onNova(r.nova)}><Plus className="h-4 w-4" />Tarefa</button>
            </section>
          );
        }
        const nA = r.lista.filter((t) => t.status === "a_fazer").length, nF = r.lista.filter((t) => t.status === "fazendo").length;
        return (
          <section key={r.chave} style={{ background: "var(--pm-s2)", borderRadius: 16, padding: 14, display: "flex", flexWrap: "wrap", gap: 14, alignItems: "flex-start" }}>
            <div style={lateral}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                {r.avatar
                  ? <Avatar id={r.avatar.id} nome={r.avatar.nome} equipe={equipe} size={36} />
                  : <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: corArea(r.titulo === "Sem área" ? null : r.titulo), flex: "none" }} />}
                <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <span style={{ fontSize: 15, fontWeight: 700, overflowWrap: "anywhere" }}>{r.titulo}</span>
                  <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>{[nA ? `${nA} a fazer` : "", nF ? `${nF} fazendo` : ""].filter(Boolean).join(" · ") || "nada em aberto"}</span>
                </div>
              </div>
              <div><button type="button" className="gz-btn gz-btn--outline" onClick={() => onNova(r.nova)}><Plus className="h-4 w-4" />Tarefa</button></div>
            </div>
            {celulas(r.chave, r.lista, r.feitas, grupo === "pessoa" ? r.pessoaId : undefined, grupo !== "pessoa")}
          </section>
        );
      })}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Concluídas (e arquivadas)

function AbaConcluidas({ ctx, feitas }: { ctx: Ctx; feitas: Tarefa[] }) {
  const [arquivadas, setArquivadas] = useState(false);
  const [busca, setBusca] = useState("");
  const [mostrar, setMostrar] = useState(50);
  const arqQ = useQuery({
    queryKey: ["fulfillment", "tarefas", true],
    enabled: arquivadas,
    queryFn: async (): Promise<Tarefa[]> => {
      const { data, error } = await supabaseExternal.from("view_fulfillment_tarefas").select("*").not("arquivado_em", "is", null).order("criado_em", { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as Tarefa[];
    },
  });
  const termo = busca.trim().toLowerCase();
  const base = (arquivadas ? (arqQ.data ?? []) : feitas).filter((t) => !termo || t.titulo.toLowerCase().includes(termo) || (t.responsavel ?? "").toLowerCase().includes(termo));
  const lista = [...base].sort((a, b) => ((a.concluido_em ?? a.arquivado_em ?? a.criado_em) < (b.concluido_em ?? b.arquivado_em ?? b.criado_em) ? 1 : -1));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="gz-chip" data-on={!arquivadas} onClick={() => setArquivadas(false)}>Concluídas</button>
        <button type="button" className="gz-chip" data-on={arquivadas} onClick={() => setArquivadas(true)}>Arquivadas</button>
        <label className="gz-search" style={{ marginLeft: "auto", width: 320, height: 36 }}>
          <Search className="h-4 w-4" style={{ color: "var(--pm-t3)" }} />
          <input value={busca} onChange={(e) => { setBusca(e.target.value); setMostrar(50); }} placeholder="Buscar pelo título ou pela pessoa" aria-label="Buscar" />
        </label>
      </div>
      {arquivadas && arqQ.isLoading ? (
        <div style={{ height: 160, borderRadius: 14, background: "var(--pm-s2)" }} />
      ) : lista.length === 0 ? (
        <p style={{ margin: 0, color: "var(--pm-t2)" }}>{arquivadas ? "Nenhuma tarefa arquivada." : "Nenhuma tarefa concluída."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>Tarefa</th><th>Área</th><th>Com quem</th><th>Pedido por</th><th>{arquivadas ? "Situação" : "Concluída"}</th></tr></thead>
            <tbody>
              {lista.slice(0, mostrar).map((t) => {
                const pediu = solicitanteDe(t, ctx.equipe);
                return (
                  <tr key={t.id} style={{ cursor: "pointer" }} onClick={() => ctx.abrir(t.id)}>
                    <td style={{ minWidth: 260 }}>
                      <button type="button" onClick={(e) => { e.stopPropagation(); ctx.abrir(t.id); }} style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", cursor: "pointer", fontFamily: "inherit", fontSize: 14, fontWeight: 600, color: "var(--pm-t)" }}>{t.titulo}</button>
                    </td>
                    <td><MarcaArea t={t} /></td>
                    <td>{t.responsavel ?? "—"}</td>
                    <td>{pediu?.nome ?? t.criado_por ?? "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {t.status === "feito" && t.concluido_em ? `${ddmm(new Date(t.concluido_em).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }))}${t.concluido_por ? ` · ${t.concluido_por}` : ""}` : t.status === "fazendo" ? "Fazendo" : t.status === "a_fazer" ? "A fazer" : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {lista.length > mostrar && (
            <div style={{ paddingTop: 12 }}><button type="button" className="gz-btn gz-btn--outline" onClick={() => setMostrar(mostrar + 50)}>Mostrar mais ({lista.length - mostrar})</button></div>
          )}
        </div>
      )}
    </div>
  );
}
