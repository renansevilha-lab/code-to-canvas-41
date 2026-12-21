// Agente de Abastecimento: tipos do relatório (abast_gerar, docs/abastecimento.sql) e os dois PDFs, Fulfillment e
// Compras. Sem imports de propósito: a tela usa este arquivo e a tarefa do e-mail também
// (scripts/abastecimento-pdf.mjs, com node --experimental-strip-types). Só monta HTML; toda conta vem do banco.

export type AbCurva = "A" | "B" | "C";
export type AbUrgencia = "agora" | "semana" | "programar" | "ok" | "sem_venda";

export type AbItemCompra = {
  sku: string; nome: string; curva: AbCurva; estrela: boolean; estrategico: boolean; queda: boolean;
  venda_dia: number; galpao: number; confiavel: boolean; saldo_motivo: string | null; fulls: number; a_caminho: number;
  em_rascunho: number; cobertura_dias: number | null; alvo_dias: number; queremos_dias: number; queremos_proprio: boolean; falta: number; sugestao: number; multiplo: number;
  custo: number; valor: number; urgencia: AbUrgencia;
};
export type AbFornecedor = {
  fornecedor: string; prazo: number; itens_n: number; itens_destaque: number; unidades: number; valor: number; urgencia: AbUrgencia;
  ordens: { numero: string; situacao: string; previsto: string | null }[]; itens: AbItemCompra[];
};
export type AbProduzir = {
  sku: string; nome: string; curva: AbCurva; estrela: boolean; estrategico: boolean; queda: boolean; v90: number;
  venda_dia: number; galpao: number; confiavel: boolean; saldo_motivo: string | null; fonte: string | null; fulls: number;
  ordem_aberta: number; cobertura_dias: number | null; alvo_dias: number; queremos_dias: number; queremos_proprio: boolean; falta: number; sacos: number; urgencia: AbUrgencia;
  farinha: string | null; farinha_saldo_kg: number; farinha_precisa_kg: number; farinha_ok: boolean;
  farinha2: string | null; farinha2_saldo_kg: number | null; embalagem: string | null; embalagem_saldo: number; embalagem_ok: boolean;
};
export type AbMateria = {
  insumo_id: number; nome: string; tipo: string; unidade: string; saldo: number; saldo_origem: "contagem" | "registro";
  contado_em: string | null; contado_por: string | null; uso_dia: number; dura_dias: number | null; queremos_dias: number;
  queremos_proprio: boolean; prazo: number; falta: number; urgencia: AbUrgencia; produtos: { sku: string; nome: string; por_dia: number }[];
};
export type AbCobre = "ok" | "sim" | "parcial" | "nao" | "sem_contagem";
export type AbFull = {
  mk: string; empresa: string; shop_id: string; sku: string; produto: string; eh_kit: boolean; curva: AbCurva; estrela: boolean;
  estrategico: boolean; und_dia: number; u30: number; estoque_full: number; em_transito: number; envio_aberto: number;
  cobertura_dias: number | null; alvo_dias: number; prazo_envio_dias: number; necessidade: number; sugestao: number; galpao: number;
  venda_full: number | null; mc_full: number | null; mc_fora: number | null; nao_repor: boolean; origem: "produzir" | "comprar";
  fornecedor: string | null; cobre: AbCobre;
};
export type AbConta = { mk: string; empresa: string; linhas: number; curva_a: number; a_zerado: number; com_envio: number; unidades: number; galpao_nao_cobre: number; venda: number };
export type AbContar = { sku: string; nome: string; curva: AbCurva; estrela: boolean; estrategico: boolean; v90: number; fonte: string | null; saldo_sistema: number; motivo: string | null; fila: string; contagem_dias: number; ordem: number };
export type AbExcesso = { sku: string; nome: string; curva: AbCurva; galpao: number; venda_dia: number; dias: number; excesso_dias: number; valor_parado: number };
export type AbProdutoClasse = {
  sku: string; nome: string; curva: AbCurva; estrela: boolean; estrategico: boolean; queda: boolean; novo: boolean; v90: number; pct: number;
  v30: number; v30ant: number; posicao: number; fila: string; fornecedor: string | null; galpao: number; confiavel: boolean;
  cobertura_dias: number | null; urgencia: AbUrgencia;
};
export type AbPayload = {
  versao: number; dia: string; gerado_em: string;
  resumo: {
    curva_a: number; a_em_falta: number; destaque_em_falta: number; fornecedores_agora: number; comprar_valor: number; produzir_sacos: number;
    produzir_itens: number; full_a_zerado: number; full_unidades: number; full_nao_cobre: number; contar: number; contar_destaque: number;
  };
  regras: { classe: AbCurva; cobertura_galpao_dias: number; cobertura_full_dias: number; aviso: string; contagem_dias: number; excesso_dias: number }[];
  classes: { curvas: { curva: AbCurva; n: number; receita: number; pct: number; estrelas: number; estrategicos: number; em_queda: number }[]; atualizado_em: string; produtos: AbProdutoClasse[] };
  comprar: AbFornecedor[]; produzir: AbProduzir[]; full: AbFull[]; full_contas: AbConta[];
  materia?: AbMateria[]; materia_ordens?: { numero: string; fornecedor: string | null; situacao: string; previsto: string | null }[];
  envios_abertos: { mk: string; empresa: string; numero: string; status: string; total_unidades: number; data_envio_agendada: string | null }[];
  contar: AbContar[]; excesso: AbExcesso[];
};

export const NOME_MK: Record<string, string> = { mercadolivre: "Mercado Livre", amazon: "Amazon", shopee: "Shopee", tiktok: "TikTok" };
export const nomeConta = (mk: string, empresa: string) => `${NOME_MK[mk] ?? mk} · ${empresa.replace(" Pet", "").replace(" Store", "")}`;
export const ehDestaque = (x: { curva: AbCurva; estrela?: boolean; estrategico?: boolean }) => x.curva === "A" || !!x.estrela || !!x.estrategico;
export const ordemClasse = (x: { curva: AbCurva; estrela?: boolean; estrategico?: boolean }) => (ehDestaque(x) ? 0 : x.curva === "B" ? 1 : 2);

export const num = (v: number | null | undefined, casas = 0) =>
  v == null || Number.isNaN(Number(v)) ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
export const reais = (v: number | null | undefined) => (v == null ? "—" : `R$ ${num(v, Number(v) >= 1000 ? 0 : 2)}`);
export const dataCurta = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : "");

/** O que fazer com uma linha do Full, em uma frase. */
export function passoFull(x: AbFull): string {
  const dep = x.origem === "produzir" ? "depende de produção" : `depende de compra${x.fornecedor ? ` (${x.fornecedor})` : ""}`;
  if (x.nao_repor) return `Não repor: rende menos pelo Full (${num(x.mc_full, 1)}% contra ${num(x.mc_fora, 1)}% fora)`;
  if (x.cobre === "ok") return "Já tem envio a caminho ou aberto";
  if (x.cobre === "sim") return `Incluir ${num(x.sugestao)} no envio`;
  if (x.cobre === "parcial") return `Incluir ${num(x.sugestao)}. Faltam ${num(x.necessidade - x.sugestao)}: ${dep}`;
  if (x.cobre === "sem_contagem") return x.sugestao > 0 ? `Contar o galpão antes de incluir ${num(x.sugestao)}` : "Contar o galpão: sem contagem, o sistema não sabe o que há";
  return dep.charAt(0).toUpperCase() + dep.slice(1);
}
export const rotuloUrgencia: Record<AbUrgencia, string> = { agora: "Pedir agora", semana: "Esta semana", programar: "Programar", ok: "Em dia", sem_venda: "Sem venda" };

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
const chips = (x: { curva: AbCurva; estrela?: boolean; estrategico?: boolean; queda?: boolean }) =>
  `<span class="c c${x.curva}">${x.curva}</span>${x.estrela ? '<span class="c ce">Estrela</span>' : ""}${x.estrategico ? '<span class="c cs">Estratégico</span>' : ""}${x.queda ? '<span class="c cq">Em queda</span>' : ""}`;
const dura = (d: number | null) => (d == null ? "—" : `${num(d)} d`);

const CSS = `
@page{size:A4 landscape;margin:9mm 10mm}
*{box-sizing:border-box}
body{margin:0;font-family:"Segoe UI",system-ui,Arial,sans-serif;font-size:10.5px;line-height:1.4;color:#1d1b2a;-webkit-print-color-adjust:exact;print-color-adjust:exact}
h1{font-size:20px;margin:0;letter-spacing:-.01em}
h2{font-size:13.5px;margin:16px 0 4px;padding-top:8px;border-top:1.5px solid #1d1b2a;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline}
h2 small{font-size:10.5px;font-weight:400;color:#5d5972}
.sub{color:#5d5972;margin:2px 0 0}
.topo{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;border-bottom:2px solid #6e56cf;padding-bottom:8px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:10px 0 4px}
.kpi{border:1px solid #d9d6e6;border-radius:6px;padding:7px 10px}
.kpi b{display:block;font-size:19px;line-height:1.15}
.kpi span{color:#5d5972}
table{width:100%;border-collapse:collapse;margin-top:4px}
th{font-size:9px;text-transform:uppercase;letter-spacing:.04em;color:#5d5972;text-align:left;padding:4px 6px;border-bottom:1px solid #b9b4cf;white-space:nowrap}
td{padding:4px 6px;border-bottom:1px solid #e6e3f0;vertical-align:top}
tr{break-inside:avoid}
.d{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.sku{color:#5d5972;font-variant-numeric:tabular-nums}
.c{display:inline-block;font-size:8.5px;font-weight:700;border-radius:4px;padding:0 5px;margin-right:3px;line-height:1.7;white-space:nowrap}
.cA{background:#4a36a8;color:#fff}.cB{background:#8f7ee0;color:#fff}.cC{background:#ddd8f5;color:#1d1b2a}
.ce{border:1px solid #6e56cf;color:#4a36a8}.cs{border:1px dashed #8a85a3;color:#1d1b2a}.cq{background:#fbf1dc;color:#8f5a00}
.r{color:#b8322b;font-weight:600}.a{color:#8f5a00;font-weight:600}.g{color:#1c6f47;font-weight:600}
.nota{color:#5d5972;margin:4px 0 0}
.forte{font-weight:700}
footer{margin-top:14px;padding-top:6px;border-top:1px solid #d9d6e6;color:#5d5972;font-size:9.5px}
`;

function cabecalho(p: AbPayload, titulo: string, sub: string, kpis: [string, string][]) {
  const quando = new Date(p.gerado_em);
  const hora = Number.isNaN(quando.getTime()) ? "" : quando.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return `<div class="topo"><div><h1>${esc(titulo)}</h1><p class="sub">${esc(sub)}</p></div><div class="sub">Conta feita em ${esc(hora)}</div></div>
<div class="kpis">${kpis.map(([v, t]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(t)}</span></div>`).join("")}</div>`;
}

const rodape = (p: AbPayload) => {
  const r = Object.fromEntries(p.regras.map((x) => [x.classe, x]));
  return `<footer>Classe: curva A, B e C pelo peso na receita dos últimos 90 dias (A = 80%, B = mais 15%, C = o resto). Estrela = vendeu bem e cresceu 30% ou mais em 30 dias. Estratégico = marcado pela empresa (hoje, tudo o que fabricamos).
Cobertura que o agente busca no galpão: ${r.A?.cobertura_galpao_dias ?? 30} dias na curva A, ${r.B?.cobertura_galpao_dias ?? 30} na B e ${r.C?.cobertura_galpao_dias ?? 20} na C, mais o prazo de entrega. Os números são sugestão: nada foi pedido, produzido ou enviado.</footer>`;
};

function pdfFulfillment(p: AbPayload): string {
  const contas = [...p.full_contas].sort((a, b) => b.venda - a.venda);
  const blocos = contas.map((c) => {
    const linhas = p.full.filter((x) => x.mk === c.mk && x.empresa === c.empresa && x.cobre !== "ok")
      .sort((a, b) => ordemClasse(a) - ordemClasse(b) || (b.venda_full ?? 0) - (a.venda_full ?? 0));
    if (!linhas.length) return "";
    return `<section><h2>${esc(nomeConta(c.mk, c.empresa))} <small>${num(c.unidades)} unidades prontas para enviar em ${c.com_envio} anúncios · ${c.a_zerado} curva A zerados no CD · ${c.galpao_nao_cobre} que o galpão não cobre</small></h2>
<table><thead><tr><th>Produto</th><th>Classe</th><th class="d">Vende/dia</th><th class="d">No CD</th><th class="d">A caminho</th><th class="d">Dura</th><th class="d">Precisa</th><th class="d">Enviar</th><th class="d">Galpão</th><th>O que fazer</th></tr></thead><tbody>
${linhas.map((x) => `<tr><td><span class="sku">${esc(x.sku)}</span> ${esc(x.produto)}</td><td>${chips(x)}</td><td class="d">${num(x.und_dia, 1)}</td><td class="d ${x.estoque_full === 0 ? "r" : ""}">${num(x.estoque_full)}</td><td class="d">${num(x.em_transito + x.envio_aberto)}</td><td class="d">${dura(x.cobertura_dias)}</td><td class="d">${num(x.necessidade)}</td><td class="d forte">${x.nao_repor ? "—" : num(x.sugestao)}</td><td class="d ${x.cobre === "sem_contagem" ? "a" : ""}">${x.cobre === "sem_contagem" ? "sem contagem" : num(Math.max(x.galpao, 0))}</td><td class="${x.cobre === "sim" ? "g" : x.cobre === "nao" ? "r" : "a"}">${esc(passoFull(x))}</td></tr>`).join("")}
</tbody></table></section>`;
  }).join("");
  const envios = p.envios_abertos.length
    ? `<section><h2>Envios em aberto <small>o que já está sendo separado conta como "a caminho"</small></h2><table><thead><tr><th>Conta</th><th>Envio</th><th>Etapa</th><th class="d">Unidades</th><th>Coleta</th></tr></thead><tbody>
${p.envios_abertos.map((e) => `<tr><td>${esc(nomeConta(e.mk, e.empresa))}</td><td>${esc(e.numero)}</td><td>${esc(e.status.replace(/_/g, " "))}</td><td class="d">${num(e.total_unidades)}</td><td>${esc(dataCurta(e.data_envio_agendada)) || "sem data"}</td></tr>`).join("")}
</tbody></table></section>` : "";
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Abastecimento - Fulfillment - ${esc(dataCurta(p.dia))}</title><style>${CSS}</style></head><body>
${cabecalho(p, "Abastecimento · Fulfillment", `Reposição dos Fulls em ${dataCurta(p.dia)}, por conta, com a classe de cada anúncio`, [
    [num(p.resumo.full_a_zerado), "anúncios curva A zerados no CD e vendendo"],
    [num(p.resumo.full_unidades), "unidades que o galpão já pode enviar"],
    [num(p.resumo.full_nao_cobre), "anúncios que o galpão não cobre (vão para compra ou produção)"],
    [num(p.envios_abertos.length), "envios em aberto"],
  ])}
${envios}${blocos || '<p class="nota">Nenhum anúncio precisando de reposição hoje.</p>'}
${rodape(p)}
</body></html>`;
}

function pdfCompras(p: AbPayload): string {
  const fornecedores = p.comprar.map((f) => {
    const principais = f.itens.filter(ehDestaque).concat(f.itens.filter((i) => !ehDestaque(i) && i.curva === "B"));
    const c = f.itens.filter((i) => !ehDestaque(i) && i.curva === "C");
    const ordens = f.ordens.length
      ? f.ordens.map((o) => `${o.situacao === "orcamento" ? "rascunho" : "pedido a caminho"} ${o.numero}${o.previsto ? `, previsto ${dataCurta(o.previsto)}` : ""}`).join(" · ")
      : "nenhum pedido aberto";
    return `<section><h2>${esc(f.fornecedor)} <small>${esc(rotuloUrgencia[f.urgencia])} · entrega em ${f.prazo} dias · ${num(f.unidades)} unidades · ${reais(f.valor)} · ${esc(ordens)}</small></h2>
<table><thead><tr><th>Produto</th><th>Classe</th><th class="d">Vende/dia</th><th class="d">Galpão</th><th class="d">Nos Fulls</th><th class="d">A caminho</th><th class="d">Dura</th><th class="d">Pedir</th><th class="d">Valor</th></tr></thead><tbody>
${principais.map((i) => `<tr><td><span class="sku">${esc(i.sku)}</span> ${esc(i.nome)}</td><td>${chips(i)}</td><td class="d">${num(i.venda_dia, 1)}</td><td class="d ${i.confiavel ? "" : "a"}">${num(i.galpao)}${i.confiavel ? "" : " ?"}</td><td class="d">${num(i.fulls)}</td><td class="d">${num(i.a_caminho)}${i.em_rascunho > 0 ? ` <span class="sku">(+${num(i.em_rascunho)} em rascunho)</span>` : ""}</td><td class="d ${i.urgencia === "agora" ? "r" : i.urgencia === "semana" ? "a" : ""}">${dura(i.cobertura_dias)}</td><td class="d forte">${num(i.sugestao)}</td><td class="d">${reais(i.valor)}</td></tr>`).join("")}
${c.length ? `<tr><td colspan="7" class="sku">Mais ${c.length} produto${c.length === 1 ? "" : "s"} curva C para aproveitar o mesmo pedido (lista completa no sistema)</td><td class="d">${num(c.reduce((s, i) => s + i.sugestao, 0))}</td><td class="d">${reais(c.reduce((s, i) => s + i.valor, 0))}</td></tr>` : ""}
</tbody></table></section>`;
  }).join("");
  const produzir = p.produzir.length
    ? `<section><h2>Produzir <small>o que fabricamos · ${num(p.resumo.produzir_sacos)} sacos sugeridos em ${p.produzir.length} produtos</small></h2>
<table><thead><tr><th>Produto</th><th>Classe</th><th class="d">Vende/dia</th><th class="d">Galpão</th><th class="d">Nos Fulls</th><th class="d">Ordem aberta</th><th class="d">Dura</th><th class="d">Produzir</th><th>Farinha</th><th>Embalagem</th></tr></thead><tbody>
${p.produzir.map((x) => `<tr><td><span class="sku">${esc(x.sku)}</span> ${esc(x.nome)}</td><td>${chips(x)}</td><td class="d">${num(x.venda_dia, 1)}</td><td class="d ${x.confiavel ? "" : "a"}">${x.confiavel ? num(x.galpao) : "sem contagem"}</td><td class="d">${num(x.fulls)}</td><td class="d">${num(x.ordem_aberta)}</td><td class="d ${x.urgencia === "agora" ? "r" : x.urgencia === "semana" ? "a" : ""}">${dura(x.cobertura_dias)}</td><td class="d forte">${num(x.sacos)} sacos</td><td class="${x.farinha_ok ? "" : "r"}">${esc((x.farinha ?? "").replace("Farinha de mandioca ", ""))}: tem ${num(x.farinha_saldo_kg)} kg, precisa ${num(x.farinha_precisa_kg)}</td><td class="${x.embalagem_ok ? "" : "r"}">${esc(x.embalagem ?? "")}: ${num(x.embalagem_saldo)}</td></tr>`).join("")}
</tbody></table><p class="nota">Produto "sem contagem": o número de sacos supõe o galpão zerado. Conte o produto para o sistema acertar a quantidade. Farinha e embalagem são os saldos registrados na Produção.</p></section>` : "";
  const mp = p.materia ?? [];
  const materia = mp.length
    ? `<section><h2>Matéria-prima <small>farinha, sacos e etiquetas · ${mp.filter((m) => m.urgencia === "agora").length} acabam antes de chegar reposição</small></h2>
<table><thead><tr><th>Matéria-prima</th><th class="d">Saldo</th><th class="d">Usa por dia</th><th class="d">Dura</th><th class="d">Queremos</th><th class="d">Falta comprar</th><th>Usada em</th></tr></thead><tbody>
${mp.map((m) => `<tr><td>${esc(m.nome)}</td><td class="d ${m.saldo < 0 ? "r" : ""}">${num(m.saldo)} ${esc(m.unidade)}${m.saldo_origem === "contagem" ? "" : ' <span class="sku">(registro)</span>'}</td><td class="d">${num(m.uso_dia, 1)}</td><td class="d ${m.urgencia === "agora" ? "r" : m.urgencia === "semana" ? "a" : ""}">${dura(m.dura_dias)}</td><td class="d">${m.queremos_dias} d</td><td class="d forte">${m.falta > 0 ? `${num(m.falta)} ${esc(m.unidade)}` : "—"}</td><td class="sku">${esc(m.produtos.slice(0, 4).map((x) => x.sku).join(", "))}${m.produtos.length > 4 ? ` e mais ${m.produtos.length - 4}` : ""}</td></tr>`).join("")}
</tbody></table><p class="nota">Saldo "(registro)" = entradas menos consumo registrados na Produção, sem contagem. Saldo negativo quer dizer entrada que não foi registrada. "Falta comprar" cobre os dias que queremos mais ${mp[0]?.prazo ?? 15} dias de prazo de entrega.${(p.materia_ordens ?? []).length ? ` Pedidos de matéria-prima em aberto: ${(p.materia_ordens ?? []).map((o) => `${o.numero}${o.previsto ? `, previsto ${dataCurta(o.previsto)}` : ""}`).join(" · ")}.` : ""}</p></section>` : "";
  const contar = p.contar.length
    ? `<section><h2>Saldos para contar <small>${p.contar.length} produtos em que o sistema não confia no número</small></h2>
<table><thead><tr><th>Produto</th><th>Classe</th><th class="d">Saldo no sistema</th><th>Por quê</th><th>Contar a cada</th></tr></thead><tbody>
${p.contar.map((x) => `<tr><td><span class="sku">${esc(x.sku)}</span> ${esc(x.nome)}</td><td>${chips(x)}</td><td class="d">${num(x.saldo_sistema)}</td><td>${esc(x.motivo ?? "")}</td><td>${x.contagem_dias} dias</td></tr>`).join("")}
</tbody></table></section>` : "";
  const excesso = p.excesso.length
    ? `<section><h2>Excesso no galpão <small>acima da cobertura máxima da classe</small></h2>
<table><thead><tr><th>Produto</th><th>Classe</th><th class="d">Galpão</th><th class="d">Vende/dia</th><th class="d">Dura</th><th class="d">Parado acima do limite</th></tr></thead><tbody>
${p.excesso.map((x) => `<tr><td><span class="sku">${esc(x.sku)}</span> ${esc(x.nome)}</td><td>${chips(x)}</td><td class="d">${num(x.galpao)}</td><td class="d">${num(x.venda_dia, 1)}</td><td class="d">${num(x.dias)} d</td><td class="d">${reais(x.valor_parado)}</td></tr>`).join("")}
</tbody></table></section>` : "";
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Abastecimento - Compras - ${esc(dataCurta(p.dia))}</title><style>${CSS}</style></head><body>
${cabecalho(p, "Abastecimento · Compras e produção", `O que pedir e o que produzir em ${dataCurta(p.dia)}, por fornecedor, com a classe de cada produto`, [
    [num(p.resumo.fornecedores_agora), "fornecedores para pedir agora"],
    [reais(p.resumo.comprar_valor), "soma dos pedidos sugeridos"],
    [num(p.resumo.produzir_sacos), "sacos a produzir"],
    [num(p.resumo.contar_destaque), "produtos principais com saldo para contar"],
  ])}
${fornecedores || '<p class="nota">Nenhum pedido sugerido hoje.</p>'}${produzir}${materia}${contar}${excesso}
${rodape(p)}
</body></html>`;
}

/** HTML pronto para imprimir (A4 deitado). */
export function abastecimentoPdfHtml(p: AbPayload, qual: "fulfillment" | "compras"): string {
  return qual === "fulfillment" ? pdfFulfillment(p) : pdfCompras(p);
}
