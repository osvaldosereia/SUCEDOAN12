-- Pedido de cancelamento pelo WhatsApp: a ANA lê as mensagens de texto dos clientes e avisa a equipe nos Alertas.
-- mode: off (padrão) | alert (só avisa) | auto (avisa e cancela sozinha o pedido que ainda não foi separado).
-- Pedido já separado nunca é cancelado sozinho: vira alerta urgente.
create table if not exists public.cancel_intent_settings_v1 (
  id int primary key default 1 check (id = 1),
  mode text not null default 'off' check (mode in ('off','alert','auto')),
  updated_at timestamptz not null default now()
);
insert into public.cancel_intent_settings_v1 (id) values (1) on conflict (id) do nothing;

create table if not exists public.cancel_intent_reads_v1 (
  message_id uuid primary key,
  conversation_id uuid,
  status text not null default 'pending' check (status in ('pending','done','failed','skipped')),
  attempts int not null default 0,
  result jsonb,
  action text,
  order_id uuid,
  error text,
  updated_at timestamptz not null default now()
);
alter table public.cancel_intent_settings_v1 enable row level security;
alter table public.cancel_intent_reads_v1 enable row level security;
revoke all on public.cancel_intent_settings_v1, public.cancel_intent_reads_v1 from public, anon, authenticated;
grant select, insert, update on public.cancel_intent_settings_v1, public.cancel_intent_reads_v1 to service_role;

select cron.schedule('cancel-intent-sweep-v1', '* * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/whatsapp-cancel-intent-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
$cron$);
