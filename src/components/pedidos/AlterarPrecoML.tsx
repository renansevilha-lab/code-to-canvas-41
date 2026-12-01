// Pedidos Integrados › "Preço e promoção" › Mercado Livre › "Alterar preço" (01/dez/2026, pedido do dono).
// Muda o PREÇO CHEIO de um anúncio da conta Ottz pela edge fn `ml-preco`: a prévia lê o anúncio ao vivo e devolve
// a margem de hoje × a do preço novo (comissão e frete que o Mercado Livre cobra em CADA preço); o envio só sai
// depois da confirmação, uma vez, e a função relê o anúncio para dizer se mudou. Nada é calculado aqui.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Loader2, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EXTERNAL_PUBLISHABLE_KEY, EXTERNAL_URL, supabaseExternal } from "@/integrations/supabase/external-client";
import { formatBRL } from "@/lib/format";

interface Conta { preco: number; comissao: number | null; frete: number | null; imposto: number; cmv: number | null; mc: number | null; mc_pct: number | null }
interface Previa {
  preco_atual: number | null; hoje: Conta | null; novo: Conta | null;
  pendencias: string[]; avisos: string[]; exige_ciencia: string | null;
}

async function chamar(modulo: "previa" | "aplicar", corpo: Record<string, unknown>): Promise<any> {
  const { data } = await supabaseExternal.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sessão expirada: entre de novo no app.");
  const r = await fetch(`${EXTERNAL_URL}/functions/v1/ml-preco?modulo=${modulo}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, apikey: EXTERNAL_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) {
    const pend = Array.isArray(j.pendencias) && j.pendencias.length ? `: ${j.pendencias.join("; ")}` : "";
    throw new Error((j.erro ?? `HTTP ${r.status}`) + pend);
  }
  return j;
}

/** "1.234,56", "46,67" ou "46.67" → número com até 2 casas; null = inválido. */
function lerPreco(t: string): number | null {
  let s = t.replace(/[R$\s]/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? v : null;
}
const frase = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const pct = (x: number | null) => (x == null ? "" : ` (${(x * 100).toFixed(1).replace(".", ",")}%)`);
const corMc = (c: Conta | null) => (c?.mc == null ? "text-muted-foreground" : c.mc < 0 ? "text-red-600" : (c.mc_pct ?? 0) < 0.1 ? "text-amber-600" : "text-emerald-600");

export function AlterarPrecoML({ mlb, titulo, sku, onFechar, onAlterado }: {
  mlb: string; titulo: string; sku: string; onFechar: () => void; onAlterado: () => void;
}) {
  const [txt, setTxt] = useState("");
  const [previa, setPrevia] = useState<{ preco: number | null; d: Previa } | null>(null);
  const [lendo, setLendo] = useState(true);
  const [erroPrevia, setErroPrevia] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [ciente, setCiente] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const enviado = useRef(false);
  const [fim, setFim] = useState<{ ok: boolean; texto: string; avisos: string[] } | null>(null);

  const preco = lerPreco(txt);
  const invalido = txt.trim() !== "" && preco == null;

  // a prévia vale só para o preço que está no campo: mudou o preço, calcula de novo
  useEffect(() => {
    let cancelado = false;
    setConfirmando(false); setCiente(false); setErroPrevia(null);
    if (invalido) { setLendo(false); return; }
    setLendo(true);
    const t = setTimeout(() => {
      chamar("previa", { mlb, preco })
        .then((d) => { if (!cancelado) setPrevia({ preco, d: d as Previa }); })
        .catch((e) => { if (!cancelado) setErroPrevia((e as Error).message); })
        .finally(() => { if (!cancelado) setLendo(false); });
    }, preco == null ? 0 : 700);
    return () => { cancelado = true; clearTimeout(t); };
  }, [mlb, preco, invalido, tentativa]);

  const d = previa?.d ?? null;
  const emDia = !lendo && !erroPrevia && previa != null && previa.preco === preco;
  const novo = emDia && preco != null ? d?.novo ?? null : null;
  const podeEnviar = emDia && preco != null && !!novo && d!.preco_atual != null && d!.pendencias.length === 0 && (!d!.exige_ciencia || ciente) && !enviando;

  const enviar = async () => {
    if (!podeEnviar || enviado.current) return;
    enviado.current = true;
    setEnviando(true);
    try {
      const r = await chamar("aplicar", { mlb, preco, preco_visto: d!.preco_atual, confirmar: true, ciente });
      setFim({ ok: true, texto: `Preço alterado de ${formatBRL(r.de)} para ${formatBRL(r.para)}. Conferi no Mercado Livre depois do envio.`, avisos: r.avisos ?? [] });
      onAlterado();
    } catch (e) {
      const m = (e as Error).message;
      // sem resposta da função não dá para saber se o preço mudou
      setFim({ ok: false, texto: /failed to fetch|network|load failed/i.test(m) ? "A resposta não chegou, então não sei se o preço mudou. Confira o anúncio no Mercado Livre antes de tentar de novo." : `${frase(m)}.`, avisos: [] });
    } finally { setEnviando(false); }
  };

  const linhas: [string, (c: Conta) => number | null][] = [
    ["Comissão", (c) => c.comissao], ["Frete pago por nós", (c) => c.frete], ["Imposto", (c) => c.imposto], ["Custo do produto", (c) => c.cmv],
  ];

  return (
    <div className="space-y-3">
      <button type="button" onClick={onFechar} disabled={enviando} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
        <ArrowLeft className="h-3.5 w-3.5" />Voltar
      </button>
      <div>
        <div className="text-sm font-medium">{titulo}</div>
        <div className="text-[11px] text-muted-foreground font-mono">{mlb} SKU {sku}</div>
      </div>

      {fim ? (
        <div className="space-y-3" role="status">
          <div className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${fim.ok ? "border-emerald-600/40 text-emerald-700 dark:text-emerald-400" : "border-red-600/40 text-red-600"}`}>
            {fim.ok ? <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" /> : <TriangleAlert className="h-4 w-4 mt-0.5 shrink-0" />}
            <span>{fim.texto}</span>
          </div>
          {fim.avisos.map((a) => <p key={a} className="text-xs text-amber-700 dark:text-amber-500">{frase(a)}.</p>)}
          <Button size="sm" variant="outline" onClick={onFechar}>Voltar aos anúncios</Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <div className="text-[11px] text-muted-foreground">Preço hoje</div>
              <div className="text-lg font-semibold tabular-nums h-9 flex items-center">{d?.preco_atual != null ? formatBRL(d.preco_atual) : "—"}</div>
            </div>
            <div>
              <label htmlFor="preco-novo-ml" className="text-[11px] text-muted-foreground">Preço novo (R$)</label>
              <Input id="preco-novo-ml" autoFocus inputMode="decimal" className="h-9 w-32 tabular-nums" placeholder="0,00" value={txt}
                disabled={enviando} aria-invalid={invalido} onChange={(e) => setTxt(e.target.value)} />
            </div>
            {lendo && <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground pb-2"><Loader2 className="h-3.5 w-3.5 animate-spin" />Conferindo no Mercado Livre…</span>}
          </div>
          {invalido && <p className="text-xs text-red-600">Digite um preço com até 2 casas, por exemplo 49,90.</p>}
          {erroPrevia && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-red-600">
              <span>{frase(erroPrevia)}.</span>
              <Button size="sm" variant="outline" className="h-7" onClick={() => setTentativa((x) => x + 1)}>Tentar de novo</Button>
            </div>
          )}

          {d?.hoje && (
            <div className="rounded-lg border overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead><tr className="text-[11px] text-muted-foreground border-b">
                  <th className="text-left font-normal px-3 py-1.5">Por unidade vendida</th>
                  <th className="text-right font-normal px-3 py-1.5">Hoje</th>
                  <th className="text-right font-normal px-3 py-1.5">Preço novo</th>
                </tr></thead>
                <tbody>
                  <tr className="border-b"><td className="px-3 py-1.5">Preço</td><td className="px-3 py-1.5 text-right">{formatBRL(d.hoje.preco)}</td><td className="px-3 py-1.5 text-right">{novo ? formatBRL(novo.preco) : "—"}</td></tr>
                  {linhas.map(([rot, f]) => {
                    const h = f(d.hoje!), nv = novo ? f(novo) : null;
                    return (
                      <tr key={rot} className="border-b text-muted-foreground">
                        <td className="px-3 py-1.5">{rot}</td>
                        <td className="px-3 py-1.5 text-right">{h != null ? `− ${formatBRL(h)}` : "—"}</td>
                        <td className="px-3 py-1.5 text-right">{nv != null ? `− ${formatBRL(nv)}` : "—"}</td>
                      </tr>
                    );
                  })}
                  <tr className="font-semibold">
                    <td className="px-3 py-2">Margem de contribuição</td>
                    <td className={`px-3 py-2 text-right ${corMc(d.hoje)}`}>{d.hoje.mc != null ? `${formatBRL(d.hoje.mc)}${pct(d.hoje.mc_pct)}` : "—"}</td>
                    <td className={`px-3 py-2 text-right ${corMc(novo)}`}>{novo?.mc != null ? `${formatBRL(novo.mc)}${pct(novo.mc_pct)}` : "—"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {emDia && d!.pendencias.length > 0 && (
            <div className="rounded-lg border border-red-600/40 p-3 text-xs text-red-600 space-y-1">
              <div className="font-medium">Não dá para alterar agora</div>
              {d!.pendencias.map((x) => <div key={x}>• {frase(x)}.</div>)}
            </div>
          )}
          {emDia && d!.avisos.map((x) => <p key={x} className="text-xs text-amber-700 dark:text-amber-500">{frase(x)}.</p>)}
          {emDia && d!.exige_ciencia && d!.pendencias.length === 0 && (
            <label className="flex items-start gap-2 text-xs cursor-pointer">
              <input type="checkbox" className="mt-0.5" checked={ciente} disabled={enviando} onChange={(e) => { setCiente(e.target.checked); setConfirmando(false); }} />
              <span>Estou ciente: {d!.exige_ciencia}.</span>
            </label>
          )}

          {confirmando && podeEnviar || enviando ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3">
              <span className="text-sm flex-1 min-w-[220px]">Mudar o preço no Mercado Livre de <b>{formatBRL(d!.preco_atual!)}</b> para <b>{formatBRL(preco!)}</b>? A mudança vale na hora.</span>
              <Button size="sm" variant="outline" disabled={enviando} onClick={() => setConfirmando(false)}>Cancelar</Button>
              <Button size="sm" disabled={enviando} onClick={() => void enviar()}>{enviando ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Alterando…</> : "Confirmar"}</Button>
            </div>
          ) : (
            <Button size="sm" disabled={!podeEnviar} onClick={() => setConfirmando(true)}>Alterar preço</Button>
          )}
          <p className="text-[11px] text-muted-foreground">A comissão e o frete são os que o Mercado Livre informa para cada preço. O frete pode subir bastante a partir de R$ 79.</p>
        </>
      )}
    </div>
  );
}
