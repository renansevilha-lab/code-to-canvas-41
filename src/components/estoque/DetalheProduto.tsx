// Painel do produto da tela Estoque (saldo no Tiny por depósito, Fulls, extrato e lançamento de entrada/saída/balanço),
// separado da rota em 09/dez/2026 para servir também à visão Estoque de IA › Anúncios. Mesmas chamadas de antes:
// edge function `estoque` (Tiny) e RPCs estoque_sistema_* (produtos controlados só pelo sistema).
// Usa as classes gz-*: o lugar que mostrar o painel precisa estar dentro de .gz-ui.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { cn } from "@/lib/utils";
import { dataHoraBR } from "@/lib/fiscal";
import { usePerfil } from "@/hooks/usePerfil";
import { VinculosProduto } from "@/components/estoque/VinculosProduto";

export const N = (v: number | null | undefined, casas = 0) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { maximumFractionDigits: casas }));
export const BRL = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
export const VERMELHO = "#DC2626", AMBAR = "#D97706", VERDE = "#059669", ROXO = "var(--pm-a)";
export const lerNumero = (t: string) => Number(t.trim().replace(/\./g, "").replace(",", "."));

/** chama a edge function `estoque` com a sessão de quem está logado */
export async function chamarEstoque<T = any>(corpo: Record<string, unknown>): Promise<{ ok: boolean; status: number; j: T | null }> {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { ok: false, status: 401, j: { erro: "Entre de novo para continuar" } as T };
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/estoque`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY, "Content-Type": "application/json" }, body: JSON.stringify(corpo),
  });
  const j = (await r.json().catch(() => null)) as T | null;
  return { ok: r.ok && (j as any)?.ok !== false, status: r.status, j };
}


/** produto controlado só pelo sistema e o saldo dele no livro do app */
export type Sis = { sku: string; saldo: number; desde: string; obs: string | null; por: string | null; balanco_em: string | null; produzido_30d: number; saida_30d: number; ultimo_mov_em: string | null };

/** os produtos controlados pelo sistema (poucos): um mapa sku → saldo. Sem a view (ou sem acesso), segue vazio. */
export function useEstoqueSistema() {
  return useQuery({
    queryKey: ["estoque-sistema"], staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_estoque_sistema_saldo" as never)
        .select("sku, saldo, desde, obs, por, balanco_em, produzido_30d, saida_30d, ultimo_mov_em");
      if (error) return new Map<string, Sis>();
      return new Map(((data ?? []) as Sis[]).map((s) => [s.sku, s]));
    },
  });
}


type Deposito = { id: number | null; nome: string; saldo: number; reservado: number; disponivel: number; desconsiderar: boolean };
type Mov = { em: string | null; tipo: string; qtd: number | null; origem: string; ref: string | null; por: string | null; obs: string | null; ok: boolean | null };
type Detalhe = {
  ok: boolean; erro?: string; dias: number;
  produto: { sku: string; nome: string; tipo: string | null; custo: number | null };
  tiny: { ok: boolean; erro?: string; saldo?: number; reservado?: number; disponivel?: number; depositos?: Deposito[]; geral?: Deposito | null };
  fulls: { marketplace: string; shop_id: number | null; warehouse: string | null; sku_marketplace: string | null; sellable: number | null; reserved: number | null; in_transit: number | null; unsellable: number | null; atualizado_em: string | null }[];
  kits_que_levam: { sku_kit: string; nome_kit: string | null; quantidade: number }[];
  extrato: Mov[];
};
export const TIPO_MOV: Record<string, { txt: string; cor: string }> = { E: { txt: "Entrada", cor: VERDE }, S: { txt: "Saída", cor: VERMELHO }, B: { txt: "Balanço", cor: AMBAR } };
const MKT: Record<string, string> = { amazon: "Amazon", mercadolivre: "Mercado Livre", ml: "Mercado Livre", shopee: "Shopee" };

export function DetalheProduto({ sku, sis, onMudou }: { sku: string; sis: Sis | null; onMudou: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const admin = !!perfil?.modulos.includes("todos");
  const [ativar, setAtivar] = useState(false);
  const q = useQuery({
    queryKey: ["estoque-produto", sku], staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: async () => { const r = await chamarEstoque<Detalhe>({ modulo: "produto", sku }); if (!r.ok || !r.j) throw new Error((r.j as any)?.erro ?? `não foi possível ler (${r.status})`); return r.j; },
  });
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["estoque-produto", sku] }); void qc.invalidateQueries({ queryKey: ["estoque-vinculos", sku] }); onMudou(); };
  if (q.isLoading) return <div className="gz-nota" style={{ padding: 16 }}>Lendo o Tiny agora…</div>;
  if (q.error || !q.data) return <div className="gz-nota" style={{ padding: 16, color: VERMELHO }}>{String((q.error as Error)?.message ?? "sem dados")}</div>;
  const d = q.data;
  const fisico = String(d.produto.tipo ?? "S") === "S";
  const extratoTiny = sis ? d.extrato.filter((m) => !String(m.origem).startsWith("sis_")) : d.extrato;
  return (
    <div className="flex flex-col gap-5" style={{ padding: "16px 18px 20px" }}>
      {sis && <PainelSistema sku={sku} sis={sis} custo={d.produto.custo} admin={admin} onMudou={recarregar} />}
      <div className="grid gap-6" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))" }}>
        <section className="flex flex-col gap-2">
          <h3 className="gz-h2" style={{ fontSize: 14 }}>No Tiny agora, por depósito{sis ? " (não vale para este produto)" : ""}</h3>
          {!d.tiny.ok ? <span className="gz-nota" style={{ color: VERMELHO }}>{d.tiny.erro}</span> : (
            <table className="gz-table">
              <thead><tr><th>Depósito</th><th className="r">Saldo</th><th className="r">Reservado</th><th className="r">Disponível</th></tr></thead>
              <tbody>
                {(d.tiny.depositos ?? []).map((x) => (
                  <tr key={`${x.id}-${x.nome}`} style={{ opacity: x.saldo === 0 && x.reservado === 0 ? 0.55 : 1 }}>
                    <td>{x.nome}{x.desconsiderar && <span className="gz-nota"> · não conta no saldo</span>}</td>
                    <td className="r" style={{ fontWeight: 600, color: x.saldo < 0 ? VERMELHO : undefined }}>{N(x.saldo)}</td><td className="r">{N(x.reservado)}</td><td className="r">{N(x.disponivel)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <span className="gz-nota">Custo no cadastro: {BRL(d.produto.custo)}. O Tiny envia aos marketplaces o disponível (saldo menos reservado).</span>
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="gz-h2" style={{ fontSize: 14 }}>Nos Fulls (lido dos marketplaces)</h3>
          {!d.fulls.length ? <span className="gz-nota">Este produto não está em nenhum Full com este código.</span> : (
            <table className="gz-table">
              <thead><tr><th>Onde</th><th className="r">Disponível</th><th className="r">Reservado</th><th className="r">A caminho</th><th className="r">Inutilizável</th></tr></thead>
              <tbody>{d.fulls.map((x, i) => (
                <tr key={i}><td title={x.sku_marketplace ?? ""}>{MKT[x.marketplace] ?? x.marketplace}{x.warehouse ? ` · ${x.warehouse}` : ""}</td><td className="r">{N(x.sellable)}</td><td className="r">{N(x.reserved)}</td><td className="r">{N(x.in_transit)}</td><td className="r" style={{ color: Number(x.unsellable ?? 0) > 0 ? AMBAR : undefined }}>{N(x.unsellable)}</td></tr>
              ))}</tbody>
            </table>
          )}
          {d.kits_que_levam.length > 0 && (
            <span className="gz-nota">
              {d.kits_que_levam.length} kit{d.kits_que_levam.length === 1 ? "" : "s"} saem deste estoque: {d.kits_que_levam.slice(0, 8).map((k) => `${k.sku_kit} (${N(k.quantidade)}×)`).join(", ")}{d.kits_que_levam.length > 8 ? "…" : ""}
            </span>
          )}
        </section>
      </div>
      {!sis && fisico && d.tiny.ok && d.tiny.geral && <Lancar sku={sku} saldo={d.tiny.geral.saldo} onFeito={recarregar} />}
      <VinculosProduto sku={sku} tipo={String(d.produto.tipo ?? "S")} controladoAqui={!!sis} admin={admin} abrirAtivar={() => setAtivar(true)} />
      {!sis && fisico && admin && ativar && <AtivarSistema sku={sku} saldoTiny={d.tiny.geral?.saldo ?? null} onFeito={() => { setAtivar(false); recarregar(); }} onCancelar={() => setAtivar(false)} />}
      <section className="flex flex-col gap-2">
        <h3 className="gz-h2" style={{ fontSize: 14 }}>{sis ? `O que o sistema lançou no Tiny nos últimos ${d.dias} dias (antes do controle pelo sistema)` : `O que o sistema lançou nos últimos ${d.dias} dias`}</h3>
        {!extratoTiny.length ? <span className="gz-nota">Nenhum lançamento do sistema neste produto no período.</span> : (
          <div className="overflow-x-auto">
            <table className="gz-table">
              <thead><tr><th>Quando</th><th>Tipo</th><th className="r">Quantidade</th><th>Origem</th><th>Referência</th><th>Quem</th><th>Observação</th></tr></thead>
              <tbody>{extratoTiny.map((m, i) => {
                const t = TIPO_MOV[m.tipo] ?? { txt: m.tipo, cor: "var(--pm-t3)" };
                return (
                  <tr key={i} style={{ opacity: m.ok === false ? 0.7 : 1 }}>
                    <td style={{ whiteSpace: "nowrap" }}>{dataHoraBR(m.em)}</td>
                    <td><span className="gz-status"><i style={{ background: t.cor }} />{t.txt}</span></td>
                    <td className="r" style={{ fontWeight: 600 }}>{m.tipo === "S" ? "−" : m.tipo === "E" ? "+" : "="}{N(m.qtd)}</td>
                    <td>{m.origem}</td><td className="gz-nota">{m.ref ?? "—"}</td><td className="gz-nota">{m.por ?? "—"}</td>
                    <td className="gz-nota" style={{ color: m.ok === false ? AMBAR : undefined }}>{m.obs ?? "—"}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        <span className="gz-nota">Só aparece o que saiu do sistema (vendas com nota do sistema, compras, envios ao Full, produção, contagem, falta e lançamentos feitos aqui). O que o Tiny baixou sozinho ou foi lançado na tela dele não aparece: a API do Tiny não entrega o extrato.</span>
      </section>
    </div>
  );
}

const campo: React.CSSProperties = { height: 34, padding: "0 10px", border: "1px solid var(--pm-bc)", borderRadius: 6, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" };
function Lancar({ sku, saldo, onFeito }: { sku: string; saldo: number; onFeito: () => void }) {
  const [tipo, setTipo] = useState<"E" | "S" | "B">("E");
  const [qtd, setQtd] = useState("");
  const [obs, setObs] = useState("");
  const [previa, setPrevia] = useState<{ saldo_hoje: number; saldo_depois: number; reservado: number; aviso: string | null; chave: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const n = Number(qtd.trim().replace(/\./g, "").replace(",", "."));
  const valido = qtd.trim() !== "" && Number.isFinite(n) && n >= 0 && (tipo === "B" || n > 0) && obs.trim().length >= 3;
  const chave = `${tipo}|${n}|${obs.trim()}`;
  const corpo = { modulo: "lancar", sku, tipo, quantidade: n, obs: obs.trim() };
  async function conferir() {
    setOcupado(true);
    const r = await chamarEstoque<any>(corpo);
    setOcupado(false);
    if (!r.ok) { toast.error(r.j?.erro ?? "Não foi possível conferir"); return; }
    setPrevia({ saldo_hoje: r.j.saldo_hoje, saldo_depois: r.j.saldo_depois, reservado: r.j.reservado, aviso: r.j.aviso ?? null, chave });
  }
  async function lancar() {
    if (!previa || previa.chave !== chave) return;
    setOcupado(true);
    const r = await chamarEstoque<any>({ ...corpo, confirmar: true });
    setOcupado(false);
    if (!r.ok) { toast.error(r.j?.erro ?? "O Tiny não aceitou o lançamento"); return; }
    toast.success(r.j?.nada ? "O saldo já era esse: nada foi lançado" : `Lançado no Tiny: saldo ${N(r.j?.saldo_antes)} → ${N(r.j?.saldo_depois)}`);
    setQtd(""); setObs(""); setPrevia(null); onFeito();
  }
  const pronta = previa && previa.chave === chave;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="gz-h2" style={{ fontSize: 14 }}>Lançar no estoque (depósito Geral do Tiny)</h3>
      <div className="flex flex-wrap items-end gap-3">
        <div className="gz-filtros flex gap-1">
          {(["E", "S", "B"] as const).map((t) => <button key={t} type="button" className="gz-chip" data-on={tipo === t} onClick={() => { setTipo(t); setPrevia(null); }}>{TIPO_MOV[t].txt}</button>)}
        </div>
        <label className="flex flex-col gap-1" style={{ width: 150 }}><span className="gz-nota">{tipo === "B" ? "Saldo que vai ficar" : "Quantidade"}</span>
          <input style={campo} inputMode="decimal" value={qtd} onChange={(e) => { setQtd(e.target.value); setPrevia(null); }} placeholder={tipo === "B" ? `hoje ${N(saldo)}` : "unidades"} />
        </label>
        <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 240 }}><span className="gz-nota">Motivo (vai na observação do lançamento no Tiny)</span>
          <input style={campo} value={obs} maxLength={200} onChange={(e) => { setObs(e.target.value); setPrevia(null); }} placeholder="ex.: avaria, contagem da prateleira, brinde" />
        </label>
        {!pronta ? <button type="button" className="gz-btn gz-btn--outline" disabled={!valido || ocupado} onClick={() => void conferir()}>{ocupado ? "Conferindo…" : "Conferir"}</button>
          : <button type="button" className="gz-btn gz-btn--primary" disabled={ocupado} onClick={() => void lancar()}>{ocupado ? "Lançando…" : "Confirmar no Tiny"}</button>}
      </div>
      {pronta && (
        <span className="gz-nota" style={{ color: previa.aviso ? AMBAR : undefined }}>
          Saldo do Geral: <b>{N(previa.saldo_hoje)}</b> → <b>{N(previa.saldo_depois)}</b> ({N(previa.reservado)} reservados){previa.aviso ? ` · ${previa.aviso}` : ""}
        </span>
      )}
      {tipo === "B" && <span className="gz-nota">Balanço troca o saldo pelo número digitado. Pedido já separado que ainda não baixou no Tiny está no saldo, mas não na prateleira.</span>}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ Controle pelo sistema
type MovSis = { id: number; tipo: "E" | "S" | "B"; quantidade: number; custo_unit: number | null; origem: string; ref: string | null; descricao: string | null; obs: string | null; por: string | null; em: string };
const ORIGEM_SIS: Record<string, string> = {
  sis_inicial: "Saldo de partida", sis_producao: "Produção", sis_venda: "Venda", sis_full: "Envio ao Full", sis_manual: "Lançamento", sis_estorno: "Estorno",
};

/** Produto controlado só pelo sistema: saldo, extrato com saldo linha a linha, estorno e lançamento (nada vai ao Tiny). */
function PainelSistema({ sku, sis, custo, admin, onMudou }: { sku: string; sis: Sis; custo: number | null; admin: boolean; onMudou: () => void }) {
  const qc = useQueryClient();
  const [ocupado, setOcupado] = useState<number | "sync" | "sair" | null>(null);
  const [todos, setTodos] = useState(false);
  const movQ = useQuery({
    queryKey: ["estoque-sis-mov", sku], staleTime: 0, gcTime: 0, placeholderData: undefined,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("estoque_movimento" as never)
        .select("id, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em")
        .eq("sku", sku).like("origem", "sis_%").gte("em", sis.desde)
        .order("em", { ascending: true }).order("id", { ascending: true }).limit(2000);
      if (error) throw error;
      return (data ?? []) as MovSis[];
    },
  });
  const recarregar = () => { void qc.invalidateQueries({ queryKey: ["estoque-sis-mov", sku] }); onMudou(); };
  // saldo depois de cada lançamento (o balanço troca o saldo) e quem já foi estornado
  const linhas = useMemo(() => {
    const ms = movQ.data ?? [];
    const estornado = new Map<number, MovSis>();
    for (const m of ms) if (m.origem === "sis_estorno" && m.ref?.startsWith("m:")) estornado.set(Number(m.ref.slice(2)), m);
    let saldo = 0;
    const comSaldo = ms.map((m) => {
      const q = Number(m.quantidade);
      saldo = m.tipo === "B" ? q : m.tipo === "E" ? saldo + q : saldo - q;
      return { ...m, saldo, estorno: estornado.get(m.id) ?? null };
    });
    return comSaldo.reverse();
  }, [movQ.data]);
  const saldoAtual = Number(sis.saldo);

  async function estornar(m: MovSis) {
    const sinal = m.tipo === "E" ? -1 : 1;
    const depois = saldoAtual + sinal * Number(m.quantidade);
    const motivo = window.prompt(
      `Estornar "${m.descricao ?? ORIGEM_SIS[m.origem] ?? m.origem}" (${m.tipo === "E" ? "+" : "−"}${N(m.quantidade)})?\n\n` +
      `O saldo do sistema vai de ${N(saldoAtual)} para ${N(depois)}. Nada vai ao Tiny.\n\nEscreva o motivo:`,
    );
    if (motivo == null) return;
    if (motivo.trim().length < 3) { toast.error("Escreva o motivo (3 letras ou mais)"); return; }
    setOcupado(m.id);
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_estornar" as never, { p_id: m.id, p_motivo: motivo.trim() } as never);
    setOcupado(null);
    if (error) { toast.error(error.message); return; }
    toast.success(`Estornado. Saldo agora: ${N((data as { saldo?: number } | null)?.saldo ?? depois)}`);
    recarregar();
  }
  async function sincronizar() {
    setOcupado("sync");
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_sincronizar" as never, { p_sku: sku } as never);
    setOcupado(null);
    if (error) { toast.error(error.message); return; }
    const r = (data ?? {}) as { producao?: number; vendas?: number; envios_full?: number; estornos?: number };
    const n = (r.producao ?? 0) + (r.vendas ?? 0) + (r.envios_full ?? 0) + (r.estornos ?? 0);
    toast.success(n ? `Atualizado: ${r.producao ?? 0} lote(s), ${r.vendas ?? 0} venda(s), ${r.envios_full ?? 0} envio(s) ao Full, ${r.estornos ?? 0} estorno(s) automático(s)` : "Nada novo: o estoque do sistema já estava em dia");
    recarregar();
  }
  async function sair() {
    if (!window.confirm(`Voltar o ${sku} ao controle pelo Tiny?\n\nO saldo passa a ser o do Tiny de novo e o sistema para de lançar produção, vendas e envios deste produto. O histórico do sistema fica guardado.`)) return;
    setOcupado("sair");
    const { error } = await supabaseExternal.rpc("estoque_sistema_desativar" as never, { p_sku: sku } as never);
    setOcupado(null);
    if (error) { toast.error(error.message); return; }
    toast.success("O produto voltou ao controle pelo Tiny");
    onMudou();
  }

  const visiveis = todos ? linhas : linhas.slice(0, 30);
  return (
    <section className="flex flex-col gap-3" style={{ border: `1px solid ${ROXO}`, borderRadius: 10, padding: 14, background: "var(--pm-bg)" }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="gz-h2" style={{ fontSize: 15, color: ROXO }}>Estoque controlado pelo sistema</h3>
          <span className="gz-nota" style={{ maxWidth: 760 }}>
            Desde {dataHoraBR(sis.desde)}. Lote encerrado na Produção entra sozinho; vendas que saem do galpão (Shopee, Mercado Livre e TikTok, com os kits abertos) e envios ao Full marcados como enviados saem sozinhos, a cada 10 minutos.
            Pedido cancelado e lote reaberto são estornados sozinhos. Nada disso vai ao Tiny.
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="gz-btn gz-btn--outline" disabled={ocupado != null} onClick={() => void sincronizar()}>
            <RefreshCw className={cn("h-4 w-4", ocupado === "sync" && "animate-spin")} /> Atualizar agora
          </button>
          {admin && <button type="button" className="gz-btn gz-btn--text" disabled={ocupado != null} onClick={() => void sair()}>voltar ao Tiny</button>}
        </div>
      </div>
      <div className="gz-kpis">
        <div className="gz-kpi"><span className="gz-nota">Saldo no galpão</span><b style={{ fontSize: 22, color: saldoAtual < 0 ? VERMELHO : undefined }}>{N(saldoAtual)}</b><span className="gz-nota">{custo ? `${BRL(Math.max(saldoAtual, 0) * custo)} ao custo` : "sem custo no cadastro"}</span></div>
        <div className="gz-kpi"><span className="gz-nota">Produzido em 30 dias</span><b style={{ fontSize: 20 }}>{N(sis.produzido_30d)}</b><span className="gz-nota">lotes encerrados</span></div>
        <div className="gz-kpi"><span className="gz-nota">Saiu em 30 dias</span><b style={{ fontSize: 20 }}>{N(sis.saida_30d)}</b><span className="gz-nota">vendas do galpão e envios ao Full</span></div>
        <div className="gz-kpi"><span className="gz-nota">Última contagem</span><b style={{ fontSize: 16 }}>{sis.balanco_em ? dataHoraBR(sis.balanco_em) : "—"}</b><span className="gz-nota">o saldo parte dela</span></div>
      </div>
      <LancarSistema sku={sku} saldo={saldoAtual} onFeito={recarregar} />
      {movQ.error ? <span className="gz-nota" style={{ color: VERMELHO }}>Não foi possível ler o extrato: {String((movQ.error as Error).message)}</span> : (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>Quando</th><th>Tipo</th><th>Origem</th><th className="r">Quantidade</th><th className="r">Saldo</th><th>Descrição</th><th>Quem</th><th className="r" /></tr></thead>
            <tbody>
              {movQ.isLoading && <tr><td colSpan={8} className="gz-nota">Carregando…</td></tr>}
              {!movQ.isLoading && !linhas.length && <tr><td colSpan={8} className="gz-nota">Nenhum lançamento ainda.</td></tr>}
              {visiveis.map((m) => {
                const t = TIPO_MOV[m.tipo] ?? { txt: m.tipo, cor: "var(--pm-t3)" };
                const podeEstornar = (m.tipo === "E" || m.tipo === "S") && m.origem !== "sis_estorno" && !m.estorno;
                return (
                  <tr key={m.id} style={{ opacity: m.estorno ? 0.55 : 1 }}>
                    <td style={{ whiteSpace: "nowrap" }}>{dataHoraBR(m.em)}</td>
                    <td><span className="gz-status"><i style={{ background: t.cor }} />{t.txt}</span></td>
                    <td>{ORIGEM_SIS[m.origem] ?? m.origem}</td>
                    <td className="r" style={{ fontWeight: 600, textDecoration: m.estorno ? "line-through" : undefined }}>{m.tipo === "S" ? "−" : m.tipo === "E" ? "+" : "="}{N(m.quantidade)}</td>
                    <td className="r" style={{ color: m.saldo < 0 ? VERMELHO : undefined }}>{N(m.saldo)}</td>
                    <td className="gz-nota" style={{ maxWidth: 420 }}>
                      {m.descricao ?? "—"}{m.obs ? ` · ${m.obs}` : ""}
                      {m.estorno && <span style={{ display: "block", color: AMBAR }}>estornado em {dataHoraBR(m.estorno.em)} por {m.estorno.por ?? "—"}{m.estorno.obs ? `: ${m.estorno.obs}` : ""}</span>}
                    </td>
                    <td className="gz-nota">{m.por ?? "—"}</td>
                    <td className="r">
                      {podeEstornar && (
                        <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28, padding: "0 10px" }} disabled={ocupado != null} onClick={() => void estornar(m)}>
                          {ocupado === m.id ? "Estornando…" : "Estornar"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {linhas.length > 30 && (
        <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }} onClick={() => setTodos(!todos)}>
          {todos ? "mostrar só os 30 mais recentes" : `mostrar todos os ${linhas.length} lançamentos`}
        </button>
      )}
      <span className="gz-nota">
        Estornar lança o contrário agora (o lançamento original fica riscado). Balanço não se estorna: faça uma nova contagem.
        A venda sai do saldo na data do pedido; ao contar, conte também o que já foi vendido e ainda está na prateleira esperando a separação.
      </span>
    </section>
  );
}

function LancarSistema({ sku, saldo, onFeito }: { sku: string; saldo: number; onFeito: () => void }) {
  const [tipo, setTipo] = useState<"E" | "S" | "B">("E");
  const [qtd, setQtd] = useState("");
  const [obs, setObs] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const n = lerNumero(qtd);
  const valido = qtd.trim() !== "" && Number.isFinite(n) && n >= 0 && (tipo === "B" || n > 0) && obs.trim().length >= 3;
  const depois = tipo === "B" ? n : tipo === "E" ? saldo + n : saldo - n;
  async function lancar() {
    const txt = tipo === "B" ? `Contagem: o saldo do ${sku} passa a ser ${N(n)}` : `${TIPO_MOV[tipo].txt} de ${N(n)} no ${sku}`;
    if (!window.confirm(`${txt}?\n\nSaldo do sistema: ${N(saldo)} → ${N(depois)}. Fica só no sistema (não vai ao Tiny).\nMotivo: ${obs.trim()}`)) return;
    setOcupado(true);
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_lancar" as never, { p_sku: sku, p_tipo: tipo, p_qtd: n, p_obs: obs.trim() } as never);
    setOcupado(false);
    if (error) { toast.error(error.message); return; }
    const r = (data ?? {}) as { saldo_antes?: number; saldo_depois?: number };
    toast.success(`Lançado no sistema: saldo ${N(r.saldo_antes)} → ${N(r.saldo_depois)}`);
    setQtd(""); setObs(""); onFeito();
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="gz-filtros flex gap-1">
        {(["E", "S", "B"] as const).map((t) => <button key={t} type="button" className="gz-chip" data-on={tipo === t} onClick={() => setTipo(t)}>{t === "B" ? "Contagem" : TIPO_MOV[t].txt}</button>)}
      </div>
      <label className="flex flex-col gap-1" style={{ width: 150 }}><span className="gz-nota">{tipo === "B" ? "Saldo contado" : "Quantidade"}</span>
        <input style={campo} inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} placeholder={tipo === "B" ? `hoje ${N(saldo)}` : "unidades"} />
      </label>
      <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 240 }}><span className="gz-nota">Motivo</span>
        <input style={campo} value={obs} maxLength={200} onChange={(e) => setObs(e.target.value)} placeholder="ex.: contagem da prateleira, avaria, amostra" />
      </label>
      <button type="button" className="gz-btn gz-btn--primary" disabled={!valido || ocupado} onClick={() => void lancar()}>{ocupado ? "Lançando…" : "Lançar no sistema"}</button>
      {valido && <span className="gz-nota" style={{ width: "100%" }}>Saldo do sistema: <b>{N(saldo)}</b> → <b style={{ color: depois < 0 ? VERMELHO : undefined }}>{N(depois)}</b></span>}
    </div>
  );
}

/** Só o administrador: passar um produto para o controle pelo sistema, com o saldo contado de partida. */
function AtivarSistema({ sku, saldoTiny, onFeito, onCancelar }: { sku: string; saldoTiny: number | null; onFeito: () => void; onCancelar: () => void }) {
  const [qtd, setQtd] = useState("");
  const [obs, setObs] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const n = lerNumero(qtd);
  const valido = qtd.trim() !== "" && Number.isFinite(n) && n >= 0;
  async function ativar() {
    if (!window.confirm(
      `Passar o ${sku} para o controle pelo sistema, com saldo de partida ${N(n)}?\n\n` +
      `Daqui em diante a produção, as vendas e os envios ao Full deste produto entram e saem só no sistema; o Lançar no Tiny da Produção some para ele.\n` +
      `O saldo do Tiny (${N(saldoTiny)}) não é mexido e continua sendo o que o Tiny manda aos marketplaces.`,
    )) return;
    setOcupado(true);
    const { data, error } = await supabaseExternal.rpc("estoque_sistema_ativar" as never, { p_sku: sku, p_saldo: n, p_obs: obs.trim() || null } as never);
    setOcupado(false);
    if (error) { toast.error(error.message); return; }
    toast.success(`${sku} agora é controlado pelo sistema (saldo ${N((data as { saldo?: number } | null)?.saldo ?? n)})`);
    onFeito();
  }
  return (
    <section className="flex flex-col gap-2">
      <h3 className="gz-h2" style={{ fontSize: 14 }}>Vincular ao estoque do sistema</h3>
      <span className="gz-nota">Informe o saldo contado agora na prateleira: é o ponto de partida do estoque do sistema.</span>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1" style={{ width: 170 }}><span className="gz-nota">Saldo contado agora</span>
          <input style={campo} inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} placeholder={saldoTiny != null ? `Tiny diz ${N(saldoTiny)}` : "unidades"} />
        </label>
        <label className="flex flex-col gap-1" style={{ flex: 1, minWidth: 240 }}><span className="gz-nota">Observação (opcional)</span>
          <input style={campo} value={obs} maxLength={200} onChange={(e) => setObs(e.target.value)} placeholder="ex.: contagem da prateleira em 07/12" />
        </label>
        <button type="button" className="gz-btn gz-btn--primary" disabled={!valido || ocupado} onClick={() => void ativar()}>{ocupado ? "Vinculando…" : "Vincular"}</button>
        <button type="button" className="gz-btn gz-btn--text" onClick={onCancelar}>cancelar</button>
      </div>
    </section>
  );
}
