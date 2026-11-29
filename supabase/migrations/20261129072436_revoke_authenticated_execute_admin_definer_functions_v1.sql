-- O Admin chama o banco pelas Edge Functions (chave de serviço), nunca direto com o login do usuário.
-- Estas funções SECURITY DEFINER não precisam ser executáveis por usuários logados.
-- Para desfazer uma delas: grant execute on function public.<nome>(<argumentos>) to authenticated;
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as fn
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prosecdef
      and has_function_privilege('authenticated', p.oid, 'execute')
      and p.proname ~ '^(admin_|manual_pick_queue_|meta_catalog_product_link|ops2_admin_|ops2_ana_customer_confirmation|whatsapp_identity_review|whatsapp_order_flow_send|whatsapp_order_intent)'
  loop
    execute format('revoke execute on function %s from authenticated', r.fn);
    execute format('grant execute on function %s to service_role', r.fn);
  end loop;
end $$;
