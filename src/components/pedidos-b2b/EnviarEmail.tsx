// Envio do pedido B2B ao cliente por e-mail, com o PDF em anexo: mostra a prévia montada pelo servidor e só então envia
// (função pedido-b2b-email). A situação do pedido não muda sozinha.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDown, Send } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { PedidoB2B } from "./pedidoVenda";

interface Previa { para: string | null; assunto: string; html: string; pdf: string; arquivo: string; atualizado_em: string }

async function chamar<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabaseExternal.functions.invoke("pedido-b2b-email", { body });
  if (error) {
    const r = (error as { context?: Response }).context;
    const j = await r?.json?.().catch(() => null) as { erro?: string } | null | undefined;
    throw new Error(j?.erro ?? "Não consegui falar com o servidor. Tente de novo.");
  }
  return data as T;
}

export function EnviarEmail({ p, fechar, enviado }: { p: PedidoB2B; fechar: () => void; enviado: () => void }) {
  const [ocupado, setOcupado] = useState<"teste" | "enviar" | null>(null);
  const [pdf, setPdf] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["pedido-b2b-email", p.id, p.atualizado_em],
    queryFn: () => chamar<Previa>({ modo: "previa", pedido_id: p.id }),
    retry: false, gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false,
  });
  const v = q.data;
  useEffect(() => {
    if (!v) return;
    const u = URL.createObjectURL(new Blob([Uint8Array.from(atob(v.pdf), (c) => c.charCodeAt(0))], { type: "application/pdf" }));
    setPdf(u);
    return () => URL.revokeObjectURL(u);
  }, [v]);

  async function mandar(modo: "teste" | "enviar") {
    if (!v || ocupado) return;
    setOcupado(modo);
    try {
      const r = await chamar<{ aviso?: string | null }>({ modo, pedido_id: p.id, atualizado_em: v.atualizado_em });
      if (modo === "teste") toast.success("Teste enviado para o seu e-mail.");
      else { toast.success(`Pedido ${p.codigo} enviado para ${v.para}`); if (r.aviso) toast.warning(r.aviso); enviado(); fechar(); }
    } catch (e) { toast.error((e as Error).message); } finally { setOcupado(null); }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !ocupado) fechar(); }}>
      <DialogContent className="pm-ui gz-ui max-w-2xl" style={{ maxHeight: "92vh", overflowY: "auto" }}>
        <DialogHeader>
          <DialogTitle>Enviar o pedido {p.codigo} por e-mail</DialogTitle>
          <DialogDescription>{v ? <>Para <b>{v.para ?? "(sem e-mail)"}</b> · {v.assunto}</> : "Confira antes de enviar."}</DialogDescription>
        </DialogHeader>
        {q.isLoading ? <div className="gz-nota py-10">Montando a prévia e o PDF…</div>
          : q.error ? <div className="gz-nota py-6" style={{ color: "#DC2626" }}>{(q.error as Error).message} <button type="button" className="gz-link" onClick={() => void q.refetch()}>Tentar de novo</button></div>
          : v && (
            <>
              {p.email_enviado_em && <div className="gz-nota">Este pedido já foi enviado ao cliente. Enviar de novo manda outro e-mail.</div>}
              <iframe title="Prévia do e-mail" sandbox="" srcDoc={v.html} style={{ width: "100%", height: "52vh", border: "1px solid var(--pm-bc)", borderRadius: 8, background: "#F1E5CA" }} />
              <div className="flex flex-wrap items-center gap-2">
                {pdf && <a className="gz-btn gz-btn--outline" href={pdf} target="_blank" rel="noopener noreferrer"><FileDown className="h-4 w-4" />Ver o PDF do anexo</a>}
                <button type="button" className="gz-btn gz-btn--outline" disabled={!!ocupado} onClick={() => void mandar("teste")}>{ocupado === "teste" ? "Enviando…" : "Enviar teste para mim"}</button>
                <button type="button" className="gz-btn gz-btn--primary" disabled={!!ocupado || !v.para} onClick={() => void mandar("enviar")}><Send className="h-4 w-4" />{ocupado === "enviar" ? "Enviando…" : "Enviar ao cliente"}</button>
              </div>
            </>
          )}
      </DialogContent>
    </Dialog>
  );
}
