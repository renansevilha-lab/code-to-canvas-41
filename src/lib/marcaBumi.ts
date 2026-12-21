// =============================================================================
// Arte da marca Bumi (21/dez/2026, decisão do dono depois do teste lado a lado).
// A IA de imagem faz só a fotografia (ia-imagem-worker, modo marca) e grava ao lado
// da cena os textos da arte (ia-contexto/marca/bumi/camadas/<cena>.json). Aqui o app monta a arte por cima da
// cena com as fontes, o logo e os adesivos oficiais (kit privado em ia-contexto,
// marca/bumi/kit/) e grava <cena sem .png>-marca.png, que passa a ser a foto da linha
// (aprovação e envio seguem iguais). Desenho: SVG com foreignObject → canvas → PNG,
// tudo em data URL (senão o canvas fica bloqueado para exportar).
// =============================================================================
import { supabaseExternal } from "@/integrations/supabase/external-client";

const BUCKET = "ia-anuncios";
const KIT = "marca/bumi/kit/";
const LAV = "#B875E3", CREAM = "#F1E5CA";

export type Camada = {
  versao: 1; layout: "atacado" | "titulo" | "beneficios" | "cta" | "passos" | "manchete" | "nenhuma" | FormatoPeca; tipo: string; cena: string;
  subtitulo?: string; botao?: string;
  titulo?: string[]; itens?: { icone: string; titulo: string; sub: string }[];
  pilulas?: string[]; rodape?: string; passos?: string[]; nota?: string;
};

/** Textos da arte (o bucket das fotos só aceita imagem). */
export const caminhoCamada = (cena: string) => `marca/bumi/camadas/${cena}.json`;
/** Peças da marca (posts e banners): tamanho final de cada formato. */
export type FormatoPeca = "post" | "story" | "banner" | "banner_mobile";
export const FORMATOS_PECA: Record<FormatoPeca, { nome: string; w: number; h: number }> = {
  post: { nome: "Post do feed (4:5)", w: 1080, h: 1350 },
  story: { nome: "Story (9:16)", w: 1080, h: 1920 },
  banner: { nome: "Banner do site (computador)", w: 1920, h: 640 },
  banner_mobile: { nome: "Banner do site (celular)", w: 1080, h: 1350 },
};
export const ehBumi = (marca: string | null | undefined) => /bumi/i.test(marca ?? "");
export const ehArteMarca = (path: string | null | undefined) => !!path && /-marca(-[0-9a-z]+)?\.png$/.test(path);
/** Nome da arte com a "versão" dos textos: refazer a arte gera arquivo novo (a tela guarda o link pelo caminho). */
export function caminhoArte(cena: string, c: Camada): string {
  let h = 0; for (const ch of JSON.stringify(c)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return cena.replace(/\.(png|jpe?g|webp)$/i, "") + `-marca-${h.toString(36)}.png`;
}

// ---------------------------------------------------------------- arquivos
function paraDataUrl(blob: Blob): Promise<string> {
  return new Promise((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = erro; r.readAsDataURL(blob); });
}
async function baixar(bucket: string, path: string): Promise<Blob | null> {
  const { data, error } = await supabaseExternal.storage.from(bucket).download(path);
  return error || !data ? null : data;
}

let kitCache: Promise<Record<string, string>> | null = null;
/** Fontes, logo e adesivos da marca, uma vez por sessão. */
function carregarKit(): Promise<Record<string, string>> {
  if (kitCache) return kitCache;
  const nomes = ["SequiaGrande.otf", "ToonyMagic.otf", "Bolze-Script.otf", "Racleys-Bold.otf", "Racleys-Regular.otf",
    "logotipo-4.1.svg", "adesivo-1.png", "adesivo-7.png", "adesivo-8.png", "adesivo-9.png", "adesivo-12.png"];
  kitCache = (async () => {
    const out: Record<string, string> = {};
    await Promise.all(nomes.map(async (n) => {
      const b = await baixar("ia-contexto", KIT + n);
      if (b) out[n] = await paraDataUrl(n.endsWith(".otf") ? new Blob([b], { type: "font/otf" }) : b);
    }));
    if (!out["SequiaGrande.otf"] || !out["ToonyMagic.otf"]) { kitCache = null; throw new Error("kit da marca Bumi não encontrado (marca/bumi/kit)"); }
    return out;
  })();
  return kitCache;
}

/** Textos da arte gravados pelo worker; null = foto sem arte da marca. */
export async function lerCamada(cena: string): Promise<Camada | null> {
  const b = await baixar("ia-contexto", caminhoCamada(cena));
  if (!b) return null;
  try { return JSON.parse(await b.text()) as Camada; } catch { return null; }
}

// ---------------------------------------------------------------- desenho
const esc = (s: string) => s.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ICON: Record<string, string> = {
  folha: '<path d="M6 26C6 12 16 5 28 5c0 13-8 22-20 22M8 26 20 14" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round"/>',
  gota: '<path d="M17 4C12 12 8 17 8 22a9 9 0 0 0 18 0c0-5-4-10-9-18z" fill="none" stroke="#000" stroke-width="3.2"/>',
  pata: '<circle cx="17" cy="22" r="6" fill="#000"/><circle cx="9" cy="13" r="3" fill="#000"/><circle cx="15" cy="8" r="3" fill="#000"/><circle cx="21" cy="8" r="3" fill="#000"/><circle cx="26" cy="13" r="3" fill="#000"/>',
  odor: '<path d="M6 12c4-4 8 4 12 0s8 4 12 0M6 20c4-4 8 4 12 0s8 4 12 0" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round"/>',
  coracao: '<path d="M17 28S5 20 5 12a6 6 0 0 1 12-2 6 6 0 0 1 12 2c0 8-12 16-12 16z" fill="none" stroke="#000" stroke-width="3.2"/>',
  estrela: '<path d="M17 4l4 9 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1z" fill="none" stroke="#000" stroke-width="3" stroke-linejoin="round"/>',
  casa: '<path d="M5 16 17 6l12 10M8 14v14h18V14" fill="none" stroke="#000" stroke-width="3.2" stroke-linejoin="round"/>',
  relogio: '<circle cx="17" cy="17" r="12" fill="none" stroke="#000" stroke-width="3.2"/><path d="M17 10v8l5 3" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round"/>',
  check: '<path d="M6 18l7 7 15-15" fill="none" stroke="#000" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>',
};
const ico = (k: string) => `<div style="flex:none;width:58px;height:58px;border-radius:50%;background:${LAV};border:3px solid #000;display:flex;align-items:center;justify-content:center"><svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 34 34">${ICON[k] ?? ICON.check}</svg></div>`;
const pill = (t: string, w?: number) => `<div style="background:#fff;border:3px solid #000;box-shadow:4px 4px 0 #000;border-radius:999px;padding:12px ${w ? 0 : 22}px;${w ? `width:${w}px;text-align:center;` : ""}font-family:'Toony Magic';font-size:${w ? 36 : 26}px;line-height:1;white-space:nowrap">${esc(t)}</div>`;
const barra = (ps: string[], centro = true, lado = "left:40px") => !ps.length ? "" :
  `<div style="position:absolute;${centro ? "left:0;right:0;justify-content:center" : lado};bottom:32px;display:flex;gap:12px">${ps.map((t) => pill(t, centro ? 150 : undefined)).join("")}</div>`;
function manchete(l: string[], size: number, pos = "left:40px;top:32px") {
  const [a, b] = [l[0] ?? "", l[1] ?? ""];
  return `<div style="position:absolute;${pos};display:flex;flex-direction:column;align-items:flex-start;transform:rotate(-2deg)">` +
    (a ? `<div style="background:#000;color:${CREAM};border-radius:22px;padding:10px 26px 2px;font-family:'Sequia Grande';font-size:${size}px;line-height:1;white-space:nowrap;position:relative;z-index:1">${esc(a)}</div>` : "") +
    (b ? `<div style="background:${LAV};border:4px solid #000;box-shadow:6px 6px 0 #000;border-radius:22px;padding:8px 26px 0;margin:-6px 0 0 30px;font-family:'Sequia Grande';font-size:${size}px;line-height:1;white-space:nowrap">${esc(b)}</div>` : "") +
    `</div>`;
}
const tamanho = (l: string[], max: number, largura = 760) => {
  const maior = Math.max(1, ...l.map((s) => s.length));
  return Math.max(48, Math.min(max, Math.floor(largura / (maior * 0.52))));
};
const circulo = (pos: string, size: number, src: string) =>
  `<div style="position:absolute;${pos};width:${size}px;height:${size}px;border-radius:50%;border:5px solid #000;box-shadow:6px 6px 0 #000;overflow:hidden;background:#fff"><img src="${src}" style="width:100%;height:100%;object-fit:cover"/></div>`;
const tag = (t: string, pos: string) =>
  `<div style="position:absolute;${pos};font-family:'Bolze Script';font-size:36px;line-height:1;transform:rotate(-6deg);background:${CREAM};padding:6px 14px;border-radius:12px;border:2px solid #000">${esc(t)}</div>`;

function camadaHtml(c: Camada, real: string | null): string {
  const t = c.titulo ?? [];
  switch (c.layout) {
    case "atacado":
      return `<div style="position:absolute;left:0;right:0;top:34px;display:flex;flex-direction:column;align-items:center;transform:rotate(-3deg)">
        <div style="background:#000;color:#fff;border-radius:999px;padding:12px 34px;font-family:'Toony Magic';font-size:40px;line-height:1;margin-bottom:-8px;position:relative;z-index:1">preço de</div>
        <div style="background:#FFE000;border:4px solid #000;box-shadow:6px 6px 0 #000;border-radius:28px;padding:10px 40px 4px;font-family:'Sequia Grande';font-size:104px;line-height:1">ATACADO</div></div>` + barra(c.pilulas ?? []);
    case "titulo":
      return `<div style="position:absolute;left:0;right:0;top:34px;display:flex;flex-direction:column;align-items:center;transform:rotate(-2deg)">
        ${t[0] ? `<div style="background:${CREAM};border:3px solid #000;border-radius:999px;padding:11px 30px;font-family:'Toony Magic';font-size:36px;line-height:1;margin-bottom:-8px;position:relative;z-index:1">${esc(t[0])}</div>` : ""}
        ${t[1] ? `<div style="background:#FFE000;border:4px solid #000;box-shadow:6px 6px 0 #000;border-radius:28px;padding:10px 36px 4px;font-family:'Sequia Grande';font-size:${tamanho([t[1]], 96, 900)}px;line-height:1;white-space:nowrap">${esc(t[1])}</div>` : ""}</div>` + barra(c.pilulas ?? []);
    case "beneficios":
      return manchete(t, tamanho(t, 70, 640)) +
        `<div style="position:absolute;left:40px;top:560px;width:440px;display:flex;flex-direction:column;gap:12px">` +
        (c.itens ?? []).map((i) => `<div style="display:flex;align-items:center;gap:14px;background:${CREAM};border:3px solid #000;box-shadow:4px 4px 0 #000;border-radius:22px;padding:10px 20px 10px 10px">${ico(i.icone)}<div><div style="font-family:'Toony Magic';font-size:28px;line-height:1">${esc(i.titulo)}</div><div style="font-family:'Racleys';font-weight:700;font-size:20px;line-height:1.15;margin-top:4px">${esc(i.sub)}</div></div></div>`).join("") + `</div>`;
    case "cta":
      return manchete(t, tamanho(t, 72, 700)) +
        (real ? circulo("left:40px;top:560px", 250, real) + (c.nota ? tag(c.nota, "left:44px;top:830px") : "") : "") +
        (c.rodape ? `<div style="position:absolute;left:0;right:0;bottom:32px;display:flex;justify-content:center"><div style="background:#000;color:${CREAM};border-radius:999px;padding:16px 40px;font-family:'Toony Magic';font-size:38px;line-height:1;box-shadow:6px 6px 0 ${LAV}">${esc(c.rodape)}</div></div>` : "");
    case "passos": {
      const ps = c.passos ?? [];
      const pos = ["left:24px;top:24px", "left:570px;top:24px", "left:24px;top:986px", "left:570px;top:986px"];
      return (real ? `<div style="position:absolute;left:546px;top:0;width:534px;height:534px;overflow:hidden"><img src="${real}" style="width:100%;height:100%;object-fit:cover"/></div>` : "") +
        ps.map((p, i) => `<div style="position:absolute;${pos[i]};display:flex;align-items:center;gap:10px"><div style="width:62px;height:62px;border-radius:50%;background:#000;color:${CREAM};display:flex;align-items:center;justify-content:center;font-family:'Sequia Grande';font-size:44px;line-height:1;padding-top:4px">${i + 1}</div><div style="background:${CREAM};border:3px solid #000;box-shadow:4px 4px 0 #000;border-radius:999px;padding:10px 20px;font-family:'Toony Magic';font-size:28px;line-height:1">${esc(p)}</div></div>`).join("") +
        (t.length ? `<div style="position:absolute;left:390px;top:440px;width:300px;height:200px;border-radius:50%;background:${LAV};border:5px solid #000;box-shadow:6px 6px 0 #000;display:flex;align-items:center;justify-content:center;text-align:center;font-family:'Sequia Grande';font-size:50px;line-height:.9;transform:rotate(-4deg)">${t.map(esc).join("<br/>")}</div>` : "");
    }
    case "manchete":
      return manchete(t, tamanho(t, 88, 700)) + barra(c.pilulas ?? [], false);
    case "post":
      return manchete(t, tamanho(t, 104, 900), "left:48px;top:44px") +
        (c.subtitulo ? sub(c.subtitulo, "left:52px;top:330px;max-width:640px") : "") +
        (c.nota ? tag(c.nota, "right:48px;top:420px") : "") +
        (c.pilulas?.length ? `<div style="position:absolute;left:48px;right:48px;bottom:150px;display:flex;gap:12px;flex-wrap:wrap">${c.pilulas.map((p) => pill(p)).join("")}</div>` : "") +
        rodapeLogo(56);
    case "story":
      return logoImg("left:60px;top:70px", 220) + manchete(t, tamanho(t, 110, 940), "left:60px;top:200px") +
        (c.subtitulo ? sub(c.subtitulo, "left:64px;top:500px;max-width:860px") : "") +
        (c.pilulas?.length ? `<div style="position:absolute;left:60px;right:60px;bottom:330px;display:flex;gap:12px;flex-wrap:wrap;justify-content:center">${c.pilulas.map((p) => pill(p)).join("")}</div>` : "") +
        (c.botao ? botao(c.botao, "left:0;right:0;bottom:190px", true) : "");
    case "banner":
      // painel da marca à esquerda; a cena (3:2) fica inteira à direita, sem corte
      return `<div style="position:absolute;left:0;top:0;bottom:0;width:980px;background:${CREAM}"></div>` +
        (kitAtual["adesivo-8.png"] ? `<img src="${kitAtual["adesivo-8.png"]}" style="position:absolute;left:870px;bottom:28px;width:170px;transform:rotate(8deg)"/>` : "") +
        logoImg("left:80px;top:56px", 210) + manchete(t, tamanho(t, 104, 900), "left:80px;top:170px") +
        (c.subtitulo ? sub(c.subtitulo, "left:84px;top:440px;max-width:760px") : "") +
        (c.botao ? botao(c.botao, "left:84px;top:520px") : "");
    case "banner_mobile":
      return logoImg("left:48px;top:44px", 200) + manchete(t, tamanho(t, 100, 900), "left:48px;top:150px") +
        (c.subtitulo ? sub(c.subtitulo, "left:52px;top:420px;max-width:700px") : "") +
        (c.botao ? botao(c.botao, "left:0;right:0;bottom:60px", true) : "");
    default:
      return "";
  }
}

let kitAtual: Record<string, string> = {};
const logoImg = (pos: string, w: number) => kitAtual["logotipo-4.1.svg"] ? `<img src="${kitAtual["logotipo-4.1.svg"]}" style="position:absolute;${pos};width:${w}px"/>` : "";
const sub = (t: string, pos: string) => `<div style="position:absolute;${pos};font-family:'Racleys';font-weight:700;font-size:34px;line-height:1.2;background:${CREAM};border:3px solid #000;border-radius:18px;padding:12px 20px">${esc(t)}</div>`;
const botao = (t: string, pos: string, centro = false) => `<div style="position:absolute;${pos};display:flex;${centro ? "justify-content:center" : ""}"><div style="background:#000;color:${CREAM};border-radius:999px;padding:20px 48px;font-family:'Toony Magic';font-size:44px;line-height:1;box-shadow:6px 6px 0 ${LAV}">${esc(t)}</div></div>`;
const rodapeLogo = (b: number) => logoImg(`left:48px;bottom:${b}px`, 210) +
  `<div style="position:absolute;right:48px;bottom:${b + 20}px;font-family:'Toony Magic';font-size:32px;background:${CREAM};border:3px solid #000;border-radius:999px;padding:8px 18px">@bumi_pet</div>`;

function fontes(kit: Record<string, string>): string {
  const f = (familia: string, arq: string, peso = 400) => kit[arq] ? `@font-face{font-family:'${familia}';src:url(${kit[arq]}) format('opentype');font-weight:${peso}}` : "";
  return f("Sequia Grande", "SequiaGrande.otf") + f("Toony Magic", "ToonyMagic.otf") + f("Bolze Script", "Bolze-Script.otf") +
    f("Racleys", "Racleys-Regular.otf", 400) + f("Racleys", "Racleys-Bold.otf", 700);
}

/** Monta a arte (1080×1080) e devolve o PNG. `real` = foto real do conteúdo (data URL), quando o produto tem. */
export async function montarArte(cena: Blob, c: Camada, real: string | null, kitPronto?: Record<string, string>): Promise<Blob> {
  const kit = kitPronto ?? await carregarKit();
  kitAtual = kit;
  const { w: W, h: H } = (FORMATOS_PECA as Record<string, { w: number; h: number }>)[c.layout] ?? { w: 1080, h: 1080 };
  const fundo = await paraDataUrl(cena);
  const corpo = `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${W}px;height:${H}px;position:relative;overflow:hidden;font-family:'Racleys';color:#000">
    <style>${fontes(kit)}</style>
    ${c.layout === "banner"
      ? `<img src="${fundo}" style="position:absolute;left:${W - 960}px;top:0;width:960px;height:${H}px;object-fit:cover"/>`
      : `<img src="${fundo}" style="position:absolute;left:0;top:0;width:${W}px;height:${H}px;object-fit:cover"/>`}${camadaHtml(c, real)}</div>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="${W}" height="${H}">${corpo}</foreignObject></svg>`;
  const img = new Image();
  img.decoding = "sync";
  await new Promise<void>((ok, erro) => { img.onload = () => ok(); img.onerror = () => erro(new Error("o navegador não montou a arte")); img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg); });
  // o navegador às vezes pinta antes de as fontes do SVG carregarem: uma espera curta evita texto na fonte padrão
  await new Promise((ok) => setTimeout(ok, 250));
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  cv.getContext("2d")!.drawImage(img, 0, 0, W, H);
  return await new Promise<Blob>((ok, erro) => cv.toBlob((b) => (b ? ok(b) : erro(new Error("falha ao gerar o PNG"))), "image/png"));
}

/** Foto real do conteúdo do produto (a 1ª foto real extra), para os círculos e o passo 2. */
export async function fotoRealExtra(sku: string): Promise<string | null> {
  const { data } = await supabaseExternal.from("ia_produto_extra").select("foto_ref_path, fotos_ref").eq("sku", sku).maybeSingle();
  const extras = ((data?.fotos_ref ?? []) as string[]).filter((p) => p && p !== data?.foto_ref_path);
  if (!extras.length) return null;
  const b = await baixar(BUCKET, extras[0]);
  return b ? await paraDataUrl(b) : null;
}

/** Monta e grava a arte de uma linha de imagem; a linha passa a apontar para <cena>-marca.png. */
export async function aplicarMarca(img: { id: string; storage_path: string }, sku: string, camada?: Camada | null): Promise<string | null> {
  const atual = img.storage_path;
  const cena = ehArteMarca(atual) ? cenaDaArte(atual) : atual;
  if (ehArteMarca(atual) && !camada) return atual;
  const c = camada ?? await lerCamada(cena);
  if (!c || c.layout === "nenhuma") return null;
  const blob = await baixar(BUCKET, cena);
  if (!blob) throw new Error("cena não encontrada no armazenamento");
  const real = ["cta", "passos"].includes(c.layout) ? await fotoRealExtra(sku) : null;
  const png = await montarArte(blob, c, real);
  const destino = caminhoArte(cena, c);
  const up = await supabaseExternal.storage.from(BUCKET).upload(destino, png, { contentType: "image/png", upsert: true });
  if (up.error) throw up.error;
  const { error } = await supabaseExternal.from("ia_rascunho_imagem").update({ storage_path: destino }).eq("id", img.id).eq("storage_path", atual);
  if (error) throw error;
  if (ehArteMarca(atual) && atual !== destino) await supabaseExternal.storage.from(BUCKET).remove([atual]).catch(() => null);
  return destino;
}

/** Volta da arte para a cena (refazer a arte com textos novos). */
export const cenaDaArte = (path: string) => path.replace(/-marca(-[0-9a-z]+)?\.png$/, ".png");
export async function salvarCamada(cena: string, c: Camada) {
  const up = await supabaseExternal.storage.from("ia-contexto").upload(caminhoCamada(cena),
    new Blob([JSON.stringify(c)], { type: "application/json" }), { contentType: "application/json", upsert: true });
  if (up.error) throw up.error;
}

// ---------------------------------------------------------------- peças da marca (posts e banners)
export type Peca = { cena: string; arte: string | null; formato: FormatoPeca; tema: string; criada: string };

/** Peças de um produto: cenas em ia-anuncios/pecas/<sku>/ e as artes montadas ao lado. */
export async function listarPecas(sku: string): Promise<Peca[]> {
  const { data, error } = await supabaseExternal.storage.from(BUCKET).list(`pecas/${sku}`, { limit: 200, sortBy: { column: "name", order: "desc" } });
  if (error) throw error;
  const nomes = (data ?? []).map((o) => o.name);
  const artes = nomes.filter((n) => ehArteMarca(n));
  return nomes.filter((n) => !ehArteMarca(n) && n.endsWith(".png")).map((n) => {
    const [ts, formato, ...tema] = n.replace(/\.png$/, "").split("-");
    const base = n.replace(/\.png$/, "");
    const arte = artes.filter((a) => a.startsWith(base + "-marca")).sort().pop() ?? null;
    return { cena: `pecas/${sku}/${n}`, arte: arte ? `pecas/${sku}/${arte}` : null, formato: formato as FormatoPeca,
      tema: tema.join("-"), criada: new Date(Number(ts)).toISOString() };
  });
}

/** Monta (ou remonta com textos novos) a arte de uma peça e devolve o caminho do PNG. */
export async function montarPeca(p: Peca, sku: string, camada?: Camada | null): Promise<string> {
  const c = camada ?? await lerCamada(p.cena);
  if (!c) throw new Error("textos da peça não encontrados");
  const blob = await baixar(BUCKET, p.cena);
  if (!blob) throw new Error("cena não encontrada");
  const png = await montarArte(blob, c, await fotoRealExtra(sku));
  const destino = caminhoArte(p.cena, c);
  const up = await supabaseExternal.storage.from(BUCKET).upload(destino, png, { contentType: "image/png", upsert: true });
  if (up.error) throw up.error;
  if (p.arte && p.arte !== destino) await supabaseExternal.storage.from(BUCKET).remove([p.arte]).catch(() => null);
  return destino;
}
