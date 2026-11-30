-- Produtos Extras da página da cesta (aprovado pelo dono em 30/11/2026).
-- Só produtos que NÃO fazem parte da cesta: em andares (Higiene, Bebê, Despensa...)
-- e seções (Shampoo, Fraldas...). Cada seção é uma regra de subcategoria do produto,
-- então um produto novo cadastrado com a subcategoria certa entra sozinho.
create table if not exists public.site_extra_floors (
  key text primary key check (key ~ '^[a-z0-9-]{2,40}$'),
  title text not null check (length(title) between 2 and 60),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);
create table if not exists public.site_extra_shelves (
  key text primary key check (key ~ '^[a-z0-9-]{2,60}$'),
  floor_key text not null references public.site_extra_floors(key) on update cascade on delete cascade,
  title text not null check (length(title) between 2 and 60),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  groups text[] not null default '{}',     -- subcategoria do produto (customer_subcategory, subcategory ou category)
  subgroups text[] not null default '{}',  -- sub-subcategoria (customer_subsubcategory ou subsubcategory)
  name_pattern text,                       -- expressão no nome que precisa aparecer (opcional)
  name_exclude text,                       -- expressão no nome que tira o produto (opcional)
  updated_at timestamptz not null default now()
);
alter table public.site_extra_floors enable row level security;
alter table public.site_extra_shelves enable row level security;

insert into public.site_extra_floors (key, title, sort_order) values
  ('higiene', 'Higiene', 10), ('bebe', 'Bebê', 20), ('despensa', 'Despensa', 30), ('casa', 'Casa', 40),
  ('cabelos', 'Cabelos', 50), ('beleza', 'Beleza', 60), ('chinelos', 'Chinelos', 70), ('pets', 'Pets', 80)
on conflict (key) do nothing;

insert into public.site_extra_shelves (key, floor_key, title, sort_order, groups, subgroups, name_pattern, name_exclude) values
  ('desodorante-aerossol', 'higiene', 'Aerossol', 10, '{Higiene Pessoal}', '{Desodorantes}', 'aeros|spray', null),
  ('desodorante-roll-on', 'higiene', 'Roll-on', 20, '{Higiene Pessoal}', '{Desodorantes}', 'roll', null),
  ('desodorante-creme', 'higiene', 'Creme e outros', 30, '{Higiene Pessoal}', '{Desodorantes}', null, 'aeros|spray|roll'),
  ('barba', 'higiene', 'Barba', 40, '{Higiene Pessoal}', '{Barba e Depilação}', null, null),
  ('fraldas', 'bebe', 'Fraldas', 10, '{Bebê}', '{Fraldas}', null, null),
  ('banho-bebe', 'bebe', 'Banho', 20, '{Bebê}', '{Banho do Bebê,Higiene do Bebê}', null, null),
  ('molhos', 'despensa', 'Molhos', 10, '{Mercearia}', '{Molhos e Condimentos}', null, 'molho de tomate|extrato de tomate|tomates? pelados?|polpa de tomate'),
  ('doces', 'despensa', 'Balas e doces', 20, '{Mercearia}', '{Balas e Chicletes,Chocolates e Doces}', null, null),
  ('confeitaria', 'despensa', 'Confeitaria', 30, '{Mercearia}', '{Confeitaria}', null, 'mistura para bolo|leite condensado|creme de leite'),
  ('cozinha', 'casa', 'Cozinha', 10, '{Casa e Utilidades}', '{Cozinha}', null, null),
  ('lixo', 'casa', 'Lixo', 20, '{Limpeza}', '{Sacos de Lixo,Acessórios de Limpeza}', null, null),
  ('perfume-casa', 'casa', 'Aromatizador', 30, '{Limpeza da Casa}', '{}', 'aromatiz|glade|odoriz|bom ar', null),
  ('utilidades', 'casa', 'Utilidades', 40, '{Casa e Utilidades}', '{Utilidades Domésticas,Costura,Papelaria,Casa e Utilidades}', null, null),
  ('shampoo', 'cabelos', 'Shampoo', 10, '{Cabelos}', '{Shampoo}', null, null),
  ('shampoo-condicionador', 'cabelos', 'Kits', 20, '{Cabelos}', '{Kits de Shampoo e Condicionador,Condicionador}', null, null),
  ('tratamento', 'cabelos', 'Tratamento', 30, '{Cabelos}', '{Tratamentos Capilares,Óleos e Séruns Capilares,Coloração Capilar}', null, null),
  ('creme-pentear', 'cabelos', 'Pentear', 40, '{Cabelos}', '{Creme de Pentear}', null, null),
  ('escovas', 'cabelos', 'Escovas', 50, '{Cabelos}', '{Escovas e Pentes,Acessórios de Cabelo}', null, null),
  ('unhas', 'beleza', 'Unhas', 10, '{Beleza e Cuidados}', '{Unhas}', null, null),
  ('labios', 'beleza', 'Lábios', 20, '{Beleza e Cuidados}', '{Lábios}', null, null),
  ('rosto', 'beleza', 'Rosto', 30, '{Beleza e Cuidados}', '{Cuidados com o Rosto,Proteção da Pele}', null, null),
  ('corpo', 'beleza', 'Corpo', 40, '{Beleza e Cuidados}', '{Cuidados Corporais}', null, null),
  ('chinelos', 'chinelos', 'Chinelos', 10, '{Calçados}', '{}', null, null),
  ('pets', 'pets', 'Cães e gatos', 10, '{Pets}', '{}', null, null)
on conflict (key) do nothing;

-- Monta a vitrine: andares, seções e os produtos de cada seção (ids), sem nenhum produto
-- que esteja numa sessão da cesta (a não ser os marcados como "Não mostrar" na cesta).
-- Ordem: ofertas primeiro, depois os mais vendidos nos últimos 90 dias, depois o nome.
create or replace function public.site_extra_shelves_v1()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with in_basket as (
    select distinct option_row.product_id
    from public.site_basket_product_type_options option_row
    where coalesce(option_row.metadata->>'site_role', 'troca') <> 'oculto'
  ),
  sold as (
    select item.product_id, sum(item.quantity) as quantity
    from public.order_items item
    where item.created_at > now() - interval '90 days'
    group by item.product_id
  ),
  product_rows as (
    select product.id, product.name,
      coalesce(nullif(product.customer_subcategory, ''), nullif(product.subcategory, ''), product.category, '') as product_group,
      coalesce(nullif(product.customer_subsubcategory, ''), nullif(product.subsubcategory, ''), '') as product_subgroup,
      (product.is_offer is true and product.offer_price is not null) as offer,
      coalesce(sold.quantity, 0) as sold_quantity
    from public.products product
    left join sold on sold.product_id = product.id
    where product.is_active is true
      and coalesce(product.stock, 0) > 0
      and nullif(btrim(product.image_url), '') is not null
      and (product.validity_date is null or product.validity_date >= (now() at time zone 'America/Cuiaba')::date)
      and not exists (select 1 from in_basket where in_basket.product_id = product.id)
  ),
  shelf_rows as (
    select shelf.*, floor.sort_order as floor_order
    from public.site_extra_shelves shelf
    join public.site_extra_floors floor on floor.key = shelf.floor_key and floor.is_active is true
    where shelf.is_active is true
  ),
  matched as (
    select distinct on (product_rows.id) shelf_rows.key as shelf_key, product_rows.id, product_rows.offer, product_rows.sold_quantity, product_rows.name
    from shelf_rows
    join product_rows
      on (cardinality(shelf_rows.groups) = 0 or product_rows.product_group = any(shelf_rows.groups))
     and (cardinality(shelf_rows.subgroups) = 0 or product_rows.product_subgroup = any(shelf_rows.subgroups))
     and (shelf_rows.name_pattern is null or product_rows.name ~* shelf_rows.name_pattern)
     and (shelf_rows.name_exclude is null or product_rows.name !~* shelf_rows.name_exclude)
    order by product_rows.id, shelf_rows.floor_order, shelf_rows.sort_order
  )
  select jsonb_build_object(
    'offers', coalesce((
      select jsonb_agg(product_rows.id order by product_rows.sold_quantity desc, product_rows.name)
      from product_rows where product_rows.offer
    ), '[]'::jsonb),
    'floors', coalesce((
      select jsonb_agg(jsonb_build_object('key', floor.key, 'title', floor.title, 'shelves', floor.shelves) order by floor.sort_order)
      from (
        select floor_row.key, floor_row.title, floor_row.sort_order,
          (select jsonb_agg(jsonb_build_object('key', shelf.key, 'title', shelf.title, 'product_ids', shelf.ids) order by shelf.sort_order)
           from (
             select shelf_rows.key, shelf_rows.title, shelf_rows.sort_order,
               (select jsonb_agg(matched.id order by matched.offer desc, matched.sold_quantity desc, matched.name)
                from matched where matched.shelf_key = shelf_rows.key) as ids
             from shelf_rows where shelf_rows.floor_key = floor_row.key
           ) shelf where shelf.ids is not null) as shelves
        from public.site_extra_floors floor_row
        where floor_row.is_active is true
      ) floor where floor.shelves is not null
    ), '[]'::jsonb)
  );
$$;
revoke all on function public.site_extra_shelves_v1() from public, anon, authenticated;
grant execute on function public.site_extra_shelves_v1() to service_role;
