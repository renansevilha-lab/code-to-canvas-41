import { type CSSProperties, Fragment, type ReactNode, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { LOGO, idade, int } from "@/components/dashboard/formato";
import { NOME_EMP, type EmpF } from "@/components/fulfillment/ui/Cabecalho";
import { MargemFullCell, chaveMargem, type MargemFull } from "@/components/fulfillment/MargemFull";
import { arredondarCaixa, chaveCaixa, type CaixaSku } from "@/components/fulfillment/CaixaReposicao";
import { ModelosCaixaAmazon } from "@/components/fulfillment/ModelosCaixaAmazon";
import { SeloAsin, asinsDistintos, chaveAsin, copiarAsin, useAsinsAmazon, useCodigosMl } from "@/components/fulfillment/AsinReposicao";

// ============================================================================
// Fulfillment › Reposição no padrão do design (Claude Design,
// Fulfillment-Reposicao.dc.html, 22/out/2026). Só apresentação sobre a
// view_reposicao_full (o motor de sugestão segue no banco): grupos Urgente /
// Sugerido / Ok, ordenação por coluna, "A enviar" em caixas fechadas da Amazon,
// barra de seleção e painel "Montar envio" (Amazon = plano pela API, que
// continua no PlanoAmazonDialog; ML/Shopee = copiar a lista e subir o PDF).
// ============================================================================

export interface LinhaRepo {
  marketplace: string; shop_id: number | null; empresa: string | null; sku: string; produto: string | null;
  eh_kit: boolean | null; und_dia: number | string | null; unidades_30d: number | string | null;
  estoque_full: number | string | null; em_transito: number | string | null; em_envio_aberto?: number | string | null;
  cobertura_atual_dias: number | string | null; cobertura_alvo_dias: number | string | null;
  estoque_empresa: number | string | null; estoque_sincronizado: boolean | null;
  necessidade: number | string | null; sugestao_envio: number | string | null; estoque_atualizado_em: string | null;
  /** dias até o envio chegar ao CD (agendamento; Amazon pesado = 14) — já somados em cobertura_alvo_dias e na sugestão */
  prazo_envio_dias?: number | string | null; cobertura_base_dias?: number | string | null; peso_kg?: number | string | null;
}

type Col = "produto" | "canal" | "vendas" | "mc" | "cd" | "cobertura" | "sugestao" | "tiny";

const MONO = "pm-mono";
const n = (v: unknown) => { const x = typeof v === "number" ? v : parseFloat(String(v ?? "")); return Number.isFinite(x) ? x : 0; };
const chave = (r: LinhaRepo) => `${r.marketplace}|${r.shop_id ?? 0}|${r.sku}`;
const EMP_SHOP: Record<number, string> = { 522186766: "ACZ Pet", 1107117809: "ACZ Pet", 900001: "ACZ Pet", 759046323: "SVL Store", 1299638625: "SVL Store", 900002: "SVL Store" };
const empDe = (r: LinhaRepo) => r.empresa ?? EMP_SHOP[r.shop_id ?? 0] ?? null;
const MKT_NOME: Record<string, string> = { amazon: "Amazon", mercadolivre: "Mercado Livre", shopee: "Shopee" };
const MKT_CURTO: Record<string, string> = { amazon: "Amazon", mercadolivre: "ML", shopee: "Shopee" };
const contaDe = (r: LinhaRepo) => `${MKT_CURTO[r.marketplace] ?? r.marketplace} ${empDe(r) === "SVL Store" ? (r.marketplace === "shopee" ? "Bumi" : "SVL") : r.marketplace === "shopee" ? "Ottz" : "ACZ"}`;
const d1 = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const logo = (mkt: string, px: number): CSSProperties => ({ display: "inline-block", width: px, height: px, borderRadius: 3, flex: "none", boxShadow: "0 0 0 1px var(--pm-b)", background: LOGO[mkt] ? `#fff url(${LOGO[mkt]}) center/contain no-repeat` : "var(--pm-s2)" });
const selo: CSSProperties = { fontSize: 10.5, fontWeight: 600, padding: "1px 6px", borderRadius: 4, border: "1px solid var(--pm-bs)", color: "var(--pm-t2)", whiteSpace: "nowrap", flex: "none" };
const seloP: CSSProperties = { fontSize: 11, color: "var(--pm-t2)", padding: "0 6px", borderRadius: 5, border: "1px solid var(--pm-bs)", whiteSpace: "nowrap", flex: "none" };
/** Recomendação de envio = a necessidade inteira (o que falta para a cobertura-alvo), mesmo sem saldo no
 *  depósito Geral do Tiny (pedido do dono, 30/dez/2026). A view corta a sugestao_envio pelo saldo do Tiny;
 *  aqui a falta no galpão vira aviso, não zera a recomendação. */
const sugDe = (r: LinhaRepo) => n(r.necessidade);

// Uma conta por vez (30/dez/2026, layout aprovado pelo dono): abas por conta, uma tabela de 8 colunas com
// filtros, galpão em selo. Margem, modelo de caixa e ASINs ficam no detalhe do produto.
const GRADE = "28px minmax(260px,1fr) 84px 140px 150px 100px 104px 156px";
const POR_PAGINA = 60;
const ORDEM_MKT = ["mercadolivre", "amazon", "shopee"];

type Filtro = "rec" | "urg" | "falta" | "ok";

/** abaixo disto é urgente: 7 dias, ou o prazo até um envio novo chegar ao CD (o que for maior) */
const limiteUrgente = (r: LinhaRepo) => Math.max(7, n(r.prazo_envio_dias));
/** Urgente = vende e acaba antes do limite, JÁ contando o que está a caminho e em envio aberto (a
 *  cobertura_atual_dias da view soma CD + trânsito + envio aberto). Zerado no CD com envio aberto que
 *  cobre não é mais urgente (regra nova, 30/dez/2026). */
const ehUrgente = (r: LinhaRepo) => n(r.und_dia) > 0 && r.cobertura_atual_dias != null && n(r.cobertura_atual_dias) < limiteUrgente(r);
const contaKey = (r: LinhaRepo) => `${r.marketplace}|${empDe(r) ?? ""}`;

export function ReposicaoNova({ rows, loading, emp, fotos, margens, caixas, planos, onAmazon, onNovoEnvio }: {
  rows: LinhaRepo[];
  loading: boolean;
  emp: EmpF;
  fotos: Record<string, string | null | undefined>;
  margens: Map<string, MargemFull> | undefined;
  caixas: Map<string, CaixaSku> | undefined;
  planos: ReactNode;
  onAmazon: (empresa: string | null, itens: { sku: string; quantidade: number; titulo: string | null }[]) => void;
  onNovoEnvio: () => void;
}) {
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [qtd, setQtd] = useState<Record<string, number>>({});
  const [ordem, setOrdem] = useState<{ col: Col; dir: 1 | -1 } | null>(null);
  const [conta, setConta] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("rec");
  const [limite, setLimite] = useState(POR_PAGINA);
  const [exp, setExp] = useState<string | null>(null);
  const [painel, setPainel] = useState(false);
  const [modelos, setModelos] = useState<number | null>(null);

  const temAmazon = rows.some((r) => r.marketplace === "amazon");
  const { data: asins } = useAsinsAmazon(temAmazon);
  const temMl = rows.some((r) => r.marketplace === "mercadolivre");
  const { data: codigosMl } = useCodigosMl(temMl);
  const codigosMlDe = (r: LinhaRepo) => (r.marketplace === "mercadolivre" ? codigosMl?.get(chaveAsin(r.shop_id, r.sku)) ?? [] : []);
  /** o código que vai para a área de transferência: no Mercado Livre o código do Full; nos outros, o SKU */
  const codigoCopia = (r: LinhaRepo) => codigosMlDe(r)[0] ?? r.sku;
  const asinsDe = (r: LinhaRepo) => (r.marketplace === "amazon" ? asinsDistintos(asins?.get(chaveAsin(r.shop_id, r.sku))) : []);
  const caixaDe = (r: LinhaRepo) => (r.marketplace === "amazon" ? caixas?.get(chaveCaixa(r.shop_id, r.sku)) : undefined);
  const margemDe = (r: LinhaRepo) => margens?.get(chaveMargem(r.shop_id, r.sku));
  const valor = (r: LinhaRepo) => {
    const k = chave(r);
    if (qtd[k] !== undefined) return qtd[k];
    const cx = caixaDe(r);
    return cx ? arredondarCaixa(sugDe(r), cx.un, Infinity) : sugDe(r);
  };
  /** quanto falta no depósito da empresa para mandar a quantidade digitada */
  const faltaGalpao = (r: LinhaRepo) => (r.estoque_sincronizado === false ? 0 : Math.max(valor(r) - Math.max(n(r.estoque_empresa), 0), 0));

  // ---- contas (uma aba por marketplace + empresa) ----
  const contas = useMemo(() => {
    const m = new Map<string, { key: string; mkt: string; empresa: string | null; total: number; rec: number; urg: number; amostra: LinhaRepo }>();
    for (const r of rows) {
      const k = contaKey(r);
      const c = m.get(k) ?? { key: k, mkt: r.marketplace, empresa: empDe(r), total: 0, rec: 0, urg: 0, amostra: r };
      c.total++;
      if (sugDe(r) > 0) c.rec++;
      if (ehUrgente(r) && sugDe(r) > 0) c.urg++;
      m.set(k, c);
    }
    return [...m.values()].sort((a, b) => ORDEM_MKT.indexOf(a.mkt) - ORDEM_MKT.indexOf(b.mkt) || (a.empresa === "SVL Store" ? 1 : 0) - (b.empresa === "SVL Store" ? 1 : 0));
  }, [rows]);
  const contaPadrao = useMemo(() => [...contas].sort((a, b) => b.urg - a.urg || b.rec - a.rec)[0]?.key ?? null, [contas]);
  const contaAtual = conta && contas.some((c) => c.key === conta) ? conta : contaPadrao;
  const daConta = useMemo(() => rows.filter((r) => contaKey(r) === contaAtual), [rows, contaAtual]);
  const contaInfo = contas.find((c) => c.key === contaAtual);

  const passa: Record<Filtro, (r: LinhaRepo) => boolean> = {
    rec: (r) => sugDe(r) > 0,
    urg: (r) => sugDe(r) > 0 && ehUrgente(r),
    falta: (r) => sugDe(r) > 0 && r.estoque_sincronizado !== false && n(r.estoque_empresa) < sugDe(r),
    ok: (r) => sugDe(r) <= 0,
  };

  const clicarOrdem = (col: Col) => {
    const texto = col === "produto" || col === "canal";
    setOrdem((o) => (!o || o.col !== col ? { col, dir: texto ? 1 : -1 } : o.dir === (texto ? 1 : -1) ? { col, dir: texto ? -1 : 1 } : null));
  };
  const ordenar = (lista: LinhaRepo[]) => {
    if (!ordem) {
      // padrão: urgentes primeiro, depois o que mais precisa, depois quem mais vende
      return [...lista].sort((a, b) => Number(ehUrgente(b)) - Number(ehUrgente(a)) || sugDe(b) - sugDe(a) || n(b.und_dia) - n(a.und_dia));
    }
    const v = (r: LinhaRepo): number | string => {
      switch (ordem.col) {
        case "produto": return (r.produto ?? "").toLowerCase();
        case "canal": return contaDe(r);
        case "vendas": return n(r.unidades_30d);
        case "mc": { const m = margemDe(r); return m?.mc_pct_full != null ? Number(m.mc_pct_full) : -1e9; }
        case "cd": return n(r.estoque_full);
        case "cobertura": return n(r.und_dia) > 0 ? n(r.cobertura_atual_dias) : 1e9;
        case "sugestao": return sugDe(r);
        case "tiny": return n(r.estoque_empresa);
      }
    };
    return [...lista].sort((a, b) => { const x = v(a), y = v(b); return (typeof x === "string" ? x.localeCompare(y as string) : (x as number) - (y as number)) * ordem.dir; });
  };

  const lista = useMemo(() => ordenar(daConta.filter(passa[filtro])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [daConta, filtro, ordem, margens]);
  const vis = lista.slice(0, limite);

  const kpis = useMemo(() => {
    let rec = 0, nRec = 0, urg = 0, env = 0, nFalta = 0, unFalta = 0;
    for (const r of daConta) {
      const s = sugDe(r);
      env += n(r.em_envio_aberto);
      if (s <= 0) continue;
      rec += s; nRec++;
      if (ehUrgente(r)) urg++;
      if (r.estoque_sincronizado !== false && n(r.estoque_empresa) < s) { nFalta++; unFalta += s - Math.max(n(r.estoque_empresa), 0); }
    }
    return { rec, nRec, urg, env, nFalta, unFalta };
  }, [daConta]);

  const alvo = useMemo(() => {
    const c = new Map<number, number>();
    for (const r of daConta) { const a = n(r.cobertura_alvo_dias); if (a) c.set(a, (c.get(a) ?? 0) + 1); }
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 30;
  }, [daConta]);
  const lido = useMemo(() => rows.reduce<string | null>((m, r) => (r.estoque_atualizado_em && (!m || r.estoque_atualizado_em > m) ? r.estoque_atualizado_em : m), null), [rows]);
  const fresco = idade(lido);
  const semModelo = useMemo(() => daConta.filter((r) => r.marketplace === "amazon" && sugDe(r) > 0 && !caixaDe(r)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [daConta, caixas]);

  const selecionadas = rows.filter((r) => sel[chave(r)] && valor(r) > 0);
  const unSel = selecionadas.reduce((t, r) => t + valor(r), 0);
  const faltaSel = selecionadas.reduce((t, r) => t + faltaGalpao(r), 0);
  const blocos = useMemo(() => {
    const m = new Map<string, LinhaRepo[]>();
    for (const r of selecionadas) { const k = `${r.marketplace}|${empDe(r) ?? ""}`; m.set(k, [...(m.get(k) ?? []), r]); }
    const ordemMkt = ["amazon", "mercadolivre", "shopee"];
    return [...m.entries()].sort(([a], [b]) => ordemMkt.indexOf(a.split("|")[0]) - ordemMkt.indexOf(b.split("|")[0]) || a.localeCompare(b))
      .map(([k, rs]) => ({ mkt: k.split("|")[0], empresa: k.split("|")[1] || null, rs }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selecionadas.map(chave).join(","), qtd]);

  const shopsModelos = contaInfo?.mkt === "amazon" ? [contaInfo.empresa === "SVL Store" ? 900002 : 900001] : [];
  const urgentesMarcaveis = daConta.filter((r) => ehUrgente(r) && valor(r) > 0);
  const marcaveis = lista.filter((r) => valor(r) > 0);
  const todosMarcados = marcaveis.length > 0 && marcaveis.every((r) => sel[chave(r)]);

  function copiar(rs: LinhaRepo[]) {
    const ml = rs.some((r) => r.marketplace === "mercadolivre");
    const linhas = rs.map((r) => `${codigoCopia(r)}\t${valor(r)}\t${r.produto ?? ""}`).join("\n");
    void navigator.clipboard?.writeText(`${ml ? "codigo_ml" : "sku"}\tquantidade\tproduto\n${linhas}`);
    toast.success(`Lista copiada · ${rs.length} SKUs, ${int(rs.reduce((t, r) => t + valor(r), 0))} un`);
  }

  const cab = (col: Col | null, rotulo: string, direita?: boolean, dica?: string) => {
    const ativo = col && ordem?.col === col;
    if (!col) return <span style={{ textAlign: direita ? "right" : "left" }} title={dica}>{rotulo}</span>;
    return (
      <button type="button" onClick={() => clicarOrdem(col)} title={dica}
        style={{ border: 0, background: "transparent", padding: 0, cursor: "pointer", font: "inherit", color: ativo ? "var(--pm-t)" : "var(--pm-t3)", fontWeight: ativo ? 600 : 500, display: "flex", alignItems: "center", gap: 3, justifyContent: direita ? "flex-end" : "flex-start", textAlign: direita ? "right" : "left" }}>
        {rotulo}<span style={{ fontSize: 9.5, opacity: ativo ? 1 : 0.4 }}>{ativo ? (ordem!.dir === 1 ? "▲" : "▼") : "⇅"}</span>
      </button>
    );
  };

  function galpao(r: LinhaRepo, v: number): { txt: string; sub: string; cor: string; fundo: string } {
    const tem = n(r.estoque_empresa);
    if (r.estoque_sincronizado === false) return { txt: "não sincronizado", sub: "estoque do Tiny não lido", cor: "var(--pm-t2)", fundo: "var(--pm-s2)" };
    if (tem <= 0) return { txt: "sem saldo", sub: v > 0 ? `faltam ${int(v)} · Compras` : `Tiny ${int(tem)}`, cor: "var(--pm-r)", fundo: "var(--pm-rs)" };
    if (tem < v) return { txt: `tem ${int(tem)}`, sub: `faltam ${int(v - tem)}`, cor: "var(--pm-am)", fundo: "var(--pm-ams)" };
    return { txt: `tem ${int(tem)}`, sub: v > 0 ? "cobre o envio" : `depósito ${NOME_EMP[empDe(r) ?? ""] ?? ""}`, cor: "var(--pm-g)", fundo: "var(--pm-gs)" };
  }

  function linha(r: LinhaRepo) {
    const k = chave(r);
    const marcado = !!sel[k];
    const v = valor(r);
    const cx = caixaDe(r);
    const sug = sugDe(r);
    const urg = ehUrgente(r) && sug > 0;
    const cob = n(r.cobertura_atual_dias);
    const alvoR = n(r.cobertura_alvo_dias) || alvo;
    const vende = n(r.und_dia) > 0;
    const cobCor = !vende ? "var(--pm-t3)" : cob < limiteUrgente(r) ? "var(--pm-r)" : cob < alvoR ? "var(--pm-am)" : "var(--pm-g)";
    const cobW = Math.min(cob / (alvoR * 1.5), 1) * 100;
    const naoFecha = !!cx && cx.un > 1 && v > 0 && v % cx.un !== 0;
    const cd = n(r.estoque_full), cam = n(r.em_transito), env = n(r.em_envio_aberto);
    const foto = fotos[r.sku];
    const m = margemDe(r);
    const aberto = exp === k;
    const asinsL = asinsDe(r);
    const codsMl = codigosMlDe(r);
    const cod = codigoCopia(r);
    const ehMl = r.marketplace === "mercadolivre";
    const g = galpao(r, v);
    const partes = [cam ? `+${int(cam)} a caminho` : null, env ? `+${int(env)} em envio aberto` : null].filter(Boolean);
    return (
      <Fragment key={k}>
        <div style={{ display: "grid", gridTemplateColumns: GRADE, gap: 12, alignItems: "center", padding: "10px 14px", borderTop: "1px solid var(--pm-b)", background: marcado ? "var(--pm-as)" : "transparent" }}>
          <button type="button" aria-label={`Selecionar ${r.produto ?? r.sku}`} aria-pressed={marcado} onClick={() => setSel((s) => ({ ...s, [k]: !marcado }))}
            style={{ width: 24, height: 24, borderRadius: 6, border: `1.5px solid ${marcado ? "var(--pm-a)" : "var(--pm-bc)"}`, background: marcado ? "var(--pm-a)" : "var(--pm-s)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-oa)", padding: 0 }}>
            {marcado && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>}
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            {foto ? <img src={foto} alt="" loading="lazy" style={{ width: 40, height: 40, flex: "none", borderRadius: 9, objectFit: "cover", background: "#fff", border: "1px solid var(--pm-b)" }} />
              : <span style={{ width: 40, height: 40, flex: "none", borderRadius: 9, background: "var(--pm-s2)", border: "1px solid var(--pm-b)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, fontWeight: 600, color: "var(--pm-t3)" }}>{(r.produto ?? r.sku).split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>}
            <div style={{ display: "flex", flexDirection: "column", minWidth: 0, gap: 2 }}>
              <span style={{ fontSize: 13, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.produto ?? ""}>{r.produto ?? "—"}</span>
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, minWidth: 0 }}>
                <button type="button" className={MONO + " pm-hv"}
                  title={ehMl && codsMl.length ? `Copiar o código do Mercado Livre · SKU ${r.sku}${codsMl.length > 1 ? ` · outros códigos: ${codsMl.slice(1).join(", ")}` : ""}` : "Copiar o SKU"}
                  aria-label={ehMl && codsMl.length ? `Copiar o código do Mercado Livre ${cod}` : `Copiar o SKU ${r.sku}`}
                  onClick={(e) => { e.stopPropagation(); const rot = ehMl && codsMl.length ? "Código ML" : "SKU"; void navigator.clipboard?.writeText(cod).then(() => toast.success(`${rot} ${cod} copiado`), () => toast.error("Não consegui copiar")); }}
                  style={{ fontSize: 11.5, color: "var(--pm-t3)", flex: "none", border: 0, background: "none", padding: "1px 4px", margin: "-1px -4px", borderRadius: 6, cursor: "copy" }}>{ehMl && codsMl.length ? <>ML {cod}{codsMl.length > 1 ? ` +${codsMl.length - 1}` : ""}</> : <>SKU {r.sku}</>}</button>
                {asinsL.length > 0 && <SeloAsin a={asinsL[0]} extra={asinsL.length - 1} />}
                {r.eh_kit && <span style={seloP}>kit</span>}
                {urg && <span style={{ ...seloP, border: 0, fontWeight: 600, color: "var(--pm-r)", background: "var(--pm-rs)" }}>urgente</span>}
                <button type="button" onClick={() => setExp(aberto ? null : k)} aria-expanded={aberto}
                  style={{ border: 0, background: "none", padding: 0, fontSize: 11.5, color: "var(--pm-at)", cursor: "pointer", fontWeight: 500 }}>{aberto ? "fechar detalhe" : "detalhe"}</button>
              </span>
            </div>
          </div>
          <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
            <span className={MONO} style={{ fontSize: 13, fontWeight: 600, color: vende ? "var(--pm-t)" : "var(--pm-t3)" }}>{d1(n(r.und_dia))}</span>
            <span style={{ fontSize: 11, color: "var(--pm-t3)" }}>{int(n(r.unidades_30d))} em 30 d</span>
          </span>
          <div style={{ display: "flex", flexDirection: "column", minWidth: 0, gap: 1 }}>
            <span className={MONO} style={{ fontSize: 13, fontWeight: 600, color: cd <= 0 ? "var(--pm-r)" : "var(--pm-t)" }}>{int(cd)} no CD</span>
            <span style={{ fontSize: 11.5, color: "var(--pm-t3)", lineHeight: 1.3 }}>{partes.length ? partes.join(" · ") : "nada a caminho"}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <div style={{ position: "relative", height: 8, borderRadius: 4, background: "var(--pm-sk)" }}>
              <i style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${vende && cob > 0 ? Math.max(cobW, 3) : 0}%`, borderRadius: 4, background: cobCor }} />
              <i style={{ position: "absolute", left: "66.6%", top: -3, bottom: -3, width: 2, background: "var(--pm-t2)" }} />
            </div>
            <span className={MONO} style={{ fontSize: 11.5, fontWeight: 600, color: cobCor }}>{!vende ? "sem venda" : cob >= alvoR ? `${int(cob)} d · no alvo` : `${int(cob)} d de ${int(alvoR)}`}</span>
          </div>
          <span className={MONO} style={{ textAlign: "right", fontSize: 14, fontWeight: 700, color: sug > 0 ? "var(--pm-t)" : "var(--pm-t3)" }}>{sug > 0 ? int(sug) : "—"}</span>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <input value={String(v)} inputMode="numeric" className={MONO} aria-label={`Quantidade a enviar de ${r.produto ?? r.sku}`}
              onChange={(e) => { const x = parseInt(e.target.value.replace(/[^\d]/g, ""), 10); setQtd((q) => ({ ...q, [k]: Number.isFinite(x) ? x : 0 })); }}
              onFocus={(e) => e.currentTarget.select()}
              style={{ height: 34, width: 76, textAlign: "right", borderRadius: 8, border: `1px solid ${naoFecha ? "var(--pm-am)" : "var(--pm-bc)"}`, background: "var(--pm-s)", padding: "0 8px", fontSize: 13, fontWeight: 600, color: "var(--pm-t)" }} />
            {cx && cx.un > 1 && (
              <span style={{ fontSize: 11, color: naoFecha ? "var(--pm-am)" : "var(--pm-t3)", fontWeight: naoFecha ? 600 : 400 }} title={`Modelo de caixa da Amazon: ${cx.nome ?? `caixa com ${cx.un}`}`}>
                {naoFecha ? `não fecha caixa · ${cx.un}/cx` : `${int(v / cx.un)} cx de ${cx.un}`}
              </span>
            )}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: "flex-start" }}>
            <span className={MONO} style={{ fontSize: 11.5, fontWeight: 600, padding: "2px 8px", borderRadius: 6, color: g.cor, background: g.fundo }}>{g.txt}</span>
            <span style={{ fontSize: 11, color: "var(--pm-t3)" }}>{g.sub}</span>
          </div>
        </div>
        {aberto && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 24px", padding: "8px 14px 10px 92px", background: "var(--pm-s2)", fontSize: 12, color: "var(--pm-t2)" }}>
            <Det k="Vendas 30 d" v={`${int(n(r.unidades_30d))} un`} />
            <Det k="No CD" v={int(cd)} />
            <Det k="A caminho" v={int(cam)} />
            <Det k="Em envio aberto" v={int(env)} />
            <Det k="Cobertura-alvo" v={n(r.prazo_envio_dias) > 0 ? `${int(alvoR)} d (${int(n(r.cobertura_base_dias))} + ${int(n(r.prazo_envio_dias))} de agendamento)` : `${int(alvoR)} d`} />
            <Det k="Depósito Geral (Tiny)" v={r.estoque_sincronizado === false ? "não lido" : int(n(r.estoque_empresa))} />
            {n(r.peso_kg) > 0 && <Det k="Peso" v={`${d1(n(r.peso_kg))} kg`} />}
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>MC 30 d pelo Full <MargemFullCell m={m} /></span>
            {cx && <Det k="Modelo" v={cx.nome ?? `caixa com ${cx.un}`} />}
            {r.marketplace === "amazon" && !cx && <Det k="Modelo de caixa" v="não cadastrado" />}
            {asinsL.length > 1 && (
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                <span style={{ color: "var(--pm-t3)" }}>ASINs desta conta:</span>
                {(asins?.get(chaveAsin(r.shop_id, r.sku)) ?? []).map((a) => (
                  <button key={a.msku} type="button" onClick={() => copiarAsin(a.asin)} className="pm-hv" title="Copiar o ASIN"
                    style={{ border: "1px solid var(--pm-bc)", borderRadius: 5, background: "var(--pm-s)", padding: "1px 6px", fontSize: 11, cursor: "pointer", color: "var(--pm-t2)" }}>
                    <span className={MONO}>{a.asin}</span> · {a.msku}{a.cd != null ? ` · ${int(a.cd)} no CD` : " · sem estoque no CD"}
                  </button>
                ))}
              </span>
            )}
          </div>
        )}
      </Fragment>
    );
  }

  const FILTROS: Array<{ id: Filtro; rot: string }> = [
    { id: "rec", rot: "Com recomendação" },
    { id: "urg", rot: "Urgentes" },
    { id: "falta", rot: "Falta no galpão" },
    { id: "ok", rot: "Ok / excesso" },
  ];
  const card: CSSProperties = { background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)", padding: "12px 16px", display: "flex", flexDirection: "column", gap: 2 };

  return (
    <div className="pm-ui" style={{ display: "flex", flexDirection: "column", gap: 14, color: "var(--pm-t)", fontSize: 13, lineHeight: 1.4, fontVariantNumeric: "tabular-nums", paddingBottom: selecionadas.length ? 8 : 0 }}>
      {planos}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "4px 12px" }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--pm-t2)" }}>Conta · um envio é sempre de uma conta só</span>
          <span style={{ fontSize: 11.5, color: fresco.velho ? "var(--pm-am)" : "var(--pm-t3)", fontWeight: fresco.velho ? 600 : 400 }}>estoque dos CDs lido {fresco.txt}</span>
        </div>
        <div role="tablist" aria-label="Conta" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {loading && !contas.length ? [1, 2, 3, 4].map((i) => <span key={i} style={{ width: 170, height: 44, borderRadius: 10, background: "var(--pm-sk)" }} />)
            : contas.map((c) => {
              const on = c.key === contaAtual;
              return (
                <button key={c.key} type="button" role="tab" aria-selected={on} className={on ? undefined : "pm-hv"}
                  onClick={() => { setConta(c.key); setLimite(POR_PAGINA); setExp(null); }}
                  style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, padding: "0 14px", borderRadius: 10, border: on ? "2px solid var(--pm-a)" : "1px solid var(--pm-bc)", background: on ? "var(--pm-as)" : "var(--pm-s)", cursor: "pointer", fontSize: 13, color: "var(--pm-t)" }}>
                  <span style={logo(c.mkt, 20)} />
                  <span style={{ fontWeight: 600 }}>{MKT_NOME[c.mkt] ?? c.mkt}</span>
                  <span style={{ color: "var(--pm-t2)" }}>{contaDe(c.amostra).split(" ").slice(1).join(" ")}</span>
                  <span className={MONO} title={`${c.rec} produtos com recomendação de envio`} style={{ fontSize: 12, fontWeight: 600, padding: "1px 7px", borderRadius: 8, background: c.rec ? "var(--pm-as)" : "var(--pm-s2)", color: c.rec ? "var(--pm-at)" : "var(--pm-t3)" }}>{c.rec}</span>
                  {c.urg > 0 && <span className={MONO} title={`${c.urg} urgentes`} style={{ fontSize: 12, fontWeight: 600, padding: "1px 7px", borderRadius: 8, background: "var(--pm-rs)", color: "var(--pm-r)" }}>{c.urg} urg.</span>}
                </button>
              );
            })}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,220px),1fr))", gap: 10 }}>
        {[
          { label: "Recomendado enviar", v: `${int(kpis.rec)} un`, cor: "var(--pm-t)", sub: <>{kpis.nRec} produtos abaixo da cobertura de {int(alvo)} dias</> },
          { label: "Urgentes", v: `${int(kpis.urg)} produtos`, cor: kpis.urg ? "var(--pm-r)" : "var(--pm-t)", sub: <>vendem e acabam em menos de 7 dias, já contando o que está a caminho</> },
          { label: "Falta no galpão (Tiny)", v: `${int(kpis.nFalta)} produtos · ${int(kpis.unFalta)} un`, cor: kpis.nFalta ? "var(--pm-am)" : "var(--pm-t)", sub: <>a recomendação aparece mesmo assim · <Link to="/abastecimento" style={{ color: "var(--pm-at)" }}>ver no Abastecimento</Link></> },
          { label: "Já em envio aberto", v: `${int(kpis.env)} un`, cor: "var(--pm-t)", sub: <>planejado na aba Envios, ainda não saiu · já descontado</> },
        ].map((k) => (
          <div key={k.label} style={card}>
            <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--pm-t2)" }}>{k.label}</span>
            {loading ? <span style={{ width: "40%", height: 24, borderRadius: 6, background: "var(--pm-sk)" }} />
              : <span className={MONO} style={{ fontSize: 21, fontWeight: 600, letterSpacing: "-0.02em", color: k.cor }}>{k.v}</span>}
            <span style={{ fontSize: 11.5, color: "var(--pm-t3)" }}>{k.sub}</span>
          </div>
        ))}
      </div>

      <div style={{ background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)", display: "flex", flexDirection: "column", minWidth: 0 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "12px 14px" }}>
          {FILTROS.map((f) => {
            const on = filtro === f.id;
            return (
              <button key={f.id} type="button" aria-pressed={on} className={on ? undefined : "pm-hv"} onClick={() => { setFiltro(f.id); setLimite(POR_PAGINA); }}
                style={{ minHeight: 36, padding: "0 12px", borderRadius: 18, border: `1px solid ${on ? "var(--pm-a)" : "var(--pm-bc)"}`, background: on ? "var(--pm-a)" : "var(--pm-s)", color: on ? "var(--pm-oa)" : "var(--pm-t)", cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
                {f.rot} <span className={MONO} style={{ fontWeight: 500 }}>{daConta.filter(passa[f.id]).length}</span>
              </button>
            );
          })}
          <div style={{ flex: 1 }} />
          {shopsModelos.map((shop) => (
            <button key={shop} type="button" className="pm-hv" onClick={() => setModelos(shop)}
              style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 36, padding: "0 12px", borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12.5, color: "var(--pm-t2)" }}>
              <span style={logo("amazon", 14)} />Modelos de caixa
              {semModelo > 0 && <span style={{ fontSize: 11, fontWeight: 600, padding: "0 6px", borderRadius: 8, background: "var(--pm-ams)", color: "var(--pm-am)" }}>{semModelo} faltando</span>}
            </button>
          ))}
          {urgentesMarcaveis.length > 0 && (
            <button type="button" className="pm-hv" onClick={() => setSel((s) => { const x = { ...s }; for (const r of urgentesMarcaveis) x[chave(r)] = true; return x; })}
              style={{ minHeight: 36, padding: "0 12px", borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12.5, color: "var(--pm-at)", fontWeight: 600 }}>
              Marcar os {urgentesMarcaveis.length} urgentes
            </button>
          )}
          {marcaveis.length > 0 && (
            <button type="button" className="pm-hv" onClick={() => setSel((s) => { const x = { ...s }; for (const r of marcaveis) x[chave(r)] = !todosMarcados; return x; })}
              style={{ minHeight: 36, padding: "0 12px", borderRadius: 9, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12.5, color: "var(--pm-t2)" }}>
              {todosMarcados ? "Desmarcar a lista" : `Marcar os ${marcaveis.length} da lista`}
            </button>
          )}
        </div>

        {loading ? (
          <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10, borderTop: "1px solid var(--pm-b)" }}>
            {[1, 2, 3, 4, 5].map((i) => <div key={i} style={{ height: 44, borderRadius: 8, background: "var(--pm-sk)" }} />)}
          </div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <div style={{ minWidth: 1100 }}>
              <div style={{ display: "grid", gridTemplateColumns: GRADE, gap: 12, alignItems: "end", padding: "8px 14px", background: "var(--pm-s2)", borderTop: "1px solid var(--pm-b)", fontSize: 11.5, color: "var(--pm-t3)", fontWeight: 500 }}>
                <span />
                {cab("produto", "Produto")}
                {cab("vendas", "Vende/dia", true, "Unidades por dia nos últimos 30 dias nesta conta, só as que saíram do CD (Full/FBA). Ordena pelas vendas de 30 dias.")}
                {cab("cd", "No CD e a caminho", false, "Estoque no CD, em trânsito e nos envios abertos da aba Envios (já descontados da recomendação).")}
                {cab("cobertura", `Cobertura × alvo ${int(alvo)} d`, false, "Dias que o estoque dura, contando CD + a caminho + envio aberto. A marca é o alvo.")}
                {cab("sugestao", "Recomendado", true, "O que falta para chegar à cobertura-alvo. Não depende do saldo do Tiny: se o galpão não tem, o selo ao lado avisa.")}
                {cab(null, "Enviar")}
                {cab("tiny", "Galpão (Tiny)", false, "Disponível no depósito Geral do Tiny (saldo − reservado). Kit = quantos dá para montar com os componentes.")}
              </div>
              {vis.map((r) => linha(r))}
              {lista.length === 0 && (
                <div style={{ padding: 16, borderTop: "1px solid var(--pm-b)", fontSize: 12.5, color: "var(--pm-t3)" }}>
                  {filtro === "rec" ? "Nada para enviar nesta conta: tudo no alvo ou acima." : "Nada neste filtro."}
                </div>
              )}
            </div>
          </div>
        )}
        {lista.length > vis.length && (
          <button type="button" className="pm-hv" onClick={() => setLimite((l) => l + POR_PAGINA * 2)}
            style={{ margin: "10px 14px 12px", alignSelf: "flex-start", minHeight: 34, padding: "0 12px", borderRadius: 8, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12, color: "var(--pm-at)", fontWeight: 500 }}>
            Ver mais {int(Math.min(lista.length - vis.length, POR_PAGINA * 2))} de {int(lista.length - vis.length)}
          </button>
        )}
      </div>

      {selecionadas.length > 0 && (
        <div style={{ position: "sticky", bottom: 12, zIndex: 8, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px 14px", padding: "10px 12px 10px 16px", borderRadius: 14, background: "var(--pm-t)", color: "var(--pm-s)", boxShadow: "var(--pm-shl)" }}>
          <span style={{ fontSize: 13 }}><b className={MONO} style={{ fontWeight: 600 }}>{selecionadas.length}</b> SKUs · <b className={MONO} style={{ fontWeight: 600 }}>{int(unSel)}</b> un</span>
          <span style={{ fontSize: 12, opacity: 0.75 }}>{blocos.length} {blocos.length === 1 ? "conta" : "contas"}: {blocos.map((b) => contaDe(b.rs[0])).join(", ")}</span>
          <span style={{ fontSize: 12, fontWeight: 600, color: faltaSel > 0 ? "#FFC56B" : "#8FE0B0" }}>{faltaSel > 0 ? `faltam ${int(faltaSel)} un no galpão para este envio` : "o galpão tem tudo"}</span>
          <div style={{ flex: 1 }} />
          <button type="button" onClick={() => setSel({})} style={{ height: 38, padding: "0 12px", borderRadius: 9, border: "1px solid color-mix(in oklch, var(--pm-s) 30%, transparent)", background: "transparent", color: "var(--pm-s)", cursor: "pointer", fontSize: 12.5 }}>Limpar</button>
          <button type="button" onClick={() => setPainel(true)} style={{ height: 38, padding: "0 16px", borderRadius: 9, border: 0, background: "var(--pm-a)", color: "var(--pm-oa)", cursor: "pointer", fontSize: 13, fontWeight: 600 }}>Montar envio</button>
        </div>
      )}

      {painel && selecionadas.length > 0 && typeof document !== "undefined" && createPortal(
        <div className="pm-ui">
          <div onClick={() => setPainel(false)} style={{ position: "fixed", inset: 0, zIndex: 60, background: "var(--pm-ov)" }} />
          <aside style={{ position: "fixed", top: 0, right: 0, bottom: 0, zIndex: 61, width: "min(480px,100vw)", background: "var(--pm-bg)", borderLeft: "1px solid var(--pm-b)", boxShadow: "var(--pm-shl)", display: "flex", flexDirection: "column", color: "var(--pm-t)", fontSize: 13 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 16px", borderBottom: "1px solid var(--pm-b)", background: "var(--pm-s)" }}>
              <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
                <b style={{ fontSize: 15, fontWeight: 600 }}>Montar envio</b>
                <span style={{ fontSize: 12, color: "var(--pm-t3)" }}>{selecionadas.length} SKUs · {int(unSel)} un · um envio por conta</span>
              </div>
              <button type="button" onClick={() => setPainel(false)} aria-label="Fechar"
                style={{ width: 36, height: 36, borderRadius: 9, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--pm-t)" }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
              </button>
            </div>
            <div style={{ flex: 1, overflow: "auto", padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
              {blocos.map((b) => {
                const amz = b.mkt === "amazon";
                const un = b.rs.reduce((t, r) => t + valor(r), 0);
                const cxs = b.rs.reduce((t, r) => { const c = caixaDe(r); return t + (c && c.un > 1 ? Math.ceil(valor(r) / c.un) : 0); }, 0);
                return (
                  <div key={`${b.mkt}|${b.empresa ?? ""}`} style={{ background: "var(--pm-s)", border: "1px solid var(--pm-b)", borderRadius: 14, boxShadow: "var(--pm-sh)", display: "flex", flexDirection: "column" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 14px 8px" }}>
                      <span style={logo(b.mkt, 18)} />
                      <b style={{ fontSize: 13, fontWeight: 600, flex: 1 }}>{contaDe(b.rs[0])}</b>
                      <span style={selo}>{NOME_EMP[b.empresa ?? ""] ?? "—"}</span>
                    </div>
                    {b.rs.map((r) => {
                      const c = caixaDe(r); const v = valor(r); const nf = !!c && c.un > 1 && v % c.un !== 0;
                      return (
                        <div key={chave(r)} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 14px", borderTop: "1px solid var(--pm-b)", fontSize: 12 }}>
                          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.produto ?? ""}>{r.produto ?? r.sku}</span>
                          <span className={MONO} style={{ fontWeight: 600 }}>{int(v)} un</span>
                          <span style={{ fontSize: 11, color: nf ? "var(--pm-am)" : "var(--pm-t3)", minWidth: 70, textAlign: "right" }}>{c && c.un > 1 ? (nf ? "não fecha" : `${int(v / c.un)} cx de ${c.un}`) : ""}</span>
                        </div>
                      );
                    })}
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 14px 12px", borderTop: "1px solid var(--pm-b)" }}>
                      <span style={{ fontSize: 12, color: "var(--pm-t2)" }}>
                        <b className={MONO} style={{ fontWeight: 600, color: "var(--pm-t)" }}>{b.rs.length} {b.rs.length === 1 ? "SKU" : "SKUs"} · {int(un)} un{amz && cxs ? ` · ${cxs} caixas` : ""}</b>
                        {" · "}{amz ? "o app cria o plano pela API, passo a passo" : `o ${b.mkt === "mercadolivre" ? "Mercado Livre" : "Shopee"} não cria envio pela API: copie a lista, crie no painel e suba o PDF`}
                      </span>
                      {amz ? (
                        <button type="button" onClick={() => { setPainel(false); onAmazon(b.empresa, b.rs.map((r) => ({ sku: r.sku, quantidade: valor(r), titulo: r.produto }))); }}
                          style={{ height: 44, borderRadius: 10, border: 0, background: "var(--pm-a)", color: "var(--pm-oa)", cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
                          Criar envio na Amazon
                        </button>
                      ) : (
                        <div style={{ display: "flex", gap: 8 }}>
                          <button type="button" onClick={() => copiar(b.rs)} style={{ flex: 1, height: 44, borderRadius: 10, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", fontSize: 13, fontWeight: 600, color: "var(--pm-t)" }}>Copiar lista</button>
                          <button type="button" onClick={() => { setPainel(false); onNovoEnvio(); }} style={{ flex: 1, height: 44, borderRadius: 10, border: "1px solid var(--pm-b)", background: "var(--pm-s)", cursor: "pointer", fontSize: 12.5, color: "var(--pm-at)" }}>Subir o PDF →</button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>
        </div>,
        document.body,
      )}

      {modelos != null && <ModelosCaixaAmazon shopId={modelos} aberto onFechar={() => setModelos(null)} />}
    </div>
  );
}

function Det({ k, v }: { k: string; v: string }) {
  return <span>{k} <b className="pm-mono" style={{ fontWeight: 600, color: "var(--pm-t)" }}>{v}</b></span>;
}
