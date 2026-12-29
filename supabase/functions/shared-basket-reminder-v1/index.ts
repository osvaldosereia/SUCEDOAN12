import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.58.0";
import {keysMatch} from "../_shared/order-alert-v1.mjs";
import {sendTemplateViaMeta,MetaTransportError} from "../_shared/whatsapp-meta-transport-v1.mjs";
import {listTemplatesViaMeta,buildTemplateCacheRows,createTemplateViaMeta} from "../_shared/whatsapp-meta-templates-v1.mjs";
import {REMINDER_TEMPLATE,buildReminderTemplate,buildReminderComponents} from "../_shared/shared-basket-reminder-v1.mjs";

// Lembra no WhatsApp quem compartilhou uma cesta e pediu o lembrete. Chamada só pelo agendamento do banco (x-alert-key).
// Cria o modelo na Meta na primeira vez; enquanto ele não é aprovado, os lembretes esperam.
const U=Deno.env.get("SUPABASE_URL")||"";
const K=(()=>{try{return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||""}catch{return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||""}})();
const TOKEN=(Deno.env.get("META_WHATSAPP_ACCESS_TOKEN")||"").trim();
const GRAPH=(Deno.env.get("META_WHATSAPP_GRAPH_VERSION")||"").trim();
const db=createClient(U,K,{auth:{persistSession:false,autoRefreshToken:false}});
const LANG="pt_BR";
const respond=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const clean=(v:unknown,n=200)=>String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim().slice(0,n);

async function templateStatus(accountId:string){
  const q=await db.from("whatsapp_templates_v1").select("status").eq("whatsapp_account_id",accountId).eq("name",REMINDER_TEMPLATE).eq("language",LANG).maybeSingle();
  if(q.error)throw q.error;
  return String(q.data?.status||"").toUpperCase();
}

async function refreshTemplates(account:any){
  const existing=await db.from("whatsapp_templates_v1").select("name,language,metadata").eq("whatsapp_account_id",account.id);
  if(existing.error)throw existing.error;
  const byKey=new Map((existing.data||[]).map((r:any)=>[`${r.name}\u0000${r.language}`,r]));
  const remote=await listTemplatesViaMeta({accessToken:TOKEN,wabaId:account.waba_id,graphVersion:GRAPH,timeoutMs:12000,maxPages:20});
  if(remote.truncated)throw new Error("templates_truncated");
  const rows=buildTemplateCacheRows({items:remote.items,account,existingByKey:byKey,syncedAt:new Date().toISOString()});
  if(rows.length){const saved=await db.from("whatsapp_templates_v1").upsert(rows,{onConflict:"waba_id,name,language"});if(saved.error)throw saved.error}
}

async function ensureTemplate(account:any){
  let status=await templateStatus(account.id);
  if(status==="APPROVED")return status;
  await refreshTemplates(account);
  status=await templateStatus(account.id);
  if(status)return status;
  await createTemplateViaMeta({accessToken:TOKEN,wabaId:account.waba_id,graphVersion:GRAPH,template:buildReminderTemplate(),timeoutMs:20000});
  await refreshTemplates(account);
  return await templateStatus(account.id)||"PENDING";
}

// A mensagem aparece na conversa do Atendimento, como os outros avisos automáticos.
async function persistMessage(reminder:any,account:any,providerMessageId:string,at:string){
  try{
    const conv=await db.rpc("whatsapp_resolve_conversation_v1",{p_whatsapp_account_id:account.id,p_phone_e164:reminder.phone_e164,p_customer_id:null,p_source:"website"});
    if(conv.error||!conv.data?.conversation_id)throw conv.error||new Error("conversation_missing");
    const conversationId=conv.data.conversation_id;
    const ins=await db.from("whatsapp_messages_v1").insert({
      conversation_id:conversationId,whatsapp_account_id:account.id,customer_id:conv.data.customer_id||null,direction:"outbound",message_type:"template",
      provider:"meta",provider_message_id:providerMessageId,status_current:"accepted",sender_kind:"automation",sent_at:at,
      metadata:{source:"shared_basket_reminder",transport:"meta_cloud_api",reminder_id:reminder.id,share_code:reminder.code,template_name:REMINDER_TEMPLATE,template_language:LANG}
    });
    if(ins.error&&String(ins.error.code||"")!=="23505")throw ins.error;
    await db.from("conversations").update({last_outbound_at:at,updated_at:at}).eq("id",conversationId);
  }catch(e){console.error("shared_basket_reminder_persist",clean((e as Error)?.message||e))}
}

async function finish(id:string,patch:Record<string,unknown>){
  const r=await db.from("shared_basket_reminders_v1").update({...patch,updated_at:new Date().toISOString()}).eq("id",id);
  if(r.error)throw r.error;
}

async function send(reminder:any,account:any){
  const components=buildReminderComponents(reminder);
  if(!components){await finish(reminder.id,{status:"failed",last_error:"invalid_values"});return "failed"}
  try{
    const result:any=await sendTemplateViaMeta({accessToken:TOKEN,phoneNumberId:String(account.phone_number_id),toE164:reminder.phone_e164,templateName:REMINDER_TEMPLATE,languageCode:LANG,components,graphVersion:GRAPH,timeoutMs:15000});
    const providerMessageId=String(result?.providerMessageId||"");
    if(!providerMessageId){await finish(reminder.id,{status:"uncertain",last_error:"meta_invalid_response"});return "uncertain"}
    const at=new Date().toISOString();
    await finish(reminder.id,{status:"accepted",provider_message_id:providerMessageId,accepted_at:at});
    await persistMessage(reminder,account,providerMessageId,at);
    return "accepted";
  }catch(error){
    // Propaganda não é repetida: na dúvida, é melhor faltar um lembrete do que mandar dois.
    const known=error instanceof MetaTransportError&&!error.uncertain;
    await finish(reminder.id,{status:known?"failed":"uncertain",last_error:clean(error instanceof MetaTransportError?error.code:"unexpected_transport_error",120)});
    return known?"failed":"uncertain";
  }
}

async function sweep(){
  if(!TOKEN||!/^v\d+\.\d+$/.test(GRAPH))return {ok:false,error:"meta_transport_not_configured"};
  const acc=await db.from("whatsapp_accounts").select("id,slug,phone_number_id,waba_id,is_active").eq("slug","dona-antonia-0975").eq("is_active",true).maybeSingle();
  if(acc.error)throw acc.error;
  if(!acc.data||!/^\d{5,30}$/.test(String(acc.data.phone_number_id||""))||!/^\d{5,30}$/.test(String(acc.data.waba_id||"")))return {ok:false,error:"account_not_found"};
  const template=await ensureTemplate(acc.data);
  if(template!=="APPROVED")return {ok:true,template,processed:0};
  const due=await db.rpc("shared_basket_reminders_claim_v1",{p_limit:20});
  if(due.error)throw due.error;
  const results:string[]=[];
  for(const reminder of due.data||[])results.push(await send(reminder,acc.data));
  return {ok:true,template,processed:results.length,results};
}

Deno.serve(async(req:Request)=>{
  if(req.method!=="POST")return respond({ok:false,error:"method_not_allowed"},405);
  if(!U||!K)return respond({ok:false,error:"server_config"},500);
  if(!keysMatch(req.headers.get("x-alert-key"),Deno.env.get("ORDER_ALERT_KEY")))return respond({ok:false,error:"not_authorized"},401);
  try{const r=await sweep();return respond(r,r.ok?200:503)}
  catch(error){
    const detail=clean((error as any)?.code||(error as Error)?.message||error);
    console.error("shared-basket-reminder-v1",detail);
    return respond({ok:false,error:"reminder_backend_error",detail},500);
  }
});
