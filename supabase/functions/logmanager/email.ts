// E-mails de entrega da loja Bumi (mesma identidade dos e-mails de pedido da loja). São avisos do pedido, não promoção:
// saem para quem comprou, sem usar a lista de marketing.
const LOGO = "https://dcdn-us.mitiendanube.com/stores/008/014/425/themes/common/logo-8604472925503378506-1790734321-26eab68018fbd81eda10d546c88574161790734322.png";
export type TipoEmail = "coletado" | "em_rota";
export type DadosEmail = { numero: string; nome: string; rastreio: string; endereco: string[] };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function montarEmail(tipo: TipoEmail, d: DadosEmail): { assunto: string; html: string; texto: string } {
  const oi = d.nome ? `${d.nome}, seu` : "Seu";
  const t = tipo === "coletado"
    ? {
      assunto: `Seu pedido #${d.numero} já está com a transportadora`,
      titulo: `${oi} pedido foi coletado!`,
      texto: "Ele já saiu da Bumi e está com a transportadora. Quando sair para entrega, a gente avisa por aqui.",
    }
    : {
      assunto: `Seu pedido #${d.numero} saiu para entrega`,
      titulo: `${oi} pedido saiu para entrega!`,
      texto: "Ele está a caminho deste endereço. Se puder, deixe alguém por perto para receber.",
    };
  const endereco = tipo === "em_rota" && d.endereco.length
    ? `<div style="font-size:14px;line-height:1.6;">${d.endereco.map(esc).join("<br>")}</div>` : "";
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(t.assunto)}</title></head>
<body style="margin:0;padding:0;background:#F1E5CA;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F1E5CA;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:2px solid #000000;border-radius:24px;border-collapse:separate;font-family:Nunito,Arial,Helvetica,sans-serif;color:#000000;">
<tr><td align="center" style="padding:26px 24px 22px;background:#5BCAED;border-bottom:2px solid #000000;border-radius:22px 22px 0 0;">
<a href="https://www.bumipet.com.br/" style="text-decoration:none;"><img src="${LOGO}" width="170" alt="Bumi Pet Care" style="display:block;border:0;width:170px;max-width:170px;height:auto;"></a>
</td></tr>
<tr><td style="padding:30px 32px 6px;">
<p style="margin:0 0 12px;font-size:13px;font-weight:800;letter-spacing:1px;text-transform:uppercase;"><span style="background:#FFE000;padding:3px 10px;border:2px solid #000000;border-radius:999px;">Pedido #${esc(d.numero)}</span></p>
<h1 style="margin:0 0 12px;font-size:28px;line-height:1.15;font-weight:900;">${esc(t.titulo)}</h1>
<p style="margin:0 0 12px;font-size:16px;line-height:1.55;">${esc(t.texto)}</p>
${endereco}
</td></tr>
${d.rastreio ? `<tr><td align="center" style="padding:20px 32px 4px;">
<a style="display:inline-block;background:#000000;color:#F1E5CA;font-weight:900;font-size:16px;text-decoration:none;padding:14px 28px;border-radius:999px;" href="${esc(d.rastreio)}">Acompanhar a entrega</a>
</td></tr>` : ""}
<tr><td style="padding:24px 32px 28px;font-size:14px;line-height:1.55;">
Ficou alguma dúvida? <a href="https://www.bumipet.com.br/contato/" style="color:#004EF8;font-weight:800;">Fale com a gente</a>.<br><br>
Com carinho,<br><strong>Equipe Bumi Pet Care</strong>
</td></tr>
<tr><td align="center" style="padding:16px 24px;background:#000000;color:#F1E5CA;font-size:12px;line-height:1.5;border-radius:0 0 22px 22px;">
<a href="https://www.bumipet.com.br/" style="color:#FFE000;font-weight:800;text-decoration:none;">bumipet.com.br</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
  const texto = [`Pedido #${d.numero}`, "", t.titulo, t.texto, ...(tipo === "em_rota" ? d.endereco : []), "", d.rastreio ? `Acompanhar a entrega: ${d.rastreio}` : "", "", "Equipe Bumi Pet Care", "https://www.bumipet.com.br/"].join("\n");
  return { assunto: t.assunto, html, texto };
}
