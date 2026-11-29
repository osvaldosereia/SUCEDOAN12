-- Rascunho do pedido feito pelo WhatsApp com a ANA (etapa E2.2). Um rascunho aberto por conversa; vale 2 horas.
create table if not exists public.ana_order_drafts_v1 (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  status text not null default 'open' check (status in ('open','confirmed','cancelled','expired')),
  step text not null default 'basket' check (step in ('basket','delivery','address','payment','summary')),
  basket_id uuid,
  basket_key text,
  basket_name text,
  price_cents integer check (price_cents is null or price_cents >= 0),
  price_label text,
  delivery_date date,
  delivery_label text,
  address_id uuid,
  address_text text,
  payment_method text,
  order_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '120 minutes'
);
create unique index if not exists ana_order_drafts_v1_one_open on public.ana_order_drafts_v1 (conversation_id) where status = 'open';
create index if not exists ana_order_drafts_v1_created_idx on public.ana_order_drafts_v1 (created_at);
alter table public.ana_order_drafts_v1 enable row level security;
revoke all on table public.ana_order_drafts_v1 from public, anon, authenticated;
grant all on table public.ana_order_drafts_v1 to service_role;
select cron.schedule('ana-order-drafts-retention-v1', '47 5 * * *', $cron$delete from public.ana_order_drafts_v1 where created_at < now() - interval '30 days'$cron$);
