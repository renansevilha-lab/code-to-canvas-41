// ============================================================================
// devolucao-auto v13 (02/dez/2026) — motor de NF de DEVOLUCAO automatica.
// v13 (pedido do dono): ?modulo=sistema[&max=2][&dry=1] EMITE a devolucao das vendas com nota do sistema (linhas
//   `nota_do_sistema`) pelo emissor do sistema (nfe-emissor?modulo=devolucao: espelha a nota de venda, confere ao vivo
//   que o pedido esta cancelado na Shopee ou tem reembolso aceito do pedido inteiro, numera e transmite). Autorizada ->
//   `emitida`; sem resposta da SEFAZ -> fica na fila (o emissor consulta a chave antes de reenviar); recusa -> 3 tentativas
//   e depois `revisar`; pedido que voltou a ativo -> `nao_cancelado`; reembolso parcial -> `revisar`. Liga/desliga em
//   nfe_emitente.config.devolucao_auto_ativo (svl). Nada passa pelo Tiny.
// v12 (pedido do dono): venda da Bumi com nota emitida pelo SISTEMA (nfe-emissor, tabela nfe_emissao) nao tem NF no Tiny
//   da SVL — a nf-devolucao respondia sem_pedido_svl/sem_nf_venda e a devolucao NUNCA era gerada. Agora o `processar`
//   reconhece essas vendas ANTES de ir ao Tiny e as guarda em `nota_do_sistema` (com a chave da venda): ficam na fila da
//   devolucao, esperando a emissao da devolucao pelo emissor do sistema (mudanca seguinte da rotina). Nada e criado no Tiny.
// v11 (pedido do dono): Ottz de volta, so Lucro Real. `processar-historico&conta=ottz` passou a ler a fila VIVA
//   view_devolucao_auto_candidatos_ottz (cancelados com NF da ACZ autorizada desde 10/08 — notas_cancelados — e
//   reembolsos ACEITOS da loja Shopee Ottz desde 10/08), sem a natureza no motor: a nf-devolucao v3.27 usa
//   "Devolução de Venda de Mercadoria - Lucro Real" por padrao na Ottz e recusa venda do Simples (`venda_simples`)
//   ou que nao e da ACZ (`nao_acz`) — esses viram estado final `fora_lucro_real`. Retenta emissao de qualquer caso.
// v10: nota criada cujos itens o Tiny trocou (kit desmembrado nos componentes; nf-devolucao v3.26 `itens_divergem`) vai
//   direto para `revisar` e NAO e emitida (o Tiny recusa: item sem chave da NF-e referenciada). ?modulo=recriar-kit
//   [&max=1][&dry=1][&order_sn=]: para as linhas `revisar` por kit da SVL cuja nota JA FOI EXCLUIDA no Tiny (GET 404),
//   apaga o espelho (devolucoes_svl_base) e a linha do motor — a venda volta a view e o cron 181 cria de novo. Nota que
//   ainda existe no Tiny nao e tocada.
// v9: processar-historico aceita &conta=ottz (serie 13, token da Ottz): so vendas com regime_venda = 'lucro_real'
//   (CST da propria nota no espelho fiscal) e emitente ACZ — venda do Simples devolvida hoje tomaria credito indevido
//   (a ACZ virou Lucro Real no Tiny em 10/08/2026) e as notas da Bumi/Jussara que vivem no Tiny da Ottz nao sao da ACZ.
//   Na Ottz a nota criada e EMITIDA na mesma rodada (nao ha espelho de devolucoes da Ottz para o `emitir` da SVL);
//   autorizada -> estado 'emitida'; recusa -> fica 'criada' com o motivo e e retentada 1 h depois (ate 3x); SEFAZ 656
//   = para a rodada e pausa 1 h (mesmo registro em debug_fulfillment da emissao da SVL).
// v8: ?modulo=processar-historico[&max=5][&dry=1][&desde=AAAA-MM-DD] — cria (Pendente) as devolucoes das vendas
//   HISTORICAS da SVL (view_devolucao_hist_candidatos: NF autorizada no Tiny SVL + pedido cancelado la + sem
//   devolucao), mais recentes primeiro, pela nf-devolucao?modulo=criar com id_nota_venda+pedido_svl_id (guard ao
//   vivo). Entram em devolucao_auto com caso 'historico_cancelado' e a emissao segue pelo `emitir` (cron 158).
// v7: ?modulo=varrer-historico&conta=svl|ottz [&orcamento=22][&tipo=pedidos|notas_s|notas_e]
//   inventario historico (so leitura no Tiny): pedidos cancelados, NF de saida e NF de devolucao
//   por janela (devolucao_hist_*), base da view_devolucao_hist_candidatos. Crons 175 (SVL) e 176 (Ottz, madrugada) — desligados em 19/nov (varredura concluida).
// v5: bloqueio da API v2 do Tiny (cod 6) vira COOLDOWN GLOBAL de 10 min — a
//   rodada inteira espera (antes so o pedido esperava e a rodada seguinte batia
//   na v2 com outro pedido, o que reinicia o bloqueio).
// v4: &orcamento=<seg> (default 22, teto 50) e max ate 10 — modo acelerado para
//   drenar backlog (~6 s por pedido). UM agendador so: dois motores ao mesmo
//   tempo podem pegar o mesmo pedido.
// v3: cancelado sem pedido na SVL apos 4 tentativas (~2 dias) = nunca faturado
//   -> sem_nf_venda (final); reembolso (pedido entregue teve NF) -> revisar.
// v2: espelhar NUNCA apaga chave ja conhecida (nota criada pela API v2 vem sem
//   observacoes; a v1 gravava null por cima) e busca a chave do clone em
//   devolucao_clonadas.refnfe quando o detalhe nao traz.
// Fase 1: conta SVL (Bumi Shopee + [SVLL] Mercado Livre). Decisao do dono:
//   cancelado com NF autorizada, falha de entrega, extravio, reembolso com
//   produto e reembolso so em dinheiro (Shopee ACCEPTED, na aprovacao).
// O motor CRIA a devolucao (Pendente) no Tiny SVL, chamando
// nf-devolucao?modulo=criar (guards, bridge, itens parciais, anti-duplicata).
// v6 (18/out/2026, decisao do dono — opcao B): o motor tambem EMITE. Antes a emissao
//   era so no clique da equipe e, de 01/10 a 18/10, 456 notas criadas ficaram
//   Pendentes (R$ 36 mil). ?modulo=emitir [&max=3][&dry=1]: as notas que o MOTOR criou
//   (devolucao_auto.estado = criada), ainda Pendentes no espelho, a mais ANTIGA primeiro,
//   pelo MESMO caminho do botao (nf-devolucao?modulo=emitir). 4 s entre uma e outra.
//   SEFAZ 656 (consumo indevido) = para a rodada e espera 60 min (insistir prolonga o
//   bloqueio) + aviso no Discord. Recusa da SEFAZ = a nota espera 12 h antes de nova
//   tentativa (avisa so na 1a vez). Nota com mais de 29 dias nao e emitida (a SEFAZ
//   recusa) — fica para o clone com data nova (aviso). Cada tentativa fica em
//   debug_fulfillment (modulo 'devolucao-auto-emitir', etapa = id da nota).
//
//  ?modulo=espelhar [&dias=15][&max_det=40]
//      lista as devolucoes (tipo E, serie 12) do Tiny SVL -> devolucoes_svl_base
//      e le a chave da venda referenciada (observacoes do detalhe) das que
//      ainda nao foram lidas. Sem isso o anti-duplicata nao enxerga as notas
//      que a equipe cria na mao.
//  ?modulo=processar [&max=3][&orcamento=22][&dry=1]
//      espelha o recente; se ainda ha nota do periodo sem chave lida, SO
//      enriquece (aguardando_espelho). Senao pega a fila
//      (view_devolucao_auto_candidatos_svl) e cria ate `max` devolucoes.
//      dry=1: chama o criar em simulacao e nao grava estado.
//  ?modulo=status  -> contagem por estado/caso
//  ?modulo=emitir [&max=3][&dry=1] -> emite as notas criadas pelo motor (v6)
// ============================================================================
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const TINY_API_HOST = "https://api.tiny.com.br/public-api/v3";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const SERIE_DEVOLUCAO_SVL = "12";
// devolucao de pedido desde 01/ago so pode ter sido criada a partir de 01/ago
const INICIO_ESPELHO = "2026-08-01";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function fixEnc(s: string | null | undefined): string {
  if (!s) return "";
  const str = String(s);
  if (!/[Â-Ã]/.test(str)) return str;
  try {
    const bytes = Uint8Array.from(str, (c) => c.charCodeAt(0) & 0xff);
    const dec = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return dec.length <= str.length ? dec : str;
  } catch { return str; }
}

function extrairChaveReferenciada(observacoes: string | null | undefined): string | null {
  if (!observacoes) return null;
  const m = String(observacoes).match(/referenciada:\s*([0-9]{44})/i) || String(observacoes).match(/([0-9]{44})/);
  return m ? m[1] : null;
}

async function tinyFetch(token: string, path: string): Promise<any> {
  for (let attempt = 0; attempt <= 3; attempt++) {
    const resp = await fetch(`${TINY_API_HOST}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    if (resp.ok) return await resp.json().catch(() => ({}));
    if (resp.status === 404) return null;
    if (resp.status === 429 || resp.status >= 500) { await sleep(Math.min(2000 * 2 ** attempt, 12000)); continue; }
    const t = await resp.text();
    throw new Error(`Tiny ${resp.status} em ${path}: ${t.substring(0, 160)}`);
  }
  throw new Error(`retries em ${path}`);
}

type SB = ReturnType<typeof createClient>;

/** Espelha as devolucoes da SVL e le as chaves referenciadas que faltam. */
async function espelhar(supabase: SB, token: string, dias: number, maxDet: number, orcamentoMs: number) {
  const inicio = Date.now();
  const dataInicial = new Date(Date.now() - dias * 86400000).toISOString().slice(0, 10);
  const dataFinal = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const linhas: any[] = [];
  let offset = 0, total = Infinity, paginas = 0;
  while (offset < total && paginas < 10 && Date.now() - inicio < orcamentoMs / 2) {
    const lista = await tinyFetch(token, `/notas?tipo=E&dataInicial=${dataInicial}&dataFinal=${dataFinal}&limit=100&offset=${offset}`);
    paginas++;
    const itens = lista?.itens || [];
    total = lista?.paginacao?.total ?? itens.length;
    for (const n of itens) {
      if (String(n.serie) !== SERIE_DEVOLUCAO_SVL) continue;
      const sit = String(n.situacao);
      linhas.push({
        id_nota: n.id, numero: n.numero, serie: n.serie,
        valor: n.valor != null ? Number(n.valor) : null,
        cliente_nome: fixEnc(n.cliente?.nome) || null,
        data_emissao: (n.dataEmissao && n.dataEmissao !== "0000-00-00") ? n.dataEmissao : null,
        situacao: sit, autorizada: sit === "6" || sit === "7",
        atualizado_em: new Date().toISOString(), verificado_em: new Date().toISOString(),
      });
    }
    offset += 100;
    if (itens.length < 100) break;
    await sleep(250);
  }
  // upsert sem tocar chave_referenciada / chave_lida_em (colunas ausentes)
  for (let i = 0; i < linhas.length; i += 200) {
    const { error } = await supabase.from("devolucoes_svl_base").upsert(linhas.slice(i, i + 200), { onConflict: "id_nota" });
    if (error) throw new Error(`upsert base: ${error.message}`);
  }

  // chaves: mais recentes primeiro (sao as que podem colidir com a fila)
  const { data: semChave, error: eSel } = await supabase.from("devolucoes_svl_base")
    .select("id_nota").is("chave_lida_em", null).gte("data_emissao", INICIO_ESPELHO)
    .order("data_emissao", { ascending: false }).limit(maxDet);
  if (eSel) throw new Error(`select base: ${eSel.message}`);
  let lidas = 0, comChave = 0;
  for (const r of (semChave || []) as any[]) {
    if (Date.now() - inicio > orcamentoMs) break;
    const det = await tinyFetch(token, `/notas/${r.id_nota}`);
    let chave = extrairChaveReferenciada(det?.observacoes);
    if (!chave) {
      // nota criada pela API v2 (clone) nao tem observacoes: a chave esta no registro do clone
      const { data: dc } = await supabase.from("devolucao_clonadas").select("refnfe")
        .eq("id_novo", r.id_nota).not("refnfe", "is", null).limit(1);
      chave = (dc as any[] | null)?.[0]?.refnfe ?? null;
    }
    await supabase.from("devolucoes_svl_base").update({
      chave_lida_em: new Date().toISOString(), ...(chave ? { chave_referenciada: chave } : {}),
    }).eq("id_nota", r.id_nota);
    lidas++; if (chave) comChave++;
    await sleep(250);
  }
  const { count: faltam } = await supabase.from("devolucoes_svl_base")
    .select("id_nota", { count: "exact", head: true }).is("chave_lida_em", null).gte("data_emissao", INICIO_ESPELHO);
  return { listadas: linhas.length, paginas, chaves_lidas: lidas, com_chave: comChave, faltam_ler: faltam ?? null, tempo_ms: Date.now() - inicio };
}

// ---------------------------------------------------------------- v6: emissao automatica
const LOG_EMISSAO = "devolucao-auto-emitir";
const IDADE_MAX_DIAS = 29; // a SEFAZ recusa a emissao direta de nota com mais de ~30 dias

async function avisarDiscord(payload: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/discord-notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${SRK}` },
      body: JSON.stringify({ canal: "devolucoes", rodape: "devolucao-auto · emitir", ...payload }),
    });
  } catch { /* melhor-esforco */ }
}

/** Emite ate `max` notas que o motor criou e seguem Pendentes, a mais antiga primeiro. */
async function emitirPendentes(supabase: SB, max: number, dry: boolean) {
  const inicio = Date.now();
  const agora = Date.now();
  // 1) SEFAZ 656 na ultima hora: nao toca em nada
  const { data: bloq } = await supabase.from("debug_fulfillment").select("criado_em")
    .eq("modulo", LOG_EMISSAO).eq("status_http", 429)
    .gt("criado_em", new Date(agora - 60 * 60000).toISOString()).limit(1);
  if ((bloq || []).length) return { pausado_656: true, desde: (bloq as any[])[0].criado_em, aviso: "SEFAZ bloqueou (656) ha menos de 1 h — rodada pulada" };

  // 2) notas criadas pelo motor
  const ids: number[] = [];
  for (let de = 0; de < 5000; de += 1000) {
    const { data, error } = await supabase.from("devolucao_auto").select("id_nota_devolucao")
      .eq("conta", "svl").eq("estado", "criada").not("id_nota_devolucao", "is", null).range(de, de + 999);
    if (error) throw new Error(`devolucao_auto: ${error.message}`);
    for (const r of (data || []) as any[]) ids.push(Number(r.id_nota_devolucao));
    if ((data || []).length < 1000) break;
  }
  // 3) as que seguem Pendentes no espelho
  const pend: any[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from("devolucoes_svl_base")
      .select("id_nota, numero, serie, valor, data_emissao, cliente_nome").in("id_nota", ids.slice(i, i + 200)).eq("situacao", "1");
    if (error) throw new Error(`espelho: ${error.message}`);
    pend.push(...((data || []) as any[]));
  }
  // 4) recusadas nas ultimas 12 h esperam; "ainda processando" (202) espera 1 h — nao reenviar
  //    nota que a SEFAZ ainda esta julgando
  const { data: recusas } = await supabase.from("debug_fulfillment").select("etapa, status_http, criado_em")
    .eq("modulo", LOG_EMISSAO).in("status_http", [409, 202]).gt("criado_em", new Date(agora - 12 * 3600000).toISOString());
  const esperando = new Set(((recusas || []) as any[])
    .filter((r) => r.status_http === 409 || Date.parse(r.criado_em) > agora - 3600000).map((r) => String(r.etapa)));
  const hoje = new Date(agora - 3 * 3600000).toISOString().slice(0, 10); // dia em Brasilia
  const limite = new Date(new Date(`${hoje}T00:00:00Z`).getTime() - IDADE_MAX_DIAS * 86400000).toISOString().slice(0, 10);
  const velhas = pend.filter((p) => p.data_emissao && p.data_emissao < limite);
  const fila = pend.filter((p) => !esperando.has(String(p.id_nota)) && !(p.data_emissao && p.data_emissao < limite))
    .sort((a, b) => String(a.data_emissao ?? "").localeCompare(String(b.data_emissao ?? "")) || Number(a.id_nota) - Number(b.id_nota));
  const resumo = { pendentes: pend.length, na_fila: fila.length, esperando_12h: pend.length - fila.length - velhas.length, velhas_para_clonar: velhas.length };
  if (dry) return { dry: true, ...resumo, proximas: fila.slice(0, max).map((p) => ({ id_nota: p.id_nota, numero: p.numero, data: p.data_emissao, valor: p.valor })) };

  // 5) emite pelo mesmo caminho do botao da tela
  const feitas: any[] = [];
  let parou656 = false;
  for (const p of fila.slice(0, max)) {
    if (Date.now() - inicio > 40000) break;
    let d: any = null; let http = 0;
    try {
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/nf-devolucao`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SRK}`, apikey: SRK },
        body: JSON.stringify({ modulo: "emitir", conta: "svl", id_nota: p.id_nota, confirmar: "1" }),
        signal: AbortSignal.timeout(45000),
      });
      http = resp.status;
      const txt = await resp.text();
      try { d = JSON.parse(txt); } catch { d = { erro: `${resp.status}: ${txt.slice(0, 200)}` }; }
    } catch (e) {
      d = { erro: (e as Error).message };
    }
    const autorizada = d?.autorizada === true;
    const consumo = d?.consumo_indevido === true;
    const status = autorizada ? 200 : consumo ? 429 : (d?.situacao && String(d.situacao) !== "1") || d?.erro || d?.motivo ? 409 : 202;
    await supabase.from("debug_fulfillment").insert({
      modulo: LOG_EMISSAO, etapa: String(p.id_nota), status_http: status,
      resultado: { numero: p.numero, serie: p.serie, valor: p.valor, data_emissao: p.data_emissao, http, resposta: d },
    });
    if (autorizada) {
      await supabase.from("devolucoes_svl_base").update({
        situacao: String(d.situacao ?? "6"), autorizada: true, chave_devolucao: d.chave_devolucao ?? null,
        emitida_via_app: true, atualizado_em: new Date().toISOString(),
      }).eq("id_nota", p.id_nota);
    } else if (consumo) {
      parou656 = true;
    } else if (status === 409 && !esperando.has(String(p.id_nota))) {
      const { count } = await supabase.from("debug_fulfillment").select("id", { count: "exact", head: true })
        .eq("modulo", LOG_EMISSAO).eq("etapa", String(p.id_nota)).eq("status_http", 409);
      if ((count ?? 0) <= 1) {
        await avisarDiscord({ nivel: "aviso", titulo: `NF de devolução SVL ${p.numero}/${p.serie} não autorizou`,
          descricao: `Valor R$ ${Number(p.valor ?? 0).toFixed(2)} · ${fixEnc(p.cliente_nome) || "—"}\n${String(d?.motivo || d?.erro || `situação ${d?.situacao ?? "?"}`).slice(0, 400)}\nNova tentativa em 12 h — conferir no Tiny SVL.` });
      }
    }
    feitas.push({ id_nota: p.id_nota, numero: p.numero, autorizada, consumo_indevido: consumo, situacao: d?.situacao ?? null, motivo: d?.motivo ?? d?.erro ?? null });
    if (parou656) break;
    await sleep(4000);
  }
  if (parou656) {
    await avisarDiscord({ nivel: "erro", titulo: "SEFAZ bloqueou a emissão das devoluções SVL (656 · Consumo Indevido)",
      descricao: `O robô pausou por 1 h e volta sozinho. Autorizadas nesta rodada: ${feitas.filter((f) => f.autorizada).length}. Pendentes: ${fila.length}.` });
  }
  if (velhas.length && new Date(agora).getUTCHours() === 12 && new Date(agora).getUTCMinutes() < 15) {
    await avisarDiscord({ nivel: "aviso", titulo: `${velhas.length} devolução(ões) SVL com mais de ${IDADE_MAX_DIAS} dias sem emitir`,
      descricao: "A SEFAZ recusa a emissão direta: refazer com data de hoje (clonar) na aba SVL de /devolucoes." });
  }
  return { ...resumo, emitidas: feitas.filter((f) => f.autorizada).length, pausado_656: parou656, feitas, tempo_ms: Date.now() - inicio };
}

// ---------------------------------------------------------------- v7: varredura historica (12/nov/2026)
// Inventario, so LEITURA no Tiny, por conta: pedidos cancelados, notas de saida e notas de devolucao
// (series 12 SVL / 13 Ottz), janela a janela (devolucao_hist_estado). A listagem /notas ja traz
// origem.id (pedido), chave e situacao — nao consulta pedido a pedido. Janela que o Tiny recusa por
// "consulta levou muito tempo" e dividida em dias. Resultado em view_devolucao_hist_candidatos.
const SERIES_DEVOLUCAO: Record<string, string> = { svl: "12", ottz: "13" };
const CNPJ_ACZ = "37393638000140"; // emitente das notas da Ottz (as da Bumi/Jussara tambem vivem no Tiny da Ottz)
const ORDEM_TIPO: Record<string, number> = { pedidos: 0, notas_s: 1, notas_e: 2 };
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

async function varrerHistorico(supabase: SB, conta: string, token: string, orcamentoMs: number, soTipo: string | null) {
  const inicio = Date.now();
  const out: any = { janelas: [] as any[], paginas: 0, pedidos: 0, notas: 0, divididas: 0, erros: [] as string[] };
  const serieDev = SERIES_DEVOLUCAO[conta];
  while (Date.now() - inicio < orcamentoMs) {
    // proxima janela: nao concluida, poucas tentativas; pedidos antes das notas; mais antiga primeiro
    let q = supabase.from("devolucao_hist_estado").select("*").eq("conta", conta).is("concluido_em", null).lt("tentativas", 4)
      .order("janela_de", { ascending: true }).limit(40);
    if (soTipo) q = q.eq("tipo", soTipo);
    const { data: cands, error: eSel } = await q;
    if (eSel) throw new Error(`estado: ${eSel.message}`);
    const lista = ((cands || []) as any[]).sort((a, b) => (ORDEM_TIPO[a.tipo] - ORDEM_TIPO[b.tipo]) || String(a.janela_de).localeCompare(String(b.janela_de)));
    const j = lista[0];
    if (!j) { out.concluido = true; break; }

    const tipo = String(j.tipo);
    const base = tipo === "pedidos"
      ? `/pedidos?situacao=2&dataInicial=${j.janela_de}&dataFinal=${j.janela_ate}&limit=100`
      : `/notas?tipo=${tipo === "notas_s" ? "S" : "E"}&dataInicial=${j.janela_de}&dataFinal=${j.janela_ate}&limit=100`;
    let offset = Number(j.lidos || 0);
    let total = Number.isFinite(Number(j.total_api)) && j.total_api != null ? Number(j.total_api) : Infinity;
    let paginas = Number(j.paginas || 0);
    const janela: any = { tipo, de: j.janela_de, ate: j.janela_ate, paginas: 0, linhas: 0 };
    try {
      while (offset < total && Date.now() - inicio < orcamentoMs) {
        const r = await tinyFetch(token, `${base}&offset=${offset}`);
        paginas++; janela.paginas++; out.paginas++;
        const itens: any[] = r?.itens || [];
        total = Number(r?.paginacao?.total ?? itens.length);
        if (tipo === "pedidos") {
          const linhas = itens.filter((p) => p?.id).map((p) => ({
            conta, tiny_pedido_id: Number(p.id), numero_pedido: p.numeroPedido != null ? Number(p.numeroPedido) : null,
            numero_ecommerce: String(p.ecommerce?.numeroPedidoEcommerce ?? "").trim() || null,
            canal: fixEnc(p.ecommerce?.nome) || null,
            data_pedido: p.dataCriacao && p.dataCriacao !== "0000-00-00" ? p.dataCriacao : null,
            valor: p.valor != null ? Number(p.valor) : null,
            cliente_nome: fixEnc(p.cliente?.nome) || null, situacao: p.situacao != null ? Number(p.situacao) : null,
            visto_em: new Date().toISOString(),
          }));
          if (linhas.length) {
            const { error } = await supabase.from("devolucao_hist_pedidos").upsert(linhas, { onConflict: "conta,tiny_pedido_id" });
            if (error) throw new Error(`upsert pedidos: ${error.message}`);
          }
          out.pedidos += linhas.length; janela.linhas += linhas.length;
        } else {
          const ehE = tipo === "notas_e";
          const linhas = itens
            .filter((n) => n?.id && (!ehE || String(n.serie) === serieDev)) // devolucao: so a serie da conta (a Ottz tem milhares de NF de entrada do Full/fornecedor)
            .map((n) => ({
              conta, id_nota: Number(n.id), tipo: ehE ? "E" : "S", serie: n.serie != null ? String(n.serie) : null,
              numero: n.numero != null ? String(n.numero) : null,
              chave: digits(n.chaveAcesso).length === 44 ? digits(n.chaveAcesso) : null,
              situacao: n.situacao != null ? String(n.situacao) : null,
              data_emissao: n.dataEmissao && n.dataEmissao !== "0000-00-00" ? n.dataEmissao : null,
              valor: n.valor != null ? Number(n.valor) : null,
              cpf_cnpj: digits(n.cliente?.cpfCnpj) || null, cliente_nome: fixEnc(n.cliente?.nome) || null,
              origem_pedido_id: n.origem?.id && String(n.origem?.tipo || "").toLowerCase() === "venda" ? Number(n.origem.id) : null,
              origem_tipo: n.origem?.tipo ?? null,
              numero_ecommerce: String(n.ecommerce?.numeroPedidoEcommerce ?? "").trim() || null,
              canal: fixEnc(n.ecommerce?.nome) || null,
              itens: (n.itens || []).map((i: any) => ({ codigo: i.codigo, qtd: i.quantidade, valor: i.valorTotal })),
              visto_em: new Date().toISOString(),
            }));
          if (linhas.length) {
            const { error } = await supabase.from("devolucao_hist_notas").upsert(linhas, { onConflict: "conta,id_nota" });
            if (error) throw new Error(`upsert notas: ${error.message}`);
          }
          out.notas += linhas.length; janela.linhas += linhas.length;
        }
        offset += itens.length;
        const fim = itens.length < 100 || offset >= total;
        await supabase.from("devolucao_hist_estado").update({
          total_api: Number.isFinite(total) ? total : null, lidos: offset, paginas, erro: null,
          concluido_em: fim ? new Date().toISOString() : null, atualizado_em: new Date().toISOString(),
        }).eq("conta", conta).eq("tipo", tipo).eq("janela_de", j.janela_de);
        if (fim) { janela.concluida = true; break; }
        await sleep(350);
      }
    } catch (e) {
      const msg = String((e as Error).message || e);
      const dias = Math.round((Date.parse(`${j.janela_ate}T00:00:00Z`) - Date.parse(`${j.janela_de}T00:00:00Z`)) / 86400000) + 1;
      if (/levou muito tempo/i.test(msg) && dias > 1) {
        // janela grande demais para o Tiny: vira janelas de 1 dia (ou metades)
        const passo = dias > 4 ? 1 : 1;
        const novas: any[] = [];
        for (let k = 0; k < dias; k += passo) {
          const de = new Date(Date.parse(`${j.janela_de}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10);
          const ate = new Date(Date.parse(`${j.janela_de}T00:00:00Z`) + Math.min(k + passo - 1, dias - 1) * 86400000).toISOString().slice(0, 10);
          novas.push({ conta, tipo, janela_de: de, janela_ate: ate });
        }
        await supabase.from("devolucao_hist_estado").delete().eq("conta", conta).eq("tipo", tipo).eq("janela_de", j.janela_de);
        const { error } = await supabase.from("devolucao_hist_estado").upsert(novas, { onConflict: "conta,tipo,janela_de", ignoreDuplicates: true });
        if (error) throw new Error(`dividir janela: ${error.message}`);
        out.divididas++; janela.dividida = novas.length;
      } else {
        await supabase.from("devolucao_hist_estado").update({
          erro: msg.slice(0, 300), tentativas: Number(j.tentativas || 0) + 1, atualizado_em: new Date().toISOString(),
        }).eq("conta", conta).eq("tipo", tipo).eq("janela_de", j.janela_de);
        janela.erro = msg.slice(0, 200); out.erros.push(`${tipo} ${j.janela_de}: ${msg.slice(0, 120)}`);
        out.janelas.push(janela);
        if (/Tiny 429|retries em/i.test(msg)) break; // limite do Tiny: encerra a rodada
        continue;
      }
    }
    out.janelas.push(janela);
  }
  const { count: faltam } = await supabase.from("devolucao_hist_estado").select("conta", { count: "exact", head: true })
    .eq("conta", conta).is("concluido_em", null).lt("tentativas", 4);
  return { ...out, janelas_faltam: faltam ?? null, tempo_ms: Date.now() - inicio };
}

/** Traduz a resposta do nf-devolucao?modulo=criar em estado do motor. */
function estadoDe(r: any, tentativas: number, caso: string): { estado: string; reagendarMin?: number; parar?: boolean } {
  const c = r?.codigo;
  if (c === "criada" && r?.ok) return { estado: "criada" };
  if (c === "ja_existe") return { estado: "ja_existe" };
  if (c === "sem_nf_venda") return { estado: "sem_nf_venda" };
  if (c === "venda_nao_autorizada") return { estado: "venda_nao_autorizada" };
  if (c === "nao_cancelado") return { estado: "nao_cancelado" };
  if (c === "venda_simples" || c === "nao_acz") return { estado: "fora_lucro_real" }; // v11
  if (c === "nota_nao_do_pedido") return { estado: "revisar" };
  if (c === "revisar_itens" || c === "itens_sem_ncm" || c === "sem_chave" || c === "sem_itens" || c === "sem_ordem") return { estado: "revisar" };
  if (c === "v2_bloqueada") return { estado: "pendente", reagendarMin: 10, parar: true };
  if (c === "sem_pedido_svl") {
    // pode nao ter sido faturado ainda na SVL: tenta de novo por ~2 dias
    if (tentativas < 4) return { estado: "sem_pedido_svl", reagendarMin: 12 * 60 };
    return caso.startsWith("reembolso") ? { estado: "revisar" } : { estado: "sem_nf_venda" };
  }
  return tentativas >= 5 ? { estado: "revisar" } : { estado: "erro", reagendarMin: 30 * Math.max(1, tentativas) };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!SUPABASE_URL || !SRK) return json({ erro: "secrets ausentes" }, 500);
  const supabase = createClient(SUPABASE_URL, SRK);
  const url = new URL(req.url);
  const modulo = url.searchParams.get("modulo") || "status";
  const conta = "svl";

  if (modulo === "sistema") {
    try {
      const inicio = Date.now();
      const dry = url.searchParams.get("dry") === "1";
      const max = Math.min(Math.max(parseInt(url.searchParams.get("max") || "2", 10), 1), 4);
      const { data: eSis } = await supabase.from("nfe_emitente").select("config").eq("apelido", "svl").maybeSingle();
      const ligada = (eSis as any)?.config?.devolucao_auto_ativo === true;
      if (!dry && !ligada) return json({ modulo, conta, ligada: false, aviso: "devolucao pelo sistema desligada (nfe_emitente.config.devolucao_auto_ativo)" });
      const { data: fila, error: eFila } = await supabase.from("devolucao_auto").select("order_sn, caso, tentativas")
        .eq("conta", conta).eq("estado", "nota_do_sistema").or(`proxima_em.is.null,proxima_em.lte.${new Date().toISOString()}`)
        .order("atualizado_em", { ascending: true }).limit(max);
      if (eFila) return json({ erro: `fila: ${eFila.message}` }, 500);
      const resultados: any[] = [];
      for (const f of (fila || []) as any[]) {
        if (Date.now() - inicio > 40000) break;
        let r: any = null;
        try {
          const resp = await fetch(`${SUPABASE_URL}/functions/v1/nfe-emissor?modulo=devolucao`, {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SRK}`, apikey: SRK },
            body: JSON.stringify({ pedido: f.order_sn, motivo: f.caso, confirmar: !dry, por: "automatico" }), signal: AbortSignal.timeout(55000),
          });
          const txt = await resp.text();
          try { r = JSON.parse(txt); } catch { r = { codigo: "erro_http", erro: `${resp.status}: ${txt.substring(0, 200)}` }; }
        } catch (e) { r = { codigo: "erro_http", erro: (e as Error).message }; }
        const cod = String(r?.codigo ?? (r?.previa ? "previa" : "erro"));
        resultados.push({ order_sn: f.order_sn, caso: f.caso, codigo: cod, numero: r?.numero ?? r?.nota?.numero ?? null, serie: r?.serie ?? r?.nota?.serie ?? null, v_nf: r?.v_nf ?? null, guard: r?.guard ?? null, erro: r?.erro ?? r?.xMotivo ?? null });
        if (dry) continue;
        const agora = new Date().toISOString(); const em = (min: number) => new Date(Date.now() + min * 60000).toISOString();
        const tent = Number(f.tentativas || 0) + 1;
        let upd: Record<string, unknown>;
        if (cod === "autorizada") {
          upd = { estado: "emitida", numero_nota: String(r.numero), proxima_em: null, itens_parcial: r.parcial === true, detalhe: `autorizada ${r.chave} (emissor do sistema, NF ${r.numero}/${r.serie}, ${r.guard ?? ""})` };
        } else if (cod === "ja_existe" && r?.nota?.estado === "autorizada") {
          upd = { estado: "emitida", numero_nota: String(r.nota.numero), proxima_em: null, detalhe: `autorizada ${r.nota.chave} (emissor do sistema, NF ${r.nota.numero}/${r.nota.serie})` };
        } else if (cod === "ja_existe" && r?.no_tiny) {
          upd = { estado: "ja_existe", proxima_em: null, detalhe: String(r.erro ?? "").slice(0, 300) };
        } else if (cod === "nao_cancelado") {
          upd = { estado: "nao_cancelado", proxima_em: null, detalhe: String(r.erro ?? "").slice(0, 300) };
        } else if (cod === "reembolso_parcial" || cod === "revisar_itens" || cod === "regime_nao_suportado" || cod === "canal_nao_suportado" || cod === "sem_nota_do_sistema") {
          upd = { estado: "revisar", proxima_em: null, detalhe: String(r.erro ?? cod).slice(0, 300) };
        } else if (cod === "rejeitada") {
          const msg = `a SEFAZ recusou a devolucao pelo sistema: ${r.cStat ?? ""} ${r.xMotivo ?? ""}`.slice(0, 300);
          upd = tent >= 3 ? { estado: "revisar", proxima_em: null, tentativas: tent, detalhe: msg } : { proxima_em: em(30), tentativas: tent, detalhe: msg + " — tenta de novo em 30 min" };
          if (tent === 1 || tent >= 3) await avisarDiscord({ nivel: "aviso", rodape: "devolucao-auto · sistema", titulo: `Devolução pelo sistema recusada (pedido ${f.order_sn})`, descricao: `${msg}\n${tent >= 3 ? "Parou de tentar: conferir em Devoluções › automação." : "Nova tentativa em 30 min."}` });
        } else {
          // sem resposta da SEFAZ, emissor ocupado, devolucao ainda em envio, erro passageiro: fica na fila
          const msg = String(r?.erro ?? cod).slice(0, 300);
          upd = tent >= 12 ? { estado: "revisar", proxima_em: null, tentativas: tent, detalhe: `sem conseguir emitir pelo sistema: ${msg}` } : { proxima_em: em(10), tentativas: tent, detalhe: `aguardando: ${msg}` };
        }
        await supabase.from("devolucao_auto").update({ ...upd, atualizado_em: agora }).eq("conta", conta).eq("order_sn", f.order_sn);
      }
      return json({ modulo, conta, dry, ligada, processados: resultados.length, resultados, tempo_ms: Date.now() - inicio });
    } catch (e) { return json({ erro: (e as Error).message }, 500); }
  }

  if (modulo === "status") {
    const { data, error } = await supabase.from("devolucao_auto").select("estado, caso").eq("conta", conta);
    if (error) return json({ erro: error.message }, 500);
    const por: Record<string, Record<string, number>> = {};
    for (const r of (data || []) as any[]) {
      por[r.estado] = por[r.estado] || {};
      por[r.estado][r.caso] = (por[r.estado][r.caso] || 0) + 1;
    }
    const { count: fila } = await supabase.from("view_devolucao_auto_candidatos_svl").select("order_sn", { count: "exact", head: true });
    const { count: faltam } = await supabase.from("devolucoes_svl_base")
      .select("id_nota", { count: "exact", head: true }).is("chave_lida_em", null).gte("data_emissao", INICIO_ESPELHO);
    return json({ modulo, conta, fila: fila ?? null, espelho_faltam_ler: faltam ?? null, por_estado: por });
  }

  if (modulo === "emitir") {
    try {
      const max = Math.min(Math.max(parseInt(url.searchParams.get("max") || "3", 10), 1), 6);
      return json({ modulo, conta, ...(await emitirPendentes(supabase, max, url.searchParams.get("dry") === "1")) });
    } catch (e) {
      return json({ erro: (e as Error).message }, 500);
    }
  }

  if (modulo === "varrer-historico") {
    const c = url.searchParams.get("conta") === "ottz" ? "ottz" : "svl";
    const { data: tk2 } = await supabase.from("oauth_tokens_tiny").select("access_token").eq("conta", c).limit(1).single();
    if (!tk2?.access_token) return json({ erro: `token Tiny ${c} ausente` }, 401);
    const orc = Math.min(Math.max(parseInt(url.searchParams.get("orcamento") || "22", 10), 5), 50) * 1000;
    const tipo = url.searchParams.get("tipo") || null;
    try {
      return json({ modulo, conta: c, ...(await varrerHistorico(supabase, c, tk2.access_token as string, orc, tipo)) });
    } catch (e) {
      return json({ erro: (e as Error).message }, 500);
    }
  }

  const { data: tk } = await supabase.from("oauth_tokens_tiny").select("access_token").eq("conta", conta).limit(1).single();
  const token = tk?.access_token as string | undefined;
  if (!token) return json({ erro: "token Tiny svl ausente" }, 401);

  try {
    if (modulo === "espelhar") {
      const dias = Math.min(parseInt(url.searchParams.get("dias") || "15", 10), 120);
      const maxDet = Math.min(parseInt(url.searchParams.get("max_det") || "40", 10), 120);
      return json({ modulo, conta, ...(await espelhar(supabase, token, dias, maxDet, 25000)) });
    }

    if (modulo === "processar-historico") {
      const inicio = Date.now();
      const dry = url.searchParams.get("dry") === "1";
      const max = Math.min(Math.max(parseInt(url.searchParams.get("max") || "5", 10), 1), 20);
      const orcamentoMs = Math.min(Math.max(parseInt(url.searchParams.get("orcamento") || "22", 10), 5), 50) * 1000;
      const desde = url.searchParams.get("desde") || null; // nao cria para venda emitida antes desta data
      // v9: conta do historico (svl = padrao; ottz = serie 13, token proprio, so vendas do Lucro Real da ACZ)
      const contaH = url.searchParams.get("conta") === "ottz" ? "ottz" : "svl";
      const serieH = SERIES_DEVOLUCAO[contaH];
      let tokenH = token;
      if (contaH !== conta) {
        const { data: tkH } = await supabase.from("oauth_tokens_tiny").select("access_token").eq("conta", contaH).limit(1).single();
        tokenH = tkH?.access_token as string | undefined;
        if (!tokenH) return json({ erro: `token Tiny ${contaH} ausente` }, 401);
      }
      const emitidasAgora: any[] = [];
      let pausado656 = false;

      // v9 (ottz): SEFAZ 656 na ultima hora = nao emite nada nesta rodada
      if (contaH === "ottz" && !dry) {
        const { data: bloq656 } = await supabase.from("debug_fulfillment").select("criado_em")
          .eq("modulo", LOG_EMISSAO).eq("status_http", 429).gt("criado_em", new Date(Date.now() - 60 * 60000).toISOString()).limit(1);
        if ((bloq656 || []).length) pausado656 = true;
      }
      const emitirOttz = async (idNota: number, orderSn: string, numero: string | null): Promise<"autorizada" | "recusada" | "656" | "processando"> => {
        let d: any = null; let http = 0;
        try {
          const resp = await fetch(`${SUPABASE_URL}/functions/v1/nf-devolucao`, {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SRK}`, apikey: SRK },
            body: JSON.stringify({ modulo: "emitir", conta: "ottz", id_nota: idNota, confirmar: "1" }), signal: AbortSignal.timeout(45000),
          });
          http = resp.status; const txt = await resp.text();
          try { d = JSON.parse(txt); } catch { d = { erro: `${resp.status}: ${txt.slice(0, 200)}` }; }
        } catch (e) { d = { erro: (e as Error).message }; }
        const autorizada = d?.autorizada === true || d?.ja_estava === true;
        const consumo = d?.consumo_indevido === true;
        const status = autorizada ? 200 : consumo ? 429 : (d?.situacao && String(d.situacao) !== "1") || d?.erro || d?.motivo ? 409 : 202;
        await supabase.from("debug_fulfillment").insert({ modulo: LOG_EMISSAO, etapa: String(idNota), status_http: status,
          resultado: { conta: "ottz", order_sn: orderSn, numero, http, resposta: d } });
        const agora = new Date().toISOString();
        if (autorizada) {
          await supabase.from("devolucao_auto").update({ estado: "emitida", detalhe: `autorizada ${d?.chave_devolucao ?? ""}`.trim(), atualizado_em: agora }).eq("conta", "ottz").eq("order_sn", orderSn);
          emitidasAgora.push({ order_sn: orderSn, numero, chave: d?.chave_devolucao ?? null });
          return "autorizada";
        }
        if (consumo) { pausado656 = true; return "656"; }
        await supabase.from("devolucao_auto").update({ detalhe: `emissao: ${String(d?.motivo || d?.erro || `situacao ${d?.situacao ?? "?"}`).slice(0, 400)}`, atualizado_em: agora }).eq("conta", "ottz").eq("order_sn", orderSn);
        return status === 409 ? "recusada" : "processando";
      };

      if (!dry) {
        const { data: bloq } = await supabase.from("devolucao_auto").select("order_sn, proxima_em")
          .eq("conta", contaH).eq("estado", "pendente").gt("proxima_em", new Date().toISOString()).limit(1);
        if ((bloq || []).length) {
          return json({ modulo, conta: contaH, cooldown_v2: true, ate: (bloq as any[])[0].proxima_em,
            aviso: "API v2 do Tiny bloqueada recentemente (cod 6) — rodada pulada para nao reiniciar o bloqueio" });
        }
        const dezMin = new Date(Date.now() - 10 * 60000).toISOString();
        await supabase.from("devolucao_auto").update({ estado: "revisar", detalhe: `rodada interrompida durante a criacao — conferir no Tiny ${contaH} se a nota foi criada`, atualizado_em: new Date().toISOString() })
          .eq("conta", contaH).eq("estado", "criando").lt("atualizado_em", dezMin);

        // v9 (ottz): retenta a emissao das criadas que ficaram Pendentes (recusa/processando), 1 h depois, ate 3 por rodada
        if (contaH === "ottz" && !pausado656) {
          const umaHora = new Date(Date.now() - 60 * 60000).toISOString();
          const { data: pend } = await supabase.from("devolucao_auto").select("order_sn, id_nota_devolucao, numero_nota, tentativas")
            .eq("conta", "ottz").eq("estado", "criada").not("id_nota_devolucao", "is", null)
            .lt("atualizado_em", umaHora).lt("tentativas", 4).order("atualizado_em", { ascending: true }).limit(3);
          for (const p of (pend || []) as any[]) {
            if (Date.now() - inicio > orcamentoMs - 8000 || pausado656) break;
            await supabase.from("devolucao_auto").update({ tentativas: Number(p.tentativas || 0) + 1 }).eq("conta", "ottz").eq("order_sn", p.order_sn);
            await emitirOttz(Number(p.id_nota_devolucao), String(p.order_sn), p.numero_nota);
            await sleep(3000);
          }
        }
      }

      // fila: candidatos historicos sem devolucao, cancelados na propria conta, ainda nao tocados pelo motor
      let cand: any[] | null = null; let eCand: any = null;
      if (contaH === "ottz") {
        // v11: fila VIVA da Ottz (cancelados + reembolsos aceitos, Lucro Real); a trava do regime fica na nf-devolucao
        let qo = supabase.from("view_devolucao_auto_candidatos_ottz")
          .select("order_sn, tiny_pedido_id, canal, caso, data_ref, id_nota_venda, tentativas")
          .not("tiny_pedido_id", "is", null).order("data_ref", { ascending: false }).limit(max * 6);
        if (desde) qo = qo.gte("data_ref", desde);
        const r = await qo; eCand = r.error;
        cand = ((r.data || []) as any[]).map((c) => ({ id_nota: c.id_nota_venda, numero: null, serie: null, data_emissao: c.data_ref, valor: null,
          canal: c.canal, numero_ecommerce: c.order_sn, origem_pedido_id: c.tiny_pedido_id, regime_venda: null, caso: c.caso, tentativas: c.tentativas }));
      } else {
        let q = supabase.from("view_devolucao_hist_candidatos")
          .select("id_nota, numero, serie, data_emissao, valor, canal, numero_ecommerce, origem_pedido_id, cliente_nome, regime_venda, emit_cnpj")
          .eq("conta", contaH).eq("devolucao", "nenhuma").eq("canc_conta", true)
          .not("numero_ecommerce", "is", null).not("origem_pedido_id", "is", null)
          .order("data_emissao", { ascending: false }).order("id_nota", { ascending: false }).limit(max * 6);
        if (desde) q = q.gte("data_emissao", desde);
        const r = await q; cand = r.data as any[]; eCand = r.error;
      }
      if (eCand) return json({ erro: `fila historica: ${eCand.message}` }, 500);
      const sns = ((cand || []) as any[]).map((c) => c.numero_ecommerce);
      const jaSet = new Set<string>();
      if (sns.length) {
        const { data: ja } = await supabase.from("devolucao_auto").select("order_sn").eq("conta", contaH).in("order_sn", sns);
        for (const r of (ja || []) as any[]) jaSet.add(String(r.order_sn));
      }
      const fila = ((cand || []) as any[]).filter((c) => contaH === "ottz" || !jaSet.has(String(c.numero_ecommerce))).slice(0, max); // v11: a view da Ottz ja deixa so o que pode (re)tentar

      const resultados: any[] = [];
      for (const f of fila) {
        if (Date.now() - inicio > orcamentoMs) break;
        const agora = new Date().toISOString();
        if (!dry) {
          const { error: eIns } = await supabase.from("devolucao_auto").upsert({
            conta: contaH, order_sn: f.numero_ecommerce, tiny_pedido_id: f.origem_pedido_id, canal: f.canal, caso: f.caso || "historico_cancelado",
            estado: "criando", tentativas: Number(f.tentativas || 0) + 1, atualizado_em: agora,
          }, { onConflict: "conta,order_sn" });
          if (eIns) { resultados.push({ order_sn: f.numero_ecommerce, erro: eIns.message }); continue; }
        }
        const qs = new URLSearchParams({ modulo: "criar", conta: contaH, pedido_id: String(f.origem_pedido_id), serie: serieH });
        if (f.id_nota) qs.set("id_nota_venda", String(f.id_nota)); // v11: reembolso da Ottz vem sem nota — a nf-devolucao pega a do pedido
        if (!dry) qs.set("confirmar", "1");
        let r: any = null;
        try {
          const resp = await fetch(`${SUPABASE_URL}/functions/v1/nf-devolucao?${qs}`, {
            headers: { Authorization: `Bearer ${SRK}`, apikey: SRK },
            signal: AbortSignal.timeout(45000),
          });
          const txt = await resp.text();
          try { r = JSON.parse(txt); } catch { r = { codigo: "erro_http", erro: `${resp.status}: ${txt.substring(0, 200)}` }; }
        } catch (e) {
          r = { codigo: "erro_http", erro: (e as Error).message };
        }
        const res: any = {
          order_sn: f.numero_ecommerce, nota_venda: f.numero, serie_venda: f.serie, data_venda: f.data_emissao, valor: f.valor, canal: f.canal, regime_venda: f.regime_venda,
          codigo: r?.codigo ?? null, ok: r?.ok ?? null, dry: r?.dry ?? false, guard: r?.guard ?? null, bridge: r?.bridge ?? null, natureza: r?.natureza ?? null,
          registro: r?.registro ?? null, existente: r?.existente ?? null, erro: r?.erro ?? null,
          itens: dry ? (r?.payload?.nota_fiscal?.itens || []).map((x: any) => `${x.item.codigo} x${x.item.quantidade}`) : undefined,
        };
        resultados.push(res);
        if (dry) continue;

        const st = estadoDe(r, Number(f.tentativas || 0) + 1, f.caso || "historico_cancelado");
        const upd: Record<string, unknown> = {
          estado: st.estado === "erro" && contaH !== "ottz" ? "revisar" : st.estado, // historico SVL: erro vai para revisao; Ottz (v11) retenta pelo reagendamento
          chave_venda: r?.chave_referenciada ?? null,
          detalhe: (r?.erro || r?.guard || null)?.toString().slice(0, 500) ?? null,
          proxima_em: st.reagendarMin ? new Date(Date.now() + st.reagendarMin * 60000).toISOString() : null,
          atualizado_em: new Date().toISOString(),
        };
        if (st.estado === "criada") {
          upd.id_nota_devolucao = r?.registro?.id ? Number(r.registro.id) : null;
          upd.numero_nota = r?.registro?.numero ?? null;
          if (r?.itens_divergem) { upd.estado = "revisar"; upd.detalhe = `Tiny desmembrou o KIT ao incluir: devolucao ficou com ${(r?.itens_criados || []).join(", ")} e a venda tem ${(r?.itens_enviados || []).join(", ")} — a emissao seria recusada (item sem chave da NF-e referenciada). Excluir a nota no Tiny e recriar (modulo recriar-kit).`; res.kit_desmembrado = true; } // v10
        } else if (st.estado === "ja_existe") {
          upd.id_nota_devolucao = r?.existente?.id_nota ? Number(r.existente.id_nota) : null;
          upd.numero_nota = r?.existente?.numero ?? null;
        }
        if (st.parar) upd.tentativas = 0; // bloqueio da v2 nao conta tentativa
        await supabase.from("devolucao_auto").update(upd).eq("conta", contaH).eq("order_sn", f.numero_ecommerce);
        if (st.parar) break;
        // v9 (ottz): emite na mesma rodada, logo depois de criar
        if (contaH === "ottz" && st.estado === "criada" && upd.estado !== "revisar" && upd.id_nota_devolucao && !pausado656 && Date.now() - inicio < orcamentoMs - 6000) {
          await sleep(1500);
          res.emissao = await emitirOttz(Number(upd.id_nota_devolucao), String(f.numero_ecommerce), (upd.numero_nota as string) ?? null);
          if (pausado656) break;
        }
        await sleep(1500); // v2 do Tiny: 60 req/min nesta conta
      }
      if (pausado656 && !dry) {
        await avisarDiscord({ nivel: "erro", titulo: "SEFAZ bloqueou a emissão das devoluções da Ottz (656 · Consumo Indevido)",
          descricao: `O robô do histórico pausou por 1 h e volta sozinho. Autorizadas nesta rodada: ${emitidasAgora.length}.` });
      }
      const qF = contaH === "ottz"
        ? supabase.from("view_devolucao_auto_candidatos_ottz").select("order_sn", { count: "exact", head: true })
        : supabase.from("view_devolucao_hist_candidatos").select("id_nota", { count: "exact", head: true })
            .eq("conta", contaH).eq("devolucao", "nenhuma").eq("canc_conta", true);
      const { count: faltam } = await qF;
      return json({ modulo, conta: contaH, dry, desde, processados: resultados.length, criadas: resultados.filter((x) => x.codigo === "criada" && x.ok).length,
        emitidas: emitidasAgora.length, pausado_656: pausado656, candidatos_restantes_na_view: faltam ?? null, resultados, tempo_ms: Date.now() - inicio });
    }

    if (modulo === "recriar-kit") {
      // v10: so SVL. Linha do motor em 'revisar' por kit desmembrado cuja nota JA NAO EXISTE no Tiny (excluida na tela):
      // apaga o espelho e a linha, para a venda voltar a fila (view_devolucao_hist_candidatos -> cron 181).
      const inicio = Date.now();
      const dry = url.searchParams.get("dry") === "1";
      const max = Math.min(Math.max(parseInt(url.searchParams.get("max") || "1", 10), 1), 50);
      const soSn = url.searchParams.get("order_sn");
      let q = supabase.from("devolucao_auto").select("order_sn, id_nota_devolucao, numero_nota, chave_venda, detalhe")
        .eq("conta", conta).eq("estado", "revisar").not("id_nota_devolucao", "is", null)
        .or("detalhe.ilike.%kit%,detalhe.ilike.%chave da NF-e referenciada%").order("atualizado_em", { ascending: true }).limit(max);
      if (soSn) q = q.eq("order_sn", soSn);
      const { data: linhas, error: eL } = await q;
      if (eL) return json({ erro: eL.message }, 500);
      const resultados: any[] = [];
      for (const l of (linhas || []) as any[]) {
        if (Date.now() - inicio > 22000) break;
        const idNota = Number(l.id_nota_devolucao);
        const det = await tinyFetch(token, `/notas/${idNota}`); // null = 404 = excluida
        const existe = !!det;
        const situacao = det?.situacao != null ? String(det.situacao) : null;
        const r: any = { order_sn: l.order_sn, numero_nota: l.numero_nota, id_nota: idNota, existe_no_tiny: existe, situacao, acao: "nenhuma" };
        if (!existe) {
          if (dry) r.acao = "apagaria espelho + linha do motor (dry)";
          else {
            await supabase.from("devolucoes_svl_base").delete().eq("id_nota", idNota);
            await supabase.from("devolucao_auto").delete().eq("conta", conta).eq("order_sn", l.order_sn);
            r.acao = "espelho e linha apagados: a venda volta a fila do cron 181";
          }
        } else r.acao = `nota ainda existe no Tiny (situacao ${situacao}) — excluir na tela antes`;
        resultados.push(r);
        await sleep(300);
      }
      return json({ modulo, conta, dry, max, processados: resultados.length, resultados, tempo_ms: Date.now() - inicio });
    }

    if (modulo === "processar") {
      const inicio = Date.now();
      const dry = url.searchParams.get("dry") === "1";
      const max = Math.min(Math.max(parseInt(url.searchParams.get("max") || "3", 10), 1), 10);
      const orcamentoMs = Math.min(Math.max(parseInt(url.searchParams.get("orcamento") || "22", 10), 5), 50) * 1000;

      // 1) espelho recente + chaves que faltam
      const esp = await espelhar(supabase, token, 4, 20, 10000);
      if ((esp.faltam_ler ?? 1) > 0) {
        return json({ modulo, conta, aguardando_espelho: true, espelho: esp,
          aviso: "ainda ha devolucoes da SVL sem a chave da venda lida — nao crio nada ate o espelho completar (anti-duplicata)" });
      }

      // 1b) v2 do Tiny em cooldown (cod 6): nao toca em nada ate passar
      if (!dry) {
        const { data: bloq } = await supabase.from("devolucao_auto").select("order_sn, proxima_em")
          .eq("conta", conta).eq("estado", "pendente").gt("proxima_em", new Date().toISOString()).limit(1);
        if ((bloq || []).length) {
          return json({ modulo, conta, cooldown_v2: true, ate: (bloq as any[])[0].proxima_em,
            aviso: "API v2 do Tiny bloqueada recentemente (cod 6) — rodada pulada para nao reiniciar o bloqueio" });
        }
      }

      // 2) rodada anterior que morreu no meio: nao retenta, manda para revisao humana
      const dezMin = new Date(Date.now() - 10 * 60000).toISOString();
      await supabase.from("devolucao_auto").update({ estado: "revisar", detalhe: "rodada interrompida durante a criacao — conferir no Tiny SVL se a nota foi criada", atualizado_em: new Date().toISOString() })
        .eq("conta", conta).eq("estado", "criando").lt("atualizado_em", dezMin);

      // 3) fila
      const { data: fila, error: eFila } = await supabase.from("view_devolucao_auto_candidatos_svl")
        .select("order_sn, tiny_pedido_id, canal, caso, tentativas").order("data_pedido", { ascending: true }).limit(max);
      if (eFila) return json({ erro: `fila: ${eFila.message}` }, 500);

      // v12: vendas com nota do SISTEMA (sem a leitura, nao segue: mandaria ao Tiny uma venda que nao tem nota la)
      const refsFila = ((fila || []) as any[]).map((f) => String(f.order_sn));
      const notasApp = new Map<string, any>();
      if (refsFila.length) {
        const { data: nApp, error: eApp } = await supabase.from("nfe_emissao").select("pedido_ref, numero, serie, chave, estado")
          .eq("ambiente", 1).eq("operacao", "venda").in("pedido_ref", refsFila).in("estado", ["autorizada", "enviando", "incerto"]);
        if (eApp) return json({ erro: `notas do sistema: ${eApp.message}` }, 500);
        for (const n of (nApp || []) as any[]) notasApp.set(String(n.pedido_ref), n);
      }

      const resultados: any[] = [];
      for (const f of (fila || []) as any[]) {
        if (Date.now() - inicio > orcamentoMs) break;
        const tent = (f.tentativas || 0) + 1;
        const agora = new Date().toISOString();
        const nApp = notasApp.get(String(f.order_sn));
        if (nApp) {
          const autorizada = nApp.estado === "autorizada";
          resultados.push({ order_sn: f.order_sn, caso: f.caso, codigo: autorizada ? "nota_do_sistema" : "nota_do_sistema_em_envio", nota_venda: `${nApp.numero}/${nApp.serie}`, dry });
          if (!dry) {
            await supabase.from("devolucao_auto").upsert({
              conta, order_sn: f.order_sn, tiny_pedido_id: f.tiny_pedido_id, canal: f.canal, caso: f.caso, tentativas: tent, atualizado_em: agora,
              chave_venda: nApp.chave ?? null,
              // nota ainda em envio/incerta: volta em 30 min (estado que a view relê, sem acionar a pausa da v2)
              estado: autorizada ? "nota_do_sistema" : "sem_pedido_svl",
              proxima_em: autorizada ? null : new Date(Date.now() + 30 * 60000).toISOString(),
              detalhe: autorizada
                ? `venda com nota emitida pelo sistema (NF ${nApp.numero}/${nApp.serie}): a devolucao sai pelo emissor do sistema — aguardando essa rotina`
                : `nota do sistema ${nApp.numero}/${nApp.serie} ainda sem resposta da SEFAZ: confere de novo em 30 min`,
            }, { onConflict: "conta,order_sn" });
          }
          continue;
        }
        if (!dry) {
          const { error: eIns } = await supabase.from("devolucao_auto").upsert({
            conta, order_sn: f.order_sn, tiny_pedido_id: f.tiny_pedido_id, canal: f.canal, caso: f.caso,
            estado: "criando", tentativas: tent, atualizado_em: agora,
          }, { onConflict: "conta,order_sn" });
          if (eIns) { resultados.push({ order_sn: f.order_sn, erro: eIns.message }); continue; }
        }
        const qs = new URLSearchParams({ modulo: "criar", conta, tiny_pedido_id: String(f.tiny_pedido_id), serie: SERIE_DEVOLUCAO_SVL });
        if (!dry) qs.set("confirmar", "1");
        let r: any = null;
        try {
          const resp = await fetch(`${SUPABASE_URL}/functions/v1/nf-devolucao?${qs}`, {
            headers: { Authorization: `Bearer ${SRK}`, apikey: SRK },
            signal: AbortSignal.timeout(45000),
          });
          const txt = await resp.text();
          try { r = JSON.parse(txt); } catch { r = { codigo: "erro_http", erro: `${resp.status}: ${txt.substring(0, 200)}` }; }
        } catch (e) {
          r = { codigo: "erro_http", erro: (e as Error).message };
        }
        const res = {
          order_sn: f.order_sn, caso: f.caso, codigo: r?.codigo ?? null, ok: r?.ok ?? null, dry: r?.dry ?? false,
          guard: r?.guard ?? null, itens_parcial: r?.itens_parcial ?? null, nota_venda: r?.nota_venda_numero ?? null,
          registro: r?.registro ?? null, existente: r?.existente ?? null, erro: r?.erro ?? null,
          itens: dry ? (r?.payload?.nota_fiscal?.itens || []).map((x: any) => `${x.item.codigo} x${x.item.quantidade}`) : undefined,
        };
        resultados.push(res);
        if (dry) continue;

        const st = estadoDe(r, tent, f.caso);
        const upd: Record<string, unknown> = {
          estado: st.estado,
          chave_venda: r?.chave_referenciada ?? null,
          detalhe: (r?.erro || r?.guard || null)?.toString().slice(0, 500) ?? null,
          itens_parcial: r?.itens_parcial ?? null,
          proxima_em: st.reagendarMin ? new Date(Date.now() + st.reagendarMin * 60000).toISOString() : null,
          atualizado_em: new Date().toISOString(),
        };
        if (st.estado === "criada") {
          upd.id_nota_devolucao = r?.registro?.id ? Number(r.registro.id) : null;
          upd.numero_nota = r?.registro?.numero ?? null;
          if (r?.itens_divergem) { upd.estado = "revisar"; upd.detalhe = `Tiny desmembrou o KIT ao incluir: devolucao ficou com ${(r?.itens_criados || []).join(", ")} e a venda tem ${(r?.itens_enviados || []).join(", ")} — a emissao seria recusada (item sem chave da NF-e referenciada). Excluir a nota no Tiny e recriar (modulo recriar-kit).`; (res as any).kit_desmembrado = true; } // v10
        } else if (st.estado === "ja_existe") {
          upd.id_nota_devolucao = r?.existente?.id_nota ? Number(r.existente.id_nota) : null;
          upd.numero_nota = r?.existente?.numero ?? null;
        }
        if (st.parar) upd.tentativas = tent - 1; // bloqueio da v2 nao conta tentativa
        await supabase.from("devolucao_auto").update(upd).eq("conta", conta).eq("order_sn", f.order_sn);
        if (st.parar) break;
        await sleep(1500); // v2 do Tiny: 60 req/min nesta conta
      }
      return json({ modulo, conta, dry, espelho: esp, processados: resultados.length, resultados, tempo_ms: Date.now() - inicio });
    }

    return json({ erro: `modulo ${modulo} desconhecido`, modulos: ["status", "espelhar", "processar", "sistema", "processar-historico", "emitir", "varrer-historico", "recriar-kit"] }, 400);
  } catch (e) {
    return json({ erro: (e as Error).message }, 500);
  }
});
