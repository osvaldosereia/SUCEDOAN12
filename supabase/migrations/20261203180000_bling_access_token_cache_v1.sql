-- Guarda o access token do Bling até perto de vencer, para não renovar (e girar o refresh token) a cada chamada.
-- O token fica no cofre (vault); só o service_role acessa.
create or replace function public.get_bling_access_token_cache_v1()
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare v_raw text; v_json jsonb;
begin
  select decrypted_secret into v_raw from vault.decrypted_secrets where name='bling_api_access_token_v1' order by updated_at desc limit 1;
  if v_raw is null then return null; end if;
  begin v_json:=v_raw::jsonb; exception when others then return null; end;
  if (v_json->>'expires_at')::timestamptz <= now()+interval '5 minutes' then return null; end if;
  return jsonb_build_object('token',v_json->>'token','expires_at',v_json->>'expires_at');
end;
$function$;

create or replace function public.set_bling_access_token_cache_v1(p_token text, p_expires_in integer)
 returns boolean language plpgsql security definer set search_path to ''
as $function$
declare v_id uuid; v_value text; v_ttl integer:=least(greatest(300,coalesce(p_expires_in,3600))-300,3300);
begin
  if nullif(trim(coalesce(p_token,'')),'') is null then raise exception 'token_required'; end if;
  v_value:=jsonb_build_object('token',trim(p_token),'expires_at',(now()+make_interval(secs=>v_ttl))::text)::text;
  select id into v_id from vault.secrets where name='bling_api_access_token_v1' order by updated_at desc limit 1;
  if v_id is null then
    perform vault.create_secret(v_value,'bling_api_access_token_v1','Access token Bling em cache (curta duração)',null);
  else
    perform vault.update_secret(v_id,v_value,'bling_api_access_token_v1','Access token Bling em cache (curta duração)',null);
  end if;
  return true;
end;
$function$;

create or replace function public.clear_bling_access_token_cache_v1()
 returns boolean language plpgsql security definer set search_path to ''
as $function$
begin
  delete from vault.secrets where name='bling_api_access_token_v1';
  return true;
end;
$function$;

revoke execute on function public.get_bling_access_token_cache_v1() from public, anon, authenticated;
revoke execute on function public.set_bling_access_token_cache_v1(text, integer) from public, anon, authenticated;
revoke execute on function public.clear_bling_access_token_cache_v1() from public, anon, authenticated;
grant execute on function public.get_bling_access_token_cache_v1() to service_role;
grant execute on function public.set_bling_access_token_cache_v1(text, integer) to service_role;
grant execute on function public.clear_bling_access_token_cache_v1() to service_role;
