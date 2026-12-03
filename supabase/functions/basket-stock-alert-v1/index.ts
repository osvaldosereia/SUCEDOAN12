import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';
import {sendTemplateViaMeta,MetaTransportError} from '../_shared/whatsapp-meta-transport-v1.mjs';
import {alertEnabled,alertRecipient,keysMatch} from '../_shared/order-alert-v1.mjs';
import {STOCK_ALERT_TEMPLATE_NAME,STOCK_ALERT_TEMPLATE_LANGUAGE,STOCK_ALERT_MAX_PER_RUN,sellableStock,isLowStock,stockAlertComponents} from '../_shared/basket-stock-alert-v1.mjs';

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const clean=(value:unknown,max=180)=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
const uuid=(value:unknown)=>{const s=String(value??'');return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)?s.toLowerCase():''};

// Chamada a cada 30 minutos pelo agendamento do banco (cron 'basket-stock-alert-v1'), com a chave interna no cabeçalho.
// Avisa no celular do dono quando um produto de cesta que tem substituto escolhido no Admin está no fim.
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

  // Produtos padrão com substituto, só de cestas ativas, e a maior quantidade por cesta de cada um.
  const optionRows=await db.from('site_basket_product_type_options').select('product_type_id,product_id,metadata');
  if(optionRows.error)return json({ok:false,error:'read_failed',detail:clean(optionRows.error.message)},500);
  const withSubstitute=(optionRows.data||[]).map((row:any)=>({typeId:String(row.product_type_id),productId:uuid(row.product_id),substituteId:uuid(row.metadata?.substitute_product_id)})).filter((row:any)=>row.productId&&row.substituteId&&row.substituteId!==row.productId);
  if(!withSubstitute.length)return json({ok:true,skipped:'no_substitutes'});
  const quantityRows=await db.from('site_basket_product_type_option_quantities').select('product_type_id,product_id,quantity,basket_id').gt('quantity',0).in('product_id',[...new Set(withSubstitute.map((row:any)=>row.productId))]);
  if(quantityRows.error)return json({ok:false,error:'read_failed',detail:clean(quantityRows.error.message)},500);
  const perBasket=new Map<string,number>();
  for(const row of quantityRows.data||[]){const key=String(row.product_type_id)+':'+String(row.product_id);perBasket.set(key,Math.max(perBasket.get(key)||0,Number(row.quantity)||0));}
  const used=withSubstitute.filter((row:any)=>perBasket.has(row.typeId+':'+row.productId));
  if(!used.length)return json({ok:true,skipped:'no_active_defaults'});

  const ids=[...new Set(used.flatMap((row:any)=>[row.productId,row.substituteId]))];
  const [eanRows,websiteRows,productRows]=await Promise.all([
    db.from('storefront_ean_sellable_stock_v1').select('product_id,is_active,stock_authority,loose_sellable_stock,ean_sellable_stock').in('product_id',ids),
    db.from('storefront_product_sellable_stock_v1').select('product_id,sellable_stock,is_active,price,validity_date').in('product_id',ids),
    db.from('products').select('id,name').in('id',ids),
  ]);
  if(eanRows.error||websiteRows.error||productRows.error)return json({ok:false,error:'read_failed'},500);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Cuiaba'}).format(new Date());
  const eanById=new Map((eanRows.data||[]).map((row:any)=>[String(row.product_id),row]));
  const websiteById=new Map((websiteRows.data||[]).map((row:any)=>[String(row.product_id),row]));
  const nameById=new Map((productRows.data||[]).map((row:any)=>[String(row.id),String(row.name||'Produto')]));
  const stockOf=(id:string)=>sellableStock(eanById.get(id),websiteById.get(id),today);

  const low=new Map<string,{productId:string;substituteId:string;stock:number}>();
  for(const row of used){
    const stock=stockOf(row.productId);
    if(isLowStock(stock,perBasket.get(row.typeId+':'+row.productId)||1)&&!low.has(row.productId))low.set(row.productId,{productId:row.productId,substituteId:row.substituteId,stock});
  }
  if(!low.size)return json({ok:true,skipped:'stock_ok'});

  // O modelo pertence a uma linha (a do 0975); só ela pode enviá-lo, e uma linha não manda mensagem para si mesma.
  const template=await db.from('whatsapp_templates_v1').select('whatsapp_account_id').eq('name',STOCK_ALERT_TEMPLATE_NAME).eq('status','APPROVED').maybeSingle();
  const account=template.data?.whatsapp_account_id?await db.from('whatsapp_accounts').select('phone_number_id,phone_e164,is_active').eq('id',template.data.whatsapp_account_id).maybeSingle():null;
  if(!account?.data?.phone_number_id||account.data.is_active!==true)return json({ok:true,skipped:'template_not_approved'});
  if(alertRecipient(account.data.phone_e164)===recipient)return json({ok:true,skipped:'recipient_is_sender'});

  const results:any[]=[];
  for(const item of [...low.values()].slice(0,STOCK_ALERT_MAX_PER_RUN)){
    const claim=await db.rpc('basket_stock_alert_claim_v1',{p_product_id:item.productId,p_substitute_product_id:item.substituteId,p_stock:item.stock,p_cooldown_hours:24});
    if(claim.error||claim.data?.claim!==true){results.push({product_id:item.productId,skipped:claim.data?.reason||'claim_failed'});continue;}
    const alertId=String(claim.data.alert_id);
    try{
      await sendTemplateViaMeta({accessToken,phoneNumberId:account.data.phone_number_id,toE164:recipient,templateName:STOCK_ALERT_TEMPLATE_NAME,
        languageCode:STOCK_ALERT_TEMPLATE_LANGUAGE,components:stockAlertComponents({productName:nameById.get(item.productId),stock:item.stock,substituteName:nameById.get(item.substituteId)}),
        graphVersion,timeoutMs:15000});
      await db.rpc('basket_stock_alert_finish_v1',{p_alert_id:alertId,p_status:'sent'});
      results.push({product_id:item.productId,sent:true});
    }catch(error:any){
      const code=clean(error instanceof MetaTransportError?error.code:error?.message||'meta_send_error');
      await db.rpc('basket_stock_alert_finish_v1',{p_alert_id:alertId,p_status:'failed',p_error:code});
      results.push({product_id:item.productId,failed:code});
    }
  }
  return json({ok:true,results});
});
