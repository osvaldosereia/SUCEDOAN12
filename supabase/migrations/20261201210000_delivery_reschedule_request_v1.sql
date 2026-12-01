-- Entregador pede novo dia ao registrar que a entrega não deu certo (1 a 5 dias de entrega depois, sem domingo).
alter table public.order_delivery_return_cases
  add column if not exists reschedule_date date,
  add column if not exists reschedule_requested_at timestamptz;
