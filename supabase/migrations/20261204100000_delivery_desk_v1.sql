-- Mesa de entregas (busca pelo código do pedido), busca sem maiúscula/acento e relatório de pós-venda.


-- ============================================================================
-- 0) Pedido com produto "não encontrado" não conseguia sair para entrega nem ser entregue:
--    o gatilho tentava consumir de novo o estoque e parava na reserva liberada do item que faltou.
--    Agora, se não sobrou reserva para consumir (as outras já foram consumidas na separação), segue normalmente.
-- ============================================================================
create or replace function public.sync_vitrine_order_stock_reservation_v1()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_result jsonb;
  v_error text;
begin
  if new.source='vitrine' and (tg_op='INSERT' or old.status is distinct from new.status) then
    if new.status='ready' and exists (
      select 1 from public.order_separation_completions_v1 c
      where c.order_id=new.id and coalesce((c.metadata->>'stock_applied')::boolean,false)=true
    ) then
      return new;
    end if;
    if new.status in ('out_for_delivery','delivered')
       and not exists (select 1 from public.vitrine_stock_reservations r where r.order_id=new.id and r.status='reserved')
       and exists (select 1 from public.vitrine_stock_reservations r where r.order_id=new.id and r.status='consumed') then
      return new;
    end if;
    if new.status in ('processing','ready','out_for_delivery','delivered') then
      v_result:=public.consume_vitrine_order_stock_v1(new.id);
      if coalesce((v_result->>'ok')::boolean,false) is not true then
        v_error:=coalesce(nullif(v_result->>'error',''),'unknown');
        raise exception 'order_stock_consume_failed:%',v_error using errcode='P0001';
      end if;
    elsif new.status in ('cancelled','returned') then
      perform public.release_vitrine_order_stock_v1(new.id);
    end if;
  end if;
  return new;
end;
$function$;

-- ============================================================================
-- 1) Busca sem maiúscula, minúscula nem acento
-- ============================================================================
create or replace function public.norm_search(p_text text)
returns text
language sql
immutable
parallel safe
set search_path = 'pg_catalog'
as $function$
  select lower(translate(coalesce(p_text, ''),
    'ÁÀÂÃÄÅÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÝÇÑáàâãäåéèêëíìîïóòôõöúùûüýÿçñ',
    'AAAAAAEEEEIIIIOOOOOUUUUYCNaaaaaaeeeeiiiiooooouuuuyycn'));
$function$;

alter table public.products add column if not exists search_norm text
  generated always as (public.norm_search(coalesce(name,'') || ' ' || coalesce(brand,'') || ' ' || coalesce(sku,'') || ' ' || coalesce(gtin,''))) stored;
alter table public.customers add column if not exists search_norm text
  generated always as (public.norm_search(coalesce(name,'') || ' ' || coalesce(primary_whatsapp_e164,'') || ' ' || coalesce(cpf_cnpj,''))) stored;
alter table public.orders add column if not exists search_norm text
  generated always as (public.norm_search(coalesce(order_number,'') || ' ' || coalesce(phone_e164,'') || ' ' || coalesce(customer_snapshot->>'name','') || ' ' || coalesce(delivery_address->>'street','') || ' ' || coalesce(delivery_address->>'district',''))) stored;
alter table public.sales_quotes add column if not exists search_norm text
  generated always as (public.norm_search(coalesce(quote_number,'') || ' ' || coalesce(client_name,'') || ' ' || coalesce(client_document,''))) stored;

-- ============================================================================
-- 2) Foto da frente da casa sem depender de rota nem de entregador
-- ============================================================================
alter table public.customer_address_reference_photos_v1 alter column stop_id drop not null;
alter table public.customer_address_reference_photos_v1 alter column driver_id drop not null;
alter table public.customer_address_reference_photos_v1 add column if not exists uploaded_by text;

-- ============================================================================
-- 3) Achar o pedido pelo código (letras e números, sem diferenciar maiúscula)
-- ============================================================================
create or replace function public.ops_desk_find_orders_v1(p_code text)
returns setof uuid
language sql
stable
security definer
set search_path = 'public', 'pg_temp'
as $function$
  with wanted as (select regexp_replace(lower(coalesce(p_code, '')), '[^a-z0-9]', '', 'g') as code)
  select o.id
    from public.orders o, wanted w
   where length(w.code) >= 3
     and (
       regexp_replace(lower(o.order_number), '[^a-z0-9]', '', 'g') = w.code
       or exists (
         select 1 from public.order_public_snapshots_v1 s
          where s.order_id = o.id
            and regexp_replace(lower(coalesce(s.public_code, '')), '[^a-z0-9]', '', 'g') = w.code
       )
     )
   order by o.created_at desc
   limit 5;
$function$;

-- ============================================================================
-- 4) Endereço do cliente ligado ao pedido (para guardar a foto da frente da casa)
-- ============================================================================
create or replace function public.ops_desk_ensure_order_address_v1(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_order public.orders%rowtype;
  v_doc jsonb;
  v_street text; v_number text; v_neighborhood text; v_city text; v_state text; v_postal text;
  v_address_id uuid;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.delivery_customer_address_id is not null then return v_order.delivery_customer_address_id; end if;
  if v_order.customer_id is null then raise exception 'order_customer_required'; end if;

  v_doc := coalesce(v_order.delivery_address, '{}'::jsonb);
  v_street := coalesce(nullif(trim(v_doc->>'street'), ''), nullif(trim(v_doc->>'address_line'), ''));
  v_number := nullif(trim(v_doc->>'number'), '');
  v_neighborhood := nullif(trim(coalesce(v_doc->>'neighborhood', v_doc->>'district')), '');
  v_city := nullif(trim(v_doc->>'city'), '');
  v_state := nullif(upper(trim(v_doc->>'state')), '');
  v_postal := nullif(trim(coalesce(v_doc->>'postal_code', v_doc->>'zip_code')), '');
  if v_street is null then raise exception 'order_address_missing'; end if;

  select a.id into v_address_id
    from public.customer_addresses a
   where a.customer_id = v_order.customer_id and a.is_active
     and lower(trim(coalesce(a.street, ''))) = lower(v_street)
     and lower(trim(coalesce(a.number, ''))) = lower(coalesce(v_number, ''))
     and lower(trim(coalesce(a.neighborhood, ''))) = lower(coalesce(v_neighborhood, ''))
     and lower(trim(coalesce(a.city, ''))) = lower(coalesce(v_city, ''))
   order by a.is_default desc, a.updated_at desc
   limit 1 for update;

  if v_address_id is null then
    insert into public.customer_addresses(customer_id, label, street, number, complement, neighborhood, city, state,
      postal_code, reference, is_default, is_active)
    values (v_order.customer_id,
      coalesce(nullif(trim(v_doc->>'label'), ''), nullif(concat_ws(', ', v_street, v_number, v_neighborhood), ''), 'Endereço do pedido'),
      v_street, v_number, nullif(trim(v_doc->>'complement'), ''), v_neighborhood, v_city, v_state,
      v_postal, nullif(trim(v_doc->>'reference'), ''), false, true)
    returning id into v_address_id;
  end if;

  -- Pedido ainda em separação: não mexe nele (a separação confere a versão do pedido).
  if v_order.status not in ('storefront_received', 'created', 'confirmed', 'processing') then
    update public.orders set delivery_customer_address_id = v_address_id
     where id = p_order_id and delivery_customer_address_id is null;
  end if;
  return v_address_id;
end;
$function$;

-- ============================================================================
-- 5) Confirmar a entrega com a forma de pagamento (sem exigir nota fiscal autorizada)
-- ============================================================================
create or replace function public.ops_desk_deliver_order_v1(p_order_id uuid, p_method text, p_operator text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders%rowtype;
  v_method text := lower(trim(coalesce(p_method, '')));
  v_operator text := coalesce(left(nullif(trim(coalesce(p_operator, '')), ''), 80), 'Entregador');
  v_expected bigint;
  v_existing public.order_payment_settlements%rowtype;
  v_existing_method text;
  v_existing_amount bigint;
  v_settlement_id uuid;
  v_now timestamptz := now();
begin
  if p_order_id is null then raise exception 'invalid_order'; end if;
  if v_method not in ('pix', 'cash', 'credit_card', 'food_card', 'meal_card', 'other') then raise exception 'invalid_payment_method'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.status = 'delivered' then
    return jsonb_build_object('ok', true, 'order_id', p_order_id, 'status', 'delivered', 'already_delivered', true);
  end if;

  if v_order.status = 'ready' then
    perform public.ops4_start_dispatch_v1(p_order_id, v_operator, 'dispatch-v4:' || p_order_id::text);
    select * into v_order from public.orders where id = p_order_id for update;
  end if;
  if v_order.status <> 'out_for_delivery' then raise exception 'order_not_out_for_delivery'; end if;

  v_expected := round(coalesce(v_order.total, 0) * 100)::bigint;
  if v_expected <= 0 then raise exception 'invalid_order_total'; end if;

  select * into v_existing from public.order_payment_settlements where order_id = p_order_id;
  if found then
    select method, amount_cents into v_existing_method, v_existing_amount
      from public.order_payment_parts where settlement_id = v_existing.id order by sequence limit 1;
    if v_existing.status not in ('captured', 'synced', 'needs_review')
       or v_existing.expected_total_cents <> v_expected
       or v_existing.captured_total_cents <> v_expected
       or v_existing_method is distinct from v_method
       or v_existing_amount is distinct from v_expected
       or (select count(*) from public.order_payment_parts where settlement_id = v_existing.id) <> 1 then
      raise exception 'payment_already_captured';
    end if;
    v_settlement_id := v_existing.id;
  else
    insert into public.order_payment_settlements(
      order_id, status, expected_total_cents, captured_total_cents, planned_method,
      operator_label, source, bling_sync_state, idempotency_key, metadata, captured_at
    ) values (
      p_order_id, 'captured', v_expected, v_expected, v_order.payment_method,
      v_operator, 'delivery', 'blocked_homologation', 'delivery-desk-v1:' || p_order_id::text,
      jsonb_build_object('captured_order_status', v_order.status, 'flow', 'delivery_desk_v1'), v_now
    ) returning id into v_settlement_id;
    insert into public.order_payment_parts(settlement_id, sequence, method, amount_cents, detail)
    values (v_settlement_id, 1, v_method, v_expected, '{}'::jsonb);
  end if;

  -- Tentativa anterior que não deu certo fica encerrada: o pedido foi entregue.
  update public.order_delivery_return_cases
     set status = 'closed', closed_at = v_now, final_disposition = 'redelivery',
         resolution = 'Entregue em nova tentativa', resolution_ref = 'delivery_desk_v1'
   where order_id = p_order_id and status in ('returning', 'returned_review', 'returned_redelivery');

  update public.orders set status = 'delivered', delivered_at = coalesce(delivered_at, v_now), updated_at = v_now where id = p_order_id;
  insert into public.order_fiscal_controls(order_id) values (p_order_id) on conflict (order_id) do nothing;
  update public.order_fiscal_controls
     set delivery_status = 'delivered', delivery_confirmed_at = coalesce(delivery_confirmed_at, v_now), updated_at = v_now
   where order_id = p_order_id;

  perform public.ops_sync_delivery_stop_v1(p_order_id, 'delivered');
  perform public.ops2_refresh_order_public_snapshot_v1(p_order_id);
  begin
    perform public.ops_record_event_v1(
      'order', 'order.delivered', 'Entrega e pagamento confirmados.', 'human', 'order', p_order_id::text, p_order_id::text,
      null, v_operator, 'dona_antonia', 'info',
      jsonb_build_object('settlement_id', v_settlement_id, 'payment_method', v_method, 'amount_cents', v_expected, 'flow', 'delivery_desk_v1'),
      null, 'order-delivered-desk:' || p_order_id::text, now()
    );
  exception when others then null;
  end;

  return jsonb_build_object('ok', true, 'order_id', p_order_id, 'status', 'delivered', 'settlement_id', v_settlement_id,
    'payment_method', v_method, 'amount_cents', v_expected, 'already_delivered', false);
end;
$function$;

-- ============================================================================
-- 6) Entrega que não deu certo (cliente não estava / cliente cancelou)
-- ============================================================================
create or replace function public.ops_desk_register_failure_v1(
  p_order_id uuid, p_reason_code text, p_reason_label text, p_note text default null, p_operator text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders%rowtype;
  v_case public.order_delivery_return_cases%rowtype;
  v_attempt integer;
  v_code text := lower(trim(coalesce(p_reason_code, '')));
  v_label text := left(nullif(trim(coalesce(p_reason_label, '')), ''), 120);
  v_note text := left(nullif(trim(coalesce(p_note, '')), ''), 300);
  v_operator text := coalesce(left(nullif(trim(coalesce(p_operator, '')), ''), 80), 'Entregador');
begin
  if p_order_id is null then raise exception 'invalid_order'; end if;
  if v_code not in ('customer_absent', 'customer_refused', 'address_not_found', 'other') then raise exception 'invalid_failure_reason'; end if;
  if v_label is null then raise exception 'invalid_failure_reason'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.status = 'delivered' then raise exception 'order_already_delivered'; end if;
  if v_order.status = 'ready' then
    perform public.ops4_start_dispatch_v1(p_order_id, v_operator, 'dispatch-v4:' || p_order_id::text);
    select * into v_order from public.orders where id = p_order_id for update;
  end if;
  if v_order.status <> 'out_for_delivery' then raise exception 'order_not_in_delivery'; end if;

  select * into v_case from public.order_delivery_return_cases
   where order_id = p_order_id and status in ('returning', 'returned_review')
   order by failed_at desc limit 1 for update;
  if found then
    update public.order_delivery_return_cases
       set reason_code = v_code, reason_label = v_label, note = coalesce(v_note, note)
     where id = v_case.id;
    return jsonb_build_object('ok', true, 'order_id', p_order_id, 'case_id', v_case.id, 'status', 'failed', 'already_failed', true);
  end if;

  select coalesce(max(attempt_number), 0) + 1 into v_attempt from public.order_delivery_return_cases where order_id = p_order_id;
  insert into public.order_delivery_return_cases(
    order_id, attempt_number, reason_code, reason_label, note, status,
    recommended_disposition, failed_by, idempotency_key, metadata
  ) values (
    p_order_id, v_attempt, v_code, v_label, v_note, 'returning',
    case when v_code = 'customer_refused' then 'review' else 'redelivery' end, v_operator,
    'delivery-return:' || p_order_id::text || ':' || v_attempt::text,
    jsonb_build_object('stock_already_consumed', true, 'return_stock_to_general_automatically', false, 'flow', 'delivery_desk_v1')
  ) returning * into v_case;

  update public.ops_delivery_stops
     set status = 'failed', failed_at = coalesce(failed_at, now()), failure_reason = v_label, updated_at = now()
   where order_id = p_order_id and status in ('planned', 'out_for_delivery');
  perform public.ops_sync_delivery_stop_v1(p_order_id, 'out_for_delivery');

  begin
    perform public.ops_record_event_v1(
      'delivery', 'delivery.failed', 'Entrega não concluída.', 'human', 'order', p_order_id::text, p_order_id::text,
      null, v_operator, 'dona_antonia', 'warning',
      jsonb_build_object('case_id', v_case.id, 'attempt_number', v_attempt, 'reason_code', v_code, 'flow', 'delivery_desk_v1'),
      null, 'delivery-failed:' || v_case.id::text, now()
    );
  exception when others then null;
  end;
  insert into public.admin_audit_logs(admin_user_id, action, entity_type, entity_id, details)
  values (null, 'delivery.order_not_delivered', 'order', p_order_id::text,
    jsonb_build_object('case_id', v_case.id, 'reason_code', v_code, 'reason', v_label, 'operator', v_operator));

  return jsonb_build_object('ok', true, 'order_id', p_order_id, 'case_id', v_case.id, 'attempt_number', v_attempt, 'status', 'failed');
end;
$function$;

-- ============================================================================
-- 7) Mudar só a data da entrega
-- ============================================================================
create or replace function public.ops_desk_change_delivery_date_v1(p_order_id uuid, p_date date, p_operator text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order public.orders%rowtype;
  v_previous text;
  v_operator text := coalesce(left(nullif(trim(coalesce(p_operator, '')), ''), 80), 'Entregador');
begin
  if p_order_id is null or p_date is null then raise exception 'invalid_delivery_date'; end if;
  if extract(dow from p_date) = 0 then raise exception 'delivery_not_available_sunday'; end if;
  if p_date < (now() at time zone 'America/Cuiaba')::date then raise exception 'delivery_date_in_past'; end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.status in ('delivered', 'cancelled') then raise exception 'order_not_reschedulable'; end if;

  v_previous := v_order.checkout_snapshot->'delivery'->>'date';
  update public.orders
     set checkout_snapshot = jsonb_set(
           coalesce(checkout_snapshot, '{}'::jsonb), '{delivery}',
           case when jsonb_typeof(checkout_snapshot->'delivery') = 'object'
             then (checkout_snapshot->'delivery') || jsonb_build_object('date', p_date::text)
             else jsonb_build_object('date', p_date::text) end, true),
         updated_at = now()
   where id = p_order_id;
  perform public.ops2_refresh_order_public_snapshot_v1(p_order_id);

  insert into public.admin_audit_logs(admin_user_id, action, entity_type, entity_id, details)
  values (null, 'delivery.date_changed', 'order', p_order_id::text,
    jsonb_build_object('previous_date', v_previous, 'date', p_date, 'operator', v_operator, 'flow', 'delivery_desk_v1'));

  return jsonb_build_object('ok', true, 'order_id', p_order_id, 'previous_date', v_previous, 'date', p_date);
end;
$function$;

-- ============================================================================
-- 8) Controle de mensagens da mesa (aviso de próxima entrega e agradecimento) para não repetir
-- ============================================================================
create table if not exists public.delivery_desk_events_v1 (
  order_id uuid not null,
  kind text not null check (kind in ('next_notice', 'thanks', 'location_request')),
  status text not null default 'sending' check (status in ('sending', 'accepted', 'failed', 'skipped')),
  provider_message_id text,
  detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (order_id, kind)
);
alter table public.delivery_desk_events_v1 enable row level security;
revoke all on public.delivery_desk_events_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.delivery_desk_events_v1 to service_role;

-- ============================================================================
-- 9) Relatório de pós-venda: quem comprou em cada dia
-- ============================================================================
create or replace function public.ops_postsale_report_v1(p_from date, p_to date)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  with sold as (
    select o.id, o.order_number, o.total, o.status, o.payment_method, o.created_at, o.delivered_at, o.customer_id,
           o.conversation_id, o.phone_e164,
           coalesce(nullif(o.customer_snapshot->>'name', ''), nullif(o.customer_snapshot->>'display_name', '')) as snapshot_name,
           o.checkout_snapshot->'delivery'->>'date' as delivery_date,
           row_number() over (partition by o.customer_id order by o.created_at) as nth,
           count(*) over (partition by o.customer_id) as customer_orders,
           lag(o.created_at) over (partition by o.customer_id order by o.created_at) as previous_at
      from public.orders o
     where o.status <> 'cancelled'
       and o.source in ('vitrine', 'storefront_v2', 'manual_whatsapp', 'papoai', 'reorder')
  ), picked as (
    select s.*, (s.created_at at time zone 'America/Cuiaba')::date as day
      from sold s
     where (s.created_at at time zone 'America/Cuiaba')::date between p_from and p_to
  )
  select jsonb_build_object('orders', coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'order_number', p.order_number, 'total', p.total, 'status', p.status,
    'payment_method', p.payment_method, 'created_at', p.created_at, 'delivered_at', p.delivered_at,
    'day', p.day, 'delivery_date', p.delivery_date,
    'customer_id', p.customer_id, 'conversation_id', p.conversation_id,
    'phone', coalesce(c.primary_whatsapp_e164, p.phone_e164),
    'name', coalesce(nullif(c.name, ''), p.snapshot_name, 'Cliente'),
    'nth', case when p.customer_id is null then null else p.nth end,
    'customer_orders', case when p.customer_id is null then null else p.customer_orders end,
    'previous_at', p.previous_at,
    'marketing_opt_in', c.marketing_opt_in,
    'has_document', coalesce(length(regexp_replace(coalesce(c.cpf_cnpj, ''), '\D', '', 'g')) in (11, 14), false)
  ) order by p.created_at desc), '[]'::jsonb))
  from picked p left join public.customers c on c.id = p.customer_id;
$function$;

-- Só o servidor (service_role) chama estas funções.
revoke all on function public.ops_desk_find_orders_v1(text) from public, anon, authenticated;
revoke all on function public.ops_desk_ensure_order_address_v1(uuid) from public, anon, authenticated;
revoke all on function public.ops_desk_deliver_order_v1(uuid, text, text) from public, anon, authenticated;
revoke all on function public.ops_desk_register_failure_v1(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.ops_desk_change_delivery_date_v1(uuid, date, text) from public, anon, authenticated;
revoke all on function public.ops_postsale_report_v1(date, date) from public, anon, authenticated;
grant execute on function public.ops_desk_find_orders_v1(text) to service_role;
grant execute on function public.ops_desk_ensure_order_address_v1(uuid) to service_role;
grant execute on function public.ops_desk_deliver_order_v1(uuid, text, text) to service_role;
grant execute on function public.ops_desk_register_failure_v1(uuid, text, text, text, text) to service_role;
grant execute on function public.ops_desk_change_delivery_date_v1(uuid, date, text) to service_role;
grant execute on function public.ops_postsale_report_v1(date, date) to service_role;
