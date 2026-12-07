// Fiscal › Impostos: conta dos CRÉDITOS (ICMS, PIS, COFINS) com o saldo levado de um mês ao outro.
// RPC fiscal_creditos (docs/fiscal-creditos.sql). O saldo de abertura vem do recibo da EFD que a contabilidade
// transmitiu (fiscal_efd_declarado); cada compra dá ou não crédito pela classe do fornecedor, que se muda aqui.
// Enquanto a função não existe no banco, o bloco não aparece (a tela segue com a conta antiga).
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { usePerfil } from "@/hooks/usePerfil";
import { diaBR, fmtCnpj } from "@/lib/fiscal";

type Conta = { saldo_anterior: number; debitos: number; credito_compras: number; credito_devolucoes: number; recolher: number; saldo_credor: number };
type Compra = {
  chave: string; dia: string; numero: string; fornecedor: string; cnpj: string; uf: string | null; natureza: string | null; valor: number;
  classe: string; origem: string; bonificacao: boolean; sem_itens: boolean; motivo: string | null;
  icms_nota: number; base_pis_cofins: number; credito_icms: number; credito_pis: number; credito_cofins: number; manual: boolean;
};
type Declarado = {
  icms_debitos: number | null; icms_creditos: number | null; icms_recolher: number | null; icms_saldo_credor: number | null;
  difal_recolher: number | null; fcp_recolher: number | null;
  pis_apurado: number | null; pis_recolher: number | null; pis_saldo_credor: number | null;
  cofins_apurado: number | null; cofins_recolher: number | null; cofins_saldo_credor: number | null; fonte: string | null; competencia?: string;
};
export type MesCredito = {
  mes: string; em_andamento: boolean; faturamento: number; devolucoes: number; devolucoes_notas: number;
  icms: Conta; pis: Conta; cofins: Conta;
  destino: { debitos: number; devolucoes: number; recolher: number };
  /** diferencial de alíquota e fundo de pobreza, cada um à parte (destino = a soma dos dois) */
  difal?: { debitos: number; devolucoes: number; recolher: number };
  fcp?: { debitos: number; devolucoes: number; recolher: number };
  pis_cofins_base: { vendas_sem_icms: number; a_zero: number; destacado_nas_notas: number };
  compras: Compra[]; declarado: Declarado | null;
};
export type RespCreditos = { empresa: string; abertura: Declarado | null; ncm_zero: { ncm: string; motivo: string }[]; meses: MesCredito[] };

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const rotuloMes = (m: string) => `${MESES[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
const brl = (v: number | null | undefined) => formatBRL(Math.round(Number(v ?? 0) * 100) / 100);
const CLASSES: { k: string; nome: string }[] = [
  { k: "mercadoria", nome: "Mercadoria (dá crédito)" },
  { k: "insumo", nome: "Embalagem ou matéria-prima (dá crédito)" },
  { k: "ativo", nome: "Máquina ou equipamento (sem crédito aqui)" },
  { k: "consumo", nome: "Uso e consumo (sem crédito)" },
];
const NOME_CLASSE: Record<string, string> = { mercadoria: "mercadoria", insumo: "embalagem / matéria-prima", ativo: "máquina / equipamento", consumo: "uso e consumo", conferir: "a conferir" };

export const totalRecolher = (m: MesCredito) => m.icms.recolher + m.destino.recolher + m.pis.recolher + m.cofins.recolher;

export function useCreditos(apelido: string, ligado: boolean) {
  return useQuery({
    queryKey: ["fiscal-creditos", apelido],
    enabled: ligado,
    retry: false,
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("fiscal_creditos", { p_empresa: apelido });
      if (error) throw error;
      return data as RespCreditos;
    },
  });
}

function LinhaConta({ nome, c }: { nome: string; c: Conta }) {
  return (
    <tr>
      <td style={{ fontWeight: 600 }}>{nome}</td>
      <td className="r">{brl(c.saldo_anterior)}</td>
      <td className="r">{brl(c.debitos)}</td>
      <td className="r">{brl(c.credito_compras)}</td>
      <td className="r">{brl(c.credito_devolucoes)}</td>
      <td className="r" style={{ fontWeight: 600 }}>{brl(c.recolher)}</td>
      <td className="r" style={{ color: c.saldo_credor > 0 ? "#16A34A" : undefined }}>{brl(c.saldo_credor)}</td>
    </tr>
  );
}

function ComprasDoMes({ m, empresa }: { m: MesCredito; empresa: string }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const [salvando, setSalvando] = useState<string | null>(null);
  const conferir = m.compras.filter((c) => c.classe === "conferir" && c.valor >= 300);

  async function marcar(c: Compra, classe: string) {
    if (!classe || classe === c.classe) return;
    setSalvando(c.cnpj);
    const { error } = await supabaseExternal.from("fiscal_credito_fornecedor").upsert(
      { emit_doc: c.cnpj, nome: c.fornecedor, classe, motivo: "marcado na tela de impostos", por: perfil?.nome ?? null, em: new Date().toISOString() },
      { onConflict: "emit_doc" },
    );
    setSalvando(null);
    if (error) { toast.error(`Não foi possível marcar o fornecedor: ${error.message}`); return; }
    toast.success(`${c.fornecedor}: ${NOME_CLASSE[classe]}. Vale para todas as notas dele.`);
    void qc.invalidateQueries({ queryKey: ["fiscal-creditos", empresa] });
  }

  return (
    <div className="flex flex-col gap-2" style={{ padding: "4px 0 12px 22px" }}>
      {conferir.length > 0 && (
        <span className="gz-nota" style={{ color: "#B45309" }}>
          {conferir.length} nota{conferir.length === 1 ? "" : "s"} de R$ 300 ou mais sem ordem de compra: sem crédito até alguém dizer o que é.
        </span>
      )}
      <div className="overflow-x-auto">
        <table className="gz-table">
          <thead>
            <tr>
              <th>Dia</th><th>Nota</th><th>Fornecedor</th><th className="r">Valor</th><th>O que é</th>
              <th className="r">ICMS na nota</th><th className="r">Crédito de ICMS</th><th className="r">Crédito de PIS/COFINS</th>
            </tr>
          </thead>
          <tbody>
            {m.compras.map((c) => (
              <tr key={c.chave}>
                <td>{diaBR(c.dia)}</td>
                <td>{String(c.numero ?? "").replace(/^0+/, "")}</td>
                <td title={`${fmtCnpj(c.cnpj)} · ${c.natureza ?? ""}`}>
                  {c.fornecedor}
                  {c.bonificacao && <span className="gz-nota"> · bonificação (só ICMS)</span>}
                  {c.sem_itens && <span className="gz-nota" style={{ color: "#DC2626" }}> · itens da nota ainda não lidos</span>}
                </td>
                <td className="r">{brl(c.valor)}</td>
                <td>
                  <select
                    className="gz-btn" style={{ height: 30, padding: "0 8px", fontSize: 13, maxWidth: 250, color: c.classe === "conferir" ? "#B45309" : undefined }}
                    value={c.classe === "conferir" ? "" : c.classe} disabled={salvando === c.cnpj}
                    title={c.origem} onChange={(ev) => void marcar(c, ev.target.value)}
                  >
                    {c.classe === "conferir" && <option value="">A conferir (sem crédito)</option>}
                    {CLASSES.map((x) => <option key={x.k} value={x.k}>{x.nome}</option>)}
                  </select>
                </td>
                <td className="r">{brl(c.icms_nota)}</td>
                <td className="r">{brl(c.credito_icms)}</td>
                <td className="r">{brl(c.credito_pis + c.credito_cofins)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CreditosImpostos({ empresa, dados }: { empresa: string; dados: RespCreditos }) {
  const [aberto, setAberto] = useState<string | null>(null);
  const meses = [...dados.meses].sort((a, b) => b.mes.localeCompare(a.mes));
  const ab = dados.abertura;
  if (!meses.length) return null;
  return (
    <div className="flex flex-col gap-3">
      <span className="gz-nota">
        Lucro Real, com os créditos e o saldo levado de um mês ao outro.
        {ab && <> Saldo de partida = recibos da contabilidade de {ab.competencia ? rotuloMes(ab.competencia) : ""}: ICMS {brl(ab.icms_saldo_credor)} · PIS {brl(ab.pis_saldo_credor)} · COFINS {brl(ab.cofins_saldo_credor)}.</>}
        {" "}ICMS: débito das vendas menos o crédito das compras e das devoluções. PIS 1,65% e COFINS 7,6% sobre o valor sem o ICMS.
        {dados.ncm_zero.length > 0
          ? ` Vendas com PIS/COFINS a zero: NCM ${dados.ncm_zero.map((z) => z.ncm).join(", ")}.`
          : " Nenhum produto está marcado com PIS/COFINS a zero: todas as vendas contam."}
        {" "}Diferencial de alíquota e fundo de pobreza são pagos à parte, por estado. A compra entra pela data da nota; a contabilidade usa a data de entrada. A apuração oficial é a da contabilidade.
      </span>
      {meses.map((m) => {
        const total = totalRecolher(m);
        const receita = m.faturamento - m.devolucoes;
        const d = m.declarado;
        return (
          <div key={m.mes} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <b style={{ fontSize: 15 }}>{rotuloMes(m.mes)}</b>
              {m.em_andamento && <span className="gz-nota">em andamento</span>}
              <span className="gz-nota">faturado {brl(m.faturamento)} · devoluções {brl(m.devolucoes)}</span>
              <span style={{ fontWeight: 600 }}>A recolher: {brl(total)}</span>
              <span className="gz-nota">{receita > 0 ? `${((total / receita) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% da receita` : ""}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="gz-table">
                <thead>
                  <tr>
                    <th>Imposto</th><th className="r">Saldo que veio do mês anterior</th><th className="r">Débito das vendas</th>
                    <th className="r">Crédito das compras</th><th className="r">Crédito das devoluções</th><th className="r">A recolher</th><th className="r">Saldo para o mês seguinte</th>
                  </tr>
                </thead>
                <tbody>
                  <LinhaConta nome="ICMS" c={m.icms} />
                  <LinhaConta nome="PIS" c={m.pis} />
                  <LinhaConta nome="COFINS" c={m.cofins} />
                  {(m.difal && m.fcp
                    ? [{ nome: "Diferencial de alíquota", x: m.difal }, { nome: "Fundo de pobreza", x: m.fcp }]
                    : [{ nome: "Diferencial + fundo de pobreza", x: m.destino }]
                  ).map((l) => (
                    <tr key={l.nome}>
                      <td style={{ fontWeight: 600 }}>{l.nome}</td>
                      <td className="r">—</td><td className="r">{brl(l.x.debitos)}</td><td className="r">—</td>
                      <td className="r">{brl(l.x.devolucoes)}</td><td className="r" style={{ fontWeight: 600 }}>{brl(l.x.recolher)}</td><td className="r">—</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {d && (
              <span className="gz-nota">
                Declarado pela contabilidade neste mês: ICMS débitos {brl(d.icms_debitos)}, créditos {brl(d.icms_creditos)}, a recolher {brl(d.icms_recolher)}, saldo {brl(d.icms_saldo_credor)} ·
                diferencial {brl(d.difal_recolher)} e fundo de pobreza {brl(d.fcp_recolher)} a recolher ·
                PIS {brl(d.pis_apurado)} e COFINS {brl(d.cofins_apurado)} apurados, saldo {brl(d.pis_saldo_credor)} e {brl(d.cofins_saldo_credor)}. O mês seguinte parte do saldo declarado.
              </span>
            )}
            <button type="button" className="gz-btn gz-btn--text" style={{ alignSelf: "flex-start" }} onClick={() => setAberto(aberto === m.mes ? null : m.mes)}>
              {aberto === m.mes ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              {m.compras.length} nota{m.compras.length === 1 ? "" : "s"} de compra · crédito de ICMS {brl(m.icms.credito_compras)} · de PIS/COFINS {brl(m.pis.credito_compras + m.cofins.credito_compras)}
            </button>
            {aberto === m.mes && <ComprasDoMes m={m} empresa={empresa} />}
          </div>
        );
      })}
    </div>
  );
}
