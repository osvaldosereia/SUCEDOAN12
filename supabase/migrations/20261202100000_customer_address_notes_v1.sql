-- Dicas do endereço escritas ou gravadas pelo entregador. Ficam no endereço do cliente e valem para as próximas entregas.
-- Só a equipe vê; áudio de até 30 s, guardando os 3 mais recentes por endereço.
create table if not exists public.customer_address_notes_v1 (
  id uuid primary key default gen_random_uuid(),
  customer_address_id uuid not null references public.customer_addresses(id) on delete cascade,
  stop_id uuid references public.ops_delivery_stops(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  driver_id uuid references public.delivery_drivers_v1(id) on delete set null,
  kind text not null check (kind in ('text','audio')),
  text_body text check (text_body is null or char_length(text_body) between 1 and 300),
  storage_path text unique,
  content_type text,
  size_bytes integer check (size_bytes is null or size_bytes between 1 and 1048576),
  duration_seconds integer check (duration_seconds is null or duration_seconds between 1 and 60),
  created_at timestamptz not null default now(),
  constraint customer_address_notes_v1_shape check (
    (kind = 'text' and text_body is not null and storage_path is null)
    or (kind = 'audio' and storage_path is not null and content_type is not null)
  )
);
create index if not exists customer_address_notes_v1_address_idx on public.customer_address_notes_v1 (customer_address_id, created_at desc);
alter table public.customer_address_notes_v1 enable row level security;
revoke all on public.customer_address_notes_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.customer_address_notes_v1 to service_role;
