-- Impressão direta: certificado próprio do Admin para o QZ Tray (sem o aviso "Allow/Block" a cada impressão).
-- A função qz-sign-v1 cria o par de chaves na primeira vez. Só o servidor (service_role) lê e escreve; sem política, a API pública não acessa.

create table if not exists public.qz_signing_v1 (
  id smallint primary key check (id = 1),
  certificate text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);

alter table public.qz_signing_v1 enable row level security;
revoke all on public.qz_signing_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.qz_signing_v1 to service_role;
