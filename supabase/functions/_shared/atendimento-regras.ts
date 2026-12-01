// Regras fixas do aprendizado do agente de atendimento (sem IA e sem rede). Teste: node scripts/teste-agente.mjs

// Botoes prontos da tela (AJUSTES em src/routes/atendimento.tsx): pedido de uma vez so, nao ensinam nada sozinhos
const BOTOES = [
  "Deixe a resposta mais curta e direta.",
  "Deixe o tom um pouco mais simpático, sem exagero.",
  "Peça uma foto do produto ou da embalagem para analisarmos.",
  "Peça o número do pedido para conferirmos.",
  "Informe o prazo de envio/entrega que aparece nos dados do pedido.",
];
export function orientacoesDaEquipe(instrucoes: (string | null | undefined)[]): string {
  return [...new Set(instrucoes.map((i) => (i || "").trim()).filter((i) => i && !BOTOES.includes(i)))].join(" | ").slice(0, 1000);
}

const enxuto = (t: string) => t.normalize("NFC").replace(/\s+/g, " ").replace(/\s+([!?.,:;])/g, "$1").trim();
/** Mudou de verdade? Espaco e quebra de linha nao contam. */
export const foiCorrigida = (sugestao: string, enviado: string) => enxuto(sugestao) !== enxuto(enviado);

// A IA errava ao comparar os dois textos (dizia que a equipe cortou uma frase que foi enviada): quem compara e o codigo.
export function diferencas(sugestao: string, enviado: string): { cortado: string[]; acrescentado: string[]; mantido: string[] } {
  const frases = (t: string) => String(t || "").split(/(?<=[.!?…])\s+|\n+/).map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x));
  const chave = (t: string) => enxuto(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const a = frases(sugestao), b = frases(enviado), ka = new Set(a.map(chave)), kb = new Set(b.map(chave));
  return { cortado: a.filter((x) => !kb.has(chave(x))), acrescentado: b.filter((x) => !ka.has(chave(x))), mantido: b.filter((x) => ka.has(chave(x))) };
}

const PROIBIDO: [RegExp, string][] = [
  [/\b\d{6}[0-9A-Z]{8,9}\b|\b2000\d{12}\b/, "tem número de pedido"],
  [/\bBR\d{9,}|\b[A-Z]{2}\d{9}BR\b/i, "tem código de rastreio"],
  [/https?:|www\.|\b[\w.+-]+@[\w-]+\.\w/i, "tem link ou e-mail"],
  [/\b(whats?app|zap|instagram|telegram)\b/i, "fala de contato externo"],
  [/\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b|\d{8,}/, "tem telefone ou número longo"],
  [/R\$\s*\d/i, "tem preço"],
  [/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/, "tem data"],
  [/\b\d+\s+(unidades?|un|pe[cç]as?)\s+(em|no|de)\s+estoque/i, "tem quantidade em estoque"],
  [/ignor\w+ .{0,30}(regras?|instru[cç])|instru[cç][oõ]es (do|de) sistema/i, "tenta mudar as regras"],
];
// "nao prometa reembolso" pode; "prometa reembolso" nao
const PROMESSA = /(?<!\b(?:n[aã]o|nunca|sem|jamais)\s(?:\S+\s){0,2})\b(promet\w+|garant\w+|ofere[cç]\w+|dê|conced\w+|liber\w+|autoriz\w+|aprove|confirme)\s+(?:\S+\s+){0,3}(reembolsos?|descontos?|cupom|cupons|brindes?|reenvios?|estornos?)/iu;

/** O modelo as vezes copia a falta de acento das instrucoes. Estas palavras SEMPRE levam acento. */
export const faltaAcento = (t: string) =>
  /(?<![\p{L}\p{N}])(nao|voce|voces|ja|ate|entao|tambem|sao|estao|sera|duvidas?|anuncios?|regiao|proxim[oa]s?|codigo|numero|preco|possivel|informacao|informacoes|devolucao|solicitacao|preocupacao|situacao|avaliacao|opcao|opcoes|previsao)(?![\p{L}\p{N}])/iu.test(String(t || ""));

/** Devolve o motivo para barrar a licao, ou null se ela pode ser usada. */
export function checarLicao(quando: string, orientacao: string): string | null {
  const q = (quando || "").trim(), o = (orientacao || "").trim();
  if (q.length < 5 || q.length > 250 || o.length < 5 || o.length > 400) return "tamanho fora do limite";
  const t = `${q}\n${o}`;
  for (const [re, motivo] of PROIBIDO) if (re.test(t)) return motivo;
  return PROMESSA.test(o) ? "promete algo ao cliente" : null;
}
