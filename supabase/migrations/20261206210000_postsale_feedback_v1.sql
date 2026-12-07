-- Pós-venda v1: pergunta sobre a entrega (modelo avaliacao_entrega_v1) e registro da nota.
-- Nota "Ruim" vira alerta no Admin. Começa DESLIGADO: sem linha em postsale_settings_v1, nada é enviado.
create table if not exists public.postsale_settings_v1 (
  feature text primary key check (feature in ('FEEDBACK')),
  mode text not null default 'off' check (mode in ('off','test','on')),
  updated_at timestamptz not null default now()
);

create table if not exists public.postsale_events_v1 (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('delivery_feedback')),
  dedupe_key text not null,
  customer_id uuid references public.customers(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  phone text,
  status text not null default 'sending' check (status in ('sending','sent','failed','skipped')),
  detail text,
  provider_message_id text,
  rating text check (rating in ('otima','boa','ruim')),
  rated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, dedupe_key)
);
create index if not exists postsale_events_v1_customer_idx on public.postsale_events_v1 (customer_id, created_at desc);
create index if not exists postsale_events_v1_rating_idx on public.postsale_events_v1 (rated_at desc) where rating is not null;

alter table public.postsale_settings_v1 enable row level security;
alter table public.postsale_events_v1 enable row level security;
revoke all on public.postsale_settings_v1, public.postsale_events_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.postsale_settings_v1, public.postsale_events_v1 to service_role;

-- Entregas feitas entre 90 minutos e 36 horas atrás, sem pergunta enviada, e cliente que não recebeu outra pergunta em 14 dias.
create or replace view public.postsale_feedback_candidates_v1 with (security_invoker = true) as
select o.id as order_id, o.order_number, o.customer_id, c.name,
       coalesce(c.primary_whatsapp_e164, o.phone_e164) as phone,
       coalesce(o.delivered_at, o.updated_at) as delivered_at
from public.orders o
join public.customers c on c.id = o.customer_id
where o.status = 'delivered'
  and coalesce(o.delivered_at, o.updated_at) <= now() - interval '90 minutes'
  and coalesce(o.delivered_at, o.updated_at) >= now() - interval '36 hours'
  and coalesce(c.primary_whatsapp_e164, o.phone_e164) is not null
  and not exists (select 1 from public.postsale_events_v1 e where e.kind = 'delivery_feedback' and e.dedupe_key = o.id::text)
  and not exists (select 1 from public.postsale_events_v1 e
                  where e.kind = 'delivery_feedback' and e.customer_id = o.customer_id
                    and e.status in ('sending','sent') and e.created_at > now() - interval '14 days');
revoke all on public.postsale_feedback_candidates_v1 from public, anon, authenticated;
grant select on public.postsale_feedback_candidates_v1 to service_role;

-- Registra a nota uma única vez. "Ruim" cria o alerta no Admin (kind feedback_ruim).
create or replace function public.postsale_apply_rating_v1(p_event_id uuid, p_rating text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_event public.postsale_events_v1%rowtype;
  v_name text;
  v_order text;
begin
  if p_rating not in ('otima','boa','ruim') then return jsonb_build_object('ok', false, 'error', 'invalid_rating'); end if;
  select * into v_event from public.postsale_events_v1 where id = p_event_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  select name into v_name from public.customers where id = v_event.customer_id;
  select order_number into v_order from public.orders where id = v_event.order_id;
  if v_event.rating is not null then
    return jsonb_build_object('ok', true, 'already', true, 'rating', v_event.rating, 'name', v_name, 'order_number', v_order, 'phone', v_event.phone);
  end if;
  update public.postsale_events_v1 set rating = p_rating, rated_at = now(), updated_at = now() where id = p_event_id;
  if p_rating = 'ruim' then
    insert into public.site_alerts_v1 (kind, severity, title, body, order_id, payload)
    values ('feedback_ruim', 'error',
            'Entrega avaliada como Ruim' || coalesce(' · ' || nullif(v_name, ''), ''),
            'O cliente respondeu "Ruim" na pesquisa da entrega' || coalesce(' do pedido ' || v_order, '') || '. Vale entrar em contato.',
            v_event.order_id,
            jsonb_build_object('customer_id', v_event.customer_id, 'phone', v_event.phone, 'order_number', v_order, 'event_id', v_event.id));
  end if;
  return jsonb_build_object('ok', true, 'already', false, 'rating', p_rating, 'name', v_name, 'order_number', v_order, 'phone', v_event.phone);
end $$;
revoke all on function public.postsale_apply_rating_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.postsale_apply_rating_v1(uuid, text) to service_role;

-- Roda a cada 10 minutos; a função decide horário (seg a sáb, 8h às 18h de Cuiabá) e a chave postsale_settings_v1.
-- Usa a mesma chave interna do acompanhamento da ANA (cofre: ana_followup_key_v1).
select cron.schedule('postsale-feedback-v1', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/postsale-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-ana-followup-key',(select decrypted_secret from vault.decrypted_secrets where name='ana_followup_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000
  );
$cron$);
