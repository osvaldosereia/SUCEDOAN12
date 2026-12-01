-- Aviso para a loja (0975) a cada entrega concluída, enviado só pelo canal 1018. Uma linha por parada evita aviso repetido.
create table if not exists public.delivery_store_alerts_v1 (
  stop_id uuid primary key,
  order_id uuid,
  status text not null default 'sending' check (status in ('sending','accepted','failed')),
  provider_message_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.delivery_store_alerts_v1 enable row level security;
revoke all on public.delivery_store_alerts_v1 from public, anon, authenticated;
grant select, insert, update on public.delivery_store_alerts_v1 to service_role;
