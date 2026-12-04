-- Aviso ao cliente quando ele altera o pedido pelo site: o que saiu/entrou e o novo total.
-- Uma linha por (pedido, versão da edição). Enquanto o modelo da Meta não está aprovado a linha fica "pending"
-- e o envio sai sozinho assim que ele for aprovado.
create table if not exists public.order_edit_customer_notices_v1 (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  edit_version integer not null,
  status text not null default 'pending' check (status in ('pending','sending','accepted','retry','failed','uncertain','suppressed')),
  channel_origin text,
  template_name text,
  phone_e164 text,
  whatsapp_account_id uuid,
  conversation_id uuid,
  provider_message_id text,
  attempt_count integer not null default 0,
  last_error text,
  payload jsonb not null default '{}'::jsonb,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, edit_version)
);
create index if not exists order_edit_customer_notices_open_idx
  on public.order_edit_customer_notices_v1 (created_at) where status in ('pending','retry');
alter table public.order_edit_customer_notices_v1 enable row level security;
revoke all on public.order_edit_customer_notices_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.order_edit_customer_notices_v1 to service_role;

-- A cada 5 minutos, só chama a função se existir aviso esperando (custo zero quando não há).
do $$
begin
  if exists (select 1 from cron.job where jobname = 'order-edit-notice-sweep-v1') then
    perform cron.unschedule('order-edit-notice-sweep-v1');
  end if;
end
$$;

select cron.schedule('order-edit-notice-sweep-v1', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/order-edit-notify-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{"sweep":true}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (
    select 1 from public.order_edit_customer_notices_v1
    where status in ('pending','retry') and created_at > now() - interval '3 days'
  );
$cron$);
