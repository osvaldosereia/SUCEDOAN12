-- Nota fiscal por WhatsApp v1: quando a NF-e do pedido é autorizada, o DANFE em PDF vai ao WhatsApp do cliente.
-- Começa DESLIGADO (mode = 'off'). Para ligar depois da Meta aprovar o modelo nota_fiscal_v1:
--   update public.invoice_whatsapp_settings_v1 set mode = 'on', since = now() where id = 1;
-- (since = só notas autorizadas a partir desse momento; use mode = 'test' para testar só nos números de teste.)
create table if not exists public.invoice_whatsapp_settings_v1 (
  id int primary key default 1 check (id = 1),
  mode text not null default 'off' check (mode in ('off','test','on')),
  since timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.invoice_whatsapp_settings_v1 (id) values (1) on conflict (id) do nothing;

create table if not exists public.invoice_whatsapp_events_v1 (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  invoice_number text not null,
  phone text,
  status text not null default 'pending' check (status in ('pending','sending','sent','failed','skipped')),
  channel text check (channel in ('document','template')),
  attempts int not null default 0,
  manual boolean not null default false,
  detail text,
  provider_message_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, invoice_number)
);
create index if not exists invoice_whatsapp_events_v1_status_idx on public.invoice_whatsapp_events_v1 (status, updated_at);

alter table public.invoice_whatsapp_settings_v1 enable row level security;
alter table public.invoice_whatsapp_events_v1 enable row level security;
revoke all on public.invoice_whatsapp_settings_v1, public.invoice_whatsapp_events_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.invoice_whatsapp_settings_v1, public.invoice_whatsapp_events_v1 to service_role;

-- NF-e autorizada nas últimas 48 h, depois do momento em que o envio foi ligado, ainda sem envio registrado.
create or replace view public.invoice_whatsapp_candidates_v1 with (security_invoker = true) as
select o.id as order_id, o.order_number, o.customer_id, c.name,
       coalesce(c.primary_whatsapp_e164, o.phone_e164) as phone,
       f.bling_invoice_number as invoice_number,
       f.dispatch_fiscal_authorized_at as authorized_at
from public.order_fiscal_controls f
join public.orders o on o.id = f.order_id
left join public.customers c on c.id = o.customer_id
cross join public.invoice_whatsapp_settings_v1 s
where f.dispatch_fiscal_status = 'authorized'
  and f.bling_invoice_number is not null
  and f.dispatch_fiscal_authorized_at >= greatest(s.since, now() - interval '48 hours')
  and coalesce(c.primary_whatsapp_e164, o.phone_e164) is not null
  and not exists (select 1 from public.invoice_whatsapp_events_v1 e
                  where e.order_id = o.id and e.invoice_number = f.bling_invoice_number);
revoke all on public.invoice_whatsapp_candidates_v1 from public, anon, authenticated;
grant select on public.invoice_whatsapp_candidates_v1 to service_role;

-- Roda a cada 3 minutos; a função decide horário (7h às 21h de Cuiabá) e a chave invoice_whatsapp_settings_v1.mode.
-- Usa a mesma chave interna do acompanhamento da ANA (cofre: ana_followup_key_v1).
select cron.schedule('invoice-whatsapp-v1', '*/3 * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/invoice-whatsapp-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-ana-followup-key',(select decrypted_secret from vault.decrypted_secrets where name='ana_followup_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$cron$);
