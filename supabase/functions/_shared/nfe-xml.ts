// Montagem e assinatura do XML da NF-e (layout 4.00) — sem dependência. Usado pela edge function `nfe-emissor`
// e testável no Node. O XML já sai na forma canônica (sem espaço entre tags, sem tag vazia abreviada), então a
// assinatura digital é feita sobre o próprio texto, sem biblioteca de canonicalização.

const NS = "http://www.portalfiscal.inf.br/nfe";
const DS = "http://www.w3.org/2000/09/xmldsig#";
const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";

export const esc = (v: unknown) => String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** tag com valor; valor nulo/vazio = tag omitida */
const t = (nome: string, v: unknown) => (v === null || v === undefined || v === "" ? "" : `<${nome}>${esc(v)}</${nome}>`);
const g = (nome: string, dentro: string) => (dentro ? `<${nome}>${dentro}</${nome}>` : "");
const n2 = (v: unknown) => (Math.round(Number(v ?? 0) * 100) / 100).toFixed(2);
const n4 = (v: unknown) => Number(v ?? 0).toFixed(4);
const nq = (v: unknown, casas = 4) => Number(v ?? 0).toFixed(casas);
const dig = (v: unknown) => String(v ?? "").replace(/\D/g, "");

export const CUF: Record<string, string> = { RO: "11", AC: "12", AM: "13", RR: "14", PA: "15", AP: "16", TO: "17", MA: "21", PI: "22", CE: "23", RN: "24", PB: "25", PE: "26", AL: "27", SE: "28", BA: "29", MG: "31", ES: "32", RJ: "33", SP: "35", PR: "41", SC: "42", RS: "43", MS: "50", MT: "51", GO: "52", DF: "53" };

/** Chave de acesso (44 dígitos) com o dígito verificador (módulo 11). */
export function chaveAcesso(p: { cUF: string; aamm: string; cnpj: string; serie: number; numero: number; tpEmis?: string; cNF: string }) {
  const base = p.cUF + p.aamm + dig(p.cnpj).padStart(14, "0") + "55" + String(p.serie).padStart(3, "0") + String(p.numero).padStart(9, "0") + (p.tpEmis ?? "1") + p.cNF.padStart(8, "0");
  let soma = 0, peso = 2;
  for (let i = base.length - 1; i >= 0; i--) { soma += Number(base[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const r = soma % 11; const dv = r < 2 ? 0 : 11 - r;
  return base + dv;
}

/** Data e hora de Brasília no formato da NF-e (AAAA-MM-DDThh:mm:ss-03:00). */
export function dhBrasilia(d = new Date()) {
  const b = new Date(d.getTime() - 3 * 3600 * 1000).toISOString().slice(0, 19);
  return `${b}-03:00`;
}

export type ItemNfe = {
  cProd: string; cEAN?: string; xProd: string; NCM: string; CEST?: string; CFOP: string; uCom: string; qCom: number; vUnCom: number; vProd: number;
  vFrete?: number; vDesc?: number; vOutro?: number; orig: string;
  cstICMS: string; vBC?: number; pICMS?: number; vICMS?: number;
  // diferencial de alíquota (consumidor final não contribuinte em outro estado)
  difal?: { vBC: number; pFCP: number; pInterna: number; pInter: number; vFCP: number; vDifal: number } | null;
  cstPIS: string; pPIS: number; vPIS: number; cstCOFINS: string; pCOFINS: number; vCOFINS: number; vBCPisCofins: number;
  infAdProd?: string;
};
export type DadosNfe = {
  ambiente: 1 | 2; cUF: string; cNF: string; natOp: string; serie: number; numero: number; dhEmi: string;
  tpNF: 0 | 1; idDest: 1 | 2; cMunFG: string; finNFe: 1 | 4; indFinal: 0 | 1; indPres: string; indIntermed?: string | null;
  verProc: string; refNFe?: string[];
  emit: { CNPJ: string; xNome: string; xFant?: string; IE: string; CRT: string; ender: { xLgr: string; nro: string; xCpl?: string; xBairro: string; cMun: string; xMun: string; UF: string; CEP: string; fone?: string } };
  dest: { doc: string; xNome: string; indIEDest: string; IE?: string; email?: string; ender: { xLgr: string; nro: string; xCpl?: string; xBairro: string; cMun: string; xMun: string; UF: string; CEP: string; fone?: string } };
  itens: ItemNfe[];
  modFrete: string; transporta?: { CNPJ?: string; xNome?: string } | null; vol?: { qVol?: number; esp?: string; pesoL?: number; pesoB?: number } | null;
  pag: { tPag: string; vPag: number; xPag?: string }[];
  intermed?: { CNPJ: string; idCadIntTran: string } | null;
  infCpl?: string; respTec?: { CNPJ: string; xContato: string; email: string; fone: string } | null;
};

const ender = (nome: string, e: DadosNfe["emit"]["ender"]) => g(nome,
  t("xLgr", e.xLgr) + t("nro", e.nro || "S/N") + t("xCpl", e.xCpl) + t("xBairro", e.xBairro) + t("cMun", e.cMun) + t("xMun", e.xMun) + t("UF", e.UF) +
  t("CEP", dig(e.CEP)) + t("cPais", "1058") + t("xPais", "BRASIL") + t("fone", dig(e.fone)));

function icms(i: ItemNfe) {
  if (i.cstICMS === "00") return g("ICMS", g("ICMS00", t("orig", i.orig) + t("CST", "00") + t("modBC", "3") + t("vBC", n2(i.vBC)) + t("pICMS", n4(i.pICMS)) + t("vICMS", n2(i.vICMS))));
  if (["40", "41", "50"].includes(i.cstICMS)) return g("ICMS", g("ICMS40", t("orig", i.orig) + t("CST", i.cstICMS)));
  throw new Error(`CST de ICMS ${i.cstICMS} ainda não é montado pelo emissor`);
}
function pisCofins(nome: "PIS" | "COFINS", cst: string, vBC: number, p: number, v: number) {
  const corpo = t("CST", cst) + t("vBC", n2(vBC)) + t(nome === "PIS" ? "pPIS" : "pCOFINS", n4(p)) + t(nome === "PIS" ? "vPIS" : "vCOFINS", n2(v));
  if (cst === "01" || cst === "02") return g(nome, g(`${nome}Aliq`, corpo));
  if (Number(cst) >= 49) return g(nome, g(`${nome}Outr`, corpo));
  throw new Error(`CST de ${nome} ${cst} ainda não é montado pelo emissor`);
}

/** Totais somados dos itens (os mesmos campos do ICMSTot). */
export function totais(d: DadosNfe) {
  const s = (f: (i: ItemNfe) => number) => Math.round(d.itens.reduce((a, i) => a + f(i), 0) * 100) / 100;
  const vProd = s((i) => i.vProd), vFrete = s((i) => i.vFrete ?? 0), vDesc = s((i) => i.vDesc ?? 0), vOutro = s((i) => i.vOutro ?? 0);
  return {
    vBC: s((i) => (i.cstICMS === "00" ? i.vBC ?? 0 : 0)), vICMS: s((i) => (i.cstICMS === "00" ? i.vICMS ?? 0 : 0)),
    vFCPUFDest: s((i) => i.difal?.vFCP ?? 0), vICMSUFDest: s((i) => i.difal?.vDifal ?? 0), temDifal: d.itens.some((i) => i.difal),
    vProd, vFrete, vDesc, vOutro, vPIS: s((i) => i.vPIS), vCOFINS: s((i) => i.vCOFINS),
    vNF: Math.round((vProd - vDesc + vFrete + vOutro) * 100) / 100,
  };
}

/** XML do grupo infNFe (sem assinatura) + a chave de acesso. */
export function montarInfNFe(d: DadosNfe) {
  const aamm = d.dhEmi.slice(2, 4) + d.dhEmi.slice(5, 7);
  const chave = chaveAcesso({ cUF: d.cUF, aamm, cnpj: d.emit.CNPJ, serie: d.serie, numero: d.numero, cNF: d.cNF });
  const homolog = d.ambiente === 2;
  const tot = totais(d);
  const ide = g("ide",
    t("cUF", d.cUF) + t("cNF", d.cNF.padStart(8, "0")) + t("natOp", d.natOp) + t("mod", "55") + t("serie", d.serie) + t("nNF", d.numero) + t("dhEmi", d.dhEmi) +
    t("tpNF", d.tpNF) + t("idDest", d.idDest) + t("cMunFG", d.cMunFG) + t("tpImp", "1") + t("tpEmis", "1") + t("cDV", chave.slice(-1)) + t("tpAmb", d.ambiente) +
    t("finNFe", d.finNFe) + t("indFinal", d.indFinal) + t("indPres", d.indPres) + t("indIntermed", d.indIntermed) + t("procEmi", "0") + t("verProc", d.verProc) +
    (d.refNFe ?? []).map((c) => g("NFref", t("refNFe", c))).join(""));
  const emit = g("emit", t("CNPJ", dig(d.emit.CNPJ)) + t("xNome", d.emit.xNome) + t("xFant", d.emit.xFant) + ender("enderEmit", d.emit.ender) + t("IE", dig(d.emit.IE)) + t("CRT", d.emit.CRT));
  const doc = dig(d.dest.doc);
  const dest = g("dest", t(doc.length === 14 ? "CNPJ" : "CPF", doc) +
    t("xNome", homolog ? "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : d.dest.xNome) + ender("enderDest", d.dest.ender) +
    t("indIEDest", d.dest.indIEDest) + t("IE", d.dest.indIEDest === "1" ? dig(d.dest.IE) : "") + t("email", d.dest.email));
  const det = d.itens.map((i, k) => {
    const ean = dig(i.cEAN) || "SEM GTIN";
    const prod = g("prod",
      t("cProd", i.cProd) + t("cEAN", ean) + t("xProd", homolog && k === 0 ? "NOTA FISCAL EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : i.xProd) + t("NCM", dig(i.NCM)) + t("CEST", dig(i.CEST)) + t("CFOP", i.CFOP) +
      t("uCom", i.uCom || "UN") + t("qCom", nq(i.qCom)) + t("vUnCom", nq(i.vUnCom, 10)) + t("vProd", n2(i.vProd)) + t("cEANTrib", ean) + t("uTrib", i.uCom || "UN") + t("qTrib", nq(i.qCom)) + t("vUnTrib", nq(i.vUnCom, 10)) +
      (i.vFrete ? t("vFrete", n2(i.vFrete)) : "") + (i.vDesc ? t("vDesc", n2(i.vDesc)) : "") + (i.vOutro ? t("vOutro", n2(i.vOutro)) : "") + t("indTot", "1"));
    const uf = i.difal ? g("ICMSUFDest",
      t("vBCUFDest", n2(i.difal.vBC)) + t("vBCFCPUFDest", n2(i.difal.vBC)) + t("pFCPUFDest", n4(i.difal.pFCP)) + t("pICMSUFDest", n4(i.difal.pInterna)) + t("pICMSInter", n2(i.difal.pInter)) +
      t("pICMSInterPart", "100.0000") + t("vFCPUFDest", n2(i.difal.vFCP)) + t("vICMSUFDest", n2(i.difal.vDifal)) + t("vICMSUFRemet", "0.00")) : "";
    const imposto = g("imposto", icms(i) + pisCofins("PIS", i.cstPIS, i.vBCPisCofins, i.pPIS, i.vPIS) + pisCofins("COFINS", i.cstCOFINS, i.vBCPisCofins, i.pCOFINS, i.vCOFINS) + uf);
    return `<det nItem="${k + 1}">${prod}${imposto}${t("infAdProd", i.infAdProd)}</det>`;
  }).join("");
  const total = g("total", g("ICMSTot",
    t("vBC", n2(tot.vBC)) + t("vICMS", n2(tot.vICMS)) + t("vICMSDeson", "0.00") + (tot.temDifal ? t("vFCPUFDest", n2(tot.vFCPUFDest)) + t("vICMSUFDest", n2(tot.vICMSUFDest)) + t("vICMSUFRemet", "0.00") : "") +
    t("vFCP", "0.00") + t("vBCST", "0.00") + t("vST", "0.00") + t("vFCPST", "0.00") + t("vFCPSTRet", "0.00") + t("vProd", n2(tot.vProd)) + t("vFrete", n2(tot.vFrete)) + t("vSeg", "0.00") +
    t("vDesc", n2(tot.vDesc)) + t("vII", "0.00") + t("vIPI", "0.00") + t("vIPIDevol", "0.00") + t("vPIS", n2(tot.vPIS)) + t("vCOFINS", n2(tot.vCOFINS)) + t("vOutro", n2(tot.vOutro)) + t("vNF", n2(tot.vNF))));
  const transp = g("transp", t("modFrete", d.modFrete) +
    (d.transporta ? g("transporta", t("CNPJ", dig(d.transporta.CNPJ)) + t("xNome", d.transporta.xNome)) : "") +
    (d.vol ? g("vol", t("qVol", d.vol.qVol) + t("esp", d.vol.esp) + (d.vol.pesoL ? t("pesoL", nq(d.vol.pesoL, 3)) : "") + (d.vol.pesoB ? t("pesoB", nq(d.vol.pesoB, 3)) : "")) : ""));
  const pag = g("pag", d.pag.map((p) => g("detPag", t("tPag", p.tPag) + t("xPag", p.xPag) + t("vPag", n2(p.vPag)))).join(""));
  const interm = d.intermed ? g("infIntermed", t("CNPJ", dig(d.intermed.CNPJ)) + t("idCadIntTran", d.intermed.idCadIntTran)) : "";
  const adic = g("infAdic", t("infCpl", d.infCpl));
  const resp = d.respTec ? g("infRespTec", t("CNPJ", dig(d.respTec.CNPJ)) + t("xContato", d.respTec.xContato) + t("email", d.respTec.email) + t("fone", dig(d.respTec.fone))) : "";
  const xml = `<infNFe xmlns="${NS}" Id="NFe${chave}" versao="4.00">${ide}${emit}${dest}${det}${total}${transp}${pag}${interm}${adic}${resp}</infNFe>`;
  return { chave, infNFe: xml, totais: tot };
}

export type Assinador = { sha1b64: (utf8: string) => string | Promise<string>; rsaSha1b64: (utf8: string) => string | Promise<string>; certB64: string };

/** Assina um elemento que já está na forma canônica e tem xmlns + Id. Devolve o bloco <Signature>. */
export async function assinatura(elementoCanonico: string, id: string, a: Assinador) {
  const digest = await a.sha1b64(elementoCanonico);
  const si = (xmlns: boolean) =>
    `<SignedInfo${xmlns ? ` xmlns="${DS}"` : ""}><CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod><SignatureMethod Algorithm="${DS}rsa-sha1"></SignatureMethod>` +
    `<Reference URI="#${id}"><Transforms><Transform Algorithm="${DS}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms>` +
    `<DigestMethod Algorithm="${DS}sha1"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  const valor = await a.rsaSha1b64(si(true));
  return `<Signature xmlns="${DS}">${si(false)}<SignatureValue>${valor}</SignatureValue><KeyInfo><X509Data><X509Certificate>${a.certB64}</X509Certificate></X509Data></KeyInfo></Signature>`;
}

/** NF-e assinada: <NFe xmlns><infNFe ...>…</infNFe><Signature>…</Signature></NFe> */
export async function nfeAssinada(d: DadosNfe, a: Assinador) {
  const m = montarInfNFe(d);
  const sig = await assinatura(m.infNFe, `NFe${m.chave}`, a);
  const dentro = m.infNFe.replace(`<infNFe xmlns="${NS}" `, "<infNFe ");
  return { ...m, xml: `<NFe xmlns="${NS}">${dentro}${sig}</NFe>` };
}

/** Lote síncrono de uma nota, pronto para o NFeAutorizacao4. */
export const lote = (nfeXml: string, idLote: string) => `<enviNFe xmlns="${NS}" versao="4.00"><idLote>${idLote}</idLote><indSinc>1</indSinc>${nfeXml}</enviNFe>`;
