// Planilha da conciliação do Flex (fatura da SOS Envios × pedidos do ML).
// Uso: node scripts/conciliacao-flex-xlsx.mjs <dados.json> <saida.xlsx>
// dados.json = { "gerado_em": "...", "resumos": [flex_conciliacao_resumo(fatura), ...],
//               "linhas": [[fatura, id_envio, data_bipe, tamanho, valor, status_sos, pedidos, situacao, motivo_cancelamento,
//                           venda, cmv, itens, peso_kg, tamanho_pelo_peso, valor_pelo_peso, credito_ml, devolucao,
//                           categoria, contestar_sos, prejuizo_produto, motivo], ...] }
// As linhas vêm de: select json_agg(json_build_array(...)) from flex_conciliacao_envios(null)
//                   where categoria not in ('ok', 'pedido não ligado');
// Tudo é calculado no banco (docs/flex-conciliacao.sql); aqui só se monta o arquivo.
import fs from "node:fs";
import XLSX from "xlsx";

const [, , entrada, saida] = process.argv;
if (!entrada || !saida) {
  console.error("uso: node scripts/conciliacao-flex-xlsx.mjs <dados.json> <saida.xlsx>");
  process.exit(1);
}
const dados = JSON.parse(fs.readFileSync(entrada, "utf8"));
const n = (v) => (v == null || v === "" ? null : Number(v));
const br = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "");

const COLS = ["fatura", "id_envio", "data_bipe", "tamanho", "valor", "status_sos", "pedidos", "situacao", "motivo_cancelamento",
  "venda", "cmv", "itens", "peso_kg", "tamanho_pelo_peso", "valor_pelo_peso", "credito_ml", "devolucao", "categoria",
  "contestar_sos", "prejuizo_produto", "motivo", "reembolso_cmv"];
const linhas = dados.linhas.map((a) => Object.fromEntries(COLS.map((c, i) => [c, a[i]])));

function aba(cabecalho, rows, larguras) {
  const ws = XLSX.utils.aoa_to_sheet([cabecalho, ...rows]);
  ws["!cols"] = larguras.map((w) => ({ wch: w }));
  if (rows.length) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: cabecalho.length - 1 } }) };
  // formato de dinheiro nas colunas numéricas
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 1; r <= range.e.r; r++) for (let c = 0; c <= range.e.c; c++) {
    const cel = ws[XLSX.utils.encode_cell({ r, c })];
    if (cel && cel.t === "n") cel.z = "#,##0.00";
  }
  return ws;
}

const wb = XLSX.utils.book_new();

// 1. Resumo por fatura
const resumos = [...dados.resumos].sort((a, b) => (a.fatura < b.fatura ? 1 : -1));
XLSX.utils.book_append_sheet(wb, aba(
  ["Fatura SOS", "Coletas de", "até", "Envios", "Cobrado (R$)", "Válidos: envios", "Válidos: cobrado SOS", "Válidos: crédito ML",
    "Saldo crédito − SOS", "Cancelados cobrados", "R$ cancelados", "Cancelados antes do envio", "R$ antes do envio",
    "Cancelados sem devolução", "Custo do produto não devolvido", "Avulsos", "R$ avulsos", "Tamanho acima do peso",
    "R$ a mais (tamanho)", "Não ligados a pedido", "R$ não ligados", "Sem peso no cadastro", "FRETE A CONTESTAR (R$)", "Reembolso produtos (R$)", "TOTAL A COBRAR DA SOS (R$)",
    "Débitos/créditos da SOS (R$)", "Total da fatura SOS (R$)", "A pagar depois da contestação (R$)"],
  resumos.map((r) => [br(r.fatura), br(r.periodo?.de), br(r.periodo?.ate), r.envios, n(r.cobrado), r.validos.envios,
    n(r.validos.custo_sos), n(r.validos.credito_ml), n((r.validos.credito_ml - r.validos.custo_sos).toFixed(2)),
    r.cancelados_cobrados.envios, n(r.cancelados_cobrados.valor), r.cancelados_cobrados.antes_do_envio,
    n(r.cancelados_cobrados.valor_antes_do_envio), r.cancelados_sem_devolucao.envios, n(r.cancelados_sem_devolucao.cmv),
    r.avulsos.envios, n(r.avulsos.valor), r.tamanho_errado.envios, n(r.tamanho_errado.a_mais),
    r.nao_ligados?.envios ?? 0, n(r.nao_ligados?.valor ?? 0), r.sem_peso, n(r.contestar_sos), n(r.reembolso_cmv ?? 0), n(r.cobrar_sos_total ?? r.contestar_sos),
    n(r.ajuste_sos ?? null), n(r.total_fatura ?? null), r.total_fatura != null ? n((r.total_fatura - (r.cobrar_sos_total ?? r.contestar_sos)).toFixed(2)) : null]),
  [11, 11, 11, 8, 12, 10, 12, 12, 12, 10, 10, 12, 12, 12, 14, 8, 10, 12, 12, 12, 12, 12, 16, 14, 18, 14, 14, 16]), "Resumo da fatura");

const det = (filtro) => linhas.filter(filtro).map((l) => [br(l.fatura), l.id_envio, br(l.data_bipe), l.tamanho, n(l.valor),
  l.status_sos, l.pedidos ?? "", l.motivo_cancelamento ?? "", l.itens ?? "", n(l.peso_kg), l.tamanho_pelo_peso ?? "",
  n(l.credito_ml), l.devolucao ?? "", n(l.cmv), n(l.contestar_sos), n(l.reembolso_cmv ?? 0), n(l.prejuizo_produto), l.categoria, l.motivo ?? ""]);
const CAB = ["Fatura", "Envio", "Coleta", "Tam. cobrado", "R$ cobrado", "Status SOS", "Pedido ML", "Motivo cancelamento",
  "Itens", "Peso real (kg)", "Tam. pelo peso", "Crédito ML", "Devolução", "Custo do produto", "Contestar SOS (R$)",
  "Reembolso produto (R$)", "Prejuízo produto (R$)", "Situação", "Motivo"];
const LARG = [11, 15, 11, 8, 9, 11, 20, 20, 60, 9, 9, 9, 28, 10, 11, 11, 11, 30, 70];

// 2. Para contestar com a SOS (tudo que tem valor a contestar)
XLSX.utils.book_append_sheet(wb, aba(CAB, det((l) => Number(l.contestar_sos) > 0 || Number(l.reembolso_cmv) > 0), LARG), "Contestar com a SOS");
// 3. Cancelados cobrados
XLSX.utils.book_append_sheet(wb, aba(CAB, det((l) => l.situacao && l.situacao.includes("CANCELLED")), LARG), "Cancelados cobrados");
// 4. Cancelados que não voltaram
XLSX.utils.book_append_sheet(wb, aba(CAB, det((l) => Number(l.prejuizo_produto) > 0 || /não voltou/.test(l.categoria)), LARG), "Cancelados sem devolução");
// 5. Avulsos
XLSX.utils.book_append_sheet(wb, aba(CAB, det((l) => l.categoria === "avulso"), LARG), "Envios avulsos");
// 6. Tamanho acima do peso
XLSX.utils.book_append_sheet(wb, aba(CAB, det((l) => l.categoria === "tamanho cobrado acima do peso"), LARG), "Tamanho acima do peso");

// Envios que a SOS ainda não deu como entregues / extravio
const conferir = det((l) => /^(conferir|extravio)/.test(l.categoria));
if (conferir.length) XLSX.utils.book_append_sheet(wb, aba(CAB, conferir, LARG), "Conferir com a SOS");

// Ajustes que a própria SOS lançou na fatura (débito = desconto para nós, ex.: extravio)
if (Array.isArray(dados.ajustes_sos) && dados.ajustes_sos.length) {
  XLSX.utils.book_append_sheet(wb, aba(["ID SOS", "Data", "Tipo", "Descrição", "Valor (R$)", "Observação"],
    dados.ajustes_sos.map((a) => [a.id, a.data, a.tipo, a.descricao, n(a.valor), a.obs ?? ""]), [10, 11, 10, 30, 12, 80]), "Descontos da SOS");
}

// 7. Como ler
const notas = [
  ["Conciliação do Flex — fatura da SOS Envios Express × pedidos do Mercado Livre"],
  [`Gerado em ${dados.gerado_em ?? ""}. Cálculo no banco: flex_conciliacao_envios / flex_conciliacao_resumo (docs/flex-conciliacao.sql).`],
  [""],
  ["Cancelado antes do envio: o comprador cancelou (buyer_cancel_express) e a SOS cobrou a coleta. Contestar o valor inteiro."],
  ["Cancelado sem devolução: pedido cancelado, a SOS diz ENTREGUE e não há entrada em Devoluções › Recebidas nem devolução do ML entregue. O custo do produto é o prejuízo: cobrar a SOS (entregou pedido cancelado) ou abrir reclamação no ML."],
  ["Avulso: envio na fatura sem pedido do Mercado Livre. Confirmar com a equipe se foi envio nosso; se não foi, contestar."],
  ["Tamanho acima do peso: peso real do pedido (cadastro do Tiny ou peso do nome; kit pela composição) cabe num tamanho menor. Até 8,05 kg = P (R$ 10,99), até 12,05 kg = G1 (R$ 21,98), acima = G2 (R$ 32,97). Contestar a diferença."],
  ["Não ligado a pedido: envios do ML das faturas de 16/09 e 02/10 que não dá para ligar a pedido (o extrato do Mercado Pago só começa em 24/09/2026). Não entram na contestação."],
  ["Crédito ML: frete que o ML pagou no Flex, pelo extrato do Mercado Pago (pedidos válidos)."],
];
const wsN = XLSX.utils.aoa_to_sheet(notas);
wsN["!cols"] = [{ wch: 160 }];
XLSX.utils.book_append_sheet(wb, wsN, "Como ler");

XLSX.writeFile(wb, saida);
console.log(`ok: ${saida} (${linhas.length} envios para conferir, ${resumos.length} faturas)`);
