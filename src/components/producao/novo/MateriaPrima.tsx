// Produção › Matéria-prima (layout novo, 23/dez/2026): os big bags desenhados com o quanto ainda têm, agrupados por
// farinha; os sem tipo no topo, para classificar vários de uma vez; etiqueta por big bag ou por tipo. A aba
// "Entradas e saldos" é a tela de sempre (nova entrada, entrada pela nota, saldos de sacos/etiquetas, histórico).
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { Botao, Escolha, Selo } from "../ui";
import { Entradas } from "../Entradas";
import { useImpressaoBigBag } from "../EtiquetaBigBag";
import { dataBR, erroMsg, int, kg, useBigBags, useInsumos, useParametros, type BigBag } from "@/lib/producao";
import { Chip, Secao, kgCurto, partesFarinha, useChegandoMp } from "./comum";

export function MateriaPrima() {
  const [aba, setAba] = useState<"bags" | "entradas">("bags");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Chip ativo={aba === "bags"} onClick={() => setAba("bags")}>Big bags</Chip>
        <Chip ativo={aba === "entradas"} onClick={() => setAba("entradas")}>Entradas, sacos e etiquetas</Chip>
      </div>
      {aba === "bags" ? <BigBags /> : <Entradas />}
    </div>
  );
}

function BigBags() {
  const qc = useQueryClient();
  const bags = useBigBags();
  const insumos = useInsumos();
  const params = useParametros();
  const chegando = useChegandoMp();
  const farinhas = (insumos.data ?? []).filter((i) => i.tipo === "farinha" && i.ativo);
  const skusDe = (id: number | null) => id == null ? [] : (params.data ?? [])
    .filter((p) => p.ativo !== false && (Number(p.farinha_id) === Number(id) || Number(p.farinha2_id) === Number(id))).map((p) => p.sku).sort();
  const etiqueta = useImpressaoBigBag(skusDe);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [tipoSel, setTipoSel] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [aberto, setAberto] = useState<BigBag | null>(null);

  const comSaldo = (bags.data ?? []).filter((b) => b.saldo_kg > 0);
  const semTipo = comSaldo.filter((b) => b.a_classificar);
  const grupos = useMemo(() => {
    const m = new Map<number, BigBag[]>();
    for (const b of comSaldo) if (!b.a_classificar && b.insumo_id != null) m.set(Number(b.insumo_id), [...(m.get(Number(b.insumo_id)) ?? []), b]);
    // farinhas usadas em ficha aparecem mesmo zeradas (para ver que acabou)
    const usadas = new Set((params.data ?? []).flatMap((p) => [p.farinha_id, p.farinha2_id]).filter((x) => x != null).map(Number));
    for (const f of farinhas) if (usadas.has(Number(f.id)) && !m.has(Number(f.id))) m.set(Number(f.id), []);
    return [...m.entries()].map(([id, lista]) => ({ id, nome: farinhas.find((f) => Number(f.id) === id)?.nome ?? lista[0]?.insumo ?? "?", lista: lista.sort((a, b) => a.codigo.localeCompare(b.codigo)) }))
      .sort((a, b) => b.lista.reduce((t, x) => t + x.saldo_kg, 0) - a.lista.reduce((t, x) => t + x.saldo_kg, 0));
  }, [comSaldo, farinhas, params.data]);

  function alternar(id: number) {
    setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  async function classificar() {
    if (!tipoSel) return toast.error("Escolha o tipo de farinha.");
    if (!sel.size) return toast.error("Marque os big bags.");
    const nome = farinhas.find((f) => String(f.id) === tipoSel)?.nome;
    if (!window.confirm(`Marcar ${sel.size} big bag(s) como "${nome}"?`)) return;
    setSalvando(true);
    const { error } = await supabaseExternal.from("producao_entrada").update({ insumo_id: Number(tipoSel) } as never).in("id", [...sel]);
    setSalvando(false);
    if (error) return toast.error(erroMsg(error));
    toast.success(`${sel.size} big bag(s) classificado(s).`);
    setSel(new Set());
    void qc.invalidateQueries({ queryKey: ["producao"] });
  }

  if (bags.isLoading) return <p style={{ color: "var(--pm-t3)" }}>Carregando os big bags…</p>;
  if (bags.error) return <p style={{ color: "var(--pm-r)" }}>Não deu para ler os big bags ({(bags.error as Error).message}).</p>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <span style={{ fontSize: 13, color: "var(--pm-t2)", flex: 1 }}>
          {comSaldo.length} big bags com saldo · {kgCurto(comSaldo.reduce((t, b) => t + b.saldo_kg, 0))}. Toque num big bag para ver a nota e imprimir a etiqueta.
        </span>
        {etiqueta.seletor}
      </div>

      {semTipo.length > 0 && (
        <section style={{ background: "var(--pm-ams)", border: "1.5px solid var(--pm-am)", borderRadius: 16, padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <div style={{ flex: "1 1 300px" }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{semTipo.length} big bag(s) sem tipo</h2>
              <div style={{ fontSize: 13, color: "var(--pm-t2)", marginTop: 3 }}>Sem o tipo, eles não aparecem para iniciar a produção. Marque os iguais e escolha a farinha.</div>
            </div>
            <Escolha value={tipoSel} onChange={(e) => setTipoSel(e.target.value)} style={{ width: 280, height: 40 }} aria-label="Tipo de farinha">
              <option value="">Escolha a farinha…</option>
              {farinhas.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
            </Escolha>
            <Botao tom="primario" onClick={classificar} disabled={salvando || !sel.size || !tipoSel} style={{ height: 40 }}>
              {salvando ? "Salvando…" : `Aplicar a ${sel.size}`}
            </Botao>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Botao tom="fantasma" onClick={() => setSel(new Set(semTipo.map((b) => b.id)))}>marcar todos</Botao>
            <Botao tom="fantasma" onClick={() => setSel(new Set())}>limpar</Botao>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 }}>
            {semTipo.map((b) => (
              <label key={b.id} style={{ display: "flex", gap: 8, alignItems: "center", background: "var(--pm-s)", border: "1px solid var(--pm-am)", borderRadius: 10, padding: 10, cursor: "pointer" }}>
                <input type="checkbox" checked={sel.has(b.id)} onChange={() => alternar(b.id)} style={{ width: 18, height: 18 }} />
                <span style={{ minWidth: 0 }}>
                  <b style={{ fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 12.5 }}>{b.codigo}</b>
                  <div style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>{kg(b.saldo_kg, 0)} · NF {b.nf_numero ?? "—"}</div>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(380px, 1fr))", gap: 16 }}>
        {grupos.map((g) => {
          const p = partesFarinha(g.nome);
          const total = g.lista.reduce((t, b) => t + b.saldo_kg, 0);
          const livres = g.lista.filter((b) => !b.lote_aberto);
          const sacos = g.lista.reduce((t, b) => t + (b.sacos_possiveis ?? 0), 0);
          const vira = skusDe(g.id);
          return (
            <section key={g.id} style={{ background: "var(--pm-s)", border: "1px solid var(--pm-bs)", borderRadius: 16, padding: 18, display: "flex", flexDirection: "column", gap: 12, boxShadow: "var(--pm-sh)" }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".05em", color: "var(--pm-t3)", textTransform: "uppercase" }}>{p.material}{p.origem ? ` · ${p.origem}` : ""}</div>
                  <div style={{ fontSize: 21, fontWeight: 800 }}>{p.grao ? p.grao.charAt(0).toUpperCase() + p.grao.slice(1) : "—"}</div>
                  <div style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>{vira.length ? `vira ${vira.join(" · ")}` : "nenhuma ficha usa"}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 21, fontWeight: 800, color: total <= 0 ? "var(--pm-r)" : undefined }}>{total > 0 ? kgCurto(total) : "acabou"}</div>
                  {total > 0 && sacos > 0 && <div style={{ fontSize: 12.5, color: "var(--pm-t2)", fontWeight: 600 }}>dá ≈ {int(sacos)} sacos</div>}
                </div>
              </div>
              {g.lista.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {g.lista.map((b) => {
                    const pct = Math.max(4, Math.min(100, (b.saldo_kg / (b.qtd_inicial_kg || 1)) * 100));
                    return (
                      <button key={b.id} type="button" onClick={() => setAberto(b)} title={`${b.codigo} · ${kg(b.saldo_kg, 0)}`}
                        className="pm-hv" style={{ width: 62, display: "flex", flexDirection: "column", alignItems: "center", gap: 3, border: 0, background: "transparent", cursor: "pointer", padding: 2, font: "inherit", color: "var(--pm-t)" }}>
                        <span style={{ width: 38, height: 48, border: `2px solid ${b.lote_aberto ? "var(--pm-g)" : "var(--pm-bc)"}`, borderRadius: "6px 6px 9px 9px", position: "relative", overflow: "hidden", background: "var(--pm-s2)", display: "block" }}>
                          <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: `${pct}%`, background: b.lote_aberto ? "var(--pm-g)" : "var(--pm-a)", opacity: 0.85 }} />
                        </span>
                        <span style={{ fontSize: 10.5, fontWeight: 650, color: "var(--pm-t2)" }}>{b.codigo.split("-").slice(-1)[0]}</span>
                        <span style={{ fontSize: 10, color: "var(--pm-t3)" }}>{int(b.saldo_kg)} kg</span>
                      </button>
                    );
                  })}
                </div>
              ) : <p style={{ margin: 0, fontSize: 13, color: "var(--pm-r)" }}>Sem big bag com saldo desta farinha.</p>}
              <div style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 12.5, color: "var(--pm-t2)", borderTop: "1px solid var(--pm-b)", paddingTop: 10 }}>
                <span style={{ flex: 1 }}>{g.lista.length} big bag(s){g.lista.length !== livres.length ? ` · ${g.lista.length - livres.length} em produção` : ""}</span>
                {g.lista.length > 0 && <Botao tom="fantasma" disabled={!etiqueta.pronto || etiqueta.imprimindo} onClick={() => etiqueta.imprimir(g.lista)}>Etiquetas ({g.lista.length})</Botao>}
              </div>
            </section>
          );
        })}
      </div>

      {(chegando.data ?? []).length > 0 && (
        <Secao titulo="Chegando">
          {(chegando.data ?? []).map((c) => (
            <div key={c.tiny_id} style={{ fontSize: 13 }}>
              <b>{c.data_prevista ? dataBR(c.data_prevista) : "sem data"}</b> · {c.numero} · {c.itens.map((i) => `${kg(i.quantidade, 0)} ${i.descricao.split(" · ")[0].replace(/^farinha de mandioca\s*/i, "")}`).join(" · ")}
            </div>
          ))}
        </Secao>
      )}

      {aberto && (
        <div role="dialog" aria-modal="true" aria-label={`Big bag ${aberto.codigo}`} onClick={() => setAberto(null)}
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.35)", zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} className="pm-ui" style={{ background: "var(--pm-s)", color: "var(--pm-t)", borderRadius: 16, padding: 20, width: "min(440px, 100%)", display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <b style={{ fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: 20, flex: 1 }}>{aberto.codigo}</b>
              {aberto.lote_aberto ? <Selo tom="g">no lote {aberto.lote_aberto}</Selo> : null}
            </div>
            <div style={{ fontSize: 14 }}>{aberto.insumo ?? "sem tipo"}</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 13 }}>
              <span style={{ color: "var(--pm-t2)" }}>Saldo</span><b>{kg(aberto.saldo_kg, 0)} de {kg(aberto.qtd_inicial_kg, 0)}</b>
              <span style={{ color: "var(--pm-t2)" }}>Usado</span><b>{kg(aberto.consumido_kg, 0)}</b>
              <span style={{ color: "var(--pm-t2)" }}>Nota fiscal</span><b>{aberto.nf_numero ?? "—"}</b>
              <span style={{ color: "var(--pm-t2)" }}>Fornecedor</span><b>{aberto.fornecedor_nome ?? "—"}</b>
              <span style={{ color: "var(--pm-t2)" }}>Recebido</span><b>{dataBR(aberto.recebido_em)}</b>
              {aberto.sacos_possiveis != null && <><span style={{ color: "var(--pm-t2)" }}>Dá ainda</span><b>≈ {int(aberto.sacos_possiveis)} sacos{aberto.sku ? ` de ${aberto.sku}` : ""}</b></>}
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }}>
              <Botao tom="fantasma" onClick={() => setAberto(null)}>Fechar</Botao>
              <Botao tom="primario" disabled={!etiqueta.pronto || etiqueta.imprimindo} onClick={() => etiqueta.imprimir([aberto])}>
                {etiqueta.pronto ? "Imprimir etiqueta" : "Escolha a impressora"}
              </Botao>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
