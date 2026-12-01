// node scripts/teste-agradecimento.mjs
import { agradeceAposPosCompra as pos, conversaSoAgradece as regra, podeEncerrar as ia } from "../supabase/functions/_shared/agradecimento.ts";
const c = (...m) => m.map(([de, texto, anexo]) => ({ de, texto, anexo }));
const L = ["loja (sistema)", "Seu pedido está a caminho."], A = ["loja (resposta automatica)", "Recebemos sua mensagem"], P = ["loja (mensagem automatica pos-compra)", "Oi!"];
const k = (t) => ["cliente", t];
let ruins = 0;
const ok = (nome, v, esp) => { if (v !== esp) { ruins++; console.log("FALHOU:", nome, v); } };
for (const t of ["Obrigada, ta bom", "Obrigada, tá bom", "ta bom, obrigada", "Mtu obgd", "Obrigadaaa!! 💚", "Ok, obrigado pelo retorno", "Valeu, entendi!", "Obrigada, vou aguardar", "Aguardo, obrigada", "Tudo bem, obrigada", "Obrigado! :)", "Eu que agradeço"]) ok(t, regra(c(L, k(t))), true);
for (const t of ["Sim, obrigada", "Não, obrigada", "Pode ser, obrigada", "Obrigada por nada", "Obrigada, aguardo retorno", "Aguardo resposta, obrigada", "Obrigada, mas quero cancelar", "Obrigada, quando chega?", "Obrigada 😡", "Obrigada, ainda não chegou", "Tá bom", "Quero rosa, obrigada"]) ok(t, regra(c(L, k(t))), false);
ok("pergunta sem resposta + obrigada", regra(c(L, k("Vocês têm rosa"), k("Obrigada"))), false);
ok("pergunta + automatica + obrigada", regra(c(L, k("Quero cancelar"), A, k("Obrigada"))), false);
ok("pergunta respondida + obrigada", regra(c(k("Quero cancelar"), L, k("Obrigada"))), true);
ok("ok e obrigada separados", regra(c(L, k("Ok"), k("Obrigada"))), true);
ok("foto + obrigada", regra(c(L, k("[imagem]"), k("Obrigada"))), false);
ok("produto + obrigada", regra(c(L, k("[produto 1]"), k("Obrigada"))), false);
ok("anexo do ML", regra(c(L, ["cliente", "Obrigada", true])), false);
ok("pos-compra + pedido + obrigada", regra(c(P, k("[pedido 1]"), k("Obrigada"))), true);
ok("ultima e da loja", regra(c(k("Obrigada"), L)), false);
for (const t of ["Tá bom", "Ok, entendi", "Recebi, obrigado", "Então tá, até mais"]) ok(`IA ${t}`, ia(c(L, k(t))), true);
for (const t of ["Ok, mas ainda não chegou", "Quero cancelar", "Tá, e quando chega?", "Ok, aguardo o retorno", "Obrigada por nada"]) ok(`IA ${t}`, ia(c(L, k(t))), false);
for (const t of ["Ola, td bem sim. Obrigada ☺️", "Olá, tudo bem sim, obrigada", "Oi! Tudo bem, e você? Obrigada 💚", "Sim, obrigada", "Boa noite, tudo ótimo, obrigado", "Olá\ntd bem sim\nObrigada", "Oi, tudo bem graças a Deus, obrigada", "Oi, tudo bem com vocês? Obrigada"]) {
  ok(`pos ${t}`, pos(t), true);
  ok(`conversa pos ${t}`, regra(c(P, k(t), A)), true);
}
for (const t of ["Olá", "Oi, tudo bem?", "Tudo bem sim", "Olá 😊", "Oi, tudo bem? Quando chega? Obrigada", "Oi, tudo certo com o pedido? Obrigada", "Sim, quero cancelar, obrigada", "Não, obrigada", "Oi, tudo bem. Quero trocar a cor, obrigada", "Simples, obrigada", "Olá, não está tudo bem, obrigada", "Oi, tudo bem sim, obrigada 😡", "Bem que podia chegar hoje, obrigada"]) {
  ok(`pos nao: ${t}`, pos(t), false);
  ok(`conversa pos nao: ${t}`, regra(c(P, k(t))), false);
}
ok("pergunta antes do pos-compra", regra(c(k("Tem rosa"), P, k("Olá, td bem sim. Obrigada"))), false);
ok("pergunta nossa depois do pos-compra", regra(c(P, k("Oi"), L, k("Sim, obrigada"))), false);
console.log(ruins ? `${ruins} falha(s)` : "todos os casos passaram");
process.exit(ruins ? 1 : 0);
