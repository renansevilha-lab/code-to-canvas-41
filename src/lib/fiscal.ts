// Área fiscal: o que as quatro telas (Notas, Impostos, Produtos, Configuração) usam em comum.
import { toast } from "sonner";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";

export const EMPRESAS: { k: string; nome: string }[] = [
  { k: "acz", nome: "ACZ Pet" },
  { k: "svl", nome: "SVL (Bumi)" },
];
export const nomeEmpresa = (k: string | null | undefined) => EMPRESAS.find((e) => e.k === k)?.nome ?? (k ? k.toUpperCase() : "—");

export const ORIGEM_MERCADORIA: Record<string, string> = {
  "0": "0 · Nacional",
  "1": "1 · Estrangeira, importação direta",
  "2": "2 · Estrangeira, adquirida no mercado interno",
  "3": "3 · Nacional, importação entre 40% e 70%",
  "4": "4 · Nacional, processo produtivo básico",
  "5": "5 · Nacional, importação até 40%",
  "6": "6 · Estrangeira, importação direta, sem similar",
  "7": "7 · Estrangeira, mercado interno, sem similar",
  "8": "8 · Nacional, importação acima de 70%",
};

export const fmtNcm = (v: string | null | undefined) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d || "—";
};
export const fmtCnpj = (v: string | null | undefined) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : d;
};
export const dataHoraBR = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
/** data pura (AAAA-MM-DD) sem passar por fuso */
export const diaBR = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}` : "—");
export const hojeSP = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
export const diasAtras = (n: number) => {
  const [a, m, d] = hojeSP().split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d - n)).toISOString().slice(0, 10);
};

/** chama o emissor (edge function nfe-emissor) com a sessão de quem está logado */
export async function chamarEmissor(params: Record<string, string>): Promise<Response | null> {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    toast.error("Entre de novo para continuar");
    return null;
  }
  const q = new URLSearchParams(params).toString();
  return fetch(`${EXTERNAL_URL}/functions/v1/nfe-emissor?${q}`, { headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY } });
}

/** abre a DANFE (PDF) ou baixa o XML de uma nota: do sistema (id) ou do espelho do Tiny (chave) */
export async function abrirArquivoNota(nota: { origem: string; id: string; chave: string | null; numero: string }, tipo: "xml" | "danfe") {
  const ref: Record<string, string> = nota.origem === "sistema" ? { id: nota.id } : { chave: String(nota.chave ?? "") };
  const r = await chamarEmissor({ modulo: "arquivo", tipo, ...ref });
  if (!r) return;
  if (!r.ok) {
    const j = await r.json().catch(() => null);
    toast.error(j?.erro ?? `Não foi possível abrir (${r.status})`);
    return;
  }
  const url = URL.createObjectURL(await r.blob());
  if (tipo === "danfe") window.open(url, "_blank");
  else {
    const a = document.createElement("a");
    a.href = url;
    a.download = `${nota.chave ?? nota.numero}.xml`;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function paginasVisiveis(atual: number, total: number): (number | null)[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const s = new Set([1, total, atual - 1, atual, atual + 1].filter((n) => n >= 1 && n <= total));
  const l = [...s].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  l.forEach((n, i) => {
    if (i && n - l[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}
