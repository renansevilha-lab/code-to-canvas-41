import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { aplicarNome, chamar, MODELOS_MENSAGEM } from "./dados";

export interface AlvoMensagem { open_id?: string; conversa?: string; username?: string | null; nome?: string | null }

// Mensagem para um ou vários criadores. "{nome}" vira o primeiro nome de cada um. Confere antes, envia um por vez
// (cada envio é uma chamada à edge fn, que grava o texto em tiktok_afiliados_envios) e mostra o resultado de cada um.
export function MensagemDialog({ alvos, onFechar }: { alvos: AlvoMensagem[]; onFechar: () => void }) {
  const qc = useQueryClient();
  const [texto, setTexto] = useState(MODELOS_MENSAGEM[0].texto);
  const [conferido, setConferido] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const parar = useRef(false);
  const [res, setRes] = useState<Record<number, { ok: boolean; msg: string }>>({});
  const um = alvos.length === 1 ? alvos[0] : null;
  const rotulo = (a: AlvoMensagem) => (a.username ? "@" + a.username : a.nome || "criador");
  const exemplo = aplicarNome(texto, alvos[0] ?? {});

  async function enviar() {
    setEnviando(true); parar.current = false;
    let ok = 0;
    for (let i = 0; i < alvos.length; i++) {
      if (res[i]?.ok) { ok++; continue; }
      if (parar.current) break;
      const a = alvos[i];
      try {
        const j = await chamar("mensagem", { creator_open_id: a.open_id, conversation_id: a.conversa, username: a.username, texto: aplicarNome(texto, a), confirmar: true });
        if (!j.enviado) throw new Error(j.message ?? "o TikTok recusou");
        ok++; setRes((r) => ({ ...r, [i]: { ok: true, msg: "enviada" } }));
      } catch (e) {
        setRes((r) => ({ ...r, [i]: { ok: false, msg: (e as Error).message } }));
      }
    }
    setEnviando(false);
    qc.invalidateQueries({ queryKey: ["tiktok-afiliados"] });
    if (ok === alvos.length) { toast.success(alvos.length === 1 ? `Mensagem enviada para ${rotulo(alvos[0])}.` : `${ok} mensagens enviadas.`); onFechar(); }
    else toast.error(`${ok} de ${alvos.length} enviadas. Veja o motivo de cada uma.`);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !enviando && onFechar()}>
      <DialogContent className="max-w-xl pm-ui gz-ui" style={{ maxHeight: "90vh", overflowY: "auto" }}>
        <DialogHeader>
          <DialogTitle>Mensagem para {um ? (um.nome || rotulo(um)) : `${alvos.length} criadores`}</DialogTitle>
          <DialogDescription>
            {um?.conversa ? "Responde na conversa que já existe." : "Abre uma conversa com cada criador no TikTok."} A loja pode mandar até 5 mensagens antes de o criador responder.
          </DialogDescription>
        </DialogHeader>
        {!conferido ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {MODELOS_MENSAGEM.map((m) => <button key={m.id} type="button" className="gz-chip" style={{ height: 28 }} onClick={() => setTexto(m.texto)}>{m.nome}</button>)}
            </div>
            <textarea rows={9} value={texto} maxLength={2000} onChange={(e) => setTexto(e.target.value)} aria-label="Texto da mensagem"
              style={{ border: "1px solid var(--pm-bc)", borderRadius: 8, padding: "10px 12px", font: "inherit", background: "var(--pm-s)", color: "var(--pm-t)", resize: "vertical" }} />
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }} className="gz-nota">
              <button type="button" className="gz-link" style={{ background: "none", border: 0, cursor: "pointer", padding: 0 }} onClick={() => setTexto((t) => t + "{nome}")}>+ nome do criador</button>
              <span>{texto.length}/2000 · "{"{nome}"}" vira o primeiro nome de cada um</span>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="gz-btn gz-btn--outline" onClick={onFechar}>Cancelar</button>
              <button type="button" className="gz-btn gz-btn--primary" disabled={!texto.trim()} onClick={() => setConferido(true)}>Conferir</button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ border: "1px solid var(--pm-am)", background: "var(--pm-ams)", borderRadius: 10, padding: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, marginBottom: 6 }}><AlertTriangle className="h-4 w-4" />Vai ser enviado no TikTok, sem volta:</div>
              <div className="gz-nota">Exemplo para {rotulo(alvos[0])}:</div>
              <div style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{exemplo}</div>
            </div>
            <div style={{ maxHeight: 180, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
              {alvos.map((a, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13.5 }}>
                  <span>{rotulo(a)}</span>
                  <span style={{ color: res[i] ? (res[i].ok ? "var(--pm-g)" : "var(--pm-r)") : "var(--pm-t3)" }}>{res[i]?.msg ?? (enviando ? "na fila" : "")}</span>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              {enviando
                ? <button type="button" className="gz-btn gz-btn--outline" onClick={() => { parar.current = true; }}>Parar depois desta</button>
                : <button type="button" className="gz-btn gz-btn--outline" onClick={() => setConferido(false)}>Voltar e editar</button>}
              <button type="button" className="gz-btn gz-btn--primary" onClick={enviar} disabled={enviando}>
                {enviando && <Loader2 className="h-4 w-4 animate-spin" />}{Object.keys(res).length ? "Tentar as que faltam" : alvos.length === 1 ? "Enviar no TikTok" : `Enviar as ${alvos.length}`}
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
