import { type CSSProperties, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { EXTERNAL_PUBLISHABLE_KEY, EXTERNAL_URL, supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { BotaoPm, CaixaPm, DialogoPm, MarcaPm } from "@/components/separacao/ui/dialogos";

// ============================================================================
// Separação › Excesso de peso (pedido do dono, 30/nov/2026)
//   • a bancada REPORTA o pedido que passou do peso do canal (menu ⋯ do pedido,
//     da linha, do lote e do Multi SKU);
//   • o anúncio entra na aba "Excesso de peso", onde quem tem o módulo IA ·
//     Anúncios põe o peso REAL nele. A Shopee soma o peso declarado no anúncio:
//     com o peso certo ela para de oferecer o envio quando o carrinho passa.
// Toda a conta (limite, peso real, o que corrigir) é da edge function
// separacao-excesso-peso; aqui só se mostra.
// ============================================================================

const MAX_PEDIDOS = 50;
const CHAVE_LISTA = ["excesso-peso"] as const;
const MONO: CSSProperties = { fontFamily: "JetBrains Mono, monospace" };

export interface AlvoExcesso { rotulo: string; ids: () => Promise<number[]> }

interface PedidoPrevia {
  separacao_id: number; order_sn: string | null; loja: string; envio: string | null;
  limite_kg: number | null; peso_real_kg: number | null; peso_anuncio_kg: number | null;
  acima: boolean | null; produtos: string; aviso: string | null; ja_reportado: boolean;
}
interface Reportado {
  chave: string; loja: string; nome: string; foto: string | null; link: string | null;
  situacao: "pendente" | "resolvido"; pedidos: number; ultimo_em: string; envios: string[]; observacao: string | null;
  abaixo: { sku: string | null; anuncio_kg: number | null; real_kg: number | null }[];
  resolvido_em: string | null; resolvido_por: string | null; resolucao: string | null;
}
interface ModeloVivo {
  model_id: string; sku: string | null; anuncio_kg: number | null; real_kg: number | null; corrigir: boolean;
  problema?: { sku: string; texto: string } | null;
  cabem: { envio: string; limite: number; hoje: number | null; depois: number }[];
}
interface AnuncioVivo { chave: string; loja: string; nome: string; link: string | null; bloqueio: string | null; modelos: ModeloVivo[] }

/** Chama a função com a sessão do usuário; erro sempre vira Error com o texto da função. */
async function chamar<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabaseExternal.functions.invoke("separacao-excesso-peso", { body });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    const corpo = ctx instanceof Response ? ((await ctx.json().catch(() => null)) as { erro?: string } | null) : null;
    throw new Error(corpo?.erro ?? error.message);
  }
  const d = data as T & { erro?: string };
  if (d?.erro) throw new Error(d.erro);
  return d;
}

const kg = (n: number | null | undefined) => (n == null ? "—" : `${n.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg`);
const dia = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }) : "—");
const campo: CSSProperties = { width: "100%", minHeight: 44, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", fontSize: 13, resize: "vertical", fontFamily: "inherit" };
const girando = <Loader2 className="h-4 w-4 animate-spin" />;

/** Anúncios reportados. Fora do prefixo "separacao": embalar/imprimir não refaz esta leitura. */
export function useExcessoPeso() {
  return useQuery({
    queryKey: CHAVE_LISTA,
    queryFn: async () => (await chamar<{ anuncios: Reportado[] }>({ modulo: "lista" })).anuncios,
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
  });
}

// ---------------------------------------------------------------------------
// Reportar
// ---------------------------------------------------------------------------

export function ExcessoPesoDialog({ alvo, onClose }: { alvo: AlvoExcesso | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [pedidos, setPedidos] = useState<PedidoPrevia[] | null>(null);
  const [marcados, setMarcados] = useState<Set<number>>(new Set());
  const [erro, setErro] = useState<string | null>(null);
  const [obs, setObs] = useState("");
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    setPedidos(null); setMarcados(new Set()); setErro(null); setObs("");
    if (!alvo) return;
    let vivo = true;
    void (async () => {
      try {
        const ids = await alvo.ids();
        if (ids.length === 0) throw new Error("nenhum pedido encontrado");
        if (ids.length > MAX_PEDIDOS) throw new Error(`são ${ids.length} pedidos e o máximo por vez é ${MAX_PEDIDOS}: abra a linha e reporte pelo pedido`);
        const { pedidos: lidos } = await chamar<{ pedidos: PedidoPrevia[] }>({ modulo: "previa", separacao_ids: ids });
        if (!vivo) return;
        setPedidos(lidos);
        // um pedido só: quem está na bancada pesou, vale o reporte. Vários: já vêm marcados os que não estão dentro do limite.
        setMarcados(new Set(lidos.filter((p) => !p.ja_reportado && (lidos.length === 1 || p.acima !== false)).map((p) => p.separacao_id)));
      } catch (e) {
        if (vivo) setErro((e as Error).message);
      }
    })();
    return () => { vivo = false; };
  }, [alvo]);

  function alternar(id: number) {
    setMarcados((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }

  async function reportar() {
    setEnviando(true);
    try {
      const r = await chamar<{ reportados: number; sem_anuncio: number; discord: boolean }>({ modulo: "reportar", separacao_ids: [...marcados], observacao: obs });
      const desc = [
        r.sem_anuncio < r.reportados ? "o anúncio entrou na aba Excesso de peso" : null,
        r.sem_anuncio > 0 ? `${r.sem_anuncio} sem anúncio identificado` : null,
        r.discord ? "aviso no Discord" : "Discord indisponível agora",
      ].filter(Boolean).join(" · ");
      if (r.reportados === 0) toast.info("Nada novo: já estava reportado");
      else toast.success(`Excesso de peso reportado: ${r.reportados} pedido${r.reportados === 1 ? "" : "s"}`, { description: desc });
      void qc.invalidateQueries({ queryKey: CHAVE_LISTA });
      onClose();
    } catch (e) {
      toast.error("Não deu para reportar", { description: (e as Error).message });
    } finally {
      setEnviando(false);
    }
  }

  const todosReportados = !!pedidos && pedidos.every((p) => p.ja_reportado);
  return (
    <DialogoPm
      aberto={alvo != null}
      onFechar={() => { if (!enviando) onClose(); }}
      kicker="Excesso de peso · lido agora no marketplace"
      titulo={`Reportar excesso de peso: ${alvo?.rotulo ?? ""}`}
      largura={600}
      rodape={<>
        <BotaoPm onClick={onClose} disabled={enviando}>Cancelar</BotaoPm>
        <BotaoPm tipo="primario" disabled={enviando || marcados.size === 0} onClick={() => void reportar()}>
          {enviando && girando}Reportar {marcados.size} pedido{marcados.size === 1 ? "" : "s"}
        </BotaoPm>
      </>}
    >
      {!pedidos && !erro && <span style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--pm-t2)" }}>{girando} Lendo o pedido, o limite do envio e o anúncio…</span>}
      {erro && <CaixaPm tom="r">Não deu para ler: {erro}</CaixaPm>}
      {pedidos && (
        <>
          {todosReportados && <CaixaPm>Já reportado antes.</CaixaPm>}
          {pedidos.map((p) => (
            <MarcaPm key={p.separacao_id} marcado={marcados.has(p.separacao_id)} onClick={() => { if (!p.ja_reportado) alternar(p.separacao_id); }}>
              <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span>
                  <b style={MONO}>{p.order_sn ?? p.separacao_id}</b> · {p.loja} · {p.envio ?? "envio não lido"}
                  {p.ja_reportado && <span style={{ color: "var(--pm-t3)" }}> · já reportado</span>}
                </span>
                <span style={{ fontSize: 12, color: "var(--pm-t2)", fontWeight: 400 }}>{p.produtos}</span>
                <span style={{ fontSize: 12, fontWeight: 400 }}>
                  Peso real <b style={{ color: p.acima ? "var(--pm-r)" : undefined }}>{kg(p.peso_real_kg)}</b> · no anúncio {kg(p.peso_anuncio_kg)} ·{" "}
                  {p.limite_kg == null ? "o canal não informa o limite" : `limite ${kg(p.limite_kg)}`}
                  {p.acima === true && <b style={{ color: "var(--pm-r)" }}> · acima do limite</b>}
                  {p.acima === false && <span style={{ color: "var(--pm-g)" }}> · dentro do limite pelo cadastro</span>}
                </span>
                {p.aviso && <span style={{ fontSize: 12, color: "var(--pm-am)", fontWeight: 400 }}>{p.aviso}</span>}
              </span>
            </MarcaPm>
          ))}
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>O que foi feito com o pedido? (opcional)</span>
            <textarea value={obs} onChange={(e) => setObs(e.target.value)} maxLength={300} rows={2} placeholder="Ex.: enviando 6 de 8" style={campo} />
          </label>
          <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>O reporte avisa no Discord e põe o anúncio na aba Excesso de peso para ser corrigido. Não muda nada no pedido nem no anúncio.</span>
        </>
      )}
    </DialogoPm>
  );
}

// ---------------------------------------------------------------------------
// Aba: anúncios reportados
// ---------------------------------------------------------------------------

export function ExcessoPesoPainel() {
  const q = useExcessoPeso();
  const [aberto, setAberto] = useState<Reportado | null>(null);
  const [verResolvidos, setVerResolvidos] = useState(false);
  const lista = q.data ?? [];
  const pendentes = lista.filter((a) => a.situacao === "pendente");
  const resolvidos = lista.filter((a) => a.situacao === "resolvido");
  const cartao: CSSProperties = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)" };

  const linha = (a: Reportado, i: number) => (
    <div key={a.chave} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 12px", padding: "12px 14px", borderTop: i ? "1px solid var(--pm-b)" : undefined }}>
      {a.foto
        ? <img src={a.foto} alt="" width={44} height={44} style={{ width: 44, height: 44, borderRadius: 8, objectFit: "cover", flex: "none" }} />
        : <span style={{ width: 44, height: 44, borderRadius: 8, background: "var(--pm-s2)", flex: "none" }} />}
      <div style={{ flex: "1 1 260px", minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <b style={{ fontSize: 13, fontWeight: 600 }}>{a.nome}</b>
        <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>
          {a.loja}{a.envios.length > 0 ? ` · ${a.envios.join(", ")}` : ""} · {a.pedidos} pedido{a.pedidos === 1 ? "" : "s"} · último reporte {dia(a.ultimo_em)}
        </span>
        {a.situacao === "pendente" && (
          <span style={{ fontSize: 12 }}>
            {a.abaixo.length === 0
              ? <span style={{ color: "var(--pm-am)" }}>O peso do anúncio não estava abaixo do cadastro no reporte: abra para conferir.</span>
              : a.abaixo.map((m) => <span key={m.sku ?? "?"} style={{ ...MONO, marginRight: 10 }}>{m.sku ?? "?"}: {kg(m.anuncio_kg)} → <b>{kg(m.real_kg)}</b></span>)}
          </span>
        )}
        {a.observacao && <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>“{a.observacao}”</span>}
        {a.situacao === "resolvido" && <span style={{ fontSize: 12, color: "var(--pm-g)" }}>{a.resolucao} · {a.resolvido_por} · {dia(a.resolvido_em)}</span>}
      </div>
      {a.link && <a href={a.link} target="_blank" rel="noreferrer" style={{ fontSize: 12.5, color: "var(--pm-at)", textDecoration: "underline" }}>abrir anúncio</a>}
      <BotaoPm tipo={a.situacao === "pendente" ? "primario" : "contorno"} onClick={() => setAberto(a)} style={{ height: 38 }}>Ver pesos</BotaoPm>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <span style={{ fontSize: 12.5, color: "var(--pm-t2)", maxWidth: 820 }}>
        O marketplace confia no peso que está no anúncio. Se ele é menor que o real, o cliente consegue comprar mais do que o envio aceita. Com o peso certo, a Shopee deixa de oferecer o envio quando o carrinho passa do limite.
      </span>
      {q.isLoading && <span style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--pm-t2)" }}>{girando} Carregando…</span>}
      {q.error && <CaixaPm tom="r">Não deu para carregar: {(q.error as Error).message}</CaixaPm>}
      {q.data && pendentes.length === 0 && (
        <div style={{ ...cartao, padding: "28px 16px", textAlign: "center", fontSize: 13, color: "var(--pm-t2)" }}>
          Nenhum anúncio para corrigir. Para reportar um pedido, use “Reportar excesso de peso…” no menu ⋯ do pedido, da linha ou do lote.
        </div>
      )}
      {pendentes.length > 0 && <div style={cartao}>{pendentes.map(linha)}</div>}
      {resolvidos.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <button type="button" onClick={() => setVerResolvidos((v) => !v)} style={{ alignSelf: "flex-start", border: 0, background: "transparent", color: "var(--pm-at)", cursor: "pointer", fontSize: 12.5, textDecoration: "underline", padding: 0 }}>
            {verResolvidos ? "Esconder" : "Mostrar"} resolvidos ({resolvidos.length})
          </button>
          {verResolvidos && <div style={cartao}>{resolvidos.map(linha)}</div>}
        </div>
      )}
      <PesosDoAnuncio alvo={aberto} onClose={() => setAberto(null)} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pesos do anúncio (ao vivo) e correção
// ---------------------------------------------------------------------------

function efeito(m: ModeloVivo): string[] {
  return m.cabem.filter((c) => c.hoje != null && c.depois < c.hoje).map((c) =>
    c.depois === 0 ? `${c.envio} (até ${kg(c.limite)}) deixa de ser oferecido` : `${c.envio}: até ${c.depois} por pedido (hoje ${c.hoje})`);
}

function PesosDoAnuncio({ alvo, onClose }: { alvo: Reportado | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { temAcesso } = usePerfil();
  const podeCorrigir = temAcesso("ia");
  const [anuncio, setAnuncio] = useState<AnuncioVivo | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState<"corrigir" | "resolver" | "reler" | null>(null);
  const [nota, setNota] = useState("");
  const [leitura, setLeitura] = useState(0);
  const chave = alvo?.chave ?? null;

  useEffect(() => { setNota(""); }, [chave]);
  useEffect(() => {
    setAnuncio(null); setErro(null); setSel(new Set()); setConfirmando(false);
    if (!chave) return;
    let vivo = true;
    chamar<{ anuncio: AnuncioVivo }>({ modulo: "anuncio", chave })
      .then(({ anuncio: a }) => {
        if (!vivo) return;
        setAnuncio(a);
        setSel(new Set(a.modelos.filter((m) => m.corrigir).map((m) => m.model_id)));
      })
      .catch((e) => { if (vivo) setErro((e as Error).message); });
    return () => { vivo = false; };
  }, [chave, leitura]);

  const escolhidos = (anuncio?.modelos ?? []).filter((m) => m.corrigir && sel.has(m.model_id));
  const marketplace = chave?.startsWith("ml:") ? "Mercado Livre" : "Shopee";

  async function corrigir() {
    setOcupado("corrigir");
    try {
      const r = await chamar<{ conferido: boolean; corrigidos?: number; faltam?: number; gravado?: boolean; mensagem?: string }>({
        modulo: "corrigir", chave, modelos: escolhidos.map((m) => m.model_id), confirmar: true,
      });
      void qc.invalidateQueries({ queryKey: CHAVE_LISTA });
      if (!r.conferido) toast.warning("Peso enviado, falta confirmar", { description: r.mensagem, duration: 12000 });
      else if (r.faltam) toast.success(`Peso corrigido em ${r.corrigidos}`, { description: `Ainda faltam ${r.faltam} neste anúncio, ele continua pendente.` });
      else if (r.gravado === false) toast.warning("Peso corrigido e conferido", { description: "Só não consegui marcar como resolvido na lista." });
      else toast.success("Peso corrigido e conferido no anúncio");
      if (r.conferido && !r.faltam) onClose(); else setLeitura((n) => n + 1);
    } catch (e) {
      toast.error("O peso não foi corrigido", { description: (e as Error).message, duration: 12000 });
      setConfirmando(false);
    } finally {
      setOcupado(null);
    }
  }

  async function resolver() {
    setOcupado("resolver");
    try {
      await chamar({ modulo: "resolver", chave, observacao: nota });
      toast.success("Marcado como resolvido");
      void qc.invalidateQueries({ queryKey: CHAVE_LISTA });
      onClose();
    } catch (e) {
      toast.error("Não deu para marcar", { description: (e as Error).message });
    } finally {
      setOcupado(null);
    }
  }

  async function relerPeso(sku: string) {
    setOcupado("reler");
    try {
      const resp = await fetch(`${EXTERNAL_URL}/functions/v1/produtos-peso?modulo=sku&sku=${encodeURIComponent(sku)}`, {
        headers: { Authorization: `Bearer ${EXTERNAL_PUBLISHABLE_KEY}` },
      });
      const d = (await resp.json().catch(() => ({}))) as { erro?: string; peso_bruto?: number | null };
      if (!resp.ok) throw new Error(d.erro ?? `HTTP ${resp.status}`);
      toast.success(`${sku}: ${kg(d.peso_bruto)} no Tiny`, { description: "Vale também para a divisão de leves e pesados da fila." });
      setLeitura((n) => n + 1);
    } catch (e) {
      toast.error("Não deu para reler o peso", { description: (e as Error).message });
    } finally {
      setOcupado(null);
    }
  }

  const problemas = [...new Map((anuncio?.modelos ?? []).flatMap((m) => (m.problema ? [[m.problema.texto, m.problema] as const] : []))).values()];
  return (
    <DialogoPm
      aberto={alvo != null}
      onFechar={() => { if (!ocupado) onClose(); }}
      kicker={`${alvo?.loja ?? ""} · anúncio lido agora`}
      titulo={alvo?.nome ?? ""}
      largura={680}
      rodape={<>
        <BotaoPm onClick={() => { if (confirmando) setConfirmando(false); else onClose(); }} disabled={ocupado !== null}>{confirmando ? "Voltar" : "Fechar"}</BotaoPm>
        {podeCorrigir && anuncio && !anuncio.bloqueio && escolhidos.length > 0 && (confirmando ? (
          <BotaoPm tipo="primario" disabled={ocupado !== null} onClick={() => void corrigir()}>
            {ocupado === "corrigir" && girando}Confirmar e gravar no {marketplace}
          </BotaoPm>
        ) : (
          <BotaoPm tipo="primario" disabled={ocupado !== null} onClick={() => setConfirmando(true)}>Corrigir peso ({escolhidos.length})…</BotaoPm>
        ))}
      </>}
    >
      {!anuncio && !erro && <span style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--pm-t2)" }}>{girando} Lendo o anúncio…</span>}
      {erro && <CaixaPm tom="r">Não deu para ler o anúncio: {erro}</CaixaPm>}

      {anuncio && confirmando && (
        <>
          <CaixaPm tom="a">
            <b>Vai mudar o peso deste anúncio, que está no ar:</b>
            {escolhidos.map((m) => (
              <div key={m.model_id} style={{ marginTop: 6 }}>
                <span style={MONO}>{m.sku ?? "anúncio"}: {kg(m.anuncio_kg)} → {kg(m.real_kg)}</span>
                {efeito(m).map((t) => <div key={t} style={{ fontSize: 12.5 }}>{t}</div>)}
              </div>
            ))}
          </CaixaPm>
          <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>O frete mostrado ao cliente e o selo de entrega podem mudar. Preço, título, fotos e estoque não mudam.</span>
        </>
      )}

      {anuncio && !confirmando && (
        <>
          {anuncio.bloqueio && <CaixaPm tom="a">{anuncio.bloqueio}</CaixaPm>}
          {problemas.map((p) => (
            <CaixaPm key={p.texto} tom="a">
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, fontSize: 12.5 }}>
                <span style={{ flex: "1 1 260px" }}>{p.texto}. Enquanto não for acertado no Tiny, este peso não pode ser corrigido no anúncio.</span>
                {podeCorrigir && p.sku && (
                  <BotaoPm style={{ height: 36 }} disabled={ocupado !== null} onClick={() => void relerPeso(p.sku)}>
                    {ocupado === "reler" && girando}Reler o peso do Tiny
                  </BotaoPm>
                )}
              </span>
            </CaixaPm>
          ))}
          {anuncio.modelos.map((m) => {
            const texto = (
              <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span><b style={MONO}>{m.sku ?? "sem SKU"}</b> · no anúncio {kg(m.anuncio_kg)} · real <b style={{ color: m.corrigir ? "var(--pm-r)" : undefined }}>{kg(m.real_kg)}</b></span>
                {m.corrigir && efeito(m).map((t) => <span key={t} style={{ fontSize: 12, color: "var(--pm-t2)", fontWeight: 400 }}>{t}</span>)}
                {!m.corrigir && m.real_kg != null && <span style={{ fontSize: 12, color: "var(--pm-g)", fontWeight: 400 }}>nada a corrigir</span>}
              </span>
            );
            return m.corrigir && podeCorrigir && !anuncio.bloqueio
              ? <MarcaPm key={m.model_id} marcado={sel.has(m.model_id)} onClick={() => setSel((cur) => { const n = new Set(cur); if (n.has(m.model_id)) n.delete(m.model_id); else n.add(m.model_id); return n; })}>{texto}</MarcaPm>
              : <div key={m.model_id} style={{ padding: "8px 12px", borderRadius: 10, border: "1px solid var(--pm-b)", fontSize: 13 }}>{texto}</div>;
          })}
          {!podeCorrigir && <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>Só quem tem o módulo IA · Anúncios altera o peso no anúncio.</span>}
          {podeCorrigir && alvo?.situacao === "pendente" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 8, borderTop: "1px solid var(--pm-b)" }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>Resolveu de outro jeito?</span>
              <textarea value={nota} onChange={(e) => setNota(e.target.value)} maxLength={300} rows={2} placeholder="Ex.: limitei a 2 por compra no painel" style={campo} />
              <BotaoPm style={{ height: 38, alignSelf: "flex-start" }} disabled={ocupado !== null || !nota.trim()} onClick={() => void resolver()}>
                {ocupado === "resolver" && girando}Marcar como resolvido
              </BotaoPm>
            </div>
          )}
        </>
      )}
    </DialogoPm>
  );
}
