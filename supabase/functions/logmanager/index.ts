// ============================================================================
// Edge Function: logmanager v4 (28/dez/2026)
// ----------------------------------------------------------------------------
// Entrega no mesmo dia pelo LogManager (transportadora SOS Envios Express), SÓ para os pedidos da loja
// Nuvemshop (decisão do dono). Docs: logmanager.readme.io. Limite deles: 10 chamadas por minuto.
//
//   POST (sem módulo)          aviso de mudança de status mandado pelo LogManager. Ele não assina a chamada:
//                              é só um SINAL (quem for usar o status relê o pedido). Não guarda nome nem
//                              documento de quem recebeu, nem posição.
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
// pedido no Tiny da ACZ (canal "Loja Nuvemshop"), ao vivo; sem nota AUTORIZADA o envio não sai. Esta função nunca
// aprova pedido nem emite nota.
//
// Acesso: usuário logado com o módulo galpao, ou senha de ensaio (agente_segredos "logmanager_ensaio", 24 h).
// Registro: debug_fulfillment (modulo "logmanager-envio", etapa = id do pedido da loja), sem dados pessoais.
// Chave: secret LOGMANAGER_API_KEY. verify_jwt = false (o LogManager não manda login).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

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

async function pedidoDaLoja(id: string) {
  const { data: tk } = await sb.from("oauth_tokens_nuvemshop").select("access_token").eq("store_id", LOJA).maybeSingle();
  if (!tk?.access_token) throw new Error("loja Nuvemshop sem conexão");
  const r = await fetch(`${NS}/${LOJA}/orders/${id}?aggregates=fulfillment_orders`, { headers: { Authorization: `Bearer ${tk.access_token}`, "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  if (r.status === 404) throw new Error("pedido não encontrado na loja Nuvemshop");
  if (!r.ok) throw new Error(`a Nuvemshop respondeu HTTP ${r.status}`);
  return await r.json();
}

/** Nota do pedido no Tiny da ACZ. Só serve autorizada (6 = autorizada, 7 = DANFE emitido). */
async function notaDoTiny(numeroLoja: string): Promise<{ chave: string; numero: string; serie: string } | { falta: string }> {
  const { data: ped, error } = await sb.from("pedidos_tiny").select("*").eq("numero_ecommerce", numeroLoja).ilike("marca_canal", "%nuvemshop%").order("data_pedido", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("não consegui ler o pedido no espelho do Tiny");
  const tinyId = texto((ped as any)?.tiny_pedido_id ?? (ped as any)?.tiny_id ?? (ped as any)?.id_tiny);
  if (!tinyId) return { falta: "o pedido ainda não chegou ao Tiny" };
  const { data: tk } = await sb.from("oauth_tokens_tiny").select("access_token").eq("conta", "ottz").order("atualizado_em", { ascending: false }).limit(1).maybeSingle();
  if (!tk?.access_token) throw new Error("token do Tiny não encontrado");
  const r = await fetch(`https://api.tiny.com.br/public-api/v3/pedidos/${tinyId}`, { headers: { Authorization: `Bearer ${tk.access_token}` }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`o Tiny respondeu HTTP ${r.status}`);
  const p = await r.json();
  if (texto(p?.ecommerce?.numeroPedidoEcommerce) !== numeroLoja) throw new Error("o pedido do Tiny não confere com o da loja");
  const n = `Tiny ${texto(p.numeroPedido)}`;
  if (Number(p.situacao) === 2) return { falta: `o pedido está cancelado no Tiny (${n})` };
  const nf = p.notaFiscal;
  if (!nf?.id) return { falta: `falta a nota fiscal: aprove e fature o pedido no Tiny (${n}, hoje ${Number(p.situacao) === 0 ? "em aberto" : "sem nota"})` };
  if (![6, 7].includes(Number(nf.situacao))) return { falta: `a nota do ${n} ainda não está autorizada` };
  const chave = texto(nf.chaveAcesso).replace(/\D/g, "");
  if (chave.length !== 44) return { falta: `a nota do ${n} está sem a chave de acesso` };
  return { chave, numero: texto(nf.numero), serie: texto(nf.serie) || String(Number(chave.slice(22, 25))) };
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
  return error ? json({ ok: false, erro: "não gravei o aviso" }, 500) : json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const modulo = u.searchParams.get("modulo") || "";
  try {
    if (!modulo) return req.method === "POST" ? await avisoDeStatus(req) : json({ ok: true, servico: "logmanager" });
    const temChave = !!Deno.env.get("LOGMANAGER_API_KEY");
    if (modulo === "status" && !u.searchParams.get("testar")) return json({ ok: true, chave_cadastrada: temChave });

    const q = await quem(req);
    if (!q) return json({ ok: false, erro: "entre no sistema com um usuário do galpão" }, 401);
    if (!temChave) return json({ ok: false, erro: "falta a chave LOGMANAGER_API_KEY no Supabase" }, 503);

    if (modulo === "status") {
      const r = await lm("GET", "/api/integrations/erp/shipment/NS-teste-de-chave");
      return json({ ok: true, chave_cadastrada: true, http: r.http, chave_aceita: ![401, 403].includes(r.http), resposta: curto(r.j ? JSON.stringify(r.j) : r.txt.replace(/<[^>]*>/g, " "), 200) });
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
