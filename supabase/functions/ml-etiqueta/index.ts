// ============================================================================
// Edge Function: ml-etiqueta v17 — etiqueta de envio do Mercado Livre
// ----------------------------------------------------------------------------
// v17 (17/dez/2026) — VARRER-NF olha os pedidos que o ML AINDA espera: lia os
//   30 pedidos MAIS ANTIGOS "faturada/pronto_envio" de 7 dias no espelho do
//   Tiny; os que ja tinham saido (o Tiny os deixa em "faturada") ocupavam as 30
//   vagas e pedido novo com a NF parada nunca era visto (17/dez: 3 pedidos na
//   agencia com NF autorizada desde 16/12 e o ML esperando a nota). Agora:
//   janela de 10 dias, mais novos primeiro, fora quem ja foi embalado na
//   separacao (situacao 3/9 = ja teve etiqueta, logo o ML ja tinha a NF), quem
//   e do Full, cancelado ou de outra conta (a NF vem do Tiny da Ottz); pedido
//   sem espelho do ML vai no fim. Mesma trava de conta do enviar-nf.
//   `&dry=1` lista os candidatos sem chamar ML nem Tiny.
// v16 (30/set) — IMPRESSAO PROPRIA: no `imprimir` em ZPL, antes do PrintNode
//   pergunta ao banco (rpc print_enfileirar_se_proprio) se a impressora (id do
//   PrintNode) e nossa e o agente esta vivo. Se sim, o ZPL vai para print_jobs
//   e impressao_etiquetas grava print_job_id (confirmacao/preso pelo banco).
//   Senao, PrintNode como sempre (reserva temporaria). PDF segue no PrintNode.
// v15 (31/ago) — MULTI-CONTA: o token do ML e escolhido pela conta DONA do
//   pedido (pedidos.shop_id == user_id da conta; fallback: tenta as outras
//   contas quando a primeira devolve 403). Com a conta SVL conectada, os
//   pedidos dela passam a imprimir pelo app. O lado Tiny do enviar-nf segue
//   conta='ottz' — NF de pedido ML da SVL mora no Tiny SVL (fase futura).
// v14 — modulo `varrer-nf` (cron jobid 96 a cada 10 min) + ml_nf_estado.
// v13 — bloqueio v2 cod 6 vira mensagem propria (esperar, nao insistir).
// v12 — extrai o nfeProc do envelope <retorno><xml_nfe> do Tiny.
// v11 — endpoint certo p/ xd_drop_off: POST /shipments/{sid}/invoice_data
//   ?siteId=MLB (application/xml).
// v8-v10 — modulo enviar-nf + nf-debug. v7 — invoice_pending como estado.
//
//   ?modulo=diag | ensaio | imprimir | enviar-nf | varrer-nf | nf-debug
// ============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { unzipSync } from "https://esm.sh/fflate@0.8.2";

const ML_API = "https://api.mercadolibre.com";
const TINY_V3 = "https://api.tiny.com.br/public-api/v3";
const TINY_V2 = "https://api.tiny.com.br/api2";
const URL_SB = Deno.env.get("SUPABASE_URL") || "";
const KEY_SB = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const TINY_V2_TOKEN = (Deno.env.get("TINY_V2_TOKEN") || "").trim();
const OTTZ_USER_ID = 1107117809;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const CANDIDATOS = ["PRINTNODE_API_KEY", "PRINTNODE_KEY", "PRINTNODE_TOKEN", "PRINTNODE"];

function chavePrintNode(): { nome: string; valor: string } | null {
  for (const n of CANDIDATOS) {
    const v = Deno.env.get(n);
    if (v) return { nome: n, valor: v };
  }
  return null;
}

function json(b: unknown, s = 200) {
  return new Response(JSON.stringify(b), {
    status: s,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

type ContaML = { user_id: number; access_token: string; expires_at: string };

async function pegarContasML(sb: ReturnType<typeof createClient>): Promise<ContaML[]> {
  const { data } = await sb.from("oauth_tokens_ml")
    .select("access_token, expires_at, user_id").order("user_id", { ascending: true });
  const validas = ((data ?? []) as ContaML[]).filter((t) => new Date(t.expires_at) > new Date());
  if (validas.length === 0) throw new Error("nenhum token ML valido — rode ml-refresh-token");
  return validas;
}

async function tokenTiny(sb: ReturnType<typeof createClient>): Promise<string> {
  const { data } = await sb.from("oauth_tokens_tiny")
    .select("access_token").eq("conta", "ottz").limit(1).single();
  if (!data) throw new Error("token Tiny (ottz) nao encontrado");
  return data.access_token as string;
}

async function tinyV3Get(tk: string, path: string): Promise<any> {
  const r = await fetch(`${TINY_V3}${path}`, {
    headers: { Authorization: `Bearer ${tk}`, Accept: "application/json" },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Tiny ${r.status} em ${path}`);
  return await r.json().catch(() => ({}));
}

const ERRO_V2_BLOQUEADA = "API v2 do Tiny BLOQUEADA por excesso de acessos (cod 6) — NAO tente de novo agora: cada tentativa reinicia o bloqueio. Aguarde ~10-30 min e tente UMA vez.";

// Extrai o nfeProc do envelope <retorno><xml_nfe>...</xml_nfe></retorno>.
async function tinyV2XmlNota(idNota: string): Promise<string> {
  const body = new URLSearchParams({ token: TINY_V2_TOKEN, formato: "json", id: idNota });
  const r = await fetch(`${TINY_V2}/nota.fiscal.obter.xml.php`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString(),
  });
  const txt = await r.text();
  if (/codigo_erro>\s*6</.test(txt) || /API Bloqueada/i.test(txt)) {
    throw new Error(ERRO_V2_BLOQUEADA);
  }
  const m = txt.match(/<xml_nfe>([\s\S]*?)<\/xml_nfe>/);
  if (m && m[1].includes("<NFe")) return m[1].trim();
  try {
    const j = JSON.parse(txt);
    return String(j?.retorno?.xml_nfe ?? j?.retorno?.xml ?? "");
  } catch { return txt; }
}

async function notificarDiscord(payload: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${URL_SB}/functions/v1/discord-notify`, {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY_SB}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch { /* aviso nunca derruba a rodada */ }
}

type Resolvido = {
  sid: string;
  status: string | null;
  substatus: string | null;
  order_id: string;
  via: "order" | "pack_espelho" | "pack_api";
  pack_id: string | null;
};

const ERRO_OUTRA_CONTA = "pedido de outra conta do Mercado Livre";

async function acharShipment(
  numero: string,
  tk: string,
  sb: ReturnType<typeof createClient>,
): Promise<Resolvido> {
  let orderId = numero;
  let via: Resolvido["via"] = "order";
  let shipmentDoPack: string | null = null;
  let packId: string | null = null;

  let r = await fetch(`${ML_API}/orders/${orderId}`, {
    headers: { Authorization: `Bearer ${tk}` },
  });

  if (r.status === 404) {
    packId = numero;
    const { data: esp } = await sb.from("pedidos")
      .select("id").eq("pack_id", numero).eq("marketplace", "mercadolivre")
      .limit(1).maybeSingle();

    if (esp?.id) {
      orderId = String(esp.id);
      via = "pack_espelho";
      r = await fetch(`${ML_API}/orders/${orderId}`, {
        headers: { Authorization: `Bearer ${tk}` },
      });
    } else {
      const rp = await fetch(`${ML_API}/packs/${numero}`, {
        headers: { Authorization: `Bearer ${tk}` },
      });
      if (!rp.ok) {
        throw new Error(`${numero} nao e order nem pack (orders 404, packs ${rp.status})`);
      }
      const pk = await rp.json();
      const sidPack = pk?.shipment?.id ?? pk?.shipment_id ?? null;
      const primeiro = Array.isArray(pk?.orders) && pk.orders.length ? pk.orders[0]?.id : null;
      if (sidPack) {
        shipmentDoPack = String(sidPack);
      } else if (primeiro) {
        orderId = String(primeiro);
        r = await fetch(`${ML_API}/orders/${orderId}`, {
          headers: { Authorization: `Bearer ${tk}` },
        });
      } else {
        throw new Error(`pack ${numero} sem shipment nem orders`);
      }
      via = "pack_api";
    }
  }

  let sid = shipmentDoPack;
  if (!sid) {
    if (r.status === 403) {
      throw new Error(ERRO_OUTRA_CONTA);
    }
    if (!r.ok) throw new Error(`/orders/${orderId} -> HTTP ${r.status}`);
    const o = await r.json();
    if (!packId && o?.pack_id) packId = String(o.pack_id);
    const x = o?.shipping?.id;
    if (!x) throw new Error("pedido sem shipping");
    sid = String(x);
  }

  const rs = await fetch(`${ML_API}/shipments/${sid}`, {
    headers: { Authorization: `Bearer ${tk}` },
  });
  const s = rs.ok ? await rs.json() : {};
  return { sid, status: s?.status ?? null, substatus: s?.substatus ?? null, order_id: orderId, via, pack_id: packId };
}

// v15: tenta primeiro a conta dona do pedido (espelho), depois as demais.
async function resolverComContas(
  numero: string,
  contas: ContaML[],
  sb: ReturnType<typeof createClient>,
): Promise<{ info: Resolvido; conta: ContaML }> {
  let ordem = contas;
  const { data: esp } = await sb.from("pedidos")
    .select("shop_id")
    .or(`id.eq.${numero},pack_id.eq.${numero}`)
    .eq("marketplace", "mercadolivre")
    .limit(1).maybeSingle();
  if (esp?.shop_id) {
    const dona = contas.find((c) => Number(c.user_id) === Number(esp.shop_id));
    if (dona) ordem = [dona, ...contas.filter((c) => c !== dona)];
  }
  let ultimo: Error | null = null;
  for (const c of ordem) {
    try {
      return { info: await acharShipment(numero, c.access_token, sb), conta: c };
    } catch (e) {
      ultimo = e as Error;
      if ((e as Error).message !== ERRO_OUTRA_CONTA) throw e;
    }
  }
  throw new Error(
    "pedido de conta do Mercado Livre que NAO esta conectada ao app — imprima pelo painel do ML " +
    `(contas conectadas: ${contas.map((c) => c.user_id).join(", ")})`,
  );
}

async function baixarEtiqueta(sid: string, tk: string, tipo: "zpl2" | "pdf"): Promise<Uint8Array> {
  const u = `${ML_API}/shipment_labels?shipment_ids=${sid}&response_type=${tipo}`;
  const r = await fetch(u, { headers: { Authorization: `Bearer ${tk}` } });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`shipment_labels HTTP ${r.status}: ${t.slice(0, 160)}`);
  }
  return new Uint8Array(await r.arrayBuffer());
}

function extrairZpl(bytes: Uint8Array): string | null {
  const ehZip = bytes.length > 2 && bytes[0] === 0x50 && bytes[1] === 0x4b; // PK
  if (!ehZip) {
    const txt = new TextDecoder().decode(bytes);
    return txt.includes("^XA") ? txt : null;
  }
  try {
    const arquivos = unzipSync(bytes);
    const nomes = Object.keys(arquivos);
    const alvos = nomes.filter((n) => n.toLowerCase().endsWith(".txt"));
    const usar = alvos.length > 0 ? alvos : nomes;
    const partes = usar.map((n) => new TextDecoder().decode(arquivos[n]));
    const zpl = partes.join("\n");
    return zpl.includes("^XA") ? zpl : null;
  } catch {
    return null;
  }
}

function paraBase64(bytes: Uint8Array): string {
  let s = "";
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) {
    s += String.fromCharCode(...bytes.subarray(i, i + passo));
  }
  return btoa(s);
}

function textoParaBase64(txt: string): string {
  return btoa(unescape(encodeURIComponent(txt)));
}

function respostaInvoicePendente(modulo: string, numero: string, info: Resolvido) {
  return json({
    modulo, numero, liberado: false, enviado: false,
    order_id: info.order_id, shipment: info.sid, via: info.via,
    status: info.status, substatus: "invoice_pending",
    motivo: "aguardando NF-e — o ML so libera a etiqueta depois que a nota fiscal sobe",
    dica: "fature a NF no Tiny OU envie pelo app: ml-etiqueta?modulo=enviar-nf&order_id=" + numero + "&confirmar=1",
  });
}

/** Busca a NF do Tiny (conta OTTZ) e devolve XML validado por chave. */
async function xmlDoTiny(sb: ReturnType<typeof createClient>, numero: string): Promise<{ xml: string; nf: string; serie: string; chave: string; tiny_pedido: string }> {
  const { data: pt } = await sb.from("pedidos_tiny")
    .select("tiny_pedido_id, numero_pedido").eq("numero_ecommerce", numero).limit(1).maybeSingle();
  if (!pt?.tiny_pedido_id) throw new Error("pedido nao encontrado no espelho do Tiny (numero_ecommerce)");
  const tkTiny = await tokenTiny(sb);
  const ped = await tinyV3Get(tkTiny, `/pedidos/${pt.tiny_pedido_id}`);
  const idNota = ped?.idNotaFiscal || null;
  if (!idNota) throw new Error("o pedido ainda NAO tem NF no Tiny — fature primeiro");
  const nota = await tinyV3Get(tkTiny, `/notas/${idNota}`);
  const sitNota = String(nota?.situacao ?? "");
  const chaveNF = String(nota?.chaveAcesso ?? "");
  if (!["6", "7", "2"].includes(sitNota)) throw new Error(`a NF ${nota?.numero ?? idNota} nao esta AUTORIZADA (situacao ${sitNota})`);
  if (chaveNF.length !== 44) throw new Error("NF sem chave de acesso valida");
  let xml = await tinyV2XmlNota(String(idNota));
  if (!xml || !xml.includes("<NFe") || !xml.includes(chaveNF)) throw new Error("nao consegui o XML autorizado da NF no Tiny");
  if (!xml.trimStart().startsWith("<?xml")) xml = '<?xml version="1.0" encoding="UTF-8"?>' + xml;
  return { xml, nf: String(nota?.numero ?? ""), serie: String(nota?.serie ?? ""), chave: chaveNF, tiny_pedido: String(pt.numero_pedido) };
}

/** Sobe o XML no envio do ML. Retorna http + substatus re-checado. */
async function subirNfNoMl(tk: string, sid: string, xml: string): Promise<{ ok: boolean; http: number; resposta: string; substatus_depois: string | null }> {
  const r = await fetch(`${ML_API}/shipments/${sid}/invoice_data?siteId=MLB`, {
    method: "POST", headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/xml" }, body: xml,
  });
  const corpo = await r.text();
  let subDepois: string | null = null;
  if (r.ok) {
    await new Promise((res) => setTimeout(res, 2500));
    const rs = await fetch(`${ML_API}/shipments/${sid}`, { headers: { Authorization: `Bearer ${tk}` } });
    if (rs.ok) subDepois = (await rs.json())?.substatus ?? null;
  }
  return { ok: r.ok, http: r.status, resposta: corpo.slice(0, 300), substatus_depois: subDepois };
}

/**
 * v17: candidatos do varrer-nf. Le o espelho do Tiny (10 dias, mais novos
 * primeiro) e deixa so quem pode estar esperando nota: ainda nao embalado na
 * separacao, fora do Full, nao cancelado e da conta Ottz. Pedido que ainda
 * nao esta no espelho do ML vai no fim.
 */
async function candidatosVarrerNf(sb: ReturnType<typeof createClient>, limite: number): Promise<{
  lista: string[]; lidos: number; fora: Record<string, number>;
}> {
  const desde = new Date(Date.now() - 10 * 864e5).toISOString();
  const { data: brutos, error } = await sb.from("pedidos_tiny")
    .select("numero_ecommerce, data_pedido")
    .ilike("marca_canal", "%mercado%")
    .in("situacao", ["faturada", "pronto_envio"])
    .gte("data_pedido", desde)
    .not("numero_ecommerce", "is", null)
    .order("data_pedido", { ascending: false })
    .limit(600);
  if (error) throw new Error(error.message);

  const numeros: string[] = [];
  const vistos = new Set<string>();
  for (const b of brutos ?? []) {
    const n = String((b as any).numero_ecommerce ?? "").trim();
    if (!/^\d{10,20}$/.test(n) || vistos.has(n)) continue;
    vistos.add(n); numeros.push(n);
  }

  // espelho do ML: por id do pedido e por pack_id
  type Esp = { id: string; pack_id: string | null; status_pedido: string | null; logistica_tipo: string | null; shop_id: number | null };
  const porNumero = new Map<string, Esp[]>();
  const guardar = (chave: string, e: Esp) => {
    const l = porNumero.get(chave) ?? []; l.push(e); porNumero.set(chave, l);
  };
  for (let i = 0; i < numeros.length; i += 100) {
    const lote = numeros.slice(i, i + 100);
    for (const col of ["id", "pack_id"]) {
      const { data, error: e2 } = await sb.from("pedidos")
        .select("id, pack_id, status_pedido, logistica_tipo, shop_id")
        .eq("marketplace", "mercadolivre")
        .in(col, lote);
      if (e2) throw new Error(`espelho pedidos: ${e2.message}`);
      for (const r of (data ?? []) as Esp[]) {
        guardar(col === "id" ? String(r.id) : String(r.pack_id), r);
      }
    }
  }

  // separacao: pedido ja embalado (3) ou concluido (9) ja teve etiqueta, entao
  // o ML ja tinha a NF. O ML deixa o pedido PAID mesmo depois de enviado, por
  // isso o status do espelho nao separa quem ainda espera nota.
  const sitSep = new Map<string, number[]>();
  for (let i = 0; i < numeros.length; i += 100) {
    const lote = numeros.slice(i, i + 100);
    const { data, error: e3 } = await sb.from("separacao_tiny")
      .select("numero_ecommerce, situacao").in("numero_ecommerce", lote);
    if (e3) throw new Error(`separacao_tiny: ${e3.message}`);
    for (const r of (data ?? []) as { numero_ecommerce: string; situacao: number }[]) {
      const l = sitSep.get(String(r.numero_ecommerce)) ?? []; l.push(Number(r.situacao));
      sitSep.set(String(r.numero_ecommerce), l);
    }
  }

  const fora: Record<string, number> = { ja_embalado: 0, cancelado: 0, full: 0, outra_conta: 0 };
  const comEspelho: string[] = [];
  const semEspelho: string[] = [];
  for (const n of numeros) {
    const sits = sitSep.get(n) ?? [];
    if (sits.length && sits.every((s) => s !== 1)) { fora.ja_embalado++; continue; }
    const linhas = porNumero.get(n);
    if (!linhas || linhas.length === 0) { semEspelho.push(n); continue; }
    if (linhas.some((l) => Number(l.shop_id) !== OTTZ_USER_ID)) { fora.outra_conta++; continue; }
    if (linhas.every((l) => String(l.logistica_tipo ?? "") === "fulfillment")) { fora.full++; continue; }
    if (linhas.every((l) => /cancel/i.test(String(l.status_pedido ?? "")))) { fora.cancelado++; continue; }
    comEspelho.push(n);
  }
  return { lista: [...comEspelho, ...semEspelho].slice(0, limite), lidos: numeros.length, fora };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS });
  }
  const url = new URL(req.url);
  const modulo = url.searchParams.get("modulo") || "diag";
  const formato = (url.searchParams.get("formato") || "zpl").toLowerCase() === "pdf" ? "pdf" : "zpl";
  const sb = createClient(URL_SB, KEY_SB);

  const { data: cfg } = await sb.from("config_impressora").select("*").eq("id", 1).maybeSingle();
  const chave = chavePrintNode();
  const printerId = Number(url.searchParams.get("printer_id") || cfg?.printer_id || 0);

  if (modulo === "diag") {
    return json({
      modulo: "diag", versao: 17, formato_padrao: "zpl",
      secret_printnode: chave ? chave.nome : null,
      candidatos_testados: CANDIDATOS,
      impressora: cfg ?? null,
      printer_id_efetivo: printerId || null,
      pronto: !!chave && !!printerId,
    });
  }

  let contas: ContaML[];
  try { contas = await pegarContasML(sb); }
  catch (e) { return json({ erro: (e as Error).message }, 401); }

  // ------------------------------------------------ VARRER-NF (cron 10 min)
  if (modulo === "varrer-nf") {
    const inicio = Date.now();
    const BUDGET_MS = 22000;
    const MAX_UPLOADS = 4;
    const BACKOFF_MIN = 20;
    const MAX_TENTATIVAS = 12;
    const dry = url.searchParams.get("dry") === "1";

    if (!TINY_V2_TOKEN) return json({ modulo, erro: "secret TINY_V2_TOKEN ausente" }, 500);

    let cand: { lista: string[]; lidos: number; fora: Record<string, number> };
    try { cand = await candidatosVarrerNf(sb, 30); }
    catch (e) { return json({ modulo, erro: (e as Error).message }, 500); }

    if (dry) {
      return json({ modulo, dry: true, lidos_no_tiny: cand.lidos, fora: cand.fora, candidatos: cand.lista });
    }

    const numeros = cand.lista;
    const { data: estados } = numeros.length
      ? await sb.from("ml_nf_estado").select("*").in("numero_ecommerce", numeros)
      : { data: [] as any[] };
    const estadoPor = new Map<string, any>((estados ?? []).map((e: any) => [String(e.numero_ecommerce), e]));
    const agora = Date.now();

    const enviados: any[] = [];
    const problemas: any[] = [];
    let checados = 0, resolvidos = 0, naoPendentes = 0, puladosBackoff = 0, abortadoV2 = false;

    const gravarEstado = async (numero: string, tentativas: number, resultado: string) => {
      await sb.from("ml_nf_estado").upsert({
        numero_ecommerce: numero, tentativas, ultima_tentativa: new Date().toISOString(),
        ultimo_resultado: resultado.slice(0, 400), atualizado_em: new Date().toISOString(),
      });
    };

    for (const numero of numeros) {
      if (Date.now() - inicio > BUDGET_MS) break;
      if (enviados.length >= MAX_UPLOADS) break;
      if (abortadoV2) break;
      const est = estadoPor.get(numero);
      if (est) {
        if (est.tentativas >= MAX_TENTATIVAS) { puladosBackoff++; continue; }
        if (est.ultima_tentativa && agora - new Date(est.ultima_tentativa).getTime() < BACKOFF_MIN * 60000) {
          puladosBackoff++; continue;
        }
      }

      let info: Resolvido;
      let tkConta: string;
      try {
        const r = await resolverComContas(numero, contas, sb);
        info = r.info; tkConta = r.conta.access_token;
        // v17: a NF vem do Tiny da Ottz — pedido de outra conta nao e daqui.
        if (Number(r.conta.user_id) !== OTTZ_USER_ID) {
          checados++;
          await gravarEstado(numero, MAX_TENTATIVAS, "pedido de outra conta do ML (a NF dele nao mora no Tiny da Ottz)");
          continue;
        }
      } catch (e) {
        checados++;
        await gravarEstado(numero, (est?.tentativas ?? 0) + 1, `resolver: ${(e as Error).message}`);
        continue;
      }
      checados++;

      if (info.substatus !== "invoice_pending") {
        naoPendentes++;
        if (est) { await sb.from("ml_nf_estado").delete().eq("numero_ecommerce", numero); resolvidos++; }
        continue;
      }

      let d: { xml: string; nf: string; serie: string; chave: string; tiny_pedido: string };
      try { d = await xmlDoTiny(sb, numero); }
      catch (e) {
        const msg = (e as Error).message;
        if (msg === ERRO_V2_BLOQUEADA) { abortadoV2 = true; problemas.push({ numero, erro: "v2 do Tiny bloqueada (cod 6) — rodada abortada; a proxima tenta de novo" }); break; }
        // "sem NF ainda" / "nao autorizada" e estado normal: o Tiny vai faturar.
        await gravarEstado(numero, (est?.tentativas ?? 0) + 1, msg);
        if (!/NAO tem NF|nao esta AUTORIZADA/.test(msg)) problemas.push({ numero, erro: msg });
        continue;
      }

      const up = await subirNfNoMl(tkConta, info.sid, d.xml);
      if (up.ok) {
        await sb.from("ml_nf_estado").delete().eq("numero_ecommerce", numero);
        enviados.push({ numero, tiny_pedido: d.tiny_pedido, nf: d.nf, substatus_depois: up.substatus_depois });
        await new Promise((r) => setTimeout(r, 1300)); // folga p/ v2 do Tiny
      } else {
        const tent = (est?.tentativas ?? 0) + 1;
        await gravarEstado(numero, tent, `upload http ${up.http}: ${up.resposta}`);
        problemas.push({ numero, nf: d.nf, http: up.http, resposta: up.resposta.slice(0, 160) });
        if (tent === 3) {
          await notificarDiscord({
            canal: "erros", nivel: "erro", titulo: "NF-e nao sobe ao Mercado Livre",
            descricao: `Pedido **${numero}** (Tiny ${d.tiny_pedido}, NF ${d.nf}): o upload falhou 3 vezes.\nHTTP ${up.http}: ${up.resposta.slice(0, 300)}`,
          });
        }
      }
    }

    if (enviados.length) {
      await notificarDiscord({
        canal: "pedidos", nivel: "ok", titulo: `NF-e enviada ao Mercado Livre pelo app (${enviados.length})`,
        descricao: enviados.map((e) => `• Pedido **${e.numero}** — NF ${e.nf} (Tiny ${e.tiny_pedido}) → ${e.substatus_depois ?? "processando"}`).join("\n"),
        rodape: "o Tiny nao tinha subido a nota; o app destravou a etiqueta",
      });
    }

    return json({
      modulo, lidos_no_tiny: cand.lidos, fora: cand.fora,
      candidatos: numeros.length, checados, nao_pendentes: naoPendentes, resolvidos,
      pulados_backoff: puladosBackoff, enviados, problemas,
      abortado_por_bloqueio_v2: abortadoV2, ms: Date.now() - inicio,
    });
  }

  const numero = url.searchParams.get("order_id");
  if (!numero) return json({ erro: "informe ?order_id=..." }, 400);

  let info: Resolvido;
  let contaDona: ContaML;
  try {
    const r = await resolverComContas(numero, contas, sb);
    info = r.info; contaDona = r.conta;
  } catch (e) { return json({ erro: (e as Error).message, numero }, 502); }
  const tk = contaDona.access_token;

  if (modulo === "nf-debug") {
    const g = async (path: string) => {
      const r = await fetch(`${ML_API}${path}`, { headers: { Authorization: `Bearer ${tk}` } });
      const t = await r.text();
      return { path, http: r.status, corpo: t.slice(0, 400) };
    };
    const sondas = [
      await g(`/users/${contaDona.user_id}/invoices/shipments/${info.sid}`),
      await g(`/shipments/${info.sid}/billing_info`),
    ];
    return json({ modulo, numero, shipment: info.sid, order_id: info.order_id, conta: contaDona.user_id, substatus: info.substatus, sondas });
  }

  // ------------------------------------------------------------ ENVIAR NF
  if (modulo === "enviar-nf") {
    const confirmar = url.searchParams.get("confirmar") === "1";
    if (info.substatus !== "invoice_pending") {
      return json({ modulo, numero, ok: false, status: info.status, substatus: info.substatus,
        motivo: "este envio NAO esta aguardando NF (substatus != invoice_pending) — nada a enviar" });
    }
    if (!TINY_V2_TOKEN) return json({ erro: "secret TINY_V2_TOKEN ausente" }, 500);
    if (Number(contaDona.user_id) !== OTTZ_USER_ID) {
      return json({ modulo, numero, ok: false,
        erro: "pedido da conta ML da SVL: a NF dele mora no Tiny da SVL, que o enviar-nf ainda nao consulta — suba a nota pelo painel/Tiny por enquanto" }, 409);
    }

    let d: { xml: string; nf: string; serie: string; chave: string; tiny_pedido: string };
    try { d = await xmlDoTiny(sb, numero); }
    catch (e) { return json({ modulo, numero, ok: false, erro: (e as Error).message }, 409); }

    if (!confirmar) {
      return json({ modulo, numero, dry: true, ok: true,
        tiny_pedido: d.tiny_pedido, nf: d.nf, serie: d.serie, chave: d.chave,
        xml_bytes: d.xml.length, xml_inicio: d.xml.slice(0, 120), shipment: info.sid, order_id: info.order_id,
        endpoint: `POST /shipments/${info.sid}/invoice_data?siteId=MLB (application/xml)`,
        aviso: "repita com confirmar=1 para SUBIR a NF-e neste envio do ML" });
    }

    const up = await subirNfNoMl(tk, info.sid, d.xml);
    return json({
      modulo, numero, ok: up.ok, http: up.http,
      tiny_pedido: d.tiny_pedido, nf: d.nf, chave: d.chave,
      shipment: info.sid, order_id: info.order_id,
      substatus_depois: up.substatus_depois,
      resposta: up.resposta,
      dica: up.ok ? (up.substatus_depois && up.substatus_depois !== "invoice_pending" ? "NF aceita — imprima a etiqueta" : "NF enviada — o ML pode levar alguns minutos para processar (emite o CT-e); tente imprimir em seguida") : "falhou — ver resposta",
    }, up.ok ? 200 : 502);
  }

  if (info.status !== "ready_to_ship" && info.status !== "shipped") {
    return json({
      modulo, numero, liberado: false, enviado: false,
      order_id: info.order_id, shipment: info.sid, via: info.via,
      status: info.status, substatus: info.substatus,
      motivo: "envio ainda nao liberado pelo ML — sem etiqueta",
      dica: "substatus 'buffered' = o ML segura o pedido (envio programado); a etiqueta sai quando liberar",
    });
  }

  if (info.substatus === "invoice_pending") {
    return respostaInvoicePendente(modulo, numero, info);
  }

  let bytes: Uint8Array;
  try { bytes = await baixarEtiqueta(info.sid, tk, formato === "pdf" ? "pdf" : "zpl2"); }
  catch (e) {
    const msg = (e as Error).message;
    if (/invoice_pending|SHPLAB020/i.test(msg)) return respostaInvoicePendente(modulo, numero, info);
    return json({ erro: msg, shipment: info.sid }, 502);
  }

  const zpl = formato === "zpl" ? extrairZpl(bytes) : null;
  const ehPdf = bytes.length > 4 &&
    bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF

  if (modulo === "ensaio") {
    return json({
      modulo: "ensaio", numero, order_id: info.order_id, shipment: info.sid, via: info.via,
      conta: contaDona.user_id,
      status: info.status, substatus: info.substatus, formato,
      zpl_valido: formato === "zpl" ? !!zpl : null,
      blocos_zpl: zpl ? (zpl.match(/\^XA/g) || []).length : null,
      pdf_valido: formato === "pdf" ? ehPdf : null,
      bytes: bytes.length, kb: Math.round(bytes.length / 102.4) / 10,
      impressora: cfg?.nome ?? null, printer_id: printerId || null,
      observacao: "nada foi impresso — use modulo=imprimir para mandar ao papel",
    });
  }

  if (modulo !== "imprimir") return json({ erro: `modulo "${modulo}" nao existe` }, 400);

  if (formato === "zpl" && !zpl) {
    return json({
      erro: "o ML nao devolveu ZPL para este envio",
      dica: "tente de novo com &formato=pdf",
      bytes: bytes.length,
    }, 502);
  }
  if (formato === "pdf" && !ehPdf) return json({ erro: "resposta do ML nao e um PDF", bytes: bytes.length }, 502);

  // v16: fila propria (agente na bancada) quando a impressora e nossa e o
  // agente esta vivo; senao, PrintNode como sempre. So ZPL.
  if (formato === "zpl" && printerId) {
    const { data: propId, error: propErr } = await sb.rpc("print_enfileirar_se_proprio", {
      p_printnode_id: printerId, p_b64: textoParaBase64(zpl as string),
      p_titulo: `ML ${numero}`, p_origem: "ml-etiqueta",
    });
    if (!propErr && propId) {
      const { data: sepP } = await sb.from("separacao_tiny")
        .select("separacao_id, tag_lote").eq("numero_ecommerce", numero).maybeSingle();
      await sb.from("impressao_etiquetas").insert({
        order_sn: numero,
        separacao_id: sepP?.separacao_id ?? null,
        tag_lote: sepP?.tag_lote ?? null,
        loja: "Mercado Livre",
        printnode_job_id: null,
        print_job_id: propId,
        estado: "sent",
        enviado_em: new Date().toISOString(),
        atualizado_em: new Date().toISOString(),
      });
      return json({
        modulo: "imprimir", numero, liberado: true, order_id: info.order_id,
        shipment: info.sid, via: info.via, formato, conta: contaDona.user_id,
        enviado: true, fila_propria: true, print_job_id: propId,
        status_printnode: null, resposta: `fila propria: job ${propId}`,
        blocos_zpl: zpl ? (zpl.match(/\^XA/g) || []).length : null,
        kb: Math.round(bytes.length / 102.4) / 10,
      });
    }
  }

  if (!chave) return json({ erro: "secret do PrintNode nao encontrado", candidatos: CANDIDATOS }, 500);
  if (!printerId) return json({ erro: "printer_id nao definido" }, 400);

  const resp = await fetch("https://api.printnode.com/printjobs", {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(chave.valor + ":")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      printerId,
      title: `ML ${numero}`,
      contentType: formato === "zpl" ? "raw_base64" : "pdf_base64",
      content: formato === "zpl" ? textoParaBase64(zpl as string) : paraBase64(bytes),
      source: "app-ottz/ml-etiqueta",
    }),
  });
  const corpo = await resp.text();

  if (resp.ok) {
    const { data: sep } = await sb.from("separacao_tiny")
      .select("separacao_id, tag_lote").eq("numero_ecommerce", numero).maybeSingle();
    await sb.from("impressao_etiquetas").insert({
      order_sn: numero,
      separacao_id: sep?.separacao_id ?? null,
      tag_lote: sep?.tag_lote ?? null,
      loja: "Mercado Livre",
      printnode_job_id: corpo.replace(/\D/g, "") || null,
      estado: "sent",
      enviado_em: new Date().toISOString(),
      atualizado_em: new Date().toISOString(),
    });
  }

  return json({
    modulo: "imprimir", numero, liberado: true, order_id: info.order_id,
    shipment: info.sid, via: info.via, formato, conta: contaDona.user_id,
    enviado: resp.ok, status_printnode: resp.status, resposta: corpo.slice(0, 200),
    blocos_zpl: zpl ? (zpl.match(/\^XA/g) || []).length : null,
    kb: Math.round(bytes.length / 102.4) / 10,
  }, resp.ok ? 200 : 502);
});
