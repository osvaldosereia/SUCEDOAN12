-- Edição do pedido pelo cliente até a separação (mesmo pedido, mesmo número, mesmo id).
-- Reaproveita a regra de preços/estoque/cestas do checkout: a função de criação ganha um "modo edição"
-- que só liga por uma configuração local da transação (app.vitrine_edit_order_id), que apenas as funções
-- ops3_order_edit_eligibility_v1 e ops3_customer_edit_order_v1 (service_role) definem.

-- 1) Histórico antes/depois (só o servidor lê e grava)
create table if not exists public.order_edit_history_v1 (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  version integer not null,
  source text not null default 'customer',
  before_state jsonb not null,
  after_state jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists order_edit_history_v1_order_idx on public.order_edit_history_v1 (order_id, created_at desc);
alter table public.order_edit_history_v1 enable row level security;
revoke all on table public.order_edit_history_v1 from public, anon, authenticated;
grant all on table public.order_edit_history_v1 to service_role;

-- 2) Modo edição na função base de criação do pedido (troca de texto controlada: cada trecho precisa existir)
do $patch$
declare
  v_def text:=pg_get_functiondef('public.create_vitrine_cart_order_v3_base(text,text,jsonb,jsonb,jsonb)'::regprocedure);
  v_new text;
  v_marker text;
  v_update text;
begin
  if position('v_edit_id' in v_def)>0 then return; end if;
  v_new:=v_def;

  v_marker:=E'  v_order_id uuid:=gen_random_uuid();\n';
  if position(v_marker in v_new)=0 then raise exception 'patch_a_missing'; end if;
  v_new:=replace(v_new,v_marker,v_marker||E'  v_edit_id uuid;\n');

  v_marker:=E'begin\n  -- Older clients do not send a reviewed total yet.';
  if position(v_marker in v_new)=0 then raise exception 'patch_b_missing'; end if;
  v_new:=replace(v_new,v_marker,
    E'begin\n  v_edit_id:=nullif(current_setting(''app.vitrine_edit_order_id'',true),'''')::uuid;\n'
    ||E'  if v_edit_id is not null then v_order_id:=v_edit_id; end if;\n  -- Older clients do not send a reviewed total yet.');

  v_marker:=E'  v_addr:=jsonb_strip_nulls(jsonb_build_object(\n    ''customer_name''';
  if position(v_marker in v_new)=0 then raise exception 'patch_c_missing'; end if;
  v_new:=replace(v_new,v_marker,
    E'  if v_edit_id is not null then\n    select o.order_number into v_order_number from public.orders o where o.id=v_edit_id;\n  end if;\n'||v_marker);

  v_marker:=E'  insert into public.orders(\n    id,customer_id,status,';
  if position(v_marker in v_new)=0 then raise exception 'patch_d_missing'; end if;
  v_update:=E'  if v_edit_id is not null then\n'
    ||E'    update public.orders set\n'
    ||E'      customer_id=v_customer_id,total=round(v_total,2),delivery_address=coalesce(v_addr,''{}''::jsonb),\n'
    ||E'      customer_snapshot=jsonb_strip_nulls(jsonb_build_object(\n'
    ||E'        ''customer_id'',v_customer_id,''name'',nullif(v_customer->>''display_name'',''''),\n'
    ||E'        ''phone_e164'',v_phone,''status'',case when v_customer_id is null then ''new'' else ''registered'' end)),\n'
    ||E'      basket_id=case when array_length(v_basket_names,1)=1 then v_first_basket else null end,\n'
    ||E'      fiscal_subtotal=round(v_fiscal,2),other_expenses=greatest(round(v_total-v_fiscal,2),0),\n'
    ||E'      discount=greatest(round(v_fiscal-v_total,2),0),payment_method=v_payment_code,phone_e164=v_phone,\n'
    ||E'      subtotal=round(v_total,2),\n'
    ||E'      basket_name_snapshot=case when array_length(v_basket_names,1)=1 then v_basket_names[1] else null end,\n'
    ||E'      checkout_snapshot=jsonb_build_object(\n'
    ||E'        ''source'',''vitrine_direct'',''cart'',v_cart,''payment_label'',v_payment_label,\n'
    ||E'        ''delivery'',v_delivery,''customer'',v_customer,''basket_names'',to_jsonb(v_basket_names),\n'
    ||E'        ''separation_plan'',v_sep_rows,''hidden_value_preserved'',true),\n'
    ||E'      updated_at=now()\n'
    ||E'    where id=v_edit_id;\n'
    ||E'    delete from public.order_items where order_id=v_edit_id;\n'
    ||E'  else\n';
  v_new:=replace(v_new,v_marker,v_update||v_marker);

  v_marker:=E'\n  for v_line in select value from jsonb_array_elements(v_item_rows) loop';
  if position(v_marker in v_new)=0 then raise exception 'patch_e_missing'; end if;
  v_new:=replace(v_new,v_marker,E'\n  end if;\n'||v_marker);

  execute v_new;
end
$patch$;

-- 3) Pode editar? Mesma regra "até a separação" do adicionar itens, sem limite de minutos,
--    e só se o pedido refeito hoje com os mesmos itens custar exatamente o que foi combinado.
create or replace function public.ops3_order_edit_eligibility_v1(p_order_id uuid, p_check_prices boolean default true)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_order public.orders%rowtype;
  v_snapshot jsonb;
  v_result jsonb;
  v_new_total numeric;
  v_probe jsonb;
begin
  if p_order_id is null then return jsonb_build_object('ok',false,'eligible',false,'reason','invalid_order_id'); end if;
  select * into v_order from public.orders where id=p_order_id;
  if not found then return jsonb_build_object('ok',false,'eligible',false,'reason','order_not_found'); end if;
  if coalesce(v_order.source,'') not in ('vitrine','storefront_v2') then
    return jsonb_build_object('ok',true,'eligible',false,'reason','order_source_not_supported');
  end if;
  if coalesce(v_order.status,'')<>'storefront_received' then
    return jsonb_build_object('ok',true,'eligible',false,'reason','order_status_closed','status',v_order.status);
  end if;
  if v_order.confirmed_at is not null then return jsonb_build_object('ok',true,'eligible',false,'reason','order_already_confirmed'); end if;
  if v_order.bling_order_id is not null or v_order.bling_synced_at is not null or coalesce(v_order.sync_status,'local')<>'local' then
    return jsonb_build_object('ok',true,'eligible',false,'reason','bling_sync_started');
  end if;
  if exists(select 1 from public.order_separation_assignments_v1 x where x.order_id=p_order_id)
     or exists(select 1 from public.order_separation_items_v1 x where x.order_id=p_order_id)
     or exists(select 1 from public.order_separation_completions_v1 x where x.order_id=p_order_id) then
    return jsonb_build_object('ok',true,'eligible',false,'reason','separation_started');
  end if;
  v_snapshot:=v_order.checkout_snapshot;
  if v_snapshot is null or jsonb_typeof(v_snapshot->'cart')<>'array' or jsonb_array_length(v_snapshot->'cart')=0 then
    return jsonb_build_object('ok',true,'eligible',false,'reason','order_not_editable');
  end if;
  v_result:=jsonb_build_object('ok',true,'eligible',true,'reason','eligible','order_id',v_order.id,
    'order_number',v_order.order_number,'version',coalesce((v_snapshot->>'edit_count')::integer,0));
  if not coalesce(p_check_prices,true) then return v_result; end if;

  -- Prova de preço: refaz o pedido com os itens originais e desfaz tudo no fim.
  begin
    perform set_config('app.vitrine_edit_order_id',p_order_id::text,true);
    perform public.release_vitrine_order_stock_v1(p_order_id);
    v_probe:=public.create_vitrine_cart_order_v3_base(
      v_order.phone_e164,coalesce(v_snapshot->>'payment_label',''),v_snapshot->'cart',
      coalesce(v_snapshot->'customer','{}'::jsonb)-'expected_total_cents',coalesce(v_snapshot->'delivery','{}'::jsonb));
    v_new_total:=(v_probe->>'total')::numeric;
    raise exception 'edit_probe_done';
  exception when others then
    if sqlerrm<>'edit_probe_done' then
      perform set_config('app.vitrine_edit_order_id','',true);
      return jsonb_build_object('ok',true,'eligible',false,'reason','edit_probe_failed','detail',left(sqlerrm,120));
    end if;
  end;
  perform set_config('app.vitrine_edit_order_id','',true);
  if v_new_total is distinct from v_order.total then
    return jsonb_build_object('ok',true,'eligible',false,'reason','prices_changed','current_total',v_order.total,'recalculated_total',v_new_total);
  end if;
  return v_result;
end;
$function$;

-- 4) Salva a edição: trava o pedido, refaz com as regras do checkout e guarda antes/depois
create or replace function public.ops3_customer_edit_order_v1(
  p_order_id uuid, p_expected_version integer, p_phone text, p_payment_method text,
  p_items jsonb, p_customer_snapshot jsonb, p_delivery jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_order public.orders%rowtype;
  v_elig jsonb;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_reservation jsonb;
  v_version integer;
  v_error text;
begin
  perform pg_advisory_xact_lock(hashtextextended('customer-order-edit:'||coalesce(p_order_id::text,''),0));
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then return jsonb_build_object('ok',false,'error','order_not_found'); end if;
  v_elig:=public.ops3_order_edit_eligibility_v1(p_order_id,false);
  if coalesce((v_elig->>'eligible')::boolean,false) is not true then
    return jsonb_build_object('ok',false,'error',coalesce(v_elig->>'reason','not_eligible'));
  end if;
  v_version:=coalesce((v_order.checkout_snapshot->>'edit_count')::integer,0);
  if p_expected_version is distinct from v_version then
    return jsonb_build_object('ok',false,'error','order_edit_version_changed');
  end if;

  v_before:=jsonb_build_object('total',v_order.total,'payment_method',v_order.payment_method,
    'delivery_address',v_order.delivery_address,'checkout_snapshot',v_order.checkout_snapshot,
    'items',coalesce((select jsonb_agg(jsonb_build_object('product_id',i.product_id,'name',i.name_snapshot,
       'quantity',i.quantity,'unit_price',i.unit_price,'line_total',i.line_total,'metadata',i.metadata) order by i.created_at,i.id)
       from public.order_items i where i.order_id=p_order_id),'[]'::jsonb));

  perform set_config('app.vitrine_edit_order_id',p_order_id::text,true);
  perform public.release_vitrine_order_stock_v1(p_order_id);
  v_result:=public.create_vitrine_cart_order_v3_base(p_phone,p_payment_method,p_items,p_customer_snapshot,p_delivery);
  v_reservation:=public.reserve_vitrine_order_stock_v1(p_order_id);
  if coalesce((v_reservation->>'ok')::boolean,false) is not true then
    v_error:=coalesce(nullif(v_reservation->>'error',''),'stock_reservation_failed');
    raise exception '%',v_error using errcode='P0001',detail=v_reservation::text;
  end if;
  if p_customer_snapshot ? 'expected_total_cents' and coalesce((v_reservation->>'manual_replacement_count')::integer,0)>0 then
    raise exception 'checkout_stock_changed';
  end if;
  perform set_config('app.vitrine_edit_order_id','',true);

  update public.orders
     set checkout_snapshot=checkout_snapshot||jsonb_build_object('edit_count',v_version+1,'last_edited_at',now(),'edited_by','customer')
   where id=p_order_id;

  select * into v_order from public.orders where id=p_order_id;
  v_after:=jsonb_build_object('total',v_order.total,'payment_method',v_order.payment_method,
    'delivery_address',v_order.delivery_address,'checkout_snapshot',v_order.checkout_snapshot,
    'items',coalesce((select jsonb_agg(jsonb_build_object('product_id',i.product_id,'name',i.name_snapshot,
       'quantity',i.quantity,'unit_price',i.unit_price,'line_total',i.line_total,'metadata',i.metadata) order by i.created_at,i.id)
       from public.order_items i where i.order_id=p_order_id),'[]'::jsonb));
  insert into public.order_edit_history_v1(order_id,version,source,before_state,after_state)
  values(p_order_id,v_version+1,'customer',v_before,v_after);

  return v_result||jsonb_build_object('edited',true,'edit_version',v_version+1,
    'stock_reserved',coalesce(v_reservation->>'status','reserved')<>'manual_replacement_pending',
    'reservation_status',coalesce(v_reservation->>'status','reserved'),
    'manual_replacement_count',coalesce(nullif(v_reservation->>'manual_replacement_count','')::integer,0));
end;
$function$;

revoke execute on function public.ops3_order_edit_eligibility_v1(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.ops3_customer_edit_order_v1(uuid, integer, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.ops3_order_edit_eligibility_v1(uuid, boolean) to service_role;
grant execute on function public.ops3_customer_edit_order_v1(uuid, integer, text, text, jsonb, jsonb, jsonb) to service_role;
