-- Corredores da página da cesta (aprovados pelo dono em 30/11/2026).
-- Cada sessão da grade de cestas pertence a um corredor. O corredor agrupa as
-- sessões no site e reúne os produtos "Leve também" das suas sessões, mais as
-- seções de Produtos Extras ligadas a ele.
-- O papel de cada produto da sessão fica em site_basket_product_type_options.metadata.site_role:
--   "troca"  = mesmo produto, outra marca ou tipo (aparece em "Trocar")
--   "leve"   = produto diferente que a pessoa pode levar a mais (aparece em "Leve também")
--   "oculto" = não aparece no site
create table if not exists public.site_basket_aisles (
  key text primary key check (key ~ '^[a-z0-9-]{2,40}$'),
  title text not null check (length(title) between 2 and 60),
  sort_order integer not null default 0,
  extra_theme_ids uuid[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.site_basket_aisles enable row level security;

alter table public.site_basket_product_types
  add column if not exists aisle_key text references public.site_basket_aisles(key) on update cascade on delete set null;

insert into public.site_basket_aisles (key, title, sort_order, extra_theme_ids) values
  ('basicos',    'Arroz, feijão e óleo',     10, '{}'),
  ('doces',      'Açúcar, farinhas e bolo',  20, '{}'),
  ('massas',     'Massas e molhos',          30, '{}'),
  ('enlatados',  'Enlatados',                40, '{}'),
  ('temperos',   'Temperos',                 50, '{801c3ce5-ed44-4fff-babb-3b5a21c1670a}'),
  ('cafe',       'Café da manhã',            60, '{d5207ccc-9f54-42a6-956c-4906176f3974}'),
  ('lanches',    'Biscoitos e bebidas',      70, '{}'),
  ('higiene',    'Higiene',                  80, '{94a4e5da-086d-4979-968f-1ae8089f82fd,fb512813-eb7a-41cc-be3d-8af42fed30ad,fa971eee-7b22-419f-ba55-f0e74985d87e,eac577ca-3a46-4457-81af-6745db7de6f0}'),
  ('lavanderia', 'Lavanderia',               90, '{}'),
  ('limpeza',    'Limpeza da casa',         100, '{d30207c1-1146-4d53-8c82-8152fc6c5a8b}')
on conflict (key) do nothing;

update public.site_basket_product_types t set aisle_key = m.aisle
from (values
  ('6dc0eb16-c7f2-40c1-9821-b2be6fba91c1'::uuid,'basicos'),('58f9c4da-4a35-407e-9bf7-52b0bebdcc9d','basicos'),('72abbaa4-af94-4860-9add-b60c234cb2fa','basicos'),
  ('e633aa28-add5-40e0-90cd-d7e4c189753d','doces'),('851e1812-8e61-4dcb-8e2b-b1f4fe5c4193','doces'),('84dfb419-e4e1-4a5a-abef-76862cfcc47c','doces'),
  ('a6635985-8e96-4388-894e-5e4b53136cae','massas'),('1d5651a9-6b66-4ee9-b419-23ea34cf6eeb','massas'),('6834f9f3-b5ac-47d0-9aff-ec5f5c10771d','massas'),
  ('fe682877-8da3-4060-a23e-94b2347179b4','enlatados'),
  ('8bf30bcb-c7c8-4608-b979-cd6b039bfb89','temperos'),
  ('92f5ca2b-db9c-466b-8a1a-34a58338b26a','cafe'),('4ed17a36-9aed-4ca9-9240-6edb14f90730','cafe'),('9d0a329e-306f-417e-9dbd-7e3f07d2d25e','cafe'),
  ('bf22200b-12eb-4c41-8ad0-a85f84187ad8','lanches'),('37222ee8-fa7a-4e9f-a5b2-28596ebf094b','lanches'),('54f29731-fb57-408f-a70f-a015c6310c7d','lanches'),
  ('f5e560e9-3156-4547-8003-64cc508b06f8','higiene'),('175caf5b-11db-4159-a913-c443816a8508','higiene'),('55f1ae29-9597-4593-a7b3-a8c8b62263ae','higiene'),
  ('88d3752a-a3bf-4354-bf1e-3f7af0356b06','lavanderia'),('44c39e2e-283e-4464-89e0-1b666f718daa','lavanderia'),('c5ee132a-803f-47a7-9f7d-b03ab3240fab','lavanderia'),
  ('c0675dd2-79f1-460d-9952-ca2901a409a4','limpeza'),('10cc28bb-2f13-46d1-afb3-84ab3c06c425','limpeza'),('4fa5a0c1-33d6-4736-bdae-58c2154b910e','limpeza'),('0fc04d88-265b-416e-9b7b-366f7fba69d1','limpeza')
) as m(id, aisle)
where t.id = m.id and t.aisle_key is null;
