// Decisões do dia em lista (11/dez/2026). Ver CLAUDE.md §5.24.
import { createFileRoute } from "@tanstack/react-router";

import { ListaDecisoes } from "@/components/decisoes/ListaDecisoes";

export const Route = createFileRoute("/decisoes")({ component: DecisoesPage });

function DecisoesPage() {
  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <ListaDecisoes />
    </div>
  );
}
