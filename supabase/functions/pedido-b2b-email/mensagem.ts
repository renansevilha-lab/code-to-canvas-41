// Texto do e-mail do pedido B2B. Pedido novo pede a confirmação do cliente; confirmado ou enviado só manda a cópia.
import { brl, emFardo, num, subtotal, totalItens, type Pedido } from "./pdf.ts";

const LOGO = "https://dcdn-us.mitiendanube.com/stores/008/014/425/themes/common/logo-8604472925503378506-1790734321-26eab68018fbd81eda10d546c88574161790734322.png";
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const primeiro = (n: string) => { const p = (n ?? "").trim().split(/\s+/)[0] ?? ""; return /^[\p{L}'-]{2,20}$/u.test(p) ? p[0].toUpperCase() + p.slice(1).toLowerCase() : ""; };

export function mensagem(p: Pedido) {
  const novo = p.status === "novo";
  const oi = primeiro(p.nome) ? `Oi, ${primeiro(p.nome)}!` : "Oi, tudo bem?";
  const abre = novo
    ? "Recebemos o seu pedido pelo catálogo de atacado. Confira o resumo abaixo e o PDF em anexo."
    : "Seu pedido está confirmado. O resumo está abaixo e a cópia completa vai no PDF em anexo.";
  const pede = novo
    ? "Está tudo certo? Responda este e-mail com \"Confirmo\" e a gente segue com o seu pedido. Se quiser mudar algum item ou combinar pagamento e entrega, é só responder também."
    : "Ficou alguma dúvida? É só responder este e-mail.";
  const qtd = (i: Pedido["itens"][number]) => emFardo(i) ? `${num(i.qtd, 0)} ${Number(i.qtd) === 1 ? "fardo" : "fardos"} (${num(i.unidades, 0)} un)` : `${num(i.unidades, 0)} un`;
  const conds = [["Pagamento", p.pagamento], ["Frete", p.frete], ["Previsão de entrega", p.previsao]].map(([k, v]) => [k, v || "A combinar"]);
  const assunto = novo ? `Confira o seu pedido ${p.codigo} na Bumi` : `Pedido ${p.codigo} confirmado na Bumi`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(assunto)}</title></head>
<body style="margin:0;padding:0;background:#F1E5CA;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F1E5CA;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:2px solid #000000;border-radius:24px;font-family:Nunito,Arial,Helvetica,sans-serif;color:#000000;">
<tr><td align="center" style="padding:26px 24px 22px;background:#5BCAED;border-bottom:2px solid #000000;border-radius:22px 22px 0 0;"><img src="${LOGO}" width="170" alt="Bumi Pet Care" style="display:block;border:0;width:170px;max-width:170px;height:auto;"></td></tr>
<tr><td style="padding:30px 28px 6px;">
<p style="margin:0 0 14px;font-size:13px;font-weight:800;"><span style="background:#FFE000;padding:3px 10px;border:2px solid #000000;border-radius:999px;">Pedido ${esc(p.codigo)}</span></p>
<h1 style="margin:0 0 12px;font-size:26px;line-height:1.2;font-weight:900;">${esc(oi)}</h1>
<p style="margin:0;font-size:16px;line-height:1.55;">${esc(abre)}</p>
</td></tr>
<tr><td style="padding:20px 28px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:2px solid #000000;">
${p.itens.map((i) => `<tr><td style="padding:12px 0;border-bottom:1px solid #e3d6b8;font-size:15px;line-height:1.4;"><strong>${esc(i.nome)}</strong><br><span style="font-size:13px;color:#555555;">${esc(qtd(i))} &middot; ${brl(i.preco_un)} por unidade</span></td><td align="right" valign="top" style="padding:12px 0 12px 12px;border-bottom:1px solid #e3d6b8;font-size:15px;white-space:nowrap;"><strong>${brl(subtotal(i))}</strong></td></tr>`).join("\n")}
<tr><td style="padding:14px 0;font-size:17px;font-weight:900;">Total</td><td align="right" style="padding:14px 0;font-size:19px;font-weight:900;white-space:nowrap;">${brl(totalItens(p))}</td></tr>
</table></td></tr>
<tr><td style="padding:6px 28px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F1E5CA;border-radius:14px;"><tr><td style="padding:14px 18px;font-size:14px;line-height:1.7;">
${conds.map(([k, v]) => `<strong>${k}:</strong> ${esc(v)}`).join("<br>")}
</td></tr></table></td></tr>
<tr><td style="padding:22px 28px 30px;"><p style="margin:0 0 16px;font-size:16px;line-height:1.55;">${esc(pede)}</p>
<p style="margin:0;font-size:16px;line-height:1.55;">Um abraço,<br><strong>Equipe Bumi Pet Care</strong></p></td></tr>
<tr><td style="padding:16px 28px 22px;border-top:2px solid #000000;font-size:12px;line-height:1.5;color:#555555;">Você recebeu este e-mail porque fez um pedido em catalogo.bumipet.com.br.<br>ACZ Pet Artigos para Animais de Estimação Ltda &middot; CNPJ 37.393.638/0001-40</td></tr>
</table></td></tr></table></body></html>`;

  const texto = [oi, "", abre, "", ...p.itens.map((i) => `- ${i.nome}: ${qtd(i)}, ${brl(subtotal(i))}`), `Total: ${brl(totalItens(p))}`, "", ...conds.map(([k, v]) => `${k}: ${v}`), "", pede, "", "Um abraço,", "Equipe Bumi Pet Care"].join("\n");
  return { assunto, html, texto };
}
