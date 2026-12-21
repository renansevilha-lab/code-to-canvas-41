// =============================================================================
// Edge Function: marca-pecas v1 (21/dez/2026, pedido do dono)
// -----------------------------------------------------------------------------
// Posts de Instagram e banners do site da marca Bumi, no mesmo modelo das fotos dos
// anúncios (docs/marca-bumi-arte.md): a IA de imagem faz SÓ a cena (sem texto, com o
// espaço da arte reservado conforme o formato) a partir da foto real do produto e das
// fotos reais do conteúdo; o modelo de texto escreve os textos da arte; o app monta a
// arte com as fontes e o logo oficiais (src/lib/marcaBumi.ts) e grava o PNG final.
// Módulo: POST {sku, formato, tema, mensagem?} → cena em ia-anuncios/pecas/<sku>/… e
// textos em ia-contexto/marca/bumi/camadas/pecas/<sku>/….json. Sessão de usuário com o
// módulo `ia`. Uma geração por chamada (~1 min).
// =============================================================================
import {
  CORS, json, sb, exigirAcesso, carregarProduto, fotoReferencia, fotosReaisExtras, claude, resolverModeloTexto,
  extDoMime, BUCKET, BUCKET_CTX,
} from "../_shared/ia.ts";
import { caminhoCamada, ehBumi } from "../_shared/marca-bumi.ts";

const OPENAI_EDITS = "https://api.openai.com/v1/images/edits";

export const FORMATOS: Record<string, { tamanho: string; zonas: string; descricao: string }> = {
  post: { tamanho: "1024x1536", descricao: "post de feed do Instagram, vertical 4:5",
    zonas: "Deixe os 26% DE CIMA e os 12% DE BAIXO da imagem so com fundo calmo (parede/fundo em cima, piso embaixo). O produto fica no meio." },
  story: { tamanho: "1024x1536", descricao: "story do Instagram, vertical 9:16 (as bordas de cima e de baixo serao cortadas)",
    zonas: "O produto fica na faixa do MEIO da imagem. Deixe os 28% DE CIMA e os 22% DE BAIXO so com fundo calmo." },
  banner: { tamanho: "1536x1024", descricao: "foto horizontal que ocupa a metade direita de um banner do site",
    zonas: "O produto fica centralizado e INTEIRO, com margem livre em cima e embaixo; o pet ao lado. Nada importante encostado nas bordas." },
  banner_mobile: { tamanho: "1024x1536", descricao: "banner do site no celular, vertical",
    zonas: "Deixe os 30% DE CIMA e os 16% DE BAIXO so com fundo calmo. O produto fica no meio." },
};

const TEMAS: Record<string, string> = {
  produto: "o produto como estrela: a embalagem em destaque num set de estudio com fundo e piso em UMA cor chapada da paleta da embalagem, um montinho do conteudo real ao lado, luz suave e sombra curta. Pode ter um pet real calmo ao lado.",
  uso: "o produto em uso no dia a dia: ambiente de casa claro e organizado nas cores da paleta da embalagem, o pet real usando o produto com calma, a embalagem visivel de frente.",
  lifestyle: "momento acolhedor em casa: sala clara, pet real relaxado, a embalagem presente na cena de forma natural, luz de janela.",
  promocao: "clima de oferta, alegre e colorido: fundo em cor chapada viva da paleta, a embalagem em destaque (pode ter 2 ou 3 unidades), pet real animado ao lado. Sem nenhum texto de oferta na imagem.",
  lancamento: "apresentacao de novidade: set de estudio limpo com fundo em cor chapada da paleta, a embalagem em pe no centro com destaque, conteudo real espalhado na base, um pet real curioso olhando para a embalagem.",
};

async function cena(key: string, model: string, quality: string, prompt: string, tamanho: string, refs: { mime: string; bytes: Uint8Array }[]) {
  const fd = new FormData();
  fd.append("model", model); fd.append("prompt", prompt); fd.append("size", tamanho); fd.append("quality", quality); fd.append("n", "1");
  for (const [i, r] of refs.entries()) fd.append(refs.length > 1 ? "image[]" : "image", new Blob([r.bytes as BlobPart], { type: r.mime }), `ref-${i}.${extDoMime(r.mime)}`);
  const r = await fetch(OPENAI_EDITS, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd });
  const txt = await r.text();
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${txt.slice(0, 220)}`);
  const b = JSON.parse(txt)?.data?.[0]?.b64_json;
  if (!b) throw new Error("a IA não devolveu imagem");
  const bin = atob(b); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const quem = await exigirAcesso(req);
  if (quem instanceof Response) return quem;
  const db = sb();
  const body = await req.json().catch(() => ({}));
  const sku = String(body.sku ?? "").trim();
  const formato = String(body.formato ?? "post");
  const tema = String(body.tema ?? "produto");
  const mensagem = String(body.mensagem ?? "").trim().slice(0, 300);
  const F = FORMATOS[formato];
  if (!sku || !F || !TEMAS[tema]) return json({ erro: "informe sku, formato (post, story, banner, banner_mobile) e tema" }, 400);
  try {
    const p = await carregarProduto(db, sku);
    if (!p) return json({ erro: `produto ${sku} não encontrado` }, 404);
    if (!ehBumi(p.marca)) return json({ erro: "por enquanto só produtos da marca Bumi" }, 400);
    const ref = await fotoReferencia(db, p);
    if (!ref) return json({ erro: "o produto não tem foto real: suba a foto na tela do anúncio" }, 400);
    const extras = await fotosReaisExtras(db, p);
    const [{ data: brief }, { data: mod }] = await Promise.all([
      db.from("ia_briefing").select("beneficios, angulo, tom").eq("sku", sku).maybeSingle(),
      db.from("ia_modelo_imagem").select("id, quality, provider").eq("ativo", true).eq("padrao", true).maybeSingle(),
    ]);
    const key = Deno.env.get("OPENAI_API_KEY");
    if (!key || !mod || mod.provider !== "openai") return json({ erro: "modelo de imagem padrão da OpenAI indisponível" }, 500);

    const prompt = `Fotografia realista para ${F.descricao} da marca Bumi Pet Care. Produto: ${p.nome}.
IMAGENS ANEXADAS: (1) a embalagem real — reproduza IDENTICA (formato, cores, logo, foto do gato, icones e cada palavra e numero impressos; nunca redesenhe, reescreva ou traduza nada dela)${extras.length ? `; (2${extras.length > 1 ? `-${extras.length + 1}` : ""}) fotos REAIS do conteudo do produto — o conteudo que aparecer na cena tem de ser igual a elas (textura, cor, tamanho dos graos)` : ""}.
CENA: ${TEMAS[tema]}
${mensagem ? `CONTEXTO DA CAMPANHA (so para o clima da cena, NAO escreva nada disso na imagem): ${mensagem}\n` : ""}ESPACO PARA A ARTE DA MARCA: ${F.zonas}
PROIBIDO qualquer texto, letra, numero, logo, icone, selo, faixa, preco ou elemento grafico adicionado. O unico texto permitido e o que ja esta impresso na embalagem.
Estetica Bumi: limpa, moderna, divertida, cores da paleta da embalagem (sem degrade artificial), luz natural suave, pet real com anatomia natural e calmo, nenhum rosto humano reconhecivel.`;
    const bytes = await cena(key, mod.id, mod.quality ?? "high", prompt, F.tamanho,
      [{ mime: ref.media_type, bytes: ref.bytes }, ...extras.map((e) => ({ mime: e.media_type, bytes: e.bytes }))]);
    const caminho = `pecas/${sku}/${Date.now()}-${formato}-${tema}.png`;
    const up = await db.storage.from(BUCKET).upload(caminho, bytes, { contentType: "image/png" });
    if (up.error) throw new Error(`armazenamento: ${up.error.message}`);

    // textos da arte
    const instr = `Voce escreve os textos curtos da ARTE de uma peca de ${F.descricao} da marca Bumi Pet Care (tom divertido, acolhedor e direto; portugues do Brasil).
Produto: ${p.nome}
Tema da peca: ${tema}
Beneficios permitidos (use SO estes, sem promessa medica): ${JSON.stringify(brief?.beneficios ?? [])}
Angulo de venda: ${brief?.angulo ?? "(sem)"}
${mensagem ? `Mensagem da campanha escrita pelo dono (use-a; preco, desconto e prazo SO se estiverem aqui): ${mensagem}` : "Sem campanha: nao fale de preco, desconto ou prazo."}
Sem emoji, sem hashtag. Responda SO com JSON valido:
{"titulo": ["LINHA 1 ate 18 caracteres", "LINHA 2 ate 18 caracteres"], "subtitulo": "frase de apoio ate 60 caracteres", "pilulas": [2 ou 3 beneficios ate 20 caracteres, minusculas], "botao": "chamada curta ate 18 caracteres, ex. compre agora", "nota": "frase solta divertida ate 26 caracteres"}`;
    let camada: Record<string, unknown> = { versao: 1, layout: formato, tipo: tema, cena: caminho };
    try {
      const txt = await claude(await resolverModeloTexto(null), [{ type: "text", text: instr }], 600);
      const j = JSON.parse((txt.match(/\{[\s\S]*\}/) ?? ["{}"])[0]);
      const limpo = (s: unknown, n: number) => String(s ?? "").replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/g, " ").trim().slice(0, n);
      camada = { ...camada,
        titulo: (Array.isArray(j.titulo) ? j.titulo : []).slice(0, 2).map((s: unknown) => limpo(s, 22).toLocaleUpperCase("pt-BR")).filter(Boolean),
        subtitulo: limpo(j.subtitulo, 70), botao: limpo(j.botao, 22), nota: limpo(j.nota, 30),
        pilulas: (Array.isArray(j.pilulas) ? j.pilulas : []).slice(0, 3).map((s: unknown) => limpo(s, 22)).filter(Boolean),
      };
    } catch (e) { console.log(JSON.stringify({ evento: "marca_pecas_texto_falhou", sku, erro: String(e).slice(0, 200) })); }
    await db.storage.from(BUCKET_CTX).upload(caminhoCamada(caminho), new TextEncoder().encode(JSON.stringify(camada)), { contentType: "application/json", upsert: true });
    console.log(JSON.stringify({ evento: "marca_peca_gerada", sku, formato, tema, por: quem.email }));
    return json({ ok: true, cena: caminho, camada });
  } catch (e) {
    return json({ erro: String(e instanceof Error ? e.message : e).slice(0, 400) }, 500);
  }
});
