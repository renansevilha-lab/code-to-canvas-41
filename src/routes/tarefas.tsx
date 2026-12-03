// Tarefas: quadro pessoal ("Minhas") + quadro da empresa + concluídas (03/dez/2026).
// Toda a tela está em src/components/tarefas/QuadroTarefas.tsx; aqui só o endereço (aba, pessoa, grupo e tarefa
// aberta ficam na URL). Aberta a qualquer pessoa com login (módulo "livre"). Se a tela nova quebrar, aparece o
// quadro antigo do Fulfillment no lugar.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { QuadroTarefas, type AbaTarefas, type EstadoTarefas, type GrupoTarefas } from "@/components/tarefas/QuadroTarefas";
import { TarefasTab } from "@/components/fulfillment/TarefasTab";
import { ProtecaoPacking } from "@/components/fulfillment/ui/Packing";

type Busca = { aba?: AbaTarefas; p?: string; g?: GrupoTarefas; t?: string };
export const Route = createFileRoute("/tarefas")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    aba: s.aba === "empresa" || s.aba === "concluidas" ? s.aba : undefined,
    p: typeof s.p === "string" && s.p ? s.p : undefined,
    g: s.g === "area" || s.g === "nenhum" ? s.g : undefined,
    t: typeof s.t === "string" && s.t ? s.t : undefined,
  }),
  component: TarefasPage,
});

function TarefasPage() {
  const busca = Route.useSearch();
  const navigate = useNavigate({ from: "/tarefas" });
  const estado: EstadoTarefas = { aba: busca.aba ?? "minhas", p: busca.p, g: busca.g, t: busca.t };
  const muda = (p: Partial<EstadoTarefas>) =>
    void navigate({
      search: (s: Busca) => {
        const novo = { ...s, ...p };
        return { ...novo, aba: novo.aba === "minhas" ? undefined : novo.aba };
      },
      replace: true,
      resetScroll: false,
    });
  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-4 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-col gap-1">
        <h1 className="gz-title">Tarefas</h1>
        <span className="gz-nota">O que está com você e o que está aberto na empresa. Quem pede acompanha o andamento.</span>
      </div>
      <ProtecaoPacking antigo={<TarefasTab ativo />}>
        <QuadroTarefas estado={estado} muda={muda} />
      </ProtecaoPacking>
    </div>
  );
}
