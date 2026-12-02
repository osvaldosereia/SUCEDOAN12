-- Ajustes da ANA escolhidos pelo Admin (hoje: voz). Sem linha vale o segredo/padrão do código.
create table if not exists public.whatsapp_ana_settings_v1 (
  key text primary key check (key in ('ANA_VOICE_NAME')),
  value text not null check (char_length(value) between 1 and 40),
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_ana_settings_v1 enable row level security;
revoke all on public.whatsapp_ana_settings_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.whatsapp_ana_settings_v1 to service_role;
