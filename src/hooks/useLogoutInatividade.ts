import { useEffect, useRef } from "react";
import { deveSair } from "@/lib/inatividade";

// ============================================================================
// Logout por inatividade: 2 HORAS parado durante o dia, 1 HORA fora do expediente (18h às 7h, São Paulo).
//
// Pedido do dono (20/ago/2026): a sessão do Supabase se renova indefinidamente, então quem loga uma vez nunca
// mais é desconectado. De ago a dez só valia fora do expediente; em 28/dez/2026 ele pediu também de dia (2 h), porque
// a bancada divide computador e o que é feito fica no nome de quem está logado.
//
// 28/dez/2026: a última atividade passou a ficar guardada no navegador (por usuário), porque o contador só na
// memória da aba zerava ao fechar o navegador ou quando o computador dormia, e a pessoa seguia logada no dia
// seguinte. Guardada, ela também vale para todas as abas: uma aba esquecida não derruba quem está em outra.
// A regra mora em src/lib/inatividade.ts.
// ============================================================================

const INTERVALO_CHECAGEM_MS = 60_000;
const chave = (userId: string) => `sessao.ultimaAtividade.${userId}`;
/** Lido pela tela de login para explicar por que a pessoa caiu. */
export const CHAVE_SAIU_POR_INATIVIDADE = "sessao.saiuPorInatividade";

function ler(userId: string): number {
  try { return Number(localStorage.getItem(chave(userId))) || 0; } catch { return 0; }
}
function gravar(userId: string, ms: number) {
  try { localStorage.setItem(chave(userId), String(ms)); } catch { /* noop */ }
}

/**
 * @param userId  usuário logado; null = não faz nada (sem login, perfil ainda não lido ou login só da TV)
 * @param entrouEm  hora do login desta sessão: entrar de novo conta como atividade
 * @param soNoite  tela que fica ligada sem ninguém mexer (Monitor da TV): de dia não desconecta
 * @param sair  encerra a sessão SÓ neste navegador
 */
export function useLogoutInatividade(userId: string | null, entrouEm: string | undefined, soNoite: boolean, sair: () => Promise<unknown>) {
  const sairRef = useRef(sair);
  sairRef.current = sair;

  useEffect(() => {
    if (!userId) return;
    let saindo = false;
    const login = entrouEm ? Date.parse(entrouEm) || 0 : 0;
    // sem registro neste navegador (1º uso): começa a contar agora
    const guardado = ler(userId);
    let ultima = guardado ? Math.max(guardado, login) : Date.now();
    if (!guardado) gravar(userId, ultima);
    let gravadoEm = 0;

    // devolve true se a sessão venceu (e já mandou sair)
    const venceu = (): boolean => {
      if (saindo) return true;
      ultima = Math.max(ultima, ler(userId)); // atividade em outra aba também conta
      if (!deveSair(ultima, Date.now(), soNoite)) return false;
      saindo = true;
      try { localStorage.setItem(CHAVE_SAIU_POR_INATIVIDADE, "1"); } catch { /* noop */ }
      void sairRef.current().catch(() => { saindo = false; });
      return true;
    };

    // mousemove dispara centenas de vezes por segundo: 1x por segundo basta, e gravar 1x a cada 10 s
    let visto = 0;
    const marcar = () => {
      const agora = Date.now();
      if (agora - visto < 1000) return;
      visto = agora;
      // confere ANTES de contar como atividade: ao acordar o computador, o 1º movimento zeraria a noite parada
      if (venceu()) return;
      ultima = agora;
      if (agora - gravadoEm >= 10_000) { gravadoEm = agora; gravar(userId, agora); }
    };

    const eventos: Array<keyof WindowEventMap> = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "wheel", "focus"];
    if (venceu()) return;
    for (const ev of eventos) window.addEventListener(ev, marcar, { passive: true });
    const timer = window.setInterval(venceu, INTERVALO_CHECAGEM_MS);
    return () => {
      for (const ev of eventos) window.removeEventListener(ev, marcar);
      window.clearInterval(timer);
    };
  }, [userId, entrouEm, soNoite]);
}
