-- Cesta compartilhada por código (2 letras e 2 números). O código guarda os produtos e o preço por 3 dias.
-- Não guarda nada de quem compartilhou. O navegador nunca lê esta tabela direto.
create table if not exists public.shared_baskets_v1 (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[A-HJKMNPR-Z]{2}[0-9]{2}$'),
  retired boolean not null default false,
  basket_id uuid not null references public.basket_templates(id) on delete cascade,
  size_key text not null,
  composition_number integer not null default 1,
  components jsonb not null check (jsonb_typeof(components) = 'array'),
  price_cents integer not null check (price_cents > 0),
  fingerprint text not null,
  valid_on date not null,
  share_count integer not null default 1,
  open_count integer not null default 0,
  last_opened_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists shared_baskets_code_idx on public.shared_baskets_v1 (code) where not retired;
create index if not exists shared_baskets_created_idx on public.shared_baskets_v1 (created_at desc);
alter table public.shared_baskets_v1 enable row level security;
revoke all on public.shared_baskets_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.shared_baskets_v1 to service_role;

-- Cria o código. A mesma cesta, com o mesmo preço e a mesma validade, usa o mesmo código.
-- p_valid_on vem preenchido quando a cesta já veio de um código: compartilhar de novo não estica o prazo.
create or replace function public.shared_basket_create_v1(
  p_basket_id uuid, p_size_key text, p_composition_number integer, p_components jsonb, p_price_cents integer, p_valid_on date default null
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'America/Cuiaba')::date;
  v_valid date := least(coalesce(p_valid_on, v_today + 3), v_today + 3);
  v_letters constant text := 'ABCDEFGHJKMNPRSTUVWXYZ';
  v_components jsonb;
  v_fingerprint text;
  v_code text;
begin
  if v_valid < v_today then raise exception 'shared_basket_expired'; end if;
  if jsonb_typeof(p_components) is distinct from 'array' or jsonb_array_length(p_components) not between 1 and 200 then
    raise exception 'shared_basket_invalid';
  end if;
  -- O nome do grupo vai junto: se a cesta for salva de novo no Admin, as posições mudam de número.
  select jsonb_agg(jsonb_build_object(
      'position_id', pos.id, 'label', pos.label,
      'options', (select coalesce(jsonb_agg(jsonb_build_object('product_id', o.value->>'product_id', 'quantity', (o.value->>'quantity')::integer) order by o.value->>'product_id'), '[]'::jsonb)
                  from jsonb_array_elements(c.value->'options') o where (o.value->>'quantity')::integer > 0)
    ) order by pos.sort_order, pos.id)
  into v_components
  from jsonb_array_elements(p_components) c
  join public.basket_mold_positions pos on pos.id::text = c.value->>'position_id'
  join public.basket_molds mold on mold.id = pos.mold_id and mold.basket_id = p_basket_id;
  if v_components is null or not exists (select 1 from jsonb_array_elements(v_components) c where jsonb_array_length(c->'options') > 0) then
    raise exception 'shared_basket_invalid';
  end if;
  v_fingerprint := md5(concat_ws('|', p_basket_id, p_composition_number, p_price_cents, v_components::text));

  perform pg_advisory_xact_lock(hashtextextended('shared-basket-code', 0));
  update public.shared_baskets_v1 set share_count = share_count + 1
   where fingerprint = v_fingerprint and valid_on = v_valid and not retired
   returning code into v_code;
  if v_code is not null then return jsonb_build_object('code', v_code, 'valid_on', v_valid); end if;

  for attempt in 1..60 loop
    v_code := substr(v_letters, 1 + floor(random() * length(v_letters))::integer, 1)
      || substr(v_letters, 1 + floor(random() * length(v_letters))::integer, 1)
      || lpad(floor(random() * 100)::integer::text, 2, '0');
    -- Código vencido há mais de 90 dias pode ser usado outra vez.
    update public.shared_baskets_v1 set retired = true where code = v_code and not retired and valid_on < v_today - 90;
    insert into public.shared_baskets_v1 (code, basket_id, size_key, composition_number, components, price_cents, fingerprint, valid_on)
    values (v_code, p_basket_id, p_size_key, p_composition_number, v_components, p_price_cents, v_fingerprint, v_valid)
    on conflict (code) where not retired do nothing;
    if found then return jsonb_build_object('code', v_code, 'valid_on', v_valid); end if;
  end loop;
  raise exception 'shared_basket_code_unavailable';
end
$function$;

-- Lê o código e monta a cesta com as posições e os produtos de hoje.
-- Produto inativo: entra um parecido do mesmo grupo pelo mesmo preço. Sem parecido, sai da cesta e o valor dele é descontado.
create or replace function public.shared_basket_resolve_v1(p_code text, p_allow_expired boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_share public.shared_baskets_v1%rowtype;
  v_mold public.basket_molds%rowtype;
  v_result jsonb;
begin
  select * into v_share from public.shared_baskets_v1 where code = upper(btrim(p_code)) and not retired;
  if not found then return jsonb_build_object('ok', false, 'error', 'shared_basket_not_found'); end if;
  if not p_allow_expired and v_share.valid_on < (now() at time zone 'America/Cuiaba')::date then
    return jsonb_build_object('ok', false, 'error', 'shared_basket_expired', 'valid_on', v_share.valid_on);
  end if;
  select mold.* into v_mold from public.basket_molds mold
    join public.basket_templates basket on basket.id = mold.basket_id and basket.is_active
   where mold.basket_id = v_share.basket_id;
  if not found then return jsonb_build_object('ok', false, 'error', 'shared_basket_unavailable'); end if;

  with saved as (
    select c.value->>'position_id' as position_id, c.value->>'label' as label, c.ordinality as place,
           (o.value->>'product_id')::uuid as product_id, (o.value->>'quantity')::integer as quantity
    from jsonb_array_elements(v_share.components) with ordinality c
    cross join lateral jsonb_array_elements(c.value->'options') o
  ), positions as (
    select id, label, sort_order from public.basket_mold_positions where mold_id = v_mold.id
  ), placed as (
    select saved.*, coalesce(
      (select p.id from positions p where p.id::text = saved.position_id),
      (select p.id from positions p where p.label = saved.label order by p.sort_order, p.id limit 1)
    ) as pos_id
    from saved
  ), chosen as (
    select placed.*, original.name as original_name,
      public.storefront_order_unit_price_v1(original.price, original.offer_price, original.is_offer, original.metadata, statement_timestamp()) as original_price,
      case when original.is_active and original.price is not null and own.product_id is not null then placed.product_id else (
        select opt.product_id
        from public.basket_mold_position_options opt
        join public.products similar_product on similar_product.id = opt.product_id and similar_product.is_active and similar_product.price is not null
        where opt.position_id = placed.pos_id and opt.product_id <> placed.product_id
        order by (own.metadata->>'substitute_product_id' is not distinct from opt.product_id::text) desc,
                 abs(similar_product.price - coalesce(original.price, 0)), opt.sort_order, opt.product_id
        limit 1) end as final_id
    from placed
    left join public.products original on original.id = placed.product_id
    left join public.basket_mold_position_options own on own.position_id = placed.pos_id and own.product_id = placed.product_id
  ), final as (
    select pos_id, final_id, sum(quantity)::integer as quantity from chosen where final_id is not null group by 1, 2
  ), priced as (
    select final.*, product.name,
      public.storefront_order_unit_price_v1(product.price, product.offer_price, product.is_offer, product.metadata, statement_timestamp()) as unit_price
    from final join public.products product on product.id = final.final_id
  )
  select jsonb_build_object(
    'ok', true, 'id', v_share.id, 'code', v_share.code, 'basket_id', v_share.basket_id, 'size_key', v_share.size_key,
    'composition_number', v_share.composition_number, 'valid_on', v_share.valid_on,
    'price_cents', greatest(0, v_share.price_cents - coalesce((select sum(round(original_price * quantity * 100)) from chosen where final_id is null), 0))::integer,
    'reference_cents', coalesce((select sum(round(unit_price * quantity * 100)) from priced), 0)::integer,
    'conditional_cents', case when coalesce(v_mold.conditional_hidden_enabled, false) and coalesce(v_mold.conditional_hidden_adjustment, 0) > 0
        and exists (select 1 from final where final_id = v_mold.conditional_hidden_product_id)
      then round(v_mold.conditional_hidden_adjustment * 100)::integer else 0 end,
    'swaps', coalesce((select jsonb_agg(jsonb_build_object('from_id', chosen.product_id, 'from', original_name, 'to', product.name, 'quantity', chosen.quantity) order by place)
      from chosen join public.products product on product.id = final_id where final_id <> product_id), '[]'::jsonb),
    'removed', coalesce((select jsonb_agg(jsonb_build_object('from_id', product_id, 'name', original_name, 'quantity', quantity) order by place) from chosen where final_id is null), '[]'::jsonb),
    'components', (select jsonb_agg(jsonb_build_object(
        'position_id', p.id,
        'product_id', coalesce((select final_id from final where pos_id = p.id order by quantity desc, final_id limit 1),
          (select opt.product_id from public.basket_mold_position_options opt left join public.products product on product.id = opt.product_id
            where opt.position_id = p.id order by coalesce(product.is_active, false) desc, opt.sort_order, opt.product_id limit 1)),
        'quantity', coalesce((select sum(quantity) from final where pos_id = p.id), 0),
        'options', coalesce((select jsonb_agg(jsonb_build_object('product_id', final_id, 'quantity', quantity) order by final_id) from final where pos_id = p.id), '[]'::jsonb)
      ) order by p.sort_order, p.id) from positions p)
  ) into v_result;
  return v_result;
end
$function$;

-- Preço de uma cesta que usa código: o valor do código mais (ou menos) o que a pessoa mudou depois.
create or replace function public.shared_basket_unit_price_v1(
  p_code text, p_basket_id uuid, p_products_total numeric, p_conditional numeric, p_allow_expired boolean default false
) returns numeric
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_share jsonb := public.shared_basket_resolve_v1(p_code, p_allow_expired);
begin
  if (v_share->>'ok')::boolean is not true then raise exception '%', v_share->>'error' using errcode = 'P0001'; end if;
  if (v_share->>'basket_id')::uuid is distinct from p_basket_id then raise exception 'shared_basket_not_found' using errcode = 'P0001'; end if;
  return greatest(0, round(
    (v_share->>'price_cents')::numeric / 100
    + p_products_total - (v_share->>'reference_cents')::numeric / 100
    + p_conditional - (v_share->>'conditional_cents')::numeric / 100, 2));
end
$function$;

create or replace function public.shared_basket_opened_v1(p_code text)
returns void language sql security definer set search_path to ''
as $function$
  update public.shared_baskets_v1 set open_count = open_count + 1, last_opened_at = now() where code = p_code and not retired;
$function$;

revoke all on function public.shared_basket_create_v1(uuid, text, integer, jsonb, integer, date) from public, anon, authenticated;
revoke all on function public.shared_basket_resolve_v1(text, boolean) from public, anon, authenticated;
revoke all on function public.shared_basket_unit_price_v1(text, uuid, numeric, numeric, boolean) from public, anon, authenticated;
revoke all on function public.shared_basket_opened_v1(text) from public, anon, authenticated;
grant execute on function public.shared_basket_create_v1(uuid, text, integer, jsonb, integer, date) to service_role;
grant execute on function public.shared_basket_resolve_v1(text, boolean) to service_role;
grant execute on function public.shared_basket_unit_price_v1(text, uuid, numeric, numeric, boolean) to service_role;
grant execute on function public.shared_basket_opened_v1(text) to service_role;

-- O pedido só muda num ponto: quando a cesta traz share_code, o valor dela é o do código.
-- Num pedido que já usava o código, a edição continua valendo mesmo depois do prazo.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.create_vitrine_cart_order_v3_base(text,text,jsonb,jsonb,jsonb)'::regprocedure);
  v_anchor constant text := E'      if v_basket_unit<0 then raise exception ''invalid_order_total''; end if;\n';
  v_patch constant text := $patch$      if nullif(v_line->>'share_code','') is not null then
        v_basket_unit:=public.shared_basket_unit_price_v1(
          v_line->>'share_code',v_basket.id,v_basket_fiscal_unit,v_conditional_hidden_applied,
          v_edit_id is not null and exists(
            select 1 from public.orders o
            where o.id=v_edit_id and o.checkout_snapshot->'cart' @> jsonb_build_array(jsonb_build_object('share_code',v_line->>'share_code'))
          )
        );
      end if;

$patch$;
begin
  if position('shared_basket_unit_price_v1' in v_definition) > 0 then return; end if;
  if length(v_definition) - length(replace(v_definition, v_anchor, '')) <> length(v_anchor) then
    raise exception 'create_vitrine_cart_order_v3_base mudou: confira antes de aplicar';
  end if;
  execute replace(v_definition, v_anchor, v_patch || v_anchor);
end
$migration$;
