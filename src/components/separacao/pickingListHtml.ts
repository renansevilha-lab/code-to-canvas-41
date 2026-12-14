// ============================================================================
// Picking list em PDF — Separação › Multi SKU (14/dez/2026, pedido do dono: "impressão da
// Picking List via PDF, primeiro para a aba de MULTI SKU, impressa de acordo com os filtros do
// momento — se estou filtrando SPX, só o SPX").
// A4 retrato, preto e branco, para levar à prateleira e marcar à mão:
//   1. Buscar na prateleira: um SKU por linha (ordem do nome), com a quantidade a pegar.
//   2. Montar os pedidos (opcional): pedidos iguais (mesma combinação) juntos, com os números.
// Sem endereçamento (localização) na folha nem na tela — pedido do dono, 14/dez/2026.
// Só HTML (sem imports): a tela abre numa aba e manda imprimir (Salvar como PDF); o mesmo
// arquivo roda no Node para conferir o resultado.
// ============================================================================

export interface PickItem {
  sku: string;
  nome: string | null;
  qtd: number;
  foto: string | null;
}

export interface PickPedido {
  numero: string | null;      // número no marketplace
  tiny: string | null;        // número da venda no Tiny
  envio: string | null;       // ER, SPX, ML, ML Flex…
  loja: string | null;        // Ottz, Bumi, ML
  prazo: string | null;       // ship_by_date (ISO)
  diasPrazo: number | null;
  tag: string | null;
  chave: string;              // combinação sku×qtd
  itens: PickItem[];
}

export interface PickingListDados {
  impressoEm: string;          // "14/12/2026 10:32"
  impressoPor: string | null;
  filtros: string[];           // "Envio: SPX", "Empresa: Bumi"…
  montagem: boolean;           // imprime também "2. Montar os pedidos"
  /** "MULTI SKU" (padrão) ou "SKU ÚNICO" */
  titulo?: string;
  /** onde a pessoa continua no sistema, ex.: "Separação › Multi SKU" */
  onde?: string;
  observacao: string | null;   // ex.: "12 pedidos com TAG ficaram de fora"
  /** separado já marcado no sistema, por SKU (aba Picking list) */
  separado: Record<string, number>;
  pedidos: PickPedido[];       // já na ordem de prioridade
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const n0 = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 3 });
const ddmm = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "");
/** corta no fim de uma palavra */
function curto(t: string, max: number): string {
  if (t.length <= max) return t;
  const c = t.slice(0, max); const i = c.lastIndexOf(" ");
  return `${i > max * 0.6 ? c.slice(0, i) : c}…`;
}
function prazoTxt(dias: number | null, iso: string | null): string {
  if (dias === null) return "sem prazo";
  if (dias < 0) return `vencido ${ddmm(iso)}`;
  if (dias === 0) return `hoje ${ddmm(iso)}`;
  if (dias === 1) return `amanhã ${ddmm(iso)}`;
  return ddmm(iso);
}

export function pickingListHtml(d: PickingListDados): string {
  // 1. por SKU
  const porSku = new Map<string, { item: PickItem; qtd: number; pedidos: number }>();
  d.pedidos.forEach((p) => {
    const vistos = new Set<string>();
    for (const i of p.itens) {
      const e = porSku.get(i.sku) ?? { item: i, qtd: 0, pedidos: 0 };
      e.qtd += Number(i.qtd) || 0;
      if (!vistos.has(i.sku)) { e.pedidos += 1; vistos.add(i.sku); }
      if (!e.item.foto && i.foto) e.item = { ...e.item, foto: i.foto };
      porSku.set(i.sku, e);
    }
  });
  const skus = Array.from(porSku.values()).sort((a, b) =>
    (a.item.nome ?? a.item.sku).localeCompare(b.item.nome ?? b.item.sku, "pt-BR") || a.item.sku.localeCompare(b.item.sku));
  const temSeparado = skus.some((s) => (d.separado[s.item.sku] ?? 0) > 0);
  const totalUn = skus.reduce((s, x) => s + x.qtd, 0);

  const linhasSku = skus.map((s, k) => {
    const sep = Math.min(d.separado[s.item.sku] ?? 0, s.qtd);
    const pegar = s.qtd - sep;
    return `<tr>
      <td class="c">${k + 1}</td>
      <td class="foto">${s.item.foto ? `<img src="${esc(s.item.foto)}" alt="">` : ""}</td>
      <td><b>${esc(s.item.sku)}</b></td>
      <td class="prod">${esc(s.item.nome ?? "")}</td>
      <td class="c">${n0(s.pedidos)}</td>
      ${temSeparado ? `<td class="c">${sep ? n0(sep) : ""}</td>` : ""}
      <td class="qtd">${n0(pegar)}</td>
      <td class="br"></td>
      <td class="c"><span class="cx"></span></td>
    </tr>`;
  }).join("");

  // 2. por combinação (pedidos iguais juntos), na ordem em que chegaram (prioridade)
  const combos = new Map<string, PickPedido[]>();
  for (const p of d.pedidos) { const l = combos.get(p.chave) ?? []; l.push(p); combos.set(p.chave, l); }
  const blocos = Array.from(combos.values()).map((peds, k) => {
    // o mesmo SKU pode vir em duas linhas do pedido: na montagem aparece somado
    const itens: PickItem[] = [];
    for (const i of peds[0].itens) {
      const j = itens.find((x) => x.sku === i.sku);
      if (j) j.qtd += Number(i.qtd) || 0; else itens.push({ ...i, qtd: Number(i.qtd) || 0 });
    }
    const ped = peds.map((p) => `<li><span class="cx"></span><b>${esc(p.numero ?? p.tiny ?? "—")}</b>${p.tiny && p.numero ? ` <span class="mut">Tiny ${esc(p.tiny)}</span>` : ""}
      <span class="mut">· ${esc(p.envio ?? "?")}${p.loja ? ` · ${esc(p.loja)}` : ""} · ${esc(prazoTxt(p.diasPrazo, p.prazo))}${p.tag ? ` · TAG ${esc(p.tag)}` : ""}</span></li>`).join("");
    return `<div class="combo${peds.length > 16 ? " longo" : ""}">
      <div class="ch"><span class="num">${k + 1}</span><span class="it">${itens.map((i) => `<span class="pi">${i.foto ? `<img src="${esc(i.foto)}" alt="">` : `<i></i>`}<span class="q">${n0(i.qtd)}×</span><span><b>${esc(i.sku)}</b> <span class="mut">${esc(curto(i.nome ?? "", 80))}</span></span></span>`).join("")}</span>
        <span class="qp">${n0(peds.length)} ${peds.length === 1 ? "pedido" : "pedidos"}</span></div>
      <ul>${ped}</ul>
    </div>`;
  }).join("");

  const filtros = d.filtros.length ? d.filtros.map((f) => `<span class="fil">${esc(f)}</span>`).join(" ") : `<span class="fil">Sem filtro: todos os pedidos ${esc((d.titulo ?? "multi SKU").toLowerCase())}</span>`;

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>Picking list ${esc(d.titulo ?? "Multi SKU")} · ${esc(d.impressoEm)}</title>
<style>
@page{size:A4 portrait;margin:10mm 9mm 11mm}
*{box-sizing:border-box}
body{margin:0;font:10.5px/1.35 Arial,Helvetica,sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.top{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;border-bottom:2.5px solid #111;padding-bottom:6px}
h1{font-size:21px;margin:0;letter-spacing:.02em}
.sub{font-size:11px;margin-top:4px;display:flex;flex-wrap:wrap;gap:4px}
.fil{border:1px solid #111;border-radius:3px;padding:1px 5px;font-size:10px;font-weight:700}
.meta{text-align:right;font-size:10px;color:#333;white-space:nowrap}
.meta b{font-size:15px;color:#111;display:block}
.obs{margin-top:6px;font-size:10px;border-left:3px solid #111;padding:3px 7px;background:#f2f2f2}
h2{font-size:12px;text-transform:uppercase;letter-spacing:.05em;margin:12px 0 0}
h2 span{font-weight:400;text-transform:none;letter-spacing:0;color:#444}
.cx{display:inline-block;width:12px;height:12px;border:1.3px solid #111;border-radius:2px;flex:none;vertical-align:-2px}
table{width:100%;border-collapse:collapse;margin-top:5px;page-break-inside:auto}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th{background:#111;color:#fff;font-size:9px;font-weight:700;text-align:left;padding:5px 4px;text-transform:uppercase;letter-spacing:.03em}
td{border-bottom:1px solid #999;padding:4px;vertical-align:middle}
td.c,th.c{text-align:center}
td.foto{width:36px;padding:2px}
td.foto img{width:32px;height:32px;object-fit:contain;display:block}
td.prod{font-size:10px}
td.qtd{text-align:center;font-size:16px;font-weight:700;width:52px}
td.br{border-left:1px solid #bbb;width:56px}
.tot td{border-bottom:2px solid #111;font-weight:700;background:#f2f2f2}
.combo{border:1px solid #111;border-radius:4px;margin-top:7px;page-break-inside:avoid}
.combo.longo{page-break-inside:auto}
.ch{break-inside:avoid;break-after:avoid;display:flex;gap:8px;align-items:flex-start;padding:5px 7px;background:#f2f2f2;border-bottom:1px solid #111}
.ch .num{font-weight:700;font-size:12px;min-width:16px}
.ch .it{flex:1;font-size:10.5px;display:flex;flex-direction:column;gap:3px}
.pi{display:flex;align-items:center;gap:7px}
.pi img,.pi i{width:40px;height:40px;object-fit:contain;background:#fff;border:1px solid #bbb;border-radius:3px;flex:none;display:block}
.pi .q{font-size:15px;font-weight:700;min-width:26px;text-align:right}
.ch .qp{font-weight:700;white-space:nowrap;font-size:11px}
.combo ul{list-style:none;margin:0;padding:4px 7px;columns:2;column-gap:14px}
.combo li{break-inside:avoid;margin:2px 0;font-size:10px;display:flex;gap:5px;align-items:baseline;flex-wrap:wrap}
.mut{color:#444;font-weight:400}
.rodape{margin-top:10px;font-size:9px;color:#444;display:flex;justify-content:space-between;gap:10px}
</style></head><body>
<div class="top">
  <div>
    <h1>PICKING LIST · ${esc(d.titulo ?? "MULTI SKU")}</h1>
    <div class="sub">${filtros}</div>
  </div>
  <div class="meta"><b>${n0(d.pedidos.length)} pedidos · ${n0(skus.length)} SKUs · ${n0(totalUn)} un</b>Impresso em ${esc(d.impressoEm)}${d.impressoPor ? ` · ${esc(d.impressoPor)}` : ""}</div>
</div>
${d.observacao ? `<div class="obs">${esc(d.observacao)}</div>` : ""}

<h2>1. Buscar na prateleira</h2>
<table>
  <thead><tr>
    <th class="c">#</th><th></th><th>SKU</th><th>Produto</th><th class="c">Pedidos</th>
    ${temSeparado ? `<th class="c">Já separado</th>` : ""}<th class="c">Pegar</th><th class="c">Peguei</th><th class="c">OK</th>
  </tr></thead>
  <tbody>${linhasSku}
    <tr class="tot"><td></td><td colspan="4">Total · ${n0(skus.length)} ${skus.length === 1 ? "SKU" : "SKUs"}</td>${temSeparado ? "<td></td>" : ""}
      <td class="qtd">${n0(totalUn - skus.reduce((s, x) => s + Math.min(d.separado[x.item.sku] ?? 0, x.qtd), 0))}</td><td></td><td></td></tr>
  </tbody>
</table>

${d.montagem ? `<h2>2. Montar os pedidos <span>· pedidos iguais juntos, na ordem de prioridade (ER, SPX, ML; prazo mais curto primeiro)</span></h2>
${blocos}` : ""}

<div class="rodape"><span>Marque o que pegou${d.montagem ? " e o que montou" : ""}. Depois, no sistema: ${esc(d.onde ?? "Separação › Multi SKU")} (imprimir as etiquetas e embalar).</span><span>${esc(d.impressoEm)}</span></div>
</body></html>`;
}
