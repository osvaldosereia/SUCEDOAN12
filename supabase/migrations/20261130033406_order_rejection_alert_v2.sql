-- Alerta de pedidos recusados, versão 2: conta clientes diferentes (código anônimo do telefone) e só avisa entre 7h e 22h (Cuiabá).
alter table public.storefront_order_rejections_v1 add column if not exists phone_hash text;

drop function if exists public.ops2_order_rejection_alert_claim_v1(integer, integer, integer);
create or replace function public.ops2_order_rejection_alert_claim_v1(
  p_window_minutes integer default 15, p_threshold integer default 3, p_cooldown_minutes integer default 60,
  p_distinct_min integer default 2, p_single_max integer default 6, p_now timestamptz default now())
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_window integer:=greatest(5,least(coalesce(p_window_minutes,15),120));
  v_threshold integer:=greatest(1,least(coalesce(p_threshold,3),100));
  v_cooldown integer:=greatest(5,least(coalesce(p_cooldown_minutes,60),1440));
  v_distinct integer:=greatest(1,least(coalesce(p_distinct_min,2),50));
  v_single integer:=greatest(v_threshold,least(coalesce(p_single_max,6),500));
  v_now timestamptz:=coalesce(p_now,now());
  v_hour integer:=extract(hour from v_now at time zone 'America/Cuiaba')::integer;
  v_count integer;
  v_people integer;
  v_reason text;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('order-rejection-alert',0));
  -- Silêncio de madrugada: só avisa das 7h às 22h (Cuiabá), todos os dias da semana.
  if v_hour<7 or v_hour>=22 then return jsonb_build_object('claim',false,'reason','quiet_hours'); end if;
  select count(*), count(distinct coalesce(phone_hash,id::text)) into v_count, v_people
    from public.storefront_order_rejections_v1 where created_at>=v_now-make_interval(mins=>v_window) and created_at<=v_now;
  -- 3 ou mais recusas de pelo menos 2 clientes diferentes, ou 6 ou mais de uma pessoa só.
  if not ((v_count>=v_threshold and v_people>=v_distinct) or v_count>=v_single) then
    return jsonb_build_object('claim',false,'reason','below_threshold','count',v_count,'people',v_people);
  end if;
  if exists(select 1 from public.order_rejection_alerts_v1 where status in ('claimed','sent') and created_at>=v_now-make_interval(mins=>v_cooldown)) then
    return jsonb_build_object('claim',false,'reason','cooldown','count',v_count,'people',v_people);
  end if;
  select error_code into v_reason from public.storefront_order_rejections_v1
    where created_at>=v_now-make_interval(mins=>v_window) and created_at<=v_now group by error_code order by count(*) desc, error_code limit 1;
  insert into public.order_rejection_alerts_v1(rejection_count,window_minutes,top_reason,status) values(v_count,v_window,v_reason,'claimed') returning id into v_id;
  return jsonb_build_object('claim',true,'alert_id',v_id,'count',v_count,'people',v_people,'minutes',v_window,'reason_code',v_reason);
end;
$function$;

revoke execute on function public.ops2_order_rejection_alert_claim_v1(integer, integer, integer, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.ops2_order_rejection_alert_claim_v1(integer, integer, integer, integer, integer, timestamptz) to service_role;
;
