-- Guarda os dados das notas já definitivas (valor, série, situação) para a aba "Notas fiscais" do Admin
-- abrir rápido sem consultar o Bling nota por nota. Nota pendente nunca é guardada.
create table if not exists public.fiscal_invoices_cache_v1 (
  invoice_id bigint primary key,
  situation int not null,
  payload jsonb not null,
  cached_at timestamptz not null default now()
);
alter table public.fiscal_invoices_cache_v1 enable row level security;
revoke all on public.fiscal_invoices_cache_v1 from public, anon, authenticated;
grant select, insert, update on public.fiscal_invoices_cache_v1 to service_role;
