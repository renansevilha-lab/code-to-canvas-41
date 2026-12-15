// ============================================================================
// As três informações que o Seller Center mostra em cada devolução Shopee —
// Solução do reembolso · Status da solicitação · Status da entrega — e, quando
// o comprador devolve o produto, o status dessa devolução (logística reversa).
// Usado nas abas "Shopee (abertas)" e "Perdas Shopee" de /devolucoes
// (componente em src/components/InfoDevolucaoShopee.tsx).
//
// Fonte: shopee_devolucoes (detalhe via get_return_detail + rastreio da IDA via
// get_tracking_info, CLAUDE.md §5.10) e pedidos (transportadora / status).
// O rastreio da ida só é consultado pelo cron 126 para os só-reembolso ACEITOS;
// sem ele, a entrega é deduzida do status do pedido (e o texto diz isso).
// ============================================================================
import { format, parseISO } from "date-fns";

import { supabaseExternal } from "@/integrations/supabase/external-client";

export interface InfoDevolucao {
  return_sn: string;
  order_sn: string | null;
  status: string | null;
  solucao: number | null;
  due_date: string | null;
  /** "disputa até" do Seller Center (seller_compensation_due_date); sem ele vale o due_date — 18/out/2026 */
  prazo_disputa: string | null;
  /** PENDING_REQUEST = validação do vendedor pedida (dá para disputar) */
  compensacao_status: string | null;
  needs_logistics: boolean | null;
  logistica_reversa: string | null;
  /** quando o pacote da devolução chegou ao vendedor (rastreio da volta) — 18/out/2026 */
  volta_entregue_em: string | null;
  /** prazo do vendedor validar o produto devolvido (entrega da volta + 3 dias) */
  prazo_vendedor: string | null;
  tracking_number: string | null;
  itens: { sku: string | null; nome: string | null; qtd: number | null }[] | null;
  ida_status: string | null;
  ida_entregue_em: string | null;
  ida_falha_em: string | null;
  ida_devolvido_em: string | null;
  ida_ultimo_evento: string | null;
  ida_ultimo_em: string | null;
  ida_consultado_em: string | null;
  // de `pedidos`
  opcao_envio: string | null;
  status_pedido: string | null;
}

const COLS_DEV =
  "return_sn,order_sn,status,solucao,due_date,prazo_disputa,compensacao_status,needs_logistics,logistica_reversa,volta_entregue_em,prazo_vendedor,tracking_number,itens," +
  "ida_status,ida_entregue_em,ida_falha_em,ida_devolvido_em,ida_ultimo_evento,ida_ultimo_em,ida_consultado_em";

/** Detalhe das devoluções (por return_sn) + transportadora/status do pedido. */
export async function buscarInfoDevolucao(returnSns: string[]): Promise<Record<string, InfoDevolucao>> {
  const map: Record<string, InfoDevolucao> = {};
  const unicos = Array.from(new Set(returnSns));
  for (let i = 0; i < unicos.length; i += 200) {
    const { data, error } = await supabaseExternal.from("shopee_devolucoes")
      .select(COLS_DEV).in("return_sn", unicos.slice(i, i + 200));
    if (error) throw error;
    for (const r of (data ?? []) as unknown as Omit<InfoDevolucao, "opcao_envio" | "status_pedido">[]) {
      map[r.return_sn] = { ...r, opcao_envio: null, status_pedido: null };
    }
  }
  const orders = Array.from(new Set(Object.values(map).map((d) => d.order_sn).filter((x): x is string => !!x)));
  const porPedido: Record<string, { opcao_envio: string | null; status_pedido: string | null }> = {};
  for (let i = 0; i < orders.length; i += 200) {
    const { data, error } = await supabaseExternal.from("pedidos")
      .select("id,opcao_envio,status_pedido").in("id", orders.slice(i, i + 200));
    if (error) throw error;
    for (const p of (data ?? []) as { id: string; opcao_envio: string | null; status_pedido: string | null }[]) porPedido[p.id] = p;
  }
  for (const d of Object.values(map)) {
    const p = d.order_sn ? porPedido[d.order_sn] : undefined;
    if (p) { d.opcao_envio = p.opcao_envio; d.status_pedido = p.status_pedido; }
  }
  return map;
}

export interface Rotulo { rotulo: string; detalhe?: string; cor: string }

const CINZA = "#5C6470";
const dia = (iso: string | null) => (iso ? format(parseISO(iso), "dd/MM/yyyy") : "");
const diaHora = (iso: string | null) => (iso ? format(parseISO(iso), "dd/MM 'às' HH:mm") : "");

// A Shopee devolve a descrição do rastreio com UTF-8 duplo ("DevoluÃ§Ã£o").
function corrigirTexto(s: string | null): string | null {
  if (!s || !/Ã|Â/.test(s)) return s;
  try { return decodeURIComponent(escape(s)); } catch { return s; }
}

export function solucaoReembolso(d: InfoDevolucao | undefined): Rotulo {
  if (d?.solucao === 1) return { rotulo: "Apenas reembolso", detalhe: "o produto não volta", cor: "#C9432F" };
  if (d?.solucao === 0) return { rotulo: "Devolução e reembolso", detalhe: "o comprador devolve o produto", cor: "#2F6FB0" };
  return { rotulo: "—", detalhe: "detalhe ainda não lido", cor: CINZA };
}

export function statusSolicitacao(d: InfoDevolucao | undefined): Rotulo {
  const st = d?.status ?? "";
  const prazo = d?.prazo_disputa ?? d?.due_date ?? null;
  const dentroDoPrazo = !!prazo && new Date(prazo).getTime() > Date.now();
  // sem pedido de compensação ao vendedor não há validação nem disputa (18/out/2026)
  const pedeValidacao = d?.compensacao_status === "PENDING_REQUEST";
  switch (st) {
    case "REQUESTED": return { rotulo: "Solicitado", detalhe: "aguardando a Shopee", cor: "#2F6FB0" };
    case "PROCESSING":
      if (d?.solucao === 0 && d?.logistica_reversa === "LOGISTICS_DELIVERY_DONE") {
        const pv = d.prazo_vendedor;
        const noPrazo = !!pv && new Date(pv).getTime() > Date.now();
        return noPrazo
          ? { rotulo: "Aguardando sua validação", detalhe: `o produto chegou · validar até ${diaHora(pv)}`, cor: "#C9432F" }
          : { rotulo: "Aguardando a Shopee", detalhe: pv ? `prazo de validação venceu em ${diaHora(pv)}` : "o produto chegou", cor: "#B7791F" };
      }
      return d?.solucao === 0
        ? { rotulo: "Em devolução", detalhe: "o comprador está devolvendo o produto", cor: "#B7791F" }
        : { rotulo: "Em processamento", cor: "#B7791F" };
    case "ACCEPTED":
      if (!pedeValidacao) return { rotulo: "Reembolso aprovado pela Shopee", detalhe: "sem validação do vendedor — não há o que disputar", cor: CINZA };
      return dentroDoPrazo
        ? { rotulo: "Pendente validação do vendedor", detalhe: `a Shopee aprovou o reembolso · disputa até ${dia(prazo)}`, cor: "#C9432F" }
        : { rotulo: "Reembolso concluído", detalhe: "prazo de disputa encerrado", cor: CINZA };
    case "JUDGING": return { rotulo: "Em disputa", detalhe: "julgamento da Shopee", cor: "#7A5CC7" };
    case "SELLER_DISPUTE": return { rotulo: "Disputa aberta", detalhe: "pelo vendedor", cor: "#7A5CC7" };
    case "CANCELLED": return { rotulo: "Cancelada", detalhe: "sem reembolso", cor: "#0E8A5F" };
    case "CLOSED": return { rotulo: "Encerrada", cor: CINZA };
    default: return { rotulo: st || "—", cor: CINZA };
  }
}

const STATUS_PEDIDO: Record<string, string> = {
  TO_CONFIRM_RECEIVE: "Entregue (aguardando o comprador confirmar)",
  COMPLETED: "Pedido concluído",
  SHIPPED: "Em trânsito",
  PROCESSED: "Aguardando coleta",
  READY_TO_SHIP: "Aguardando envio",
  TO_RETURN: "Em devolução",
  IN_CANCEL: "Em cancelamento",
  CANCELLED: "Cancelado",
};

/** Status da ENTREGA ORIGINAL (ida) — o que o Seller Center chama de "Status da entrega". */
export function statusEntrega(d: InfoDevolucao | undefined): Rotulo {
  if (!d) return { rotulo: "—", cor: CINZA };
  const transp = d.opcao_envio ?? undefined;
  const evento = corrigirTexto(d.ida_ultimo_evento);
  if (d.ida_consultado_em) {
    if ((evento && /descartad|perdid|extravi|avariad/i.test(evento)) || /LOST/i.test(d.ida_status ?? "")) {
      return { rotulo: evento ?? "Perdido", detalhe: [dia(d.ida_ultimo_em), transp].filter(Boolean).join(" · "), cor: "#C9432F" };
    }
    if (d.ida_devolvido_em) {
      return { rotulo: "Devolvido ao vendedor (Shopee)", detalhe: [`em ${dia(d.ida_devolvido_em)}`, transp].filter(Boolean).join(" · "), cor: "#D9622B" };
    }
    if (d.ida_entregue_em) {
      return { rotulo: "Entregue", detalhe: [`em ${dia(d.ida_entregue_em)}`, transp].filter(Boolean).join(" · "), cor: "#0E8A5F" };
    }
    if (d.ida_falha_em || /FAIL/i.test(d.ida_status ?? "")) {
      return { rotulo: "Falha na entrega", detalhe: [d.ida_falha_em ? `em ${dia(d.ida_falha_em)}` : "", transp].filter(Boolean).join(" · "), cor: "#B7791F" };
    }
    return { rotulo: evento ?? "Sem evento conclusivo", detalhe: [dia(d.ida_ultimo_em), transp].filter(Boolean).join(" · "), cor: CINZA };
  }
  const st = d.status_pedido ?? "";
  return {
    rotulo: STATUS_PEDIDO[st] ?? (st || "—"),
    detalhe: [transp, "pelo status do pedido (rastreio não consultado)"].filter(Boolean).join(" · "),
    cor: st === "TO_CONFIRM_RECEIVE" || st === "COMPLETED" ? "#0E8A5F" : CINZA,
  };
}

// Rótulos do Seller Center para a logística reversa (códigos vistos no banco).
const LOGISTICA_REVERSA: Record<string, { rotulo: string; detalhe?: string }> = {
  LOGISTICS_NOT_STARTED: { rotulo: "Não iniciada" },
  LOGISTICS_REQUEST_CREATED: { rotulo: "Aguardando postagem", detalhe: "o comprador ainda não postou" },
  LOGISTICS_PENDING_ARRANGE: { rotulo: "Aguardando agendamento" },
  LOGISTICS_READY: { rotulo: "Pronta para postagem" },
  LOGISTICS_PICKUP_RETRY: { rotulo: "Nova tentativa de coleta" },
  LOGISTICS_PICKUP_FAILED: { rotulo: "Falha na coleta" },
  LOGISTICS_PICKUP_DONE: { rotulo: "Postado", detalhe: "a caminho do vendedor" },
  LOGISTICS_DELIVERY_FAILED: { rotulo: "Falha na entrega ao vendedor" },
  LOGISTICS_DELIVERY_DONE: { rotulo: "Entregue ao vendedor" },
  LOGISTICS_REQUEST_CANCELED: { rotulo: "Cancelada" },
  LOGISTICS_LOST: { rotulo: "Perdida no caminho" },
};

// Transportadora da volta pelo formato do rastreio: padrão UPU (AP123456789BR) =
// Correios; "AP" é a autorização de postagem da Logística Reversa.
function transportadoraVolta(trk: string | null): string | null {
  if (!trk) return null;
  if (/^AP\d{9}BR$/i.test(trk)) return "Correios Logística Reversa";
  if (/^[A-Z]{2}\d{9}BR$/i.test(trk)) return "Correios";
  return null;
}

/** Status da devolução do produto (logística reversa) — só quando o produto volta. */
export function statusDevolucaoProduto(d: InfoDevolucao | undefined): Rotulo | null {
  if (!d || d.solucao === 1) return null;
  if (d.solucao !== 0 && !d.needs_logistics) return null;
  const c = d.logistica_reversa ?? "";
  const base = LOGISTICA_REVERSA[c] ?? { rotulo: c ? c.replace(/^LOGISTICS_/, "").replace(/_/g, " ").toLowerCase() : "—" };
  const cor = c === "LOGISTICS_DELIVERY_DONE" ? "#0E8A5F"
    : /FAIL|LOST/.test(c) ? "#C9432F"
    : c === "LOGISTICS_PICKUP_DONE" ? "#B7791F"
    : c === "LOGISTICS_REQUEST_CANCELED" ? CINZA : "#2F6FB0";
  const chegou = c === "LOGISTICS_DELIVERY_DONE" && d.volta_entregue_em ? `em ${diaHora(d.volta_entregue_em)}` : null;
  const detalhe = [chegou, base.detalhe, transportadoraVolta(d.tracking_number), d.tracking_number].filter(Boolean).join(" · ");
  return { rotulo: base.rotulo, detalhe: detalhe || undefined, cor };
}

// ---------------------------------------------------------------------------
// Motivos de disputa (get_return_dispute_reason). A Shopee NÃO devolve o nome do
// motivo, só o número e o que exige de prova. Os números mudam de loja para loja:
// a Ottz usa 46–56 e a Bumi 81–89 para os mesmos motivos (conferido em 15/dez/2026),
// e o "outro motivo" vem com a prova em inglês. Por isso o nome sai primeiro do
// texto da prova; a tabela por número é só reserva. O 81 da Bumi vem como "live test"
// (registro de teste da Shopee) e fica fora da lista.
// ---------------------------------------------------------------------------
const NOME_MOTIVO_DISPUTA: Record<number, string> = {
  46: "Outro motivo, sem foto (a Shopee não informa o nome)",
  47: "Produto voltou com dano ou problema",
  48: "Pacote voltou vazio ou faltando item",
  49: "Produto que voltou é diferente do anunciado",
  50: "Outro motivo (com foto ou vídeo)",
  53: "Enviei o pedido completo (itens e identificação do pedido)",
  54: "Tenho foto ou vídeo da expedição",
  55: "Problema no tipo de embalagem ou pacote",
  56: "Produto voltou com sinais de uso",
  82: "Produto voltou com dano ou problema",
  83: "Pacote voltou vazio ou faltando item",
  84: "Produto que voltou é diferente do anunciado",
  86: "Outro motivo (com foto ou vídeo)",
  89: "Produto voltou com sinais de uso",
};
type MotivoD = { dispute_reason: number; dispute_requirement?: string | null; evidence_module_list?: { requirement: string; is_required: boolean }[] | null };
const textoMotivo = (m: MotivoD) => [m.dispute_requirement ?? "", ...(m.evidence_module_list ?? []).map((x) => x.requirement ?? "")].join(" ").replace(/\s+/g, " ").trim();
/** Registro de teste da Shopee ("live test"): não é motivo de verdade e não deve ser escolhido. */
export const motivoDisputaDeTeste = (m: MotivoD) => /^live test$/i.test(textoMotivo(m)) || /\blive test\b/i.test(m.evidence_module_list?.[0]?.requirement ?? "");
function nomePelaProva(t: string): string | null {
  const x = t.toLowerCase();
  if (/evid[eê]ncias de uso/.test(x)) return "Produto voltou com sinais de uso";
  if (/pacote vazio/.test(x)) return "Pacote voltou vazio ou faltando item";
  if (/diferente do item no an[uú]ncio/.test(x)) return "Produto que voltou é diferente do anunciado";
  if (/dano ?\/ ?problema/.test(x)) return "Produto voltou com dano ou problema";
  if (/submit evidences|upload evidence/.test(x)) return "Outro motivo (com foto ou vídeo)";
  return null;
}
export function nomeMotivoDisputa(m: MotivoD): string {
  const pelaProva = nomePelaProva(textoMotivo(m));
  if (pelaProva) return pelaProva;
  const fixo = NOME_MOTIVO_DISPUTA[m.dispute_reason];
  if (fixo) return fixo;
  const prova = m.evidence_module_list?.[0]?.requirement?.trim();
  if (prova) return prova.replace(/\s+/g, " ").slice(0, 90);
  const texto = (m.dispute_requirement ?? "").trim().split("\n")[0];
  if (texto) return texto.slice(0, 90);
  return `Outro motivo, sem foto (nº ${m.dispute_reason}; a Shopee não informa o nome)`;
}
/** Traduz a prova que a Shopee pede quando ela vem em inglês. */
const traduzProva = (t: string) => t
  .replace(/Submit evidences \(photo\/video\) that will support your request/i, "Envie fotos ou vídeos que comprovem o seu pedido")
  .replace(/Please upload evidence as requested\.?/i, "Envie as provas pedidas");
/** O que a Shopee pede de prova para o motivo (texto para mostrar embaixo da lista). */
export function provaMotivoDisputa(m: { dispute_requirement?: string | null; evidence_module_list?: { requirement: string; is_required: boolean }[] | null } | undefined): string | null {
  if (!m) return null;
  const mods = (m.evidence_module_list ?? []).map((x) => `${traduzProva(x.requirement.replace(/\s+/g, " ").trim())}${x.is_required ? " (obrigatório)" : ""}`);
  return mods.length ? mods.join(" · ") : null;
}
