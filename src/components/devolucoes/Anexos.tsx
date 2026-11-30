// Anexos da conferência de devolução (30/nov/2026, pedido do dono): botão de anexar (foto, vídeo ou
// PDF), miniaturas do que ainda não foi salvo, galeria do que já foi e a janela "Anexos" da lista.
// A galeria aparece também no painel do caso (Pede resposta). Regras em src/lib/devolucaoAnexos.ts.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Film, Image as ImageIcon, Loader2, Paperclip, Trash2, X } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { usePerfil } from "@/hooks/usePerfil";
import { cn } from "@/lib/utils";
import {
  ACEITA_ANEXOS, apagarAnexo, descartarPendentes, lerAnexos, prepararAnexos, registrarAnexos, subirArquivos, temPrevia,
  type AnexoPendente, type AnexoSalvo, type ItemDoAnexo,
} from "@/lib/devolucaoAnexos";

function IconeTipo({ tipo }: { tipo: string }) {
  const Icone = tipo.startsWith("video/") ? Film : tipo === "application/pdf" ? FileText : ImageIcon;
  return <Icone className="h-6 w-6 text-muted-foreground" />;
}

/** Sem `capture`: no celular o sistema oferece câmera OU galeria. */
export function BotaoAnexar({ onArquivos, rotulo = "Anexar", disabled, cor, className }: {
  onArquivos: (a: File[]) => void; rotulo?: string; disabled?: boolean; cor?: string | null; className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept={ACEITA_ANEXOS} multiple hidden
        onChange={(e) => { const a = Array.from(e.target.files ?? []); e.target.value = ""; if (a.length) onArquivos(a); }} />
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => ref.current?.click()}
        title="Foto, vídeo ou PDF (até 50 MB cada)" className={cn("h-8 gap-1.5 text-xs", className)}
        style={cor ? { borderColor: cor, color: cor } : undefined}>
        <Paperclip className="h-3.5 w-3.5" /> {rotulo}
      </Button>
    </>
  );
}

export function MiniaturasPendentes({ pendentes, onTirar, disabled }: {
  pendentes: AnexoPendente[]; onTirar: (p: AnexoPendente) => void; disabled?: boolean;
}) {
  if (!pendentes.length) return null;
  return (
    <div className="flex w-full flex-wrap gap-2">
      {pendentes.map((p) => (
        <div key={p.chave} className="relative h-16 w-16 shrink-0" title={p.arquivo.name}>
          <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-[10px] border bg-muted">
            {p.previa ? <img src={p.previa} alt={p.arquivo.name} className="h-full w-full object-cover" /> : <IconeTipo tipo={p.tipo} />}
          </div>
          <button type="button" disabled={disabled} onClick={() => onTirar(p)} aria-label={`Tirar ${p.arquivo.name}`}
            className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full border bg-background shadow-sm disabled:opacity-40">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Anexos já salvos. Sem anexo não desenha nada, a não ser que receba `vazio`. */
export function GaleriaAnexos({ devolucaoId, titulo, vazio, somenteLeitura }: {
  devolucaoId: string; titulo?: string; vazio?: string; somenteLeitura?: boolean;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { perfil } = usePerfil();
  const [apagando, setApagando] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ["devolucao-anexos", devolucaoId],
    queryFn: () => lerAnexos(devolucaoId),
    // o link assinado vale 1 hora
    staleTime: 30 * 60_000,
    refetchInterval: 45 * 60_000,
  });

  async function apagar(a: AnexoSalvo) {
    if (!window.confirm(`Apagar o anexo "${a.nome_arquivo}"? Não dá para desfazer.`)) return;
    setApagando(a.id);
    try {
      await apagarAnexo(a);
      void qc.invalidateQueries({ queryKey: ["devolucao-anexos"] });
    } catch (e) {
      toast.error("Não consegui apagar o anexo", { description: (e as Error).message });
    } finally {
      setApagando(null);
    }
  }

  if (q.isError) return <span className="text-[12px]" style={{ color: "#C9432F" }}>Não consegui ler os anexos: {(q.error as Error).message}</span>;
  if (q.isLoading) return vazio ? <span className="text-[12px] text-muted-foreground">Lendo anexos…</span> : null;
  const lista = q.data ?? [];
  if (!lista.length) return vazio ? <span className="text-[12.5px] text-muted-foreground">{vazio}</span> : null;

  return (
    <div className="flex w-full flex-col gap-2">
      {titulo && <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{titulo}</span>}
      <div className="flex flex-wrap gap-3">
        {lista.map((a) => {
          const podeApagar = !somenteLeitura && (a.enviado_por === user?.id || !!perfil?.modulos.includes("todos"));
          const de = a.sku ?? a.item_nome ?? "Geral";
          const conteudo = a.url && temPrevia(a.tipo)
            ? <img src={a.url} alt={a.nome_arquivo} loading="lazy" className="h-full w-full object-cover" />
            : <IconeTipo tipo={a.tipo} />;
          const quadro = "flex h-20 w-20 items-center justify-center overflow-hidden rounded-[10px] border bg-muted";
          return (
            <div key={a.id} className="flex w-20 flex-col gap-0.5"
              title={`${a.nome_arquivo}\n${a.item_nome ?? "Anexo geral"}\n${a.enviado_email ?? ""} · ${format(parseISO(a.criado_em), "dd/MM HH:mm")}`}>
              {a.url
                ? <a href={a.url} target="_blank" rel="noreferrer" className={quadro} aria-label={`Abrir ${a.nome_arquivo}`}>{conteudo}</a>
                : <div className={quadro}>{conteudo}</div>}
              <span className="truncate text-[10.5px] font-semibold">{de}</span>
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">{(a.enviado_email ?? "").split("@")[0]}</span>
                {podeApagar && (
                  <button type="button" disabled={apagando != null} onClick={() => void apagar(a)} title="Apagar anexo"
                    aria-label={`Apagar ${a.nome_arquivo}`} className="p-0.5 text-muted-foreground hover:text-foreground">
                    {apagando === a.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Janela da lista: ver e anexar numa devolução já registrada (inclusive conferida). */
export function JanelaAnexos({ devolucao, onFechar }: {
  devolucao: { id: string; order_sn: string | null; itens: ItemDoAnexo[] } | null; onFechar: () => void;
}) {
  const qc = useQueryClient();
  const [escolha, setEscolha] = useState("geral");
  const [pendentes, setPendentes] = useState<AnexoPendente[]>([]);
  const [enviando, setEnviando] = useState(false);
  // O registro pode ter sido gravado e só a resposta se perdido: aí o arquivo não pode ser apagado.
  const talvezRegistrado = useRef(false);
  const id = devolucao?.id ?? null;
  useEffect(() => { setEscolha("geral"); setPendentes([]); talvezRegistrado.current = false; }, [id]);

  function fechar() {
    if (enviando) return;
    descartarPendentes(pendentes, !talvezRegistrado.current);
    setPendentes([]);
    onFechar();
  }

  function adicionar(arquivos: File[]) {
    const indice = escolha === "geral" ? null : Number(escolha);
    const { ok, recusados } = prepararAnexos(arquivos, indice, indice == null ? null : devolucao?.itens[indice] ?? null);
    if (recusados.length) toast.error("Arquivo não anexado", { description: recusados.join(" · ") });
    setPendentes((v) => [...v, ...ok]);
  }

  function tirar(p: AnexoPendente) {
    descartarPendentes([p], !talvezRegistrado.current);
    setPendentes((v) => v.filter((x) => x.chave !== p.chave));
  }

  async function enviar() {
    if (!devolucao || !pendentes.length) return;
    setEnviando(true);
    try {
      await subirArquivos(devolucao.id, pendentes);
      talvezRegistrado.current = true;
      await registrarAnexos(devolucao.id, pendentes);
      talvezRegistrado.current = false;
      toast.success(pendentes.length === 1 ? "Anexo salvo" : `${pendentes.length} anexos salvos`);
      descartarPendentes(pendentes, false);
      setPendentes([]);
      void qc.invalidateQueries({ queryKey: ["devolucao-anexos"] });
    } catch (e) {
      toast.error("Não consegui salvar os anexos", { description: `${(e as Error).message} — toque em Salvar para tentar de novo.` });
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Dialog open={!!devolucao} onOpenChange={(aberto) => { if (!aberto) fechar(); }}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Anexos da devolução {devolucao?.order_sn ?? ""}</DialogTitle>
          <DialogDescription>Fotos, vídeos ou PDF do produto e da embalagem, até 50 MB cada.</DialogDescription>
        </DialogHeader>
        {devolucao && (
          <div className="flex min-w-0 flex-col gap-4">
            <GaleriaAnexos devolucaoId={devolucao.id} vazio="Nenhum anexo nesta devolução." />
            <div className="flex flex-col gap-2.5 border-t pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <select value={escolha} onChange={(e) => setEscolha(e.target.value)} disabled={enviando} aria-label="De qual item é o anexo"
                  className="h-9 min-w-0 max-w-full flex-1 rounded-md border bg-background px-2 text-[13px]">
                  <option value="geral">Geral (pacote inteiro)</option>
                  {devolucao.itens.map((it, i) => <option key={i} value={i}>{[it.sku, it.nome].filter(Boolean).join(" · ") || `Item ${i + 1}`}</option>)}
                </select>
                <BotaoAnexar onArquivos={adicionar} disabled={enviando} rotulo="Escolher arquivos" className="h-9" />
              </div>
              <MiniaturasPendentes pendentes={pendentes} onTirar={tirar} disabled={enviando} />
              {pendentes.length > 0 && (
                <Button onClick={() => void enviar()} disabled={enviando} className="gap-2 self-end">
                  {enviando && <Loader2 className="h-4 w-4 animate-spin" />}
                  {enviando ? "Enviando…" : `Salvar ${pendentes.length} ${pendentes.length === 1 ? "anexo" : "anexos"}`}
                </Button>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
