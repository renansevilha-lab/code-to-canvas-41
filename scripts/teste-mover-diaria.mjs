// Teste das regras de "mover para a promoção diária" (limite de compra pelo peso).
// Rodar: node --experimental-strip-types scripts/teste-mover-diaria.mjs
import assert from "node:assert/strict";
import {
  pesoNoNomeKg, pesoSimplesKg, pesoDoSkuKg, limitePorPeso, ehAreia, itemParaDesconto, falhasDaResposta, modelosDoItem,
} from "../src/components/promocoes/moverDiaria.ts";

// peso no nome
assert.equal(pesoNoNomeKg("Areia Bumi Pet 4kg Mandioca"), 4);
assert.equal(pesoNoNomeKg("Areia Sílica Great Pets 1,6kg"), 1.6);
assert.equal(pesoNoNomeKg("Petisco 500 g"), 0.5);
assert.equal(pesoNoNomeKg("Areia 4kg a 20kg"), 20);
assert.equal(pesoNoNomeKg("Xô Gatinho 500ml"), null);
assert.equal(pesoNoNomeKg(null), null);

// o maior entre cadastro e nome (cadastro errado para menos não engana)
assert.equal(pesoSimplesKg({ sku: "15679", nome: "Areia Esmectita com Carvão 4kg", tipo: "S", peso_bruto: 2 }), 4);
assert.equal(pesoSimplesKg({ sku: "16723", nome: "Areia Orgânica 3kg", tipo: "S", peso_bruto: 4.01 }), 4.01);
assert.equal(pesoSimplesKg({ sku: "x", nome: "Brinquedo", tipo: "S", peso_bruto: null }), 0);
assert.equal(pesoSimplesKg(undefined), 0);

// kit = soma da composição
const produtos = new Map([
  ["15984", { sku: "15984", nome: "Areia Bumi Pet 4kg", tipo: "S", peso_bruto: 4.01 }],
  ["15988", { sku: "15988", nome: "Kit 5 Areia Bumi Pet 4kg", tipo: "K", peso_bruto: 0 }],
  ["15987", { sku: "15987", nome: "Kit 2 Areia Bumi Pet 4kg", tipo: "K", peso_bruto: 0 }],
  ["99", { sku: "99", nome: "Kit sem composição 4kg", tipo: "K", peso_bruto: 12 }],
  ["semp", { sku: "semp", nome: "Coisa", tipo: "S", peso_bruto: null }],
  ["kitsemp", { sku: "kitsemp", nome: "Kit", tipo: "K", peso_bruto: null }],
]);
const kits = new Map([
  ["15988", [{ sku_componente: "15984", quantidade: 5 }]],
  ["15987", [{ sku_componente: "15984", quantidade: 2 }]],
  ["kitsemp", [{ sku_componente: "15984", quantidade: 1 }, { sku_componente: "semp", quantidade: 1 }]],
]);
assert.equal(pesoDoSkuKg("15984", produtos, kits), 4.01);
assert.equal(pesoDoSkuKg("15988", produtos, kits), 20.05);
assert.equal(pesoDoSkuKg("15987", produtos, kits), 8.02);
assert.equal(pesoDoSkuKg("99", produtos, kits), 0);        // kit sem composição: não chuta
assert.equal(pesoDoSkuKg("kitsemp", produtos, kits), 0);   // componente sem peso: não chuta
assert.equal(pesoDoSkuKg("nao-existe", produtos, kits), 0);

// limite: unidades da opção mais pesada que cabem em 30 kg
assert.equal(limitePorPeso(4), 7);
assert.equal(limitePorPeso(4.01), 7);
assert.equal(limitePorPeso(8.02), 3);
assert.equal(limitePorPeso(10), 3);
assert.equal(limitePorPeso(12.03), 2);
assert.equal(limitePorPeso(15), 2);
assert.equal(limitePorPeso(16.04), 1);
assert.equal(limitePorPeso(20.05), 1);
assert.equal(limitePorPeso(30), 1);
assert.equal(limitePorPeso(36), 1);   // acima de 30 kg ainda vende 1
assert.equal(limitePorPeso(0), 1);    // sem peso: 1
assert.equal(limitePorPeso(2), 15);
assert.equal(limitePorPeso(1.5), 20);

// areia ou não
assert.equal(ehAreia("Areia para Gato Bumi Pet 4kg", []), true);
assert.equal(ehAreia("Granulado Higiênico Bento 10 kg", [null]), true);
assert.equal(ehAreia("Kit Wisecat", ["Areia Higiênica e Granulados"]), true);
assert.equal(ehAreia("Caixa de Areia Fechada para Gatos", ["Areia Higiênica e Granulados"]), false);
assert.equal(ehAreia("Tapete Higiênico Para Gatos Coletor Areia", []), false);
assert.equal(ehAreia("KETS Aditivo Antiodor para Areia Sanitária", []), false);
assert.equal(ehAreia("Shampoo Pet Clean", ["Higiene"]), false);

// item para o desconto
const comOpcoes = { item_id: 1, purchase_limit: 0, model_list: [
  { model_id: 0, model_promotion_price: 10 }, { model_id: 11, model_promotion_price: 41.9 }, { model_id: 12, model_promotion_price: 0 }, { model_id: 13, model_promotion_price: 158.3 },
] };
assert.deepEqual(modelosDoItem(comOpcoes), [{ model_id: 11, preco: 41.9 }, { model_id: 13, preco: 158.3 }]);
assert.deepEqual(itemParaDesconto(comOpcoes, 1), { item_id: 1, purchase_limit: 1, model_list: [{ model_id: 11, model_promotion_price: 41.9 }, { model_id: 13, model_promotion_price: 158.3 }] });
assert.deepEqual(itemParaDesconto({ item_id: 2, item_promotion_price: 78.9, model_list: [] }, 3), { item_id: 2, purchase_limit: 3, item_promotion_price: 78.9 });
assert.equal(itemParaDesconto({ item_id: 3 }, 1), null);

// recusas
assert.deepEqual(falhasDaResposta({ erro: { error: "x", message: "caiu" } }, [1, 2]), [
  { item_id: 1, model_id: null, motivo: "caiu" }, { item_id: 2, model_id: null, motivo: "caiu" }]);
assert.deepEqual(falhasDaResposta({ ok: true, response: { error_list: [{ item_id: 5, model_id: 9, fail_message: "conflito" }, { item_id: 6, fail_error: "e" }] } }, [5, 6]), [
  { item_id: 5, model_id: 9, motivo: "conflito" }, { item_id: 6, model_id: null, motivo: "e" }]);
assert.deepEqual(falhasDaResposta({ ok: true, response: { count: 2, error_list: [] } }, [5]), []);

console.log("ok: regras de mover para a diária");
