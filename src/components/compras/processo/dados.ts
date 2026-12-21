// Compras e recebimento como um processo só (21/dez/2026): uma compra = uma ficha que vai de
// "precisa comprar" até o custo formado. Aqui só se JUNTA o que já existe (sugestão do
// Abastecimento, ordens, notas da Receita/Tiny) em linhas com etapa, frase e próximo passo.
// Regra do dono: a NOTA manda — quando há nota, o valor, a conferência e o fechamento seguem a nota.
import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import type { AbFornecedor, AbPayload } from "@/components/abastecimento/abastecimentoPdf";
import { nomeCurto } from "@/components/relatorios/comum";
import {
  type OrdemQuadro, conferida, diaMes, diasEntre, ehSugestao, faltaFechar, fornecedorDe, grupoDe, hojeBRT, ligacaoDuvidosa, nfCurta, num, rotuloOrdem,
} from "../ui/defs";

export type GrupoId = "precisa" | "enviar" | "caminho" | "nota" | "galpao" | "fechar";
export type Papel = "tudo" | "comprar" | "receber" | "fechar";
export const GRUPOS: Array<{ id: GrupoId; nome: string; papel: Exclude<Papel, "tudo">; dica: string }> = [
  { id: "precisa", nome: "Precisa comprar", papel: "comprar", dica: "O Abastecimento calculou falta e ainda não há pedido" },
  { id: "enviar", nome: "Pedido para enviar", papel: "comprar", dica: "Rascunho montado, ainda não enviado ao fornecedor" },
  { id: "caminho", nome: "A caminho", papel: "comprar", dica: "Pedido feito, esperando a nota e a carga" },
  { id: "nota", nome: "Nota chegou sem pedido", papel: "comprar", dica: "Nota de fornecedor que ainda não é de nenhuma compra" },
  { id: "galpao", nome: "No galpão", papel: "receber", dica: "Carga chegou: conferir ou resolver a diferença" },
  { id: "fechar", nome: "Recebida, falta fechar", papel: "fechar", dica: "Conferida; falta estoque, contas a pagar ou custo" },
];
export const ETAPAS7 = ["Precisa comprar", "Pedido", "Nota", "Conferência", "Estoque", "Contas a pagar", "Custo"] as const;

/** 0 falta · 1 feito · 2 agora · 3 problema */
export type Sit = 0 | 1 | 2 | 3;

export interface NotaSolta {
  origem: "tiny" | "receita";
  id: string;
  numero: string;
  fornecedor: string;
  valor: number;
  dia: string;
  tinyId: number | null;
  chave: string | null;
  /** a rotina ligou sozinha a esta ordem (id); só interessa se a ligação for duvidosa */
  autoOrdemId?: number | null;
  /** rótulo da ordem a que o sistema tinha ligado a nota sozinho, e que já tinha outra nota */
  ligadaSozinha?: string | null;
}
export interface NotaLigada { numero: string; valor: number; dia: string | null; mp?: boolean }

export interface LinhaProc {
  chave: string;
  grupo: GrupoId;
  tipo: "sugestao" | "ordem" | "nota";
  /** nome para mostrar e chave do agrupamento por fornecedor */
  fornecedor: string;
  rotulo: string;
  oq: string;
  tom: "bad" | "warn" | null;
  valor: number | null;
  /** de onde vem o valor: nota (vale mais) ou pedido */
  valorDe: "nota" | "pedido" | "falta" | null;
  passos: Sit[];
  acao: string;
  destaque: boolean;
  materiaPrima: boolean;
  ordem?: OrdemQuadro;
  forn?: AbFornecedor;
  notas?: NotaSolta[];
  /** pedido aberto do mesmo fornecedor a que as notas soltas parecem pertencer */
  pedidoSugerido?: OrdemQuadro;
  /** falta de hoje do fornecedor (Abastecimento), para mostrar junto do pedido */
  faltaHoje?: number;
}

// ---------------------------------------------------------------------------
// fornecedor: o mesmo aparece com nomes diferentes (apelido, razão social, fantasia)
// ---------------------------------------------------------------------------
const PARADA = new Set(["LTDA", "EPP", "EIRELI", "LIMITADA", "COMERCIO", "COMERCIAL", "INDUSTRIA", "INDUSTRIAL", "PRODUTOS", "PARA", "DOS", "DAS",
  "ATACADISTA", "DISTRIBUIDORA", "BRASIL", "BRAZIL", "MATERIA", "PRIMA", "IMPORTACAO", "EXPORTACAO"]);
export function tokensForn(nome: string | null | undefined): string[] {
  return (nome ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()
    .split(/[^A-Z0-9]+/).filter((w) => w.length >= 3 && !PARADA.has(w));
}
export function mesmoForn(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = tokensForn(a), tb = tokensForn(b);
  if (!ta.length || !tb.length) return false;
  const [menor, maior] = ta.length <= tb.length ? [ta, new Set(tb)] : [tb, new Set(ta)];
  return menor.every((w) => maior.has(w));
}
const ehMp = (o: OrdemQuadro) => (o.numero ?? "").startsWith("SUG-MP") || /mat[ée]ria/i.test(o.categoria ?? "") || /MAT[ÉE]RIA-PRIMA/i.test(o.fornecedor_nome ?? "");
export const ordemEhMateriaPrima = ehMp;

const dinheiro = (v: number) => (v >= 1000
  ? `R$ ${(v / 1000).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mil`
  : `R$ ${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`);
export const dinheiroCurto = dinheiro;

const semZerosTxt = (n: string | null) => (n ?? "").replace(/^0+/, "");
function listaNumeros(ns: string[]): string {
  if (ns.length <= 1) return ns[0] ?? "";
  return `${ns.slice(0, -1).join(", ")} e ${ns[ns.length - 1]}`;
}

// ---------------------------------------------------------------------------
// montagem das linhas (função pura: fácil de conferir)
// ---------------------------------------------------------------------------
export interface FontesProc {
  ordens: OrdemQuadro[];
  comprar: AbFornecedor[];
  ligadas: Map<number, NotaLigada[]>;
  soltas: NotaSolta[];
  hoje: string;
}

export function temNotaDe(o: OrdemQuadro, ligadas: Map<number, NotaLigada[]>): boolean {
  return !!o.nf_numero || (o.tiny_id < 0 && (o.numero ?? "").startsWith("NF-")) || (ligadas.get(o.tiny_id)?.length ?? 0) > 0;
}

export function passos7(o: OrdemQuadro, temNota: boolean, hoje: string): Sit[] {
  const s = o.kanban_status;
  const chegou = s === "conferencia" || s === "divergente" || s === "concluida";
  const conf = conferida(o);
  const peloApp = o.tiny_id < 0 && (o.numero ?? "").startsWith("NF-"); // começou pela nota: sem sugestão nem pedido
  const atrasada = s === "aguardando" && !!o.data_prevista && o.data_prevista < hoje;
  const p0: Sit = peloApp ? 0 : 1;
  const p1: Sit = peloApp ? 0 : s === "orcamento" ? 2 : 1;
  const p2: Sit = temNota ? 1 : s === "orcamento" ? 0 : chegou || atrasada ? 3 : 2;
  const p3: Sit = s === "divergente" ? 3 : s === "concluida" ? 1 : s === "conferencia" ? 2 : 0;
  const falta = conf ? faltaFechar(o) : null;
  const pos = (id: "estoque" | "contas" | "custo", em: string | null): Sit => (em ? 1 : falta === id ? 2 : 0);
  return [p0, p1, p2, p3, pos("estoque", o.estoque_lancado_em), pos("contas", o.contas_lancadas_em), pos("custo", o.custo_em)];
}

function avisoSozinha(ns: NotaSolta[]): string {
  const s = ns.filter((n) => n.ligadaSozinha);
  if (s.length === 0) return "";
  return ` O sistema tinha ligado a nota ${s.map((n) => n.numero).join(", ")} sozinho a ${[...new Set(s.map((n) => n.ligadaSozinha))].join(", ")}, que já tinha outra nota: essa ligação não vale.`;
}

export function montarLinhas(f: FontesProc): { linhas: LinhaProc[]; notasPequenas: number } {
  const { ordens, comprar, ligadas, soltas, hoje } = f;
  const linhas: LinhaProc[] = [];
  const porNumero = new Map(ordens.map((o) => [o.numero ?? "", o]));

  // nome único por fornecedor: o do Abastecimento quando a ordem está ligada a ele
  const nomeDaOrdem = new Map<number, string>();
  const faltaDaOrdem = new Map<number, number>();
  const apelido = new Map<string, string>(); // razão social da ordem → nome do Abastecimento
  const abertasDo = new Map<string, OrdemQuadro[]>(); // rascunhos e pedidos a caminho de cada fornecedor do Abastecimento
  const ehAberta = (o: OrdemQuadro) => o.kanban_status === "orcamento" || o.kanban_status === "aguardando";
  for (const ab of comprar) {
    if (/^sem fornecedor/i.test(ab.fornecedor)) continue;
    const minhas: OrdemQuadro[] = [];
    for (const x of ab.ordens ?? []) {
      const o = porNumero.get(x.numero);
      if (!o) continue;
      minhas.push(o);
      if (o.fornecedor_nome) apelido.set(o.fornecedor_nome.toUpperCase(), ab.fornecedor);
    }
    for (const o of ordens) {
      if (minhas.includes(o)) continue;
      const meu = (!!o.fornecedor_nome && apelido.get(o.fornecedor_nome.toUpperCase()) === ab.fornecedor)
        || mesmoForn(ab.fornecedor, o.fornecedor_nome) || mesmoForn(ab.fornecedor, o.fornecedor_fantasia);
      if (meu) minhas.push(o);
    }
    for (const o of minhas) { nomeDaOrdem.set(o.tiny_id, ab.fornecedor); faltaDaOrdem.set(o.tiny_id, num(ab.valor)); }
    abertasDo.set(ab.fornecedor, minhas.filter(ehAberta));
  }
  const conhecidos: string[] = comprar.map((c) => c.fornecedor).filter((n) => !/^sem fornecedor/i.test(n));
  const canonico = (nome: string): string => {
    const achado = conhecidos.find((c) => mesmoForn(c, nome));
    if (achado) return achado;
    const curto = nomeCurto(nome);
    conhecidos.push(curto);
    return curto;
  };
  const nomeOrdem = (o: OrdemQuadro): string => {
    const doAb = nomeDaOrdem.get(o.tiny_id);
    if (doAb) return doAb;
    const bruto = fornecedorDe(o);
    if (bruto === "Sem fornecedor") return "Sem fornecedor no pedido";
    const alt = [o.fornecedor_fantasia, o.fornecedor_nome].filter(Boolean) as string[];
    const achado = conhecidos.find((c) => alt.some((a) => mesmoForn(c, a)));
    return achado ?? canonico(bruto.replace(/\s*·\s*MAT[ÉE]RIA-PRIMA/i, ""));
  };

  // 1) precisa comprar: fornecedor com falta e sem rascunho aberto
  for (const ab of comprar) {
    if (ab.urgencia !== "agora" && ab.urgencia !== "semana") continue;
    const abertas = abertasDo.get(ab.fornecedor) ?? [];
    if (abertas.some((o) => o.kanban_status === "orcamento")) continue; // a falta aparece junto do rascunho
    const semForn = /^sem fornecedor/i.test(ab.fornecedor);
    const aCaminho = abertas.filter((o) => o.kanban_status === "aguardando").map((o) => rotuloOrdem(o));
    linhas.push({
      chave: `ab:${ab.fornecedor}`, grupo: "precisa", tipo: "sugestao", fornecedor: ab.fornecedor,
      rotulo: `${ab.itens_n} ${ab.itens_n === 1 ? "produto" : "produtos"}${ab.itens_destaque ? ` · ${ab.itens_destaque} dos principais` : ""}`,
      oq: semForn ? "Produtos sem fornecedor no cadastro do Tiny. Acerte o cadastro para entrar num pedido."
        : aCaminho.length ? `Abaixo do estoque que queremos, mesmo contando ${listaNumeros(aCaminho)} a caminho.`
          : `Abaixo do estoque que queremos. Sem pedido aberto.${ab.urgencia === "semana" ? " Dá para esperar esta semana." : ""}`,
      tom: null, valor: num(ab.valor), valorDe: "falta", passos: [2, 0, 0, 0, 0, 0, 0],
      acao: semForn ? "Ver produtos" : "Montar pedido", destaque: !semForn && ab.urgencia === "agora", materiaPrima: false, forn: ab,
    });
  }

  // 2) ordens em andamento
  for (const o of ordens) {
    const g = grupoDe(o);
    if (g === "fechada") continue;
    const s = o.kanban_status;
    const notas = ligadas.get(o.tiny_id) ?? [];
    const temNota = temNotaDe(o, ligadas);
    const valorNota = notas.reduce((t, n) => t + n.valor, 0);
    const nfTxt = notas.length ? listaNumeros(notas.map((n) => n.numero)) : nfCurta(o.nf_numero);
    const base = {
      chave: `o:${o.tiny_id}`, tipo: "ordem" as const, fornecedor: nomeOrdem(o), rotulo: rotuloOrdem(o) + (ehMp(o) || notas.some((n) => n.mp) ? " · matéria-prima" : ""),
      valor: valorNota > 0 ? valorNota : num(o.total_pedido) || null, valorDe: (valorNota > 0 ? "nota" : "pedido") as "nota" | "pedido",
      passos: passos7(o, temNota, hoje), materiaPrima: ehMp(o) || notas.some((n) => n.mp), ordem: o,
    };
    if (g === "orcamento" && temNota) {
      // a nota manda: rascunho que já tem nota do fornecedor é compra feita, a caminho
      const p7 = [...base.passos]; p7[1] = 1;
      linhas.push({
        ...base, passos: p7 as Sit[], grupo: "caminho",
        oq: `Nota ${nfTxt ?? ""} emitida${notas[0]?.dia ? ` em ${diaMes(notas[0].dia)}` : ""} para este rascunho. Falta marcar a chegada no galpão.`,
        tom: null, acao: "Chegou", destaque: true,
      });
    } else if (g === "orcamento") {
      const dias = o.data_pedido ? diasEntre(o.data_pedido, hoje) : 0;
      const falta = faltaDaOrdem.get(o.tiny_id);
      linhas.push({
        ...base, grupo: "enviar",
        oq: `${ehSugestao(o) ? "Rascunho" : "Orçamento"} de ${diaMes(o.data_pedido)}, não enviado.${falta ? ` A falta de hoje é ${dinheiro(falta)}.` : ""}`,
        tom: dias > 7 ? "warn" : null, acao: "Revisar e enviar", destaque: false, faltaHoje: falta,
      });
    } else if (g === "aguardando") {
      const atraso = o.data_prevista && o.data_prevista < hoje ? diasEntre(o.data_prevista, hoje) : 0;
      let oq: string; let tom: LinhaProc["tom"] = null; let acao = "Chegou"; let destaque = false;
      if (temNota) {
        oq = `Nota ${nfTxt ?? ""} emitida${notas[0]?.dia ? ` em ${diaMes(notas[0].dia)}` : ""}. Falta marcar a chegada no galpão.`.replace("  ", " ");
        destaque = true;
      } else if (atraso > 45) { oq = `Previsto para ${diaMes(o.data_prevista)}. ${atraso} dias sem nota: ainda vem?`; tom = "bad"; acao = "Decidir"; }
      else if (atraso > 0) { oq = `Previsto para ${diaMes(o.data_prevista)}. Atrasado ${atraso} ${atraso === 1 ? "dia" : "dias"}, sem nota.`; tom = "bad"; acao = "Abrir"; }
      else if (o.data_prevista) {
        const falta = diasEntre(hoje, o.data_prevista);
        oq = falta === 0 ? "Chega hoje. Ainda sem nota." : falta === 1 ? `Chega amanhã, ${diaMes(o.data_prevista)}. Ainda sem nota.` : `Previsto para ${diaMes(o.data_prevista)}. Ainda sem nota.`;
      } else { oq = "Pedido feito, sem previsão de entrega e sem nota."; tom = "warn"; acao = "Abrir"; }
      linhas.push({ ...base, grupo: "caminho", oq, tom, acao, destaque });
    } else if (g === "andamento") {
      if (s === "divergente") {
        linhas.push({ ...base, grupo: "galpao", oq: `Diferença na contagem${o.recebido_em ? ` desde ${diaMes(o.recebido_em)}` : ""}.${temNota ? "" : " Sem nota ligada."}`, tom: "warn", acao: "Resolver diferença", destaque: true });
      } else {
        const desde = o.conferencia_iniciada_em ?? o.nf_em ?? o.criado_em;
        const dias = desde ? diasEntre(desde, hoje) : 0;
        linhas.push({
          ...base, grupo: "galpao",
          oq: `Chegou${desde ? ` em ${diaMes(desde)}` : ""}. ${o.conferidos} de ${o.n_itens} ${o.n_itens === 1 ? "item contado" : "itens contados"}.${temNota ? "" : " Sem nota ligada: confira pela nota."}`,
          tom: dias > 3 ? "bad" : temNota ? null : "warn", acao: "Conferir", destaque: true,
        });
      }
    } else if (g === "fechar") {
      const falta: string[] = [];
      if (!o.estoque_lancado_em) falta.push("estoque");
      if (!o.contas_lancadas_em) falta.push("contas");
      if (!o.custo_em) falta.push("custo");
      const dias = o.recebido_em ? diasEntre(o.recebido_em, hoje) : 0;
      const prox = faltaFechar(o);
      linhas.push({
        ...base, grupo: "fechar",
        oq: `Recebida em ${diaMes(o.recebido_em)}. Falta ${listaNumeros(falta)}${dias > 7 ? `, há ${dias} dias` : ""}.${o.divergencia_oc_nf ? " A nota veio diferente do pedido." : ""}`,
        tom: dias > 14 ? "warn" : null,
        acao: prox === "estoque" ? (base.materiaPrima ? "Entrada na Produção" : "Lançar estoque") : prox === "contas" ? "Lançar contas" : "Formar custo",
        destaque: false,
      });
    }
  }

  // 3) notas de fornecedor sem compra, juntas por fornecedor
  const abertasParaNota = ordens.filter((o) => (o.kanban_status === "orcamento" || o.kanban_status === "aguardando") && !temNotaDe(o, ligadas));
  const porForn = new Map<string, NotaSolta[]>();
  for (const n of soltas) {
    const nome = canonico(n.fornecedor);
    porForn.set(nome, [...(porForn.get(nome) ?? []), n]);
  }
  let notasPequenas = 0;
  for (const [nome, ns] of porForn) {
    const total = ns.reduce((t, n) => t + n.valor, 0);
    // compra de verdade: alguma nota de R$ 500 ou mais, ou R$ 1.000 somados; o resto são compras miúdas de insumo
    if (!(ns.some((n) => n.valor >= 500) || total >= 1000)) { notasPequenas += ns.length; continue; }
    ns.sort((a, b) => a.dia.localeCompare(b.dia));
    const candidatos = abertasParaNota
      .filter((o) => nomeOrdem(o) === nome || mesmoForn(o.fornecedor_nome, ns[0].fornecedor) || mesmoForn(o.fornecedor_fantasia, ns[0].fornecedor))
      .sort((a, b) => (a.kanban_status === b.kanban_status ? (b.data_pedido ?? "").localeCompare(a.data_pedido ?? "") : a.kanban_status === "aguardando" ? -1 : 1));
    const pedido = candidatos[0];
    linhas.push({
      chave: `nf:${nome}`, grupo: "nota", tipo: "nota", fornecedor: nome,
      rotulo: `NF ${ns.length > 3 ? `${ns.slice(0, 3).map((n) => n.numero).join(", ")} e mais ${ns.length - 3}` : listaNumeros(ns.map((n) => n.numero))} · ${diaMes(ns[0].dia)}`,
      oq: pedido
        ? `${ns.length === 1 ? "Nota" : `${ns.length} notas`} sem compra ligada. Parece ser do pedido ${rotuloOrdem(pedido)}, do mesmo fornecedor.${avisoSozinha(ns)}`
        : `${ns.length === 1 ? "Nota sem pedido" : `${ns.length} notas sem pedido`} no sistema.${avisoSozinha(ns)}`,
      tom: "warn", valor: total, valorDe: "nota", passos: [0, 0, 2, 0, 0, 0, 0],
      acao: pedido ? "Ligar ao pedido" : "Dar destino", destaque: !!pedido, materiaPrima: false, notas: ns, pedidoSugerido: pedido,
    });
  }

  // a mesma nota em duas compras do mesmo fornecedor: uma delas está sobrando
  const donos = new Map<string, LinhaProc[]>();
  for (const l of linhas) {
    if (!l.ordem) continue;
    const nums = new Set([...(ligadas.get(l.ordem.tiny_id) ?? []).map((n) => n.numero), ...(l.ordem.nf_numero ? [semZerosTxt(nfCurta(l.ordem.nf_numero))] : [])].filter(Boolean) as string[]);
    for (const n of nums) donos.set(`${l.fornecedor}|${n}`, [...(donos.get(`${l.fornecedor}|${n}`) ?? []), l]);
  }
  for (const [k, ls] of donos) {
    if (ls.length < 2) continue;
    const nf = k.split("|")[1];
    for (const l of ls) {
      const outras = ls.filter((x) => x !== l).map((x) => rotuloOrdem(x.ordem as OrdemQuadro));
      l.oq += ` A nota ${nf} também está em ${listaNumeros(outras)}.`;
      if (!l.tom) l.tom = "warn";
    }
  }

  // nome curto para mostrar e agrupar ("GRANOTEC TECNOLOGIA EM GRANULADOS PARA GATOS LTDA" → "Granotec Tecnologia Em")
  for (const l of linhas) if (!/^sem fornecedor/i.test(l.fornecedor)) l.fornecedor = nomeCurto(l.fornecedor);

  const ordemGrupo = new Map(GRUPOS.map((g, i) => [g.id, i]));
  const peso = (l: LinhaProc) => (l.destaque ? 0 : l.tom === "bad" ? 1 : l.tom === "warn" ? 2 : 3);
  linhas.sort((a, b) =>
    (ordemGrupo.get(a.grupo)! - ordemGrupo.get(b.grupo)!) || (peso(a) - peso(b)) || ((b.valor ?? 0) - (a.valor ?? 0)));
  return { linhas, notasPequenas };
}

// ---------------------------------------------------------------------------
// leitura
// ---------------------------------------------------------------------------
function diasAtras(n: number): string {
  const d = new Date(`${hojeBRT()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
const semTabela = (e: { code?: string; message?: string } | null) => !!e && /does not exist|schema cache|PGRST205|42P01|42501|sem acesso/i.test(`${e.code} ${e.message}`);
const numeroDaChave = (c: string) => String(Number(c.slice(25, 34)));
const semZeros = (n: string | null) => (n ?? "").replace(/^0+/, "") || "s/n";

export function useProcessoCompras(ordens: OrdemQuadro[]) {
  const qc = useQueryClient();
  const hoje = hojeBRT();

  // falta por fornecedor: a mesma conta da tela de Abastecimento
  const abastQ = useQuery({
    queryKey: ["compras", "proc-abast"],
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<{ comprar: AbFornecedor[]; dia: string | null; erro: string | null }> => {
      const { data, error } = await supabaseExternal.rpc("abast_relatorio_atual" as never);
      if (error) return { comprar: [], dia: null, erro: error.message };
      const p = data as unknown as AbPayload | null;
      return { comprar: p?.comprar ?? [], dia: p?.dia ?? null, erro: null };
    },
  });

  const ativas = useMemo(() => ordens.filter((o) => grupoDe(o) !== "fechada").map((o) => o.tiny_id).sort((a, b) => a - b), [ordens]);
  const chaveAtivas = ativas.join(",");
  const ordemPorId = useMemo(() => new Map(ordens.map((o) => [o.tiny_id, o])), [ordens]);

  // notas já ligadas às ordens em andamento (a nota manda no valor e na conferência)
  const ligadasQ = useQuery({
    queryKey: ["compras", "proc-ligadas", chaveAtivas],
    enabled: ativas.length > 0,
    queryFn: async (): Promise<Map<number, NotaLigada[]>> => {
      const mapa = new Map<number, NotaLigada[]>();
      const por = (id: number, n: NotaLigada) => {
        const l = mapa.get(id) ?? [];
        if (!l.some((x) => x.numero === n.numero)) l.push(n);
        mapa.set(id, l);
      };
      for (let i = 0; i < ativas.length; i += 150) {
        const ids = ativas.slice(i, i + 150);
        const [t, r] = await Promise.all([
          supabaseExternal.from("view_compras_notas_entrada").select("numero, valor, data_emissao, ordem_tiny_id, materia_prima, match_metodo").in("ordem_tiny_id", ids).eq("ignorar", false),
          supabaseExternal.from("nfe_recebidas" as never).select("chave, valor, dh_emi, ordem_tiny_id").in("ordem_tiny_id", ids),
        ]);
        if (t.error) throw t.error;
        for (const n of (t.data ?? []) as Array<{ numero: string | null; valor: number | null; data_emissao: string | null; ordem_tiny_id: number; materia_prima: boolean | null; match_metodo: string | null }>) {
          // ligação feita sozinha a uma ordem que já tinha outra nota não conta como nota desta ordem
          if (ligacaoDuvidosa(n.numero, n.match_metodo, ordemPorId.get(n.ordem_tiny_id))) continue;
          por(n.ordem_tiny_id, { numero: semZeros(n.numero), valor: num(n.valor), dia: n.data_emissao, mp: !!n.materia_prima });
        }
        if (!r.error) {
          for (const n of (r.data ?? []) as unknown as Array<{ chave: string; valor: number | null; dh_emi: string | null; ordem_tiny_id: number }>) {
            por(n.ordem_tiny_id, { numero: numeroDaChave(n.chave), valor: num(n.valor), dia: n.dh_emi ? n.dh_emi.slice(0, 10) : null });
          }
        }
      }
      return mapa;
    },
  });

  // notas de fornecedor dos últimos 45 dias que ainda não são de nenhuma compra
  const soltasQ = useQuery({
    queryKey: ["compras", "proc-soltas"],
    staleTime: 2 * 60 * 1000,
    queryFn: async (): Promise<NotaSolta[]> => {
      const de = diasAtras(45);
      const [t, r, c, a] = await Promise.all([
        supabaseExternal.from("view_compras_notas_entrada")
          .select("tiny_id, numero, chave_acesso, fornecedor_nome, valor, data_emissao")
          .eq("ignorar", false).is("ordem_tiny_id", null).is("nao_compra_em", null).eq("materia_prima", false)
          .gte("data_emissao", de).order("data_emissao", { ascending: false }).limit(300),
        // notas que a rotina ligou sozinha a alguma ordem: voltam a ser "sem compra" quando a ordem já tinha outra nota
        supabaseExternal.from("view_compras_notas_entrada")
          .select("tiny_id, numero, chave_acesso, fornecedor_nome, valor, data_emissao, ordem_tiny_id")
          .eq("ignorar", false).not("ordem_tiny_id", "is", null).like("match_metodo", "auto%").is("nao_compra_em", null).eq("materia_prima", false)
          .gte("data_emissao", de).order("data_emissao", { ascending: false }).limit(200),
        supabaseExternal.from("view_nfe_recebidas" as never)
          .select("chave, emit_nome, valor, dh_emi")
          .eq("de_marketplace", false).eq("situacao", "autorizada").is("ordem_tiny_id", null).is("nao_compra_em", null).is("nf_entrada_tiny_id", null)
          .gte("dh_emi", `${de}T00:00:00-03:00`).order("dh_emi", { ascending: false }).limit(300),
        supabaseExternal.from("view_compras_nota_controle" as never).select("chave_ref, mp_bags").gte("dia", de).gt("mp_bags", 0).limit(500),
      ]);
      if (t.error) throw t.error;
      const jaMp = new Set(((c.error ? [] : c.data ?? []) as unknown as Array<{ chave_ref: string }>).map((x) => x.chave_ref));
      const out: NotaSolta[] = [];
      for (const n of (t.data ?? []) as Array<{ tiny_id: number; numero: string | null; chave_acesso: string | null; fornecedor_nome: string | null; valor: number | null; data_emissao: string | null }>) {
        out.push({ origem: "tiny", id: `t:${n.tiny_id}`, numero: semZeros(n.numero), fornecedor: n.fornecedor_nome ?? "Sem fornecedor", valor: num(n.valor), dia: n.data_emissao ?? "", tinyId: n.tiny_id, chave: n.chave_acesso });
      }
      for (const n of ((a.error ? [] : a.data ?? []) as Array<{ tiny_id: number; numero: string | null; chave_acesso: string | null; fornecedor_nome: string | null; valor: number | null; data_emissao: string | null; ordem_tiny_id: number }>)) {
        out.push({ origem: "tiny", id: `t:${n.tiny_id}`, numero: semZeros(n.numero), fornecedor: n.fornecedor_nome ?? "Sem fornecedor", valor: num(n.valor), dia: n.data_emissao ?? "", tinyId: n.tiny_id, chave: n.chave_acesso, autoOrdemId: n.ordem_tiny_id });
      }
      if (r.error && !semTabela(r.error)) throw r.error;
      for (const n of ((r.error ? [] : r.data ?? []) as unknown as Array<{ chave: string; emit_nome: string | null; valor: number | null; dh_emi: string | null }>)) {
        if (jaMp.has(n.chave)) continue;
        out.push({ origem: "receita", id: `r:${n.chave}`, numero: numeroDaChave(n.chave), fornecedor: n.emit_nome ?? "Sem fornecedor", valor: num(n.valor), dia: n.dh_emi ? n.dh_emi.slice(0, 10) : "", tinyId: null, chave: n.chave });
      }
      return out;
    },
  });

  // das ligadas sozinhas, só ficam como "sem compra" as que caíram numa ordem que já tinha outra nota
  const soltas = useMemo(() => (soltasQ.data ?? []).flatMap((n): NotaSolta[] => {
    if (n.autoOrdemId == null) return [n];
    const o = ordemPorId.get(n.autoOrdemId);
    return o && ligacaoDuvidosa(n.numero, "auto", o) ? [{ ...n, ligadaSozinha: rotuloOrdem(o) }] : [];
  }), [soltasQ.data, ordemPorId]);

  const montado = useMemo(() => montarLinhas({
    ordens, comprar: abastQ.data?.comprar ?? [], ligadas: ligadasQ.data ?? new Map(), soltas, hoje,
  }), [ordens, abastQ.data, ligadasQ.data, soltas, hoje]);

  return {
    linhas: montado.linhas,
    notasPequenas: montado.notasPequenas,
    ligadas: ligadasQ.data ?? new Map<number, NotaLigada[]>(),
    abastDia: abastQ.data?.dia ?? null,
    abastErro: abastQ.data?.erro ?? (abastQ.error ? (abastQ.error as Error).message : null),
    notasErro: soltasQ.error ? (soltasQ.error as Error).message : null,
    carregando: abastQ.isLoading || soltasQ.isLoading,
    recarregar: () => void qc.invalidateQueries({ queryKey: ["compras"] }),
  };
}

/** Liga as notas soltas a um pedido aberto. A nota prova que o pedido foi feito: rascunho vira "a caminho". */
export async function ligarNotasAoPedido(notas: NotaSolta[], pedido: OrdemQuadro, autor: string | null): Promise<string | null> {
  const agora = new Date().toISOString();
  for (const n of notas) {
    const r = n.origem === "tiny"
      ? await supabaseExternal.from("compras_nf_entrada")
        .update({ ordem_tiny_id: pedido.tiny_id, match_metodo: "manual", match_score: null, conciliado_por: autor, conciliado_em: agora } as never).eq("tiny_id", n.tinyId as number)
      : await supabaseExternal.from("nfe_recebidas" as never)
        .update({ ordem_tiny_id: pedido.tiny_id, ligada_por: autor, ligada_em: agora } as never).eq("chave", n.chave as string);
    if (r.error) return r.error.message;
  }
  if (pedido.kanban_status === "orcamento") {
    const { error } = await supabaseExternal.from("compras_ordens").update({ kanban_status: "aguardando" }).eq("tiny_id", pedido.tiny_id);
    if (error) return error.message;
  }
  return null;
}
