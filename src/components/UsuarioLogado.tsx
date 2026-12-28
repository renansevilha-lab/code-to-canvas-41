import { ChevronDown, LogOut } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// Quem está usando o sistema neste computador (28/dez/2026, pedido do dono): nome sempre visível no topo, com uma
// cor fixa por pessoa, porque os computadores da bancada são compartilhados e o crédito do que é feito vai para o login.
const CORES = ["#6E56CF", "#1D7A4F", "#B4540A", "#1F6FB2", "#B0306A", "#54616F"];
function corDe(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return CORES[h % CORES.length];
}

export function UsuarioLogado({ id, nome, email, administrador, onSair }: {
  id: string; nome: string | null; email: string; administrador: boolean; onSair: () => void;
}) {
  const bruto = (nome ?? "").trim() || email.split("@")[0] || "Usuário";
  const exibido = bruto.charAt(0).toUpperCase() + bruto.slice(1);
  const avatar = (tam: string) => (
    <span className={`flex shrink-0 items-center justify-center rounded-full font-bold ${tam}`} style={{ background: corDe(id), color: "#fff" }} aria-hidden>
      {exibido.charAt(0)}
    </span>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Usuário logado: ${exibido}. Abrir opções`}
          title={`Logado como ${exibido} (${email})`}
          className="flex h-10 shrink-0 items-center gap-2 rounded-full border border-current/25 py-1 pl-1 pr-2.5 text-left"
        >
          {avatar("h-8 w-8 text-[14px]")}
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="max-w-[84px] truncate text-[13.5px] font-semibold md:max-w-[140px]">{exibido}</span>
            <span className="hidden text-[11px] opacity-75 md:block">{administrador ? "Administrador" : "Logado agora"}</span>
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <div className="flex items-center gap-3 px-2 py-2.5">
          {avatar("h-10 w-10 text-[17px]")}
          <div className="min-w-0">
            <div className="text-[11.5px] text-muted-foreground">Você está usando como</div>
            <div className="truncate text-[15px] font-semibold">{exibido}</div>
            <div className="truncate text-[12px] text-muted-foreground">{email}</div>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSair} className="gap-2.5 py-2">
          <LogOut className="h-4 w-4 shrink-0" />
          <span>
            <span className="block text-[13.5px] font-medium">Sair ou trocar de usuário</span>
            <span className="block text-[11.5px] text-muted-foreground">Não é você? Saia e entre com o seu login</span>
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
