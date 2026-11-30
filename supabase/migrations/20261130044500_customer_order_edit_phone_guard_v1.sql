-- A edição só aceita o mesmo WhatsApp do pedido (a chave do link já prova que é o dono, isto evita trocar o contato por engano).
do $patch$
declare
  v_def text:=pg_get_functiondef('public.ops3_customer_edit_order_v1(uuid,integer,text,text,jsonb,jsonb,jsonb)'::regprocedure);
  v_marker text:=E'  v_version:=coalesce((v_order.checkout_snapshot->>''edit_count'')::integer,0);\n  if p_expected_version';
begin
  if position('edit_phone_mismatch' in v_def)>0 then return; end if;
  if position(v_marker in v_def)=0 then raise exception 'patch_phone_missing'; end if;
  execute replace(v_def,v_marker,
    E'  if public.normalize_storefront_phone_v2(p_phone) is distinct from v_order.phone_e164 then\n'
    ||E'    return jsonb_build_object(''ok'',false,''error'',''edit_phone_mismatch'');\n  end if;\n'||v_marker);
end
$patch$;
