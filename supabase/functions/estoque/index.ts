// ============================================================================
// Edge Function: estoque v8 (15/dez/2026, pedido do dono)
// v8: ENVIO DO ESTOQUE DO SISTEMA À SHOPEE E AO MERCADO LIVRE, configurável por produto. ?modulo=enviar[&mkt=shopee|ml]
//   [&confirmar=1] (cron "estoque-enviar-marketplaces" a cada 10 min; enviar-shopee segue valendo = só Shopee). Produtos e
//   marketplaces em estoque_envio_config (por produto controlado pelo sistema: shopee, ml, reserva); anúncios achados pelo
//   SKU (espelhos + envios do app) e pelos vínculos manuais de estoque_envio_vinculo. Mercado Livre: estoque distribuído do
//   user product, SÓ a linha do galpão (seller_warehouse; PUT /user-products/{id}/stock/type/seller_warehouse com x-version,
//   relê para conferir); o Full (meli_facility) é do CD do ML e nunca é mexido; anúncio só Full ou com variações antigas é
//   pulado. Registro em debug_fulfillment (estoque-envio-shopee / estoque-envio-ml). Com login (galpão/financeiro):
//   vinculos {sku}, envio-config {sku, shopee, ml, reserva}, ler-anuncio {marketplace, conta, item_id},
//   vincular {marketplace, conta, item_id, model_id, sku}, desvincular {id} (tela /estoque › produto › Vínculos).
// v7: SAÍDA NO TINY DOS KITS CADASTRADOS SÓ NO APP. ?modulo=kits-app[&confirmar=1] — kit que existe só no app
//   (produto_cadastro_app, tipo K, sem id do Tiny; ex.: KITDENT-* = creme dental Bumi + espuma 15511 + dedeira 14074) não
//   é conhecido pelo Tiny, então a venda dele não baixa nada lá. Para cada venda VÁLIDA que sai do galpão (Shopee/ML/
//   TikTok; Full/FBA/Amazon fora; só pedidos depois da criação do kit) lança no depósito Geral a SAÍDA de cada componente
//   (quantidade do item × quantidade no kit), uma vez: livro estoque_movimento origem "kit_app", ref "p:<pedido>:<kit>" ou
//   "t:<tiktok>:<kit>". Pedido que deixou de ser válido depois da saída = ENTRADA de volta (origem "kit_app_estorno").
//   Antes de cada envio a linha vira "conferir" (sem resposta do Tiny = fica assim e uma pessoa confere; nunca repete
//   sozinha); 429 = volta para "pendente" e para a rodada; recusa do Tiny = "conferir" + aviso no Discord (canal estoque).
//   Sem confirmar = só mostra. Aceita a chave publicável (regra fixa). Cron "estoque-kits-app" a cada 10 min.
// v6: ENVIO DO ESTOQUE DO SISTEMA À SHOPEE. ?modulo=enviar-shopee[&confirmar=1][&reserva=10] — para os produtos de
//   estoque_sistema_sku (e os kits de um componente só deles): disponível = piso((saldo − reserva) ÷ unidades do kit),
//   lido contra cada anúncio AO VIVO nas duas lojas; só manda o que difere (product/update_stock). Sem confirmar =
//   simulação. Registro em debug_fulfillment (modulo "estoque-envio-shopee"). Aceita a chave publicável (regra fixa).
// v5: ENTRADA DE ESTOQUE DA DEVOLUÇÃO (decisões do dono: na conferência do pacote, só venda com nota do sistema).
//   devolucao-entrada {devolucao_id, confirmar} (login): para a devolução conferida em Devoluções › Recebidas, os itens
//   marcados OK voltam ao depósito Geral do Tiny (entrada tipo E) — só se a venda tem nota do sistema E a saída dela já
//   foi baixada no Tiny (dados.estoque.estado = ok). Kit recebido é aberto nos componentes da nota. Nunca entra mais do
//   que saiu na nota; o que já entrou fica em dados.estoque.devolvido (salvar a conferência de novo não repete).
// v4: LIVRO DE ESTOQUE DO APP (tabela estoque_movimento, docs/estoque-movimento.sql — criada na noite de 02/dez). O
//   extrato do produto vem do livro (alimentado por gatilhos nas origens); o lançamento manual grava no livro. Enquanto
//   a tabela não existir, o extrato é montado das tabelas de origem como na v3.
// ----------------------------------------------------------------------------
// BAIXA DE ESTOQUE DOS PEDIDOS FATURADOS PELO SISTEMA. A nota desses pedidos sai do app (nfe-emissor), então o Tiny
// nunca "fatura" o pedido: ele fica reservado (aprovado / preparando envio) e o saldo nunca baixa. Enquanto o estoque
// ainda é o do Tiny, esta rotina lança a saída lá, 1× por dia, em massa:
//   para cada nota de VENDA autorizada pelo app que ainda não teve baixa → POST /pedidos/{id}/lancar-estoque no pedido
//   do Tiny da Ottz (o próprio Tiny baixa o saldo do depósito do pedido, solta a reserva e abre os kits).
// Regras:
//   - uma baixa por nota: o estado fica em nfe_emissao.dados.estoque ({estado: enviando|ok|erro|incerto|pulado, …});
//     "enviando" é gravado ANTES da chamada; resposta que não chegou = "incerto" e NÃO é repetida sozinha;
//   - pedido cancelado no Tiny = "pulado" (nada a baixar); a NOTA dele é assunto da devolução automática (devolucao-auto:
//     a venda entra na fila como "nota_do_sistema") — decisão do dono em 02/dez/2026;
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
// CONTROLE DE ESTOQUE (tela /estoque), também com login:
//   produto {sku}  → saldo AO VIVO do Tiny por depósito (e atualiza o espelho do Geral), estoque nos Fulls, kits que
//                    levam o produto e o EXTRATO do que o app lançou (vendas, compras, envios ao Full, produção,
//                    contagem, falta, lançamentos manuais). O extrato do próprio Tiny não existe na API.
//   lancar {sku, tipo E|S|B, quantidade, obs, confirmar} → lançamento manual no depósito Geral (entrada, saída ou
//                    balanço). Sem confirmar = prévia com o saldo ao vivo (hoje → vai ficar). Uma chamada, sem repetir;
//                    registro em debug_fulfillment (modulo "estoque-lancamento", etapa = SKU) ANTES e depois do envio.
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
async function saldoAoVivo(token: string, p: { sku: string; id_tiny: number; nome: string; custo?: number | null }) {
  const r = await tiny(token, "GET", `/estoque/${p.id_tiny}`);
  if (r.status !== 200 || !r.body) return { ok: false as const, erro: `o Tiny respondeu ${r.status}` };
  const deps = ((r.body?.depositos ?? []) as any[]).map((d) => ({ id: d.id ?? null, nome: String(d.nome ?? ""), saldo: Number(d.saldo ?? 0), reservado: Number(d.reservado ?? 0), disponivel: Number(d.disponivel ?? 0), desconsiderar: d.desconsiderar === true }));
  const geral = deps.find((d) => Number(d.id) === GERAL) ?? deps.find((d) => d.nome === "Geral") ?? null;
  if (geral) {
    // o espelho do Geral fica com o que acabou de ser lido (melhor-esforço)
    await db.from("estoque_tiny").upsert({ tiny_produto_id: p.id_tiny, sku: p.sku, nome_produto: p.nome, deposito: "Geral", saldo: geral.saldo, saldo_reservado: geral.reservado,
      saldo_disponivel: geral.disponivel, atualizado_em: new Date().toISOString() }, { onConflict: "sku,deposito" }).then(() => null, () => null);
  }
  return { ok: true as const, saldo: Number(r.body?.saldo ?? 0), reservado: Number(r.body?.reservado ?? 0), disponivel: Number(r.body?.disponivel ?? 0), depositos: deps, geral };
}
type Mov = { em: string | null; tipo: string; qtd: number | null; origem: string; ref: string | null; por: string | null; obs: string | null; ok: boolean | null };
const ORIGEM_PT: Record<string, string> = { devolucao: "Devolução recebida", venda: "Venda (nota do sistema)", compra: "Compra", full: "Envio ao Full", producao: "Produção", falta: "Falta de estoque", contagem: "Contagem de inventário", manual: "Lançamento manual" };
/** extrato do que o APP lançou para o SKU (o Tiny não expõe o extrato dele) */
async function extratoDoApp(sku: string, dias: number): Promise<Mov[]> {
  const desde = new Date(Date.now() - dias * 86400_000).toISOString();
  // v4: o livro de estoque, quando existe
  const lv = await db.from("estoque_movimento").select("em, tipo, quantidade, deposito, origem, descricao, obs, por, tiny_estado").eq("sku", sku).gte("em", desde).order("em", { ascending: false }).limit(300);
  if (!lv.error) {
    return ((lv.data ?? []) as any[]).map((x) => ({ em: x.em, tipo: String(x.tipo), qtd: Number(x.quantidade), origem: ORIGEM_PT[x.origem] ?? String(x.origem),
      ref: [x.descricao, x.deposito && x.deposito !== "Geral" ? `depósito ${x.deposito}` : null].filter(Boolean).join(" · ") || null, por: x.por ?? null,
      obs: x.tiny_estado === "pendente" ? (x.obs ?? "aguardando a rodada da noite no Tiny") : x.obs ?? null, ok: x.tiny_estado === "lancado" ? true : x.tiny_estado === "pendente" ? null : false }));
  }
  const [ven, com, ful, pro, fal, con, man] = await Promise.all([
    db.from("nfe_emissao").select("numero, serie, pedido_ref, autorizada_em, dados").eq("ambiente", 1).eq("operacao", "venda").eq("estado", "autorizada").gte("autorizada_em", desde).contains("dados", { itens: [{ sku }] }).order("autorizada_em", { ascending: false }).limit(200),
    db.from("compras_estoque_lancamentos").select("ordem_tiny_id, quantidade, lancado_por, lancado_em, base").eq("sku", sku).gte("lancado_em", desde).order("lancado_em", { ascending: false }).limit(100),
    db.from("fulfillment_estoque_lancamentos").select("envio_id, marketplace, deposito_nome, tipo, quantidade, observacao, lancado_por, criado_em").eq("sku", sku).gte("criado_em", desde).order("criado_em", { ascending: false }).limit(200),
    db.from("producao_tiny_lanc").select("origem, ref_id, papel, tipo, quantidade, ok, lancado_por, em").eq("sku", sku).gte("em", desde).order("em", { ascending: false }).limit(100),
    db.from("falta_estoque_conferencia").select("saldo_anterior, ja_zerado, zerado_em, zerado_por, ref, desfeito_em, desfeito_por").eq("sku", sku).gte("zerado_em", desde).order("zerado_em", { ascending: false }).limit(50),
    db.from("fulfillment_tarefa_itens").select("tarefa_id, qtd_contada, ajuste_saldo_antes, ajuste_status, ajuste_em, ajuste_por").eq("sku", sku).not("ajuste_em", "is", null).gte("ajuste_em", desde).order("ajuste_em", { ascending: false }).limit(50),
    db.from("debug_fulfillment").select("status_http, resultado, criado_em").eq("modulo", "estoque-lancamento").eq("etapa", sku).gte("criado_em", desde).order("criado_em", { ascending: false }).limit(100),
  ]);
  const m: Mov[] = [];
  for (const n of (ven.data ?? []) as any[]) {
    const qtd = ((n.dados?.itens ?? []) as any[]).filter((i) => String(i.sku) === sku).reduce((a, i) => a + Number(i.qtd ?? 0), 0);
    const e = n.dados?.estoque;
    m.push({ em: e?.estado === "ok" ? (e.em ?? n.autorizada_em) : n.autorizada_em, tipo: "S", qtd, origem: "Venda (nota do sistema)", ref: `NF ${n.numero}/${n.serie} · ${n.pedido_ref}`, por: e?.por ?? null,
      obs: e?.estado === "ok" ? (e.modo === "pedido" ? "baixado no Tiny pelo pedido" : e.modo === "manual" ? "saída manual no Tiny" : "resolvido à mão") : e?.estado ? `baixa no Tiny: ${e.estado}` : "aguardando a baixa da noite no Tiny", ok: e?.estado === "ok" ? true : e?.estado ? false : null });
  }
  for (const c of (com.data ?? []) as any[]) m.push({ em: c.lancado_em, tipo: "E", qtd: Number(c.quantidade), origem: "Compra", ref: `ordem ${c.ordem_tiny_id}`, por: c.lancado_por ?? null, obs: c.base === "nf" ? "pela nota" : "pelo conferido", ok: true });
  for (const x of (ful.data ?? []) as any[]) m.push({ em: x.criado_em, tipo: String(x.tipo ?? "S"), qtd: Number(x.quantidade), origem: `Envio ao Full (${x.marketplace ?? ""})`, ref: x.deposito_nome ?? null, por: x.lancado_por ?? null, obs: x.observacao ?? null, ok: true });
  for (const x of (pro.data ?? []) as any[]) m.push({ em: x.em, tipo: String(x.tipo ?? "E"), qtd: Number(x.quantidade), origem: "Produção", ref: `${x.papel ?? ""} · lote ${x.ref_id ?? ""}`, por: x.lancado_por ?? null, obs: null, ok: x.ok === true });
  for (const x of (fal.data ?? []) as any[]) {
    if (!x.ja_zerado) m.push({ em: x.zerado_em, tipo: "B", qtd: 0, origem: "Falta de estoque (balanço 0)", ref: x.ref ?? null, por: x.zerado_por ?? null, obs: `saldo anterior ${x.saldo_anterior ?? "?"}`, ok: true });
    if (x.desfeito_em) m.push({ em: x.desfeito_em, tipo: "B", qtd: Number(x.saldo_anterior ?? 0), origem: "Estoque voltou (desfez a falta)", ref: x.ref ?? null, por: x.desfeito_por ?? null, obs: null, ok: true });
  }
  for (const x of (con.data ?? []) as any[]) m.push({ em: x.ajuste_em, tipo: "B", qtd: Number(x.qtd_contada ?? 0), origem: "Contagem de inventário", ref: null, por: x.ajuste_por ?? null, obs: `saldo antes ${x.ajuste_saldo_antes ?? "?"} · ${x.ajuste_status ?? ""}`, ok: !/erro/i.test(String(x.ajuste_status ?? "")) });
  for (const x of (man.data ?? []) as any[]) {
    const r = x.resultado ?? {}; if (r.fase === "enviando") continue; // só o resultado final
    m.push({ em: x.criado_em, tipo: String(r.tipo ?? "?"), qtd: Number(r.quantidade ?? 0), origem: "Lançamento manual", ref: null, por: r.por ?? null, obs: [r.obs, r.erro].filter(Boolean).join(" · ") || null, ok: Number(x.status_http) >= 200 && Number(x.status_http) < 300 });
  }
  return m.sort((a, b) => String(b.em ?? "").localeCompare(String(a.em ?? ""))).slice(0, 300);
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

// ---------------------------------------------------------------- v7: saída no Tiny dos kits só do app
async function emLotes<T>(vals: string[], f: (lote: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < vals.length; i += 200) out.push(...await f(vals.slice(i, i + 200)));
  return out;
}
async function kitsApp(enviar: boolean, inicio: number) {
  // 1) kits só do app (sem id do Tiny) e a composição deles
  const { data: travados, error: e1 } = await db.from("produto_cadastro_app").select("sku");
  if (e1) throw new Error("não li os cadastros do app: " + e1.message);
  const { data: kp, error: e2 } = await db.from("produtos").select("sku, nome, criado_app_em").in("sku", ((travados ?? []) as any[]).map((x) => String(x.sku))).eq("tipo", "K").is("id_tiny", null);
  if (e2) throw new Error("não li os kits: " + e2.message);
  const kits = new Map(((kp ?? []) as any[]).map((k) => [String(k.sku), { nome: String(k.nome ?? ""), desde: String(k.criado_app_em ?? "2100-01-01") }]));
  if (!kits.size) return { ok: true, enviar, kits: 0, nada: "nenhum kit só do app" };
  const { data: comp, error: e3 } = await db.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", [...kits.keys()]);
  if (e3) throw new Error("não li a composição: " + e3.message);
  const compDe = new Map<string, { sku: string; q: number }[]>();
  for (const c of (comp ?? []) as any[]) compDe.set(String(c.sku_kit), [...(compDe.get(String(c.sku_kit)) ?? []), { sku: String(c.sku_componente), q: Number(c.quantidade) || 1 }]);
  const skusKit = [...kits.keys()].filter((k) => compDe.has(k));

  // 2) vendas: pedidos dos marketplaces (sku vendido = sku_filho, ou sku_pai) e TikTok
  const its1 = await emLotes(skusKit, async (l) => { const r = await db.from("pedido_itens").select("pedido_id, sku_pai, sku_filho, quantidade").in("sku_filho", l); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; });
  const its2 = await emLotes(skusKit, async (l) => { const r = await db.from("pedido_itens").select("pedido_id, sku_pai, sku_filho, quantidade").in("sku_pai", l).or("sku_filho.is.null,sku_filho.eq."); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; });
  const itens = [...its1, ...its2];
  const pids = [...new Set(itens.map((i) => String(i.pedido_id)))];
  const peds = await emLotes(pids, async (l) => { const r = await db.from("pedidos").select("id, marketplace, data_pedido, logistica_tipo, opcao_envio").in("id", l); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; });
  const vals = await emLotes(pids, async (l) => { const r = await db.from("pedidos_validos").select("id").in("id", l); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; });
  const pedido = new Map(peds.map((x) => [String(x.id), x]));
  const valido = new Set(vals.map((x) => String(x.id)));
  const forafull = (x: any) => !(["fulfillment", "FBA"].includes(String(x?.logistica_tipo ?? "")) || x?.marketplace === "amazon" || (x?.marketplace === "shopee" && /full/i.test(String(x?.opcao_envio ?? ""))));
  type Esp = { ref: string; kit: string; qtdKit: number; em: string; descricao: string; ativo: boolean };
  const esperado = new Map<string, Esp>();
  for (const i of itens) {
    const ped = pedido.get(String(i.pedido_id)); if (!ped) continue;
    const kit = String(i.sku_filho || i.sku_pai); const k = kits.get(kit); if (!k || !compDe.has(kit)) continue;
    if (String(ped.data_pedido) < k.desde || !forafull(ped)) continue;
    const ref = `p:${ped.id}:${kit}`;
    const e = esperado.get(ref) ?? { ref, kit, qtdKit: 0, em: String(ped.data_pedido), descricao: `venda ${ped.marketplace ?? ""} · ${ped.id} · kit ${kit}`, ativo: valido.has(String(ped.id)) };
    e.qtdKit += Number(i.quantidade) || 0; esperado.set(ref, e);
  }
  const tts = await emLotes(skusKit, async (l) => { const r = await db.from("tiktok_pedido_itens").select("pedido_id, sku, display_status").in("sku", l); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; });
  if (tts.length) {
    const tids = [...new Set(tts.map((t) => String(t.pedido_id)))];
    const tps = await emLotes(tids, async (l) => { const r = await db.from("tiktok_pedidos").select("id, status, pago_em, criado_em_tt, fulfillment_type").in("id", l); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; });
    const tp = new Map(tps.map((x) => [String(x.id), x]));
    for (const t of tts) {
      const ped = tp.get(String(t.pedido_id)); const kit = String(t.sku); const k = kits.get(kit);
      if (!ped || !k || /platform/i.test(String(ped.fulfillment_type ?? ""))) continue;
      const em = String(ped.pago_em ?? ped.criado_em_tt ?? ""); if (!em || em < k.desde) continue;
      const ref = `t:${ped.id}:${kit}`;
      const ativo = !["CANCELLED", "UNPAID"].includes(String(ped.status ?? "")) && String(t.display_status ?? "") !== "CANCELLED";
      const e = esperado.get(ref) ?? { ref, kit, qtdKit: 0, em, descricao: `venda tiktok · ${ped.id} · kit ${kit}`, ativo };
      if (ativo) e.qtdKit += 1; e.ativo = e.ativo || ativo; esperado.set(ref, e);
    }
  }

  // 3) o que já está no livro
  const refs = [...esperado.keys()];
  const livro = refs.length ? await emLotes(refs, async (l) => { const r = await db.from("estoque_movimento").select("id, sku, origem, ref, tipo, quantidade, tiny_estado").in("origem", ["kit_app", "kit_app_estorno"]).in("ref", l); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as any[]; }) : [];
  const temLinha = (origem: string, ref: string, sku: string) => livro.find((m) => m.origem === origem && m.ref === ref && m.sku === sku);
  const novas: any[] = [];
  for (const e of esperado.values()) for (const c of compDe.get(e.kit)!) {
    const qtd = e.qtdKit * c.q;
    const saida = temLinha("kit_app", e.ref, c.sku);
    if (e.ativo && qtd > 0 && !saida) novas.push({ sku: c.sku, deposito: "Geral", tipo: "S", quantidade: qtd, origem: "kit_app", ref: e.ref, descricao: e.descricao, obs: `kit ${e.kit} × ${e.qtdKit}`, por: "automático", em: e.em, tiny_estado: "pendente" });
    if (!e.ativo && saida && saida.tiny_estado === "pendente") novas.push({ _nao_vai: saida.id });
    if (!e.ativo && saida && saida.tiny_estado === "lancado" && !temLinha("kit_app_estorno", e.ref, c.sku))
      novas.push({ sku: c.sku, deposito: "Geral", tipo: "E", quantidade: Number(saida.quantidade), origem: "kit_app_estorno", ref: e.ref, descricao: `${e.descricao} · pedido cancelado: volta ao estoque`, obs: `kit ${e.kit}`, por: "automático", em: new Date().toISOString(), tiny_estado: "pendente" });
  }
  if (!enviar) return { ok: true, enviar, kits: skusKit, vendas: esperado.size, novas: novas.filter((x) => !x._nao_vai), cancelar: novas.filter((x) => x._nao_vai).length };
  for (const n of novas) {
    if (n._nao_vai) { await db.from("estoque_movimento").update({ tiny_estado: "nao_vai", obs: "pedido cancelado antes da saída" }).eq("id", n._nao_vai).eq("tiny_estado", "pendente"); continue; }
    await db.from("estoque_movimento").insert(n).then(() => null, () => null); // índice único (origem, ref, sku): não duplica
  }

  // 4) manda ao Tiny o que está pendente
  const { data: pend, error: e4 } = await db.from("estoque_movimento").select("id, sku, tipo, quantidade, origem, ref, descricao").in("origem", ["kit_app", "kit_app_estorno"]).eq("tiny_estado", "pendente").order("id").limit(60);
  if (e4) throw new Error("não li o livro: " + e4.message);
  const lista = (pend ?? []) as any[];
  if (!lista.length) return { ok: true, enviar, vendas: esperado.size, enviados: 0 };
  const { data: ps } = await db.from("produtos").select("sku, id_tiny, custo").in("sku", [...new Set(lista.map((m) => String(m.sku)))]);
  const prod = new Map(((ps ?? []) as any[]).map((x) => [String(x.sku), x]));
  const token = await tokenOttz(); const res: any[] = []; const problemas: string[] = [];
  for (const m of lista) {
    if (Date.now() - inicio > 40_000) break;
    const pr = prod.get(String(m.sku));
    if (!pr?.id_tiny) { await db.from("estoque_movimento").update({ tiny_estado: "conferir", obs: "componente sem cadastro no Tiny" }).eq("id", m.id); problemas.push(`${m.sku}: sem cadastro no Tiny`); continue; }
    const marcou = await db.from("estoque_movimento").update({ tiny_estado: "conferir", obs: "enviando ao Tiny" }).eq("id", m.id).eq("tiny_estado", "pendente").select("id");
    if (!marcou.data?.length) continue; // outra rodada pegou
    let r: { status: number; body: any } | null = null;
    try {
      r = await tiny(token, "POST", `/estoque/${pr.id_tiny}`, { deposito: { id: GERAL }, tipo: m.tipo, data: agoraBRT(), quantidade: Number(m.quantidade),
        precoUnitario: Math.round(Number(pr.custo ?? 0) * 10000) / 10000, observacoes: String(m.descricao ?? "").slice(0, 180) + " (app)" });
    } catch {
      await db.from("estoque_movimento").update({ obs: "o Tiny não respondeu: confira o extrato do produto antes de lançar à mão" }).eq("id", m.id);
      problemas.push(`${m.sku} (${m.ref}): o Tiny não respondeu — conferir`); continue;
    }
    if (r.status === 429) { await db.from("estoque_movimento").update({ tiny_estado: "pendente", obs: null }).eq("id", m.id); break; }
    const okT = r.status >= 200 && r.status < 300;
    await db.from("estoque_movimento").update(okT ? { tiny_estado: "lancado", tiny_em: new Date().toISOString(), obs: `lançamento ${r.body?.idLancamento ?? ""}`.trim() }
      : { obs: `o Tiny recusou: ${erroTiny(r.body) || r.status}` }).eq("id", m.id);
    if (!okT) problemas.push(`${m.sku} (${m.ref}): o Tiny recusou — ${erroTiny(r.body) || r.status}`);
    await db.from("debug_fulfillment").insert({ modulo: "estoque-kits-app", etapa: `${m.ref}:${m.sku}`, status_http: r.status, resultado: { tipo: m.tipo, quantidade: m.quantidade, resposta: r.body } });
    res.push({ sku: m.sku, ref: m.ref, tipo: m.tipo, qtd: m.quantidade, ok: okT });
    await pausa(600);
  }
  if (problemas.length) await avisar("Kits do app: saída no Tiny precisa de conferência", problemas.slice(0, 15).map((x) => "• " + x), "aviso");
  return { ok: problemas.length === 0, enviar, vendas: esperado.size, enviados: res.filter((x) => x.ok).length, itens: res, problemas };
}

// ---------------------------------------------------------------- v8: envio do estoque do sistema aos marketplaces
// (v6 só Shopee com a lista fixa 16876/16877; v8 = configuração por produto em estoque_envio_config, Mercado Livre e
//  vínculo manual de anúncio em estoque_envio_vinculo.)
const SHOPEE_HOST = "https://partner.shopeemobile.com";
const ML_HOST = "https://api.mercadolibre.com";
const RESERVA_PADRAO = 10; // unidades do produto base que nunca são anunciadas (decisão do dono, 08/dez/2026)
const CONTAS_SHOPEE: Record<string, string> = { "522186766": "Shopee Ottz", "759046323": "Shopee Bumi" };
const CONTAS_ML: Record<string, string> = { "1107117809": "Mercado Livre Ottz", "1299638625": "Mercado Livre SVL" };
async function hmacHex(key: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
interface CtxS { shopId: number; partnerId: number; partnerKey: string; token: string }
async function ctxShopee(shopId: number): Promise<CtxS> {
  const { data, error } = await db.from("oauth_tokens_shopee").select("shop_id, partner_id, access_token, expires_at").eq("shop_id", shopId).single();
  if (error || !data) throw new Error(`token da Shopee não encontrado para a loja ${shopId}`);
  if (new Date(data.expires_at as string) < new Date()) throw new Error(`token da Shopee da loja ${shopId} vencido`);
  const id = String(data.partner_id);
  const partnerKey = id === "2034179" ? (Deno.env.get("SHOPEE_PARTNER_KEY") || "").trim() : id === "2037384" ? (Deno.env.get("SHOPEE_PARTNER_KEY_SVL") || "").trim() : "";
  if (!partnerKey) throw new Error(`sem credencial para partner_id ${id}`);
  return { shopId: Number(data.shop_id), partnerId: Number(id), partnerKey, token: data.access_token as string };
}
async function shopee(c: CtxS, metodo: "GET" | "POST", path: string, dados: Record<string, unknown>) {
  const ts = Math.floor(Date.now() / 1000);
  const url = new URL(`${SHOPEE_HOST}${path}`);
  url.searchParams.set("partner_id", String(c.partnerId)); url.searchParams.set("timestamp", String(ts));
  url.searchParams.set("access_token", c.token); url.searchParams.set("shop_id", String(c.shopId));
  url.searchParams.set("sign", await hmacHex(c.partnerKey, `${c.partnerId}${path}${ts}${c.token}${c.shopId}`));
  if (metodo === "GET") for (const [k, v] of Object.entries(dados)) url.searchParams.set(k, String(v));
  const r = await fetch(url.toString(), metodo === "GET" ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(dados) });
  const txt = await r.text();
  try { return JSON.parse(txt); } catch { return { error: "resposta_nao_json", message: txt.slice(0, 300) }; }
}
const somaVendedor = (x: any): number | null => Array.isArray(x?.stock_info_v2?.seller_stock)
  ? x.stock_info_v2.seller_stock.reduce((t: number, e: any) => t + (Number(e?.stock) || 0), 0) : null;

async function tokenMl(conta: string): Promise<string> {
  for (let t = 0; t < 3; t++) {
    const { data, error } = await db.from("oauth_tokens_ml").select("access_token").eq("user_id", Number(conta)).maybeSingle();
    if (!error && data?.access_token) return String(data.access_token);
    if (!error) break;
    await pausa(600);
  }
  throw new Error(`token do Mercado Livre não encontrado para a conta ${conta}`);
}
async function ml(token: string, metodo: "GET" | "PUT", path: string, corpo?: unknown, extra?: Record<string, string>) {
  const r = await fetch(ML_HOST + path, {
    method: metodo, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(extra ?? {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  const txt = await r.text();
  let body: any; try { body = JSON.parse(txt); } catch { body = { message: txt.slice(0, 300) }; }
  return { status: r.status, body, versao: r.headers.get("x-version") };
}

type Cfg = { shopee: boolean; ml: boolean; reserva: number };
type Alvo = { base: string; qtd: number; disponivel: number };
type Vinc = { id: number; marketplace: string; conta: string; item_id: string; model_id: string; sku: string; item_nome: string | null; model_nome: string | null; criado_por: string | null; criado_em: string };
/** produtos configurados + kits de um componente só deles, com o disponível de cada um */
async function carregarAlvo(reservaForcada?: number) {
  await db.rpc("estoque_sistema_sincronizar").then(() => null, () => null);
  const [cf, sd] = await Promise.all([
    db.from("estoque_envio_config").select("sku, shopee, ml, reserva"),
    db.from("view_estoque_sistema_saldo").select("sku, saldo"),
  ]);
  if (cf.error) throw new Error("não consegui ler a configuração do envio: " + cf.error.message);
  if (sd.error) throw new Error("não consegui ler o saldo do sistema: " + sd.error.message);
  const saldo = new Map<string, number>(((sd.data ?? []) as any[]).map((x) => [String(x.sku), Number(x.saldo) || 0]));
  const cfg = new Map<string, Cfg>();
  for (const c of (cf.data ?? []) as any[]) if (saldo.has(String(c.sku))) cfg.set(String(c.sku), { shopee: !!c.shopee, ml: !!c.ml, reserva: reservaForcada ?? Number(c.reserva ?? RESERVA_PADRAO) });
  const alvo = new Map<string, Alvo>(); const fora: string[] = [];
  if (!cfg.size) return { cfg, saldo, alvo, fora };
  const disp = (b: string, q: number) => Math.max(0, Math.floor(Math.max(0, saldo.get(b)! - cfg.get(b)!.reserva) / q));
  for (const b of cfg.keys()) alvo.set(b, { base: b, qtd: 1, disponivel: disp(b, 1) });
  const { data: kits, error: e2 } = await db.from("produto_kits").select("sku_kit").in("sku_componente", [...cfg.keys()]);
  if (e2) throw new Error("não consegui ler os kits: " + e2.message);
  const idsKit = [...new Set((kits ?? []).map((k: any) => String(k.sku_kit)))];
  const { data: todos, error: e3 } = idsKit.length ? await db.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", idsKit) : { data: [], error: null } as any;
  if (e3) throw new Error("não consegui ler a composição dos kits: " + e3.message);
  const comp = new Map<string, { c: string; q: number }[]>();
  for (const k of (todos ?? []) as any[]) { const l = comp.get(String(k.sku_kit)) ?? []; l.push({ c: String(k.sku_componente), q: Number(k.quantidade) || 0 }); comp.set(String(k.sku_kit), l); }
  // kit só entra se TODOS os componentes dele são um único produto configurado
  for (const [kit, l] of comp) {
    if (l.length === 1 && cfg.has(l[0].c) && l[0].q >= 1) alvo.set(kit, { base: l[0].c, qtd: l[0].q, disponivel: disp(l[0].c, l[0].q) });
    else fora.push(kit);
  }
  return { cfg, saldo, alvo, fora };
}
async function lerVinculos(): Promise<Vinc[]> {
  const { data, error } = await db.from("estoque_envio_vinculo").select("id, marketplace, conta, item_id, model_id, sku, item_nome, model_nome, criado_por, criado_em");
  if (error) throw new Error("não consegui ler os vínculos: " + error.message);
  return (data ?? []) as Vinc[];
}
/** anúncios (sem leitura ao vivo) que recebem o estoque destes SKUs: pelo espelho, pelos envios do app e pelos vínculos */
async function descobrirAnuncios(skus: string[], vinculos: Vinc[]) {
  const shopee = new Map<string, { shop: number; item: number }>();
  const mlb = new Map<string, { conta: string; mlb: string; sku: string | null }>();
  if (!skus.length) return { shopee, mlb };
  const { data: prods } = await db.from("produtos").select("sku, sku_pai").in("sku", skus);
  const pais = [...new Set(((prods ?? []) as any[]).map((p) => p.sku_pai).filter(Boolean).map(String))];
  const [v, a, p, m, pm] = await Promise.all([
    db.from("shopee_anuncios_variacao").select("shop_id, item_id").in("sku", skus),
    db.from("shopee_anuncios").select("shop_id, item_id").in("sku_pai", [...skus, ...pais]),
    db.from("ia_publicacao").select("shop_id, item_id").eq("canal", "shopee").eq("estado", "publicado").in("sku", [...skus, ...pais]),
    db.from("ml_anuncios").select("mlb, sku").in("sku", skus),
    db.from("ia_publicacao").select("shop_id, item_id, sku").eq("canal", "mercado_livre").eq("estado", "publicado").in("sku", skus),
  ]);
  const err = v.error ?? a.error ?? p.error ?? m.error ?? pm.error;
  if (err) throw new Error("não consegui ler os anúncios: " + err.message);
  const marca = (shop: unknown, item: unknown) => { const s = Number(shop), i = Number(item); if (s && i) shopee.set(`${s}:${i}`, { shop: s, item: i }); };
  for (const x of [...(v.data ?? []), ...(a.data ?? []), ...(p.data ?? [])] as any[]) marca(x.shop_id, x.item_id);
  for (const x of (m.data ?? []) as any[]) if (x.mlb) mlb.set(String(x.mlb), { conta: "1107117809", mlb: String(x.mlb), sku: String(x.sku) }); // o espelho é só da Ottz
  for (const x of (pm.data ?? []) as any[]) if (x.item_id) mlb.set(String(x.item_id), { conta: String(x.shop_id), mlb: String(x.item_id), sku: String(x.sku) });
  const set = new Set(skus);
  for (const x of vinculos) {
    if (!set.has(x.sku)) continue;
    if (x.marketplace === "shopee") marca(x.conta, x.item_id);
    else if (x.marketplace === "ml") mlb.set(x.item_id, { conta: x.conta, mlb: x.item_id, sku: x.sku });
  }
  return { shopee, mlb };
}

/** Estoque disponível dos produtos controlados pelo sistema → anúncios da Shopee e do Mercado Livre.
 *  disponível do SKU = piso((saldo do produto base − reserva) ÷ unidades do kit). Lê cada anúncio AO VIVO e só manda o
 *  que está diferente. Sem `enviar` = simulação (nada é mandado). */
async function enviarMarketplaces(enviar: boolean, mkt: "shopee" | "ml" | "todos", reservaForcada: number | undefined, inicio: number) {
  const { cfg, saldo, alvo, fora } = await carregarAlvo(enviar ? undefined : reservaForcada);
  const vinculos = await lerVinculos();
  const produtos = [...alvo.entries()].map(([s, a]) => ({ sku: s, base: a.base, unidades_do_kit: a.qtd, saldo_base: saldo.get(a.base), disponivel: a.disponivel, shopee: cfg.get(a.base)!.shopee, ml: cfg.get(a.base)!.ml }));
  if (!alvo.size) return { ok: true, enviar, produtos, anuncios: [], aviso: "nenhum produto configurado para envio" };
  const skusS = [...alvo.entries()].filter(([, a]) => cfg.get(a.base)!.shopee).map(([s]) => s);
  const skusM = [...alvo.entries()].filter(([, a]) => cfg.get(a.base)!.ml).map(([s]) => s);
  const alvoS = new Map([...alvo].filter(([s]) => skusS.includes(s)));
  const alvoM = new Map([...alvo].filter(([s]) => skusM.includes(s)));
  const vincS = new Map(vinculos.filter((x) => x.marketplace === "shopee" && alvoS.has(x.sku)).map((x) => [`${x.conta}:${x.item_id}:${x.model_id}`, x.sku]));
  const vincM = new Map(vinculos.filter((x) => x.marketplace === "ml" && alvoM.has(x.sku)).map((x) => [`${x.conta}:${x.item_id}`, x.sku]));
  const linhas: any[] = []; let parou: string | null = null;

  // 21/dez: a Shopee era lida 1 anúncio por vez (2-3 chamadas cada) e a rodada parava por tempo SEMPRE no mesmo ponto:
  // os anúncios do fim da lista nunca eram conferidos e o ML nem rodava. Agora: dados básicos em lote (50 por chamada),
  // variações 6 em paralelo, ordem que gira a cada rodada e o ML com orçamento próprio.
  const limiteShopee = mkt === "shopee" ? ORCAMENTO_MS - 8000 : ORCAMENTO_MS - 20000;
  if (mkt !== "ml" && skusS.length) {
    const { shopee: itens } = await descobrirAnuncios(skusS, vinculos);
    const ctxs = new Map<number, CtxS>();
    const porLoja = new Map<number, number[]>();
    for (const { shop, item } of itens.values()) { const l = porLoja.get(shop) ?? []; l.push(item); porLoja.set(shop, l); }
    const giro = Math.floor(Date.now() / 600_000);
    for (const [shop, lista] of porLoja) {
      if (parou) break;
      const ord = [...lista].sort((x, y) => x - y);
      const k = ord.length ? giro % ord.length : 0;
      const fila = [...ord.slice(k), ...ord.slice(0, k)];
      let c: CtxS;
      try { if (!ctxs.has(shop)) ctxs.set(shop, await ctxShopee(shop)); c = ctxs.get(shop)!; }
      catch (e) { linhas.push({ mkt: "shopee", shop, erro: String((e as Error).message ?? e).slice(0, 200) }); continue; }
      for (let i = 0; i < fila.length; i += 50) {
        if (Date.now() - inicio > limiteShopee) { parou = "tempo"; break; }
        const bloco = fila.slice(i, i + 50);
        const bi = await shopee(c, "GET", "/api/v2/product/get_item_base_info", { item_id_list: bloco.join(",") });
        if (bi?.error) { for (const item of bloco) linhas.push({ mkt: "shopee", shop, item, erro: `não li o anúncio (${bi.error})` }); continue; }
        const infos = new Map<number, any>(((bi?.response?.item_list ?? []) as any[]).map((x) => [Number(x.item_id), x]));
        const comModelo: number[] = [];
        for (const item of bloco) { const it = infos.get(item); if (it?.has_model && ["NORMAL", "UNLIST"].includes(String(it.item_status))) comModelo.push(item); }
        const modelos = new Map<number, any>();
        for (let j = 0; j < comModelo.length; j += 6) {
          if (Date.now() - inicio > limiteShopee) { parou = "tempo"; break; }
          const r = await Promise.all(comModelo.slice(j, j + 6).map((item) => shopee(c, "GET", "/api/v2/product/get_model_list", { item_id: item }).catch((e) => ({ error: String(e) }))));
          comModelo.slice(j, j + 6).forEach((item, n) => modelos.set(item, r[n]));
        }
        for (const item of bloco) {
          if (Date.now() - inicio > limiteShopee) { parou = "tempo"; break; }
          try {
            const it = infos.get(item);
            if (!it) { linhas.push({ mkt: "shopee", shop, item, erro: "não li o anúncio (não encontrado)" }); continue; }
            if (!["NORMAL", "UNLIST"].includes(String(it.item_status))) { linhas.push({ mkt: "shopee", shop, item, pulado: `situação ${it.item_status}` }); continue; }
            const trocas: { model_id: number; sku: string; hoje: number | null; vai: number }[] = [];
            if (it.has_model) {
              const mlst = modelos.get(item);
              if (!mlst) continue; // não deu tempo de ler: fica para a próxima rodada
              if (mlst?.error) { linhas.push({ mkt: "shopee", shop, item, erro: `não li as variações (${mlst.error})` }); continue; }
              for (const m of (mlst?.response?.model ?? []) as any[]) {
                const sk = vincS.get(`${shop}:${item}:${m.model_id}`) ?? String(m.model_sku ?? "").trim();
                const al = alvoS.get(sk); if (!al) continue;
                trocas.push({ model_id: Number(m.model_id), sku: sk, hoje: somaVendedor(m), vai: al.disponivel });
              }
            } else {
              const sk = vincS.get(`${shop}:${item}:`) ?? String(it.item_sku ?? "").trim();
              const al = alvoS.get(sk);
              if (al) trocas.push({ model_id: 0, sku: sk, hoje: somaVendedor(it), vai: al.disponivel });
            }
            const mudar = trocas.filter((t) => t.hoje !== t.vai);
            const linha: any = { mkt: "shopee", shop, item, nome: String(it.item_name ?? "").slice(0, 80), situacao: it.item_status, variacoes: trocas, mudam: mudar.length };
            if (enviar && mudar.length) {
              const corpo = { item_id: item, stock_list: mudar.map((t) => ({ model_id: t.model_id, seller_stock: [{ stock: t.vai }] })) };
              const r = await shopee(c, "POST", "/api/v2/product/update_stock", corpo);
              const falhas = (r?.response?.failure_list ?? []) as any[];
              linha.enviado = !r?.error && !falhas.length;
              if (r?.error || falhas.length) linha.erro = r?.error ? `${r.error} ${r.message ?? ""}`.trim() : falhas.map((x) => `${x.model_id}: ${x.failed_reason}`).join(" · ");
              await db.from("debug_fulfillment").insert({ modulo: "estoque-envio-shopee", etapa: `${shop}:${item}`, status_http: linha.enviado ? 200 : 400, resultado: { enviado: corpo, de: mudar, resposta: r } });
            }
            linhas.push(linha);
          } catch (e) { linhas.push({ mkt: "shopee", shop, item, erro: String((e as Error).message ?? e).slice(0, 200) }); }
        }
        if (parou) break;
      }
    }
  }

  const parouShopee = parou;
  if (mkt !== "shopee" && skusM.length) {
    parou = null;
    const { mlb: lista } = await descobrirAnuncios(skusM, vinculos);
    const tokens = new Map<string, string>(); const upsFeitos = new Set<string>();
    for (const x of lista.values()) {
      if (Date.now() - inicio > ORCAMENTO_MS - 8000) { parou = "tempo"; break; }
      const base: any = { mkt: "ml", shop: x.conta, item: x.mlb };
      try {
        if (!tokens.has(x.conta)) tokens.set(x.conta, await tokenMl(x.conta));
        const tk = tokens.get(x.conta)!;
        const g = await ml(tk, "GET", `/items/${x.mlb}?attributes=id,title,status,seller_id,user_product_id,variations,attributes`);
        if (g.status !== 200) { linhas.push({ ...base, erro: `não li o anúncio (${g.status} ${g.body?.message ?? ""})`.trim() }); continue; }
        const it = g.body;
        if (String(it.seller_id) !== x.conta) { linhas.push({ ...base, erro: "o anúncio não é desta conta" }); continue; }
        const nome = String(it.title ?? "").slice(0, 80);
        if (!["active", "paused"].includes(String(it.status))) { linhas.push({ ...base, nome, pulado: `situação ${it.status}` }); continue; }
        if (Array.isArray(it.variations) && it.variations.length) { linhas.push({ ...base, nome, pulado: "anúncio com variações no modelo antigo do ML" }); continue; }
        const attrSku = ((it.attributes ?? []) as any[]).find((a) => a.id === "SELLER_SKU")?.value_name;
        const sk = vincM.get(`${x.conta}:${x.mlb}`) ?? x.sku ?? (attrSku ? String(attrSku).trim() : "");
        const al = alvoM.get(sk);
        if (!al) { linhas.push({ ...base, nome, pulado: `SKU ${sk || "?"} não recebe estoque do sistema` }); continue; }
        const up = String(it.user_product_id ?? "");
        if (!up) { linhas.push({ ...base, nome, pulado: "anúncio sem user product (modelo antigo)" }); continue; }
        if (upsFeitos.has(up)) { linhas.push({ ...base, nome, pulado: `mesmo estoque de outro anúncio (${up})` }); continue; }
        upsFeitos.add(up);
        const st = await ml(tk, "GET", `/user-products/${up}/stock`);
        if (st.status !== 200) { linhas.push({ ...base, nome, erro: `não li o estoque (${st.status} ${st.body?.message ?? ""})`.trim() }); continue; }
        const locs = ((st.body?.locations ?? []) as any[]);
        const gal = locs.filter((l) => l.type === "seller_warehouse");
        const full = locs.filter((l) => l.type === "meli_facility").reduce((t, l) => t + (Number(l.quantity) || 0), 0);
        if (!gal.length) { linhas.push({ ...base, nome, sku: sk, full, pulado: "sem estoque do galpão neste anúncio (só Full: o estoque é o do CD do ML)" }); continue; }
        if (gal.length > 1) { linhas.push({ ...base, nome, sku: sk, full, pulado: "mais de um depósito do vendedor no anúncio: ajuste à mão" }); continue; }
        const loc = gal[0]; const hoje = Number(loc.quantity ?? 0);
        const troca = { model_id: 0, sku: sk, hoje, vai: al.disponivel };
        const linha: any = { ...base, nome, situacao: it.status, up, full, variacoes: [troca], mudam: hoje !== al.disponivel ? 1 : 0 };
        if (enviar && linha.mudam) {
          const corpo = { locations: [{ store_id: loc.store_id, network_node_id: loc.network_node_id, quantity: al.disponivel }] };
          const r = await ml(tk, "PUT", `/user-products/${up}/stock/type/seller_warehouse`, corpo, st.versao ? { "x-version": st.versao } : undefined);
          let conferido: number | null = null;
          if (r.status >= 200 && r.status < 300) {
            await pausa(800);
            const d = await ml(tk, "GET", `/user-products/${up}/stock`);
            conferido = Number(((d.body?.locations ?? []) as any[]).find((l) => l.type === "seller_warehouse")?.quantity ?? NaN);
          }
          linha.enviado = conferido === al.disponivel;
          if (!linha.enviado) linha.erro = r.status >= 200 && r.status < 300 ? `o ML aceitou mas mostra ${conferido}` : `${r.status} ${r.body?.message ?? r.body?.error ?? ""}`.trim();
          await db.from("debug_fulfillment").insert({ modulo: "estoque-envio-ml", etapa: `${x.conta}:${x.mlb}`, status_http: linha.enviado ? 200 : (r.status || 400), resultado: { enviado: corpo, up, de: hoje, para: al.disponivel, conferido, resposta: r.body } });
          if (linha.enviado) await db.from("ml_anuncios").update({ estoque: al.disponivel }).eq("mlb", x.mlb).then(() => null, () => null);
        }
        linhas.push(linha);
      } catch (e) { linhas.push({ ...base, erro: String((e as Error).message ?? e).slice(0, 200) }); }
    }
  }

  const erros = linhas.filter((l) => l.erro);
  if (enviar && erros.length) await avisar("Envio de estoque aos marketplaces: falhou", erros.slice(0, 10).map((l) => `• ${l.mkt === "ml" ? "ML" : "Shopee"} ${l.item} (conta ${l.shop}): ${l.erro}`), "aviso");
  if (parouShopee && !parou) parou = "tempo (Shopee)";
  return { ok: true, enviar, mkt, parou, produtos, kits_fora: fora, anuncios: linhas,
    mudaram: linhas.reduce((t, l) => t + (l.mudam ?? 0), 0), enviados: linhas.filter((l) => l.enviado).length, erros: erros.length };
}

/** base controlada de um SKU (ele mesmo ou o componente único do kit) */
async function baseDe(sku: string): Promise<{ base: string | null; qtd: number }> {
  const { data: s } = await db.from("view_estoque_sistema_saldo").select("sku").eq("sku", sku).maybeSingle();
  if (s) return { base: sku, qtd: 1 };
  const { data: k } = await db.from("produto_kits").select("sku_componente, quantidade").eq("sku_kit", sku);
  const l = (k ?? []) as any[];
  if (l.length === 1) {
    const c = String(l[0].sku_componente);
    const { data: s2 } = await db.from("view_estoque_sistema_saldo").select("sku").eq("sku", c).maybeSingle();
    if (s2) return { base: c, qtd: Number(l[0].quantidade) || 1 };
  }
  return { base: null, qtd: 1 };
}

/** módulos com login da tela de Estoque (vínculos do produto) */
async function moduloVinculos(modulo: string, corpo: Record<string, unknown>, quem: string): Promise<Response> {
  if (modulo === "vinculos") {
    const sku = String(corpo.sku ?? "").trim();
    if (!sku) return json({ ok: false, erro: "envie o sku" }, 400);
    const { base, qtd } = await baseDe(sku);
    if (!base) return json({ ok: true, sku, controlado: false });
    const [{ data: cf }, vinculos] = await Promise.all([db.from("estoque_envio_config").select("shopee, ml, reserva, atualizado_em, atualizado_por").eq("sku", base).maybeSingle(), lerVinculos()]);
    const { data: kits } = await db.from("produto_kits").select("sku_kit").eq("sku_componente", base);
    const familia = [base, ...new Set(((kits ?? []) as any[]).map((k) => String(k.sku_kit)))];
    const { shopee: sh, mlb } = await descobrirAnuncios(familia, vinculos);
    // nomes e SKU pelo espelho
    const itensS = [...sh.values()];
    const [an, va, mla] = await Promise.all([
      itensS.length ? db.from("shopee_anuncios").select("shop_id, item_id, nome, status").in("item_id", itensS.map((x) => x.item)) : Promise.resolve({ data: [] } as any),
      itensS.length ? db.from("shopee_anuncios_variacao").select("shop_id, item_id, model_id, sku, nome_variacao, estoque").in("item_id", itensS.map((x) => x.item)) : Promise.resolve({ data: [] } as any),
      mlb.size ? db.from("ml_anuncios").select("mlb, titulo, status, estoque, logistic_type").in("mlb", [...mlb.keys()]) : Promise.resolve({ data: [] } as any),
    ]);
    const fam = new Set(familia);
    const anuncios: any[] = [];
    for (const x of itensS) {
      const a = ((an.data ?? []) as any[]).find((r) => Number(r.item_id) === x.item && Number(r.shop_id) === x.shop);
      const vs = ((va.data ?? []) as any[]).filter((r) => Number(r.item_id) === x.item && Number(r.shop_id) === x.shop && fam.has(String(r.sku)));
      const vinc = vinculos.filter((v) => v.marketplace === "shopee" && v.conta === String(x.shop) && v.item_id === String(x.item));
      anuncios.push({ mkt: "shopee", conta: String(x.shop), conta_nome: CONTAS_SHOPEE[String(x.shop)] ?? String(x.shop), item_id: String(x.item), nome: a?.nome ?? vinc[0]?.item_nome ?? null, situacao: a?.status ?? null,
        variacoes: vs.map((r) => ({ model_id: String(r.model_id), sku: String(r.sku), nome: r.nome_variacao ?? null, estoque: r.estoque ?? null, deste: String(r.sku) === sku })),
        vinculos: vinc, deste: vs.some((r) => String(r.sku) === sku) || vinc.some((v) => v.sku === sku) });
    }
    for (const x of mlb.values()) {
      const a = ((mla.data ?? []) as any[]).find((r) => String(r.mlb) === x.mlb);
      const vinc = vinculos.filter((v) => v.marketplace === "ml" && v.conta === x.conta && v.item_id === x.mlb);
      anuncios.push({ mkt: "ml", conta: x.conta, conta_nome: CONTAS_ML[x.conta] ?? x.conta, item_id: x.mlb, nome: a?.titulo ?? vinc[0]?.item_nome ?? null, situacao: a?.status ?? null, estoque: a?.estoque ?? null, logistica: a?.logistic_type ?? null,
        sku: x.sku, variacoes: [], vinculos: vinc, deste: x.sku === sku });
    }
    const { data: sd } = await db.from("view_estoque_sistema_saldo").select("saldo").eq("sku", base).maybeSingle();
    const reserva = Number(cf?.reserva ?? RESERVA_PADRAO);
    const disponivel = Math.max(0, Math.floor(Math.max(0, Number(sd?.saldo ?? 0) - reserva) / qtd));
    return json({ ok: true, sku, controlado: true, base, unidades_do_kit: qtd, saldo_base: Number(sd?.saldo ?? 0), disponivel,
      config: cf ? { ...cf, existe: true } : { shopee: false, ml: false, reserva: RESERVA_PADRAO, existe: false }, anuncios, contas: { shopee: CONTAS_SHOPEE, ml: CONTAS_ML } });
  }
  if (modulo === "envio-config") {
    const sku = String(corpo.sku ?? "").trim();
    const { base } = await baseDe(sku);
    if (!base || base !== sku) return json({ ok: false, erro: "a configuração vale para o produto controlado pelo sistema (o produto base, não o kit)" }, 400);
    const reserva = Math.floor(Number(corpo.reserva ?? RESERVA_PADRAO));
    if (!Number.isFinite(reserva) || reserva < 0 || reserva > 100000) return json({ ok: false, erro: "reserva inválida" }, 400);
    const { error } = await db.from("estoque_envio_config").upsert({ sku, shopee: corpo.shopee === true, ml: corpo.ml === true, reserva, atualizado_em: new Date().toISOString(), atualizado_por: quem }, { onConflict: "sku" });
    if (error) return json({ ok: false, erro: error.message }, 500);
    return json({ ok: true });
  }
  if (modulo === "ler-anuncio") {
    const mkt = String(corpo.marketplace ?? ""); const conta = String(corpo.conta ?? "").trim();
    let item = String(corpo.item_id ?? "").trim().toUpperCase().replace(/\s/g, "");
    if (mkt === "shopee") {
      if (!CONTAS_SHOPEE[conta]) return json({ ok: false, erro: "loja da Shopee inválida" }, 400);
      const m = item.match(/(\d{6,})\D*$/); if (!m) return json({ ok: false, erro: "informe o ID do anúncio (só números)" }, 400);
      const id = Number(m[1]); const c = await ctxShopee(Number(conta));
      const bi = await shopee(c, "GET", "/api/v2/product/get_item_base_info", { item_id_list: id });
      const it = bi?.response?.item_list?.[0];
      if (bi?.error || !it) return json({ ok: false, erro: `a Shopee não achou o anúncio ${id} nesta loja (${bi?.error ?? "não encontrado"})` }, 404);
      let variacoes: any[] = [];
      if (it.has_model) {
        const mlst = await shopee(c, "GET", "/api/v2/product/get_model_list", { item_id: id });
        const tiers = (mlst?.response?.tier_variation ?? []) as any[];
        variacoes = ((mlst?.response?.model ?? []) as any[]).map((md) => ({ model_id: String(md.model_id), sku: String(md.model_sku ?? "").trim(), estoque: somaVendedor(md),
          nome: ((md.tier_index ?? []) as number[]).map((ix, i) => tiers[i]?.option_list?.[ix]?.option).filter(Boolean).join(" · ") || null }));
      }
      return json({ ok: true, marketplace: "shopee", conta, item_id: String(id), nome: it.item_name, situacao: it.item_status, sku: String(it.item_sku ?? "").trim(), estoque: it.has_model ? null : somaVendedor(it), variacoes });
    }
    if (mkt === "ml") {
      if (!CONTAS_ML[conta]) return json({ ok: false, erro: "conta do Mercado Livre inválida" }, 400);
      const m = item.match(/(MLB)?(\d{6,})/); if (!m) return json({ ok: false, erro: "informe o código do anúncio (MLB…)" }, 400);
      item = "MLB" + m[2];
      const tk = await tokenMl(conta);
      const g = await ml(tk, "GET", `/items/${item}?attributes=id,title,status,seller_id,user_product_id,variations,attributes,shipping`);
      if (g.status !== 200) return json({ ok: false, erro: `o ML não achou o anúncio ${item} (${g.status})` }, 404);
      if (String(g.body.seller_id) !== conta) return json({ ok: false, erro: "o anúncio é de outra conta" }, 400);
      let galpao: number | null = null, full: number | null = null;
      if (g.body.user_product_id) {
        const st = await ml(tk, "GET", `/user-products/${g.body.user_product_id}/stock`);
        const locs = (st.body?.locations ?? []) as any[];
        const gl = locs.filter((l) => l.type === "seller_warehouse"); if (gl.length) galpao = gl.reduce((t, l) => t + (Number(l.quantity) || 0), 0);
        full = locs.filter((l) => l.type === "meli_facility").reduce((t, l) => t + (Number(l.quantity) || 0), 0);
      }
      const attrSku = ((g.body.attributes ?? []) as any[]).find((a) => a.id === "SELLER_SKU")?.value_name ?? null;
      return json({ ok: true, marketplace: "ml", conta, item_id: item, nome: g.body.title, situacao: g.body.status, sku: attrSku, estoque: galpao, full, logistica: g.body.shipping?.logistic_type ?? null,
        variacoes: [], variacoes_antigas: Array.isArray(g.body.variations) && g.body.variations.length > 0, sem_galpao: galpao == null });
    }
    return json({ ok: false, erro: "marketplace inválido" }, 400);
  }
  if (modulo === "vincular") {
    const mkt = String(corpo.marketplace ?? ""); const conta = String(corpo.conta ?? "").trim(); const item = String(corpo.item_id ?? "").trim();
    const model = String(corpo.model_id ?? "").trim(); const sku = String(corpo.sku ?? "").trim();
    if (mkt === "shopee" ? !CONTAS_SHOPEE[conta] : mkt === "ml" ? !CONTAS_ML[conta] : true) return json({ ok: false, erro: "marketplace ou conta inválidos" }, 400);
    if (!/^(MLB)?\d{6,}$/.test(item)) return json({ ok: false, erro: "anúncio inválido" }, 400);
    const { base } = await baseDe(sku);
    if (!base) return json({ ok: false, erro: `o ${sku} não é controlado pelo sistema nem é kit de um produto controlado` }, 400);
    const { error } = await db.from("estoque_envio_vinculo").upsert({ marketplace: mkt, conta, item_id: item, model_id: mkt === "ml" ? "" : model, sku,
      item_nome: String(corpo.item_nome ?? "").slice(0, 200) || null, model_nome: String(corpo.model_nome ?? "").slice(0, 120) || null, criado_por: quem, criado_em: new Date().toISOString() },
      { onConflict: "marketplace,conta,item_id,model_id" });
    if (error) return json({ ok: false, erro: error.message }, 500);
    return json({ ok: true, base });
  }
  if (modulo === "desvincular") {
    const id = Number(corpo.id);
    if (!Number.isFinite(id)) return json({ ok: false, erro: "vínculo inválido" }, 400);
    const { error } = await db.from("estoque_envio_vinculo").delete().eq("id", id);
    if (error) return json({ ok: false, erro: error.message }, 500);
    return json({ ok: true });
  }
  return json({ ok: false, erro: "modulo desconhecido" }, 400);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url); const inicio = Date.now();
  let corpoReq: Record<string, unknown> = {};
  if (req.method === "POST") { try { corpoReq = (await req.json()) ?? {}; } catch { corpoReq = {}; } }
  const modulo = String(corpoReq.modulo ?? u.searchParams.get("modulo") ?? "previa");
  try {
    if (modulo === "enviar" || modulo === "enviar-shopee") {
      const pedido = String(corpoReq.mkt ?? u.searchParams.get("mkt") ?? "");
      const mkt = modulo === "enviar-shopee" ? "shopee" : pedido === "shopee" || pedido === "ml" ? pedido : "todos";
      const rv = corpoReq.reserva ?? u.searchParams.get("reserva");
      const reserva = rv == null || rv === "" ? undefined : Math.max(0, Number(rv) || 0); // só na simulação: o envio real usa a reserva configurada
      const enviar = String(corpoReq.confirmar ?? u.searchParams.get("confirmar") ?? "") === "1" || corpoReq.confirmar === true;
      return json(await enviarMarketplaces(enviar, mkt as "shopee" | "ml" | "todos", reserva, inicio));
    }
    if (modulo === "vinculos" || modulo === "envio-config" || modulo === "ler-anuncio" || modulo === "vincular" || modulo === "desvincular") {
      const q = await usuario(req); if (!q.ok) return json({ ok: false, erro: q.erro }, q.status ?? 401);
      return await moduloVinculos(modulo, corpoReq, q.nome ?? "usuário");
    }
    if (modulo === "kits-app") {
      const enviar = String(corpoReq.confirmar ?? u.searchParams.get("confirmar") ?? "") === "1" || corpoReq.confirmar === true;
      return json(await kitsApp(enviar, inicio));
    }
    if (modulo === "saldo") {
      const sku = (u.searchParams.get("sku") ?? "").trim();
      const { data: p } = await db.from("produtos").select("sku, id_tiny, nome").eq("sku", sku).maybeSingle();
      if (!p?.id_tiny) return json({ ok: false, erro: "produto sem cadastro no Tiny" }, 404);
      const r = await tiny(await tokenOttz(), "GET", `/estoque/${p.id_tiny}`);
      if (r.status !== 200) return json({ ok: false, erro: `o Tiny respondeu ${r.status}` }, 502);
      return json({ ok: true, sku, nome: p.nome, saldo: r.body?.saldo, reservado: r.body?.reservado, disponivel: r.body?.disponivel,
        depositos: ((r.body?.depositos ?? []) as any[]).map((d) => ({ nome: d.nome, saldo: d.saldo, reservado: d.reservado, disponivel: d.disponivel })) });
    }
    if (modulo === "devolucao-entrada") {
      const q = await usuario(req); if (!q.ok) return json({ ok: false, erro: q.erro }, q.status ?? 401);
      const devId = String(corpoReq.devolucao_id ?? "");
      const { data: dev } = await db.from("devolucoes_recebidas").select("id, order_sn, status").eq("id", devId).maybeSingle();
      if (!dev) return json({ ok: false, erro: "devolução não encontrada" }, 404);
      const nada = (motivo: string) => json({ ok: true, nada: true, motivo });
      if (dev.status !== "conferida") return nada("a devolução ainda não foi conferida");
      const { data: vendas } = await db.from("nfe_emissao").select("id, numero, serie, pedido_ref, dados, autorizada_em").eq("ambiente", 1).eq("operacao", "venda").eq("estado", "autorizada").eq("pedido_ref", String(dev.order_sn)).limit(1);
      const venda = ((vendas ?? []) as Nota[])[0];
      if (!venda) return nada("a venda não tem nota do sistema: a entrada não é feita por aqui");
      const est = (venda.dados?.estoque ?? null) as any;
      if (est?.estado !== "ok") return nada(`a saída desta venda não foi baixada no Tiny (${est?.estado ?? "aguardando"}): não há o que devolver ao estoque`);
      const naNota = new Map<string, number>();
      for (const i of (venda.dados?.itens ?? []) as any[]) naNota.set(String(i.sku), (naNota.get(String(i.sku)) ?? 0) + Number(i.qtd ?? 0));
      const { data: its } = await db.from("devolucao_recebida_itens").select("sku, qtd_recebida, estado").eq("devolucao_id", devId);
      const bons = ((its ?? []) as any[]).filter((i) => i.estado === "ok" && Number(i.qtd_recebida) > 0);
      const quer = new Map<string, number>(); const fora: string[] = [];
      for (const i of bons) {
        const sku = String(i.sku); const qtd = Number(i.qtd_recebida);
        if (naNota.has(sku)) { quer.set(sku, (quer.get(sku) ?? 0) + qtd); continue; }
        const { data: kit } = await db.from("produto_kits").select("sku_componente, quantidade").eq("sku_kit", sku);
        const comps = ((kit ?? []) as any[]).filter((k) => naNota.has(String(k.sku_componente)));
        if (!comps.length) { fora.push(sku); continue; }
        for (const k of comps) quer.set(String(k.sku_componente), (quer.get(String(k.sku_componente)) ?? 0) + qtd * (Number(k.quantidade) || 1));
      }
      const feitos = ((est.devolvido ?? []) as any[]).filter((x) => x.ok !== false); // ok nulo = envio sem resposta: não repete
      const soma = (f: (x: any) => boolean) => feitos.filter(f).reduce((a, x) => a + Number(x.qtd ?? 0), 0);
      const plano = [...quer.entries()].map(([sku, qtd]) => ({ sku, qtd: Math.min(qtd - soma((x) => x.sku === sku && x.devolucao_id === devId), (naNota.get(sku) ?? 0) - soma((x) => x.sku === sku)) })).filter((x) => x.qtd > 0);
      if (corpoReq.confirmar !== true) return json({ ok: true, previa: true, nota: venda.numero, pedido: venda.pedido_ref, entra: plano, fora_da_nota: fora });
      if (!plano.length) return json({ ok: true, nada: true, motivo: fora.length ? `os itens recebidos não estão na nota de venda (${fora.join(", ")})` : "nada novo a devolver ao estoque", fora_da_nota: fora });
      const { data: ps } = await db.from("produtos").select("sku, id_tiny, custo").in("sku", plano.map((x) => x.sku));
      const prod = new Map(((ps ?? []) as any[]).map((p) => [String(p.sku), p]));
      const token = await tokenOttz(); const lista = [...((est.devolvido ?? []) as any[])]; const entrou: any[] = []; const erros: string[] = [];
      for (const x of plano) {
        const p = prod.get(x.sku);
        if (!p?.id_tiny) { erros.push(`${x.sku}: sem cadastro no Tiny`); continue; }
        const reg: any = { sku: x.sku, qtd: x.qtd, devolucao_id: devId, em: new Date().toISOString(), por: q.nome, ok: null };
        lista.push(reg); await gravar(venda, { ...est, devolvido: lista });
        let r: { status: number; body: any } | null = null;
        try { r = await tiny(token, "POST", `/estoque/${p.id_tiny}`, { deposito: { id: GERAL }, tipo: "E", data: agoraBRT(), quantidade: x.qtd, precoUnitario: Math.round(Number(p.custo ?? 0) * 10000) / 10000,
          observacoes: `Devolucao recebida ${venda.pedido_ref} - NF ${venda.numero}/${venda.serie} (app - ${q.nome})` }); }
        catch { erros.push(`${x.sku}: o Tiny não respondeu — confira o extrato do produto antes de lançar à mão`); await pausa(500); continue; } // fica ok nulo: não repete
        const okT = r.status >= 200 && r.status < 300;
        reg.ok = okT; reg.id_lancamento = r.body?.idLancamento ?? null; if (!okT) reg.erro = erroTiny(r.body) || `o Tiny respondeu ${r.status}`;
        await gravar(venda, { ...est, devolvido: lista });
        await db.from("debug_fulfillment").insert({ modulo: "estoque-lancamento", etapa: x.sku, status_http: r.status, resultado: { sku: x.sku, tipo: "E", quantidade: x.qtd, obs: `devolução recebida ${venda.pedido_ref}`, por: q.nome, erro: okT ? null : reg.erro } });
        if (okT) {
          entrou.push({ sku: x.sku, qtd: x.qtd });
          await db.from("estoque_movimento").insert({ sku: x.sku, deposito: "Geral", tipo: "E", quantidade: x.qtd, custo_unit: Number(p.custo ?? 0) || null, origem: "devolucao", ref: `${devId}:${Date.now()}`,
            descricao: `devolução recebida · NF ${venda.numero}/${venda.serie} · ${venda.pedido_ref}`, por: q.nome, tiny_estado: "lancado", tiny_em: new Date().toISOString() }).then(() => null, () => null);
        } else erros.push(`${x.sku}: ${reg.erro}`);
        await pausa(500);
      }
      return json({ ok: erros.length === 0, entrou, erros, fora_da_nota: fora, erro: erros.length ? erros.join(" · ") : undefined });
    }
    if (modulo === "produto" || modulo === "lancar") {
      const q = await usuario(req); if (!q.ok) return json({ ok: false, erro: q.erro }, q.status ?? 401);
      const sku = String(corpoReq.sku ?? u.searchParams.get("sku") ?? "").trim();
      const { data: p } = await db.from("produtos").select("sku, id_tiny, nome, tipo, custo, ativo").eq("sku", sku).maybeSingle();
      if (!p) return json({ ok: false, erro: "produto não encontrado no catálogo" }, 404);
      if (!p.id_tiny) return json({ ok: false, erro: "produto sem cadastro no Tiny" }, 404);
      const token = await tokenOttz();
      if (modulo === "produto") {
        const dias = Math.min(Math.max(Number(corpoReq.dias ?? 60) || 60, 1), 180);
        const [vivo, fulls, kits, comp, extrato] = await Promise.all([
          saldoAoVivo(token, p as any),
          db.from("estoque_fulfillment").select("marketplace, shop_id, warehouse, sku_marketplace, sellable, reserved, in_transit, unsellable, atualizado_em").eq("sku", sku),
          db.from("produto_kits").select("sku_kit, nome_kit, quantidade").eq("sku_componente", sku).limit(200),
          db.from("produto_kits").select("sku_componente, nome_componente, quantidade").eq("sku_kit", sku).limit(50),
          extratoDoApp(sku, dias),
        ]);
        return json({ ok: true, produto: { sku: p.sku, nome: p.nome, tipo: p.tipo, custo: p.custo }, tiny: vivo, fulls: fulls.data ?? [], kits_que_levam: kits.data ?? [], composicao: comp.data ?? [], extrato, dias });
      }
      // lançamento manual no depósito Geral
      if (String(p.tipo ?? "S") !== "S") return json({ ok: false, erro: p.tipo === "K" ? "kit não tem estoque próprio: lance no produto da composição" : "produto com variações não tem estoque próprio: lance na variação" }, 400);
      const tipo = String(corpoReq.tipo ?? "").toUpperCase(); const qtd = Number(corpoReq.quantidade);
      if (!["E", "S", "B"].includes(tipo)) return json({ ok: false, erro: "tipo deve ser E (entrada), S (saída) ou B (balanço)" }, 400);
      if (!Number.isFinite(qtd) || qtd < 0 || (tipo !== "B" && qtd <= 0) || qtd > 100000) return json({ ok: false, erro: "quantidade inválida" }, 400);
      const obs = String(corpoReq.obs ?? "").trim().slice(0, 200);
      if (!obs) return json({ ok: false, erro: "escreva o motivo do lançamento" }, 400);
      const vivo = await saldoAoVivo(token, p as any);
      if (!vivo.ok || !vivo.geral) return json({ ok: false, erro: vivo.ok ? "o produto não tem o depósito Geral no Tiny" : vivo.erro }, 502);
      const antes = vivo.geral.saldo; const depois = tipo === "B" ? qtd : tipo === "E" ? antes + qtd : antes - qtd;
      if (corpoReq.confirmar !== true) return json({ ok: true, previa: true, sku, nome: p.nome, tipo, quantidade: qtd, saldo_hoje: antes, reservado: vivo.geral.reservado, saldo_depois: depois, aviso: tipo === "B" && antes === qtd ? "o saldo já é esse: nada será lançado" : depois < 0 ? "o saldo vai ficar negativo" : null });
      if (tipo === "B" && antes === qtd) return json({ ok: true, nada: true, saldo: antes });
      const reg = { sku, tipo, quantidade: qtd, obs, por: q.nome, saldo_antes: antes };
      await db.from("debug_fulfillment").insert({ modulo: "estoque-lancamento", etapa: sku, status_http: 0, resultado: { ...reg, fase: "enviando" } });
      const corpoT = { deposito: { id: GERAL }, tipo, data: agoraBRT(), quantidade: qtd, precoUnitario: Math.round(Number(p.custo ?? 0) * 10000) / 10000, observacoes: `${obs} (app - ${q.nome})` };
      let r: { status: number; body: any };
      try { r = await tiny(token, "POST", `/estoque/${p.id_tiny}`, corpoT); }
      catch (e) {
        await db.from("debug_fulfillment").insert({ modulo: "estoque-lancamento", etapa: sku, status_http: 599, resultado: { ...reg, erro: "o Tiny não respondeu: " + String((e as Error).message ?? e).slice(0, 150) } });
        return json({ ok: false, erro: "o Tiny não respondeu. Atualize o saldo do produto antes de tentar de novo: o lançamento pode ter entrado." }, 502);
      }
      const okT = r.status >= 200 && r.status < 300;
      const novo = okT ? await saldoAoVivo(token, p as any) : null;
      await db.from("debug_fulfillment").insert({ modulo: "estoque-lancamento", etapa: sku, status_http: r.status, resultado: { ...reg, id_lancamento: r.body?.idLancamento ?? null, saldo_depois: novo && novo.ok ? novo.geral?.saldo ?? null : null, erro: okT ? null : erroTiny(r.body) || null } });
      if (!okT) return json({ ok: false, erro: erroTiny(r.body) || `o Tiny respondeu ${r.status}` }, 502);
      // v4: livro de estoque (melhor-esforço: se a tabela ainda não existe, fica só o registro acima)
      await db.from("estoque_movimento").insert({ sku, deposito: "Geral", tipo, quantidade: qtd, custo_unit: Number(p.custo ?? 0) || null, origem: "manual", descricao: "lançamento manual pela tela de Estoque",
        obs, por: q.nome, tiny_estado: "lancado", tiny_em: new Date().toISOString() }).then(() => null, () => null);
      return json({ ok: true, saldo_antes: antes, saldo_depois: novo && novo.ok ? novo.geral?.saldo ?? null : depois });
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
        await gravar(n, { estado: "pulado", em: new Date().toISOString(), tiny_pedido_id: idPedido, detalhe: "pedido cancelado: nada a baixar; a nota vai para a devolução automática" });
        problemas.push(`${n.pedido_ref} (NF ${n.numero}/${n.serie}): pedido CANCELADO com nota emitida — nada foi baixado; a venda entra na fila da devolução automática`); continue;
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
