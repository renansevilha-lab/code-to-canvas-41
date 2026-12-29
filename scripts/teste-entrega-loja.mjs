// node --experimental-strip-types scripts/teste-entrega-loja.mjs
import assert from "node:assert/strict";
import { avisosDevidos, emailDevido, eventosDaLoja, isoBR, lerHistorico, resumir } from "../supabase/functions/logmanager/entrega.ts";
const T = (h) => Date.parse(`2026-12-29T${h}-03:00`);
// caso real do pedido 100 em 29/12: coletado, recebido, "em rota" por 22 min e de volta à base (a API manda do mais novo para o mais antigo)
const real = [["received", "17:25:56"], ["shipped", "17:03:39"], ["received", "16:51:37"], ["collected", "16:51:27"]].map(([status, h]) => ({ status, date: `2026-12-29 ${h}` }));
const h = lerHistorico(real), r = resumir(h), desde = isoBR("2026-12-29 08:00:00");
assert.deepEqual(h.map((x) => x.status), ["collected", "received", "shipped", "received"]);
assert.equal(r.status, "received"); assert.equal(r.coletado_em, isoBR("2026-12-29 16:51:27")); assert.equal(r.em_rota_em, null); assert.equal(r.encerrado, false);
assert.equal(emailDevido(r, desde, 30, T("17:30:00")), "coletado");
assert.equal(emailDevido(r, isoBR("2026-12-29 18:00:00"), 30, T("18:10:00")), null); // nada retroativo
assert.equal(emailDevido(r, null, 30, T("17:30:00")), null); // desligado
assert.deepEqual(eventosDaLoja(h, 30, T("18:00:00")), []); // o "em rota" curto não vai para a loja
// logo depois do "em rota": espera; 30 min depois: avisa
const rota = lerHistorico(real.slice(1)), rr = resumir(rota);
assert.equal(emailDevido(rr, desde, 30, T("17:10:00")), "coletado");
assert.equal(emailDevido(rr, desde, 30, T("17:34:00")), "em_rota");
assert.equal(emailDevido(rr, desde, 30, T("23:34:00")), null); // velho
assert.equal(eventosDaLoja(rota, 30, T("17:34:00"))[0].status, "out_for_delivery");
// entregue rápido: a loja recebe os dois; nenhum e-mail
const ent = lerHistorico([{ status: "delivered", date: "2026-12-29 17:15:00" }, ...real.slice(1)]), re = resumir(ent);
assert.deepEqual(eventosDaLoja(ent, 30).map((x) => x.status), ["out_for_delivery", "delivered"]);
assert.equal(re.encerrado, true); assert.equal(emailDevido(re, desde, 30, T("17:16:00")), null);
assert.deepEqual(avisosDevidos(re, "2026-12-28", []), []);
// atraso e problema
assert.equal(avisosDevidos(r, "2026-12-29", [], T("19:59:00")).length, 0);
assert.equal(avisosDevidos(r, "2026-12-29", [], T("20:01:00"))[0].chave, "atraso");
assert.equal(avisosDevidos(r, "2026-12-29", ["atraso"], T("20:01:00")).length, 0);
const aus = resumir(lerHistorico([{ status: "away", date: "2026-12-29 18:00:00" }, ...real]));
assert.equal(avisosDevidos(aus, null, [])[0].nivel, "erro"); assert.equal(emailDevido(aus, desde, 30, T("18:05:00")), null);
assert.deepEqual(lerHistorico(null), []); assert.equal(resumir([]).status, null);
console.log("ok");
