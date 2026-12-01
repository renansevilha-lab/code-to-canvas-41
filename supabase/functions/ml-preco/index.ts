// ============================================================================
// Edge Function: ml-preco v1 (01/dez/2026) — Pedidos Integrados › "Preço e promoção" › Mercado Livre
// ----------------------------------------------------------------------------
// Pedido do dono: alterar o PREÇO CHEIO do anúncio (conta Ottz) com a margem do preço novo e confirmação.
//   POST ?modulo=previa  {mlb, preco?}   → lê o anúncio ao vivo e calcula a margem hoje × preço novo. Só lê.
//   POST ?modulo=aplicar {mlb, preco, preco_visto, confirmar: true, ciente?: true}
//        → refaz a conferência, PUT /items/{mlb} {price} UMA vez (sem repetição), relê e registra.
// Comissão e FRETE são os do Mercado Livre PARA CADA PREÇO: o frete do vendedor muda de faixa com o preço
// (medido em 01/12 no MLB4203321827: 46,67 = 9,25 · 78,99 = 10,55 · 79,00 = 29,45).
// Bloqueia: anúncio de outra conta, encerrado, com variações antigas, com automação de preço (o ML recusa desde
// 18/03/2026) ou em promoção (mudar o preço cheio pode derrubar a promoção). Não conseguir conferir = não envia.
// Sessão de usuário com o módulo `ads`. Registro em debug_fulfillment (modulo 'ml-preco', etapa = MLB).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const db = createClient(SB_URL, SRK);
const ML = "https://api.mercadolibre.com";
const UID = 1107117809; // Ottz: a única conta com os anúncios espelhados
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const r2 = (v: number) => Math.round(v * 100) / 100;
const num = (v: unknown): number | null => { const n = v == null || v === "" ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
const brl = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

async function exigirAcesso(req: Request): Promise<{ nome: string | null } | Response> {
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  let pl: Record<string, unknown> = {};
  try { pl = JSON.parse(atob(bearer.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch { /* sem jwt */ }
  if (pl.role !== "authenticated") return json({ ok: false, erro: "faça login no app (sessão de usuário exigida)" }, 401);
  const doUsuario = createClient(SB_URL, ANON || SRK, { global: { headers: { Authorization: `Bearer ${bearer}` } } });
  const { data, error } = await doUsuario.rpc("tem_modulo", { p_modulo: "ads" });
  if (error || data !== true) return json({ ok: false, erro: "seu usuário não tem acesso para alterar preços (módulo ADS)" }, 403);
  const { data: perfil } = await db.from("perfis_usuario").select("nome").eq("user_id", String(pl.sub ?? "")).maybeSingle();
  return { nome: (perfil?.nome as string) ?? (pl.email as string) ?? null };
}

type Resp = { status: number; body: any };
async function ml(token: string, metodo: string, path: string, corpo?: unknown): Promise<Resp> {
  try {
    const r = await fetch(`${ML}${path}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    });
    const txt = await r.text();
    let body: any = null; try { body = txt ? JSON.parse(txt) : null; } catch { body = { message: txt.slice(0, 300) }; }
    return { status: r.status, body };
  } catch (e) { return { status: 0, body: { message: (e as Error).message } }; }
}
const erroMl = (b: any) => [b?.message, b?.error, ...((Array.isArray(b?.cause) ? b.cause : []) as any[]).map((c) => c?.message ?? c?.code)].filter(Boolean).join(" · ").slice(0, 400);

type Conta = { preco: number; comissao: number | null; frete: number | null; imposto: number; cmv: number | null; mc: number | null; mc_pct: number | null };

async function conferir(token: string, mlb: string, novo: number | null) {
  const pendencias: string[] = [], avisos: string[] = [];
  const [it, aut, pro, pre] = await Promise.all([
    ml(token, "GET", `/items/${mlb}?attributes=id,title,seller_id,status,price,original_price,category_id,listing_type_id,catalog_listing,variations,tags,item_relations,permalink`),
    ml(token, "GET", `/pricing-automation/items/${mlb}/automation`),
    ml(token, "GET", `/seller-promotions/items/${mlb}?app_version=v2`),
    ml(token, "GET", `/items/${mlb}/prices`),
  ]);
  if (it.status !== 200 || !it.body?.id) throw new Error(`não consegui ler o anúncio no Mercado Livre: ${erroMl(it.body) || it.status}`);
  const item = it.body;
  const atual = num(item.price);
  if (String(item.seller_id) !== String(UID)) pendencias.push("este anúncio não é da conta Ottz");
  if (!["active", "paused"].includes(item.status)) pendencias.push(`o anúncio está "${item.status}" no Mercado Livre`);
  if ((item.variations ?? []).length) pendencias.push("este anúncio tem variações no modelo antigo: altere o preço no painel do Mercado Livre");
  if (atual == null || atual <= 0) pendencias.push("o Mercado Livre não informou o preço de hoje");

  if (aut.status === 200) pendencias.push("este anúncio está com a automação de preços do Mercado Livre: desligue a automação no painel antes de alterar o preço");
  else if (aut.status !== 404) pendencias.push(`não consegui conferir a automação de preços (${erroMl(aut.body) || aut.status}); tente de novo`);

  if (pro.status === 200 && Array.isArray(pro.body)) {
    const dentro = pro.body.filter((p: any) => ["started", "pending"].includes(String(p.status)));
    if (dentro.length) pendencias.push(`o anúncio está em promoção (${dentro.map((p: any) => p.name || p.type).join(", ")}): tire da promoção antes, senão a mudança pode derrubá-la`);
  } else if (pro.status !== 404) pendencias.push(`não consegui conferir as promoções (${erroMl(pro.body) || pro.status}); tente de novo`);
  if (num(item.original_price) != null) pendencias.push("o Mercado Livre mostra um desconto ativo neste anúncio: tire a promoção antes");

  if (pre.status === 200) {
    const padrao = ((pre.body?.prices ?? []) as any[]).filter((p) => p.type === "standard");
    if (padrao.length > 1) avisos.push("este anúncio tem mais de um preço (outro canal ou por quantidade): confira os outros no painel do Mercado Livre");
  }
  if (((item.tags ?? []) as string[]).includes("standard_price_by_quantity")) avisos.push("este anúncio tem preço por quantidade para empresas: ele não é alterado por aqui");
  const relacionados = ((item.item_relations ?? []) as any[]).map((x) => String(x.id)).filter((x) => /^MLB\d+$/.test(x));
  if (relacionados.length) avisos.push(`o Mercado Livre liga este anúncio a ${relacionados.join(", ")}: confira depois se o preço dele mudou junto`);
  if (item.catalog_listing) avisos.push("anúncio de catálogo: o preço novo pode mudar quem ganha a vitrine");

  // ---- margem: a conta da tela de Promoções, com o frete e a comissão de CADA preço e o custo vigente
  const { data: an } = await db.from("ml_anuncios").select("sku, titulo").eq("mlb", mlb).maybeSingle();
  const sku = (an?.sku as string) ?? null;
  let cmv: number | null = null, aliquota = 0.10, freteMedio: number | null = null;
  if (sku) {
    const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
    const [c, p, f, cs] = await Promise.all([
      db.rpc("cmv_na_data", { p_sku: sku, p_data: hoje }),
      db.from("produtos").select("aliquota_imposto").eq("sku", sku).maybeSingle(),
      db.from("ml_frete_sku").select("frete_vendedor").eq("sku", sku).maybeSingle(),
      db.rpc("cmv_sku", { p_sku: sku }),
    ]);
    cmv = c.error ? null : num(c.data);
    if (p.error) avisos.push("não consegui ler o imposto do produto: usei 10%");
    aliquota = num(p.data?.aliquota_imposto) ?? 0.10;
    freteMedio = f.error ? null : num(f.data?.frete_vendedor);
    const cad = cs.error ? null : num(cs.data);
    if (cmv != null && cad != null && Math.abs(cmv - cad) >= 0.01) avisos.push(`o custo em uso hoje é ${brl(cmv)} (no cadastro está ${brl(cad)}), por isso a margem pode diferir da janela anterior`);
  }
  if (cmv == null) avisos.push(sku ? `o SKU ${sku} está sem custo: não dá para calcular a margem` : "não achei o SKU deste anúncio: não dá para calcular a margem");

  const calcular = async (preco: number): Promise<Conta> => {
    const [fee, fr] = await Promise.all([
      ml(token, "GET", `/sites/MLB/listing_prices?price=${preco}&category_id=${item.category_id}&listing_type_id=${item.listing_type_id}`),
      ml(token, "GET", `/users/${UID}/shipping_options/free?item_id=${mlb}&item_price=${preco}&verbose=true`),
    ]);
    const comissao = fee.status === 200 ? num(fee.body?.sale_fee_amount) : null;
    const frete = fr.status === 200 ? num(fr.body?.coverage?.all_country?.list_cost) : null;
    const imposto = r2(preco * aliquota);
    const mc = comissao != null && frete != null && cmv != null ? r2(preco - comissao - frete - imposto - cmv) : null;
    return { preco, comissao, frete, imposto, cmv, mc, mc_pct: mc != null ? Math.round((mc / preco) * 10000) / 10000 : null };
  };
  const [hojeC, novoC] = await Promise.all([
    atual ? calcular(atual) : Promise.resolve(null),
    novo != null && novo !== atual ? calcular(novo) : Promise.resolve(null),
  ]);
  if (hojeC?.frete != null && freteMedio != null && Math.abs(hojeC.frete - freteMedio) >= 1) {
    avisos.push(`o frete que o Mercado Livre informa para o preço de hoje (${brl(hojeC.frete)}) é diferente do frete usual das nossas vendas (${brl(freteMedio)}): trate a margem como estimativa`);
  }

  let ciencia: string | null = null;
  if (novo != null && atual) {
    if (novo === atual) pendencias.push("o preço novo é igual ao de hoje");
    else {
      const motivos: string[] = [];
      const varia = novo / atual - 1;
      if (Math.abs(varia) > 0.3) motivos.push(`o preço ${varia > 0 ? "sobe" : "cai"} ${Math.abs(varia * 100).toFixed(0)}%`);
      if (novoC?.mc != null && novoC.mc < 0) motivos.push("a margem fica negativa");
      if (novoC && novoC.mc == null) motivos.push("não deu para calcular a margem do preço novo");
      if (novoC?.mc != null && hojeC?.mc != null && novo > atual && novoC.mc < hojeC.mc) motivos.push("o preço sobe, mas a margem em reais diminui");
      if (motivos.length) ciencia = motivos.join("; ");
      if (novoC?.frete != null && hojeC?.frete != null && Math.abs(novoC.frete - hojeC.frete) >= 0.01) {
        avisos.push(`o frete pago por nós muda de ${brl(hojeC.frete)} para ${brl(novoC.frete)} com o preço novo`);
      }
    }
  }
  return {
    mlb, sku, titulo: item.title ?? an?.titulo ?? null, status: item.status as string, catalogo: !!item.catalog_listing, relacionados,
    preco_atual: atual, hoje: hojeC, novo: novoC, pendencias, avisos, exige_ciencia: ciencia,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const acesso = await exigirAcesso(req);
  if (acesso instanceof Response) return acesso;
  try {
    const modulo = new URL(req.url).searchParams.get("modulo") || "previa";
    if (!["previa", "aplicar"].includes(modulo)) return json({ ok: false, erro: "módulo desconhecido" }, 400);
    const b = await req.json().catch(() => ({})) as Record<string, unknown>;
    const mlb = String(b.mlb ?? "").trim().toUpperCase();
    if (!/^MLB\d{6,}$/.test(mlb)) return json({ ok: false, erro: "informe o anúncio (MLB)" }, 400);
    const bruto = num(b.preco);
    const preco = bruto == null ? null : r2(bruto);
    if (bruto != null && (bruto <= 0 || Math.abs(bruto - (preco as number)) > 1e-6)) return json({ ok: false, erro: "preço inválido (use até 2 casas decimais)" }, 400);

    const { data: tk } = await db.from("oauth_tokens_ml").select("access_token, expires_at").eq("user_id", UID).maybeSingle();
    if (!tk) throw new Error("conta do Mercado Livre não conectada");
    if (new Date(tk.expires_at as string) < new Date()) throw new Error("token do Mercado Livre vencido: a renovação roda de 30 em 30 min, tente de novo em instantes");
    const token = String(tk.access_token);

    const c = await conferir(token, mlb, preco);
    if (modulo === "previa") return json({ ok: true, modulo, ...c });

    // ---- aplicar
    if (b.confirmar !== true) return json({ ok: false, erro: "falta a confirmação" }, 400);
    if (preco == null) return json({ ok: false, erro: "informe o preço novo" }, 400);
    const visto = num(b.preco_visto);
    if (visto == null || c.preco_atual == null || Math.abs(visto - c.preco_atual) >= 0.005) {
      return json({ ok: false, erro: `o preço no Mercado Livre mudou (agora é ${c.preco_atual != null ? brl(c.preco_atual) : "desconhecido"}): confira de novo` }, 409);
    }
    if (c.pendencias.length) return json({ ok: false, erro: "não dá para alterar", pendencias: c.pendencias }, 409);
    if (c.exige_ciencia && b.ciente !== true) return json({ ok: false, erro: `marque que está ciente: ${c.exige_ciencia}` }, 409);

    // registra ANTES de enviar; sem registro, não envia
    const base = { mlb, sku: c.sku, de: c.preco_atual, para: preco, por: acesso.nome, mc_de: c.hoje?.mc ?? null, mc_para: c.novo?.mc ?? null, ciente: c.exige_ciencia };
    const { data: reg, error: eReg } = await db.from("debug_fulfillment").insert({ modulo: "ml-preco", etapa: mlb, status_http: null, resultado: { ...base, estado: "enviando" } }).select("id").single();
    if (eReg || !reg) throw new Error(`não consegui registrar a alteração, então nada foi enviado: ${eReg?.message ?? ""}`);

    const put = await ml(token, "PUT", `/items/${mlb}`, { price: preco });
    // só a releitura diz se mudou (mesmo quando a resposta se perde no caminho)
    const recusado = put.status >= 400 && put.status < 500 && put.status !== 408;
    let lido: number | null = null;
    for (let i = 0; i < (recusado ? 1 : 3); i++) {
      await sleep(1500);
      const g = await ml(token, "GET", `/items/${mlb}?attributes=id,price`);
      if (g.status === 200) { lido = num(g.body?.price); if (lido === preco) break; }
    }
    const mudou = lido === preco;
    const estado = mudou ? "alterado" : recusado ? "recusado" : "incerto";
    const motivo = put.status === 200 ? null : erroMl(put.body) || `HTTP ${put.status}`;
    const avisosFim: string[] = [];
    const { error: eUp } = await db.from("debug_fulfillment").update({ status_http: put.status, resultado: { ...base, estado, lido, motivo } }).eq("id", reg.id);
    if (eUp) avisosFim.push("o resultado não foi gravado no histórico");
    if (!mudou) {
      return json({
        ok: false, estado, lido,
        erro: recusado
          ? `o Mercado Livre recusou: ${motivo}${lido != null ? `. O preço continua ${brl(lido)}` : ". Não consegui reler o preço: confira o anúncio"}`
          : `enviei uma vez, mas não consegui confirmar a mudança${lido != null ? ` (o Mercado Livre ainda mostra ${brl(lido)})` : ""}${motivo ? `: ${motivo}` : ""}. Confira o anúncio antes de tentar de novo`,
      }, 502);
    }
    const { error: eA } = await db.from("ml_anuncios").update({ preco, preco_original: null }).eq("mlb", mlb);
    // as promoções disponíveis foram calculadas sobre o preço antigo: saem do espelho e a tela pede as novas ao ML
    const { error: eP } = await db.from("ml_promocao_itens").delete().eq("mlb", mlb).eq("status", "candidate");
    if (eA || eP) avisosFim.push("o preço mudou no Mercado Livre, mas a lista do sistema só atualiza na próxima sincronização");
    return json({ ok: true, modulo, estado, mlb, de: c.preco_atual, para: lido, mc: c.novo?.mc ?? null, mc_pct: c.novo?.mc_pct ?? null, avisos: avisosFim });
  } catch (e) {
    return json({ ok: false, erro: (e as Error).message }, 500);
  }
});
