import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Download, ImageIcon, Loader2, Sparkles, Type } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { urlsAssinadas } from "@/lib/iaAnuncio";
import {
  FORMATOS_PECA, lerCamada, listarPecas, montarPeca, salvarCamada,
  type Camada, type FormatoPeca, type Peca,
} from "@/lib/marcaBumi";
import { cn } from "@/lib/utils";

// ============================================================================
// /ia/pecas — posts de Instagram e banners do site da marca Bumi (21/dez/2026,
// pedido do dono). Mesmo modelo das fotos dos anúncios: a IA faz só a cena
// (edge fn marca-pecas), o app aplica a marca com as fontes e o logo oficiais.
// ============================================================================

export const Route = createFileRoute("/ia/pecas")({ component: PecasPage });

const TEMAS: { id: string; nome: string; dica: string }[] = [
  { id: "produto", nome: "Produto em destaque", dica: "estúdio com fundo de cor chapada" },
  { id: "uso", nome: "Em uso", dica: "o pet usando, em casa" },
  { id: "lifestyle", nome: "Momento em casa", dica: "sala clara, pet relaxado" },
  { id: "promocao", nome: "Promoção", dica: "colorido, clima de oferta" },
  { id: "lancamento", nome: "Lançamento", dica: "novidade no centro" },
];

type Prod = { sku: string; nome: string; foto: string | null };

function PecasPage() {
  const qc = useQueryClient();
  const [busca, setBusca] = useState("");
  const [prod, setProd] = useState<Prod | null>(null);
  const [formatos, setFormatos] = useState<Set<FormatoPeca>>(new Set(["post"]));
  const [tema, setTema] = useState("produto");
  const [mensagem, setMensagem] = useState("");
  const [gerando, setGerando] = useState<string | null>(null);

  const prodsQ = useQuery({
    queryKey: ["marca-pecas", "produtos", busca],
    staleTime: 60_000,
    queryFn: async () => {
      let q = supabaseExternal.from("ia_produto").select("sku, nome, foto").ilike("marca", "%bumi%").neq("tipo", "V").order("nome").limit(30);
      if (busca.trim()) q = /^\d+$/.test(busca.trim()) ? q.ilike("sku", `${busca.trim()}%`) : q.ilike("nome", `%${busca.trim()}%`);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as Prod[];
    },
  });
  const pecasQ = useQuery({
    queryKey: ["marca-pecas", "lista", prod?.sku],
    enabled: !!prod,
    queryFn: () => listarPecas(prod!.sku),
  });

  async function gerar() {
    if (!prod) return;
    const lista = [...formatos];
    let feitas = 0;
    for (const formato of lista) {
      setGerando(`${FORMATOS_PECA[formato].nome}…`);
      try {
        const { data, error } = await supabaseExternal.functions.invoke("marca-pecas", { body: { sku: prod.sku, formato, tema, mensagem } });
        if (error || data?.erro) throw new Error(data?.erro ?? error?.message);
        setGerando(`aplicando a marca (${FORMATOS_PECA[formato].nome})…`);
        await montarPeca({ cena: data.cena, arte: null, formato, tema, criada: new Date().toISOString() }, prod.sku, data.camada as Camada);
        feitas++;
        void qc.invalidateQueries({ queryKey: ["marca-pecas", "lista", prod.sku] });
      } catch (e) { toast.error(`Não foi possível gerar o ${FORMATOS_PECA[formato].nome}`, { description: (e as Error).message }); }
    }
    setGerando(null);
    if (feitas) toast.success(`${feitas} peça(s) pronta(s)`);
  }

  const alternar = (f: FormatoPeca) => setFormatos((s) => { const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f); return n; });

  return (
    <div className="w-full px-6 md:px-8 py-6 flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
          <ImageIcon className="h-6 w-6 text-primary" /> Peças da marca Bumi
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Posts de Instagram e banners do site. A IA faz só a foto, sem texto; o sistema aplica a marca com as fontes, o logo e os selos oficiais.
        </p>
      </div>

      <div className="grid lg:grid-cols-[360px_1fr] gap-5 items-start">
        <Card><CardContent className="p-4 space-y-4">
          <div className="space-y-2">
            <p className="text-sm font-medium">1. Produto</p>
            <Input placeholder="Buscar produto Bumi (nome ou SKU)" value={busca} onChange={(e) => setBusca(e.target.value)} />
            <div className="max-h-64 overflow-auto rounded border divide-y">
              {prodsQ.isLoading && <p className="p-2 text-xs text-muted-foreground">carregando…</p>}
              {(prodsQ.data ?? []).map((p) => (
                <button key={p.sku} type="button" onClick={() => setProd(p)}
                  className={cn("w-full flex items-center gap-2 p-1.5 text-left text-xs hover:bg-muted", prod?.sku === p.sku && "bg-primary/10")}>
                  {p.foto ? <img src={p.foto} alt="" className="h-9 w-9 rounded object-cover bg-muted" /> : <div className="h-9 w-9 rounded bg-muted" />}
                  <span className="flex-1 line-clamp-2">{p.nome}</span><span className="text-muted-foreground">{p.sku}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">2. Formatos</p>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(FORMATOS_PECA) as FormatoPeca[]).map((f) => (
                <Button key={f} size="sm" variant={formatos.has(f) ? "default" : "outline"} className="h-7 text-xs" onClick={() => alternar(f)}>
                  {FORMATOS_PECA[f].nome}
                </Button>
              ))}
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">3. Tema</p>
            <div className="grid grid-cols-2 gap-1.5">
              {TEMAS.map((t) => (
                <button key={t.id} type="button" onClick={() => setTema(t.id)}
                  className={cn("rounded border p-2 text-left text-xs", tema === t.id ? "border-primary bg-primary/10" : "hover:bg-muted")}>
                  <span className="font-medium block">{t.nome}</span><span className="text-muted-foreground">{t.dica}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium">4. Mensagem (opcional)</p>
            <Textarea rows={3} placeholder="Ex.: Semana do gato: 15% off no kit com 2 até domingo. Preço e desconto só entram se estiverem aqui."
              value={mensagem} onChange={(e) => setMensagem(e.target.value)} />
          </div>
          <Button className="w-full gap-1.5" disabled={!prod || !formatos.size || !!gerando} onClick={() => void gerar()}>
            {gerando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {gerando ?? `Gerar ${formatos.size} peça(s)`}
          </Button>
          <p className="text-[11px] text-muted-foreground">Cada peça leva cerca de 1 minuto e custa o mesmo que uma foto de anúncio. As fotos reais do conteúdo (“+ Fotos” no anúncio do produto) entram como referência.</p>
        </CardContent></Card>

        <div className="space-y-3">
          {!prod && <Card><CardContent className="p-6 text-sm text-muted-foreground">Escolha um produto Bumi para ver e gerar as peças.</CardContent></Card>}
          {prod && pecasQ.isLoading && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />carregando peças…</p>}
          {prod && pecasQ.data && !pecasQ.data.length && <Card><CardContent className="p-6 text-sm text-muted-foreground">Nenhuma peça deste produto ainda.</CardContent></Card>}
          {prod && pecasQ.data && pecasQ.data.length > 0 && <GradePecas sku={prod.sku} pecas={pecasQ.data} />}
        </div>
      </div>
    </div>
  );
}

function GradePecas({ sku, pecas }: { sku: string; pecas: Peca[] }) {
  const paths = pecas.map((p) => p.arte ?? p.cena);
  const urlsQ = useQuery({ queryKey: ["marca-pecas", "urls", paths.join("|")], staleTime: 30 * 60_000, queryFn: () => urlsAssinadas(paths) });
  return (
    <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
      {pecas.map((p) => <CartaoPeca key={p.cena} sku={sku} peca={p} url={urlsQ.data?.[p.arte ?? p.cena] ?? null} />)}
    </div>
  );
}

const juntar = (xs?: string[]) => (xs ?? []).join(" · ");
const separar = (s: string) => s.split("·").map((x) => x.trim()).filter(Boolean);

function CartaoPeca({ sku, peca, url }: { sku: string; peca: Peca; url: string | null }) {
  const qc = useQueryClient();
  const [c, setC] = useState<Camada | null>(null);
  const [aberto, setAberto] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const fmt = FORMATOS_PECA[peca.formato];
  async function remontar(camada?: Camada) {
    setOcupado(true);
    try {
      if (camada) await salvarCamada(peca.cena, camada);
      await montarPeca(peca, sku, camada);
      void qc.invalidateQueries({ queryKey: ["marca-pecas", "lista", sku] });
      setAberto(false);
    } catch (e) { toast.error("Não foi possível montar", { description: (e as Error).message }); }
    setOcupado(false);
  }
  async function baixar() {
    if (!url) return;
    const b = await (await fetch(url)).blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b);
    a.download = `bumi-${sku}-${peca.formato}-${peca.tema}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const campo = (rot: string, v: string, set: (s: string) => void) => (
    <label className="block text-[10px] text-muted-foreground">{rot}<Input className="h-7 text-xs" value={v} onChange={(e) => set(e.target.value)} /></label>
  );
  return (
    <Card className="overflow-hidden">
      <div className="bg-muted/30 flex items-center justify-center" style={{ aspectRatio: `${fmt?.w ?? 1} / ${fmt?.h ?? 1}` }}>
        {url ? <a href={url} target="_blank" rel="noreferrer" className="w-full h-full"><img src={url} alt="" className="w-full h-full object-cover" /></a>
          : <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      </div>
      <CardContent className="p-2 space-y-1.5 text-xs">
        <div className="flex items-center gap-1">
          <span className="font-medium flex-1">{fmt?.nome ?? peca.formato} · {TEMAS.find((t) => t.id === peca.tema)?.nome ?? peca.tema}</span>
          <span className="text-muted-foreground">{new Date(peca.criada).toLocaleDateString("pt-BR")}</span>
        </div>
        {!peca.arte && <p className="text-amber-700">só a cena (a arte não foi montada)</p>}
        <div className="flex gap-1">
          <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={!url || !peca.arte} onClick={() => void baixar()}><Download className="h-3.5 w-3.5" />Baixar</Button>
          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" disabled={ocupado}
            onClick={async () => { if (!peca.arte) { void remontar(); return; } setAberto(!aberto); if (!c) setC(await lerCamada(peca.cena)); }}>
            {ocupado ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Type className="h-3.5 w-3.5" />}{peca.arte ? "textos da arte" : "montar a arte"}
          </Button>
        </div>
        {aberto && c && (
          <div className="space-y-1 rounded border p-1.5 bg-muted/30">
            {campo("Título (linhas separadas por ·)", juntar(c.titulo), (s) => setC({ ...c, titulo: separar(s) }))}
            {campo("Frase de apoio", c.subtitulo ?? "", (s) => setC({ ...c, subtitulo: s }))}
            {(peca.formato === "post" || peca.formato === "story") && campo("Pílulas (separe por ·)", juntar(c.pilulas), (s) => setC({ ...c, pilulas: separar(s) }))}
            {peca.formato !== "post" && campo("Botão", c.botao ?? "", (s) => setC({ ...c, botao: s }))}
            {peca.formato === "post" && campo("Frase solta", c.nota ?? "", (s) => setC({ ...c, nota: s }))}
            <Button size="sm" className="h-7 text-xs" disabled={ocupado} onClick={() => void remontar(c)}>
              {ocupado && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Montar de novo
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
