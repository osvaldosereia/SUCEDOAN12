-- Alerta ao dono quando um produto padrão de cesta está no fim (no máximo 1 aviso por produto a cada 24 horas).
create table if not exists public.basket_stock_alerts_v1 (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  product_id uuid not null,
  substitute_product_id uuid,
  stock integer not null default 0,
  status text not null default 'claimed' check (status in ('claimed','sent','failed','skipped')),
  error text
);
create index if not exists basket_stock_alerts_v1_product_idx on public.basket_stock_alerts_v1 (product_id, created_at desc);
alter table public.basket_stock_alerts_v1 enable row level security;
revoke all on table public.basket_stock_alerts_v1 from public, anon, authenticated;
grant all on table public.basket_stock_alerts_v1 to service_role;

create or replace function public.basket_stock_alert_claim_v1(p_product_id uuid, p_substitute_product_id uuid, p_stock integer, p_cooldown_hours integer default 24)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_cooldown integer:=greatest(1,least(coalesce(p_cooldown_hours,24),168));
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('basket-stock-alert:'||p_product_id::text,0));
  -- Falha não bloqueia: só avisos já enviados (ou em andamento) seguram o próximo.
  if exists(select 1 from public.basket_stock_alerts_v1 where product_id=p_product_id and status in ('claimed','sent') and created_at>=now()-make_interval(hours=>v_cooldown)) then
    return jsonb_build_object('claim',false,'reason','cooldown');
  end if;
  insert into public.basket_stock_alerts_v1(product_id,substitute_product_id,stock,status) values(p_product_id,p_substitute_product_id,greatest(0,coalesce(p_stock,0)),'claimed') returning id into v_id;
  return jsonb_build_object('claim',true,'alert_id',v_id);
end;
$function$;

create or replace function public.basket_stock_alert_finish_v1(p_alert_id uuid, p_status text, p_error text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if p_status not in ('sent','failed','skipped') then return jsonb_build_object('ok',false,'error','alert_status_invalid'); end if;
  update public.basket_stock_alerts_v1 set status=p_status,error=left(p_error,200),sent_at=case when p_status='sent' then now() else sent_at end where id=p_alert_id;
  return jsonb_build_object('ok',found);
end;
$function$;

revoke execute on function public.basket_stock_alert_claim_v1(uuid, uuid, integer, integer) from public, anon, authenticated;
revoke execute on function public.basket_stock_alert_finish_v1(uuid, text, text) from public, anon, authenticated;
grant execute on function public.basket_stock_alert_claim_v1(uuid, uuid, integer, integer) to service_role;
grant execute on function public.basket_stock_alert_finish_v1(uuid, text, text) to service_role;

select cron.schedule('basket-stock-alert-v1', '*/30 * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/basket-stock-alert-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
$cron$);
select cron.schedule('basket-stock-alerts-retention-v1', '57 5 * * *', $cron$delete from public.basket_stock_alerts_v1 where created_at < now() - interval '90 days'$cron$);
