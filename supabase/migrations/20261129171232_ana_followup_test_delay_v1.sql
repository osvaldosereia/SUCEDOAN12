-- Modo de teste do acompanhamento: o tempo de espera pode ser menor que 90 min (mínimo 2). O padrão continua 90.
-- A função de envio só usa um valor menor com ANA_FOLLOWUP=test e para números de teste.
drop function if exists public.ops2_ana_followup_candidates_v1(integer);

create or replace function public.ops2_ana_followup_candidates_v1(p_limit integer default 5, p_min_minutes integer default 90)
 returns table(token_id uuid, conversation_id uuid, phone text, whatsapp_account_id uuid, redeemed_at timestamptz)
 language sql security definer set search_path to ''
as $function$
  select t.id, c.id, c.wa_contact_e164, c.whatsapp_account_id, t.redeemed_at
  from public.storefront_identity_tokens t
  join public.conversations c on c.id=t.conversation_id
  join public.whatsapp_channel_runtime_v1 r on r.whatsapp_account_id=c.whatsapp_account_id
  where t.source='attendance_ana'
    and t.redeemed_at is not null
    and t.redeemed_at <= now()-make_interval(mins => greatest(2, least(coalesce(p_min_minutes,90), 90)))
    and t.redeemed_at >= now()-interval '20 hours'
    and c.mode='ai' and c.human_required=false
    and c.last_inbound_at is not null
    and c.last_inbound_at < t.redeemed_at
    and c.last_inbound_at > now()-interval '23 hours'
    and r.ana_enabled is true and r.send_enabled is true and r.outbound_provider='meta' and r.homologated_at is not null
    and not exists (select 1 from public.ana_followups_v1 f where f.token_id=t.id)
    and not exists (select 1 from public.ana_followups_v1 f where f.conversation_id=c.id and f.created_at > now()-interval '3 days')
    and not exists (
      select 1 from public.orders o
      where o.created_at >= t.created_at
        and (
          (t.customer_id is not null and o.customer_id=t.customer_id)
          or regexp_replace(coalesce(o.phone_e164,''),'\D','','g')=regexp_replace(coalesce(t.phone_e164,''),'\D','','g')
        )
    )
  order by t.redeemed_at
  limit greatest(1, least(coalesce(p_limit,5), 20));
$function$;

-- o envio confere a elegibilidade de novo, agora com o tempo escolhido
create or replace function public.ops2_ana_begin_followup_send_v1(p_token_id uuid, p_text text, p_min_minutes integer default 90)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_cand record;
  v_conversation public.conversations%rowtype;
  v_account public.whatsapp_accounts%rowtype;
  v_phone text;
  v_key text;
  v_outbox public.whatsapp_outbox_v1%rowtype;
  v_text text:=btrim(coalesce(p_text,''));
  v_followup uuid;
begin
  if p_token_id is null or v_text='' or char_length(v_text)>600 then return jsonb_build_object('ok',false,'error','followup_invalid'); end if;
  perform pg_advisory_xact_lock(hashtextextended('ana-followup:'||p_token_id::text,0));
  select * into v_cand from public.ops2_ana_followup_candidates_v1(20, p_min_minutes) x where x.token_id=p_token_id;
  if not found then return jsonb_build_object('ok',false,'error','followup_not_eligible'); end if;
  select * into v_conversation from public.conversations where id=v_cand.conversation_id for update;
  select * into v_account from public.whatsapp_accounts where id=v_conversation.whatsapp_account_id and is_active=true;
  v_phone:=public.canonical_whatsapp_e164_br_v2(v_conversation.wa_contact_e164);
  if not found or v_phone is null or v_account.phone_number_id is null then return jsonb_build_object('ok',false,'error','meta_account_unavailable'); end if;
  v_key:='ana-followup:'||p_token_id::text;
  insert into public.ana_followups_v1(token_id,conversation_id,status) values(p_token_id,v_conversation.id,'claimed')
    on conflict (token_id) do nothing returning id into v_followup;
  if v_followup is null then return jsonb_build_object('ok',false,'error','followup_already_started'); end if;
  insert into public.whatsapp_outbox_v1(idempotency_key,whatsapp_account_id,conversation_id,customer_id,to_phone_e164,
    purpose,message_type,payload,provider,status,metadata)
  values(v_key,v_conversation.whatsapp_account_id,v_conversation.id,v_conversation.customer_id,v_phone,
    'ai_attendance','text',jsonb_build_object('text',v_text),'meta','queued',
    jsonb_build_object('source','ana','kind','followup','token_id',p_token_id,'provider','meta')) returning * into v_outbox;
  update public.whatsapp_outbox_v1 set status='claimed',claimed_at=now(),attempt_count=attempt_count+1,updated_at=now()
    where id=v_outbox.id returning * into v_outbox;
  update public.ana_followups_v1 set outbox_id=v_outbox.id,updated_at=now() where id=v_followup;
  return jsonb_build_object('ok',true,'outbox_id',v_outbox.id,'phone_number_id',v_account.phone_number_id,
    'to_phone_e164',v_phone,'text',v_text,'conversation_id',v_conversation.id);
end;
$function$;
drop function if exists public.ops2_ana_begin_followup_send_v1(uuid, text);

revoke execute on function public.ops2_ana_followup_candidates_v1(integer, integer) from public, anon, authenticated;
revoke execute on function public.ops2_ana_begin_followup_send_v1(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.ops2_ana_followup_candidates_v1(integer, integer) to service_role;
grant execute on function public.ops2_ana_begin_followup_send_v1(uuid, text, integer) to service_role;
