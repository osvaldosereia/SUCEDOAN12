-- Inscrição estadual do cliente, enviada ao contato do Bling pelo sync_customer.
-- Indicador: 1 contribuinte ICMS, 2 isento, 9 não contribuinte. Nulo = não mexe no Bling.
alter table public.customers
  add column if not exists state_registration text,
  add column if not exists state_registration_indicator smallint
    check (state_registration_indicator in (1,2,9));
alter table public.customers
  add constraint customers_state_registration_required
  check (state_registration_indicator is distinct from 1 or coalesce(state_registration,'') <> '');
