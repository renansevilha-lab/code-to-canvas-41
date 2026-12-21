// =============================================================================
// Modo marca Bumi (21/dez/2026, decisão do dono depois do teste lado a lado):
// para produtos da marca Bumi, a IA de imagem faz SÓ a fotografia (sem nenhum texto)
// e a marca — títulos, placas, selos, pílulas — é aplicada pelo app em HTML com as
// fontes e o logo oficiais (src/lib/marcaBumi.ts). Aqui: quem entra no modo, o que o
// prompt da cena ganha (espaço livre para a arte) e os textos da camada (JSON gravado
// em ia-contexto/marca/bumi/camadas/<cena>.json; a arte vira <cena>-marca-<versao>.png).
// =============================================================================
import { claude, resolverModeloTexto, type DB, type Produto } from "./ia.ts";

export type Layout = "atacado" | "titulo" | "beneficios" | "cta" | "passos" | "manchete" | "nenhuma";

/** Textos da arte: no bucket ia-contexto (o ia-anuncios só aceita imagem). */
export const caminhoCamada = (cena: string) => `marca/bumi/camadas/${cena}.json`;

export function ehBumi(marca: string | null | undefined): boolean {
  return /bumi/i.test(marca ?? "");
}

/** Layout da camada por tipo de foto. Fotos sem IA (manual_, anuncio_) e a capa branca do ML ficam de fora. */
export function layoutDoTipo(tipo: string): Layout | null {
  if (!tipo || /^(manual_|anuncio_)/.test(tipo) || tipo === "capa_ml_branca") return null;
  if (tipo === "capa_ambientada_limpa") return "nenhuma";
  if (tipo === "capa_ambientada_texto") return "titulo";
  if (tipo.startsWith("capa_")) return "atacado";
  if (tipo === "beneficios") return "beneficios";
  if (tipo === "cta") return "cta";
  if (tipo === "passo_a_passo") return "passos";
  return "manchete";
}

const ZONAS: Record<Layout, string> = {
  atacado: "Deixe os 20% DE CIMA e os 13% DE BAIXO da imagem so com fundo calmo (parede em cima, piso embaixo), sem nada importante, e o produto centralizado no meio.",
  titulo: "Deixe os 20% DE CIMA e os 13% DE BAIXO da imagem so com fundo calmo (parede em cima, piso embaixo), sem nada importante, e o produto centralizado no meio.",
  beneficios: "Deixe os 22% DE CIMA e os 42% DA ESQUERDA da imagem so com fundo calmo (parede e piso), sem produto, pet ou objeto importante. O produto fica no lado DIREITO.",
  cta: "Deixe os 22% DE CIMA e os 15% DE BAIXO da imagem so com fundo calmo (parede em cima, piso embaixo). O produto fica no centro.",
  manchete: "Deixe os 22% DE CIMA e os 12% DE BAIXO da imagem so com fundo calmo (parede em cima, piso embaixo), sem nada importante.",
  passos: "Monte uma GRADE 2x2 de quatro fotos quadradas separadas por calhas finas creme (12px), sem numeros, sem legendas e sem titulos: (1) mao sem rosto despejando o produto/conteudo no lugar de uso; (2) o conteudo de perto, simples; (3) o pet usando, calmo; (4) a manutencao/limpeza com a embalagem ao lado, rotulo de frente.",
  nenhuma: "Produto exatamente centralizado.",
};

/** Prompt da CENA: a arte é do app, a imagem é só fotografia. */
export function promptModoMarca(prompt: string, layout: Layout): string {
  const topo = "MODO MARCA BUMI (vale mais que qualquer instrucao abaixo): esta imagem e SO A FOTOGRAFIA. Ignore toda instrucao abaixo sobre headline, titulo, texto, legenda, icone, selo, pilula, placa, faixa, barra, coluna lateral, numeros ou quadros de infografico: NADA disso vai na imagem — um designer aplica a arte depois, com as fontes da marca. Use do texto abaixo apenas o cenario, o produto, o pet, a luz e a composicao.";
  const fim = `\n\nESPACO PARA A ARTE DA MARCA: ${ZONAS[layout]}\n` +
    "PROIBIDO qualquer texto, letra, numero, logo, icone, selo, faixa ou elemento grafico adicionado. O unico texto permitido e o que ja esta impresso na embalagem, igual a foto real. " +
    "Estetica Bumi: limpa, moderna, divertida, paredes e pisos em tons da paleta da embalagem (sem degrade artificial), luz natural suave, pet real calmo. " +
    "Se houver fotos reais do CONTEUDO do produto anexadas, os graos/conteudo da cena tem de ser iguais a elas (textura, cor, tamanho).";
  return `${topo}\n\n${prompt}${fim}`;
}

export type Camada = {
  versao: 1; layout: Layout; tipo: string; cena: string;
  titulo?: string[]; itens?: { icone: string; titulo: string; sub: string }[];
  pilulas?: string[]; rodape?: string; passos?: string[]; nota?: string;
};

const ICONES = "folha, gota, pata, odor, coracao, estrela, casa, relogio, check";

function pedido(layout: Layout): string {
  switch (layout) {
    case "atacado": return `{"pilulas": [ate 4 opcoes de tamanho/quantidade a venda, curtas, ex. "4kg","8kg"]} — use SO as variacoes informadas; sem variacoes, [].`;
    case "titulo": return `{"titulo": ["tipo de produto curto em minusculas, ex. areia biodegradavel", "DIFERENCIAL DO NOME EM MAIUSCULAS, ate 16 caracteres, ex. 100% MANDIOCA"], "pilulas": [variacoes como no caso acima, ou []]}`;
    case "beneficios": return `{"titulo": ["LINHA 1 ate 18 caracteres", "LINHA 2 ate 18 caracteres"], "itens": [4 itens {"icone": um de (${ICONES}), "titulo": ate 20 caracteres em minusculas, "sub": ate 24 caracteres}]}`;
    case "cta": return `{"titulo": ["LINHA 1 ate 18", "LINHA 2 ate 16"], "rodape": "chamada final ate 34 caracteres, minusculas", "nota": "legenda curtinha para a foto real do conteudo, ate 22 caracteres, ex. a areia de verdade"}`;
    case "passos": return `{"passos": [4 legendas de ate 20 caracteres, minusculas, na ordem: colocar, o conteudo, o pet usando, limpar], "titulo": ["FACIL", "DE USAR"] ou outras 2 palavras curtas}`;
    case "manchete": return `{"titulo": ["LINHA 1 ate 16", "LINHA 2 ate 16"], "pilulas": [2 ou 3 beneficios ate 20 caracteres, minusculas], "nota": "legenda curtinha para a foto real do conteudo, ate 22 caracteres"}`;
    default: return "{}";
  }
}

/** Textos da camada pelo modelo de texto do sistema, só com o que o briefing/embalagem dizem. */
export async function gerarCamada(db: DB, p: Produto, tipo: string, layout: Layout, cena: string,
  brief: Record<string, any> | null, titulo: string | null): Promise<Camada> {
  const base: Camada = { versao: 1, layout, tipo, cena };
  if (layout === "nenhuma") return base;
  const { data: vs } = await db.from("produtos").select("nome").eq("sku_pai", p.sku).eq("ativo", true).limit(12);
  const variacoes = ((vs ?? []) as { nome: string }[]).map((v) => v.nome);
  const instrucao = `Voce escreve os textos curtos da ARTE de uma imagem de anuncio de marketplace da marca Bumi Pet Care (tom: divertido, acolhedor, direto; portugues do Brasil).
Produto: ${p.nome}
Titulo do anuncio: ${titulo ?? "(sem)"}
Tipo da imagem: ${tipo}
Beneficios permitidos (use SO estes, sem inventar e sem promessa medica): ${JSON.stringify(brief?.beneficios ?? [])}
Angulo de venda: ${brief?.angulo ?? "(sem)"}
Variacoes a venda: ${variacoes.length ? JSON.stringify(variacoes) : "(nenhuma)"}
Sem emoji, sem hashtag, sem exclamacao dupla. Nao prometa nada que nao esteja nos beneficios permitidos.
Responda SO com um JSON valido, sem comentario, neste formato:
${pedido(layout)}`;
  try {
    const modelo = await resolverModeloTexto(null);
    const txt = await claude(modelo, [{ type: "text", text: instrucao }], 600);
    const m = txt.match(/\{[\s\S]*\}/);
    const j = m ? JSON.parse(m[0]) : {};
    // sem emoji (as fontes da marca não têm) e manchete em maiúsculas
    const curto = (s: unknown, n: number) => String(s ?? "").replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "").replace(/\s+/g, " ").trim().slice(0, n);
    const caixaAlta = layout !== "titulo";
    if (Array.isArray(j.titulo)) base.titulo = j.titulo.slice(0, 2).map((s: unknown, i: number) => {
      const t = curto(s, 22); return caixaAlta || i === 1 ? t.toLocaleUpperCase("pt-BR") : t.toLocaleLowerCase("pt-BR");
    }).filter(Boolean);
    if (Array.isArray(j.itens)) base.itens = j.itens.slice(0, 4).map((i: Record<string, unknown>) => ({ icone: curto(i.icone, 12), titulo: curto(i.titulo, 24), sub: curto(i.sub, 30) }));
    if (Array.isArray(j.pilulas)) base.pilulas = j.pilulas.slice(0, 4).map((s: unknown) => curto(s, 22)).filter(Boolean);
    if (Array.isArray(j.passos)) base.passos = j.passos.slice(0, 4).map((s: unknown) => curto(s, 22));
    if (j.rodape) base.rodape = curto(j.rodape, 40);
    if (j.nota) base.nota = curto(j.nota, 26);
  } catch (e) {
    console.log(JSON.stringify({ evento: "ia_camada_falhou", sku: p.sku, tipo, erro: String(e).slice(0, 200) }));
  }
  return base;
}
