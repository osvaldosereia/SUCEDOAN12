import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';
import {sendTemplateViaMeta,MetaTransportError} from '../_shared/whatsapp-meta-transport-v1.mjs';
import {ALERT_TEMPLATE_NAME,ALERT_TEMPLATE_LANGUAGE,alertEnabled,alertRecipient,alertTemplateComponents,keysMatch} from '../_shared/order-alert-v1.mjs';

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const clean=(value:unknown,max=180)=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);

// Chamada a cada 5 minutos pelo agendamento do banco (cron 'order-rejection-alert-v1'), com a chave interna no cabeçalho.
// Chaves: ORDER_ALERT=on liga; ORDER_ALERT_PHONE = número que recebe o aviso (sem ele, nada é enviado).
Deno.serve(async(req:Request)=>{
  if(req.method!=='POST')return json({ok:false,error:'method_not_allowed'},405);
  if(!keysMatch(req.headers.get('x-alert-key'),Deno.env.get('ORDER_ALERT_KEY')))return json({ok:false,error:'not_authorized'},401);
  if(!alertEnabled(Deno.env.get('ORDER_ALERT')))return json({ok:true,skipped:'off'});
  const recipient=alertRecipient(Deno.env.get('ORDER_ALERT_PHONE'));
  if(!recipient)return json({ok:true,skipped:'no_recipient'});

  const supabaseUrl=Deno.env.get('SUPABASE_URL')||'';
  const serviceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
  const accessToken=Deno.env.get('META_WHATSAPP_ACCESS_TOKEN')||'';
  const graphVersion=Deno.env.get('META_WHATSAPP_GRAPH_VERSION')||'';
  if(!supabaseUrl||!serviceKey||!accessToken||!/^v\d+\.\d+$/.test(graphVersion))return json({ok:false,error:'not_configured'},503);
  const db=createClient(supabaseUrl,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});

  const claim=await db.rpc('ops2_order_rejection_alert_claim_v1',{p_window_minutes:15,p_threshold:3,p_cooldown_minutes:60});
  if(claim.error)return json({ok:false,error:'claim_failed',detail:clean(claim.error.message)},500);
  if(claim.data?.claim!==true)return json({ok:true,skipped:claim.data?.reason||'no_alert',count:claim.data?.count??0});
  const alertId=String(claim.data.alert_id);

  // O modelo pertence a uma linha (a do 0975); só ela pode enviá-lo, e uma linha não manda mensagem para si mesma.
  const template=await db.from('whatsapp_templates_v1').select('whatsapp_account_id').eq('name',ALERT_TEMPLATE_NAME).eq('status','APPROVED').maybeSingle();
  const account=template.data?.whatsapp_account_id?await db.from('whatsapp_accounts').select('phone_number_id,phone_e164,is_active').eq('id',template.data.whatsapp_account_id).maybeSingle():null;
  if(!account?.data?.phone_number_id||account.data.is_active!==true){
    await db.rpc('ops2_order_rejection_alert_finish_v1',{p_alert_id:alertId,p_status:'failed',p_error:'template_account_unavailable'});
    return json({ok:false,error:'template_account_unavailable'},503);
  }
  if(alertRecipient(account.data.phone_e164)===recipient){
    await db.rpc('ops2_order_rejection_alert_finish_v1',{p_alert_id:alertId,p_status:'skipped',p_error:'recipient_is_sender'});
    return json({ok:true,skipped:'recipient_is_sender'});
  }
  try{
    await sendTemplateViaMeta({accessToken,phoneNumberId:account.data.phone_number_id,toE164:recipient,templateName:ALERT_TEMPLATE_NAME,
      languageCode:ALERT_TEMPLATE_LANGUAGE,components:alertTemplateComponents({minutes:claim.data.minutes,count:claim.data.count,reasonCode:claim.data.reason_code}),
      graphVersion,timeoutMs:15000});
  }catch(error:any){
    const code=clean(error instanceof MetaTransportError?error.code:error?.message||'meta_send_error');
    await db.rpc('ops2_order_rejection_alert_finish_v1',{p_alert_id:alertId,p_status:'failed',p_error:code});
    return json({ok:false,error:'send_failed',code},502);
  }
  await db.rpc('ops2_order_rejection_alert_finish_v1',{p_alert_id:alertId,p_status:'sent'});
  return json({ok:true,sent:true,count:claim.data.count});
});
