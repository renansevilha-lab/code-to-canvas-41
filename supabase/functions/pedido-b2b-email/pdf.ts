// PDF do pedido de venda B2B, no layout do pedidoVendaHtml do app (src/components/pedidos-b2b/pedidoVenda.ts).
// O app imprime o HTML pelo navegador; o e-mail precisa do arquivo pronto, por isso o desenho é refeito aqui com pdf-lib.
// Mudou o layout ou um texto lá? Mude aqui também.
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";

export interface Item { sku: string; nome: string; gtin?: string | null; unidade: string; por_fardo?: number | null; qtd: number; unidades: number; preco_un: number }
export interface Pedido {
  id: string; codigo: string; nome: string; email: string | null; whatsapp: string | null; cnpj: string | null; loja: string | null;
  cidade: string | null; uf: string | null; tabela: string; frete: string | null; validade: string | null; condicoes: string[] | null;
  itens: Item[]; total: number; peso_kg: number | null; fardos: number; pagamento: string | null; previsao: string | null; observacoes: string | null;
  status: string; criado_em: string; atualizado_em: string;
}
export interface Recursos { regular?: Uint8Array | null; negrito?: Uint8Array | null; titulo?: Uint8Array | null; logo?: Uint8Array | null; fotos: Record<string, Uint8Array | undefined> }

const VENDEDOR = ["ACZ PET ARTIGOS PARA ANIMAIS DE ESTIMAÇÃO LTDA", "CNPJ 37.393.638/0001-40 · IE 239.232.330.119", "Rua São Cristóvão, 62 · Jardim São Francisco", "Caieiras/SP · CEP 07.700-025", "(64) 99910-3551 · atendimento@bumipet.com.br"];

export const num = (v: number, casas = 2) => Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
export const brl = (v: number) => "R$ " + num(v);
export const dia = (d: string | Date) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
export const subtotal = (i: Item) => Math.round(Number(i.unidades) * Number(i.preco_un) * 100) / 100;
export const totalItens = (p: Pedido) => Math.round(p.itens.reduce((s, i) => s + subtotal(i), 0) * 100) / 100;
export const emFardo = (i: Item) => i.unidade === "fardo" && Number(i.por_fardo) > 1;
const fmtCnpj = (v: string) => { const c = v.toUpperCase().replace(/[^0-9A-Z]/g, ""); return c.length === 14 ? c.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\w{2})$/, "$1.$2.$3/$4-$5") : c; };
const fmtWhats = (v: string | null) => {
  const d = (v ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  return d.length === 11 ? d.replace(/^(\d{2})(\d{5})(\d{4})$/, "($1) $2-$3") : d.replace(/^(\d{2})(\d{4})(\d{4})$/, "($1) $2-$3");
};
/** só o que as fontes sabem desenhar: emoji ou símbolo fora do latim derrubaria o PDF */
const limpo = (s: unknown) => String(s ?? "").normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\s+/g, " ").replace(/[^\x20-\x7E\u00A1-\u00FF\u2022]/g, "").trim();

const cor = (h: string) => rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
const PRETO = cor("111111"), TEXTO = cor("2B2B2B"), CINZA = cor("6F6A63"), CREME = cor("F2E6CF"), CLARO = cor("FAF5EA"), LINHA = cor("E6DCC6"), CORAL = cor("F2471C");
const W = 595.28, H = 841.89, MX = 42, LARG = W - 2 * MX, FUNDO = 56;

function quebrar(t: string, f: PDFFont, tam: number, larg: number): string[] {
  const linhas: string[] = [];
  let atual = "";
  for (let p of limpo(t).split(" ")) {
    while (f.widthOfTextAtSize(p, tam) > larg && p.length > 1) { // palavra maior que a coluna
      let n = p.length;
      while (n > 1 && f.widthOfTextAtSize(p.slice(0, n), tam) > larg) n--;
      if (atual) { linhas.push(atual); atual = ""; }
      linhas.push(p.slice(0, n)); p = p.slice(n);
    }
    const junto = atual ? `${atual} ${p}` : p;
    if (f.widthOfTextAtSize(junto, tam) <= larg) atual = junto; else { linhas.push(atual); atual = p; }
  }
  if (atual) linhas.push(atual);
  return linhas;
}
/** retângulo de cantos redondos (origem no canto de cima, à esquerda) */
function caixa(pg: PDFPage, x: number, topo: number, w: number, h: number, r: number, o: { fundo?: ReturnType<typeof rgb>; borda?: ReturnType<typeof rgb> }) {
  const d = `M${r},0 H${w - r} Q${w},0 ${w},${r} V${h - r} Q${w},${h} ${w - r},${h} H${r} Q0,${h} 0,${h - r} V${r} Q0,0 ${r},0 Z`;
  pg.drawSvgPath(d, { x, y: topo, color: o.fundo, borderColor: o.borda, borderWidth: o.borda ? 1 : undefined });
}

export async function gerarPdf(p: Pedido, r: Recursos, hoje = new Date()): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const fonte = async (b: Uint8Array | null | undefined, reserva: StandardFonts) => {
    if (b) try { return await doc.embedFont(b); } catch { /* usa a reserva */ }
    return await doc.embedFont(reserva);
  };
  const F = await fonte(r.regular, StandardFonts.Helvetica), B = await fonte(r.negrito, StandardFonts.HelveticaBold), A = await fonte(r.titulo, StandardFonts.HelveticaBold);
  doc.setTitle(limpo(`Pedido ${p.codigo} - ${p.loja || p.nome}`)); doc.setAuthor("Bumi Pet Care");

  let pg = doc.addPage([W, H]), y = H - 40;
  const txt = (t: string, x: number, yy: number, tam: number, f = F, c = TEXTO) => pg.drawText(limpo(t), { x, y: yy, size: tam, font: f, color: c });
  const dir = (t: string, x: number, yy: number, tam: number, f = F, c = TEXTO) => txt(t, x - f.widthOfTextAtSize(limpo(t), tam), yy, tam, f, c);
  const nova = () => { pg = doc.addPage([W, H]); y = H - 40; };

  // faixa verde com ondas azuis
  const hF = 42;
  pg.drawRectangle({ x: MX, y: y - hF, width: LARG, height: hF, color: cor("0F5B2E") });
  const a = hF * 0.085, b = hF * 0.17, meia = hF * 0.06;
  for (const [yc, s, d] of [[0.71, 1, 0], [0.29, -1, Math.PI]]) {
    let ant: { x: number; y: number } | null = null;
    for (let t = -2 * Math.PI; ; t += 0.2) {
      const px = a * t - b * Math.sin(t + d);
      if (px > LARG + 2 * b) break;
      const pt = { x: MX + px, y: y - hF + hF * yc + s * b * Math.cos(t + d) };
      if (ant && px > meia && px < LARG - meia && ant.x > MX + meia && ant.x < MX + LARG - meia) pg.drawLine({ start: ant, end: pt, thickness: meia * 2, color: cor("4EC3EA"), lineCap: 1 });
      ant = pt;
    }
  }
  y -= hF + 12;
  if (r.logo) try { const im = await doc.embedPng(r.logo); const h = 36; pg.drawImage(im, { x: MX, y: y - h, height: h, width: im.width * h / im.height }); } catch { /* sem logo */ }
  dir("PEDIDO DE VENDA", W - MX, y - 18, 12.5, B, PRETO);
  dir(`Nº ${p.codigo} · Emitido em ${dia(hoje)}`, W - MX, y - 33, 8.4, F, PRETO);
  y -= 46;
  pg.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 2.2, color: PRETO });
  y -= 42;
  txt("Pedido de Venda", MX, y, 30, A, CORAL);
  y -= 16;

  // cliente e fornecedor
  const cid = [p.cidade, p.uf].filter(Boolean).join("/");
  const cliente = [p.loja || p.nome, p.cnpj ? `CNPJ ${fmtCnpj(p.cnpj)}` : "", p.loja ? `A/C ${p.nome}` : "Loja: a confirmar", cid || "Cidade/UF: a confirmar", [fmtWhats(p.whatsapp), p.email].filter(Boolean).join(" · ")];
  const wB = (LARG - 10) / 2;
  const blocos = [cliente, VENDEDOR].map((l) => l.filter(Boolean).flatMap((t, i) => quebrar(t, i ? F : B, i ? 8.4 : 8.6, wB - 24).map((s) => ({ s, f: i ? F : B }))));
  const hB = 32 + Math.max(...blocos.map((l) => l.length)) * 11.5;
  blocos.forEach((ls, i) => {
    const x = MX + i * (wB + 10);
    caixa(pg, x, y, wB, hB, 7, { fundo: CREME });
    txt(i ? "FORNECEDOR" : "CLIENTE", x + 12, y - 17, 8.6, B, PRETO);
    ls.forEach((l, k) => txt(l.s, x + 12, y - 31 - k * 11.5, 8.4, l.f, k ? TEXTO : PRETO));
  });
  y -= hB + 10;

  // condições
  const wC = LARG / 4;
  const conds = [["PAGAMENTO", p.pagamento || "A combinar"], ["FRETE", p.frete || "A combinar"], ["PREVISÃO DE ENTREGA", p.previsao || "A combinar"], ["TABELA", p.tabela]].map(([k, v]) => [k, quebrar(v, B, 9, wC - 18)] as const);
  const hC = 24 + Math.max(...conds.map((c) => c[1].length)) * 11.5;
  caixa(pg, MX, y, LARG, hC, 7, { borda: PRETO });
  conds.forEach(([k, ls], i) => {
    const x = MX + i * wC;
    if (i) pg.drawLine({ start: { x, y }, end: { x, y: y - hC }, thickness: 0.6, color: PRETO });
    txt(k, x + 9, y - 13, 6.8, F, CINZA);
    ls.forEach((l, n) => txt(l, x + 9, y - 25 - n * 11.5, 9, B, PRETO));
  });
  y -= hC + 12;

  // itens
  const X = { foto: MX + 6, sku: MX + 44, desc: MX + 92, qtd: MX + 322, un: MX + 330, unit: MX + 428, tot: W - MX - 8 };
  const cabecalho = () => {
    pg.drawRectangle({ x: MX, y: y - 20, width: LARG, height: 20, color: PRETO });
    const br = rgb(1, 1, 1);
    txt("SKU", X.sku, y - 13.5, 8, B, br); txt("Descrição", X.desc, y - 13.5, 8, B, br); dir("Qtd.", X.qtd, y - 13.5, 8, B, br);
    txt("Un.", X.un, y - 13.5, 8, B, br); dir("Valor unit.", X.unit, y - 13.5, 8, B, br); dir("Total", X.tot, y - 13.5, 8, B, br);
    y -= 20;
  };
  cabecalho();
  for (const i of p.itens) {
    const fd = emFardo(i), por = fd ? Number(i.por_fardo) : 1;
    const nome = quebrar(i.nome, F, 8.4, 200);
    const det = quebrar([fd ? `Fardo com ${por} un · ${num(i.unidades, 0)} un a ${brl(i.preco_un)}` : "", i.gtin ? `GTIN ${i.gtin}` : ""].filter(Boolean).join(" · "), F, 6.9, 200);
    const alt = Math.max(38, 10 + nome.length * 10.5 + det.length * 9);
    if (y - alt < FUNDO) { nova(); cabecalho(); }
    const meio = y - alt / 2 - 3;
    let img = null;
    if (r.fotos[i.sku]) try { img = await doc.embedJpg(r.fotos[i.sku]!); } catch { /* sem foto */ }
    if (img) { const k = 30 / Math.max(img.width, img.height); pg.drawImage(img, { x: X.foto + (30 - img.width * k) / 2, y: y - alt / 2 - img.height * k / 2, width: img.width * k, height: img.height * k }); }
    else { caixa(pg, X.foto, y - alt / 2 + 15, 30, 30, 4, { fundo: CLARO }); txt("sem foto", X.foto + 5, y - alt / 2 - 2, 5.2, F, CINZA); }
    txt(i.sku, X.sku, meio, 8.4);
    let yy = y - (alt - nome.length * 10.5 - det.length * 9) / 2 - 8;
    for (const l of nome) { txt(l, X.desc, yy, 8.4, F, PRETO); yy -= 10.5; }
    for (const l of det) { txt(l, X.desc, yy, 6.9, F, CINZA); yy -= 9; }
    dir(num(fd ? Number(i.unidades) / por : i.unidades, 0), X.qtd, meio, 8.4, B); txt(fd ? "FD" : "un", X.un, meio, 7.6);
    dir(brl(Math.round(Number(i.preco_un) * por * 100) / 100), X.unit, meio, 8.4); dir(brl(subtotal(i)), X.tot, meio, 8.4, B);
    y -= alt;
    pg.drawLine({ start: { x: MX, y }, end: { x: W - MX, y }, thickness: 0.6, color: LINHA });
  }

  // totais, observações e assinaturas (o bloco nunca é partido entre páginas)
  const totais = [["Itens", String(p.itens.length)], ...(p.fardos ? [["Fardos de areia", num(p.fardos, 0)]] : []), ["Unidades", num(p.itens.reduce((s, i) => s + Number(i.unidades), 0), 0)], ...(p.peso_kg ? [["Peso total", `${num(p.peso_kg)} kg`]] : [])];
  const validade = p.validade ? ` ${p.validade.replace(/^tabela\s+/i, "")}` : "";
  const obs = [
    ...(p.observacoes ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
    `Pedido feito pelo catálogo B2B (catalogo.bumipet.com.br) em ${dia(p.criado_em)}, com os preços da tabela ${p.tabela}${validade}.`,
    `${p.itens.some((i) => i.unidade === "fardo") ? "Areias em fardo fechado de 5 pacotes de 4 kg (20 kg). " : ""}Impostos inclusos, faturamento com nota fiscal.`,
    ...(p.condicoes?.length ? [`Condições da tabela ${p.tabela}: ${p.condicoes.filter(Boolean).join(" · ")}.`] : []),
  ].flatMap((o) => quebrar(`\u2022 ${o}`, F, 8.4, LARG - 24));
  const hT = 14 + totais.length * 13 + 30, hA = 56;
  if (y - hT < FUNDO) nova();
  y -= 16;
  for (const [k, v] of totais) { dir(k, W - MX - 108, y, 8.8, F, CINZA); dir(v, W - MX - 8, y, 8.8, B, PRETO); y -= 13; }
  y += 4;
  pg.drawLine({ start: { x: W - MX - 269, y }, end: { x: W - MX, y }, thickness: 1.4, color: PRETO });
  y -= 19;
  dir("Total do pedido", W - MX - 108, y, 8.8, B, PRETO); dir(brl(totalItens(p)), W - MX - 8, y, 15, A, PRETO);
  y -= 16;
  // observação longa (até 2.000 letras) continua na página seguinte
  for (let k = 0; k < obs.length;) {
    const cabem = Math.floor((y - FUNDO - 34) / 11.5);
    if (cabem < Math.min(3, obs.length - k)) { nova(); continue; }
    const parte = obs.slice(k, k + cabem), h = 32 + parte.length * 11.5;
    caixa(pg, MX, y, LARG, h, 7, { fundo: CLARO });
    txt(k ? "OBSERVAÇÕES (continuação)" : "OBSERVAÇÕES", MX + 12, y - 17, 8.6, B, PRETO);
    parte.forEach((l, n) => txt(l, MX + 12, y - 31 - n * 11.5, 8.4));
    y -= h; k += parte.length;
  }
  if (y - hA < FUNDO) nova();
  y -= 34;
  [["Bumi Pet Care", MX], [`${p.nome} · de acordo`, MX + LARG / 2]].forEach(([t, x]) => {
    pg.drawLine({ start: { x: x as number, y }, end: { x: (x as number) + 140, y }, thickness: 0.6, color: CINZA });
    txt(quebrar(t as string, F, 7.6, LARG / 2 - 10)[0] ?? "", x as number, y - 11, 7.6, F, CINZA);
  });

  const pags = doc.getPages();
  pags.forEach((q, n) => {
    pg = q;
    txt("ACZ PET ARTIGOS PARA ANIMAIS DE ESTIMAÇÃO LTDA · CNPJ 37.393.638/0001-40 · (64) 99910-3551 · atendimento@bumipet.com.br", MX, 30, 6.6, F, CINZA);
    dir(`Página ${n + 1} de ${pags.length}`, W - MX, 30, 6.6, F, CINZA);
  });
  return await doc.save();
}
