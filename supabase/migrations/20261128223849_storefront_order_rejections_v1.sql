-- Registro dos pedidos recusados pela vitrine (só o código do motivo, sem dados do cliente).
-- Já aplicada em produção; mantida aqui para o repositório refletir o banco.
create table if not exists public.storefront_order_rejections_v1 (
  id bigint generated always as identity primary key,
  error_code text not null,
  created_at timestamptz not null default now()
);
create index if not exists storefront_order_rejections_v1_created_idx
  on public.storefront_order_rejections_v1 (created_at desc);
alter table public.storefront_order_rejections_v1 enable row level security;
revoke all on public.storefront_order_rejections_v1 from anon, authenticated;
grant all on public.storefront_order_rejections_v1 to service_role;

select cron.schedule('storefront-order-rejections-retention-v1', '29 5 * * *',
  $$delete from public.storefront_order_rejections_v1 where created_at < now() - interval '30 days'$$);
