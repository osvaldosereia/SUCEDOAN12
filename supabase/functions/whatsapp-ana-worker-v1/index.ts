import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';
import {ANA_DRY_RUN_INSTRUCTIONS,ANA_DRY_RUN_SCHEMA,buildAnaDryRunInput,normalizeAnaDryRunResult,isSimpleAnaGreeting,buildAnaCatalogWelcome} from '../_shared/ana-policy-v1.mjs';
import {shouldSendAnaLiveReply} from '../_shared/ana-live-policy-v1.mjs';
import {sendTextViaMeta,sendMediaViaMeta,sendInteractiveViaMeta,MetaTransportError} from '../_shared/whatsapp-meta-transport-v1.mjs';
import {linkedCustomerFirstName} from '../_shared/ana-customer-context-v1.mjs';
import {fetchCustomerOrders,describeOrdersForCustomer} from '../_shared/ana-order-context-v1.mjs';
import {effectiveSwitchMode} from '../_shared/ana-switches-v1.mjs';
import {interactiveReplyId,buildCtaUrlMessage,splitSiteLink,buildMenuMessage,menuRequested,buttonsAllowed,buttonsMode} from '../_shared/ana-interactive-v1.mjs';
import {fetchBasketCatalog,mentionsBasketOrPrice} from '../_shared/ana-catalog-context-v1.mjs';
import {fetchBasketPhoto,photoRequest,basketBrowseRequest,photosAllowed,photosMode,photoCaption,basketPhotoUrl} from '../_shared/ana-photos-v1.mjs';
import {formatBasketProducts,advanceOrderFlow,fetchDeliveryOptions,fetchBasketDetail,submitChatOrder,loadCustomerAddress,isOrderReply,ordersAllowed,ordersMode} from '../_shared/ana-order-flow-v1.mjs';
import {transcribeInboundAudio,AUDIO_MIN_CONFIDENCE,DEFAULT_TRANSCRIBE_MODEL} from '../_shared/ana-audio-v1.mjs';
import {uploadMetaMedia} from '../_shared/whatsapp-meta-media-v1.mjs';
import {voiceMode,voiceAllowed,canSpeak,needsTextCompanion,synthesizeVoice,DEFAULT_VOICE_MODEL,DEFAULT_VOICE_NAME} from '../_shared/ana-voice-v1.mjs';
import {isHumanTeamOpen,afterHoursMessageFor,AFTER_HOURS_NOTICE_WINDOW_HOURS} from '../_shared/ana-hours-v1.mjs';
import {buildAnaRuntimeInstructions,routeAnaMessage} from '../_shared/ana-admin-config-v1.mjs';

const cors={
  'Access-Control-Allow-Origin':'*',
  'Access-Control-Allow-Headers':'authorization, content-type',
  'Access-Control-Allow-Methods':'POST, OPTIONS'
};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json'}});
const clean=(value:unknown,max=500)=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);

function outputText(data:any){
  return (Array.isArray(data?.output)?data.output:[])
    .flatMap((item:any)=>Array.isArray(item?.content)?item.content:[])
    .filter((item:any)=>item?.type==='output_text')
    .map((item:any)=>String(item?.text||''))
    .join('')
    .trim();
}

async function isSimpleGreetingForNewDay(db:any,conversationId:string,inbound:any){
  if(!isSimpleAnaGreeting(inbound?.text_body))return false;
  const current=new Date(inbound?.received_at||inbound?.created_at||'');
  if(!Number.isFinite(current.getTime()))return false;
  const parts=new Intl.DateTimeFormat('en',{timeZone:'America/Cuiaba',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(current);
  const values=Object.fromEntries(parts.filter(part=>part.type!=='literal').map(part=>[part.type,part.value]));
  const dayStart=new Date(Date.UTC(Number(values.year),Number(values.month)-1,Number(values.day),4));
  const prior=await db.from('whatsapp_messages_v1').select('id').eq('conversation_id',conversationId)
    .gte('created_at',dayStart.toISOString()).lt('created_at',current.toISOString()).limit(1).maybeSingle();
  return !prior.error&&!prior.data;
}

async function configuredCatalogWelcome(db:any,conversationId:string,phone:string,customerFirstName:string,behavior:any){
  if(behavior?.first_greeting_enabled===false)return null;
  const mode=String(behavior?.first_greeting_link_mode||'personalized');
  let catalogPath='';
  if(mode==='personalized'){
    const link=await db.rpc('ops2_issue_storefront_catalog_link_v1',{
      p_phone:phone,p_conversation_id:conversationId,p_source_event_key:`ana-first-greeting:${conversationId}:${new Date().toISOString().slice(0,10)}`,
      p_source:'attendance_ana',p_ttl_minutes:120
    });
    if(link.error||link.data?.ok!==true||!link.data?.catalog_path)return null;
    catalogPath=String(link.data.catalog_path);
  }else if(mode!=='normal')return null;
  return buildAnaCatalogWelcome({firstName:customerFirstName,catalogPath,linkMode:mode,messageTemplate:behavior?.first_greeting_message})||null;
}

export async function generateAnaDryRunSuggestion({
  apiKey,model,inboundText,history,operationalContext={},instructions=ANA_DRY_RUN_INSTRUCTIONS,fetchFn=fetch
}:{apiKey:string,model:string,inboundText:string,history:any[],operationalContext?:any,instructions?:string,fetchFn?:typeof fetch}){
  if(!apiKey)return {ok:false,error:'missing_openai_api_key'};
  const input=buildAnaDryRunInput({inboundText,history,operationalContext});
  const started=Date.now();
  try{
    const response=await fetchFn('https://api.openai.com/v1/responses',{
      method:'POST',
      headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},
      body:JSON.stringify({
        model,
        store:false,
        max_output_tokens:500,
        reasoning:{effort:'low'},
        instructions,
        input:[{role:'user',content:[{type:'input_text',text:JSON.stringify(input)}]}],
        text:{format:{type:'json_schema',name:'ana_dry_run_suggestion',strict:true,schema:ANA_DRY_RUN_SCHEMA}}
      }),
      signal:AbortSignal.timeout(15000)
    });
    const data=await response.json().catch(()=>({}));
    if(!response.ok){
      return {ok:false,error:'openai_http_error',status:response.status,response_id:data?.id||null,latency_ms:Date.now()-started,usage:data?.usage||null};
    }
    let parsed:any={};
    try{parsed=JSON.parse(outputText(data)||'{}')}catch{return {ok:false,error:'openai_parse_error',response_id:data?.id||null,latency_ms:Date.now()-started,usage:data?.usage||null}}
    return {ok:true,result:normalizeAnaDryRunResult(parsed),response_id:data?.id||null,latency_ms:Date.now()-started,usage:data?.usage||null};
  }catch(error:any){
    return {ok:false,error:clean(error?.name||'openai_request_error'),error_message:clean(error?.message,240),latency_ms:Date.now()-started};
  }
}

async function resolveOpenAIKey(db:any){
  const direct=Deno.env.get('OPENAI_API_KEY')||'';
  if(direct)return direct;
  try{
    const result=await db.rpc('get_conversation_worker_provider_secret_v1');
    return typeof result.data==='string'?result.data.trim():'';
  }catch{return ''}
}

// Chave de emergência: o segredo ANA_ORDER_LOOKUP=off desliga a consulta de pedido sem publicar nada.
async function loadCustomerOrders(db:any,conversationId:string){
  if((Deno.env.get('ANA_ORDER_LOOKUP')||'').toLowerCase()==='off')return [];
  return await fetchCustomerOrders(db,conversationId);
}

// Chave de emergência: o segredo ANA_CATALOG=off desliga a consulta de preço das cestas sem publicar nada.
async function loadBasketCatalog(inboundText:string){
  if((Deno.env.get('ANA_CATALOG')||'').toLowerCase()==='off')return [];
  if(!mentionsBasketOrPrice(inboundText))return [];
  return await fetchBasketCatalog({baseUrl:Deno.env.get('SUPABASE_URL')||''});
}

function operationalContext(customerFirstName='',customerOrders:any[]=[],inboundKind='text',basketCatalog:any[]=[]){
  return {
    catalog_ordering:'Para consultar produtos e fazer pedido, direcione o cliente ao catálogo/site oficial. O atendimento pode orientar e oferecer atendimento humano, mas esta resposta não cria pedido.',
    human_support:'Atendimento humano está disponível quando o cliente pedir ajuda, quando faltar contexto confiável ou quando houver exceção operacional.',
    never_collect_in_chat:['CPF/CNPJ','endereço completo'],
    dynamic_data_rule:'Preço, estoque, total, composição de cesta, prazo/entrega, pagamento e dados do pedido são dinâmicos. Só afirme esses dados quando vierem explicitamente no contexto (por exemplo em customer_orders); caso contrário, encaminhe para humano ou para o catálogo/site oficial.',
    known_customer_first_name:customerFirstName,
    customer_orders:customerOrders,
    basket_catalog:basketCatalog,
    inbound_kind:inboundKind
  };
}

async function aiGate(db:any,conversationId:string){
  const gate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:conversationId});
  if(gate.error)return {ok:false,allowed:false,error:'ai_gate_rpc_failed'};
  return gate.data||{ok:false,allowed:false,error:'ai_gate_empty'};
}

async function finish(db:any,args:any){
  const result=await db.rpc('ops2_ana_finish_dry_run_v1',args);
  if(result.error)throw new Error(`finish_failed:${result.error.message}`);
  return result.data;
}

async function finishLive(db:any,args:any){
  const result=await db.rpc('ops2_ana_finish_live_job_v1',args);
  if(result.error)throw new Error(`live_finish_failed:${result.error.message}`);
  return result.data;
}

// Quando a ANA precisa passar para a equipe fora do horário (seg a sáb, 8h às 17h), avisa o cliente uma vez a cada
// 10 horas por conversa. Desliga pelo segredo ANA_AFTER_HOURS=off. Qualquer falha aqui não atrapalha o encaminhamento.
async function afterHoursNotice(db:any,job:any,meta:{accessToken:string,graphVersion:string},reason?:string){
  try{
    if((Deno.env.get('ANA_AFTER_HOURS')||'').toLowerCase()==='off')return false;
    if(isHumanTeamOpen())return false;
    const since=new Date(Date.now()-AFTER_HOURS_NOTICE_WINDOW_HOURS*3600000).toISOString();
    const recent=await db.from('whatsapp_ana_jobs_v1').select('id').eq('conversation_id',job.conversation_id)
      .eq('metadata->>after_hours_notice','true').gte('created_at',since).limit(1);
    if(recent.error||(recent.data||[]).length)return false;
    const prepared=await db.rpc('ops2_ana_begin_live_send_v1',{p_job_id:job.id,p_text:afterHoursMessageFor(reason)});
    if(prepared.error||prepared.data?.ok!==true)return false;
    let sent:any;
    try{
      sent=await sendTextViaMeta({accessToken:meta.accessToken,phoneNumberId:prepared.data.phone_number_id,
        toE164:prepared.data.to_phone_e164,text:prepared.data.text,graphVersion:meta.graphVersion,timeoutMs:15000});
    }catch(error:any){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:clean(error instanceof MetaTransportError?error.code:error?.message||'meta_send_error',180)});
      return false;
    }
    const accepted=await db.rpc('ops2_ana_accept_live_outbound_v1',{p_outbox_id:prepared.data.outbox_id,p_provider_message_id:sent.providerMessageId,p_accepted_at:new Date().toISOString()});
    if(accepted.error||accepted.data?.ok!==true){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:'meta_accepted_persist_failed'});
      return false;
    }
    return true;
  }catch(_){return false}
}

// Encaminha para a equipe e, fora do horário, avisa o cliente.
async function finishHandoff(db:any,job:any,meta:{accessToken:string,graphVersion:string},args:any){
  const noticed=await afterHoursNotice(db,job,meta,args?.p_reason);
  return await finishLive(db,noticed?{...args,p_metadata:{...(args.p_metadata||{}),after_hours_notice:true}}:args);
}

// Chave do Admin (tabela) vale mais que o segredo do Supabase.
async function featureMode(db:any,feature:string):Promise<string>{
  let override:string|undefined;
  try{
    const row=await db.from('whatsapp_ana_switches_v1').select('mode').eq('feature',feature).maybeSingle();
    if(!row.error&&row.data?.mode)override=String(row.data.mode);
  }catch(_){}
  return effectiveSwitchMode(override,Deno.env.get(feature));
}

async function sendLiveText(db:any,job:any,meta:{accessToken:string,graphVersion:string},model:string,result:any,generated:any,routeMetadata:any,extra:any={}){
  // Texto com um link do nosso site: vira botão "Abrir catálogo". Qualquer falha segura volta para o texto normal.
  const linkParts=splitSiteLink(result.response_text);
  if(linkParts&&await buttonsEnabledFor(db,job)){
    let cta:any=null;
    try{cta=buildCtaUrlMessage({body:linkParts.body,url:linkParts.url})}catch(_){cta=null}
    if(cta){
      const sentCta=await sendInteractive(db,job,meta,cta);
      if(sentCta.ok===true){
        return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_text:result.response_text,p_confidence:result.confidence,
          p_reason:result.reason,p_model:model,p_provider_response_id:generated.response_id||null,
          p_metadata:{...routeMetadata,...extra,link_button:true,outbox_id:sentCta.outbox_id,message_id:sentCta.message_id,provider_message_id:sentCta.provider_message_id,
            missing_context:result.missing_context,latency_ms:generated.latency_ms||null}});
      }
      if(sentCta.uncertain){
        return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_text:result.response_text,p_confidence:result.confidence,
          p_reason:'link_button_send_uncertain',p_model:model,p_provider_response_id:generated.response_id||null,p_error:sentCta.error,p_metadata:{...routeMetadata,...extra}});
      }
    }
  }
  const prepared=await db.rpc('ops2_ana_begin_live_send_v1',{p_job_id:job.id,p_text:result.response_text});
  if(prepared.error||prepared.data?.ok!==true){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_text:result.response_text,p_confidence:result.confidence,
      p_reason:prepared.data?.error||'live_send_gate_closed',p_model:model,p_provider_response_id:generated.response_id||null,p_metadata:{...routeMetadata,...extra}});
  }
  let sent:any;
  try{
    sent=await sendTextViaMeta({accessToken:meta.accessToken,phoneNumberId:prepared.data.phone_number_id,
      toE164:prepared.data.to_phone_e164,text:prepared.data.text,graphVersion:meta.graphVersion,timeoutMs:15000});
  }catch(error:any){
    const code=error instanceof MetaTransportError?error.code:clean(error?.message||'meta_send_error',180);
    await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:code});
    return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_text:result.response_text,p_confidence:result.confidence,
      p_reason:'meta_send_failed',p_model:model,p_provider_response_id:generated.response_id||null,p_error:code,
      p_metadata:{...routeMetadata,...extra,uncertain:error instanceof MetaTransportError&&error.uncertain===true}});
  }
  const acceptedAt=new Date().toISOString();
  const accepted=await db.rpc('ops2_ana_accept_live_outbound_v1',{p_outbox_id:prepared.data.outbox_id,p_provider_message_id:sent.providerMessageId,p_accepted_at:acceptedAt});
  if(accepted.error||accepted.data?.ok!==true){
    await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:'meta_accepted_persist_failed'});
    return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_reason:'meta_accepted_persist_failed',p_model:model,
      p_provider_response_id:generated.response_id||null,p_error:'meta_accepted_persist_failed',p_metadata:{...routeMetadata,...extra,provider_message_id:sent.providerMessageId}});
  }
  return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_text:result.response_text,p_confidence:result.confidence,
    p_reason:result.reason,p_model:model,p_provider_response_id:generated.response_id||null,
    p_metadata:{...routeMetadata,...extra,outbox_id:prepared.data.outbox_id,message_id:accepted.data?.message_id,provider_message_id:sent.providerMessageId,
      missing_context:result.missing_context,latency_ms:generated.latency_ms||null}});
}

// Resposta em áudio: só para quem mandou áudio e só se a chave ANA_VOICE permitir. Qualquer falha devolve {sent:false}
// e o texto é enviado normalmente. Se o envio ficar incerto (a Meta pode ter entregue), o texto NÃO é reenviado.
async function trySendVoice(db:any,job:any,meta:{accessToken:string,graphVersion:string},apiKey:string,text:string):Promise<any>{
  try{
    const mode=await featureMode(db,'ANA_VOICE');
    if(voiceMode(mode)==='off'||!canSpeak(text))return {sent:false,reason:'voice_off'};
    const conversation=await db.from('conversations').select('wa_contact_e164').eq('id',job.conversation_id).maybeSingle();
    if(!voiceAllowed({mode,phone:conversation.data?.wa_contact_e164,testNumbers:Deno.env.get('ANA_VOICE_TEST_NUMBERS')||''}))return {sent:false,reason:'voice_not_allowed'};
    let chosenVoice='';
    try{const row=await db.from('whatsapp_ana_settings_v1').select('value').eq('key','ANA_VOICE_NAME').maybeSingle();if(!row.error&&row.data?.value)chosenVoice=String(row.data.value)}catch(_){}
    const voice=await synthesizeVoice({apiKey,text,model:Deno.env.get('ANA_VOICE_MODEL')||DEFAULT_VOICE_MODEL,voice:chosenVoice||Deno.env.get('ANA_VOICE_NAME')||DEFAULT_VOICE_NAME});
    if(!voice.ok)return {sent:false,reason:voice.error};
    const prepared=await db.rpc('ops2_ana_begin_live_audio_send_v1',{p_job_id:job.id,p_text:text});
    if(prepared.error||prepared.data?.ok!==true)return {sent:false,reason:prepared.data?.error||'voice_gate_closed'};
    const outboxId=prepared.data.outbox_id;
    let sent:any,mediaId='';
    try{
      const uploaded=await uploadMetaMedia({accessToken:meta.accessToken,graphVersion:meta.graphVersion,phoneNumberId:prepared.data.phone_number_id,
        mimeType:'audio/ogg',filename:'ana.ogg',bytes:voice.bytes});
      mediaId=uploaded.mediaId;
      sent=await sendMediaViaMeta({accessToken:meta.accessToken,phoneNumberId:prepared.data.phone_number_id,toE164:prepared.data.to_phone_e164,
        mediaType:'audio',mediaId,voice:true,graphVersion:meta.graphVersion,timeoutMs:15000});
    }catch(error:any){
      const code=error instanceof MetaTransportError?error.code:clean(error?.message||'voice_send_error',180);
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:outboxId,p_reason:code});
      return {sent:false,reason:code,uncertain:error instanceof MetaTransportError&&error.uncertain===true};
    }
    const accepted=await db.rpc('ops2_ana_accept_live_audio_outbound_v1',{p_outbox_id:outboxId,p_provider_message_id:sent.providerMessageId,p_provider_media_id:mediaId,p_accepted_at:new Date().toISOString()});
    if(accepted.error||accepted.data?.ok!==true){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:outboxId,p_reason:'voice_accepted_persist_failed'});
      return {sent:true,reason:'voice_accepted_persist_failed',provider_message_id:sent.providerMessageId};
    }
    // Cópia para o player do Admin (30 dias). Extra: se falhar, o áudio já foi entregue ao cliente.
    try{
      const messageId=String(accepted.data.message_id);
      const objectPath='outbound/'+messageId+'/ana.ogg';
      const up=await db.storage.from('attendance-media-v1').upload(objectPath,new Blob([voice.bytes],{type:'audio/ogg'}),{contentType:'audio/ogg',upsert:true});
      if(!up.error){
        const row=await db.from('attendance_media_cache_v1').insert({message_id:messageId,object_path:objectPath,mime_type:'audio/ogg',filename:'ana.ogg',expires_at:new Date(Date.now()+30*86400000).toISOString()});
        if(row.error)await db.storage.from('attendance-media-v1').remove([objectPath]);
      }
    }catch(_){/* player do Admin é um extra */}
    return {sent:true,message_id:accepted.data.message_id,outbox_id:outboxId,provider_message_id:sent.providerMessageId};
  }catch(error:any){
    return {sent:false,reason:clean(error?.message||'voice_error',120)};
  }
}

// ---- Botões da ANA (menu "Fazer pedido / Acompanhar pedido / Falar com atendente") ----
// Chave ANA_BUTTONS: 'off' (padrão), 'test' (só números de ANA_BUTTONS_TEST_NUMBERS) ou 'on'.
async function buttonsEnabledFor(db:any,job:any):Promise<boolean>{
  const mode=await featureMode(db,'ANA_BUTTONS');
  if(buttonsMode(mode)==='off')return false;
  if(buttonsMode(mode)==='on')return true;
  const conversation=await db.from('conversations').select('wa_contact_e164').eq('id',job.conversation_id).maybeSingle();
  return buttonsAllowed({mode,phone:conversation.data?.wa_contact_e164,testNumbers:Deno.env.get('ANA_BUTTONS_TEST_NUMBERS')||''});
}

async function sendInteractive(db:any,job:any,meta:{accessToken:string,graphVersion:string},interactive:any):Promise<any>{
  try{
    const prepared=await db.rpc('ops2_ana_begin_live_interactive_send_v1',{p_job_id:job.id,p_interactive:interactive});
    if(prepared.error||prepared.data?.ok!==true)return {ok:false,error:prepared.data?.error||'interactive_gate_closed'};
    let sent:any;
    try{
      sent=await sendInteractiveViaMeta({accessToken:meta.accessToken,phoneNumberId:prepared.data.phone_number_id,toE164:prepared.data.to_phone_e164,
        interactive:prepared.data.interactive,graphVersion:meta.graphVersion,timeoutMs:15000});
    }catch(error:any){
      const code=error instanceof MetaTransportError?error.code:clean(error?.message||'interactive_send_error',180);
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:code});
      return {ok:false,error:code,uncertain:error instanceof MetaTransportError&&error.uncertain===true};
    }
    const accepted=await db.rpc('ops2_ana_accept_live_interactive_outbound_v1',{p_outbox_id:prepared.data.outbox_id,p_provider_message_id:sent.providerMessageId,p_accepted_at:new Date().toISOString()});
    if(accepted.error||accepted.data?.ok!==true){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:'interactive_accepted_persist_failed'});
      return {ok:true,persist_failed:true,provider_message_id:sent.providerMessageId};
    }
    return {ok:true,outbox_id:prepared.data.outbox_id,message_id:accepted.data?.message_id,provider_message_id:sent.providerMessageId};
  }catch(error:any){
    return {ok:false,error:clean(error?.message||'interactive_error',120)};
  }
}

// Texto simples dentro do fluxo de botões (não encerra o trabalho).
async function sendPlainText(db:any,job:any,meta:{accessToken:string,graphVersion:string},text:string):Promise<boolean>{
  try{
    const prepared=await db.rpc('ops2_ana_begin_live_send_v1',{p_job_id:job.id,p_text:text});
    if(prepared.error||prepared.data?.ok!==true)return false;
    let sent:any;
    try{
      sent=await sendTextViaMeta({accessToken:meta.accessToken,phoneNumberId:prepared.data.phone_number_id,
        toE164:prepared.data.to_phone_e164,text:prepared.data.text,graphVersion:meta.graphVersion,timeoutMs:15000});
    }catch(error:any){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:clean(error instanceof MetaTransportError?error.code:error?.message||'meta_send_error',180)});
      return false;
    }
    const accepted=await db.rpc('ops2_ana_accept_live_outbound_v1',{p_outbox_id:prepared.data.outbox_id,p_provider_message_id:sent.providerMessageId,p_accepted_at:new Date().toISOString()});
    if(accepted.error||accepted.data?.ok!==true){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:'meta_accepted_persist_failed'});
      return false;
    }
    return true;
  }catch(_){return false}
}

// O cliente pediu "menu"/"ajuda": mostra os três botões. Se não puder (chave desligada ou erro), segue o fluxo normal.
async function trySendMenu(db:any,job:any,meta:{accessToken:string,graphVersion:string},model:string):Promise<any>{
  if(!(await buttonsEnabledFor(db,job)))return null;
  const sent=await sendInteractive(db,job,meta,buildMenuMessage());
  if(sent.ok!==true){
    if(sent.uncertain)return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_reason:'menu_send_uncertain',p_model:model,p_error:sent.error,p_metadata:{buttons:true}});
    return null;
  }
  return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_reason:'ana_menu_shown',p_model:model,
    p_metadata:{buttons:true,message_id:sent.message_id||null,provider_message_id:sent.provider_message_id||null}});
}

// ---- Fotos das cestas (as mesmas do site). Chave ANA_PHOTOS: 'off' (padrão), 'test' (ANA_PHOTOS_TEST_NUMBERS) ou 'on'. ----
async function photosEnabledFor(db:any,job:any):Promise<boolean>{
  const mode=await featureMode(db,'ANA_PHOTOS');
  if(photosMode(mode)==='off')return false;
  if(photosMode(mode)==='on')return true;
  const conversation=await db.from('conversations').select('wa_contact_e164').eq('id',job.conversation_id).maybeSingle();
  return photosAllowed({mode,phone:conversation.data?.wa_contact_e164,testNumbers:Deno.env.get('ANA_PHOTOS_TEST_NUMBERS')||''});
}

async function sendPhoto(db:any,job:any,meta:{accessToken:string,graphVersion:string},key:string,caption:string,slot=0):Promise<any>{
  try{
    const bytes=await fetchBasketPhoto({key});
    if(!bytes)return {ok:false,error:'photo_unavailable'};
    const prepared=await db.rpc('ops2_ana_begin_live_image_send_v1',{p_job_id:job.id,p_caption:caption,p_slot:slot});
    if(prepared.error||prepared.data?.ok!==true)return {ok:false,error:prepared.data?.error||'photo_gate_closed'};
    const outboxId=prepared.data.outbox_id;
    let sent:any,mediaId='';
    try{
      const uploaded=await uploadMetaMedia({accessToken:meta.accessToken,graphVersion:meta.graphVersion,phoneNumberId:prepared.data.phone_number_id,
        mimeType:'image/jpeg',filename:`cesta-${key}.jpg`,bytes});
      mediaId=uploaded.mediaId;
      sent=await sendMediaViaMeta({accessToken:meta.accessToken,phoneNumberId:prepared.data.phone_number_id,toE164:prepared.data.to_phone_e164,
        mediaType:'image',mediaId,caption,graphVersion:meta.graphVersion,timeoutMs:15000});
    }catch(error:any){
      const code=error instanceof MetaTransportError?error.code:clean(error?.message||'photo_send_error',180);
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:outboxId,p_reason:code});
      return {ok:false,error:code,uncertain:error instanceof MetaTransportError&&error.uncertain===true};
    }
    const accepted=await db.rpc('ops2_ana_accept_live_image_outbound_v1',{p_outbox_id:outboxId,p_provider_message_id:sent.providerMessageId,p_provider_media_id:mediaId,p_accepted_at:new Date().toISOString()});
    if(accepted.error||accepted.data?.ok!==true){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:outboxId,p_reason:'photo_accepted_persist_failed'});
      return {ok:true,persist_failed:true};
    }
    // Cópia para a tela de atendimento do Admin (30 dias). Extra: se falhar, a foto já foi entregue.
    try{
      const messageId=String(accepted.data.message_id);
      const objectPath='outbound/'+messageId+'/cesta-'+key+'.jpg';
      const up=await db.storage.from('attendance-media-v1').upload(objectPath,new Blob([bytes],{type:'image/jpeg'}),{contentType:'image/jpeg',upsert:true});
      if(!up.error){
        const row=await db.from('attendance_media_cache_v1').insert({message_id:messageId,object_path:objectPath,mime_type:'image/jpeg',filename:'cesta-'+key+'.jpg',expires_at:new Date(Date.now()+30*86400000).toISOString()});
        if(row.error)await db.storage.from('attendance-media-v1').remove([objectPath]);
      }
    }catch(_){/* cópia do Admin é um extra */}
    return {ok:true,message_id:accepted.data.message_id};
  }catch(error:any){
    return {ok:false,error:clean(error?.message||'photo_error',120)};
  }
}

// O cliente pediu foto da cesta. Com os botões liberados: mostra o menu para escolher UMA cesta (ou, se já disse qual, mostra
// foto + produtos) e o resto segue pelos botões. Sem botões: manda a foto da cesta pedida, ou pergunta qual ela quer ver.
// Com browse=true (cliente perguntou valor/modelos das cestas) só precisa dos botões: abre a lista de cestas com preço.
async function trySendPhotoRequest(db:any,job:any,meta:{accessToken:string,graphVersion:string},model:string,wanted:{key:string|null,browse?:boolean}):Promise<any>{
  const browse=wanted.browse===true;
  if(browse?!(await buttonsEnabledFor(db,job)):!(await photosEnabledFor(db,job)))return null;
  const baseUrl=Deno.env.get('SUPABASE_URL')||'';
  const catalog=(await fetchBasketCatalog({baseUrl})).filter((item:any)=>item.key&&item.available&&(browse||basketPhotoUrl(item.key)));
  if(!catalog.length)return null;
  const basket=wanted.key?catalog.find((item:any)=>item.key===wanted.key):null;
  if(wanted.key&&!basket)return null;
  const buttonsOk=await buttonsEnabledFor(db,job);
  if(buttonsOk){
    const ordersOn=await ordersEnabledFor(db,job);
    return await handleOrderReply(db,job,basket?`ana:o:b:${basket.key}`:'ana:o:start',meta,model,!ordersOn);
  }
  if(!basket){
    const names=catalog.map((item:any)=>item.name).join(', ');
    const asked=await sendPlainText(db,job,meta,`Qual cesta você quer ver? Temos: ${names}. Me diga o nome, por exemplo "foto da cesta ${catalog[0].name.toLowerCase()}". 😊`);
    return asked?await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_reason:'ana_photo_ask_which',p_model:model,p_metadata:{}}):null;
  }
  const photo=await sendPhoto(db,job,meta,basket.key,photoCaption(basket),0);
  if(photo.ok!==true)return null;
  const detail=await fetchBasketDetail({baseUrl,basketId:basket.id});
  if(detail?.items?.length)await sendPlainText(db,job,meta,formatBasketProducts({name:basket.name,price:basket.price,items:detail.items}));
  await sendPlainText(db,job,meta,`Para fazer o pedido da cesta ${basket.name}, acesse: ${await issueCatalogLink(db,job)}`);
  return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_reason:'ana_photo_sent',p_model:model,p_metadata:{photo_key:basket.key}});
}

// Link do catálogo com código pessoal (vale 2 h). Sem ele, vale o link comum.
async function issueCatalogLink(db:any,job:any):Promise<string>{
  let link='https://www.donaantonia.com.br/site/';
  try{
    const conversation=await db.from('conversations').select('wa_contact_e164').eq('id',job.conversation_id).maybeSingle();
    const issued=await db.rpc('ops2_issue_storefront_catalog_link_v1',{p_phone:conversation.data?.wa_contact_e164,p_conversation_id:job.conversation_id,
      p_source_event_key:`ana-button-order:${job.conversation_id}:${new Date().toISOString().slice(0,13)}`,p_source:'attendance_ana',p_ttl_minutes:120});
    const code=String(issued.data?.catalog_path||'').match(/^\/catalogo_(\d{4})$/)?.[1];
    if(!issued.error&&issued.data?.ok===true&&code)link='https://www.donaantonia.com.br/site/?catalog_code='+code;
  }catch(_){/* sem link personalizado, vale o link comum */}
  return link;
}

// Pedido pelo chat (rascunho e resumo; ainda não cria pedido). Chave ANA_ORDERS: 'off' (padrão), 'test' (ANA_ORDERS_TEST_NUMBERS) ou 'on'.
async function ordersEnabledFor(db:any,job:any):Promise<boolean>{
  const mode=await featureMode(db,'ANA_ORDERS');
  if(ordersMode(mode)==='off')return false;
  if(ordersMode(mode)==='on')return true;
  const conversation=await db.from('conversations').select('wa_contact_e164').eq('id',job.conversation_id).maybeSingle();
  return ordersAllowed({mode,phone:conversation.data?.wa_contact_e164,testNumbers:Deno.env.get('ANA_ORDERS_TEST_NUMBERS')||''});
}

async function handleOrderReply(db:any,job:any,replyId:string,meta:{accessToken:string,graphVersion:string},model:string,browseOnly=false):Promise<any>{
  const base={buttons:true,reply_id:replyId,order_flow:true};
  const conversation=(await db.from('conversations').select('id,customer_id,wa_contact_e164').eq('id',job.conversation_id).maybeSingle()).data;
  const baseUrl=Deno.env.get('SUPABASE_URL')||'';
  const account=await db.from('whatsapp_accounts').select('phone_e164').eq('id',job.whatsapp_account_id).maybeSingle();
  const storeLine=String(account.data?.phone_e164||'').replace(/\D/g,'').slice(-4);
  const outcome=await advanceOrderFlow({db,conversation,replyId:replyId==='ana:pedido'?'ana:o:start':replyId,deps:{
    catalog:()=>fetchBasketCatalog({baseUrl}),
    basketDetail:(id:string)=>fetchBasketDetail({baseUrl,basketId:id}),
    deliveryOptions:()=>fetchDeliveryOptions({baseUrl}),
    address:()=>loadCustomerAddress(db,conversation),
    siteLink:()=>issueCatalogLink(db,job),
    sendInteractive:(message:any)=>sendInteractive(db,job,meta,message),
    sendText:(text:string)=>sendPlainText(db,job,meta,text),
    createOrder:(draft:any)=>submitChatOrder({baseUrl,draft,conversation,storeLine}),
    sendPhoto:async(basket:any)=>{if(await photosEnabledFor(db,job))await sendPhoto(db,job,meta,basket.key,photoCaption(basket),0)},
    browseOnly,
  }});
  if(outcome.ok===true){
    return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_reason:outcome.reason||'order_step',p_model:model,
      p_metadata:{...base,order_step:outcome.step||null,order_id:outcome.order_id||null}});
  }
  // Quando só uma pessoa resolve, o cliente nunca fica sem resposta.
  if(outcome.reason==='order_submit_uncertain'){
    await sendPlainText(db,job,meta,'Estou conferindo se o seu pedido foi registrado. Em breve um atendente entrará em contato para confirmar. 😊');
  }else if(outcome.reason==='order_submit_failed'){
    await sendPlainText(db,job,meta,'Não consegui concluir o pedido por aqui. Já avisei a equipe, e um atendente vai te ajudar. 😊');
  }else if(outcome.reason!=='order_send_failed'&&outcome.reason!=='order_send_uncertain'&&isHumanTeamOpen()){
    await sendPlainText(db,job,meta,'Certo! Já avisei a equipe, e uma pessoa vai te atender por aqui. 😊');
  }
  if(outcome.reason==='order_send_uncertain'){
    return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_reason:'order_send_uncertain',p_model:model,p_error:outcome.error||null,p_metadata:base});
  }
  return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:outcome.reason||'order_handoff',p_model:model,p_metadata:{...base,error:outcome.error||null}});
}

// O cliente tocou um botão da ANA. Tudo aqui é decidido por código, sem IA.
async function handleButtonReply(db:any,job:any,replyId:string,meta:{accessToken:string,graphVersion:string},model:string):Promise<any>{
  const base={buttons:true,reply_id:replyId};
  if(!(await buttonsEnabledFor(db,job)))return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'buttons_disabled',p_model:model,p_metadata:base});
  if(isOrderReply(replyId)||replyId==='ana:pedido'){
    if(await ordersEnabledFor(db,job))return await handleOrderReply(db,job,replyId,meta,model);
    // Pedido pelo chat desligado: o cliente ainda pode ver cestas, fotos e produtos; para pedir, vai para o site.
    if(isOrderReply(replyId))return await handleOrderReply(db,job,replyId,meta,model,true);
  }
  const generated={response_id:null,latency_ms:0};
  const textResult=(text:string,reason:string)=>({decision:'suggest',confidence:1,response_text:text,reason,missing_context:[]});
  if(replyId==='ana:humano'){
    if(isHumanTeamOpen())await sendPlainText(db,job,meta,'Certo! Já avisei a equipe, e uma pessoa vai te atender por aqui. 😊');
    return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'button_human',p_model:model,p_metadata:base});
  }
  if(replyId==='ana:pedido'){
    const link=await issueCatalogLink(db,job);
    return await sendLiveText(db,job,meta,model,textResult(`Para escolher os produtos e fazer seu pedido, acesse: ${link}\nSe precisar de ajuda, é só me chamar por aqui. 😊`,'ana_button_order'),generated,base);
  }
  if(replyId==='ana:acompanhar'){
    const orders=await loadCustomerOrders(db,job.conversation_id);
    return await sendLiveText(db,job,meta,model,textResult(describeOrdersForCustomer(orders),'ana_button_track'),generated,base);
  }
  return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'button_unknown',p_model:model,p_metadata:base});
}

async function processLiveJob(db:any,job:any,apiKey:string,model:string,meta:{accessToken:string,graphVersion:string}){
  const firstGate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:job.conversation_id});
  if(firstGate.error||firstGate.data?.allowed!==true){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'ai_gate_closed_before_generation',p_model:model,p_metadata:{gate:firstGate.data||null}});
  }
  const inbound=await db.from('whatsapp_messages_v1').select('id,direction,message_type,text_body,provider_message_id,created_at,received_at,metadata')
    .eq('id',job.inbound_message_id).maybeSingle();
  const isAudio=inbound.data?.message_type==='audio';
  const replyId=inbound.data?.message_type==='interactive'?interactiveReplyId(inbound.data):'';
  if(inbound.error||!inbound.data||inbound.data.direction!=='inbound'||(!isAudio&&!replyId&&(inbound.data.message_type!=='text'||!String(inbound.data.text_body||'').trim()))){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'inbound_not_supported',p_model:model});
  }
  if(replyId)return await handleButtonReply(db,job,replyId,meta,model);
  // Áudio: vira texto antes de tudo. Qualquer falha encaminha para humano.
  let inboundText=String(inbound.data.text_body||'');
  if(isAudio){
    if((Deno.env.get('ANA_AUDIO')||'').toLowerCase()==='off'){
      return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'audio_disabled',p_model:model,p_metadata:{inbound_kind:'audio'}});
    }
    const transcript=await transcribeInboundAudio({message:inbound.data,apiKey,accessToken:meta.accessToken,graphVersion:meta.graphVersion,
      model:Deno.env.get('ANA_TRANSCRIBE_MODEL')||DEFAULT_TRANSCRIBE_MODEL});
    if(!transcript.ok){
      return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'audio_transcription_failed',p_model:model,p_error:transcript.error,p_metadata:{inbound_kind:'audio'}});
    }
    inboundText=transcript.text;
    try{
      await db.from('whatsapp_messages_v1').update({metadata:{...(inbound.data.metadata||{}),transcript:{text:inboundText,model:transcript.model,at:new Date().toISOString()}}}).eq('id',inbound.data.id);
    }catch(_){/* a transcrição guardada é um extra para a equipe; não impede a resposta */}
  }
  if(!isAudio&&menuRequested(inboundText)){
    const menu=await trySendMenu(db,job,meta,model);
    if(menu)return menu;
  }
  if(!isAudio){
    const wanted=photoRequest(inboundText);
    if(wanted.wants){
      const photos=await trySendPhotoRequest(db,job,meta,model,wanted);
      if(photos)return photos;
    }else{
      const browse=basketBrowseRequest(inboundText);
      if(browse.wants){
        const list=await trySendPhotoRequest(db,job,meta,model,{key:browse.key,browse:true});
        if(list)return list;
      }
    }
  }
  const activeConfig=await db.rpc('ops2_ana_active_config_v1');
  if(activeConfig.error||activeConfig.data?.ok!==true){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'active_config_invalid',p_model:model});
  }
  const configuration=activeConfig.data.configuration;
  const account=await db.from('whatsapp_accounts').select('phone_e164').eq('id',job.whatsapp_account_id).maybeSingle();
  if(account.error||!account.data?.phone_e164){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'active_config_invalid',p_model:model});
  }
  const channel=String(account.data.phone_e164).replace(/\D/g,'').slice(-4);
  const conversation=await db.from('conversations').select('customer_id,wa_contact_e164').eq('id',job.conversation_id).maybeSingle();
  if(conversation.error||!conversation.data){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'conversation_context_unavailable',p_model:model,
      p_metadata:{active_version:activeConfig.data.version}});
  }
  const customerOrders=await loadCustomerOrders(db,job.conversation_id);
  const basketCatalog=await loadBasketCatalog(inboundText);
  const routed=routeAnaMessage(configuration,inboundText,channel,{humanMode:false,customerLinked:Boolean(conversation.data.customer_id),hasCustomerOrders:customerOrders.length>0,hasBasketCatalog:basketCatalog.length>0});
  const routeMetadata={trigger_key:routed.triggerKey||null,active_version:activeConfig.data.version};
  if(routed.path==='handoff'){
    return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:routed.reason||'admin_trigger_handoff',p_model:model,
      p_metadata:{trigger_key:routed.triggerKey||null,active_version:activeConfig.data.version}});
  }
  if(routed.path==='actions'){
    let fixedReply='';
    for(const action of routed.actions||[]){
      const actionGate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:job.conversation_id});
      if(actionGate.error||actionGate.data?.allowed!==true)return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'human_takeover_during_trigger_actions',p_model:model,p_metadata:{trigger_key:routed.triggerKey,active_version:activeConfig.data.version}});
      if(action.type==='handoff')return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'admin_trigger_handoff',p_model:model,p_metadata:{trigger_key:routed.triggerKey,active_version:activeConfig.data.version}});
      if(action.type==='label'){
        const labeled=await db.rpc('ops2_ana_apply_trigger_label_v1',{p_conversation_id:job.conversation_id,p_label_id:action.labelId,p_trigger_key:routed.triggerKey});
        if(labeled.error||labeled.data?.ok!==true)return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:labeled.data?.error||'trigger_label_failed',p_model:model});
      }
      if(action.type==='remove_label'){
        const unlabeled=await db.rpc('ops2_ana_remove_trigger_label_v1',{p_conversation_id:job.conversation_id,p_label_id:action.labelId,p_trigger_key:routed.triggerKey});
        if(unlabeled.error||unlabeled.data?.ok!==true)return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:unlabeled.data?.error||'trigger_label_remove_failed',p_model:model});
      }
      if(action.type==='fixed_reply')fixedReply=action.responseText||fixedReply;
    }
    if(fixedReply)routed.path='fixed_reply',routed.responseText=fixedReply;
    else if((routed.actions||[]).some((action:any)=>action.type==='continue_ai'))routed.path='ai';
    else return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'no_reply',p_reason:'admin_trigger_actions_completed',p_model:model,p_metadata:{trigger_key:routed.triggerKey,active_version:activeConfig.data.version}});
  }
  if(routed.path==='label'||routed.path==='remove_label'){
    const labelGate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:job.conversation_id});
    if(labelGate.error||labelGate.data?.allowed!==true)return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'human_takeover_before_trigger_label',p_model:model});
    const removing=routed.path==='remove_label';
    const labeled=await db.rpc(removing?'ops2_ana_remove_trigger_label_v1':'ops2_ana_apply_trigger_label_v1',{p_conversation_id:job.conversation_id,p_label_id:routed.labelId,p_trigger_key:routed.triggerKey});
    if(labeled.error||labeled.data?.ok!==true)return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:labeled.data?.error||(removing?'trigger_label_remove_failed':'trigger_label_failed'),p_model:model});
    return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'no_reply',p_reason:removing?'admin_trigger_label_removed':'admin_trigger_label_applied',p_model:model,
      p_metadata:{trigger_key:routed.triggerKey,active_version:activeConfig.data.version}});
  }
  const historyResult=await db.from('whatsapp_messages_v1').select('direction,text_body,message_type,metadata,sender_kind,created_at,received_at,sent_at')
    .eq('conversation_id',job.conversation_id).or('text_body.not.is.null,message_type.eq.audio').order('created_at',{ascending:false}).limit(12);
  if(historyResult.error)throw new Error(`history_failed:${historyResult.error.message}`);
  // Áudios entram no histórico pela transcrição, quando existir.
  const history=(historyResult.data||[]).reverse()
    .map((row:any)=>({...row,text_body:row.text_body||(row.message_type==='audio'?(row.metadata?.transcript?.text?`[áudio transcrito] ${row.metadata.transcript.text}`:''):'')}))
    .filter((row:any)=>String(row.text_body||'').trim());
  const customerFirstName=await linkedCustomerFirstName(db,job.conversation_id);
  let generated:any;
  if(routed.path==='fixed_reply'){
    generated={ok:true,result:normalizeAnaDryRunResult({decision:'suggest',confidence:1,response_text:routed.responseText,reason:'admin_trigger_fixed_reply',missing_context:[]}),latency_ms:0};
  }else if(await isSimpleGreetingForNewDay(db,job.conversation_id,{...inbound.data,text_body:inboundText})){
    const greetingName=configuration?.behavior?.use_known_first_name_on_first_greeting===false?'':customerFirstName;
    const welcome=conversation.data?.wa_contact_e164?await configuredCatalogWelcome(db,job.conversation_id,conversation.data.wa_contact_e164,greetingName,configuration?.behavior||{}):null;
    generated=welcome?{ok:true,result:normalizeAnaDryRunResult({decision:'suggest',confidence:0.99,response_text:welcome,reason:'first_greeting_of_day',missing_context:[]}),latency_ms:0}:null;
  }
  if(!generated)generated=await generateAnaDryRunSuggestion({apiKey,model,inboundText,history,operationalContext:operationalContext(customerFirstName,customerOrders,isAudio?'audio_transcript':'text',basketCatalog),instructions:buildAnaRuntimeInstructions(configuration)});
  if(!generated.ok)return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_reason:generated.error,p_model:model,
    p_provider_response_id:generated.response_id||null,p_error:generated.error,p_metadata:{...routeMetadata,latency_ms:generated.latency_ms||null}});
  const secondGate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:job.conversation_id});
  if(secondGate.error||secondGate.data?.allowed!==true){
    return await finishLive(db,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_reason:'human_takeover_during_generation',p_model:model,
      p_provider_response_id:generated.response_id||null,p_metadata:routeMetadata});
  }
  const result=generated.result;
  if(result.decision==='no_reply')return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'no_reply',p_reason:result.reason,
    p_model:model,p_provider_response_id:generated.response_id||null,p_metadata:{...routeMetadata,missing_context:result.missing_context,latency_ms:generated.latency_ms||null}});
  if(!shouldSendAnaLiveReply({decision:result.decision,confidence:result.confidence,responseText:result.response_text,...(isAudio?{minConfidence:AUDIO_MIN_CONFIDENCE}:{})})){
    return await finishHandoff(db,job,meta,{p_job_id:job.id,p_status:'skipped',p_decision:'handoff',p_text:result.response_text,p_confidence:result.confidence,
      p_reason:'human_review_required',p_model:model,p_provider_response_id:generated.response_id||null,
      p_metadata:{...routeMetadata,source_reason:result.reason,missing_context:result.missing_context,latency_ms:generated.latency_ms||null}});
  }
  let voiceMeta:any={};
  if(isAudio){
    const voice=await trySendVoice(db,job,meta,apiKey,result.response_text);
    voiceMeta={voice_sent:voice.sent===true,voice_reason:voice.reason||null};
    if(voice.uncertain){
      return await finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_text:result.response_text,p_confidence:result.confidence,
        p_reason:'voice_send_uncertain',p_model:model,p_provider_response_id:generated.response_id||null,p_error:voice.reason,p_metadata:{...routeMetadata,...voiceMeta}});
    }
    if(voice.sent&&!needsTextCompanion(result.response_text)){
      return await finishLive(db,{p_job_id:job.id,p_status:'completed',p_decision:'suggest',p_text:result.response_text,p_confidence:result.confidence,
        p_reason:result.reason,p_model:model,p_provider_response_id:generated.response_id||null,
        p_metadata:{...routeMetadata,...voiceMeta,message_id:voice.message_id,outbox_id:voice.outbox_id,provider_message_id:voice.provider_message_id,
          missing_context:result.missing_context,latency_ms:generated.latency_ms||null}});
    }
  }
  return await sendLiveText(db,job,meta,model,result,generated,routeMetadata,voiceMeta);
}

async function processJob(db:any,job:any,apiKey:string,model:string){
  const firstGate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:job.conversation_id});
  if(firstGate.error||firstGate.data?.allowed!==true){
    return await finish(db,{p_job_id:job.id,p_status:'skipped',p_reason:'human_or_ai_gate_closed_before_generation',p_model:model,p_metadata:{dry_run_not_sendable:true,gate:firstGate.data||null}});
  }

  const inbound=await db.from('whatsapp_messages_v1').select('id,conversation_id,direction,message_type,text_body,provider_message_id,created_at,received_at').eq('id',job.inbound_message_id).maybeSingle();
  if(inbound.error||!inbound.data||inbound.data.direction!=='inbound'||inbound.data.message_type!=='text'||!String(inbound.data.text_body||'').trim()){
    return await finish(db,{p_job_id:job.id,p_status:'skipped',p_reason:'inbound_not_supported',p_model:model,p_metadata:{dry_run_not_sendable:true}});
  }

  const historyResult=await db.from('whatsapp_messages_v1')
    .select('direction,text_body,sender_kind,created_at,received_at,sent_at')
    .eq('conversation_id',job.conversation_id)
    .not('text_body','is',null)
    .order('created_at',{ascending:false})
    .limit(12);
  if(historyResult.error)throw new Error(`history_failed:${historyResult.error.message}`);
  const history=(historyResult.data||[]).reverse();

  const customerFirstName=await linkedCustomerFirstName(db,job.conversation_id);
  const customerOrders=await loadCustomerOrders(db,job.conversation_id);
  const generated=await generateAnaDryRunSuggestion({apiKey,model,inboundText:inbound.data.text_body,history,operationalContext:operationalContext(customerFirstName,customerOrders)});
  if(!generated.ok){
    return await finish(db,{p_job_id:job.id,p_status:'failed',p_reason:generated.error,p_model:model,p_provider_response_id:generated.response_id||null,p_last_error:generated.error,p_metadata:{dry_run_not_sendable:true,latency_ms:generated.latency_ms||null,usage:generated.usage||null}});
  }

  const secondGate=await db.rpc('ops2_attendance_ai_gate_v1',{p_conversation_id:job.conversation_id});
  if(secondGate.error||secondGate.data?.allowed!==true){
    return await finish(db,{p_job_id:job.id,p_status:'skipped',p_reason:'human_takeover_during_generation',p_model:model,p_provider_response_id:generated.response_id||null,p_metadata:{dry_run_not_sendable:true,latency_ms:generated.latency_ms||null,usage:generated.usage||null}});
  }

  const result=generated.result;
  return await finish(db,{
    p_job_id:job.id,
    p_status:'completed',
    p_decision:result.decision,
    p_suggestion_text:result.response_text,
    p_confidence:result.confidence,
    p_reason:result.reason,
    p_model:model,
    p_provider_response_id:generated.response_id||null,
    p_metadata:{dry_run_not_sendable:true,missing_context:result.missing_context,latency_ms:generated.latency_ms||null,usage:generated.usage||null}
  });
}

Deno.serve(async(req:Request)=>{
  if(req.method==='OPTIONS')return new Response('',{status:204,headers:cors});
  if(req.method!=='POST')return json({ok:false,error:'method_not_allowed'},405);

  const serviceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
  const authorization=req.headers.get('authorization')||'';
  if(!serviceKey||authorization!==`Bearer ${serviceKey}`)return json({ok:false,error:'worker_not_authorized'},401);

  const supabaseUrl=Deno.env.get('SUPABASE_URL')||'';
  const model=Deno.env.get('ANA_OPENAI_MODEL')||'gpt-6-luna';
  const metaAccessToken=Deno.env.get('META_WHATSAPP_ACCESS_TOKEN')||'';
  const metaGraphVersion=Deno.env.get('META_WHATSAPP_GRAPH_VERSION')||'';
  if(!supabaseUrl||!serviceKey)return json({ok:false,error:'worker_not_configured'},503);

  const db=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const apiKey=await resolveOpenAIKey(db);
  if(!apiKey)return json({ok:false,error:'openai_not_configured'},503);
  const body=await req.json().catch(()=>({}));
  const limit=Math.max(1,Math.min(3,Number(body?.limit)||1));
  const live=body?.mode==='live';
  if(live&&(!metaAccessToken||!/^v\d+\.\d+$/.test(metaGraphVersion)))return json({ok:false,error:'meta_not_configured'},503);
  const claimed=await db.rpc(live?'ops2_ana_claim_live_v1':'ops2_ana_claim_dry_run_v1',{p_limit:limit});
  if(claimed.error)return json({ok:false,error:'claim_failed',detail:clean(claimed.error.message)},500);

  const jobs=Array.isArray(claimed.data)?claimed.data:[];
  const results=[];
  for(const job of jobs){
    try{results.push(await (live?processLiveJob(db,job,apiKey,model,{accessToken:metaAccessToken,graphVersion:metaGraphVersion}):processJob(db,job,apiKey,model)))}
    catch(error:any){
      try{results.push(await (live?finishLive(db,{p_job_id:job.id,p_status:'failed',p_decision:'handoff',p_reason:'worker_exception',p_model:model,p_error:clean(error?.message,500)}):finish(db,{p_job_id:job.id,p_status:'failed',p_reason:'worker_exception',p_model:model,p_last_error:clean(error?.message,500),p_metadata:{dry_run_not_sendable:true}})))}
      catch{results.push({ok:false,job_id:job.id,error:'worker_and_finish_failed'})}
    }
  }

  return json({ok:true,dry_run:!live,dry_run_not_sendable:!live,claimed:jobs.length,results});
});
