// ============================================================================
// Folha de conferência da carga (07/dez/2026, pedido do dono: "gerar uma folha de PDF para
// conferência, para o conferente ter uma folha em papel para fazer anotações").
// A4 retrato, pensada para imprimir em preto e branco e escrever à mão: cabeçalho da ordem,
// quadro da chegada (data, horas, transportadora, placa, pallets, conferentes), checklist do
// recebimento (o do manual, RESP-02), tabela dos itens com o esperado na unidade em que a carga
// chega (fardo/caixa + unidades) e colunas em branco para a contagem, ocorrências e assinaturas.
// Só HTML (sem imports): a tela abre numa aba e manda imprimir; o mesmo arquivo roda no Node
// para conferir o resultado.
// ============================================================================

export interface FolhaItem {
  sku: string | null;
  produto: string;
  gtin: string | null;
  foto: string | null;
  /** quantidade pedida na ordem (unidades) */
  pedido: number;
  /** quantidade na nota (unidades), quando a nota já foi aplicada */
  nota: number | null;
  /** fardo/caixa em que a carga chega (null = unidade solta) */
  emb: { tipo: "fardo" | "caixa"; un: number } | null;
  /** veio só na nota, não estava na ordem */
  soNaNota: boolean;
}

export interface FolhaConferencia {
  ordem: string;
  fornecedor: string;
  pedidoEm: string | null;
  previsao: string | null;
  nota: string | null;
  impressoEm: string;
  itens: FolhaItem[];
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const n0 = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 3 });

/** Esperado na unidade da carga: "12 caixas de 6 (72 un)" ou "72 un". */
function esperado(i: FolhaItem): { linha1: string; linha2: string | null } {
  const alvo = i.nota ?? i.pedido;
  const difere = i.nota != null && i.nota !== i.pedido;
  const extra = i.soNaNota ? "veio só na nota" : difere ? `pedido ${n0(i.pedido)} un` : null;
  if (i.emb && i.emb.un > 1) {
    const cx = Math.floor(alvo / i.emb.un);
    const resto = alvo - cx * i.emb.un;
    const nome = i.emb.tipo === "fardo" ? (cx === 1 ? "fardo" : "fardos") : cx === 1 ? "caixa" : "caixas";
    return { linha1: `${n0(cx)} ${nome} de ${i.emb.un}${resto ? ` + ${n0(resto)} un` : ""}`, linha2: [`${n0(alvo)} un`, extra].filter(Boolean).join(" · ") };
  }
  return { linha1: `${n0(alvo)} un`, linha2: extra };
}

export function folhaConferenciaHtml(d: FolhaConferencia): string {
  const totalUn = d.itens.reduce((s, i) => s + (i.nota ?? i.pedido), 0);
  const totalVol = d.itens.reduce((s, i) => s + (i.emb && i.emb.un > 1 ? Math.floor((i.nota ?? i.pedido) / i.emb.un) : 0), 0);
  const pelaNota = d.itens.some((i) => i.nota != null);
  const linhas = d.itens.map((i, k) => {
    const e = esperado(i);
    const unCarga = i.emb && i.emb.un > 1 ? `${i.emb.tipo === "fardo" ? "Fd" : "Cx"} ${i.emb.un}` : "un";
    return `<tr>
      <td class="c">${k + 1}</td>
      <td class="foto">${i.foto ? `<img src="${esc(i.foto)}" alt="">` : ""}</td>
      <td><b>${esc(i.sku ?? "sem SKU")}</b>${i.gtin ? `<div class="ean">${esc(i.gtin)}</div>` : ""}</td>
      <td class="prod">${esc(i.produto)}${i.soNaNota ? ` <span class="aviso">só na nota</span>` : ""}</td>
      <td class="c">${esc(unCarga)}</td>
      <td class="esp"><b>${esc(e.linha1)}</b>${e.linha2 ? `<div>${esc(e.linha2)}</div>` : ""}</td>
      <td class="br"></td><td class="br"></td><td class="br"></td><td class="br"></td>
      <td class="c"><span class="cx"></span></td>
    </tr>`;
  }).join("");

  const check = [
    "Carga recebida em pallets (sem pallet do fornecedor: usar pallet próprio)",
    "Quantidade de volumes bate com a nota / CT-e",
    "Embalagens sem avaria, umidade ou violação",
    "Problema: ressalva na FRENTE da NF/CT-e (nunca no verso) e fotos",
    "Stretch no pallet depois de conferido, antes de guardar",
    "Contagem lançada no sistema (Chegou → contar ou bipar → Concluir conferência)",
  ];
  const campo = (rot: string, larg = "") => `<div class="campo"${larg ? ` style="flex:${larg}"` : ""}><span>${esc(rot)}</span><i></i></div>`;

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>Conferência ${esc(d.ordem)} · ${esc(d.fornecedor)}</title>
<style>
@page{size:A4 portrait;margin:10mm 9mm 11mm}
*{box-sizing:border-box}
body{margin:0;font:10.5px/1.35 Arial,Helvetica,sans-serif;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.top{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;border-bottom:2.5px solid #111;padding-bottom:6px}
h1{font-size:21px;margin:0;letter-spacing:.02em}
.sub{font-size:12px;margin-top:3px}
.meta{text-align:right;font-size:10px;color:#333;white-space:nowrap}
.meta b{font-size:16px;color:#111;display:block}
.bloco{border:1px solid #111;border-radius:4px;margin-top:8px;padding:6px 8px}
.bloco h2{font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin:0 0 5px}
.linha{display:flex;gap:10px;margin-top:6px}
.campo{flex:1;display:flex;align-items:flex-end;gap:5px;white-space:nowrap}
.campo span{font-size:9.5px;color:#333}
.campo i{flex:1;border-bottom:1px solid #555;height:14px}
.duas{display:grid;grid-template-columns:1.05fr 1fr;gap:8px}
.chk{list-style:none;margin:0;padding:0;columns:1}
.chk li{display:flex;gap:6px;align-items:flex-start;margin:3px 0;font-size:10px}
.cx{display:inline-block;width:11px;height:11px;border:1.3px solid #111;border-radius:2px;flex:none;margin-top:1px}
table{width:100%;border-collapse:collapse;margin-top:8px;page-break-inside:auto}
thead{display:table-header-group}
tr{page-break-inside:avoid}
th{background:#111;color:#fff;font-size:9px;font-weight:700;text-align:left;padding:5px 4px;text-transform:uppercase;letter-spacing:.03em}
td{border-bottom:1px solid #999;padding:4px;vertical-align:middle}
td.c,th.c{text-align:center}
td.foto{width:34px;padding:2px}
td.foto img{width:30px;height:30px;object-fit:contain;display:block}
td.prod{font-size:10px}
.ean{font-size:9px;color:#444;letter-spacing:.02em}
td.esp{font-size:10px;white-space:nowrap}
td.esp div{font-size:9px;color:#444}
td.br{border-left:1px solid #bbb;width:54px;height:36px}
.aviso{font-size:8.5px;border:1px solid #111;border-radius:3px;padding:0 3px;white-space:nowrap}
.tot td{border-bottom:2px solid #111;font-weight:700;background:#f2f2f2}
.ocorr i{display:block;border-bottom:1px solid #777;height:19px}
.ass{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:22px}
.ass div{border-top:1px solid #111;padding-top:3px;font-size:9.5px;text-align:center}
.rodape{margin-top:8px;font-size:9px;color:#444;display:flex;justify-content:space-between;gap:10px}
</style></head><body>
<div class="top">
  <div>
    <h1>FOLHA DE CONFERÊNCIA</h1>
    <div class="sub"><b>${esc(d.fornecedor)}</b>${d.nota ? ` · Nota ${esc(d.nota)}` : " · Nota ________________"}</div>
  </div>
  <div class="meta"><b>${esc(d.ordem)}</b>${d.pedidoEm ? `Pedido ${esc(d.pedidoEm)}` : ""}${d.previsao ? ` · previsto ${esc(d.previsao)}` : ""}<br>Impresso em ${esc(d.impressoEm)}</div>
</div>

<div class="duas">
  <div class="bloco">
    <h2>Chegada</h2>
    <div class="linha">${campo("Data")}${campo("Chegou às")}${campo("Saiu às")}</div>
    <div class="linha">${campo("Transportadora", "2")}${campo("Placa")}</div>
    <div class="linha">${campo("Volumes na nota")}${campo("Pallets recebidos")}</div>
    <div class="linha">${campo("Conferente(s)")}</div>
  </div>
  <div class="bloco">
    <h2>Antes de guardar</h2>
    <ul class="chk">${check.map((c) => `<li><span class="cx"></span><span>${esc(c)}</span></li>`).join("")}</ul>
  </div>
</div>

<table>
  <thead><tr>
    <th class="c">#</th><th></th><th>SKU / EAN</th><th>Produto</th><th class="c">Chega em</th>
    <th>Esperado${pelaNota ? " (nota)" : ""}</th>
    <th class="c">Fd/Cx contados</th><th class="c">Un. soltas</th><th class="c">Total un.</th><th class="c">Avaria</th><th class="c">OK</th>
  </tr></thead>
  <tbody>${linhas}
    <tr class="tot"><td></td><td></td><td colspan="3">Total · ${d.itens.length} ${d.itens.length === 1 ? "produto" : "produtos"}</td>
      <td>${totalVol ? `${n0(totalVol)} fd/cx · ` : ""}${n0(totalUn)} un</td><td></td><td></td><td></td><td></td><td></td></tr>
  </tbody>
</table>

<div class="bloco ocorr">
  <h2>Ocorrências e divergências (o que faltou, sobrou, avaria, item trocado)</h2>
  <i></i><i></i><i></i><i></i><i></i>
</div>

<div class="ass"><div>Conferente</div><div>Motorista / transportadora</div><div>Data e hora do fim</div></div>
<div class="rodape"><span>Anote à mão durante a conferência e depois lance a contagem no sistema (Compras › ordem: contar ou bipar).</span><span>${esc(d.ordem)}</span></div>
</body></html>`;
}
