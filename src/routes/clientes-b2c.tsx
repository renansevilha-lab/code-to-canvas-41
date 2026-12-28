// Clientes B2C: quem comprou, criou conta, mandou mensagem ou assinou a newsletter na loja Bumi (docs/clientes-b2c.sql).
// Entram sozinhos da Nuvemshop de hora em hora (b2c_sincronizar). A equipe completa os dados, separa varejo de atacado e
// registra quem pediu para sair dos e-mails. "Recebe promoção" segue a regra da view_b2c_email_marketing: a marca
// "aceita marketing" da loja não vale como consentimento, por isso a tela não deixa ligar o aceite à mão.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, MessageCircle, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { fmtWhats } from "@/components/pedidos-b2b/pedidoVenda";
import { formatBRL } from "@/lib/format";
import { dataHoraBR } from "@/lib/fiscal";
import { cn } from "@/lib/utils";

type Tipo = "varejo" | "atacado";
type Filtro = "todos" | Tipo | "promocao";
const FILTROS: { id: Filtro; nome: string; dica?: string }[] = [
  { id: "todos", nome: "Todos" },
  { id: "varejo", nome: "Varejo" },
  { id: "atacado", nome: "Atacado", dica: "Pediu a tabela de revenda ou quer comprar para revender; não recebe promoção B2C" },
  { id: "promocao", nome: "Recebem promoção", dica: "Varejo que aceitou receber e não pediu para sair" },
];
const ORIGEM: Record<string, string> = { compra: "compra", conta: "conta criada", mensagem: "mensagem no site", newsletter: "newsletter", manual: "cadastrado à mão" };

interface ClienteB2C {
  id: string; nome: string | null; email: string; whatsapp: string | null; cidade: string | null; uf: string | null;
  tipo: Tipo; origem: string; marketing_aceito_em: string | null; marketing_origem: string | null; email_descadastrado_em: string | null;
  loja_aceita_promocoes: boolean | null; total_comprado: number; ultimo_pedido_id: number | null; observacoes: string | null;
  cadastrado_em: string | null; criado_em: string; atualizado_em: string; sincronizado_em: string | null;
}

export const Route = createFileRoute("/clientes-b2c")({
  validateSearch: (s: Record<string, unknown>): { filtro?: Filtro } => ({
    filtro: s.filtro !== "todos" && FILTROS.some((f) => f.id === s.filtro) ? (s.filtro as Filtro) : undefined,
  }),
  component: ClientesB2C,
});

const semAcento = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const nomeDe = (c: ClienteB2C) => c.nome || c.email;
const caixa = { width: "100%", minHeight: 34, padding: "6px 10px", border: "1px solid var(--pm-bc)", borderRadius: 8, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" } as const;

/** Situação do cliente para e-mail de promoção (mesma regra da view_b2c_email_marketing). */
function promocao(c: ClienteB2C): { recebe: boolean; texto: string; cor: string; dica: string } {
  if (c.email_descadastrado_em) return { recebe: false, texto: "Pediu para sair", cor: "#DC2626", dica: `Desde ${dataHoraBR(c.email_descadastrado_em)}` };
  if (c.loja_aceita_promocoes === false) return { recebe: false, texto: "Recusou na loja", cor: "#DC2626", dica: "Desmarcou o recebimento de ofertas na loja" };
  if (c.tipo === "atacado") return { recebe: false, texto: "Não, é atacado", cor: "#6B7280", dica: "Atacado fica fora das promoções B2C" };
  if (!c.marketing_aceito_em) return { recebe: false, texto: "Não aceitou", cor: "#6B7280", dica: "Ainda não autorizou receber promoções" };
  return { recebe: true, texto: "Recebe", cor: "#16A34A", dica: `Aceitou em ${dataHoraBR(c.marketing_aceito_em)}${c.marketing_origem ? ` (${c.marketing_origem})` : ""}` };
}

function ClientesB2C() {
  const { filtro = "todos" } = Route.useSearch();
  const navigate = useNavigate({ from: "/clientes-b2c" });
  const [busca, setBusca] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["clientes-b2c"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("b2c_clientes").select("*").order("cadastrado_em", { ascending: false, nullsFirst: false }).limit(1000);
      if (error) throw error;
      return (data ?? []) as ClienteB2C[];
    },
    refetchInterval: 300_000,
    retry: false,
  });
  const todos = useMemo(() => q.data ?? [], [q.data]);

  const t = semAcento(busca.trim());
  const achados = useMemo(() => todos.filter((c) => !t || semAcento([c.nome, c.email, c.whatsapp, c.cidade, c.uf].filter(Boolean).join(" ")).includes(t)), [todos, t]);
  const passa = (c: ClienteB2C, f: Filtro) => f === "todos" || (f === "promocao" ? promocao(c).recebe : c.tipo === f);
  const linhas = achados.filter((c) => passa(c, filtro));

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota">Quem comprou, criou conta, mandou mensagem ou assinou a newsletter em <a className="gz-link" href="https://www.bumipet.com.br" target="_blank" rel="noopener noreferrer">bumipet.com.br</a>. Entra sozinho, de hora em hora.</span>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}>
          <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar
        </button>
      </div>
      <label className="gz-search">
        <Search className="h-4 w-4 shrink-0" style={{ color: "var(--pm-t3)" }} />
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Pesquise por nome, e-mail, WhatsApp ou cidade" aria-label="Pesquisar clientes" />
      </label>
      <div className="gz-tabs" role="tablist">
        {FILTROS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filtro === f.id} className="gz-tab" data-on={filtro === f.id} title={f.dica}
            onClick={() => navigate({ search: { filtro: f.id === "todos" ? undefined : f.id }, replace: true, resetScroll: false })}>
            <small>{f.nome}</small><b>{q.isLoading ? "…" : q.error ? "—" : achados.filter((c) => passa(c, f.id)).length}</b>
          </button>
        ))}
      </div>

      {q.isLoading ? <div className="gz-nota py-6">Carregando os clientes…</div>
        : q.error ? <div className="gz-nota py-6" style={{ color: "#DC2626" }}>Não foi possível ler os clientes: {String((q.error as Error).message)}</div>
        : !linhas.length ? <div className="gz-nota py-6">{todos.length ? "Nenhum cliente com esse filtro." : "Nenhum cliente ainda."}</div>
        : (
          <div className="overflow-x-auto">
            <table className="gz-table" style={{ minWidth: 900 }}>
              <thead><tr><th style={{ width: 28 }} /><th>Cliente</th><th>WhatsApp</th><th>Cidade</th><th>Entrou por</th><th className="r">Comprou</th><th>Tipo</th><th>Promoções</th></tr></thead>
              <tbody>
                {linhas.map((c) => {
                  const on = aberto === c.id;
                  const p = promocao(c);
                  return (
                    <Fragment key={c.id}>
                      <tr>
                        <td><button type="button" className="gz-btn gz-btn--text" style={{ padding: 4, height: 28 }} aria-expanded={on} aria-label={on ? "Fechar o cliente" : "Abrir o cliente"} onClick={() => setAberto(on ? null : c.id)}>{on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button></td>
                        <td><div style={{ fontWeight: 600 }}>{c.nome || <span className="gz-nota">Sem nome</span>}</div><div className="gz-nota">{c.email}</div></td>
                        <td>{c.whatsapp ? fmtWhats(c.whatsapp) : <span className="gz-nota">não informado</span>}</td>
                        <td>{[c.cidade, c.uf].filter(Boolean).join("/") || <span className="gz-nota">não informada</span>}</td>
                        <td><div>{ORIGEM[c.origem] ?? c.origem}</div>{c.cadastrado_em && <div className="gz-nota">{dataHoraBR(c.cadastrado_em)}</div>}</td>
                        <td className="r" style={{ fontWeight: 600 }}>{Number(c.total_comprado) ? formatBRL(Number(c.total_comprado)) : <span className="gz-nota">—</span>}</td>
                        <td>{c.tipo === "atacado" ? "Atacado" : "Varejo"}</td>
                        <td><span className="gz-status" title={p.dica}><i style={{ background: p.cor }} />{p.texto}</span></td>
                      </tr>
                      {on && <tr><td /><td colSpan={7} style={{ background: "var(--pm-s)" }}><Detalhe key={c.id} c={c} /></td></tr>}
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

const CAMPOS = [["nome", "Nome", 120], ["whatsapp", "WhatsApp", 20], ["cidade", "Cidade", 80], ["uf", "UF", 2]] as const;
type Form = Record<(typeof CAMPOS)[number][0] | "observacoes", string>;
const formDe = (c: ClienteB2C): Form => ({ nome: c.nome ?? "", whatsapp: c.whatsapp ?? "", cidade: c.cidade ?? "", uf: c.uf ?? "", observacoes: c.observacoes ?? "" });

function Detalhe({ c }: { c: ClienteB2C }) {
  const qc = useQueryClient();
  const [f, setF] = useState(() => formDe(c));
  const [salvando, setSalvando] = useState(false);
  const mudou = JSON.stringify(f) !== JSON.stringify(formDe(c));
  const p = promocao(c);

  async function gravar(d: Record<string, string | null>, ok: string) {
    setSalvando(true);
    const { data, error } = await supabaseExternal.from("b2c_clientes").update(d).eq("id", c.id).select("id");
    setSalvando(false);
    if (error || !data?.length) { toast.error(error?.message ?? "Seu acesso não permite mudar clientes."); return false; }
    toast.success(ok);
    await qc.invalidateQueries({ queryKey: ["clientes-b2c"] });
    return true;
  }
  async function salvar() {
    const whats = f.whatsapp.replace(/\D/g, "");
    const uf = f.uf.trim().toUpperCase();
    if (whats && !/^[0-9]{10,13}$/.test(whats)) { toast.error("WhatsApp com DDD, por exemplo (11) 99999-0000."); return; }
    if (uf && !/^[A-Z]{2}$/.test(uf)) { toast.error("UF com duas letras, por exemplo SP."); return; }
    const dados = {
      nome: f.nome.trim() || null, whatsapp: whats ? (whats.length <= 11 ? `55${whats}` : whats) : null,
      cidade: f.cidade.trim() || null, uf: uf || null, observacoes: f.observacoes.trim() || null,
    };
    if (await gravar(dados, "Dados salvos.")) setF({ nome: dados.nome ?? "", whatsapp: dados.whatsapp ?? "", cidade: dados.cidade ?? "", uf: dados.uf ?? "", observacoes: dados.observacoes ?? "" });
  }
  const outro: Tipo = c.tipo === "varejo" ? "atacado" : "varejo";

  return (
    <div className="flex flex-col gap-4 py-3 pr-2">
      <div className="flex flex-wrap items-center gap-2">
        {c.whatsapp && <a className="gz-btn gz-btn--outline" href={`https://wa.me/${c.whatsapp}`} target="_blank" rel="noopener noreferrer"><MessageCircle className="h-4 w-4" />{fmtWhats(c.whatsapp)}</a>}
        <a className="gz-link" href={`mailto:${c.email}`}>{c.email}</a>
        <span className="gz-nota">Promoções: {p.texto.toLowerCase()}. {p.dica}.</span>
      </div>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void salvar(); }}>
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
          {CAMPOS.map(([k, rot, max]) => (
            <label key={k} className="flex flex-col gap-1"><span className="gz-nota">{rot}</span>
              <input value={f[k]} maxLength={max} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={caixa} />
            </label>
          ))}
        </div>
        <label className="flex flex-col gap-1"><span className="gz-nota">Observações</span>
          <textarea value={f.observacoes} maxLength={2000} rows={2} onChange={(e) => setF({ ...f, observacoes: e.target.value })} style={caixa} />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className="gz-btn gz-btn--primary" disabled={!mudou || salvando}>Salvar dados</button>
          <button type="button" className="gz-btn gz-btn--outline" disabled={salvando || mudou}
            title={mudou ? "Salve os dados antes" : outro === "varejo" ? "Se tiver tabela de revenda na loja, volta para atacado na próxima atualização" : "Sai das promoções B2C"}
            onClick={() => void gravar({ tipo: outro }, `${nomeDe(c)}: ${outro}`)}>Mudar para {outro}</button>
          <span style={{ flex: 1 }} />
          {c.email_descadastrado_em
            ? <button type="button" className="gz-btn gz-btn--text" disabled={salvando || mudou} onClick={() => void gravar({ email_descadastrado_em: null }, "Descadastro desfeito.")}>Desfazer o descadastro</button>
            : <button type="button" className="gz-btn gz-btn--text" disabled={salvando || mudou} onClick={() => void gravar({ email_descadastrado_em: new Date().toISOString() }, "Não recebe mais promoções.")}>Não quer receber promoções</button>}
        </div>
      </form>
    </div>
  );
}
