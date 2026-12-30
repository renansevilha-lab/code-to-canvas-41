// ============================================================================
// Edge Function: logmanager v6 (29/dez/2026)
// ----------------------------------------------------------------------------
// Entrega no mesmo dia pelo LogManager (transportadora SOS Envios Express), SÓ para os pedidos da loja
// Nuvemshop (decisão do dono). Docs: logmanager.readme.io. Limite deles: 10 chamadas por minuto.
//
//   POST (sem módulo)          aviso de mudança de status mandado pelo LogManager. Ele não assina a chamada:
//                              é só um SINAL (quem for usar o status relê o pedido). Não guarda nome nem
//                              documento de quem recebeu, nem posição.
//                              Depois de gravar, chama o acompanhar daquele pedido.
//   ?modulo=acompanhar         relê na LogManager as entregas abertas e faz o que cabe: grava em loja_entregas, marca enviado e
//                              entregue na Nuvemshop, manda ao cliente os e-mails de coletado e de saiu para entrega (uma vez
//                              cada) e avisa problema ou atraso no Discord. Roda sem login: só executa a regra fixa.
//   POST ?modulo=testar-emails manda os dois e-mails, com dados de exemplo, SÓ para o dono.
//   ?modulo=status[&testar=1]  chave cadastrada? testar=1 (com login) confere se o LogManager aceita a chave.
//   ?modulo=previa&pedido=     monta o envio com os dados AO VIVO da Nuvemshop e NÃO envia.
//   POST ?modulo=enviar&pedido= {confirmar:true[, forcar:true]}  cria a entrega UMA vez. Registro "enviando"
//                              antes da chamada; sem resposta clara = "incerto" e não repete sozinho.
//   ?modulo=consultar&pedido=  situação no LogManager.
//   ?modulo=etiqueta&pedido=   arquivo da etiqueta em base64 (o navegador converte e imprime).
//   POST ?modulo=imprimir&pedido= {printer_id, zpl_b64}  põe a etiqueta na fila da nossa Zebra e grava o mesmo
//                              controle de impressão dos outros canais (loja "Nuvemshop").
//   Em todos, `numero=` (o nº do pedido na loja, que é o que a Separação conhece) serve no lugar de `pedido=`.
//
// v3: o LogManager EXIGE chave, número e série da NF-e (a documentação diz opcional; 422 em 28/12). A nota vem do
// pedido no Tiny da ACZ (canal "Loja Nuvemshop"), ao vivo; sem nota AUTORIZADA o envio não sai.
// v5: ?modulo=aprovar[&dry=1] (cron logmanager-aprovar) aprova no Tiny o pedido pago da loja; ver aprovarPagos().
//
// Acesso: usuário logado com o módulo galpao, ou senha de ensaio (agente_segredos "logmanager_ensaio", 24 h).
// Registro: debug_fulfillment (modulo "logmanager-envio", etapa = id do pedido da loja), sem dados pessoais.
// Chave: secret LOGMANAGER_API_KEY. verify_jwt = false (o LogManager não manda login).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { montarEmail, type TipoEmail } from "./email.ts";
import { avisosDevidos, emailDevido, eventosDaLoja, lerHistorico, resumir, type Evento, type Resumo } from "./entrega.ts";

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const LM = "https://app.logmanager.com.br";
const NS = "https://api.nuvemshop.com.br/2025-03";
const LOJA = 8014425;
const UA = "Gestao Ottz Pet (https://ottz-pet-app.ottzpet.workers.dev)";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-agente-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const curto = (v: unknown, n: number) => (v === null || v === undefined ? null : String(v).slice(0, n));
const texto = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const UFS: Record<string, string> = { "acre": "AC", "alagoas": "AL", "amapa": "AP", "amazonas": "AM", "bahia": "BA", "ceara": "CE", "distrito federal": "DF", "espirito santo": "ES", "goias": "GO", "maranhao": "MA", "mato grosso": "MT", "mato grosso do sul": "MS", "minas gerais": "MG", "para": "PA", "paraiba": "PB", "parana": "PR", "pernambuco": "PE", "piaui": "PI", "rio de janeiro": "RJ", "rio grande do norte": "RN", "rio grande do sul": "RS", "rondonia": "RO", "roraima": "RR", "santa catarina": "SC", "sao paulo": "SP", "sergipe": "SE", "tocantins": "TO" };
const uf = (v: unknown) => { const t = texto(v); return /^[A-Za-z]{2}$/.test(t) ? t.toUpperCase() : UFS[t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()] ?? ""; };

/** "usuario" (login com galpao), "ensaio" (senha temporária) ou null. */
async function quem(req: Request): Promise<{ tipo: "usuario" | "ensaio"; nome: string } | null> {
  const t = req.headers.get("x-agente-token");
  if (t) {
    const { data } = await sb.from("agente_segredos").select("valor, criado_em").eq("nome", "logmanager_ensaio").maybeSingle();
    const novo = data?.criado_em && Date.now() - Date.parse(String(data.criado_em)) < 24 * 3600_000;
    return data?.valor && novo && String(data.valor).length >= 24 && data.valor === t ? { tipo: "ensaio", nome: "ensaio" } : null;
  }
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const u = createClient(URL_SB, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: us } = await u.auth.getUser(auth.slice(7));
  if (!us?.user) return null;
  const { data: ok } = await u.rpc("tem_modulo", { p_modulo: "galpao" });
  return ok === true ? { tipo: "usuario", nome: us.user.email ?? us.user.id } : null;
}

async function lm(metodo: string, caminho: string, corpo?: unknown) {
  const r = await fetch(LM + caminho, {
    method: metodo, signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${Deno.env.get("LOGMANAGER_API_KEY")}`, Accept: "application/json", ...(corpo ? { "Content-Type": "application/json" } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const txt = await r.text();
  let j: any = null; try { j = JSON.parse(txt); } catch { /* não é JSON */ }
  return { http: r.status, j, txt };
}

async function ns(metodo: string, caminho: string, corpo?: unknown) {
  const { data: tk } = await sb.from("oauth_tokens_nuvemshop").select("access_token").eq("store_id", LOJA).maybeSingle();
  if (!tk?.access_token) throw new Error("loja Nuvemshop sem conexão");
  return await fetch(`${NS}/${LOJA}${caminho}`, {
    method: metodo, signal: AbortSignal.timeout(15000), body: corpo ? JSON.stringify(corpo) : undefined,
    headers: { Authorization: `Bearer ${tk.access_token}`, "User-Agent": UA, ...(corpo ? { "Content-Type": "application/json" } : {}) },
  });
}
async function pedidoDaLoja(id: string) {
  const r = await ns("GET", `/orders/${id}?aggregates=fulfillment_orders`);
  if (r.status === 404) throw new Error("pedido não encontrado na loja Nuvemshop");
  if (!r.ok) throw new Error(`a Nuvemshop respondeu HTTP ${r.status}`);
  return await r.json();
}

/** Pedido da loja no Tiny da ACZ, AO VIVO: pelo espelho e, se ele ainda não trouxe (30 em 30 min), pela busca do Tiny. */
async function pedidoNoTiny(numeroLoja: string): Promise<{ id: string; p: any; tk: string } | null> {
  const { data: tok } = await sb.from("oauth_tokens_tiny").select("access_token").eq("conta", "ottz").order("atualizado_em", { ascending: false }).limit(1).maybeSingle();
  const tk = tok?.access_token; if (!tk) throw new Error("token do Tiny não encontrado");
  const ler = async (caminho: string) => {
    const r = await fetch(`https://api.tiny.com.br/public-api/v3${caminho}`, { headers: { Authorization: `Bearer ${tk}`, Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`o Tiny respondeu HTTP ${r.status}`);
    return await r.json();
  };
  const confere = (p: any) => texto(p?.ecommerce?.numeroPedidoEcommerce) === numeroLoja && /nuvemshop/i.test(texto(p?.ecommerce?.nome));
  const { data: esp, error } = await sb.from("pedidos_tiny").select("tiny_pedido_id").eq("numero_ecommerce", numeroLoja).ilike("marca_canal", "%nuvemshop%").order("data_pedido", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("não consegui ler o pedido no espelho do Tiny");
  const ids: string[] = esp?.tiny_pedido_id ? [String(esp.tiny_pedido_id)] : ((await ler(`/pedidos?numeroPedidoEcommerce=${encodeURIComponent(numeroLoja)}&limit=20`))?.itens ?? []).filter((x: any) => !x.ecommerce?.nome || /nuvemshop/i.test(x.ecommerce.nome)).slice(0, 4).map((x: any) => String(x.id));
  for (const id of ids) { const p = await ler(`/pedidos/${id}`); if (confere(p)) return { id, p, tk }; }
  return null;
}

/** Nota do pedido. Só serve autorizada (6 = autorizada, 7 = DANFE emitido). */
async function notaDoTiny(numeroLoja: string): Promise<{ chave: string; numero: string; serie: string } | { falta: string }> {
  const t = await pedidoNoTiny(numeroLoja);
  if (!t) return { falta: "o pedido ainda não chegou ao Tiny" };
  const p = t.p, n = `Tiny ${texto(p.numeroPedido)}`;
  if (Number(p.situacao) === 2) return { falta: `o pedido está cancelado no Tiny (${n})` };
  const nf = p.notaFiscal;
  if (!nf?.id) return { falta: `falta a nota fiscal no Tiny (${n}, ${Number(p.situacao) === 0 ? "ainda em aberto" : "nota ainda não gerada"})` };
  if (![6, 7].includes(Number(nf.situacao))) return { falta: `a nota do ${n} ainda não está autorizada` };
  const chave = texto(nf.chaveAcesso).replace(/\D/g, "");
  if (chave.length !== 44) return { falta: `a nota do ${n} está sem a chave de acesso` };
  return { chave, numero: texto(nf.numero), serie: texto(nf.serie) || String(Number(chave.slice(22, 25))) };
}

/**
 * Aprovação automática (OK do dono em 28/12/2026): pedido PAGO da loja que está "em aberto" no Tiny → situação 3.
 * O Tiny gera a NF sozinho e o pedido entra na separação. Não cria entrega: isso é no clique de imprimir.
 */
async function aprovarPagos(dry: boolean) {
  const { data: cand, error } = await sb.from("nuvemshop_pedidos").select("id, numero").eq("store_id", LOJA).eq("status", "open").eq("payment_status", "paid")
    .gte("pago_em", new Date(Date.now() - 10 * 86400_000).toISOString()).order("pago_em").limit(100);
  if (error) throw new Error("não consegui ler os pedidos da loja");
  const ids = (cand || []).map((c: any) => String(c.id));
  if (!ids.length) return { ok: true, candidatos: 0 };
  const { data: logs, error: eLog } = await sb.from("debug_fulfillment").select("etapa, status_http, resultado").eq("modulo", "nuvemshop-aprovar").in("etapa", ids).order("id", { ascending: false }).limit(1000);
  if (eLog) throw new Error("não consegui ler o registro de aprovações");
  const feitos = new Set((logs || []).filter((l: any) => l.status_http === 200).map((l: any) => l.etapa));
  const saida: any[] = []; const ini = Date.now();
  for (const c of (cand || []).filter((x: any) => !feitos.has(String(x.id)))) {
    if (Date.now() - ini > 25000) break;
    const id = String(c.id), numero = String(c.numero);
    const anotar = async (http: number, resultado: Record<string, unknown>) => {
      saida.push({ numero, ...resultado });
      if (dry) return;
      const ultimo = (logs || []).find((l: any) => l.etapa === id);
      if (http !== 200 && ultimo?.resultado?.motivo === resultado.motivo) return; // mesmo motivo: não repete registro nem aviso
      await sb.from("debug_fulfillment").insert({ modulo: "nuvemshop-aprovar", etapa: id, status_http: http, resultado: { numero, ...resultado } });
      if (http !== 200 && http !== 202) await fetch(`${URL_SB}/functions/v1/discord-notify`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ canal: "pedidos", nivel: "aviso", titulo: `Loja Nuvemshop: pedido ${numero} não foi aprovado`, descricao: String(resultado.motivo) }), signal: AbortSignal.timeout(8000),
      }).catch(() => null);
    };
    try {
      const o = await pedidoDaLoja(id); // ao vivo: o espelho pode estar atrasado
      if (o.status !== "open" || o.payment_status !== "paid") { await anotar(202, { motivo: "na loja não está mais pago e em aberto" }); continue; }
      const t = await pedidoNoTiny(numero);
      if (!t) {
        const pago = Date.parse(o.paid_at || o.created_at) || Date.now();
        await anotar(Date.now() - pago > 2 * 3600_000 ? 404 : 202, { motivo: Date.now() - pago > 2 * 3600_000 ? "pago há mais de 2 horas e ainda não chegou ao Tiny" : "aguardando chegar ao Tiny" });
        continue;
      }
      const tiny = texto(t.p.numeroPedido), sit = Number(t.p.situacao);
      if (sit !== 0) { await anotar(200, { tiny, motivo: `já estava na situação ${sit} no Tiny` }); continue; }
      if (Math.abs(Number(t.p.valorTotalPedido) - Number(o.total)) > 0.05) { await anotar(409, { tiny, motivo: "o valor no Tiny não bate com o da loja: confira e aprove à mão" }); continue; }
      if (dry) { saida.push({ numero, tiny, faria: "aprovar" }); continue; }
      const r = await fetch(`https://api.tiny.com.br/public-api/v3/pedidos/${t.id}/situacao`, { method: "PUT", headers: { Authorization: `Bearer ${t.tk}`, "Content-Type": "application/json" }, body: JSON.stringify({ situacao: 3 }), signal: AbortSignal.timeout(15000) });
      if (!r.ok) { await anotar(r.status === 429 ? 202 : 502, { tiny, motivo: `o Tiny recusou a aprovação (HTTP ${r.status})` }); continue; }
      await sb.from("pedidos_tiny").update({ situacao: "aprovada" }).eq("tiny_pedido_id", Number(t.id));
      await anotar(200, { tiny, aprovado: true });
    } catch (e) { await anotar(202, { motivo: curto((e as Error).message, 200) }); }
  }
  return { ok: true, candidatos: ids.length, pendentes: ids.length - feitos.size, resultado: saida };
}

const pesoDoNome = (nome: string) => {
  const m = [...nome.matchAll(/(\d+(?:[.,]\d+)?)\s*(kg|g)\b/gi)].pop();
  if (!m) return 0;
  const n = Number(m[1].replace(",", ".")); return m[2].toLowerCase() === "kg" ? n : n / 1000;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

async function montar(id: string) {
  const o = await pedidoDaLoja(id);
  const e = o.shipping_address || {};
  const f = (Array.isArray(o.fulfillments) ? o.fulfillments : [])[0] ?? null;
  const opcao = texto(f?.shipping?.option?.name);
  const pend: string[] = []; const avisos: string[] = [];
  const skus = (o.products || []).map((p: any) => texto(p.sku)).filter(Boolean);
  const { data: prods } = await sb.from("produtos").select("sku, nome, peso_bruto").in("sku", skus.length ? skus : ["-"]);
  const { data: med } = await sb.from("ia_produto_extra").select("sku, comprimento_cm, largura_cm, altura_cm").in("sku", skus.length ? skus : ["-"]);
  let pesoTotal = 0;
  const itens = (o.products || []).map((p: any) => {
    const c = (prods || []).find((x: any) => x.sku === texto(p.sku)); const m = (med || []).find((x: any) => x.sku === texto(p.sku));
    // o maior entre o cadastro e o que está escrito no nome: o cadastro já mostrou peso menor que o real
    const peso = Math.max(Number(c?.peso_bruto) || 0, pesoDoNome(texto(c?.nome || p.name)), Number(p.weight) || 0);
    const q = Math.max(1, Math.trunc(Number(p.quantity) || 1));
    if (!(peso > 0)) pend.push(`sem peso: ${texto(p.sku) || texto(p.name)}`);
    pesoTotal += peso * q;
    return { quantidade: q, descricao: texto(p.name).slice(0, 120), dimensoes: { largura: Number(m?.largura_cm) || 30, altura: Number(m?.altura_cm) || 15, comprimento: Number(m?.comprimento_cm) || 40, peso: r2(peso) } };
  });
  pesoTotal = r2(pesoTotal);
  const criado = new Date(o.created_at?.date ? `${o.created_at.date}Z` : o.created_at);
  const dt = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium" }).format(criado);
  const nota = await notaDoTiny(String(o.number));
  if ("falta" in nota) pend.push(nota.falta);
  const corpo = {
    ...("falta" in nota ? {} : { chaveNFE: nota.chave, numeroNFE: nota.numero, serieNFE: nota.serie }),
    idVenda: `NS-${o.number}`, idEnvio: `NS-${o.id}`, codigointerno: String(o.number), dtCriacao: dt,
    vlFrete: Number(f?.shipping?.consumer_cost?.value) || 0, vlPago: Number(o.total) || 0,
    nomeComprador: texto(e.name || o.contact_name), enderecoEntrega: texto(e.address), enderecoEntregaNumero: texto(e.number) || "S/N",
    enderecoEntregaComplemento: texto(e.floor), bairroEntrega: texto(e.locality), cidadeEntrega: texto(e.city), estadoEntrega: uf(e.province),
    cepEntrega: texto(e.zipcode).replace(/\D/g, ""), telefoneComprador: texto(e.phone || o.contact_phone).replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, ""),
    comentarios: `Peso total ${String(pesoTotal).replace(".", ",")} kg${texto(o.note) ? ` · ${texto(o.note).slice(0, 180)}` : ""}`, itens,
  };
  if (o.status !== "open") pend.push(`pedido com situação "${o.status}" na loja`);
  if (o.payment_status !== "paid") pend.push(`pagamento "${o.payment_status}"`);
  for (const [k, n] of [["nomeComprador", "nome"], ["enderecoEntrega", "rua"], ["cidadeEntrega", "cidade"], ["estadoEntrega", "UF"], ["cepEntrega", "CEP"]] as const) if (!corpo[k]) pend.push(`falta ${n} no endereço`);
  if (corpo.cepEntrega && corpo.cepEntrega.length !== 8) pend.push("CEP inválido");
  if (!itens.length) pend.push("pedido sem itens");
  if (!/mesmo dia|same ?day|flex|sos/i.test(opcao)) pend.push(`o cliente não escolheu a entrega no mesmo dia (envio: ${opcao || "não informado"})`);
  if (f && !["UNPACKED", "PACKED"].includes(texto(f.status))) pend.push(`envio já está "${f.status}" na loja`);
  if (texto(e.number) === "") avisos.push("endereço sem número");
  return { corpo, pend, avisos, opcao, numero: o.number, pesoTotal };
}

const MOD = "logmanager-envio";
async function registro(id: string) {
  const { data, error } = await sb.from("debug_fulfillment").select("id, status_http, resultado, criado_em").eq("modulo", MOD).eq("etapa", id).order("id", { ascending: false }).limit(20);
  if (error) throw new Error("não consegui ler o registro de envios; nada foi enviado");
  const vivo = (data || []).find((x: any) => ["enviado", "enviando", "incerto"].includes(x.resultado?.estado));
  return vivo ?? null;
}
const mascara = (c: any) => ({ ...c, nomeComprador: c.nomeComprador ? c.nomeComprador.split(" ")[0] + " …" : "", enderecoEntrega: c.enderecoEntrega ? "(preenchido)" : "", enderecoEntregaNumero: c.enderecoEntregaNumero ? "(preenchido)" : "", enderecoEntregaComplemento: c.enderecoEntregaComplemento ? "(preenchido)" : "", telefoneComprador: c.telefoneComprador ? `(${c.telefoneComprador.length} dígitos)` : "", cepEntrega: c.cepEntrega ? c.cepEntrega.slice(0, 5) + "-…" : "" });

// ---------------------------------------------------------------- acompanhamento da entrega
const DONO = "b44568dc-4af6-4ec9-9393-e8f0c28d636d"; // login do dono: recebe as respostas dos clientes
const REMETENTE = "Bumi Pet Care <oi@envios.bumipet.com.br>";
async function emailDoDono(): Promise<string> {
  const { data, error } = await sb.auth.admin.getUserById(DONO);
  if (error || !data.user?.email) throw new Error("não achei o e-mail do dono da conta");
  return data.user.email;
}
async function resend(corpo: Record<string, unknown>, chave: string): Promise<{ ok: boolean; id?: string; definitivo?: boolean; erro?: string }> {
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(15000), body: JSON.stringify({ from: REMETENTE, reply_to: await emailDoDono(), ...corpo }),
      headers: { Authorization: `Bearer ${(Deno.env.get("RESEND_API_KEY") ?? "").trim()}`, "Content-Type": "application/json", "Idempotency-Key": chave },
    });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, id: j.id };
    return { ok: false, definitivo: r.status >= 400 && r.status < 500 && ![409, 429].includes(r.status), erro: `Resend ${r.status} ${texto(j?.name)}` };
  } catch (e) { return { ok: false, erro: curto((e as Error).message, 120)! }; }
}
const primeiroNome = (v: unknown) => { const n = texto(v).split(/\s+/)[0] ?? ""; return /^[\p{L}'-]{2,20}$/u.test(n) ? n[0].toUpperCase() + n.slice(1).toLowerCase() : ""; };
function dadosDoEmail(o: any, rastreio: string) {
  const e = o.shipping_address || {};
  return {
    numero: String(o.number), nome: primeiroNome(e.name || o.contact_name), rastreio,
    endereco: [[texto(e.address), texto(e.number), texto(e.floor)].filter(Boolean).join(", "), [texto(e.locality), [texto(e.city), uf(e.province)].filter(Boolean).join("/")].filter(Boolean).join(" · ")].filter(Boolean),
  };
}

/** Um e-mail de cada tipo por pedido: a linha é reservada no banco ANTES do envio, e a chave de idempotência cobre a repetição. */
async function mandarEmail(pedido: number, tipo: TipoEmail, o: any, rastreio: string): Promise<string> {
  const para = texto(o.contact_email || o.customer?.email).toLowerCase();
  const { data: ja, error } = await sb.from("loja_entrega_emails").select("tipo, estado, tentativas, em").eq("pedido_id", pedido);
  if (error) throw new Error("não consegui ler os e-mails do pedido");
  if (tipo === "coletado" && ja?.some((x: any) => x.tipo === "em_rota")) return "fora de ordem";
  const ant = ja?.find((x: any) => x.tipo === tipo);
  if (ant) {
    const repetir = ant.tentativas < 4 && ((ant.estado === "erro" && Date.now() - Date.parse(ant.em) > 240_000) || (ant.estado === "enviando" && Date.now() - Date.parse(ant.em) > 180_000));
    if (!repetir) return ant.estado;
    const { data: meu } = await sb.from("loja_entrega_emails").update({ estado: "enviando", tentativas: ant.tentativas + 1, em: new Date().toISOString() }).eq("pedido_id", pedido).eq("tipo", tipo).eq("tentativas", ant.tentativas).select("tipo");
    if (!meu?.length) return "outra rodada";
  } else {
    const valido = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(para);
    const { error: e2 } = await sb.from("loja_entrega_emails").insert({ pedido_id: pedido, tipo, estado: valido ? "enviando" : "pulado", erro: valido ? null : "pedido sem e-mail" });
    if (e2 || !valido) return e2 ? "outra rodada" : "sem e-mail";
  }
  const m = montarEmail(tipo, dadosDoEmail(o, rastreio));
  const r = await resend({ to: para, subject: m.assunto, html: m.html, text: m.texto }, `entrega-${pedido}-${tipo}`);
  await sb.from("loja_entrega_emails").update({ estado: r.ok ? "enviado" : r.definitivo ? "pulado" : "erro", resend_id: r.id ?? null, erro: r.erro ?? null, em: new Date().toISOString() }).eq("pedido_id", pedido).eq("tipo", tipo);
  return r.ok ? "enviado" : r.erro ?? "erro";
}

/** Marca enviado e entregue na Nuvemshop. O aviso da própria loja fica desligado: quem escreve ao cliente são os nossos e-mails. */
async function atualizarLoja(linha: any, r: Resumo, h: Evento[], o: any, espera: number) {
  const muda: Record<string, unknown> = { loja_tentado_em: new Date().toISOString() };
  const f = (Array.isArray(o.fulfillments) ? o.fulfillments : [])[0];
  if (!f?.id || o.status === "cancelled" || !r.coletado_em) return {};
  const base = `/orders/${linha.pedido_id}/fulfillment-orders/${encodeURIComponent(String(f.id))}`;
  const feitos: string[] = [...(linha.loja_eventos || [])];
  let st = texto(f.status).toUpperCase();
  const falhou = async (x: Response) => {
    const t = (await x.text()).replace(/<[^>]*>/g, " ").slice(0, 160);
    return [401, 403].includes(x.status) ? `o app não tem permissão para marcar o envio na Nuvemshop (${t.trim()})` : `a Nuvemshop respondeu HTTP ${x.status}: ${t}`;
  };
  if (["UNPACKED", "IN_PREPARATION", "PACKED"].includes(st)) {
    const x = await ns("PATCH", base, { status: "DISPATCHED", tracking_info: { code: linha.ref, url: linha.rastreio, notify_customer: false } });
    if (!x.ok) return { ...muda, loja_erro: await falhou(x) };
    st = "DISPATCHED"; muda.loja_em = new Date().toISOString();
  }
  // a loja recusa evento sem local (422); vai só a cidade, sem o endereço do cliente
  const local = [texto(o.shipping_address?.city), uf(o.shipping_address?.province)].filter(Boolean).join(" - ") || "Brasil";
  for (const ev of eventosDaLoja(h, espera)) {
    if (feitos.includes(ev.chave) || st !== "DISPATCHED") continue;
    const x = await ns("POST", `${base}/tracking-events`, { status: ev.status, description: ev.texto, address: local, happened_at: ev.em });
    if (!x.ok) return { ...muda, loja_status: st, loja_eventos: feitos, loja_erro: await falhou(x) };
    feitos.push(ev.chave); muda.loja_em = new Date().toISOString();
    if (ev.status === "delivered") st = "DELIVERED";
  }
  return { ...muda, loja_status: st, loja_eventos: feitos, loja_erro: null };
}

async function acompanhar(soRef?: string) {
  const { data: cfg, error: eCfg } = await sb.from("loja_entrega_config").select("emails_desde, atualizar_loja, espera_rota_min").eq("id", 1).single();
  if (eCfg) throw new Error("não consegui ler a configuração das entregas");
  // entregas criadas que ainda não estão na tabela
  const { data: env, error: eEnv } = await sb.from("debug_fulfillment").select("etapa, resultado").eq("modulo", MOD).eq("resultado->>estado", "enviado").gte("criado_em", new Date(Date.now() - 30 * 86400_000).toISOString()).limit(1000);
  if (eEnv) throw new Error("não consegui ler os envios");
  if (env?.length) {
    const { error } = await sb.from("loja_entregas").upsert(env.map((x: any) => ({ pedido_id: Number(x.etapa), numero: Number(x.resultado.numero), ref: x.resultado.ref, rastreio: x.resultado.rastreio })), { onConflict: "pedido_id", ignoreDuplicates: true });
    if (error) throw new Error("não consegui registrar as entregas");
  }
  let q = sb.from("loja_entregas").select("*");
  if (soRef) q = q.eq("ref", soRef);
  else q = q.or(`encerrado_em.is.null,and(loja_erro.not.is.null,loja_tentado_em.lt."${new Date(Date.now() - 3600_000).toISOString()}")`).gte("criado_em", new Date(Date.now() - 45 * 86400_000).toISOString());
  const { data: linhas, error } = await q.order("lido_em", { ascending: true, nullsFirst: true }).limit(4); // limite deles: 10 chamadas por minuto
  if (error) throw new Error("não consegui ler as entregas abertas");
  const saida: any[] = [];
  for (const l of linhas || []) {
    const agora = new Date().toISOString();
    try {
      const x = await lm("GET", `/api/integrations/erp/shipment/${encodeURIComponent(l.ref)}`);
      if (x.http !== 200) { await sb.from("loja_entregas").update({ lido_em: agora, erro: `a LogManager respondeu HTTP ${x.http}` }).eq("pedido_id", l.pedido_id); saida.push({ http: x.http }); continue; }
      const h = lerHistorico(x.j?.status), r = resumir(h);
      const o = await pedidoDaLoja(String(l.pedido_id));
      const { data: np } = await sb.from("nuvemshop_pedidos").select("pago_em, entrega_max:raw->envio->>entrega_max").eq("id", l.pedido_id).maybeSingle();
      const { data: prazo } = np?.pago_em ? await sb.rpc("loja_prazo_entrega", { p_pago: np.pago_em, p_max: (np as any).entrega_max ?? null }) : { data: null };
      const muda: Record<string, unknown> = {
        status: r.status, status_em: r.status_em, coletado_em: r.coletado_em, em_rota_em: r.em_rota_em, entregue_em: r.entregue_em, historico: h,
        previsao: /^\d{4}-\d{2}-\d{2}/.test(texto(x.j?.order?.date_estimated_delivery)) ? texto(x.j.order.date_estimated_delivery).slice(0, 10) : null,
        prazo: prazo ?? null, encerrado_em: r.encerrado ? l.encerrado_em ?? agora : null, lido_em: agora, erro: null,
      };
      if (cfg.atualizar_loja) {
        try { Object.assign(muda, await atualizarLoja(l, r, h, o, cfg.espera_rota_min)); }
        catch (e) { Object.assign(muda, { loja_tentado_em: agora, loja_erro: curto((e as Error).message, 200) }); }
      }
      const { error: eU } = await sb.from("loja_entregas").update(muda).eq("pedido_id", l.pedido_id);
      if (eU) throw new Error("não consegui gravar a entrega");
      const tipo = o.status === "cancelled" ? null : emailDevido(r, cfg.emails_desde, cfg.espera_rota_min);
      const email = tipo ? `${tipo}: ${await mandarEmail(l.pedido_id, tipo, o, l.rastreio ?? "")}` : null;
      for (const a of o.status === "cancelled" ? [] : avisosDevidos(r, prazo ?? null, l.avisos || [])) {
        // reserva o aviso antes de mandar: duas rodadas juntas não repetem
        const { data: meu } = await sb.from("loja_entregas").update({ avisos: [...(l.avisos || []), a.chave] }).eq("pedido_id", l.pedido_id).not("avisos", "cs", `{"${a.chave}"}`).select("pedido_id");
        if (!meu?.length) continue;
        l.avisos = [...(l.avisos || []), a.chave];
        await fetch(`${URL_SB}/functions/v1/discord-notify`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` }, signal: AbortSignal.timeout(8000),
          body: JSON.stringify({ canal: "pedidos", nivel: a.nivel, titulo: `Entrega da loja: pedido ${l.numero}`, descricao: `${a.texto}\nRastreio: ${l.rastreio}` }),
        }).catch(() => null);
      }
      saida.push({ status: r.status, loja: (muda.loja_status as string) ?? null, loja_erro: muda.loja_erro ?? null, email });
    } catch (e) { await sb.from("loja_entregas").update({ lido_em: agora, erro: curto((e as Error).message, 200) }).eq("pedido_id", l.pedido_id); saida.push({ erro: curto((e as Error).message, 200) }); }
  }
  return { ok: true, lidas: saida.length, resultado: saida };
}

async function avisoDeStatus(req: Request) {
  const txt = await req.text();
  if (txt.length > 6000) return json({ ok: false, erro: "corpo grande demais" }, 413);
  let b: any = null;
  try { b = JSON.parse(txt); } catch { return json({ ok: true, ignorado: "sem JSON" }); }
  const pedido = curto(b?.orderId, 60), status = curto(b?.status, 40);
  if (!pedido || !status || b?.carrierId !== "LOGMANAGER" || !/^[\w.\-]+$/.test(pedido)) return json({ ok: true, ignorado: "sem pedido" });
  const { error } = await sb.from("debug_fulfillment").insert({
    modulo: "logmanager-status", etapa: pedido, status_http: 200,
    resultado: { status, processado_em: curto(b.processedAt, 25), tem_comprovante: !!b.url_comprovante },
  });
  if (error) return json({ ok: false, erro: "não gravei o aviso" }, 500);
  // o aviso não é assinado: a situação de verdade é relida na LogManager, e só se o pedido for nosso
  const tarefa = acompanhar(pedido).catch((e) => console.error("acompanhar", e));
  (globalThis as any).EdgeRuntime?.waitUntil?.(tarefa);
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const modulo = u.searchParams.get("modulo") || "";
  try {
    if (!modulo) return req.method === "POST" ? await avisoDeStatus(req) : json({ ok: true, servico: "logmanager" });
    const temChave = !!Deno.env.get("LOGMANAGER_API_KEY");
    if (modulo === "status" && !u.searchParams.get("testar")) return json({ ok: true, chave_cadastrada: temChave });

    // só executa a regra fixa (e nunca repete pedido já aprovado): roda sem login, devolvendo só contagem e motivo
    if (modulo === "aprovar") {
      const r: any = await aprovarPagos(u.searchParams.get("dry") === "1");
      return json({ ...r, resultado: (r.resultado || []).map((x: any) => x.aprovado ? "aprovado" : x.faria ? "aprovaria" : x.motivo) });
    }

    if (modulo === "acompanhar") return temChave ? json(await acompanhar()) : json({ ok: false, erro: "falta a chave" }, 503);

    const q = await quem(req);
    if (!q) return json({ ok: false, erro: "entre no sistema com um usuário do galpão" }, 401);
    if (!temChave) return json({ ok: false, erro: "falta a chave LOGMANAGER_API_KEY no Supabase" }, 503);

    if (modulo === "status") {
      const r = await lm("GET", "/api/integrations/erp/shipment/NS-teste-de-chave");
      return json({ ok: true, chave_cadastrada: true, http: r.http, chave_aceita: ![401, 403].includes(r.http), resposta: curto(r.j ? JSON.stringify(r.j) : r.txt.replace(/<[^>]*>/g, " "), 200) });
    }

    if (modulo === "testar-emails") {
      const para = await emailDoDono(), res: any[] = [];
      for (const tipo of ["coletado", "em_rota"] as const) {
        const m = montarEmail(tipo, { numero: "1042", nome: "Renan", rastreio: "https://www.bumipet.com.br/", endereco: ["Rua de Exemplo, 100, Apto 12", "Centro · São Paulo/SP"] });
        res.push(await resend({ to: para, subject: `[TESTE] ${m.assunto}`, html: m.html, text: m.texto }, `teste-${tipo}-${crypto.randomUUID()}`));
      }
      return json({ ok: res.every((x) => x.ok), resultado: res.map((x) => x.ok ? "enviado" : x.erro) });
    }

    let id = texto(u.searchParams.get("pedido"));
    const num = texto(u.searchParams.get("numero"));
    if (!id && /^\d{1,9}$/.test(num)) {
      const { data: np } = await sb.from("nuvemshop_pedidos").select("id").eq("store_id", LOJA).eq("numero", Number(num)).maybeSingle();
      if (!np) return json({ ok: false, erro: `pedido nº ${num} não encontrado na loja Nuvemshop` }, 404);
      id = String(np.id);
    }
    if (!/^\d{5,15}$/.test(id)) return json({ ok: false, erro: "informe o pedido da loja" }, 400);
    const reg: any = await registro(id);

    if (modulo === "previa") {
      const m = await montar(id);
      return json({ ok: true, enviado: reg?.resultado ?? null, pendencias: m.pend, avisos: m.avisos, envio: m.opcao, peso_total: m.pesoTotal, corpo: q.tipo === "ensaio" ? mascara(m.corpo) : m.corpo });
    }

    if (modulo === "enviar") {
      const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      if (b.confirmar !== true) return json({ ok: false, erro: "faltou a confirmação" }, 400);
      if (reg) return json({ ok: false, erro: reg.resultado.estado === "enviado" ? "este pedido já foi enviado ao LogManager" : "há um envio deste pedido sem resposta clara: confira no painel do LogManager antes de tentar de novo", registro: reg.resultado }, 409);
      const m = await montar(id);
      const trava = b.forcar === true ? m.pend.filter((x) => !x.startsWith("o cliente não escolheu")) : m.pend;
      if (trava.length) return json({ ok: false, erro: trava.join("; "), pendencias: m.pend }, 422);
      const base = { numero: m.numero, id_envio: m.corpo.idEnvio, peso: m.pesoTotal, por: q.nome };
      const { data: lin, error } = await sb.from("debug_fulfillment").insert({ modulo: MOD, etapa: id, status_http: 102, resultado: { ...base, estado: "enviando" } }).select("id").single();
      if (error || !lin) return json({ ok: false, erro: "não consegui registrar o envio; nada foi enviado" }, 500);
      const fechar = (status_http: number, x: Record<string, unknown>) => sb.from("debug_fulfillment").update({ status_http, resultado: { ...base, ...x } }).eq("id", lin.id);
      let r; try { r = await lm("POST", "/api/integrations/erp/callback", m.corpo); }
      catch (e) { await fechar(0, { estado: "incerto", erro: curto((e as Error).message, 200) }); return json({ ok: false, erro: "o LogManager não respondeu: confira no painel dele antes de tentar de novo" }, 502); }
      if (r.http >= 200 && r.http < 300 && r.j?.success === true && r.j?.ref_logmanager_id) {
        const x = { estado: "enviado", ref: curto(r.j.ref_logmanager_id, 80), rastreio: curto(r.j.tracking_url, 300), etiqueta: curto(r.j.label_url, 300) };
        await fechar(r.http, x);
        return json({ ok: true, ...x });
      }
      const recusado = r.http >= 400 && r.http < 500;
      const msg = curto(r.j?.errors ? JSON.stringify(r.j.errors) : r.j?.message ?? r.txt.replace(/<[^>]*>/g, " "), 400);
      await fechar(r.http, { estado: recusado ? "recusado" : "incerto", erro: msg });
      return json({ ok: false, erro: recusado ? `o LogManager recusou: ${msg}` : `resposta inesperada do LogManager (HTTP ${r.http}): confira no painel dele`, http: r.http }, 502);
    }

    const ref = reg?.resultado?.ref ?? `NS-${id}`;
    if (modulo === "consultar") {
      const r = await lm("GET", `/api/integrations/erp/shipment/${encodeURIComponent(ref)}`);
      const o = r.j?.order ?? {};
      return json({ ok: r.http === 200, http: r.http, status: o.status ?? null, substatus: o.substatus ?? null, previsao: o.date_estimated_delivery ?? null, entregue_em: o.date_delivered ?? null, rastreio: o.tracking_url ?? null, historico: (r.j?.status ?? []).slice(0, 20).map((s: any) => ({ em: s.date, status: s.translated_status ?? s.status })) });
    }

    if (modulo === "etiqueta") {
      const alvo = texto(reg?.resultado?.etiqueta);
      if (!alvo) return json({ ok: false, erro: "este pedido ainda não foi enviado ao LogManager" }, 404);
      if (new URL(alvo).hostname !== "app.logmanager.com.br") return json({ ok: false, erro: "endereço da etiqueta inesperado" }, 502);
      const r = await fetch(alvo, { headers: { Authorization: `Bearer ${Deno.env.get("LOGMANAGER_API_KEY")}` }, signal: AbortSignal.timeout(20000) });
      const by = new Uint8Array(await r.arrayBuffer());
      let s = ""; for (let i = 0; i < by.length; i += 0x8000) s += String.fromCharCode(...by.subarray(i, i + 0x8000));
      return json({ ok: r.ok, http: r.status, tipo: r.headers.get("content-type"), bytes: by.length, b64: btoa(s) });
    }
    if (modulo === "imprimir") {
      if (req.method !== "POST") return json({ ok: false, erro: "use POST" }, 405);
      const b = await req.json().catch(() => ({}));
      const impressora = Number(b.printer_id || 0), zpl = texto(b.zpl_b64);
      if (reg?.resultado?.estado !== "enviado") return json({ ok: false, erro: "este pedido ainda não foi enviado ao LogManager" }, 409);
      if (!impressora) return json({ ok: false, erro: "escolha a impressora" }, 400);
      let ehZpl = false; try { ehZpl = !!zpl && zpl.length <= 3_000_000 && atob(zpl.slice(0, 400)).includes("^XA"); } catch { /* não é base64 */ }
      if (!ehZpl) return json({ ok: false, erro: "a etiqueta não foi convertida para a Zebra" }, 400);
      const numero = String(reg.resultado.numero);
      const { data: sep, error: eSep } = await sb.from("separacao_tiny").select("separacao_id, tag_lote").eq("numero_ecommerce", numero).ilike("marca_canal", "%nuvemshop%").order("separacao_id", { ascending: false }).limit(1).maybeSingle();
      if (eSep) return json({ ok: false, erro: "não consegui ler a separação; nada foi impresso" }, 500);
      const { data: jobId, error: eJob } = await sb.rpc("print_enfileirar_se_proprio", { p_printnode_id: impressora, p_b64: zpl, p_titulo: `Nuvemshop ${numero}`, p_origem: "logmanager" });
      if (eJob || !jobId) return json({ ok: false, erro: eJob?.message ?? "a impressora escolhida não está na fila do sistema" }, 409);
      const agora = new Date().toISOString();
      const { error: eImp } = await sb.from("impressao_etiquetas").insert({ order_sn: numero, separacao_id: sep?.separacao_id ?? null, tag_lote: sep?.tag_lote ?? null, loja: "Nuvemshop", printnode_job_id: null, print_job_id: jobId, estado: "sent", enviado_em: agora, atualizado_em: agora });
      return json({ ok: true, print_job_id: jobId, controle: !eImp });
    }
    return json({ ok: false, erro: "módulo desconhecido" }, 400);
  } catch (e) {
    return json({ ok: false, erro: (e as Error).message }, 500);
  }
});
