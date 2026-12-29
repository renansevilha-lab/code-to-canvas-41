// Monitoramento (hoje) e Histórico (qualquer data) usam a MESMA tela de revisão de lotes (29/dez/2026):
// lista à esquerda, lote aberto à direita, com busca por TAG, pedido, SKU ou produto.
// Regra do dono: etiqueta confirmada pela impressora = pedido embalado, no nome de quem imprimiu.
// Leitura e ações no banco: docs/separacao-impresso-embalado.sql. Sem essas funções a rota mostra a tela anterior.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Printer, Search, Undo2, X } from "lucide-react";
import { toast } from "sonner";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { rotuloCanal } from "@/lib/canais";
import { acharLoteDaTag, imprimirIdentificadorApi } from "@/lib/identificador";
import { listarImpressoras } from "@/lib/impressoras";
import { imprimirMlPedidos, imprimirPedidoShopeeApi, marcaToCanal, marcaToLoja, reimprimirEtiquetasDaTag } from "@/lib/imprimirEtiquetas";
import { diasAtePrazo, fmtPrazoData, nivelPrazo } from "@/lib/prazo";
import { registrarSeparacaoLog } from "@/lib/separacaoLog";
import { comVez } from "@/lib/vezImpressora";
import { confirmarSep, HostDialogosSep } from "@/components/separacao/ui/dialogos";
import { corUnidades, envioSep, MONO } from "@/components/separacao/ui/kit";

type Modo = "monitoramento" | "historico";
interface LoteR {
  tag: string; data: string; sku: string | null; tipo_envio: string | null; hora: string; impresso: boolean;
  pedidos: number; unidades: number; un_max: number; un_min: number; multi: boolean; nome: string | null;
  na_fila: number; faltas: number; erros: number; prazo: string | null; quem: string | null; foto: string | null;
}
interface Lista { total: number; pedidos: number; unidades: number; pendentes: number; pessoas: { nome: string; pedidos: number }[]; lotes: LoteR[] }
type EstadoPed = "embalado" | "cancelado" | "falta" | "impresso" | "imprimindo" | "erro" | "sem_etiqueta";
interface PedR {
  separacao_id: number; numero: string | null; marca_canal: string | null; unidades: number; situacao: number; qtd_skus: number | null;
  itens: { produto?: { sku?: string; descricao?: string }; quantidade?: number }[] | null;
  estado: EstadoPed; impressoes: number | null; ultima: string | null;
}
interface EvR { em: string; evento: string; usuario: string | null; via: string; n: number; forcado: boolean | null; pedido: string | null }
interface Detalhe { pode_voltar: boolean; pedidos: PedR[]; eventos: EvR[] }
interface PessoaR { nome: string | null; pedidos: number; unidades: number; errado: number; faltando: number; embalagem: number }

const n = (x: unknown) => Number(x ?? 0) || 0;
const f = (x: unknown) => n(x).toLocaleString("pt-BR");
const SP = "America/Sao_Paulo";
const hojeSP = () => new Date().toLocaleDateString("en-CA", { timeZone: SP });
const somaDias = (iso: string, d: number) => { const x = new Date(iso + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
const hm = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: SP, hour: "2-digit", minute: "2-digit" });
const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dmDe = (ts: string) => dm(new Date(ts).toLocaleDateString("en-CA", { timeZone: SP }));
const nomeP = (s: string | null | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "sem registro");
const pl = (q: number, um: string, varios: string) => `${f(q)} ${q === 1 ? um : varios}`;

async function rpc<T>(nome: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabaseExternal.rpc(nome as never, args as never);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data as T;
}

const cartao: CSSProperties = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)" };
const campo: CSSProperties = { height: 44, borderRadius: 10, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", padding: "0 12px", fontSize: 14, color: "var(--pm-t)" };

function Selo({ tom, children }: { tom: "g" | "r" | "a" | "n"; children: ReactNode }) {
  const c = { g: ["--pm-gs", "--pm-g"], r: ["--pm-rs", "--pm-r"], a: ["--pm-ams", "--pm-am"], n: ["--pm-s2", "--pm-t2"] }[tom];
  return <span style={{ background: `var(${c[0]})`, color: `var(${c[1]})`, borderRadius: 7, padding: "3px 8px", fontSize: 12.5, fontWeight: 600, whiteSpace: "nowrap" }}>{children}</span>;
}
function Botao({ children, onClick, principal, disabled, titulo }: { children: ReactNode; onClick: () => void; principal?: boolean; disabled?: boolean; titulo?: string }) {
  return (
    <button type="button" title={titulo} onClick={onClick} disabled={disabled} className={principal ? "pm-hv-a" : "pm-hv"}
      style={{ minHeight: 40, padding: "0 13px", borderRadius: 10, fontSize: 13.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 6, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.5 : 1,
        border: `1px solid ${principal ? "var(--pm-a)" : "var(--pm-bc)"}`, background: principal ? "var(--pm-a)" : "var(--pm-s)", color: principal ? "var(--pm-oa)" : "var(--pm-t)" }}>
      {children}
    </button>
  );
}
function FotoL({ url, tam = 48 }: { url: string | null; tam?: number }) {
  const [erro, setErro] = useState(false);
  const base: CSSProperties = { width: tam, height: tam, borderRadius: 10, flexShrink: 0, background: "var(--pm-s2)" };
  return url && !erro ? <img src={url} alt="" loading="lazy" onError={() => setErro(true)} style={{ ...base, objectFit: "cover" }} /> : <span style={base} />;
}

function seloDoLote(l: LoteR): ReactNode {
  if (n(l.erros) > 0) return <Selo tom="r">{f(l.erros)} com erro</Selo>;
  if (n(l.faltas) > 0) return <Selo tom="a">{f(l.faltas)} em falta</Selo>;
  if (n(l.na_fila) > 0) return <Selo tom="a">{f(l.na_fila)} na fila</Selo>;
  return <Selo tom="g">Embalado</Selo>;
}
const ESTADO: Record<EstadoPed, { t: string; c: string }> = {
  embalado: { t: "embalado", c: "var(--pm-g)" },
  cancelado: { t: "pedido cancelado, não enviar", c: "var(--pm-r)" },
  falta: { t: "falta de estoque reportada", c: "var(--pm-am)" },
  impresso: { t: "impresso, ainda na fila", c: "var(--pm-am)" },
  imprimindo: { t: "aguardando a impressora", c: "var(--pm-am)" },
  erro: { t: "erro na impressora, continua na fila", c: "var(--pm-r)" },
  sem_etiqueta: { t: "sem etiqueta, continua na fila", c: "var(--pm-am)" },
};
function textoEvento(e: EvR): string {
  const ped = e.pedido ? ` (pedido ${e.pedido})` : e.n > 1 ? ` (${f(e.n)} pedidos)` : "";
  switch (e.evento) {
    case "tag_aplicada": return "TAG criada";
    case "etiqueta_impressa": return e.via === "monitoramento-reimprimir" ? `Etiqueta reimpressa${ped}` : e.forcado ? `Etiquetas impressas de novo${ped}` : "Etiquetas impressas";
    case "embalado": return `${e.via === "impressao_confirmada" ? "Impressora confirmou, embalado" : e.forcado ? "Marcado embalado sem impressão confirmada" : "Marcado embalado"}${ped}`;
    case "tag_finalizada": return "TAG finalizada";
    case "voltou_fila": return `Voltou para a fila${ped}`;
    case "falta_estoque": return `Falta de estoque reportada${ped}`;
    case "excesso_peso": return `Excesso de peso reportado${ped}`;
    default: return e.evento.replace(/_/g, " ") + ped;
  }
}

function LoteAberto({ lote, onFechar }: { lote: LoteR; onFechar: () => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const [ocupado, setOcupado] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["sep-lotes", "det", lote.tag], queryFn: () => rpc<Detalhe>("separacao_lote_detalhe", { p_tag: lote.tag }),
    refetchInterval: 20_000, staleTime: 5_000, placeholderData: undefined,
  });
  const recarregar = () => void qc.invalidateQueries({ queryKey: ["sep-lotes"] });

  /** Impressora escolhida na Separação; reserva a vez, imprime e registra. */
  async function imprimir(chave: string, oque: string, resumo: string, fn: (id: number, nome: string) => Promise<number>, log: { separacao_id?: number; order_sn?: string | null } | null) {
    if (ocupado) return;
    let id = 0;
    try { id = Number(localStorage.getItem("separacao.printerId")) || 0; } catch { /* sem armazenamento */ }
    if (!id) { toast.warning("Escolha a impressora na tela de Separação primeiro."); return; }
    let nome = `impressora ${id}`;
    try { nome = (await listarImpressoras()).find((x) => x.printer_id === id)?.nome ?? nome; } catch { /* segue com o número */ }
    if (log && !(await confirmarSep({
      kicker: "Reimprimir", titulo: oque, resumo: `${resumo} Sai na ${nome}.`,
      aviso: `Jogue fora a etiqueta antiga para não ir em dobro. O lote continua no nome de ${nomeP(lote.quem)}.`, perigo: true, okTxt: "Reimprimir",
    }))) return;
    setOcupado(chave);
    try {
      let saiu = 0;
      const foi = await comVez(id, `TAG ${lote.tag}`, async () => { saiu = await fn(id, nome); });
      if (foi && log && saiu > 0) {
        void registrarSeparacaoLog({ evento: "etiqueta_impressa", usuario: perfil?.nome ?? null, tag: lote.tag, ...log, detalhe: { via: "monitoramento-reimprimir", forcar: true, enviadas: saiu } });
      }
      recarregar();
    } catch (e) {
      toast.error("Não consegui imprimir", { description: (e as Error).message });
    } finally { setOcupado(null); }
  }
  const identificadora = async (id: number) => {
    const row = await acharLoteDaTag(lote.tag, undefined);
    if (!row) { toast.warning("Identificadora não saiu", { description: "TAG não encontrada no registro de lotes." }); return 0; }
    await imprimirIdentificadorApi(row, id);
    return 1;
  };
  const reLote = () => imprimir("lote", `Reimprimir o lote ${lote.tag}?`, `${pl(lote.pedidos, "pedido", "pedidos")} e a identificadora.`, async (id, nome) => {
    const r = await reimprimirEtiquetasDaTag(lote.tag, id, nome);
    if (r.semConta > 0) toast.warning(`${r.semConta} pedido(s) não saem pelo app`, { description: "Imprima pelo painel do marketplace." });
    if (r.enviadas > 0) await identificadora(id); else toast.warning("Nenhuma etiqueta saiu");
    return r.enviadas;
  }, {});
  const rePedido = (p: PedR) => imprimir(`p${p.separacao_id}`, `Reimprimir o pedido ${p.numero}?`, "Uma etiqueta.", async (id, nome) => {
    if (!p.numero) return 0;
    if (marcaToCanal(p.marca_canal) === "shopee") {
      const loja = marcaToLoja(p.marca_canal);
      return loja === "ottz" || loja === "svl" ? ((await imprimirPedidoShopeeApi(loja, p.numero, id)) ? 1 : 0) : 0;
    }
    const r = await imprimirMlPedidos([{ numero_ecommerce: p.numero, marca_canal: p.marca_canal }], id, nome);
    if (r.semConta) toast.warning("Este pedido não sai pelo app", { description: "Imprima pelo painel do marketplace." });
    return r.ok;
  }, { separacao_id: p.separacao_id, order_sn: p.numero });

  async function voltar(p: PedR) {
    if (ocupado) return;
    if (!(await confirmarSep({
      kicker: "Voltar para a fila", titulo: `Voltar o pedido ${p.numero} para a fila?`,
      resumo: `Use quando a etiqueta saiu e o pedido não vai ser embalado agora. Ele deixa de contar como embalado e sai do nome de ${nomeP(lote.quem)}.`,
      aviso: "Jogue a etiqueta fora: na próxima impressão sai outra.", perigo: true, okTxt: "Voltar para a fila",
    }))) return;
    setOcupado(`p${p.separacao_id}`);
    try {
      const r = await rpc<{ ok: boolean; erro?: string }>("separacao_voltar_fila", { p_separacao_id: p.separacao_id, p_por: perfil?.nome ?? null });
      if (r.ok) toast.success(`Pedido ${p.numero} voltou para a fila`); else toast.error("O pedido não voltou", { description: r.erro });
      recarregar();
      void qc.invalidateQueries({ queryKey: ["separacao"] });
    } catch (e) { toast.error("O pedido não voltou", { description: (e as Error).message }); } finally { setOcupado(null); }
  }

  const d = q.data;
  return (
    <div style={{ ...cartao, padding: 18 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <FotoL url={lote.foto} tam={64} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ ...MONO, margin: 0, fontSize: 26, fontWeight: 700, lineHeight: 1.1 }}>{lote.tag}</h2>
          <div style={{ fontSize: 14, marginTop: 4 }}>{lote.nome}{lote.sku && lote.sku !== "MULTI" ? <span style={{ color: "var(--pm-t2)" }}> · SKU {lote.sku}</span> : null}</div>
        </div>
        <button type="button" aria-label="Fechar o lote" onClick={onFechar} className="pm-hv" style={{ width: 40, height: 40, border: 0, borderRadius: 10, background: "transparent", cursor: "pointer", color: "var(--pm-t2)" }}><X size={18} style={{ margin: "auto" }} /></button>
      </div>
      <div style={{ background: "var(--pm-as)", borderRadius: 12, padding: "11px 14px", margin: "12px 0" }}>
        <div style={{ fontSize: 13, color: "var(--pm-t2)" }}>Imprimiu e responde por este lote</div>
        <b style={{ fontSize: 19 }}>{nomeP(lote.quem)}</b> <span style={{ fontSize: 14 }}>· {dm(lote.data)} às {hm(lote.hora)}</span>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        <Botao principal disabled={!!ocupado} onClick={() => void reLote()}>{ocupado === "lote" ? <Loader2 size={15} className="animate-spin" /> : <Printer size={15} />} Reimprimir o lote</Botao>
        <Botao disabled={!!ocupado} onClick={() => void imprimir("id", "", "", identificadora, null)}>Só a identificadora</Botao>
      </div>
      {q.isLoading && <div style={{ padding: 16, color: "var(--pm-t2)", display: "flex", gap: 8 }}><Loader2 size={16} className="animate-spin" /> Lendo os pedidos…</div>}
      {q.error && <div style={{ color: "var(--pm-r)", fontSize: 14 }}>Não consegui ler os pedidos: {(q.error as Error).message}</div>}
      {d && (
        <>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>{pl(d.pedidos.length, "pedido", "pedidos")}</h3>
          {d.pedidos.map((p) => {
            const e = ESTADO[p.estado] ?? { t: p.estado, c: "var(--pm-t2)" };
            return (
              <div key={p.separacao_id} style={{ display: "flex", flexWrap: "wrap", gap: "8px 10px", alignItems: "center", borderTop: "1px solid var(--pm-b)", padding: "10px 0" }}>
                <div style={{ flex: "1 1 210px", minWidth: 0 }}>
                  <div style={{ ...MONO, fontSize: 13.5, fontWeight: 700, overflowWrap: "anywhere" }}>{p.numero ?? "—"}</div>
                  <div style={{ fontSize: 13, color: "var(--pm-t2)" }}>
                    {rotuloCanal(p.marca_canal)} · {f(p.unidades)} un · <span style={{ color: e.c, fontWeight: 600 }}>{e.t}</span>{n(p.impressoes) > 1 ? ` · impresso ${f(p.impressoes)}×` : ""}
                  </div>
                  {lote.multi && (p.itens ?? []).map((i, k) => <div key={k} style={{ fontSize: 13 }}>{f(i.quantidade)}× {i.produto?.descricao ?? i.produto?.sku}</div>)}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {p.estado !== "cancelado" && <Botao disabled={!!ocupado} onClick={() => void rePedido(p)}>{ocupado === `p${p.separacao_id}` && <Loader2 size={14} className="animate-spin" />}Reimprimir</Botao>}
                  {d.pode_voltar && p.estado === "embalado" && p.situacao === 3 && <Botao disabled={!!ocupado} titulo="Tira de embalado e devolve para a tela de Separação" onClick={() => void voltar(p)}><Undo2 size={14} /> Voltar à fila</Botao>}
                </div>
              </div>
            );
          })}
          <h3 style={{ margin: "14px 0 6px", fontSize: 15, fontWeight: 700 }}>O que aconteceu</h3>
          {d.eventos.length === 0 && <div style={{ fontSize: 13.5, color: "var(--pm-t2)" }}>Sem registro para esta TAG.</div>}
          {d.eventos.map((e, i) => (
            <div key={i} style={{ display: "flex", gap: 10, fontSize: 13.5, padding: "3px 0" }}>
              <span style={{ ...MONO, whiteSpace: "nowrap", color: "var(--pm-t2)" }}>{dmDe(e.em)} {hm(e.em)}</span>
              <span style={{ color: e.forcado && e.via !== "monitoramento-reimprimir" ? "var(--pm-r)" : undefined }}>{textoEvento(e)}{e.usuario ? ` por ${nomeP(e.usuario)}` : ""}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function PorPessoa({ de, ate }: { de: string; ate: string }) {
  const q = useQuery({ queryKey: ["sep-lotes", "pessoa", de, ate], queryFn: () => rpc<PessoaR[]>("separacao_por_pessoa", { p_de: de, p_ate: ate }), staleTime: 120_000, placeholderData: undefined });
  const th: CSSProperties = { padding: "10px 14px", fontSize: 13, color: "var(--pm-t2)", textAlign: "right", fontWeight: 600, whiteSpace: "nowrap" };
  const td: CSSProperties = { padding: "10px 14px", fontSize: 14.5, textAlign: "right", borderTop: "1px solid var(--pm-b)" };
  return (
    <section>
      <div style={{ ...cartao, overflowX: "auto" }}>
        {q.isLoading ? <div style={{ padding: 16, color: "var(--pm-t2)" }}>Calculando…</div> : q.error ? <div style={{ padding: 16, color: "var(--pm-r)" }}>Não consegui calcular: {(q.error as Error).message}</div> : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th style={{ ...th, textAlign: "left" }}>Quem imprimiu</th><th style={th}>Pedidos embalados</th><th style={th}>Unidades</th><th style={th}>Item errado</th><th style={th}>Item faltando</th><th style={th}>Mal embalado</th></tr></thead>
            <tbody>
              {(q.data ?? []).map((p) => (
                <tr key={p.nome ?? "-"}>
                  <td style={{ ...td, textAlign: "left", fontWeight: 600 }}>{p.nome ? nomeP(p.nome) : "Sem responsável registrado"}</td>
                  <td style={td}>{f(p.pedidos)}</td><td style={td}>{f(p.unidades)}</td>
                  {[p.errado, p.faltando, p.embalagem].map((v, i) => <td key={i} style={{ ...td, color: n(v) ? "var(--pm-r)" : "var(--pm-t2)", fontWeight: n(v) ? 700 : 400 }}>{f(v)}</td>)}
                </tr>
              ))}
              {(q.data ?? []).length === 0 && <tr><td colSpan={6} style={{ ...td, textAlign: "left" }}>Nada neste período.</td></tr>}
            </tbody>
          </table>
        )}
      </div>
      <p style={{ fontSize: 13, color: "var(--pm-t2)", margin: "8px 0 0" }}>Os erros são as reclamações de clientes abertas no período, no nome de quem respondia pela TAG. Parte delas é sobre pedidos de dias anteriores.</p>
    </section>
  );
}

export function LotesSeparacao({ modo }: { modo: Modo }) {
  const hist = modo === "historico";
  const hoje = hojeSP();
  const [de, setDe] = useState(hoje);
  const [ate, setAte] = useState(hoje);
  const [texto, setTexto] = useState("");
  const [busca, setBusca] = useState("");
  const [quem, setQuem] = useState("");
  const [envio, setEnvio] = useState("");
  const [soPend, setSoPend] = useState(false);
  const [aberta, setAberta] = useState<string | null>(null);
  const [limite, setLimite] = useState(60);
  const [porPessoa, setPorPessoa] = useState(false);
  const painel = useRef<HTMLDivElement>(null);
  useEffect(() => { const t = setTimeout(() => setBusca(texto.trim().length >= 3 ? texto.trim() : ""), 350); return () => clearTimeout(t); }, [texto]);
  useEffect(() => { setLimite(60); }, [busca, quem, envio, soPend, de, ate]);

  const ini = hist ? de : hoje, fim = hist ? ate : hoje;
  const q = useQuery({
    queryKey: ["sep-lotes", "lista", ini, fim, busca, quem],
    queryFn: () => rpc<Lista>("separacao_lotes", { p_de: ini, p_ate: fim, p_busca: busca || null, p_quem: quem || null, p_limite: 600 }),
    refetchInterval: hist ? false : 20_000, staleTime: 5_000,
  });
  const pessoasQ = useQuery({ // nomes do período, sem o filtro de pessoa
    queryKey: ["sep-lotes", "lista", ini, fim, "", ""], staleTime: 60_000,
    queryFn: () => rpc<Lista>("separacao_lotes", { p_de: ini, p_ate: fim, p_busca: null, p_quem: null, p_limite: 600 }),
  });
  const todos = q.data?.lotes ?? [];
  const envios = [...new Set(todos.map((l) => l.tipo_envio ?? "?"))].sort();
  const vis = todos.filter((l) => (!envio || (l.tipo_envio ?? "?") === envio) && (!soPend || n(l.na_fila) > 0));
  // busca (ou bipe) que acha um lote só já abre ele
  useEffect(() => { if (busca && q.data?.lotes.length === 1 && !q.isPlaceholderData) setAberta(q.data.lotes[0].tag); }, [busca, q.data, q.isPlaceholderData]);
  const lote = todos.find((l) => l.tag === aberta) ?? null;
  const abrir = (tag: string) => {
    setAberta(tag);
    if (window.innerWidth < 1024) setTimeout(() => painel.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const preset = (a: string, b: string) => { setDe(a); setAte(b); };
  const verPessoas = hist && porPessoa && !busca;
  const presets: [string, string, string][] = [["Hoje", hoje, hoje], ["Ontem", somaDias(hoje, -1), somaDias(hoje, -1)], ["7 dias", somaDias(hoje, -6), hoje], ["30 dias", somaDias(hoje, -29), hoje]];

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 14, padding: "16px clamp(12px, 2vw, 28px) 40px", background: "var(--pm-bg)", minHeight: "100%", color: "var(--pm-t)" }}>
      <HostDialogosSep />
      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 24px", alignItems: "end" }}>
        <div style={{ flex: "1 1 320px" }}>
          <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>{hist ? "Histórico da separação" : "Monitoramento de hoje"}</h1>
          <p style={{ margin: "2px 0 0", fontSize: 14, color: "var(--pm-t2)" }}>
            {hist ? "Quem imprimiu cada lote, quando, e o que aconteceu com ele." : "O lote aparece aqui sozinho quando é impresso. Não precisa finalizar a TAG."}
          </p>
        </div>
        {q.data && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 20px", fontSize: 14, color: "var(--pm-t2)" }}>
            <span><b style={{ fontSize: 20, color: "var(--pm-t)" }}>{f(q.data.total)}</b> {n(q.data.total) === 1 ? "lote" : "lotes"}</span>
            <span><b style={{ fontSize: 20, color: "var(--pm-t)" }}>{f(q.data.pedidos)}</b> pedidos</span>
            <span><b style={{ fontSize: 20, color: "var(--pm-t)" }}>{f(q.data.unidades)}</b> unidades</span>
          </div>
        )}
      </div>

      {!hist && (
        <div style={{ background: "var(--pm-ams)", borderRadius: 12, padding: "12px 16px", fontSize: 14.5 }}>
          <b style={{ color: "var(--pm-am)" }}>Imprima só o que você consegue embalar até a próxima coleta.</b> Etiqueta impressa conta como pedido embalado, no nome de quem imprimiu.
        </div>
      )}

      {hist && (
        <div role="tablist" style={{ display: "flex", gap: 20, borderBottom: "1px solid var(--pm-b)" }}>
          {([["Lotes", false], ["Por pessoa", true]] as [string, boolean][]).map(([t, v]) => (
            <button key={t} type="button" role="tab" aria-selected={porPessoa === v} onClick={() => { setPorPessoa(v); if (v) { setTexto(""); setBusca(""); } }}
              style={{ minHeight: 42, padding: "0 2px", border: 0, borderBottom: `3px solid ${porPessoa === v ? "var(--pm-a)" : "transparent"}`, background: "transparent", cursor: "pointer", fontSize: 15, fontWeight: 600, color: porPessoa === v ? "var(--pm-t)" : "var(--pm-t2)" }}>{t}</button>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <label style={{ ...campo, flex: "1 1 320px", display: "flex", alignItems: "center", gap: 8 }}>
          <Search size={17} style={{ color: "var(--pm-t2)", flexShrink: 0 }} />
          <input value={texto} onChange={(e) => setTexto(e.target.value)} autoFocus aria-label="Buscar lote"
            onKeyDown={(e) => { if (e.key === "Enter") { setBusca(texto.trim()); e.currentTarget.select(); } }}
            placeholder="Bipe a identificadora ou digite TAG, pedido, SKU ou produto"
            style={{ flex: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", fontSize: 15, color: "inherit" }} />
          {texto && <button type="button" aria-label="Limpar busca" onClick={() => { setTexto(""); setBusca(""); }} style={{ border: 0, background: "transparent", cursor: "pointer", color: "var(--pm-t2)" }}><X size={16} /></button>}
        </label>
        {hist && !busca && (
          <>
            <span style={{ display: "flex", gap: 4 }}>
              {presets.map(([t, a, b]) => { const on = de === a && ate === b; return (
                <button key={t} type="button" onClick={() => preset(a, b)} className={on ? undefined : "pm-hv"} style={{ ...campo, padding: "0 13px", cursor: "pointer", fontWeight: 600, background: on ? "var(--pm-a)" : "var(--pm-s)", color: on ? "var(--pm-oa)" : "var(--pm-t)", borderColor: on ? "var(--pm-a)" : "var(--pm-bc)" }}>{t}</button>
              ); })}
            </span>
            <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 14 }}>
              <input type="date" aria-label="De" value={de} max={ate} onChange={(e) => e.target.value && setDe(e.target.value)} style={campo} /> até
              <input type="date" aria-label="Até" value={ate} min={de} max={hoje} onChange={(e) => e.target.value && setAte(e.target.value)} style={campo} />
            </span>
          </>
        )}
        {!verPessoas && <>
        <select aria-label="Pessoa" value={quem} onChange={(e) => setQuem(e.target.value)} style={campo}>
          <option value="">Todas as pessoas</option>
          {(pessoasQ.data?.pessoas ?? []).map((p) => <option key={p.nome} value={p.nome}>{nomeP(p.nome)} ({f(p.pedidos)} pedidos)</option>)}
          {quem && !(pessoasQ.data?.pessoas ?? []).some((p) => p.nome === quem) && <option value={quem}>{nomeP(quem)}</option>}
        </select>
        <select aria-label="Envio" value={envio} onChange={(e) => setEnvio(e.target.value)} style={campo}>
          <option value="">Todos os envios</option>
          {envios.map((e) => <option key={e} value={e}>{envioSep(e).nome}</option>)}
        </select>
        <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 14, minHeight: 44, cursor: "pointer" }}>
          <input type="checkbox" checked={soPend} onChange={(e) => setSoPend(e.target.checked)} style={{ width: 18, height: 18 }} /> Só com pendência{q.data && n(q.data.pendentes) > 0 ? ` (${f(q.data.pendentes)})` : ""}
        </label>
        </>}
      </div>
      {busca && hist && <p style={{ margin: 0, fontSize: 13.5, color: "var(--pm-t2)" }}>A busca procura nos últimos 4 meses, sem olhar o período escolhido.</p>}
      {busca && !hist && <p style={{ margin: 0, fontSize: 13.5, color: "var(--pm-t2)" }}>A busca também traz lotes de outros dias.</p>}

      {verPessoas ? <PorPessoa de={de} ate={ate} /> : (
      <div className="grid grid-cols-1 lg:grid-cols-2" style={{ gap: 16, alignItems: "start" }}>
        <div style={{ ...cartao, overflow: "hidden", opacity: q.isPlaceholderData ? 0.6 : 1 }}>
          {q.isLoading && <div style={{ padding: 22, display: "flex", gap: 8, color: "var(--pm-t2)" }}><Loader2 size={17} className="animate-spin" /> Lendo os lotes…</div>}
          {q.error && <div style={{ padding: 22, color: "var(--pm-r)" }}>Não consegui ler os lotes: {(q.error as Error).message}</div>}
          {q.data && vis.length === 0 && <div style={{ padding: 26, color: "var(--pm-t2)" }}>{busca ? "Nenhum lote encontrado. Pedido que ainda não foi impresso não tem TAG." : soPend ? "Nenhum lote com pendência." : "Nenhum lote impresso neste período."}</div>}
          {vis.slice(0, limite).map((l, i) => {
            const cu = corUnidades(n(l.un_max)), on = l.tag === aberta, np = n(l.na_fila) > 0 ? nivelPrazo(diasAtePrazo(l.prazo)) : null;
            return (
              <button key={l.tag} type="button" onClick={() => abrir(l.tag)} aria-pressed={on} className={on ? undefined : "pm-linha-hv"}
                style={{ display: "flex", gap: 12, alignItems: "center", width: "100%", textAlign: "left", border: 0, borderTop: i ? "1px solid var(--pm-b)" : 0, padding: "11px 14px", cursor: "pointer", color: "inherit", background: on ? "var(--pm-as)" : "transparent" }}>
                <FotoL url={l.foto} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "flex", flexWrap: "wrap", gap: "2px 9px", alignItems: "baseline" }}>
                    <b style={{ ...MONO, fontSize: 16 }}>{l.tag}</b>
                    <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>{l.data === hoje ? "" : `${dm(l.data)} `}{hm(l.hora)}</span>
                    <span style={{ fontSize: 13, fontWeight: 700, color: envioSep(l.tipo_envio).cor }}>{envioSep(l.tipo_envio).curto}</span>
                  </span>
                  <span style={{ display: "block", fontSize: 14.5, fontWeight: 600, lineHeight: 1.3 }}>{l.nome ?? "—"}</span>
                  <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>
                    {pl(l.pedidos, "pedido", "pedidos")} · {!l.multi && n(l.un_max) === n(l.un_min) && <b style={{ background: cu.bg, color: cu.fg, borderRadius: 6, padding: "1px 7px" }}>{f(l.un_max)} un cada</b>}{" "}
                    {l.multi || n(l.un_max) !== n(l.un_min) ? `${f(l.unidades)} un ` : ""}· {nomeP(l.quem)}
                  </span>
                </span>
                <span style={{ display: "grid", gap: 4, justifyItems: "end" }}>
                  {seloDoLote(l)}
                  {(np === "vencido" || np === "hoje" || np === "amanha") && l.prazo && <span style={{ fontSize: 12.5, fontWeight: 600, color: np === "amanha" ? "var(--pm-am)" : "var(--pm-r)" }}>{np === "vencido" ? "venceu" : np === "hoje" ? "vence hoje" : "amanhã"} {fmtPrazoData(l.prazo)}</span>}
                </span>
              </button>
            );
          })}
          {vis.length > limite && <button type="button" onClick={() => setLimite((x) => x + 60)} className="pm-hv" style={{ width: "100%", minHeight: 46, border: 0, borderTop: "1px solid var(--pm-b)", background: "transparent", cursor: "pointer", fontWeight: 600, color: "var(--pm-at)" }}>Mostrar mais ({f(vis.length - limite)})</button>}
          {q.data && n(q.data.total) > todos.length && <div style={{ padding: "10px 14px", borderTop: "1px solid var(--pm-b)", fontSize: 13, color: "var(--pm-t2)" }}>A lista traz os {f(todos.length)} lotes mais recentes de {f(q.data.total)}. Use a busca ou um período menor para os outros.</div>}
        </div>
        <div ref={painel} style={{ position: "sticky", top: "calc(var(--topo, 69px) + 12px)", maxHeight: "calc(100vh - var(--topo, 69px) - 24px)", overflowY: "auto", borderRadius: 14, scrollMarginTop: "calc(var(--topo, 69px) + 12px)" }}>
          {lote ? <LoteAberto key={lote.tag} lote={lote} onFechar={() => setAberta(null)} /> : (
            <div className="hidden lg:block" style={{ ...cartao, padding: 26, color: "var(--pm-t2)", fontSize: 14.5 }}>Escolha um lote para ver os pedidos, reimprimir ou conferir o que aconteceu.</div>
          )}
        </div>
      </div>
      )}
    </div>
  );
}

/** Mostra a tela nova só quando as funções do banco existem; antes disso (ou se elas saírem), a anterior. */
export function LotesOuAnterior({ modo, anterior }: { modo: Modo; anterior: ReactNode }) {
  const q = useQuery({
    queryKey: ["sep-lotes", "existe"], staleTime: 10 * 60_000, retry: 1,
    queryFn: async () => {
      try { await rpc("separacao_voltar_ligado", {}); return true; }
      catch (e) { if ((e as { code?: string }).code === "PGRST202") return false; throw e; }
    },
  });
  if (q.isLoading) return <div style={{ padding: 24 }}><Loader2 className="animate-spin" size={18} /></div>;
  return q.data ? <LotesSeparacao modo={modo} /> : <>{anterior}</>;
}
