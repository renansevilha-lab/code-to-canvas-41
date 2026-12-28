import { useEffect, useRef, useState } from "react";
import { Camera, ChevronDown, Loader2, LogOut, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { lerAvatar, salvarAvatar, tirarAvatar } from "@/lib/avatar";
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

export function UsuarioLogado({ id, nome, email, administrador, avatarPath, onSair }: {
  id: string; nome: string | null; email: string; administrador: boolean; avatarPath: string | null; onSair: () => void;
}) {
  const bruto = (nome ?? "").trim() || email.split("@")[0] || "Usuário";
  const exibido = bruto.charAt(0).toUpperCase() + bruto.slice(1);
  const [caminho, setCaminho] = useState(avatarPath);
  const [foto, setFoto] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const arquivoRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let vivo = true;
    void lerAvatar(id, avatarPath).then((f) => { if (vivo && f) setFoto(f); }).catch(() => { /* fica a inicial */ });
    return () => { vivo = false; };
  }, [id, avatarPath]);

  async function trocarFoto(arquivo: File | undefined) {
    if (!arquivo || ocupado) return;
    setOcupado(true);
    try {
      const r = await salvarAvatar(id, arquivo, caminho);
      setCaminho(r.caminho);
      setFoto(r.dados);
      toast.success("Foto atualizada");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não consegui salvar a foto.");
    } finally { setOcupado(false); }
  }
  async function removerFoto() {
    if (!caminho || ocupado) return;
    setOcupado(true);
    try {
      await tirarAvatar(id, caminho);
      setCaminho(null);
      setFoto(null);
      toast.success("Foto removida");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não consegui tirar a foto.");
    } finally { setOcupado(false); }
  }

  const avatar = (tam: string) => ocupado ? (
    <span className={`flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground ${tam}`}><Loader2 className="h-4 w-4 animate-spin" /></span>
  ) : foto ? (
    <img src={foto} alt="" className={`shrink-0 rounded-full object-cover ${tam}`} />
  ) : (
    <span className={`flex shrink-0 items-center justify-center rounded-full font-bold ${tam}`} style={{ background: corDe(id), color: "#fff" }} aria-hidden>
      {exibido.charAt(0)}
    </span>
  );
  return (
    <>
    {/* fora do menu: o menu fecha ao escolher "Trocar foto" e levaria o campo junto */}
    <input
      ref={arquivoRef}
      type="file"
      accept="image/*"
      className="hidden"
      aria-label="Escolher a foto do usuário"
      onChange={(e) => { const a = e.target.files?.[0]; e.target.value = ""; void trocarFoto(a); }}
    />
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
        <DropdownMenuItem onSelect={() => arquivoRef.current?.click()} disabled={ocupado} className="gap-2.5 py-2 text-[13.5px] font-medium">
          <Camera className="h-4 w-4 shrink-0" /> {foto ? "Trocar foto" : "Colocar foto"}
        </DropdownMenuItem>
        {foto && (
          <DropdownMenuItem onSelect={() => void removerFoto()} disabled={ocupado} className="gap-2.5 py-2 text-[13.5px] font-medium">
            <Trash2 className="h-4 w-4 shrink-0" /> Tirar foto
          </DropdownMenuItem>
        )}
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
    </>
  );
}
