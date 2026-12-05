-- Rastreio de navegação (somente neste banco) e perfil calculado do cliente.

create table if not exists public.site_events_v1 (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  visitor_id uuid not null,
  session_id uuid,
  customer_id uuid,
  event text not null check (event ~ '^[a-z_]{2,40}$'),
  path text,
  label text,
  props jsonb not null default '{}'::jsonb,
  referrer_host text,
  utm jsonb not null default '{}'::jsonb,
  order_id uuid
);
create index if not exists site_events_v1_visitor_idx on public.site_events_v1 (visitor_id, created_at desc);
create index if not exists site_events_v1_customer_idx on public.site_events_v1 (customer_id, created_at desc) where customer_id is not null;
create index if not exists site_events_v1_event_idx on public.site_events_v1 (event, created_at desc);
create index if not exists site_events_v1_created_idx on public.site_events_v1 (created_at);

-- Liga o navegador (código anônimo) ao cliente depois de um cadastro ou pedido confirmado pelo servidor.
create table if not exists public.site_visitor_links_v1 (
  visitor_id uuid primary key,
  customer_id uuid not null references public.customers(id) on delete cascade,
  first_linked_at timestamptz not null default now(),
  last_linked_at timestamptz not null default now(),
  last_order_id uuid
);
create index if not exists site_visitor_links_v1_customer_idx on public.site_visitor_links_v1 (customer_id);

alter table public.site_events_v1 enable row level security;
alter table public.site_visitor_links_v1 enable row level security;
revoke all on public.site_events_v1, public.site_visitor_links_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.site_events_v1, public.site_visitor_links_v1 to service_role;
grant usage, select on sequence public.site_events_v1_id_seq to service_role;

-- Apaga todo o rastro de navegação de um cliente (pedido de exclusão).
create or replace function public.site_events_forget_customer_v1(p_customer_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_visitors uuid[]; v_events int;
begin
  select coalesce(array_agg(visitor_id), '{}') into v_visitors from site_visitor_links_v1 where customer_id = p_customer_id;
  delete from site_events_v1 where customer_id = p_customer_id or visitor_id = any(v_visitors);
  get diagnostics v_events = row_count;
  delete from site_visitor_links_v1 where customer_id = p_customer_id;
  return jsonb_build_object('ok', true, 'events_deleted', v_events);
end $$;
revoke all on function public.site_events_forget_customer_v1(uuid) from public, anon, authenticated;
grant execute on function public.site_events_forget_customer_v1(uuid) to service_role;

-- Perfil de compra de cada cliente, sempre calculado na hora a partir dos pedidos válidos.
-- Segmentos: nunca_comprou | novo (1 pedido, até 30 dias) | fiel (4+ pedidos e ativo) | recorrente (ativo)
--            | em_risco (passou 1,5x o intervalo habitual) | perdido (passou 3x o intervalo habitual).
create or replace view public.customer_profile_v1 with (security_invoker = true) as
with valid as (
  select o.customer_id, o.id, o.total, o.created_at, o.payment_method, o.basket_name_snapshot,
         coalesce(o.delivery_address->>'district', o.delivery_address->>'neighborhood') as bairro,
         o.delivery_address->>'city' as cidade
  from public.orders o
  where o.customer_id is not null and o.status <> 'cancelled' and coalesce(o.source, '') <> 'system_canary'
), agg as (
  select customer_id,
         count(*)::int as orders_count,
         min(created_at) as first_order_at,
         max(created_at) as last_order_at,
         round(sum(total)::numeric, 2) as total_spent,
         round(avg(total)::numeric, 2) as avg_ticket,
         mode() within group (order by basket_name_snapshot) filter (where basket_name_snapshot is not null) as favorite_basket,
         mode() within group (order by payment_method) filter (where payment_method is not null) as favorite_payment,
         mode() within group (order by bairro) filter (where bairro is not null and bairro <> '') as top_neighborhood,
         mode() within group (order by cidade) filter (where cidade is not null and cidade <> '') as top_city,
         mode() within group (order by extract(dow from created_at at time zone 'America/Cuiaba')) as usual_weekday,
         mode() within group (order by extract(hour from created_at at time zone 'America/Cuiaba')) as usual_hour
  from valid group by customer_id
), calc as (
  select c.id as customer_id, c.name, c.primary_whatsapp_e164 as phone, c.marketing_opt_in, c.birthday_month,
         coalesce(a.orders_count, 0) as orders_count, a.first_order_at, a.last_order_at,
         coalesce(a.total_spent, 0) as total_spent, a.avg_ticket,
         a.favorite_basket, a.favorite_payment, a.top_neighborhood, a.top_city,
         a.usual_weekday::int as usual_weekday, a.usual_hour::int as usual_hour,
         case when a.orders_count is null then null else floor(extract(epoch from (now() - a.last_order_at)) / 86400)::int end as days_since_last,
         case when a.orders_count >= 2 then round((extract(epoch from (a.last_order_at - a.first_order_at)) / 86400 / (a.orders_count - 1))::numeric, 1) end as avg_days_between
  from public.customers c left join agg a on a.customer_id = c.id
  where c.is_active is not false
)
select *,
  case when avg_days_between is not null and last_order_at is not null
       then (last_order_at + make_interval(days => round(avg_days_between)::int))::date end as next_expected_order,
  case
    when orders_count = 0 then 'nunca_comprou'
    when orders_count = 1 and days_since_last <= 30 then 'novo'
    when avg_days_between is not null and days_since_last <= greatest(avg_days_between * 1.5, 21)
      then case when orders_count >= 4 then 'fiel' else 'recorrente' end
    when days_since_last <= greatest(coalesce(avg_days_between, 45) * 3, 60) then 'em_risco'
    else 'perdido'
  end as segment
from calc;

revoke all on public.customer_profile_v1 from public, anon, authenticated;
grant select on public.customer_profile_v1 to service_role;

-- Limpeza: eventos com mais de 13 meses saem (chamada pela função site-track-v1 de vez em quando).
create or replace function public.site_events_purge_v1(p_days int default 400)
returns int language plpgsql security definer set search_path = public as $$
declare v_deleted int;
begin
  delete from site_events_v1 where created_at < now() - make_interval(days => greatest(p_days, 30));
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;
revoke all on function public.site_events_purge_v1(int) from public, anon, authenticated;
grant execute on function public.site_events_purge_v1(int) to service_role;
