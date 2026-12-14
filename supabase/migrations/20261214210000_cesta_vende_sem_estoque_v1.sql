-- Produtos da CESTA: estoque zerado ou produto vencido não impedem a venda nem tiram o produto da cesta.
-- (Estoque zerado na prática é erro de estoque no site: o produto existe.) Só o produto INATIVO deixa de aparecer na cesta.
-- Produtos avulsos continuam com as regras de antes.

-- 1) Checkout: componente de cesta ativo conta sempre como disponível; inativo continua recusado.
do $migration$
declare
  v text;
  n text;
begin
  select pg_get_functiondef(p.oid) into v from pg_proc p
   where p.pronamespace='public'::regnamespace and p.proname='create_vitrine_cart_order_v3_base';
  n:=replace(v,
    'select public.basket_component_fresh_sellable_stock_v1(v_product.id) into v_existing_stock;',
    'v_existing_stock:=case when v_product.is_active is true then 1000000 else 0 end;');
  if n=v then raise exception 'anchor_missing_create_vitrine_cart_order_v3_base'; end if;
  execute n;
end
$migration$;

-- 2) Reserva: itens que só existem como componente de cesta nunca viram "falta de estoque" nem bloqueiam o pedido.
do $migration$
declare
  v text;
  n text;
begin
  select pg_get_functiondef(p.oid) into v from pg_proc p
   where p.pronamespace='public'::regnamespace and p.proname='reserve_vitrine_order_stock_v1';
  n:=replace(v,
    'v_available:=greatest(0,coalesce(v_effective,0)-coalesce(v_pending_local,0));',
    'v_available:=greatest(0,coalesce(v_effective,0)-coalesce(v_pending_local,0));
    if r.basket_components_only then v_available:=greatest(v_available,r.quantity); end if;');
  if n=v then raise exception 'anchor_missing_reserve_vitrine_order_stock_v1'; end if;
  execute n;
end
$migration$;

-- 3) Concluir a separação nunca trava por estoque: se o saldo ficaria negativo, fica em zero.
do $migration$
declare
  v text;
  n text;
begin
  select pg_get_functiondef(p.oid) into v from pg_proc p
   where p.pronamespace='public'::regnamespace and p.proname='ops2_apply_order_separation_stock_v2';
  n:=replace(v,
    $a$      if v_stock+v_delta<0 then
        raise exception 'separation_stock_below_zero:%:%',r.product_id,v_stock+v_delta using errcode='P0001';
      end if;
      update public.products set stock=v_stock+v_delta,updated_at=v_now where id=r.product_id;$a$,
    $b$      update public.products set stock=greatest(0,v_stock+v_delta),updated_at=v_now where id=r.product_id;$b$);
  if n=v then raise exception 'anchor_missing_separation_loop_1'; end if;
  v:=n;
  n:=replace(v,
    $a$      if v_stock<r.quantity then raise exception 'separation_stock_below_zero:%:%',r.product_id,v_stock-r.quantity using errcode='P0001'; end if;
      update public.products set stock=v_stock-r.quantity,updated_at=v_now where id=r.product_id;$a$,
    $b$      update public.products set stock=greatest(0,v_stock-r.quantity),updated_at=v_now where id=r.product_id;$b$);
  if n=v then raise exception 'anchor_missing_separation_loop_2'; end if;
  execute n;
end
$migration$;

-- 4) Estoque zerado não inativa o produto da cesta nem o tira da cesta (antes: trocava pelo próximo ou inativava).
--    Produto avulso (fora de cesta ativa) continua inativando em estoque zero; produto inativado à mão continua saindo da cesta.
create or replace function public.enforce_zero_stock_inactive()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
declare
  v_authority text:='legacy_shadow';
  v_keep_active boolean:=false;
  v_in_basket boolean:=false;
begin
  select coalesce(metadata->>'ops2_stock_authority','legacy_shadow')
    into v_authority
  from public.bling_hub_runtime_v2 where id=1;
  v_authority:=coalesce(v_authority,'legacy_shadow');

  if new.stock is not null and new.stock<=0 then
    select exists(
      select 1
      from public.basket_mold_position_options opt
      join public.basket_mold_positions pos on pos.id=opt.position_id
      join public.basket_molds mold on mold.id=pos.mold_id
      join public.basket_templates basket on basket.id=mold.basket_id and basket.is_active=true
      where opt.product_id=new.id
    ) into v_in_basket;
    if not v_in_basket and v_authority<>'bling' then
      new.is_active:=false;
    end if;
  elsif new.is_active is false then
    v_keep_active:=public.handle_basket_product_unavailable_v1(new.id);
    if v_keep_active then
      new.is_active:=true;
    end if;
  end if;

  return new;
end
$function$;
