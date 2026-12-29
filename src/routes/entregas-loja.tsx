// Entregas da loja: situação de cada pedido pago da loja Bumi (Nuvemshop) na transportadora, pela LogManager (docs/entrega-loja.sql).
// Só leitura: quem grava, atualiza a loja, escreve ao cliente e avisa no Discord é a edge function logmanager (acompanhar).
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, RefreshCw } from "lucide-react";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { dataHoraBR, diaBR, hojeSP } from "@/lib/fiscal";
import { cn } from "@/lib/utils";
import { PROBLEMA, ROTULO } from "../../supabase/functions/logmanager/entrega";

interface Email { estado: "enviando" | "enviado" | "erro" | "pulado"; em: string }
interface Pedido {
  pedido_id: string; numero: number; loja_situacao: string; pago_em: string; cidade: string | null; uf: string | null; envio_opcao: string | null; cliente: string;
  prazo: string | null; com_entrega: boolean; rastreio: string | null; status: string | null; status_em: string | null;
  coletado_em: string | null; em_rota_em: string | null; entregue_em: string | null; previsao: string | null; historico: { status: string; em: string }[];
  loja_status: string | null; loja_em: string | null; loja_erro: string | null; lido_em: string | null; erro: string | null;
  emails: { coletado?: Email; em_rota?: Email };
}
type Filtro = "andamento" | "atencao" | "entregues" | "todos";
const FILTROS: { id: Filtro; nome: string; dica: string }[] = [
  { id: "andamento", nome: "Em andamento", dica: "Pagos e ainda não entregues" },
  { id: "atencao", nome: "Pedem atenção", dica: "Com problema na entrega ou fora do prazo prometido" },
  { id: "entregues", nome: "Entregues", dica: "Entregues nos últimos 90 dias" },
  { id: "todos", nome: "Todos", dica: "Pedidos pagos dos últimos 90 dias" },
];

export const Route = createFileRoute("/entregas-loja")({
  validateSearch: (s: Record<string, unknown>): { filtro?: Filtro } => ({
    filtro: s.filtro !== "andamento" && FILTROS.some((f) => f.id === s.filtro) ? (s.filtro as Filtro) : undefined,
  }),
  component: EntregasLoja,
});

const cancelado = (p: Pedido) => p.loja_situacao === "cancelled" || p.status === "cancelled";
const comProblema = (p: Pedido) => !!p.status && PROBLEMA.has(p.status) && p.status !== "cancelled";
const atrasado = (p: Pedido) => !p.entregue_em && !cancelado(p) && !!p.prazo && p.prazo < hojeSP();
const maiuscula = (s: string) => s[0].toUpperCase() + s.slice(1);

function situacao(p: Pedido): { texto: string; cor: string } {
  if (cancelado(p)) return { texto: "Cancelado", cor: "#6B7280" };
  if (!p.com_entrega) return { texto: "Aguardando a etiqueta", cor: "#6B7280" };
  if (!p.status || ["pending", "ready_to_ship"].includes(p.status)) return { texto: "Aguardando a coleta", cor: "#D97706" };
  const cor = p.status === "delivered" ? "#16A34A" : comProblema(p) ? "#DC2626" : "#2563EB";
  return { texto: maiuscula(ROTULO[p.status] ?? p.status), cor };
}
const passa = (p: Pedido, f: Filtro) =>
  f === "todos" || (f === "entregues" ? !!p.entregue_em : f === "atencao" ? !cancelado(p) && (comProblema(p) || atrasado(p)) : !p.entregue_em && !cancelado(p));

function EntregasLoja() {
  const { filtro = "andamento" } = Route.useSearch();
  const navigate = useNavigate({ from: "/entregas-loja" });
  const [aberto, setAberto] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["entregas-loja"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("loja_entregas_painel" as never);
      if (error) throw error;
      return data as unknown as { emails_ligados: boolean; pedidos: Pedido[] };
    },
    refetchInterval: 60_000,
    retry: false,
  });
  const todos = useMemo(() => q.data?.pedidos ?? [], [q.data]);
  const linhas = todos.filter((p) => passa(p, filtro));

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-5 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota">
          Pedidos pagos da loja Bumi e a situação na transportadora.
          {q.data && (q.data.emails_ligados ? " O cliente recebe e-mail quando o pedido é coletado e quando sai para entrega." : " Os e-mails ao cliente estão desligados.")}
        </span>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}>
          <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar
        </button>
      </div>
      <div className="gz-tabs" role="tablist">
        {FILTROS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filtro === f.id} className="gz-tab" data-on={filtro === f.id} title={f.dica}
            onClick={() => navigate({ search: { filtro: f.id === "andamento" ? undefined : f.id }, replace: true, resetScroll: false })}>
            <small>{f.nome}</small><b>{q.isLoading ? "…" : q.error ? "—" : todos.filter((p) => passa(p, f.id)).length}</b>
          </button>
        ))}
      </div>

      {q.isLoading ? <div className="gz-nota py-6">Carregando as entregas…</div>
        : q.error ? <div className="gz-nota py-6" style={{ color: "#DC2626" }}>Não foi possível ler as entregas: {String((q.error as Error).message)}</div>
        : !linhas.length ? <div className="gz-nota py-6">{filtro === "atencao" ? "Nenhuma entrega com problema ou atrasada." : "Nenhum pedido aqui."}</div>
        : (
          <div className="overflow-x-auto">
            <table className="gz-table" style={{ minWidth: 900 }}>
              <thead><tr><th style={{ width: 28 }} /><th>Pedido</th><th>Pago em</th><th>Prometido</th><th>Situação</th><th>E-mails</th><th>Na loja</th><th>Rastreio</th></tr></thead>
              <tbody>
                {linhas.map((p) => {
                  const on = aberto === p.pedido_id;
                  const s = situacao(p);
                  return (
                    <Fragment key={p.pedido_id}>
                      <tr>
                        <td><button type="button" className="gz-btn gz-btn--text" style={{ padding: 4, height: 28 }} aria-expanded={on} aria-label={on ? "Fechar o pedido" : "Abrir o pedido"} onClick={() => setAberto(on ? null : p.pedido_id)}>{on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button></td>
                        <td><div style={{ fontWeight: 600 }}>nº {p.numero}</div><div className="gz-nota">{[p.cliente, p.cidade].filter(Boolean).join(" · ")}</div></td>
                        <td>{dataHoraBR(p.pago_em)}</td>
                        <td>{diaBR(p.prazo)}{atrasado(p) && <div style={{ color: "#DC2626", fontSize: 12, fontWeight: 600 }}>atrasado</div>}</td>
                        <td><span className="gz-status"><i style={{ background: s.cor }} />{s.texto}</span>{p.status_em && <div className="gz-nota">{dataHoraBR(p.status_em)}</div>}</td>
                        <td><Correio nome="Coletado" e={p.emails.coletado} /><Correio nome="Saiu para entrega" e={p.emails.em_rota} /></td>
                        <td>{p.loja_erro ? <span style={{ color: "#DC2626" }} title={p.loja_erro}>Não atualizada</span> : p.loja_status === "DELIVERED" ? "Entregue" : p.loja_status === "DISPATCHED" ? "Enviado" : <span className="gz-nota">Sem envio</span>}</td>
                        <td>{p.rastreio ? <a className="gz-link inline-flex items-center gap-1" href={p.rastreio} target="_blank" rel="noopener noreferrer">Abrir <ExternalLink className="h-3.5 w-3.5" /></a> : <span className="gz-nota">—</span>}</td>
                      </tr>
                      {on && <tr><td /><td colSpan={7} style={{ background: "var(--pm-s)" }}><Detalhe p={p} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
    </div>
  );
}

function Correio({ nome, e }: { nome: string; e?: Email }) {
  if (!e) return <div className="gz-nota">{nome}: não enviado</div>;
  if (e.estado === "enviado") return <div>{nome}: {dataHoraBR(e.em)}</div>;
  return <div className="gz-nota" style={e.estado === "enviando" ? undefined : { color: "#DC2626" }}>{nome}: {e.estado === "enviando" ? "enviando" : e.estado === "erro" ? "falhou, vai tentar de novo" : "não foi possível enviar"}</div>;
}

function Detalhe({ p }: { p: Pedido }) {
  return (
    <div className="flex flex-col gap-3 py-3 pr-2">
      {p.erro && <div style={{ color: "#DC2626" }}>Última consulta à LogManager falhou: {p.erro}</div>}
      {p.loja_erro && <div style={{ color: "#DC2626" }}>Nuvemshop: {p.loja_erro}</div>}
      {p.historico.length ? (
        <ol className="flex flex-col gap-1.5" style={{ margin: 0, padding: 0, listStyle: "none" }}>
          {p.historico.map((h, i) => (
            <li key={i} className="flex items-baseline gap-3">
              <span className="gz-nota" style={{ width: 120, fontVariantNumeric: "tabular-nums" }}>{dataHoraBR(h.em)}</span>
              <span style={{ fontWeight: i === p.historico.length - 1 ? 700 : 400 }}>{maiuscula(ROTULO[h.status] ?? h.status)}</span>
            </li>
          ))}
        </ol>
      ) : <span className="gz-nota">{p.com_entrega ? "A transportadora ainda não registrou nenhum andamento." : "A entrega é criada quando a etiqueta é impressa na Separação."}</span>}
      <span className="gz-nota">{[p.envio_opcao, p.previsao && `previsão da transportadora: ${diaBR(p.previsao)}`, p.lido_em && `última consulta: ${dataHoraBR(p.lido_em)}`].filter(Boolean).join(" · ")}</span>
    </div>
  );
}
