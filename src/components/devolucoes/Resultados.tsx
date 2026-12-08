// ============================================================================
// Aba "Resultados" de /devolucoes (29/out/2026, pedido do dono: "aba de
// resultados, perdas totais e etc"). Tudo vem da RPC devolucao_resultados
// (view_devolucao_erros: Shopee + Mercado Livre, uma linha por caso); aqui só
// apresentação e o drill (devolucao_resultados_casos → PainelCaso).
//
// Dinheiro, nas palavras da tela:
//   Reembolsado ao cliente   = o que o cliente recebeu de volta.
//   Saiu do nosso bolso      = descontado de nós − compensado pelo marketplace.
//   Produto que não voltou   = CMV dos casos em que o produto ficou com o cliente/extraviou.
//   Perda total              = saiu do bolso + produto que não voltou.
// ============================================================================
import { Copiavel } from "./Copiavel";
import { useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";

import { Botao, Cartao, Numero, Selo, tabela, td, th } from "@/components/producao/ui";
import { Foto, Segmento, Spinner } from "@/components/separacao/ui/kit";
import { PainelCaso } from "./PainelCaso";
import {
  brl, casoFilaDeErro, dia, GRUPO_CAUSA_PT, lerCasosResultado, lerResultados, listarCausas, motivoPt, NF_ESTADO_PT, periodoJanela,
  type CasoErro, type Empresa, type JanelaResultados, type ResultadosDevolucao,
} from "@/lib/devolucoes";

const JANELAS: Array<{ id: JanelaResultados; nome: string }> = [
  { id: "mes", nome: "Mês atual" }, { id: "3m", nome: "3 meses" }, { id: "6m", nome: "6 meses" }, { id: "12m", nome: "12 meses" }, { id: "ano", nome: "Este ano" },
];
const MKT_PT: Record<string, string> = { shopee: "Shopee", mercadolivre: "Mercado Livre" };
const EMP_PT: Record<string, string> = { ottz: "Ottz / ACZ", svl: "SVL / Bumi" };
const COR_GRUPO: Record<string, string> = {
  separacao: "var(--pm-r)", embalagem: "var(--pm-am)", transportadora: "var(--pm-azul, #3b82f6)", produto: "#a855f7", cliente: "var(--pm-t3)", outro: "var(--pm-t3)", peso: "#0ea5e9",
};

const pct = (n: number, d: number, casas = 1) => (d > 0 ? `${((n / d) * 100).toLocaleString("pt-BR", { maximumFractionDigits: casas, minimumFractionDigits: casas })}%` : "—");
const int = (n: number) => n.toLocaleString("pt-BR");
const mesPt = (iso: string) => {
  const [y, m] = iso.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(".", "");
};

type Drill = { titulo: string; grupo?: string | null; causa?: string | null; separador?: string | null; sku?: string | null; nf?: string | null; peso?: boolean | null };

export function Resultados({ empresa, janela, onJanela }: { empresa: Empresa | "ambas"; janela: JanelaResultados; onJanela: (j: JanelaResultados) => void }) {
  const { de, ate } = useMemo(() => periodoJanela(janela), [janela]);
  const q = useQuery({
    queryKey: ["devolucoes", "resultados", de, ate, empresa],
    queryFn: () => lerResultados(de, ate, empresa),
    staleTime: 5 * 60_000, placeholderData: undefined,
  });
  const causasQ = useQuery({ queryKey: ["devolucoes", "causas"], queryFn: listarCausas, staleTime: 10 * 60_000 });
  const [drill, setDrill] = useState<Drill | null>(null);
  const [aberto, setAberto] = useState<CasoErro | null>(null);
  const [verMotivos, setVerMotivos] = useState(false);
  const [verClasses, setVerClasses] = useState(false);
  const r = q.data;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Segmento<JanelaResultados> ops={JANELAS} valor={janela} onValor={onJanela} />
        <span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>{dia(de)} a {dia(ate)} · pela data da devolução/reclamação</span>
        <div style={{ flex: 1 }} />
        <Botao onClick={() => void q.refetch()} disabled={q.isFetching}>{q.isFetching ? <Spinner /> : null} Atualizar</Botao>
      </div>

      {q.isError && (
        <div style={{ padding: 12, borderRadius: 12, background: "var(--pm-rs)", color: "var(--pm-r)", fontSize: 12.5 }}>
          Não deu para ler os resultados: {(q.error as Error).message}
        </div>
      )}

      {!r && !q.isError && (
        <div style={{ padding: 40, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, color: "var(--pm-t3)" }}><Spinner /> Somando os casos do período…</div>
      )}

      {r && (
        <>
          <Totais r={r} onDrill={setDrill} />

          <NotasDevolucao r={r} onDrill={setDrill} />

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 14 }}>
            <PorMes r={r} />
            <PorLoja r={r} />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 14 }}>
            <PorCausa r={r} onDrill={setDrill} />
            <PorPessoa r={r} onDrill={setDrill} />
          </div>

          <PorSku r={r} onDrill={setDrill} />

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: 14 }}>
            <Cartao titulo="Motivo informado pelo cliente" direita={<Botao tom="fantasma" onClick={() => setVerMotivos((v) => !v)}>{verMotivos ? "esconder" : "ver"}</Botao>}>
              {verMotivos ? (
                <table style={tabela}>
                  <thead><tr><th style={th}>Marketplace</th><th style={th}>Motivo</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>Perda total</th></tr></thead>
                  <tbody>
                    {r.por_motivo.map((m, i) => (
                      <tr key={i}><td style={td}>{MKT_PT[m.marketplace]}</td><td style={td}>{motivoPt(m.motivo)}</td><td style={{ ...td, textAlign: "right" }}>{int(m.casos)}</td><td style={{ ...td, textAlign: "right" }}>{brl(m.perda_total)}</td></tr>
                    ))}
                  </tbody>
                </table>
              ) : <div style={{ fontSize: 12, color: "var(--pm-t3)" }}>{r.por_motivo.length} motivos diferentes no período. O motivo é o que o cliente escolheu no marketplace; a causa (acima) é a nossa leitura.</div>}
            </Cartao>
            <Cartao titulo="Como cada caso terminou" direita={<Botao tom="fantasma" onClick={() => setVerClasses((v) => !v)}>{verClasses ? "esconder" : "ver"}</Botao>}>
              {verClasses ? (
                <table style={tabela}>
                  <thead><tr><th style={th}>Marketplace</th><th style={th}>Situação</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>Perda total</th></tr></thead>
                  <tbody>
                    {r.por_classe.map((c, i) => (
                      <tr key={i}><td style={td}>{MKT_PT[c.marketplace]}</td><td style={td}>{c.classe.replace(/^\d\d\s/, "")}</td><td style={{ ...td, textAlign: "right" }}>{int(c.casos)}</td><td style={{ ...td, textAlign: "right" }}>{brl(c.perda_total)}</td></tr>
                    ))}
                  </tbody>
                </table>
              ) : <div style={{ fontSize: 12, color: "var(--pm-t3)" }}>Quem pagou o reembolso (nós, a Shopee, o ML), se o produto voltou, disputas ganhas e perdidas.</div>}
            </Cartao>
          </div>

          {drill && (
            <DrillCasos de={de} ate={ate} empresa={empresa} drill={drill} onFechar={() => setDrill(null)} onAbrir={setAberto} />
          )}
        </>
      )}

      {aberto && (
        <PainelCaso caso={casoFilaDeErro(aberto)} causas={causasQ.data ?? []} onFechar={() => setAberto(null)} onMudou={() => { void q.refetch(); }} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Totais({ r, onDrill }: { r: ResultadosDevolucao; onDrill: (d: Drill) => void }) {
  const t = r.totais;
  const naoDescontado = Math.max(t.reembolsado - t.descontado, 0);
  const armazem = t.armazem_ressarcido ?? 0;
  const clicavel: CSSProperties = { textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer", color: "inherit", font: "inherit" };
  const grade: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", gap: 14 };
  return (
    <Cartao>
      <div style={grade}>
        <Numero rotulo="Perda total" valor={brl(t.perda_total)} tom="r" sub="dinheiro + produto que não voltou" />
        <Numero rotulo="Saiu do nosso bolso" valor={brl(t.perda_liquida)} sub={`reembolsado ${brl(t.reembolsado)} · não descontado de nós ${brl(naoDescontado)} · ressarcido depois ${brl(t.compensado)}`} />
        <Numero rotulo="Shopee ressarciu (perdas dela)" valor={brl((t.compensado_shopee ?? 0) + armazem)} tom="g"
          sub={`${int(t.casos_compensados ?? 0)} casos: ${brl(t.compensado_shopee ?? 0)} já descontados acima${armazem > 0 ? ` · + ${brl(armazem)} de ${int(t.armazem_lancamentos ?? 0)} itens perdidos no armazém do Full (sem pedido, não entra na perda)` : ""}`} />
        <button type="button" style={clicavel} onClick={() => onDrill({ titulo: "Pedidos acima do limite de peso do envio", peso: true })}>
          <Numero rotulo="Limite de peso do envio" valor={int(t.acima_limite ?? 0)} tom={(t.acima_limite ?? 0) > 0 ? "a" : "g"}
            sub={`casos de pedido acima do limite (Entrega Rápida 10 kg, Turbo 18, demais 30) · perda ${brl(t.acima_limite_perda ?? 0)} · ver os casos`} />
        </button>
        <Numero rotulo="Produto que não voltou" valor={brl(t.cmv_perdido)} tom="a" sub="a custo (CMV)" />
        <Numero rotulo="Casos" valor={int(t.casos)} sub={`${pct(t.casos, t.pedidos, 2)} dos ${int(t.pedidos)} pedidos · ${int(t.em_aberto)} em aberto`} />
        <Numero rotulo="Produto voltou" valor={int(t.produto_voltou)} sub={`${pct(t.produto_voltou, t.casos)} dos casos`} />
        <Numero rotulo="Causa confirmada" valor={pct(t.classificados, t.casos)} tom={t.classificados / Math.max(t.casos, 1) < 0.3 ? "a" : "g"} sub="o resto é a causa provável pelo motivo (ou pelo peso do pedido)" />
      </div>
      <div style={{ fontSize: 11.5, color: "var(--pm-t3)", marginTop: 10, lineHeight: 1.5 }}>
        <b style={{ fontWeight: 600 }}>Como ler:</b> "saiu do nosso bolso" é o reembolso que foi descontado de nós menos o que o marketplace devolveu (compensação, cobertura).
        "Produto que não voltou" é o custo da mercadoria nos casos em que o cliente ficou com ela ou o pacote extraviou e o reembolso foi nosso. A causa vem da resposta dada no painel do caso ou da entrada no galpão; sem isso, é a causa provável pelo motivo que o cliente escolheu. "Item faltando" em pedido que passava do limite de peso do envio vai para "Limite de peso": a Shopee só aceita o pacote até o limite e a bancada manda o que cabe. O peso é o do cadastro (kit pela composição) ou o do nome do produto, o maior dos dois.
      </div>
    </Cartao>
  );
}

function NotasDevolucao({ r, onDrill }: { r: ResultadosDevolucao; onDrill: (d: Drill) => void }) {
  const linhas = r.por_nf ?? [];
  if (linhas.length === 0) return null;
  const ordem = ["falta", "pendente", "na_fila", "sem_nota_venda", "emitida", "aguardando", "do_marketplace", "fora_regra", "nao_precisa", "sem_dado"];
  const ord = [...linhas].sort((a, b) => ordem.indexOf(a.estado) - ordem.indexOf(b.estado));
  const precisam = linhas.filter((l) => ["emitida", "falta", "pendente", "na_fila"].includes(l.estado)).reduce((s, l) => s + l.casos, 0);
  const emitidas = linhas.find((l) => l.estado === "emitida")?.casos ?? 0;
  const faltam = linhas.find((l) => l.estado === "falta")?.casos ?? 0;
  return (
    <Cartao titulo="Nota fiscal de devolução" direita={<span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>clique numa linha para ver os pedidos</span>}>
      <div style={{ fontSize: 12.5, marginBottom: 8 }}>
        Dos <b>{int(precisam)}</b> casos que pedem nota de devolução, <b style={{ color: "var(--pm-g)" }}>{int(emitidas)}</b> já têm ({pct(emitidas, precisam)})
        {faltam > 0 ? <> e <b style={{ color: "var(--pm-r)" }}>{int(faltam)} ainda não têm nenhuma</b></> : null}.
      </div>
      <table style={tabela}>
        <thead><tr><th style={th}>Situação</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>Valor da venda</th><th style={th}>O que quer dizer</th></tr></thead>
        <tbody>
          {ord.map((l) => {
            const e = NF_ESTADO_PT[l.estado] ?? { rotulo: l.estado, tom: "n" as const, ajuda: "" };
            return (
              <tr key={l.estado} className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => onDrill({ titulo: e.rotulo, nf: l.estado })}>
                <td style={{ ...td, whiteSpace: "nowrap" }}><Selo tom={e.tom}>{e.rotulo}</Selo></td>
                <td style={{ ...td, textAlign: "right", fontWeight: 600 }}>{int(l.casos)}</td>
                <td style={{ ...td, textAlign: "right" }}>{brl(l.venda ?? 0)}</td>
                <td style={{ ...td, color: "var(--pm-t3)", fontSize: 12 }}>{e.ajuda}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ fontSize: 11.5, color: "var(--pm-t3)", marginTop: 8 }}>
        Pedem nota: cancelado com NF, falha na entrega, extravio e reembolso (com ou sem o produto voltar). A conferência procura a nota de venda do pedido e uma devolução autorizada que a referencie (Tiny, emissor do sistema e devolução automática); roda a cada 30 minutos.
      </div>
    </Cartao>
  );
}

function Barra({ v, max, cor = "var(--pm-a)" }: { v: number; max: number; cor?: string }) {
  const w = max > 0 ? Math.max(2, Math.round((v / max) * 100)) : 0;
  return <span style={{ display: "inline-block", width: 90, height: 6, borderRadius: 3, background: "var(--pm-s2)", verticalAlign: "middle" }}><span style={{ display: "block", width: `${w}%`, height: "100%", borderRadius: 3, background: cor }} /></span>;
}

function PorMes({ r }: { r: ResultadosDevolucao }) {
  const max = Math.max(...r.por_mes.map((m) => m.perda_total), 0);
  return (
    <Cartao titulo="Por mês">
      <table style={tabela}>
        <thead><tr><th style={th}>Mês</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>% pedidos</th><th style={{ ...th, textAlign: "right" }}>Ressarcido</th><th style={{ ...th, textAlign: "right" }}>Bolso</th><th style={{ ...th, textAlign: "right" }}>Produto</th><th style={{ ...th, textAlign: "right" }}>Perda total</th><th style={th} /></tr></thead>
        <tbody>
          {r.por_mes.map((m) => (
            <tr key={m.mes}>
              <td style={td}>{mesPt(m.mes)}</td>
              <td style={{ ...td, textAlign: "right" }}>{int(m.casos)}</td>
              <td style={{ ...td, textAlign: "right", color: "var(--pm-t2)" }}>{pct(m.casos, m.pedidos, 2)}</td>
              <td style={{ ...td, textAlign: "right", color: "var(--pm-g)" }}>{brl(m.compensado ?? 0)}</td>
              <td style={{ ...td, textAlign: "right" }}>{brl(m.perda_liquida)}</td>
              <td style={{ ...td, textAlign: "right" }}>{brl(m.cmv_perdido)}</td>
              <td style={{ ...td, textAlign: "right", fontWeight: 600 }}>{brl(m.perda_total)}</td>
              <td style={td}><Barra v={m.perda_total} max={max} cor="var(--pm-r)" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Cartao>
  );
}

function PorLoja({ r }: { r: ResultadosDevolucao }) {
  return (
    <Cartao titulo="Por marketplace e loja">
      <table style={tabela}>
        <thead><tr><th style={th}>Loja</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>% pedidos</th><th style={{ ...th, textAlign: "right" }}>Reembolsado</th><th style={{ ...th, textAlign: "right" }}>Ressarcido</th><th style={{ ...th, textAlign: "right" }}>Bolso</th><th style={{ ...th, textAlign: "right" }}>Produto</th><th style={{ ...th, textAlign: "right" }}>Perda total</th></tr></thead>
        <tbody>
          {r.por_marketplace.map((m, i) => (
            <tr key={i}>
              <td style={td}>{MKT_PT[m.marketplace]} <span style={{ color: "var(--pm-t3)" }}>· {m.empresa ? EMP_PT[m.empresa] : "?"}</span></td>
              <td style={{ ...td, textAlign: "right" }}>{int(m.casos)}</td>
              <td style={{ ...td, textAlign: "right", color: "var(--pm-t2)" }}>{pct(m.casos, m.pedidos, 2)}</td>
              <td style={{ ...td, textAlign: "right" }}>{brl(m.reembolsado)}</td>
              <td style={{ ...td, textAlign: "right", color: "var(--pm-g)" }}>{brl(m.compensado ?? 0)}</td>
              <td style={{ ...td, textAlign: "right" }}>{brl(m.perda_liquida)}</td>
              <td style={{ ...td, textAlign: "right" }}>{brl(m.cmv_perdido)}</td>
              <td style={{ ...td, textAlign: "right", fontWeight: 600 }}>{brl(m.perda_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 11.5, color: "var(--pm-t3)", marginTop: 8 }}>
        Mercado Livre: só reclamações (mediações e devoluções); cancelamento de compra fica de fora. Quando o ML cobre o reembolso, nada sai do nosso bolso.
      </div>
    </Cartao>
  );
}

function PorCausa({ r, onDrill }: { r: ResultadosDevolucao; onDrill: (d: Drill) => void }) {
  const [abertos, setAbertos] = useState<Record<string, boolean>>({ separacao: true, embalagem: true });
  const tot = r.totais;
  const maxG = Math.max(...r.por_grupo.map((g) => g.perda_total), 0);
  return (
    <Cartao titulo="Por causa" direita={<span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>clique na linha para ver os casos</span>}>
      <table style={tabela}>
        <thead><tr><th style={th}>Causa</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>% casos</th><th style={{ ...th, textAlign: "right" }}>Ressarcido</th><th style={{ ...th, textAlign: "right" }}>Perda total</th><th style={th} /></tr></thead>
        <tbody>
          {r.por_grupo.map((g) => {
            const causas = r.por_causa.filter((c) => c.grupo === g.grupo);
            const on = !!abertos[g.grupo];
            return [
              <tr key={g.grupo} style={{ cursor: "pointer", background: "var(--pm-s2)" }} onClick={() => setAbertos((a) => ({ ...a, [g.grupo]: !on }))}>
                <td style={{ ...td, fontWeight: 600 }}>
                  <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: COR_GRUPO[g.grupo] ?? "var(--pm-t3)", marginRight: 8 }} />
                  {GRUPO_CAUSA_PT[g.grupo] ?? g.grupo}
                  <span style={{ color: "var(--pm-t3)", fontWeight: 500, marginLeft: 6, fontSize: 11 }}>{on ? "▾" : "▸"}</span>
                  {g.grupo === "peso" ? <Selo tom="azul">pelo peso do pedido</Selo> : g.classificados === 0 && g.casos > 0 && <Selo tom="a">só provável</Selo>}
                </td>
                <td style={{ ...td, textAlign: "right", fontWeight: 600 }}>{int(g.casos)}</td>
                <td style={{ ...td, textAlign: "right", color: "var(--pm-t2)" }}>{pct(g.casos, tot.casos)}</td>
                <td style={{ ...td, textAlign: "right", color: "var(--pm-g)" }}>{(g.compensado ?? 0) > 0 ? brl(g.compensado ?? 0) : "—"}</td>
                <td style={{ ...td, textAlign: "right", fontWeight: 600 }}>{brl(g.perda_total)}</td>
                <td style={td}><Barra v={g.perda_total} max={maxG} cor={COR_GRUPO[g.grupo]} /></td>
              </tr>,
              ...(on ? causas.map((c) => (
                <tr key={`${g.grupo}:${c.causa}`} className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => onDrill({ titulo: c.causa_nome ?? c.causa ?? "Outro", causa: c.causa, grupo: c.causa ? null : g.grupo })}>
                  <td style={{ ...td, paddingLeft: 30 }}>{c.causa_nome ?? c.causa ?? "Outro"} <span style={{ fontSize: 11, color: "var(--pm-t3)" }}>· {int(c.classificados)} confirmados</span></td>
                  <td style={{ ...td, textAlign: "right" }}>{int(c.casos)}</td>
                  <td style={{ ...td, textAlign: "right", color: "var(--pm-t2)" }}>{pct(c.casos, tot.casos)}</td>
                  <td style={{ ...td, textAlign: "right", color: "var(--pm-g)" }}>{(c.compensado ?? 0) > 0 ? brl(c.compensado ?? 0) : "—"}</td>
                  <td style={{ ...td, textAlign: "right" }}>{brl(c.perda_total)}</td>
                  <td style={td} />
                </tr>
              )) : []),
            ];
          })}
        </tbody>
      </table>
    </Cartao>
  );
}

function PorPessoa({ r, onDrill }: { r: ResultadosDevolucao; onDrill: (d: Drill) => void }) {
  return (
    <Cartao titulo="Por quem finalizou a TAG" direita={<span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>erros nossos = separação + embalagem</span>}>
      {r.por_pessoa.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>Nenhum caso do período tem TAG finalizada com nome. O crédito vem do Monitoramento ("Finalizando como").</div>
      ) : (
        <table style={tabela}>
          <thead><tr><th style={th}>Pessoa</th><th style={{ ...th, textAlign: "right" }}>Pedidos finalizados</th><th style={{ ...th, textAlign: "right" }}>Casos</th><th style={{ ...th, textAlign: "right" }}>Erros nossos</th><th style={{ ...th, textAlign: "right" }}>% erros</th><th style={{ ...th, textAlign: "right" }}>Perda total</th></tr></thead>
          <tbody>
            {r.por_pessoa.map((p) => {
              const taxa = p.pedidos_finalizados > 0 ? p.erros_nossos / p.pedidos_finalizados : 0;
              return (
                <tr key={p.separador} className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => onDrill({ titulo: `Casos de ${p.separador}`, separador: p.separador })}>
                  <td style={{ ...td, fontWeight: 600 }}>{p.separador}</td>
                  <td style={{ ...td, textAlign: "right" }}>{int(p.pedidos_finalizados)}</td>
                  <td style={{ ...td, textAlign: "right" }}>{int(p.casos)}</td>
                  <td style={{ ...td, textAlign: "right" }}>{int(p.erros_nossos)}</td>
                  <td style={{ ...td, textAlign: "right", fontWeight: 600, color: taxa > 0.02 ? "var(--pm-r)" : taxa > 0.01 ? "var(--pm-am)" : "var(--pm-g)" }}>{pct(p.erros_nossos, p.pedidos_finalizados, 2)}</td>
                  <td style={{ ...td, textAlign: "right" }}>{brl(p.perda_total)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div style={{ fontSize: 11.5, color: "var(--pm-t3)", marginTop: 8 }}>
        "Casos" conta tudo que voltou de um pedido que a pessoa finalizou (inclusive transportadora e cliente). "Erros nossos" são só os de separação e embalagem — e a maioria ainda é causa provável, não confirmada. Login compartilhado ("Separacao 1") não diz quem foi.
      </div>
    </Cartao>
  );
}

function PorSku({ r, onDrill }: { r: ResultadosDevolucao; onDrill: (d: Drill) => void }) {
  return (
    <Cartao titulo="Produtos que mais perdem" direita={<span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>20 maiores por perda total</span>}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))", gap: 8 }}>
        {r.por_sku.map((s) => (
          <button key={s.sku} type="button" className="pm-hv" onClick={() => onDrill({ titulo: `${s.sku} · ${s.nome_produto ?? ""}`, sku: s.sku })}
            style={{ display: "flex", gap: 10, alignItems: "center", textAlign: "left", padding: 8, borderRadius: 10, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", color: "var(--pm-t)" }}>
            <Foto src={s.foto} alt={s.nome_produto ?? s.sku} tam={44} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.nome_produto ?? ""}>{s.nome_produto ?? "—"}</div>
              <div style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>
                {s.sku} · {int(s.casos)} casos
                {s.separacao > 0 && <> · <span style={{ color: "var(--pm-r)" }}>{s.separacao} separação</span></>}
                {s.embalagem > 0 && <> · <span style={{ color: "var(--pm-am)" }}>{s.embalagem} embalagem</span></>}
              </div>
            </div>
            <div style={{ fontWeight: 700, fontSize: 13, whiteSpace: "nowrap" }}>{brl(s.perda_total)}</div>
          </button>
        ))}
      </div>
    </Cartao>
  );
}

// ---------------------------------------------------------------------------
// Drill: lista de casos de um recorte

function DrillCasos({ de, ate, empresa, drill, onFechar, onAbrir }: { de: string; ate: string; empresa: Empresa | "ambas"; drill: Drill; onFechar: () => void; onAbrir: (c: CasoErro) => void }) {
  const q = useQuery({
    queryKey: ["devolucoes", "resultados-casos", de, ate, empresa, drill.grupo ?? null, drill.causa ?? null, drill.separador ?? null, drill.sku ?? null, drill.nf ?? null, drill.peso ?? null],
    queryFn: () => lerCasosResultado({ de, ate, empresa, grupo: drill.grupo, causa: drill.causa, separador: drill.separador, sku: drill.sku, nf: drill.nf, peso: drill.peso }),
    staleTime: 60_000, placeholderData: undefined,
  });
  const casos = q.data ?? [];
  const ORIGEM: Record<string, { txt: string; tom: "g" | "azul" | "n" }> = { resposta: { txt: "confirmada", tom: "g" }, entrada: { txt: "no galpão", tom: "azul" }, provavel: { txt: "provável", tom: "n" }, peso: { txt: "pelo peso", tom: "azul" } };
  return (
    <Cartao titulo={<>Casos · {drill.titulo}</>} direita={<Botao tom="fantasma" onClick={onFechar}>fechar</Botao>}>
      {q.isLoading ? <div style={{ display: "flex", gap: 8, alignItems: "center", color: "var(--pm-t3)" }}><Spinner /> lendo…</div> : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table style={tabela}>
              <thead><tr>
                <th style={th}>Data</th><th style={th}>Loja</th><th style={th}>Pedido</th><th style={th}>Produto</th><th style={th}>Motivo</th><th style={th}>Causa</th><th style={th}>Quem</th>
                <th style={{ ...th, textAlign: "right" }}>Reembolso</th><th style={{ ...th, textAlign: "right" }}>Ressarcido</th><th style={{ ...th, textAlign: "right" }}>Bolso</th><th style={{ ...th, textAlign: "right" }}>Produto</th><th style={th}>Voltou</th><th style={th}>Peso</th><th style={th}>NF de devolução</th>
              </tr></thead>
              <tbody>
                {casos.map((c) => (
                  <tr key={`${c.marketplace}:${c.case_id}`} className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => onAbrir(c)}>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{dia(c.data)}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{MKT_PT[c.marketplace]} <span style={{ color: "var(--pm-t3)" }}>{c.empresa ? EMP_PT[c.empresa] : ""}</span></td>
                    <td style={{ ...td, fontSize: 12 }}><Copiavel valor={c.order_sn ?? c.case_id} /></td>
                    <td style={{ ...td, maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={c.nome_produto ?? ""}>{c.sku ? <b style={{ fontWeight: 600 }}>{c.sku}</b> : null} {c.nome_produto ?? ""}</td>
                    <td style={td}>{motivoPt(c.motivo)}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{c.causa_nome ?? c.causa ?? "—"} <Selo tom={ORIGEM[c.causa_origem]?.tom ?? "n"}>{ORIGEM[c.causa_origem]?.txt ?? c.causa_origem}</Selo></td>
                    <td style={td}>{c.separador ?? "—"}</td>
                    <td style={{ ...td, textAlign: "right" }}>{brl(c.valor_reembolsado)}</td>
                    <td style={{ ...td, textAlign: "right", color: c.compensado > 0 ? "var(--pm-g)" : "var(--pm-t3)" }}>{c.compensado > 0 ? brl(c.compensado) : "—"}</td>
                    <td style={{ ...td, textAlign: "right", color: c.perda_liquida > 0 ? "var(--pm-r)" : undefined }}>{brl(c.perda_liquida)}</td>
                    <td style={{ ...td, textAlign: "right", color: c.cmv_perdido > 0 ? "var(--pm-am)" : undefined }}>{brl(c.cmv_perdido)}</td>
                    <td style={td}>{c.produto_voltou ? <Selo tom="g">sim</Selo> : c.em_aberto ? <Selo tom="n">em aberto</Selo> : <Selo tom="r">não</Selo>}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {c.peso_kg != null ? <span style={{ color: c.acima_limite ? "var(--pm-am)" : "var(--pm-t2)", fontWeight: c.acima_limite ? 600 : 400 }}>{c.peso_kg.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} kg{c.limite_kg != null ? ` / ${c.limite_kg}` : ""}</span> : "—"}
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }} title={[NF_ESTADO_PT[c.nf_estado ?? "sem_dado"]?.ajuda, c.venda_nf ? `venda NF ${c.venda_nf}` : null, c.nf_motor_detalhe].filter(Boolean).join(" · ")}>
                      <Selo tom={NF_ESTADO_PT[c.nf_estado ?? "sem_dado"]?.tom ?? "n"}>{c.devolucao_nf ? `NF ${c.devolucao_nf}` : NF_ESTADO_PT[c.nf_estado ?? "sem_dado"]?.rotulo ?? c.nf_estado}</Selo>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--pm-t3)", marginTop: 8 }}>
            {casos.length >= 200 ? "Mostrando os 200 de maior perda. " : `${casos.length} casos. `}
            Clique num caso para abrir o painel e confirmar a causa — a causa confirmada substitui a provável aqui.
          </div>
        </>
      )}
    </Cartao>
  );
}
