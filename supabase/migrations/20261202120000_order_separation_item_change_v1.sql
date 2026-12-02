-- Corrigir uma conferência da separação: trocar um produto já marcado entre Encontrado e Não encontrado
-- (também desfaz uma substituição). Antes só dava para marcar uma vez ("item_already_checked").
create or replace function public.ops2_admin_change_order_separation_item_v1(
  p_order_id uuid, p_order_item_id uuid, p_new_state text,
  p_expected_order_updated_at timestamptz, p_separator_key text
) returns jsonb
language plpgsql security definer set search_path to 'public','pg_temp'
as $function$
declare
  v_order public.orders%rowtype;
  v_item public.order_items%rowtype;
  v_sep public.order_separation_items_v1%rowtype;
  v_prod public.products%rowtype;
  v_res public.vitrine_stock_reservations%rowtype;
  v_state text := lower(trim(coalesce(p_new_state,'')));
  v_separator text := nullif(lower(trim(coalesce(p_separator_key,''))),'');
  v_now timestamptz := now();
  v_sub jsonb;
  v_prev text;
  v_cur_pid uuid;
  v_orig_pid uuid;
  v_reactivated boolean := false;
  v_result jsonb;
begin
  if p_order_id is null or p_order_item_id is null then return jsonb_build_object('ok',false,'error','invalid_order_item'); end if;
  if v_state not in ('separated','missing') then return jsonb_build_object('ok',false,'error','invalid_separation_state'); end if;
  if v_separator = 'claudenil' then v_separator := 'claudio'; end if;
  if v_separator is null or v_separator not in ('jose','claudio','kelly','jovenil') then return jsonb_build_object('ok',false,'error','invalid_separator'); end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then return jsonb_build_object('ok',false,'error','order_not_found'); end if;
  if v_order.status not in ('confirmed','processing') then return jsonb_build_object('ok',false,'error','order_not_in_separation','status',v_order.status); end if;
  if p_expected_order_updated_at is null or v_order.updated_at is distinct from p_expected_order_updated_at then
    return jsonb_build_object('ok',false,'error','stale_order_version','order_updated_at',v_order.updated_at);
  end if;
  if exists (select 1 from public.order_separation_completions_v1 where order_id = p_order_id) then
    return jsonb_build_object('ok',false,'error','separation_already_completed');
  end if;

  select * into v_item from public.order_items where id = p_order_item_id and order_id = p_order_id and quantity > 0 for update;
  if not found then return jsonb_build_object('ok',false,'error','order_item_not_found'); end if;
  select * into v_sep from public.order_separation_items_v1 where order_id = p_order_id and order_item_id = p_order_item_id for update;
  if not found or v_sep.state = 'pending' then return jsonb_build_object('ok',false,'error','item_not_checked_yet'); end if;

  v_prev := v_sep.state;
  v_sub := v_item.metadata -> 'separation_substitution';
  if v_sub is null and v_prev = v_state then
    return jsonb_build_object('ok',true,'status','unchanged','state',v_state,'order_item_id',p_order_item_id,'order_updated_at',v_order.updated_at);
  end if;

  -- 1) desfaz a substituição, se houver: devolve o produto original ao item e solta a reserva do substituto
  if v_sub is not null then
    v_cur_pid := v_item.product_id;
    v_orig_pid := nullif(v_sub->>'original_product_id','')::uuid;
    select * into v_res from public.vitrine_stock_reservations where order_id = p_order_id and product_id = v_cur_pid for update;
    if found then
      if v_res.status = 'consumed' then return jsonb_build_object('ok',false,'error','replacement_stock_already_consumed'); end if;
      if v_res.status = 'reserved' then
        if v_res.quantity > v_item.quantity then
          update public.vitrine_stock_reservations set quantity = quantity - v_item.quantity, updated_at = v_now where id = v_res.id;
        else
          update public.vitrine_stock_reservations set status = 'released', released_at = v_now, consumed_at = null, updated_at = v_now where id = v_res.id;
        end if;
      end if;
    end if;
    update public.order_items
       set product_id = v_orig_pid,
           sku_snapshot = coalesce(v_sub->>'original_sku', sku_snapshot),
           name_snapshot = coalesce(v_sub->>'original_name', name_snapshot),
           metadata = ((coalesce(metadata,'{}'::jsonb) - 'separation_substitution')
             || jsonb_build_object('image_url', coalesce(nullif(v_sub->>'original_image_url',''), metadata->>'image_url')))
             || case when coalesce(metadata->>'history_kind','') = 'basket_component' and nullif(v_sub->>'original_preassembled_units','') is not null
                     then jsonb_build_object('preassembled_units', (v_sub->>'original_preassembled_units')::numeric) else '{}'::jsonb end
     where id = p_order_item_id;
    select * into v_item from public.order_items where id = p_order_item_id;
  end if;

  -- 2) grava o novo estado
  v_result := public.ops2_set_order_separation_item_v2(p_order_id, p_order_item_id, v_state, p_expected_order_updated_at, v_separator);
  if coalesce((v_result->>'ok')::boolean,false) is not true then
    raise exception 'separation_change_failed:%', coalesce(v_result->>'error','unknown');
  end if;

  if v_item.product_id is not null then
    if v_state = 'missing' then
      update public.products set is_active = false where id = v_item.product_id;
      -- só solta a reserva se ela ainda estava ativa para este item (vindo de Encontrado, sem substituição)
      if v_prev = 'separated' and v_sub is null then
        select * into v_res from public.vitrine_stock_reservations where order_id = p_order_id and product_id = v_item.product_id for update;
        if found and v_res.status = 'reserved' then
          if v_res.quantity > v_item.quantity then
            update public.vitrine_stock_reservations set quantity = quantity - v_item.quantity, updated_at = v_now where id = v_res.id;
          else
            update public.vitrine_stock_reservations set status = 'released', released_at = v_now, consumed_at = null, updated_at = v_now where id = v_res.id;
          end if;
        end if;
      end if;
    else
      -- Encontrado de novo: reativa o produto que a própria separação inativou e devolve a reserva
      select * into v_prod from public.products where id = v_item.product_id for update;
      if found and v_prod.is_active is not true and coalesce(v_prod.stock,0) > 0
         and v_prod.updated_at >= v_sep.changed_at - interval '10 seconds' then
        update public.products set is_active = true where id = v_item.product_id;
        v_reactivated := true;
      end if;
      if v_prev = 'missing' or v_sub is not null then
        select * into v_res from public.vitrine_stock_reservations where order_id = p_order_id and product_id = v_item.product_id for update;
        if found then
          if v_res.status = 'reserved' then
            update public.vitrine_stock_reservations set quantity = quantity + v_item.quantity, updated_at = v_now where id = v_res.id;
          elsif v_res.status = 'released' then
            update public.vitrine_stock_reservations
               set status = 'reserved', quantity = v_item.quantity, released_at = null, consumed_at = null,
                   expires_at = greatest(expires_at, v_now + interval '2 hours'), updated_at = v_now
             where id = v_res.id;
          end if;
        else
          insert into public.vitrine_stock_reservations(order_id, product_id, quantity, status, created_at, updated_at, expires_at)
          values (p_order_id, v_item.product_id, v_item.quantity, 'reserved', v_now, v_now, v_now + interval '2 hours');
        end if;
      end if;
    end if;
  end if;

  return jsonb_build_object('ok',true,'status','changed','state',v_state,'previous_state',v_prev,'undone_substitution',v_sub is not null,
    'product_reactivated',v_reactivated,'order_item_id',p_order_item_id,'order_updated_at',v_result->'order_updated_at');
end;
$function$;

revoke all on function public.ops2_admin_change_order_separation_item_v1(uuid,uuid,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.ops2_admin_change_order_separation_item_v1(uuid,uuid,text,timestamptz,text) to service_role;
