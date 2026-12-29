// Relatório em PDF da conciliação do Flex (última fatura da SOS × pedidos do ML).
// Uso: node scripts/conciliacao-flex-pdf.mjs <dados.json> <saida.pdf>
// dados.json = o mesmo da planilha (scripts/conciliacao-flex-xlsx.mjs), com 1 resumo (a fatura) e, se houver,
//   resumo.numero_sos, resumo.ajuste_sos (descontos da SOS, negativo), resumo.total_fatura e ajustes_sos[].
// Tudo é calculado no banco (docs/flex-conciliacao.sql); aqui só se monta o documento e se imprime pelo Chrome.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [, , entrada, saida] = process.argv;
if (!entrada || !saida) {
  console.error("uso: node scripts/conciliacao-flex-pdf.mjs <dados.json> <saida.pdf>");
  process.exit(1);
}
const dados = JSON.parse(fs.readFileSync(entrada, "utf8"));
const r = dados.resumos[0];
const COLS = ["fatura", "id_envio", "data_bipe", "tamanho", "valor", "status_sos", "pedidos", "situacao", "motivo_cancelamento",
  "venda", "cmv", "itens", "peso_kg", "tamanho_pelo_peso", "valor_pelo_peso", "credito_ml", "devolucao", "categoria",
  "contestar_sos", "prejuizo_produto", "motivo", "reembolso_cmv"];
const linhas = dados.linhas.map((a) => Object.fromEntries(COLS.map((c, i) => [c, a[i]])));

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const brl = (v) => (v == null || v === "" ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dt = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : "");
const dtl = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");
const soma = (arr, k) => arr.reduce((a, l) => a + Number(l[k] || 0), 0);

const reembolso = Number(r.reembolso_cmv ?? soma(linhas, "reembolso_cmv"));
const contestar = Number(r.contestar_sos);
const cobrarTotal = Number(r.cobrar_sos_total ?? contestar + reembolso);
const totalFatura = r.total_fatura != null ? Number(r.total_fatura) : Number(r.cobrado) + Number(r.ajuste_sos || 0);
const aPagar = totalFatura - cobrarTotal;

const grupo = (titulo, explicacao, rows, colunas, totalLabel, totalValor) => {
  if (!rows.length) return "";
  return `<section><h2>${esc(titulo)} <span class="n">${rows.length}</span></h2>
  <p class="exp">${esc(explicacao)}</p>
  <table><thead><tr>${colunas.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.t)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map((l) => `<tr>${colunas.map((c) => `<td class="${c.num ? "num" : ""}">${c.v(l)}</td>`).join("")}</tr>`).join("")}</tbody>
  ${totalLabel ? `<tfoot><tr><td colspan="${colunas.length - 1}">${esc(totalLabel)}</td><td class="num">${brl(totalValor)}</td></tr></tfoot>` : ""}
  </table></section>`;
};

const cEnvio = { t: "Envio", v: (l) => esc(l.id_envio) };
const cColeta = { t: "Coleta", v: (l) => dt(l.data_bipe) };
const cTam = { t: "Tam.", v: (l) => esc(l.tamanho) };
const cValor = { t: "Cobrado", num: true, v: (l) => brl(l.valor) };
const cPedido = { t: "Pedido ML", v: (l) => esc(l.pedidos ?? "—") };
const cItens = { t: "Produto", v: (l) => `<span class="it">${esc(l.itens ?? "")}</span>` };
const cStatus = { t: "Status na SOS", v: (l) => esc(l.status_sos ?? "") };
const cDevol = { t: "Voltou?", v: (l) => esc(l.devolucao ?? "não") };

const canc = linhas.filter((l) => l.situacao && String(l.situacao).includes("CANCELLED") && Number(l.contestar_sos) + Number(l.reembolso_cmv || 0) > 0 && /antes do envio/.test(l.categoria));
const avul = linhas.filter((l) => l.categoria === "avulso");
const tam = linhas.filter((l) => l.categoria === "tamanho cobrado acima do peso" || (Number(l.contestar_sos) > 0 && /tamanho|G1 com|G2 com/.test(l.motivo ?? "") && !/antes do envio/.test(l.categoria)));
const prej = linhas.filter((l) => Number(l.prejuizo_produto) > 0);
const conf = linhas.filter((l) => /^(conferir|extravio)/.test(l.categoria));

const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Conciliação Flex SOS</title>
<style>
@page { size: A4; margin: 14mm 12mm 16mm; }
* { box-sizing: border-box; }
body { font-family: "Segoe UI", Arial, sans-serif; color: #1d1b26; font-size: 10.5px; margin: 0; }
header { border-bottom: 3px solid #6E56CF; padding-bottom: 8px; margin-bottom: 12px; }
header h1 { font-size: 19px; margin: 0 0 2px; }
header .sub { color: #5b5770; font-size: 11px; }
.cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 10px 0 6px; }
.card { border: 1px solid #d9d5e8; border-radius: 8px; padding: 8px 10px; }
.card .l { color: #5b5770; font-size: 9.5px; text-transform: uppercase; letter-spacing: .03em; }
.card .v { font-size: 17px; font-weight: 700; margin-top: 2px; }
.card.destaque { background: #f1edff; border-color: #6E56CF; }
.card.verde .v { color: #1a7f45; }
.resumo { width: 100%; border-collapse: collapse; margin: 8px 0 4px; }
.resumo td { padding: 4px 6px; border-bottom: 1px solid #eceaf3; }
.resumo td.num { text-align: right; white-space: nowrap; }
.resumo tr.tot td { font-weight: 700; border-top: 2px solid #6E56CF; border-bottom: none; }
section { margin-top: 14px; page-break-inside: auto; }
h2 { font-size: 13px; margin: 0 0 2px; color: #3a2f80; }
h2 .n { background: #6E56CF; color: #fff; border-radius: 10px; padding: 0 7px; font-size: 10px; vertical-align: 2px; }
.exp { color: #5b5770; margin: 0 0 5px; }
table { width: 100%; border-collapse: collapse; }
thead th { background: #f4f2fa; text-align: left; padding: 4px 5px; font-size: 9.5px; color: #3e3a52; border-bottom: 1px solid #d9d5e8; }
tbody td { padding: 4px 5px; border-bottom: 1px solid #eceaf3; vertical-align: top; }
tfoot td { padding: 5px; font-weight: 700; border-top: 1.5px solid #6E56CF; }
.num { text-align: right; white-space: nowrap; }
.it { color: #3e3a52; }
tr { page-break-inside: avoid; }
.nota { margin-top: 14px; color: #5b5770; font-size: 9.5px; border-top: 1px solid #eceaf3; padding-top: 6px; }
.peq { font-size: 9px; color: #5b5770; }
</style></head><body>
<header>
  <h1>Conciliação do Flex — fatura SOS Envios Express${r.numero_sos ? ` nº ${esc(r.numero_sos)}` : ""}</h1>
  <div class="sub">Fatura de ${dtl(r.fatura)} · coletas de ${dtl(r.periodo?.de)} a ${dtl(r.periodo?.ate)} · ${r.envios} envios · gerado em ${esc(dados.gerado_em ?? "")}</div>
</header>

<div class="cards">
  <div class="card"><div class="l">Total da fatura</div><div class="v">R$ ${brl(totalFatura)}</div><div class="peq">${Number(r.ajuste_sos || 0) ? `R$ ${brl(r.cobrado)} − descontos R$ ${brl(Math.abs(r.ajuste_sos))}` : ""}</div></div>
  <div class="card destaque"><div class="l">Cobrar da SOS</div><div class="v">R$ ${brl(cobrarTotal)}</div><div class="peq">frete R$ ${brl(contestar)} + produtos R$ ${brl(reembolso)}</div></div>
  <div class="card verde"><div class="l">A pagar depois da cobrança</div><div class="v">R$ ${brl(aPagar)}</div></div>
  <div class="card"><div class="l">Frete Flex: SOS × crédito ML</div><div class="v">${brl(r.validos.custo_sos)}</div><div class="peq">crédito do ML R$ ${brl(r.validos.credito_ml)} (${r.validos.envios} pedidos válidos)</div></div>
</div>

<table class="resumo">
  <tr><td>Pedidos cancelados antes do envio que a SOS cobrou (frete)</td><td class="num">${r.cancelados_cobrados.antes_do_envio} envios</td><td class="num">R$ ${brl(r.cancelados_cobrados.valor_antes_do_envio)}</td></tr>
  <tr><td>Custo dos produtos desses pedidos que não voltaram (reembolso do CMV)</td><td class="num">${r.reembolso_cmv_envios ?? linhas.filter((l) => Number(l.reembolso_cmv) > 0).length} envios</td><td class="num">R$ ${brl(reembolso)}</td></tr>
  <tr><td>Envios avulsos, sem pedido do Mercado Livre</td><td class="num">${r.avulsos.envios} envios</td><td class="num">R$ ${brl(r.avulsos.valor)}</td></tr>
  <tr><td>Tamanho cobrado acima do peso (diferença)</td><td class="num">${r.tamanho_errado.envios} envios</td><td class="num">R$ ${brl(r.tamanho_errado.a_mais)}</td></tr>
  <tr class="tot"><td>Total a cobrar da SOS</td><td></td><td class="num">R$ ${brl(cobrarTotal)}</td></tr>
</table>

${grupo("Pedidos cancelados antes do envio", "O comprador cancelou e a SOS cobrou a coleta. Quando o produto não voltou ao galpão, cobrar também o custo do produto.", canc,
  [cEnvio, cColeta, cPedido, cItens, cStatus, cDevol, { t: "Frete", num: true, v: (l) => brl(l.contestar_sos) }, { t: "Produto (CMV)", num: true, v: (l) => (Number(l.reembolso_cmv) > 0 ? brl(l.reembolso_cmv) : "—") }],
  "Total", soma(canc, "contestar_sos") + soma(canc, "reembolso_cmv"))}

${grupo("Envios avulsos", "Envios na fatura sem pedido do Mercado Livre. Confirmar com a equipe se foram nossos; se não, contestar.", avul,
  [cEnvio, cColeta, cTam, cStatus, cValor], "Total", soma(avul, "valor"))}

${grupo("Tamanho cobrado acima do peso", "Peso real do pedido (cadastro; kit pela composição): até 8,05 kg = P (R$ 10,99), até 12,05 kg = G1 (R$ 21,98), acima = G2 (R$ 32,97). Contestar a diferença.", tam,
  [cEnvio, cColeta, cItens, { t: "Peso", num: true, v: (l) => (l.peso_kg != null ? `${brl(l.peso_kg)} kg` : "—") }, { t: "Cobrado", v: (l) => `${esc(l.tamanho)} ${brl(l.valor)}` }, { t: "Pelo peso", v: (l) => `${esc(l.tamanho_pelo_peso ?? "")} ${brl(l.valor_pelo_peso)}` }, { t: "Diferença", num: true, v: (l) => brl(l.contestar_sos) }],
  "Total", soma(tam, "contestar_sos"))}

${grupo("Cancelados por mediação que não voltaram", "Entregues ao comprador e cancelados depois (mediação). Não é cobrança da SOS: abrir reclamação/pedir devolução no Mercado Livre.", prej,
  [cEnvio, cColeta, cPedido, cItens, { t: "Situação", v: (l) => esc(l.devolucao ?? "sem reclamação no ML") }, { t: "Custo do produto", num: true, v: (l) => brl(l.prejuizo_produto) }],
  "Total", soma(prej, "prejuizo_produto"))}

${grupo("Conferir com a SOS", "Envios que a SOS ainda não deu como entregues na data da fatura, e extravios.", conf,
  [cEnvio, cColeta, cPedido, cStatus, { t: "Observação", v: (l) => esc(l.motivo ?? "") }])}

${Array.isArray(dados.ajustes_sos) && dados.ajustes_sos.length ? `<section><h2>Descontos lançados pela SOS</h2><table><thead><tr><th>ID</th><th>Data</th><th>Descrição</th><th class="num">Valor</th></tr></thead><tbody>${dados.ajustes_sos.map((a) => `<tr><td>${esc(a.id)}</td><td>${esc(a.data)}</td><td>${esc(a.descricao)}</td><td class="num">${brl(a.valor)}</td></tr>`).join("")}</tbody></table></section>` : ""}

<div class="nota">Cálculo no sistema de gestão: flex_conciliacao_envios / flex_conciliacao_resumo (docs/flex-conciliacao.sql). Crédito ML = frete que o Mercado Livre pagou no Flex (extrato do Mercado Pago). Produtos que não voltaram = sem entrada em Devoluções › Recebidas nem devolução do ML entregue.</div>
</body></html>`;

const tmp = path.join(os.tmpdir(), `conciliacao-flex-${Date.now()}.html`);
fs.writeFileSync(tmp, html, "utf8");
const navegadores = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
];
const nav = navegadores.find((p) => fs.existsSync(p));
if (!nav) throw new Error("Chrome/Edge não encontrado para gerar o PDF");
execFileSync(nav, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", `--print-to-pdf=${path.resolve(saida)}`, `file:///${tmp.replace(/\\/g, "/")}`], { stdio: "ignore" });
fs.unlinkSync(tmp);
console.log(`ok: ${saida}`);
