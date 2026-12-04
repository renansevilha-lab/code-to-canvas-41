// Aba "Notas de entrada" (16/nov/2026, pedido do dono): espelha as notas de entrada
// do Tiny (compras_nf_entrada), sem as milhares de notas de frete da Shopee e do
// Mercado Livre, de transportadora e de retorno do Full (ignorar = true, marcadas
// pelo sync e pelo gatilho trg_compras_nf_marca_frete). Essas ficam numa lista
// "ocultas", só para conferir. Lê view_compras_notas_entrada.
//
// 04/dez/2026 (opção A, aprovada pelo dono): junta as notas emitidas CONTRA a ACZ e a SVL
// que o sistema lê direto da Receita (view_nfe_recebidas, nfe-emissor ?modulo=recebidas):
// coluna Origem (só na Receita · Tiny + Receita · só no Tiny), coluna Receita (ciência
// pendente → registrada → XML completo), filtro de origem e cartões "Pede ação". Nota que
// só está na Receita pode ser ligada a uma ordem ou marcada "não é compra" (gravado em
// nfe_recebidas). Sem a tabela (antes de ela existir) a aba funciona como antes.
import { Fragment, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL, formatNumber } from "@/lib/format";
import { abrirArquivoNota, chamarEmissor } from "@/lib/fiscal";
import { parseNfe } from "@/lib/nfe";
import { Spinner } from "@/components/separacao/ui/kit";
import { Copiavel } from "@/components/devolucoes/Copiavel";
import { type NotaEntrada, type OrdemQuadro, SIT_NF, diaHora, diaMes, fornecedorDe, hojeBRT, num, rotuloOrdem } from "./defs";
import { BotaoR, Busca, Pilulas, SeloR, cartaoR, mini, tnum } from "./pecas";

type Filtro = "todas" | "sem" | "ligadas" | "nao";
type Janela = "7" | "30" | "90" | "365";
type Origem = "toda" | "receita" | "semxml";
type Tom = "a" | "r" | "g" | "n" | "z";
const POR_PAGINA = 60;

const ROTULO_STATUS: Record<string, { nome: string; tom: Tom }> = {
  orcamento: { nome: "orçamento", tom: "n" },
  aguardando: { nome: "aguardando", tom: "a" },
  conferencia: { nome: "conferindo", tom: "a" },
  divergente: { nome: "divergência", tom: "r" },
  concluida: { nome: "recebida", tom: "g" },
  excluida: { nome: "ordem excluída", tom: "n" },
};
const EMPRESA: Record<string, string> = { acz: "ACZ Pet", svl: "SVL Store" };

/** Nota emitida contra a empresa, lida da Receita (view_nfe_recebidas). */
interface Recebida {
  chave: string;
  empresa: string;
  emit_doc: string | null;
  emit_nome: string | null;
  dh_emi: string | null;
  valor: number | null;
  situacao: "autorizada" | "denegada" | "cancelada";
  prot_autorizacao: string | null;
  completo: boolean;
  xml_em: string | null;
  ciencia_estado: string;
  ciencia_tentativas: number;
  ciencia_em: string | null;
  ciencia_erro: string | null;
  criado_em: string;
  ordem_tiny_id: number | null;
  nao_compra_em: string | null;
  nao_compra_por: string | null;
  nf_entrada_tiny_id: number | null;
  nf_entrada_ignorar: boolean | null;
}
const COLS_REC = "chave, empresa, emit_doc, emit_nome, dh_emi, valor, situacao, prot_autorizacao, completo, xml_em, ciencia_estado, ciencia_tentativas, ciencia_em, ciencia_erro, criado_em, ordem_tiny_id, nao_compra_em, nao_compra_por, nf_entrada_tiny_id, nf_entrada_ignorar";

type Linha =
  | { tipo: "tiny"; id: string; n: NotaEntrada; rec: Recebida | null }
  | { tipo: "rec"; id: string; rec: Recebida };

function desde(dias: number): string {
  const d = new Date(`${hojeBRT()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}
const semZeros = (n: string | null) => (n ?? "").replace(/^0+/, "") || "—";
const diaDe = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) : "");
const numeroDaChave = (c: string) => semZeros(c.slice(25, 34));
const serieDaChave = (c: string) => String(Number(c.slice(22, 25)));
const cnpjFmt = (d: string | null) => (d && d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d ?? "");
const errosDemais = (r: Recebida) => r.ciencia_estado === "erro" && r.ciencia_tentativas >= 3;

/** Selo da coluna "Receita". */
function seloReceita(r: Recebida): { nome: string; tom: Tom; title?: string } {
  if (r.situacao === "cancelada") return { nome: "cancelada", tom: "r", title: "O fornecedor cancelou a nota na Receita" };
  if (r.situacao === "denegada") return { nome: "denegada", tom: "r" };
  if (r.completo) return { nome: "XML completo", tom: "g" };
  if (r.ciencia_estado === "ok") return { nome: "ciência registrada", tom: "z", title: "O XML completo chega na próxima leitura da Receita" };
  if (r.ciencia_estado === "nao_cabe") return { nome: "ciência não cabe", tom: "n", title: r.ciencia_erro ?? undefined };
  if (errosDemais(r)) return { nome: "erro na ciência", tom: "r", title: r.ciencia_erro ?? undefined };
  return { nome: "ciência pendente", tom: "a", title: r.ciencia_erro ? `Última tentativa: ${r.ciencia_erro}` : "Vai sozinha na próxima rodada" };
}

export function NotasEntrada({ ordens, autor, onAbrirOrdem, onDarEntrada }: {
  ordens: OrdemQuadro[];
  autor: string | null;
  onAbrirOrdem: (tinyId: number) => void;
  onDarEntrada: () => void;
}) {
  const qc = useQueryClient();
  const [filtro, setFiltro] = useState<Filtro>("todas");
  const [origem, setOrigem] = useState<Origem>("toda");
  const [janela, setJanela] = useState<Janela>("30");
  const [busca, setBusca] = useState("");
  const [ocultas, setOcultas] = useState(false);
  const [aberta, setAberta] = useState<string | null>(null);
  const [ligando, setLigando] = useState<string | null>(null);
  const [limite, setLimite] = useState(POR_PAGINA);

  const de = desde(Number(janela));

  // Notas válidas da janela (poucas dezenas por mês) — filtro e busca no navegador.
  const notasQ = useQuery({
    queryKey: ["compras", "notas", de],
    queryFn: async (): Promise<NotaEntrada[]> => {
      const out: NotaEntrada[] = [];
      for (let ini = 0; ; ini += 1000) {
        const { data, error } = await supabaseExternal
          .from("view_compras_notas_entrada").select("*")
          .or("ignorar.eq.false,nao_compra_em.not.is.null")
          .gte("data_emissao", de)
          .order("data_emissao", { ascending: false }).order("tiny_id", { ascending: false })
          .range(ini, ini + 999);
        if (error) throw error;
        out.push(...((data ?? []) as NotaEntrada[]));
        if (!data || data.length < 1000) break;
      }
      return out;
    },
  });

  // Notas da Receita da janela, sem as de marketplace/frete. null = ainda não existe (antes da tabela ser criada).
  const recQ = useQuery({
    queryKey: ["compras", "notas-receita", de],
    queryFn: async (): Promise<Recebida[] | null> => {
      const out: Recebida[] = [];
      for (let ini = 0; ; ini += 1000) {
        const { data, error } = await supabaseExternal
          .from("view_nfe_recebidas").select(COLS_REC)
          .eq("de_marketplace", false)
          .gte("dh_emi", `${de}T00:00:00-03:00`)
          .order("dh_emi", { ascending: false })
          .range(ini, ini + 999);
        if (error) {
          if (/does not exist|schema cache|PGRST205|42P01/i.test(`${error.code} ${error.message}`)) return null;
          throw error;
        }
        out.push(...((data ?? []) as unknown as Recebida[]));
        if (!data || data.length < 1000) break;
      }
      return out;
    },
  });
  // Quando a Receita foi lida (só quem tem o módulo financeiro enxerga; os outros não veem a linha).
  const distQ = useQuery({
    queryKey: ["compras", "notas-receita-estado"],
    enabled: recQ.data != null,
    queryFn: async () => {
      const { data } = await supabaseExternal.from("nfe_dist_estado").select("empresa, consultado_em, proxima_em").order("empresa");
      return (data ?? []) as Array<{ empresa: string; consultado_em: string | null; proxima_em: string | null }>;
    },
  });

  // Ocultas (frete, transportadora, retorno do Full): só a contagem, e a lista quando pedida.
  const ocultasNQ = useQuery({
    queryKey: ["compras", "notas-ocultas-n"],
    staleTime: 10 * 60 * 1000,
    queryFn: async (): Promise<number> => {
      const { count, error } = await supabaseExternal
        .from("compras_nf_entrada").select("tiny_id", { count: "exact", head: true })
        .eq("ignorar", true).is("nao_compra_em", null);
      if (error) throw error;
      return count ?? 0;
    },
  });
  const ocultasQ = useQuery({
    queryKey: ["compras", "notas-ocultas", busca.trim()],
    enabled: ocultas,
    queryFn: async () => {
      let q = supabaseExternal.from("compras_nf_entrada")
        .select("tiny_id, numero, data_emissao, fornecedor_nome, valor")
        .eq("ignorar", true).is("nao_compra_em", null)
        .order("data_emissao", { ascending: false }).limit(100);
      const b = busca.trim();
      if (b) q = /^\d+$/.test(b) ? q.ilike("numero", `%${b}%`) : q.ilike("fornecedor_nome", `%${b}%`);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as Array<{ tiny_id: number; numero: string | null; data_emissao: string | null; fornecedor_nome: string | null; valor: number | null }>;
    },
  });

  const tinyAberta = aberta?.startsWith("t:") ? Number(aberta.slice(2)) : null;
  const itensQ = useQuery({
    queryKey: ["compras", "nota-itens", tinyAberta],
    enabled: tinyAberta != null,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("compras_nf_itens")
        .select("id_item, sku, descricao, quantidade, valor_unitario, valor_total")
        .eq("nf_tiny_id", tinyAberta as number).order("valor_total", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Array<{ id_item: number; sku: string | null; descricao: string | null; quantidade: number; valor_unitario: number | null; valor_total: number | null }>;
    },
  });
  // Itens de uma nota só da Receita: lidos do XML completo guardado pelo emissor.
  const recAberta = aberta?.startsWith("r:") ? aberta.slice(2) : null;
  const recAbertaCompleta = !!recAberta && !!recQ.data?.find((r) => r.chave === recAberta)?.completo;
  const itensXmlQ = useQuery({
    queryKey: ["compras", "nota-itens-xml", recAberta],
    enabled: recAbertaCompleta,
    staleTime: 30 * 60 * 1000,
    queryFn: async () => {
      const r = await chamarEmissor({ modulo: "arquivo", tipo: "xml", chave: recAberta as string });
      if (!r) return [];
      if (!r.ok) { const j = await r.json().catch(() => null); throw new Error(j?.erro ?? `erro ${r.status}`); }
      return parseNfe(await r.text()).itens;
    },
  });

  const todas = useMemo(() => notasQ.data ?? [], [notasQ.data]);
  const recebidas = useMemo(() => recQ.data ?? [], [recQ.data]);
  const temReceita = recQ.data != null;
  const ordemPorId = useMemo(() => new Map(ordens.map((o) => [o.tiny_id, o])), [ordens]);

  // Junta Tiny + Receita pela chave. "Só na Receita" = a Receita tem e o Tiny não (nem nas ocultas).
  const linhas = useMemo((): Linha[] => {
    const recPorChave = new Map(recebidas.map((r) => [r.chave, r]));
    const chavesTiny = new Set(todas.map((n) => n.chave_acesso).filter(Boolean) as string[]);
    const out: Linha[] = todas.map((n) => ({ tipo: "tiny", id: `t:${n.tiny_id}`, n, rec: n.chave_acesso ? recPorChave.get(n.chave_acesso) ?? null : null }));
    for (const r of recebidas) {
      if (r.nf_entrada_tiny_id != null || chavesTiny.has(r.chave)) continue;
      out.push({ tipo: "rec", id: `r:${r.chave}`, rec: r });
    }
    const dia = (l: Linha) => (l.tipo === "tiny" ? l.n.data_emissao ?? "" : diaDe(l.rec.dh_emi));
    return out.sort((a, b) => dia(b).localeCompare(dia(a)));
  }, [todas, recebidas]);

  const naoCompra = (l: Linha) => !!(l.tipo === "tiny" ? l.n.nao_compra_em : l.rec.nao_compra_em);
  const ordemDe = (l: Linha): number | null => (l.tipo === "tiny" ? l.n.ordem_tiny_id ?? l.rec?.ordem_tiny_id ?? null : l.rec.ordem_tiny_id);
  const semXml = (l: Linha) => !!l.rec && !l.rec.completo && l.rec.situacao === "autorizada";
  const passaOrigem = (l: Linha) => origem === "toda" || (origem === "receita" && l.tipo === "rec") || (origem === "semxml" && semXml(l));

  const vivasOrigem = linhas.filter(passaOrigem);
  const cont = {
    todas: vivasOrigem.filter((l) => !naoCompra(l)).length,
    sem: vivasOrigem.filter((l) => !naoCompra(l) && !ordemDe(l)).length,
    ligadas: vivasOrigem.filter((l) => !naoCompra(l) && !!ordemDe(l)).length,
    nao: vivasOrigem.filter((l) => naoCompra(l)).length,
  };
  const vivas = linhas.filter((l) => !naoCompra(l));
  const soReceita = vivas.filter((l) => l.tipo === "rec");
  const contOrigem = {
    receita: soReceita.length,
    receitaValor: soReceita.reduce((s, l) => s + num(l.rec?.valor), 0),
    semxml: vivas.filter(semXml).length,
    pendente: recebidas.filter((r) => r.situacao === "autorizada" && !r.completo && !errosDemais(r) && ["pendente", "enviando", "incerto", "erro"].includes(r.ciencia_estado)).length,
    erro: recebidas.filter((r) => r.situacao === "autorizada" && !r.completo && errosDemais(r)).length,
    maisAntiga: recebidas.filter((r) => r.ciencia_estado === "pendente").map((r) => r.criado_em).sort()[0] ?? null,
  };

  const q = busca.trim().toLowerCase();
  const lista = linhas.filter((l) => {
    if (!passaOrigem(l)) return false;
    if (filtro === "nao" ? !naoCompra(l) : naoCompra(l)) return false;
    if (filtro === "sem" && ordemDe(l)) return false;
    if (filtro === "ligadas" && !ordemDe(l)) return false;
    if (!q) return true;
    const txt = l.tipo === "tiny"
      ? `${l.n.numero ?? ""} ${l.n.fornecedor_nome ?? ""} ${l.n.chave_acesso ?? ""} ${l.n.ordem_numero ?? ""}`
      : `${numeroDaChave(l.rec.chave)} ${l.rec.emit_nome ?? ""} ${l.rec.chave}`;
    return txt.toLowerCase().includes(q);
  });
  const valorLista = lista.reduce((s, l) => s + num(l.tipo === "tiny" ? l.n.valor : l.rec.valor), 0);

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["compras", "notas"] });
    void qc.invalidateQueries({ queryKey: ["compras", "notas-receita"] });
    void qc.invalidateQueries({ queryKey: ["compras", "quadro"] });
  };

  async function marcarNaoCompra(l: Linha, marcar: boolean) {
    const nome = l.tipo === "tiny" ? semZeros(l.n.numero) : numeroDaChave(l.rec.chave);
    const { error } = l.tipo === "tiny"
      ? await supabaseExternal.from("compras_nf_entrada").update(
        marcar ? { ignorar: true, nao_compra_em: new Date().toISOString(), nao_compra_por: autor }
          : { ignorar: false, nao_compra_em: null, nao_compra_por: null },
      ).eq("tiny_id", l.n.tiny_id)
      : await supabaseExternal.from("nfe_recebidas").update(
        marcar ? { nao_compra_em: new Date().toISOString(), nao_compra_por: autor } : { nao_compra_em: null, nao_compra_por: null },
      ).eq("chave", l.rec.chave);
    if (error) { toast.error("Não consegui salvar", { description: error.message }); return; }
    toast.success(marcar ? `Nota ${nome} tirada da lista (não é compra)` : `Nota ${nome} voltou para a lista`);
    recarregar();
  }

  async function ligar(l: Linha, ordemId: number | null) {
    const agora = new Date().toISOString();
    const { error } = l.tipo === "tiny"
      ? await supabaseExternal.from("compras_nf_entrada").update(
        ordemId == null
          ? { ordem_tiny_id: null, match_metodo: null, match_score: null, conciliado_por: autor, conciliado_em: agora }
          : { ordem_tiny_id: ordemId, match_metodo: "manual", match_score: null, conciliado_por: autor, conciliado_em: agora },
      ).eq("tiny_id", l.n.tiny_id)
      : await supabaseExternal.from("nfe_recebidas").update({ ordem_tiny_id: ordemId, ligada_por: autor, ligada_em: agora }).eq("chave", l.rec.chave);
    if (error) { toast.error("Não consegui ligar a nota", { description: error.message }); return; }
    setLigando(null);
    toast.success(ordemId == null ? "Nota desligada da ordem" : "Nota ligada à ordem", {
      description: ordemId == null ? undefined
        : l.tipo === "tiny" ? "Abra a ordem e use “Aplicar à conferência” para a nota valer na contagem."
          : "Esta nota ainda não está no Tiny. Para valer na contagem, dê entrada pelo XML dentro da ordem.",
    });
    recarregar();
  }

  // Ordens candidatas para ligar: mesmo fornecedor primeiro, depois as em aberto.
  function candidatas(l: Linha): OrdemQuadro[] {
    const chave = (s: string | null) => (s ?? "").trim().toUpperCase().slice(0, 10);
    const fornId = l.tipo === "tiny" ? l.n.fornecedor_id : null;
    const fornNome = l.tipo === "tiny" ? l.n.fornecedor_nome : l.rec.emit_nome;
    const vivasO = ordens.filter((o) => o.kanban_status !== "excluida");
    const mesmo = vivasO.filter((o) => (fornId && o.fornecedor_id === fornId) || (chave(o.fornecedor_nome) && chave(o.fornecedor_nome) === chave(fornNome)));
    const abertas = vivasO.filter((o) => o.kanban_status !== "concluida" && !mesmo.includes(o));
    return [...mesmo, ...abertas].slice(0, 40);
  }

  const ultimaLeitura = (distQ.data ?? []).map((d) => d.consultado_em).filter(Boolean).sort().slice(-1)[0] ?? null;
  const proximaLeitura = (distQ.data ?? []).map((d) => d.proxima_em).filter(Boolean).sort()[0] ?? null;

  const cab: React.CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--pm-t3)", textAlign: "left", padding: "10px 14px", borderBottom: "1px solid var(--pm-b)", whiteSpace: "nowrap" };
  const cel: React.CSSProperties = { padding: "11px 14px", borderBottom: "1px solid var(--pm-b)", verticalAlign: "middle" };
  const cartaoAcao: React.CSSProperties = { ...cartaoR, borderRadius: 18, flex: "1 1 220px", textAlign: "left", padding: "12px 16px", cursor: "pointer", display: "flex", flexDirection: "column", gap: 3, fontFamily: "inherit", color: "var(--pm-t)" };
  const kickerAcao = (cor: string): React.CSSProperties => ({ fontSize: 11, fontWeight: 600, letterSpacing: ".05em", textTransform: "uppercase", color: cor });
  const notas = (n: number) => `${n} ${n === 1 ? "nota" : "notas"}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {temReceita && (contOrigem.pendente + contOrigem.erro + contOrigem.receita + cont.sem > 0) && (
        <section aria-label="Pede ação" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {contOrigem.pendente > 0 && (
            <button type="button" className="pm-hv" style={cartaoAcao} onClick={() => { setOrigem("semxml"); setFiltro("todas"); setLimite(POR_PAGINA); }}>
              <span style={kickerAcao("var(--pm-am)")}>Ciência pendente</span>
              <span style={{ fontSize: 20, fontWeight: 700 }}>{notas(contOrigem.pendente)}</span>
              <span style={mini}>Vai sozinha na próxima rodada{contOrigem.maisAntiga ? ` · a mais antiga desde ${diaHora(contOrigem.maisAntiga)}` : ""}</span>
            </button>
          )}
          {contOrigem.erro > 0 && (
            <button type="button" className="pm-hv" style={cartaoAcao} onClick={() => { setOrigem("semxml"); setFiltro("todas"); setLimite(POR_PAGINA); }}>
              <span style={kickerAcao("var(--pm-r)")}>Erro na ciência</span>
              <span style={{ fontSize: 20, fontWeight: 700 }}>{notas(contOrigem.erro)}</span>
              <span style={mini}>A Receita recusou 3 vezes · precisa de alguém olhar</span>
            </button>
          )}
          {contOrigem.receita > 0 && (
            <button type="button" className="pm-hv" style={cartaoAcao} onClick={() => { setOrigem("receita"); setFiltro("todas"); setLimite(POR_PAGINA); }}>
              <span style={kickerAcao("var(--pm-at)")}>Só na Receita</span>
              <span style={{ fontSize: 20, fontWeight: 700 }}>{notas(contOrigem.receita)} · {formatBRL(contOrigem.receitaValor)}</span>
              <span style={mini}>Emitidas contra nós e ainda não estão no Tiny</span>
            </button>
          )}
          {cont.sem > 0 && (
            <button type="button" className="pm-hv" style={cartaoAcao} onClick={() => { setFiltro("sem"); setLimite(POR_PAGINA); }}>
              <span style={kickerAcao("var(--pm-am)")}>Sem ordem</span>
              <span style={{ fontSize: 20, fontWeight: 700 }}>{notas(cont.sem)}</span>
              <span style={mini}>Ligar a uma ordem ou marcar “não é compra”</span>
            </button>
          )}
        </section>
      )}

      <section style={cartaoR}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--pm-b)", flexWrap: "wrap" }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Notas de entrada</span>
          <span style={{ fontWeight: 700, background: "var(--pm-s2)", borderRadius: 999, padding: "1px 9px", fontSize: 12, ...tnum }}>{lista.length}</span>
          <span style={{ ...mini, flex: 1 }}>
            {temReceita ? "Notas do Tiny e notas emitidas contra a ACZ e a SVL lidas direto da Receita" : "As mesmas notas de entrada do Tiny"} · {formatBRL(valorLista)} nesta lista
          </span>
          {ultimaLeitura && (
            <span style={mini}>Receita lida em {diaHora(ultimaLeitura)}{proximaLeitura && Date.parse(proximaLeitura) > Date.now() ? ` · próxima em ${diaHora(proximaLeitura)}` : ""}</span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--pm-b)", flexWrap: "wrap" }}>
          <Pilulas<Filtro> valor={filtro} onValor={(v) => { setFiltro(v); setLimite(POR_PAGINA); }} ops={[
            { id: "todas", nome: `Todas ${cont.todas}` }, { id: "sem", nome: `Sem ordem ${cont.sem}` },
            { id: "ligadas", nome: `Ligadas a ordem ${cont.ligadas}` }, { id: "nao", nome: `Não é compra ${cont.nao}` },
          ]} />
          {temReceita && (
            <Pilulas<Origem> valor={origem} onValor={(v) => { setOrigem(v); setLimite(POR_PAGINA); }} ops={[
              { id: "toda", nome: "Toda origem" }, { id: "receita", nome: `Só na Receita ${contOrigem.receita}` },
              { id: "semxml", nome: `Sem XML completo ${contOrigem.semxml}` },
            ]} />
          )}
          <Pilulas<Janela> valor={janela} onValor={(v) => { setJanela(v); setLimite(POR_PAGINA); }} ops={[
            { id: "7", nome: "7 dias" }, { id: "30", nome: "30 dias" }, { id: "90", nome: "90 dias" }, { id: "365", nome: "12 meses" },
          ]} />
          <Busca valor={busca} onValor={setBusca} placeholder="Fornecedor, número ou chave" largura={300} />
          <BotaoR pequeno onClick={() => setOcultas((v) => !v)} title="Notas de frete da Shopee e do Mercado Livre, de transportadora e de retorno do Full">
            Ocultas: {ocultasNQ.data != null ? formatNumber(ocultasNQ.data) : "…"} de frete e retorno {ocultas ? "▾" : "›"}
          </BotaoR>
        </div>

        {notasQ.isLoading ? (
          <div style={{ padding: 24, display: "flex", alignItems: "center", gap: 8, ...mini }}><Spinner /> Lendo as notas…</div>
        ) : notasQ.error ? (
          <div style={{ padding: 16, color: "var(--pm-r)" }}>Não consegui ler as notas: {(notasQ.error as Error).message}</div>
        ) : lista.length === 0 ? (
          <div style={{ padding: 24, ...mini }}>Nenhuma nota neste filtro.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1080, fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ ...cab, width: 28 }} />
                  <th style={cab}>Emissão</th><th style={cab}>Nota</th><th style={cab}>Fornecedor</th>
                  <th style={{ ...cab, textAlign: "right" }}>Valor</th>
                  <th style={cab}>Origem</th>{temReceita && <th style={cab}>Receita</th>}
                  <th style={cab}>Ordem / entrada</th><th style={cab}>Etapa</th><th style={cab} />
                </tr>
              </thead>
              <tbody>
                {lista.slice(0, limite).map((l) => {
                  const rec = l.rec;
                  const nc = naoCompra(l);
                  const ordemId = ordemDe(l);
                  const ordem = ordemId != null ? ordemPorId.get(ordemId) : undefined;
                  const kanban = (l.tipo === "tiny" ? l.n.kanban_status : null) ?? ordem?.kanban_status ?? null;
                  const st = kanban ? ROTULO_STATUS[kanban] : null;
                  const exp = aberta === l.id;
                  const numero = l.tipo === "tiny" ? semZeros(l.n.numero) : numeroDaChave(l.rec.chave);
                  const serie = l.tipo === "tiny" ? l.n.serie : serieDaChave(l.rec.chave);
                  const fornecedor = l.tipo === "tiny" ? l.n.fornecedor_nome : l.rec.emit_nome;
                  const emissao = l.tipo === "tiny" ? l.n.data_emissao : diaDe(l.rec.dh_emi);
                  const valor = l.tipo === "tiny" ? l.n.valor : l.rec.valor;
                  const sitTiny = l.tipo === "tiny" ? SIT_NF[l.n.situacao ?? ""]?.nome ?? (l.n.situacao ? `situação ${l.n.situacao}` : null) : null;
                  const sr = rec ? seloReceita(rec) : null;
                  const antiga = l.tipo === "tiny" && !!l.n.data_emissao && l.n.data_emissao < desde(90);
                  const numOrdem = l.tipo === "tiny" && l.n.ordem_tiny_id === ordemId ? l.n.ordem_numero : ordem?.numero ?? null;
                  const rotuloOrdemL = ordemId != null ? rotuloOrdem({ tiny_id: ordemId, numero: numOrdem }) : null;
                  const sugestao = l.tipo === "rec" && !l.rec.ordem_tiny_id && !nc ? candidatas(l)[0] ?? null : null;
                  const chaveL = l.tipo === "tiny" ? l.n.chave_acesso : l.rec.chave;
                  return (
                    <Fragment key={l.id}>
                      <tr className="pm-linha-hv" style={{ cursor: "pointer", background: exp ? "var(--pm-as)" : undefined }} onClick={() => setAberta(exp ? null : l.id)}>
                        <td style={cel}>{exp ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                        <td style={{ ...cel, ...tnum, whiteSpace: "nowrap" }}>{diaMes(emissao)}</td>
                        <td style={{ ...cel, whiteSpace: "nowrap" }}>
                          <Copiavel valor={numero} oQue="Número da nota"><b style={tnum}>{numero}</b></Copiavel>
                          {serie ? <span style={mini}> · série {serie}</span> : null}
                        </td>
                        <td style={{ ...cel, fontWeight: 500, overflowWrap: "anywhere" }}>{fornecedor ?? "—"}</td>
                        <td style={{ ...cel, textAlign: "right", ...tnum, whiteSpace: "nowrap" }}>{formatBRL(num(valor))}</td>
                        <td style={cel}>
                          {l.tipo === "rec" ? <SeloR tom="z" title="Emitida contra nós e ainda fora do Tiny">só na Receita</SeloR>
                            : rec ? <SeloR tom="n" title={sitTiny ? `No Tiny: ${sitTiny}` : undefined}>Tiny + Receita</SeloR>
                              : <SeloR tom="n" title={sitTiny ? `No Tiny: ${sitTiny}` : undefined}>só no Tiny</SeloR>}
                        </td>
                        {temReceita && (
                          <td style={cel}>
                            {sr ? <SeloR tom={sr.tom} title={sr.title}>{sr.nome}</SeloR>
                              : <span style={mini}>{antiga ? "antes dos 90 dias da Receita" : "—"}</span>}
                          </td>
                        )}
                        <td style={cel}>
                          {nc ? <SeloR tom="n">não é compra</SeloR>
                            : rotuloOrdemL ? <SeloR tom="z">{rotuloOrdemL}</SeloR>
                              : <SeloR tom="a">sem ordem</SeloR>}
                        </td>
                        <td style={cel}>{st ? <SeloR tom={st.tom}>{st.nome}</SeloR> : <span style={mini}>—</span>}</td>
                        <td style={{ ...cel, textAlign: "right", whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                          {nc ? (
                            <BotaoR pequeno onClick={() => void marcarNaoCompra(l, false)}>Voltar à lista</BotaoR>
                          ) : ordemId != null ? (
                            <BotaoR pequeno onClick={() => onAbrirOrdem(ordemId)}>Abrir ›</BotaoR>
                          ) : l.tipo === "rec" && errosDemais(l.rec) ? (
                            <BotaoR pequeno onClick={() => setAberta(l.id)}>Ver o erro</BotaoR>
                          ) : (
                            <BotaoR pequeno tom="primario" onClick={() => setLigando(ligando === l.id ? null : l.id)}>Ligar a uma ordem</BotaoR>
                          )}
                        </td>
                      </tr>
                      {(exp || ligando === l.id) && (
                        <tr>
                          <td colSpan={temReceita ? 10 : 9} style={{ padding: "12px 16px 16px 44px", borderBottom: "1px solid var(--pm-b)", background: "var(--pm-s2)" }}>
                            {ligando === l.id && (
                              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: exp ? 14 : 0 }}>
                                <b>Ligar a nota {numero} a qual ordem?</b>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                  {candidatas(l).map((o) => (
                                    <BotaoR key={o.tiny_id} pequeno onClick={() => void ligar(l, o.tiny_id)}>
                                      {rotuloOrdem(o)} · {fornecedorDe(o)} · {diaMes(o.data_pedido)}
                                    </BotaoR>
                                  ))}
                                  {candidatas(l).length === 0 && <span style={mini}>Nenhuma ordem em aberto para ligar.</span>}
                                </div>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                                  <span style={mini}>Não tem ordem para esta nota?</span>
                                  <BotaoR pequeno onClick={onDarEntrada} title="Cria o recebimento a partir do arquivo XML desta nota">Dar entrada pelo XML</BotaoR>
                                  <BotaoR pequeno onClick={() => void marcarNaoCompra(l, true)} title="Tira da lista sem apagar (serviço, equipamento, despesa)">Não é compra</BotaoR>
                                </div>
                              </div>
                            )}
                            {exp && (
                              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", ...mini }}>
                                  {l.tipo === "tiny" && l.n.fornecedor_cnpj && <span>CNPJ <Copiavel valor={l.n.fornecedor_cnpj} oQue="CNPJ">{l.n.fornecedor_cnpj}</Copiavel></span>}
                                  {l.tipo === "rec" && l.rec.emit_doc && <span>CNPJ <Copiavel valor={l.rec.emit_doc} oQue="CNPJ">{cnpjFmt(l.rec.emit_doc)}</Copiavel></span>}
                                  {chaveL && <span>Chave <Copiavel valor={chaveL} oQue="Chave da nota">{chaveL}</Copiavel></span>}
                                  {rec && <span>Para: {EMPRESA[rec.empresa] ?? rec.empresa}</span>}
                                  {l.tipo === "tiny" && num(l.n.valor_frete) > 0 && <span>Frete {formatBRL(num(l.n.valor_frete))}</span>}
                                  {sitTiny && <span>No Tiny: {sitTiny}</span>}
                                </div>

                                {rec && <EtapasReceita rec={rec} />}

                                {l.tipo === "tiny" ? (
                                  itensQ.isLoading ? <span style={mini}>Lendo os itens…</span>
                                    : (itensQ.data ?? []).length === 0 ? <span style={mini}>Os itens desta nota ainda não foram lidos do Tiny.</span>
                                      : <TabelaItens itens={(itensQ.data ?? []).map((i) => ({ k: String(i.id_item), sku: i.sku, desc: i.descricao, qtd: num(i.quantidade), unit: num(i.valor_unitario), total: num(i.valor_total) }))} />
                                ) : !l.rec.completo ? (
                                  <span style={mini}>Os itens desta nota aparecem quando o XML completo chegar da Receita.</span>
                                ) : itensXmlQ.isLoading ? <span style={mini}>Lendo os itens do XML…</span>
                                  : itensXmlQ.error ? <span style={{ ...mini, color: "var(--pm-r)" }}>Não consegui ler o XML: {(itensXmlQ.error as Error).message}</span>
                                    : <TabelaItens itens={(itensXmlQ.data ?? []).map((i) => ({ k: String(i.n), sku: i.cProd, desc: i.xProd, qtd: i.qCom, unit: i.qCom ? i.vProd / i.qCom : 0, total: i.vProd }))} />}

                                {sugestao && ligando !== l.id && (
                                  <span style={mini}>
                                    Ordem do mesmo fornecedor mais parecida: <b style={{ color: "var(--pm-t)" }}>{rotuloOrdem(sugestao)} · {diaMes(sugestao.data_pedido)}{sugestao.total_pedido ? ` · ${formatBRL(num(sugestao.total_pedido))}` : ""}</b>
                                  </span>
                                )}

                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                  {sugestao && ligando !== l.id && (
                                    <BotaoR pequeno onClick={() => void ligar(l, sugestao.tiny_id)}>Ligar à {rotuloOrdem(sugestao)}</BotaoR>
                                  )}
                                  {rec?.completo && (
                                    <>
                                      <BotaoR pequeno onClick={() => void abrirArquivoNota({ origem: "tiny", id: "", chave: rec.chave, numero }, "danfe")}>Ver DANFE</BotaoR>
                                      <BotaoR pequeno onClick={() => void abrirArquivoNota({ origem: "tiny", id: "", chave: rec.chave, numero }, "xml")}>Baixar XML</BotaoR>
                                    </>
                                  )}
                                  {!nc && l.tipo === "tiny" && l.n.ordem_tiny_id && !l.n.ligada_pelo_app && <BotaoR pequeno onClick={() => void ligar(l, null)}>Desligar da ordem</BotaoR>}
                                  {!nc && l.tipo === "rec" && l.rec.ordem_tiny_id && <BotaoR pequeno onClick={() => void ligar(l, null)}>Desligar da ordem</BotaoR>}
                                  {!nc && !ordemId && ligando !== l.id && <BotaoR pequeno onClick={() => void marcarNaoCompra(l, true)}>Não é compra</BotaoR>}
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {lista.length > limite && (
          <div style={{ padding: "10px 16px" }}><BotaoR pequeno onClick={() => setLimite((x) => x + POR_PAGINA)}>Ver mais ({lista.length - limite})</BotaoR></div>
        )}
        {temReceita && lista.length > 0 && (
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap", padding: "12px 16px", borderTop: "1px solid var(--pm-b)", ...mini }}>
            <span><b style={{ color: "var(--pm-t)" }}>Origem:</b> só na Receita = emitida contra nós e ainda fora do Tiny · Tiny + Receita = a mesma nota nos dois · só no Tiny = mais antiga que 90 dias ou que a Receita não mandou</span>
            <span><b style={{ color: "var(--pm-t)" }}>Receita:</b> ciência pendente → ciência registrada → XML completo</span>
          </div>
        )}
      </section>

      {ocultas && (
        <section style={cartaoR}>
          <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--pm-b)" }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>Ocultas</span>
            <span style={{ ...mini, marginLeft: 10 }}>
              Frete da Shopee e do Mercado Livre, transportadoras e retorno do Full. As 100 mais recentes{busca.trim() ? " da busca" : ""}; use a busca acima para achar uma nota.
            </span>
          </div>
          {ocultasQ.isLoading ? <div style={{ padding: 16, ...mini }}>Lendo…</div> : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, minWidth: 560 }}>
                <tbody>
                  {(ocultasQ.data ?? []).map((n) => (
                    <tr key={n.tiny_id}>
                      <td style={{ ...cel, padding: "7px 14px", ...tnum }}>{diaMes(n.data_emissao)}</td>
                      <td style={{ ...cel, padding: "7px 14px", ...tnum }}>{semZeros(n.numero)}</td>
                      <td style={{ ...cel, padding: "7px 14px" }}>{n.fornecedor_nome ?? "sem fornecedor"}</td>
                      <td style={{ ...cel, padding: "7px 14px", textAlign: "right", ...tnum }}>{formatBRL(num(n.valor))}</td>
                      <td style={{ ...cel, padding: "7px 14px", textAlign: "right" }}>
                        <BotaoR pequeno onClick={async () => {
                          const { error } = await supabaseExternal.from("compras_nf_entrada").update({ ignorar: false }).eq("tiny_id", n.tiny_id);
                          if (error) { toast.error("Não consegui mostrar a nota", { description: error.message }); return; }
                          toast.success(`Nota ${semZeros(n.numero)} voltou para a lista`);
                          void qc.invalidateQueries({ queryKey: ["compras"] });
                        }}>É compra: mostrar</BotaoR>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/** As 3 etapas da nota na Receita: resumo recebido → ciência da operação → XML completo. */
function EtapasReceita({ rec }: { rec: Recebida }) {
  const sr = seloReceita(rec);
  const feita = rec.ciencia_estado === "ok" || rec.completo;
  const cienciaTexto = rec.situacao !== "autorizada" ? "não cabe (nota cancelada ou denegada)"
    : feita ? `registrada${rec.ciencia_em ? ` em ${diaHora(rec.ciencia_em)}` : ""}`
      : rec.ciencia_estado === "nao_cabe" ? `não cabe: ${rec.ciencia_erro ?? ""}`
        : rec.ciencia_estado === "nao_precisa" ? "não precisou"
          : errosDemais(rec) ? `recusada: ${rec.ciencia_erro ?? "sem motivo"}`
            : rec.ciencia_erro ? `nova tentativa na próxima rodada · ${rec.ciencia_erro}` : "vai na próxima rodada";
  const etapas: Array<{ nome: string; texto: string; cor: string }> = [
    { nome: "1 · Resumo recebido", texto: `${diaHora(rec.criado_em)} · fornecedor, valor e situação`, cor: "var(--pm-g)" },
    { nome: "2 · Ciência da operação", texto: cienciaTexto, cor: feita ? "var(--pm-g)" : sr.tom === "r" ? "var(--pm-r)" : "var(--pm-am)" },
    { nome: "3 · XML completo", texto: rec.completo ? `chegou${rec.xml_em ? ` em ${diaHora(rec.xml_em)}` : ""}` : "chega depois da ciência · aí os itens aparecem", cor: rec.completo ? "var(--pm-g)" : "var(--pm-t3)" },
  ];
  return (
    <div style={{ display: "flex", flexWrap: "wrap", border: "1px solid var(--pm-b)", borderRadius: 14, background: "var(--pm-s)", overflow: "hidden", maxWidth: 860 }}>
      {etapas.map((e, i) => (
        <div key={e.nome} style={{ flex: "1 1 200px", padding: "10px 14px", display: "flex", flexDirection: "column", gap: 2, borderRight: i < etapas.length - 1 ? "1px solid var(--pm-b)" : undefined }}>
          <span style={{ fontSize: 11, fontWeight: 600, color: e.cor }}>{e.nome}</span>
          <span style={{ ...mini, overflowWrap: "anywhere" }}>{e.texto}</span>
        </div>
      ))}
    </div>
  );
}

function TabelaItens({ itens }: { itens: Array<{ k: string; sku: string | null; desc: string | null; qtd: number; unit: number; total: number }> }) {
  return (
    <table style={{ borderCollapse: "collapse", fontSize: 12.5, width: "100%", maxWidth: 820 }}>
      <tbody>
        {itens.map((i) => (
          <tr key={i.k}>
            <td style={{ padding: "3px 10px 3px 0", ...tnum, color: "var(--pm-t3)", whiteSpace: "nowrap" }}>{i.sku || "sem SKU"}</td>
            <td style={{ padding: "3px 10px 3px 0" }}>{i.desc}</td>
            <td style={{ padding: "3px 10px 3px 0", textAlign: "right", ...tnum, whiteSpace: "nowrap" }}>{formatNumber(i.qtd)} × {formatBRL(i.unit)}</td>
            <td style={{ padding: "3px 0", textAlign: "right", ...tnum, fontWeight: 600, whiteSpace: "nowrap" }}>{formatBRL(i.total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
