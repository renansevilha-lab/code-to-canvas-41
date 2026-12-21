// "Montar pedido" a partir da falta do Abastecimento (21/dez/2026): escolhe produtos e
// quantidades e cria o RASCUNHO do pedido, só no app. Nada vai ao fornecedor nem ao Tiny.
import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { supabaseExternal } from "@/integrations/supabase/external-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AbFornecedor } from "@/components/abastecimento/abastecimentoPdf";
import { Foto, useFotos } from "@/components/relatorios/comum";
import { formatBRL, formatNumber } from "@/lib/format";

interface Linha { marcado: boolean; qtd: string }

export function MontarPedido({ forn, autor, veValor, onFechar, onCriado }: {
  forn: AbFornecedor | null;
  autor: string | null;
  veValor: boolean;
  onFechar: () => void;
  onCriado: (ordemTinyId: number) => void;
}) {
  const [linhas, setLinhas] = useState<Record<string, Linha>>({});
  const [criando, setCriando] = useState(false);
  const itens = useMemo(() => forn?.itens ?? [], [forn]);
  const fotos = useFotos(forn ? itens.map((i) => i.sku) : []);

  useEffect(() => {
    if (!forn) return;
    setLinhas(Object.fromEntries(forn.itens.map((i) => [i.sku, { marcado: i.sugestao > 0, qtd: String(i.sugestao > 0 ? i.sugestao : i.falta) }])));
  }, [forn]);

  const qtdDe = (sku: string) => {
    const l = linhas[sku];
    if (!l?.marcado) return 0;
    const n = Number(l.qtd.replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  };
  const escolhidos = itens.filter((i) => qtdDe(i.sku) > 0);
  const total = escolhidos.reduce((s, i) => s + qtdDe(i.sku) * i.custo, 0);
  const semCusto = escolhidos.filter((i) => !(i.custo > 0)).length;

  async function criar() {
    if (!forn || escolhidos.length === 0) return;
    setCriando(true);
    try {
      const reg = await supabaseExternal.from("compras_sugestoes" as never).insert({
        criado_por: autor, origem: "abastecimento", fornecedor: forn.fornecedor, status: "rascunho", total: Math.round(total * 100) / 100,
        parametros: { fornecedor: forn.fornecedor, cobertura_dias: itens[0]?.queremos_dias ?? 30, periodo_dias: 30, metodo: "abastecimento" },
        itens: itens.map((i) => ({
          sku: i.sku, produto: i.nome, sugestao: i.sugestao, falta: i.falta, venda_dia: i.venda_dia, disponivel: i.galpao + i.fulls + i.a_caminho,
          cobertura_atual_dias: i.cobertura_dias, preco: i.custo, valor: i.valor, curva: i.curva,
        })),
      } as never).select("id").single();
      if (reg.error) throw new Error(reg.error.message);
      const id = (reg.data as unknown as { id: number }).id;
      const ap = await supabaseExternal.rpc("compra_sugestao_aprovar" as never, {
        p_id: id, p_itens: escolhidos.map((i) => ({ sku: i.sku, quantidade: qtdDe(i.sku), preco: i.custo > 0 ? i.custo : null })),
        p_por: autor ?? "app", p_data_prevista: null, p_obs: "Montado na fila de Compras pela falta do Abastecimento",
      } as never);
      if (ap.error) {
        await supabaseExternal.rpc("compra_sugestao_descartar" as never, { p_id: id, p_por: autor ?? "app" } as never);
        throw new Error(ap.error.message);
      }
      const r = ap.data as unknown as { ordem_tiny_id: number; numero: string };
      toast.success(`Rascunho ${r.numero} criado`, { description: "Revise quantidades e preços e marque Pedido feito quando enviar ao fornecedor." });
      onCriado(r.ordem_tiny_id);
    } catch (e) {
      toast.error("Não consegui criar o rascunho", { description: (e as Error).message });
    } finally {
      setCriando(false);
    }
  }

  return (
    <Dialog open={forn != null} onOpenChange={(v) => { if (!v && !criando) onFechar(); }}>
      <DialogContent className="max-w-4xl max-h-[88vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Montar pedido · {forn?.fornecedor}</DialogTitle>
          <DialogDescription>
            Quantidades sugeridas pelo Abastecimento para chegar ao estoque que queremos, já contando o prazo de entrega de {forn?.prazo ?? 15} dias.
            O pedido nasce como rascunho só no app: nada é enviado ao fornecedor nem ao Tiny.
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-auto -mx-2 px-2 flex-1 min-h-0">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-background">
              <tr className="text-[11px] uppercase tracking-wide text-muted-foreground text-right">
                <th className="py-2 w-8" />
                <th className="py-2 text-left">Produto</th>
                <th className="py-2 px-2">Vende/dia</th>
                <th className="py-2 px-2">Temos</th>
                <th className="py-2 px-2">Falta</th>
                <th className="py-2 px-2">Pedir</th>
                {veValor && <th className="py-2 px-2">Valor</th>}
              </tr>
            </thead>
            <tbody>
              {itens.map((i) => {
                const l = linhas[i.sku] ?? { marcado: false, qtd: "" };
                const q = qtdDe(i.sku);
                return (
                  <tr key={i.sku} className="border-t text-right tabular-nums">
                    <td className="py-2">
                      <input type="checkbox" checked={l.marcado} aria-label={`Incluir ${i.nome}`}
                        onChange={(e) => setLinhas((s) => ({ ...s, [i.sku]: { ...l, marcado: e.target.checked } }))} />
                    </td>
                    <td className="py-2 text-left">
                      <div className="flex items-center gap-2.5 min-w-[240px]">
                        <Foto src={fotos.get(i.sku)} size={38} />
                        <div className="min-w-0">
                          <div className="font-medium leading-snug">{i.nome}</div>
                          <div className="text-[11.5px] text-muted-foreground">
                            {i.sku} · curva {i.curva}{i.estrela ? " · estrela" : ""}{i.em_rascunho > 0 ? ` · ${formatNumber(i.em_rascunho)} em outro rascunho` : ""}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2">{formatNumber(i.venda_dia, i.venda_dia < 10 ? 1 : 0)}</td>
                    <td className="px-2" title="Galpão + Fulls + a caminho">
                      {formatNumber(i.galpao + i.fulls + i.a_caminho)}
                      {!i.confiavel && <div className="text-[11px] text-amber-600">saldo a conferir</div>}
                    </td>
                    <td className="px-2">{formatNumber(i.falta)}</td>
                    <td className="px-2">
                      <input value={l.qtd} inputMode="numeric" disabled={!l.marcado} aria-label={`Quantidade de ${i.nome}`}
                        onChange={(e) => setLinhas((s) => ({ ...s, [i.sku]: { ...l, qtd: e.target.value } }))}
                        className="w-24 rounded-md border bg-background px-2 py-1 text-right disabled:opacity-40" />
                      {i.multiplo > 1 && <div className="text-[11px] text-muted-foreground">de {i.multiplo} em {i.multiplo}</div>}
                    </td>
                    {veValor && <td className="px-2">{q > 0 ? (i.custo > 0 ? formatBRL(q * i.custo) : <span className="text-amber-600">sem custo</span>) : "·"}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <DialogFooter className="items-center gap-3 sm:justify-between">
          <span className="text-sm text-muted-foreground">
            {escolhidos.length} {escolhidos.length === 1 ? "produto" : "produtos"}
            {veValor ? ` · ${formatBRL(total)}` : ""}
            {semCusto > 0 ? ` · ${semCusto} sem custo no cadastro (preço a preencher no rascunho)` : ""}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onFechar} disabled={criando}>Cancelar</Button>
            <Button onClick={() => void criar()} disabled={criando || escolhidos.length === 0}>
              {criando && <Loader2 className="h-4 w-4 animate-spin mr-2" />} Criar rascunho do pedido
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
