// Produção › Fila (layout novo, 23/dez/2026): as ordens abertas em grupos (atrasadas, esta semana, depois, sem prazo,
// prontas para fechar), na ordem da fila de prioridade. Ordens repetidas do mesmo produto aparecem com "Juntar".
// Ao lado, o que o Agente de Abastecimento pede e ainda não tem ordem. As escritas são as de sempre (producao_op,
// producao_op_reordenar); editar quantidade e juntar só o administrador (o banco confere).
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { Botao, Selo } from "../ui";
import { NovaOrdem, fecharOrdem } from "../OrdensProducao";
import {
  brl, erroMsg, farinhaCurta, int, useBigBags, useFotos, useInsumos, useOrdensProducao, useParametros, type OrdemProducao,
} from "@/lib/producao";
import { Chip, Foto, Ponto, Secao, fmtDia, hojeISO, kgCurto, useAbastProduzir } from "./comum";

type Filtro = "todas" | "atrasadas" | "sem_mp" | "repetidas";

export function Fila({ onProduzir, onIrLote }: { onProduzir: (op: OrdemProducao) => void; onIrLote: (id: number) => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const admin = !!perfil?.modulos.includes("todos");
  const ops = useOrdensProducao(false);
  const params = useParametros();
  const insumos = useInsumos();
  const bags = useBigBags();
  const abast = useAbastProduzir();
  const [filtro, setFiltro] = useState<Filtro>("todas");
  const [nova, setNova] = useState<string | null>(null);
  const [editar, setEditar] = useState<OrdemProducao | null>(null);
  const [filaLocal, setFilaLocal] = useState<number[] | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const hoje = hojeISO();
  const em7 = new Date(Date.now() + 7 * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  const recarregar = () => void qc.invalidateQueries({ queryKey: ["producao"] });

  const banco = useMemo(() => (ops.data ?? []).filter((o) => o.status === "aberta")
    .sort((a, b) => (a.posicao ?? 1e9) - (b.posicao ?? 1e9) || b.criado_em.localeCompare(a.criado_em)), [ops.data]);
  const porId = new Map(banco.map((o) => [o.id, o]));
  const fila = filaLocal && filaLocal.length === banco.length && filaLocal.every((id) => porId.has(id)) ? filaLocal.map((id) => porId.get(id)!) : banco;
  const fotos = useFotos(fila.map((o) => o.sku)).data ?? {};

  const contagemSku = fila.reduce((m, o) => m.set(o.sku, (m.get(o.sku) ?? 0) + 1), new Map<string, number>());
  const nomeInsumo = (id: number | null | undefined) => (insumos.data ?? []).find((i) => Number(i.id) === Number(id))?.nome ?? "";
  const kgDaFarinha = (id: number | null | undefined) =>
    (bags.data ?? []).filter((b) => id != null && Number(b.insumo_id) === Number(id) && !b.lote_aberto).reduce((t, b) => t + Math.max(0, b.saldo_kg), 0);
  const mpDe = (sku: string): { texto: string; tom: "r" | "a" | "g"; falta: boolean } => {
    const p = params.data?.find((x) => x.sku === sku);
    if (!p?.farinha_id) return { texto: "ficha sem farinha", tom: "a", falta: true };
    const k = kgDaFarinha(p.farinha_id);
    const f = farinhaCurta(nomeInsumo(p.farinha_id));
    if (k <= 0) return { texto: `${f} · acabou`, tom: "r", falta: true };
    const sacos = Math.floor(k / (p.consumo_padrao_kg || 4.1));
    return { texto: `${f} · ${kgCurto(k)} (≈ ${int(sacos)} sacos)`, tom: sacos < 100 ? "a" : "g", falta: false };
  };

  const grupoDe = (o: OrdemProducao) =>
    o.falta <= 0 ? "prontas" : !o.prazo ? "sem_prazo" : o.prazo < hoje ? "atrasadas" : o.prazo <= em7 ? "semana" : "depois";
  const passa = (o: OrdemProducao) =>
    filtro === "todas" || (filtro === "atrasadas" && grupoDe(o) === "atrasadas") || (filtro === "sem_mp" && mpDe(o.sku).falta)
    || (filtro === "repetidas" && (contagemSku.get(o.sku) ?? 0) > 1);
  const GRUPOS: Array<{ id: string; nome: string; cor: "r" | "a" | "g" | "n" }> = [
    { id: "atrasadas", nome: "Atrasadas", cor: "r" }, { id: "semana", nome: "Próximos 7 dias", cor: "a" },
    { id: "depois", nome: "Depois", cor: "n" }, { id: "sem_prazo", nome: "Sem prazo", cor: "n" }, { id: "prontas", nome: "Quantidade atingida: fechar", cor: "g" },
  ];
  const n = {
    atrasadas: fila.filter((o) => grupoDe(o) === "atrasadas").length,
    sem_mp: fila.filter((o) => mpDe(o.sku).falta).length,
    repetidas: fila.filter((o) => (contagemSku.get(o.sku) ?? 0) > 1).length,
  };
  const faltaTotal = fila.reduce((t, o) => t + Math.max(0, o.falta), 0);

  async function gravarFila(ids: number[]) {
    setFilaLocal(ids);
    try {
      const { error } = await supabaseExternal.rpc("producao_op_reordenar" as never, { p_ids: ids } as never);
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: ["producao", "ops"] });
    } catch (e) { toast.error(`Não deu para mudar a prioridade: ${erroMsg(e)}`); } finally { setFilaLocal(null); }
  }
  function mover(id: number, delta: number) {
    const ids = fila.map((o) => o.id);
    const de = ids.indexOf(id); const para = de + delta;
    if (de < 0 || para < 0 || para >= ids.length) return;
    ids.splice(de, 1); ids.splice(para, 0, id);
    void gravarFila(ids);
  }

  async function juntar(sku: string) {
    const todas = fila.filter((o) => o.sku === sku);
    const [fica, ...outras] = todas;
    if (!fica || !outras.length) return;
    const bloqueio = outras.find((o) => o.produzido > 0 || o.lote_aberto_id);
    if (bloqueio) return toast.error(`A ordem #${bloqueio.id} já tem produção ligada: conclua ou cancele à mão.`);
    const novaQtd = fica.qtd + outras.reduce((t, o) => t + o.qtd, 0);
    const prazos = todas.map((o) => o.prazo).filter((p): p is string => !!p).sort();
    if (!window.confirm(`Juntar ${todas.length} ordens do ${sku} na #${fica.id}?\n\nA #${fica.id} passa de ${int(fica.qtd)} para ${int(novaQtd)} sacos${prazos[0] ? `, prazo ${fmtDia(prazos[0])}` : ""}.\n${outras.map((o) => `#${o.id} (${int(o.qtd)} sacos)`).join(", ")} será(ão) cancelada(s) como "juntada à #${fica.id}".`)) return;
    setOcupado(true);
    try {
      const { error } = await supabaseExternal.from("producao_op" as never).update({
        qtd: novaQtd, prazo: prazos[0] ?? fica.prazo, editado_em: new Date().toISOString(), editado_por: perfil?.nome ?? null,
      } as never).eq("id", fica.id);
      if (error) throw error;
      for (const o of outras) await fecharOrdem(o, "cancelada", perfil?.nome ?? null, () => {}, `juntada à ordem #${fica.id}`);
      toast.success(`Ordens do ${sku} juntadas na #${fica.id}.`);
    } catch (e) { toast.error(`Não deu para juntar: ${erroMsg(e)}`); } finally { setOcupado(false); recarregar(); }
  }

  const faltaSemOrdem = (abast.data?.itens ?? [])
    .map((x) => ({ ...x, semOrdem: Math.max(0, Math.round(x.sacos - (x.ordem_aberta ?? 0))) }))
    .filter((x) => x.semOrdem > 0)
    .sort((a, b) => (a.cobertura_dias ?? 999) - (b.cobertura_dias ?? 999));

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "flex-start" }}>
      <div style={{ flex: "999 1 640px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <Chip ativo={filtro === "todas"} onClick={() => setFiltro("todas")}>Todas · {fila.length}</Chip>
          <Chip ativo={filtro === "atrasadas"} onClick={() => setFiltro("atrasadas")}>Atrasadas · {n.atrasadas}</Chip>
          <Chip ativo={filtro === "sem_mp"} onClick={() => setFiltro("sem_mp")}>Sem matéria-prima · {n.sem_mp}</Chip>
          <Chip ativo={filtro === "repetidas"} onClick={() => setFiltro("repetidas")}>Repetidas · {n.repetidas}</Chip>
          <span style={{ flex: 1 }} />
          <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>{int(faltaTotal)} sacos na fila{admin ? " · ▲▼ muda a prioridade" : ""}</span>
          <Botao tom="primario" onClick={() => setNova("")}>+ Nova ordem</Botao>
        </div>

        {ops.isLoading && <p style={{ color: "var(--pm-t3)" }}>Carregando a fila…</p>}
        {ops.error && <p style={{ color: "var(--pm-r)" }}>Não deu para ler as ordens ({(ops.error as Error).message}).</p>}
        {!ops.isLoading && !fila.length && <Secao><p style={{ margin: 0, color: "var(--pm-t3)" }}>Nenhuma ordem aberta. Use “Nova ordem” ou crie a partir do que o Abastecimento pede.</p></Secao>}

        {GRUPOS.map((g) => {
          const itens = fila.filter((o) => grupoDe(o) === g.id && passa(o));
          if (!itens.length) return null;
          return (
            <Secao key={g.id} titulo={<span style={{ display: "inline-flex", alignItems: "center" }}><Ponto tom={g.cor} />{g.nome}</span>}
              direita={<span style={{ fontSize: 13, color: "var(--pm-t2)" }}>{itens.length} ordem(ns) · {int(itens.reduce((t, o) => t + Math.max(0, o.falta), 0))} sacos</span>}>
              <div style={{ overflowX: "auto" }}>
                <div style={{ minWidth: 860 }}>
                  {itens.map((o, i) => {
                    const pos = fila.indexOf(o);
                    const pct = Math.min(100, o.qtd ? (o.produzido / o.qtd) * 100 : 0);
                    const mp = mpDe(o.sku);
                    const repetida = (contagemSku.get(o.sku) ?? 0) > 1;
                    const venceu = o.prazo && o.prazo < hoje;
                    return (
                      <div key={o.id} style={{ display: "grid", gridTemplateColumns: "44px minmax(0,2.3fr) minmax(0,1.4fr) minmax(0,1.8fr) minmax(0,0.9fr) auto", gap: 12, alignItems: "center", padding: "10px 0", borderTop: i ? "1px solid var(--pm-b)" : undefined }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <b style={{ fontSize: 15, color: "var(--pm-t2)", minWidth: 22 }}>{pos + 1}º</b>
                          {admin && (
                            <span style={{ display: "inline-flex", flexDirection: "column", lineHeight: 1 }}>
                              <button type="button" aria-label="Subir na fila" disabled={pos === 0} onClick={() => mover(o.id, -1)} style={{ border: 0, background: "none", cursor: "pointer", color: pos === 0 ? "var(--pm-bs)" : "var(--pm-t2)", fontSize: 11, padding: 2 }}>▲</button>
                              <button type="button" aria-label="Descer na fila" disabled={pos === fila.length - 1} onClick={() => mover(o.id, 1)} style={{ border: 0, background: "none", cursor: "pointer", color: pos === fila.length - 1 ? "var(--pm-bs)" : "var(--pm-t2)", fontSize: 11, padding: 2 }}>▼</button>
                            </span>
                          )}
                        </div>
                        <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                          <Foto src={fotos[o.sku]} lado={42} />
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                              <b>{o.sku}</b> <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>#{o.id}</span>
                              {o.prioridade === "urgente" && <Selo tom="r">urgente</Selo>}
                              {repetida && <Selo tom="azul">repetida</Selo>}
                              {o.lote_aberto_id && <Selo tom="g">em produção</Selo>}
                            </div>
                            <div style={{ fontSize: 12.5, color: "var(--pm-t2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{o.produto}</div>
                            {(o.embalagem || o.obs || o.bonus_saco != null) && (
                              <div style={{ fontSize: 11.5, color: "var(--pm-t3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {[o.embalagem, o.bonus_saco != null ? `bônus ${brl(o.bonus_saco)}/saco` : null, o.obs].filter(Boolean).join(" · ")}
                              </div>
                            )}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 13 }}><b>{int(o.produzido)}</b> de {int(o.qtd)}{o.falta > 0 ? <span style={{ color: "var(--pm-t3)" }}> · faltam {int(o.falta)}</span> : null}</div>
                          <div style={{ height: 7, borderRadius: 5, background: "var(--pm-s2)", marginTop: 5, overflow: "hidden" }}>
                            <div style={{ height: "100%", width: `${pct}%`, background: pct >= 100 ? "var(--pm-g)" : "var(--pm-a)" }} />
                          </div>
                        </div>
                        <div style={{ fontSize: 13, display: "flex", alignItems: "center" }}><Ponto tom={mp.tom} />{mp.texto}</div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: venceu ? "var(--pm-r)" : o.prazo === hoje ? "var(--pm-am)" : "var(--pm-t2)" }}>
                          {o.prazo ? (venceu ? `venceu ${fmtDia(o.prazo)}` : o.prazo === hoje ? "hoje" : fmtDia(o.prazo)) : "sem prazo"}
                        </div>
                        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", flexWrap: "wrap" }}>
                          {o.lote_aberto_id ? <Botao onClick={() => onIrLote(o.lote_aberto_id!)}>Ver lote</Botao>
                            : o.falta > 0 ? <Botao tom="primario" onClick={() => onProduzir(o)}>Produzir</Botao> : null}
                          {repetida && admin && fila.find((x) => x.sku === o.sku)?.id === o.id && <Botao disabled={ocupado} onClick={() => juntar(o.sku)}>Juntar</Botao>}
                          <Botao tom={o.falta <= 0 ? "ok" : "secundario"} onClick={() => fecharOrdem(o, "concluida", perfil?.nome ?? null, recarregar)}>Concluir</Botao>
                          {admin && <Botao tom="fantasma" onClick={() => setEditar(o)}>Editar</Botao>}
                          <Botao tom="fantasma" onClick={() => fecharOrdem(o, "cancelada", perfil?.nome ?? null, recarregar)}>Cancelar</Botao>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Secao>
          );
        })}
      </div>

      <aside style={{ flex: "1 1 320px", minWidth: 0, display: "flex", flexDirection: "column", gap: 16 }}>
        <Secao titulo="O Abastecimento pede">
          <p style={{ margin: 0, fontSize: 13, color: "var(--pm-t2)" }}>Fabricados que vão faltar e ainda não têm ordem que cubra. Mesma conta da tela Abastecimento (galpão + Full + venda por dia).</p>
          {abast.isLoading && <p style={{ margin: 0, color: "var(--pm-t3)" }}>Carregando…</p>}
          {abast.error && <p style={{ margin: 0, color: "var(--pm-r)" }}>Não deu para ler o Abastecimento.</p>}
          {!abast.isLoading && !faltaSemOrdem.length && <p style={{ margin: 0, color: "var(--pm-t3)" }}>Tudo coberto pelas ordens abertas.</p>}
          {faltaSemOrdem.map((x) => (
            <div key={x.sku} style={{ display: "flex", gap: 10, alignItems: "center", padding: 10, border: "1px solid var(--pm-b)", borderRadius: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <b>{x.sku}</b> <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>curva {x.curva}</span>
                <div style={{ fontSize: 12.5, color: "var(--pm-t2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{x.nome}</div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: (x.cobertura_dias ?? 99) < 7 ? "var(--pm-r)" : "var(--pm-am)" }}>
                  {x.cobertura_dias != null ? `dura ${int(x.cobertura_dias)} dia(s)` : "sem contagem"} · faltam {int(x.semOrdem)} sacos{x.ordem_aberta ? ` além das ordens (${int(x.ordem_aberta)})` : ""}
                </div>
                {(!x.farinha_ok || !x.embalagem_ok) && (
                  <div style={{ fontSize: 12, color: "var(--pm-r)" }}>{[!x.farinha_ok ? "falta farinha" : null, !x.embalagem_ok ? "falta embalagem" : null].filter(Boolean).join(" · ")}</div>
                )}
              </div>
              <Botao onClick={() => setNova(x.sku)}>Criar ordem</Botao>
            </div>
          ))}
        </Secao>
        <Secao titulo="Como a fila funciona">
          <div style={{ fontSize: 13, color: "var(--pm-t2)", lineHeight: 1.55 }}>
            A 1ª ordem é a do botão "Produzir o próximo" da tela Hoje.<br />
            Ordem nova entra no fim da fila; o administrador muda a posição com ▲▼.<br />
            Duas ordens abertas do mesmo produto aparecem como <b>repetida</b>: "Juntar" soma tudo na primeira.<br />
            Quando a quantidade é atingida, a ordem vai para "fechar".
          </div>
        </Secao>
      </aside>

      <NovaOrdem sku={nova} onFechar={() => { setNova(null); recarregar(); }} />
      <NovaOrdem sku={null} editar={editar} onFechar={() => { setEditar(null); recarregar(); }} />
    </div>
  );
}
