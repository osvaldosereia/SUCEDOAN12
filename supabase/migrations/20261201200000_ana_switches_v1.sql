-- Chaves da ANA (botões, fotos, voz, acompanhamento e pedidos) controladas pelo Admin.
-- Uma linha aqui vale mais que o segredo do Supabase; sem linha, vale o segredo (comportamento anterior).
create table if not exists public.whatsapp_ana_switches_v1 (
  feature text primary key check (feature in ('ANA_BUTTONS','ANA_PHOTOS','ANA_VOICE','ANA_FOLLOWUP','ANA_ORDERS')),
  mode text not null check (mode in ('on','off')),
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_ana_switches_v1 enable row level security;
revoke all on public.whatsapp_ana_switches_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_ana_switches_v1 to service_role;
