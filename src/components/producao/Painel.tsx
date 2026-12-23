// Painel do dia: o que está rodando, o que a cobertura pede, big bags e lotes encerrados.
import { useState } from "react";
import { Botao, Cartao, Numero, Selo, tabela, td, th } from "./ui";
import { FichaProducao } from "./FichaProducao";
import { ContagemAcabado } from "./ContagemAcabado";
import { NovaOrdem, OrdensProducao } from "./OrdensProducao";
import { AdicionarProduto } from "./AdicionarProduto";
import { EtiquetaProduto, temEtiquetaProduto } from "./EtiquetaProduto";
import { ManualProcessos } from "./ManualProcessos";
import { usePerfil } from "@/hooks/usePerfil";
import {
  brl, farinhaCurta, horaBR, int, kg, minutos, nomeMotivoParada, periodoBR, useBigBags, useEstoqueAcabado, useFotos, useInsumos, useLotes, useParametros, type EstoqueAcabado, type Lote, type OrdemProducao,
} from "@/lib/producao";

const quandoBR = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

export function Painel({ onAbrirLote, onIrLote, onIrEntradas, onProduzir, soFichas }: {
  onAbrirLote: () => void; onIrLote: (id: number) => void; onIrEntradas: () => void; onProduzir: (op: OrdemProducao) => void;
  /** 23/dez: layout novo — a área "Fichas" mostra só os produtos (estoque, ficha, contar, etiqueta, ordem) */
  soFichas?: boolean;
}) {
  const abertos = useLotes("aberta");
  const todos = useLotes("todas", 30);
  const params = useParametros();
  const bags = useBigBags();
  const insumos = useInsumos();
  const acabado = useEstoqueAcabado((params.data ?? []).map((p) => p.sku));

  const encerrados = (todos.data ?? []).filter((l) => l.status === "encerrada");
  const [ficha, setFicha] = useState<string | null>(null);
  const [fichaEditar, setFichaEditar] = useState(false);
  const [adicionar, setAdicionar] = useState(false);
  const { perfil } = usePerfil();
  const podeAdicionar = !!perfil?.modulos.includes("todos");
  const [contar, setContar] = useState<EstoqueAcabado | null>(null);
  const [ordemPara, setOrdemPara] = useState<string | null>(null);
  const [etiqueta, setEtiqueta] = useState<EstoqueAcabado | null>(null);
  const [manual, setManual] = useState(false);
  const fotos = useFotos([...(params.data ?? []).map((p) => p.sku), ...(todos.data ?? []).map((l) => l.sku)]).data ?? {};
  const listaBags = bags.data ?? [];
  const aClassificar = listaBags.filter((b) => b.a_classificar).length;
  const semDensidade = listaBags.filter((b) => b.densidade_pendente && b.saldo_kg > 0).length;
  const kgDisp = listaBags.filter((b) => !b.a_classificar).reduce((s, b) => s + Math.max(0, b.saldo_kg), 0);
  // 08/nov (dono): a matéria-prima de cada produto, com o que há dela nos big bags (o código do bag não diz a farinha)
  const nomeInsumo = (id: number | null | undefined) => (id == null ? "" : (insumos.data ?? []).find((i) => Number(i.id) === Number(id))?.nome ?? "");
  const kgDaFarinha = (id: number | null | undefined) =>
    listaBags.filter((b) => id != null && Number(b.insumo_id) === Number(id) && !b.lote_aberto).reduce((s, b) => s + Math.max(0, b.saldo_kg), 0);
  const materiaPrimaDe = (sku: string) => {
    const p = params.data?.find((x) => x.sku === sku);
    if (!p) return null;
    const f = farinhaCurta(nomeInsumo(p.farinha_id));
    const m = p.mistura_insumo_id ? nomeInsumo(p.mistura_insumo_id) : "";
    return { texto: `${f || "farinha não definida na ficha"}${m ? ` + ${m}` : ""}`, kg: p.farinha_id != null ? kgDaFarinha(p.farinha_id) : null };
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {!soFichas && (aClassificar > 0 || semDensidade > 0) && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {aClassificar > 0 && (
            <button type="button" onClick={onIrEntradas} className="pm-hv"
              style={{ border: "1px solid var(--pm-am)", background: "var(--pm-ams)", color: "var(--pm-am)", borderRadius: 10, padding: "8px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
              {aClassificar} big bag(s) sem a farinha definida — classificar em Entradas ›
            </button>
          )}
          {semDensidade > 0 && <Selo tom="n">densidade aparente ainda não medida em {semDensidade} big bag(s)</Selo>}
        </div>
      )}

      {!soFichas && <Cartao titulo="Rodando agora" direita={
        <div style={{ display: "flex", gap: 8 }}>
          <Botao onClick={() => setManual(true)} title="Procedimentos de limpeza, conferência, envase, selagem… — ler, editar e imprimir para treinamento">Manual de processos</Botao>
          <Botao tom="primario" onClick={onAbrirLote}>Iniciar produção</Botao>
        </div>
      }>
        {!(abertos.data ?? []).length ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--pm-t3)" }}>Nenhum lote aberto.</p>
        ) : (
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
            {(abertos.data ?? []).map((l) => <CartaoLote key={l.id} l={l} foto={fotos[l.sku]} onClick={() => onIrLote(l.id)} />)}
          </div>
        )}
      </Cartao>}

      {soFichas
        ? <NovaOrdem sku={ordemPara} onFechar={() => setOrdemPara(null)} />
        : <OrdensProducao fotos={fotos} onProduzir={onProduzir} onIrLote={onIrLote} novaPara={ordemPara} onNovaFechada={() => setOrdemPara(null)} />}

      <Cartao titulo={soFichas ? "Produtos fabricados" : "O que produzir"} direita={
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          {soFichas && <Botao onClick={() => setManual(true)}>Manual de processos</Botao>}
          <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>farinha disponível: {kg(kgDisp, 0)}</span>
          {podeAdicionar && <Botao onClick={() => setAdicionar(true)}>+ Adicionar produto</Botao>}
        </div>
      }>
        <div style={{ overflowX: "auto" }}>
          <table style={tabela}>
            <thead><tr>
              <th style={th}>Produto</th><th style={{ ...th, textAlign: "right" }}>No galpão</th>
              <th style={{ ...th, textAlign: "right" }}>No Full</th>
              <th style={{ ...th, textAlign: "right" }}>Venda 30 dias</th><th style={{ ...th, textAlign: "right" }}>Cobertura</th>
              <th style={{ ...th, textAlign: "right" }}>Meta</th><th style={{ ...th, textAlign: "right" }}>Custo no Tiny</th><th style={th} />
            </tr></thead>
            <tbody>
              {(acabado.isLoading || params.isLoading) && <tr><td colSpan={8} style={{ ...td, color: "var(--pm-t3)" }}>Carregando…</td></tr>}
              {(acabado.error || params.error) && (
                <tr><td colSpan={8} style={{ ...td, color: "var(--pm-r)" }}>
                  Não deu para ler agora ({((acabado.error ?? params.error) as Error).message}).{" "}
                  <button type="button" onClick={() => { void params.refetch(); void acabado.refetch(); }} style={{ textDecoration: "underline", color: "inherit", background: "none", border: 0, cursor: "pointer" }}>Tentar de novo</button>
                </td></tr>
              )}
              {(acabado.data ?? []).map((a) => {
                const meta = params.data?.find((p) => p.sku === a.sku)?.meta_estoque_un ?? null;
                const total = a.saldo != null ? Math.max(0, a.saldo) + a.full_estoque : null;
                const sub = { fontSize: 11.5, color: "var(--pm-t3)", fontWeight: 400 } as const;
                return (
                  <tr key={a.sku} className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => setFicha(a.sku)} title="Ver a ficha de produção">
                    <td style={td}>
                      <Produto foto={fotos[a.sku]} sku={a.sku} nome={a.nome} />
                      {(() => {
                        const mp = materiaPrimaDe(a.sku);
                        if (!mp) return null;
                        return (
                          <div style={{ ...sub, marginTop: 3 }}>
                            matéria-prima: <b style={{ fontWeight: 600, color: "var(--pm-t2)" }}>{mp.texto}</b>
                            {mp.kg != null && <span style={{ color: mp.kg > 0 ? undefined : "var(--pm-r)" }}> · {mp.kg > 0 ? `${kg(mp.kg, 0)} nos big bags` : "sem big bag com saldo"}</span>}
                          </div>
                        );
                      })()}
                    </td>
                    <td style={{ ...td, textAlign: "right" }}
                      title={a.saldo != null ? `contagem ${int(a.contagem_qtd)} + produzido ${int(a.produzido)} − vendido ${int(a.vendido_galpao)} − enviado ao Full ${int(a.enviado_full)}` : undefined}>
                      {a.saldo != null ? (
                        <>
                          <span style={{ fontWeight: 650, color: a.saldo < 0 ? "var(--pm-r)" : undefined }}>{int(a.saldo)}</span>
                          <div style={sub}>contado {quandoBR(a.contagem_em)}{a.contagem_por ? " · " + a.contagem_por : ""}</div>
                        </>
                      ) : (
                        <>
                          <Selo tom="a">sem contagem</Selo>
                          <div style={sub}>Tiny diz {int(a.estoque_tiny)}</div>
                        </>
                      )}
                    </td>
                    <td style={{ ...td, textAlign: "right" }}>{a.full_estoque ? int(a.full_estoque) : "—"}</td>
                    <td style={{ ...td, textAlign: "right" }}>
                      {int(a.venda_30d)}
                      {a.venda_30d_full > 0 && <div style={sub}>{int(a.venda_30d_full)} pelo Full</div>}
                    </td>
                    <td style={{ ...td, textAlign: "right" }}>{a.cobertura_dias != null ? `${int(a.cobertura_dias)} dias` : "—"}</td>
                    <td style={{ ...td, textAlign: "right" }}>
                      {meta != null ? (total != null && total < meta ? <Selo tom="a">faltam {int(meta - total)}</Selo> : int(meta)) : "—"}
                    </td>
                    <td style={{ ...td, textAlign: "right" }}>{brl(a.custo_tiny)}</td>
                    <td style={{ ...td, textAlign: "right" }}>
                      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                        <Botao onClick={(e) => { e.stopPropagation(); setOrdemPara(a.sku); }} title="Criar uma ordem de produção deste produto">Ordem</Botao>
                        {temEtiquetaProduto(a.sku) && (
                          <Botao onClick={(e) => { e.stopPropagation(); setEtiqueta(a); }} title="Imprimir a etiqueta do produto (a arte do saco)">Etiqueta</Botao>
                        )}
                        <Botao onClick={(e) => { e.stopPropagation(); setContar(a); }}>Contar</Botao>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p style={{ fontSize: 11.5, color: "var(--pm-t3)", margin: "8px 0 0" }}>
          Clique num produto para ver a ficha de produção. O estoque é do nosso sistema, não do Tiny: no galpão = última contagem + sacos bons dos lotes encerrados − vendas que saíram do galpão (kits abertos) − envios ao Full; passe o mouse no número para ver a conta. Venda 30 dias de todos os canais (Shopee, Mercado Livre, TikTok, Full incluído). Cobertura = (galpão + Full) ÷ venda média por dia.
        </p>
      </Cartao>

      <EtiquetaProduto sku={etiqueta?.sku ?? null} nome={etiqueta?.nome} onFechar={() => setEtiqueta(null)} />
      <ContagemAcabado item={contar} foto={contar ? fotos[contar.sku] : undefined} onFechar={() => setContar(null)} />
      <ManualProcessos aberto={manual} onFechar={() => setManual(false)} />
      <FichaProducao sku={ficha} foto={ficha ? fotos[ficha] : undefined} editar={fichaEditar} onFechar={() => { setFicha(null); setFichaEditar(false); }} />
      <AdicionarProduto aberto={adicionar} onFechar={() => setAdicionar(false)}
        onCriado={(sku) => { setAdicionar(false); setFichaEditar(true); setFicha(sku); }} />

      {!soFichas && <Cartao titulo="Lotes encerrados">
        {!encerrados.length ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--pm-t3)" }}>Nenhum lote encerrado ainda.</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={tabela}>
              <thead><tr>
                <th style={th}>Lote</th><th style={th}>Produto</th><th style={th}>Início → fim</th><th style={{ ...th, textAlign: "right" }}>Bons</th>
                <th style={{ ...th, textAlign: "right" }}>Refugo</th><th style={{ ...th, textAlign: "right" }}>Farinha / saco</th>
                <th style={{ ...th, textAlign: "right" }}>Custo / saco</th><th style={{ ...th, textAlign: "right" }}>Peso médio</th>
                <th style={{ ...th, textAlign: "right" }}>Ritmo</th>
              </tr></thead>
              <tbody>
                {encerrados.map((l) => {
                  const porSaco = l.consumo_real_kg && l.boas ? l.consumo_real_kg / l.boas : null;
                  return (
                    <tr key={l.id} className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => onIrLote(l.id)}>
                      <td style={{ ...td, fontWeight: 600 }}>{l.codigo}</td>
                      <td style={td}><Produto foto={fotos[l.sku]} sku={l.sku} nome={l.produto} pequeno /></td>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>
                        {periodoBR(l.inicio_em, l.fim_em)}
                        <div style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>{minutos(l.minutos_total)}{l.minutos_parados ? ` · parado ${minutos(l.minutos_parados)}` : ""}</div>
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>{int(l.boas)}</td>
                      <td style={{ ...td, textAlign: "right" }}>{int(l.refugo)}</td>
                      <td style={{ ...td, textAlign: "right", color: porSaco != null && porSaco > l.farinha_padrao_kg * 1.01 ? "var(--pm-r)" : undefined }}>
                        {porSaco != null ? kg(porSaco, 3) : "—"} <span style={{ color: "var(--pm-t3)" }}>/ {kg(l.farinha_padrao_kg, 3)}</span>
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>
                        {brl(l.custo_real_un)} <span style={{ color: "var(--pm-t3)" }}>/ {brl(l.custo_padrao_un)}</span>
                      </td>
                      <td style={{ ...td, textAlign: "right", color: l.abaixo_t ? "var(--pm-r)" : undefined }}>
                        {l.media_g != null ? `${int(l.media_g)} g` : "—"}
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>{l.un_hora != null ? `${int(l.un_hora)}/h` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Cartao>}
    </div>
  );
}

/** Foto + SKU + nome do produto (sem foto = quadrado vazio, para a coluna não pular). */
export function Produto({ foto, sku, nome, pequeno }: { foto?: string; sku: string; nome: string | null; pequeno?: boolean }) {
  const lado = pequeno ? 34 : 44;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: pequeno ? 180 : 240 }}>
      {foto ? (
        <img src={foto} alt="" loading="lazy" width={lado} height={lado}
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
          style={{ width: lado, height: lado, objectFit: "cover", borderRadius: 8, border: "1px solid var(--pm-bs)", background: "#fff", flexShrink: 0 }} />
      ) : (
        <div style={{ width: lado, height: lado, borderRadius: 8, background: "var(--pm-s2)", flexShrink: 0 }} />
      )}
      <div style={{ lineHeight: 1.25 }}>
        <b>{sku}</b>
        {nome && <div style={{ fontSize: pequeno ? 11.5 : 12.5, color: "var(--pm-t2)" }}>{nome}</div>}
      </div>
    </div>
  );
}

export function CartaoLote({ l, foto, onClick }: { l: Lote; foto?: string; onClick: () => void }) {
  const pct = l.qtd_planejada ? Math.min(100, (l.envasados / l.qtd_planejada) * 100) : null;
  return (
    <button type="button" onClick={onClick} className="pm-linha-hv"
      style={{ textAlign: "left", border: "1px solid var(--pm-bs)", borderRadius: 12, padding: 12, background: "var(--pm-s)", color: "var(--pm-t)", cursor: "pointer", display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontWeight: 750, fontFamily: "'JetBrains Mono', ui-monospace, monospace" }}>{l.codigo}</span>
        <div style={{ flex: 1 }} />
        {l.parado_agora ? <Selo tom="r">parado · {nomeMotivoParada(l.parada_motivo)}</Selo> : <Selo tom="g">rodando</Selo>}
      </div>
      <Produto foto={foto} sku={l.sku} nome={l.produto} pequeno />
      <div style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>big bag {l.big_bag} · começou {horaBR(l.inicio_em)}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
        <Numero rotulo="Envasados" valor={int(l.envasados)} sub={l.qtd_planejada ? `de ${int(l.qtd_planejada)}` : undefined} />
        <Numero rotulo="Ritmo" valor={l.un_hora != null ? `${int(l.un_hora)}/h` : "—"} sub={minutos(l.minutos_total)} />
        <Numero rotulo="Peso médio" valor={l.media_g != null ? `${int(l.media_g)}` : "—"}
          tom={l.alerta_peso === "abaixo_nominal" ? "r" : l.alerta_peso === "atencao" ? "a" : undefined} sub={`${int(l.pesagens)} pesagens`} />
      </div>
      {pct != null && (
        <div style={{ height: 6, borderRadius: 4, background: "var(--pm-s2)", overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: "var(--pm-a)" }} />
        </div>
      )}
    </button>
  );
}
