// Fiscal › Configuração: como cada empresa emite nota pelo sistema (RPC fiscal_config) — dados do emitente,
// certificado, série e numeração, emissão automática, regras da VENDA e da DEVOLUÇÃO, ICMS por estado e exceções por NCM.
// Regra de IMPOSTO é só leitura aqui (toda mudança passa pela conferência com as notas reais antes de valer);
// o administrador muda pela tela: emissão automática, natureza da operação, nome fantasia e quem pode baixar o XML.
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Pencil } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { usePerfil } from "@/hooks/usePerfil";
import { cn } from "@/lib/utils";
import { chamarEmissor, dataHoraBR, diaBR, fmtCnpj, fmtNcm } from "@/lib/fiscal";

export const Route = createFileRoute("/fiscal-config")({ component: FiscalConfig });

type Operacao = { operacao: string; natureza: string; tp_nf: number; fin_nfe: number; cfop_interno: string; cfop_interestadual: string; cst_pis: string; cst_cofins: string; p_pis: number; p_cofins: number };
type Excecao = { id: number; ncm: string; uf: string | null; operacoes: string[]; cst_icms: string; motivo: string | null; vigencia_inicio: string | null; c_benef: string | null };
type Emit = {
  id: number; apelido: string; cnpj: string; razao_social: string; fantasia: string | null; ie: string; uf: string; crt: number; serie: number; ambiente: number; ativo: boolean;
  endereco: Record<string, string> | null; config: Record<string, any>; ultima_nota: { numero: number; serie: number; em: string } | null; operacoes: Operacao[]; excecoes_ncm: Excecao[];
};
type Uf = Record<string, any>;
type Cert = { apelido: string; certificado: string; certificado_vence: string | null; dias_restantes: number | null; pronto: boolean };

const REGIME: Record<number, string> = { 1: "Simples Nacional", 2: "Simples, excesso de sublimite", 3: "Lucro Real / regime normal" };
const pctTxt = (v: unknown) => (v == null || v === "" ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);

function FiscalConfig() {
  const qc = useQueryClient();
  const { temAcesso } = usePerfil();
  const admin = temAcesso("todos");
  const q = useQuery({
    queryKey: ["fiscal-config"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("fiscal_config");
      if (error) throw error;
      const l = (data ?? []) as any[];
      return { emitentes: l.filter((x) => x.apelido) as Emit[], ufs: ((l.find((x) => x.ufs)?.ufs ?? []) as Uf[]) };
    },
  });
  const certQ = useQuery({
    queryKey: ["fiscal-certificados"],
    queryFn: async () => { const r = await chamarEmissor({ modulo: "emitentes" }); if (!r?.ok) return [] as Cert[]; const j = await r.json(); return (j.emitentes ?? []) as Cert[]; },
    staleTime: 600_000,
  });

  async function salvar(emitente: string, campo: string, valor: unknown, operacao?: string) {
    const { error } = await supabaseExternal.rpc("fiscal_config_salvar", { p_emitente: emitente, p_campo: campo, p_valor: valor, p_operacao: operacao ?? null });
    if (error) { toast.error(error.message); return false; }
    toast.success("Salvo");
    void qc.invalidateQueries({ queryKey: ["fiscal-config"] });
    return true;
  }

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-8 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota" style={{ maxWidth: 900 }}>
          Como cada empresa emite nota pelo sistema. As regras de imposto foram tiradas das notas reais e conferidas com elas; mudança de regra de imposto não é feita por esta tela.
        </span>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}><RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar</button>
      </div>
      {q.isLoading && <div className="gz-nota">Carregando…</div>}
      {q.error && <div className="gz-nota" style={{ color: "#DC2626" }}>Não foi possível ler a configuração: {String((q.error as Error).message)}</div>}
      {q.data?.emitentes.map((e) => {
        const cert = certQ.data?.find((c) => c.apelido === e.apelido);
        const c = e.config ?? {}; const end = e.endereco ?? {};
        const simples = e.crt === 1;
        const serieProd = c.serie_producao ?? e.serie;
        return (
          <section key={e.id} className="gz-secao" style={{ gap: 16 }}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="gz-h2">{e.fantasia || e.apelido.toUpperCase()}</h2>
              <span className="gz-status"><i style={{ background: simples ? "#0EA5E9" : "var(--pm-a)" }} />{REGIME[e.crt] ?? `Regime ${e.crt}`}</span>
              {!e.ativo && <span className="gz-status"><i style={{ background: "#DC2626" }} />desligada</span>}
            </div>

            <Bloco titulo="Empresa">
              <Linha rot="Razão social" v={e.razao_social} />
              <Linha rot="Nome fantasia" v={e.fantasia ?? "—"} editar={admin ? { valor: e.fantasia ?? "", onSalvar: (v) => salvar(e.apelido, "fantasia", v) } : undefined} />
              <Linha rot="CNPJ" v={fmtCnpj(e.cnpj)} />
              <Linha rot="Inscrição estadual" v={e.ie} />
              <Linha rot="Endereço" v={[end.xLgr, end.nro, end.xBairro, end.xMun && `${end.xMun}/${end.UF ?? e.uf}`, end.CEP].filter(Boolean).join(", ") || "—"} />
              <Linha rot="Certificado digital" v={!cert ? "…" : cert.certificado === "ok" ? `válido até ${diaBR(cert.certificado_vence?.slice(0, 10))} (${cert.dias_restantes} dias)` : cert.certificado}
                cor={cert && (cert.certificado !== "ok" || (cert.dias_restantes ?? 99) < 30) ? "#DC2626" : undefined} />
            </Bloco>

            <Bloco titulo="Emissão">
              <Linha rot="Série das notas do sistema" v={String(serieProd)} />
              <Linha rot="Última nota emitida" v={e.ultima_nota ? `nº ${e.ultima_nota.numero} · ${dataHoraBR(e.ultima_nota.em)}` : "nenhuma ainda"} />
              <Linha rot="Série do Tiny (referência)" v={String(c.serie_tiny ?? "—")} />
              <div className="flex flex-wrap items-center gap-3 py-2" style={{ borderBottom: "1px solid var(--pm-b)" }}>
                <span className="gz-nota" style={{ width: 240 }}>Emissão automática</span>
                <span className="gz-status"><i style={{ background: c.auto_ativo ? "#16A34A" : "#6B7280" }} />{c.auto_ativo ? "ligada" : "desligada"}</span>
                <span className="gz-nota">{e.apelido === "svl" ? "Shopee Bumi: pedido pago há 10 minutos, sem cancelamento; a nota vai para a Shopee e o envio é confirmado." : "ainda não configurada para esta empresa"}</span>
                {admin && e.apelido === "svl" && (
                  <button type="button" className="gz-btn gz-btn--outline" style={{ height: 28 }}
                    onClick={() => { if (window.confirm(c.auto_ativo ? "Desligar a emissão automática? Os pedidos da Shopee Bumi ficam sem nota até religar (ou até emitir pelo Tiny)." : "Ligar a emissão automática da Shopee Bumi?")) void salvar(e.apelido, "auto_ativo", !c.auto_ativo); }}>
                    {c.auto_ativo ? "Desligar" : "Ligar"}
                  </button>
                )}
              </div>
              <Linha rot="Quem pode baixar o XML na SEFAZ" v={(c.aut_xml ?? []).length ? (c.aut_xml as string[]).map(fmtCnpj).join(", ") : "ninguém além do cliente"}
                editar={admin ? { valor: (c.aut_xml ?? []).join(", "), dica: "CNPJs separados por vírgula (contabilidade)", onSalvar: (v) => salvar(e.apelido, "aut_xml", v.split(/[,;\s]+/).map((x) => x.replace(/\D/g, "")).filter(Boolean)) } : undefined} />
              <Linha rot="Informações complementares" v={c.inf_cpl_observacoes ? "as observações do pedido" : "“Ref. ao pedido número …” + número do pedido"} />
              <Linha rot="Pagamento sem intermediador" v={c.pag_sem_integrado === "90" ? "sem pagamento (90)" : "carteira digital (18); Mercado Livre = outros (99)"} />
            </Bloco>

            {e.operacoes.map((o) => (
              <Bloco key={o.operacao} titulo={o.operacao === "venda" ? "Nota de venda" : "Nota de devolução"}>
                <Linha rot="Natureza da operação" v={o.natureza} editar={admin ? { valor: o.natureza, onSalvar: (v) => salvar(e.apelido, "natureza", v, o.operacao) } : undefined} />
                <Linha rot="Tipo e finalidade" v={`${o.tp_nf === 1 ? "saída" : "entrada"} · ${o.fin_nfe === 4 ? "devolução de mercadoria" : "normal"}`} />
                <Linha rot="CFOP dentro do estado" v={o.cfop_interno} />
                <Linha rot="CFOP para outro estado" v={o.cfop_interestadual} />
                <Linha rot="ICMS" v={simples ? `Simples Nacional, CSOSN ${c.simples?.csosn ?? "—"} (sem destaque)` : o.operacao === "devolucao" ? "copia o imposto da nota de venda devolvida" : "tributado (CST 00) pela tabela por estado abaixo; diferencial de alíquota e fundo de pobreza para consumidor de outro estado"} />
                <Linha rot="PIS" v={`CST ${o.cst_pis} · ${pctTxt(o.p_pis)}`} />
                <Linha rot="COFINS" v={`CST ${o.cst_cofins} · ${pctTxt(o.p_cofins)}`} />
                <Linha rot="IPI" v={c.ipi ? `CST ${c.ipi.cst} · enquadramento ${c.ipi.cenq} · alíquota 0` : "não informado"} />
                {c.ibs && <Linha rot="IBS / CBS (reforma)" v={`CST ${c.ibs.cst} · classificação ${c.ibs.cclasstrib} · IBS estadual ${pctTxt(c.ibs.p_ibs_uf)} · municipal ${pctTxt(c.ibs.p_ibs_mun)} · CBS ${pctTxt(c.ibs.p_cbs)}`} />}
              </Bloco>
            ))}

            {e.excecoes_ncm.length > 0 && (
              <Bloco titulo="Exceções por NCM">
                <table className="gz-table">
                  <thead><tr><th>NCM</th><th>Estado</th><th>Vale para</th><th>ICMS</th><th>Benefício</th><th>Desde</th><th>Motivo</th></tr></thead>
                  <tbody>{e.excecoes_ncm.map((x) => (
                    <tr key={x.id}><td>{fmtNcm(x.ncm)}</td><td>{x.uf ?? "todos"}</td><td>{x.operacoes.join(", ")}</td><td>CST {x.cst_icms}</td><td>{x.c_benef ?? "—"}</td><td>{diaBR(x.vigencia_inicio)}</td><td className="gz-nota">{x.motivo ?? "—"}</td></tr>
                  ))}</tbody>
                </table>
              </Bloco>
            )}

            {!simples && q.data.ufs.length > 0 && <TabelaUf ufs={q.data.ufs} />}
          </section>
        );
      })}
    </div>
  );
}

function Bloco({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col" style={{ maxWidth: 1100 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--pm-t2)", textTransform: "uppercase", letterSpacing: ".04em", paddingBottom: 6, borderBottom: "1px solid var(--pm-b)" }}>{titulo}</div>
      {children}
    </div>
  );
}
function Linha({ rot, v, cor, editar }: { rot: string; v: string; cor?: string; editar?: { valor: string; dica?: string; onSalvar: (v: string) => Promise<boolean> } }) {
  const [ed, setEd] = useState(false); const [txt, setTxt] = useState(editar?.valor ?? ""); const [salvando, setSalvando] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3 py-2" style={{ borderBottom: "1px solid var(--pm-b)" }}>
      <span className="gz-nota" style={{ width: 240 }}>{rot}</span>
      {ed && editar ? (
        <>
          <input value={txt} placeholder={editar.dica} onChange={(e) => setTxt(e.target.value)} style={{ flex: 1, minWidth: 260, height: 32, padding: "0 10px", border: "1px solid var(--pm-bc)", borderRadius: 6, background: "var(--pm-bg)", color: "var(--pm-t)", font: "inherit" }} />
          <button type="button" className="gz-btn gz-btn--primary" style={{ height: 28 }} disabled={salvando} onClick={async () => { setSalvando(true); const ok = await editar.onSalvar(txt.trim()); setSalvando(false); if (ok) setEd(false); }}>Salvar</button>
          <button type="button" className="gz-btn gz-btn--text" style={{ height: 28 }} onClick={() => { setEd(false); setTxt(editar.valor); }}>Cancelar</button>
        </>
      ) : (
        <>
          <span style={{ flex: 1, minWidth: 200, color: cor }}>{v}</span>
          {editar && <button type="button" className="gz-btn gz-btn--text" style={{ height: 28 }} onClick={() => { setTxt(editar.valor); setEd(true); }}><Pencil className="h-3.5 w-3.5" />editar</button>}
        </>
      )}
    </div>
  );
}
/** alíquotas de ICMS por estado de destino (venda para consumidor): recolhida, mostrada inteira ao abrir */
function TabelaUf({ ufs }: { ufs: Uf[] }) {
  const [aberta, setAberta] = useState(false);
  const cols = ["aliq_interna", "aliq_interestadual", "fcp"];
  const TIT: Record<string, string> = { aliq_interna: "Alíquota interna do estado", aliq_interestadual: "Alíquota interestadual (saindo de SP)", fcp: "Fundo de pobreza" };
  return (
    <Bloco titulo="ICMS por estado de destino">
      <div className="py-2">
        <button type="button" className="gz-chip" data-on={aberta} onClick={() => setAberta(!aberta)}>{aberta ? "Esconder a tabela" : `Ver a tabela dos ${ufs.length} estados`}</button>
      </div>
      {aberta && (
        <div className="overflow-x-auto">
          <table className="gz-table">
            <thead><tr><th>Estado</th>{cols.map((c) => <th key={c} className="r">{TIT[c]}</th>)}</tr></thead>
            <tbody>{ufs.map((u) => <tr key={u.uf}><td style={{ fontWeight: 600 }}>{u.uf}</td>{cols.map((c) => <td key={c} className="r">{u[c] == null ? (c === "aliq_interestadual" ? "dentro do estado" : "—") : pctTxt(u[c])}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </Bloco>
  );
}
