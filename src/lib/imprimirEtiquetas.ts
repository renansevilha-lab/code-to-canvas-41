// Impressão de etiquetas (Shopee por lote, Mercado Livre e TikTok pedido a pedido).
// Saiu de src/routes/separacao.tsx (15/dez/2026) para o Monitoramento reimprimir a TAG pelo mesmo caminho.
import { toast } from "sonner";
import { EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY, supabaseExternal } from "@/integrations/supabase/external-client";
import { pdfParaZpl } from "@/lib/pdfZpl";

export interface ImprimirResponse {
  modulo: string;
  tag: string;
  printnode_job_id: number;
  etiquetas_enviadas: number;
  pedidos_no_lote: number;
  etiquetas_prontas: number;
  ja_impressos_pulados?: number;
  pedidos_impressos?: string[];
  aviso: string | null;
  erro?: string;
  /** false = o servidor não imprimiu nada (lote com mais de 50 da loja, etiqueta ainda não gerada, já impresso...) */
  ok?: boolean;
  mensagem?: string;
}

/** Qual LOJA Shopee — só faz sentido quando marcaToCanal() === "shopee". */
export function marcaToLoja(m: string | null): "ottz" | "svl" | "tiktok" | null {
  if (!m) return null;
  const s = m.toLowerCase();
  // TikTok PRIMEIRO: o canal se chama "TikTok Shop l Bumi Pet" e casaria o
  // "bumi" da SVL logo abaixo, mandando pedido TikTok para a etiqueta Shopee.
  if (s.includes("tiktok")) return "tiktok";
  if (s.includes("ottz")) return "ottz";
  // "Bumi Pet [Shopee]" = a SVL renomeada no Tiny (mesmo shop 759046323).
  // Sem esta grafia o botão de imprimir morria com "TikTok não usa etiqueta"
  // e o fluxo por SKU pulava os lotes da SVL em silêncio.
  if (s.includes("svl") || s.includes("sevilla") || s.includes("bumi")) return "svl";
  return null;
}

/**
 * Qual MARKETPLACE — decide a rota de impressão (Shopee = ZPL pelo
 * shopee-sync-ads; ML = PDF pelo ml-etiqueta). Antes disso "Mercado Livre
 * (Ottz Pet)" casava o "ottz" do marcaToLoja e ia parar na rota da Shopee.
 */
/**
 * A etiqueta do ML sai pelo token da conta OTTZ. Os pedidos "[SVLL] Mercado
 * Livre" sao da segunda conta, que NAO esta integrada — a API do ML responde
 * 403 e nao ha o que fazer pelo app (tem que imprimir pelo painel do ML).
 * Saber disso aqui evita o operador clicar e tomar erro na bancada.
 */
export function mlContaIntegrada(m: string | null): boolean {
  const s = (m ?? "").toLowerCase();
  return !(s.includes("svl") || s.includes("sevilla") || s.includes("bumi"));
}

export function marcaToCanal(m: string | null): "shopee" | "mercadolivre" | "tiktok" | "nuvemshop" | "outro" {
  if (!m) return "outro";
  const s = m.toLowerCase();
  if (s.includes("tiktok")) return "tiktok";
  if (s.includes("nuvemshop")) return "nuvemshop";
  if (s.includes("mercado livre") || s.includes("mercadolivre") || s.includes("meli")) {
    return "mercadolivre";
  }
  if (s.includes("shopee")) return "shopee";
  return "outro";
}

export async function imprimirLoteApi(
  loja: "ottz" | "svl",
  tag: string,
  printerId: number,
  printerNome?: string,
  forcar = false,
): Promise<{ enviadas: number; jaPulados: number; impressos: string[] }> {
  const url =
    `${EXTERNAL_URL}/functions/v1/shopee-sync-ads` +
    `?modulo=imprimir&loja=${loja}&tag=${encodeURIComponent(tag)}&printer_id=${printerId}` +
    (forcar ? "&forcar=1" : "");
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
  });
  const data = (await resp.json().catch(() => ({}))) as ImprimirResponse;
  if (!resp.ok || data.erro) {
    toast.error(`Falha ao imprimir lote ${tag}`, {
      description: data.erro ?? `HTTP ${resp.status}`,
    });
    return { enviadas: 0, jaPulados: 0, impressos: [] };
  }
  // ok:false = nada saiu (ex.: mais de 50 pedidos da loja, etiqueta ainda não
  // gerada pela Shopee, todos já impressos). Antes virava toast de sucesso com 0.
  if (data.ok === false) {
    const jaPulados = data.ja_impressos_pulados ?? 0;
    const titulo = `Lote ${tag} · ${loja === "ottz" ? "Ottz" : "Bumi"}: nenhuma etiqueta impressa`;
    if (jaPulados > 0) toast.info(titulo, { description: data.mensagem ?? "Todos já tinham sido impressos.", duration: 8000 });
    else toast.warning(titulo, { description: data.mensagem ?? "O servidor não informou o motivo.", duration: 15000 });
    return { enviadas: 0, jaPulados, impressos: [] };
  }
  if ((data.etiquetas_prontas ?? 0) < (data.pedidos_no_lote ?? 0)) {
    toast.warning(
      `Lote ${tag}: ${data.etiquetas_enviadas} de ${data.pedidos_no_lote} etiquetas`,
      {
        description:
          data.aviso ?? "Alguns pedidos não tinham etiqueta pronta na Shopee.",
        duration: 10000,
      },
    );
  } else {
    toast.success(
      `Lote ${tag}: ${data.etiquetas_enviadas} etiqueta(s) enviadas`,
      { description: printerNome ?? "" },
    );
  }
  return { enviadas: data.etiquetas_enviadas ?? 0, jaPulados: data.ja_impressos_pulados ?? 0, impressos: data.pedidos_impressos ?? [] };
}

/** Etiqueta Shopee de UM pedido (sem dedup no servidor = reimprime sempre). */
export async function imprimirPedidoShopeeApi(loja: "ottz" | "svl", orderSn: string, printerId: number): Promise<boolean> {
  const url = `${EXTERNAL_URL}/functions/v1/shopee-sync-ads` +
    `?modulo=imprimir&loja=${loja}&order_sn=${encodeURIComponent(orderSn)}&printer_id=${printerId}`;
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` } });
  const data = (await resp.json().catch(() => ({}))) as {
    erro?: string; etiquetas_prontas?: number; pedidos_no_lote?: number; aviso?: string | null;
    ok?: boolean; mensagem?: string;
  };
  if (!resp.ok || data.erro) {
    toast.error(`Falha ao imprimir ${orderSn}`, { description: data.erro ?? `HTTP ${resp.status}` });
    return false;
  }
  if (data.ok === false) {
    toast.warning(`${orderSn}: nenhuma etiqueta impressa`, {
      description: data.mensagem ?? "O servidor não informou o motivo.", duration: 12000,
    });
    return false;
  }
  if ((data.etiquetas_prontas ?? 0) < (data.pedidos_no_lote ?? 1)) {
    toast.warning(`${orderSn}: etiqueta não está pronta na Shopee`, {
      description: data.aviso ?? "Pedido sem envio arranjado — nada para imprimir.", duration: 10000,
    });
    return false;
  }
  return true;
}

/**
 * Etiqueta do Mercado Livre. Rota separada da Shopee de propósito: o ML entrega
 * PDF (o PrintNode imprime nativamente) e a Shopee entrega ZPL. Não há lote —
 * o ML dá uma etiqueta por envio, então aqui é sempre um pedido por vez.
 * O envio só tem etiqueta quando o ML libera (`ready_to_ship`). Antes disso a
 * função devolve 200 com `liberado: false` — é ESTADO do pedido, não erro do
 * app. (Era 409, e o monitor de erros da tela acusava "Runtime error" na
 * bancada por um pedido que o ML apenas ainda segura.) Continuamos aceitando
 * 409 para não depender da ordem do deploy front × função.
 */
export async function imprimirPedidoMlApi(
  orderId: string,
  printerId: number,
  printerNome?: string,
): Promise<boolean> {
  const url =
    `${EXTERNAL_URL}/functions/v1/ml-etiqueta` +
    `?modulo=imprimir&order_id=${encodeURIComponent(orderId)}&printer_id=${printerId}`;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
  });
  const data = (await resp.json().catch(() => ({}))) as {
    erro?: string; enviado?: boolean; liberado?: boolean; motivo?: string;
    status?: string; substatus?: string; dica?: string;
  };
  if (resp.status === 409 || data.liberado === false) {
    toast.warning(`ML ${orderId}: envio ainda não liberado`, {
      description: data.dica ?? data.motivo ?? `status ${data.status ?? "?"}`,
      duration: 10000,
    });
    return false;
  }
  if (!resp.ok || data.erro) {
    toast.error(`Falha ao imprimir ML ${orderId}`, {
      description: data.erro ?? `HTTP ${resp.status}`,
    });
    return false;
  }
  if (data.enviado === false) {
    toast.warning(`ML ${orderId}: não foi para a impressora`, {
      description: data.motivo ?? "a impressora recusou o trabalho",
    });
    return false;
  }
  toast.success(`Etiqueta ML ${orderId} enviada`, { description: printerNome ?? "" });
  return true;
}

/**
 * TikTok: as duas lojas estão conectadas ao app (ACZ desde set; Bumi desde 18/dez/2026,
 * com app próprio). A etiqueta sai pela função tiktok-etiqueta, que procura o pedido nas duas.
 */
export function tiktokIntegrado(m: string | null): boolean {
  const s = (m ?? "").toLowerCase();
  return s.includes("tiktok") && (s.includes("acz") || s.includes("bumi"));
}

/**
 * Etiqueta do TikTok (09/dez/2026): o tiktok-etiqueta devolve o PDF 10×15 do
 * pacote; aqui ele vira ZPL (lib/pdfZpl, o mesmo das etiquetas da Amazon) e
 * volta para a função, que põe na fila da impressora e grava o mesmo controle
 * de impressão da Shopee e do ML (confirmação, preso, liberação do embalar).
 */
export async function imprimirPedidoTiktokApi(
  orderId: string,
  printerId: number,
  printerNome?: string,
): Promise<boolean> {
  const base = `${EXTERNAL_URL}/functions/v1/tiktok-etiqueta`;
  const headers = { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}`, apikey: EXTERNAL_PUBLISHABLE_KEY };
  const resp = await fetch(`${base}?modulo=pdf&order_id=${encodeURIComponent(orderId)}`, { headers });
  const data = (await resp.json().catch(() => ({}))) as {
    erro?: string; liberado?: boolean; motivo?: string; status?: string;
    etiquetas?: { pacote: string; pdf_b64: string }[];
  };
  if (data.liberado === false) {
    toast.warning(`TikTok ${orderId}: etiqueta ainda não disponível`, { description: data.motivo ?? `status ${data.status ?? "?"}`, duration: 10000 });
    return false;
  }
  if (!resp.ok || data.erro || !data.etiquetas?.length) {
    toast.error(`Falha ao buscar a etiqueta TikTok ${orderId}`, { description: data.erro ?? `HTTP ${resp.status}` });
    return false;
  }
  let enviadas = 0;
  for (const e of data.etiquetas) {
    const bin = atob(e.pdf_b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const { zpl } = await pdfParaZpl(bytes);
    const zplB64 = btoa(unescape(encodeURIComponent(zpl)));
    const r = await fetch(`${base}?modulo=imprimir`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ order_id: orderId, printer_id: printerId, zpl_b64: zplB64 }),
    });
    const j = (await r.json().catch(() => ({}))) as { enviado?: boolean; motivo?: string; erro?: string };
    if (!r.ok || !j.enviado) {
      toast.error(`TikTok ${orderId}: não foi para a impressora`, { description: j.erro ?? j.motivo ?? `HTTP ${r.status}` });
      continue;
    }
    enviadas++;
  }
  if (enviadas === 0) return false;
  toast.success(`Etiqueta TikTok ${orderId} enviada`, { description: printerNome ?? "" });
  return true;
}

/**
 * Loja Nuvemshop (28/dez/2026): entrega no mesmo dia pela SOS, etiqueta do LogManager. O 1º clique
 * cria a entrega na transportadora (a função só cria uma por pedido e exige a NF autorizada no Tiny);
 * os seguintes só reimprimem. A etiqueta vem em PDF 10×15 (vira ZPL aqui, como a do TikTok) ou direto em ZPL.
 */
export async function imprimirPedidoNuvemshopApi(
  numero: string,
  printerId: number,
  printerNome?: string,
): Promise<boolean> {
  const { data: s } = await supabaseExternal.auth.getSession();
  const chamar = async (modulo: string, corpo?: Record<string, unknown>) => {
    const r = await fetch(`${EXTERNAL_URL}/functions/v1/logmanager?modulo=${modulo}&numero=${encodeURIComponent(numero)}`, {
      method: corpo ? "POST" : "GET",
      headers: { Authorization: `Bearer ${s.session?.access_token ?? ""}`, apikey: EXTERNAL_PUBLISHABLE_KEY, ...(corpo ? { "Content-Type": "application/json" } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; erro?: string; tipo?: string; b64?: string };
    return { ...j, ok: r.ok && j.ok === true, erro: j.erro ?? `HTTP ${r.status}`, http: r.status };
  };
  let et = await chamar("etiqueta");
  if (et.http === 404) {
    const env = await chamar("enviar", { confirmar: true });
    if (!env.ok) {
      toast.error(`NuvemShop ${numero}: a entrega não foi criada`, { description: env.erro, duration: 15000 });
      return false;
    }
    toast.success(`NuvemShop ${numero}: entrega criada na SOS`);
    et = await chamar("etiqueta");
  }
  if (!et.ok || !et.b64) {
    toast.error(`NuvemShop ${numero}: não consegui baixar a etiqueta`, { description: et.erro, duration: 10000 });
    return false;
  }
  // vale o conteúdo, não o tipo informado: ZPL vai direto à Zebra, PDF é convertido aqui
  const bruto = atob(et.b64);
  let zplB64: string;
  if (/^\s*[\^~]/.test(bruto) && bruto.includes("^XA")) zplB64 = btoa(bruto.trim());
  else if (bruto.startsWith("%PDF")) {
    const { zpl } = await pdfParaZpl(Uint8Array.from(bruto, (c) => c.charCodeAt(0)));
    zplB64 = btoa(unescape(encodeURIComponent(zpl)));
  } else {
    toast.error(`NuvemShop ${numero}: etiqueta em formato inesperado`, { description: et.tipo ?? "sem tipo", duration: 10000 });
    return false;
  }
  const imp = await chamar("imprimir", { printer_id: printerId, zpl_b64: zplB64 });
  if (!imp.ok) {
    toast.error(`NuvemShop ${numero}: não foi para a impressora`, { description: imp.erro });
    return false;
  }
  toast.success(`Etiqueta NuvemShop ${numero} enviada`, { description: printerNome ?? "" });
  return true;
}

/**
 * Etiquetas do ML de uma lista de pedidos, uma a uma — o ML nao tem lote na API
 * (cada envio tem a sua etiqueta). Usado pelos dois caminhos da tela: o
 * botao do painel de lotes e o "Imprimir etiqueta" da fila (por SKU).
 * Pedidos da conta SVL sao contados a parte: a integracao e da conta Ottz.
 */
export async function imprimirMlPedidos(
  pedidos: { numero_ecommerce: string; marca_canal: string | null }[],
  printerId: number,
  printerNome?: string,
): Promise<{ ok: number; semConta: number; okSns: string[] }> {
  let ok = 0, semConta = 0;
  const okSns: string[] = [];
  for (const p of pedidos) {
    const ehTiktok = marcaToCanal(p.marca_canal) === "tiktok";
    const ehSite = marcaToCanal(p.marca_canal) === "nuvemshop";
    if (ehSite ? false : ehTiktok ? !tiktokIntegrado(p.marca_canal) : !mlContaIntegrada(p.marca_canal)) { semConta++; continue; }
    try {
      const foi = ehSite
        ? await imprimirPedidoNuvemshopApi(p.numero_ecommerce, printerId, printerNome)
        : ehTiktok
        ? await imprimirPedidoTiktokApi(p.numero_ecommerce, printerId, printerNome)
        : await imprimirPedidoMlApi(p.numero_ecommerce, printerId, printerNome);
      if (foi) { ok++; okSns.push(p.numero_ecommerce); }
    } catch {
      /* imprimirPedidoMlApi ja avisa o operador; segue para o proximo */
    }
  }
  return { ok, semConta, okSns };
}

/**
 * Reimprime TODAS as etiquetas de uma TAG (forçado: a Shopee não pula as já
 * impressas e o ML/TikTok sai pedido a pedido de novo). Usado pelo Monitoramento.
 * Pedido ML da conta SVL e TikTok da Bumi não saem pelo app (contados em semConta).
 */
export async function reimprimirEtiquetasDaTag(
  tag: string,
  printerId: number,
  printerNome?: string,
): Promise<{ enviadas: number; semConta: number; pedidos: number }> {
  const { data, error } = await supabaseExternal
    .from("separacao_tiny").select("numero_ecommerce, marca_canal").eq("tag_lote", tag);
  if (error) throw new Error(error.message);
  const lista = ((data ?? []) as { numero_ecommerce: string | null; marca_canal: string | null }[])
    .filter((p): p is { numero_ecommerce: string; marca_canal: string | null } => !!p.numero_ecommerce && (p.numero_ecommerce.length > 5 || marcaToCanal(p.marca_canal) === "nuvemshop"));
  const porPedido = lista.filter((p) => {
    const c = marcaToCanal(p.marca_canal);
    return c === "mercadolivre" || c === "tiktok" || c === "nuvemshop";
  });
  const lojas = Array.from(new Set(
    lista.filter((p) => marcaToCanal(p.marca_canal) === "shopee")
      .map((p) => marcaToLoja(p.marca_canal))
      .filter((l): l is "ottz" | "svl" => l === "ottz" || l === "svl"),
  ));
  let enviadas = 0, semConta = 0;
  for (const loja of lojas) {
    const r = await imprimirLoteApi(loja, tag, printerId, printerNome, true);
    enviadas += r.enviadas;
  }
  if (porPedido.length > 0) {
    const r = await imprimirMlPedidos(porPedido, printerId, printerNome);
    enviadas += r.ok;
    semConta += r.semConta;
  }
  return { enviadas, semConta, pedidos: lista.length };
}
