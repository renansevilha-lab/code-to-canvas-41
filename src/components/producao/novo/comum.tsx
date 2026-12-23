// Produção, layout novo (23/dez/2026, proposta aprovada pelo dono: https://claude.ai/artifact/Uc9PzXGDEjSwFfXS8rufB8).
// Peças comuns das áreas Hoje, Fila, Matéria-prima, Lotes e Fichas. Mesmos tokens --pm-* das outras telas.
import type { CSSProperties, ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import type { Lote } from "@/lib/producao";

export const secao: CSSProperties = {
  background: "var(--pm-s)", border: "1px solid var(--pm-bs)", borderRadius: 16, padding: 18, boxShadow: "var(--pm-sh)",
  display: "flex", flexDirection: "column", gap: 12, minWidth: 0,
};

export function Secao({ titulo, direita, children, style }: { titulo?: ReactNode; direita?: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <section style={{ ...secao, ...style }}>
      {(titulo || direita) && (
        <header style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, flex: 1, minWidth: 0 }}>{titulo}</h2>
          {direita}
        </header>
      )}
      {children}
    </section>
  );
}

export function Kpi({ rotulo, valor, unidade, sub, tom }: { rotulo: string; valor: ReactNode; unidade?: string; sub?: ReactNode; tom?: "r" | "a" | "g" }) {
  const cor = tom === "r" ? "var(--pm-r)" : tom === "a" ? "var(--pm-am)" : tom === "g" ? "var(--pm-g)" : "var(--pm-t)";
  return (
    <div style={{ background: "var(--pm-s)", border: "1px solid var(--pm-bs)", borderRadius: 14, padding: 16, minWidth: 0 }}>
      <div style={{ fontSize: 12.5, color: "var(--pm-t2)", fontWeight: 600 }}>{rotulo}</div>
      <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4, color: cor, letterSpacing: "-0.02em", fontVariantNumeric: "tabular-nums" }}>
        {valor}{unidade && <span style={{ fontSize: 14, color: "var(--pm-t3)", fontWeight: 600, marginLeft: 5 }}>{unidade}</span>}
      </div>
      {sub && <div style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>{sub}</div>}
    </div>
  );
}

/** Cartão de "Pede ação": título, explicação e o que fazer; tom = gravidade. */
export function CartaoAcao({ titulo, texto, acao, tom = "n", onClick }: {
  titulo: ReactNode; texto: ReactNode; acao: string; tom?: "r" | "a" | "n"; onClick?: () => void;
}) {
  const borda = tom === "r" ? "var(--pm-r)" : tom === "a" ? "var(--pm-am)" : "var(--pm-bc)";
  const fundo = tom === "r" ? "var(--pm-rs)" : tom === "a" ? "var(--pm-ams)" : "var(--pm-s)";
  const corAcao = tom === "r" ? "var(--pm-r)" : tom === "a" ? "var(--pm-am)" : "var(--pm-at)";
  return (
    <button type="button" onClick={onClick} className="pm-hv"
      style={{ textAlign: "left", display: "flex", flexDirection: "column", gap: 6, background: fundo, border: `1.5px solid ${borda}`, borderRadius: 14, padding: 14, color: "var(--pm-t)", cursor: onClick ? "pointer" : "default", font: "inherit" }}>
      <b style={{ fontSize: 14.5 }}>{titulo}</b>
      <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>{texto}</span>
      <span style={{ fontWeight: 700, color: corAcao, fontSize: 13 }}>{acao} ›</span>
    </button>
  );
}

export function Ponto({ tom }: { tom: "r" | "a" | "g" | "n" }) {
  const cor = tom === "r" ? "var(--pm-r)" : tom === "a" ? "var(--pm-am)" : tom === "g" ? "var(--pm-g)" : "var(--pm-t3)";
  return <span aria-hidden style={{ display: "inline-block", width: 9, height: 9, borderRadius: "50%", background: cor, marginRight: 6, flexShrink: 0 }} />;
}

export function Chip({ ativo, children, onClick }: { ativo?: boolean; children: ReactNode; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className={ativo ? undefined : "pm-hv"}
      style={{ padding: "7px 13px", borderRadius: 20, fontWeight: 650, fontSize: 13, cursor: "pointer", font: "inherit",
        border: ativo ? "1.5px solid var(--pm-a)" : "1.5px solid var(--pm-bc)", background: ativo ? "var(--pm-a)" : "var(--pm-s)", color: ativo ? "var(--pm-oa)" : "var(--pm-t)" }}>
      {children}
    </button>
  );
}

export function Foto({ src, lado = 40 }: { src?: string; lado?: number }) {
  return src ? (
    <img src={src} alt="" loading="lazy" width={lado} height={lado}
      onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
      style={{ width: lado, height: lado, objectFit: "cover", borderRadius: 9, border: "1px solid var(--pm-bs)", background: "#fff", flexShrink: 0 }} />
  ) : <div style={{ width: lado, height: lado, borderRadius: 9, background: "var(--pm-s2)", flexShrink: 0 }} />;
}

export const fmtDia = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : "—");
export const hojeISO = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
export const diaSP = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }) : "");

/** Sacos por hora de um lote encerrado: bons ÷ horas trabalhadas (início → fim, sem as paradas). A equipe costuma
 *  registrar o lote depois de pronto (abre e encerra em segundos): com menos de 10 min, não há ritmo. */
export function ritmoLote(l: Lote): number | null {
  const min = (l.minutos_total ?? 0) - (l.minutos_parados ?? 0);
  if (min < 10) return null;
  const bons = l.boas || l.envasados;
  return bons > 0 ? bons / (min / 60) : null;
}

/** "Farinha de mandioca BRANCA (JAJU) — média" → { material: "Mandioca BRANCA", grao: "média", origem: "JAJU" }. */
export function partesFarinha(nome: string | null) {
  if (!nome) return { material: "a classificar", grao: "", origem: "" };
  const [antes, depois] = nome.split(/\s+[—–]\s+|\s+-\s+(?=[^-]+$)/);
  const origem = antes.match(/\(([^)]+)\)/)?.[1] ?? "";
  const material = antes.replace(/\([^)]*\)/g, "").replace(/^farinha de\s+/i, "").replace(/\s+/g, " ").trim();
  return { material: material.charAt(0).toUpperCase() + material.slice(1), grao: (depois ?? "").trim(), origem };
}

/** Matéria-prima a caminho: ordens de compra SUG-MP-… aguardando entrega. */
export interface ChegandoMp { tiny_id: number; numero: string; data_prevista: string | null; itens: Array<{ descricao: string; quantidade: number }> }
export const useChegandoMp = () =>
  useQuery({
    queryKey: ["producao", "chegando-mp"],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("compras_ordens").select("tiny_id, numero, data_prevista")
        .ilike("numero", "SUG-MP%").eq("kanban_status", "aguardando").is("arquivada_em", null).order("data_prevista");
      if (error) throw new Error(error.message);
      const ordens = (data ?? []) as Array<{ tiny_id: number; numero: string; data_prevista: string | null }>;
      if (!ordens.length) return [] as ChegandoMp[];
      const { data: it, error: e2 } = await supabaseExternal.from("compra_ordem_itens").select("ordem_tiny_id, descricao, quantidade")
        .in("ordem_tiny_id", ordens.map((o) => o.tiny_id));
      if (e2) throw new Error(e2.message);
      const itens = (it ?? []) as Array<{ ordem_tiny_id: number; descricao: string; quantidade: number }>;
      return ordens.map((o) => ({ ...o, itens: itens.filter((i) => i.ordem_tiny_id === o.tiny_id).map((i) => ({ descricao: i.descricao, quantidade: Number(i.quantidade) })) }));
    },
  });

/** O que o Agente de Abastecimento pede para produzir (a mesma conta da tela /abastecimento). */
export interface AbastProduzir {
  sku: string; nome: string; curva: string; falta: number; sacos: number; urgencia: string; cobertura_dias: number | null;
  venda_dia: number; farinha: string | null; farinha_ok: boolean; embalagem: string | null; embalagem_ok: boolean;
  ordem_aberta: number | null; confiavel: boolean; galpao: number | null;
}
export const useAbastProduzir = () =>
  useQuery({
    queryKey: ["producao", "abast-produzir"],
    staleTime: 15 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("abast_relatorio_atual" as never);
      if (error) throw new Error(error.message);
      const r = data as unknown as { produzir?: AbastProduzir[]; gerado_em?: string } | null;
      return { itens: r?.produzir ?? [], gerado_em: r?.gerado_em ?? null };
    },
  });

export const kgCurto = (n: number) => (n >= 10_000 ? `${(n / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} t` : `${Math.round(n).toLocaleString("pt-BR")} kg`);
