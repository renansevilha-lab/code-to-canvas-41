import { createFileRoute, redirect } from "@tanstack/react-router";

// A TV da expedição virou o painel "Expedição" de /monitor (10/dez/2026). Mantido para o endereço antigo.
export const Route = createFileRoute("/tv-expedicao")({
  beforeLoad: () => {
    throw redirect({ to: "/monitor", search: {} });
  },
});
