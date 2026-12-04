-- Atendimento no celular, etapa 3: aviso com a tela fechada (Web Push).
-- A cada minuto a função attendance-push-v1 (action=sweep) olha as mensagens novas dos clientes e avisa os aparelhos cadastrados.
-- Só o servidor (service_role) lê e escreve; sem política, ninguém acessa pela API pública.

create table if not exists public.attendance_push_subscriptions_v1 (
  endpoint text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) between 60 and 120),
  auth text not null check (char_length(auth) between 16 and 40),
  only_human boolean not null default false,
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  failures integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_ok_at timestamptz
);

create table if not exists public.attendance_push_state_v1 (
  id smallint primary key check (id = 1),
  last_message_at timestamptz not null,
  vapid_public text,
  vapid_private text,
  updated_at timestamptz not null default now()
);

alter table public.attendance_push_subscriptions_v1 enable row level security;
alter table public.attendance_push_state_v1 enable row level security;
revoke all on public.attendance_push_subscriptions_v1 from public, anon, authenticated;
revoke all on public.attendance_push_state_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.attendance_push_subscriptions_v1 to service_role;
grant select, insert, update, delete on public.attendance_push_state_v1 to service_role;

drop trigger if exists attendance_push_subscriptions_v1_set_updated_at on public.attendance_push_subscriptions_v1;
create trigger attendance_push_subscriptions_v1_set_updated_at
  before update on public.attendance_push_subscriptions_v1
  for each row execute function public.set_updated_at();

-- O ponto de partida é "agora": nenhuma mensagem antiga vira aviso.
insert into public.attendance_push_state_v1 (id, last_message_at) values (1, now()) on conflict (id) do nothing;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'attendance-push-sweep-v1') then
    perform cron.unschedule('attendance-push-sweep-v1');
  end if;
end
$$;

select cron.schedule('attendance-push-sweep-v1', '* * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/attendance-push-v1?action=sweep',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
$cron$);
