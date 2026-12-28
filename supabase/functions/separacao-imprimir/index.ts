// ============================================================================
// Edge Function: separacao-imprimir v3 — botao unico "Imprimir etiqueta"
// ----------------------------------------------------------------------------
// Pedido do dono (14/set/2026): um clique imprime E aplica a TAG, sem que o
// marcador do Tiny (lento: 1 chamada por pedido) atrase a impressao, e a TAG
// so vale para quem saiu na impressora. Fluxo (o front orquestra):
//   1) ?modulo=reservar&grupo=<tag_sugerida>[|&sku=&envio=]&por=NOME
//      -> aloca a TAG do dia (ddmm-NN), grava tags_lote(status='imprimindo') e
//         separacao_tiny.tag_lote nos pedidos SEM tag da linha. So banco: instantaneo.
//   2) o front imprime pela TAG (shopee-sync-ads / ml-etiqueta, caminho atual).
//   3) ?modulo=aplicar&tag=X  body {order_sns_ok:[...], por}
//      -> marcador no Tiny SO para quem saiu (order_sns_ok + quem ja constava
//         impresso em impressao_etiquetas), com orcamento de tempo e retomada
//         (`restantes`); ao terminar, quem NAO saiu perde a tag no sistema e
//         volta para a fila; tags_lote vira 'aplicada' com a contagem real.
// Separada da tiny-separacao de proposito (funcao critica, outras sessoes mexem).
// Regra do projeto: token Tiny FIXO conta='ottz' (a separacao vive la).
//
// v2 (02/dez/2026): no maximo 50 pedidos SHOPEE por loja em cada TAG. O
//   `imprimir` da shopee-sync-ads recusa lote com mais de 50 pedidos por loja
//   ("a Shopee limita 50 por vez") e devolvia 0 etiquetas; o aplicar entao
//   desfazia a TAG. Linha com 155 pedidos (15679 SPX 5un) ficou travada a
//   manha toda. Agora o reservar pega os 50 de prazo mais curto por loja; o
//   resto fica na fila e o proximo clique faz a proxima TAG. ML nao tem limite
//   (imprime pedido a pedido).
//
// v3 (28/dez/2026, pedido do dono): no MERCADO LIVRE cada TAG leva UM dia de
//   envio so (o Flex de hoje saia no mesmo lote do de amanha). Vai o dia mais
//   urgente; `ml_ate_hoje` diz quantos ainda vencem ate hoje (a tela segue
//   sozinha com outra TAG) e `ml_outros_dias` quantos sao de dias futuros.
//   `&apos=AAAA-MM-DD` = os dias ate esse ja foram tentados neste clique.
// ============================================================================
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const TINY_API_HOST = Deno.env.get("TINY_API_HOST") || "https://api.tiny.com.br/public-api/v3";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const MAX_SHOPEE_POR_LOJA = 50;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

async function pegarAccessToken(sb: any): Promise<string> {
  const { data, error } = await sb.from("oauth_tokens_tiny").select("access_token")
    .eq("conta", "ottz").order("atualizado_em", { ascending: false }).limit(1).single();
  if (error || !data) throw new Error("Token Tiny (conta ottz) nao encontrado");
  return data.access_token as string;
}

async function aplicarMarcador(tk: string, tinyPedidoId: number | string, descricao: string): Promise<{ ok: boolean; status: number }> {
  for (let attempt = 0; attempt <= 2; attempt++) {
    const resp = await fetch(`${TINY_API_HOST}/pedidos/${tinyPedidoId}/marcadores`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify([{ descricao }]),
    });
    if (resp.ok) return { ok: true, status: resp.status };
    if ((resp.status === 429 || resp.status >= 500) && attempt < 2) {
      await sleep(Math.min(2000 * Math.pow(2, attempt), 8000));
      continue;
    }
    return { ok: false, status: resp.status };
  }
  return { ok: false, status: 0 };
}

function hojeSP(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

// Loja Shopee do pedido (a impressao da Shopee e por loja). null = nao e Shopee.
function lojaShopee(marca: string | null): string | null {
  const m = (marca || "").toLowerCase();
  if (!m.includes("shopee")) return null;
  return m.includes("ottz") ? "ottz" : "svl";
}

// Escolhe no maximo MAX_SHOPEE_POR_LOJA pedidos Shopee por loja, prazo mais
// curto primeiro (sem prazo vai para o fim). Os demais canais entram todos.
function limitarPorLoja(pedidos: any[]): { escolhidos: any[]; ficam: number } {
  const ordenados = [...pedidos].sort((a, b) => {
    const pa = a.ship_by_date ? Date.parse(a.ship_by_date) : Number.MAX_SAFE_INTEGER;
    const pb = b.ship_by_date ? Date.parse(b.ship_by_date) : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return Number(a.separacao_id) - Number(b.separacao_id);
  });
  const porLoja = new Map<string, number>();
  const escolhidos: any[] = [];
  let ficam = 0;
  for (const p of ordenados) {
    const loja = lojaShopee(p.marca_canal);
    if (!loja) { escolhidos.push(p); continue; }
    const n = porLoja.get(loja) || 0;
    if (n >= MAX_SHOPEE_POR_LOJA) { ficam++; continue; }
    porLoja.set(loja, n + 1);
    escolhidos.push(p);
  }
  return { escolhidos, ficam };
}

const ehMl = (marca: string | null) => /mercado ?livre|meli/i.test(marca || "");
/** Dia de envio (Brasilia); "9999-12-31" = sem prazo, vai por ultimo e em TAG propria. */
function diaEnvio(p: any): string {
  return p.ship_by_date ? new Date(p.ship_by_date).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }) : "9999-12-31";
}
// Mercado Livre: fica so o dia mais urgente depois de `apos`. Os outros canais nao mudam.
function umDiaPorTagMl(pedidos: any[], hoje: string, apos: string): { escolhidos: any[]; dia: string | null; ateHoje: number; outrosDias: number } {
  const dias = pedidos.filter((p) => ehMl(p.marca_canal)).map(diaEnvio).filter((d) => d > apos).sort();
  if (dias.length === 0) return { escolhidos: pedidos.filter((p) => !ehMl(p.marca_canal)), dia: null, ateHoje: 0, outrosDias: 0 };
  const dia = dias[0];
  const depois = dias.filter((d) => d > dia);
  const ateHoje = depois.filter((d) => d <= hoje).length;
  return { escolhidos: pedidos.filter((p) => !ehMl(p.marca_canal) || diaEnvio(p) === dia), dia, ateHoje, outrosDias: depois.length - ateHoje };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!SUPABASE_URL || !SRK) return json({ erro: "Secrets Supabase ausentes" }, 500);
  const sb = createClient(SUPABASE_URL, SRK);
  const url = new URL(req.url);
  const modulo = url.searchParams.get("modulo") || "";
  let corpo: any = {};
  if (req.method === "POST") { try { corpo = await req.json(); } catch { corpo = {}; } }
  const por = (url.searchParams.get("por") || corpo?.por || "").toString().trim() || null;

  // ------------------------------------------------------------ RESERVAR
  if (modulo === "reservar") {
    const grupo = (url.searchParams.get("grupo") || "").trim();
    const sku = (url.searchParams.get("sku") || "").trim();
    const envio = (url.searchParams.get("envio") || "").trim();
    if (!grupo && !(sku && envio)) return json({ erro: "informe ?grupo=<tag_sugerida> ou ?sku=&envio=" }, 400);

    let q = sb.from("view_separacao_pedidos")
      .select("separacao_id, tiny_pedido_id, numero_ecommerce, marca_canal, sku_unico, tipo_envio, venda_numero, ship_by_date")
      .is("tag_lote", null);
    q = grupo ? q.eq("tag_sugerida", grupo) : q.eq("sku_unico", sku).eq("tipo_envio", envio);
    const { data: rows, error: errSel } = await q;
    if (errSel) return json({ erro: `view: ${errSel.message}` }, 500);
    const pedidos = (rows || []).filter((r: any) => r.tiny_pedido_id);
    if (pedidos.length === 0) return json({ erro: "nenhum pedido sem TAG nesta linha (ja tem TAG ou saiu da fila)" }, 404);

    // dedup: pedido que JA recebeu tag de lote hoje nao entra de novo (mesma
    // regra do tag-lote) — evita lote duplicado sobre pedido ja tagueado.
    const hoje = hojeSP();
    const ids = pedidos.map((p: any) => p.tiny_pedido_id);
    const jaSet = new Set<string>();
    for (let i = 0; i < ids.length; i += 300) {
      const { data: ja, error: errDedup } = await sb.from("tags_aplicadas_pedidos")
        .select("tiny_pedido_id").in("tiny_pedido_id", ids.slice(i, i + 300))
        .like("tag_valor", "____-__").gte("aplicada_em", `${hoje}T00:00:00-03:00`);
      if (errDedup) return json({ erro: `dedup: ${errDedup.message} — abortado por seguranca` }, 500);
      for (const r of (ja || [])) jaSet.add(String(r.tiny_pedido_id));
    }
    const semTagHoje = pedidos.filter((p: any) => !jaSet.has(String(p.tiny_pedido_id)));
    const pulados = pedidos.length - semTagHoje.length;
    if (semTagHoje.length === 0) return json({ erro: "todos os pedidos desta linha ja receberam tag de lote hoje", pulados }, 409);

    // v3: Mercado Livre, um dia de envio por TAG. v2: no maximo 50 pedidos Shopee por loja.
    const ml = umDiaPorTagMl(semTagHoje, hoje, (url.searchParams.get("apos") || "").trim());
    const { escolhidos: pendentes, ficam } = limitarPorLoja(ml.escolhidos);
    if (pendentes.length === 0) return json({ erro: "nenhum pedido de outro dia de envio nesta linha" }, 404);

    // TAG do dia: ddmm-NN (retenta se outra reserva pegou a mesma sequencia).
    const [, mm, dd] = hoje.split("-");
    const prefixo = `${dd}${mm}`;
    const primeiro: any = pendentes[0];
    let tag = ""; let sequencia = 0;
    for (let t = 0; t < 4 && !tag; t++) {
      const { data: ultimo } = await sb.from("tags_lote").select("sequencia")
        .eq("data", hoje).order("sequencia", { ascending: false }).limit(1);
      sequencia = ((ultimo?.[0]?.sequencia as number) || 0) + 1 + t;
      const cand = `${prefixo}-${String(sequencia).padStart(2, "0")}`;
      const { error: errIns } = await sb.from("tags_lote").insert({
        data: hoje, sequencia, tag: cand,
        grupo_origem: grupo || `${sku} · ${envio}`,
        sku: primeiro.sku_unico, tipo_envio: primeiro.tipo_envio,
        qtd_pedidos: pendentes.length, qtd_pulados: pulados, status: "imprimindo",
      });
      if (!errIns) tag = cand;
      else if (!/duplicate|unique/i.test(errIns.message)) return json({ erro: `tags_lote: ${errIns.message}` }, 500);
    }
    if (!tag) return json({ erro: "nao consegui alocar a sequencia da TAG (concorrencia)" }, 500);

    const sepIds = pendentes.map((p: any) => p.separacao_id);
    for (let i = 0; i < sepIds.length; i += 300) {
      const { error: errUp } = await sb.from("separacao_tiny")
        .update({ tag_lote: tag, tag_lote_em: new Date().toISOString() })
        .in("separacao_id", sepIds.slice(i, i + 300)).is("tag_lote", null);
      if (errUp) return json({ erro: `separacao_tiny: ${errUp.message}`, tag }, 500);
    }

    return json({
      modulo, tag, grupo: grupo || `${sku} · ${envio}`, pedidos: pendentes.length, pulados, por,
      ficaram_para_proxima: ficam, limite_por_loja: MAX_SHOPEE_POR_LOJA,
      dia_envio: ml.dia, ml_ate_hoje: ml.ateHoje, ml_outros_dias: ml.outrosDias,
      order_sns: pendentes.map((p: any) => p.numero_ecommerce).filter(Boolean),
      proximo_passo: ficam > 0
        ? `imprimir pela TAG e chamar modulo=aplicar; ${ficam} pedido(s) ficaram na fila para a proxima TAG`
        : "imprimir pela TAG e chamar modulo=aplicar com os pedidos que sairam",
    });
  }

  // ------------------------------------------------------------- APLICAR
  if (modulo === "aplicar") {
    const tag = (url.searchParams.get("tag") || "").trim();
    if (!tag) return json({ erro: "informe ?tag=" }, 400);
    const okIn: string[] = Array.isArray(corpo?.order_sns_ok) ? corpo.order_sns_ok.map((x: any) => String(x)) : [];
    const inicio = Date.now();

    const { data: rows, error: errSel } = await sb.from("separacao_tiny")
      .select("separacao_id, numero_ecommerce, venda_numero, situacao").eq("tag_lote", tag);
    if (errSel) return json({ erro: `separacao_tiny: ${errSel.message}` }, 500);
    if (!rows || rows.length === 0) return json({ erro: `nenhum pedido com a TAG ${tag}` }, 404);
    const sns = rows.map((r: any) => r.numero_ecommerce).filter(Boolean);

    // tiny_pedido_id vem do espelho de pedidos (a view so mostra situacao 1;
    // aqui o pedido pode ja ter sido embalado entre a impressao e este passo).
    const tinyPorSn = new Map<string, number>();
    for (let i = 0; i < sns.length; i += 300) {
      const { data: pt } = await sb.from("pedidos_tiny").select("numero_ecommerce, tiny_pedido_id")
        .in("numero_ecommerce", sns.slice(i, i + 300));
      for (const r of (pt || [])) if (r.tiny_pedido_id) tinyPorSn.set(r.numero_ecommerce, Number(r.tiny_pedido_id));
    }

    // quem "saiu": lista do front + quem ja consta impresso (dedup do imprimir
    // pula etiqueta ja enviada — esse pedido esta fisicamente impresso).
    const okSet = new Set<string>(okIn);
    for (let i = 0; i < sns.length; i += 300) {
      const { data: imp } = await sb.from("impressao_etiquetas").select("order_sn")
        .in("order_sn", sns.slice(i, i + 300)).in("estado", ["done", "sent", "forcado", "preso"]);
      for (const r of (imp || [])) if (r.order_sn) okSet.add(r.order_sn);
    }

    const alvos = rows.filter((r: any) => r.numero_ecommerce && okSet.has(r.numero_ecommerce) && tinyPorSn.has(r.numero_ecommerce));
    const semTinyId = rows.filter((r: any) => r.numero_ecommerce && okSet.has(r.numero_ecommerce) && !tinyPorSn.has(r.numero_ecommerce)).length;

    // ja aplicados (retomada idempotente)
    const jaAplicados = new Set<number>();
    const tinyIds = alvos.map((r: any) => tinyPorSn.get(r.numero_ecommerce)!);
    for (let i = 0; i < tinyIds.length; i += 300) {
      const { data: ja } = await sb.from("tags_aplicadas_pedidos").select("tiny_pedido_id")
        .eq("tag_valor", tag).in("tiny_pedido_id", tinyIds.slice(i, i + 300));
      for (const r of (ja || [])) jaAplicados.add(Number(r.tiny_pedido_id));
    }
    const pendentes = alvos.filter((r: any) => !jaAplicados.has(tinyPorSn.get(r.numero_ecommerce)!));

    let tk: string | null = null;
    let aplicados = 0; const falhas: string[] = []; const registros: any[] = [];
    let processados = 0;
    if (pendentes.length > 0) {
      try { tk = await pegarAccessToken(sb); }
      catch (e) { return json({ erro: (e as Error).message, tag }, 401); }
      for (const r of pendentes) {
        if (Date.now() - inicio > 20000) break; // orcamento: o front chama de novo
        const tinyId = tinyPorSn.get(r.numero_ecommerce)!;
        const res = await aplicarMarcador(tk, tinyId, tag);
        processados++;
        if (res.ok) {
          aplicados++;
          registros.push({ tiny_pedido_id: tinyId, numero_pedido: r.venda_numero, tag_valor: tag, aplicada_em: new Date().toISOString() });
        } else {
          falhas.push(`pedido ${r.numero_ecommerce}: HTTP ${res.status}`);
          if (res.status === 403 || res.status === 429) break;
        }
        await sleep(120);
      }
      if (registros.length > 0) {
        const { error: errReg } = await sb.from("tags_aplicadas_pedidos")
          .upsert(registros, { onConflict: "tiny_pedido_id,tag_valor" });
        if (errReg) falhas.push(`registro: ${errReg.message}`);
      }
    }
    const restantes = pendentes.length - processados;

    // Finalizacao: so quando nao sobrou ninguem para aplicar. Quem NAO saiu na
    // impressora perde a TAG no sistema e volta para a fila (a TAG so vale para
    // etiqueta impressa — pedido do dono).
    let liberados = 0;
    if (restantes === 0 && falhas.length === 0) {
      const naoImpressos = rows.filter((r: any) => !(r.numero_ecommerce && okSet.has(r.numero_ecommerce)));
      if (naoImpressos.length > 0) {
        const { error: errLib } = await sb.from("separacao_tiny")
          .update({ tag_lote: null, tag_lote_em: null })
          .in("separacao_id", naoImpressos.map((r: any) => r.separacao_id)).eq("tag_lote", tag);
        if (!errLib) liberados = naoImpressos.length; else falhas.push(`liberar: ${errLib.message}`);
      }
      const impressosNaTag = rows.length - liberados;
      await sb.from("tags_lote").update({
        status: "aplicada", qtd_pedidos: impressosNaTag,
        impresso_em: new Date().toISOString(),
      }).eq("tag", tag).eq("status", "imprimindo");
      if (liberados > 0) {
        const { data: tl } = await sb.from("tags_lote").select("qtd_pulados").eq("tag", tag).maybeSingle();
        await sb.from("tags_lote").update({ qtd_pulados: (Number(tl?.qtd_pulados) || 0) + liberados }).eq("tag", tag);
      }
    }

    return json({
      modulo, tag, por,
      pedidos_na_tag: rows.length, impressos: rows.filter((r: any) => r.numero_ecommerce && okSet.has(r.numero_ecommerce)).length,
      ja_aplicados: jaAplicados.size, aplicados, restantes, sem_tiny_id: semTinyId,
      nao_impressos_liberados: liberados, finalizado: restantes === 0 && falhas.length === 0,
      falhas: falhas.slice(0, 8), tempo_ms: Date.now() - inicio,
    });
  }

  return json({ modulos: ["reservar (grupo | sku+envio)", "aplicar (tag; body order_sns_ok[])"] });
});
