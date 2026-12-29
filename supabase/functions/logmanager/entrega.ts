// Regras puras da entrega (sem rede nem banco): teste em scripts/teste-entrega-loja.mjs.
export type Evento = { status: string; em: string }; // em = ISO com fuso
export type Resumo = { status: string | null; status_em: string | null; coletado_em: string | null; em_rota_em: string | null; entregue_em: string | null; encerrado: boolean };
export const ROTULO: Record<string, string> = {
  pending: "pendente", ready_to_ship: "pronto para enviar", collected: "coletado", received: "recebido na transportadora", handling: "em manuseio",
  carrier_transfer: "transferido de transportadora", other_carrier: "coletado por outra transportadora", shipped: "em rota de entrega", delivered: "entregue",
  away: "cliente ausente", incorrect_address: "endereço incompleto", recused: "recusado", risk_area: "área de risco", affected_by_rain: "área afetada pela chuva",
  prejudicted: "problema no veículo", not_collected: "não coletado", collect_not_performed: "coleta sem sucesso", avaried: "avariado", stolen: "extraviado",
  thefted: "roubo ou furto", confrontation: "acareação", in_devolution: "em devolução", devolution: "devolvido", cancelled: "cancelado",
};
export const PROBLEMA = new Set(["away", "incorrect_address", "recused", "risk_area", "affected_by_rain", "prejudicted", "not_collected", "collect_not_performed", "avaried", "stolen", "thefted", "confrontation", "in_devolution", "devolution", "cancelled"]);
export const FINAL = new Set(["delivered", "devolution", "cancelled", "stolen", "thefted"]);
const COM_TRANSPORTADORA = new Set(["collected", "received", "handling", "carrier_transfer", "other_carrier", "shipped", "delivered"]);

/** Datas da LogManager vêm sem fuso, no horário de Brasília. */
export function isoBR(d: unknown): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(String(d ?? ""));
  if (!m) return null;
  const x = new Date(`${m[1]}T${m[2].length === 5 ? m[2] + ":00" : m[2]}-03:00`);
  return isNaN(x.getTime()) ? null : x.toISOString();
}

export function lerHistorico(bruto: unknown): Evento[] {
  return (Array.isArray(bruto) ? bruto : [])
    .map((s: any, i: number) => ({ status: String(s?.status ?? "").trim().toLowerCase(), em: isoBR(s?.date) ?? "", i }))
    .filter((e) => /^[a-z_]{2,40}$/.test(e.status) && e.em)
    .sort((a, b) => a.em.localeCompare(b.em) || b.i - a.i) // a API manda do mais novo para o mais antigo
    .map(({ status, em }) => ({ status, em }));
}

export function resumir(h: Evento[]): Resumo {
  const ultimo = h[h.length - 1] ?? null;
  return {
    status: ultimo?.status ?? null, status_em: ultimo?.em ?? null,
    coletado_em: h.find((e) => COM_TRANSPORTADORA.has(e.status))?.em ?? null,
    em_rota_em: ultimo?.status === "shipped" ? ultimo.em : null, // voltou para a base = deixa de estar em rota
    entregue_em: h.find((e) => e.status === "delivered")?.em ?? null,
    encerrado: !!ultimo && FINAL.has(ultimo.status),
  };
}

/** Qual e-mail cabe agora. Nada retroativo (só evento depois de "desde") nem velho (6 horas). */
export function emailDevido(r: Resumo, desde: string | null, esperaRotaMin: number, agora = Date.now()): "coletado" | "em_rota" | null {
  if (!desde || !r.status || r.encerrado || PROBLEMA.has(r.status)) return null;
  const novo = (em: string | null) => !!em && Date.parse(em) >= Date.parse(desde) && agora - Date.parse(em) < 6 * 3600_000;
  // já saiu para entrega: não manda "foi coletado" junto
  if (novo(r.em_rota_em) && agora - Date.parse(r.em_rota_em!) >= esperaRotaMin * 60_000) return "em_rota";
  return novo(r.coletado_em) ? "coletado" : null;
}

export type EventoLoja = { chave: string; status: string; texto: string; em: string };
/** Eventos que a loja deve receber, na ordem. "Em rota" que voltou logo para a base não conta. */
export function eventosDaLoja(h: Evento[], esperaRotaMin: number, agora = Date.now()): EventoLoja[] {
  const s: EventoLoja[] = [];
  h.forEach((e, i) => {
    const prox = h[i + 1];
    const chave = `${e.status}@${e.em}`;
    if (e.status === "shipped") {
      const durou = (prox ? Date.parse(prox.em) : agora) - Date.parse(e.em);
      if (durou >= esperaRotaMin * 60_000 || prox?.status === "delivered") s.push({ chave, status: "out_for_delivery", texto: "Saiu para entrega", em: e.em });
    } else if (["away", "incorrect_address", "recused", "risk_area"].includes(e.status)) {
      s.push({ chave, status: "delivery_attempt_failed", texto: `Tentativa de entrega: ${ROTULO[e.status]}`, em: e.em });
    } else if (e.status === "delivered") s.push({ chave, status: "delivered", texto: "Pedido entregue", em: e.em });
  });
  return s;
}

export type Aviso = { chave: string; texto: string; nivel: "erro" | "aviso" };
/** Avisos do Discord: problema (um por ocorrência) e prazo vencido (um por pedido, a partir das 20h do dia prometido). */
export function avisosDevidos(r: Resumo, prazo: string | null, ja: string[], agora = Date.now()): Aviso[] {
  const s: Aviso[] = [];
  if (r.status && PROBLEMA.has(r.status)) s.push({ chave: `${r.status}@${r.status_em}`, texto: `Situação na transportadora: **${ROTULO[r.status] ?? r.status}**.`, nivel: "erro" });
  if (prazo && !r.encerrado && agora > Date.parse(`${prazo}T20:00:00-03:00`)) {
    s.push({ chave: "atraso", texto: `Prometido para ${prazo.slice(8)}/${prazo.slice(5, 7)} e ainda não consta como entregue (situação: ${r.status ? ROTULO[r.status] ?? r.status : "sem coleta"}).`, nivel: "aviso" });
  }
  return s.filter((x) => !ja.includes(x.chave));
}
