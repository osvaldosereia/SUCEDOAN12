import {effectiveSwitchMode} from '../_shared/ana-switches-v1.mjs';
import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';
import {sendTextViaMeta,MetaTransportError} from '../_shared/whatsapp-meta-transport-v1.mjs';
import {FOLLOWUP_MESSAGE,followupMode,followupAllowed,followupRules,isFollowupWindow,keysMatch} from '../_shared/ana-followup-v1.mjs';

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const clean=(value:unknown,max=180)=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);

// Chamada a cada 10 minutos pelo agendamento do banco (cron 'ana-followup-v1'), com a chave interna no cabeçalho.
// Chave de liberação ANA_FOLLOWUP: 'off' (padrão), 'test' (só números de ANA_FOLLOWUP_TEST_NUMBERS) ou 'on'.
Deno.serve(async(req:Request)=>{
  if(req.method!=='POST')return json({ok:false,error:'method_not_allowed'},405);
  if(!keysMatch(req.headers.get('x-ana-followup-key'),Deno.env.get('ANA_FOLLOWUP_KEY')))return json({ok:false,error:'not_authorized'},401);

  const earlyUrl=Deno.env.get('SUPABASE_URL')||'';
  const earlyKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
  if(!earlyUrl||!earlyKey)return json({ok:false,error:'not_configured'},503);
  const earlyDb=createClient(earlyUrl,earlyKey,{auth:{persistSession:false,autoRefreshToken:false}});
  let override:string|undefined;
  try{const row=await earlyDb.from('whatsapp_ana_switches_v1').select('mode').eq('feature','ANA_FOLLOWUP').maybeSingle();if(!row.error&&row.data?.mode)override=String(row.data.mode)}catch(_){}
  const mode=effectiveSwitchMode(override,Deno.env.get('ANA_FOLLOWUP'));
  if(followupMode(mode)==='off')return json({ok:true,skipped:'off'});
  const rules=followupRules({mode,ignoreHours:Deno.env.get('ANA_FOLLOWUP_IGNORE_HOURS'),testMinutes:Deno.env.get('ANA_FOLLOWUP_TEST_MINUTES')});
  if(!rules.ignoreWindow&&!isFollowupWindow())return json({ok:true,skipped:'outside_window'});

  const supabaseUrl=Deno.env.get('SUPABASE_URL')||'';
  const serviceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
  const accessToken=Deno.env.get('META_WHATSAPP_ACCESS_TOKEN')||'';
  const graphVersion=Deno.env.get('META_WHATSAPP_GRAPH_VERSION')||'';
  if(!supabaseUrl||!serviceKey||!accessToken||!/^v\d+\.\d+$/.test(graphVersion))return json({ok:false,error:'not_configured'},503);
  const db=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});

  const candidates=await db.rpc('ops2_ana_followup_candidates_v1',{p_limit:5,p_min_minutes:rules.minMinutes});
  if(candidates.error)return json({ok:false,error:'candidates_failed',detail:clean(candidates.error.message)},500);
  const testNumbers=Deno.env.get('ANA_FOLLOWUP_TEST_NUMBERS')||'';
  const results:any[]=[];
  for(const candidate of (candidates.data||[])){
    if(!followupAllowed({mode,phone:candidate.phone,testNumbers})){results.push({token_id:candidate.token_id,skipped:'not_allowed'});continue}
    const prepared=await db.rpc('ops2_ana_begin_followup_send_v1',{p_token_id:candidate.token_id,p_text:FOLLOWUP_MESSAGE,p_min_minutes:rules.minMinutes});
    if(prepared.error||prepared.data?.ok!==true){results.push({token_id:candidate.token_id,skipped:prepared.data?.error||'begin_failed'});continue}
    let sent:any;
    try{
      sent=await sendTextViaMeta({accessToken,phoneNumberId:prepared.data.phone_number_id,toE164:prepared.data.to_phone_e164,
        text:prepared.data.text,graphVersion,timeoutMs:15000});
    }catch(error:any){
      const code=clean(error instanceof MetaTransportError?error.code:error?.message||'meta_send_error');
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:code});
      await db.rpc('ops2_ana_finish_followup_v1',{p_token_id:candidate.token_id,p_status:'failed',p_reason:code});
      results.push({token_id:candidate.token_id,failed:code});
      continue;
    }
    const accepted=await db.rpc('ops2_ana_accept_live_outbound_v1',{p_outbox_id:prepared.data.outbox_id,p_provider_message_id:sent.providerMessageId,p_accepted_at:new Date().toISOString()});
    if(accepted.error||accepted.data?.ok!==true){
      await db.rpc('ops2_ana_fail_live_send_v1',{p_outbox_id:prepared.data.outbox_id,p_reason:'meta_accepted_persist_failed'});
      await db.rpc('ops2_ana_finish_followup_v1',{p_token_id:candidate.token_id,p_status:'sent',p_reason:'meta_accepted_persist_failed'});
      results.push({token_id:candidate.token_id,sent:true,persist_failed:true});
      continue;
    }
    await db.rpc('ops2_ana_finish_followup_v1',{p_token_id:candidate.token_id,p_status:'sent',p_message_id:accepted.data?.message_id||null});
    results.push({token_id:candidate.token_id,sent:true});
  }
  return json({ok:true,mode:followupMode(mode),candidates:(candidates.data||[]).length,results});
});
