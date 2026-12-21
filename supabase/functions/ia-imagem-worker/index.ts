// =============================================================================
// Edge Function: ia-imagem-worker v3 — IA · Anúncios, Fase 2 (09/out/2026; v3 em 14/out)
// -----------------------------------------------------------------------------
// Gera UMA imagem por chamada, da fila em ia_etapa (etapa='imagem', status 'na_fila').
// Quem chama: ia-anuncio?modulo=imagens (3 em paralelo ao enfileirar), o próprio
// worker (encadeia o próximo ao terminar) e a rede de segurança ia_fila_vigiar()
// (cron a cada 5 min, só chama se há imagem parada há mais de 3 min).
// Não recebe dado de usuário além de `etapa_id`: só processa o que um usuário com
// módulo `ia` já enfileirou — por isso aceita a chave publicável do cron.
// Porte da gerar-imagem-worker v2 do gerador, com:
//  - referência = a cópia congelada da foto real (ia_produto_extra.foto_ref_path);
//  - backoff entre tentativas (o gerador re-tentava na hora e repetia o mesmo 429);
//  - tempo medido no log (limite da função).
// v2 (10/out/2026): as IMAGENS de contexto (identidade visual, foto de referência
//    extra) também vão para o modelo da OpenAI, como imagens adicionais do
//    images/edits (até 4). Antes só o Gemini as recebia; na OpenAI viravam uma nota
//    "(anexo nao suportado)". Se a OpenAI recusar o conjunto (400), refaz só com a
//    foto real, como na v1. PDF continua fora do modelo de imagem (não aceita).
//    Corpo {"status": true} = diagnóstico das integrações de IA (sem chaves na resposta).
// v3 (14/out/2026, pedido do dono): as FOTOS REAIS extras do produto (ia_produto_extra.fotos_ref,
//    até 3 além da principal — outras cores/opções/ângulos) vão logo depois da principal, antes das
//    imagens de contexto; e as INSTRUÇÕES do produto (contexto sku/diretriz) entram SEMPRE no prompt
//    como bloco obrigatório com o tipo da foto (antes, com prompt já escrito, os textos ficavam de fora
//    e instrução salva depois do prompt nunca chegava à imagem). Se a OpenAI recusar o conjunto (400),
//    tenta só com as fotos reais e, por fim, só com a principal.
// v4 (18/out/2026, relato do dono: "ao pedir uma alteração não acontece nada"): a imagem refeita era
//    gravada no MESMO arquivo e a tela seguia mostrando a antiga (link guardado pelo caminho). Agora cada
//    versão vai para {ordem}-{tipo}-{hash}.ext e a anterior deste rascunho é apagada. E o "o que mudar?"
//    abre o prompt (e é repetido no fim), valendo sobre instrução que conflite com ele.
// v6 (21/dez/2026): marca Bumi = cena sem texto + textos da arte em <cena>.camada.json (o app aplica a marca).
// v5 (18/out/2026): capa ambientada LIMPA nunca leva texto — barra/faixa/ícones/selo do prompt salvo
//    viram "sem" na hora de gerar (prompts antigos mandavam desenhar "8kg 20kg" no rodapé).
// =============================================================================
import {
  CORS, json, sb, carregarProduto, fotoReferencia, fotosReaisExtras, ehInstrucaoDoProduto, blocoInstrucoesOperador, templatesAtivos, guardrails, regrasImagem,
  carregarContextos, preencher, extDoMime, sha256hex, deB64, dispararWorker, statusIa, BUCKET, BUCKET_CTX, type DB,
} from "../_shared/ia.ts";
import { ehBumi, layoutDoTipo, promptModoMarca, gerarCamada, caminhoCamada } from "../_shared/marca-bumi.ts";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const OPENAI_EDITS = "https://api.openai.com/v1/images/edits";
const MAX_TENTATIVAS = 3;
const MAX_IMAGENS_EXTRA = 6; // fotos reais extras (até 3) + imagens de contexto
type Parte = Record<string, unknown>;
const FRASE_REAL_EXTRA = "FOTO REAL adicional do MESMO produto (outra cor/opcao, outro angulo ou o conteudo). Reproduza fielmente cores, formato e detalhes que voce ve nela; ela mostra o produto como ele e de verdade.";

function fraseDoPapel(papel: string, nome: string, escopo: string, chave: string | null): string {
  const de = escopo === "global" ? "" : ` (${escopo}${chave ? ": " + chave : ""})`;
  switch (papel) {
    case "referencia_produto":
      return `FOTO REAL adicional do produto — ${nome}${de}. Reproduza FIELMENTE textura, formato, cor real, brilho e proporcao que voce ve nela. Esta imagem manda mais que a sua imaginacao. Se ela mostra o CONTEUDO do produto (e nao a embalagem), use-a como verdade em qualquer close, detalhe ou cena de uso.`;
    case "identidade_visual":
      return `Manual de identidade visual${de} — ${nome}. Respeite paleta, tipografia, icones e estilo. NAO copie o layout das paginas; extraia as diretrizes.`;
    case "ficha_tecnica":
      return `Ficha tecnica do fabricante${de} — ${nome}. Use como fonte de dado. Nao invente o que nao estiver la.`;
    default:
      return `Material de referencia${de} — ${nome}. Siga as diretrizes contidas nele.`;
  }
}

/** Com prompt já escrito (ia_prompt_imagem), os contextos de TEXTO já foram digeridos nele; anexos seguem sempre. */
async function contextoImagem(db: DB, sku: string, incluirTextos: boolean) {
  const { porAplica, anexos } = await carregarContextos(db, sku, ["imagem"]);
  const partes: Parte[] = []; const textos: string[] = []; const usados: string[] = [];
  // instruções do produto: sempre (vão no prompt como bloco obrigatório), nunca como contexto comum
  const lista = porAplica.imagem ?? [];
  const instrucoes = lista.filter(ehInstrucaoDoProduto);
  // imagens de contexto (para a OpenAI irem como imagem extra) e a nota que as substitui quando não vão
  const imagens: { mime: string; bytes: Uint8Array; frase: string }[] = []; const notasImagem: string[] = [];
  for (const c of lista) {
    if (ehInstrucaoDoProduto(c)) { usados.push(`${c.nome} [instrucao]`); continue; }
    const frase = fraseDoPapel(c.papel, c.nome, c.escopo, c.chave);
    if (c.tipo === "texto") {
      if (!incluirTextos) continue;
      partes.push({ text: `${frase}\n${c.conteudo ?? ""}` });
      textos.push(`${frase}\n${c.conteudo ?? ""}`);
      usados.push(`${c.nome} [${c.papel}]`);
      continue;
    }
    const a = c.storage_path ? anexos.get(c.storage_path) : undefined;
    if (!a) continue;
    partes.push({ inline_data: { mime_type: c.media_type ?? a.mime, data: a.data } });
    partes.push({ text: `Acima: ${frase}` });
    const mime = c.media_type ?? a.mime;
    if (/^image\/(jpeg|png|webp)$/.test(mime)) {
      imagens.push({ mime, bytes: deB64(a.data), frase });
      notasImagem.push(`(imagem de contexto nao anexada) ${frase}`);
    } else {
      textos.push(`(anexo nao suportado neste modelo) ${frase}`);
    }
    usados.push(`${c.nome} [${c.papel}]`);
  }
  return { partes, textos, usados, imagens, notasImagem, instrucoes };
}

async function viaGemini(key: string, model: string, partes: Parte[]) {
  const chamar = async (comConfig: boolean) => {
    const body: Record<string, unknown> = { contents: [{ parts: partes }] };
    if (comConfig) body.generationConfig = { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: "1:1" } };
    const r = await fetch(`${GEMINI_BASE}/${model}:generateContent?key=${key}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    return { r, txt: await r.text() };
  };
  let { r, txt } = await chamar(true);
  if (r.status === 400 && /imageConfig|aspect|generation_config|generationConfig/i.test(txt)) ({ r, txt } = await chamar(false));
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${txt.slice(0, 220)}`);
  const d = JSON.parse(txt);
  const ps = d?.candidates?.[0]?.content?.parts ?? [];
  const img = ps.find((p: Record<string, unknown>) => p.inlineData ?? p.inline_data);
  const inline = (img?.inlineData ?? img?.inline_data) as { mimeType?: string; mime_type?: string; data: string } | undefined;
  if (!inline?.data) throw new Error(`sem imagem (${d?.candidates?.[0]?.finishReason ?? "?"})`);
  return { bytes: deB64(inline.data), mime: inline.mimeType ?? inline.mime_type ?? "image/png" };
}

async function viaOpenAI(key: string, model: string, quality: string, prompt: string, ref: { mime: string; bytes: Uint8Array },
  extras: { mime: string; bytes: Uint8Array }[] = []) {
  const fd = new FormData();
  fd.append("model", model);
  fd.append("prompt", prompt);
  fd.append("size", "1024x1024");
  fd.append("quality", quality);
  fd.append("n", "1");
  // várias imagens = campo image[]; a 1ª é sempre a foto real do produto
  fd.append(extras.length ? "image[]" : "image", new Blob([ref.bytes], { type: ref.mime }), `referencia.${extDoMime(ref.mime)}`);
  for (const [i, e] of extras.entries()) fd.append("image[]", new Blob([e.bytes], { type: e.mime }), `contexto-${i + 1}.${extDoMime(e.mime)}`);
  const r = await fetch(OPENAI_EDITS, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd });
  const txt = await r.text();
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${txt.slice(0, 220)}`);
  const b = JSON.parse(txt)?.data?.[0]?.b64_json;
  if (!b) throw new Error("sem b64_json na resposta");
  return { bytes: deB64(b), mime: "image/png" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const t0 = Date.now();
  const db = sb();
  const body = await req.json().catch(() => ({}));
  // diagnóstico das integrações (sem chave nenhuma na resposta): {"status": true}
  if (body?.status) return json({ ok: true, ...(await statusIa(db, { "ia-imagem-worker/index.ts": import.meta.url })) });

  const { data: pegos, error: eP } = await db.rpc("ia_imagem_fila_pegar", { p_etapa: body?.etapa_id ?? null });
  if (eP) return json({ erro: eP.message }, 500);
  const etapa = ((pegos ?? []) as Record<string, any>[])[0];
  if (!etapa) return json({ ok: true, nota: "fila vazia" });

  try {
    const { data: img } = await db.from("ia_rascunho_imagem").select("*").eq("id", etapa.imagem_id).single();
    if (!img) throw new Error("linha da imagem não encontrada");
    const { data: r } = await db.from("ia_rascunho").select("*").eq("id", etapa.rascunho_id).single();
    if (!r) throw new Error("rascunho não encontrado");
    const p = await carregarProduto(db, r.sku);
    if (!p) throw new Error(`SKU não encontrado no catálogo: ${r.sku}`);

    const [tpls, gs, brf, mods, feitoR] = await Promise.all([
      templatesAtivos(db, ["imagem"]),
      guardrails(db),
      db.from("ia_briefing").select("*").eq("sku", r.sku).maybeSingle(),
      db.from("ia_modelo_imagem").select("*").eq("ativo", true),
      db.from("ia_prompt_imagem").select("*").eq("sku", r.sku).eq("tipo", `imagem_${img.tipo}`).maybeSingle(),
    ]);
    const catalogo = (mods.data ?? []) as Record<string, any>[];
    const escolhido = catalogo.find((m) => m.id === img.modelo) ?? catalogo.find((m) => m.padrao);
    if (!escolhido) throw new Error("nenhum modelo de imagem ativo");
    const key = escolhido.provider === "gemini" ? Deno.env.get("GOOGLE_API_KEY") : Deno.env.get("OPENAI_API_KEY");
    if (!key) throw new Error(`chave do ${escolhido.provider} não cadastrada nos secrets do Supabase da gestão`);

    const ref = await fotoReferencia(db, p);
    if (!ref || ref.bytes.length < 1000) throw new Error("Sem foto real de referência: suba a foto real do produto na tela do anúncio.");
    const refSha = await sha256hex(ref.bytes);
    const reaisExtras = await fotosReaisExtras(db, p);

    const brief = brf.data as Record<string, any> | null;
    const feito = feitoR.data as Record<string, any> | null;
    const ctx = await contextoImagem(db, r.sku, !feito);
    const regras = regrasImagem(gs);
    const tpl = tpls.find((t) => t.nome === `imagem_${img.tipo}`);
    if (!feito && !tpl) throw new Error(`template inativo ou inexistente: imagem_${img.tipo}`);
    const base0 = feito ? String(feito.prompt) : preencher(tpl!.conteudo, {
      nome: p.nome, marca: p.marca, categoria: p.categoria, publico_alvo: p.publico_alvo,
      componentes: p.atributos.componentes ?? null,
      beneficios: ((brief?.beneficios ?? r.bullet_points ?? []) as unknown[]).slice(0, 3),
    }, false);
    // v5 (18/out/2026): a capa LIMPA (estilo 5) não tem texto nenhum, mas prompts escritos antes da
    // correção do front traziam "Barra inferior de variacoes: 8kg e 20kg" e a imagem saía com o peso
    // embaixo. Na hora de gerar, barra/faixa/ícones/selo desse tipo viram "sem".
    const limpa = String(img.tipo ?? "") === "capa_ambientada_limpa";
    const base = !limpa ? base0 : base0
      .replace(/^(\s*[-*]?\s*Barra inferior[^:\n]*:)[^\n]*$/gim, "$1 sem barra (nenhum texto, numero ou pilula no rodape)")
      .replace(/^(\s*[-*]?\s*Faixa[^:\n]*:)[^\n]*$/gim, "$1 sem faixa")
      .replace(/^(\s*[-*]?\s*[IÍ]cones[^:\n]*:)[^\n]*$/gim, "$1 sem icones")
      .replace(/^(\s*[-*]?\s*T[ií]tulo do selo[^:\n]*:)[^\n]*$/gim, "$1 sem selo") +
      "\n\nESTILO SEM TEXTO: esta imagem NAO leva nenhum texto, numero, peso, selo, pilula, faixa ou icone desenhado. Só o produto no cenario.";
    // v4 (18/out/2026): o pedido de alteração ("o que mudar?") ia só no FIM, depois de instruções que
    // diziam o contrário (ex.: "Barra inferior: 8kg e 20kg" × "retire o peso de baixo") e o modelo
    // seguia as de cima. Agora abre o prompt e é repetido no fim, valendo sobre qualquer conflito.
    const obs = etapa.observacao ? String(etapa.observacao).trim() : "";
    const prompt0 = (obs ? `ALTERACAO PEDIDA PELO OPERADOR PARA ESTA VERSAO (vale mais que qualquer instrucao abaixo que conflite com ela; o resto continua valendo): ${obs}\n\n` : "") +
      base +
      (!feito && brief?.angulo ? `\n\nANGULO DE VENDA: ${brief.angulo}` : "") +
      (regras ? `\n\nREGRAS OBRIGATORIAS:\n${regras}` : "") +
      blocoInstrucoesOperador(ctx.instrucoes, String(img.tipo ?? "")) +
      (obs ? `\n\nLEMBRETE — ALTERACAO PEDIDA PELO OPERADOR (prioridade maxima nesta versao): ${obs}` : "");
    // v6 (21/dez/2026): marca Bumi = a IA faz só a fotografia; a arte (fontes, logo, selos) é aplicada pelo app.
    const layout = ehBumi(p.marca) ? layoutDoTipo(String(img.tipo ?? "")) : null;
    const prompt = layout ? promptModoMarca(prompt0, layout) : prompt0;

    let gerada: { bytes: Uint8Array; mime: string };
    if (escolhido.provider === "gemini") {
      gerada = await viaGemini(key, escolhido.id, [
        { inline_data: { mime_type: ref.media_type, data: ref.data } },
        { text: "Acima: a FOTO REAL do produto. Use o produto exatamente como nela: rotulo, logo, cores, tampa e proporcoes identicos." },
        ...reaisExtras.flatMap((f) => [
          { inline_data: { mime_type: f.media_type, data: f.data } },
          { text: `Acima: ${FRASE_REAL_EXTRA}` },
        ]),
        ...ctx.partes,
        { text: prompt },
      ]);
    } else {
      // fotos reais extras primeiro (são o produto), depois as imagens de contexto
      const reais = reaisExtras.map((f) => ({ mime: f.media_type, bytes: f.bytes, frase: FRASE_REAL_EXTRA }));
      const bloco = (ts: string[]) => (ts.length ? `\n\nCONTEXTO:\n${ts.join("\n\n")}` : "");
      const guia = (anexadas: { frase: string }[]) => anexadas.length
        ? `\n\nIMAGENS ANEXADAS, NA ORDEM: (1) FOTO REAL do produto — referencia principal: rotulo, logo, cores e proporcoes identicos. ` +
          anexadas.map((e, i) => `(${i + 2}) ${e.frase}`).join(" ")
        : "";
      const refImg = { mime: ref.media_type, bytes: ref.bytes };
      // tentativas: tudo → só as fotos reais → só a principal (o modelo pode recusar o conjunto com 400)
      const comCtx = [...reais, ...ctx.imagens].slice(0, MAX_IMAGENS_EXTRA);
      const ctxAnexados = comCtx.length - reais.length;
      const tentativas = [
        { extras: comCtx, notas: [...ctx.textos, ...ctx.notasImagem.slice(Math.max(0, ctxAnexados))] },
        ...(ctxAnexados > 0 && reais.length ? [{ extras: reais, notas: [...ctx.textos, ...ctx.notasImagem] }] : []),
        ...(comCtx.length ? [{ extras: [] as typeof comCtx, notas: [...ctx.textos, ...ctx.notasImagem] }] : []),
      ];
      let ultimoErro: unknown = null; let feita: { bytes: Uint8Array; mime: string } | null = null;
      for (const [i, t] of tentativas.entries()) {
        try {
          feita = await viaOpenAI(key, escolhido.id, escolhido.quality ?? "medium", prompt + guia(t.extras) + bloco(t.notas), refImg, t.extras);
          break;
        } catch (e) {
          ultimoErro = e;
          if (i === tentativas.length - 1 || !/OpenAI 400/.test(String(e instanceof Error ? e.message : e))) throw e;
          console.log(JSON.stringify({ evento: "ia_imagem_extras_recusadas", etapa: etapa.id, anexos: t.extras.length, erro: String(e).slice(0, 200) }));
        }
      }
      if (!feita) throw ultimoErro ?? new Error("sem imagem");
      gerada = feita;
    }

    // v4: cada versão num arquivo NOVO (o hash no nome). Regravando o mesmo caminho, a tela e o
    // navegador seguiam mostrando a imagem anterior (link guardado pelo caminho) e "refazer" parecia
    // não fazer nada. O arquivo da versão anterior deste rascunho é apagado depois de gravar.
    const hash = await sha256hex(gerada.bytes);
    const caminho = `${r.sku}/${r.id}/${img.ordem}-${img.tipo}-${hash.slice(0, 10)}.${extDoMime(gerada.mime)}`;
    const up = await db.storage.from(BUCKET).upload(caminho, gerada.bytes, { contentType: gerada.mime, upsert: true });
    if (up.error) throw new Error(`storage: ${up.error.message}`);
    const anterior = typeof img.storage_path === "string" ? img.storage_path : "";
    // camada da marca: os textos ficam num JSON ao lado da cena; o app monta a arte e grava <cena>-marca.png
    if (layout && layout !== "nenhuma") {
      const camada = await gerarCamada(db, p, String(img.tipo ?? ""), layout, caminho, brief, r.titulo ?? null);
      const g = await db.storage.from(BUCKET_CTX).upload(caminhoCamada(caminho), new TextEncoder().encode(JSON.stringify(camada)), { contentType: "application/json", upsert: true });
      if (g.error) console.log(JSON.stringify({ evento: "ia_camada_nao_gravada", etapa: etapa.id, erro: g.error.message }));
    }
    await db.from("ia_rascunho_imagem").update({
      storage_path: caminho, prompt_usado: prompt, modelo: escolhido.id, status: "gerada", gerado_em: new Date().toISOString(),
      referencia_path: ref.origem, referencia_bytes: ref.bytes.length, referencia_sha256: refSha,
    }).eq("id", img.id);
    await db.from("ia_etapa").update({
      status: "gerado", conteudo_hash: hash, erro: null, pegado_em: null, atualizado_em: new Date().toISOString(),
    }).eq("id", etapa.id).eq("status", "gerando");
    // apaga a versão anterior só se era um arquivo DESTE rascunho e nenhuma outra linha aponta para ele
    // (cópias para outros produtos vivem em compartilhado/, nunca aqui)
    if (anterior && anterior !== caminho && anterior.startsWith(`${r.sku}/${r.id}/`)) {
      const { count } = await db.from("ia_rascunho_imagem").select("id", { count: "exact", head: true }).eq("storage_path", anterior);
      if (!count) {
        // arte da marca: some também a cena e os textos daquela versão
        const cenaAnt = anterior.replace(/-marca(-[0-9a-z]+)?\.png$/, ".png");
        await db.storage.from(BUCKET).remove(cenaAnt !== anterior ? [anterior, cenaAnt] : [anterior]).catch(() => {});
        await db.storage.from(BUCKET_CTX).remove([caminhoCamada(cenaAnt)]).catch(() => {});
      }
    }
    const segundos = Math.round((Date.now() - t0) / 1000);
    console.log(JSON.stringify({ evento: "ia_imagem_gerada", etapa: etapa.id, sku: r.sku, tipo: img.tipo, modelo: escolhido.id, contextos: ctx.usados, segundos }));
    dispararWorker();
    return json({ ok: true, etapa_id: etapa.id, tipo: img.tipo, storage_path: caminho, segundos });
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e).slice(0, 400);
    const final = Number(etapa.tentativas ?? 1) >= MAX_TENTATIVAS || /Sem foto real de referência|não cadastrada|template inativo/.test(msg);
    // backoff: volta à fila, mas só pode ser pega depois de 2 min × tentativa (o gerador re-tentava na hora)
    const espera = 2 * 60_000 * Math.max(1, Number(etapa.tentativas ?? 1));
    await db.from("ia_etapa").update({
      status: final ? "erro" : "na_fila", erro: msg, pegado_em: null, atualizado_em: new Date().toISOString(),
      proxima_em: final ? null : new Date(Date.now() + espera).toISOString(),
    }).eq("id", etapa.id);
    console.log(JSON.stringify({ evento: "ia_imagem_falhou", etapa: etapa.id, final, erro: msg, segundos: Math.round((Date.now() - t0) / 1000) }));
    // segue a fila (o item que falhou está adiado; volta pelo vigia quando vencer a espera)
    dispararWorker();
    return json({ ok: false, etapa_id: etapa.id, final, erro: msg }, 200);
  }
});
