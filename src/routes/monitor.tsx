import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { PainelExpedicao } from "@/components/monitor/PainelExpedicao";
import { PainelCompras } from "@/components/monitor/PainelCompras";
import { PainelFull } from "@/components/monitor/PainelFull";
import "@/components/monitor/monitor.css";

// ============================================================================
// Monitor (10/dez/2026, pedido do dono): tela cheia para a TV do galpão, sem menu (o __root tira
// o shell nesta rota), com três painéis — Expedição (relido a cada 15 s), Envios do Full (1 min) e Compras e recebimento
// (lido ao abrir; sem valores em R$). Aqui fica só a moldura: as abas, a tela cheia e a trava
// para a TV não apagar. Cada painel lê uma função do banco e só desenha.
// ============================================================================

type Busca = { painel?: "compras" | "full" };

export const Route = createFileRoute("/monitor")({
  validateSearch: (s: Record<string, unknown>): Busca => ({ painel: s.painel === "compras" || s.painel === "full" ? s.painel : undefined }),
  component: Monitor,
});

function Monitor() {
  const { painel } = Route.useSearch();
  const compras = painel === "compras";
  const full = painel === "full";

  useEffect(() => { document.title = compras ? "Monitor · Compras" : full ? "Monitor · Full" : "Monitor · Expedição"; }, [compras, full]);

  // a TV não pode apagar a tela sozinha (onde o navegador deixa)
  useEffect(() => {
    let trava: { release?: () => Promise<void> } | null = null;
    const pedir = async () => {
      try {
        const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock;
        if (wl && document.visibilityState === "visible") trava = await wl.request("screen");
      } catch { /* sem permissão: segue sem a trava */ }
    };
    void pedir();
    document.addEventListener("visibilitychange", pedir);
    return () => {
      document.removeEventListener("visibilitychange", pedir);
      void trava?.release?.();
    };
  }, []);

  // barra de comandos só aparece com o mouse mexendo
  const [comandos, setComandos] = useState(false);
  const some = useRef<number | null>(null);
  useEffect(() => {
    const mexeu = () => {
      setComandos(true);
      if (some.current) window.clearTimeout(some.current);
      some.current = window.setTimeout(() => setComandos(false), 3500);
    };
    window.addEventListener("mousemove", mexeu);
    window.addEventListener("touchstart", mexeu);
    return () => {
      window.removeEventListener("mousemove", mexeu);
      window.removeEventListener("touchstart", mexeu);
      if (some.current) window.clearTimeout(some.current);
    };
  }, []);
  function telaCheia() {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    } catch { /* o navegador não deixou */ }
  }

  const abas = (
    <nav className="tvx-abas" aria-label="Painéis do monitor">
      <Link to="/monitor" search={{}} resetScroll={false} aria-current={painel ? undefined : "page"}>Expedição</Link>
      <Link to="/monitor" search={{ painel: "full" }} resetScroll={false} aria-current={full ? "page" : undefined}>Envios do Full</Link>
      <Link to="/monitor" search={{ painel: "compras" }} resetScroll={false} aria-current={compras ? "page" : undefined}>Compras e recebimento</Link>
    </nav>
  );

  return (
    <div className="tvx">
      {compras ? <PainelCompras abas={abas} /> : full ? <PainelFull abas={abas} /> : <PainelExpedicao abas={abas} />}
      <div className={"tvx-comandos" + (comandos ? " visivel" : "")}>
        <button type="button" onClick={telaCheia}>Tela cheia</button>
        <Link to="/separacao">Sair do monitor</Link>
      </div>
    </div>
  );
}
