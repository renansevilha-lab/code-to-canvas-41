// Gera um PDF por relatório dos agentes (o corpo_html gravado em relatorios_agentes), para o e-mail do dia.
// Uso: node scripts/relatorios-pdf.mjs <entrada.json> <pasta-de-saida>
// entrada.json = { "data": "AAAA-MM-DD", "relatorios": [ { "agente", "titulo", "destaque", "html" | "arquivo_html" } ] }
// Imprime no fim um JSON com [{ agente, arquivo, sha256 }] para anexar no e-mail.
// Nada é calculado aqui: o conteúdo vem pronto do banco ou do agente que escreveu o relatório.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const [entrada, pasta] = process.argv.slice(2);
if (!entrada || !pasta) throw new Error("uso: node scripts/relatorios-pdf.mjs <entrada.json> <pasta-de-saida>");
const dados = JSON.parse(fs.readFileSync(entrada, "utf8").replace(/^\uFEFF/, ""));
fs.mkdirSync(pasta, { recursive: true });

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const [a, m, d] = String(dados.data).split("-");
const dataBR = `${d}/${m}/${a}`;
const nomes = { coordenador: "Decisoes", financeiro: "Financeiro", compras: "Compras", ads: "ADS", operacao: "Operacao", tendencias: "Tendencias", pesquisa_ml: "Pesquisa_ML", rh: "Equipe" };

const navegadores = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
];
const nav = navegadores.find((p) => fs.existsSync(p));
if (!nav) throw new Error("Chrome/Edge não encontrado para gerar o PDF");
// perfil próprio: não briga com o Chrome do dono que estiver aberto
const perfil = fs.mkdtempSync(path.join(os.tmpdir(), "relpdf-"));

const css = `
@page { size: A4; margin: 14mm 12mm 16mm; @bottom-right { content: counter(page) " / " counter(pages); font: 9px sans-serif; color: #777; } }
* { box-sizing: border-box; }
body { font: 11px/1.45 "Plus Jakarta Sans", "Segoe UI", Arial, sans-serif; color: #18181d; margin: 0; }
header { border-bottom: 2px solid #6E56CF; padding-bottom: 8px; margin-bottom: 12px; }
header .t { font-size: 18px; font-weight: 700; }
header .s { color: #6b6b78; font-size: 11px; }
.dest { background: #f0edfc; border-left: 3px solid #6E56CF; padding: 8px 10px; margin: 0 0 14px; font-size: 12px; font-weight: 600; }
h1 { font-size: 16px; margin: 14px 0 6px; } h2 { font-size: 13.5px; margin: 14px 0 6px; } h3 { font-size: 12px; margin: 12px 0 4px; }
table { width: 100%; border-collapse: collapse; margin: 4px 0 10px; font-variant-numeric: tabular-nums; page-break-inside: auto; }
tr { page-break-inside: avoid; }
th { text-align: left; font-weight: 600; color: #45454f; border-bottom: 1px solid #c9c9d4; padding: 4px 5px; background: #f5f5f8; }
td { border-bottom: 1px solid #e4e4ec; padding: 4px 5px; vertical-align: top; }
p { margin: 4px 0 8px; } ul, ol { margin: 4px 0 8px; padding-left: 18px; }
img { max-width: 100%; }
.nota { background: #fff6e0; border-left: 3px solid #c98a00; padding: 6px 10px; margin: 0 0 12px; font-size: 11px; }
.nota b { color: #7a5200; }
`;

const saidas = [];
// Modo único (pedido do dono, 13/12): "unico": "<nome>.pdf" junta todos num PDF só — capa com o sumário,
// depois cada relatório começando em página nova, na ordem do JSON (coordenador e conferência primeiro).
if (dados.unico) {
  const lista = (dados.relatorios ?? []).map((r) => {
    if (r && !r.html && r.arquivo_html) r.html = fs.readFileSync(r.arquivo_html, "utf8").replace(/^﻿/, "");
    return r;
  }).filter((r) => r?.html);
  if (!lista.length) throw new Error("nenhum relatório com conteúdo");
  const titulo = (r) => r.titulo || nomes[r.agente] || r.agente;
  const sumario = lista.map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(titulo(r))}</b>${r.destaque ? `<br><span class="sd">${esc(r.destaque)}</span>` : ""}</td></tr>`).join("");
  const secoes = lista.map((r, i) => `<section class="rel">
<header><div class="t">${i + 1}. ${esc(titulo(r))}</div><div class="s">Ottz Pet · relatório do dia ${dataBR}</div></header>
${r.destaque ? `<div class="dest">${esc(r.destaque)}</div>` : ""}
${r.html}
</section>`).join("\n");
  const doc = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><style>${css}
.rel { page-break-before: always; }
.capa .t { font-size: 22px; } .sd { color: #45454f; font-size: 10.5px; }
.capa td:first-child { width: 22px; color: #6E56CF; font-weight: 700; }
</style></head><body>
<div class="capa"><header><div class="t">${esc(dados.titulo || "Relatórios do dia")} · ${dataBR}</div><div class="s">${esc(dados.subtitulo || "Conferido pelo coordenador antes do envio")}</div></header>
${dados.capa_html || ""}
<h3>Neste relatório</h3><table>${sumario}</table></div>
${secoes}
</body></html>`;
  const arquivo = path.resolve(pasta, dados.unico);
  const tmp = path.join(perfil, "unico.html");
  fs.writeFileSync(tmp, doc, "utf8");
  execFileSync(nav, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", `--user-data-dir=${perfil}`, `--print-to-pdf=${arquivo}`, `file:///${tmp.replace(/\\/g, "/")}`], { stdio: "ignore", timeout: 120000 });
  if (!fs.existsSync(arquivo) || fs.statSync(arquivo).size < 1000) throw new Error(`PDF não gerado: ${arquivo}`);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(arquivo)).digest("hex");
  try { fs.rmSync(perfil, { recursive: true, force: true }); } catch { /* idem */ }
  console.log(JSON.stringify([{ agente: "todos", arquivo: arquivo.replace(/\\/g, "/"), sha256 }], null, 1));
  process.exit(0);
}
for (const r of dados.relatorios ?? []) {
  // o HTML pode vir no próprio JSON ("html") ou num arquivo à parte ("arquivo_html"), melhor para os relatórios grandes
  if (r && !r.html && r.arquivo_html) r.html = fs.readFileSync(r.arquivo_html, "utf8").replace(/^﻿/, "");
  if (!r?.html) continue;
  const nome = `${nomes[r.agente] ?? r.agente}_${d}-${m}-${a}.pdf`;
  const arquivo = path.resolve(pasta, nome);
  const doc = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><style>${css}</style></head><body>
<header><div class="t">${esc(r.titulo || nomes[r.agente] || r.agente)}</div><div class="s">Ottz Pet · relatório do dia ${dataBR}</div></header>
${r.destaque ? `<div class="dest">${esc(r.destaque)}</div>` : ""}
${r.html}
</body></html>`;
  const tmp = path.join(perfil, `${r.agente}.html`);
  fs.writeFileSync(tmp, doc, "utf8");
  execFileSync(nav, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", `--user-data-dir=${perfil}`, `--print-to-pdf=${arquivo}`, `file:///${tmp.replace(/\\/g, "/")}`], { stdio: "ignore", timeout: 90000 });
  if (!fs.existsSync(arquivo) || fs.statSync(arquivo).size < 1000) throw new Error(`PDF não gerado: ${arquivo}`);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(arquivo)).digest("hex");
  saidas.push({ agente: r.agente, arquivo: arquivo.replace(/\\/g, "/"), sha256 });
}
try { fs.rmSync(perfil, { recursive: true, force: true }); } catch { /* o Chrome às vezes segura o perfil por alguns segundos */ }
console.log(JSON.stringify(saidas, null, 1));
