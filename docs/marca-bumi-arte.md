# Arte da marca Bumi nas fotos dos anúncios (21/dez/2026)

Decisão do dono depois do teste lado a lado (https://claude.ai/artifact/9DyMe9SzTXYX2F9NhZDsTv): para todo produto da
marca Bumi (`ia_produto.marca` com "bumi"), a IA de imagem faz SÓ a fotografia e a marca é aplicada pelo app.

- **Servidor (`ia-imagem-worker` v6 + `_shared/marca-bumi.ts`):** produto Bumi → o prompt da foto ganha o "MODO MARCA
  BUMI" (ignora headline, ícones, selos e barras do prompt salvo; reserva o espaço da arte por layout; proíbe texto) e,
  depois de gravar a cena, o modelo de texto escreve os textos da arte só com os benefícios do briefing → JSON em
  `ia-contexto/marca/bumi/camadas/<cena>.json` (o bucket das fotos só aceita imagem). Layouts: capas Shopee/atacado = selo "preço de ATACADO" + barra de variações; capa
  ambientada com texto = selo de título; capa limpa = nenhuma; benefícios = manchete + 4 placas com ícone; CTA =
  manchete + foto real em círculo + chamada final; passo a passo = grade 2×2 com números e a foto real no quadro 2;
  demais (uso, lifestyle, emocional, detalhe…) = manchete + pílulas. Fotos sem IA (`manual_`, `anuncio_`) e a capa
  branca do ML ficam de fora.
- **App (`src/lib/marcaBumi.ts`, `ArteMarca.tsx`):** quando a cena chega (gerada/aprovada) o app monta a arte
  (SVG com foreignObject → canvas, tudo em data URL) com o kit privado `ia-contexto/marca/bumi/kit/` (Sequia Grande,
  Toony Magic, Bolze Script, Racleys, logo, adesivos; só o módulo `ia` lê — as fontes não vão para o repositório
  público), grava `<cena>-marca-<versão>.png` e a linha passa a apontar para ela (aprovação, envio e aproveitamento
  seguem iguais). "textos da arte" em cada foto corrige os textos e monta de novo sem gastar IA.
- **Fotos reais do conteúdo:** são as fotos extras do produto (`ia_produto_extra.fotos_ref`, "+ Fotos" no topo do
  anúncio). Vão como referência para a IA e entram na arte (círculo do CTA, quadro 2 do passo a passo).
- Refazer a foto apaga a arte, a cena e o JSON anteriores.
