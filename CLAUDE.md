# Ottz Pet — App de Gestão Multi-canal

Contexto permanente do projeto. Leia antes de qualquer alteração.

---

## 1. O que é

App de gestão para um pet shop multi-canal (Shopee, Mercado Livre, Amazon,
TikTok Shop, Temu, Shein, Olist). Duas empresas operam nele: **Ottz Pet / ACZ
Pet** e **SVL Store / Sevilla**.

Não é um app de conteúdo — é **ferramenta de operação diária**. A equipe usa para
separar pedidos, imprimir etiquetas e decidir reposição de estoque. Bug em
produção trava gente na bancada. Trate mudanças em separação, etiquetas e login
com o cuidado correspondente.

**Stack:** React + Vite + TypeScript + React Query + Supabase (gerado pelo
Lovable). Repositório: `renansevilha-lab/code-to-canvas-41`.

---

## 2. Arquitetura — a regra mais importante

**A lógica de negócio mora no banco, não no front.**

O app lê views e chama edge functions. Cálculo de margem, CMV, imposto,
classificação, agregação — tudo é feito em Postgres. O front exibe.

Consequências práticas:

- **Nunca** recrie regra de cálculo em TypeScript. Se precisa de um número
  agregado, provavelmente já existe view ou função — pergunte antes de somar no
  navegador.
- **Nunca** some milhares de linhas no cliente. Além de lento, o PostgREST corta
  em 1.000 linhas por padrão e o resultado fica **silenciosamente errado** (já
  aconteceu: tela mostrava R$ 52 mil quando o real era R$ 170 mil).
- Alterações de schema, views e edge functions **passam pelo dono do projeto**.
  Há coisa em produção que a operação usa agora.

**Supabase:** projeto `vhogjofsxyhnyxdyglmq`. Edge Functions em Deno/TypeScript,
agendamentos via `pg_cron`.

---

## 2.1 Multi-conta ML/Amazon (31/ago/2026)

A tabela **`lojas`** é a fonte de canal/empresa/alíquota por `shop_id`. ML usa o
próprio `user_id` como shop_id (Ottz 1107117809). Amazon usa shop_id
**sintético** (seller_id é alfanumérico): **900001 = Amazon (ACZ Pet)**,
**900002 = Amazon (SVL Store)** — a verdade da conta segue em
`oauth_tokens_amazon.seller_id` e `pedidos.fonte='amazon:{cnpj}'`.

Regras ao mexer em função que usa token ML/Amazon:
- **NUNCA "pegar o token mais recente"** — com 2+ contas é roleta (mesma
  armadilha da regressão do Tiny multi-conta). Ou a função **loopa todas as
  contas** (ml-sync, ml-sync-wallet, fulfillment-sync, amazon-sync-*), ou
  escolhe o token pelo **`pedidos.shop_id`** (ml-etiqueta), ou **pina** na
  Ottz com `OTTZ_USER_ID = 1107117809` (ml-sync-ads, ml-sync-anuncios,
  ml-promocoes — tabelas deles não têm coluna de conta).
- `ml-notificacoes` é webhook PÚBLICO (verify_jwt=false): **não redeployar via
  MCP** (o deploy religa verify_jwt e derruba os webhooks do ML). Idem
  `amazon-oauth`/`ml-oauth` (callbacks de navegador): depois de qualquer deploy,
  desligar "Enforce JWT verification" no painel.
- Conexão de conta nova: ML = `ml-oauth?help=1` (upsert por user_id; trigger
  `trg_loja_ml_nova` cria a loja p/ user_id ≠ Ottz). Amazon = autoautorização no
  Portal do provedor de soluções (menu ˅ do app → token de atualização) e
  inserção manual em `oauth_tokens_amazon`.
- **Amazon: o `refresh_token` só funciona no aplicativo SP-API que o emitiu.**
  Token de um app + credencial de outro = LWA `unauthorized_client` (≠
  `invalid_grant`, que é token corrompido). Cada empresa tem seu app — Ottz
  "Ottz Analytics", SVL "SISTEMINHA I". Por isso a conta guarda o rótulo
  **`oauth_tokens_amazon.lwa_app_ref`** (ex.: `SVL`) e as credenciais ficam em
  secrets **`AMAZON_LWA_CLIENT_ID_<REF>` / `AMAZON_LWA_CLIENT_SECRET_<REF>`**
  (sem rótulo = secrets globais). **Nunca guardar client_secret no banco**: com
  ele fora, vazar a tabela não basta para usar o refresh_token.
- Alíquota de imposto vem de **`lojas.aliquota_imposto`** (crons 46 e 57), não
  mais escrita na mão por shop_id/CNPJ — conta nova nasce com o imposto certo.
- Função que processa várias contas precisa de **orçamento de tempo por conta**:
  com limite global, a primeira consome os 50s e a segunda fica sem nada
  (aconteceu na `amazon-sync-pedidos`; corrigido na v16).
- **Nunca consultar o banco por item dentro de laço de sync.** A
  `amazon-sync-pedidos` fazia 2 consultas por pedido só para saber se já o
  conhecia; como a SP-API devolve do mais ANTIGO para o mais recente, o
  orçamento acabava no meio e **o resto do período nunca era alcançado** — a
  conta nova ficou com 16 dias vazios no meio de agosto e o sync **reportava
  sucesso**. v18 faz a checagem em LOTE (2 consultas por página de 50): a
  chamada do cron caiu de estourar 50s para 24s com 129 pedidos.
  Auditar cobertura com **`?debug=contar&de=YYYY-MM-DD`** (compara quantos a
  Amazon diz existir × quantos há no banco) e preencher buraco com
  `?modulo=pedidos&conta=<seller|cnpj>&de=...&ate=...`. Atenção: no timeout
  interno o `nextToken` é zerado, então `faltou_pagina:false` **não** prova que
  terminou — olhe o array `erros`.

## 2.1.1 Token vencido em silêncio (10/set/2026)

`ml-refresh-token` **devolve 200 mesmo quando o refresh falha** (o resultado
vai só no corpo: `falhas`/`resultados`), então o cron marca "succeeded" e
ninguém vê. Uma falha transitória do ML às 16:00 deixou o token da Ottz
**vencido por ~1h**: `ml-etiqueta` respondia "conta NÃO conectada (contas:
1299638625)" — só a Bumi sobrava na lista de válidos — e a bancada achou que a
impressão em massa "não funcionou". Defesas: cron `ml-refresh-token` passou de
2h para **30 min** (retenta sozinho; só renova quem vence em <60 min), e a
`view_tokens_saude` (ML/Shopee/Tiny/Amazon: `situacao` vencido/vencendo/ok) é
vigiada pelo watchdog `etiquetas-saude?modulo=verificar` (20 min) com alerta
no canal erros e cooldown de 2h. Diagnóstico rápido: `select * from
view_tokens_saude`; cura: `ml-refresh-token?force=1` (ou `?user_id=`).
**Segunda queda (12/set/2026) — o banco travado no minuto cheio:** o refresh
no ML funcionava, mas a gravação em `oauth_tokens_ml` morria em "DB: Gateway
Timeout" 6 rodadas seguidas (11:00→13:30 UTC) e o token venceu de novo.
Causa: às :00/:15/:30/:45 rodam juntos `refresh-margem-incremental` (20–27 s,
reescrevia ~900 pedidos por rodada sem checar mudança), `cmv-congelar-novos`
(11–21 s) e o refresh das matviews, com o banco em 511 MB (acima do teto);
todo cron que caía nesse segundo levava timeout (Tiny, Amazon, ML). Feito:
`ml-refresh-token` v16 com **retry 3× no select/update + aviso no Discord**
(canal erros) e cron movido para **`7,37`** com `Authorization: Bearer`
(deploy religou o verify_jwt); `refresh-margem-incremental` movido para
`4,19,34,49` e os UPDATEs de imposto/renda ganharam `IS DISTINCT FROM` (só
reescreve o que mudou); `cron.job_run_details` encolhido (retenção 3 dias,
truncate+reinsert). Sintoma no app: **Pedidos Integrados "não puxa" o ML** —
a `view_margem_pedido_v2` exige `escrow_atualizado_em`, que só o
`ml-sync?modulo=pedidos-detalhes` preenche; com token vencido os pedidos
entram em `pedidos` mas não aparecem no PI. Cura: `ml-refresh-token?force=1`
→ `ml-sync?modulo=pedidos&dias=2` → `ml-sync?modulo=pedidos-detalhes&max=80`.
**Mesma armadilha no Tiny (16:00 UTC do mesmo dia):** `tiny-refresh-token-auto`
rodava `0 * * * *` sem auth; o token do Tiny dura 4 h, três `:00` seguidos
com "Erro ao ler tokens: Gateway Timeout" e o `processar-abertos` parou de
aplicar TAG/aprovar ("Tiny API 401 em /pedidos", 6 candidatos presos por 1 h).
Movido para **`13,43`** com Bearer; `amazon-refresh-token-auto` para
`3,23,43`; `cmv-congelar-novos` para `6,21,36,51`; `refresh-kpi-pedidos-dia`
para `8,28,48`. **Regra: cron de renovação de token NUNCA no minuto :00/:15/
:30/:45** (19 jobs disparam em `0 * * * *`). Cura: `POST tiny-refresh-token`
(renova as duas contas) e `tiny-separacao?modulo=processar-abertos&canal=
shopee` para destravar a fila.

## 2.1.2 Custos do Full/ML pela API de faturamento (verificado 10/set/2026)

`GET /billing/integration/monthly/periods?group=ML&document_type=BILL` lista os
períodos (13 disponíveis); `GET /billing/integration/periods/key/{YYYY-MM-01}/
group/ML/details?document_type=BILL&limit=150&offset=N` devolve **cada
cobrança** com `charge_info.detail_sub_type`/`transaction_detail`, valor e, nas
tarifas por venda, `sales_info[].order_id`. Agosto/2026 (5.154 lançamentos):
CFFE envio extra R$ 10.076 · CVVML custo por vender R$ 4.869 · PADS Product Ads
R$ 4.059 · CXDE R$ 1.709 · **CFCBE coleta Full R$ 842** · **CFWA armazenamento
Full R$ 340 (892 lançamentos, sem order_id — custo do período)** · CFBA estoque
antigo Full R$ 75 · CFPB inconformidade Full R$ 48; BONUS (B*) são estornos.
Rate limit: 429 fácil — paginar com pausa (~0,6 s) e retry. Não há endpoint de
summary. `GET /shipments/{id}/costs` dá o custo do envio por pedido
(`senders[].cost`, com desconto obrigatório). **Ainda NÃO sincronizado** —
proposta: edge fn `ml-sync-billing` → tabela `ml_billing_detalhes` (period_key,
detail_id PK, sub_type, descricao, valor, order_id, data) → DRE (armazenamento/
coleta como despesa do mês; tarifas por pedido conciliam com `pedidos`).

## 2.1.3 Financeiro — o que foi ligado em 10/set/2026 (itens do dono)

- **Custos do Full no DRE (ML + Shopee):** `ml-sync-billing` (cron jobid 104,
  a cada 10 min) espelha o faturamento do ML em `ml_billing_detalhes` (PK
  `detail_id`; estado por conta/período em `ml_billing_sync_estado`; período
  ABERTO é relido a cada rodada, fechado é definitivo). `view_dre_custos_full`
  = ML sub-tipos CFWA/CFCBE/CFBA/CFPB (armazenamento, coleta, estoque antigo,
  inconformidade; B* = estorno) + Shopee `transacoes_carteira.tipo='taxa_servico'`
  com "relacionado ao Full"/"Estoque na Shopee" (SBS). Linha "Custos Full (ML /
  Shopee)" na `view_dre_mensal` (`custos_full`) e no `/dre`, com drill.
- **Shopee Acelera:** taxa da antecipação (`tipo='antecipacao_taxa'`,
  FAST_ESCROW_DEDUCT) é descontada na carteira DEPOIS do escrow — não está no
  `recebido_estimado`, logo não estava em lugar nenhum do DRE (jul/26: R$ 4,5 mil;
  set/26 até dia 10: R$ 5,8 mil). `view_dre_acelera` → coluna `acelera` e linha
  "Antecipação Shopee Acelera". Baseline: total_despesas novo = antigo +
  custos_full + acelera, ao centavo.
  **Corrigido em 29/out/2026 (opção A do dono):** NÃO existe taxa de antecipação na carteira — o
  FAST_ESCROW_DEDUCT ("Ajuste do Shopee Acelera") é acerto do adiantamento. Em pedido cancelado/devolvido
  é a Shopee pegando de volta o adiantado (na mediana o pedido inteiro; a receita já entra zerada/reduzida),
  então o DRE contava a devolução duas vezes. `view_dre_acelera.taxa` agora só soma os ajustes de pedidos
  que NÃO estão em `shopee_devolucoes` nem CANCELLED/TO_RETURN/UNPAID (colunas novas `ajuste_bruto`,
  `devolvido_cancelado`, `lancamentos_devolvidos`). Mai–set: R$ 18.226,86 → R$ 6.661,33; o resto do DRE
  idêntico (baseline `_bkp_dre_mensal_acelera_29out`, SQL em `docs/dre-acelera-sem-devolvidos.sql`). O que
  sobra (pedido concluído pago 3–15% abaixo do adiantado, sem relação com os dias) pode não ser custo
  também — só o extrato do Acelera no Seller Center confirma. Resgates × escrow dos pedidos cobertos: 1–3%
  de diferença para os dois lados, dentro do ruído.
- **Amazon FBA:** a taxa por unidade (FBAPerUnitFulfillmentFee) já entra em
  `pedidos.taxa_servico` via `amazon-sync-financas` (dedução do pedido). Taxa de
  ARMAZENAMENTO mensal (ServiceFee "FBAStorageFee") não é capturada — está na
  Finances API `listFinancialEvents` (ServiceFeeEventList) e não no evento do
  pedido. Pendente.
- **Fornecedor agrupado no DRE:** `dre_fornecedor_grupo(fornecedor_nome PK,
  grupo)`; `view_dre_despesas_detalhe.grupo` = coalesce(grupo, btrim(nome)). O
  drill do `/dre` agrupa por `grupo` (uma linha com total e contagem, expansível)
  e cada lançamento tem "agrupar". Kevin (33 diárias/mês) virou "Salário Kevin
  (diárias)" e passou a `Pessoal` na `categoria_despesa_dre` (era "a
  classificar"); "Renan Sevilha" ≡ "Renan Sevilha Marangoni".
- **Conta a pagar criada pelo app (com boleto/NF):** `tiny-contas-pagar`
  (`modulo=contatos&q=` busca contato; `modulo=criar` POST → `POST
  /contas-pagar` do Tiny, que exige `contato.id`, `valor>0`, `dataVencimento`;
  400 do Tiny volta em `validacao`) e espelha em `contas_pagar` na hora
  (`fonte='app'`). Anexo vai ao Storage bucket `contas-pagar-docs` (policy
  anon/authenticated) + `contas_pagar_anexos(tiny_id, tipo boleto|nf|outro,
  storage_path)`. Botão "Nova conta a pagar" em `/contas-pagar`. **Não** existe
  upload de anexo para o Tiny pela API (o PDF fica só no app).
- **OC × NF do fornecedor:** `compras-sync?modulo=nf` (cron `compras-sync-nf`,
  :12/:42) espelha `GET /notas?tipo=E` em `compras_nf_entrada` + `compras_nf_itens`
  (o `codigo` do item da NF é o nosso SKU quando o produto está mapeado no
  Tiny; NF de retorno do Full — EBAZAR/MERCADO LIVRE — e de pessoa física entram
  com `ignorar=true`). Conciliação automática: OCs do mesmo `fornecedor_id`
  (contato) até 90 dias antes; score = fração dos SKUs da NF na OC (≥0,5 →
  `auto_sku`; senão OC única → `auto_fornecedor`). `view_compras_conciliacao`
  (NF × OC, Δ valor, itens divergentes) e `_itens` (qtd/preço OC × NF por SKU).
  Painel "NF do fornecedor × ordem de compra" em `/compras` com vincular/
  desvincular manual (`match_metodo='manual'`). **Frete (CT-e) ignorado (12/nov/2026):** gatilho `trg_compras_nf_marca_frete` (BEFORE INSERT) marca `ignorar` nas notas de SHPS/SHPX (Shopee), TikTok Logistics e sem fornecedor abaixo de R$ 100 — ~9,3 mil "Serviço CTe" de R$ 2–15 que poluíam a busca (a regra da função não casava "SHPS"); as listas que filtram `ignorar = false` (Produção › Entrada pela NF, Compras) ficam só com fornecedores. SQL em `docs/compras-nf-ignorar-frete.sql`. **Escrita em LOTE** nos
  cabeçalhos (a v3 fazia 1 update por NF: 274 NFs = 74 s sem chegar aos itens).
- **Conciliação de devoluções/reembolsos:** `view_conciliacao_devolucoes`
  (Shopee `shopee_devolucoes` + ML cancelados/parcialmente reembolsados ×
  carteira por `pedido_id` × `devolucoes_recebidas` × `notas_cancelados`).
  Só view, sem tela ainda. Semântica: na Shopee o reembolso antes da liberação
  é descontado no próprio escrow (`pedidos.escrow_reembolso`) e NÃO passa pela
  carteira; ML `REFUND_MP`/`CANCELLED_MP` têm `pedido_id` (397+82 em 90 dias),
  Shopee `ressarcimento`/`estorno_credito` NÃO têm (48+29) — são créditos por
  item perdido no armazém, sem pedido.

## 2.1.5 Sessões paralelas em 11/set — o que ficou e o que foi sobrescrito

Duas sessões (dois PCs) implementaram os mesmos 4 pedidos ao mesmo tempo. O
que vale hoje:
- **Chat Shopee em massa:** a versão da outra sessão (`shopee-chat` v3, tabela
  `shopee_mensagens`, `MensagemLoteDialog`). A tentativa desta sessão foi
  bloqueada pelo classificador e sua tabela `shopee_chat_envios` foi apagada.
- **Ignorar fornecedor:** `contas_pagar_ignorar` + trigger + RPCs (outra
  sessão). A alternativa `contas_pagar_exclusoes` desta sessão foi apagada e o
  `tiny-sync-contas-pagar` voltou ao código original (v21 = v19 sem a rpc).
  Em `/contas-pagar`, o ícone ⃠ da linha chama `ignorar_fornecedor_contas_pagar`
  e o painel "Regras" lista/reativa.
- **Recorrência — DUAS formas, complementares:** (a) `repetir_meses` no
  diálogo "Nova conta" cria N meses de uma vez; (b) regra em
  `contas_pagar_recorrentes` (ícone ↻ na linha) gera todo mês pelo cron
  `contas-pagar-recorrentes` (12:00 UTC) via `tiny-contas-pagar?modulo=
  recorrentes-gerar` (`&dry=1` para prévia). **A `tiny-contas-pagar` v4 tem as
  duas**: o deploy da v3 desta sessão havia sobrescrito a v2 da outra (o front
  já mandava `repetir_meses` e a função ignorava). Lição: antes de redeployar
  uma função, `get_edge_function` e compare o cabeçalho — CLAUDE.md §10.
- **DRE custo fixo sem/com ADS:** front da outra sessão; a coluna
  `view_dre_mensal.custo_fixo_sem_ads` desta sessão ficou (redundante, inofensiva).

## 2.2 Receita fantasma — cancelamento que não chega ao espelho

O sync de rotina do ML roda com `dias=2` (custo). Pedido **cancelado depois
disso** nunca era reconferido e seguia contando como venda válida para sempre.
Revarrer por data de **criação** é caro e nunca cobre o período todo.

A forma certa é pedir ao marketplace os pedidos **atualizados**, não os criados:
`ml-sync?modulo=status&dias=N[&dry=1]` usa
`/orders/search?order.date_last_updated.from=<iso>`. Ele corrige **apenas
campos de estado** (`status_pedido`, `valido`, `motivo_cancelamento`) — não
encosta em valor, frete ou escrow — e faz a checagem em lote.

Validação de que o filtro vale: em `dry=1` o campo `mais_antigo_criado` deve
vir **antes** da janela (medido: janela de 30 dias devolveu pedido criado em
05/abr). Achado em 31/ago: **30 pedidos da Ottz corrigidos, R$ 1.270 de receita
fantasma** (motivos `buyer_cancel_express`, `mediations`,
`shipment_not_delivered`). Rode `dry=1` antes de aplicar.

## 2.1.4 Itens do dono (10/set/2026, noite — 2ª leva)

- **Mensagem em massa aos compradores Shopee por TAG de lote:** edge fn
  `shopee-chat` (`probe` = o app tem escopo `sellerchat` nas DUAS lojas —
  confirmado; `preview&tag=` lista os pedidos Shopee do lote com
  `buyer_user_id` via `get_order_detail?response_optional_fields=buyer_user_id`
  — o id do comprador NÃO está no espelho; `enviar&tag=&confirmar=1` com body
  `{texto}` → `sellerchat/send_message` 1×/pedido). Dedupe em
  `shopee_mensagens(order_sn, texto_hash)`; para no 1º erro de escopo/rate.
  Front: menu ⋮ do lote em Separação › "Mensagem aos clientes (Shopee)"
  (`MensagemLoteDialog`, modelos + confirmação com contagem). ML fica de fora
  (não há chat vendedor→comprador na API).
- **Conta a pagar recorrente:** `tiny-contas-pagar` v2 aceita `repetir_meses`
  (2–36) → N POSTs `/contas-pagar` no Tiny, um por mês, mesmo dia (mês curto =
  último dia), histórico "(n/N)"; para no 1º erro e devolve 207 com as já
  criadas. A v3 do Tiny **não tem recorrência nativa**. Checkbox "Repetir
  mensalmente" no diálogo "Nova conta a pagar". Nunca testado ponta a ponta
  com conta real (o `criar` simples também não).
- **DRE: custo fixo sem ADS → ADS → custo fixo total (com ADS).** Só
  apresentação em `dre.tsx` (`total_despesas` da view já inclui ADS).
- **"Apagar definitivamente" contas irrelevantes do Tiny:** tabela
  `contas_pagar_ignorar(fornecedor_nome)` + **trigger BEFORE INSERT em
  `contas_pagar`** que descarta a linha (RETURN NULL) — o sync de 15 min não
  precisa mudar e a conta some de tudo que lê o espelho (DRE, /contas-pagar,
  fluxo). RPCs `ignorar_fornecedor_contas_pagar(nome, motivo)` (grava a regra
  + apaga o que já entrou) e `reativar_fornecedor_contas_pagar(nome)` (o
  próximo sync traz de volta). Ação no popover "agrupar" do lançamento no
  drill do `/dre`. Diferente do `dre_conta_override.excluir` (1 lançamento, só
  DRE).

## 3. Objetos do banco que o front usa

### Existem e devem ser usados

| Objeto | O que entrega |
|---|---|
| `dashboard_visao_geral(data_inicial, data_final)` | 1 linha: vendas, custo_total, margem_contrib, margem_pct, pedidos, produtos, ticket_medio, projecao_vendas, cobertura_pct + **ads, lucro_pos_ads, lucro_pos_ads_pct** (19/set). ADS = `shopee_ads_diario` + `ml_ads_diario` no período, a MESMA definição do DRE (`view_dre_ads_marketplace`) — conferido ao centavo em jul e ago; **não** usa `view_canais_diario`, que junta o ADS do ML sem filtrar shop_id e duplicaria no dia em que a SVL do ML entrar em `pedidos_validos`. Amazon não tem ADS integrado e fica de fora. **Sem quebra por canal** |
| `view_kpi_pedidos_dia` | **MATERIALIZADA** (refresh a cada 10 min). Agregada por dia/canal/empresa/marketplace: pedidos, venda, venda_bruta, comissao_total, frete_vendedor, custo_prod, imposto, custo_total, recebido_estimado, margem, margem_pct, itens, itens_sem_cmv, cobertura_cmv_pct. **Não tem coluna de ADS** — cobre só Shopee e Mercado Livre. Para ADS por canal, fonte separada |
| `view_margem_pedido_v2` | Uma linha por pedido, com margem completa. Use `select` só das colunas exibidas + paginação |
| `view_ads_anuncios` | Uma linha por anúncio (30 dias): investimento, vendas, roas, acos, ctr, cpc, `classificacao_roas`, `teve_gasto`, foto, sku_pai |
| `view_ads_resumo` | Contadores por classificação de ROAS |
| `view_separacao_pedidos` | Fila de separação — **só situação 1** (ver armadilha na seção 5) |
| `view_tendencia_categoria / marca / produto` | Atual vs anterior por chave, com coluna `empresa` |
| `view_amazon_dashboard` | Linha a linha de pedido Amazon (sem agregado pronto) |
| `estoque_fulfillment` | Estoque nos CDs (Amazon FBA, ML Full, Shopee SBS) por marketplace/CD/sku_marketplace: sellable, reserved, in_transit, unsellable. Populada por `fulfillment-sync` (cron). Base do motor de reposição. Fonte da aba **Fulfillment › Inventário** |
| `view_reposicao_full` | Motor de reposição por SKU interno **e por conta** (`shop_id`/`empresa`, 17/set/2026 — as contas não compartilham estoque no CD: Amazon ACZ×SVL, ML ACZ×SVL, Shopee Ottz×Bumi; envios abertos casam por `fulfillment_envios.empresa`, null = ACZ Pet; filtro Ambas/Ottz/SVL na tela): estoque_full, em_transito, **em_envio_aberto** (unidades planejadas nos envios ABERTOS de `fulfillment_envios` — status != enviado, não arquivados — descontadas da necessidade/sugestão/cobertura; envio marcado enviado sai e vira in_transit no sync), cobertura_atual_dias, cobertura_alvo_dias, necessidade, **sugestao_envio**, estoque_empresa. **Prazo de agendamento (27/out/2026, dono):** `cobertura_alvo_dias` = cobertura-base + `prazo_envio_dias` e a necessidade/sugestão cobrem os dois — regra em **`config_prazo_full`** (por SKU, ou por marketplace com `peso_acima_kg`; hoje Amazon com peso > 4 kg = 14 dias, "envio de pesado leva pelo menos 2 semanas para ser agendado"); peso = soma dos componentes do kit ou `produtos.peso_bruto`; colunas novas no fim `cobertura_base_dias`, `prazo_envio_dias`, `prazo_origem`, `peso_kg`. Na tela, Urgente = cobertura < max(7, prazo). SQL em `docs/reposicao-prazo-agendamento.sql`; antes em `_bkp_reposicao_full_27out`. Fonte da aba **Fulfillment › Reposição** |
| `view_reposicao_skus_alvo` | Lista de SKUs-alvo da reposição |
| `dashboard_desempenho(p_de, p_ate)` | **Dashboard › "Desempenho do período"** (21/out/2026, design "Visão geral"; SQL + rollback em `docs/dashboard-desempenho.sql`; tela `src/components/dashboard/DesempenhoPeriodo.tsx`, no TOPO do Dashboard; formatação comum em `dashboard/formato.ts`). Os cartões seguem lendo `dashboard_visao_geral` + `view_canais_diario` (série e canais) + `view_metas_realizado` (meta e ACOS do mês, selo "mês") + `vendas_por_sku/marca` + `mv_anomalias`; a função dá o resto, cada parte com `exception` própria: `horas` (receita/margem/pedidos por hora BRT da `view_margem_pedido_v2` quando o período é 1 dia, ~0,1 s), `ads_lojas` (`ads_metrica_loja_dia`: ontem gasto/ROAS/pós-ADS × 7 dias gasto/TACOS/pós-ADS), `ads_metas` (resumo de `ads_metas_situacao()`, ~0,45 s) e `relatorios` (último destaque de cada agente; o corpo fica em `/relatorios` — a seção de relatórios saiu do Dashboard e virou bloco recolhível). Saíram do Dashboard: cartões antigos, Top SKUs por margem, painel de metas, cartões detalhados por canal (o ACOS mês a mês virou recolhível). **21/out — `mv_canais_diario` corrigida** (`docs/canais-diario-ads-ml-por-loja.sql`): o ADS do ML (só da conta ACZ, `ml_ads_diario` sem conta) caía também na conta SVL do ML nos dias em que ela vendia (R$ 4.271 a mais em 180 d); agora só `shop_id 1107117809`; e as contas SVL do ML/Amazon ganharam o rótulo certo ("Mercado Livre · SVL Store", "Amazon · SVL Store"). `view_canais_sem_integracao` deixou de listar `[SVLL] Mercado Livre` (já vem pela API desde mai; repetia os mesmos pedidos). ⚠ "Hoje" compara com o dia de ONTEM inteiro (regra antiga, `periodoAnterior`), então os deltas de hoje saem sempre negativos até a noite |
| `dashboard_posicao_empresa()` + `dashboard_pede_decisao()` | **Dashboard › "Posição da empresa"** (21/out/2026, design "Visão geral"; SQL + rollback em `docs/dashboard-posicao.sql`; tela `src/components/dashboard/PosicaoEmpresa.tsx`, ABAIXO do Desempenho do período — ordem pedida pelo dono). Posição: caixa (saldo das carteiras Shopee — o ML não informa saldo pela API) e a receber por carteira de **`mv_carteira_saldo`** (retrato da `view_carteira_saldo`, que custa ~4 s; cron `carteira-saldo-refresh` `17 * * * *`), contas a pagar (atrasado / 7 / 30 dias, `view_fin_contas_pagar`) e fluxo dos próximos 30 dias (saldo = caixa de hoje + acumulado da `view_fluxo_caixa_diario`, a MESMA conta da /fluxo-caixa; pior dia e maior saída). Cada bloco tem `exception` próprio (`{"erro"}`) para falhar sozinho. Pede decisão = só alertas de NEGÓCIO com problema, por gravidade: contas atrasadas, caixa projetado negativo, ADS no prejuízo ontem (`ads_metrica_loja_dia`), ruptura (R$/dia) e parado (`dashboard_estoque_valor`), meta do mês e ACOS (`view_metas_realizado` todos), receita sem custo (`mv_anomalias`). Valores em número; o front formata. As duas juntas: 135 ms |
| `dashboard_estoque_valor()` → `mv_estoque_valor` | **Valor em estoque a custo** (21/out/2026, para o Dashboard "Posição da empresa"; SQL + rollback em `docs/estoque-valor.sql`). MV 1 linha por produto FÍSICO (simples/variação): depósito da empresa = Geral do `estoque_tiny` (ou `produtos.estoque` do cadastro para quem não está lá — 259 SKUs; pode incluir o depósito Amazon do Tiny) + Fulls do `estoque_fulfillment` (disponível + reservado + a caminho, **kit aberto nos componentes**; os depósitos Full do Tiny NÃO entram — ML/Shopee vêm negativos e o da Amazon não bate com a Amazon) × `produtos.custo`; venda 30 d com kit aberto (mesma regra da `vendas_por_sku`, reescrita com nomes completos porque ela não fixa search_path e falha no cron); situação = a do agente de compras (`ads_cobertura_sku`) ou, fora dele, a mesma regra (sem giro / excesso > 120 d). A função devolve jsonb: total, empresa × Fulls por marketplace, parado (excesso/sem giro), ruptura (unidades/dia e **receita/dia em risco**), cobertura média, 5 que mais prendem dinheiro, sem custo, atualizado_em. 14 ms. Refresh cron `estoque-valor-refresh` `52 11,21 * * *` (depois do estoque dos Fulls). 21/out: R$ 557,6 mil (empresa 505,8 + Fulls 51,8); parado R$ 284 mil (excesso 169,5 / sem giro 114,5 — inclui insumos como fita e envelope); ruptura 367 un/dia ≈ R$ 7 mil/dia. ⚠ o `venda_dia_em_risco` do relatório de compras (360) é em UNIDADES, não R$ |
| `ml_ads_diario` | ADS do ML por DIA (gasto, cliques, vendas atribuídas). Construída pelo `ml-sync-ads?modulo=diario` (a API só agrega por campanha; 1 request/dia). Cron `ml-ads-diario` 1×/dia re-sincroniza 8 dias (o ML reatribui vendas retroativamente). Histórico: 26/mai/2026+ (API recusa >90 dias). Alimenta ADS do ML em `view_dre_mensal`, `view_dre_ads_marketplace`, `view_canais_diario` e `view_metas_realizado` |
| `ml_ads_campanha_diario` | ADS do ML por **campanha/dia** (PK data+campaign_id; só campanhas com gasto/clique/venda no dia). Mesmo `modulo=diario` (v5) — soma por dia = `ml_ads_diario` ao centavo nos dias fechados. Histórico desde **06/jul/2026** (API recusa >90 d). Backfill sem mexer no DRE: `&so_campanha=1` (não regrava `ml_ads_diario`) |
| **Agente de ADS** (`ads_*`, 06/out/2026) | Motor no banco — o agente **só analisa e sugere**, nunca escreve em API de marketplace. **`ads_anuncio_snapshot`** (entrega 1): retrato diário (dia BRT) por anúncio (`variacao_id=''`) e variação Shopee: preço efetivo × `preco_original`, `em_promocao`, estoque, status, health/catálogo/visitas_30d (ML), `fonte_atualizada_em` (idade do dado). Só quem a sync tocou recentemente (Shopee 48 h, ML 30 h — o espelho guarda anúncio fora do ar). ML: `price` do item é o CHEIO; o promocional vem de `ml_promocao_itens` started. Gravado por `ads_snapshot_capturar(p_data)` (cron **140** `ads-snapshot-diario` `30 10 * * *`). Para o catálogo Shopee cobrir a loja inteira por dia, a `shopee-sync-ads?modulo=catalogo` (só anúncios não tocados em 24 h, ~200/rodada) ganhou rodadas extras: crons **141–146** (Ottz 03:00/03:30/04:30, SVL 03:15/03:45/04:45 UTC). **Métricas** (entrega 2, MVs de anúncio e campanha com **60 d** — eram 90, cortadas em 06/out para caber no teto do banco, 40,7 MB → 10,5 MB, resultados idênticos; loja segue 90 d; refresh `ads_metricas_atualizar()` ~13 s, cron **147** `ads-metricas` `20 9 * * *`): `ads_metrica_loja_dia` (Shopee = `shopee_ads_diario`; ML = soma das campanhas; + venda/margem da loja de `view_kpi_pedidos_dia`, `tacos`, `margem_pos_ads`, `cobertura_campanhas`), `ads_metrica_campanha_dia` (Shopee cobre ~87–94% do gasto da loja), `ads_metrica_anuncio_dia` (venda/margem rateadas da `view_margem_pedido_v2`; Shopee `nivel='anuncio'` por item_id; ML `nivel='sku'` — `pedido_itens` não tem MLB e 41% da receita é de SKU com >1 MLB). `vendas_ads` = base do ROAS do gabarito: Shopee `gmv_direto`, ML `vendas_total`. `provisorio` = últimos 2 dias (reatribuição). Validado ao centavo contra o relatório id 3 (28/09–04/10). **Não somar anúncio com campanha** (granularidades diferentes). Shopee: `gmv_direto` ≈ venda da loja (a Shopee atribui quase tudo ao ADS) — ler `tacos`, não só ROAS. `classificar_roas` ganhou `search_path=public` (PG17 roda MV com search_path restrito). **Entregas 3–5 (06/out):** `ml_ads_anuncio_diario` (ADS do ML **por MLB**/dia via `product_ads/ads/search`, ml-sync-ads v6 `modulo=anuncios`, cron **148** `5 9 * * *`, histórico desde 07/jul; soma = campanha) entra em `ads_metrica_anuncio_dia` (ML `nivel='anuncio'` só com ADS — venda real do ML segue por SKU). **Alertas:** config `ads_config_alertas` (linha única; `queda_pct` 30, `dias_consecutivos` 2, janelas 7/28, `min_gasto_dia` 5, `min_impressoes_dia` 200, `roas_ruim_dias` 3, `estavel_pct` 10); `ads_comparativo_em(data)` (formato longo; base de cada dia = dias anteriores, % sempre de absolutos; série densa por UNION+GROUP BY — join com CTE fazia o planner varrer 45 mi de combinações) + view larga `ads_comparativo_anuncio`; `ads_alertas_em(data)` / view `ads_alertas` (D-1): queda_impressoes/ctr/conversao/vendas, gasto_sem_venda, orcamento_esgotando, anuncio_parado, queda_loja (diário **e semana×semana** — a regra diária perdia o caso ML de 05/10). Severidade por posição da venda base na loja. ~1,7 s. **Diagnóstico** `ads_diagnosticar(mkt, anuncio, data)` → jsonb de causas (variação sem estoque, preço subiu, saiu de promoção, campanha/orçamento, ruptura full/empresa/estoque crítico — kits explodidos em `produto_kits`, health/catálogo/visitas ML; `historico_insuficiente` até o snapshot ter 7 dias). Cobertura lida de `ads_cobertura_sku` (MV diária da `view_cobertura_fornecedor`, que custa ~1,8 s por consulta). **Margem** `ads_margem_anuncio` (MV, 30 d D-30..D-1, mesma fonte do PI; `situacao` prejuizo/apertado/saudavel/folgado, `roas_enganoso`). `ads_metricas_atualizar()` refresca as 5 MVs. Faixas de ROAS (`config_roas_faixas`) são calibradas para a Shopee — o ML (~8x) fica "ruim" sempre; por isso `gasto_sem_venda` por ROAS só vale por anúncio |
| **Agente de ADS — relatório** (entregas 6–10, 06/out/2026) | **Tendências:** MV `ads_tendencia_semana` (**5** semanas ISO completas, idx 0..4 — eram 9, cortadas em 06/out; `ads_tendencias` só usa idx 0..4; SKU vendido + anúncio) + view `ads_tendencias` (subindo/caindo = 3 variações semanais ≥10% na mesma direção em receita ou cliques; organico_sem_ads = top 30% da loja sem gasto; ctr_alto_orcamento_limitado; sazonal = semana × mesma semana do mês anterior; 15 por bloco; `semanas` = sparkline). **Alertas gravados** em `ads_alertas_dia` por `ads_alertas_gravar()` (cron `ads-alertas-gravar` `45 10 * * *`, depois do retrato); `ads_alertas_do_dia(data)` lê o gravado ou calcula ao vivo. **Sugestões** `ads_sugestoes_em(data)` / view `ads_sugestoes` (pausar só com ruim nos últimos 7 dias com gasto + prejuízo + gasto 30d ≥ R$50 + CMV confiável; reduzir; aumentar = +20% sobre o gasto do próprio anúncio; repor/renovar/revisar_preco do diagnóstico; revisar_lance; criar_campanha; verificar; sem contradição por anúncio). **Relatório** `ads_relatorio_diario(data)` → jsonb `versao 'v1'` (~1,1 s com alertas gravados; totais batem ao centavo com shopee_ads_diario/ml_ads_diario) + `view_ads_relatorio_cards`. **Card** `src/components/relatorios/RelatorioAds.tsx` (agente `ads` no mapa `src/components/relatorios/agentes.ts`; registro v0 → só a versão completa). **Tela /relatorios (design "Faixa Hoje" do Claude Design, 06/out):** faixa com o último relatório de cada agente (destaque, 3 mini-KPIs, "Pede decisão" tirado do `resumo` — ou de `resumo.decisoes[{tom,o_que,detalhe,sku}]` se o agente mandar pronto) + painel do detalhe abaixo (no celular, dentro do card) + histórico por agente (abas com contagem do período; os de HOJE ficam só na faixa). Tokens `--rl-*` em `.rl-ui` (styles.css, claro/escuro); modal da versão completa em papel branco (`.relatorio-html.rl-papel`). Mesma seção na Visão Geral (`#relatorios`). **Skill** `agentes/agente-ads/SKILL.md` (pacote `agente-ads.skill`): grava em `relatorios_agentes` (on conflict agente+data; sem categoria/título — o gatilho preenche), sem e-mail. ⚠ `config_roas_faixas.acos_alvo` está em **5** (este doc dizia 20) — com 5% quase toda campanha ML vira "reduzir"; confirmar com o dono |
| **Rateio de ADS por SKU** (`view_shopee_ads_sku` → `_sku_total` → `view_margem_pos_ads` / `view_produtos_dashboard`, corrigido 06/out/2026) | **Regra (Renan):** o gasto de um anúncio é rateado pela **venda real de cada SKU vendido naquele anúncio e loja** (SKU vendido = `sku_filho`, ou `sku_pai` sem variação); anúncio com gasto e sem venda → gasto no `sku_pai`. Antes: a receita da variação era buscada por `pedido_itens.sku_pai` (= agrupador), sem `shop_id`, e anúncio sem variação ficava fora → a variação que "emprestava" receita de outro anúncio levava 100% do gasto do pai (SKU 15988: −R$ 1.750 pós-ADS que era +R$ 259) e **só R$ 10,6 mil dos R$ 36,7 mil** de gasto Shopee em 30 d chegavam ao Dashboard/`/produtos-margem`. Agora o rateado soma o gasto real ao centavo. As duas views de produto agrupam venda pelo SKU vendido (o `cmv_unitario` por `sku_pai` também saía errado) |
| `produtos.foto_capa` | Imagem do produto por **SKU interno**, lida do **Tiny** (`anexos[0].url` do PRÓPRIO registro — variação = registro filho com foto própria; o pai não empresta foto). Atenção: 3.255 linhas — nunca puxar tudo (corte de 1.000 do PostgREST); buscar só os SKUs visíveis com `.in()` |
| `view_foto_produto` → `mv_foto_produto_v2` | **Tiny PRIMEIRO, marketplace só se o Tiny não tem** (decisão do dono, 16/set/2026). Coluna `origem` (tiny/shopee/ml). A antiga só reconhecia `anexos.tiny.com.br`; os anexos novos do Tiny estão em `s3.amazonaws.com/tiny-anexos-us/` e 915 SKUs caíam na foto da Shopee/ML tendo foto no Tiny. Refresh 3/3 h (cron `mv-foto-produto-refresh`). O fallback Shopee para variação é a imagem do ANÚNCIO (pai) — imagem por model exigiria guardar `image` do `get_model_list` no catálogo; hoje só 25 variações ativas caem nisso. Foto trocada no Tiny chega pelo cron **`tiny-detalhar-refresh`** (hora :17, 40 produtos ativos/rodada, `tiny-sync-produtos?modulo=detalhar&refresh=1`, v25) — antes o detalhe era lido UMA vez por produto e nunca mais. **Foto trocada no Tiny apaga o anexo antigo do S3 (403)**: em 16/set, 46 dos 1.863 links estavam mortos (ex.: kits 16043/16241, "sem imagem" na tela) — varridos com HEAD e re-detalhados (`detalhar&sku=`). Cron passou a `17,47` (~80 produtos/h, ciclo ≈ 28 h) |
| `compras_ordens` + `compra_ordem_itens` | Espelho das ordens de compra do Tiny + conferência física (qtd_recebida, encaixotamento `emb_tipo`/`emb_unidades`, amarração `pallet_lastro`×`pallet_altura`, `pallets`). `kanban_status` (aguardando/conferencia/divergente/concluida/**excluida**) e `arquivada_em` são do APP — sync não toca. **Excluir = lógico** (`excluida` + arquivada): DELETE seria reinserido pelo `compras-sync` (janela 90 d). Não exclui no Tiny. Tela `/compras` (módulo galpao): arquivar/excluir no cabeçalho da OC, **entrada pelo XML da NF-e** (front lê `det/prod`, casa EAN→código=SKU→descrição, soma em `qtd_recebida`, anota nº da NF), NFs livres só dos últimos 15 dias. **"Nova entrada por NF"** (topo do quadro): mercadoria sem OC no Tiny → o XML vira uma ordem **só do app** com `tiny_id` **negativo** (−epoch s; o sync só toca ids do Tiny), `numero 'NF-<nº>'`, `categoria 'Entrada por NF (app)'`, chave da NF em `observacoes` (anti-duplicata), coluna Conferência; SKU casado por EAN (histórico `compra_ordem_itens.gtin`) → `cProd`=SKU → descrição (itens do mesmo fornecedor); `fornecedor_id` herdado da OC mais parecida pelo nome. Parser comum em `src/lib/nfe.ts`. **Pendente:** a conciliação automática do `compras-sync?modulo=nf` ainda considera OCs `excluida` como candidatas (filtra só `orcamento`) · **Conferência pela NF (01/out/2026, pedido do dono):** aplicar uma NF à OC (XML ou NF do Tiny vinculada — vincular abre o diálogo; NF casada pelo cron fica com botão "Aplicar à conferência") grava as UNIDADES por item em `compra_ordem_nf_qtd` (PK ordem+nº NF sem zeros+item; reaplicar a mesma NF substitui) via RPC `compras_aplicar_nf`; `compra_ordem_itens.qtd_nf` = soma das NFs (0 p/ item da OC que não veio; NULL = sem NF → vale a OC) e é o **esperado da conferência**; item que veio só na NF vira item `so_na_nf` (quantidade 0, `tiny_produto_id` negativo — o sync não toca). Divergência fica em `compras_ordens.divergencia_oc_nf` (+ `_detalhe` jsonb, `_nfs`, `_em`, `_por`, `_primeira_em` que nunca é apagada); selo "OC ≠ NF" no card e quadro vermelho na conferência. `compras_remover_nf` (ao desvincular) e trigger em `quantidade` recalculam. NF do Tiny NÃO traz unidade (caixa/fardo): o front sugere conversão quando o preço da NF é múltiplo inteiro do da OC — operador confere. A entrada por XML deixou de lançar recebido por padrão (checkbox "lançar também como recebido") |
| `produto_embalagem` | Cadastro recorrente de embalagem por SKU — pré-preenche a conferência da próxima compra |
| `notas_cancelados` | Pedidos **cancelados** do mês (todos os marketplaces), com ou sem NF. Populada pela edge function `nf-devolucao` (varredura por cron). Lista de trabalho da aba **Devoluções** = `finalidade_nf='1' AND id_nota_fiscal IS NOT NULL` (**situação 3 = NF cancelada, não precisa devolução**; 6/7 = viva). Campos: `precisa_devolucao` (marcação), `devolucao_emitida`+`id_nota_devolucao` (preenchidos pelo módulo `emitir`). GRANT select/update p/ anon+authenticated |
| `view_margem_pedido_v2.modo_envio` | **10/set:** coluna nova (baseline md5 idêntico). Shopee = `opcao_envio` cru (Entrega Rápida, Shopee Xpress, Full, Retirada pelo Comprador, Turbo); ML = rótulo de `logistica_tipo` (fulfillment→**Full**, self_service→**Flex**, xd_drop_off/drop_off→**Agência**, cross_docking→**Coleta**); Amazon = Standard/Expedited (velocidade, não modo). Filtro "Envio" e coluna em Pedidos Integrados |
| `reprocessar_cmv_periodo(sku, de, ate, custo?, por?, obs?)` | **10/set:** reprocesso de CMV por período honrando `cmv_manual` (vigência). Se `custo` vier, grava em `cmv_manual` desde `de`; recongela `pedido_item_cmv` do SKU (e kits que o contêm) entre as datas com `cmv_na_data(sku, data_pedido)` = manual vigente > cadastro (kit-aware). **Por que existe:** o congelado vence o manual e o cron `cmv-congelar-novos` (15 min) congela tudo — então `cmv_manual` sozinho NUNCA mudava pedido já lançado (a tabela estava vazia, ninguém usava). `fn_cmv_congelar_novos` também passou a usar `cmv_na_data`. DRE/PI mudam na hora (leem a view); `view_kpi_pedidos_dia` (matview) em ≤20 min. A antiga `reprocessar_cmv` (tela `/reprocessar-cmv`) segue ignorando o manual. **07/out/2026 — timeout corrigido:** a versão anterior varria TODOS os pedidos convertendo o fuso de cada um (sem índice) e calculava `cmv_na_data` por pedido: 5+ s com o banco carregado, estourando os 8 s do `authenticated` ("Falha ao reprocessar o CMV — Timeout" no PI). Agora: SKUs-alvo uma vez (SKU + kits que o contêm), itens desses SKUs, pedido pela PK com filtro em `timestamptz` (fuso só nos que casam) e custo por SKU×dia — 5,3 s → 0,3 s em 3 meses do 15984, md5 idêntico (2.175 pares) |
| `view_entrega_rapida_pendentes` | Pedidos Shopee "Entrega Rápida" ainda não coletados (1 linha/pedido: loja, status Shopee, situação Tiny, `dias_ate_prazo`, TAG, etiqueta impressa/no cache). Fonte do aviso das 12h10 |
| `view_monitoramento_lotes` | Cards do `/monitoramento` (hoje, Shopee, single-SKU). **10/set:** ganhou `prazo` (min `ship_by_date` da TAG) e `pedidos_com_prazo`. O peso do produto NÃO existe no cadastro — o front extrai do nome (`src/lib/prazo.ts` → `extrairPeso`, última ocorrência de número+kg/g/ml/l) |
| `get_kpis_fluxo_caixa()`, `get_projecao_fluxo_caixa(dias)`, `get_pedidos_resumo(inicio, fim)`, `get_dashboard_kpis()` | Agregações financeiras prontas |
| `classificar_roas(numeric)` | excelente / bom / ok / ruim / sem_dado. **Fonte única da regra** |
| `config_roas_faixas` | Limites editáveis (id=1): roas_excelente 18, roas_bom 15, roas_ok 12, **acos_alvo 5** (o doc dizia 20; o banco tem 5 desde 21/jul). Vale para a classificação de ANÚNCIO; a **meta de ACOS do mês** do Dashboard é outra coisa e sai da tabela `metas` (tipo 'acos', por competência: jul 5%, ago/set 6%) |

### NÃO existem — remover do código se aparecerem

- `rpc('kpi_pedidos')` — gerava dezenas de 404 em laço de retentativa
- `view_pedidos_integrados` — usar `view_margem_pedido_v2`
- coluna `loja_nome` — a correta é **`canal`** ("Shopee (ACZ Pet)", "Shopee (SVL
  Store)", "Mercado Livre (ACZ Pet)")

---

## 4. Armadilhas de dados (todas custaram bug em produção)

### Fuso horário
O Postgres roda em **UTC**; `data_pedido` é `timestamptz`. Agregar com
`data_pedido::date` ou comparar com `CURRENT_DATE` agrupa pelo dia UTC — pedidos
entre 21h e meia-noite caem no dia seguinte (um dia mostrou 242 pedidos quando o
real era 306).

Sempre: `(data_pedido AT TIME ZONE 'America/Sao_Paulo')::date` e
`(now() AT TIME ZONE 'America/Sao_Paulo')::date`.

**Exceção:** na tabela `pedidos_tiny` a data é crua (meia-noite UTC) — **não**
converter ali, senão o dia desloca.

### Percentuais não se somam
`margem_pct`, `mc_pct`, `delta_pp`, `cobertura_cmv_pct`, `acos` são calculados
por linha. Ao agrupar, some os **absolutos** e recalcule o percentual. Média de
percentual entre empresas ou canais dá número errado.

### SKU pai vs filho
`sku_pai` é só agrupador de anúncio e **não tem custo real**. O custo está no
`sku_filho` (a variação vendida). Na Amazon o `sku_filho` vem cru (ex.:
`FBA-15825`) e pode não existir no cadastro — por isso a resolução usa
LEFT JOIN LATERAL na ordem `sku_mapeamento` → `sku_filho` → `sku_pai`, pegando o
primeiro que **existe**. `COALESCE` simples não serve.

**Vínculo novo em `sku_mapeamento` (Amazon) não corrige o passado (05/out/2026):**
o `amazon-sync-pedidos` aplica o de-para ao gravar `pedido_itens.sku_pai` e o
`fulfillment-sync` ao gravar `estoque_fulfillment.sku`, mas só nas próximas
gravações. A reposição (`view_reposicao_full`) usa `pedido_itens.sku_pai` CRU
na velocidade — anúncio com código da Amazon (ex.: `DF-CLWD-07BZ`) ficava sem
produto, sem estoque da empresa e com sugestão sempre 0. Ao criar vínculo,
atualizar também `estoque_fulfillment.sku` (por `sku_marketplace`) e
`pedido_itens.sku_pai` dos pedidos Amazon com `sku_pai = sku_origem`. Feito em
05/out para 14 vínculos novos (pelo nome + marca/preço no catálogo da Amazon) e
os 3 antigos (108 itens de pedido). `GR-N80P-XE7D` (Kit 2 areia mandioca 2kg,
"Genérico") = **Mya Cat 16011** (confirmado pelo dono). Sem vínculo, por decisão
do dono: kits Wisecat+Bumi 6kg (`P5-…`/`VV-…`) e os anúncios TRUQYS — podem
aparecer como "sem cadastro" na reposição, ignorar.

### Custo de kit
Fonte da verdade: `produtos.tipo = 'K'` → somar `produto_kits` × `produtos.custo`.
A tabela `kits_composicao` é concorrente e **incompleta** — não usar. O campo
`produtos.custo` para kits é lixo vindo do Tiny.

### Amazon: ItemTax separado (margem esmagada em ~29%)
A SP-API do **Brasil desagrega o imposto embutido no preço**: `ItemPrice`/
`Principal` vêm SEM imposto e o `ItemTax`/charge `"Tax"` vêm separados (ex.:
preço 16,90 = 12,30 + 4,60; ~29,25% = ICMS 20 + PIS/COFINS 9,25, varia por UF).
A Amazon **repassa** o Tax ao vendedor (`ItemTaxWithheld = null`) e a comissão
real incide sobre o preço CHEIO (12% de 16,90). Receita/margem devem usar o
cheio: `amazon-sync-pedidos` v14 soma ItemPrice+ItemTax−Promo; `amazon-sync-
financas` v13 soma TODOS os charges. Antes disso, TODA margem Amazon parecia
negativa ("comissão em dobro" era na verdade imposto subtraído da receita).

### Flex do ML: crédito de frete e transportadora na margem (26/nov/2026)
No Flex (ML `self_service`) o ML paga ao vendedor um crédito de frete e nós pagamos a transportadora (SOS Envios Express, fatura
quinzenal: P 10,99 · G1 21,98 · G2 32,97). Nenhum dos dois estava no `recebido_estimado`. Opção A do dono: a `view_margem_pedido_v2`
soma o crédito e desconta o custo só nesses pedidos (`recebido_estimado`, margem, mc_pct, roi e `custo_total` mudam juntos; colunas
novas `frete_flex_credito`, `frete_flex_custo`, `frete_flex_origem`), por `flex_frete_pedido(id, pack_id)` — carrinho divide igual.
Crédito real = o que o extrato do Mercado Pago liberou (`payment` + `shipping`) − recebido. **Armadilha:** quando o comprador paga o
frete, os 10,99 vêm DENTRO do `payment` (e o `shipping` soma mais 4,00); só olhar o `shipping` subestima. Sem extrato (antes de
24/09 ou ainda não liberado) = estimativa `flex_frete_regra` (10,99; 14,99 se venda ≥ 79 ou frete pago pelo comprador). Custo real =
`flex_frete_fatura` (importada à mão: `select flex_frete_importar('<linhas>')`, ligada ao pedido pelo `shipping_id` do extrato);
sem fatura = tabela por peso (≤ 8,05 kg P, ≤ 12,05 kg G1, acima G2). **Tabela da SOS POR PACOTE (dono, 29/dez/2026):** até 8 kg e 35×35×40 cm = 1 frete; até 12 kg e 60×60×60 = 2; até 20 kg e 80×80×80 = 3; passou da medida ou do peso, pode cobrar 3×. `flex_frete_regra.limite_g1_kg` foi de 20 para 12,05 (a folga é o peso da embalagem). Na prática a SOS cobrou menos nos pesados: de set a dez, dos 36 envios de 12 a 20 kg só 2 saíram a 3 fretes (28 a 2, 6 a 1). Flex set/out/nov: 2.698 → 2.432 · 3.401 → 3.239 · 3.119 → 3.191; o resto
idêntico (md5). Cancelado antes da coleta é cobrado pela SOS mas não entra (pedido fora da view). A SOS não está no contas a pagar.
SQL + rollback em `docs/margem-flex-transportadora.sql`; definição anterior em `_bkp_view_margem_v2_flex`.
**28/nov — a lista do Pedidos Integrados voltava vazia (500, statement timeout):** a `flex_frete_pedido` rodava com as
permissões do usuário (RLS de produtos sem índice = varredura por pedido) e o LATERAL da view era achatado (a função
rodava em todo pedido). Corrigido: `OFFSET 0` no LATERAL, peso por `LATERAL … LIMIT 1` e a função `security definer`
(como a view). 8,2 s cancelado → ~1 s. md5 da view idêntico só depois do OFFSET 0; depois da troca do peso ele mudou (nº de linhas, soma da margem e o
peso dos 1.451 pedidos Flex iguais; causa não provada, talvez dados que mudaram entre as leituras) e não foi refeito depois do security definer. Efeito extra: quem não tinha o módulo financeiro via o
crédito Flex "estimado". **Medir view pesada SEMPRE como authenticated** — como administrador o RLS some e o tempo engana.
SQL e rollback em `docs/flex-frete-pedido-rapido.sql`.

**Conciliação da fatura da SOS — agente (11/dez/2026, pedido do dono).** `flex_conciliacao_envios(fatura)` (uma linha por envio cobrado:
pedido, peso real por `pedido_peso_envio`, tamanho que o peso pede pela `flex_frete_regra`, crédito do ML, devolução) e
`flex_conciliacao_resumo(fatura)` (jsonb). Categorias: **avulso** (canal `avulso`: confirmar se foi envio nosso) · **cancelado antes do
envio** (motivo ≠ `mediations` e a SOS cobrou: contestar o valor) · **cancelado sem devolução** (SOS diz ENTREGUE, sem entrada em
`devolucoes_recebidas` nem devolução do ML `delivered`: custo do produto = prejuízo) · **tamanho cobrado acima do peso** (contestar a
diferença) · cancelado antes do envio que **não voltou** = cobrar da SOS também o custo do produto (`reembolso_cmv`, decisão do dono;
resumo `cobrar_sos_total` = frete + produtos) · **pedido não ligado** (envios do ML de set/2026 antes do extrato do Mercado Pago: fora da contestação). A SOS cobra o mesmo
peso ora P ora G1 (2 × 4 kg = 8,02 kg: 115 P × 35 G1). Agente: `flex_conciliacao_agente()` (cron `flex-conciliacao-agente` `27 11 * * *`)
grava o relatório da **última fatura** (só ela: decisão do dono) em `relatorios_agentes` (agente `conciliacao_flex`, `data_referencia` = data da fatura, categoria Financeiro,
`resumo.decisoes`) quando a fatura muda e avisa no Discord (#atualizações) só se ela foi importada nos últimos 7 dias. Planilha:
`scripts/conciliacao-flex-xlsx.mjs` (abas Resumo, Contestar com a SOS, Cancelados cobrados, Cancelados sem devolução, Avulsos, Tamanho
acima do peso), e PDF `scripts/conciliacao-flex-pdf.mjs` (Chrome headless), gerados pela tarefa local `agente-conciliacao-flex` (dias úteis 09h40) em
`relatorios-pdf/conciliacao-flex/` e **sempre enviados por e-mail ao dono** (pedido dele). Fatura SOS nº 2273396 (01/12, coletas 16–30/11): R$ 3.648,68 − extravio R$ 48,38 = R$ 3.600,30; cobrar da SOS R$ 352,55 (frete 263,76 + produtos 88,79). O arquivo da SOS (xlsx) traz Status Canal e débitos/créditos que o banco não guarda: a tarefa local lê de Downloads. SQL + desfazer em `docs/flex-conciliacao.sql`.

### Amazon: pedido sem repasse estimado = margem pendente (17/nov/2026)
Pedido Amazon já enviado entra na `view_margem_pedido_v2` antes de o `amazon-sync-financas` estimar a taxa
(`recebido_estimado` 0) e contava como prejuízo (0 − CMV − imposto): em 17/nov, 3 pedidos da SVL derrubaram a MC do
dia de 15,3% para 7,0% nos cartões do Pedidos Integrados. Agora (opção A do dono, migração
`margem_amazon_sem_repasse_pendente`) a view devolve `recebido_estimado` NULO quando é Amazon e está 0/nulo →
`margem`, `mc_pct`, `custo_pct`, `roi` nulos até a estimativa chegar; receita e pedidos seguem contando. Totais
idênticos antes/depois (não havia pedido nesse estado). Definição anterior em `_bkp_view_margem_v2_17nov`.
Limite: `view_kpi_pedidos_dia.margem_pct` = soma da margem ÷ soma da venda, então a venda do pedido pendente ainda
entra no denominador (efeito pequeno e passageiro).

### Pedido válido
Use a view `pedidos_validos`. É lista **branca** de status por canal, nunca
filtro por exclusão — cada marketplace usa nomenclatura própria, e filtrar por
exclusão já deixou entrar R$ 21,3 mil de receita fantasma num mês.

---

## 5. Semântica do Tiny (separação)

Situações: **1** = aguardando · **2** = em separação · **3** = embalada ·
**9** = concluída/fora da fila.

Dois comportamentos que já geraram bug:

1. **A situação regride.** Um pedido vai de 1 → 2 e pode **voltar** para 1. O
   sync precisa refletir os dois sentidos — a versão antiga só avançava, e
   separações ficavam presas em 9, invisíveis para sempre.

2. **`view_separacao_pedidos` só mostra situação 1.** Quem lê essa view para
   qualquer coisa além da fila de separar vai perder pedidos. A função de
   impressão de etiquetas tinha esse bug: depois que a equipe pegava o lote, era
   impossível imprimir ("nenhum pedido neste lote"). Para operações sobre um
   lote, leia `separacao_tiny` (todas as situações) e filtre por status do
   **pedido**, não por situação da separação.

---

## 5.0 Cron de TAG + aprovação (tiny-separacao processar-abertos) — 14/set/2026

"Travou" duas vezes pelo mesmo motivo: o cron rodava em `*/5` (minutos cheios,
onde dezenas de crons disparam juntos num NANO) e metade das rodadas morria em
**"Token Tiny não encontrado"** — o token existe, a LEITURA falhou (504). Na
fase ao vivo, a leitura do espelho com erro era tratada como vazio e o módulo
reinseria itens já existentes (`duplicate key` em `pedido_itens_tiny_uniq`),
queimando o orçamento. **v40:** token com 3 tentativas; leitura do espelho com
erro pula a fase ao vivo; duplicate key = item já espelhado. Crons movidos para
fora dos minutos cheios: 30 → `3-59/5`, 27 → `1-59/10`, 31 → `9-59/15`,
13 (shopee-sync) → `2-59/10`. Deploy via MCP religou `verify_jwt`: crons 27/30/31
levam Bearer (front já levava). Regra: **pedido Shopee ainda fora do espelho
`pedidos` fica com `tag_sugerida` "Shopee Envios" e é pulado de propósito**
(`pulados_sem_match_shopee`) até o `shopee-sync` trazê-lo — se o shopee-sync
também falha nos minutos cheios, os dois efeitos se somam e o pedido "trava".

## 5.0.1 Multi SKU — aba própria em /separacao (16/set/2026)

Pedido com 2+ SKUs não tem TAG por bloco (o `tag-lote` só resolve linha de SKU
único; a priorizada mostra "MULTI: a+b" e a impressão em massa pula). A aba
**Multi SKU** (`src/components/separacao/MultiSkuPanel.tsx`) trata isso com
dois modos, lendo `view_separacao_multi_pedidos` (1 linha por pedido multi na
fila: `chave_combo` = sku×qtd ordenado, `itens` jsonb com sku/nome/qtd/
localização/foto, loja, prazo, TAG, estado de impressão):
- **Por pedido:** agrupa pedidos IGUAIS (mesma `chave_combo`); expandir mostra
  os produtos (foto, localização) e os pedidos. "Imprimir etiquetas" do grupo
  = TAG (se faltar) + etiquetas; "Embalar" só quem tem impressão confirmada
  (`embalar-um`). Seleção de grupos → uma TAG por grupo.
- **Picking list:** `view_separacao_multi_picking` (necessário × separado por
  SKU, só pedidos SEM TAG) + tabela `separacao_multi_picking(sku, qtd_separada)`
  persistida. Alocação GREEDY no front por prioridade (ER > SPX > ML, prazo,
  idade): pedido só é liberado se TODOS os itens cabem no que resta; quem não
  cabe não consome. "Liberar e imprimir" abate o separado ANTES de imprimir,
  aplica TAG (`grupo` "MULTI · picking") e imprime.
- **TAG:** edge fn **`separacao-multi`** (`POST ?modulo=tag`, body
  `{separacao_ids, grupo}`): mesma sequência `ddmm-NN` de `tags_lote`, mesmo
  dedup (pedido com TAG hoje é pulado), `tags_lote.sku='MULTI'`. Criada à
  parte para não redeployar a `tiny-separacao` (outra sessão mexe nela).
- **Impressão:** Shopee por TAG e loja (dedup do servidor), ML pedido a pedido
  (regra de ouro: já impresso não sai), identificadora por TAG no fim; barra
  de progresso com espera da impressora igual à da fila.

- **Picking list em PDF (14/dez/2026, pedido do dono):** botão "Picking list (PDF) · N pedidos" no topo da aba
  (`src/components/separacao/pickingListHtml.ts`, só HTML; abre numa aba e chama a impressão). Segue os filtros da tela
  (envio, empresa, prazo, situação, busca) e, como a picking list da tela, só pedidos SEM TAG (com o filtro Situação ›
  Com TAG/Impressos entram os com TAG). Parte 1 = produtos com foto, em ordem de nome, quantidade a pegar (desconta o
  "já separado" da tela) e colunas Peguei/OK; parte 2 "Montar os pedidos" é OPCIONAL (caixa ao lado do botão,
  `localStorage separacao.multi.pdfMontagem`): pedidos iguais juntos, foto e quantidade de cada produto (SKU repetido
  no pedido aparece somado) e os números dos pedidos. **Sem endereçamento:** a localização saiu da folha e da tela do
  Multi SKU (decisão do dono); a picking list da tela ordena pelo nome. PDF salvo fica pesado (~7 MB): as fotos do Tiny
  vêm em tamanho original.
- **Também na Fila de SKU único (14/dez/2026, só visual novo):** mesmo botão e caixa (`localStorage
  separacao.fila.pdfMontagem`) na linha de filtros da Fila (`imprimirPickingPdfUnico` em `separacao.tsx`). Linhas =
  as da tela; os pedidos de cada linha vêm de `view_separacao_pedidos` NA HORA do clique, e empresa, prazo e Flex
  filtram também por pedido. Aqui entram os pedidos COM TAG (a Fila os mostra e conta), com a TAG ao lado.
  `pickingListHtml` ganhou `titulo`/`onde`.

## 5.0.2 Falta de estoque → balanço 0 no Tiny → conferência na Shopee (17/set/2026)

Pedido do dono: ao reportar falta, **zerar o estoque no Tiny** (senão o Tiny
segue anunciando o que não está na prateleira) e **conferir se o anúncio da
Shopee zerou**; kit **pergunta manualmente** qual componente zerar; confirmação
em ambos os casos; aviso no Discord `#estoque-pedido-sem-estoque`.
- **Front:** `src/components/separacao/FaltaEstoqueDialog.tsx` substitui os
  três `window.confirm` (pedido, lote, linha) da Separação. Abre com
  `separacao-falta?…&preview=1` (SKU, se é kit, saldo do Geral **ao vivo** de
  cada candidato); checkbox "Zerar o estoque no Tiny" (ligada por padrão,
  `localStorage separacao.falta.zerarTiny`); kit = lista de componentes com
  rádio (obrigatório); confirmação mostra "Geral: 15 (9 reservados) → 0".
  Menu "Estoque voltou (desfazer balanço no Tiny)" no pedido e na linha.
  Selo na linha da fila (`ConferenciaBadge`): "conferindo Shopee" → "Shopee
  zerada" (verde) / "Shopee ainda com N" (vermelho), via
  `falta_estoque_conferencia` (3 dias).
- **Tiny:** `POST /estoque/{idProduto}` `{deposito:{id:604130012}, tipo:"B",
  data:"YYYY-MM-DD HH:mm:ss" (BRT), quantidade:0, precoUnitario:custo||0,
  observacoes}` no depósito **Geral** (id 604130012 na conta ottz; achado por
  id ou nome). Os depósitos Full (ML/Shopee/Amazon) são estoque nos CDs e
  NUNCA são tocados. O Tiny envia o **`disponivel`** (saldo − reservado) aos
  marketplaces (medido: 14752 Geral 634/62 reservados → Shopee 572 nas duas
  lojas); com saldo 0 o disponível fica negativo e a Shopee recebe 0. Kit não
  tem estoque próprio: zera-se o **componente** escolhido (validado em
  `produto_kits`). Saldo já 0 = não lança, só confere a Shopee.
- **Registro:** `falta_estoque_conferencia` (sku zerado, `sku_reportado`,
  `saldo_anterior`, `conferir_em`, `tentativas`, `shopee_zerada`, `resultado`
  por loja/anúncio/variação, `desfeito_em`) + `separacao_log` eventos
  `estoque_zerado` / `estoque_restaurado`. Desfazer = balanço com o
  `saldo_anterior` guardado.
- **Conferência:** `estoque-conferir` (cron `4-59/5`, Bearer) processa as
  linhas vencidas: 1ª tentativa 10 min após zerar; se ainda > 0, reagenda +15
  min (até 3) — a propagação Tiny → Shopee leva minutos e alarme falso seria
  ruído. "Zerada" = todo anúncio/variação com status NORMAL do SKU tem
  `seller_stock` 0. Posta **ok** ("Shopee zerada") ou **aviso** ("Shopee AINDA
  mostra N") no canal `estoque` — aqui silêncio não é bom, o dono pediu o
  retorno. Anúncio despublicado não conta.
- **Discord:** o canal `estoque` já é `#estoque-pedido-sem-estoque`, mas o
  secret **`DISCORD_WEBHOOK_ESTOQUE` NÃO está cadastrado** (17/set) — tudo cai
  no GERAL até o dono criar o secret (idem `_ERROS`, `_ATUALIZACOES`,
  `_DEVOLUCOES`, `_COMPRAS`). `discord-notify?modulo=status` lista.

## 5.0.3 Peso do pedido e crédito do separador/embalador (19/set/2026)

Duas decisões do dono no mesmo dia, nesta ordem:
1. Dividir o trabalho por peso — **acima de 4 kg** é dos pesados (Nikolas e
   Kevin), até 4 kg dos leves (Tânia e Vinicius), com filtro de peso na tela.
2. **Sem atribuição prévia de pessoa.** A tela só classifica por peso; o
   **separador/embalador é quem FINALIZA a TAG** no `/monitoramento`
   (`tags_lote.finalizada_por`). O rodízio automático por pessoa foi removido
   no mesmo dia, antes de entrar em produção.

- **O peso é do CADASTRO, não do nome.** O Tiny tem `dimensoes.pesoBruto` em kg
  (`GET /produtos/{id}`; medido: SKU 14752 = 12, 11116 = 0,09, e a "Areia 4kg"
  do SKU 15984 pesa **4,01** bruto). Até aqui o app só tinha `extrairPeso` em
  `src/lib/prazo.ts`, um regex sobre o nome usado no `/monitoramento` — regex
  não serve para dividir trabalho: um erro manda 12 kg para quem separa leve.
  Colunas novas: `produtos.peso_bruto`, `peso_liquido`, `peso_atualizado_em`.
- **Quem preenche:** edge fn **`produtos-peso`** (`preencher` prioriza os SKUs
  da fila de separação, depois os ativos; `refresh`; `sku`), cron
  `produtos-peso-preencher` **`9,39`** (fora do minuto cheio e longe do
  `tiny-detalhar-refresh` 17,47), ~20 produtos por rodada a 1 req/s. Função
  SEPARADA da `tiny-sync-produtos` v25 de propósito (§2.1.5/§10). SKU que o
  Tiny devolve **404** (apagado lá, ainda ativo no espelho: `10901_FBA`,
  `10941HJ`…) ficava eternamente na fila e queimava o orçamento da rodada —
  a v2 grava a tentativa em `peso_atualizado_em` e só repesca depois de 7 dias.
- **Filtro por banda (22/set):** `separacao_regra_peso.limite2_kg` (8) e coluna
  `banda` na view (`ate_limite` · `entre` · `acima` · `sem_peso`); chips
  multi-seleção "Até 4 kg / 4 a 8 kg / Acima de 8 kg / Sem peso". A `faixa`
  (time) continua só com o limite de 4 kg.
- **Regra, no banco:** `separacao_regra_peso.limite_kg` (4). "Acima de 4 kg" é
  **estritamente maior** — pedido de exatamente 4,00 kg é leve (por isso a
  areia de 4,01 kg cai nos pesados). `separacao_separadores` ficou apenas como
  REGISTRO dos times; não alimenta atribuição nenhuma.
- **Views:** `view_separacao_itens` (um item por linha, do `itens_json`),
  `view_separacao_peso_pedido` (peso por pedido da fila) e
  **`view_separacao_peso_linha`** (chave = `tag_sugerida` da priorizada,
  `peso_kg`, `peso_kg_min`, `faixa`, `limite_kg`).
- **Peso incompleto = sem faixa.** Se qualquer item do pedido está sem peso no
  cadastro, a linha fica `sem_peso` com selo cinza — é cadastro a corrigir no
  Tiny, e chutar o peso seria pior do que não classificar.
- **Front:** `separacao.tsx` ganhou `usePesoPorLinha` (mesmo padrão de Map por
  linha de `tagsPorLinha`/`riscoPorLinha` — a `view_separacao_priorizada`,
  crítica, **não** foi alterada), o grupo de filtro "Acima de 4 kg / Até 4 kg /
  Sem peso" com contagem e o selo de peso na linha.
- Medido na fila de 19/set: 45 linhas / 99 pedidos acima de 4 kg (até 36 kg) e
  51 linhas / 89 pedidos até 4 kg — volume parelho entre os dois lados.

**Crédito do separador/embalador (quem finaliza a TAG):**
- `tags_lote.finalizada_por` (novo) + RPC
  **`monitoramento_finalizar_tag(p_tag, p_desfazer, p_por)`** — o 3º argumento
  entrou com default para não quebrar chamada antiga; **desfazer limpa a data e
  o nome juntos**. O `/monitoramento` passa `perfil?.nome`.
- O nome já existia em `separacao_log` (`evento='tag_finalizada'`, com
  `usuario`) mas não ficava na TAG, então nenhuma tela mostrava "quem fez".
  Backfill do histórico a partir do log: **1.088 de 1.273** TAGs finalizadas
  ganharam nome (Nikolas 455, Vinicius 393, "Separacao 1" 191, "separacao2" 30,
  Renan 19).
- **Login compartilhado estraga o crédito:** 221 TAGs estão em "Separacao 1"/
  "separacao2" (contas de bancada). Para o crédito valer, cada pessoa precisa
  entrar com o próprio usuário.
- Onde aparece: painel **Lotes do dia** da Separação — selo roxo com o nome na
  linha do lote e um resumo "Finalizadas hoje: Fulano N" no cabeçalho.

## 5.0.4 "Shopee Xpress" virou "Shopee Express" (08/dez/2026)

A Shopee trocou o nome do envio em 07/12/2026, entre 15h22 e 15h32: todo pedido novo e todo pedido relido depois disso vem com `pedidos.opcao_envio = 'Shopee Express'`. As views da fila só tratavam como SPX o nome antigo, escrito exatamente; o nome novo caía no "senão" e virava um grupo próprio na Separação ("Shopee Express", depois do ML na ordem, com o mesmo produto partido em duas linhas e duas TAGs). Em 08/12 eram 271 pedidos em 66 linhas fora do SPX.
- **Feito (OK do dono, migração `separacao_spx_shopee_express`):** `view_separacao_pedidos`, `view_tags_pedidos` e `view_separacao_analise` aceitam os dois nomes como SPX. Total da fila igual antes e depois (371 pedidos); o grupo "Shopee Express" sumiu. Definições de antes em `debug_fulfillment` (modulo `separacao-spx-ddl`); SQL em `docs/separacao-spx-shopee-express.sql`.
- **Pedidos Integrados:** `modo_envio` mostra o nome cru, então o filtro "Shopee Express" busca os dois nomes (`modosComNomeAntigo`).
- **Regra: nome de envio de marketplace muda sem aviso.** Comparação exata com o nome (`= 'Shopee Xpress'`) quebra em silêncio; quem depender do nome deve aceitar as duas grafias. Conferir de tempos em tempos: `select opcao_envio, count(*) from pedidos where marketplace = 'shopee' and data_pedido > now() - interval '2 days' group by 1`.
- 4 TAGs de 08/12 (5 pedidos) ficaram gravadas com `tags_lote.tipo_envio = 'Shopee Express'`; não foram mexidas.

## 5.1 Etiquetas Shopee — status, cache e confirmação de envio

**Semântica dos status Shopee (validada com dados 22/jul/2026 — é o INVERSO do
que parece):**
- **READY_TO_SHIP** = pago, **aguardando o vendedor confirmar o envio**. Não tem
  rastreio nem etiqueta ainda. (Medido: 17 pedidos nesse status, 0 com rastreio,
  0 com etiqueta.)
- **`ship_order`** (confirmar envio) → Shopee atribui o **rastreio** → pedido vai
  para **PROCESSED** → a **etiqueta fica imprimível**.
- Ou seja: o gatilho real de "dá pra imprimir etiqueta" **não é o status** no
  nosso espelho (`pedidos.status_pedido`, que atrasa e engana), é ter **rastreio
  válido**. O sinal confiável no banco é `pedidos_tiny.codigo_rastreamento`
  preenchido (o Tiny recebe o rastreio quando o envio é confirmado).

**Quem confirma hoje:** o **Tiny** confirma o envio quando você **fatura a NF**
(situação vira `pronto_envio` e surge o rastreio). Há um lag (~1h no teste).

**Fluxo:** Tiny fatura NF → Shopee READY_TO_SHIP → (Tiny confirma envio) →
PROCESSED + rastreio → `pregerar` salva a etiqueta.

**Estado de impressão (`impressao_etiquetas`) — v56 (28/ago):** job vai ao
PrintNode como `sent`; o cron `confirmar-impressao` (10 min) consulta o
PrintNode e move para `done`/`error`. **Regra de ouro do dono: etiqueta já
impressa NUNCA pode sair de novo** — o dedup do `imprimir` por TAG bloqueia
`done`/`forcado`/`sent`/`preso` SEMPRE (zero reimpressão automática). Job
PRESO (`sent` 25+ min sem confirmação, ex.: impressora offline) é tratado pelo
cron em camadas: (1) tenta **cancelar o job no PrintNode** (`DELETE
/printjobs/{id}` — **funciona**, validado 28/ago cancelando 4 presos reais);
cancelou → `error` e o lote volta a incluir o pedido com segurança; (2) não
cancelou → `preso` + **remove a TAG do pedido só no app** (marcador do Tiny
fica) → o pedido sai do fluxo em massa e volta à fila para decisão humana, com
aviso no Discord (canal pedidos). A impressão individual nunca teve dedup — é
a via consciente do operador, que vê na bancada se o papel saiu.

**Contador de impressão na Separação (14/set):** o `imprimir` devolve assim
que ENTREGA ao PrintNode, então a barra tem duas fases: "Enviando TAG · loja"
(uma TAG pode ser 2 chamadas — Ottz e Bumi — a Shopee imprime por loja) e
"Impressora imprimindo · faltam N na fila", que consulta
`confirmar-impressao` (sem tag) a cada 4 s até `jobs_ainda_sent = 0` ou 2
min (`aguardarImpressora` em `separacao.tsx`; botão Fechar encerra a espera).
Na massa a espera é só no fim de tudo. Etiqueta pulada pela dedup não conta
como enviada.
**Identificadora no meio da pilha (14/set):** a mesma TAG tem pedidos da
Ottz E da Bumi (hoje 20 das 35 TAGs); a Shopee imprime por loja, e o
`imprimirPorSku` disparava a identificadora logo após a parte da Ottz — ela
saía ANTES das etiquetas da Bumi. Agora agrupa por TAG (`porTag`: partes
Shopee por loja + ML) e a identificadora sai UMA vez, depois da última parte.
O painel Lotes do dia (`imprimirLote`) tinha bug pior: `lojaDoLote` escolhia
UMA loja e a outra metade da TAG nem era impressa — agora imprime todas as
lojas presentes em `separacao_tiny` da TAG.

**Pico de campanha derruba a geração de etiquetas (9.9, 10/set/2026 — v57/v58):**
com ~500 pedidos do pico na fila, o `pregerar` tentava 40 e gerava **zero** em
27s, e a fila nunca andava. Três causas empilhadas: (1) a busca de tracking do
two-pass era 1 a 1 com `sleep(120)` e teto de 60% do orçamento — no pico a
maioria nem chegava ao segundo `create` (**v57: lotes de 8 em paralelo**; o
download idem, lotes de 5); (2) a Shopee, sobrecarregada, respondia o download
do documento READY com **200 + `application/force-download` e CORPO VAZIO (0
bytes)** na 1ª tentativa e o arquivo real na 2ª — provado ao vivo (0 → 9.415
bytes no mesmo pedido); baixávamos 1× e desistíamos (**v58: até 3 tentativas,
400ms**); (3) o documento recém-criado demora minutos para ficar READY — o
download acontece na REVISITA do pedido, então em pico vale rodar o `pregerar`
com `&backoff_min=5` para revisitar mais cedo (o cron usa o default 20). Para
zerar o backoff e retrabalhar já: `delete from etiqueta_pregerar_estado`.

**Salvaguardas de saúde (10/set/2026):** `view_etiquetas_saude` (por loja: a
despachar hoje via `ship_by_date`, com etiqueta no cache, aguardando geração,
em erro = já falhou 1x no `etiqueta_pregerar_estado`, ritmo `geradas_30min`).
Consumida por: faixa "Etiquetas do dia" no topo da Separação (refetch 60s;
fica vermelha se fila ≥25 e ritmo 0), quadro no Discord canal pedidos 2×/dia
(cron `etiquetas-saude-quadro`, 8h/13h BRT) e **watchdog** `etiquetas-saude?
modulo=verificar` (cron 20 min): alerta no canal erros se a geração PAROU
(fila ≥25 e zero geradas em 30 min — o modo de falha do 9.9) ou fila REPRESADA
(≥100 sem etiqueta, mais antigo >6h), com cooldown de 2h
(`etiquetas_saude_alerta`). Silêncio é bom: saudável não posta.

**Cancelamento automático da Shopee (11/set/2026):** pedido arranjado
(PROCESSED/READY_TO_SHIP) que a transportadora não bipa é cancelado ~**3 dias
depois do `ship_by_date`** (observado no Seller Center: "Cancelamento em 1
dia" para ship_by 08/09 → cancela 11/09; a API não expõe a data, é
estimativa). `view_pedidos_risco_cancelamento` (por pedido: `cancela_em`,
`situacao_fisica` = embalado aguardando coleta / na fila / fora da separação,
rastreio, TAG, valor) e `view_risco_cancelamento_resumo`. Consumidas pela faixa
da Separação e pelo watchdog `etiquetas-saude` v3 (canal pedidos, cooldown 6h;
nível erro quando cancela HOJE). **Armadilha de fuso:** `ship_by_date` é
23:59:59 BRT — comparar com `(x at time zone 'America/Sao_Paulo')::date`;
`ship_by_date <= data` em UTC deixa o último dia de fora. Achado em 11/set:
121 pedidos (R$ 14 mil) cancelando no dia, 108 deles já embalados esperando
coleta — o gargalo era a coleta SPX, não a separação.
**Tela `/risco-cancelamento` (11/set, módulo galpao):** lista TODOS os pedidos
em risco, inclusive os que já saíram da fila (embalados/concluídos aguardando
coleta) — a fila só mostra situação 1. Filtros empresa / hoje-amanhã /
situação física / busca; reimpressão por pedido e em massa (SEMPRE forçada,
`imprimir&order_sn=` não tem dedup) com aviso de etiqueta em dobro; pedido
`READY_TO_SHIP` ("sem envio arranjado") não tem etiqueta e fica sem botão.
Usa a mesma impressora da Separação (`localStorage separacao.printerId`). Mostra foto+nome do 1º SKU (`produtos`, só os visíveis, toggle) e imprime a
**identificadora** da TAG depois das etiquetas (toggle compartilhado
`separacao.identificadorLote`). **A identificadora mora em
`src/lib/identificador.ts`** (`gerarZplIdentificador`, `acharLoteDaTag`,
`imprimirIdentificadorApi`, `TagLoteRow`, `diasAtePrazo`) — fonte única para
Separação e Risco; não duplicar o ZPL em tela nenhuma. Barra da tela: Pausar/Retomar e Encerrar na massa; "Marcar embalado"
(reimpressos ou selecionados; só os ainda na fila, via `embalar-um`);
"Tirar da lista" grava em `risco_cancelamento_tratados` (só some da TELA —
o risco real, a faixa e o watchdog seguem contando até a coleta bipar);
"Mostrar impressos/tirados" revê e "Voltar à lista" desfaz. **Sair da aba ao
imprimir (12/set, ligado por padrão, `localStorage risco.sairAoImprimir`):**
impressão com sucesso (por pedido ou em massa, inclusive ao Encerrar no meio)
grava `motivo='impresso'` na mesma tabela e o pedido some das duas abas na
hora — antes ele ficava até alguém clicar "Tirar da lista os reimpressos", e
o botão morria com a sessão (lista só em memória). Selo verde "impresso"
quando revisto.
**Tela `/a-enviar` (12/set):** MESMA tela (`src/components/separacao/
PedidosShopeeLista.tsx`, prop `modo="risco" | "a-enviar"`; as duas rotas são
finas) lendo `view_pedidos_a_enviar` = TUDO que consta "A enviar" no Seller
Center (READY_TO_SHIP/PROCESSED, sem Full, `ship_by` nos últimos 15 dias),
atrasado ou não, com `dias_para_prazo`/`atrasado`/`opcao_envio` a mais.
Chips de prazo: Todos · Vence hoje · Atrasados · Prestes a cancelar (≤ amanhã)
· Cancela hoje; cards A enviar / Atrasados somam-se aos de cancelamento.
"Tirar da lista" usa a MESMA `risco_cancelamento_tratados` — some das duas
telas. Não duplicar a tela: mudança de layout/ação vai no componente.
**Coluna "Impressa" (12/set):** as duas views trazem `impressa_em`/
`impressa_estado`/`impressa_tag`/`impressa_forcado_por`/`impressoes` (LATERAL
na `impressao_etiquetas`, última done/forcado/sent) — o front mostra data/hora
+ como (lote TAG / avulsa / forçada por X / N×). "sem registro" = nunca passou
pelo PrintNode via app: em 12/set, 471 dos 496 embalados a enviar estavam
assim (etiqueta no cache, sem TAG, sem `separacao_log`) — saíram pelo Seller
Center/Tiny durante o colapso do 9.9. Não é bug da coluna.
**Filtro na fila (11/set):** chip **RISCO DE CANCELAMENTO** na Separação
(ao lado de SEM ESTOQUE) + selo "cancela hoje/amanhã (n)" na linha, via
`view_risco_cancelamento_linhas` (pedidos AINDA NA FILA, hoje+amanhã, por
linha). A chave casa com a `tag_sugerida` da priorizada: multi-SKU é
`'MULTI: ' + SKUs do itens_json ordenados com '+'` — no pedido a tag é o
genérico `MULTI SKU` e não casaria. Embalados que só esperam coleta não
aparecem na fila (estão na faixa). Validado: 48/48 pedidos de print do Seller
Center (Ottz) presentes na view. **`rastreio` da view vem do espelho do Tiny e
pode faltar** mesmo com envio agendado — "sem envio agendado" de verdade é
`status_pedido = 'READY_TO_SHIP'` (ex.: 2609057QVR7FG5, concluído no Tiny e
nunca arranjado na Shopee).

## 5.1.1 Pedido Shopee faturado no Tiny e sem envio confirmado (12/nov/2026)

Relato do dono: pedidos da Ottz sem etiqueta. Sinal no banco: `pedidos.status_pedido = 'READY_TO_SHIP'` + `pedidos_tiny.situacao =
'faturada'` (o espelho da Shopee NÃO estava velho: conferido ao vivo, `shopee-ship?modulo=ship-param` devolve `info_needed` = envio não
confirmado; pedido arranjado responde "Package … not eligible for rescheduling"). Em 12/nov 10h: 23 pedidos de 11/11, prazo no dia.
- **Causa:** em 22 deles a Shopee JÁ tinha os dados da nota (`get_order_detail` com `response_optional_fields=invoice_data` → `status
  "valid"`) — o Tiny emitiu a NF, mandou a nota e **não confirmou o envio** (`ship_order`). Em 1 (2611123MBJ47R1, NF 60140/20 de 11/11
  16h43) a nota nem tinha chegado (`invoice_data.status "pending"`).
- **`pedidos_tiny` não guarda NF:** `numero_nota_fiscal`/`chave_nfe`/`data_emissao_nfe` vazios. A nota vem AO VIVO: v3 `GET /pedidos/{id}`
  → `notaFiscal {id, numero, serie, situacao 6 = autorizada, chaveAcesso, dataEmissao, horaEmissao}` e `GET /notas/{id}` (itens com CFOP).
- **Edge fn `shopee-nf-dados` v2** (fonte no repositório): `ver` (nota no Tiny + invoice_data/status na Shopee), `ver-xml`/`enviar-xml`
  (XML da nota pela v2 do Tiny `nota.fiscal.obter.xml.php` → `POST /api/v2/order/upload_invoice_doc` multipart `order_sn`,
  `file_type 4`, `file` — **funciona**: a nota ficou "valid") e `enviar` (`add_invoice_data` por campos — **recusado com "interceptor"**,
  o app não tem acesso). Escrita: sessão de usuário com módulo galpao ou a chave de ensaio (só os 23 pedidos, expira 13/nov 03:00 UTC).
  Tentativas em `debug_fulfillment` (`modulo shopee-nf-dados`).
- **Feito com o OK do dono:** os 23 → nota (só o 1º precisou) → `shopee-ship?modulo=confirmar` (endereço padrão, coleta recomendada) →
  rastreio → etiqueta gerada no cache (`imprimir&dry=1`). `ship-param` deu HTTP 500 passageiro em 4; repetidos e confirmados.
- **Bumi (mesmo dia):** a NF da Bumi fica no **Tiny da SVL** (o pedido no Tiny da Ottz aparece "faturada" sem nota; a cópia na SVL vem sem canal). 9 de 14 confirmados direto (a Shopee já tinha a nota); nos 5 restantes a Shopee estava com a nota VAZIA ("pending" — a mensagem "flagged as invalid by SEFAZ" é genérica): as NFs 061865/061875/061877/061878/061880 série 1 existiam autorizadas no Tiny SVL e nunca chegaram à Shopee. Achadas pela observação do detalhe ("Ref. ao pedido número <order_sn>" — a listagem v3 de notas não traz o pedido), XML por **v3 `GET /notas/{id}/xml`** (`xmlNfe`) com o token `conta=svl` → `upload_invoice_doc` → confirmados.
- **Rotina diária — edge fn `shopee-destravar` v1** (fonte no repositório; cron **174** `shopee-destravar-diario` `7,12,17 11 * * *` = 08h07/12/17 BRT, Bearer publicável): candidatos = as duas lojas, READY_TO_SHIP no espelho, de 2 h a 10 dias, Tiny "faturada", fora Full/Retirada/Turbo, 1 tentativa por pedido por dia (`debug_fulfillment` modulo `shopee-destravar`); confere ao vivo (`get_shipping_parameter`), confirma (`ship_order` com o endereço padrão e o horário recomendado); falta de nota com `invoice_data` "pending" → manda o XML (Ottz: Tiny Ottz v2; **Bumi, v2 da função: Tiny SVL** — notas do dia do pedido com os mesmos itens, kit aberto nos componentes, as de mesmo valor do pedido primeiro, até 40 detalhes / 12 s, observação com o order_sn → `/notas/{id}/xml`) e tenta 1 vez de novo; o resto vira aviso. `?modulo=nota&loja=&pedidos=` = a nota que a Shopee tem (só leitura). Discord canal `pedidos` só quando algo acontece. `?modulo=previa` = só leitura. A etiqueta sai pelo `pregerar` (3 min) depois que o pedido ganha rastreio. O espelho `pedidos` demora a virar PROCESSED depois da confirmação (a prévia mostra "ja_confirmado").
- **Pico de 09–10/dez/2026 — a Shopee segurou as notas do Shopee Express** ("Upload invoice failed. This order cannot accept invoices yet", recusa que vai e volta ao longo do dia; o dono entende que é de propósito, pelo volume). Efeitos: Bumi = 88 notas do app sem chegar à Shopee (`nfe-emissor` v52: reenvio a cada 15 min por até 24 h quando for essa recusa, notas nunca mandadas primeiro); Ottz = 185 pedidos faturados no Tiny COM nota autorizada, mas sem os dados fiscais na Shopee (o Tiny não reenviou). A `shopee-destravar` lia o pedido no Tiny sem tratar o 429 e dizia "o pedido não tem NF" — **v14** lê com nova tentativa e pega o XML pela v3 (`/notas/{id}/xml`). Módulo novo **`?modulo=xml-lote[&confirmar=1][&pedidos=]`** (Ottz): faturado no Tiny + nota "pending" na Shopee → manda o XML da nota do Tiny e confirma o envio UMA vez; log `debug_fulfillment` modulo `shopee-xml-lote` (200 = resolvido; o resto volta em 15 min). Cron **225** `shopee-xml-lote-ottz` (`1-59/2`, ~4 pedidos por rodada; o Tiny responde devagar). Fica ligado como rede de segurança (decisão do dono, 10/dez): sem pedido na fila, só faz uma consulta.
- **Nota criada no Tiny e NÃO transmitida (28/dez/2026, OK do dono):** em 24–26/12 o Tiny da Ottz criou 8 notas e deixou pendentes (`notaFiscal.situacao 1`, pedido em `preparando_envio`); a rotina das 7h só pegava `faturada` ou `aprovada` sem nota, e parava em "já tem nota" sem olhar a situação. `shopee-destravar` **v15** (deploy 20, commit 04d622e) `?modulo=nota-pendente[&confirmar=1]` (cron `shopee-nota-pendente`, `12,17,22` das 7h às 21h BRT; as chamadas de :17 e :22 só continuam o que faltou): pedido READY_TO_SHIP da Ottz com nota pendente há 1 h+ → `POST /notas/{id}/emitir` UMA vez (nunca cria nota; registro em `debug_fulfillment` modulo `shopee-nota-pendente` antes do envio: 102 transmitindo, 202 aguardando, 200 resolvido, 409 recusada e não insiste) → XML à Shopee e envio confirmado. 429 do Tiny libera para a próxima; 656 para a rodada; teto de 60 por dia. Nota já rejeitada (5) continua com gente. Sem confirmar = só lê. **Nenhuma transmissão real ainda** (não havia caso na hora).

**Cache de etiquetas (`etiquetas_cache`, coluna `zpl_conteudo`):**
- Preenchido pelo módulo `pregerar` do `shopee-sync-ads` (cron a cada 3 min, por
  loja: `pregerar-etiquetas-ottz` min 0,3,6…; `-svl` min 1,4,7…) OU on-demand
  pelo `imprimir` (que gera na hora se não achar no cache — lento).
- O `pregerar` só grava depois que a Shopee cria + libera o documento (READY) e o
  download do ZPL dá certo. Isso **não é previsível pelo status nem pelo
  rastreio**: mesmo pedido arranjado (PROCESSED, com pacote) volta
  `tracking_number_invalid`/`package_can_not_print` até a transportadora validar.
  A única verdade é tentar o `create_shipping_document`.
- **Evolução v41→v42 (jul/2026):** a v41 filtrou por
  `pedidos_tiny.codigo_rastreamento IS NOT NULL` e **superfiltrou** — pedidos
  arranjados cujo rastreio não chegou no nosso mirror (ex.: quando a situação no
  Tiny **regride** Faturado→Aprovado e o rastreio se perde) eram excluídos para
  sempre e nunca cacheavam. **v42 (24/jul):** candidatos = **PROCESSED** +
  READY_TO_SHIP (sem exigir rastreio), prioriza PROCESSED, e usa **backoff** via
  tabela `etiqueta_pregerar_estado` (tenta cada pedido no máx. 1×/20 min; apaga o
  registro ao cachear). Assim continua tentando os arranjados até a etiqueta
  ficar pronta, sem entupir o orçamento a cada 3 min.
- **v43 (24/jul) — CAUSA RAIZ do cache vazio:** a Shopee **exige o
  `tracking_number` no corpo do `create_shipping_document`** para pedidos que já
  têm rastreio (canais BR). Sem ele, o `create` volta `tracking_number_invalid`
  e a etiqueta **nunca gera** — mesmo o pedido estando pronto no painel. Validado
  ao vivo: `create` sem tracking = falha; `create` COM tracking (via
  `get_tracking_number`) = sucesso. `gerarEtiquetasShopee` agora é **two-pass**:
  `create` sem tracking → para os que falham por `tracking_number_invalid`, busca
  `get_tracking_number` e refaz o `create` COM tracking. Depois do fix, os erros
  passam de `tracking_number_invalid` para `sem_codigo`/`should_print_first` (o
  documento foi criado, só falta ficar READY para o download — o `imprimir`, com
  40s, baixa na hora; o `pregerar` baixa na rodada seguinte).
  **Ferramenta de depuração:** `shopee-ship?modulo=doc-param|doc-create&loja=X&
  order_sn=Y` mostra tipos de doc, rastreio e testa o create com/sem tracking.
- Depurar por SKU/loja: `imprimir?loja=svl&order_sn=X&dry=1` gera 1 pedido, salva
  no cache e **não imprime** (o `dry` só pula o PrintNode; o save é antes).
- **v63 (14/set/2026) — pregerar não confia em leitura que falhou.** Nos minutos
  :00/:10/:20/… dezenas de crons disparam juntos e o PostgREST devolve 504. O
  pregerar ignorava `error` (`const { data } = …`): candidatos viravam "nenhum
  elegível" e, pior, a checagem de cache vinha vazia → TODOS os pedidos viravam
  "sem cache", as 40 tentativas iam à Shopee com pedidos JÁ PRONTOS (`sem_codigo`)
  e eles entravam em backoff (1.013 registros falsos em 13/set; o watchdog
  `etiquetas-saude` gritou "geração PAROU"). Agora: leitura com 3 tentativas; se
  ainda falhar, a rodada **aborta com 503 sem gravar**; backoff de pedido que já
  está no cache é apagado na hora. Os crons 55/56 saíram dos minutos múltiplos
  de 5 (listas explícitas). **`shopee-sync-ads` agora exige JWT** (deploy via
  MCP): crons 38–45/55/56 e a função `confirmar_impressoes_pendentes` levam
  Bearer (chave publicável); o front já levava. Chamada sem header = 401.
- **v64 (21/set/2026) — baixa o documento que já ficou pronto.** O `create` +
  espera (~24s de orçamento) não cabia: o documento ficava READY **depois** da
  rodada, e a seguinte (20 min depois, pelo backoff) recriava tudo e estourava de
  novo → `sem_codigo` em loop (145 sem etiqueta, 0 geradas na noite de 20/set),
  enquanto o `imprimir` (40s, 1 pedido) gerava normal. Agora
  `gerarEtiquetasShopee` chama `get_shipping_document_result` **antes**; os READY
  vão direto ao download e só o resto passa pelo `create`. Vale para o
  `pregerar` e o `imprimir`.
- **v65 (21/set/2026) — CAUSA RAIZ: 1 pedido com erro envenena o lote.** A v64
  sozinha não resolveu. Teste ao vivo: 20 pedidos juntos (3 com
  `package_can_not_print`) = **0** etiquetas; os mesmos 17 sem os 3 = **17**.
  Agora quem falha (no `create` ou na consulta) sai da lista de
  `get_shipping_document_result`, e o `create` é refeito **uma vez** só com os
  limpos. Validado: lote misto de 20 = 19 geradas. **Regra:** chamada em lote na
  Shopee logistics nunca pode carregar pedido já sabidamente com erro.

**Por que o "app confirma o envio" NÃO avança (testado 23/jul):** o `ship_order`
pelo app falha com **`logistics.lack_of_invoice_data`** — a Shopee exige a NF-e
**enviada a ela** (upload da nota) antes de arranjar o envio. Esse upload é o real
gargalo/lag (Tiny: emite NF → sobe nota na Shopee → confirma envio). O app não
pula isso: a Shopee bloqueia sem a nota, e **não temos a chave da NF no banco**
(`pedidos_tiny.chave_nfe` = 0/595 preenchidos) para subir a nota nós mesmos.
Entre "bloqueado por falta de NF" e "o Tiny já arranjou" (guard pula), não sobra
janela útil para o app confirmar. Foco correto: acelerar o upload da NF (lado
Tiny) e manter o cache cheio (v42).

**`shopee-ship` (app confirma o envio — COEXISTE com o Tiny):**
- `?modulo=ship-param&loja=X&order_sn=Y` — leitura pura (`get_shipping_parameter`).
- `?modulo=confirmar&loja=X&order_sn=Y[&dry=1]` — `ship_order` (mutação). Lê os
  params primeiro; se a Shopee disser "não elegível / já tem pacote" (Tiny já
  arranjou), **pula** (sem corrida). Auto-seleciona endereço `default_address` +
  slot `recommended`. As duas lojas usam canal **pickup** (precisa `address_id` +
  `pickup_time_id`). `dry=1` mostra o payload sem confirmar.
- **Está deployada mas fora do fluxo automático** — o Tiny dá conta hoje. Usar só
  se decidir que o app assume a confirmação (para os que o Tiny ainda não pegou).
- `ship_order` é **ação irreversível** (agenda coleta) — nunca disparar sem
  confirmação explícita, por pedido.

---

## 5.2 NF de devolução (Tiny) — o que a API permite e o que não permite

**Desenho fiscal validado ao vivo (27/jul/2026, NF 001124 autorizada, protocolo
SEFAZ 135263016600187):** devolução = nota de **entrada** (`tipo E`, `tpNF 0`),
natureza **"Devolução de Mercadorias"** (`idNaturezaOperacao 794940395`), série
**13**, `finalidade 4`, CFOP **1202**, `NFref/refNFe` = chave da NF de venda. Ao
criar pela UI informando a chave referenciada, o Tiny preenche cliente, itens e
impostos sozinho; a chave referenciada aparece nas `observacoes` da nota (regex
44 dígitos) — é assim que casamos com `notas_cancelados`.

**Limites da API v3 (testados):**
- **Não cria nota por JSON.** Só por XML pronto (`POST /notas/xml`) — inviável.
- `POST /pedidos/{id}/gerar-nota-fiscal` só aceita `{modelo}` e **falha com 409**
  se o pedido já tem NF (1 pedido = 1 nota) → **não serve para devolução**.
- Não há endpoint de naturezas de operação (o ID 794940395 veio de um GET numa
  devolução manual).
- **Emitir funciona**: `POST /notas/{id}/emitir` (exige escopo
  `notas-fiscais-escrita` no aplicativo API v3 — habilitado em 27/jul; mexer nos
  escopos **revoga o token ativo**, rodar `tiny-refresh-token` depois).

**Fluxo em fases:** Fase 2.5: operador **cria** as devoluções na UI do Tiny; o
app **emite** e **registra** via aba Devoluções → card "Pendentes de emissão"
(`nf-devolucao?modulo=pendentes` lista tipo E Pendentes + match por chave;
`modulo=emitir&id_nota=X&confirmar=1` emite UMA nota, guardas tipo E + situação
1). **Estoque NÃO é lançado pelo app** (decisão: manual/regra no Tiny).

**Fase 3 (VALIDADA em 28/jul/2026 — NF 001125/13 autorizada, ciclo 100% via
app):** `modulo=criar&id_nota_venda=X&confirmar=1` lê a NF de venda na v3 e
inclui a devolução via **API v2** (`nota.fiscal.incluir.php`, secret
`TINY_V2_TOKEN`); depois `emitir` pela v3. Aprendizados que custaram tentativas:
- A v3 devolve texto com **UTF-8 duplamente codificado** ("BrasÃ­lia") —
  `fixEnc()` reverte antes de mandar à v2.
- `incluir` exige **`frete_por_conta`** ("S" = sem frete, como o gabarito).
- **`refNFe` funciona na v2** (campo estruturado preenchido na nota), mas a nota
  criada via API fica com `observacoes` VAZIAS → o match por regex não pega;
  por isso o `criar` grava `id_nota_devolucao` no ato e o `emitir` casa por
  chave OU por id.
- **Série: sempre enviar `serie: "13"`** (das devoluções). Sem o campo, o Tiny
  usou a série 12, cujo nº 000001 estava **INUTILIZADO na SEFAZ** → emissão
  rejeitada (cód. 32). A nota rejeitada 000001/12 (id 820172089) ficou para
  excluir na UI.
- Há **duas naturezas homônimas** "Devolução de Mercadorias" (794940395 manual ×
  718775306 usada pela v2 no match por nome) — CFOP saiu certo (2202
  interestadual automático), mas a contabilidade deve validar qual manter.

**Duas populações de devolução:** (a) cancelados com NF (rastreados em
`notas_cancelados`); (b) **entregues que o cliente devolveu** — fora da varredura;
o `emitir` funciona igual, só não tem onde registrar (match retorna null).

**Falso-positivo de cancelamento (31/jul/2026 — custou 2 NF-e erradas):** o
mapeamento `mapSituacaoPedido` do `tiny-sync` está **CORRETO** (validado contra o
enum oficial v3 `ObterPedidoModelResponse`: 2=Cancelada, 7=Pronto Envio, etc.). A
causa é **flicker REAL upstream (Shopee→Tiny)**: o Tiny reporta `situacao=2`
(Cancelada) por um instante e depois volta para ativo (ex.: 287879/287245, na
verdade ENVIADOS=7). A varredura fotografava esse instante e **nunca removia**; aí
o pedido aparecia como cancelado e alguém gerou+emitiu devolução para venda válida
— **erro fiscal**. Defesas em camadas: (1) front lê `view_devolucoes_lista` (=
`notas_cancelados` JOIN `pedidos_tiny` WHERE `situacao='cancelada'`) — esconde os
que voltaram a ativo; (2) `criar` (v3.7) tem **guard ao vivo**: consulta
`/pedidos/{id}` no Tiny e recusa se `situacao != 2` — **nunca confie só no
espelho**; (3) `varrer-cancelados` (v3.8) só insere se o Tiny **confirmar ao vivo**
`situacao==2` (ignora flicker já revertido na origem) + remove falsos-positivos
sem devolução. Rate-limit da **API v2**: 60 req/min nesta conta (header
`x-limit-api`); NÃO faça retry na v2 no código 6 (reinicia o cooldown).

---

**Fila SVL sem fantasmas (31/ago/2026):** `devolucoes_svl` é uma **VIEW** sobre
`devolucoes_svl_base` que esconde as órfãs já resolvidas por clone
(`devolucao_clonadas.id_novo IS NOT NULL`). O front lê/ATUALIZA pela view
(auto-atualizável); **UPSERT não atravessa view** — a `devolucoes-svl-sync`
grava na `_base`. Nota com data de emissão >~30 dias é recusada pela SEFAZ na
emissão direta: o caminho é o clone com data de hoje (`clonar-lote`). Excesso
de emissões num dia dispara **SEFAZ 656 "Consumo Indevido"** — parar sem retry
e espalhar no tempo (cron temporário jobid 98 drena o backlog; remover quando
`recriados=0`).

## 5.2.1 Bipar etiqueta de devolução do Mercado Livre (22/set/2026)

A etiqueta de devolução do ML **não tem o nosso número de pedido**. O QR é
`{"id":"<shipment_id>","t":"lm"}` e o código de barras é o mesmo número puro
(11 dígitos) — é o id do **envio de retorno**, que não é o envio de ida nem
existe em nenhuma tabela nossa (`ml_billing_detalhes.shipment_id` está 0/10.209
preenchido). Por isso a bipagem em Devoluções nunca casava: o
`DevolucoesRecebidas.buscar()` só procurava `numero_ecommerce`, `numero_pedido`
e `codigo_rastreamento` no espelho do Tiny.

Único caminho que o ML expõe: **`GET /shipments/{id}`** com o token da conta
dona devolve `order_id` (validado ao vivo: envio `47938703625` → `type:
"return"`, pedido `2000018261294906` → Tiny 302304, "Mercado Livre (Ottz Pet)",
cancelado, NF 086589). Não há endpoint de returns utilizável:
`/post-purchase/v1|v2/claims/{id}/returns` responde 400/429,
`/post-purchase/v1/returns/...` não existe e `/stock/withdrawals` dá 403 (o app
não tem a role). O que existe e funciona é `/post-purchase/v1/claims/{claim_id}`
(o `mediations[].id` do pedido) — dá motivo e resolução, mas **não** o envio.

- **Edge fn `ml-devolucao-lookup` v4:** `?codigo=<texto bipado>` (ou body
  `{codigo}`) aceita o QR inteiro, o número puro ou texto com vários números;
  tenta as contas conectadas (Ottz primeiro, depois SVL) e cacheia em
  **`ml_envio_devolucao`** (`shipment_id` PK → `order_id`, tipo, status,
  tracking, `bipagens`). Bipar duas vezes o mesmo pacote não volta ao ML.
  Código que o ML não reconhece também é gravado (`encontrado=false` + `erro`)
  para investigar com a etiqueta na mão.
- **Front:** "Fallback 5" no `buscar()` — só entra quando os fallbacks locais
  falham e o texto tem 9–14 dígitos; com o `order_id` na mão refaz a busca
  local normal (e, se o pedido não estiver no espelho, monta card mínimo).
  Mensagem de erro específica quando o ML não reconhece o envio.
- **Pedido de carrinho (pack) — card vazio na 1ª versão:** o Tiny registra
  pedido ML de carrinho pelo **`pack_id`**, não pelo `order_id` (1.589 casos;
  ex.: envio 48015249396 → pedido 2000018379163128 → pack 2000014956563857 →
  Tiny 306039). A busca do Tiny usa `numero_ecommerce in (order_id,
  pedidos.pack_id)`; status/itens/registro ficam no `order_id`. Pedido do
  **Full** não passa pela nossa separação (`separacao_tiny` vazia): os itens
  vêm de `pedido_itens` (espelho do marketplace). O selo de status diz
  "ML:"/"Shopee:" conforme o canal (antes era sempre "Shopee:").
- **Indexador (v3/v4, cron jobid 114 `27 */2 * * *`, Bearer):**
  `?modulo=indexar&dias=N[&conta=][&reiniciar=1]` — `GET /post-purchase/v1/
  claims/search?player_role=respondent&player_user_id=<conta>&sort=
  last_updated:desc` (1.693 claims na Ottz) → para cada claim que não é
  `cancel_purchase`, **`GET /post-purchase/v2/claims/{id}/returns`** →
  `shipments[]` (`shipment_id`, `tracking_number`, status) + `orders[].order_id`.
  Grava com `origem='indexador'`, `claim_id`, `return_id`; estado por conta em
  `ml_devolucao_index_estado`. **Armadilhas:** o `claims/search` **não traz
  `related_entities`** (a v3 filtrava por ele e só pegava claims tipo
  "returns" — 11 de 40); returns sem devolução = 404 "There is no associated
  return" (mediação resolvida por cobertura, sem o produto voltar); 429 fácil
  (retry com espera). 90 dias: 283+14 claims → 42 envios de retorno em ~41 s.
- **Códigos que o ML não conhece = DEVOLUÇÃO AO REMETENTE (resolvido 22/set
  com a etiqueta física):** `47880155625`, `47880250285`, `47881569283`,
  `47880389898`, `48037688400` (404 `not_found_shipping_id`; outra conta daria
  401). A etiqueta tem remetente **"MELI #0, Rua Jussara 1250, Tamboré,
  Barueri"**, rota `XSP1 > SSP18` e, no topo, **"Ref. ID: 47662448910"** — esse
  é o envio ORIGINAL (despachado por nós, `xd_drop_off`, J&T; `status
  not_delivered` / `substatus returned`) → pedido 2000017707640358 → pack →
  Tiny 288504. O envio da volta é interno do ML e não existe na API pública, e
  o original não cita o id novo (nem em `/history`). **Não é Full** (Full não
  entregue volta para o CD). Solução: digitar o **Ref. ID** (a bipagem normal
  resolve via `/shipments`) ou escolher na lista
  **`view_ml_devolucao_ao_remetente`** (ML `motivo_cancelamento =
  'shipment_not_delivered'`, logística ≠ fulfillment, 90 dias, Tiny por
  `order_id`/`pack_id`, `recebido_em` de `devolucoes_recebidas`; 20 pedidos em
  22/set, nenhum recebido), que a tela mostra quando o ML não reconhece o
  código.
- **Quem vai ao ML (corrigido 24/set):** SÓ o QR `{"id":…,"t":"lm"}` ou um
  número puro de **10–11 dígitos** (id de envio / Ref. ID). A 1ª regra ("tem
  9–14 dígitos em algum lugar") mandava ao ML os rastreios da **Shopee**
  (`BR263476903446F`, e o leitor às vezes entrega só os dígitos, 12–13) que não
  estavam no espelho — a bancada via a mensagem do ML ("devolução ao remetente")
  para pacote da Shopee (8 casos em 23–24/set, gravados em `ml_envio_devolucao`
  com `encontrado=false`). Correios (`AP…BR`), J&T/TikTok (15 dígitos) e pedido
  ML de 16 dígitos também ficam fora. Junto: o fallback "rastreio CONTÉM o
  bloco" passou a tentar os 3 maiores blocos, não só o maior (o
  `263476903446` = `BR263476903446F` não casou por isso).

## 5.2.2 Bipar etiqueta do TikTok Shop em Devoluções (24/set/2026)

A etiqueta do TikTok é da **J&T Express Brazil**, rastreio de 15 dígitos
**999881…** (o mesmo da ida — pacote não entregue volta com ela). O Tiny guarda
esse rastreio só na **Bumi** (73/97); na **ACZ, 0 de 537** — e o
`tiktok-sync-pedidos` (outra sessão) não grava o campo. Por isso a bipagem não
casava (ex.: `999881942058407` → pedido **585780818888131762** → Tiny 299731,
cancelado "collection time out").
- **Edge fn `tiktok-rastreio` v1** (separada da `tiktok-sync-pedidos` de
  propósito, §2.1.5/§10): `?modulo=preencher[&dias=15][&max=]` lê
  `tiktok_rastreio_pendentes(p_dias, p_max)` (pedidos não-UNPAID na janela sem
  consulta, ou sem rastreio há >4 h) e chama **`GET /order/202309/orders?ids=`**
  (50 por chamada) → `tracking_number` + `shipping_provider` do pedido e de cada
  `line_items[]` (`package_id`). Grava **`tiktok_rastreios`** (PK `order_id,
  rastreio`, índice em `rastreio`) e **`tiktok_rastreio_estado`**
  (`n_rastreios`, `verificado_em`). `?modulo=pedido&id=` lê um pedido ao vivo.
  Cron jobid **123** `53 */2 * * *` (`dias=20`, Bearer). Backfill de 400 dias
  feito (a RPC corta em 1.000 linhas pelo PostgREST — rodar de novo até
  `pendentes` < 1.000). ~85% dos pedidos têm rastreio; o resto é cancelado
  antes de enviar.
- **Front (`DevolucoesRecebidas.buscar`):** fallback TikTok ANTES do ML —
  tokens de 10–20 dígitos em `tiktok_rastreios.rastreio` → `order_id` →
  `pedidos_tiny.numero_ecommerce`. Card TikTok: status de `tiktok_pedidos`,
  motivo de `tiktok_cancelamentos.motivo_texto` / `tiktok_devolucoes`, itens de
  `tiktok_pedido_itens` quando a separação não tem (cada linha = 1 unidade →
  agrupa por SKU; brinde marcado). Selo "TikTok:".
- Os 15 dígitos da J&T **não** vão ao ML (regra em §5.2.1 — só QR `"t":"lm"`
  ou número puro de 10–11 dígitos).

## 5.2.3 Automação de NF de devolução — SVL/Bumi (30/set/2026)

Pedido do dono: gerar a NF de devolução sozinha para **todo** pedido que precisa
dela. Decisões dele (30/set): casos = **cancelado com NF autorizada, falha de
entrega, extravio, reembolso com produto e reembolso só em dinheiro** (este e o
extravio são "devolução simbólica" — produto não volta; decisão fiscal do dono);
reembolso gera nota **na aprovação** (Shopee `ACCEPTED`), não na chegada do
pacote; automação **semi**: o motor CRIA (Pendente) e a **emissão continua no
clique** da equipe (lista da SVL em `/devolucoes`). Fase 1 = conta SVL (Bumi
Shopee + [SVLL] ML); depois Ottz.
- **Fila:** `view_devolucao_auto_candidatos_svl` — pedidos desde 01/ago dos canais
  `Bumi Pet [Shopee]`/`Sevilla Store [SHOPEE]`/`[SVLL] Mercado Livre`: cancelados no
  Tiny principal (menos `Unpaid Order` = nunca faturado) + reembolsos Shopee
  `ACCEPTED` da loja 759046323 com `solucao` preenchida. Some da fila o que já tem
  estado final em **`devolucao_auto`** (PK conta+order_sn: caso, estado, chave da
  venda, id/nº da nota, `itens_parcial`, detalhe, tentativas, `proxima_em`).
- **`nf-devolucao` v3.21 (`criar`, conta svl):** pedido **não** cancelado passa se
  há reembolso `ACCEPTED` no espelho (`guard = reembolso_aceito(return_sn, itens|
  valor|parcial)`). **ARMADILHA de SKU:** a devolução Shopee traz o SKU do
  ANÚNCIO (pai) e a NF da SVL traz o SKU do Tiny com **kit aberto** em
  componentes (15205 = 2× 15190; 15836 = 2× 15679). Reembolso que cobre o pedido
  todo (itens ou valor) = **NF inteira**; parcial traduz `pedido_itens`
  (pai→filho) e abre o kit por `produto_kits`; o que não casar → `revisar_itens`
  (nunca chuta item). **Anti-duplicata em todas as origens, também no dry:**
  `notas_cancelados`, `devolucoes_svl_base.chave_referenciada`, `devolucao_auto`.
  Nota criada entra na hora em `devolucoes_svl_base`. Recusas têm `codigo`
  (`sem_pedido_svl`, `sem_nf_venda`, `venda_nao_autorizada`, `nao_cancelado`,
  `ja_existe`, `revisar_itens`, `itens_sem_ncm`, `v2_bloqueada`). Série default da
  SVL corrigida para **12** (era "1", a da venda).
- **Espelho com a chave da venda:** `devolucoes_svl_base` nunca guardou
  `chave_referenciada` (o sync lê só a LISTA do Tiny) → o motor não enxergava as
  ~740 devoluções que a equipe emitiu na mão em ago/set. `devolucao-auto?modulo=
  espelhar` lê o detalhe (`observacoes` → 44 dígitos) e marca `chave_lida_em`
  (nota criada pela API v2 não tem observações → fica sem chave; essas são
  cobertas por `devolucao_auto`). **O motor não cria nada enquanto houver nota
  desde 01/ago sem chave lida.**
- **Edge fn `devolucao-auto` v1:** `status` · `espelhar[&dias][&max_det]` ·
  `processar[&max=3][&dry=1]` (espelha o recente → aborta se falta chave → rodada
  morta no meio vira `revisar`, nunca retenta → chama o `criar` com `confirmar=1`
  → grava o estado). `sem_pedido_svl` retenta a cada 12 h (até 4×: pode não ter
  faturado ainda); erro retenta com espera crescente (até 5×); v2 bloqueada para a
  rodada sem contar tentativa.
- **Tela:** painel "Automação de devoluções" no topo da aba SVL (contagem por
  estado + casos que precisam de gente, com o motivo) e selo "automática · caso ·
  pedido" na nota criada pelo motor (`DevolucaoAutoSvlPainel.tsx`,
  `src/lib/devolucaoAuto.ts`).
- **Validado em simulação (30/set):** extravio 260913U8DJ5H8M → NF 054358 (10933
  ×6); falha 260925VVBKN42G → NF 056259 (15679 ×5); reembolsos 2609263252K37Y →
  NF 056420 (14404 ×1 + 15679 ×2) e 260918BXQUP2M8 → NF 055207 (15190 ×2); cancelado
  de 30/09 → `sem_pedido_svl` (não faturado).
- **No ar (30/set):** cron **135** `devolucao-auto-svl` (`11,26,41,56`, `processar&max=3`,
  Bearer) — só cria. Primeiras reais: **001470** (260723EXDKDSX0, R$ 48,90, 14758 ×5),
  **001471** (260728SXKKY0N8, R$ 79,92) e **001472** (260728SYG4JKA4, parcial: 1 de 2
  kits, R$ 89,90), conferidas no Tiny (série 12, tipo E, finalidade 4, NCM ok). Fila
  inicial ~700 (maioria deve dar `ja_existe` — a equipe já emitia na mão) ≈ 2–3 dias
  para drenar. **A equipe deve PARAR de criar devolução na mão no Tiny SVL** para os
  casos cobertos — o controle de duplicata só enxerga nota manual depois do espelho
  (a cada rodada, 4 dias para trás).
- **EMISSÃO automática (18/out/2026, decisão do dono — opção B):** a criação funcionava,
  mas a emissão ficava no clique e, de 01/10 a 18/10, **456 notas** criadas pelo motor
  ficaram Pendentes (~R$ 36 mil). `devolucao-auto` **v6** `?modulo=emitir[&max=3][&dry=1]`:
  só as notas que o MOTOR criou (`devolucao_auto.estado = 'criada'`) e seguem `situacao 1`
  em `devolucoes_svl_base`, a mais antiga primeiro, pelo mesmo caminho do botão
  (`nf-devolucao` POST `{modulo:"emitir", conta:"svl", id_nota, confirmar:"1"}`), 4 s entre
  notas, orçamento de 40 s. **SEFAZ 656** = para a rodada, pausa de 1 h e aviso no Discord
  (canal `devolucoes`); recusa = a nota espera 12 h (aviso só na 1ª); "ainda processando" =
  1 h; nota com **mais de 29 dias** não é emitida (a SEFAZ recusa — clonar; aviso 1×/dia às
  9h). Cada tentativa em `debug_fulfillment` (`modulo 'devolucao-auto-emitir'`, `etapa` = id
  da nota; 200 autorizada · 429 = 656 · 409 recusa · 202 processando). Cron **158**
  `devolucao-auto-emitir-svl` (`3,18,33,48`, `max=3`, Bearer publicável) ≈ 12 notas/h → o
  backlog drena em ~1,6 dia. 1ª real: **001489** autorizada ("autorização fora de prazo" —
  nota antiga, a SEFAZ aceita até ~30 dias). Nota criada à mão pela equipe NÃO é emitida
  pelo robô.
- **Varredura HISTÓRICA + devoluções das vendas antigas da SVL (12–19/nov/2026, opção A do dono: "tudo que o
  Tiny dá").** Inventário só de leitura em `devolucao_hist_estado` / `_pedidos` / `_notas` (SQL + rollback em
  `docs/devolucoes-varredura-historica.sql`), preenchido por `devolucao-auto?modulo=varrer-historico&conta=svl|ottz`
  (crons **175/176**, DESLIGADOS em 19/nov — varredura concluída: SVL pedidos desde 29/10/2024, notas desde jan/2025;
  Ottz pedidos desde 20/02/2025, notas desde 30/06/2025 — limite do plano do Tiny, janela que anda 1 dia por dia).
  `view_devolucao_hist_candidatos` = NF de venda AUTORIZADA (6/7) cujo pedido está cancelado (na conta, na outra conta
  pela cópia fiscal da Bumi, ou no espelho dos marketplaces) × devolução já existente (`exata` mesmo CPF+valor,
  `chave`, `parcial_possivel`, `nenhuma`). Contagem em 19/nov (faltam / R$): **SVL 1.086 / R$ 59,2 mil** (Shopee
  Bumi 928, ML SVL 158; a SVL não tinha NENHUMA devolução antes de 27/03/2026) · **Ottz 4.253 / R$ 228 mil** (jul/25 →
  nov/26, ~230–470 por mês; 11 parciais possíveis). **Emissão da SVL ligada em 19/nov (OK do dono):**
  `nf-devolucao` **v3.24** — `criar&conta=svl` aceita `id_nota_venda` + `pedido_svl_id` (venda que vive NO Tiny SVL,
  sem pedido no principal; guard = pedido cancelado AO VIVO no Tiny SVL e `idNotaFiscal` do pedido = a nota; data da
  devolução = hoje, então não precisa de clone) e `devolucao-auto` **v8** `?modulo=processar-historico[&max][&dry=1]
  [&desde=AAAA-MM-DD]` = candidatos `devolucao='nenhuma'` e `canc_conta`, **mais recentes primeiro** (se o contador
  mandar parar numa data, `desde` corta), gravados em `devolucao_auto` com `caso='historico_cancelado'` (erro não
  retenta: vira `revisar`); a emissão segue pelo `emitir` de sempre (cron 158, ~12 notas/h). Cron **181**
  `devolucao-hist-criar-svl` (`8-58/10`, max=6 ≈ 36 criações/h). 1ª real: **002089/12** (260817K4CX1MAG). Casos fora
  do motor (olhar à mão): `canc_outra_conta`/`canc_marketplace` sem cancelamento na própria conta (16) e
  `parcial_possivel` (6).
- **Ottz — ligada em 22/nov/2026 (opção A do dono: só vendas do Lucro Real) e TRAVADA no regime do Tiny.** A ACZ é
  Lucro Real (CRT 3) no Tiny desde **10/08/2026**; venda do Simples devolvida hoje sairia com crédito de ICMS/PIS/COFINS
  indevido (R$ 17,9 mil de PIS/COFINS + R$ 13,6–34,9 mil de ICMS sobre R$ 193,9 mil). Migração
  `devolucoes_hist_regime_emitente`: `view_devolucao_hist_candidatos` ganhou `emit_cnpj` (da chave) e `regime_venda`
  (`lucro_real` = CST de 2 dígitos em `fiscal_nfe_item`, `simples` = 3, nulo = sem XML no espelho) e o caso `chave`
  passou a contar `devolucao_auto.estado = 'emitida'`. Ottz sem devolução em 22/nov: ACZ lucro_real **459 / R$ 28 mil**
  (10/08–11/11) · ACZ simples 482 / R$ 27,5 mil · ACZ sem XML 3.262 / R$ 169,7 mil (antes de 14/06/26) · Jussara 6 (as
  notas da Bumi/Jussara, CNPJ 46176256000155, também vivem no Tiny da Ottz — excluídas pelo CNPJ). `nf-devolucao`
  **v3.25**: o caminho direto `id_nota_venda + pedido_id` (guard = pedido cancelado AO VIVO + nota do pedido) vale nas
  duas contas; param `natureza` opcional. `devolucao-auto` **v9**: `processar-historico&conta=ottz` (série 13, só
  `regime_venda='lucro_real'` e `emit_cnpj` ACZ) cria E emite na mesma rodada; recusa retenta 1 h depois (até 3×);
  656 pausa 1 h. **Achado que travou tudo:** a nota criada pela **API v2** (`nota.fiscal.incluir`) na Ottz nasce com
  `regimeTributario 1` (Simples), ICMS 0 — a 1ª real **001152/13** foi REJEITADA pela SEFAZ (**481: Código Regime
  Tributário do emitente diverge do cadastro**); a 2ª (**001153/13**, criada sem emitir, pedindo `serie=5`) veio igual e
  o Tiny ignorou a série (manteve a 13). Não é a natureza: a devolução manual 093354/5 (19/nov, pela tela do Tiny) usa a
  MESMA natureza 794940395 e saiu regime 3, ICMS CST 00 igual ao da venda, PIS/COFINS 50. A v2 não tem campo de regime
  (doc oficial) nem alterar nota; a v3 não cria nota por JSON. **Motor da Ottz SEM cron** (nada roda — religado em 26/nov, ver abaixo); as duas notas
  estão `revisar` em `devolucao_auto` e aparecem em "Pendentes de emissão" da Ottz — corrigir o regime na tela do
  Tiny e emitir pelo app (1ª nota autorizada confirma o caminho) ou excluir. Caminhos: (A) Tiny/suporte: de onde a API
  tira o regime (configuração da integração criada no Simples?) · (B) montar o XML da devolução nós mesmos
  (`POST /notas/xml`, CRT 3 espelhando a venda) — pede o contador · (C) devolução das vendas do Simples: natureza SEM
  crédito (ICMS 90/41, PIS/COFINS 98/99) pelo param `natureza`, ou não emitir (receita já no DAS) — decisão do contador.
  SVL (Simples) não é afetada: 1.083 criadas, cron 158 emitindo; 1 rejeitada **002803/12** (ML 2000008772034461, "IE do
  destinatário não vinculada ao CNPJ", cliente PJ — arrumar à mão).
- **Ottz RELIGADA em 26/nov/2026 com a natureza do Lucro Real (pedido do dono).** No Tiny da Ottz, a natureza **"Devolução de Venda de Mercadoria - Lucro Real"** faz a v2 criar a nota no **regime 3 com ICMS destacado** (o que a natureza antiga não fazia → 481); a série vem da natureza (**20**, a mesma das vendas; o param `serie` é ignorado). 1ª autorizada: **063975/20** (cancelado 261106KKHNJE1N); 1ª de reembolso: **063980/20** (261121SYCUDQ73). `nf-devolucao` **v3.27** (deploy 46): natureza padrão da Ottz = essa; trava **`nao_acz`** (CNPJ da chave ≠ ACZ) e **`venda_simples`** (NF de venda antes de 10/08/2026 — o Simples fica de fora, decisão do dono); caminho direto aceita só `pedido_id` (a nota vem do pedido); pedido NÃO cancelado com reembolso ACEITO da Shopee Ottz (522186766) também gera, parcial recortado sem abrir kit (a NF da Ottz traz o kit inteiro; o que não casar = `revisar_itens`); anti-duplicata também pelo espelho fiscal (`fiscal_nfe` finalidade 4 da ACZ com a chave em `ref_nfe` — noturno: devolução feita à mão no Tiny HOJE não é vista, **a equipe deve parar de criar devolução da ACZ na mão**). `devolucao-auto` **v11** (deploy 15): `processar-historico&conta=ottz` lê **`view_devolucao_auto_candidatos_ottz`** (cancelados de `notas_cancelados` com NF da ACZ autorizada desde 10/08 + reembolsos ACCEPTED da Shopee Ottz com pedido não cancelado; caso cancelado/extravio/falha_entrega/reembolso_produto/reembolso_dinheiro; erro retenta pela `proxima_em`), cria E emite; `venda_simples`/`nao_acz` = estado `fora_lucro_real`. Cron **196** `devolucao-hist-criar-ottz` (`4-54/10`, max=6) ≈ 36/h; fila inicial ~1.100. SQL + rollback em `docs/devolucao-auto-ottz-lucro-real.sql`. Pendente: as notas 001152/001153 (série 13, regime errado, `revisar`) excluir na tela do Tiny. ML e TikTok da Ottz: só entram os cancelados (reembolso só da Shopee).
- **Ottz: reembolso parcial cujo item não bate com a nota = devolução da NOTA INTEIRA (07/dez/2026, decisão do dono).** `nf-devolucao` **v3.28** (deploy 52, agora por commit fixo `c4a7519`): na conta ottz, quando o `recortarItens` não acha o SKU reembolsado na NF de venda (a Shopee informa o SKU do anúncio), não devolve mais `revisar_itens`; cria a devolução com todos os itens da venda e o guard diz "nota inteira (item reembolsado nao bate…)". Reembolso parcial cujo item BATE continua recortado. SVL não muda. Os 28 casos parados em `revisar` voltaram para `pendente`; 1ª real: NF 068806/20 (2611256UNGXKDB). A devolução fica maior que o valor reembolsado (crédito de imposto sobre a nota toda).
- **Kit desmembrado pela API v2 — 45 notas da SVL recusadas (23–24/nov/2026, opção B do dono).** Quando a venda tem um
  KIT cadastrado como kit (tipo K) na conta SVL, o `nota.fiscal.incluir` da v2 DESMEMBRA o kit nos componentes ao criar a
  devolução e o Tiny recusa a emissão com 400 "o item X está sem a chave de acesso da NF-e referenciada" (o item não casa
  com a NF de origem); kit NÃO cadastrado na SVL (`idProduto 0`) passa. Em 23/nov: 45 notas pendentes de 19/11
  (002163–002369, R$ 3.063,46) retentadas a cada 12 h pelo cron 158 sem chance; não há campo na v2 para evitar o
  desmembramento. Feito: as 45 linhas de `devolucao_auto` em `revisar`; `nf-devolucao` **v3.26** (o `criar` relê a
  nota criada e devolve `itens_enviados` / `itens_criados` / `itens_divergem`); `devolucao-auto` **v10**
  (`itens_divergem` → `revisar`, nunca emite — vale nas duas contas; `?modulo=recriar-kit[&max=1][&dry=1][&order_sn=]`
  = para as linhas `revisar` por kit da SVL cuja nota JÁ FOI EXCLUÍDA no Tiny (GET 404) apaga o espelho
  `devolucoes_svl_base` e a linha do motor, e a venda volta à fila do cron 181; nota que ainda existe não é tocada —
  prévia de 24/nov: 45/45 ainda pendentes). **Pendente do dono:** excluir as 45 na tela do Tiny SVL (`select order_sn,
  numero_nota from devolucao_auto where conta='svl' and estado='revisar' and detalhe ilike '%kit%'`), rodar
  `recriar-kit&max=1`, esperar o cron 181 e conferir se a nova nota veio sem `itens_divergem` — se o kit seguir
  cadastrado como kit na SVL, a API desmembra de novo (a trava só impede a emissão errada; aí o caminho é desfazer o
  kit na SVL ou criar essas notas à mão). Estado SVL em 23/nov: 1.083 criadas (R$ 59.956), 950 autorizadas, 87
  pendentes sem kit (autorizam a ~12/h), 1 rejeitada (002803/12).

## 5.2.3 Anexos na conferência de devolução (30/nov/2026)

Pedido do dono: quem confere já sobe ali mesmo as fotos dos itens com divergência. Aba **Recebidas** de `/devolucoes`
(`DevolucoesRecebidas.tsx` + `src/components/devolucoes/Anexos.tsx` + `src/lib/devolucaoAnexos.ts`):
- **Onde:** botão em cada item ("Anexar"; vira "Anexar divergência" na cor do problema), "Anexo geral" no rodapé e, na
  lista, o botão **Anexos** (com a contagem) que vale também para devolução **já conferida**. No painel do caso (Pede
  resposta), a galeria "Anexos da conferência" é só leitura. Foto, vídeo (MP4/MOV/WebM/3GP) ou PDF, até 50 MB; foto é
  reduzida no navegador (2000 px, JPG). Anexar NÃO é obrigatório. Sem `capture`: o celular oferece câmera ou galeria.
- **Banco:** bucket privado `devolucoes-anexos` (pasta `<devolucao_id>/`) + tabela **`devolucao_anexos`** por devolução +
  `sku`/`item_nome` (nulos = geral). **Não aponta para `devolucao_recebida_itens`**: salvar a conferência apaga e recria
  os itens. Módulos `devolucoes`/`galpao`/`financeiro`; apagar só quem enviou ou `todos`; sem UPDATE; autor e data pelo
  banco (grant por coluna). Migração `devolucao_anexos`, SQL + rollback em `docs/devolucao-anexos.sql`.
- **Ordem ao salvar:** arquivos → devolução → itens → registro dos anexos. Falhou o arquivo = nada salvo e o formulário
  fica. O id da devolução nova nasce na tela (`novoId`) e a gravação é upsert + limpar itens: repetir não duplica. A busca
  fica travada enquanto salva. Cancelar ou bipar outro pedido apaga o que já tinha subido.
- Testado: permissões e repetição no banco (transação desfeita) e a tela com Supabase simulado (falha + nova tentativa,
  celular). **Não conferido com login** (envio real ao Storage).

## 5.3 DRE — categorização de despesas e camada de override

**Fonte das despesas:** `contas_pagar` é **espelho do Tiny**, re-sincronizado
pelo cron `tiny-sync-contas-pagar` (jobid 16, **1×/dia às 4h**) (upsert por `tiny_id`).
Editar/excluir direto ali **é desfeito no próximo sync** — nunca escreva no
espelho para ajustar o DRE.

**Categorização:** a função `categoria_despesa_dre(fornecedor_nome)` (regex no
nome) devolve strings **exatas** que o front precisa casar ao caractere. As
grafias já causaram bug ("Sem itens detalhados"): `Frete/Logística` (sem
espaços), `Outras / a classificar`, `Pessoal/Creative (revisar)`, além de
`Pessoal`, `Aluguel`, `Administrativas`, `Embalagem`, `Financeiras` e as que
saem do DRE (`Mercadoria (ref)`, `Cartão/Financeiro (fora DRE)`, `Impostos`).

**Gastos recorrentes (25/ago/2026):** tabela `dre_gastos_recorrentes`
(descrição, categoria do DRE, valor/mês, `mes_inicio`→`mes_fim`; RLS
authenticated, front escreve). As views `view_dre_despesas`/`_detalhe` expandem
mês a mês até o mês corrente (nunca projetam futuro); no detalhe a linha vem
com `tiny_id NULL` — o front já esconde o override nesse caso. Botão "Gastos
recorrentes" no cabeçalho do `/dre`. **Encerrar** (preenche `mes_fim`) preserva
o histórico; **excluir** apaga de todos os meses. Baseline md5 validado
idêntico com a tabela vazia.

**Override manual (28/jul/2026):** tabela `dre_conta_override` (PK `tiny_id`,
campos `excluir`, `categoria_override`, `motivo`, `editado_por`, `editado_em`;
GRANT anon+authenticated, sem RLS). Sobrevive ao sync porque a chave é o
`tiny_id` estável. As views `view_dre_despesas` e `view_dre_despesas_detalhe`
fazem LEFT JOIN nela: categoria efetiva = `coalesce(categoria_override,
categoria_despesa_dre(...))`; o agregado tira `excluir=true` da soma; o detalhe
**mostra** a excluída (flag `excluida`) para dar "restaurar". Regra de ouro ao
mexer nessas views: **capture baseline antes/depois** (override vazio tem de dar
idêntico ao centavo — validado). O front (`/dre`) grava por lançamento no
drill-down e recarrega os totais. Receita/CMV expandem por empresa a partir de
`view_dre_operacional`.

**Deduções: "Diferença no repasse" (30/nov/2026, opção A do dono):** no drill das Deduções Marketplace (`dre.tsx`), "Ajuste comercial" e
"Outras (escrow)" viraram UMA coluna = `outras_escrow − ajuste_comercial` (só front; view, Total e margem iguais; a soma das colunas bateu com o
Total nas 45 linhas mês/canal de mai–nov). `outras_escrow` é a SOBRA da conta, não uma taxa: o `ajuste_acao_comercial` da Shopee (cupom da
Shopee, moedas, Pix) entra na view como crédito, mas não muda o repasse (repasse = base − comissão − taxa de serviço), e a sobra o soma de volta.
O que resta na Shopee é quase todo `venda − cost_of_goods_sold` (em out/nov, todos os pedidos com diferença tinham item em `platform_sale`; antes
disso o `raw_json` já foi limpo). ML = Flex (transportadora − crédito) + pedidos sem margem; TikTok = taxas estimadas de pedidos com taxas nulas;
Amazon = poucos pedidos (causa não apurada). **Pendente:** pedido `cobertura_cmv = 'completo'` com `margem` NULA soma a venda e não soma a
margem, e infla as Deduções (ML: 18 pedidos em jul, R$ 433; 6 em nov, R$ 64).

**Bônus de produção não conta duas vezes (23/nov/2026, opção A do dono):** o bônus por saco (R$ 1,80 mandioca / R$ 2,50 misturas) já está no CMV dos produtos fabricados (custo manual lançado pela Produção em 10/11) e o pagamento também vai ao Tiny (Pessoal, às vezes junto da diária). `view_dre_despesas` e `view_dre_despesas_detalhe` abatem de Pessoal o bônus pago no mês pelo registro da aba Bônus (`producao_bonus_pagamento`, mês de `pago_em`); no drill = grupo "Bônus de produção (já no CMV)", negativo, sem tiny_id. Nov/26: Pessoal 21,9 → 13,9 mil, lucro 2,9% → 4,4%; outros meses idênticos (md5). **Todo bônus pago tem de ser registrado na aba Bônus** (senão fica em dobro). SQL em `docs/dre-bonus-producao-no-cmv.sql`; baseline `_bkp_dre_mensal_bonus_23nov`.

**RAC ZUZA sempre fora do DRE (30/nov/2026, pedido do dono):** as embalagens dela já entram no CMV. `categoria_despesa_dre` devolve `Mercadoria (ref)` para nome com a palavra "zuza" (migração `dre_rac_zuza_fora`; nenhum outro fornecedor mudou). Segue no contas a pagar, no fluxo e no balanço (em aberto = Fornecedores de mercadoria). **Categoria escolhida à mão no DRE vale mais que a regra**: o lançamento de 24/11 (821127701, R$ 7.693,11) está como `Embalagem` à mão e saiu por `excluir = true` (lucro de nov +7.693,11, ao centavo). O saco comprado só vira ativo (matéria-prima) com a entrada na Produção; a desta compra não foi achada. SQL + rollback em `docs/dre-rac-zuza-fora.sql`.

---

## 5.4 Fluxo de caixa × Shopee Acelera

As **duas lojas** usam o Shopee Acelera (antecipação de repasse; Ottz desde maio,
Bumi desde 28/08/2026). O "Resgate do Shopee Acelera" entra em
`transacoes_carteira` como `FAST_ESCROW_DISBURSE` **sem `pedido_id`**, e os
pedidos que ele paga **nunca** ganham "Renda do pedido" (`ESCROW_VERIFIED_ADD`).
Consequência: "pedido sem evento na carteira" ≠ "a receber". Em 14/set a
projeção mostrava R$ 259 mil de entradas Shopee em 7 dias; R$ 202 mil já tinham
entrado via resgate. Modelo atual (opção A): `view_shopee_a_receber_acelera`
aloca os resgates dos últimos 45 dias aos pedidos sem evento (60 dias) do mais
antigo para o mais novo (FIFO) e marca `coberto_por_resgate`; as views
`view_fluxo_caixa_eventos` e `view_carteira_a_receber` só contam os descobertos
("disponível p/ resgate", em D+1 — o resgate é **manual**, entra quando alguém
clica). Validação: a alocação fecha ao centavo com os resgates e os descobertos
começam logo após o último resgate de cada loja. `FAST_ESCROW_DEDUCT` ("Ajuste
do Shopee Acelera") é pequeno (3–4% do antecipado): cancelamento/valor menor.

## 5.4.1 Fluxo de caixa sem Shopee Acelera (22/set/2026)

O dono desligou o Acelera nas duas lojas (último resgate: Ottz 06/09, Bumi
09/09). A projeção ainda tratava todo pedido Shopee sem evento como
"disponível p/ resgate amanhã" — R$ 114 mil caindo em D+1 que na verdade entram
ao longo de duas semanas.
- **Prazo real medido** (pedido → crédito "recebimento do pedido" na
  carteira, ago/set): mediana 8 dias Ottz / 7 Bumi, p90 13 dias.
  `view_shopee_lag_liberacao` = distribuição empírica por loja (pedidos de 21
  a 90 dias atrás).
- **Modo do Acelera por loja:** `shopee_acelera_config(shop_id, modo
  auto|ligado|desligado)` + `view_shopee_acelera_status` (auto = resgate nos
  últimos 10 dias). Volta a ligar sozinho se alguém resgatar.
- **Sem Acelera:** cada pedido pendente é espalhado pelos próximos dias pela
  distribuição, condicionada ao que já esperou; pedido com >30 dias sem
  crédito não entra; concluído sem crédito entra em D+1 se tiver até 14 dias.
  A venda projetada da Shopee usa a mesma distribuição (antes: +3 dias).
  Com Acelera ligado, a regra antiga continua valendo.
- **Performance:** a projeção virou **`mv_fluxo_caixa_eventos`** (refresh no
  cron 62, a cada 20 min; ~5 s). `view_fluxo_caixa_eventos` é view fina sobre
  ela (leitura 43 ms) e ganhou `atualizado_em`; a lógica viva está em
  `view_fluxo_caixa_eventos_live`. `view_fluxo_caixa_diario` foi recriada
  (dependia do nome). O snapshot diário (cron `fluxo-caixa-snapshot`, 09:15
  UTC) lê a view fina, então mede a projeção com até 20 min de atraso.
- `view_carteira_a_receber` troca os rótulos "disponível p/ resgate" por
  "libera após a entrega" / "aguardando crédito" quando o Acelera está
  desligado. A tela `/fluxo-caixa` mostra o modo por loja no cabeçalho.
- **Shopee só credita em DIA ÚTIL (conferido 22/set):** em 14 sáb/dom sem
  Acelera, 22 dias com zero crédito; segunda tem ~2,5× um dia útil (235
  créditos, R$ 10,4 mil × ~100 / R$ 4 mil); feriado igual (07/09 = 1 crédito,
  08/09 = 227). Janela 09h–18h. Camada `view_fluxo_caixa_eventos_ajustado` move
  só as ENTRADAS Shopee para `proximo_dia_util(dia)` (fim de semana +
  `feriados_nacionais`, cadastrados até dez/2027 — **renovar a tabela todo
  ano**) e reagrega; a matview lê dessa camada. Total de 60 dias idêntico ao
  centavo. Mercado Livre libera todos os dias (sáb 515, dom 369 em 60 d) e não
  entra na regra.
- **PIX/transferência avulsa do Mercado Pago fica FORA (decisão do dono,
  22/set):** `transacoes_carteira.tipo='recebimento_avulso'` é quase sempre
  dinheiro próprio mudando de conta (saque da carteira Shopee → MP, transferência
  dos bancos). Saiu da projeção (`ml_real`), do `view_carteira_a_receber` e do
  `view_fluxo_caixa_previsto_realizado` — em 21 dias eram R$ 285 mil de
  "realizado" contra R$ 95 mil de liberação real de vendas do ML, e 10 avulsos
  de mar–ago presos como "pendente" no espelho viravam R$ 1.439 fantasmas em
  HOJE. Os lançamentos continuam na carteira; só não contam como caixa.
- Previsto × realizado antes da mudança mostrava o sintoma: dias de resgate
  com +R$ 60–108 mil e os demais sistematicamente abaixo do previsto.

## 5.4.2 Previsão × realizado e pedidos reembolsados fora do a receber (23/dez/2026)

Conferência pedida pelo dono (23/11 a 22/12, entradas de venda ≈ R$ 514 mil): a previsão feita 1 dia antes somou R$ 996 mil (+94%), 3 dias antes R$ 621 mil, 7 dias antes R$ 703 mil (+37%) e 14 dias antes R$ 531 mil (+3%). Segunda-feira: previsto R$ 65–71 mil × R$ 26 mil reais (a Shopee hoje credita na segunda ~1,4× um dia útil, não 2,5×); terça a sexta com 3–7 dias de antecedência fica perto (16–21 × 15–18 mil). Causas: tudo que está atrasado cai em D+1; o acúmulo do fim de semana na segunda; a Bumi voltou a usar o Acelera (resgates 29/11 R$ 28,7 mil e 09/12 R$ 39,3 mil; desde 10/12 só ~R$ 7 mil/semana de crédito normal) e a regra `auto` (resgate nos últimos 10 dias) a trata como desligada; o Mercado Livre libera em lote (21/12 20h27: 973 pagamentos de uma vez) e a projeção de vendas dele só começa 11 dias à frente. **O painel previsto × realizado (`view_fluxo_caixa_previsto_realizado`) compara com a previsão do PRÓPRIO dia, que é ~zero desde 24/11** (as entradas da Shopee começam em D+1), e o realizado soma transferências do Mercado Pago que não são venda (`outro_mp`: R$ 93 mil em 30 dias). `pedidos.escrow_release_time`/`escrow_status` nunca são preenchidos (0 de 7.391). **Nada disso foi corrigido ainda** (opções A/B/C com o dono).

**Pedido sem crédito há mais de 14 dias (dono: "é crédito nosso, tem que entrar"):** dos R$ 20,6 mil da Ottz, R$ 9,2 mil (211 pedidos) são reembolso ACEITO por "não recebi o pacote" (a Shopee devolveu o dinheiro ao comprador e não repassa; compensação 0 em todos; no histórico de 15/09–15/11, de R$ 12,9 mil nesses casos entraram R$ 3,2 mil) e o resto é só demora: R$ 6,6 mil entregues esperando o comprador confirmar (quase tudo de 06–08/12), R$ 2,7 mil ainda em trânsito e R$ 0,9 mil concluídos. Em outubro, 100% dos pedidos da Ottz sem devolução receberam crédito (5.198 pedidos); só os 92 com devolução ficaram sem (1,8% do valor). **Ajuste agendado (cron `shopee-a-receber-sem-reembolso`, 23/dez 22h37, se desagenda; resultado em `debug_fulfillment` modulo `shopee-a-receber-ddl`; SQL em `docs/shopee-a-receber-sem-reembolso.sql`):** `view_shopee_a_receber_acelera` deixa de contar pedido com devolução `ACCEPTED` cujo reembolso cobre o pedido inteiro (`refund_amount >= recebido_estimado`) — cascata para `view_carteira_a_receber`, saldo das carteiras, Dashboard e a projeção; ensaio: Ottz R$ 119,3 → 106,6 mil, Bumi R$ 72,1 → 68,0 mil. View nova `view_shopee_reembolso_sem_repasse` (60 dias, por pedido: motivo, reembolsado, compensação, líquido na carteira) = o que cobrar da Shopee: "não recebi" sem nenhum repasse em 60 dias = Ottz 289 pedidos / R$ 12,2 mil, Bumi 98 / R$ 4,1 mil.

## 5.5 Separação — botão único "Imprimir etiqueta" (TAG nasce ao imprimir)

Pedido do dono (14/set/2026): um clique imprime e aplica a TAG, sem que o
marcador do Tiny (1 chamada por pedido, ~0,4 s cada) atrase o papel, e a TAG
só vale para quem saiu. Ordem no front (`imprimirComTag` em `separacao.tsx`):
1. `separacao-imprimir?modulo=reservar&grupo=<tag_sugerida>` — aloca a TAG do
   dia, grava `tags_lote(status='imprimindo')` e `separacao_tiny.tag_lote` nos
   pedidos sem TAG da linha. **Só banco, instantâneo.**
2. Imprime pela TAG pelo caminho de sempre (`imprimirPorSku`: Shopee por lote,
   ML pedido a pedido, identificadora no fim). `imprimirLoteApi`/`imprimirMlPedidos`
   agora devolvem a lista do que saiu.
3. `separacao-imprimir?modulo=aplicar&tag=X` body `{order_sns_ok}` — marcador no
   Tiny só nos impressos (+ quem já constava em `impressao_etiquetas`), com
   orçamento de 20 s e retomada (`restantes`; o front chama em laço, idempotente
   por `tags_aplicadas_pedidos`). Ao finalizar, quem NÃO saiu perde a TAG no
   sistema e volta para a fila; `tags_lote` vira `aplicada` com a contagem real.
Linha que já tem TAG só imprime. "Aplicar TAG em massa" (tag-lote antigo) segue
existindo na barra. Função separada da `tiny-separacao` (crítica; outras sessões
mexem). **Fase 2 (a testar): embalar automaticamente os pedidos com impressão
confirmada** — o gancho natural é o `confirmar-impressao` (job `done`).
**Lote de no máximo 50 pedidos Shopee por loja (02/dez/2026, `separacao-imprimir` v2, deploy 11; fonte em
`supabase/functions/separacao-imprimir/`):** o `imprimir` da `shopee-sync-ads` recusa TAG com mais de 50 pedidos da
mesma loja ("a Shopee limita 50 por vez") e responde 200 com `ok:false` e 0 etiquetas — a tela mostrava "0 etiqueta(s)
enviadas" como sucesso e o `aplicar` desfazia a TAG. A linha 15679 · SPX · 5un (155 pedidos: Ottz 102, Bumi 53) ficou
travada das 07h06 às 08h49 (11 tentativas). Agora o `reservar` pega os 50 de prazo (`ship_by_date`) mais curto por loja
Shopee; o resto fica na fila (`ficaram_para_proxima` na resposta) e o próximo clique faz a próxima TAG. ML sem limite.
Bloco de 50 = job de ~830 kB na fila própria, impresso normal. A tela trata `ok:false` do `imprimir` como
aviso com a `mensagem` (Separação, Lotes do dia, Multi SKU, A enviar/Risco). Lote pequeno que sai com 0 logo depois da venda = etiqueta
ainda não gerada pela Shopee (o `pregerar` grava minutos depois); clicar de novo resolve.

**Mercado Livre: um dia de envio por TAG (28/dez/2026, pedido do dono; `separacao-imprimir` v3).** A linha "produto · ML · quantidade" junta Flex e agência de vários dias e a TAG levava tudo. Agora o `reservar` pega só o dia mais urgente (`dia_envio`); o mesmo clique segue com outra TAG enquanto houver pedido vencendo até hoje (`ml_ate_hoje`, parâmetro `&apos=<dia já tentado>`) e avisa quantos ficaram para dias futuros. Dia em que nada saiu não trava a linha: vai ao próximo. TAG recém-criada imprime só ela (`soTag`). Flex e agência do MESMO dia continuam juntos. Shopee não mudou.

## 5.5.0.1 Impresso = embalado — DESFEITO (14→15/dez/2026, pedido do dono)

Em 14/dez o gatilho `trg_impressao_embalar` marcava embalado sozinho quando a impressora confirmava a etiqueta; em 15/dez o dono
pediu para desfazer (migração `separacao_embalar_ao_imprimir_desfaz`): voltou o clique em "Marcar embalado". Nas 9 h em que ficou ligado,
68 pedidos (15/dez 08h23–09h01, Kevin/Nikolas/Vinicius) foram embalados por ele (`separacao_log` evento 'embalado', `detalhe.via =
impressao_confirmada`) e não foram revertidos. Continuam valendo: o monitor (`/monitor`) com a regra de antes de 13/dez (embalado = registro de embalado) e o aviso "NÃO IMPRIMIR MUITAS TAGS
DE UMA VEZ". **Monitoramento (`/monitoramento`, 15/dez):** cada cartão mostra "Impressa por" (1ª `etiqueta_impressa` da TAG no
`separacao_log`, senão quem criou a TAG) e o botão "Reimprimir etiquetas" (forçado: Shopee por loja com `forcar=1`, ML/TikTok pedido a
pedido, na impressora da Separação, com confirmação, e depois a identificadora). A identificadora voltou a sair também em lote de 1 pedido (15/dez; inclusive no automático do painel Lotes do dia, que pulava desde ago). As funções de impressão saíram de `separacao.tsx` para `src/lib/imprimirEtiquetas.ts`.

## 5.5.0.2 Impresso = embalado de novo, no nome de quem imprimiu (29/dez/2026, pedido do dono)

A página de Separação NÃO muda (ordem do dono); mudam o banco, `/monitoramento` e `/historico-separacao`. SQL + desfazer em `docs/separacao-impresso-embalado.sql`, aplicação agendada para 29/dez 22h47 BRT (cron 271 `separacao-impresso-criar`, resultado em `debug_fulfillment` modulo `separacao-impresso-ddl` etapa `resultado`; os dois crons se desagendam).
- **Banco:** etiqueta `done` → pedido embalado (`trg_impressao_embalar`; erro continua na fila), registro `embalado` com `detalhe.via = impressao_confirmada` no nome de quem imprimiu (`separacao_quem_imprimiu(tag)`; `trg_log_quem_imprimiu` corrige quando a tela grava o nome depois da confirmação) e a TAG fecha sozinha (`separacao_fechar_tag`: status embalada, `finalizada_por` = quem imprimiu, que é o que Devoluções e Resultados leem). Reimpressão pelo Monitoramento (`via monitoramento-reimprimir`) não troca o responsável. "Marcar embalado" segue como reserva.
- **Telas:** `src/components/separacao/LotesSeparacao.tsx` serve às duas rotas (todos os canais e Multi SKU; antes só Shopee): busca por TAG, pedido, SKU ou produto em 120 dias (bipar a identificadora abre o lote), lote ao lado com responsável, pedidos, reimprimir lote/pedido, linha do tempo; no Histórico, período e aba **Por pessoa** (`separacao_por_pessoa`: embalados × reclamações por item errado, faltando e embalagem). `LotesOuAnterior` mostra a tela anterior enquanto as funções `separacao_lotes`/`separacao_lote_detalhe` não existirem.
- **Voltar à fila** (`separacao_voltar_fila`, módulo galpao): muda no Tiny (PUT situacao 1) e só com o OK dele devolve o pedido, tira a TAG e anula a etiqueta. Só aparece se `separacao_voltar_ligado()` = true, o que depende do teste com pedido real no Tiny (cron 272, 29/dez 23h02, etapa `teste-voltar`). Falta de estoque só se reporta com o pedido na fila: voltar primeiro, reportar na Separação.
- TAGs de 17/12 até a virada não têm `finalizada_por`: as reclamações delas saem "Sem responsável registrado". Preencher com quem imprimiu depende do OK do dono.

## 5.5.0 Embalar sem esperar o Tiny (27/nov/2026, pedido do dono)

Marcar embalado demorava: cada pedido era um `embalar-um` (~0,8 s, PUT no Tiny) e a tela fazia um por vez. Agora a tela chama a RPC
**`separacao_embalar_marcar(p_ids | p_tag, p_forcar, p_por, p_motivo)`** (security definer, authenticated): mesma trava de impressão
confirmada (done/forcado; com `p_forcar` grava a linha `forcado` em `impressao_etiquetas`), põe `separacao_tiny.situacao = 3` na hora
e enfileira em **`separacao_embalar_fila`** (PK separacao_id; tentativas, proxima_em, ultimo_erro, concluido_em, desistiu_em). Devolve
`{marcados, total, bloqueados[ids]}`. Helper único no front: `embalarNoSistema()` em `src/lib/embalar.ts` (Separação: por SKU, por
pedido, lote, vários lotes; Multi SKU; A enviar/Risco). Depois ele dá um empurrão sem esperar em
`tiny-separacao?modulo=embalar-fila` (**v41**, deploy 48), que manda o PUT situacao 3 ao Tiny (4xx → confere se o Tiny já está
embalado), com espera 2^t min (máx 30) e, na 8ª falha, desiste, devolve o pedido à fila do app (situacao 1) e avisa no Discord (erros).
Cron **197** `tiny-separacao-embalar-fila` (`1-59 * * * *`, só chama a função se há pendente). O `sync` da v41 NÃO reverte para 1
quem está pendente nessa fila (e pula a reversão inteira se a leitura da fila falhar). `embalar-um`/`embalar-lote` seguem no ar.
Fonte da função agora em `supabase/functions/tiny-separacao/`.

## 5.5.1 Separação no design novo — fase 1 (22/out/2026)

Pacote "Separação" do Claude Design (zip de 22/out). `SeparacaoPage` abre o visual novo por padrão
(`localStorage separacao.visual`; "Usar o visual antigo" no menu do Atualizar) e, se o novo quebrar na
tela, a `ProtecaoVisualNovo` (error boundary) mostra o antigo com o erro no topo. O novo é um ramo
`if (novo)` dentro da MESMA `FilaPriorizada`: imprimir/TAG/embalar/falta/forçar são as funções de
sempre; peças visuais em `src/components/separacao/ui/kit.tsx` (tokens `--pm-*`, + `--pm-er/spx/ml/tt`).
Topo: impressora (Popover; offline = faixa vermelha com "Trocar para"), Atualizar + Tiny/Processar abertos.
"Pede ação": prazo vencido, cancela hoje/amanhã (`view_risco_cancelamento_resumo`; sem nada na fila
leva a /risco-cancelamento), etiquetas com erro/geração parada (`view_etiquetas_saude`), aguardando a
impressora (estado `sent`), falta de estoque, Multi SKU. Abas Fila · Multi SKU · Lotes do dia (+ links
para Monitoramento/Histórico). "Meu turno" (`separacao.turno`) = bandas de peso: leves {até 4 kg, sem
peso}, pesados {4–8, >8, sem peso}. Seleção → barra escura (embalar impressos, reimprimir forçado,
imprimir). **Fase 2 (22/out):** pedidos da linha, Multi SKU (cartões por combinação + picking em 2
colunas), Lotes do dia (Hoje/Ontem, status, quem finalizou, menu) e "Impressões de hoje" (`separacao_log`
por TAG) no padrão; cor por un/pedido de volta (1 cinza, 2 azul, 3 âmbar, 4 roxo, 5 verde, 6+ vermelho);
"Cancela amanhã" sem valor. Confirmações: `confirmarSep()`/`pedirTextoSep()` (`ui/dialogos.tsx`) abrem o
diálogo desenhado quando o `HostDialogosSep` está montado (visual novo) e caem no `window.confirm/prompt`
no antigo; `VisualNovoSep` (contexto) troca FaltaEstoqueDialog, ForcarEmbalarDialog (quem = `equipe_membros`
+ motivo + confirmação), PedidosDoSku, LotesDoDia e MultiSkuPanel. **Fase 3 (22/out): `/monitoramento` e
`/historico-separacao`** no design, cada um com o antigo de reserva (error boundary). Monitoramento: relógio,
funil, cartões com TAG grande, peso por pedido (nome × un), un/pedido colorido, **"Finalizando como"**
(`localStorage monitoramento.quem`; o crédito `p_por` passa a ser de quem está na bancada, não do login) e
"Desfazer" de 8 s (`monitoramento_finalizar_tag(p_desfazer)`). Histórico: lógica em `useHistorico()`;
etapas em fila com hora/quem e eventos forçados (`detalhe.forcar/forcado`) em vermelho + filtro "Só forçados". **Não conferido na tela** (pede login).

**Fulfillment › dentro do envio (Packing) no design (22/out, fase 2 do Fulfillment):** `src/components/fulfillment/ui/Packing.tsx`
(`PackingNovo`, só apresentação; o `PackingEnvio` de `routes/fulfillment.tsx` segue com toda a lógica e passa os handlers;
a tela antiga fica como reserva na `ProtecaoPacking`). Topo fixo (top 69): separado X de Y, 4 passos (contar → etiquetas →
enviado → Tiny) e UM botão de próximo passo; cartões por item (−/+/digitado, Completar, etiqueta por SKU, "sem cadastro no
Tiny" = SKU sem `id_tiny`, clique no SKU corrige); lateral com impressora, documentos (exclusão confirmada na linha),
observações, recebimento, etapa/data/adicionar item/atualizar por PDF/excluir. Imprimir as etiquetas de volume com tudo contado
move o envio para `pronto_envio`; "Marcar enviado" no novo pede confirmação (lista do que falta) e FICA no envio. As
confirmações usam `confirmarSep` (agora com `lista`, `semCancelar`, `corKicker` e `temHostSep()`); lançar no Tiny mostra a
prévia (transfere / fica de fora) e depois o resultado. Na Reposição: ordenar por coluna (clique no título; 3º clique volta à
ordem do motor), filtro Empresa/Marketplace fixo ao rolar e segmento escolhido em roxo cheio (também na Separação).
**Fase 3 (22/out): Novo envio e Reposição no design**, cada um com o antigo de reserva (`ProtecaoPacking`). Novo envio
(`ui/NovoEnvio.tsx`): passos Conta (ML ACZ/SVL, Shopee Ottz/Bumi ou outro marketplace; à direita Amazon = "Montar envio
na Reposição" e "Importar da Amazon") → PDF (arrastar; tabela com PDF × Enviar e conferência por linha — sem SKU BLOQUEIA,
fora do cadastro/≠ PDF só avisam; `ParsedItem.qtd_pdf` guarda o que veio no PDF) → Coleta e ZPL → Revisar → tela "criado"
(abrir a separação ou voltar ao quadro). Mesmo `salvar()` (agora devolve `{id, atualizado}`; envio com número repetido
pergunta por `confirmarSep` e atualiza pela RPC). Reposição (`ui/Reposicao.tsx`): KPIs, grupos Urgente (vende e CD zerado
ou cobertura < 7 d) / Sugerido (sugestão > 0) / Ok-excesso (recolhido), 40 linhas por grupo com "ver mais", ordenação por
coluna, barra de cobertura × alvo, "A enviar" em caixas da Amazon, depósito da empresa, detalhe por linha, barra escura
de seleção e painel lateral "Montar envio" por conta (Amazon → `PlanoAmazonDialog` de sempre; ML/Shopee → copiar lista +
"Subir o PDF" que abre o Novo envio), "Modelos de caixa" por conta Amazon. O "só com sugestão" da URL vale só no antigo.
**Fase 4 (22/out): Inventário e Tarefas** no design, cada um com o antigo de reserva (`ProtecaoPacking`). Inventário
(`ui/Inventario.tsx`): cartões por conta (disponível, reservado, a caminho, inutilizável em âmbar, nº de anúncios) + "Total nos
Fulls" com o valor a custo da `dashboard_estoque_valor` (o mesmo número do Dashboard; com filtro de empresa vale para as duas) e a
tabela "Por produto" que abre em cada CD/conta, com chips Com inutilizável / Sem SKU vinculado (link "vincular" →
/mapeamento-skus) / Zerado e ordenação por coluna. A leitura do `estoque_fulfillment` passou a ser PAGINADA (899 linhas em 22/out,
o corte é 1.000). Tarefas (`TarefasTab.tsx`, `QuadroNovo` + o ramo novo da `Contagem`): KPIs, segmento por tipo, responsáveis
por iniciais, colunas com "Começar ›"/"Concluir ›" (concluir continua abrindo a tarefa), coluna Feito recolhida ("Ver todas").
Contagem em cartões grandes (foto, entrada de 56 px, Enter vai ao próximo; no filtro "Faltam" o item recém-contado fica na tela
até ir ao próximo), progresso fixo no topo, "Mostrar sistema" e "Conferir com o Tiny e ajustar". O diálogo do ajuste (AjusteTiny)
e a "Nova tarefa" ainda são os antigos. **Não conferido na tela** (pede login).
**Tema claro/escuro (22/out):** botão sol/lua no topo (`BotaoTema` em `__root.tsx`); `src/lib/tema.ts` liga a classe `dark` no
`<html>`, guarda em `localStorage "tema"` e o `SCRIPT_TEMA` aplica antes da 1ª pintura. **Contraste (22/out, pedido do dono:
"cores muito parecidas"):** os tokens `--pm-*` (claro e escuro) ficaram mais separados (fundo × cartão × borda × textos).
Rótulos dos passos do Packing quebram em 2 linhas sem sobrepor, e os botões do cartão (Completar, imprimir) descem de linha.
**Folha de contraste (pacote "Anúncios", 22/out):** os `--pm-*` seguem a folha do Claude Design (claro: fundo 0,95 · cartão 1 ·
área interna 0,94 · divisória 0,86 · borda de cartão 0,78; escuro equivalente) e ganharam **`--pm-bc`** (borda de CONTROLE, L 0,6,
≥ 3:1 — campo, botão secundário, segmento, chip, menu), **`--pm-hv`** (hover), **`--pm-ah`** (acento em hover) e `--pm-shm`. No
escuro o texto sobre o acento passou a branco. Hover dos controles com estilo inline: classes `pm-hv`, `pm-hv-a`, `pm-linha-hv`
(styles.css, com `!important`). Telas novas: controle = borda `--pm-bc`; seleção = roxo cheio.
**IA · Anúncios no design (22/out, pacote "Anúncios"):** fase 1 = lista `/ia/anuncios` (`ListaNova` em `routes/ia.anuncios.tsx`:
situação em segmento, tipo/ordem em select, "Mais filtros" com estoque parado / ainda não vende em / marca, chips do que está ligado,
linha produto → onde vende (logo, loja, preço, margem) → progresso texto · fotos · enviado (enviado = lojas com `ia_publicacao`
publicado) → Abrir/Criar, barra escura de seleção). Fase 2 = tela do anúncio (`ui/TelaAnuncio.tsx`): cabeçalho fixo com o
**DESTINO** (loja; o que muda com ele × o que é um só), progresso Texto → Fotos → Preço → Enviado do destino, "Conferir envio"
(abre a conferência no bloco de envio pelo `abrirSinal` do `Publicar`) e abas; aba Anúncio em duas colunas — à esquerda produto/
referências (`ProdutoTopo compacto`), texto, termos, referências, variações e envio; à direita preço do destino, **capa principal do
destino** (regra `CAPA_DO_DESTINO` da anuncio-publicar) e **onde está anunciado** (`useExistentesAnuncio`, mesma consulta do envio, +
último envio pelo app). Telas antigas de reserva (`ProtecaoPacking`). **Fase 3 pendente:** conferência do envio como painel lateral
em seções, aba Fotos como galeria única com "Adicionar fotos" e revisão foto a foto. **Não conferido na tela** (pede login).

**Mix (17/dez/2026, protótipo aprovado pelo dono, https://claude.ai/artifact/JjLUD9TUCyr1n9WLJPcvTp#play-Mix):** no visual novo, acima do "Pede ação", os cartões **"Despachar hoje, por horário de coleta"** (`CortesDoDia` em `ui/kit.tsx`, lendo `expedicao_tv().cortes`, a mesma conta do /monitor, relida a cada minuto: pedidos do dia ainda não embalados, tempo até o corte, embalados, vencidos e de amanhã em diante; clicar filtra o envio, ML Flex = ML + só Flex). Na aba Fila, os filtros saíram do popover e foram para uma **coluna ao lado** (`ColunaFiltros`/`SecaoFiltro`/`OpcaoFiltro`): Despacho (Despachar hoje = vencidos + vence hoje + sem prazo · Só vencidos · Amanhã · Depois de amanhã · Tudo, sobre o `prazoFiltro`), Envio com o horário de coleta, Loja, Meu turno (saiu da barra de abas) e Situação. A coluna recolhe ("« Recolher" / "» Mostrar filtros · N ligados", `localStorage separacao.filtrosAbertos`). O visual novo **abre em "Despachar hoje"**; os cartões do "Pede ação" continuam levando à fila com "Tudo". Imprimir/TAG/embalar não mudaram. Não conferido com login.

## 5.5.1.1 Excesso de peso: reporte na Separação e peso certo no anúncio (30/nov/2026, pedido do dono)

- **Causa (107 pedidos acima do limite, 60 dias até 30/11, comparados com o peso do anúncio lido ao vivo em 30/11):** a Shopee soma o peso DECLARADO no anúncio (o da variação, quando há) e só
  oferece o envio se couber no limite. Limites de `logistics/get_channel_list`: **Entrega Rápida 10 kg, Turbo 18, Xpress/Retirada/Aéreo 30**.
  Vários anúncios declaram menos que o real (16686, 16 kg, com 12,1; 16457, 10 kg, com 6,01). **98 dos 107**
  cabiam no limite pelo peso do anúncio; 5 somavam 10,02 kg na Entrega Rápida (16330 ×2); 2 são da variação 16697, que não existe mais; **2 sem
  explicação** (item 49265190330: declara 12 kg hoje; pode ter mudado depois da venda). **Erro corrigido no mesmo dia:** o 1º teste (50 pedidos)
  contava 7 do 16745 como 12 kg declarados 9; ele é 3 × 16723 de 3 kg = **9 kg, e os dois anúncios (40086485946 e 50371018942) estão CERTOS**
  (3/6/9 kg). O dono autorizou a correção com base nesse erro; **nada foi alterado**. `item_list[].weight` do pedido é o peso do ANÚNCIO, não o da variação.
- **Custo (Shopee sem Full, 60 dias até 30/11, com os pesos errados ou zerados acertados na conta — também 16452, 16454, 16453 e 15822, que
  estão com peso 0):** 127 pedidos acima do limite (84 em 30 dias), 30 cancelados; dos 97 restantes, **36 (37%) têm devolução ITEM_MISSING**
  (0,47% nos demais), R$ 4.207,86 pedidos nelas. Os que mais passam: kits de 20 kg comprados ×2 no Xpress (15825, 16305, 16716, 15191, 15996,
  16027). ML sem Full: 1 pedido acima de 30 kg (cancelado). 137 pedidos da Shopee ficaram fora por falta de peso. A bancada mandava a quantidade que cabia ("Pesado. Enviando 6" em `separacao_obs`).
- **Edge fn `separacao-excesso-peso`** (fonte no repositório; sessão de usuário): `previa`, `reportar`, `lista`, `anuncio` = módulo galpao ou ia;
  `corrigir` e `resolver` = módulo **ia**. O servidor decide o valor: peso real do cadastro (kit = composição), **só aumenta**, uma chamada sem
  repetir (Shopee `update_model` / `update_item`; ML `SELLER_PACKAGE_WEIGHT`), relê e só marca resolvido se conferir; registro em
  `debug_fulfillment` (`modulo 'excesso-peso'`). ML: a API não dá o limite do envio; anúncio com peso MEDIDO pelo ML, no Full ou com variações
  antigas fica bloqueado (limitar a quantidade no painel — pela API não dá, §5.11.5). Ensaio só de leitura por chave (hash no código) até
  01/12 03:00 UTC.
- **Sem tabela nova (DDL é fora do horário comercial):** eventos `excesso_peso` (1 por pedido, com os anúncios) e `excesso_peso_resolvido` em
  `separacao_log`. Pedido feito depois da correção reabre o anúncio.
- **Trava do cadastro:** areia/granulado cujo peso difere do nome em mais de 15% (e 0,5 kg) fica sem peso real e não é corrigida. Em 30/11:
  **15679** (o mais vendido) está com 2 kg no espelho e **4 kg no Tiny** — o `produtos-peso` lê cada SKU uma vez só e nunca relê. No próprio Tiny
  estão errados 14760 (1,25 × 4,25), 16723 (4,01 × 3), 15625/15626 (4 × 10), 15110 (2 × 4) e 14756 (4 × 5). O botão "Reler o peso do Tiny" grava
  `produtos.peso_bruto` e muda também a divisão leves/pesados da fila e o prazo do Full. **Nenhum peso foi relido nem corrigido ainda.**
- **Tela (só o visual novo):** "Reportar excesso de peso…" no menu ⋯ do pedido, da linha, do lote e do Multi SKU; aba "Excesso de peso" e cartão em
  "Pede ação" (`src/components/separacao/ExcessoPeso.tsx`). Reportar avisa no Discord (canal pedidos) e não muda pedido nem anúncio.
  Conferido no site com login: menu da linha, conferência (16581 ×10: 40,1 kg × 24,02 no anúncio) e a aba vazia; não conferidos: reportar de
  verdade, os menus do pedido/lote/Multi SKU, a tela de pesos e o celular. **Nenhuma correção real feita:** o 1º uso confirma se a Shopee e o ML aceitam o peso novo (podem recusar com um envio ligado acima do limite).

### 5.5.1.1.1 Acima do peso: quanto enviar e motivo (29/dez/2026, pedido do dono)

Regra do dono: manda a quantidade INTEIRA de kits que cabe no limite (2 kits de 20 kg = vai 1), nunca abre kit. `pedido_acima_peso(pedido)` (jsonb: peso, limite, enviar, fora, instrucao, motivo; peso por `sku_peso_real`, a mesma regra do aviso por e-mail) e `separacao_acima_peso()` (fila, módulo galpao) em `docs/pedido-acima-do-peso.sql`, aplicadas pelo cron 273 (29/dez 22h52 BRT, resultado em `debug_fulfillment` modulo `pedido-acima-peso-ddl`). Tela: faixa vermelha na linha da Fila e no Multi SKU (`FaixaAcimaPeso`, `acimaPeso.ts`; sem a função não aparece nada). A tarefa local `monitor-excesso-peso-email` leva o motivo e o que enviar. 82 pedidos desde 30/11: 43 levaram mais de um no preço PROMOCIONAL (limite da promoção alto), 15 uma unidade só já passa, 12 misturaram anúncios, 11 no preço cheio (acima do limite a Shopee vende tudo sem desconto). Nota de devolução: já sai sozinha quando a Shopee reembolsa (30 de 32); emitir no envio, sem reembolso, estornaria venda paga (37 enviados sem reclamação).

## 5.5.2 Produção — envase da areia Bumi a partir do big bag (28/out/2026)

A ACZ passou a FABRICAR: farinha de mandioca em big bag de 1.000 kg (Lotus, NF 19532, 4 bags, R$ 2,548/kg) envasada em
sacos de 4 kg. SKUs fabricados: **16581** (grãos médios, lote `BUMIM4-AAAAMMDD-NN`) e **16678** (grossa, `BUMIG4-…`), cada
um com a sua farinha. Decisões do dono: **1 lote = 1 big bag**; etapas com quem fez cada uma (etiquetagem — só se a
embalagem precisa —, envase e pesagem, selagem, fechamento de fardos de 2/3/5 sacos); pessoas = Vinicius, Nikolas, Tânia,
Kevin; saco transparente R$ 0,70 + etiqueta R$ 0,40 (o Gesoplast impresso, R$ 1,12, não usa etiqueta); entrada de
matéria-prima (farinha, sacos, etiquetas) na própria Produção.
- **Banco** (migração `producao_mvp`; SQL comentado + rollback em `docs/producao-mvp.sql`): `producao_config` (MOD R$ 5.500 +
  CIF R$ 3.436 ÷ capacidade normal 10.000 un = R$ 0,89/un, CPC 16 — da PLANTA, não por SKU), `producao_insumo` (tipo
  farinha/embalagem/etiqueta, `precisa_etiqueta`, `etiqueta_id`), `producao_parametros` (ficha por SKU: farinha, embalagem
  padrão, prefixo, consumo padrão gerado = nominal × 1,005 ÷ 0,98 = 4,102 kg, T Inmetro 60 g, `pesar_cada`/`pesar_primeiros`,
  `meta_estoque_un`, NCM do acabado a definir), `producao_entrada` (farinha = 1 linha por big bag; NF/CFOP/CST guardados, sem
  assumir crédito; `insumo_id` nulo = farinha a classificar — a NF trouxe as duas com o mesmo código 02557), `producao_ordem`,
  `producao_etapa`, `producao_contagem` (+1/+10/−1), `producao_pesagem` (g), `producao_refugo`, `producao_parada`,
  `producao_fardo`, `producao_consumo` (gravado no encerramento). Views `view_producao_big_bag` (saldo = entrada − consumo),
  `view_producao_estoque` (saldo e custo médio por matéria-prima), `view_producao_lote` (ao vivo e fechamento: boas, fardos,
  peso média/desvio/mín/máx/abaixo de T e `alerta_peso`, un/h, minutos parados, consumo real × padrão, custo real × padrão).
  RPCs `producao_abrir_lote` (código do dia com advisory lock; recusa big bag a classificar, de outra farinha ou já em lote) e
  `producao_encerrar_lote` (farinha = saldo do bag − sobra; saco/etiqueta ao custo médio). RLS: ler/operar = `tem_modulo
  ('galpao')`; config, insumos, ficha e equipe = só `todos`. Custo padrão do 16581 com saco transparente: **R$ 12,45**.
  Testado (transação desfeita): abrir → contar → pesar → refugo → fardo → encerrar.
- **Tela `/producao`** (menu Pedidos & Operação, módulo galpao): Painel do dia (lotes abertos, o que produzir — estoque/venda
  30 d pela `view_cobertura_fornecedor` + meta —, lotes encerrados), Entradas de matéria-prima (registrar, classificar o big
  bag, densidade aparente, saldos) e, com `?lote=<id>`, o **chão de fábrica** para o celular (+1 / +10 / desfazer, peso em
  gramas com "pese agora", fardo de 2/3/5, refugo e parada por motivo em botões, troca de pessoa por etapa, encerrar). Busca
  por código do lote = rastreabilidade (big bag, NF). `src/lib/producao.ts`, `src/components/producao/*`. **Não conferida na
  tela** (pede login).
- **Tiny (28/out, dono): matéria-prima fica SÓ no app.** Farinha, saco e etiqueta (entradas, saldo, consumo) não vão ao
  Tiny. Ao Tiny vai só a **entrada do produto acabado** no depósito **Geral 604130012** quando o lote é encerrado: edge fn
  **`producao-tiny`** v2 (fonte em `supabase/functions/producao-tiny/`; JWT de usuário + `galpao`) `lote {ordem_id, confirmar}` =
  E do 16581/16678 (sacos bons × custo real do lote). Sem `confirmar` = prévia com o saldo ao vivo (hoje → depois); lança uma
  vez (**`producao_tiny_lanc`**, unique origem+ref+papel onde ok; resposta crua guardada); completo grava `tiny_lancado_em/_por`
  no lote. Botão "Lançar no Tiny" no fechamento do lote. O `precoCusto` do Tiny NÃO é mexido (custo médio em aberto). A v1 (mesmo
  dia) também criava/ligava matéria-prima no Tiny e lançava as entradas e a baixa do consumo — retirado a pedido do dono; as
  colunas `producao_insumo.tiny_*` e `producao_entrada.tiny_*` ficaram sem uso. **Nenhum lançamento real feito ainda.**
- **Etiqueta do big bag (28/out, pedido do dono):** Zebra 10×15 de controle interno — código grande + Code128, tipo
  da farinha (em branco para escrever à mão se o bag não foi classificado), SKU que ela vira, peso, NF, fornecedor,
  recebido em e campos à mão (aberto em / finalizado em / lote). `src/components/producao/EtiquetaBigBag.tsx`
  (`gerarZplBigBag`), pelo mesmo caminho da identificadora (`fulfillment-inbound?modulo=imprimir`, impressora de
  `separacao.printerId`, 1 ou 2 cópias por bag). Botão "Etiqueta" por linha e "Etiquetas dos N com saldo" em Entradas ›
  Big bags. **Não impressa na Zebra ainda** — calibrar o layout na 1ª impressão. O botão "Abrir lote" virou "Iniciar produção".
- **Fardos no encerramento (28/out, pedido do dono):** o diálogo "Encerrar" tem "Fardos prontos" (de 2, 3, 5 e qualquer
  outro tamanho já marcado), aberto com o que o chão de fábrica marcou; mostra fardos, sacos em fardo e soltos, e recusa
  fardos que somem mais sacos que os bons. Ao encerrar grava em `producao_fardo` só a DIFERENÇA por tamanho (negativo =
  desfazer, pessoa = a da etapa fardos) e depois chama `producao_encerrar_lote`.
- **Farinha pelo produzido (28/out, dono: "não tem como pesar um big bag de 1.000 kg"):** migração
  `producao_consumo_pelo_produzido` — `producao_encerrar_lote` ganhou `p_bag_acabou` (8º parâmetro; a de 7 foi removida).
  Farinha do lote = (bons + refugo) × `producao_parametros.consumo_padrao_kg`, limitada ao saldo do bag; com "o big bag
  acabou" (caixa no encerramento) entra o saldo inteiro — é no último lote do bag que aparece o rendimento real.
  `p_sobra_kg > 0` ainda vale (sobra pesada). `producao_ordem.sobra_kg` = o que ficou no bag. Testado (desfeito): 107 +
  3 refugo → 451,22 kg, bag com 548,78. O lote de teste BUMIM4-20261028-01 (id 2) foi CANCELADO e o consumo apagado
  (o 1º encerramento lançou os 1.000 kg porque a sobra veio 0).
- **Ficha com MISTURA — 16640 "Tofu e Mandioca 4 kg" (28/out, decisões do dono):** receita = 4 kg de farinha média do big
  bag + 1 pacote de 2,5 kg da areia de tofu Elo Lavanda **16080** (produto comprado, estoque no Tiny), misturados e
  envasados em sacos de **4 kg** (saco R$ 0,90 + etiqueta adesiva R$ 0,40; prefixo `BUMITM4`). Por saco (consumo 4,102 kg):
  2,524 kg de farinha + 0,631 pacote. Migração `producao_mistura_tofu` (SQL + rollback em `docs/producao-mistura.sql`):
  `producao_insumo.tipo` ganhou **`produto`** (o 16080, `tiny_sku`/`tiny_produto_id`; fica FORA da
  `view_producao_estoque` — o estoque dele é o do Tiny); `producao_parametros.mistura_insumo_id/_un_kg/_farinha_kg`;
  `producao_ordem.mistura_un`; `producao_encerrar_lote` ganhou **`p_mistura_un`** (9º parâmetro; a de 8 foi removida) =
  pacotes abertos (padrão = sacos × 0,631) e, com mistura, **farinha = pacotes × 4 kg**; custo do pacote = `produtos.custo`
  do 16080 na hora. `view_producao_lote`: `consumo_padrao_total_kg`/`variacao_kg` passaram a comparar só a farinha
  (`farinha_padrao_kg` por saco; sem mistura = igual ao de antes) e o custo padrão inclui o pacote (16640 = R$ 19,28);
  colunas novas no fim `farinha_padrao_kg`, `mistura_*`. `producao_abrir_lote` mede o bag pela farinha por saco.
  **`producao-tiny` v3:** além da entrada do 16640, **saída dos pacotes de 16080** no Geral (papel `mistura`). Tela:
  aviso da receita no "Iniciar produção", campo "Pacotes … abertos" no encerramento, "Farinha por saco" e "Pacotes 16080"
  no fechamento. Testado (desfeito): 100 sacos → 63 pacotes + 252 kg, R$ 19,26/saco. Não conferido na tela.
- **Foto e horário (30/out, pedido do dono):** /producao mostra a foto do produto (`view_foto_produto`, só dos SKUs da tela, `useFotos`) em O que produzir, nos lotes rodando, nos encerrados e no chão de fábrica, e o início → fim de cada lote (`producao_ordem.inicio_em`/`fim_em`, já gravados; coluna nova nos encerrados com duração e tempo parado; "Começou"/"Terminou" no fechamento).
- **Fichas 16723 e 15933 + ficha na tela (30/out, dono):** os big bags da NF 19532 são 2 FINOS (01, 02 — farinha 1 renomeada "fina") e 2 GROSSOS. **16723** = Areia Bumi 3 kg grãos médios (farinha fina, 3,0765 kg/saco, tolerância 45 g, "Saco 3 kg" com etiqueta — preço R$ 0,70 PROVISÓRIO, prefixo BUMIM3). **15933** = Mandioca com Carvão Grãos Finos 4 kg = 50% farinha fina + 50% **15679** (esmectita com carvão 4 kg, insumo tipo produto — sai do Tiny como o 16080 do 16640; 0,513 pacote/saco), saco transparente 4 kg, prefixo BUMIC4. O lote **BUMIM4-20261029-01** (id 7, ainda não lançado no Tiny) era 16723: SKU, saco e farinha refeitos pelo padrão (332,262 kg; big bag 01 ficou com 83,8 kg); o código impresso ficou. **`view_producao_ficha`** (mesma conta do custo padrão da view_producao_lote; SQL + rollback em `docs/producao-ficha.sql`): clicar no produto em "O que produzir" abre a ficha (`FichaProducao.tsx`). Fechamento do lote mostra "Materiais usados" (`producao_consumo`). Atenção: o 16723 está com peso 4,01 e custo 0 no Tiny.
- **Ficha editável + processo (30/out, pedido do dono):** botão "Editar ficha" na ficha de produção (só módulo `todos`, `EditarFicha.tsx`): peso, tolerância, sobrepeso/perda, pesagem, prefixo, meta, farinha e custo/kg padrão, mistura (produto, pacote, farinha por pacote — o preço do pacote segue o custo do Tiny), **embalagem usada** (ou nova) com preço e etiqueta, mão de obra/fábrica/capacidade (`producao_config`, vale para todos) e **processo**: `producao_parametros.seladora_temp_c`, `processo` jsonb `[{nome, valor}]` e `instrucoes` (migração `producao_ficha_processo`, em `docs/producao-ficha.sql`). Preço do saco/etiqueta é do insumo — a tela avisa quais outros SKUs usam o mesmo. O chão de fábrica mostra seladora/parâmetros/instruções no topo do lote aberto. Lotes já abertos não mudam.
- **15984 entrou na Produção (05/nov, pedido do dono):** ficha em `producao_parametros` = farinha **BRANCA média da JAJU** (insumo 16, NF 3310, 8 big bags; R$ 3,4107/kg com frete), saco transparente 4 kg + etiqueta, prefixo **`BUMIN4`**, 4 kg, tolerância 60 g. Custo padrão R$ 15,09/saco (o custo de compra no Tiny é R$ 16,90). É o mais vendido: 3.770 un em 30 dias (448 pelo Full). A farinha média × fina e a embalagem foram escolha minha — o dono corrige em "Editar ficha". Estoque do galpão aparece só depois da 1ª contagem. Feito também hoje (outra sessão): **16746** Mandioca Fina Patas Sensíveis (`BUMIF4`, farinha marrom fina da Lotus).
- **Mais de uma embalagem por produto (06/nov, pedido do dono: "15984 — em alguns marketplaces vamos continuar enviando na embalagem transparente"):** a ficha do 15984 já estava no saco impresso Gesoplast (insumo 4, padrão = custo padrão). Migração `producao_embalagens_alternativas` (SQL + rollback em `docs/producao-embalagens-alternativas.sql`): `producao_parametros.embalagens_alternativas bigint[]` (15984 = `{5}`, saco transparente 4 kg + etiqueta) e `producao_op.embalagem_id` (null = a padrão; `view_producao_op` ganhou `embalagem_id`, `embalagem` no fim). Tela: "Editar ficha" › "Outras embalagens que este produto também usa"; "Iniciar produção" mostra as da ficha como botões (padrão / alternativa, com etiqueta → a etapa de etiquetagem entra) + "outra…"; "Nova ordem" escolhe a embalagem e o card/Discord mostram. O lote já gravava a embalagem usada (`producao_ordem.embalagem_id`) e o custo real segue ela; o estoque do acabado NÃO separa por embalagem (mesmo SKU). Helper `embalagensDaFicha` em `src/lib/producao.ts`. Não conferido com login.
- **15984T = a areia Bumi 4 kg no saco TRANSPARENTE, SKU próprio (06/nov, pedido do dono):** criado no Tiny (id **820959904**) copiando o cadastro do 15984 (mesmo EAN 7898774450199 — é o impresso na etiqueta —, NCM 1106.20.00, marca, categoria, preço R$ 50,76, custo R$ 18,13, peso/medidas) com a foto antiga do saco transparente (a do anúncio do ML, `D_947654-MLA113697399372`, guardada como cópia no Tiny). Nome "Areia Bumi Pet 4kg Mandioca Natural Alta Absorção Anti Odor Gatos (Embalagem Transparente)". Função de uso único `supabase/functions/produto-copia-tiny/` publicada no slot **`tiny-scope-probe`** (v8; chave + prazo 07/nov 03:00 UTC; registro em `debug_fulfillment` modulo `produto-copia-tiny`). Ficha de produção do 15984T = a do 15984 com o saco transparente + etiqueta (prefixo `BUMIN4T`, custo padrão R$ 14,79); o 15984 ficou só com o saco impresso (alternativas vazias). **Falta:** ligar no Tiny os anúncios que seguem no saco transparente ao 15984T (o estoque deles passa a sair do 15984T).
- **Adicionar produto pela tela (05/nov, pedido do dono):** botão "+ Adicionar produto" no cartão "O que produzir" (só módulo `todos`, `AdicionarProduto.tsx`): busca no catálogo (ativos; kit e pai de variações fora), cria a linha em `producao_parametros` COPIANDO a ficha de um produto escolhido (farinha, mistura, embalagem, peso, tolerância, sobrepeso/perda, pesagem, seladora; prefixo do lote sugerido = SKU, único) e abre direto o "Editar ficha". Produto com ficha desligada = "Religar a ficha". Sem DDL (RLS `alterar` = `tem_modulo('todos')`, testado como usuário).
- **Estoque do acabado pelo NOSSO sistema (04/nov, decisão do dono — não pelo Tiny):** "O que produzir" lia venda/estoque do retrato do agente de compras, que só cobre produto com fornecedor no Tiny — 15933 e 16640 (fabricados, sem fornecedor) saíam "—" sendo os que mais vendem. Agora RPC **`producao_estoque_acabado()`** (`docs/producao-estoque-acabado.sql`, migrações `producao_estoque_acabado*`): no galpão = última contagem em **`producao_estoque_contagem`** (botão "Contar" na linha, `ContagemAcabado.tsx`) + sacos bons dos lotes encerrados depois − vendas que saíram do galpão (pedidos válidos Shopee/ML + TikTok; Full/FBA e Shopee Full fora; kits abertos) − envios ao Full "enviado" (hora = dia agendado ao meio-dia ou o lançamento, o que vier antes). Venda 30 dias = todos os canais (com "N pelo Full"); No Full = `estoque_fulfillment`; cobertura = (galpão + Full) ÷ venda/dia. Sem contagem a linha mostra "sem contagem · Tiny diz N". Índice novo `idx_itens_sku_pai` (a função busca só os itens desses SKUs; 3 s → 0,6 s). Pegadinha: pedido feito antes da contagem e ainda na prateleira seria descontado de novo — contar com a fila embalada.
- **Ordem de produção (04/nov, pedido do dono):** tabela **`producao_op`** (sku, qtd, prazo, prioridade normal|urgente, obs, status aberta|concluida|cancelada, quem/quando; RLS `galpao`) — NÃO confundir com `producao_ordem`, que é o LOTE. `producao_ordem.op_id` liga o lote à ordem; **`view_producao_op`** soma produzido (boas dos lotes encerrados), falta, envasando (lote aberto) e `situacao` (aberta · em_producao · atingida · concluida · cancelada) + `atrasada`. SQL + rollback em `docs/producao-ordem-producao.sql`. Tela: cartão "Ordens de produção" no Painel (`OrdensProducao.tsx`: nova ordem, Produzir → Iniciar produção já com produto e ordem, Ver lote, Concluir, Cancelar com motivo) e botão "Ordem" na linha do "O que produzir"; o Iniciar produção oferece as ordens abertas do produto e sugere sacos = min(rende o bag, falta); o chão de fábrica mostra a ordem e as observações. **Discord:** criar/concluir/cancelar avisam pela `discord-notify` (canal `producao` → secret `DISCORD_WEBHOOK_PRODUCAO`; sem ele cai no GERAL), marcando quem tem `equipe_membros.discord_user_id` (só Nikolas e Vinicius em 04/nov).
  **Fila de prioridade por arrastar (14/nov, pedido do dono):** `producao_op.posicao` (1 = produzir primeiro; backfill = ordem antiga da tela, mais nova primeiro; ordem nova entra no FIM pelo gatilho `trg_producao_op_posicao`); `view_producao_op` ganhou `posicao` no fim e `useOrdensProducao` ordena por ela. Em Ordens de produção a coluna "Fila" mostra 1º, 2º… e o administrador arrasta a linha (ou usa ▲▼) → RPC `producao_op_reordenar(ids[])` grava a fila inteira (só `todos`; o gatilho de guarda também recusa `posicao` de quem não é admin — testado com Nikolas). SQL + rollback em `docs/producao-op-prioridade.sql`. Não conferido com login.
  **Bônus por saco e edição (11/nov, pedido do dono):** `producao_op.bonus_saco` (R$ pagos por saco produzido na ordem) + `editado_em/_por`; `view_producao_op` ganhou no fim `bonus_saco`, `bonus_total` (= bônus × produzido), `editado_em`, `editado_por`. Gatilho `trg_producao_op_guarda`: só o módulo `todos` grava o bônus e edita a ordem (produto, qtd, prazo, prioridade, obs, embalagem); `galpao` segue criando (sem bônus) e concluindo/cancelando — testado com Nikolas × Renan. Tela: campo no "Nova ordem" e botão "Editar" (abertas e fechadas) só para o administrador; bônus e total aparecem na coluna Pedido para todos; edição não avisa no Discord. SQL + rollback em `docs/producao-op-bonus.sql`. Não ligado ainda ao custo de mão de obra de Custos e Preços.
- **Entrada de matéria-prima pela NF (05/nov, pedido do dono):** botão "Entrada pela NF (XML ou Tiny)" em Entradas (`EntradaPorNf.tsx`, sem DDL): sobe o XML da NF-e (`parseNfe`, que passou a ler NCM e CFOP da linha) ou escolhe uma NF de entrada já espelhada do Tiny (`compras_nf_entrada` + `compras_nf_itens`, só com busca — há milhares de notas). Cada linha vira matéria-prima (ou "não registrar"): farinha = N big bags de `qtd ÷ N` kg com código `PREFIXO-NF-NN`; saco/etiqueta = 1 registro. Quantidade sugerida na unidade da matéria-prima (TON → kg, milheiro → un; a NF do Tiny não traz unidade — conferir), custo = valor líquido da linha (+ frete/IPI/ST/outros rateados por valor, opcional) ÷ quantidade. Grava fornecedor, CNPJ, NF nº/série/chave/emissão, código do item, NCM e CFOP em `producao_entrada`; avisa se a NF já tem entradas (chave, ou nº + CNPJ). O de-para "linha da nota → matéria-prima" e o fator ficam no `localStorage` (`producao.nf.depara`, por CNPJ + descrição). Palpite: a matéria-prima mais parecida pelo nome; empate (farinha fina × grossa) = "classificar depois".
- **16746 na produção (05/nov, pedido do dono):** Areia Bumi Pet 4 kg Mandioca Fina = ficha copiada do 16581 (farinha fina, saco transparente 4 kg + etiqueta, prefixo `BUMIF4`, custo padrão R$ 11,55). Ajustar pela tela "Editar ficha" se a embalagem for outra. Tem o MESMO EAN de 16581/16678.
- **Farinha branca × marrom (05/nov, decisão do dono):** LOTUS = farinha MARROM, JAJU = farinha BRANCA. Insumos renomeados: 1 "MARROM (Lotus) — fina", 2 "MARROM (Lotus) — grossa"; novos 16 "BRANCA (JAJU) — média" e 17 "BRANCA (JAJU) — fina" (custo ref. R$ 3,4107/kg com frete). Os 14 big bags da NF 3310 (JAJU-3310-01..08 média, 09..14 fina) passaram para os da branca. **Nenhuma ficha usa a branca ainda** (opção do dono: troca pela tela Editar ficha) — até lá nenhum produto inicia lote com bag JAJU. O de-para lembrado no navegador (`producao.nf.depara`) ainda aponta a JAJU para a Lotus: conferir na próxima NF. Em Entradas, a seção Big bags abre recolhida (resumo no título).
- **Matéria-prima à vista (08/nov, pedido do dono):** o código do big bag (`JAJU-3310-02`) não diz a farinha. Os códigos NÃO foram renomeados (estão nas etiquetas e na rastreabilidade dos lotes); em vez disso o "Iniciar produção" mostra no produto `SKU · nome · BRANCA (JAJU) — média` (+ componente da mistura), a dica "Matéria-prima: …", e cada big bag `código · farinha · saldo · rende`; "O que produzir" mostra embaixo do produto a matéria-prima e quantos kg dela há nos big bags (vermelho sem saldo). `farinhaCurta()` em `src/lib/producao.ts`.
- **Etiqueta do PRODUTO (09/nov, pedido do dono):** botão "Etiqueta" na linha do "O que produzir" para quem tem arte cadastrada
  — a arte é um ZPL pronto por SKU em `src/components/producao/etiquetas/<sku>.zpl` (produto novo = arquivo novo na pasta,
  `import.meta.glob` acha sozinho). Diálogo `EtiquetaProduto.tsx`: prévia da imagem (^GFA desenhado num canvas), código de
  barras da arte × EAN do produto no Tiny (avisa se não batem), impressora (a da Separação) e quantidade por `^PQ` (até 500;
  repetir o ZPL mandaria a imagem de 75 kB N vezes) → `fulfillment-inbound?modulo=imprimir`. 1ª arte: **15933** (Mandioca com
  Carvão Ativado) — o código de barras dela é **7898774450199** (o do 15984/16581…), e o Tiny tem 7898774450205 para o 15933.
  **10/nov:** arte "Orgânico 4 kg" em **16581** e **16678** (a arte não diz o grão; mesmo arquivo nos dois) e "Orgânico 3 kg" em
  **16723**. As duas têm o código de barras **7898774450267**, que nenhum produto tem no Tiny (16581/16678 = …0199, 16723 sem EAN): o diálogo avisa. **12/nov:** arte "Patas Sensíveis 4 kg" em **16746** — só imagem, SEM código de barras (o diálogo mostra "—").
- **Custos e Preços (09/nov/2026, briefing do dono):** aba **`/producao?aba=custos`**, só para o módulo **`custos`** (ou `todos`; novo em `MODULOS` — quem tem só `custos` também precisa de `galpao` para abrir a Produção). SQL + rollback em **`docs/producao-custos-precos.sql`** (migrações `producao_custos_precos` e `producao_custos_mod_grupo_por_peso`). Tabelas (RLS `tem_modulo('custos')`, nunca anon): `custo_cenario` (um padrão por vez; encargos 1,35, 220 h/mês, 8 h/dia, imposto 11,5%, volume 3.800/mês), `custo_cenario_sku` (fontes padrão/medido/manual por SKU), `preco_canal` (Shopee = **`shopee_tarifa` vigente**, não a `ia_canal_faixa`, que ficou em R$ 4,00 — decisão do dono; ML 17% e Amazon 15% "confirmar"; TikTok desligado; atacado Loja 3,87% / 7 t e 14 t 2,05% de custo financeiro e MC de publicação 28,3/25,7/22,8%), `preco_margem_alvo` (20/25/28,3/30/35%), `preco_praticado` (Shopee sem manual = menor preço ativo dos anúncios), `preco_tabela_publicada` (snapshot imutável — gatilho recusa UPDATE; cenário com tabela não é excluído). Medições (views `security_invoker` + filtro `tem_modulo`): `view_custo_materia_bags`/`_medida` (consumo pelo FECHAMENTO do big bag; bag com mistura, pesos diferentes ou lote aberto fica fora; vale com 2+ bags: Lotus grossa 4,587 e JAJU média 4,184 kg/saco), `view_custo_preco_kg` (referência, última entrada, média 90 d), `custo_mod_lotes(fator, h_mes, h_dia)` → `view_custo_mod_lote`/`_medida`/`_dotacao` (MOD = **custo real das pessoas do lote**, decisão do dono: diária ÷ 8 h, mensal × 1,35 ÷ 220 h; homem-hora por pessoa = 1º início → último fim das etapas dela; limpo = 10 min–4 h e 40–150 un/h na mandioca pura, misturas até 12 h; produto com < 2 lotes / 200 sacos limpos usa o grupo — mandioca pura do MESMO peso, ou misturas: 4 kg = R$ 0,69/saco, misturas R$ 1,99) e `view_producao_apontamento_suspeito` (7 de 16 lotes inúteis em 09/nov). Conta: **`custo_cenario_calcular(cenario)`** (security definer + `tem_modulo`; matéria com mistura pela fração farinha ÷ (farinha + pacote), componente pelo `produtos.custo` do Tiny; prêmio R$ 50 ÷ sacos do big bag; devolve cv, cv_padrão, cv_medido, desperdício/saco e /mês, avisos), `preco_para_mc` / `preco_mc_reversa` / `preco_cenario_matriz` / `preco_tabela_atacado` / `preco_publicar_tabela` / `custo_cenario_duplicar`. Seed conferido: 16678 = R$ 13,07 (Loja 28,3% R$ 23,21; MC de R$ 20,90 = 22,1%); 15984T = R$ 15,63 (o briefing dizia 15,65 por somar parcelas arredondadas); farinha marrom a R$ 2,30 → 16678 R$ 11,93 e Loja R$ 21,19; Vinicius = 0 linhas e função recusada. Correções de base junto: saco transparente 0,40 → 0,4377, etiqueta 0,40 → 0,02, `custo_insumo_kg` = referência da farinha (15933, 16054, 16746). **`producao_config` NÃO foi alterado** (decisão do dono: o real fica registrado, o cenário escolhe o que usar; mexer ali muda o custo que vai ao Tiny). Tela: `src/components/producao/custos/*` + `src/lib/custos.ts` (Custo por produto com editor que grava ao digitar, ações em massa, mão de obra e big bags; Precificação com praticado editável e Publicar; Comparar; Tabelas publicadas com HTML para o representante e diferença entre versões). **Pendente:** etapa com início/fim próprios e validação da pesagem no chão de fábrica (item 9 do briefing); preços de ML/Amazon/TikTok a confirmar; `rh_colaboradores` (salários) é legível por qualquer usuário logado. Não conferida com login.
- **Coluna Envase e matéria-prima sem perdas (16/nov/2026, pedido do dono):** `custo_cenario_calcular` (migração `producao_custo_envase_sem_perdas`, troca de trechos conferida em `docs/producao-custo-envase.sql`): matéria-prima = R$/kg × kg do saco (peso nominal; mistura = parte de farinha × R$/kg + pacotes do componente), SEM a perda da ficha (consumo 4,102 ÷ 4 kg = 2,55%, que entrava escondida no custo variável sem coluna) e sem o consumo medido no big bag; prêmio por bag rateado por 1.000 ÷ kg de farinha do saco. Coluna nova **`envase`** = `producao_parametros.pagamento_saco` (Mix 2,50 / mandioca 1,80), somada no `cv`; `cv_padrao` = a mesma conta (a coluna "vs padrão" e as linhas Padrão/Medido saíram da tela); `perda_*` voltam 0. **Mesmo dia, decisão do dono: a mão de obra do custo é SÓ o bônus de envase cadastrado** (migração `producao_custo_so_envase`): a mão de obra medida/manual (`mod`) saiu do `cv` e da tela; a coluna virou "Mão de obra (envase)"; aviso só quando a ficha não tem valor por saco. Ex.: 15984 = 13,64 + 1,12 + 1,80 = R$ 16,56; 16640 = R$ 22,59. Não conferido com login. **Editar ali mesmo (02/dez, pedido do dono):** clicar na coluna Mão de obra (envase) (visual em linhas) ou em "Ajustar tudo no cenário" do cartão mostra o campo R$ por saco + "Salvar na ficha" (`EditorEnvase`, confirmação antes): grava `producao_parametros.pagamento_saco` (só módulo `todos`; sem permissão = 0 linhas, a tela avisa). Muda também o bônus A PAGAR dos lotes sem bônus próprio na ordem, inclusive encerrados e não pagos (pago fica congelado), e a folha de controle; o custo lançado no sistema só muda no Lançar.
- **Ficha com DUAS farinhas de big bag (07/dez/2026, pedido do dono):** o **16069** "Areia Bumi Pet Milho e Mandioca 4kg" é **50% Milho FECOMIX (Milhão) — média (insumo 19) + 50% mandioca MARROM (Lotus) — fina (insumo 1)**; a ficha só aceitava uma farinha (a "mistura" é pacote de produto do Tiny, como o tofu do 16640), então custo e consumo saíam 100% milho (R$ 11,60 de matéria-prima). Migração `producao_duas_farinhas` (SQL + rollback em `docs/producao-duas-farinhas.sql`): `producao_parametros.farinha2_id/farinha2_pct` (check: 0 < % < 100, diferente da 1ª e **sem** `mistura_insumo_id`); `producao_ordem.entrada2_id/sobra2_kg`; `producao_abrir_lote(..., p_big_bag2)` (ficha com 2 farinhas EXIGE o 2º bag, da farinha certa e com saldo; planejado padrão = o menor rendimento dos dois) e `producao_encerrar_lote(..., p_sobra2_kg, p_bag2_acabou)` (cada bag dá sacos × consumo × sua fração, ou sobra/acabou); `view_producao_big_bag` (o 2º bag também fica "no lote aberto"), `view_producao_lote` e `view_producao_ficha` (colunas novas no fim: `big_bag2`, `farinha2_nome`/`farinha2`, `farinha2_pct`, `sobra2_kg`), `view_custo_materia_bags` (lote de 2 farinhas = "mistura", fora da medição de kg/saco) e `custo_cenario_calcular` (R$/kg ponderado na mesma fonte de preço; manual do cenário = R$/kg final; nome "Milho … (50%) + … Lotus — fina (50%)"). 16069 agora: matéria R$ 10,90 (R$ 2,724/kg), cv R$ 13,35. Testado num bloco desfeito: sem 2º bag / bag errado = recusado; 100 sacos baixaram 205,1 kg de cada bag. Telas: `EditarFicha` (Segunda farinha + %), `AbrirLote` (2º big bag, rendimento dos dois), `ChaoFabrica` (encerrar com "o 2º big bag acabou", consumo mostra cada bag), folha de controle (uma linha por bag). `farinhaPorSaco` agora devolve só a parte do 1º bag; `farinha2PorSaco` a do 2º. Não conferido com login.
- **Produtividade e relatório da equipe (09/nov, pedido do dono):** faixa "Produtividade da produção" no topo de Custos e Preços (`Produtividade.tsx`; período Desde o início / Este mês / 30 / 7 dias): sacos por hora da linha e por pessoa/hora (só lotes com apontamento bom), equipe de 2 × 4, e por pessoa os sacos (parte dela) e sacos/hora; cada cartão de produto mostra a produtividade dele (ou a do grupo). Botão **"Relatório da equipe (PDF)"** = `relatorioEquipeHtml` (`relatorioEquipe.ts`, sem imports — o mesmo arquivo gera o PDF fora do app com `node --experimental-strip-types` + Chrome headless `--print-to-pdf`). Dados de **`producao_relatorio_equipe(p_de, p_ate)`** (`docs/producao-relatorio-equipe.sql`): parte da pessoa = sacos × horas dela ÷ horas de todos no lote; horas e sacos/hora só dos lotes bons. 28/10–08/11: 1.692 sacos em 16 lotes (9 bons); Kevin 885, Nikolas 521, Vinicius 150, Tânia 138; 51,4 sacos/h de linha e 21,6 por pessoa/hora; equipe de 2 = 41,5 por pessoa/hora × 4 pessoas = 22,6.
- **"Lançar custos no sistema" (10/nov, pedido do dono):** em Custos e Preços, coluna/linha **"No sistema"** (o CMV que os Pedidos Integrados, o DRE e as Promoções usam hoje: `producao_cmv_sistema(skus)` = `cmv_na_data` de hoje + origem manual/kit/Tiny) e botão "Lançar" por produto + "Lançar custos no sistema (N diferentes)" (`custos/LancarCusto.tsx`). Grava o custo variável do cenário (editável) como **custo manual vigente** desde a data escolhida (padrão hoje) por **`producao_lancar_custo(sku, custo, desde, obs)`** (`tem_modulo('custos')`) → `reprocessar_cmv_periodo` (grava `cmv_manual` e recongela os pedidos Shopee/ML do período, kits que levam o produto inclusive). **`promo_mc_base` e `flashsale_mc_base` passaram a usar `cmv_na_data` de hoje** (manual vigente > cadastro; antes liam `produtos.custo`, regravado do Tiny todo dia) — vale para TODO custo manual, não só os da produção. O custo do Tiny NÃO muda. Ficam de fora: preço sugerido da IA (`ia_calcular_preco` → `view_cmv_efetivo`, só cadastro) e pedidos Amazon/TikTok (o reprocesso cobre Shopee/ML). SQL + rollback em `docs/producao-lancar-custo.sql`. Não conferido com login.
- **Folha de controle da produção + manual de processos (11/nov/2026, pedido do dono):** ao "Iniciar produção" (caixa ligada por padrão, `localStorage producao.folha`) abre numa aba a folha para imprimir/salvar em PDF — a aba nasce no clique (`abrirAbaEspera`; depois do await o navegador bloquearia). Botão "Folha de controle (PDF)" no próprio diálogo tira a folha ANTES de iniciar (`abrirFolhaPrevia`: lote montado com o que foi escolhido na tela, código `PREFIXO-AAAAMMDD-__` — o número sai ao iniciar —, início em branco para anotar). Também pelo botão "Folha de controle" no chão de fábrica (vale para lote encerrado: o encerramento sai com os números do app). Conteúdo (`src/components/producao/folhaControle.ts`, só HTML; leitura em `abrirFolha.ts`): código do lote para a datadora, ficha (peso, mínimo, vai no saco, pesagem, seladora/processo/instruções), planejado (farinha, pacotes da mistura, sacos, etiquetas × sacos planejados), equipe por etapa (de `producao_etapa` — o `pessoas` da view só existe com o lote aberto) com início/fim/rubrica, mão de obra por saco e checklist "antes de começar" — **UMA página** (o dono cortou a pesagem, paradas, refugo, fardos, encerramento e o manual da folha no mesmo dia: "começar com o básico"). **Mão de obra:** `producao_parametros.pagamento_saco` (R$ por saco BOM, dividido igualmente entre quem estava no lote = a regra do bônus de nov: Mix 15933/16640 R$ 2,50, 100% mandioca R$ 1,80; migração `producao_pagamento_saco`, editável em "Editar ficha"); a folha mostra o valor por saco, o total dos sacos planejados (lote encerrado: dos sacos bons) e quanto fica para cada pessoa escalada. O manual com **registro de treinamento** (quem participou assina que recebeu a orientação + quem orientou) sai SÓ pelo botão do Painel. Manual em **`producao_manual`** (seções: título, quando antes|durante|depois|sempre, etapa, sku opcional, passos text[]; RLS ler `galpao`, editar `todos`; SQL + rollback em `docs/producao-folha-controle.sql`) — texto inicial é RASCUNHO (`atualizado_por = 'rascunho'`, selo na tela) para o dono revisar. Tela: botão "Manual de processos" no Painel (`ManualProcessos.tsx`: ler, editar, ordenar, imprimir para treinamento). Não conferida com login.
- **Bônus da equipe (12/nov/2026, pedido do dono):** aba **`/producao?aba=bonus`** (`src/components/producao/BonusEquipe.tsx`), por enquanto SÓ o administrador (módulo `todos`; o banco também recusa os outros em `producao_bonus_acesso()`). Regra = a do PDF da 1ª leva e da folha de controle: lote ENCERRADO paga R$/saco × sacos bons ÷ pessoas distintas em `producao_etapa`; R$/saco = `producao_op.bonus_saco` da ordem, senão `producao_parametros.pagamento_saco`; período pela data de início do lote (BRT); a parte de cada lote fica com 4 casas e só o total da pessoa é arredondado (bate ao centavo com o PDF da 1ª leva, 28/10–08/11: Kevin 1.708,42 · Nikolas 1.046,92 · Vinicius 313,23 · Tânia 268,23). Pagamento: `producao_bonus_pagar(pessoa, ordens[], pago_em, obs, por)` grava `producao_bonus_pagamento` + `producao_bonus_pago_lote` (PK lote+pessoa = nunca paga duas vezes; valor CONGELADO) e `producao_bonus_desfazer(id)`; leitura `producao_bonus(de, ate)` → linhas/pessoas/pagamentos. Tabelas sem acesso direto do app (só pelas funções). SQL + rollback em `docs/producao-bonus.sql`. Para cada pessoa ver a própria tela: ligar `equipe_membros.user_id` ao login e trocar a checagem de `producao_bonus_acesso()`. Nenhum pagamento registrado ainda (a 1ª leva aparece como "a pagar"). Não conferida com login.
- **Cada pessoa vê só o próprio bônus (13/nov/2026, pedido do dono):** a aba Bônus da equipe passou a aparecer para o módulo `galpao`. O administrador segue vendo todos (`BonusEquipe.tsx`, agora com "Zerar senha" no lote da pessoa); os outros caem em **`MeuBonus.tsx`**: escolhem o nome → digitam a senha → veem só o que é deles (a receber, já recebido, os lotes com a parte e os pagamentos). A senha é a **MESMA do Ponto** (`ponto_pessoas`, bcrypt; os ids batem: kevin, niko, tania, vini): quem ainda não tem cria no 1º acesso por `ponto_definir_senha` (em 13/nov só Vinicius e Renan tinham). Fica só na memória da tela: Sair, trocar de aba ou 5 min parado pede de novo. Banco (migração `producao_bonus_pessoal`, SQL + rollback em `docs/producao-bonus-pessoal.sql`): `producao_bonus_linhas_base` (o cálculo, sem grant ao app) · `producao_bonus_linhas` = base + acesso de admin (md5 idêntico ao de antes, 67 linhas) · `producao_bonus_quem()` (nomes + tem_senha, módulo galpao, sem valores) · `producao_bonus_minhas(pessoa, senha, de, ate)` (confere a senha; errada = espera 0,6 s) · `producao_bonus_zerar_senha(pessoa)` (só admin; zera a do Ponto também). Testado como Nikolas: só vê a lista de nomes, admin/base recusados, senha errada recusada, senha certa (temporária, desfeita) = só as linhas do Kevin. **1ª leva paga (13/nov, informado pelo dono):** pagamentos 3–6 = todos os lotes iniciados até 08/11 (Kevin 1.708,43 · Nikolas 1.046,93 · Tânia 268,23 · Vinicius 313,23), data do registro 13/11 (o dia real do pagamento não foi informado). Pegadinha: quem escolher o nome de outro antes do dono do nome cria a senha dele — o administrador zera. Não conferida com login.
- **Farinha AMARELA da Santa Lucia (26/nov/2026, dono):** na NF 017036 (25/11) da Santa Lucia, o item 16765 "FARINHA DE MAND. FINA CRUA 1 KG" (5.080 × R$ 3,40) são BIG BAGS de matéria-prima, não produto de revenda. Insumo **18** "Farinha de mandioca AMARELA (Santa Lucia) — média" (R$ 3,40/kg, nota sem frete) e 5 big bags **SL-17036-01..05** de 1.016 kg (divisão igual, informada pelo dono), ligados à ordem SUG-2 (`compra_ordem_tiny_id`). Vai na fabricação da Bumi e das outras areias médias amarelas: a ficha do **15984** passou a usar a AMARELA (custo padrão R$ 15,07; o 15984T segue na BRANCA da JAJU); as demais o dono aponta depois. Na conferência do SUG-2 o 16765 NÃO deve ir ao estoque do Tiny (matéria-prima fica só no app).
- **Qualquer big bag ao iniciar (10/dez/2026, pedido do dono):** o 15984T (farinha BRANCA JAJU média) não iniciava por falta de bag dessa farinha. `producao_abrir_lote` (migração `producao_abrir_lote_qualquer_big_bag`) não confere mais se o bag é da farinha da ficha (as duas farinhas); segue exigindo farinha classificada, bag fora de lote aberto e saldo para 1 saco. No "Iniciar produção" aparecem todos os bags com saldo, os da farinha da ficha primeiro, os outros marcados "(outra farinha)" com aviso. Custo real e rastreabilidade seguem o bag escolhido; o custo PADRÃO (ficha) não muda.
- **Layout novo da Produção (23/dez/2026, proposta aprovada pelo dono: https://claude.ai/artifact/Uc9PzXGDEjSwFfXS8rufB8).** `/producao` abre em áreas (`?aba=hoje|fila|materia|lotes|fichas|custos|bonus`; os antigos `painel`/`entradas` caem em Hoje/Matéria-prima). Peças em `src/components/producao/novo/` (`comum.tsx`, `Hoje`, `Fila`, `MateriaPrima`, `Lotes`); o visual antigo fica de reserva (`localStorage producao.visual = "antigo"`, link "usar o visual antigo", e a `ProtecaoPacking` se o novo quebrar). **Hoje:** números (hoje/7 dias/fila/farinha/ritmo), "Pede ação" (big bags sem tipo, ordens vencidas, ordens repetidas, lotes sem horário real, produtos sem contagem há 30 dias), rodando agora, próximos da fila com a farinha da ficha, encerrados na semana, farinha disponível e "Chegando" (ordens `SUG-MP-…` aguardando). **Fila:** ordens agrupadas (atrasadas, 7 dias, depois, sem prazo, atingidas), ▲▼ para o administrador, "Juntar" ordens repetidas (soma na 1ª e cancela as outras como "juntada à ordem #id"; só sem produção ligada), e "O Abastecimento pede" (`abast_relatorio_atual().produzir` sem ordem que cubra, com "Criar ordem"). `fecharOrdem` e `NovaOrdem` saíram exportados de `OrdensProducao.tsx`. **Matéria-prima:** big bags desenhados por farinha (clicar = nota, saldo e etiqueta), classificar vários sem tipo de uma vez (update `producao_entrada.insumo_id`), etiquetas por tipo; a sub-aba "Entradas, sacos e etiquetas" é a tela antiga. **Lotes:** histórico com filtro "sem horário real" e busca (a busca do topo também acha big bag e abre os lotes dele). **Produtos e fichas** = o antigo "O que produzir" (`Painel soFichas`). **Iniciar produção** ganhou "Bipar o big bag" (leitor USB ou câmera pelo `BarcodeDetector`; acha o bag e, se só uma ficha usa a farinha, o produto). **Encerrar** ganhou "Horário real da produção" (dia, começou, terminou): grava `producao_ordem.inicio_em/fim_em` e, se o lote foi aberto há menos de 10 min, as etapas também. Achado: desde dez a equipe abre e encerra o lote em segundos, depois de pronto, sem tocar no contador nem pesar (0 contagens e 0 pesagens nos 12 últimos lotes), por isso o `un_hora` da view é 0; a tela calcula o ritmo como bons ÷ horas (`ritmoLote`) só quando o lote durou 10 min ou mais. Não conferido com login.
- **Pendente (decisão do dono):** custo médio do acabado no Tiny, regra de pesagem final; os 4 big bags da NF 19532 estão
  SEM tipo de farinha até alguém classificar em Entradas; 16581 e 16678 têm o MESMO EAN (7898774450199) e Santa Lucia como
  fornecedor no Tiny.

## 5.5.3 Monitor (TV) — `/monitor`: Expedição + Compras e recebimento (10/dez/2026, pedido do dono)

Tela cheia para a TV do galpão, sem menu (o `__root` tira o shell em `/monitor`; igualdade exata, porque `/monitoramento` é outra tela). Item **"Monitor"** no menu Operação (módulo `tv`; quem tem `galpao` também abre). Dois painéis, trocados pelas abas no alto (`?painel=compras`): **Expedição** (proposta https://claude.ai/artifact/Cy1pgzkKjiWMtAw9FSdQTS, relido a cada 15 s) e **Compras e recebimento** (proposta https://claude.ai/artifact/JU5yzFEiWmAWBbvF2TgXwj, lido ao abrir). Moldura em `src/routes/monitor.tsx` (abas, tela cheia, Wake Lock, "Sair do monitor" quando o mouse mexe); painéis em `src/components/monitor/` (`PainelExpedicao.tsx`, `PainelCompras.tsx`, `monitor.css` — classes `tvx-*`, tudo medido em `--u` = 1% da largura, escuro fixo). `/tv-expedicao` só redireciona. As telas só desenham: cada painel lê UMA função do banco.

### Expedição — `expedicao_tv()` (jsonb, security definer, módulo `galpao` ou `tv`; ~0,25 s; SQL + desfazer em `docs/expedicao-tv.sql`)
- **Cortes por envio — `expedicao_corte`** (grupo, nome, sigla, hora de Brasília, ordem, ativo; editar = módulo `todos`): TikTok 12h00 · ML Envios (agência/coleta) 12h00 · ML Flex 12h00 (nomes curtos para caber no cartão; o horário do corte fica embaixo do nome) · Entrega Rápida 12h30 · Shopee Express 16h00. Mudar horário = `update expedicao_corte set hora = …` (vale na leitura seguinte). Grupo do pedido: `opcao_envio` "Entrega Rápida" = ER; outro pedido Shopee = SPX (inclui Retirada pelo Comprador); `forma_envio`/canal com "mercado" = ML, ou ML_FLEX quando `pedidos.logistica_tipo = self_service` (separados em 10/dez, pedido do dono, migração `expedicao_tv_ml_flex_separado`); cada cartão mostra o logo do marketplace (`public/logos`) no lugar da sigla; "tiktok" = TIKTOK; o resto = `outros` (sem cartão).
- **Cartão do corte — número grande = pedidos do DIA (regra do dono):** pedido do dia = **prazo de envio até hoje** (`pedidos.ship_by_date` em data de Brasília; a Shopee dá prazo de hoje a quem pagou de manhã e o ML idem na agência) e ainda não embalado. Antes do corte mostra quantos faltam e o tempo que resta (borda amarela nos últimos 30 min); depois, os mesmos viram "ficaram para trás" (vermelho). Em letra pequena: prazo já vencido, aguardando etiqueta, "+ N com prazo a partir de amanhã" e "+ N sem prazo, a Shopee não liberou" (pedido Shopee com `ship_by_date` nulo = a Shopee segurou o envio e ainda não deu prazo; em 10/dez eram 105, os pagos na noite de 09/12). Sem prazo gravado fora da Shopee (TikTok) vale a hora do pagamento antes do corte. Chaves por corte: `dia`, `dia_separar`, `dia_aguardando`, `dia_travados`, `dia_vencidos`, `depois`, `sem_prazo`. A hora da coleta de cada pedido não é gravada: o horário de corte é o da tabela.
- **Pendente** = fila da Separação (situação 1, mesma regra da `view_separacao_pedidos`) + pago no marketplace e ainda fora do Tiny (Shopee READY_TO_SHIP/PROCESSED sem Full, 6 dias; ML PAID sem Full, 3 dias; TikTok aguardando envio) + no Tiny "aberta" sem separação (fora o Mercado Livre, que ali é etiqueta programada — vem em `atencao.ml_programados`). Estado: `impresso` · `pronto` (tem etiqueta no cache; ML/TikTok sempre; na tela aparece como "a separar", o dono achou "pronto" confuso com "embalado") · `aguardando` (dentro do prazo normal) · `travado`.
- **Prazos normais — `expedicao_tv_config`** (linha única): `importacao_min` 40 (medido: Tiny importa em 5 min na mediana, 21 no p90) e `etiqueta_min` 60 (etiqueta sai em ~30 min, p90 51). Passou disso = **pedido com problema**, com o motivo: `nao_importado` / `tiny_nao_aprovou` · `sem_nota` (READY_TO_SHIP sem NF: Tiny não faturado e sem nota do emissor do app; "tem nota" = Tiny `faturada` ou `pronto_envio` — `preparando_envio` NÃO tem nota: até 11/12/2026 contava como tendo e 26 pedidos da Ottz sem faturar apareciam como "Shopee não liberou", migração `expedicao_tv_preparando_envio_sem_nota`) · `shopee_nao_liberou` (tem NF, envio não confirmado) · `shopee_recusou` (PROCESSED sem etiqueta no cache; na tela "Envio liberado, etiqueta não gerada") · `impressao` (erro/presa hoje, ou enviada há mais de 5 min sem confirmar, sem outra impressão boa).
- **(Desfeito em 14/dez: embalado voltou a ser o registro de embalado, criado na impressão confirmada — §5.5.0.1.)** Embalados = TAG FINALIZADA (13/dez/2026, decisão do dono): o pedido só conta como embalado quando a TAG dele é finalizada no `/monitoramento`; a hora é `tags_lote.finalizada_em` e a pessoa é `finalizada_por` (**quem finaliza a TAG é quem embalou**), todos os pedidos da TAG, mesmo os que ninguém marcou embalado. Pedido sem TAG (raro) vale o clique de embalar (`separacao_log`). Embalado com TAG de HOJE ainda não finalizada continua na fila como `falta_finalizar` (conta como "a separar"; `fila.falta_finalizar` aparece no quadro); TAG de dia anterior não finalizada não volta para a fila. Por hora (hoje × ontem, mesma regra), por pessoa e os 6 últimos. Os dois números do quadro ("do dia, falta embalar" e "a separar agora") somam só os pedidos do dia dos cortes. Avisos fixos no topo do monitor: "Quem finaliza a TAG é quem embalou" e "Não imprima muitas TAGs de uma vez: pedidos podem ser cancelados". SQL em `docs/expedicao-tv-embalado-pela-tag.sql`; definição anterior em `debug_fulfillment` id 16205.

### Monitor interativo (15/dez/2026, pedido do dono)
- **Quem embalou** tem filtro Hoje · Ontem · 7 dias · Mês · Mês passado (só nesse quadro). Fora de "Hoje" lê **`expedicao_embaladores(p_de, p_ate)`** (mesma regra do `expedicao_tv`: último 'embalado' do `separacao_log` por pedido que saiu da fila, no nome de quem estava logado; devolve pessoas com pedidos, unidades e dias). Cabem até 6 pessoas.
- **Pedidos com problema:** cada linha com pedidos abre numa nova aba **`/monitor-problemas?motivo=`** (tiny · sem_nota · shopee_nao_liberou · shopee_recusou · impressao; módulo `tv`), com pedido, nº no Tiny, canal, envio, produto, unidades, pago em, prazo e situação, relida a cada minuto. Fonte **`expedicao_tv_problemas()`**, que COPIA as CTEs fila/fora do `expedicao_tv` com o pedido e o produto: **mudou a regra de motivo do `expedicao_tv`, mude lá também** (conferido igual ao quadro em 15/dez). SQL em `docs/expedicao-embaladores-problemas.sql`.

### Compras e recebimento — `compras_monitor()` (jsonb, security definer, módulo `galpao` ou `tv`; ~0,7 s; SQL + desfazer em `docs/compras-monitor.sql`)
- **Sem nenhum valor em R$** (pedido do dono: a tela fica exposta): a função não devolve valor de ordem nem de nota; "pedido × nota" sai só como `maior` / `menor` / `itens` / `igual`. Lida ao abrir, relida de 3 em 3 h e no botão "Atualizar" (o dono pediu: basta uma vez por dia). Só mostra, não lança nada.
- **Ordens em andamento** = `view_compras_quadro` (a mesma do quadro de Compras) não arquivadas: aguardando · conferência · divergente · concluídas dos últimos 60 dias com estoque, contas ou custo em aberto. Ordem da lista: entrega atrasada (maior atraso primeiro) → a caminho pela previsão → chegou e falta conferir → divergência → falta lançar. Seis passos por ordem (`passos`: ok · agora · ruim · depois · na): Pedido → Nota → Conferência → Estoque → Contas a pagar → Custo; `falta` = lista do que falta. **"Tem nota" próprio:** `nf_numero` preenchido, ordem `NF-…` do app, ou nota ligada em `compras_nf_entrada` / `nfe_recebidas` / `compras_nf_aplicada` — o `tem_nf` da view é verdadeiro para toda ordem criada no app, inclusive rascunho de sugestão que virou pedido e ainda não tem nota. Matéria-prima (`SUG-MP…`, fornecedor "MATÉRIA-PRIMA" ou nota marcada `materia_prima`): estoque = "não se aplica".
- **Previsão de entrega** = `compras_ordens.data_prevista` (Tiny ou rascunho do app); `chegadas` = a caminho nos próximos 14 dias. **Notas de fornecedor sem ordem** = `view_compras_notas_entrada` (30 dias, sem `ignorar`, sem ordem, sem "não é compra", sem matéria-prima) + notas só da Receita (`view_nfe_recebidas` fora do Tiny, sem ordem, sem marketplace), só as de R$ 500 ou mais (o corte usa o valor por dentro; as menores vão em `notas_pequenas`). **Pedido × nota com diferença** = `view_compras_conciliacao` (45 dias, diferença ≥ R$ 1), só o sentido.
- Achados de 10/dez: OC 739 (Esconde Aí) e OC 733 (Petlook) "a caminho" desde 01/10; a nota 50819 da Alfapet está em duas ordens (Sug. 13 e a entrada NF-50819).

### Envios do Full na TV e aviso no Discord (28/dez/2026, pedido do dono)
- **Tela:** `src/components/monitor/PainelFull.tsx`. Quadro "Envios do Full" na linha de baixo da Expedição (`CartaoFull`) e aba `?painel=full` (`PainelFull`): os 3 envios que saem primeiro com os produtos que faltam, e "Total para pegar" = o mesmo produto somado entre os envios. Lê direto `fulfillment_envios` (não arquivado, status ≠ enviado) + itens; falta = `qtd_planejada − qtd_separada`; relê a cada 60 s. Sem função no banco. Testada com os componentes reais e banco simulado; não conferida com o login da TV.
- **Aviso:** cron **262** `full-aviso-faltando` (`7 12,18 * * 1-5` = 9h07 e 15h07; SQL no próprio comando, sem função), canal `fulfilment`, marca o Nikolas (RESP-06). Só em dia útil: envio com unidades faltando e coleta de hoje até o PRÓXIMO DIA ÚTIL (`proximo_dia_util`; o de segunda sai na sexta), ou com a data vencida há até 7 dias. Sem falta = não posta.

### Login da TV
Módulo **`tv`** ("Monitor (TV)" em Usuários): só abre `/monitor`. Login que tem SÓ o módulo `tv` não é desconectado por inatividade (`useLogoutInatividade(signOut, ativo)`); os outros seguem a regra de sempre. Testado: as duas funções com usuário simulado e as telas com dados reais de 10/dez (componentes reais, banco simulado). **Não conferida com login.** A loja TikTok da Bumi não está ligada: só aparece depois de entrar no Tiny.

## 5.6 Ponto (registro de horas da equipe) — 16/set/2026

Rota `/ponto` (módulo `galpao`), quiosque: a pessoa escolhe o nome, digita a
SUA senha e bate **Chegada / Almoço / Saída** ("Almoço" é um botão: 1º clique =
saída, 2º = volta). Pessoas em `ponto_pessoas` (vini, renan, niko, tania,
kevin; senha em **bcrypt** via pgcrypto — que no Supabase vive no schema
`extensions`: as RPCs têm `search_path = public, extensions`). Escrita **só por
RPC security definer**: `ponto_definir_senha(pessoa, nova, atual?)` e
`ponto_registrar(pessoa, senha, evento)` — ordem dos eventos, um por dia,
`pg_sleep(0.6)` em senha errada. As tabelas não têm grant para o app; ele lê
`view_ponto_pessoas` (sem hash) e `view_ponto_dia` (horas = saída − chegada −
almoço; dia sem saída/volta = incompleto). O quadro "Hoje" e o "Relatório do mês" só
aparecem para o administrador (módulo `todos`). Ajuste manual de marcação
ainda não existe (fazer por SQL). Testado ponta-a-ponta com pessoa temporária (12 casos).

## 5.6.1 Rotinas da Operação — página + PDF a partir do manual (16/nov/2026)

Pedido do dono: as rotinas da equipe (separação, expedição, produção) numa página do app (`/rotinas`, aba de Equipe, módulo galpao) e num PDF A4 de parede, com o MESMO conteúdo. Decisões A–E do dono:
- **Conteúdo = o manual** (`manual_secoes` tipo processo + `manual_itens` + `producao_manual`), montado em `src/lib/rotinas.ts` (`montarRotinas` → `Rotina[]`; a página desenha e `rotinasPdfHtml` gera o PDF — botão "Baixar PDF" abre uma aba e imprime). Editar o manual (Equipe › Manual de Operação › modo edição) muda os dois. **Sem coluna nova**: convenções nas TAGS do item (`rotina:RESP-xx` = item da Rotina Matinal/Encerramento que aparece naquela rotina; `fase:<nome>`; `lugar:sistema` = etiqueta "No sistema"; `proibido` = quadro "Não é permitido") e nos CALLOUTS da seção (`warn`/`regra` com `titulo` opcional — a 1ª em laranja —, `info`, `temporario` = "Medida temporária", `{tipo:"numerar"}`). Sem tag: matinal = "Ao chegar", processo = "Durante o dia", pergunta = Encerramento. O /processos esconde as tags internas (`tagInterna`).
- **Marcação:** rotinas diárias gravam em `manual_progresso` (o mesmo do Checklist do Dia: unique dia+item, dia em SP, `por` = membro pelo e-mail do login ou `localStorage manual.euId`), com tempo real. A **Produção de Areia (RESP-09, criada nesta data)** marca por produção em `rotina_execucao` / `rotina_execucao_marca` (chave `mi:<uuid>` ou `pm:<id>`); "Nova produção" encerra a atual e abre outra. RESP-09 = 2 passos do sistema (Iniciar produção, imprimir a folha) + as seções do Manual de processos da Produção (antes/durante/depois; "sempre" = regras fixas) — esse texto ainda é RASCUNHO de 11/nov.
- Migração `rotinas_operacao` (SQL + rollback em `docs/rotinas-operacao.sql`): tags nos 12 itens de ROT-AM/ROT-PM e nos de RESP-02/03/04, `numerar` em RESP-02, seção e itens RESP-09, tabelas de execução (RLS authenticated). Textos e responsáveis do manual NÃO mudaram. **Mesmo dia, pedido do dono:** nomes das seções trocados pelos do anexo — RESP-01 "Pedidos a Enviar", RESP-03 "Organização do Estoque", RESP-05 "Reembolsos e Devoluções", RESP-06 "Fulfillment" (RESP-02/04 seguem com o nome do manual) — e **RESP-09 responsável = Kevin**; vale também no /processos e no Checklist do Dia. **Compras (RESP-04) e Recebimento (RESP-02) = Nikolas e Kevin:** coluna nova `manual_secoes.responsaveis_extra text[]` (outros responsáveis além do principal; editor da seção = "Também responsáveis"); rotinas/PDF e /processos mostram "Nikolas e Kevin" e o filtro por pessoa conta os dois. O aviso do Discord do checklist segue só pelo responsável principal. **Desfeito no mesmo dia (dono: "mude somente no PDF"):** o manual voltou a RESP-02 = Nikolas e RESP-04 = Vinicius, coluna vazia; "Nikolas e Kevin" ficou só no PDF entregue (docs/rotinas/Rotinas_da_Operacao.pdf) — o "Baixar PDF" do app mostra o manual.
- Visual próprio (`--rot-*` em `src/components/rotinas/rotinas.css`, claro/escuro; Barlow Condensed entrou no link de fontes do `__root`): kraft #F4F1E9, navy #1B2733, laranja #E8611C. Lacunas que o dono não preencheu (não inventadas): responsável próprio das etapas (herdam a seção), "não é permitido" só tem "no chão", números do nível crítico em branco, reembolso sem etapas, Trello em RESP-02/04, regras da produção (ordem obrigatória, bônus temporário). Não conferida com login.
- **Stretch (17/nov/2026, dono):** RESP-02 ganhou o passo 5 "Depois de conferido, passar stretch no pallet antes de guardar no estoque" (fase "Quando chega mercadoria") e o bloco "Fechamento de fardos" do manual da produção (`producao_manual` id 7, segue rascunho) ganhou "Fardos prontos vão para o palete; envolver o palete com stretch antes de guardar." Migração `manual_stretch`, SQL + rollback em `docs/manual-stretch.sql`. Lacunas ainda abertas (perguntadas ao dono em 17/nov): números do nível crítico (RESP-03) e outros insumos, mais itens de "não é permitido", etapas de REEMBOLSO (RESP-05 só tem devolução), responsáveis por etapa, ordem obrigatória da produção, aprovação do rascunho do manual da produção.
- **Trello aposentado no manual (17/nov/2026, dono: "o Trello não é mais usado, agora é tudo pelo sistema"):** RESP-02 #2 = "Abrir a ordem de compra em Compras e Recebimento no sistema e fazer a conferência por lá"; RESP-02 #4 = foto do problema vira apontamento com foto na ordem; RESP-04 #2 = "Lançar a previsão de entrega na ordem de compra do Tiny" (a tela de Compras lê `data_prevista` do Tiny); RESP-06 #3 perdeu a tag. Tag `Trello` saiu de todos os itens; `lugar:sistema` entrou onde o passo é no app. Migração `manual_sem_trello`, SQL + rollback em `docs/manual-sem-trello.sql`. O comentário "espelha o Trello" em `src/routes/fulfillment.tsx` é só histórico do kanban.
- **Bônus da produção (17/nov/2026, dono: "os bônus vão entrar junto das ordens de produção"):** RESP-09 ganhou o callout `regra` "Bônus" — "O bônus por saco de cada produção vem na ordem de produção. Confira o valor na ordem antes de começar." (o campo já existe: `producao_op.bonus_saco`). Migração `manual_bonus_producao`, SQL + rollback em `docs/manual-bonus-producao.sql`.
- **Revisão do PDF das Rotinas (17/nov/2026, dono):** RESP-02 = **Nikolas e Kevin** (`responsaveis_extra = {kevin}`), descrição/frequência novas e checklist pela tela de Compras e Recebimento — "Acompanhamento diário" (ordens, previsão e atrasos; prever espaço de estoque e planejar o recebimento) → "Quando chega mercadoria" (pallets, "Chegou", contar por fardo/caixa ou bipe, estado, problema com ressalva + apontamento com foto + Discord, Concluir conferência, stretch) → "Depois da conferência" (Resolver divergências). RESP-01: saiu "Organizar as TAGs de envio" (desativado; não existem mais) e entrou "Acompanhar os erros rotineiros e o que está atrasando a rotina; apontar melhorias e processos que não funcionam". RESP-03: "nunca no chão" = Tânia; regras "Conferência" (da Tânia) e "Inventário" (Areia: Nikolas e Kevin · Pequenos: Tânia e Vinicius). **RESP-09 desativada** (`manual_secoes.ativo = false`): a produção tem documento próprio (folha de controle + manual de processos); some de /rotinas, PDF, /processos e Checklist do Dia — itens e o callout "Bônus" ficam guardados. Migração `manual_revisao_17nov`, SQL + rollback em `docs/manual-revisao-17nov.sql`. **Corrigido no mesmo dia (dono):** a Produção VOLTA às rotinas (`manual_producao_volta`, `docs/manual-producao-volta.sql`); o que saiu foi só o quadro "Registro da produção" (Nº da ordem / Data / Quem produziu / Conferido por) do PDF — `rotinasPdfHtml` não desenha rodapé na página da produção, porque o controle da ordem é a folha de controle gerada na produção.

## 5.7 Prazo de pagamento por fornecedor (base do ciclo de caixa)

**Objetivo:** prazo do fornecedor = vencimento da parcela − âncora. Três âncoras
lado a lado (pedido / emissão da NF / entrada da mercadoria); **principal = NF**,
sem NF = pedido (`ancora_tipo` diz qual). Só a base — tela e ciclo de caixa depois.

**Views (22–23/set/2026):**
- `view_cp_parcela_origem` — 1 linha por parcela. Vínculo vem do TEXTO de
  `contas_pagar.descricao` (regex de "NF nº / Nota Fiscal l / nf 123" e "ordem de
  compra nº"). NF casa por **CNPJ só dígitos + número sem zeros**. `categoria` =
  categoria **efetiva do DRE** (override > `categoria_despesa_dre`), porque
  `contas_pagar.categoria` vem **NULL em 100%** (a listagem do Tiny não traz; só o detalhe).
- `view_prazo_pedido` — 1 linha por compra (fornecedor + NF, ou + OC), prazos
  ponderados por valor e divergência soma das parcelas × NF/OC.
- `view_prazo_fornecedor` — recortes 180d/12m por `data_ancora`, mín/máx/mediana,
  % sem referência (recorte por **vencimento**), dias pedido→NF→entrada, tendência 90×90.
- `view_fornecedor_mercadoria` — regra: DRE `Mercadoria (ref)` **ou** `Outras / a
  classificar` com parcela citando NF/OC (Esconde Aí, Four Plastic, Napi, Vidotto
  caem aí; Embalagem/Frete não).
- `view_cp_sem_referencia` — parcelas "In cash"/sem referência × OCs candidatas do
  mesmo fornecedor (pedido até 60 d antes do vencimento, casamento por **nome** — o
  mesmo fornecedor tem contato_id diferente no Tiny). **Sugestão**, nunca vínculo.

**Armadilhas:**
- `contas_pagar.data_emissao` é a data de **lançamento** no Tiny, não a da nota.
- `data_pagamento` só vem no **detalhe** (`dataLiquidacao`). A listagem não traz; o
  sync v1 gravava `null` fixo. v2: sync não envia mais a coluna; o módulo
  `liquidacao` (cron 116, 4h23 e 16h23) grava data + `valorPago`. O sync diário
  **re-grava `valor_pago = valor − saldo`**, então juros/multa da baixa são
  sobrescritos na rodada seguinte (pendência).
- Boleto **cedido ao banco** (Petlook pago via Itaú): a parcela tem o CNPJ do Itaú e
  não casa com a NF da Petlook.
- Backfill de NF: listagem do Tiny limitada a 600/chamada → `compras-sync?modulo=nf
  &de=&ate=&max=0` em janelas de 3 dias; depois `?modulo=nf-detalhe` até zerar
  (data de entrada). 95% das NF são retorno do Full (`ignorar=true`) e pesam no `raw`.

## 5.8 TikTok Shop (ACZ) no Pedidos Integrados — 24/set/2026

- **Só a loja ACZ/Ottz** (`shop_id 7496181924415506972`, "ottzpet"). A **Bumi**
  ainda não autorizou o app e segue em "Canais sem integração" (Tiny,
  `marca_canal = 'TikTok Shop l Bumi Pet'`).
- `view_margem_pedido_v2` = definição Shopee/ML/Amazon **UNION ALL
  `view_margem_tiktok`** (colunas idênticas, cast explícito para os tipos da v2 —
  `numeric(12,2)` quebra o `CREATE OR REPLACE` sem cast). Cascata automática para
  `view_kpi_pedidos_dia`, `mv_dre_pedidos_mes`, tendências e Dashboard. Baseline
  validado: Shopee/ML/Amazon **idênticos ao centavo** antes/depois.
- Loja `lojas` "TikTok (ACZ Pet)"; `view_canais_sem_integracao` exclui
  `'TikTok Shop ACZ ?'` e `'TikTok Shop'` (nome antigo no Tiny, fev–abr/2026) —
  senão o TikTok ACZ contaria duas vezes. `mv_canais_diario` ganhou o card
  "TikTok · ACZ Pet" (sem ADS: TikTok Ads não integrado).
- Margem TikTok = `recebido` REAL do extrato (liquidação) − CMV congelado em
  `tiktok_pedido_itens` − imposto. Out/25–mar/26 deu **negativa** (frete
  pós-liquidação + Kit Wisecat 15226 com peso errado) — é real, não bug.
- **ARMADILHA — id > 2^53:** o `shop_id` do TikTok não cabe em número do JS.
  `Number()` ou ler o bigint via PostgREST/JSON arredonda (`…6972` → `…7000`) e o
  JOIN com `lojas` falha em silêncio (canal saía "TikTok" sem empresa). A v4 lê
  `shop_id::text` e grava string. Vale para qualquer id TikTok (pedido, extrato):
  sempre texto.
- No front, o drawer do PI esconde "Puxar custo do Tiny" e "Custo manual" para
  TikTok (o CMV é congelado no sync; o reprocessamento por período mexe em
  `pedido_item_cmv`, que não alcança esses pedidos).
- Crons (minuto quebrado, política do NANO): 117 `recentes&horas=8` a cada 3h
  (:37) · 118 `financas` 10h47/22h47 UTC · 119 `extratos&etapa=lista` 10h53 ·
  120 `extratos&etapa=transacoes` 10h59 · 121 `devolucoes` 11h13.

- **Etiqueta do TikTok na Separação (09/dez/2026, pedido do dono):** edge fn **`tiktok-etiqueta`** v1 (fonte no repositório, commit fixo): `?modulo=pdf&order_id=` = pedido → package_id (`GET /order/202309/orders`) → `GET /fulfillment/202309/packages/{id}/shipping_documents` (SHIPPING_LABEL, A6 = PDF 10×15) + rastreio; sem envio organizado = `liberado:false`. O navegador converte o PDF em ZPL (`src/lib/pdfZpl.ts`) e manda `POST ?modulo=imprimir {order_id, printer_id, zpl_b64}` → `print_enfileirar_se_proprio` + `impressao_etiquetas` (loja "TikTok"): mesmo controle da Shopee/ML (confirmação, preso, liberar o embalar, "já impresso não sai" na massa). Na tela, o TikTok da ACZ ("TikTok Shop ACZ") segue a rota pedido a pedido do ML (`imprimirMlPedidos` roteia por canal; `tiktokIntegrado()`); a "TikTok Shop l Bumi Pet" continua pelo painel do TikTok (loja não autorizada). Testado: PDF real do pedido 587670212351723242 e a recusa de impressora fora da fila; **impressão real ainda não feita** (o 1º uso na bancada é o teste). Multi SKU (`MultiSkuPanel`) ainda não imprime TikTok.

## 5.8.1 Nuvemshop (loja Bumi Pet Care) — conexão pela API, fase 1 (23/nov/2026)

- Loja **8014425** (www.bumipet.com.br, plano Essencial, CNPJ ACZ). O app **Olist** (Tiny) está instalado
  nela e os SKUs batem com o Tiny; pedidos da loja vão chegar também por `pedidos_tiny` (nenhuma venda até 23/nov).
- **App de parceiro "Gestão Ottz Pet (privado)", app_id 53962**, distribuição **privada** ("Para os seus
  clientes" — instala em loja real sem Loja de Aplicativos). Escopos: `read_orders` + `write_products`.
  Os "Aplicativos sob medida" da Nuvemshop exigem plano Escala/Next — por isso o app de parceiro.
- **`nuvemshop-oauth`** v1 (verify_jwt off): callback; troca o `code` (vale 5 min) por token que **não expira**,
  grava em **`oauth_tokens_nuvemshop`** (service_role only) e cadastra webhooks `order/created`,
  `order/updated`, `product/updated`, `app/uninstalled`. Sem `?code` mostra o link de instalação
  (`<admin da loja>/apps/53962/authorize`).
- **`nuvemshop-webhook`** v1 (verify_jwt off): confere `x-linkedstore-hmac-sha256` (HMAC do corpo cru com o
  client_secret; sem HMAC válido = 401) e grava em **`nuvemshop_webhook_eventos`** (`processado_em` nulo =
  pendente). Também recebe os 3 webhooks de LGPD. Responde em <3 s; payload só tem ids, pode vir duplicado e
  fora de ordem — quem consumir a fila busca o recurso na API e trata idempotência.
- Secret **`NUVEMSHOP_CLIENT_SECRET`** (nunca no banco). API: `https://api.nuvemshop.com.br/2025-03/{store_id}`,
  `Authorization: Bearer`, `User-Agent` obrigatório, 2 req/s (balde 40).
- **Falta:** consumir a fila (pedidos → loja nova em `lojas`, margem com taxas do Nuvem Pago); não duplicar com o
  pedido que vem pelo Tiny/Olist (casar por `numero_ecommerce`).

### 5.8.1.1 Entrega no mesmo dia da loja Nuvemshop: LogManager / SOS (28/dez/2026, pedido do dono)

Só para a loja Nuvemshop. Edge fn **`logmanager`** v5 (commit fixo, verify_jwt off por causa do aviso de status; secret `LOGMANAGER_API_KEY`; docs logmanager.readme.io, limite 10 chamadas/min): POST sem módulo = aviso de status deles (sem assinatura, é só sinal; `debug_fulfillment` modulo `logmanager-status`), `status`, `previa`, `enviar` (`confirmar:true`, uma vez por pedido, registro "enviando" antes da chamada em `debug_fulfillment` modulo `logmanager-envio`, etapa = id do pedido da loja), `consultar`, `etiqueta` (PDF 10×15 em base64), `imprimir` (fila da Zebra + `impressao_etiquetas` loja "Nuvemshop"). Pede login com módulo galpao. `numero=` (nº da loja, o que a Separação conhece) serve no lugar de `pedido=`.
- **A NF é obrigatória** (chave, número e série; a documentação deles diz opcional, a API devolve 422). Vem do pedido no Tiny da ACZ, ao vivo; sem nota autorizada (6/7) não envia.
- **Aprovação automática (OK do dono, 28/12):** o pedido da Nuvemshop chega EM ABERTO no Tiny. `?modulo=aprovar[&dry=1]` (cron `logmanager-aprovar`, `6-56/10`) aprova o pedido pago e em aberto na loja (conferido ao vivo nos dois lados, valor igual) uma vez; valor diferente, recusa do Tiny ou pago há 2 h sem chegar lá = aviso no Discord (pedidos). Registro em `debug_fulfillment` modulo `nuvemshop-aprovar`. Não cria entrega. Desligar = desagendar o cron. Aprovado (situação 3), o Tiny gera e autoriza a NF em ~1 min e o pedido entra na separação. No 1º pedido (nº 100, Tiny 353823) a aprovação foi feita por aqui com o OK do dono.
- Peso = o maior entre cadastro, nome do produto e loja, × quantidade (a loja calculou 8 kg num pedido de 16 kg: o 15679 está com 2 kg no cadastro). Trava: pago, em aberto, endereço completo e opção de envio "mesmo dia".
- Tela: na Separação o canal "Loja Nuvemshop" (`marcaToCanal` = `nuvemshop`) imprime pedido a pedido como o ML (`imprimirPedidoNuvemshopApi`): o 1º clique cria a entrega na SOS, os seguintes só reimprimem. A linha aparece como envio "?" (a view não conhece o canal), rotulada "NuvemShop". Multi SKU não imprime.
- **Acompanhamento da entrega (29/12, pedido do dono; `logmanager` v6, SQL + desfazer em `docs/entrega-loja.sql`).** A LogManager avisa cada mudança (o aviso não é assinado: é só sinal) e `?modulo=acompanhar` RELÊ o pedido na API deles (cron `logmanager-acompanhar`, 5 em 5 min só com entrega aberta, até 4 por rodada: limite de 10 chamadas/min). Grava `loja_entregas`, marca enviado/entregue na Nuvemshop (fulfillment order → DISPATCHED com `notify_customer: false` + tracking events; pede a permissão **Write Fulfillment orders**, em Shipping no portal de parceiros, e nova autorização da loja; sem ela `loja_erro` e nova tentativa de hora em hora), manda ao cliente os e-mails **coletado** e **saiu para entrega** (Resend, `email.ts`, um de cada por pedido em `loja_entrega_emails`) e avisa no Discord (pedidos) problema na entrega e atraso (20h do dia prometido). Liga/desliga os e-mails: `loja_entrega_config.emails_desde` (nulo = desligado; só vale evento depois dessa hora). **A SOS marca "em rota" também no trajeto até a base** (pedido 100: em rota 17h03, de volta 17h25): só conta depois de 30 min seguidos em rota. Regras puras em `entrega.ts`, teste `node --experimental-strip-types scripts/teste-entrega-loja.mjs`. Tela **`/entregas-loja`** (Operação › Entregas da loja, módulo galpao).
- 1º envio real 28/12 14h11 (ref LM404046APNS-2164164551; depois do corte das 13h a previsão deles virou o dia seguinte). O botão da tela ainda não foi usado com login. A tela aceita a etiqueta em PDF ou ZPL; em 28/12 14h20, com o painel deles mudado para ZPL, a API seguia entregando PDF.
- **Margem (OK do dono, 28/12):** o frete não vem mais em `shipping_cost_*`; só na consulta de UM pedido com `?aggregates=fulfillment_orders` (a lista traz nulo). `nuvemshop-sync` v2 (fonte no repositório) guarda em `nuvemshop_pedidos.raw->'envio'` `{opcao, frete_cliente, frete_loja, entrega_min, entrega_max}`. `docs/nuvemshop-margem-frete.sql` faz a `view_margem_nuvemshop` descontar o custo do envio: pedido 100 de 72,1% para 50,7%. Aplicação pelo cron `nuvemshop-margem-criar` (28/12 22h37 BRT, se desagenda; conferir `debug_fulfillment` modulo `nuvemshop-margem-ddl` etapa `resultado`). O custo é o cadastrado na loja (R$ 10), não o da SOS (P 10,99, G1 21,98).
- **Prazo na Separação:** a fila só lê `pedidos.ship_by_date`, então o pedido da Nuvemshop sai "sem prazo". `docs/separacao-prazo-nuvemshop.sql` (OK do dono) dá o prazo pela data prometida: pago até 12h = mesmo dia; depois, sábado, domingo e feriado = próximo dia útil. Aplicação pelo cron `separacao-prazo-site-criar` (28/12 22h42 BRT, se desagenda; conferir `debug_fulfillment` modulo `separacao-prazo-site-ddl` etapa `resultado`).

## 5.8.2 Pedidos B2B do catálogo de atacado (17/dez/2026, opção A do dono)

O catálogo **catalogo.bumipet.com.br** (Cloudflare Pages, repositório local `C:\Users\Pichau\catalogo-bumi-b2b`, Astro) não passa pela Nuvemshop: até 17/12 ele só montava a mensagem do WhatsApp e o pedido não ficava em lugar nenhum (caso real: 1º pedido, R$ 1.113,55, 16/12). Agora "Enviar no WhatsApp" pede loja, cidade e UF, abre o WhatsApp com um código `B2B-XXXXXX` e chama `functions/api/pedido.ts`, que confere o cookie do cadastro, recalcula preço e peso pelo `produtos.json` (o navegador só manda SKU e quantidade), grava por **`registrar_pedido_catalogo(cadastro, p)`** e avisa por e-mail (o aviso sai mesmo se o banco falhar). Mesmo pedido reenviado em 24 h = mesmo código, só soma em `envios`.
- **Banco:** `catalogo_pedidos` (cliente copiado de `catalogo_cadastros`, itens com preço do dia, condições da tabela; RLS módulo `financeiro`; o app só muda loja/cidade/UF/frete/pagamento/previsão/observações/situação). SQL + desfazer em `docs/catalogo-pedidos.sql`; criação agendada pelo cron `catalogo-pedidos-criar` (17/12 22h37 BRT, se desagenda). A função de registro é aberta à chave publicável, como `registrar_cadastro_catalogo` (exceção à regra do anon: o catálogo não tem login), mas só aceita id de cadastro existente e até 30 pedidos por dia.
- **Tela `/pedidos-b2b`** (Operação › Pedidos B2B, módulo financeiro): situação Novo → Confirmado → Enviado / Cancelado, dados editáveis e botão **PDF** = `pedidoVendaHtml` (`src/components/pedidos-b2b/pedidoVenda.ts`), que usa o `ordemCompraHtml` com a opção `venda`. Nada vai ao Tiny nem baixa estoque.
- **Enviar por e-mail (28/12, pedido do dono):** no detalhe do pedido, prévia + teste para si + envio ao cliente. Edge fn **`pedido-b2b-email`** (verify_jwt off, confere login e módulo `financeiro`; Resend, remetente `oi@envios.bumipet.com.br`, respostas ao e-mail do dono) desenha o PDF com pdf-lib (`pdf.ts`, cópia do layout do `pedidoVendaHtml`: mudou um, mude o outro) usando as fotos de `produto_miniaturas`. Pedido Novo pede "Confirmo" na resposta; a situação NÃO muda sozinha. Recusa cancelado, sem e-mail ou alterado depois da prévia. Anota em `email_enviado_em/por` (`docs/catalogo-pedidos-email.sql`).
- CEP da ACZ na ordem de compra corrigido para 07.700-025 (estava o 03.545-050, da SVL). Não conferido com login.

## 5.8.3 Clientes B2B (17/dez/2026, pedido do dono)

Base única de lojistas/revendas. **`b2b_clientes`** (uma linha por cliente; e-mail e CNPJ únicos; etapa do funil `interessado → negociando → cliente`, mais `inativo` e `perdido`; `origem` catalogo/whatsapp/manual; `email_descadastrado_em` = quem pediu para não receber e-mail marketing — respeitar em qualquer envio futuro). Entrada automática por gatilhos em `catalogo_cadastros`, `catalogo_contatos_whatsapp` e `catalogo_pedidos`, todos via **`b2b_cliente_sincronizar`** (acha por cadastro → contato → e-mail → CNPJ e **só completa campo vazio**: o que a equipe digitou nunca é sobrescrito; erro no gatilho só gera warning, nunca derruba o catálogo). Pedido novo põe o cliente em "negociando"; confirmado/enviado põe em "cliente". **`view_b2b_clientes`** (security_invoker) soma pedidos do catálogo (sem cancelados, por cadastro ou CNPJ) e compras no Tiny pelo CNPJ **só com `marca_canal` nulo** (venda direta; os CNPJs de marketplace ficam fora; índice `pedidos_tiny_doc_sem_canal_idx`). Os 9 CNPJs "sem canal" do Tiny NÃO foram importados (quase todos compras de MEI de R$ 37–74; o dono cadastra à mão os que forem revenda). RLS módulo `financeiro`; o app só insere `origem='manual'` e só apaga manuais. SQL + desfazer em `docs/clientes-b2b.sql`. Tela **`/clientes-b2b`** (Operação › Clientes B2B): abas por etapa, busca, novo cliente, edição, mover etapa, "não quer receber e-mails", pedidos do cliente e aviso de cliente sem comprar há 90+ dias. Carga inicial 17/12: 8 clientes (1 contato do WhatsApp juntado ao cadastro do mesmo e-mail), 1 negociando. Não conferido com login.

## 5.8.4 Clientes B2C (28/dez/2026, pedido do dono)

Base da loja Nuvemshop para os e-mails pelo Resend. **`b2c_clientes`** (SQL e desfazer em `docs/clientes-b2c.sql`; e-mail e `nuvemshop_id` únicos; sem CPF nem endereço). **`b2c_sincronizar(dias)`** lê `/customers` da API (escopo `read_customers`, aceito em 28/12) pelo cron `b2c-clientes-nuvemshop` (minuto 27): cria os novos, só completa campo vazio, tabela de revenda na loja = `atacado` sempre; e-mails @ottzpet.com.br ficam fora.
- **Promoção só pela `view_b2c_email_marketing`** (varejo, `marketing_aceito_em` preenchido, sem descadastro, sem recusa na loja). O `accepts_marketing` da Nuvemshop vem true até em quem só mandou mensagem: não é consentimento, só serve para excluir. Hoje só a newsletter preenche o aceite; a tela não deixa ligar à mão.
- LGPD: o aviso `customers_redact` apaga a linha (gatilho em `nuvemshop_webhook_eventos`).
- Tela **`/clientes-b2c`** (Operação › Clientes B2C, módulo financeiro): filtros, dados, varejo/atacado e descadastro.

## 5.9 Impressão própria (substituto do PrintNode) — fase 1, 24/set/2026

**Por quê:** o PrintNode só entrega o arquivo na impressora; toda a regra
(dedup "nunca reimprimir", preso, TAG, contador) já é nossa. PCs em rede →
Zebra Browser Print (só imprime do PC da impressora) descartado. ML em ZPL
aprovado pelo dono → o agente só precisa de ZPL.

**Peças (fase 1 — NADA do fluxo atual usa ainda):**
- Tabelas `print_agentes` (token só como sha256), `impressoras` (registradas
  pelo heartbeat do agente; `usar_proprio` = **chave da transição por
  impressora**, `printnode_id` = a mesma no PrintNode), `print_jobs`
  (`conteudo_b64` = ZPL em bytes exatos; estados pendente → pegou →
  impresso/erro, ou cancelado). RPC `print_jobs_pegar` (FOR UPDATE SKIP
  LOCKED). **`pegou` sem concluir = PRESO, nunca volta sozinho** (regra do dono).
- Edge fn **`impressao`** (verify_jwt off; agente autentica por
  `x-agente-token`, app por JWT de usuário ou service role): `heartbeat`,
  `aguardar` (long-poll 20 s, checa a fila a cada 1,5 s), `concluir`,
  `enfileirar`, `status`, `cancelar`, `impressoras` (online = contato < 90 s).
- Agente Windows **`tools/ottz-impressao/`** (PowerShell 5.1 puro, sem
  instalar nada; `.ps1` salvo **com BOM** — sem BOM o PS 5.1 lê como ANSI e o
  "—" vira aspas e quebra o script). ZPL cru via winspool (RAW), igual ao
  PrintNode. Impressora offline → não manda (erro); não saiu da fila do
  Windows em 60 s → cancela o job no Windows e reporta erro. `instalar.ps1`
  cria a tarefa agendada "Ottz Impressao" (logon, oculta, reinicia). `-Teste`
  imprime etiqueta local; `-Listar` mostra as Zebras vistas.
- Medido (24/set, agente de teste): job pego **0,5 s** após entrar na fila,
  concluído em 1,3 s (PrintNode: mediana 4–7 s).

**Agente instalado (30/set):** `bancada-1` no **RENANPC**, ZD220 USB =
`impressoras.id 2`. Instalar a partir da pasta do repositório: arquivo
baixado da internet fica "bloqueado" e a política padrão do Windows recusa o
script **em silêncio** (tarefa e `C:\OttzImpressao` não aparecem). Comando:
`powershell -NoProfile -ExecutionPolicy Bypass -File <repo>	ools\ottz-impressao\instalar.ps1`
com o `config.json` ao lado. A 1ª chamada do agente levou ~30 s (cold start).

**Fase 2 — LIGADA em 30/set (piloto só na ZD220 do RENANPC):**
- **O front NÃO muda:** continua mandando o `printer_id` do **PrintNode**. O
  servidor decide por impressora: `impressoras.printnode_id` (RENANPC =
  75043468) + `usar_proprio=true` + agente vivo (<90 s) → fila própria; senão
  PrintNode (**reserva automática, temporária** — decisão do dono). RPC única
  **`print_enfileirar_se_proprio(p_printnode_id, p_b64, p_titulo, p_origem)`**
  → id do job ou NULL. Só ZPL; PDF segue no PrintNode.
- **Quem chama:** `shopee-sync-ads imprimir` v66 (deploy 68; lote = 1 job por
  TAG/loja, igual ao PrintNode — opção A do dono, **sem limite de lote**),
  `ml-etiqueta` v16 (1 pedido/job, responde `enviado:true, fila_propria:true`),
  `fulfillment-inbound imprimir` v15 (identificadora/ZPL; `copias` = ZPL
  repetido). `separacao-imprimir`/`separacao-multi` não imprimem (só TAG).
- **Controle = o mesmo de antes, por pedido:** `impressao_etiquetas` ganhou
  **`print_job_id`** (fila própria) ao lado do `printnode_job_id` (um OU
  outro). Dedup "nunca reimprimir", forçado, preso e liberação para embalar
  leem a mesma tabela/estados.
- **Confirmação no banco, na hora:** trigger **`trg_print_jobs_espelha`**
  (impresso→`done`+`confirmado_em`; erro/cancelado→`error`; só mexe em
  sent/preso). Cron **133 `print-jobs-vigiar`** (`1-59/2`,
  `print_jobs_vigiar()`): `pendente` 25+ min (agente fora) → `cancelado`
  (nunca chegou à impressora, pode reimprimir); `pegou` 25+ min sem resposta →
  `preso` + TAG removida só no app (situação 1) + Discord canal pedidos — mesma
  regra do PrintNode. `confirmar-impressao` ignora linhas da fila própria no
  PrintNode e soma as ainda `sent` em `jobs_ainda_sent` (contador da tela).
- **Medido:** agente pega em 0,6 s; "impresso" ~10 s depois (espera o Windows
  esvaziar a fila USB; o papel sai em 1–2 s).
- **Deploy dessas funções via MCP:** não há CLI/token no PC — o arquivo inteiro
  vai colado; conferir SEMPRE baixando a versão no ar e comparando sha256 com
  o local (feito na `shopee-sync-ads`: idêntico).
- **1º dia de uso (30/set) — três armadilhas que NÃO eram do software:**
  (1) a tela do Full **não tem seletor de impressora**: usa a mesma
  `localStorage separacao.printerId` da Separação — se lá está outra ZD220, o
  Full imprime nela pelo PrintNode (lote de 80 KB "sumiu" assim); (2) depois de
  trocar o papel, a Zebra não aceitou o job: fila do Windows presa em
  "Excluindo, Imprimindo" (0 bytes) — o agente cancelou em 60 s (job `erro`,
  pedido liberado para reimprimir), mas o `Get-CimInstance Win32_Printer` do
  heartbeat **travou junto** e o agente ficou sem sinal (~2 min) até a Zebra
  voltar (luz verde fixa); **corrigir no agente: heartbeat não pode depender do
  spooler**; (3) formato errado = mídia da Zebra (a etiqueta Shopee é uma
  imagem `~DGR` 816×1218 = 10×15 cm SEM `^PW/^LL` — vale o tamanho gravado na
  impressora; os bytes da fila são idênticos ao `etiquetas_cache`). Calibrar
  (segurar o avanço até 2 piscadas) resolveu.
- **Correções do mesmo dia (30/set):** agente **v1.1.0** — toda consulta ao
  spooler (`Get-CimInstance Win32_Printer`, `Get-PrintJob`, `Remove-PrintJob`)
  roda num runspace com prazo (`ComTempo`, 10–15 s); estourou = spooler travado:
  o heartbeat segue e manda as impressoras como **offline** (o servidor para de
  enfileirar → reserva PrintNode) e loga "spooler voltou ao normal" quando
  normaliza. Atualizar um agente instalado = parar a tarefa, copiar o `.ps1`
  para `C:\OttzImpressao` e iniciar a tarefa (o `.ps1` precisa manter o **BOM**).
  **Apelido de impressora:** `impressoras.apelido` → `view_impressoras_apelidos`
  (printnode_id → apelido, grant anon/authenticated) → `aplicarApelidos()` em
  `src/lib/impressoras.ts`, usado pelas 4 listas (Separação, Multi SKU, Risco/A
  enviar, Full) DEPOIS do filtro "zd220" (que roda no nome original do PrintNode).
  RENANPC = **"Zebra Fundos (PC RENAN)"**. Full: o seletor de impressora ficava
  dentro do bloco "tem ZPL anexado" — agora aparece sempre no rodapé do envio.
- **2ª Zebra (01/out):** agente `bancada-2` no **JUSSARAPC** (PC da Tânia). O
  Windows de lá tem DUAS entradas da ZD220: a original ("ZDesigner ZD220-203dpi
  ZPL", `impressoras.id 151`) NÃO imprime (job preso na fila do Windows); a que
  funciona é a **"(Copiar 1)"** = `impressoras.id 150` = PrintNode **75108254**,
  apelido **"Zebra Frente (PC Tânia)"**, `usar_proprio=true`. A mesma Zebra
  compartilhada em rede no DESKTOP-SEPARACAO (`\jussarapc\…(Copiar 1)`,
  PrintNode 75573931) NÃO está mapeada — escolhida lá, segue pelo PrintNode.
  **Vigia:** o `instalar.ps1` agenda, além do logon, um gatilho a cada 5 min
  (tarefa já rodando = nada acontece); o agente do RENANPC morreu em 30/set
  (0xC000013A) e só voltou na mão.
- **Zebra mudou de PC (06/out):** o agente `bancada-1` foi para o **NIKOLASPC**
  (mesmo token/config; subiu na versão **1.0.0** — sem a correção do spooler da
  v1.1.0, atualizar o `.ps1`). Lá a fila do Windows que imprime é **"ZDesigner
  ZD220-203dpi [nikolaspc]"** (`impressoras.id 10540`); a "ZDesigner ZD220-203dpi
  ZPL" do mesmo PC fica offline. A ligação foi movida: `10540` ganhou
  `printnode_id 75043468` (o id que o app já mandava para a antiga "Zebra
  Fundos"), `usar_proprio=true`, apelido **"Zebra 2 (PC Nikolas)"**; o `id 2`
  ficou sem `printnode_id`/apelido. O roteamento é SÓ por `printnode_id` +
  agente vivo — impressora nova vista pelo agente nasce com `usar_proprio=false`
  e o app não a enxerga até alguém fazer essa ligação.
- **Agente voltou ao RENANPC (05/nov):** o `bancada-1` subiu de novo no RENANPC e lá vê a ZD220
  local (`id 2`), uma **ZD100** nova (`id 57043`) e a `[nikolaspc]` compartilhada (`id 10540`).
  Ligações refeitas: `id 2` ← `printnode_id 75043468` ("Zebra ZD220 (PC Renan)"), `id 57043` ←
  `75985321` ("Zebra ZD100 (PC Renan)"), `10540` sem ligação. As listas de impressora do app
  passaram a aceitar `zd220|zd100` no nome (antes só ZD220 — a ZD100 nem aparecia).
- **PrintNode FORA (05/nov, pedido do dono):** a lista das telas vem de
  **`view_impressoras_app`** (`listarImpressoras()` em `src/lib/impressoras.ts`; Zebras ativas vistas
  pelos agentes em 7 dias; `printer_id` = o antigo id do PrintNode quando a impressora tem — mantém
  a escolha do `localStorage separacao.printerId` — senão o `impressoras.id`; online = sinal < 90 s).
  `print_enfileirar_se_proprio` resolve os dois ids e **enfileira mesmo com o programa do PC fora**
  (o job espera; o vigia cancela em 25 min) — impressora nossa nunca cai no PrintNode. **PDF vira
  ZPL no navegador** (`src/lib/pdfZpl.ts`, pdfjs-dist 4.10.38: página a 203 dpi, reduzida para caber
  em 812×1218, `^GFA` com a compressão ASCII da Zebra; ida e volta conferida sem erro) — botão
  Imprimir dos documentos do Fulfillment (etiqueta de produto da Amazon). `fulfillment-inbound` v16
  (fonte no repositório) não tem mais PrintNode: PDF = 400, impressora fora da fila = 409.
  `shopee-sync-ads` e `ml-etiqueta` AINDA têm o PrintNode como reserva no código, mas só é alcançado
  com id que não é nosso (as telas não oferecem mais) — limpar no próximo deploy delas. Não apagar o
  secret `PRINTNODE_API_KEY` antes disso: o `confirmar-impressao` (contador da tela) ainda o lê.
  `impressoras.id 151` (entrada da ZD220 do PC da Tânia que não imprime) ficou `ativa = false`.
- **Corrida job × linha (27/nov/2026):** o agente conclui o job em 0,5–3 s e às vezes ANTES de a função gravar a linha em `impressao_etiquetas` — o `trg_print_jobs_espelha` não acha a linha e ela fica `sent` para sempre: o pedido não libera o embalar e o `confirmar-impressao` conta 1 pendente, então a barra "Impressora imprimindo" da Separação esperava os 2 min inteiros em TODA impressão (sintoma: "fica carregando e só depois do F5 aparece o embalar"). Gatilho `trg_impressao_job_ja_concluido` (BEFORE INSERT/UPDATE em `impressao_etiquetas`): se o job já está `impresso`/`erro`/`cancelado`, a linha nasce `done`/`error`.
- **Ordem da fila e vez na impressora (28/dez/2026, pedido do dono; SQL + desfazer em `docs/impressora-vez.sql`):** a `print_jobs_pegar` devolvia fora de ordem quando pegava 2+ trabalhos (UPDATE … RETURNING não respeita o ORDER BY), e a identificadora podia sair antes das etiquetas; agora sai por id. **`print_vez`** (só pelas funções `print_vez_pedir` / `print_vez_soltar`, authenticated): quem pega a vez manda a TAG inteira (Ottz, Bumi, ML, identificadora), os outros esperam na ordem do pedido, com aviso e "Cancelar"; a vez cai 90 s depois do último sinal da tela; banco sem resposta = imprime sem a vez. No front, TODA impressão passa por `src/lib/vezImpressora.ts` (`comVez`, `pegarVez`, `enviarZpl`): tela nova que imprime tem de usar também. Nunca chamar `comVez` dentro de outro `comVez` (espera por si mesmo). A identificadora ganhou "IMPRESSO POR: NOME - dd/mm hh:mm" (nome do login em `perfis_usuario`).
- **Pendente:** tirar a reserva do PrintNode depois de ~1
  semana; PDFs do Fulfillment → ZPL (pdf.js → ^GFA); seletor de impressora
  próprio no front. 55 linhas `sent` de ago (antes da janela do cron) ficam
  como estão — decisão do dono.

## 5.9.1 Promoções Shopee — Minha Promoção + Relâmpago (30/set/2026)

**Hub `/promocoes` (07/out/2026, pedido do dono):** um item de menu só, "Promoções", com uma
sub-aba por marketplace (`?mkt=shopee|ml|amazon|tiktok`): **Shopee** = Minha Promoção / Relâmpago
(`?aba=minha|relampago&loja=`; componente `PromocoesShopee`; a antiga "Relâmpago manual" —
página `/promocoes` de 01/ago — foi removida a pedido do dono), **Mercado Livre** = Central de Promoções
(`PromocoesML`, antes a rota `/promocoes-ml`), **Amazon** = `PromocoesEmBreve` (estudo) e **TikTok** =
`PromocoesTikTok` + `TikTokAcoes` (abaixo).
- **Design novo do Claude Design (21/out/2026, fase 1 = Shopee › Minha Promoção):** pacote "Promoções" (Promocoes.dc.html)
  aplicado por partes. Kit em `src/components/promocoes/ui/kit.tsx` (CabecalhoMkt com logos em `public/logos/*-icon.png`, FaixaDecisao,
  ListaPromos, CartaoRobo, TabelaPromo com preço editável/balão da conta da MC/menu "preço para MC x%"/barra de lote, PreviaAplicar com
  resultado por linha, ErroLeitura); cores = tokens **`--pm-*` em `.pm-ui`** (styles.css, claro/escuro pela classe .dark). A Minha
  Promoção virou `ShopeeMinha.tsx` (MESMAS leituras e escritas da `MinhaPromocao.tsx`, que fica no repositório sem uso): lê o detalhe de
  todas as promoções vivas (em andamento + programadas, até 15) para os contadores "Pede decisão" (MC negativa, < 10%, acabam hoje/amanhã,
  vagas da relâmpago de amanhã = `flashsale_programacao` ativas /50, fora de promoção = 20+ vendas em 30 d e fora de campanha via
  `modulo=em-campanha` + `shopee_anuncios_busca`, recusados na sessão, sem custo); "Fora de promoção" é um item da lista; tirar da promoção
  e aplicar preço passam pela prévia; "Adicionar produtos" ainda é o diálogo antigo (AdicionarAoDesconto). Relâmpago, Mercado Livre,
  Amazon e TikTok seguem com a tela antiga abaixo do cabeçalho novo — próximas fases.
  **10/nov:** com preço digitado e não aplicado, o filtro de faixa de MC (`TabelaPromo`) usa a MC do preço de ANTES — a linha não sai da faixa no meio da edição; ao aplicar/descartar volta a valer o preço da promoção.
  **Fase 2 (21/out) = Relâmpago** (`ShopeeRelampago.tsx`): "Amanhã" = `flashsale_programacao` (editar preço vai pela prévia e grava SÓ na
  programação; estoque/limite/pausar gravam direto; teto = `tetoRelampago` e preço acima dele fica "Aguardando · a Shopee deve recusar";
  motivo da última rodada por SKU vem de `flashsale_criadas.detalhe.problemas`); dias anteriores = `flashsale_criadas` + itens ao vivo
  (`shopee-flashsale?modulo=sale`, só leitura; relâmpago encerrada zera o status de todos os modelos — vale quem tinha preço menor que o
  original). "Programar amanhã agora" e o robô (flashsale_config.automacao_ativa) iguais à tela antiga (Relampago.tsx fica no repo; o
  diálogo AdicionarProduto é exportado de lá).
- **Mercado Livre — escolher o desconto (17/nov/2026, relato do dono: "no Meli dá para escolher a porcentagem, no sistema não há opção"):**
  a opção existia, mas escondida: só dentro do diálogo "Aplicar" (ícone +), em R$, e nada na lista dizia que o desconto era à escolha. As promoções
  em que o vendedor escolhe são as SEM `offer_id` e com `preco_min`/`preco_max` (DEAL = campanha tradicional, ex. "Black Friday 2026", e LIGHTNING;
  269 candidatas na data); SMART / "com redução de tarifas" têm oferta fixa do ML (`offer_id`) e não deixam escolher. Agora (`MercadoLivrePromo.tsx`,
  só front): embaixo do preço da linha aparece **"escolher desconto · 3% a 80%"** (`LinhaPromo.precoExtra` no kit), que abre o diálogo; no diálogo,
  campo **Desconto %** ligado ao campo R$ (3% encosta no limite quando a diferença é de centavos), atalhos "Sugerido pelo ML" e "Menor desconto", MC
  recalculada a cada valor (`modulo=simular`) e a escolha vale também no **Trocar** (antes ia sempre o preço sugerido). Sem custo cadastrado a linha só
  mostra "desconto à escolha" (o app não aplica sem MC). **Não feito:** mudar o desconto de quem JÁ está na campanha (hoje = tirar e aplicar de novo;
  o ML tem PUT para isso, exige mexer na `ml-promocoes`).
  **18/nov (o dono voltou: "ainda não permite escolher percentual"):** a mudança estava no ar, mas o link era um texto de 10 px e não havia nada
  para quem JÁ está na campanha (o robô entrou em 63 anúncios da Black Friday, vários com preço ajustado). Agora o link é um botão ("% escolher · 3% a
  80%") e anúncio já dentro de campanha tradicional (DEAL, sem `offer_id`) ganhou **"% mudar desconto"**: o diálogo (tipo `mudar`) tira da campanha
  (`modulo=remover`), espera o ML voltar a oferecê-la como candidata (lê `estado` até 6×), entra com o preço novo (`modulo=aplicar`) e, se o ML recusar,
  recoloca com o preço de antes; se nem isso der, avisa que o anúncio ficou FORA. Só front, usando os módulos de sempre. O ML **não informa a faixa**
  de quem já entrou (`estado` vem com min/max nulos): a tela usa a faixa do espelho ou a mediana dos candidatos da mesma campanha (≈ 3% a 80%) e o ML
  confere na hora. **A troca de desconto não foi testada com escrita real** — o 1º uso do dono é o teste.
- **Pedidos Integrados › "Preço e promoção" também para o Mercado Livre (18/nov/2026, pedido do dono):** o botão do pedido (`EditorPrecoPromo`) só editava
  Shopee; pedido do ML (conta Ottz) agora abre **`src/components/pedidos/PrecoPromoML.tsx`**: os anúncios ATIVOS do SKU (`ml_anuncios` + `view_ml_promocoes`
  por `sku` — o pedido do ML não diz de qual MLB saiu a venda), a promoção em que cada um está (preço, desconto, MC) com **Mudar desconto** (campanha
  tradicional) e **Tirar**, e as promoções disponíveis (recolhidas) com **Escolher desconto / Aplicar** — só quando o anúncio está fora de promoção (troca
  continua na tela de Promoções). As escritas são as do `DialogoAcaoML` da tela de Promoções, agora exportado e com a prop `embutido` (desenha o painel no
  lugar, sem janela própria — dentro de um Dialog do shadcn uma segunda janela fixa fica presa ao conteúdo e o foco é capturado). Só front; o preço CHEIO do
  anúncio não muda por ali. ML da SVL, Amazon e TikTok seguem abrindo a tela de Promoções.
- **Alterar o preço CHEIO do Mercado Livre pelo pedido (01/dez/2026, opção A do dono):** botão "Alterar preço" em cada anúncio da janela "Preço e promoção" (`AlterarPrecoML.tsx`; módulo `ads`/`todos`; só a conta Ottz) → edge fn **`ml-preco`** v1 (publicada por commit fixo, como a `shopee-chat`): `previa {mlb, preco?}` e `aplicar {mlb, preco, preco_visto, confirmar, ciente?}`. Margem hoje × preço novo com a comissão (`listing_prices`) e o **frete que o ML informa PARA CADA PREÇO** (`/users/{id}/shipping_options/free?item_id=&item_price=`), imposto do produto e custo de `cmv_na_data`. **O frete muda de faixa com o preço:** MLB4203321827 = 9,25 a R$ 46,67 · 10,55 a 60,00 e 78,99 · **29,45 a 79,00**. A tela de Promoções e o robô também usam o frete de cada preço desde a `ml-promocoes` v28 (abaixo). Bloqueia: automação de preço (`/pricing-automation/items/{id}/automation` 200; o ML recusa desde 18/03/2026), promoção ativa ou programada, desconto ativo, variações antigas, outra conta, anúncio encerrado; sem conseguir conferir a automação ou as promoções, não envia. Pede "Estou ciente" quando o preço muda mais de 30%, a margem fica negativa ou não pode ser calculada, ou o preço sobe e a margem em R$ cai. Um `PUT /items/{id} {price}` sem repetição, registro em `debug_fulfillment` (`modulo 'ml-preco'`) ANTES do envio, releitura para confirmar; depois atualiza `ml_anuncios`, apaga as promoções candidatas do espelho e a tela pede as novas (`ml-promocoes?modulo=item`). Em Anúncios › Mudanças a troca aparece como feita fora do sistema (vem do retrato diário). O mesmo `PUT` já tinha funcionado 3 vezes pela `anuncio-publicar` (18, 20 e 28/out, confirmado no retrato do dia seguinte); o ML avisou que vai trocar essa forma por um endpoint de preços, sem data na documentação encontrada. Prévia, bloqueio por promoção e cancelamento conferidos com login; **nenhum envio real pela janela ainda**. O desconto individual (`PRICE_DISCOUNT`, sem id de campanha) segue fora do app.
- **Frete de cada preço nas Promoções ML (01/dez/2026, opção A do dono; `ml-promocoes` v28, publicada por commit fixo):** `freteNoPreco` lê `/users/{id}/shipping_options/free?item_id=&item_price=` (`coverage.all_country.list_cost`). Conferido com 305 vendas reais de 1 unidade (14 dias, Ottz, sem Flex e sem carrinho): 297 iguais ao centavo, as outras até R$ 0,30 (a mediana do SKU errava R$ 0,25 por venda em média; SKU sem venda usava a mediana geral, R$ 8,75: o 15433 aparecia com MC +53,22 e dá −8,98). `ml_promocao_itens.frete_vendedor` = frete no preço da PROMOÇÃO; `frete_estimado` = o ML não respondeu (reserva: mediana). O sync também atualiza o frete das linhas fora da rodada, sem tocar em `atualizado_em`. O simulador usa o frete do preço digitado. O robô relê o frete ao vivo antes de entrar ou trocar (dos dois lados) e em cada preço testado no ajuste; sem frete, não mexe; e testa 78,99 quando a faixa passa de R$ 79. `modulo=auto&dry=1` = simulação mesmo com a regra ligada. **2ª parte preparada, NÃO aplicada (DDL, só à noite):** `docs/ml-frete-por-preco.sql` = coluna `frete_atual` para o preço cheio (`mc_atual`/`delta_mc` ainda usam o frete do preço da promoção). Valores de antes: `debug_fulfillment` id 4106. **Achado, não corrigido:** a cópia guarda como ativas promoções que já acabaram (01/12: 15 de 39 linhas, 13 anúncios, as Relâmpago desde set); o sync não limpa linhas `started`, e por isso o robô trata esses anúncios como já em promoção.
- **TikTok Shop ACZ — etapa 1, LEITURA (07/out/2026):** edge fn **`tiktok-promocoes`** (deploy 2)
  `?modulo=sync` = catálogo ativo (`POST /product/202309/products/search`, status ACTIVATE) →
  **`tiktok_produtos`** (1 linha por `sku_id`; apaga o que sumiu só se a leitura completou) +
  promoções (`POST /promotion/202309/activities/search`) → **`tiktok_promocoes`** e, das
  ONGOING/NOT_START, os produtos (`GET /promotion/202309/activities/{id}`) → **`tiktok_promocao_itens`**
  (PRODUCT ou VARIATION; `sku_id ''` = produto inteiro). `?modulo=sonda` = respostas cruas. Cron
  **151** `tiktok-promocoes-sync` (`33 10,16,22 * * *`, Bearer publicável) + botão "Sincronizar".
  Margem em **`view_tiktok_produtos_mc`**: preço × (1 − `taxa_pct` − `imp_pct`) − CMV de hoje
  (`cmv_na_data`), com taxa/imposto EFETIVOS de **`view_tiktok_taxas`** (120 d da
  `view_margem_pedido_v2`, marketplace tiktok: taxa = 1 − recebido/venda ≈ 35%, imposto ≈ 10%) e
  vendas 30d de `tiktok_pedido_itens` (1 linha = 1 unidade, sem brinde/cancelado). Medido: 116 SKUs,
  115 com CMV; as 4 promoções da loja estavam EXPIRED — promoção encerrada devolve `products` vazio,
  então o formato dos itens de promoção ATIVA ainda não foi visto ao vivo (conferir no 1º sync com
  promoção rodando). Ids sempre texto (o parse protege números de 16+ dígitos).
- **TikTok — etapa 2, ESCRITA (07/out/2026, autorizada pelo dono):** `tiktok-promocoes` v2 (deploy 3),
  POST com body JSON: `criar` (POST /activities: title, activity_type FIXED_PRICE|DIRECT_DISCOUNT,
  begin/end em segundos, product_level), `editar` (PUT /activities/{id}), `produtos` (PUT
  /activities/{id}/products, lotes de 300: `{id, skus:[{id, activity_price_amount "x.xx" | discount
  "N", quantity_limit, quantity_per_user}]}` — `-1` = sem limite; por PRODUTO o valor vai no produto),
  `remover` (DELETE …/products `{product_ids, sku_ids}`) e `encerrar` (POST …/deactivate, sem volta).
  **Sem `confirmar=1` = prévia** (MC por item calculada na função com taxa/imposto/CMV da
  `view_tiktok_produtos_mc`; bloqueia preço ≥ atual e desconto > 50% sem `forcar`; avisa "sai da
  promoção X"). Com `confirmar=1` exige JWT de usuário (a chave publicável dá 401 — testado), não
  retenta 5xx (POST repetido criaria promoção em dobro), grava em **`tiktok_promocao_acoes`** (enviado,
  resposta, usuário) e relê a promoção para o espelho. Nomes dos campos vêm da biblioteca EcomPHP +
  doc (a página oficial é JS): **o 1º uso real confirma o formato** — se a TikTok recusar, a resposta
  está em `tiktok_promocao_acoes.resposta`. Front: `src/components/promocoes/TikTokAcoes.tsx`
  ("Nova promoção", seleção na tabela → "Adicionar à promoção…" com prévia de margem, expandir a
  promoção → tirar produto, "Encerrar").
- **Amazon — ABA FUNCIONANDO (20/out/2026, opções B + C do dono): `amazon-promocoes` v5 (deploy 8; fonte em
  `supabase/functions/amazon-promocoes/`) + `src/components/promocoes/PromocoesAmazon.tsx`.** Módulos: `catalogo {conta}` (anúncios
  FBA com estoque ou venda em 30 d — `estoque_fulfillment` + `pedido_itens.sku_filho` — com preço cheio e preço de oferta da Listings,
  **taxas reais** da Product Fees API no preço atual (20 por chamada, ~2 s entre lotes), CMV de `view_cmv_efetivo`, MC e preço por faixa
  10/15/17,25/20% = (CMV + taxa fixa) ÷ (1 − comissão% − imposto − MC); imposto = `lojas.aliquota_imposto` ou 10% ACZ / 7,5% SVL, o
  efetivo dos pedidos), `promocoes` (searchPromotions; ACZ 60: 12 descontos de preço rodando, ofertas/cupons encerrados),
  `selecao {promocao}` (itens: `GET /promotions/2025-12-01/promotions/{id}/selections/{selectionId}?revisionId=` →
  `selection.selectionDetails.items[{asin, sku, benefit{type FIXED_PRICE, price}, budget{UNITS}}]`; o `/selections/{id}` solto dá 403),
  `simular`, `oferta` / `remover-oferta` (PATCH `purchasable_offer` com `discounted_price.schedule` — o objeto inteiro é regravado
  mantendo `our_price`; sempre passa no VALIDATION_PREVIEW antes; com `confirmar` exige login — anon = 401 — e grava em
  `debug_fulfillment` `modulo=amazon-promo-preco`). Ensaio 20/out: FBA-15825 a R$ 44,90 (cheio 49,90) = VALID, MC 26,9%. **Nenhuma
  oferta aplicada de verdade ainda.** O preço da PROMOÇÃO (Seller Central) é outra coisa: FBA-15825 está a R$ 42,64 na promoção "BUMI"
  sem ter preço de oferta no anúncio. Atalhos do Seller Central na tela (cupom, oferta relâmpago, promoções) com endereços não
  conferidos. **Achado:** o 15742_FBA (170 vendas em 30 d) está NÃO comprável — "oferta bloqueada pela recusa de faturas: GTIN (cEAN)
  inválido" (Faturador Amazon); a tela mostra esse alerta no topo.
- **Amazon — teste de permissões (07/out/2026), edge fn `amazon-promocoes` v2 (só diagnóstico,
  `?modulo=teste[&conta=acz|svl]`):** Promotions API 2025-12-01 (`marketplaceIds` obrigatório) e
  Pricing v0 **liberadas** nas duas contas (ACZ com PRICE_DISCOUNT/DEAL/COUPON ativos; SVL 0).
  Listings Items exige no path o **Merchant Token** (`A…`), que NÃO é o `oauth_tokens_amazon.seller_id`
  → coluna **`oauth_tokens_amazon.merchant_token`** (ACZ = `AKDVB4QOPSP1V`, informado pelo dono em
  07/out; **SVL ainda falta**). Com ele (v3): Listings LIBERADA na ACZ (498 anúncios; item `FBA-15825`
  com offers) — leitura; escrita de preço promocional (PATCH com `discounted_price`) usa o mesmo papel,
  ainda não testada. `oauth_tokens_amazon_ads` vazio = ADS da Amazon não conectado.
`/promocoes-shopee`, `/promocoes-ml` e `/flash-sale` só redirecionam (links antigos).
Antes: rota **`/promocoes-shopee`** (menu "Promoções Shopee", módulo ads; `?aba=minha|relampago&loja=`),
`/flash-sale` redirecionava para a aba Relâmpago.
- **"Atualizar da Shopee" (06/out/2026):** além da lista de promoções, relê os itens da promoção
  aberta e o **cadastro desses anúncios** (SKU/foto das variações) pela edge fn
  **`shopee-catalogo-itens`**, depois relê os itens. Antes, SKU alterado no Seller Center só aparecia
  depois do catálogo noturno (crons 38/39/141–146, 00h–01h45 BRT, só anúncios não lidos há 24 h),
  e a lista de itens ficava em cache até o F5 (`refetchOnMount: false`).
  **09/out/2026 — produto NOVO:** o botão só relia os anúncios que JÁ estavam na promoção; anúncio
  cadastrado hoje não entrava no espelho e não aparecia no "Adicionar produtos". `shopee-catalogo-itens`
  **v2** `?modulo=recentes&shop_id=&dias=3` lista na Shopee (`get_item_list` por `update_time`,
  NORMAL/UNLIST) o que foi criado/alterado nos últimos N dias e devolve só o que o espelho não tem ou
  tem mais velho; o front relê esses (`sincronizarRecentesShopee` em `promocoes/comum.tsx`). Roda
  sozinho ao abrir o "Adicionar produtos" (cache 10 min) e junto do "Atualizar da Shopee".
  **09/out/2026 — SKU sem custo:** produto cadastrado no Tiny durante o dia só chegava ao cadastro
  na sincronização das 05h (cron 19) e a composição do kit às 07h30 (cron 11) — até lá a promoção
  mostrava CMV/comissão/MC vazios (caso dos kits Bumi Mix 16458–16475, todos 16454 × n). Agora
  `useCustoTinyAutomatico` (`promocoes/comum.tsx`, nas 3 telas: Minha Promoção, Adicionar produtos
  e busca da Relâmpago) pega os SKUs sem CMV, roda a listagem do Tiny se algum nem existe em
  `produtos` (`tiny-sync-produtos?modulo=produtos`, no máx. 1×/10 min, ~9 s) + `detalhar&sku=` de
  cada um (custo e `produto_kits`) e recalcula a margem. Cada SKU é tentado 1× por sessão; o que
  continua sem custo é custo que falta no PRÓPRIO Tiny (a tela avisa).
- **"Adicionar produtos" busca por ID do Item (06/out/2026):** `shopee_anuncios_busca` aceita o
  `item_id` exato; no diálogo, digitar um ID (9+ dígitos) relê ESSE anúncio na Shopee
  (`shopee-catalogo-itens`) antes de listar — anúncio renomeado ou com SKU trocado aparece na hora
  (nome/SKU/preço cheio do diálogo vêm do espelho). Se o ID está em outra campanha e "Só produtos
  sem nenhuma campanha" está ligado, o diálogo avisa em vez de só sumir com ele.
- **Ordenar (06/out/2026):** "Mais vendidos" (vendas 30d, soma das variações — padrão) ou
  "Últimos adicionados". A `get_discount` **não informa quando o item entrou** no desconto, então
  a tela chama a RPC **`promo_itens_vistos(shop, discount, itens)`** a cada leitura: grava a 1ª vez
  que cada item/variação apareceu (`shopee_desconto_item_visto`, só via RPC) e apaga o que saiu
  (re-inclusão conta como nova). Como a tela relê logo após "Adicionar produtos", o horário é
  ~exato; incluído pelo Seller Center = hora da 1ª abertura seguinte. `inicial` = já estava na 1ª
  leitura do desconto (data real desconhecida) → vai para o fim, na ordem da Shopee.
- **Clonar para a Relâmpago (07/out/2026, pedido do dono):** botão ⚡ na 1ª linha de cada
  anúncio da Minha Promoção (só promoção em andamento/próxima) grava **todas as variações** do
  anúncio em `flashsale_programacao` (upsert por shop+item+model, `ativo=true`):
  `preco_promo` = `tetoRelampago(preço promo daqui, menor_preco_7d)` (o maior que a Shopee deve
  aceitar), `preco_original` = o preço promo daqui (base da proteção ≥/50% do `programar`) e
  `estoque_promo` = **1000** (teto do CHECK). A `shopee-flashsale` manda 1000 e, na recusa
  1400101726, reenvia com o saldo real do anúncio (`corrigirItem`). Confirma antes se alguma
  variação fica com MC negativa. Entra na relâmpago de amanhã pelo cron das 18h (se a automação
  da loja estiver ligada) ou pelo "Programar amanhã agora". Selo ⚡ R$ x na linha = já programado.
  ⚠ A `shopee-flashsale` no ar é a **v8** (deploy 20), não v3: `programar` não usa
  `flashsale_config.max_itens_bloco` (1 sale/dia, até 50 itens, completa a existente) e o
  "já está" é por `item_id` inteiro.
- **Relâmpago em dias alternados (12/out/2026) — `shopee-flashsale` v9 (deploy 22; fonte agora em
  `supabase/functions/shopee-flashsale/`):** o clone pelo ⚡ grava `estoque_promo = 1000`; a Shopee
  recusa (1400101726) e a v8 reenviava o estoque **inteiro** do anúncio. A relâmpago do dia ficava
  com tudo reservado (conferido: Bumi Mix 4 kg com `campaign_stock` 999 de 999) e a do dia seguinte
  — montada às 18h07 com a de hoje ainda no ar — era recusada: o produto entrava dia sim, dia não.
  v9: o reenvio manda **metade do estoque livre** = `stock_info_v2.seller_stock` (total do vendedor)
  menos o `campaign_stock` das OUTRAS relâmpagos ativas/programadas (`lerReservas`, lido só quando
  há reenvio; variação com `status` 0 na promoção não reserva). Livre < 1 → problema "estoque todo
  reservado pela relampago em andamento". **Armadilha:** com o anúncio numa relâmpago em andamento,
  `total_available_stock` passa a ser o estoque DA CAMPANHA (ex.: 10), não o total (47) — por isso o
  espelho `shopee_anuncios_variacao.estoque` também cai nesses dias. `?modulo=modelos` mostra os três
  números (`estoque`, `estoque_vendedor`, `reservado_futuro`). Os 9 itens Bumi Mix da SVL ficaram com
  `estoque_promo` ≈ 1/3 do estoque (300/150/100/80/60). O reenvio novo só roda de verdade no cron das
  18h07 — conferir `flashsale_criadas.detalhe.acoes` (`ler-reservas`, `add-retry`) do dia seguinte.
- **Minha Promoção** = módulo **`v2.discount`** da Open API. Edge fn **`shopee-promocoes`**
  (verify_jwt + exige JWT `authenticated`/service role — chave publicável e o Bearer anon dos
  crons dão 401): `list` / `detalhe` / `item-promo` (leitura) e, com `confirmar=1`,
  `atualizar-itens` (update_discount_item: preço promo + purchase_limit no desconto EM ANDAMENTO,
  sem recriar), `add-itens`, `remover-item`, `editar` (em andamento só o fim), `criar`, `encerrar`.
  Front: `src/components/promocoes/MinhaPromocao.tsx` — edição local → prévia "de → para" + MC →
  aplicar. **Write ainda não testado ao vivo.**
- **RPC `promo_mc_base(shop_id, skus[])`**: igual à `flashsale_mc_base` (CMV kit-aware,
  comissão/imposto mediana 60d mono-SKU) + `menor_preco_7d` (menor `subtotal_produto/quantidade`
  vendido em 7 d, por `coalesce(sku_filho, sku_pai)`) + `vendas_30d`. ~3 s.
  **Fix 02/out/2026 (as DUAS RPCs):** `imp_pct`/`com_pct` eram medidos sobre `venda_bruta` (preço
  cheio inflado, ~30–40% acima), mas o imposto incide sobre `venda` e o front aplica o % sobre o
  preço promo → imposto subestimado (ACZ 7,1% × real 10%; SVL 4,1% × real 7,5%) e **MC da tela de
  promoção mais alta que a do Pedidos Integrados**. Base agora = `venda`. Validado: 16246 a
  R$68,03 → tela R$8,12 × pedido real R$8,13. **Percentual de pedido sempre sobre `venda`.**
- **RPC `shopee_anuncios_busca(shop_id, busca, ordem 'vendas'|'recentes', offset, limit)`**:
  `shopee_anuncios.vendas` é SEMPRE nulo no espelho — vendas 30d vêm dos nossos pedidos por
  `sku_pai` (casa 614/617).
- **Comissão Shopee com vigência — `shopee_tarifa`** (+ `shopee_tarifa_vigente(dia)`, padrão
  AMANHÃ; `shopee_comissao(preco, dia)`). Validada nos pedidos (60 d, mono-unidade): <R$80 =
  **20% + fixo por UNIDADE** (2 un = 2× fixo); 80–99,99 = 14% + 16; 100–199,99 = 14% + 20;
  200+ = 14% + 26. **01/10/2026: fixo <R$80 de R$4,00 → R$4,50** (demais iguais). Degrau: R$79,99
  paga 20,50 e R$80 paga 27,20. As ESTIMATIVAS de MC (Minha Promoção + Relâmpago, `calcMc` em
  `promocoes/comum.tsx`) usam a tabela; imposto segue a % efetiva histórica. Pedidos reais (PI,
  Dashboard, DRE) usam a taxa do escrow e já refletem a mudança sozinhos. Nova mudança da
  Shopee = inserir linhas com a nova `vigencia_inicio` (não editar as antigas).
- **Adicionar a um desconto** (`promocoes/AdicionarAoDesconto.tsx`): `shopee-promocoes v3
  ?modulo=em-campanha` (get_item_promotion de todos os anúncios ativos, lotes de 50, orçamento
  24 s) → `shopee_anuncios_busca(..., p_excluir)` tira os que já estão em campanha; preço promo =
  cheio − desconto padrão; filtros de MC (<10, 10–15, 15–20, 20–25, >25%); `add-itens` em lotes de 50.
- **Promoção DIÁRIA (02/out/2026, dono escolheu "uma promoção nova por dia"):** botão "Repetir todo
  dia" no detalhe de um desconto (`promocoes/PromoDiaria.tsx`) grava em **`promo_recorrente`** o
  snapshot `itens` (formato do add_discount_item, preços/limite de AGORA), `hora_inicio` (BRT; padrão =
  1 min após o fim da promoção de origem), `dias_antecedencia` (3) e `primeiro_inicio` (fim da origem —
  não sobrepõe). `shopee-promocoes` **v4** `?modulo=recorrente-programar[&id=][&confirmar=1]` cria um
  desconto por dia ("nome dd/mm", janela 24 h − 1 min) até N dias à frente; idempotente por
  **`promo_recorrente_criadas`** (unique recorrente+dia) + nome existente na Shopee; recusa por item
  vai em `detalhe.falhas`. Único módulo que aceita o Bearer anon (cron **137**
  `promo-recorrente-programar`, `23 9,21 * * *`). Pausar/excluir no painel "Promoções diárias" não
  encerra as já criadas na Shopee. **Write ainda não testado ao vivo.**
  **v5 (03/out/2026) — produto adicionado depois:** os dias futuros são DESCONTOS SEPARADOS já
  criados com o snapshot; adicionar num deles só mexia nele. Agora `add-itens&propagar=1` (o
  "Adicionar produtos" sempre manda) acha a diária do desconto (origem ou `promo_recorrente_criadas`),
  mescla o que entrou no snapshot (`itens`/`n_itens`) e faz `add_discount_item` em cada dia
  programado que ainda NÃO começou (os já começados a Shopee não deixa). Botão "Sincronizar produtos"
  no painel = `recorrente-sincronizar&id=&fonte_discount_id=` (fonte = desconto de hoje) — prévia →
  confirma. **v6 (05/out):** PREÇO/LIMITE também propaga — "Revisar e aplicar" manda
  `atualizar-itens&propagar=1` e o sincronizar compara (`compararComSnapshot` → novos = add,
  alterados = `update_discount_item`). **REMOVER ainda NÃO propaga** (vale só naquele dia).
- **Mover anúncios para a diária, com limite de compra pelo peso (07/dez/2026, pedido do dono: todas as areias na promoção diária e pedido de até 30 kg).** Botão "Mover anúncios para cá" em cada linha do painel Promoções diárias (`MoverParaDiaria.tsx`; regras puras em `moverDiaria.ts`, teste `node --experimental-strip-types scripts/teste-mover-diaria.mjs`). Sem função nova: lê `list` + `detalhe` das promoções comuns (em andamento e programadas) e do dia de HOJE da diária; para cada anúncio marcado tira opção por opção (`remover-item`) e põe no dia de hoje com o mesmo preço (`add-itens&propagar=1`, lotes de 6; o servidor leva para a lista e os dias programados); recusa = volta para a promoção de antes. Quem já está na diária muda só o limite (`atualizar-itens&propagar=1`). **Limite = max(1, piso(30 kg ÷ opção mais pesada do anúncio))** — o `purchase_limit` da Shopee é do anúncio inteiro; peso = o MAIOR entre `produtos.peso_bruto` e o peso do nome, kit = soma da composição, sem peso = 1; editável na linha. Marcados de início: areia com venda em 30 dias (`promo_mc_base`). Diárias em 07/dez: Ottz "Bumi + Gatissímo" (12 anúncios, 10h01) e Bumi "Areias" (16, 02h01), todas com limite 1; 374 anúncios de areia fora delas (120 com venda, R$ 436 mil em 30 dias). Anúncio sem promoção hoje não entra (não há preço para levar). **Pendente:** o 23693136160 (Bumi) está na lista da diária como anúncio sem opções e é recusado a partir de 10/12; `recorrente-sincronizar` não conserta dia que ficou de fora por tempo (a lista já tem o item e a comparação dá "nada novo"). Não testado com login nem com escrita real.
- **"Preço e promoção" mostra só o DIA da repetição (30/nov/2026, pedido do dono):** na janela do Pedidos Integrados e na aba do
  anúncio (`PrecoPromocao.tsx`; regra em `promocoes/repeticao.ts`), os dias da mesma promoção diária viram UMA linha: a em andamento
  ou, se o produto não está na de hoje, a próxima. Aplicar = `atualizar-itens&propagar=1` (hoje + dias programados + lista de onde
  saem os novos). A linha confere na Shopee os outros dias e a lista: com outro preço ou sem o produto, avisa e oferece "Igualar ao
  preço de hoje" / "Pôr na repetição" (1ª chamada com `propagar=1`, o resto dia a dia, SÓ a variação). Isso é preciso porque o
  `recorrente-sincronizar` compara com a LISTA: dia que a Shopee recusou fica para trás depois que a lista já mudou. Testado com a
  Shopee simulada; "Igualar" e "Pôr na repetição" ainda sem uso real.
- **Limite de compra pelo peso (29/dez/2026, pedido do dono):** 44 pedidos acima do peso levaram 2+ kits no preço promocional porque o limite não segurou ("Adicionar produtos" mandava `purchase_limit: 0`). Agora `limitesPeloPeso` (`promocoes/limitePeso.ts`) = piso(30 kg ÷ opção mais pesada do ANÚNCIO); areia sem peso = 1; tudo abaixo de 1 kg = sem limite. Só no `AdicionarAoDesconto`: o envio de anúncio (`PromocaoNoEnvio`, `EnvioLote`) e os cadastros da Relâmpago ainda entram com 0. Na Relâmpago a função usa o limite da PRIMEIRA linha do anúncio: manter igual em todas. Programação dos 17 anúncios corrigida (antes em `debug_fulfillment` modulo `limite-relampago`).
- **Teto da relâmpago** (`tetoRelampago` em `promocoes/comum.tsx`): `get_item_criteria` da loja =
  `min_discount 1`, `need_lowest_price false`, mas o erro **10014** (acima do menor preço de 7 dias)
  existe e a API não expõe esse piso → teto = min(1% abaixo do preço atual, menor preço vendido
  em 7 d). Estimativa; recusa continua traduzida no histórico.

## 5.9.2 Compras — de-para do fornecedor e estoque no Tiny (01/out/2026)

- **Problema:** fornecedor fatura em FARDO/CAIXA com a descrição DELE (Santa Lucia
  "FARINHA DE MAND. FINA CRUA (4X5) 20 KG" FD; Alfapet "... 5X4KG" 340 FD = 1.700 un do 14758).
  O Tiny às vezes nem vincula o produto (`compras_nf_itens.sku` nulo) e, quando vincula, a qtd
  vem em fardos — lançar o estoque pela NF no Tiny entra errado.
- **`compras_depara_fornecedor`**: (fornecedor_id do Tiny | CNPJ) + `descricao_norm`
  (`compras_norm_desc` = espaços colapsados, trim, MAIÚSCULAS — o front usa a MESMA regra em
  `src/lib/comprasDepara.ts`) → nosso `sku` + `fator` (un do SKU por 1 un da NF). Aprendido no
  recebimento por XML (coluna "Un. por FD/CX" + "lembrar", padrão ligado) nas duas telas
  (`EntradaNfXml`, `NovaEntradaNf`). Pré-carregados: Alfapet ×5 (4 itens) e Santa Lucia
  (4X2)→15984 ×2, (4X3)→15984 ×3. **Faltam** os MYA da Santa Lucia (SKU a confirmar).
- **`view_compras_conciliacao_itens`** converte a NF pelo de-para e SOMA linhas da NF que viram o
  mesmo SKU (antes o FULL JOIN duplicava a qtd da OC em 4 NFs). Baseline: fora dessas 4,
  idêntica ao centavo.
- **Estoque no Tiny = o APP lança, MANUAL** (decisão do dono): edge fn **`compras-estoque`**
  (verify_jwt + exige JWT de usuário) `preview`/`lancar&confirmar=1` → POST /estoque tipo **E** no
  depósito **Geral 604130012** com o **conferido** (`qtd_recebida`, já em unidades), preço = preço
  da OC; kit explodido; linha de OC do Tiny sem produto (`tiny_produto_id<=0`, ex. "[Fardo com 5]")
  fica FORA (aviso) — exceto item `so_na_nf` (criado por `compras_aplicar_nf`, id negativo, é produto de verdade; v2). O de-para também vale no diálogo "Aplicar NF à conferência" (XML e NF do Tiny). Ledger **`compras_estoque_lancamentos`** → relança só o delta; nunca
  estorna. Token Tiny `conta='ottz'`. Botão "Lançar estoque no Tiny" no cabeçalho da OC
  (`LancarEstoqueTiny.tsx`); `compras_ordens.estoque_lancado_em/_por`. **A equipe não deve mais
  lançar estoque pela NF no Tiny** (dobra).
  **v4 (02/out/2026) — SEM conferência liberado (dono):** `&base=nf` usa `coalesce(qtd_nf,
  quantidade)` (OC "NF · app" já está em unidades; OC do Tiny sem NF = qtd pedida, com aviso). O
  diálogo abre direto em "Pela NF" quando nada foi conferido. Ledger grava `lancado_por` + `base`
  (`conferido|nf`); a observação no Tiny leva o nome. O delta vale entre bases (lançar pela NF e
  depois conferir não duplica; conferido MENOR que o lançado só avisa, não estorna).
- **Selos E / C no card do kanban:** E = `compras_ordens.estoque_lancado_em` (só com lançamento
  sem erro); C = `contas_lancadas_em/_por` — gravado pelo `ContasDaNf` ao lançar (nome do
  usuário) ou ao detectar que todas as parcelas já existem no Tiny ("já existiam no Tiny";
  backfill de 02/out marcou 10 OCs por NF casada + `contas_pagar`).
- **Formação de custo (02/out/2026, `FormacaoCusto.tsx`, botão na OC):** o lançamento de estoque
  **NÃO** muda custo no Tiny (nem `precoCusto` nem `precoCustoMedio` — medido) e o app copia
  `precos.precoCusto` do Tiny no sync `tiny-sync-produtos?modulo=produtos` (cron 19, **05:00 BRT**).
  Por isso o custo é gravado NO TINY: `compras-estoque` **v5** `custo-preview` / `custo-aplicar`
  (cálculo no servidor): custo = (valor do SKU na NF + rateio de frete+IPI+ST+outras−desconto,
  por valor ou quantidade, resto do arredondamento no último) ÷ unidades — preço DESTA nota, não
  média. Gravação: `PUT /produtos/{id}` exige `sku`+`descricao` e é PUT — o app faz GET, **reenvia
  todos os campos** (`corpoProduto`) trocando só `precoCusto`, faz GET de novo e compara
  (`assinatura`); se outro campo mudou, **restaura automaticamente** e marca erro. (`PUT
  /produtos/{id}/preco` NÃO aceita custo.) **Pegadinha (v7):** o PUT exige
  `fornecedores[].padrao` não-nulo, mas o GET NÃO devolve `padrao` → 400 "Este valor não deve ser
  nulo". O app manda `padrao: true` no 1º fornecedor (todos os SKUs testados têm 1 só). Só tipo S (variação/kit fica de fora). Em seguida
  atualiza `produtos.custo` na hora. Tabelas `compras_custo_formacao` (extras por OC; `extras`
  jsonb reservado p/ créditos do lucro real) e `compras_custo_itens` (de→para, quem, erro).
  **v6:** despesa MANUAL por unidade por SKU (coluna "+ Despesa un." com motivo, ex. etiqueta
  R$0,40/un) — `&ajustes={"sku":{"valor_un":0.4,"motivo":"etiqueta"}}`, soma DEPOIS do rateio;
  salva em `compras_custo_formacao.ajustes` e `compras_custo_itens.ajuste_unit/_motivo`.
  `custo-teste&sku=` regrava o MESMO custo (diagnóstico). Vendas já feitas mantêm o CMV congelado
  — corrigir período com `/reprocessar-cmv`.
  **v8 (06/out/2026, pedido do dono) — preço da NF com desconto + custo manual.** Até a v7 o
  "Preço NF un." era o **preço da OC** (`compra_ordem_itens.preco × qtd`): a nota não entrava
  (ex.: OC #738, sílica 14,52 na OC × 22,50 na NF 008471; desconto R$ 337,50 e IPI R$ 856,26 da
  nota ignorados). Agora: (1) aplicar a NF grava o **valor líquido por item** em
  `compra_ordem_nf_qtd.valor/desconto` (XML: `vProd − vDesc` da linha; NF do Tiny: `vProd` — a API
  v3 do Tiny só tem `valorDesconto` no cabeçalho, nunca por item); (2) **`compras_nf_aplicada`**
  guarda o cabeçalho da nota (frete, IPI, ST, outras+seguro, `desconto_total`, `desconto_itens` =
  já abatido nas linhas). XML manda pelo `p_totais` da RPC `compras_aplicar_nf` (7º parâmetro,
  default null); NF do Tiny é lida pela formação (`GET /notas/{id}`) e gravada (`lido_em`). A
  "Nova entrada por NF" grava o preço líquido nos itens e o cabeçalho também; (3) a formação usa o
  valor da NF por item quando existe (`origem_preco` nf/oc/misto; linha aplicada antes da v8 =
  `valor` NULL → preço da OC + aviso "reaplique") e, sem formação salva, pré-preenche os extras com
  o cabeçalho (desconto = `desconto_total − desconto_itens`, rateado). Botão "usar os valores da NF".
  NF vinculada mas NÃO aplicada → aviso no topo (preço segue o da OC); (4) **custo manual** por SKU
  (`&manuais={"sku":{"custo":x,"motivo":".."}}`) substitui o calculado; grava
  `compras_custo_formacao.manuais` e `compras_custo_itens.custo_calculado/manual/manual_motivo/
  origem_preco`. Desconto do Tiny rateado por valor pode cair no item errado (ex.: desconto que era
  só da sílica) — aí o operador corrige com o custo manual.
  **v9 (26/nov/2026, pedido do dono) — PREÇO NF UNITÁRIO EDITÁVEL.** Caso NF 10821 (Panther Gold):
  15284 N1 Rosa veio a R$ 28,87 e o N1 Preto, igual, a R$ 18,02. A coluna "Preço NF un." da
  formação virou campo (vazio = preço da nota; digitado = borda azul + motivo; abaixo "digitado · NF
  R$ x"). `&precos={"sku":{"preco":18.02,"motivo":".."}}` substitui o preço ANTES do rateio (valor =
  preço × unidades) — IPI/frete/outras rateados por valor se redistribuem. Retorno ganha
  `preco_manual`, `preco_manual_motivo`, `preco_nf_original`; grava `compras_custo_formacao.precos`
  (migração `compras_custo_preco_editavel`, `docs/compras-custo-preco-editavel.sql`) e
  `compras_custo_itens.origem_preco = 'manual'`. Diferente do "Custo manual" (que substitui o custo
  FINAL e não mexe no rateio). Fonte da edge fn agora no repo: `supabase/functions/compras-estoque/`.
  Não conferido com login.

- **Contas a pagar da NF** (botão "Contas da NF" na OC, `ContasDaNf.tsx`): parcelas da NF do Tiny
  (`tiny-contas-pagar` **v7** `?modulo=nf-parcelas&nf_tiny_id=` → GET /notas/{id}.`parcelas`
  {dias, data, valor}) ou do XML (`cobr/dup` → `NfXml.duplicatas`, parse em `src/lib/nfe.ts`).
  Lança cada parcela com `modulo=criar` usando o histórico IGUAL ao do Tiny ("Ref. a NF nº N,
  FORNECEDOR (parcela i/N)"); antes, procura em `contas_pagar` (descrição `NF nº N` + CNPJ) e
  bloqueia parcela já lançada (pelo Tiny ou pelo app). Limite: o espelho `contas_pagar` atualiza
  a cada 15 min — conta lançada no Tiny nesse intervalo ainda não aparece.
  **Boleto no POST /contas-pagar (25/nov/2026, conciliação da NF 8492 da Vidotto):** o Tiny v3 **não
  tem campo de código de barras** na conta a pagar — mandar `codigoBarras`/`linhaDigitavel` não dá
  erro (ele ignora campo desconhecido, por isso teste de schema com campo extra não prova nada) e o
  GET volta sem eles. A linha digitável vai no **`historico`** (500 caracteres, é o que a equipe lê
  na tela) e o número da parcela em `numeroDocumento` ("8492-2"); manter o "NF nº N" no histórico
  porque é por ele que o app detecta duplicata. **`formaPagamento` é INT** (`5` = Boleto): mandar
  objeto `{id:5}` dá 400 "O tipo de dado 'stdClass' não é válido… do tipo 'int'" (nada é criado).
  **Não há PUT pelo banco:** o `pg_net` só faz GET/POST, então conta já lançada (ainda mais se
  estiver PAGA — o PUT pode mexer na baixa) se corrige na tela do Tiny. Anexar o PDF do boleto pelo
  Claude também não dá: o bucket `contas-pagar-docs` exige `authenticated` e não há service key à
  mão — o anexo é pela tela `/contas-pagar`.

## 5.9.2.1 Compras e Recebimento no visual novo (16/nov/2026, proposta aprovada pelo dono)

Proposta em https://claude.ai/artifact/Y3c4rZcWV7mKemu4645ny1. `/compras` abre no visual novo (`localStorage compras.visual`; "visual antigo" no topo e no menu ⋯ da ordem; a tela antiga inteira fica de reserva na `ProtecaoPacking`). Peças em `src/components/compras/ui/` (`defs.ts` = etapas e próximo passo, `pecas.tsx`, `QuadroNovo`, `NotasEntrada`, `OrdemNova`, `Apontamentos`); a lógica e os diálogos de sempre (nota por XML, estoque, contas, custo, conciliação) seguem na rota.
- **Quadro:** faixa "Pede ação" (atrasadas do fornecedor, chegaram e falta conferir, divergência, recebidas que falta fechar, notas sem ordem) + lista por etapa (Chegou em andamento · Aguardando · Recebidas falta fechar · Orçamentos · Fechadas recolhidas). Cada ordem tem a **linha do tempo de 6 passos com a data de cada um** (Pedido → Nota → Conferir → Estoque → Contas → Custo) e um botão de próximo passo. "Falta fechar" = concluída nos últimos 60 dias sem estoque, contas ou custo; **"Já fiz no Tiny"** fecha o passo sem lançar nada (grava `*_em` e "<nome> (feito no Tiny)"). "Chegou" põe a ordem em conferência e grava `conferencia_iniciada_em/_por` (a 1ª contagem também).
- **Notas de entrada (aba):** espelho das notas de entrada do Tiny (`view_compras_notas_entrada`), sem as ~19 mil de frete da Shopee/ML, transportadora e retorno do Full (`ignorar = true`), que ficam na lista "Ocultas" (com "É compra: mostrar"). Filtros Todas / Sem ordem / Ligadas / Não é compra, período e busca; a linha abre itens, CNPJ e chave; "Ligar a uma ordem" (manual), "Dar entrada pelo XML" e "Não é compra" (`nao_compra_em/_por` + `ignorar`). A entrada criada pelo app (tiny_id negativo) passa a aparecer ligada à nota do Tiny.
  **Destino e etapas por nota (07/dez/2026, pedido do dono: "identificadores para marcar se o estoque já foi lançado, se as contas foram lançadas e etc."; caso real: NFs 990/991 da Milhão já tinham entrado como matéria-prima em 04/12 — 15 big bags de FECOMIX — e a aba mostrava "sem ordem"):** cada nota tem **Destino** (ordem de compra · **matéria-prima** · não é compra · sem destino) e **Etapas** Recebido · Estoque · Contas · Custo (✓ feito · ● pendente · — não se aplica). Fonte: **`view_compras_nota_controle`** (security_invoker; uma linha por nota da aba, Tiny + só na Receita, chave `chave_ref` = chave de acesso ou `tiny:<id>`, filtrar por `dia`): entradas de `producao_entrada` pela chave ou número+CNPJ (`mp_bags/kg/valor/custo_kg/recebido_em/insumos`), parcelas do `contas_pagar` casadas pelo número da NF na descrição + CNPJ (mesma regra da `view_cp_parcela_origem`, ~100 ms para 90 dias; em 07/dez casam 19 de 109 notas) e as marcações manuais da tabela nova **`compras_nota_controle`** (`estoque_lancado_em/_por`, `contas_lancadas_em/_por`; RLS authenticated). Ordem ligada: etapas da própria ordem (conferência, `estoque_lancado_em`, contas, `custo_em`; "fechada" pelo `grupoDe` = "—"). Matéria-prima: estoque "não se aplica" (fica na Produção), custo = custo/kg da entrada. Sem destino: estoque e contas marcáveis à mão ("Já lancei…"). Filtros Todas · **Pendências** · Sem destino · Ordem de compra · Matéria-prima · Não é compra; cartões "Sem destino" e "Etapas em aberto". **"Dar entrada como matéria-prima"** abre a `EntradaPorNf` da Produção já com a nota (prop `inicial`: NF do Tiny, ou XML completo da Receita pelo emissor). `view_compras_notas_entrada` ganhou `materia_prima` no fim e o contador "sem ordem" do Quadro deixou de contar essas notas (32 → 30 em 30 dias). Migração `compras_notas_controle`, SQL + rollback em `docs/compras-notas-controle.sql`. Testado no banco como usuário galpão (transação desfeita); tela não conferida com login. Plano do processo inteiro (da necessidade ao pagamento, 11 etapas, 3 portões, fases) publicado como página para o dono.
- **Dentro da ordem:** cabeçalho fixo com a linha do tempo (data, hora e quem), contagem na unidade em que a carga chega (fardo/caixa, pelo encaixotamento do item ou do modelo do SKU) com conversão, **bipe por código de barras** (EAN ou SKU; soma 1 fardo/caixa), filtro Faltam / Todos / Com diferença, "Embalagem" abre o cartão antigo do item (pallet, modelo), lateral com próximos passos, nota, **Observações e apontamentos** (`compras_apontamentos`: texto, etapa, autor, fotos em `fulfillment-docs/compras/<ordem>/`; a observação única antiga aparece como "observação anterior") e histórico do fornecedor (prazo real, entregas no prazo, divergências — calculado das ordens do quadro).
  **Folha de conferência em papel (07/dez/2026, pedido do dono: "folha de PDF para conferência, para o conferente ter uma folha em papel para fazer anotações"):** botão "Folha de conferência" ao lado do bipe e no menu ⋯ da ordem → `folhaConferenciaHtml` (`src/components/compras/ui/folhaConferenciaHtml.ts`, só HTML, roda no Node para conferir) aberta numa aba e impressa (`escreverEImprimir`). A4 retrato em preto e branco: ordem, fornecedor, nota, pedido/previsão e hora da impressão; quadro "Chegada" (data, chegou/saiu às, transportadora, placa, volumes na nota, pallets, conferentes); checklist "Antes de guardar" (o do RESP-02: pallets, volumes × nota/CT-e, avaria, ressalva na FRENTE + fotos, stretch, contagem lançada no sistema); itens por nome com foto, SKU/EAN, "chega em" (Fd/Cx N, pelo encaixotamento do item ou do modelo do SKU), **esperado** pela nota quando aplicada (senão o pedido) em fardos/caixas + unidades, "pedido X un" quando difere, selo "só na nota", e colunas em branco Fd/Cx contados · Un. soltas · Total un. · Avaria · OK; total; ocorrências (5 linhas) e assinaturas (conferente, motorista, data/hora do fim). Sem banco: usa o que a tela já carregou. Conferida em PDF com a NF-50762 (Alfapet): 1 página.
- Banco: migração `compras_reforma_01_datas_apontamentos_notas` (resumo + rollback em `docs/compras-reforma.sql`). Custo: data = `compras_custo_formacao.aplicado_em` ou `custo_ok_em`.
- **Fica para depois (pede OK do dono):** aba "O que comprar" (sugestão do agente → criar ordem no Tiny) e "Nova previsão" de entrega gravando no Tiny. **Não conferido com login.**

**Quadro antigo estilo Trello (16/dez/2026, pedido do dono):** o kanban do visual antigo (`QuadroCompras` em `routes/compras.tsx`) lê `view_compras_quadro` (a mesma do novo) e tem 6 colunas: Orçamento · Aguardando · Conferência · Divergência · **Recebida** (conferida, estoque/contas/custo em aberto, até 60 dias = `grupoDe` "fechar") · **Concluída** (o resto, 30 por vez com "Mostrar mais"). Arrastar para Concluída com etapa em aberto pede confirmação e marca as etapas como "feito no Tiny" (`patchFeitoNoTiny`; nada vai ao Tiny). Cartão com etiquetas coloridas: Divergência na carga, OC ≠ NF, Atrasada N d, NF nº / Sem nota, Estoque lançado, Contas lançadas, Custo formado (e "Falta …" vazadas na Recebida), origem app; busca e filtro por etiqueta no topo.

## 5.9.2.2 Sugestão de compra pelo Claude → rascunho de ordem no app (17/nov/2026, pedido do dono)

Pedido: gerar a ordem de compra no Claude pela necessidade, ajustando cobertura, período de vendas etc.; aprovada na conversa, nasce no app e é editável. Decisões do dono: nasce como **rascunho no app** (só vai ao Tiny por um "Enviar ao Tiny" — AINDA NÃO FEITO); preço = **último preço pago** na ordem de compra do produto (sem compra anterior = custo do Tiny); a aba "O que comprar" dentro do app fica para depois. Migração `compras_sugestao_claude` (SQL + rollback em `docs/compras-sugestao-claude.sql`).

- **Como o Claude usa (conector do Supabase, `execute_sql`):**
  1. `select compra_sugestao_gerar('<fornecedor ou apelido>', p_cobertura_dias => 30, p_periodo_dias => 30, p_metodo => 'maior', p_somar_lead_time => true, p_crescimento_pct => 0, p_contar_fulls => true, p_contar_orcamento => false, p_filtro => null, p_por => '<quem pediu>');` → jsonb com `sugestao_id`, `itens` (uma linha por SKU com venda/dia do período e do histórico, galpão, reservado, Fulls, ordens aguardando, disponível, cobertura atual, alvo, necessidade, múltiplo, sugestão, preço e origem, valor, alerta), `total`, `pedido_minimo`/`abaixo_do_minimo`, `config_fornecedor` (prazo, múltiplo, frete, observações) e `ordens_abertas` do fornecedor. Cada chamada grava uma linha em **`compras_sugestoes`** (histórico; `p_gravar => false` só simula). `p_filtro` = parte do nome do produto ou SKU (ex.: `'Mya'` dentro da Santa Lucia).
  2. Mostrar ao dono, ajustar parâmetros/quantidades na conversa (gerar de novo quantas vezes precisar).
  3. Só com o OK explícito do dono: `select compra_sugestao_aprovar(<sugestao_id>, p_itens => '[{"sku":"15983","quantidade":2400,"preco":17.5}]'::jsonb, p_por => '<quem aprovou>', p_data_prevista => null, p_obs => null);` — `p_itens` nulo = os itens com sugestão > 0; um fornecedor por ordem. Cria `compras_ordens` com `tiny_id` negativo, `numero 'SUG-<id>'`, `kanban_status 'orcamento'`, `categoria 'Sugestão de compra (app)'`, previsão = hoje + prazo do fornecedor, e os itens com `tiny_produto_id` = `produtos.id_tiny`. `compra_sugestao_descartar(id)` descarta.
- **A conta** (`compra_sugestao_calcular`, evolução da `sugestao_compra` v2, que segue no ar para o agente antigo e dá o MESMO resultado com 30/30/'maior'): venda/dia = período escolhido (7–180 d, pedidos do Tiny com kit aberto) ou, no método `'maior'`, o maior entre ele e o histórico de 90 d sem ruptura; × (1 + crescimento %); alvo = venda/dia × (cobertura + prazo do fornecedor, se `somar_lead_time`); disponível = galpão (negativo = 0) − reservado + Fulls (opcional) + ordens aguardando (+ orçamentos, opcional); sugestão arredondada para cima no múltiplo de compra. SKU sem preço entra com valor 0 e alerta; estoque não sincronizado = sugestão 0 e alerta. Alertas: ruptura provável, preço da última OC ≠ custo do Tiny em mais de 30%, orçamento aberto não descontado, estoque lido há mais de 36 h, saldo negativo sem reserva.
- **No app:** o rascunho aparece no quadro de `/compras` em Orçamentos como "Sugestão N · rascunho · só no app" e abre em **`RascunhoCompra.tsx`** (`src/components/compras/ui/`): edita quantidade, preço, inclui/tira produto, previsão e observações (total regravado na ordem), mostra ao lado o que a sugestão calculou e os parâmetros; **"Já lancei no Tiny"** e **"Descartar"** tiram o rascunho do quadro (exclusão lógica) — o primeiro evita a ordem duplicada quando a OC digitada no Tiny chegar pelo sync. `ehSugestao`/`rotuloOrdem` em `defs.ts`. O rascunho conta como `oc_orcamento` na `view_cobertura_fornecedor` (não desconta da necessidade, salvo `p_contar_orcamento`).
- **Pendências achadas no levantamento:** prazo de entrega só cadastrado para Alfapet (5 d) e PlastPet (14 d) — os outros usam 15 d padrão (Santa Lucia inclusive); Petlook (67 SKUs com venda) sem configuração nenhuma; 15983 (Mya Cat 4 kg) com múltiplo 1 apesar de o fornecedor só vender em fardo; OC 749 (Santa Lucia, 21/10) está "concluída" com 0 recebido e por isso NÃO conta como a caminho. **Falta:** "Enviar ao Tiny" (criar a OC pela API e trocar o id negativo pelo do Tiny), aba "O que comprar" no app, atualizar a skill `agente-compras` para usar estas funções. Testado no banco com transação desfeita (Mya Cat: 2 itens, R$ 75.150). Tela não conferida com login.

- **Rascunho que virou pedido (26/nov/2026, pedido do dono):** o rascunho ganhou **"Chegou no galpão"** (kanban `conferencia` + `conferencia_iniciada_em/_por`) e **"Pedido feito"** (kanban `aguardando`): deixa de ser orçamento, sai do `RascunhoCompra` e passa a abrir na tela da ordem de sempre (vincular a NF pelo `ConciliacaoNf`, aplicar à conferência, contar, estoque, contas, custo); continua só no app (tiny_id negativo, sem ordem no Tiny). Caso real: a NF 017036 da Santa Lucia (25/11, R$ 64.554,50) foi casada pelo cron (`auto_sku`) com a OC **749** — antiga e já concluída — porque o rascunho SUG-2, a compra de verdade, era `orcamento` e a conciliação automática pula orçamento; corrigido à mão (SUG-2 em conferência, NF ligada a ele como `manual`). Por isso o `ConciliacaoNf` passou a listar para vincular também as NFs do mesmo fornecedor (15 dias) que o sistema casou SOZINHO com outra ordem (`match_metodo auto*`), com o aviso "casada pelo sistema com a ordem X"; se a NF já foi APLICADA lá, o botão trava (desvincular na outra ordem primeiro). Pendente: a conciliação automática do `compras-sync` não deveria casar NF nova com ordem já concluída que já tem NF.
- **Imprimir PDF da ordem de compra (18/nov/2026, pedido do dono):** botão **"Imprimir PDF"** no rascunho (`RascunhoCompra.tsx`) e no menu "⋯" de dentro da ordem (`OrdemNova.tsx`) → `imprimirOrdemCompra(tinyId)` (`src/components/compras/ui/ordemCompraPdf.ts`) abre uma aba e manda imprimir (Salvar como PDF). Layout = o **"Modelo de Documento Bumi"** da skill `agente-compras` (`scripts/ordem_compra_bumi.py`), refeito em HTML em `ordemCompraHtml.ts` (sem imports; roda no Node para conferir): faixa ondulada verde/azul (SVG trocoide), logo oficial `public/logos/logotipo-bumi.png`, título coral Anton, blocos creme, faixa de condições, tabela com cabeçalho preto e foto (`produtos.foto_capa`; falhou = "sem foto"), totais e assinaturas, rodapé com página (`@page` margin boxes). Dados: ordem + `compra_ordem_itens` (sem os `so_na_nf`); fornecedor = `compras_nf_entrada.raw->cliente` mais recente do `fornecedor_id` (CNPJ, IE, endereço, fone; sem nota = só a razão); comprador fixo (`COMPRADOR_PADRAO`, os mesmos dados da skill). OC do Tiny sai "Nº OC-<numero>"; rascunho sai "Proposta SUG-N". Pagamento "A combinar" (a ordem não guarda condição); frete = `compras_config_fornecedor.frete_regra` (se "a confirmar" → "A combinar"); previsão = `data_prevista`. "N fardos de M un" só quando o item tem `emb_unidades` (rascunhos não têm). Sem bloco de observações (regra da skill). Conferido com a SUG-2 renderizada no Node + Edge; **não conferido com login**.

## 5.9.2.3 Compras e recebimento como UM processo (21/dez/2026, proposta aprovada pelo dono)

Proposta em https://claude.ai/artifact/VJZgszq9CPRtVrThYufchd. Decisões do dono: tela de entrada = **Fila do que fazer**, com **Por fornecedor** como segunda aba e a **Esteira** como layout reserva; pedido nasce **só no app** (PDF ao fornecedor, o Tiny não recebe ordem de compra); nota sem pedido entra na fila sozinha; **matéria-prima na mesma ficha**; o que não veio é decidido ao fechar. **Regra do dono: a NOTA vale mais que o pedido** para a conferência e para tudo depois dela (estoque, contas, custo).
- **Sem DDL.** Uma compra = uma ordem de `compras_ordens` (a "ficha"); as 7 etapas (precisa comprar · pedido · nota · conferência · estoque · contas a pagar · custo) são calculadas pelos fatos já gravados.
- **`src/components/compras/processo/dados.ts`** (`montarLinhas`, função pura; `useProcessoCompras`): junta (1) a falta por fornecedor do Abastecimento (`abast_relatorio_atual().comprar`, com as ordens abertas de cada fornecedor), (2) as ordens do quadro (`view_compras_quadro`), (3) as notas ligadas a elas (`view_compras_notas_entrada` + `nfe_recebidas` por `ordem_tiny_id`) e (4) as notas de fornecedor dos últimos 45 dias sem compra (Tiny + só na Receita; fora as que já entraram como matéria-prima). Grupos: Precisa comprar · Pedido para enviar · A caminho · Nota chegou sem pedido · No galpão · Recebida, falta fechar. Cada linha tem frase, 7 bolinhas e UM botão de próximo passo.
  - "Tem nota" aqui é nota de verdade: `nf_numero`, entrada `NF-…` ou nota ligada. O `tem_nf` da `view_compras_quadro` é verdadeiro para toda ordem criada no app e NÃO serve.
  - Rascunho (orçamento) que já tem nota ligada vai para "A caminho" com "Chegou" (a nota prova que o pedido foi feito). Caso real de 21/12: SUG-15 da Santa Lucia, ainda orçamento, com a NF 17238 (R$ 72,5 mil) ligada.
  - Fornecedor com rascunho aberto não repete em "Precisa comprar": a falta de hoje aparece na linha do rascunho. Fornecedor casado pelo número da ordem que o Abastecimento informa e, na falta, pelo nome (`mesmoForn`: palavras do nome menor contidas no maior).
  - Nota sem compra: uma linha por fornecedor quando há nota de R$ 500 ou mais (ou R$ 1.000 somados); as miúdas viram só um contador. Se o fornecedor tem pedido aberto sem nota, o botão é "Ligar ao pedido" (grava `ordem_tiny_id`; rascunho vira "aguardando"); senão "Dar destino" abre Notas de entrada já buscando a nota.
  - A mesma nota em duas compras do mesmo fornecedor é avisada na linha (ex.: NF 50819 da Alfapet em NF-50819 e SUG-13).
  - Valor da linha = o da nota quando há nota; senão o do pedido. Valores só para administrador/financeiro.
- **`ProcessoCompras.tsx`**: as três visões sobre as mesmas linhas; filtro por papel (Tudo · Comprar · Receber · Fechar, `localStorage compras.papel`), busca, "Atualizar" e "Dar entrada por nota". Abas da rota: Fila do que fazer · Por fornecedor · Esteira · Notas de entrada · Notas de serviço (`localStorage compras.aba`). O quadro em colunas de arrastar (`QuadroNovo`/`QuadroKanban`) saiu das abas; continua no "visual antigo".
- **`MontarPedido.tsx`** ("Montar pedido" em Precisa comprar): produtos e quantidades do Abastecimento, editáveis → grava `compras_sugestoes` (origem `abastecimento`, com o sugerido por produto) e chama `compra_sugestao_aprovar` → rascunho `SUG-n` só no app, aberto no `RascunhoCompra`.
- **Dentro da compra (`OrdemNova`)**: caixa **Próximo passo** (uma ação por etapa); aviso e painel da nota ACIMA dos itens enquanto a nota não foi aplicada; itens com duas visões: **Pedido × nota × recebido** (tabela com Sugerido · Pedido · Nota · Recebido · Situação, a Nota em destaque; padrão fora da conferência) e **Contar a carga** (a contagem de sempre); caixa **Ficou para trás** (estava no pedido e não veio) com "Esperar outra nota" = cria a compra `<numero>-S` em "aguardando" só com o saldo; **matéria-prima**: a etapa de estoque abre a `EntradaPorNf` da Produção com a nota ligada e, ao fechar, pergunta se marca a etapa como feita. A trilha ganhou a etapa "Precisa comprar" quando a compra nasceu de sugestão.
- **Conferido:** tipos (tsc) e a montagem da fila com as compras reais de 21/12 (36 linhas, ensaio fora do app). **Não conferido com login**: as telas, "Montar pedido", "Ligar ao pedido" e "Esperar outra nota" nunca gravaram de verdade.
- **Fica para depois:** conferência própria para celular (Bateu de um toque em tela cheia, foto do problema na linha), nota sem pedido abrir a compra sem passar por Notas de entrada, previsão de entrega editável na compra, "Precisa comprar" de matéria-prima (hoje só mercadoria), e tirar o botão "Comprar" duplicado do Abastecimento.
- **Notas de entrada: empresa e contas da nota (21/dez, pedido do dono):** coluna **Para** (ACZ ou SVL: `nfe_recebidas.empresa`; nota que só veio pelo Tiny = ACZ, marcada "·Tiny" porque o Tiny lido é o da ACZ e a Receita não confirmou) com filtro ACZ / SVL; coluna **Contas a pagar** (parcelas casadas pelo número da NF + CNPJ, do `view_compras_nota_controle`: quantas, valor, em aberto e próximo vencimento; "sem conta lançada" em âmbar). Na nota aberta, quadro **Contas desta nota**: à esquerda as parcelas do contas a pagar (`view_cp_parcela_origem` por `nf_num` + `cnpj`: vencimento, valor, paga / em aberto / vencida) e à direita as parcelas que a própria nota traz (duplicatas do XML completo guardado pelo emissor; nota só do Tiny = botão que lê `tiny-contas-pagar?modulo=nf-parcelas`), com o aviso quando não batem ou quando a nota tem parcelas e nada foi lançado. Só leitura: lançar continua pela compra (Contas da NF).
- **A nota manda também no estoque e no produto (21/dez, relato do dono com a NF 17238 da Santa Lucia):** a nota estava só LIGADA à compra (`nfe_recebidas.ordem_tiny_id`), não APLICADA (`compra_ordem_nf_qtd` / `qtd_nf`), então a conferência e o estoque seguiam a quantidade do pedido (800 "unidades" que eram 800 fardos de 5). Agora: (1) abrir uma compra com nota ligada e não aplicada abre sozinho o diálogo **Aplicar a nota à compra** (`EntradaNfXml`, prop nova `xmlPronto`): usa o XML completo que o emissor guardou da Receita (`nfe-emissor?modulo=arquivo&tipo=xml&chave=`), senão a nota do espelho do Tiny, senão pede o arquivo; (2) cada linha da nota aceita **qualquer produto nosso** ("Outro produto nosso" + busca por SKU ou nome), não só os itens do pedido; linha sem produto bloqueia até escolher ou ignorar; código do fornecedor que já é SKU nosso entra sozinho; nota de uma linha para pedido de um produto só fica com o produto do pedido mesmo que o de-para salvo aponte outro (a Santa Lucia usa "FARINHA DE MAND. FINA CRUA (4X5) 20 KG" para a Bumi 15984 e para a Mya 15983); reaplicar a mesma nota substitui ("Rever produtos e quantidades da nota"); (3) **estoque**: com nota ligada e não aplicada o botão vira "Aplicar a nota antes do estoque"; sem nota aplicada o "sem conferência" fica bloqueado no `LancarEstoqueTiny` (`semNota`), só o contado pode entrar. **`compras-estoque` v10 (21/dez, publicada por commit fixo):** "tem nota" = nota aplicada (`qtd_nf`) ou compra criada pela própria nota (`NF-…`), não mais toda ordem do app; `lancar` com `base=nf` sem nota aplicada devolve 409; e o **custo da entrada** no Tiny (`precoUnitario`) passou a ser o **custo formado** da compra (`compras_custo_itens.custo_final`) > valor da nota por unidade (`compra_ordem_nf_qtd.valor ÷ qtd`) > preço do pedido, com `preco_origem` (custo | nota | pedido) no retorno e na tela. Antes ia sempre o preço do pedido (caso real: SUG-15, R$ 90,60 por "unidade" que era o preço do fardo; o certo é R$ 18,13). Para o estoque entrar com o custo certo, formar o custo ANTES de lançar o estoque. (4) rascunho com nota abre na tela da compra (não na do rascunho) e, aplicada a nota, passa a "aguardando"; compra criada pela própria nota (`NF-…`) já vale pela nota e não pede aplicação.
- **Contas da NF pelo sistema (21/dez, pedido do dono):** o diálogo `ContasDaNf` abre já com as parcelas da nota desta compra, lidas do **XML que o sistema guardou da Receita** (`nfe_recebidas` ligada à compra, ou a chave de uma nota do Tiny ligada que a Receita também entregou; `nfe-emissor?modulo=arquivo`), sem consultar o Tiny. Uma nota = carrega sozinha; várias = lista para escolher (as do sistema primeiro; nota só do Tiny segue lendo `nf-parcelas`; arquivo XML como último recurso). Nota sem duplicatas (à vista) vira uma parcela com o valor da nota, com vencimento editável, "+ parcela" e "tirar". O LANÇAMENTO continua criando a conta no contas a pagar do Tiny (`tiny-contas-pagar?modulo=criar`), porque o contas a pagar do sistema é o espelho de lá.
- **Busca única e ligação automática que não vale (21/dez, pedido do dono com a NF 11145 da Pet Factory):** o botão **"Buscar notas e pedidos"** é o mesmo na Fila e em Notas de entrada (`src/lib/comprasBuscar.ts`): pedidos do Tiny (`compras-sync?modulo=sync&dias=90`), notas de entrada do Tiny (`modulo=nf&dias=60`, janela pela EMISSÃO: nota lançada no Tiny com atraso tem emissão antiga; 29 de 93 notas de 90 dias entraram no Tiny 4+ dias depois da emissão) e a fila da Receita das empresas liberadas. Antes a Fila só lia o Tiny e a aba de notas lia 10 dias de notas do Tiny + Receita, sem pedidos. **A NF 11145 estava no sistema** (Receita desde 11/12, Tiny desde 21/12 00h42), mas a rotina `compras-sync` (v3.4 no ar, fonte fora do repositório) a ligou SOZINHA à ordem 746, de outubro, já recebida com a NF 10821: sumia de "sem compra". A rotina casa nota com qualquer ordem do fornecedor de 90 dias antes da emissão que não seja orçamento (inclusive concluída, excluída, arquivada ou que já tem nota), pula os rascunhos de sugestão (`orcamento`), e nota DESLIGADA à mão é casada de novo na rodada seguinte (só olha `ordem_tiny_id is null`). Contorno na tela, sem mexer na rotina: `ligacaoDuvidosa()` em `ui/defs.ts` = ligação `auto*` a uma ordem cujo `nf_numero` já cita OUTRA nota não vale; a nota volta a aparecer sem compra na Fila (com o aviso e "Ligar ao pedido" quando há rascunho do fornecedor) e em Notas de entrada como sem destino, com "É mesmo de <ordem>" para confirmar (vira `manual`). No banco a ligação automática fica como está (desligar seria refeito pela rotina). Em 21/dez caem na regra: 11145 → 746, 50601 → NF-50416 (Alfapet, R$ 26,8 mil) e 50417 → 745. **Rotina corrigida — `compras-sync` v3.5 (OK do dono em 21/dez, para a noite):** a fonte entrou no repositório (`supabase/functions/compras-sync/`; commit `67bcaa5` = a v3.4 que estava no ar, conferida por duas cópias independentes com o mesmo sha256 `2e93415d…`; serve de volta atrás). v3.5: não é candidata a ordem excluída, arquivada, que já tem OUTRA nota ou recebida / com estoque lançado antes da emissão da nota; rascunho de sugestão do app (orçamento com id negativo) é candidato, só por SKU (≥ 50%); casar só pelo fornecedor vale apenas para ordem em aberto; nota desligada à mão (`conciliado_por` de gente, sem ordem) não é recasada (a tela grava `app` quando não sabe quem desligou); a gravação só vale se a nota segue sem ordem; notas mais novas primeiro. Simulado em SQL com as notas de 60 dias: 11145 → SUG-7 (64% dos SKUs), 50601 → ordem 751 (100%), 50417 → ordem 714. **Publicação agendada para 21/dez 22h45** pela tarefa local `compras-sync-publicar` (só roda com o app do Claude aberto; fechado, roda na abertura seguinte e, se for horário comercial, se reagenda para a noite): publica por commit fixo (verify_jwt false, como era), solta as 3 ligações erradas, roda `modulo=nf` e confere; resultado em `debug_fulfillment` modulo `compras-sync-v35`. Conferir no dia seguinte. **Permissão sem login:** `compras_aplicar_nf`, `compras_remover_nf` e `compras_recalcular_nf` perdem o acesso de `anon`/`PUBLIC` pelo cron `compras-nf-sem-anon` (21/dez 22h37, se desagenda; resultado em `debug_fulfillment` modulo `compras-nf-sem-anon`).
- **Achado de segurança (correção agendada para 21/dez 22h37, ver acima):** `compras_aplicar_nf` tem permissão de execução para `anon` e `PUBLIC` (contra a regra do §8). Não corrigido ainda.

## 5.9.3 Fulfillment › Tarefas — contagem de inventário e organização (06/out/2026)

Pedido do dono: além dos envios, a aba Fulfillment ganhou a sub-aba **Tarefas**
(`?tab=tarefas`, `src/components/fulfillment/TarefasTab.tsx`) — quadro A fazer /
Fazendo / Feito, com responsável (`equipe_membros`), prazo (atrasada em vermelho)
e aviso no Discord (canal `fulfilment`, marcando o responsável) ao criar e ao
concluir.
- **Tipos:** `contagem` (lista de SKUs) · `organizacao` e `outro` (descrição +
  checklist jsonb).
- **Contagem:** produtos escolhidos por busca (nome/SKU) + filtros fornecedor /
  marca / categoria / "só com saldo no Geral" (`view_inventario_produtos` =
  simples e variações ativos, saldo do Geral do espelho `estoque_tiny`, foto;
  `view_inventario_filtros`), "selecionar os N filtrados". `qtd_sistema` = saldo do
  espelho NA CRIAÇÃO. Contagem **cega** por padrão (quem conta não vê o sistema).
  Divergência pronta em `view_fulfillment_tarefa_itens.diferenca` e contadores no
  card em `view_fulfillment_tarefas` (LATERAL).
- **Ajuste no Tiny = passo separado, com confirmação** (decisão do dono): edge fn
  **`fulfillment-tarefas`** v1 (verify_jwt + exige JWT de usuário) —
  `ajuste-preview` relê o saldo do Geral AO VIVO (orçamento 20 s, `restantes`);
  `ajuste-aplicar&confirmar=1` faz **balanço tipo B = quantidade contada** no
  depósito Geral 604130012 (relê antes; igual = não lança), grava `ajuste_*` no
  item, atualiza o espelho e avisa no Discord. Depósitos Full nunca são tocados.
  Concluir a tarefa NÃO mexe no Tiny. Sem desfazer automático.
- **Armadilha:** pedido já separado/embalado que ainda não baixou no Tiny está no
  saldo mas não na prateleira — a tela avisa antes do ajuste.
- Tabelas `fulfillment_tarefas` / `fulfillment_tarefa_itens` (RLS off, grant só
  `authenticated`). Localização de prateleira NÃO existe no cadastro (só no
  itens_json dos pedidos) — por isso não há filtro por localização.
- **Fotos (09/out/2026, pedido do dono):** em qualquer tarefa, na criação e no
  detalhe ("Tirar foto" abre a câmera do celular; "Escolher fotos" aceita várias).
  `src/components/fulfillment/FotosTarefa.tsx`. **Sem tabela nem DDL:** ficam no
  bucket privado `fulfillment-docs` (o dos PDFs de envio), pasta
  `tarefas/<tarefa_id>/`, nome `<epoch ms>__<autor>.jpg` (quando/quem); a lista vem
  do próprio Storage (`list`) com URL assinada de 1 h. Reduzidas no navegador
  (lado maior 1.600 px, JPEG 82%) — foto de celular tem 4–8 MB. Excluir a tarefa
  apaga as fotos (melhor-esforço).
- **Só produto simples na contagem (16/out/2026, pedido do dono):** o seletor lê
  `view_inventario_produtos` com `tipo = 'S'` — o pai de variações (tipo V, 228 na data) não
  tem estoque próprio e saiu da lista; kit (K) já não entrava. Nome não decide: "Kit Adestrador"
  (14466) é simples no Tiny e aparece. As contagens dos filtros (`view_inventario_filtros`) ainda
  somam os pais — diferença pequena, só no número ao lado do nome. O diálogo "Nova tarefa" ficou
  largo (`max-w-6xl`, lista de produtos até 60% da altura) e sem rolagem lateral.
- **Visual (09/out/2026, pedido do dono):** o quadro segue o padrão do quadro de
  Envios — resumo no topo (A fazer / Fazendo / Atrasadas / Feitas, borda colorida
  à esquerda), colunas com fundo tingido e cabeçalho na cor da etapa (mesmas cores
  dos STAGES), cartões brancos com faixa da cor da etapa, chips de responsável/prazo
  e **arrastar entre colunas** (soltar em Feito abre a tarefa para concluir).

## 5.9.3.0 Tarefas — quadro pessoal e quadro da empresa (03/dez/2026, opção A do dono em tudo)

Proposta aprovada em https://claude.ai/artifact/Hiy3ETkGdkzkwXLyRSYLFJ. Rota **`/tarefas`** (menu Operação › Tarefas; módulo **`livre`** = qualquer login ativo, tratado em `temAcesso`), abas na URL (`?aba=empresa|concluidas`, `p` pessoa, `g` grupo, `t` tarefa aberta). Tudo em `src/components/tarefas/QuadroTarefas.tsx` + `src/lib/tarefas.ts`; os diálogos (nova tarefa, tarefa aberta, contagem, ajuste no Tiny) seguem em `fulfillment/TarefasTab.tsx`, agora exportados. A aba Tarefas do Fulfillment mostra o MESMO quadro só com o galpão (`escopo="galpao"`: área Galpão, ou contagem/organização). O quadro antigo fica de reserva (`ProtecaoPacking`).
- **Minhas:** o que está com a pessoa (A fazer · Fazendo · Feito na semana), "Pede atenção" (atrasadas, paradas há 30+ dias sem edição nem comentário, sem prazo), campo de tarefa rápida (Enter), e ao lado "Quem pediu", "Pedi para outros" e "Só eu vejo". **Empresa:** raias por pessoa (ou por área / sem grupo), filtros e busca; arrastar um cartão muda a etapa e, na raia de outra pessoa, passa a tarefa. **Concluídas:** lista + arquivadas.
- **Quem é "eu":** nome escolhido no navegador (`localStorage tarefas.eu`, botão com o nome no topo) → pessoa ligada ao login (`equipe_membro_login`) → nome do perfil igual ao da equipe. Tânia e Kevin não têm login: escolhem o nome no computador da bancada. Concluir credita o nome escolhido.
- **Banco (`docs/tarefas-reforma.sql`, com o desfazer):** `fulfillment_tarefas.area`, `urgente`, `privada_de` (login dono do lembrete; a política `tarefas_app` esconde dos outros logins, inclusive do administrador), `solicitante_id` (quem pediu; preenchido pelo nome de quem criou); `equipe_membro_login` (login → pessoa); `fulfillment_tarefa_comentarios` (conversa; segue a visibilidade da tarefa); `view_fulfillment_tarefas` com `security_invoker` e as colunas novas no fim (+ `n_comentarios`, `ultimo_comentario_em`). Ensaiado em 03/dez com tudo desfeito (0,17 s; lembrete do Nikolas invisível ao Renan). **Aplicação agendada: cron 211 `tarefas-reforma-criar`, 03/dez 22h41 e 22h51 BRT** (executa o texto guardado em `debug_fulfillment` modulo `tarefas-reforma-ddl`, confere o md5, avisa no Discord e se desagenda). Conferir no dia seguinte: `select to_regclass('public.fulfillment_tarefa_comentarios')`; nulo = falhou, rodar o arquivo à noite.
- **A tela funciona sem as colunas novas:** `useEsquemaTarefas()` testa `select id, area`; falso = esconde área, urgente, só eu vejo e conversa, e "quem pediu" sai do nome de quem criou.
- **Avisos:** criar e concluir seguem pela `fulfillment-tarefas?modulo=avisar`; comentário avisa quem pediu e quem está com a tarefa pela `discord-notify` (canal `fulfilment`; só Nikolas e Vinicius têm id do Discord, os outros vão pelo nome). Lembrete privado não avisa ninguém. Tarefa rápida para si mesmo também não.
- Conferido com dados simulados (Minhas, Empresa, Concluídas, tarefa aberta, nova tarefa, celular, antes e depois das colunas); **não conferido com login**, e nada foi gravado de verdade pela tela nova.

## 5.9.3.1 Fulfillment › Conferência — enviado × recebido no CD (29/nov/2026, pedido do dono)

Aba **Conferência** (`?tab=conferencia`, `src/components/fulfillment/ui/Conferencia.tsx`): envios marcados enviados + os que passaram da data de coleta com algo contado (inclusive arquivados sem marcar enviado). Busca pelo número ignora período, situação e conta. Por SKU: enviado × **recebido digitado** × diferença × observação; concluir/reabrir grava quem e quando. Na Amazon (FBA…) mostra também a leitura ao vivo (`RecebimentoAmazon`), só para consulta. Não mexe no Tiny nem no Discord (o gatilho é só no INSERT). Campos novos `fulfillment_envio_itens.qtd_recebida/obs_recebimento` e `fulfillment_envios.full_conferido_em/_por`; contas nas views `view_fulfillment_conferencia` e `_itens` (security_invoker; enviado = `qtd_separada`, ou o planejado se ninguém contou nada no envio). SQL + rollback em `docs/fulfillment-conferencia.sql`. **ML automático: não deu ainda** — `/stock/fulfillment/operations/search` (type INBOUND_RECEPTION) respondeu 429 `over_quota` nas 5 chamadas da Ottz em 29/nov (4 juntas e 1 sozinha); não se sabe se traz o número do envio. Caso que originou: **80211200** (ML Ottz, 484 un contadas, coleta 14/11), arquivado pelo Vinicius em 18/11 ainda em "pronto_envio" e sem lançamento no Tiny pelo app — conferir no Tiny antes de lançar. Não conferida com login.

## 5.9.4 Amazon FBA — em trânsito pelos envios e modelos de caixa (14/out/2026)

- **Problema (relato do dono):** o "Em trânsito" da Reposição somava o `inboundWorking` do inventário FBA
  (envio CRIADO no Seller Central e nunca despachado — SVL: 4 de 19–24/09, ex. FBA19QWH4CD0 = 20 un do 15919)
  e envios `IN_TRANSIT` desde mai/jun com 0 recebido (FBA19DVVNKN0, FBA19G75MBRF, FBA19G7DX9T6,
  FBA19GW2CN5D = 86 un — perdidos ou nunca saíram: cancelar no Seller Central ou abrir caso de reembolso).
- **`fulfillment-sync` v4:** na conta cujo app tem a permissão de envios (Fulfillment Inbound; hoje só a
  **SVL** — app "SISTEMINHA I"), em trânsito = soma de (QuantityShipped − QuantityReceived) dos envios v0 em
  SHIPPED/IN_TRANSIT/DELIVERED/CHECKED_IN/RECEIVING **criados nos últimos 45 dias** (data do nome
  "FBA STA (MM/DD/AAAA …)"; sem data no nome, última atualização). Sem a permissão (**ACZ dá 403** — app
  "Ottz Analytics" sem a função de envios) ou sem tempo: shipped + receiving, sem o working. Detalhe de
  cada rodada (envio contado/ignorado, a caminho por SKU) em `debug_fulfillment` (`modulo='sync-amazon'`,
  `etapa='transito-<shop_id>'`). Medido na 1ª rodada: SVL 15919 21→3, 15983 58→28, 15825_FBA 10→0; ACZ
  FBA-15825 98→78.
- **Modelos de caixa ("packing templates") NÃO têm endpoint** na API (`/inbound/fba/2024-03-20/packingTemplates`
  = 403/inexistente), mas cada caixa de um plano já despachado traz `templateName`, medidas, peso e unidades
  por SKU (`GET /inbound/fba/2024-03-20/inboundPlans/{id}/boxes`). Lidos os 30 últimos planos da SVL: 34 SKUs,
  cada um com UM modelo (ex.: 15919 "Fardo com 2" 30×50×40 8 kg, 170 caixas; 15825_FBA "Fardo com 1"
  20 kg; 15040 "Caixa com 6 un" 20×40×30 4 kg). Dá para montar o cadastro de modelos a partir do histórico.
- **Vendas 30d** na Reposição = `view_reposicao_full.unidades_30d` (canal + conta, só saídas do CD).
- **1º envio pela API — TESTE na SVL (14/out, 21h30, autorizado pelo dono; plano criado e CANCELADO):** edge fn
  **`amazon-inbound`** v1 (fonte em `supabase/functions/amazon-inbound/`), só a conta SVL, repasse de UMA chamada
  da API v2024-03-20 por vez, protegido por chave temporária e prazo (16/out 03:00 UTC); bloqueia confirmar destino,
  transportadora, janelas de entrega; registra tudo em `debug_fulfillment` (`modulo='amazon-inbound-teste'`).
  Sequência que funcionou: `POST /inboundPlans` (msku, quantity, labelOwner SELLER, prepOwner NONE, **expiration**
  — areia exige validade: sem ela a operação falha com FBA_INB_0180 "Expiration date required" e o plano fica
  ERRORED; os envios anteriores do 15919 usaram 2029-10-01) → `POST …/packingOptions` (gera; 1 opção, sem taxa)
  → `POST …/packingOptions/{id}/confirmation` → `POST …/packingInformation` (caixa 30×50×40, 8 kg, 2 un) →
  `POST …/placementOptions` (1 opção, taxa de alocação R$ 0, destino **GRU8 Cajamar**) → parou → `PUT
  …/cancellation` → plano **VOIDED**. Toda escrita devolve `operationId` (assíncrona: acompanhar
  `GET /operations/{id}` até SUCCESS/FAILED). Faltam ensaiar: confirmar destino, transportadora (opções
  USE_YOUR_OWN_CARRIER e AMAZON_PARTNERED_CARRIER aparecem), nota fiscal de remessa e etiquetas das caixas.
- **"Criar envio na Amazon" — na REPOSIÇÃO (14/out, 22h30; 1ª versão no detalhe do envio estava errada,
  apontado pelo dono: os envios só entram em Envios depois de criados na Amazon e com o PDF lançado).** Fluxo:
  Reposição → selecionar produtos → "Montar envio" → no bloco da Amazon, "Criar envio na Amazon"
  (`src/components/fulfillment/PlanoAmazon.tsx`: `PlanoAmazonDialog` + `PlanosAmazonLista`, a lista dos planos dos
  últimos 30 dias no topo da Reposição). **Não cria envio no app**: confirmado o destino, segue no Seller Central
  (transportadora, NF, etiquetas), baixa o PDF e lança em Envios como sempre. Tabelas (migrações
  `amazon_envio_api_modelos` e `amazon_envio_plano_pela_reposicao`): **`amazon_modelo_caixa`** (PK shop_id+msku: sku,
  nome, un_por_caixa, medidas cm, peso_kg, **validade**, origem historico|manual; app lê e escreve) — 34 modelos da
  SVL importados das caixas dos 30 últimos planos, 8 com validade; editor `ModelosCaixaAmazon.tsx`.
  **`amazon_envio_plano`** (id uuid próprio; empresa, `itens_origem` = o que veio da Reposição, plano_id, passo,
  operacao_id, itens, caixas, destinos, envios_amazon, erro, log) — só a função escreve (app só lê).
  **`amazon-inbound` v4** (JWT de usuário + módulo `galpao`): `lista`, `previa` ({empresa, itens} ou {plano}: item →
  anúncio = msku escolhido na tela, senão o único msku do SKU no FBA da conta; modelo; caixas = unidades ÷ un_por_caixa,
  tem de fechar; ACZ = pendência), `avancar` ({empresa, itens, confirmar} cria; {plano} continua: criar → embalagem
  (menor taxa) → caixas por grupo → opções de destino; ~22 s por chamada, a tela repete), `confirmar-destino`,
  `cancelar`. Cada escrita na Amazon uma vez só (passo + operationId gravados logo depois da resposta).
  Labels/prep pelo `items/prepDetails`. Origem fixa: Caieiras. Link "Continuar no Seller Central" =
  `sellercentral.amazon.com.br/fba/sendtoamazon?wf=<plano>` (URL não conferida). **Não testado pela tela** (exige login).
- **1º plano real (19/out, SVL, wf44bb679e, 93 un / 6 SKU, por Renan) TRAVOU no Seller Central:** "Não é possível continuar
  em Enviar para a Amazon… generatePlacementOptions, generateTransportationOptions, confirmPlacementOption e
  confirmTransportationOptions devem ser chamadas". **Regra da Amazon: etapa 2 começada pela API termina pela API** — confirmado
  o destino pelo app, o TRANSPORTE também tem de ser escolhido pela API (a etapa 3, NF e etiquetas, volta a ser no Seller
  Central). A Amazon dividiu em FBA19TPSZTVN (GRU8) + FBA19TPQXVN9 (XCV9), os dois em Cajamar. `amazon-inbound` **v5**
  (deploy 6): `transporte {plano, pronto_em}` = `POST …/transportationOptions` (readyToShipWindow.start = dia às 09:00 BRT)
  + lista por envio em `envios_amazon[].transporte_opcoes` (sem coluna nova; `carrierAppointment` = janela de coleta,
  `quote.cost`); `confirmar-transporte {plano, escolhas: {shipmentId: transportationOptionId}, confirmar}` (só com login; recusa
  opção com `preconditions`). Passos novos `gerar_transporte → gerando_transporte → ler_transporte → escolher_transporte →
  confirmando_transporte → transporte_confirmado`. Opções vistas (pronto em 20/10): por envio, **13 coletas da Total Express
  parceira da Amazon a R$ 0,00** (dias úteis de 21/10 a 09/11, 09h–18h em Caieiras) + 5 por nossa conta (Self caixas/palete,
  Other caixas/palete, "Total Express – Tex Courier" contratada). Tela: no plano (Reposição › envios criados pelo app),
  "Cotar transporte" com a data → opções agrupadas (coleta parceira / por nossa conta), "em todos" repete a escolha nos
  envios, "Confirmar transporte" com confirmação. `transporte`/`previa` aceitam a chave publicável até 20/out 03:00 UTC
  (rota de ensaio). **Daqui em diante todo plano criado pelo app precisa passar pelo transporte no app.**
- **Aba sem recarregar = "carregando eternamente" (19/out):** o dono abriu o plano numa aba de ANTES do deploy; a tela velha não
  conhecia `escolher_transporte` e o "Continuar" repetia 16 chamadas por clique (vistas nos logs, nada mudou na Amazon).
  Recarregar resolveu; o dono confirmou a coleta Total Express parceira em 21/10 para os dois envios.
- **v6 (deploy 7) — envio nasce na aba Envios:** `envios-app {plano, dry?}` (automático na tela ao chegar em
  `transporte_confirmado`; botão para refazer). Um `fulfillment_envios` por envio da Amazon (numero = FBA…, centro = CD,
  status `separando`, `data_envio_agendada` = dia da coleta, itens de `listShipmentItems`: sku pelo plano, `sku_origem` = msku)
  + anexos: **etiquetas das caixas** (v0 `getLabels` PackageLabel_Thermal, UNIQUE, `PackageLabelsToPrint` = boxIds de
  `listShipmentBoxes`; o link vale 15 s) e **etiquetas de produto** (`POST items/labels`, THERMAL 50×25 mm, itens com
  labelOwner SELLER). Idempotente (envio pelo número FBA, anexo pelo nome); `envios_amazon[].envio_app_id`. Ensaio `dry` no
  wf44bb679e: 6 + 24 caixas, PDFs de 92/364 kB e 63/46 kB. **Não rodado de verdade** (precisa de login).
- **Nota de remessa:** quem emite hoje é a PRÓPRIA Amazon (regime especial, Portaria CAT 31/2019; DANFEs anexados: SVL série 5
  emitente BMPC, ACZ série 25; "Outras Saídas - Remessa para Depósito Temporário", CFOP 5949, transportadora preenchida). Pela
  API = Invoices `POST /tax/invoices/2024-06-19/governmentInvoiceRequests` {inboundPlanId, shipmentId, marketplaceId,
  transactionType INBOUND_SHIPMENT, invoiceType REMITTANCE} + `GET …/governmentInvoiceRequests/{shipmentId}` (documento). Exige o
  papel **Tax Invoicing (Restricted)** — 403 nas duas contas; o dono vai pedir para o SISTEMINHA I. A API de envios (v0 e
  2024-03-20) não tem campo de nota. Emitir pelo Tiny foi descartado (fora do regime especial, duplicaria).

- **ACZ LIBERADA (20/out/2026, pedido do dono "liberar tudo do Full Amazon"):** o app da ACZ ("Ottz Analytics") ganhou o papel de
  envios — a leitura v0 dos envios da ACZ respondeu pela 1ª vez no sync das 8h05 de 20/out (21 envios, 13 nos 45 dias), então o
  em trânsito da ACZ na Reposição passou a vir dos envios reais. `amazon-inbound` **v8** (deploy 10; idêntica ao repositório antes da
  troca): tirada a pendência fixa "por enquanto só a SVL" da prévia; módulo **`modelos-importar {empresa, planos?, dry?}`** lê as caixas
  dos planos SHIPPED (`listInboundPlans` + `/boxes`) e propõe um modelo por anúncio com a caixa mais usada (só caixas de um anúncio;
  validade = a mais recente; nunca mexe em modelo existente). Lê ~15 planos por chamada (22 s), sempre os mais recentes — a tela
  (`ModelosCaixaAmazon`, botão "Importar dos envios anteriores") roda a prévia e grava ela mesma o que a prévia mostrou (upsert
  ignorando os que já existem). Prévia de 20/out na ACZ: 60 planos, 15 lidos, 16 modelos novos (2 já existiam); vários de AREIA sem
  validade (15742_FBA, 15627, 15825…) — preencher antes de criar plano, a Amazon recusa areia sem validade. Ensaio sem login até
  22/out 03:00 UTC só em `previa`, `amazon-envios`, `recebimento` e `modelos-importar` dry (o `transporte`/`envios-app` saíram do ensaio).
  Prévia de envio ACZ (15987 ×10 + 15820 ×24) sem pendência. **Nenhum plano real da ACZ criado ainda.**
- **1º plano da ACZ recusado (20/out, 23h32 BRT, 12 SKU):** "DF-CLWD-07BZ requires prepOwner but NONE was assigned". Causa: o
  `items/prepDetails` era chamado com `mskus=a&mskus=b…` e a **Amazon só lê o 1º** — os outros 11 iam com o padrão prepOwner NONE.
  O certo é **`mskus=a,b,c`** (até 100 por chamada). `amazon-inbound` **v8.1** (deploy 11, conferido por sha256). Nenhum plano foi
  criado na Amazon (a recusa foi na criação). O Xô Gatinho 500 ml (DF-CLWD-07BZ) é **LIQUID** com prep **SELLER_ONLY**
  (etiqueta + **saco plástico** por unidade): no envio, cada frasco vai ensacado. Os outros 11 do plano: só etiqueta (prep NONE).
  No SVL a falha não apareceu porque nenhum item precisava de prep.
- **"A enviar" já em caixas fechadas (21/out, pedido do dono):** na Reposição, linha da Amazon com modelo de caixa
  (`amazon_modelo_caixa` por conta + SKU; `src/components/fulfillment/CaixaReposicao.ts`) abre com a sugestão no múltiplo
  mais próximo de `un_por_caixa` (mínimo 1 caixa; desce uma caixa se passar do disponível no Tiny) e mostra "N cx de U";
  digitado fora do múltiplo fica âmbar ("não fecha caixa de U"). A coluna Sugestão continua o número cru da view. SKU com
  dois anúncios de modelos diferentes fica sem arredondar. ML/Shopee não têm modelo de caixa.
- **"Transporte confirmado" no app × Seller Central (21/out, FBA19TZFT26Z, ACZ):** a API mostrava o envio com
  `selectedTransportationOptionId` (coleta Total Express, janela 23/10) e um rastreio AMZC… por caixa logo depois da
  confirmação, status v0 `WORKING`; o dono não via data nem NF no Seller Central. A NF de remessa é a etapa 3 (Seller
  Central) e o status só sai de WORKING depois dela. **A reserva da coleta é um passo à parte no Seller Central**
  ("Reservar agendamento da transportadora", depois da NF): a data escolhida pela API é só a preferência e pode estar
  esgotada lá (23/10 estava; 28–30 livres). A tela do plano passou a dizer isso.
- **NF de remessa importada sozinha (21/out, pedido do dono) — `amazon-inbound` v9 (deploy 12, sha256 conferido):** os
  apps das DUAS contas já têm o papel de notas (em 19/out dava 403). `GET /tax/invoices/2024-06-19/governmentInvoiceRequests/
  {shipmentId sh…}?marketplaceId&transactionType=INBOUND_SHIPMENT&invoiceType=REMITTANCE&inboundPlanId=wf…` (sem o
  `inboundPlanId` = 400) devolve um link de 10 s para o **XML** da NF-e (não há PDF). Módulo `nf-remessa {plano?, dry?}`:
  anexa o XML no envio da aba Envios (tipo `danfe`, `NF remessa <nº>-<série> <FBA>.xml`), grava `envios_amazon[].nf`
  (número, série, chave, emissão, valor, emitente) e escreve a nota na observação do envio; sem nota ainda = `nf_erro` e
  nova tentativa em 25 min. Cota ~1 consulta/min (5 s entre duas = 429): o cron **169** `amazon-nf-remessa`
  (`6-56/10 * * * *`, chave publicável — o módulo aceita anon) faz UM envio por rodada; o botão "Buscar NF agora" do plano
  tenta os envios dele. Só envios criados pelo app (plano com `sh…`/`wf…`); importados do Seller Central não têm esses ids.
  1ª rodada: ACZ FBA19TZFT26Z NF 7541/25 (R$ 1.297,40, emitente ACZ PET); SVL FBA19TPSZTVN NF 6320/5 e FBA19TPQXVN9 NF
  6321/5 (emitente BMPC). A emitente é a própria empresa (regime especial da Amazon emite em nome dela).
- **DANFE em PDF + coleta reservada (21/out, `amazon-inbound` v10, deploy 13, sha256 conferido dos dois arquivos):**
  `supabase/functions/_shared/danfe.ts` (pdf-lib via esm.sh, sem dependência de Deno) monta o DANFE A4 a partir do XML —
  canhoto, emitente, chave com Code 128C (conferido igual ao jsbarcode), natureza/protocolo, destinatário, impostos,
  transportador/volumes, produtos com folhas extras, dados adicionais (infAdFisco + infCpl + pedido); `infAdProd` vai na
  descrição. Anexado como `DANFE <nº>-<série> <FBA>.pdf` junto do XML; nota já importada sem PDF ganha o PDF na rodada
  seguinte (lê o XML do Storage). Deploy leva os DOIS arquivos (`index.ts` + `../_shared/danfe.ts`). **Reserva da coleta
  NÃO existe na API para a transportadora parceira**: `generateSelfShipAppointmentSlots` recusa ("Selected carrier was not
  self-ship carrier") — é só para transportadora própria. Mas depois de reservada no Seller Central, a opção de transporte
  escolhida devolve o dia em `carrierAppointment` (`GET …/transportationOptions?shipmentId=`): a rodada relê (até 3 envios,
  a cada 3 h por envio) e grava `envios_amazon[].coleta` + `fulfillment_envios.data_envio_agendada`. Lido em 21/out:
  FBA19TZFT26Z 30/10, FBA19TPSZTVN 21/10, FBA19TPQXVN9 29/10.
- **Encaixotamento no próprio envio (22/out, `amazon-inbound` v11, deploy 14, sha256 conferido; pedido do dono: a "folha
  da remessa" do Seller Central só serve para a equipe saber como montar as caixas, não precisa de PDF):** `listShipmentBoxes`
  (nome "P1 - B13", ID, peso, medidas, conteúdo por msku) + `listShipmentItems` (ASIN, FNSKU, validade, `prepInstructions`)
  → `envios_amazon[].encaixotamento`, gravado no `envios-app` e, para envio que ainda não tem, na rodada do `nf-remessa`
  (cron 169; até 3 por rodada, com `plano` todos). Tela: cartão "Encaixotamento (Amazon)" no detalhe do envio em
  Fulfillment › Envios (`src/components/fulfillment/EncaixotamentoAmazon.tsx`, envio FBA ainda não enviado): caixas iguais
  agrupadas (quantas, o que vai em cada, medidas, peso, nomes "B1–B26"), alerta âmbar para preparo além da etiqueta (saco
  plástico, bolha…), FNSKU/validade por item e botão "Ler da Amazon". Envio importado do Seller Central (sem plano do app)
  não mostra o cartão. Preenchido em 22/out: FBA19TZFT26Z 26 cx (= folha da Amazon), FBA19TPQXVN9 24, FBA19TPSZTVN 6.
- **Folha de encaixotamento em PDF + envios do Seller Central (22/out, `amazon-inbound` v12, deploy 18, sha256 conferido dos 3
  arquivos; pedido do dono):** `_shared/folha-caixas.ts` (pdf-lib) monta a "Folha PREP" A4 — 2ª versão do mesmo dia, pedido do
  dono: "foto do produto > como montar os volumes, não precisa caixa a caixa": por produto a foto (Tiny via `view_foto_produto`,
  reduzida a 300 px JPEG com imagescript — a PNG do Tiny tem ~0,5 MB), "N volumes com X un cada" + medidas/peso, alerta de
  preparo; caixas mistas à parte. `FOLHA_VERSAO` (envios_amazon[].folha.versao) faz a rodada refazer folhas antigas, UMA por
  rodada e foto por foto (decodificar várias PNG juntas deu 546 WORKER_RESOURCE_LIMIT) — anexada no envio como tipo `preparacao` ("Folha de encaixotamento FBA….pdf") sempre que o encaixotamento é lido; o
  `nf-remessa` faz a de quem já tem caixas (até 5/rodada) e `{plano, reler: true}` relê caixas e refaz a folha (botão "Ler da
  Amazon"). **Envio criado no Seller Central** (sem plano do app): `vincular {numeros?}` (login) acha o plano pela API —
  `listInboundPlans` ACTIVE+SHIPPED por `LAST_UPDATED_TIME` e `getShipment.shipmentConfirmationId` = FBA. **Armadilha:** a data do
  nome v0 "FBA STA (MM/DD/AAAA …)" é a da confirmação do destino, não a criação do plano (FBA19TL1K4ZJ: plano de 09/10, nome
  18/10) — o filtro é criado ≤ nome+1,5 d e atualizado ≥ nome−1,5 d. Grava `amazon_envio_plano` (passo `transporte_confirmado`,
  log "vinculado do Seller Central") e anexa etiquetas das caixas, de produto e a folha; daí NF/DANFE/coleta seguem pelo cron
  169, que também vincula sozinho 1 envio FBA por rodada (tentativa em `debug_fulfillment` `modulo='amazon-vincular'`; não achado
  = nova tentativa em 6 h). Tela: envio sem plano mostra "Buscar na Amazon". 22/out: FBA19TM3DJHC e FBA19TL1K4ZJ (ACZ) com tudo
  (NF 7348/25 e 7333/25, coleta 29/10); FBA19V284QY0/V28KLCM (SVL) com etiquetas e folha, NF aguardando a etapa 3 do Seller Central. Na tela do envio, o cartão virou
  "Como montar os volumes" (foto + volumes por produto) e a lista de Documentos (`ui/Packing.tsx`, todos os marketplaces) mostra só
  o nome curto — Etiqueta produtos · Folha PREP · Nota fiscal (e o XML) · Etiquetas caixas — com abrir e X (sem seletor de tipo
  nem impressão pela linha; imprimir = abrir o PDF).
- **Etiqueta da transportadora deitada (22/out, relato do dono: "os arquivos da Amazon estão sendo baixados invertidos"):** o PDF
  das etiquetas das caixas (getLabels PackageLabel_Thermal, 306×432 pt) traz 2 páginas por caixa; a da Total Express é UMA imagem
  1200×1800 em pé que o próprio PDF da Amazon desenha DEITADA e encolhida (cm `0 -162.67 244 0 31 330.83`, 8,6×5,7 cm). Vista e
  impressa saía de lado e pequena. `_shared/etiqueta-amazon.ts` (`endireitarEtiquetasAmazon`, pdf-lib) redesenha em pé e do maior
  tamanho que cabe; página já em pé não muda. `amazon-inbound` v13 (deploy 19) aplica antes de anexar; `endireitar-etiquetas {dry?}`
  corrigiu os 9 PDFs já salvos (FBA19TL1K4ZJ, TM3DJHC, V28KLCM, V284QY0, V2BCY49, V25J44S, TZFT26Z, TPQXVN9, TPSZTVN). O download
  pelo SDK pode trazer a versão antiga do cache do navegador por até 1 h (cache-control do Storage).
- **Conferência dos anúncios antes do plano (27/out, pedido do dono, `amazon-inbound` v14, deploy 20, sha256 conferido dos 4
  arquivos):** o plano wfb39520f2 (ACZ) foi recusado na criação: 11113 FBA_INB_0021/0197 (aprovação) e 15181 FBA_INB_0050 ("nenhum
  CD recebe"). A **API de elegibilidade (`/fba/inbound/v1/eligibility/itemPreview?program=INBOUND`) NÃO serve no Brasil**: devolve
  inelegível 0050 para TUDO, até 15627/15742/15984 que enviamos sempre. O que separa o recusado é o anúncio
  (`GET /listings/2021-08-01/items/{merchant}/{msku}?includedData=summaries,issues`): o **18076** (QUALIFICATION_REQUIRED, "outras
  limitações") aparece em TODOS os nossos e não diz nada; o 11113 tem também o **100332** (QUALIFICATION_REQUIRED) + 18616 (FDS). Regra
  na prévia e antes de criar: issue ERROR com categoria QUALIFICATION_REQUIRED e código ≠ 18076 = **pendência** (bloqueia o plano);
  anúncio 404 = pendência; 18616 = aviso. Restrições (`/listings/2021-08-01/restrictions`) vieram vazias. O 0050 do 15181 NÃO é
  previsível: não está no anúncio e não é medida (15742/15063 vão com 40×20×15 a 20 kg; FBA-15825 e 15625 nem têm medida) — a troca de
  medidas do 15181/15180 para 50×40×30 (27/out, sonda) provavelmente não era a causa. Listings tem cota de 5/s (12 em paralelo = 429).
- **Transporte "confirmado" que a Amazon não gravou (30/out/2026, relato do dono: Seller Central travado na etapa 2 em FBA19VPMC0XJ/FBA19VNXHVK9 e na SVL FBA19VP44M1V):** o `confirmTransportationOptions` voltou **SUCCESS** com o aviso **FBA_INB_0208** ("This Amazon Partnered Carrier is currently not available between the shipping locations") e os envios ficaram com `selectedTransportationOptionId` nulo. O app marcava `transporte_confirmado`; as etiquetas das caixas davam "Carrier estimate is not yet confirmed" e a leitura da coleta caía na 1ª opção da lista (04/11, falso). `amazon-inbound` **v15**: depois do SUCCESS relê cada envio e, sem transporte fixado, volta o plano para `destino_confirmado` com o motivo em `erro` (a tela mostra e oferece "Cotar transporte" de novo); a coleta só vale da opção escolhida. Os dois planos foram destravados à mão (passo `destino_confirmado`, data de coleta dos envios zerada). **Regra: SUCCESS de operação da Amazon pode vir com `operationProblems` de aviso — conferir o efeito, não o status.** **Não era data esgotada:** de novo com 04/11 (14h44/14h46 UTC) o mesmo 0208, e desde 29/10 TODA confirmação da coleta parceira falha nas duas contas (19–22/10 funcionava; o FBA19VG6SNDM, todo no Seller Central em 27/10, saiu com a Total Express) — a Amazon segue LISTANDO a coleta parceira e recusa ao gravar. **Plano refeito só com a etapa 1 (30/out, opção C do dono):** wfa487734b cancelado (sonda `amazon-lwa-debug` v23 `teste=inbound-cancelar`, rota só desse plano até 31/out 03:00 UTC — o `pg_net` não faz PUT; envios FBA19VPMC0XJ/VNXHVK9 arquivados no app) e recriado IGUAL como **wfbb0b0ded-d5fc-49f5-9cc0-fa93a989c920** (mesmos 4 itens, validades e 40 caixas; aviso FBA_INB_0165: caixas das bandejas a 2 kg abaixo do mínimo esperado de 3,76–4,32 kg) parando ANTES de gerar destinos: passo novo **`seller_central`** (tela: "Continuar no Seller Central"), destino e transporte escolhidos no Seller Central. Gatilho `trg_amazon_plano_seller_central`: quando o envio importado é vinculado (`envios_amazon` preenchido), o plano vira `transporte_confirmado` e o cron 169 segue com NF/DANFE/coleta. A função `amazon-inbound` NÃO tem a opção "só etapa 1" (o plano foi montado por SQL); se o caminho funcionar, levar para a função. O plano da SVL (wf8bffadc4 / FBA19VP44M1V) segue travado.
- **Importar envio do Seller Central sem a tela:** FBA19VG6SNDM (ACZ, criado 27/out 13h37, XCV9, 67 un) foi gravado direto em
  `fulfillment_envios`/`_itens` reproduzindo o `importar` (v0 `shipments` + `shipments/{id}/items`, SKU pelo `estoque_fulfillment`) e o
  `nf-remessa` com a chave publicável vinculou o plano (wfc97b12da) e anexou etiquetas das caixas, de produto e a folha. Pela tela é
  Fulfillment › Envios › Novo envio › "Importar da Amazon" e depois "Buscar na Amazon" no envio (ou esperar o cron 169).

## 5.9.4.1 Mercado Livre Full — criar envio pela API? NÃO (testado 19/out/2026)

- Existe a API **Inbound FBM** (`POST /marketplace/fbm/inbounds` {items:[{user_product_id, quantity}]} → 202 + `process_id`;
  `GET /marketplace/fbm/inbounds/process/{id}` → `inbound_id` + link para o vendedor AGENDAR no painel do ML), mas a doc diz
  "só para vendedores do Fulfillment China". Teste com produto INEXISTENTE (nada criado) nas duas contas: **403
  `unauthorized_user` — "The seller is not authorized to access this workflow."** (lista vazia dá 400 antes da checagem do
  vendedor, não serve de teste). Não há leitura de inbound (`/inbounds/{id}` 403 nginx, demais 404).
- O que a API dá: estoque (`/inventories/{inventory_id}/stock/fulfillment`) e operações
  (`/stock/fulfillment/operations/search?seller_id&inventory_id`) — SVL ok; na Ottz, anúncio antigo do Full vem sem
  `user_product_id`/`inventory_id` no `/items` (14 de 20 da amostra têm). NF de inbound (Matriz → armazém ML) só para quem usa o
  emissor do ML: `/users/{id}/invoices/sites/MLB/batch_request/period/stream?...&full=inbound` (não testado).
- Sonda: `ml-anuncio-sonda` v6 (deploy 7) `?teste=inbound&conta=ottz|svl` (expira 21/out).

## 5.9.4.2 Estoque do Full do ML ficava até 1,5 dia velho (19/out/2026)

Relato do dono: "problema com atualização dos estoques fulfillment". Nenhuma rodada falhava. O `fulfillment-sync?modulo=ml`
lia só 120 anúncios por rodada, um por vez (~0,35 s cada), e o cron 61 roda 2×/dia — com 374 anúncios no cache, cada um era
relido a cada ~1,5 dia, e o botão da tela relia só ~60 (tempo). Ex.: 14560 aparecia com 0 no Full tendo vendido 6 pelo Full
depois da última leitura (32 h antes). **v5 (deploy 20):** lê os estoques por `inventory_id` único (270 para 374 anúncios —
catálogo e anúncio normal dividem o estoque), 6 em paralelo, grava `estoque_fulfillment` e o carimbo de `ml_full_itens` em
lote; quem vendeu pelo Full depois da última leitura vai primeiro. `limite` (cron e tela mandam 120) é ignorado; `max=N`
limita. 1ª rodada: 270/270 em 38 s, sem erro. Amazon e Shopee já liam tudo a cada rodada. Shopee SBS quase vazio na data
(Ottz 5 un, Bumi 0) é real — as vendas pelo Full da Shopee caíram a ~0 desde 15/out.

## 5.9.4.3 Reposição: margem de contribuição pelo Full × fora dele (19/out/2026)

Pedido do dono: saber se vale mandar mais ao Full. Coluna **"MC 30d Full"** na Reposição
(`src/components/fulfillment/MargemFull.tsx`): MC% das vendas que saíram do Full/FBA nos últimos 30 dias
naquela conta, R$/un e, embaixo, a MC das vendas FORA do Full (coleta, agência, Flex) para comparar; a
tooltip diz se o Full rende ≥ 3 pp a mais ou a menos. Fonte: **`mv_reposicao_margem_30d`** (shop_id × sku
= mesma chave `pi.sku_pai` da `view_reposicao_full`): margem da `view_margem_pedido_v2` (recebido − CMV −
imposto) rateada pelos itens do pedido pelo `subtotal_produto`, só `cobertura_cmv = 'completo'`, Full =
`modo_envio 'Full'` ou `logistica_tipo` fulfillment/FBA. **Sem ADS e sem armazenagem do Full.** Calcular ao
vivo custa 3,3 s → matview com índice único, cron `reposicao-margem-30d` (`41 9,15 * * *`, refresh
concurrently), grant só `authenticated`. Medido na criação: 15984 ML Ottz 7,6% pelo Full × 13,1% fora;
15704 e 16080 (SVL) negativos no Full.

**ASIN copiável na Reposição da Amazon (10/nov/2026, pedido do dono):** abaixo do SKU, selo `B0…` que copia ao clicar
(`src/components/fulfillment/AsinReposicao.tsx`, `useAsinsAmazon`). Fonte `pesquisa_amz_meus_skus` (conta ottz/svl → 900001/
900002, refeita no domingo pelo cron 159) — cobria 100% dos SKUs Amazon da Reposição na data. SKU com mais de um anúncio na conta
(ex.: 15825 e FBA-15825, 15627 × 15627_FBA): o selo mostra o do anúncio com estoque no CD (`estoque_fulfillment`), depois o que
termina em FBA, com "+N"; o detalhe da linha lista todos (ASIN · SKU da Amazon · no CD). Só no visual novo.

## 5.9.4.3 ROAS objetivo das campanhas do ML pela API — sem permissão de escrita (19/out/2026)

Pedido do dono: subir o ROAS objetivo da campanha "Kit 2 Bumi l Escmectita" (359638251) de 6,5 para 7. `ml-sync-ads`
**v7** `?modulo=roas-alvo&campanha=&roas=` (só a campanha/valor de `ROAS_LIBERADO`, expira 21/out; lê antes, envia uma vez,
lê depois; tentativas em `debug_fulfillment` `modulo=ml-ads-roas`). O ML recusou na 1ª chamada — `PUT
/marketplace/advertising/MLB/product_ads/campaigns/{id}` (Api-Version 2, corpo `{roas_target: 7}`) → **401 "User does not
have permission to write."** (`mclics.campaigns.exceptions.UnauthorizedException`); nada mudou (antes e depois 6,5 / ACOS
15,38). **Não é o app nem o token:** o DevCenter já tem "Publicidade de um produto" em Leitura e escrita e o token da Ottz já traz
`urn:ml:mktp:ads:/read-write`. Os 4 caminhos válidos (`/marketplace/advertising/MLB/product_ads/campaigns/{id}` v2 com `roas_target`
e com `acos_target`, `/advertising/product_ads/campaigns/{id}` v1 e v2) dão o MESMO 401 do serviço do Mercado Ads (`mclics`); o
caminho com `advertisers/{id}` dá 404. Reautorizar não muda nada. A recusa é do lado do ML (escrita em campanhas não liberada para o
nosso app/conta) — caminho: chamado no suporte de desenvolvedores do ML; até lá, ROAS objetivo só pelo painel do Mercado Ads. A leitura (campanhas, métricas, `roas_target`/`acos_target` = 100 ÷ ROAS) já funciona.

## 5.9.4.4 Shopee Ads — meta de ROAS, orçamento e impulsionado (20/out/2026)

Pedido do dono: mostrar a meta de ROAS de cada anúncio, se está impulsionado, e alterar meta e orçamento pelo sistema.
- **Edge fn `shopee-ads-gestao` v2 — publicada no slot `shopee-flashsale-probe`** (o projeto bateu o LIMITE DE FUNÇÕES do plano:
  criar função nova dá "Max number of functions reached"; o slot era uma sonda de agosto sem cron nem front). Fonte em
  `supabase/functions/shopee-ads-gestao/`. Módulos: `sonda` (cru), `config {loja, campanhas}` e `editar`.
- **Leitura (conferida nas duas lojas):** `ads/get_product_level_campaign_setting_info` (`info_type_list 1,3`) → `common_info`
  (`ad_type`, `bidding_method`, `campaign_status`, `campaign_budget` — **0 = sem limite**) e `auto_bidding_info.roas_target` (a meta
  de ROAS; todas as nossas campanhas são "manual" com lance automático). `product/get_boosted_list` = impulsionados agora (vazio nas
  duas em 20/out). `ads/get_total_balance` e `ads/get_shop_toggle_info` = saldo de ADS e recarga automática.
- **Escrita:** `POST ads/edit_manual_product_ads` (documentado) `{reference_id aleatório, campaign_id, edit_action change_budget|
  change_roas_target, budget|roas_target}`. Prévia sem `confirmar`; com `confirmar` exige login (chave publicável = 401), manda cada
  troca uma vez, para no 1º recusado, relê e grava em `debug_fulfillment` (`modulo shopee-ads-editar`). Campanha `ad_type auto`
  não é editável (a doc não tem edit_auto_product_ads). **Nenhuma alteração real feita ainda** — o 1º uso pela tela confirma se o app
  tem permissão de escrita nas ADS.
- **Tela `/ads-shopee`:** coluna **Meta ROAS** (âmbar quando o ROAS do período está abaixo da meta) com lápis → diálogo Conferir →
  Aplicar na Shopee (com confirmação); Orç. diário passa a ser o valor ao vivo; selo **impulsionado** no anúncio; saldo de ADS por
  loja acima da lista. Só a página visível é lida (`src/components/ads/ShopeeAdsConfig.tsx`).

- **Histórico de configuração (20/out, opção A do dono):** nenhum marketplace dá histórico de alterações de ADS pela API
  (Shopee: lista oficial das 25 APIs de ADS, nenhuma de log; ML: só a config atual). E a API diária da Shopee
  (`get_product_campaign_daily_performance`) NÃO traz meta nem orçamento por dia — conferido na resposta crua de 14/10
  (campanha 74740543: impression, clicks, ctr, expense, broad/direct gmv/order/roi/cir, cr, cpc, cpdc). Por isso nós fotografamos:
  tabelas **`ads_config_atual`** (PK mkt+shop+campanha; `primeira_vez`, `visto_em`) e **`ads_config_historico`** (campo
  roas_target|budget|status|bidding_method, de→para, `desde`/`ate` = janela em que mudou, `origem` externo|app, `quem`), RPC
  **`ads_config_registrar(mkt, shop, lista, origem, quem)`** (só service_role). Shopee: `shopee-ads-gestao` v3 `?modulo=capturar&loja=`
  (TODAS as campanhas: Ottz 1.109, SVL 569 na 1ª captura), crons **164** `ads-config-capturar-ottz` `11 */2` e **165** `…-svl` `23 */2`
  (Bearer publicável); `editar` registra com origem `app` + nome. ML: gatilho `ml_ads_campanha_historico` em `ml_ads_campanha` (o
  ml-sync-ads regrava a cada 6 h; ADS do ML = só Ottz 1107117809). Ponto de partida = 20/out ~16h; antes disso a meta do dia é
  "sem registro". O orçamento por dia de antes existe aproximado em `shopee_ads_campanha.budget` (os últimos ~4 dias são regravados
  com o valor atual, então a data da mudança pode sair adiantada) e em `ml_ads_campanha_diario.budget/acos_target`. SQL em
  `docs/ads-config-historico.sql`. `?modulo=desempenho-cru&loja=&campanha=&de=DD-MM-YYYY` = resposta crua do dia.
- **Análise por anúncio (20/out):** RPC **`ads_analise_anuncio(shop, campaign, dias)`** (security definer, authenticated; SQL em
  `docs/ads-analise-anuncio.sql`): por dia investimento, receita e pedidos do ADS (`shopee_ads_campanha`, gmv amplo = a mesma
  base da tela), ROAS, meta/orçamento VIGENTES no dia (do histórico), uso do orçamento, e venda total + margem pós-ADS do item
  (`ads_metrica_anuncio_dia`); margem sem ADS de 30 d (`ads_margem_anuncio`) → **ROAS de equilíbrio = 100 ÷ MC%** e meta mínima
  = equilíbrio × 1,15; efeito de cada mudança (7 d antes × 7 d depois); diagnóstico (regras no banco): sem margem sem ADS · meta
  abaixo do equilíbrio · prejuízo em 7 d · gasto sem venda (≥ R$ 15) · ROAS < 80% da meta · orçamento esgotando ≥ 3 de 7 dias com
  ROAS bom · ROAS ≥ 1,3× a meta gastando pouco (baixar a meta) · receita ±30% · sem margem calculada · histórico começando. Tela:
  clicar no nome do anúncio em `/ads-shopee` abre `src/components/ads/AnaliseAnuncioAds.tsx` (gráfico investimento/receita/ROAS/
  meta/equilíbrio, alterações, tabela por dia). Só Shopee; ML fica para depois. Ex. 20/out: Kit Adestrador meta 19,5 × ROAS 11,8 em
  7 d, equilíbrio 5,3 (MC 18,8%) — lucrativo, mas a Shopee não entrega a meta.
- **Desempenho para trás (20/out, pedido do dono):** a API diária da Shopee aceita até **6 meses para trás e no máximo 1 mês
  por consulta** (erros `error_date_too_old` / `error_date_range_too_long`); o ML recusa > 90 dias (já temos mais do que isso).
  `shopee-ads-gestao` **v4** `?modulo=historico-desempenho&loja=&de=&ate=[&loja_total=1]` grava `shopee_ads_campanha` (orçamento e
  status em branco) e, com `loja_total`, `shopee_ads_diario` — os dois com `ignoreDuplicates` (nunca sobrescreve). Armadilhas: o
  PostgREST corta em 1.000 linhas (a Ottz tem 1.109 campanhas — a lista é paginada) e campanha que não é de anúncio de produto
  (ex. 20662003) faz a Shopee recusar o lote de 100 inteiro (`invalid product ads campaign ids-`): tirada e o lote refeito.
  Feito em 20/out: campanhas 21/abr→03/jul nas duas lojas (Ottz +4.990 linhas, SVL +4.164) e total da loja 21/abr→15/jun.
  **O DRE mudou nesses meses** (`view_dre_ads_marketplace` lê `shopee_ads_diario`): ADS Shopee abr ACZ 0→4.977,60 / SVL 0→3.612,47;
  mai ACZ 0→21.491,34 / SVL 0→9.765,55; jun ACZ 10.645,80→23.058,48 / SVL 5.521,11→9.604,61 (jun só tinha a 2ª quinzena);
  jul em diante igual. Baseline em `_bkp_ads_antes_20out`. As campanhas somam 85–92% do total da loja (o resto é ADS que não é
  anúncio de produto), a mesma proporção de julho.
- **Período vale para a tela toda (20/out, relato do dono: "os totalizadores não mudam quando mudo a data"):** cartões por
  classificação, KPIs, tabela e bolhas liam `view_ads_anuncios`/`view_ads_resumo`, FIXAS em 30 dias; só o gráfico de barras seguia o
  período. Agora RPC **`ads_shopee_painel(de, ate, empresa, classif[], faixas inv/roas/acos, status, tem_gasto, busca, ordem, dir,
  offset, limit)`** (security definer, authenticated; SQL em `docs/ads-shopee-painel.sql`) devolve `total`, `linhas` (página),
  `resumo` (por classificação, só com gasto, como a view_ads_resumo) e `bolhas`; status/orçamento = `ads_config_atual` (senão o
  último registrado no período). Validado: com os últimos 30 dias bate com as views antigas (186 anúncios, resumo idêntico, mesma
  ordem). 6 meses = 1,2 s. Índice novo `shopee_ads_campanha_data`. Tela: o filtro de data (`DashboardPeriodFilter`, o mesmo do ADS
  ML; `?period=&from=&to=`, padrão 30 dias) foi para o topo; o "Período (gráfico)" saiu. As views antigas seguem (outras telas).
- **Análise por anúncio — Mercado Livre (20/out, pedido do dono):** RPC **`ads_analise_anuncio_ml(p_item, p_campaign, p_dias)`**
  (SQL em `docs/ads-analise-anuncio-ml.sql`), mesmo formato da Shopee: com `p_item` (MLB) = série do anúncio (`ml_ads_anuncio_diario`,
  desde 07/jul); só `p_campaign` = campanha inteira (`ml_ads_campanha_diario`, desde 06/jul). Receita = `vendas_total` (diretas +
  indiretas, a base da tela /ads-ml). Meta (ROAS = 100 ÷ `acos_target`) e orçamento são da CAMPANHA: histórico capturado desde 20/out e,
  antes, o REGISTRO DIÁRIO da campanha (`ml_ads_campanha_diario.acos_target/budget`, marcado `meta_aproximada`/≈ — o cron 81 regrava os
  últimos 8 dias com a config do momento, então a troca aparece até ~8 dias antes; ex. BUMI MANDIOCA 6,8→7,2 aparece em 09/10). Margem
  = do SKU (`ml_anuncios.sku`; o ML não liga venda a MLB): MC sem ADS 30 d de `ads_margem_anuncio` nivel sku e venda/margem diária do
  SKU em `ads_metrica_anuncio_dia` (margem − ADS da linha). Diagnóstico com as mesmas regras (ação "no painel do Mercado Ads" — a API
  recusa escrita) + orçamento esgotando pelo gasto da CAMPANHA. Tela: em /ads-ml, campanha aberta → "Análise da campanha" ou clique
  no nome do produto; componente `AnaliseAnuncioAds` com prop `ml`. Achados em 20/out: MLB4908814821 (Areia Bumi 4kg, SKU 15984) margem
  10,2% → equilíbrio 9,8 × objetivo 7,2 e ROAS 6,15 em 7 d (R$ 1.079 investidos, no prejuízo); DILICAT (15919) margem 1,3%.
- **Filtro de período acima da lista + situações (20/out, noite, pedido do dono):** o filtro de data saiu do topo e foi
  para o cartão "Período e situação", logo acima da lista (onde ficava o aviso de ACOS, que virou uma linha dentro dele).
  `ads_shopee_painel` ganhou `p_situacao` (18º parâmetro; a de 17 foi removida — sem ele o resultado é idêntico ao de antes,
  conferido por md5 em 30 dias) e devolve `situacoes` (contagem), `limiares` (medianas) e, por linha, `situacoes[]`, `meta`,
  `roas_equilibrio`. Situações: `escalar` (ROAS excelente/bom e cliques abaixo da mediana), `clique_sem_conversao` (cliques acima da
  mediana e ROAS ruim), `ctr_baixo` (impressões acima da mediana e CTR < 60% da mediana), `gasto_sem_venda` (≥ R$ 10 sem pedido),
  `abaixo_meta` (ROAS < 80% da meta de hoje), `prejuizo` (abaixo do equilíbrio da `ads_margem_anuncio`), `orcamento_limitando` (≥ 3 dias
  com gasto ≥ 90% do orçamento e ROAS bom). "Poucos/muitos" é RELATIVO à loja no período (mediana dos anúncios com gasto), não
  número fixo. Na tela: chips com contagem e a regra no tooltip; selos de situação na linha (clique filtra). SQL em
  `docs/ads-shopee-painel.sql`. 30 dias até ontem: 20 escalar, 36 clique sem conversão, 6 CTR baixo, 3 gasto sem venda, 44 prejuízo,
  160 abaixo da meta (de 185).
- **MC % do período (10/nov/2026, pedido do dono):** `ads_shopee_painel` v3 (mesma assinatura; resto da resposta idêntico
  por md5 em 30 dias) junta `ads_metrica_anuncio_dia` (venda e margem do ITEM rateadas da `view_margem_pedido_v2`, venda total
  e não só a do ADS): por linha `mc_pct` (sem ADS) e `mc_pos_ads_pct` (− gasto de ADS do item), ordem `mc`; na resposta `mc` =
  soma dos absolutos dos anúncios com gasto (cada item uma vez) + `mc.filtro` (só os do filtro) + `desde`/`parcial` (a MV guarda
  60 dias). O `mc_pct` antigo (30 d fixos da `ads_margem_anuncio`, usado no ROAS de equilíbrio e em "prejuízo") virou `mc30_pct`.
  Tela: cartão "MC % no período" (com o pós-ADS e o do filtro) e coluna "MC %". 30 dias até 09/nov: 15,9% sem ADS, 8,1% depois.
- **Marcações de teste A/B por anúncio (13/nov/2026, teste "Areia Ottz Pet Mandioca - nov/2026"):** tabela **`anuncio_marcacao`** (shop_id, item_id texto — nulo = anúncio a criar —, teste, braço, rótulo, estratégia, instrução, `tarefas` jsonb `[{id, texto, campo preco|roas|status_campanha|titulo|null, de, para, campanha, sku, confere_auto, feito, feito_em, feito_por}]`, preço/ROAS/título planejados, regra de parada, data de leitura, status pendente|em_andamento|aplicado|nao_mexer; RLS `tem_modulo('ads')`). Gatilho põe o status pelas tarefas (todas feitas = aplicado + `aplicado_em`; `nao_mexer` = controle, intocado). **`view_anuncio_marcacao`** traz o anúncio do espelho e `tarefas_aval` = cada tarefa + `atual`/`bate`/`lido_em` (`anuncio_marcacao_tarefa_atual`: preço = variação pelo SKU ou `shopee_anuncios.preco_min`; ROAS e campanha = `ads_config_atual`; título sem diferença de caixa/espaço). **`anuncio_marcacao_conferir()`** marca feitas as tarefas automáticas que batem (cron `anuncio-marcacao-conferir` `8,38`). **O painel só marca e confere — não escreve na Shopee.** Tela `/ads-shopee`: etiqueta "braço · estratégia" (controle = "Não mexer") no anúncio, painel "Testes A/B" acima da lista (filtro por teste e "Com ação pendente", "Conferir agora" = relê o catálogo dos anúncios + `capturar` das ADS + conferir) e "O que fazer" no topo da análise do anúncio (`src/components/ads/MarcacoesTeste.tsx`); T3-B tem o campo para colar o ID depois de publicar. SQL + rollback em `docs/anuncio-marcacao.sql`. Preço/título só mudam no espelho na releitura do catálogo (madrugada ou "Conferir agora"); ROAS/campanha a cada 2 h.
- **Teste A/B aplicado pela API (16/nov/2026, OK do dono: "aplicar, tira da relâmpago e sobe o lance para 1,02"):** edge fn **`shopee-teste-ab` v2 no slot `tiny-scope-probe`** (fonte `supabase/functions/shopee-teste-ab/`; a `shopee-flashsale-probe` das rotinas 164/165 não foi mexida). `?modulo=previa` (leitura ao vivo, chave pública) · `aplicar {bracos?}` e `reverter {braco, confirmar}` (login com módulo `ads` ou a chave interna `anuncio_teste_chave`; lista fechada no código). **Preço de venda = preço da PROMOÇÃO** (os anúncios estão na Minha Promoção): muda por `discount/update_discount_item` mantendo o `purchase_limit`; `product/update_price` mexeria só no preço cheio. ROAS = `ads/edit_manual_product_ads change_roas_target`, pausar = `pause` (as campanhas "GMV Max" aparecem na API como manual + lance automático), título = `product/update_item` só `item_name`, campanha por palavra-chave = `ads/create_manual_product_ads` (existe na doc). Cada alteração vai UMA vez, é relida e gravada em **`anuncio_teste_log`** (de → para, enviado, resposta, conferido; base do reverter); ROAS/pausa também em `ads_config_historico` (origem `teste_ab`). Tarefas ganharam `tipo` api|manual; status novos `divergente` e `revertido`; `aplicado_em` = todas as tarefas por API feitas; com os 4 braços aplicados, `data_leitura` = início + 14 dias. **`reverter_braco_teste(braco, confirmar)`** chama o `reverter`. Resultado em 16/nov 14h11: 10 de 11 aplicadas e conferidas (T1-A 63,90 + ROAS 17; T1-B 69,90 + ROAS 10; T2 pausa; T3-A 33,90, pausa e título; T1-A/T3-A fora da programação da relâmpago); a criação da campanha manual do T2 voltou `error_server` (nenhuma campanha ficou criada) → T2 `divergente` e o teste ainda sem data de início. As duas promoções acabam em 30/11. Tela: botões "Enviar à Shopee" / "Desfazer o braço" e "Histórico de mudanças" no bloco de cada braço; bloco **"Testes A/B"** também em `/ia/anuncios` (`?teste=1`, botão no topo) e etiqueta do teste na linha do produto (pelo SKU do anúncio). SQL + rollback em `docs/anuncio-teste-aplicar.sql`.
- **Visual novo do /ads-shopee (13/nov/2026, proposta aprovada pelo dono em https://claude.ai/artifact/7sGA7A1XMA6ADuQY1Dr2HJ):** `src/components/ads/ui/AdsShopeeNovo.tsx` (só apresentação; a rota segue com toda a leitura e passa os dados) com o antigo de reserva (`ProtecaoPacking`; `localStorage ads.visual` = `antigo` volta, botão "visual antigo"/"usar o visual novo"). Ordem: loja/situação no topo → **Pede decisão** (um cartão por situação com contagem e R$ investido NESTA PÁGINA — o banco só devolve a contagem) → KPIs (investimento, vendas, ROAS, ACOS, MC % e pós-ADS, saldo de ADS por loja) → gráfico por dia + "para onde vai o investimento" (faixas de ROAS clicáveis + bolhas) → lista com 15 colunas → 8 agrupadas (Entrega · Gasto · Retorno · Margem; dois dados por célula; orçamento com barra de uso = investido ÷ dias ÷ orçamento; **ROAS × meta como barra**: verde atinge, âmbar < 80% da meta, vermelho abaixo do equilíbrio `roas_equilibrio`), busca + período + ordenação na barra da lista e os filtros de loja/situação repetidos embaixo (os mesmos da URL); linha expansível com situações, números, marcações de teste e "Análise completa por dia" (o diálogo de sempre); lápis da meta/orçamento na linha. Definições (classificações, situações, tipos, `SearchParams`) saíram da rota para `src/components/ads/shopeeDefs.ts`. Formato arredondado (cartões 22 px, pílulas). Não conferido com login.
- **"Impulsionando" das campanhas de ADS NÃO vem pela API (conferido 20/out):** o selo da Shopee na campanha 116316230 (Areia Bumi Pet
  8kg a 20kg [2], Ottz) não aparece em nenhum campo de `get_product_level_campaign_setting_info` (info 1–4, idêntico ao de uma campanha
  sem o selo) e `product/get_boosted_list` veio vazio. É o impulso de produto NOVO do GMV Max ("New Product Boost"), que não tem
  endpoint na API v2 de ADS. O selo "impulsionado" da tela é só o "Impulsionar" de Meus Produtos (5 vagas, 4 h).
- **Funções apagadas pelo dono (20/out):** `tiny-test-produto`, `ml-test-wallet`, `fulfillment-teste`, `svl-probe`. O código de 15
  sondas antigas sem uso ficou em `docs/funcoes-apagadas/` (as outras 11 seguiam no ar na conferência).

- **Agente de ADS com metas (20/out/2026, noite):** **`ads_metas_situacao(p_ref default ontem)`** (fonte em
  `docs/ads-metas-situacao.sql`) = todas as campanhas com gasto ≥ R$ 5 em 7 dias (Shopee por campanha/anúncio, ML por
  campanha) com meta/orçamento de `ads_config_atual` (ML sem registro = `100 ÷ acos_target` do registro diário), MC sem
  ADS 30 d (`ads_margem_anuncio`; ML = SKUs da campanha), ROAS de equilíbrio, meta mínima (×1,15), `perda_7d`, `tom`,
  `problemas` e `sugestao` prontos; top 40 em `itens`. Meta JÁ acima do equilíbrio com ROAS real abaixo NÃO sugere subir
  a meta (só corta alcance): pausar ou rever preço/anúncio — regra igual nas duas análises por anúncio (migração
  `ads_sugestao_meta_ja_alta`). O `ads_relatorio_diario` ganhou **`metas`** e **`alteracoes_config`**
  (`ads_config_historico` com `ate` nos últimos 7 dias; `quando` = `ate`) — migração `ads_relatorio_metas`. Card
  `RelatorioAds` mostra a seção "Metas de ROAS" + alterações; skill `agentes/agente-ads/SKILL.md` atualizada (o agente
  segue sem executar nada — nem a troca de meta da Shopee, que é do dono pela tela). 1ª leitura (19/out): 127 campanhas,
  28 ruins, 14 com meta abaixo do equilíbrio, perda estimada R$ 930 de R$ 7,8 mil em 7 d; pior = ML "BUMI MANDIOCA l 4kg"
  (objetivo 7,2, ROAS 6,1, equilíbrio 9,9).
- **Análise com filtro de data (20/out):** `ads_analise_anuncio` / `_ml` aceitam `p_de`/`p_ate` (e `p_sem_anterior`
  interno); `resumo.periodo` e `resumo.anterior` (mesmo nº de dias logo antes). O diálogo abre no período da tela que o
  abriu e tem o próprio filtro; o diagnóstico continua sendo dos últimos 7 dias. Migração `ads_analise_com_periodo`
  (a fonte em `docs/ads-analise-anuncio*.sql` é a de antes do período — vale o que está no banco).
- **Mudanças do anúncio na análise de ADS (20/out, pedido do dono):** além de meta/orçamento, a lista de alterações da análise
  por anúncio (Shopee e ML) mostra o que o SISTEMA enviou ao anúncio (`ia_publicacao`: criado, fotos — "N novas do sistema, M
  mantidas" —, título, descrição, preço cheio; "pelo sistema (quem)") e o que o RETRATO DIÁRIO viu mudar (`ads_anuncio_snapshot`:
  preço de venda, entrou/saiu de promoção, situação; desde 05/out), cada um com ADS 7 dias antes × depois. Função
  **`ads_mudancas_anuncio(mkt, shop, itens[])`** (`docs/ads-mudancas-anuncio.sql`), juntada às duas análises pela migração
  `ads_analise_mudancas_anuncio`; no ML com anúncio escolhido o antes/depois é do anúncio (`ml_ads_anuncio_diario`). Mudança
  feita direto no Seller Center/painel do ML só aparece se mexer em preço, promoção ou situação (o retrato não guarda fotos/texto).
- **Promoções Amazon — itens com produto (20/out):** os itens de uma promoção mostram foto, nome, nosso SKU, SKU da Amazon e
  ASIN (catálogo da tela → `produtos` → `pesquisa_amz_asins`), preço cheio × promoção com % de desconto, vendas 30 d e
  estoque (`ItensDaPromocao` em `PromocoesAmazon.tsx`).

## 5.9.4.5 Central de ADS — uma tela para Shopee, Mercado Livre e Amazon (30/nov/2026, proposta aprovada pelo dono)

Proposta em https://claude.ai/artifact/FWqx3wBkYHc9isWPBqN7py (queixas do dono: informação demais e difícil agir). Rota **`/ads`** (`src/routes/ads.tsx` + `src/components/ads/central/dados.ts`; o item ADS do menu aponta para ela; visual `.gz-ui`). Abre SEMPRE na aba Shopee (`?mk=shopee|ml|amazon|todos`); seletor **Campanhas | Dashboard** (`?ver=`). As telas antigas `/ads-shopee`, `/ads-ml`, `/ads-amazon` seguem no ar (testes A/B, produtos da campanha do ML, criar campanha na Amazon) e têm link no rodapé da tabela.
- **Campanhas:** 4 números (investido, vendas do ADS, ROAS, sobrou depois do ADS) → **Pede decisão** (uma linha por campanha, com foto, o motivo em português simples e a ação na linha) → tabela de 5 colunas + chave **Ligado** → painel lateral ao clicar (impressões, cliques, CPC, CTR, pedidos, ajustar meta/orçamento/situação, "Ver dia a dia" = `AnaliseAnuncioAds`).
- **Fila:** `ads_metas_situacao()` (Shopee + ML, 7 dias, top 40 do banco; `decisaoDeMeta` traduz a `sugestao` em ação: subir a meta para a mínima, baixar a meta para o realizado, pausar) + Amazon = campanha ativa com R$ 15+ gastos e nenhum pedido no período. "Agora não" some por 7 dias (`localStorage ads.adiadas`). Foto: `shopee_anuncios.imagem_url` pelo item, ou `view_foto_produto` pelo 1º SKU da campanha; sem foto = ícone do marketplace.
- **Tabela:** Shopee = `ads_shopee_painel` (paginada e ordenada no banco; filtros = situações `prejuizo`/`gasto_sem_venda`/`abaixo_meta`/`escalar`) com meta, orçamento, situação e "impulsionado" lidos ao vivo (`useShopeeAdsConfig`); ML = `ml-sync-ads` ao vivo + empate do `ads_metas_situacao` (campanha fora do top 40 fica sem empate); Amazon = `amazon_ads_painel`. "Sobrou depois do ADS" por linha = vendas ÷ empate − investido; o cartão do topo da Shopee usa `mc.margem − mc.gasto` do painel (margem total dos produtos anunciados). Amazon não tem margem. "Mostrar também as sem gasto" traz as pausadas (é por ali que se religa).
- **Filtros de período e empresa (30/nov, pedido do dono):** no topo e repetidos acima da tabela (mesmo estado na URL: `period`, `emp=ottz|svl`); valem para a página inteira, inclusive o Dashboard. Shopee = `p_empresa` da `ads_shopee_painel` ("Ottz Pet" / "SVL Store"); ML e Amazon só têm ADS da Ottz e, com SVL, ficam de fora com aviso. "Pede decisão" filtra pela empresa, mas o diagnóstico de Shopee e ML é sempre de 7 dias (Amazon segue o período). Com empresa escolhida, "Pode crescer" usa as medianas só daquela loja: as duas lojas somadas não dão o número de Todas.
- **Ações (prévia → confirmar → envio uma vez; `executar()`):** Shopee = `shopee-ads-gestao` `editar` (meta, orçamento e, desde a **v6 — deploy 24 do slot `shopee-flashsale-probe`**, `status: paused|ongoing` → `edit_action` pause/resume); Amazon = `amazon-ads-sync` `gestao` (orçamento, estado); **ML = só "Abrir no Mercado Ads"** (a API recusa escrita). Prévia do pausar conferida ao vivo (campanha 83926449, nada enviado). **Nenhuma escrita real feita pela tela; o `resume` da Shopee nunca foi testado.**
- **Dashboard:** investimento e ROAS por dia (`shopee_ads_diario`, `ml_ads_diario`, dias do painel da Amazon) e "para onde vai o investimento" (Shopee: faixas de ROAS + bolhas, clique filtra a tabela por `?cl=`; ML/Amazon: lucro × prejuízo × sem margem; Todos: por marketplace).
- **"Impulsionando" da campanha de ADS** (impulso de produto novo) segue sem vir pela API; o selo da tela é o Impulsionar de Meus Produtos. Não conferida com login (o servidor de teste local para na tela de entrada).

## 5.9.4.6 Análise do anúncio da Shopee com ajuste de meta e orçamento (01/dez/2026, opção B do dono)

Proposta aprovada em https://claude.ai/artifact/HcCB9eAo21dzrq6nNjCauK. A janela "Análise do anúncio" da Shopee (aberta em /ads,
/ads-shopee, IA · Anúncios e Decisões do dia) é nova: `src/components/ads/analise/AnaliseAnuncioShopee.tsx`; o
`AnaliseAnuncioAds` só escolhe (com `ml` = janela antiga do Mercado Livre, sem mudança). Tipos e formatação comuns em
`analise/comum.ts`. Ordem: situação dos últimos 7 dias (ROAS × empate × meta mínima × meta, régua) e o diagnóstico do banco →
números do período → dois gráficos com o mesmo eixo de dias (investimento/receita; ROAS com meta e empate; números marcam as
mudanças) → o que mudou → tabela recolhida (agora com impressões e cliques). Painel **"Ajustar campanha"** ao lado (no celular,
logo abaixo da situação): meta de ROAS e orçamento → Conferir (`shopee-ads-gestao` `editar` sem confirmar) → Confirmar na
Shopee → resultado campo a campo (pode ser parcial) e relê tudo que começa com "ads". Manda só o campo que mudou.
- **Orçamento: mínimo R$ 15** (a Shopee recusa menos; 0 = sem limite a Shopee aceita, mas o `planejar` da nossa função recusa).
- **Leitor pt-BR único `src/lib/numeroBR.ts`** (`lerReaisBR`, `lerDecimalBR`): os editores antigos (lápis do /ads-shopee e
  painel lateral da Central de ADS) tiravam todos os pontos — "60.50" virava R$ 6.050 e a meta "9.5" virava 95. Corrigidos.
- **Margem depois do ADS corrigida no banco** (`ads_analise_anuncio`, SQL em `docs/ads-analise-margem-dias-sem-venda.sql`):
  dia com gasto e sem venda tinha `margem_pos_ads` nula e o ADS desses dias sumia da soma (campanha 114016710, nov: −24,45 →
  −93,70; outubro trocou de sinal: +21,03 → −60,62). Agora dia sem venda = −gasto do anúncio; venda sem custo continua
  desconhecida (`sem_custo`, `dias_sem_custo` → "parcial" na tela). O período ganhou `venda_total`, `margem`, `gasto_item` e
  `pedidos_direto` (os pedidos amplos incluem outros produtos da loja: 6 de 26 nesta campanha). Baseline de 16 campanhas
  (`_bkp_ads_analise_01dez`): todo o resto idêntico; margem = margem − ADS nas 16.
- **Mercado Livre corrigido no mesmo dia (OK do dono, 22h40):** `ads_analise_anuncio_ml` (migração
  `ads_analise_ml_margem_dias_sem_venda`, SQL em `docs/ads-analise-ml-margem-dias-sem-venda.sql`): dia com gasto e sem venda do
  SKU = −gasto, só nos dias que a métrica diária por SKU cobre (`ads_metrica_anuncio_dia`, ~60 dias; antes dela a margem segue
  nula, senão todo dia antigo viraria prejuízo). Venda sem custo continua nula. Baseline de 15 campanhas e 55 anúncios
  (`_bkp_ads_analise_ml_01dez`): tudo o mais idêntico. Nov/26: AREIA OTTZ PET 4KG −211,03 → −343,79; Kit com 2 Bumi Mandioca
  +58,98 → −15,96; Bento Mix +164,07 → +95,27; Kit com 2 Mya −430,37 → −462,07. A margem do ML é do SKU (todos os anúncios dele).
- Testado com a Shopee simulada (aceito e recusa parcial, limites, celular e escuro). **Nenhuma alteração real feita pela janela.**
- **Central de ADS (`/ads`), pedido do dono no mesmo dia:** clicar numa campanha da Shopee ou do Mercado Livre (linha da tabela ou
  nome em "Pede decisão", `?c=`) abre direto esta análise, não mais o painel lateral; no ML a janela ganha no topo o atalho "Abrir no
  Mercado Ads". A Amazon segue no painel lateral (não tem janela de análise).

## 5.9.5 Pesquisa de produtos — Mercado Livre (18/out/2026)

Pedido do dono: DEFESA (categorias em que estamos no top 20, todo dia) e DESCOBERTA (varredura
semanal do Pet Shop: buscas em alta e top 20 das categorias em que não atuamos). Só leitura no ML.
- **Token:** o mesmo de sempre — `oauth_tokens_ml` por `user_id` (Ottz 1107117809, SVL 1299638625),
  renovado pelo cron 21 `ml-refresh-token` (`7,37`). A função só lê `access_token`.
- **O que a API dá com o nosso token (testado 18/out):** `/trends/MLB[/cat]` = 50 termos, só
  `keyword` + `url` (sem posição/tipo: a ordem é a posição; pela doc do ML 1–10 maior crescimento,
  11–30 mais desejadas, 31–50 populares). `/highlights/MLB/category/{cat}` = top 20 — funciona até em
  categoria NÃO folha (o Pet Shop inteiro respondeu); 404 = sem ranking (130 das 253 folhas). O top 20
  vem quase todo como **PRODUCT** (catálogo) e **USER_PRODUCT**, pouco ITEM. `/products/{id}` (nome) e
  `/products/{id}/items` (ofertas, preço, vendedor) liberam dados de terceiros. **Não liberam:**
  `/items` de anúncio de terceiro (403) e `/user-products` de terceiro (403) → para esses fica só id +
  posição. `/highlights/MLB/item|product/{id}` dos nossos deu 404 nos testados. Sem token tudo é 401/403.
  Raiz "Animais" = **MLB1071**, que a API chama de **"Pet Shop"**.
- **"Meu" no ranking** = o id do ranking é o nosso anúncio (ITEM), o `catalog_product_id` de um anúncio
  nosso (PRODUCT — anunciamos naquele produto de catálogo, o que não garante ganhar a vitrine) ou o nosso
  `user_product_id`; também se a 1ª oferta do catálogo é de uma das nossas contas.
- **Tabelas** (`pesquisa_ml_*`, snapshot por `data_coleta` = dia BRT; leitura `authenticated`, sem anon;
  só a função escreve): `categorias` (árvore: nivel 0 = Pet Shop, `e_folha`, `monitorar_diario`, `atuo`
  = temos anúncio ativo, `ativa`, `visto_em`), `ranking` (unique data+categoria+ml_id; `e_meu`,
  `meu_conta`, `meu_mlb`), `tendencias` (`category_id 'MLB'` = geral do site), `coleta` (o que já foi
  coletado no dia por modo — torna as rodadas retomáveis; guarda o 404), `produtos` (cache do catálogo:
  20 h no diário, 6 dias no semanal), `meus` (nossos anúncios ativos das duas contas), `execucoes` (log).
- **Edge fn `pesquisa-ml` v1** (fonte em `supabase/functions/pesquisa-ml/`; aceita chave publicável):
  `?modo=descobrir_lideranca[&forcar=1]` (atualiza `meus` via `/users/{id}/items/search` scan +
  multiget e confere o top 20 de cada categoria em que temos anúncio; onde aparecemos →
  `monitorar_diario = true`, **nunca desliga sozinho**), `?modo=diario` (top 20 das monitoradas),
  `?modo=semanal` (árvore → top 20 de todas as folhas → tendências geral + níveis 0, 1 e 2). Orçamento
  de 22 s por chamada; 429/5xx com espera crescente; erro de uma categoria não derruba a rodada.
  1ª passada completa (18/out): 330 categorias, 253 folhas, 2.271 posições, 956 produtos, 1.522 termos —
  em 2 chamadas (a API respondeu rápido).
- **Crons:** 155 `pesquisa-ml-diario` `13,16,19,22 10 * * *` (07h13–07h22 BRT) · 156
  `pesquisa-ml-lideranca` `27,32 5 * * 0` (dom 02h27) · 157 `pesquisa-ml-semanal` (dom 03h03–05h57, fora
  dos minutos cheios). Todos com Bearer publicável.
- **Primeira leitura (18/out), top 20 por catálogo:** Areias Higiênicas 2º (Bento Mix 4kg) e 20º (Kit 2
  Tofu Great Pets); Perfumes 3º (Perfume Macho Pet Clean); Creme Dental 6º; Repelentes Líquidos 6º (Xô
  Gatinho) e 8º (Kit Xixi Sim/Não); Casas 18º (Stone House). Ottz 335 anúncios ativos, SVL 5.
- **Views:** `view_pesquisa_ml_top_monitorado` (hoje × 7 dias antes, com quem saiu),
  `view_pesquisa_ml_defesa` (1 linha por categoria), `view_pesquisa_ml_tendencias` (semana × anterior),
  `view_pesquisa_ml_descoberta` e `_resumo` (folhas com `atuo = false`, faixa de preço). Sem base =
  `sem_base` (1ª semana).
- **Tela `/pesquisa-produtos`** (módulo `ads`, menu Mídia & Canais): abas Defesa · Descoberta · Buscas
  em alta, cada categoria abre o top 20. **Não conferida com login.**
- **Agente diário (18/out, pedido do dono):** `pesquisa_ml_relatorio_diario(p_data)` → jsonb `versao 'v1'`
  (`kpis`, `defesa` = por categoria minha posição hoje × coleta anterior × 7 dias + `acima` (até 3 logo
  acima, com movimento) + `top3` + `novos`/`sairam`; `descoberta` = última varredura (12 categorias em que
  não atuo); `tendencias` = novos/subindo do Pet Shop níveis 0–2 (na 1ª semana, os de maior crescimento);
  `decisoes` prontas — saiu do top, caiu, concorrente novo acima, perdendo na semana; `coleta`). Agente
  `pesquisa_ml` com categoria PRÓPRIA "Pesquisa de produtos" (gatilho `relatorios_agentes_defaults` +
  `view_relatorios_categorias` ordem 4 + `CATEGORIAS` em `relatorios/comum.tsx`); a faixa Hoje passou a 4
  cards (`md:grid-cols-2 2xl:grid-cols-4`). Card `src/components/relatorios/RelatorioPesquisaML.tsx`
  (entrada `pesquisa_ml` em `agentes.ts`). Skill `agentes/agente-pesquisa-ml/SKILL.md` (+ pacote
  `agente-pesquisa-ml.skill`) e tarefa agendada local **`agente-pesquisa-ml-diario`** (07h40, o app sorteou
  07h53; só roda com o app do Claude aberto — os outros agentes rodam fora deste PC). 1º relatório
  gravado à mão em 18/out (id 27).
- **Catálogo × anúncio próprio (19/out, pedido do dono):** `pesquisa_ml_ranking` ganhou
  **`anuncio_proprio`** (o ITEM/USER_PRODUCT do ranking é nosso) e **`participo_catalogo`** (PRODUCT em
  que anunciamos, ou cuja 1ª oferta é nossa); `e_meu` = um OU outro. `pesquisa-ml` **v2** grava as duas.
  A defesa (`view_pesquisa_ml_defesa`, `pesquisa_ml_relatorio_diario`) olha **só `anuncio_proprio`**
  para "minha posição"; o catálogo vem à parte (`catalogos_que_participo`, `melhor_catalogo`; no
  relatório `catalogo[]`, `melhor_catalogo`, `kpis.catalogo_no_top`, e "Logo acima" conta a partir do
  catálogo quando não há anúncio próprio). **Achado:** nas 8 posições em que "aparecíamos" (18/out),
  TODAS eram catálogo em que participamos — nenhum anúncio próprio no top 20. Tela e card mostram
  "nosso anúncio" × "participamos do catálogo".
- **Quanto vende cada produto do Top 20 de Areias — estimativa pelas avaliações (07/dez/2026, pedido do dono).** A API não dá
  vendas de terceiro (`/products/{id}/items` = 403 agora; `/reviews/item/{id}` só para anúncio nosso) e a página pública lida do
  servidor cai na tela de verificação (não contornar). Pelo Chrome logado do dono a página pública entrega: a lista
  `/mais-vendidos/MLB251837` (19–20 produtos), em cada produto a faixa "+N vendidos" (só degraus: +500, +1000, +5 mil, +10 mil,
  +50 mil, +100 mil) e o total de avaliações, e `/noindex/catalog/reviews/{pid}/search?objectId=&siteId=MLB&isItem=false|true&
  offset=&limit=15&order=dateCreated` = avaliações COM TEXTO com a data (para de responder perto de 315; produto MLBU usa o id do
  anúncio com `isItem=true`). **Calibração com a nossa Bumi 4 kg** (os 6 anúncios do 15984 são UM produto de catálogo, MLB70053204):
  37 avaliações em 30 dias ÷ 519 pedidos 10 dias antes = **7,1%** (pela API, por mês de compra: 8,2% ago, 8,8% set, 6,5% out;
  mediana de 12 dias entre compra e avaliação). Pedidos por dia estimados em 07/dez (avaliações de 07/11 a 06/12 ÷ 7,1%): 1º Kadi
  fina ~517 · 2º Granulado Mandioca + Minerais ~291 · 3º–6º 79 a 122 · 7º–11º 42 a 66 · 12º–18º 21 a 39 · 19º ~14 · **Bumi 4 kg
  17** (real: 501 pedidos / 578 unidades em 30 dias; nunca entrou no Top 20 em 51 dias de coleta; melhor semana 205 un).
  Leitura: a Bumi está na linha do 19º–20º; para entrar e ficar (15º–18º) ~30 pedidos/dia; Top 10 ~45 a 65; Top 5 ~80 a 120.
  Margem de erro ±30% (a taxa de avaliação dos concorrentes pode ser outra) e o ML não diz se o ranking conta unidades, pedidos
  ou valor. Banco: `pesquisa_ml_vendidos` (retrato do dia), `pesquisa_ml_avaliacoes_dia` (dia em UTC),
  `pesquisa_ml_vendidos_gravar(categoria, snapshot, series)` (só service_role) e `view_pesquisa_ml_vendas_estimadas`; resumo +
  desfazer em `docs/pesquisa-ml-vendidos.sql`. Coleta diária = tarefa agendada LOCAL do app do Claude
  **`pesquisa-ml-vendidos-diario`** (08h10–08h20; só roda com o app e o Chrome abertos; ~21 páginas de produto + ~80 de
  avaliações por dia; para se o ML pedir verificação). Sem tela no app ainda. Achado: o 2º lugar (catálogo MLB69613562, R$ 24,39)
  é o produto em que o nosso Bento Mix 16452 participava até 24/10 — hoje o anúncio está em outro catálogo (MLB2087917487).
  **Conferência da taxa com outros 12 produtos nossos (07/dez, `/reviews/item/{mlb}` com `buying_date`, compras de ago–out ÷
  pedidos do SKU no ML Ottz):** areias 15983 Mya 4 kg 3,1% (7/227) · 14420 Kit 2 Great Pets 6,0% · 16069 6,6% · 15919 7,9% ·
  15989 8,8% · 15836 10,1% · 16011 11,4%; outras categorias 15227 Xô Gatinho 3,9% · 14563 6,1% · 15102 7,4% · 14560 11,1%;
  Bumi 4 kg 7,6% (71/933). Somados sem a Bumi: **6,5%** (89/1.362; só areias 6,1%). Ou seja, a taxa central confere (as
  estimativas subiriam ~10% com 6,5%), mas entre produtos ela vai de ~3% a ~11%: a margem de ±30% vale para a MÉDIA de um
  grupo de posições; para UM produto isolado o real pode ser de −35% a +100% do estimado. Não servem para calibrar: anúncio em
  catálogo dividido com outros vendedores (14751 = 37%, 14259 = 92%: as avaliações são de todos) e pai de variações (15422, a
  venda cai nos SKUs filhos). A API de avaliações dá 429 fácil: 1 chamada a cada ~1 s (`pg_sleep`) passou.
  **Números reais do painel do vendedor (08/dez, prints do dono — ML › Comparação com a concorrência, "Mês em andamento" =
  01/12 a parte de 07/12, ~7 dias; a nossa linha, 316 vendas / 389 un / R$ 14.837, fica entre o acumulado de 06 e de 07/12 do
  banco).** É ranking de VENDEDOR na categoria, valores dos outros em faixas ("+1.900" = pelo menos): 1º +R$ 179 mil · +3.500
  vendas · +16.700 visitas; 3º +R$ 56,6 mil · +1.900 · +12.100; 12º +R$ 27,1 mil · +640 · +5.100; 24º +R$ 16,2 mil · +300 ·
  +2.100; **nós 26º: R$ 14.837 · 316 vendas · 4.960 visitas · conversão 6,4%** (os outros, vendas ÷ visitas: 12% a 21%). O
  anúncio principal de cada um confere a estimativa: Granulado Mandioca + Minerais +1.900 vendas ≈ 270/dia (estimado 291);
  areia de R$ 70 do 12º +420 ≈ 60/dia (estimado 42, se for o EcoMia); Granulado de madeira +200 ≈ 29/dia (estimado 14, o
  dobro); Kadi fina +2.100 ≈ 300/dia num anúncio (estimado 517 no produto inteiro). Linha de entrada do Top 20 = ~200 vendas
  por semana (~29/dia); a Bumi 4 kg fez 148 pedidos em 01–07/12 (21/dia). Painel do anúncio da Bumi 4 kg (30 dias até 07/12):
  540 vendas / 621 un / R$ 23.622 / conversão 9,1% = os 6 anúncios do 15984 juntos (banco, com cancelados: 538 / 619 /
  R$ 23.539). A queda de 14,7% é a **falta de estoque no Full de 08 a 16/11** (10 pedidos pelo Full em 9 dias; 9,6 pedidos/dia
  no total); nos outros 21 dias foram 21,5/dia, igual aos 30 dias anteriores (21,0). Desde 01/12 quase tudo sai pelo Full
  (146 de 148 pedidos), ~24 un/dia; em 07/12 havia 71 un no Full e nada a caminho.
  **Adestradores = categoria `MLB277779` "Repelentes Líquidos" (Pet Shop > Cães > Adestramento), mesma coleta feita à mão em
  08/dez** (22 produtos gravados em `pesquisa_ml_vendidos`; a tarefa diária NÃO cobre esta categoria; a lista pública tem 18
  produtos e mistura antipulgas e remédio). Taxa de avaliação dos nossos 4 produtos de lá: 9,7% nos últimos 30 dias (38/391)
  e 7,0% em ago–out pela API (49/703) → usado 8% (a view usa a taxa da Bumi, 7,1%, para qualquer categoria). Poucas
  avaliações por produto (9 a 50 em 30 dias): margem de ±40%. Pedidos/dia estimados: 1º Afasta Cães e Gatos Pet Life ~116 ·
  3º a 7º 13 a 22 · 8º a 14º 5 a 14 · **15º a 18º 4 a 7**. Nossos (reais, 30 dias até 07/12): 15102 141 pedidos, 15227 136,
  14563 124, 14560 104 — cada um já no nível do fim da lista, e desde 25/11 em 5 a 15 por dia; nenhum está na lista como
  anúncio próprio (só o catálogo MLB47367435 em que participamos com o 11538, sem venda nossa). Full em 07/12: 15227, 14563 e
  14564 zerados, 15102 com 4, 14560 com 61; o 14563 (só vende pelo Full) parou em 01/12.

## 5.9.6 Pesquisa de produtos — Amazon (19/out/2026)

Fase 2 da pesquisa (pedido do dono). Só LÊ a Amazon (SP-API, token de `oauth_tokens_amazon`, as duas
contas) e grava só `pesquisa_amz_*`. Tela: `/pesquisa-produtos?mkt=amazon` (seletor Mercado Livre |
Amazon; componente `src/components/pesquisa/PesquisaAmazon.tsx`), abas Meus produtos · Concorrentes ·
Oportunidades · Buscas (Brand Analytics). **Não conferida com login.**
- **Tabelas:** `asins` (ASIN acompanhado: nome, marca, `e_meu`, `origem` meu | `termo:<termo>` |
  `brand_analytics`, `ativo`), `bsr` (data × ASIN × categoria; `tipo` subcategoria = classificationRanks,
  grupo = displayGroupRanks, ex. "Pet Shop"), `termos_monitorados` (10 iniciais, o app escreve),
  `brand_analytics` (semana × termo: `rank_busca` + top 3 ASINs com click/conversion share),
  **`meus_skus`** (conta × SKU da Amazon → ASIN → nosso SKU: sem `_FBA`/`FBA-` ou pelo `sku_mapeamento`),
  `coleta` (o que já foi feito no dia — retomável), `relatorios` (estado do Brand Analytics por
  conta/semana), `execucoes`, **`marcas_calibracao`** (Bumi Pet Care, Genérico, Ottz Pet).
- **Edge fn `pesquisa-amz` v3** (fonte no repositório; aceita chave publicável): `meus` (inventário FBA
  das duas contas + Listings da ACZ — a SVL não tem `merchant_token`), `descobrir` (2 páginas da busca do
  catálogo por termo), `diario` (BSR de todos os ASINs ativos, 20 por chamada, 600 ms entre chamadas,
  espera crescente no 429), `brand_analytics[&semana=]` (pede → acompanha → baixa o gzip lendo em fluxo,
  ~100 MB / 300 mil linhas em ~7 s). Semana que a Amazon ainda não liberou volta FATAL "not available
  yet" → `aguardando_dados`, pedida de novo a cada 6 h. Uma conta gravada basta (o relatório é do site).
- **Vínculo ASIN ↔ venda:** `meus_skus.sku_amazon` = `pedido_itens.sku_filho` (SKU cru do vendedor) dos
  `pedidos_validos` da conta (`shop_id` 900001/900002) → `view_pesquisa_amz_vendas30`.
- **Curva BSR → vendas/mês (`view_pesquisa_amz_curva`):** `ln(unidades 30 d) = a + b·ln(BSR médio)`, só
  com **marcas próprias** (de revenda vendemos só uma fatia do ASIN — essa curva saía achatada, b ≈ 0).
  Variações da mesma família dividem o BSR do pai: mesmo BSR = UM ponto, unidades somadas. 3+ pontos e
  −4 < b < 0 = regressão própria (`ok`); 1–2 pontos = inclinação comum medida dentro das categorias com
  2+ pontos, ancorada nos pontos dali (`baixa`); sem ponto nenhum = curva do **grupo "Pet Shop"** pelo BSR
  geral do produto (`*`, `baixa`) — é o único ranking comparável entre subcategorias. A 1ª tentativa de
  `*` (regressão de tudo junto, b −0,32) e a 2ª (constante mediana: 1º de qualquer nicho = 5.800/mês)
  foram descartadas. **Extrapolação limitada:** no máximo 5× melhor que o melhor ponto medido; acima
  disso a estimativa é o valor desse limite com `estimativa_minima` ("≥"). Sem isso o 1º da Areia saía
  com 91 mil/mês. **Areia para Gatos (19/out):** `ln(u) = 11,42 − 1,47·ln(BSR)`, 29 pontos, r² 0,47,
  medida entre BSR 62 e 851 (BSR 100 ≈ 103/mês, 200 ≈ 37); Pet Shop: 39 pontos, b −1,21, r² 0,53.
  Só 1 dia de BSR ainda: a "média de 30 dias" é o BSR de hoje — a curva melhora com o tempo.
- **Views:** `view_pesquisa_amz_meus` (BSR hoje × 7 × 30 dias), `_concorrentes` (top 30 por subcategoria
  ENTRE OS ASINs ACOMPANHADOS — não é o ranking inteiro da Amazon; `melhora_7d`), `_estimativa`,
  `_brand` (última semana, `meu_1..3` = temos anúncio naquele ASIN, inclusive revenda),
  `pesquisa_amz_oportunidades(p_min)` (subcategorias sem ASIN nosso no top 30 com concorrente acima de
  `p_min`/mês; 19/out, X = 100: 37 — ração seca gato/cão, petiscos importados, sachês lideram).
- **Brand Analytics:** ACZ tem acesso (semana 04–10/out gravada: 1.666 termos de pet, em 119 um dos 3 mais
  clicados é ASIN nosso); **SVL recusa** ("A client error occurred…" — provável falta do Registro de
  Marca nessa conta). Filtro de "termo de pet": palavra forte (gato, cão, cachorro, ração como PALAVRA,
  coleira…) ou ambígua com contexto (areia + higiênica/sílica/mandioca, tapete + higiênico…) ou um dos
  ASINs clicados já conhecido (marca: Seresto, Pipicat, Viva Verde). A 1ª versão aceitava "banho",
  "dental", "areia" sozinhas e "ração" dentro de "geração" (Kindle, "coração partido") e trazia 2.850
  termos com lixo. Só os ASINs dos **300 termos mais buscados** entram no `diario` (eram 3.736).
- **Crons (Bearer publicável):** 159 `pesquisa-amz-meus` `22 4 * * 0` (dom 01h22 BRT) · 160
  `pesquisa-amz-descobrir` `26,34,38 4 * * 0` · 161 `pesquisa-amz-diario` `31,34,38,42 9 * * *`
  (06h31–06h42) · 162 `pesquisa-amz-brand` `17,47 11-12 * * *` (todo dia: a Amazon libera a semana com
  2–3 dias de atraso; semana já gravada = a chamada não faz nada).
- 19/out: 1.224 ASINs acompanhados (482 nossos, 325 da busca, 417 do Brand Analytics).

## 5.10 Reembolsos/devoluções Shopee — classificação (24/set/2026)

- **`view_shopee_reembolsos`** — 1 linha por pedido com devolução, extravio,
  "Failed Delivery" ou TO_RETURN; coluna **`classe`** (01 em disputa … 12 em
  retorno) + dinheiro: `valor_reembolsado`, `descontado_vendedor` (−(escrow
  seller_return_refund + débito pós-liberação + escrow negativo)),
  `compensado` (SELLER_COMPENSATE/RETURN_COMPENSATION + crédito da central de
  ajustes por extravio/comprovante — order_sn no FIM da descrição), `cmv`,
  `produto_recebido_em` (devolucoes_recebidas).
- `shopee_devolucoes` ganhou o **detalhe** (`get_return_detail`: `disputa_motivo`
  presente = houve disputa; `solucao` 0 devolve produto / 1 só reembolso;
  `tipo_reembolso` RRBOC antes de concluir / RRAOC depois; logística reversa;
  compensação; frete) e o **escrow ATUAL** (`esc_*`, via
  `get_escrow_detail_batch` 50/chamada). **ARMADILHA:** o `escrow_componentes`
  é foto antiga — em 883 de 1.296 reembolsos foi gravado ANTES da devolução.
  As colunas `esc_*` são escritas só pela `shopee-devolucao-probe` (não mexer
  no escrow_componentes, que é de outra rotina).
- `shopee-devolucao-probe` **v20**: `sync&desde=YYYY-MM-DD` (histórico desde
  fev), `detalhar` (fila `view_shopee_devolucoes_a_detalhar`, cron 124
  `13,43 * * * *`), `escrow` (fila `view_shopee_devolucoes_a_escrow`, cron 125
  `27 */2 * * *`).
- **ARMADILHA:** a compensação por pacote perdido vem na carteira como
  "Reembolso por objeto perdido" com **`classificacao` VAZIA** (204 lançamentos,
  R$ 7,2 mil fev–set) — a view trata como `OBJETO_PERDIDO`. Compensação cai em
  mediana 4 dias (até 15) após o reembolso.
- **Rastreio da IDA (25/set):** o detalhe da devolução NÃO mostra a falha da entrega
  original (o `logistics_status` dele é o da volta). `shopee-devolucao-probe` v22
  `modulo=rastreio-ida` (`logistics.get_tracking_info`, cron 126 `7 10,11,16,20 * * *`)
  grava `ida_*` dos pedidos só-reembolso (e das abertas, ver abaixo). Classificar pelo **CÓDIGO** do evento
  (`DELIVERED`, `FAILED_DELIVERED`) + frase final exata ("Pedido devolvido",
  "Pedido descartado", "Pedido extraviado…") — texto livre engana ("Não conseguimos
  coletar: **Remetente** não preparou" não é devolução). Descrição vem com UTF-8
  duplo (`convert_from(convert_to(x,'LATIN1'),'UTF8')`).
- **`view_shopee_perda_logistica`** (situação 1 descartado/perdido · 2 Shopee diz que
  devolveu, sem entrada no galpão · 2b voltando · 3 falha, não voltou · 4 entregue ×
  "não recebi" · 5 voltou · 6 entregue, reclamação de item · 7 sem evento) +
  **`view_shopee_perda_alertar`** + função **`shopee_alerta_perda_logistica(p_dry)`**
  (posta no #devolucoes via discord-notify, 1× por pedido — `alerta_perda_em`;
  silêncio sem caso novo). Cron do alerta: **NÃO criado** — o dono ainda vai decidir
  o backlog (marcar os acumulados como avisados × soltar ~25/dia).
- **`view_shopee_reembolsos` reescrita com LATERAL (29/set):** agregava a carteira
  Shopee inteira (~42 mil) e o CMV de ~52 mil itens a cada leitura (~6 s); com o
  filtro da `view_shopee_perda_logistica` por cima o planner estimava 1 linha e a
  view de perdas estourava o statement timeout até em `count`. Agora carteira e
  CMV são por pedido (`idx_trans_pedido`, `idx_itens_pedido`): reembolsos 6 s →
  0,13 s, perdas timeout → 0,24 s. md5 idêntico antes/depois (2.892 linhas).
- **Tela `/devolucoes` › aba "Perdas Shopee" (29/set,
  `src/components/DevolucoesShopeePerdas.tsx`):** lê a `view_shopee_perda_logistica`
  paginando de 1.000 em 1.000; chips multi-seleção por situação (padrão 1/2/3 =
  perda), período (desde 10/ago = início das Recebidas · 60 dias · tudo), loja,
  "sem compensação" (padrão); itens/rastreio (ida `shopee_rastreio`, volta
  `shopee_devolucoes.tracking_number`) e foto só dos filtrados; **Planilha (CSV)**
  do filtro atual (serve de lista para o galpão conferir); **"Dar entrada"** abre a
  aba Recebidas já buscando o pedido (prop `buscaInicial`) — ao registrar, o
  pedido vira situação 5 e sai da lista. Só leitura, nenhuma ação na Shopee.
- **Faixa "como no Seller Center" (29/set, pedido do dono):** nas abas "Shopee
  (abertas)" e "Perdas Shopee", cada card mostra **Solução do reembolso**
  (`solucao` 1 = apenas reembolso / 0 = devolução e reembolso), **Status da
  solicitação** (ACCEPTED dentro do `due_date` = "Pendente validação do vendedor ·
  disputa até dd/mm"; fora = "Reembolso concluído") e **Status da entrega** da IDA
  (`ida_*` + `pedidos.opcao_envio`), mais **Status da devolução**
  (`logistica_reversa` com os rótulos do Seller Center — `PICKUP_DONE` = "Postado";
  rastreio `AP…BR` = Correios Logística Reversa) quando o produto volta. Regras em
  `src/lib/shopeeDevolucao.ts`, componente `InfoDevolucaoShopee.tsx`. Sem rastreio da
  ida consultado, a entrega é deduzida de `pedidos.status_pedido` e o texto avisa.
- **Rastreio da ida também nas ABERTAS (30/set, pedido do dono):**
  `view_shopee_devolucoes_a_rastrear` passou a incluir, além de só-reembolso,
  toda devolução REQUESTED/PROCESSING/JUDGING/SELLER_DISPUTE e ACCEPTED ainda no
  `due_date` (antes: só `solucao = 1`, e as com produto nunca tinham "Status da
  entrega"). Fila foi de 1 para 30; 1ª rodada 30/30 gravados em 5 s. Cron 126
  passou a `7 10,11,16,20 * * *` (antes 10,11) — devolução aberta vence em dias.
- **Prazo de disputa ≠ due_date (18/out/2026, print do dono: 3 devoluções "Pendente validação · disputa até
  18-10" que o app já não mostrava):** o `due_date` da Returns API é **abertura + 2 dias**; o "disputa até" do
  Seller Center é `get_return_detail.seller_compensation.seller_compensation_due_date` — 24 a 55 h depois. O app
  usava o `due_date` para filtrar a aba "Shopee (abertas)" e no rótulo "disputa até", e tirava a devolução aceita
  da lista um dia antes. Agora: coluna **`shopee_devolucoes.prazo_disputa`** (gravada pelo `detalhar`,
  `shopee-devolucao-probe` **v26** — fonte agora no repositório), `view_devolucoes_shopee_abertas.prazo_disputa` =
  `coalesce(prazo_disputa, due_date)`, mesma regra em `view_shopee_devolucoes_a_rastrear`, na aba de abertas e em
  `statusSolicitacao` (`src/lib/shopeeDevolucao.ts`). A Shopee só informa o prazo em parte das aceitas (19 de 82
  em 15 dias); sem ele vale o `due_date`. Na hora da correção: abertas dentro do prazo 4 → 8.
- **"Aguardando sua validação" = `compensacao_status = PENDING_REQUEST` (18/out, 2ª rodada):** reembolso aceito sem
  pedido de compensação ao vendedor (vazio ou `NOT_REQUIRED` — ex.: 2610170U790YQUV "não recebi") não tem validação
  nem disputa e o Seller Center não o lista com "Disputar"; o app mostrava todo ACCEPTED dentro do prazo. Agora a aba
  de abertas filtra `status = ACCEPTED and compensacao_status = PENDING_REQUEST and prazo_disputa > now()` (coluna
  nova na `view_devolucoes_shopee_abertas`), o card dos demais aceitos (achados pela busca) diz "Reembolso aprovado
  pela Shopee · sem validação do vendedor", sem botões, e `statusSolicitacao` usa a mesma regra. Aceita ainda sem
  detalhe lido some da aba até o `detalhar` (cron 124, :13/:43) preencher o status.
- Reembolso aceito com o prazo de DISPUTA vencido = "Reembolso concluído", sem botões (o "Aprovar" numa achada pela
  busca voltava "Invalid return status: RETURN_ACCEPTED").
- **Busca na aba "Shopee (abertas)" (18/out, pedido do dono):** campo ao lado dos filtros de loja — pedido,
  solicitação, rastreio ou SKU/produto filtram as abertas; pedido/solicitação/rastreio (6+ caracteres) que NÃO está
  entre as abertas é procurado na `view_devolucoes_shopee_abertas` sem filtro de status e aparece com o selo "fora
  das abertas". Com busca, os cartões de status (validar/disputa) não filtram.
- **Quando o produto devolvido chegou (18/out, pedido do dono):** devolução COM produto (`solucao 0`) que já foi
  entregue ao vendedor fica `PROCESSING` com `logistica_reversa = LOGISTICS_DELIVERY_DONE`, e o prazo que vale é
  o de VALIDAR o produto: `get_return_detail.return_seller_due_date` = chegada + 3 dias (o card mostrava "prazo
  venceu · 11/10" pelo `due_date`). `shopee-devolucao-probe` **v27/v28** grava **`prazo_vendedor`** e
  **`volta_entregue_em`** — `returns.get_reverse_tracking_info`: com `reverse_logistics_status =
  LOGISTICS_DELIVERY_DONE` a hora é `reverse_logistics_update_time` (os eventos só trazem `update_time` +
  `tracking_description`, ex. "Pedido devolvido"); sem isso, `return_seller_due_date − 3 dias`. O rastreio da volta
  só é lido 1× por devolução. `?modulo=volta&return_sn=` = rastreio cru. A view de abertas usa `prazo_vendedor`
  como prazo das não aceitas (`coalesce(prazo_disputa, prazo_vendedor se ≠ ACCEPTED, due_date)`) e o `detalhar`
  relê as `solucao 0` dos últimos 45 dias. Card: selo "devolvido em dd/mm às HH:mm", status "Produto chegou ·
  valide" e prazo "validar: vence em …". Ex.: 26100907HT3QWQ8 chegou 17/10 11h58, validar até 20/10 11h58.
- Achado: "não recebi" (NOT_RECEIPT, RRBOC) = escrow ZERADO — a venda não gera
  receita para nós, mesmo com `frete_responsavel=SHOPEE`. Créditos "perdido no
  ARMAZÉM" são do Full (por item_id/index, não por pedido).

## 5.10.1 Devoluções e reembolsos — reforma (29/out/2026, passos 1 e 2 de 8)

Pedido do dono: aba única com tudo que pede a resposta dele (Shopee + ML), o sistema aprendendo
as respostas e sugerindo; quantificar erros de separação/embalagem por pessoa; NF de devolução
automática da Ottz desde fev/2026 (como a SVL). Plano completo em
`docs/devolucoes-reforma-plano.md`; SQL + rollback em `docs/devolucoes-reforma.sql`
(migrações `devolucoes_reforma_01_banco` / `_01b_causa_ml`). **Só leitura nos marketplaces até aqui.**
- **Espelho das reclamações do ML — `ml_claims`** (PK `claim_id`; `conta` = user_id; `order_id`,
  `pack_id`, tipo mediations/returns/cancel_purchase, stage, status, `reason_id`, `resolucao`,
  **`acoes_disponiveis`** = `players[respondent].available_actions`, `acao_obrigatoria`, `prazo_acao`
  = menor `due_date`, `expected_resolution`, `mensagens_n`/`ultima_msg_*`) + **`ml_claim_mensagens`**
  (PK `hash` do ML; `de`/`para` complainant|respondent|mediator; `texto` = HTML convertido, `html`,
  anexos) + **`ml_claim_motivos`** (catálogo `GET /post-purchase/v1/claims/reasons/{id}`: nome,
  detalhe em pt). Preenchidas por **`ml-devolucao-lookup` v5** `?modulo=claims[&dias=2][&conta=]`
  (abertas todas + tudo que mudou na janela + motivos novos + mensagens; orçamento 45 s — com
  `dias=30` a 1ª rodada cobriu só a Ottz, 115 claims, e a SVL foi na 2ª) e `?modulo=claim&claim_id=`
  (relê uma). Cron **172** `ml-claims-sync` `9,29,49 * * * *` (Bearer publicável). **Armadilha:**
  claim FECHADA também pede ação (`return_review_ok` obrigatória com prazo = validar o produto
  devolvido) — o sync olha as fechadas recentes por isso. Em 29/out: 6 abertas na Ottz, 0 na SVL.
- **`view_devolucoes_pede_resposta`** = fila única Shopee (`shopee_devolucoes` REQUESTED/PROCESSING/
  JUDGING/SELLER_DISPUTE 60 d + ACCEPTED `PENDING_REQUEST` no prazo) ∪ ML (`ml_claims` abertas ou
  com ação), colunas comuns: `marketplace, conta, empresa, case_id, order_sn, acao_esperada`
  (responder · validar_produto · validar_reembolso · aguardando_produto · em_analise ·
  responder_mediador · responder_comprador · reembolsar · abrir_disputa · acompanhar),
  **`precisa_acao`**, `prazo`, `urgencia` (vencido/hoje/amanha/depois), motivo/texto do cliente,
  valor, itens/sku/foto, `tiny_numero`, entrada no galpão (`entrada_em`, `entrada_problemas`,
  `separador`), última resposta e **`causa_provavel`** (`devolucao_causa_provavel(mkt, motivo)` —
  ML pelo `nome` do catálogo: `selected_wrong_product` = cliente, `different_item_other` =
  separação, `different_than_published` = anúncio). ~0,4 s. 29/out: 44 linhas, 28 pedem ação.
- **Histórico que ensina — `devolucao_resposta`** (marketplace, conta, case_id, order_sn,
  motivo/texto do cliente, solução, valor, `causa_interna`, `separador`, `acao`, `texto_resposta`,
  `sugestao_usada` nenhuma|historico|modelo|ia|ia_editada, quem/quando, `enviado`/`resposta_mkt`/`ok`,
  `resultado` preenchido depois pelo sync) + `devolucao_resposta_modelo` (modelos salvos à mão) +
  **`devolucao_causa`** (dicionário: separação item errado/faltando · embalagem furado/vazado/
  quebrado · transportadora não recebido/extravio · produto defeito/validade/anúncio · cliente
  desistiu/não serviu/má-fé · outro). `devolucoes_recebidas` ganhou **`causa_interna`** e
  **`separador`** (= `tags_lote.finalizada_por` pela TAG do pedido, aceita `pack_id` do ML; trigger
  BEFORE INSERT preenche; backfill 174/489). Nada grava em `devolucao_resposta` ainda (passo 3).
- **RPCs** (security definer, `tem_modulo('financeiro')` ou `galpao`): **`devolucao_caso(mkt,
  case_id)`** = o painel do caso em 1 chamada (caso, itens com foto, pedido, Tiny, entrada no galpão,
  separador, respostas anteriores do pedido; Shopee: detalhe + `view_shopee_reembolsos` + outras
  devoluções do pedido; ML: claim + mensagens + envio de devolução); **`devolucao_sugestoes(mkt,
  motivo, causa, acao, texto, n)`** = respostas anteriores parecidas (mesmo motivo 3 pts, causa 2,
  ação 1, resultado favorável 1, `similarity` do `pg_trgm` no texto do cliente ×3; textos iguais
  agrupados com "vezes") + modelos. `pg_trgm` instalada no schema `extensions` em 29/out.
- Grants só `authenticated`/`service_role` (RLS ligado, política `app_*`); nunca anon.
- **Passo 3 — tela (29/out, tarde):** `/devolucoes` ganhou o shell novo (`pm-ui`, `BarraAbas`, filtro Ambas/Ottz/SVL no topo; aba na URL `?aba=resposta|recebidas|nf|perdas`, `empresa` aceita `ambas`). Aba **Pede resposta** = `src/components/devolucoes/PedeResposta.tsx` (faixa Pede ação: vence hoje/venceu, amanhã, produto devolvido a validar, reclamações no ML; recortes Pede resposta · Hoje/vencidos · Validar produto · Tudo em aberto; Shopee+ML; busca; linha com foto, motivo, texto do cliente, selo da ação esperada, prazo, "no galpão", causa provável) e **painel do caso** `PainelCaso.tsx` (RPC `devolucao_caso`: cliente diz + fotos, conversa do ML, produto, situação — Shopee pela `InfoDevolucaoCampos` —, galpão/Tiny/dinheiro, respostas anteriores). Bloco Responder: **causa interna obrigatória** (pré-sugerida pela `causa_provavel`), sugestões do histórico/modelos (`devolucao_sugestoes`, "Salvar como modelo"), Shopee **Aprovar reembolso / Disputar** pelos módulos de sempre da `shopee-devolucao-probe` (agora com o token da sessão), ML = **registrar** o que foi respondido no painel do ML (a escrita pela API é o passo 4); "Só marcar a causa". Tudo grava em `devolucao_resposta` (o front insere; política `app_logado`) e a causa vai também para `devolucoes_recebidas` do pedido. Tipos/chamadas em `src/lib/devolucoes.ts`. A antiga `DevolucoesShopeeAbertas` fica de reserva na `ProtecaoPacking`. Recebidas, NF dos cancelados (= Cancelados antigo, Ottz/SVL pelo filtro) e Perdas seguem com a tela antiga dentro do shell. **Não conferida com login.**
- **Passo 4 — escritas no ML (29/out, fim da tarde): `ml-devolucao-lookup` v6 (deploy 11).** Módulos POST com JSON, sessão de usuário com módulo `devolucoes|financeiro|galpao`, sem `confirmar: true` = prévia (relê a reclamação AO VIVO e devolve as ações aceitas, os percentuais do parcial, o `return_id` e os motivos de falha): **`claim-mensagem`** `{receiver_role complainant|mediator, texto}` → `POST /claims/{id}/actions/send-message`; **`claim-reembolsar`** `{percentual?}` → `expected-resolutions/refund` (total) ou `/partial-refund {percentage}` (parcial, só se `allow_partial_refund`; ofertas em `/partial-refund/available-offers`); **`claim-devolucao`** → `expected-resolutions/allow-return`; **`claim-disputa`** → `actions/open-dispute`; **`claim-review`** `{ok, reason?, message?}` → `POST /post-purchase/v1/returns/{return_id}/return-review` com `{}` (produto OK) ou `[{reason, message}]` (falha; motivos de `GET /returns/reasons?flow=seller_return_failed&claim_id=` — SRF2 avariado e SRF4 produto diferente exigem foto e ficam no painel do ML). Endpoints lidos na doc oficial (developers.mercadolibre.com.mx; o domínio .com.br bloqueia leitura automática). Cada envio é UMA POST (sem retry); a função grava `devolucao_resposta` (acao, texto, causa, enviado, resposta, ok) + `debug_fulfillment` (`modulo ml-claim-acao`, `etapa <claim>:<acao>`) e relê a reclamação. Tela: `src/components/devolucoes/AcoesMl.tsx` — os botões seguem `acoes_disponiveis` (Enviar ao mediador/comprador com o texto do bloco; Aceitar devolução; Reembolsar total; Oferecer parcial com os % do ML; Pedir mediação; Chegou OK / Reportar problema), confirmação em texto antes de cada um, causa interna obrigatória; "respondi pelo painel do ML — só registrar" continua como reserva. **Nenhum envio real feito ainda** — o 1º uso de cada botão é o teste (sem sessão a função responde 401, conferido). Claims da data que recebem ação: 5601836867 (mediador, vence 29/10 14h29), 5596448775 (mediador, 30/10), 5601077141 (comprador/reembolso/mediação), 5599236911 e 5596749728/5574046895 (validar produto devolvido).
- **Passo 6 — aba Resultados (29/out, noite; o dono pediu "puxar antes" do 4b/5/7). SQL + rollback em `docs/devolucoes-resultados.sql` (migração `devolucoes_reforma_02_resultados`).** `view_devolucao_erros` = UMA linha por caso: Shopee = `view_shopee_reembolsos` (devolução, extravio, falha de entrega, TO_RETURN; `classe` dela); ML = `ml_claims` que não são `cancel_purchase` (classe pela `resolucao`: `benefited` complainant + `applied_coverage` = "ML cobriu"; sem cobertura = nós pagamos, produto voltou se `ml_envio_devolucao.status = delivered` ou há entrada em `devolucoes_recebidas` por order_id/pack_id; reembolso = `transacoes_carteira` REFUND_MP do pedido, senão `pedidos.subtotal_produtos`). Colunas de dinheiro: `valor_reembolsado` (o cliente recebeu), `descontado` (de nós), `compensado` (marketplace devolveu), `perda_liquida` = descontado − compensado ("saiu do nosso bolso"), `cmv_perdido` = CMV quando o produto NÃO voltou e o reembolso foi nosso (Shopee classes 03 extraviado / 04 disputa perdida / 09 sem devolução; 06/07 a Shopee bancou e 08 o produto volta, não contam), `perda_total` na RPC = perda_liquida + cmv_perdido (dinheiro + produto — medida pessimista, a confirmar com o dono). `causa` = `devolucao_resposta` > `devolucoes_recebidas.causa_interna` > `devolucao_causa_provavel(motivo)` com `causa_origem` resposta|entrada|provavel; `separador` = `tags_lote.finalizada_por` pela TAG do pedido (order_sn ou pack_id); `sku` = item de maior valor. **RPC `devolucao_resultados(p_de, p_ate, p_empresa)`** (security definer, `tem_modulo` devolucoes|financeiro|galpao, **volatile** porque usa temp tables) → jsonb `totais`, `por_mes` (com `pedidos` de `pedidos_validos` Shopee+ML = denominador), `por_grupo`, `por_causa`, `por_marketplace`, `por_classe`, `por_pessoa` (`pedidos_finalizados` = soma de `tags_lote.qtd_pedidos` da pessoa no período; `erros_nossos` = grupos separação+embalagem), `por_sku` (top 20 com foto), `por_motivo`; **`devolucao_resultados_casos(...)`** = os casos de um recorte (grupo/causa/pessoa/sku, 200 de maior perda). Medido: 6 meses = 0,8 s aquecido (a 1ª leitura com cache frio levou 12 s — o peso é a carteira/CMV por pedido dentro da `view_shopee_reembolsos`); se virar problema, vira MV. **Leitura de mai–out/2026:** 2.850 casos em 55.356 pedidos (5,1%), reembolsado R$ 141 mil, saiu do bolso R$ 91,6 mil, produto não voltou R$ 28 mil, perda total R$ 119,6 mil; por causa provável: transportadora "não recebido" R$ 75 mil (1.587 casos), separação item faltando R$ 29 mil (411), item errado R$ 5,3 mil (172), embalagem R$ 3,8 mil; set/26 foi o pior mês (R$ 41 mil). Nenhuma causa confirmada ainda (0 classificados). Por pessoa: Nikolas 9.445 pedidos finalizados, 79 erros nossos (0,84%); Vinicius 1.496 / 11. Tela `src/components/devolucoes/Resultados.tsx` (aba `?aba=resultados&janela=mes|3m|6m|12m|ano`, padrão 3 meses; cartões, por mês, por loja, por causa expansível por grupo, por pessoa com % de erros, produtos que mais perdem, motivos e "como terminou" recolhidos; clicar numa causa/pessoa/produto lista os casos e o caso abre o `PainelCaso` para confirmar a causa). Tipos e chamadas em `src/lib/devolucoes.ts` (`lerResultados`, `lerCasosResultado`, `casoFilaDeErro`). **Não conferida com login.**
- **"Não recebi" não pede resposta (09/nov/2026, relato do dono com o 2611060KRXW8TDA):** a Shopee devolve o "Não recebi meu pacote" (`reason NOT_RECEIPT`, só reembolso) como `REQUESTED` + `negotiation_status PENDING_RESPOND` — igual a um caso que espera o vendedor —, mas quem analisa é a própria Shopee (Seller Center: "Em análise pela Shopee", Ações "-"). Conferido ao vivo: `get_return_dispute_reason` vem VAZIO nos 4 `REQUESTED` de NOT_RECEIPT testados (prazo vencido ou não) e com motivos nos casos que esperam o vendedor; em 90 dias, 937 NOT_RECEIPT e nenhuma disputa nossa. A `view_devolucoes_pede_resposta` (migração `devolucoes_fila_nao_recebi_em_analise`) passou a dar `em_analise` / `precisa_acao = false` para `REQUESTED` + `NOT_RECEIPT`, e o `prazo` só existe quando é NOSSO: em análise (JUDGING ou não recebi) = sem prazo; `PROCESSING` = só `prazo_vendedor` (o `due_date` = abertura + 2 dias fazia "venceu" aparecer em quem só aguarda o produto). Na data: Shopee pedindo ação 15 → 9.
- **"Não recebi o pedido completo" já vem respondido (09/dez/2026, pedido do dono).** Quando o motivo é Shopee `ITEM_MISSING` (ou ML `missing_item`/`missing_accessories`), o painel do caso (`PainelCaso.tsx` + `src/components/devolucoes/registroSeparacao.ts`, só front) lê a separação do pedido (`separacao_tiny` pelo order_sn ou pack_id, `separacao_log` do pedido e da TAG, `tags_lote`, `impressao_etiquetas`) e mostra o bloco "Registro da separação": quem separou (`tags_lote.finalizada_por`, senão quem marcou embalado), a hora de cada etapa (entrou no lote, etiqueta impressa, impressora confirmou, embalado, lote finalizado), itens e quantidades, peso estimado do pacote (cadastro; kit = composição). Na Shopee, com o caso pedindo resposta, já abre "Disputar" com o motivo 53 ("Enviei o pedido completo", a Shopee exige foto), o texto preenchido só com o que está registrado (+ NF e rastreio do Tiny) e as fotos prontas: a imagem do registro desenhada no navegador (canvas → PNG, `registro-separacao-<pedido>.png`) + as fotos que o cliente mandou (o CDN `mms.img.susercontent.com` libera CORS). Tudo removível; nada vai à Shopee sem o clique e a confirmação de sempre. A foto do Tiny NÃO libera CORS: a imagem usa a miniatura de `produto_miniaturas` (gera na hora pela `produto-miniaturas`). Pedido que não passou pela separação (Full) = aviso, sem anexo. ML: só o texto e o botão "Baixar imagem" (a API de mensagem não manda anexo por aqui). Não conferido com login.
- **Quebra, vazamento, defeito ou pacote violado já vêm respondidos (11/dez/2026, pedido do dono).** Motivos Shopee `SPILLED_CONTENTS`, `DAMAGED_OTHERS`, `FUNCTIONAL_DMG` (= danificado) e `SUSPICIOUS_PARCEL`, `OUTER_DAMAGED_PACKAGE` (= violado); no ML, motivo com damag/broken/defect/leak. O painel do caso (`alegaDanoTransporte` / `textoDanoTransporte` em `registroSeparacao.ts`) preenche o texto "devidamente embalado e saiu íntegro… danificado (ou violado) durante o transporte pela transportadora" com NF e rastreio, e na Shopee já abre "Disputar" no **motivo 55** ("tipo de embalagem/pacote", aceita as fotos do comprador; sem ele, o 1º que a Shopee oferecer) com as fotos do cliente anexadas. Nada é enviado sem o clique e a confirmação. Não conferido com login.
- **Resultados: ressarcimento da Shopee, limite de peso e NF de devolução + variação vendida (08/dez/2026, pedido do dono).**
  SQL + desfazer em `docs/devolucoes-resultados-peso-nf.sql`. (1) **Variação**: a devolução traz só o SKU do anúncio (pai);
  `devolucao_caso` (itens ganharam `variacao`, `sku_vendido`, foto da variação) e a RPC nova **`devolucao_variacoes(pedidos[])`**
  (id ou pack_id → `pedido_itens.sku_filho` → nome da variação no Tiny sem o "<nome do pai> - ") alimentam o painel do caso, a lista
  "A responder" e a aba "No galpão" (lista e conferência). (2) **Limite de peso**: `pedido_peso_envio(pedido)` = peso do pedido
  (cadastro ou peso do nome, o maior; kit pela composição) × limite do envio Shopee (Entrega Rápida 10 kg, Turbo 18, demais 30);
  "item faltando" em pedido acima do limite vira a causa nova **`peso_limite_envio`** (grupo `peso`, `causa_origem = 'peso'`, não
  conta como confirmada nem como erro do separador). 3 meses até 07/12: 35 casos acima do limite, R$ 5,75 mil de perda (30 eram
  "item faltando", antes contados como erro de separação). (3) **Ressarcimento da Shopee**: já estava por pedido no `compensado`
  (objeto perdido, SELLER_COMPENSATE, RETURN_COMPENSATION, crédito da central por order_sn); agora aparece em coluna própria e num
  cartão, junto do crédito por item perdido no ARMAZÉM do Full (`ADJUSTMENT_CENTER_ADD` "armazem", sem pedido: R$ 1,6 mil em 3
  meses, fora da perda). (4) **NF de devolução por caso**: matview **`mv_devolucao_caso_extra`** (por pedido, 400 dias; cron
  `devolucao-caso-extra-refresh` `24,54`) via `devolucao_nf_base(pedido)`: nota de venda (emissor do sistema → `devolucao_hist_notas`
  → `notas_cancelados` → `devolucao_auto`) e devolução autorizada que a referencie (`fiscal_nfe` fin 4 `ref_nfe`, `nfe_emissao`,
  `devolucoes_svl_base` situação 6/7, `devolucao_auto` emitida). `view_devolucao_erros` ganhou no fim `peso_kg`, `limite_kg`,
  `acima_limite`, `nf_estado` (emitida · pendente · na_fila · falta · sem_nota_venda · do_marketplace · fora_regra · aguardando ·
  nao_precisa), `venda_nf`, `devolucao_nf`, `devolucao_em`, `nf_motor_*`; valores dos casos idênticos (md5). `devolucao_resultados`
  ganhou `por_nf`, compensado por mês/causa/loja e os totais novos; `devolucao_resultados_casos` ganhou `p_nf` e `p_peso`. 3 meses:
  718 com NF de devolução, 33 faltando, 10 criadas sem autorizar, 25 sem nota de venda ligada. **Pegadinha:** desde out/2026 o Tiny
  põe a nota referenciada no ITEM (`det/DFeReferenciado`); 2.316 devoluções estavam sem `ref_nfe` — `fiscal-nfe` v3
  (`?modulo=refs`, commit 5d24839) releu dos XMLs guardados, e a importação passou a gravar a referência por item.
- **Próximos passos (plano):** 4b escritas novas da Shopee (contraproposta `returns/offer`) e validar produto, cada uma testada ao vivo com OK do dono · 5 sugestões → IA · 7 motor da Ottz (`devolucao-auto` `?conta=`, série 13, clone > 29 dias) + varredura fev–jun · 8 Perdas no visual novo (a aba Perdas Shopee antiga segue; os Resultados já absorvem a "aba Erros" do plano).

## 5.11 IA · Anúncios — unificação do gerador, Fase 1 (06/out/2026)

Decisão do dono (05/out): o gerador "Anúncio Mágico" (Supabase **`pcob…`**,
clone em `C:\dev\an-ncio-m-gico`) vem para dentro da gestão em 4 fases. Fase 1
= cadastro de prompts e contextos. Plano, SQL e **rollback** em
`docs/ia-fase1-plano.md`.

- **Fonte da verdade:** o **gerador** continua mandando até a Fase 2 (que
  ressincroniza por `id`). A gestão tem uma cópia com os **mesmos ids e
  datas**, conferida por md5 linha a linha (35 templates, 28 regras, 41
  contextos, 8 modelos, 7 canais, 4 faixas, 2 empresas). Não edite os dois
  lados achando que se falam — não se falam.
- **Tabelas** (`ia_*`): `ia_prompt_template` (unique nome+versão; nomes
  `__bkp_*` são backups, escondidos na tela), `ia_prompt_guardrail`,
  `ia_contexto` (escopo global/categoria/marca/sku + `aplica_em[]`:
  briefing/bullet_points/descricao/imagem/titulo), `ia_modelo_imagem` (um
  `padrao` só — índice parcial), `ia_canal_config` + `ia_canal_faixa`,
  `ia_empresa`. Trigger `ia_set_updated_at`.
- **Acesso:** módulo de perfil **`ia`**. RLS em todas via
  **`tem_modulo('ia')`** (security definer, lê `perfis_usuario`; `todos` passa).
  Sem anon. Bucket privado **`ia-contexto`** (mesmas regras; caminho
  `<escopo>/…` ou `sku/<chave>/<uuid>.<ext>`; front usa URL assinada).
- **Leitura pronta:** view `ia_produto` (security_invoker; marca efetiva =
  `coalesce(marca_manual, marca)`, `categoria_caminho` "Gatos -> Higiene… ->
  …", foto da `view_foto_produto`), `ia_contexto_alcance` (quantos SKUs cada
  contexto pega), `ia_chaves_contexto` (datalist do editor) e RPC
  **`ia_contextos_do_sku(sku, aplica_em)`** — mesma regra do
  `contextos_do_sku` do gerador, mas categoria casa por `categoria_caminho`
  e marca compara sem aspas/apóstrofo nas pontas (o gerador tinha "Bumi Pet
  Care'"). Validado contra o gerador: 1.612/1.616 SKUs idênticos; os 4
  diferentes são cadastro (gerador desatualizado ou SKU sem marca/categoria
  na gestão), não regra.
- **Telas:** `/ia/prompts` (abas Templates/Regras/Modelos/Canais+faixas/
  Empresas) e `/ia/contextos` (por escopo, alcance, upload de imagem, "ver
  contextos de um SKU"). Grupo "IA · Anúncios" no menu.
- **Pendente:** os 2 arquivos de contexto de imagem (`sku/15159/…jpg`,
  `sku/15820/…png`) existem só no bucket do gerador — o dono sobe pela tela.

## 5.11.1 IA · Anúncios — Fase 2: geração na gestão (09/out/2026)

Decisões do dono (09/out): **começar do zero** (o histórico do gerador — 15
rascunhos, 58 imagens — fica lá como arquivo), só produto do Tiny (sem produto
manual), entrada pelo **Catálogo** (botão "Gerar anúncio" na linha, só com o
módulo `ia`) + lista `/ia/anuncios`, fila de imagem **encadeada + rede de
segurança de 5 min**, comparar modelos fora. Envio ao Tiny = **Fase 3** (aqui
aprovar só marca a etapa). Plano em `docs/ia-fase2-plano.md`; SQL + rollback em
**`docs/ia-fase2-migracao.sql`**; código das fns em **`supabase/functions/`**
(`ia-anuncio`, `ia-imagem-worker`, comum em `_shared/ia.ts` — deploy via MCP com
o arquivo `../_shared/ia.ts` junto).
- **Tabelas:** `ia_produto_extra` (público-alvo, frete adicional, embalagem e a
  foto real CONGELADA `foto_ref_path` em `ia-anuncios/ref/{sku}/…` — uma fonte só;
  o gerador tinha três), `ia_briefing` (1 por SKU), `ia_rascunho` (= draft),
  `ia_prompt_imagem` (sku+tipo; `editado_mao` nunca é sobrescrito sem forçar),
  `ia_rascunho_imagem`, `ia_etapa` (texto|imagem; pendente→na_fila→gerando→gerado→
  aprovado/rejeitado/erro; `proxima_em` = backoff). RLS `tem_modulo('ia')`;
  `ia_etapa` só leitura no app (muda por RPC/edge fn). Bucket privado `ia-anuncios`.
- **RPCs:** `ia_calcular_preco`/`ia_analisar_preco` (custo = **`view_cmv_efetivo`**,
  regra da gestão, kit pela composição; + frete/embalagem do `ia_produto_extra`;
  faixas `ia_canal_faixa`, imposto `ia_empresa`), `ia_etapa_aprovar/rejeitar`,
  `ia_imagem_fila_pegar` (SKIP LOCKED, devolve `gerando` > 5 min, respeita
  `proxima_em`), `ia_fila_vigiar()` (cron `ia-fila-vigiar` `2-59/5`: só chama o
  worker se há imagem parada; sem pendência não faz nada). Triggers: texto →
  etapa texto (hash; texto editado depois de aprovado volta para revisão) e etapa
  → status da imagem.
- **Edge fns:** `ia-anuncio` (`briefing`, `texto`, `prompts-imagem`, `imagens` =
  só enfileira + 3 workers, `foto-ref`; JWT de usuário + `tem_modulo('ia')`
  checado no código) e `ia-imagem-worker` (1 imagem por chamada, encadeia;
  Gemini `generateContent` 1:1 / OpenAI `images/edits` 1024; 3 tentativas com
  espera 2 min × tentativa). Correções levadas do gerador: capa com
  `[CONFIRMAR` recusada também no servidor; barra vazia = "sem barra" (o gerador
  mandava um exemplo que saía impresso na arte); contextos baixados 1× por
  chamada; prompts de imagem 4 por vez (antes todos juntos → 429).
- **Secrets que o dono cadastra (nunca no chat):** `ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY` (modelo padrão `gpt-image-2.5-sunburst`), `GOOGLE_API_KEY`
  (só se ativar modelo Gemini). Opcional `MODELO_TEXTO`.
- **Front:** `/ia/gerar?sku=&canal=&empresa=&r=` (`src/components/ia/anuncio/`:
  `ProdutoTopo` — foto de referência com troca/upload, dados extras; `EtapaTexto` —
  texto editável, refazer com observação, briefing, preço com análise;
  `EtapaFotos` — plano de fotos, formulário de capa, prompts editáveis, geração e
  revisão com polling de 3 s só com fila andando e aba visível) e `/ia/anuncios`.
  Tipos/chamadas em `src/lib/iaAnuncio.ts`. Quem tem só o módulo `ia` cai em
  `/ia/anuncios` ao entrar.
- **Catálogo (`/produtos`):** carregava só 1.000 dos 2.321 produtos (busca no
  navegador não achava a outra metade) — agora pagina de 1.000 em 1.000.
- **Estado em 10/out/2026:** migração `ia_10_geracao` APLICADA (sábado 12h47, banco
  parado) e cron **152** `ia-fila-vigiar` (`2-59/5`) ligado. Falta o dono cadastrar os
  secrets e o 1º teste real (nenhuma geração foi feita ainda). Ordem combinada com o
  dono (10/out): **primeiro a lógica e o layout, depois as integrações** (chaves de IA,
  envio ao Tiny).

## 5.11.2 IA · Anúncios — preço pelo histórico e catálogo (10/out/2026)

Pedido do dono: o preço usa "o conhecimento que temos" (margens e taxas dos pedidos) e a
lista de Anúncios "replica o catálogo ativo". Migrações `ia_11_preco_historico_catalogo` e
`ia_12_taxa_faixas_finas`; SQL comentado + rollback em `docs/ia-fase2b-preco-historico.sql`.
- **Histórico (2 tabelas, preenchidas 1×/dia):** `ia_historico_atualizar()` (cron **153**
  `ia-historico`, `23 9 * * *` = 06h23 BRT; ~8 s; lê a `view_margem_pedido_v2` UMA vez para
  temp tables) grava **`ia_hist_taxa_faixa`** (canal × empresa × faixa de preço: `n`,
  `taxa_med`, p25/p75 e **`taxa_suave`/`n_suave`**) e **`ia_hist_sku_canal`** (SKU vendido ×
  canal × empresa: unidades 30/120 d de todos os pedidos; preço unitário mediano e do último
  pedido, `mc_pct` = soma margem ÷ soma venda e taxa — estes de pedidos de 1 SKU só).
  Canais/empresas nos códigos da IA (`shopee`, `mercado_livre`, `amazon`, `tiktok`;
  `ottz`/`svl`; empresa `'*'` = as duas; faixa `0` = canal inteiro).
- **Taxa do canal** = `(venda − recebido_estimado) ÷ venda` do pedido de 1 SKU e 1 unidade
  (tudo que o marketplace desconta: comissão, tarifa fixa, frete do vendedor). Faixas FINAS
  (`ia_faixa_preco`/`ia_faixas`: R$ 5 até 100, R$ 10 até 200, R$ 50 até 500) e a taxa de
  cada faixa é a média ponderada com as vizinhas a ±15% do preço, **sem atravessar R$ 80**
  (degrau real de Shopee/ML). 1ª versão tinha 6 faixas largas e a mediana criava degrau
  artificial (ML sugeria R$ 50,00 "com 28% de margem"). Regressão fixo+% por faixa foi
  testada e descartada (produtos se concentram em poucos preços: r² baixo, coeficientes
  absurdos).
- **`ia_faixas_taxa(sku, canal, empresa)`** → por faixa: `pct`, `fixo`, `fonte`, `nivel`, `n`.
  **Shopee = `shopee_tarifa_vigente()`** (a MESMA tabela das telas de promoção: 20% + R$ 4,50
  etc.). Demais, do mais específico ao mais geral: faixa da empresa (`n_suave` ≥ 15) → faixa
  das duas empresas → mediana do canal (`nivel='canal'`, a tela avisa "estimativa fraca") →
  `ia_canal_config.comissao_pct` cadastrada → erro "sem pedidos deste canal". Se o produto já
  vende no canal (≥ 5 pedidos de 1 un.), as faixas são multiplicadas por
  `taxa do produto ÷ taxa do canal no preço dele` (limitado a 0,6–1,6; `nivel='sku'`) — leva
  peso/categoria/frete próprios do produto para outros preços.
- **`ia_calcular_preco` / `ia_analisar_preco`** reescritas sobre isso (mesmas chaves de
  antes + `fonte_taxa`, `nivel_taxa`, `amostra`, `faixa_min/max` e `historico` = como o
  produto vende hoje naquele canal). Percorre as faixas em ordem e aceita a 1ª em que o
  preço cabe (`greatest(preço, piso da faixa)`). **`ia_canal_faixa` ficou sem uso** (não
  apagada). Temu/Shein/Olist não têm pedido com repasse na gestão → sem preço sugerido até
  cadastrar `comissao_pct`. Margem alvo segue em `ia_canal_config.margem_alvo_pct` (17,5%).
  Conferido no 15984: Shopee Ottz R$ 42,10; ML Ottz vende a R$ 36,99 com 8,5% de margem →
  sugerido R$ 45,00; Amazon Ottz R$ 37,23.
- **Limite conhecido:** produto NOVO no canal usa a taxa média da faixa de preço — não
  enxerga peso (frete do ML/Amazon varia com ele). Próximo refinamento = faixa × peso.
- **Tela `/ia/anuncios` = catálogo ativo** (RPC **`ia_catalogo(busca, marca, situacao,
  sem_canal, ordem, offset, limit)`**, security definer + `tem_modulo('ia')`, ~0,3 s):
  produtos `ativo` e não arquivados (2.318), com custo, unidades 30 d, selos "onde vende
  hoje" (canal · empresa · preço · margem real) e os rascunhos de IA. Filtros na URL:
  situação (sem anúncio / em andamento / pronto, com contagem), marca, "ainda não vende em
  <canal>", ordem; 50 por página. Tudo no banco — nada de filtrar no navegador.
- **Tela `/ia/gerar`:** bloco **Preço** (`PainelPreco.tsx`) aparece SEMPRE, antes de existir
  rascunho: sugerido, conta aberta, de onde veio a taxa, "analisar o preço que vou praticar"
  e a tabela "como este produto vende hoje" por canal. **"Escrever à mão"** (RPC
  `ia_rascunho_criar`) cria o rascunho sem IA — dá para percorrer texto e fotos sem as
  chaves cadastradas.
- **Teste de RPC que exige login, sem login:** `set_config('request.jwt.claims',
  json_build_object('sub', <user_id>, 'role','authenticated')::text, true)` na mesma consulta
  (só leitura). Função `stable` chamada na MESMA instrução que a função que grava não vê o
  que ela gravou (snapshot) — conferir em consulta separada.

## 5.11.3 IA · Anúncios — referências na tela, preço por margem e estudo de publicação direta (10/out/2026)

- **Referências e instruções na tela do anúncio** (`anuncio/Referencias.tsx`, bloco em
  `/ia/gerar`): lista o que vale para o SKU (regra do banco `ia_contextos_do_sku`, uma chamada
  por uso) e deixa **subir arquivos** (JPG/PNG/WEBP/PDF, vários de uma vez; imagem > 3 MB é
  reduzida a 2.000 px no navegador) ou **escrever instrução**, com papel (identidade visual,
  referência do produto, ficha técnica, diretriz), alcance (só o produto ou toda a marca) e uso
  (textos e/ou imagens). **Sem tabela nova:** é o cadastro de `/ia/contextos` (`ia_contexto` +
  bucket `ia-contexto`, caminho `sku/<sku>/<uuid>` ou `marca/<uuid>`). Categoria/global só se
  editam em `/ia/contextos`.
- **Quem recebe o quê:** texto e prompts (Claude) recebem imagem e PDF. Modelo de imagem:
  Gemini recebia as imagens de contexto; **a OpenAI (modelo padrão) NÃO** — só a foto real, e o
  anexo virava a nota "(anexo nao suportado)". `ia-imagem-worker` **v2 (no repositório)** manda
  até 4 imagens de contexto como `image[]` do `images/edits` e, se a OpenAI recusar (400),
  refaz só com a foto real. **No ar desde 12/out** (deploy 3). PDF nunca vai ao modelo de imagem.
- **Preço por margem:** `ia_calcular_preco(sku, canal, empresa, p_margem default null)` e
  `ia_analisar_preco(..., p_preco, p_margem default null)` (migração `ia_13_preco_por_margem`;
  as assinaturas antigas foram removidas — chamada com 3 argumentos nomeados continua valendo).
  Sem margem = `ia_canal_config.margem_alvo_pct`. Na tela: campo "Margem que eu quero" +
  atalhos 10/15/20/25/30% + "padrão do canal"; o caminho inverso (preço → margem) é o
  "Analisar". A margem escolhida é salva em `ia_rascunho.memoria_calculo.margem_desejada`
  junto com o preço.
- **Publicação direta (estudo, `docs/ia-fase3-publicacao-direta.md`):** edge fn
  **`anuncio-publicar-sonda`** v1 (só leitura, `?mkt=shopee|ml|amazon|tiktok`; a única chamada
  não-GET é o validador `/items/validate` do ML). Resultado: módulo de produtos **liberado nos
  quatro canais** com os nossos apps. Shopee = o mais simples (sem atributo obrigatório nas
  categorias testadas; marca obrigatória aceita "Sem marca"; peso e **dimensões** obrigatórios;
  dá para criar NÃO LISTADO). ML = conta no modelo novo (User Products: exige `family_name`),
  BRAND obrigatório, GTIN condicional, validador funciona. TikTok = dimensões do pacote
  obrigatórias, depósito conhecido. Amazon = esquema por tipo de produto (`ANIMAL_LITTER`: 105
  campos, 6 obrigatórios), o mais trabalhoso. **Escrita não testada.** O que decide é o
  **vínculo com o Tiny** (estoque e pedido): anúncio criado direto precisa casar com o produto
  do Tiny pelo SKU — a conferir com 1 anúncio de teste. Faltam na gestão: dimensões, EAN, NCM,
  origem (o Tiny tem). Recomendação: piloto com 1 produto na Shopee Ottz, não listado.
  **Aguardando decisão do dono** (caminho A/B/C e autorização do 1º teste de escrita).

## 5.11.4 IA · Anúncios — texto pela OpenAI e 1ª ligação das chaves (12/out/2026)

O dono não conseguiu entrar na Anthropic e pediu para começar só com o GPT.
- **Provedor de texto automático** (`_shared/ia.ts`): com `ANTHROPIC_API_KEY` → Anthropic (como
  antes); sem ela → **OpenAI** com a `OPENAI_API_KEY` (a mesma das imagens). Forçar: secret
  `IA_TEXTO_PROVEDOR` = `openai`|`anthropic`. Modelo da OpenAI: secret `MODELO_TEXTO_OPENAI`;
  sem ele, a função lista os modelos da chave e usa o GPT numerado mais novo sem sufixo
  (`resolverModeloTexto()` — hoje **`gpt-5.5`**; o nome real fica em `ia_rascunho.modelo_texto`).
  O `modelo` dos templates (`claude-sonnet-4-6`) só vale com a Anthropic. `claude()` manteve o
  nome, mas roteia: `claude-*` → Anthropic, o resto → `chat/completions` (imagem = `image_url`
  data-URL, PDF = `file`; `max_completion_tokens` folgado e `reasoning_effort: low`, com
  repetição sem o parâmetro se o modelo recusar).
- **Diagnóstico sem login:** `POST ia-imagem-worker` com corpo `{"status": true}` (chave
  publicável) → quais secrets existem (só verdadeiro/falso), modelo de texto escolhido, modelos
  de imagem que a chave enxerga e se o padrão existe. Medido em 12/out: só `openai` cadastrada;
  texto `gpt-5.5`; imagem padrão `gpt-image-2.5-sunburst` existe. O campo `fonte_sha256` **não
  funciona** (a função não lê o próprio código no runtime) — ignorar; a conferência do deploy foi
  feita baixando o que está no ar (`get_edge_function`) e comparando com o repositório: idênticos.
- **Deploy:** `ia-anuncio` e `ia-imagem-worker` na versão 3, iguais ao repositório. O arquivo
  comum é enviado nas DUAS com o nome `../_shared/ia.ts` — mudou o comum, republica as duas.
- **Ainda sem teste real:** a geração de texto e de imagem exige login com o módulo `ia`; o 1º
  teste é do dono pela tela. Erros ficam em `ia_rascunho.erro` / `ia_etapa.erro` e nos logs das
  funções (`ia_imagem_gerada`, `ia_imagem_falhou`, `ia_imagem_extras_recusadas`).

## 5.11.5 IA · Anúncios — fotos uma a uma e envio direto à Shopee (12/out/2026)

1ª geração real feita pelo dono em 12/out (SKU 16170, texto pelo `gpt-5.5`, 5 imagens aprovadas).
- **Fotos (`EtapaFotos.tsx`):** cada tipo tem uma linha de explicação (`DESCRICAO_FOTO` em
  `src/lib/iaAnuncio.ts`, resumo dos templates `imagem_*`; tipo novo sem descrição só não mostra
  a linha) e botões próprios **prompt** e **imagem/refazer** — uma foto por vez. Os botões de
  baixo seguem fazendo as marcadas. Pela linha, o prompt existente é reescrito, menos o editado
  à mão (esse só com a caixa "refazer os que já existem").
- **Bloco "3 · Enviar anúncio" (`Publicar.tsx`):** cartões Shopee (disponível), Mercado Livre,
  TikTok e Amazon (em preparação). O rascunho é POR canal — o cartão de outro canal só troca o
  canal da tela.
- **Edge fn `anuncio-publicar` v1** (JWT de usuário + `tem_modulo('ia')` conferido no código;
  fonte no repositório): `previa` (só leitura: banco, Tiny e Shopee) e `enviar` (`confirmar:
  true`). Só **Shopee**, anúncio **simples** (um SKU, sem variações). Loja pela empresa do
  rascunho (ottz → 522186766, svl → 759046323). Monta: título (≤ 120), descrição = texto +
  bullets (10–5.000), preço = `preco_aprovado` ou sugerido, até 9 fotos APROVADAS (capa na
  frente), `item_sku` = nosso SKU, categoria = `category_recommend` pelo título (nomes da
  `get_category`; a pessoa pode trocar), **marca e canais de envio copiados de anúncios que a
  loja já tem** (marca: outro anúncio da mesma marca; sem achar → "Sem marca", com aviso), peso e
  dimensões = digitado → `ia_produto_extra` → **Tiny ao vivo** (`GET /produtos/{id}`.`dimensoes`,
  conta ottz) → `produtos.peso_bruto`. Estoque inicial padrão **0** e **fora do ar** (`UNLIST`)
  por padrão: o Tiny só manda estoque depois de ligar o anúncio ao produto pelo SKU — vínculo
  ainda **não conferido**. Exige texto aprovado e ≥ 1 foto aprovada. Envio: sobe as fotos
  (`media_space/upload_image`, assinatura pública com queda para a de loja) e chama
  `product/add_item` **sem repetição**. Rascunho já publicado só vai de novo com `de_novo`.
- **`ia_publicacao`** (migração `ia_14_publicacao`): um registro por envio (estado
  enviando/publicado/erro, `item_id`, `url`, `enviado`, `resposta`, quem). Só a função grava;
  o app lê. `ia_produto_extra` ganhou `peso_kg`, `comprimento_cm`, `largura_cm`, `altura_cm`,
  `gtin`, `ncm` (as medidas conferidas ficam salvas para o próximo anúncio do produto).
- **Não testado:** nem a prévia nem o envio rodaram (exigem login). O formato do `add_item` e
  do upload de imagem vem da documentação — se a Shopee recusar, a resposta crua fica em
  `ia_publicacao.resposta` e a mensagem aparece na tela.
- **Imagem sem prompt saía crua (12/out, mesmo dia):** há DOIS caminhos de imagem. Com prompt
  escrito (`ia_prompt_imagem`, feito pelo `meta_prompt`) sai o infográfico com título e destaques.
  Sem prompt, o worker usa o template `imagem_*` puro — e os de lifestyle/detalhe/ângulo/kit
  diziam "Sem texto sobreposto". O botão "imagem" por linha deixou esse 2º caminho a um clique
  (a 1ª Lifestyle do dono saiu sem texto). Além disso capa sem prompt é recusada pela função
  ("nenhuma foto a gerar", sem dizer por quê). Corrigido: (1) o front **escreve antes o prompt
  das fotos que não têm** (uma ou várias) e só então enfileira; (2) o erro mostra o motivo de
  cada foto pulada; (3) regra nova `inst_imagem_texto_vantagem` (`ia_prompt_guardrail`,
  instrução `IMAGEM:`): fora a principal e as capas, toda imagem leva texto apontando vantagem
  ou uso, e prefere cenário de uso a fundo branco (pedido do dono); (4) templates
  `imagem_lifestyle`, `imagem_detalhe`, `imagem_angulo` e `imagem_kit` ganharam a **versão 2**
  (v1 desligada, não apagada) pedindo o texto. `imagem_principal` segue sem texto (regra dos
  marketplaces para a foto de catálogo).
- **Sem etapa de confirmação (12/out, pedido do dono):** a capa era barrada quando o prompt
  trazia `[CONFIRMAR: …]` (peso ilegível na foto, barra não informada). Agora "imagem" = prompt +
  imagem direto. `ia-anuncio` **v3 (deploy 4)**: `semConfirmar()` troca o campo marcado pela opção
  neutra (peso: "nao citar peso na arte"; barra/faixa/ícones: "sem …"; outro marcador vira "nao
  escrever nada sobre isto") ao SALVAR o prompt e, para prompt antigo, ao ENFILEIRAR (regrava a
  linha). O `meta_prompt_imagem` ganhou a **versão 2** (v1 desligada): não pede mais `[CONFIRMAR]`
  e proíbe marcador entre colchetes. Motivo de nunca deixar o marcador ir adiante: o gerador de
  imagem desenha na arte tudo o que está escrito no prompt.
- **Capas — regras do dono (12/out, com 4 capas de exemplo):** (1) capa padrão **não leva
  benefícios** (nada de ícones/selos/frases de vantagem; só se o operador informar ícones);
  (2) o título nunca é faixa colada no topo: é um **selo flutuante** (placa arredondada com
  margem das bordas, cenário aparecendo em volta), desenhado na identidade da marca/produto —
  cores da embalagem, tipografia display pesada, linha de cima = tipo de produto, linha de baixo
  numa 2ª placa contrastante = diferencial, 1–2 acentos ligados ao produto (folhas, gotas); o
  texto vem do NOME do produto, nunca de benefício; (3) a barra inferior também flutua, em
  pílulas com um ícone do tipo de embalagem antes de cada valor. Onde está: templates
  `imagem_capa_shopee_basica`, `_shopee_livre`, `_ambientada_texto`, `_ambientada_shopee` na
  **versão 2** (blocos SELO DE TÍTULO / BARRA INFERIOR / SEM BENEFÍCIOS; v1 desligada);
  `meta_prompt_imagem` **versão 3**; `ia-anuncio` **deploy 5** (`blocoOperador`: ícones vazios =
  "sem icones" — antes mandava "escolha 3 a 5 benefícios do briefing", origem dos ícones na capa
  das Dedeiras; título vazio = a IA escreve pelo nome, ou MENOR PREÇO / DA SHOPEE nos estilos
  Shopee; `|` no título separa as duas linhas). Estilos 2 (ML fundo branco) e 5 (sem texto) não
  mudaram. Efeito ainda não visto numa imagem gerada.
- **Atualizar anúncio existente (12/out, pedido do dono) — `anuncio-publicar` v2:** dos 2.318
  produtos ativos, 1.635 já têm anúncio em algum canal (Shopee Ottz 1.314, Bumi 1.042, ML 342,
  TikTok 106) — criar para eles duplicaria. `?modulo=existentes {sku}` (só banco) devolve onde o
  SKU já está anunciado: Shopee por loja (`shopee_anuncios.sku_pai` = anúncio próprio;
  `shopee_anuncios_variacao.sku` = variação de um anúncio maior, com `model_id`), `ml_anuncios`
  e `tiktok_produtos`; a Amazon não tem espelho. Os cartões do bloco 3 mostram "já anunciado /
  ainda não anunciado" por loja. **`opcoes.modo`**: `atualizar` é o PADRÃO quando o SKU já tem
  anúncio na loja do rascunho (senão `criar`). Atualizar = `product.update_item` só com os campos
  marcados (`opcoes.campos`: título, descrição e fotos ligados por padrão; **preço desligado por
  padrão** → `product.update_price`, por variação quando o anúncio tem variações). A prévia lê o
  anúncio AO VIVO e mostra hoje → vai ficar; o estado anterior (título, descrição, ids das
  fotos, preço) fica em `ia_publicacao.enviado.antes`. Avisos: anúncio com variações (texto e
  fotos valem para todas), fotos substituídas, descrição "extended" vira só texto, preço ×
  promoção. `ia_publicacao.operacao` (`criar`|`atualizar`, migração `ia_15`). A trava "já foi
  enviado" vale só para criar. Atualização mexe em anúncio NO AR — sempre com a confirmação da
  tela. **Não testado** (nem prévia nem envio do modo atualizar rodaram).
- **Fotos no modo atualizar NÃO substituem mais em bloco (`anuncio-publicar` v3, pedido do dono
  ao ver a 1ª prévia: 7 fotos atuais seriam trocadas por 1):** `opcoes.fotos = {manter: [image_id
  das atuais], novas: [caminho das aprovadas], posicao: inicio|fim}`. Padrão: TODAS as atuais
  ficam e todas as novas entram (no início se a 1ª nova é capa; senão no fim). Na tela, as fotos
  do anúncio e as novas são clicáveis (manter/tirar, incluir/não), com a escolha da posição e a
  fila final; a conferência se refaz sozinha 0,7 s depois do último clique. Limite de 9 fotos e
  "nada muda" viram pendência. A lista enviada mistura os `image_id` que já eram do anúncio com
  os das fotos novas recém-subidas — reaproveitar id antigo no `update_item` ainda não foi
  testado.
- **Mercado Livre (12/out, pedido do dono) — `anuncio-publicar` v4 (NO AR desde 12/out à
  tarde, com o OK do dono; o que subiu foi conferido por sha256 contra o repositório,
  `a63a0d8b…431fe2`).**
  Rascunho com canal `mercado_livre`; conta pela empresa (ottz 1107117809, svl 1299638625),
  token sempre DA CONTA. Mesma tela e a mesma conferência da Shopee (`Envio` em `Publicar.tsx`
  serve aos dois; textos/limites mudam pelo canal; `previa.limites`). O que a sondagem
  (`ml-anuncio-sonda`, só leitura + validador) mostrou e a função segue:
  - As duas contas estão no modelo **User Products**: o corpo de criação leva **`family_name`**
    e **NÃO pode levar `title`** (`body.invalid_fields`); o ML monta o título final.
  - Obrigatório: BRAND (+ o que a categoria pedir com `tags.required`, ex. MODEL), as medidas
    da embalagem `SELLER_PACKAGE_HEIGHT/WIDTH/LENGTH` ("31 cm") e `_WEIGHT` ("450 g"),
    `SELLER_SKU` = nosso SKU. Código de barras: `GTIN` ou `EMPTY_GTIN_REASON` (17055160 "não
    tem código cadastrado"; 17055159 "kit ou pack" para produto tipo K) — em algumas
    categorias (ex. MLB178927) o motivo NÃO é aceito e o GTIN é exigido.
  - `shipping` pode ir `{mode: me2, local_pick_up: false, free_shipping: false}`; `sale_terms`
    (garantia do vendedor, 30 dias) é opcional. Preço ≥ ~R$ 79 → o ML põe frete grátis
    obrigatório (aviso).
  - **`POST /items/validate` devolve 400 "Validation error" mesmo quando só há `warning:`** —
    aceito = nenhuma causa `type: error`. `shipping.lost_me1_by_user` e
    `shipping.free_shipping.cost_exceeded` aparecem em todo anúncio nosso: ignorados. A prévia
    de criar passa o corpo no validador (fotos como URL assinada de 15 min) e os erros viram
    pendência.
  - Categoria: `/sites/MLB/domain_discovery/search?q=título` (também adianta características);
    limites em `/categories/{id}` (`max_title_length` 60, `max_pictures_per_item` 12);
    características em `/categories/{id}/attributes`. Tipo de anúncio padrão = o que a conta
    mais usa (Ottz: 256 Clássico × 81 Premium).
  - Existentes: **ao vivo** por conta, `/users/{id}/items/search?seller_sku=` + multiget (a
    gestão só espelha a Ottz em `ml_anuncios`). `existentes` devolve `mercado_livre_lojas
    {ottz, svl}` (null = não deu para consultar) além do `mercado_livre` antigo. Um SKU pode
    ter vários MLB (15984 tem 6, 3 de **catálogo**): a lista traz primeiro os editáveis.
  - Criar: fotos por `POST /pictures/items/upload` → `POST /items` (sem repetição) → **pausa**
    (`PUT {status: paused}`, padrão; o ML não cria pausado e exige estoque ≥ 1) → descrição
    (`POST /items/{id}/description {plain_text}`). Se a pausa ou a descrição falharem, o
    anúncio fica criado e o aviso aparece em destaque.
  - Atualizar: um passo por vez, para no primeiro que o ML recusar — fotos (`PUT /items/{id}
    {pictures: [{id}]}`, mesmo seletor manter/novas/posição), descrição (`PUT
    …/description?api_version=2`), título (**desmarcado por padrão**; pendência se o anúncio
    já vendeu; tenta `family_name` e depois `title`) e preço (desmarcado por padrão). Anúncio
    de catálogo: só preço. Anúncio com `variations` (modelo antigo): sem fotos/preço.
  - `ia_publicacao`: `canal 'mercado_livre'`, `shop_id` = user_id da conta, `item_id` = MLB,
    resposta enxuta (o corpo inteiro do ML tem ~15 kB e o banco está no teto).
  - **Limite de unidades por compra NÃO se altera pela API (testado 14/out/2026, com o OK do
    dono):** é o termo de venda `PURCHASE_MAX_QUANTITY` ("Quantidade máxima de compra"; 8 dos 20
    anúncios mais vistos da Ottz têm 1, 2 ou 15). A categoria o marca `read_only`/`hidden`; o
    validador recusa na criação e o `PUT /items` recusa a troca (1 → 2 no MLB7659304960:
    `sale_term.not_allowed`, nada mudou). Regravar o MESMO valor volta 200 — não prova nada. Dá
    para LER (multiget com `attributes=sale_terms`); mudar só no painel do ML. Sonda:
    `ml-anuncio-sonda` v5 `?teste=limite&mlb=[&valor=]` (expira em 15/out).
  - **Não testado ao vivo:** nenhum `enviar` (criar ou atualizar), o upload de foto, a troca de
    título e se anúncios da mesma família compartilham fotos.
- **Próximos:** TikTok, Amazon; anúncio com variações na Shopee.

## 5.11.6 IA · Anúncios — aproveitar o que já foi gerado e kits como no Tiny (12/out/2026)

Pedido do dono: o conteúdo feito para a Shopee serve para o Mercado Livre, e as artes do
produto base (Xô Gatinho, Adestrador) servem para todos os kits dele — sem gerar de novo.

- **Edge fn `ia-aproveitar` v1** (função separada da `ia-anuncio`, §2.1.5/§10; não precisou de
  DDL). Só copia dentro da gestão: nada vai a marketplace nem a IA.
  - `fontes {sku, canal, empresa, destino_id?}` → rascunhos de onde dá para TRAZER + a família.
  - `destinos {rascunho_id}` → produtos da família para onde dá para LEVAR as fotos.
  - `aplicar {origem_id, sku, canal, empresa, destino_id?, texto?, imagens[], substituir?,
    aprovadas?}` → um destino (cria o rascunho se faltar, por `ia_rascunho_criar` em nome do
    usuário, então nasce com o preço do canal).
  - `aplicar-lote {origem_id, skus[], canal, empresa, imagens[]…}` → vários produtos; orçamento
    de 22 s e `restantes` (a tela reenvia). Só aceita SKU da família da origem.
- **Família de um SKU** (`produto_kits`): ele mesmo, os componentes dele (se for kit) e os kits
  ATIVOS que contêm ele ou os componentes. Relação: `mesmo` · `componente` · `kit` (contém o
  produto aberto) · `irmao` (kit do mesmo componente). Medido: 10933 → 8 kits; 14560 (via 11538)
  → 10; 16170 (via 15820) → 25. Kit com mais de um componente aparece como "kit misto" e não
  vem marcado.
- **A foto aproveitada NÃO divide o arquivo com a origem.** O worker regrava
  `{sku}/{rascunho}/{ordem}-{tipo}.ext` ao "refazer" (upsert): se o destino apontasse para esse
  caminho, uma foto já aprovada mudaria sozinha. A função copia UMA vez para
  **`compartilhado/{sku de origem}/{tipo}-{12 do sha256}.{ext}`** e todos os destinos apontam
  para essa cópia (25 kits = 1 arquivo, ~1,3 MB por foto, e não 25). "Refazer" no destino grava
  no caminho do próprio destino. Para a origem refeita chegar aos kits: levar de novo com
  "substituir".
- **Regras de aprovação:** foto aprovada na origem entra aprovada (caixa desligável); as outras
  entram "para revisar". Texto só entra aprovado quando é o MESMO produto, estava aprovado e o
  título cabe no canal — senão fica para revisar com o aviso (Mercado Livre aceita 60
  caracteres; os da Shopee têm 53–79). Texto de outro produto nunca entra aprovado.
- **O que não vem marcado:** capa com selo da Shopee (`capa_*shopee*`) quando o destino não é
  Shopee; capa de OUTRO produto (mostra a quantidade errada); tipo que o destino já tem.
- **Tela:** bloco "Aproveitar o que já está pronto" em `/ia/gerar`
  (`src/components/ia/anuncio/Aproveitar.tsx`): lista as fontes com "Trazer para <canal>"
  (diálogo com texto + miniaturas) e, quando o anúncio aberto tem fotos e o produto tem
  família, "Levar as fotos deste anúncio para os kits" (escolhe fotos e produtos; cria os
  rascunhos que faltam). O preço NÃO é copiado: cada canal calcula o seu.
- **Kits como no Tiny:** composição (quantidade × componente) no topo de `/ia/gerar`
  (`ComposicaoKit`, com atalho para o componente) e na linha de `/ia/anuncios` (uma consulta a
  `produto_kits` só com os kits da página).
- **Variações como no Tiny — NO AR desde 12/out à noite (§5.11.9):** o espelho `produtos`
  guarda o pai de cada variação (`sku_pai`) e a lista `/ia/anuncios` mostra as variações
  dentro do pai (campo `variacoes` da RPC `ia_catalogo` v2). Lição do caminho: arquivo
  preparado e não aplicado NÃO fica em pasta temporária (foi limpa e o pacote teve de ser
  refeito a partir do histórico) — vai para `docs/`.
- **Não testado ao vivo:** nenhuma chamada com sessão de usuário (a prévia local para no
  login). Conferido: preflight 200, sem sessão 401, chave pública 401; `tsc` e `vite build` ok.
  A cópia de arquivo no Storage (`storage.copy`) é o passo a observar na 1ª vez.
  (12/out, tarde: o dono usou o "Trazer" no 14560 Shopee → Mercado Livre e funcionou.)

## 5.11.7 IA · Anúncios — um anúncio, vários destinos (12/out/2026)

Pedido do dono depois de testar o "Trazer": **sem botão de trazer para o mesmo produto** — o
anúncio é um só e o marketplace é escolhido nos cartões do bloco "3 · Enviar anúncio".

- **`anuncio-publicar` v5:** `previa` e `enviar` aceitam `destino {canal, empresa}`. Sem
  `destino` vale o canal/empresa do rascunho (como antes). Com destino diferente, o MESMO
  rascunho (texto + fotos aprovadas) é conferido e enviado para aquela loja; `ia_publicacao`
  grava o canal/empresa do DESTINO. Conferido por sha256 (`d8aa86ee…551b`).
- **Preço por destino:** `ia_rascunho.preco_aprovado` continua sendo o preço do canal do
  rascunho. O de outro destino fica em `memoria_calculo.destinos["canal:empresa"] = {preco,
  margem}` (gravado pelo `PainelPreco` quando o canal da tela não é o do rascunho). A função
  usa: `opcoes.preco` → o salvo para o destino → o sugerido por `ia_calcular_preco` daquele
  canal (chamado em nome do usuário). **Nunca** o preço do canal do rascunho.
- **Tela:** o canal/empresa da URL de `/ia/gerar` passou a ser o DESTINO (preço e envio).
  Sem rascunho exato daquele canal, abre o mais recente do produto; trocar canal/empresa no
  topo ou clicar em "enviar para cá" num cartão mantém o mesmo rascunho. Cartões: uma linha
  por loja (Shopee Ottz/Bumi, Mercado Livre Ottz/SVL) com "já anunciado" + botão. Sumiram
  "abrir o rascunho de <canal>" e o "Trazer" do mesmo produto; o bloco de aproveitar ficou só
  com a família de kit ("Usar as fotos deste produto" e "Levar as fotos para os kits").
- **Limites que continuam por canal:** título do Mercado Livre ≤ 60 (na atualização o título
  vem desmarcado); capa com selo da Shopee não deve ir para outro canal — na conferência,
  desmarque a foto em "Novas, aprovadas aqui".
- **Legado:** rascunhos de Mercado Livre criados pelo "Trazer" (ex.: 14560) continuam
  existindo como cópias; aparecem em "Outros rascunhos deste SKU".
- **Não testado ao vivo:** `previa`/`enviar` com `destino` diferente do canal do rascunho.
- **v6 (mesmo dia, 3 pedidos do dono; sha256 `fa824000…7da5`):**
  - **Clicar em "enviar para cá" já abre a conferência** (o `Envio` é remontado aberto; abrir a
    página sem clicar continua fechado, para não ler o marketplace à toa).
  - **Ordem das fotos manual:** as miniaturas de "Vai ficar com N fotos" (atualizar) e do
    anúncio novo (criar) são arrastáveis e têm setas; a primeira é a capa. A ordem fica só na
    tela e vai no `enviar` como `opcoes.fotos.ordem` (id de foto atual, caminho de foto nova
    ou `#N` = foto atual da posição N). Clicar em "no início / no fim" desfaz a ordem manual.
  - **"Atualizar também":** na conferência de atualização aparecem os OUTROS anúncios do
    produto no mesmo marketplace (outra conta/loja e outros códigos da mesma conta — no
    Mercado Livre, Ottz + SVL). Marcado, cada um é conferido em separado (`previa` com
    `destino` dele) e, no envio, recebe a mesma troca depois que o principal dá certo, um por
    vez. Como os ids de foto são de cada anúncio, as fotos atuais que ficam vão **por
    posição** (`opcoes.fotos.manter_pos`). Anúncio com pendência fica de fora e é avisado. O
    preço, se marcado, é o de cada destino (não o do principal).
  - **Não testado ao vivo:** `ordem`, `manter_pos` e o envio em sequência.
- **v7 — Amazon, só ATUALIZAR (12/out, sha256 `9fcce7f4…2f64`):** SP-API Listings Items
  (`GET/PATCH /listings/2021-08-01/items/{merchant_token}/{sku}`), conta pela empresa (shop
  900001 ACZ / 900002 SVL). O SKU na Amazon é procurado em: o nosso SKU, `FBA-<sku>`,
  `sku_mapeamento` e `estoque_fulfillment`. Atualiza `item_name`, `product_description` +
  `bullet_point` (campos separados; até 5 bullets) e as fotos (`main_product_image_locator` +
  `other_product_image_locator_1..8`; foto nova = endereço assinado do bucket por 7 dias, que
  a Amazon baixa; campo que sobra é apagado com `op: delete`). A prévia passa os patches no
  validador (`mode=VALIDATION_PREVIEW`, não aplica). Preço e criar anúncio novo: não.
  **SVL sem `merchant_token`** → erro claro. Ensaio real em 12/out (leitura do 15819 + preview
  do título = `VALID`) pelo diagnóstico `supabase/functions/amazon-anuncio-sonda`, que está
  publicado no slot **`amazon-lwa-debug`** (`?conta=ottz&sku=`): criar função NOVA no projeto
  falhou 3× com erro interno (atualizar existente funciona; suspeita: limite de funções — há
  ~90, várias `*-probe/-teste/-debug` sem uso que o dono pode apagar no painel; a MCP não apaga;
  **`shopee-devolucao-probe` NÃO pode sair: 4 crons usam**).
  **Não testado ao vivo:** `previa`/`enviar` da Amazon pela tela, fotos por endereço assinado.
- **Vínculo com o Tiny (12/out, relato do dono):** o anúncio CRIADO direto na Shopee (16452 →
  item 43435113505, `item_sku` = SKU do Tiny, não listado) **não ficou ligado ao Tiny**. Criar
  direto só serve depois de resolver isso (importar anúncios no Tiny, ou publicar pelo Tiny e
  só ATUALIZAR por aqui). Atualizar anúncio existente não tem esse problema.
- **Estrutura real de anúncio com variação de quantidade (print do dono):** Tiny tem um produto
  pai tipo V (ex.: 16181 "1 a 3 un") cujas variações são KITS do produto base (16176/16177/16178
  = 1×/2×/3× 15820); na Shopee o anúncio tem `item_sku` = pai e cada modelo com o SKU do kit.
- **Fotos em lote na família (12/out, pedido do dono):** botão "Atualizar as fotos em todos os
  anúncios da família" no bloco de aproveitar (`DialogoFamilia` em `Aproveitar.tsx`; só tela,
  sem função nova). **Regra do dono: em cada anúncio a CAPA atual fica (1ª foto) e as demais
  são trocadas pelas escolhidas** (`fotos: {manter_pos: [0], novas, posicao: "fim"}`, só o
  campo Fotos). Passos: escolher fotos aprovadas + produtos da família → `existentes` de cada
  SKU ao vivo (Shopee Ottz/Bumi, Mercado Livre Ottz/SVL, Amazon ACZ), deduplicado por anúncio
  (um anúncio com variações serve a vários SKUs) → confirmar → `ia-aproveitar aplicar-lote`
  (as fotos entram no rascunho de cada produto, `substituir: true`) → `anuncio-publicar
  enviar` um anúncio por vez, com "Parar". Anúncio de catálogo do ML vem desmarcado. Catálogo
  da Amazon (consulta de 12/out): Xô Gatinho unidade = ASIN B09SJT22QN (Pet Clean), Kit 2 =
  B0GNTS7RHT, sem restrição para a ACZ. **Não testado ao vivo.**

## 5.11.8 Criar no Tiny produto com variações de quantidade (12/out/2026)

Pedido do dono: a partir de um produto SIMPLES, criar pelo app o produto pai cujas variações
são kits do produto base (a estrutura do print: 16181 → 16176/16177/16178 = 1×/2×/3× 15820).
Como nasce no Tiny, o anúncio enviado depois PELO TINY já sai ligado (resolve o vínculo que
faltou no anúncio criado direto na Shopee).

- **Ensaio real autorizado (produto `TESTE-APP-208691`), o que a API do Tiny faz e não faz:**
  - v3 `POST /produtos` (tipo V + `grade: ["Tamanho"]` + `variacoes[{sku, precos, grade[{chave,
    valor}]}]`) cria pai e variações. **O SKU é OBRIGATÓRIO** no pai e em cada variação (sem
    ele: 400 "Este valor não deve ser nulo" — o Tiny NÃO numera sozinho pela API). A variação
    nasce `tipo S`.
  - v3 NÃO transforma variação em kit: `PUT /produtos/{id}/kit` = 400 "Produto não é do tipo
    'Kit'"; `tipo`/`kit` no corpo da variação são ignorados; `PUT /produtos/{idVariacao}` = 404.
  - **v2 `produto.alterar.php` com `classe_produto: "K"` + `kit: [{item: {id_produto,
    quantidade}}]` transforma a variação em kit** e mantém `tipoVariacao V` + `produtoPai`.
    Campos mínimos que funcionaram: `sequencia, id, codigo, nome, unidade, preco, origem,
    situacao, tipo: "P"`. Alterar um produto que JÁ é kit exige mandar a lista do kit de novo.
  - **Excluir não dá:** v3 `DELETE /produtos/{id}` = 403; v2 só aceita situação A ou I (não "E").
    Sobrou no Tiny o produto de teste: pai e 2 variações INATIVADOS, e a variação
    `TESTE-APP-208691-2` ainda ATIVA (virou kit) — apagar na tela do Tiny.
  - Achado útil: v3 tem `POST/PUT /produtos/{id}/anexos` (`{url, externo}`) — dá para mandar
    FOTO ao produto do Tiny por endereço (ainda não usado).
- **Edge fn `tiny-produto-variacoes`** (v1; v2 logo abaixo — JWT de usuário + módulo `ia`; conta Tiny `ottz`):
  `sugerir {base_sku}` (dados do produto + próximos SKUs livres = maior SKU numérico de 5
  dígitos do espelho + 1…) · `previa {…}` (confere tudo, inclusive SKU livre no espelho E ao
  vivo no Tiny; não escreve) · `criar {…, confirmar: true}` (POST do pai → v2 em cada variação
  → confere pelo GET → grava `produtos` e `produto_kits` na hora) · `kit {id_variacao,
  quantidade, base_sku, confirmar}` (refaz só o passo do kit). Copia do produto base: unidade,
  NCM, origem, GTIN, marca e categoria. O POST não é repetido; no código 6 da v2 a função para
  e as variações restantes ficam simples até o "tentar de novo". Registro em
  `debug_fulfillment` (`modulo = 'tiny-produto-variacoes'`, `etapa` = SKU do pai).
- **Tela:** menu "…" na linha de `/ia/anuncios` → "Criar produto com variações" (só produto
  simples) → `CriarVariacoes.tsx`: nome, SKU do pai, nome da grade ("Tamanho"), linhas (nome
  da opção, quantidade no kit, SKU, preço — sugeridos; preço = preço do base × quantidade;
  atalhos 1·2·3, 3·4·6, 6·12) → Conferir → Criar no Tiny (com confirmação) → resultado por
  variação. **Não testado pela tela** (sem sessão a função responde 401).
- **v2 (12/out, noite) — 1º uso real pelo dono (base 16452, Bento Mix 4kg):** a sugestão de SKU
  saía do ESPELHO (maior = 16475), mas o dono tinha criado 16476–16485 no Tiny horas antes (o
  espelho só atualiza de madrugada) → todas as linhas recusadas com "já existe no Tiny: Areia
  Higiênica Bumi Pet Mix…", lido como "o sistema confundiu Bento com Bumi". Corrigido: `sugerir`
  confere os números **ao vivo no Tiny** (`skusLivres`: parte do maior do espelho, sonda 6 por
  vez, até +72) e só devolve os livres; a recusa agora diz `SKU X já está em uso no Tiny por
  OUTRO produto ("nome"): troque o número`. **Areia vai por PESO** (regra do dono): quando o nome
  do base casa `areia|granulado|sílica` e tem peso (`extrairPeso` de `src/lib/prazo.ts`), as
  opções nascem "4kg, 8kg, 12kg…" (peso da embalagem × quantidade do kit), o nome do pai troca
  o peso pela faixa ("… 4kg a 20kg"), o padrão é 1–5 embalagens e os atalhos são em kg. Demais
  produtos seguem em "N unidades".
- **v4 (12/out, ~21h50) — foto herdada + filtro "Criados no app" (pedido do dono):**
  - **Foto:** o pai e cada variação nascem com a **foto principal do produto base** (1º anexo
    dele no Tiny). `POST /produtos/{id}/anexos` com corpo `[{url, externo}]`: com
    **`externo: false` o Tiny BAIXA e guarda uma cópia própria** (arquivo novo no S3 dele, 221 kB
    conferidos) — a foto não morre quando a do base for trocada; a função só cai para
    `externo: true` se o Tiny recusar (400/422). A resposta do POST às vezes vem sem o endereço
    da cópia (3 de 6): o espelho fica com o endereço do base até o detalhe reler. Módulo
    `foto {sku_pai, confirmar}` põe a foto em quem da família ainda não tem (menu "…" do pai →
    "Copiar a foto do produto base"). Feito na família 16486 (base 16452): 6 de 6 com foto no
    Tiny. Na lista a foto vem de `mv_foto_produto_v2` (refresh 3/3 h).
  - **Marca de origem:** `produtos.criado_app_em` + `sku_base` (migração
    `produtos_criado_app_e_filtro`; a listagem do Tiny não toca nelas; backfill pelo registro em
    `debug_fulfillment`).
  - **Filtro:** `ia_catalogo` **v2.1** (`versao: 5`): `p_tipo = 'APP'` = produtos criados no app,
    `tipos.APP` com a contagem, `criado_app` em cada linha. A migração troca 9 trechos da função
    NO AR (cada um precisa existir uma vez) e confere o resultado na mesma transação; o
    arquivo `docs/catalogo-espelho-tiny/ia_catalogo_variacoes.sql` recebeu as mesmas trocas (md5
    do corpo igual ao do banco). Na tela: botão "Criados no app" na fileira de tipos e selo
    "criado no app" na linha.
  - O produto de teste `TESTE-APP-208691-2` ganhou a foto do 16452 no ensaio (é para apagar).
    A rota de ensaio `foto-ensaio` da função morre sozinha à meia-noite de 12/out (prazo no
    código), como a `inativar-teste` que ela substituiu.
- **Cor × quantidade — várias bases, duas grades (14/out/2026, pedido do dono: Carpete
  Autocolante 16075–16079, uma cor por SKU):** em `/ia/anuncios` cada produto SIMPLES tem uma
  caixa de seleção; com 2+ marcados, "Criar produto com variações (cor × quantidade)" abre
  `CriarVariacoesCores.tsx`: cores tiradas do nome (`[Bege]`, ou o que sobra depois do começo
  comum), quantidades ("1, 2, 3"), grade COMPLETA cor × quantidade com SKU (próximos livres,
  conferidos no Tiny) e preço (preço da cor × qtd) editáveis.
  - **`tiny-produto-variacoes` v6 (deploy 8):** aceita `grades: ["Cor","Quantidade"]` e, por
    variação, `base_sku` + `valores: ["Bege","2 un"]` → no Tiny `grade` com duas chaves e cada
    variação vira kit de N× o produto DA COR dela (vender "Marrom · 2 un" baixa 2 do 16076). Sem
    `grades` = formato antigo, uma base. Conferência: todas as bases simples, grade completa
    (Shopee exige), até 50 variações, opção ≤ 20 letras e grade ≤ 14. SKUs ocupados conferidos no
    Tiny de 6 em 6 (`sugerir` aceita até 51).
  - **Tempo:** cada kit custa ~3 s (GET + v2 + GET) e o limite é ~30 s. O espelho (`produtos`,
    `sku_base` = a cor) é gravado logo depois do POST; os kits param aos ~20 s e voltam com
    `pendente: true`; a tela termina chamando `kit` um a um (código 6 da v2 = espera 60 s) e
    depois `foto` até não haver `pendente` (a `foto` agora para aos ~22 s e pula quem já tem foto
    no espelho). Cada variação recebe a foto do produto DA COR dela (`produto_kits` → componente).
  - **`?modulo=grade {sku_pai}`** (só leitura): grades e valores de cada variação, ao vivo do Tiny.
  - **Shopee (`anuncio-shopee-variacoes` v6):** `grade2` + `opcao2` → `tier_variation` com dois
    grupos e `tier_index [cor, qtd]`; grade completa obrigatória; foto só no 1º grupo (a da 1ª
    variação de cada cor). `VariacoesShopee` só lê a grade do Tiny quando as variações são kits de
    produtos DIFERENTES (produto de uma base segue igual) e mostra a 2ª coluna de opção.
  - `FotosVariacoes`: variação de outra cor usa a foto DELA (catálogo ou referência do produto da
    cor), nunca a do pai.
  - **Não testado ao vivo** (criação no Tiny e na Shopee exigem sessão). Os carpetes não têm foto
    no Tiny: as variações nascem sem foto.
  - **Nome da opção cortado (19/out, pai 16594 "Kit Atacado Toalhas Umedecidas", bases 15962/15963/15964):** sem
    `[Cor]` no nome, a opção era "o que sobra depois do começo comum" cortado na 20ª letra → "Higiene Face Olhos F",
    "Limpa Popô Pet Clean" (com a marca e sem o "50 Un"). Agora (`rotulosDasCores`) o começo comum é por palavra
    inteira, sai a quantidade do fim ("50 Un", "500ml") e a marca do produto, e o corte de 20 letras não parte
    palavra ("Higiene Face Olhos", "Limpa Popô", "Limpa Patas Passeio"); sem `[Cor]` o grupo nasce "Tipo", não "Cor".
    Na tela da Shopee (`VariacoesShopee`) o nome do grupo guardado no navegador só vale se foi digitado sobre a MESMA
    grade do Tiny (`grades_tiny` no `localStorage`): a tela aberta antes de os kits existirem guardou "Tamanho" e ele
    passava por cima do "Cor" do Tiny. O 16594 continua com os nomes antigos no Tiny (a opção da Shopee pode ser
    corrigida no próprio bloco antes de enviar; o vínculo é pelo SKU).
  - **Uma variação só (29/out, pedido do dono):** `tiny-produto-variacoes` v9 (deploy 12, conferido idêntico) aceita 1 variação (antes exigia 2) — ex.: pai com um único kit. Na Shopee, o `init_tier_variation` segue exigindo 2+ opções.
  - **Kit avulso, sem pai (29/out, pedido do dono: "não precisa ser 1 produto com variações no Tiny, pode criar somente 1 kit solto"):** `tiny-produto-variacoes` **v10** `kit-avulso {base_sku, nome, sku, quantidade, preco, confirmar?}` = `POST /produtos` com `tipo: "K"` e `kit: [{produto:{id}, quantidade}]` (a v3 cria kit direto — o mesmo caminho da `tiny-kits-escrita` de 29/set; o que a v3 NÃO faz é transformar variação em kit). Sem `confirmar` = prévia (SKU livre ao vivo, nome não repetido no Tiny, base simples). Copia do base unidade, NCM, origem, marca, categoria e peso × qtd; **sem EAN** (kit não herda o da unidade). Confere tipo K + composição relendo, põe a foto do base, grava `produtos` (`criado_app_em`, `sku_base`) e `produto_kits` na hora; registro em `debug_fulfillment` etapa `<sku>:kit-avulso`. Tela: o diálogo "Criar kit ou produto com variações" (menu ⋯ da linha em `/ia/anuncios`) tem a escolha "Kit avulso (sem variações)" — nome (areia: peso total no nome), SKU, quantidade, preço. O 16725 (pai com 1 variação, criado antes) segue no Tiny.
  - **Importação automática depois de criar (10/dez/2026, pedido do dono):** criar produto com variações (uma ou duas grades), kit avulso, refazer um kit, "Terminar os kits no Tiny" e "Variações num anúncio que já está no ar" chamam sozinhos o `tiny-produto-importar` com o pai e as variações (`importarCriadosDoTiny` em `src/lib/iaAnuncio.ts`, repete enquanto a função disser que faltou, nunca trava a tela). Falhou = aviso pedindo o "Importar do Tiny" manual.
  - **Uma grade só, nome combinado (28/out, pedido do dono com print de concorrente):** no mesmo diálogo, "Como as variações aparecem no anúncio" → **Um grupo só**: grupo "Tamanho" e opção "4 pacotes | Fina | 8kg" (palavra da quantidade editável; peso = peso do nome do produto base × quantidade; ordem por quantidade; cada opção editável). Cada variação continua kit do produto DO TIPO dela. A Shopee aceita **30 letras** na opção (`product/get_item_limit`: `tier_variation_option_length_limit` = 30) — `tiny-produto-variacoes` v8 (deploy 11) e `anuncio-shopee-variacoes` v8 passaram de 20 para 30; `VariacoesShopee` lê a grade única do Tiny (`modulo=grade`). Não testado com login.
  - **Pai duplicado 16523 (14/out, inativado com o OK do dono):** criado com o MESMO nome do 16506 —
    o Tiny recusou transformar as variações em kit ("Registro em duplicidade - nome do produto já
    cadastrado"), e 16524/26/28/30 ficaram simples. Inativados pela v2 (`produto.alterar.php`,
    situação "I"; o pai ganhou " (duplicado, inativo)" no nome) pela rota temporária
    `inativar-16523` da v6 (deploy 9; expira 15/out). Excluir de vez só na tela do Tiny. **Lição:**
    nome de produto repetido no Tiny barra o `alterar` da v2 — o "Criar" deveria recusar nome já
    usado (pendente).
  - **Kits que não viraram kit por limite do Tiny (22/out, pai 16607 "Bebedouro Portátil", bases 15298/15299/15275,
    9 variações):** só a 1ª (16609) virou kit; as outras 8 voltaram "o Tiny recusou… 429" e ficaram SIMPLES (vender uma
    delas não baixaria o estoque da cor). Causa: a v3 do Tiny devolve **429** (limite de chamadas por minuto) e a função
    tratava a 1ª recusa como erro definitivo, sem marcar `pendente` — a tela não retomava. **v7 (deploy 10, conferido
    idêntico ao repositório):** toda chamada v3 repete o 429 até 3× (Retry-After ou 2/4/6 s; 429 = nada processado,
    repetir é seguro); o que ainda esbarra no limite volta `pendente` + `espera` e a tela (`CriarVariacoesCores`) espera
    e retoma (até 6 rodadas); a conferência do kit relê até 3× (o Tiny demora a refletir) e variação que JÁ é o kit
    certo não é reenviada. Módulo novo **`completar-kits {sku_pai, confirmar}`**: termina os kits de um produto criado
    pelo app, lendo base e quantidade do registro da criação (`debug_fulfillment` etapa = SKU do pai, status 201) e
    pulando quem já está em `produto_kits`; ~20 s por chamada. Na lista `/ia/anuncios`, menu "…" do pai criado no app
    → **"Terminar os kits no Tiny"** (repete até não sobrar pendente). O 16607 ficou para o dono rodar pela tela.
- **Fotos das variações (12/out, ~22h30, pedido do dono):** na página do produto PAI
  (`/ia/gerar?sku=<pai>`, tipo V) o bloco "Fotos das variações"
  (`src/components/ia/anuncio/FotosVariacoes.tsx`) gera UMA foto por variação: cena ambientada
  com a quantidade de embalagens da variação (quantidade do kit em `produto_kits`). Caixa "Selo
  só com o peso/quantidade" (ligada por padrão): ligada usa o estilo 4
  (`imagem_capa_ambientada_texto`) com o selo recebendo SÓ o nome da opção ("8kg"); desligada
  usa o estilo 5 (`imagem_capa_ambientada_limpa`, nenhum texto). **Sem função nova no
  servidor** — a tela encadeia, por variação: (1) copia o briefing do pai para o SKU da
  variação (`ia_briefing` é por SKU e o `prompts-imagem` exige um; não gasta IA); (2)
  `ia-anuncio?modulo=prompts-imagem` com `capa {quantidade, peso (o da embalagem, lido do nome
  do componente), faixa, sem_texto}` e `forcar`; (3) `ia_rascunho_criar` se a variação não tem
  rascunho; (4) `ia-anuncio?modulo=imagens`. A foto mora no rascunho da PRÓPRIA variação (tipo
  `capa_ambientada_*`), então aparece também ao abrir a variação. A referência é a foto da
  variação no Tiny (nas criadas pelo app = a foto principal do base). Custo: o do modelo
  (US$ 0,21 por foto no padrão), mostrado antes de confirmar. **Não testado de ponta a ponta**
  (precisa de sessão e gasta imagem): só tsc/build e os dados conferidos no banco.
  **Aproveitamento automático (14/out/2026, pedido do dono):** ao abrir o bloco, a variação SEM foto
  que é o mesmo kit (um componente, mesmo produto base, mesma quantidade em `produto_kits`) de uma
  variação de OUTRO anúncio com capa ambientada **aprovada** recebe essa foto sozinha, já aprovada,
  por `ia-aproveitar?modulo=aplicar` (cópia em `compartilhado/…`, sem IA e sem custo) — ex.: 16521
  (8kg = 4× 16362, pai 16515) usa a do 16513 (pai 16506); 16522 (10kg) a do 16514. Variação com
  foto própria, rejeitada ou gerando não é tocada; o "Gerar as N que faltam" não conta as que vão
  ser aproveitadas. `fotosGemeas()` em `FotosVariacoes.tsx`.
  **Não feito:** mandar essa foto ao Tiny como foto da variação e criar na Shopee o anúncio COM
  variações (`anuncio-publicar` só cria anúncio simples — é o aviso "este produto tem
  variações no Tiny" da tela de envio).
- **Lista de anúncios (mesmo dia):** filtro "Fotos da família, sem capa própria" e ordem "Mais
  vendidos (geral · 120 dias)" — a tela só mostra os dois quando a RPC `ia_catalogo` responde
  `versao >= 2`. **RPC v1.1 APLICADA em 12/out às 18h18** (migração
  `ia_catalogo_filtros_sem_capa_vendas120`, `docs/ia-catalogo-filtros.sql`; o dono mandou
  aplicar antes das 19h — foi só um `create or replace function`, e a API respondeu em 0,6 s
  logo depois). "Sem capa" = tem foto em `compartilhado/…` e nenhuma capa PRÓPRIA aprovada; no
  dia eram 8 produtos do Xô Gatinho.
- **Filtro por tipo, como as abas do Tiny (12/out, 19h07):** RPC `ia_catalogo` **v1.2** —
  migração `ia_catalogo_filtro_tipo`. A função passou a ter **8 parâmetros** (`p_tipo` no fim:
  `S` simples, `K` kit, `V` com variações = o pai); a de 7 foi removida no mesmo passo (duas
  com o mesmo nome deixariam a chamada ambígua) e as permissões foram refeitas (só
  `authenticated` e `service_role`). A resposta traz `versao: 3` e `tipos {todos, S, K, V}`.
  As contagens se cruzam: `contagem` (situações) dentro do tipo escolhido e `tipos` dentro da
  situação escolhida. Na tela, segunda fileira de botões em `/ia/anuncios` (`?tipo=`).
  **Quem mexer na `ia_catalogo` precisa manter os parâmetros** — desde 19/out são **9** (`p_giro` no fim,
  §5.11.11.15); a fonte única é `docs/catalogo-espelho-tiny/ia_catalogo_variacoes.sql` (`versao: 6`).
  **Ordem padrão = "Anúncio mexido por último" (`recentes`, 29/out/2026, pedido do dono):** `ORDEM_PADRAO` em `routes/ia.anuncios.tsx`; sem `?ordem=` na URL vale ela e "Mais vendidos" passa a aparecer como `?ordem=vendas`.
  **Busca sem acento e por palavras (22/out/2026, relato do dono: "silica" dava 0):** a busca era `ilike` do texto inteiro — acento
  contava e as palavras tinham de vir coladas e na ordem. Agora `ia_bate_busca(sku, nome, busca)` (migração
  `ia_catalogo_busca_sem_acento`): SKU por prefixo OU todas as palavras da busca, em qualquer ordem, no nome sem acento
  (`ia_norm`); vale também para o nome das variações. "silica" = as mesmas 21 linhas de "Sílica"; "areia great 2kg" 0 → 28;
  com "Sílica", "14426" e "Great Pets" o resultado ficou idêntico (md5).

## 5.11.9 Catálogo = espelho do Tiny (aplicado em 12/out/2026, 19h50–20h10)

Pacote de `docs/catalogo-espelho-tiny/` (aprovado em 07/out, "pode rodar" em 12/out). O que
ficou no ar:
- **Banco** (migrações `carga_09out_indices_escrow`, `catalogo_01_espelho_tiny`,
  `ia_catalogo_v2_variacoes_no_pai`): colunas novas em `produtos` (`situacao` A/I/E, `gtin`,
  `unidade`, `tipo_variacao`, **`sku_pai`**, `id_tiny_pai`, `tiny_alterado_em`,
  `tiny_visto_em`, `estoque_atualizado_em`; `estoque` passou a ser preenchido), tabela
  `tiny_sync_estado`, `view_catalogo` (security_invoker; 25 ms), RPC `catalogo_resumo()`.
  De carona: 2 índices parciais e janela de 30 dias em `pedidos_sem_escrow_componente`
  (4 s → 38 ms; não havia pendente mais velho que isso).
- **`tiny-sync-produtos` v29** (v28 + ajuste): listagem **retomável** em 3 fases (ativos →
  inativos → excluídos; estado em `tiny_sync_estado`; a passada inteira coube em 2 chamadas,
  26 s + 6 s). Em I/E só marca `ativo=false` no que o Tiny DEVOLVEU. `detalhar` grava
  estoque, situação, GTIN, unidade e o pai; o detalhe do pai liga os filhos de uma vez
  (`detalhar&pais=1`). **v29: 404 no detalhe = produto apagado de vez no Tiny** (não vem em
  lista nenhuma) → `ativo=false`, `situacao='E'` e detalhe carimbado. Motivo: 26 fantasmas
  ficavam "ativos" para sempre e, por serem sempre os mais antigos, gastavam as vagas de TODA
  rodada do refresh — o "ciclo de ~28 h" do §3 não era verdade (detalhe mais antigo: 01/ago).
  Se o Tiny voltar a listar o SKU, a listagem do dia reativa sozinha.
- **Resultado medido:** espelho 2.318 → **2.267 ativos** = 2.261 do Tiny + 6 criados pelo dono
  no app na mesma hora. 80 saíram: 52 inativos no Tiny, 2 excluídos, 26 inexistentes (404).
  Nenhum tinha saldo no Geral; com venda em 30 d só **15126** (Tapete Bumi 80x60, 4 un,
  inativo no Tiny) e **14133** (Shampoo Duprat, 31 un, não existe mais no Tiny). Custo e tipo
  de quem ficou: zero mudanças. `view_inventario_produtos` 1.149 → 1.099,
  `view_produtos_margem` 2.331 → 2.267; cobertura e SKUs-alvo de compras iguais. 223 pais,
  **985 variações ligadas**.
- **`ia_catalogo` v2** (`versao: 4`, mesmos 8 parâmetros): variação com pai ativo sai do
  topo e vem em `variacoes` do pai; o pai soma a venda, os canais e a situação delas e
  aparece na busca pelo SKU/nome da filha. Topo: 2.293 → **1.296 linhas**; 1,0 s por página.
  A migração se confere sozinha (total = contagem independente; senão desfaz tudo). A aba
  "Kits" conta só kit SEM pai (381): kit que é variação fica dentro do pai, como no Tiny.
- **Tela `/produtos` (Catálogo) nova:** lê `view_catalogo` paginado no banco + `catalogo_resumo`
  (antes baixava `view_produtos_margem` inteira). Variações dentro do pai, composição do kit,
  filtros tipo/marca/categoria e pendências (sem foto 279, sem custo 158, kit sem composição
  14), cartão "Sincronização com o Tiny" e botão "Gerar anúncio" (módulo `ia`; não no pai).
  **Não conferida na tela** (exige login) — tsc e build ok; leitura como usuário logado
  testada no banco (2.281 linhas na hora).
- **`tiny-produto-variacoes` v3:** o produto criado pelo app já nasce no espelho com
  `situacao`, `tipo_variacao` e `sku_pai` (aparece agrupado na hora). 1º uso real do dono
  (v2, 12/out ~19h55): pai **16486** "Areia Higiênica Bento Mix… 4kg a 20kg" + 5 variações
  kit (4kg…20kg), todas viraram kit.
- **Crons:** 19 (listagem) passou a `3,13,23 8 * * *` (a 2ª e a 3ª saem sem chamar o Tiny
  quando a passada do dia já fechou).
- **Reverter:** `_bkp_produtos_ativo_12out` guarda `ativo/tipo/custo/preco` de antes
  (sem acesso pelo app; apagar depois de alguns dias). Função: publicar de novo
  `tiny-sync-produtos-v27-no-ar.ts` (as colunas novas são ignoradas por ela).
- **Fica para depois:** `produtos.tipo_variacao` nulo nas variações que só o pai ligou
  (preenche na listagem do dia seguinte); 10 variações cujo pai é fantasma ficam soltas.

## 5.11.10 Abas do anúncio: Análise e Preço e promoção (12/out/2026, ~22h40)

A página `/ia/gerar` ganhou abas na URL (`?aba=analise|preco`; sem `aba` = o anúncio de
sempre). Pedido do dono; **começa pela Shopee**. Nenhuma edge function nova.
- **Análise** (`AnaliseProduto.tsx`) — uma chamada à RPC **`ia_analise_sku(p_sku, p_dias)`**
  (`docs/ia-analise-sku.sql`, security definer + `tem_modulo('ia')`): `dias` (unidades e
  receita por dia e marketplace, de `pedido_itens` × `pedidos_validos`, dia em Brasília),
  `canais` e `anuncios` (30 dias: margem de contribuição, ADS e margem pós-ADS da matview
  `ads_margem_anuncio` — Shopee e ML; o app NÃO tem grant nessa matview, por isso a RPC),
  `historico` (`ia_hist_sku_canal`, cobre Amazon/TikTok sem ADS) e `estoque` por SKU
  FÍSICO (kit = o componente): Geral do Tiny, Full, em trânsito, custo, **valor em estoque**,
  venda/dia e cobertura (`view_cobertura_fornecedor`, que explode os kits — o Full guardado
  como kit no CD só aparece nela). Produto pai = soma das variações. SKU vendido = `sku_filho`;
  `sku_pai` só sem variação ou na Amazon. A 1ª chamada numa conexão fria levou 6–8 s (as
  seguintes < 1 s) — o limite do app é 8 s; se estourar, recarregar resolve.
- **Preço e promoção** (`PrecoPromocao.tsx`) — por loja Shopee (a da tela primeiro): os
  anúncios do SKU e as variações (espelho `shopee_anuncios`/`_variacao`; anúncio cujo
  `sku_pai` é o produto entra com TODAS as variações), preço de hoje × cheio, **MC no preço**
  (mesma regra da tela Promoções: `promo_mc_base` + `calcMc` + tabela de comissão), e:
  - **Minha Promoção:** a tela descobre os descontos do anúncio lendo `shopee-promocoes
    ?modulo=list` (em andamento + programados, até 15) e o `detalhe` de cada um — não existe
    módulo "em qual desconto este item está". Editar o preço chama o MESMO
    `atualizar-itens&confirmar=1&propagar=1` da tela Promoções (o item vai com todas as
    variações do desconto; só a alterada muda), com confirmação mostrando de → para e a MC.
  - **Relâmpago:** o preço fica em `flashsale_programacao` (editar, pausar, ou "Pôr na
    relâmpago" com o teto estimado de `tetoRelampago`). Vale para as PRÓXIMAS relâmpagos que o
    app cria; **a API não troca o preço de item que já está numa relâmpago** (a
    `shopee-flashsale` não tem módulo para isso — só remover o anúncio inteiro e pôr de novo).
  - Não muda o preço CHEIO do anúncio (isso é no envio, aba Anúncio).
- **Não testado na tela nem com escrita real** (exige login): tsc/build ok, RPC conferida no
  banco com 15836 (kit), 16486 (pai) e 15679 (simples).

## 5.11.11 Anúncio COM variações na Shopee — 2º passo (12/out/2026, ~23h)

O dono não conseguia "enviar direto" anúncio com variações: a `anuncio-publicar` só cria
anúncio SIMPLES (aviso "este produto tem variações no Tiny…"). Em vez de mexer nela (1.243
linhas, crítica), entrou o 2º passo que a própria Shopee pede:
- **Edge fn `anuncio-shopee-variacoes` v1** (JWT de usuário + módulo `ia`): `previa` lê o
  anúncio ao vivo (`get_item_base_info`) e confere; `criar {…, confirmar: true}` chama
  **`product/init_tier_variation`** com `tier_variation: [{name, option_list: [{option,
  image?}]}]` e `model: [{tier_index: [i], original_price, model_sku, seller_stock:
  [{stock}]}]`. Limites conferidos antes: grupo até 14 letras, opção até 20, 2 a 50 variações,
  foto da opção = todas ou nenhuma, aviso se a mais cara passa de 5× a mais barata. **Recusa
  anúncio que já tem variações** (trocar opção de anúncio que vende derruba o histórico). Sem
  repetição da escrita; registro em `debug_fulfillment` (`modulo = 'anuncio-shopee-variacoes'`,
  `etapa` = item_id).
- **Tela:** bloco "Variações no anúncio da Shopee" (`VariacoesShopee.tsx`) na aba Anúncio do
  produto PAI, quando o destino é Shopee, logo abaixo do envio. Traz o ID do anúncio criado
  (`ia_publicacao` ou o espelho; dá para digitar), o nome do grupo ("Tamanho"), e por variação:
  opção (o fim do nome, ex. "8kg"), SKU, preço (o do Tiny) e estoque; usa a foto da variação
  (bloco Fotos das variações) quando TODAS têm. Conferir → Criar (com confirmação) → relê o
  anúncio no espelho.
- **Fluxo do dono:** (1) preço no bloco Preço + peso/medidas → "Criar o anúncio na Shopee" (fora
  do ar); (2) neste bloco, "Criar as variações na Shopee"; (3) conferir no Tiny o vínculo pelo
  SKU e ativar no Seller Center.
- **Um envio só para o operador (ajuste do mesmo dia):** o dono abriu a tela e, sem anúncio criado,
  os botões do bloco ficavam apagados ("não aparece para enviar as variações"). O bloco subiu
  para ANTES do envio e ganhou a caixa "Criar as variações junto com o anúncio" (ligada): ao
  terminar de criar o anúncio, o `Publicar` dispara o evento `ia-anuncio-criado` (`{canal,
  empresa, sku, item_id}`) e o bloco chama o `criar` no anúncio novo, sem outro clique. Se as
  variações falharem, o anúncio simples fica criado e o bloco mostra o ID para tentar de novo. O
  aviso do servidor ("criar gera um anúncio simples") é reescrito na tela.
- **Ajustes na conferência do envio (13/out/2026, pedido do dono):**
  - **Fotos maiores** (144 px, clique amplia) e **X para tirar** a foto no modo "criar". A
    `anuncio-publicar` não tem exclusão de foto ao criar (`opcoes.fotos.ordem` só ordena; manda
    as 9 primeiras APROVADAS), então tirar = **rejeitar a etapa da imagem** (`ia_rascunho_imagem`
    por `storage_path` → `ia_etapa.imagem_id` → RPC `ia_etapa_rejeitar`). Vale para TODOS os
    destinos do rascunho; volta aprovando de novo no bloco Fotos. No modo "atualizar" seguem os
    seletores manter/incluir.
  - **Preço editável** na caixa: vai em `opcoes.preco` (a função já aceitava) — só deste envio,
    não muda o preço aprovado; precisa "Atualizar a conferência".
  - **Título editável** na caixa: a função só lê `ia_rascunho.titulo`, então "Salvar título"
    grava no rascunho (o mesmo para todos os destinos) e reaprova a etapa de texto se ela estava
    aprovada (o gatilho devolve a "para revisar" quando o texto muda).
  - **Peso e medidas por variação** (`anuncio-shopee-variacoes` **v2**): cada variação aceita
    `peso_kg` e `comprimento_cm`/`largura_cm`/`altura_cm` (os três juntos) → `weight` e
    `dimension {package_length, package_width, package_height}` (cm inteiros) no `model` do
    `init_tier_variation`. Em branco não manda (valem os do anúncio). A tela sugere o peso
    quando a opção é "8kg"/"500g". **Não testado ao vivo:** se a Shopee recusar esses campos no
    `init_tier_variation`, o caminho é `product/update_model` depois de criar.
- **Shopee: preço padrão a 30% de MC, nasce NO AR, e já entra em Minha Promoção (13/out/2026, à
  tarde, pedido do dono):**
  - **Preço padrão:** `ia_canal_config.margem_alvo_pct` da Shopee passou de 0,175 para **0,30**
    (dado, editável em IA › Prompts › Canais). O `preco_sugerido` guardado nos rascunhos antigos
    é o da margem velha e a `anuncio-publicar` lê o guardado — por isso a conferência (`Publicar`)
    calcula na hora `ia_calcular_preco(sku, 'shopee', empresa, null)` e já abre com esse preço
    em `opcoes.preco` quando o destino NÃO tem preço aprovado (preço aprovado no bloco Preço
    continua mandando). As variações (`VariacoesShopee`) também nascem com o preço da margem
    padrão, SKU a SKU (kit incluso); sem custo na gestão, fica o preço do Tiny.
  - **No ar:** `opInicial` da Shopee = `fora_do_ar: false` (Mercado Livre segue pausando). Com
    variações, o anúncio simples nasce FORA do ar e a `anuncio-shopee-variacoes` **v3**
    (`ativar: true`) o põe no ar com `product/unlist_item` (unlist=false) logo depois de criar
    as opções — o comprador nunca vê o anúncio sem as variações/preços. Se a ativação falhar, as
    variações ficam criadas e a tela avisa para ativar no Seller Center.
  - **Minha Promoção no envio** (`PromocaoNoEnvio.tsx`, dentro da conferência de CRIAR): escolhe
    uma promoção em andamento ou programada (`shopee-promocoes?modulo=list`) e a margem do preço
    promocional — **10%, 15%, 17,25% ou 20%** (`FAIXAS_PROMO`; padrão 17,25%). Preço promocional
    de cada SKU = `ia_calcular_preco(sku, 'shopee', empresa, faixa)`, editável. Anúncio pronto →
    `add-itens&confirmar=1&propagar=1` (item simples = `item_promotion_price`; variações =
    `model_list` com o `model_id` da resposta do `init_tier_variation` ou, na falta, do espelho
    `shopee_anuncios_variacao`). Promocional ≥ preço cheio ou sem preço = fica de fora, com aviso.
    Sem repetição automática: "Tentar cadastrar de novo" é clique. A última promoção/margem
    escolhida fica no `localStorage` (`ia.envio.promo.<empresa>`).
  - **Regra de preço por loja + envio em lote (24/nov/2026, pedido do dono):** tabela **`ia_loja_preco`** (canal, empresa, `margem_cheio_pct`, `margem_promo_pct`, `promo_sempre`; ler = authenticated, editar = `todos`): **Shopee Ottz 30% cheio / 17,5% promo**, **Shopee Bumi (`svl`) 40% / 15%**, ambas sempre promocionadas; **TikTok (ottz) 30%** cheio, sem promo. `ia_calcular_preco(sku, canal, empresa, NULL)` usa a margem da loja antes de `ia_canal_config.margem_alvo_pct` (também no `margem_padrao_pct` da memória) — ML/Amazon não mudaram. 15984: Bumi 53,95 → 70,55; TikTok 54,08 → 85,40. Migração `ia_loja_preco`, SQL + rollback em `docs/ia-loja-preco.sql`. Decisões do dono: **a regra da loja vale SEMPRE no envio** (o preço aprovado à mão no bloco Preço e a margem/preços planejados do rascunho nas variações Shopee não entram mais — `Publicar.tsx` `comRegra`, `VariacoesShopee.tsx`); **promoção = sempre a EM ANDAMENTO** da loja (`PromocaoNoEnvio` pré-escolhe a primeira `ongoing`; a memória `localStorage` da promoção/margem não é mais lida); faixas da promoção = 10/15/**17,5**/20% (17,25% saiu), padrão = a margem promo da loja. Helper `lerRegrasLoja`/`regraDe` em `src/lib/iaAnuncio.ts`. **Envio em lote** (`src/components/ia/anuncio/EnvioLote.tsx`): botão "Enviar anúncios (N)" nas duas barras de seleção de IA › Anúncios (produtos simples marcados) → escolhe lojas (Shopee Ottz, Shopee Bumi, TikTok ACZ) → TABELA ÚNICA de conferência (decisão do dono): por produto × loja, rascunho (o da loja ou o mais recente do SKU), preço cheio e promocional pela regra, `chamarPublicar("previa")` com `modo: criar` (título, nº de fotos, pendências) e a promoção em andamento; fica de fora sem rascunho, com variações (`da_variacao`), já anunciado na loja (`modo = atualizar`) ou com pendência. Um "Enviar" → um por vez: `chamarPublicar("enviar", {opcoes: {preco, fora_do_ar: false, modo: criar}, confirmar: true})` e, na Shopee, `shopee-promocoes?modulo=add-itens` com o `item_id` (resultado por linha). Só cria; atualizar e anúncio com variações seguem pela tela do anúncio. **Não testado ao vivo nem com login.**
  - **Também no ATUALIZAR (20/out/2026, pedido do dono):** o bloco aparece na conferência de
    atualizar anúncio Shopee que já existe (contexto `EnvioAlvoContext` em `PromocaoNoEnvio.tsx`:
    modo, `itemId`, preço cheio que vai ficar e o de hoje). Lê o `detalhe` das promoções em
    andamento/programadas para achar em qual o anúncio está (pré-escolhe essa, com "hoje R$ x" por
    SKU); variações vêm de `shopee_anuncios_variacao` do próprio anúncio. Ao terminar a atualização
    (`EV_PRONTO` também no modo atualizar): já está na promoção escolhida → `atualizar-itens`
    (mantém `purchase_limit` e o preço das outras variações); senão `add-itens` (aviso: a Shopee
    costuma recusar o mesmo anúncio em duas promoções). Botão "Só trocar/cadastrar agora" faz só a
    promoção, comparando com o preço cheio de HOJE. **Atualizar também (20/out, pedido do dono):** cada anúncio Shopee marcado ali (ex.: Bumi) ganha o SEU bloco, com as promoções da loja dele e "Só cadastrar na promoção agora"; no envio, a promoção dele entra depois da atualização dele. Os avisos (`ia-anuncio-vai-criar` / `-pronto`) levam o `item_id` e cada bloco só responde pelo seu anúncio (prop `promoPara` de `Publicar`).
    **Não testado ao vivo.** **10/nov/2026 — variações AO VIVO:** o Kit 5 Ottz (item 46713408425) virou anúncio com
    variações às 11h02 (20kg 16789 / 8kg 16786) e a atualização das 11h05 não o pôs na promoção: o espelho só tinha o anúncio
    simples, foi preço do item inteiro (a Shopee recusa em anúncio com variações) e a Shopee já o tinha tirado da promoção em
    que estava (anúncio que ganha variações SAI da promoção). Agora as variações vêm de `anuncio-shopee-variacoes?modulo=ler`,
    relidas no clique (espelho só se a leitura falhar); variação nova ganha o preço promocional calculado na hora; anúncio com
    variações sem SKU = pendência, nunca preço do item. O 51971442481 (Ottz, 16776, criado 10/nov 00h16) nem chegou a chamar
    `add-itens` — causa não achada.
  - **Como os blocos conversam** (`src/lib/iaEnvioEventos.ts`): `ia-anuncio-vai-criar` (síncrono,
    detalhe mutável: variações e promoção dizem o que farão — entra no texto da confirmação) →
    `ia-anuncio-criado` (`ativar`) → `ia-anuncio-pronto` (item, modelos, preços cheios).
  - **1º uso real (13/out, print do dono):** SKU 16453 criado NO AR na Shopee Ottz (item
    56419164656) e cadastrado na hora na promoção escolhida a 15% (R$ 26,73) — anúncio SIMPLES:
    criar ativo + `add_discount_item` imediato funcionam. Variações (`unlist_item` + promoção por
    `model_id`) seguem sem teste real.
  - **Enviar também (13/out):** depois de criar num destino, a conferência mostra o quadro verde
    "Anúncio criado … Enviar também para" com um botão por marketplace/loja pronta (Shopee
    Ottz/Bumi, Mercado Livre Ottz/SVL, Amazon ACZ/SVL), dizendo se já existe anúncio lá; o clique
    troca o destino e abre a conferência dele no mesmo lugar (`demais`/`onIr` no `Envio`).
    Amazon sem anúncio fica desabilitada (ainda não cria).
  - **Trocar de marketplace jogava a tela para o topo (13/out, relato do dono: "como que para
    aprovar novamente e escolher as fotos de novo"):** o roteador tem `scrollRestoration: true` e
    toda troca de destino é uma navegação (`nav({search})`) — sem `resetScroll: false` a página
    voltava ao início. Além disso o `apoioQ` de `ia.gerar.tsx` é por canal e, enquanto
    recarregava, o bloco Fotos sumia e voltava do zero, e o `Aproveitar` remontava. Agora:
    `set()` com `resetScroll: false`, `placeholderData` no `apoioQ`, `Aproveitar` com chave só
    pelo SKU, a conferência do destino escolhido rola para a vista (`scrollIntoView` "nearest") e
    a **ordem das fotos** arrumada num destino vale nos outros (`ordemComum` no `Publicar`).
    Regra: navegação que só muda parâmetro da tela (aba, filtro, destino) leva `resetScroll: false`.
  - **Não testado ao vivo (variações):** (`unlist_item`, `add_discount_item` em anúncio recém-criado
    — pode haver atraso de indexação —, e a faixa de preço: no degrau dos R$ 80 da tarifa a
    conta dá saltos, ex. 16497 a 30% = R$ 108,70 e a 20% = R$ 69,00).
- **Não testado ao vivo** (precisa de sessão e cria de verdade). Mercado Livre e Amazon com
  variações: não feito.

## 5.9.1.1 Relâmpago: o limite de 50 é por VARIAÇÃO (13/out/2026)

A Ottz ficou **5 dias sem relâmpago** (09 a 13/out: 0 itens) e a Bumi em 13/out. A tela
mostrava "0 adicionado(s) · 75 falha(s) — exceed the max number of item limit per promotion".
- **Causa:** a Shopee aceita **50 variações (modelos) por relâmpago** — anúncio sem variação
  conta 1 — e, quando o envio passa disso, **recusa TUDO** (`shop_flash_sale_exceed_max_item_
  criteria`), não só o excedente. A `shopee-flashsale` contava 50 ANÚNCIOS. Medido: 41 e 43
  variações entram; 58 e 72 não. Estourou quando a programação cresceu (Ottz: +29 linhas em
  07/out → 72; Bumi: +16 em 12/out → 58).
- **v10 (deploy 23):** cada envio leva anúncios INTEIROS até somar 50 variações (o que a
  relâmpago do dia já tem conta, lido de `get_shop_flash_sale_items`), na ordem de **quem vende
  mais em 30 dias** (RPC `promo_mc_base`); o resto vira "não coube". `dia` = hoje passa a
  enxergar a relâmpago EM ANDAMENTO (`type: 2`), para completar a do dia que nasceu vazia. A
  prévia devolve tudo em variações + `nao_cabem_skus`.
- **Na data:** Ottz 83 linhas ativas (81 válidas) → 50 entram, 31 ficam de fora; Bumi 59 → 50
  entram, 9 ficam. Quem fica de fora é sempre quem vende menos (inclusive produto novo sem
  venda): para entrar, pausar outra linha na programação. Só existe 1 relâmpago por dia.
- **Relâmpago que JÁ COMEÇOU não aceita produto (testado 13/out, 11h, com o OK do dono):**
  `add_shop_flash_sale_items` na relâmpago em andamento das duas lojas devolveu
  `shop_flash_sale_is_not_enabled_or_upcoming` para os 50 itens — nada foi alterado. Ou seja,
  o `type: 2` da v10 serve só para ENXERGAR a do dia (não criar outra por cima); **dia que
  nasceu vazio fica vazio**, não há conserto pela API depois da meia-noite. O que salva é
  conferir ANTES: a relâmpago de amanhã é criada às 18h07 e pode ser completada até 23h59.
- **E 20 ANÚNCIOS (28/out/2026, `shopee-flashsale` v12, deploy 25):** a Bumi ficou sem relâmpago de 21 a 29/out mandando 21 anúncios / 48 variações (dentro das 50) — mesma recusa total. Nas últimas 50 relâmpagos de cada loja o máximo foi 20 anúncios (Ottz 17); a de 20/out entrou com 20/44. Agora cada envio respeita os DOIS limites (o que já está na do dia conta) e a tela mostra "X de 20 anúncios". A tabela de Promoções ganhou coluna CMV un. e cabeçalho fixo ao rolar.
- **Lição:** falha do cron das 18h07 fica em `flashsale_criadas.status = 'erro'` e vai ao
  Discord (#atualizações), mas ninguém viu por 5 dias — vale um alerta mais forte quando a
  relâmpago do dia fecha com 0 itens.

## 5.11.11.1 Fotos do anúncio → Tiny, e a foto do produto no sistema na hora (13/out/2026)

Pedido do dono: quando as fotos de um produto são cadastradas, o sistema já mostra a foto e as
principais vão para o Tiny (na lista de anúncios o 16453 aparecia sem foto, com anúncio criado).
- **Edge fn `tiny-produto-variacoes` v5** (deploy 7), módulo **`fotos-anuncio`**
  `{itens: [{sku, paths}], confirmar?}`: sem `confirmar` devolve só quantas fotos o produto tem no
  Tiny; com, cada foto aprovada (bucket privado `ia-anuncios`, endereço assinado de 2 h) entra por
  `POST /produtos/{id}/anexos` com **`externo: false`** — o Tiny guarda uma CÓPIA; nunca como
  endereço externo, porque o assinado vence. Só aceita caminho que é de um rascunho daquele SKU.
  Depois relê o produto e grava o 1º anexo em **`produtos.foto_capa`** (a foto do produto no
  sistema). Para aos ~24 s e devolve `faltou`; a tela continua de onde parou (não repete foto já
  enviada). Registro em `debug_fulfillment` (`modulo = 'tiny-fotos-anuncio'`).
- **Tela:** bloco "Fotos no Tiny" na conferência do envio (`FotosTiny.tsx`, dentro do `Envio`,
  vale para qualquer marketplace): mostra se o produto tem foto no Tiny, quantas mandar (1, 3, 5 ou
  todas — padrão 5, na ordem do envio), caixa "Mandar junto, assim que o anúncio for criado"
  (ligada quando o produto está SEM foto no Tiny; entra no texto da confirmação pelo
  `ia-anuncio-vai-criar`) e botão "Mandar agora ao Tiny" (com confirmação) para anúncio já criado.
  As fotos entram DEPOIS das que o produto já tem: a principal do Tiny só muda se ele estava sem
  foto. **A API do Tiny não apaga anexo** — tirar foto é na tela do Tiny.
- **Foto na hora, sem DDL:** `view_foto_produto` é a `mv_foto_produto_v2` (refeita a cada 3 h) e
  `ia_produto`/`ia_catalogo` leem dela. Para não esperar, a lista `/ia/anuncios` confere em
  `produtos.foto_capa` os SKUs da página que vieram sem foto (`.in()` só dos visíveis) e a página
  do anúncio faz o mesmo. As outras telas enxergam no próximo refresh da MV.
- **Não testado ao vivo:** o Tiny baixar a foto de um endereço assinado do nosso armazenamento
  (PNG grande, com `?token=` na URL). Se recusar, a mensagem do Tiny aparece no bloco. Foto das
  VARIAÇÕES (cada kit com a sua) ainda não vai — só as do produto do anúncio.

## 5.11.11.2 Aba Fotos e fotos de outro anúncio (13/out/2026)

Pedido do dono: aba própria para as fotos e poder usar as fotos de outro anúncio parecido (ex.: o
16500 "Granulado 100% Mandioca 2kg" usar as do Granulado de 2 kg já feito), em vez de gerar do zero.
- **Abas de `/ia/gerar`:** Anúncio · **Fotos** · Análise · Preço e promoção (`?aba=fotos`). A aba
  Fotos tem, nesta ordem: `Aproveitar` (família de KIT), **`FotosDeOutros`** (qualquer outro
  anúncio), `EtapaFotos` (gerar/revisar) e `FotosVariacoes`. Na aba Anúncio ficou só o cartão
  "2 · Fotos" com a contagem e o atalho. O envio (`Publicar`) continua na aba Anúncio e usa as
  fotos aprovadas.
- **`FotosDeOutros.tsx`:** lista os rascunhos de OUTROS produtos que têm fotos (fora o próprio e a
  família de kit, que já aparece no bloco de cima), os mais parecidos pelo nome primeiro (palavras
  em comum; número com unidade, tipo "2kg", pesa o dobro), com busca por nome ou SKU. "Escolher
  fotos" abre o mesmo `DialogoTrazer` do Aproveitar (agora exportado) → `ia-aproveitar?modulo=
  aplicar`, que **não exige família** (qualquer `origem_id` serve) e cria o rascunho se o produto
  ainda não tem — dá para montar o anúncio só com fotos prontas, sem texto. Sem função nova.
  As capas vêm desmarcadas (capa de outro produto pode trazer nome/peso/quantidade diferentes).
- **Bloco Preço:** "padrão do canal" aparecia 17,5% em produto SEM custo (a `ia_calcular_preco`
  devolve o erro antes de ler o canal e a tela caía no valor fixo). Agora lê
  `ia_canal_config.margem_alvo_pct` direto (Shopee = 30%).
- **Fotos das variações: "SKU … sem foto de referência" (13/out, relato do dono).** A
  `ia-anuncio` resolve a referência por SKU (`ia_produto_extra.foto_ref_path`, senão a foto do
  catálogo). Variação criada pelo app a partir de base SEM foto no Tiny (16503–16505, pai 16500,
  base 16453) não tinha nenhuma das duas, embora o PAI tivesse a referência que o dono subiu
  (`ref/16500/…`). `FotosVariacoes.garantirReferencia` agora grava na variação a referência do
  pai (ou do `sku_base`) antes de gerar — aponta para o MESMO arquivo, não copia; a função baixa
  qualquer caminho do bucket. Variação com referência própria não é tocada.
- **Não testado na tela** (exige login).

## 5.11.11.3 Peso e medidas do envio nunca travam por cadastro zerado (13/out/2026, `anuncio-publicar` v8)

Criar anúncio travava em "informe o peso / comprimento, largura e altura" com os campos em **0**
(caso: 16500, pai com variações 16503/4/5 — kits de 2/4/5 × 16453; o Tiny tem peso e medidas
ZERADOS no pai, nos kits e no produto base). Causa: `num(0) ?? próximo` — o zero do Tiny era
aceito como valor e a cadeia nunca chegava ao recurso seguinte. Agora só vale número **> 0**
(`pos()`), em Shopee e Mercado Livre (`medidasDoAnuncio`):
- **Peso:** digitado → `ia_produto_extra.peso_kg` → Tiny ao vivo → **o que a gestão sabe**
  (`pesosDoSistema`): `produtos.peso_bruto` → peso já conferido em outro anúncio → **kit = soma
  da composição** (`produto_kits` × peso do componente) → peso escrito no nome ("… 2kg", última
  ocorrência). Produto com variações (tipo V) usa **a menor variação** (16500 → 4 kg); cada
  variação segue com o seu peso no bloco de variações. Só vira pendência se nada disso der peso.
- **Medidas:** digitadas → conferidas → Tiny → **embalagem padrão 40 × 30 × 15 cm** (decisão do
  dono). O padrão NÃO é gravado em `ia_produto_extra` como medida conferida (`medidasSalvar`).
- A conferência avisa de onde veio cada número ("peso puxado do sistema (…)", "medidas no
  padrão"). 99 dos 2.271 produtos ativos estão com peso 0 no cadastro (23 kits) — o conserto de
  verdade é preencher no Tiny.

## 5.11.11.4 Peso e medidas acompanham a troca de marketplace/loja (13/out/2026)

Pedido do dono: ao trocar o destino do envio, aproveitar peso e tamanho da embalagem já informados.
- **Conferência (`Publicar`):** `peso_kg`/`comprimento_cm`/`largura_cm`/`altura_cm` DIGITADOS num
  destino ficam em `medidasComuns` (por rascunho) e a conferência do destino seguinte já abre com
  eles aplicados (sem "Atualizar a conferência"). Depois de um envio, a `anuncio-publicar` v8 já
  guardava as medidas conferidas em `ia_produto_extra`; isto cobre a troca ANTES de enviar.
- **Variações (`VariacoesShopee`):** a tela não remonta mais ao trocar Ottz ↔ Bumi (chave só pelo
  SKU). Na troca de loja mudam preço (o imposto é por empresa), anúncio e foto; ficam nome da
  opção, estoque, **peso e medidas** de cada variação. Ao criar as variações com sucesso, peso e
  medidas de cada uma são gravados em `ia_produto_extra` do SKU da variação e voltam preenchidos
  na próxima vez (outra loja, outro dia). Sair da Shopee (ex.: ir ao Mercado Livre) desmonta o
  bloco: aí vale só o que já foi gravado.
- **Não testado na tela.**

## 5.11.11.5 Shopee sempre no ar + margem do preço promocional (13/out/2026, noite)

- **1º uso real das variações (o que os registros mostram):** 16500 → Ottz item 55419192648:
  variações criadas com `weight` e `dimension` por modelo (**a Shopee aceita os dois no
  `init_tier_variation`**) e `unlist_item` OK → NORMAL. Bumi item 53619183224: variações criadas,
  mas a ativação falhou (`product.error_unlist_item_all_failed` — "external error, source:
  …account_health_metric_api.get_shop_listing_limit … marketplace.listing.upload.lock.
  check_product_lock, code 332700006") e o anúncio ficou UNLIST. Não se sabe se é trava de
  processamento logo após criar as variações ou limite de anúncios da loja.
- **Sempre no ar (decisão do dono):** a caixa "Criar fora do ar" saiu da conferência da Shopee
  (`Publicar`; Mercado Livre continua pausando). `anuncio-shopee-variacoes` **v4**: `porNoAr` tenta
  de novo UMA vez depois de 6 s (é só mudança de estado — repetir não duplica nada; única exceção
  à regra de não repetir escrita) e ganhou `?modulo=ativar {empresa, item_id, confirmar}`. Na tela
  das variações, anúncio fora do ar (falha desta sessão, ou `shopee_anuncios.status = 'UNLIST'` no
  espelho) mostra a faixa amarela com **"Pôr no ar agora"**.
- **Margem do preço promocional:** em "Minha Promoção" (no envio), cada SKU mostra ao lado do preço
  a margem de contribuição que ele dá (`ia_analisar_preco` → `lucro_pct`/`lucro_reais`), e ela
  acompanha o que for digitado à mão (atraso de 0,45 s). Vermelho < 0, âmbar < 10%, verde acima.

## 5.11.11.6 Texto da IA "explicando de onde tirou a informação" (13/out/2026)

Relato do dono: descrições com "Marca visível na embalagem: Great Pets", "Produto identificado no
nome como mandioca mista", "Pelo rótulo, ela oferece…" — a IA contava ao comprador como descobriu
cada dado.
- **Causa:** as regras de texto (`ia_prompt_guardrail`, tipo `instrucao`, que entram em todo
  prompt como "REGRAS OBRIGATORIAS") dizem quais são as fontes — `inst_sem_invencao` ("suas duas
  fontes de verdade são o NOME e a FOTO…") e os templates ("o que você LÊ NA FOTO") — e nenhuma
  dizia que isso é interno. Piora quando o cadastro está sem marca: `inst_sem_marca_terceira` só
  permite a marca do campo `{{marca}}`, e a IA, vendo outra no rótulo, hesita por escrito.
- **Feito (dado, não código — aparece em IA › Prompts › Regras):** regra **`inst_sem_citar_fonte`**
  (instrução, ativa): escrever como o vendedor, afirmar o fato direto, nunca dizer de onde veio;
  na dúvida, omitir; única exceção é orientar o uso ("siga o modo de uso do rótulo"). E o alerta
  **`cita_a_fonte_da_informacao`** (regex, ação `avisar`): se a frase escapar, o bloco Texto mostra
  "Avisos: cita_a_fonte_da_informacao". ARMADILHA: os padrões regex vão para `new RegExp(p,
  "giu")` — o `(?i)` das regras antigas (herdadas do gerador) é inválido em JS e elas são puladas.
- **Textos já gerados:** 12 dos 19 rascunhos com texto têm a frase (20 ocorrências), 9 deles já
  publicados (10933, 14091, 14258, 14560, 14983, 16452, 16453, 16486, 16500). A regra só vale para
  geração nova — corrigir os antigos é refazer o texto ou editar à mão e reenviar.
- **Não testado:** não rodei uma geração nova (precisa de sessão e gasta IA).

## 5.11.11.7 Fotos: tipos retirados, estilo dos prompts e dados da capa (13/out/2026, noite)

- **Tipos de foto retirados (dono):** `imagem_variantes`, `imagem_escala`, `imagem_principal`,
  `imagem_conteudo`, `imagem_publico` e a capa `imagem_capa_ml_branca` ficaram `ativo = false` em
  `ia_prompt_template` (nada apagado; a lista da tela vem dos ativos). Junto: `briefing_base`
  **v2** não recomenda mais esses tipos e o `plano_fotos` de todos os canais perdeu a
  `imagem_principal`. ⚠ O Mercado Livre pede a 1ª foto em fundo branco — sem "Principal" e sem
  "Capa ML Branca" o app não gera mais essa foto.
- **Estilo/fundo (regra de 12/out: cenário de uso em vez de fundo liso + texto de vantagem):**
  ainda estavam na v1 antiga e ganharam **v2**: `imagem_beneficios` (era "fundo claro sólido"),
  `imagem_cta` (era estúdio com degradê), `imagem_emocional` e `imagem_uso` (texto passou a ser
  obrigatório), `imagem_passo_a_passo` (era "fundo claro e neutro"); `imagem_kit` **v3** (era
  "sobre fundo branco"). Prompt já escrito por SKU (`ia_prompt_imagem`) NÃO muda sozinho: só ao
  refazer o prompt.
- **"Capa Ambientada Texto com título errado" — causa:** o selo usa exatamente o campo "Título do
  selo" dos Dados da capa, e o `EtapaFotos` não tinha `key` por SKU: ao trocar de produto na
  mesma tela, quantidade, barra e título digitados para o produto ANTERIOR continuavam lá (o 16506
  saiu com "Areia de Mandioca / e Minenais"). Além disso o título digitado ia também para as
  capas "Menor Preço da Shopee". Agora: `key={ef-<sku>}` (formulário zera por produto) e
  `escreverPrompts` manda as capas da Shopee à parte, sem o título (lá é sempre MENOR PREÇO DA
  SHOPEE). Título vazio = a IA escreve tipo de produto + diferencial pelo NOME.
- **Produto com variações (pai):** a barra da capa já vem com as variações na ordem da quantidade
  ("2kg 4kg 6kg 8kg 10kg") e "Qtd. de embalagens" com a MAIOR quantidade de kit (`varsQ` no
  `EtapaFotos`, por `produtos.sku_pai` + `produto_kits`). Só preenche campo vazio.
- **Vendas por produto:** "SKUs vendidos" contava quem vendeu em QUALQUER dos dois períodos
  (231); passou a contar quem vendeu no período atual (171) e a linha de baixo diz quantos só
  venderam no período de comparação.

## 5.11.11.8 Preço padrão do produto PAI = variação mais cara (13/out/2026)

Produto com variações (tipo V) não tem custo na gestão — o bloco Preço dizia "Sem preço sugerido:
produto sem custo (SKU 16506)" e a conferência pedia para digitar. Pedido do dono: o padrão é o
preço a 30% de margem da variação MAIS CARA.
- `calcularPreco(sku, canal, empresa, margem)` em `src/lib/iaAnuncio.ts`: chama
  `ia_calcular_preco`; se voltar erro e o SKU tiver variações ativas (`produtos.sku_pai`), calcula
  cada variação na mesma margem e devolve a de maior preço, com `da_variacao`/`n_variacoes`. Só
  front, sem mexer na função do banco. Ex.: 16506 → R$ 222,39 (variação 10 kg, 16514).
- **Bloco Preço** (`PainelPreco`): mostra o sugerido "pela variação mais cara (SKU…)", já preenche
  "Preço que vai praticar" quando não há preço salvo e analisa o preço digitado pela conta dessa
  variação. Mudar a margem recalcula.
- **Conferência do envio** (`Publicar`, Shopee): sem preço aprovado, abre com esse preço. Não é
  gravado como aprovado de propósito — continua acompanhando custo e margem; "Salvar preço" fixa.
  No anúncio com variações ele só vale por instantes: cada variação entra com o próprio preço.

## 5.11.11.9 Dois envios do 16506 sem variações (13/out/2026, 22h30) — causa NÃO identificada

Shopee Ottz (item 28996051694, 22:28) e Bumi (45619213619, 22:40): o anúncio simples foi criado
(fora do ar, como previsto para variações) e as fotos foram ao Tiny, mas
`anuncio-shopee-variacoes?modulo=criar` devolveu **HTTP 400 "há pendências"** em 2–4 s, sem chegar
à Shopee — e sem registro: a função só gravava em `debug_fulfillment` DEPOIS de chamar a Shopee, e
o motivo só aparecia num aviso de 30 s na tela.
- **O que se sabe:** os dados que a tela manda passam na conferência (5 opções "2kg…10kg", preços
  50,00 a 222,39, sem medidas pela metade); então a pendência veio da LEITURA do anúncio recém-
  criado (`get_item_base_info`): não achou, ou situação diferente de NORMAL/UNLIST. Não deu para
  ler o estado dos dois anúncios por fora (o catálogo noturno só lista os ativos).
- **v5 (deploy 5):** a leitura tenta até 3× com 2,5 s; toda recusa por pendência é gravada
  (`etapa = '<item>:pendencias'`, com as pendências e o que foi enviado). Tela: o motivo fica num
  quadro vermelho no bloco das variações; "Criar as variações na Shopee" (caminho manual) agora
  também põe o anúncio no ar no fim.
- **Tela depois da falha (relato do dono: "as variações ainda não estão sendo preenchidas
  automaticamente"):** anúncio que já existe sem variações NÃO recebe as opções sozinho ao abrir a
  página — a criação automática só acontece no instante do envio (escrita em marketplace não roda
  sem confirmação). O bloco passou a dizer isso e o botão virou **"Criar as variações e pôr no
  ar"**, de um clique: confere ao vivo (`previa`), mostra a pendência se houver, pede a
  confirmação e cria. O que é digitado (opção, estoque, peso, medidas, nome do grupo) fica em
  `localStorage` (`ia.variacoes.<sku do pai>`): volta ao recarregar e vale para a outra loja mesmo
  quando a 1ª criação falhou (antes só era gravado no sucesso).
- **Medidas e estoque por variação preenchidos sozinhos (o que o dono queria dizer):** comprimento,
  largura e altura vinham em branco e o estoque em 0. Agora `VariacoesShopee` preenche — medidas:
  as conferidas da própria variação (`ia_produto_extra`) → as do produto pai → as do produto base
  do kit → **embalagem padrão 40 × 30 × 15** (a mesma `MEDIDAS_PADRAO` da `anuncio-publicar`; se
  mudar lá, mudar aqui); estoque: `floor(produtos.estoque do componente ÷ quantidade do kit)`
  (kit de um componente só; senão 0). O `localStorage` guarda SÓ o que o operador mudou em relação
  a esse preenchimento, para o automático continuar acompanhando o cadastro.
- **CAUSA ACHADA de "não achei o anúncio 45619213619 nesta loja" (print do dono, 23h40): o bloco
  estava com o anúncio da OUTRA loja.** O `QueryClient` do app (`__root.tsx`) tem
  **`placeholderData: (anterior) => anterior`**, `refetchOnMount: false` e `gcTime` de 30 min: ao
  mudar a chave de uma consulta, `data` continua sendo o resultado ANTERIOR até o novo chegar, e
  consulta guardada não é relida. Enquanto o `VariacoesShopee` remontava a cada loja (chave com
  a empresa) isso não aparecia; quando passou a ficar montado para aproveitar peso/medidas
  (§5.11.11.4), o efeito "preenche uma vez por loja" rodava com os dados da loja anterior — ID do
  anúncio e preços trocados — e marcava a loja como pronta, ignorando os dados certos que chegavam
  depois. Corrigido: a consulta do bloco tem `placeholderData: undefined, gcTime: 0, staleTime: 0`,
  devolve a `empresa` de que é, e o efeito e a tela só usam resultado da loja atual. O mesmo
  cuidado foi para o preço promocional do `PromocaoNoEnvio` (não mostrar o da margem anterior).
  **Regra: componente que NÃO remonta quando um parâmetro muda e usa o resultado para preencher
  estado ou para ESCREVER precisa desligar o `placeholderData` global (ou conferir de que
  parâmetro o resultado é).** As duas recusas das 22h30 foram ANTES de qualquer troca nesse
  sentido e seguem sem causa provada (provável a mesma mensagem, por atraso da Shopee em devolver
  o anúncio recém-criado — coberto pelas 3 leituras da v5).
- **Os dois anúncios seguem sem variações e fora do ar.** Conserto pela tela: abrir o 16506 em cada
  loja → Conferir → Criar as variações na Shopee. Se repetir, a pendência estará em
  `debug_fulfillment`.

## 5.11.11.10 Várias fotos reais de referência e instruções extras para a IA (14/out/2026)

Pedido do dono: usar mais de uma foto como referência e dar instruções como "este produto tem 3
opções de cores; a capa deve mostrar as três". Sem DDL.
- **Fotos reais (até 4):** `ia_produto_extra.fotos_ref` (já existia, só a 1ª era usada) = a
  principal (`foto_ref_path`) + até 3 extras (outras cores/opções, ângulos, o conteúdo). Tela: coluna
  da foto no topo do produto (`FotoReferencia` em `ProdutoTopo.tsx`) — "+ Fotos" (várias de uma vez,
  reduzidas a 2.000 px acima de 3 MB por `prepararImagem`), ★ = principal (clicar noutra troca), ✕
  tira. "Trocar" substitui a principal (a antiga SAI da lista; antes virava extra) e "usar a do Tiny"
  idem; as extras ficam. Grava direto em `ia_produto_extra` (RLS `tem_modulo('ia')`).
- **Quem recebe:** `_shared/ia.ts` `fotosReaisExtras()` + `blocosFotosReais()` → briefing, texto e
  prompts de imagem (`ia-anuncio` **v4**, deploy 6) recebem todas, a principal primeiro;
  `ia-imagem-worker` **v3** (deploy 4) manda as extras logo depois da principal no `images/edits`
  (antes das imagens de contexto, teto `MAX_IMAGENS_EXTRA` 6) e no Gemini. Se a OpenAI recusar o
  conjunto (400): tenta só com as fotos reais, depois só a principal. `fotoReferencia()` deixou de
  apagar as extras ao congelar a foto do Tiny.
- **Instruções extras:** campo "Instruções extras para a IA" no topo do produto (`InstrucoesIa.tsx`).
  Mora em `ia_contexto` (escopo `sku`, papel `diretriz`, tipo `texto`, nome fixo
  **`NOME_INSTRUCOES` = "Instruções extras do anúncio"**, `aplica_em` textos + imagem) — aparece
  também no bloco Referências. **Toda diretriz de escopo SKU** (`ehInstrucaoDoProduto`) vira, nos
  prompts de imagem e na geração, o bloco "INSTRUCOES EXTRAS DO OPERADOR (OBRIGATORIAS)" com o tipo
  da foto ("a capa…" vale só para capas; sem foto citada, vale para todas). Diretrizes de
  categoria/global (36) seguem como contexto comum. O worker passa as instruções SEMPRE (antes, com
  prompt já escrito, os textos ficavam de fora e instrução salva depois nunca chegava à imagem).
- **Prompt anterior às instruções:** `EtapaFotos` compara `ia_prompt_imagem.updated_at` com o
  `updated_at` da instrução; o mais velho (e não editado à mão) mostra "instruções novas: o prompt
  será reescrito" e é reescrito (forçar) ao clicar em "imagem". Fotos de referência novas NÃO marcam
  o prompt como velho (a imagem já as recebe; para o texto do prompt considerá-las, "prompt").
- **Não testado ao vivo** (exige login e gasta IA): nenhuma geração com várias referências nem com
  instruções ainda. Os 4 arquivos no ar conferidos por sha256 com o repositório.

## 5.11.11.10 Produto PAI acha o anúncio pelas variações + selo "onde vende" abre o anúncio (14/out/2026)

Relato do dono: o 15182 (pai com variações 15177/15178/15186/15187) aparecia "Ottz: ainda não
anunciado" no envio, mas vende na Shopee Ottz. O anúncio (23297086602) tem `item_sku` **14423** (SKU
antigo); só as VARIAÇÕES têm os SKUs dos filhos. A busca era por `sku_pai = sku` e por variação com
o próprio SKU — o pai nunca casava, e o envio CRIARIA um anúncio duplicado.
- **`anuncio-publicar` v9 (sha256 `4dec2790…`):** `existentesShopee` também procura, em
  `shopee_anuncios_variacao`, os SKUs dos filhos (`produtos.sku_pai = sku`) → o anúncio deles. Com
  isso o modo padrão vira "atualizar".
- **`VariacoesShopee`:** acha o anúncio pelo mesmo caminho; se ele JÁ tem variações, mostra só um
  cartão "este anúncio já tem variações" com o link (o `anuncio-shopee-variacoes` recusa recriar).
- **`/ia/anuncios`:** o selo "onde vende" virou botão — abre a lista dos anúncios daquele canal
  (Shopee: link da loja e do Seller Center; Mercado Livre só Ottz, pelo espelho; TikTok; Amazon só
  aviso), procurando pelo SKU e pelos SKUs das variações, para conferir se é o anúncio certo.
- **Editar anúncio achado pelo ID (06/nov/2026, pedido do dono):** no cartão "Anúncio com este ID" de `/ia/anuncios`
  (`AnunciosAchados.tsx`), botão **"Editar no app"** → `/ia/gerar?sku=&canal=&empresa=&item=<ID>`. Produto aberto: o SKU
  do anúncio se é produto ativo (e é o único SKU ou não é variação), senão o pai comum das variações, senão o 1º SKU ativo;
  sem SKU ativo no catálogo, sem botão. Loja pelo `shop_id` (522186766 = ottz, 759046323 = svl; ML = espelho da Ottz). O
  parâmetro **`item`** abre a conferência do `Publicar`/`Envio` já em `modo: "atualizar"` com o `item_id` daquele anúncio
  (a função escolhe pelo `item_id` entre os existentes); trocar de destino limpa o `item`. O cartão `AnuncioAberto.tsx`
  no topo diz qual anúncio está aberto e, sem rascunho, oferece "Começar com o título do anúncio" (`ia_rascunho_criar` +
  título do espelho; a descrição fica em branco — escrever ou desmarcar Descrição na conferência). A escrita é a de
  sempre (prévia + confirmação). **Não conferido com login.**
- **Foto das OPÇÕES de anúncio com variações (06/nov/2026, relato do dono: "a foto das variações não funcionou para
  atualizar"):** a atualização da `anuncio-publicar` troca só a GALERIA (`image_id_list`); a foto de cada opção (8kg,
  10kg…) é do `tier_variation` e nunca era enviada (16321/item 56516765332: as capas das variações 16319/16320/16325
  estavam aprovadas e não foram). `anuncio-shopee-variacoes` **v9** `?modulo=fotos-opcoes {empresa, item_id,
  fotos:[{sku, path}], confirmar?}`: casa SKU → variação (`model_sku`) → opção do 1º grupo; prévia; com confirmar sobe as
  fotos e chama UMA vez `update_tier_variation` com os grupos/opções de hoje (mesma ordem e nomes), trocando só a imagem
  pedida (as outras ficam). Só aceita caminho de `ia_rascunho_imagem`; registro em `debug_fulfillment`
  (`etapa = <item>:fotos-opcoes`). Tela: bloco "Fotos das opções no anúncio da Shopee" (`FotosOpcoesShopee.tsx`, aba
  Anúncio com destino Shopee e aba Fotos do produto pai): hoje × fotos aprovadas do rascunho de cada variação (padrão =
  capa ambientada com texto), Conferir → Trocar (confirmação). **Não testado ao vivo** (o formato do
  `update_tier_variation` só com imagens é o da documentação).
  **No próprio envio (06/nov, noite — 15984 / item 47859963706, Ottz: galeria atualizada às 17h50, opções não):** o bloco
  ficava à parte e ninguém o usou. Agora o "Atualizar" da Shopee (`Publicar.tsx`, `fotoDaOpcao`), depois de trocar as
  fotos, faz prévia + confirmação do `fotos-opcoes` para a variação com o SKU DO PRÓPRIO rascunho, com a 1ª foto da
  galeria final quando ela é nova (vale também para "Atualizar também"). As outras opções (ex.: kit 16067) ficam com a
  foto de hoje; anúncio sem variações ou sem opção desse SKU = nada a fazer; pendência vira aviso apontando o bloco.
- **Minha Promoção no envio (06/nov):** cada linha mostra o nome da variação (o espelho guarda só o índice "0", "1"…
  em `shopee_anuncios_variacao.nome_variacao`; o nome vem do anúncio ao vivo pelo `ler`, ou do cadastro sem o nome do
  pai) e o CMV (`view_cmv_efetivo`).

## 5.11.11.11 Texto pré-aprovado e capa principal por loja (15/out/2026)

Pedido do dono, quatro regras:
- **Texto sempre aprovado.** O gatilho `ia_trg_rascunho_texto` (migração `ia_16_texto_pre_aprovado`)
  grava a etapa de texto como `aprovado` (`aprovado_em = now()`, `aprovado_por = auth.uid()`) ao gerar
  E a cada edição — antes voltava para `gerado` ("para revisar"). Texto copiado de outro produto pelo
  `ia-aproveitar` também entra aprovado (o aviso "confira nome e quantidade" continua aparecendo).
- **Capa principal por destino — `anuncio-publicar` v10** (`CAPA_DO_DESTINO` / `aplicarCapaDoDestino`):
  Shopee Ottz = "Menor preço da Shopee" (`capa_ambientada_shopee`, senão `capa_shopee_basica`, senão
  `capa_shopee_livre`); Shopee Bumi = `capa_ambientada_texto`; Mercado Livre Ottz e SVL =
  `capa_ambientada_limpa`. Achada a capa APROVADA do destino, ela vai na frente e **as outras capas não
  vão** para aquele destino (aviso na conferência). Sem ela, vale a regra antiga (qualquer capa na
  frente) + aviso "a capa principal deste destino é X, que não está aprovada". Amazon e TikTok: sem regra.
- **Ordem manual das fotos** arrumada em OUTRO destino (`ordemComum` no `Publicar`) não contém a capa
  deste: nesse caso a capa do destino vai na frente (criar: `base()`; atualizar: `ordemFinal(..., capa)`).
  Ordem arrumada no próprio destino é respeitada.
- **Capa escolhida na conferência (28/nov/2026, opção B do dono — "aprovei mais de 1 capa e não consigo escolher"):** `anuncio-publicar` **v18** aceita `opcoes.capa` (caminho de uma capa APROVADA) e devolve na prévia `capas` (todas as capas aprovadas) e `capa_principal` (a que vai). Com escolha, ela vai na frente e as outras capas saem, igual à regra; sem escolha, vale a regra da loja. Tela: bloco "Capa principal" na conferência (`EscolhaCapa` em `Publicar.tsx`) quando há 2+ capas aprovadas (criar e atualizar com Fotos marcado; não na oferta da Amazon); "Voltar à capa da regra da loja" desfaz. Vale só para o destino aberto: o "Atualizar também" segue a regra de cada loja.
- **Na data:** dos 61 rascunhos com capa aprovada, 17 têm "Menor preço", 46 a ambientada com texto, 12 a
  limpa e só 1 as três — a maioria vai precisar gerar a capa que falta para o destino.
- **Não testado ao vivo** (prévia/envio exigem login).

## 5.11.11.12 Variações num anúncio que JÁ ESTÁ RODANDO na Shopee (16/out/2026)

Pedido do dono: pegar um anúncio no ar e acrescentar opções (ex.: 15824 = kit 3× 15679, anúncio Ottz
49705431794 com as opções 3 un / 2 un → pôr 4 e 5), com a mudança indo ao Tiny e à Shopee. Decisões
dele: **opção B** (no Tiny, as opções ficam ligadas a um PRODUTO PAI com variações) e **os dois casos**
(anúncio que já tem variações e anúncio simples).
- **Tela:** bloco "Variações num anúncio que já está no ar" na aba Anúncio de `/ia/gerar` (destino
  Shopee, qualquer tipo de produto) → `AmpliarVariacoes.tsx`: escolhe o anúncio (`existentes` da loja ou
  ID digitado) → lê ao vivo → mostra cada opção de hoje com o que ela é no cadastro (kit de N× base, por
  `produto_kits`; precisa ser UM produto base para todas) → opções novas (qtd, nome — areia vai por peso
  —, preço = preço por unidade das de hoje × qtd, estoque = estoque do base ÷ qtd) → pai no Tiny →
  Conferir (Tiny + Shopee) → Aplicar (com confirmação listando tudo).
- **Pai no Tiny:** se já existe um pai ativo cujas variações são kits de 1 componente do MESMO base em
  TODAS as quantidades (ex.: **16361** = 1× a 5× 15679 → 16306/16302/16303/16304/16305), o anúncio passa
  a usar os SKUs dele e nada é criado no Tiny. Senão, cria um pai novo pela `tiny-produto-variacoes
  criar` (uma variação-kit por quantidade, INCLUSIVE as que já vendem — a API do Tiny não transforma
  produto existente em variação nem acrescenta variação a pai existente), termina os kits pendentes e as
  fotos como a criação por cores. Nome repetido no Tiny barra o kit (16523): a tela confere o nome do pai
  e das variações no espelho antes. Se alguma variação não virar kit, a Shopee NÃO é alterada.
- **Shopee — `anuncio-shopee-variacoes` v7:** `ler` (o anúncio ao vivo: `get_item_base_info` +
  `get_model_list`, estoque = soma do `seller_stock`) e `ampliar` (anúncio COM variações, um grupo só):
  `update_tier_variation` (opções de hoje na mesma ordem, com a foto, + as novas) → `add_model` (as
  novas) → `update_model` (SKU novo das opções de hoje; model_id, vendas e avaliações ficam) →
  `update_item` (`item_sku` = pai). Cada passo uma vez, para no 1º recusado, tudo em
  `debug_fulfillment` (`etapa = <item>:ampliar`). Anúncio SIMPLES: `criar` (init_tier_variation com a
  opção de hoje — preço e estoque atuais — + as novas) e depois `ampliar` só com o `item_sku`.
- **Depois de aplicar:** conferir no Tiny se o anúncio ficou ligado ao produto pai (o vínculo de anúncio
  do Tiny não é feito pela API — sem ele o estoque das opções novas não sobe; foi o que aconteceu com o
  anúncio criado direto em §5.11.7).
- **Não testado ao vivo** (exige login e mexe em anúncio no ar). Os formatos de `update_tier_variation`,
  `add_model` e `update_model` vêm da documentação da Shopee: o 1º uso real confirma — se recusar, a
  resposta está em `debug_fulfillment` e a mensagem diz o que já foi feito.

## 5.11.11.13 Fotos sem IA: subir à mão e trazer de anúncio no ar (18/out/2026)

Pedido do dono: subir fotos manualmente para o anúncio (e elas servirem a outros produtos) e ver as
fotos que já estão nos anúncios publicados. Decisão dele: as duas entram **para revisar**. **Mudou em 02/dez/2026 (pedido do dono):
foto subida, trazida de anúncio no ar ou escolhida em "Usar fotos de outro anúncio" / "Levar para os kits" já entra APROVADA**
(`ia-aproveitar` v3, publicada por commit fixo como a `shopee-chat`; a caixa "as fotos escolhidas já entram aprovadas" desliga).
As que já estavam "para revisar" antes disso continuam assim ("Aprovar todas").
- **Tela:** bloco "Fotos prontas, sem IA" na aba Fotos de `/ia/gerar` (`FotosNovas.tsx`, entre "Usar
  fotos de outro anúncio" e a geração). (1) Subir: arrastar ou escolher (JPG/PNG/WEBP, até 20; acima de
  3 MB reduz a 2.000 px por `prepararImagem`); o app grava em `ia-anuncios/manual/{sku}/{uuid}.ext` e
  chama `subir`; se falhar, apaga o que subiu. (2) Anúncios no ar: lista do espelho (`shopee_anuncios`
  das duas lojas, `ml_anuncios` só Ottz) — sem busca, os anúncios do próprio SKU, dos componentes (kit)
  e das variações (pai); busca por nome, SKU, ID da Shopee ou MLB (ID fora do espelho, ex. ML da SVL,
  abre direto). "Ver fotos" lê o anúncio AO VIVO e mostra todas, maiores; marca e "Trazer".
- **Edge fn `ia-aproveitar` v2:** `subir` (só aceita caminho `manual/<sku>/`), `no-ar` (Shopee
  `get_item_base_info` → `image.image_url_list`, assinatura da loja; ML `/items/{mlb}` →
  `pictures[].secure_url`, token da conta e `seller_id` conferido) e `copiar-no-ar` (só baixa de
  `*.susercontent.com`, `shopee.com(.br)`, `*.mlstatic.com`; grava em `no-ar/{mkt}/{item}/{hash}`; até
  12 por vez). Sem rascunho, cria um (`ia_rascunho_criar`). Sem DDL.
- **Como a foto vive:** linha em `ia_rascunho_imagem` com tipo **`manual_<8>`** / **`anuncio_<8>`** (uma
  foto por tipo, ordem > 100, depois das da IA), etapa `gerado` = para revisar. Por isso aparece em "Usar
  fotos de outro anúncio" e vai para outro produto pelo `aplicar` de sempre — caminhos `manual/` e
  `no-ar/` nunca são regravados, então a cópia aponta para o MESMO arquivo (`copiaCompartilhada`).
  O worker não refaz esses tipos (não há template `imagem_manual_*`): a grade esconde o "refazer"
  (`fotoSemIa` em `src/lib/iaAnuncio.ts`; `rotuloFoto` mostra "foto enviada" / "foto de anúncio no ar").
  Não são capa para a regra de capa por loja (§5.11.11.11) — a ordem se ajusta na conferência do envio.
- **Não testado ao vivo** (exige login): nenhum upload nem leitura de anúncio feitos. Conferido: tsc,
  build e a função no ar idêntica ao repositório.

## 5.11.11.14 "Refazer" a imagem parecia não fazer nada (18/out/2026)

Relato do dono (capa ambientada limpa do 15987 com "Mais foco no produto… retire o peso de baixo"): a
imagem ERA refeita (12h25:59, observação gravada), mas: (1) o worker regravava o MESMO arquivo
(`{ordem}-{tipo}.png`) e toda tela guarda o link assinado pelo caminho (30 min) — continuava mostrando a
antiga; (2) a observação ia só no FIM do prompt, depois de "Barra inferior: 8kg e 20kg"; (3) a capa
**limpa** (estilo 5, sem texto) recebia a barra do formulário de capa.
- **`ia-imagem-worker` v4 (deploy 5, conferido por sha256 com o repositório):** cada versão em
  `{ordem}-{tipo}-{hash10}.ext`; a anterior é apagada se era do próprio rascunho e nenhuma linha aponta
  para ela (cópias de outros produtos vivem em `compartilhado/`). O "o que mudar?" abre o prompt
  ("vale mais que qualquer instrução abaixo que conflite") e é repetido no fim.
- **`EtapaFotos.escreverPrompts`:** a capa limpa vai sozinha, com `sem_texto: true` e barra/selo/ícones
  vazios. O prompt da limpa do 15987 continua com a barra: reescrever pelo botão "prompt" da linha.
- Arquivos antigos (`{ordem}-{tipo}.png` sem hash) seguem válidos; viram o formato novo na próxima geração.
- **2ª rodada (18/out, "reescrevi o prompt e refiz a capa, mas continua igual"):** o prompt SALVO da limpa
  do 15987 não tinha mudado (o editor só gravava no botão "Salvar prompt"; o texto digitado se perdia) e
  ainda mandava desenhar "8kg 20kg". Feito: (1) os 6 prompts de capa limpa com barra (14983, 15987, 16310,
  16452, 16457, 16486) tiveram a linha "Barra inferior" trocada por "sem barra" no banco; (2)
  `ia-imagem-worker` **v5 (deploy 6, conferido)**: na capa limpa, as linhas Barra/Faixa/Ícones/Título do
  selo do prompt viram "sem" na hora de gerar + aviso "ESTILO SEM TEXTO" — vale para prompt antigo e
  editado à mão; (3) `EditorPrompt` salva ao sair do campo e mostra "não salvo / salvo".

## 5.11.11.15 Filtro "estoque parado" em /ia/anuncios (19/out/2026)

Pedido do dono: filtrar produtos de baixo giro ou com excesso de estoque, na mesma lógica dos agentes de relatório.
- **Regra = a do agente de compras** (`view_cobertura_fornecedor.status`): **sem giro** = tem estoque (Geral + Fulls) e
  vendeu 0 em 30 dias (todos os canais, pelo `pedidos_tiny`, kits abertos nos componentes); **excesso** = (estoque total +
  OC aguardando) ÷ venda/dia > **120 dias**. A lista lê o retrato do dia **`ads_cobertura_sku`** (refeito pelo
  `ads_metricas_atualizar()`, cron 147, 06h20 BRT) — a view ao vivo custa ~1,8 s. A MV ganhou `venda_30d`,
  `estoque_total`, `oc_aguardando`, `cobertura_com_oc_dias`, `valor_estoque`, `custo` (migração `ia_catalogo_giro`;
  SQL + rollback em `docs/ia-catalogo-giro.sql`; `ads_diagnosticar` lê por nome de coluna, não mudou).
- **Produto do catálogo → produto físico:** simples = ele mesmo; kit = os componentes (`produto_kits`); produto com
  variações = as variações (e os componentes delas). Produto com estoque NÃO sincronizado (`estoque_nao_sincronizado`,
  463 SKUs em 19/out — o `estoque_tiny` só cobre os SKUs-alvo) não entra: o agente também não classifica.
- **`ia_catalogo` v2.2 (`versao: 6`, 9 parâmetros — `p_giro` = `parado` | `sem_giro` | `excesso`):** cada linha (e
  variação) traz `giro` (lista dos físicos parados: status, dias, estoque, venda 30 d, valor) e `giro_valor`; a resposta
  traz `giro` (contagem dentro da situação/tipo) e `giro_em`; ordem nova `parado` (dinheiro parado). A de 8 parâmetros foi
  removida. Conferido: com o filtro desligado, total, contagens e SKUs de 4 cenários idênticos à versão anterior; ~0,9 s.
  Na data: 345 produtos de topo parados (243 excesso, 113 sem giro; ex.: família Creme Dental + Dedeiras Bumi
  R$ 26 mil parados, Xô Gatinho 11538 R$ 25,8 mil em excesso de 242 dias e todos os kits dele).
- **Tela:** fileira "Qualquer estoque · Estoque parado · Sem giro (30 dias) · Excesso (+120 dias)" com contagem e a hora
  do retrato (`?giro=` na URL); ligar o filtro já ordena por "Mais dinheiro parado em estoque". Selo na linha ("sem giro"
  vermelho / "excesso · N dias" âmbar + R$ parado; "no componente"/"nas variações" quando vem do físico) abre a lista dos
  produtos físicos. **Não conferida com login.**

## 5.11.11.12 Importar/atualizar produto do Tiny na hora (19/out/2026)

Pedido do dono: produto cadastrado no Tiny durante o dia não aparecia em `/ia/anuncios`.
- **Causa:** o espelho `produtos` só recebe produto novo na listagem da madrugada (cron 19). Desde a
  `tiny-sync-produtos` v29, `?modulo=produtos` chamado no meio do dia responde "passada de hoje já
  completa" **sem ir ao Tiny** (só `forcar=1` começa outra passada inteira), e `?modulo=detalhar&sku=`
  só serve a SKU que já está no espelho (precisa do `id_tiny`). Ou seja, não havia caminho para trazer
  um produto novo. **O atalho da tela de Promoções (`useCustoTinyAutomatico`, §5.9.1) também parou por
  isso** — ele chama `modulo=produtos` e depois `detalhar&sku=`; trocar pela função nova é pendência.
- **Edge fn `tiny-produto-importar` v1** (função nova, separada da `tiny-sync-produtos` crítica e da
  `tiny-produto-variacoes`; sessão de usuário qualquer, `verify_jwt` true): `POST {skus: [...]}` (até 20)
  → `GET /produtos?codigo=` (código exato) + `GET /produtos/{id}` → upsert em `produtos` com os MESMOS
  campos da listagem (`mapearItemBasico` da v29: custo, preço, situação, gtin, unidade, tipo_variacao,
  `tiny_alterado_em`) + do detalhe (foto, marca, categoria, fornecedor, estoque, pai,
  `detalhe_atualizado_em`) e a composição do kit em `produto_kits`. Já existe = atualiza. Traz junto a
  família: as variações de um pai (e liga `sku_pai`), o pai de uma variação e o componente de um kit
  que ainda não estão no espelho. Só LÊ no Tiny. Orçamento 22 s → `faltam` (a tela chama de novo).
  Responde `ok: true` + resultado por código (`itens[].ok/erro`) e `tudo_ok`. Registro em
  `debug_fulfillment` (`modulo = 'tiny-produto-importar'`).
- **Tela:** botão "Importar do Tiny" ao lado da busca em `/ia/anuncios` (diálogo `ImportarDoTiny.tsx`:
  códigos separados por vírgula/espaço, resultado com foto, novo/atualizado, custo, kit, variações, e
  "Ver na lista"); a lista vazia com busca oferece "Importar "<busca>" do Tiny agora"; menu "…" da
  linha → "Atualizar do Tiny" (relê custo, foto, kit, variações). Produto inativo no Tiny entra com
  `ativo=false` e não aparece na lista (o diálogo avisa).
- **Não testado com login** (o teste real é do dono pela tela). Conferido: preflight 200, sem sessão
  401, no ar = repositório por sha256 (`cea505f6…a470`).

## 5.11.11.16 Selo "Preço de Atacado" no lugar de "Menor Preço da Shopee" (20/out/2026)

Pedido do dono. Os três estilos de capa com selo de preço (1 Básica `imagem_capa_shopee_basica`, 3 Livre `_shopee_livre`, 6
Ambientada `imagem_capa_ambientada_shopee`) ganharam a **versão 3** com o selo **PREÇO DE / ATACADO** (v2 desligada, não
apagada); `imagem_capa_ambientada_texto` v3 só troca a frase "Sem faixa Menor Preço" e a regra
`inst_imagem_sem_logo_marketplace` cita o selo novo. Os nomes dos tipos (`capa_*shopee*`) e a regra de capa por loja
(§5.11.11.11) não mudaram. A tela (`EtapaFotos.escreverPrompts`) manda `faixa: "PREÇO DE|ATACADO"` explícito para esses
estilos — o texto de reserva da `ia-anuncio` (`blocoOperador`, título vazio) ainda fala em "MENOR PRECO / DA SHOPEE", mas
não é mais alcançado por eles (não republicada). O rótulo "Menor preço da Shopee" de `CAPA_DO_DESTINO` na `anuncio-publicar`
(aviso da conferência) também ficou o antigo. Prompts já escritos por SKU (`ia_prompt_imagem`) seguem com o texto antigo até
o "prompt" ser refeito.

**Complemento (20/out, mesmo dia):** a 1ª capa de selo de preço gerada depois da troca (15810) saiu com "AREIA DE GATO / BIO GOLD
FINA": a aba estava aberta antes da publicação e mandou o título vazio, e o texto de reserva da `ia-anuncio` ainda chamava esses
estilos de "Menor Preço da Shopee" — a IA não reconheceu o estilo novo e usou o nome do produto. Correções só no banco: os 29
prompts gravados desses estilos passaram a dizer PREÇO DE / ATACADO (os de título próprio 16506/14091 ficaram), e o
`meta_prompt_imagem` **v4** manda o selo PREÇO DE / ATACADO nos estilos 1, 3 e 6 mesmo sem título e mesmo se algo citar o nome antigo.
**Capa sem texto centralizada (pedido do dono):** `imagem_capa_ambientada_limpa` **v2** com o bloco CENTRALIZAÇÃO (produto ou conjunto
no centro do quadro, mesma margem dos dois lados, pet e objetos nas laterais) e a mesma regra acrescentada aos 19 prompts já gravados.
**Ainda saía de lado (29/out, print do dono, 15933):** o prompt pedia "centralizada" no meio do texto, mas a cena descrita era toda de um lado ("à esquerda a caixa de areia", "no canto direito a mandioca", gato lateral) e o modelo seguia a cena — e copiava 2 embalagens da foto de referência pedindo 1. Feito só no banco: bloco **"ENQUADRAMENTO CENTRAL"** (vale mais que qualquer outra instrução de composição: eixo do produto no meio, margens iguais, câmera de frente, cenário com peso igual dos dois lados, nada lateral acima de 15% da largura, quantidade a do prompt e não a da referência) no TOPO dos 27 prompts de capa limpa gravados; `imagem_capa_ambientada_limpa` **v3** começa com ele (cantos em equilíbrio, pet atrás do produto); `meta_prompt_imagem` **v5** manda abrir todo prompt de estilo 5 com o bloco copiado e descrever a cena equilibrada, sem "à esquerda/à direita" para o produto. Capas já geradas só mudam ao refazer a imagem.
**Fotos que não são capa saíam como capa (04/nov, print do dono: Lifestyle, Emocional, CTA e Capa limpa do 15984 quase iguais):** o meta-prompt é o mesmo para todos os tipos e traz as seções de capa (e, desde a v5, o bloco ENQUADRAMENTO no fim); o modelo aplicava a fotos comuns e escrevia "Estilo: 5 Ambientada sem texto" no prompt de lifestyle/CTA/emocional (37 prompts de não-capa no banco têm formato de capa, desde out). `meta_prompt_imagem` **v6** (só banco): logo depois da tarefa diz que tipo que não começa com `capa_` ignora as seções de capa e o Estilo 5, e o cabeçalho do Estilo 5 passou a dizer "SÓ capa_ambientada_limpa". Os 3 prompts do 15984 foram apagados (reescrevem no próximo "imagem"); os outros 34 antigos só mudam ao refazer o prompt.

## 5.11.13.2 "Onde vende hoje" também mostra onde está anunciado sem venda (25/out/2026)

Relato do dono: o 16457 (ASIN B0HNKZD9BN, criado pela tela em 19/out) não aparecia ligado à Amazon em `/ia/anuncios`.
Causa: os selos da coluna vinham só de `ia_hist_sku_canal` (pedidos dos últimos 120 dias) — anúncio sem venda não
aparece (na Amazon ele está DISCOVERABLE, 0 no CD, e a SP-API acusa "18076 outras limitações de listagem"). Agora
(`useAnunciados` + `canaisComAnunciados`, só front) o selo também vem dos envios do app (`ia_publicacao` publicado) e,
na Amazon, dos nossos SKUs de lá (`pesquisa_amz_meus_skus`, com ASIN); sem venda mostra "sem venda". O selo da Amazon
abre o anúncio pelo ASIN, o estoque no CD (`estoque_fulfillment`) e a busca do SKU no Seller Central.

## 5.11.13.3 Dados fiscais no Mercado Livre — teste de leitura (25/out/2026)

Pedido do dono (opção A: só testar). Feito por `net.http_get` no banco com o token de cada conta (o token não sai do
banco); nada gravado. Leitura LIBERADA nas duas contas:
- `GET /items/fiscal_information/{sku}` (produto simples) e `GET /items/{MLB}/fiscal_information/detail` (kit = `type
  bundle`, SKU `MLKIT_<MLB>` com o componente e a quantidade; variação por `variations[]`). `GET /items/{MLB}/
  fiscal_information` = 403.
- `GET /users/{id}/invoices/tax_rules` (lista) e `…/tax_rules/{id}` (detalhe por UF).
- **Os dados já existem no ML.** Ottz: 9 dos 20 SKUs mais vendidos são simples e todos têm NCM/origem, `can_invoice
  true`, regra **838502 "PRODUTO ICMS NORMAL"** (ICMS CST 00, criada por `batch-frule`) + 23 "Regra_recomendada_N" de
  jan/2024; os kits têm o bundle com os dados do componente. SVL: dados nos itens, `can_invoice true`, **sem regra
  tributária** (0). Divergência vista: **16069** ML 11081400 × Tiny 11062000 (a mesma da varredura Amazon).
  Comparação com o Tiny limitada (`produtos_fiscal` só tem 22 SKUs).
- Escrita (`POST/PUT /items/fiscal_information`) NÃO testada.
- **Botão (25/out, pedido do dono): edge fn `ml-fiscal` v1** (função NOVA — o limite de funções deixou criar) + bloco
  "Dados fiscais no Mercado Livre" (`FiscalML.tsx`) na aba Anúncio com destino ML. `previa` {empresa, sku, valores?} lê o
  ML e o Tiny (NCM e origem pela v3, CEST pela v2) e mostra hoje × vai ficar por SKU; kit = os componentes (o ML guarda o
  fiscal por SKU; vale para todo anúncio do produto); pai com variações = recusa (escolher a variação). `aplicar`
  {…, confirmar} = cadastro existente → PUT `/items/fiscal_information/{sku}` com o registro inteiro trocando só NCM/
  origem/CEST; SKU sem cadastro → POST com a regra da conta (Ottz `tax_rule_id 838502`, SVL `csosn 102`, como os que já
  existem). Um envio por SKU, sem repetição; só 405 (nada gravado) troca o verbo. Relê depois; registro em
  `debug_fulfillment` (`modulo ml-fiscal`). **Nenhum envio real ainda** (1º sugerido: 16069, depois do contador).

## 5.11.13.1 Títulos por loja — ENSAIO (23/out/2026)

Pedido do dono: título fiel ao produto E puxado pelos termos mais buscados de cada marketplace, e as duas lojas do
mesmo marketplace (Ottz × Bumi/SVL) com uma pequena diferença (1–2 palavras, só se fizer sentido). `ia-anuncio` **v6
(deploy 9, conferido idêntico ao repositório)** ganhou `?modulo=titulos-ensaio&chave=tit-23out-7c41e9` {sku, lojas?}
(expira 26/out 03:00 UTC; só lê e devolve, não grava): UMA chamada ao modelo para as 6 lojas (Shopee, ML e Amazon × Ottz/
SVL), com os termos de `ia_termos_busca` por marketplace, e uma conferência em código (`pares`: palavras trocadas entre
as duas lojas; fora da regra = mais de 2 ou iguais). Rodado em 6 SKUs (16640, 16627, 14953, 16637, 15987, 16457): fiel ao
produto, peso/capacidade e linha mantidos; 3 dos 6 pares da Shopee trocaram um trecho inteiro (3–4 palavras).
**2ª rodada (deploy 11, idêntico ao repositório; regras do dono):** composição com mais de um item ("Tofu e Mandioca",
"Mandioca e Minerais") é um bloco só, inteiro e junto em todas as lojas; o título PREENCHE a faixa do marketplace com
palavras-chave reais (Shopee 100–120, ML 54–60, Amazon 130–180; `FAIXA_TITULO`); conectivos em minúsculo (corrigido no
código); palavra repetida no mesmo título (gato/gatos contam igual) é recusada. O código confere tamanho, composição,
repetição e a diferença entre as lojas e, se algo sair da regra, devolve UMA vez ao modelo com a lista dos problemas.
Resultado: 6 de 6 sem problema no fim (ex.: 16457 ML 44 → 60 caracteres, "Granulado Higiênico Gatos Bento Mix Mandioca e
Minerais 10kg"). Na Amazon alguns títulos ficam com cara de lista de palavras no fim. **Ainda não ligado ao fluxo:** a `anuncio-publicar` só lê `ia_rascunho.titulo` (um título para todos os destinos).
**Título com a inicial de cada palavra em maiúscula (06/nov/2026, pedido do dono):** "Areia para Gatos Bumi Pet Care", nunca "Areia
para gato bumi pet care". Gatilho BEFORE `trg_ia_rascunho_titulo_maiusculas` em `ia_rascunho` → `ia_titulo_capitalizar(text)` (SQL +
rollback em `docs/ia-titulo-maiusculas.sql`): vale para todo caminho que grava o título (IA, "Salvar título" da conferência, "Trazer",
anúncio aberto pelo ID) e a `anuncio-publicar` lê daqui. Conectivo no meio fica minúsculo (e, de, da, do, para, com, em, no, na, ou, a, o,
por, ao, x, c/, p/; "Sem" fica maiúsculo — é palavra-chave em "Sem Enxágue"); palavra que começa com número e unidade solta ficam como
estão (4kg, 100%, 2 un, 500 ml); palavra com maiúscula no meio fica (PetLike, SVL); espaço duplo vira um. Os 9 rascunhos fora da regra
foram corrigidos (só no app; anúncio já publicado não muda). Templates `titulo_generico` e `titulo_mercado_livre` na **v2** com a regra.
**Título próprio da loja na Shopee (06/nov/2026, opção B do dono):** Ottz e Bumi aparecem na mesma busca, então a
loja que NÃO é a do rascunho (rascunho de Shopee → a outra loja; rascunho de outro canal → a Bumi) leva um título com
1–2 palavras diferentes. `ia-anuncio` **v7** (deploy 12) `?modulo=titulo-loja {sku, rascunho_id, empresa, forcar?}`:
parte do título do rascunho, troca 1–2 palavras por sinônimo/termo buscado da Shopee (`ia_termos_busca`), confere em
código (diferença 1–2 palavras, mesmos números, sem repetir palavra, ≤ 120) com UMA nova tentativa, passa pelo
`ia_titulo_capitalizar` e grava em **`memoria_calculo.titulos_loja["shopee:<empresa>"]`** = `{titulo, base, em,
manual}` — chave própria porque o bloco Preço regrava `destinos[...]` inteiro (o `PainelPreco` passou a ler a memória
fresca do banco e a mesclar o destino). `base` = o título de que ele foi feito: título do rascunho mudou = variação
velha; a tela refaz sozinha e a **`anuncio-publicar` v17** só usa a variação quando `base` é o título atual (senão vai
o do rascunho, com aviso). Tela (`Publicar.tsx`): na conferência da outra loja o título é gerado ao abrir, mostra o
título da loja-base e as palavras trocadas, "Outro título" refaz, e editar/salvar ali grava só o título da loja
(`manual: true`). Ottz × Bumi no Mercado Livre e na Amazon continuam com o mesmo título.

## 5.11.11.17 Família do produto na lista de produtos (17/nov/2026)

Pedido do dono: pesquisar um produto (ex. 16746) e ver tudo que o leva como kit ou variação. Filtro **`?fam=<sku>`** em `/ia/anuncios?ver=produtos`: menu "…" da linha → "Ver a família deste produto", ou o botão "Ver a família de <sku>" que aparece ao lado dos filtros quando a busca acha o SKU. **`ia_catalogo` v2.3 (`versao: 7`, 10 parâmetros — `p_familia` no fim; a de 9 foi removida; migração `ia_catalogo_familia`, fonte em `docs/catalogo-espelho-tiny/ia_catalogo_variacoes.sql`):** bases = `produto_familia_bases(sku)` (simples = ele mesmo; kit = os componentes; produto com variações = os componentes das variações); família = bases + todo kit que leva uma base; a lista mostra as linhas de topo que são da família ou têm variação da família. Resposta ganha `familia {sku, bases, n_kits}` e cada linha/variação `fam_qtd` (unidades da base que ela leva; nulo = fora). Na tela: faixa "Família do produto", variações da família já abertas, selo "produto base" / "leva N× o produto base" e variação de fora esmaecida. Sem o filtro a resposta é a de antes (total 1.320 conferido). 16746 → 6 linhas: ele, o kit avulso 16784 e os pais 16748/16757/16766/16776 (14 variações). Só no visual novo. Não conferido com login.

**Produção (17/nov):** 16799 "Areia Ottz Pet Fina 4kg" entrou em `producao_parametros` copiando a ficha do 16054 com a farinha **BRANCA (JAJU) — fina** (insumo 17), saco transparente 4 kg + etiqueta, prefixo `OTTZF4`.

## 5.11.11.18 Todo anúncio criado pelo app nasce NO AR (25/nov/2026, decisão do dono)

Shopee já nascia no ar (13/out); agora Mercado Livre e TikTok também. Só tela: `opInicial` em `Publicar.tsx` manda `fora_do_ar: false` para todo canal e a caixa "Criar e pausar" / "rascunho no TikTok" saiu (fica um aviso para conferir no Tiny o vínculo pelo SKU); nas variações do ML (`VariacoesML.tsx`) a caixa "criar pausados" saiu e o padrão é no ar. O envio em lote já mandava no ar. As funções seguem tratando `fora_do_ar` ausente como fora do ar (`!== false`), então o app sempre manda o valor. No TikTok `LISTING` = o TikTok ainda analisa antes de mostrar. Shopee com variações continua nascendo fora do ar por segundos e indo ao ar depois das variações.

## 5.11.11.18.1 Variações no Mercado Livre: nome próprio e características (09/dez/2026, relato do dono)

O envio do pai 16905 (Ecoprime, 2 variações) parava em três pendências: "título com 87 caracteres (o ML aceita até 60)" + `Item.family_name.length_invalid` (o family_name do ML aceita ~60; o título do rascunho é o da Shopee — no banco estava com 67, e o editor mostrava 57 sem ter salvo), "preencha Marca" (o pai criado pelo app não tem marca e o bloco de variações não mostrava as características) e "aprove ao menos 1 foto" (o rascunho do pai não tinha nenhuma foto). Feito: **`anuncio-publicar` v22** (commit fixo 319bb94) — no Mercado Livre, `opcoes.titulo` substitui o título; sem ele vale `memoria_calculo.titulos_loja["mercado_livre:<empresa>"]` se feito a partir do título atual (mesma regra da Shopee). `VariacoesML.tsx`: campo "Nome no Mercado Livre" com contador, "Encurtar" (corta sem partir palavra) e "Salvar nome" (só desta conta; o título da Shopee não muda); depois de conferir, as características que o ML pede (Marca *, Modelo…) aparecem com as opções da categoria e vão em `opcoes.atributos` para todas as variações (Marca sugerida "Bumi Pet Care"/"Ottz Pet" pelo nome); o que falta em todas aparece uma vez só, acima da tabela, e "aprove ao menos 1 foto" explica que as variações usam as fotos do produto pai. O envio de produto simples ao ML (`Publicar.tsx`) ainda usa o título do anúncio. Não conferido com login. **EAN (v23, commit 98a846e):** o cadastro do Tiny repete EANs entre produtos de marcas diferentes (7898774450243 = farinha Ottz 16054/16799 + bases do Ecoprime 16876/16877; o kit criado pelo app herda o do base) e o ML recusava com `item.attribute.invalid_product_identifier`. `eanDoProduto`: o código só vai se o único "dono" (produto simples, ou o componente de kit de 1 unidade; pai e kit de várias unidades não contam) for este produto; kit de várias unidades só com código próprio registrado em `ia_produto_extra`; senão vai sem GTIN e a coluna EAN das variações mostra "ainda não temos EAN" (o motivo no título). O CNP da GS1 estava deslogado nos dois Chrome: a lista dos EANs gerados por nós ainda não foi importada.

## 5.11.11.19 Fotos das variações em produto que não é o pai (01/dez/2026)

Relato do dono: no 14764 (kit, Shopee Bumi, anúncio 23693136160) não aparecia o bloco para gerar as fotos das opções, só o
aviso mandando gerar na aba Fotos. O anúncio ganhou 8/12/20 kg pelo `AmpliarVariacoes` no mesmo dia (pai novo **16863** →
16864/16866/16868) e o `FotosVariacoes` só aparecia em produto tipo V. Agora `FotosVariacoesDoAnuncio.tsx` (aba Fotos, destino
Shopee, tipo ≠ V) lê até 5 anúncios do produto ao vivo (`ler`), acha o pai das opções e mostra o mesmo bloco só com as opções que
estão no anúncio; opção sem pai vira link para o produto.
- **Briefing = o do PAI** (criado ao gerar, se faltar; `criarBriefing`): o do 14764 diz "5 pacotes, 20 kg".
- **A capa do produto aberto não é reaproveitada** (`naoAproveitarDe`): o 14764 é o mesmo kit da opção de 20 kg, e a capa dele,
  com a barra "8kg · 12kg · 20kg", entrava sozinha como foto dela. No pai, o reaproveitamento automático continua igual.
- A lista de fotos aprovadas do `FotosOpcoesShopee` é relida ao abrir (antes ficava em cache depois de aprovar).
- Testado com os componentes reais e respostas simuladas (nenhuma foto gerada); não conferido com login.
- **Pendente:** no `ampliar`, a troca do SKU do anúncio para 16863 foi recusada ("Item or model doesn't exist", 5 s depois de
  criar as opções; causa não apurada). As opções foram criadas.

## 5.11.12 Amazon — como seria CRIAR anúncio (ensaios de 13/out/2026, nada criado)

Pergunta do dono: como faríamos o envio de produtos para a Amazon. Hoje a `anuncio-publicar` só
ATUALIZA (v7). Ensaiado ao vivo na conta ACZ com o validador (`PUT listings item` +
`mode=VALIDATION_PREVIEW`, não aplica) pela sonda `amazon-anuncio-sonda` **v2** (slot
`amazon-lwa-debug` v15; `?ensaio=criar&sku=[&tipo=][&canal=fba|proprio][&forcar=novo][&completo=1]`,
`&bruto=1` devolve todos os atributos de um anúncio nosso = molde). A função recusa qualquer
escrita sem `VALIDATION_PREVIEW`.
- **Dois caminhos, decididos pelo EAN no catálogo** (`GET /catalog/2022-04-01/items?identifiers=
  &identifiersType=EAN`):
  - **A — o produto já existe na Amazon** (marca de terceiro): `requirements:
    LISTING_OFFER_ONLY` com `merchant_suggested_asin`, `condition_type`, `purchasable_offer`
    e `fulfillment_availability`. Do galpão (`DEFAULT` + `quantity`) = **VALID com esses 4
    campos**; FBA (`AMAZON_NA`) pede mais `supplier_declared_dg_hz_regulation` e
    `batteries_required`. `restrictions` veio vazio para o Pet Clean.
  - **B — ficha nova (ASIN novo, marca própria)**: `requirements: LISTING`. O esquema do tipo
    diz 6 obrigatórios, mas o validador cobra **~16–18**: além de título, marca, bullets,
    descrição, país e produto perigoso → `manufacturer`, `model_name`, `model_number`,
    `directions`, `specific_uses_for_product`, `color`, `warranty_description`,
    `external_testing_certification`, `batteries_required`, `number_of_boxes`, `unit_count`,
    `list_price` (`value_with_tax`, não `value`), `item_package_weight`,
    `item_package_dimensions` (+ `included_components`, `contains_liquid_contents`,
    `is_expiration_dated_product` em PET_SUPPLIES; ANIMAL_LITTER ignora esses três). Com tudo
    preenchido: **VALID** para Bumi Pet Care (creme dental 15814 e kit de areia 16034).
- **Marca:** "Bumi Pet Care" passa; **"Ottz Pet" = erro 5665 (marca não aprovada pela Amazon)** —
  areia Ottz (16054) não cria ficha até o dono pedir a aprovação da marca no Seller Central.
  Produto sem marca no cadastro (ex.: o pai 16486) = "marca obrigatória".
- **Tipo de produto:** areia = `ANIMAL_LITTER` (103 campos); os nossos anúncios de higiene estão
  em `PET_SUPPLIES` (109); a Amazon troca sozinha quando acha melhor (creme dental →
  `TOOTH_CLEANING_AGENT`, só aviso). A busca de tipo por palavras do nome falha às vezes —
  a tela precisa deixar escolher.
- **EAN é o ponto fraco do cadastro:** 789 de 2.267 ativos têm EAN (kits: 150 de 1.165) e **kit
  herda o EAN da unidade** (o "Kit 2/3/4/5" da areia 2 kg têm todos o mesmo). Na Amazon um EAN =
  um produto: o validador NÃO acusa a repetição, mas na criação real o 2º kit cairia na ficha
  do 1º. Kit precisa de EAN próprio, isenção de GTIN, ou entrar como variação (tema de
  quantidade) de uma ficha só. Achado na mesma linha: o EAN do kit 10933 no Tiny é o da
  unidade (aponta para outro ASIN que não o do nosso anúncio).
- **Tudo que vendemos na Amazon é FBA** (90 dias: ACZ 1.253, SVL 1.188 pedidos; zero do galpão).
  Criar o anúncio FBA não vende nada sozinho: precisa do envio ao CD (a aba Fulfillment › Envios
  já cuida do packing; o plano de envio é feito no Seller Central — a API de inbound deu 403).
  Vender do galpão exigiria estoque e pedidos Amazon pelo Tiny, que hoje só tem "Amazon FBA
  Classic".
- **SVL segue sem `merchant_token`** → nada de Listings nessa conta.
- **19/out/2026: SVL ganhou o `merchant_token` = `A1SV0PAWMH4T1F`** (informado pelo dono). Listings liberada: leitura do 15919/15922
  ok e ensaio de título VALID; a SVL tem 117 anúncios (26 compráveis), 49 sem NCM/origem e 9 com origem 1. Criar/atualizar
  anúncio, variações e varredura fiscal passam a valer para a SVL também.
- **Não ensaiado:** fotos por endereço assinado na criação (só no atualizar), variações
  (`parentage_level`/`child_parent_sku_relationship`/`variation_theme`), e a criação REAL
  (o validador não pega tudo — ex.: conflito de EAN, revisão da ficha).

## 5.11.12.1 Amazon — pesquisa pelo ASIN e variação em anúncio já criado (18/out/2026, só ensaio)

Pergunta do dono (com o ASIN B0GZLQVHQM): dá para pesquisar pelo ASIN e incluir variações num anúncio já criado?
Sonda `amazon-anuncio-sonda` **v3** (slot `amazon-lwa-debug` v18; fonte no repositório):
`?conta=ottz&asin=B0…[&pai=<sku pai existente>][&sku_filho=][&tema=SIZE][&valor=8kg]`. Só leitura +
`VALIDATION_PREVIEW`; nada foi alterado na Amazon.
- **Pesquisa pelo ASIN: SIM.** `GET /catalog/2022-04-01/items/{asin}` (título, marca, tipo, EAN, fotos e
  `relationships` = pai/filhos/tema) + **`searchListingsItems`** `GET /listings/2021-08-01/items/{merchant}?
  identifiers=<asin>&identifiersType=ASIN` = quais SKUs NOSSOS estão naquele ASIN (com pai/filhos). A busca
  por palavra (`keywords=<asin>`) também acha.
- **O que o ASIN mostrou:** B0GZLQVHQM (Areia Bumi 4kg, EAN do 15984) **já é filho** do pai **B0HLWGDZFN**
  (SKU pai **16358**, ACZ, tema **SIZE**), com os filhos 15984_FBA (4kg), 16330_FBA (8kg, ASIN B0HLWH7C47)
  e 16332_FBA. O Kit 2×4kg **15987** é ASIN SOLTO (B0HHFM5WXG, EAN 7892806719087, que o Tiny não tem).
- **Incluir variação em anúncio já criado: SIM, pela API.** PATCH no SKU que vai entrar:
  `parentage_level = child`, `child_parent_sku_relationship = {variation, parent_sku}`,
  `variation_theme = SIZE`, `size = "8kg"` **e** `external_testing_certification = "Não Aplicável"` (sem
  ele a validação recusa — mesmo já preenchido no anúncio). Ensaio do 15987 → pai 16358 = **VALID**; do
  15984_FBA = VALID. Pai novo (família do zero) = PUT com `parentage_level = parent` + tema + bullets,
  descrição e `batteries_required`. ANIMAL_LITTER aceita 55 temas (SIZE, NUMBER_OF_ITEMS,
  ITEM_PACKAGE_QUANTITY, ITEM_WEIGHT…).
- **Cuidados:** o validador olha um anúncio por vez — **não acusa tamanho repetido** na família (o 15987
  "8kg" bateria com o 16330_FBA "8kg"; usar "2x4kg" ou tirar um); o 15987 tem o aviso 18076 "outras
  limitações de listagem"; a SVL segue sem `merchant_token` (só ACZ). Filho NOVO (SKU sem anúncio) =
  ficha completa do caminho B (§5.11.12) + os campos de filho — não ensaiado junto.
- **Tela + função (18/out, dono escolheu B + C):** edge fn **`amazon-variacoes`** v1 (fonte no repositório; JWT
  de usuário + módulo `ia`; até 19/out 03:00 UTC `ler`/`previa` também aceitam a chave publicável — rota de
  ensaio): `ler {empresa, busca}` (ASIN/SKU → anúncio, família com o valor de cada filho e kits do mesmo produto
  base no Tiny, cada um marcado "pôr na família" se já tem anúncio ou "tamanho novo"), `previa` (validador) e
  `aplicar {confirmar}` (pai → entrar → novos, cada envio uma vez, para no 1º recusado; `debug_fulfillment`
  modulo amazon-variacoes). Tamanho novo = SKU `<sku>_FBA` com a ficha copiada de um irmão (título com
  "(valor)", preço, FBA, peso do kit = soma da composição — no Tiny o peso dos kits vem errado: 8kg com 4,01).
  Família nova: cria o pai copiando a ficha do anúncio pesquisado. Tela: bloco "Variações na Amazon" na aba
  Anúncio de `/ia/gerar` quando o destino é Amazon (`VariacoesAmazon.tsx`); Aplicar só depois de conferir o
  MESMO pedido sem pendência, com confirmação. Barra: valor repetido na família, EAN inválido, SKU já
  anunciado, tipo de produto diferente, pai de outra família.
- **Código de barras do tamanho novo (pergunta do dono — "marca genérica não precisa"): PRECISA.** Ensaio de
  18/out com o 15988 (12kg): sem código = erro **8560** com Bumi Pet Care, "Genérico" e "Generic"; com um EAN de
  formato válido = **VALID**. Sem código só passa se a marca tiver **isenção de GTIN aprovada** no Seller
  Central. A tela pede o EAN por linha; o do Tiny só vale se for do próprio produto (kit herda o da unidade).
- **Não testado ao vivo:** nenhum `aplicar` (escrita real) nem a tela com login. Ensaios VALID: 15987 → pai
  16358 como "2x4kg"; 15988_FBA (12kg) como tamanho novo com EAN.

## 5.11.12.2 Amazon — CRIAR anúncio pela tela de envio (19/out/2026)

Pedido do dono ("criar o módulo de criação de anúncios na Amazon"). Mesma tela e mesma função do envio da
Shopee e do ML: `anuncio-publicar` **v11/v12** (`montarCriarAmz` / `enviarCriarAmz`) + bloco "Criar anúncio
novo" de `Publicar.tsx` (antes travado para a Amazon). Só a conta **ACZ** (a SVL segue sem Merchant Token).
- **Caminho pelo código de barras** (`GET /catalog/2022-04-01/items?identifiers=<EAN>`; ASIN pai de variação
  fica fora): achou → **OFERTA** no ASIN que já existe (`requirements LISTING_OFFER_ONLY`: ASIN, condição,
  preço, FBA + produto perigoso/bateria; título, fotos e textos são os da ficha da Amazon); não achou →
  **FICHA NOVA** (`LISTING`). A pessoa pode trocar o caminho e escolher o ASIN. Restrições do ASIN
  (`/listings/2021-08-01/restrictions`) viram pendência.
- **EAN só se for DESTE produto:** digitado → `ia_produto_extra.gtin` → Tiny → cadastro; se outro produto ativo
  tem o mesmo (kit herda o da unidade — 15824 = o de 15679, 16303, 16304), não é usado (senão o kit cairia
  na ficha/oferta da unidade). EAN com dígito errado = pendência.
- **Ficha nova:** título, bullets (até 5), descrição (≤ 2.000), fotos aprovadas por endereço assinado (7 dias;
  a Amazon baixa), preço (`purchasable_offer` + `list_price`), FBA (`AMAZON_NA`), SKU **`<sku>_FBA`**,
  `model_number` = SKU, `unit_count`/`number_of_items` = soma do kit, peso e medidas pela mesma cadeia da
  Shopee/ML (`medidasDoAnuncio`), sem EAN = `supplier_declared_has_product_identifier_exemption`. Tipo de produto:
  areia/granulado/sílica = `ANIMAL_LITTER`, senão o 1º que a Amazon sugerir pelo nome (escolhível na tela).
- **Formulário montado pelo ESQUEMA do tipo** (`/definitions/2020-09-01/productTypes/{tipo}`, guardado por
  isolate): campos com sugestão (marca, fabricante, modelo, modo de uso, uso, garantia "Garantia legal de 30
  dias", componentes, líquido sim/não pelo nome, validade "não", origem BR, bateria não, produto perigoso "não
  aplicável", **cor em branco**) + os obrigatórios do esquema + **os que o validador apontar** (`attributeNames`
  dos erros que são campo do tipo; o próprio SKU às vezes vem ali e é ignorado). Valor digitado é convertido
  pelo formato do campo (lista → id da opção, booleano, número, `language_tag`). Campo que o tipo não conhece
  é tirado do corpo. A prévia passa tudo no validador (`PUT … mode=VALIDATION_PREVIEW`).
- **Erros traduzidos** (`traduzAmz`): 5665 marca não aprovada · 8560 falta EAN · 8541/8542 EAN de outro produto ·
  **8572** EAN não bate com a marca na GS1 · 8566 (vem junto do 8572).
- **Ensaios de 19/out (validador, nada criado):** 10933 Pet Clean → oferta no **B07YGQHYFL**, **sem pendência**
  (o produto já tem o anúncio `10933` — a tela avisa duplicado); 16457 Bento 10 kg → ficha nova pedindo só a
  **Cor**, e com cor dá **8572** (o EAN 7898778130264 não bate com "Bento" na GS1); 15824 kit Bumi → 8560 (sem
  EAN próprio). Envio real: NÃO feito (exige login; cria de verdade).
- **Rota de ensaio:** até 20/out 03:00 UTC a PRÉVIA da Amazon aceita a chave publicável (Shopee/ML e o envio
  seguem exigindo login — 401 conferido). `existentesAmz` passou a procurar também `<sku>_FBA`.
- **Depois de criar:** a Amazon processa em minutos (ficha nova pode levar horas para ganhar ASIN); só vende
  quando o estoque chega ao CD (envio pelo Seller Central; na SVL, pela Reposição).

## 5.11.12.3 Amazon — dados fiscais pela API (19/out/2026, só ensaio)

Pergunta do dono: dá para mandar os dados fiscais à Amazon pela API? Sonda `amazon-anuncio-sonda` **v4** (slot
`amazon-lwa-debug` v20): `?teste=fiscal&conta=ottz[&sku_amazon=X&ncm=&origem=&papel=&csosn=&cest=]` (só leitura
+ VALIDATION_PREVIEW).
- **No anúncio: SIM.** O esquema (ANIMAL_LITTER e PET_SUPPLIES) tem, todos opcionais: `ncm_code` (8 dígitos),
  `import_designation` (origem 0–8), `contributor_supply_chain_role` (distributor/manufacturer/importer),
  `tax_treatment` (CSOSN: csosn_102, _103, _300, _400, _500), `tax_classification_code` (CEST),
  `tax_legal_proceeding`. O PATCH desses campos dá **VALID** (ensaio: 15984_FBA com origem 0 + NCM 11062000;
  FBA-15825 com NCM, origem e papel). Os anúncios já têm NCM/origem/papel (preenchidos no Seller Central) e
  nenhum tem CSOSN nem CEST.
- **Achado:** o **15984_FBA** está com origem **1** (estrangeira, importação direta) — areia nacional deveria ser 0.
  Não corrigido (escrita real precisa do OK do dono).
- **`anuncio-publicar` NÃO manda nenhum campo fiscal** na ficha nova (§5.11.12.2): o anúncio nasce sem NCM/origem.
- **Notas fiscais: NÃO, por enquanto.** Invoices API (`/tax/invoices/2024-06-19/…`: NF que a Amazon emite no FBA e
  a nota de REMESSA do envio ao CD, `governmentInvoiceRequests`) e Shipment Invoicing (`/fba/outbound/brazil/v0`,
  só FBA Onsite) dão **403 nas duas contas**: os apps (Ottz Analytics, SISTEMINHA I) não têm o papel
  **"Tax Invoicing (Restricted)"** — papel restrito, pedido no Developer Central (a Amazon analisa). Na venda FBA a
  NF é emitida pela própria Amazon (Faturador), a partir dos campos fiscais do anúncio. O papel só LÊ notas: não
  grava atributo fiscal (isso é o anúncio).
- **Item A do briefing — feito (`anuncio-publicar` v13, deploy 14, conferido idêntico ao repositório):** toda criação
  pela tela (ficha nova E oferta em ASIN existente — os campos existem nos dois esquemas) leva `ncm_code` = NCM do Tiny
  ao vivo (8 dígitos; sem ele = pendência), `import_designation` = **0 sempre** (decisão do dono; Tiny ≠ 0 vira aviso
  "a NF sai diferente"), `contributor_supply_chain_role` e regime pela conta (`FISCAL_AMZ` no código: ACZ = regime
  normal, papel distributor; SVL = regime a confirmar) e `tax_classification_code` = CEST. Aparecem no formulário da
  conferência (dá para corrigir) e num resumo no bloco Amazon. **CEST:** a API v3 do Tiny NÃO traz o campo (chaves
  conferidas no payload); a função lê pela v2 (`produto.obter`, `TINY_V2_TOKEN`) — nos dois testes veio vazio (areia e
  perfume), não confirmado que a v2 devolve. **CST:** o esquema da Amazon só tem CSOSN (`tax_treatment`); para a ACZ
  (lucro real) nada vai nesse campo. Ensaio da prévia: 16457 (ficha) e 10933 (oferta B07YGQHYFL) com NCM 25059000 /
  33029019, origem 0, VALID. O **briefing citava `tiny-fiscal-offers`**: é um script de planilha sobre
  `tmp_fiscal_offers` (193 linhas) — não serve para o envio; o envio já lê o Tiny ao vivo. `tiny-fiscal-produtos` grava
  `produtos_fiscal` (22 linhas) e serve para a varredura.
- **1º anúncio Amazon criado pela tela:** 16457_FBA (ASIN B0HNKZD9BN), 19/out 12h09, pelo dono, com a v12 —
  **sem nenhum dado fiscal** (NCM, origem e papel vazios). O PATCH com NCM 25059000 / origem 0 / distributor dá VALID
  no validador; aplicar é escrita real (aguarda OK, junto com o 15984_FBA).
- **Correções APLICADAS (19/out, OK do dono):** 15984_FBA origem 1 → **0** (submission b3962f34…) e 16457_FBA
  NCM 25059000 + origem 0 + distributor (submission 4612b8b3…), ambas ACCEPTED e já relidas no anúncio. Feitas pela
  sonda v5 (`amazon-lwa-debug` v21) `?teste=fiscal-aplicar` — lê antes, valida, aplica UMA vez, relê; registro em
  `debug_fulfillment` (`modulo='amazon-fiscal-aplicar'`). A rota só aceita esses dois SKUs e morre em 20/out 03:00 UTC.
  `?teste=fiscal-varredura[&pagina=]` (só leitura) lista os anúncios com os campos fiscais: ACZ = 499 anúncios.
- **Varredura ACZ × Tiny (19/out, só leitura; planilha entregue ao dono para aprovar):** 499 anúncios, 62 "ativos"
  (venda em 90 d ou estoque no FBA); só 56 sem nenhuma divergência (31 dos ativos). Amazon sem NCM/origem: 299 (11
  ativos); sem atividade: 412; origem 1 na Amazon: 21 (8 ativos, ex. 15983_FBA, 0Q-MGF3-VY0C, J3-A6R2-YDMX, 16330_FBA);
  origem 5: 5; **NCM diferente do Tiny: 30** (9 ativos — Gatissimo/Kets/Mr. Miau com 35051000 na Amazon × 25059000 no
  Tiny; 14426 sílica 35051000 × 28112230; 16011 Mya Cat 35051000 × 11062000; 16163 11062000 × 11081400; 15818
  33051000 × 33059000) — NCM muda o imposto: confirmar com o contador antes de trocar. **Origem ≠ 0 no próprio Tiny:
  26 produtos** (Good Pad/PetLike 5, Ultra Secão, Tofu/Purple Moon/Great Pets 1, Kets White 2, Seresto 6, Drontal 2) —
  acertar no Tiny, senão a NF sai diferente do anúncio. 82 anúncios apontam para SKU que não existe mais no Tiny
  (antigos, sem venda). Tiny lido por `tiny-fiscal-produtos?skus=` → `produtos_fiscal` (a função não espera o 429 do
  Tiny: em lotes de 28 metade falhava; lotes de 5 com 8 s de pausa passaram). De-para usado: `sku_mapeamento`
  (J3-A6R2-YDMX = 15679 lá; o briefing dizia "produto do 15825") + tirar `_FBA`/`_FBAA`/`_FBM`/`FBA-`/`-FBA`/`- HJ`.
- **Regra do dono (19/out, `anuncio-publicar` v12, deploy 13): na Amazon, só produto Bumi vai com a marca própria;
  todo o resto vai como "Genérico"** (marca e fabricante; `/bumi/i` na marca do cadastro). Na FICHA NOVA de um
  Genérico o EAN do cadastro NÃO vai — é do fabricante na GS1 e dá **8572**; só vai se for digitado. `opcoes.sem_gtin`
  tira o código de qualquer produto. Ensaio no validador (16457 Bento Mix, conta ACZ): Genérico **sem EAN = VALID**;
  Genérico com o EAN = 8572 + 8566; "Bento" com o EAN = 8572 (o código nem é da Bento na GS1). Ou seja, a conta ACZ
  aceita "Genérico" sem código. A prévia devolve `amazon.marca`, `generico`, `ean_ficha`; a tela mostra o aviso e o
  campo EAN com o código que vai de fato. A OFERTA num ASIN que já existe não muda (a marca é a da ficha da Amazon).

## 5.11.12.4 Amazon — botão "só os dados fiscais" de anúncio que já existe (22/out/2026)

Pedido do dono (teste no ASIN B0HNKZD9BN = 16457_FBA). Bloco **"Dados fiscais na Amazon"** na aba Anúncio de `/ia/gerar`
quando o destino é Amazon (`src/components/ia/anuncio/FiscalAmazon.tsx`, ao lado do de variações): pesquisa por ASIN, SKU da
Amazon ou nosso SKU → tabela NCM / Origem / Atividade da empresa / CEST com "no anúncio hoje" × "vai ficar" (editável) × de onde
vem → Conferir (validador) → "Enviar só os dados fiscais" com confirmação listando de → para. Não mexe em título, fotos ou preço.
- **Onde mora no servidor:** `amazon-variacoes` **v2** (deploy 5), `?modulo=fiscal-previa` / `fiscal-aplicar` — e NÃO na
  `anuncio-publicar` (143 KB: o deploy pelo MCP exige colar o arquivo inteiro). Sugeridos: NCM do Tiny (v3), CEST do Tiny (v2),
  origem **0** (regra da casa), atividade pela conta (distribuidor nas duas). Só vai o campo que difere; ASIN com mais de um SKU
  nosso deixa escolher. Envio = um PATCH, sem repetição, relê o anúncio 3 s depois e grava em `debug_fulfillment`
  (`modulo=amazon-fiscal`, `etapa=<shop_id>:<sku amazon>`, antes/enviado/resposta/depois). Envio exige login; a prévia aceita a
  chave publicável até 23/out 03:00 UTC (ensaio).
- **CEST precisa do tipo:** `tax_classification_code` = `[{type: "cest", value, marketplace_id}]` — só com `value` a Amazon
  recusa (99022). Com o tipo: VALID (ensaio no 16457_FBA).
- **Testado (só prévia e validador):** B0HNKZD9BN já estava com NCM 25059000 / origem 0 / distribuidor (correção de 19/out) →
  "nada a enviar"; origem 1 e CEST digitados dão VALID. **Nenhum envio real feito por este botão ainda.**

## 5.11.12.5 Família na Amazon: tipo de produto errado pelo nome do cadastro (30/nov/2026)

Relato do dono ("tá ruim demais pra criar produto com variação na amazon"), pai **16837** (5 kits de 16746, criado pelo app
no mesmo dia). O produto base se chama "Farinha de Mandioca Fina Bumi 4kg" no Tiny (nome interno) e o anúncio é "Areia
Higiênica Biodegradável… para Gatos". A `anuncio-publicar` escolhia o tipo de produto da Amazon pelo NOME DO CADASTRO:
a Amazon devolvia **FLOUR** (farinha, alimento) e passava a exigir "Caminhos de Navegação Recomendados" — conferido ao vivo
(`/definitions/2020-09-01/productTypes?keywords=`): pelo nome do cadastro = FLOUR, pelo título do anúncio = ANIMAL_LITTER.
O bloco Família não mostrava nem deixava trocar o tipo. Junto: pai e kits criados pelo app nascem SEM marca no espelho e
iam como "Genérico"; a conferência do envio mostrava a mesma pendência duas vezes mandando usar outro bloco.
- **`anuncio-publicar` v19:** tipo pelo título do anúncio (nome do cadastro só de reserva; a regra areia/granulado/sílica
  olha os dois); produto sem marca herda a do `sku_base` / componente do kit / pai (aviso na conferência); variação que é
  kit de 1 unidade de um produto usa o código de barras dele (antes era descartado por "repetido"); "uso" e "líquido"
  também olham o título.
- **Tela:** `FamiliaAmazon` mostra e deixa trocar o **tipo de produto** (o pai decide, as variações vão com o mesmo) e a
  marca; as variações são conferidas 3 por vez (era uma por vez, ~25 s para 5); valor "N unidades" abre com variação por
  SIZE. Na conferência do envio (`Publicar`), produto pai na Amazon mostra só um aviso com o botão "Ir para Família na
  Amazon" (com anúncio existente o padrão segue sendo atualizar).
- **Não resolvido:** o "Nome do modelo" segue o nome do cadastro ("Farinha de Mandioca…"); kits de 2+ unidades não têm
  código de barras próprio (com a marca Bumi a Amazon pode exigir — 8560); o bloco Família fica no meio de outros dois
  blocos da Amazon. **Não testado com login** (a prévia exige sessão).
- **Duplicado no Tiny:** o pai **16853** (17h50, mesmo nome do 16837) ficou com as variações 16854/55/58/60/62 SIMPLES
  ("Registro em duplicidade - nome do produto já cadastrado", a mesma armadilha do 16523): inativar no Tiny. O "Criar
  produto com variações" ainda não barra nome repetido.
- **EAN próprio para cada kit, pelo CNP da GS1 (30/nov/2026, pedido do dono; cnp.gs1br.org, login dele no Chrome).** O validador da Amazon recusa
  ficha Bumi sem código (90220 `externally_assigned_product_identifier`; sem o pedido de isenção). Variação de 1 un = EAN do produto base; kits de 2+ =
  GTIN novo com "GTINs contidos: N × <EAN do base>" (modelo: 7898774450335 = 5 × 7898774450199). Caminho: Novo Produto › Copiar atributos de outro (o base)
  **SEM copiar peso bruto, peso líquido e conteúdo líquido**: copiados, viram o valor original e o CNP recusa gerar (GS1-2405 / GS1-2407); dois
  cadastros com o mesmo conteúdo também são recusados (GS1-1217), então o rascunho errado tem de ser excluído. "Finalizar" só mostra o resumo, NÃO
  salva ("Salvar" salva). Gerar exige a declaração de responsabilidade (OK do dono a cada vez). "Não possui CEST" e NCM 3505.10.00 iguais ao base (o
  15984 tem 1106.20.00 no Tiny: contador). O CNP para de responder depois de vários cadastros seguidos: não clicar de novo, esperar e conferir a lista.
  Gerados (× 7898774450311): 16839 2× **7898774450342** · 16842 3× **7898774450359** · 16851 4× **7898774450366** · 16852 5× **7898774450373** (no CNP e, desde o envio, em `ia_produto_extra.gtin`; **não** gravados no Tiny). **Família criada na Amazon ACZ em 30/nov 22h43 pela tela (1ª pela v19, pai + 5 aceitos):** tema SIZE (1 a 5 unidades), Cor Rosa, NCM 11062000 (Tiny; no CNP é 3505.10.00; decisão do dono em 02/12: vale o do Tiny, 1106.20.00, e o CNP deve ser corrigido); pai 16837 = B0HTD7Y3KF, 16838_FBA B0HTD9RV7K, 16839_FBA B0HTD2QWYH, 16842_FBA B0HTCYXX5D, 16852_FBA B0HTD61K46 (o ASIN do 16851_FBA demorou mais que os outros). EANs novos sem 8572. O 18076 com `LISTING_SUPPRESSED` aparece igual em anúncio BUYABLE (15984_FBA, 16330_FBA): não impede a venda. Limite: "Nome do modelo" foi como "Farinha de Mandioca Fina Bumi 4kg" (nome do cadastro). **"ACCEPTED" e ASIN NAO provam FBA nem familia:** a oferta/FNSKU das 5 so apareceram 60 a 80 min depois da criacao (ate la o Seller Central mostra "Oferta nao encontrada" e FBM; "Mudar para FBA" falha porque nao ha oferta; reenviar o 16839 pelo formulario nao acelerou: o 16838, sem nenhum toque, ficou pronto antes). `relationships` da Listings API e so a ligacao entre SKUs; a familia de verdade e o `relationships` do CATALOGO (`childAsins`), que estava vazio ate 1h25 depois e apareceu com os 5 filhos na leitura de 00h32, ~20 min depois de incluir e salvar SO o 16852_FBA em Seller Central > pai > Variacoes > "Adicione uma oferta independente existente" (nao da para saber se foi o salvamento ou so o tempo). Essa tabela exige Quantidade (veio 0): o filho seguiu `AMAZON_NA`, mas o PAI ficou com `fulfillment_availability` DEFAULT/0 (sem oferta). Regra: esperar ~2 h e reler o catalogo antes de mexer. "Gerar GTIN-13" pode levar minutos; o código só nasce no "Gerar GTIN ativo". Na Família, campo exigido e vazio (ex.: Cor) agora avisa e rola até o quadro.

## 5.11.13 Termos de busca reais no título, nas palavras escondidas da Amazon e no Modelo do ML (20/out/2026)

Pedido do dono: títulos pelo que o comprador realmente busca (opção B = A + palavras escondidas da Amazon). SQL +
rollback em `docs/ia-termos-busca.sql`.
- **Fontes:** Shopee = API de anúncios patrocinados **`ads/get_recommended_keyword_list`** (`item_id`, ~50 termos por
  anúncio com `search_volume` mensal REAL, `quality_score`, `suggested_bid`; ex. "areia para gato" 339 mil) — módulos
  `palavras` e `palavras-sku` da `shopee-ads-gestao` **v5** (slot `shopee-flashsale-probe`, deploy 21), gravam
  **`shopee_palavras`** (PK shop+item+termo); só leitura na Shopee. Amazon = Brand Analytics (`pesquisa_amz_brand_analytics`,
  só RANK, só a ACZ). ML = `pesquisa_ml_tendencias` (só posição); `pesquisa-ml` **v3** coleta também as categorias em que
  vendemos (`atuo`) e ganhou `?modo=tendencias` (131 categorias, 2.309 termos em 20/out).
- **RPC `ia_termos_busca(p_sku, p_titulo default null)`** (security invoker, authenticated + service_role; ~0,3 s): junta as
  três fontes do produto (+ variações e componentes do kit; ML pelas categorias dos nossos MLB e as 2 de cima). Relevância:
  o termo tem o **núcleo** (1ª palavra do nome) e é **confirmado** (todas as palavras já estão no vocabulário do produto =
  nome, categoria e textos de TODOS os rascunhos dele e das variações) ou **a conferir** (≥ 50% das palavras no nome).
  Marca de outro fabricante = `concorrente` (lista de `produtos`, `pesquisa_amz_asins` + fixa; a própria marca não conta).
  Sem `unaccent`: `ia_norm()` tira acento por `translate`; `ia_tokens()` = palavras ≥ 3 letras sem stopwords e sem plural.
  Devolve as 3 listas (com `no_titulo`), `palavras_ocultas` (palavras dos confirmados que o título NÃO cobre, ≤ 249 bytes),
  `modelo_sugerido` (as mesmas na ordem do ML, ≤ 60) e `cobertura` (fortes no título). Só os CONFIRMADOS viram palavras
  escondidas e Modelo. Testado como `authenticated` (15984, 11538).
- **IA de texto (`ia-anuncio` v5, deploy 7):** título, descrição e bullets recebem "TERMOS QUE OS COMPRADORES REALMENTE
  BUSCAM" (o canal do anúncio primeiro, até 12 por fonte com volume/posição) + "A CONFERIR" (só se a foto/rótulo confirmar)
  + "nunca marca de outro fabricante". Falha da RPC = gera sem o bloco. `memoria_calculo.termos_busca` = quantos de cada fonte.
- **Envio (`anuncio-publicar` v14, deploy 15):** Amazon ficha nova → `generic_keyword` no formulário; Amazon atualizar →
  `campos.palavras` (ligado por padrão; vira falso sozinho se não há palavra ou já é a mesma; `opcoes.palavras` troca o
  texto) com patch `replace /attributes/generic_keyword`; ML criar → **MODEL** entra sempre que a categoria tem, com o
  `modelo_sugerido` (digitado > termos > palpite do ML). **Não testado ao vivo** (exige login; nenhum envio feito).
- **Tela:** bloco "Termos de busca" na aba Anúncio de `/ia/gerar` (`TermosBusca.tsx`): três colunas, ✓ = já no título,
  itálico = a conferir, riscado = concorrente, cobertura do título, palavras escondidas/Modelo para copiar e "Atualizar
  palavras da Shopee" (lê sozinho 1× por tela se o produto tem anúncio e o dado falta ou tem > 30 dias). Na conferência da
  Amazon (atualizar), linha "Palavras de busca (escondidas)" hoje → vai ficar, desmarcável.
- **Limites:** Amazon e ML não dão volume (só posição); a Shopee sugere só para anúncio que já existe; termo "a conferir"
  pode ser de outro tipo de produto (tofu, sílica numa areia de mandioca) — por isso nunca vai para palavras/Modelo.

## 5.11.13.4 Aba Anúncios em três visões: Produtos · Anúncios no ar · Mudanças (16/nov/2026)

Pedido do dono ("melhorar todo o layout da aba de anúncios, UX e acompanhamento"); proposta aprovada em
https://claude.ai/artifact/97jDGeVyqvZr6xZhfzwmj1 ("pode aplicar, abre em Anúncios no ar, começa pela Shopee").
- **Rota `/ia/anuncios?ver=`**: sem `ver` = **Anúncios no ar** (padrão), `produtos` = a lista de sempre (criar/enviar com IA),
  `mudancas`. Seletor `SeletorVisao` no topo das três. Os "voltar" de `/ia/gerar` vão para `?ver=produtos`. Telas em
  `src/components/ia/anuncios/Acompanhamento.tsx` (só apresentação; a lista de produtos fica de reserva na `ProtecaoPacking`).
- **Anúncios no ar** (Shopee, uma linha por anúncio/loja): preço, vendas 7 d × 7 d antes, ADS com ROAS × meta (barra), margem antes e
  depois do ADS, estoque do anúncio em dias de venda, última mudança, etiqueta do teste A/B. Faixa **Pede atenção** (cada cartão
  filtra): estoque (vende ≥ 7 un/7 d e dura < 7 dias), vendas caindo (≥ R$ 500 antes e −30%), prejuízo depois do ADS (ADS ≥ R$ 20 e
  margem pós-ADS < 0), testes com pendência, mudanças do sistema em medição (7 dias). Linha aberta = vendas por dia (28 d, roxo = dia
  com mudança), histórico com o resultado de cada mudança, bloco do teste (`BlocoOQueFazer`), Editar anúncio / Análise de ADS / Ver na Shopee.
- **Mudanças**: tudo que mudou em 30 dias — `app` (envios do sistema, `ia_publicacao`), `teste` (`anuncio_teste_log` +
  `ads_config_historico` origem teste_ab), `fora` (retrato diário `ads_anuncio_snapshot`: preço de venda, promoção, situação; e ADS
  capturado de fora) — com **resultado** = receita dos 7 dias antes × dos 7 dias a partir do dia (só dias fechados; < 7 dias = "medindo").
  Filtros: origem, piorou (≥ 3 dias medidos, ≥ R$ 200 antes e −30% por dia), falhou, o que mudou, loja.
- **Banco** (`docs/anuncios-no-ar.sql`, migrações `anuncios_no_ar` e `anuncios_no_ar_estoque_variacoes`; só funções): `anuncio_mudancas_lista(dias,
  itens?)` (fonte única das mudanças; o preço trocado pelo teste não repete como "fora"), `anuncio_mudanca_efeito`, e as RPCs
  `anuncios_no_ar(...)`, `anuncios_mudancas(...)`, `anuncio_no_ar_detalhe(shop, item)` (security definer; `tem_modulo('ia')` ou `'ads'`).
  ~0,5 s cada. Vendas/margem/ADS = `ads_metrica_anuncio_dia` (MV diária das 06h20: os números são até ONTEM); estoque =
  `shopee_anuncios.estoque_total` ou a soma das variações (espelho do catálogo, não o galpão).
- **Limites:** só Shopee (ML não tem venda por anúncio, só por SKU; Amazon/TikTok sem ADS) — os outros aparecem apagados no seletor;
  mudança de foto/texto feita no Seller Center não é detectada (o retrato só guarda preço, promoção e situação); o T3-B (anúncio a
  criar) não tem linha, aparece só no painel de testes. `ads_config_registrar` grava TODAS as diferenças com a origem passada: o
  orçamento 12 → 15 da campanha 110376031 saiu como teste_ab sem ter sido enviado (corrigido para externo). Não conferido com login.

## 5.11.13.5 Aba Anúncios — os quatro marketplaces, período e ações no histórico (16/nov/2026, 2ª parte)

Pedido do dono ("aplicar o restante da tela de anúncios, ícones nos marketplaces e um filtro com todos, marcado de início").
SQL + rollback em `docs/anuncios-no-ar-marketplaces.sql` (migração `anuncios_no_ar_marketplaces`; substitui as funções de
`docs/anuncios-no-ar.sql`, com parâmetros novos NO FIM e com padrão).
- **Um "anúncio" por marketplace** (`anuncio_base()`, cadastro único): Shopee = item por loja; **ML** = MLB da conta Ottz
  (`ml_anuncios` ativos; a SVL não tem espelho); **Amazon** = SKU da Amazon por conta (`pesquisa_amz_meus_skus`; no ar = estoque no CD
  ou venda em 30 dias; preço = último vendido); **TikTok** = `product_id` da loja ACZ (variações = `sku_id`).
- **Números por anúncio e dia** (`anuncio_dia(de, ate)`): Shopee = `ads_metrica_anuncio_dia`; **ML = venda e margem do SKU rateadas**
  pelos anúncios ativos do SKU na proporção das visitas de 30 dias (o ML não liga venda a MLB — mesma regra da /saude-ml; a linha vem
  com `rateado` e a tela mostra "≈"), ADS do próprio MLB; Amazon e TikTok = **`mv_anuncio_dia_outros`** (margem do pedido da
  `view_margem_pedido_v2` rateada pelos itens, 60 dias, ~1 mil linhas, 0,2 s; cron `anuncio-dia-outros-refresh` `26 9 * * *`). Sem ADS
  em Amazon/TikTok ("ADS não integrado"). Meta de ROAS do ML = a da CAMPANHA do anúncio (`ml_ads_anuncio_diario` → `ads_config_atual` mkt ml).
- **Mudanças** (`anuncio_mudancas_lista` ganhou a coluna `mkt`): envios do app nos 4 canais (`ia_publicacao`), retrato diário de Shopee e ML,
  ADS da Shopee e do ML (mudança de campanha do ML aparece nos anúncios dela com gasto em 14 dias) e o teste A/B.
- **RPCs:** `anuncios_no_ar(..., p_mkt default 'shopee', p_dias default 7)` (a tela manda `todos`; devolve `por_mkt`, `dias`, e por linha
  `mkt`, `shop` = id da loja em TEXTO — o do TikTok não cabe em número do JavaScript —, `item_id` texto, `link`, `asin`, `rateado`);
  `anuncios_mudancas(..., p_mkt)`; `anuncio_no_ar_detalhe(p_shop, p_item, p_mkt)` (+ `teste` = contador da regra de parada: cliques e ROAS do
  ADS desde o dia em que o braço foi aplicado). Período 30 dias escala as regras da faixa (vende ≥ 1 un/dia; caindo ≥ R$ 500 × 30/7; ADS ≥ R$ 20 × 30/7).
  ~0,7–0,9 s cada (medido como usuário). Busca aceita ID do anúncio, MLB com ou sem "MLB", ASIN, SKU e nome.
- **Filtro Simples / Kits (28/nov/2026, pedido do dono):** `anuncios_no_ar` ganhou `p_tipo` (`simples` | `kit` | `misto`, default null),
  `tipo_prod` por linha e `por_tipo` (contagem dentro do marketplace/loja). Tipo = `produtos.tipo` dos SKUs das **variações**
  (`shopee_anuncios_variacao`, `tiktok_produtos.seller_sku`; sem variações, o `sku` do anúncio): nenhum K = simples, todos K = kit,
  os dois = misto. O SKU "pai" (tipo V) NÃO conta — contando, 294 anúncios viravam "misto" por engano. 28/nov: 1.063 simples · 1.003 kits
  · 8 mistos (SKU sem cadastro = não-kit). Variações agregadas uma vez (CTEs `vs`/`tt`): por anúncio (lateral) a função ia de 0,65 s para
  1,3 s. Migração `anuncios_no_ar_tipo` (troca de trechos da função no ar; drop + create por mudar a assinatura; mesmos grants), SQL +
  rollback em `docs/anuncios-no-ar-tipo.sql`. Tela: botões "Simples" · "Kits" · "Simples + kit" com contagem, ao lado de "Mudou nos
  últimos 7 dias"; parâmetro de URL `tk` (o `tipo` já é da visão Produtos). Não conferida com login.
- **Tela** (`Acompanhamento.tsx`): seletor Todos · Shopee · Mercado Livre · Amazon · TikTok com ícone (`public/logos/*-icon.png`) e contagem,
  `?mk=` (sem valor = Todos, o padrão); ícone do marketplace em cada linha; Período 7/30 dias (`?dias=30`); Mudanças com o mesmo seletor,
  período 30/7 dias (`?per=7`) e, nas linhas de teste A/B, **Desfazer** (braço) ou **Tentar de novo** (o que falhou) — as mesmas chamadas do
  bloco "O que fazer", sempre com a leitura ao vivo e a confirmação antes. Editar anúncio abre `/ia/gerar` no canal do marketplace.
- **Limites:** ML por anúncio é estimativa quando o SKU tem mais de um MLB; Amazon sem preço cheio nem histórico de preço (não há retrato);
  TikTok sem retrato diário (só os envios do app aparecem em Mudanças); testes A/B só na Shopee. Não conferido com login na tela.

- **Filtro "Mudanças medidas" (16/nov, pedido do dono):** em Mudanças, `p_filtro = 'medidas'` = mudança que deu certo e já tem os 7 dias
  fechados depois dela (`ok and dias_depois >= 7`; tira as "medindo · sai em" e as que falharam); `contagem.medidas`; `?f=medidas`. Migração
  `anuncios_mudancas_filtro_medidas` (mesma assinatura). Com "Últimos 7 dias" o filtro fica vazio por definição (nada completou 7 dias).

## 5.11.13.6 Lançamento da Areia Ottz Pet Fina (16799) — plano, kits no Tiny e rascunhos (19/nov/2026)

Plano aprovado pelo dono (estudo + plano em https://claude.ai/artifact/Ad7sCtARueeCCMYKNqsbnw): 6 anúncios na Shopee, 3 na loja Bumi (MC 15%, ROAS 30 —
"é o teste") e 3 na Ottz em kits (MC 20%, ROAS 10), cada um com um título de palavra-chave diferente e um estilo de capa novo. Kit de 12 kg mantém a margem.
- **Tiny (criados pela tela "Criar kit ou produto com variações", base 16799):** **16801** (4/8/12/16 kg → 16804, 16806, 16807, 16808), **16812** (8/12/16/20 kg →
  16814, 16821, 16825, 16826) e **16827** (8/16/24 kg → 16829, 16830, 16831). Preço no Tiny = o do plano (4 kg 42,90 · 8 kg 74,90 · 12 kg 123,90 · 16 kg 152,90 ·
  20 kg 181,90 · 24 kg 221,90). **Os dois da loja Bumi (criados em 19/nov de manhã, mesma tela):** **16832** "… Fina 8kg e 20kg …" (16833 8 kg 64,90 · 16834 20 kg 159,90) e o kit avulso **16836** "… Fina 8kg …" (2× 16799, 64,90). "Bumi" aqui é só a LOJA: os seis anúncios são kits do mesmo produto, a Areia Ottz Pet Fina 16799. A sugestão de SKUs do diálogo veio vazia na véspera (extensão do Chrome caindo) e voltou ao normal no dia seguinte.
- **Rascunhos** (`ia_rascunho`, criados por `ia_rascunho_criar` em nome do dono, texto aprovado copiado do rascunho do 16799 com a linha de tamanhos trocada):
  16799 · shopee · svl (Bumi 1, R$ 36,90), 16836 · shopee · svl (Bumi 2, R$ 64,90), 16832 · shopee · svl (Bumi 3) e os pais 16801 / 16812 / 16827 · shopee · ottz. `memoria_calculo.plano`, `margem_desejada` e
  **`precos_variacoes` = {sku: preço}**.
- **`VariacoesShopee`:** o preço de cada variação passou a ser preço planejado do rascunho do pai (`precos_variacoes`) > margem do rascunho (`margem_desejada`) >
  margem padrão da Shopee (antes sempre a padrão, 30%).
- **Capas:** instrução por produto em `ia_contexto` ("Instruções extras do anúncio", `aplica_em = {imagem}`) com o estilo de cada um: 16799 cena com gato e close do
  grão · 16836 faixa "preço de atacado" · 16832 texto gigante "20KG" · 16801 escada de tamanhos · 16812 close do grão · 16827 atacado com texto gigante. As capas ainda não foram geradas.
- **Painel de Testes A/B:** teste "Areia Ottz Pet Fina - lançamento nov/2026" em `anuncio_marcacao` (braços Bumi 1–3 e Ottz 1–3, `item_id` nulo até publicar; tarefas
  `tipo manual` com conferência automática de título, preço por SKU e ROAS; leitura provisória 05/12; parada = 150 cliques com ROAS abaixo do empate, 6,7 Bumi / 5 Ottz).
- **Braço → editor de anúncio (19/nov):** `anuncio_marcacao.sku_planejado` (Bumi 1 16799 · Bumi 2 16836 · Bumi 3 16832 · Ottz 1 16801 · Ottz 2 16812 · Ottz 3 16827)
  e a view devolve `sku_editor` (planejado, senão o `sku_pai` do anúncio), `empresa_editor` (759046323 → svl) e `rascunho_id` (ia_rascunho shopee mais recente).
  No `PainelTestesAB`, a linha de braço sem anúncio abre direto `/ia/gerar` no rascunho (botão "Criar anúncio"); braço já publicado ganha "Editar" (modo
  atualizar, `item`); a seta abre as tarefas. Braço novo de teste: preencher `sku_planejado`. SQL + rollback: `docs/anuncio-marcacao-sku-planejado.sql`.
- **Pesquisa na Shopee:** o Chrome tem dois navegadores ligados; o "Browser 1" é o logado como comprador (bumipetcare) e mostra "vendidos por mês" com
  `sortBy=sales`; o "Browser 2" é o do app. A saída do `javascript_tool` corta em ~1.000 caracteres e bloqueia texto com `=`/`?`.

## 5.11.13.7 Aba Anúncios — Metas e preços (16/dez/2026, protótipo aprovado pelo dono)

Metas do dono para a Shopee nos produtos fixos: **margem de contribuição ≥ 18% e ADS ≤ 4%** das vendas. Produto com muito estoque ou de venda ocasional fica fora. **Mya Cat entra; da Pet Clean só Adestradores e Xô Gatinho** (o resto da marca = grupo `fora`; exceção por SKU em `preco_meta_sku`). Tela `/ia/anuncios?ver=precos` (`MetasPrecos.tsx`, `ConferirPrecos.tsx`, `metasPrecosConta.ts`).
- **Banco** (`docs/metas-e-precos.sql`, com o desfazer): `precos_metas_calcular()` (cron `precos-metas-diario` `37 10 * * *`, 1,2 s) lê `ads_margem_anuncio` (30 dias) + retrato de preços do dia + `cmv_na_data` de hoje e grava `preco_meta_anuncio` (um por anúncio, `vars` com preço sugerido por opção) e `preco_meta_dia` (histórico). Grupos: `ok` (≥ 18% em 30 d) · `alvo` (com preço e custo de hoje já dá) · `preco` (até 6% de aumento resolve, ou margem ≥ 15%) · `custo` · `fora` · `escoar` · `ocasional`. Ondas: 1 = aguenta perder ≥ 16% dos pedidos (queda típica medida no histórico), 2 = idem mas pesa > 10% das vendas, 3 = esperar. Preço sugerido = o menor terminado em 9 que dá 18%, já com a faixa de tarifa. Saldo de produto fabricado (`producao_parametros`) não vale para "escoar". A margem por anúncio é SEM a taxa de 5% da campanha da Bumi (regra 1000091, só pedidos válidos); a do topo é a real.
- **Envio:** conferência lê ao vivo a promoção do anúncio (`acharDescontos`), bloqueia fora de promoção e preço ≥ cheio, e manda `shopee-promocoes atualizar-itens&propagar=1`, um por vez, sem repetir. A medição (`preco_medicao`) é aberta ANTES do envio; sem resposta fica `enviando` e a tela pergunta o que aconteceu. Só por clique do usuário (módulo `ia` ou `ads`).
- **Medição:** `precos_metas_medir()` compara pedidos por dia com até 10 anúncios parecidos (0,4× a 2,5× dos pedidos, sem mudança de preço ≥ 3%); o dia do envio não conta. Veredito manter / limite / voltar / poucos; avisa no Discord (#atualizações, sem valores) quando passa do limite. Nada volta sozinho: "Voltar o preço" passa pela mesma conferência.
- **Custo ou kit:** decisão por produto base → `custo_revisao` + tarefa no quadro (`custo_revisao_salvar`).
- **ADS que faltava por anúncio:** `shopee_ads_campanha` só tem campanha de produto. **GMV Max da loja** (`ads/get_gms_item_performance`, só POST) e **anúncio em grupo** (não vem na lista de campanhas; `get_product_campaign_daily_performance` responde com o id, cadastrado à mão em `shopee_ads_grupo`) vão para `shopee_ads_extra_diario` pela edge fn `shopee-ads-loja` v2 (`?modulo=capturar`, crons `shopee-ads-loja-ottz/svl` 02h52/02h56; `&dry=1` só soma). Entram nesta aba e, pela `anuncio_dia`, em Anúncios no ar e Mudanças; **não** entram em /ads-shopee, `ads_margem_anuncio` nem no agente de ADS. O total da loja (DRE, Dashboard) já estava certo. Ainda há ~R$ 480 em 30 dias na Bumi sem anúncio identificado. **Nunca dizer "vende sem ADS" a partir de gasto zero por anúncio.**
- Criação agendada: cron `metas-precos-criar` (16/dez 22h37 BRT, até 3 tentativas; se desagenda), carga de 60 dias do ADS às 23h02–23h11 e 1º retrato às 23h14. Conferir: `select resultado from debug_fulfillment where modulo = 'metas-precos-ddl' and etapa = 'resultado'` e `select grupo, count(*) from preco_meta_anuncio group by 1`. Testado com Shopee simulada e, no banco, com tudo desfeito; **nenhum preço real enviado ainda e não conferido com login.**

## 5.11.14 IA · Anúncios — envio ao TikTok Shop da Ottz/ACZ (11/nov/2026)

Pedido do dono (a Bumi ainda não autorizou o app no TikTok, então começou pela loja da Ottz, `shop_id 7496181924415506972`).
- **Edge fn `anuncio-tiktok` v1** (função NOVA, separada da `anuncio-publicar`; fonte em `supabase/functions/anuncio-tiktok/`;
  JWT de usuário + módulo `ia`): `previa` e `enviar` com o MESMO contrato da `anuncio-publicar` (o `Envio` de `Publicar.tsx` serve
  igual). A tela manda para ela quando `destino.canal = "tiktok"` (`chamarPublicar` em `src/lib/iaAnuncio.ts`); `existentes` segue
  na `anuncio-publicar`. Carregar rascunho, fotos aprovadas, peso/medidas (Tiny → sistema → 40×30×15) e `base()` são cópias da
  `anuncio-publicar` v17 — mudou lá, conferir aqui.
- **Criar:** fotos por `POST /product/202309/images/upload` (multipart, campo `data` + `use_case MAIN_IMAGE`; a assinatura não leva o
  corpo) → `POST /product/202309/products` (título ≤ 255, descrição em HTML, `skus[{seller_sku = nosso SKU, price BRL, inventory
  [{warehouse_id, quantity}]}]`, `package_weight` kg, `package_dimensions` cm). Categoria, marca, depósito e atributos copiados de um
  produto da MESMA marca que a loja já tem (`tiktok_produtos` → `GET /product/202309/products/{id}`), mais a sugestão
  `POST /product/202309/categories/recommend`; atributos obrigatórios por `/categories/{id}/attributes` (a API escreve `is_requried`),
  certificação exigida por `/rules` vira pendência. Padrão **rascunho** (`save_mode AS_DRAFT`); desmarcado = `LISTING` (o TikTok analisa
  antes de mostrar).
- **Atualizar** (produto do espelho `tiktok_produtos`, só os ATIVOS — produto em rascunho não aparece lá): título/descrição/fotos por
  `POST /product/202309/products/{id}/partial_edit`, preço por `…/prices/update` (sku pelo `seller_sku`); fotos atuais = `main_images[].uri`.
- Registro em `ia_publicacao` (`canal 'tiktok'`, `shop_id` bigint). Escrita uma vez só, sem repetição.
- **Não testado ao vivo** (nem a prévia: exige login). O formato da criação/edição vem da documentação 202309; a 1ª recusa do TikTok
  fica em `ia_publicacao.resposta`. Vínculo com o Tiny do produto criado direto (como na Shopee, §5.11.7) a conferir no 1º envio.
- Para ligar a Bumi depois: autorizar (`tiktok-oauth`), pôr a loja em `LOJA_TT` da função e corrigir as rotinas que usam `ls[0]`
  (`tiktok-promocoes`, `tiktok-sync-pedidos` extratos/devoluções, `tiktok-rastreio` `modulo=pedido`), a linha em `lojas` e a
  `view_canais_sem_integracao` (auditoria de 11/nov).

## 5.11.15 TikTok — afiliados (criadores) pela API: teste de acesso (18/nov/2026, só leitura)

Pergunta do dono: "conseguimos acessar os Melhores Afiliados do TikTok da parte de Pets?". Sonda **`tiktok-afiliados` v1** (função nova, fonte em
`supabase/functions/tiktok-afiliados/`; só leitura; aceita a chave publicável): `criadores` (POST `/affiliate_seller/{ver}/marketplace_creators/search`,
corpo = filtros repassados), `criador&id=` (GET `…/marketplace_creators/{id}`) e `categorias[&q=]` (`/product/202309/categories`).
- **Permissão existe:** `oauth_tokens_tiktok.granted_scopes` da loja ottzpet tem `seller.creator_marketplace.read`, `seller.affiliate_collaboration.read/write`,
  `seller.affiliate_messages.write` e `data.bestselling.public.read`.
- **Versão:** só a **202508** existe para esses dois caminhos (202405/06/09/12, 202501/05 e 202509 = `36009004 Invalid API version`).
- **Busca de criadores: bloqueada por limite.** 4 tentativas em ~4 min (corpo `{}`) = HTTP 429 `36009002 … exceeded a shared app-group rate limit`, enquanto
  as outras chamadas do TikTok seguiam respondendo 200. Não é falta de permissão (a mensagem seria outra), mas nenhum dado veio. A página de limites do TikTok
  diz que a cota é dinâmica e não publica número; o guia de afiliados nem lista essa busca. **Não repetir em laço** — tentar de novo em outro horário, 1 chamada.
- **Detalhe do criador (202508) responde:** com id inventado = `Invalid open_id. Use the open_id returned by the relevant API` → o id é o `open_id` que a busca devolve.
- **Categoria de Pets no TikTok = `602118`** ("Produtos para animais de estimação", raiz; 2.055 categorias no total).
- **Nova tentativa agendada (opção A do dono):** `tiktok-afiliados` **v2** `?modulo=tentar` = UMA chamada da busca (202508, corpo `{}`), resposta gravada em
  `debug_fulfillment` (`modulo 'tiktok-afiliados'`, `etapa 'busca'`; 200 = veio com dados) e aviso no Discord (#atualizações) quando responder — ou, na última
  tentativa (`&ultima=1`), que seguiu bloqueada. Cron **180** `tiktok-afiliados-tentar` `10 10,13,16 19 11 *` (19/nov 07h10, 10h10 e 13h10 BRT) chama
  `tiktok_afiliados_tentar()`, que para quando já houver resposta com dados e se desagenda depois da última. Conferir: `select criado_em, status_http,
  resultado->>'message' from debug_fulfillment where modulo = 'tiktok-afiliados' order by 1 desc`.
- Não descoberto: os filtros do corpo da busca (categoria, GMV, seguidores) — a documentação oficial é JS e a página da referência não foi achada.
- **ABRIU — área de afiliados inteira legível (24/nov/2026, pedido do dono "dê uma olhada se conseguimos acessar").** A tentativa agendada de 19/11 07h10
  devolveu 20 criadores (o bloqueio 429 era passageiro) e em 24/nov todas as leituras responderam. Sonda **`tiktok-afiliados` v3** (deploy 4): módulo
  `ler&alvo=pedidos|abertas|direcionadas|amostras|produtos` (ou `&caminho=/affiliate_seller/<ver>/…/search`), sempre POST …/search. **Versão certa de cada
  uma** (as outras dão "Invalid API version"): criadores e detalhe **202508** · pedidos de afiliado **202410** (`orders/search`: criador, vídeo/live,
  comissão %, comissão estimada/paga, SKU nosso, colaboração) · colaborações abertas **202412** (`open_collaborations/search`: produto, comissão vigente,
  criadores com conteúdo / na vitrine) · direcionadas **202508** (corpo exige `{"collaboration_status":"ONGOING"}`; 0 hoje) · pedidos de amostra **202508**
  (`sample_applications/search`: criador com seguidores, GMV em BRL e % de entrega de conteúdo, produto, situação) · produtos elegíveis **202405**
  (`open_collaborations/products/search` — vem com produtos de teste de outras lojas, pouco útil). Busca de criadores sem filtro já traz criadores de Pets
  (categoria 602118 primeiro; `gmv` em **USD**, faixa em R$; `next_page_token`); detalhe = comissão média, GMV por vídeo/live, GPM, unidades vendidas,
  idade/gênero/UF dos seguidores, marcas com que colaborou. **Achados:** 96 pedidos de amostra no histórico, de 76 criadores — **42 venceram sem resposta**
  (`OVERDUE_CANCELLED`), 32 concluídos, 3 recusados, 0 aguardando na hora (59 dos 96 são dos kits de 2 e 3 Esmectita com Carvão, comissão 15%); entre quem
  pediu: amarimello_ (GMV R$ 309 mil), grazieosgatos (R$ 174 mil, é quem mais vende para nós), irmaozinhosmiau, nashopcreator, patriciacaaroline. 50 pedidos de
  afiliado mais recentes (02/09–24/11): R$ 2.163 de venda, R$ 265 de comissão; grazieosgatos 19, amigofalante 7. Colaborações abertas: comissão de 8% a 15%
  (maioria 8,5% e 10%). `approve_expiration_time` de amostra já encerrada vem com a hora da consulta (não é prazo). **Nada é gravado no banco ainda** e
  nenhuma escrita foi testada (aprovar amostra `sample_applications/{id}/review`, criar colaboração direcionada, mensagem ao criador — o token tem os
  escopos `affiliate_collaboration.write` e `affiliate_messages.write`). Filtros do corpo da busca de criadores seguem sem levantamento.
- **Ranking de afiliados de Pets (24/nov/2026, opção B do dono).** Página: https://claude.ai/artifact/LB2yCDomLeVztnwbPEiVFy (privada do dono; fonte, dados e
  scripts só neste PC, FORA do repositório, em `C:/dev/tiktok-afiliados-ranking/` — a lista tem nome e público de terceiros: `coletor.mjs` páginas da busca, `nossos.mjs` quem vendeu/pediu amostra, `detalhes2.mjs` detalhe por criador,
  `juntar.mjs` → `ranking.json`, `pagina.html`). 303 criadores = 229 da busca (13 páginas) + os 76 que já pediram amostra; todos com detalhe. Ordem =
  **vendas em Pets** = vendas totais × parte da categoria 602118 (`category_gmv_distribution` do detalhe). 47 vendem ≥ R$ 50 mil em Pets e 19 ≥ R$ 100 mil;
  227 são contatos novos; 34 pediram amostra nossa e venceu sem resposta (maior: lo.basquii, 734 mil seguidores, R$ 74 mil em Pets); dos 21 que já vendem
  para nós só 5 estão na lista (grazieosgatos é a 5ª do ranking, R$ 162 mil em Pets, e nos vendeu R$ 549). Nos 50 primeiros: comissão média mediana 7,7%
  (1% a 10%; as nossas abertas pagam 8% a 15%), mediana de 6,9 mil seguidores, 29 vendem só por vídeo e 13 principalmente por live. **O que se aprendeu da
  API:** corpo da busca aceita `gmv_ranges` (`GMV_RANGE_0_100`, `_100_1000`, `_1000_10000`, `_10000_AND_ABOVE`; faixas em R$) e ignora campo desconhecido;
  sem filtro já devolve só criadores com Pets como 1ª categoria, mais ou menos do maior para o menor; `page_token` é só `offset=N` em base64 (páginas de 20,
  com alguma repetição); **limite: 3 chamadas seguidas e depois ~5 min de 429 — sustentado, 1 chamada a cada ~2 min**; o detalhe do criador e as outras
  leituras não têm esse aperto (303 detalhes a 3 s, sem recusa). `gmv` da busca/detalhe vem em **dólar**: × 5,5 = o valor em reais que o pedido de amostra
  mostra para o mesmo criador (medido 5,50 e 5,52); período não informado. `post_rate` do detalhe = `fulfillment_percentage` da amostra (% das amostras que
  viraram conteúdo; 9345 = 93,45%); `avg_commission_rate` 800 = 8%. O id do criador no pedido de amostra serve no detalhe; o pedido de afiliado só traz o
  `creator_username`. Nada disso é gravado no banco nem tem tela no app; convite/mensagem pela API não foram testados.
- **Tela `/afiliados-tiktok` — mensagem e convite pelo app (25/nov/2026, pedido do dono).** Menu Mídia & Canais › "Afiliados TikTok" (módulo ads).
  Abas **Criadores** (lê `tiktok_afiliados_criadores`: os 303 do ranking, filtros contatos novos / amostra sem resposta / já trabalham conosco, busca,
  marcar vários → "Convidar com comissão", botão "Mensagem") e **Conversas** (ao vivo, 20 por página, "só as que esperam resposta da loja"). Edge fn
  **`tiktok-afiliados` v5** (deploy 8, fonte no repositório): `conversas`, `mensagem`, `convite` — sem `confirmar` = prévia; com `confirmar: true`
  exige sessão de usuário com o módulo ads (sem login = 401, conferido), manda UMA vez e grava em `debug_fulfillment` (`modulo tiktok-afiliados-envio`).
  **Caminhos e campos (descobertos ao vivo com o módulo `validar`, que troca todo id por "0" — nada foi criado):** abrir conversa POST
  `/affiliate_seller/202508/conversations` {`creator_open_id`, `only_need_conversation_id`: true}; mensagem POST `/202412/conversations/{id}/messages`
  {`msg_type`: "TEXT", `content`: "{\"content\":\"texto\"}"}; convite POST `/202508/target_collaborations` {`name`, `message`, `end_time` (s),
  `products`[{`id`, `target_commission_rate` 1500 = 15%}], `creator_user_open_ids`[], `seller_contact_info`{`email`}, `free_sample_rule`{`has_free_sample`,
  `is_sample_approval_exempt`}}; leitura GET `/202412/conversations` (só ids) e GET `/202412/conversation/{id}/messages` (**singular**). A API **não diz
  quem é o criador da conversa**: a função deduz pelo cartão de amostra (`apply_id` → pedido de amostra) e por **`tiktok_afiliados_conversas`** (gravada
  quando o app abre a conversa); na tela, a loja = o remetente que aparece em 3+ conversas (`8181265391310944583`). **O TikTok devolve o texto das
  mensagens do criador, mas o da loja vem vazio.** Aviso `im_threshold_seller_five_before_respond` = a loja manda no máximo 5 mensagens antes de o
  criador responder. Em 25/nov havia criadores sem resposta da loja desde maio (ex.: lordflokos, hey_ariel__ com 12 mensagens). Texto padrão da mensagem
  apresenta a Ottz e a Bumi Pet Care e as comissões especiais de lançamento (editável). Carga do retrato: `?modulo=carregar-criadores&chave=` (vence
  26/nov 03:00 UTC). **Nenhum envio real feito ainda** — o 1º uso do dono pela tela é o teste. Não conferida com login.
- **Reforma da tela (02/dez/2026, opção B do dono; desenho em claude.ai/artifact/Dor9uA2cvW1GQyHGbynpR1).** Espelho no banco (migração `tiktok_afiliados_reforma`, SQL + rollback em `docs/tiktok-afiliados-reforma.sql`): `tiktok_afiliados_comissoes` (colaborações abertas: produto, comissão aberta, situação), `_amostras` (pedidos de amostra: criador, produto, status, `order_id` "0" = esperando a loja, `expira_em` = prazo para responder), `_pedidos` (vendas de afiliado por pedido × SKU, comissão estimada/paga), `_convites` (colaborações direcionadas), `_envios` (o que o app mandou: mensagem/convite/amostra COM o texto, porque o TikTok não devolve o texto da loja) e `_status` (marcação "aprovado" do criador, o X da tela; o app escreve, módulo ads). Cron **210** `tiktok-afiliados-sync` (`11,41`, Bearer publicável) → `tiktok-afiliados?modulo=sync` (~10 s: 163 comissões, 96 amostras, 60 vendas na 1ª rodada). `view_tiktok_afiliados_criadores` = ranking + quem pediu amostra, com `situacao` (vendendo > amostra para aprovar > amostra a caminho > convidado > mensagem > amostra entregue/sem resposta/cancelada > novo). `view_tiktok_afiliados_produtos` = comissão aberta + **margem SEM a comissão de afiliado**: a taxa efetiva do TikTok (`view_tiktok_taxas`) já tinha ~5,4 pp de comissões de afiliado (vendas de afiliado ≈ 37% da venda do TikTok em 120 dias); sem tirar, a conta do convite contaria a comissão duas vezes. `tiktok_afiliados_painel()` = números do topo. **`tiktok-afiliados` v6** (publicada por commit fixo): `sync`, `amostra` (POST `/affiliate_seller/**202507**/sample_applications/{id}/review` {review_result APPROVE|REJECT, reject_reason NOT_MATCH|OFFLINE|OUT_OF_STOCK|OTHER}; a 202508 não existe para esse caminho), mensagem e convite gravam em `_envios`, convite com "{nome}" = um convite por criador (até 25). Busca de convites direcionados exige `page_size` ≥ 20 (com 5 ou 10 = "invalid params"). Tela (`src/components/afiliados/*`): números, "Pede ação", abas Criadores (X de aprovado, seleção de vários com "marcar todos do filtro", filtros, perfil ao lado) · Conversas (caixa com fio, respostas prontas, contador das 5 mensagens, aprovar amostra pela conversa) · Convites e amostras (aprovar/recusar com prazo, convites, histórico) · Resultados (vendas por criador). Convite em 3 passos **só com os produtos Bumi com comissão aberta e no ar** (decisão do dono): sobra por venda e comissão máx. na variação mais apertada; recusa enviar com prejuízo sem "sei que dá prejuízo". Histórico das amostras: 42 venceram sem resposta, 2 canceladas porque a loja não enviou. **Nenhum envio real (mensagem, convite ou amostra) feito ainda; não conferida com login.**

## 5.12 Histórico de faturamento pelo Tiny — só totais (29/out/2026)

Pedido do dono: povoar os meses antigos com as vendas do Tiny, sem pedido a pedido; mostrar no Dashboard
(decisão: bloco próprio, não mistura com margem/DRE; cancelados à parte). SQL + rollback em
`docs/tiny-vendas-historico.sql`.
- **O que o Tiny devolve:** conta **SVL** só a partir de **29/10/2024** (limite do plano — janela de 2 anos que
  ANDA um dia por dia; "fora do período permitido pelo plano"); conta **Ottz** começa entre nov/2024 (0 pedidos) e
  fev/2025. Mês inteiro numa chamada dá "Sua consulta levou muito tempo" — a busca é dia a dia. A listagem
  `GET /pedidos?dataInicial=D&dataFinal=D&limit=100` já traz `valor`, `situacao` (2 = cancelada), `ecommerce.nome` e
  `dataCriacao`. O nome do canal na listagem é mais grosso que o `marca_canal` do espelho (ML Ottz e ML Fulfillment
  saem os dois "Mercado Livre (Ottz Pet)"; Shein sai sem canal; Olist sai "Temu").
- **Conferido:** 20/02/2026 da conta Ottz = espelho `pedidos_tiny` ao centavo (373 pedidos, R$ 15.930,35) —
  `pedidos_tiny` é SÓ a conta Ottz.
- **ARMADILHA — cópia fiscal:** desde jun/2026 a conta SVL do Tiny recebe uma cópia SEM canal dos pedidos da Bumi que
  já estão na conta Ottz (20/out: 160 de 166 casam por cliente + valor). A view tira `conta='svl' and canal=''`.
  Antes disso a SVL tinha as lojas dela com canal (`Sevilla Store` = Shopee, `ML_JUSSARA…` = ML, `Amazon [SVLL Store]`).
- **Banco:** `tiny_vendas_dia` (PK conta+dia+canal+situação: pedidos, valor, sem_valor) e `tiny_vendas_dia_estado`
  (conta+dia: total_api, lidos, concluido_em, fora_do_plano, erro, tentativas); só leitura para `authenticated`.
  `view_vendas_tiny_mensal` (security_invoker): mês × empresa × marketplace × canal, pedidos/valor sem cancelados +
  `pedidos_cancelados`/`valor_cancelado`. Empresa = SVL se conta svl ou canal com bumi/sevilla/svl.
- **Edge fn `tiny-vendas-historico` v1** (deploy 2): `status`, `rodar[&conta][&de&ate]`. Dias nunca lidos do mais antigo
  para o mais novo, depois relê os últimos 15 dias se a leitura tem > 20 h. Dia só grava com todas as páginas lidas
  (apaga e reinsere o dia). Crons **170** `tiny-vendas-historico-svl` (minutos ímpares, menos :15/:45, o dia todo) e
  **171** `tiny-vendas-historico-ottz` (só 01–09 UTC = 22h–06h BRT, para não disputar o limite do Tiny com a separação).
  ~10 dias da SVL por rodada; a Ottz (3–5 páginas/dia) leva ~2 noites. Depois disso os crons só releem os 15 dias.
- **Tela:** bloco recolhível "Histórico de faturamento (Tiny)" no fim do Dashboard (`src/components/dashboard/
  HistoricoTiny.tsx`): Ambas/ACZ/SVL, barras por mês, tabela com pedidos, faturamento, vs mês anterior, vs ano anterior,
  por marketplace e cancelado à parte; mês com dia ainda não lido aparece "incompleto" (sem comparação).
  É o VALOR DO PEDIDO no Tiny (com frete, sem taxas/custo) — não bate com o "Desempenho do período" (integrado).
- **Começa em JUL/2025 (dono, 29/out, com o DRE fiscal do Tiny de 2025):** o relatório de NF da ACZ dá jan–jun/2025
  ≈ R$ 52–81 mil/mês (perto da conta SVL) e salta para R$ 266,6 mil em julho; a conta Ottz já tinha ~R$ 250 mil/mês de
  pedidos em fev/2025, que não viravam nota por este Tiny. Conferido julho/2025 da Ottz: 7.623 pedidos não cancelados,
  R$ 287,4 mil × relatório 7.078 notas, R$ 266,6 mil (−7%: pedido ≠ nota, data do pedido ≠ data da emissão). A tela
  filtra `mes >= 2025-07-01`; os dias da Ottz de out/2024 a jun/2025 ficaram `fora_do_plano` no estado (a leitura
  noturna não os pede). A SVL antes de julho continua no banco, só não aparece. Relatório (receita bruta por NF, 2025):
  jul 266.631,87 · ago 302.301,60 · set 335.381,64 · out 420.020,68 · nov 474.804,89 · dez 541.764,41.

- **Histórico mais antigo (23–24/nov/2026, pedido do dono, opção A):** o Tiny voltou a devolver datas que em 29/out recusava. `tiny-vendas-historico` **v2** (deploy 4): início por conta — **SVL 2022-06-01** (1º pedido 26/06/2022) e **Ottz 2025-01-01** (0 em 2024 e antes: a conta não existe neste Tiny); marcas `fora_do_plano` apagadas; carga completa (Ottz 692 dias, SVL 1.637). **Antes de 2025 a Ottz vem direto da Shopee:** edge fn **`shopee-vendas-historico`** v2 (deploy 3; `rodar`, `status`, `sonda`; só leitura) → `shopee_vendas_dia` (`valor` = total_amount, `valor_itens` = produtos) + `shopee_vendas_dia_estado`; a API da Shopee devolve pedidos antigos (loja Ottz desde 2021) por `get_order_list` (janela de 15 dias) + `get_order_detail`. Conferido em 12–31/01/2025: pedidos e cancelados **idênticos** ao Tiny todo dia; `valor_itens` 0,1–1,5% acima; `total_amount` 7–15% acima (frete) → a view usa `valor_itens`. A loja SVL/Bumi não entra (já está no Tiny da SVL: 25/11/2024 = 99 × 99). Carga única pelo cron `shopee-vendas-historico` (`2-28/2,32-58/2`) → `shopee_vendas_hist_tick()`, que se desagenda ao terminar 2020-01-01..2025-01-31. `view_vendas_tiny_mensal` junta Tiny + Shopee Ottz (< 2025); `view_vendas_hist_estado` = andamento. **Mercado Livre: a API só devolve 12 meses** (`/orders/search` e `/archived` = 0 antes) — a Ottz antes de 2025 fica sem ML. Tela: mostra desde o 1º mês, com os selos "pedidos, sem nota ¹" (Ottz jan–jun/2025) e "Ottz só Shopee ²" (antes de 2025). SQL em `docs/tiny-vendas-historico.sql`. Não conferida com login.

## 5.13 Fechamento contábil da ACZ — espelho fiscal das NF-e (18/nov/2026)

Pedido do dono: rotina mensal para a contabilidade (Super Goiás), só a ACZ (CNPJ 37393638000140, Lucro Real desde 01/08/2026). Pasta **`fechamento/`** (README = checklist e regras fixas; `config/classificacao_entradas.json`; `scripts/`; `saidas/` fora do git). Scripts em **Node** (a máquina não tem Python).
- **Espelho fiscal (opção A do dono):** edge fn **`fiscal-nfe`** v1 (fonte no repositório; leitor de XML comum em `_shared/nfe.ts`, o mesmo do `fechamento/scripts/parse_nfe.mjs` — deploy leva os DOIS arquivos) lê o Tiny (conta ottz) e grava **`fiscal_nfe`** (1 linha por nota: totais do ICMSTot, emitente, UF, `cancelada` pelo EVENTO 110111) + **`fiscal_nfe_item`** (NCM, CFOP, CST e valores por item) + **`fiscal_nfe_dia`** (dias já listados). XML original gzip no bucket privado **`fiscal-xml`** (`nfe/AAAA-MM/<chave>.xml.gz`, `-canc` para o evento). SQL + rollback em `docs/fiscal-nfe.sql`. Cron **179** `fiscal-nfe-noite` (`4,14,24,34,44,54 1-8 * * *` desde 10/dez/2026 — era a cada minuto e ocupava quase todo o limite do Tiny à noite; com o histórico completo, a cada 10 min ≈ 1.400 notas/noite cobre as ~490/dia): relê os 3 últimos dias, as canceladas de 60 dias (1×/dia), lista dias antigos (do mais novo ao mais antigo, piso 2024-11-19) e baixa 30 XMLs por rodada; para quando o Tiny avisa que restam ≤ 15 chamadas no minuto (limite 60/min dividido com a separação).
- **API do Tiny:** `GET /notas/{id}/xml` → `{xmlNfe, xmlCancelamento}` (serve para nota de fornecedor também); a lista não traz impostos. Tipo E: ~7,5 mil "notas" por mês são frete SEM chave de acesso — só entra o que tem chave de 44 dígitos. CPF de consumidor não é guardado (`dest_doc` só CNPJ).
- **Os quatro números** (conferidos ao centavo com jul e ago/2026 pelos ZIPs): Faturamento Bruto = soma do vNF das saídas da ACZ autorizadas (cStat 100/150) sem canceladas; Devoluções = notas de entrada emitidas pela ACZ com finalidade 4; Compras = soma do vNF das NF-e de terceiros (em ago o confirmado excluiu a NF 16381 da Santa Lucia, R$ 57.000 — motivo a confirmar). Out/2026 pelo ZIP: bruto 369.542,94 · canceladas 219 / 7.953,39 · Jussara (46176256000155) 17 / 690,43 · compras 216.209,44.
- **Pendente:** entidade hexadecimal no nome do produto (`&#xC2;`) não é convertida pelo leitor; módulo de exportação (dados do mês + ZIP dos XMLs) e os scripts do Excel fiscal, despesas, estimativa de impostos e checagens; CT-e pela API não testado.

## 5.14 Relatórios diários gerados pelo banco + agente coordenador (23/nov/2026)

Decisão do dono: agente **coordenador** (opção B) que cruza os relatórios dos outros, entrega uma lista única de decisões e, depois do "aprovo", vira tarefa
com responsável e prazo. Antes disso, os relatórios precisam sair todo dia: financeiro e compras estavam parados desde 13/11 e ADS desde 27/10, porque só
gravavam quando alguém rodava a skill no Claude (só o `pesquisa_ml` tem tarefa agendada neste PC; o `rh` é semanal).
- **Feito — o banco gera sozinho** (migração `relatorios_automaticos`, SQL + rollback em `docs/relatorios-automaticos.sql`): **`relatorio_auto_gerar(agente)`**
  grava em `relatorios_agentes` com os números das funções de sempre e a frase de destaque montada por regra fixa (sem IA): financeiro =
  `financeiro_relatorio_diario() - 'fluxo_30d'`; compras = **`compras_relatorio_diario()`** (o formato que o cartão do app lê — `resumo`, `por_fornecedor`,
  `atencao`, `excesso_sem_giro`; a skill antiga gravava `relatorio_compras_json()`, que o cartão não entende, então os cartões de compras de 20/out a 13/nov
  saíam vazios); ads = `ads_relatorio_diario()`. O automático leva `resumo.origem = 'automatico'`; relatório escrito pela IA no mesmo dia substitui o
  automático, e o automático nunca passa por cima de um escrito pela IA. Crons **182** `relatorio-auto-ads` `50 10`, **183** `-compras` `55 10`, **184**
  `-financeiro` `20 11`, **185** `relatorio-auto-vigiar` `40 11` (UTC; tenta de novo o que faltou e avisa no Discord, canal erros, se não saiu). ~2–4 s cada.
- **Agente COORDENADOR — NO AR (23/nov/2026, opção B do dono).** SQL + rollback em `docs/coordenador.sql` e `docs/coordenador-estrategias.sql` (migrações
  `coordenador_decisoes`, `coordenador_estrategias_a/_b`). **`coordenador_gerar()`** (cron `coordenador-gerar` `45 11 * * *` = 08h45 BRT, depois de todos os
  relatórios) lê os relatórios do DIA em `relatorios_agentes` e tira o que pede decisão num formato único (`coordenador_candidatas(dia)`): financeiro (contas
  atrasadas, vencem hoje, caixa projetado negativo em até 7 dias pela `dashboard_posicao_empresa()`, e as `resumo.conciliacao.decisoes`), compras (rupturas e
  urgentes com venda ≥ 1/dia; R$ em jogo = venda/dia × preço médio × 7), ADS (`metas.itens` com tom ruim e perda ≥ R$ 30; sugestões pausar/reduzir/lance),
  pesquisa (2) e tendências (6) pelas `resumo.decisoes`. **Cruza:** ADS × estoque (`coord_cobertura_min(sku)` = menor cobertura entre o SKU, os componentes do
  kit e as variações, pelo `ads_cobertura_sku`; < 7 dias ou ruptura = nota "segurar o ADS até repor") e compra × caixa (caixa negativo = "negociar prazo ou
  comprar o mínimo"). Guarda tudo em **`agente_decisoes`** (chave estável por assunto, ex. `compras:ruptura:15983`, `ads:meta:ml:<campanha>`; status aberta ·
  aprovada · recusada · feita · sumiu · estrategia; `dias_vista`, `opcoes` jsonb = caminhos A/B/C, `ref` jsonb = para onde a tela abre) e escolhe o topo: até 7,
  no máximo 3 por agente, por tom (red > amber > gray) e R$ em jogo. Grava o relatório `coordenador` (categoria "Coordenação", fora da faixa Hoje).
  **Regras de estado:** recusada some por 14 dias (`silenciar_ate`); feita volta se os relatórios seguirem apontando depois de 2 dias; o que deixa de aparecer
  vira `sumiu`. **RPCs** (security definer, só `tem_modulo('todos')`): `coordenador_painel()`, `decisao_aprovar(id, responsavel, prazo, obs, opcao)` (responsável
  ≠ renan = cria `fulfillment_tarefas` tipo outro com o caminho escolhido + Discord canal `fulfilment` marcando a pessoa; renan = fica só no painel),
  `decisao_recusar`, `decisao_concluir`, `decisao_reabrir`; gatilho `trg_coord_tarefa_concluida` (tarefa `feito` no quadro fecha a decisão); cobrança diária no
  Discord das aprovadas atrasadas da equipe. Dono sugerido por agente em `agente_dono_padrao` (compras = vini; resto = renan). **Compras enxerga o rascunho:**
  produto com orçamento/rascunho aberto (`compras_ordens.kanban_status = 'orcamento'`) vira "Fechar o pedido de X (rascunho SUG-n de dd/mm, N unidades)" — o
  relatório de compras só conta `oc_aguardando`, e o SUG-2 do Mya Cat 15983 fazia a decisão dizer "sem ordem de compra". **Caminhos:** ADS = subir o objetivo
  de ROAS para a meta mínima · subir o preço ~X% (quanto o preço teria de subir para empatar no ROAS de hoje: margem(P) = (1 − taxas) − custo/P, custo/P =
  CMV ÷ receita de 30 dias da `ads_margem_anuncio`; estimativa, só entre 1% e 40%) · pausar · manter de propósito. **ESTRATÉGIAS** (`agente_estrategias`: mkt,
  campanha, sku, objetivo, `roas_piso`, `meta_posicao`, `revisar_em`): "é de propósito" numa decisão de ADS (`decisao_estrategia`) faz o coordenador PARAR de
  cobrar aquela campanha (e as sugestões do SKU no canal) e passar a acompanhar (`coord_estrategias(dia)`: ROAS/gasto/perda da semana + posição no top 20 da
  categoria do ML por `coord_posicao_ml(sku)`); só volta a avisar se o ROAS cair do piso (`ads:piso:…`), se a posição buscada for atingida
  (`estrategia:meta:<id>`) ou no dia de revisar (`estrategia:revisar:<id>`); `estrategia_atualizar` / `estrategia_encerrar`. 1ª estratégia (dono, 23/nov):
  campanha ML 357393245 "BUMI MANDIOCA 4kg" (15984) = buscar o top 10 de Areias Higiênicas, ROAS baixo de propósito, sem piso, revisar 23/12 (data posta pelo
  Claude); no dia: fora do top 20, custo R$ 348/semana. ⚠ o cartão do agente de ADS ainda mostra a campanha como ruim (só o coordenador conhece a estratégia).
  **Tela:** painel "Decisões do dia" no topo de `/relatorios` (`src/components/relatorios/DecisoesCoordenador.tsx`, só administrador): caminhos, botões
  "Abrir o ADS" (`AnaliseAnuncioAds` da campanha) e "Preço e promoção" (`EditorPrecoPromo` pelo SKU) na própria decisão, links para Compras / Contas a pagar /
  Fluxo de caixa, Aprovar (caminho + responsável + prazo) · É de propósito · Agora não, estratégias em acompanhamento (Ajustar / encerrar), aprovadas em
  andamento e decididas nos últimos 10 dias. Nada é executado sozinho. Não conferido com login.
- **Agente de TENDÊNCIAS E MUDANÇAS — NO AR (23/nov/2026, pedido do dono).** `docs/tendencias-relatorio.sql`: **`tendencias_relatorio(p_ref)`** (~1–5 s, ~105 kB)
  → por loja (Shopee Ottz/Bumi, ML Ottz/SVL, Amazon ACZ/SVL, TikTok ACZ e Total) curto/médio/longo = 7/30/90 dias contra a janela anterior (receita,
  pedidos, ticket, margem, ADS, ROAS), série semanal (26), `tendencia` (inclinação de 13 semanas, % contra o pico de 4 semanas), `leitura`
  (queda_persistente, queda_recente, perdendo_folego, recuperando, alta_…, estavel…), `causas[]` candidatas com impacto em R$ (produtos que pararam de vender,
  preço, sem estoque no anúncio, ADS, meta de ROAS, ticket, mix), `skus_queda/alta` com `o_que_mudou`; **`mudancas`** = o que NÓS mudamos em 30 dias (meta de
  ROAS, preço ≥ 3%, promoção, orçamento, envios do sistema, situação — da `anuncio_mudancas_lista`) e como os anúncios ficaram 7 dias depois, **descontado o
  movimento da loja** (`efeito`; o bruto vem em `efeito_bruto`), com resumo por grupo e destaques; `decisoes[]` com chave estável (`tend:<loja>:queda:medio`,
  `:parou:medio`, `:preco:<sku>`, `:estoque:<sku>`, `:roas:<item>`) e `qualidade.avisos`. Conferido com `view_kpi_pedidos_dia` (0,00 nas 7 lojas). Gravado todo
  dia por `relatorio_auto_gerar('tendencias')` (cron `relatorio-auto-tendencias` `5 11 * * *`; a vigia guarda só 45 dias — ~170 kB por dia com o HTML).
  Categoria nova "Tendências e mudanças" (gatilho, `view_relatorios_categorias`, `CATEGORIAS`); cartão `RelatorioTendencias.tsx`. 1ª leitura (até 22/11):
  Shopee Bumi −20% em 30 dias (R$ 251 → 202 mil), 46% abaixo do pico de set; motivos candidatos: 22 produtos pararam de vender (R$ 55,9 mil; família Esconde
  Aí/DiliCat/Tofu 27–30 dias sem estoque no anúncio), SKU 16276 com preço de 78,90 → 112,90 (−R$ 17,7 mil), ticket de R$ 70,61 → 60,15. Mudanças de 30 dias:
  preço para CIMA em 59 anúncios = receita semanal de R$ 38 mil → 20 mil (seguindo a loja seria 38,9); preço para BAIXO em 98 = R$ 12 → 24 mil; meta de ROAS
  para cima em 33 = R$ 71,7 → 85 mil com o mesmo ADS. Limites: causa é candidata, não prova; retrato de preço/estoque só desde 05/10 e meta de ROAS desde
  20/10; 90 dias incompleto para lojas novas; 7 dias de Amazon/ML subestimado (pedido pendente).
- **CONCILIAÇÃO no agente financeiro — NO AR (23/nov/2026).** `docs/financeiro-conciliacao.sql`: **`financeiro_conciliacao(p_dias default 7)`** (~0,9 s; dias
  FECHADOS; cada bloco com `exception` próprio) → `mercado_pago` (extrato × carteira por `mp_extrato.source_id = transacoes_carteira.transaction_id` na conta,
  marketplace `'mercadolivre'`; saldo inicial + créditos − débitos = final; pares ok, sem par, valor diferente; saque/reserva/frete avulso = sem par por
  natureza), `shopee` (repasse esperado × recebido por pedido, por loja; sem crédito de 30–60 dias), `fornecedor` (notas de 60 dias × ordem × conta a pagar),
  `devolucoes` (saiu do bolso, produto que não voltou, NF de devolução travada), `fluxo` (previsto × realizado), `contas_pagas`, `resumo` e `decisoes[]`
  (`fin:conc:…`). Entra no relatório financeiro diário como `resumo.conciliacao` + HTML; cartão `ConciliacaoFinanceiro.tsx` dentro do `RelatorioFinanceiro`.
  **Achado (16–22/11): a carteira grava como ENTRADA pagamentos FEITOS pela conta do Mercado Pago** (boletos, PIX enviado): 16 lançamentos, R$ 47,6 mil em 7
  dias → a carteira e o "realizado" do fluxo ficam R$ 95,3 mil acima do extrato (o realizado saiu +93% sobre o previsto). **CORRIGIDO no mesmo dia (OK do dono): `ml-sync-wallet` v5**
  (deploy 27, fonte agora em `supabase/functions/ml-sync-wallet/`). `/v1/payments/search` devolve os pagamentos que a conta RECEBEU (`collector_id` = conta,
  `payer.id` = outro) e os que ela PAGOU (`payer_id` = conta, `collector.id` = outro); até a v4 tudo virava Entrada/`recebimento_pedido`. Agora o pago pela conta
  = tipo **`pagamento_feito`**, direção Saída, classificação `PAYMENT_OUT_MP` / `OP_<TIPO>_OUT_MP`, valor NEGATIVO quando saiu do saldo (`payment_type_id =
  account_money`) e **0** quando foi compra no cartão (`…_CARD_MP`; o valor fica em `valor_bruto`), `pedido_id` nulo (a referência vai para a descrição);
  cancelado = `CANCELLED_OUT_MP`, valor 0. Parâmetros novos `&de=&ate=` (dias de Brasília) e `&conta=`. Histórico relido de 01/03 a 23/11 nas duas contas:
  **593 pagamentos feitos pelas contas, 525 deles somavam R$ 762,4 mil como ENTRADA**; agora 483 são saída do saldo (R$ 743,4 mil) e 110 compras no cartão valem
  0. Conciliação depois: nenhum invertido, sem par 42 → 23 (R$ 96,3 mil → R$ 583), previsto × realizado da semana +93% → +30%. As views da carteira/fluxo
  filtram `direcao = 'Entrada'`/`tipo`, então esses lançamentos saem do "realizado" e do "a receber" sozinhos; margem/DRE/Dashboard não usam a carteira do ML.
  Cópia de antes em `_bkp_carteira_ml_23nov` (sem acesso pelo app; apagar depois de alguns dias). Ao reler abr–mai, 165 lançamentos antigos também foram
  atualizados para a situação atual no MP (o sync diário só relê 60 dias). Outros: 11 notas de fornecedor acima de R$ 500 sem conta a pagar que cite a nota
  (R$ 163 mil; maior JAJU NF 3310, R$ 44,1 mil — pode ser à vista ou boleto em nome do banco), 7 ordens com notas acima do pedido (R$ 34,6 mil; ordem 717
  Santa Lucia +R$ 21,2 mil), Shopee Ottz 159 pedidos com repasse R$ 498 abaixo do esperado. Não há extrato de banco no sistema (conta paga × banco não confere).
- **Extrato do Mercado Pago — histórico de 60 dias gravado (23/nov):** Ottz 24/09–22/11 = 6.232 lançamentos (saldo final R$ 6.029,14) e SVL = 265 (R$ 6.648,29).
- **Extrato para a conciliação bancária — Mercado Pago (testado 23/nov, só leitura, token da Ottz em `oauth_tokens_ml`):** `GET /v1/account/release_report/list`
  e `/v1/account/settlement_report/list` = 200 `[]` (a API abre com o nosso token; nenhum relatório gerado ainda); `GET /v1/account/release_report/config` = 404
  `config_not_found_for_user` (nunca configurado — criar a configuração é escrita na conta, pede o OK do dono); saldo
  (`/users/{id}/mercadopago_account/balance`) = 403. Já temos as movimentações pela `ml-sync-wallet` (`transacoes_carteira`: PAYMENT_MP, OP_MONEY_TRANSFER,
  REFUND_MP, OP_ACCOUNT_FUND…, ~3,1 mil em 30 dias). No sistema não há extrato de banco, `contas_pagar.conta_bancaria` está vazia em todas e 3.017 das 4.087
  contas pagas estão sem `data_pagamento`.

- **Mercado Pago — configuração do extrato CRIADA na conta Ottz (23/nov, OK do dono):** `POST /v1/account/release_report/config` = 201 com `file_name_prefix
  extrato-ottz`, `display_timezone GMT-03`, separador `;`, 21 colunas (DATE, SOURCE_ID, EXTERNAL_REFERENCE, RECORD_TYPE, DESCRIPTION, NET_CREDIT_AMOUNT,
  NET_DEBIT_AMOUNT, GROSS_AMOUNT, SELLER_AMOUNT, MP_FEE_AMOUNT, FINANCING_FEE_AMOUNT, SHIPPING_FEE_AMOUNT, TAXES_AMOUNT, COUPON_AMOUNT, PAYMENT_METHOD, ORDER_ID,
  PACK_ID, SHIPPING_ID, BALANCE_AMOUNT, PAYOUT_BANK_ACCOUNT_NUMBER, TRANSACTION_APPROVAL_DATE). **`frequency` com `type daily` e `value` 0 ou 1 = 400 "Invalid
  frequency"** (a doc não define o diário); com o exemplo oficial (`monthly`, `value 1`) entrou — e a resposta devolveu `daily` com `value ""`. `scheduled`
  ficou false (geração automática do MP desligada): o caminho é o NOSSO sistema pedir o dia (`POST /v1/account/release_report` com begin/end em UTC → 202 +
  `id`; acompanhar em `GET …/task/{id}`; baixar `GET …/{file_name}`). O `end_date` é arredondado para o fim do dia, e período que inclui HOJE não fecha.
  Os dois pedidos de teste (tarefas 893150591 e 893150765) ficaram em `data-ready` sem `file_name` por mais de 10 min — o prazo real do arquivo ainda não
  foi medido. Conta SVL não configurada.
- **Rotina diária do extrato do Mercado Pago — NO AR (23/nov, pedido do dono: a conciliação é feita no NOSSO sistema, não pelo Tiny).** Edge fn **`mp-extrato`**
  v1 (fonte em `supabase/functions/mp-extrato/`; aceita a chave pública do cron e só devolve contagens): `pedir[&dia= | &de=&ate=][&conta=][&forcar=1]` (padrão
  ontem; período tem de estar FECHADO; até 60 dias por pedido), `coletar` (confere `GET …/task/{id}`; com `file_name`, baixa o CSV e grava) e `status`. Tabelas
  (`docs/mp-extrato.sql`, migrações `mp_extrato` e `mp_extrato_view_dia_saldo_inicial`; RLS `tem_modulo('financeiro')`, sem anon): **`mp_extrato_conta`** (contas com
  a configuração criada; hoje só a Ottz), **`mp_extrato_pedido`** (pedido → gravado | erro; `task_id`, `arquivo`, `linhas`, `saldo_final`, `resumo` = linha `total`
  do arquivo) e **`mp_extrato`** (um lançamento por linha: data, `descricao` = payment/shipping/refund/mediation/reserve_for_*, `source_id`, `order_id`, crédito,
  débito, bruto, tarifa, frete e **`saldo`** depois do lançamento). `mp_extrato_gravar` apaga o período antes de gravar (reprocessar não duplica).
  **`view_mp_extrato_dia`** = por dia: saldo inicial, créditos, débitos, tarifas, frete, saldo final (só `record_type = 'release'`; a 1ª linha do arquivo,
  `initial_available_balance`, é o saldo de abertura). Crons **`mp-extrato-pedir`** `20 3 * * *` (00h20 BRT) e **`mp-extrato-coletar`** `24,54 * * * *`
  (`mp_extrato_tick`: só chama a função se há pedido aberto); 36 h sem arquivo = erro + Discord (canal erros). **Medido:** o arquivo sai ~30 min depois do
  pedido (a tarefa fica em `data-ready` nesse meio-tempo e só então ganha `file_name`; a lista `…/list` seguiu vazia). 1º dia gravado, 22/11: 71 linhas, saldo
  R$ 4.732,37 → R$ 6.029,14; os 58 `order_id` casam com `pedidos` e 68 de 70 `source_id` com `transacoes_carteira.transaction_id`. É a 1ª fonte de SALDO do
  Mercado Pago no sistema (a API de saldo dá 403). **Mesmo dia, OK do dono:** configuração criada também na conta **SVL** (1299638625, prefixo `extrato-svl`, 201; linha em `mp_extrato_conta`) e histórico de 60 dias pedido para as duas contas (`pedir&de=2026-09-24&ate=2026-11-22` → pedidos 2 e 3, coletados pelo cron quando o arquivo sair). Falta: a conciliação em si (extrato × carteira ×
  contas pagas) no agente financeiro.
- **Olist Conta Digital pelo Tiny (testado 23/nov, token `conta='ottz'`):** `GET /contas-financeiras` = 200 (a conta é a `811554060` "Olist Conta Digital";
  há também Nubank, Banco Inter, Itaú - Ottz Pet R, Mercado Pago) e `GET /contas-bancarias` = 200 (banco **509**). **`GET /extratos-bancarios` e `GET /caixa` =
  403**: o aplicativo do Tiny não tem esses escopos (liberar revoga o token ativo — fazer fora do horário e rodar `tiny-refresh-token`). Não se sabe se os
  lançamentos da conta digital entram sozinhos no extrato do Tiny ou só com importação de OFX. Não há API pública da conta nem envio agendado do extrato
  (o internet banking exporta OFX/CSV/PDF e manda por e-mail, com clique). Open Finance: Mercado Pago PJ é coberto por agregadores; a conta Olist (Celcoin) é incerta.

## 5.15 ADS da Amazon pela Amazon Ads API — conectado e no DRE/Dashboard (24/nov/2026)

- **Conexão (pedido do dono):** o acesso à Amazon Ads API foi aprovado em 19/11 (e-mail ao contato@ottzpet.com.br), mas o "link de integração" do e-mail
  (`advertising-api.amazon.com/apim/logIn?state=AKDVB4QOPSP1V`) nunca tinha sido aberto — por isso o consentimento dava **"An unknown scope was requested"**.
  Aberto pelo Chrome do dono (logado como contato@ottzpet.com.br) → "Assign scopes" → `advertising::campaign_management` no aplicativo LWA **"Ottz Commerce"**
  (client …ce11f; ligação PERMANENTE, um app só) → consentimento → `amazon-ads-oauth` gravou `oauth_tokens_amazon_ads` (conta ottz). Perfis: **BR
  2246151949369840** e US 1806976116348906, os dois "Easy Pet-Shop Online" (BRL, America/Sao_Paulo). A `amazon-ads-oauth` mostra a página como TEXTO (o
  Supabase não serve HTML das edge functions) — o link de autorização fica dentro do texto. NÃO republicar a `amazon-ads-oauth` pelo MCP (religa verify_jwt e
  quebra o retorno da Amazon). SVL: não conectada.
- **Edge fn `amazon-ads-sync` v1** (deploy 3; fonte em `supabase/functions/amazon-ads-sync/`): `sonda`, `campanhas` (SP v3 `/sp/campaigns/list`, SB v4, SD),
  `pedir[&de&ate][&produtos=]` (relatório v3 `/reporting/reports`, `spCampaigns` DAILY por campanha, GZIP_JSON, ≤ 31 dias por relatório; SP com atribuição
  7 dias = `sales7d`/`purchases7d`), `coletar` (baixa o pronto, apaga e regrava o período). Só LÊ na Amazon. A conta só usa **Produtos Patrocinados** (46
  campanhas, 24 ativas; SB/SD = 0). A Amazon guarda 95 dias: histórico gravado desde 22/08/2026.
- **Tabelas:** `amazon_ads_campanha` (config), `amazon_ads_campanha_diario` (data × campanha: impressões, cliques, gasto, vendas, pedidos, unidades;
  `shop_id` 900001/900002), `amazon_ads_relatorio` (pedidos à Amazon), view `amazon_ads_diario`. RLS leitura `authenticated`, sem anon.
- **Crons (Bearer publicável, por `amazon_ads_tick`):** `amazon-ads-campanhas` `21 8`, `amazon-ads-pedir` `23 8` (últimos 8 dias, SP — a Amazon reatribui
  vendas), `amazon-ads-coletar` `7,17,27,37,47,57` (só chama a função se há relatório pendente; o relatório fica pronto em poucos minutos).
- **Onde entrou (baseline antes/depois, ao centavo):** `view_dre_ads_marketplace` (linha "Amazon (ACZ Pet)"), `view_dre_mensal.ads`, `dashboard_visao_geral.ads`,
  `mv_canais_diario.ads` (cartão Amazon · Ottz; dia com ADS e sem venda fica de fora do cartão, como já era nos outros canais — 1 dia, R$ 9) e
  `view_metas_realizado` (ACOS amazon e todos). Efeito no lucro do DRE: ago −R$ 260, set −1.570, out −3.197 (4,0% → 3,5%), nov até 23 −2.408. Shopee/ML
  idênticos. Cópias de antes: `_bkp_dre_mensal_amzads_24nov`, `_bkp_dre_ads_mkt_amzads_24nov`, `_bkp_dash_amzads_24nov`, `_bkp_mv_canais_amzads_24nov`,
  `_bkp_metas_amzads_24nov`. Desfazer = recriar as 5 definições sem o `UNION`/join de `amazon_ads_campanha_diario` (migrações `dre_ads_amazon`,
  `dashboard_ads_amazon`, `canais_diario_ads_amazon`, `metas_realizado_ads_amazon`).
- **ESCRITA FUNCIONA (testado ao vivo 24/nov/2026, pedido do dono "verificar o que dá para alterar e criar"):** diferente do Mercado Ads
  (que nega escrita mesmo com o escopo), a Amazon aceitou tudo — `amazon-ads-sync` **v2** ganhou `estrutura` (só leitura: a conta tem 46
  grupos, 99 anúncios de produto, 306 palavras-chave, 126 alvos, 52 negativas, tudo legível) e a sonda temporária `escrita-sonda` (chave +
  expira 26/nov 03:00 UTC; registro em `debug_fulfillment` modulo `amazon-ads-escrita`): **alterar** = PUT `/sp/campaigns` regravando o
  MESMO orçamento da campanha pausada 121005903550829 → 207 success; **criar** = POST `/sp/campaigns` (pausada, R$ 4/dia) → criou
  100029447663649; **apagar** = POST `/sp/campaigns/delete` → a campanha vira **ARCHIVED** (não some da listagem — exclusão no SP v3 é
  arquivamento; a de teste ficou arquivada, nunca ativa, gasto 0). Orçamento mínimo do marketplace BR: **R$ 1 é recusado**
  (`BUDGET_OUT_OF_MARKET_PLACE_RANGE`); R$ 4 passa (o mínimo exato fica entre 1 e 4 — provável R$ 2). Formato das escritas SP v3:
  POST/PUT `/sp/{campaigns|adGroups|productAds|keywords|targets|negativeKeywords}` com CT `application/vnd.sp<Tipo>.v3+json`, corpo
  `{<plural>: [...]}`, resposta 207 com `success`/`error` por item — dá para criar campanha, grupo, pôr anúncio por SKU/ASIN, palavras com
  lance e match type, alvos, negativas, e alterar estado/orçamento/lance de tudo. SB exige assets de marca; SD disponível. A conta só usa SP.
- **Gestão pela tela (24/nov/2026, noite — "siga com a opção A"):** `amazon-ads-sync` **v3** ganhou o módulo **`gestao`** (POST JSON
  `{modulo:"gestao", acao, ...}`; a chamada do app vai pelo `functions.invoke`, que leva a sessão): `acao "editar"` =
  `mudancas:[{tipo campanha|palavra|alvo, id, campo orcamento|estado|lance, para}]` (um PUT por tipo, resposta 207 item a item, para no
  1º recusado, relê depois e atualiza o espelho `amazon_ads_campanha`); `acao "criar"` = campanha SP completa (`nome`, `segmentacao
  AUTO|MANUAL`, `orcamento`, `lance_padrao`, `skus` = SKU do anúncio na Amazon conferido em `pesquisa_amz_meus_skus`, `palavras`
  [{texto, match EXACT|PHRASE|BROAD, lance}]; nasce **PAUSADA** por padrão; estratégia de lance LEGACY_FOR_SALES "só desce"; sequência
  campanha → grupo → anúncios → palavras, cada etapa UMA vez; falhou no meio = devolve `parou_em` + ids e a tela tem "Continuar de onde
  parou" via `continuar:{campaignId, adGroupId}`). Sem `confirmar` = prévia (só leitura, qualquer sessão); `confirmar: true` exige
  **sessão de usuário com o módulo `ads`** (`tem_modulo`; chave publicável = 401, conferido). Registro em `debug_fulfillment`
  (`modulo amazon-ads-gestao`, com quem fez). Tela `/ads-amazon` (menu Mídia & Canais › ADS › Amazon): "Nova campanha" no quadro de
  campanhas (`src/components/ads/AmazonAdsGestao.tsx`: busca de SKU em `pesquisa_amz_meus_skus`, palavras com match/lance, prévia →
  confirmação) e "Editar orçamento e estado" na linha expandida (prévia hoje → vai ficar). ⚠ campanha PAUSADA sem gasto na janela não
  aparece na lista (o painel só traz campanhas com gasto + ativas sem gasto) — para reativar uma pausada antiga, abrir a janela de 90 dias.
  **Nenhuma escrita real pelo módulo `gestao` ainda** (o 1º uso do dono pela tela é o teste; a permissão em si já foi provada pela sonda).
- **Fora (pendente):** Agente de ADS (`ads_metrica_*`), fluxo de caixa (`view_fluxo_caixa_eventos_live`), conta SVL.
- **Análise e 1ª rodada de mudanças (25/nov/2026, opção C do dono):** 30 dias da ACZ: R$ 25,8 mil de vendas, R$ 4,1 mil de margem antes do ADS e R$ 3,2 mil de ADS (sobrou ~R$ 940, 3,6%). Empate de cada campanha = 1 ÷ margem do produto anunciado (`mv_anuncio_dia_outros`, 30 d). **Pausadas** (abaixo do empate): TOFU AUTOMÁTICA (retorno 2,3, semana 1,5; empate ~9), as 3 de Banho a Seco Bumi 500 ml (1,8–2,3; empate 5,3 — produto de R$ 19,99 não paga clique de R$ 1,50) e Bumi Adestradores (3,1; empate 5,6); as 2 de Esmectita já estavam pausadas desde 16/11 (perderam ~R$ 1.000 em 30 d). **Criadas, ativas** (Bumi Mandioca, produto principal): `SP | Exata | Bumi Mandioca` (#45782029310617, R$ 15/dia, 8 palavras EXACT a R$ 0,75) e `SP | Frase | Bumi Mandioca` (#18907780506241, R$ 10/dia, 7 PHRASE a R$ 0,40–0,55), com 15984_FBA + 16330_FBA; palavras do Brand Analytics (semana 15/11: "areia para gato mandioca" posição 10.167, "areia de mandioca para gato", "areia biodegradável para gato" 1.093, genéricas "areia para gato" 265 com lance baixo). Feito pelo módulo temporário `plano-25nov` (lista fechada no código, chave, expira 27/nov 03:00 UTC; registro em `debug_fulfillment` amazon-ads-gestao, "Renan (aprovado no chat em 25/nov/2026)"). **Achados de estoque:** as 3 campanhas "Areia Biodegradável" anunciam a **Kets Gatíssimo Carvão 15742_FBA** (argila, não biodegradável), retorno 7,9–9,6 com empate 5 — mas o produto está com **0 no CD** (25 a caminho) e −515 no Geral, então subir o orçamento não adianta agora; Bumi Mandioca 4 kg com 20 no CD + 24 a caminho (~2 semanas) e o 8 kg com 0 + 24 a caminho — mandar estoque antes de o ADS novo acelerar a venda. **Termos de busca:** relatório `spSearchTerm` (produto `SP_TERMO` no `pedir`/`coletar`, cron 182→`amazon-ads-pedir` agora `&produtos=SP,SP_TERMO`) grava `amazon_ads_termo_diario` (chave = dia|conta|campanha|grupo|palavra/alvo|termo; regrava o período) + `view_amazon_ads_termos` (soma por termo, ROAS/ACOS recalculados); SQL + rollback em `docs/amazon-ads-termos-busca.sql`. Histórico pedido desde 26/09.

## 5.16 Painel financeiro — `/financeiro` (26/nov/2026, opção A do dono: painel primeiro, balanço depois)

Desenho aprovado em https://claude.ai/artifact/L5QjFtFBfWJDaAmDx7uUQy, com o pedido de ser INTERATIVO (clicar em qualquer indicador abre o detalhe).
- **Banco:** `financeiro_painel()` (jsonb; security definer + `tem_modulo('financeiro')`; SQL + rollback em `docs/financeiro-painel.sql`). Só deriva do que já existe: `view_dre_mensal` (13 meses; **ponto de equilíbrio = total_despesas ÷ MC%**), `dashboard_posicao_empresa()`, `dashboard_estoque_valor()`, `view_fin_contas_pagar`, `view_kpi_pedidos_dia` (30 dias fechados), `compras_nf_entrada` (90 dias, sem `ignorar`) e `view_mp_extrato_dia` (saldo do Mercado Pago). Devolve `meses`, `mes_atual` (receita projetada = receita ÷ dias fechados × dias do mês), `capital` (caixa = carteiras Shopee + Mercado Pago; **sem bancos**), `ciclo` (estoque ÷ CMV/dia + a receber ÷ repasse/dia − fornecedores de mercadoria ÷ compras/dia), `liquidez` (caixa + a receber ÷ o que vence em 30 dias — o total a pagar inclui salários lançados meses à frente, por isso não é o denominador), `pagar` e `decisoes` (regras fixas). 25/nov: lucro 2,3% parcial, equilíbrio R$ 505 mil, giro R$ 72 mil, liquidez 0,72, ciclo 5 dias (33 + 9 − 37).
- **Tela:** `src/routes/financeiro.tsx` + `src/components/financeiro/PainelFinanceiro.tsx` (menu Financeiro › Painel financeiro, módulo `financeiro`). Pede decisão → 6 indicadores → receita × equilíbrio (clique no mês abre a cascata do DRE) → cada R$ 100 vendidos → capital de giro (cada linha abre: caixa por conta, a receber por carteira, estoque com parado e os que mais prendem dinheiro, fornecedores e demais contas agrupados por fornecedor com as parcelas) → ciclo de caixa (com a conta de cada prazo) → mês a mês. Detalhes de contas leem `view_fin_contas_pagar` e o de estoque chama `dashboard_estoque_valor()` só quando abertos. Não conferida com login.
- **Margem, ADS e custo fixo no painel (01/dez/2026, pedido do dono, opção A):** os cartões viraram dois grupos: "Resultado do mês" (receita projetada, margem de contribuição em R$ e %, gasto com ADS em R$ e % da receita, custo fixo sem ADS, lucro, equilíbrio) e "Caixa e capital" (giro, liquidez, ciclo). Valores direto de `financeiro_painel()` (`mc`, `mc_pct`, `ads`, `ads_pct`, `fixo`); o detalhe do ADS lê `view_dre_ads_marketplace` (por loja, mês atual × último fechado) e o do custo fixo as colunas da `view_dre_mensal` que somam `custo_fixo_sem_ads` (+ ADS = `total_despesas`), conferido ao centavo em nov. No mês corrente o custo fixo entra pelo VENCIMENTO (já traz as contas lançadas que vencem até o fim do mês) e o ADS da Shopee/Amazon chega depois das vendas, então o lucro parcial do começo do mês distorce. "Para onde vai cada R$ 100" mostra Prejuízo em vermelho (antes o lucro negativo saía R$ 0,00); a barra mostra só os custos em proporção. Não conferido com login.
- **Custo fixo como PLANILHA (02/dez/2026, pedido do dono):** o detalhe "O que compõe o custo fixo" (`src/components/financeiro/CustoFixoDetalhe.tsx`) é uma grade fornecedor × últimos 6 meses + "Todo mês", por categoria (cabeçalho recolhe), com teclado de planilha (setas, Enter/F2/digitar edita, Tab, Esc, Delete volta ao sistema) e "Nova linha" para gasto sem Tiny. Célula digitada vai para **`dre_custo_fixo_valor`** (PK categoria+grupo+mês, RLS financeiro) e é o que conta: `view_dre_despesas_detalhe` = `view_dre_despesas_detalhe_sistema` (a definição antiga) + linha `ajuste_manual` com a diferença (`view_dre_custo_fixo_ajuste`: digitado − sistema); `view_dre_despesas` soma o mesmo ajuste. Igual ao sistema = apaga a linha. "Todo mês" = regra em `dre_gastos_recorrentes` com **`grupo_ref`**: desde 02/dez (pedido do dono) vale em TODO mês desde o início até o mês atual, NO LUGAR dos lançamentos do grupo (a diferença vira `ajuste_manual`, coluna `da_regra` na `view_dre_custo_fixo_ajuste`; célula digitada vale mais; bônus de produção pago pelo Tiny, descrição com "bônus", não é substituído porque já é abatido à parte; `docs/dre-recorrente-substitui.sql`). Os valores fixos da equipe estão nas regras do banco, não aqui (repositório público); o fluxo de caixa ignora essas regras e os valores digitados. Tabelas vazias = md5 idêntico. SQL + desfazer em `docs/dre-custo-fixo-planilha.sql` e `docs/dre-recorrente-por-fornecedor.sql`. Não conferido com login.
- **Balanço patrimonial gerencial — NO AR (26/nov/2026, ACZ + SVL juntas; desenho aprovado em https://claude.ai/artifact/PsPAwcFRK75UEsM1CZ1Erb):** aba `/financeiro?aba=balanco` (`src/components/financeiro/BalancoPatrimonial.tsx`). Banco em `docs/financeiro-balanco.sql`: `fin_balanco_conta` (contas DIGITADAS: 4 bancos, aplicações, outros créditos, imobilizado, veículos, cartão, empréstimos curto/longo, impostos a pagar, parcelamentos, capital social; `fin_balanco_conta_salvar` cria outras), `fin_saldo_manual` (chave + competência; vale o saldo mais recente até o mês pedido; grava por `fin_saldo_gravar(chave, mes, valor, obs)`, valor nulo apaga), `fin_balanco_fechado` (foto dos valores do sistema; cron `fin-balanco-fechar` `10 3 1 * *` fecha o mês anterior) e **`financeiro_balanco(p_mes)`** (nulo = ao vivo). Linhas do SISTEMA (`fin_balanco_sistema()`): carteiras Shopee, Mercado Pago, a receber, estoque a custo, matéria-prima da produção (`view_producao_estoque`, saldo positivo × custo médio), fornecedores de mercadoria (tudo em aberto) e demais contas só vencidas ou a vencer em 30 dias; impostos a pagar = estimativa do DRE do mês até ser digitado. Patrimônio = ativo − passivo; resultado acumulado = patrimônio − capital social. Indicadores: liquidez corrente e seca, endividamento, estoque no ativo. Na tela, estoque/fornecedores/demais contas abrem o detalhe; campo digitado grava ao sair. Tudo `tem_modulo('financeiro')`. 25/nov, sem os saldos digitados: ativo R$ 540,3 mil, passivo R$ 358,3 mil, patrimônio R$ 182,0 mil, liquidez corrente 1,51. Não conferida com login.

- **Produtos fora do estoque (`estoque_ignorar`, 26/nov/2026, pedido do dono):** saldo lançado no Tiny só para o pedido sair não é estoque. Tabela `estoque_ignorar` (sku, motivo) filtrada em `view_cobertura_fornecedor` (relatório e sugestão de compras, `ads_cobertura_sku`, filtro de estoque parado, coordenador) e em `mv_estoque_valor` (Dashboard, Painel financeiro, Balanço). Entraram 16455, 15104, 16746, 16765 e 16678: estoque a custo R$ 357,0 mil → R$ 305,0 mil, parado R$ 185,2 mil → R$ 133,2 mil. Como incluir/voltar e rollback em `docs/estoque-ignorar.sql` (definições de antes em `_bkp_defs_estoque_ignorar_26nov`). ⚠ 16746 e 16678 vendem (≈ 130 un/mês cada): também saem da cobertura e da sugestão de compra.

## 5.17 Atendimento: resposta padrão automática, fila de 5 dias e IA (01/dez/2026)

- **Resposta padrão SEM IA (pedido do dono: pelo nosso sistema, não pela Shopee).** `shopee-chat` (v12+) e `ml-chat` v8, `?modulo=auto-resposta[&dry=1]` (`dry` só conta, aceita a chave pública). Crons **198** `atendimento-auto-shopee` (`* * * * *`, o dono quer resposta imediata) e **199** `atendimento-auto-ml` (`1-59/2`); só respondem com `auto_resposta_ativa = 'sim'` (a da Shopee roda sempre, para anotar a fila). Texto trocado em 01/12 12h45 (dono): "Oiii, tudo bem? Recebemos sua mensagem e nossa equipe já vai te responder! :))" + assinatura da loja. Config em `atendimento_config`: `auto_resposta_ativa` (sim/nao = liga/desliga), `auto_resposta_desde`, `auto_resposta_ottz` / `_svl` (texto) e as travas `auto_lock_shopee` / `_ml`. Ligada em 01/12 10h16. Regras: mensagem do CLIENTE depois de `desde` e nas últimas 3 h; 1 por conversa a cada 24 h; não entra se alguém da loja falou nas últimas 24 h nem em agradecimento; mensagem `source server` não conta. A linha (`por = 'automático'`, `editado` nulo) é gravada ANTES do envio em `shopee_chat_respostas` / `atendimento_respostas`; só recusa clara é tentada de novo (até 3×); `incerto`/`enviando` nunca. **Pergunta de anúncio do ML fica fora** (aceita uma resposta só e é pública).
- **O automático não tira o cliente da fila:** na Shopee a última mensagem real ignora a nossa (id ou texto; a fila usa `resposta.cliente`); no ML a `caixa` junta os packs com automático dos últimos 6 dias. KPI "Respondidas hoje" não conta o automático. **Ids de mensagem passam de 2^53:** `shopeePost` agora lê como texto.
- **Mensagens da própria Shopee:** as boas-vindas da Ottz (padrão e fora do horário, Seller Center › Gestão de chat › Resposta Automática) estavam LIGADAS e foram desligadas em 01/12 (duplicariam); as da Bumi já estavam desligadas. O "Assistente IA de Chat" da Ottz foi desligado em 01/12 (conferido depois de recarregar); na Bumi nunca foi ativado. O lembrete de avaliação da Ottz continua ligado. Até 18/11 outra ferramenta respondia na Bumi pela API ("Olá, a sua mensagem foi recebida !…", `openapi`): se voltar, duplica.
- **Pós-compra LIGADA nas duas lojas (01/12 10h58, pedido do dono):** só pedidos feitos depois de `ativado_em`, das 8h às 21h (pedido da noite recebe de manhã, até 24 h depois); cron **200** `shopee-pos-compra` (`2-59/5 11-23`, até 15 por loja por rodada). Desligar = `update shopee_pos_compra set ativo = false`. Uma por pedido e uma por comprador/loja a cada 20 h. `shopee-chat` **v13**: trava `auto_lock_pos`; a linha é gravada ANTES do envio (`enviando`/`incerto` nunca é repetido); sem conseguir ler quem já recebeu, não envia; olha todos os pedidos do dia (antes só os 200 mais antigos); cancelado é pulado e registrado; `dry=1` com a chave pública só devolve a quantidade.
- **Fila com o pós-compra (v13):** o texto do pós-compra e o cartão do pedido mandados pela API não contam como resposta de gente (nem fazem a IA achar que já está conversando), e conversa que só tem isso não vai para a tela. Como ~590 conversas por dia passam das 300 lidas, o `auto-resposta` (1 em 1 min, roda mesmo com a resposta padrão desligada) anota quem espera em `atendimento_config` **`fila_shopee_ottz` / `_svl`** (JSON por conversa: `t` hora do cliente, `l` última mensagem conferida, `p` 1 = esperando, comprador, nome, foto; 5 dias; só grava se mudou). Só sai quando a última mensagem de verdade é de gente da loja; erro de leitura mantém esperando. Cartão de sistema da Shopee por cima também é conferido (v13.1; o resultado fica guardado com `p` 0), e a comparação usa SEMPRE o id da última mensagem da LISTA: o da conversa pode ser outro e fazia reconferir as mesmas a cada minuto (v13.2). Agradecimento abreviado ("mtu obgd", "eu que agradeço") não recebe a resposta padrão, mas continua na fila. `conversas&dias` junta a lista, as não lidas e as anotadas. Apagar a linha `fila_shopee_*` faz a próxima rodada remontar a partir da lista (até 12 páginas = 720 conversas): com o pós-compra ligado, quem já foi lido e ficou além delas se perde. Não apagar à toa.
- **Fila:** só conversa com mensagem nos últimos **5 dias** (`DIAS_FILA` na tela, `&dias=5` na função, vale para o ML e as perguntas), sem as vazias (a Shopee devolve 0 mensagens). Antes a tela lia só as 60 conversas mais novas por loja e escondia cliente esperando; agora até 5 páginas. Automática da loja do PRÓPRIO comprador não reabre a conversa. Medido: 64 → 19.
- **IA dos rascunhos:** recebe as 3 últimas fotos do cliente, os 3 últimos eventos do rastreio (`get_tracking_info`) e as 8 últimas correções da equipe (`editado = true`) como exemplo de estilo; não cumprimenta nem assina se a loja falou nas últimas 24 h; não empurra Devolução/Reembolso; esforço `medium`. No ML, só as regras novas. `tom` e `contexto_negocio` foram reescritos (antigos em `tom_ate_01dez` e `contexto_negocio_ate_01dez`).
- **Datas e respostas da IA (v14 a v14.3, 01/dez):** o `ship_by_date` vence 23:59 BRT (= dia seguinte em UTC) e a função cortava o ISO em UTC: o "Enviar até" da tela e das respostas saía UM DIA depois (as respostas enviadas antes podem ter dito a data errada). Agora `diaBrt`/`datasBrt` (nunca `toISOString().slice(0, 10)` para data de prazo). A IA recebe `situacao_do_envio` pronta (`situacaoDoEnvio`: dentro do prazo, atrasado ou já enviado) e só fala em atraso do envio quando ela disser; não recebe os eventos internos de coleta (`RE_EVENTO_INTERNO`; caso real: contou à cliente que o pedido "não estava pronto") nem o rastreio quando o reembolso sem devolução já foi aprovado. Preenche primeiro `pergunta` (o que o cliente quer saber) e responde isso na 1ª frase. Regras novas: data do anúncio × data do pedido é dúvida, não atraso (também no `contexto_negocio`, vale para o ML); detalhe do produto fora dos dados = vai confirmar e `precisa_humano`; reembolso aprovado é dito logo. `semCumprimento` corta o cumprimento e a assinatura repetidos quando a loja falou nas últimas 24 h. Conferido na tela (sem enviar) com as duas dúvidas de data; a v14.3 e o caso de detalhe fora dos dados não foram conferidos na tela.
- **Agradecimento ao pós-compra (v15 e v16, 01/dez, pedido do dono):** cliente que só agradece ou confirma a mensagem de compra ("Mtu obgd", "Ok 💚", 👍) NÃO recebe a resposta padrão. `avaliarBloco` olha TUDO o que ele escreveu desde a última mensagem da loja: se a última foi o pós-compra, vale `soAgradeceuCompra` (todas as palavras de uma lista de agradecimento/cortesia e só emoji positivo; `?`, foto, figurinha, cumprimento sozinho ou qualquer outra palavra = mensagem normal); sem pós-compra, só a regra `soAgradecimento`. Pergunta + agradecimento, em qualquer ordem, recebe a resposta padrão (antes só a última mensagem contava). Cartão do pedido sozinho depois do pós-compra espera 90 s pelo texto. **v16:** em vez de silêncio, recebe o texto de `atendimento_config.auto_resposta_agradecimento` ("Imagina! Qualquer coisa é só nos chamar! :)"; vazio = não responde), 1 por conversa a cada 24 h, com limite SEPARADO da resposta padrão (`resposta.tipo = "agradecimento"`, mesma tabela, trava e registro antes do envio). Ligado em 01/12 12h38: só responde agradecimento que chegou DEPOIS de `atualizado_em` dessa linha (nada retroativo; ao mudar o texto, grave `atualizado_em = now()`) e que não recebeu outra mensagem nossa depois. Depois de enviado, a conversa sai da fila (`encerradaComObrigado`) só se TODAS as falas desde o pós-compra forem agradecimento e não houver pergunta de antes da compra (5 dias) sem resposta de gente. O "Imagina!" é transparente em `lerBloco`: outro agradecimento depois segue fora, pergunta volta para a fila.
- **Cliente que só agradece ou encerra (01/dez, pedido do dono; `shopee-chat` v17 e `ml-chat` v9):** a resposta SUGERIDA é só "Imagina, qualquer dúvida só nos chamar! :)", sem alerta. Caso real: "Obrigada, ta bom" ia para a IA (a regra antiga só aceitava "ta bom, obrigada") e ela voltava ao atraso já respondido. Regra comum em `_shared/agradecimento.ts` (teste: `node scripts/teste-agradecimento.mjs`): lê TUDO o que o cliente escreveu desde a última resposta de gente (automática e pós-compra não contam como resposta); palavra fora da lista, "?", foto, anexo ou produto = vai para a IA. "Sim/não, obrigada", "aguardo retorno" e "por nada" também vão. A IA preenche `encerramento` ("ok, entendi"), que só vale se `podeEncerrar` não achar assunto em aberto; com orientação da equipe, vale a orientação. Pergunta de anúncio do ML fica fora. Na resposta automática, a regra nova só amplia quem NÃO recebe a padrão; o texto `auto_resposta_agradecimento` não mudou.
- **Resposta ao "tudo bem?" do pós-compra (01/dez; só a `shopee-chat` v18):** "Ola, td bem sim. Obrigada ☺️" recebeu o "Recebemos sua mensagem" porque "olá", "td" e "sim" não eram palavras de agradecimento. `agradeceAposPosCompra` tira o começo que responde ao cumprimento e exige que sobre um agradecimento de verdade; vale também quando vem em várias mensagens e para a resposta sugerida. Só vale quando a mensagem da loja logo antes é o TEXTO do pós-compra: em outra conversa, "sim, obrigada" pode responder a uma pergunta nossa. Se o texto do pós-compra passar a fazer outra pergunta, rever esta regra. "Olá" sozinho segue recebendo a resposta padrão.
- **O `sugerir` virou AGENTE (01/dez, opção C do dono: pesquisa e aprende, mas NÃO é autônomo; `shopee-chat` v19 e `ml-chat` v10):** o Claude (`MODELO_ATENDIMENTO`, padrão Haiku 5.5) escolhe o que consultar e devolve só o rascunho; **não existe ferramenta de envio** e o `responder` continua exigindo login + `confirmar=1`. Laço próprio em `_shared/atendimento-agente.ts` (Messages API na edge function, não Managed Agents: as consultas usam os tokens daqui e a conversa não fica em outro serviço): até 4 rodadas e 6 consultas, histórico só cresce, ~17 s para parar de consultar. Shopee: `buscar_anuncios`, `ver_anuncio` (ao vivo), `listar_pedidos_do_cliente` (pelo `shopee_mensagens`, ou seja, só pedido que recebeu mensagem nossa), `ver_rastreio_completo` e `ver_mensagens_antigas`; ML: `buscar_anuncios` (só Ottz, o espelho não cobre a SVL), `ver_anuncio` e `ver_mensagens_antigas`. Loja e comprador são fixados pelo código, nunca pelo modelo. Claude falhou = GPT de reserva, sem consultar, com o que já foi lido.
- **Pedido de outra conta:** `buyer_user_id` do pedido ≠ comprador do chat → a IA recebe só `{pedido, de_outra_conta: true}` (antes bastava digitar o número); a tela continua mostrando o pedido para a equipe.
- **Aprendizado (`docs/atendimento-agente.sql`):** `atendimento_sugestoes` (situação, sugestão, `passos` = consultas, `licoes` recebidas, modelo, tempo; 60 dias) → no envio, texto mudado ou orientação escrita (botão pronto sozinho não conta) vira `atendimento_correcoes` → cron `atendimento-aprender` (`3-59/2`, só chama `shopee-chat?modulo=aprender` se houver fila; serve também ao ML) → o Claude cria, atualiza (a versão de antes fica em `anterior`), reforça ou descarta uma lição em **`atendimento_licoes`**. A comparação sugestão × enviado é feita pelo CÓDIGO (`diferencas`: cortado, acrescentado, mantido): comparando sozinha, a IA inventou um corte que a equipe não fez. Lição nova merece conferência. Lição ativa entra na próxima sugestão (substitui as "8 últimas correções"; exemplos de estilo = só as 6 últimas correções aproveitadas). Vale mais que o `tom` e o `contexto_negocio`, nunca mais que as regras fixas. `_shared/atendimento-regras.ts` barra pedido, rastreio, contato, link, preço, estoque, data e promessa; caso único, informação que muda e correção sem contexto são descartados. Desligar uma lição: `update atendimento_licoes set ativa = false where id = …`. Leitura pelo módulo `devolucoes`, escrita só pelo servidor; ainda SEM tela. Testes: `node scripts/teste-agente.mjs`.
- **Botão "Conversar com Vendedor" (28/dez/2026, `shopee-chat` v20.4, commit 5735206):** a taxa de resposta da Ottz caiu a 55,77% (meta da Shopee ≥ 60%, janela de 30 dias; Seller Center › Dados › Serviços › Chat). Os 230 chats "não respondidos" de 30 dias eram TODOS "Tipo de conteúdo não aceito" = o cliente tocou em "Conversar com Vendedor" no assistente da Shopee (mensagem `faq_liveagent`, seguida de `bundle_message` do servidor), que o sistema ignorava (`TIPOS_MSG`). Resposta padrão e IA contam como resposta para a Shopee (nenhum texto na lista). Agora a rodada de 1 minuto (`auto-resposta`) responde ao toque com texto próprio (`atendimento_config.auto_resposta_botao_<loja>`, senão `BOTAO_PADRAO` no código), uma vez por toque (`resposta.cliente_msg`), até 3 por conversa em 24 h, `resposta.tipo = 'botao'` (não conta no limite da padrão); só lê a conversa quando a última da lista é o toque ou o `bundle_message`. `variation_card` e `image_with_text` passaram a contar como mensagem do cliente. O toque não entra na fila nem na IA. A Bumi não tem o assistente (92%).
- **Retorno provisório quando a IA pede gente (28/dez/2026, pedido do dono, `shopee-chat` v20.5, commit ed0d563):** antes a `auto-ia` escrevia o rascunho, marcava `precisa_humano` e não mandava nada (46 conversas em 7 dias, quase nenhuma respondida pela equipe). Agora ela envia um retorno ligado ao caso (cita o problema, pede a foto que falta, diz que a equipe está buscando a solução internamente e avisa pelo chat; sem solução, prazo ou promessa; regra ENVIO DIRETO no `rascunhoIa(..., direto = true)`). A linha vai com `por = 'automático'` e `resposta.tipo = 'provisoria'` (+ `motivo`) DE PROPÓSITO: não conta como resposta de gente, então a conversa **continua na fila** da Central até alguém responder. A IA vê o provisório anterior marcado e não repete a frase. Texto vazio, com colchetes ou com promessa (`RE_PROMESSA`) = vai o padrão (`auto_ia_provisoria_texto` ou `PROVISORIA_PADRAO`), 1 vez por dia. Até 4 por conversa em 24 h, além das 3 respostas normais. Desligar: `auto_ia_provisoria = 'nao'` (com ela desligada o rascunho fica só em `atendimento_sugestoes`: serve de simulação). ML não mudou. Conversa que termina em `faq_liveagent_prompt` (o assistente abriu, o cliente não tocou em nada) não conta na taxa da Shopee.
- **Aviso no Discord dos casos que esperam gente (28/dez/2026, pedido do dono, `shopee-chat` v20.6.1, commit abe4d64):** `?modulo=avisar-equipe` (cron **261** `atendimento-avisar-equipe`, `4-59/10 11-20 * * 1-6` = seg a sáb, 8h–18h BRT). Caso = conversa com retorno provisório (7 dias) em que ninguém da loja escreveu depois; confere a conversa AO VIVO (resposta pelo Seller Center ou pela Central vale; IA e automáticos não). Caso novo avisa uma vez; quem passa de 4 h entra na cobrança das 10h e das 15h. Config em `atendimento_config`: `aviso_equipe_ativo`, `aviso_equipe_marcar` (ids de `equipe_membros` por vírgula; VAZIO por decisão do dono em 28/dez: avisos de clientes não marcam o Vinicius), `aviso_equipe_canal` (`atendimento` → secret `DISCORD_WEBHOOK_ATENDIMENTO`, que NÃO existe: cai no GERAL), `aviso_equipe_estado` (controle). **Reabrir conversa antiga:** `auto_ia_reabrir` = `{"ottz":{"<conversa>":"<comprador_id>"}}` faz a IA responder fora da janela de 24 h, uma vez por mensagem; apagar a linha depois. Usado para os 7 clientes que esperavam desde 23–25/12. A IA não cita mais prazo que já passou.
- **Deploy por commit fixo:** o `index.ts` publicado das duas é só um `import` do raw do GitHub no hash do commit (o código entra no pacote no deploy). Publicar = commit + push, trocar o hash e publicar de novo. Para comparar o que está no ar, olhar o hash, não o texto. Se o repositório virar privado, voltar a colar o arquivo.
## 5.18 Emissor próprio de NF-e — em construção (01/dez/2026, decisão do dono: caminho A, tudo nosso)

O sistema vai montar, assinar e transmitir a NF-e direto à SEFAZ, sem o Tiny e sem API fiscal de terceiros. Ordem do dono: começar por canal de baixo volume (TikTok da ACZ, ~42 pedidos/mês; depois Mercado Livre), **regras fiscais iguais às do Tiny**, série **26**, e testar também devolução. Para NF-e não existe homologação do programa: o que existe é emitir no ambiente de testes da SEFAZ (`ambiente 2`) antes da produção.
- **Regras tiradas das notas reais** (espelho `fiscal_nfe`/`fiscal_nfe_item`, ACZ série 20): venda = CFOP 5102 em SP (ICMS 18%) e 6108 fora (12% para MG/PR/RS/SC/RJ, 7% nos demais, 4% se origem 1/2/3/8), diferencial de alíquota + fundo de pobreza (RJ 2%, AL e SE 1%) só para não contribuinte (`indIEDest 9`) fora de SP, PIS 1,65% e COFINS 7,6% CST 01, base = produto − desconto + frete + outras, sem ST nem IPI. Devolução = CFOP 1202/2202, mesmos percentuais, PIS/COFINS CST 50. **Areia de mandioca (NCM 11062000) dentro de SP = isenta (CST 40)** desde 25/11/2026 (o contador corrigiu no Tiny; confirmado pelo dono) — fora de SP segue tributada; a **devolução copia o imposto da nota de venda original** (as devoluções de nov vieram todas tributadas).
- **Banco** (migração `nfe_emissor_01_tabelas`, SQL + rollback em `docs/nfe-emissor.sql`): `nfe_emitente` (ACZ, série 26, `proximo_numero`, ambiente 2 = testes), `nfe_regra_operacao`, `nfe_regra_uf` (alíquota interna do destino, interestadual e fundo de pobreza das 27 UFs — tiradas das notas de ago–nov), `nfe_regra_ncm` (exceções por NCM/UF/operação com vigência), `nfe_emissao` (fila; **unique emitente+ambiente+operação+pedido = uma nota por pedido**), `nfe_evento` (cancelamento, carta de correção, inutilização). App só lê (módulo financeiro); escrita só pelo servidor. `nfe_proximo_numero(emitente)` (service_role) e **`nfe_calcular_item(emitente, operacao, uf, ind_ie, ncm, orig, base, dia)`** → jsonb com CFOP, CST, alíquotas e valores.
- **Gabarito:** a função recalculou 8.252 itens de venda e 1.124 de devolução de nov/2026 com ZERO diferença contra o XML do Tiny (CFOP, CST, alíquota, base, ICMS, diferencial, fundo, PIS, COFINS). Regra nova = rodar o gabarito de novo antes de valer.
- **1º teste real (01/dez, tarde): 4 notas AUTORIZADAS no ambiente de testes da SEFAZ-SP, série 26 nº 1–4** (cStat 100): SP tributada, SP isenta (mandioca), RJ com diferencial + fundo de pobreza e uma devolução. Cada uma é uma nota real do Tiny refeita pelo nosso montador (`supabase/functions/_shared/nfe-xml.ts`: chave de acesso, XML já na forma canônica, assinatura RSA-SHA1 sem biblioteca de canonicalização) e assinada na edge fn **`nfe-emissor`** (`cert-status`, `sefaz-status`, `teste-refazer&chave=&numero=` com chave de ensaio no cabeçalho `x-ensaio`, vence 04/dez 03:00 UTC; publicada por commit fixo). O ensaio compara campo a campo com o XML do Tiny: sobram só série, número, data e os textos de homologação. `nfe_emitente.proximo_numero` (ambiente 2) = 5.
- **O que o Tiny manda e nós não sabíamos (agora no montador):** grupo **IBSCBS** por item (reforma tributária; sem ele = rejeição 1115): CST 000, cClassTrib 000001, IBS estadual 0,10%, municipal 0, CBS 0,90%, **base = produto − desconto + frete + outras − ICMS − PIS − COFINS − diferencial − fundo de pobreza** (conferido nos 4 casos), + `vItem`, `IBSCBSTot` e `vNFTot`; IPI CST 50 alíquota 0 (`cEnq 999`); `autXML` com o CNPJ 51036015000140 (contabilidade); `xPed` = pedido do marketplace no item e em `compra`; `card/tpIntegra 2`; **isenção da mandioca em SP exige `cBenef SP011230`** (sem ele = rejeição 930) — falta a coluna em `nfe_regra_ncm`; **devolução referencia a nota de origem POR ITEM em `det/DFeReferenciado` (chaveAcesso + nItem), não em `ide/NFref`** (sem ele = rejeição 321) — por isso o `ref_nfe` do espelho vinha nulo; o leitor `_shared/nfe.ts` já lê os dois lugares, mas a `fiscal-nfe` só passa a gravar depois de republicada e as notas antigas precisam ser relidas.
- **O Supabase NÃO conecta na SEFAZ-SP.** O servidor dela (TLS 1.2) só pede o certificado do cliente DEPOIS de aberta a conexão (renegociação), e o Deno das edge functions não suporta isso ("endpoint requires HTTP/1.1" → "Connection reset by peer"). A raiz ICP-Brasil v10 também não vem na lista padrão (está embutida na função). SVRS pede o certificado na abertura, mas SP não pode usar. Nos testes a transmissão saiu DESTE PC (certificado já instalado no Windows, PowerShell `Invoke-WebRequest -Certificate`); a montagem e a assinatura ficaram no Supabase. **Decisão pendente do dono: onde roda o transmissor** (servidor pequeno com Node/OpenSSL, ou um PC do escritório).
- **Mesmo dia, 2ª rodada:** carta de correção (nota 1) e cancelamento (nota 4) registrados na SEFAZ de testes (cStat 135) — `eventoAssinado` em `nfe-xml.ts`, ensaio `teste-evento`. Migração `nfe_emissor_02_ibs_beneficio` (`docs/nfe-emissor-02.sql`): `nfe_regra_ncm.c_benef` (mandioca SP = SP011230), `nfe_emitente.fantasia/config` (IE 239232330119, endereço de Caieiras, IBS 0,10% / CBS 0,90%, IPI, `aut_xml`, indPres 2 / indIntermed 0) e `nfe_calcular_item` devolvendo também `c_benef`, `ipi` e `ibs` (conferido com as 3 vendas de teste). O responsável técnico das notas do Tiny é o Tiny: nas nossas não vai. **Transmissor (opção A do dono, servidor na nuvem):** `tools/nfe-transmissor/` (Node + node-forge, Dockerfile, `fly.toml` região gru): `POST /enviar` com `x-token` e `{emitente, ambiente, servico status|autorizacao|retorno|consulta|evento|inutilizacao, corpo}` → SOAP à SEFAZ-SP em TLS 1.2 com o certificado (segredos `NFE_TOKEN`, `NFE_PFX_B64_ACZ`, `NFE_PFX_SENHA_ACZ` no servidor); só repassa XML já assinado. **Ainda não publicado** (falta a conta do dono no serviço de hospedagem) e nunca testado contra a SEFAZ (os testes saíram deste PC pelo PowerShell).
- **CORREÇÃO (01/dez, 14h): DÁ para transmitir pelo Supabase — saindo pelo BANCO, não pela edge function.** A extensão `http` do Postgres (libcurl; instalada no schema `extensions`, migração `extensao_http_teste_sefaz`) aceita a renegociação da SEFAZ-SP e as opções `CURLOPT_SSLCERT_BLOB` / `CURLOPT_SSLKEY_BLOB` (certificado em memória, sem arquivo). Função **`nfe_sefaz_post(url, content_type, corpo, cert, key)`** (security definer, só service_role, só os endereços `*.nfe.fazenda.sp.gov.br/ws/*.asmx`; migração `nfe_sefaz_post_pelo_banco`): a edge fn abre o certificado dos segredos e passa cert + chave por parâmetro a cada chamada (nada é gravado). `nfe-emissor` → `soapBanco`; `sefaz-status&via=banco` = cStat 107 e a **nota de teste nº 5 foi autorizada inteira pelo Supabase** (`teste-refazer&enviar=1`). `proximo_numero` (testes) = 6. **Limites:** o certificado do SERVIDOR da SEFAZ não é conferido (`SSL_VERIFYPEER 0`: a raiz ICP-Brasil não está na máquina do banco e a extensão não aceita a raiz em memória, só por arquivo); a chave privada trafega da função ao banco a cada envio; cada envio segura uma conexão do banco por 1–2 s. O servidor à parte (`tools/nfe-transmissor`) fica só como reserva, não publicado.
- **Decisão do dono (01/dez, 15h): seguir pelo Supabase** (transmissão pelo banco). **Empresa e certificado pelo cadastro** (`nfe-emissor` deploy 12): `emitenteDe({apelido | cnpj | shop_id})` lê `nfe_emitente` (a loja chega pelo `lojas.cnpj`); o certificado é o segredo `NFE_CERT_PFX_B64_<APELIDO>` e só é usado se o CNPJ de dentro dele for o do emitente e estiver na validade — sem emitente cadastrado ou com certificado de outra empresa a função RECUSA (testado: nota da Jussara = "não há emitente cadastrado para 46176256000155"). `?modulo=emitentes` = cada emitente (certificado ok / não cadastrado / de outra empresa / vencido) e cada loja com quem emite por ela. Em 01/dez: só `acz` pronto (Shopee, ML, Amazon e TikTok da ACZ); as 3 lojas da SVL sem emitente (CNPJ 46176256000155, falta cadastro + certificado; é outro regime, as regras fiscais precisam ser tiradas das notas dela). **Armadilha: a chamada pelo banco falha de vez em quando com "Empty reply from server"** (1 em 4 nas consultas de status) — consulta pode repetir; AUTORIZAÇÃO não pode ser reenviada às cegas: antes de reenviar, consultar a nota pela chave (`NFeConsultaProtocolo4`). **A emissão automática do Tiny NÃO deve ser desligada antes de o emissor estar em produção** no canal (hoje só ambiente de testes e sem montar nota a partir de pedido): sem nota a Shopee não confirma envio nem libera etiqueta. Envio da nota ao marketplace: Shopee `upload_invoice_doc` e ML `POST /shipments/{id}/invoice_data` já funcionam com XML (§5.1.1, `ml-etiqueta`); TikTok nunca testado; Amazon FBA emite sozinha.
- **Nota montada a partir do PEDIDO (01/dez, 15h30; `nfe-emissor` deploy 18).** Fonte = o pedido do Tiny ao vivo (`GET /pedidos/{id}`: cliente com CPF e endereço, `enderecoEntrega`, itens já com o kit aberto como o Tiny fatura, `valorDesconto`/`valorFrete`, `pagamentosIntegrados`) + `GET /produtos/{id}` de cada item (NCM, origem, EAN, unidade, pesos) + `nfe_calcular_item`; serve para todos os canais porque o Tiny continua importando o pedido. `dadosDePedido()`: desconto, frete e outras rateados pelos itens por valor (sobra no último), código do município pelo CEP (ViaCEP, reserva IBGE pelo nome), textos sem acento e cortados no tamanho do layout (60/120), grupo `entrega` quando o endereço de entrega difere do cliente, `xPed` do item com 15 caracteres. Pagamento como o Tiny: com `cnpjIntermediador` + `codigoAutorizacao` = integrado (`tpIntegra 1`, CNPJ, cAut, CNPJReceb); soma dos pagamentos ≠ total da nota = `tPag 90` valor 0; tipo 99 = "Outros" sem cartão; sem pagamento no pedido = 18 + `tpIntegra 2` (Mercado Livre = 99). Ensaio `teste-pedido&tiny_pedido_id=&numero=[&enviar=1]` compara campo a campo com a nota que o Tiny emitiu para o mesmo pedido (dados do cliente mascarados) — **TikTok (4), Shopee (5) e ML agência (2): impostos, bases, CFOP e totais idênticos**; sobram só `dPrevEntrega`, `cobr` (fatura/duplicata do ML), `obsCont` com o CEP e o número do endereço em 2 casos (não apurado). **Autorizadas na SEFAZ de testes pelo Supabase: nº 6 e 7 (TikTok RJ e SC) e nº 8 (Shopee)**; `proximo_numero` = 9. **Full do Mercado Livre e FBA da Amazon NÃO são nossos:** a nota é do emissor do marketplace (ML = série 5, CFOP 5106, endereço do depósito; 1.154 notas em nov) — o módulo recusa pedido de Amazon, forma de envio Full ou série diferente de 20. Achado para o contador: o emissor do ML ainda cobra ICMS 18% da areia de mandioca dentro de SP (ex.: pedido 2000016342981235 de 29/11), a isenção só foi configurada no Tiny. `teste-tiny&caminho=/pedidos|produtos|notas/<id>` = leitura crua do Tiny com o cliente mascarado. **Ainda não feito:** consulta pela chave antes de reenviar, conferência da assinatura da resposta, envio da nota ao TikTok, fila `nfe_emissao` (hoje tudo é ensaio com número passado à mão), devolução a partir do pedido, DANFE.
- **Falta:** montar e assinar o XML (layout 4.00), transmitir no ambiente de testes (não se sabe se a edge function do Supabase conecta na SEFAZ com certificado de cliente — pode precisar de servidor à parte), DANFE (`_shared/danfe.ts` já existe), envio do XML ao TikTok (não testado; ML e Shopee já aceitam), como o Tiny baixa estoque sem faturar, endereço/IE do emitente em `nfe_emitente`, contingência, SVL. Certificado A1: o dono cadastra como segredo (`NFE_CERT_PFX_B64_ACZ` + `NFE_CERT_SENHA_ACZ`); nunca no banco nem no chat.
- **SVL ligada no emissor (02/dez/2026, opção A do dono; `nfe-emissor` v24, commit 96bfd6b).** Certificado A1 da SVL (Jussara Sevilha Marangoni, 46176256000155, válido até 25/06/2027) nos segredos `NFE_CERT_PFX_B64_SVL`/`_SENHA_SVL`. `nfe_emitente` id 2 `svl`: CRT 1, IE 134962385110, Rua Goiandira 353 São Paulo, **série 2** (o Tiny usa 1 na venda e 12 na devolução), ambiente de testes, `proximo_numero` 9; `config`: `simples.csosn 400`, IPI CST 99 com vBC = base, `serie_tiny 1`, `pag_sem_integrado 90`, `inf_cpl_observacoes`. Regras (iguais às 4,8 mil vendas e 1,2 mil devoluções de 30 dias do Tiny SVL): ICMS `ICMSSN102` CSOSN 400, PIS/COFINS `PISNT` CST 07 na venda (98 na devolução), CFOP 5102/6102 e 1202/2202, sem IBSCBS. Imposto do Simples calculado na função (`calcularItem`), o Lucro Real segue no `nfe_calcular_item`. A conta do Tiny escolhe quem emite (svl = SVL, ottz = ACZ). O pedido no Tiny SVL é uma CÓPIA sem canal: número da Shopee em `numeroOrdemCompra` (vai em xPed), observações viram o infCpl, EAN da embalagem em `tributacao.gtinEmbalagem` (cEANTrib). **Teste:** refeitas 4 notas reais (SP, RJ com desconto, 2 itens, devolução) e 3 montadas a partir do pedido = impostos e totais idênticos ao Tiny; autorizadas na SEFAZ de testes nº 1, 3, 4, 5, 7 e 8 (nº 2 e 6 voltaram "Empty reply" — sem saber se autorizaram, não reaproveitados). **Falta para produção:** o valor aproximado dos tributos (vTotTrib + "Tributos aproximados…", tabela IBPT que não temos), o CEST (a v3 do Tiny não devolve; o Tiny pôs 2001700 no shampoo 15496), a ordem dos itens (o Tiny reordena), fila com consulta pela chave antes de reenviar, envio da nota à Shopee/ML e desligar o faturamento do Tiny SVL no canal piloto.
- **1ª NOTA REAL pelo app (02/dez/2026, pedido do dono): SVL série 26 nº 1**, chave 35261246176256000155550260000000011649745836, protocolo 135265275247039, pedido Shopee Bumi 261201R8Y2W8NH (R$ 19,94, SKU 15035, Diadema). O Tiny da Ottz tinha emitido para ele a NF 66978/20 com o CNPJ da ACZ (a Shopee recusou: "access key CNPJ must be the same as the registration"; a nota ficou cancelada no Tiny) e a cópia no Tiny SVL (pedido 72157, id 811656597) estava sem nota. XML foi à Shopee (`invoice_data` valid) e o envio foi confirmado (coleta no endereço padrão). Módulos novos do `nfe-emissor` (v27, todos com a chave de ensaio até 04/dez): `emitir&conta=&tiny_pedido_id=&emitente=[&confirmar=1]` (ambiente 1; grava `nfe_emissao` ANTES de enviar — uma nota por emitente+pedido; resposta vazia = `incerto` e recusa reenviar; XML assinado em `fiscal-xml/emitidas/AAAA-MM/<chave>-assinada.xml` e o nfeProc em `…/<chave>.xml`), `consultar&chave=` (NFeConsultaProtocolo4; nota incerta que a SEFAZ autorizou é fechada com o protocolo) e `shopee-nota&pedido=[&confirmar=1]` (sobe o XML da nota do app à Shopee e faz o ship_order UMA vez; registro em `debug_fulfillment` modulo `nfe-shopee-nota`). **Série 2 da SVL NÃO serve: o nº 1 está INUTILIZADO na SEFAZ** (rejeição 206); produção da SVL na **série 26** (`config.serie_producao`; o número sai do maior de `nfe_emissao` + 1). **Resposta vazia é frequente** ("Empty reply from server" em 3 de ~10 envios, incluindo o 1º real, que estava autorizado): sempre consultar a chave antes de reenviar — 217 = não chegou, pode reenviar. **Pendente:** a cópia 72157 no Tiny SVL continua sem nota (o Tiny não sabe da nossa, nem baixa estoque) — marcar para ninguém faturar; a `shopee-destravar` (agora **v4**, fonte no repositório) não emite pelo Tiny pedido que já tem nota do app.
- **Emissão AUTOMÁTICA da Shopee Bumi — LIGADA em 02/dez/2026 (pedido do dono, que desligou o faturamento automático do Tiny da Bumi).** `nfe-emissor` `?modulo=auto[&dry=1]` (cron **204** `nfe-auto-bumi`, `1-59/3`, chave publicável; liga/desliga em `nfe_emitente.config.auto_ativo` da `svl`; uma rodada por vez pela trava `atendimento_config.auto_lock_nfe`, solta sozinha em 3 min). Candidatos = pedidos da Bumi **aprovados** no espelho do Tiny Ottz (`pedidos_tiny.situacao` aprovada/preparando_envio, canal Bumi, 6 dias) que na Shopee estão READY_TO_SHIP/PROCESSED (fora Full), com 3 min de idade, sem nota do app (rejeitada volta até 3×). Antes de emitir, confere AO VIVO: pedido no Tiny Ottz com **situação 3 (aprovada) ou 4 (preparando envio)** — enum da v3 do Tiny: **1 = faturada** (Tiny já emitiu na SVL), 0 aberta, 2 cancelada —, sem nota, canal e número da Shopee iguais; e a Shopee sem nota `valid`. Pulado = registro `debug_fulfillment` modulo `nfe-auto-pulo` (não reconfere por 6 h). Emite a partir do **pedido do Tiny Ottz** com emitente `svl` (`emitirPedido`; mesmo total, CFOP e pagamento 90 que o Tiny SVL dava — conferido com a NF 64467), `canal = 'shopee_bumi'`, `criado_por = 'automatico'`, e grava em `nfe_emissao.dados` cliente, UF, cidade, itens e natureza (para a aba). Autorizada → `notaParaShopee`: sobe o XML (`upload_invoice_doc`), confere `invoice_data` valid e, se a Shopee ainda oferece coleta, faz o `ship_order` UMA vez (pedido que a Shopee já agendou só recebe a nota); resultado em `dados.shopee` (ok, upload, status_nota, envio, tentativas — até 4). Cada rodada: (1) consulta as incertas com mais de 2 min (100 = fecha com o protocolo; 217 = libera reenvio com o MESMO número), (2) reenvia à Shopee quem ficou sem aceite, (3) até 6 pedidos novos em ~40 s. Problema = Discord canal pedidos. **Primeiros reais:** nº 2 (261202TW4NV78X, R$ 95,60) e nº 3 (261202TWDTM158) autorizadas, aceitas pela Shopee e com envio confirmado; nº 4–7 saíram em seguida com "Empty reply" (incertas, resolvidas pela consulta). **Fluxo novo da Shopee:** pedido da Bumi chega READY_TO_SHIP e fica assim até ter nota (antes o Tiny SVL emitia em minutos e a Shopee agendava sozinha — "Package … not eligible for rescheduling" = já agendado). Módulo `arquivo&id=<uuid>&tipo=xml|danfe` (login + `tem_modulo('financeiro')`; DANFE pelo `_shared/danfe.ts`). `nfe_emissao.id` é **uuid**.
- **"Aprovado" decidido pela SHOPEE, sem a situação do Tiny (02/dez/2026, tarde — dono: "os pedidos não devem ser consultados no Tiny, a ideia é não usar mais o Tiny").** `nfe-emissor` auto: candidato = pedido da Bumi PAGO na Shopee (READY_TO_SHIP/PROCESSED), sem cancelamento em andamento, **pago há 10 min ou mais** (`pay_time` ao vivo; todos os candidatos conferidos numa chamada só de `get_order_detail`, até 50), a partir de `nfe_emitente.config.auto_desde`. **O Tiny ainda entra em duas coisas, e só nelas:** (1) nome, endereço e itens do pedido — a Shopee NÃO entrega o endereço em texto aos nossos apps (testado nas duas lojas: `recipient_address` vem `****` até cidade/UF; CPF vem completo; `get_shipping_document_data_info` devolve nome/endereço só como IMAGEM e só depois do envio agendado; `get_buyer_invoice_info` = "region invalid" no Brasil); (2) trava contra nota em dobro (pedido com situação 1 faturada / 2 cancelada ou com nota no Tiny é pulado). Pedido pago há 2 h sem pedido no Tiny = aviso no Discord. **Pendente do dono (opção A): pedir à Shopee, no console da Open Platform, a liberação dos dados do comprador para o app da SVL (2037384) e depois o da Ottz (2034179); liberado, o Tiny sai da nota.** Itens e valores já dá para tirar da Shopee (`get_escrow_detail`: `discounted_price`, `discount_pix`, cupom do vendedor — 261202TUJ4EMVA: 158,30 − 7,91 = 150,39 = a nota do Tiny), mas o Tiny abre o kit nos componentes (16834 → 5 × 16799 a 31,66): montar pela Shopee exige abrir o kit e ratear o preço — ainda NÃO feito. **Envio em que a Shopee não pede nota (Turbo):** `invoice_data.status = "valid"` com número e chave VAZIOS; a nota fiscal sai do mesmo jeito e só não é enviada à Shopee (`dados.shopee.upload = "a Shopee não pede nota neste envio"`). Sonda `teste-shopee&pedido=[&loja=ottz]` (dados pessoais mascarados, chave de ensaio). Às 14h40 de 02/dez: 24 notas automáticas (nº 2–24), todas autorizadas e aceitas pela Shopee.
- **Queda da SEFAZ-SP (11/dez/2026, 02h55 a ~12h45) e contingência:** 24 notas da Bumi ficaram `incerto` (conexão recusada). A volta só funcionou com **`CURLOPT_CONNECTTIMEOUT` 15 s** na `nfe_sefaz_post` (migração `nfe_sefaz_post_connect_timeout`; o padrão da extensão era 1 s e a SEFAZ voltou lenta para aceitar conexão dos EUA). O emissor ganhou a contingência **SVC-AN** (commit 05ed664, deploy 54): `nfe_emitente.config.contingencia = {ativa, dh_cont, x_just}` liga tpEmis 6 (vai na chave, com dhCont/xJust no ide); envio e consulta escolhem SP ou SVC pela posição 35 da chave; `sefaz-status&svc=1`. Endereço da SVC-AN = `www.sefazvirtual.fazenda.gov.br` (o mesmo host da SVAN), liberado na `nfe_sefaz_post`. **Não serve hoje: a SVC-AN derruba toda conexão vinda do nosso servidor (us-east-1)** — até GET sem certificado dá "Empty reply"; do PC no Brasil responde (status 107 para SP em 11/dez com a contingência ativa). Para usar numa próxima queda: transmitir de uma máquina no Brasil (`tools/nfe-transmissor` ou o PC com o certificado da SVL). Contingência não reemite as `incerto` (risco de nota em dobro): elas esperam a SEFAZ voltar.
- **16/dez/2026 (`nfe-emissor` deploy 57, commit e120466):** pagamento do Tiny com `tipoPagamento 99` ("Outros") vai SEM o grupo de cartão, mesmo com intermediador e código de autorização: a SEFAZ recusa com **963** "Tipo de pagamento não aceita o grupo de cartões ou boletos" (pedido 2612161WJ960PG, nota 1681). Na Shopee, `upload` com "error_server System error" passa a ter 96 tentativas como o "cannot accept invoices yet" (as notas 1259 e 1268 de 11/12 tinham desistido em 4), e a fila de notas não aceitas olha 8 dias (eram 5).
- **Notas confirmadas pela consulta não iam à Shopee (02/dez, 23h40; `nfe-emissor` deploy 46).** O passo 2 da rotina lia 50 notas autorizadas SEM ordem nem filtro e filtrava depois: com mais de 50 notas, as pendentes (as que voltaram "Empty reply" e foram fechadas pela consulta) nunca eram vistas — 3 pedidos (nº 79, 85, 87) ficaram READY_TO_SHIP sem nota por até 2 h. Agora o filtro é no banco (`dados->shopee->>ok` nulo ou ≠ true, mais antigas primeiro); as 3 e a nº 98 foram aceitas na rodada seguinte. **Passo 2b novo:** nota aceita em que a Shopee não ofereceu coleta na hora (`envio` = "sem coleta: logistics.no_supported_pickup_address", visto em Entrega Rápida à noite, 4 pedidos) → tenta só o `ship_order` de novo, a cada 30 min, até 10 vezes (`dados.shopee.envio_tentativas/envio_em`), e avisa no Discord se não der. **Resposta da SEFAZ: não há assinatura para conferir** — a SEFAZ-SP não assina o protocolo de autorização (conferido nas respostas reais: `protNFe` sem `Signature`), e o banco não consegue validar o certificado do servidor (a extensão `http` só aceita a raiz por ARQUIVO, `CURLOPT_CAINFO`; `CAINFO_BLOB` e `PINNEDPUBLICKEY` são recusados). O que entrou: `protocoloNaoConfere()` — antes de aceitar qualquer "autorizada" (venda, devolução, rotina de incertas e módulo `consultar`) o protocolo tem de trazer a MESMA chave, o mesmo ambiente, número de 15 dígitos e o `digVal` igual ao `DigestValue` do XML que assinamos; senão a nota fica `incerto` e nada é fechado. Conferido num caso real (nº 98 fechada pela consulta com a regra nova). **Endereço do comprador na Shopee: segue mascarado** em 02/dez 23h40 (`recipient_address` todo `****` no app da SVL) — o Tiny continua sendo a fonte de nome/endereço até o dono pedir a liberação no console.
- **ÁREA FISCAL (02/dez/2026, pedido do dono) — menu Finanças › Fiscal, 4 abas (cada uma é uma rota), módulo financeiro, visual `.gz-ui`. Migração `fiscal_area_01` aplicada às 14h15 com o OK do dono (SQL + rollback em `docs/fiscal-area.sql`); comum das telas em `src/lib/fiscal.ts`.**
  - **Notas fiscais (`/notas-fiscais`)** = histórico ÚNICO pela **`view_fiscal_notas`** (security_invoker): notas do Tiny (`fiscal_nfe`: vendas, devoluções, compras de terceiros) + notas do sistema (`nfe_emissao` ambiente 1). Colunas: origem sistema|tiny, id (chave ou uuid), empresa acz|svl (pelo CNPJ emitente; nota de terceiro = a conta), operacao venda|devolucao|compra|entrada_propria, numero, serie, dia, emissao, contraparte (fornecedor na compra; cliente só nas notas do sistema — **o espelho do Tiny não guarda o nome do consumidor**, a tela mostra "consumidor · ver DANFE"), uf, valor, situacao (autorizada|aguardando|pendente|rejeitada|cancelada; Tiny: 6/7/8 ou cStat 100 = autorizada, 3 = cancelada, 5/10 = rejeitada), pedido_ref, natureza, tem_xml, marketplace_nota. Contagem e total por situação numa chamada: `fiscal_notas_resumo(de, ate, empresa, operacao, origem, busca)`. Tela: busca (número, pedido, fornecedor, chave de 44 dígitos = qualquer data), período Hoje/7/30/90 dias/12 meses, empresa, tipo, origem, abas por situação, linha abre chave/protocolo/itens (`fiscal_nfe_item` ou `nfe_emissao.dados`), DANFE e XML das DUAS origens (`nfe-emissor?modulo=arquivo&id=<uuid>` ou `&chave=<44>`; o XML do Tiny é o `.xml.gz` do bucket `fiscal-xml`). As políticas de leitura de `fiscal_nfe`/`fiscal_nfe_item` passaram a `(select tem_modulo('financeiro'))` (era por linha: 16 mil linhas = 0,3 s). Medido como usuário: lista de 12 meses 0,02 s, resumo 1,6 s.
  - **Impostos (`/fiscal-impostos`)** = **`fiscal_impostos(p_meses)`** (security definer + `tem_modulo('financeiro')`, ~1,4 s): por empresa de `nfe_emitente` e por mês — faturamento (vendas autorizadas, Tiny + sistema), canceladas, devoluções, ICMS, diferencial, fundo de pobreza, PIS, COFINS (destacados nas notas), créditos das devoluções, compras (notas de terceiros na conta, fora o retorno do Full do ML `03007331…`) com o ICMS destacado e **PIS/COFINS de 9,25% sobre compras sem o ICMS (ESTIMATIVA)**; Simples: receita dos 12 meses anteriores, alíquota efetiva pelo **Anexo I** (faixas fixas na função) e DAS. A tela soma: Lucro Real = (ICMS − devoluções − compras) + diferencial/fundo + (PIS/COFINS − devoluções − crédito estimado), saldo credor em verde e NÃO levado ao mês seguinte; mês corrente projetado = valor ÷ (dias fechados + fração de hoje) × dias do mês. **Limites ditos na tela:** IRPJ/CSLL fora; a apuração oficial é a da contabilidade; meses da ACZ antes de 10/08/2026 saem "empresa no Simples na época". **Receita de 12 meses da SVL ainda é estimativa:** o Tiny da SVL só tem notas importadas desde 16/10/2026 (cron 201 traz o resto toda noite); nos meses sem notas a função usa os pedidos do Tiny (`tiny_vendas_dia` conta svl) → 12 meses ≈ R$ 2,0 mi, alíquota efetiva ≈ 10% (o imposto usado na margem é 7,5%, `lojas.aliquota_imposto`) — **conferir com o contador**.
  - **Produtos (`/fiscal-produtos`)** = cadastro fiscal do produto em **`produtos_fiscal`** (PK sku; ganhou `cest`, `gtin_embalagem`, `peso_liquido`, `peso_bruto`, `ipi_classe`, `ipi_fixo`, `fonte` tiny|nota|manual, `chave_origem`, `editado_por/_em`; política de escrita = módulo financeiro — antes qualquer usuário logado gravava) e **`view_fiscal_produtos`** (produtos que vão em nota: simples e variações; kit sai aberto; flags `sem_cadastro`, `ncm_invalido`, `sem_origem`, `regras_ncm`). Semente SEM o Tiny: NCM, origem e unidade da ÚLTIMA nota de venda de cada SKU (`fonte = 'nota'`, 314 SKUs) e `nfe-emissor?modulo=cadastro-xml` lê o XML dessa nota e completa CEST, código de barras e código de barras da embalagem (marca `bruto.lido_em`). `?modulo=cadastro-tiny&sku=` (login financeiro) copia um produto do Tiny (para quem nunca saiu em nota; não passa por cima de `manual` sem `forcar=1`). **Lote do Tiny (pedido do dono):** `?modulo=cadastro-tiny-lote[&max=]` preenche os produtos ATIVOS sem cadastro fiscal (518 em 02/dez; só cria linha que não existe; ~20 por chamada; produto que o Tiny não devolve entra com NCM vazio e situação `nao_achado`, em "Com pendência"), pelo cron **205** `fiscal-cadastro-tiny` (20h–22h BRT, de 2 em 2 min fora dos minutos cheios), que se desagenda sozinho quando não sobra nenhum. Na tela: abas Ativos / Sem cadastro fiscal / Com pendência / Todos, editar na linha (valida NCM 8, CEST 7, EAN 8/12/13/14 dígitos). **O emissor usa este cadastro:** `dadosDePedido` pega NCM, origem, EAN, EAN da embalagem, CEST, unidade e pesos de `produtos_fiscal` quando o registro está completo (`fonte ≠ nota` ou XML já lido) e só vai ao Tiny quando falta (e guarda o que trouxe). Conferido em 5 pedidos reais da ACZ pelo `teste-pedido`: nota idêntica à do Tiny. **Daqui em diante NCM/origem trocados no Tiny NÃO chegam sozinhos à nota do app** — trocar no cadastro fiscal do app.
  - **Configuração (`/fiscal-config`)** = `fiscal_config()`: por empresa — dados do emitente, certificado (do `?modulo=emitentes`), série e última nota, emissão automática, nota de VENDA e de DEVOLUÇÃO (natureza, CFOP dentro/fora do estado, ICMS, PIS/COFINS, IPI, IBS/CBS), exceções por NCM e a tabela de ICMS por estado. **Regra de imposto é só leitura** (mudança passa pelo gabarito com as notas reais). O administrador muda por `fiscal_config_salvar(emitente, campo, valor, operacao)` (só `todos`; registro em `debug_fulfillment` modulo `fiscal-config`): `auto_ativo` (liga/desliga a emissão automática), `natureza` da venda/devolução, `fantasia` e `aut_xml` (CNPJs que podem baixar o XML).
  - **Falta:** nome do consumidor nas notas antigas do Tiny (guardar exige reler ~150 mil XMLs — decisão do dono, hoje não se guarda); IRPJ/CSLL e levar saldo credor de um mês ao outro; nota de devolução emitida pelo emissor do app (hoje a devolução segue pelo Tiny/`devolucao-auto`; a configuração dela já está cadastrada); a ACZ no emissor em produção. Telas não conferidas com login.
- **BAIXA DE ESTOQUE das vendas faturadas pelo sistema + tela de Estoque (02/dez/2026, pedido do dono: "lançar essa saída do Tiny da Ottz 1x por dia em massa" e "um módulo como o do Tiny para controle de estoque").** Pedido com nota do app nunca é "faturado" no Tiny: fica reservado e o saldo não baixa. Edge fn **`estoque` v3** (fonte no repositório, commit fixo): `previa` e `baixar[&max][&fim=1]` (chave publicável; só executam a regra fixa) — para cada nota de VENDA autorizada (ambiente 1) sem baixa: acha o pedido do Tiny da Ottz (`pedidos_tiny` pelo `pedido_ref`), lê o pedido ao vivo (cancelado = `pulado` + aviso: a nota precisa ser cancelada/devolvida) e chama **`POST /pedidos/{id}/lancar-estoque`** com `{}` (204; o Tiny baixa o saldo do depósito do pedido, solta a reserva — disponível não muda — e abre o kit; a situação do pedido NÃO muda). Estado em **`nfe_emissao.dados.estoque`** = `{estado: enviando|ok|erro|incerto|conferir|pulado, modo: pedido|manual|resolvido_a_mao, em, tentativas, tiny_pedido_id, detalhe, por}`; "enviando" é gravado ANTES; sem resposta = `incerto` (não repete); 429 = volta para a fila e para a rodada; erro = até 3 tentativas, uma por dia. **O Tiny recusa (400 "Não é possível lançar estoque de pedidos com nota fiscal gerada") quando o pedido tem nota gerada LÁ, mesmo cancelada** → `conferir`: a API do Tiny não tem extrato, então não dá para saber se aquela nota já baixou; uma pessoa resolve na tela. Ritmo ~1 pedido a cada 2 s (2 chamadas por pedido, limite de 60/min do Tiny), ~17 por chamada de 40 s. Crons **206** `estoque-baixa-noite` (`2,6,10,14,18,22,26,32,36,40,44,48,52 0 * * *` = 21h02–21h52 BRT; só chama se há nota sem baixa) e **207** `estoque-baixa-fim` (`56 0`, `&fim=1`: avisa no Discord, canal `estoque`, se sobrou). Com LOGIN (módulo galpao ou financeiro; POST JSON): `lista {dias}` (notas + estado da baixa), `manual {id, confirmar}` (saída tipo S no Geral 604130012, item a item, para UMA nota em conferir/erro/incerto), `resolver` (marca resolvida sem lançar), `reabrir` (volta à fila), **`produto {sku}`** (saldo AO VIVO por depósito + atualiza o espelho `estoque_tiny` do Geral, Fulls, kits que levam o produto e o EXTRATO do que o app lançou: vendas, `compras_estoque_lancamentos`, `fulfillment_estoque_lancamentos`, `producao_tiny_lanc`, falta, contagem e lançamentos manuais) e **`lancar {sku, tipo E|S|B, quantidade, obs, confirmar}`** (lançamento manual no Geral; prévia hoje → vai ficar; só produto simples; uma chamada; registro em `debug_fulfillment` modulo `estoque-lancamento`, etapa = SKU, antes e depois). **Tela `/estoque`** (menu Operação › Estoque, módulo galpao, visual `.gz-ui`, sem tabela nova): aba **Saldos** (`view_inventario_produtos` tipo S paginada no banco: saldo, reservado, disponível do Geral pelo espelho, Fulls/venda 30 d/cobertura da `mv_estoque_valor`; filtros Saldo negativo · Zerados · Com reserva · Sem leitura; abrir a linha lê o Tiny ao vivo, mostra o extrato e o lançamento manual) e aba **Baixas das vendas** (`?aba=baixas`: notas por estado, o que ainda está reservado, ações Lançar saída / Já saiu / tentar à noite). Testado ao vivo: nota 2 (pedido 821205987, 16028 ×5: Geral −32 → −37, reservado 38 → 33) e mais 3; nota nº 1 (pedido 821194371, tem a NF 66978 cancelada no Tiny) ficou em `conferir`. **Limites:** o espelho do Geral só é lido de manhã e para ~480 produtos (os outros aparecem "sem leitura" até alguém abrir); o extrato só tem o que saiu do app; pedido cancelado DEPOIS da baixa não é estornado; 85 produtos com saldo negativo no Tiny. **Próximo passo (pede DDL, à noite): razão de estoque do próprio app** (tabela de movimentos + saldo por depósito), para o Tiny deixar de ser a fonte. Telas e os módulos com login não conferidos com login.
- **Pedido CANCELADO com nota do sistema → fila da devolução (02/dez/2026, decisão do dono: "deve entrar para o cron de devolução e gerar a NF de devolução; precisamos depois fazer mudanças no cron de devolução").** Antes: a `view_devolucao_auto_candidatos_svl` já pegava o pedido (cancelado no Tiny da Ottz, canal Bumi), mas a `nf-devolucao criar&conta=svl` procura a nota de venda no Tiny da SVL, não acha (a nota é do app) e o caso morria em `sem_pedido_svl` → `sem_nf_venda` (final), sem devolução. **`devolucao-auto` v12** (deploy 21, agora por commit fixo; a versão no ar foi conferida igual ao repositório antes): o `processar` lê `nfe_emissao` (venda, ambiente 1) dos pedidos da fila ANTES de ir ao Tiny; com nota do sistema autorizada grava **`devolucao_auto.estado = 'nota_do_sistema'`** com `chave_venda` = a chave da nota do app (nota ainda `enviando`/`incerto` = volta em 30 min); nada é criado no Tiny. Vale também para reembolso aceito de venda com nota do sistema. O painel "Automação de devoluções" mostra o estado como atenção. **(Resolvido no mesmo dia, ver o item seguinte.)** Na hora desta mudança a devolução ainda não saía: faltava emitir a devolução pelo emissor do sistema (`nfe-emissor`, operação devolução: CFOP 1202/2202, PIS/COFINS 98, referência por item à nota de venda, regras já cadastradas e testadas no ambiente de testes) para as linhas `nota_do_sistema`, mais a entrada de estoque quando a venda já tinha sido baixada. Na baixa de estoque o pedido cancelado antes da rodada fica `pulado` (nada sai). 1º caso real, no mesmo dia: 261202TXDFCJG8 (Turbo, "3PL pickup Fail", NF 27/26 de R$ 24,70 autorizada 14h43 e cancelado 15h32; a mercadoria não saiu).
- **LIVRO DE ESTOQUE DO APP — `estoque_movimento` (02/dez/2026, opção A do dono: "pode criar hoje à noite").** SQL + rollback em `docs/estoque-movimento.sql`. **Criação agendada, não feita na hora:** cron **208** `estoque-movimento-criar` (`37,47,57 1 3 12 *` = 02/dez 22h37 BRT, até 3 tentativas) executa o SQL guardado em `debug_fulfillment` (modulo `estoque-movimento-ddl`, id 4198; conferido por md5 `ef73b85f…` contra o arquivo do commit 7fc246c) numa transação com `lock_timeout` de 5 s, avisa no Discord (atualizações se criou, erros se falhou) e se desagenda. Ensaio feito à tarde com tudo desfeito: 0,4 s, 915 movimentos (compra 57, contagem 27, falta 44, Full 713, produção 43, venda 31). **Se `to_regclass('public.estoque_movimento')` for nulo no dia seguinte, a criação falhou: ver o aviso e rodar o SQL à mão (à noite).** Tabela: sku, deposito (nome do depósito do Tiny), tipo E|S|B, quantidade, custo_unit, origem (venda|compra|full|producao|falta|contagem|manual), ref (um movimento por origem+ref+sku), descricao, obs, por, em, **`tiny_estado`** lancado | pendente (vai na rodada da noite) | conferir | nao_vai (pedido cancelado), tiny_em; leitura pelos módulos galpao/financeiro, escrita só pelo servidor. Alimentada por GATILHOS que nunca travam a origem (erro vira WARNING): `trg_estoque_mov_nota` em `nfe_emissao` (venda do ambiente 1: a saída entra na AUTORIZAÇÃO da nota e o estado segue `dados.estoque`) e `trg_estoque_mov` em `compras_estoque_lancamentos`, `fulfillment_estoque_lancamentos`, `producao_tiny_lanc` (só ok), `falta_estoque_conferencia` (balanço 0 e desfazer) e `fulfillment_tarefa_itens` (ajuste da contagem); o lançamento manual é gravado pela edge fn `estoque` **v4** (deploy 5). `view_estoque_saida_pendente` (security_invoker) = por SKU, o que já saiu no app em venda e o espelho do Geral ainda não mostra (pendente/conferir, ou lançado depois da última leitura do espelho): a aba Saldos desconta isso do saldo e do reservado ("Tiny 120 − 5"). A função e a tela já estão no ar e funcionam SEM a tabela (o extrato cai para as tabelas de origem; a tela ignora a view que falta). **O saldo oficial continua sendo o do Tiny:** venda faturada pelo Tiny (Ottz, ML, TikTok) e o que se lança na tela dele não passam pelo livro. Para o livro virar o saldo oficial faltam essas saídas e uma carga inicial por contagem.
- **DEVOLUÇÃO PELO EMISSOR DO SISTEMA — no ar em 02/dez/2026 (pedido do dono: "vamos fazer as mudanças no cron de devolução").** Vale para venda com nota do sistema (hoje: Shopee Bumi, emitente SVL, Simples). **`nfe-emissor` `?modulo=devolucao`** (POST `{pedido | chave_venda, motivo, confirmar, por}`; emissão real só com a chave de serviço, ou seja, só a rotina; ensaio com a chave de ensaio: `&teste=1&numero=N[&enviar=1]` = ambiente de testes, nada gravado): lê o XML guardado da nota de VENDA e espelha itens, valores, desconto e cliente; troca pelo que a regra `nfe_regra_operacao` (operação devolucao) manda — entrada (tpNF 0), finalidade 4, natureza "Devolucao de Mercadorias" (alterada de "Devolucao de venda" para ficar igual ao Tiny), CFOP 1202/2202, PIS/COFINS 98 com base = valor líquido do item, IPI CST 49 base 0, CSOSN da venda, referência à venda POR ITEM (`DFeReferenciado`), sem frete (modFrete 9), pagamento 90 valor 0. Comparada campo a campo com a devolução 3231/12 do Tiny (mesmo produto): só mudam natureza (acertada), número/série e o texto do infCpl ("Devolucao da NF n/série - pedido X"). **Guardas ao vivo antes de emitir:** pedido `CANCELLED` na Shopee (`get_order_detail`) para cancelado/falha_entrega/extravio; reembolso ACEITO que cobre o pedido inteiro (itens ou valor, mesma regra da nf-devolucao) para reembolso — **reembolso parcial NÃO é automático** (`reembolso_parcial` → revisar); uma devolução por pedido (`nfe_emissao` único emitente+ambiente+operação+pedido, operação `devolucao`, `ref_chave` = chave da venda) e nenhuma devolução dessa chave no Tiny (`devolucoes_svl_base`). **Série 27** (`nfe_emitente.config.serie_devolucao`; a venda é 26; o Tiny usa 12 e continua dono dela) — numeração própria, sob a mesma trava `auto_lock_nfe` das vendas. Só CRT 1: Lucro Real (ACZ) recusa com `regime_nao_suportado` (a devolução do Lucro Real copia ICMS/PIS/COFINS/IBS da venda — ainda não escrito). **`devolucao-auto` v13** `?modulo=sistema[&max=2][&dry=1]` (cron **209** `devolucao-auto-sistema`, `13,28,43,58`, só chama se há linha na fila; liga/desliga em `nfe_emitente.config.devolucao_auto_ativo` da svl): para cada linha `nota_do_sistema` chama o emissor → `emitida` (com `numero_nota` e a chave no detalhe) · sem resposta da SEFAZ/emissor ocupado = fica na fila e volta em 10 min (a rodada de vendas, cron 204, consulta a chave das incertas; autorizada = a rodada seguinte marca `emitida`; 217 = reenvia com o mesmo número) · recusa da SEFAZ = 3 tentativas (30 min) e `revisar` + Discord · pedido que voltou a ativo = `nao_cancelado`. A rotina de notas da Shopee (passo 2 do `auto`) passou a filtrar `operacao = 'venda'` (a devolução nunca vai à Shopee). Ensaios na SEFAZ de testes autorizados: SP sem desconto (série 2 nº 11) e RJ com desconto (nº 15). **1ª real: NF 1/27, R$ 24,70, protocolo 135265280209295** (pedido 261202TXDFCJG8, cancelado "3PL pickup Fail"; o 1º envio voltou vazio e a consulta pela chave confirmou autorizada). A devolução aparece em Fiscal › Notas fiscais (origem sistema, DANFE/XML) e entra nas devoluções da projeção de impostos; **não aparece** na aba SVL de /devolucoes (que lista as notas do Tiny). **Não feito:** devolução parcial, Lucro Real, entrada de estoque quando a venda já tinha sido baixada no Tiny (dar entrada quando o produto voltar, pela tela de Estoque), cancelamento da nota de venda dentro de 24 h como alternativa (decisão do dono: devolução).
- **Devolução pelo sistema — referência e REEMBOLSO PARCIAL (02/dez/2026, fim da tarde, pedidos do dono).** (1) A nota de venda vai referenciada SÓ por item (`det/DFeReferenciado`: chave + nItem). Pôr também no cabeçalho (`ide/NFref`) foi testado e a SEFAZ recusa: **rejeição 1010** "referenciamento de documento a nível de nota e a nível de item". (2) Reembolso aceito que NÃO cobre o pedido inteiro deixou de ir para revisar: `guardaDevolucao` monta o **recorte** — o SKU da devolução da Shopee é o do anúncio (pai); acha o SKU vendido em `pedido_itens` (filho) e abre o kit por `produto_kits` (a nota traz os componentes) — e `dadosDevolucao` leva só essas quantidades: vProd = quantidade × valor unitário da venda, desconto/frete/outras proporcionais, cada linha apontando para o nItem de origem; infCpl "Devolucao parcial da NF…". Item que não está na nota ou quantidade maior que a da nota = `revisar_itens` (a rotina marca `revisar`, nunca chuta). `devolucao_auto.itens_parcial` fica true. Regras de "inteiro" iguais às da nf-devolucao (itens cobrem, valor cobre, ou devolução sem itens = nota inteira). Ensaio `&teste=1&itens=SKU:QTD[,…]` simula o recorte: 2 de 5 unidades da NF 3/26 (PR) = R$ 19,34, autorizada na SEFAZ de testes (série 2 nº 18). **Sem caso real ainda** (nenhuma venda com nota do sistema teve reembolso); a tradução anúncio → kit → componentes só roda com reembolso de verdade. Limite: uma devolução por pedido — segundo reembolso do mesmo pedido responde `ja_existe`.
- **Tiny da SVL DESATIVADO (03/dez/2026, de propósito, decisão do dono: "essas rotinas devem ser feitas de maneira interna pelo sistema").** O Tiny SVL recusa ESCRITA com 403 "A conta está inativa" (gerar nota, criar devolução); a LEITURA ainda responde (pedidos, notas) — por isso os crons só de leitura 99 (devoluções), 170 (histórico de vendas) e 201 (importação das notas da SVL, que completa o espelho fiscal) seguem ligados enquanto funcionarem. Desligados: **158** (emitir devolução no Tiny SVL) e **181** (criar devolução histórica no Tiny SVL). **Devoluções da SVL = emissor do sistema:** `devolucao-auto` **v14** `processar` (cron 135) não vai mais ao Tiny — todo pedido da fila (`view_devolucao_auto_candidatos_svl`) vira `nota_do_sistema` e o `sistema` (cron 209, agora `max=4`) chama `nfe-emissor?modulo=devolucao`. O emissor acha a nota de venda: (1) do próprio emissor; (2) senão `vendaTinyDoPedido` no espelho fiscal (`fiscal_nfe` conta svl): chave já conhecida (`devolucao_auto.chave_venda`) ou candidatas por valor (`pedidos_tiny.valor_total`), UF e data (até +6 dias), **confirmadas pelo número do pedido dentro do XML** (o Tiny põe o pedido da Shopee na nota; sem ele não é a nota). Sem nota e com o espelho completo = `sem_nf_venda` (final; o espelho só conclui depois de listar os dias FECHADOS — `fiscal_nfe_dia.listado_em` depois do fim do dia; antes disso `aguardar_espelho`, nova tentativa em 6 h); nota de venda cancelada = `venda_nao_autorizada`; venda antes de 05/09/2026 (fora do espelho) = `revisar`. Anti-duplicata: devolução viva no Tiny (situação 4/6/7/8/9 — rascunho pendente 1, rejeitada 5, cancelada 3 não contam), devolução no espelho fiscal (`fin_nfe 4`, `ref_nfe`) e devolução do sistema com a mesma `ref_chave`. Série 27. Testado: prévia acha a nota e barra duplicata; devolução de nota do Tiny SVL autorizada no ambiente de testes (série 2 nº 31). 1ª leva (03/12): 86 linhas reabertas → 23 `sem_nf_venda` (cancelados sem nota, conferido com `notas_cancelados`), 45 `revisar` (vendas de jan–jun fora do espelho), 2 emitidas (nº 2/27 autorizada pela consulta; nº 3/27 com envio sem resposta, a rotina consulta a chave), as de 01–03/12 aguardando o espelho. **As 654 devoluções "pendentes" no Tiny SVL:** 577 são rascunhos de mar–mai sem pedido nem nota ligada; das ~76 de out–dez, 23 já têm outra devolução autorizada; nenhuma sai mais pelo Tiny (os rascunhos ficam lá, sem efeito). Emissão manual pelo app (`nfe-emissor?modulo=emitir`) NÃO pega a trava `auto_lock_nfe` sozinha: segurar à mão antes (03/12, pedidos 261202TPYXNWQ8 e 261202RQ79PAMK = NF 151 e 152/26, de antes do `auto_desde`).
- **Entrada de estoque da devolução (02/dez/2026, decisões do dono: na CONFERÊNCIA do pacote e SÓ venda com nota do sistema).** Ao salvar a conferência em Devoluções › Recebidas (`DevolucoesRecebidas.salvar` com conferir), a tela chama em segundo plano `estoque` **v5** `devolucao-entrada {devolucao_id, confirmar}` (login galpao/financeiro; sem confirmar = prévia). Só age se a venda (`nfe_emissao` pelo `order_sn`) tem nota do sistema E a saída já foi baixada no Tiny (`dados.estoque.estado = ok`); venda faturada pelo Tiny, saída ainda não baixada ou pedido cancelado antes da baixa (`pulado`) = não faz nada, em silêncio. Entram os itens com `estado = 'ok'` e `qtd_recebida > 0`: SKU que está na nota entra direto; kit recebido é aberto por `produto_kits` nos componentes da nota; o que não bate fica em `fora_da_nota`. Nunca entra mais do que saiu na nota. Lança entrada tipo E no Geral 604130012 (custo do cadastro; observação "Devolucao recebida <pedido> - NF n/série"). Controle em `nfe_emissao.dados.estoque.devolvido[]` ({sku, qtd, devolucao_id, em, por, ok, id_lancamento}; gravado ANTES do envio com ok nulo — sem resposta do Tiny não repete): salvar a conferência de novo só lança a diferença. Também grava `estoque_movimento` (origem `devolucao`) e `debug_fulfillment`. Quebrado/furado/faltando não entra. **Não testado com login** (nenhuma devolução de venda com nota do sistema foi conferida ainda). As devoluções das vendas faturadas pelo Tiny seguem como estavam (não se sabe se a nota de devolução do Tiny devolve o estoque sozinha).
- **Devolução pelo sistema no LUCRO REAL (ACZ) — pronta e testada, sem uso em produção (02/dez/2026, pedido do dono).** `dadosDevolucao` ganhou o ramo do regime normal (CRT ≠ 1): **copia da nota de venda** ICMS (CST, base, alíquota, valor e o `cBenef`), diferencial de alíquota e fundo de pobreza, IBS/CBS, e a base/alíquota/valor de PIS e COFINS; muda só CFOP (1202/2202), CST de PIS/COFINS = 50 (regra da devolução), IPI com base 0 (mesmo CST da venda), frete 9, pagamento 90 e a referência por item. No recorte parcial os impostos acompanham a proporção. A trava `regime_nao_suportado` saiu. **Ensaio com nota de venda do TINY:** `modulo=devolucao&chave_venda=<chave do espelho fiscal_nfe>&teste=1&numero=N[&enviar=1]` (só no ensaio; produção continua exigindo nota de venda do sistema). Comparado campo a campo com as devoluções reais do Tiny: 66405/20 (RJ, diferencial + fundo) e 66658/20 (SP tributada) = idênticas (fora infCpl e o grupo vol zerado); autorizada na SEFAZ de testes (ACZ série 26 nº 9). **ACHADO para o contador:** na areia de mandioca vendida dentro de SP (isenta, CST 40 + cBenef SP011230 desde 25/11), a devolução do TINY sai TRIBUTADA (66430/20: ICMS 18% = R$ 26,22 de crédito sobre uma venda que não pagou ICMS, e IBS/CBS com outra base); a do sistema espelha a venda (isenta). **Em produção nada muda ainda:** a ACZ não emite venda pelo sistema, então as devoluções dela seguem pelo Tiny (cron 196). Para a ACZ usar isto falta: venda da ACZ pelo emissor do sistema, OU decidir emitir pelo sistema a devolução de venda faturada no Tiny (série própria, parar o cron 196 para não duplicar) e a conferência de cancelamento dos canais dela (`LOJA_DO_CANAL` só tem a Shopee Bumi).
- **DEVOLUÇÃO DE COMPRA (saída ao fornecedor) — NO AR desde 16/dez/2026 (`nfe-emissor` v55, commit 9c5ec99; ramo juntado ao main) (11/dez/2026, pedido do dono: balança RG-FM5000 da Registron, NF 142668 da D.F.J. Automação).** Módulo novo **`devolucao-compra`** (POST `{chave, motivo, confirmar, por}`): espelha uma nota de COMPRA do espelho fiscal (`fiscal_nfe` + XML no `fiscal-xml`) — mesmos itens, valores e ICMS da compra (estorna o crédito), destinatário = o fornecedor (indIEDest 1), **refNFe no ide** (sem DFeReferenciado), tpNF 1, finNFe 4, indFinal 0, indPres 0, frete 1 (o fornecedor coleta), volume da compra, pagamento 90, autXML do emitente. Regra: `nfe_regra_operacao` "devolucao_compra" do emitente ou o padrão no código (natOp "Devolucao de compra para comercializacao", CFOP 5202/6202, PIS/COFINS CST 49 zerados, IPI CST 99 zerado, IBS/CBS copiado da compra ou calculado pelo `config.ibs`). **Só regime normal** (CRT 1 = recusa; a SVL não passa por aqui). Para (REVISAR_ITENS) se a compra tiver ICMS fora de 00/20/40/41/50 ou IPI destacado. `_shared/nfe-xml.ts` ganhou o **ICMS20** (base reduzida, `pRedBC`; `dadosDeXml` lê o pRedBC) e os totais passam a somar o CST 20 (nenhuma nota atual usa CST 20 — antes o montador recusava). Produção: só a chave de serviço com `confirmar`; uma devolução por compra (`nfe_emissao` operacao `devolucao_compra`, pedido_ref `compra-<chave>`, ref_chave = chave da compra), confere devolução já existente no espelho (fin_nfe 4 com a chave em ref_nfe), série `config.serie_devolucao_compra ?? serie_producao ?? serie` (ACZ = 26, nunca usada em produção; número `config.proximo_numero_producao ?? 1`); a rotina de incertas é só da SVL — nota da ACZ "incerto" se resolve pelo módulo `consultar`. **Ensaio** com chave própria (`DEVCOMPRA_TESTE_HASH`, vence 14/12/2026): `&teste=1&numero=N[&enviar=1][&xml=1]`, sempre ambiente de testes, nada gravado. Função temporária **`nfe-devcompra-teste`** (import do commit 8614621 do ramo) publicada para o teste na homologação — não é usada pela operação; apagar depois. Conferido: tipos (deno check) e XML montado localmente (ICMS20 pRedBC 51,11, base 7.089,05, ICMS 1.276,03, vNF 14.500,00). **1ª nota real (16/dez, OK do dono): ACZ série 26 nº 1, chave 35261237393638000140550260000000011555506310, protocolo 135265578215676, R$ 14.500,00** (devolução da NF 142668/1 da D.F.J., dosadora RG-FM5000 com defeito). Ensaio na homologação: nº 15 autorizada (a chave real da compra dá 267 lá, porque só existe em produção; o ensaio aceita `&ref_teste=<44>` para trocar a referência). A emissão real usou uma senha de uso único (`agente_segredos` nfe_devcompra_emitir, lida em `devCompraEmitirOk`), já apagada junto com a de ensaio: a próxima emissão precisa de nova linha ou da chave de serviço. CEP da ACZ corrigido no `nfe_emitente` para 07700025 (estava o da SVL; o Tiny ainda emite com o errado). Função temporária `nfe-devcompra-teste` virou stub 410 (apagar no painel). **Limites:** a aba Notas fiscais a mostra em Devoluções desde 16/12 (migração `view_fiscal_notas_devolucao_compra`); `fiscal_impostos` não a conta como faturamento, mas o estorno de ICMS (R$ 1.276,03) não entra na `fiscal_creditos`.
- **NOTAS RECEBIDAS PELA RECEITA, sem o Tiny (04/dez/2026, opção C do dono).** As notas emitidas CONTRA a ACZ e a SVL vêm direto do Ambiente Nacional (NFeDistribuicaoDFe, `www1.nfe.fazenda.gov.br`, SOAP 1.2, `distDFeInt` 1.01 com `distNSU`): só os últimos 90 dias; 138 = há documentos, 137 = nada novo, **656 = consumo indevido** (pedir com NSU menor que o último lido, ou antes de 1 h depois de 137/fila no fim) = bloqueio de 1 h; a resposta do 656 traz o `ultNSU` certo. O Tiny já tinha lido a fila da ACZ até o **NSU 662448** (pedir do 0 deu 656). Código: `_shared/nfe-dist.ts` (envelope, leitura do `docZip` gzip/base64, resNFe/procNFe/resEvento/procEventoNFe) + `nfe-emissor` `?modulo=recebidas[&empresa=acz|svl][&so=dist|ciencia][&forcar=1]` (commit ac76a09, deploy 49): lê a fila de cada empresa até a Receita pedir espera (estado em **`nfe_dist_estado`**: `ult_nsu`, `proxima_em`, `ciencia_auto`, `ativo`), grava **`nfe_recebidas`** (chave, emitente, valor, situação, `completo`, ciência) e registra a **ciência da operação** sozinha (evento 210210, cOrgao 91, `NFeRecepcaoEvento4` do Ambiente Nacional, até 20 por lote; 135/136/573 = ok; sem resposta = `incerto`, pode repetir porque a ciência repetida só volta 573; cancelada/denegada/não destinatária = `nao_cabe`). Depois da ciência a Receita manda o procNFe pela própria fila → `fiscal-xml/recebidas/AAAA-MM/<chave>.xml.gz`. Cancelamento (110111) marca `situacao = cancelada`; manifestação já feita por outro sistema (210200/210210/210220/210240) marca a ciência como ok. `view_nfe_recebidas` liga à `compras_nf_entrada` pela chave e marca `de_marketplace`. **Banco criado à noite:** SQL + desfazer em `docs/nfe-recebidas.sql` (guardado em `debug_fulfillment` id 4614, md5 d4626c8b…; ensaio desfeito ok em 0,2 s), executado pelo cron **214** `nfe-recebidas-criar` (04/dez 22h37 BRT, até 3 tentativas, aviso no Discord, se desagenda), que também libera os dois endereços na `nfe_sefaz_post` e agenda o cron `nfe-recebidas` (`4,14,…,54`, só chama a função se alguma fila está liberada ou há ciência pendente). Conferir no dia seguinte: `select * from nfe_dist_estado`; `select ciencia_estado, completo, count(*) from nfe_recebidas group by 1,2`. SVL começa no NSU 0 (se der 656, aprende o NSU e espera 1 h). **Tela (04/dez, opção A aprovada pelo dono; prévia em https://claude.ai/artifact/WK8JjQqoheMLTxkbtimTtC):** Compras › Notas de entrada (`NotasEntrada.tsx`) junta Tiny + Receita pela chave: colunas Origem (só na Receita · Tiny + Receita · só no Tiny) e Receita (ciência pendente → registrada → XML completo / erro), filtro de origem, cartões Pede ação, etapas na linha aberta, itens lidos do XML completo, DANFE/XML pelo `nfe-emissor ?modulo=arquivo&chave=` (agora também para o módulo galpao e buscando em `nfe_recebidas`). Nota só na Receita liga a uma ordem ou vira "não é compra" em `nfe_recebidas.ordem_tiny_id / nao_compra_em` (update só nessas colunas, política `tela_ligar`). Sem a tabela, a aba fica como antes. **Falta:** XML das notas anteriores a 90 dias (`consChNFe` por chave, com cuidado com o 656).
- **CRÉDITOS de ICMS e PIS/COFINS com saldo de um mês para o outro (07/dez/2026, pedido do dono com os recibos da EFD de out/2026 da ACZ) — NO AR desde 07/dez/2026 (migração `fiscal_creditos`, aplicada de dia a pedido do dono: "já aplique agora"; números conferidos iguais ao ensaio).** Recibos de out/26: ICMS débitos 55.476,98, créditos 31.305,24, a recolher 0, **saldo credor 82.371,46**; diferencial 11.308,18 + fundo 532,44; PIS apurado 2.370,52 e COFINS 10.918,74, a recolher 0, **saldo PIS 2.684,71 e COFINS 12.369,53**. SQL + desfazer em `docs/fiscal-creditos.sql` (ensaiado com tudo desfeito, 1,6 s): `fiscal_efd_declarado` (o que a contabilidade transmitiu por mês; o saldo declarado abre o mês seguinte), `fiscal_credito_fornecedor` (mercadoria/insumo dão crédito; ativo/consumo não), `fiscal_credito_nota` (exceção por nota), `fiscal_ncm_pis_cofins_zero` (vazia) e **`fiscal_creditos(p_empresa)`**: ICMS = débito das vendas − ICMS destacado das compras que dão crédito (CST 00/10/20/70/90) − devoluções; PIS 1,65% / COFINS 7,6% sobre o valor SEM o ICMS (débito e crédito; compra com CST de PIS 04–09 e bonificação não dão crédito); compra dá crédito se a nota ou o fornecedor tem ordem de compra, é matéria-prima da Produção ou foi marcado; o resto fica "a conferir", sem crédito. Tela: `src/components/fiscal/CreditosImpostos.tsx` dentro de `/fiscal-impostos` (só aparece quando a função existe; a conta antiga fica para os meses anteriores). **Conferência com out/26:** ICMS das vendas bate (55.512 × 55.477); crédito de ICMS das compras pela data da NOTA dá 21,7 mil × 31,3 mil declarados (a contabilidade usa a data de ENTRADA: 3 notas de 29–30/09, R$ 9,0 mil de ICMS, explicam quase tudo); **a base de PIS/COFINS da contabilidade foi R$ 143,7 mil para R$ 369,5 mil faturados**: ela tira o ICMS e trata parte dos produtos a zero (hipótese NÃO confirmada: mandioca NCM 1106.20, higiene 3302–3307/3401, 2309, 3808 fecham com diferença de R$ 108). O PIS/COFINS destacado nas nossas notas (9,25% sobre o valor cheio) é 2,6× o que a contabilidade apura. Novembro pela conta nova: ICMS a recolher 0, saldo credor 41.823,06; diferencial + fundo 12.035,56; PIS/COFINS 11.472,24 a recolher se nada for a zero, ou 0 com a mandioca a zero. A tela antiga mostrava ~R$ 52,7 mil. Não entram: crédito de máquina (parcelado), ICMS de fornecedor do Simples, frete, energia, aluguel. Tela não conferida com login. **Mesmo dia:** diferencial de alíquota e fundo de pobreza saem SEPARADOS (função devolve `difal` e `fcp`, `destino` = a soma; migração `fiscal_creditos_difal_fcp_separados`; out/26 pelo sistema 11.572,70 e 535,88 × declarado 11.308,18 e 532,44). **De onde vem a diferença de PIS/COFINS (pesquisa de 07/dez, vendas de out/26 por NCM, base sem ICMS R$ 314,0 mil × R$ 143,7 mil da contabilidade):** (1) o ICMS sai da base (R$ 55,4 mil); (2) mandioca NCM 1106.20 = R$ 114,5 mil a zero (Lei 10.925/2004 art. 1º V; os fornecedores Lotus, JAJU, Santa Lucia e Cat Hugs já vendem com CST 06); (3) mais R$ 55,9 mil a zero: capítulo 33 inteiro (3302 R$ 29,2 mil, 3306 R$ 11,5 mil, 3305 R$ 7,0 mil, 3307 R$ 1,8 mil), 2309 R$ 4,5 mil, 3808 R$ 1,1 mil, 3401, 1209, 3105, 3002: essa lista fecha com a contabilidade a R$ 108, mas é HIPÓTESE (não temos o arquivo da EFD). Pela lei conferida no Planalto: 33.06 (art. 1º XXVII da 10.925), 38.08, sementes e capítulo 31 são zero; 33.03 a 33.07 menos 33.06 são zero só na REVENDA (Lei 10.147/2000 art. 2º); **33.02 (educadores Xô Gatinho / Xixi Stop, R$ 29,2 mil/mês) e 2309 (petiscos) não aparecem em nenhuma das duas leis** e o fornecedor Petlook vende o 3302 tributado (CST 01): perguntar ao contador. Produto de marca própria feito por encomenda em 33.03–33.07 (Banho a Seco 15820, NCM 3305.10.00) cai na alíquota cheia do encomendante (Lei 10.833/2003 art. 25): também perguntar. Nov/26 a recolher de PIS+COFINS: nada a zero R$ 11.472,24; só mandioca, só o que a lei zera ou a lista da contabilidade = R$ 0 (saldo para dez de R$ 6,3 mil, R$ 7,5 mil e R$ 10,2 mil). Em nov a mandioca foi metade da base (R$ 214,0 mil de R$ 425,3 mil). **Lista ligada em 07/dez (OK do dono), só o que a lei zera:** `fiscal_ncm_pis_cofins_zero` = 110620, 3306, 3303, 3304, 3305, 3307, 34011190, 34012010, 3808, 1209, 31, 300230; 3302 e 2309 seguem tributados até o contador responder. Com ela, nov/26 = PIS/COFINS a recolher 0 (saldo para dez PIS 1.332,38 / COFINS 6.140,60) e total a recolher R$ 12.035,56 (só diferencial + fundo); dez parcial R$ 3.628,60. Incluir ou tirar NCM = linha na tabela (prefixo), sem mexer em função.
- **XMLs do Tiny:** a ACZ (conta ottz) já está importada de 05/08/2025 até hoje (143,7 mil notas em 01/dez, 99,9% com o XML no bucket `fiscal-xml`; ~85 com erro a retentar). Antes de ago/2025 o Tiny não devolve (limite do plano). **SVL ligada em 01/dez (pedido do dono):** `fiscal-nfe` **v2** (deploy 3) aceita `&conta=ottz|svl` — fila, dias listados e token por conta; nota que já é de outra conta (mesma chave nos dois Tinys) não muda de dona; `fiscal_nfe_dias_a_listar(piso, n, p_conta)` (migração `fiscal_nfe_por_conta`). O publicado é só um `import` do raw do GitHub no commit `ee03495` (o código entra no pacote no deploy; mudou a função = commit, push, trocar o hash e publicar). Cron **201** `fiscal-nfe-noite-svl` (`8,18,28,38,48,58 1-8 * * *` desde 10/dez/2026, era a cada 2 min, `piso=2022-06-01`, 30 XMLs por rodada ≈ até 7 mil por noite). 1ª rodada: 348 notas de 29/11–01/12 (~110–150 por dia); emitente das notas do Tiny SVL = **JUSSARA SEVILHA MARANGONI, CNPJ 46176256000155, série 1**. Acompanhar: `select conta, count(*), count(*) filter (where xml_em is not null), min(dia) from fiscal_nfe group by 1`. O `ref_nfe` das 1.061 devoluções de nov veio nulo no espelho (o leitor não está pegando a nota referenciada — conferir).
- **ESTOQUE CONTROLADO SÓ PELO SISTEMA (07/dez/2026, pedido do dono; teste pelo 16069 Areia Bumi Milho e Mandioca 4 kg).** Migração `estoque_controle_sistema` (aplicada de dia; SQL + rollback em `docs/estoque-controle-sistema.sql`). Para os SKUs de **`estoque_sistema_sku`** (ativo, `desde`), o saldo do galpão é o do livro `estoque_movimento`, só as linhas `origem like 'sis_%'` (todas `tiny_estado = 'nao_vai'`): `sis_inicial` B (partida) · `sis_producao` E (lote ENCERRADO, `qtd_boa_final`, custo real do lote; ref `lote:<id>:<sacos>`) · `sis_venda` S (venda que sai do galpão: Shopee/ML/TikTok, Full/FBA/Amazon fora, kit aberto por `produto_kits` — a mesma regra de `producao_estoque_acabado`; ref `p:<pedido>`/`t:<tiktok>`, em = data do pedido) · `sis_full` S (envio ao Full com status enviado, kit aberto; ref `f:<item>`) · `sis_manual` E/S/B (tela) · `sis_estorno` (o contrário, ref `m:<id original>` — o índice único impede estornar duas vezes). **`view_estoque_sistema_saldo`** = último B + E − S depois dele. **`estoque_sistema_sincronizar(p_sku?)`** (cron `estoque-sistema-sincronizar` `7-57/10`; a tela de fechamento do lote chama na hora; ~80 ms): grava produção, vendas e envios (idempotente) e ESTORNA sozinho lote reaberto/cancelado/com outra quantidade, pedido que saiu de `pedidos_validos` (só se o pedido ainda existe em `pedidos` — item sumido no meio do sync não estorna) e envio que deixou de estar enviado. RPCs (galpao/financeiro): `estoque_sistema_estornar(id, motivo)` (só E/S; balanço não se estorna), `estoque_sistema_lancar(sku, E|S|B, qtd, motivo)`; só `todos`: `estoque_sistema_ativar(sku, saldo, obs)` / `estoque_sistema_desativar(sku)`. **16069:** partida 0 em 05/12 17h27 (antes do 1º lote) + lote MILHOMD4-20261205-01 (133 sacos) = saldo 133; nenhuma venda do galpão desde então (o 16069 vende ~19/mês pelo Full e ~2 do galpão). O que havia antes do lote (o Tiny dizia 3.742) entra por contagem na tela. **`mv_estoque_valor` recriada:** o Geral dos SKUs controlados vem do sistema (`geral_fonte = 'sistema'`, situação pela regra própria, não a do agente de compras) → estoque a custo −R$ 66,8 mil (16069 de 3.875 × 17,84 para 133). **O Tiny não recebe nada desses SKUs:** o saldo de lá (3.875 no 16069) segue sendo o que o Tiny manda aos marketplaces e só desce com as vendas faturadas — se um dia zerar, o anúncio fica sem estoque (pendente: decidir se o sistema manda um balanço ao Tiny). A Produção esconde o "Lançar no Tiny" do lote de SKU controlado (mostra "+N no estoque do sistema"). Tela `/estoque`: aba **Pelo sistema**, saldo com "sistema · Tiny N", painel do produto com extrato e saldo linha a linha, **Estornar**, lançar entrada/saída/contagem, "Atualizar agora", "voltar ao Tiny" e "Controlar só pelo sistema…" (admin). Ficam de fora: vendas de canais só do Tiny (Nuvemshop, Temu, Shein), devolução que volta ao galpão (entra por lançamento manual) e mistura (`producao-tiny` também baixa o componente; nenhum SKU controlado tem mistura). Na mesma entrega: coluna **Valor em estoque** na aba Saldos (custo × saldo positivo do galpão + valor dos Fulls da `mv_estoque_valor`) e aba **Matéria-prima** (`view_producao_estoque` + big bags com saldo de `view_producao_big_bag`: valor da farinha pelo custo de cada bag, sacos/etiquetas pelo custo médio ou de referência, consumo 30 d e cobertura por `producao_consumo`, saldo negativo = entrada não registrada). Não conferida com login.

## 5.19 Notas de serviço tomadas e recarga mensal da Flash (07/dez/2026, pedido do dono)

- **O que são as "NFs da Flash":** notas de SERVIÇO da Prefeitura de São Paulo (NFS-e), enviadas por e-mail (`noreply@flashapp.com.br`, assunto "Flash | Sua NF nº N chegou!", XML anexo) a cada compra de créditos de benefícios. O serviço da Flash vem R$ 0,00 (ISS zero); o valor da nota é o repasse dos créditos. Não passam pelo Tiny nem pela Receita, por isso nunca apareceram em Notas de entrada. 20 notas de 29/09/2025 a 07/12/2026 = R$ 29.971,36; **só 8 tinham conta a pagar no Tiny; as outras 12 (R$ 17.510,84) não estavam no DRE**.
- **Banco** (migrações `nfse_tomadas` e `flash_recarga_mensal`, SQL + desfazer em `docs/nfse-tomadas-flash.sql`): **`nfse_tomadas`** (uma linha por nota: prestador, número, código de verificação, emissão, `competencia` = mês da emissão, `valor_total`, `valor_servicos`, `valor_repasse`, ISS, `detalhe` jsonb com `resumo` e `beneficios`, `link` da prefeitura, `categoria_dre`, `grupo_dre`, `fora_dre`, `conta_tiny_id`; RLS = módulo financeiro) e `view_nfse_tomadas` (coluna `dre`: `conta_tiny` · `nota` · `fora` · `cancelada`). `nfse_tomada_registrar(p jsonb, p_por)` grava/atualiza pelo par prestador + número; `nfse_tomadas_casar()` liga a nota à conta do Tiny do mesmo fornecedor (CNPJ ou grupo do DRE), mesmo valor e até 10 dias de distância, uma conta por nota, e solta a ligação se a conta sumir (cron `nfse-tomadas-casar` `23 8,16 * * *`).
- **DRE: nunca os dois.** `view_dre_despesas_detalhe_sistema` e `view_dre_despesas` ganharam UM ramo cada: nota normal, não `fora_dre` e **sem** `conta_tiny_id` entra como despesa (status `nota_servico`, descrição "Nota de serviço nº N · …", mês = emissão). Com conta no Tiny, quem conta é a conta. Com a tabela vazia o DRE ficou idêntico (md5 das 3 views); depois da carga só `Pessoal` mudou, nos 9 meses das 12 notas, somando R$ 17.510,84 (fotografia de antes em `_bkp_dre_flash_07dez`; definições antigas em `debug_fulfillment` modulo `nfse-tomadas-ddl`). As 5 grafias de "flash" do contas a pagar foram unidas no grupo **"Flash Benefícios"** (`dre_fornecedor_grupo`). Se alguém lançar no Tiny a conta de uma nota que já entrou pelo DRE, o cron liga as duas e a nota deixa de somar.
- **Tela:** Compras › **Notas de serviço** (`src/components/compras/ui/NotasServico.tsx`, leitor em `src/lib/nfse.ts`; só módulo financeiro/todos, porque são valores de pessoal): cartões, busca, período, linha que abre com o que foi comprado, link "Ver na prefeitura", categoria do DRE, "Tirar do DRE" e **"Adicionar nota (XML)"** (formato da Prefeitura de SP). Embaixo, o quadro **Recarga da Flash do mês**.
- **Recarga mensal:** `flash_recarga_regra` (por pessoa: bônus fixo, passagens por dia, tarifa — **os valores ficam só no banco**), `dias_sem_expediente` (recesso, feriado local, emenda), `flash_recarga` (mês × pessoa: dias úteis, `ajuste_dias`, transporte, total, estado calculado|feito). `dias_uteis_do_mes(mes)` = segunda a sexta fora `feriados_nacionais` e `dias_sem_expediente`. `flash_recarga_calcular(mes, gravar)` (linha "feito" não é recalculada), `flash_recarga_ajustar(id, dias, obs)`, `flash_recarga_marcar(mes, feito, por)`, `flash_regra_salvar(...)` (só `todos`). Cron **`flash-recarga-mensal`** (`7 11 1 * *` = dia 1 às 08h07 BRT) → `flash_recarga_rotina()`: calcula o mês corrente e avisa no Discord (#atualizações) **sem valores**. Conferência: a recarga de set/2026 (R$ 226,80 = 21 dias × 2 × R$ 5,40) bate com a regra.
- **O pedido na Flash NÃO é automático** (regra de segurança do agente: mover dinheiro ou comprar exige o "sim" do dono na conversa, a cada vez, e só pela página da própria Flash; nunca por rotina agendada nem por script). O sistema calcula e guarda; o dono faz o pedido e o PIX, ou pede ao Claude na conversa para preencher a página da Flash com os valores calculados.
- **Notas novas:** o banco não lê e-mail. Entram pela tarefa mensal local do Claude (`flash-notas-mensal`, lê o Gmail e chama `nfse_tomada_registrar`; só roda com o app aberto) ou pelo botão "Adicionar nota (XML)".
- **Pendente:** a recarga de dez/2026 foi paga em 07/12 (R$ 1.024,30, nota 6259513) e a conta do sistema dá R$ 1.164,70 (22 dias úteis): diferença de R$ 140,40 = 13 passagens-dia, motivo a confirmar com o dono (recesso? faltas?). XML das 20 notas antigas não foi guardado (ficou o link da prefeitura). Notas de serviço de outros prestadores e de outras prefeituras ainda não têm leitor. Tela não conferida com login.

## 5.23 Agente de Operação (vigia) — só detecta e organiza a fila (10/dez/2026, caminho A do dono)

Pedido do dono: agentes mais autônomos e organizados entre si (financeiro, ADS, compras), apontando o que não está funcionando (peso acima do limite, anúncio parando, ruptura). Caso que originou: a Mya 4 kg (15983) em ruptura desde 23/11 e o anúncio 46459997145 da Shopee Bumi seguia aberto com ~950 un por opção (o estoque dele não acompanha o Tiny). Decisões do dono: **começar só detectando; não alterar peso nem anúncio, só avisar**.
- **Banco** (SQL + desfazer em `docs/operacao-agente.sql` e `docs/operacao-agente-coordenador.sql`; aplicados por commit fixo: o banco baixa o arquivo do GitHub pelo `extensions.http_get`, confere o md5 e executa — serve para qualquer SQL grande): `operacao_saldo_fisico()` (saldo do galpão por produto físico e se dá para CONFIAR: estoque pelo sistema = sim; fabricado aqui (`producao_parametros`) = não, ninguém contou — `producao_estoque_contagem` está vazia; Tiny Geral = sim só com saldo ≥ 0 e leitura de até 60 h), `operacao_relatorio(dia)` (jsonb) e `operacao_gerar(dia)` (grava `relatorios_agentes`, agente `operacao`, categoria Coordenação). Cron **226** `operacao-gerar` `32 11 * * *` (08h32 BRT, antes do coordenador). Só service_role executa.
- **Detectores:** (1) `op:estoque:<sku físico>` anúncio Shopee aberto (hoje e no retrato de ontem) de produto com disponível ≤ 0, com kit aberto, pedidos de 3/7 dias, ordem de compra/rascunho e ADS dos anúncios; (2) `op:fechado:<loja>:<anúncio>` anúncio zerado há 2 dias com produto no galpão e venda em 14 dias; (3) `op:saldo:<sku>` saldo em que não dá para confiar com anúncio aberto e venda; (4) `op:peso:<sku>` pedidos de 7 dias acima do limite do envio e `op:peso_cadastro:<sku>` peso do cadastro ≠ peso do nome (alarme falso); (5) `op:parado:<mkt>:<anúncio>` alertas fortes do `ads_alertas_dia` (parou de vender, perdeu exposição, ADS parou).
- **Coordenador:** `coordenador_candidatas` lê `resumo.decisoes` da operação (até 12) e a decisão de COMPRA de um produto ganha a nota "ainda há N anúncio(s) aberto(s) vendendo este produto sem saldo". Definição de antes em `debug_fulfillment` (modulo `operacao-agente-ddl`). Painel Decisões do dia: rótulo "Operação" e atalhos (Anúncios › Estoque, Estoque, Separação).
- **1ª leitura (10/dez):** 15 produtos sem saldo com 19 anúncios abertos e 57 pedidos em 3 dias (14389 Great Pets milho, 15983 Mya, 10933 Xô Gatinho com 859 no galpão e 1.206 RESERVADAS — reserva a conferir); 40 pedidos acima do peso em 7 dias, **28 por peso errado do 16723** (4,01 kg no cadastro × 3 kg); 20 anúncios parando; 17 produtos vendendo com saldo não confiável (15984, 16746, 16581 fabricados sem contagem).
- **Achado:** `produto_peso_nome()` devolve SEMPRE nulo (usa `\b`, que no Postgres não é limite de palavra; o certo é `\y`). O peso "pelo nome" do `pedido_peso_envio` e do painel de devoluções nunca funcionou. NÃO corrigido (muda os números de Devoluções › Resultados); a operação usa `operacao_peso_nome()`.
- **Limites:** só Shopee na conferência de estoque; estoque do anúncio lido de madrugada × galpão de manhã; o pedido não guarda de qual anúncio saiu; o topo do coordenador ordena por R$ e os avisos da operação caem em "outras" (por isso a nota cruzada na compra). Próximas fases (não feitas): ações que o agente faz sozinho e regras aprovadas uma a uma (ex.: zerar anúncio sem saldo).

## 5.24 ADS estratégico, organizador dos agentes e relatórios em PDF (11/dez/2026, pedido do dono)

O dono quer agentes que pensem, não só somem números, e tudo filtrado por um organizador. Os dois são tarefas agendadas LOCAIS do Claude (só rodam com este PC e o app do Claude abertos; com eles fechados, vale a conta fixa do banco, como antes):
- **`agente-ads-estrategico`** (08h05): lê a base automática do ADS (07h50), `ads_metas_situacao()`, alertas, `ads_cobertura_sku`, `ads_margem_anuncio`, Amazon (`amazon_ads_campanha_diario`), `coord_estrategias` e as decisões de tendências/operação; decide onde escalar, cortar, mudar verba e testar; regrava a linha de hoje do agente `ads` com `resumo.origem = 'agente'` (o automático não passa por cima), `resumo.estrategia = {leitura, decisoes[]}` no formato do coordenador (`chave ads:estr:…`, `o_que`, `detalhe`, `tom`, `valor`, `sku`, `opcoes[{letra,titulo,texto}]`, `ref`) e um corpo_html completo. Mantém `metas` e `sugestoes` (o coordenador lê). Nunca mexe em campanha.
- **`agente-organizador-decisoes`** (08h50, depois do `coordenador_gerar` das 08h45): junta por produto/assunto, tira repetição e contradição, separa Agora (≤ 7) / Esta semana (≤ 12) / Acompanhar, grava em `agente_decisoes` (`no_topo`, `posicao`, e `faixa`/`grupo`/`porque`/`org_em`) e a pauta em `relatorios_agentes` agente `coordenador` (`resumo.organizador`, origem 'agente'); gera um PDF por relatório (`scripts/relatorios-pdf.mjs`, Chrome headless com perfil próprio; HTML de cada relatório em arquivo) em `relatorios-pdf/diario/AAAA-MM-DD/` e manda UM e-mail por dia ao dono com os PDFs (marca `.enviado`). Discord só no canal privado `decisoes` (secret `DISCORD_WEBHOOK_DECISOES`, ainda NÃO cadastrado: sem ele não manda, porque os outros canais a equipe vê; o Renan não tem `discord_user_id`).
- **Banco (`docs/organizador-agentes.sql`)**, agendado para 11/dez 22h37 pelo cron 229 `organizador-agentes-criar` (baixa o arquivo do commit 2124c17, confere md5 2ba0914d…, executa, avisa no Discord e se desagenda): colunas `agente_decisoes.faixa/grupo/porque/org_em`; `coordenador_candidatas` lê também `ads.resumo.estrategia.decisoes` (até 6; definição de antes em `debug_fulfillment` modulo `organizador-ddl`); tabela **`agente_pedidos_claude`** (fila da mão dupla: a tela insere, o Claude responde; RLS `tem_modulo('todos')`; nada que mexa em marketplace/Tiny/dinheiro sai pela fila, volta como caminho para o dono confirmar no app). Ensaiado em transação desfeita (39 candidatas, função trocada, 4 colunas). Conferir: `select to_regclass('public.agente_pedidos_claude')`.
- **Tela `/decisoes`** (menu Visão › Decisões, só módulo `todos`; forma "A · Lista" escolhida pelo dono entre 3 propostas em https://claude.ai/artifact/NjET8DpSHifCFSjQsAFXJJ): `src/components/decisoes/ListaDecisoes.tsx`, visual `.gz-ui`. Lê `decisoes_lista()` (= `coordenador_painel()` + `abertas` com todas as colunas + `resumo.organizador`; sem ela, cai no `coordenador_painel`). Uma linha por GRUPO (`grupo` do organizador, senão assunto fin:caixa / fin:conciliacao, senão 1º SKU): foto, título (organizador → nome do produto → o_que), o que está acontecendo, agentes, em jogo (o maior valor do grupo), prazo; abrir mostra cada sinal por agente, o porquê e a recomendação do organizador, caminhos A/B/C selecionáveis e atalhos. Decidir = `decisao_aprovar` na principal (com o caminho) e as outras do grupo aprovadas para "renan" (sem tarefa nem aviso); Agora não = `decisao_recusar` em todas; É de propósito (ADS); Pedir ao Claude = insert em `agente_pedidos_claude`. Abas Agora · Esta semana (+ "Só acompanhar") · Com o Claude · Em andamento (+ estratégias) · Decididas. O painel antigo em /relatorios segue no ar. Não conferida com login.
- **`claude-fila-decisoes`** (tarefa local, :12 e :42 das 7h às 20h): lê até 3 pedidos `fila`, marca `trabalhando`, analisa/prepara (pode gerar sugestão e rascunho de compra só no app; nunca marketplace, Tiny, nota, dinheiro, mensagem a terceiros, cron) e grava `resposta` + `pronto`. Fila vazia = termina na hora.

## 5.25 Agente de Abastecimento: compras, produção e Full numa conta só (20/dez/2026, pedido do dono)

Decisões do dono: o agente **prepara e espera o clique** (nada é pedido, produzido ou enviado sozinho); curva pela **receita de 90 dias**; estratégicos de partida = **tudo o que fabricamos**; mostra **no sistema** e manda **dois PDFs por e-mail**, um de Fulfillment e um de Compras. Proposta em https://claude.ai/artifact/V79mRyA2mB1fZsicRCszJS. SQL + desfazer em `docs/abastecimento.sql` (aplicado em 20/12 à noite, baixado do GitHub pelo commit).
- **A conta (por produto físico, kit aberto):** venda por dia × (cobertura da classe + prazo) − (galpão + Fulls + a caminho) = falta. Venda por dia = média de 30 dias; Estrela usa o maior entre 30 e 14 dias; produto em falta usa o maior entre 30 e 90 dias. Galpão = `operacao_saldo_fisico()`; fabricado sem contagem entra como 0 e a tela manda contar. Produto comprado vai para **Comprar** (por fornecedor da `view_cobertura_fornecedor`; curva C só entra junto de fornecedor que já tem A ou B para pedir); fabricado (`producao_parametros`) vai para **Produzir** (desconta ordem de produção aberta; confere farinha e embalagem da `view_producao_estoque`); **Enviar ao Full** = `view_reposicao_full` com a classe da conta e `cobre` (sim · parcial · nao · sem_contagem · ok). O que o Full pede e o galpão não tem aparece nas outras duas filas porque a conta é do sistema inteiro.
- **Classificação (`abast_classificar()`, 1× por dia):** `abast_classe` com `escopo = 'empresa'` (produto físico) e `escopo = shop_id` (anúncio do Full, venda que saiu do CD em 30 dias, selos herdados do produto). Curva A até 80% da receita, B até 95%, C o resto. **Estrela** = vendeu ≥ R$ 1.500 em 30 dias e cresceu ≥ 30%; **Em queda** = caiu ≥ 40%; **Estratégico** = fabricado, salvo `abast_estrategico` (linha com `estrategico = false` tira; `true` acrescenta um comprado). `abast_vendas_fisico()` = `vendas_por_sku` com o SKU da Amazon somado ao produto certo (`abast_sku_norm`: `_FBA`, `FBA-`, `sku_mapeamento`) e o kit que as vendas não abriram (fardo `FBA-15825`) aberto nos componentes. 20/12: A 23 produtos (80,5%), B 41, C 179.
- **Regras editáveis:** `abast_regra_classe` (cobertura do galpão 30/30/20 dias, contagem 7/30/90, excesso 90/120/120, aviso na_hora/diario/semanal) e `abast_config` (cortes, limites do selo, prazo padrão do fornecedor 15, prazo de produção 5). Só o administrador edita (por SQL ou futura tela).
- **Relatório:** `abast_gerar(p_classificar)` grava o retrato em `abast_relatorio_dia` (um por dia, 60 dias; ~150 kB; ~5 s com classificação, < 1 s sem) e a tela lê `abast_relatorio_atual()`. Crons `abast-gerar-manha` (`2 11 * * *` = 08h02 BRT, classifica) e `abast-gerar-dia` (`8 14,17,20 * * *`), os dois seguidos de `abast_avisos()`.
- **Avisos (`abast_avisos`, tabela `abast_aviso`):** só curva A, Estrela e Estratégico. Tipos: zerou no Full vendendo (canal `fulfilment`), galpão acaba antes do prazo do fornecedor (`compras`), fabricado no limite (`producao`). Uma mensagem por canal com o que é novo; fecha sozinho e só reavisa depois de 3 dias resolvido. A 1ª rodada (20/12) marcou os 38 que já existiam sem mandar. Sem `DISCORD_WEBHOOK_COMPRAS`/`_PRODUCAO` cadastrados, cai no canal geral.
- **Tela `/abastecimento`** (Operação › Abastecimento, módulo galpao; `src/routes/abastecimento.tsx`): números do topo, filtro por classe, busca e abas Enviar ao Full (por conta) · Comprar (por fornecedor) · Produzir · Contar · Classes (o administrador marca/tira Estratégico e reclassifica). Cada linha tem a foto do produto (`useFotos`, só dos SKUs da aba aberta; os PDFs seguem sem foto). Botões "PDF Fulfillment" e "PDF Compras". Só mostra; os links levam à Reposição, Compras, Produção e Tarefas.
- **PDFs e e-mail:** `src/components/abastecimento/abastecimentoPdf.ts` (tipos + HTML, sem imports) serve à tela e a `scripts/abastecimento-pdf.mjs` (`node --experimental-strip-types … <json | token:SENHA> <pasta>`; Chrome headless). O relatório é grande demais para a conversa da tarefa: ela pede `select abast_token_download()` (senha de uso único, 10 minutos, tabela `abast_download`) e o script baixa pela edge fn **`abastecimento-relatorio`** (sem senha válida = 403). Tarefa local **`agente-abastecimento`** (dias úteis, 08h20; só roda com o app do Claude aberto): gera os dois PDFs em `relatorios-pdf/abastecimento/AAAA-MM-DD/` e manda dois e-mails (Fulfillment e Compras) ao dono.
- **Contagem na linha, dias por produto e matéria-prima (21/dez/2026, pedido do dono):** na aba Produzir (e em Contar) o número do Galpão é clicável: digitar a contagem grava por `abast_contar_fabricado(sku, qtd, por)` — produto com estoque pelo sistema recebe um balanço no livro (`estoque_sistema_lancar`), os outros gravam `producao_estoque_contagem` (a mesma do botão Contar da Produção). Para a contagem valer, `operacao_saldo_fisico()` passou a tratar fabricado COM contagem como confiável (saldo = contagem + lotes − vendas do galpão − envios ao Full), lendo `producao_estoque_acabado_base()` — a conta do acabado sem a checagem de acesso, copiada pelo banco da definição antiga; `producao_estoque_acabado()` virou só a porta (confere o acesso e chama a interna). Produto comprado não se conta ali: o saldo é o do Tiny (link para Estoque). **Dias de estoque que queremos:** padrão 30 nas três curvas (a C era 20); clicar em "Queremos" grava `abast_cobertura` (tipo `produto` + SKU, ou `insumo` + id) por `abast_definir_cobertura(tipo, chave, dias, por)`; apagar o número volta ao padrão. **Aba Matéria-prima** (`payload.materia`): por farinha, saco e etiqueta — saldo (contagem da tela em `abast_insumo_contagem` + entradas depois − consumo depois; sem contagem = o registro da Produção), uso por dia (venda dos produtos que usam × consumo por saco), quanto dura, dias que queremos (padrão 30), falta comprar (dias + prazo padrão de 15; não desconta pedido de matéria-prima em aberto, só lista) e produtos que usam. Também sai no PDF de Compras. A contagem de matéria-prima vale só para o Abastecimento: as telas da Produção e o balanço seguem com o saldo pelo registro de entradas.
- **Não feito (próxima fase, "prepara"):** rascunho de pedido por fornecedor, ordem de produção sugerida e tarefa de contagem criados sozinhos toda manhã; classe na tela da Reposição e aba "O que comprar" em Compras; ligação com as Decisões (o coordenador ainda lê compras e operação à parte). Tela não conferida com login. Os relatórios antigos de compras continuam rodando.

## 5.26 E-mail marketing da loja Bumi — `/email-marketing` (28/dez/2026, pedido do dono)

- **Tela** `src/routes/email-marketing.tsx` (menu Operação, módulo `financeiro`, visual `.gz-ui`): lista de campanhas, editor com prévia (computador, celular, cliente sem nome), "Mandar teste para mim", duplicar, excluir e enviar. **Enviar é só para administrador** (`todos`) e mostra a lista de quem recebe antes de confirmar.
- **Edge fn `bumi-email` v3** (verify_jwt ON, fonte no repositório): monta o e-mail (`montar`), fala com o Resend e grava. As tabelas `bumi_email_campanhas` e `bumi_email_pedidos` não têm policy de propósito (`docs/bumi-email.sql`). Manutenção sem login só com pedido de uso único em `bumi_email_pedidos` (10 min), e esse caminho **nunca** envia a clientes.
- **Quem recebe:** só a `view_b2c_email_marketing`. Quem se descadastra no Resend ganha `email_descadastrado_em` quando a tela abre e antes de cada envio; ninguém é recadastrado pelo caminho contrário.
- **Envio dobrado:** `enviando_em` é gravado antes de chamar o Resend. Recusa clara (4xx) solta a campanha; sem resposta ela fica "Conferindo o envio" e o painel lê a situação real (`GET /broadcasts/{id}`). Nunca reenviar à mão uma campanha nessa situação.
- **Remetente** `oi@envios.bumipet.com.br` (domínio verificado no Resend; não confundir com o MX do Google em bumipet.com.br); respostas vão para o e-mail do dono. `RESEND_API_KEY` precisa de acesso total. Artes do topo no bucket público `bumi-email` (`tamojunto.png`, `miau.png`).
- **Automáticos (v3, 29/dez/2026, pedido do dono: boas-vindas do B2B):** linha de `bumi_email_campanhas` com `gatilho` (hoje só `b2b_cadastro`), ligada/desligada por administrador na tela (`ligado_em`). Cadastro NOVO em `catalogo_cadastros` → trigger põe em `bumi_email_fila` (uma vez por e-mail, só com o e-mail ligado; erro nunca derruba o cadastro) → cron `bumi-email-fila` (a cada 2 min, só com fila) chama `bumi-email?fila=1`. Até 6 tentativas em 20 h, no máximo 40 por hora, e respeita `b2b_clientes.email_descadastrado_em`. É resposta ao cadastro, não promoção: não tem link de descadastro nem usa a lista da loja. Não pôr preço nem condição no texto (mudam e o e-mail fica velho).
- **Cashback automático da 1ª compra (30/dez/2026, regras do dono; `docs/bumi-cashback.sql`):** 10% do pago em produtos, 30 dias, mínimo de R$ 49, cupom de um uso (`VOLTA` + 6). Vale para todos na 1ª compra, menos atacado e quem pediu para não receber. Cron `bumi-cashback` (10 em 10 min) → `bumi_cashback_rodar()`: pedido entregue, ou 10 dias após o pagamento → confere na loja se é a 1ª compra → cria o cupom → põe na `bumi_email_fila` com `campos` {valor, cupom, validade}, que a `bumi-email` v5 troca no texto. Tabela `bumi_cashback` guarda cada pedido; `estado = novo` com `motivo` = falhou e tenta de novo (até 8). Liga/desliga na tela.
- **Aberturas e cliques:** quadro no fim da tela (`modulo: atividade`) lê `last_event` no Resend e guarda o mais avançado em `situacao`. A abertura é só indício. Lojistas (`b2b_reativacao_contatos`): cron `bumi-lojistas-aberturas` → `bumi-email?lojistas=1` relê cada um a cada 3 h e guarda `abriu_em`/`clicou_em` (`docs/b2b-reativacao-aberturas.sql`).
- **Tom dos e-mails (29/dez/2026, decisão do dono, vale para B2B e B2C):** próximo, mas profissional. Sem gírias nem fala informal ("tamo junto", "a gente", "pra", "papo reto", "oba"); usar "nós/conosco", "para", "Olá", "Um abraço". Artes do topo: `cachorro` e `gato`, com o selo "Rotina descomplicada" (os nomes antigos `tamojunto`/`miau` são convertidos na função).
- `{nome}` não vale no assunto (o Resend não documenta). Sem nome vira "gente boa". Não prometer frete grátis acima de R$ 149 enquanto não houver a regra no painel da loja.

## 6. Edge Functions

| Função | Versão | Papel |
|---|---|---|
| `shopee-sync-ads` | v66 | Etiquetas (pregerar/imprimir), catálogo, ADS — ver seção 5.1. v66: `imprimir` usa a fila própria quando a impressora é nossa (§5.9) |
| `shopee-ship` | v2 | Confirmar envio na Shopee (`ship_order`) — ver seção 5.1 |
| `shopee-catalogo-itens` | v2 | Relê do catálogo Shopee **só os anúncios pedidos** (v2: `modulo=recentes` = anúncios novos/alterados nos últimos N dias que o espelho não tem; fonte em `supabase/functions/`) (≤30/chamada, `pendentes` = reenviar) e faz upsert no espelho com o MESMO mapeamento do `shopee-sync-ads?modulo=catalogo`. Só leitura na Shopee; JWT de usuário. Usado pelo "Atualizar da Shopee" da Minha Promoção — ver seção 5.9.1 |
| `shopee-flashsale` | v11 (deploy 24, 21/out — escrita com `confirmar=1` só com login de usuário ou service role; a chave pública só lê e faz prévia; exceção: a rodada do robô `programar&auto=1` sem `dia`, cron 87; o front `chamarFlashsale` manda a sessão) · v10 (deploy 23 — limite de 50 VARIAÇÕES por relâmpago, §5.9.1.1); antes: v9 (deploy 22; a descrição ao lado é da v3 — ver §5.9.1 para v8/v9) | Relâmpago da Loja: leitura (slots/criteria/list/sale/catalogo) + escrita gated `confirmar=1` (criar/add-items/ativar/remover-itens/excluir) + **`programar` = RECONCILIAÇÃO**: compara `flashsale_programacao` com o que JÁ existe no slot de amanhã na Shopee e adiciona só o que falta — completa blocos existentes e cria blocos novos de até `flashsale_config.max_itens_bloco` produtos (default 10, limite do Seller Center), ativando só os novos. **ARMADILHA:** `get_time_slot_id` ESCONDE slot que já tem sale — o timeslot do dia vem das sales existentes primeiro. Cron jobid 87 (21h UTC; `&auto=1` respeita `automacao_ativa`, default OFF). Guarda de preço: pula promo ≥ original ou < 50%. Tela `/flash-sale` (busca no espelho `shopee_anuncios`; MC% via RPC `flashsale_mc_base` = comissão/imposto efetivos 60d + CMV kit-aware; grant só authenticated) |
| `tiny-separacao` | v41 (deploy 48, 27/nov: `embalar-fila` — o app marca embalado na hora e o Tiny recebe depois, §5.5.0; fonte em `supabase/functions/tiny-separacao/`) · v33 | Sync da fila, tags de lote, embalar. `processar-abertos` confere o Tiny **ao vivo** e espelha na hora o que falta (fecha o gap de ~10 min do espelho); apos aprovar, marca `aprovada` no espelho (evita reprocesso/marcador duplicado) |
| `separacao-falta` | v6 (deploy 9) | Reportar falta de estoque: marcador "FALTA ESTOQUE" no Tiny + aviso no Discord (canal `estoque` = #estoque-pedido-sem-estoque) + **balanço 0 no depósito Geral do Tiny** (`zerar=1`, kit exige `sku_zerar`) + agenda a conferência da Shopee. `?separacao_id=` um pedido; `?tag=` lote; `?grupo=` linha da fila; `&preview=1` lê o saldo ao vivo sem aplicar nada; `?desfazer=1&sku=` "estoque voltou". Grava `separacao_tiny.falta_estoque_em/_por`. Ver §5.0.2. Separada da tiny-separacao de propósito |
| `separacao-excesso-peso` | v1 (deploy 3) | Excesso de peso: lê limite do envio, peso real e peso do anúncio (Shopee/ML), grava o reporte da bancada e corrige o peso do anúncio — ver §5.5.1.1 |
| `produtos-peso` | v2 | Peso real do produto (`dimensoes.pesoBruto` do Tiny) → `produtos.peso_bruto`. Base da divisão de separação por peso — ver §5.0.3. `?modulo=preencher` (cron jobid 113, `9,39`), `refresh`, `sku=X`, `&dry=1` |
| `estoque-conferir` | v1 | Fecha o ciclo da falta: lê o estoque **ao vivo** dos anúncios Shopee do SKU (`get_model_list` / `get_item_base_info`, duas lojas) e avisa no canal `estoque` se, depois do balanço 0 no Tiny, a Shopee ainda mostra estoque. `?modulo=conferir` (cron jobid 109, `4-59/5`), `&sku=X` força, `?modulo=estoque&sku=X` só leitura. Ver §5.0.2 |
| `shopee-sync` | v20 | Pedidos Shopee |
| `tiny-sync` | v44 | Pedidos Tiny |
| `tiny-sync-produtos` | v29 | Produtos/kits/estoque Tiny — ver seção 4 e 9. v28/v29: listagem retomável (ativos → inativos → excluídos), `sku_pai` das variações, 404 no detalhe = inativo — ver §5.11.9. Fonte: `docs/catalogo-espelho-tiny/tiny-sync-produtos-v29.ts` (não há cópia em `supabase/functions`). `verify_jwt` **false** |
| `amazon-sync-pedidos` | v19 | Pedidos Amazon (Orders API + OrderItems) — ver seção 9. Cron 33 (`dias=7`) só relê pedidos **criados** nos últimos 7 dias; **`modulo=pendentes`** (v19, cron 122 `29 11,23 * * *`) relê pelo ID (`AmazonOrderIds`, 50/chamada) os Pending mais velhos que 6 dias — antes ficavam presos para sempre (24/set: 94 presos desde jul → 44 enviados entraram no PI, 18 cancelados). Só grava status "enviado" junto com o preço |
| `amazon-sync-financas` | v11 | Finanças Amazon (taxas reais + módulo `estimar`) — ver seção 9 |
| `amazon-ads-oauth` | v1 | Conecta a **Amazon Ads API** (separada da SP-API; BR = região NA, consentimento em amazon.com, API advertising-api.amazon.com). `?help=1&conta=ottz\|svl` → link; state assinado (HMAC, 30 min); grava `oauth_tokens_amazon_ads` (só service_role) + `/v2/profiles` e o perfil BR. Secrets do dono: `AMAZON_ADS_CLIENT_ID/_SECRET` (security profile LwA próprio). verify_jwt OFF (redirect). Criada 02/out/2026 — aguardando o dono cadastrar o app |
| `ml-sync` | v21 | Pedidos ML (Orders API direto, `fonte='api'`) — ver seção 9 |
| `ml-promocoes` | v28 (deploy 34, 01/dez: frete de cada preço, §5.9.1) · v27 (deploy 30, 16/nov: sync pagina por `search_after` — o offset era ignorado e o app só via 50 candidatos por campanha; fila põe primeiro o que o espelho não tem; também lê campanhas que o ML não lista em /seller-promotions/users, ex. PROMO PET BF SD NOV-26; listas lidas com `arr()` porque 429 devolve objeto; cron 73 passou a `17 9,13,17`, antes de cada rodada do robô. O robô `modulo=auto` já estava LIGADO desde 16/out); deploy 31: sair de promoção (troca do robô e botão remover) manda `offer_id` — SMART recusava com "Offer id is required" · v26 (16/out: robô também troca e ajusta o preço; fonte em `supabase/functions/ml-promocoes/`) | Central de Promoções ML (`/promocoes-ml`). **v26 (16/out/2026, pedido do dono — "não estão sendo aplicadas"):** o robô funcionava, mas quase nada passava: 64 de 82 candidatas com MC < 15% no preço sugerido, 4 com MC boa barradas só por frete estimado (produto novo sem frete medido) e as trocas só pela tela. Agora: `exigir_frete_real = false` no banco; o `modulo=auto` faz (1) a entrada de sempre, (2) **troca** quando a nova dá MC ≥ regra e ganho ≥ `ganho_min_troca` — só se a promoção atual está EM ANDAMENTO (`ml_promocoes.status = 'started'`; não tira de campanha programada como a "11.11 da Black") e a nova NÃO é Relâmpago (dura horas; o anúncio ficaria sem promoção depois); recusa volta para a anterior (`trocarItem`, a mesma rotina do botão); (3) **preço dentro da faixa**: candidata sem co-financiamento/offer_id que não passa no sugerido entra no MENOR preço até `preco_max` que ainda dá MC ≥ regra (busca binária, comissão do `listing_prices` ao vivo, avaliação limitada a 9 s; `acao = 'auto-preco'`). Teto `max_por_rodada` vale para as três etapas juntas; o modo `simulacao` devolve `aplicaria`/`trocaria`/`trocas_puladas`/`ajustaria`. 1ª simulação: 4 entradas (16457 ×2, 16478 ×2) + 2 com preço ajustado (15508 R$ 33,26 × sugerido 32,73; 16012 R$ 56,16 × 53,31), todas na "11.11 da Black"; as 2 trocas do 15836 (Black → Relâmpago) puladas de propósito. **Regra de entrada automática (dono, 05/out):** `ml_promo_regra` (id=1: `modo` desligado/simulacao/ligado, `mc_min_pct` 0,15, `ganho_min_troca` R$0,50, `exigir_frete_real`, `max_por_rodada` 20) + **`view_ml_promo_decisao`** (fonte única: `auto` = MC%≥regra, melhor do anúncio, anúncio fora de promoção, frete real · `confirmar` · `trocar` = já está numa promoção e esta dá +R$0,50/un · `manter_atual` · `outra_melhor` · `sem_cmv`). Robô `modulo=auto` (cron **139** `35 10,14,18`; aceita chave pública porque só executa a regra do banco) avisa no Discord #atualizacoes; `modulo=trocar` (login) sai da atual e entra na melhor, volta se a nova recusar (Relâmpago ativo não sai). Começou em SIMULAÇÃO. **Escrita (aplicar/remover/item) exige JWT de usuário** (antes aceitava a chave pública). `aplicar` confere AO VIVO antes (`/seller-promotions/items/{mlb}`) e grava tudo em `ml_promocao_acoes` (resposta do ML). **Relâmpago exige `stock`** (faixa `stock.min..max`) e preço ≤ `max_discounted_price` (o sugerido pode passar). **Relâmpago só p/ anúncios com venda no ML em 30d** (dono, 05/out): `modulo=relampago` confere cada um ao vivo, 5 em paralelo, rodízio por `ml_relampago_verif`; cron **138** `25,28 10,14,18 * * *`; o sync (cron 73, 1×/dia) não lê mais as 1.200+ candidatas do Relâmpago. Sync marca campanha vencida `finished` e apaga os itens. Vendas 30d = RPC `ml_vendas_30d_sku` (~0,1 s) |
| `ml-sync-ads` | v8 (deploy 21; 19/out: `modulo=campanha-anuncios&campanha=` = produtos da campanha com métricas, ao vivo — a tela /ads-ml abre a campanha) · v7 (deploy 19; 19/out: `modulo=roas-alvo` — 1ª escrita no Mercado Ads, recusada com 401 "User does not have permission to write"; fonte agora em `supabase/functions/ml-sync-ads/`) · v6 | ADS ML: janela por campanha (`ml_ads_campanha`) + `modulo=diario` (série `ml_ads_diario` **e** `ml_ads_campanha_diario`; `&so_campanha=1` grava só a por campanha) + `modulo=anuncios` (por MLB/dia → `ml_ads_anuncio_diario`; ~1 s/dia, para em 20 s e devolve `parou_em`) + `sonda-ads`. Só leitura na API |
| `ml-sync-anuncios` | v4 | Catálogo ML (`ml_anuncios`): v4 grava também `preco` (cheio), `preco_original`, `estoque` — base do snapshot do Agente de ADS. Conta Ottz fixa |
| `ml-etiqueta` | v16 | Etiqueta ML (ZPL via PrintNode ou fila própria §5.9) + **upload de NF-e ao ML** quando o Tiny falha (`enviar-nf` manual; `varrer-nf` = cron jobid 96 a cada 10 min, backoff em `ml_nf_estado`). Endpoint certo: `POST /shipments/{sid}/invoice_data?siteId=MLB` com o **nfeProc puro** (o obter.xml da v2 do Tiny devolve envelope `<retorno><xml_nfe>` — mandar o envelope dá "Malformed XML"). Bloqueio v2 cod 6 aborta a rodada — ver seção 6.2 |
| `fulfillment-sync` | v5.1 (deploy 21, 21/out: CORS de volta — a v4 saiu sem nenhum cabeçalho CORS e o botão "Sincronizar" do Fulfillment dava "Failed to fetch" nos 4 módulos desde 14/out; o cron não sentia, §6.2) · v5 (deploy 20) | Estoque nos CDs. v5: o ML lê TODOS os estoques do Full a cada rodada (§5.9.4.2); v4: em trânsito da Amazon pelos envios (§5.9.4); fonte em `supabase/functions/fulfillment-sync/` |
| `compras-sync` | v3.5 (21/dez, a publicar à noite; fonte em `supabase/functions/compras-sync/`; no ar até lá a v3.4) | Ordens de compra (`sync`), NF de entrada (`nf`, com `?de=&ate=`) e `nf-detalhe` (detalha NF pendentes sem janela) — ver seção 5.7. Sync NÃO toca campos do app (ordem_tiny_id manual, ignorar, conciliado_*) |
| `tiny-sync-contas-pagar` | v2 | Espelho do contas a pagar + módulo `liquidacao` (data/valor da baixa) — ver seção 5.7. Token fixo `conta='ottz'` |
| `fulfillment-inbound` | v16 | **v16 (05/nov):** sem PrintNode — `imprimir` só ZPL, sempre pela fila própria; PDF é convertido no navegador (§5.9). **v15:** `imprimir` ZPL pela fila própria quando a impressora é nossa (§5.9). Lê o PDF de preparação do inbound (SKU/qtd/título, posicional via unpdf) — ver seção 9. **v14 (25/set):** SKU/título lidos SÓ na coluna de produto (à esquerda de "UNIDADES"); antes o "12" da coluna de quantidade colava em "SKU:" quando o ML quebrava o SKU de linha → SKU fantasma e TODAS as qtds deslocadas (soma fechava por acaso). `confere` agora exige nº de SKUs = "Produtos do envio: N" = nº de qtds. Regressão com 12 PDFs reais: 9 idênticos, 3 corrigidos |
| `nf-devolucao` | v3.27 (deploy 46, 26/nov: Ottz só Lucro Real — natureza "Devolução de Venda de Mercadoria - Lucro Real", trava `venda_simples`/`nao_acz`, reembolso aceito da Shopee Ottz, anti-duplicata pelo `fiscal_nfe`) · v3.26 (deploy 45, 24/nov: `criar` relê a nota criada e avisa `itens_divergem` quando o Tiny desmembrou o kit; v3.25: caminho direto `id_nota_venda+pedido_id` nas duas contas, `natureza` opcional) | Devoluções: `varrer-cancelados` (cron), `pendentes`, `emitir`, `criar` (SVL aceita reembolso aceito, itens parciais com kit aberto, anti-duplicata), `clonar`/`clonar-lote` — ver seções 5.2 e 5.2.3 |
| `devolucao-auto` | v14 (deploy 25, 03/dez: Tiny SVL desativado — `processar` não vai mais ao Tiny, toda a fila sai pelo emissor do sistema, §5.18) · v13 (deploy 22, 02/dez: `sistema` emite a devolução das vendas com nota do sistema pelo `nfe-emissor`, cron 209 — §5.18) · v12 (deploy 21, 02/dez: venda com nota do sistema fica em `nota_do_sistema` na fila, sem ir ao Tiny — §5.18) · v11 (deploy 15, 26/nov: Ottz religada pela `view_devolucao_auto_candidatos_ottz`, cron 196) · v10 (deploy 14, 24/nov: kit desmembrado → `revisar` sem emitir + `recriar-kit`; v9: `processar-historico&conta=ottz`; v8: `processar-historico`; fonte em `supabase/functions/devolucao-auto/`) | Motor da NF de devolução automática da SVL (e histórico da Ottz, travado): `espelhar`, `processar`, `processar-historico` (crons 135/181), **`emitir`** (cron 158), `varrer-historico`, `recriar-kit`, `status` — ver §5.2.3 |
| `shopee-devolucao-probe` | v28 (fonte em `supabase/functions/shopee-devolucao-probe/`) | Returns da Shopee: `sync`, `detalhar` (v26 `prazo_disputa`, v27/v28 `prazo_vendedor` + `volta_entregue_em`), `escrow`, `rastreio-ida`, `volta`, responder — ver §5.10. **Não apagar** (crons 124–126) |
| `etiquetas-saude` | v5 | **Quadro do dia e alerta de risco de cancelamento vão para o canal `atualizacoes`** (#atualizações-projeto, pedido do dono 16/set); token e pipeline degradado seguem em `erros`. Texto do risco = UMA linha por loja (tudo que já venceu ou cancela hoje somado). `resumo` / `discord` (quadro 2×/dia) / `verificar` (watchdog 20 min) / **`entrega-rapida`** (cron jobid 103, 12h10 BRT): lista pedidos Shopee **Entrega Rápida** ainda não entregues ao motorista com prazo hoje/vencido, via `view_entrega_rapida_pendentes` (status Shopee pré-envio E situação Tiny não enviada, janela 10 dias — o espelho da Shopee tem 1.204 fantasmas em PROCESSED de mai–jul). Silêncio se não há pendente; `&sempre=1` força |
| `discord-notify` | v2 | **Porta única** de saída para o Discord (webhooks em secret, um por canal) — ver seção 6.1 |
| `discord-avisos` | v2 | Cobra checklist não fechado, marcando a pessoa — ver seção 6.1 |
| `resumo-operacao` | v3 | Resumos de abertura/fechamento/fulfillment no Discord |
| `ml-agendados` | v1 | ML Ottz **na agência** (`xd_drop_off`/`drop_off`; Flex/Full fora) com **etiqueta programada** (envio `pending/buffered`, `lead_time.buffering.date` = data limite de despacho): no dia em que o ML libera (ou na data) → confere o pedido ao vivo no Tiny, **TAG + aprova**; depois NF (Tiny gera sozinho ou o app gera/emite; 656 = para) e rede de segurança do XML via `ml-nfe`. Controle em `ml_agendados_log`. Sem `confirmar=1` = simulação |
| `ml-nfe` | v4 | Envia o XML da NF-e (Tiny) ao ML quando o Tiny não manda os dados fiscais: `?modulo=pendentes` (quem o ML espera NF), `status&pack=`, `enviar&pack=` (dry) / `&confirmar=1`. Conta ML Ottz fixa (user 1107117809). **Só envia com envio em `invoice_pending`** — o Tiny manda os dados com ATRASO (23/set: 5 pedidos viraram `ready_to_print` minutos depois da NF), sem a trava duplicaria |
| `tiktok-oauth` | v1 | Callback **público** (verify_jwt off) da autorização do TikTok Shop → `oauth_tokens_tiktok` + `tiktok_lojas` (shop_cipher). `?help=1` mostra o link |
| `tiktok-refresh-token` | v1 | Renova o token TikTok (validade ~7d; renova se vence em <5d). Cron `tiktok-refresh-token` (jobid 115, `41 9 * * *`) |
| `impressao` | v1 | Impressão própria (fila `print_jobs` + agente Windows) — ver seção 5.9 |
| `tiktok-sync-pedidos` | v4 | Espelho TikTok (ACZ) em `tiktok_pedidos`/`tiktok_pedido_itens`/`tiktok_extratos`/`tiktok_extrato_transacoes`/`tiktok_devolucoes`/`tiktok_cancelamentos` — ver seção 5.8. Crons 117–121 |
| `tiktok-rastreio` | v1 | Rastreio J&T (999881…) dos pedidos TikTok → `tiktok_rastreios` (a bipagem de Devoluções casa por ele). Cron jobid 123 — ver §5.2.2 |
| `ml-sync-wallet` | v5 (deploy 27; 23/nov: pagamento FEITO pela conta deixa de entrar como recebimento, `&de=&ate=&conta=` — ver §5.14; fonte em `supabase/functions/ml-sync-wallet/`) | Carteira do Mercado Pago → `transacoes_carteira` (marketplace `mercadolivre`), todas as contas; crons 50 (`dias=7`, 2/2 h) e 85 (`dias=60`, diário) |
| `amazon-ads-sync` | v4 (deploy 7, 25/nov: + termos de busca `SP_TERMO` → `amazon_ads_termo_diario` e o módulo temporário `plano-25nov`) · v3 (deploy 6; fonte em `supabase/functions/amazon-ads-sync/`) | ADS da Amazon (Amazon Ads API): campanhas e gasto diário por campanha → `amazon_ads_campanha_diario` (crons `amazon-ads-*`) + `estrutura` (só leitura) + **`gestao`** (POST JSON, prévia → `confirmar` com sessão de usuário + módulo ads: editar orçamento/estado/lance e criar campanha SP por SKU) — ver §5.15 |
| `mp-extrato` | v1 | Extrato do Mercado Pago (relatório de Liberações) pedido e coletado todo dia: `pedir`, `coletar`, `status`; grava `mp_extrato` — ver §5.14 |
| `tiktok-afiliados` | v6 (deploy 14, 02/dez: `sync` (cron 210) e `amostra` (aprovar/recusar), texto dos envios gravado; publicada por commit fixo) · v5 (25/nov: mensagem e convite) | Afiliados do TikTok: leitura (criadores, conversas, amostras, convites, vendas de afiliado) e escrita com prévia + login com módulo ads — ver §5.11.15 |
| `tiktok-ads-oauth` | v1 (03/dez, publicada por commit fixo; verify_jwt OFF) | Conecta a conta de ANÚNCIOS do TikTok (TikTok API for Business / Marketing API, app "Bumi Pet Care Gestao", em análise desde 03/dez; perfil de desenvolvedor aprovado com contato@bumipet.com.br, alias da caixa do Renan no Google Workspace, domínio bumipet.com.br com MX do Google): `?help=1[&conta=ottz]` redireciona para `business-api.tiktok.com/portal/auth` (state HMAC, 30 min); a volta troca o `auth_code` em `/open_api/v1.3/oauth2/access_token/` (token não vence) e grava `oauth_tokens_tiktok_ads` (só service_role; `advertiser_ids` texto, ids passam de 2^53). Resposta em texto simples. Falta: secrets `TIKTOK_ADS_APP_ID`/`TIKTOK_ADS_SECRET` (quando o app for aprovado) e o sync de gasto. Não republicar sem conferir que o verify_jwt segue desligado |
| `shopee-chat` | v5 (deploy 13, 26/nov: `sugerir` = rascunho pela IA e `responder` = resposta numa conversa; v4 `conversas`/`mensagens` = leitura do chat; fonte em `supabase/functions/shopee-chat/`) | Chat com compradores Shopee: `probe`, envio em massa por TAG/pedidos (`preview`, `enviar&confirmar=1`, §2.1.4), leitura do chat e **atendimento com IA** (tela `/atendimento-shopee`, módulo devolucoes). `sugerir` lê as últimas 30 mensagens, os pedidos citados na conversa (cartão do pedido, `source_content.order_sn` ou número no texto; status/prazo ao vivo + rastreio do `pedidos_tiny` + devolução do `shopee_devolucoes`) e o produto de origem (`shopee_anuncios`) e pede à OpenAI (`OPENAI_API_KEY`, `MODELO_TEXTO_OPENAI` ou gpt-5.5) um JSON {resposta, precisa_humano, motivo}; regras: assina "Equipe Ottz"/"Equipe Bumi", só usa os dados, nunca promete reembolso/troca/desconto/cupom, nunca passa contato externo, problema com produto → orientar a abrir Devolução/Reembolso no app. `responder` (só usuário logado, `confirmar=1`) manda `send_message` e grava **`shopee_chat_respostas`** (texto, sugestão da IA, `editado`, ok, resposta crua, quem). Leitura e IA exigem login (chave pública = 401); ensaio do `sugerir` sem login com chave temporária até 27/nov 03:00 UTC. Armadilhas: `get_conversation_list` com `direction=latest` sem cursor devolve as conversas mais ANTIGAS (usar `older` + `next_timestamp_nano` = agora); ids passam de 2^53 (lidos como texto); a mensagem da loja vem com `from_id` = usuário dono da loja (522206345 na Ottz), não o shop_id. Em 26/nov já havia resposta a cliente da Ottz com `source: openapi` que não saiu do nosso sistema — outra ferramenta responde pelo chat (risco de resposta em dobro) |
| `ml-chat` | v1 (deploy 2, 26/nov) | Atendimento do Mercado Livre com IA, contas ottz/svl (token sempre da conta): `caixa` (perguntas sem resposta + pós-venda com não lidas, com produto e status do pedido), `conversa` (mensagens do pack + pedido/envio/rastreio ao vivo), `pergunta` (pergunta + anúncio + respostas anteriores), `sugerir` (GPT-5.5, mesmas regras da Shopee; pergunta = resposta PÚBLICA, sem dado pessoal, até 800 caracteres; pós-venda até 340) e `responder` (pergunta = `POST /answers`; pós-venda = `POST /messages/packs/{pack}/sellers/{seller}?tag=post_sale` {from, to, text}, máx. 350; só usuário logado + `confirmar=1`; grava **`atendimento_respostas`**). Leitura sempre `mark_as_read=false`. A lista de mensagens do pack vem da mais ANTIGA para a mais nova (a última = `offset=total-1`). Conversa de pedido cancelado vem `conversation_status.status=blocked` (`blocked_by_cancelled_order`) e não aceita mensagem. Em 26/nov: Ottz 35 perguntas sem resposta (desde abril) e 18 pós-venda não lidos; SVL 2 perguntas. Tom de voz da IA (as duas funções) vem de **`atendimento_config`** (chave `tom`; mudar o texto vale no próximo rascunho, sem publicar função) — 26/nov o dono pediu humano mas sem exagero: "Oi, tudo bem?", sem diminutivos em excesso, no máximo 1 emoji. Ensaio sem login (chave temporária) até 27/nov 03:00 UTC. **Tela: Central de Atendimento `/atendimento`** (26/nov, proposta aprovada pelo dono em https://claude.ai/artifact/5ZHj7f86s9RfSaieT9JuCL; `src/routes/atendimento.tsx`, módulo devolucoes; `/atendimento-shopee` redireciona): caixa única Shopee (2 lojas) + Mercado Livre (2 contas, perguntas e pós-venda) → conversa com a resposta da IA já escrita (a da próxima conversa é preparada em segundo plano) → contexto do pedido/anúncio. Ajustes que reescrevem pela IA (mais curta, mais simpática, pedir foto, pedir nº do pedido, informar prazo, orientação livre), contador de caracteres por marketplace, "Enviar e ir para a próxima", Ctrl+Enter e J/K, "Marcar como resolvida" (só some da fila neste navegador até chegar mensagem nova). KPIs: sem resposta, atrasadas (+12 h), respondidas hoje e % da IA usada sem mudar (7 dias, das tabelas de registro). Fora (2ª etapa): respostas prontas e histórico do cliente. Não conferida com login |
| `tiktok-promocoes` | v2 (deploy 3) | Promoções TikTok ACZ: `sync` (catálogo + promoções → espelho, cron 151), `sonda` e escrita com prévia/`confirmar=1` + JWT de usuário (`criar`, `editar`, `produtos`, `remover`, `encerrar`) — ver §5.9.1 |
| `amazon-promocoes` | v2 | Diagnóstico de permissões da SP-API (Promotions/Listings/Pricing) por conta. Só leitura — ver §5.9.1 |
| `amazon-inbound` | v15 (deploy 21; 30/out: confere se a Amazon fixou o transporte — SUCCESS com aviso FBA_INB_0208 deixava o plano "transporte confirmado" sem transporte, §5.9.4) · v14 (deploy 20; 27/out: prévia confere o anúncio de cada item — aprovação exigida pela Amazon bloqueia o plano, FDS avisa; a API de elegibilidade não serve no Brasil, §5.9.4) · v13 (deploy 19; 22/out: etiqueta da transportadora em pé nas etiquetas das caixas, `_shared/etiqueta-amazon.ts` + módulo `endireitar-etiquetas`, §5.9.4) · v12 (deploy 16; 22/out: folha de encaixotamento em PDF + `vincular` envios do Seller Central, também automático no cron 169) · v11 (deploy 14; 22/out: encaixotamento do envio — caixas e preparo — na tela do envio) · v10 (deploy 13; 21/out: DANFE em PDF do XML via `_shared/danfe.ts` + coleta reservada lida da Amazon) · v9 (deploy 12; 21/out: `nf-remessa` importa o XML da NF de remessa, cron 169) · v8.1 (deploy 11; prepDetails com vírgula) · v8 (deploy 10; 20/out: ACZ liberada + `modelos-importar`, §5.9.4) · v6 (deploy 7; 19/out: `envios-app` cria o envio na aba Envios com etiquetas); v5 (deploy 6: `transporte` e `confirmar-transporte` — destino confirmado pela API obriga o transporte pela API) | Envio ao FBA pela API (Fulfillment Inbound v2024-03-20) a partir da Reposição: `lista`, `previa`, `avancar`, `confirmar-destino`, `transporte`, `confirmar-transporte`, `envios-app`, `nf-remessa`, `vincular`, `cancelar`; JWT de usuário + módulo galpao; as duas contas — ver §5.9.4 |
| `fulfillment-tarefas` | v1 | Tarefas do galpão (§5.9.3): `avisar` (Discord), `ajuste-preview` (saldo do Geral ao vivo) e `ajuste-aplicar&confirmar=1` (balanço = contado). Exige JWT de usuário |
| `ia-anuncio` | v7 (deploy 12; 06/nov: `titulo-loja` = título da outra loja da Shopee com 1–2 palavras diferentes, §5.11.13.1); v5 (deploy 7; 20/out: termos reais de busca no texto, §5.11.13); v4 (deploy 6) | IA · Anúncios Fase 2: briefing, texto+preço, prompts de imagem, enfileirar imagens, foto de referência. JWT de usuário + módulo `ia`. Texto pela Anthropic ou, sem a chave dela, pela OpenAI; v4: várias fotos reais e instruções do produto obrigatórias — ver §5.11.1, §5.11.4 e §5.11.11.10 |
| `ia-imagem-worker` | v5 (deploy 6: capa limpa sem texto na hora de gerar); v4 (deploy 5; 18/out: arquivo novo por versão + "o que mudar?" no topo do prompt, §5.11.11.14); v3 (deploy 4) | Fila de imagens da IA (1 por chamada, encadeada; rede de segurança `ia_fila_vigiar` a cada 5 min); imagens de contexto também para a OpenAI; v3: fotos reais extras e instruções do produto sempre no prompt; `{"status": true}` = diagnóstico das chaves — ver §5.11.1, §5.11.3, §5.11.4 e §5.11.11.10 |
| `anuncio-publicar` | v19 (30/nov: Amazon — tipo de produto pelo título do anúncio, marca herdada do produto base, EAN da variação de 1 unidade, §5.11.12.5); v18 (28/nov: capa principal escolhida na conferência, §5.11.11.11); v17 (06/nov: título próprio da loja na Shopee, `memoria_calculo.titulos_loja`, §5.11.13.1); v14 (deploy 15; 20/out: palavras escondidas da Amazon e Modelo do ML pelos termos de busca, §5.11.13); v13 (deploy 14; 19/out: dados fiscais — NCM do Tiny, origem 0, papel e CEST — na criação Amazon, §5.11.12.3); v12 (deploy 13; 19/out: na Amazon, fora da Bumi a marca vai "Genérico" e a ficha nova sai sem o EAN do fabricante, §5.11.12.2); v11 (deploy 12; a Amazon também CRIA — oferta em ASIN existente ou ficha nova); v10 | Envia o anúncio da IA direto ao marketplace — Shopee e (v4) Mercado Livre; criar ou atualizar anúncio existente: `existentes`, `previa` (só lê), `enviar` com `confirmar: true`. v5: `destino {canal, empresa}` no corpo — o mesmo rascunho vai para qualquer loja; v6: ordem manual das fotos e fotos atuais por posição; v8: peso/medidas ignoram zero do cadastro (peso pelo sistema, embalagem padrão 40×30×15); v9: produto pai acha o anúncio Shopee pelos SKUs das variações (§5.11.11.10); v10: capa principal por loja (§5.11.11.11). JWT de usuário + módulo `ia` — ver §5.11.5, §5.11.7 e §5.11.11.3 |
| `anuncio-shopee-variacoes` | v9 (06/nov: `fotos-opcoes` = troca a foto das opções de anúncio que já tem variações); v8 (opção até 30 letras); v7 (16/out: `ler` e `ampliar` — opções novas em anúncio que já está no ar, §5.11.11.12); v6 (deploy 6; v6 = duas grades, cor × quantidade — §5.11.8; v4: peso e medidas por variação; `ativar` põe no ar depois das variações, com 1 nova tentativa; módulo `ativar`) | 2º passo do envio à Shopee: cria as opções (variações) num anúncio simples já criado — `init_tier_variation`. `previa`, `criar`. JWT de usuário + módulo `ia` — ver §5.11.11 |
| `tiny-produto-variacoes` | v10 (29/out: `kit-avulso` = kit tipo K sem pai, com a composição — §5.11.8) · v9 (deploy 12; 29/out: aceita produto com UMA variação só, pedido do dono) · v7 (deploy 10; 22/out: 429 do Tiny repetido e tratado como pendente, módulo `completar-kits` — §5.11.8) · v6 (deploy 9 — o 9 só acrescenta a rota temporária `inativar-16523`; várias bases e duas grades — cor × quantidade, módulo `grade` — §5.11.8; v5: `fotos-anuncio` manda as fotos do anúncio ao Tiny — §5.11.11.1) | Cria no Tiny, a partir de um produto simples, o produto com variações em que cada variação é kit do base (v3 cria, v2 transforma em kit). `sugerir` (SKUs livres conferidos ao vivo no Tiny), `previa`, `criar` (herda a foto principal do base e marca `criado_app_em`), `kit`, `foto`. JWT de usuário + módulo `ia` — ver §5.11.8 |
| `anuncio-tiktok` | v1 | Envio do anúncio da IA ao TikTok Shop da Ottz/ACZ: `previa` e `enviar` (criar como rascunho ou atualizar), mesmo contrato da `anuncio-publicar`. JWT de usuário + módulo `ia` — ver §5.11.14 |
| `shopee-destravar` | v2 | Rotina diária (cron 174): pedido Shopee faturado no Tiny e sem envio confirmado → confirma o envio (e manda o XML na Ottz quando falta a nota); aviso no Discord — ver §5.1.1 |
| `shopee-nf-dados` | v2 | Pedido Shopee faturado no Tiny e travado: lê a nota ao vivo no Tiny e manda o XML à Shopee (`upload_invoice_doc`) — ver §5.1.1 |
| `tiny-vendas-historico` | v1 (deploy 2) | Totais de vendas por dia × conta × canal × situação lidos da listagem do Tiny (out/2024 →), para o histórico do Dashboard. Só lê no Tiny. Crons 170/171 — ver §5.12 |
| `tiny-produto-importar` | v1 | Traz/atualiza no espelho `produtos` um produto do Tiny NA HORA (código exato → detalhe; kit, variações e pai junto). Só lê no Tiny. Sessão de usuário — ver §5.11.11.12 |
| `nfe-emissor` | v49 (04/dez, commit ac76a09: + `recebidas` = notas emitidas contra a empresa pela Receita e ciência automática, §5.18) | Emissor próprio de NF-e (venda, devolução, rotina da Shopee Bumi, área fiscal) — ver §5.18 |
| `abastecimento-relatorio` | v1 | Entrega o relatório do Agente de Abastecimento à tarefa local dos PDFs, só com senha de uso único do banco (`abast_token_download`) — ver §5.25 |
| `estoque` | v4 (deploy 5: extrato pelo livro `estoque_movimento`, com queda para as origens) | Baixa de estoque no Tiny das vendas com nota do sistema (`previa`, `baixar`, crons 206/207) e controle de estoque da tela `/estoque` (`lista`, `produto`, `lancar`, `manual`, `resolver`, `reabrir`, com login) — ver §5.18 |
| `producao-tiny` | v3 (28/out: + saída do componente da mistura, tofu 16080 no 16640) · v2 | Produção × Tiny: a entrada do produto acabado no depósito Geral ao encerrar o lote (matéria-prima fica no app), com prévia e registro em `producao_tiny_lanc`. JWT de usuário + `galpao` — ver §5.5.2 |
| `ml-preco` | v1 | Preço cheio do anúncio no Mercado Livre (conta Ottz): `previa` (margem com a comissão e o frete de cada preço) e `aplicar` (com confirmação). JWT de usuário + módulo `ads` — ver §5.9.1 |
| `ml-fiscal` | v1 | Dados fiscais do produto no Mercado Livre (NCM, origem, CEST por SKU): `previa` (só lê ML e Tiny) e `aplicar` (PUT/POST `/items/fiscal_information`, com confirmação). JWT de usuário + módulo `ia` — ver §5.11.13.3 |
| `ia-aproveitar` | v3 (02/dez: foto escolhida/subida/trazida entra aprovada; publicada por commit fixo) · v2 (18/out: `subir`, `no-ar`, `copiar-no-ar` — fotos à mão e de anúncio no ar, §5.11.11.13) | Aproveita texto e fotos já gerados, sem chamar IA: o mesmo produto em outro canal e a família de kit. `fontes`, `destinos`, `aplicar`, `aplicar-lote`. Só banco e Storage da gestão. JWT de usuário + módulo `ia` — ver §5.11.6 |
| `shopee-flashsale-probe` | v21 (= `shopee-ads-gestao` v5: + `palavras` / `palavras-sku`, sugestão de palavras com volume, §5.11.13); v19 (v4: + `historico-desempenho`) | Shopee Ads: meta de ROAS, orçamento, impulsionados e saldo ao vivo (`config`), alteração de meta/orçamento (`editar`, com login) e captura do histórico de configuração (`capturar`, crons 164/165) — ver §5.9.4.4 |
| `amazon-lwa-debug` | v23 (= `amazon-anuncio-sonda` v7; 30/out: `teste=inbound-cancelar` cancelou o plano FBA travado wfa487734b, rota só dele até 31/out 03:00 UTC) · v22 (= sonda v6; 27/out: `teste=medidas-aplicar` corrigiu as medidas da embalagem dos kits Tofu 16 kg 15180/15181 na ACZ para 50×40×30 cm, 16 kg — o 15181 estava com 40×20×15 e o plano FBA foi recusado com FBA_INB_0050; rota expira 28/out 03:00 UTC) · v20 (= sonda v4) | Sonda da Amazon (só leitura + VALIDATION_PREVIEW): anúncio por SKU, busca, ensaio de criar, v3 pesquisa pelo ASIN + ensaio de variação, v4 dados fiscais (`teste=fiscal`) — ver §5.11.12, §5.11.12.1 e §5.11.12.3 |
| `amazon-variacoes` | v2 (deploy 5; 22/out: `fiscal-previa`/`fiscal-aplicar` = só os dados fiscais de anúncio que já existe, §5.11.12.4) · v1 (deploy 3) | Família de variações na Amazon: `ler` (ASIN/SKU → família + kits do Tiny), `previa` (validador), `aplicar` (pôr anúncio solto na família, criar tamanho novo, criar pai). JWT de usuário + módulo `ia` — ver §5.11.12.1 |
| `ml-anuncio-sonda` | v5 | Diagnóstico só leitura + validador do ML: ensaia as chamadas do envio ao Mercado Livre para um SKU (`?conta=ottz\|svl&sku=`); v4/v5: `?teste=limite` (limite por compra — recusado pela API) — ver §5.11.5 |
| `anuncio-publicar-sonda` | v1 | Diagnóstico só leitura: o que cada marketplace exige para criar anúncio e se os apps têm acesso — ver §5.11.3 |
| `pesquisa-ml` | v3 (20/out: tendências também das categorias em que vendemos + `?modo=tendencias`, §5.11.13); v2 (19/out: grava `anuncio_proprio` × `participo_catalogo`) | Pesquisa de produtos ML: `descobrir_lideranca`, `diario`, `semanal` (top 20 por categoria + tendências do Pet Shop), só leitura no ML — ver §5.9.5. Crons 155–157 |
| `pesquisa-amz` | v3 | Pesquisa de produtos Amazon: `meus`, `descobrir`, `diario` (BSR), `brand_analytics`; só leitura na SP-API — ver §5.9.6. Crons 159–162 |
| `ml-devolucao-lookup` | v6 (deploy 11, 29/out: escritas `claim-mensagem` / `claim-reembolsar` / `claim-devolucao` / `claim-disputa` / `claim-review`, com sessão de usuário e `confirmar`, §5.10.1) · v5 (deploy 10, 29/out: `modulo=claims` / `claim` = espelho das reclamações em `ml_claims` + mensagens + motivos, cron 172 — §5.10.1; fonte agora em `supabase/functions/ml-devolucao-lookup/`) · v4 | Etiqueta de devolução do ML → pedido (`/shipments`) + indexador de devoluções por reclamação (cron 114) — ver §5.2.1 |
| `admin-usuarios` | v3 (deploy 20, 15/dez/2026: `criar` = login já confirmado + perfil + pessoa da equipe; `senha` = define a senha nova; `listar`/`salvar` com a pessoa da equipe ligada em `equipe_membro_login`; fonte em `supabase/functions/admin-usuarios/`) | Tela **Usuários** (só administrador): listar logins, módulos, ativo, revogar, **Novo usuário** e **Trocar senha**. Login sem @ vira `<login>@ottzpet.com.br` (não precisa ser caixa de e-mail real; o login nasce confirmado). A senha só vai ao Auth do Supabase, nunca a tabela. Sem "esqueci minha senha": quem esquecer, o administrador define outra |

**Limite rígido: ~30 segundos por execução.** Toda função que processa lote
precisa de orçamento de tempo e parar com folga para gravar o que já fez. Isso
já causou falha silenciosa: a pré-geração de etiquetas batia 30s em *toda*
execução, retornava 200 e não gravava nada — a fila nunca andava.

---

## 6.2 CORS — o erro que faz o botão não fazer NADA

**Toda edge function chamada pelo front precisa responder o preflight com o
bloco CORS completo** — não basta o `Access-Control-Allow-Origin`:

```ts
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
```

Sem o **`Access-Control-Allow-Headers`** o navegador não recebe permissão para
enviar o cabeçalho `authorization` e **bloqueia a requisição real**: o `OPTIONS`
sai, o `GET` nunca. O sintoma na bancada é o pior possível — **o botão não faz
nada e nenhum erro aparece na tela** (o erro fica só no console do navegador).

Custou 3 dias de "o ML não imprime" (21→24/ago). A `ml-etiqueta` era a única
função do projeto fora do padrão. **Como diagnosticar:** nos logs, agrupe por
método — se só há `OPTIONS` e zero `GET`/`POST`, é CORS, não é lógica:

```sql
select log_attributes['request.method'], count(*) from logs
where source='function_edge_logs' and event_message like '%<funcao>%'
group by 1;
```

## 6.1 Discord — avisos e menções

**Porta única:** todo envio passa pela `discord-notify`. A URL do webhook é
**credencial** (quem tem, posta como se fosse o sistema) e mora só lá, em
secret — nunca no front, nunca no banco. Canais por secret:
`DISCORD_WEBHOOK_GERAL` (fallback), `_PEDIDOS`, `_FULFILMENT`, `_ERROS`,
`_ESTOQUE`, `_DEVOLUCOES`, `_COMPRAS`, `_ATUALIZACOES` (#atualizações-projeto:
relâmpago Shopee e avisos de "o sistema fez X"). Diagnóstico: `?modulo=status`
mostra quais estão configurados; `?modulo=teste&canal=X` manda uma mensagem
de prova.

**v3 (11/set/2026) — canal genérico:** qualquer `canal` vira o secret
`DISCORD_WEBHOOK_<CANAL em maiúsculas>`; sem o secret cai no GERAL (não
falha). **A porta exige JWT** (o deploy via MCP religa `verify_jwt`): TODO
chamador manda `Authorization: Bearer` — edge functions usam a service key,
funções do banco (`notificar_envio_fulfillment`, `fulfillment_atualizar_envio`)
e crons usam a chave publicável. Chamada sem header morre em 401 *silencioso*
("melhor-esforço") — o aviso simplesmente não chega. Já corrigidos:
`shopee-flashsale` v6, `separacao-falta` v5, as duas funções do banco.

**Como marcar alguém (duas pegadinhas que custam o aviso não chegar):**
1. O Discord **só notifica pelo ID numérico** — `<@583378141901357075>`.
   Escrever "@Nikolas" em texto **não marca ninguém**.
2. Menção **dentro de embed NÃO notifica**. Tem que ir no `content`.

Por isso a `discord-notify` **v2** aceita `marcar: [ids]` (vira `<@id>` no
`content`) e `conteudo` (texto livre fora do embed). O `allowed_mentions`
limita o alcance aos IDs pedidos — `@everyone`/`@here` nunca disparam por
acidente. Os IDs ficam em **`equipe_membros.discord_user_id`** (vazio = cita o
nome, sem marcar).

**Aviso de checklist (`discord-avisos`):** cobra quem não fechou a rotina.
`?turno=inicio|fim`, `&dry=1` (monta sem enviar), `&sempre=1` (posta mesmo com
tudo em dia). Lê `view_manual_pendentes_hoje`, que **espelha em SQL a regra de
completude do front** (`src/lib/manual.ts`): check → `concluido`; pergunta →
resposta E, se ela "abre" o campo, o detalhe preenchido (um "não" seco não
fecha o item). **Silêncio é bom:** sem pendência não posta nada — aviso diário
sem motivo vira ruído e a equipe para de ler.

**Crons (BRT = UTC−3):** `checklist-matinal-discord` `0 12 * * 1-5` (9h) e
`checklist-fim-discord` `30 20 * * 1-5` (17h30). O fim de semana é limitado
**no cron**, porque a maioria dos itens está com `dias = null` (roda todo dia).

**Lojas Shopee:** Ottz `shop_id 522186766` (partner 2034179) · SVL
`shop_id 759046323` (partner 2037384). Chaves em secrets separados.

**`marca_canal`** (grafia exata, usada em filtros): `"Shopee (Ottz Pet)"` e
`"Bumi Pet [Shopee]"` (ex-`"Sevilla Store [SHOPEE]"` — o Tiny RENOMEOU o canal
em 21/ago/2026; mesmo shop 759046323. Filtros por grafia exata devem aceitar as
DUAS: o rename derrubou o cron de TAGs por um dia inteiro até ser notado).

---

## 7. Performance — lições aprendidas

### Nunca meça view com `count(*)`
O planner **elimina joins agregados** em contagens. Uma view que respondia em
16ms no `count(*)` levava **40,2 segundos** para devolver 50 linhas reais.
Meça sempre selecionando as colunas de verdade.

### `LATERAL` em vez de subquery agregada global
`view_margem_pedido_v2` tinha um LEFT JOIN com CTE agregada sobre todos os
pedidos. Quando o PostgREST aplicava filtro seletivo, o planner estimava 1 linha,
escolhia Nested Loop e **recomputava a agregação de 22,6 mil pedidos uma vez por
pedido filtrado** — 968 mil execuções da subquery de kit. Reescrito com
`LEFT JOIN LATERAL` parametrizado (`WHERE pi.pedido_id = p.id` dentro):
**40.252ms → 1ms**, com resultado validado ao centavo.

### `LATERAL` — caso 2: `view_tags_pedidos` (25/ago/2026)
Mesmo padrão: CTE `itens_agg` agregava TODOS os ~63 mil pedidos de
`pedido_itens_tiny` para juntar com meia dúzia de abertos — ~2s aquecida e
**statement timeout sob carga**, derrubando o `processar-abertos` (cron 5 min +
botão da Separação) com 500 intermitente. Reescrita com `CROSS JOIN LATERAL`
parametrizado: **2.026ms → 2,6ms**, baseline md5 idêntico (22 linhas). O JOIN
interno da versão antiga excluía pedido sem itens — o `ia.n_linhas > 0`
preserva isso.

### Agregação + filtro do PostgREST = materialize
`view_kpi_pedidos_dia` como view comum calculava tudo em 59ms, mas ao receber
filtro de data o plano degradava e estourava o timeout (erro 500). Virou
MATERIALIZED VIEW com índice único + cron de refresh: **1ms**.

### DRE materializado (10/set/2026) — "canceling statement due to statement timeout"
A aba do DRE quebrou com timeout: `view_dre_operacional` e
`view_dre_deducoes_marketplace` recalculavam a margem de ~40 mil pedidos
(LATERAL de CMV da `view_margem_pedido_v2`) a cada abertura — 1 a 3 s cada,
**seis consultas em paralelo**, limite de **8 s** do role `authenticated`.
Cura igual à do Dashboard: matview **`mv_dre_pedidos_mes`** (mês × empresa ×
canal × marketplace, só `cobertura_cmv='completo'`, somas cruas; o `round`
fica nas views → saída idêntica, md5 das 3 views validado igual ao baseline).
`view_dre_mensal` caiu de **1.004 ms para 88 ms**. Refresh junto com a kpi no
cron **62** (a cada 20 min). Se criar outra view de pedidos para o DRE, leia
daqui — nunca da `view_margem_pedido_v2` direto.

### Pane de 17/set/2026 (11:26–12:01 BRT) — banco sem folga de CPU
"Erro ao carregar pedidos: upstream request timeout" no Pedidos Integrados.
Por 20 min o banco não iniciou nem cron trivial (77 "job startup timeout", 47
conexões SSL resetadas, `pg_settings` em 12,9 s) e depois estourou de novo no
minuto cheio das 12:00. Não era tráfego (as requisições caíram) nem disco
(cache 99,99%; checkpoint de 270 s é o espalhamento normal de 5 min): é a
instância pequena (1 GB) saturada pela carga de fundo. Diagnóstico pelo
`pg_stat_statements` (total acumulado) + `query_logs` por minuto. Cortes feitos
em 18/set:
- **`refresh-margem-incremental` (cron 57): 19–24 s → 0,8 s.** O UPDATE lia a
  `view_cmv_pedido` inteira (48 mil itens, agregação de kits por item) para
  mexer em 5–8 pedidos. O planner NÃO empurra o filtro para dentro da view nem
  com `IN (subquery)` nem com `LATERAL` (medido: 24 s e 20 s) — a cura é
  repetir o corpo da agregação num CTE com `p.data_pedido >= now() - '2 days'`
  DENTRO. Se a `view_cmv_pedido` mudar, o CTE do cron 57 muda junto.
- **`fn_cmv_congelar_novos`: 16 s → 0,4 s.** Ganhou `p_dias`; sem argumento =
  7 dias (cron de 15 min); `fn_cmv_congelar_novos(null)` = varredura completa,
  no cron diário `cmv-congelar-completo` (03:40 UTC).
- **`view_anomalias` → `mv_anomalias`** (2–3 s por chamada, 409×/dia entre
  sidebar, Dashboard e `/anomalias`). Matview com índice único (tipo, chave,
  marketplace), refresh no cron 62 junto da KPI (20 min); o nome
  `view_anomalias` segue valendo. md5 idêntico antes/depois (378 linhas).
- **`view_sync_status`**: índices parciais para o `max()` de carteira e escrow
  (2,8 s → 8 ms); `pedidos_tiny.atualizado_em` fica SEM índice de propósito
  (muda em todo upsert e mataria os HOT updates). Rodapé do front passou de
  30 s para 2 min.
- **19/set — Dashboard "não carrega" (10:38 BRT):** sem pane no banco; o
  Dashboard dispara 12 consultas em paralelo e três levaram 500 (8 s) logo após
  um login. `view_canais_diario` (1,7 s, 2×) e `view_canais_sem_integracao`
  (2,8 s) viraram `mv_canais_diario` / `mv_canais_sem_integracao` (mesmo
  refresh do cron 62; nomes das views preservados; md5 idêntico). Os números
  por canal do Dashboard agora têm até 20 min de atraso, como a KPI.
- **`fn_cmv_congelar_novos`, 2ª correção (19/set):** a janela de 7 dias não
  bastou (seguia em 13 s): o planner empurrava `cmv_na_data(...) IS NOT NULL`
  para ANTES do anti-join e avaliava a função (~4 ms, kit-aware) nos ~2.600
  itens da janela. CTEs `MATERIALIZED` (anti-join primeiro, função só nos
  novos). Lição: função cara em CTE filtrada depois = cerca de otimização.
Se voltar a acontecer com esses cortes no ar, o próximo passo é subir a
instância (Micro → Small), não caçar consulta.

### Dashboard com blocos vazios (08–09/out/2026) — disputa de CPU, não consulta ruim
`canceling statement due to statement timeout` (limite 8 s do `authenticated`) em rajadas no MESMO
segundo: as 11 consultas do Dashboard saíam juntas e, somadas às rotinas de fundo, nenhuma
terminava. Isoladas eram rápidas (metas 175 ms, visão geral 0,2 s) — sob carga, 3–8 s.
Feito em 09/out (pedido do dono):
- **Front em levas** (`src/routes/index.tsx`): topo+canais primeiro (libera a tela), depois
  metas/ACOS/anomalias, vendas SKU/marca, produtos/Amazon. Não voltar ao `Promise.all` único.
- **CMV congelado só de madrugada:** cron **68** `cmv-congelar-novos` (15 min, ~6,5 s) DESLIGADO;
  vale o **112** `cmv-congelar-completo` (03:40 UTC). Sem risco: a `view_margem_pedido_v2` usa o
  custo ao vivo enquanto o item não está congelado, e o custo do Tiny só muda 1×/dia (05h BRT).
  Exceção: custo trocado no meio do dia (Puxar custo / formação de custo) congela os pedidos do
  dia com o custo novo.
- **Estoque do Tiny só de manhã:** cron **58** `tiny-estoque-reposicao` de `*/10` o dia todo
  (lia a `view_reposicao_skus_alvo`, 5,7 s, 144×/dia) para **`*/10 8-10 * * *`** (05h–07h50 BRT,
  18 rodadas × 35 = os 601 SKUs-alvo 1×/dia). O app não manda estoque aos marketplaces (o Tiny
  manda); quem lê `estoque_tiny` = reposição do Full, cobertura do agente de compras (cron 127,
  madrugada) e inventário (o ajuste relê ao vivo).
- **Pendente (DDL, noite):** índice parcial `pedidos_tiny (data_pedido desc) where valor_produtos
  is null` (busca do sync levava 3,7 s × centenas/dia, 11% do tempo do banco) e janela de 30 dias +
  índice em `pedidos_sem_escrow_componente` (percorria 32 mil pedidos para achar 6 de hoje, ~4 s).

### Ao mexer em view de cálculo, capture baseline antes
Rode os totais de um período conhecido **antes** da alteração e compare depois,
ao centavo. Foi assim que a reescrita da margem foi validada com segurança.

---

## 8. Armadilhas de ambiente

- **`net._http_response` e `cron.job_run_details` incham o banco.** Já estouraram
  o limite do plano (0,5 GB) sozinhas. Existe cron de limpeza; não desative.
- **A resposta do `net.http_post` nem sempre persiste.** Para validar se uma
  função rodou, confira o **efeito na tabela**, não a resposta HTTP.
- **`etiquetas_cache` cresce sem teto e já sozinha passou de 144 MB** (o ZPL é
  pesado). Em 21/ago o banco bateu **527 MB** (teto 500 MB) e o Supabase passou
  a limitar a performance. Limpeza feita mantendo só os **últimos 5 dias** (a
  janela do `pregerar`): 144 MB → 23 MB. Etiqueta fora do cache **não se perde**
  — o `imprimir` regenera sob demanda. **10/set/2026:** voltou a 117 MB (banco em
  659 MB); limpo de novo e criado o cron `limpar-etiquetas-cache` (jobid 102,
  03:30 UTC) que chama `limpar_etiquetas_cache(5)` — copia 5 dias, TRUNCATE,
  reinsere. O `limpar-logs` (jobid 47) passou a fazer **TRUNCATE** em
  `net._http_response` (o DELETE deixava 90 MB de espaço morto p/ 1 mil linhas).
- **06/out/2026: 517 MB → 490 MB.** MVs do Agente de ADS cortadas de 90 para
  60 dias (anúncio/campanha; tendência 9→5 semanas): 40,7 MB → 10,5 MB.
  **`print_jobs`** guardava o arquivo (ZPL/PDF base64) de todo job para sempre
  (26 MB): `limpar_print_jobs_conteudo(2)` esvazia `conteudo_b64` (NOT NULL →
  `''`) de `impresso`/`erro`/`cancelado` com mais de 2 dias, mantendo o
  histórico; cron **150 `limpar-print-jobs`** (`7 4 * * *`). É UPDATE (não
  dispara `trg_print_jobs_espelha`, que é só `OF estado`): o espaço não volta
  ao disco, mas é reaproveitado — a tabela para de crescer.
- **PDF não mora no banco.** `fulfillment_envio_docs` guardava 21 MB de PDF em
  base64 (12/set/2026); migrado para o Storage bucket **`fulfillment-docs`**
  (policy anon+authenticated, caminho `<envio_id>/<8 do id>-<nome>`), a linha
  virou metadado + `storage_path` (`conteudo_base64` fica NULL; o front ainda
  lê base64 se `storage_path` for nulo). Upload/abrir/imprimir/excluir passam
  por `subirDocStorage`/`baixarDocBytes`/`removerArquivosDoEnvio` em
  `fulfillment.tsx`. Anexo novo em tabela = mesma armadilha: use Storage.
- **`escrow_componentes.raw_json`** = a resposta inteira do
  `get_escrow_detail` da Shopee por pedido (itens, preços, promoções, taxas —
  ~2,5 kB cada), 90 MB dos ~500 MB. Nada lê a coluna (nenhuma view/função/
  cron); todos os valores usados já estão nas colunas tipadas. **Retenção de
  60 dias pela data do PEDIDO** (decisão do dono, 12/set): zerado para 16.702
  pedidos antigos (38 MB) via copia+TRUNCATE+reinsert; cron
  `limpar-escrow-raw` (03:45 UTC) zera quem completa 60 dias. Não usar
  `coletado_em` como critério — ele é renovado a cada recoleta. Campo novo da
  Shopee para pedido antigo tem de ser rebuscado na API.
- **Limpeza de 25/set/2026 — 517 MB → 424 MB:** (1) `ml_notificacoes` (log bruto dos
  webhooks do ML, SÓ escrita — nada lê) 33 MB → 3,7 MB com retenção de **7 dias**:
  função `limpar_ml_notificacoes(dias)` (copia+TRUNCATE+reinsert) + cron 131
  `limpar-ml-notificacoes` (03:52 UTC); (2) `escrow_componentes` compactada (espaço
  morto dos UPDATEs que zeram `raw_json`) 84 → 72 MB, sem perder linha, política de
  60 dias mantida; (3) **índices inchados** pelo apaga-e-reinsere dos syncs — só o
  `pedido_itens_pkey` tinha 27 MB para 9 MB de dados; REINDEX em `pedido_itens`
  (41 → 12 MB), `pedidos_tiny`, `pedido_itens_tiny`, `separacao_tiny`,
  `transacoes_carteira`, `pedidos` + cron 132 `reindex-semanal` (domingo 04:17 UTC,
  lock de < 1 s por tabela); (4) removido `idx_transacoes_carteira_shopee_tx_id`
  (cópia exata da chave única `transaction_id`). **NÃO remover**
  `pedido_itens_tiny_uniq` (0 usos, mas trata NULL com COALESCE — protege contra
  item duplicado que a chave `_uniq_key` deixa passar).
- **Compactação de 13/out/2026 — 530 MB → 444 MB, sem apagar dado.** As rotinas de limpeza
  rodavam todas (crons 47, 102, 107, 131, 132, 150), mas esvaziar coluna/linha não devolve o
  espaço ao disco. `CLUSTER tabela USING <pkey>` reescreve a tabela e os índices (preserva
  FKs, gatilhos e permissões; roda dentro de transação, ao contrário do VACUUM FULL), com
  `set lock_timeout = '4s'` antes para não enfileirar atrás de um cron. Medido:
  `print_jobs` 27,3 → 8,2 MB (3 s) · `escrow_componentes` 88,9 → 66,6 MB (**33 s de tabela
  travada** — o TOAST de 47 MB é lento; fazer à noite) · `transacoes_carteira` 29,9 → 21,7 MB
  (6 s) · `pedidos` 54,4 → 24,8 MB (6 s) · `cron.job_run_details` 15,9 → 8,7 MB (dona =
  supabase_admin, não aceita CLUSTER: copia + TRUNCATE + reinsere). Feito às 08h40 com o OK do
  dono ("pode fazer agora"); nenhum cron falhou. **Causa do inchaço de `pedidos`:** crons 43
  e 46 reescrevem ~37 mil pedidos toda noite para mudar ~4 — correção pronta em
  `docs/crons-43-46-so-o-que-mudou.sql` (IS DISTINCT FROM), **aplicada em 13/out de manhã** — conferir no registro dos jobs 43 e 46 que o UPDATE caiu de ~37 mil para poucas dezenas.
- **DELETE não devolve espaço; TRUNCATE devolve.** Para encolher tabela grande
  sem `VACUUM FULL`: copie o que fica para uma tabela auxiliar, `TRUNCATE` a
  original, reinsira e derrube a auxiliar — tudo numa transação (atômico, e
  preserva grants/PK, diferente de dropar e recriar). Foi assim com
  `etiquetas_cache` e `cron.job_run_details` (42 MB → 856 kB).
- **Função SQL chamada por VIEW que um CRON refresca precisa de
  `set search_path = public` e tabela schema-qualificada.** O pg_cron roda com
  search_path próprio: a `cmv_manual_vigente` sem isso derrubou o
  `refresh-kpi-pedidos-dia` ("relation cmv_manual does not exist") e o KPI do
  Pedidos Integrados congelou por ~30 min (27/ago) enquanto a lista seguia viva.
- **Queda de 01/out/2026 (19h10–21h BRT): app sem login, API 503 `PGRST002`.** A instância
  de 1 GB saturou (dia de muitas migrations de 2 sessões + backfill `ml-hist-tmp` a cada minuto +
  refresh das matviews) e o PostgREST não conseguia recarregar o schema cache (estoura o
  `statement_timeout` do role `authenticator`). Cada DDL dispara esse reload. Medido: 8–11 s com
  cache frio logo após restart, 1,4 s aquecido → **`authenticator` ficou com 30s** (era 8s).
  Cortes de cron em 02/out: 95 desligado, 113 → a cada 2 h (peso é lido 1× por SKU; só pega produto novo), 111 pausado, 104 → 2×/dia, 109 → 15 min,
  26 → 10 min, 62 → 30 min. **05/nov: o 95 `ml-prazo-despacho` foi religado** (`7-59/20`, ~5 s por rodada) — desligado, NENHUM pedido do ML ganhava prazo e a Separação mostrava o ML sem prazo; o acúmulo (603 pedidos) foi escoado à mão. O módulo só olha pedidos dos últimos 25 dias, do mais novo para o mais velho (o ML mantém PAID depois de enviado, então compete com tudo o que já saiu). Regra: **DDL/migrations e backfills fora do horário comercial**;
  diagnóstico: `query_logs` postgrest_logs "schema cache".
- **Queda de 05/nov/2026 (~17h–18h27 BRT): login não completava e tudo lento.** O site (Cloudflare) respondia normal; o banco travou: memória comprometida 1,6 GB numa instância de 1 GB ("SEVERE" no painel, swap alto), CPU ~90% em espera de disco, checkpoints levando 150–270 s, pool do PostgREST esgotado (`PGRST003`), crons com "job startup timeout" e o `/token` do Auth estourando (a sessão não renovava e as telas caíam para anon → "permission denied"). Nem o MCP conectava. Cura: **Restart project** no painel (Settings › General), ~5 min fora; voltou com 15 conexões e consultas rápidas. A causa exata não ficou provada (as estatísticas zeram no reinício); entre as consultas lentas de antes: a RPC do `shopee-rastreio` (cron 71, `*/30` = minuto cheio) em 12–20 s. Se repetir com frequência, o caminho é subir a instância (Micro → Small). **Depois (pedido do dono):** o 71 foi para `11,41` e as 13 rotinas de toda hora que caíam no minuto :00 (6, 8, 9, 10, 15, 25, 33, 51, 70, 86, 90, 96, 100) mudaram só de minuto, mesma frequência: 6 `5-59/10`, 8 `1-59/5`, 9 `4-59/5`, 10 `19` (renovação de token da Shopee estava no :00), 15 `5-59/15`, 25 `10-59/15`, 33 `14,44`, 51 `16-59/20`, 70 `22,52`, 86 `26,56`, 90 `7-59/10`, 96 `9-59/10`, 100 `13-59/20`. O pior minuto caiu de 14 rotinas de toda hora (31 com as de hora marcada) para 8, e o :00 ficou só com o 54 (`*/2`). Outros pesos vistos: o cron 62 (6 matviews, 21–38 s a cada 30 min) é o maior consumidor; o banco tem 616 MB para 224 MB de cache (`shared_buffers`), então muita leitura vai ao disco; `compras_nf_entrada.raw` das NFs ignoradas (retorno do Full) ocupa 9,7 MB sem uso.
- **2ª queda, 09/nov/2026 (17h41–18h26 BRT), o mesmo quadro:** sem gatilho visível nos registros (tráfego normal até 17h40; nada de DDL nem backfill), as rotinas passaram a dar "job startup timeout", conexões SSL caindo, consultas estourando e o REST/Auth sem responder (`curl` com a chave pública ficava 25 s esperando). O `get_project` dizia ACTIVE_HEALTHY e a página de status do Supabase "All Systems Operational" — **nenhum dos dois detecta isso**; o teste que vale é uma chamada REST com a chave pública (responder 401 rápido = vivo; 000 por tempo = travado). Não voltou sozinho em 45 min; o dono reiniciou pelo painel e voltou na hora (21 conexões, crons ok). Os tokens da Amazon (vida de 1 h) venceram durante a queda: renovar logo após o reinício rodando o comando do cron 32. **Duas quedas em 4 dias com as rotinas já espalhadas = falta folga na instância Micro: subir para Small é o próximo passo.**
- **Alerta "Table publicly accessible" do Supabase (20/out/2026):** 26 tabelas, 37 views/MVs e 14 funções security definer
  criadas depois do fechamento de 15/ago ainda davam acesso ao **anon** (a chave pública que vai no site) — várias migrações
  faziam `grant … to anon, authenticated` por hábito, e funções herdam EXECUTE de PUBLIC. Dava para ler e APAGAR compras,
  contas a pagar, CMV manual etc. sem login, e baixar boletos/NF dos buckets `contas-pagar-docs`/`fulfillment-docs`.
  Migração `seguranca_revogar_anon_20out`: revoke de tudo isso do anon, funções só `authenticated`/`service_role`, as
  duas políticas de storage só `authenticated`, e default privileges do postgres sem anon (funções e sequências). Conferido
  de fora: REST com a chave pública = 401. **Regra: nunca `grant … to anon`** — o app inteiro passa pelo login
  (`AuthGate`); edge function que lê com a chave pública repassa o JWT do usuário. O alerta do Supabase olha RLS desligado,
  não grants: ~110 tabelas seguem sem RLS (acesso = `authenticated`, app de uma empresa só) e ele vai continuar aparecendo
  até ligar RLS com política `to authenticated using (true)` nelas.
- **Disk IO enchendo (11/nov/2026):** desde 05/11, 12,4 GB de WAL + 5,8 GB de temporário em 6 dias. Metade era o
  `tiny-sync?modulo=pedidos&dias=5` (cron 6) regravando os ~2.600 pedidos dos últimos 5 dias INTEIROS a cada 10 min,
  sem checar mudança (~375 mil regravações/dia em `pedidos_tiny`, 108 mil linhas). O de 90 dias (cron 8) só trabalha
  de madrugada (só chama com `sync_state.ativo`), ~34 mil/noite. Feito (opção B do dono): cron 6 → `5,35 0,1,6,9-23`
  (30 em 30 min das 6h às 22h BRT + 03h05); cron 62 começa com `set work_mem = 32MB` (os refresh de
  `view_kpi_pedidos_dia`/`mv_dre_pedidos_mes` derramavam ~8–9 MB cada por rodada em disco com os 2 MB padrão — a 1ª
  rodada depois escreveu 0). Não pode ser 1×/dia: Separação, A enviar/Risco, aviso de Entrega Rápida, TAG+aprovação e
  devolução auto leem `pedidos_tiny`. Alerta `disco_io_relatorio()` (cron `disco-io-relatorio`, 22h07 de 11/nov,
  canal atualizacoes) compara antes × depois e se desagenda; baseline em `debug_fulfillment` modulo `disco-io`.
  Pendente: o sync pular pedido sem mudança (mexe na `tiny-sync`; 4 views leem `pedidos_tiny.atualizado_em`).
- **`VACUUM FULL` não roda no editor do Supabase** ("cannot run inside a
  transaction block"). `TRUNCATE` libera espaço na hora.

---

## 9. Estado do front (julho/2026)

**Resolvido:** a remontagem da árvore ao voltar para a aba do navegador (perdia
página da tabela, filtros e rolagem).

**Feito em 10/ago/2026 — Separação (impressora + identificadora) + backend do Monitoramento:**
- **Troca de impressora destravada:** o `imprimir` da `shopee-sync-ads` ignorava o
  `printer_id` do app quando `config_impressora.ativo=true`. Fix imediato:
  `config_impressora.ativo=false` (o app manda). Fix definitivo preparado (inverter
  prioridade na `resolverImpressora` — app manda, config = fallback) — deploy pendente.
- **Etiqueta identificadora** passou a sair também no fluxo **por SKU**
  (`imprimirPorSku`) — antes só saía no painel "Lotes do dia". Extraída para
  `imprimirIdentificadorApi` (módulo), reusada nos dois fluxos. Vai por
  `fulfillment-inbound?modulo=imprimir` (usa o `printer_id` do app; sem override).
- **Tela de Monitoramento de Lotes — backend PRONTO, front PENDENTE.** Ver
  `docs/tela-monitoramento-lotes.md` (lógica, contrato e prompt de design). Criados:
  coluna `tags_lote.finalizada_em`; views `view_monitoramento_lotes` (cards, com foto
  já no join) e `view_monitoramento_totais` (funil do dia); RPC
  `monitoramento_finalizar_tag(p_tag, p_desfazer)`. Escopo: Shopee single-SKU, hoje,
  Ottz+SVL juntas. "Finalizar TAG" é **só monitoramento** (não toca no Tiny). Falta
  montar a rota `/monitoramento` no front, ligada a essas views + RPC (refetch ~20s).

**Feito em 04/ago/2026 — coerência DRE × Pedidos Integrados × Dashboard + fix ML:**
- **Margem canônica = `recebido_estimado − CMV − imposto`** (view_margem_pedido_v2
  / Pedidos Integrados = escrow real). O DRE reconstruía de taxas e
  **superestimava ~R$13,6k/mês (jul)**; `view_dre_operacional` passou a usar
  `sum(margem)` e `comissoes_frete` virou resíduo (cascata fecha ao centavo).
  Baseline mai–ago validado. Rótulo "Comissões + Frete" → **"Deduções
  Marketplace"** em `dre.tsx`, com **drill-down por canal/componente** (views novas
  `view_dre_deducoes_marketplace`, `view_dre_ads_marketplace`) e **ADS por loja**
  (ML não integrado).
- **Dashboard:** `dashboard_visao_geral` **deixou de somar canais só-Tiny**
  (Temu/TikTok/ML-SVL) — topo agora bate com os cards (base pedidos_validos =
  Shopee+ML+Amazon). Esses canais aparecem numa seção separada **"Canais sem dados
  integrados"** (view `view_canais_sem_integracao`; só receita/pedidos, sem margem).
  PI segue só Shopee+ML por design (fica ~R$3k abaixo do Dashboard = Amazon).
- **`ml-sync` v21 — fix "itens sumindo":** a v20 deletava `pedido_itens` de TODO o
  lote e só reinseria `if (linhasItens>0)`; quando `/orders/search` vinha sem
  `order_items` (intermitente nos recentes), o pedido ficava com 0 itens até o
  próximo run (aparecia "0 itens/Cobertura Completa/Margem —" no PI). v21 deleta/
  repõe **só os pedidos que vieram com itens** (`idsComItens`). Sem backfill.

**PENDENTE — Amazon (captura + junção com Pedidos Integrados):**
- **Bug confirmado (doc SP-API + ao vivo):** a Amazon **não retorna `ItemPrice` em
  pedido `Pending`**; o `amazon-sync-pedidos` pega o pedido novo em Pending → grava
  `subtotal_produtos=0` e a **trava incremental** (`precisaItens = só se não tem
  itens`) nunca rebusca → receita/margem ficam **0 para sempre** (~146 pedidos,
  R$7,6k presos no `subtotal_bruto`). Efeito: `amazon-sync-financas?modulo=estimar`
  filtra `subtotal_produtos>0` e **pula** esses pedidos.
- **Fix a fazer:** em `amazon-sync-pedidos`, rebuscar itens/preço enquanto
  `subtotal_produtos` for null/0 (não só quando faltam itens) + backfill dos presos.
- **Depois:** juntar a Amazon ao Pedidos Integrados (hoje aba `/amazon` separada,
  fonte `view_amazon_dashboard`; PI = `view_margem_pedido_v2`, Shopee+ML). Atenção:
  economia Amazon é diferente (comissão + FBA + `origem_margem` real/estimado;
  status `Shipped` vs Pending/Canceled).

**Feito em 19/set/2026 — Dashboard: ADS, lucro pós ADS e ACOS mês a mês:**
- Dois cards novos no topo (**Gastos com ADS** e **Lucro pós ADS**), valor vindo
  da `dashboard_visao_geral` — ver §3. A grade dos hero KPIs passou a 3 colunas
  no xl (são 6 cards). O delta do card de ADS é **invertido** (gastar mais não
  é "verde"); `HeroKpiData.deltaInverso`.
- Painel **ACOS mês a mês** (`AcosMensalPanel`): ACOS do mês, meta do mês e as
  últimas 12 competências em barras, com a meta como traço POR BARRA — a meta
  muda de mês para mês (`metas` tipo 'acos': jul 5%, ago/set 6%), então uma
  linha única mentiria. Barra vermelha = estourou. Fonte:
  `view_metas_realizado` com `marketplace='todos'` (já trazia
  `acos_realizado`/`meta_acos`; a consulta do Dashboard só lia o mês atual e
  passou a ler a série — 32 linhas, 0,11 s). Medido: jul 7,04% × 5, ago 6,76% ×
  6, set 6,85% × 6 — estourou nos três.
- `rotuloMes` formata a competência SEM `new Date()`: a competência é data pura
  e o parse com fuso jogaria o mês para trás.
- **`/metas` (01/dez/2026):** a meta de margem de contribuição é em **%** (antes do ADS; a tela recusa 100 ou mais; nenhuma em R$
  chegou a ser salva) e a receita é campo de texto lido por `lerReais` ("800.000" = 800 mil; no campo numérico antigo virava
  R$ 800; formato duvidoso como "800,000" é recusado). **O Dashboard ainda não mostra a meta de margem:** a
  `view_metas_realizado.margem_pct_meta` ainda divide por meta em R$ e usa outra margem (out/26: 13,8% × 15,5% do cartão
  MC %). Para mostrar, comparar com a MC % da `dashboard_visao_geral`. Não conferida com login.

**Feito em 21/jul/2026:** limpeza do Dashboard (`src/routes/index.tsx`):
- Removida a query morta `view_receita_diaria_canal` (`limit(20000)`) e o código
  zumbi que ela alimentava (`diario`, `diarioVisivel`, `totais`, `ticketMedioAnt`,
  tipo `ReceitaDiaCanal`) — nada disso era renderizado; o gráfico
  `VendasMargemChart` consulta sozinho por `range`.
- Alerta ACOS deixou de somar `view_shopee_ads_anuncios` (`limit(20000)`) e passou
  a contar anúncios `classificacao_roas = 'ruim'` em `view_ads_resumo`. **Mudança
  de semântica:** janela agora é a da view (30 dias) e o critério é a
  classificação de ROAS, não "ACOS > 20% nos últimos 7 dias".
- Removido `limit(20000)` das duas queries de `view_canais_diario` (medido: 101
  linhas/30d, 204/90d — já agregada no servidor).

**Feito em 30/jul/2026 — Fulfillment › Envios (packing por PDF):**
- Nenhum marketplace (ML/Amazon/Shopee) expõe o **inbound pendente** por API para
  vendedor doméstico — testado: ML só dá estoque + operações (por SKU, pós-
  recebimento); Amazon `/fba/inbound` deu 403 (falta a role de Inbound no app
  SP-API). Contorno: o operador **sobe o PDF de "instruções de preparação"** do
  marketplace e o app vira um checklist de separação.
- Edge fn **`fulfillment-inbound`** (`modulo=parse-pdf`, body `{pdf_base64}`):
  lê o PDF com **unpdf** por **posição** (NÃO usar `extractText` antes de
  `getTextContent` — consome o documento e zera as coordenadas). Quantidade vem
  da coluna cujo header é **exatamente** "UNIDADES" (`/UNIDADES/i` casaria "Total
  de unidades:"). Aplica `fixEnc` (UTF-8 duplo) e casa SKU→`produtos` (título +
  foto). Validado com o PDF real #72900192 (15102×12 + 15984×125 = 137).
- Tabelas `fulfillment_envios` / `fulfillment_envio_itens` (RLS off, grant
  anon/authenticated). Sub-aba **Envios** em `/fulfillment`: novo envio (form +
  upload PDF → revisão editável → salvar) e **packing** visual (cards com foto,
  contador separado/planejado, progresso, "marcar enviado"; update otimista).
  Isso resolve o follow-up do "Montar envio" que não persistia.
- **Pendente:** reconciliar "recebido" (Amazon via role de Inbound; ML via
  operações por inventory_id). Parser hoje calibrado no layout do **ML**; validar
  com PDFs de Amazon/Shopee quando surgirem.

**Feito em 21/jul/2026 — aba Fulfillment nova (`/fulfillment`):**
- Duas sub-abas: **Inventário** (`estoque_fulfillment` por marketplace/CD) e
  **Reposição** (`view_reposicao_full` — estoque no CD, cobertura em dias,
  em trânsito, sugestão de envio, com qtd editável e montagem de envio).
- Miniaturas de produto via `produtos.foto_capa`, buscando só os SKUs visíveis
  (`.in()` em lotes ≤300, cache 30 min) — cobertura ~64%, fallback p/ ícone.
- Item no menu (grupo Principal, módulo `separacao`) + `ROTA_MODULO` em
  `usePerfil`. Estado (sub-aba/filtros) na URL.
- **Follow-up:** o botão "Montar envio" **NÃO persiste** — falta uma tabela de
  envios no banco (e, idealmente, inbound API de cada marketplace). Hoje só monta
  rascunho + copia TSV. Pipeline de backend já está pronto e agendado
  (`fulfillment-sync` cron: Amazon 2h, Shopee 2h, ML 30min).

**Feito em 24/jul/2026 — aba Devoluções (`/devolucoes`, Fase 1):** lê
`notas_cancelados` (lista de trabalho = `finalidade_nf='1' AND id_nota_fiscal
NOT NULL`) e deixa **marcar `precisa_devolucao`** por linha (checkbox, update
otimista). Mostra `devolucao_emitida` como selo. Multi-marketplace (não filtra
por canal); busca/filtro/paginação na URL. **Só leitura + marcação** — nada de
cálculo, emissão de NF ou chamar a `nf-devolucao` (roda por cron). Fases 2/3
(link p/ nota no Tiny, emissão) ficam para depois. Item no menu (módulo
`financeiro`).

**Feito em 24/jul/2026 — separação (`separacao.tsx`):** "marcar como embalado"
travava a UI por vários segundos. Causa: os handlers de embalar/imprimir faziam
`await qc.invalidateQueries(["separacao"])`, e o `await` segurava o estado
"embalando" (que desabilita os botões) enquanto a `view_separacao_priorizada`
(`limit 5000`) recarregava. Agora a invalidação roda em **segundo plano**
(`void`); o botão libera logo após a gravação no Tiny. O botão manual "Atualizar
fila" mantém o `await` (esperar é o esperado ali).

**Pendências conhecidas:**

1. `useAuth` é hook com estado local chamado em 4 lugares (`usePerfil`,
   `AuthGate`, `PerfilGate`, `AppShell`) → **4 subscriptions + 4 getSession
   ativos** (confirmado). Consolidar num `AuthProvider` (Context único). Mudança
   de risco alto (mexe em login) — fazer fora do horário de operação.
2. **Cards por canal do Dashboard ainda usam `view_canais_diario`** (agregada,
   ~101 linhas — não é o problema de "milhares de linhas"). Migrar para
   `view_kpi_pedidos_dia` **depende de uma nova view de ADS agregado por
   canal/empresa/dia** a ser criada no banco, porque `view_kpi_pedidos_dia` não
   tem coluna de ADS e o card mostra ADS / ACOS / "Margem após ADS" por canal.
   Os totais do topo já vêm de `dashboard_visao_geral` (RPC). Ao migrar, somar
   absolutos e recalcular percentuais (ver seção 4).
3. Estado do Dashboard ainda não está na URL (Pedidos Integrados já está — use
   como referência).
4. `view_anomalias` ainda vem com `limit(20000)` no Dashboard (inofensivo, 364
   linhas). O `count`/soma por tipo poderia ir para o servidor — opcional.
5. `separacao.tsx` e `mapeamento-skus.tsx` usam `limit(5000)` como teto de fila
   operacional — **não são agregação, deixe como estão**.
6. **"Puxar custo do Tiny" em Pedidos Integrados (FEITO em 21/jul/2026):**
   botão no drawer de detalhe (quando `cobertura_cmv != completo`) que chama
   `tiny-sync-produtos` (`modulo=detalhar`, `sku`) para re-detalhar cada SKU do
   pedido e repopular `produtos`/`produto_kits`; depois invalida as queries de
   margem. **Edge function `tiny-sync-produtos` foi para v12:** lê params por
   query OU body JSON, e `detalhar?sku=X` re-detalha um SKU ignorando o filtro
   `detalhe_atualizado_em IS NULL`.
   - **Causa raiz que motivou:** kits cuja composição foi cadastrada/alterada no
     Tiny DEPOIS do primeiro `detalhar` nunca eram revisitados (o cron só pega
     `detalhe_atualizado_em IS NULL`). Ex.: kit 14808 destravou **1.631 pedidos**.
   - **Limite:** se o Tiny **não tem** a composição do kit (array `kit` vazio),
     re-detalhar não resolve — tem que cadastrar a composição no Tiny. Havia 15
     kits sem composição; 4 resolvidos pelo re-detalhe, **11 seguem sem composição
     no próprio Tiny** (14077 14078 14081 14082 14083 14085 14088 14612 14613
     14614 14615) — correção é na origem (Tiny), não no app.

**Comparação dos cards do Dashboard (06/out/2026, pedido do dono):** o filtro **"Mês"** compara
com os **mesmos dias do mês anterior** (01–06/out → 01–06/set; corta no fim do mês mais curto) —
leitura mês contra mês, igual ao painel do Tiny/Olist. Antes comparava com os N dias imediatamente
antes (25–30/set) e mostrava +32% quando o mês-contra-mês era −29%. Hoje/Ontem/7/30 dias seguem com
o período imediatamente antes. Regra em `periodoAnterior()` (`src/routes/index.tsx`); cada card mostra
"vs 01–06/set". **09/out/2026 — regra ÚNICA em todas as telas (pedido do dono):** `periodoAnterior(preset, from, to)` em
`src/lib/dashboard/period.ts` (calendário puro em UTC — as funções de mês do date-fns usam o fuso do
navegador e deslocavam o fim do mês). Período que começa no dia 1 dentro de um mês ("Mês atual", "Mês
anterior" ou personalizado assim) compara MÊS A MÊS: parcial = mesmos dias do mês anterior (corta no
mês mais curto), cheio = o mês cheio antes. Hoje/Ontem/7/30/90 dias = período logo antes. Usam: Dashboard
(via mapa de presets), **Vendas por produto** (`vendas_por_sku`/`vendas_por_marca` ganharam
`p_ant_inicio`/`p_ant_fim` opcionais — sem eles = regra antiga, md5 de set/26 idêntico) e **Pedidos
Integrados** (cards "vs 01–09/set"). Tendências fica com janelas móveis 7/30 d × as 7/30 anteriores (de
propósito). Exemplo do erro antigo: 15984 em 01–09/out aparecia 17 → 708 (+4.064%) contra 22–30/set;
mês a mês é 2.605 → 709.

**Menu lateral enxuto (14/out/2026, pedido do dono):** telas parecidas viraram ABAS de um item só
(`NavItem.abas` em `src/components/AppSidebar.tsx`): Separação (Fila · Monitoramento · Histórico),
Pedidos Shopee a enviar (A enviar · Risco de cancelamento), Equipe (Manual de Operação · Registro de
horas), Produtos (Catálogo · Margem · Mapeamento SKUs), ADS (Shopee · Mercado Livre · Saúde ML),
Carteira (Carteira · Saldos MKT) e Configuração da IA (Prompts · Contextos). Cada aba continua sendo
a rota de antes (filtros na URL, links antigos valem); a barra de abas é desenhada UMA vez no shell
(`AbasDaTela` no `__root`), não nas telas. `localizarRota()` acha item/aba pela url mais longa que
casa. Grupos nascem fechados (abre o da tela atual) e **Favoritos** (estrela no item) ficam numa
seção fixa no topo — os dois em `localStorage` (`menu.gruposAbertos`, `menu.favoritos`), por
navegador. Tela nova que for aba de outra: só acrescentar em `abas`.
**Menu em BARRA NO TOPO (02/dez/2026, decisão do dono entre 3 propostas — https://claude.ai/artifact/749uxiDtqXpqs6CJoAUS3J):** o menu lateral saiu; `MenuTopo` (mesmo arquivo `AppSidebar.tsx`, montado no `__root`) = linha escura com os módulos (nome curto em `NavGroup.curto`: Visão, Operação, Canais, Finanças, IA, Admin; cada um abre um quadro com as telas e as abas, por clique ou ao passar o mouse), busca de telas (Ctrl+K, sem acento, telas e abas) e tema/Sair; linha clara com onde a pessoa está + **Acesso rápido** = os favoritos (`menu.favoritos`, estrela no quadro). No celular os módulos viram um botão "Menu" com tudo. Permissões, contador de anomalias, ordem salva (`menu.ordem`, agora só lida) e `AbasDaTela` iguais; o modo de arrastar a ordem saiu. **Regra: o topo mede a própria altura e publica `--topo` no `<html>` (108 px com os dois níveis); o que gruda abaixo dele usa `top: var(--topo, 69px)`, nunca um número fixo** (trocados em OrdemNova, DesempenhoPeriodo, Cabecalho e Packing do Fulfillment, TelaAnuncio e o kit de Promoções). **Três menus à escolha (02/dez, pedidos do dono):** o botão de painéis no cabeçalho (`EscolhaMenu` no `__root`) troca entre **Menu no topo** (padrão), **Trilho com painel** (`src/components/MenuTrilho.tsx`, a opção A das propostas: trilho escuro de 84 px com Buscar, Favoritos e os módulos; o painel de 296 px mostra as telas com o nome inteiro e as abas como sub-itens; o alfinete FIXA o painel e empurra o conteúdo, `localStorage menu.trilho.fixo`; solto, fecha ao trocar de tela; no celular sempre flutua) e o **menu lateral antigo** (`src/components/MenuLateral.tsx`, com o cabeçalho antigo, recolher, organizar a ordem e favoritos). A escolha fica em `localStorage menu.estilo` (`topo` | `trilho` | `lateral`), por navegador. Os três usam os mesmos favoritos, ordem, permissões e contador de anomalias (`useAnomaliasAltas` em `AppSidebar.tsx`); só o escolhido é desenhado, sem consulta nova ao banco. No trilho e no lateral é o cabeçalho que publica o `--topo` (69 px).

**Padrões a manter:**
- `QueryClient` no nível de módulo, com `refetchOnWindowFocus: false`,
  `refetchOnMount: false`, `staleTime` 5 min.
- Paginação, filtros e período na URL (`useSearchParams`) — sobrevive a
  remontagem.
- Em `onAuthStateChange`, reagir só quando o `user.id` muda. `TOKEN_REFRESHED` e
  `INITIAL_SESSION` disparam ao voltar para a aba e não são troca de usuário.

---

## 9.0.0 Sessão: inatividade e usuário logado (28/dez/2026)

- **Desconexão por inatividade:** 2 horas parado durante o dia, 1 hora fora do expediente (18h às 7h, São Paulo) (decisão do dono, 28/dez; antes só à noite). No `/monitor`, que fica ligado sem ninguém mexer, só a regra da noite. Regra pura em `src/lib/inatividade.ts` (teste: `node --experimental-strip-types scripts/teste-inatividade.mjs`), aplicada por `useLogoutInatividade`. A última atividade fica no navegador, por usuário (`localStorage sessao.ultimaAtividade.<id>`): vale entre abas e sobrevive a fechar o navegador ou o computador dormir (antes o contador zerava e a pessoa seguia logada por dias). Confere ANTES de contar o 1º movimento como atividade. Sai só neste navegador (`signOutLocal`; o `signOut` comum derruba em todos os computadores). Login só com o módulo `tv` não é desconectado; sem o perfil lido, a regra espera. A tela de login explica quando a queda foi por inatividade.
- **Usuário logado:** `src/components/UsuarioLogado.tsx` no topo dos três menus (nome, inicial colorida, "Administrador"), com "Sair ou trocar de usuário". O /monitor não mostra. **Foto:** "Colocar foto" no mesmo menu (`src/lib/avatar.ts`): quadrado de 160 px no bucket `fulfillment-docs`, pasta `avatares/<id>/`, com o caminho em `user_metadata.avatar_path` do login (sem tabela nova; nunca guardar a imagem no metadata, porque ele vai dentro do token em toda chamada) e cópia no navegador. A tela Usuários mostra a de todos (`AvatarDe` em `src/components/AvatarUsuario.tsx`, pelo arquivo mais novo da pasta de cada um).

## 9.0.1 Visual "Gestão Ottz" — estrutura do Tiny (28/nov/2026, aprovado pelo dono)

Design system em https://claude.ai/artifact/GFNpewLUpxEmXJa2dmngoP (fonte local na pasta scratchpad da sessão; a página
ainda não foi preenchida) e prévia do Painel em https://claude.ai/artifact/GRc5rC5drmxVyPfE8egrPj. Estrutura tirada do
Tiny/Olist ERP (lista densa direto no fundo, trilha + título + ações, busca grande, filtros em pílula, abas com contagem,
rodapé com páginas e totais); cores e marca nossas. Aplicado em **Dashboard** e **Pedidos Integrados** com TODOS os dados
de antes (pedido do dono: "os dados devem ser todos mantidos"). Escopo CSS **`.gz-ui`** (fim de `src/styles.css`, junto de
`.pm-ui`): fonte **Plus Jakarta Sans** (Google Fonts, link no `__root`), borda de controle 3:1, classes `gz-crumbs`,
`gz-title`, `gz-h2`, `gz-btn`, `gz-chip` (`data-on`), `gz-search`, `gz-tabs`/`gz-tab` (`data-on`), `gz-kpis`/`gz-kpi`,
`gz-table`, `gz-status`, `gz-pager`, `gz-filtros` (deixa em pílula os botões do shadcn de dentro). Dashboard: seções planas
separadas por linha (sem cartão), números em faixa, canais em tabela, "Pede decisão" em lista. PI: abas por canal com a
contagem de pedidos (consulta própria `pi-abas-canal` na `view_kpi_pedidos_dia`, só com o filtro de empresa) que filtram o
canal; rodapé com páginas numeradas. Outras telas seguem no visual antigo até o dono pedir.

## 9.1 Site publicado — como saber se um recurso já está no ar

**Migração para Cloudflare própria (29/set/2026, em andamento):** o site também está
em **https://ottz-pet-app.ottzpet.workers.dev** (Worker `ottz-pet-app`, conta
Cloudflare do dono, subdomínio `ottzpet`). Deploy: `npm run build && npx wrangler
deploy --config .output/server/wrangler.json` (o build — nitro preset
`cloudflare-module` — gera o wrangler.json a partir do `wrangler.jsonc` da raiz).
Medido: HTML 0,07–0,14 s vs 0,56–0,90 s no Lovable (que gerava no servidor só o
spinner do login e injetava `/~flock.js` + selo). Removido o código de servidor da
era Lovable (callback Shopee `/api/public/shopee/callback`, `auth.functions`,
`sign.server`, `client.server`, 3 middlewares): nada usava — a autorização Shopee é
a edge fn `shopee-oauth` (Supabase). O site não precisa de segredo nenhum.
**Publicação automática (29/set):** Workers Builds ligado ao GitHub
(`renansevilha-lab/code-to-canvas-41`, branch `main`) — build `npm run build`,
deploy `npx wrangler deploy --config .output/server/wrangler.json`. **Push na main
= site publicado** (não existe mais "dar Publish"). Gerenciador = **npm**
(`bun.lockb`/`bunfig.toml` do Lovable removidos — lock do bun estava parado em
21/jul). Endereço definitivo decidido pelo dono: **ottz-pet-app.ottzpet.workers.dev**.
Pendente: avisar a equipe (login 1× + reescolher impressora) e desligar o Lovable.
**EMFILE na Cloudflare (05/nov/2026):** todo build falhava com um pacote diferente "não encontrado" (rou3, sonner, date-fns) — era `EMFILE: too many open files` (a máquina de build passou a ter limite menor de arquivos abertos). `vite.config.ts` limita o Rollup a 32 arquivos ao mesmo tempo (`maxParallelFileOps`); o `prebuild` (`scripts/completar-dependencias.mjs`, só no CI) mostra o limite e confere os pacotes. Log do build lido pela API do painel (`/api/v4/accounts/<conta>/builds/builds/<id>/logs`, com a sessão do dono no Chrome).
**Memória do build (16/nov/2026):** de 14h46 a 16h todos os builds da Cloudflare falharam (11 seguidos, inclusive commits vazios) com
`FATAL ERROR: Reached heap limit … JavaScript heap out of memory` no "rendering chunks" do pacote do SERVIDOR (2ª metade do `vite build`,
~3.700 módulos) — o app cresceu além do limite padrão do Node na máquina de build (~2 GB); localmente passa porque o PC tem mais memória.
Cura: o script `build` do `package.json` roda `node --max-old-space-size=6144 node_modules/vite/bin/vite.js build`. **Falha repetida de
build não é "intermitente": ler o registro antes de republicar** — painel da Cloudflare logado no Chrome,
`/api/v4/accounts/<conta>/builds/workers/<id do worker>/builds?per_page=5` (lista, com `build_uuid`) e `/builds/builds/<build_uuid>/logs`;
o `check-runs` do GitHub só aparece quando o build termina. Se voltar a estourar, o próximo passo é não empacotar as telas no servidor
(o site só gera o esqueleto do login no servidor).
**Push não garante publicado (18/out/2026):** o site ficou parado desde 16/10 sem ninguém ver — todos os builds de
18/10 falharam no `npm ci` da Cloudflare (**npm 10.9.2**, Node 24): "package.json e package-lock.json fora de
sincronia — Missing: miniflare@4.20260730.0, workerd… (cópias aninhadas do `nitro`)". O npm 11 deste PC aceita o
lock e o build local passa, por isso nada acusava. Cura: lock refeito com `npx npm@10.9.2 install
--package-lock-only` (só +9 cópias aninhadas, nenhuma versão mudou). **Regra:** mexeu em dependência, conferir com
`npx npm@10.9.2 ci`; depois de cada push, conferir o build em
`https://api.github.com/repos/renansevilha-lab/code-to-canvas-41/commits/<sha>/check-runs` (público). O registro
completo do erro fica no painel da Cloudflare (Workers › ottz-pet-app › Deployments), que pede login do dono.

URL publicada: **https://code-to-canvas-41.lovable.app** (o `id-preview--…lovable.app`
do editor exige login e não serve para checar). Front só muda com **Publish**
no Lovable; backend (banco/edge) vale na hora. Para conferir sem depender do
usuário: baixe o index, siga os `modulepreload`/`/assets/*.js` e os
`import("./…")` dos chunks (as rotas são lazy — ~100 bundles) e procure uma
string única do recurso (rótulo de botão, nome de RPC). Não há service worker
e o index é `no-cache`: reload normal já traz a versão publicada.

Armadilha real (11/set/2026): "não aparece" pode ser **condição de exibição**,
não Publish — o "Reprocessar CMV por período" nasceu dentro do bloco "Puxar
custo do Tiny", que só renderiza em pedido com custo INCOMPLETO; nos pedidos
completos (onde se corrige custo errado) nunca aparecia.

## 9.2 Planos do dono

Backlog com levantamento pronto em **`docs/planos.md`**: (1) integração TikTok
Shop (`docs/integracao-tiktok-shop.md`) — depende do cadastro do app pelo
dono; (2) falta de estoque → balanço 0 no Tiny + conferência na Shopee —
**FEITO em 17/set/2026** (§5.0.2).

## 10. Como trabalhar aqui

- **Diagnostique antes de alterar.** Várias correções erradas saíram de supor a
  causa pelo sintoma. Leia o código e os dados primeiro.
- **Consulta ao banco em leitura é livre e encorajada** — é mais rápido que
  perguntar. Escrita (DDL, deploy de função) passa pelo dono.
- **Cuidado com escrita concorrente.** Lovable, Claude Code e outras sessões
  podem tocar os mesmos arquivos e as mesmas funções. Sincronize antes de
  começar; combine quem mexe em quê.
- **Idioma:** português do Brasil, no código e na conversa.
- **Ao propor decisão, ofereça opções (A/B/C)** com o trade-off de cada uma.

## 5.20 Família Ecoprime: cadastro, estoque e envio à Shopee só pelo app (08/dez/2026, pedido do dono)

Bases 16876 (grãos médios) e 16877 (grãos finos), pai 16878 e 8 variações-kit (16880/82/83/90 = 1–4× 16876; 16893/94/95/96 = 1–4× 16877). Decisões: saldo de partida = só o produzido no sistema; envio de estoque só à Shopee; a cada 10 min; reserva de 10 un; o 16069 fica FORA do envio (segue pelo Tiny).
- **Saldo pelo sistema** ligado nos dois bases (`estoque_sistema_sku`, partida 0 em 05/12 17h BRT + lotes 49 e 50 = 200 e 220). A baixa é no PEDIDO pago (`sis_venda`), não na nota nem no envio; cancelado estorna sozinho.
- **Kits no app:** 16894/95/96 gravados em `produto_kits` + `tipo = 'K'` por SQL (no Tiny seguem simples). Trava contra a leitura do Tiny: tabela `produto_cadastro_app` + gatilhos `trg_cadastro_app_produto` (tipo não muda) e `trg_cadastro_app_kit` (kit não é apagado/alterado), salvo `set_config('app.cadastro_app','1',true)`. SQL + desfazer em `docs/produto-cadastro-app.sql`; criação agendada pelo cron `produto-cadastro-app-criar` (08/dez 22h37 BRT, SQL em `debug_fulfillment` id 5796, se desagenda). Conferir: `select to_regclass('public.produto_cadastro_app')`.
- **Envio à Shopee:** `estoque` **v6** (deploy 8, commit 52e350c) `?modulo=enviar-shopee[&confirmar=1]`: só os bases de `ENVIA_SHOPEE` (constante no código: 16876, 16877) e os kits de um componente só deles; disponível = piso((saldo − 10) ÷ unidades do kit); acha os anúncios pelo espelho e por `ia_publicacao`, lê cada um AO VIVO nas duas lojas e manda só o que difere (`product/update_stock`); registro em `debug_fulfillment` modulo `estoque-envio-shopee`. Sem `confirmar` = simulação. **Sem cron e sem envio real ainda** (a família não tem anúncio; o 1º envio real é o teste). Os anúncios têm de ser criados pelo app e NÃO ligados ao produto no Tiny (senão o Tiny regrava o estoque).
- **LIGADO e com Mercado Livre (15/dez/2026, OK do dono): `estoque` v8** (commit d501911, deploy 10). Cron **230** `estoque-enviar-marketplaces` (`8-58/10`, `?modulo=enviar&confirmar=1`, Bearer publicável). A lista fixa saiu do código: **`estoque_envio_config`** (por produto controlado pelo sistema: `shopee`, `ml`, `reserva`; 16876/16877 com os dois ligados) e **`estoque_envio_vinculo`** (anúncio/variação ligado à mão a um produto ou kit, quando o SKU do anúncio não bate; vale mais que o SKU do anúncio). SQL + desfazer em `docs/estoque-envio-marketplaces.sql`. **Mercado Livre = estoque distribuído do user product**: só a linha `seller_warehouse` (nosso galpão, Flex/coleta; `PUT /user-products/{id}/stock/type/seller_warehouse` com o `x-version` lido antes, relê para conferir); a linha `meli_facility` (Full) é do CD do ML e nunca é mexida; anúncio só Full, com variações antigas ou com 2+ depósitos do vendedor é pulado. Registro `debug_fulfillment` modulo `estoque-envio-ml`. 1º envio real (15/dez): Shopee 36 variações em 5 anúncios (os números da criação, ex. 220, caíram para o disponível, ex. 188); ML MLB8129915692 (16907) 3.000 → 166 e MLB8129954058 (16906) 1 → 188, conferidos. ⚠ os dois anúncios do ML tinham o estoque do galpão mudado às 10h29 do mesmo dia por outra origem (Tiny ou alguém): se o número voltar sozinho, o envio vai brigar com essa origem — olhar `debug_fulfillment` (envio repetido a cada rodada = alguém regravando). **Tela /estoque › produto › Vínculos** (`src/components/estoque/VinculosProduto.tsx`): "Vincular ao estoque do sistema" (o mesmo `estoque_sistema_ativar`, só administrador; substitui o link "Controlar este produto só pelo sistema…") e "Vínculo nos marketplaces" (liga/desliga Shopee e ML, reserva, lista dos anúncios que recebem o estoque do produto e dos kits dele, "Vincular anúncio" pelo ID com leitura ao vivo e escolha da variação, desvincular). Módulos com login (galpão/financeiro): `vinculos`, `envio-config`, `ler-anuncio`, `vincular`, `desvincular`. Tela não conferida com login. Achado (15/dez): o multiget `/items?ids=…&attributes=…available_quantity` do ML responde 403 "Resource deprecated"; sem `attributes` o multiget funciona, e `/items/{id}?attributes=…` também.
- O pedido continua passando pelo Tiny (separação, etiqueta, endereço da nota).

## 5.21 Kit só no app com saída no Tiny — KITDENT (09/dez/2026, pedido do dono, opção B)

Kit Higiene Bucal = creme dental Bumi (uma variação por fragrância) + Espuma Mento Cão 15511 + Dedeira 14074, cadastrado SÓ no app (não existe no Tiny): pai **KITDENT-BUMI** (V) e **KITDENT-MENTA / -MORANGO / -TUTTI** (K: 15814/15815/15816 + 15511 + 14074, 1 de cada), R$ 58,90, custo R$ 18,86, travados em `produto_cadastro_app`. SKUs com prefixo de propósito: os próximos números (16905…) são os que o Tiny dá a produto novo, e a sincronização escreveria por cima.
- **Baixa:** o Tiny não conhece o kit, então o app lança lá a saída dos componentes: `estoque` **v7** `?modulo=kits-app[&confirmar=1]` (cron **223** `estoque-kits-app`, `6-56/10`, Bearer publicável). Vale para todo kit de `produto_cadastro_app` tipo K **sem `id_tiny`**. Venda válida que sai do galpão (Shopee/ML/TikTok; Full/FBA/Amazon fora; depois de `criado_app_em`) → saída tipo S no Geral de cada componente, uma vez, no livro `estoque_movimento` (origem `kit_app`, ref `p:<pedido>:<kit>` / `t:<tiktok>:<kit>`); pedido que deixa de ser válido depois = entrada de volta (`kit_app_estorno`). Antes do envio a linha vira `conferir`; sem resposta do Tiny fica assim (nunca repete sozinha); recusa = `conferir` + Discord canal estoque. Registro em `debug_fulfillment` modulo `estoque-kits-app`. O Tiny continua sendo o saldo oficial dos componentes.
- O pedido do kit ainda passa pelo Tiny (nota, separação). **Não testado com venda real.** `tiny-produto-variacoes` v11 (kit com componentes extras) ficou no ar sem uso.

## 5.22 Agente financeiro diário: extrato da Olist, conta da baixa e conciliação com o contas a pagar (10/dez/2026, pedido do dono)

Origem: parcela 4/6 da NF 49492 da Alfapet (R$ 3.775,75) baixada no Tiny em 10/11 como "Mercado Pago" sem saída em extrato nenhum.
- **O que não vem por API:** o extrato da Olist Conta Digital (403 no Tiny, sem API pública) e a CONTA de cada baixa (`GET /contas-pagar/{id}` não traz; só a coluna "Conta" da tela). Os dois são lidos da TELA, no Chrome do dono, pela tarefa agendada LOCAL do Claude **`agente-financeiro-diario`** (07h10, modo Auto; só roda com o app e o Chrome abertos; prompt em `C:\Users\Pichau\.claude\scheduled-tasks\agente-financeiro-diario\SKILL.md`). Só leitura no banco e no Tiny; nunca digita senha (o internet banking abre pelo SSO do ERP, menu Finanças › Conta Digital).
- **Banco** (`docs/financeiro-conciliacao-bancos.sql`, com o desfazer): `banco_extrato` (conta 'olist', data_hora de Brasília, origem/destino, descrição, identificador = 8 primeiros caracteres, valor negativo = saída; único por conta+hora+identificador+valor), `banco_extrato_leitura` (período lido e saldo disponível), `contas_pagar_conta` (tiny_id → conta da baixa). Funções só para rotinas: `banco_extrato_gravar(conta, linhas)` (linhas `AAAA-MM-DD HH:MM|nome|PE/PR/BP|identificador|valor` separadas por `;`), `banco_extrato_leitura_registrar`, `contas_pagar_conta_gravar(conta, ids)`, `financeiro_agente_dados()` (tudo do relatório numa chamada: diário, conciliação, bancos, pagos recentes, balanço, notas só na Receita) e `financeiro_agente_gravar(destaque, html, texto)` (grava em `relatorios_agentes` com `resumo.origem = 'agente'`; o automático das 08h20 não passa por cima). Leitura das tabelas pelo módulo financeiro.
- **`financeiro_conciliacao_bancos(p_dias 45)`:** cada conta PAGA no Tiny × saídas da Olist (`banco_extrato`) e do Mercado Pago (`mp_extrato` payment/payout), mesmo valor (±R$ 0,05), 1ª passada de 3 dias antes a 4 depois da baixa, 2ª até 7 dias antes (a baixa costuma ser feita dias depois do pagamento); várias contas do mesmo fornecedor/dia numa saída só; paga com atraso e saída até 2% maior = `possivel_acrescimo` (juros, para conferir). Estados: ok · ok_outra_conta (saiu de conta diferente da marcada) · sem_saida (marcada Olist/Mercado Pago e sem saída: pode não ter sido paga) · sem_extrato (Nubank/Inter/Itaú, sem extrato no sistema) · sem_conta_tiny · aguardando · fora_cobertura. `saidas_sem_conta` = saídas ≥ R$ 50 sem conta a pagar (fora Pix para ACZ/BMPC/Jussara/Renan e saques do Mercado Pago).
- **Aplicação:** DDL agendado para 10/dez 22h37 BRT (cron 224 `fin-bancos-criar`, executa `debug_fulfillment` id 8298 = o arquivo do commit 805f5b9, md5 8276ddb2…, e a carga id 8138: 149 lançamentos da Olist de 16/10 a 09/12 e a conta de 152 baixas; grava o resultado em `debug_fulfillment` modulo `fin-bancos-ddl` etapa `resultado` e se desagenda). Conferir: `select to_regclass('public.banco_extrato')`. Ensaio de 10/dez (tudo desfeito): 142 pagas em 55 dias, 120 conferidas (R$ 518 mil), 10 saíram de outra conta, 4 prováveis com juros, **12 sem saída (R$ 46,4 mil)**, 6 sem extrato; 27 saídas sem conta (R$ 170,5 mil, inclui 2 × R$ 23.158,33 ao Itaú pelo Mercado Pago).
- **Notas de entrada x lançamento (pedido do dono no mesmo dia):** `financeiro_notas_lancamento(p_dias 60)` = cada nota de fornecedor a partir de R$ 500 com a situação: `lancada` · `lancada_parcial` (contas somam menos que a nota, `falta_lancar`) · `conta_mesmo_valor` (conta do mesmo CNPJ e valor que não cita a nota) · `paga_sem_lancamento` (sem conta, mas há saída do mesmo valor no extrato entre 7 dias antes e 45 depois da emissão; também a soma das notas do mesmo fornecedor e dia) · `sem_lancamento`. Entra em `financeiro_agente_dados()` como `notas_entrada` e no relatório nota por nota. Ensaio de 10/dez: 6 lançadas (R$ 187,8 mil), 2 em parte (Santa Lucia 17036 falta R$ 14.554,50, pago por Pix; Vidotto 8492 falta R$ 4.182,50), 5 pagas sem lançamento (JAJU 3310, Milhão 990 e 991, Gesoplast 33260, Lotus 19532: R$ 107,4 mil pelo Mercado Pago) e 10 sem lançamento nem saída (R$ 268,2 mil: Cat Hugs 6/7/8, Great Pets 59023, Granotec 723/724, Alfapet 50762, Lotus 19726, DFJ 142668, Vidotto 8579).
- **Limites:** casamento só por valor e data (o boleto pago na Olist não traz o nome); valores repetidos (parcelas iguais da Alfapet, diárias) podem casar com a conta errada; Nubank, Inter e Itaú sem extrato; a tela nova do relatório no app não existe (o cartão do financeiro mostra o texto gravado).
