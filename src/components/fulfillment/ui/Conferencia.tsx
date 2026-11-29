import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { LOGO, ddmm, hojeSP, int } from "@/components/dashboard/formato";
import { NOME_EMP, nomeConta } from "@/components/fulfillment/ui/Cabecalho";
import { RecebimentoAmazon } from "@/components/fulfillment/EnviosIntegracao";
import { HostDialogosSep, confirmarSep } from "@/components/separacao/ui/dialogos";
import { usePerfil } from "@/hooks/usePerfil";
import { supabaseExternal } from "@/integrations/supabase/external-client";

// ============================================================================
// Fulfillment › Conferência (29/nov/2026, pedido do dono): depois que o envio
// sai, quanto o CD do marketplace recebeu de cada SKU × quanto enviamos.
// As contas (enviado, falta, sobra, situação) vêm das views
// view_fulfillment_conferencia e _itens; aqui só exibe e grava o recebido.
// Não mexe no Tiny. SQL em docs/fulfillment-conferencia.sql.
// ============================================================================

type Situacao = "pendente" | "andamento" | "diferenca" | "ok";
interface EnvioConf {
  id: string; numero: string | null; marketplace: string; empresa: string; centro: string | null; status: string;
  dia: string; arquivado_em: string | null; arquivado_por: string | null; estoque_lancado_em: string | null;
  full_conferido_em: string | null; full_conferido_por: string | null;
  n_itens: number; n_conferidos: number; enviado: number; recebido: number; falta: number; sobra: number;
  base: "separado" | "planejado"; situacao: Situacao;
}
interface ItemConf {
  id: string; sku: string | null; sku_origem: string | null; titulo: string | null;
  qtd_enviada: number; qtd_recebida: number | null; obs_recebimento: string | null; diferenca: number | null;
}
type Filtro = "abertos" | "diferenca" | "ok" | "todos";

const SIT: Record<Situacao, { t: string; cor: string; fundo: string }> = {
  pendente: { t: "A conferir", cor: "var(--pm-t2)", fundo: "var(--pm-s2)" },
  andamento: { t: "Conferindo", cor: "var(--pm-am)", fundo: "var(--pm-ams)" },
  diferenca: { t: "Com diferença", cor: "var(--pm-r)", fundo: "var(--pm-rs)" },
  ok: { t: "Conferido, tudo certo", cor: "var(--pm-g)", fundo: "var(--pm-gs)" },
};
const MONO = "pm-mono";
const caixa: CSSProperties = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14 };
const campo: CSSProperties = { height: 38, borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", padding: "0 10px", fontSize: 13, color: "var(--pm-t)" };
const botao: CSSProperties = { height: 38, padding: "0 14px", borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", cursor: "pointer", fontSize: 13, fontWeight: 500 };
const rotulo = (n: string | null) => (n ? (/^\d+$/.test(n) ? `#${n}` : n) : "(sem nº)");
const ehFba = (e: EnvioConf) => e.marketplace === "amazon" && /^FBA[0-9A-Z]{6,}$/.test(e.numero ?? "");

function Selo({ s }: { s: Situacao }) {
  return <span style={{ fontSize: 11.5, fontWeight: 600, padding: "2px 8px", borderRadius: 6, background: SIT[s].fundo, color: SIT[s].cor, whiteSpace: "nowrap" }}>{SIT[s].t}</span>;
}

export function ConferenciaTab({ emp, mkt, onAbrirEnvio }: { emp: string; mkt: string; onAbrirEnvio: (id: string) => void }) {
  const [filtro, setFiltro] = useState<Filtro>("abertos");
  const [dias, setDias] = useState(60);
  const [busca, setBusca] = useState("");
  const [aberto, setAberto] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["fulfillment", "conferencia"],
    staleTime: 60_000,
    refetchOnMount: true,
    queryFn: async () => {
      const todos: EnvioConf[] = [];
      for (let de = 0; ; de += 1000) {
        const { data, error } = await supabaseExternal.from("view_fulfillment_conferencia").select("*")
          .order("dia", { ascending: false }).order("id").range(de, de + 999);
        if (error) throw error;
        todos.push(...((data ?? []) as EnvioConf[]));
        if ((data ?? []).length < 1000) return todos;
      }
    },
  });

  const b = busca.trim().replace(/^#/, "").toLowerCase();
  const corte = new Date(Date.parse(`${hojeSP()}T12:00:00Z`) - dias * 86_400_000).toISOString().slice(0, 10);
  // procurar pelo número vale para qualquer data, situação, conta e marketplace
  const noPeriodo = (q.data ?? []).filter((e) => (b
    ? (e.numero ?? "").toLowerCase().includes(b)
    : e.dia >= corte && (emp === "todas" || e.empresa === emp) && (mkt === "todos" || e.marketplace === mkt)));
  const emFiltro = (e: EnvioConf, f: Filtro) => f === "todos" || (f === "abertos" ? e.situacao === "pendente" || e.situacao === "andamento" : e.situacao === f);
  const lista = b ? noPeriodo : noPeriodo.filter((e) => emFiltro(e, filtro));
  const sel = (q.data ?? []).find((e) => e.id === aberto);

  if (sel) return <Detalhe key={sel.id} envio={sel} onVoltar={() => setAberto(null)} onAbrirEnvio={onAbrirEnvio} />;

  const chips: Array<{ id: Filtro; t: string }> = [
    { id: "abertos", t: "A conferir" }, { id: "diferenca", t: "Com diferença" }, { id: "ok", t: "Tudo certo" }, { id: "todos", t: "Todos" },
  ];
  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 12, color: "var(--pm-t)", fontSize: 13 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Número do envio (ex.: 80211200)" aria-label="Número do envio" style={{ ...campo, flex: "1 1 240px", maxWidth: 320 }} />
        {chips.map((c) => {
          const on = !b && filtro === c.id;
          return (
            <button key={c.id} type="button" disabled={!!b} onClick={() => setFiltro(c.id)}
              style={{ ...botao, height: 34, opacity: b ? 0.5 : 1, background: on ? "var(--pm-a)" : "var(--pm-s)", color: on ? "var(--pm-oa)" : "var(--pm-t)", fontWeight: on ? 600 : 500 }}>
              {c.t} · {noPeriodo.filter((e) => emFiltro(e, c.id)).length}
            </button>
          );
        })}
        <select value={dias} disabled={!!b} onChange={(e) => setDias(Number(e.target.value))} aria-label="Período" style={{ ...campo, height: 34, marginLeft: "auto" }}>
          <option value={30}>30 dias</option><option value={60}>60 dias</option><option value={90}>90 dias</option><option value={3650}>Tudo</option>
        </select>
      </div>

      {q.isLoading && <div style={{ ...caixa, padding: 20, color: "var(--pm-t2)" }}>Lendo os envios…</div>}
      {q.error && (
        <div style={{ ...caixa, padding: 16, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", color: "var(--pm-r)" }}>
          Não deu para ler os envios: {(q.error as Error).message}
          <button type="button" style={botao} onClick={() => void q.refetch()}>Tentar de novo</button>
        </div>
      )}
      {q.data && lista.length === 0 && (
        <div style={{ ...caixa, padding: 20, color: "var(--pm-t2)" }}>
          {b ? "Nenhum envio com esse número. Aparecem os marcados como enviados e os que já passaram da data de coleta com itens contados." : "Nenhum envio aqui com esses filtros."}
        </div>
      )}
      {lista.length > 0 && (
        <div style={{ ...caixa, overflow: "hidden" }}>
          {lista.map((e, i) => (
            <button key={e.id} type="button" className="pm-linha-hv" onClick={() => setAberto(e.id)}
              style={{ width: "100%", border: 0, borderTop: i ? "1px solid var(--pm-b)" : 0, background: "transparent", color: "var(--pm-t)", cursor: "pointer", textAlign: "left", padding: "11px 14px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 14px", fontSize: 13 }}>
              <span style={{ width: 20, height: 20, borderRadius: 5, flex: "none", background: LOGO[e.marketplace] ? `#fff url(${LOGO[e.marketplace]}) center/contain no-repeat` : "var(--pm-s2)" }} />
              <span style={{ display: "flex", flexDirection: "column", flex: "1 1 210px", minWidth: 0 }}>
                <b className={MONO} style={{ fontWeight: 600 }}>{rotulo(e.numero)}</b>
                <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{nomeConta(e.marketplace, e.empresa)} · coleta {ddmm(e.dia)}{e.arquivado_em ? " · arquivado" : ""}</span>
              </span>
              <span style={{ flex: "1 1 180px", display: "flex", flexDirection: "column" }}>
                <span><b className={MONO} style={{ fontWeight: 600 }}>{int(e.enviado)}</b> un enviadas</span>
                <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{e.n_conferidos} de {e.n_itens} SKUs conferidos{e.falta > 0 ? ` · faltam ${int(e.falta)}` : ""}{e.sobra > 0 ? ` · sobram ${int(e.sobra)}` : ""}</span>
              </span>
              <span style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {!e.estoque_lancado_em && <span style={{ fontSize: 11.5, fontWeight: 600, padding: "2px 8px", borderRadius: 6, background: "var(--pm-ams)", color: "var(--pm-am)" }}>sem lançamento no Tiny</span>}
                <Selo s={e.situacao} />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Detalhe({ envio, onVoltar, onAbrirEnvio }: { envio: EnvioConf; onVoltar: () => void; onAbrirEnvio: (id: string) => void }) {
  const qc = useQueryClient();
  const { perfil } = usePerfil();
  const [ocupado, setOcupado] = useState(false);
  const gravando = useRef(0);
  const chave = ["fulfillment", "conferencia-itens", envio.id];
  const q = useQuery({
    queryKey: chave,
    staleTime: 0,
    refetchOnMount: true,
    placeholderData: undefined, // o padrão do app mostraria os itens do envio anterior
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_fulfillment_conferencia_itens")
        .select("id,sku,sku_origem,titulo,qtd_enviada,qtd_recebida,obs_recebimento,diferenca").eq("envio_id", envio.id).order("ordem").order("id");
      if (error) throw error;
      return (data ?? []) as ItemConf[];
    },
  });
  const itens = q.data ?? [];
  const skus = [...new Set(itens.map((i) => i.sku).filter((s): s is string => !!s))].sort();
  const fotosQ = useQuery({
    queryKey: ["fulfillment", "conferencia-fotos", skus.join(",")],
    enabled: skus.length > 0,
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("view_foto_produto").select("sku,foto").in("sku", skus);
      if (error) throw error;
      return Object.fromEntries(((data ?? []) as Array<{ sku: string; foto: string | null }>).map((r) => [r.sku, r.foto]));
    },
  });

  const concluido = !!envio.full_conferido_em;
  const reler = () => Promise.all([qc.invalidateQueries({ queryKey: chave }), qc.invalidateQueries({ queryKey: ["fulfillment", "conferencia"] })]);

  async function salvar(it: ItemConf, patch: { qtd_recebida?: number | null; obs_recebimento?: string | null }) {
    gravando.current += 1;
    setOcupado(true);
    try {
      const { data, error } = await supabaseExternal.from("fulfillment_envio_itens").update(patch).eq("id", it.id).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("o item não existe mais neste envio");
    } catch (e) {
      toast.error("Não salvou", { description: (e as Error).message });
    } finally {
      await reler();
      gravando.current -= 1;
      if (gravando.current === 0) setOcupado(false);
    }
  }

  async function preencherFaltantes() {
    const vazios = itens.filter((i) => i.qtd_recebida == null);
    const ok = await confirmarSep({
      kicker: rotulo(envio.numero),
      titulo: "Preencher com o que foi enviado?",
      resumo: `${vazios.length} ${vazios.length === 1 ? "SKU ainda vazio recebe" : "SKUs ainda vazios recebem"} a mesma quantidade enviada. Use só se o painel do marketplace mostrar que chegou tudo.`,
      okTxt: "Preencher",
    });
    if (ok) for (const it of vazios) await salvar(it, { qtd_recebida: it.qtd_enviada });
  }

  async function concluir(reabrir: boolean) {
    if (!reabrir) {
      const dif = itens.filter((i) => i.diferenca);
      const ok = await confirmarSep({
        kicker: `${rotulo(envio.numero)} · não mexe no Tiny`,
        titulo: dif.length ? "Concluir com diferença?" : "Concluir a conferência?",
        resumo: `${int(envio.recebido)} un recebidas de ${int(envio.enviado)} enviadas.`,
        aviso: dif.length ? `${dif.length} SKU com diferença: faltam ${int(envio.falta)} e sobram ${int(envio.sobra)} un.` : undefined,
        okTxt: "Concluir conferência",
      });
      if (!ok) return;
    }
    setOcupado(true);
    try {
      const { data, error } = await supabaseExternal.from("fulfillment_envios")
        .update({ full_conferido_em: reabrir ? null : new Date().toISOString(), full_conferido_por: reabrir ? null : perfil?.nome ?? null })
        .eq("id", envio.id).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("o envio não existe mais");
      toast.success(reabrir ? "Conferência reaberta" : "Conferência concluída");
    } catch (e) {
      toast.error("Não salvou", { description: (e as Error).message });
    } finally {
      await reler();
      setOcupado(false);
    }
  }

  const vazios = itens.filter((i) => i.qtd_recebida == null).length;
  const numeros: Array<{ t: string; v: number; cor?: string }> = [
    { t: "Enviado", v: envio.enviado },
    { t: "Recebido", v: envio.recebido },
    { t: "Faltam", v: envio.falta, cor: envio.falta > 0 ? "var(--pm-r)" : undefined },
    { t: "Sobram", v: envio.sobra, cor: envio.sobra > 0 ? "var(--pm-am)" : undefined },
  ];

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 12, color: "var(--pm-t)", fontSize: 13 }}>
      <HostDialogosSep />
      <div style={{ ...caixa, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
          <button type="button" style={botao} onClick={onVoltar}>‹ Voltar</button>
          <b className={MONO} style={{ fontSize: 17, fontWeight: 600 }}>{rotulo(envio.numero)}</b>
          <Selo s={envio.situacao} />
          <span style={{ color: "var(--pm-t2)" }}>{nomeConta(envio.marketplace, envio.empresa)} · {NOME_EMP[envio.empresa] ?? envio.empresa} · coleta {ddmm(envio.dia)}</span>
          <button type="button" style={{ ...botao, marginLeft: "auto" }} onClick={() => onAbrirEnvio(envio.id)}>Abrir o envio</button>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(110px,1fr))", gap: 10 }}>
          {numeros.map((x) => (
            <span key={x.t} style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>{x.t}</span>
              <b className={MONO} style={{ fontSize: 22, fontWeight: 600, color: x.cor }}>{int(x.v)}</b>
            </span>
          ))}
        </div>
        {envio.base === "planejado" && <span style={{ color: "var(--pm-am)" }}>Ninguém contou a separação deste envio: o enviado é a quantidade planejada.</span>}
        {!envio.estoque_lancado_em && (
          <span style={{ color: "var(--pm-am)" }}>
            O app não tem lançamento de estoque deste envio no Tiny{envio.arquivado_em ? ` (arquivado${envio.arquivado_por ? ` por ${envio.arquivado_por}` : ""} em ${ddmm(new Date(envio.arquivado_em).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }))})` : ""}. Antes de lançar, veja no Tiny se já foi lançado à mão.
          </span>
        )}
        {envio.marketplace !== "amazon" && <span style={{ color: "var(--pm-t2)" }}>Abra este envio no painel do marketplace e digite aqui o que ele recebeu de cada SKU.</span>}
      </div>

      {ehFba(envio) && <RecebimentoAmazon numero={envio.numero!} empresa={envio.empresa} />}

      {q.isLoading && <div style={{ ...caixa, padding: 20, color: "var(--pm-t2)" }}>Lendo os itens…</div>}
      {q.error && (
        <div style={{ ...caixa, padding: 16, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", color: "var(--pm-r)" }}>
          Não deu para ler os itens: {(q.error as Error).message}
          <button type="button" style={botao} onClick={() => void q.refetch()}>Tentar de novo</button>
        </div>
      )}
      {itens.length > 0 && (
        <div style={{ ...caixa, overflow: "hidden" }}>
          {itens.map((it, i) => (
            <Linha key={it.id} it={it} primeira={i === 0} travado={concluido} foto={it.sku ? fotosQ.data?.[it.sku] ?? null : null} onSalvar={(p) => void salvar(it, p)} />
          ))}
        </div>
      )}

      {itens.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
          {concluido ? (
            <>
              <span style={{ color: "var(--pm-t2)" }}>
                Conferido em {new Date(envio.full_conferido_em!).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}{envio.full_conferido_por ? ` por ${envio.full_conferido_por}` : ""}
              </span>
              <button type="button" style={botao} disabled={ocupado} onClick={() => void concluir(true)}>Reabrir</button>
            </>
          ) : (
            <>
              {vazios > 0 && <span style={{ color: "var(--pm-t2)" }}>{vazios === 1 ? "Falta conferir 1 SKU" : `Faltam conferir ${vazios} SKUs`}</span>}
              {vazios > 0 && <button type="button" style={botao} disabled={ocupado} onClick={() => void preencherFaltantes()}>Preencher vazios com o enviado</button>}
              <button type="button" disabled={vazios > 0 || ocupado} onClick={() => void concluir(false)}
                style={{ ...botao, border: 0, background: "var(--pm-a)", color: "var(--pm-oa)", fontWeight: 600, opacity: vazios > 0 || ocupado ? 0.5 : 1 }}>
                Concluir conferência
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Linha({ it, primeira, travado, foto, onSalvar }: {
  it: ItemConf; primeira: boolean; travado: boolean; foto: string | null;
  onSalvar: (p: { qtd_recebida?: number | null; obs_recebimento?: string | null }) => void;
}) {
  const [qtd, setQtd] = useState(it.qtd_recebida == null ? "" : String(it.qtd_recebida));
  const [obs, setObs] = useState(it.obs_recebimento ?? "");
  useEffect(() => { setQtd(it.qtd_recebida == null ? "" : String(it.qtd_recebida)); }, [it.qtd_recebida]);
  useEffect(() => { setObs(it.obs_recebimento ?? ""); }, [it.obs_recebimento]);
  const d = it.diferenca;
  const gravarQtd = () => {
    const n = qtd === "" ? null : parseInt(qtd, 10);
    if (n !== it.qtd_recebida) onSalvar({ qtd_recebida: n });
  };
  return (
    <div style={{ borderTop: primeira ? 0 : "1px solid var(--pm-b)", padding: "10px 14px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px" }}>
      {foto
        ? <img src={foto} alt="" loading="lazy" style={{ width: 44, height: 44, borderRadius: 8, objectFit: "cover", background: "#fff", border: "1px solid var(--pm-b)", flex: "none" }} />
        : <span style={{ width: 44, height: 44, borderRadius: 8, background: "var(--pm-s2)", flex: "none" }} />}
      <span style={{ display: "flex", flexDirection: "column", flex: "1 1 240px", minWidth: 0 }}>
        <span style={{ fontWeight: 500 }}>{it.titulo ?? "—"}</span>
        <span className={MONO} style={{ fontSize: 12, color: "var(--pm-t2)" }}>SKU {it.sku ?? "—"}{it.sku_origem && it.sku_origem !== it.sku ? ` (${it.sku_origem})` : ""}</span>
      </span>
      <span style={{ width: 70, display: "flex", flexDirection: "column" }}>
        <span style={{ fontSize: 11.5, color: "var(--pm-t2)" }}>Enviado</span>
        <b className={MONO} style={{ fontSize: 15, fontWeight: 600 }}>{int(it.qtd_enviada)}</b>
      </span>
      <label style={{ display: "flex", flexDirection: "column", fontSize: 11.5, color: "var(--pm-t2)" }}>
        Recebido
        <input value={qtd} inputMode="numeric" maxLength={6} disabled={travado} className={MONO} onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setQtd(e.target.value.replace(/\D/g, ""))} onBlur={gravarQtd}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          style={{ ...campo, width: 84, textAlign: "center", fontSize: 15, fontWeight: 600 }} />
      </label>
      <span style={{ width: 92, fontWeight: 600, color: d == null ? "var(--pm-t2)" : d < 0 ? "var(--pm-r)" : d > 0 ? "var(--pm-am)" : "var(--pm-g)" }}>
        {d == null ? "a conferir" : d < 0 ? `faltam ${int(-d)}` : d > 0 ? `sobram ${int(d)}` : "certo"}
      </span>
      <input value={obs} disabled={travado} placeholder="Observação (avaria, protocolo…)" aria-label={`Observação do SKU ${it.sku ?? ""}`}
        onChange={(e) => setObs(e.target.value)}
        onBlur={() => { const v = obs.trim() || null; if (v !== it.obs_recebimento) onSalvar({ obs_recebimento: v }); }}
        style={{ ...campo, flex: "1 1 200px", minWidth: 0 }} />
    </div>
  );
}
