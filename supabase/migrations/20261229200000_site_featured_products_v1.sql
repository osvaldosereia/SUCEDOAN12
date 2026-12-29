-- Produtos em destaque na tela "Quer levar mais alguma coisa?" da loja.
-- A lista e a ordem são escolhidas no Admin (Produtos > Destaques). O navegador nunca lê esta tabela direto.
create table if not exists public.site_featured_products (
  product_id uuid primary key references public.products(id) on delete cascade,
  sort_order integer not null,
  created_at timestamptz not null default now()
);
create index if not exists site_featured_products_order_idx on public.site_featured_products (sort_order);
alter table public.site_featured_products enable row level security;
revoke all on public.site_featured_products from public, anon, authenticated;
grant select, insert, update, delete on public.site_featured_products to service_role;

-- Troca a lista inteira de uma vez: ou grava tudo, ou não muda nada.
create or replace function public.site_featured_products_save_v1(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_count integer := coalesce(cardinality(p_ids), 0);
begin
  if v_count > 24 then raise exception 'featured_too_many'; end if;
  if (select count(distinct id) from unnest(p_ids) id) <> v_count then raise exception 'featured_repeated'; end if;
  if (select count(*) from public.products where id = any(p_ids)) <> v_count then raise exception 'featured_product_not_found'; end if;
  lock table public.site_featured_products in share row exclusive mode;
  delete from public.site_featured_products where true;
  insert into public.site_featured_products (product_id, sort_order)
  select id, position::integer from unnest(p_ids) with ordinality as chosen(id, position);
  return v_count;
end
$function$;
revoke all on function public.site_featured_products_save_v1(uuid[]) from public, anon, authenticated;
grant execute on function public.site_featured_products_save_v1(uuid[]) to service_role;

-- Primeira lista, com os tipos de produto pedidos para a loja. Só entra se a tabela estiver vazia.
insert into public.site_featured_products (product_id, sort_order)
select product.id, chosen.position::integer
from unnest(array[
  '7a9fc57c-120a-49a7-8af9-6b6cedb2984f', -- ovos
  'a866471e-823d-4cf0-ad64-b90a6ff4b312', -- papel higiênico
  '57d2f80a-fe7d-4451-b788-64f5bec902a3', -- creme dental
  'f875a7cd-e488-4a0a-90a3-24933dc8d37c', -- vassoura
  'ec0c4975-8751-4083-990d-70d9d4743efb', -- rodo
  '383321c8-de1d-40fb-bf36-f68681cc8ca2', -- pano de chão
  'd0aaaa11-b597-481a-ab62-e8f339056c4f', -- leite
  'd484555e-e7ed-4d5b-b379-edf5c6ebd685', -- azeite
  '6ffacf15-0bfa-4dc7-b25e-2d1bf4843b01', -- suco
  '507c0174-0935-438b-9448-e49bfadff24c', -- tempero Sazón
  'fdee60cd-713f-45d5-8063-a3c0b7e4efdc', -- tempero Ana Maria
  '9ad25b7c-6ea3-46a3-8a18-065e5f1fda4e', -- orégano
  '3fddd041-a72f-4ea6-856f-1b40eab24842', -- desodorante
  '64b54bac-39f5-4210-9693-1aef603bf491', -- shampoo
  '83dea60c-e9f6-4764-9c48-b0cb97857ffd', -- creme de cabelo
  '9959d124-b3fd-4569-b5b2-768c6caa5287', -- copo
  'ae32614b-a179-4d27-9dac-15a61efbab39', -- goiabada
  'c2e53ce5-69e7-4bdd-bd19-d013f618d21c'  -- creme de leite
]::uuid[]) with ordinality as chosen(id, position)
join public.products product on product.id = chosen.id
where not exists (select 1 from public.site_featured_products);
