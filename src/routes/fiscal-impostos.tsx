// Fiscal › Impostos: projeção de impostos por empresa (RPC fiscal_impostos).
// FATOS = o que está destacado nas notas (Tiny + sistema). ESTIMATIVAS (marcadas "est."): crédito de PIS/COFINS das
// compras (9,25% sobre compras sem o ICMS), DAS do Simples pelo Anexo I e a projeção do mês corrente.
// IRPJ e CSLL não entram (dependem do lucro contábil). Percentual nunca é somado: sempre recalculado dos absolutos.
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { cn } from "@/lib/utils";
import { diaBR, fmtCnpj } from "@/lib/fiscal";
import { CreditosImpostos, totalRecolher, useCreditos } from "@/components/fiscal/CreditosImpostos";

export const Route = createFileRoute("/fiscal-impostos")({ component: FiscalImpostos });

type Mes = {
  mes: string; notas: number; faturamento: number; canceladas: number; devolucoes: number;
  icms: number; difal: number; fcp: number; pis: number; cofins: number; dev_icms: number; dev_pis_cofins: number;
  compras: number; compras_notas: number; compras_icms: number; compras_pis_cofins_estimado: number;
  rbt12: number; rbt12_por_notas: boolean; simples_aliquota_efetiva: number; simples_das: number;
};
type Empresa = { apelido: string; nome: string; razao_social: string; cnpj: string; crt: number; regime: string; notas_desde: string | null; meses: Mes[] };
type Resp = { hoje: string; dia: number; dias_fechados: number; dias_mes: number; empresas: Empresa[] };

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const rotuloMes = (m: string) => `${MESES[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const pct = (v: number, base: number) => (base > 0 ? `${((v / base) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : "—");
const brl = (v: number) => formatBRL(Math.round(v * 100) / 100);

/** Lucro Real: o que sai das notas e a estimativa do que fica a recolher */
function apuracaoReal(m: Mes) {
  const icms = m.icms - m.dev_icms - m.compras_icms; // próprio − devoluções − crédito das compras
  const destino = m.difal + m.fcp; // diferencial de alíquota e fundo de pobreza: por operação, sem crédito
  const pisCofins = m.pis + m.cofins - m.dev_pis_cofins - m.compras_pis_cofins_estimado;
  return { icms, destino, pisCofins, total: Math.max(icms, 0) + destino + Math.max(pisCofins, 0), debitos: m.icms + destino + m.pis + m.cofins };
}

function FiscalImpostos() {
  const q = useQuery({
    queryKey: ["fiscal-impostos"],
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("fiscal_impostos", { p_meses: 12 });
      if (error) throw error;
      return data as Resp;
    },
    staleTime: 300_000,
  });
  const r = q.data;
  // fração do mês já corrida (dias fechados + a parte de hoje), para projetar o mês corrente
  const horaSP = Number(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hour12: false })) % 24;
  const corrido = r ? r.dias_fechados + horaSP / 24 : 0;
  const fator = r && corrido >= 1 ? r.dias_mes / corrido : null;

  return (
    <div className="pm-ui gz-ui w-full flex flex-col gap-6 px-4 md:px-10 py-5" style={{ fontSize: 14 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <span className="gz-nota" style={{ maxWidth: 900 }}>
          Impostos pelo que está destacado nas notas (Tiny + sistema). O que é estimativa vem marcado <b>est.</b> A apuração oficial é a da contabilidade; IRPJ e CSLL não entram aqui.
        </span>
        <button type="button" className="gz-btn gz-btn--text" onClick={() => void q.refetch()} disabled={q.isFetching}>
          <RefreshCw className={cn("h-4 w-4", q.isFetching && "animate-spin")} /> atualizar
        </button>
      </div>
      {q.isLoading && <div className="gz-nota">Calculando…</div>}
      {q.error && <div className="gz-nota" style={{ color: "#DC2626" }}>Não foi possível calcular: {String((q.error as Error).message)}</div>}
      {r?.empresas.map((e) => <SecaoEmpresa key={e.apelido} e={e} r={r} fator={fator} />)}
    </div>
  );
}

function SecaoEmpresa({ e, r, fator }: { e: Empresa; r: Resp; fator: number | null }) {
        const simples = e.crt === 1;
        // conta nova (créditos + saldo de um mês para o outro); sem a função no banco, fica a conta antiga
        const cq = useCreditos(e.apelido, !simples);
        const cred = cq.data && cq.data.meses.length ? cq.data : null;
        const desdeCred = cred ? cred.meses.map((x) => x.mes).sort()[0] : null;
        const meses = [...e.meses].sort((a, b) => b.mes.localeCompare(a.mes));
        const atual = meses[0];
        if (!atual) return null;
        const proj = (v: number) => (fator ? v * fator : null);
        const ap = apuracaoReal(atual);
        const receita = atual.faturamento - atual.devolucoes;
        const credAtual = cred?.meses.find((x) => x.mes === atual.mes) ?? null;
        const impostoMes = simples ? atual.simples_das : credAtual ? totalRecolher(credAtual) : ap.total;
        return (
          <section className="gz-secao">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="gz-h2">{e.nome}</h2>
              <span className="gz-status"><i style={{ background: simples ? "#0EA5E9" : "var(--pm-a)" }} />{e.regime}</span>
              <span className="gz-nota">{e.razao_social} · {fmtCnpj(e.cnpj)}</span>
            </div>

            <div className="gz-kpis">
              <div className="gz-kpi">
                <span className="gz-nota">Faturado em {rotuloMes(atual.mes)} (até agora)</span>
                <b style={{ fontSize: 20 }}>{brl(atual.faturamento)}</b>
                <span className="gz-nota">{atual.notas} notas · devoluções {brl(atual.devolucoes)}</span>
              </div>
              <div className="gz-kpi">
                <span className="gz-nota">Faturamento projetado do mês <b>est.</b></span>
                <b style={{ fontSize: 20 }}>{fator ? brl(proj(atual.faturamento)!) : "—"}</b>
                <span className="gz-nota">{fator ? `ritmo de ${r.dias_fechados} dia${r.dias_fechados === 1 ? "" : "s"} fechado${r.dias_fechados === 1 ? "" : "s"} + hoje, em ${r.dias_mes} dias` : "sem um dia fechado ainda"}</span>
              </div>
              <div className="gz-kpi">
                <span className="gz-nota">{simples ? "DAS do mês (até agora)" : "Impostos a recolher (até agora)"} <b>est.</b></span>
                <b style={{ fontSize: 20 }}>{brl(impostoMes)}</b>
                <span className="gz-nota">{pct(impostoMes, receita)} da receita líquida de devoluções</span>
              </div>
              <div className="gz-kpi">
                <span className="gz-nota">{simples ? "DAS projetado do mês" : "Impostos projetados do mês"} <b>est.</b></span>
                <b style={{ fontSize: 20 }}>{fator ? brl(proj(impostoMes)!) : "—"}</b>
                <span className="gz-nota">{simples ? `alíquota efetiva ${atual.simples_aliquota_efetiva.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%` : cred ? "ICMS + diferencial + PIS/COFINS, com os créditos e o saldo do mês anterior" : "ICMS + diferencial + PIS/COFINS, com os créditos"}</span>
              </div>
            </div>

            {simples ? (
              <>
                <span className="gz-nota">
                  Simples Nacional, Anexo I (comércio): alíquota efetiva = (receita dos 12 meses anteriores × alíquota da faixa − parcela a deduzir) ÷ receita dos 12 meses.
                  {!atual.rbt12_por_notas && " A receita de 12 meses ainda usa os pedidos do Tiny nos meses em que as notas antigas não foram importadas (a importação roda toda noite) — por isso é estimativa."}
                  {atual.rbt12 > 3_600_000 && <b style={{ color: "#DC2626" }}> Atenção: receita de 12 meses acima de R$ 3,6 milhões — o ICMS sai do Simples.</b>}
                </span>
                <div className="overflow-x-auto">
                  <table className="gz-table">
                    <thead><tr><th>Mês</th><th className="r">Notas</th><th className="r">Faturamento</th><th className="r">Devoluções</th><th className="r">Receita</th><th className="r">Receita 12 meses</th><th className="r">Alíquota efetiva</th><th className="r">DAS est.</th></tr></thead>
                    <tbody>
                      {meses.filter((m) => m.faturamento > 0 || m.devolucoes > 0).map((m) => (
                        <tr key={m.mes}>
                          <td style={{ fontWeight: 600 }}>{rotuloMes(m.mes)}{m.mes === atual.mes && <span className="gz-nota"> · em andamento</span>}</td>
                          <td className="r">{m.notas}</td><td className="r">{brl(m.faturamento)}</td><td className="r">{brl(m.devolucoes)}</td>
                          <td className="r">{brl(m.faturamento - m.devolucoes)}</td>
                          <td className="r">{brl(m.rbt12)}{!m.rbt12_por_notas && <span className="gz-nota"> est.</span>}</td>
                          <td className="r">{m.simples_aliquota_efetiva.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%</td>
                          <td className="r" style={{ fontWeight: 600 }}>{brl(m.simples_das)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <>
                {cred && <CreditosImpostos empresa={e.apelido} dados={cred} />}
                <span className="gz-nota">
                  {cred && desdeCred ? `Meses anteriores a ${rotuloMes(desdeCred)}, pela conta antiga (sem saldo de um mês para o outro). ` : ""}Lucro Real. Débitos = destacado nas notas de venda. Créditos = ICMS e PIS/COFINS das devoluções, ICMS destacado nas notas de compra e PIS/COFINS de 9,25% sobre as compras sem o ICMS (<b>est.</b>).
                  Diferencial de alíquota e fundo de pobreza são por operação, sem crédito. Saldo credor de um mês não é levado para o seguinte nesta conta.
                  {e.notas_desde && ` Notas a partir de ${diaBR(e.notas_desde)}.`}
                </span>
                <div className="overflow-x-auto">
                  <table className="gz-table">
                    <thead>
                      <tr>
                        <th>Mês</th><th className="r">Faturamento</th><th className="r">Devoluções</th><th className="r">Compras</th>
                        <th className="r">ICMS das vendas</th><th className="r">Créditos de ICMS</th><th className="r">ICMS a recolher</th>
                        <th className="r">Diferencial de alíquota</th><th className="r">Fundo de pobreza</th><th className="r">PIS/COFINS das vendas</th><th className="r">Créditos PIS/COFINS est.</th><th className="r">PIS/COFINS a recolher</th>
                        <th className="r">Total est.</th><th className="r">% da receita</th>
                      </tr>
                    </thead>
                    <tbody>
                      {meses.filter((m) => m.faturamento > 0 && (!desdeCred || m.mes < desdeCred)).map((m) => {
                        const a = apuracaoReal(m);
                        // mês sem nenhum imposto destacado nas vendas = a empresa ainda estava no Simples
                        if (a.debitos === 0) return <tr key={m.mes}><td style={{ fontWeight: 600 }}>{rotuloMes(m.mes)}</td><td className="r">{brl(m.faturamento)}</td><td className="r">{brl(m.devolucoes)}</td><td className="r">{brl(m.compras)}</td><td colSpan={10} className="gz-nota">sem imposto destacado nas notas (empresa no Simples na época)</td></tr>;
                        const cred = (v: number) => (v < 0 ? <span style={{ color: "#16A34A" }} title="Saldo credor">{brl(v)}</span> : brl(v));
                        return (
                          <tr key={m.mes}>
                            <td style={{ fontWeight: 600 }}>{rotuloMes(m.mes)}{m.mes === atual.mes && <span className="gz-nota"> · em andamento</span>}</td>
                            <td className="r">{brl(m.faturamento)}</td><td className="r">{brl(m.devolucoes)}</td>
                            <td className="r" title={`${m.compras_notas} notas de compra`}>{brl(m.compras)}</td>
                            <td className="r">{brl(m.icms)}</td><td className="r">{brl(m.dev_icms + m.compras_icms)}</td><td className="r">{cred(a.icms)}</td>
                            <td className="r">{brl(m.difal)}</td><td className="r">{brl(m.fcp)}</td>
                            <td className="r">{brl(m.pis + m.cofins)}</td><td className="r">{brl(m.dev_pis_cofins + m.compras_pis_cofins_estimado)}</td><td className="r">{cred(a.pisCofins)}</td>
                            <td className="r" style={{ fontWeight: 600 }}>{brl(a.total)}</td>
                            <td className="r">{pct(a.total, m.faturamento - m.devolucoes)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        );
}
