// Aba Anúncios — visão "Metas e preços" (16/dez/2026; protótipo aprovado pelo dono: "pode aplicar").
// Metas dos produtos fixos da Shopee: margem >= 18% e ADS <= 4%. Quatro partes: Subir preço (em ondas), Rever custo ou
// kit, Em medição (7 dias) e Já no alvo. Grupos, ondas, preço sugerido e resultado vêm do banco (precos_metas_painel,
// docs/metas-e-precos.sql, retrato das 07h37). Aqui só se refaz a conta da margem enquanto o preço é digitado, com a
// tabela de tarifa do banco. O preço vai à Shopee só depois da conferência (ConferirPrecos.tsx) e do clique em Enviar.
import { type CSSProperties, Fragment, type ReactNode, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { int } from "@/components/dashboard/formato";
import { Foto, useTarifaShopee } from "@/components/promocoes/comum";
import { SeletorVisao, type BuscaVisao, type Visao } from "@/components/ia/anuncios/Acompanhamento";
import { ConferirPrecos, type PedidoPreco } from "@/components/ia/anuncios/ConferirPrecos";
import { type Anuncio, type Medicao, type Painel, calcular, chaveDe, margemNoPreco, nomeLoja, pct1, reais, reais0 } from "@/components/ia/anuncios/metasPrecosConta";
import { lerReaisBR } from "@/lib/numeroBR";

const btn: CSSProperties = {
  height: 36, padding: "0 16px", borderRadius: 18, border: "1px solid var(--pm-bc)", background: "var(--pm-s)", color: "var(--pm-t)", fontSize: 13, fontWeight: 500,
  cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6, whiteSpace: "nowrap", textDecoration: "none",
};
const btnP: CSSProperties = { ...btn, border: "1px solid var(--pm-a)", background: "var(--pm-a)", color: "var(--pm-oa)", fontWeight: 600 };
const btnT: CSSProperties = { ...btn, border: "1px solid transparent", background: "none", color: "var(--pm-at)", padding: "0 10px" };
const pilula = (on: boolean): CSSProperties => ({ ...btn, height: 32, padding: "0 12px", border: `1px solid ${on ? "var(--pm-a)" : "var(--pm-bc)"}`, background: on ? "var(--pm-as)" : "var(--pm-s)", color: on ? "var(--pm-at)" : "var(--pm-t)", fontWeight: on ? 600 : 500 });
const th: CSSProperties = { padding: "9px 8px", borderBottom: "1px solid var(--pm-b)", color: "var(--pm-t3)", fontSize: 12.5, fontWeight: 500, textAlign: "left", whiteSpace: "nowrap" };
const td: CSSProperties = { padding: "10px 8px", borderBottom: "1px solid var(--pm-b)", verticalAlign: "middle", fontSize: 13.5 };
const dir: CSSProperties = { textAlign: "right", fontVariantNumeric: "tabular-nums" };
const mini: CSSProperties = { fontSize: 12, color: "var(--pm-t3)", lineHeight: "16px" };
const cartao: CSSProperties = { border: "1px solid var(--pm-b)", background: "var(--pm-s)", borderRadius: 14 };
const campo: CSSProperties = { height: 34, border: "1px solid var(--pm-bc)", borderRadius: 9, background: "var(--pm-s)", color: "var(--pm-t)", padding: "0 10px", fontSize: 13 };
const corM = (m: number | null) => (m == null ? "var(--pm-t2)" : m >= 17.95 ? "var(--pm-g)" : m >= 15 ? "var(--pm-am)" : "var(--pm-r)");
const ddmm = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "—");
const miniatura = (u: string | null) => (u && /\/file\/[\w-]+$/.test(u) ? `${u}_tn` : u);

function Selo({ tom, children }: { tom: "g" | "am" | "r" | "n"; children: ReactNode }) {
  const c = { g: ["var(--pm-gs)", "var(--pm-g)"], am: ["var(--pm-ams)", "var(--pm-am)"], r: ["var(--pm-rs)", "var(--pm-r)"], n: ["var(--pm-s2)", "var(--pm-t2)"] }[tom];
  return <span style={{ display: "inline-flex", alignItems: "center", height: 21, padding: "0 8px", borderRadius: 11, fontSize: 11.5, fontWeight: 600, whiteSpace: "nowrap", background: c[0], color: c[1] }}>{children}</span>;
}
function NomeAnuncio({ foto, nome, shop, item }: { foto: string | null; nome: string | null; shop: number; item: string }) {
  return (
    <div style={{ display: "flex", gap: 11, alignItems: "center", minWidth: 250, maxWidth: 420 }}>
      <Foto url={miniatura(foto)} size={42} />
      <div style={{ minWidth: 0 }}>
        <div title={nome ?? undefined} style={{ fontWeight: 500, lineHeight: "18px", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{nome ?? item}</div>
        <div style={mini}>{nomeLoja(shop)} · <a href={`https://shopee.com.br/product/${shop}/${item}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} style={{ color: "inherit" }}>{item}</a></div>
      </div>
    </div>
  );
}

type Aba = "preco" | "custo" | "medir" | "alvo";

export function MetasPrecos({ busca, set }: { busca: BuscaVisao; set: (x: Partial<BuscaVisao>) => void }) {
  const qc = useQueryClient();
  const aba = (busca.mp ?? "preco") as Aba;
  const onda = Number(busca.on ?? 1);
  const loja = busca.loja === "ottz" ? "Ottz" : busca.loja === "svl" ? "Bumi" : "todas";
  const tarifa = useTarifaShopee().data;
  const [precos, setPrecos] = useState<Record<string, number>>({});
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [aberto, setAberto] = useState<string | null>(null);
  const [conferir, setConferir] = useState<PedidoPreco[] | null>(null);

  const painelQ = useQuery({
    queryKey: ["metas-precos"], staleTime: 2 * 60_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.rpc("precos_metas_painel" as never);
      if (error) throw error;
      return data as unknown as Painel;
    },
  });
  const p = painelQ.data;
  const alvo = Number(p?.config?.mc_alvo ?? 0.18) * 100;
  const alvoAds = Number(p?.config?.ads_alvo ?? 0.04) * 100;
  const typ = Number(p?.config?.queda_tipica ?? 16);

  const abertas = useMemo(() => new Set((p?.medicoes ?? []).filter((m) => m.estado === "medindo" || m.estado === "enviando").map((m) => `${m.shop_id}:${m.item_id}`)), [p]);
  const daLoja = (p?.linhas ?? []).filter((x) => loja === "todas" || x.loja === loja);
  const subir = daLoja.filter((x) => x.grupo === "preco" && !abertas.has(chaveDe(x)));
  const custo = daLoja.filter((x) => x.grupo === "custo");
  const noAlvo = daLoja.filter((x) => x.grupo === "alvo");
  const medicoes = (p?.medicoes ?? []).filter((m) => loja === "todas" || nomeLoja(m.shop_id) === loja);
  const medindo = medicoes.filter((m) => m.estado === "medindo" || m.estado === "enviando");
  const pedemDecisao = medindo.filter((m) => m.veredito === "voltar" || m.veredito === "limite" || m.estado === "enviando").length;
  const r = p?.resumo?.[loja];

  const recarregar = () => void qc.invalidateQueries({ queryKey: ["metas-precos"] });
  const selecionadas = (p?.linhas ?? []).filter((x) => sel.has(chaveDe(x)) && !abertas.has(chaveDe(x))).map((x) => ({ x, c: calcular(x, precos, tarifa) }));
  const comMudanca = selecionadas.filter((z) => z.c.mudam.length > 0);
  const pesoSel = comMudanca.reduce((s, z) => s + Number(z.x.receita), 0) || 1;
  const reajSel = comMudanca.reduce((s, z) => s + z.c.reajuste * Number(z.x.receita), 0) / pesoSel;

  const montarPedidos = (lista: { x: Anuncio; c: ReturnType<typeof calcular> }[]): PedidoPreco[] => lista.map(({ x, c }) => ({
    shop_id: x.shop_id, item_id: x.item_id, nome: x.nome, foto: x.foto, onda: x.onda, reajuste: c.reajuste, tolerancia: c.tolerancia,
    mudancas: c.mudam.map((v) => ({ v: v.v, s: v.s, n: v.n, de: v.p, para: v.novo, e: v.e, margem: margemNoPreco(x, v.novo, v.c, tarifa) })),
  }));
  const abrirConferencia = () => setConferir(montarPedidos(comMudanca));
  // o anúncio aberto, sozinho: mesmo caminho da barra de seleção (conferência ao vivo + clique em Enviar)
  const conferirUm = (x: Anuncio) => { const c = calcular(x, precos, tarifa); if (c.mudam.length) setConferir(montarPedidos([{ x, c }])); };
  const voltarPreco = (m: Medicao) => setConferir([{
    shop_id: m.shop_id, item_id: m.item_id, nome: m.nome, foto: m.foto, onda: m.onda, reajuste: 0, tolerancia: null, voltar: m.id,
    mudancas: m.mudancas.map((q) => ({ v: q.v, s: q.s ?? null, n: q.n ?? q.v, de: q.para, para: q.de, e: null, margem: null })),
  }]);

  const abas: { id: Aba; nome: string; n: number; alerta?: boolean }[] = [
    { id: "preco", nome: "Subir preço", n: subir.length }, { id: "custo", nome: "Rever custo ou kit", n: custo.length },
    { id: "medir", nome: "Em medição", n: medindo.length, alerta: pedemDecisao > 0 }, { id: "alvo", nome: "Já no alvo", n: noAlvo.length },
  ];
  const semBanco = painelQ.isError && /PGRST202|could not find the function|schema cache/i.test(`${(painelQ.error as { code?: string }).code ?? ""} ${(painelQ.error as Error).message}`);

  return (
    <div className="pm-ui" style={{ padding: "16px 24px 120px", maxWidth: 1440, margin: "0 auto", color: "var(--pm-t)" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "10px 16px" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <h1 style={{ margin: 0, fontSize: 21, fontWeight: 700, letterSpacing: "-0.02em" }}>Anúncios</h1>
          <span style={{ fontSize: 12.5, color: "var(--pm-t2)" }}>
            Shopee · produtos fixos do catálogo · últimos 30 dias{p?.atualizado_em ? ` · preços e custos de ${new Date(p.atualizado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}
          </span>
        </div>
        <div style={{ flex: 1 }} />
        {painelQ.isFetching && <Loader2 className="h-4 w-4 animate-spin" style={{ color: "var(--pm-t2)" }} />}
        <SeletorVisao ver="precos" onVer={(v: Visao) => set({ ver: v === "noar" ? undefined : v, p: undefined, q: undefined, mp: undefined, on: undefined })} />
      </div>

      {painelQ.isLoading && <p style={{ color: "var(--pm-t2)", marginTop: 24 }}>Carregando…</p>}
      {painelQ.isError && (
        <div style={{ ...cartao, padding: 16, marginTop: 18, fontSize: 13.5 }}>
          {semBanco
            ? "Esta parte fica pronta em 16/12, depois das 23h15: as tabelas dela são criadas no banco fora do horário de trabalho."
            : <>Não consegui ler as metas: {(painelQ.error as Error).message} <button type="button" style={{ ...btn, marginLeft: 8 }} onClick={() => void painelQ.refetch()}>Tentar de novo</button></>}
        </div>
      )}

      {p && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
            {[["todas", "As duas lojas", undefined], ["Ottz", "Ottz", "ottz"], ["Bumi", "Bumi", "svl"]].map(([id, nome, v]) => (
              <button key={id} type="button" aria-pressed={loja === id} style={pilula(loja === id)} onClick={() => set({ loja: v })}>{nome}</button>
            ))}
          </div>

          {r && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", borderTop: "1px solid var(--pm-b)", borderBottom: "1px solid var(--pm-b)", margin: "18px 0 6px", gap: "0 28px" }}>
              <Meta rotulo="Margem de contribuição" valor={`${pct1(r.margem)}%`} cor={r.margem >= alvo ? "var(--pm-g)" : "var(--pm-am)"}
                aviso={r.margem >= alvo ? "na meta" : `faltam ${pct1(alvo - r.margem)} pontos`} cheio={r.margem / 22} marca={alvo / 22}
                pe={`Meta ${int(alvo)}%${r.margem_sem_taxa - r.margem >= 0.1 ? ` · seria ${pct1(r.margem_sem_taxa)}% sem a taxa de 5% da Bumi` : ""}`} />
              <Meta rotulo="ADS sobre as vendas" valor={`${pct1(r.ads)}%`} cor={r.ads <= alvoAds ? "var(--pm-g)" : "var(--pm-am)"}
                aviso={r.ads <= alvoAds ? "na meta" : `passa ${pct1(r.ads - alvoAds)} pontos`} cheio={r.ads / 10} marca={alvoAds / 10} pe={`Meta: até ${int(alvoAds)}%`} />
              <Meta rotulo="Sobra depois do ADS" valor={`R$ ${pct1(r.sobra / 1000)} mil`} cheio={(r.margem - r.ads) / 18} marca={(alvo - alvoAds) / 18}
                pe={`${pct1(r.margem - r.ads)}% das vendas · com as duas metas, ${int(alvo - alvoAds)}%`} />
            </div>
          )}

          <div role="tablist" style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--pm-b)", margin: "18px 0 16px", overflowX: "auto", scrollbarWidth: "none" }}>
            {abas.map((a) => (
              <button key={a.id} type="button" role="tab" aria-selected={aba === a.id} onClick={() => { setAberto(null); set({ mp: a.id === "preco" ? undefined : a.id }); }}
                style={{ border: 0, background: "none", cursor: "pointer", padding: "8px 16px 11px", color: aba === a.id ? "var(--pm-t)" : "var(--pm-t3)", fontWeight: aba === a.id ? 600 : 500, fontSize: 15, whiteSpace: "nowrap", boxShadow: aba === a.id ? "inset 0 -2px 0 var(--pm-a)" : "none" }}>
                {a.nome} <b style={{ fontWeight: 600, fontSize: 13, marginLeft: 4, color: a.alerta ? "var(--pm-r)" : undefined }}>{a.n}</b>
              </button>
            ))}
          </div>

          {aba === "preco" && (
            <SubirPreco linhas={subir} onda={onda} setOnda={(o) => { setAberto(null); set({ on: o === 1 ? undefined : String(o) }); }} typ={typ} total={Number(p.resumo?.todas?.receita ?? 0)} tarifa={tarifa} precos={precos}
              setPreco={(k, v) => setPrecos((s) => { const n = { ...s }; if (v == null) delete n[k]; else n[k] = v; return n; })}
              sel={sel} setSel={setSel} aberto={aberto} setAberto={setAberto} onConferir={conferirUm} alvo={alvo} alvoAds={alvoAds} teto={Number(p.config.teto_aumento) * 100} />
          )}
          {aba === "custo" && <ReverCusto linhas={custo} p={p} alvo={alvo} onSalvou={recarregar} />}
          {aba === "medir" && <EmMedicao lista={medicoes} onMudou={recarregar} onVoltar={voltarPreco} />}
          {aba === "alvo" && (
            <>
              <p style={{ fontSize: 13, color: "var(--pm-t2)", margin: "0 0 12px", maxWidth: "80ch" }}>Nos últimos 30 dias ficaram abaixo de {int(alvo)}%, mas com o preço e o custo de hoje já chegam lá. Se um deles cair de novo, volta para "Subir preço".</p>
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
                  <thead><tr><th style={th}>Anúncio</th><th style={{ ...th, ...dir }}>Vendas 30 dias</th><th style={{ ...th, ...dir }}>Margem em 30 dias</th><th style={{ ...th, ...dir }}>Margem hoje</th><th style={{ ...th, ...dir }}>ADS</th></tr></thead>
                  <tbody>
                    {noAlvo.map((x) => (
                      <tr key={chaveDe(x)}><td style={td}><NomeAnuncio foto={x.foto} nome={x.nome} shop={x.shop_id} item={x.item_id} /></td><td style={{ ...td, ...dir }}>{reais0(x.receita)}</td>
                        <td style={{ ...td, ...dir }}>{pct1(x.margem_sem_taxa)}%</td><td style={{ ...td, ...dir, fontWeight: 600, color: corM(x.margem_hoje) }}>{pct1(x.margem_hoje)}%</td>
                        <td style={{ ...td, ...dir, color: Number(x.ads_pct) > alvoAds ? "var(--pm-am)" : "var(--pm-g)" }}>{pct1(x.ads_pct)}%</td></tr>
                    ))}
                    {!noAlvo.length && <tr><td colSpan={5} style={{ ...td, color: "var(--pm-t2)" }}>Nenhum anúncio aqui.</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <details style={{ fontSize: 12.5, color: "var(--pm-t2)", lineHeight: 1.55, marginTop: 26 }}>
            <summary style={{ cursor: "pointer", fontWeight: 600, color: "var(--pm-t)" }}>Como é calculado</summary>
            <ul style={{ margin: "8px 0 0", paddingLeft: 18, maxWidth: "95ch" }}>
              <li><b>Quem entra:</b> produto que vende na Shopee quase toda semana e não tem mais de 120 dias de estoque. A Mya Cat entra. Da Pet Clean entram só os Adestradores e o Xô Gatinho ({int(p.grupos?.fora?.n ?? 0)} anúncios dela ficaram de fora).</li>
              <li><b>Fora da meta:</b> {int(p.grupos?.escoar?.n ?? 0)} anúncios com estoque sobrando e {int(p.grupos?.ocasional?.n ?? 0)} de venda ocasional.</li>
              <li><b>Margem por anúncio</b> sem a taxa de 5% da campanha da Bumi. A margem do topo é a real, com a taxa. A margem de hoje usa o preço e o custo atuais, a tarifa da Shopee, o imposto e a diferença média que já aparece no repasse (afiliado, cupom).</li>
              <li><b>Aguenta perder:</b> a queda de pedidos em que o ganho de preço empata, com o ADS no mesmo percentual das vendas.</li>
              <li><b>ADS</b> inclui a campanha do produto, o GMV Max da loja e o anúncio em grupo.{Number(p.ads_sem_anuncio) > 0 ? ` Ainda há ${reais0(p.ads_sem_anuncio)} em 30 dias que a Shopee cobra da loja e não liga a nenhum anúncio.` : ""}</li>
            </ul>
          </details>
        </>
      )}

      {aba === "preco" && sel.size > 0 && selecionadas.length > 0 && !conferir && (
        <div style={{ position: "fixed", left: "50%", bottom: 18, transform: "translateX(-50%)", display: "flex", alignItems: "center", gap: 12, background: "oklch(0.22 0.015 270)", color: "#fff", borderRadius: 26, padding: "9px 10px 9px 20px", boxShadow: "var(--pm-shl)", width: "max-content", maxWidth: "calc(100vw - 24px)", zIndex: 30 }}>
          <span style={{ fontSize: 13.5 }}><b>{selecionadas.length} anúncio{selecionadas.length > 1 ? "s" : ""}</b>{comMudanca.length ? ` · reajuste médio ${reajSel >= 0 ? "+" : ""}${pct1(reajSel)}%` : " · nenhum preço muda"}</span>
          <button type="button" style={{ ...btnT, color: "#fff" }} onClick={() => setSel(new Set())}>Limpar</button>
          <button type="button" style={{ ...btnP, opacity: comMudanca.length ? 1 : 0.5 }} disabled={!comMudanca.length} onClick={abrirConferencia}>Conferir</button>
        </div>
      )}
      {conferir && (
        <ConferirPrecos pedidos={conferir} alvo={alvo} onFechar={(enviados) => {
          setConferir(null);
          if (enviados) { const deSubida = !conferir[0]?.voltar; setSel(new Set()); recarregar(); if (deSubida) set({ mp: "medir" }); }
        }} />
      )}
    </div>
  );
}

function Meta({ rotulo, valor, aviso, cor, cheio, marca, pe }: { rotulo: string; valor: string; aviso?: string; cor?: string; cheio: number; marca: number; pe: string }) {
  const w = (v: number) => `${Math.max(0, Math.min(100, v * 100))}%`;
  return (
    <div style={{ padding: "16px 0" }}>
      <span style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>{rotulo}</span>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, margin: "2px 0 10px" }}>
        <b style={{ fontSize: 30, lineHeight: "36px", letterSpacing: "-0.02em" }}>{valor}</b>
        {aviso && <span style={{ fontSize: 13, fontWeight: 600, color: cor }}>{aviso}</span>}
      </div>
      <div style={{ position: "relative", height: 8, borderRadius: 4, background: "var(--pm-s2)", marginBottom: 8 }}>
        <i style={{ position: "absolute", inset: "0 auto 0 0", width: w(cheio), borderRadius: 4, background: "var(--pm-a)" }} />
        <i style={{ position: "absolute", top: -5, bottom: -5, left: w(marca), width: 2, background: "var(--pm-t)" }} />
      </div>
      <span style={{ fontSize: 12.5, color: "var(--pm-t3)" }}>{pe}</span>
    </div>
  );
}

// ───────────────────────────────────────────── Subir preço
function SubirPreco({ linhas, onda, setOnda, typ, total, tarifa, precos, setPreco, sel, setSel, aberto, setAberto, onConferir, alvo, alvoAds, teto }: {
  linhas: Anuncio[]; onda: number; setOnda: (o: number) => void; typ: number; total: number; tarifa: ReturnType<typeof useTarifaShopee>["data"]; precos: Record<string, number>;
  setPreco: (k: string, v: number | null) => void; sel: Set<string>; setSel: (f: (s: Set<string>) => Set<string>) => void; aberto: string | null; setAberto: (k: string | null) => void; onConferir: (x: Anuncio) => void; alvo: number; alvoAds: number; teto: number;
}) {
  const rec = (o: number) => linhas.filter((x) => x.onda === o).reduce((s, x) => s + Number(x.receita), 0);
  const ONDAS: { o: number; nome: string; tom: "g" | "n" | "am"; selo: string; txt: string }[] = [
    { o: 1, nome: "Onda 1", tom: "g", selo: "Pronta para conferir", txt: `Ganham margem mesmo perdendo ${int(typ)}% dos pedidos, a queda típica do histórico.` },
    { o: 2, nome: "Onda 2", tom: "n", selo: "Depois do resultado da 1", txt: `Também aguentam, mas pesam ${total > 0 ? int((100 * rec(2)) / total) : 0}% das vendas.` },
    { o: 3, nome: "Esperar", tom: "am", selo: "Não subir agora", txt: `O ganho é pequeno: uma queda de ${int(typ)}% já daria prejuízo.` },
  ];
  const z = linhas.filter((x) => x.onda === onda);
  const todos = z.length > 0 && z.every((x) => sel.has(chaveDe(x)));
  const marcar = (k: string) => setSel((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  // composição dos kits do anúncio aberto, para mostrar o custo de cada unidade
  const skusAbertos = useMemo(() => [...new Set((linhas.find((x) => chaveDe(x) === aberto)?.vars ?? []).map((v) => v.s).filter((s): s is string => !!s))].sort(), [linhas, aberto]);
  const kitsQ = useQuery({
    queryKey: ["metas-precos", "kits", skusAbertos], enabled: skusAbertos.length > 0, staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabaseExternal.from("produto_kits").select("sku_kit, sku_componente, quantidade").in("sku_kit", skusAbertos);
      if (error) throw error;
      const m = new Map<string, { sku: string; q: number }[]>();
      for (const r of (data ?? []) as { sku_kit: string; sku_componente: string; quantidade: number }[]) m.set(r.sku_kit, [...(m.get(r.sku_kit) ?? []), { sku: r.sku_componente, q: Number(r.quantidade) }]);
      return m;
    },
  });
  const unidade = (sku: string | null, custo: number) => {
    const comp = sku ? kitsQ.data?.get(sku) : undefined;
    if (!comp?.length) return null;
    const total = comp.reduce((s, c) => s + c.q, 0);
    if (comp.length === 1) return total > 1 && custo > 0 ? `${reais(custo / total)} por un. · ${int(total)} × ${comp[0].sku}` : null;
    return `kit: ${comp.map((c) => `${int(c.q)} × ${c.sku}`).join(" + ")}`;
  };
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12, marginBottom: 14 }}>
        {ONDAS.map((w) => {
          const q = linhas.filter((x) => x.onda === w.o).length; const on = onda === w.o;
          return (
            <button key={w.o} type="button" aria-pressed={on} onClick={() => setOnda(w.o)}
              style={{ textAlign: "left", cursor: "pointer", color: "var(--pm-t)", border: on ? "1.5px solid var(--pm-a)" : "1px solid var(--pm-bs)", background: on ? "var(--pm-as)" : "var(--pm-s)", borderRadius: 14, padding: "13px 15px", display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}><b style={{ fontSize: 15 }}>{w.nome}</b><Selo tom={w.tom}>{w.selo}</Selo></span>
              <span style={{ fontSize: 13, color: "var(--pm-t2)" }}>{q} anúncio{q === 1 ? "" : "s"} · {reais0(rec(w.o))} em 30 dias</span>
              <span style={{ fontSize: 13, color: "var(--pm-t2)", lineHeight: "18px" }}>{w.txt}</span>
            </button>
          );
        })}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1060 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 34 }}><input type="checkbox" aria-label="Selecionar todos desta onda" checked={todos} style={{ width: 17, height: 17, accentColor: "var(--pm-a)" }}
                onChange={() => setSel((s) => { const n = new Set(s); z.forEach((x) => (todos ? n.delete(chaveDe(x)) : n.add(chaveDe(x)))); return n; })} /></th>
              <th style={th}>Anúncio</th><th style={{ ...th, ...dir }}>Vendas 30 dias</th><th style={th}>Margem</th><th style={{ ...th, ...dir }}>ADS</th><th style={th}>O que muda</th>
              <th style={{ ...th, ...dir }}>Reajuste</th><th style={{ ...th, ...dir }} title="Queda de pedidos em que o ganho de margem empata">Aguenta perder</th><th style={th} />
            </tr>
          </thead>
          <tbody>
            {z.map((x) => {
              const k = chaveDe(x); const c = calcular(x, precos, tarifa); const on = aberto === k; const s = sel.has(k);
              const zerados = x.vars.filter((v) => v.u > 0 && v.e <= 0).length;
              return (
                <Fragment key={k}>
                  <tr className="pm-linha-hv" onClick={() => setAberto(on ? null : k)} style={{ cursor: "pointer", background: s ? "var(--pm-as)" : undefined }}>
                    <td style={td} onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Selecionar ${x.nome ?? x.item_id}`} checked={s} onChange={() => marcar(k)} style={{ width: 17, height: 17, accentColor: "var(--pm-a)" }} /></td>
                    <td style={td}><NomeAnuncio foto={x.foto} nome={x.nome} shop={x.shop_id} item={x.item_id} /></td>
                    <td style={{ ...td, ...dir }}>{reais0(x.receita)}<div style={mini}>{int(Number(x.pedidos))} pedidos</div></td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}><b style={{ color: corM(c.hoje), fontWeight: 600 }}>{pct1(c.hoje)}%</b><span style={{ color: "var(--pm-t3)", padding: "0 5px" }}>→</span><b style={{ color: corM(c.depois), fontWeight: 600 }}>{pct1(c.depois)}%</b></td>
                    <td style={{ ...td, ...dir, color: Number(x.ads_pct) > alvoAds ? "var(--pm-am)" : "var(--pm-g)" }}>{pct1(x.ads_pct)}%</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {c.mudam.slice(0, 2).map((v) => <div key={v.v}>{v.n} <span style={mini}>{pct1(v.p, 2)}</span><span style={{ color: "var(--pm-t3)", padding: "0 4px" }}>→</span><b>{pct1(v.novo, 2)}</b></div>)}
                      {c.mudam.length > 2 && <div style={mini}>mais {c.mudam.length - 2} {c.mudam.length === 3 ? "opção" : "opções"}</div>}
                      {!c.mudam.length && <span style={mini}>nada muda</span>}
                    </td>
                    <td style={{ ...td, ...dir, fontWeight: 600 }}>{c.reajuste >= 0 ? "+" : ""}{pct1(c.reajuste)}%</td>
                    <td style={{ ...td, ...dir }}>{c.tolerancia == null ? <span style={mini} title="O ADS deste anúncio já consome a margem">ADS passa a margem</span> : <><b>{int(c.tolerancia)}%</b><div style={mini}>dos pedidos</div></>}</td>
                    <td style={td}>{zerados > 0 && <Selo tom="r">{zerados} sem estoque</Selo>}</td>
                  </tr>
                  {on && (
                    <tr>
                      <td colSpan={9} style={{ ...td, background: "var(--pm-s2)", padding: "4px 16px 16px 50px" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse" }}>
                          <thead><tr><th style={th}>Opção</th><th style={{ ...th, ...dir }}>Vendidas 30 dias</th><th style={{ ...th, ...dir }}>Custo</th><th style={{ ...th, ...dir }}>Preço hoje</th><th style={{ ...th, ...dir }}>Margem hoje</th><th style={th}>Preço novo</th><th style={{ ...th, ...dir }}>Margem nova</th></tr></thead>
                          <tbody>
                            {c.opcoes.map((v) => {
                              const a = margemNoPreco(x, v.p, v.c, tarifa), b = margemNoPreco(x, v.novo, v.c, tarifa), d = 100 * (v.novo / v.p - 1);
                              return (
                                <tr key={v.v}>
                                  <td style={td}><b style={{ fontWeight: 600 }}>{v.n}</b> <span style={mini}>{v.s}</span>{v.e <= 0 && <> <Selo tom="r">sem estoque</Selo></>}</td>
                                  <td style={{ ...td, ...dir }}>{int(v.u)}</td><td style={{ ...td, ...dir }}>{v.c > 0 ? reais(v.c) : "sem custo"}{(() => { const u = unidade(v.s, v.c); return u ? <div style={{ ...mini, whiteSpace: "nowrap" }}>{u}</div> : null; })()}</td><td style={{ ...td, ...dir }}>{reais(v.p)}</td>
                                  <td style={{ ...td, ...dir, color: corM(a), fontWeight: 600 }}>{a == null ? "—" : `${pct1(a)}%`}</td>
                                  <td style={{ ...td, whiteSpace: "nowrap" }}><CampoPreco valor={v.novo} rotulo={`Preço novo de ${v.n}`} onMudar={(n) => setPreco(`${k}:${v.v}`, n)} />{Math.abs(d) >= 0.05 && <span style={{ ...mini, marginLeft: 6, color: d > teto + 0.05 ? "var(--pm-r)" : "var(--pm-t3)" }}>{d > 0 ? "+" : "−"}{pct1(Math.abs(d))}%</span>}</td>
                                  <td style={{ ...td, ...dir, color: corM(b), fontWeight: 600 }}>{b == null ? "—" : `${pct1(b)}%`}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 10 }}>
                          <button type="button" style={{ ...btnP, opacity: c.mudam.length ? 1 : 0.5 }} disabled={!c.mudam.length} title={c.mudam.length ? undefined : "Nenhum preço muda neste anúncio"} onClick={() => onConferir(x)}>Conferir e enviar este preço</button>
                          <button type="button" style={btnT} onClick={() => x.vars.forEach((v) => setPreco(`${k}:${v.v}`, null))}>Voltar à sugestão</button>
                          <button type="button" style={btnT} onClick={() => { x.vars.forEach((v) => setPreco(`${k}:${v.v}`, v.p)); if (s) marcar(k); }}>Não mexer neste</button>
                          <Link to="/ia/anuncios" search={{ q: x.item_id }} style={btnT}>Ver em Anúncios no ar</Link>
                          <span style={mini}>Sugestão: o menor preço que dá {int(alvo)}%, com teto de {int(teto)}% de aumento. Já conta a mudança de tarifa em R$ 80, 100 e 200.</span>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!z.length && <tr><td colSpan={9} style={{ ...td, color: "var(--pm-t2)", padding: 18 }}>Nenhum anúncio neste grupo.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CampoPreco({ valor, rotulo, onMudar }: { valor: number; rotulo: string; onMudar: (v: number) => void }) {
  const [txt, setTxt] = useState<string | null>(null);
  const ruim = txt != null && !(lerReaisBR(txt) > 0);
  // vale na hora em que o número fica válido: quem clica direto em Conferir não perde o que digitou
  const digitar = (t: string) => { setTxt(t); const n = lerReaisBR(t); if (n > 0) onMudar(Math.round(n * 100) / 100); };
  const sair = () => { if (ruim) toast.error("Preço inválido", { description: "Use o formato 59,90. Ficou o último preço válido." }); setTxt(null); };
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 4, ...campo, borderColor: ruim ? "var(--pm-r)" : "var(--pm-bc)", width: 108 }}>
      <span style={{ color: "var(--pm-t3)" }}>R$</span>
      <input aria-label={rotulo} inputMode="decimal" value={txt ?? pct1(valor, 2)} onChange={(e) => digitar(e.target.value)} onFocus={(e) => e.currentTarget.select()} onBlur={sair}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur(); }}
        style={{ border: 0, outline: "none", background: "none", width: "100%", textAlign: "right", fontWeight: 600, color: "var(--pm-t)", fontSize: 13.5 }} />
    </label>
  );
}

// ───────────────────────────────────────────── Rever custo ou kit
const DECISOES = [{ id: "reduzir_custo", nome: "Negociar compra" }, { id: "rever_kit", nome: "Rever kit" }, { id: "subir_preco", nome: "Subir preço" }, { id: "tirar_catalogo", nome: "Tirar do catálogo" }];
const nomeDecisao = (id: string, fab: boolean) => (id === "reduzir_custo" && fab ? "Reduzir custo" : DECISOES.find((d) => d.id === id)?.nome ?? id);

function ReverCusto({ linhas, p, alvo, onSalvou }: { linhas: Anuncio[]; p: Painel; alvo: number; onSalvou: () => void }) {
  const grupos = useMemo(() => {
    const g = new Map<string, Anuncio[]>();
    linhas.forEach((x) => g.set(x.base_sku ?? x.item_id, [...(g.get(x.base_sku ?? x.item_id) ?? []), x]));
    return [...g.entries()].map(([sku, z]) => {
      const r = z.reduce((s, x) => s + Number(x.receita), 0);
      return { sku, z, r, corte: r > 0 ? z.reduce((s, x) => s + Number(x.custo_corte ?? 0) * Number(x.receita), 0) / r : 0 };
    }).sort((a, b) => b.r - a.r);
  }, [linhas]);
  if (!grupos.length) return <p style={{ color: "var(--pm-t2)" }}>Nenhum produto para rever.</p>;
  return (
    <>
      <p style={{ fontSize: 13, color: "var(--pm-t2)", margin: "0 0 14px", maxWidth: "80ch" }}>Nestes, nem 6% de aumento leva a {int(alvo)}%. A lista está por produto, porque a negociação ou a troca do kit resolve todos os anúncios dele de uma vez.</p>
      {grupos.map((g) => <CartaoCusto key={g.sku} {...g} p={p} alvo={alvo} onSalvou={onSalvou} />)}
    </>
  );
}

function CartaoCusto({ sku, z, r, corte, p, alvo, onSalvou }: { sku: string; z: Anuncio[]; r: number; corte: number; p: Painel; alvo: number; onSalvou: () => void }) {
  const x = z[0]; const salvo = p.custos?.[sku]; const fab = !!x.fabricado; const custo = Number(x.base_custo ?? 0);
  const [dec, setDec] = useState<string | null>(null);
  const [resp, setResp] = useState(salvo?.responsavel_id ?? "renan");
  const [prazo, setPrazo] = useState(salvo?.prazo ?? new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [obs, setObs] = useState(salvo?.obs ?? "");
  const [salvando, setSalvando] = useState(false);
  const salvar = async () => {
    if (!dec) return;
    setSalvando(true);
    const { error } = await supabaseExternal.rpc("custo_revisao_salvar" as never, { p_sku: sku, p_decisao: dec, p_responsavel: resp, p_prazo: prazo, p_obs: obs || null } as never);
    setSalvando(false);
    if (error) { toast.error("Não consegui salvar", { description: error.message }); return; }
    toast.success("Decisão salva", { description: "A tarefa está no quadro de Tarefas." }); setDec(null); onSalvou();
  };
  return (
    <section style={{ ...cartao, marginBottom: 12, overflow: "hidden" }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "12px 22px", alignItems: "center", padding: "14px 16px" }}>
        <div style={{ display: "flex", gap: 11, alignItems: "center", flex: "1 1 280px", minWidth: 0 }}>
          <Foto url={miniatura(x.foto)} size={42} />
          <div style={{ minWidth: 0 }}><h3 style={{ margin: 0, fontSize: 15, lineHeight: "20px", fontWeight: 600 }}>{x.base_nome ?? x.nome}</h3><span style={mini}>SKU {sku} · {x.base_marca || "sem marca"}</span></div>
        </div>
        <div style={{ flex: "0 1 220px" }}>
          {custo > 0 && corte > 0 ? <><span>{reais(custo)}</span><span style={{ color: "var(--pm-t3)", padding: "0 5px" }}>→</span><b>{reais(custo * (1 - corte / 100))}</b></> : <b>{custo > 0 ? reais(custo) : "Sem custo cadastrado"}</b>}
          <div style={mini}>{corte > 0 ? `custo ${int(Math.max(1, corte))}% menor para dar ${int(alvo)}%` : "confira o custo no cadastro"}</div>
        </div>
        <div style={{ flex: "0 0 90px", textAlign: "right" }}><b>{reais0(r)}</b><div style={mini}>{z.length} anúncio{z.length > 1 ? "s" : ""}</div></div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {DECISOES.map((d) => <button key={d.id} type="button" aria-pressed={(dec ?? salvo?.decisao) === d.id} style={{ ...pilula((dec ?? salvo?.decisao) === d.id), height: 30, padding: "0 11px", fontSize: 12.5 }} onClick={() => setDec(dec === d.id ? null : d.id)}>{nomeDecisao(d.id, fab)}</button>)}
        </div>
      </div>
      {salvo && !dec && (
        <div style={{ borderTop: "1px solid var(--pm-b)", padding: "9px 16px", fontSize: 13, color: "var(--pm-t2)", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <span><b style={{ color: "var(--pm-t)" }}>{nomeDecisao(salvo.decisao, fab)}</b> · {salvo.responsavel} · até {ddmm(salvo.prazo)}{salvo.obs ? ` · ${salvo.obs}` : ""}</span>
          <Selo tom={salvo.tarefa_status === "feito" ? "g" : "n"}>{salvo.tarefa_status === "feito" ? "tarefa feita" : salvo.tarefa_status === "fazendo" ? "fazendo" : "a fazer"}</Selo>
          {salvo.tarefa_id && <Link to={"/tarefas" as never} search={{ aba: "empresa", t: salvo.tarefa_id } as never} style={{ color: "var(--pm-at)", fontWeight: 600 }}>abrir tarefa</Link>}
        </div>
      )}
      {dec && (
        <div style={{ borderTop: "1px solid var(--pm-b)", padding: "12px 16px", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <label style={{ ...mini, display: "flex", alignItems: "center", gap: 6 }}>Responsável <select style={campo} value={resp} onChange={(e) => setResp(e.target.value)}>{p.equipe.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}</select></label>
          <label style={{ ...mini, display: "flex", alignItems: "center", gap: 6 }}>Prazo <input type="date" style={campo} value={prazo} onChange={(e) => setPrazo(e.target.value)} /></label>
          <input style={{ ...campo, flex: "1 1 220px", minWidth: 160 }} placeholder="Observação (opcional)" aria-label="Observação" value={obs} onChange={(e) => setObs(e.target.value)} />
          <button type="button" style={btnP} disabled={salvando || !prazo} onClick={() => void salvar()}>{salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : salvo?.tarefa_id ? "Salvar" : "Salvar e criar tarefa"}</button>
        </div>
      )}
      <div style={{ borderTop: "1px solid var(--pm-b)", padding: "2px 16px 8px", overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 520 }}>
          <tbody>
            {z.map((a, i) => {
              const t2 = { ...td, padding: "8px 6px", borderBottom: i === z.length - 1 ? 0 : td.borderBottom, fontSize: 13 };
              return <tr key={chaveDe(a)}><td style={{ ...t2, width: "56%" }}>{a.nome} <span style={mini}>{a.loja} · {a.item_id}</span></td><td style={{ ...t2, ...dir }}>{reais0(a.receita)}</td>
                <td style={{ ...t2, ...dir, fontWeight: 600, color: corM(a.margem_hoje) }}>{pct1(a.margem_hoje)}%</td><td style={{ ...t2, ...dir, color: "var(--pm-t3)" }}>ADS {pct1(a.ads_pct)}%</td></tr>;
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ───────────────────────────────────────────── Em medição
const VER: Record<string, { tom: "g" | "am" | "r" | "n"; nome: string }> = {
  manter: { tom: "g", nome: "Aguentou: manter" }, limite: { tom: "am", nome: "No limite" }, voltar: { tom: "r", nome: "Perdeu demais" },
  poucos: { tom: "n", nome: "Poucos pedidos para concluir" }, medindo: { tom: "n", nome: "Medindo" },
};
function EmMedicao({ lista, onMudou, onVoltar }: { lista: Medicao[]; onMudou: () => void; onVoltar: (m: Medicao) => void }) {
  const [ocupado, setOcupado] = useState<number | null>(null);
  const rpc = async (nome: string, args: Record<string, unknown>, id: number, ok: string) => {
    setOcupado(id);
    const { error } = await supabaseExternal.rpc(nome as never, args as never);
    setOcupado(null);
    if (error) toast.error("Não consegui salvar", { description: error.message }); else { toast.success(ok); onMudou(); }
  };
  const abertas = lista.filter((m) => m.estado === "medindo" || m.estado === "enviando");
  const ordem = (m: Medicao) => (m.estado === "enviando" ? 0 : m.veredito === "voltar" ? 1 : m.veredito === "limite" ? 2 : m.veredito === "medindo" ? 4 : 3);
  const fechadas = lista.filter((m) => !abertas.includes(m));
  return (
    <>
      <p style={{ fontSize: 13, color: "var(--pm-t2)", margin: "0 0 8px", maxWidth: "84ch" }}>Depois do envio, cada anúncio é comparado com até 10 anúncios parecidos que não mudaram de preço. O resultado sai todo dia às 07h37, com os dias já fechados. O dia do envio não conta. Nada volta sozinho.</p>
      {!abertas.length && <p style={{ color: "var(--pm-t2)", padding: "18px 0" }}>Nenhum preço em medição. Comece pela onda 1 em "Subir preço".</p>}
      {[...abertas].sort((a, b) => ordem(a) - ordem(b)).map((m) => {
        const r = m.resultado; const tol = Number(m.tolerancia ?? 0); const dias = Number(r?.dias ?? 0);
        const total = m.inicio && m.medir_ate ? Math.round((Date.parse(m.medir_ate) - Date.parse(m.inicio)) / 864e5) : 7;
        const queda = r?.queda == null ? null : Number(r.queda); const esc = Math.max(50, tol + 15);
        const v = VER[m.veredito ?? "medindo"] ?? VER.medindo; const fim = dias >= total;
        return (
          <div key={m.id} style={{ display: "flex", flexWrap: "wrap", gap: "12px 22px", alignItems: "center", padding: "15px 0", borderBottom: "1px solid var(--pm-b)" }}>
            <div style={{ flex: "1 1 290px" }}>
              <NomeAnuncio foto={m.foto} nome={m.nome} shop={m.shop_id} item={m.item_id} />
              <div style={{ ...mini, marginLeft: 53 }}>{m.mudancas.slice(0, 3).map((q) => `${q.n ?? ""} ${pct1(q.de, 2)} → ${pct1(q.para, 2)}`.trim()).join(" · ")}{m.mudancas.length > 3 ? ` · mais ${m.mudancas.length - 3}` : ""}</div>
            </div>
            {m.estado === "enviando" ? (
              <div style={{ flex: "2 1 360px", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <span style={{ fontSize: 13, flex: "1 1 220px" }}>O envio ficou sem resposta da Shopee. Veja o preço no anúncio e diga o que aconteceu.</span>
                <button type="button" style={btn} disabled={ocupado === m.id} onClick={() => void rpc("preco_medicao_enviada", { p_id: m.id, p_ok: true }, m.id, "Medição começou")}>O preço mudou</button>
                <button type="button" style={btn} disabled={ocupado === m.id} onClick={() => void rpc("preco_medicao_enviada", { p_id: m.id, p_ok: false, p_erro: "não mudou na Shopee" }, m.id, "Envio descartado")}>Não mudou</button>
              </div>
            ) : (
              <>
                <div style={{ flex: "0 0 150px" }}>
                  <div style={{ display: "flex", gap: 3 }}>{Array.from({ length: Math.min(14, total) }, (_, i) => <i key={i} style={{ flex: 1, maxWidth: 20, height: 6, borderRadius: 3, background: i < dias ? "var(--pm-a)" : "var(--pm-s2)" }} />)}</div>
                  <span style={mini}>{dias ? `dia ${dias} de ${total}` : "o 1º resultado sai depois de 1 dia fechado"}</span>
                </div>
                <div style={{ flex: "1 1 240px" }}>
                  {queda != null ? (
                    <>
                      <div role="img" aria-label={`Pedidos ${queda > 0 ? "caíram" : "subiram"} ${pct1(Math.abs(queda))}%, limite ${int(tol)}%`} style={{ position: "relative", height: 10, borderRadius: 5, background: `linear-gradient(90deg, var(--pm-gs) ${(100 * tol) / esc}%, var(--pm-rs) ${(100 * tol) / esc}%)`, margin: "20px 0 6px" }}>
                        <i style={{ position: "absolute", top: -4, left: `${Math.max(0, Math.min(99, (100 * queda) / esc))}%`, width: 4, height: 18, borderRadius: 2, background: "var(--pm-t)" }} />
                        <b style={{ position: "absolute", top: -21, left: `${Math.max(0, Math.min(62, (100 * queda) / esc))}%`, fontSize: 12, whiteSpace: "nowrap" }}>{queda > 0 ? "−" : "+"}{pct1(Math.abs(queda))}% de pedidos</b>
                      </div>
                      <div style={mini}>{int(Number(r?.pedidos ?? 0))} pedidos, esperado {pct1(Number(r?.esperado ?? 0))} · aguenta até −{int(tol)}%</div>
                      <div style={mini}>margem depois do ADS: {reais(Number(r?.margem_dia_antes ?? 0))} → {reais(Number(r?.margem_dia_depois ?? 0))} por dia</div>
                    </>
                  ) : <span style={mini}>aguenta perder até {int(tol)}% dos pedidos</span>}
                  {r && Number(r.parecidos) < 3 && <div style={{ ...mini, color: "var(--pm-am)" }}>poucos anúncios parecidos para comparar: leia com cuidado</div>}
                  {r?.mexeu_ads && <div style={{ ...mini, color: "var(--pm-am)" }}>mexeram no ADS deste anúncio durante a medição</div>}
                  {r?.sem_estoque && <div style={{ ...mini, color: "var(--pm-r)" }}>faltou estoque durante a medição</div>}
                </div>
                <div style={{ flex: "0 1 300px", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <Selo tom={v.tom}>{v.nome}</Selo>
                  {(fim || m.veredito === "voltar") && (
                    <>
                      <button type="button" style={{ ...(m.veredito === "manter" ? btnP : btn), height: 32, padding: "0 13px" }} disabled={ocupado === m.id} onClick={() => void rpc("preco_medicao_decidir", { p_id: m.id, p_acao: "manter" }, m.id, "Preço mantido")}>Manter</button>
                      {m.veredito !== "manter" && <button type="button" style={{ ...btn, height: 32, padding: "0 13px" }} disabled={ocupado === m.id} onClick={() => void rpc("preco_medicao_decidir", { p_id: m.id, p_acao: "estender" }, m.id, "Mais 7 dias de medição")}>Medir mais 7 dias</button>}
                    </>
                  )}
                  <button type="button" style={{ ...(m.veredito === "voltar" ? btnP : btnT), height: 32, padding: "0 13px" }} disabled={ocupado === m.id} onClick={() => onVoltar(m)}>Voltar o preço</button>
                </div>
              </>
            )}
          </div>
        );
      })}
      {fechadas.length > 0 && (
        <details style={{ marginTop: 20 }}>
          <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13.5 }}>Encerradas nos últimos 60 dias ({fechadas.length})</summary>
          {fechadas.map((m) => (
            <div key={m.id} style={{ display: "flex", flexWrap: "wrap", gap: "8px 22px", alignItems: "center", padding: "11px 0", borderBottom: "1px solid var(--pm-b)" }}>
              <div style={{ flex: "1 1 290px" }}><NomeAnuncio foto={m.foto} nome={m.nome} shop={m.shop_id} item={m.item_id} /></div>
              <span style={{ ...mini, flex: "1 1 220px" }}>{ddmm(m.criado_em)} · {m.criado_por ?? ""}{m.resultado?.queda != null ? ` · pedidos ${Number(m.resultado.queda) > 0 ? "−" : "+"}${pct1(Math.abs(Number(m.resultado.queda)))}%` : ""}{m.erro ? ` · ${m.erro}` : ""}</span>
              <Selo tom={m.estado === "mantido" ? "g" : m.estado === "voltou" ? "am" : "r"}>{m.estado === "mantido" ? "preço mantido" : m.estado === "voltou" ? "preço voltou" : "não enviado"}</Selo>
            </div>
          ))}
        </details>
      )}
    </>
  );
}
