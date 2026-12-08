// Leitor de nota de serviço (NFS-e) em XML — formato da Prefeitura de São Paulo (<NFe> com
// <ChaveNFe>, <ValorServicos>, <Discriminacao>…). Sem dependências e sem DOM: roda no navegador
// e no Node (a carga inicial das notas da Flash usou este mesmo arquivo).
//
// A nota da Flash é uma compra de créditos de benefícios: o serviço da Flash (base do ISS) vem
// R$ 0,00 e o valor pago é o repasse. Nas notas antigas o total vinha em <ValorServicos>; nas
// novas vem em <ValorTotalRecebido>. O texto da discriminação é a fonte que serve às duas.

export interface NfseLida {
  numero: string;
  codigo_verificacao: string | null;
  chave_nacional: string | null;
  emitida_em: string; // hora de Brasília, sem fuso (como a prefeitura manda)
  situacao: "normal" | "cancelada";
  prestador_cnpj: string;
  prestador_nome: string;
  prestador_im: string | null;
  tomador_cnpj: string;
  municipio: string | null;
  valor_total: number;
  valor_servicos: number;
  valor_repasse: number;
  iss: number;
  aliquota: number | null;
  iss_retido: boolean | null;
  codigo_servico: string | null;
  discriminacao: string | null;
  detalhe: { resumo: string; beneficios?: Array<{ tipo: string; valor: number; depositos: number }> } | null;
  link: string | null;
}

const tag = (x: string, n: string): string | null => {
  const m = x.match(new RegExp("<" + n + "(?:\\s[^>]*)?>([^]*?)</" + n + ">"));
  return m ? desfazEntidades(m[1].trim()) : null;
};
const desfazEntidades = (s: string) =>
  s.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const numXml = (s: string | null): number | null => (s == null || s === "" || Number.isNaN(Number(s)) ? null : Number(s));
/** "1.024,30" → 1024.3 */
const reais = (s: string | undefined): number | null => {
  if (!s) return null;
  const n = Number(s.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const brl = (n: number) => n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Lê um XML de NFS-e. Devolve null se o arquivo não parece uma nota de serviço de São Paulo. */
export function lerNfseXml(xml: string): NfseLida | null {
  const numero = tag(xml, "NumeroNFe");
  const emitida = tag(xml, "DataEmissaoNFe");
  const prestador = (xml.match(/<CPFCNPJPrestador>\s*<(?:CNPJ|CPF)>(\d+)/) ?? [])[1];
  const tomador = (xml.match(/<CPFCNPJTomador>\s*<(?:CNPJ|CPF)>(\d+)/) ?? [])[1];
  if (!numero || !emitida || !prestador) return null;

  const disc = (tag(xml, "Discriminacao") ?? "").replace(/\s+/g, " ").trim() || null;
  const vServ = numXml(tag(xml, "ValorServicos")) ?? 0;
  const vReceb = numXml(tag(xml, "ValorTotalRecebido"));
  const vFinal = numXml(tag(xml, "ValorFinalCobrado"));
  let total = vReceb ?? vFinal ?? vServ;
  let servicos = vServ;
  let repasse = 0;
  let detalhe: NfseLida["detalhe"] = null;

  // Nota da Flash (e de quem mais usar o mesmo texto): o que é serviço e o que é repasse.
  const dTotal = reais((disc ?? "").match(/Valor Total - R\$ ?([\d.,]+)/i)?.[1]);
  const dServ = reais((disc ?? "").match(/Valor total de servi[cç]os Flash - R\$ ?([\d.,]+)/i)?.[1]);
  const dCred = reais((disc ?? "").match(/Compra de Cr[eé]ditos na Plataforma Flash - R\$ ?([\d.,]+)/i)?.[1]);
  if (dTotal != null && dServ != null) {
    total = dTotal;
    servicos = dServ;
    repasse = dCred ?? Math.max(0, dTotal - dServ);
    const beneficios = [...(disc ?? "").matchAll(/Compra de benef[ií]cios - ([^:]+): R\$ ?([\d.,]+) \((\d+) dep[oó]sitos?\)/gi)]
      .map((m) => ({ tipo: m[1].trim(), valor: reais(m[2]) ?? 0, depositos: Number(m[3]) }));
    const partes = beneficios.map((b) => `${b.tipo} R$ ${brl(b.valor)} (${b.depositos} ${b.depositos === 1 ? "depósito" : "depósitos"})`);
    detalhe = { resumo: `créditos de benefícios${partes.length ? ": " + partes.join(" + ") : ""}`, beneficios };
  } else if (disc) {
    detalhe = { resumo: disc.length > 90 ? disc.slice(0, 88).trimEnd() + "…" : disc };
  }

  const im = (xml.match(/<ChaveNFe>[^]*?<InscricaoPrestador>(\d+)/) ?? [])[1] ?? null;
  const cod = tag(xml, "CodigoVerificacao");
  const retido = tag(xml, "ISSRetido");
  return {
    numero,
    codigo_verificacao: cod,
    chave_nacional: tag(xml, "ChaveNotaNacional"),
    emitida_em: emitida,
    situacao: tag(xml, "StatusNFe") === "C" ? "cancelada" : "normal",
    prestador_cnpj: prestador,
    prestador_nome: tag(xml, "RazaoSocialPrestador") ?? prestador,
    prestador_im: im,
    tomador_cnpj: tomador ?? "",
    municipio: "São Paulo",
    valor_total: total,
    valor_servicos: servicos,
    valor_repasse: repasse,
    iss: numXml(tag(xml, "ValorISS")) ?? 0,
    aliquota: numXml(tag(xml, "AliquotaServicos")),
    iss_retido: retido == null ? null : retido === "true",
    codigo_servico: tag(xml, "CodigoServico"),
    discriminacao: disc,
    detalhe,
    link: im && cod ? `https://nfe.prefeitura.sp.gov.br/contribuinte/notaprint.aspx?inscricao=${im}&nf=${numero}&verificacao=${cod}` : null,
  };
}
