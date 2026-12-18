// Emissor próprio de NF-e — v0: só `?modulo=cert-status` (confere se o certificado A1 e a senha
// cadastrados nos segredos abrem). Nunca devolve o certificado, a chave nem a senha: só nome, CNPJ e validade.
import forge from "npm:node-forge@1.3.1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { lerXml, lista } from "../_shared/nfe.ts";
import { gerarDanfe } from "../_shared/danfe.ts";
import { type DadosNfe, type ItemNfe, dhBrasilia, eventoAssinado, lote, loteEventos, nfeAssinada } from "../_shared/nfe-xml.ts";
import { appDoToken } from "../_shared/tiktok-apps.ts";
import { DIST_URL, EVENTO_AN_URL, type DocDist, type EventoRecebido, type NotaRecebida, envelopeDist, interpretarDoc, lerRetDist, lerRetEventos } from "../_shared/nfe-dist.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-ensaio",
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
function abrirCert(apelido: string, cnpjEsperado?: string) {
  const A = apelido.toUpperCase();
  if (!Deno.env.get(`NFE_CERT_PFX_B64_${A}`) || !Deno.env.get(`NFE_CERT_SENHA_${A}`)) throw new Error(`certificado do emitente "${apelido}" não está cadastrado`);
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64((Deno.env.get(`NFE_CERT_PFX_B64_${A}`) ?? "").replace(/\s+/g, ""))), Deno.env.get(`NFE_CERT_SENHA_${A}`) ?? "");
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).map((b: any) => b.cert).filter(Boolean);
  const kb = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []), ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [])];
  const titular = certs.find((c: any) => !certs.some((o: any) => o !== c && o.issuer.hash === c.subject.hash)) ?? certs[0];
  const resto = certs.filter((c: any) => c !== titular && c.subject.hash !== c.issuer.hash);
  // trava: o certificado tem de ser da MESMA empresa que vai emitir, e estar dentro da validade
  const cnpjCert = (/(\d{14})/.exec(String(titular.subject.getField("CN")?.value ?? "")) ?? [])[1] ?? "";
  if (cnpjEsperado && cnpjCert !== cnpjEsperado) throw new Error(`o certificado cadastrado para "${apelido}" é do CNPJ ${cnpjCert || "?"}, não do emitente ${cnpjEsperado}`);
  if ((titular.validity.notAfter as Date).getTime() < Date.now()) throw new Error(`o certificado de "${apelido}" está vencido`);
  return { key: kb[0].key, titular, certPem: [titular, ...resto].map((c: any) => forge.pki.certificateToPem(c)).join(""), keyPem: forge.pki.privateKeyToPem(kb[0].key) };
}

const SEFAZ_SP: Record<string, Record<string, string>> = {
  "2": { status: "https://homologacao.nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx", autorizacao: "https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx", consulta: "https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeconsultaprotocolo4.asmx" },
  "1": { status: "https://nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx", autorizacao: "https://nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx", consulta: "https://nfe.fazenda.sp.gov.br/ws/nfeconsultaprotocolo4.asmx" },
};

// Contingência SVC-AN (Sefaz Virtual de Contingência do Ambiente Nacional), a que SP usa quando a SEFAZ-SP cai.
// Só vale com a SEFAZ-SP tendo ativado a SVC; a nota sai com tpEmis 6 (vai na chave) e é consultada na SVC.
const SVC_AN: Record<string, Record<string, string>> = {
  "2": { status: "https://hom.sefazvirtual.fazenda.gov.br/NFeStatusServico4/NFeStatusServico4.asmx", autorizacao: "https://hom.sefazvirtual.fazenda.gov.br/NFeAutorizacao4/NFeAutorizacao4.asmx", consulta: "https://hom.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx" },
  "1": { status: "https://www.sefazvirtual.fazenda.gov.br/NFeStatusServico4/NFeStatusServico4.asmx", autorizacao: "https://www.sefazvirtual.fazenda.gov.br/NFeAutorizacao4/NFeAutorizacao4.asmx", consulta: "https://www.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx" },
};
/** Para onde vai/é consultada a nota: pelo tpEmis da chave (posição 35). */
function sefazDaChave(chave: string, amb: string) { return chave.charAt(34) === "6" ? SVC_AN[amb] : SEFAZ_SP[amb]; }
/** Liga a contingência nos dados da nota quando nfe_emitente.config.contingencia.ativa = true (ambiente de testes só com .homologacao). */
function aplicarContingencia(d: DadosNfe, cfg: any) {
  const c = cfg?.contingencia;
  if (!c?.ativa || (d.ambiente !== 1 && !c?.homologacao)) return;
  d.tpEmis = "6"; d.dhCont = c.dh_cont ?? dhBrasilia(); d.xJust = String(c.x_just ?? "SEFAZ-SP indisponivel, emissao em contingencia SVC-AN").slice(0, 256);
}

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
/** Mesma chamada, mas saindo pelo BANCO (função nfe_sefaz_post, libcurl): é o caminho que a SEFAZ-SP aceita. */
async function soapBanco(e: Emitente, url: string, servico: string, metodo: string, corpo: string) {
  const c = abrirCert(e.apelido, e.cnpj);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const env = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${servico}">${corpo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
  const { data, error } = await db.rpc("nfe_sefaz_post", { p_url: url, p_content_type: `application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/${servico}/${metodo}"`, p_corpo: env, p_cert: c.certPem, p_key: c.keyPem });
  if (error) throw new Error(error.message);
  if (!data?.ok && data?.erro) throw new Error(data.erro);
  return { http: data.http as number, texto: String(data.texto ?? "") };
}
/** A SEFAZ-SP NÃO assina o protocolo de autorização (não há o que conferir por assinatura). O que dá para conferir, e é
 *  conferido antes de aceitar qualquer "autorizada": o protocolo é DESTA nota — mesma chave, mesmo ambiente e o mesmo
 *  resumo (digVal) do XML que nós assinamos. Devolve o motivo da recusa, ou null se confere. */
function protocoloNaoConfere(prot: string, chave: string, xmlAssinado: string, amb: "1" | "2"): string | null {
  if (!prot) return "a resposta veio sem o protocolo";
  if (tag(prot, "chNFe") !== chave) return "o protocolo é de outra chave";
  if (tag(prot, "tpAmb") !== amb) return "o protocolo é de outro ambiente";
  if (!/^\d{15}$/.test(tag(prot, "nProt") ?? "")) return "o protocolo veio sem número";
  const nosso = tag(xmlAssinado, "DigestValue");
  if (!nosso || tag(prot, "digVal") !== nosso) return "o resumo (digVal) do protocolo não é o do XML que assinamos";
  return null;
}
/** NFeConsultaProtocolo4: situação de uma nota pela chave. */
async function consultarChave(em: Emitente, chave: string, amb: "1" | "2") {
  const corpo = `<consSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>${amb}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${chave}</chNFe></consSitNFe>`;
  const r = await soapBanco(em, sefazDaChave(chave, amb).consulta, "NFeConsultaProtocolo4", "nfeConsultaNF", corpo);
  const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(r.texto)?.[0] ?? "";
  return { http: r.http, cStat: tag(r.texto, "cStat"), xMotivo: tag(r.texto, "xMotivo"), prot_cStat: tag(prot, "cStat"), nProt: tag(prot, "nProt"), prot };
}
// ---------- Shopee (mandar a nota emitida pelo app e confirmar o envio) — mesmas chamadas da shopee-destravar ----------
type ShopeeCtx = { shopId: number; partnerId: number; partnerKey: string; token: string };
async function hmacHexShopee(key: string, msg: string) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)))).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function shopeeCtx(shopId: number): Promise<ShopeeCtx> {
  const { data } = await admin().from("oauth_tokens_shopee").select("shop_id, partner_id, access_token").eq("shop_id", shopId).single();
  if (!data) throw new Error(`token da Shopee não encontrado para a loja ${shopId}`);
  const pid = String(data.partner_id);
  const key = pid === "2034179" ? Deno.env.get("SHOPEE_PARTNER_KEY") : pid === "2037384" ? Deno.env.get("SHOPEE_PARTNER_KEY_SVL") : null;
  if (!key) throw new Error(`sem credencial da Shopee para o partner ${pid}`);
  return { shopId: Number(data.shop_id), partnerId: Number(pid), partnerKey: key.trim(), token: String(data.access_token) };
}
async function shopeeUrl(c: ShopeeCtx, path: string) {
  const ts = Math.floor(Date.now() / 1000);
  const url = new URL((Deno.env.get("SHOPEE_HOST") || "https://partner.shopeemobile.com") + path);
  url.searchParams.set("partner_id", String(c.partnerId)); url.searchParams.set("timestamp", String(ts));
  url.searchParams.set("access_token", c.token); url.searchParams.set("shop_id", String(c.shopId));
  url.searchParams.set("sign", await hmacHexShopee(c.partnerKey, `${c.partnerId}${path}${ts}${c.token}${c.shopId}`));
  return url;
}
async function shopeeJson(r: Response) { const t = await r.text(); try { return JSON.parse(t); } catch { return { error: "resposta_nao_json", message: t.slice(0, 300) }; } }
async function shopeeGet(c: ShopeeCtx, path: string, params: Record<string, string>) {
  const url = await shopeeUrl(c, path); for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return shopeeJson(await fetch(url.toString()));
}
async function shopeePost(c: ShopeeCtx, path: string, body: unknown) {
  return shopeeJson(await fetch((await shopeeUrl(c, path)).toString(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
}
/** endereço padrão e horário recomendado (igual à shopee-destravar). null = não há coleta. */
function escolherColetaShopee(resp: any): { address_id: number; pickup_time_id: string } | null {
  const lista = (resp?.response?.pickup?.address_list ?? []) as any[];
  if (!resp?.response?.info_needed?.pickup || !lista.length) return null;
  const end = lista.find((a) => (a.address_flag ?? []).includes("default_address")) ?? lista.find((a) => (a.address_flag ?? []).includes("pickup_address")) ?? lista[0];
  const slots = (end.time_slot_list ?? []) as any[];
  const slot = slots.find((s) => (s.flags ?? []).includes("recommended")) ?? slots[0];
  return slot ? { address_id: Number(end.address_id), pickup_time_id: String(slot.pickup_time_id) } : null;
}
// ---------- Tiny (só leitura) ----------
const TINY = "https://api.tiny.com.br/public-api/v3";
async function tinyGet(conta: string, caminho: string) {
  const { data } = await admin().from("oauth_tokens_tiny").select("access_token").eq("conta", conta).limit(1).maybeSingle();
  if (!data?.access_token) throw new Error("token do Tiny não encontrado");
  for (let i = 0; ; i++) {
    const r = await fetch(TINY + caminho, { headers: { Authorization: "Bearer " + data.access_token }, signal: AbortSignal.timeout(15000) });
    if (r.status === 429 && i < 2) { await new Promise((ok) => setTimeout(ok, 2500 * (i + 1))); continue; }
    return { http: r.status, corpo: await r.json().catch(() => null) };
  }
}
const SENSIVEL = /nome|cpf|cnpj|email|fone|celular|endereco|numero|complemento|bairro|cep|rg|inscricao/i;
function mascarar(v: any, dentro = false): any {
  if (Array.isArray(v)) return v.map((x) => mascarar(x, dentro));
  if (v && typeof v === "object") {
    const o: any = {};
    for (const k of Object.keys(v)) {
      const d = dentro || /cliente|entrega|contato|destinat/i.test(k);
      const x = v[k];
      o[k] = x && typeof x === "object" ? mascarar(x, d) : d && SENSIVEL.test(k) && x !== null && x !== "" ? `***(${String(x).length})` : x;
    }
    return o;
  }
  return v;
}
// ---------- nota a partir do pedido do Tiny ----------
const semAcento = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7e]/g, "").trim();
const r2 = (n: number) => Math.round(n * 100) / 100;
/** divide um valor pelos itens na proporção do valor de cada um; a sobra do arredondamento vai no último */
function ratear(total: number, pesos: number[]) {
  const soma = pesos.reduce((a, b) => a + b, 0); if (!total || !soma) return pesos.map(() => 0);
  const out = pesos.map((p) => r2(total * p / soma)); out[out.length - 1] = r2(total - out.slice(0, -1).reduce((a, b) => a + b, 0)); return out;
}
async function cMunDoCep(cep: string, cidade: string, uf: string) {
  const c = cep.replace(/\D/g, "");
  try { const r = await fetch(`https://viacep.com.br/ws/${c}/json/`, { signal: AbortSignal.timeout(6000) }); const j = await r.json(); if (j?.ibge) return String(j.ibge); } catch { /* cai na busca pelo nome */ }
  try {
    const r = await fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${uf}/municipios`, { signal: AbortSignal.timeout(8000) }); const l = await r.json();
    const alvo = semAcento(cidade).toLowerCase(); const m = (l ?? []).find((x: any) => semAcento(x.nome).toLowerCase() === alvo); if (m) return String(m.id);
  } catch { /* sem código */ }
  throw new Error(`não achei o código do município de ${cidade}/${uf}`);
}
/** Imposto de um item. Lucro Real (CRT 3) = a regra no banco (nfe_calcular_item, conferida com o Tiny);
 *  Simples Nacional (CRT 1) = CSOSN da empresa, sem ICMS, PIS/COFINS da operação (sem destaque), IPI CST da config. */
async function calcularItem(emitenteId: number, crt: number, cfg: any, x: { uf: string; emitUf: string; indIE: string; ncm: string; orig: string; base: number }) {
  const db = admin();
  if (crt !== 1) {
    const { data: c, error } = await db.rpc("nfe_calcular_item", { p_emitente: emitenteId, p_operacao: "venda", p_uf: x.uf, p_ind_ie: x.indIE, p_ncm: x.ncm, p_orig: x.orig, p_base: x.base });
    if (error || c?.erro) throw new Error("cálculo do imposto: " + (error?.message ?? c.erro));
    return c;
  }
  const { data: op, error } = await db.from("nfe_regra_operacao").select("*").eq("emitente_id", emitenteId).eq("operacao", "venda").single();
  if (error || !op) throw new Error("a empresa não tem a regra da venda cadastrada");
  return {
    cfop: x.uf === x.emitUf ? op.cfop_interno : op.cfop_interestadual, cst_icms: String(cfg.simples?.csosn ?? "400"), v_bc: 0, p_icms: 0, v_icms: 0,
    cst_pis: op.cst_pis, p_pis: 0, v_pis: 0, cst_cofins: op.cst_cofins, p_cofins: 0, v_cofins: 0,
    ipi: cfg.ipi ? { cst: cfg.ipi.cst, cenq: cfg.ipi.cenq, v_bc: cfg.ipi.cst === "99" ? x.base : 0 } : null, ibs: null, c_benef: null,
  };
}
async function dadosDePedido(conta: string, tinyPedidoId: string, numero: number, opts: { emitente?: string; ambiente?: 1 | 2; notaTinyDevolvida?: number } = {}) {
  const avisos: string[] = [];
  const pr = await tinyGet(conta, `/pedidos/${tinyPedidoId}`);
  if (pr.http !== 200 || !pr.corpo) throw new Error(`o Tiny não devolveu o pedido (${pr.http})`);
  const p = pr.corpo; const db = admin();
  // quem emite = a empresa da conta do Tiny (ottz = ACZ, Lucro Real; svl = SVL, Simples Nacional)
  // (opts.emitente: pedido da Bumi lido no Tiny da Ottz, mas a nota é da SVL)
  const em = await emitenteDe({ apelido: opts.emitente ?? (conta === "svl" ? "svl" : "acz") });
  const { data: eFull } = await db.from("nfe_emitente").select("*").eq("id", em.id).single();
  const { data: op } = await db.from("nfe_regra_operacao").select("natureza").eq("emitente_id", em.id).eq("operacao", "venda").single();
  const cfg = eFull.config ?? {}; const ee = eFull.endereco ?? {};
  // pedido do marketplace: no Tiny da SVL o pedido é uma cópia sem canal, e o número da Shopee vem na ordem de compra
  const xPedPedido = String(p.ecommerce?.numeroPedidoEcommerce || p.numeroOrdemCompra || "") || undefined;
  const ent = p.enderecoEntrega?.cpfCnpj ? p.enderecoEntrega : null; const cli = p.cliente ?? {}; const end = cli.endereco ?? {};
  const doc = String(cli.cpfCnpj ?? "").replace(/\D/g, "");
  if (doc.length !== 11 && doc.length !== 14) throw new Error("o pedido está sem CPF/CNPJ do cliente");
  const uf = String(end.uf ?? "").toUpperCase();
  const cMun = await cMunDoCep(String(end.cep ?? ""), String(end.municipio ?? ""), uf);
  const ie = String(cli.inscricaoEstadual ?? "").replace(/\D/g, ""); const indIE = doc.length === 14 && ie ? "1" : "9";
  const itensP = (p.itens ?? []) as any[]; if (!itensP.length) throw new Error("o pedido está sem itens");
  // Full do Mercado Livre e FBA da Amazon: quem emite a nota é o próprio marketplace (série própria). Nunca emitir por aqui.
  // nota do Tiny já CANCELADA (situação 3) não conta
  // nota do Tiny já DEVOLVIDA pelo sistema (emitida pela empresa errada) também não conta
  const serieTiny = String(p.notaFiscal?.situacao ?? "") === "3" || (opts.notaTinyDevolvida && Number(p.notaFiscal?.id) === opts.notaTinyDevolvida) ? "" : String(p.notaFiscal?.serie ?? ""); const serieDoTiny = String(cfg.serie_tiny ?? "20");
  if (/amazon/i.test(String(p.ecommerce?.nome ?? "")) || /fulfillment|full/i.test(String(p.transportador?.formaEnvio?.nome ?? "")) || (serieTiny && serieTiny !== serieDoTiny && serieTiny !== String(em.serie)))
    throw new Error(`pedido do Full/FBA ou de outra série (${serieTiny || "sem nota"}): a nota é emitida pelo marketplace, não por nós`);
  // dados fiscais do produto: o CADASTRO FISCAL do app (produtos_fiscal) quando está completo; senão o Tiny (e guarda no cadastro)
  const prods = [] as any[];
  const skusPed = itensP.map((it) => String(it.produto.sku));
  const cadQ = await db.from("produtos_fiscal").select("sku, ncm, origem, gtin, gtin_embalagem, cest, unidade, peso_liquido, peso_bruto, fonte, bruto").in("sku", skusPed);
  const cad = new Map(((cadQ.error ? [] : cadQ.data ?? []) as any[]).map((c) => [String(c.sku), c]));
  const baseQ = await db.from("produtos").select("sku, gtin, unidade, peso_liquido, peso_bruto").in("sku", skusPed);
  const baseP = new Map(((baseQ.data ?? []) as any[]).map((b) => [String(b.sku), b]));
  for (const it of itensP) {
    const sku = String(it.produto.sku); const c = cad.get(sku); const b = baseP.get(sku) ?? {};
    // "nota" = veio da última nota; só vale depois que o XML dela foi lido (CEST e código de barras da embalagem)
    if (c && /^\d{8}$/.test(String(c.ncm ?? "").replace(/\D/g, "")) && String(c.origem ?? "") !== "" && (c.fonte !== "nota" || c.bruto)) {
      prods.push({ ncm: c.ncm, origem: c.origem, gtin: c.gtin || b.gtin || "", tributacao: { gtinEmbalagem: c.gtin_embalagem || "" }, cest: c.cest || "", unidade: c.unidade || b.unidade || "UN",
        dimensoes: { pesoLiquido: Number(c.peso_liquido ?? b.peso_liquido ?? 0), pesoBruto: Number(c.peso_bruto ?? b.peso_bruto ?? 0) }, _fonte: "cadastro" });
      continue;
    }
    const g = await tinyGet(conta, `/produtos/${it.produto.id}`); if (g.http !== 200) throw new Error(`o Tiny não devolveu o produto ${sku} (${g.http})`);
    prods.push(g.corpo);
    if (!cadQ.error && conta === "ottz" && c?.fonte !== "manual") { // melhor-esforço: o que veio do Tiny entra no cadastro
      const t = g.corpo;
      await db.from("produtos_fiscal").upsert({ sku, id_tiny: it.produto.id, conta: "ottz", nome: t.descricao ?? null, ncm: String(t.ncm ?? ""), origem: String(t.origem ?? ""), gtin: String(t.gtin ?? ""),
        gtin_embalagem: String(t.tributacao?.gtinEmbalagem ?? "") || null, unidade: String(t.unidade ?? ""), peso_liquido: Number(t.dimensoes?.pesoLiquido ?? 0) || null, peso_bruto: Number(t.dimensoes?.pesoBruto ?? 0) || null,
        fonte: "tiny", bruto: { lido_em: new Date().toISOString(), do_tiny: true }, atualizado_em: new Date().toISOString() }, { onConflict: "sku" }).then(() => null, () => null);
    }
  }
  const vProds = itensP.map((it) => r2(Number(it.quantidade) * Number(it.valorUnitario)));
  const descs = ratear(Number(p.valorDesconto ?? 0), vProds), fretes = ratear(Number(p.valorFrete ?? 0), vProds), outros = ratear(Number(p.valorOutrasDespesas ?? 0), vProds);
  const itens: ItemNfe[] = []; let pesoL = 0, pesoB = 0;
  for (let i = 0; i < itensP.length; i++) {
    const it = itensP[i], pd = prods[i] ?? {}; const ncm = String(pd.ncm ?? "").replace(/\D/g, ""); const orig = String(pd.origem ?? "0");
    if (ncm.length !== 8) throw new Error(`produto ${it.produto.sku} sem NCM no Tiny`);
    const base = r2(vProds[i] - descs[i] + fretes[i] + outros[i]);
    const c = await calcularItem(em.id, Number(eFull.crt), cfg, { uf, emitUf: em.uf, indIE, ncm, orig, base });
    const q = Number(it.quantidade);
    pesoL += q * Number(pd.dimensoes?.pesoLiquido ?? 0); pesoB += q * Number(pd.dimensoes?.pesoBruto ?? 0);
    itens.push({
      cProd: String(it.produto.sku), cEAN: String(pd.gtin ?? ""), cEANTrib: String(pd.tributacao?.gtinEmbalagem ?? pd.gtinEmbalagem ?? "") || undefined, xProd: semAcento(it.produto.descricao), NCM: ncm, CEST: String(pd.cest ?? pd.tributacao?.cest ?? ""), cBenef: c.c_benef ?? undefined, CFOP: c.cfop,
      uCom: semAcento(pd.unidade || "UN"), qCom: q, vUnCom: Number(it.valorUnitario), vProd: vProds[i], vDesc: descs[i], vFrete: fretes[i], vOutro: outros[i], orig,
      cstICMS: c.cst_icms, vBC: Number(c.v_bc), pICMS: Number(c.p_icms), vICMS: Number(c.v_icms),
      difal: c.cst_icms === "00" && uf !== em.uf && indIE === "9" ? { vBC: base, pFCP: Number(c.p_fcp), pInterna: Number(c.aliq_interna_destino), pInter: Number(c.p_icms), vFCP: Number(c.v_fcp), vDifal: Number(c.v_difal) } : null,
      cstPIS: c.cst_pis, pPIS: Number(c.p_pis), vPIS: Number(c.v_pis), cstCOFINS: c.cst_cofins, pCOFINS: Number(c.p_cofins), vCOFINS: Number(c.v_cofins), vBCPisCofins: base,
      xPed: xPedPedido,
      ipi: c.ipi ? { cEnq: c.ipi.cenq, CST: c.ipi.cst, vBC: Number(c.ipi.v_bc), pIPI: 0, vIPI: 0 } : null,
      ibscbs: c.ibs ? { CST: c.ibs.cst, cClassTrib: c.ibs.cclasstrib, vBC: Number(c.ibs.v_bc), pIBSUF: Number(c.ibs.p_ibs_uf), vIBSUF: Number(c.ibs.v_ibs_uf), pIBSMun: Number(c.ibs.p_ibs_mun), vIBSMun: Number(c.ibs.v_ibs_mun), vIBS: r2(Number(c.ibs.v_ibs_uf) + Number(c.ibs.v_ibs_mun)), pCBS: Number(c.ibs.p_cbs), vCBS: Number(c.ibs.v_cbs) } : null,
    });
  }
  const vNF = r2(itens.reduce((a, i) => a + i.vProd - (i.vDesc ?? 0) + (i.vFrete ?? 0) + (i.vOutro ?? 0), 0));
  if (Math.abs(vNF - Number(p.valorTotalPedido ?? vNF)) > 0.01) avisos.push(`total da nota ${vNF} difere do total do pedido ${p.valorTotalPedido}`);
  const pg = (p.pagamentosIntegrados ?? []) as any[];
  const chaveEnd = (x: any) => semAcento([x?.endereco, x?.numero, x?.complemento, x?.bairro, String(x?.cep ?? "").replace(/\D/g, "")].join("|")).toLowerCase();
  const entregaDif = !!ent && (chaveEnd(ent) !== chaveEnd(end) || String(ent.cpfCnpj).replace(/\D/g, "") !== doc);
  const cMunEnt = entregaDif ? await cMunDoCep(String(ent.cep ?? ""), String(ent.municipio ?? ""), String(ent.uf ?? "").toUpperCase()) : "";
  const agora = dhBrasilia();
  const dados: DadosNfe = {
    ambiente: opts.ambiente ?? 2, cUF: "35", cNF: String(Math.floor(Math.random() * 99999999)).padStart(8, "0"), natOp: op?.natureza ?? "Venda de Mercadoria", serie: em.serie, numero, dhEmi: agora, dhSaiEnt: agora,
    tpNF: 1, idDest: uf === em.uf ? 1 : 2, cMunFG: ee.cMun, finNFe: 1, indFinal: 1, indPres: cfg.ind_pres ?? "2", indIntermed: cfg.ind_intermed ?? "0", verProc: "OttzGestao 1.0",
    autXML: cfg.aut_xml ?? [], xPed: xPedPedido ?? null,
    emit: { CNPJ: eFull.cnpj, xNome: eFull.razao_social, xFant: eFull.fantasia ?? undefined, IE: eFull.ie, CRT: String(eFull.crt), ender: ee },
    dest: { doc, xNome: semAcento(cli.nome), indIEDest: indIE, IE: ie || undefined, email: cli.emailNfe || cli.email || undefined,
      ender: { xLgr: semAcento(end.endereco), nro: semAcento(end.numero) || "S/N", xCpl: semAcento(end.complemento) || undefined, xBairro: semAcento(end.bairro), cMun, xMun: semAcento(end.municipio), UF: uf, CEP: String(end.cep ?? ""), fone: cli.celular || cli.telefone || undefined } },
    itens, modFrete: "0", vol: pesoL || pesoB ? { pesoL, pesoB } : null,
    // pagamento intermediado (o marketplace recebe): com o CNPJ de quem intermediou, é pagamento integrado (tpIntegra 1)
    // regra do Tiny: pagamento que não fecha com o total da nota vai como "sem pagamento" (90); integrado só com código de autorização
    pag: pg.length && Math.abs(pg.reduce((a, x) => a + Number(x.valor ?? 0), 0) - vNF) > 0.005 ? [{ tPag: "90", vPag: 0 }]
      : pg.length ? pg.map((x) => Number(x.tipoPagamento) === 99
      // tPag 99 ("Outros") exige xPag (rejeição 441, 08/12) e NÃO aceita o grupo de cartão, nem integrado (rejeição 963, 15/12, pedido 2612161WJ960PG)
      ? { tPag: "99", xPag: "Outros", vPag: Number(x.valor) }
      : x.cnpjIntermediador && x.codigoAutorizacao
      ? { tPag: String(x.tipoPagamento).padStart(2, "0"), vPag: Number(x.valor), tpIntegra: "1", cnpjCred: String(x.cnpjIntermediador), cAut: x.codigoAutorizacao ? String(x.codigoAutorizacao) : undefined, cnpjReceb: eFull.cnpj }
      : { tPag: String(x.tipoPagamento).padStart(2, "0"), vPag: Number(x.valor), tpIntegra: "2" })
      // sem pagamento informado no pedido: como o Tiny faz por canal (Mercado Livre = "Outros"; os demais = carteira digital)
      : cfg.pag_sem_integrado === "90" ? [{ tPag: "90", vPag: 0 }] // SVL: o Tiny manda "sem pagamento" no pedido cópia
      : /mercado livre/i.test(String(p.ecommerce?.nome ?? "")) ? [{ tPag: "99", xPag: "Outros", vPag: vNF }] : [{ tPag: "18", vPag: vNF, tpIntegra: "2" }],
    entrega: entregaDif ? { doc: String(ent.cpfCnpj), xNome: semAcento(ent.nomeDestinatario) || undefined,
      ender: { xLgr: semAcento(ent.endereco), nro: semAcento(ent.numero) || "S/N", xCpl: semAcento(ent.complemento) || undefined, xBairro: semAcento(ent.bairro), cMun: cMunEnt, xMun: semAcento(ent.municipio), UF: String(ent.uf).toUpperCase(), CEP: String(ent.cep ?? "") } } : null,
    infCpl: cfg.inf_cpl_observacoes ? semAcento(String(p.observacoes ?? "")).trim().replace(/\r?\n/g, "<br />") || undefined
      : `Ref. ao pedido numero ${p.ecommerce?.numeroPedidoEcommerce ?? ""}<br />N Pedido: ${p.numeroPedido}`, respTec: null,
  };
  if (ent && String(ent.cpfCnpj).replace(/\D/g, "") !== doc) avisos.push("o CPF/CNPJ da entrega é diferente do cliente");
  return { dados, emitente: em, pedido: p, avisos };
}
const tag = (xml: string, t: string) => (new RegExp(`<${t}[^>]*>([^<]*)</${t}>`).exec(xml) ?? [])[1] ?? null;

// ---------- ensaio: refaz uma nota real do Tiny pelo nosso montador, na série e no ambiente de testes ----------
const ENSAIO_HASH = "d8339f08bd4ddd3b846cd03f4ddd7cb5fc5e1901d80249e080b9a3f6106d6d98";
const ENSAIO_ATE = Date.parse("2026-12-04T03:00:00Z");
async function ensaioOk(req: Request) {
  if (Date.now() > ENSAIO_ATE) return false;
  const k = req.headers.get("x-ensaio") ?? "";
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(k)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return h === ENSAIO_HASH;
}
const grupo = (no: any): any => { if (!no || typeof no !== "object") return {}; const k = Object.keys(no).find((x) => typeof no[x] === "object"); return k ? no[k] : {}; };
const N = (v: any) => (v === undefined || v === null || v === "" ? 0 : Number(v));

function dadosDeXml(inf: any, serie: number, numero: number): DadosNfe {
  const ide = inf.ide, e = inf.emit, d = inf.dest;
  const end = (x: any) => ({ xLgr: x.xLgr, nro: x.nro, xCpl: x.xCpl, xBairro: x.xBairro, cMun: x.cMun, xMun: x.xMun, UF: x.UF, CEP: x.CEP, fone: x.fone });
  const itens: ItemNfe[] = lista(inf.det).map((dt: any) => {
    const p = dt.prod, im = dt.imposto, ic = grupo(im.ICMS), pi = grupo(im.PIS), co = grupo(im.COFINS), uf = im.ICMSUFDest;
    const ip = im.IPI, it = ip ? grupo(ip) : null, ib = im.IBSCBS, gi = ib?.gIBSCBS;
    return {
      cProd: p.cProd, cEAN: p.cEAN, cEANTrib: p.cEANTrib, vTotTrib: im.vTotTrib ? N(im.vTotTrib) : undefined, xProd: p.xProd, NCM: p.NCM, CEST: p.CEST, CFOP: p.CFOP, uCom: p.uCom, qCom: N(p.qCom), vUnCom: N(p.vUnCom), vProd: N(p.vProd),
      vFrete: N(p.vFrete), vDesc: N(p.vDesc), vOutro: N(p.vOutro), orig: ic.orig, cstICMS: ic.CST ?? ic.CSOSN, vBC: N(ic.vBC), pICMS: N(ic.pICMS), vICMS: N(ic.vICMS), pRedBC: ic.pRedBC !== undefined ? N(ic.pRedBC) : undefined,
      difal: uf ? { vBC: N(uf.vBCUFDest), pFCP: N(uf.pFCPUFDest), pInterna: N(uf.pICMSUFDest), pInter: N(uf.pICMSInter), vFCP: N(uf.vFCPUFDest), vDifal: N(uf.vICMSUFDest) } : null,
      cstPIS: pi.CST, pPIS: N(pi.pPIS), vPIS: N(pi.vPIS), cstCOFINS: co.CST, pCOFINS: N(co.pCOFINS), vCOFINS: N(co.vCOFINS), vBCPisCofins: N(pi.vBC), infAdProd: dt.infAdProd, xPed: p.xPed, cBenef: p.cBenef,
      ref: dt.DFeReferenciado?.chaveAcesso ? { chave: dt.DFeReferenciado.chaveAcesso, nItem: dt.DFeReferenciado.nItem ? Number(dt.DFeReferenciado.nItem) : undefined } : null,
      ipi: ip && it?.CST ? { cEnq: ip.cEnq, CST: it.CST, vBC: N(it.vBC), pIPI: N(it.pIPI), vIPI: N(it.vIPI) } : null,
      ibscbs: gi ? { CST: ib.CST, cClassTrib: ib.cClassTrib, vBC: N(gi.vBC), pIBSUF: N(gi.gIBSUF?.pIBSUF), vIBSUF: N(gi.gIBSUF?.vIBSUF), pIBSMun: N(gi.gIBSMun?.pIBSMun), vIBSMun: N(gi.gIBSMun?.vIBSMun), vIBS: N(gi.vIBS), pCBS: N(gi.gCBS?.pCBS), vCBS: N(gi.gCBS?.vCBS) } : null,
    };
  });
  const tr = inf.transp ?? {}, vol = lista(tr.vol)[0];
  return {
    ambiente: 2, cUF: ide.cUF, cNF: String(Math.floor(Math.random() * 99999999)).padStart(8, "0"), natOp: ide.natOp, serie, numero, dhEmi: dhBrasilia(),
    tpNF: Number(ide.tpNF) as 0 | 1, idDest: Number(ide.idDest) as 1 | 2, cMunFG: ide.cMunFG, finNFe: Number(ide.finNFe) as 1 | 4, indFinal: Number(ide.indFinal) as 0 | 1,
    indPres: ide.indPres, indIntermed: ide.indIntermed ?? null, verProc: "OttzGestao 1.0", refNFe: lista(ide.NFref).map((r: any) => r.refNFe).filter(Boolean),
    dhSaiEnt: ide.dhSaiEnt ? dhBrasilia() : null, autXML: lista(inf.autXML).map((a: any) => a.CNPJ ?? a.CPF).filter(Boolean), xPed: inf.compra?.xPed ?? null,
    emit: { CNPJ: e.CNPJ, xNome: e.xNome, xFant: e.xFant, IE: e.IE, CRT: e.CRT, ender: end(e.enderEmit) },
    dest: { doc: d.CNPJ ?? d.CPF, xNome: d.xNome, indIEDest: d.indIEDest, IE: d.IE, email: d.email, ender: end(d.enderDest) },
    itens, modFrete: tr.modFrete, transporta: tr.transporta ? { CNPJ: tr.transporta.CNPJ, xNome: tr.transporta.xNome } : null,
    vol: vol ? { qVol: vol.qVol ? N(vol.qVol) : undefined, esp: vol.esp, pesoL: N(vol.pesoL), pesoB: N(vol.pesoB) } : null,
    pag: lista(inf.pag?.detPag).map((x: any) => ({ tPag: x.tPag, xPag: x.xPag, vPag: N(x.vPag), tpIntegra: x.card?.tpIntegra })),
    intermed: inf.infIntermed ? { CNPJ: inf.infIntermed.CNPJ, idCadIntTran: inf.infIntermed.idCadIntTran } : null,
    infCpl: inf.infAdic?.infCpl, respTec: null, // o responsável técnico das notas do Tiny é o Tiny: nas nossas não vai
  };
}
/** folhas do XML como "caminho = valor", para comparar o original com o refeito */
function folhas(no: any, pre = "", out: Record<string, string[]> = {}) {
  for (const k of Object.keys(no ?? {})) {
    if (k === "@Id") continue;
    for (const v of lista(no[k])) { const c = pre ? pre + "/" + k : k; if (v && typeof v === "object") folhas(v, c, out); else (out[c] ??= []).push(String(v)); }
  }
  return out;
}
type Emitente = { id: number; apelido: string; cnpj: string; uf: string; serie: number; ambiente: number; ativo: boolean };
const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
/** Acha a empresa que emite: pelo apelido, pelo CNPJ ou pela loja (lojas.cnpj). Sem cadastro = erro, nunca um padrão. */
async function emitenteDe(q: { apelido?: string | null; cnpj?: string | null; shop_id?: string | null }): Promise<Emitente> {
  const db = admin(); let cnpj = (q.cnpj ?? "").replace(/\D/g, "");
  if (!q.apelido && !cnpj && q.shop_id) {
    const { data: l } = await db.from("lojas").select("cnpj").eq("shop_id", q.shop_id).maybeSingle();
    cnpj = String(l?.cnpj ?? "").replace(/\D/g, "");
    if (!cnpj) throw new Error(`a loja ${q.shop_id} não tem CNPJ cadastrado`);
  }
  let c = db.from("nfe_emitente").select("id, apelido, cnpj, uf, serie, ambiente, ativo");
  c = q.apelido ? c.eq("apelido", q.apelido) : c.eq("cnpj", cnpj);
  const { data: e, error } = await c.maybeSingle();
  if (error) throw new Error("não consegui ler o emitente: " + error.message);
  if (!e) throw new Error(`não há emitente cadastrado para ${q.apelido ?? cnpj}`);
  if (!e.ativo) throw new Error(`o emitente ${e.apelido} está desligado`);
  if (e.uf !== "SP") throw new Error(`o emitente ${e.apelido} é de ${e.uf}: só a SEFAZ de SP está ligada`);
  return e as Emitente;
}
function assinadorDe(e: Emitente) {
  const c = abrirCert(e.apelido, e.cnpj);
  const sha1 = (t: string) => { const md = forge.md.sha1.create(); md.update(t, "utf8"); return md; };
  return {
    sha1b64: (t: string) => forge.util.encode64(sha1(t).digest().getBytes()),
    rsaSha1b64: (t: string) => forge.util.encode64(c.key.sign(sha1(t))),
    certB64: forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(c.titular)).getBytes()),
  };
}
async function xmlDoBucket(path: string) {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await db.storage.from("fiscal-xml").download(path);
  if (error || !data) throw new Error("não consegui ler o XML guardado: " + (error?.message ?? ""));
  return await new Response(data.stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

// ---------- emissão real (ambiente 1) a partir do pedido do Tiny — usada pelo módulo "emitir" e pela rotina automática ----------
// Uma nota por pedido (nfe_emissao único por emitente+ambiente+operação+pedido); resposta vazia = "incerto", nunca reenvia sozinho.
async function emitirPedido(conta: string, id: string, apelido: string, o: { confirmar: boolean; criadoPor: string; canal?: string; notaTinyDevolvida?: number }): Promise<{ status: number; body: Record<string, unknown> }> {
  const db = admin();
  const em = await emitenteDe({ apelido });
  const { data: eFull } = await db.from("nfe_emitente").select("*").eq("id", em.id).single();
  const previa = await dadosDePedido(conta, id, 1, { emitente: apelido, ambiente: 1, notaTinyDevolvida: o.notaTinyDevolvida });
  const ref = String(previa.dados.xPed ?? "") || `tiny:${conta}:${id}`;
  const { data: ja } = await db.from("nfe_emissao").select("*").eq("emitente_id", em.id).eq("ambiente", 1).eq("operacao", "venda").eq("pedido_ref", ref).maybeSingle();
  if (ja && ["autorizada", "enviando", "incerto"].includes(ja.estado))
    return { status: 409, body: { ok: false, erro: `este pedido já tem nota neste emissor (${ja.estado})`, nota: { numero: ja.numero, serie: ja.serie, chave: ja.chave, estado: ja.estado, protocolo: ja.protocolo } } };
  const serie = Number(eFull.config?.serie_producao ?? em.serie);
  let numero = ja?.numero as number | undefined;
  if (!numero) {
    const { data: ult } = await db.from("nfe_emissao").select("numero").eq("emitente_id", em.id).eq("ambiente", 1).eq("serie", serie).order("numero", { ascending: false }).limit(1).maybeSingle();
    numero = ult?.numero ? Number(ult.numero) + 1 : Number(eFull.config?.proximo_numero_producao ?? 1);
  }
  previa.dados.numero = numero; previa.dados.serie = serie;
  aplicarContingencia(previa.dados, eFull.config);
  const r = await nfeAssinada(previa.dados, assinadorDe(em));
  const resumo = { emitente: apelido, pedido: ref, serie, numero, chave: r.chave, v_nf: r.totais.vNF, destino_uf: previa.dados.dest.ender.UF,
    itens: previa.dados.itens.map((i) => ({ sku: i.cProd, qtd: i.qCom, valor: i.vProd, cfop: i.CFOP, cst: i.cstICMS, ncm: i.NCM })), pagamento: previa.dados.pag, avisos: previa.avisos };
  if (!o.confirmar) return { status: 200, body: { ok: true, previa: true, ...resumo } };
  const agora = () => new Date().toISOString();
  const d = previa.dados.dest;
  // o que a aba de notas mostra sem abrir o XML
  const dadosLinha = { ...(ja?.dados ?? {}), tiny_pedido_id: id, conta, numero_tiny: previa.pedido?.numeroPedido ?? null, loja: previa.pedido?.ecommerce?.nome ?? null,
    cliente: d.xNome, doc_tipo: String(d.doc).length === 14 ? "cnpj" : "cpf", uf: d.ender.UF, cidade: d.ender.xMun, natureza: previa.dados.natOp,
    itens: previa.dados.itens.map((i) => ({ sku: i.cProd, nome: i.xProd, qtd: i.qCom, valor: i.vProd, cfop: i.CFOP })) };
  const linha = { emitente_id: em.id, operacao: "venda", canal: o.canal ?? conta, pedido_ref: ref, ambiente: 1, serie, numero, chave: r.chave, estado: "enviando", v_nf: r.totais.vNF,
    dados: dadosLinha, tentativas: (ja?.tentativas ?? 0) + 1, criado_por: o.criadoPor, atualizado_em: agora() };
  const gravou = ja ? await db.from("nfe_emissao").update(linha).eq("id", ja.id).select("id").single() : await db.from("nfe_emissao").insert(linha).select("id").single();
  if (gravou.error) return { status: 500, body: { ok: false, erro: "não gravei o registro antes do envio, nada foi enviado: " + gravou.error.message } };
  const rowId = gravou.data.id;
  const aamm = agora().slice(0, 7);
  await db.storage.from("fiscal-xml").upload(`emitidas/${aamm}/${r.chave}-assinada.xml`, new Blob([r.xml], { type: "application/xml" }), { upsert: true });
  let e;
  try { e = await soapBanco(em, sefazDaChave(r.chave, "1").autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", lote(r.xml, String(Date.now()).slice(-12))); }
  catch (err) {
    await db.from("nfe_emissao").update({ estado: "incerto", x_motivo: String((err as Error).message ?? err).slice(0, 300), atualizado_em: agora() }).eq("id", rowId);
    return { status: 502, body: { ok: false, incerto: true, erro: "o envio não teve resposta: consulte a chave antes de qualquer reenvio", ...resumo } };
  }
  const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
  const cStat = tag(prot, "cStat") ?? tag(e.texto, "cStat"); const xMotivo = tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"); const nProt = tag(prot, "nProt");
  if (cStat === "100" || cStat === "150") {
    const nc = protocoloNaoConfere(prot, r.chave, r.xml, "1");
    if (nc) {
      await db.from("nfe_emissao").update({ estado: "incerto", x_motivo: `resposta não aceita: ${nc}`, atualizado_em: agora() }).eq("id", rowId);
      return { status: 502, body: { ok: false, incerto: true, erro: `a resposta de autorização não foi aceita (${nc}): a rotina consulta a chave`, ...resumo } };
    }
    const path = await guardarProc(r.xml, prot, aamm, r.chave);
    await db.from("nfe_emissao").update({ estado: "autorizada", c_stat: cStat, x_motivo: xMotivo, protocolo: nProt, xml_path: path, autorizada_em: agora(), atualizado_em: agora() }).eq("id", rowId);
    return { status: 200, body: { ok: true, autorizada: true, cStat, xMotivo, protocolo: nProt, xml_path: path, ...resumo } };
  }
  // rejeição: o número não foi usado; a linha fica "rejeitada" e o próximo envio do pedido reaproveita o número
  await db.from("nfe_emissao").update({ estado: cStat ? "rejeitada" : "incerto", c_stat: cStat, x_motivo: xMotivo ?? e.texto.slice(0, 300), atualizado_em: agora() }).eq("id", rowId);
  return { status: 200, body: { ok: false, cStat, xMotivo, http: e.http, ...resumo } };
}
// ---------- DEVOLUÇÃO (nota de entrada) de uma venda cuja nota é do SISTEMA — 02/dez/2026, pedido do dono ----------
// Espelha a nota de venda guardada (mesmos itens, valores e cliente), com as regras da devolução do emitente
// (nfe_regra_operacao) e a referência à venda POR ITEM (DFeReferenciado), igual à devolução que o Tiny emite.
// Só Simples Nacional por enquanto (SVL). Uma devolução por pedido (único emitente+ambiente+operação+pedido).
const LOJA_DO_CANAL: Record<string, number> = { shopee_bumi: 759046323 };
const MOTIVOS_DEV = ["cancelado", "falha_entrega", "extravio", "reembolso_produto", "reembolso_dinheiro", "emitente_errado"];
type RespDev = { status: number; body: Record<string, unknown> };
type Recorte = { sku: string; qtd: number }[];
async function dadosDevolucao(venda: any, eFull: any, op: any, o: { ambiente: 1 | 2; serie: number; numero: number; recorte?: Recorte | null }): Promise<DadosNfe> {
  let xmlVenda: string;
  if (String(venda.xml_path).endsWith(".gz")) xmlVenda = await xmlDoBucket(venda.xml_path);
  else {
    const { data: arq, error } = await admin().storage.from("fiscal-xml").download(venda.xml_path);
    if (error || !arq) throw new Error("não li o XML da nota de venda: " + (error?.message ?? ""));
    xmlVenda = await arq.text();
  }
  const x = lerXml(xmlVenda);
  const simples = Number(eFull.crt) === 1;
  const v = dadosDeXml((x.nfeProc?.NFe ?? x.NFe).infNFe, o.serie, o.numero);
  const cfg = eFull.config ?? {};
  const mesmaUF = v.dest.ender.UF === eFull.uf;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  // reembolso PARCIAL: só os SKUs e quantidades reembolsados, cada um apontando para o item de origem na nota de venda.
  // SKU que não está na nota (ou quantidade maior que a da nota) = para tudo: nunca chuta item.
  let base = v.itens.map((i, k) => ({ i, nItem: k + 1 }));
  if (o.recorte?.length) {
    const nm = (x: unknown) => String(x ?? "").trim().toUpperCase();
    const pedir = new Map<string, number>();
    for (const d of o.recorte) pedir.set(nm(d.sku), (pedir.get(nm(d.sku)) ?? 0) + (Number(d.qtd) || 0));
    const out: typeof base = []; const falta: string[] = [];
    for (const [sku, q] of pedir) {
      let resta = q;
      for (const b of base.filter((x) => nm(x.i.cProd) === sku)) {
        if (resta <= 0) break;
        const usa = Math.min(resta, b.i.qCom); if (usa <= 0) continue;
        const fr = usa / b.i.qCom;
        const p = (n: number | undefined) => r2((n ?? 0) * fr);
        out.push({ nItem: b.nItem, i: { ...b.i, qCom: usa, vProd: r2(usa * b.i.vUnCom), vDesc: p(b.i.vDesc), vFrete: p(b.i.vFrete), vOutro: p(b.i.vOutro),
          vBC: p(b.i.vBC), vICMS: p(b.i.vICMS), vPIS: p(b.i.vPIS), vCOFINS: p(b.i.vCOFINS), vBCPisCofins: p(b.i.vBCPisCofins),
          difal: b.i.difal ? { ...b.i.difal, vBC: p(b.i.difal.vBC), vFCP: p(b.i.difal.vFCP), vDifal: p(b.i.difal.vDifal) } : null,
          ibscbs: b.i.ibscbs ? { ...b.i.ibscbs, vBC: p(b.i.ibscbs.vBC), vIBSUF: p(b.i.ibscbs.vIBSUF), vIBSMun: p(b.i.ibscbs.vIBSMun), vIBS: p(b.i.ibscbs.vIBS), vCBS: p(b.i.ibscbs.vCBS) } : null } });
        resta -= usa;
      }
      if (resta > 0) falta.push(`${sku} (reembolsado ${q}, na nota ${q - resta})`);
    }
    if (falta.length || !out.length) throw new Error("REVISAR_ITENS: o reembolso cita item que não bate com a nota de venda: " + (falta.join(", ") || "nenhum item"));
    base = out.sort((a, b) => a.nItem - b.nItem);
  }
  const itens: ItemNfe[] = base.map(({ i, nItem }) => ({
    cProd: i.cProd, cEAN: i.cEAN, cEANTrib: i.cEANTrib, xProd: i.xProd, NCM: i.NCM, CEST: i.CEST, CFOP: mesmaUF ? op.cfop_interno : op.cfop_interestadual,
    uCom: i.uCom, qCom: i.qCom, vUnCom: i.vUnCom, vProd: i.vProd, vFrete: i.vFrete, vDesc: i.vDesc, vOutro: i.vOutro, orig: i.orig, cstICMS: i.cstICMS,
    ...(simples
      ? { cstPIS: op.cst_pis, pPIS: 0, vPIS: 0, cstCOFINS: op.cst_cofins, pCOFINS: 0, vCOFINS: 0, vBCPisCofins: r2(i.vProd - (i.vDesc ?? 0) + (i.vFrete ?? 0) + (i.vOutro ?? 0)),
          ipi: cfg.ipi ? { cEnq: String(cfg.ipi.cenq ?? "999"), CST: "49", vBC: 0, pIPI: 0, vIPI: 0 } : null, // entrada: IPI 49 (outras entradas), como o Tiny
          difal: null, ibscbs: null }
      // Lucro Real: ICMS, diferencial, fundo de pobreza, IBS/CBS e a base/alíquota/valor de PIS e COFINS iguais aos da venda;
      // muda só o CST de PIS/COFINS (50, com crédito) e a base do IPI (0). Benefício fiscal (cBenef) acompanha o ICMS.
      : { vBC: i.vBC, pICMS: i.pICMS, vICMS: i.vICMS, cBenef: i.cBenef,
          cstPIS: op.cst_pis, pPIS: i.pPIS, vPIS: i.vPIS, cstCOFINS: op.cst_cofins, pCOFINS: i.pCOFINS, vCOFINS: i.vCOFINS, vBCPisCofins: i.vBCPisCofins,
          ipi: i.ipi ? { cEnq: i.ipi.cEnq, CST: i.ipi.CST, vBC: 0, pIPI: 0, vIPI: 0 } : null, difal: i.difal ?? null, ibscbs: i.ibscbs ?? null }),
    ref: { chave: venda.chave, nItem },
  }));
  return {
    ...v, ambiente: o.ambiente, natOp: op.natureza, serie: o.serie, numero: o.numero, tpNF: 0, idDest: mesmaUF ? 1 : 2, finNFe: 4, indFinal: 1,
    indPres: String(cfg.ind_pres ?? "2"), indIntermed: "0", intermed: null, refNFe: [] /* a referência vai POR ITEM (DFeReferenciado); as duas juntas = rejeição 1010 da SEFAZ */, dhSaiEnt: null, autXML: (cfg.aut_xml ?? []) as string[], xPed: null,
    itens, modFrete: "9", transporta: null, vol: null, pag: [{ tPag: "90", vPag: 0 }], entrega: null,
    infCpl: `Devolucao ${o.recorte?.length ? "parcial " : ""}da NF ${venda.numero}/${venda.serie} - pedido ${venda.pedido_ref}`, respTec: null,
  };
}
/** confere AO VIVO se a devolução cabe: pedido cancelado na Shopee, ou reembolso aceito que cobre o pedido inteiro */
async function guardaDevolucao(venda: any, motivo: string): Promise<{ ok: boolean; codigo?: string; erro?: string; guard?: string; recorte?: Recorte }> {
  // nota emitida pela empresa errada (18/dez/2026: Tiny da Ottz faturou pela ACZ pedidos do TikTok da Bumi): a conferência
  // (pedido no XML, pedido ativo no TikTok) é feita antes, em tiktokBumiCorrigir; aqui só deixa passar.
  if (motivo === "emitente_errado") return venda.dados?.conferido_emitente_errado ? { ok: true, guard: String(venda.dados.conferido_emitente_errado) } : { ok: false, codigo: "erro", erro: "emitente errado sem conferência" };
  const shop = LOJA_DO_CANAL[String(venda.canal)];
  if (!shop) return { ok: false, codigo: "canal_nao_suportado", erro: `a devolução pelo sistema ainda não confere o canal ${venda.canal}` };
  const db = admin();
  if (motivo.startsWith("reembolso")) {
    const { data: ret } = await db.from("shopee_devolucoes").select("return_sn, itens, refund_amount").eq("order_sn", venda.pedido_ref).eq("shop_id", shop).eq("status", "ACCEPTED").order("create_time", { ascending: false }).limit(1);
    const r = (ret ?? [])[0] as any;
    if (!r) return { ok: false, codigo: "nao_cancelado", erro: "o pedido não tem reembolso aceito na Shopee" };
    const norm = (v: unknown) => String(v ?? "").trim().toUpperCase();
    const devolver = ((r.itens ?? []) as any[]).map((i) => ({ sku: norm(i.sku), cru: String(i.sku ?? "").trim(), qtd: Number(i.qtd ?? 1) || 1 })).filter((i) => i.sku);
    const { data: pi } = await db.from("pedido_itens").select("sku_pai, sku_filho, quantidade").eq("pedido_id", venda.pedido_ref);
    const itensPed = ((pi ?? []) as any[]).map((p) => ({ pai: norm(p.sku_pai), filho: norm(p.sku_filho), filhoCru: String(p.sku_filho ?? "").trim(), paiCru: String(p.sku_pai ?? "").trim(), qtd: Number(p.quantidade) || 1 }));
    const { data: ped } = await db.from("pedidos").select("subtotal_produtos").eq("id", venda.pedido_ref).maybeSingle();
    const cobreItens = itensPed.length > 0 && itensPed.every((ip) => { const d = devolver.find((y) => y.sku === ip.pai || y.sku === ip.filho); return !!d && d.qtd >= ip.qtd; });
    const subtotal = Number(ped?.subtotal_produtos ?? 0); const cobreValor = subtotal > 0 && Number(r.refund_amount ?? 0) >= subtotal - 0.01;
    if (cobreItens || cobreValor || devolver.length === 0) return { ok: true, guard: `reembolso_aceito(${r.return_sn}, ${cobreItens ? "itens" : cobreValor ? "valor" : "sem_itens_na_devolucao"})` };
    // PARCIAL: o SKU da devolução é o do anúncio; a nota traz o SKU vendido com o kit aberto nos componentes
    const recorte: Recorte = [];
    for (const d of devolver) {
      const ip = itensPed.find((y) => y.pai === d.sku || y.filho === d.sku);
      const skuVendido = ip?.filhoCru || ip?.paiCru || d.cru;
      const { data: kit } = await db.from("produto_kits").select("sku_componente, quantidade").eq("sku_kit", skuVendido);
      if ((kit ?? []).length) for (const k of kit as any[]) recorte.push({ sku: String(k.sku_componente), qtd: d.qtd * (Number(k.quantidade) || 1) });
      else recorte.push({ sku: skuVendido, qtd: d.qtd });
    }
    return { ok: true, guard: `reembolso_aceito(${r.return_sn}, parcial)`, recorte };
  }
  const c = await shopeeCtx(shop);
  const det = await shopeeGet(c, "/api/v2/order/get_order_detail", { order_sn_list: venda.pedido_ref, response_optional_fields: "order_status" });
  const st = det?.response?.order_list?.[0]?.order_status;
  if (!st) return { ok: false, codigo: "erro", erro: "a Shopee não devolveu o pedido: " + String(det?.message ?? det?.error ?? "").slice(0, 120) };
  if (st !== "CANCELLED") return { ok: false, codigo: "nao_cancelado", erro: `o pedido está ${st} na Shopee, não cancelado: não gero devolução de pedido ativo` };
  return { ok: true, guard: "cancelado_na_shopee" };
}
/** Venda da SVL faturada pelo TINY (antes do emissor do sistema): acha a nota no espelho fiscal (fiscal_nfe, XML no bucket).
 *  O Tiny da SVL foi desativado em 03/dez/2026: a devolução dessas vendas passa a sair pelo emissor do sistema, espelhando
 *  essa nota. Ordem: chave já conhecida (devolucao_auto.chave_venda) → candidatas pelo valor, UF e data, confirmadas pelo
 *  número do pedido DENTRO do XML (o Tiny põe o pedido da Shopee na nota). Nunca chuta: sem o pedido no XML, não é a nota. */
const SVL_ESPELHO_DESDE = "2026-09-05"; // o espelho fiscal da SVL tem todos os dias listados a partir de 03/09
async function vendaTinyDoPedido(pedido: string): Promise<{ venda?: any; codigo?: string; erro?: string }> {
  const db = admin();
  if (!pedido) return { codigo: "sem_nota_do_sistema", erro: "informe o pedido" };
  const { data: eSvl } = await db.from("nfe_emitente").select("id, cnpj").eq("apelido", "svl").single();
  const { data: ped } = await db.from("pedidos").select("shop_id").eq("id", pedido).maybeSingle();
  const canal = Number(ped?.shop_id) === 759046323 ? "shopee_bumi" : "tiny_svl";
  const cols = "chave, numero, serie, emit_doc, xml_path, cancelada, dia, v_nf";
  const montar = (f: any) => ({ id: null, emitente_id: eSvl!.id, chave: f.chave, numero: Number(f.numero), serie: Number(f.serie), pedido_ref: pedido, canal, xml_path: f.xml_path,
    dados: { origem_venda: "tiny_svl" } });
  const conferir = (f: any) => f.cancelada ? { codigo: "venda_cancelada", erro: `a nota de venda ${f.numero}/${f.serie} foi cancelada: não há o que devolver` }
    : !f.xml_path ? { codigo: "sem_nota_do_sistema", erro: `a nota de venda ${f.numero}/${f.serie} está no espelho, mas o XML ainda não foi importado` } : { venda: montar(f) };
  const { data: da } = await db.from("devolucao_auto").select("chave_venda").eq("conta", "svl").eq("order_sn", pedido).maybeSingle();
  if (da?.chave_venda) {
    const { data: f } = await db.from("fiscal_nfe").select(cols).eq("chave", da.chave_venda).maybeSingle();
    if (f && f.emit_doc === eSvl!.cnpj) return conferir(f);
    if (!f) return { codigo: "sem_nota_do_sistema", erro: `a nota de venda (chave ${da.chave_venda}) não está no espelho fiscal: venda anterior a ${SVL_ESPELHO_DESDE.split("-").reverse().join("/")}` };
  }
  const { data: pts } = await db.from("pedidos_tiny").select("valor_total, data_pedido, cliente_uf").eq("numero_ecommerce", pedido).order("data_pedido", { ascending: false }).limit(1);
  const pt = (pts ?? [])[0] as any;
  if (!pt) return { codigo: "sem_nota_do_sistema", erro: "o pedido não está no espelho do Tiny" };
  const d0 = String(pt.data_pedido).slice(0, 10);
  const d1 = new Date(Date.parse(d0 + "T12:00:00Z") + 6 * 86400000).toISOString().slice(0, 10);
  const v = Number(pt.valor_total ?? 0);
  let q = db.from("fiscal_nfe").select(cols).eq("conta", "svl").eq("emit_doc", eSvl!.cnpj).eq("tp_nf", 1).eq("fin_nfe", 1)
    .gte("v_nf", v - 0.05).lte("v_nf", v + 0.05).gte("dia", d0).lte("dia", d1).not("xml_path", "is", null).order("dia").limit(200);
  if (pt.cliente_uf) q = q.eq("dest_uf", pt.cliente_uf);
  const { data: cands, error } = await q;
  if (error) return { codigo: "erro", erro: "não li o espelho fiscal: " + error.message };
  const lista = (cands ?? []) as any[];
  for (let i = 0; i < lista.length; i += 12) {
    const lote = lista.slice(i, i + 12);
    const achou = await Promise.all(lote.map(async (f) => { try { return (await xmlDoBucket(f.xml_path)).includes(pedido) ? f : null; } catch { return null; } }));
    const f = achou.find(Boolean);
    if (f) return conferir(f);
  }
  if (d0 >= SVL_ESPELHO_DESDE) {
    // só conclui "sem nota" se todos os dias da busca (até hoje) foram listados DEPOIS de terminarem (fim do dia em Brasília)
    const hoje = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
    const ate = d1 < hoje ? d1 : hoje;
    const { data: dias } = await db.from("fiscal_nfe_dia").select("dia, listado_em").eq("conta", "svl").eq("tipo", "S").gte("dia", d0).lte("dia", ate);
    const nDias = Math.round((Date.parse(ate + "T00:00:00Z") - Date.parse(d0 + "T00:00:00Z")) / 86400000) + 1;
    const fechados = ((dias ?? []) as any[]).filter((x) => x.listado_em && Date.parse(x.listado_em) >= Date.parse(String(x.dia).slice(0, 10) + "T03:00:00Z") + 86400000).length;
    if (fechados < nDias) return { codigo: "aguardar_espelho", erro: `o espelho fiscal da SVL ainda não terminou de listar as notas de ${d0} a ${ate}: confere de novo depois da importação da noite` };
    return { codigo: "sem_nf_venda", erro: `a SVL não emitiu nota de venda para este pedido (nenhuma nota de ${d0} a ${d1} cita o pedido): não há o que devolver` };
  }
  return { codigo: "sem_nota_do_sistema", erro: `venda de ${d0}, anterior ao espelho fiscal da SVL: a nota de venda não está guardada` };
}
async function emitirDevolucao(o: { pedido?: string; chaveVenda?: string; vendaPronta?: any; motivo: string; confirmar: boolean; criadoPor: string; teste?: { numero: number; enviar: boolean; recorte?: Recorte | null } | null }): Promise<RespDev> {
  const db = admin();
  if (!MOTIVOS_DEV.includes(o.motivo)) return { status: 400, body: { ok: false, codigo: "erro", erro: "motivo inválido" } };
  let qv = db.from("nfe_emissao").select("*").eq("ambiente", 1).eq("operacao", "venda");
  qv = o.chaveVenda ? qv.eq("chave", o.chaveVenda) : qv.eq("pedido_ref", String(o.pedido ?? ""));
  const { data: vendas, error: eV } = await qv.limit(2);
  if (eV) return { status: 500, body: { ok: false, codigo: "erro", erro: "não li a nota de venda: " + eV.message } };
  let venda = (o.vendaPronta ?? (vendas ?? []).find((n: any) => n.estado === "autorizada")) as any;
  if (!venda && o.teste && o.chaveVenda) {
    // ENSAIO: devolução de uma nota de venda do TINY guardada no espelho (para comparar com a devolução que o Tiny emitiu)
    const { data: fn } = await db.from("fiscal_nfe").select("chave, numero, serie, emit_doc, xml_path").eq("chave", o.chaveVenda).maybeSingle();
    if (fn?.xml_path) {
      const { data: eT } = await db.from("nfe_emitente").select("id").eq("cnpj", fn.emit_doc).maybeSingle();
      if (eT) venda = { id: null, emitente_id: eT.id, chave: fn.chave, numero: Number(fn.numero), serie: Number(fn.serie), pedido_ref: "ensaio", canal: "ensaio", xml_path: fn.xml_path, dados: {} };
    }
  }
  if (!venda && !o.teste && o.pedido) {
    const vt = await vendaTinyDoPedido(String(o.pedido));
    if (!vt.venda) return { status: 404, body: { ok: false, codigo: vt.codigo, erro: vt.erro } };
    venda = vt.venda;
  }
  if (!venda || !venda.xml_path) return { status: 404, body: { ok: false, codigo: "sem_nota_do_sistema", erro: "não há nota de venda autorizada pelo sistema para este pedido" } };
  const { data: eFull } = await db.from("nfe_emitente").select("*").eq("id", venda.emitente_id).single();
  const em = await emitenteDe({ apelido: eFull.apelido });
  const { data: op } = await db.from("nfe_regra_operacao").select("*").eq("emitente_id", em.id).eq("operacao", "devolucao").maybeSingle();
  if (!op) return { status: 400, body: { ok: false, codigo: "erro", erro: "a empresa não tem a regra da devolução cadastrada" } };
  const resumoDe = (d: DadosNfe, chave: string, vNF: number) => ({ emitente: eFull.apelido, pedido: venda.pedido_ref, motivo: o.motivo, venda: { numero: venda.numero, serie: venda.serie, chave: venda.chave },
    serie: d.serie, numero: d.numero, chave, v_nf: vNF, natureza: d.natOp, destino_uf: d.dest.ender.UF, itens: d.itens.map((i) => ({ sku: i.cProd, qtd: i.qCom, valor: i.vProd, cfop: i.CFOP })) });

  // ensaio no ambiente de testes da SEFAZ: não grava nada e não usa número de produção
  if (o.teste) {
    const d = await dadosDevolucao(venda, eFull, op, { ambiente: 2, serie: em.serie, numero: o.teste.numero, recorte: o.teste.recorte });
    aplicarContingencia(d, eFull.config);
    const r = await nfeAssinada(d, assinadorDe(em));
    const fl = folhas(lerXml(r.xml).NFe.infNFe);
    for (const k of Object.keys(fl)) if (/^(dest|entrega)\//.test(k) && !/(UF|indIEDest|cMun|xMun)$/.test(k)) fl[k] = fl[k].map((x) => "***" + x.length);
    const base = { ok: true, teste: true, ...resumoDe(d, r.chave, r.totais.vNF), folhas: fl };
    if (!o.teste.enviar) return { status: 200, body: base };
    const e = await soapBanco(em, sefazDaChave(r.chave, "2").autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", lote(r.xml, String(Date.now()).slice(-12)));
    const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
    return { status: 200, body: { ...base, folhas: undefined, http: e.http, cStat: tag(prot, "cStat") ?? tag(e.texto, "cStat"), xMotivo: tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"), nProt: tag(prot, "nProt") } };
  }

  // produção
  const { data: ja } = await db.from("nfe_emissao").select("*").eq("emitente_id", em.id).eq("ambiente", 1).eq("operacao", "devolucao").eq("pedido_ref", venda.pedido_ref).maybeSingle();
  if (ja && ["autorizada", "enviando", "incerto"].includes(ja.estado))
    return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `este pedido já tem devolução pelo sistema (${ja.estado})`, nota: { numero: ja.numero, serie: ja.serie, chave: ja.chave, estado: ja.estado } } };
  // a mesma nota de venda já devolvida (por outro pedido_ref ou pelo Tiny)
  const { data: jaChave } = await db.from("nfe_emissao").select("numero, serie, chave, estado").eq("ambiente", 1).eq("operacao", "devolucao").eq("ref_chave", venda.chave)
    .in("estado", ["autorizada", "enviando", "incerto"]).limit(1);
  if ((jaChave ?? []).length) { const n = (jaChave as any[])[0]; return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `esta nota de venda já tem devolução pelo sistema (${n.numero}/${n.serie}, ${n.estado})`, nota: n } }; }
  {
    const { data: noEspAll } = await db.from("fiscal_nfe").select("numero, serie").eq("fin_nfe", 4).eq("ref_nfe", venda.chave).or("cancelada.is.null,cancelada.eq.false").limit(1);
    if ((noEspAll ?? []).length) return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `já existe devolução desta nota (nº ${(noEspAll as any[])[0].numero}/${(noEspAll as any[])[0].serie}, espelho fiscal)` } };
  }
  if (eFull.apelido === "svl") {
    // só conta devolução VIVA no Tiny (4 aguardando recibo, 6 autorizada, 7 emitida, 8 registrada, 9 aguardando protocolo):
    // rascunho pendente (1), rejeitada (5), cancelada (3) ou denegada (10) não devolve nada — e o Tiny da SVL foi desativado
    const { data: noTiny } = await db.from("devolucoes_svl_base").select("id_nota, numero, situacao").eq("chave_referenciada", venda.chave).in("situacao", ["4", "6", "7", "8", "9"]).limit(1);
    if ((noTiny ?? []).length) return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `já existe devolução desta nota no Tiny (nº ${(noTiny as any[])[0].numero})`, no_tiny: true } };
    const { data: noEsp } = await db.from("fiscal_nfe").select("numero, serie").eq("fin_nfe", 4).eq("ref_nfe", venda.chave).or("cancelada.is.null,cancelada.eq.false").limit(1);
    if ((noEsp ?? []).length) return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `já existe devolução desta nota (nº ${(noEsp as any[])[0].numero}/${(noEsp as any[])[0].serie}, espelho fiscal)`, no_tiny: true } };
  }
  const gd = await guardaDevolucao(venda, o.motivo);
  if (!gd.ok) return { status: 409, body: { ok: false, codigo: gd.codigo, erro: gd.erro } };
  const serie = Number(eFull.config?.serie_devolucao ?? eFull.config?.serie_producao ?? em.serie);
  const proximo = async () => {
    if (ja?.numero && Number(ja.serie) === serie) return Number(ja.numero); // rejeitada: o número não foi usado
    const { data: ult } = await db.from("nfe_emissao").select("numero").eq("emitente_id", em.id).eq("ambiente", 1).eq("serie", serie).order("numero", { ascending: false }).limit(1).maybeSingle();
    return ult?.numero ? Number(ult.numero) + 1 : Number(eFull.config?.proximo_numero_devolucao ?? 1);
  };
  if (!o.confirmar) {
    const d = await dadosDevolucao(venda, eFull, op, { ambiente: 1, serie, numero: await proximo(), recorte: gd.recorte });
    aplicarContingencia(d, eFull.config);
    const r = await nfeAssinada(d, assinadorDe(em));
    return { status: 200, body: { ok: true, previa: true, guard: gd.guard, parcial: !!gd.recorte, ...resumoDe(d, r.chave, r.totais.vNF) } };
  }
  // numeração: uma emissão por vez (a mesma trava da rotina de vendas), solta sozinha em 3 min
  const token = crypto.randomUUID(); let travou = false;
  for (let t = 0; t < 4 && !travou; t++) {
    const { data: trava } = await db.from("atendimento_config").update({ valor: token, atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe")
      .or(`valor.eq.livre,atualizado_em.lt.${new Date(Date.now() - 180_000).toISOString()}`).select("chave");
    travou = !!trava?.length; if (!travou) await new Promise((ok) => setTimeout(ok, 4000));
  }
  if (!travou) return { status: 423, body: { ok: false, codigo: "ocupado", erro: "outra emissão em andamento: tenta na próxima rodada" } };
  try {
    const agora = () => new Date().toISOString();
    const d = await dadosDevolucao(venda, eFull, op, { ambiente: 1, serie, numero: await proximo(), recorte: gd.recorte });
    aplicarContingencia(d, eFull.config);
    const r = await nfeAssinada(d, assinadorDe(em));
    const resumo = { guard: gd.guard, parcial: !!gd.recorte, ...resumoDe(d, r.chave, r.totais.vNF) };
    const linha = { emitente_id: em.id, operacao: "devolucao", canal: venda.canal, pedido_ref: venda.pedido_ref, ref_chave: venda.chave, ambiente: 1, serie, numero: d.numero, chave: r.chave, estado: "enviando", v_nf: r.totais.vNF,
      dados: { motivo: o.motivo, guard: gd.guard, parcial: !!gd.recorte, venda: { id: venda.id, numero: venda.numero, serie: venda.serie, chave: venda.chave }, loja: venda.dados?.loja ?? null, cliente: d.dest.xNome,
        doc_tipo: String(d.dest.doc).length === 14 ? "cnpj" : "cpf", uf: d.dest.ender.UF, cidade: d.dest.ender.xMun, natureza: d.natOp, itens: d.itens.map((i) => ({ sku: i.cProd, nome: i.xProd, qtd: i.qCom, valor: i.vProd, cfop: i.CFOP })) },
      tentativas: (ja?.tentativas ?? 0) + 1, criado_por: o.criadoPor, atualizado_em: agora() };
    const gravou = ja ? await db.from("nfe_emissao").update(linha).eq("id", ja.id).select("id").single() : await db.from("nfe_emissao").insert(linha).select("id").single();
    if (gravou.error) return { status: 500, body: { ok: false, codigo: "erro", erro: "não gravei o registro antes do envio, nada foi enviado: " + gravou.error.message } };
    const rowId = gravou.data.id; const aamm = agora().slice(0, 7);
    await db.storage.from("fiscal-xml").upload(`emitidas/${aamm}/${r.chave}-assinada.xml`, new Blob([r.xml], { type: "application/xml" }), { upsert: true });
    let e;
    try { e = await soapBanco(em, sefazDaChave(r.chave, "1").autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", lote(r.xml, String(Date.now()).slice(-12))); }
    catch (err) {
      await db.from("nfe_emissao").update({ estado: "incerto", x_motivo: String((err as Error).message ?? err).slice(0, 300), atualizado_em: agora() }).eq("id", rowId);
      return { status: 502, body: { ok: false, codigo: "incerto", erro: "o envio não teve resposta: a rotina consulta a chave antes de qualquer reenvio", ...resumo } };
    }
    const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
    const cStat = tag(prot, "cStat") ?? tag(e.texto, "cStat"); const xMotivo = tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"); const nProt = tag(prot, "nProt");
    if (cStat === "100" || cStat === "150") {
      const nc = protocoloNaoConfere(prot, r.chave, r.xml, "1");
      if (nc) {
        await db.from("nfe_emissao").update({ estado: "incerto", x_motivo: `resposta não aceita: ${nc}`, atualizado_em: agora() }).eq("id", rowId);
        return { status: 502, body: { ok: false, codigo: "incerto", erro: `a resposta de autorização não foi aceita (${nc}): a rotina consulta a chave`, ...resumo } };
      }
      const path = await guardarProc(r.xml, prot, aamm, r.chave);
      await db.from("nfe_emissao").update({ estado: "autorizada", c_stat: cStat, x_motivo: xMotivo, protocolo: nProt, xml_path: path, autorizada_em: agora(), atualizado_em: agora() }).eq("id", rowId);
      return { status: 200, body: { ok: true, codigo: "autorizada", cStat, xMotivo, protocolo: nProt, ...resumo } };
    }
    await db.from("nfe_emissao").update({ estado: cStat ? "rejeitada" : "incerto", c_stat: cStat, x_motivo: xMotivo ?? e.texto.slice(0, 300), atualizado_em: agora() }).eq("id", rowId);
    return { status: 200, body: { ok: false, codigo: cStat ? "rejeitada" : "incerto", cStat, xMotivo, ...resumo } };
  } finally {
    await db.from("atendimento_config").update({ valor: "livre", atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe").eq("valor", token);
  }
}
// ---------- DEVOLUÇÃO DE COMPRA (nota de SAÍDA ao fornecedor) — 11/dez/2026, pedido do dono (balança da Registron) ----------
// Espelha a nota de compra guardada no espelho fiscal (fiscal_nfe + XML no bucket): mesmos itens, valores e ICMS (inclusive
// base reduzida, CST 20), destinatário = quem vendeu, referência à compra no ide (refNFe). Só regime normal (Lucro Real, ACZ):
// a SVL (Simples) não passa por aqui. Regra da operação: nfe_regra_operacao "devolucao_compra" do emitente, ou o padrão abaixo.
// Uma devolução por nota de compra (pedido_ref = "compra-" + chave). Emissão real: só com a chave de serviço e confirmar.
const OP_DEV_COMPRA = { natureza: "Devolucao de compra para comercializacao", cfop_interno: "5202", cfop_interestadual: "6202", cst_pis: "49", cst_cofins: "49" };
// ensaio só desta operação (ambiente de testes, nada gravado): chave própria, curta
// 16/dez/2026: chave renovada (a de 11/dez venceu em 14/12); o valor fica só em agente_segredos "nfe_devcompra_ensaio".
const DEVCOMPRA_TESTE_HASH = "152802f1fadf46bf3cdaefbcd98eacaa327b5fcb17c3fccc3ab717050b9b5e7e";
const DEVCOMPRA_TESTE_ATE = Date.parse("2026-12-19T03:00:00Z");
async function devCompraTesteOk(req: Request) {
  if (Date.now() > DEVCOMPRA_TESTE_ATE) return false;
  const k = req.headers.get("x-ensaio") ?? "";
  const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(k)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return h === DEVCOMPRA_TESTE_HASH;
}
/** Emissão real sem a chave de serviço: senha de uso único em agente_segredos "nfe_devcompra_emitir" (cabeçalho x-agente-token).
 *  Apagar a linha revoga na hora. Vale só para o módulo devolucao-compra. */
async function devCompraEmitirOk(req: Request) {
  const k = req.headers.get("x-agente-token") ?? "";
  if (k.length < 32) return false;
  const { data } = await admin().from("agente_segredos").select("valor").eq("nome", "nfe_devcompra_emitir").maybeSingle();
  return !!data?.valor && data.valor === k;
}
async function dadosDevolucaoCompra(compra: any, eFull: any, op: any, o: { ambiente: 1 | 2; serie: number; numero: number; motivo?: string }): Promise<DadosNfe> {
  let xml: string;
  if (String(compra.xml_path).endsWith(".gz")) xml = await xmlDoBucket(compra.xml_path);
  else {
    const { data: arq, error } = await admin().storage.from("fiscal-xml").download(compra.xml_path);
    if (error || !arq) throw new Error("não li o XML da nota de compra: " + (error?.message ?? ""));
    xml = await arq.text();
  }
  const x = lerXml(xml); const inf = (x.nfeProc?.NFe ?? x.NFe).infNFe;
  if (Number(inf.ide.tpNF) !== 1 || Number(inf.ide.finNFe) !== 1) throw new Error("a nota de origem não é uma venda normal do fornecedor (tpNF 1, finNFe 1)");
  const v = dadosDeXml(inf, o.serie, o.numero);
  if (String(v.dest.doc ?? "").replace(/\D/g, "") !== String(eFull.cnpj)) throw new Error("a nota de compra não é destinada a esta empresa");
  const cfg = eFull.config ?? {}; const ee = eFull.endereco ?? {};
  const mesmaUF = v.emit.ender.UF === eFull.uf;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const itens: ItemNfe[] = v.itens.map((i, k) => {
    if (!["00", "20", "40", "41", "50"].includes(i.cstICMS)) throw new Error(`REVISAR_ITENS: o item ${k + 1} da compra tem ICMS ${i.cstICMS}: a devolução de compra ainda não monta esse caso`);
    if ((i.ipi?.vIPI ?? 0) > 0) throw new Error(`REVISAR_ITENS: o item ${k + 1} da compra tem IPI destacado: a devolução de compra ainda não monta o IPI devolvido`);
    const base = r2(i.vProd - (i.vDesc ?? 0) + (i.vFrete ?? 0) + (i.vOutro ?? 0));
    const ib = cfg.ibs;
    return {
      cProd: i.cProd, cEAN: i.cEAN, cEANTrib: i.cEANTrib, xProd: i.xProd, NCM: i.NCM, CEST: i.CEST, cBenef: i.cBenef, CFOP: mesmaUF ? op.cfop_interno : op.cfop_interestadual,
      uCom: i.uCom, qCom: i.qCom, vUnCom: i.vUnCom, vProd: i.vProd, vFrete: i.vFrete, vDesc: i.vDesc, vOutro: i.vOutro, orig: i.orig,
      // ICMS igual ao da compra (estorna o crédito tomado na entrada)
      cstICMS: i.cstICMS, vBC: i.vBC, pICMS: i.pICMS, vICMS: i.vICMS, pRedBC: i.pRedBC,
      cstPIS: op.cst_pis, pPIS: 0, vPIS: 0, cstCOFINS: op.cst_cofins, pCOFINS: 0, vCOFINS: 0, vBCPisCofins: 0,
      ipi: cfg.ipi ? { cEnq: String(cfg.ipi.cenq ?? "999"), CST: "99", vBC: 0, pIPI: 0, vIPI: 0 } : null, // outras saídas, sem IPI
      difal: null,
      ibscbs: i.ibscbs ?? (ib ? { CST: String(ib.cst), cClassTrib: String(ib.cclasstrib), vBC: base, pIBSUF: Number(ib.p_ibs_uf ?? 0), vIBSUF: r2(base * Number(ib.p_ibs_uf ?? 0) / 100),
        pIBSMun: Number(ib.p_ibs_mun ?? 0), vIBSMun: r2(base * Number(ib.p_ibs_mun ?? 0) / 100), vIBS: r2(base * (Number(ib.p_ibs_uf ?? 0) + Number(ib.p_ibs_mun ?? 0)) / 100),
        pCBS: Number(ib.p_cbs ?? 0), vCBS: r2(base * Number(ib.p_cbs ?? 0) / 100) } : null),
      ref: null,
    };
  });
  const dataCompra = String(inf.ide.dhEmi ?? "").slice(0, 10).split("-").reverse().join("/");
  const agora = dhBrasilia();
  return {
    ambiente: o.ambiente, cUF: "35", cNF: String(Math.floor(Math.random() * 99999999)).padStart(8, "0"), natOp: op.natureza, serie: o.serie, numero: o.numero, dhEmi: agora, dhSaiEnt: agora,
    tpNF: 1, idDest: mesmaUF ? 1 : 2, cMunFG: ee.cMun, finNFe: 4, indFinal: 0, indPres: "0", indIntermed: null, verProc: "OttzGestao 1.0",
    refNFe: [compra.chave], autXML: (cfg.aut_xml ?? []) as string[], xPed: null,
    emit: { CNPJ: eFull.cnpj, xNome: eFull.razao_social, xFant: eFull.fantasia ?? undefined, IE: eFull.ie, CRT: String(eFull.crt), ender: ee },
    dest: { doc: v.emit.CNPJ, xNome: v.emit.xNome, indIEDest: v.emit.IE ? "1" : "9", IE: v.emit.IE, ender: v.emit.ender },
    itens, modFrete: "1", transporta: null, // o fornecedor coleta
    vol: v.vol ? { qVol: v.vol.qVol || 1, esp: v.vol.esp, pesoL: v.vol.pesoL, pesoB: v.vol.pesoB } : null,
    pag: [{ tPag: "90", vPag: 0 }], intermed: null, entrega: null,
    infCpl: `Devolucao total da NF-e ${compra.numero} serie ${compra.serie} de ${dataCompra}${o.motivo ? ". " + semAcento(o.motivo) : ""}`.slice(0, 5000), respTec: null,
  };
}
async function emitirDevolucaoCompra(o: { chave: string; motivo?: string; confirmar: boolean; criadoPor: string; teste?: { numero: number; enviar: boolean; xml: boolean; ref?: string } | null }): Promise<RespDev> {
  const db = admin();
  const { data: f } = await db.from("fiscal_nfe").select("chave, numero, serie, emit_doc, emit_nome, dest_doc, xml_path, cancelada, v_nf").eq("chave", o.chave).maybeSingle();
  if (!f) return { status: 404, body: { ok: false, codigo: "sem_nota", erro: "a nota de compra não está no espelho fiscal" } };
  if (!f.xml_path) return { status: 404, body: { ok: false, codigo: "sem_xml", erro: "a nota de compra está no espelho, mas o XML ainda não foi importado" } };
  if (f.cancelada) return { status: 409, body: { ok: false, codigo: "compra_cancelada", erro: "a nota de compra foi cancelada: não há o que devolver" } };
  const { data: eFull } = await db.from("nfe_emitente").select("*").eq("cnpj", String(f.dest_doc ?? "").replace(/\D/g, "")).maybeSingle();
  if (!eFull) return { status: 404, body: { ok: false, codigo: "erro", erro: "a nota de compra não é destinada a uma empresa emitente cadastrada" } };
  if (Number(eFull.crt) === 1) return { status: 400, body: { ok: false, codigo: "erro", erro: "a devolução de compra pelo sistema é só para o regime normal por enquanto" } };
  const em = await emitenteDe({ apelido: eFull.apelido });
  const { data: opRow } = await db.from("nfe_regra_operacao").select("*").eq("emitente_id", em.id).eq("operacao", "devolucao_compra").maybeSingle();
  const op = opRow ?? OP_DEV_COMPRA;
  const pedidoRef = `compra-${f.chave}`;
  const resumoDe = (d: DadosNfe, chave: string, vNF: number) => ({ emitente: eFull.apelido, compra: { numero: f.numero, serie: f.serie, chave: f.chave, fornecedor: f.emit_nome },
    serie: d.serie, numero: d.numero, chave, v_nf: vNF, natureza: d.natOp, destino: { nome: d.dest.xNome, doc: d.dest.doc, ie: d.dest.IE, uf: d.dest.ender.UF },
    itens: d.itens.map((i) => ({ sku: i.cProd, nome: i.xProd, ncm: i.NCM, qtd: i.qCom, valor: i.vProd, desconto: i.vDesc ?? 0, cfop: i.CFOP, cst_icms: i.cstICMS, red_bc: i.pRedBC ?? null, base_icms: i.vBC, p_icms: i.pICMS, v_icms: i.vICMS, cst_pis: i.cstPIS, cst_cofins: i.cstCOFINS })),
    frete: d.modFrete, volume: d.vol, inf_cpl: d.infCpl });

  // ensaio no ambiente de testes da SEFAZ: não grava nada e não usa número de produção
  if (o.teste) {
    const d = await dadosDevolucaoCompra(f, eFull, op, { ambiente: 2, serie: em.serie, numero: o.teste.numero, motivo: o.motivo });
    // só no ensaio: a nota de compra real não existe no ambiente de testes (rejeição 267); ref_teste troca a chave referenciada
    if (o.teste.ref && /^\d{44}$/.test(o.teste.ref)) d.refNFe = [o.teste.ref];
    const r = await nfeAssinada(d, assinadorDe(em));
    const base = { ok: true, teste: true, ...resumoDe(d, r.chave, r.totais.vNF), totais: r.totais, folhas: folhas(lerXml(r.xml).NFe.infNFe), xml: o.teste.xml ? r.xml : undefined };
    if (!o.teste.enviar) return { status: 200, body: base };
    const e = await soapBanco(em, SEFAZ_SP["2"].autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", lote(r.xml, String(Date.now()).slice(-12)));
    const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
    return { status: 200, body: { ...base, folhas: undefined, http: e.http, cStat: tag(prot, "cStat") ?? tag(e.texto, "cStat"), xMotivo: tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"), nProt: tag(prot, "nProt"), resposta: prot ? undefined : e.texto.slice(0, 600) } };
  }

  // produção
  const { data: ja } = await db.from("nfe_emissao").select("*").eq("emitente_id", em.id).eq("ambiente", 1).eq("operacao", "devolucao_compra").eq("pedido_ref", pedidoRef).maybeSingle();
  if (ja && ["autorizada", "enviando", "incerto"].includes(ja.estado))
    return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `esta nota de compra já tem devolução pelo sistema (${ja.estado})`, nota: { numero: ja.numero, serie: ja.serie, chave: ja.chave, estado: ja.estado } } };
  const { data: noEsp } = await db.from("fiscal_nfe").select("numero, serie").eq("emit_doc", eFull.cnpj).eq("fin_nfe", 4).contains("ref_nfe", [f.chave]).or("cancelada.is.null,cancelada.eq.false").limit(1);
  if ((noEsp ?? []).length) return { status: 409, body: { ok: false, codigo: "ja_existe", erro: `já existe devolução desta compra (nº ${(noEsp as any[])[0].numero}/${(noEsp as any[])[0].serie}, espelho fiscal)` } };
  const cfg = eFull.config ?? {};
  const serie = Number(cfg.serie_devolucao_compra ?? cfg.serie_producao ?? em.serie);
  const proximo = async () => {
    if (ja?.numero && Number(ja.serie) === serie) return Number(ja.numero); // rejeitada: o número não foi usado
    const { data: ult } = await db.from("nfe_emissao").select("numero").eq("emitente_id", em.id).eq("ambiente", 1).eq("serie", serie).order("numero", { ascending: false }).limit(1).maybeSingle();
    return ult?.numero ? Number(ult.numero) + 1 : Number(cfg.proximo_numero_producao ?? 1);
  };
  if (!o.confirmar) {
    const d = await dadosDevolucaoCompra(f, eFull, op, { ambiente: 1, serie, numero: await proximo(), motivo: o.motivo });
    const r = await nfeAssinada(d, assinadorDe(em));
    return { status: 200, body: { ok: true, previa: true, ...resumoDe(d, r.chave, r.totais.vNF), totais: r.totais } };
  }
  const token = crypto.randomUUID(); let travou = false;
  for (let t = 0; t < 4 && !travou; t++) {
    const { data: trava } = await db.from("atendimento_config").update({ valor: token, atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe")
      .or(`valor.eq.livre,atualizado_em.lt.${new Date(Date.now() - 180_000).toISOString()}`).select("chave");
    travou = !!trava?.length; if (!travou) await new Promise((ok) => setTimeout(ok, 4000));
  }
  if (!travou) return { status: 423, body: { ok: false, codigo: "ocupado", erro: "outra emissão em andamento: tente de novo em instantes" } };
  try {
    const agora = () => new Date().toISOString();
    const d = await dadosDevolucaoCompra(f, eFull, op, { ambiente: 1, serie, numero: await proximo(), motivo: o.motivo });
    const r = await nfeAssinada(d, assinadorDe(em));
    const resumo = resumoDe(d, r.chave, r.totais.vNF);
    const linha = { emitente_id: em.id, operacao: "devolucao_compra", canal: "compra", pedido_ref: pedidoRef, ref_chave: f.chave, ambiente: 1, serie, numero: d.numero, chave: r.chave, estado: "enviando", v_nf: r.totais.vNF,
      dados: { motivo: o.motivo ?? null, compra: { numero: f.numero, serie: f.serie, chave: f.chave }, cliente: d.dest.xNome, doc_tipo: "cnpj", uf: d.dest.ender.UF, cidade: d.dest.ender.xMun, natureza: d.natOp,
        itens: d.itens.map((i) => ({ sku: i.cProd, nome: i.xProd, qtd: i.qCom, valor: i.vProd, cfop: i.CFOP })) },
      tentativas: (ja?.tentativas ?? 0) + 1, criado_por: o.criadoPor, atualizado_em: agora() };
    const gravou = ja ? await db.from("nfe_emissao").update(linha).eq("id", ja.id).select("id").single() : await db.from("nfe_emissao").insert(linha).select("id").single();
    if (gravou.error) return { status: 500, body: { ok: false, codigo: "erro", erro: "não gravei o registro antes do envio, nada foi enviado: " + gravou.error.message } };
    const rowId = gravou.data.id; const aamm = agora().slice(0, 7);
    await db.storage.from("fiscal-xml").upload(`emitidas/${aamm}/${r.chave}-assinada.xml`, new Blob([r.xml], { type: "application/xml" }), { upsert: true });
    let e;
    try { e = await soapBanco(em, SEFAZ_SP["1"].autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", lote(r.xml, String(Date.now()).slice(-12))); }
    catch (err) {
      await db.from("nfe_emissao").update({ estado: "incerto", x_motivo: String((err as Error).message ?? err).slice(0, 300), atualizado_em: agora() }).eq("id", rowId);
      return { status: 502, body: { ok: false, codigo: "incerto", erro: "o envio não teve resposta: consulte a chave antes de qualquer reenvio", ...resumo } };
    }
    const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
    const cStat = tag(prot, "cStat") ?? tag(e.texto, "cStat"); const xMotivo = tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"); const nProt = tag(prot, "nProt");
    if (cStat === "100" || cStat === "150") {
      const nc = protocoloNaoConfere(prot, r.chave, r.xml, "1");
      if (nc) {
        await db.from("nfe_emissao").update({ estado: "incerto", x_motivo: `resposta não aceita: ${nc}`, atualizado_em: agora() }).eq("id", rowId);
        return { status: 502, body: { ok: false, codigo: "incerto", erro: `a resposta de autorização não foi aceita (${nc}): consulte a chave`, ...resumo } };
      }
      const path = await guardarProc(r.xml, prot, aamm, r.chave);
      await db.from("nfe_emissao").update({ estado: "autorizada", c_stat: cStat, x_motivo: xMotivo, protocolo: nProt, xml_path: path, autorizada_em: agora(), atualizado_em: agora() }).eq("id", rowId);
      return { status: 200, body: { ok: true, codigo: "autorizada", cStat, xMotivo, protocolo: nProt, ...resumo } };
    }
    await db.from("nfe_emissao").update({ estado: cStat ? "rejeitada" : "incerto", c_stat: cStat, x_motivo: xMotivo ?? e.texto.slice(0, 300), atualizado_em: agora() }).eq("id", rowId);
    return { status: 200, body: { ok: false, codigo: cStat ? "rejeitada" : "incerto", cStat, xMotivo, ...resumo } };
  } finally {
    await db.from("atendimento_config").update({ valor: "livre", atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe").eq("valor", token);
  }
}
/** junta a nota assinada e o protocolo (nfeProc) e guarda no bucket */
async function guardarProc(xmlAssinado: string, prot: string, aamm: string, chave: string) {
  const protNs = prot.startsWith("<protNFe xmlns") ? prot : prot.replace("<protNFe", `<protNFe xmlns="http://www.portalfiscal.inf.br/nfe"`);
  const proc = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">${xmlAssinado}${protNs}</nfeProc>`;
  const path = `emitidas/${aamm}/${chave}.xml`;
  await admin().storage.from("fiscal-xml").upload(path, new Blob([proc], { type: "application/xml" }), { upsert: true });
  return path;
}
/** Manda o XML da nota do app à Shopee e, se a Shopee ainda oferecer coleta, confirma o envio UMA vez.
 *  Pedido que a Shopee já agendou ("not eligible for rescheduling") só precisa da nota. Grava o resultado em nfe_emissao.dados.shopee. */
async function notaParaShopee(pedido: string, shopId: number, nf: { id: number; xml_path: string; dados: any }) {
  const db = admin();
  const c = await shopeeCtx(shopId);
  const { data: arq, error } = await db.storage.from("fiscal-xml").download(nf.xml_path);
  if (error || !arq) throw new Error("não li o XML da nota: " + (error?.message ?? ""));
  const fd = new FormData();
  fd.append("order_sn", pedido); fd.append("file_type", "4");
  fd.append("file", new Blob([await arq.text()], { type: "text/xml" }), `NFe-${pedido}.xml`);
  const up = await shopeeJson(await fetch((await shopeeUrl(c, "/api/v2/order/upload_invoice_doc")).toString(), { method: "POST", body: fd }));
  const det = await shopeeGet(c, "/api/v2/order/get_order_detail", { order_sn_list: pedido, response_optional_fields: "invoice_data" });
  const notaShopee = det?.response?.order_list?.[0]?.invoice_data ?? null;
  const r: Record<string, unknown> = { em: new Date().toISOString(), upload: up?.error ? `${up.error} ${up.message ?? ""}`.trim() : "ok", status_nota: notaShopee?.status ?? null };
  if (!up?.error && notaShopee?.status === "valid") {
    const par = await shopeeGet(c, "/api/v2/logistics/get_shipping_parameter", { order_sn: pedido });
    const coleta = par?.error ? null : escolherColetaShopee(par);
    if (!coleta) r.envio = par?.error && /not eligible|already|package/i.test(`${par.error} ${par.message ?? ""}`) ? "já agendado pela Shopee" : `sem coleta: ${par?.error ?? JSON.stringify(par?.response?.info_needed ?? {})}`;
    else {
      await new Promise((ok) => setTimeout(ok, 1500));
      const so = await shopeePost(c, "/api/v2/logistics/ship_order", { order_sn: pedido, pickup: coleta });
      r.envio = so?.error ? `confirmação recusada: ${so.error} ${so.message ?? ""}`.trim() : "envio confirmado";
    }
  }
  const ok = r.status_nota === "valid";
  const tentativas = Number(nf.dados?.shopee?.tentativas ?? 0) + 1;
  await db.from("nfe_emissao").update({ dados: { ...(nf.dados ?? {}), shopee: { ...r, ok, tentativas } }, atualizado_em: new Date().toISOString() }).eq("id", nf.id);
  await db.from("debug_fulfillment").insert({ modulo: "nfe-shopee-nota", etapa: pedido, status_http: ok ? 200 : 409, resultado: r });
  return { ok, ...r } as Record<string, any> & { ok: boolean };
}

// ---------- TikTok Shop da Bumi (18/dez/2026, pedido do dono) ----------
// O Tiny da SVL emitia e mandava a nota ao TikTok; desativado em 03/12, os pedidos ficaram em AWAITING_SHIPMENT com
// need_upload_invoice = NEED_INVOICE (sem nota o TikTok não libera o envio nem a etiqueta). Aqui: nota pela SVL a partir
// do pedido do Tiny da Ottz (como a Shopee Bumi) e o XML vai ao TikTok (POST /fulfillment/202502/invoice/upload).
// Um pedido por chamada; o envio físico (ship package) NÃO é feito aqui.
const TT_HOST = "https://open-api.tiktokglobalshop.com";
const TT_BUMI_SHOP = "7494791062004466812";
async function ttCtxBumi() {
  const db = admin();
  const { data: l } = await db.from("tiktok_lojas").select("shop_cipher, open_id").eq("shop_id", TT_BUMI_SHOP).maybeSingle();
  if (!l?.shop_cipher) throw new Error("loja TikTok da Bumi não está em tiktok_lojas");
  const { data: t } = await db.from("oauth_tokens_tiktok").select("access_token, app_ref").eq("open_id", l.open_id).maybeSingle();
  const app = appDoToken(t?.app_ref);
  if (!t?.access_token || !app) throw new Error("sem token/app do TikTok da Bumi");
  return { token: String(t.access_token), cipher: String(l.shop_cipher), app };
}
async function ttChamada(c: Awaited<ReturnType<typeof ttCtxBumi>>, metodo: "GET" | "POST", path: string, query: Record<string, string> = {}, corpo?: unknown) {
  const params: Record<string, string> = { app_key: c.app.key, timestamp: String(Math.floor(Date.now() / 1000)), shop_cipher: c.cipher, ...query };
  const body = corpo === undefined ? "" : JSON.stringify(corpo);
  const chaves = Object.keys(params).sort();
  const base = c.app.secret + path + chaves.map((k) => k + params[k]).join("") + body + c.app.secret;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(c.app.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  params.sign = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(base)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const url = new URL(TT_HOST + path); for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url.toString(), { method: metodo, headers: { "x-tts-access-token": c.token, "Content-Type": "application/json" }, body: metodo === "POST" ? body : undefined });
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch { j = { code: r.status, message: t.slice(0, 300) }; }
  return j;
}
async function ttPedidoBumi(c: Awaited<ReturnType<typeof ttCtxBumi>>, pedido: string) {
  const o = await ttChamada(c, "GET", "/order/202309/orders", { ids: pedido });
  if (o?.code !== 0) throw new Error(`o TikTok não devolveu o pedido: ${o?.code} ${o?.message ?? ""}`);
  const ord = o.data?.orders?.[0]; if (!ord) throw new Error("pedido não encontrado na loja TikTok da Bumi");
  const pacotes = [...new Set<string>([...((ord.packages ?? []) as any[]).map((p) => String(p.id)), ...((ord.line_items ?? []) as any[]).map((l) => String(l.package_id ?? "")).filter(Boolean)])];
  return { status: String(ord.status ?? ""), precisaNota: String(ord.need_upload_invoice ?? ""), cancelamento: !!ord.is_buyer_request_cancel || String(ord.cancel_reason ?? "") !== "", pacotes };
}
async function notaParaTiktok(pedido: string, nf: { id: number; xml_path: string; dados: any }) {
  const db = admin(); const c = await ttCtxBumi();
  const tt = await ttPedidoBumi(c, pedido);
  if (!tt.pacotes.length) throw new Error("o TikTok ainda não criou o pacote do pedido");
  const { data: arq, error } = await db.storage.from("fiscal-xml").download(nf.xml_path);
  if (error || !arq) throw new Error("não li o XML da nota: " + (error?.message ?? ""));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(await arq.arrayBuffer())));
  const up = await ttChamada(c, "POST", "/fulfillment/202502/invoice/upload", {}, { invoices: [{ package_id: tt.pacotes[0], order_ids: [pedido], file_type: "XML", file: b64 }] });
  const depois = await ttPedidoBumi(c, pedido).catch(() => null);
  const erros = (up?.data?.errors ?? []) as any[];
  const ok = up?.code === 0 && !erros.length;
  const r: Record<string, unknown> = { em: new Date().toISOString(), upload: ok ? "ok" : `${up?.code ?? "?"} ${up?.message ?? ""} ${erros.map((e) => `${e.code ?? ""} ${e.message ?? ""}`).join("; ")}`.trim(),
    pacote: tt.pacotes[0], precisa_nota_depois: depois?.precisaNota ?? null, status_depois: depois?.status ?? null };
  // 10007014 = a nota já foi enviada antes: conta como aceita
  const jaTinha = erros.some((e) => String(e.code) === "10007014" || /already/i.test(String(e.message ?? "")));
  const aceita = ok || jaTinha;
  const tentativas = Number(nf.dados?.tiktok?.tentativas ?? 0) + 1;
  await db.from("nfe_emissao").update({ dados: { ...(nf.dados ?? {}), tiktok: { ...r, ok: aceita, tentativas } }, atualizado_em: new Date().toISOString() }).eq("id", nf.id);
  await db.from("debug_fulfillment").insert({ modulo: "nfe-tiktok-nota", etapa: pedido, status_http: aceita ? 200 : 409, resultado: { ...r, resposta: up } });
  return { ok: aceita, ...r };
}
/** Um pedido do TikTok da Bumi: confere ao vivo (TikTok + Tiny da Ottz), emite a nota pela SVL e manda ao TikTok. */
async function tiktokBumiPedido(pedido: string, executar: boolean, notaTinyDevolvida?: number, jaTravado = false) {
  const db = admin(); const c = await ttCtxBumi();
  const { data: eSvl } = await db.from("nfe_emitente").select("id").eq("apelido", "svl").single();
  const { data: ja } = await db.from("nfe_emissao").select("id, estado, xml_path, dados, numero, serie").eq("emitente_id", eSvl!.id).eq("ambiente", 1).eq("operacao", "venda").eq("pedido_ref", pedido).maybeSingle();
  if (ja?.estado === "autorizada") {
    if (ja.dados?.tiktok?.ok) return { pedido, resultado: "ja_feito", nota: `${ja.numero}/${ja.serie}`, tiktok: ja.dados.tiktok };
    if (!executar) return { pedido, resultado: "mandaria_tiktok", nota: `${ja.numero}/${ja.serie}` };
    return { pedido, resultado: "nota_ja_existia", nota: `${ja.numero}/${ja.serie}`, tiktok: await notaParaTiktok(pedido, ja as any) };
  }
  if (ja && ["enviando", "incerto"].includes(ja.estado)) return { pedido, resultado: "nota_incerta", detalhe: "consultar a chave antes" };
  const tt = await ttPedidoBumi(c, pedido);
  if (tt.status !== "AWAITING_SHIPMENT") return { pedido, resultado: "pulado", detalhe: `status ${tt.status} no TikTok` };
  if (tt.cancelamento) return { pedido, resultado: "pulado", detalhe: "o comprador pediu cancelamento" };
  if (tt.precisaNota && tt.precisaNota !== "NEED_INVOICE") return { pedido, resultado: "pulado", detalhe: `o TikTok não pede nota (${tt.precisaNota})` };
  const { data: pt } = await db.from("pedidos_tiny").select("tiny_pedido_id").eq("numero_ecommerce", pedido).maybeSingle();
  if (!pt?.tiny_pedido_id) return { pedido, resultado: "pulado", detalhe: "pedido não está no Tiny da Ottz" };
  const g = await tinyGet("ottz", `/pedidos/${pt.tiny_pedido_id}`); const p = g.corpo;
  if (g.http !== 200 || !p) return { pedido, resultado: "erro_tiny", detalhe: `HTTP ${g.http}` };
  const sit = String(p.situacao ?? "");
  if (sit === "2") return { pedido, resultado: "pulado", detalhe: "cancelado no Tiny" };
  if (p.notaFiscal?.id && String(p.notaFiscal?.situacao ?? "") !== "3" && Number(p.notaFiscal.id) !== Number(notaTinyDevolvida ?? -1)) return { pedido, resultado: "pulado", detalhe: "o pedido já tem nota no Tiny", nota_tiny_id: p.notaFiscal.id };
  if (!/tiktok/i.test(String(p.ecommerce?.nome ?? "")) || !/bumi/i.test(String(p.ecommerce?.nome ?? "")) || String(p.ecommerce?.numeroPedidoEcommerce ?? "") !== pedido)
    return { pedido, resultado: "pulado", detalhe: "canal ou número do TikTok não conferem no Tiny" };
  // numeração: a mesma trava da rotina da Shopee Bumi (cron 204), senão as duas pegariam o mesmo número
  let token: string | null = null;
  if (executar && !jaTravado) {
    token = crypto.randomUUID(); let travou = false;
    for (let t = 0; t < 8 && !travou; t++) {
      const { data: trava } = await db.from("atendimento_config").update({ valor: token, atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe")
        .or(`valor.eq.livre,atualizado_em.lt.${new Date(Date.now() - 180_000).toISOString()}`).select("chave");
      travou = !!trava?.length; if (!travou) await new Promise((ok) => setTimeout(ok, 4000));
    }
    if (!travou) return { pedido, resultado: "ocupado", detalhe: "outra emissão em andamento: tente de novo" };
  }
  let r: Awaited<ReturnType<typeof emitirPedido>>;
  try { r = await emitirPedido("ottz", String(pt.tiny_pedido_id), "svl", { confirmar: executar, criadoPor: executar ? "tiktok-bumi" : "previa", canal: "tiktok_bumi", notaTinyDevolvida }); }
  finally { if (token) await db.from("atendimento_config").update({ valor: "livre", atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe").eq("valor", token); }
  const b = r.body as any;
  if (!executar) return { pedido, resultado: "emitiria", numero: b.numero, v_nf: b.v_nf, itens: b.itens, avisos: b.avisos, erro: b.erro };
  if (!b.autorizada) return { pedido, resultado: b.incerto ? "incerta" : "recusada", detalhe: `${b.cStat ?? ""} ${b.xMotivo ?? b.erro ?? ""}`.trim(), numero: b.numero };
  const { data: nf } = await db.from("nfe_emissao").select("id, xml_path, dados").eq("emitente_id", eSvl!.id).eq("ambiente", 1).eq("pedido_ref", pedido).single();
  return { pedido, resultado: "emitida", numero: b.numero, serie: b.serie, v_nf: b.v_nf, tiktok: await notaParaTiktok(pedido, nf as any) };
}

/** Pedido do TikTok da Bumi faturado pelo Tiny da Ottz em nome da ACZ (empresa errada): devolução dessa nota pela ACZ
 *  (série do sistema, espelhando a nota, motivo emitente_errado) e, com a devolução autorizada, a nota certa pela SVL + XML ao TikTok.
 *  Só segue se o número do pedido estiver DENTRO do XML da nota errada e o pedido estiver ativo no TikTok pedindo nota. */
async function tiktokBumiCorrigir(pedido: string, chaveErrada: string, executar: boolean) {
  const db = admin(); const c = await ttCtxBumi();
  const { data: eAcz } = await db.from("nfe_emitente").select("id, cnpj").eq("apelido", "acz").single();
  const { data: f } = await db.from("fiscal_nfe").select("chave, numero, serie, emit_doc, xml_path, cancelada, tiny_id, fin_nfe, tp_nf").eq("chave", chaveErrada).maybeSingle();
  if (!f) return { pedido, resultado: "erro", detalhe: "a nota errada não está no espelho fiscal" };
  if (f.emit_doc !== eAcz!.cnpj || String(f.fin_nfe) !== "1" || String(f.tp_nf) !== "1") return { pedido, resultado: "erro", detalhe: "a nota não é uma venda da ACZ" };
  if (f.cancelada) return { pedido, resultado: "erro", detalhe: "a nota errada já foi cancelada: não precisa de devolução" };
  if (!f.xml_path) return { pedido, resultado: "erro", detalhe: "o XML da nota errada ainda não foi importado" };
  if (!(await xmlDoBucket(f.xml_path)).includes(pedido)) return { pedido, resultado: "erro", detalhe: `o pedido ${pedido} não aparece no XML da nota ${f.numero}/${f.serie}: não é a nota deste pedido` };
  const { data: jaDev } = await db.from("nfe_emissao").select("estado, numero, serie, chave").eq("emitente_id", eAcz!.id).eq("ambiente", 1).eq("operacao", "devolucao").eq("ref_chave", chaveErrada).maybeSingle();
  let devolucao: Record<string, unknown> | null = jaDev ? { ja_existia: true, ...jaDev } : null;
  if (!jaDev || jaDev.estado !== "autorizada") {
    if (jaDev && ["enviando", "incerto"].includes(jaDev.estado)) return { pedido, resultado: "devolucao_incerta", detalhe: "consultar a chave da devolução antes", devolucao: jaDev };
    const tt = await ttPedidoBumi(c, pedido);
    if (tt.status !== "AWAITING_SHIPMENT" || tt.cancelamento) return { pedido, resultado: "pulado", detalhe: `pedido ${tt.status}${tt.cancelamento ? " com pedido de cancelamento" : ""} no TikTok` };
    const venda = { id: null, emitente_id: eAcz!.id, chave: f.chave, numero: Number(f.numero), serie: Number(f.serie), pedido_ref: pedido, canal: "tiktok_bumi", xml_path: f.xml_path,
      dados: { origem_venda: "tiny_ottz", conferido_emitente_errado: `emitente_errado(nota ${f.numero}/${f.serie} da ACZ cita o pedido; TikTok ${tt.status})` } };
    const r = await emitirDevolucao({ vendaPronta: venda, motivo: "emitente_errado", confirmar: executar, criadoPor: executar ? "tiktok-bumi" : "previa" });
    const b = r.body as any;
    if (!executar) devolucao = { previa: true, numero: b.numero, serie: b.serie, v_nf: b.v_nf, natureza: b.natureza, itens: b.itens, erro: b.erro };
    else {
      devolucao = { numero: b.numero, serie: b.serie, chave: b.chave, codigo: b.codigo, cStat: b.cStat, xMotivo: b.xMotivo, erro: b.erro };
      if (b.codigo !== "autorizada") return { pedido, resultado: "devolucao_nao_autorizada", devolucao };
    }
  }
  // nota certa pela SVL: a única nota "no Tiny" aceita é a que acabou de ser devolvida
  const venda = await tiktokBumiPedido(pedido, executar, Number(f.tiny_id));
  return { pedido, nota_errada: `${f.numero}/${f.serie}`, devolucao, venda };
}

/** Organiza o envio do pacote no TikTok (só entrega no ponto, DROP_OFF: é o único modo oferecido às lojas). UMA vez por pacote. */
async function enviarPacoteTiktok(nf: { id: number; dados: any }, pacote: string) {
  const db = admin(); const c = await ttCtxBumi();
  const r = await ttChamada(c, "POST", `/fulfillment/202309/packages/${pacote}/ship`, {}, { handover_method: "DROP_OFF" });
  const ok = r?.code === 0;
  const tt = nf.dados?.tiktok ?? {};
  const envio = ok ? "envio organizado (entrega no ponto)" : `recusado: ${r?.code ?? "?"} ${r?.message ?? ""}`.trim();
  await db.from("nfe_emissao").update({ dados: { ...(nf.dados ?? {}), tiktok: { ...tt, envio, envio_em: new Date().toISOString(), envio_tentativas: Number(tt.envio_tentativas ?? 0) + 1 } }, atualizado_em: new Date().toISOString() }).eq("id", nf.id);
  await db.from("debug_fulfillment").insert({ modulo: "nfe-tiktok-envio", etapa: pacote, status_http: ok ? 200 : 409, resultado: { envio, resposta: r } });
  return { ok, envio };
}
/** Parte TikTok da rotina automática (cron 204, a cada 3 min, dentro da mesma trava da Shopee Bumi):
 *  1) pedido aguardando envio que pede nota e não tem nota nossa → nota pela SVL + XML ao TikTok (10 min depois de pago);
 *  2) nota nossa que o TikTok ainda não aceitou → manda de novo (a cada 15 min, até 8 vezes);
 *  3) nota aceita e envio não organizado → organiza (entrega no ponto), no máximo 3 tentativas por pedido. */
async function rotinaTiktokBumi(executar: boolean, tempo: () => boolean, eSvlId: number, res: Record<string, unknown>[], problemas: string[]) {
  const db = admin(); const c = await ttCtxBumi();
  const busca = await ttChamada(c, "POST", "/order/202309/orders/search", { page_size: "50" }, { order_status: "AWAITING_SHIPMENT" });
  if (busca?.code !== 0) { res.push({ canal: "tiktok_bumi", resultado: "erro_busca", detalhe: `${busca?.code} ${busca?.message ?? ""}` }); return; }
  const ords = (busca.data?.orders ?? []) as any[];
  const ids = ords.map((o) => String(o.id));
  const { data: notas } = ids.length ? await db.from("nfe_emissao").select("id, pedido_ref, estado, xml_path, dados, tentativas").eq("emitente_id", eSvlId).eq("ambiente", 1).eq("operacao", "venda").in("pedido_ref", ids) : { data: [] };
  const notaDe = new Map(((notas ?? []) as any[]).map((n) => [String(n.pedido_ref), n]));
  const { data: pulados } = ids.length ? await db.from("debug_fulfillment").select("etapa").eq("modulo", "nfe-auto-pulo").in("etapa", ids).gte("criado_em", new Date(Date.now() - 6 * 3600_000).toISOString()) : { data: [] };
  const pulou = new Set(((pulados ?? []) as any[]).map((x) => String(x.etapa)));
  let emitidas = 0;
  for (const o of ords) {
    if (!tempo()) break;
    const pedido = String(o.id); const nf = notaDe.get(pedido);
    const pacote = String((o.packages ?? [])[0]?.id ?? (o.line_items ?? [])[0]?.package_id ?? "");
    const precisa = String(o.need_upload_invoice ?? "");
    try {
      if (!nf) {
        if (precisa !== "NEED_INVOICE" || pulou.has(pedido) || emitidas >= 3) continue;
        if (Number(o.paid_time ?? 0) * 1000 > Date.now() - 10 * 60_000) { res.push({ pedido, canal: "tiktok_bumi", resultado: "aguardando_10min" }); continue; }
        if (o.is_buyer_request_cancel) continue;
        const r = await tiktokBumiPedido(pedido, executar, undefined, true) as any;
        res.push({ canal: "tiktok_bumi", ...r });
        if (r.resultado === "emitida") emitidas++;
        if (executar && r.resultado === "pulado") {
          await db.from("debug_fulfillment").insert({ modulo: "nfe-auto-pulo", etapa: pedido, status_http: 204, resultado: { motivo: r.detalhe, canal: "tiktok_bumi" } });
          if (/já tem nota no Tiny/.test(String(r.detalhe))) problemas.push(`TikTok Bumi ${pedido}: o Tiny já emitiu nota para o pedido (pela ACZ?) — corrigir com tiktok-bumi&corrigir=<chave>`);
        }
        if (["recusada", "erro_tiny"].includes(r.resultado)) problemas.push(`TikTok Bumi ${pedido}: ${r.detalhe ?? r.resultado}`);
        continue;
      }
      if (nf.estado !== "autorizada") continue; // incerta/enviando: a parte 1 da rotina consulta a chave
      const tt = nf.dados?.tiktok ?? {};
      if (!tt.ok) {
        const t = Number(tt.tentativas ?? 0);
        if (t >= 8 || (tt.em && Date.now() - Date.parse(String(tt.em)) < 15 * 60_000)) continue;
        if (!executar) { res.push({ pedido, canal: "tiktok_bumi", resultado: "mandaria_tiktok" }); continue; }
        const s2 = await notaParaTiktok(pedido, nf) as Record<string, any> & { ok: boolean };
        res.push({ pedido, canal: "tiktok_bumi", resultado: s2.ok ? "tiktok_ok" : "tiktok_recusou", detalhe: s2 });
        if (!s2.ok && t + 1 >= 8) problemas.push(`TikTok Bumi ${pedido}: o TikTok não aceitou a nota (${s2.upload})`);
        continue;
      }
      // nota aceita: organiza o envio
      if (precisa === "NEED_INVOICE" || precisa === "INVOICE_PROCESSING") continue;
      if (!pacote || /organizado/.test(String(tt.envio ?? "")) || Number(tt.envio_tentativas ?? 0) >= 3) continue;
      if (tt.envio_em && Date.now() - Date.parse(String(tt.envio_em)) < 15 * 60_000) continue;
      if (!executar) { res.push({ pedido, canal: "tiktok_bumi", resultado: "organizaria_envio" }); continue; }
      const e = await enviarPacoteTiktok(nf, pacote);
      res.push({ pedido, canal: "tiktok_bumi", resultado: e.ok ? "envio_organizado" : "envio_recusado", detalhe: e.envio });
      if (!e.ok && Number(tt.envio_tentativas ?? 0) + 1 >= 3) problemas.push(`TikTok Bumi ${pedido}: o TikTok recusou organizar o envio (${e.envio}) — organizar no painel`);
    } catch (err) { res.push({ pedido, canal: "tiktok_bumi", resultado: "erro", detalhe: String((err as Error).message ?? err).slice(0, 200) }); }
  }
}
/** Uso único para o 1º lote do TikTok Bumi: senha em agente_segredos "nfe_tiktok_bumi" (cabeçalho x-agente-token). Apagar a linha revoga. */
async function tiktokBumiOk(req: Request) {
  const k = req.headers.get("x-agente-token") ?? "";
  if (k.length < 32) return false;
  const { data } = await admin().from("agente_segredos").select("valor").eq("nome", "nfe_tiktok_bumi").maybeSingle();
  return !!data?.valor && data.valor === k;
}
const BUMI_SHOP = 759046323;
async function avisarDiscordNfe(titulo: string, linhas: string[], nivel: "ok" | "aviso" | "erro") {
  try {
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/discord-notify`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
      body: JSON.stringify({ canal: "pedidos", nivel, titulo, descricao: linhas.join("\n").slice(0, 3900), rodape: "nfe-emissor · emissão automática" }),
    });
  } catch { /* melhor-esforço */ }
}
/** Rotina automática da Shopee Bumi: nota pelo app (SVL, série 26) só para pedido APROVADO no Tiny e sem nota; depois manda à Shopee. */
async function rotinaAutoBumi(executar: boolean, inicio: number) {
  const db = admin();
  const { data: eSvl } = await db.from("nfe_emitente").select("id, config").eq("apelido", "svl").single();
  const ligada = eSvl?.config?.auto_ativo === true;
  if (executar && !ligada) return { ok: true, ligada: false, detalhe: "emissão automática desligada (nfe_emitente.config.auto_ativo)" };
  // uma rodada por vez: duas juntas pegariam o mesmo número de nota. Trava em atendimento_config (auto_lock_nfe), solta sozinha em 3 min.
  const token = crypto.randomUUID();
  if (executar) {
    const { data: trava } = await db.from("atendimento_config").update({ valor: token, atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe")
      .or(`valor.eq.livre,atualizado_em.lt.${new Date(Date.now() - 180_000).toISOString()}`).select("chave");
    if (!trava?.length) return { ok: true, ligada, detalhe: "outra rodada em andamento" };
  }
  try { return await corpoAutoBumi(executar, inicio, eSvl!, ligada); }
  finally { if (executar) await db.from("atendimento_config").update({ valor: "livre", atualizado_em: new Date().toISOString() }).eq("chave", "auto_lock_nfe").eq("valor", token); }
}
async function corpoAutoBumi(executar: boolean, inicio: number, eSvl: { id: number; config?: any }, ligada: boolean) {
  const db = admin(); const ORC = 40_000; const MAX = 6;
  const res: Record<string, unknown>[] = []; const problemas: string[] = []; const emitidas: string[] = [];
  const tempo = () => Date.now() - inicio < ORC;
  // 1) nota "incerta" (envio sem resposta): consulta a chave. Autorizada = fecha; 217 (não chegou) = libera para reenviar com o mesmo número.
  const { data: incertas } = await db.from("nfe_emissao").select("id, chave, pedido_ref, atualizado_em, criado_em").eq("emitente_id", eSvl!.id).eq("ambiente", 1).in("estado", ["incerto", "enviando"])
    .lt("atualizado_em", new Date(Date.now() - 120_000).toISOString()).limit(5);
  const em = await emitenteDe({ apelido: "svl" });
  for (const n of (incertas ?? []) as any[]) {
    if (!tempo() || !executar) break;
    try {
      const k = await consultarChave(em, n.chave, "1");
      if (k.prot_cStat === "100" || k.prot_cStat === "150") {
        const aamm = String(n.atualizado_em ?? n.criado_em).slice(0, 7);
        const { data: arq } = await db.storage.from("fiscal-xml").download(`emitidas/${aamm}/${n.chave}-assinada.xml`);
        const xmlNosso = arq ? await arq.text() : "";
        const nc = arq ? protocoloNaoConfere(k.prot, n.chave, xmlNosso, "1") : null;
        if (nc) { res.push({ pedido: n.pedido_ref, resultado: "incerta_protocolo_nao_confere", detalhe: nc }); problemas.push(`${n.pedido_ref}: a consulta devolveu um protocolo que não confere (${nc})`); }
        else if (arq) {
          const path = await guardarProc(xmlNosso, k.prot, aamm, n.chave);
          await db.from("nfe_emissao").update({ estado: "autorizada", c_stat: k.prot_cStat, x_motivo: "autorizada (confirmada pela consulta)", protocolo: k.nProt, xml_path: path, autorizada_em: new Date().toISOString(), atualizado_em: new Date().toISOString() }).eq("id", n.id);
          res.push({ pedido: n.pedido_ref, resultado: "incerta_autorizada" });
        }
      } else if (k.cStat === "217") {
        await db.from("nfe_emissao").update({ estado: "rejeitada", c_stat: "217", x_motivo: "o envio não chegou à SEFAZ (217): pode reenviar com o mesmo número", atualizado_em: new Date().toISOString() }).eq("id", n.id);
        res.push({ pedido: n.pedido_ref, resultado: "incerta_nao_chegou" });
      } else res.push({ pedido: n.pedido_ref, resultado: "incerta_sem_resposta", detalhe: `${k.cStat} ${k.xMotivo ?? ""}` });
    } catch (e) { res.push({ pedido: n.pedido_ref, resultado: "erro_consulta", detalhe: String((e as Error).message ?? e).slice(0, 200) }); }
  }
  // 2) nota autorizada que ainda não foi aceita pela Shopee.
  //    10/dez/2026: em 09/12 a Shopee recusou o dia inteiro as notas do Shopee Express ("This order cannot accept invoices yet")
  //    e voltou a aceitar no dia seguinte. As 4 tentativas iam embora em 10 min e as notas ficavam paradas; pior, essas notas
  //    "esgotadas" ocupavam as 50 vagas da consulta e as notas NOVAS nunca eram mandadas. Agora: espera 15 min entre tentativas,
  //    "cannot accept invoices yet" tenta por 24 h (96), o resto 4 vezes; nota nunca mandada vai primeiro; consulta com folga.
  const ESPERA_SHOPEE = 15 * 60_000;
  // 16/dez: "error_server System error" da Shopee também é passageiro (11/12, dia da queda da SEFAZ: 2 notas desistiram em 4 tentativas)
  const limiteShopee = (sh: any) => /cannot accept invoices yet|error_server|system error/i.test(String(sh?.upload ?? "")) ? 96 : 4;
  const { data: semShopee } = await db.from("nfe_emissao").select("id, pedido_ref, xml_path, dados").eq("emitente_id", eSvl!.id).eq("ambiente", 1).eq("operacao", "venda").eq("estado", "autorizada").eq("canal", "shopee_bumi")
    // filtro NO BANCO: sem ele, o limite devolvia 50 notas quaisquer (quase todas já aceitas) e as pendentes nunca eram vistas
    .or("dados->shopee->>ok.is.null,dados->shopee->>ok.neq.true")
    .gte("criado_em", new Date(Date.now() - 8 * 86400_000).toISOString()).order("criado_em", { ascending: true }).limit(500);
  const filaShopee = ((semShopee ?? []) as any[]).filter((x) => {
    const sh = x.dados?.shopee;
    if (sh?.ok === true) return false;
    const t = Number(sh?.tentativas ?? 0);
    if (t >= limiteShopee(sh)) return false;
    return t === 0 || !sh?.em || Date.now() - Date.parse(String(sh.em)) >= ESPERA_SHOPEE;
  }).sort((a, b) => Number(!!a.dados?.shopee) - Number(!!b.dados?.shopee)); // nunca mandadas primeiro (sort estável mantém a ordem por data)
  for (const n of filaShopee) {
    if (!tempo()) break;
    if (!executar) { res.push({ pedido: n.pedido_ref, resultado: "mandaria_shopee" }); continue; }
    try {
      const s = await notaParaShopee(n.pedido_ref, BUMI_SHOP, n);
      res.push({ pedido: n.pedido_ref, resultado: s.ok ? "shopee_ok" : "shopee_recusou", detalhe: s });
      if (!s.ok && Number(n.dados?.shopee?.tentativas ?? 0) + 1 >= limiteShopee(s)) problemas.push(`${n.pedido_ref}: a Shopee não aceitou a nota do app (${s.upload}, ${s.status_nota})`);
    } catch (e) { res.push({ pedido: n.pedido_ref, resultado: "erro_shopee", detalhe: String((e as Error).message ?? e).slice(0, 200) }); }
  }
  // 2b) nota aceita, mas a Shopee não ofereceu coleta naquela hora (ex.: Entrega Rápida à noite: no_supported_pickup_address):
  //     tenta confirmar o envio de novo, no máximo a cada 30 min e 10 vezes por pedido. A nota não é reenviada.
  const { data: semColeta } = await db.from("nfe_emissao").select("id, pedido_ref, dados").eq("emitente_id", eSvl!.id).eq("ambiente", 1).eq("operacao", "venda").eq("estado", "autorizada").eq("canal", "shopee_bumi")
    .like("dados->shopee->>envio", "sem coleta%").gte("criado_em", new Date(Date.now() - 3 * 86400_000).toISOString()).order("criado_em", { ascending: true }).limit(20);
  let cEnvio: Awaited<ReturnType<typeof shopeeCtx>> | null = null;
  for (const n of (semColeta ?? []) as any[]) {
    if (!tempo()) break;
    const sh = n.dados?.shopee ?? {};
    if (Number(sh.envio_tentativas ?? 0) >= 10 || Date.now() - Date.parse(String(sh.envio_em ?? sh.em ?? 0)) < 30 * 60_000) continue;
    if (!executar) { res.push({ pedido: n.pedido_ref, resultado: "tentaria_confirmar_envio" }); continue; }
    try {
      cEnvio ??= await shopeeCtx(BUMI_SHOP);
      const par = await shopeeGet(cEnvio, "/api/v2/logistics/get_shipping_parameter", { order_sn: n.pedido_ref });
      const coleta = par?.error ? null : escolherColetaShopee(par);
      let envio = String(sh.envio);
      if (coleta) {
        const so = await shopeePost(cEnvio, "/api/v2/logistics/ship_order", { order_sn: n.pedido_ref, pickup: coleta });
        envio = so?.error ? `confirmação recusada: ${so.error} ${so.message ?? ""}`.trim() : "envio confirmado";
      } else if (par?.error && /not eligible|already|package/i.test(`${par.error} ${par.message ?? ""}`)) envio = "já agendado pela Shopee";
      const tent = Number(sh.envio_tentativas ?? 0) + 1;
      await db.from("nfe_emissao").update({ dados: { ...(n.dados ?? {}), shopee: { ...sh, envio, envio_tentativas: tent, envio_em: new Date().toISOString() } }, atualizado_em: new Date().toISOString() }).eq("id", n.id);
      await db.from("debug_fulfillment").insert({ modulo: "nfe-shopee-nota", etapa: n.pedido_ref, status_http: envio === "envio confirmado" ? 200 : 409, resultado: { so_envio: true, envio, tentativa: tent } });
      res.push({ pedido: n.pedido_ref, resultado: "envio_de_novo", detalhe: envio });
      if (/^sem coleta/.test(envio) && tent >= 10) problemas.push(`${n.pedido_ref}: nota aceita, mas a Shopee não ofereceu coleta em 10 tentativas — confirmar o envio no Seller Center`);
      if (/^confirmação recusada/.test(envio)) problemas.push(`${n.pedido_ref}: nota aceita, mas a Shopee recusou a confirmação do envio (${envio})`);
    } catch (e) { res.push({ pedido: n.pedido_ref, resultado: "erro_envio", detalhe: String((e as Error).message ?? e).slice(0, 200) }); }
  }
  // 3) candidatos — "aprovado" é decidido pela SHOPEE, não pelo Tiny (decisão do dono, 02/dez/2026):
  //    pedido PAGO (READY_TO_SHIP/PROCESSED), sem cancelamento em andamento e pago há 10 min ou mais, sem nota válida na Shopee.
  //    O Tiny entra só como fonte de nome/endereço e itens (a Shopee não entrega o endereço em texto aos nossos apps) e
  //    como trava contra nota em dobro (pedido já faturado ou com nota lá fica de fora). Sai quando a Shopee liberar os dados do comprador.
  const DEZ_MIN = 10 * 60_000;
  const desde = Math.max(Date.now() - 6 * 86400_000, Date.parse(String(eSvl.config?.auto_desde ?? "")) || 0);
  const { data: peds, error: ePeds } = await db.from("pedidos").select("id, status_pedido, opcao_envio, data_pedido").eq("shop_id", BUMI_SHOP).in("status_pedido", ["READY_TO_SHIP", "PROCESSED"])
    .gte("data_pedido", new Date(desde).toISOString()).lte("data_pedido", new Date(Date.now() - DEZ_MIN).toISOString()).order("data_pedido", { ascending: false }).limit(1000); // lê os mais NOVOS primeiro: com limite 300 em ordem crescente, os pedidos novos ficavam de fora quando a janela passava de 300
  if (ePeds) throw new Error("não li o espelho da Shopee: " + ePeds.message);
  const lista = ((peds ?? []) as any[]).reverse().filter((p) => !/full/i.test(String(p.opcao_envio ?? "")));
  const ids = lista.map((p) => String(p.id));
  const { data: feitas, error: eFeitas } = ids.length ? await db.from("nfe_emissao").select("pedido_ref, estado, tentativas").eq("emitente_id", eSvl.id).eq("ambiente", 1).in("pedido_ref", ids) : { data: [], error: null };
  if (eFeitas) throw new Error("não li as notas já emitidas: " + eFeitas.message); // sem saber o que já foi emitido, não emite nada
  const bloqueio = new Map(((feitas ?? []) as any[]).map((f) => [String(f.pedido_ref), f]));
  // quem já foi conferido ao vivo e pulado (nota já na Shopee, faturado no Tiny…): não confere de novo por 6 h
  const { data: pulados } = ids.length ? await db.from("debug_fulfillment").select("etapa, status_http, criado_em").eq("modulo", "nfe-auto-pulo").in("etapa", ids).gte("criado_em", new Date(Date.now() - 6 * 3600_000).toISOString()) : { data: [] };
  // 202 = só faltava o pedido no Tiny: não trava a nova conferência (o pedido pode chegar a qualquer momento), só evita repetir o aviso
  // 500 = erro passageiro (ex.: Tiny sem resposta, "Signal timed out"): trava só 30 min — antes o pedido ficava 6 h sem nota
  const pulou = new Set(((pulados ?? []) as any[]).filter((x) => Number(x.status_http) !== 202
    && (Number(x.status_http) !== 500 || Date.parse(String(x.criado_em)) > Date.now() - 30 * 60_000)).map((x) => String(x.etapa)));
  const semTinyAvisado = new Set(((pulados ?? []) as any[]).filter((x) => Number(x.status_http) === 202).map((x) => String(x.etapa)));
  const cands = lista.filter((p) => !pulou.has(String(p.id)))
    .filter((p) => { const f = bloqueio.get(String(p.id)); return !f || (f.estado === "rejeitada" && Number(f.tentativas ?? 0) < 3); }).slice(0, 50);
  const idsC = cands.map((p) => String(p.id));
  const { data: tiny, error: eTiny } = idsC.length ? await db.from("pedidos_tiny").select("numero_ecommerce, tiny_pedido_id").in("numero_ecommerce", idsC) : { data: [], error: null };
  if (eTiny) throw new Error("não li o espelho do Tiny: " + eTiny.message);
  const tinyDe = new Map(((tiny ?? []) as any[]).map((t) => [String(t.numero_ecommerce), t]));
  const c = await shopeeCtx(BUMI_SHOP);
  // situação AO VIVO de todos os candidatos numa chamada só (até 50)
  const det = idsC.length ? await shopeeGet(c, "/api/v2/order/get_order_detail", { order_sn_list: idsC.join(","), response_optional_fields: "invoice_data,order_status,pay_time" }) : { response: { order_list: [] } };
  if (det?.error) throw new Error("a Shopee não devolveu os pedidos: " + det.error + " " + (det.message ?? ""));
  const aoVivo = new Map(((det?.response?.order_list ?? []) as any[]).map((o) => [String(o.order_sn), o]));
  let feitos = 0;
  for (const cand of cands) {
    if (!tempo() || feitos >= MAX) break;
    const pedido = String(cand.id);
    try {
      const pular = async (motivo: string) => { res.push({ pedido, resultado: "pulado", detalhe: motivo }); if (executar) await db.from("debug_fulfillment").insert({ modulo: "nfe-auto-pulo", etapa: pedido, status_http: 204, resultado: { motivo } }); };
      // guarda 1 (Shopee, ao vivo): pago, sem cancelamento, pago há 10 min+, sem nota válida
      const o = aoVivo.get(pedido);
      if (!o) { res.push({ pedido, resultado: "erro_shopee", detalhe: "pedido não veio" }); continue; }
      if (!["READY_TO_SHIP", "PROCESSED"].includes(String(o.order_status))) { await pular(`status ${o.order_status} na Shopee`); continue; }
      // "valid" SEM número/chave = a Shopee não pede nota neste envio (Turbo): a nota sai do mesmo jeito, só não é enviada a ela
      const shopeeNaoPede = o.invoice_data?.status === "valid" && !o.invoice_data?.access_key && !o.invoice_data?.number;
      if (o.invoice_data?.status === "valid" && !shopeeNaoPede) { await pular(`a Shopee já tem a nota ${o.invoice_data.number}/${o.invoice_data.series_number}`); continue; }
      if (Number(o.pay_time ?? 0) > 0 && Number(o.pay_time) * 1000 > Date.now() - DEZ_MIN) { res.push({ pedido, resultado: "aguardando_10min" }); continue; }
      // dados do pedido: por enquanto do Tiny da Ottz (nome, endereço, itens)
      const t = tinyDe.get(pedido);
      if (!t?.tiny_pedido_id) {
        if (Date.parse(cand.data_pedido) < Date.now() - 2 * 3600_000) {
          res.push({ pedido, resultado: "pulado", detalhe: "pago há mais de 2 h e ainda sem pedido no Tiny" });
          if (!semTinyAvisado.has(pedido)) {
            if (executar) await db.from("debug_fulfillment").insert({ modulo: "nfe-auto-pulo", etapa: pedido, status_http: 202, resultado: { motivo: "pago há mais de 2 h e ainda sem pedido no Tiny (de onde vêm nome e endereço)" } });
            problemas.push(`${pedido}: pago há mais de 2 h e sem pedido no Tiny — não dá para montar a nota`);
          }
        }
        else res.push({ pedido, resultado: "aguardando_dados" });
        continue;
      }
      const g = await tinyGet("ottz", `/pedidos/${t.tiny_pedido_id}`);
      const p = g.corpo;
      if (g.http !== 200 || !p) { res.push({ pedido, resultado: "erro_tiny", detalhe: `HTTP ${g.http}` }); continue; }
      // trava contra nota em dobro: 1 = faturado pelo Tiny, 2 = cancelado; nota no pedido; canal/número diferentes
      const sit = String(p.situacao ?? "");
      if (["1", "2"].includes(sit)) { await pular(sit === "1" ? "já faturado pelo Tiny" : "cancelado no Tiny"); continue; }
      if (p.notaFiscal?.id && String(p.notaFiscal?.situacao ?? "") !== "3") { await pular("o pedido já tem nota no Tiny"); continue; }
      if (!/bumi/i.test(String(p.ecommerce?.nome ?? "")) || String(p.ecommerce?.numeroPedidoEcommerce ?? "").toUpperCase() !== pedido) { await pular("canal ou número da Shopee não conferem"); continue; }
      feitos++;
      const r = await emitirPedido("ottz", String(t.tiny_pedido_id), "svl", { confirmar: executar, criadoPor: "automatico", canal: "shopee_bumi" });
      const b = r.body as any;
      if (!executar) { res.push({ pedido, resultado: "emitiria", detalhe: { numero: b.numero, v_nf: b.v_nf, itens: b.itens, avisos: b.avisos, erro: b.erro } }); continue; }
      if (b.autorizada) {
        emitidas.push(`${pedido} → NF ${b.numero}/${b.serie} R$ ${Number(b.v_nf).toFixed(2)}`);
        const { data: nf } = await db.from("nfe_emissao").select("id, xml_path, dados").eq("emitente_id", eSvl!.id).eq("ambiente", 1).eq("pedido_ref", pedido).single();
        let s: Record<string, any> | null = null;
        if (shopeeNaoPede) {
          s = { ok: true, upload: "a Shopee não pede nota neste envio", status_nota: "valid", envio: "já agendado pela Shopee", tentativas: 1, em: new Date().toISOString() };
          await db.from("nfe_emissao").update({ dados: { ...((nf as any)?.dados ?? {}), shopee: s } }).eq("id", (nf as any).id);
        } else if (tempo()) s = await notaParaShopee(pedido, BUMI_SHOP, nf as any);
        res.push({ pedido, resultado: "emitida", numero: b.numero, shopee: s });
      } else if (b.incerto) { res.push({ pedido, resultado: "incerta", numero: b.numero }); }
      else { res.push({ pedido, resultado: "recusada", detalhe: `${b.cStat ?? ""} ${b.xMotivo ?? b.erro ?? ""}`.trim() }); problemas.push(`${pedido}: ${b.cStat ?? ""} ${b.xMotivo ?? b.erro ?? ""}`.trim()); }
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 300);
      res.push({ pedido, resultado: "erro", detalhe: msg }); problemas.push(`${pedido}: ${msg}`);
      if (executar) await db.from("debug_fulfillment").insert({ modulo: "nfe-auto-pulo", etapa: pedido, status_http: 500, resultado: { erro: msg } });
    }
  }
  // TikTok Shop da Bumi (18/dez/2026): mesma trava, depois da Shopee; erro aqui não derruba a parte da Shopee
  if (tempo()) {
    try { await rotinaTiktokBumi(executar, tempo, eSvl!.id, res, problemas); }
    catch (e) { res.push({ canal: "tiktok_bumi", resultado: "erro", detalhe: String((e as Error).message ?? e).slice(0, 200) }); }
  }
  if (executar && problemas.length) await avisarDiscordNfe("NF automática da Bumi: precisa de gente", problemas.map((x) => "• " + x), "aviso");
  return { ok: true, ligada, candidatos: cands.length, emitidas: emitidas.length, resultados: res };
}

// ---------- notas RECEBIDAS (emitidas contra a empresa) pela Receita: distribuição de DF-e + ciência da operação ----------
// Fila por empresa em nfe_dist_estado (último NSU). A Receita só devolve 90 dias e pede 1 h de espera quando não há nada
// novo (137), quando a fila acabou (ultNSU = maxNSU) ou quando o pedido foi indevido (656). Cada nota vira uma linha em
// nfe_recebidas; a ciência (210210) é registrada sozinha nas notas novas e, depois dela, a Receita manda o XML completo
// (procNFe), que vai ao bucket fiscal-xml (recebidas/AAAA-MM/<chave>.xml.gz).
async function soapBancoEnvelope(e: Emitente, url: string, envelope: string) {
  const c = abrirCert(e.apelido, e.cnpj);
  const { data, error } = await admin().rpc("nfe_sefaz_post", { p_url: url, p_content_type: "application/soap+xml; charset=utf-8", p_corpo: envelope, p_cert: c.certPem, p_key: c.keyPem });
  if (error) throw new Error(error.message);
  if (!data?.ok && data?.erro) throw new Error(data.erro);
  return { http: data.http as number, texto: String(data.texto ?? "") };
}
const UMA_HORA = 61 * 60_000;
async function gzipTexto(t: string) { return new Uint8Array(await new Response(new Blob([t]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()); }

/** Grava os documentos de uma página da distribuição. */
async function gravarDocsRecebidos(em: Emitente, docs: DocDist[], cont: Record<string, number>) {
  const db = admin(); const agora = new Date().toISOString();
  const notas: { d: DocDist; n: NotaRecebida }[] = []; const eventos: EventoRecebido[] = [];
  for (const d of docs) {
    const i = interpretarDoc(d);
    if (i?.nota?.chave) notas.push({ d, n: i.nota }); else if (i?.evento?.chave) eventos.push(i.evento); else cont.outros = (cont.outros ?? 0) + 1;
  }
  if (notas.length) {
    const { data: ja } = await db.from("nfe_recebidas").select("chave, completo, situacao").in("chave", notas.map((x) => x.n.chave));
    const existe = new Map((ja ?? []).map((r: any) => [r.chave, r]));
    for (const { d, n } of notas) {
      let xml_path: string | null = null;
      if (n.completo) {
        xml_path = `recebidas/${(n.dh_emi ?? agora).slice(0, 7)}/${n.chave}.xml.gz`;
        const { error: eUp } = await db.storage.from("fiscal-xml").upload(xml_path, new Blob([await gzipTexto(d.xml)], { type: "application/gzip" }), { upsert: true });
        if (eUp) { xml_path = null; cont.xml_erro = (cont.xml_erro ?? 0) + 1; } else cont.xml = (cont.xml ?? 0) + 1;
      }
      const velho: any = existe.get(n.chave);
      const base = { emit_doc: n.emit_doc, emit_nome: n.emit_nome, emit_ie: n.emit_ie, dh_emi: n.dh_emi, tp_nf: n.tp_nf, valor: n.valor, prot_autorizacao: n.prot, atualizado_em: agora };
      if (!velho) {
        await db.from("nfe_recebidas").insert({
          chave: n.chave, empresa: em.apelido, dest_cnpj: em.cnpj, ...base, situacao: n.situacao, nsu: d.nsu, completo: n.completo,
          ciencia_estado: n.completo || n.situacao !== "autorizada" ? "nao_precisa" : "pendente",
          xml_path, xml_em: xml_path ? agora : null,
        });
        cont.notas = (cont.notas ?? 0) + 1;
      } else if (n.completo && !velho.completo) {
        await db.from("nfe_recebidas").update({ ...base, completo: true, xml_path, xml_em: xml_path ? agora : null, nsu_xml: d.nsu }).eq("chave", n.chave);
        cont.completadas = (cont.completadas ?? 0) + 1;
      } else if (n.situacao !== "autorizada" && velho.situacao === "autorizada") {
        await db.from("nfe_recebidas").update({ situacao: n.situacao, atualizado_em: agora }).eq("chave", n.chave);
      }
    }
  }
  for (const ev of eventos) {
    cont.eventos = (cont.eventos ?? 0) + 1;
    if (ev.tp_evento === "110111") {
      await db.from("nfe_recebidas").update({ situacao: "cancelada", atualizado_em: agora }).eq("chave", ev.chave);
      await db.from("nfe_recebidas").update({ ciencia_estado: "nao_precisa" }).eq("chave", ev.chave).in("ciencia_estado", ["pendente", "erro", "incerto"]);
    } else if (["210200", "210210", "210220", "210240"].includes(ev.tp_evento)) {
      // manifestação já registrada (por nós ou por outro sistema, ex. o Tiny): a ciência não precisa ser mandada de novo
      await db.from("nfe_recebidas").update({ manifestacao: ev.tp_evento, manifestacao_em: ev.dh_evento, atualizado_em: agora }).eq("chave", ev.chave);
      await db.from("nfe_recebidas").update({ ciencia_estado: "ok", ciencia_protocolo: ev.prot, ciencia_em: ev.dh_evento })
        .eq("chave", ev.chave).in("ciencia_estado", ["pendente", "erro", "incerto", "enviando"]);
    }
  }
}

/** Lê a fila da Receita de uma empresa até acabar o tempo ou a Receita pedir para esperar. */
async function distEmpresa(st: any, inicio: number, orcamento: number) {
  const db = admin(); const em = await emitenteDe({ apelido: st.empresa });
  const cont: Record<string, number> = {}; let ult = Number(st.ult_nsu ?? 0); let paginas = 0;
  let cStat: string | null = null; let xMotivo: string | null = null; let proxima = new Date(Date.now() + UMA_HORA);
  try {
    while (Date.now() - inicio < orcamento) {
      const resp = await soapBancoEnvelope(em, DIST_URL, envelopeDist({ ambiente: 1, cUF: "35", cnpj: em.cnpj, ultNsu: ult }));
      const ret = await lerRetDist(resp.texto); paginas++; cStat = ret.cStat; xMotivo = ret.xMotivo;
      if (ret.cStat === "138") {
        await gravarDocsRecebidos(em, ret.docs, cont);
        ult = Math.max(ult, ret.ultNsu);
        await db.from("nfe_dist_estado").update({ ult_nsu: ult, max_nsu: ret.maxNsu, ultimo_cstat: cStat, ultimo_motivo: xMotivo, consultado_em: new Date().toISOString() }).eq("empresa", st.empresa);
        if (ret.ultNsu >= ret.maxNsu) { proxima = new Date(Date.now() + UMA_HORA); break; } // fila acabou: 1 h
        proxima = new Date(); continue; // ainda tem: próxima rodada pode seguir
      }
      if ((ret.cStat === "137" || ret.cStat === "656") && ret.ultNsu > ult) ult = ret.ultNsu;
      if (ret.cStat !== "137" && ret.cStat !== "656") proxima = new Date(Date.now() + 15 * 60_000);
      if (!ret.cStat) xMotivo = `resposta sem situação (HTTP ${resp.http}): ${resp.texto.slice(0, 200)}`;
      break;
    }
  } catch (e) {
    xMotivo = String((e as Error).message ?? e).slice(0, 300); cStat = "erro"; proxima = new Date(Date.now() + 15 * 60_000);
  }
  await db.from("nfe_dist_estado").update({ ult_nsu: ult, ultimo_cstat: cStat, ultimo_motivo: xMotivo, proxima_em: proxima.toISOString(), consultado_em: new Date().toISOString() }).eq("empresa", st.empresa);
  return { empresa: st.empresa, paginas, cStat, xMotivo, ult_nsu: ult, proxima_em: proxima.toISOString(), ...cont };
}

/** Registra a ciência da operação (210210) nas notas novas da empresa, até 20 por lote. Mandar de novo uma que já tem
 *  ciência só volta 573 (duplicidade) — por isso sem resposta ("incerto") pode ser tentada outra vez. */
async function cienciaEmpresa(empresa: string, max = 20) {
  const db = admin(); const em = await emitenteDe({ apelido: empresa }); const agora = new Date();
  const { data: fila } = await db.from("nfe_recebidas").select("chave, ciencia_tentativas")
    .eq("empresa", empresa).eq("situacao", "autorizada")
    .or(`ciencia_estado.eq.pendente,and(ciencia_estado.in.(erro,incerto),ciencia_tentativas.lt.3,atualizado_em.lt.${new Date(Date.now() - 3_600_000).toISOString()})`)
    .order("dh_emi", { ascending: true }).limit(Math.min(max, 20));
  if (!fila?.length) return { empresa, enviadas: 0 };
  const a = assinadorDe(em); const eventos: string[] = [];
  for (const f of fila) eventos.push((await eventoAssinado({ tipo: "ciencia", chave: f.chave, cnpj: em.cnpj, ambiente: 1 }, a)).evento);
  const chaves = fila.map((f: any) => f.chave);
  for (const f of fila) await db.from("nfe_recebidas").update({ ciencia_estado: "enviando", ciencia_tentativas: Number(f.ciencia_tentativas ?? 0) + 1, atualizado_em: agora.toISOString() }).eq("chave", f.chave);
  let ret: ReturnType<typeof lerRetEventos>;
  try {
    const r = await soapBanco(em, EVENTO_AN_URL, "NFeRecepcaoEvento4", "nfeRecepcaoEvento", loteEventos(eventos));
    ret = lerRetEventos(r.texto);
    if (!ret.eventos.length) throw new Error(`sem retorno dos eventos (${ret.cStat ?? "?"} ${ret.xMotivo ?? r.texto.slice(0, 200)})`);
  } catch (e) {
    await db.from("nfe_recebidas").update({ ciencia_estado: "incerto", ciencia_erro: String((e as Error).message ?? e).slice(0, 300) }).in("chave", chaves);
    return { empresa, enviadas: chaves.length, erro: String((e as Error).message ?? e).slice(0, 300) };
  }
  const res = { empresa, enviadas: chaves.length, ok: 0, erro: 0, motivos: [] as string[] };
  const vistos = new Set<string>();
  for (const ev of ret.eventos) {
    if (!ev.chave) continue; vistos.add(ev.chave);
    const certo = ev.cStat === "135" || ev.cStat === "136" || ev.cStat === "573";
    if (certo) { res.ok++; await db.from("nfe_recebidas").update({ ciencia_estado: "ok", ciencia_protocolo: ev.nProt, ciencia_em: ev.dh ?? agora.toISOString(), ciencia_erro: null }).eq("chave", ev.chave); }
    else {
      res.erro++; res.motivos.push(`${ev.cStat} ${ev.xMotivo}`);
      // nota cancelada/denegada ou empresa que não é a destinatária: ciência não cabe, não tentar de novo
      const definitivo = ["650", "651", "655", "690"].includes(String(ev.cStat)) || /cancelad|denegad|destinat/i.test(ev.xMotivo ?? "");
      await db.from("nfe_recebidas").update({ ciencia_estado: definitivo ? "nao_cabe" : "erro", ciencia_erro: `${ev.cStat} ${ev.xMotivo}`.slice(0, 300) }).eq("chave", ev.chave);
    }
  }
  const semResposta = chaves.filter((c: string) => !vistos.has(c));
  if (semResposta.length) await db.from("nfe_recebidas").update({ ciencia_estado: "incerto", ciencia_erro: "o lote não trouxe resposta desta nota" }).in("chave", semResposta);
  res.motivos = [...new Set(res.motivos)].slice(0, 5);
  return res;
}

/** Rotina do cron: ciência das pendentes e leitura da fila de cada empresa ligada. */
async function rotinaRecebidas(o: { empresa?: string | null; forcar?: boolean; so?: string | null }) {
  const inicio = Date.now(); const db = admin();
  const { data: estados, error } = await db.from("nfe_dist_estado").select("*").eq("ativo", true).order("empresa");
  if (error) throw new Error("não consegui ler nfe_dist_estado: " + error.message);
  const dist: unknown[] = []; const ciencia: unknown[] = [];
  for (const st of estados ?? []) {
    if (o.empresa && st.empresa !== o.empresa) continue;
    if (o.so !== "dist" && st.ciencia_auto) { try { ciencia.push(await cienciaEmpresa(st.empresa)); } catch (e) { ciencia.push({ empresa: st.empresa, erro: String((e as Error).message ?? e).slice(0, 300) }); } }
    if (o.so !== "ciencia" && (o.forcar || !st.proxima_em || Date.parse(st.proxima_em) <= Date.now()) && Date.now() - inicio < 30_000) {
      dist.push(await distEmpresa(st, Date.now(), 35_000 - (Date.now() - inicio)));
    }
  }
  return { ok: true, dist, ciencia, ms: Date.now() - inicio };
}

/** login de usuário com um módulo do app (tem_modulo). */
async function usuarioComModulo(req: Request, modulo: string): Promise<{ ok: boolean; id?: string; erro?: string; status?: number }> {
  const auth = req.headers.get("Authorization") ?? "";
  const usuario = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: quem } = await usuario.auth.getUser();
  if (!quem?.user) return { ok: false, erro: "faça login", status: 401 };
  const { data: pode } = await usuario.rpc("tem_modulo", { p_modulo: modulo });
  if (pode !== true) return { ok: false, erro: `sem permissão (módulo ${modulo})`, status: 403 };
  return { ok: true, id: quem.user.id };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const modulo = u.searchParams.get("modulo") ?? "cert-status";
  if (modulo === "cert-status") return json(certStatus(u.searchParams.get("emitente") ?? "acz"));
  if (modulo === "emitentes") {
    const db = admin();
    const { data: es } = await db.from("nfe_emitente").select("id, apelido, cnpj, razao_social, uf, crt, serie, proximo_numero, ambiente, ativo").order("id");
    const { data: ls } = await db.from("lojas").select("shop_id, nome, cnpj, ativa").neq("shop_id", 0);
    const emitentes = (es ?? []).map((e: any) => {
      const c = certStatus(e.apelido) as any;
      return { apelido: e.apelido, cnpj: e.cnpj, razao_social: e.razao_social, uf: e.uf, crt: e.crt, serie: e.serie, proximo_numero: e.proximo_numero, ambiente: e.ambiente === 1 ? "producao" : "testes", ativo: e.ativo,
        certificado: !c.tem_certificado || !c.tem_senha ? "não cadastrado" : !c.cnpj ? (c.erro ?? "não abriu") : c.cnpj !== e.cnpj ? `de outra empresa (${c.cnpj})` : c.dias_restantes < 0 ? "vencido" : "ok",
        certificado_vence: c.valido_ate ?? null, dias_restantes: c.dias_restantes ?? null,
        pronto: e.ativo && c.ok === true && c.cnpj === e.cnpj && e.uf === "SP" };
    });
    const lojas = (ls ?? []).filter((l: any) => l.ativa).map((l: any) => {
      const e = emitentes.find((x: any) => x.cnpj === String(l.cnpj ?? "").replace(/\D/g, ""));
      return { loja: l.nome, cnpj: l.cnpj, emitente: e?.apelido ?? null, pronto: !!e?.pronto, falta: !e ? "emitente não cadastrado" : e.pronto ? null : `certificado ${e.certificado}` };
    });
    return json({ emitentes, lojas });
  }
  if (modulo === "sefaz-status") {
    const amb = u.searchParams.get("ambiente") === "1" ? "1" : "2";
    try {
      const em = await emitenteDe({ apelido: u.searchParams.get("emitente") ?? "acz" });
      const corpo = `<consStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>${amb}</tpAmb><cUF>35</cUF><xServ>STATUS</xServ></consStatServ>`;
      const base = u.searchParams.get("svc") === "1" ? SVC_AN[amb] : SEFAZ_SP[amb];
      const r = u.searchParams.get("via") === "direto"
        ? await soap(em.apelido, base.status, "NFeStatusServico4", "nfeStatusServicoNF", corpo)
        : await soapBanco(em, base.status, "NFeStatusServico4", "nfeStatusServicoNF", corpo);
      return json({ ok: r.http === 200, ambiente: amb, http: r.http, cStat: tag(r.texto, "cStat"), xMotivo: tag(r.texto, "xMotivo"), dhRecbto: tag(r.texto, "dhRecbto"), tMed: tag(r.texto, "tMed"), cru: r.http === 200 ? undefined : r.texto.slice(0, 600) });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "teste-tiny") {
    // sonda de leitura do Tiny (pedido, produto): dados do cliente saem mascarados
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    const caminho = u.searchParams.get("caminho") ?? "";
    if (!/^\/(pedidos|produtos|notas|estoque)\/\d+$/.test(caminho) && !/^\/pedidos\?((cpfCnpj|dataInicial|dataFinal|numero|situacao|limit|offset)=[\w.\-]+&?)+$/.test(caminho)) return json({ erro: "caminho não permitido" }, 400);
    const r = await tinyGet(u.searchParams.get("conta") === "svl" ? "svl" : "ottz", caminho);
    return json({ http: r.http, corpo: mascarar(r.corpo) });
  }
  if (modulo === "consultar") {
    // situação da nota na SEFAZ pela chave (resolve envio sem resposta antes de qualquer reenvio)
    const servicoC = (req.headers.get("Authorization") ?? "") === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`;
    if (!servicoC && !(await ensaioOk(req)) && !(await tiktokBumiOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const chave = (u.searchParams.get("chave") ?? "").replace(/\D/g, ""); if (chave.length !== 44) return json({ erro: "informe a chave" }, 400);
      const amb = u.searchParams.get("ambiente") === "2" ? "2" : "1";
      const em = await emitenteDe({ cnpj: chave.slice(6, 20) });
      const r = await consultarChave(em, chave, amb);
      // nota "incerta" que a SEFAZ autorizou: junta o protocolo ao XML assinado guardado e fecha o registro
      let fechada: string | null = null;
      if (r.prot_cStat === "100" || r.prot_cStat === "150") {
        const db = admin();
        const { data: row } = await db.from("nfe_emissao").select("id, estado, criado_em, atualizado_em").eq("chave", chave).maybeSingle();
        if (row && row.estado !== "autorizada") {
          const aamm = String(row.atualizado_em ?? row.criado_em).slice(0, 7);
          const { data: arq } = await db.storage.from("fiscal-xml").download(`emitidas/${aamm}/${chave}-assinada.xml`);
          const nfe = arq ? await arq.text() : "";
          const nc = arq ? protocoloNaoConfere(r.prot, chave, nfe, amb) : null;
          if (nc) return json({ ok: false, erro: `o protocolo devolvido não confere com a nota guardada (${nc}); nada foi alterado` }, 409);
          if (arq) {
            const protNs = r.prot.startsWith("<protNFe xmlns") ? r.prot : r.prot.replace("<protNFe", `<protNFe xmlns="http://www.portalfiscal.inf.br/nfe"`);
            const proc = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">${nfe}${protNs}</nfeProc>`;
            const path = `emitidas/${aamm}/${chave}.xml`;
            await db.storage.from("fiscal-xml").upload(path, new Blob([proc], { type: "application/xml" }), { upsert: true });
            await db.from("nfe_emissao").update({ estado: "autorizada", c_stat: r.prot_cStat, x_motivo: "autorizada (confirmada pela consulta)", protocolo: r.nProt, xml_path: path, autorizada_em: new Date().toISOString(), atualizado_em: new Date().toISOString() }).eq("id", row.id);
            fechada = path;
          }
        }
      }
      return json({ ok: true, http: r.http, cStat: r.cStat, xMotivo: r.xMotivo, prot_cStat: r.prot_cStat, nProt: r.nProt, registro_fechado: fechada });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "emitir") {
    // EMISSÃO REAL (ambiente 1) a partir do pedido do Tiny. Sem confirmar=1 = só monta e mostra.
    // Uma nota por pedido (nfe_emissao único por emitente+ambiente+operação+pedido); resposta vazia = "incerto", nunca reenvia sozinho.
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const conta = u.searchParams.get("conta") === "svl" ? "svl" : "ottz";
      const id = (u.searchParams.get("tiny_pedido_id") ?? "").replace(/\D/g, "");
      if (!id) return json({ erro: "informe tiny_pedido_id" }, 400);
      const r = await emitirPedido(conta, id, u.searchParams.get("emitente") ?? (conta === "svl" ? "svl" : "acz"), { confirmar: u.searchParams.get("confirmar") === "1", criadoPor: "ensaio" });
      return json(r.body, r.status);
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "shopee-nota") {
    // nota emitida pelo APP (nfe_emissao autorizada do pedido) → sobe o XML à Shopee e confirma o envio UMA vez.
    // Sem confirmar=1 = só mostra (nota, situação da nota na Shopee e coleta oferecida).
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    const db = admin();
    try {
      const pedido = (u.searchParams.get("pedido") ?? "").trim().toUpperCase();
      if (!/^[0-9A-Z]{10,20}$/.test(pedido)) return json({ erro: "informe pedido" }, 400);
      const { data: ped } = await db.from("pedidos").select("id, shop_id, status_pedido").eq("id", pedido).maybeSingle();
      if (!ped || ![522186766, 759046323].includes(Number(ped.shop_id))) return json({ ok: false, erro: "pedido Shopee não encontrado no espelho" }, 404);
      const { data: nf } = await db.from("nfe_emissao").select("chave, numero, serie, estado, xml_path, emitente_id").eq("pedido_ref", pedido).eq("ambiente", 1).eq("estado", "autorizada").maybeSingle();
      if (!nf?.xml_path) return json({ ok: false, erro: "não há nota autorizada pelo app para este pedido" }, 404);
      const c = await shopeeCtx(Number(ped.shop_id));
      const par = await shopeeGet(c, "/api/v2/logistics/get_shipping_parameter", { order_sn: pedido });
      const coleta = par?.error ? null : escolherColetaShopee(par);
      if (u.searchParams.get("confirmar") !== "1") return json({ ok: true, previa: true, pedido, status: ped.status_pedido, nota: nf, parametros: par?.error ? `${par.error} ${par.message ?? ""}` : par?.response?.info_needed, coleta });
      const { data: arq, error } = await db.storage.from("fiscal-xml").download(nf.xml_path);
      if (error || !arq) return json({ ok: false, erro: "não li o XML da nota: " + (error?.message ?? "") }, 500);
      const fd = new FormData();
      fd.append("order_sn", pedido); fd.append("file_type", "4");
      fd.append("file", new Blob([await arq.text()], { type: "text/xml" }), `NFe-${pedido}.xml`);
      const up = await shopeeJson(await fetch((await shopeeUrl(c, "/api/v2/order/upload_invoice_doc")).toString(), { method: "POST", body: fd }));
      const det = await shopeeGet(c, "/api/v2/order/get_order_detail", { order_sn_list: pedido, response_optional_fields: "invoice_data" });
      const notaShopee = det?.response?.order_list?.[0]?.invoice_data ?? null;
      const r: Record<string, unknown> = { pedido, upload: up?.error ? `${up.error} ${up.message ?? ""}`.trim() : "ok", nota_na_shopee: notaShopee };
      if (up?.error || notaShopee?.status !== "valid") {
        await db.from("debug_fulfillment").insert({ modulo: "nfe-shopee-nota", etapa: pedido, status_http: 409, resultado: r });
        return json({ ok: false, erro: "a Shopee não validou a nota; o envio não foi confirmado", ...r });
      }
      if (!coleta) r.envio = { ok: false, detalhe: par?.error ? `${par.error} ${par.message ?? ""}`.trim() : "a Shopee não ofereceu coleta" };
      else {
        await new Promise((ok) => setTimeout(ok, 1500));
        const so = await shopeePost(c, "/api/v2/logistics/ship_order", { order_sn: pedido, pickup: coleta });
        r.envio = so?.error ? { ok: false, detalhe: `${so.error} ${so.message ?? ""}`.trim() } : { ok: true, detalhe: "envio confirmado", coleta };
      }
      await db.from("debug_fulfillment").insert({ modulo: "nfe-shopee-nota", etapa: pedido, status_http: (r.envio as any)?.ok ? 200 : 409, resultado: r });
      return json({ ok: !!(r.envio as any)?.ok, ...r });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "devolucao") {
    // Nota de DEVOLUÇÃO de uma venda com nota do sistema. Produção: só a rotina de devolução (devolucao-auto, chave de serviço).
    // POST JSON {pedido | chave_venda, motivo, confirmar, por}. Ensaio (chave de ensaio): &teste=1&numero=N[&enviar=1] = ambiente de testes, nada gravado.
    const servico = (req.headers.get("Authorization") ?? "") === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`;
    const ensaio = await ensaioOk(req);
    if (!servico && !ensaio) return json({ erro: "sem permissão" }, 401);
    try {
      const b: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      const pedido = String(b.pedido ?? u.searchParams.get("pedido") ?? "").trim(); const chaveVenda = String(b.chave_venda ?? u.searchParams.get("chave_venda") ?? "").replace(/\D/g, "");
      const motivo = String(b.motivo ?? u.searchParams.get("motivo") ?? "cancelado");
      if (!pedido && chaveVenda.length !== 44) return json({ erro: "informe o pedido ou a chave da nota de venda" }, 400);
      const teste = u.searchParams.get("teste") === "1" ? { numero: Number(u.searchParams.get("numero") ?? 0), enviar: u.searchParams.get("enviar") === "1",
        recorte: (u.searchParams.get("itens") ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => ({ sku: x.split(":")[0], qtd: Number(x.split(":")[1] ?? 1) })) } : null;
      if (teste && !teste.numero) return json({ erro: "no ensaio, informe o numero" }, 400);
      const confirmar = (b.confirmar === true || u.searchParams.get("confirmar") === "1") && servico; // emissão real: só a rotina
      const r = await emitirDevolucao({ pedido: pedido || undefined, chaveVenda: chaveVenda.length === 44 ? chaveVenda : undefined, motivo, confirmar, criadoPor: String(b.por ?? (servico ? "automatico" : "ensaio")), teste });
      return json(r.body, r.status);
    } catch (e) {
      const m = String((e as Error).message ?? e);
      if (m.startsWith("REVISAR_ITENS:")) return json({ ok: false, codigo: "revisar_itens", erro: m.slice(15).trim().slice(0, 400) }, 409);
      return json({ ok: false, codigo: "erro", erro: m.slice(0, 500) }, 500);
    }
  }
  if (modulo === "devolucao-compra") {
    // Nota de DEVOLUÇÃO DE COMPRA (saída ao fornecedor) espelhando uma nota de compra do espelho fiscal. POST JSON {chave, motivo, confirmar, por}.
    // Emissão real: só a chave de serviço com confirmar. Ensaio (chave de ensaio desta operação): &teste=1&numero=N[&enviar=1][&xml=1] = ambiente de testes, nada gravado.
    const servico = (req.headers.get("Authorization") ?? "") === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` || await devCompraEmitirOk(req);
    const ensaio = await devCompraTesteOk(req);
    if (!servico && !ensaio) return json({ erro: "sem permissão" }, 401);
    try {
      const b: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      const chave = String(b.chave ?? u.searchParams.get("chave") ?? "").replace(/\D/g, "");
      if (chave.length !== 44) return json({ erro: "informe a chave da nota de compra (44 dígitos)" }, 400);
      const motivo = String(b.motivo ?? u.searchParams.get("motivo") ?? "").trim() || undefined;
      const teste = u.searchParams.get("teste") === "1" || !servico ? { numero: Number(u.searchParams.get("numero") ?? 0), enviar: u.searchParams.get("enviar") === "1", xml: u.searchParams.get("xml") === "1", ref: u.searchParams.get("ref_teste") ?? undefined } : null;
      if (teste && !teste.numero) return json({ erro: "no ensaio, informe o numero" }, 400);
      const confirmar = (b.confirmar === true || u.searchParams.get("confirmar") === "1") && servico && !teste;
      const r = await emitirDevolucaoCompra({ chave, motivo, confirmar, criadoPor: String(b.por ?? (servico ? "servico" : "ensaio")), teste });
      return json(r.body, r.status);
    } catch (e) {
      const m = String((e as Error).message ?? e);
      if (m.startsWith("REVISAR_ITENS:")) return json({ ok: false, codigo: "revisar_itens", erro: m.slice(15).trim().slice(0, 400) }, 409);
      return json({ ok: false, codigo: "erro", erro: m.slice(0, 500) }, 500);
    }
  }
  if (modulo === "tiktok-bumi") {
    // ?pedido=<id do TikTok>[&confirmar=1]: nota pela SVL + XML ao TikTok. Sem confirmar = prévia (não emite nem grava).
    const confirmar = u.searchParams.get("confirmar") === "1";
    const servico = (req.headers.get("Authorization") ?? "") === `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` || await tiktokBumiOk(req);
    if (confirmar && !servico) return json({ erro: "sem permissão para emitir" }, 401);
    const pedido = (u.searchParams.get("pedido") ?? "").replace(/\D/g, "");
    if (!/^\d{15,22}$/.test(pedido)) return json({ erro: "informe pedido (número do TikTok)" }, 400);
    const corrigir = (u.searchParams.get("corrigir") ?? "").replace(/\D/g, "");
    try { return json(corrigir ? await tiktokBumiCorrigir(pedido, corrigir, confirmar) : await tiktokBumiPedido(pedido, confirmar)); }
    catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }, 500); }
  }
  if (modulo === "auto") {
    // Rotina automática (cron): nota pelo app para pedido APROVADO da Shopee Bumi. Só executa a regra fixa;
    // desligada por nfe_emitente.config.auto_ativo. &dry=1 = só mostra o que faria (não emite, não grava).
    try { return json(await rotinaAutoBumi(u.searchParams.get("dry") !== "1", Date.now())); }
    catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }, 500); }
  }
  if (modulo === "recebidas") {
    // Notas emitidas CONTRA a empresa, pela Receita (distribuição de DF-e) + ciência automática. Só executa a regra fixa
    // (cron). &empresa=acz|svl, &so=dist|ciencia, &forcar=1 ignora a espera de 1 h (cuidado: pedir antes da hora dá 656).
    try { return json(await rotinaRecebidas({ empresa: u.searchParams.get("empresa"), forcar: u.searchParams.get("forcar") === "1", so: u.searchParams.get("so") })); }
    catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }, 500); }
  }
  if (modulo === "arquivo") {
    // XML ou DANFE (PDF) de uma nota — para a aba Notas fiscais. Exige login com o módulo financeiro.
    // id=<uuid> = nota emitida pelo app (nfe_emissao); chave=<44 dígitos> = nota do Tiny guardada no espelho (fiscal_nfe).
    // financeiro (aba Notas fiscais) ou galpao (Compras › Notas de entrada)
    let quem = await usuarioComModulo(req, "financeiro");
    if (!quem.ok && quem.status === 403) quem = await usuarioComModulo(req, "galpao");
    if (!quem.ok) return json({ erro: quem.erro }, quem.status);
    try {
      const id = (u.searchParams.get("id") ?? "").trim(); const chave = (u.searchParams.get("chave") ?? "").replace(/\D/g, "");
      let xml = "", nome = "";
      if (/^[0-9a-f-]{36}$/i.test(id)) {
        const { data: nf } = await admin().from("nfe_emissao").select("chave, xml_path, numero, serie").eq("id", id).maybeSingle();
        if (!nf?.xml_path) return json({ erro: "nota sem XML autorizado" }, 404);
        const { data: arq, error } = await admin().storage.from("fiscal-xml").download(nf.xml_path);
        if (error || !arq) return json({ erro: "não li o XML" }, 500);
        xml = await arq.text(); nome = String(nf.chave ?? `${nf.serie}-${nf.numero}`);
      } else if (chave.length === 44) {
        const { data: nf } = await admin().from("fiscal_nfe").select("chave, xml_path").eq("chave", chave).maybeSingle();
        // nota recebida pela Receita (distribuição de DF-e): o XML completo chega depois da ciência
        const rec = nf?.xml_path ? null : (await admin().from("nfe_recebidas").select("xml_path").eq("chave", chave).maybeSingle()).data;
        const path = nf?.xml_path ?? rec?.xml_path;
        if (!path) return json({ erro: "o XML completo desta nota ainda não chegou (nem do Tiny nem da Receita)" }, 404);
        xml = await xmlDoBucket(path); nome = chave;
      } else return json({ erro: "informe o id ou a chave da nota" }, 400);
      if (u.searchParams.get("tipo") === "danfe") {
        const pdf = await gerarDanfe(xml);
        return new Response(pdf as unknown as BodyInit, { headers: { ...CORS, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="DANFE-${nome}.pdf"` } });
      }
      return new Response(xml, { headers: { ...CORS, "Content-Type": "application/xml", "Content-Disposition": `attachment; filename="${nome}.xml"` } });
    } catch (e) { return json({ erro: String((e as Error).message ?? e).slice(0, 300) }, 500); }
  }
  if (modulo === "cadastro-xml") {
    // Cadastro fiscal do produto SEM o Tiny: completa CEST, código de barras e código de barras da embalagem com o que saiu
    // na última nota de venda do SKU (produtos_fiscal.fonte = 'nota', chave_origem). Lote pequeno; pode rodar por cron.
    const db = admin(); const inicio = Date.now(); const max = Math.min(Number(u.searchParams.get("max") ?? 40) || 40, 120);
    try {
      const { data: fila, error } = await db.from("produtos_fiscal").select("sku, chave_origem, gtin").eq("fonte", "nota").is("bruto", null).not("chave_origem", "is", null).limit(max);
      if (error) return json({ ok: false, erro: error.message }, 500);
      const chaves = [...new Set(((fila ?? []) as any[]).map((f) => String(f.chave_origem)))];
      const { data: notas } = chaves.length ? await db.from("fiscal_nfe").select("chave, xml_path").in("chave", chaves) : { data: [] };
      const caminho = new Map(((notas ?? []) as any[]).map((n) => [String(n.chave), n.xml_path as string | null]));
      const cache = new Map<string, string>(); let feitos = 0, semXml = 0;
      for (const f of (fila ?? []) as any[]) {
        if (Date.now() - inicio > 22_000) break;
        const path = caminho.get(String(f.chave_origem));
        const marca: Record<string, unknown> = { lido_em: new Date().toISOString(), chave: f.chave_origem };
        const up: Record<string, unknown> = {};
        if (!path) { semXml++; marca.sem_xml = true; }
        else {
          let xml = cache.get(path); if (!xml) { xml = await xmlDoBucket(path); cache.set(path, xml); }
          const det = (xml.match(/<det [\s\S]*?<\/det>/g) ?? []).find((d) => tag(d, "cProd") === String(f.sku));
          if (det) {
            const ean = tag(det, "cEAN") ?? "", eanT = tag(det, "cEANTrib") ?? "", cest = tag(det, "CEST") ?? "";
            if (/^\d{8,14}$/.test(ean) && !f.gtin) up.gtin = ean;
            if (/^\d{8,14}$/.test(eanT) && eanT !== ean) up.gtin_embalagem = eanT;
            if (/^\d{7}$/.test(cest)) up.cest = cest;
            marca.achou = true;
          } else marca.achou = false;
        }
        await db.from("produtos_fiscal").update({ ...up, bruto: marca }).eq("sku", f.sku);
        feitos++;
      }
      const { count } = await db.from("produtos_fiscal").select("sku", { count: "exact", head: true }).eq("fonte", "nota").is("bruto", null);
      return json({ ok: true, feitos, sem_xml: semXml, faltam: count ?? null });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 300) }, 500); }
  }
  if (modulo === "cadastro-tiny-lote") {
    // Preenche do Tiny o cadastro fiscal dos produtos ATIVOS que ainda não têm (nunca saíram em nota). Só LÊ no Tiny e só
    // CRIA linha que não existe (nunca passa por cima). Lote por tempo (~1 produto por segundo); roda por cron à noite.
    // Produto que o Tiny não devolve entra com NCM vazio e situação "nao_achado" (aparece em "Com pendência") para não voltar à fila.
    const db = admin(); const inicio = Date.now();
    try {
      const { data: fila, error } = await db.from("view_fiscal_produtos").select("sku").eq("ativo", true).eq("sem_cadastro", true).order("sku").limit(Math.min(Math.max(Number(u.searchParams.get("max") ?? 40) || 40, 1), 40));
      if (error) return json({ ok: false, erro: error.message }, 500);
      const skus = ((fila ?? []) as any[]).map((x) => String(x.sku));
      const { data: ps } = skus.length ? await db.from("produtos").select("sku, id_tiny, nome").in("sku", skus) : { data: [] };
      let feitos = 0, naoAchados = 0; let parou: string | null = null;
      for (const p of (ps ?? []) as any[]) {
        if (Date.now() - inicio > 22_000) break;
        let linha: Record<string, unknown>;
        const g = p.id_tiny ? await tinyGet("ottz", `/produtos/${p.id_tiny}`) : { http: 404, corpo: null };
        if (g.http === 429 || g.http >= 500) { parou = `o Tiny respondeu ${g.http}`; break; } // limite do Tiny: para e continua na próxima rodada
        if (g.http === 200 && g.corpo) {
          const t = g.corpo;
          linha = { sku: p.sku, id_tiny: p.id_tiny, conta: "ottz", nome: t.descricao ?? p.nome, ncm: String(t.ncm ?? ""), origem: String(t.origem ?? ""), gtin: String(t.gtin ?? ""),
            gtin_embalagem: String(t.tributacao?.gtinEmbalagem ?? "") || null, unidade: String(t.unidade ?? ""), situacao: String(t.situacao ?? ""),
            peso_liquido: Number(t.dimensoes?.pesoLiquido ?? 0) || null, peso_bruto: Number(t.dimensoes?.pesoBruto ?? 0) || null,
            ipi_classe: String(t.tributacao?.classeIPI ?? "") || null, ipi_fixo: Number(t.tributacao?.valorIPIFixo ?? 0) || null,
            fonte: "tiny", bruto: { lido_em: new Date().toISOString(), do_tiny: true, lote: true }, atualizado_em: new Date().toISOString() };
        } else {
          naoAchados++;
          linha = { sku: p.sku, id_tiny: p.id_tiny ?? null, conta: "ottz", nome: p.nome, ncm: "", origem: "", situacao: "nao_achado", fonte: "tiny",
            bruto: { lido_em: new Date().toISOString(), erro: `o Tiny respondeu ${g.http}` }, atualizado_em: new Date().toISOString() };
        }
        const { error: eUp } = await db.from("produtos_fiscal").upsert(linha, { onConflict: "sku", ignoreDuplicates: true });
        if (eUp) { parou = eUp.message; break; }
        feitos++;
        await new Promise((ok) => setTimeout(ok, 350));
      }
      const { count } = await db.from("view_fiscal_produtos").select("sku", { count: "exact", head: true }).eq("ativo", true).eq("sem_cadastro", true);
      return json({ ok: true, feitos, nao_achados: naoAchados, faltam: count ?? null, parou });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 300) }, 500); }
  }
  if (modulo === "cadastro-tiny") {
    // Traz do Tiny o cadastro fiscal de UM produto (NCM, origem, códigos de barras, unidade, pesos). Só leitura no Tiny.
    // Para produto que nunca saiu em nota. Não passa por cima do que foi editado à mão no app, a menos que forcar=1.
    const quem = await usuarioComModulo(req, "financeiro");
    if (!quem.ok) return json({ erro: quem.erro }, quem.status);
    try {
      const sku = (u.searchParams.get("sku") ?? "").trim(); if (!sku) return json({ erro: "informe o sku" }, 400);
      const db = admin();
      const { data: p } = await db.from("produtos").select("sku, id_tiny, nome").eq("sku", sku).maybeSingle();
      if (!p?.id_tiny) return json({ ok: false, erro: "produto sem cadastro no Tiny" }, 404);
      const { data: atual } = await db.from("produtos_fiscal").select("fonte").eq("sku", sku).maybeSingle();
      if (atual?.fonte === "manual" && u.searchParams.get("forcar") !== "1") return json({ ok: false, erro: "este produto foi editado à mão no app; para trocar pelos dados do Tiny, confirme" }, 409);
      const g = await tinyGet("ottz", `/produtos/${p.id_tiny}`);
      if (g.http !== 200 || !g.corpo) return json({ ok: false, erro: `o Tiny não devolveu o produto (${g.http})` }, 502);
      const t = g.corpo;
      const linha = { sku, id_tiny: p.id_tiny, conta: "ottz", nome: t.descricao ?? p.nome, ncm: String(t.ncm ?? ""), origem: String(t.origem ?? ""), gtin: String(t.gtin ?? ""),
        gtin_embalagem: String(t.tributacao?.gtinEmbalagem ?? "") || null, unidade: String(t.unidade ?? ""), situacao: String(t.situacao ?? ""),
        peso_liquido: Number(t.dimensoes?.pesoLiquido ?? 0) || null, peso_bruto: Number(t.dimensoes?.pesoBruto ?? 0) || null,
        ipi_classe: String(t.tributacao?.classeIPI ?? "") || null, ipi_fixo: Number(t.tributacao?.valorIPIFixo ?? 0) || null,
        fonte: "tiny", bruto: { lido_em: new Date().toISOString(), do_tiny: true }, atualizado_em: new Date().toISOString() };
      const { error } = await db.from("produtos_fiscal").upsert(linha, { onConflict: "sku" });
      if (error) return json({ ok: false, erro: error.message }, 500);
      return json({ ok: true, produto: { sku, ncm: linha.ncm, origem: linha.origem, gtin: linha.gtin, unidade: linha.unidade } });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 300) }, 500); }
  }
  if (modulo === "teste-shopee") {
    // sonda só de leitura: o que a Shopee devolve de um pedido (para montar a nota sem o Tiny). Dados pessoais mascarados.
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const pedido = (u.searchParams.get("pedido") ?? "").trim().toUpperCase();
      const c = await shopeeCtx(u.searchParams.get("loja") === "ottz" ? 522186766 : BUMI_SHOP);
      const det = await shopeeGet(c, "/api/v2/order/get_order_detail", { order_sn_list: pedido,
        response_optional_fields: "buyer_user_id,buyer_username,estimated_shipping_fee,recipient_address,actual_shipping_fee,goods_to_declare,note,note_update_time,item_list,pay_time,dropshipper,dropshipper_phone,split_up,buyer_cancel_reason,cancel_by,cancel_reason,actual_shipping_fee_confirmed,buyer_cpf_id,fulfillment_flag,pickup_done_time,package_list,shipping_carrier,payment_method,total_amount,invoice_data,order_chargeable_weight_gram,return_request_due_date,edt" });
      const esc = await shopeeGet(c, "/api/v2/payment/get_escrow_detail", { order_sn: pedido });
      const inv = await shopeePost(c, "/api/v2/order/get_buyer_invoice_info", { queries: [{ order_sn: pedido }] });
      const doc = await shopeePost(c, "/api/v2/logistics/get_shipping_document_data_info", { order_sn: pedido, recipient_address_info: ["name","phone","full_address","town","district","city","state","region","zipcode"].map((key) => ({ key })) }).catch((e) => ({ erro: String(e) }));
      const tapa = (v: any, k = ""): any => {
        if (Array.isArray(v)) return v.map((x) => tapa(x, k));
        if (v && typeof v === "object") { const o: any = {}; for (const kk of Object.keys(v)) o[kk] = tapa(v[kk], kk); return o; }
        if (/^(name|phone|full_address|buyer_cpf_id|buyer_username|town|district|zipcode|buyer_user_id|dropshipper|dropshipper_phone|tax_id|address|email|phone_number|company_name|cpf|cnpj|street|number|complement|neighborhood|neighbourhood|zip|zip_code|postal_code|recipient_name|first_name|last_name|full_name|state_registration|tax_code|address_detail|detail_address)$/i.test(k) && v !== null && v !== "") return `***(${String(v).length}${/cpf|zipcode/i.test(k) ? `, só dígitos: ${/^\d+$/.test(String(v))}` : ""})`;
        return v;
      };
      return json({ pedido: tapa(det?.response?.order_list?.[0] ?? det), erro: det?.error ?? null, escrow: tapa(esc?.response ?? esc), invoice_info: tapa(inv), doc_info: tapa(doc) });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "teste-xml") {
    // leitura de uma nota do espelho fiscal (para copiar a estrutura): destinatário e entrega mascarados
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const chave = (u.searchParams.get("chave") ?? "").replace(/\D/g, "");
      if (chave.length !== 44) return json({ erro: "informe a chave (44 dígitos)" }, 400);
      const x = await xmlDoBucket(`nfe/20${chave.slice(2, 4)}-${chave.slice(4, 6)}/${chave}.xml.gz`);
      const f = folhas((lerXml(x).nfeProc?.NFe ?? lerXml(x).NFe).infNFe);
      for (const k of Object.keys(f)) if (/^(dest|entrega)\//.test(k) && !/(UF|indIEDest|cMun|xMun)$/.test(k)) f[k] = f[k].map((v) => "***" + v.length);
      return json({ ok: true, folhas: f });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "teste-pedido") {
    // monta a nota a partir do PEDIDO do Tiny (o que o emissor vai fazer em produção) e compara com a nota que o Tiny emitiu
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const id = (u.searchParams.get("tiny_pedido_id") ?? "").replace(/\D/g, ""); const numero = Number(u.searchParams.get("numero") ?? 0);
      if (!id || !numero) return json({ erro: "informe tiny_pedido_id e numero" }, 400);
      const m = await dadosDePedido(u.searchParams.get("conta") === "svl" ? "svl" : "ottz", id, numero);
      const r = await nfeAssinada(m.dados, assinadorDe(m.emitente));
      let dif: Record<string, unknown> | null = null;
      const chaveTiny = m.pedido?.notaFiscal?.chaveAcesso;
      if (chaveTiny) {
        const original = await xmlDoBucket(`nfe/20${chaveTiny.slice(2, 4)}-${chaveTiny.slice(4, 6)}/${chaveTiny}.xml.gz`).catch(() => null);
        if (original) {
          const a = folhas((lerXml(original).nfeProc?.NFe ?? lerXml(original).NFe).infNFe), b = folhas(lerXml(r.xml).NFe.infNFe); dif = {};
          const esperado = /^(ide\/(cNF|serie|nNF|dhEmi|dhSaiEnt|cDV|tpAmb|verProc)|dest\/xNome|infRespTec\/.*)$/;
          for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (esperado.test(k) || JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
            dif[k] = /^(dest|entrega)\//.test(k) ? { tiny: a[k] ? "***" + String(a[k]).length : null, nosso: b[k] ? "***" + String(b[k]).length : null, iguais_sem_caixa: JSON.stringify(a[k] ?? "").toLowerCase() === JSON.stringify(b[k] ?? "").toLowerCase() } : { tiny: a[k] ?? null, nosso: b[k] ?? null };
          }
        } else dif = { aviso: "o XML da nota do Tiny ainda não está no espelho" };
      }
      const xmlLote = lote(r.xml, String(Date.now()).slice(-12));
      const base = { ok: true, chave: r.chave, emitente: m.emitente.apelido, pedido: m.pedido?.ecommerce?.numeroPedidoEcommerce, chave_tiny: chaveTiny ?? null, avisos: m.avisos, v_nf: r.totais.vNF, diferencas: dif };
      if (u.searchParams.get("enviar") === "1") {
        const e = await soapBanco(m.emitente, SEFAZ_SP["2"].autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", xmlLote);
        const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
        return json({ ...base, enviado_pelo_banco: true, http: e.http, cStat: tag(prot, "cStat") ?? tag(e.texto, "cStat"), xMotivo: tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"), nProt: tag(prot, "nProt") });
      }
      return json(base);
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "teste-refazer") {
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const chave = (u.searchParams.get("chave") ?? "").replace(/\D/g, ""); const numero = Number(u.searchParams.get("numero") ?? 0);
      if (chave.length !== 44 || !numero) return json({ erro: "informe chave (44 dígitos) e numero" }, 400);
      const original = await xmlDoBucket(`nfe/20${chave.slice(2, 4)}-${chave.slice(4, 6)}/${chave}.xml.gz`);
      const infO = (lerXml(original).nfeProc?.NFe ?? lerXml(original).NFe).infNFe;
      // quem emite = o CNPJ da nota original; sem emitente cadastrado ou com certificado de outra empresa, recusa
      const em = await emitenteDe({ cnpj: infO.emit?.CNPJ });
      const dados = dadosDeXml(infO, em.serie, numero);
      const r = await nfeAssinada(dados, assinadorDe(em));
      const infN = lerXml(r.xml).NFe.infNFe;
      const a = folhas(infO), b = folhas(infN); const dif: Record<string, unknown> = {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) dif[k] = { tiny: a[k] ?? null, nosso: b[k] ?? null };
      const baseIbs = dados.itens.map((i) => ({ tiny: i.ibscbs?.vBC ?? null, formula: Math.round((i.vProd - (i.vDesc ?? 0) + (i.vFrete ?? 0) + (i.vOutro ?? 0) - (i.cstICMS === "00" ? i.vICMS ?? 0 : 0) - i.vPIS - i.vCOFINS - (i.difal?.vDifal ?? 0) - (i.difal?.vFCP ?? 0)) * 100) / 100 }));
      const xmlLote = lote(r.xml, String(Date.now()).slice(-12));
      if (u.searchParams.get("enviar") === "1") {
        const e = await soapBanco(em, SEFAZ_SP["2"].autorizacao, "NFeAutorizacao4", "nfeAutorizacaoLote", xmlLote);
        const prot = /<protNFe[\s\S]*<\/protNFe>/.exec(e.texto)?.[0] ?? "";
        return json({ ok: true, chave: r.chave, enviado_pelo_banco: true, http: e.http, lote_cStat: tag(e.texto, "cStat"), cStat: tag(prot, "cStat"), xMotivo: tag(prot, "xMotivo") ?? tag(e.texto, "xMotivo"), nProt: tag(prot, "nProt") });
      }
      return json({ ok: true, chave: r.chave, base_ibs: baseIbs, diferencas: dif, lote: xmlLote });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  if (modulo === "teste-evento") {
    if (!(await ensaioOk(req))) return json({ erro: "sem permissão" }, 401);
    try {
      const b = await req.json();
      const chave = String(b.chave ?? "").replace(/\D/g, "");
      if (chave.length !== 44) return json({ erro: "chave inválida" }, 400);
      const em = await emitenteDe({ cnpj: chave.slice(6, 20) });
      if (Number(chave.slice(22, 25)) !== em.serie) return json({ erro: `só notas da série ${em.serie} do emitente ${em.apelido}` }, 400);
      const r = await eventoAssinado({ tipo: b.tipo === "cce" ? "cce" : "cancelamento", chave, cnpj: em.cnpj, ambiente: 2, seq: Number(b.seq ?? 1), nProt: b.nProt, texto: String(b.texto ?? "") }, assinadorDe(em));
      return json({ ok: true, id: r.id, lote: r.lote });
    } catch (e) { return json({ ok: false, erro: String((e as Error).message ?? e).slice(0, 500) }); }
  }
  return json({ erro: "módulo desconhecido" }, 400);
});
