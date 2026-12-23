// Etiqueta de controle interno do big bag (Zebra ZD220, bobina 10x15, 203 dpi = 812x1218 dots).
// Mesmo caminho da identificadora da Separação: ZPL cru → fulfillment-inbound?modulo=imprimir → PrintNode
// ou fila própria. A impressora escolhida é a mesma da Separação (localStorage separacao.printerId).
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabaseExternal, EXTERNAL_URL, EXTERNAL_PUBLISHABLE_KEY } from "@/integrations/supabase/external-client";
import { listarImpressoras } from "@/lib/impressoras";
import { zplSan } from "@/lib/identificador";
import { dataBR, type BigBag } from "@/lib/producao";
import { Escolha } from "./ui";

const STORAGE_PRINTER = "separacao.printerId";
const STORAGE_COPIAS = "producao.etiquetaBag.copias";

interface Impressora { printer_id: number; nome: string; computador: string; estado: string }

function useImpressoras() {
  return useQuery({
    queryKey: ["producao", "impressoras"],
    refetchInterval: 60_000,
    queryFn: listarImpressoras,
  });
}

const kgTexto = (n: number) => `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} kg`;

/** "Farinha de mandioca BRANCA (JAJU) — média" → { material: "MANDIOCA BRANCA", origem: "JAJU", grao: "MÉDIA" }. */
function partes(nome: string | null) {
  if (!nome) return null;
  const [antes, depois] = nome.split(/\s+[—–]\s+|\s+-\s+(?=[^-]+$)/);
  const origem = antes.match(/\(([^)]+)\)/)?.[1] ?? "";
  const material = antes.replace(/\([^)]*\)/g, "").replace(/^farinha de\s+/i, "").replace(/\s+/g, " ").trim().toUpperCase();
  return { material, origem, grao: (depois ?? "").trim().toUpperCase() };
}

/** Etiqueta do big bag, 2ª versão (23/dez/2026): o tipo se lê de longe (material + grão em faixa preta), os
 *  produtos que ele vira, o código com Code128 e QR (para bipar ao iniciar a produção), peso/NF/recebimento e os
 *  campos de abertura e fechamento para preencher à mão. Big bag sem farinha definida sai com o tipo em branco. */
export function gerarZplBigBag(b: BigBag, skus: string[] = []): string {
  const codigo = zplSan(b.codigo).toUpperCase();
  const tipo = partes(b.insumo);
  const out: string[] = ["^XA", "^CI28", "^PW812", "^LL1218", "^LH0,0"];
  // faixa do topo
  out.push("^FO30,30^GB752,70,70^FS", "^FO30,47^A0N,40,40^FB752,1,0,C,0^FR^FDBIG BAG - MATÉRIA-PRIMA^FS");
  if (tipo) {
    const m = zplSan(tipo.material);
    const fm = m.length > 18 ? 58 : m.length > 14 ? 70 : 84;
    out.push(`^FO30,${172 - Math.round(fm / 2)}^A0N,${fm},${Math.round(fm * 0.85)}^FB752,1,0,C,0^FD${m}^FS`);
    // grão em faixa preta: é o que se lê de longe
    const g = zplSan(tipo.grao || "-");
    const fg = g.length > 8 ? 120 : g.length > 6 ? 150 : 180;
    out.push("^FO30,230^GB752,230,230^FS", `^FO30,${345 - Math.round(fg / 2)}^A0N,${fg},${Math.round(fg * 0.82)}^FB752,1,0,C,0^FR^FD${g}^FS`);
  } else {
    out.push(
      "^FO30,125^A0N,52,46^FB752,1,0,C,0^FDFARINHA A CLASSIFICAR^FS",
      "^FO30,230^GB752,230,4^FS",
      "^FO60,262^A0N,34,32^FDMATERIAL:^FS", "^FO250,292^GB500,3,3^FS",
      "^FO60,360^A0N,34,32^FDGRÃO:^FS", "^FO190,390^GB560,3,3^FS",
    );
  }
  const vira = skus.length ? skus.join("  ·  ") : b.sku ? zplSan(b.sku) : "";
  out.push(`^FO30,478^A0N,36,34^FB752,1,0,C,0^FD${vira ? `VIRA: ${zplSan(vira)}` : "VIRA: ________________"}^FS`);
  // código: texto grande, Code128 e QR (o QR é o mesmo código, para bipar pelo celular)
  out.push("^FO30,540^GB752,250,3^FS");
  const fc = Math.max(40, Math.min(76, Math.floor(520 / (codigo.length * 0.6))));
  out.push(`^FO50,${600 - Math.round(fc / 2)}^A0N,${fc},${Math.round(fc * 0.85)}^FB520,1,0,L,0^FD${codigo}^FS`);
  const modulo = (11 * (codigo.length + 2) + 13) * 3 <= 520 ? 3 : 2;
  out.push(`^FO50,650^BY${modulo},2,110^BCN,110,N,N,N^FD${codigo}^FS`);
  out.push(`^FO596,556^BQN,2,7^FDQA,${codigo}^FS`);
  // peso | NF | recebido
  const caixa = (x: number, rot: string, val: string) => [
    `^FO${x},810^GB240,140,3^FS`,
    `^FO${x},826^A0N,26,26^FB240,1,0,C,0^FD${rot}^FS`,
    `^FO${x},870^A0N,54,44^FB240,1,0,C,0^FD${zplSan(val)}^FS`,
  ];
  out.push(...caixa(30, "PESO", kgTexto(b.qtd_inicial_kg)), ...caixa(286, "NOTA FISCAL", b.nf_numero ?? "-"), ...caixa(542, "RECEBIDO", ((d) => d.slice(0, 6) + d.slice(8))(dataBR(b.recebido_em))));
  out.push(`^FO40,966^A0N,32,30^FB732,1,0,L,0^FDFornecedor: ${zplSan(b.fornecedor_nome ?? tipo?.origem ?? "-").slice(0, 34)}^FS`);
  // à mão: abertura e fechamento
  out.push(
    "^FO30,1010^GB752,150,3^FS",
    "^FO50,1032^A0N,32,30^FDABERTO EM:^FS", "^FO240,1060^GB170,2,2^FS",
    "^FO430,1032^A0N,32,30^FDLOTE:^FS", "^FO530,1060^GB230,2,2^FS",
    "^FO50,1102^A0N,32,30^FDFINALIZADO:^FS", "^FO250,1130^GB160,2,2^FS",
    "^FO430,1102^A0N,32,30^FDSOBRA:^FS", "^FO545,1130^GB150,2,2^FS", "^FO705,1102^A0N,32,30^FDkg^FS",
    "^FO0,1176^A0N,26,26^FB812,1,0,C,0^FDCONTROLE INTERNO - NÃO RETIRAR^FS",
    "^XZ",
  );
  return out.join("");
}

/** Seletor de impressora + cópias e o envio das etiquetas. */
export function useImpressaoBigBag(skusDe?: (insumoId: number | null) => string[]) {
  const { data: impressoras, isLoading } = useImpressoras();
  const [printerId, setPrinterId] = useState<number>(() => {
    try { const v = Number(localStorage.getItem(STORAGE_PRINTER)); return Number.isFinite(v) && v > 0 ? v : 0; } catch { return 0; }
  });
  const [copias, setCopias] = useState<number>(() => {
    try { const v = Number(localStorage.getItem(STORAGE_COPIAS)); return v === 2 ? 2 : 1; } catch { return 1; }
  });
  useEffect(() => { try { if (printerId > 0) localStorage.setItem(STORAGE_PRINTER, String(printerId)); } catch { /* noop */ } }, [printerId]);
  useEffect(() => { try { localStorage.setItem(STORAGE_COPIAS, String(copias)); } catch { /* noop */ } }, [copias]);
  const [imprimindo, setImprimindo] = useState(false);

  async function imprimir(bags: BigBag[]) {
    if (!bags.length) return;
    if (!printerId) return toast.warning("Escolha a impressora primeiro.");
    const semTipo = bags.filter((b) => !b.insumo_id).length;
    if (semTipo && !window.confirm(`${semTipo} big bag(s) ainda sem a farinha definida: a etiqueta sai com "farinha a classificar" e o material e o grão em branco para escrever à mão. Imprimir assim mesmo?`)) return;
    setImprimindo(true);
    try {
      const zpl = bags.flatMap((b) => Array.from({ length: copias }, () => gerarZplBigBag(b, skusDe?.(b.insumo_id) ?? []))).join("");
      const titulo = bags.length === 1 ? `Big bag ${bags[0].codigo}` : `Big bags (${bags.length})`;
      const { data: res, error } = await supabaseExternal.functions.invoke("fulfillment-inbound", {
        body: { modulo: "imprimir", zpl, printer_id: printerId, title: titulo },
      });
      if (error) throw new Error(error.message);
      if (!(res as { ok?: boolean })?.ok) throw new Error(JSON.stringify((res as { resposta?: unknown })?.resposta ?? res));
      toast.success(`${bags.length * copias} etiqueta(s) enviada(s) à impressora.`);
    } catch (e) {
      toast.error("Falha ao imprimir a etiqueta", { description: e instanceof Error ? e.message : String(e) });
    } finally { setImprimindo(false); }
  }

  const seletor = (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
      <Escolha value={printerId || ""} onChange={(e) => setPrinterId(Number(e.target.value))} style={{ height: 32, minWidth: 200 }}>
        <option value="">{isLoading ? "Carregando impressoras…" : "Escolha a impressora"}</option>
        {(impressoras ?? []).map((p) => (
          <option key={p.printer_id} value={p.printer_id}>{p.nome}{p.estado !== "online" ? " (offline)" : ""}</option>
        ))}
      </Escolha>
      <Escolha value={copias} onChange={(e) => setCopias(Number(e.target.value))} style={{ height: 32, width: 110 }}>
        <option value={1}>1 por bag</option>
        <option value={2}>2 por bag</option>
      </Escolha>
    </span>
  );
  return { seletor, imprimir, imprimindo, pronto: printerId > 0 };
}
