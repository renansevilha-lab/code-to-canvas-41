import { Loader2 } from "lucide-react";
import { SITUACAO, type Situacao } from "./dados";

export function Carregando({ texto }: { texto: string }) {
  return <p style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--pm-t3)" }}><Loader2 className="h-4 w-4 animate-spin" />{texto}</p>;
}
export function Erro({ texto }: { texto: string }) {
  return <p style={{ color: "var(--pm-r)" }}>{texto}</p>;
}
export function Status({ cor, children }: { cor: string; children: React.ReactNode }) {
  return <span className="gz-status"><i style={{ background: cor }} />{children}</span>;
}
export function TagSituacao({ s, extra }: { s: Situacao; extra?: string }) {
  const x = SITUACAO[s];
  return <Status cor={x.cor}>{x.rotulo}{extra ? ` · ${extra}` : ""}</Status>;
}
export function Avatar({ texto, tam = 32, ok }: { texto: string; tam?: number; ok?: boolean }) {
  const letra = (texto.replace(/^[^\p{L}\p{N}]+/u, "")[0] || "?").toUpperCase();
  return (
    <span aria-hidden="true" style={{ width: tam, height: tam, borderRadius: "50%", flex: "none", display: "grid", placeItems: "center", fontWeight: 600, fontSize: tam * 0.42,
      background: ok ? "var(--pm-gs)" : "var(--pm-as)", color: ok ? "var(--pm-g)" : "var(--pm-at)" }}>{letra}</span>
  );
}
export function Foto({ src, tam = 44 }: { src: string | null | undefined; tam?: number }) {
  return src
    ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: tam, height: tam, borderRadius: 8, objectFit: "cover", flex: "none", background: "var(--pm-s2)" }} />
    : <span aria-hidden="true" style={{ width: tam, height: tam, borderRadius: 8, flex: "none", background: "var(--pm-s2)" }} />;
}
export function Caixa({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <div style={{ border: "1px solid var(--pm-b)", borderRadius: 12, background: "var(--pm-s)", ...style }}>{children}</div>;
}
