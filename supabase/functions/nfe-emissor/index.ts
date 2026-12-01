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

Deno.serve((req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const modulo = u.searchParams.get("modulo") ?? "cert-status";
  if (modulo === "cert-status") return json(certStatus(u.searchParams.get("emitente") ?? "acz"));
  return json({ erro: "módulo desconhecido" }, 400);
});
