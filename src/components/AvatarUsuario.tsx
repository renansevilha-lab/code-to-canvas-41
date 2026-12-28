import { useEffect, useState } from "react";
import { EV_AVATAR_MUDOU, caminhoDoAvatar, lerAvatar } from "@/lib/avatar";

const CORES = ["#6E56CF", "#1D7A4F", "#B4540A", "#1F6FB2", "#B0306A", "#54616F"];
function corDe(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return CORES[h % CORES.length];
}

/** Foto redonda, ou a inicial na cor da pessoa. `tam` = classes de tamanho (ex.: "h-8 w-8 text-[14px]"). */
export function AvatarImagem({ id, nome, foto, tam }: { id: string; nome: string; foto: string | null; tam: string }) {
  if (foto) return <img src={foto} alt="" className={`shrink-0 rounded-full object-cover ${tam}`} />;
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-full font-bold ${tam}`} style={{ background: corDe(id), color: "#fff" }} aria-hidden>
      {(nome.trim().charAt(0) || "?").toUpperCase()}
    </span>
  );
}

/** Avatar de qualquer usuário, só pelo id: procura a foto na pasta dele. Troca sozinho se a foto mudar nesta aba. */
export function AvatarDe({ id, nome, tam }: { id: string; nome: string; tam: string }) {
  const [foto, setFoto] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    const ler = async () => {
      const f = await caminhoDoAvatar(id).then((c) => lerAvatar(id, c)).catch(() => null);
      if (vivo) setFoto(f);
    };
    void ler();
    const mudou = (e: Event) => { if ((e as CustomEvent<string>).detail === id) void ler(); };
    window.addEventListener(EV_AVATAR_MUDOU, mudou);
    return () => { vivo = false; window.removeEventListener(EV_AVATAR_MUDOU, mudou); };
  }, [id]);
  return <AvatarImagem id={id} nome={nome} foto={foto} tam={tam} />;
}
