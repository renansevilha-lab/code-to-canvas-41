// Os dois PDFs do Agente de Abastecimento (Fulfillment e Compras), iguais aos da tela /abastecimento.
// Uso: node --experimental-strip-types scripts/abastecimento-pdf.mjs <relatorio.json | token:SENHA> <pasta de saída> [caminho do abastecimentoPdf.ts]
//   relatorio.json = o resultado de `select abast_relatorio_atual()` (docs/abastecimento.sql).
// Também escreve <pasta>/resumo.json (números do topo, para o texto do e-mail).
// Gera Abastecimento_Fulfillment_AAAA-MM-DD.pdf e Abastecimento_Compras_AAAA-MM-DD.pdf e escreve os dois caminhos.
// Tudo é calculado no banco; aqui só se monta o documento e se imprime pelo Chrome.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const [, , entrada, pasta, gerador] = process.argv;
if (!entrada || !pasta) {
  console.error("uso: node --experimental-strip-types scripts/abastecimento-pdf.mjs <relatorio.json> <pasta de saída> [abastecimentoPdf.ts]");
  process.exit(1);
}
const aqui = path.dirname(fileURLToPath(import.meta.url));
const ts = path.resolve(gerador ?? path.join(aqui, "../src/components/abastecimento/abastecimentoPdf.ts"));
const { abastecimentoPdfHtml } = await import(pathToFileURL(ts).href);

// "token:<senha>" = baixa o relatório com a senha de uso único de `select abast_token_download()` (vale 10 minutos).
const CHAVE_PUBLICA = "sb_publishable_p9wUZdS4TdWF6cRgP8QwEA_Rh5jhqmA"; // a mesma chave pública do site; sem a senha não devolve nada
let dados;
if (entrada.startsWith("token:")) {
  const r = await fetch(`https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/abastecimento-relatorio?token=${entrada.slice(6).trim()}`,
    { headers: { Authorization: `Bearer ${CHAVE_PUBLICA}`, apikey: CHAVE_PUBLICA } });
  if (!r.ok) { console.error(`não consegui baixar o relatório (${r.status}): ${await r.text()}`); process.exit(1); }
  dados = await r.json();
} else {
  dados = JSON.parse(fs.readFileSync(entrada, "utf8"));
}
if (Array.isArray(dados)) dados = dados[0];
dados = dados?.abast_relatorio_atual ?? dados?.payload ?? dados;
if (!dados?.dia || !dados?.resumo) {
  console.error("o arquivo não parece o relatório do abastecimento (faltam dia e resumo)");
  process.exit(1);
}

const nav = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find((c) => fs.existsSync(c));
if (!nav) { console.error("Chrome ou Edge não encontrado"); process.exit(1); }

fs.mkdirSync(pasta, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "abast-"));
const feitos = [];
try {
  for (const [qual, nome] of [["fulfillment", "Fulfillment"], ["compras", "Compras"]]) {
    const html = path.join(tmp, `${qual}.html`);
    fs.writeFileSync(html, abastecimentoPdfHtml(dados, qual));
    const saida = path.resolve(pasta, `Abastecimento_${nome}_${dados.dia}.pdf`);
    execFileSync(nav, ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", `--user-data-dir=${path.join(tmp, "perfil")}`,
      `--print-to-pdf=${saida}`, `file:///${html.replace(/\\/g, "/")}`], { stdio: "ignore" });
    if (!fs.existsSync(saida) || fs.statSync(saida).size < 2000) throw new Error(`o PDF de ${nome} não foi gerado`);
    feitos.push(saida);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
fs.writeFileSync(path.resolve(pasta, "resumo.json"), JSON.stringify({ dia: dados.dia, gerado_em: dados.gerado_em, resumo: dados.resumo,
  contas: dados.full_contas, fornecedores: dados.comprar.map((f) => ({ fornecedor: f.fornecedor, urgencia: f.urgencia, prazo: f.prazo, unidades: f.unidades, valor: f.valor, principais: f.itens_destaque })),
  produzir: dados.produzir.map((x) => ({ sku: x.sku, nome: x.nome, curva: x.curva, sacos: x.sacos, urgencia: x.urgencia, sem_contagem: !x.confiavel, farinha_ok: x.farinha_ok, embalagem_ok: x.embalagem_ok })),
  envios_abertos: dados.envios_abertos }, null, 1));
console.log(feitos.join("\n"));
