// Regra da desconexão por inatividade (pura, sem navegador): 2 horas parado a qualquer hora do dia, ou 1 hora
// fora do expediente (18h às 7h, hora de São Paulo). Ver useLogoutInatividade. Teste: node --experimental-strip-types scripts/teste-inatividade.mjs
export const MINUTOS_DIA = 120;
export const MINUTOS_FORA = 60;
const HORA_INICIO_FORA = 18;
const HORA_FIM_FORA = 7;

/** Hora cheia (0–23) em São Paulo (UTC−3, sem horário de verão desde 2019). */
const horaSP = (ms: number) => new Date(ms - 3 * 3600_000).getUTCHours();

export function foraDoExpediente(ms: number): boolean {
  const h = horaSP(ms);
  return h >= HORA_INICIO_FORA || h < HORA_FIM_FORA;
}

/**
 * Deve sair? Sim com 2 horas parado, ou quando a pessoa já tinha completado 1 hora parada em algum momento fora
 * do expediente entre a última atividade e agora (`soNoite` = vale só esta parte). Olha o intervalo inteiro, não só a hora de agora: quem fechou o navegador às 17h e
 * abre às 8h do dia seguinte passou a noite parado.
 */
export function deveSair(ultimaAtividade: number, agora: number, soNoite = false): boolean {
  if (!soNoite && agora - ultimaAtividade >= MINUTOS_DIA * 60_000) return true;
  const desde = ultimaAtividade + MINUTOS_FORA * 60_000;
  if (agora < desde) return false;
  if (agora - desde >= 12 * 3600_000) return true; // o expediente tem 11 h: 12 h sempre pegam um pedaço da noite
  for (let t = desde; t < agora; t += 10 * 60_000) if (foraDoExpediente(t)) return true;
  return foraDoExpediente(agora);
}
