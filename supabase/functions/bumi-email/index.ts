// ============================================================================
// Edge Function: bumi-email v6 (28/dez/2026, pedido do dono) — e-mail marketing da loja Bumi pelo Resend.
//   Tela: /email-marketing. Banco: docs/bumi-email.sql. Promoção só para quem está na view_b2c_email_marketing.
//
// Com LOGIN (POST JSON {modulo, ...}); módulo financeiro, e só administrador (todos) no enviar:
//   painel                         campanhas + quantos recebem; traz do Resend quem se descadastrou e a situação dos envios
//   previa   {conteudo}            só monta o e-mail, não grava
//   salvar   {slug?, nome, conteudo}   cria ou altera (campanha já enviada não muda)
//   duplicar {slug}   excluir {slug}   excluir só o que nunca foi ao Resend
//   teste    {slug}                manda SÓ para o e-mail de quem está logado, com [TESTE] no assunto
//   atividade                      últimos e-mails individuais e o que o Resend diz de cada um (entregue, aberto, clicado)
//   destinatarios                  quem vai receber agora (nome e e-mail)
//   enviar   {slug, esperado}      dispara para a lista; "esperado" = quantidade que a pessoa viu ao confirmar
//   ligar    {slug, ligar}         liga ou desliga um e-mail automático (só administrador)
//
// AUTOMÁTICOS (v3): linha de bumi_email_campanhas com gatilho. O banco põe na bumi_email_fila quem disparou o gatilho
// (só com o e-mail ligado) e o cron chama ?fila=1, que manda um por um. b2b_cadastro = cadastro novo no catálogo de atacado:
// é a resposta a quem acabou de se cadastrar, uma vez por e-mail; não é promoção e não usa a lista da loja.
//   ?fila=1 não recebe nada de fora: destinatário e texto saem do banco. A chave de idempotência (24 h) impede envio dobrado.
//
// Sem login, só com pedido de uso único gravado no banco (bumi_email_pedidos, vale 10 minutos), para manutenção:
//   ?pedido=<id>, modos conferir | gravar | teste (só para o dono) | arte. NUNCA envia para clientes.
//
// Envio: enviando_em é gravado ANTES de falar com o Resend. Recusa clara solta a campanha; sem resposta, ela fica em
// "conferir" e nunca é repetida sozinha: o painel lê a situação real no Resend.
// Secret: RESEND_API_KEY com acesso total (contatos e campanhas não funcionam com chave só de envio).
// ============================================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const URL_SB = Deno.env.get("SUPABASE_URL")!;
const REMETENTE = "Bumi Pet Care <oi@envios.bumipet.com.br>";
const SEGMENTO = "Bumi - aceitaram receber";
const DONO = "b44568dc-4af6-4ec9-9393-e8f0c28d636d"; // login do Renan: recebe as respostas dos clientes
const DESCADASTRO = "{{{RESEND_UNSUBSCRIBE_URL}}}";
const SEM_NOME = "cliente"; // vai no lugar de {nome} para quem não informou o nome
const LOJA = "https://www.bumipet.com.br/";
const LOGO = "https://dcdn-us.mitiendanube.com/stores/008/014/425/themes/common/logo-8604472925503378506-1790734321-26eab68018fbd81eda10d546c88574161790734322.png";
const ARTES: Record<string, { cor: string; alt: string }> = {
  cachorro: { cor: "#FF8EED", alt: "Rotina descomplicada: o cachorro da Bumi fazendo joinha" },
  gato: { cor: "#5BCAED", alt: "Rotina descomplicada: o gato da Bumi" },
};
const ARTE_ANTIGA: Record<string, string> = { tamojunto: "cachorro", miau: "gato" }; // nomes até 29/dez/2026
// e-mails automáticos: o que muda no rodapé conforme quem recebe
const GATILHOS: Record<string, { motivo: string; link: string; rotulo: string }> = {
  b2b_cadastro: { motivo: "Você recebeu este e-mail porque se cadastrou no catálogo de atacado da Bumi.", link: "https://catalogo.bumipet.com.br/", rotulo: "catalogo.bumipet.com.br" },
  // cashback da 1ª compra (30/dez/2026): quem entra na fila e com qual cupom é decidido no banco (docs/bumi-cashback.sql)
  cashback_compra: { motivo: "Você recebeu este e-mail porque comprou na loja da Bumi. Para não receber outros, responda a esta mensagem pedindo para sair.", link: LOJA, rotulo: "bumipet.com.br" },
};
// cashback: {valor}, {cupom} e {validade} vêm da linha da fila; aqui, o exemplo da prévia e do teste
const EXEMPLO: Record<string, string> = { valor: "R$ 4,70", cupom: "VOLTA0EXEMPLO", validade: "30/01/2027" };
const FILA_POR_HORA = 40; // o cadastro do catálogo é aberto: segura uma enxurrada de robô
const CORES = ["#FFE000", "#5BCAED", "#26BE67"];

const db = createClient(URL_SB, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));
class Aviso extends Error {} // mensagem feita para aparecer na tela

// ---------------------------------------------------------------- montagem do e-mail
type Conteudo = {
  assunto: string; previa: string; arte: string; titulo: string; texto: string;
  pontos_titulo: string; pontos: { titulo: string; texto: string }[]; fecho: string; botao_texto: string; botao_link: string;
};
const limpo = (v: unknown, max: number) => String(v ?? "").replace(/\r/g, "").trim().slice(0, max);

function lerConteudo(v: unknown): Conteudo {
  const o = (v ?? {}) as Record<string, unknown>;
  const arte = ARTE_ANTIGA[String(o.arte)] ?? String(o.arte);
  const pontos = (Array.isArray(o.pontos) ? o.pontos : []).slice(0, 3)
    .map((p) => ({ titulo: limpo(p?.titulo, 80), texto: limpo(p?.texto, 300) })).filter((p) => p.titulo || p.texto);
  const c = {
    assunto: limpo(o.assunto, 120).replace(/\n/g, " "), previa: limpo(o.previa, 160).replace(/\n/g, " "), arte: ARTES[arte] ? arte : "",
    titulo: limpo(o.titulo, 120), texto: limpo(o.texto, 4000), pontos_titulo: limpo(o.pontos_titulo, 80), pontos,
    fecho: limpo(o.fecho, 1000), botao_texto: limpo(o.botao_texto, 40), botao_link: limpo(o.botao_link, 400),
  };
  // {{ }} é a linguagem de campos do Resend: não pode vir do texto digitado
  if (/\{\{|\}\}/.test(JSON.stringify([c.assunto, c.previa, c.titulo, c.texto, c.pontos_titulo, c.fecho, c.botao_texto, ...pontos.flatMap((p) => [p.titulo, p.texto])]))) {
    throw new Aviso("Use {nome} com uma chave só; {{ }} não é aceito.");
  }
  // o Resend não documenta campos do contato no assunto: sairia "{{{…}}}" para o cliente
  if (/\{nome\}/.test(c.assunto + c.previa)) throw new Aviso("{nome} só funciona dentro do e-mail, não no assunto nem na prévia.");
  if (c.botao_link && !/^https:\/\/[^\s"'<>]+$/.test(c.botao_link)) throw new Aviso("O link do botão precisa começar com https://.");
  return c;
}
function exigirCompleto(c: Conteudo) {
  const falta = [["o assunto", c.assunto], ["o título", c.titulo], ["o texto", c.texto]].filter(([, v]) => !v).map(([k]) => k);
  if (c.botao_texto && !c.botao_link) falta.push("o link do botão");
  if (falta.length) throw new Aviso(`Falta preencher ${falta.join(" e ")}.`);
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const rico = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");
const comNome = (s: string) => s.replaceAll("{nome}", `{{{contact.first_name|${SEM_NOME}}}}`);
const paragrafos = (s: string) => s.split(/\n\s*\n/).filter((p) => p.trim())
  .map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.6;">${rico(p.trim())}</p>`).join("\n");
function comUtm(link: string, slug: string) {
  const u = new URL(link);
  if (/(^|\.)bumipet\.com\.br$/.test(u.hostname)) {
    u.searchParams.set("utm_source", "resend"); u.searchParams.set("utm_medium", "email"); u.searchParams.set("utm_campaign", slug);
  }
  return esc(u.toString());
}

function montar(c: Conteudo, slug: string, gatilho?: string | null) {
  const F = "font-family:Nunito,Arial,Helvetica,sans-serif;color:#000000;";
  const arte = ARTES[c.arte];
  const auto = gatilho ? GATILHOS[gatilho] : undefined;
  const inicio = comUtm(auto?.link ?? LOJA, slug);
  const pontos = c.pontos.map((p, i) => `<tr><td style="padding:0 0 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${CORES[i % CORES.length]};border:2px solid #000000;border-radius:18px;${F}">
<tr><td style="padding:16px 20px;">${p.titulo ? `<p style="margin:0 0 4px;font-size:18px;line-height:1.25;font-weight:900;">${rico(p.titulo)}</p>` : ""}${p.texto ? `<p style="margin:0;font-size:15px;line-height:1.5;">${rico(p.texto)}</p>` : ""}</td></tr></table>
</td></tr>`).join("\n");
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.assunto)}</title>
<style>@media (max-width:560px){.lado{padding-left:20px!important;padding-right:20px!important}.tit{font-size:28px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#F1E5CA;">
${c.previa ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(c.previa)}</div>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F1E5CA;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:2px solid #000000;border-radius:24px;border-collapse:separate;overflow:hidden;${F}">
<tr><td align="center" style="padding:20px 24px ${arte ? "10px" : "18px"};background:${arte?.cor ?? "#5BCAED"};border-radius:22px 22px 0 0;${arte ? "" : "border-bottom:2px solid #000000;"}">
<a href="${inicio}" style="text-decoration:none;"><img src="${LOGO}" width="140" alt="Bumi Pet Care" style="display:block;border:0;width:140px;max-width:140px;height:auto;"></a>
</td></tr>
${arte ? `<tr><td style="padding:0;background:${arte.cor};border-bottom:2px solid #000000;font-size:0;line-height:0;"><img src="${URL_SB}/storage/v1/object/public/bumi-email/${c.arte}.png" width="596" alt="${arte.alt}" style="display:block;border:0;width:100%;height:auto;font:900 18px Arial,sans-serif;color:#000000;"></td></tr>` : ""}
<tr><td class="lado" style="padding:30px 36px 8px;">
<h1 class="tit" style="margin:0 0 16px;font-size:32px;line-height:1.12;font-weight:900;">${rico(c.titulo)}</h1>
${paragrafos(c.texto)}
</td></tr>
${c.pontos.length ? `<tr><td class="lado" style="padding:10px 36px 6px;">
${c.pontos_titulo ? `<h2 style="margin:0 0 14px;font-size:21px;line-height:1.2;font-weight:900;">${rico(c.pontos_titulo)}</h2>` : ""}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${pontos}
</table>
</td></tr>` : ""}
${c.fecho ? `<tr><td class="lado" style="padding:10px 36px 0;">${paragrafos(c.fecho)}</td></tr>` : ""}
${c.botao_texto && c.botao_link ? `<tr><td align="center" style="padding:10px 32px 8px;">
<a href="${comUtm(c.botao_link, slug)}" style="display:inline-block;background:#000000;color:#F1E5CA;font-weight:900;font-size:16px;text-decoration:none;padding:14px 30px;border-radius:999px;">${esc(c.botao_texto)}</a>
</td></tr>` : ""}
<tr><td class="lado" style="padding:18px 36px 28px;font-size:15px;line-height:1.55;">Um abraço,<br><strong>Equipe Bumi Pet Care</strong></td></tr>
<tr><td align="center" style="padding:18px 24px;background:#000000;color:#F1E5CA;font-size:12px;line-height:1.7;border-radius:0 0 20px 20px;">
<a href="${inicio}" style="color:#FFE000;font-weight:800;text-decoration:none;">${auto?.rotulo ?? "bumipet.com.br"}</a> &nbsp;·&nbsp; <a href="https://www.instagram.com/bumi_pet/" style="color:#FFE000;font-weight:800;text-decoration:none;">@bumi_pet</a><br>
${auto ? auto.motivo : `Você recebeu este e-mail porque se cadastrou para receber novidades da Bumi.<br>
<a href="${DESCADASTRO}" style="color:#F1E5CA;text-decoration:underline;">Não quero mais receber</a>`}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
  return comNome(html);
}
/** Troca os campos do Resend para mostrar ou testar fora de uma campanha. */
const preencher = (s: string, nome: string) => s.replace(/\{\{\{contact\.first_name\|[^}]*\}\}\}/g, nome).replaceAll(DESCADASTRO, LOJA);

/** {valor}, {cupom} e {validade}; dentro de link a chave vem codificada. */
const comCampos = (s: string, campos: Record<string, unknown>) =>
  s.replace(/(?:\{|%7B)(valor|cupom|validade)(?:\}|%7D)/gi, (t, k) => campos[k] ? esc(String(campos[k])) : t);
const faltaCampo = (s: string) => /(?:\{|%7B)(valor|cupom|validade)(?:\}|%7D)/i.test(s);

// ---------------------------------------------------------------- Resend
class ErroResend extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}
// limite do Resend: 10 chamadas por segundo
async function resend(metodo: string, caminho: string, corpo?: unknown, extra: Record<string, string> = {}) {
  for (let t = 0; ; t++) {
    const r = await fetch("https://api.resend.com" + caminho, {
      method: metodo,
      headers: { Authorization: `Bearer ${(Deno.env.get("RESEND_API_KEY") ?? "").trim()}`, "Content-Type": "application/json", ...extra },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    if (r.status === 429 && t < 3) { await espera(1500 * (t + 1)); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ErroResend(r.status, `Resend ${r.status} em ${metodo} ${caminho.split("?")[0]}: ${j?.name ?? ""} ${j?.message ?? ""}`.slice(0, 300));
    await espera(120);
    return j;
  }
}
async function listar(caminho: string) {
  const todos: Record<string, any>[] = [];
  let depois = "";
  for (;;) {
    const j = await resend("GET", `${caminho}${caminho.includes("?") ? "&" : "?"}limit=100${depois ? `&after=${depois}` : ""}`);
    todos.push(...(j.data ?? []));
    if (!j.has_more || !j.data?.length) return todos;
    depois = j.data[j.data.length - 1].id;
  }
}

// ---------------------------------------------------------------- lista e campanhas
async function emailDoDono() {
  const { data, error } = await db.auth.admin.getUserById(DONO);
  if (error || !data.user?.email) throw new Error("não achei o e-mail do dono da conta");
  return data.user.email;
}
async function campanha(slug: unknown) {
  const { data, error } = await db.from("bumi_email_campanhas").select("*").eq("slug", String(slug ?? "")).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Aviso("Campanha não encontrada.");
  return data;
}
type Cliente = { id: string; nome: string | null; email: string };
async function aceitaram(): Promise<Cliente[]> {
  const todos: Cliente[] = [];
  for (let de = 0; ; de += 1000) { // o PostgREST corta em 1.000 linhas
    const { data, error } = await db.from("view_b2c_email_marketing").select("id,nome,email").order("id").range(de, de + 999);
    if (error) throw new Error(error.message);
    todos.push(...(data ?? []).filter((c) => c.email).map((c) => ({ ...c, email: String(c.email).trim().toLowerCase() })));
    if ((data?.length ?? 0) < 1000) return todos;
  }
}
// Só o primeiro nome, e só se parecer nome (cadastro da newsletter costuma vir sem nome ou com o e-mail).
function primeiroNome(nome: string | null) {
  const n = (nome ?? "").trim().split(/\s+/)[0] ?? "";
  if (!/^[\p{L}'-]{2,20}$/u.test(n)) return undefined;
  return n[0].toUpperCase() + n.slice(1).toLowerCase();
}
// Quem se descadastrou no Resend sai também da nossa base. Nunca o contrário: ninguém é recadastrado aqui.
async function trazerDescadastros(gravar: boolean) {
  const contatos = await listar("/contacts");
  const fora = contatos.filter((c) => c.unsubscribed).map((c) => String(c.email).toLowerCase());
  if (gravar) {
    for (let i = 0; i < fora.length; i += 100) {
      const { error } = await db.from("b2c_clientes").update({ email_descadastrado_em: new Date().toISOString() })
        .in("email", fora.slice(i, i + 100)).is("email_descadastrado_em", null);
      if (error) throw new Error(error.message);
    }
  }
  return { contatos, fora: new Set(fora) };
}
// O que o Resend diz de cada campanha ainda não confirmada como enviada. Envio interrompido há mais de 10 minutos que
// comprovadamente não saiu (sem campanha no Resend, ou ainda rascunho lá) volta a ficar livre.
async function atualizarSituacao() {
  const { data, error } = await db.from("bumi_email_campanhas").select("slug,broadcast_id,enviando_em").not("enviando_em", "is", null).is("enviado_em", null);
  if (error) throw new Error(error.message);
  for (const c of data ?? []) {
    const antigo = Date.parse(c.enviando_em) < Date.now() - 600000;
    const b = c.broadcast_id ? await resend("GET", `/broadcasts/${c.broadcast_id}`) : { status: "draft" };
    if (b.status === "sent" || b.status === "queued") {
      await db.from("bumi_email_campanhas").update({ enviado_em: b.sent_at ?? c.enviando_em }).eq("slug", c.slug).is("enviado_em", null);
    } else if (b.status === "draft" && antigo) {
      await db.from("bumi_email_campanhas").update({ enviando_em: null, enviado_por: null }).eq("slug", c.slug).eq("enviando_em", c.enviando_em).is("enviado_em", null);
    }
  }
}

async function painel() {
  let aviso: string | null = null;
  try { await trazerDescadastros(true); await atualizarSituacao(); }
  catch (e) { console.error(e); aviso = "Não consegui falar com o Resend agora. Os descadastros podem estar desatualizados."; }
  const [lista, camp, total, fila] = await Promise.all([
    aceitaram(),
    db.from("bumi_email_campanhas").select("slug,nome,assunto,conteudo,criado_em,atualizado_em,enviando_em,enviado_em,enviados,enviado_por,broadcast_id,gatilho,ligado_em").order("criado_em", { ascending: false }).limit(200),
    db.from("b2c_clientes").select("id", { count: "exact", head: true }),
    db.from("bumi_email_fila_resumo").select("gatilho,enviados,na_fila,com_erro,ultimo_envio"),
  ]);
  if (camp.error) throw new Error(camp.error.message);
  if (fila.error) throw new Error(fila.error.message);
  const campanhas = (camp.data ?? []).map(({ broadcast_id, enviando_em, ...c }) => ({
    ...c, ...(c.gatilho ? { fila: (fila.data ?? []).find((f) => f.gatilho === c.gatilho) ?? null } : {}),
    situacao: c.gatilho ? (c.ligado_em ? "ligada" : "desligada") : c.enviado_em ? "enviada" : enviando_em ? "conferir" : "rascunho", no_resend: !!broadcast_id,
  }));
  return { ok: true, aviso, recebem: lista.length, com_nome: lista.filter((c) => primeiroNome(c.nome)).length, clientes: total.count ?? 0, sem_nome_texto: SEM_NOME, campanhas };
}

async function salvar(corpo: Record<string, unknown>) {
  const nome = limpo(corpo.nome, 80);
  if (!nome) throw new Aviso("Dê um nome para a campanha.");
  const c = lerConteudo(corpo.conteudo);
  let slug = String(corpo.slug ?? "");
  if (slug) {
    const { gatilho, ligado_em } = await campanha(slug);
    if (gatilho === "cashback_compra") for (const k of Object.keys(EXEMPLO)) if (!JSON.stringify(c).includes(`{${k}}`)) throw new Aviso(`O e-mail do cashback precisa ter {${k}} no texto.`);
    if (ligado_em) exigirCompleto(c); // está saindo sozinho: não pode ficar pela metade
    const { data, error } = await db.from("bumi_email_campanhas")
      .update({ nome, assunto: c.assunto, conteudo: c, html: montar(c, slug, gatilho), atualizado_em: new Date().toISOString() })
      .eq("slug", slug).is("enviando_em", null).is("broadcast_id", null).select("slug");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Aviso("Esta campanha já foi para o envio e não pode mudar. Duplique para fazer outra.");
    return { ok: true, slug };
  }
  const base = nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "campanha";
  slug = `${base}-${crypto.randomUUID().slice(0, 4)}`;
  const { error } = await db.from("bumi_email_campanhas").insert({ slug, nome, assunto: c.assunto, conteudo: c, html: montar(c, slug) });
  if (error) throw new Error(error.message);
  return { ok: true, slug };
}

async function mandarTeste(slug: unknown, para: string, nome: string, chave: string) {
  const c = await campanha(slug);
  exigirCompleto(lerConteudo(c.conteudo));
  const r = await resend("POST", "/emails", {
    from: REMETENTE, to: para, reply_to: await emailDoDono(), subject: `[TESTE] ${c.gatilho === "cashback_compra" ? comCampos(c.assunto, EXEMPLO) : c.assunto}`,
    html: preencher(c.gatilho === "cashback_compra" ? comCampos(c.html, EXEMPLO) : c.html, nome),
  }, { "Idempotency-Key": `teste-${chave}` });
  return { ok: true, id: r.id };
}

// Deixa no segmento do Resend exatamente quem pode receber.
async function prepararLista() {
  const { contatos, fora } = await trazerDescadastros(true);
  const lista = (await aceitaram()).filter((x) => !fora.has(x.email));
  const permitido = new Set(lista.map((x) => x.email));
  const seg = (await listar("/segments")).find((s) => s.name === SEGMENTO) ?? await resend("POST", "/segments", { name: SEGMENTO });
  const noSegmento = await listar(`/contacts?segment_id=${seg.id}`);
  const jaEsta = new Set(noSegmento.map((x) => String(x.email).toLowerCase()));
  const existe = new Map(contatos.map((x) => [String(x.email).toLowerCase(), x.id]));
  // está no segmento, mas não pode mais receber: sai dele (sem marcar descadastro, que é decisão do cliente)
  for (const x of noSegmento) {
    if (!x.unsubscribed && !permitido.has(String(x.email).toLowerCase())) await resend("DELETE", `/contacts/${x.id}/segments/${seg.id}`);
  }
  for (const x of lista) {
    if (jaEsta.has(x.email)) continue;
    // contato que já existe só entra no segmento: não é recriado, para não mexer no descadastro
    if (existe.has(x.email)) await resend("POST", `/contacts/${existe.get(x.email)}/segments/${seg.id}`);
    else await resend("POST", "/contacts", { email: x.email, first_name: primeiroNome(x.nome), segments: [{ id: seg.id }] });
  }
  const final = (await listar(`/contacts?segment_id=${seg.id}`)).filter((x) => !x.unsubscribed).map((x) => String(x.email).toLowerCase());
  if (final.some((e) => !permitido.has(e))) throw new Aviso("Há contato sem autorização na lista do Resend. Nada foi enviado.");
  if (final.length !== permitido.size) throw new Aviso(`O Resend ficou com ${final.length} de ${permitido.size} contatos. Nada foi enviado; tente de novo em um minuto.`);
  return { segmento: seg.id as string, total: final.length };
}

async function enviar(slug: unknown, esperado: unknown, quem: string) {
  const c = await campanha(slug);
  exigirCompleto(lerConteudo(c.conteudo));
  if (c.gatilho) throw new Aviso("Este e-mail é automático: ele sai sozinho, não por aqui.");
  if (!c.html.includes(DESCADASTRO)) throw new Error("campanha sem link de descadastro");
  const agora = await aceitaram();
  if (!agora.length) throw new Aviso("Ninguém na lista aceitou receber.");
  if (agora.length !== Number(esperado)) throw new Aviso(`A lista mudou: agora são ${agora.length}. Confira e confirme de novo.`);
  const { data: trava, error } = await db.from("bumi_email_campanhas").update({ enviando_em: new Date().toISOString(), enviado_por: quem })
    .eq("slug", c.slug).is("enviando_em", null).is("enviado_em", null).select("slug");
  if (error) throw new Error(error.message);
  if (!trava?.length) throw new Aviso("Esta campanha já foi enviada ou está sendo enviada.");

  let broadcast = c.broadcast_id as string | null;
  // nada saiu: apaga o rascunho do Resend (para o texto poder mudar) e libera a campanha
  const soltar = async () => {
    let some = !broadcast;
    if (broadcast) try { await resend("DELETE", `/broadcasts/${broadcast}`); some = true; } catch (e) { console.error(e); }
    await db.from("bumi_email_campanhas").update({ enviando_em: null, enviado_por: null, ...(some ? { broadcast_id: null } : {}) }).eq("slug", c.slug);
  };
  let total = 0;
  try { // até aqui nada saiu: qualquer erro solta a campanha
    const l = await prepararLista();
    total = l.total;
    if (total !== Number(esperado)) throw new Aviso(`Depois de tirar quem se descadastrou, a lista ficou com ${total}. Confira e confirme de novo.`);
    if (!broadcast) {
      const b = await resend("POST", "/broadcasts", {
        segment_id: l.segmento, from: REMETENTE, reply_to: await emailDoDono(), subject: c.assunto, name: c.nome, html: c.html, send: false,
      });
      broadcast = b.id;
      const g = await db.from("bumi_email_campanhas").update({ broadcast_id: broadcast }).eq("slug", c.slug);
      if (g.error) throw new Error(g.error.message);
    }
  } catch (e) { await soltar(); throw e; }

  try { await resend("POST", `/broadcasts/${broadcast}/send`, {}); }
  catch (e) {
    if (e instanceof ErroResend && e.status >= 400 && e.status < 500) { await soltar(); throw new Aviso(`O Resend recusou o envio: ${e.message}`); }
    console.error(e);
    throw new Aviso("O Resend não confirmou o envio. Não envie de novo: atualize a tela em alguns minutos para ver a situação.");
  }
  await db.from("bumi_email_campanhas").update({ enviado_em: new Date().toISOString(), enviados: total }).eq("slug", c.slug);
  return { ok: true, enviados: total };
}

// ---------------------------------------------------------------- automáticos
async function ligar(slug: unknown, sim: boolean) {
  const c = await campanha(slug);
  if (!c.gatilho) throw new Aviso("Esta campanha não é automática.");
  if (sim) exigirCompleto(lerConteudo(c.conteudo));
  const { error } = await db.from("bumi_email_campanhas").update({ ligado_em: sim ? new Date().toISOString() : null }).eq("slug", c.slug);
  if (error) throw new Error(error.message);
  return { ok: true };
}
async function rodarFila() {
  const hora = new Date(Date.now() - 3600000).toISOString();
  const { count, error: e1 } = await db.from("bumi_email_fila").select("id", { count: "exact", head: true }).gte("enviado_em", hora);
  if (e1) throw new Error(e1.message);
  const vaga = Math.min(10, FILA_POR_HORA - (count ?? 0));
  if (vaga <= 0) { console.error("fila: limite por hora"); return { ok: true, enviados: 0 }; }
  // depois de 20 h a chave de idempotência do Resend está perto de vencer: não tenta mais
  const { data: fila, error } = await db.from("bumi_email_fila").select("*").is("enviado_em", null).is("desistiu_em", null).lt("tentativas", 6)
    .lte("proxima_em", new Date().toISOString()).gt("criado_em", new Date(Date.now() - 72000000).toISOString()).order("criado_em").limit(vaga);
  if (error) throw new Error(error.message);
  let enviados = 0;
  for (const f of fila ?? []) {
    const { data: c } = await db.from("bumi_email_campanhas").select("assunto,html,ligado_em").eq("gatilho", f.gatilho).maybeSingle();
    if (!c?.ligado_em) continue;
    const { data: saiu } = await db.from("b2b_clientes").select("id").ilike("email", f.email.replace(/([%_\\])/g, "\\$1")).not("email_descadastrado_em", "is", null).limit(1);
    if (saiu?.length) { await db.from("bumi_email_fila").update({ desistiu_em: new Date().toISOString(), erro: "pediu para não receber e-mails" }).eq("id", f.id); continue; }
    if (f.gatilho === "cashback_compra") {
      const { data: fora } = await db.from("b2c_clientes").select("id").ilike("email", f.email.replace(/([%_\\])/g, "\\$1")).not("email_descadastrado_em", "is", null).limit(1);
      if (fora?.length) { await db.from("bumi_email_fila").update({ desistiu_em: new Date().toISOString(), erro: "pediu para não receber e-mails" }).eq("id", f.id); continue; }
    }
    const campos = (f.campos ?? {}) as Record<string, unknown>, assunto = comCampos(c.assunto, campos), html = comCampos(c.html, campos);
    if (f.gatilho === "cashback_compra" && (!f.campos || faltaCampo(assunto + html))) {
      await db.from("bumi_email_fila").update({ desistiu_em: new Date().toISOString(), erro: "faltou o valor, o cupom ou a validade" }).eq("id", f.id); continue;
    }
    // conta a tentativa antes (a próxima fica para 5, 10, 20… min depois); se outra chamada pegou a mesma linha, esta desiste
    const { data: minha } = await db.from("bumi_email_fila").update({ tentativas: f.tentativas + 1, proxima_em: new Date(Date.now() + 300000 * 2 ** f.tentativas).toISOString() }).eq("id", f.id).eq("tentativas", f.tentativas).is("enviado_em", null).select("id");
    if (!minha?.length) continue;
    try {
      const r = await resend("POST", "/emails", {
        from: REMETENTE, to: f.email, reply_to: await emailDoDono(), subject: assunto, html: preencher(html, primeiroNome(f.nome) ?? SEM_NOME),
      }, { "Idempotency-Key": `auto-${f.id}` });
      await db.from("bumi_email_fila").update({ enviado_em: new Date().toISOString(), resend_id: r.id, erro: null }).eq("id", f.id);
      enviados++;
    } catch (e) {
      console.error("fila", f.id, e);
      // endereço recusado não melhora tentando de novo
      const fim = e instanceof ErroResend && e.status === 422;
      await db.from("bumi_email_fila").update({ erro: (e as Error).message.slice(0, 300), ...(fim ? { desistiu_em: new Date().toISOString() } : {}) }).eq("id", f.id);
    }
  }
  return { ok: true, enviados };
}

// ---------------------------------------------------------------- aberturas e cliques
// O Resend guarda só o último acontecimento de cada e-mail; aqui fica o mais avançado que já vimos.
const ORDEM = ["sent", "delivery_delayed", "delivered", "opened", "clicked", "suppressed", "failed", "bounced", "complained"];
/** Relê os e-mails da campanha de lojistas. A primeira conferência (situacao vazia) é da bumi-lojistas; aqui só o que vem depois da entrega. */
async function acompanharLojistas(limite: number, minutos: number) {
  const { data, error } = await db.from("b2b_reativacao_contatos").select("id,sair,resend_id,situacao,abriu_em,clicou_em").not("resend_id", "is", null)
    .in("situacao", ["delivered", "opened", "clicked"]).gt("ultimo_em", new Date(Date.now() - 30 * 86400000).toISOString())
    .or(`situacao_em.is.null,situacao_em.lt.${new Date(Date.now() - minutos * 60000).toISOString()}`).order("situacao_em", { nullsFirst: true }).limit(limite);
  if (error) throw new Error(error.message);
  for (const x of data ?? []) {
    const s = String((await resend("GET", `/emails/${x.resend_id}`)).last_event ?? ""), agora = new Date().toISOString();
    const ruim = ["bounced", "complained", "suppressed", "failed"].includes(s);
    // só grava se o e-mail ainda for o mesmo: a campanha pode ter mandado o próximo neste meio-tempo
    const g = await db.from("b2b_reativacao_contatos").update({
      situacao: ORDEM.indexOf(s) > ORDEM.indexOf(x.situacao) ? s : x.situacao, situacao_em: agora,
      ...(!x.abriu_em && ["opened", "clicked"].includes(s) ? { abriu_em: agora } : {}), ...(!x.clicou_em && s === "clicked" ? { clicou_em: agora } : {}),
      // mesma regra da bumi-lojistas: quem voltou ou marcou spam não recebe os próximos
      ...(ruim ? { parado_em: agora, motivo: s === "complained" ? "marcou como spam" : "o e-mail voltou" } : {}),
    }).eq("id", x.id).eq("resend_id", x.resend_id);
    if (g.error) throw new Error(g.error.message);
    if (s === "complained") { const r = await db.rpc("b2b_reativacao_sair", { p_sair: x.sair }); if (r.error) throw new Error(r.error.message); }
  }
  return { ok: true, lidos: data?.length ?? 0 };
}
async function atividade() {
  let aviso: string | null = null;
  try { await acompanharLojistas(20, 10); } catch (err) { console.error("lojistas", err); aviso = "Não consegui reler tudo no Resend agora."; }
  const desde = new Date(Date.now() - 60 * 86400000).toISOString();
  const [f, e, c, k, l] = await Promise.all([
    db.from("bumi_email_fila").select("id,gatilho,nome,email,enviado_em,resend_id,situacao,situacao_em,campos").gte("enviado_em", desde).order("enviado_em", { ascending: false }).limit(100),
    db.from("loja_entrega_emails").select("pedido_id,tipo,em,resend_id,situacao,situacao_em").eq("estado", "enviado").gte("em", desde).order("em", { ascending: false }).limit(100),
    db.from("bumi_email_campanhas").select("gatilho,nome").not("gatilho", "is", null),
    db.from("bumi_cashback").select("numero,motivo").eq("estado", "novo").gte("tentativas", 3),
    db.from("b2b_reativacao_contatos").select("situacao,passo,ultimo_em,abriu_em,clicou_em,b2b_clientes(nome,loja,razao_social)").not("primeiro_em", "is", null).limit(1000),
  ]);
  for (const x of [f, e, c, k, l]) if (x.error) throw new Error(x.error.message);
  const nomes = new Map((c.data ?? []).map((x) => [x.gatilho, x.nome]));
  const linhas = [
    ...(f.data ?? []).map((x) => ({ ...x, tabela: "bumi_email_fila", chave: { id: x.id } as Record<string, unknown>, email: nomes.get(x.gatilho) ?? x.gatilho, para: x.nome || x.email, em: x.enviado_em as string })),
    ...(e.data ?? []).map((x) => ({ ...x, tabela: "loja_entrega_emails", chave: { pedido_id: x.pedido_id, tipo: x.tipo } as Record<string, unknown>, email: x.tipo === "coletado" ? "Pedido coletado" : "Saiu para entrega", para: "cliente da loja", em: x.em as string })),
  ].sort((a, b) => b.em.localeCompare(a.em)).slice(0, 100);
  // clicado e devolvido não mudam mais; os outros são relidos no máximo a cada 10 minutos, por 30 dias
  const reler = linhas.filter((x) => x.resend_id && !["clicked", "bounced", "complained", "failed", "suppressed"].includes(x.situacao ?? "")
    && Date.parse(x.em) > Date.now() - 30 * 86400000 && (!x.situacao_em || Date.parse(x.situacao_em) < Date.now() - 600000)).slice(0, 25);
  for (const x of reler) {
    try {
      const s = String((await resend("GET", `/emails/${x.resend_id}`)).last_event ?? "");
      if (ORDEM.indexOf(s) > ORDEM.indexOf(x.situacao ?? "")) x.situacao = s;
      await db.from(x.tabela).update({ situacao: x.situacao, situacao_em: new Date().toISOString() }).match(x.chave);
    } catch (err) { console.error("atividade", err); aviso = "Não consegui reler tudo no Resend agora."; break; }
  }
  const todos = l.data ?? [], ruins = ["bounced", "complained", "suppressed", "failed"];
  const lojistas = {
    receberam: todos.length, voltaram: todos.filter((x) => ruins.includes(x.situacao ?? "")).length,
    abriram: todos.filter((x) => x.abriu_em).length, clicaram: todos.filter((x) => x.clicou_em).length,
    // quem clicou primeiro, depois quem abriu; o mais recente em cima
    lista: todos.filter((x) => x.abriu_em).map((x) => {
      const c = x.b2b_clientes as unknown as { nome: string | null; loja: string | null; razao_social: string | null } | null;
      return { para: c?.loja || c?.razao_social || c?.nome || "lojista", passo: x.passo as number, em: x.ultimo_em as string, clicou: !!x.clicou_em, visto: (x.clicou_em ?? x.abriu_em) as string };
    }).sort((a, b) => Number(b.clicou) - Number(a.clicou) || b.visto.localeCompare(a.visto)).slice(0, 100),
  };
  return { ok: true, aviso, linhas: linhas.map((x) => ({ email: x.email, para: x.para, em: x.em, situacao: x.situacao ?? "sent" })), lojistas, cashback_parado: k.data ?? [] };
}

// ---------------------------------------------------------------- entradas
async function usuario(req: Request) {
  const c = createClient(URL_SB, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false } });
  const { data } = await c.auth.getUser();
  if (!data?.user) return null;
  const { data: p } = await db.from("perfis_usuario").select("nome,modulos,ativo").eq("user_id", data.user.id).maybeSingle();
  if (!p?.ativo) return null;
  const mod = (p.modulos ?? []) as string[];
  const admin = mod.includes("todos");
  if (!admin && !mod.includes("financeiro")) return null;
  return { id: data.user.id, email: data.user.email ?? "", nome: primeiroNome(p.nome) ?? SEM_NOME, nomeCompleto: p.nome as string, admin };
}

async function comLogin(req: Request) {
  const u = await usuario(req);
  if (!u) return json({ ok: false, erro: "Seu acesso não permite usar o e-mail marketing." }, 403);
  const b = await req.json().catch(() => ({})) as Record<string, unknown>;
  switch (b.modulo) {
    case "painel": return json({ ...(await painel()), admin: u.admin, meu_email: u.email });
    case "previa": {
      const c = lerConteudo(b.conteudo);
      return json({ ok: true, html: preencher(comCampos(montar(c, "previa", GATILHOS[String(b.gatilho)] ? String(b.gatilho) : null), b.gatilho === "cashback_compra" ? EXEMPLO : {}), b.sem_nome ? SEM_NOME : u.nome) });
    }
    case "salvar": return json(await salvar(b));
    case "duplicar": { const c = await campanha(b.slug); return json(await salvar({ nome: `${c.nome} (cópia)`.slice(0, 80), conteudo: c.conteudo })); }
    case "excluir": {
      const { data, error } = await db.from("bumi_email_campanhas").delete().eq("slug", String(b.slug ?? "")).is("broadcast_id", null).is("enviando_em", null).is("gatilho", null).select("slug");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Aviso("Campanha que já foi para o Resend fica guardada no histórico.");
      return json({ ok: true });
    }
    case "teste": return json({ ...(await mandarTeste(b.slug, u.email, u.nome, crypto.randomUUID())), para: u.email });
    case "atividade": return json(await atividade());
    case "destinatarios": return json({ ok: true, clientes: (await aceitaram()).map((c) => ({ nome: c.nome, email: c.email })) });
    case "ligar":
      if (!u.admin) return json({ ok: false, erro: "Só um administrador liga ou desliga um e-mail automático." }, 403);
      return json(await ligar(b.slug, b.ligar === true));
    case "enviar":
      if (!u.admin) return json({ ok: false, erro: "Só um administrador envia para os clientes." }, 403);
      return json(await enviar(b.slug, b.esperado, u.nomeCompleto));
    default: throw new Aviso("Pedido desconhecido.");
  }
}

// Manutenção sem login. Não tem, e não deve ganhar, modo que envie para clientes.
async function comPedido(id: string, req: Request) {
  // marca como usado e lê na mesma operação: o mesmo pedido não roda duas vezes
  const { data: p, error } = await db.from("bumi_email_pedidos").update({ usado_em: new Date().toISOString() })
    .eq("id", id).is("usado_em", null).gt("criado_em", new Date(Date.now() - 600000).toISOString()).select().maybeSingle();
  if (error || !p) return json({ erro: "não autorizado" }, 401);
  let r: Record<string, unknown>;
  try {
    if (p.modo === "conferir") { const { campanhas, ...x } = await painel(); r = { ...x, campanhas: campanhas.map((c) => ({ slug: c.slug, situacao: c.situacao })) }; }
    else if (p.modo === "gravar") { const b = await req.json(); r = await salvar({ ...b, slug: p.campanha }); }
    else if (p.modo === "teste") r = await mandarTeste(p.campanha, await emailDoDono(), "Renan", id);
    else if (p.modo === "arte") {
      if (!ARTES[p.campanha]) throw new Error("arte desconhecida");
      const { error: e } = await db.storage.from("bumi-email").upload(`${p.campanha}.png`, new Uint8Array(await req.arrayBuffer()), { contentType: "image/png", upsert: true, cacheControl: "31536000" });
      if (e) throw new Error(e.message);
      r = { ok: true };
    } else throw new Error("modo desconhecido");
  } catch (e) { console.error(e); r = { ok: false, erro: (e as Error).message }; }
  await db.from("bumi_email_pedidos").update({ resposta: r }).eq("id", id);
  return json(r, r.erro ? 500 : 200);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "não autorizado" }, 401);
  const pedido = new URL(req.url).searchParams.get("pedido");
  if (pedido !== null) return /^[0-9a-f-]{36}$/i.test(pedido) ? await comPedido(pedido, req) : json({ erro: "não autorizado" }, 401);
  if (new URL(req.url).searchParams.get("fila") === "1") {
    try { return json(await rodarFila()); } catch (e) { console.error(e); return json({ ok: false }, 500); }
  }
  // só relê o Resend, com limite de tempo por lojista: chamar à toa não envia nem mostra nada
  if (new URL(req.url).searchParams.get("lojistas") === "1") {
    try { return json(await acompanharLojistas(15, 180)); } catch (e) { console.error(e); return json({ ok: false }, 500); }
  }
  try { return await comLogin(req); }
  catch (e) {
    if (e instanceof Aviso) return json({ ok: false, erro: e.message });
    console.error(e);
    return json({ ok: false, erro: "Algo deu errado aqui. Tente de novo; se continuar, veja o registro da função bumi-email." }, 500);
  }
});
