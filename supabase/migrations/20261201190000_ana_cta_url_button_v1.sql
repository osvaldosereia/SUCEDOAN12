-- Permite o botão de link (cta_url) nas mensagens interativas da ANA. O texto guardado no histórico inclui o link.
create or replace function public.ops2_ana_begin_live_interactive_send_v1(p_job_id uuid, p_interactive jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_job public.whatsapp_ana_jobs_v1%rowtype;
  v_conversation public.conversations%rowtype;
  v_runtime public.whatsapp_channel_runtime_v1%rowtype;
  v_account public.whatsapp_accounts%rowtype;
  v_gate jsonb;
  v_key text;
  v_outbox public.whatsapp_outbox_v1%rowtype;
  v_body text:=btrim(coalesce(p_interactive->'body'->>'text',''));
  v_phone text;
  v_text text;
begin
  if p_job_id is null or p_interactive is null or jsonb_typeof(p_interactive)<>'object'
     or coalesce(p_interactive->>'type','') not in ('button','list','cta_url') or v_body='' or char_length(v_body)>1024 then
    return jsonb_build_object('ok',false,'error','live_interactive_invalid');
  end if;
  if p_interactive->>'type'='cta_url' and coalesce(p_interactive->'action'->'parameters'->>'url','') !~ '^https://www\.donaantonia\.com\.br/[^\s]{0,300}$' then
    return jsonb_build_object('ok',false,'error','live_interactive_invalid');
  end if;
  v_text:=case when p_interactive->>'type'='cta_url' then v_body||E'\n'||(p_interactive->'action'->'parameters'->>'url') else v_body end;
  select * into v_job from public.whatsapp_ana_jobs_v1 where id=p_job_id for update;
  if not found or v_job.dry_run is not false or v_job.status<>'claimed' then return jsonb_build_object('ok',false,'error','live_job_not_claimed'); end if;
  v_gate:=public.ops2_attendance_ai_gate_v1(v_job.conversation_id);
  if coalesce((v_gate->>'allowed')::boolean,false) is not true then return jsonb_build_object('ok',false,'error','ai_gate_closed'); end if;
  select * into v_conversation from public.conversations where id=v_job.conversation_id for update;
  if not found or v_conversation.whatsapp_account_id is distinct from v_job.whatsapp_account_id
     or v_conversation.last_inbound_at is null or now()>=v_conversation.last_inbound_at+interval '24 hours' then
    return jsonb_build_object('ok',false,'error','service_window_or_conversation_invalid');
  end if;
  select * into v_runtime from public.whatsapp_channel_runtime_v1 where whatsapp_account_id=v_job.whatsapp_account_id;
  if not found or v_runtime.ana_enabled is not true or v_runtime.send_enabled is not true
     or v_runtime.outbound_provider is distinct from 'meta' or v_runtime.homologated_at is null then return jsonb_build_object('ok',false,'error','ana_channel_gate_closed'); end if;
  select * into v_account from public.whatsapp_accounts where id=v_job.whatsapp_account_id and is_active=true;
  v_phone:=public.canonical_whatsapp_e164_br_v2(v_conversation.wa_contact_e164);
  if not found or v_phone is null or v_account.phone_number_id is null then return jsonb_build_object('ok',false,'error','meta_account_unavailable'); end if;
  v_key:='ana-live-interactive:'||v_job.id::text;
  perform pg_advisory_xact_lock(hashtextextended(v_key,0));
  select * into v_outbox from public.whatsapp_outbox_v1 where idempotency_key=v_key;
  if found then return jsonb_build_object('ok',false,'error','live_send_already_started','outbox_id',v_outbox.id,'status',v_outbox.status); end if;
  insert into public.whatsapp_outbox_v1(idempotency_key,whatsapp_account_id,conversation_id,customer_id,to_phone_e164,
    purpose,message_type,payload,provider,status,metadata)
  values(v_key,v_job.whatsapp_account_id,v_job.conversation_id,v_conversation.customer_id,v_phone,
    'ai_attendance','interactive',jsonb_build_object('text',v_text,'interactive',p_interactive),'meta','queued',
    jsonb_build_object('source','ana','job_id',v_job.id,'provider','meta','kind','interactive')) returning * into v_outbox;
  update public.whatsapp_outbox_v1 set status='claimed',claimed_at=now(),attempt_count=attempt_count+1,updated_at=now()
    where id=v_outbox.id returning * into v_outbox;
  return jsonb_build_object('ok',true,'outbox_id',v_outbox.id,'phone_number_id',v_account.phone_number_id,
    'to_phone_e164',v_phone,'interactive',p_interactive,'whatsapp_account_id',v_job.whatsapp_account_id,'conversation_id',v_job.conversation_id);
end;
$function$;

revoke execute on function public.ops2_ana_begin_live_interactive_send_v1(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.ops2_ana_begin_live_interactive_send_v1(uuid, jsonb) to service_role;
