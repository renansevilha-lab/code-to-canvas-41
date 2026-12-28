-- Pedido B2B por e-mail (28/dez/2026): quando saiu e quem mandou. Escreve só a função pedido-b2b-email (service role).
alter table public.catalogo_pedidos add column email_enviado_em timestamptz, add column email_enviado_por text;
comment on column public.catalogo_pedidos.email_enviado_em is 'Último envio do pedido ao cliente por e-mail (função pedido-b2b-email). O app só lê.';
-- DESFAZER:
-- alter table public.catalogo_pedidos drop column email_enviado_em, drop column email_enviado_por;
