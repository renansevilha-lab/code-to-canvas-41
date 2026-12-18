// Clientes B2B: uma linha por cliente de atacado/revenda (docs/clientes-b2b.sql). Quem se cadastra, chama no WhatsApp ou
// pede no catálogo (catalogo.bumipet.com.br) entra sozinho; a equipe completa os dados, move a etapa do funil e cadastra à
// mão quem chegou por outro caminho. O histórico junta os pedidos do catálogo e as compras no Tiny pelo CNPJ.
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, MessageCircle, Plus, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { fmtCnpjB2B, fmtWhats } from "@/components/pedidos-b2b/pedidoVenda";
import { formatBRL } from "@/lib/format";
import { dataHoraBR } from "@/lib/fiscal";
import { cn } from "@/lib/utils";

type Etapa = "interessado" | "negociando" | "cliente" | "inativo" | "perdido";
type Aba = "todos" | Etapa;
const ETAPAS: Etapa[] = ["interessado", "negociando", "cliente", "inativo", "perdido"];
const ABAS: Aba[] = ["todos", ...ETAPAS];
const ROTULO: Record<Etapa, { um: string; varios: string; cor: string; dica: string }> = {
  interessado: { um: "Interessado", varios: "Interessados", cor: "#D97706", dica: "Cadastrou-se ou chamou, ainda não pediu" },
  negociando: { um: "Negociando", varios: "Negociando", cor: "#2563EB", dica: "Mandou pedido ou está em conversa" },
  cliente: { um: "Cliente", varios: "Clientes", cor: "#16A34A", dica: "Já comprou (pedido confirmado ou enviado)" },
  inativo: { um: "Inativo", varios: "Inativos", cor: "#6B7280", dica: "Comprava e parou" },
  perdido: { um: "Perdido", varios: "Perdidos", cor: "#DC2626", dica: "Desistiu ou não é o perfil" },
};
const ORIGEM: Record<string, string> = { catalogo: "cadastro no catálogo", whatsapp: "WhatsApp do catálogo", manual: "cadastrado à mão" };
const TABELAS: Record<string, string> = { lojas: "Lojas", "7t": "7 toneladas", "14t": "14 toneladas" };
const INATIVO_DIAS = 90;

interface ClienteB2B {
  id: string; nome: string; loja: string | null; razao_social: string | null; cnpj: string | null; email: string | null;
  whatsapp: string | null; cidade: string | null; uf: string | null; tabela_id: string | null; etapa: Etapa; origem: string;
  lojista: boolean | null; cadastro_id: string | null; email_descadastrado_em: string | null; observacoes: string | null;
  criado_em: string; atualizado_em: string; atualizado_por: string | null;
  pedidos_catalogo?: number; total_catalogo?: number; ultimo_catalogo?: string | null;
  pedidos_tiny?: number; total_tiny?: number; ultimo_tiny?: string | null; ultimo_pedido?: string | null; acessos_catalogo?: number | null;
}

export const Route = createFileRoute("/clientes-b2b")({
  validateSearch: (s: Record<string, unknown>): { etapa?: Aba } => ({
    etapa: ABAS.includes(s.etapa as Aba) && s.etapa !== "todos" ? (s.etapa as Aba) : undefined,
  }),
  component: ClientesB2B,
});

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const so = (v: string, re: RegExp) => v.replace(re, "");
const diasDesde = (iso?: string | null) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000) : null);
const caixa = { width: "100%", minHeight: 34, padding: "6px 10px", border: "1px solid var(--pm-bc)", borderRadius: 8, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" } as const;

function ClientesB2B() {
  const { etapa = "todos" } = Route.useSearch();
  const navigate = useNavigate({ from: "/clientes-b2b" });
  const [busca, setBusca] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);
  const [novo, setNovo] = useState(false);

  const q = useQuery({
    queryKey: ["clientes-b2b"],
    queryFn: async () => {
      // a view traz o histórico de pedidos; se ainda não existir, mostra só o cadastro
      const v = await supabaseExternal.from("view_b2b_clientes").select("*").order("criado_em", { ascending: false }).limit(2000);
      if (!v.error) return (v.data ?? []) as ClienteB2B[];
      const t = await supabaseExternal.from("b2b_clientes").select("*").order("criado_em", { ascending: false }).limit(2000);
      if (t.error) throw t.error;
      return (t.data ?? []) as ClienteB2B[];
    },
    refetchInterval: 300_000,
    retry: false,
  });
  const todos = q.data ?? [];
  const t = semAcento(busca.trim());
  const achados = useMemo(() => todos.filter((c) => !t || semAcento([c.nome, c.loja, c.razao_social, c.cnpj, c.email, c.whatsapp, c.cidade, c.uf].filter(Boolean).join(" ")).includes(t)), [todos, t]);
  const nDe = (a: Aba) => (a === "todos" ? achados.length : achados.filter((c) => c.etapa === a).length);
  const linhas = etapa === "todos" ? achados : achados.filter((c) => c.etapa === etapa);
  const parados = todos.filter((c) => c.etapa === "cliente" && (diasDesde(c.ultimo_pedido) ?? 0) > INATIVO_DIAS).length;

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota">Lojistas e revendas. Quem se cadastra ou pede no <a className="gz-link" href="https://catalogo.bumipet.com.br" target="_blank" rel="noopener noreferrer">catálogo de atacado</a> entra sozinho.</span>
        <div className="flex items-center gap-2">
          <button type="button" className="gz-btn gz-btn--primary" onClick={() => setNovo(!novo)}><Plus className="h-4 w-4" />Novo cliente</button>
          <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar
          </button>
        </div>
      </div>
      {novo && <NovoCliente onFim={() => setNovo(false)} />}
      <label className="gz-search">
        <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Pesquise por nome, loja, CNPJ, e-mail, WhatsApp ou cidade" aria-label="Pesquisar clientes" />
      </label>
      <div className="gz-tabs" role="tablist">
        {ABAS.map((a) => (
          <button key={a} type="button" role="tab" aria-selected={etapa === a} className="gz-tab" data-on={etapa === a} title={a === "todos" ? undefined : ROTULO[a].dica}
            onClick={() => navigate({ search: { etapa: a === "todos" ? undefined : a }, replace: true, resetScroll: false })}>
            <small>{a === "todos" ? "Todos" : ROTULO[a].varios}</small><b>{q.isLoading ? "…" : nDe(a)}</b>
          </button>
        ))}
      </div>
      {parados > 0 && <span className="gz-nota" style={{ color: "#B45309" }}>{parados} cliente{parados === 1 ? "" : "s"} sem comprar há mais de {INATIVO_DIAS} dias.</span>}

      {q.isLoading ? <div className="gz-nota py-6">Carregando os clientes…</div>
        : q.error ? <div className="gz-nota py-6" style={{ color: "#DC2626" }}>Não foi possível ler os clientes: {String((q.error as Error).message)}</div>
        : !linhas.length ? <div className="gz-nota py-6">{todos.length ? "Nenhum cliente com esse filtro." : "Nenhum cliente ainda."}</div>
        : (
          <div className="overflow-x-auto">
            <table className="gz-table" style={{ minWidth: 900 }}>
              <thead><tr><th style={{ width: 28 }} /><th>Cliente</th><th>Contato</th><th>Cidade</th><th className="r">Pedidos</th><th className="r">Comprou</th><th>Último pedido</th><th>Etapa</th></tr></thead>
              <tbody>
                {linhas.map((c) => {
                  const on = aberto === c.id;
                  const n = (c.pedidos_catalogo ?? 0) + (c.pedidos_tiny ?? 0);
                  const total = Number(c.total_catalogo ?? 0) + Number(c.total_tiny ?? 0);
                  const dias = diasDesde(c.ultimo_pedido);
                  return (
                    <Fragment key={c.id}>
                      <tr>
                        <td><button type="button" className="gz-btn gz-btn--text" style={{ padding: 4, height: 28 }} aria-expanded={on} aria-label={on ? "Fechar o cliente" : "Abrir o cliente"} onClick={() => setAberto(on ? null : c.id)}>{on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button></td>
                        <td><div style={{ fontWeight: 600 }}>{c.loja || c.razao_social || c.nome}</div><div className="gz-nota">{[c.loja || c.razao_social ? c.nome : null, c.cnpj ? fmtCnpjB2B(c.cnpj) : c.lojista === false ? "sem CNPJ" : null].filter(Boolean).join(" · ")}</div></td>
                        <td><div>{c.whatsapp ? fmtWhats(c.whatsapp) : <span className="gz-nota">sem WhatsApp</span>}</div><div className="gz-nota">{c.email}</div></td>
                        <td>{[c.cidade, c.uf].filter(Boolean).join("/") || <span className="gz-nota">não informada</span>}</td>
                        <td className="r">{n || <span className="gz-nota">0</span>}</td>
                        <td className="r" style={{ fontWeight: 600 }}>{total ? formatBRL(total) : <span className="gz-nota">—</span>}</td>
                        <td>{c.ultimo_pedido ? <span style={{ color: dias !== null && dias > INATIVO_DIAS ? "#B45309" : undefined }}>{dias === 0 ? "hoje" : `há ${dias} dia${dias === 1 ? "" : "s"}`}</span> : <span className="gz-nota">—</span>}</td>
                        <td><span className="gz-status"><i style={{ background: ROTULO[c.etapa].cor }} />{ROTULO[c.etapa].um}</span></td>
                      </tr>
                      {on && <tr><td /><td colSpan={7} style={{ background: "var(--pm-s)" }}><Detalhe key={c.atualizado_em} c={c} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      {linhas.length > 0 && <span className="gz-nota">{linhas.length} cliente{linhas.length === 1 ? "" : "s"}</span>}
    </div>
  );
}

const CAMPOS = [
  ["nome", "Contato", 120], ["loja", "Loja", 120], ["razao_social", "Razão social", 160], ["cnpj", "CNPJ", 18],
  ["whatsapp", "WhatsApp", 20], ["email", "E-mail", 160], ["cidade", "Cidade", 80], ["uf", "UF", 2],
] as const;
type Campo = (typeof CAMPOS)[number][0] | "tabela_id" | "observacoes";
type Form = Record<Campo, string>;

/** Confere e normaliza o formulário; devolve o erro ou os dados prontos para gravar. */
function validar(f: Form): { erro: string } | { dados: Record<string, string | null> } {
  const cnpj = so(f.cnpj, /[^0-9A-Za-z]/g).toUpperCase();
  const whats = so(f.whatsapp, /\D/g);
  const email = f.email.trim().toLowerCase();
  const uf = f.uf.trim().toUpperCase();
  if (!f.nome.trim()) return { erro: "Informe o nome do contato." };
  if (cnpj && !/^[0-9A-Z]{14}$/.test(cnpj)) return { erro: "CNPJ com 14 caracteres." };
  if (whats && !/^[0-9]{10,13}$/.test(whats)) return { erro: "WhatsApp com DDD, por exemplo (11) 99999-0000." };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { erro: "E-mail inválido." };
  if (uf && !/^[A-Z]{2}$/.test(uf)) return { erro: "UF com duas letras, por exemplo SP." };
  const limpo = (v: string) => v.trim() || null;
  return { dados: {
    nome: f.nome.trim(), loja: limpo(f.loja), razao_social: limpo(f.razao_social), cnpj: cnpj || null,
    whatsapp: whats ? (whats.length <= 11 ? `55${whats}` : whats) : null, email: email || null, cidade: limpo(f.cidade), uf: uf || null,
    tabela_id: f.tabela_id || null, observacoes: limpo(f.observacoes),
  } };
}
const mensagemErro = (m?: string) => (m && /b2b_clientes_email/.test(m) ? "Já existe um cliente com esse e-mail."
  : m && /b2b_clientes_cnpj/.test(m) ? "Já existe um cliente com esse CNPJ." : m ?? "Seu acesso não permite mudar clientes.");

function Campos({ f, setF }: { f: Form; setF: (f: Form) => void }) {
  return (
    <>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        {CAMPOS.map(([k, rot, max]) => (
          <label key={k} className="flex flex-col gap-1"><span className="gz-nota">{rot}</span>
            <input value={f[k]} maxLength={max} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={caixa} />
          </label>
        ))}
        <label className="flex flex-col gap-1"><span className="gz-nota">Tabela de preço</span>
          <select value={f.tabela_id} onChange={(e) => setF({ ...f, tabela_id: e.target.value })} style={caixa}>
            <option value="">Não definida</option>{Object.entries(TABELAS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1"><span className="gz-nota">Observações</span>
        <textarea value={f.observacoes} maxLength={2000} rows={2} onChange={(e) => setF({ ...f, observacoes: e.target.value })} style={caixa} />
      </label>
    </>
  );
}

const VAZIO: Form = { nome: "", loja: "", razao_social: "", cnpj: "", whatsapp: "", email: "", cidade: "", uf: "", tabela_id: "", observacoes: "" };

function NovoCliente({ onFim }: { onFim: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(VAZIO);
  const [etapa, setEtapa] = useState<Etapa>("interessado");
  const [salvando, setSalvando] = useState(false);
  async function criar() {
    const v = validar(f);
    if ("erro" in v) { toast.error(v.erro); return; }
    setSalvando(true);
    const { error } = await supabaseExternal.from("b2b_clientes").insert({ ...v.dados, etapa, origem: "manual" });
    setSalvando(false);
    if (error) { toast.error(mensagemErro(error.message)); return; }
    toast.success(`${v.dados.loja || v.dados.nome} cadastrado.`);
    await qc.invalidateQueries({ queryKey: ["clientes-b2b"] });
    onFim();
  }
  return (
    <form className="flex flex-col gap-3 p-4" style={{ background: "var(--pm-s)", borderRadius: 12 }} onSubmit={(e) => { e.preventDefault(); void criar(); }}>
      <b>Novo cliente</b>
      <Campos f={f} setF={setF} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="gz-nota">Etapa</span>
        <select value={etapa} onChange={(e) => setEtapa(e.target.value as Etapa)} style={{ ...caixa, width: "auto" }}>{ETAPAS.map((s) => <option key={s} value={s}>{ROTULO[s].um}</option>)}</select>
        <button type="submit" className="gz-btn gz-btn--primary" disabled={salvando}>Cadastrar</button>
        <button type="button" className="gz-btn gz-btn--text" onClick={onFim}>Cancelar</button>
      </div>
    </form>
  );
}

interface PedidoResumo { id: string; codigo: string; criado_em: string; total: number; status: string; itens: unknown[] }

function Detalhe({ c }: { c: ClienteB2B }) {
  const qc = useQueryClient();
  const inicial = (): Form => ({
    nome: c.nome, loja: c.loja ?? "", razao_social: c.razao_social ?? "", cnpj: c.cnpj ? fmtCnpjB2B(c.cnpj) : "", whatsapp: c.whatsapp ?? "",
    email: c.email ?? "", cidade: c.cidade ?? "", uf: c.uf ?? "", tabela_id: c.tabela_id ?? "", observacoes: c.observacoes ?? "",
  });
  const [f, setF] = useState(inicial);
  const [salvando, setSalvando] = useState(false);
  const mudou = JSON.stringify(f) !== JSON.stringify(inicial());

  const pedidos = useQuery({
    queryKey: ["clientes-b2b", "pedidos", c.id],
    queryFn: async () => {
      if (!c.cadastro_id && !c.cnpj) return [];
      const filtro = [c.cadastro_id ? `cadastro_id.eq.${c.cadastro_id}` : null, c.cnpj ? `cnpj.eq.${c.cnpj}` : null].filter(Boolean).join(",");
      const { data, error } = await supabaseExternal.from("catalogo_pedidos").select("id, codigo, criado_em, total, status, itens").or(filtro).order("criado_em", { ascending: false }).limit(50);
      if (error) return [];
      return (data ?? []) as PedidoResumo[];
    },
    retry: false,
  });

  async function gravar(d: Record<string, string | null>, ok: string) {
    setSalvando(true);
    const { data, error } = await supabaseExternal.from("b2b_clientes").update(d).eq("id", c.id).select("id");
    setSalvando(false);
    if (error || !data?.length) { toast.error(mensagemErro(error?.message)); return; }
    toast.success(ok);
    await qc.invalidateQueries({ queryKey: ["clientes-b2b"] });
  }
  const salvar = () => {
    const v = validar(f);
    if ("erro" in v) { toast.error(v.erro); return; }
    void gravar(v.dados, "Dados salvos.");
  };
  async function apagar() {
    if (!window.confirm(`Apagar ${c.loja || c.nome}? Isso não tem volta.`)) return;
    const { error } = await supabaseExternal.from("b2b_clientes").delete().eq("id", c.id);
    if (error) { toast.error(error.message); return; }
    toast.success("Cliente apagado.");
    await qc.invalidateQueries({ queryKey: ["clientes-b2b"] });
  }

  return (
    <div className="flex flex-col gap-5 py-3 pr-2">
      <div className="flex flex-wrap items-center gap-2">
        {c.whatsapp && <a className="gz-btn gz-btn--outline" href={`https://wa.me/${c.whatsapp}`} target="_blank" rel="noopener noreferrer"><MessageCircle className="h-4 w-4" />{fmtWhats(c.whatsapp)}</a>}
        {c.email && <a className="gz-link" href={`mailto:${c.email}`}>{c.email}</a>}
        <span className="gz-nota">
          {[`Entrou em ${dataHoraBR(c.criado_em)} (${ORIGEM[c.origem] ?? c.origem})`,
            c.acessos_catalogo && c.acessos_catalogo > 1 ? `voltou ao catálogo ${c.acessos_catalogo} vezes` : null,
            c.email_descadastrado_em ? `pediu para não receber e-mail em ${dataHoraBR(c.email_descadastrado_em)}` : null,
            c.atualizado_por ? `última mudança: ${c.atualizado_por}, ${dataHoraBR(c.atualizado_em)}` : null].filter(Boolean).join(" · ")}
        </span>
      </div>

      <div className="flex flex-col gap-2">
        <b style={{ fontSize: 13 }}>Pedidos</b>
        {pedidos.isLoading ? <span className="gz-nota">Carregando…</span>
          : (pedidos.data ?? []).length === 0 && !c.pedidos_tiny ? <span className="gz-nota">Nenhum pedido ainda.</span>
          : (
            <table className="gz-table">
              <thead><tr><th>Quando</th><th>Pedido</th><th className="r">Itens</th><th className="r">Total</th><th>Situação</th></tr></thead>
              <tbody>
                {(pedidos.data ?? []).map((p) => (
                  <tr key={p.id}><td>{dataHoraBR(p.criado_em)}</td>
                    <td><Link className="gz-link gz-code" to="/pedidos-b2b">{p.codigo}</Link></td>
                    <td className="r">{p.itens.length}</td><td className="r">{formatBRL(Number(p.total))}</td><td>{p.status}</td></tr>
                ))}
                {!!c.pedidos_tiny && (
                  <tr><td>{c.ultimo_tiny ? `último em ${dataHoraBR(c.ultimo_tiny).slice(0, 10)}` : ""}</td><td>No Tiny (pelo CNPJ)</td>
                    <td className="r">{c.pedidos_tiny} pedido{c.pedidos_tiny === 1 ? "" : "s"}</td><td className="r">{formatBRL(Number(c.total_tiny ?? 0))}</td><td /></tr>
                )}
              </tbody>
            </table>
          )}
      </div>

      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); salvar(); }}>
        <Campos f={f} setF={setF} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="gz-btn gz-btn--primary" disabled={!mudou || salvando}>Salvar dados</button>
          <span style={{ width: 1, height: 22, background: "var(--pm-b)" }} />
          <span className="gz-nota">Mover para</span>
          {ETAPAS.filter((s) => s !== c.etapa).map((s) => (
            <button key={s} type="button" className="gz-btn gz-btn--outline" disabled={salvando || mudou} title={mudou ? "Salve os dados antes" : ROTULO[s].dica}
              onClick={() => void gravar({ etapa: s }, `${c.loja || c.nome}: ${ROTULO[s].um.toLowerCase()}`)}><i style={{ width: 8, height: 8, borderRadius: 9, background: ROTULO[s].cor }} />{ROTULO[s].um}</button>
          ))}
          <span style={{ flex: 1 }} />
          {c.email && (c.email_descadastrado_em
            ? <button type="button" className="gz-btn gz-btn--text" disabled={salvando} onClick={() => void gravar({ email_descadastrado_em: null }, "Volta a receber e-mails.")}>Voltar a receber e-mails</button>
            : <button type="button" className="gz-btn gz-btn--text" disabled={salvando} onClick={() => void gravar({ email_descadastrado_em: new Date().toISOString() }, "Não recebe mais e-mail marketing.")}>Não quer receber e-mails</button>)}
          {c.origem === "manual" && <button type="button" className="gz-btn gz-btn--text" style={{ color: "#DC2626" }} onClick={() => void apagar()}>Apagar</button>}
        </div>
      </form>
    </div>
  );
}
