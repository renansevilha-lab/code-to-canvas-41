// Transmissor de NF-e: recebe do nosso sistema um XML JÁ ASSINADO e entrega à SEFAZ-SP com o certificado A1.
// Existe porque as edge functions do Supabase não conseguem abrir essa conexão (a SEFAZ-SP pede o certificado
// por renegociação TLS). Não monta, não assina e não guarda nada: só repassa e devolve a resposta.
// Variáveis: NFE_TOKEN (segredo combinado com o Supabase), NFE_PFX_B64_ACZ, NFE_PFX_SENHA_ACZ, PORT.
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import crypto from "node:crypto";
import fs from "node:fs";
import forge from "node-forge";

const RAIZ = fs.readFileSync(new URL("./icp-brasil-v10.pem", import.meta.url), "utf8");
const HOSTS = { "1": "nfe.fazenda.sp.gov.br", "2": "homologacao.nfe.fazenda.sp.gov.br" };
const SERVICOS = {
  status: ["nfestatusservico4.asmx", "NFeStatusServico4", "nfeStatusServicoNF"],
  autorizacao: ["nfeautorizacao4.asmx", "NFeAutorizacao4", "nfeAutorizacaoLote"],
  retorno: ["nferetautorizacao4.asmx", "NFeRetAutorizacao4", "nfeRetAutorizacaoLote"],
  consulta: ["nfeconsultaprotocolo4.asmx", "NFeConsultaProtocolo4", "nfeConsultaNF"],
  evento: ["nferecepcaoevento4.asmx", "NFeRecepcaoEvento4", "nfeRecepcaoEvento"],
  inutilizacao: ["nfeinutilizacao4.asmx", "NFeInutilizacao4", "nfeInutilizacaoNF"],
};

const agentes = new Map();
function agente(emitente) {
  if (agentes.has(emitente)) return agentes.get(emitente);
  const A = emitente.toUpperCase();
  const b64 = process.env[`NFE_PFX_B64_${A}`], senha = process.env[`NFE_PFX_SENHA_${A}`];
  if (!b64 || !senha) throw new Error(`certificado de ${emitente} não cadastrado`);
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(b64.replace(/\s+/g, ""))), senha);
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((b) => b.cert).filter(Boolean);
  const kb = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []), ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [])];
  const titular = certs.find((c) => !certs.some((o) => o !== c && o.issuer.hash === c.subject.hash)) ?? certs[0];
  const resto = certs.filter((c) => c !== titular && c.subject.hash !== c.issuer.hash);
  const ag = new https.Agent({
    cert: [titular, ...resto].map((c) => forge.pki.certificateToPem(c)).join(""), key: forge.pki.privateKeyToPem(kb[0].key),
    ca: [...tls.rootCertificates, RAIZ], minVersion: "TLSv1.2", maxVersion: "TLSv1.2", keepAlive: false,
  });
  agentes.set(emitente, ag); return ag;
}

function soap(emitente, ambiente, servico, corpo) {
  const [arq, ns, metodo] = SERVICOS[servico];
  const env = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${ns}">${corpo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
  const dados = Buffer.from(env, "utf8");
  return new Promise((ok, erro) => {
    const r = https.request({ host: HOSTS[ambiente], path: `/ws/${arq}`, method: "POST", agent: agente(emitente), timeout: 45000,
      headers: { "Content-Type": `application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/${ns}/${metodo}"`, "Content-Length": dados.length } }, (res) => {
      const p = []; res.on("data", (c) => p.push(c)); res.on("end", () => ok({ http: res.statusCode, texto: Buffer.concat(p).toString("utf8") }));
    });
    r.on("timeout", () => r.destroy(new Error("a SEFAZ não respondeu em 45 s"))); r.on("error", erro); r.end(dados);
  });
}

const igual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const resp = (res, status, o) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };

http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/saude") return resp(res, 200, { ok: true });
  if (req.method !== "POST" || req.url !== "/enviar") return resp(res, 404, { erro: "não existe" });
  if (!process.env.NFE_TOKEN || !igual(req.headers["x-token"] ?? "", process.env.NFE_TOKEN)) return resp(res, 401, { erro: "sem permissão" });
  try {
    const p = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 600000) return resp(res, 413, { erro: "grande demais" }); p.push(c); }
    const b = JSON.parse(Buffer.concat(p).toString("utf8"));
    const ambiente = String(b.ambiente) === "1" ? "1" : "2";
    if (!SERVICOS[b.servico]) return resp(res, 400, { erro: "serviço desconhecido" });
    if (typeof b.corpo !== "string" || !b.corpo.startsWith("<")) return resp(res, 400, { erro: "corpo inválido" });
    const r = await soap(String(b.emitente ?? "acz").replace(/[^a-z0-9]/gi, ""), ambiente, b.servico, b.corpo);
    resp(res, 200, { ok: r.http === 200, ...r });
  } catch (e) { resp(res, 200, { ok: false, erro: String(e?.message ?? e).slice(0, 400) }); }
}).listen(process.env.PORT || 8080, () => console.log("transmissor de NF-e no ar"));
