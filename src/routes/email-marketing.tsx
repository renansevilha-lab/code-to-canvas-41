// E-mail marketing da loja Bumi: escreve, vê a prévia, manda teste e envia pelo Resend (edge fn bumi-email, docs/bumi-email.sql).
// O e-mail é montado pela edge function; a tela só guarda os campos. Recebe quem está na view_b2c_email_marketing
// (Clientes B2C › Recebem promoção). Enviar é só para administrador e a quantidade confirmada precisa bater com a lista.
// Automáticos (gatilho preenchido) saem sozinhos pela fila do banco; aqui se escreve, testa, liga e desliga.
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Copy, Monitor, Plus, Power, RefreshCw, Send, Smartphone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { dataHoraBR } from "@/lib/fiscal";
import { cn } from "@/lib/utils";

type Ponto = { titulo: string; texto: string };
interface Conteudo {
  assunto: string; previa: string; arte: string; titulo: string; texto: string;
  pontos_titulo: string; pontos: Ponto[]; fecho: string; botao_texto: string; botao_link: string;
}
interface Campanha {
  slug: string; nome: string; assunto: string; conteudo: Conteudo | null; situacao: "rascunho" | "conferir" | "enviada" | "ligada" | "desligada"; no_resend: boolean;
  criado_em: string; atualizado_em: string; enviado_em: string | null; enviados: number | null; enviado_por: string | null;
  gatilho: string | null; fila?: { enviados: number; na_fila: number; com_erro: number; ultimo_envio: string | null } | null;
}
interface Painel {
  aviso: string | null; recebem: number; com_nome: number; clientes: number; sem_nome_texto: string; admin: boolean; meu_email: string; campanhas: Campanha[];
}
const VAZIO: Conteudo = {
  assunto: "", previa: "", arte: "cachorro", titulo: "", texto: "Olá, {nome}!\n\n", pontos_titulo: "", pontos: [], fecho: "",
  botao_texto: "Conhecer a Bumi", botao_link: "https://www.bumipet.com.br/",
};
const ARTES = [{ id: "cachorro", nome: "Cachorro" }, { id: "gato", nome: "Gato" }, { id: "", nome: "Só o logo" }];
const SITUACAO = {
  rascunho: { texto: "Rascunho", cor: "#6B7280", dica: "Ainda não foi enviada" },
  conferir: { texto: "Conferindo o envio", cor: "#D97706", dica: "O Resend ainda não confirmou. Atualize em alguns minutos; não envie outra igual." },
  enviada: { texto: "Enviada", cor: "#16A34A", dica: "Já foi para os clientes" },
  ligada: { texto: "Ligado", cor: "#16A34A", dica: "Sai sozinho quando o gatilho acontece" },
  desligada: { texto: "Desligado", cor: "#6B7280", dica: "Não sai para ninguém" },
} as const;
const GATILHO: Record<string, { quando: string; quem: string; sai?: string; antigos?: string }> = {
  b2b_cadastro: { quando: "Cadastro novo no catálogo de atacado", quem: "quem se cadastrar no catálogo de atacado" },
  cashback_compra: {
    quando: "Entrega da 1ª compra no site (ou 10 dias após o pagamento)", quem: "quem fizer a primeira compra no site",
    sai: "Sai sozinho após a entrega da 1ª compra no site, ou 10 dias após o pagamento. {valor}, {cupom} e {validade} são preenchidos com os dados de cada cliente.",
    antigos: "Vale para compras pagas a partir de 30/12/2026.",
  },
};
const caixa = { width: "100%", minHeight: 34, padding: "6px 10px", border: "1px solid var(--pm-bc)", borderRadius: 8, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" } as const;
const pessoas = (n: number) => `${n} cliente${n === 1 ? "" : "s"}`;

async function chamar<T>(modulo: string, corpo: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabaseExternal.functions.invoke("bumi-email", { body: { modulo, ...corpo } });
  if (error) {
    let msg = "Não foi possível falar com o sistema de e-mail.";
    try { const j = await (error as { context?: Response }).context?.json(); msg = j?.erro ?? msg; } catch { /* mantém */ }
    throw new Error(msg);
  }
  if (!data?.ok) throw new Error(data?.erro ?? "Resposta inesperada do sistema de e-mail.");
  return data as T;
}

export const Route = createFileRoute("/email-marketing")({
  validateSearch: (s: Record<string, unknown>): { c?: string } => ({ c: typeof s.c === "string" && s.c ? s.c : undefined }),
  component: EmailMarketing,
});

function EmailMarketing() {
  const { c: slug } = Route.useSearch();
  const navigate = useNavigate({ from: "/email-marketing" });
  const abrir = (c?: string) => void navigate({ search: { c } });
  const q = useQuery({ queryKey: ["email-marketing"], queryFn: () => chamar<Painel>("painel"), retry: false, refetchOnWindowFocus: false });
  const p = q.data;
  const atual = p?.campanhas.find((x) => x.slug === slug);
  const comuns = p?.campanhas.filter((x) => !x.gatilho) ?? [];
  const automaticos = p?.campanhas.filter((x) => x.gatilho) ?? [];

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      {p?.aviso && <div className="gz-nota" role="status" style={{ color: "#D97706" }}>{p.aviso}</div>}
      {q.isLoading ? <div className="gz-nota py-6">Carregando as campanhas…</div>
        : !p ? <div className="gz-nota py-6" style={{ color: "#DC2626" }}>{(q.error as Error)?.message}</div>
        : slug ? (
          slug === "nova" || atual
            ? <Editor key={slug} campanha={atual} p={p} abrir={abrir} />
            : <div className="gz-nota py-6">Campanha não encontrada. <button type="button" className="gz-link" onClick={() => abrir()}>Voltar para a lista</button></div>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <span className="gz-nota">
                Hoje {p.recebem === 1 ? "recebe" : "recebem"} <Link className="gz-link" to="/clientes-b2c" search={{ filtro: "promocao" }}>{pessoas(p.recebem)}</Link> de {p.clientes}: só quem aceitou receber novidades. Quem se descadastra sai sozinho.
              </span>
              <span className="flex items-center gap-2">
                <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar</button>
                <button type="button" className="gz-btn gz-btn--primary" onClick={() => abrir("nova")}><Plus className="h-4 w-4" /> Nova campanha</button>
              </span>
            </div>
            {!!automaticos.length && (
              <section className="flex flex-col gap-2">
                <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>Automáticos</h2>
                <div className="overflow-x-auto">
                  <table className="gz-table" style={{ minWidth: 680 }}>
                    <thead><tr><th>E-mail</th><th>Situação</th><th>Quando sai</th><th className="r">Enviado para</th></tr></thead>
                    <tbody>
                      {automaticos.map((c) => (
                        <tr key={c.slug}>
                          <td><button type="button" className="gz-link" style={{ fontWeight: 600, textAlign: "left" }} onClick={() => abrir(c.slug)}>{c.nome}</button><div className="gz-nota">{c.assunto || "Sem assunto"}</div></td>
                          <td><Situacao s={c.situacao} /></td>
                          <td>{GATILHO[c.gatilho!]?.quando}{c.fila?.ultimo_envio && <div className="gz-nota">último em {dataHoraBR(c.fila.ultimo_envio)}</div>}</td>
                          <td className="r">{c.fila?.enviados ? pessoas(c.fila.enviados) : <span className="gz-nota">—</span>}
                            {!!c.fila?.na_fila && <div className="gz-nota">{c.fila.na_fila} na fila</div>}
                            {!!c.fila?.com_erro && <div className="gz-nota" style={{ color: "#DC2626" }}>{c.fila.com_erro} não {c.fila.com_erro === 1 ? "saiu" : "saíram"}</div>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {!!automaticos.length && <h2 style={{ fontSize: 16, fontWeight: 600, margin: "4px 0 -12px" }}>Campanhas</h2>}
            {!comuns.length ? <div className="gz-nota py-6">Nenhuma campanha ainda.</div> : (
              <div className="overflow-x-auto">
                <table className="gz-table" style={{ minWidth: 680 }}>
                  <thead><tr><th>Campanha</th><th>Situação</th><th>Última mudança</th><th className="r">Enviada para</th></tr></thead>
                  <tbody>
                    {comuns.map((c) => (
                      <tr key={c.slug}>
                        <td><button type="button" className="gz-link" style={{ fontWeight: 600, textAlign: "left" }} onClick={() => abrir(c.slug)}>{c.nome}</button><div className="gz-nota">{c.assunto || "Sem assunto"}</div></td>
                        <td><Situacao s={c.situacao} /></td>
                        <td>{dataHoraBR(c.enviado_em ?? c.atualizado_em)}{c.enviado_em && c.enviado_por && <div className="gz-nota">enviada por {c.enviado_por}</div>}</td>
                        <td className="r">{c.enviados != null ? pessoas(c.enviados) : <span className="gz-nota">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <Atividade />
          </>
        )}
    </div>
  );
}

interface Atividades {
  aviso: string | null; linhas: { email: string; para: string; em: string; situacao: string }[];
  lojistas: { receberam: number; voltaram: number; abriram: number; clicaram: number; lista: { para: string; passo: number; em: string; clicou: boolean; visto: string }[] }; cashback_parado: { numero: number; motivo: string | null }[];
}
const EVENTO: Record<string, { texto: string; cor: string }> = {
  sent: { texto: "Enviado", cor: "#6B7280" }, delivery_delayed: { texto: "Entrega atrasada", cor: "#D97706" }, delivered: { texto: "Entregue", cor: "#2563EB" },
  opened: { texto: "Aberto", cor: "#16A34A" }, clicked: { texto: "Clicou no link", cor: "#16A34A" }, bounced: { texto: "Voltou", cor: "#DC2626" },
  complained: { texto: "Marcou como spam", cor: "#DC2626" }, failed: { texto: "Falhou", cor: "#DC2626" }, suppressed: { texto: "Bloqueado", cor: "#DC2626" },
};
function Atividade() {
  const q = useQuery({ queryKey: ["email-marketing-atividade"], queryFn: () => chamar<Atividades>("atividade"), retry: false, refetchOnWindowFocus: false });
  const a = q.data;
  const loj = a?.lojistas;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>Aberturas e cliques</h2>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar</button>
      </div>
      <div className="gz-nota">E-mails dos últimos 60 dias que saem um por um. A abertura é um indício: alguns aplicativos abrem o e-mail sozinhos e outros escondem a abertura. O clique é mais confiável.</div>
      {a?.aviso && <div className="gz-nota" role="status" style={{ color: "#D97706" }}>{a.aviso}</div>}
      {!!a?.cashback_parado.length && <div className="gz-nota" role="status" style={{ color: "#DC2626" }}>Cashback que não saiu: {a.cashback_parado.map((x) => `pedido ${x.numero} (${x.motivo ?? "sem motivo"})`).join("; ")}.</div>}
      {q.isLoading ? <div className="gz-nota py-4">Consultando o Resend…</div>
        : q.error ? <div className="gz-nota py-4" style={{ color: "#DC2626" }}>{(q.error as Error).message}</div>
        : !a?.linhas.length ? <div className="gz-nota py-4">Nenhum e-mail nos últimos 60 dias.</div> : (
          <div className="overflow-x-auto">
            <table className="gz-table" style={{ minWidth: 680 }}>
              <thead><tr><th>E-mail</th><th>Para</th><th>Enviado em</th><th>Situação</th></tr></thead>
              <tbody>{a.linhas.map((x, i) => (
                <tr key={i}><td>{x.email}</td><td>{x.para}</td><td>{dataHoraBR(x.em)}</td>
                  <td><span className="gz-status"><i style={{ background: EVENTO[x.situacao]?.cor ?? "#6B7280" }} />{EVENTO[x.situacao]?.texto ?? x.situacao}</span></td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      {!!loj?.receberam && (
        <>
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: "12px 0 0" }}>Campanha para lojistas</h3>
          <div className="gz-nota">Enviado para {loj.receberam} · abriram {loj.abriram} · clicaram {loj.clicaram} · voltaram {loj.voltaram}. Atualiza sozinho a cada 3 horas.</div>
          {!loj.lista.length ? <div className="gz-nota py-4">Nenhuma abertura registrada até agora.</div> : (
            <div className="overflow-x-auto">
              <table className="gz-table" style={{ minWidth: 680 }}>
                <thead><tr><th>Lojista</th><th>Último e-mail</th><th>Visto em</th><th>Situação</th></tr></thead>
                <tbody>{loj.lista.map((x, i) => (
                  <tr key={i}><td>{x.para}</td><td>{x.passo} de 3, {dataHoraBR(x.em)}</td><td>{dataHoraBR(x.visto)}</td>
                    <td><span className="gz-status"><i style={{ background: "#16A34A" }} />{x.clicou ? "Clicou no link" : "Aberto"}</span></td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Situacao({ s }: { s: Campanha["situacao"] }) {
  return <span className="gz-status" title={SITUACAO[s].dica}><i style={{ background: SITUACAO[s].cor }} />{SITUACAO[s].texto}</span>;
}

function Campo({ rotulo, dica, children }: { rotulo: string; dica?: string; children: React.ReactNode }) {
  return <label className="flex flex-col gap-1"><span style={{ fontWeight: 500 }}>{rotulo}</span>{children}{dica && <span className="gz-nota">{dica}</span>}</label>;
}

function Editor({ campanha, p, abrir }: { campanha?: Campanha; p: Painel; abrir: (c?: string) => void }) {
  const qc = useQueryClient();
  const salvo = useMemo(() => ({ nome: campanha?.nome ?? "", c: { ...VAZIO, ...(campanha?.conteudo ?? {}) } }), [campanha]);
  const [nome, setNome] = useState(salvo.nome);
  const [c, setC] = useState<Conteudo>(salvo.c);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [confirmar, setConfirmar] = useState<{ nome: string | null; email: string }[] | null>(null);
  const [excluindo, setExcluindo] = useState(false);
  const auto = campanha?.gatilho ? GATILHO[campanha.gatilho] : undefined;
  const ligado = campanha?.situacao === "ligada";
  const [virando, setVirando] = useState(false);
  const travada = !!campanha && !campanha.gatilho && (campanha.situacao !== "rascunho" || campanha.no_resend);
  const mudou = nome !== salvo.nome || JSON.stringify(c) !== JSON.stringify(salvo.c);
  const set = (d: Partial<Conteudo>) => setC((a) => ({ ...a, ...d }));
  const setPonto = (i: number, d: Partial<Ponto>) => set({ pontos: c.pontos.map((x, j) => (j === i ? { ...x, ...d } : x)) });

  useEffect(() => { // fechar a aba com texto não salvo pede confirmação
    if (!mudou || travada) return;
    const f = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", f);
    return () => window.removeEventListener("beforeunload", f);
  }, [mudou, travada]);

  async function fazer(qual: string, f: () => Promise<void>) {
    setOcupado(qual);
    try { await f(); } catch (e) { toast.error((e as Error).message); } finally { setOcupado(null); }
  }
  const recarregar = () => qc.invalidateQueries({ queryKey: ["email-marketing"] });
  const salvar = () => fazer("salvar", async () => {
    const r = await chamar<{ slug: string }>("salvar", { slug: campanha?.slug, nome, conteudo: c });
    await recarregar();
    // a função apara espaços e tira destaque vazio: a tela fica com o que foi gravado
    const gravada = qc.getQueryData<Painel>(["email-marketing"])?.campanhas.find((x) => x.slug === r.slug);
    if (campanha && gravada) { setNome(gravada.nome); setC({ ...VAZIO, ...(gravada.conteudo ?? {}) }); }
    toast.success("Campanha salva.");
    if (!campanha) abrir(r.slug);
  });
  const teste = () => fazer("teste", async () => {
    const r = await chamar<{ para: string }>("teste", { slug: campanha!.slug });
    toast.success(`Teste enviado para ${r.para}.`);
  });
  const conferirLista = () => fazer("lista", async () => {
    setConfirmar((await chamar<{ clientes: { nome: string | null; email: string }[] }>("destinatarios")).clientes);
  });
  const enviar = () => fazer("enviar", async () => {
    try {
      const r = await chamar<{ enviados: number }>("enviar", { slug: campanha!.slug, esperado: confirmar!.length });
      toast.success(`Campanha enviada para ${pessoas(r.enviados)}.`);
    } finally { setConfirmar(null); await recarregar(); }
  });
  const duplicar = () => fazer("duplicar", async () => {
    const r = await chamar<{ slug: string }>("duplicar", { slug: campanha!.slug });
    await recarregar();
    toast.success("Cópia criada.");
    abrir(r.slug);
  });
  const excluir = () => fazer("excluir", async () => {
    await chamar("excluir", { slug: campanha!.slug });
    abrir();
    await recarregar();
    toast.success("Campanha excluída.");
  });
  const virar = () => fazer("ligar", async () => {
    try {
      await chamar("ligar", { slug: campanha!.slug, ligar: !ligado });
      toast.success(ligado ? "E-mail automático desligado." : "E-mail automático ligado.");
    } finally { setVirando(false); await recarregar(); }
  });
  const antesSalve = mudou && !travada ? "Salve antes" : undefined;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="gz-btn gz-btn--text" onClick={() => { if (!mudou || travada || window.confirm("Sair sem salvar as mudanças?")) abrir(); }}><ArrowLeft className="h-4 w-4" /> Campanhas</button>
        {campanha && <Situacao s={campanha.situacao} />}
        {campanha?.enviado_em && <span className="gz-nota">{dataHoraBR(campanha.enviado_em)}{campanha.enviados != null && `, para ${pessoas(campanha.enviados)}`}</span>}
        <span style={{ flex: 1 }} />
        {campanha && !travada && !auto && <button type="button" className="gz-btn gz-btn--text" disabled={!!ocupado} onClick={() => setExcluindo(true)}><Trash2 className="h-4 w-4" /> Excluir</button>}
        {campanha && !auto && <button type="button" className="gz-btn gz-btn--text" disabled={!!ocupado || !!antesSalve} title={antesSalve} onClick={() => void duplicar()}><Copy className="h-4 w-4" /> Duplicar</button>}
        {campanha && <button type="button" className="gz-btn gz-btn--outline" disabled={!!ocupado || !!antesSalve} title={antesSalve ?? `Vai só para ${p.meu_email}`} onClick={() => void teste()}>{ocupado === "teste" ? "Enviando…" : "Mandar teste para mim"}</button>}
        {!travada && <button type="button" className={cn("gz-btn", mudou || !campanha ? "gz-btn--primary" : "gz-btn--outline")} disabled={!!ocupado || !mudou || !nome.trim()} title={nome.trim() ? undefined : "Dê um nome para a campanha"} onClick={() => void salvar()}>{ocupado === "salvar" ? "Salvando…" : mudou || !campanha ? "Salvar" : "Salva"}</button>}
        {campanha?.situacao === "rascunho" && p.admin && <button type="button" className="gz-btn gz-btn--primary" disabled={!!ocupado || !!antesSalve || !p.recebem} title={antesSalve ?? (p.recebem ? undefined : "Ninguém aceitou receber ainda")} onClick={() => void conferirLista()}><Send className="h-4 w-4" /> Enviar para {pessoas(p.recebem)}</button>}
        {auto && p.admin && <button type="button" className={cn("gz-btn", ligado ? "gz-btn--outline" : "gz-btn--primary")} disabled={!!ocupado || !!antesSalve} title={antesSalve} onClick={() => setVirando(true)}><Power className="h-4 w-4" /> {ligado ? "Desligar" : "Ligar"}</button>}
      </div>
      {auto && <div className="gz-nota">{auto.sai ?? `Sai sozinho em até 2 minutos para ${auto.quem}, uma vez por e-mail.`}{ligado && " Mudou o texto? Vale para os próximos assim que salvar."}</div>}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <fieldset disabled={travada || ocupado === "salvar"} className="flex flex-col gap-4" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          {travada && <span className="gz-nota">Campanha enviada não muda. Para fazer outra parecida, use Duplicar.</span>}
          <Campo rotulo={auto ? "Nome" : "Nome da campanha"} dica="Só a equipe vê."><input style={caixa} value={nome} maxLength={80} onChange={(e) => setNome(e.target.value)} /></Campo>
          <Campo rotulo="Assunto"><input style={caixa} value={c.assunto} maxLength={120} onChange={(e) => set({ assunto: e.target.value })} /></Campo>
          <Campo rotulo="Frase de prévia" dica="Aparece ao lado do assunto na caixa de entrada."><input style={caixa} value={c.previa} maxLength={160} onChange={(e) => set({ previa: e.target.value })} /></Campo>
          <div className="flex flex-col gap-1" role="group" aria-label="Imagem do topo">
            <span style={{ fontWeight: 500 }}>Imagem do topo</span>
            <span className="flex flex-wrap gap-2">{ARTES.map((a) => <button key={a.id} type="button" className="gz-chip" data-on={c.arte === a.id} aria-pressed={c.arte === a.id} onClick={() => set({ arte: a.id })}>{a.nome}</button>)}</span>
          </div>
          <Campo rotulo="Título"><input style={caixa} value={c.titulo} maxLength={120} onChange={(e) => set({ titulo: e.target.value })} /></Campo>
          <Campo rotulo="Texto" dica={`Linha em branco separa parágrafos. **Assim** fica em negrito. {nome} vira o primeiro nome do cliente, ou "${p.sem_nome_texto}" quando ele não informou.`}>
            <textarea style={caixa} rows={9} value={c.texto} maxLength={4000} onChange={(e) => set({ texto: e.target.value })} />
          </Campo>
          <Campo rotulo="Título dos destaques" dica="Os destaques são os quadros coloridos, até três. Sem nenhum, a parte some do e-mail."><input style={caixa} value={c.pontos_titulo} maxLength={80} onChange={(e) => set({ pontos_titulo: e.target.value })} /></Campo>
          {c.pontos.map((x, i) => (
            <div key={i} className="flex gap-2">
              <div className="flex flex-col gap-2" style={{ flex: 1 }}>
                <input style={{ ...caixa, fontWeight: 600 }} aria-label={`Título do destaque ${i + 1}`} placeholder={`Destaque ${i + 1}`} value={x.titulo} maxLength={80} onChange={(e) => setPonto(i, { titulo: e.target.value })} />
                <textarea style={caixa} rows={2} aria-label={`Texto do destaque ${i + 1}`} value={x.texto} maxLength={300} onChange={(e) => setPonto(i, { texto: e.target.value })} />
              </div>
              <button type="button" className="gz-btn gz-btn--text" aria-label={`Tirar o destaque ${i + 1}`} onClick={() => set({ pontos: c.pontos.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          {c.pontos.length < 3 && <div><button type="button" className="gz-btn gz-btn--outline" onClick={() => set({ pontos: [...c.pontos, { titulo: "", texto: "" }] })}><Plus className="h-4 w-4" /> Destaque</button></div>}
          <Campo rotulo="Texto final"><textarea style={caixa} rows={4} value={c.fecho} maxLength={1000} onChange={(e) => set({ fecho: e.target.value })} /></Campo>
          <div className="grid gap-4 sm:grid-cols-[1fr_1.6fr]">
            <Campo rotulo="Botão"><input style={caixa} value={c.botao_texto} maxLength={40} onChange={(e) => set({ botao_texto: e.target.value })} /></Campo>
            <Campo rotulo="Link do botão"><input style={caixa} type="url" value={c.botao_link} maxLength={400} onChange={(e) => set({ botao_link: e.target.value })} /></Campo>
          </div>
        </fieldset>
        <Previa c={c} gatilho={campanha?.gatilho ?? null} />
      </div>

      <AlertDialog open={!!confirmar} onOpenChange={(o) => { if (!o && ocupado !== "enviar") setConfirmar(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Enviar “{campanha?.assunto}” para {pessoas(confirmar?.length ?? 0)}?</AlertDialogTitle>
            <AlertDialogDescription>O envio começa na hora e não dá para desfazer. As respostas chegam no e-mail do Renan.</AlertDialogDescription>
          </AlertDialogHeader>
          <ul style={{ maxHeight: 220, overflowY: "auto", fontSize: 14, margin: 0, padding: 0, listStyle: "none" }}>
            {confirmar?.map((x) => <li key={x.email} style={{ padding: "4px 0" }}>{x.nome ? `${x.nome}, ` : ""}{x.email}</li>)}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado === "enviar"}>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={ocupado === "enviar" || !confirmar?.length} onClick={(e) => { e.preventDefault(); void enviar(); }}>{ocupado === "enviar" ? "Enviando…" : "Enviar agora"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={virando} onOpenChange={(o) => { if (ocupado !== "ligar") setVirando(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{ligado ? "Desligar" : "Ligar"} “{campanha?.nome}”?</AlertDialogTitle>
            <AlertDialogDescription>{ligado ? "Ninguém mais recebe este e-mail até você ligar de novo." : `A partir de agora, ${auto?.quem} recebe este e-mail. ${auto?.antigos ?? "Quem já estava cadastrado não recebe."} As respostas chegam no e-mail do Renan.`}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ocupado === "ligar"}>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={ocupado === "ligar"} onClick={(e) => { e.preventDefault(); void virar(); }}>{ligado ? "Desligar" : "Ligar"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={excluindo} onOpenChange={setExcluindo}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Excluir “{campanha?.nome}”?</AlertDialogTitle><AlertDialogDescription>O texto se perde. Nada foi enviado aos clientes.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>Cancelar</AlertDialogCancel><AlertDialogAction onClick={() => void excluir()}>Excluir</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** E-mail como o cliente vê, montado pela edge function com o que está digitado (salvo ou não). */
function Previa({ c, gatilho }: { c: Conteudo; gatilho: string | null }) {
  const [celular, setCelular] = useState(false);
  const [semNome, setSemNome] = useState(false);
  const [alvo, setAlvo] = useState(c);
  useEffect(() => { const t = setTimeout(() => setAlvo(c), 600); return () => clearTimeout(t); }, [c]);
  const q = useQuery({
    queryKey: ["email-marketing-previa", alvo, semNome, gatilho], queryFn: () => chamar<{ html: string }>("previa", { conteudo: alvo, sem_nome: semNome, gatilho }),
    retry: false, staleTime: Infinity, gcTime: 60_000, refetchOnWindowFocus: false, placeholderData: (a) => a,
  });
  return (
    <div className="flex flex-col gap-2 lg:sticky" style={{ top: "calc(var(--topo, 0px) + 12px)", alignSelf: "start", minWidth: 0 }}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="gz-chip" data-on={!celular} aria-pressed={!celular} onClick={() => setCelular(false)}><Monitor className="h-4 w-4" /> Computador</button>
        <button type="button" className="gz-chip" data-on={celular} aria-pressed={celular} onClick={() => setCelular(true)}><Smartphone className="h-4 w-4" /> Celular</button>
        <button type="button" className="gz-chip" data-on={semNome} aria-pressed={semNome} onClick={() => setSemNome((v) => !v)}>Cliente sem nome</button>
        {q.isFetching && <span className="gz-nota">atualizando…</span>}
      </div>
      {q.error && <span className="gz-nota" role="alert" style={{ color: "#DC2626" }}>{(q.error as Error).message}</span>}
      <iframe title="Prévia do e-mail" sandbox="" srcDoc={q.data?.html ?? ""} style={{ width: celular ? 375 : "100%", maxWidth: "100%", height: "min(78vh, 900px)", border: "1px solid var(--pm-b)", borderRadius: 8, background: "#F1E5CA", margin: "0 auto" }} />
    </div>
  );
}
