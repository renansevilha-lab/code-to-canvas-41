import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { BarraAbas } from "@/components/separacao/ui/kit";
import { Painel } from "@/components/producao/Painel";
import { Entradas } from "@/components/producao/Entradas";
import { AbrirLote } from "@/components/producao/AbrirLote";
import { ChaoFabrica } from "@/components/producao/ChaoFabrica";
import { CustosPrecos } from "@/components/producao/custos/CustosPrecos";
import { BonusEquipe } from "@/components/producao/BonusEquipe";
import { MeuBonus } from "@/components/producao/MeuBonus";
import { usePerfil } from "@/hooks/usePerfil";
import { Botao, Entrada } from "@/components/producao/ui";
import { useOrdensProducao, useBigBags, type OrdemProducao } from "@/lib/producao";
import { Hoje, type AreaProducao } from "@/components/producao/novo/Hoje";
import { Fila } from "@/components/producao/novo/Fila";
import { MateriaPrima } from "@/components/producao/novo/MateriaPrima";
import { Lotes } from "@/components/producao/novo/Lotes";
import { ProtecaoPacking } from "@/components/fulfillment/ui/Packing";
import { hojeISO } from "@/components/producao/novo/comum";

// ============================================================================
// Produção (27/out/2026) — envase da areia Bumi (16581 grãos médios, 16678 grossa)
// a partir da farinha em big bag. 1 lote = 1 big bag. Regra toda no banco
// (docs/producao-mvp.sql): producao_abrir_lote / producao_encerrar_lote e as views
// view_producao_lote, view_producao_big_bag, view_producao_estoque.
// ?lote=<id> abre o chão de fábrica (tela do celular da bancada).
// ============================================================================

// 23/dez/2026: layout novo (proposta aprovada: https://claude.ai/artifact/Uc9PzXGDEjSwFfXS8rufB8) — áreas Hoje, Fila,
// Matéria-prima, Lotes e Fichas. "painel"/"entradas" são as abas do visual antigo (links antigos caem em Hoje/Matéria-prima).
// O visual antigo fica de reserva (localStorage producao.visual = "antigo", e a ProtecaoPacking se o novo quebrar).
type Aba = "hoje" | "fila" | "materia" | "lotes" | "fichas" | "painel" | "entradas" | "custos" | "bonus";
const ABAS: Aba[] = ["hoje", "fila", "materia", "lotes", "fichas", "painel", "entradas", "custos", "bonus"];
interface Busca { aba: Aba; lote?: number; q?: string }
const VISUAL = "producao.visual";

export const Route = createFileRoute("/producao")({
  validateSearch: (s: Record<string, unknown>): Busca => ({
    aba: ABAS.includes(s.aba as Aba) ? (s.aba as Aba) : "hoje",
    lote: Number(s.lote) > 0 ? Number(s.lote) : undefined,
    q: typeof s.q === "string" && s.q ? s.q : undefined,
  }),
  component: ProducaoPage,
});

function ProducaoPage() {
  const busca = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const [abrindo, setAbrindo] = useState(false);
  const [opInicial, setOpInicial] = useState<OrdemProducao | null>(null);
  const [rastreio, setRastreio] = useState("");
  // Custos e Preços: só módulo custos (ou todos). Sem acesso, a aba nem aparece e o link volta ao painel.
  const { temAcesso, perfil, loading: carregandoPerfil } = usePerfil();
  const podeCustos = temAcesso("custos");
  // Bônus da equipe: o administrador vê todos (BonusEquipe); o resto do galpão vê SÓ o próprio, escolhendo o nome e
  // digitando a senha (MeuBonus — o banco confere a senha e devolve só as linhas da pessoa)
  const adminBonus = !!perfil?.ativo && perfil.modulos.includes("todos");
  const podeBonus = !!perfil?.ativo && (adminBonus || temAcesso("galpao"));
  const [visual, setVisual] = useState<"novo" | "antigo">(() => {
    try { return localStorage.getItem(VISUAL) === "antigo" ? "antigo" : "novo"; } catch { return "novo"; }
  });
  const trocarVisual = (v: "novo" | "antigo") => {
    setVisual(v);
    try { localStorage.setItem(VISUAL, v); } catch { /* sem armazenamento */ }
    navigate({ search: (x: Busca) => ({ ...x, aba: v === "novo" ? "hoje" : "painel" }), replace: true });
  };
  const semAcesso = (busca.aba === "custos" && !podeCustos) || (busca.aba === "bonus" && !podeBonus);
  const inicial: Aba = visual === "novo" ? "hoje" : "painel";
  // no visual novo, as abas do antigo caem nas áreas equivalentes (e vice-versa)
  const traduz = (a: Aba): Aba => visual === "novo"
    ? (a === "painel" ? "hoje" : a === "entradas" ? "materia" : a)
    : (a === "hoje" || a === "fila" || a === "lotes" || a === "fichas" ? "painel" : a === "materia" ? "entradas" : a);
  const aba: Aba = semAcesso ? inicial : traduz(busca.aba);
  useEffect(() => {
    if (semAcesso && !carregandoPerfil) navigate({ search: (x: Busca) => ({ ...x, aba: inicial }), replace: true });
  }, [semAcesso, carregandoPerfil, navigate, inicial]);

  const ir = (b: Partial<Busca>) => navigate({ search: (s: Busca) => ({ ...s, ...b }), resetScroll: false });
  const irLote = (id: number | undefined) => navigate({ search: (s: Busca) => ({ ...s, lote: id }) });

  async function rastrear() {
    const q = rastreio.trim().toUpperCase();
    if (!q) return;
    const { data, error } = await supabaseExternal.from("producao_ordem" as never).select("id, codigo")
      .ilike("codigo", `%${q}%`).order("inicio_em", { ascending: false }).limit(1);
    const achado = (data as unknown as Array<{ id: number }> | null)?.[0];
    if (!error && !achado && visual === "novo") {
      // não é lote: pode ser o código de um big bag → lista os lotes que usaram ele
      const { data: b } = await supabaseExternal.from("producao_entrada").select("id").ilike("codigo", `%${q}%`).limit(1);
      if ((b ?? []).length) { setRastreio(""); return ir({ aba: "lotes", q }); }
    }
    if (error || !achado) return toast.error(error ? error.message : `Nenhum lote ou big bag com "${q}".`);
    setRastreio("");
    irLote(achado.id);
  }

  const abrirLote = (op: OrdemProducao | null) => { setOpInicial(op); setAbrindo(true); };
  const busca_ = (
    <div style={{ display: "flex", gap: 6 }}>
      <Entrada value={rastreio} onChange={(e) => setRastreio(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void rastrear(); }}
        placeholder={visual === "novo" ? "Código do lote ou do big bag" : "Código do lote (rastrear)"} style={{ width: 230 }} aria-label="Rastrear lote ou big bag" />
      <Botao onClick={rastrear}>Buscar</Botao>
    </div>
  );

  const antigo = (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Produção</h1>
        <div style={{ flex: 1 }} />
        {busca_}
        <Botao tom="fantasma" onClick={() => trocarVisual("novo")}>Usar o visual novo</Botao>
      </div>
      <BarraAbas
        ativa={aba === "hoje" || aba === "fila" || aba === "lotes" || aba === "fichas" ? "painel" : aba === "materia" ? "entradas" : aba}
        abas={[
          { id: "painel", nome: "Painel do dia", onClick: () => ir({ aba: "painel" }) },
          { id: "entradas", nome: "Entradas de matéria-prima", onClick: () => ir({ aba: "entradas" }) },
          ...(podeCustos ? [{ id: "custos", nome: "Custos e Preços", onClick: () => ir({ aba: "custos" }) }] : []),
          ...(podeBonus ? [{ id: "bonus", nome: "Bônus da equipe", onClick: () => ir({ aba: "bonus" }) }] : []),
        ]}
      />
      {aba === "custos" ? <CustosPrecos /> : aba === "bonus" ? (adminBonus ? <BonusEquipe /> : <MeuBonus />) : aba === "entradas" || aba === "materia"
        ? <Entradas />
        : <Painel onAbrirLote={() => abrirLote(null)} onIrLote={irLote} onIrEntradas={() => ir({ aba: "entradas" })} onProduzir={(op) => abrirLote(op)} />}
    </>
  );

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 14, color: "var(--pm-t)", fontSize: 13, paddingBottom: 40 }}>
      {busca.lote ? (
        <ChaoFabrica id={busca.lote} onVoltar={() => irLote(undefined)} />
      ) : visual === "antigo" ? antigo : (
        <ProtecaoPacking antigo={antigo}>
          <ProducaoNova aba={aba} ir={(a) => ir({ aba: a, q: undefined })} irLote={irLote} abrirLote={abrirLote} busca={busca_}
            podeCustos={podeCustos} podeBonus={podeBonus} adminBonus={adminBonus} q={busca.q} onVisualAntigo={() => trocarVisual("antigo")} />
        </ProtecaoPacking>
      )}
      <AbrirLote aberto={abrindo} op={opInicial} onFechar={() => setAbrindo(false)} onAberto={(id) => { setAbrindo(false); irLote(id); }} />
    </div>
  );
}

function ProducaoNova({ aba, ir, irLote, abrirLote, busca, podeCustos, podeBonus, adminBonus, q, onVisualAntigo }: {
  aba: Aba; ir: (a: Aba) => void; irLote: (id: number | undefined) => void; abrirLote: (op: OrdemProducao | null) => void;
  busca: React.ReactNode; podeCustos: boolean; podeBonus: boolean; adminBonus: boolean; q?: string; onVisualAntigo: () => void;
}) {
  const ops = useOrdensProducao(false);
  const bags = useBigBags();
  const hoje = hojeISO();
  const atrasadas = (ops.data ?? []).filter((o) => o.status === "aberta" && o.prazo && o.prazo < hoje && o.falta > 0).length;
  const semTipo = (bags.data ?? []).filter((b) => b.a_classificar && b.saldo_kg > 0).length;
  const area = (["hoje", "fila", "materia", "lotes", "fichas", "custos", "bonus"] as Aba[]).includes(aba) ? aba : "hoje";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 12 }}>
        <div style={{ flex: "1 1 260px" }}>
          <div style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>Operação › Produção</div>
          <h1 style={{ margin: "2px 0 0", fontSize: 26, fontWeight: 800, letterSpacing: "-0.02em" }}>Produção</h1>
        </div>
        {busca}
        <Botao tom="primario" onClick={() => abrirLote(null)} style={{ height: 38, padding: "0 18px" }}>Iniciar produção</Botao>
      </div>
      <BarraAbas
        ativa={area}
        abas={[
          { id: "hoje", nome: "Hoje", onClick: () => ir("hoje") },
          { id: "fila", nome: "Fila", n: atrasadas, onClick: () => ir("fila") },
          { id: "materia", nome: "Matéria-prima", n: semTipo, onClick: () => ir("materia") },
          { id: "lotes", nome: "Lotes", onClick: () => ir("lotes") },
          { id: "fichas", nome: "Produtos e fichas", onClick: () => ir("fichas") },
          ...(podeCustos ? [{ id: "custos", nome: "Custos e preços", onClick: () => ir("custos") }] : []),
          ...(podeBonus ? [{ id: "bonus", nome: "Bônus", onClick: () => ir("bonus") }] : []),
        ]}
      />
      {area === "hoje" && <Hoje onIr={(a: AreaProducao) => ir(a)} onIrLote={irLote} onProduzir={(op) => abrirLote(op)} onIniciar={() => abrirLote(null)} />}
      {area === "fila" && <Fila onProduzir={(op) => abrirLote(op)} onIrLote={irLote} />}
      {area === "materia" && <MateriaPrima />}
      {area === "lotes" && <Lotes key={q ?? ""} onIrLote={irLote} buscaInicial={q} />}
      {area === "fichas" && <Painel soFichas onAbrirLote={() => abrirLote(null)} onIrLote={irLote} onIrEntradas={() => ir("materia")} onProduzir={(op) => abrirLote(op)} />}
      {area === "custos" && <CustosPrecos />}
      {area === "bonus" && (adminBonus ? <BonusEquipe /> : <MeuBonus />)}
      <div style={{ textAlign: "right" }}>
        <button type="button" onClick={onVisualAntigo} style={{ border: 0, background: "none", color: "var(--pm-t3)", fontSize: 12, cursor: "pointer", textDecoration: "underline" }}>usar o visual antigo</button>
      </div>
    </div>
  );
}
