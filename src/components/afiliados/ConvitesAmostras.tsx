import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { amostraAberta, chamar, compacto, data, dataHora, pct, reaisInt, STATUS_AMOSTRA, type Criador } from "./dados";
import { Avatar, Caixa, Carregando, Erro, Foto, Status } from "./ui";

export interface Amostra {
  id: string; open_id: string | null; username: string | null; nome: string | null; seguidores: number | null; vendas_brl: number | null;
  entrega_pct: number | null; product_id: string | null; produto: string | null; imagem: string | null; comissao_pct: number | null;
  origem: string | null; status: string | null; order_id: string | null; expira_em: string | null; criado_em: string | null;
}
interface Convite { id: string; nome: string | null; status: string | null; fim: string | null; produtos: { id: string; target_commission_rate: number }[] | null; criadores: string[] | null; criado_por: string | null; criado_em: string }
interface PedidoAf { order_id: string; sku_id: string; criado_em: string | null; username: string | null; seller_sku: string | null; quantidade: number | null; preco: number | null; comissao_pct: number | null; comissao_estimada: number | null; comissao_paga: number | null; tipo_conteudo: string | null; liquidacao: string | null; devolvido: string | null }

export function useAmostras() {
  return useQuery({
    queryKey: ["tiktok-afiliados", "amostras"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("tiktok_afiliados_amostras" as any).select("*").order("criado_em", { ascending: false }).limit(1000);
      if (error) throw error;
      return (data ?? []) as unknown as Amostra[];
    },
  });
}

const MOTIVOS: [string, string][] = [["OUT_OF_STOCK", "sem estoque"], ["NOT_MATCH", "o perfil não combina com o produto"], ["OFFLINE", "produto fora do ar"], ["OTHER", "outro motivo"]];

// Aprovar ou recusar um pedido de amostra (edge fn tiktok-afiliados?modulo=amostra, com prévia e confirmação).
export function AmostraDialog({ id, onFechar }: { id: string; onFechar: () => void }) {
  const qc = useQueryClient();
  const am = useAmostras().data?.find((a) => a.id === id);
  const [acao, setAcao] = useState<"aprovar" | "recusar">("aprovar");
  const [motivo, setMotivo] = useState("OUT_OF_STOCK");
  const [enviando, setEnviando] = useState(false);
  async function enviar() {
    setEnviando(true);
    try {
      const j = await chamar("amostra", { id, acao, motivo, confirmar: true });
      if (!j.enviado) throw new Error(j.message ?? "o TikTok recusou");
      toast.success(acao === "aprovar" ? "Amostra aprovada. O TikTok cria o pedido para a loja enviar." : "Amostra recusada.");
      qc.invalidateQueries({ queryKey: ["tiktok-afiliados"] });
      onFechar();
    } catch (e) { toast.error(`Não foi: ${(e as Error).message}`); } finally { setEnviando(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !enviando && onFechar()}>
      <DialogContent className="max-w-lg pm-ui gz-ui">
        <DialogHeader>
          <DialogTitle>Pedido de amostra{am?.username ? ` de @${am.username}` : ""}</DialogTitle>
          <DialogDescription>{am?.produto ?? "produto"}{am?.expira_em ? ` · responder até ${dataHora(am.expira_em)}` : ""}</DialogDescription>
        </DialogHeader>
        {am && (
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <Foto src={am.imagem} tam={56} />
            <div className="gz-nota">{compacto(am.seguidores)} seguidores · vende {reaisInt(am.vendas_brl)} · posta em {pct(am.entrega_pct, 0)} das amostras · comissão {pct(am.comissao_pct)}</div>
          </div>
        )}
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="gz-chip" data-on={acao === "aprovar"} onClick={() => setAcao("aprovar")}>Aprovar</button>
          <button type="button" className="gz-chip" data-on={acao === "recusar"} onClick={() => setAcao("recusar")}>Recusar</button>
        </div>
        {acao === "recusar" && (
          <select className="gz-chip" value={motivo} onChange={(e) => setMotivo(e.target.value)} aria-label="Motivo da recusa">
            {MOTIVOS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        )}
        <div style={{ border: "1px solid var(--pm-am)", background: "var(--pm-ams)", borderRadius: 10, padding: 10, fontSize: 13.5 }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 600 }}><AlertTriangle className="h-4 w-4" />Vai para o TikTok, sem volta</div>
          {acao === "aprovar" ? "Aprovando, o TikTok cria um pedido de amostra e a loja precisa enviar o produto no prazo (senão o TikTok cancela por \"a loja não enviou\")." : "O criador recebe a recusa com o motivo escolhido."}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="gz-btn gz-btn--outline" onClick={onFechar}>Cancelar</button>
          <button type="button" className="gz-btn gz-btn--primary" disabled={enviando} onClick={enviar}>{enviando && <Loader2 className="h-4 w-4 animate-spin" />}{acao === "aprovar" ? "Aprovar no TikTok" : "Recusar no TikTok"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ConvitesAmostras({ criadores }: { criadores: Criador[] }) {
  const amQ = useAmostras();
  const [aberta, setAberta] = useState<string | null>(null);
  const [historico, setHistorico] = useState(false);
  const convQ = useQuery({
    queryKey: ["tiktok-afiliados", "convites"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("tiktok_afiliados_convites" as any).select("*").order("criado_em", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as Convite[];
    },
  });
  const porId = useMemo(() => new Map(criadores.map((c) => [c.open_id, c])), [criadores]);
  const ams = amQ.data ?? [];
  const aprovar = ams.filter((a) => amostraAberta(a.status, a.order_id)).sort((a, b) => (a.expira_em ?? "").localeCompare(b.expira_em ?? ""));
  const andamento = ams.filter((a) => a.order_id && a.order_id !== "0" && !a.status?.endsWith("CANCELLED") && a.status !== "COMPLETED");
  const porStatus = Object.entries(ams.reduce<Record<string, number>>((m, a) => { const k = a.status ?? "?"; m[k] = (m[k] ?? 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);

  if (amQ.isLoading) return <Carregando texto="Carregando amostras e convites…" />;
  if (amQ.error) return <Erro texto={(amQ.error as Error).message} />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="gz-secao">
        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}><h2 className="gz-h2">Pedidos de amostra para aprovar</h2><span className="gz-nota">sem resposta no prazo, o TikTok cancela e o criador desiste</span></div>
        <Caixa style={{ overflowX: "auto" }}>
          <table className="gz-table" style={{ minWidth: 820 }}>
            <thead><tr><th>Criador</th><th>Produto</th><th className="r">Vendas do criador</th><th className="r">Entrega conteúdo</th><th className="r">Comissão</th><th>Responder até</th><th /></tr></thead>
            <tbody>
              {aprovar.map((a) => {
                const h = a.expira_em ? (Date.parse(a.expira_em) - Date.now()) / 3_600_000 : null;
                return (
                  <tr key={a.id}>
                    <td><div style={{ display: "flex", gap: 10, alignItems: "center" }}><Avatar texto={a.nome || a.username || "?"} /><span><b style={{ fontWeight: 600 }}>{a.nome || a.username}</b><span className="gz-nota" style={{ display: "block" }}>@{a.username} · {compacto(a.seguidores)} seguidores</span></span></div></td>
                    <td><div style={{ display: "flex", gap: 8, alignItems: "center" }}><Foto src={a.imagem} tam={36} /><span style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.produto}</span></div></td>
                    <td className="r">{reaisInt(a.vendas_brl)}</td>
                    <td className="r">{pct(a.entrega_pct, 0)}</td>
                    <td className="r">{pct(a.comissao_pct)}</td>
                    <td><Status cor={h != null && h < 24 ? "var(--pm-r)" : "var(--pm-am)"}>{dataHora(a.expira_em)}</Status></td>
                    <td className="r"><button type="button" className="gz-btn gz-btn--primary" style={{ height: 30 }} onClick={() => setAberta(a.id)}>Aprovar ou recusar</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!aprovar.length && <p style={{ padding: 18, margin: 0, color: "var(--pm-t3)" }}>Nenhum pedido de amostra esperando agora.</p>}
        </Caixa>
      </section>

      {andamento.length > 0 && (
        <section className="gz-secao">
          <h2 className="gz-h2">Amostras aprovadas em andamento</h2>
          <Caixa style={{ overflowX: "auto" }}>
            <table className="gz-table"><thead><tr><th>Criador</th><th>Produto</th><th>Pedido do TikTok</th><th>Situação</th></tr></thead>
              <tbody>{andamento.map((a) => <tr key={a.id}><td>@{a.username}</td><td>{a.produto}</td><td className="gz-code">{a.order_id}</td><td>{STATUS_AMOSTRA[a.status ?? ""] ?? a.status?.toLowerCase()}</td></tr>)}</tbody>
            </table>
          </Caixa>
        </section>
      )}

      <section className="gz-secao">
        <h2 className="gz-h2">Convites enviados</h2>
        <Caixa style={{ overflowX: "auto" }}>
          <table className="gz-table" style={{ minWidth: 760 }}>
            <thead><tr><th>Convite</th><th>Criadores</th><th>Produtos e comissão</th><th>Situação</th><th>Vale até</th></tr></thead>
            <tbody>
              {(convQ.data ?? []).map((c) => {
                const ps = c.produtos ?? [];
                const taxas = ps.map((p) => p.target_commission_rate / 100);
                return (
                  <tr key={c.id}>
                    <td><b style={{ fontWeight: 600 }}>{c.nome ?? "—"}</b><span className="gz-nota" style={{ display: "block" }}>{c.criado_por ? `por ${c.criado_por} · ` : ""}{data(c.criado_em)}</span></td>
                    <td>{(c.criadores ?? []).map((id) => porId.get(id)?.username ? "@" + porId.get(id)!.username : "criador").join(", ") || "—"}</td>
                    <td>{ps.length} produto(s){taxas.length ? ` · ${Math.min(...taxas) === Math.max(...taxas) ? pct(taxas[0]) : `${pct(Math.min(...taxas))} a ${pct(Math.max(...taxas))}`}` : ""}</td>
                    <td><Status cor={c.status === "ONGOING" ? "var(--pm-g)" : "var(--pm-st5)"}>{c.status === "ONGOING" ? "ativo" : (c.status ?? "—").toLowerCase()}</Status></td>
                    <td>{data(c.fim)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!convQ.data?.length && <p style={{ padding: 18, margin: 0, color: "var(--pm-t3)" }}>Nenhum convite enviado ainda. Marque criadores na aba Criadores e clique em "Convidar com comissão".</p>}
        </Caixa>
      </section>

      <section className="gz-secao">
        <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start", paddingLeft: 0 }} onClick={() => setHistorico((x) => !x)}>{historico ? "▾" : "▸"} Histórico de amostras ({ams.length})</button>
        {historico && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {porStatus.map(([s, n]) => <Status key={s} cor={s === "COMPLETED" ? "var(--pm-g)" : s === "OVERDUE_CANCELLED" || s === "SELLER_NOT_SHIP_CANCELLED" ? "var(--pm-r)" : "var(--pm-st5)"}>{STATUS_AMOSTRA[s] ?? s.toLowerCase()} · {n}</Status>)}
          </div>
        )}
      </section>
      {aberta && <AmostraDialog id={aberta} onFechar={() => setAberta(null)} />}
    </div>
  );
}

// Resultados: vendas por criador e as vendas de afiliado mais recentes (espelho do TikTok, até 500 pedidos).
export function ResultadosAba({ criadores, onAbrir }: { criadores: Criador[]; onAbrir: (open_id: string) => void }) {
  const q = useQuery({
    queryKey: ["tiktok-afiliados", "pedidos"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("tiktok_afiliados_pedidos" as any).select("*").order("criado_em", { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as unknown as PedidoAf[];
    },
  });
  const porUser = useMemo(() => new Map(criadores.map((c) => [c.username, c])), [criadores]);
  const ped = q.data ?? [];
  const grupos = useMemo(() => {
    const m = new Map<string, { username: string; pedidos: Set<string>; vendas: number; comissao: number; video: number; live: number; ultimo: string | null }>();
    for (const p of ped) {
      const u = p.username ?? "?";
      const g = m.get(u) ?? { username: u, pedidos: new Set<string>(), vendas: 0, comissao: 0, video: 0, live: 0, ultimo: null };
      g.pedidos.add(p.order_id); g.vendas += (p.preco ?? 0) * (p.quantidade ?? 1); g.comissao += p.comissao_paga ?? p.comissao_estimada ?? 0;
      if (p.tipo_conteudo === "LIVE") g.live++; else g.video++;
      if (!g.ultimo || (p.criado_em ?? "") > g.ultimo) g.ultimo = p.criado_em;
      m.set(u, g);
    }
    return [...m.values()].sort((a, b) => b.vendas - a.vendas);
  }, [ped]);
  if (q.isLoading) return <Carregando texto="Carregando vendas de afiliados…" />;
  if (q.error) return <Erro texto={(q.error as Error).message} />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="gz-secao">
        <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}><h2 className="gz-h2">Vendas por criador</h2><span className="gz-nota">{ped.length} vendas de afiliado guardadas (as mais recentes, até 500)</span></div>
        <Caixa style={{ overflowX: "auto" }}>
          <table className="gz-table" style={{ minWidth: 720 }}>
            <thead><tr><th>Criador</th><th className="r">Pedidos</th><th className="r">Vendas</th><th className="r">Comissão</th><th>Por onde vendeu</th><th>Última venda</th></tr></thead>
            <tbody>
              {grupos.map((g) => {
                const c = porUser.get(g.username);
                return (
                  <tr key={g.username}>
                    <td>{c ? <button type="button" className="gz-link" style={{ background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit" }} onClick={() => onAbrir(c.open_id)}>{c.nome || "@" + g.username}</button> : <span>{"@" + g.username}</span>}<span className="gz-nota" style={{ display: "block" }}>@{g.username}</span></td>
                    <td className="r">{g.pedidos.size}</td>
                    <td className="r">{reaisInt(g.vendas)}</td>
                    <td className="r">{reaisInt(g.comissao)}</td>
                    <td>{g.live && g.video ? `${g.video} vídeo · ${g.live} live` : g.live ? "live" : "vídeo"}</td>
                    <td>{data(g.ultimo)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!grupos.length && <p style={{ padding: 18, margin: 0, color: "var(--pm-t3)" }}>Nenhuma venda de afiliado guardada.</p>}
        </Caixa>
      </section>
      <section className="gz-secao">
        <h2 className="gz-h2">Vendas recentes</h2>
        <Caixa style={{ overflowX: "auto" }}>
          <table className="gz-table" style={{ minWidth: 820 }}>
            <thead><tr><th>Data</th><th>Criador</th><th>SKU</th><th className="r">Valor</th><th className="r">Comissão</th><th>Conteúdo</th><th>Repasse</th></tr></thead>
            <tbody>
              {ped.slice(0, 60).map((p) => (
                <tr key={p.order_id + p.sku_id}>
                  <td>{dataHora(p.criado_em)}</td><td>@{p.username}</td><td>{p.seller_sku ?? "—"}</td>
                  <td className="r">{reaisInt((p.preco ?? 0) * (p.quantidade ?? 1))}</td>
                  <td className="r">{reaisInt(p.comissao_paga ?? p.comissao_estimada)} <span className="gz-nota">({pct(p.comissao_pct)})</span></td>
                  <td>{p.tipo_conteudo === "LIVE" ? "live" : p.tipo_conteudo === "VIDEO" ? "vídeo" : (p.tipo_conteudo ?? "—").toLowerCase()}</td>
                  <td>{p.devolvido === "Yes" ? "devolvido" : p.liquidacao === "SETTLED" ? "pago" : "a pagar"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Caixa>
      </section>
    </div>
  );
}
