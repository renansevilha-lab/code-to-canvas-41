// Produção › Hoje (layout novo, 23/dez/2026): abre no que pede ação. Números do dia e da semana, o que está rodando,
// os próximos da fila (com a matéria-prima de cada um), a farinha disponível e o que está chegando.
import { useMemo } from "react";
import { Botao, Selo } from "../ui";
import { CartaoLote } from "../Painel";
import {
  farinhaCurta, int, kg, periodoBR, useBigBags, useEstoqueAcabado, useFotos, useInsumos, useLotes, useOrdensProducao, useParametros,
  type OrdemProducao,
} from "@/lib/producao";
import { CartaoAcao, Foto, Kpi, Ponto, Secao, diaSP, fmtDia, hojeISO, kgCurto, partesFarinha, ritmoLote, useChegandoMp } from "./comum";

export type AreaProducao = "hoje" | "fila" | "materia" | "lotes" | "fichas";

export function Hoje({ onIr, onIrLote, onProduzir, onIniciar }: {
  onIr: (a: AreaProducao) => void; onIrLote: (id: number) => void; onProduzir: (op: OrdemProducao) => void; onIniciar: () => void;
}) {
  const abertos = useLotes("aberta");
  const lotes = useLotes("todas", 80);
  const ops = useOrdensProducao(false);
  const bags = useBigBags();
  const insumos = useInsumos();
  const params = useParametros();
  const chegando = useChegandoMp();
  const acabado = useEstoqueAcabado((params.data ?? []).map((p) => p.sku));

  const hoje = hojeISO();
  const ontem = new Date(Date.now() - 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const encerrados = (lotes.data ?? []).filter((l) => l.status === "encerrada");
  const boasDe = (dia: string) => encerrados.filter((l) => diaSP(l.fim_em) === dia).reduce((t, l) => t + (l.boas || 0), 0);
  const semana = encerrados.filter((l) => l.fim_em && Date.now() - new Date(l.fim_em).getTime() < 7 * 86_400_000);
  const sacosSemana = semana.reduce((t, l) => t + (l.boas || 0), 0);
  const refugoSemana = semana.reduce((t, l) => t + (l.refugo || 0), 0);
  const ritmos = semana.map(ritmoLote).filter((x): x is number => x != null);
  const ritmoMedio = ritmos.length ? ritmos.reduce((a, b) => a + b, 0) / ritmos.length : null;
  const semRitmo = semana.length - ritmos.length;

  const fila = useMemo(() => (ops.data ?? []).filter((o) => o.status === "aberta")
    .sort((a, b) => (a.posicao ?? 1e9) - (b.posicao ?? 1e9) || b.criado_em.localeCompare(a.criado_em)), [ops.data]);
  const faltaFila = fila.reduce((t, o) => t + Math.max(0, o.falta), 0);
  const atrasadas = fila.filter((o) => o.prazo && o.prazo < hoje && o.falta > 0);
  const repetidos = [...fila.reduce((m, o) => m.set(o.sku, (m.get(o.sku) ?? 0) + 1), new Map<string, number>())].filter(([, n]) => n > 1).map(([s]) => s);
  const porDia = sacosSemana / 7;

  const listaBags = bags.data ?? [];
  const semTipo = listaBags.filter((b) => b.a_classificar && b.saldo_kg > 0);
  const kgTotal = listaBags.reduce((t, b) => t + Math.max(0, b.saldo_kg), 0);
  const kgSemTipo = semTipo.reduce((t, b) => t + b.saldo_kg, 0);
  const nomeInsumo = (id: number | null | undefined) => (insumos.data ?? []).find((i) => Number(i.id) === Number(id))?.nome ?? "";
  const kgDaFarinha = (id: number | null | undefined) =>
    listaBags.filter((b) => id != null && Number(b.insumo_id) === Number(id) && !b.lote_aberto).reduce((t, b) => t + Math.max(0, b.saldo_kg), 0);
  const mpDe = (sku: string): { texto: string; tom: "r" | "a" | "g" } => {
    const p = params.data?.find((x) => x.sku === sku);
    if (!p?.farinha_id) return { texto: "ficha sem farinha", tom: "a" };
    const k = kgDaFarinha(p.farinha_id);
    const f = farinhaCurta(nomeInsumo(p.farinha_id));
    const sacos = Math.floor(k / (p.consumo_padrao_kg || 4.1));
    return k <= 0 ? { texto: `${f} · acabou`, tom: "r" } : { texto: `${f} · ${kgCurto(k)} (≈ ${int(sacos)} sacos)`, tom: sacos < 100 ? "a" : "g" };
  };
  const contagemVelha = (acabado.data ?? []).filter((a) => a.venda_30d > 0 && (a.contagem_em == null || Date.now() - new Date(a.contagem_em).getTime() > 30 * 86_400_000));

  const farinhas = useMemo(() => {
    const m = new Map<string, { nome: string; kg: number; bags: number }>();
    for (const b of listaBags) {
      if (b.saldo_kg <= 0) continue;
      const k = b.insumo ?? "sem tipo";
      const x = m.get(k) ?? { nome: k, kg: 0, bags: 0 };
      x.kg += b.saldo_kg; x.bags += 1; m.set(k, x);
    }
    return [...m.values()].sort((a, b) => b.kg - a.kg);
  }, [listaBags]);
  const maxKg = Math.max(1, ...farinhas.map((f) => f.kg));
  const fotos = useFotos([...fila.slice(0, 6).map((o) => o.sku), ...(abertos.data ?? []).map((l) => l.sku)]).data ?? {};
  const proximo = fila.find((o) => o.falta > 0 && !o.lote_aberto_id);

  const acoes: Array<{ titulo: string; texto: string; acao: string; tom: "r" | "a" | "n"; ir: () => void }> = [];
  if (semTipo.length) acoes.push({ titulo: `${semTipo.length} big bag(s) sem tipo`, texto: `${kgCurto(kgSemTipo)} parados: sem o tipo, a farinha não aparece para iniciar a produção.`, acao: "Classificar", tom: "a", ir: () => onIr("materia") });
  if (atrasadas.length) acoes.push({ titulo: `${atrasadas.length} ordem(ns) com prazo vencido`, texto: `A mais antiga é de ${fmtDia(atrasadas.map((o) => o.prazo!).sort()[0])}. Faltam ${int(atrasadas.reduce((t, o) => t + o.falta, 0))} sacos nelas.`, acao: "Rever a fila", tom: "r", ir: () => onIr("fila") });
  if (repetidos.length) acoes.push({ titulo: `${repetidos.length} produto(s) com ordem repetida`, texto: `${repetidos.join(", ")}: mais de uma ordem aberta do mesmo produto.`, acao: "Juntar na fila", tom: "n", ir: () => onIr("fila") });
  if (semana.length && semRitmo >= Math.ceil(semana.length / 2)) acoes.push({ titulo: "Horário da produção não registrado", texto: `${semRitmo} de ${semana.length} lotes da semana foram abertos e encerrados em minutos, depois de prontos: sem o horário real não há ritmo nem horas.`, acao: "Ver lotes", tom: "n", ir: () => onIr("lotes") });
  if (contagemVelha.length) acoes.push({ titulo: `${contagemVelha.length} produto(s) sem contagem recente`, texto: `${contagemVelha.slice(0, 4).map((a) => a.sku).join(", ")}${contagemVelha.length > 4 ? "…" : ""}: vendem e não são contados há mais de 30 dias.`, acao: "Contar", tom: "n", ir: () => onIr("fichas") });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
        <Kpi rotulo="Produzido hoje" valor={int(boasDe(hoje))} unidade="sacos" sub={`ontem ${int(boasDe(ontem))}${(abertos.data ?? []).length ? ` · ${(abertos.data ?? []).length} lote(s) aberto(s)` : ""}`} />
        <Kpi rotulo="Últimos 7 dias" valor={int(sacosSemana)} unidade="sacos" sub={`${semana.length} lotes · ${int(refugoSemana)} refugo`} />
        <Kpi rotulo="Fila de produção" valor={int(faltaFila)} unidade="sacos" sub={`${fila.length} ordens${porDia > 0 ? ` · ≈ ${int(Math.ceil(faltaFila / porDia))} dias no ritmo da semana` : ""}`} />
        <Kpi rotulo="Farinha nos big bags" valor={kgCurto(kgTotal)} sub={kgSemTipo > 0 ? `${kgCurto(kgSemTipo)} sem tipo definido` : `${listaBags.filter((b) => b.saldo_kg > 0).length} big bags com saldo`} tom={kgSemTipo > 0 ? "a" : undefined} />
        <Kpi rotulo="Ritmo" valor={ritmoMedio != null ? int(ritmoMedio) : "sem dado"} unidade={ritmoMedio != null ? "sacos/h" : undefined}
          sub={ritmoMedio != null ? `média de ${ritmos.length} lote(s)` : "lotes sem horário real"} tom={ritmoMedio == null ? "a" : undefined} />
      </div>

      {acoes.length > 0 && (
        <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Pede ação <span style={{ color: "var(--pm-t3)", fontWeight: 600, fontSize: 14 }}>· {acoes.length}</span></h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 10 }}>
            {acoes.map((a) => <CartaoAcao key={a.titulo} titulo={a.titulo} texto={a.texto} acao={a.acao} tom={a.tom} onClick={a.ir} />)}
          </div>
        </section>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "flex-start" }}>
        <div style={{ flex: "999 1 600px", minWidth: 0, display: "flex", flexDirection: "column", gap: 18 }}>
          <Secao titulo="Rodando agora" direita={<span style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>atualiza sozinho</span>}>
            {(abertos.data ?? []).length ? (
              <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
                {(abertos.data ?? []).map((l) => <CartaoLote key={l.id} l={l} foto={fotos[l.sku]} onClick={() => onIrLote(l.id)} />)}
              </div>
            ) : (
              <div style={{ border: "1.5px dashed var(--pm-bc)", borderRadius: 12, padding: 18, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14 }}>
                <div style={{ flex: "1 1 280px" }}>
                  <b style={{ fontSize: 14.5 }}>Nenhum lote aberto</b>
                  <div style={{ fontSize: 13, color: "var(--pm-t2)", marginTop: 4 }}>
                    {proximo ? <>O próximo da fila é a <b>{proximo.sku} · {proximo.produto}</b>: faltam {int(proximo.falta)} sacos. Matéria-prima: {mpDe(proximo.sku).texto}.</>
                      : "A fila de produção está vazia."}
                  </div>
                </div>
                {proximo ? <Botao tom="primario" onClick={() => onProduzir(proximo)} style={{ height: 42 }}>Produzir o próximo</Botao>
                  : <Botao tom="primario" onClick={onIniciar} style={{ height: 42 }}>Iniciar produção</Botao>}
              </div>
            )}
          </Secao>

          <Secao titulo="Próximos na fila" direita={<button type="button" onClick={() => onIr("fila")} style={{ border: 0, background: "none", color: "var(--pm-at)", fontWeight: 700, cursor: "pointer", font: "inherit" }}>Ver a fila inteira ›</button>}>
            {!fila.length ? <p style={{ margin: 0, color: "var(--pm-t3)" }}>Nenhuma ordem aberta.</p> : (
              <div style={{ overflowX: "auto" }}>
                <div style={{ minWidth: 620 }}>
                  {fila.slice(0, 6).map((o, i) => {
                    const mp = mpDe(o.sku);
                    const venceu = o.prazo && o.prazo < hoje;
                    return (
                      <div key={o.id} style={{ display: "grid", gridTemplateColumns: "28px minmax(0,2.3fr) minmax(0,1.1fr) minmax(0,1.8fr) 110px", gap: 12, alignItems: "center", padding: "10px 4px", borderTop: i ? "1px solid var(--pm-b)" : undefined }}>
                        <b style={{ color: "var(--pm-t3)" }}>{i + 1}º</b>
                        <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                          <Foto src={fotos[o.sku]} />
                          <div style={{ minWidth: 0 }}><b>{o.sku}</b>{o.prioridade === "urgente" && <> <Selo tom="r">urgente</Selo></>}
                            <div style={{ fontSize: 12.5, color: "var(--pm-t2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{o.produto}</div></div>
                        </div>
                        <div><b>{int(o.falta)}</b> <span style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>sacos</span>
                          <div style={{ fontSize: 12, fontWeight: 600, color: venceu ? "var(--pm-r)" : o.prazo === hoje ? "var(--pm-am)" : "var(--pm-t3)" }}>
                            {o.prazo ? (venceu ? `venceu ${fmtDia(o.prazo)}` : o.prazo === hoje ? "vence hoje" : `até ${fmtDia(o.prazo)}`) : "sem prazo"}</div></div>
                        <div style={{ fontSize: 13, display: "flex", alignItems: "center" }}><Ponto tom={mp.tom} />{mp.texto}</div>
                        {o.lote_aberto_id ? <Botao onClick={() => onIrLote(o.lote_aberto_id!)}>Ver lote</Botao>
                          : <Botao onClick={() => onProduzir(o)} disabled={o.falta <= 0}>Produzir</Botao>}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Secao>

          <Secao titulo="Encerrados nos últimos 7 dias" direita={<button type="button" onClick={() => onIr("lotes")} style={{ border: 0, background: "none", color: "var(--pm-at)", fontWeight: 700, cursor: "pointer", font: "inherit" }}>Todos os lotes ›</button>}>
            {!semana.length ? <p style={{ margin: 0, color: "var(--pm-t3)" }}>Nenhum lote encerrado na semana.</p> : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead><tr style={{ color: "var(--pm-t3)", fontSize: 12, textAlign: "left" }}>
                    <th style={{ padding: 6 }}>Lote</th><th style={{ padding: 6 }}>Produto</th><th style={{ padding: 6, textAlign: "right" }}>Bons</th>
                    <th style={{ padding: 6, textAlign: "right" }}>Refugo</th><th style={{ padding: 6 }}>Produção</th><th style={{ padding: 6, textAlign: "right" }}>Ritmo</th>
                  </tr></thead>
                  <tbody>
                    {semana.slice(0, 8).map((l) => {
                      const r = ritmoLote(l);
                      return (
                        <tr key={l.id} className="pm-linha-hv" style={{ borderTop: "1px solid var(--pm-b)", cursor: "pointer" }} onClick={() => onIrLote(l.id)}>
                          <td style={{ padding: "8px 6px", fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontWeight: 700 }}>{l.codigo}</td>
                          <td style={{ padding: "8px 6px" }}>{l.sku} · <span style={{ color: "var(--pm-t2)" }}>{l.produto}</span></td>
                          <td style={{ padding: "8px 6px", textAlign: "right" }}>{int(l.boas)}</td>
                          <td style={{ padding: "8px 6px", textAlign: "right" }}>{int(l.refugo)}</td>
                          <td style={{ padding: "8px 6px", whiteSpace: "nowrap" }}>{periodoBR(l.inicio_em, l.fim_em)}</td>
                          <td style={{ padding: "8px 6px", textAlign: "right", color: r == null ? "var(--pm-am)" : undefined, fontWeight: r == null ? 600 : undefined }}>{r != null ? `${int(r)}/h` : "sem horário"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Secao>
        </div>

        <aside style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 18 }}>
          <Secao titulo="Farinha disponível" direita={<button type="button" onClick={() => onIr("materia")} style={{ border: 0, background: "none", color: "var(--pm-at)", fontWeight: 700, cursor: "pointer", font: "inherit" }}>Detalhes ›</button>}>
            {!farinhas.length && <p style={{ margin: 0, color: "var(--pm-t3)" }}>Nenhum big bag com saldo.</p>}
            {farinhas.map((f) => {
              const p = partesFarinha(f.nome === "sem tipo" ? null : f.nome);
              const semT = f.nome === "sem tipo";
              return (
                <div key={f.nome} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  <div style={{ display: "flex", fontSize: 13, gap: 8 }}><b style={{ flex: 1, minWidth: 0 }}>{semT ? "Sem tipo definido" : `${p.material}${p.grao ? ` · ${p.grao}` : ""}`}</b><span style={{ color: "var(--pm-t2)" }}>{kgCurto(f.kg)}</span></div>
                  <div style={{ height: 8, borderRadius: 6, background: "var(--pm-s2)", overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${Math.max(3, (f.kg / maxKg) * 100)}%`, background: semT ? "var(--pm-am)" : "var(--pm-a)", borderRadius: 6 }} />
                  </div>
                  <div style={{ fontSize: 12, color: "var(--pm-t3)" }}>{f.bags} big bag(s){p.origem ? ` · ${p.origem}` : ""}</div>
                </div>
              );
            })}
          </Secao>

          <Secao titulo="Chegando">
            {chegando.isLoading ? <p style={{ margin: 0, color: "var(--pm-t3)" }}>Carregando…</p>
              : !(chegando.data ?? []).length ? <p style={{ margin: 0, color: "var(--pm-t3)" }}>Nenhuma compra de matéria-prima a caminho.</p>
              : (chegando.data ?? []).map((c) => {
                const totalKg = c.itens.reduce((t, i) => t + i.quantidade, 0);
                const atrasada = c.data_prevista && c.data_prevista < hoje;
                return (
                  <div key={c.tiny_id} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                    <div style={{ width: 48, textAlign: "center", borderRadius: 10, background: atrasada ? "var(--pm-rs)" : "var(--pm-as)", color: atrasada ? "var(--pm-r)" : "var(--pm-at)", padding: "6px 0", fontWeight: 800, lineHeight: 1.1, flexShrink: 0 }}>
                      {c.data_prevista ? c.data_prevista.slice(8, 10) : "?"}<div style={{ fontSize: 10.5, fontWeight: 700 }}>{c.data_prevista ? ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"][Number(c.data_prevista.slice(5, 7)) - 1] : ""}</div>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <b>{kgCurto(totalKg)}</b> <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>{c.numero}{atrasada ? " · atrasada" : ""}</span>
                      {c.itens.map((i, k) => <div key={k} style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>{kg(i.quantidade, 0)} · {farinhaCurta(i.descricao.split(" · ")[0])}</div>)}
                    </div>
                  </div>
                );
              })}
          </Secao>
        </aside>
      </div>
    </div>
  );
}
