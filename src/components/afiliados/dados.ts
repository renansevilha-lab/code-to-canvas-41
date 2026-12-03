// Afiliados do TikTok Shop (loja ACZ) — dados e regras comuns da tela (reforma de 02/dez/2026).
// Fontes: view_tiktok_afiliados_criadores (ranking + situação), view_tiktok_afiliados_produtos (comissão aberta e
// margem SEM a comissão de afiliado), tiktok_afiliados_painel() (números do topo), tiktok_afiliados_* (espelho do
// TikTok, cron tiktok-afiliados-sync) e a edge fn tiktok-afiliados (conversas ao vivo e as escritas).
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";

export type Filtro = "todos" | "aprovados" | "novos" | "sem_resposta" | "conosco";

export type Situacao =
  | "vendendo" | "amostra_aprovar" | "amostra_andamento" | "convidado" | "mensagem"
  | "amostra_entregue" | "amostra_sem_resposta" | "amostra_cancelada" | "novo";

export interface Criador {
  open_id: string; username: string; nome: string | null; seguidores: number | null; nivel: number | null;
  vendas_brl: number | null; parte_pets: number | null; vendas_pets_brl: number | null; no_ranking: boolean;
  dados: {
    com?: number | null; video?: number | null; live?: number | null; post?: number | null; idade?: string | null; fem?: number | null;
    uf?: string[] | null; ticket?: number | null; videos?: number | null; lives?: number | null; bio?: string | null; gpm?: number | null;
  } | null;
  aprovado: boolean; aprovado_por: string | null; aprovado_em: string | null;
  pedidos: number; vendas_conosco: number; comissao_conosco: number; ultima_venda: string | null;
  amostras: number; amostras_sem_resposta: number; amostras_concluidas: number;
  amostra_status: string | null; amostra_expira: string | null; amostra_produto: string | null;
  msg_em: string | null; convite_em: string | null; situacao: Situacao;
}

export interface ProdutoSku {
  product_id: string; collab_id: string | null; titulo: string; imagem: string | null; comissao_aberta_pct: number | null;
  status_produto: string | null; criadores_conteudo: number | null; criadores_vitrine: number | null; bumi: boolean;
  sku_id: string | null; seller_sku: string | null; preco: number | null; cmv: number | null; vendas_30d: number | null; foto: string | null;
  mc_sem_afiliado: number | null; mc_sem_afiliado_pct: number | null; parte_afiliado_na_taxa: number | null;
}
export interface Produto {
  id: string; titulo: string; imagem: string | null; comissaoAberta: number; vendas30d: number; skus: ProdutoSku[];
  precoMin: number | null; precoMax: number | null; semCusto: boolean; criadoresConteudo: number; criadoresVitrine: number;
}

export interface Painel {
  vendas_30d: number; pedidos_30d: number; comissao_30d: number; criadores_vendendo_30d: number; convites_ativos: number;
  amostras_aprovar: number; amostras_vencem_24h: number; amostras_sem_resposta: number; nao_enviamos: number; sincronizado_em: string | null;
}

export interface Msg { id: string; remetente: string; tipo: string; texto: string; quando: number; apply_id?: string }
export interface Conversa { id: string; criador: { open_id?: string; username?: string; nome?: string } | null; mensagens: Msg[]; erro: string | null }

export async function chamar(modulo: string, body: Record<string, unknown>, extra = ""): Promise<any> {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (body.confirmar === true && !token) throw new Error("Faça login de novo para enviar ao TikTok.");
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/tiktok-afiliados?modulo=${modulo}${extra}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token ?? EXTERNAL_PUBLISHABLE_KEY}`, apikey: EXTERNAL_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok && !j.previa && !j.resultado) throw new Error(j.erro ?? j.message ?? `HTTP ${r.status}`);
  return j;
}

// ------------------------------------------------------------------ formatação
export const reais = (v: number | null | undefined) =>
  v == null ? "—" : Math.abs(v) >= 1000 ? `R$ ${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: Math.abs(v) >= 100000 ? 0 : 1 })} mil` : `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const reaisInt = (v: number | null | undefined) => (v == null ? "—" : Math.abs(v) >= 1000 ? reais(v) : `R$ ${Math.round(v).toLocaleString("pt-BR")}`);
export const compacto = (v: number | null | undefined) =>
  v == null ? "—" : v >= 1_000_000 ? `${(v / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi` : v >= 10_000 ? `${Math.round(v / 1000)} mil` : v >= 1000 ? `${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : v.toLocaleString("pt-BR");
export const pct = (v: number | null | undefined, casas = 1) => (v == null ? "—" : `${v.toLocaleString("pt-BR", { maximumFractionDigits: casas })}%`);
export const dataHora = (iso: string | number | null | undefined) => {
  if (iso == null) return "—";
  const d = typeof iso === "number" ? new Date(iso * 1000) : new Date(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
};
export const data = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "America/Sao_Paulo" }) : "—";
export const haQuanto = (seg: number) => {
  const h = (Date.now() / 1000 - seg) / 3600;
  return h < 1 ? "agora" : h < 24 ? `há ${Math.round(h)} h` : `há ${Math.round(h / 24)} d`;
};
export const primeiroNome = (c: { nome?: string | null; username?: string | null }) => {
  const n = (c.nome || "").trim();
  if (!n || /^\d+$/.test(n) || n.startsWith(".") || n.includes("_")) return "";
  return n.split(/\s+/)[0].replace(/[^\p{L}]/gu, "") || "";
};

// ------------------------------------------------------------------ situação
export const SITUACAO: Record<Situacao, { rotulo: string; cor: string }> = {
  vendendo: { rotulo: "vendendo", cor: "var(--pm-g)" },
  amostra_aprovar: { rotulo: "amostra para aprovar", cor: "var(--pm-r)" },
  amostra_andamento: { rotulo: "amostra a caminho", cor: "var(--pm-am)" },
  convidado: { rotulo: "convidado", cor: "var(--pm-a)" },
  mensagem: { rotulo: "mensagem enviada", cor: "var(--pm-a)" },
  amostra_entregue: { rotulo: "amostra entregue · sem venda", cor: "var(--pm-am)" },
  amostra_sem_resposta: { rotulo: "amostra sem resposta", cor: "var(--pm-r)" },
  amostra_cancelada: { rotulo: "amostra cancelada", cor: "var(--pm-st5)" },
  novo: { rotulo: "novo", cor: "var(--pm-st5)" },
};

export const STATUS_AMOSTRA: Record<string, string> = {
  COMPLETED: "concluída",
  OVERDUE_CANCELLED: "venceu sem resposta da loja",
  WITHDRAW_CANCELLED: "o criador desistiu",
  REJECT_CANCELLED: "recusada",
  UNFULFILL_CANCELLED: "o criador não postou",
  SELLER_NOT_SHIP_CANCELLED: "a loja não enviou",
  OPS_CANCELLED: "cancelada pelo TikTok",
  APROVADA_PELO_APP: "aprovada pelo app",
};
export const amostraAberta = (status: string | null, order: string | null) =>
  !!status && !status.endsWith("CANCELLED") && status !== "COMPLETED" && (order === "0" || order == null);

// ------------------------------------------------------------------ textos prontos
export const MODELOS_CONVITE = [
  {
    id: "lancamento", nome: "Lançamento Bumi", desc: "comissão especial de lançamento",
    titulo: "Lançamento Bumi Pet Care · comissão especial",
    msg: "Oi, {nome}! Vimos seus vídeos de pets e queremos você no lançamento da Bumi Pet Care no TikTok Shop. Preparamos uma comissão especial para você nos nossos produtos: areias biodegradáveis de mandioca e de esmectita com carvão ativado, que rendem ótimos vídeos de antes e depois.",
  },
  {
    id: "amostra", nome: "Amostra grátis", desc: "mandamos o produto para testar",
    titulo: "Bumi Pet Care · amostra grátis + comissão",
    msg: "Oi, {nome}! Queremos te mandar uma amostra grátis da Bumi Pet Care para você testar com seus pets e mostrar no TikTok. Além da amostra, a comissão neste convite é maior que a do catálogo aberto.",
  },
  {
    id: "reconvidar", nome: "Reconvidar", desc: "para quem pediu amostra e ficou sem resposta",
    titulo: "Bumi Pet Care · seu pedido de amostra",
    msg: "Oi, {nome}! Você pediu uma amostra da Bumi Pet Care e não conseguimos responder a tempo, desculpa! Abrimos este convite com comissão maior e amostra para você.",
  },
];

export const MODELOS_MENSAGEM = [
  {
    id: "apresentacao", nome: "Apresentação",
    texto: "Olá, {nome}! Aqui é a equipe da Ottz Pet, loja especializada em produtos para cães e gatos.\n\nEstamos vendendo no TikTok Shop a Bumi Pet Care, a nossa marca própria: areias higiênicas biodegradáveis (mandioca e esmectita com carvão ativado) e itens de higiene e adestramento.\n\nTemos comissões especiais para criadores parceiros. Tem interesse em divulgar? Responda por aqui que te mandamos os detalhes.",
  },
  { id: "comissao", nome: "Comissão e produtos", texto: "Oi, {nome}! Te mandamos um convite com comissão especial nos produtos Bumi Pet Care. Ele aparece na sua Central de Afiliados do TikTok. Qualquer dúvida, é só chamar por aqui!" },
  { id: "amostra", nome: "Como pedir amostra", texto: "Oi, {nome}! Para pedir a amostra, é só abrir o produto na Central de Afiliados e tocar em \"Pedir amostra grátis\". Aprovamos em até 1 dia útil." },
  { id: "prazo", nome: "Prazo da amostra", texto: "Oi, {nome}! Sua amostra foi aprovada e sai do nosso galpão em até 2 dias úteis. Assim que chegar, conta pra gente o que achou!" },
];

export const aplicarNome = (t: string, c: { nome?: string | null; username?: string | null }) => {
  const n = primeiroNome(c);
  return t.replaceAll("{nome}", n).replace(/Ol[áa], !|Oi, !/g, (m) => (m.startsWith("Ol") ? "Olá!" : "Oi!"));
};

// ------------------------------------------------------------------ consultas
export function useCriadores() {
  return useQuery({
    queryKey: ["tiktok-afiliados", "criadores"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_tiktok_afiliados_criadores" as any).select("*")
        .order("vendas_pets_brl", { ascending: false, nullsFirst: false }).limit(2000);
      if (error) throw error;
      return (data ?? []) as unknown as Criador[];
    },
  });
}

export function usePainel() {
  return useQuery({
    queryKey: ["tiktok-afiliados", "painel"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("tiktok_afiliados_painel" as any);
      if (error) throw error;
      return data as unknown as Painel | null;
    },
  });
}

// Só os produtos da Bumi com comissão aberta e no ar (decisão do dono, 02/dez/2026).
export function useProdutosBumi() {
  return useQuery({
    queryKey: ["tiktok-afiliados", "produtos-bumi"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_tiktok_afiliados_produtos" as any).select("*")
        .eq("bumi", true).eq("status_produto", "LIVE");
      if (error) throw error;
      const m = new Map<string, Produto>();
      for (const s of (data ?? []) as unknown as ProdutoSku[]) {
        let p = m.get(s.product_id);
        if (!p) {
          p = { id: s.product_id, titulo: s.titulo, imagem: s.imagem ?? s.foto, comissaoAberta: Number(s.comissao_aberta_pct ?? 0), vendas30d: 0, skus: [], precoMin: null, precoMax: null, semCusto: false, criadoresConteudo: s.criadores_conteudo ?? 0, criadoresVitrine: s.criadores_vitrine ?? 0 };
          m.set(s.product_id, p);
        }
        if (s.sku_id) {
          p.skus.push(s);
          p.vendas30d += s.vendas_30d ?? 0;
          if (s.preco != null) { p.precoMin = p.precoMin == null ? s.preco : Math.min(p.precoMin, s.preco); p.precoMax = p.precoMax == null ? s.preco : Math.max(p.precoMax, s.preco); }
          if (s.mc_sem_afiliado == null) p.semCusto = true;
        }
      }
      return [...m.values()].sort((a, b) => b.vendas30d - a.vendas30d || a.titulo.localeCompare(b.titulo));
    },
  });
}

// Sobra por venda com a comissão do convite: margem SEM comissão de afiliado (vinda do banco) menos a comissão.
// Devolve a variação mais apertada do produto e a maior comissão que não dá prejuízo em nenhuma variação.
export function sobraDoProduto(p: Produto, comissaoPct: number) {
  let pior: { sku: ProdutoSku; sobra: number } | null = null;
  let maxPct: number | null = null;
  for (const s of p.skus) {
    if (s.preco == null || s.mc_sem_afiliado == null || !s.preco) continue;
    const sobra = s.mc_sem_afiliado - (s.preco * comissaoPct) / 100;
    if (!pior || sobra < pior.sobra) pior = { sku: s, sobra };
    const m = (s.mc_sem_afiliado / s.preco) * 100;
    maxPct = maxPct == null ? m : Math.min(maxPct, m);
  }
  return { pior, maxPct: maxPct == null ? null : Math.max(0, Math.floor(maxPct * 2) / 2) };
}

export function useConversas(paginas: string[], ligado = true) {
  return useQuery({
    queryKey: ["tiktok-afiliados", "conversas", paginas],
    enabled: ligado,
    queryFn: async () => {
      const todas: Conversa[] = []; let prox = "";
      for (const p of paginas) {
        const j = await chamar("conversas", {}, p ? `&page_token=${encodeURIComponent(p)}` : "");
        todas.push(...(j.conversas ?? [])); prox = j.proxima ?? "";
      }
      return { conversas: todas, proxima: prox };
    },
    staleTime: 5 * 60_000,
  });
}

// a loja é o remetente que aparece em mais conversas (a API não diz quem é quem)
export function remetenteLoja(conversas: Conversa[]) {
  const n: Record<string, number> = {};
  for (const c of conversas) for (const s of new Set(c.mensagens.filter((m) => m.tipo !== "NOTIFICATION").map((m) => m.remetente))) n[s] = (n[s] ?? 0) + 1;
  const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 3 ? top[0] : "";
}
export function esperaLoja(c: Conversa, loja: string) {
  const ult = [...c.mensagens].reverse().find((m) => m.tipo !== "NOTIFICATION");
  return !!ult && !!loja && ult.remetente !== loja;
}
