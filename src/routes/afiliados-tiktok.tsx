import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw, UserPlus } from "lucide-react";
import { toast } from "sonner";

import {
  chamar, dataHora, reaisInt, useConversas, useCriadores, usePainel, remetenteLoja, esperaLoja, type Criador, type Filtro,
} from "@/components/afiliados/dados";
import { TabelaCriadores, PerfilCriador } from "@/components/afiliados/Criadores";
import { ConversasAba } from "@/components/afiliados/Conversas";
import { ConvitesAmostras, ResultadosAba } from "@/components/afiliados/ConvitesAmostras";
import { ConviteWizard } from "@/components/afiliados/ConviteWizard";
import { MensagemDialog, type AlvoMensagem } from "@/components/afiliados/MensagemDialog";
import { Carregando, Erro, Status } from "@/components/afiliados/ui";

// ============================================================================
// Afiliados do TikTok Shop (loja ACZ) — reforma de 02/dez/2026 (opção B do dono, desenho aprovado em
// claude.ai/artifact/Dor9uA2cvW1GQyHGbynpR1). Criadores com situação e marcação "aprovado" (X), seleção de
// vários, convite em 3 passos só com os produtos Bumi comissionados, conversas, amostras e resultados.
// Toda escrita no TikTok passa por prévia e confirmação (edge fn tiktok-afiliados).
// ============================================================================

type Aba = "criadores" | "conversas" | "convites" | "resultados";

export const Route = createFileRoute("/afiliados-tiktok")({
  validateSearch: (s: Record<string, unknown>): { aba?: Exclude<Aba, "criadores">; f?: Filtro } => ({
    aba: s.aba === "conversas" || s.aba === "convites" || s.aba === "resultados" ? s.aba : undefined,
    f: s.f === "aprovados" || s.f === "novos" || s.f === "sem_resposta" || s.f === "conosco" ? s.f : undefined,
  }),
  component: AfiliadosTikTok,
});

function AfiliadosTikTok() {
  const sp = Route.useSearch();
  const aba: Aba = sp.aba ?? "criadores";
  const nav = useNavigate({ from: Route.fullPath });
  const ir = (a: Aba, f?: Filtro) => nav({ search: (s) => ({ ...s, aba: a === "criadores" ? undefined : a, f: f ?? (a === "criadores" ? s.f : undefined) }), resetScroll: false });
  const qc = useQueryClient();
  const criadoresQ = useCriadores();
  const painelQ = usePainel();
  const convQ = useConversas([""]);
  const [msgPara, setMsgPara] = useState<AlvoMensagem[] | null>(null);
  const [convidar, setConvidar] = useState<Criador[] | null>(null);
  const [aberto, setAberto] = useState<string | null>(null);
  const [sincronizando, setSincronizando] = useState(false);

  const criadores = criadoresQ.data ?? [];
  const p = painelQ.data;
  const loja = useMemo(() => remetenteLoja(convQ.data?.conversas ?? []), [convQ.data]);
  const esperando = (convQ.data?.conversas ?? []).filter((c) => esperaLoja(c, loja));
  const reconvidar = criadores.filter((c) => c.situacao === "amostra_sem_resposta");
  const perfil = aberto ? criadores.find((c) => c.open_id === aberto) ?? null : null;

  async function sincronizar() {
    setSincronizando(true);
    try {
      const j = await chamar("sync", {});
      toast.success(`Atualizado do TikTok: ${j.amostras?.lidos ?? 0} pedidos de amostra, ${j.pedidos?.linhas ?? 0} vendas de afiliado.`);
      qc.invalidateQueries({ queryKey: ["tiktok-afiliados"] });
    } catch (e) { toast.error(`Não atualizou: ${(e as Error).message}`); } finally { setSincronizando(false); }
  }

  const ABAS: { k: Aba; nome: string; n?: number | string }[] = [
    { k: "criadores", nome: "Criadores", n: criadores.length || undefined },
    { k: "conversas", nome: "Conversas", n: convQ.isLoading ? undefined : esperando.length || undefined },
    { k: "convites", nome: "Convites e amostras", n: p?.amostras_aprovar || undefined },
    { k: "resultados", nome: "Resultados" },
  ];

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14, color: "var(--pm-t)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 12 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div className="gz-crumbs">Canais › TikTok Shop › <b>Afiliados</b></div>
          <h1 className="gz-title">Afiliados do TikTok</h1>
          <div className="gz-nota">Loja ACZ Pet · dados do TikTok atualizados {p?.sincronizado_em ? `em ${dataHora(p.sincronizado_em)}` : "a cada 30 min"} · todo envio mostra a prévia antes</div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="gz-btn gz-btn--outline" onClick={sincronizar} disabled={sincronizando}>
            {sincronizando ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}Atualizar do TikTok
          </button>
          <button type="button" className="gz-btn gz-btn--primary" onClick={() => { ir("criadores", "aprovados"); toast.info("Marque os criadores aprovados e clique em Convidar com comissão."); }}>
            <UserPlus className="h-4 w-4" />Novo convite
          </button>
        </div>
      </div>

      <div className="gz-kpis">
        <Kpi rotulo="Vendas por afiliados · 30 dias" valor={p ? reaisInt(p.vendas_30d) : "…"} nota={p ? `${p.pedidos_30d} pedidos · comissão ${reaisInt(p.comissao_30d)}` : ""} />
        <Kpi rotulo="Criadores vendendo · 30 dias" valor={p ? String(p.criadores_vendendo_30d) : "…"} nota={`${criadores.filter((c) => c.aprovado).length} aprovados por você`} />
        <Kpi rotulo="Convites ativos" valor={p ? String(p.convites_ativos) : "…"} nota="colaborações direcionadas" />
        <Kpi rotulo="Amostras para aprovar" valor={p ? String(p.amostras_aprovar) : "…"} nota={p ? `${p.amostras_sem_resposta} venceram sem resposta no histórico` : ""} alerta={!!p?.amostras_aprovar} />
        <Kpi rotulo="Conversas esperando a loja" valor={convQ.isLoading ? "…" : convQ.error ? "—" : String(esperando.length)} nota={convQ.error ? "não li as conversas" : "nas 20 mais recentes"} />
      </div>

      {(!!p?.amostras_aprovar || esperando.length > 0 || reconvidar.length > 0 || !!p?.nao_enviamos) && (
        <section className="gz-secao">
          <h2 className="gz-h2">Pede ação</h2>
          <div style={{ border: "1px solid var(--pm-b)", borderRadius: 12, background: "var(--pm-s)" }}>
            {!!p?.amostras_aprovar && (
              <LinhaAcao cor="var(--pm-r)" tag={p.amostras_vencem_24h ? "vence em 24 h" : "amostras"} texto={`${p.amostras_aprovar} pedido(s) de amostra esperando aprovação. Sem resposta, o TikTok cancela sozinho.`} botao="Ver amostras" onClick={() => ir("convites")} />
            )}
            {esperando.length > 0 && (
              <LinhaAcao cor="var(--pm-am)" tag="conversas" texto={`${esperando.length} criador(es) escreveram e esperam a loja.`} botao="Responder" onClick={() => ir("conversas")} />
            )}
            {reconvidar.length > 0 && (
              <LinhaAcao cor="var(--pm-a)" tag="oportunidade" texto={`${reconvidar.length} criadores pediram amostra no passado e ficaram sem resposta: dá para reconvidar.`} botao="Ver e reconvidar" onClick={() => ir("criadores", "sem_resposta")} />
            )}
            {!!p?.nao_enviamos && (
              <LinhaAcao cor="var(--pm-st5)" tag="histórico" texto={`${p.nao_enviamos} amostra(s) aprovada(s) foram canceladas porque a loja não enviou.`} />
            )}
          </div>
        </section>
      )}

      <div className="gz-tabs" role="tablist">
        {ABAS.map((a) => (
          <button key={a.k} type="button" role="tab" className="gz-tab" data-on={aba === a.k} aria-selected={aba === a.k} onClick={() => ir(a.k)}>
            <small>{a.nome}{a.n != null && <span style={{ marginLeft: 6, color: "var(--pm-t3)" }}>{a.n}</span>}</small>
          </button>
        ))}
      </div>

      {aba === "criadores" && (
        criadoresQ.isLoading ? <Carregando texto="Carregando criadores…" />
          : criadoresQ.error ? <Erro texto={`Não consegui ler os criadores: ${(criadoresQ.error as Error).message}`} />
          : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-start" }}>
              <div style={{ flex: "999 1 640px", minWidth: 0 }}>
                <TabelaCriadores criadores={criadores} filtro={sp.f ?? "todos"} setFiltro={(f) => ir("criadores", f)} aberto={aberto} onAbrir={setAberto}
                  onMensagem={(cs) => setMsgPara(cs.map((c) => ({ open_id: c.open_id, username: c.username, nome: c.nome })))} onConvidar={setConvidar} />
              </div>
              {perfil && (
                <div style={{ flex: "1 1 320px", maxWidth: 380, position: "sticky", top: "calc(var(--topo, 69px) + 12px)" }}>
                  <PerfilCriador c={perfil} onFechar={() => setAberto(null)} onConvidar={() => setConvidar([perfil])}
                    onMensagem={() => setMsgPara([{ open_id: perfil.open_id, username: perfil.username, nome: perfil.nome }])} />
                </div>
              )}
            </div>
          )
      )}
      {aba === "conversas" && <ConversasAba criadores={criadores} onConvidar={setConvidar} />}
      {aba === "convites" && <ConvitesAmostras criadores={criadores} />}
      {aba === "resultados" && <ResultadosAba criadores={criadores} onAbrir={(id) => { setAberto(id); ir("criadores"); }} />}

      {msgPara && <MensagemDialog alvos={msgPara} onFechar={() => setMsgPara(null)} />}
      {convidar && <ConviteWizard criadores={convidar} onFechar={() => setConvidar(null)} />}
    </div>
  );
}

function Kpi({ rotulo, valor, nota, alerta }: { rotulo: string; valor: string; nota?: string; alerta?: boolean }) {
  return (
    <div className="gz-kpi">
      <span className="gz-nota">{rotulo}</span>
      <b style={{ fontSize: 22, lineHeight: "30px", fontWeight: 600, color: alerta ? "var(--pm-r)" : undefined }}>{valor}</b>
      {nota && <span className="gz-nota">{nota}</span>}
    </div>
  );
}

function LinhaAcao({ cor, tag, texto, botao, onClick }: { cor: string; tag: string; texto: string; botao?: string; onClick?: () => void }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, padding: "10px 16px", borderBottom: "1px solid var(--pm-b)" }}>
      <Status cor={cor}>{tag}</Status>
      <span style={{ flex: "1 1 280px" }}>{texto}</span>
      {botao && <button type="button" className="gz-btn gz-btn--outline" onClick={onClick}>{botao}</button>}
    </div>
  );
}

