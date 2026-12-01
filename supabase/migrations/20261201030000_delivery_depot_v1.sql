-- Local de saída dos entregadores (a loja). As rotas sugeridas começam e
-- terminam aqui. Uma linha só; lida e gravada pela função delivery-ops-v1.
create table if not exists public.delivery_depot_v1 (
  id boolean primary key default true check (id),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  address text not null default '',
  source text not null default 'admin',
  updated_at timestamptz not null default now()
);

alter table public.delivery_depot_v1 enable row level security;
revoke all on table public.delivery_depot_v1 from anon, authenticated;
