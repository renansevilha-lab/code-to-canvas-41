// ============================================================================
// Edge Function: estoque v2 (02/dez/2026, pedido do dono)
// ----------------------------------------------------------------------------
// BAIXA DE ESTOQUE DOS PEDIDOS FATURADOS PELO SISTEMA. A nota desses pedidos sai do app (nfe-emissor), então o Tiny
// nunca "fatura" o pedido: ele fica reservado (aprovado / preparando envio) e o saldo nunca baixa. Enquanto o estoque
// ainda é o do Tiny, esta rotina lança a saída lá, 1× por dia, em massa:
//   para cada nota de VENDA autorizada pelo app que ainda não teve baixa → POST /pedidos/{id}/lancar-estoque no pedido
//   do Tiny da Ottz (o próprio Tiny baixa o saldo do depósito do pedido, solta a reserva e abre os kits).
// Regras:
//   - uma baixa por nota: o estado fica em nfe_emissao.dados.estoque ({estado: enviando|ok|erro|incerto|pulado, …});
//     "enviando" é gravado ANTES da chamada; resposta que não chegou = "incerto" e NÃO é repetida sozinha;
//   - pedido cancelado no Tiny = "pulado" (nada a baixar) e vai para o aviso (a nota precisa ser cancelada/devolvida);
//   - 429 do Tiny = nada foi processado: para a rodada e continua na próxima; erro do Tiny = até 3 tentativas (1 por rodada).
//   ?modulo=previa            → só leitura: o que falta baixar (por pedido e por SKU)
//   ?modulo=baixar[&max=N]    → executa (cron 1×/dia à noite, em várias chamadas de ~40 s até zerar)
//   ?modulo=saldo&sku=X       → só leitura: saldo, reservado e disponível do produto no Tiny, ao vivo
//   - o Tiny RECUSA lançar pelo pedido quando ele tem nota gerada lá ("pedido com nota fiscal gerada", mesmo cancelada):
//     vira "conferir" (não repete sozinho) — a API do Tiny não mostra o extrato, então não dá para saber se aquela nota
//     já baixou o estoque; uma pessoa confere no extrato do produto e escolhe na tela.
//   &fim=1 no baixar          → última chamada da noite: se sobrou nota sem baixa, avisa no Discord
// Chave publicável aceita em previa/baixar/saldo: só executam a regra fixa acima.
// Com LOGIN (módulo galpao ou financeiro), POST com JSON {modulo, id, confirmar: true}:
//   manual     → saída manual (tipo S) no depósito Geral, item a item, para UMA nota em conferir/erro/incerto
//   resolver   → marca a nota como resolvida à mão (o estoque já tinha saído / foi lançado no Tiny por fora)
//   reabrir    → devolve a nota para a fila da noite (só de conferir/erro/incerto/pulado)
// ============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const TINY = Deno.env.get("TINY_API_HOST") || "https://api.tiny.com.br/public-api/v3";
const ORCAMENTO_MS = 40_000;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tokenOttz(): Promise<string> {
  for (let t = 0; t < 3; t++) {
    const { data } = await db.from("oauth_tokens_tiny").select("access_token").eq("conta", "ottz").order("atualizado_em", { ascending: false }).limit(1).maybeSingle();
    if (data?.access_token) return String(data.access_token);
    await pausa(800);
  }
  throw new Error("token do Tiny (conta ottz) não encontrado");
}
async function tiny(token: string, metodo: "GET" | "POST", caminho: string, corpo?: unknown): Promise<{ status: number; body: any }> {
  // GET repete no 429; POST não repete aqui (quem chama decide: 429 = nada processado)
  for (let t = 0; ; t++) {
    const r = await fetch(TINY + caminho, {
      method: metodo, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 429 && metodo === "GET" && t < 2) { await pausa(2500 * (t + 1)); continue; }
    const txt = await r.text(); let body: any = null; try { body = txt ? JSON.parse(txt) : null; } catch { body = { texto: txt.slice(0, 300) }; }
    return { status: r.status, body };
  }
}
const erroTiny = (b: any) => [b?.mensagem, ...((b?.detalhes ?? []) as any[]).map((d) => `${d.campo ?? ""}: ${d.mensagem ?? d}`)].filter(Boolean).join(" · ").slice(0, 300);

type Nota = { id: string; numero: number; serie: number; pedido_ref: string; dados: any; autorizada_em: string | null };
/** notas de venda autorizadas pelo app que ainda não tiveram baixa (ou que deram erro e ainda podem tentar) */
async function pendentes(): Promise<Nota[]> {
  const base = () => db.from("nfe_emissao").select("id, numero, serie, pedido_ref, dados, autorizada_em").eq("ambiente", 1).eq("operacao", "venda").eq("estado", "autorizada");
  const a = await base().is("dados->estoque", null).order("numero").limit(600);
  if (a.error) throw new Error("não li as notas: " + a.error.message);
  const b = await base().eq("dados->estoque->>estado", "erro").order("numero").limit(200);
  if (b.error) throw new Error("não li as notas com erro: " + b.error.message);
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  // erro: no máximo 3 tentativas, uma por dia
  const retentar = ((b.data ?? []) as Nota[]).filter((n) => Number(n.dados?.estoque?.tentativas ?? 0) < 3 && String(n.dados?.estoque?.em ?? "").slice(0, 10) < hoje);
  return [...((a.data ?? []) as Nota[]), ...retentar];
}
async function gravar(n: Nota, estoque: Record<string, unknown> | null) {
  // relê os dados para não passar por cima do que outra rotina gravou (ex.: dados.shopee)
  const { data } = await db.from("nfe_emissao").select("dados").eq("id", n.id).single();
  const novo: Record<string, unknown> = { ...((data?.dados ?? n.dados ?? {}) as object) };
  if (estoque) novo.estoque = estoque; else delete novo.estoque; // null = volta para a fila (nada foi feito)
  const { error } = await db.from("nfe_emissao").update({ dados: novo }).eq("id", n.id);
  if (error) throw new Error("não gravei o estado da baixa: " + error.message);
}
/** pedido do Tiny da Ottz daquela venda (a nota pode ter sido montada pela cópia do Tiny da SVL) */
async function pedidosOttz(notas: Nota[]): Promise<Map<string, number>> {
  const refs = notas.map((n) => n.pedido_ref);
  const m = new Map<string, number>();
  for (let i = 0; i < refs.length; i += 200) {
    const { data, error } = await db.from("pedidos_tiny").select("numero_ecommerce, tiny_pedido_id").in("numero_ecommerce", refs.slice(i, i + 200));
    if (error) throw new Error("não li o espelho do Tiny: " + error.message);
    for (const p of (data ?? []) as any[]) if (p.tiny_pedido_id) m.set(String(p.numero_ecommerce), Number(p.tiny_pedido_id));
  }
  for (const n of notas) if (!m.has(n.pedido_ref) && n.dados?.conta === "ottz" && n.dados?.tiny_pedido_id) m.set(n.pedido_ref, Number(n.dados.tiny_pedido_id));
  return m;
}
const GERAL = 604130012;
const agoraBRT = () => new Date(Date.now() - 3 * 3600_000).toISOString().replace("T", " ").slice(0, 19);
/** Saída manual (tipo S) no depósito Geral, item a item. Item já lançado não repete. */
async function saidaManual(token: string, n: Nota, jaFeitos: any[]): Promise<{ ok: boolean; itens: any[]; detalhe: string | null }> {
  const itens = ((n.dados?.itens ?? []) as any[]).filter((i) => Number(i.qtd) > 0);
  if (!itens.length) return { ok: false, itens: jaFeitos, detalhe: "a nota não tem os itens guardados" };
  const { data: ps } = await db.from("produtos").select("sku, id_tiny, custo").in("sku", itens.map((i) => String(i.sku)));
  const prod = new Map(((ps ?? []) as any[]).map((p) => [String(p.sku), p]));
  const feitos = [...jaFeitos];
  for (const i of itens) {
    const sku = String(i.sku);
    if (feitos.some((x) => x.sku === sku && x.ok)) continue;
    const p = prod.get(sku);
    if (!p?.id_tiny) return { ok: false, itens: feitos, detalhe: `produto ${sku} sem cadastro no Tiny` };
    const corpo = { deposito: { id: GERAL }, tipo: "S", data: agoraBRT(), quantidade: Number(i.qtd), precoUnitario: Math.round(Number(p.custo ?? 0) * 10000) / 10000,
      observacoes: `Venda ${n.pedido_ref} - NF ${n.numero}/${n.serie} emitida pelo sistema` };
    const r = await tiny(token, "POST", `/estoque/${p.id_tiny}`, corpo);
    if (r.status < 200 || r.status >= 300) return { ok: false, itens: feitos, detalhe: `${sku}: ${erroTiny(r.body) || "o Tiny respondeu " + r.status}` };
    feitos.push({ sku, qtd: Number(i.qtd), ok: true, id_lancamento: r.body?.idLancamento ?? null });
    await pausa(500);
  }
  return { ok: true, itens: feitos, detalhe: null };
}
async function usuario(req: Request): Promise<{ ok: boolean; nome?: string; erro?: string; status?: number }> {
  const auth = req.headers.get("Authorization") ?? "";
  const c = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: quem } = await c.auth.getUser();
  if (!quem?.user) return { ok: false, erro: "faça login", status: 401 };
  const [g, fi] = await Promise.all([c.rpc("tem_modulo", { p_modulo: "galpao" }), c.rpc("tem_modulo", { p_modulo: "financeiro" })]);
  if (g.data !== true && fi.data !== true) return { ok: false, erro: "sem permissão (módulo galpão ou financeiro)", status: 403 };
  const { data: perfil } = await db.from("perfis_usuario").select("nome").eq("user_id", quem.user.id).maybeSingle();
  return { ok: true, nome: String(perfil?.nome ?? quem.user.email ?? "usuário") };
}
function porSku(notas: Nota[]) {
  const m = new Map<string, { sku: string; nome: string; unidades: number; pedidos: number }>();
  for (const n of notas) for (const i of (n.dados?.itens ?? []) as any[]) {
    const x = m.get(String(i.sku)) ?? { sku: String(i.sku), nome: String(i.nome ?? ""), unidades: 0, pedidos: 0 };
    x.unidades += Number(i.qtd ?? 0); x.pedidos++; m.set(x.sku, x);
  }
  return [...m.values()].sort((a, b) => b.unidades - a.unidades);
}
async function avisar(titulo: string, linhas: string[], nivel: "ok" | "aviso") {
  try {
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/discord-notify`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
      body: JSON.stringify({ canal: "estoque", nivel, titulo, descricao: linhas.join("\n").slice(0, 3900), rodape: "estoque · baixa dos pedidos faturados pelo sistema" }),
    });
  } catch { /* melhor-esforço */ }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url); const inicio = Date.now();
  let corpoReq: Record<string, unknown> = {};
  if (req.method === "POST") { try { corpoReq = (await req.json()) ?? {}; } catch { corpoReq = {}; } }
  const modulo = String(corpoReq.modulo ?? u.searchParams.get("modulo") ?? "previa");
  try {
    if (modulo === "saldo") {
      const sku = (u.searchParams.get("sku") ?? "").trim();
      const { data: p } = await db.from("produtos").select("sku, id_tiny, nome").eq("sku", sku).maybeSingle();
      if (!p?.id_tiny) return json({ ok: false, erro: "produto sem cadastro no Tiny" }, 404);
      const r = await tiny(await tokenOttz(), "GET", `/estoque/${p.id_tiny}`);
      if (r.status !== 200) return json({ ok: false, erro: `o Tiny respondeu ${r.status}` }, 502);
      return json({ ok: true, sku, nome: p.nome, saldo: r.body?.saldo, reservado: r.body?.reservado, disponivel: r.body?.disponivel,
        depositos: ((r.body?.depositos ?? []) as any[]).map((d) => ({ nome: d.nome, saldo: d.saldo, reservado: d.reservado, disponivel: d.disponivel })) });
    }
    if (modulo === "lista") {
      // tela de Estoque › Baixas das vendas: notas de venda do sistema com o estado da baixa no Tiny
      const q = await usuario(req); if (!q.ok) return json({ ok: false, erro: q.erro }, q.status ?? 401);
      const dias = Math.min(Math.max(Number(corpoReq.dias ?? u.searchParams.get("dias") ?? 15) || 15, 1), 90);
      const desde = new Date(Date.now() - dias * 86400_000).toISOString();
      const { data, error } = await db.from("nfe_emissao").select("id, numero, serie, pedido_ref, canal, v_nf, autorizada_em, dados")
        .eq("ambiente", 1).eq("operacao", "venda").eq("estado", "autorizada").gte("autorizada_em", desde).order("numero", { ascending: false }).limit(1000);
      if (error) return json({ ok: false, erro: error.message }, 500);
      const notas = ((data ?? []) as any[]).map((n) => ({ id: n.id, numero: n.numero, serie: n.serie, pedido: n.pedido_ref, canal: n.canal, loja: n.dados?.loja ?? null, valor: Number(n.v_nf ?? 0),
        autorizada_em: n.autorizada_em, itens: ((n.dados?.itens ?? []) as any[]).map((i) => ({ sku: String(i.sku), nome: i.nome ?? null, qtd: Number(i.qtd ?? 0) })),
        baixa: n.dados?.estoque ? { estado: n.dados.estoque.estado, em: n.dados.estoque.em ?? null, modo: n.dados.estoque.modo ?? null, detalhe: n.dados.estoque.detalhe ?? null,
          tentativas: n.dados.estoque.tentativas ?? 0, por: n.dados.estoque.por ?? null, tiny_pedido_id: n.dados.estoque.tiny_pedido_id ?? null } : { estado: "pendente" } }));
      const resumo: Record<string, number> = {};
      for (const n of notas) resumo[n.baixa.estado] = (resumo[n.baixa.estado] ?? 0) + 1;
      return json({ ok: true, dias, resumo, notas, limite: notas.length >= 1000 });
    }
    if (modulo === "manual" || modulo === "resolver" || modulo === "reabrir") {
      const q = await usuario(req); if (!q.ok) return json({ ok: false, erro: q.erro }, q.status ?? 401);
      const id = String(corpoReq.id ?? u.searchParams.get("id") ?? "");
      const { data: n, error } = await db.from("nfe_emissao").select("id, numero, serie, pedido_ref, dados, autorizada_em, estado, ambiente, operacao").eq("id", id).maybeSingle();
      if (error || !n) return json({ ok: false, erro: "nota não encontrada" }, 404);
      if (n.ambiente !== 1 || n.operacao !== "venda" || n.estado !== "autorizada") return json({ ok: false, erro: "só nota de venda autorizada" }, 400);
      const est = (n.dados?.estoque ?? null) as any; const estado = String(est?.estado ?? "pendente");
      if (!["conferir", "erro", "incerto", "pulado"].includes(estado)) return json({ ok: false, erro: `esta nota está "${estado}": nada a fazer por aqui` }, 409);
      const confirmar = corpoReq.confirmar === true;
      if (modulo === "reabrir") {
        if (!confirmar) return json({ ok: true, previa: true, acao: "volta para a fila da noite", nota: n.numero, pedido: n.pedido_ref });
        await gravar(n as Nota, null); return json({ ok: true, reaberta: true });
      }
      if (modulo === "resolver") {
        if (!confirmar) return json({ ok: true, previa: true, acao: "marca como resolvida, sem lançar nada no Tiny", nota: n.numero, pedido: n.pedido_ref });
        await gravar(n as Nota, { ...est, estado: "ok", modo: "resolvido_a_mao", em: new Date().toISOString(), por: q.nome, obs: String(corpoReq.obs ?? "").slice(0, 200) || null });
        return json({ ok: true, resolvida: true });
      }
      // manual
      if (estado === "pulado") return json({ ok: false, erro: "pedido cancelado: não há saída a lançar" }, 409);
      const itens = ((n.dados?.itens ?? []) as any[]).map((i) => ({ sku: String(i.sku), qtd: Number(i.qtd) }));
      if (!confirmar) return json({ ok: true, previa: true, acao: "saída manual no depósito Geral do Tiny", nota: n.numero, pedido: n.pedido_ref, itens, ja_lancados: est?.itens ?? [] });
      await gravar(n as Nota, { ...est, estado: "enviando", em: new Date().toISOString(), por: q.nome });
      let m: { ok: boolean; itens: any[]; detalhe: string | null };
      try { m = await saidaManual(await tokenOttz(), n as Nota, (est?.itens ?? []) as any[]); }
      catch (e) { await gravar(n as Nota, { ...est, estado: "incerto", em: new Date().toISOString(), por: q.nome, detalhe: String((e as Error).message ?? e).slice(0, 200) }); return json({ ok: false, erro: "o Tiny não respondeu: confira o extrato do produto antes de tentar de novo" }, 502); }
      await gravar(n as Nota, { ...est, estado: m.ok ? "ok" : "conferir", modo: "manual", itens: m.itens, em: new Date().toISOString(), por: q.nome, detalhe: m.detalhe });
      return json({ ok: m.ok, itens: m.itens, erro: m.detalhe ?? undefined }, m.ok ? 200 : 502);
    }
    if (modulo !== "previa" && modulo !== "baixar") return json({ ok: false, erro: "use ?modulo=previa, baixar ou saldo" }, 400);

    const fila = await pendentes();
    const ped = await pedidosOttz(fila);
    if (modulo === "previa") {
      return json({ ok: true, pendentes: fila.length, sem_pedido_no_tiny: fila.filter((n) => !ped.has(n.pedido_ref)).map((n) => n.pedido_ref),
        por_sku: porSku(fila), notas: fila.slice(0, 200).map((n) => ({ numero: n.numero, pedido: n.pedido_ref, tiny_pedido_id: ped.get(n.pedido_ref) ?? null, itens: n.dados?.itens ?? [], tentativas: n.dados?.estoque?.tentativas ?? 0 })) });
    }

    const max = Math.min(Math.max(Number(u.searchParams.get("max") ?? 60) || 60, 1), 60);
    const token = await tokenOttz();
    const feitos: string[] = []; const problemas: string[] = []; let parou: string | null = null; let tratados = 0;
    for (const n of fila.slice(0, max)) {
      if (Date.now() - inicio > ORCAMENTO_MS) break;
      tratados++;
      const tentativas = Number(n.dados?.estoque?.tentativas ?? 0) + 1;
      const idPedido = ped.get(n.pedido_ref);
      if (!idPedido) { await gravar(n, { estado: "erro", tentativas, em: new Date().toISOString(), detalhe: "pedido não está no espelho do Tiny" }); problemas.push(`${n.pedido_ref} (NF ${n.numero}): sem pedido no Tiny`); continue; }
      // situação ao vivo: cancelado não baixa
      const g = await tiny(token, "GET", `/pedidos/${idPedido}`);
      if (g.status === 429) { parou = "limite de chamadas do Tiny"; break; }
      if (g.status !== 200 || !g.body) { await gravar(n, { estado: "erro", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido, detalhe: `o Tiny não devolveu o pedido (${g.status})` }); problemas.push(`${n.pedido_ref} (NF ${n.numero}): o Tiny não devolveu o pedido (${g.status})`); continue; }
      if (String(g.body.situacao) === "2") {
        await gravar(n, { estado: "pulado", em: new Date().toISOString(), tiny_pedido_id: idPedido, detalhe: "pedido cancelado no Tiny: nada a baixar" });
        problemas.push(`${n.pedido_ref} (NF ${n.numero}/${n.serie}): pedido CANCELADO com nota emitida — a nota precisa ser cancelada ou devolvida`); continue;
      }
      await gravar(n, { estado: "enviando", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido });
      let r: { status: number; body: any };
      try { r = await tiny(token, "POST", `/pedidos/${idPedido}/lancar-estoque`, {}); }
      catch (e) {
        await gravar(n, { estado: "incerto", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido, detalhe: String((e as Error).message ?? e).slice(0, 200) });
        problemas.push(`${n.pedido_ref} (NF ${n.numero}): o Tiny não respondeu — conferir no Tiny se o estoque do pedido foi lançado`); continue;
      }
      if (r.status === 429) { await gravar(n, null).catch(() => null); parou = "limite de chamadas do Tiny"; break; }
      if (r.status >= 200 && r.status < 300) {
        await gravar(n, { estado: "ok", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido, modo: "pedido", http: r.status, situacao_tiny: g.body.situacao });
        feitos.push(n.pedido_ref);
      } else {
        const msg = erroTiny(r.body) || `o Tiny respondeu ${r.status}`;
        // "já lançado" não é erro
        if (/nota fiscal gerada/i.test(msg)) {
          await gravar(n, { estado: "conferir", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido, http: r.status, detalhe: "o Tiny não lança o estoque pelo pedido porque ele tem nota gerada lá: confira no extrato do produto se já saiu e resolva na tela de Estoque" });
          problemas.push(`${n.pedido_ref} (NF ${n.numero}): o Tiny recusou (pedido com nota gerada lá) — conferir na tela de Estoque`);
        } else if (/j[aá] (foi )?lan[cç]ad|estoque j[aá]/i.test(msg)) { await gravar(n, { estado: "ok", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido, modo: "pedido", http: r.status, detalhe: msg }); feitos.push(n.pedido_ref); }
        else { await gravar(n, { estado: "erro", tentativas, em: new Date().toISOString(), tiny_pedido_id: idPedido, http: r.status, detalhe: msg }); if (tentativas >= 3) problemas.push(`${n.pedido_ref} (NF ${n.numero}): ${msg}`); }
      }
      await pausa(1200);
    }
    const faltam = (await pendentes()).length;
    if (problemas.length) await avisar("Baixa de estoque: precisa de gente", problemas.map((x) => "• " + x), "aviso");
    if (u.searchParams.get("fim") === "1" && faltam > 0) await avisar("Baixa de estoque: sobrou para amanhã", [`${faltam} nota(s) do sistema ainda sem baixa no Tiny depois da rodada da noite${parou ? " (" + parou + ")" : ""}. Elas entram na rodada de amanhã.`], "aviso");
    return json({ ok: true, tratados, baixados: feitos.length, problemas, faltam, parou });
  } catch (e) {
    return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 400) }, 500);
  }
});
