// Arte da marca Bumi nas fotos do anúncio (21/dez/2026): aplica sozinha quando a cena chega e deixa
// corrigir os textos da arte e montar de novo (a cena não é refeita, não gasta IA).
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Type } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { IaEtapa, IaRascunhoImagem } from "@/lib/iaAnuncio";
import { aplicarMarca, cenaDaArte, ehArteMarca, lerCamada, salvarCamada, type Camada } from "@/lib/marcaBumi";

/** Monta a arte das cenas novas da marca Bumi (uma vez por cena). Devolve as linhas em montagem. */
export function useArteMarcaAutomatica(ativo: boolean, sku: string, imagens: IaRascunhoImagem[], etapaPor: Map<string | null, IaEtapa>) {
  const qc = useQueryClient();
  const [montando, setMontando] = useState<Set<string>>(new Set());
  const tentadas = useRef(new Set<string>());
  useEffect(() => {
    if (!ativo) return;
    const pendentes = imagens.filter((i) => {
      const st = etapaPor.get(i.id)?.status;
      return i.storage_path && !ehArteMarca(i.storage_path) && (st === "gerado" || st === "aprovado") && !tentadas.current.has(i.storage_path);
    });
    if (!pendentes.length) return;
    for (const i of pendentes) tentadas.current.add(i.storage_path!);
    void (async () => {
      let feitas = 0;
      for (const i of pendentes) {
        setMontando((s) => new Set(s).add(i.id));
        try { if (await aplicarMarca({ id: i.id, storage_path: i.storage_path! }, sku)) feitas++; }
        catch (e) { toast.error("Não foi possível aplicar a marca", { description: (e as Error).message }); }
        setMontando((s) => { const n = new Set(s); n.delete(i.id); return n; });
      }
      if (feitas) void qc.invalidateQueries({ queryKey: ["ia-anuncio"] });
    })();
  }, [ativo, sku, imagens, etapaPor, qc]);
  return montando;
}

const juntar = (xs?: string[]) => (xs ?? []).join(" · ");
const separar = (s: string) => s.split("·").map((x) => x.trim()).filter(Boolean);

/** Corrigir os textos da arte e montar de novo a partir da mesma cena. */
export function ArteMarca({ sku, imagem }: { sku: string; imagem: IaRascunhoImagem }) {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [c, setC] = useState<Camada | null>(null);
  const [salvando, setSalvando] = useState(false);
  const path = imagem.storage_path ?? "";
  if (!ehArteMarca(path)) return null;
  const cena = cenaDaArte(path);

  async function abrir() {
    setAberto(true);
    if (!c) setC(await lerCamada(cena));
  }
  async function refazer() {
    if (!c) return;
    setSalvando(true);
    try {
      await salvarCamada(cena, c);
      await aplicarMarca({ id: imagem.id, storage_path: path }, sku, c);
      void qc.invalidateQueries({ queryKey: ["ia-anuncio"] });
      toast.success("Arte montada de novo");
      setAberto(false);
    } catch (e) { toast.error("Não foi possível", { description: (e as Error).message }); }
    setSalvando(false);
  }
  if (!aberto) return (
    <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px] gap-1 justify-start" onClick={() => void abrir()}>
      <Type className="h-3 w-3" />textos da arte
    </Button>
  );
  if (!c) return <p className="text-[11px] text-muted-foreground flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />lendo…</p>;
  const campo = (rot: string, v: string, set: (s: string) => void) => (
    <label className="block text-[10px] text-muted-foreground">{rot}<Input className="h-6 text-[11px]" value={v} onChange={(e) => set(e.target.value)} /></label>
  );
  return (
    <div className="space-y-1 rounded border p-1.5 bg-muted/30">
      {(c.layout !== "atacado") && campo("Título (linhas separadas por ·)", juntar(c.titulo), (s) => setC({ ...c, titulo: separar(s) }))}
      {c.itens && c.itens.map((it, n) => campo(`Placa ${n + 1} (título · texto)`, `${it.titulo} · ${it.sub}`, (s) => {
        const [t, ...r] = s.split("·"); const itens = [...c.itens!]; itens[n] = { ...it, titulo: (t ?? "").trim(), sub: r.join("·").trim() }; setC({ ...c, itens });
      }))}
      {c.pilulas !== undefined && campo("Pílulas (separe por ·)", juntar(c.pilulas), (s) => setC({ ...c, pilulas: separar(s) }))}
      {c.passos && campo("Passos (separe por ·)", juntar(c.passos), (s) => setC({ ...c, passos: separar(s) }))}
      {c.rodape !== undefined && campo("Chamada final", c.rodape ?? "", (s) => setC({ ...c, rodape: s }))}
      {c.nota !== undefined && campo("Legenda da foto real", c.nota ?? "", (s) => setC({ ...c, nota: s }))}
      <div className="flex gap-1 pt-0.5">
        <Button size="sm" className="h-6 px-2 text-[11px]" disabled={salvando} onClick={() => void refazer()}>
          {salvando && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Montar de novo
        </Button>
        <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={() => setAberto(false)}>Fechar</Button>
      </div>
    </div>
  );
}
