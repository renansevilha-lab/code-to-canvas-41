// Emissor próprio de NF-e — v0: só `?modulo=cert-status` (confere se o certificado A1 e a senha
// cadastrados nos segredos abrem). Nunca devolve o certificado, a chave nem a senha: só nome, CNPJ e validade.
import forge from "npm:node-forge@1.3.1";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function certStatus(apelido: string) {
  const A = apelido.toUpperCase();
  const b64 = Deno.env.get(`NFE_CERT_PFX_B64_${A}`) ?? "";
  const senha = Deno.env.get(`NFE_CERT_SENHA_${A}`) ?? "";
  const r: Record<string, unknown> = { emitente: apelido, tem_certificado: !!b64, tem_senha: !!senha, tamanho_b64: b64.length };
  if (!b64 || !senha) return { ...r, ok: false, erro: "falta cadastrar o segredo do certificado ou da senha" };
  let der: string;
  try { der = forge.util.decode64(b64.replace(/\s+/g, "")); } catch { return { ...r, ok: false, erro: "o texto do certificado não é válido (colagem incompleta?)" }; }
  let p12;
  try { p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), senha); }
  catch (e) { return { ...r, ok: false, erro: "o certificado não abriu com a senha cadastrada", detalhe: String((e as Error).message ?? e).slice(0, 120) }; }
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((b: any) => b.cert).filter(Boolean);
  const chaves = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];
  // o certificado do titular é o que não assina nenhum outro da cadeia
  const titular = certs.find((c: any) => !certs.some((o: any) => o !== c && o.issuer.hash === c.subject.hash)) ?? certs[0];
  if (!titular) return { ...r, ok: false, erro: "o arquivo não tem certificado dentro" };
  const cn = String(titular.subject.getField("CN")?.value ?? "");
  const cnpj = (/(\d{14})/.exec(cn) ?? [])[1] ?? null;
  const ate = titular.validity.notAfter as Date;
  return {
    ...r, ok: chaves.length > 0 && ate.getTime() > Date.now(), titular: cn, cnpj,
    valido_de: (titular.validity.notBefore as Date).toISOString(), valido_ate: ate.toISOString(),
    dias_restantes: Math.floor((ate.getTime() - Date.now()) / 86400000),
    tem_chave_privada: chaves.length > 0, certificados_na_cadeia: certs.length,
    emissor: String(titular.issuer.getField("CN")?.value ?? ""),
  };
}

// Raiz ICP-Brasil v10 (assina o certificado dos servidores da SEFAZ-SP; não vem na lista padrão). Vence em 01/07/2032.
const ICP_RAIZ_V10 = `-----BEGIN CERTIFICATE-----
MIIGrDCCBJSgAwIBAgIJANLVi0S/gZNCMA0GCSqGSIb3DQEBDQUAMIGYMQswCQYD
VQQGEwJCUjETMBEGA1UECgwKSUNQLUJyYXNpbDE9MDsGA1UECww0SW5zdGl0dXRv
IE5hY2lvbmFsIGRlIFRlY25vbG9naWEgZGEgSW5mb3JtYWNhbyAtIElUSTE1MDMG
A1UEAwwsQXV0b3JpZGFkZSBDZXJ0aWZpY2Fkb3JhIFJhaXogQnJhc2lsZWlyYSB2
MTAwHhcNMTkwNzAxMTkxNTU5WhcNMzIwNzAxMTIwMDU5WjCBmDELMAkGA1UEBhMC
QlIxEzARBgNVBAoMCklDUC1CcmFzaWwxPTA7BgNVBAsMNEluc3RpdHV0byBOYWNp
b25hbCBkZSBUZWNub2xvZ2lhIGRhIEluZm9ybWFjYW8gLSBJVEkxNTAzBgNVBAMM
LEF1dG9yaWRhZGUgQ2VydGlmaWNhZG9yYSBSYWl6IEJyYXNpbGVpcmEgdjEwMIIC
IjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAk3AxKl1ZtP0pNyjChqO7qNkn
+/sClZeqiV/Kd7KnnbkDbI2y3VWcUG7feCE/deIxot6GH6JXncRG794UZl+4doD0
D0/cEwBd4DvrDSZm0RT40xhmYYOTxZDJxv+coTHdmsT5aNmSkktfjzYX4HQHh/7M
em+kTOpT/3E4K6B7KVs9HkOT7nXx5yU1qYbVWqI0qpJM9mOTSFx8C9HiKcHvLCvt
1ioXKPAmFuHPkayOcXP2MXeb+VRNjWKU4E+L2t5uZPKVx1M/9i1DztlLb4K8OfYg
GaPDUSF1sxnoGk5qZHLleO6KjCpmuQepmgsBvxi2YNO7X2YUwQQx1AXNSolgtkAR
5gt+1WzxhbFUhItQqlhqxgWHefLmiT5T/Ctz/P2v+zSO4efkkIzsi1iwD+ypZvM2
lnIvB24RcSN6jzmCahLPX4CwjwIK6JsSoMVxIhpZHCguUP4LXqP8IWUZ6WgS/4zB
7B9E0EICl2rM1PRy+6ulv+ZOW256e8a0pijUB+hXM1msUq9L92476FAAX8va3sP7
+Uut94+bGHmubcTLImWUPrxNT7QyrvE3FyHicfiHioeFL2oV4cXTLZrEq2wS8R4P
KPdSzNn5Z9e2uMEGYQaSNO+OwvVycpIhOBOqrm12wJ9ZhWKtM5UOo34/o37r5ZBI
TYXAGbhqQDB9mWXwH+0CAwEAAaOB9jCB8zBOBgNVHSAERzBFMEMGBWBMAQEAMDow
OAYIKwYBBQUHAgEWLGh0dHA6Ly9hY3JhaXouaWNwYnJhc2lsLmdvdi5ici9EUENh
Y3JhaXoucGRmMEAGA1UdHwQ5MDcwNaAzoDGGL2h0dHA6Ly9hY3JhaXouaWNwYnJh
c2lsLmdvdi5ici9MQ1JhY3JhaXp2MTAuY3JsMB8GA1UdIwQYMBaAFHTzfv/8n1N6
8Xzrqz6kptoYukVjMB0GA1UdDgQWBBR0837//J9TevF866s+pKbaGLpFYzAPBgNV
HRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBBjANBgkqhkiG9w0BAQ0FAAOCAgEA
eCNhBSuy/Ih/T+1VOtAJju85SrtoE3vET1qXASpmjQllDHG/ph7VFNRAkC+gha+B
CbjoA5oJ/8wwl+Qdp1KGz6nXXFTLx3osU+kjm0srmBf9nyXHPqvFyvBeB0A7sYb7
TmII9GKD20oCxsdkccR/oE/JuTaNnGq0GYZ2aDb5v62uLi21Y6P9UBiTxZqQ4ojW
ET6kXNjlK238jpXv17FR8Sg3VusCvX7Q8eJkavvHHZDeWck2fSA+ycAc2JeL2Z0B
MSxGWpH32WM9J8+6XqCJUXHiWEV0zCE8wDYiYC+047pTxQI/gB/FcU7jvylh98DJ
kQPHd/Tp6Og3ynlDA9n9uBbxYHVRZs9vsZ/7xTFaxRe+zk8dhgKgZ/3RrcMFB570
2t8LFbyuUE/kQVY6rZ0QJ9qMWQ7VPLRwRhiMeU3k8WDJb/tBbOXHBqldTbWyQ+mp
MEDWhbrzE/IED82wAuO23Tb05cYk2xC7+Izef8fSc3XdJDuPSbcDpWukzyCDtSEH
isLiGEtIbYRiPsF3czlQPsnIEVoTTCWxHCH1zYR6zScSv18Qh69qVe2J40K5jZoP
GEOhq/oKhVJQAdvAFW5Odp7mF3Tk9nivjjsctJSxY26LFiV5GRV+07SSse4ti0aO
jO5PLg5SWjfcOtBG2rz02EIvQAmLcb0kGBtfdj0lW/w=
-----END CERTIFICATE-----`;

/** Abre o certificado dos segredos e devolve os PEM para a conexão. Nunca sai da função. */
function abrirCert(apelido: string) {
  const A = apelido.toUpperCase();
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64((Deno.env.get(`NFE_CERT_PFX_B64_${A}`) ?? "").replace(/\s+/g, ""))), Deno.env.get(`NFE_CERT_SENHA_${A}`) ?? "");
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((b: any) => b.cert).filter(Boolean);
  const kb = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []), ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [])];
  const titular = certs.find((c: any) => !certs.some((o: any) => o !== c && o.issuer.hash === c.subject.hash)) ?? certs[0];
  const resto = certs.filter((c: any) => c !== titular && c.subject.hash !== c.issuer.hash);
  return { key: kb[0].key, titular, certPem: [titular, ...resto].map((c: any) => forge.pki.certificateToPem(c)).join(""), keyPem: forge.pki.privateKeyToPem(kb[0].key) };
}

const SEFAZ_SP: Record<string, Record<string, string>> = {
  "2": { status: "https://homologacao.nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx", autorizacao: "https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx" },
  "1": { status: "https://nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx", autorizacao: "https://nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx" },
};

/** Chamada SOAP 1.2 à SEFAZ com o certificado do emitente. */
async function soap(apelido: string, url: string, servico: string, metodo: string, corpo: string) {
  const c = abrirCert(apelido);
  const client = (Deno as any).createHttpClient({ http1: true, http2: false, caCerts: [ICP_RAIZ_V10], cert: c.certPem, key: c.keyPem, certChain: c.certPem, privateKey: c.keyPem });
  const env = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${servico}">${corpo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
  try {
    const r = await fetch(url, { method: "POST", client, body: env, headers: { "Content-Type": `application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/${servico}/${metodo}"` }, signal: AbortSignal.timeout(20000) } as any);
    return { http: r.status, texto: await r.text() };
  } finally { try { client.close(); } catch { /* */ } }
}
const tag = (xml: string, t: string) => (new RegExp(`<${t}[^>]*>([^<]*)</${t}>`).exec(xml) ?? [])[1] ?? null;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const modulo = u.searchParams.get("modulo") ?? "cert-status";
  if (modulo === "cert-status") return json(certStatus(u.searchParams.get("emitente") ?? "acz"));
  if (modulo === "sefaz-status") {
    const amb = u.searchParams.get("ambiente") === "1" ? "1" : "2";
    try {
      const r = await soap(u.searchParams.get("emitente") ?? "acz", SEFAZ_SP[amb].status, "NFeStatusServico4", "nfeStatusServicoNF",
        `<consStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>${amb}</tpAmb><cUF>35</cUF><xServ>STATUS</xServ></consStatServ>`);
      return json({ ok: r.http === 200, ambiente: amb, http: r.http, cStat: tag(r.texto, "cStat"), xMotivo: tag(r.texto, "xMotivo"), dhRecbto: tag(r.texto, "dhRecbto"), tMed: tag(r.texto, "tMed"), cru: r.http === 200 ? undefined : r.texto.slice(0, 600) });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  return json({ erro: "módulo desconhecido" }, 400);
});
