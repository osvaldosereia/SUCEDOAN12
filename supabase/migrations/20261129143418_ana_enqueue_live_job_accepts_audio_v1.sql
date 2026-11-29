-- A ANA passa a aceitar mensagem de áudio (com arquivo da Meta) para transcrever e responder.
-- Já aplicada em produção; mantida aqui para o repositório refletir o banco.
create or replace function public.ops2_ana_enqueue_live_job_v1(p_inbound_message_id uuid)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  v_message public.whatsapp_messages_v1%rowtype;
  v_runtime public.whatsapp_channel_runtime_v1%rowtype;
  v_gate jsonb;
  v_job public.whatsapp_ana_jobs_v1%rowtype;
  v_is_audio boolean;
begin
  if p_inbound_message_id is null then return jsonb_build_object('ok',false,'error','inbound_message_required'); end if;
  select * into v_message from public.whatsapp_messages_v1 where id=p_inbound_message_id;
  if not found or v_message.direction<>'inbound' then return jsonb_build_object('ok',false,'error','inbound_message_required'); end if;
  -- Texto, ou áudio com arquivo da Meta para a ANA transcrever.
  v_is_audio:=v_message.message_type='audio' and nullif(btrim(coalesce(v_message.metadata->'media'->>'provider_media_id','')),'') is not null;
  if not v_is_audio and (v_message.message_type<>'text' or nullif(btrim(coalesce(v_message.text_body,'')),'') is null) then
    return jsonb_build_object('ok',false,'error','message_type_not_supported');
  end if;
  select * into v_runtime from public.whatsapp_channel_runtime_v1
    where whatsapp_account_id=v_message.whatsapp_account_id;
  if not found or v_runtime.ana_enabled is not true or v_runtime.send_enabled is not true
     or v_runtime.outbound_provider is distinct from 'meta' or v_runtime.homologated_at is null then
    return jsonb_build_object('ok',false,'error','ana_channel_gate_closed');
  end if;
  v_gate:=public.ops2_attendance_ai_gate_v1(v_message.conversation_id);
  if coalesce((v_gate->>'allowed')::boolean,false) is not true then
    return jsonb_build_object('ok',false,'error','ai_gate_closed','gate',v_gate);
  end if;
  select * into v_job from public.whatsapp_ana_jobs_v1 where inbound_message_id=v_message.id;
  if found then return jsonb_build_object('ok',true,'duplicate',true,'job_id',v_job.id,'status',v_job.status); end if;
  insert into public.whatsapp_ana_jobs_v1(inbound_message_id,conversation_id,whatsapp_account_id,dry_run,status,metadata)
  values(v_message.id,v_message.conversation_id,v_message.whatsapp_account_id,false,'queued',
    jsonb_build_object('source','meta_webhook','provider',v_message.provider,'provider_message_id',v_message.provider_message_id,'inbound_kind',case when v_is_audio then 'audio' else 'text' end))
  returning * into v_job;
  return jsonb_build_object('ok',true,'duplicate',false,'job_id',v_job.id,'status',v_job.status);
exception when unique_violation then
  select * into v_job from public.whatsapp_ana_jobs_v1 where inbound_message_id=p_inbound_message_id;
  return jsonb_build_object('ok',true,'duplicate',true,'job_id',v_job.id,'status',v_job.status);
end;
$function$;
