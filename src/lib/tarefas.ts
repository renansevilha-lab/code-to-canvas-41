// Tarefas (quadro pessoal + quadro da empresa, 03/dez/2026): tipos, quem é "eu" e as contas comuns.
// Banco: fulfillment_tarefas / view_fulfillment_tarefas (+ docs/tarefas-reforma.sql: área, urgente, só eu vejo,
// quem pediu, conversa e login → pessoa). Enquanto as colunas novas não existem, `useEsquemaTarefas()` devolve
// false e a tela esconde esses campos.
import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { useAuth } from "@/hooks/useAuth";
import { usePerfil } from "@/hooks/usePerfil";

export type TipoTarefa = "contagem" | "organizacao" | "outro";
export type StatusTarefa = "a_fazer" | "fazendo" | "feito";
export interface ChecklistItem { texto: string; feito: boolean }
export interface Tarefa {
  id: string; tipo: TipoTarefa; titulo: string; descricao: string | null; status: StatusTarefa;
  responsavel_id: string | null; responsavel: string | null; prazo: string | null;
  checklist: ChecklistItem[]; contagem_cega: boolean;
  criado_por: string | null; criado_em: string; atualizado_em?: string | null; iniciado_em?: string | null;
  concluido_em: string | null; concluido_por: string | null;
  arquivado_em: string | null; ajuste_em: string | null; ajuste_por: string | null;
  n_itens: number; n_contados: number; n_divergentes: number; unidades_divergentes: number; n_ajustados: number;
  n_checklist: number; n_checklist_feitos: number; atrasada: boolean;
  // colunas novas (docs/tarefas-reforma.sql) — ausentes até a mudança do banco
  area?: string | null; urgente?: boolean | null; privada_de?: string | null; solicitante_id?: string | null;
  n_comentarios?: number | null; ultimo_comentario_em?: string | null;
}
export interface MembroEquipe { id: string; nome: string; discord_user_id: string | null }

/** id do "membro" que representa a equipe inteira (tarefa sem dono: qualquer um pega). */
export const ID_EQUIPE = "equipe";
export const AREAS_PADRAO = ["Galpão", "Compras de insumo", "Sistema e acessos", "Financeiro", "Anúncios"];
export const PARADA_DIAS = 30;
const CHAVE_EU = "tarefas.eu";
const CHAVE_VISTOS = "tarefas.vistos";

export const norm = (s: string | null | undefined) =>
  (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
export const iniciais = (nome: string | null | undefined) =>
  (nome ?? "?").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().slice(0, 2).toUpperCase() || "?";

export function useEquipeTarefas() {
  return useQuery({
    queryKey: ["tarefas", "equipe"],
    staleTime: 30 * 60_000,
    queryFn: async (): Promise<MembroEquipe[]> => {
      const { data, error } = await supabaseExternal.from("equipe_membros").select("id, nome, discord_user_id").eq("ativo", true).order("ordem");
      if (error) throw error;
      return (data ?? []) as MembroEquipe[];
    },
  });
}

/** true quando o banco já tem as colunas novas (área, urgente, só eu vejo, quem pediu, conversa). */
export function useEsquemaTarefas(): boolean {
  const q = useQuery({
    queryKey: ["tarefas", "esquema"],
    staleTime: 10 * 60_000,
    // enquanto as colunas não existem, confere de novo a cada 10 min (a mudança do banco entra à noite)
    refetchInterval: (q) => (q.state.data === true ? false : 10 * 60_000),
    queryFn: async (): Promise<boolean> => {
      const { error } = await supabaseExternal.from("fulfillment_tarefas").select("id, area").limit(1);
      return !error;
    },
  });
  return q.data === true;
}

/** Quem é "eu" no quadro: o nome escolhido neste navegador, senão a pessoa ligada ao login, senão o nome do perfil. */
export function useEu(equipe: MembroEquipe[], esquema: boolean) {
  const { user } = useAuth();
  const { perfil } = usePerfil();
  const [escolha, setEscolha] = useState<string | null>(() => {
    try { return typeof window === "undefined" ? null : window.localStorage.getItem(CHAVE_EU); } catch { return null; }
  });
  const loginQ = useQuery({
    queryKey: ["tarefas", "login-membro", user?.id ?? null],
    enabled: esquema && !!user?.id,
    staleTime: 30 * 60_000,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await supabaseExternal.from("equipe_membro_login").select("membro_id").eq("user_id", user!.id).maybeSingle();
      if (error) return null;
      return (data as { membro_id: string } | null)?.membro_id ?? null;
    },
  });
  const pessoas = equipe.filter((m) => m.id !== ID_EQUIPE);
  const porNome = pessoas.find((m) => norm(m.nome) === norm(perfil?.nome))?.id ?? null;
  const doLogin = (loginQ.data && pessoas.some((m) => m.id === loginQ.data) ? loginQ.data : null) ?? porNome;
  const euId = escolha && pessoas.some((m) => m.id === escolha) ? escolha : doLogin;
  const trocar = useCallback((id: string | null) => {
    setEscolha(id);
    try { if (id) window.localStorage.setItem(CHAVE_EU, id); else window.localStorage.removeItem(CHAVE_EU); } catch { /* sem storage */ }
  }, []);
  const eu = pessoas.find((m) => m.id === euId) ?? null;
  return { euId, eu, euNome: eu?.nome ?? perfil?.nome ?? "app", doLogin, trocar, userId: user?.id ?? null, pronto: !esquema || !user?.id || !loginQ.isLoading };
}

/** Quem pediu: a coluna nova, senão a pessoa cujo nome é o de quem criou. */
export function solicitanteDe(t: Tarefa, equipe: MembroEquipe[]): MembroEquipe | null {
  if (t.solicitante_id) return equipe.find((m) => m.id === t.solicitante_id) ?? null;
  return equipe.find((m) => m.id !== ID_EQUIPE && norm(m.nome) === norm(t.criado_por)) ?? null;
}
/** Tarefa sem dono (ninguém ou "Equipe"): qualquer um pega. */
export const semDono = (t: Tarefa) => !t.responsavel_id || t.responsavel_id === ID_EQUIPE;
/** Tarefa do galpão (o recorte da aba do Fulfillment). */
export const ehGalpao = (t: Tarefa) => (t.area ? t.area === "Galpão" : t.tipo !== "outro");
export const areaDe = (t: Tarefa) => t.area ?? (t.tipo !== "outro" ? "Galpão" : null);

export const hojeSP = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
export function somaDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
/** A próxima sexta-feira (hoje, se hoje é sexta). */
export function sextaSP(): string {
  const hoje = hojeSP();
  const dow = new Date(`${hoje}T12:00:00Z`).getUTCDay();
  return somaDias(hoje, (5 - dow + 7) % 7);
}
const DIAS_SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
export const ddmm = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "");
export function rotuloPrazo(prazo: string): string {
  const hoje = hojeSP();
  if (prazo === hoje) return "hoje";
  if (prazo === somaDias(hoje, 1)) return "amanhã";
  if (prazo === somaDias(hoje, -1)) return "ontem";
  const dia = DIAS_SEMANA[new Date(`${prazo}T12:00:00Z`).getUTCDay()];
  return `${dia}, ${ddmm(prazo)}`;
}
/** dias corridos (em São Paulo) entre uma data/hora e hoje */
export function diasDesde(iso: string | null | undefined): number {
  if (!iso) return 0;
  const dia = new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const a = Date.parse(`${dia}T12:00:00Z`), b = Date.parse(`${hojeSP()}T12:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}
export function rotuloHa(iso: string | null | undefined): string {
  const d = diasDesde(iso);
  if (d === 0) return "hoje";
  if (d === 1) return "ontem";
  if (d <= 30) return `há ${d} dias`;
  return `em ${ddmm(new Date(iso!).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }))}`;
}
/** dias sem nenhum movimento (edição, mudança de etapa ou comentário) numa tarefa aberta */
export function diasParada(t: Tarefa): number {
  const ult = [t.atualizado_em, t.ultimo_comentario_em, t.criado_em].filter(Boolean).map((x) => Date.parse(x as string));
  return diasDesde(new Date(Math.max(...ult)).toISOString());
}
export const estaParada = (t: Tarefa) => t.status !== "feito" && diasParada(t) >= PARADA_DIAS;

/** urgente → atrasada → prazo mais próximo → mais nova */
export function ordemTarefas(a: Tarefa, b: Tarefa): number {
  const u = Number(!!b.urgente) - Number(!!a.urgente);
  if (u) return u;
  const at = Number(b.atrasada) - Number(a.atrasada);
  if (at) return at;
  if (a.prazo && b.prazo && a.prazo !== b.prazo) return a.prazo < b.prazo ? -1 : 1;
  if (!!a.prazo !== !!b.prazo) return a.prazo ? -1 : 1;
  return a.criado_em < b.criado_em ? 1 : -1;
}

// cores: pessoa pela posição na equipe, área pelo nome (texto sempre no tom neutro; a cor é só o marcador)
const CORES_PESSOA: Array<[string, string]> = [
  ["oklch(0.945 0.03 262)", "oklch(0.42 0.2 262)"],
  ["oklch(0.92 0.06 70)", "oklch(0.36 0.09 60)"],
  ["oklch(0.92 0.05 152)", "oklch(0.33 0.09 152)"],
  ["oklch(0.92 0.04 340)", "oklch(0.38 0.12 340)"],
  ["oklch(0.9 0.008 285)", "oklch(0.3 0.012 285)"],
  ["oklch(0.92 0.05 210)", "oklch(0.36 0.08 220)"],
];
export function corPessoa(id: string | null | undefined, equipe: MembroEquipe[]): { bg: string; fg: string } {
  const i = equipe.filter((m) => m.id !== ID_EQUIPE).findIndex((m) => m.id === id);
  const [bg, fg] = i < 0 ? ["var(--pm-s2)", "var(--pm-t2)"] : CORES_PESSOA[i % CORES_PESSOA.length];
  return { bg, fg };
}
const CORES_AREA: Record<string, string> = {
  "galpao": "oklch(0.5 0.12 152)", "compras de insumo": "oklch(0.62 0.14 65)", "sistema e acessos": "oklch(0.5 0.21 262)",
  "financeiro": "oklch(0.5 0.13 200)", "anuncios": "oklch(0.55 0.17 330)",
};
export function corArea(area: string | null | undefined): string {
  const k = norm(area);
  if (CORES_AREA[k]) return CORES_AREA[k];
  let h = 0;
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) % 360;
  return k ? `oklch(0.55 0.13 ${h})` : "var(--pm-bc)";
}

// conversa: o que já foi visto neste navegador (para o ponto de "comentário novo" no cartão)
function lerVistos(): Record<string, string> {
  try { return JSON.parse(window.localStorage.getItem(CHAVE_VISTOS) ?? "{}") as Record<string, string>; } catch { return {}; }
}
export function marcarConversaVista(id: string) {
  try {
    const v = lerVistos();
    v[id] = new Date().toISOString();
    const chaves = Object.keys(v);
    if (chaves.length > 300) for (const k of chaves.sort((a, b) => (v[a] < v[b] ? -1 : 1)).slice(0, chaves.length - 300)) delete v[k];
    window.localStorage.setItem(CHAVE_VISTOS, JSON.stringify(v));
  } catch { /* sem storage */ }
}
export function temComentarioNovo(t: Tarefa): boolean {
  if (!t.ultimo_comentario_em) return false;
  const visto = typeof window === "undefined" ? undefined : lerVistos()[t.id];
  return !visto || visto < t.ultimo_comentario_em;
}

/** Aviso no Discord pela porta única (canal fulfilment). Melhor-esforço. */
export async function avisarDiscordTarefas(payload: { titulo: string; descricao?: string; nivel?: "info" | "aviso" | "ok" | "erro"; marcar?: string[] }): Promise<boolean> {
  try {
    const { data, error } = await supabaseExternal.functions.invoke("discord-notify", {
      body: { canal: "fulfilment", rodape: "Tarefas", ...payload },
    });
    return !error && !!(data as { enviado?: boolean } | null)?.enviado;
  } catch {
    return false;
  }
}
