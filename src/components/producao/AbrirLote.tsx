// Iniciar produção (abre o lote): SKU → big bag (qualquer um com saldo; os da farinha da ficha primeiro) → embalagem → quem está em cada etapa.
// O código do lote (prefixo-AAAAMMDD-NN) nasce no banco (producao_abrir_lote).
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { Botao, Campo, Entrada, Escolha } from "./ui";
import { abrirFolhaControle, abrirFolhaPrevia } from "./abrirFolha";
import { abrirAbaEspera } from "./folhaControle";
import { usePerfil } from "@/hooks/usePerfil";
import {
  ETAPAS, embalagensDaFicha, erroMsg, farinha2PorSaco, farinhaCurta, farinhaPorSaco, int, kg, useBigBags, useInsumos, useOrdensProducao, useParametros, usePessoas, type Etapa, type OrdemProducao,
} from "@/lib/producao";

export function AbrirLote({ aberto, op, onFechar, onAberto }: {
  aberto: boolean; op?: OrdemProducao | null; onFechar: () => void; onAberto: (id: number) => void;
}) {
  const qc = useQueryClient();
  const params = useParametros();
  const bags = useBigBags();
  const insumos = useInsumos();
  const pessoas = usePessoas();
  const ops = useOrdensProducao(false);

  const [sku, setSku] = useState("");
  const [bag, setBag] = useState("");
  const [bag2, setBag2] = useState(""); // 07/dez: big bag da 2ª farinha (ficha com 2 farinhas, ex.: 16069)
  const [emb, setEmb] = useState("");
  const [qtd, setQtd] = useState("");
  const [quem, setQuem] = useState<Partial<Record<Etapa, string>>>(() => {
    try { return JSON.parse(localStorage.getItem("producao.quem") || "{}"); } catch { return {}; }
  });
  const [salvando, setSalvando] = useState(false);
  const [opId, setOpId] = useState("");
  const { perfil } = usePerfil();
  // 11/nov (dono): ao iniciar, sai a folha de controle (1 página: ficha, planejado, equipe, mão de obra e checklist) para imprimir
  const [folha, setFolha] = useState(() => {
    try { return localStorage.getItem("producao.folha") !== "0"; } catch { return true; }
  });

  const par = params.data?.find((p) => p.sku === sku) ?? null;
  // 08/nov (dono): na escolha do produto e do big bag, mostrar a MATÉRIA-PRIMA (o código do bag — JAJU-3310-02 — não diz
  // se é a farinha branca ou a marrom, fina ou média). Nome do produto só dos SKUs da produção.
  const skusPar = (params.data ?? []).map((p) => p.sku);
  const nomesQ = useQuery({
    queryKey: ["producao", "nomes-produtos", skusPar.join(",")],
    enabled: aberto && skusPar.length > 0,
    queryFn: async () => {
      const { data } = await supabaseExternal.from("produtos").select("sku, nome").in("sku", skusPar);
      return Object.fromEntries(((data ?? []) as { sku: string; nome: string | null }[]).map((x) => [x.sku, x.nome ?? ""]));
    },
  });
  const nomeInsumo = (id: number | null | undefined) => (id == null ? "" : (insumos.data ?? []).find((i) => Number(i.id) === Number(id))?.nome ?? "");
  const materiaPrima = (p: typeof par) => {
    if (!p) return "";
    const f = farinhaCurta(nomeInsumo(p.farinha_id)) || "farinha não definida na ficha";
    const m = p.mistura_insumo_id ? nomeInsumo(p.mistura_insumo_id) : "";
    if (p.farinha2_id && p.farinha2_pct) {
      const pc = Number(p.farinha2_pct);
      return `${f} (${100 - pc}%) + ${farinhaCurta(nomeInsumo(p.farinha2_id))} (${pc}%)`;
    }
    return m ? `${f} + ${m}` : f;
  };
  const nomeCurtoProduto = (s: string) => {
    const n = nomesQ.data?.[s] ?? "";
    return n.length > 48 ? `${n.slice(0, 47)}…` : n;
  };
  const embalagens = (insumos.data ?? []).filter((i) => i.tipo === "embalagem" && i.ativo);
  const embSel = embalagens.find((e) => String(e.id) === emb) ?? null;
  // as embalagens da ficha (padrão + alternativas) aparecem como botões; o "outra" abre a lista inteira
  const daFicha = embalagensDaFicha(par, insumos.data);
  const [outraEmb, setOutraEmb] = useState(false);
  const bagsDoSku = useMemo(
    // 10/dez/2026 (dono): qualquer big bag classificado e com saldo; os da farinha da ficha primeiro
    () => (bags.data ?? []).filter((b) => par && !b.a_classificar && !b.lote_aberto && b.saldo_kg >= farinhaPorSaco(par))
      .sort((a, b) => Number(b.insumo_id === par?.farinha_id) - Number(a.insumo_id === par?.farinha_id)),
    [bags.data, par],
  );
  const duas = !!(par?.farinha2_id && par.farinha2_pct);
  const bagsDoSku2 = useMemo(
    () => (bags.data ?? []).filter((b) => par && duas && !b.a_classificar && !b.lote_aberto && b.saldo_kg >= farinha2PorSaco(par))
      .sort((a, b) => Number(b.insumo_id === par?.farinha2_id) - Number(a.insumo_id === par?.farinha2_id)),
    [bags.data, par, duas],
  );
  const aClassificar = (bags.data ?? []).filter((b) => b.a_classificar).length;
  const bagSel = bagsDoSku.find((b) => String(b.id) === bag) ?? null;
  const bagSel2 = bagsDoSku2.find((b) => String(b.id) === bag2) ?? null;
  const bagsOk = !!bagSel && (!duas || !!bagSel2);
  // sacos que os big bags escolhidos rendem (com 2 farinhas, o menor dos dois)
  const rendeBags = bagSel && par
    ? Math.min(Math.floor(bagSel.saldo_kg / farinhaPorSaco(par)), bagSel2 ? Math.floor(bagSel2.saldo_kg / farinha2PorSaco(par)) : Infinity)
    : 0;
  const etapas = ETAPAS.filter((e) => e.id !== "etiquetagem" || embSel?.precisa_etiqueta);

  // 23/dez (layout novo): bipar a etiqueta do big bag (leitor USB/teclado ou câmera) escolhe o big bag — e o produto,
  // quando só uma ficha usa aquela farinha. O código fica pendente até o produto estar escolhido.
  const [bipe, setBipe] = useState("");
  const [pendente, setPendente] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  function bipar(texto: string) {
    const cod = texto.trim().toUpperCase().replace(/^QA,/, "");
    if (!cod) return;
    setBipe("");
    const b = (bags.data ?? []).find((x) => x.codigo.toUpperCase() === cod);
    if (!b) return toast.error(`Nenhum big bag com o código ${cod}.`);
    if (b.a_classificar) return toast.error(`${b.codigo} ainda não tem o tipo de farinha: classifique em Matéria-prima.`);
    if (b.lote_aberto) return toast.error(`${b.codigo} já está no lote aberto ${b.lote_aberto}.`);
    if (b.saldo_kg <= 0) return toast.error(`${b.codigo} está sem saldo.`);
    if (!par) {
      const fichas = (params.data ?? []).filter((p) => Number(p.farinha_id) === Number(b.insumo_id) || Number(p.farinha2_id) === Number(b.insumo_id));
      if (fichas.length !== 1) {
        setPendente(b.codigo);
        return toast.info(`${b.codigo} · ${farinhaCurta(b.insumo)}. ${fichas.length ? `Vira ${fichas.map((f) => f.sku).join(", ")}: escolha o produto.` : "Nenhuma ficha usa esta farinha: escolha o produto."}`);
      }
      setPendente(b.codigo);
      setSku(fichas[0].sku);
      return;
    }
    aplicarBag(b.codigo);
  }
  function aplicarBag(codigo: string) {
    if (!par) return;
    const b = (bags.data ?? []).find((x) => x.codigo === codigo);
    if (!b) return;
    const no2 = duas && Number(b.insumo_id) === Number(par.farinha2_id) && Number(b.insumo_id) !== Number(par.farinha_id);
    const lista = no2 ? bagsDoSku2 : bagsDoSku;
    if (!lista.some((x) => x.id === b.id)) return toast.error(`${b.codigo} não tem farinha para 1 saco deste produto.`);
    if (no2) setBag2(String(b.id)); else setBag(String(b.id));
    const daFicha = Number(b.insumo_id) === Number(no2 ? par.farinha2_id : par.farinha_id);
    if (daFicha) toast.success(`${b.codigo} · ${farinhaCurta(b.insumo)}: é a farinha da ficha.`);
    else toast.warning(`${b.codigo} é de ${farinhaCurta(b.insumo)}; a ficha pede ${farinhaCurta(nomeInsumo(no2 ? par.farinha2_id : par.farinha_id))}. Confira antes de começar.`);
  }
  useEffect(() => {
    // depois do efeito que limpa o big bag quando o produto muda (ele roda mais abaixo, no mesmo ciclo)
    if (pendente && par) { const c = pendente; setPendente(null); setTimeout(() => aplicarBag(c), 0); }
  }, [pendente, par?.sku, bagsDoSku.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sku && params.data?.length === 1) setSku(params.data[0].sku);
  }, [params.data, sku]);
  // veio de uma ordem de produção: produto e ordem já escolhidos
  useEffect(() => {
    if (!aberto) return;
    if (op) { setSku(op.sku); setOpId(String(op.id)); } else setOpId("");
  }, [aberto, op?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const opsDoSku = (ops.data ?? []).filter((o) => o.sku === sku && o.status === "aberta" && !o.lote_aberto_id && o.falta > 0);
  const opSel = opsDoSku.find((o) => String(o.id) === opId) ?? null;
  useEffect(() => {
    // produto trocado: a ordem escolhida só vale se for dele; sem escolha, usa a única ordem aberta do produto
    if (opId && !opsDoSku.some((o) => String(o.id) === opId)) setOpId("");
    else if (!opId && !op && opsDoSku.length === 1) setOpId(String(opsDoSku[0].id));
  }, [sku, ops.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (par) setEmb(par.embalagem_padrao_id ? String(par.embalagem_padrao_id) : "");
    setOutraEmb(false);
    setBag("");
    setBag2("");
  }, [par?.sku]); // eslint-disable-line react-hooks/exhaustive-deps
  // a ordem de produção diz em qual embalagem produzir
  useEffect(() => {
    if (opSel?.embalagem_id) setEmb(String(opSel.embalagem_id));
  }, [opSel?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (bagSel && par && (!duas || bagSel2)) {
      setQtd(String(opSel ? Math.min(rendeBags, opSel.falta) : rendeBags));
    }
  }, [bagSel?.id, bagSel2?.id, opSel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 11/nov (dono): baixar/imprimir a folha já no diálogo, antes de iniciar (a impressão do navegador tem "Salvar como PDF")
  async function folhaAgora() {
    if (!par || !bagSel) return toast.error("Escolha o produto e o big bag.");
    if (duas && !bagSel2) return toast.error("Escolha o big bag da segunda farinha.");
    const aba = abrirAbaEspera();
    const nomes = Object.fromEntries((pessoas.data ?? []).map((p) => [p.id, p.nome]));
    const equipe = Object.fromEntries(etapas.filter((e) => quem[e.id]).map((e) => [e.id, nomes[quem[e.id] as string] ?? ""]));
    try {
      await abrirFolhaPrevia({ par, bag: bagSel, bag2: bagSel2, emb: embSel, qtd: qtd ? Number(qtd) : null, op: opSel, equipe, nomeProduto: nomesQ.data?.[par.sku] }, aba, perfil?.nome);
    } catch (e) { toast.error(`Folha de controle: ${erroMsg(e)}`); }
  }

  async function abrir() {
    if (!par || !bagSel) return toast.error("Escolha o produto e o big bag.");
    if (duas && !bagSel2) return toast.error("Escolha o big bag da segunda farinha.");
    if (!quem.envase) return toast.error("Diga quem está no envase.");
    const pessoasEtapa = Object.fromEntries(etapas.map((e) => [e.id, quem[e.id] ?? ""]));
    // a aba da folha abre no clique (depois do await o navegador bloquearia)
    const aba = folha ? abrirAbaEspera() : null;
    setSalvando(true);
    const { data, error } = await supabaseExternal.rpc("producao_abrir_lote" as never, {
      p_sku: par.sku, p_big_bag: bagSel.id, p_embalagem: emb ? Number(emb) : null,
      p_qtd_planejada: qtd ? Number(qtd) : null, p_pessoas: pessoasEtapa,
      ...(duas && bagSel2 ? { p_big_bag2: bagSel2.id } : {}),
    } as never);
    setSalvando(false);
    if (error) { aba?.close(); return toast.error(erroMsg(error)); }
    try {
      localStorage.setItem("producao.quem", JSON.stringify(quem));
      localStorage.setItem("producao.folha", folha ? "1" : "0");
    } catch { /* sem armazenamento local */ }
    const lote = data as unknown as { id: number; codigo: string };
    if (opSel) {
      const { error: e2 } = await supabaseExternal.from("producao_ordem" as never).update({ op_id: opSel.id } as never).eq("id", lote.id);
      if (e2) toast.error(`Lote aberto, mas não ficou ligado à ordem #${opSel.id}: ${erroMsg(e2)}`);
    }
    toast.success(`Lote ${lote.codigo} aberto${opSel ? ` para a ordem #${opSel.id}` : ""}. Ajuste a datadora para esse código.`);
    if (folha) {
      if (!aba) toast.error("O navegador bloqueou a folha de controle: libere pop-ups e use o botão “Folha de controle” no lote.");
      else void abrirFolhaControle(lote.id, aba, perfil?.nome).catch((e) => toast.error(`Folha de controle: ${erroMsg(e)}`));
    }
    void qc.invalidateQueries({ queryKey: ["producao"] });
    onAberto(lote.id);
  }

  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && onFechar()}>
      <DialogContent className="pm-ui max-w-lg" style={{ background: "var(--pm-s)", color: "var(--pm-t)" }}>
        <DialogHeader><DialogTitle>Iniciar produção</DialogTitle></DialogHeader>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Campo rotulo="Produto" dica={par ? `Matéria-prima: ${materiaPrima(par)}` : undefined}>
            <Escolha value={sku} onChange={(e) => setSku(e.target.value)}>
              <option value="">Escolha…</option>
              {(params.data ?? []).map((p) => (
                <option key={p.sku} value={p.sku}>
                  {p.sku}{nomeCurtoProduto(p.sku) ? ` · ${nomeCurtoProduto(p.sku)}` : ""} · {materiaPrima(p)}
                </option>
              ))}
            </Escolha>
          </Campo>
          <Campo rotulo="Bipar o big bag" dica="Leitor de código de barras ou câmera: escolhe o big bag (e o produto, se só uma ficha usa a farinha).">
            <div style={{ display: "flex", gap: 6 }}>
              <Entrada value={bipe} onChange={(e) => setBipe(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); bipar(bipe); } }}
                placeholder="ex.: JAJU-3731-12" style={{ fontFamily: "'JetBrains Mono', ui-monospace, monospace" }} aria-label="Código do big bag" />
              <Botao onClick={() => bipar(bipe)} disabled={!bipe.trim()}>OK</Botao>
              {temCamera() && <Botao onClick={() => setCamera(true)}>Câmera</Botao>}
            </div>
          </Campo>
          {camera && <LeitorCamera onLido={(t) => { setCamera(false); bipar(t); }} onFechar={() => setCamera(false)} />}
          {sku && (opsDoSku.length > 0 || opSel) && (
            <Campo rotulo="Ordem de produção" dica={opSel?.obs ? `Obs.: ${opSel.obs}` : undefined}>
              <Escolha value={opId} onChange={(e) => setOpId(e.target.value)}>
                <option value="">sem ordem</option>
                {opsDoSku.map((o) => (
                  <option key={o.id} value={o.id}>
                    #{o.id} · faltam {int(o.falta)} de {int(o.qtd)}{o.prazo ? ` · até ${o.prazo.slice(8, 10)}/${o.prazo.slice(5, 7)}` : ""}{o.prioridade === "urgente" ? " · URGENTE" : ""}
                  </option>
                ))}
              </Escolha>
            </Campo>
          )}
          <Campo
            rotulo={duas ? `Big bag de ${farinhaCurta(nomeInsumo(par?.farinha_id))} (${100 - Number(par?.farinha2_pct)}%)` : "Big bag de origem"}
            dica={par && !bagsDoSku.length
              ? (aClassificar ? `Nenhum big bag com saldo. Há ${aClassificar} big bag(s) a classificar em Entradas.` : "Nenhum big bag com saldo.")
              : par && bagSel && bagSel.insumo_id !== par.farinha_id ? `Atenção: este big bag é de ${farinhaCurta(bagSel.insumo)}; a ficha pede ${farinhaCurta(nomeInsumo(par.farinha_id)) || "outra farinha"}.`
              : par ? `A ficha pede ${farinhaCurta(nomeInsumo(par.farinha_id)) || "farinha não definida"} (aparecem primeiro); dá para escolher qualquer big bag.` : undefined}
          >
            <Escolha value={bag} onChange={(e) => setBag(e.target.value)} disabled={!par}>
              <option value="">Escolha…</option>
              {bagsDoSku.map((b) => (
                <option key={b.id} value={b.id}>{b.insumo_id === par?.farinha_id ? "" : "(outra farinha) "}{b.codigo} · {farinhaCurta(b.insumo)} · {kg(b.saldo_kg, 0)} · rende {int(Math.floor(b.saldo_kg / farinhaPorSaco(par!)))} sacos</option>
              ))}
            </Escolha>
          </Campo>
          {duas && par && (
            <Campo
              rotulo={`Big bag de ${farinhaCurta(nomeInsumo(par.farinha2_id))} (${Number(par.farinha2_pct)}%)`}
              dica={!bagsDoSku2.length
                ? "Nenhum big bag com saldo."
                : `Cada saco leva ${kg(farinhaPorSaco(par), 3)} da 1ª farinha + ${kg(farinha2PorSaco(par), 3)} desta.${bagSel && bagSel2 ? ` Os dois bags rendem ${int(rendeBags)} sacos.` : ""}`}
            >
              <Escolha value={bag2} onChange={(e) => setBag2(e.target.value)}>
                <option value="">Escolha…</option>
                {bagsDoSku2.map((b) => (
                  <option key={b.id} value={b.id}>{b.insumo_id === par.farinha2_id ? "" : "(outra farinha) "}{b.codigo} · {farinhaCurta(b.insumo)} · {kg(b.saldo_kg, 0)} · rende {int(Math.floor(b.saldo_kg / farinha2PorSaco(par)))} sacos</option>
                ))}
              </Escolha>
            </Campo>
          )}
          {daFicha.length > 1 && (
            <Campo rotulo="Embalagem deste lote" dica={opSel?.embalagem ? `a ordem #${opSel.id} pede: ${opSel.embalagem}` : undefined}>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                {daFicha.map((e) => {
                  const sel = String(e.id) === emb;
                  return (
                    <button key={e.id} type="button" onClick={() => { setEmb(String(e.id)); setOutraEmb(false); }}
                      style={{ padding: "7px 11px", borderRadius: 9, fontSize: 13, cursor: "pointer", textAlign: "left",
                        border: `1px solid ${sel ? "var(--pm-a)" : "var(--pm-bc)"}`, background: sel ? "var(--pm-a)" : "var(--pm-s)", color: sel ? "#fff" : "var(--pm-t)" }}>
                      <div style={{ fontWeight: 650 }}>{e.nome}</div>
                      <div style={{ fontSize: 11, opacity: 0.8 }}>{e.padrao ? "padrão" : "alternativa"}{e.precisa_etiqueta ? " · com etiqueta" : ""}</div>
                    </button>
                  );
                })}
                {!outraEmb && <button type="button" onClick={() => setOutraEmb(true)} style={{ fontSize: 12, color: "var(--pm-t2)", background: "none", border: "none", cursor: "pointer", textDecoration: "underline" }}>outra…</button>}
              </div>
            </Campo>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: 10 }}>
            {daFicha.length > 1 && !outraEmb ? (
              <Campo rotulo="Etiquetagem">
                <div style={{ fontSize: 12.5, paddingTop: 8, color: "var(--pm-t2)" }}>{embSel?.precisa_etiqueta ? "esta embalagem leva etiqueta: a etapa de etiquetagem entra no lote" : "sem etiqueta"}</div>
              </Campo>
            ) : (
              <Campo rotulo="Embalagem" dica={embSel?.precisa_etiqueta ? "precisa de etiqueta: a etapa de etiquetagem entra no lote" : undefined}>
                <Escolha value={emb} onChange={(e) => setEmb(e.target.value)}>
                  {embalagens.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
                </Escolha>
              </Campo>
            )}
            <Campo rotulo="Sacos planejados">
              <Entrada inputMode="numeric" value={qtd} onChange={(e) => setQtd(e.target.value)} />
            </Campo>
          </div>
          {par?.mistura_insumo_id && par.mistura_un_kg && par.mistura_farinha_kg ? (
            <div style={{ fontSize: 12.5, border: "1px solid var(--pm-bs)", borderRadius: 10, padding: "8px 10px", background: "var(--pm-s2)" }}>
              <b>Mistura:</b> cada {kg(par.mistura_farinha_kg, 0)} de farinha vão com 1 pacote de{" "}
              {(insumos.data ?? []).find((i) => i.id === par.mistura_insumo_id)?.nome ?? "componente"}.
              {Number(qtd) > 0 && (
                <> Para {int(Number(qtd))} sacos: ≈ {int(Math.ceil((Number(qtd) * par.consumo_padrao_kg) / (par.mistura_farinha_kg + par.mistura_un_kg)))} pacotes
                  e {kg(Number(qtd) * farinhaPorSaco(par), 0)} de farinha.</>
              )}
            </div>
          ) : null}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--pm-t2)" }}>Quem está em cada etapa</span>
            {etapas.map((e) => (
              <div key={e.id} style={{ display: "grid", gridTemplateColumns: "150px 1fr", alignItems: "center", gap: 10 }}>
                <span style={{ fontSize: 13 }}>{e.nome}</span>
                <Escolha value={quem[e.id] ?? ""} onChange={(ev) => setQuem((q) => ({ ...q, [e.id]: ev.target.value }))}>
                  <option value="">—</option>
                  {(pessoas.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
                </Escolha>
              </div>
            ))}
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
            <input type="checkbox" checked={folha} onChange={(e) => setFolha(e.target.checked)} />
            Imprimir a folha de controle (ficha, planejado, equipe, mão de obra por saco e checklist)
          </label>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
            <Botao onClick={folhaAgora} disabled={!bagsOk} title="Abre a folha para imprimir ou salvar em PDF, sem iniciar o lote">Folha de controle (PDF)</Botao>
            <div style={{ flex: 1 }} />
            <Botao onClick={onFechar}>Cancelar</Botao>
            <Botao tom="primario" onClick={abrir} disabled={salvando || !bagsOk}>{salvando ? "Iniciando…" : "Iniciar produção"}</Botao>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Leitura do QR / Code128 da etiqueta pela câmera (BarcodeDetector do navegador: Chrome no Android e no Windows).
type Detector = { detect: (src: CanvasImageSource) => Promise<Array<{ rawValue: string }>> };
const temCamera = () => typeof window !== "undefined" && "BarcodeDetector" in window && !!navigator.mediaDevices?.getUserMedia;

function LeitorCamera({ onLido, onFechar }: { onLido: (t: string) => void; onFechar: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => {
    let parar = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (parar) return;
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const Ctor = (window as unknown as { BarcodeDetector: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
        const det = new Ctor({ formats: ["qr_code", "code_128"] });
        const ler = async () => {
          if (parar) return;
          try {
            const r = await det.detect(v);
            if (r[0]?.rawValue) { onLido(r[0].rawValue); return; }
          } catch { /* quadro ainda não pronto */ }
          timer = setTimeout(ler, 250);
        };
        void ler();
      } catch (e) {
        setErro(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { parar = true; if (timer) clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "center" }}>
      {erro ? <p style={{ margin: 0, color: "var(--pm-r)", fontSize: 13 }}>Não deu para abrir a câmera ({erro}). Digite o código.</p>
        : <video ref={video} muted playsInline style={{ width: "100%", maxHeight: 260, borderRadius: 12, background: "#000", objectFit: "cover" }} />}
      <Botao tom="fantasma" onClick={onFechar}>Fechar a câmera</Botao>
    </div>
  );
}
