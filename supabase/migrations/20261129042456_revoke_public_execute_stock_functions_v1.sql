-- Só o servidor (service_role) usa estas funções. Fecha a execução para anon, authenticated e public.
-- force_supabase_stock_authority_v1 é função de gatilho (trigger) e continua disparando normalmente.
revoke execute on function public.supabase_stock_pending_reservations_v1(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.force_supabase_stock_authority_v1() from public, anon, authenticated;
grant execute on function public.supabase_stock_pending_reservations_v1(uuid, uuid) to service_role;
