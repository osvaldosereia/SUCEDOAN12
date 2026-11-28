-- Checkout sem CPF: cadastro de cliente novo e novo endereço de cliente existente sem exigir documento.
-- Versões 2, aditivas: as versões 1 (com CPF) continuam como estão.

-- Cliente novo: nome, telefone e endereço. Não grava documento e não enfileira o contato no Bling
-- (isso depende de documento válido e fica para quando ele for informado).
create or replace function public.ops3_storefront_customer_register_v2(
  p_phone text,
  p_name text,
  p_street text,
  p_number text,
  p_neighborhood text,
  p_city text,
  p_complement text default null,
  p_reference text default null,
  p_postal_code text default null,
  p_marketing_opt_in boolean default null,
  p_source_key text default 'site_checkout',
  p_address_label text default 'Casa'
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_name text := nullif(left(btrim(regexp_replace(coalesce(p_name,''),'\s+',' ','g')),180),'');
  v_street text := nullif(left(btrim(regexp_replace(coalesce(p_street,''),'\s+',' ','g')),180),'');
  v_number text := nullif(left(btrim(regexp_replace(coalesce(p_number,''),'\s+',' ','g')),40),'');
  v_neighborhood text := nullif(left(btrim(regexp_replace(coalesce(p_neighborhood,''),'\s+',' ','g')),120),'');
  v_city_input text := nullif(left(btrim(regexp_replace(coalesce(p_city,''),'\s+',' ','g')),100),'');
  v_complement text := nullif(left(btrim(regexp_replace(coalesce(p_complement,''),'\s+',' ','g')),180),'');
  v_reference text := nullif(left(btrim(regexp_replace(coalesce(p_reference,''),'\s+',' ','g')),220),'');
  v_postal_code text := nullif(left(regexp_replace(coalesce(p_postal_code,''),'[^0-9]','','g'),8),'');
  v_label text := coalesce(nullif(left(btrim(regexp_replace(coalesce(p_address_label,''),'\s+',' ','g')),60),''),'Casa');
  v_phone text := public.canonical_whatsapp_e164_br_v2(p_phone);
  v_city_key text;
  v_city text;
  v_candidate_ids uuid[];
  v_identity jsonb;
  v_customer_id uuid;
  v_address_id uuid;
begin
  if v_name is null or char_length(v_name) < 2 then return jsonb_build_object('ok',false,'error','name_required'); end if;
  if v_phone is null then return jsonb_build_object('ok',false,'error','invalid_phone'); end if;
  if v_street is null then return jsonb_build_object('ok',false,'error','street_required'); end if;
  if v_number is null then return jsonb_build_object('ok',false,'error','number_required'); end if;
  if v_neighborhood is null then return jsonb_build_object('ok',false,'error','neighborhood_required'); end if;
  if v_city_input is null then return jsonb_build_object('ok',false,'error','city_required'); end if;
  v_city_key := translate(lower(v_city_input),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc');
  if v_city_key = 'cuiaba' then v_city := 'Cuiabá';
  elsif v_city_key = 'varzea grande' then v_city := 'Várzea Grande';
  else return jsonb_build_object('ok',false,'error','unsupported_city','allowed_cities',jsonb_build_array('Cuiabá','Várzea Grande'));
  end if;

  perform pg_advisory_xact_lock(hashtextextended('ops2:customer-phone:'||v_phone,0));
  select coalesce(array_agg(x.customer_id order by x.customer_id), array[]::uuid[])
    into v_candidate_ids from public.customer_ids_by_phone_variants_v1(v_phone) x;
  if coalesce(array_length(v_candidate_ids,1),0) > 0 then
    return jsonb_build_object('ok',false,'error','existing_customer_requires_verification');
  end if;

  v_identity := public.ensure_storefront_customer_v2(v_phone, v_name, coalesce(nullif(p_source_key,''),'site_checkout'));
  if coalesce((v_identity->>'ok')::boolean,false) is not true then return v_identity; end if;
  v_customer_id := (v_identity->>'customer_id')::uuid;

  update public.customers
     set name = v_name,
         primary_whatsapp_e164 = v_phone,
         marketing_opt_in = case when p_marketing_opt_in is null then marketing_opt_in else p_marketing_opt_in end,
         marketing_consent_updated_at = case when p_marketing_opt_in is null then marketing_consent_updated_at else now() end,
         is_active = true,
         updated_at = now()
   where id = v_customer_id;

  insert into public.customer_addresses(customer_id,label,street,number,complement,neighborhood,city,state,postal_code,reference,
                                        is_default,is_active,last_confirmed_at,created_at,updated_at)
  values (v_customer_id,v_label,v_street,v_number,v_complement,v_neighborhood,v_city,'MT',v_postal_code,v_reference,
          true,true,now(),now(),now())
  returning id into v_address_id;

  update public.customer_identity_profiles_v1
     set canonical_phone_e164 = v_phone,
         last_source_key = coalesce(nullif(left(p_source_key,220),''),last_source_key),
         metadata = coalesce(metadata,'{}'::jsonb) || jsonb_build_object('site_registration_completed_at',now(),'document_provided',false),
         updated_at = now()
   where customer_id = v_customer_id;

  return jsonb_build_object('ok',true,'customer_id',v_customer_id,'canonical_phone_e164',v_phone,
    'address',jsonb_build_object('id',v_address_id,'street',v_street,'number',v_number,'complement',v_complement,
      'neighborhood',v_neighborhood,'city',v_city,'state','MT','postal_code',v_postal_code,'reference',v_reference));
end;
$function$;

revoke all on function public.ops3_storefront_customer_register_v2(text,text,text,text,text,text,text,text,text,boolean,text,text) from public, anon, authenticated;
grant execute on function public.ops3_storefront_customer_register_v2(text,text,text,text,text,text,text,text,text,boolean,text,text) to service_role;

-- Novo endereço de cliente existente, pelo telefone, sem confirmar documento.
create or replace function public.ops3_storefront_customer_address_add_v2(
  p_customer_id uuid,
  p_phone text,
  p_label text,
  p_address jsonb
) returns jsonb
language plpgsql
set search_path to ''
as $function$
declare
  v_phone text := btrim(coalesce(p_phone, ''));
  v_label text := left(btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g')), 60);
  v_street text := left(btrim(regexp_replace(coalesce(p_address->>'street', ''), '\s+', ' ', 'g')), 180);
  v_number text := left(btrim(regexp_replace(coalesce(p_address->>'number', ''), '\s+', ' ', 'g')), 40);
  v_complement text := nullif(left(btrim(regexp_replace(coalesce(p_address->>'complement', ''), '\s+', ' ', 'g')), 180), '');
  v_neighborhood text := left(btrim(regexp_replace(coalesce(p_address->>'neighborhood', ''), '\s+', ' ', 'g')), 120);
  v_city_input text := left(btrim(regexp_replace(coalesce(p_address->>'city', ''), '\s+', ' ', 'g')), 100);
  v_city_key text;
  v_city text;
  v_postal_code text := nullif(left(regexp_replace(coalesce(p_address->>'postal_code', ''), '[^0-9]', '', 'g'), 8), '');
  v_reference text := nullif(left(btrim(regexp_replace(coalesce(p_address->>'reference', ''), '\s+', ' ', 'g')), 220), '');
  v_default boolean;
  v_phone_matches boolean;
  v_address_id uuid;
  v_row public.customer_addresses%rowtype;
begin
  if p_customer_id is null or v_phone !~ '^\+55[1-9][0-9]{9,10}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_customer');
  end if;
  if length(v_label) < 1 then v_label := 'Outro endereço'; end if;
  if v_street = '' or v_number = '' or v_neighborhood = '' or v_city_input = '' then
    return jsonb_build_object('ok', false, 'error', 'invalid_customer_address');
  end if;
  v_city_key := translate(lower(v_city_input), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc');
  if v_city_key = 'cuiaba' then v_city := 'Cuiabá';
  elsif v_city_key = 'varzea grande' then v_city := 'Várzea Grande';
  else return jsonb_build_object('ok', false, 'error', 'unsupported_city');
  end if;

  perform 1 from public.customers c where c.id = p_customer_id and c.is_active = true for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'customer_not_found'); end if;

  select public.normalize_phone_digits(c.primary_whatsapp_e164) = public.normalize_phone_digits(v_phone)
         or exists (select 1 from public.customer_phones cp
                    where cp.customer_id = c.id
                      and public.normalize_phone_digits(cp.phone_e164) = public.normalize_phone_digits(v_phone))
    into v_phone_matches
    from public.customers c where c.id = p_customer_id and c.is_active = true;
  if not coalesce(v_phone_matches, false) then
    return jsonb_build_object('ok', false, 'error', 'customer_not_found');
  end if;

  select a.id into v_address_id
    from public.customer_addresses a
   where a.customer_id = p_customer_id and a.is_active = true
     and lower(btrim(a.street)) = lower(v_street)
     and lower(btrim(a.number)) = lower(v_number)
     and lower(btrim(coalesce(a.complement, ''))) = lower(coalesce(v_complement, ''))
     and lower(btrim(a.neighborhood)) = lower(v_neighborhood)
     and lower(btrim(a.city)) = lower(v_city)
   order by a.is_default desc, a.created_at asc
   limit 1 for update;

  if v_address_id is not null then
    select * into v_row from public.customer_addresses where id = v_address_id;
    return jsonb_build_object('ok', true, 'created', false, 'address', jsonb_build_object(
      'id', v_row.id, 'label', v_row.label, 'street', v_row.street, 'number', v_row.number,
      'complement', v_row.complement, 'neighborhood', v_row.neighborhood, 'city', v_row.city,
      'state', v_row.state, 'postal_code', v_row.postal_code, 'reference', v_row.reference,
      'is_default', v_row.is_default, 'updated_at', v_row.updated_at));
  end if;

  select not exists (select 1 from public.customer_addresses a where a.customer_id = p_customer_id and a.is_active = true)
    into v_default;

  insert into public.customer_addresses (customer_id, label, street, number, complement, neighborhood, city, state,
                                         postal_code, reference, is_default, is_active, last_confirmed_at, created_at, updated_at)
  values (p_customer_id, v_label, v_street, v_number, v_complement, v_neighborhood, v_city, 'MT',
          v_postal_code, v_reference, v_default, true, clock_timestamp(), clock_timestamp(), clock_timestamp())
  returning id into v_address_id;

  select * into v_row from public.customer_addresses where id = v_address_id;
  return jsonb_build_object('ok', true, 'created', true, 'address', jsonb_build_object(
    'id', v_row.id, 'label', v_row.label, 'street', v_row.street, 'number', v_row.number,
    'complement', v_row.complement, 'neighborhood', v_row.neighborhood, 'city', v_row.city,
    'state', v_row.state, 'postal_code', v_row.postal_code, 'reference', v_row.reference,
    'is_default', v_row.is_default, 'updated_at', v_row.updated_at));
end;
$function$;

revoke all on function public.ops3_storefront_customer_address_add_v2(uuid,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.ops3_storefront_customer_address_add_v2(uuid,text,text,jsonb) to service_role;
