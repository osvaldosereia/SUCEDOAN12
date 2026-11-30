-- Alerta ao dono quando o site recusa pedidos em sequência (3 ou mais em 15 minutos, no máximo 1 aviso por hora).
create table if not exists public.order_rejection_alerts_v1 (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  rejection_count integer not null,
  window_minutes integer not null,
  top_reason text,
  status text not null default 'claimed' check (status in ('claimed','sent','failed','skipped')),
  error text
);
create index if not exists order_rejection_alerts_v1_created_idx on public.order_rejection_alerts_v1 (created_at desc);
alter table public.order_rejection_alerts_v1 enable row level security;
revoke all on table public.order_rejection_alerts_v1 from public, anon, authenticated;
grant all on table public.order_rejection_alerts_v1 to service_role;

-- Decide se deve avisar e "reivindica" o aviso de forma atômica (duas chamadas ao mesmo tempo não mandam dois avisos).
create or replace function public.ops2_order_rejection_alert_claim_v1(p_window_minutes integer default 15, p_threshold integer default 3, p_cooldown_minutes integer default 60)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_window integer:=greatest(5,least(coalesce(p_window_minutes,15),120));
  v_threshold integer:=greatest(1,least(coalesce(p_threshold,3),100));
  v_cooldown integer:=greatest(5,least(coalesce(p_cooldown_minutes,60),1440));
  v_count integer;
  v_reason text;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('order-rejection-alert',0));
  select count(*) into v_count from public.storefront_order_rejections_v1 where created_at>=now()-make_interval(mins=>v_window);
  if v_count<v_threshold then return jsonb_build_object('claim',false,'reason','below_threshold','count',v_count); end if;
  if exists(select 1 from public.order_rejection_alerts_v1 where status in ('claimed','sent') and created_at>=now()-make_interval(mins=>v_cooldown)) then
    return jsonb_build_object('claim',false,'reason','cooldown','count',v_count);
  end if;
  select error_code into v_reason from public.storefront_order_rejections_v1
    where created_at>=now()-make_interval(mins=>v_window) group by error_code order by count(*) desc, error_code limit 1;
  insert into public.order_rejection_alerts_v1(rejection_count,window_minutes,top_reason,status) values(v_count,v_window,v_reason,'claimed') returning id into v_id;
  return jsonb_build_object('claim',true,'alert_id',v_id,'count',v_count,'minutes',v_window,'reason_code',v_reason);
end;
$function$;

create or replace function public.ops2_order_rejection_alert_finish_v1(p_alert_id uuid, p_status text, p_error text default null)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
begin
  if p_status not in ('sent','failed','skipped') then return jsonb_build_object('ok',false,'error','alert_status_invalid'); end if;
  update public.order_rejection_alerts_v1 set status=p_status,error=left(p_error,200),sent_at=case when p_status='sent' then now() else sent_at end where id=p_alert_id;
  return jsonb_build_object('ok',found);
end;
$function$;

revoke execute on function public.ops2_order_rejection_alert_claim_v1(integer, integer, integer) from public, anon, authenticated;
revoke execute on function public.ops2_order_rejection_alert_finish_v1(uuid, text, text) from public, anon, authenticated;
grant execute on function public.ops2_order_rejection_alert_claim_v1(integer, integer, integer) to service_role;
grant execute on function public.ops2_order_rejection_alert_finish_v1(uuid, text, text) to service_role;

select cron.schedule('order-rejection-alert-v1', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/order-rejection-alert-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000
  );
$cron$);
select cron.schedule('order-rejection-alerts-retention-v1', '53 5 * * *', $cron$delete from public.order_rejection_alerts_v1 where created_at < now() - interval '90 days'$cron$);
;
