-- Entregadores passam a usar o Admin (aba Entregas) com e-mail e senha próprios.
--
-- Esse login NÃO entra em admin_users, que dá acesso a todo o Admin (pedidos, clientes, WhatsApp, produtos...).
-- Fica nesta lista própria, que só a função delivery-ops-v1 consulta (service_role) e só para a mesa de entregas.
-- Todas as outras funções do Admin recusam esse login, e o banco não dá a ele nenhum acesso direto (sem política, sem permissão).
--
-- Para liberar um entregador: criar o usuário (e-mail e senha) no painel do Supabase, em Authentication, e
-- cadastrar o nome aqui:
--   insert into public.delivery_desk_users_v1 (user_id, display_name)
--   select id, 'Nome do entregador' from auth.users where email = 'email@dele';
-- Para desligar: update public.delivery_desk_users_v1 set is_active = false where user_id = '...';

create table if not exists public.delivery_desk_users_v1 (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz
);

alter table public.delivery_desk_users_v1 enable row level security;
revoke all on public.delivery_desk_users_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.delivery_desk_users_v1 to service_role;

drop trigger if exists delivery_desk_users_v1_set_updated_at on public.delivery_desk_users_v1;
create trigger delivery_desk_users_v1_set_updated_at
  before update on public.delivery_desk_users_v1
  for each row execute function public.set_updated_at();

-- Acabaram o link e o app do entregador: encerra os links que ainda valiam (a mesa de entregas já não os aceita).
update public.delivery_driver_access_v1
set revoked_at = now()
where revoked_at is null;
