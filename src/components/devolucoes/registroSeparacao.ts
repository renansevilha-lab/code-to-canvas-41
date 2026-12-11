// ============================================================================
// Registro da separação de um pedido (09/dez/2026, pedido do dono).
// Quando o cliente diz que não recebeu o pedido completo (Shopee ITEM_MISSING,
// ML missing_item…), a resposta já vem pronta com a prova do que saiu do galpão:
// quem separou/embalou, a hora de cada etapa, a TAG do lote, os itens e as
// quantidades, nota fiscal e rastreio. Tudo lido dos registros que o próprio
// sistema grava na Separação (separacao_tiny, separacao_log, tags_lote,
// impressao_etiquetas) — nada é inventado: etapa sem registro não aparece.
// A imagem é desenhada no navegador (canvas → PNG) e entra como evidência da
// disputa junto das fotos que o cliente mandou.
// ============================================================================
import { supabaseExternal } from "@/integrations/supabase/external-client";

const sb = supabaseExternal as unknown as {
  from: (t: string) => {
    select: (c: string) => {
      in: (col: string, v: (string | number)[]) => Promise<{ data: unknown[] | null; error: { message: string } | null }> & {
        order: (c: string, o: { ascending: boolean }) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;
      };
      eq: (col: string, v: string | number) => { maybeSingle: () => Promise<{ data: unknown; error: { message: string } | null }> };
    };
  };
};

export interface EtapaSep { evento: string; rotulo: string; usuario: string | null; em: string; detalhe?: string | null }
export interface ItemSep { sku: string; nome: string; qtd: number; foto: string | null; foto_b64?: string | null; peso_un: number | null }
export interface RegistroSep {
  order_sn: string;
  separacao_id: number;
  venda_numero: string | null;
  tag: string | null;
  grupo: string | null;
  itens: ItemSep[];
  unidades: number;
  peso_total: number | null;
  separador: string | null;
  separado_em: string | null;
  etapas: EtapaSep[];
}

const ROTULO_EVENTO: Record<string, string> = {
  tag_aplicada: "Pedido entrou no lote de separação",
  etiqueta_impressa: "Etiqueta de envio impressa",
  embalado: "Pedido separado e embalado",
  tag_finalizada: "Lote conferido e finalizado",
};

/** Motivos em que o cliente diz que não recebeu o pedido completo. */
export function alegaPedidoIncompleto(marketplace: string, motivo: string | null | undefined): boolean {
  const m = (motivo ?? "").toLowerCase();
  if (marketplace === "shopee") return m === "item_missing";
  return /missing_item|missing_accessories/.test(m);
}

// Quebra, vazamento, defeito ou pacote violado (11/dez/2026, pedido do dono): a resposta-base diz que o
// produto saiu bem embalado e foi danificado (ou violado) no transporte, com as fotos do próprio comprador.
export type DanoTransporte = "danificado" | "violado";
export function alegaDanoTransporte(marketplace: string, motivo: string | null | undefined): DanoTransporte | null {
  const m = (motivo ?? "").toLowerCase();
  if (marketplace === "shopee") {
    if (m === "suspicious_parcel" || m === "outer_damaged_package") return "violado";
    if (["spilled_contents", "damaged_others", "functional_dmg", "physical_dmg", "damaged"].includes(m)) return "danificado";
    return null;
  }
  return /damag|broken|defect|leak|spill/.test(m) ? "danificado" : null;
}
export function textoDanoTransporte(tipo: DanoTransporte, extra: { order_sn?: string | null; nf?: string | null; rastreio?: string | null }): string {
  const ped = extra.order_sn ? `O pedido ${extra.order_sn}` : "O pedido";
  const partes = [
    `${ped} foi devidamente embalado e saiu íntegro do nosso centro de distribuição.`,
    tipo === "violado"
      ? "Como mostram as imagens enviadas pelo próprio comprador, o pacote foi violado durante o transporte pela transportadora."
      : "Como mostram as imagens enviadas pelo próprio comprador, o produto foi danificado durante o transporte pela transportadora.",
    extra.nf ? `Nota fiscal ${extra.nf}.` : "",
    extra.rastreio ? `Rastreio ${extra.rastreio}.` : "",
    "Solicitamos a análise junto à transportadora responsável pela entrega.",
  ];
  return partes.filter(Boolean).join(" ");
}

export async function lerRegistroSeparacao(orderSn: string, packId?: string | null): Promise<RegistroSep | null> {
  const chaves = [orderSn, ...(packId && packId !== orderSn ? [packId] : [])];
  const { data: seps, error } = await sb.from("separacao_tiny")
    .select("separacao_id, venda_numero, numero_ecommerce, tag_lote, situacao, itens_json, qtd_unidades")
    .in("numero_ecommerce", chaves);
  if (error) throw new Error(error.message);
  const lista = (seps ?? []) as Array<{ separacao_id: number; venda_numero: string | null; tag_lote: string | null; itens_json: unknown; qtd_unidades: number | string | null }>;
  if (!lista.length) return null;
  const st = lista[0];

  const itensBrutos = (Array.isArray(st.itens_json) ? st.itens_json : []) as Array<{ produto?: { sku?: string; descricao?: string }; quantidade?: number | string }>;
  const skus = [...new Set(itensBrutos.map((i) => String(i.produto?.sku ?? "")).filter(Boolean))];

  const [logsSep, logsTag, tagQ, fotosQ, prodQ, kitsQ, impQ] = await Promise.all([
    sb.from("separacao_log").select("evento, usuario, criado_em, detalhe, tag").in("separacao_id", [st.separacao_id]),
    st.tag_lote
      ? sb.from("separacao_log").select("evento, usuario, criado_em, detalhe, tag").in("tag", [st.tag_lote])
      : Promise.resolve({ data: [], error: null }),
    st.tag_lote ? sb.from("tags_lote").select("tag, grupo_origem, finalizada_por, finalizada_em, impresso_em").eq("tag", st.tag_lote).maybeSingle() : Promise.resolve({ data: null, error: null }),
    skus.length ? sb.from("view_foto_produto").select("sku, foto").in("sku", skus) : Promise.resolve({ data: [], error: null }),
    skus.length ? sb.from("produtos").select("sku, peso_bruto, tipo").in("sku", skus) : Promise.resolve({ data: [], error: null }),
    skus.length ? sb.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", skus) : Promise.resolve({ data: [], error: null }),
    sb.from("impressao_etiquetas").select("estado, confirmado_em, enviado_em, separacao_id").in("order_sn", chaves),
  ]);

  const fotoDe = new Map(((fotosQ.data ?? []) as Array<{ sku: string; foto: string | null }>).map((f) => [f.sku, f.foto]));
  const prods = (prodQ.data ?? []) as Array<{ sku: string; peso_bruto: number | null; tipo: string | null }>;
  const pesoDe = new Map(prods.map((p) => [p.sku, p.peso_bruto != null && Number(p.peso_bruto) > 0 ? Number(p.peso_bruto) : null]));
  // kit: peso = soma dos componentes (o peso do kit no cadastro costuma vir errado do Tiny)
  const kits = (kitsQ.error ? [] : (kitsQ.data ?? [])) as Array<{ sku_kit: string; sku_componente: string; quantidade: number }>;
  if (kits.length) {
    const comps = [...new Set(kits.map((k) => k.sku_componente))];
    const { data: pc } = await sb.from("produtos").select("sku, peso_bruto").in("sku", comps);
    const pesoComp = new Map(((pc ?? []) as Array<{ sku: string; peso_bruto: number | null }>).map((p) => [p.sku, p.peso_bruto != null ? Number(p.peso_bruto) : null]));
    for (const sku of new Set(kits.map((k) => k.sku_kit))) {
      const partes = kits.filter((k) => k.sku_kit === sku);
      if (partes.every((k) => (pesoComp.get(k.sku_componente) ?? 0) > 0)) {
        pesoDe.set(sku, partes.reduce((s, k) => s + Number(k.quantidade) * (pesoComp.get(k.sku_componente) ?? 0), 0));
      }
    }
  }

  // A foto do Tiny não libera CORS (não dá para desenhar no canvas): usa a miniatura
  // que a função produto-miniaturas grava no banco (gera na hora se faltar).
  const miniDe = new Map<string, string>();
  if (skus.length) {
    try { await (supabaseExternal as unknown as { functions: { invoke: (n: string, o: unknown) => Promise<unknown> } }).functions.invoke("produto-miniaturas", { body: { skus, lado: 180 } }); } catch { /* sem miniatura nova */ }
    const { data: mini } = await sb.from("produto_miniaturas").select("sku, jpeg_b64").in("sku", skus);
    for (const m of (mini ?? []) as Array<{ sku: string; jpeg_b64: string | null }>) if (m.jpeg_b64) miniDe.set(m.sku, m.jpeg_b64);
  }
  const itens: ItemSep[] = itensBrutos.map((i) => {
    const sku = String(i.produto?.sku ?? "");
    return { sku, nome: String(i.produto?.descricao ?? sku), qtd: Number(i.quantidade ?? 0), foto: fotoDe.get(sku) ?? null, foto_b64: miniDe.get(sku) ?? null, peso_un: pesoDe.get(sku) ?? null };
  });
  const unidades = itens.reduce((s, i) => s + i.qtd, 0);
  const peso_total = itens.length && itens.every((i) => i.peso_un != null) ? itens.reduce((s, i) => s + i.qtd * (i.peso_un ?? 0), 0) : null;

  type Log = { evento: string; usuario: string | null; criado_em: string; detalhe: Record<string, unknown> | null; tag: string | null };
  const daTag = ((logsTag.data ?? []) as Log[]).filter((l) => ["tag_aplicada", "etiqueta_impressa", "tag_finalizada"].includes(l.evento));
  const doPedido = (logsSep.data ?? []) as Log[];
  const vistos = new Set<string>();
  const etapas: EtapaSep[] = [];
  for (const l of [...doPedido, ...daTag].sort((a, b) => a.criado_em.localeCompare(b.criado_em))) {
    if (!ROTULO_EVENTO[l.evento]) continue;
    // etiqueta impressa: a TAG pode ter uma impressão por loja; fica a primeira
    const chave = l.evento === "etiqueta_impressa" ? l.evento : `${l.evento}|${l.criado_em}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    const det = l.detalhe ?? {};
    const extra = l.evento === "embalado" && det.forcado ? "marcado sem confirmação da impressora" : null;
    etapas.push({ evento: l.evento, rotulo: ROTULO_EVENTO[l.evento], usuario: l.usuario, em: l.criado_em, detalhe: extra });
  }
  const imp = ((impQ.data ?? []) as Array<{ estado: string; confirmado_em: string | null }>).find((i) => i.estado === "done" && i.confirmado_em);
  if (imp?.confirmado_em) {
    etapas.push({ evento: "impressora", rotulo: "Impressora confirmou a etiqueta", usuario: null, em: imp.confirmado_em });
    etapas.sort((a, b) => a.em.localeCompare(b.em));
  }

  const tag = tagQ.data as { grupo_origem: string | null; finalizada_por: string | null; finalizada_em: string | null } | null;
  const emb = etapas.find((e) => e.evento === "embalado");
  const separador = tag?.finalizada_por ?? emb?.usuario ?? etapas.find((e) => e.usuario)?.usuario ?? null;
  return {
    order_sn: orderSn, separacao_id: st.separacao_id, venda_numero: st.venda_numero, tag: st.tag_lote, grupo: tag?.grupo_origem ?? null,
    itens, unidades, peso_total, separador, separado_em: emb?.em ?? tag?.finalizada_em ?? null, etapas,
  };
}

const fmt = (iso: string, comSeg = false) =>
  new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", ...(comSeg ? { second: "2-digit" } : {}) });
const kg = (v: number) => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg`;

/** Texto da disputa, só com o que está registrado. */
export function textoRegistro(r: RegistroSep, extra: { nf?: string | null; rastreio?: string | null }): string {
  const itens = r.itens.map((i) => `${i.qtd} un de ${i.nome} (SKU ${i.sku})`).join("; ");
  const partes = [
    `O pedido ${r.order_sn} saiu completo do nosso centro de distribuição: ${itens}${r.unidades > 1 ? `, total de ${r.unidades} unidades` : ""}.`,
    r.separador && r.separado_em ? `A separação e a embalagem foram feitas por ${r.separador} em ${fmt(r.separado_em)}${r.tag ? ` (lote ${r.tag})` : ""}.` : "",
    r.peso_total ? `Peso estimado do pacote: ${kg(r.peso_total)}.` : "",
    extra.nf ? `Nota fiscal ${extra.nf}.` : "",
    extra.rastreio ? `Rastreio ${extra.rastreio}.` : "",
    "Anexamos o registro da separação com o horário de cada etapa e as fotos enviadas pelo comprador. Pedimos a análise do peso do pacote registrado pela transportadora.",
  ];
  return partes.filter(Boolean).join(" ");
}

async function carregarImagem(url: string | null, b64?: string | null): Promise<ImageBitmap | null> {
  if (url) {
    try {
      const r = await fetch(url, { mode: "cors" });
      if (r.ok) return await createImageBitmap(await r.blob());
    } catch { /* sem CORS: tenta a miniatura */ }
  }
  if (b64) {
    try {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      return await createImageBitmap(new Blob([bin], { type: "image/jpeg" }));
    } catch { /* sem foto */ }
  }
  return null;
}

/** Desenha o registro como imagem (PNG). */
export async function imagemRegistro(r: RegistroSep, extra: { loja: string; marketplace: string; nf?: string | null; rastreio?: string | null; tiny?: string | null }): Promise<File> {
  const W = 1200, P = 48;
  const fotos = await Promise.all(r.itens.map((i) => carregarImagem(i.foto, i.foto_b64)));
  const alturaItens = r.itens.length * 120;
  const alturaEtapas = Math.max(1, r.etapas.length) * 64;
  const H = 300 + alturaItens + 110 + alturaEtapas + 200;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d")!;
  const fonte = (peso: number, tam: number) => `${peso} ${tam}px "Plus Jakarta Sans", "Segoe UI", Arial, sans-serif`;
  const texto = (t: string, x: number, y: number, peso = 400, tam = 22, cor = "#1b2430", max?: number) => {
    g.font = fonte(peso, tam); g.fillStyle = cor;
    let s = t;
    if (max) while (g.measureText(s).width > max && s.length > 4) s = s.slice(0, -2);
    if (max && s !== t) s = s.slice(0, -1) + "…";
    g.fillText(s, x, y);
  };

  g.fillStyle = "#ffffff"; g.fillRect(0, 0, W, H);
  // cabeçalho
  g.fillStyle = "#4b2fa8"; g.fillRect(0, 0, W, 132);
  texto("Registro de separação e expedição", P, 60, 700, 36, "#ffffff");
  texto(`${extra.loja} · ${extra.marketplace === "shopee" ? "Shopee" : "Mercado Livre"} · pedido ${r.order_sn}`, P, 102, 500, 24, "#e6defc");

  let y = 180;
  const info: Array<[string, string]> = [
    ["Pedido no ERP", extra.tiny ?? r.venda_numero ?? "—"],
    ["Lote (TAG)", r.tag ?? "—"],
    ["Nota fiscal", extra.nf ?? "—"],
    ["Rastreio", extra.rastreio ?? "—"],
  ];
  info.forEach(([k, v], i) => {
    const x = P + (i % 2) * 560, yy = y + Math.floor(i / 2) * 50;
    texto(k, x, yy, 600, 18, "#6b7280");
    texto(v, x + 170, yy, 600, 22, "#1b2430", 380);
  });
  y += 120;

  // itens
  texto("Itens separados", P, y, 700, 24); y += 18;
  r.itens.forEach((it, i) => {
    const top = y + i * 120;
    g.fillStyle = i % 2 ? "#ffffff" : "#f6f4fb"; g.fillRect(P - 12, top, W - 2 * P + 24, 110);
    const f = fotos[i];
    g.fillStyle = "#e9e5f5"; g.fillRect(P, top + 10, 90, 90);
    if (f) {
      const esc = Math.min(90 / f.width, 90 / f.height);
      const w = f.width * esc, h = f.height * esc;
      g.drawImage(f, P + (90 - w) / 2, top + 10 + (90 - h) / 2, w, h);
    }
    texto(it.nome, P + 112, top + 44, 600, 22, "#1b2430", 760);
    texto(`SKU ${it.sku}${it.peso_un ? ` · ${kg(it.peso_un)} cada` : ""}`, P + 112, top + 80, 400, 19, "#6b7280");
    texto(`${it.qtd} un`, W - P - 120, top + 66, 700, 34, "#4b2fa8");
  });
  y += alturaItens + 46;
  texto(`Total: ${r.unidades} unidade(s)${r.peso_total ? ` · peso estimado do pacote ${kg(r.peso_total)}` : ""}`, P, y, 700, 22); y += 54;

  // etapas
  texto("Linha do tempo da separação (horário de Brasília)", P, y, 700, 24); y += 22;
  if (!r.etapas.length) texto("Sem etapas registradas para este pedido.", P, y + 34, 400, 20, "#6b7280");
  r.etapas.forEach((e, i) => {
    const top = y + i * 64;
    const destaque = e.evento === "embalado";
    g.fillStyle = destaque ? "#1f9d55" : "#4b2fa8";
    g.beginPath(); g.arc(P + 10, top + 30, 9, 0, Math.PI * 2); g.fill();
    if (i < r.etapas.length - 1) { g.fillStyle = "#d6d0ea"; g.fillRect(P + 8, top + 40, 4, 44); }
    texto(fmt(e.em, true), P + 34, top + 38, 600, 20, "#1b2430");
    texto(`${e.rotulo}${e.usuario ? ` — por ${e.usuario}` : ""}${e.detalhe ? ` (${e.detalhe})` : ""}`, P + 270, top + 38, destaque ? 700 : 400, 21, destaque ? "#1f6b3d" : "#1b2430", W - P - 290);
  });
  y += alturaEtapas + 40;

  // separador em destaque
  g.fillStyle = "#eaf7ef"; g.fillRect(P - 12, y - 6, W - 2 * P + 24, 62);
  texto(`Separado por: ${r.separador ?? "sem registro"}${r.separado_em ? ` · ${fmt(r.separado_em)}` : ""}`, P, y + 34, 700, 24, "#1f6b3d");
  texto(`Gerado em ${fmt(new Date().toISOString())} a partir dos registros do sistema de separação.`, P, H - 26, 400, 16, "#9ca3af");

  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
  if (!blob) throw new Error("não consegui gerar a imagem do registro");
  return new File([blob], `registro-separacao-${r.order_sn}.png`, { type: "image/png" });
}

/** Baixa as fotos que o cliente mandou (o CDN da Shopee libera CORS). */
export async function fotosDoCliente(urls: string[]): Promise<File[]> {
  const out: File[] = [];
  for (const [i, u] of urls.entries()) {
    try {
      const r = await fetch(u, { mode: "cors" });
      if (!r.ok) continue;
      const b = await r.blob();
      const tipo = b.type && b.type.startsWith("image/") ? b.type : "image/jpeg";
      out.push(new File([b], `foto-cliente-${i + 1}.${tipo.includes("png") ? "png" : "jpg"}`, { type: tipo }));
    } catch { /* foto que não baixou fica de fora */ }
  }
  return out;
}
