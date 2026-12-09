-- view_cmv_efetivo passa a usar o CUSTO MANUAL vigente (cmv_manual) antes do custo do Tiny.
-- Pedido do dono em 09/12/2026 (opção B): o preço sugerido da IA (ia_calcular_preco / ia_analisar_preco),
-- o catálogo e a análise da IA, ia_rascunho_criar e fn_snapshot_estoque_diario leem esta view e só
-- enxergavam produtos.custo (Tiny). Produto fabricado com custo lançado pela Produção (ex.: milho 16876/16877
-- da família 16878) aparecia sem custo. Mesma regra da promo_mc_base desde 10/11: manual vigente > cadastro.
-- Kit = soma dos componentes com o custo efetivo de cada um; kit com custo manual próprio usa o próprio.
-- Medido antes de aplicar: 127 SKUs mudam (13 com custo manual + os kits que os levam), os demais idênticos.
-- Aplicada à mão em 09/12/2026 de dia, a pedido do dono (o cron agendado foi desagendado).

create or replace view public.view_cmv_efetivo as
 WITH man AS (
         SELECT DISTINCT ON (cm.sku) cm.sku, cm.custo
           FROM cmv_manual cm
          WHERE cm.vigente_desde <= (now() AT TIME ZONE 'America/Sao_Paulo'::text)::date AND cm.custo > 0::numeric
          ORDER BY cm.sku, cm.vigente_desde DESC
        ), ef AS (
         SELECT p_1.sku,
            COALESCE(m.custo, NULLIF(p_1.custo, 0::numeric)) AS custo
           FROM produtos p_1
             LEFT JOIN man m ON m.sku = p_1.sku
        ), kit_custo AS (
         SELECT pk.sku_kit AS sku,
            sum(pk.quantidade * pc.custo) AS custo_kit,
            string_agg(((((pk.sku_componente || ' x'::text) || pk.quantidade) || ' (R$'::text) || COALESCE(pc.custo, 0::numeric)) || ')'::text, ' + '::text) AS detalhes
           FROM produto_kits pk
             JOIN ef pc ON pc.sku = pk.sku_componente
          WHERE pc.custo > 0::numeric
          GROUP BY pk.sku_kit
        )
 SELECT p.sku,
        CASE
            WHEN p.tipo = 'K'::text THEN COALESCE(mk.custo, k.custo_kit)
            WHEN e.custo > 0::numeric THEN e.custo
            ELSE NULL::numeric
        END AS cmv_efetivo,
        CASE
            WHEN p.tipo = 'K'::text THEN 'kit'::text
            ELSE 'simples'::text
        END AS tipo,
        CASE
            WHEN p.tipo = 'K'::text THEN k.detalhes
            ELSE NULL::text
        END AS detalhes
   FROM produtos p
     LEFT JOIN kit_custo k ON k.sku = p.sku
     LEFT JOIN ef e ON e.sku = p.sku
     LEFT JOIN man mk ON mk.sku = p.sku
;

-- ============================== DESFAZER ==============================
-- create or replace view public.view_cmv_efetivo as
--  WITH kit_custo AS (
--          SELECT pk.sku_kit AS sku,
--             sum(pk.quantidade * pc.custo) AS custo_kit,
--             string_agg(((((pk.sku_componente || ' x'::text) || pk.quantidade) || ' (R$'::text) || COALESCE(pc.custo, 0::numeric)) || ')'::text, ' + '::text) AS detalhes
--            FROM produto_kits pk
--              JOIN produtos pc ON pc.sku = pk.sku_componente
--           WHERE pc.custo > 0::numeric
--           GROUP BY pk.sku_kit
--         )
--  SELECT p.sku,
--         CASE
--             WHEN p.tipo = 'K'::text THEN k.custo_kit
--             WHEN p.custo > 0::numeric THEN p.custo
--             ELSE NULL::numeric
--         END AS cmv_efetivo,
--         CASE
--             WHEN p.tipo = 'K'::text THEN 'kit'::text
--             ELSE 'simples'::text
--         END AS tipo,
--         CASE
--             WHEN p.tipo = 'K'::text THEN k.detalhes
--             ELSE NULL::text
--         END AS detalhes
--    FROM produtos p
--      LEFT JOIN kit_custo k ON k.sku = p.sku;
