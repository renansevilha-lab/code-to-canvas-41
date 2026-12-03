// Conversa dentro da tarefa (03/dez/2026). Cada comentário avisa no Discord quem pediu e quem está com a tarefa
// (menos quem escreveu). Tabela fulfillment_tarefa_comentarios — só existe depois de docs/tarefas-reforma.sql.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import {
  type MembroEquipe, type Tarefa, avisarDiscordTarefas, corPessoa, iniciais, marcarConversaVista, solicitanteDe,
} from "@/lib/tarefas";

interface Comentario { id: number; tarefa_id: string; autor_id: string | null; autor: string; texto: string; user_id: string | null; criado_em: string }

const quando = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export function ConversaTarefa({ tarefa, equipe, euId, euNome, userId }: {
  tarefa: Tarefa; equipe: MembroEquipe[]; euId: string | null; euNome: string; userId: string | null;
}) {
  const qc = useQueryClient();
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const chave = ["fulfillment", "tarefa-conversa", tarefa.id];

  const q = useQuery({
    queryKey: chave,
    staleTime: 30_000,
    placeholderData: undefined,
    queryFn: async (): Promise<Comentario[]> => {
      const { data, error } = await supabaseExternal.from("fulfillment_tarefa_comentarios").select("*").eq("tarefa_id", tarefa.id).order("criado_em");
      if (error) throw error;
      return (data ?? []) as Comentario[];
    },
  });
  const lista = q.data ?? [];

  // abrir a tarefa conta como "vi a conversa"
  useEffect(() => { marcarConversaVista(tarefa.id); }, [tarefa.id, lista.length]);

  const pediu = solicitanteDe(tarefa, equipe);
  const dono = equipe.find((m) => m.id === tarefa.responsavel_id) ?? null;
  const avisados = [pediu, dono].filter((m): m is MembroEquipe => !!m && m.id !== euId)
    .filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i);

  async function enviar() {
    const t = texto.trim();
    if (!t || enviando) return;
    setEnviando(true);
    const { error } = await supabaseExternal.from("fulfillment_tarefa_comentarios").insert({ tarefa_id: tarefa.id, autor_id: euId, autor: euNome, texto: t.slice(0, 2000) });
    setEnviando(false);
    if (error) { toast.error("Não foi possível enviar o comentário", { description: error.message }); return; }
    setTexto("");
    marcarConversaVista(tarefa.id);
    void qc.invalidateQueries({ queryKey: chave });
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] });
    if (!tarefa.privada_de && avisados.length) {
      void avisarDiscordTarefas({
        titulo: `Comentário em: ${tarefa.titulo}`.slice(0, 240),
        descricao: `**${euNome}:** ${t.slice(0, 900)}\nPara: ${avisados.map((m) => m.nome).join(" e ")}`,
        marcar: avisados.map((m) => m.discord_user_id).filter((x): x is string => !!x),
      });
    }
  }

  async function apagar(c: Comentario) {
    const { error } = await supabaseExternal.from("fulfillment_tarefa_comentarios").delete().eq("id", c.id);
    if (error) { toast.error("Não foi possível apagar", { description: error.message }); return; }
    void qc.invalidateQueries({ queryKey: chave });
    void qc.invalidateQueries({ queryKey: ["fulfillment", "tarefas"] });
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">Conversa</span>
      {q.isLoading ? (
        <div className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
      ) : q.error ? (
        <div className="text-sm text-destructive">Não foi possível ler a conversa: {(q.error as Error).message}</div>
      ) : lista.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Ninguém escreveu ainda.{avisados.length ? ` O que você escrever aqui avisa ${avisados.map((m) => m.nome).join(" e ")}.` : ""}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {lista.map((c) => {
            const cor = corPessoa(c.autor_id, equipe);
            return (
              <div key={c.id} className="flex items-start gap-2.5">
                <span aria-hidden="true" className="inline-grid place-items-center rounded-full shrink-0 text-[10.5px] font-bold" style={{ width: 26, height: 26, background: cor.bg, color: cor.fg }}>{iniciais(c.autor)}</span>
                <div className="flex-1 min-w-0 rounded-lg border bg-card px-3 py-2">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground">{c.autor}</span>
                    <span>{quando(c.criado_em)}</span>
                    {c.user_id && c.user_id === userId && (
                      <button type="button" className="ml-auto hover:text-destructive" aria-label="Apagar comentário" onClick={() => void apagar(c)}><Trash2 className="h-3.5 w-3.5" /></button>
                    )}
                  </div>
                  <p className="text-sm whitespace-pre-wrap break-words mt-0.5">{c.texto}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex gap-2">
        <Input value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={2000} placeholder="Ex.: comprei hoje, chega sexta" className="h-10 bg-card" aria-label="Escrever comentário"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void enviar(); } }} />
        <Button type="button" variant="outline" className="h-10 gap-1.5" disabled={enviando || !texto.trim()} onClick={() => void enviar()}>
          {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Enviar
        </Button>
      </div>
    </div>
  );
}
