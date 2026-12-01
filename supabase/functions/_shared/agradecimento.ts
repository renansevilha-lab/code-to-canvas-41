// Quando o cliente so agradece ou encerra a conversa, a resposta sugerida e uma frase curta (texto do dono, 01/dez/2026).
// Usado pela shopee-chat e pela ml-chat. Teste: node scripts/teste-agradecimento.mjs
export const RESPOSTA_ENCERRAMENTO = "Imagina, qualquer dúvida só nos chamar! :)";

const EMOJI_BOM = /(?:❤|♥|💚|💙|💛|💜|🧡|🤍|🤎|🖤|💖|💗|💓|💕|💞|💝|💘|🫶|🥰|😍|😘|😊|☺|🙂|😀|😃|😄|😁|😆|😉|😻|😽|😸|😺|🥹|🤗|👍|👏|🙌|🙏|👌|🤝|✌|✨|🌹|🌸|🌷|🎉|🐱|🐈|🐶|🐕|🐾|[\u{1F3FB}-\u{1F3FF}]|[️‍])/gu;
const FORTE = /^(obrigad[oa]s?|obrigadinh[oa]|obrigadao|brigad[oa]|brigadinh[oa]|obg|obgd[oa]?|obgad[oa]|obrg|grat[oa]s?|gratidao|agradeco|agradecemos|agradecid[oa]|valeu|vlw|thanks)$/;
// fora de proposito: sim, nao, pode, quero, nada (resposta a uma pergunta nossa ou ironia)
const LEVE = /^(muito|muita|muitissimo|mto|mt|mtu|mtoo|ta|bom|boa|bem|tudo|td|dia|tarde|noite|eu|nos|que|quem|entao|ah|ahh|ok|okay|okk|blz|beleza|certo|perfeito|otimo|show|maravilha|legal|top|entendi|entendido|combinado|imagina|vou|fico|no|na|pela|pelo|por|de|a|o|as|os|e|atencao|carinho|atendimento|retorno|resposta|ajuda|informacao|informacoes|explicacao|aviso|equipe|pessoal|querid[oa]s?|deus|abencoe|vc|vcs|voce|voces|tb|tbm|tambem|desde|ja|abracos?|abs|bjs?|beijos?|ate|mais|logo|viu|mesmo|demais)$/;

const palavrasDe = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[.,!;:"'()\-]+/g, " ").split(/\s+/).filter(Boolean).map((w) => w.replace(/([a-z])\1{2,}/g, "$1"));

/** Texto que so agradece, em qualquer ordem ("obrigada, ta bom" = "ta bom, obrigada"). Palavra fora da lista = nao. */
export function textoSoAgradece(txt: string): boolean {
  const t = String(txt || "").trim();
  if (!t || t.length > 160 || /[?？]/.test(t)) return false;
  const limpo = t.replace(/[:;]-?\)+/g, " ").replace(/<3/g, " ").replace(EMOJI_BOM, " ");
  if (/\p{Extended_Pictographic}/u.test(limpo)) return false; // emoji triste, bravo etc.
  const w = palavrasDe(limpo);
  // "aguardo" so fecha a conversa sozinho; "aguardo retorno" ainda espera uma resposta nossa
  return w.some((x) => FORTE.test(x)) && w.every((x, i) => FORTE.test(x) || LEVE.test(x)
    || (/^aguard(o|ar|arei|ando)$/.test(x) && (i === w.length - 1 || FORTE.test(w[i + 1]))));
}

// O pos-compra pergunta "Oi, tudo bem?". So depois dele, o comeco "ola, td bem sim" responde ao cumprimento, nao a um assunto.
const CUMPRIMENTO = /^[\s,.!;:]*(?:oi+e?|ola+|opa|bom dia|boa tarde|boa noite|sim|gracas a deus|(?:(?:esta|ta|estou|to)\s+)?(?:tudo|td)\s+(?:certo|otimo|joia)|(?:(?:esta|ta|estou|to)\s+)?(?:(?:tudo|td)\s+)?(?:bem|bom)(?:\s*,?\s*(?:e\s+)?(?:com\s+)?(?:voces?|vcs?)(?![\p{L}\p{N}]))?(?:\s*[?？])?)(?![\p{L}\p{N}])/u;
/** Agradecimento que pode vir depois da resposta ao "tudo bem?" do pos-compra. Sem agradecimento de verdade = nao. */
export function agradeceAposPosCompra(txt: string): boolean {
  const t = String(txt || "").trim();
  if (textoSoAgradece(t)) return true;
  if (!t || t.length > 160) return false;
  let resto = t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  for (let antes = ""; antes !== resto;) { antes = resto; resto = resto.replace(CUMPRIMENTO, ""); }
  return textoSoAgradece(resto);
}

type Msg = { de: string; texto: string; anexo?: boolean };
/** Tudo o que o cliente mandou desde a ultima resposta de gente (a resposta automatica e o pos-compra nao respondem nada). */
export function falasPendentes(conversa: Msg[] | undefined): { texto: string; outroConteudo: boolean } {
  const falas: string[] = [];
  let outroConteudo = false;
  for (const m of [...(conversa || [])].reverse()) {
    if (m.de === "loja" || m.de === "loja (sistema)") break;
    if (m.de !== "cliente") continue;
    const t = String(m.texto || "").trim();
    if (m.anexo) outroConteudo = true;
    if (/^\[(pedido|figurinha)\b.*\]$/.test(t)) continue;
    if (/^\[.*\]$/.test(t)) outroConteudo = true; // foto, video, produto, devolucao: pede resposta
    else if (t) falas.unshift(t);
  }
  return { texto: falas.join("\n"), outroConteudo };
}

const POS_COMPRA = "loja (mensagem automatica pos-compra)";
/** Regra fixa, sem IA. */
export function conversaSoAgradece(conversa: Msg[] | undefined): boolean {
  const p = falasPendentes(conversa);
  if (p.outroConteudo) return false;
  if (textoSoAgradece(p.texto)) return true;
  // tudo o que esta pendente veio depois do pos-compra (o automatico "recebemos sua mensagem" no meio nao conta)
  const c = (conversa || []).filter((m) => m.de === "cliente" || m.de === "loja" || m.de === "loja (sistema)" || m.de === POS_COMPRA);
  let i = c.length - 1;
  while (i >= 0 && c[i].de === "cliente") i--;
  if (i < 0 || c[i].de !== POS_COMPRA) return false;
  return agradeceAposPosCompra(falasPendentes(c.slice(i)).texto) && !falasPendentes(c.slice(0, i)).texto;
}

const ASSUNTO = /\b(nao|mas|porem|so que|cancel\w*|reembols\w*|devol\w*|troca\w*|estorn\w*|dinheiro|problema\w*|defeito\w*|errad\w*|falt\w*|quebrad\w*|rasgad\w*|vaz\w*|atras\w*|demor\w*|urgen\w*|reclam\w*|procon|nunca|ainda|nada|quando|quero|queria|preciso|gostaria|aguard\w* (o |a |um |uma |seu |sua )?(retorno|resposta|contato))\b/;
/** A IA disse que o cliente so encerrou; so vale se nada no texto indicar assunto em aberto. */
export function podeEncerrar(conversa: Msg[] | undefined): boolean {
  const p = falasPendentes(conversa);
  if (p.outroConteudo || !p.texto || p.texto.length > 200 || /[?？]/.test(p.texto)) return false;
  if (/\p{Extended_Pictographic}/u.test(p.texto.replace(EMOJI_BOM, ""))) return false;
  return !ASSUNTO.test(palavrasDe(p.texto).join(" "));
}

export const REGRA_ENCERRAMENTO = `ENCERRAMENTO: preencha 'encerramento' primeiro. Use true so quando TUDO o que o cliente escreveu desde a ultima resposta de gente da loja for agradecimento, concordancia com o que a loja explicou ou despedida (ex.: "obrigada, ta bom", "ok, entendi", "recebi, obrigado"). Nesse caso o assunto anterior JA FOI RESPONDIDO: nao volte ao pedido, atraso, rastreio ou cancelamento. A resposta e EXATAMENTE "${RESPOSTA_ENCERRAMENTO}", sem cumprimento nem assinatura, e precisa_humano=false. Use false se houver pergunta, pedido, reclamacao, foto ou informacao nova; se ele estiver respondendo a uma pergunta da loja; se for ironia; ou se a loja ficou de verificar ou retornar algo e ainda nao retornou. Um "obrigada" no fim nao apaga uma pergunta feita antes.`;
