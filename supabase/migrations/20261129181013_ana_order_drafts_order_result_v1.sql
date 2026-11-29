-- Resultado do pedido feito pela ANA: código, link e último erro no rascunho.
alter table public.ana_order_drafts_v1
  add column if not exists order_code text,
  add column if not exists order_public_url text,
  add column if not exists last_error text;
