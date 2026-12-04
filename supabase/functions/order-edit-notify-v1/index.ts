import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.58.0";
import {keysMatch} from "../_shared/order-alert-v1.mjs";
import {sendTemplateViaMeta,MetaTransportError} from "../_shared/whatsapp-meta-transport-v1.mjs";
import {listTemplatesViaMeta,buildTemplateCacheRows,createTemplateViaMeta,MetaTemplatesError} from "../_shared/whatsapp-meta-templates-v1.mjs";
import {buildOrderEditComponents,buildOrderEditedTemplate,changesText,diffOrderEdit,hasVisibleChange,orderEditTemplateName} from "../_shared/order-edit-notice-v1.mjs";

// Avisa o cliente pelo WhatsApp quando ele altera o pedido pelo site: o que saiu/entrou e o novo total.
// Entradas: {order_id, edit_version?} (chamado pelo checkout, chave interna) | {sweep:true} (cron, x-alert-key)
// | {provision:true} (cria o modelo na Meta, x-alert-key).
const U=Deno.env.get("SUPABASE_URL")||"";
const K=(()=>{try{return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||""}catch{return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||""}})();
const TOKEN=(Deno.env.get("META_WHATSAPP_ACCESS_TOKEN")||"").trim();
const GRAPH=(Deno.env.get("META_WHATSAPP_GRAPH_VERSION")||"").trim();
const db=createClient(U,K,{auth:{persistSession:false,autoRefreshToken:false}});
const LANG="pt_BR";
type Channel="0975"|"1018";
const respond=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const clean=(v:unknown,n=500)=>String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,n);
const uuid=(v:unknown)=>{const s=clean(v,80);return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s)?s:""};
const digits=(v:unknown)=>String(v??"").replace(/\D+/g,"");
const money=(v:unknown)=>{const n=Number(v);return new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(Number.isFinite(n)?n:0)};
const metaReady=()=>Boolean(TOKEN&&/^v\d+\.\d+$/.test(GRAPH));
const channelFromPhone=(v:unknown):Channel|null=>{const d=digits(v);if(d.endsWith("1018"))return "1018";if(d.endsWith("0975"))return "0975";return null};
const MAX_ATTEMPTS=5;

async function accountFor(accountId:string|null,channel:Channel){
  if(accountId){
    const q=await db.from("whatsapp_accounts").select("id,phone_e164,phone_number_id,waba_id,is_active").eq("id",accountId).eq("is_active",true).maybeSingle();
    if(q.error)throw q.error;
    if(q.data&&channelFromPhone(q.data.phone_e164)===channel)return q.data;
  }
  const q=await db.from("whatsapp_accounts").select("id,phone_e164,phone_number_id,waba_id,is_active").eq("is_active",true);
  if(q.error)throw q.error;
  return (q.data||[]).find((r:any)=>channelFromPhone(r.phone_e164)===channel)||null;
}

async function cachedTemplate(accountId:string,name:string){
  const q=await db.from("whatsapp_templates_v1").select("status,category,components").eq("whatsapp_account_id",accountId).eq("name",name).eq("language",LANG).maybeSingle();
  if(q.error)throw q.error;
  return q.data||null;
}

// Atualiza o cache de modelos a partir da Meta (só quando o modelo ainda não consta como aprovado).
async function refreshTemplates(account:any){
  if(!metaReady()||!/^\d{5,30}$/.test(String(account?.waba_id||"")))return;
  const existing=await db.from("whatsapp_templates_v1").select("name,language,metadata").eq("whatsapp_account_id",account.id);
  if(existing.error)throw existing.error;
  const byKey=new Map((existing.data||[]).map((r:any)=>[`${r.name}\u0000${r.language}`,r]));
  const remote=await listTemplatesViaMeta({accessToken:TOKEN,wabaId:account.waba_id,graphVersion:GRAPH,timeoutMs:12000,maxPages:20});
  if(remote.truncated)return;
  const rows=buildTemplateCacheRows({items:remote.items,account,existingByKey:byKey,syncedAt:new Date().toISOString()});
  if(rows.length){const saved=await db.from("whatsapp_templates_v1").upsert(rows,{onConflict:"waba_id,name,language"});if(saved.error)throw saved.error}
}

async function approvedTemplate(account:any,name:string){
  let t=await cachedTemplate(account.id,name);
  const ok=(x:any)=>String(x?.status||"").toUpperCase()==="APPROVED"&&String(x?.category||"").toUpperCase()==="UTILITY";
  if(!ok(t)){
    try{await refreshTemplates(account);t=await cachedTemplate(account.id,name)}catch(e){console.error("order_edit_notify_refresh",clean((e as Error)?.message||e,160))}
  }
  return ok(t)?t:null;
}

async function conversationFor(order:any,phone:string,account:any,route:any){
  const direct=uuid(route?.conversation_id)||uuid(order?.conversation_id);
  if(direct)return direct;
  const r=await db.rpc("whatsapp_resolve_conversation_v1",{p_whatsapp_account_id:account.id,p_wa_contact_e164:phone,p_customer_id:order.customer_id||null,p_source:"website"});
  return r.error?null:(uuid(r.data?.conversation_id)||null);
}

async function persistMessage(noticeId:string,order:any,account:any,conversationId:string|null,providerMessageId:string,templateName:string,at:string){
  if(!conversationId)return;
  try{
    const ex=await db.from("whatsapp_messages_v1").select("id").eq("whatsapp_account_id",account.id).eq("provider_message_id",providerMessageId).maybeSingle();
    if(!ex.data){
      const ins=await db.from("whatsapp_messages_v1").insert({
        conversation_id:conversationId,whatsapp_account_id:account.id,customer_id:order.customer_id||null,direction:"outbound",message_type:"template",
        provider:"meta",provider_message_id:providerMessageId,status_current:"accepted",sender_kind:"automation",sent_at:at,
        metadata:{source:"order_edit_notification",transport:"meta_cloud_api",notice_id:noticeId,order_id:order.id,template_name:templateName,template_language:LANG}
      });
      if(ins.error&&String(ins.error.code||"")!=="23505")throw ins.error;
    }
    await db.from("conversations").update({last_outbound_at:at,updated_at:at}).eq("id",conversationId);
    try{await db.rpc("whatsapp_record_status_v1",{p_whatsapp_account_id:account.id,p_provider:"meta",p_provider_message_id:providerMessageId,p_status:"accepted",p_occurred_at:at,p_received_at:at,p_error_code:null,p_error_title:null,p_error_message:null,p_payload:{source:"order_edit_notification",notice_id:noticeId,order_id:order.id}})}catch{}
  }catch(e){console.error("order_edit_notify_persist",clean((e as Error)?.message||e,200))}
}

async function setNotice(id:string,patch:Record<string,unknown>,onlyStatus?:string[]){
  let q=db.from("order_edit_customer_notices_v1").update({...patch,updated_at:new Date().toISOString()}).eq("id",id);
  if(onlyStatus)q=q.in("status",onlyStatus);
  const r=await q.select("id").maybeSingle();
  if(r.error)throw r.error;
  return Boolean(r.data);
}

// Envia (ou deixa pendente) o aviso de uma edição. Idempotente por (pedido, versão).
async function notify(orderId:string,wantedVersion:number|null){
  const hist=wantedVersion
    ?await db.from("order_edit_history_v1").select("version,before_state,after_state").eq("order_id",orderId).eq("version",wantedVersion).maybeSingle()
    :await db.from("order_edit_history_v1").select("version,before_state,after_state").eq("order_id",orderId).order("version",{ascending:false}).limit(1).maybeSingle();
  if(hist.error)throw hist.error;
  if(!hist.data)return {ok:false,error:"edit_not_found",status:404};
  const version=Number(hist.data.version);
  const orderQ=await db.from("orders").select("id,order_number,customer_id,conversation_id,whatsapp_account_id,phone_e164,total").eq("id",orderId).maybeSingle();
  if(orderQ.error)throw orderQ.error;
  if(!orderQ.data)return {ok:false,error:"order_not_found",status:404};
  const order=orderQ.data;
  const diff=diffOrderEdit(hist.data.before_state,hist.data.after_state);

  const routeQ=await db.from("ops2_whatsapp_outbox_v1").select("customer_id,conversation_id,whatsapp_account_id,phone_e164,channel_origin,channel_phone_e164")
    .eq("order_id",orderId).eq("recipient_kind","customer").eq("message_kind","order_received").order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(routeQ.error)throw routeQ.error;
  const route=routeQ.data||{};
  const phone=clean(route.phone_e164||order.phone_e164,30);
  const channel=(clean(route.channel_origin,4)==="1018"?"1018":clean(route.channel_origin,4)==="0975"?"0975":channelFromPhone(route.channel_phone_e164)||"0975") as Channel;
  const templateName=orderEditTemplateName(channel);

  // Linha do aviso (uma por edição). Se já existe, segue com ela.
  const base={order_id:orderId,edit_version:version,channel_origin:channel,template_name:templateName,phone_e164:phone||null,
    payload:{old_total:diff.old_total,new_total:diff.new_total,removed:diff.removed,added:diff.added,changed:diff.changed}};
  const ins=await db.from("order_edit_customer_notices_v1").insert({...base,status:"pending"}).select("id,status,attempt_count").maybeSingle();
  let notice:any=ins.data;
  if(ins.error){
    if(String(ins.error.code||"")!=="23505")throw ins.error;
    const ex=await db.from("order_edit_customer_notices_v1").select("id,status,attempt_count,provider_message_id").eq("order_id",orderId).eq("edit_version",version).maybeSingle();
    if(ex.error)throw ex.error;
    notice=ex.data;
    if(["accepted","suppressed","sending","uncertain","failed"].includes(String(notice?.status)))return {ok:true,status:notice.status,duplicate:true,notice_id:notice.id,order_number:order.order_number};
  }
  if(!notice)throw new Error("notice_missing");

  if(!hasVisibleChange(diff)){
    await setNotice(notice.id,{status:"suppressed",last_error:"no_visible_change"});
    return {ok:true,status:"suppressed",reason:"no_visible_change",notice_id:notice.id};
  }
  if(!phone){await setNotice(notice.id,{status:"suppressed",last_error:"customer_phone_missing"});return {ok:true,status:"suppressed",reason:"customer_phone_missing",notice_id:notice.id}}
  if(!metaReady())return {ok:false,error:"meta_transport_not_configured",status:503};

  const publicLink=await db.rpc("ops2_order_public_link_v1",{p_order_id:orderId});
  if(publicLink.error)throw publicLink.error;
  const code=clean(publicLink.data?.public_code,5);
  const url=clean(publicLink.data?.public_url,300);
  const token=clean(publicLink.data?.public_token,32)||(()=>{try{return new URL(url).searchParams.get("k")||""}catch{return ""}})();
  if(!/^[A-Z]{2}[0-9]{3}$/.test(code)||!/^[a-f0-9]{16}$/i.test(token)){await setNotice(notice.id,{status:"retry",last_error:"public_order_identity_missing"});return {ok:false,error:"public_order_identity_missing",status:409}}

  const account=await accountFor(uuid(route.whatsapp_account_id)||uuid(order.whatsapp_account_id)||null,channel);
  if(!account||!/^\d{5,30}$/.test(String(account.phone_number_id||""))){await setNotice(notice.id,{status:"retry",last_error:"whatsapp_account_missing"});return {ok:false,error:"whatsapp_account_missing",status:409}}
  const template=await approvedTemplate(account,templateName);
  if(!template){
    await setNotice(notice.id,{status:"pending",last_error:"template_pending_approval",whatsapp_account_id:account.id});
    return {ok:true,status:"pending",reason:"template_pending_approval",notice_id:notice.id,template_name:templateName};
  }
  const components=buildOrderEditComponents([code,changesText(diff),money(diff.old_total),money(diff.new_total)],token,template.components);
  if(!components){await setNotice(notice.id,{status:"failed",last_error:"template_shape_unsupported"});return {ok:false,error:"template_shape_unsupported",status:409}}

  const claimed=await setNotice(notice.id,{status:"sending",attempt_count:Number(notice.attempt_count||0)+1,whatsapp_account_id:account.id,last_error:null},["pending","retry"]);
  if(!claimed)return {ok:true,status:"in_progress",notice_id:notice.id};
  let result:any=null;
  try{
    result=await sendTemplateViaMeta({accessToken:TOKEN,phoneNumberId:String(account.phone_number_id),toE164:phone,templateName,languageCode:LANG,components,graphVersion:GRAPH,timeoutMs:15000});
  }catch(error){
    if(error instanceof MetaTransportError){
      if(error.uncertain){await setNotice(notice.id,{status:"uncertain",last_error:error.code});return {ok:false,error:"meta_send_uncertain",status:503,notice_id:notice.id}}
      const giveUp=!error.retryable||Number(notice.attempt_count||0)+1>=MAX_ATTEMPTS;
      await setNotice(notice.id,{status:giveUp?"failed":"retry",last_error:error.code});
      return {ok:false,error:error.code,status:error.retryable?503:502,notice_id:notice.id};
    }
    await setNotice(notice.id,{status:"uncertain",last_error:"unexpected_transport_error"});
    return {ok:false,error:"meta_send_uncertain",status:503,notice_id:notice.id};
  }
  const providerMessageId=String(result?.providerMessageId||"");
  if(!providerMessageId){await setNotice(notice.id,{status:"uncertain",last_error:"meta_invalid_response"});return {ok:false,error:"meta_invalid_response",status:502,notice_id:notice.id}}
  const at=new Date().toISOString();
  const conversationId=await conversationFor(order,phone,account,route).catch(()=>null);
  await setNotice(notice.id,{status:"accepted",provider_message_id:providerMessageId,accepted_at:at,conversation_id:conversationId,last_error:null});
  await persistMessage(notice.id,order,account,conversationId,providerMessageId,templateName,at);
  return {ok:true,status:"accepted",notice_id:notice.id,order_number:order.order_number,edit_version:version,provider_message_id:providerMessageId};
}

async function sweep(){
  const q=await db.from("order_edit_customer_notices_v1").select("order_id,edit_version")
    .in("status",["pending","retry"]).gt("created_at",new Date(Date.now()-3*86400000).toISOString()).order("created_at").limit(20);
  if(q.error)throw q.error;
  const out:any[]=[];
  for(const row of q.data||[]){
    try{out.push(await notify(row.order_id,Number(row.edit_version)))}catch(e){out.push({ok:false,error:clean((e as Error)?.message||e,120)})}
  }
  return {ok:true,processed:out.length,results:out.map(r=>({status:r.status,error:r.error}))};
}

// Cria o modelo na Meta (um por número), só se ainda não existir.
async function provision(){
  if(!metaReady())return {ok:false,error:"meta_transport_not_configured"};
  const results:any[]=[];
  for(const channel of ["0975","1018"] as const){
    const acc=await db.from("whatsapp_accounts").select("id,slug,waba_id,is_active").eq("slug","dona-antonia-"+channel).eq("is_active",true).maybeSingle();
    if(acc.error)throw acc.error;
    if(!acc.data){results.push({channel,error:"account_not_found"});continue}
    const draft=buildOrderEditedTemplate(channel);
    try{await refreshTemplates(acc.data)}catch(e){console.error("order_edit_notify_refresh",clean((e as Error)?.message||e,160))}
    const saved=await cachedTemplate(acc.data.id,draft.name);
    if(saved){results.push({channel,name:draft.name,status:saved.status,created:false});continue}
    try{
      await createTemplateViaMeta({accessToken:TOKEN,wabaId:acc.data.waba_id,graphVersion:GRAPH,template:draft,timeoutMs:20000});
      results.push({channel,name:draft.name,status:"PENDING",created:true});
    }catch(error){
      results.push({channel,name:draft.name,error:error instanceof MetaTemplatesError?error.code:"create_failed"});
    }
  }
  return {ok:results.every(r=>!r.error),results};
}

Deno.serve(async(req:Request)=>{
  if(req.method!=="POST")return respond({ok:false,error:"method_not_allowed"},405);
  if(!U||!K)return respond({ok:false,error:"server_config"},500);
  const internal=req.headers.get("x-internal-key")||"",serviceRole=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
  const internalOk=Boolean(internal)&&(internal===K||internal===serviceRole);
  const alertOk=keysMatch(req.headers.get("x-alert-key"),Deno.env.get("ORDER_ALERT_KEY"));
  if(!internalOk&&!alertOk)return respond({ok:false,error:"not_authorized"},401);
  const body=await req.json().catch(()=>({}));
  try{
    if(body?.provision===true){
      if(!alertOk)return respond({ok:false,error:"not_authorized"},401);
      const r=await provision();return respond(r,r.ok?200:502);
    }
    if(body?.sweep===true)return respond(await sweep());
    const orderId=uuid(body?.order_id);
    if(!orderId)return respond({ok:false,error:"order_id_required"},400);
    const version=Number.isInteger(Number(body?.edit_version))&&Number(body.edit_version)>0?Number(body.edit_version):null;
    const r:any=await notify(orderId,version);
    const {status,...rest}=r;
    return respond(rest.ok===false?{...rest,ok:false}:{...rest,status:r.status},rest.ok===false?(Number(status)||500):200);
  }catch(error){
    console.error("order-edit-notify-v1",clean((error as Error)?.message||error,300));
    return respond({ok:false,error:"notification_backend_error"},500);
  }
});
