-- Seção "Alertas" do Admin: avisos de vários tipos que o dono acompanha no site, sem mandar WhatsApp.
-- Primeiro tipo: delivery_completed (cesta entregue). Outros tipos entram depois com a mesma tabela.
create table if not exists public.site_alerts_v1 (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (char_length(kind) between 1 and 60),
  severity text not null default 'info' check (severity in ('info','warning','error')),
  title text not null check (char_length(title) between 1 and 160),
  body text check (body is null or char_length(body) <= 600),
  order_id uuid,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists site_alerts_v1_created_idx on public.site_alerts_v1 (created_at desc);
create index if not exists site_alerts_v1_unread_idx on public.site_alerts_v1 (created_at desc) where read_at is null;
create index if not exists site_alerts_v1_kind_idx on public.site_alerts_v1 (kind, created_at desc);
alter table public.site_alerts_v1 enable row level security;
revoke all on public.site_alerts_v1 from public, anon, authenticated;
grant select, insert, update on public.site_alerts_v1 to service_role;
