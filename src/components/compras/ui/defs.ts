// Compras e Recebimento no visual novo (16/nov/2026): tipos, etapas e a regra do
// "próximo passo". Só leitura de dados já gravados — nenhuma regra de cálculo.

export interface OrdemQuadro {
  tiny_id: number;
  numero: string | null;
  data_pedido: string | null;
  data_prevista: string | null;
  situacao_tiny: string | null;
  fornecedor_id: number | null;
  fornecedor_nome: string | null;
  fornecedor_fantasia: string | null;
  categoria: string | null;
  total_pedido: number | null;
  itens_qtd: number | null;
  kanban_status: string;
  recebido_em: string | null;
  recebido_por: string | null;
  arquivada_em: string | null;
  observacao_recebimento: string | null;
  nf_numero: string | null;
  criado_em: string | null;
  divergencia_oc_nf: boolean | null;
  divergencia_oc_nf_detalhe: unknown[] | null;
  divergencia_oc_nf_nfs: string | null;
  estoque_lancado_em: string | null;
  estoque_lancado_por: string | null;
  contas_lancadas_em: string | null;
  contas_lancadas_por: string | null;
  conferencia_iniciada_em: string | null;
  conferencia_iniciada_por: string | null;
  custo_em: string | null;
  custo_por: string | null;
  nf_em: string | null;
  tem_nf: boolean;
  ped: number;
  rec: number;
  n_itens: number;
  conferidos: number;
  apont_n: number;
  apont_ultimo: string | null;
  apont_ultimo_em: string | null;
}

export interface Apontamento {
  id: number;
  ordem_tiny_id: number;
  texto: string;
  etapa: string | null;
  autor: string | null;
  fotos: string[];
  criado_em: string;
}

export const num = (x: unknown): number => {
  const n = Number(x ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const fornecedorDe = (o: { fornecedor_fantasia: string | null; fornecedor_nome: string | null }): string =>
  o.fornecedor_fantasia?.trim() || o.fornecedor_nome?.trim() || "Sem fornecedor";

/** Ordem criada no app por uma sugestão de compra aprovada (numero 'SUG-<id>', tiny_id negativo). */
export const ehSugestao = (o: { tiny_id: number; numero: string | null }): boolean =>
  o.tiny_id < 0 && (o.numero ?? "").startsWith("SUG-");

/** "NF 724" para entrada criada pela nota (tiny_id negativo), "Sugestão 12" para rascunho de sugestão, "OC 733" para ordem do Tiny. */
export function rotuloOrdem(o: { tiny_id: number; numero: string | null }): string {
  const n = o.numero ?? String(o.tiny_id);
  if (ehSugestao(o)) return n.replace(/^SUG-/, "Sugestão ");
  if (o.tiny_id < 0) return n.replace(/^NF-/, "NF ");
  return `OC ${n}`;
}

const TZ = "America/Sao_Paulo";
/** dd/mm de uma data pura (YYYY-MM-DD) ou de um instante (no fuso de São Paulo). */
export function diaMes(iso: string | null | undefined): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
}
export function diaHora(iso: string | null | undefined): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return diaMes(iso);
  const d = new Date(iso);
  const dia = d.toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
  const hora = d.toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).replace(":", "h");
  return `${dia} ${hora}`;
}
export function hojeBRT(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}
/** Dias corridos entre duas datas (b − a); aceita data pura ou instante. */
export function diasEntre(a: string, b: string): number {
  const d = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : new Date(s).toLocaleDateString("en-CA", { timeZone: TZ }));
  return Math.round((Date.parse(`${d(b)}T00:00:00Z`) - Date.parse(`${d(a)}T00:00:00Z`)) / 86400000);
}
export function haDias(iso: string | null | undefined): string {
  if (!iso) return "";
  const n = diasEntre(iso, hojeBRT());
  if (n <= 0) return "hoje";
  return n === 1 ? "há 1 dia" : `há ${n} dias`;
}

// ---------------------------------------------------------------------------
// Linha do tempo: Pedido → Nota → Conferir → Estoque → Contas → Custo
// ---------------------------------------------------------------------------

export type EstadoPasso = "ok" | "agora" | "problema" | "pendente";
export interface Passo {
  id: "sugestao" | "pedido" | "nota" | "conferir" | "estoque" | "contas" | "custo";
  nome: string;
  nomeLongo: string;
  estado: EstadoPasso;
  /** instante ou data do passo feito */
  quando: string | null;
  quem: string | null;
  /** texto para o passo ainda não feito (previsão, há N dias) */
  nota: string | null;
}

export type Grupo = "andamento" | "aguardando" | "fechar" | "orcamento" | "fechada";

const JANELA_FECHAR_DIAS = 60;

export function conferida(o: OrdemQuadro): boolean {
  return o.kanban_status === "concluida" || o.kanban_status === "divergente";
}

/** A ordem ainda tem passo do pós-chegada em aberto (estoque, contas ou custo)? */
export function faltaFechar(o: OrdemQuadro): Passo["id"] | null {
  if (!o.estoque_lancado_em) return "estoque";
  if (!o.contas_lancadas_em) return "contas";
  if (!o.custo_em) return "custo";
  return null;
}

export function grupoDe(o: OrdemQuadro): Grupo {
  const s = o.kanban_status;
  if (s === "orcamento") return "orcamento";
  if (s === "aguardando") return "aguardando";
  if (s === "conferencia" || s === "divergente") return "andamento";
  // concluída: ainda pede fechamento só se for recente — as antigas foram
  // fechadas no Tiny antes de o app ter esses passos.
  const ref = o.recebido_em ?? o.data_pedido;
  const recente = !!ref && diasEntre(ref, hojeBRT()) <= JANELA_FECHAR_DIAS;
  return recente && faltaFechar(o) ? "fechar" : "fechada";
}

export function passosDe(o: OrdemQuadro): Passo[] {
  const s = o.kanban_status;
  const chegou = s === "conferencia" || s === "divergente" || s === "concluida";
  const conf = conferida(o);
  const falta = conf ? faltaFechar(o) : null;
  const p = (id: Passo["id"], nome: string, nomeLongo: string, estado: EstadoPasso, quando: string | null, quem: string | null, nota: string | null = null): Passo =>
    ({ id, nome, nomeLongo, estado, quando, quem, nota });

  const pedido = p("pedido", "Pedido", "Pedido", "ok", o.data_pedido, null);

  let nota: Passo;
  if (o.tem_nf) nota = p("nota", "Nota", "Nota aplicada", "ok", o.nf_em, null);
  else if (s === "aguardando") nota = p("nota", "Nota", "Nota aplicada", "agora", null, null, o.data_prevista ? `prev. ${diaMes(o.data_prevista)}` : "sem previsão");
  else nota = p("nota", "Nota", "Nota aplicada", chegou ? "agora" : "pendente", null, null, chegou ? "sem nota" : null);

  let conferir: Passo;
  if (s === "divergente") conferir = p("conferir", "Divergência", "Divergência na carga", "problema", o.recebido_em, o.recebido_por);
  else if (s === "concluida") conferir = p("conferir", "Conferir", "Carga conferida", "ok", o.recebido_em, o.recebido_por);
  else if (s === "conferencia") conferir = p("conferir", "Conferir", "Conferir a carga", "agora", null, o.conferencia_iniciada_por,
    o.conferencia_iniciada_em ? `começou ${diaMes(o.conferencia_iniciada_em)}` : haDias(o.nf_em ?? o.criado_em));
  else conferir = p("conferir", "Conferir", "Conferir a carga", "pendente", null, null);

  const pos = (id: "estoque" | "contas" | "custo", nome: string, longo: string, em: string | null, por: string | null): Passo => {
    if (em) return p(id, nome, longo, "ok", em, por);
    if (falta === id) return p(id, nome, longo, "agora", null, null, haDias(o.recebido_em));
    return p(id, nome, longo, "pendente", null, null);
  };

  return [
    pedido, nota, conferir,
    pos("estoque", "Estoque", "Estoque no Tiny", o.estoque_lancado_em, o.estoque_lancado_por),
    pos("contas", "Contas", "Contas a pagar", o.contas_lancadas_em, o.contas_lancadas_por),
    pos("custo", "Custo", "Custo do produto", o.custo_em, o.custo_por),
  ];
}

export type PassoFechar = "estoque" | "contas" | "custo";
/** Bolinha que pode ser concluída com um clique: estoque, contas ou custo ainda em aberto,
 *  depois que a carga foi conferida (24/nov/2026). Nota e conferência têm fluxo próprio. */
export function passoConcluivel(o: OrdemQuadro, p: Passo): p is Passo & { id: PassoFechar } {
  return conferida(o) && p.estado !== "ok" && (p.id === "estoque" || p.id === "contas" || p.id === "custo");
}

/** Rótulo do botão principal da linha no quadro. */
export function proximoPasso(o: OrdemQuadro): string {
  switch (grupoDe(o)) {
    case "orcamento": return "Abrir";
    case "aguardando": return "Chegou";
    case "andamento": return o.kanban_status === "divergente" ? "Resolver" : "Conferir";
    case "fechar": {
      const f = faltaFechar(o);
      return f === "estoque" ? "Lançar estoque" : f === "contas" ? "Lançar contas" : "Formar custo";
    }
    default: return "Abrir";
  }
}

/** Dias de atraso da ordem que ainda não chegou (0 = no prazo ou sem previsão). */
export function atrasoDias(o: OrdemQuadro): number {
  if (o.kanban_status !== "aguardando" || !o.data_prevista) return 0;
  return Math.max(0, diasEntre(o.data_prevista, hojeBRT()));
}

/** Etapa atual em texto — gravada junto do apontamento. */
export function etapaAtual(o: OrdemQuadro): string {
  const agora = passosDe(o).find((x) => x.estado === "agora" || x.estado === "problema");
  return agora ? agora.nomeLongo : "Fechada";
}

// Situação da nota fiscal no Tiny (API v3).
export const SIT_NF: Record<string, { nome: string; tom: "g" | "a" | "r" | "n" }> = {
  "1": { nome: "pendente", tom: "a" },
  "2": { nome: "emitida", tom: "g" },
  "3": { nome: "cancelada", tom: "r" },
  "4": { nome: "aguardando recibo", tom: "a" },
  "5": { nome: "rejeitada", tom: "r" },
  "6": { nome: "autorizada", tom: "g" },
  "7": { nome: "emitida", tom: "g" },
  "8": { nome: "registrada", tom: "g" },
  "9": { nome: "aguardando protocolo", tom: "a" },
  "10": { nome: "denegada", tom: "r" },
};

export interface NotaEntrada {
  tiny_id: number;
  numero: string | null;
  serie: string | null;
  chave_acesso: string | null;
  data_emissao: string | null;
  situacao: string | null;
  fornecedor_id: number | null;
  fornecedor_nome: string | null;
  fornecedor_cnpj: string | null;
  valor: number | null;
  valor_frete: number | null;
  itens_qtd: number | null;
  ignorar: boolean;
  nao_compra_em: string | null;
  nao_compra_por: string | null;
  ordem_tiny_id: number | null;
  /** auto_sku / auto_fornecedor = a rotina ligou sozinha; manual = alguém ligou */
  match_metodo?: string | null;
  ligada_pelo_app: boolean;
  ordem_numero: string | null;
  kanban_status: string | null;
  recebido_em: string | null;
  estoque_lancado_em: string | null;
  contas_lancadas_em: string | null;
  /** A nota já entrou como matéria-prima na Produção (producao_entrada pela chave ou número + CNPJ). */
  materia_prima?: boolean;
}

// ---------------------------------------------------------------------------
// Quadro estilo Trello (16/dez/2026): colunas e etiquetas dos cartões.
// Usado pelos dois visuais. "Recebida" = conferida com estoque, contas ou custo
// em aberto (até 60 dias); "Concluída" = o resto das conferidas.
// ---------------------------------------------------------------------------

export type ColunaId = "orcamento" | "aguardando" | "conferencia" | "divergente" | "concluida" | "fechada";
export const COLUNAS: Array<{ id: ColunaId; nome: string; dica: string; cor: string }> = [
  { id: "orcamento", nome: "Orçamento", dica: "Ainda não viraram pedido", cor: "#5C6470" },
  { id: "aguardando", nome: "Aguardando", dica: "Pedido feito, esperando chegar", cor: "#B7791F" },
  { id: "conferencia", nome: "Conferência", dica: "Chegou, contando a carga", cor: "#2F6FB0" },
  { id: "divergente", nome: "Divergência", dica: "A carga não bateu", cor: "#C9432F" },
  { id: "concluida", nome: "Recebida", dica: "Conferida; falta estoque, contas ou custo", cor: "#0E8A5F" },
  { id: "fechada", nome: "Concluída", dica: "Recebida e fechada", cor: "#3F4A5A" },
];

export function colunaDe(o: OrdemQuadro): ColunaId {
  const s = o.kanban_status;
  if (s === "orcamento" || s === "aguardando" || s === "conferencia" || s === "divergente") return s;
  if (s === "concluida") return grupoDe(o) === "fechar" ? "concluida" : "fechada";
  return "aguardando";
}

/** nivel: alerta = vira etiqueta no cartão; falta = linha "Falta: …" na Recebida; ok/info = só no cartão aberto. */
export interface Etiqueta { id: string; txt: string; cor: string; vazada?: boolean; dica?: string; nivel: "alerta" | "falta" | "ok" | "info" }

/** Número da nota para mostrar: a chave de 44 dígitos vira só o número (nNF). */
export function nfCurta(nf: string | null | undefined): string | null {
  if (!nf) return null;
  const d = nf.replace(/\D/g, "");
  if (d.length === 44) return String(Number(d.slice(25, 34)));
  return nf.length > 14 ? nf.slice(0, 12) + "…" : nf;
}
export const ETIQUETAS_FILTRO: Array<{ id: string; nome: string; cor: string }> = [
  { id: "div", nome: "Divergência", cor: "#C9432F" },
  { id: "atrasada", nome: "Atrasada", cor: "#D9730D" },
  { id: "semnf", nome: "Sem nota", cor: "#B7791F" },
  { id: "falta_estoque", nome: "Falta estoque", cor: "#0E8A5F" },
  { id: "falta_contas", nome: "Falta contas", cor: "#2F6FB0" },
  { id: "falta_custo", nome: "Falta custo", cor: "#0F766E" },
  { id: "app", nome: "Criada no app", cor: "#6E56CF" },
];

/** Passos do pós-chegada ainda em aberto. */
export function passosEmAberto(o: OrdemQuadro): PassoFechar[] {
  const r: PassoFechar[] = [];
  if (!o.estoque_lancado_em) r.push("estoque");
  if (!o.contas_lancadas_em) r.push("contas");
  if (!o.custo_em) r.push("custo");
  return r;
}

/** "estoque · contas" a partir das etiquetas de nível falta. */
export function faltaTexto(etq: Etiqueta[]): string | null {
  const f = etq.filter((e) => e.nivel === "falta").map((e) => e.txt.replace(/^Falta /, ""));
  return f.length ? f.join(" · ") : null;
}

export function etiquetasDe(o: OrdemQuadro, coluna: ColunaId, hoje: string): Etiqueta[] {
  const e: Etiqueta[] = [];
  const quem = (por: string | null, em: string | null) => `${por ? `${por} · ` : ""}${em ? diaHora(em) : ""}`;
  if (o.kanban_status === "divergente") e.push({ id: "div", txt: "Divergência", cor: "#C9432F", nivel: "alerta" });
  if (o.divergencia_oc_nf) {
    e.push({ id: "div", txt: `OC ≠ NF · ${o.divergencia_oc_nf_detalhe?.length ?? 0}`, cor: "#C9432F", nivel: "alerta", dica: `Quantidades da ordem diferem da nota ${o.divergencia_oc_nf_nfs ?? ""}` });
  }
  if (o.kanban_status === "aguardando" && o.data_prevista && o.data_prevista < hoje) {
    e.push({ id: "atrasada", txt: `Atrasada ${diasEntre(o.data_prevista, hoje)} d`, cor: "#D9730D", nivel: "alerta" });
  }
  const chegou = o.kanban_status === "conferencia" || o.kanban_status === "divergente" || o.kanban_status === "concluida";
  if (o.tem_nf) e.push({ id: "nf", txt: o.nf_numero ? `NF ${nfCurta(o.nf_numero)}` : "Com nota", cor: "#6E56CF", nivel: "ok", dica: o.nf_em ? `Nota aplicada em ${diaHora(o.nf_em)}` : undefined });
  else if (chegou && coluna !== "fechada") e.push({ id: "semnf", txt: "Sem nota", cor: "#B7791F", nivel: "alerta" });
  const passos: Array<[PassoFechar, string, string, string | null, string | null, string]> = [
    ["estoque", "Estoque lançado", "Falta estoque", o.estoque_lancado_em, o.estoque_lancado_por, "#0E8A5F"],
    ["contas", "Contas lançadas", "Falta contas", o.contas_lancadas_em, o.contas_lancadas_por, "#2F6FB0"],
    ["custo", "Custo formado", "Falta custo", o.custo_em, o.custo_por, "#0F766E"],
  ];
  for (const [id, feito, falta, em, por, cor] of passos) {
    if (em) e.push({ id, txt: feito, cor, nivel: "ok", dica: quem(por, em) });
    else if (coluna === "concluida") e.push({ id: `falta_${id}`, txt: falta, cor, nivel: "falta" });
  }
  if (o.tiny_id < 0) {
    const mp = (o.numero ?? "").startsWith("SUG-MP");
    e.push({ id: "app", txt: ehSugestao(o) ? (mp ? "Matéria-prima" : "Sugestão") : "Entrada por NF", cor: "#8B7BD8", nivel: "info", dica: "Criada no app" });
  }
  return e;
}

/** Números de nota citados em compras_ordens.nf_numero ("17238", "008579, <chave de 44 dígitos>"), sem zeros à esquerda. */
export function numerosDaOrdem(nf: string | null | undefined): string[] {
  return (nf ?? "").split(/[,;\s]+/).map((s) => s.replace(/\D/g, "")).filter(Boolean)
    .map((d) => (d.length === 44 ? d.slice(25, 34) : d).replace(/^0+/, "")).filter(Boolean);
}

/**
 * A rotina do Tiny liga a nota nova, sozinha, à ordem mais parecida do fornecedor, inclusive a uma ordem antiga que já
 * foi recebida com OUTRA nota (ex.: NF 11145 da Pet Factory na ordem 746, de outubro). Essa ligação não vale até
 * alguém confirmar: a nota volta a aparecer como nota sem compra.
 */
export function ligacaoDuvidosa(numeroNota: string | null | undefined, matchMetodo: string | null | undefined, ordem: { nf_numero?: string | null } | undefined | null): boolean {
  if (!(matchMetodo ?? "").startsWith("auto") || !ordem) return false;
  const ns = numerosDaOrdem(ordem.nf_numero);
  if (ns.length === 0) return false;
  return !ns.includes((numeroNota ?? "").replace(/\D/g, "").replace(/^0+/, ""));
}
