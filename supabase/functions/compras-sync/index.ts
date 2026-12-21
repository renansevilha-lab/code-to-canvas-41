// ============================================================================
// Edge Function: compras-sync v3.5
// Espelha as ORDENS DE COMPRA do Tiny (GET /ordem-compra) para o modulo de
// Compras/Recebimento (kanban + conferencia fisica).
//
// v3.5 (21/dez/2026, pedido do dono): conciliacao automatica da NF com a compra.
//   Caso NF 11145 da Pet Factory: caiu sozinha na ordem 746, de outubro, ja
//   recebida com a NF 10821, e a compra de verdade (rascunho SUG-7) ficou sem
//   nota. Agora: (1) NAO e candidata a ordem excluida, arquivada, que ja tem
//   OUTRA nota (nf_numero) ou que foi recebida / teve estoque lancado antes da
//   emissao da nota; (2) rascunho de sugestao do app (orcamento com tiny_id
//   negativo) E candidato, mas so casa por SKU; casar so pelo fornecedor (uma
//   candidata, sem SKU em comum) vale apenas para ordem em aberto;
//   orcamento do Tiny segue de fora; (3) nota que alguem DESLIGOU a mao
//   (conciliado_por de gente, sem ordem) nao e casada de novo; (4) a gravacao
//   so vale se a nota continua sem ordem (nao passa por cima de quem ligou a
//   mao no meio da rodada); notas mais novas primeiro.
// v3.4 (25/set/2026): (1) a OC e RE-DETALHADA tambem quando o total muda no
//   Tiny. Antes so re-detalhava quando a situacao mudava, entao uma OC editada
//   em aberto (itens/quantidades alterados) ficava com itens velhos no
//   recebimento (caso OC 733: 1.188 un no app x 2.232 no Tiny). (2) data_prevista
//   so e sobrescrita quando o Tiny tem data; se o Tiny vier sem data, mantem a
//   que foi definida no app.
// v3.3 (22/set/2026): modulo `nf-detalhe` — detalha NF de entrada pendentes
//   (ignorar=false AND itens_qtd IS NULL) SEM depender de janela de data: itens
//   + marcadores + data_inclusao (data de ENTRADA da mercadoria). O cron `nf` so
//   detalha as NF que aparecem na janela (60 dias), entao o backfill historico
//   ficava sem data de entrada. Orcamento 24 s; HTTP 429 = para e avisa
//   (rate_limited). Nenhum modulo existente mudou.
// v3.2 (22/set/2026): modulos `nf` e `sync` aceitam janela explicita
//   ?de=YYYY-MM-DD&ate=YYYY-MM-DD (dataInicial/dataFinal do Tiny). Motivo: a
//   listagem e limitada a 600 NF (6 paginas) e vem da mais nova para a mais
//   antiga, entao `dias=365` parava em abril. Backfill historico = rodar mes a
//   mes com de/ate. Sem de/ate o comportamento e identico a v3.1 (crons).
// v3.1: cabecalhos das NF gravados EM LOTE (insert novas + upsert existentes
//   so com colunas do Tiny).
// v3 (10/set/2026): modulo `nf` — espelha as NF de ENTRADA (GET /notas?tipo=E)
//   em compras_nf_entrada/compras_nf_itens e CONCILIA com a ordem de compra.
//   NF de retorno do Full (EBAZAR/MERCADO LIVRE/SHOPEE) e de pessoa fisica
//   entram com ignorar=true. Campos do app (ordem_tiny_id manual, ignorar,
//   conciliado_*) NUNCA sao tocados.
// v2: ordem nova com situacao 0 entra no kanban como 'orcamento'.
//
// Modulos:
//   ?modulo=sync[&dias=90][&max=15][&de=&ate=]  - ordens de compra
//   ?modulo=nf[&dias=60][&max=12][&de=&ate=]    - NF de entrada + conciliacao
//   ?modulo=nf-detalhe[&max=20]                 - detalha NF pendentes (sem janela)
//   ?modulo=explorar&path=/x                    - GET cru de leitura (debug)
// ============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const TINY_API_HOST = Deno.env.get("TINY_API_HOST") || "https://api.tiny.com.br/public-api/v3";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function json(b: unknown, s = 200) {
  return new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
}

function fixEnc(s: string | null | undefined): string | null {
  if (!s) return s ?? null;
  if (!/[ÃÂ]/.test(s)) return s;
  try {
    const bytes = Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return s;
  }
}

function dataOuNull(d: unknown): string | null {
  const s = String(d ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && s !== "0000-00-00" ? s : null;
}

function paramData(v: string | null): string | null {
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

async function token(sb: ReturnType<typeof createClient>): Promise<string> {
  const { data } = await sb.from("oauth_tokens_tiny").select("access_token")
    .eq("conta", "ottz").order("atualizado_em", { ascending: false }).limit(1).single();
  if (!data) throw new Error("token tiny (ottz) nao encontrado");
  return data.access_token as string;
}

async function tinyGet(tk: string, path: string, params: Record<string, string | number> = {}) {
  const u = new URL(`${TINY_API_HOST}${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  const r = await fetch(u.toString(), { headers: { Authorization: `Bearer ${tk}`, Accept: "application/json" } });
  const txt = await r.text();
  let body: any;
  try { body = JSON.parse(txt); } catch { body = { _raw: txt.slice(0, 600) }; }
  return { status: r.status, body };
}

const RE_NAO_COMPRA = /EBAZAR|MERCADO LIVRE|SHOPEE|SPX EXPRESS|AMAZON SERVICOS/i;

// ============================================================================
// NF de ENTRADA + conciliacao com a OC
// ============================================================================
async function syncNf(sb: ReturnType<typeof createClient>, tk: string, dias: number, maxDetalhes: number, de: string | null, ate: string | null) {
  const inicio = Date.now();
  const TIMEOUT_MS = 24000;
  const erros: string[] = [];
  const d0 = de || new Date(Date.now() - dias * 86400000).toISOString().split("T")[0];

  // 1) listagem
  const lista: any[] = [];
  let offset = 0;
  let listagemCompleta = false;
  for (let pg = 0; pg < 6; pg++) {
    const params: Record<string, string | number> = { tipo: "E", limit: 100, offset, dataInicial: d0 };
    if (ate) params.dataFinal = ate;
    const r = await tinyGet(tk, "/notas", params);
    if (r.status !== 200) { erros.push(`lista offset=${offset}: HTTP ${r.status}`); break; }
    const itens = r.body?.itens || [];
    lista.push(...itens);
    if (itens.length < 100) { listagemCompleta = true; break; }
    offset += 100;
    await sleep(250);
  }

  // 2) cabecalhos EM LOTE (preserva campos do app)
  const ids = lista.map((n: any) => n.id);
  const existentes = new Map<number, { itens_qtd: number | null; ignorar: boolean }>();
  for (let i = 0; i < ids.length; i += 300) {
    const { data } = await sb.from("compras_nf_entrada").select("tiny_id, itens_qtd, ignorar").in("tiny_id", ids.slice(i, i + 300));
    for (const r of (data || [])) existentes.set(r.tiny_id, r);
  }
  const novas: any[] = [];
  const atualiza: any[] = [];
  const precisaDetalhe: number[] = [];
  const agora = new Date().toISOString();
  for (const n of lista) {
    const cli = n.cliente || {};
    const camposTiny = {
      tiny_id: n.id,
      numero: String(n.numero ?? ""), serie: String(n.serie ?? ""), chave_acesso: n.chaveAcesso || null,
      data_emissao: dataOuNull(n.dataEmissao), situacao: String(n.situacao ?? ""),
      fornecedor_id: cli.id ?? null, fornecedor_nome: fixEnc(cli.nome ?? null), fornecedor_cnpj: cli.cpfCnpj ?? null,
      valor: Number(n.valor ?? 0) || 0, valor_produtos: Number(n.valorProdutos ?? 0) || 0, valor_frete: Number(n.valorFrete ?? 0) || 0,
      atualizado_em: agora,
    };
    const ex = existentes.get(n.id);
    if (!ex) {
      const naoCompra = RE_NAO_COMPRA.test(String(cli.nome || "")) || String(cli.tipoPessoa || "") === "F";
      novas.push({ ...camposTiny, ignorar: naoCompra, raw: n });
      if (!naoCompra) precisaDetalhe.push(n.id);
    } else {
      atualiza.push(camposTiny);
      if (!ex.ignorar && ex.itens_qtd == null) precisaDetalhe.push(n.id);
    }
  }
  let inseridas = 0, atualizadas = 0;
  for (let i = 0; i < novas.length; i += 200) {
    const { error } = await sb.from("compras_nf_entrada").insert(novas.slice(i, i + 200));
    if (error) erros.push(`insert lote ${i}: ${error.message.slice(0, 80)}`); else inseridas += Math.min(200, novas.length - i);
  }
  for (let i = 0; i < atualiza.length; i += 300) {
    const { error } = await sb.from("compras_nf_entrada").upsert(atualiza.slice(i, i + 300), { onConflict: "tiny_id" });
    if (error) erros.push(`upsert lote ${i}: ${error.message.slice(0, 80)}`); else atualizadas += Math.min(300, atualiza.length - i);
  }

  // 3) itens (orcamento de tempo)
  let detalhadas = 0;
  for (const id of precisaDetalhe.slice(0, maxDetalhes)) {
    if (Date.now() - inicio > TIMEOUT_MS) break;
    const det = await tinyGet(tk, `/notas/${id}`);
    if (det.status !== 200) { erros.push(`det nf ${id}: HTTP ${det.status}`); continue; }
    const itens = (det.body?.itens || []).map((it: any) => ({
      id_item: Number(it.idItem), nf_tiny_id: id,
      id_produto: it.idProduto ? Number(it.idProduto) : null,
      sku: it.codigo ? String(it.codigo) : null,
      descricao: fixEnc(it.descricao ?? null), ncm: it.ncm || null,
      quantidade: Number(it.quantidade ?? 0) || 0,
      valor_unitario: Number(it.valorUnitario ?? 0) || 0,
      valor_total: Number(it.valorTotal ?? 0) || 0,
      atualizado_em: agora,
    })).filter((it: any) => Number.isFinite(it.id_item));
    if (itens.length) {
      const { error } = await sb.from("compras_nf_itens").upsert(itens, { onConflict: "id_item" });
      if (error) { erros.push(`itens nf ${id}: ${error.message.slice(0, 60)}`); continue; }
    }
    const marc = Array.isArray(det.body?.marcadores) ? det.body.marcadores.map((m: any) => m.descricao).join(",") : null;
    await sb.from("compras_nf_entrada").update({ itens_qtd: itens.length, marcadores: marc, data_inclusao: det.body?.dataInclusao ? new Date(String(det.body.dataInclusao).replace(" ", "T") + "-03:00").toISOString() : null }).eq("tiny_id", id);
    detalhadas++;
    await sleep(200);
  }

  // 4) conciliacao automatica (so NF sem OC, nao ignorada, com itens, que ninguem desligou a mao)
  let pendQ = sb.from("compras_nf_entrada")
    .select("tiny_id, numero, fornecedor_id, data_emissao, valor")
    .is("ordem_tiny_id", null).eq("ignorar", false).not("itens_qtd", "is", null).gt("itens_qtd", 0)
    .or("conciliado_por.is.null,conciliado_por.eq.sistema")
    .gte("data_emissao", d0);
  if (ate) pendQ = pendQ.lte("data_emissao", ate);
  const { data: pend } = await pendQ.order("data_emissao", { ascending: false }).limit(60);
  // numeros de nota citados em compras_ordens.nf_numero ("17238", "008579, <chave de 44 digitos>"), sem zeros a esquerda
  const numerosDaOrdem = (nf: unknown): string[] => String(nf ?? "").split(/[,;\s]+/).map((s) => s.replace(/\D/g, "")).filter(Boolean)
    .map((d) => (d.length === 44 ? d.slice(25, 34) : d).replace(/^0+/, "")).filter(Boolean);
  let conciliadas = 0, semCandidata = 0;
  const detalhesMatch: any[] = [];
  for (const nf of (pend || []) as any[]) {
    if (Date.now() - inicio > TIMEOUT_MS) break;
    if (!nf.fornecedor_id) { semCandidata++; continue; }
    const { data: itensNf } = await sb.from("compras_nf_itens").select("sku").eq("nf_tiny_id", nf.tiny_id);
    const skusNf = new Set((itensNf || []).map((i: any) => i.sku).filter(Boolean));
    const dEm = nf.data_emissao || d0;
    const dMin = new Date(new Date(dEm).getTime() - 90 * 86400000).toISOString().split("T")[0];
    const dMax = new Date(new Date(dEm).getTime() + 7 * 86400000).toISOString().split("T")[0];
    const { data: ocs } = await sb.from("compras_ordens")
      .select("tiny_id, numero, kanban_status, total_pedido, data_pedido, nf_numero, arquivada_em, recebido_em, estoque_lancado_em")
      .eq("fornecedor_id", nf.fornecedor_id).gte("data_pedido", dMin).lte("data_pedido", dMax);
    const numNf = String(nf.numero ?? "").replace(/\D/g, "").replace(/^0+/, "");
    const diaNf = String(dEm).slice(0, 10);
    const cands = ((ocs || []) as any[]).filter((oc) => {
      if (oc.kanban_status === "excluida" || oc.arquivada_em) return false;
      // orcamento do Tiny segue de fora; rascunho de sugestao do app (id negativo) e a compra esperando a nota
      if (oc.kanban_status === "orcamento" && Number(oc.tiny_id) > 0) return false;
      // ordem que ja tem nota so serve se a nota for esta mesma
      const nums = numerosDaOrdem(oc.nf_numero);
      if (nums.length > 0) return nums.includes(numNf);
      // recebida ou com estoque lancado ANTES da emissao desta nota: a nota e de outra compra
      const fechou = [oc.recebido_em, oc.estoque_lancado_em].filter(Boolean).map((d: unknown) => String(d).slice(0, 10)).sort()[0];
      if (fechou && fechou < diaNf) return false;
      return true;
    });
    if (cands.length === 0) { semCandidata++; continue; }
    let melhor: any = null;
    for (const oc of cands) {
      const { data: itensOc } = await sb.from("compra_ordem_itens").select("sku").eq("ordem_tiny_id", oc.tiny_id);
      const skusOc = new Set((itensOc || []).map((i: any) => i.sku).filter(Boolean));
      let hits = 0;
      for (const s of skusNf) if (skusOc.has(s)) hits++;
      const score = skusNf.size > 0 ? hits / skusNf.size : 0;
      const valorProx = oc.total_pedido ? 1 - Math.min(1, Math.abs(Number(nf.valor) - Number(oc.total_pedido)) / Math.max(Number(oc.total_pedido), 1)) : 0;
      const total = score * 0.8 + valorProx * 0.2;
      if (!melhor || total > melhor.total) melhor = { oc, score, total };
    }
    let metodo: string | null = null;
    if (melhor && melhor.score >= 0.5) metodo = "auto_sku";
    // so pelo fornecedor (sem SKU em comum): apenas ordem em aberto, nunca rascunho de sugestao nem ordem ja concluida
    else if (cands.length === 1 && !["orcamento", "concluida"].includes(cands[0].kanban_status)) { metodo = "auto_fornecedor"; melhor = melhor || { oc: cands[0], score: 0, total: 0 }; }
    if (!metodo) { semCandidata++; continue; }
    const { data: gravou } = await sb.from("compras_nf_entrada").update({
      ordem_tiny_id: melhor.oc.tiny_id, match_metodo: metodo, match_score: Math.round(melhor.score * 100) / 100,
      conciliado_por: "sistema", conciliado_em: new Date().toISOString(),
    }).eq("tiny_id", nf.tiny_id).is("ordem_tiny_id", null).select("tiny_id");
    if (!gravou || gravou.length === 0) continue; // alguem ligou a nota a mao no meio da rodada
    const { data: ocRow } = await sb.from("compras_ordens").select("nf_numero").eq("tiny_id", melhor.oc.tiny_id).maybeSingle();
    if (ocRow && !ocRow.nf_numero) {
      const { data: nfRow } = await sb.from("compras_nf_entrada").select("numero").eq("tiny_id", nf.tiny_id).maybeSingle();
      if (nfRow?.numero) await sb.from("compras_ordens").update({ nf_numero: nfRow.numero }).eq("tiny_id", melhor.oc.tiny_id);
    }
    conciliadas++;
    detalhesMatch.push({ nf: nf.tiny_id, oc: melhor.oc.numero, metodo, score: melhor.score });
  }

  return {
    modulo: "nf", dias, de: d0, ate, na_janela: lista.length, listagem_completa: listagemCompleta, inseridas, atualizadas,
    pendentes_detalhe: precisaDetalhe.length - detalhadas, detalhadas,
    conciliadas, sem_candidata: semCandidata, matches: detalhesMatch.slice(0, 20),
    tempo_ms: Date.now() - inicio, erros: erros.slice(0, 8),
  };
}

// ============================================================================
// v3.3: detalha NF pendentes sem depender de janela (mesmo passo 3 do syncNf:
// itens + marcadores + data_inclusao). Campos do app nao sao tocados.
// ============================================================================
async function detalharPendentes(sb: ReturnType<typeof createClient>, tk: string, max: number) {
  const inicio = Date.now();
  const TIMEOUT_MS = 24000;
  const erros: string[] = [];
  const agora = new Date().toISOString();
  const { data: pend, error } = await sb.from("compras_nf_entrada")
    .select("tiny_id")
    .eq("ignorar", false).is("itens_qtd", null)
    .order("data_emissao", { ascending: false, nullsFirst: false })
    .limit(max);
  if (error) return { modulo: "nf-detalhe", erro: `leitura: ${error.message}` };

  let detalhadas = 0, rateLimited = false;
  const falharam: number[] = [];
  for (const row of (pend || []) as { tiny_id: number }[]) {
    if (Date.now() - inicio > TIMEOUT_MS) break;
    const id = row.tiny_id;
    const det = await tinyGet(tk, `/notas/${id}`);
    if (det.status === 429) { rateLimited = true; break; }
    if (det.status !== 200) { erros.push(`det nf ${id}: HTTP ${det.status}`); falharam.push(id); continue; }
    const itens = (det.body?.itens || []).map((it: any) => ({
      id_item: Number(it.idItem), nf_tiny_id: id,
      id_produto: it.idProduto ? Number(it.idProduto) : null,
      sku: it.codigo ? String(it.codigo) : null,
      descricao: fixEnc(it.descricao ?? null), ncm: it.ncm || null,
      quantidade: Number(it.quantidade ?? 0) || 0,
      valor_unitario: Number(it.valorUnitario ?? 0) || 0,
      valor_total: Number(it.valorTotal ?? 0) || 0,
      atualizado_em: agora,
    })).filter((it: any) => Number.isFinite(it.id_item));
    if (itens.length) {
      const { error: eIt } = await sb.from("compras_nf_itens").upsert(itens, { onConflict: "id_item" });
      if (eIt) { erros.push(`itens nf ${id}: ${eIt.message.slice(0, 60)}`); falharam.push(id); continue; }
    }
    const marc = Array.isArray(det.body?.marcadores) ? det.body.marcadores.map((m: any) => m.descricao).join(",") : null;
    const { error: eUp } = await sb.from("compras_nf_entrada").update({
      itens_qtd: itens.length, marcadores: marc,
      data_inclusao: det.body?.dataInclusao ? new Date(String(det.body.dataInclusao).replace(" ", "T") + "-03:00").toISOString() : null,
    }).eq("tiny_id", id);
    if (eUp) { erros.push(`update nf ${id}: ${eUp.message.slice(0, 60)}`); falharam.push(id); continue; }
    detalhadas++;
    await sleep(200);
  }

  const { count: restantes } = await sb.from("compras_nf_entrada")
    .select("tiny_id", { count: "exact", head: true }).eq("ignorar", false).is("itens_qtd", null);
  return {
    modulo: "nf-detalhe", lidas: (pend || []).length, detalhadas, rate_limited: rateLimited,
    falharam, restantes, tempo_ms: Date.now() - inicio, erros: erros.slice(0, 8),
  };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const url = new URL(req.url);
  const modulo = url.searchParams.get("modulo") || "sync";
  const de = paramData(url.searchParams.get("de"));
  const ate = paramData(url.searchParams.get("ate"));

  let tk: string;
  try { tk = await token(sb); } catch (e) { return json({ erro: (e as Error).message }, 401); }

  if (modulo === "explorar") {
    const path = url.searchParams.get("path") || "/ordem-compra";
    if (!path.startsWith("/")) return json({ erro: "path deve comecar com /" }, 400);
    const params: Record<string, string | number> = {};
    for (const [k, v] of url.searchParams.entries()) if (k !== "modulo" && k !== "path") params[k] = v;
    const r = await tinyGet(tk, path, params);
    return json({ endpoint: `GET ${path}`, params, ...r });
  }

  if (modulo === "nf") {
    const dias = Math.min(parseInt(url.searchParams.get("dias") || "60", 10), 365);
    const max = Math.min(parseInt(url.searchParams.get("max") || "12", 10), 40);
    try { return json(await syncNf(sb, tk, dias, max, de, ate)); }
    catch (e) { return json({ modulo, erro: (e as Error).message }, 500); }
  }

  if (modulo === "nf-detalhe") {
    const max = Math.min(parseInt(url.searchParams.get("max") || "20", 10), 40);
    try { return json(await detalharPendentes(sb, tk, max)); }
    catch (e) { return json({ modulo, erro: (e as Error).message }, 500); }
  }

  if (modulo !== "sync") return json({ modulos: ["sync", "nf", "nf-detalhe", "explorar"] }, 400);

  const inicio = Date.now();
  const TIMEOUT_MS = 24000;
  const dias = Math.min(parseInt(url.searchParams.get("dias") || "90", 10), 365);
  const maxDetalhes = Math.min(parseInt(url.searchParams.get("max") || "15", 10), 40);
  const erros: string[] = [];

  const d0 = de || new Date(Date.now() - dias * 86400000).toISOString().split("T")[0];
  const lista: any[] = [];
  let offset = 0;
  for (let pg = 0; pg < 10; pg++) {
    const params: Record<string, string | number> = { limit: 100, offset, dataInicial: d0 };
    if (ate) params.dataFinal = ate;
    const r = await tinyGet(tk, "/ordem-compra", params);
    if (r.status !== 200) { erros.push(`lista offset=${offset}: HTTP ${r.status}`); break; }
    const itens = r.body?.itens || [];
    lista.push(...itens);
    if (itens.length < 100) break;
    offset += 100;
    await sleep(250);
  }
  const janela = lista.filter((o: any) => String(o.data || "") >= d0 && (!ate || String(o.data || "") <= ate));

  const ids = janela.map((o: any) => o.id);
  const existentes = new Map<number, { situacao_tiny: string | null; itens_qtd: number | null; total_pedido: number | null }>();
  for (let i = 0; i < ids.length; i += 300) {
    const lote = ids.slice(i, i + 300);
    const { data } = await sb.from("compras_ordens").select("tiny_id, situacao_tiny, itens_qtd, total_pedido").in("tiny_id", lote);
    for (const r of (data || [])) existentes.set(r.tiny_id, { situacao_tiny: r.situacao_tiny, itens_qtd: r.itens_qtd, total_pedido: r.total_pedido });
  }

  let inseridas = 0, atualizadas = 0;
  const precisaDetalhe: number[] = [];
  for (const o of janela) {
    const camposTiny: Record<string, unknown> = {
      numero: String(o.numero ?? ""),
      data_pedido: dataOuNull(o.data),
      situacao_tiny: String(o.situacao ?? ""),
      fornecedor_id: o.contato?.id ?? null,
      fornecedor_nome: fixEnc(o.contato?.nome ?? null),
      fornecedor_fantasia: fixEnc(o.contato?.fantasia ?? null),
      categoria: fixEnc(o.categoria?.nome ?? null),
      total_produtos: Number(o.totalProdutos ?? 0) || 0,
      total_pedido: Number(o.totalPedidoCompra ?? 0) || 0,
      frete: Number(o.frete ?? 0) || 0,
      observacoes: fixEnc(o.observacoes ?? null),
      atualizado_em: new Date().toISOString(),
    };
    // v3.4: so sobrescreve a data prevista quando o Tiny tem data
    const prevista = dataOuNull(o.dataPrevista);
    if (prevista) camposTiny.data_prevista = prevista;
    const ex = existentes.get(o.id);
    if (!ex) {
      const sit = String(o.situacao ?? "");
      const kanban = sit === "1" || sit === "2" ? "concluida" : sit === "0" ? "orcamento" : "aguardando";
      const { error } = await sb.from("compras_ordens").insert({
        tiny_id: o.id, ...camposTiny, kanban_status: kanban,
        arquivada_em: sit === "2" ? new Date().toISOString() : null,
      });
      if (error) erros.push(`insert ${o.id}: ${error.message.slice(0, 60)}`);
      else { inseridas++; precisaDetalhe.push(o.id); }
    } else {
      const { error } = await sb.from("compras_ordens").update(camposTiny).eq("tiny_id", o.id);
      if (error) erros.push(`update ${o.id}: ${error.message.slice(0, 60)}`);
      else atualizadas++;
      // v3.4: re-detalha tambem quando o total mudou (OC editada no Tiny)
      const totalMudou = Math.abs((Number(ex.total_pedido) || 0) - (Number(o.totalPedidoCompra ?? 0) || 0)) > 0.005;
      if (ex.itens_qtd == null || ex.situacao_tiny !== String(o.situacao ?? "") || totalMudou) precisaDetalhe.push(o.id);
    }
  }

  let detalhadas = 0, itensGravados = 0;
  for (const id of precisaDetalhe.slice(0, maxDetalhes)) {
    if (Date.now() - inicio > TIMEOUT_MS) break;
    const det = await tinyGet(tk, `/ordem-compra/${id}`);
    if (det.status !== 200) { erros.push(`det ${id}: HTTP ${det.status}`); continue; }
    const itens = (det.body?.itens || []).map((it: any) => ({
      ordem_tiny_id: id,
      tiny_produto_id: it.produto?.id ?? 0,
      sku: String(it.produto?.sku ?? ""),
      descricao: fixEnc(it.produto?.descricao ?? null),
      gtin: it.gtin ? String(it.gtin) : null,
      quantidade: Number(it.quantidade ?? 0) || 0,
      preco: Number(it.preco ?? 0) || 0,
      atualizado_em: new Date().toISOString(),
    }));
    const porChave = new Map<string, any>();
    for (const it of itens) {
      const k = `${it.sku}::${it.tiny_produto_id}`;
      const ex = porChave.get(k);
      if (ex) { ex.quantidade += it.quantidade; } else porChave.set(k, it);
    }
    const unicos = [...porChave.values()];
    if (unicos.length > 0) {
      const { error } = await sb.from("compra_ordem_itens")
        .upsert(unicos, { onConflict: "ordem_tiny_id,sku,tiny_produto_id" });
      if (error) { erros.push(`itens ${id}: ${error.message.slice(0, 60)}`); continue; }
      itensGravados += unicos.length;
    }
    const totalQtd = unicos.reduce((s, it) => s + it.quantidade, 0);
    await sb.from("compras_ordens").update({ itens_qtd: totalQtd }).eq("tiny_id", id);
    detalhadas++;
    await sleep(250);
  }

  return json({
    modulo: "sync", dias, de: d0, ate,
    na_janela: janela.length,
    inseridas, atualizadas,
    pendentes_detalhe: precisaDetalhe.length - detalhadas,
    detalhadas, itens_gravados: itensGravados,
    tempo_ms: Date.now() - inicio,
    erros: erros.slice(0, 8),
  });
});
