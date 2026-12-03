import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, Search, Send, UserPlus, X } from "lucide-react";
import { toast } from "sonner";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { compacto, data, pct, reaisInt, STATUS_AMOSTRA, type Criador, type Filtro } from "./dados";
import { Avatar, Caixa, TagSituacao } from "./ui";

const POR_PAGINA = 50;
type Ordem = "pets" | "seguidores" | "entrega" | "comissao" | "conosco";
type Canal = "todos" | "video" | "live";

const TESTA: Record<Filtro, (c: Criador) => boolean> = {
  todos: () => true,
  aprovados: (c) => c.aprovado,
  novos: (c) => c.situacao === "novo",
  sem_resposta: (c) => c.situacao === "amostra_sem_resposta",
  conosco: (c) => ["vendendo", "amostra_entregue", "amostra_andamento"].includes(c.situacao),
};
const FILTROS: [Filtro, string][] = [["todos", "Todos"], ["aprovados", "Aprovados"], ["novos", "Contatos novos"], ["sem_resposta", "Amostra sem resposta"], ["conosco", "Já trabalham conosco"]];

// grava a marcação "aprovado" (tabela tiktok_afiliados_status; o app escreve, módulo ads) com atualização otimista
export function useAprovar() {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  return async (cs: Criador[], aprovado: boolean) => {
    if (!cs.length) return;
    const chave = ["tiktok-afiliados", "criadores"];
    const antes = qc.getQueryData<Criador[]>(chave);
    const ids = new Set(cs.map((c) => c.open_id));
    qc.setQueryData<Criador[]>(chave, (l) => (l ?? []).map((c) => (ids.has(c.open_id) ? { ...c, aprovado } : c)));
    const agora = new Date().toISOString();
    const { error } = await supabaseExternal.from("tiktok_afiliados_status" as any).upsert(
      cs.map((c) => ({ open_id: c.open_id, username: c.username, aprovado, aprovado_por: aprovado ? perfil?.nome ?? null : null, aprovado_em: aprovado ? agora : null, atualizado_em: agora })),
      { onConflict: "open_id" },
    );
    if (error) { qc.setQueryData(chave, antes); toast.error(`Não salvou a marcação: ${error.message}`); return; }
    qc.invalidateQueries({ queryKey: ["tiktok-afiliados", "criadores"] });
  };
}

export function TabelaCriadores({ criadores, filtro, setFiltro, aberto, onAbrir, onMensagem, onConvidar }: {
  criadores: Criador[]; filtro: Filtro; setFiltro: (f: Filtro) => void; aberto: string | null; onAbrir: (id: string | null) => void;
  onMensagem: (cs: Criador[]) => void; onConvidar: (cs: Criador[]) => void;
}) {
  const aprovar = useAprovar();
  const [busca, setBusca] = useState("");
  const [ordem, setOrdem] = useState<Ordem>("pets");
  const [canal, setCanal] = useState<Canal>("todos");
  const [pagina, setPagina] = useState(0);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  useEffect(() => setPagina(0), [filtro, busca, ordem, canal]);

  const lista = useMemo(() => {
    const t = busca.trim().toLowerCase().replace(/^@/, "");
    const r = criadores.filter(TESTA[filtro]).filter((c) => !t || `${c.username} ${c.nome ?? ""}`.toLowerCase().includes(t)).filter((c) => {
      const v = c.dados?.video;
      if (canal === "todos" || v == null) return canal === "todos";
      return canal === "video" ? v >= 0.6 : v <= 0.4;
    });
    const val = (c: Criador) => ordem === "pets" ? c.vendas_pets_brl ?? c.vendas_brl ?? -1 : ordem === "seguidores" ? c.seguidores ?? -1
      : ordem === "entrega" ? c.dados?.post ?? -1 : ordem === "comissao" ? c.dados?.com ?? -1 : c.vendas_conosco;
    return [...r].sort((a, b) => val(b) - val(a));
  }, [criadores, filtro, busca, ordem, canal]);

  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
  const vis = lista.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA);
  const sel = criadores.filter((c) => marcados.has(c.open_id));
  const todosVisMarcados = vis.length > 0 && vis.every((c) => marcados.has(c.open_id));
  const marcar = (ids: string[], on: boolean) => setMarcados((m) => { const n = new Set(m); for (const id of ids) on ? n.add(id) : n.delete(id); return n; });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <label className="gz-search" style={{ width: 300 }}>
          <Search className="h-4 w-4" style={{ color: "var(--pm-t3)" }} aria-hidden="true" />
          <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome ou @" aria-label="Buscar criador" />
        </label>
        {FILTROS.map(([id, rot]) => (
          <button key={id} type="button" className="gz-chip" data-on={filtro === id} onClick={() => setFiltro(id)}>
            {rot} <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>{criadores.filter(TESTA[id]).length}</span>
          </button>
        ))}
        <select className="gz-chip" value={canal} onChange={(e) => setCanal(e.target.value as Canal)} aria-label="Como vende">
          <option value="todos">Vende por: tudo</option><option value="video">Mais por vídeo</option><option value="live">Mais por live</option>
        </select>
        <select className="gz-chip" value={ordem} onChange={(e) => setOrdem(e.target.value as Ordem)} aria-label="Ordenar">
          <option value="pets">Ordem: vendas em Pets</option><option value="seguidores">Ordem: seguidores</option>
          <option value="entrega">Ordem: entrega de conteúdo</option><option value="comissao">Ordem: comissão média</option><option value="conosco">Ordem: vendas conosco</option>
        </select>
      </div>

      {sel.length > 0 && (
        <div style={{ position: "sticky", top: "calc(var(--topo, 69px) + 8px)", zIndex: 5, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: "8px 14px", borderRadius: 10, background: "var(--pm-t)", color: "var(--pm-bg)" }}>
          <b style={{ fontWeight: 600 }}>{sel.length} marcado(s)</b>
          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 30 }} onClick={() => onConvidar(sel)}><UserPlus className="h-4 w-4" />Convidar com comissão</button>
          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 30 }} onClick={() => onMensagem(sel)}><Send className="h-4 w-4" />Mensagem para {sel.length === 1 ? "ele" : `os ${sel.length}`}</button>
          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 30 }} onClick={() => aprovar(sel, true)}><Check className="h-4 w-4" />Marcar aprovados</button>
          <button type="button" className="gz-btn gz-btn--outline" style={{ height: 30 }} onClick={() => aprovar(sel, false)}>Tirar aprovação</button>
          <button type="button" onClick={() => setMarcados(new Set())} style={{ marginLeft: "auto", background: "none", border: 0, color: "inherit", textDecoration: "underline", cursor: "pointer" }}>limpar</button>
        </div>
      )}
      {todosVisMarcados && lista.length > vis.length && sel.length < lista.length && (
        <div className="gz-nota" style={{ textAlign: "center" }}>
          Os {vis.length} desta página estão marcados.{" "}
          <button type="button" className="gz-link" style={{ background: "none", border: 0, cursor: "pointer" }} onClick={() => marcar(lista.map((c) => c.open_id), true)}>Marcar todos os {lista.length} do filtro</button>
        </div>
      )}

      <Caixa style={{ overflowX: "auto" }}>
        <table className="gz-table" style={{ minWidth: 900 }}>
          <thead>
            <tr>
              <th style={{ width: 32 }}><input type="checkbox" checked={todosVisMarcados} onChange={(e) => marcar(vis.map((c) => c.open_id), e.target.checked)} aria-label="Marcar todos desta página" /></th>
              <th style={{ width: 44 }} title="Aprovado por você para convidar">Aprov.</th>
              <th>Criador</th><th className="r">Vendas em Pets</th><th>Como vende</th><th>Público</th>
              <th className="r">Entrega conteúdo</th><th className="r">Comissão média</th><th>Situação</th>
            </tr>
          </thead>
          <tbody>
            {vis.map((c) => {
              const v = c.dados?.video != null ? Math.round(c.dados.video * 100) : null;
              const fem = c.dados?.fem != null ? Math.round(c.dados.fem * 100) : null;
              const ativo = aberto === c.open_id;
              return (
                <tr key={c.open_id} style={ativo ? { background: "var(--pm-as)" } : undefined}>
                  <td><input type="checkbox" checked={marcados.has(c.open_id)} onChange={(e) => marcar([c.open_id], e.target.checked)} aria-label={`Marcar ${c.username}`} /></td>
                  <td>
                    <button type="button" aria-pressed={c.aprovado} title={c.aprovado ? `Aprovado${c.aprovado_por ? ` por ${c.aprovado_por}` : ""} · clique para tirar` : "Marcar como aprovado"}
                      onClick={() => aprovar([c], !c.aprovado)}
                      style={{ width: 28, height: 28, borderRadius: 6, display: "grid", placeItems: "center", cursor: "pointer",
                        border: `1.5px solid ${c.aprovado ? "var(--pm-g)" : "var(--pm-bc)"}`, background: c.aprovado ? "var(--pm-g)" : "var(--pm-s)", color: "#fff" }}>
                      {c.aprovado && <X className="h-4 w-4" strokeWidth={3} />}
                    </button>
                  </td>
                  <td>
                    <button type="button" onClick={() => onAbrir(ativo ? null : c.open_id)} style={{ display: "flex", alignItems: "center", gap: 10, background: "none", border: 0, padding: 0, cursor: "pointer", textAlign: "left", color: "inherit" }}>
                      <Avatar texto={c.nome || c.username} ok={c.situacao === "vendendo"} />
                      <span>
                        <b style={{ fontWeight: 600 }}>{c.nome || c.username}</b>
                        <span className="gz-nota" style={{ display: "block" }}>@{c.username}{c.nivel ? ` · nível ${c.nivel}` : ""}{c.dados?.uf?.[0] ? ` · ${uf(c.dados.uf[0])}` : ""}{!c.no_ranking ? " · fora do ranking" : ""}</span>
                      </span>
                    </button>
                  </td>
                  <td className="r">
                    <b style={{ fontWeight: 600 }}>{reaisInt(c.vendas_pets_brl ?? c.vendas_brl)}</b>
                    {c.parte_pets != null && <span className="gz-nota" style={{ display: "block" }}>{Math.round(c.parte_pets * 100)}% das vendas</span>}
                  </td>
                  <td><BarraCanal v={v} /></td>
                  <td>{c.dados?.idade ? `${c.dados.idade}${fem != null ? ` · ${fem}% mulheres` : ""}` : "—"}</td>
                  <td className="r">{pct(c.dados?.post, 0)}</td>
                  <td className="r">{pct(c.dados?.com)}</td>
                  <td><TagSituacao s={c.situacao} extra={c.situacao === "vendendo" ? reaisInt(c.vendas_conosco) : undefined} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!lista.length && <p style={{ padding: 24, textAlign: "center", color: "var(--pm-t3)" }}>Nenhum criador com esse filtro.</p>}
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "10px 14px" }}>
          <span className="gz-nota">{lista.length ? `${pagina * POR_PAGINA + 1}–${Math.min(lista.length, (pagina + 1) * POR_PAGINA)} de ${lista.length}` : "0"} · vendas = dólar da API × 5,5; período não informado pelo TikTok</span>
          {paginas > 1 && (
            <div className="gz-pager">
              <button type="button" disabled={pagina === 0} onClick={() => setPagina((p) => p - 1)} aria-label="Página anterior">‹</button>
              {Array.from({ length: paginas }, (_, i) => i).filter((i) => i < 3 || Math.abs(i - pagina) <= 1 || i === paginas - 1).map((i, k, arr) => (
                <span key={i} style={{ display: "contents" }}>
                  {k > 0 && i - arr[k - 1] > 1 && <span style={{ color: "var(--pm-t3)" }}>…</span>}
                  <button type="button" data-on={i === pagina} onClick={() => setPagina(i)}>{i + 1}</button>
                </span>
              ))}
              <button type="button" disabled={pagina >= paginas - 1} onClick={() => setPagina((p) => p + 1)} aria-label="Próxima página">›</button>
            </div>
          )}
        </div>
      </Caixa>
    </div>
  );
}

const uf = (s: string) => ({ "SAO PAULO": "SP", "RIO DE JANEIRO": "RJ", "MINAS GERAIS": "MG", PARANA: "PR", "RIO GRANDE DO SUL": "RS", "SANTA CATARINA": "SC", BAHIA: "BA", GOIAS: "GO", PERNAMBUCO: "PE", CEARA: "CE", "DISTRITO FEDERAL": "DF", "ESPIRITO SANTO": "ES" } as Record<string, string>)[s.toUpperCase()] ?? s.toLowerCase().replace(/\b\p{L}/gu, (l) => l.toUpperCase());

function BarraCanal({ v }: { v: number | null }) {
  if (v == null) return <span className="gz-nota">—</span>;
  return (
    <div>
      <div style={{ display: "flex", width: 90, height: 6, borderRadius: 3, overflow: "hidden", background: "var(--pm-b)" }} aria-hidden="true">
        <span style={{ width: `${v}%`, background: "var(--pm-a)" }} />
        {v > 0 && v < 100 && <span style={{ width: 2, background: "var(--pm-s)" }} />}
        <span style={{ flex: 1, background: v < 100 ? "var(--pm-st1)" : "transparent" }} />
      </div>
      <span className="gz-nota">{v >= 95 ? "só vídeo" : v <= 5 ? "só live" : `${v}% vídeo · ${100 - v}% live`}</span>
    </div>
  );
}

export function PerfilCriador({ c, onFechar, onConvidar, onMensagem }: { c: Criador; onFechar: () => void; onConvidar: () => void; onMensagem: () => void }) {
  const aprovar = useAprovar();
  const d = c.dados ?? {};
  const motivos: string[] = [];
  if ((c.parte_pets ?? 0) >= 0.9) motivos.push("vende quase só Pets");
  if ((d.post ?? 0) >= 85) motivos.push(`posta em ${Math.round(d.post!)}% das amostras que recebe`);
  if ((d.ticket ?? 0) >= 100) motivos.push(`ticket médio alto (${reaisInt(d.ticket)}), bom para os kits`);
  if ((d.com ?? 99) <= 8) motivos.push(`costuma aceitar ${pct(d.com)} de comissão`);
  if ((d.post ?? 100) < 60) motivos.push(`atenção: só ${Math.round(d.post!)}% das amostras viram post`);
  return (
    <Caixa style={{ padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Avatar texto={c.nome || c.username} tam={46} ok={c.situacao === "vendendo"} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b style={{ fontSize: 16, fontWeight: 600 }}>{c.nome || c.username}</b>
          <div className="gz-nota">@{c.username} · {compacto(c.seguidores)} seguidores{c.nivel ? ` · nível ${c.nivel}` : ""}</div>
        </div>
        <button type="button" className="gz-btn gz-btn--text" onClick={onFechar} aria-label="Fechar perfil"><X className="h-4 w-4" /></button>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <TagSituacao s={c.situacao} />
        <a className="gz-link" href={`https://www.tiktok.com/@${encodeURIComponent(c.username)}`} target="_blank" rel="noopener" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 13 }}>Abrir no TikTok<ExternalLink className="h-3 w-3" /></a>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
        <Numero rotulo="Vendas em Pets" valor={reaisInt(c.vendas_pets_brl ?? c.vendas_brl)} />
        <Numero rotulo="Ticket médio" valor={reaisInt(d.ticket)} />
        <Numero rotulo="Vídeos · lives" valor={`${d.videos ?? "—"} · ${d.lives ?? "—"}`} />
        <Numero rotulo="Entrega conteúdo" valor={pct(d.post, 0)} />
      </div>
      {d.idade && <div><div className="gz-nota">Público</div>{d.idade} anos{d.fem != null ? ` · ${Math.round(d.fem * 100)}% mulheres` : ""}{d.uf?.length ? ` · ${d.uf.map(uf).join(", ")}` : ""}</div>}
      {motivos.length > 0 && <div><div className="gz-nota">Leitura</div>{motivos.join("; ")}.</div>}
      <div style={{ borderTop: "1px solid var(--pm-b)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 4 }}>
        <div className="gz-nota">Histórico conosco</div>
        {c.pedidos > 0 && <span>{c.pedidos} venda(s) · {reaisInt(c.vendas_conosco)} · comissão {reaisInt(c.comissao_conosco)} · última {data(c.ultima_venda)}</span>}
        {c.amostras > 0 && <span>{c.amostras} pedido(s) de amostra{c.amostra_status ? ` · último: ${STATUS_AMOSTRA[c.amostra_status] ?? c.amostra_status.toLowerCase()}` : ""}</span>}
        {c.convite_em && <span>convite enviado em {data(c.convite_em)}</span>}
        {c.msg_em && <span>mensagem enviada em {data(c.msg_em)}</span>}
        {!c.pedidos && !c.amostras && !c.convite_em && !c.msg_em && <span>nenhum contato ainda</span>}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="gz-btn gz-btn--primary" onClick={onConvidar}><UserPlus className="h-4 w-4" />Convidar com comissão</button>
        <button type="button" className="gz-btn gz-btn--outline" onClick={onMensagem}><Send className="h-4 w-4" />Mensagem</button>
        <button type="button" className="gz-btn gz-btn--outline" onClick={() => aprovar([c], !c.aprovado)}>{c.aprovado ? "Tirar aprovação" : "Marcar aprovado"}</button>
      </div>
    </Caixa>
  );
}

function Numero({ rotulo, valor }: { rotulo: string; valor: string }) {
  return <div style={{ background: "var(--pm-s2)", borderRadius: 10, padding: "8px 10px" }}><div className="gz-nota">{rotulo}</div><b style={{ fontSize: 16, fontWeight: 600 }}>{valor}</b></div>;
}
