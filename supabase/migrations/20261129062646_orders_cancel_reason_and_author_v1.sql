-- Motivo e autor do cancelamento de pedidos feito pelo Admin (colunas opcionais).
alter table public.orders add column if not exists cancel_reason text;
alter table public.orders add column if not exists cancelled_by text;
