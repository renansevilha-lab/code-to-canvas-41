// Distribuição de DF-e (NFeDistribuicaoDFe, Ambiente Nacional): as notas emitidas CONTRA a empresa.
// Só leitura do XML que a Receita devolve; quem chama (nfe-emissor ?modulo=dist) grava no banco.
// Documentos: resNFe (resumo, antes da ciência), procNFe (XML completo, depois da ciência),
// resEvento / procEventoNFe (eventos da nota: cancelamento, ciência registrada…).

export const DIST_URL = "https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx";
export const EVENTO_AN_URL = "https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx";

const NS = "http://www.portalfiscal.inf.br/nfe";
const tg = (xml: string, t: string) => (new RegExp(`<(?:\\w+:)?${t}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${t}>`).exec(xml) ?? [])[1] ?? null;
const nsu15 = (n: number | string) => String(n).replace(/\D/g, "").padStart(15, "0").slice(-15);

/** Envelope SOAP 1.2 completo da consulta pelo último NSU (distNSU). */
export function envelopeDist(o: { ambiente: 1 | 2; cUF: string; cnpj: string; ultNsu: number | string } | { ambiente: 1 | 2; cUF: string; cnpj: string; chave: string }) {
  const pedido = "chave" in o ? `<consChNFe><chNFe>${o.chave}</chNFe></consChNFe>` : `<distNSU><ultNSU>${nsu15(o.ultNsu)}</ultNSU></distNSU>`;
  const dist = `<distDFeInt xmlns="${NS}" versao="1.01"><tpAmb>${o.ambiente}</tpAmb><cUFAutor>${o.cUF}</cUFAutor><CNPJ>${o.cnpj.replace(/\D/g, "")}</CNPJ>${pedido}</distDFeInt>`;
  return `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDadosMsg>${dist}</nfeDadosMsg></nfeDistDFeInteresse></soap12:Body></soap12:Envelope>`;
}

export type DocDist = { nsu: number; schema: string; xml: string };
export type RetDist = { cStat: string | null; xMotivo: string | null; ultNsu: number; maxNsu: number; docs: DocDist[] };

async function gunzipB64(b64: string) {
  const bin = Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  return await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

/** Lê a resposta (retDistDFeInt): situação, NSUs e os documentos já descompactados. */
export async function lerRetDist(texto: string): Promise<RetDist> {
  const docs: DocDist[] = [];
  for (const m of texto.matchAll(/<docZip\s+([^>]*)>([^<]*)<\/docZip>/g)) {
    const at = m[1];
    const nsu = Number((/NSU="(\d+)"/.exec(at) ?? [])[1] ?? 0);
    const schema = (/schema="([^"]+)"/.exec(at) ?? [])[1] ?? "";
    docs.push({ nsu, schema, xml: await gunzipB64(m[2]) });
  }
  return { cStat: tg(texto, "cStat"), xMotivo: tg(texto, "xMotivo"), ultNsu: Number(tg(texto, "ultNSU") ?? 0), maxNsu: Number(tg(texto, "maxNSU") ?? 0), docs };
}

export type NotaRecebida = {
  chave: string; emit_doc: string | null; emit_nome: string | null; emit_ie: string | null; dh_emi: string | null; tp_nf: number | null;
  valor: number | null; situacao: "autorizada" | "denegada" | "cancelada"; prot: string | null; completo: boolean;
};
export type EventoRecebido = { chave: string; tp_evento: string; descricao: string | null; dh_evento: string | null; prot: string | null };

const sit = (c: string | null) => (c === "3" ? "cancelada" : c === "2" ? "denegada" : "autorizada") as NotaRecebida["situacao"];

/** Interpreta um documento: nota (resumo ou completa), evento, ou null se for outro tipo. */
export function interpretarDoc(d: DocDist): { nota?: NotaRecebida; evento?: EventoRecebido } | null {
  const x = d.xml;
  if (d.schema.startsWith("resNFe")) {
    return { nota: { chave: tg(x, "chNFe")!, emit_doc: tg(x, "CNPJ") ?? tg(x, "CPF"), emit_nome: tg(x, "xNome"), emit_ie: tg(x, "IE"), dh_emi: tg(x, "dhEmi"),
      tp_nf: tg(x, "tpNF") ? Number(tg(x, "tpNF")) : null, valor: tg(x, "vNF") ? Number(tg(x, "vNF")) : null, situacao: sit(tg(x, "cSitNFe")), prot: tg(x, "nProt"), completo: false } };
  }
  if (d.schema.startsWith("procNFe")) {
    const emit = (/<emit>([\s\S]*?)<\/emit>/.exec(x) ?? [])[1] ?? "";
    const chave = tg(x, "chNFe") ?? ((/Id="NFe(\d{44})"/.exec(x) ?? [])[1] ?? null);
    const ide = (/<ide>([\s\S]*?)<\/ide>/.exec(x) ?? [])[1] ?? "";
    const tot = (/<ICMSTot>([\s\S]*?)<\/ICMSTot>/.exec(x) ?? [])[1] ?? "";
    const prot = (/<protNFe[\s\S]*<\/protNFe>/.exec(x) ?? [])[0] ?? "";
    const cs = tg(prot, "cStat");
    return { nota: { chave: chave!, emit_doc: tg(emit, "CNPJ") ?? tg(emit, "CPF"), emit_nome: tg(emit, "xNome"), emit_ie: tg(emit, "IE"), dh_emi: tg(ide, "dhEmi"),
      tp_nf: tg(ide, "tpNF") ? Number(tg(ide, "tpNF")) : null, valor: tg(tot, "vNF") ? Number(tg(tot, "vNF")) : null,
      situacao: cs === "110" || cs === "301" || cs === "302" ? "denegada" : "autorizada", prot: tg(prot, "nProt"), completo: true } };
  }
  if (d.schema.startsWith("resEvento") || d.schema.startsWith("procEventoNFe")) {
    return { evento: { chave: tg(x, "chNFe")!, tp_evento: tg(x, "tpEvento") ?? "", descricao: tg(x, "xEvento") ?? tg(x, "descEvento"), dh_evento: tg(x, "dhEvento"), prot: tg(x, "nProt") } };
  }
  return null;
}

/** Resposta do envEvento: um retEvento por chave (cStat 135/136 = registrado; 573 = já registrado antes). */
export function lerRetEventos(texto: string) {
  const out: { chave: string | null; cStat: string | null; xMotivo: string | null; nProt: string | null; dh: string | null }[] = [];
  for (const m of texto.matchAll(/<retEvento[\s\S]*?<\/retEvento>/g)) {
    const r = m[0];
    out.push({ chave: tg(r, "chNFe"), cStat: tg(r, "cStat"), xMotivo: tg(r, "xMotivo"), nProt: tg(r, "nProt"), dh: tg(r, "dhRegEvento") });
  }
  return { cStat: tg(texto, "cStat"), xMotivo: tg(texto, "xMotivo"), eventos: out };
}
