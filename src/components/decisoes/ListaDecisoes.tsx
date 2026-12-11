import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { AnaliseAnuncioAds } from "@/components/ads/AnaliseAnuncioAds";
import { EditorPrecoPromo } from "@/components/pedidos/EditorPrecoPromo";
import { arr, brlMil, ddmm, diaSP, hojeSP, horaSP, nomeDoAgente, obj, somaDias, str, useFotos } from "@/components/relatorios/comum";

// ============================================================================
// Decisões do dia em LISTA (11/dez/2026, forma "A · Lista" escolhida pelo dono).
// Uma linha por assunto: o que vários agentes dizem do mesmo produto fica junto.
// Faixas: Agora (custa dinheiro hoje) e Esta semana (gestão). Quem separa é o
// organizador (tarefa do Claude, 08h50: agente_decisoes.faixa/grupo/porque);
// sem ele, vale o topo do coordenador do banco (no_topo = Agora).
// Nada é executado aqui: decidir vira tarefa (decisao_aprovar), "agora não"
// silencia, "pedir ao Claude" entra na fila agente_pedidos_claude.
// Ver CLAUDE.md §5.14, §5.23 e §5.24.
// ============================================================================

interface Opcao { letra: string; titulo: string; texto?: string; abrir?: string; acao?: string }
interface Ref {
  tipo?: string; mkt?: string; campanha?: string | null; anuncio?: string | null; shop?: string | null;
  sku?: string | null; empresa?: string | null; nome?: string | null; loja?: string | null; filtro?: string; ordem?: string | null;
}
interface Decisao {
  id: number; chave: string; agente: string; tom: "red" | "amber" | "gray"; o_que: string; detalhe: string | null; nota: string | null;
  sku: string | null; valor: number | null; prazo: string | null; dono: string | null; primeira_vez: string | null; dias_vista: number | null;
  no_topo?: boolean; posicao?: number | null; opcoes?: Opcao[] | null; ref?: Ref | null;
  faixa?: "agora" | "semana" | "acompanhar" | null; grupo?: string | null; porque?: string | null;
}
interface Andamento { id: number; agente: string; o_que: string; responsavel: string | null; responsavel_nome: string | null; prazo_tarefa: string | null; atrasada: boolean | null; sumiu_em: string | null; opcao_escolhida: string | null; ref: Ref | null }
interface Recente { id: number; agente: string; o_que: string; status: "feita" | "recusada"; motivo: string | null; silenciar_ate: string | null; obs_conclusao: string | null; atualizado_em: string | null }
interface Estrategia { id: number; nome: string; objetivo: string; hoje: string | null; revisar_em: string | null; sku: string | null; ref: Ref | null }
interface ItemOrg { titulo?: string; grupo?: string; porque?: string; recomendacao?: string; ids?: number[]; valor?: number }
interface Pedido { id: number; decisao_id: number | null; texto: string; por: string | null; status: string; resposta: string | null; criado_em: string; concluido_em: string | null }
interface Dados {
  abertas: Decisao[]; andamento: Andamento[]; recentes: Recente[]; estrategias: Estrategia[]; equipe: { id: string; nome: string }[];
  organizador: { agora?: ItemOrg[]; semana?: ItemOrg[]; acompanhar?: ItemOrg[] } | null; organizadoPor: string | null; geradoEm: string | null;
}
interface Grupo { chave: string; faixa: "agora" | "semana" | "acompanhar"; itens: Decisao[]; principal: Decisao; org: ItemOrg | null; valor: number }
type Aba = "agora" | "semana" | "claude" | "andamento" | "decididas";

const NOME_AGENTE: Record<string, string> = { tendencias: "Tendências", coordenador: "Coordenação", rh: "Equipe", operacao: "Operação", pesquisa_ml: "Pesquisa", financeiro: "Financeiro", compras: "Compras", ads: "ADS" };
const deQuem = (a: string) => NOME_AGENTE[a] ?? nomeDoAgente(a);
const corTom = (t: string) => (t === "red" ? "var(--pm-r)" : t === "amber" ? "var(--pm-am)" : "var(--pm-t3)");
const pesoTom = (t: string) => (t === "red" ? 3 : t === "amber" ? 2 : 1);
const pesoFaixa = { agora: 0, semana: 1, acompanhar: 2 } as const;
const ehAds = (r?: Ref | null) => r?.tipo === "ads" || r?.tipo === "ads_anuncio";
const primeiroSku = (s?: string | null) => (s ?? "").split(/[,\s]+/).find(Boolean) ?? null;
const ASSUNTO: [RegExp, string][] = [[/^fin:(caixa|atrasadas|vence)/, "fin:caixa"], [/^fin:conc:/, "fin:conciliacao"]];
const TITULO_ASSUNTO: Record<string, string> = { "fin:caixa": "Caixa e contas de hoje", "fin:conciliacao": "Conciliação financeira" };

function chaveGrupo(d: Decisao): string {
  if (d.grupo) return d.grupo;
  for (const [re, k] of ASSUNTO) if (re.test(d.chave)) return k;
  const sku = primeiroSku(d.sku ?? d.ref?.sku);
  return sku ? `sku:${sku}` : `d:${d.id}`;
}

export function ListaDecisoes() {
  const { temAcesso, perfil } = usePerfil();
  const admin = temAcesso("todos");
  const qc = useQueryClient();
  const [aba, setAba] = useState<Aba>("agora");
  const [busca, setBusca] = useState("");
  const [agente, setAgente] = useState<string>("");
  const [aberto, setAberto] = useState<string | null>(null);
  const [caminho, setCaminho] = useState<Record<string, string>>({});
  const [form, setForm] = useState<{ chave: string; tipo: "decidir" | "recusar" | "estrategia" | "claude" } | null>(null);
  const [resp, setResp] = useState("");
  const [prazo, setPrazo] = useState("");
  const [texto, setTexto] = useState("");
  const [geral, setGeral] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [adsAberto, setAdsAberto] = useState<Ref | null>(null);

  const q = useQuery({
    queryKey: ["decisoes", "lista"],
    enabled: admin,
    staleTime: 2 * 60_000,
    queryFn: async (): Promise<Dados> => {
      let r = await supabaseExternal.rpc("decisoes_lista");
      let antigo = false;
      if (r.error) { r = await supabaseExternal.rpc("coordenador_painel"); antigo = true; }
      if (r.error) throw r.error;
      const p = obj(r.data);
      const abertas = antigo
        ? [...arr<Decisao>(p.topo).map((x) => ({ ...x, no_topo: true })), ...arr<Decisao>(p.outras).map((x) => ({ ...x, no_topo: false }))]
        : arr<Decisao>(p.abertas);
      return {
        abertas, andamento: arr<Andamento>(p.andamento), recentes: arr<Recente>(p.recentes), estrategias: arr<Estrategia>(p.estrategias),
        equipe: arr<{ id: string; nome: string }>(p.equipe), organizador: p.organizador ? (obj(p.organizador) as Dados["organizador"]) : null,
        organizadoPor: p.organizado_por ? str(p.organizado_por) : null, geradoEm: str(p.organizado_em ?? p.gerado_em) || null,
      };
    },
  });
  // fila de pedidos ao Claude (a tabela nasce em 11/dez à noite; sem ela, a aba avisa)
  const qp = useQuery({
    queryKey: ["decisoes", "pedidos"],
    enabled: admin,
    staleTime: 30_000,
    refetchInterval: 60_000,
    queryFn: async (): Promise<Pedido[] | null> => {
      const { data, error } = await supabaseExternal.from("agente_pedidos_claude" as never)
        .select("id,decisao_id,texto,por,status,resposta,criado_em,concluido_em").order("criado_em", { ascending: false }).limit(40);
      if (error) return null;
      return (data ?? []) as unknown as Pedido[];
    },
  });
  const d = q.data;

  const grupos = useMemo<Grupo[]>(() => {
    if (!d) return [];
    const orgPorGrupo = new Map<string, ItemOrg>();
    const orgPorId = new Map<number, ItemOrg>();
    for (const lista of [d.organizador?.agora, d.organizador?.semana, d.organizador?.acompanhar]) {
      for (const it of lista ?? []) {
        if (it.grupo) orgPorGrupo.set(it.grupo, it);
        for (const id of it.ids ?? []) orgPorId.set(id, it);
      }
    }
    const m = new Map<string, Decisao[]>();
    for (const x of d.abertas) {
      const org = orgPorId.get(x.id);
      const k = org?.grupo ?? chaveGrupo(x);
      m.set(k, [...(m.get(k) ?? []), x]);
    }
    return [...m.entries()].map(([chave, itens]) => {
      const ord = [...itens].sort((a, b) => Number(b.no_topo ?? false) - Number(a.no_topo ?? false) || (a.posicao ?? 99) - (b.posicao ?? 99) || pesoTom(b.tom) - pesoTom(a.tom) || (Number(b.valor) || 0) - (Number(a.valor) || 0));
      const principal = ord[0];
      const faixas = itens.map((x) => x.faixa ?? (x.no_topo ? "agora" : "semana"));
      const faixa = faixas.sort((a, b) => pesoFaixa[a] - pesoFaixa[b])[0];
      const org = orgPorGrupo.get(chave) ?? orgPorId.get(principal.id) ?? null;
      return { chave, faixa, itens: ord, principal, org, valor: Math.max(0, ...itens.map((x) => Number(x.valor) || 0)) };
    }).sort((a, b) => pesoFaixa[a.faixa] - pesoFaixa[b.faixa] || (a.principal.posicao ?? 99) - (b.principal.posicao ?? 99)
      || pesoTom(b.principal.tom) - pesoTom(a.principal.tom) || b.valor - a.valor);
  }, [d]);

  const skus = useMemo(() => grupos.map((g) => primeiroSku(g.principal.sku ?? g.principal.ref?.sku)), [grupos]);
  const fotos = useFotos(skus);
  const qn = useQuery({
    queryKey: ["decisoes", "nomes", skus.filter(Boolean).sort().join(",")],
    enabled: skus.some(Boolean),
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const lista = [...new Set(skus.filter(Boolean) as string[])];
      const { data } = await supabaseExternal.from("produtos").select("sku,nome").in("sku", lista.slice(0, 300));
      return new Map(((data ?? []) as { sku: string; nome: string }[]).map((p) => [p.sku, p.nome]));
    },
  });
  const nomes = qn.data ?? new Map<string, string>();

  if (!admin) return <div className="gz-nota">Só o administrador vê as decisões do dia.</div>;
  if (q.isLoading) return <div style={{ height: 220, borderRadius: 8, background: "var(--pm-hv)" }} aria-busy />;
  if (q.error || !d) {
    return <div className="gz-nota" style={{ display: "flex", gap: 10, alignItems: "center" }}>Não consegui ler as decisões. <button type="button" className="gz-btn gz-btn--outline" onClick={() => void q.refetch()}>Tentar de novo</button></div>;
  }

  const hoje = hojeSP();
  const pedidos = qp.data;
  const pendentesClaude = (pedidos ?? []).filter((p) => p.status === "fila" || p.status === "trabalhando" || p.status === "pronto").length;
  const titulo = (g: Grupo) => {
    if (g.org?.titulo) return g.org.titulo;
    if (TITULO_ASSUNTO[g.chave]) return TITULO_ASSUNTO[g.chave];
    const sku = primeiroSku(g.principal.sku ?? g.principal.ref?.sku);
    const nome = sku ? nomes.get(sku) : null;
    return nome ?? g.principal.o_que;
  };
  const agentesDe = (g: Grupo) => [...new Set(g.itens.map((x) => x.agente))];
  const casaBusca = (g: Grupo) => {
    const t = busca.trim().toLowerCase();
    const okBusca = !t || [titulo(g), ...g.itens.flatMap((x) => [x.o_que, x.detalhe ?? "", x.sku ?? ""])].some((s) => s.toLowerCase().includes(t));
    return okBusca && (!agente || g.itens.some((x) => x.agente === agente));
  };
  const daFaixa = (f: "agora" | "semana") => grupos.filter((g) => (f === "agora" ? g.faixa === "agora" : g.faixa !== "agora"));
  const visiveis = aba === "agora" || aba === "semana" ? daFaixa(aba).filter(casaBusca) : [];
  const agentesPresentes = [...new Set(grupos.flatMap((g) => agentesDe(g)))];

  const abrirForm = (g: Grupo, tipo: "decidir" | "recusar" | "estrategia" | "claude") => {
    setErro(null); setTexto("");
    const dono = g.principal.dono;
    setResp(dono && d.equipe.some((e) => e.id === dono) ? dono : d.equipe.find((e) => e.id === "renan")?.id ?? d.equipe[0]?.id ?? "");
    setPrazo(somaDias(hoje, g.faixa === "agora" ? 0 : 3));
    setForm((f) => (f && f.chave === g.chave && f.tipo === tipo ? null : { chave: g.chave, tipo }));
  };
  const recarregar = () => Promise.all([qc.invalidateQueries({ queryKey: ["decisoes"] }), qc.invalidateQueries({ queryKey: ["relatorios", "coordenador"] })]);
  const rodar = async (passos: Array<[string, Record<string, unknown>]>) => {
    setOcupado(true); setErro(null);
    for (const [fn, args] of passos) {
      const { error } = await supabaseExternal.rpc(fn, args);
      if (error) { setOcupado(false); setErro(error.message); return false; }
    }
    setOcupado(false); setForm(null); await recarregar(); return true;
  };
  const confirmar = async (g: Grupo) => {
    if (!form) return;
    const p = g.principal;
    const outros = g.itens.filter((x) => x.id !== p.id);
    if (form.tipo === "decidir") {
      const letra = caminho[g.chave] ?? "";
      // a principal vira a tarefa; as outras do mesmo assunto saem da lista junto, na lista do Renan (sem aviso nem tarefa)
      await rodar([
        ["decisao_aprovar", { p_id: p.id, p_responsavel: resp, p_prazo: prazo, p_obs: texto || null, p_opcao: letra || null }],
        ...outros.map((x) => ["decisao_aprovar", { p_id: x.id, p_responsavel: "renan", p_prazo: prazo, p_obs: `junto com a decisão ${p.id}`, p_opcao: null }] as [string, Record<string, unknown>]),
      ]);
    } else if (form.tipo === "recusar") {
      await rodar(g.itens.map((x) => ["decisao_recusar", { p_id: x.id, p_motivo: texto || null }] as [string, Record<string, unknown>]));
    } else if (form.tipo === "estrategia") {
      await rodar([["decisao_estrategia", { p_id: p.id, p_objetivo: texto, p_roas_piso: null, p_meta_posicao: null, p_revisar_em: somaDias(hoje, 30) }]]);
    } else {
      await pedirClaude(texto, p.id);
    }
  };
  const pedirClaude = async (t: string, decisaoId: number | null) => {
    if (t.trim().length < 3) return;
    setOcupado(true); setErro(null);
    const { error } = await supabaseExternal.from("agente_pedidos_claude" as never)
      .insert({ texto: t.trim(), decisao_id: decisaoId, por: perfil?.nome ?? null } as never);
    setOcupado(false);
    if (error) { setErro(/relation|does not exist|schema cache/i.test(error.message) ? "A fila do Claude começa a funcionar amanhã (o banco é preparado hoje às 22h37)." : error.message); return; }
    setForm(null); setGeral(false); setTexto("");
    await qc.invalidateQueries({ queryKey: ["decisoes", "pedidos"] });
  };
  const cancelarPedido = async (id: number) => {
    await supabaseExternal.from("agente_pedidos_claude" as never).update({ status: "cancelado" } as never).eq("id", id);
    await qc.invalidateQueries({ queryKey: ["decisoes", "pedidos"] });
  };

  const atalhos = (r?: Ref | null) => {
    if (!r?.tipo) return null;
    if (ehAds(r)) {
      const tela = r.mkt === "ml" ? `/ads-ml${r.campanha ? `?campanha=${encodeURIComponent(r.campanha)}` : ""}` : `/ads${r.anuncio ? `?c=${encodeURIComponent(r.anuncio)}` : ""}`;
      return (
        <>
          {r.campanha && <button type="button" className="gz-btn gz-btn--outline" onClick={() => setAdsAberto(r)}>Abrir o ADS</button>}
          {r.sku && <EditorPrecoPromo pedido={{ order_sn: "", marketplace: r.mkt === "ml" ? "mercadolivre" : "shopee", empresa: r.empresa === "svl" ? "SVL Store" : "ACZ Pet", canal: r.loja ?? (r.mkt === "ml" ? "Mercado Livre" : "Shopee"), skus: r.sku }} />}
          <a href={tela} className="gz-link" style={{ fontSize: 13 }}>tela de ADS</a>
        </>
      );
    }
    const link = (href: string, txt: string) => <a href={href} className="gz-btn gz-btn--outline">{txt}</a>;
    if (r.tipo === "compra") return link("/compras", `Abrir Compras${r.ordem ? ` (${r.ordem})` : ""}`);
    if (r.tipo === "contas") return link(`/contas-pagar${r.filtro ? `?filtro=${r.filtro}` : ""}`, "Abrir Contas a pagar");
    if (r.tipo === "caixa") return link("/fluxo-caixa", "Abrir Fluxo de caixa");
    if (r.tipo === "anuncio_estoque") return link(`/ia/anuncios?ver=estoque${r.sku ? `&q=${encodeURIComponent(r.sku)}` : ""}`, "Abrir o estoque dos anúncios");
    if (r.tipo === "estoque") return link(`/estoque${r.sku ? `?q=${encodeURIComponent(r.sku)}` : ""}`, "Abrir Estoque");
    if (r.tipo === "peso") return link("/separacao", "Abrir a Separação");
    return null;
  };

  const detalhe = (g: Grupo) => {
    const p = g.principal;
    const opcoes = (g.itens.find((x) => x.opcoes?.length)?.opcoes ?? []).filter((o) => o.acao !== "estrategia");
    const escolhido = caminho[g.chave] ?? opcoes[0]?.letra ?? "";
    const porque = g.org?.porque ?? p.porque;
    const respNome = d.equipe.find((e) => e.id === resp)?.nome ?? "";
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {porque && <div style={{ fontSize: 14 }}><b style={{ fontWeight: 600 }}>Por que está aqui: </b>{porque}</div>}
        <div style={{ display: "grid", gap: 6 }}>
          {g.itens.map((x) => (
            <div key={x.id} style={{ display: "grid", gridTemplateColumns: "96px minmax(0,1fr)", gap: 10, fontSize: 13.5 }}>
              <span style={{ color: "var(--pm-t3)", fontWeight: 500 }}>{deQuem(x.agente)}</span>
              <span style={{ minWidth: 0 }}>
                <span style={{ fontWeight: 500 }}>{x.o_que}</span>
                {x.detalhe ? <span style={{ color: "var(--pm-t2)" }}> · {x.detalhe}</span> : null}
                {x.nota ? <span style={{ display: "block", color: "var(--pm-at)", marginTop: 2 }}>{x.nota}</span> : null}
                {(x.dias_vista ?? 1) > 1 ? <span style={{ color: "var(--pm-t3)" }}> · {x.dias_vista}º dia</span> : null}
              </span>
            </div>
          ))}
        </div>
        {g.org?.recomendacao && <div style={{ fontSize: 13.5, color: "var(--pm-at)" }}><b style={{ fontWeight: 600 }}>O organizador recomenda: </b>{g.org.recomendacao}</div>}
        {opcoes.length > 0 && (
          <div role="radiogroup" aria-label="Caminhos" style={{ display: "grid", gap: 6, maxWidth: 760 }}>
            {opcoes.map((o) => {
              const on = escolhido === o.letra;
              return (
                <button key={o.letra} type="button" role="radio" aria-checked={on} onClick={() => setCaminho((c) => ({ ...c, [g.chave]: o.letra }))}
                  style={{ display: "flex", gap: 10, alignItems: "flex-start", textAlign: "left", padding: "9px 12px", borderRadius: 8, cursor: "pointer", font: "inherit", fontSize: 13.5, color: "var(--pm-t)",
                    background: "var(--pm-s)", border: `1px solid ${on ? "var(--pm-a)" : "var(--pm-b)"}`, boxShadow: on ? "0 0 0 1px var(--pm-a)" : "none" }}>
                  <span style={{ width: 22, height: 22, flex: "none", borderRadius: 11, display: "grid", placeItems: "center", fontSize: 12, fontWeight: 600,
                    background: on ? "var(--pm-a)" : "transparent", color: on ? "var(--pm-oa)" : "var(--pm-t2)", border: `1px solid ${on ? "var(--pm-a)" : "var(--pm-bc)"}` }}>{o.letra}</span>
                  <span style={{ minWidth: 0 }}><span style={{ fontWeight: 500 }}>{o.titulo}</span>{o.texto ? <span style={{ color: "var(--pm-t3)" }}> · {o.texto}</span> : null}</span>
                </button>
              );
            })}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="gz-btn gz-btn--primary" onClick={() => { if (escolhido) setCaminho((c) => ({ ...c, [g.chave]: escolhido })); abrirForm(g, "decidir"); }}>Decidir</button>
          {ehAds(p.ref) && <button type="button" className="gz-btn gz-btn--outline" onClick={() => abrirForm(g, "estrategia")}>É de propósito</button>}
          <button type="button" className="gz-btn gz-btn--outline" onClick={() => abrirForm(g, "recusar")}>Agora não</button>
          <button type="button" className="gz-btn gz-btn--text" onClick={() => abrirForm(g, "claude")}>Pedir ao Claude</button>
          <span style={{ flex: 1 }} />
          {atalhos(p.ref)}
        </div>
        {form?.chave === g.chave && (
          <div style={{ border: "1px solid var(--pm-b)", borderRadius: 8, padding: 12, background: "var(--pm-s)", display: "flex", flexDirection: "column", gap: 10, maxWidth: 760 }}>
            {form.tipo === "decidir" && (
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                <div style={{ fontSize: 13.5, flex: "1 1 100%" }}>Caminho: <b style={{ fontWeight: 600 }}>{opcoes.find((o) => o.letra === (caminho[g.chave] ?? escolhido))?.titulo ?? "quem fizer decide"}</b></div>
                <label style={{ display: "grid", gap: 4, fontSize: 12.5, color: "var(--pm-t3)" }}>Quem faz
                  <select value={resp} onChange={(e) => setResp(e.target.value)} className="gz-chip" style={{ height: 36 }}>{d.equipe.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}</select>
                </label>
                <label style={{ display: "grid", gap: 4, fontSize: 12.5, color: "var(--pm-t3)" }}>Prazo
                  <input type="date" value={prazo} min={hoje} onChange={(e) => setPrazo(e.target.value)} className="gz-chip" style={{ height: 36 }} />
                </label>
              </div>
            )}
            <textarea value={texto} onChange={(e) => setTexto(e.target.value)} rows={form.tipo === "claude" ? 3 : 2}
              style={{ width: "100%", font: "inherit", fontSize: 15, padding: 8, borderRadius: 6, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)" }}
              placeholder={form.tipo === "decidir" ? "Observação para quem vai fazer (opcional)" : form.tipo === "recusar" ? "Por que não? (opcional, ajuda a não sugerir de novo)" : form.tipo === "estrategia" ? "Qual é o objetivo? (ex.: chegar ao top 10 no Mercado Livre)" : "O que você quer que o Claude veja ou prepare sobre isto?"} />
            <div className="gz-nota">
              {form.tipo === "decidir" ? (resp === "renan" ? "Fica na sua lista de Em andamento. Ninguém é avisado." : `Vira tarefa para ${respNome} no quadro de Tarefas, com aviso no Discord.`)
                : form.tipo === "recusar" ? "Some da lista por 14 dias, mesmo que os relatórios apontem de novo."
                  : form.tipo === "estrategia" ? "O coordenador para de cobrar este ADS e passa a acompanhar. Revisão em 30 dias."
                    : "Entra na fila do Claude (lida a cada 30 min, das 7h às 20h, com o computador ligado). Ele analisa e prepara; o que mexe em marketplace, Tiny ou dinheiro volta aqui para você confirmar."}
            </div>
            {erro && <div style={{ fontSize: 13, color: "var(--pm-r)" }}>{erro}</div>}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="gz-btn gz-btn--primary" disabled={ocupado || (form.tipo === "decidir" && (!resp || !prazo)) || ((form.tipo === "estrategia" || form.tipo === "claude") && texto.trim().length < 3)} onClick={() => void confirmar(g)}>
                {ocupado ? "Gravando…" : form.tipo === "decidir" ? "Confirmar decisão" : form.tipo === "recusar" ? "Confirmar" : form.tipo === "estrategia" ? "Registrar estratégia" : "Mandar para a fila"}
              </button>
              <button type="button" className="gz-btn gz-btn--text" disabled={ocupado} onClick={() => setForm(null)}>Cancelar</button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const tabela = (lista: Grupo[], titulo2?: string) => (
    <>
      {titulo2 && <h2 className="gz-h2" style={{ marginTop: 18 }}>{titulo2}</h2>}
      <table className="gz-table">
        <thead><tr><th style={{ width: "34%" }}>Assunto</th><th className="hidden md:table-cell">O que está acontecendo</th><th className="hidden md:table-cell">Agentes</th><th className="r">Em jogo</th><th className="r">Prazo</th></tr></thead>
        <tbody>
          {lista.map((g) => {
            const on = aberto === g.chave;
            const sku = primeiroSku(g.principal.sku ?? g.principal.ref?.sku);
            const foto = sku ? fotos.get(sku) : null;
            const resumo = g.org?.porque ?? g.principal.porque ?? g.principal.o_que;
            const pz = g.principal.prazo ? (g.principal.prazo <= hoje ? "hoje" : ddmm(g.principal.prazo)) : g.faixa === "agora" ? "hoje" : "—";
            return [
              <tr key={g.chave} tabIndex={0} aria-expanded={on} onClick={() => setAberto(on ? null : g.chave)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setAberto(on ? null : g.chave); } }}
                style={{ cursor: "pointer", background: on ? "var(--pm-as)" : undefined }}>
                <td>
                  <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                    {foto ? <img src={foto} alt="" loading="lazy" style={{ width: 36, height: 36, borderRadius: 6, objectFit: "cover", border: "1px solid var(--pm-b)", flex: "none" }} />
                      : <span aria-hidden style={{ width: 36, height: 36, borderRadius: 6, border: "1px dashed var(--pm-bc)", flex: "none" }} />}
                    <span style={{ width: 8, height: 8, borderRadius: 4, background: corTom(g.principal.tom), flex: "none" }} aria-label={g.principal.tom === "red" ? "urgente" : g.principal.tom === "amber" ? "atenção" : "acompanhar"} />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ fontWeight: 600, display: "block" }}>{titulo(g)}</span>
                      <span className="gz-nota">{sku ?? deQuem(g.principal.agente)}{g.itens.length > 1 ? ` · ${g.itens.length} sinais` : ""}</span>
                    </span>
                  </div>
                </td>
                <td className="hidden md:table-cell" style={{ color: "var(--pm-t2)" }}>{resumo}</td>
                <td className="hidden md:table-cell">{agentesDe(g).map((a) => <span key={a} className="gz-status" style={{ margin: "0 4px 4px 0" }}>{deQuem(a)}</span>)}</td>
                <td className="r">{g.valor > 0 ? brlMil(g.valor) : "—"}</td>
                <td className="r">{pz}</td>
              </tr>,
              on ? <tr key={`${g.chave}-d`}><td colSpan={5} style={{ background: "var(--pm-hv)", padding: "14px 16px 16px" }}>{detalhe(g)}</td></tr> : null,
            ];
          })}
        </tbody>
      </table>
    </>
  );

  const nAgora = daFaixa("agora").length;
  const nSemana = daFaixa("semana").length;
  const abas: [Aba, string, number][] = [
    ["agora", "Agora", nAgora], ["semana", "Esta semana", nSemana], ["claude", "Com o Claude", pendentesClaude],
    ["andamento", "Em andamento", d.andamento.length + d.estrategias.length], ["decididas", "Decididas", d.recentes.length],
  ];
  const semanaLista = visiveis.filter((g) => g.faixa === "semana");
  const acompanharLista = visiveis.filter((g) => g.faixa === "acompanhar");
  const statusPedido: Record<string, string> = { fila: "na fila", trabalhando: "o Claude está trabalhando", pronto: "pronto para você", erro: "não deu certo", cancelado: "cancelado" };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {adsAberto?.campanha && (adsAberto.mkt === "ml"
        ? <AnaliseAnuncioAds ml={{ item: null }} campaignId={adsAberto.campanha} nome={adsAberto.nome ?? "Campanha"} onFechar={() => setAdsAberto(null)} />
        : <AnaliseAnuncioAds shopId={adsAberto.shop ?? undefined} campaignId={adsAberto.campanha} nome={adsAberto.nome ?? "Anúncio"} onFechar={() => setAdsAberto(null)} />)}
      <div>
        <div className="gz-crumbs">Visão › <b>Decisões</b></div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 6 }}>
          <div>
            <h1 className="gz-title">Decisões do dia</h1>
            <div className="gz-nota">
              {d.geradoEm ? `${d.organizadoPor === "agente" ? "organizado pelo Claude" : "montado pelo coordenador"} ${diaSP(d.geradoEm) === hoje ? "hoje" : "em " + ddmm(diaSP(d.geradoEm))} às ${horaSP(d.geradoEm)}` : "ainda não montado hoje"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <a href="/relatorios" className="gz-btn gz-btn--outline">Relatórios do dia</a>
            <button type="button" className="gz-btn gz-btn--primary" onClick={() => { setGeral((v) => !v); setErro(null); setTexto(""); }}>Pedir ao Claude</button>
          </div>
        </div>
      </div>
      {geral && (
        <div style={{ border: "1px solid var(--pm-b)", borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8, maxWidth: 760 }}>
          <label htmlFor="ped-geral" className="gz-nota">O que você quer que o Claude veja ou prepare? (análise, rascunho de compra, plano; nada é executado sem você)</label>
          <textarea id="ped-geral" value={texto} onChange={(e) => setTexto(e.target.value)} rows={3}
            style={{ width: "100%", font: "inherit", fontSize: 15, padding: 8, borderRadius: 6, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)" }} />
          {erro && <div style={{ fontSize: 13, color: "var(--pm-r)" }}>{erro}</div>}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="gz-btn gz-btn--primary" disabled={ocupado || texto.trim().length < 3} onClick={() => void pedirClaude(texto, null)}>{ocupado ? "Gravando…" : "Mandar para a fila"}</button>
            <button type="button" className="gz-btn gz-btn--text" onClick={() => setGeral(false)}>Cancelar</button>
          </div>
        </div>
      )}
      <div className="gz-tabs" role="tablist">
        {abas.map(([k, nome, n]) => (
          <button key={k} type="button" role="tab" aria-selected={aba === k} className="gz-tab" data-on={aba === k ? "true" : undefined} onClick={() => { setAba(k); setAberto(null); setForm(null); }}>
            {nome}<small>{n}</small>
          </button>
        ))}
      </div>

      {(aba === "agora" || aba === "semana") && (
        <>
          <div className="gz-filtros" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label className="gz-search"><input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto, SKU ou assunto" aria-label="Buscar" /></label>
            <button type="button" className="gz-chip" data-on={!agente ? "true" : undefined} onClick={() => setAgente("")}>Todos os agentes</button>
            {agentesPresentes.map((a) => <button key={a} type="button" className="gz-chip" data-on={agente === a ? "true" : undefined} onClick={() => setAgente(agente === a ? "" : a)}>{deQuem(a)}</button>)}
          </div>
          {visiveis.length === 0 ? <div className="gz-nota" style={{ padding: "24px 0" }}>{busca || agente ? "Nada com esse filtro." : aba === "agora" ? "Nada custando dinheiro hoje." : "Nada para esta semana."}</div>
            : aba === "agora" ? tabela(visiveis)
              : <>{semanaLista.length > 0 && tabela(semanaLista)}{acompanharLista.length > 0 && tabela(acompanharLista, "Só acompanhar")}</>}
        </>
      )}

      {aba === "claude" && (
        pedidos == null ? <div className="gz-nota" style={{ padding: "24px 0" }}>A fila do Claude começa a funcionar amanhã: o banco é preparado hoje às 22h37.</div>
          : pedidos.length === 0 ? <div className="gz-nota" style={{ padding: "24px 0" }}>Nenhum pedido ao Claude. Use "Pedir ao Claude" no topo ou dentro de uma decisão.</div>
            : (
              <table className="gz-table">
                <thead><tr><th>Pedido</th><th>Situação</th><th className="hidden md:table-cell">Quando</th><th /></tr></thead>
                <tbody>{pedidos.map((p) => (
                  <tr key={p.id}>
                    <td><div style={{ fontWeight: 500 }}>{p.texto}</div>{p.resposta && <div style={{ color: "var(--pm-t2)", marginTop: 6, whiteSpace: "pre-wrap" }}>{p.resposta}</div>}</td>
                    <td><span className="gz-status"><i style={{ background: p.status === "pronto" ? "var(--pm-g)" : p.status === "erro" ? "var(--pm-r)" : p.status === "trabalhando" ? "var(--pm-am)" : "var(--pm-t3)" }} />{statusPedido[p.status] ?? p.status}</span></td>
                    <td className="hidden md:table-cell gz-nota">{ddmm(diaSP(p.criado_em))} {horaSP(p.criado_em)}{p.por ? ` · ${p.por}` : ""}</td>
                    <td className="r">{p.status === "fila" && <button type="button" className="gz-btn gz-btn--text" onClick={() => void cancelarPedido(p.id)}>cancelar</button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            )
      )}

      {aba === "andamento" && (
        <>
          {d.andamento.length === 0 && d.estrategias.length === 0 && <div className="gz-nota" style={{ padding: "24px 0" }}>Nada em andamento.</div>}
          {d.andamento.length > 0 && (
            <table className="gz-table">
              <thead><tr><th>Decisão</th><th>Quem faz</th><th className="r">Prazo</th><th /></tr></thead>
              <tbody>{d.andamento.map((x) => (
                <tr key={x.id}>
                  <td><div style={{ fontWeight: 500 }}>{x.o_que}</div><div className="gz-nota">{deQuem(x.agente)}{x.opcao_escolhida ? ` · ${x.opcao_escolhida}` : ""}{x.sumiu_em ? ` · não aparece mais nos relatórios desde ${ddmm(x.sumiu_em)}` : ""}</div></td>
                  <td>{x.responsavel_nome ?? x.responsavel ?? "—"}</td>
                  <td className="r" style={{ color: x.atrasada ? "var(--pm-r)" : undefined }}>{ddmm(x.prazo_tarefa)}{x.atrasada ? " · atrasada" : ""}</td>
                  <td className="r">
                    <button type="button" className="gz-btn gz-btn--outline" disabled={ocupado} onClick={() => void rodar([["decisao_concluir", { p_id: x.id, p_obs: null }]])}>Feita</button>
                    <button type="button" className="gz-btn gz-btn--text" disabled={ocupado} onClick={() => void rodar([["decisao_reabrir", { p_id: x.id }]])}>voltar para a lista</button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          )}
          {d.estrategias.length > 0 && (
            <>
              <h2 className="gz-h2" style={{ marginTop: 8 }}>Estratégias em acompanhamento</h2>
              <table className="gz-table">
                <thead><tr><th>Estratégia</th><th className="hidden md:table-cell">Hoje</th><th className="r">Revisar em</th></tr></thead>
                <tbody>{d.estrategias.map((e) => (
                  <tr key={e.id}><td><div style={{ fontWeight: 500 }}>{e.nome}</div><div className="gz-nota">{e.objetivo}</div></td>
                    <td className="hidden md:table-cell" style={{ color: "var(--pm-t2)" }}>{e.hoje ?? "—"}</td>
                    <td className="r">{e.revisar_em ? ddmm(e.revisar_em) : "—"}</td></tr>
                ))}</tbody>
              </table>
              <div className="gz-nota">Para ajustar ou encerrar uma estratégia, use o painel em Relatórios.</div>
            </>
          )}
        </>
      )}

      {aba === "decididas" && (
        d.recentes.length === 0 ? <div className="gz-nota" style={{ padding: "24px 0" }}>Nada decidido nos últimos 10 dias.</div> : (
          <table className="gz-table">
            <thead><tr><th>Decisão</th><th>Como terminou</th><th /></tr></thead>
            <tbody>{d.recentes.map((x) => (
              <tr key={x.id}>
                <td><div style={{ fontWeight: 500 }}>{x.o_que}</div><div className="gz-nota">{deQuem(x.agente)}{x.obs_conclusao || x.motivo ? ` · ${x.obs_conclusao || x.motivo}` : ""}</div></td>
                <td>{x.status === "feita" ? "feita" : `recusada · volta em ${ddmm(x.silenciar_ate)}`}</td>
                <td className="r"><button type="button" className="gz-btn gz-btn--text" disabled={ocupado} onClick={() => void rodar([["decisao_reabrir", { p_id: x.id }]])}>reabrir</button></td>
              </tr>
            ))}</tbody>
          </table>
        )
      )}
    </div>
  );
}
