// Aba "Notas de serviço" (07/dez/2026, pedido do dono): as notas de SERVIÇO emitidas contra a
// empresa (NFS-e de prefeitura). Elas não passam pelo Tiny nem pela Receita, então não aparecem
// em "Notas de entrada". Começa pelas notas da Flash (crédito de benefícios), lidas do e-mail.
//
// Cada nota mostra como entra no DRE: pela conta a pagar do Tiny quando existe uma para ela
// (nfse_tomadas.conta_tiny_id, casado pelo banco) ou pela própria nota quando não existe —
// nunca pelos dois. Lê view_nfse_tomadas; nota nova entra pelo XML (nfse_tomada_registrar).
//
// Embaixo, a recarga mensal da Flash: bônus + dias úteis × passagens × tarifa por pessoa
// (flash_recarga_calcular). O sistema só calcula e guarda: o pedido na Flash e o PIX são do dono.
// Só para quem tem o módulo financeiro.
import { Fragment, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";
import { lerNfseXml } from "@/lib/nfse";
import { Spinner } from "@/components/separacao/ui/kit";
import { Copiavel } from "@/components/devolucoes/Copiavel";
import { diaHora, diaMes, hojeBRT } from "./defs";
import { BotaoR, Busca, Pilulas, SeloR, cartaoR, kicker, mini, tnum } from "./pecas";

interface Nota {
  id: number;
  empresa: string;
  prestador_cnpj: string;
  prestador_nome: string;
  numero: string;
  chave_nacional: string | null;
  emitida_em: string;
  dia: string;
  competencia: string;
  situacao: string;
  valor_total: number;
  valor_servicos: number;
  valor_repasse: number;
  iss: number;
  discriminacao: string | null;
  detalhe: { resumo?: string; beneficios?: Array<{ tipo: string; valor: number; depositos: number }> } | null;
  link: string | null;
  origem: string;
  categoria_dre: string;
  grupo_dre: string | null;
  fora_dre: boolean;
  conta_tiny_id: number | null;
  conta_fornecedor: string | null;
  conta_vencimento: string | null;
  dre: "nota" | "conta_tiny" | "fora" | "cancelada";
}

type Janela = "90" | "365" | "tudo";
const CATEGORIAS = ["Pessoal", "Administrativas", "Aluguel", "Embalagem", "Frete/Logística", "Financeiras", "Outras / a classificar"];
const DRE_SELO: Record<Nota["dre"], { nome: string; tom: "g" | "z" | "n" | "r"; dica: string }> = {
  nota: { nome: "pela nota", tom: "z", dica: "Não há conta a pagar no Tiny para esta nota: ela entra no DRE por aqui." },
  conta_tiny: { nome: "conta do Tiny", tom: "g", dica: "Já existe conta a pagar no Tiny com este valor: é ela que entra no DRE (a nota não soma de novo)." },
  fora: { nome: "fora do DRE", tom: "n", dica: "Tirada do DRE." },
  cancelada: { nome: "cancelada", tom: "r", dica: "Nota cancelada na prefeitura." },
};
const cnpjFmt = (c: string) => (c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : c);
const mesNome = (m: string) => {
  const nomes = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  return `${nomes[Number(m.slice(5, 7)) - 1] ?? m.slice(5, 7)}/${m.slice(0, 4)}`;
};

export function NotasServico({ autor, ehAdm }: { autor: string | null; ehAdm: boolean }) {
  const qc = useQueryClient();
  const [janela, setJanela] = useState<Janela>("365");
  const [busca, setBusca] = useState("");
  const [aberta, setAberta] = useState<number | null>(null);
  const [enviando, setEnviando] = useState(false);
  const arquivo = useRef<HTMLInputElement>(null);

  const notasQ = useQuery({
    queryKey: ["compras", "notas-servico", janela],
    queryFn: async (): Promise<Nota[]> => {
      let q = supabaseExternal.from("view_nfse_tomadas")
        .select("id,empresa,prestador_cnpj,prestador_nome,numero,chave_nacional,emitida_em,dia,competencia,situacao,valor_total,valor_servicos,valor_repasse,iss,discriminacao,detalhe,link,origem,categoria_dre,grupo_dre,fora_dre,conta_tiny_id,conta_fornecedor,conta_vencimento,dre")
        .order("dia", { ascending: false }).order("id", { ascending: false }).limit(500);
      if (janela !== "tudo") {
        const d = new Date(`${hojeBRT()}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() - Number(janela));
        q = q.gte("dia", d.toISOString().slice(0, 10));
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as Nota[];
    },
  });

  const notas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    const todas = notasQ.data ?? [];
    if (!termo) return todas;
    const dig = termo.replace(/\D/g, "");
    return todas.filter((n) =>
      n.numero.includes(termo) || n.prestador_nome.toLowerCase().includes(termo) || (dig.length >= 4 && n.prestador_cnpj.includes(dig))
      || (n.detalhe?.resumo ?? "").toLowerCase().includes(termo) || (n.grupo_dre ?? "").toLowerCase().includes(termo));
  }, [notasQ.data, busca]);

  // Poucas dezenas de linhas (uma nota por recarga): a soma dos cartões é a da própria lista.
  const cont = useMemo(() => {
    const c = { n: 0, total: 0, notaN: 0, notaV: 0, contaN: 0, contaV: 0, foraN: 0 };
    for (const n of notas) {
      if (n.dre === "cancelada") continue;
      c.n += 1; c.total += Number(n.valor_total);
      if (n.dre === "nota") { c.notaN += 1; c.notaV += Number(n.valor_total); }
      else if (n.dre === "conta_tiny") { c.contaN += 1; c.contaV += Number(n.valor_total); }
      else c.foraN += 1;
    }
    return c;
  }, [notas]);

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["compras", "notas-servico"] });
    void qc.invalidateQueries({ queryKey: ["compras", "flash-recarga"] });
  };

  async function mudar(n: Nota, patch: Record<string, unknown>, ok: string) {
    const { error } = await supabaseExternal.from("nfse_tomadas")
      .update({ ...patch, atualizado_em: new Date().toISOString(), atualizado_por: autor }).eq("id", n.id);
    if (error) { toast.error("Não consegui salvar", { description: error.message }); return; }
    toast.success(ok);
    recarregar();
  }

  async function subirXml(arquivos: FileList | null) {
    if (!arquivos || arquivos.length === 0) return;
    setEnviando(true);
    let novas = 0, repetidas = 0;
    const falhas: string[] = [];
    try {
      for (const f of Array.from(arquivos)) {
        const texto = await f.text();
        const lida = lerNfseXml(texto);
        if (!lida) { falhas.push(`${f.name}: não é uma nota de serviço que eu saiba ler`); continue; }
        const { data, error } = await supabaseExternal.rpc("nfse_tomada_registrar", { p: { ...lida, xml: texto, origem: "xml" }, p_por: autor });
        if (error) { falhas.push(`${f.name}: ${error.message}`); continue; }
        if ((data as { nova?: boolean } | null)?.nova) novas += 1; else repetidas += 1;
      }
    } finally {
      setEnviando(false);
      if (arquivo.current) arquivo.current.value = "";
    }
    if (novas + repetidas > 0) {
      toast.success(`${novas} ${novas === 1 ? "nota nova" : "notas novas"}${repetidas ? ` · ${repetidas} já ${repetidas === 1 ? "estava" : "estavam"} aqui` : ""}`);
    }
    if (falhas.length) toast.error("Alguns arquivos não entraram", { description: falhas.slice(0, 4).join(" · ") });
    recarregar();
  }

  const cab: React.CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--pm-t3)", textAlign: "left", padding: "10px 14px", borderBottom: "1px solid var(--pm-b)", whiteSpace: "nowrap" };
  const cel: React.CSSProperties = { padding: "11px 14px", borderBottom: "1px solid var(--pm-b)", verticalAlign: "middle" };
  const cartao: React.CSSProperties = { ...cartaoR, borderRadius: 18, flex: "1 1 200px", padding: "12px 16px", display: "flex", flexDirection: "column", gap: 3 };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <section aria-label="Resumo" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <div style={cartao}>
          <span style={kicker}>Notas no período</span>
          <span style={{ fontSize: 20, fontWeight: 700, ...tnum }}>{cont.n} · {formatBRL(cont.total)}</span>
          <span style={mini}>Notas de serviço emitidas contra a empresa</span>
        </div>
        <div style={cartao}>
          <span style={{ ...kicker, color: "var(--pm-at)" }}>No DRE pela nota</span>
          <span style={{ fontSize: 20, fontWeight: 700, ...tnum }}>{cont.notaN} · {formatBRL(cont.notaV)}</span>
          <span style={mini}>Sem conta a pagar no Tiny: a despesa entra por aqui</span>
        </div>
        <div style={cartao}>
          <span style={{ ...kicker, color: "var(--pm-g)" }}>Já no contas a pagar</span>
          <span style={{ fontSize: 20, fontWeight: 700, ...tnum }}>{cont.contaN} · {formatBRL(cont.contaV)}</span>
          <span style={mini}>A conta do Tiny é que conta; a nota não soma de novo</span>
        </div>
      </section>

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <Busca valor={busca} onValor={setBusca} placeholder="Buscar por número, prestador ou CNPJ" />
        <Pilulas<Janela> valor={janela} onValor={setJanela} ops={[
          { id: "90", nome: "90 dias" }, { id: "365", nome: "12 meses" }, { id: "tudo", nome: "Tudo" },
        ]} />
        <span style={{ flex: 1 }} />
        <input ref={arquivo} type="file" accept=".xml,text/xml,application/xml" multiple hidden onChange={(e) => void subirXml(e.target.files)} />
        <BotaoR tom="primario" disabled={enviando} onClick={() => arquivo.current?.click()}>
          {enviando ? "Lendo…" : "Adicionar nota (XML)"}
        </BotaoR>
      </div>

      <div style={{ ...cartaoR, overflow: "hidden" }}>
        {notasQ.isLoading ? (
          <div style={{ padding: 40, display: "grid", placeItems: "center" }}><Spinner /></div>
        ) : notasQ.error ? (
          <div style={{ padding: 24, color: "var(--pm-r)", fontSize: 13 }}>Não consegui ler as notas: {(notasQ.error as Error).message}</div>
        ) : notas.length === 0 ? (
          <div style={{ padding: 28, textAlign: "center", color: "var(--pm-t3)", fontSize: 13 }}>
            Nenhuma nota de serviço neste período. Use “Adicionar nota (XML)” para subir o arquivo que o prestador mandou.
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={{ ...cab, width: 28 }} />
                  <th style={cab}>Nota</th>
                  <th style={cab}>Emissão</th>
                  <th style={cab}>Prestador</th>
                  <th style={cab}>O que é</th>
                  <th style={{ ...cab, textAlign: "right" }}>Valor</th>
                  <th style={{ ...cab, textAlign: "right" }}>Serviço · ISS</th>
                  <th style={cab}>DRE</th>
                </tr>
              </thead>
              <tbody>
                {notas.map((n) => {
                  const ab = aberta === n.id;
                  const selo = DRE_SELO[n.dre];
                  return (
                    <Fragment key={n.id}>
                      <tr className="pm-linha-hv" style={{ cursor: "pointer" }} onClick={() => setAberta(ab ? null : n.id)}>
                        <td style={{ ...cel, paddingRight: 0, color: "var(--pm-t3)" }}>{ab ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</td>
                        <td style={{ ...cel, fontWeight: 600, ...tnum }}>{n.numero}</td>
                        <td style={{ ...cel, ...tnum, whiteSpace: "nowrap" }}>{diaMes(n.dia)}/{n.dia.slice(2, 4)}</td>
                        <td style={cel}>
                          <div style={{ fontWeight: 500 }}>{n.grupo_dre ?? n.prestador_nome}</div>
                          <div style={mini}>{n.prestador_nome}</div>
                        </td>
                        <td style={{ ...cel, maxWidth: 360, color: "var(--pm-t2)" }}>{n.detalhe?.resumo ?? "—"}</td>
                        <td style={{ ...cel, textAlign: "right", fontWeight: 600, ...tnum, whiteSpace: "nowrap" }}>{formatBRL(Number(n.valor_total))}</td>
                        <td style={{ ...cel, textAlign: "right", ...tnum, whiteSpace: "nowrap", color: "var(--pm-t2)" }}>
                          {formatBRL(Number(n.valor_servicos))} · {formatBRL(Number(n.iss))}
                        </td>
                        <td style={cel}>
                          <SeloR tom={selo.tom} title={selo.dica}>{selo.nome}</SeloR>
                          <div style={{ ...mini, marginTop: 2 }}>{n.dre === "fora" || n.dre === "cancelada" ? "" : `${n.categoria_dre} · ${mesNome(n.competencia)}`}</div>
                        </td>
                      </tr>
                      {ab && (
                        <tr>
                          <td colSpan={8} style={{ ...cel, background: "var(--pm-s2)", padding: "14px 18px" }}>
                            <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
                              <div style={{ flex: "2 1 380px", minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                                {n.detalhe?.beneficios && n.detalhe.beneficios.length > 0 && (
                                  <div>
                                    <div style={kicker}>O que foi comprado</div>
                                    {n.detalhe.beneficios.map((b, i) => (
                                      <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0", borderBottom: "1px solid var(--pm-b)", maxWidth: 460 }}>
                                        <span>{b.tipo} <span style={mini}>· {b.depositos} {b.depositos === 1 ? "depósito" : "depósitos"}</span></span>
                                        <span style={{ fontWeight: 600, ...tnum }}>{formatBRL(Number(b.valor))}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                <div style={{ ...mini, lineHeight: 1.5 }}>
                                  Repasse (créditos): <b style={{ color: "var(--pm-t)" }}>{formatBRL(Number(n.valor_repasse))}</b> · serviço do prestador: <b style={{ color: "var(--pm-t)" }}>{formatBRL(Number(n.valor_servicos))}</b> · ISS: <b style={{ color: "var(--pm-t)" }}>{formatBRL(Number(n.iss))}</b>
                                </div>
                                {n.discriminacao && <div style={{ ...mini, lineHeight: 1.5 }}>{n.discriminacao}</div>}
                                <div style={{ ...mini, display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
                                  <span>CNPJ <Copiavel valor={n.prestador_cnpj} oQue="CNPJ">{cnpjFmt(n.prestador_cnpj)}</Copiavel></span>
                                  <span>emitida em {diaHora(n.emitida_em)}</span>
                                  <span>{n.origem === "email_flash" ? "veio do e-mail da Flash" : n.origem === "xml" ? "XML enviado pela tela" : n.origem}</span>
                                  {n.chave_nacional && <span>chave nacional <Copiavel valor={n.chave_nacional} oQue="Chave">{n.chave_nacional.slice(0, 10)}…</Copiavel></span>}
                                </div>
                              </div>
                              <div style={{ flex: "1 1 260px", display: "flex", flexDirection: "column", gap: 8 }}>
                                <div style={kicker}>No DRE</div>
                                {n.dre === "conta_tiny" ? (
                                  <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                                    Entra pela conta a pagar do Tiny ({n.conta_fornecedor?.trim() ?? "—"}, vencimento {diaMes(n.conta_vencimento)}). A nota não soma de novo.
                                  </div>
                                ) : n.dre === "cancelada" ? (
                                  <div style={{ fontSize: 12.5 }}>Nota cancelada: não entra.</div>
                                ) : (
                                  <>
                                    <label style={{ fontSize: 12.5, display: "flex", alignItems: "center", gap: 8 }}>
                                      Categoria
                                      <select value={n.categoria_dre} onClick={(e) => e.stopPropagation()}
                                        onChange={(e) => void mudar(n, { categoria_dre: e.target.value }, `Nota ${n.numero}: categoria ${e.target.value}`)}
                                        style={{ border: "1px solid var(--pm-bc)", borderRadius: 999, padding: "5px 10px", background: "var(--pm-s)", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 12.5 }}>
                                        {(CATEGORIAS.includes(n.categoria_dre) ? CATEGORIAS : [n.categoria_dre, ...CATEGORIAS]).map((c) => <option key={c} value={c}>{c}</option>)}
                                      </select>
                                    </label>
                                    <div style={mini}>Mês do DRE: {mesNome(n.competencia)} (data da emissão)</div>
                                  </>
                                )}
                                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                                  {n.link && <BotaoR pequeno onClick={() => window.open(n.link!, "_blank", "noopener")}>Ver na prefeitura</BotaoR>}
                                  {n.dre !== "cancelada" && n.dre !== "conta_tiny" && (
                                    n.fora_dre
                                      ? <BotaoR pequeno onClick={() => void mudar(n, { fora_dre: false }, `Nota ${n.numero} voltou para o DRE`)}>Pôr no DRE</BotaoR>
                                      : <BotaoR pequeno tom="fantasma" onClick={() => void mudar(n, { fora_dre: true }, `Nota ${n.numero} tirada do DRE`)}>Tirar do DRE</BotaoR>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <RecargaFlash autor={autor} ehAdm={ehAdm} />
    </div>
  );
}

// ───────────────────────── recarga mensal da Flash ─────────────────────────
interface PessoaRecarga {
  id: number; pessoa_id: string; nome: string; bonus: number; dias_uteis: number; ajuste_dias: number;
  passagens_dia: number; tarifa: number; transporte: number; total: number; estado: "calculado" | "feito";
  obs: string | null; feito_em: string | null; feito_por: string | null;
}
interface Recarga {
  mes: string; dias_uteis: number; total: number; pessoas: PessoaRecarga[];
  feriados: Array<{ dia: string; nome: string }>; sem_expediente: Array<{ dia: string; motivo: string }>;
  notas: Array<{ numero: string; dia: string; valor: number }>;
}
interface Regra { pessoa_id: string; bonus: number; tarifa: number; passagens_dia: number; ativo: boolean }

function mesesPerto(): string[] {
  const h = hojeBRT();
  const y = Number(h.slice(0, 4)), m = Number(h.slice(5, 7));
  const out: string[] = [];
  for (let d = -3; d <= 1; d++) {
    const dt = new Date(Date.UTC(y, m - 1 + d, 1));
    out.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

function RecargaFlash({ autor, ehAdm }: { autor: string | null; ehAdm: boolean }) {
  const qc = useQueryClient();
  const [mes, setMes] = useState(() => hojeBRT().slice(0, 7));
  const [ocupado, setOcupado] = useState(false);
  const [verRegra, setVerRegra] = useState(false);
  const [novoDia, setNovoDia] = useState("");
  const [novoMotivo, setNovoMotivo] = useState("");

  const recQ = useQuery({
    queryKey: ["compras", "flash-recarga", mes],
    queryFn: async (): Promise<Recarga> => {
      const { data, error } = await supabaseExternal.rpc("flash_recarga_calcular", { p_mes: mes, p_gravar: false });
      if (error) throw error;
      return data as Recarga;
    },
  });
  const regraQ = useQuery({
    queryKey: ["compras", "flash-recarga", "regra"],
    enabled: verRegra,
    queryFn: async (): Promise<Regra[]> => {
      const { data, error } = await supabaseExternal.from("flash_recarga_regra").select("pessoa_id,bonus,tarifa,passagens_dia,ativo").order("pessoa_id");
      if (error) throw error;
      return (data ?? []) as Regra[];
    },
  });

  const r = recQ.data;
  const feito = !!r && r.pessoas.length > 0 && r.pessoas.every((p) => p.estado === "feito");
  const somaNotas = (r?.notas ?? []).reduce((s, n) => s + Number(n.valor), 0);
  const dif = r ? Number(r.total) - somaNotas : 0;

  async function chamar(fn: string, args: Record<string, unknown>, ok?: string) {
    setOcupado(true);
    const { error } = await supabaseExternal.rpc(fn, args);
    setOcupado(false);
    if (error) { toast.error("Não consegui", { description: error.message }); return false; }
    if (ok) toast.success(ok);
    void qc.invalidateQueries({ queryKey: ["compras", "flash-recarga"] });
    return true;
  }
  async function addDia() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(novoDia) || !novoMotivo.trim()) { toast.error("Informe o dia e o motivo"); return; }
    const { error } = await supabaseExternal.from("dias_sem_expediente").insert({ dia: novoDia, motivo: novoMotivo.trim(), criado_por: autor });
    if (error) { toast.error("Não consegui salvar o dia", { description: error.message }); return; }
    setNovoDia(""); setNovoMotivo("");
    await chamar("flash_recarga_calcular", { p_mes: novoDia.slice(0, 7), p_gravar: true }, "Dia sem expediente salvo e mês recalculado");
  }
  async function tirarDia(dia: string) {
    const { error } = await supabaseExternal.from("dias_sem_expediente").delete().eq("dia", dia);
    if (error) { toast.error("Não consegui tirar o dia", { description: error.message }); return; }
    await chamar("flash_recarga_calcular", { p_mes: dia.slice(0, 7), p_gravar: true }, "Dia voltou a contar e o mês foi recalculado");
  }

  const cab: React.CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: ".05em", textTransform: "uppercase", color: "var(--pm-t3)", textAlign: "left", padding: "8px 12px", borderBottom: "1px solid var(--pm-b)", whiteSpace: "nowrap" };
  const cel: React.CSSProperties = { padding: "10px 12px", borderBottom: "1px solid var(--pm-b)", verticalAlign: "middle" };
  const campo: React.CSSProperties = { border: "1px solid var(--pm-bc)", borderRadius: 999, padding: "5px 10px", background: "var(--pm-s)", color: "var(--pm-t)", fontFamily: "inherit", fontSize: 12.5 };

  return (
    <section style={{ ...cartaoR, padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 15, fontWeight: 600 }}>Recarga da Flash do mês</div>
          <div style={mini}>Bônus + dias úteis × passagens × tarifa, por pessoa. O sistema calcula no dia 1 e guarda; o pedido na Flash e o PIX são feitos por você.</div>
        </div>
        <select value={mes} onChange={(e) => setMes(e.target.value)} aria-label="Mês" style={campo}>
          {mesesPerto().map((m) => <option key={m} value={m}>{mesNome(m)}</option>)}
        </select>
        {feito ? <SeloR tom="g">feita</SeloR> : r && r.pessoas.length > 0 ? <SeloR tom="a">a fazer</SeloR> : null}
      </div>

      {recQ.isLoading ? (
        <div style={{ padding: 20, display: "grid", placeItems: "center" }}><Spinner /></div>
      ) : recQ.error ? (
        <div style={{ color: "var(--pm-r)", fontSize: 13 }}>Não consegui calcular: {(recQ.error as Error).message}</div>
      ) : !r || r.pessoas.length === 0 ? (
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
          <span>{mesNome(mes)} ainda não foi calculado ({r?.dias_uteis ?? "?"} dias úteis).</span>
          <BotaoR pequeno tom="primario" disabled={ocupado} onClick={() => void chamar("flash_recarga_calcular", { p_mes: mes, p_gravar: true }, `${mesNome(mes)} calculado`)}>Calcular agora</BotaoR>
        </div>
      ) : (
        <>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr>
                  <th style={cab}>Pessoa</th>
                  <th style={{ ...cab, textAlign: "right" }}>Bônus</th>
                  <th style={{ ...cab, textAlign: "center" }}>Dias</th>
                  <th style={{ ...cab, textAlign: "right" }}>Passagens</th>
                  <th style={{ ...cab, textAlign: "right" }}>Transporte</th>
                  <th style={{ ...cab, textAlign: "right" }}>Total a creditar</th>
                </tr>
              </thead>
              <tbody>
                {r.pessoas.map((p) => {
                  const dias = Math.max(0, p.dias_uteis + p.ajuste_dias);
                  return (
                    <tr key={p.id}>
                      <td style={{ ...cel, fontWeight: 600 }}>{p.nome}</td>
                      <td style={{ ...cel, textAlign: "right", ...tnum }}>{formatBRL(Number(p.bonus))}</td>
                      <td style={{ ...cel, textAlign: "center", ...tnum, whiteSpace: "nowrap" }}>
                        {p.estado === "calculado" && (
                          <button type="button" disabled={ocupado} aria-label={`Um dia a menos para ${p.nome}`} className="pm-hv"
                            onClick={() => void chamar("flash_recarga_ajustar", { p_id: p.id, p_ajuste_dias: p.ajuste_dias - 1, p_obs: p.obs })}
                            style={{ ...campo, padding: "2px 9px", cursor: "pointer", marginRight: 6 }}>−</button>
                        )}
                        <b>{dias}</b>
                        {p.ajuste_dias !== 0 && <span style={mini}> ({p.dias_uteis} {p.ajuste_dias > 0 ? "+" : "−"} {Math.abs(p.ajuste_dias)})</span>}
                        {p.estado === "calculado" && (
                          <button type="button" disabled={ocupado} aria-label={`Um dia a mais para ${p.nome}`} className="pm-hv"
                            onClick={() => void chamar("flash_recarga_ajustar", { p_id: p.id, p_ajuste_dias: p.ajuste_dias + 1, p_obs: p.obs })}
                            style={{ ...campo, padding: "2px 9px", cursor: "pointer", marginLeft: 6 }}>+</button>
                        )}
                      </td>
                      <td style={{ ...cel, textAlign: "right", ...tnum, color: "var(--pm-t2)", whiteSpace: "nowrap" }}>{p.passagens_dia} × {formatBRL(Number(p.tarifa))}</td>
                      <td style={{ ...cel, textAlign: "right", ...tnum }}>{formatBRL(Number(p.transporte))}</td>
                      <td style={{ ...cel, textAlign: "right", fontWeight: 700, ...tnum }}>{formatBRL(Number(p.total))}</td>
                    </tr>
                  );
                })}
                <tr>
                  <td colSpan={5} style={{ ...cel, borderBottom: 0, textAlign: "right", color: "var(--pm-t3)" }}>Total do pedido na Flash</td>
                  <td style={{ ...cel, borderBottom: 0, textAlign: "right", fontWeight: 700, fontSize: 15, ...tnum }}>{formatBRL(Number(r.total))}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div style={{ ...mini, lineHeight: 1.6 }}>
            {r.dias_uteis} dias úteis em {mesNome(r.mes)} (segunda a sexta
            {r.feriados.length > 0 ? `, fora ${r.feriados.map((f) => `${diaMes(f.dia)} ${f.nome}`).join(", ")}` : ""}
            {r.sem_expediente.length > 0 ? `; sem expediente: ${r.sem_expediente.map((s) => `${diaMes(s.dia)} ${s.motivo}`).join(", ")}` : ""}).
            {" "}Use − e + para descontar falta, férias ou somar um dia de alguém.
            {r.notas.length > 0 && (
              <>
                <br />Nota da Flash neste mês: {r.notas.map((n) => `nº ${n.numero} de ${diaMes(n.dia)} (${formatBRL(Number(n.valor))})`).join(" · ")}.
                {Math.abs(dif) >= 0.01
                  ? <b style={{ color: "var(--pm-am)" }}> A conta dá {formatBRL(Math.abs(dif))} {dif > 0 ? "a mais" : "a menos"} que o que foi pago.</b>
                  : <b style={{ color: "var(--pm-g)" }}> Bate com a conta.</b>}
              </>
            )}
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {!feito && <BotaoR pequeno disabled={ocupado} onClick={() => void chamar("flash_recarga_calcular", { p_mes: mes, p_gravar: true }, "Recalculado")}>Recalcular</BotaoR>}
            {feito
              ? <BotaoR pequeno tom="fantasma" disabled={ocupado} onClick={() => void chamar("flash_recarga_marcar", { p_mes: mes, p_feito: false, p_por: autor }, "Voltou para “a fazer”")}>Desfazer “feita”</BotaoR>
              : <BotaoR pequeno tom="primario" disabled={ocupado} onClick={() => void chamar("flash_recarga_marcar", { p_mes: mes, p_feito: true, p_por: autor }, `Recarga de ${mesNome(mes)} marcada como feita`)}>Já fiz o pedido na Flash</BotaoR>}
            <BotaoR pequeno tom="fantasma" onClick={() => setVerRegra((v) => !v)}>{verRegra ? "Esconder regras e dias sem expediente" : "Regras e dias sem expediente"}</BotaoR>
          </div>
        </>
      )}

      {verRegra && (
        <div style={{ display: "flex", gap: 24, flexWrap: "wrap", borderTop: "1px solid var(--pm-b)", paddingTop: 12 }}>
          <div style={{ flex: "1 1 320px", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={kicker}>Regra por pessoa</div>
            {regraQ.isLoading ? <Spinner /> : (regraQ.data ?? []).map((g) => (
              <RegraLinha key={g.pessoa_id} regra={g} nome={r?.pessoas.find((p) => p.pessoa_id === g.pessoa_id)?.nome ?? g.pessoa_id} podeEditar={ehAdm} campo={campo}
                onSalvar={(b, t, ps) => chamar("flash_regra_salvar", { p_pessoa: g.pessoa_id, p_bonus: b, p_tarifa: t, p_passagens: ps, p_ativo: g.ativo, p_por: autor }, "Regra salva. Recalcule o mês para valer.")} />
            ))}
            {!ehAdm && <div style={mini}>Só o administrador muda a regra.</div>}
          </div>
          <div style={{ flex: "1 1 320px", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={kicker}>Dias sem expediente em {mesNome(mes)}</div>
            {(r?.sem_expediente ?? []).length === 0 && <div style={mini}>Nenhum. Feriado nacional já é descontado sozinho; cadastre aqui recesso, feriado da cidade ou emenda.</div>}
            {(r?.sem_expediente ?? []).map((s) => (
              <div key={s.dia} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13 }}>
                <span style={tnum}>{diaMes(s.dia)}</span><span style={{ flex: 1 }}>{s.motivo}</span>
                <BotaoR pequeno tom="fantasma" onClick={() => void tirarDia(s.dia)}>tirar</BotaoR>
              </div>
            ))}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input type="date" value={novoDia} onChange={(e) => setNovoDia(e.target.value)} aria-label="Dia sem expediente" style={campo} />
              <input value={novoMotivo} onChange={(e) => setNovoMotivo(e.target.value)} placeholder="Motivo (recesso, feriado…)" aria-label="Motivo" style={{ ...campo, flex: "1 1 140px", minWidth: 0 }} />
              <BotaoR pequeno onClick={() => void addDia()}>Adicionar</BotaoR>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function RegraLinha({ regra, nome, podeEditar, campo, onSalvar }: {
  regra: Regra; nome: string; podeEditar: boolean; campo: React.CSSProperties;
  onSalvar: (bonus: number, tarifa: number, passagens: number) => Promise<boolean>;
}) {
  const [bonus, setBonus] = useState(String(regra.bonus).replace(".", ","));
  const [tarifa, setTarifa] = useState(String(regra.tarifa).replace(".", ","));
  const [pass, setPass] = useState(String(regra.passagens_dia));
  const ler = (s: string) => Number(s.replace(/\./g, "").replace(",", "."));
  const mudou = ler(bonus) !== Number(regra.bonus) || ler(tarifa) !== Number(regra.tarifa) || Number(pass) !== regra.passagens_dia;
  const valido = Number.isFinite(ler(bonus)) && ler(bonus) >= 0 && Number.isFinite(ler(tarifa)) && ler(tarifa) >= 0 && Number.isInteger(Number(pass)) && Number(pass) >= 0 && Number(pass) <= 8;
  const largo: React.CSSProperties = { ...campo, width: 86, textAlign: "right" };
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
      <span style={{ fontWeight: 600, minWidth: 80 }}>{nome}</span>
      <label style={mini}>bônus R$ <input value={bonus} disabled={!podeEditar} onChange={(e) => setBonus(e.target.value)} inputMode="decimal" style={largo} /></label>
      <label style={mini}>passagem R$ <input value={tarifa} disabled={!podeEditar} onChange={(e) => setTarifa(e.target.value)} inputMode="decimal" style={{ ...largo, width: 66 }} /></label>
      <label style={mini}>por dia <input value={pass} disabled={!podeEditar} onChange={(e) => setPass(e.target.value)} inputMode="numeric" style={{ ...largo, width: 46 }} /></label>
      {podeEditar && mudou && <BotaoR pequeno tom="primario" disabled={!valido} onClick={() => void onSalvar(ler(bonus), ler(tarifa), Number(pass))}>Salvar</BotaoR>}
    </div>
  );
}
