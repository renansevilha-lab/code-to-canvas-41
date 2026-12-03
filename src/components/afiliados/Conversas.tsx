import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Send, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import {
  aplicarNome, chamar, compacto, dataHora, esperaLoja, haQuanto, MODELOS_MENSAGEM, remetenteLoja, reaisInt, useConversas,
  type Conversa, type Criador,
} from "./dados";
import { AmostraDialog, useAmostras } from "./ConvitesAmostras";
import { Avatar, Caixa, Carregando, Erro, TagSituacao } from "./ui";

interface Envio { id: number; conversation_id: string; texto: string; enviado_por: string | null; enviado_em: string; ok: boolean }

// Caixa de conversas com criadores (ao vivo pela edge fn; o TikTok não devolve o texto das mensagens da loja, então
// as enviadas pelo app vêm de tiktok_afiliados_envios e entram no lugar da mensagem vazia de horário mais próximo).
export function ConversasAba({ criadores, onConvidar }: { criadores: Criador[]; onConvidar: (cs: Criador[]) => void }) {
  const qc = useQueryClient();
  const [paginas, setPaginas] = useState<string[]>([""]);
  const q = useConversas(paginas);
  const [so, setSo] = useState(true);
  const [aberta, setAberta] = useState<string | null>(null);
  const conversas = q.data?.conversas ?? [];
  const loja = useMemo(() => remetenteLoja(conversas), [conversas]);
  const lista = so ? conversas.filter((c) => esperaLoja(c, loja)) : conversas;
  const atual = conversas.find((c) => c.id === aberta) ?? lista[0] ?? null;
  const ids = conversas.map((c) => c.id);
  const enviosQ = useQuery({
    queryKey: ["tiktok-afiliados", "envios-conversas", ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("tiktok_afiliados_envios" as any).select("id, conversation_id, texto, enviado_por, enviado_em, ok")
        .eq("tipo", "mensagem").in("conversation_id", ids).order("enviado_em");
      if (error) throw error;
      return (data ?? []) as unknown as Envio[];
    },
  });
  const porId = useMemo(() => new Map(criadores.map((c) => [c.open_id, c])), [criadores]);
  const porUser = useMemo(() => new Map(criadores.map((c) => [c.username, c])), [criadores]);
  const criadorDe = (cv: Conversa) => (cv.criador?.open_id && porId.get(cv.criador.open_id)) || (cv.criador?.username && porUser.get(cv.criador.username)) || null;

  if (q.isLoading) return <Carregando texto="Lendo as conversas no TikTok…" />;
  if (q.error) return <Erro texto={`Não consegui ler as conversas: ${(q.error as Error).message}`} />;

  return (
    <Caixa style={{ display: "flex", flexWrap: "wrap", overflow: "hidden", minHeight: 560 }}>
      <div style={{ flex: "1 1 280px", maxWidth: 340, borderRight: "1px solid var(--pm-b)", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "10px 12px", display: "flex", gap: 6, flexWrap: "wrap", borderBottom: "1px solid var(--pm-b)" }}>
          <button type="button" className="gz-chip" style={{ height: 28 }} data-on={so} onClick={() => setSo(true)}>Esperam a loja {conversas.filter((c) => esperaLoja(c, loja)).length}</button>
          <button type="button" className="gz-chip" style={{ height: 28 }} data-on={!so} onClick={() => setSo(false)}>Todas {conversas.length}</button>
        </div>
        <div style={{ overflowY: "auto", maxHeight: 640 }}>
          {lista.map((cv) => {
            const ult = [...cv.mensagens].reverse().find((m) => m.tipo !== "NOTIFICATION");
            const cr = criadorDe(cv);
            const nome = cr?.nome || cv.criador?.nome || cv.criador?.username || "Criador não identificado";
            return (
              <button key={cv.id} type="button" onClick={() => setAberta(cv.id)}
                style={{ display: "flex", gap: 10, width: "100%", padding: "12px 14px", border: 0, borderBottom: "1px solid var(--pm-b)", textAlign: "left", cursor: "pointer", font: "inherit", color: "var(--pm-t)",
                  background: atual?.id === cv.id ? "var(--pm-as)" : "transparent" }}>
                <Avatar texto={nome} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><b style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{nome}</b><span className="gz-nota" style={{ whiteSpace: "nowrap" }}>{ult ? haQuanto(ult.quando) : ""}</span></span>
                  <span className="gz-nota" style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ult ? resumo(ult.tipo, ult.texto, ult.remetente === loja) : ""}</span>
                </span>
              </button>
            );
          })}
          {!lista.length && <p style={{ padding: 20, color: "var(--pm-t3)" }}>Nenhuma conversa esperando a loja nesta página.</p>}
          {q.data?.proxima && (
            <div style={{ padding: 12 }}>
              <button type="button" className="gz-btn gz-btn--outline" disabled={q.isFetching} onClick={() => setPaginas((p) => [...p, q.data!.proxima])}>{q.isFetching && <Loader2 className="h-4 w-4 animate-spin" />}Conversas mais antigas</button>
            </div>
          )}
        </div>
      </div>
      {atual ? (
        <Fio key={atual.id} cv={atual} loja={loja} criador={criadorDe(atual)} envios={(enviosQ.data ?? []).filter((e) => e.conversation_id === atual.id)}
          onEnviado={() => { qc.invalidateQueries({ queryKey: ["tiktok-afiliados", "conversas"] }); qc.invalidateQueries({ queryKey: ["tiktok-afiliados", "envios-conversas"] }); }}
          onConvidar={onConvidar} />
      ) : <div style={{ flex: "999 1 400px", padding: 24, color: "var(--pm-t3)" }}>Escolha uma conversa.</div>}
    </Caixa>
  );
}

const resumo = (tipo: string, texto: string, daLoja: boolean) =>
  tipo === "TEXT" ? (texto || (daLoja ? "(mensagem da loja)" : "(sem texto)")) : tipo === "FREE_SAMPLE_CARD" ? "pediu amostra grátis" : tipo === "PRODUCT_CARD" ? "mandou um produto" : tipo === "IMAGE" ? "mandou uma imagem" : tipo.toLowerCase();

function Fio({ cv, loja, criador, envios, onEnviado, onConvidar }: {
  cv: Conversa; loja: string; criador: Criador | null; envios: Envio[]; onEnviado: () => void; onConvidar: (cs: Criador[]) => void;
}) {
  const [texto, setTexto] = useState("");
  const [conferir, setConferir] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [amostraId, setAmostraId] = useState<string | null>(null);
  const amostras = useAmostras();
  const msgs = cv.mensagens.filter((m) => m.tipo !== "NOTIFICATION");
  const nome = criador?.nome || cv.criador?.nome || cv.criador?.username || "Criador não identificado";
  const usados = (() => { let n = 0; for (let i = msgs.length - 1; i >= 0 && msgs[i].remetente === loja; i--) n++; return n; })();
  const alvo = { nome: criador?.nome ?? cv.criador?.nome, username: criador?.username ?? cv.criador?.username };
  // texto das mensagens da loja enviadas pelo app: casa pelo horário mais próximo (até 10 min)
  const textoDoApp = (q: number) => envios.find((e) => Math.abs(Date.parse(e.enviado_em) / 1000 - q) < 600);

  async function enviar() {
    setEnviando(true);
    try {
      const j = await chamar("mensagem", { conversation_id: cv.id, creator_open_id: criador?.open_id ?? cv.criador?.open_id, username: alvo.username, texto: texto.trim(), confirmar: true });
      if (!j.enviado) throw new Error(j.message ?? "o TikTok recusou");
      toast.success("Mensagem enviada.");
      setTexto(""); setConferir(false); onEnviado();
    } catch (e) { toast.error(`Não enviou: ${(e as Error).message}`); } finally { setEnviando(false); }
  }

  return (
    <>
      <div style={{ flex: "999 1 420px", minWidth: 0, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--pm-b)" }}>
          <Avatar texto={nome} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <b style={{ fontWeight: 600 }}>{nome}</b>
            {alvo.username && <a className="gz-link" style={{ marginLeft: 8, fontSize: 13 }} href={`https://www.tiktok.com/@${encodeURIComponent(alvo.username)}`} target="_blank" rel="noopener">@{alvo.username}</a>}
          </div>
          {esperaLoja(cv, loja) && <span className="gz-status"><i style={{ background: "var(--pm-am)" }} />esperando a loja</span>}
        </div>
        <div style={{ flex: 1, padding: 16, display: "flex", flexDirection: "column", gap: 10, background: "var(--pm-bg)", overflowY: "auto", maxHeight: 460 }}>
          {msgs.map((m) => {
            const daLoja = m.remetente === loja;
            const app = daLoja && !m.texto ? textoDoApp(m.quando) : undefined;
            const am = m.tipo === "FREE_SAMPLE_CARD" && m.apply_id ? amostras.data?.find((a) => a.id === m.apply_id) : undefined;
            return (
              <div key={m.id} style={{ alignSelf: daLoja ? "flex-end" : "flex-start", maxWidth: "78%", padding: "9px 12px", borderRadius: 12, whiteSpace: "pre-wrap",
                background: daLoja ? "var(--pm-as)" : "var(--pm-s)", border: daLoja ? "0" : "1px solid var(--pm-b)" }}>
                {m.tipo === "TEXT"
                  ? (m.texto || app?.texto || <i className="gz-nota">mensagem da loja (enviada fora do app; o TikTok não devolve o texto)</i>)
                  : <i className="gz-nota">{resumo(m.tipo, m.texto, daLoja)}{am?.produto ? ` · ${am.produto}` : ""}</i>}
                {am && am.order_id === "0" && !am.status?.endsWith("CANCELLED") && am.status !== "COMPLETED" && (
                  <div style={{ marginTop: 8 }}><button type="button" className="gz-btn gz-btn--outline" style={{ height: 28 }} onClick={() => setAmostraId(am.id)}>Aprovar ou recusar a amostra</button></div>
                )}
                <div className="gz-nota" style={{ marginTop: 4 }}>{daLoja ? `loja${app?.enviado_por ? ` · pelo app, ${app.enviado_por}` : ""}` : "criador"} · {dataHora(m.quando)}</div>
              </div>
            );
          })}
          {!msgs.length && <span className="gz-nota">Sem mensagens.</span>}
        </div>
        <div style={{ borderTop: "1px solid var(--pm-b)", padding: "12px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
          {!conferir ? (
            <>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span className="gz-nota">Respostas prontas:</span>
                {MODELOS_MENSAGEM.slice(1).map((m) => <button key={m.id} type="button" className="gz-chip" style={{ height: 28 }} onClick={() => setTexto(aplicarNome(m.texto, alvo))}>{m.nome}</button>)}
              </div>
              <textarea rows={3} value={texto} maxLength={2000} onChange={(e) => setTexto(e.target.value)} placeholder="Escreva a resposta…" aria-label="Resposta"
                style={{ border: "1px solid var(--pm-bc)", borderRadius: 8, padding: "10px 12px", font: "inherit", background: "var(--pm-s)", color: "var(--pm-t)", resize: "vertical" }} />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="gz-nota" style={{ color: usados >= 4 ? "var(--pm-r)" : undefined }}>A loja manda até 5 mensagens antes de o criador responder · aqui: {usados} de 5</span>
                <button type="button" className="gz-btn gz-btn--primary" disabled={!texto.trim() || usados >= 5} onClick={() => setConferir(true)}>Conferir</button>
              </div>
            </>
          ) : (
            <>
              <div style={{ border: "1px solid var(--pm-am)", background: "var(--pm-ams)", borderRadius: 10, padding: 10 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 600 }}><AlertTriangle className="h-4 w-4" />Vai ser enviado no TikTok, sem volta:</div>
                <div style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{texto}</div>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="gz-btn gz-btn--outline" onClick={() => setConferir(false)}>Voltar e editar</button>
                <button type="button" className="gz-btn gz-btn--primary" disabled={enviando} onClick={enviar}>{enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Enviar no TikTok</button>
              </div>
            </>
          )}
        </div>
      </div>
      <aside style={{ flex: "1 1 240px", maxWidth: 290, borderLeft: "1px solid var(--pm-b)", padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
        <b style={{ fontWeight: 600 }}>Sobre o criador</b>
        {criador ? (
          <>
            <TagSituacao s={criador.situacao} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
              <div style={{ background: "var(--pm-s2)", borderRadius: 10, padding: 8 }}><div className="gz-nota">Vendas em Pets</div><b style={{ fontWeight: 600 }}>{reaisInt(criador.vendas_pets_brl ?? criador.vendas_brl)}</b></div>
              <div style={{ background: "var(--pm-s2)", borderRadius: 10, padding: 8 }}><div className="gz-nota">Seguidores</div><b style={{ fontWeight: 600 }}>{compacto(criador.seguidores)}</b></div>
            </div>
            <div><div className="gz-nota">Vendeu para nós</div>{criador.pedidos ? `${criador.pedidos} venda(s) · ${reaisInt(criador.vendas_conosco)}` : "nada ainda"}</div>
            <button type="button" className="gz-btn gz-btn--outline" onClick={() => onConvidar([criador])}><UserPlus className="h-4 w-4" />Convidar com comissão</button>
          </>
        ) : <span className="gz-nota">Criador fora do ranking e sem pedido de amostra: o TikTok não diz quem é. Abrindo a conversa pelo app, ele passa a ser identificado.</span>}
      </aside>
      {amostraId && <AmostraDialog id={amostraId} onFechar={() => setAmostraId(null)} />}
    </>
  );
}
