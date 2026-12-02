// Leitura de números digitados em pt-BR (01/dez/2026).
// Antes, os campos de orçamento tiravam todos os pontos: "60.50" virava 6050 e a meta "9.5" virava 95.
// Regra (a mesma do /metas): ponto só vale como milhar quando vem em grupos de 3 ("1.500,00");
// com 1 ou 2 casas depois dele ("60.50") é a vírgula dos centavos. Qualquer outra coisa = inválido (NaN).

/** Valor em reais: "60", "60,5", "60.50", "1.500", "1.500,00", "R$ 60,00". */
export function lerReaisBR(texto: string): number {
  const v = texto.replace(/R\$|\s/g, "");
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d{1,2})?$/.test(v)) return Number(v.replace(/\./g, "").replace(",", "."));
  if (/^\d+([.,]\d{1,2})?$/.test(v)) return Number(v.replace(",", "."));
  return NaN;
}

/** Número pequeno com até `casas` decimais, vírgula ou ponto (meta de ROAS): "9", "9,5", "9.5". */
export function lerDecimalBR(texto: string, casas = 1): number {
  const v = texto.replace(/\s/g, "");
  return new RegExp(`^\\d{1,4}([.,]\\d{1,${casas}})?$`).test(v) ? Number(v.replace(",", ".")) : NaN;
}

/** Orçamento por dia da Shopee: a Shopee recusa menos de R$ 15 (o 0 = sem limite ela aceita, a nossa função não). */
export const ORCAMENTO_MINIMO_SHOPEE = 15;
