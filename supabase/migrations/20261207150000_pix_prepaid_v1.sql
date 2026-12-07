-- Pix antecipado pela ANA: quando o cliente envia o comprovante de Pix antes da entrega e o valor bate com UM pedido dele,
-- o pedido é marcado como "Pago antecipado" (o entregador vê isso no card em /entregas).
-- Nasce DESLIGADO. Ligar: update public.pix_prepaid_settings_v1 set mode = 'on' where id = 1;
create table if not exists public.pix_prepaid_settings_v1 (
  id int primary key default 1 check (id = 1),
  mode text not null default 'off' check (mode in ('off','on')),
  -- Pedaços do nome de quem RECEBE o Pix (sem acento, em minúsculas, separados por vírgula). O comprovante precisa conter um deles.
  receiver_hints text not null default 'sereia',
  updated_at timestamptz not null default now()
);
insert into public.pix_prepaid_settings_v1 (id) values (1) on conflict (id) do nothing;

create table if not exists public.pix_prepaid_events_v1 (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null unique,
  conversation_id uuid,
  order_id uuid not null references public.orders(id) on delete cascade,
  amount_cents bigint not null,
  transaction_id text,
  status text not null default 'waiting' check (status in ('waiting','applied','skipped','failed')),
  detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  applied_at timestamptz
);
-- O mesmo comprovante (ID da transação) não paga dois pedidos, nem duas vezes.
create unique index if not exists pix_prepaid_events_v1_tx_idx on public.pix_prepaid_events_v1 (transaction_id) where transaction_id is not null;
create index if not exists pix_prepaid_events_v1_waiting_idx on public.pix_prepaid_events_v1 (status, updated_at) where status = 'waiting';
alter table public.pix_prepaid_settings_v1 enable row level security;
alter table public.pix_prepaid_events_v1 enable row level security;
revoke all on public.pix_prepaid_settings_v1, public.pix_prepaid_events_v1 from public, anon, authenticated;
grant select, insert, update on public.pix_prepaid_settings_v1, public.pix_prepaid_events_v1 to service_role;
