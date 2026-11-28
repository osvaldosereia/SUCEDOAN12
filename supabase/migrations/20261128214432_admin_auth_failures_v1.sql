-- Tentativas erradas do código de acesso do Admin, por origem (IP com hash).
-- Só as Edge Functions (chave de serviço) leem e gravam; sem políticas, anon e authenticated não acessam.
create table if not exists public.admin_auth_failures_v1 (
  id bigint generated always as identity primary key,
  origin_key text not null,
  failed_at timestamptz not null default now()
);
create index if not exists admin_auth_failures_v1_origin_idx
  on public.admin_auth_failures_v1 (origin_key, failed_at desc);
alter table public.admin_auth_failures_v1 enable row level security;
revoke all on public.admin_auth_failures_v1 from anon, authenticated;

-- As tentativas só importam por 15 minutos; guarda 1 dia e limpa todo dia.
select cron.schedule(
  'admin-auth-failures-retention-v1',
  '23 5 * * *',
  $$delete from public.admin_auth_failures_v1 where failed_at < now() - interval '1 day'$$
);
