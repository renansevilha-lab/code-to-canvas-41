import { deveSair } from "../src/lib/inatividade.ts";
const t = (s) => Date.parse(`2026-12-${s}:00-03:00`);
const casos = [
  ["parado 1h59 de dia", "28T09:00", "28T10:59", false], ["parado 2 h de dia", "28T09:00", "28T11:00", true], ["almoço de 1h30", "28T12:00", "28T13:30", false],
  ["monitor parado o dia", "28T07:00", "28T17:59", false, true], ["monitor às 18h", "28T07:00", "28T18:00", true, true],
  ["parado desde 16h50, 18h", "28T16:50", "28T18:00", true], ["17h30 → 18h10 (40 min)", "28T17:30", "28T18:10", false],
  ["17h30 → 18h30", "28T17:30", "28T18:30", true], ["fechou 17h, abriu 8h", "28T17:00", "29T08:00", true],
  ["fechou 22h30, abriu 23h", "28T22:30", "28T23:00", false], ["voltou às 6h30, 7h40", "29T06:30", "29T07:40", false],
  ["5h → 7h30", "29T05:00", "29T07:30", true], ["sexta 17h → segunda 8h", "25T17:00", "28T08:00", true], ["usando agora", "28T20:00", "28T20:01", false],
];
let ruim = 0;
for (const [n, a, b, e, noite] of casos) { const r = deveSair(t(a), t(b), noite); if (r !== e) ruim++; console.log(r === e ? "ok  " : "ERRO", n, r); }
process.exit(ruim ? 1 : 0);
