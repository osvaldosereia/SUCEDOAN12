-- Volumes (etiquetas) de cada tipo de cesta. Antes ficavam fixos no código; agora o Admin edita.
-- A chave é o nome do tipo sem acento e em minúsculas ("media" vale para "Média Completa", "Média Só Alimento" etc.).
create table if not exists public.basket_label_volumes_v1 (
  size_key text primary key check (size_key ~ '^[a-z0-9]{2,40}$'),
  label text not null check (char_length(label) between 1 and 60),
  volumes smallint not null check (volumes between 1 and 6),
  updated_at timestamptz not null default now()
);
alter table public.basket_label_volumes_v1 enable row level security;
revoke all on public.basket_label_volumes_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.basket_label_volumes_v1 to service_role;

-- Mesmos números que valiam até aqui: Econômica 1, Mini 2, Pequena 2, Média 3, Grande 3.
insert into public.basket_label_volumes_v1 (size_key, label, volumes) values
  ('economica', 'Econômica', 1),
  ('mini', 'Mini', 2),
  ('pequena', 'Pequena', 2),
  ('media', 'Média', 3),
  ('grande', 'Grande', 3)
on conflict (size_key) do nothing;
