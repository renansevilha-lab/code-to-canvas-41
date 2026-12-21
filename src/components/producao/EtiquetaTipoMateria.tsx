// Etiqueta Zebra por TIPO de matéria-prima (21/dez/2026, pedido do dono): uma por farinha cadastrada,
// para colar no big bag e reconhecer de longe o que tem dentro (cor + grão em letra grande), com os
// campos da contagem para preencher à mão. Complementa a etiqueta do big bag (EtiquetaBigBag), que é
// por lote/NF. Mesmo caminho de impressão: ZPL cru → fulfillment-inbound?modulo=imprimir.
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { supabaseExternal } from "@/integrations/supabase/external-client";
import { zplSan } from "@/lib/identificador";
import { kg, type BigBag, type Insumo, type Parametro } from "@/lib/producao";
import { Botao, Cartao, tabela, td, th } from "./ui";
import { useImpressaoBigBag } from "./EtiquetaBigBag";

/** "Farinha de mandioca MARROM (Lotus) — fina" → { material: "MANDIOCA MARROM", origem: "Lotus", grao: "FINA" }. */
export function partesMateria(nome: string) {
  const [antes, depois] = nome.split(/\s+[—–]\s+|\s+-\s+(?=[^-]+$)/);
  const origem = antes.match(/\(([^)]+)\)/)?.[1] ?? "";
  const material = antes.replace(/\([^)]*\)/g, "").replace(/^farinha de\s+/i, "").replace(/\s+/g, " ").trim().toUpperCase();
  return { material, origem, grao: (depois ?? "").trim().toUpperCase() };
}

export function gerarZplTipoMateria(ins: Pick<Insumo, "id" | "nome">, skus: string[]): string {
  const { material, origem, grao } = partesMateria(ins.nome);
  const cod = `MP${ins.id}`;
  const fMat = material.length > 16 ? 70 : 92;
  const fGrao = grao.length > 7 ? 150 : 190;
  const vira = skus.length ? `VIRA: ${skus.join(", ")}` : "";
  return [
    "^XA", "^CI28", "^PW812", "^LL1218", "^LH0,0",
    "^FO30,30^GB752,80,80^FS",
    "^FO30,50^A0N,46,46^FB752,1,0,C,0^FR^FDMATERIA-PRIMA^FS",
    `^FO20,135^A0N,${fMat},${Math.round(fMat * 0.82)}^FB772,2,0,C,0^FD${zplSan(material)}^FS`,
    // grão em faixa preta, o que se lê de longe
    "^FO30,330^GB752,250,250^FS",
    `^FO30,${455 - Math.round(fGrao / 2)}^A0N,${fGrao},${Math.round(fGrao * 0.8)}^FB752,1,0,C,0^FR^FD${zplSan(grao || "-")}^FS`,
    `^FO30,600^A0N,40,38^FB752,1,0,C,0^FDFornecedor: ${zplSan(origem || "-")}^FS`,
    ...(vira ? [`^FO30,650^A0N,32,30^FB752,2,0,C,0^FD${zplSan(vira)}^FS`] : []),
    `^FO256,720^BY3,2,70^BCN,70,Y,N,N^FD${cod}^FS`,
    // contagem à mão
    "^FO30,840^GB752,320,3^FS",
    "^FO50,865^A0N,34,32^FDBIG BAG No:^FS", "^FO270,895^GB490,2,2^FS",
    "^FO50,940^A0N,34,32^FDPESO CONTADO (kg):^FS", "^FO400,970^GB360,2,2^FS",
    "^FO50,1015^A0N,34,32^FDDATA:^FS", "^FO170,1045^GB590,2,2^FS",
    "^FO50,1090^A0N,34,32^FDCONFERIDO POR:^FS", "^FO330,1120^GB430,2,2^FS",
    "^FO0,1170^A0N,28,28^FB812,1,0,C,0^FDCONTROLE INTERNO - NAO RETIRAR^FS",
    "^XZ",
  ].join("");
}

/** Cartão em Entradas: uma linha por tipo de farinha, com quantos big bags tem saldo e o botão de imprimir. */
export function EtiquetasPorTipo({ farinhas, parametros, bags }: { farinhas: Insumo[]; parametros: Parametro[]; bags: BigBag[] }) {
  const { seletor, pronto } = useImpressaoBigBag();
  const [imprimindo, setImprimindo] = useState<number | null>(null);
  const linhas = useMemo(() => farinhas.map((f) => {
    const skus = parametros.filter((p) => p.ativo !== false && (Number(p.farinha_id) === Number(f.id) || Number(p.farinha2_id) === Number(f.id))).map((p) => p.sku).sort();
    const comSaldo = bags.filter((b) => Number(b.insumo_id) === Number(f.id) && b.saldo_kg > 0);
    return { f, skus, n: comSaldo.length, saldo: comSaldo.reduce((t, b) => t + b.saldo_kg, 0) };
  }), [farinhas, parametros, bags]);

  async function imprimir(f: Insumo, skus: string[], copias: number) {
    let printerId = 0;
    try { printerId = Number(localStorage.getItem("separacao.printerId")) || 0; } catch { /* noop */ }
    if (!printerId) return toast.warning("Escolha a impressora primeiro.");
    setImprimindo(Number(f.id));
    try {
      const zpl = Array.from({ length: Math.max(1, copias) }, () => gerarZplTipoMateria(f, skus)).join("");
      const { data: res, error } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { modulo: "imprimir", zpl, printer_id: printerId, title: `Tipo ${partesMateria(f.nome).material} ${partesMateria(f.nome).grao}` },
      });
      if (error) throw new Error(error.message);
      if (!(res as { ok?: boolean })?.ok) throw new Error(JSON.stringify((res as { resposta?: unknown })?.resposta ?? res));
      toast.success(`${Math.max(1, copias)} etiqueta(s) enviada(s) à impressora.`);
    } catch (e) {
      toast.error("Falha ao imprimir a etiqueta", { description: e instanceof Error ? e.message : String(e) });
    } finally { setImprimindo(null); }
  }

  return (
    <Cartao titulo="Etiqueta por tipo de matéria-prima" direita={seletor}>
      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: "var(--pm-t3)" }}>
        Uma etiqueta para cada farinha: material e grão em letra grande, os produtos que ela vira e campos para a contagem.
        "Imprimir" sai uma por big bag com saldo daquele tipo.
      </p>
      <table style={tabela}>
        <thead><tr>
          <th style={th}>Matéria-prima</th><th style={th}>Vira</th>
          <th style={{ ...th, textAlign: "right" }}>Big bags com saldo</th><th style={th} />
        </tr></thead>
        <tbody>
          {linhas.map(({ f, skus, n, saldo }) => (
            <tr key={f.id}>
              <td style={td}>{f.nome}</td>
              <td style={td}>{skus.join(", ") || "—"}</td>
              <td style={{ ...td, textAlign: "right" }}>{n} {n > 0 && <span style={{ color: "var(--pm-t3)" }}>· {kg(saldo, 0)}</span>}</td>
              <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap" }}>
                <Botao onClick={() => imprimir(f, skus, 1)} disabled={!pronto || imprimindo != null}>1 etiqueta</Botao>{" "}
                <Botao onClick={() => imprimir(f, skus, n)} disabled={!pronto || imprimindo != null || n === 0}>
                  {imprimindo === Number(f.id) ? "Imprimindo…" : `Imprimir ${n}`}
                </Botao>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Cartao>
  );
}
