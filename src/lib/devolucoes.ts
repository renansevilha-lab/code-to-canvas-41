// ============================================================================
// Devoluções e reembolsos — reforma (29/out/2026). Tipos, rótulos e chamadas
// da aba "Pede resposta": a fila única Shopee + Mercado Livre
// (view_devolucoes_pede_resposta), o painel do caso (RPC devolucao_caso), as
// sugestões de resposta (RPC devolucao_sugestoes) e o registro do que foi
// respondido (devolucao_resposta — é o que ensina o sistema). Regra no banco:
// docs/devolucoes-reforma.sql; plano em docs/devolucoes-reforma-plano.md.
// ============================================================================
import { EXTERNAL_PUBLISHABLE_KEY, EXTERNAL_URL, supabaseExternal } from "@/integrations/supabase/external-client";

export type Marketplace = "shopee" | "mercadolivre";
export type Empresa = "ottz" | "svl";

export interface CasoFila {
  marketplace: Marketplace;
  conta: string;
  empresa: Empresa | null;
  case_id: string;
  order_sn: string | null;
  status_mkt: string | null;
  motivo: string | null;
  motivo_nome: string | null;
  texto_cliente: string | null;
  solucao: string | null;
  valor: number | null;
  fotos_cliente: number;
  criado_em: string | null;
  atualizado_em: string | null;
  acao_esperada: string;
  precisa_acao: boolean;
  prazo: string | null;
  acoes: Array<{ action: string; mandatory?: boolean; due_date?: string | null }>;
  itens: Array<{ sku: string | null; nome: string | null; qtd: number | null; preco?: number | null }>;
  logistica_reversa: string | null;
  rastreio_volta: string | null;
  volta_entregue_em: string | null;
  sku: string | null;
  nome_produto: string | null;
  foto: string | null;
  tiny_numero: string | null;
  tiny_pedido_id: number | null;
  tiny_situacao: string | null;
  entrada_em: string | null;
  entrada_problemas: Array<{ sku: string | null; estado: string | null; obs: string | null; qtd_esperada: number | null; qtd_recebida: number | null }> | null;
  entrada_causa: string | null;
  separador: string | null;
  respondido_em: string | null;
  respondido_acao: string | null;
  respondido_causa: string | null;
  causa_interna: string | null;
  causa_provavel: string | null;
  urgencia: "vencido" | "hoje" | "amanha" | "depois" | null;
}

/** Forma de envio do pedido, como a equipe chama (23/nov/2026). Shopee = opção de envio; ML = tipo de logística.
 *  ML sem tipo = pedido sem Mercado Envios (tag no_shipping: entrega combinada com o comprador). */
export function modoEnvioPt(marketplace: string | null | undefined, opcao: string | null | undefined, logistica: string | null | undefined): { nome: string; dica?: string } {
  if (marketplace === "mercadolivre") {
    const m: Record<string, string> = { fulfillment: "Full", self_service: "Flex", xd_drop_off: "Agência", drop_off: "Agência", cross_docking: "Coleta" };
    if (logistica && m[logistica]) return { nome: m[logistica] };
    if (logistica) return { nome: logistica };
    return { nome: "Sem Mercado Envios", dica: "O ML registra este pedido sem envio pelo Mercado Envios: entrega combinada direto com o comprador, sem rastreio do ML." };
  }
  if (opcao) return { nome: opcao };
  return { nome: "não informado" };
}
export interface EnvioPedido { id: string; marketplace: string; opcao_envio: string | null; logistica_tipo: string | null; subtotal_produtos: number | null }
/** Forma de envio e valor dos pedidos da fila (só os ids pedidos, em lotes). */
export async function lerEnviosPedidos(ids: string[]): Promise<Record<string, EnvioPedido>> {
  const out: Record<string, EnvioPedido> = {};
  const unicos = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unicos.length; i += 150) {
    const { data, error } = await supabaseExternal.from("pedidos").select("id, marketplace, opcao_envio, logistica_tipo, subtotal_produtos").in("id", unicos.slice(i, i + 150));
    if (error) throw error;
    for (const p of (data ?? []) as EnvioPedido[]) out[p.id] = p;
  }
  return out;
}

export interface Causa { codigo: string; grupo: string; nome: string; ordem: number; ativo: boolean }

export const GRUPO_CAUSA_PT: Record<string, string> = {
  separacao: "Separação", embalagem: "Embalagem", transportadora: "Transportadora",
  produto: "Produto", cliente: "Cliente", outro: "Outro", peso: "Limite de peso do envio",
};

/** Situação da NF de devolução do caso (coluna nf_estado da view_devolucao_erros). */
export const NF_ESTADO_PT: Record<string, { rotulo: string; tom: "g" | "a" | "r" | "n" | "azul"; ajuda: string }> = {
  emitida:        { rotulo: "NF de devolução emitida", tom: "g", ajuda: "achamos a nota de devolução autorizada que referencia a venda" },
  pendente:       { rotulo: "Criada, falta autorizar", tom: "a", ajuda: "a devolução foi criada e ainda não foi autorizada na SEFAZ" },
  na_fila:        { rotulo: "Na fila da devolução automática", tom: "azul", ajuda: "o robô de devolução ainda vai emitir" },
  falta:          { rotulo: "Falta a NF de devolução", tom: "r", ajuda: "tem nota de venda e reembolso, mas nenhuma devolução foi encontrada" },
  sem_nota_venda: { rotulo: "Sem nota de venda ligada", tom: "n", ajuda: "nenhuma nota de venda achada para o pedido (pode ter sido cancelado antes de faturar)" },
  do_marketplace: { rotulo: "Nota do marketplace (Full)", tom: "n", ajuda: "a venda foi faturada pelo emissor do marketplace; a devolução é dele" },
  fora_regra:     { rotulo: "Fora da regra (Simples)", tom: "n", ajuda: "venda da ACZ antes de 10/08/2026: fica fora, decisão do dono" },
  aguardando:     { rotulo: "Caso em aberto", tom: "n", ajuda: "ainda não se sabe se haverá reembolso" },
  nao_precisa:    { rotulo: "Não precisa", tom: "n", ajuda: "sem reembolso (a venda ficou) ou a nota de venda foi cancelada" },
  sem_dado:       { rotulo: "Ainda não conferido", tom: "n", ajuda: "caso novo: a conferência roda a cada 30 minutos" },
};

/** O que o marketplace espera de nós (coluna acao_esperada da view). */
export const ACAO_ESPERADA: Record<string, { rotulo: string; tom: "r" | "a" | "g" | "n" | "azul"; curto: string }> = {
  responder:           { rotulo: "Responder à solicitação", curto: "Responder", tom: "r" },
  validar_produto:     { rotulo: "Validar o produto devolvido", curto: "Validar produto", tom: "r" },
  validar_reembolso:   { rotulo: "Validar o reembolso (ou disputar)", curto: "Validar reembolso", tom: "r" },
  responder_mediador:  { rotulo: "Responder ao mediador do ML", curto: "Mediador", tom: "r" },
  responder_comprador: { rotulo: "Responder ao comprador", curto: "Comprador", tom: "a" },
  reembolsar:          { rotulo: "Decidir o reembolso", curto: "Reembolso", tom: "a" },
  abrir_disputa:       { rotulo: "Abrir disputa", curto: "Disputa", tom: "a" },
  aguardando_produto:  { rotulo: "Aguardando o produto voltar", curto: "Aguardando", tom: "n" },
  em_analise:          { rotulo: "Em análise da Shopee", curto: "Em análise", tom: "azul" },
  disputa_aberta:      { rotulo: "Disputa aberta", curto: "Disputa", tom: "azul" },
  acompanhar:          { rotulo: "Só acompanhar", curto: "Acompanhar", tom: "n" },
};
export const acaoEsperada = (a: string) => ACAO_ESPERADA[a] ?? { rotulo: a, curto: a, tom: "n" as const };

/** Motivos da Shopee (reason) e os nomes do catálogo do ML (ml_claim_motivos.nome). */
export const MOTIVO_PT: Record<string, string> = {
  ITEM_MISSING: "Item faltando", FUNCTIONAL_DMG: "Defeito funcional", PHYSICAL_DMG: "Dano físico",
  ITEM_WRONGDAMAGED: "Item errado/danificado", WRONG_ITEM: "Item errado", NOT_RECEIPT: "Não recebeu",
  DIFF: "Diferente do anunciado", NOT_AS_DESCRIBED: "Diferente do anunciado", CHANGE_MIND: "Desistiu da compra",
  ITEM_FAKE: "Alega falsificado", COUNTERFEIT: "Alega falsificado", USED: "Alega usado", EXPIRED_PRODUCT: "Produto vencido",
  SPILLED_CONTENTS: "Conteúdo vazou", DAMAGED_OTHERS: "Chegou danificado", ITEM_NOT_FIT: "Não serviu",
  SUSPICIOUS_PARCEL: "Pacote violado", OUTER_DAMAGED_PACKAGE: "Embalagem externa danificada", OTHER: "Outro",
  // ML
  repentant_buyer: "Comprador desistiu", undelivered_repentant_buyer: "Desistiu antes de receber",
  different_item_other: "Recebeu outro produto", different_than_published: "Diferente do anúncio",
  broken_item: "Produto quebrado", sup_broken_item: "Produto quebrado", damaged_package_broken_item: "Embalagem danificada, produto quebrado",
  missing_accessories: "Faltou acessório", missing_item: "Faltou item", damaged_package_missing_item: "Embalagem danificada, faltou item",
  respondent_unanswered: "Vendedor não respondeu", estimated_delivery_out_of_time: "Entrega fora do prazo",
  change_receiver_address: "Mudou o endereço", undelivered_other: "Não entregue (outro)",
  delivered_but_not_receive_package: "Consta entregue, não recebeu", selected_wrong_product: "Escolheu o produto errado",
  delivery_date_changed: "Data de entrega mudou", need_earlier_delivery: "Precisava receber antes",
  other_cancellation_unspecified_reason: "Cancelou sem informar o motivo", other_cancellation_reason: "Cancelou (outro motivo)",
  shipping_address_change: "Mudou o endereço de entrega", better_price_found: "Achou preço melhor",
  seller_not_responding: "Vendedor não respondeu", purchase_better_product_found: "Achou produto melhor",
  delivery_date_not_met: "Não entregou na data", different_color_or_size: "Cor ou tamanho diferente",
  not_working_item: "Produto não funciona", selected_wrong_quantity: "Escolheu a quantidade errada",
  purchase_regret: "Desistiu da compra", other_delivery_timing_reason: "Prazo de entrega (outro)",
  other_purchase_no_longer_wanted_reason: "Não quer mais (outro)", listing_error: "Erro no anúncio",
  selected_wrong_product_features: "Escolheu característica errada", purchase_wrong_item: "Comprou o produto errado",
  delivery_or_pickup_method_change: "Mudou a forma de entrega", empty_box: "Caixa vazia",
  unclear_delivery_date: "Data de entrega pouco clara", damaged_package_missing_accessories: "Embalagem danificada, faltou acessório",
  other_product_change_reason: "Quer trocar o produto (outro)", purchase_later_preferred: "Prefere comprar depois",
};
export const motivoPt = (m: string | null) => (m ? MOTIVO_PT[m] ?? m.replace(/_/g, " ") : "—");

export const SOLUCAO_PT: Record<string, string> = {
  devolucao: "Devolução e reembolso", reembolso: "Apenas reembolso", mediacao: "Mediação",
  cancelamento: "Cancelamento", returns: "Devolução",
};

export const lojaDe = (c: CasoFila) =>
  c.marketplace === "shopee" ? (c.empresa === "svl" ? "Bumi Pet" : "Ottz Pet") : (c.empresa === "svl" ? "SVL Store" : "Ottz Pet");

// ---------------------------------------------------------------------------
// Leituras
// ---------------------------------------------------------------------------

export async function listarFila(): Promise<CasoFila[]> {
  const { data, error } = await supabaseExternal.from("view_devolucoes_pede_resposta" as never).select("*").limit(2000);
  if (error) throw error;
  return ((data ?? []) as unknown as CasoFila[]).map((c) => ({
    ...c, valor: c.valor == null ? null : Number(c.valor), acoes: c.acoes ?? [], itens: c.itens ?? [],
  }));
}

export async function listarCausas(): Promise<Causa[]> {
  const { data, error } = await supabaseExternal.from("devolucao_causa" as never).select("*").eq("ativo", true).order("ordem");
  if (error) throw error;
  return (data ?? []) as unknown as Causa[];
}

export interface CasoDetalhe {
  caso: CasoFila & Record<string, unknown>;
  itens: Array<{ sku: string | null; nome: string | null; qtd: number | null; preco: number | null; foto: string | null; variacao?: string | null; sku_vendido?: string | null }>;
  pedido: Record<string, unknown> | null;
  tiny: {
    tiny_pedido_id: number | null; numero_pedido: string | null; situacao: string | null; codigo_rastreamento: string | null;
    forma_envio: string | null; transportadora: string | null; numero_nota_fiscal: string | null; serie_nfe: string | null;
    data_emissao_nfe: string | null; cliente_nome: string | null; cliente_uf: string | null; cliente_cidade: string | null;
    data_envio: string | null; data_entrega: string | null;
  } | null;
  entrada: {
    id: string; recebido_em: string | null; recebido_por: string | null; status: string | null; conferido_ok: boolean | null;
    observacao: string | null; causa_interna: string | null; separador: string | null;
    itens: Array<{ sku: string | null; nome_produto: string | null; estado: string | null; observacao: string | null; qtd_esperada: number | null; qtd_recebida: number | null }>;
  } | null;
  separador: string | null;
  respostas: Array<{ id: number; acao: string; texto_resposta: string | null; causa_interna: string | null; respondido_por: string | null; respondido_em: string; ok: boolean | null; resultado: string | null; sugestao_usada: string | null; case_id: string }>;
  shopee?: Record<string, unknown> & { images?: string[] | null; text_reason?: string | null };
  reembolso?: { classe: string | null; valor_reembolsado: number | null; descontado_vendedor: number | null; compensado: number | null; cmv: number | null; teve_disputa: boolean | null } | null;
  outras_do_pedido?: Array<{ return_sn: string; status: string | null; reason: string | null; create_time: string | null }>;
  ml?: Record<string, unknown> & { motivo_nome?: string | null; motivo_detalhe?: string | null; expected_resolution?: string | null };
  mensagens?: Array<{ hash: string; de: string | null; para: string | null; texto: string | null; anexos: unknown[]; data: string | null; stage: string | null }>;
  envio_devolucao?: Array<Record<string, unknown>>;
  erro?: string;
}

export async function lerCaso(marketplace: Marketplace, caseId: string): Promise<CasoDetalhe> {
  const { data, error } = await supabaseExternal.rpc("devolucao_caso" as never, { p_marketplace: marketplace, p_case_id: caseId } as never);
  if (error) throw error;
  return data as unknown as CasoDetalhe;
}

export interface Sugestoes {
  historico: Array<{ id: number; texto_resposta: string; acao: string | null; causa_interna: string | null; vezes: number; ultima_em: string; score: number; ultimo_pedido: string | null }>;
  modelos: Array<{ id: number; nome: string; texto: string; acao: string | null; causa_interna: string | null; usos: number }>;
  total_respostas: number;
}

export async function lerSugestoes(p: { marketplace: Marketplace; motivo: string | null; causa: string | null; acao: string | null; texto: string | null }): Promise<Sugestoes> {
  const { data, error } = await supabaseExternal.rpc("devolucao_sugestoes" as never, {
    p_marketplace: p.marketplace, p_motivo: p.motivo, p_causa: p.causa, p_acao: p.acao, p_texto: p.texto, p_n: 5,
  } as never);
  if (error) throw error;
  return data as unknown as Sugestoes;
}

// ---------------------------------------------------------------------------
// Escritas na gestão (o histórico que ensina)
// ---------------------------------------------------------------------------

export type AcaoResposta =
  | "aprovar" | "disputar" | "oferta" | "mensagem_comprador" | "mensagem_mediador"
  | "reembolsar" | "validar_ok" | "validar_recusa" | "so_causa" | "registro_manual";

export interface NovaResposta {
  caso: CasoFila;
  acao: AcaoResposta;
  causa_interna: string | null;
  texto_resposta?: string | null;
  motivo_disputa_id?: string | null;
  sugestao_usada?: "nenhuma" | "historico" | "modelo" | "ia" | "ia_editada";
  respondido_por: string | null;
  enviado?: unknown;
  resposta_mkt?: unknown;
  ok?: boolean | null;
  entrada_estado?: string | null;
}

/** Grava a resposta (ou só a causa) no histórico. Vale para Shopee e ML. */
export async function registrarResposta(r: NovaResposta): Promise<void> {
  const c = r.caso;
  const { error } = await supabaseExternal.from("devolucao_resposta" as never).insert({
    marketplace: c.marketplace, conta: c.conta, case_id: c.case_id, order_sn: c.order_sn,
    motivo_mkt: c.motivo_nome ?? c.motivo, texto_cliente: c.texto_cliente, solucao: c.solucao, valor: c.valor,
    fotos_cliente: c.fotos_cliente, tem_entrada_galpao: !!c.entrada_em, estado_item: r.entrada_estado ?? null,
    causa_interna: r.causa_interna, separador: c.separador, acao: r.acao, texto_resposta: r.texto_resposta ?? null,
    motivo_disputa_id: r.motivo_disputa_id ?? null, sugestao_usada: r.sugestao_usada ?? "nenhuma",
    respondido_por: r.respondido_por, enviado: r.enviado ?? null, resposta_mkt: r.resposta_mkt ?? null, ok: r.ok ?? null,
  } as never);
  if (error) throw error;
}

/** Causa interna também na entrada do galpão do mesmo pedido (quando existe). */
export async function marcarCausaNaEntrada(entradaId: string, causa: string | null): Promise<void> {
  const { error } = await supabaseExternal.from("devolucoes_recebidas" as never).update({ causa_interna: causa } as never).eq("id", entradaId);
  if (error) throw error;
}

export async function salvarModelo(m: { nome: string; marketplace: Marketplace | null; causa_interna: string | null; acao: string | null; texto: string; criado_por: string | null }) {
  const { error } = await supabaseExternal.from("devolucao_resposta_modelo" as never).insert(m as never);
  if (error) throw error;
}

export async function contarUsoModelo(id: number, usos: number) {
  await supabaseExternal.from("devolucao_resposta_modelo" as never).update({ usos: usos + 1 } as never).eq("id", id);
}

// ---------------------------------------------------------------------------
// Chamadas às edge functions (com a sessão do usuário; a chave publicável só
// como reserva — as escritas no marketplace passam a exigir login no passo 4)
// ---------------------------------------------------------------------------

async function tokenSessao(): Promise<string> {
  const { data } = await supabaseExternal.auth.getSession();
  return data.session?.access_token ?? EXTERNAL_PUBLISHABLE_KEY;
}

export async function chamarFn(fn: string, qs: string, body?: unknown): Promise<Record<string, unknown>> {
  const token = await tokenSessao();
  const resp = await fetch(`${EXTERNAL_URL}/functions/v1/${fn}?${qs}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const d = (await resp.json().catch(() => ({}))) as { ok?: boolean; erro?: string; error?: string; resposta?: { message?: string }; message?: string };
  if (!resp.ok || d.ok === false) throw new Error(d.erro ?? d.error ?? d.resposta?.message ?? d.message ?? `HTTP ${resp.status}`);
  return d as Record<string, unknown>;
}

export const chamarShopee = (qs: string, body?: unknown) => chamarFn("shopee-devolucao-probe", qs, body);
export const chamarMl = (qs: string, body?: unknown) => chamarFn("ml-devolucao-lookup", qs, body);

/** Ações do vendedor na reclamação do ML (ml-devolucao-lookup v6). Sem `confirmar` = prévia. */
export type ModuloMl = "claim-mensagem" | "claim-reembolsar" | "claim-devolucao" | "claim-disputa" | "claim-review";
export interface RespostaAcaoMl {
  ok: boolean; previa?: boolean; erro?: string | null; acoes?: string[]; status?: number;
  ofertas_parciais?: { currency_id: string; available_offers: Array<{ amount: number; percentage: number }> } | null;
  return_id?: number; devolucao?: { status: string; status_money: string; shipments: Array<{ shipment_id: number; status: string; tracking_number: string | null }> };
  motivos_falha?: Array<{ id: string; name: string; detail: string; apply: string[] }>;
  resposta?: unknown;
}
export function acaoMl(modulo: ModuloMl, body: Record<string, unknown>): Promise<RespostaAcaoMl> {
  return chamarMl(`modulo=${modulo}`, { modulo, ...body }) as unknown as Promise<RespostaAcaoMl>;
}

export const ACAO_ML_PT: Record<string, string> = {
  send_message_to_mediator: "responder ao mediador", send_message_to_complainant: "responder ao comprador", recontact: "falar com o comprador",
  refund: "reembolsar", allow_partial_refund: "reembolso parcial", open_dispute: "pedir mediação", allow_return: "aceitar a devolução",
  return_review_ok: "validar o produto devolvido", return_review_fail: "recusar o produto devolvido",
  return_review_unified_ok: "validar o produto devolvido", return_review_unified_fail: "recusar o produto devolvido",
};

export function arquivoParaBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]+,/, ""));
    r.onerror = () => reject(new Error("falha ao ler o arquivo"));
    r.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------------

export const brl = (v: number | null | undefined) =>
  v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function prazoTexto(iso: string | null): { txt: string; tom: "r" | "a" | "n" } {
  if (!iso) return { txt: "sem prazo", tom: "n" };
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return { txt: "venceu", tom: "r" };
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return { txt: `${Math.max(1, Math.floor(ms / 60_000))} min`, tom: "r" };
  if (h < 24) return { txt: `${h} h`, tom: "r" };
  const d = Math.floor(h / 24);
  // dias + horas: "1 dia" para 45 h parecia 1 dia a menos que o Seller Center, que arredonda para cima ("2 dias")
  const r = h % 24;
  return { txt: `${d} dia${d > 1 ? "s" : ""}${r ? ` e ${r} h` : ""}`, tom: d <= 1 ? "a" : "n" };
}

export const diaHora = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
export const dia = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";

/** Link do caso no painel do marketplace. */
export function linkMarketplace(c: CasoFila): string | null {
  if (c.marketplace === "shopee") return c.order_sn ? `https://seller.shopee.com.br/portal/sale/order/${c.order_sn}` : null;
  if (c.order_sn) return `https://www.mercadolivre.com.br/vendas/${c.order_sn}/detalhe`;
  return null;
}

// ---------------------------------------------------------------------------
// Aba Resultados (29/out/2026) — RPC devolucao_resultados + drill por caso.
// Definições (mesmas da view_devolucao_erros):
//   reembolsado   = o que o cliente recebeu de volta;
//   perda_liquida = o que saiu do NOSSO bolso (descontado − compensado pelo marketplace);
//   cmv_perdido   = custo do produto que NÃO voltou (reembolso sem devolução, extravio, disputa perdida);
//   perda_total   = perda_liquida + cmv_perdido (dinheiro + produto).
// ---------------------------------------------------------------------------

export type JanelaResultados = "mes" | "3m" | "6m" | "12m" | "ano";

export interface ResultadosTotais {
  casos: number; em_aberto: number; com_perda: number; reembolsado: number; descontado: number; compensado: number;
  perda_liquida: number; cmv_perdido: number; perda_total: number; produto_voltou: number; classificados: number; pedidos: number;
  compensado_shopee?: number; casos_compensados?: number; acima_limite?: number; acima_limite_perda?: number;
  armazem_ressarcido?: number; armazem_lancamentos?: number;
}
export interface ResultadosDevolucao {
  periodo: { de: string; ate: string; empresa: string };
  totais: ResultadosTotais;
  por_mes: Array<{ mes: string; casos: number; compensado?: number; perda_liquida: number; cmv_perdido: number; perda_total: number; pedidos: number }>;
  por_grupo: Array<{ grupo: string; casos: number; compensado?: number; perda_liquida: number; cmv_perdido: number; perda_total: number; classificados: number }>;
  por_causa: Array<{ causa: string | null; causa_nome: string | null; grupo: string; casos: number; compensado?: number; perda_liquida: number; cmv_perdido: number; perda_total: number; classificados: number }>;
  por_marketplace: Array<{ marketplace: Marketplace; empresa: Empresa | null; casos: number; reembolsado: number; compensado?: number; perda_liquida: number; cmv_perdido: number; perda_total: number; pedidos: number }>;
  por_classe: Array<{ marketplace: Marketplace; classe: string; casos: number; perda_total: number }>;
  por_pessoa: Array<{ separador: string; casos: number; erros_nossos: number; perda_total: number; pedidos_finalizados: number }>;
  por_sku: Array<{ sku: string; nome_produto: string | null; foto: string | null; casos: number; embalagem: number; separacao: number; perda_total: number }>;
  por_motivo: Array<{ marketplace: Marketplace; motivo: string | null; casos: number; perda_total: number }>;
  por_nf?: Array<{ estado: string; casos: number; reembolsado: number; venda: number }>;
}

/** Um caso da view_devolucao_erros (drill da aba Resultados). */
export interface CasoErro {
  marketplace: Marketplace; empresa: Empresa | null; conta: string; case_id: string; order_sn: string | null;
  data: string; motivo: string | null; classe: string; texto_cliente: string | null;
  valor_reembolsado: number; descontado: number; compensado: number; cmv: number; produto_voltou: boolean; cmv_perdido: number;
  em_aberto: boolean; venda: number | null; mes: string; perda_liquida: number;
  sku: string | null; nome_produto: string | null; separador: string | null;
  causa: string | null; causa_origem: "resposta" | "entrada" | "provavel" | "peso"; grupo: string | null; causa_nome: string | null; entrada_em: string | null;
  peso_kg?: number | null; limite_kg?: number | null; acima_limite?: boolean;
  nf_estado?: string | null; venda_nf?: string | null; devolucao_nf?: string | null; devolucao_em?: string | null;
  nf_motor_estado?: string | null; nf_motor_detalhe?: string | null;
}

const isoDia = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** De/até (dias BRT, calendário local) de cada janela da aba. */
export function periodoJanela(j: JanelaResultados, hoje = new Date()): { de: string; ate: string } {
  const ate = isoDia(hoje);
  const y = hoje.getFullYear(), m = hoje.getMonth();
  if (j === "mes") return { de: isoDia(new Date(y, m, 1)), ate };
  if (j === "ano") return { de: `${y}-01-01`, ate };
  const n = j === "3m" ? 2 : j === "6m" ? 5 : 11;
  return { de: isoDia(new Date(y, m - n, 1)), ate };
}

export async function lerResultados(de: string, ate: string, empresa: Empresa | "ambas"): Promise<ResultadosDevolucao> {
  const { data, error } = await supabaseExternal.rpc("devolucao_resultados" as never, { p_de: de, p_ate: ate, p_empresa: empresa } as never);
  if (error) throw error;
  const r = data as unknown as ResultadosDevolucao;
  const num = (o: Record<string, unknown>) => { for (const k of Object.keys(o)) if (typeof o[k] === "string" && /^-?\d+(\.\d+)?$/.test(o[k] as string)) o[k] = Number(o[k]); return o; };
  num(r.totais as unknown as Record<string, unknown>);
  for (const k of ["por_mes", "por_grupo", "por_causa", "por_marketplace", "por_classe", "por_pessoa", "por_sku", "por_motivo", "por_nf"] as const) {
    ((r[k] ?? []) as unknown as Array<Record<string, unknown>>).forEach(num);
  }
  return r;
}

export async function lerCasosResultado(p: { de: string; ate: string; empresa: Empresa | "ambas"; grupo?: string | null; causa?: string | null; separador?: string | null; sku?: string | null; nf?: string | null; peso?: boolean | null; limite?: number }): Promise<CasoErro[]> {
  const { data, error } = await supabaseExternal.rpc("devolucao_resultados_casos" as never, {
    p_de: p.de, p_ate: p.ate, p_empresa: p.empresa, p_grupo: p.grupo ?? null, p_causa: p.causa ?? null,
    p_separador: p.separador ?? null, p_sku: p.sku ?? null, p_limite: p.limite ?? 200, p_nf: p.nf ?? null, p_peso: p.peso ?? null,
  } as never);
  if (error) throw error;
  return ((data ?? []) as unknown as CasoErro[]).map((c) => ({
    ...c,
    valor_reembolsado: Number(c.valor_reembolsado ?? 0), descontado: Number(c.descontado ?? 0), compensado: Number(c.compensado ?? 0),
    cmv: Number(c.cmv ?? 0), cmv_perdido: Number(c.cmv_perdido ?? 0), perda_liquida: Number(c.perda_liquida ?? 0),
    venda: c.venda == null ? null : Number(c.venda), peso_kg: c.peso_kg == null ? null : Number(c.peso_kg), limite_kg: c.limite_kg == null ? null : Number(c.limite_kg),
  }));
}

/** Monta o CasoFila mínimo para abrir o PainelCaso a partir de um caso da aba Resultados (o painel relê o detalhe pela RPC). */
export function casoFilaDeErro(c: CasoErro): CasoFila {
  return {
    marketplace: c.marketplace, conta: c.conta, empresa: c.empresa, case_id: c.case_id, order_sn: c.order_sn,
    status_mkt: c.classe, motivo: c.motivo, motivo_nome: c.motivo, texto_cliente: c.texto_cliente, solucao: null,
    valor: c.valor_reembolsado || c.venda, fotos_cliente: 0, criado_em: c.data, atualizado_em: null,
    acao_esperada: c.em_aberto ? "acompanhar" : "encerrado", precisa_acao: false, prazo: null, acoes: [], itens: [],
    logistica_reversa: null, rastreio_volta: null, volta_entregue_em: null,
    sku: c.sku, nome_produto: c.nome_produto, foto: null, tiny_numero: null, tiny_pedido_id: null, tiny_situacao: null,
    entrada_em: c.entrada_em, entrada_problemas: null, entrada_causa: c.causa_origem === "entrada" ? c.causa : null,
    separador: c.separador, respondido_em: null, respondido_acao: null, respondido_causa: c.causa_origem === "resposta" ? c.causa : null,
    causa_interna: c.causa_origem === "provavel" ? null : c.causa, causa_provavel: c.causa_origem === "provavel" ? c.causa : null,
    urgencia: null,
  };
}

// ---------------------------------------------------------------------------
// Variação vendida (08/dez/2026, pedido do dono): a devolução traz só o SKU do anúncio (pai);
// a RPC devolucao_variacoes acha no pedido (id ou pack) o SKU da variação e o nome dela no Tiny
// sem o "<nome do pai> - " do começo. Pedido sem variação não aparece.
export interface VariacaoVendida { sku_pai: string | null; sku_filho: string; variacao: string | null; quantidade: number }

export async function lerVariacoes(pedidos: string[]): Promise<Record<string, VariacaoVendida[]>> {
  const ids = [...new Set(pedidos.filter(Boolean))];
  const out: Record<string, VariacaoVendida[]> = {};
  for (let i = 0; i < ids.length; i += 400) {
    const { data, error } = await supabaseExternal.rpc("devolucao_variacoes" as never, { p_pedidos: ids.slice(i, i + 400) } as never);
    if (error) throw error;
    for (const r of (data ?? []) as Array<{ pedido: string; sku_pai: string | null; sku_filho: string; variacao: string | null; quantidade: number }>) {
      (out[r.pedido] ??= []).push({ sku_pai: r.sku_pai, sku_filho: r.sku_filho, variacao: r.variacao, quantidade: Number(r.quantidade ?? 1) });
    }
  }
  return out;
}

/** Texto curto da variação de um item: só as variações daquele SKU de anúncio (ou de todas, sem SKU). */
export function textoVariacao(lista: VariacaoVendida[] | undefined, skuAnuncio?: string | null): { nome: string; skus: string } | null {
  const vs = (lista ?? []).filter((v) => !skuAnuncio || v.sku_pai === skuAnuncio || v.sku_filho === skuAnuncio);
  if (!vs.length) return null;
  const nomes = [...new Set(vs.map((v) => v.variacao ?? v.sku_filho))];
  return { nome: nomes.join(" · "), skus: [...new Set(vs.map((v) => v.sku_filho))].join(", ") };
}
