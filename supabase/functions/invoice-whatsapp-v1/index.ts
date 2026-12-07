import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { sendTemplateViaMeta, sendMediaViaMeta, MetaTransportError } from '../_shared/whatsapp-meta-transport-v1.mjs';
import { uploadMetaMedia } from '../_shared/whatsapp-meta-media-v1.mjs';
import { keysMatch } from '../_shared/ana-followup-v1.mjs';
import {
  INVOICE_TEMPLATE, TEMPLATE_LANGUAGE, MAX_ATTEMPTS, invoiceMode, isInvoiceSendWindow, invoiceFilename,
  chooseChannel, invoiceCaption, invoiceTemplateComponents, mayInvoiceSend,
} from '../_shared/invoice-whatsapp-v1.mjs';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const clean = (value: unknown, max = 180) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Chamada a cada 3 minutos pelo agendamento do banco (cron 'invoice-whatsapp-v1') com a chave interna no cabeçalho.
// Liberação: tabela invoice_whatsapp_settings_v1 (mode = off | test | on). Sem ligar, nada é enviado.
// 'test' só envia para os números de ANA_FOLLOWUP_TEST_NUMBERS. Fora da janela de 24 h do cliente é preciso o
// modelo nota_fiscal_v1 APROVADO na Meta; dentro dela, o PDF vai como mensagem de documento comum.
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  if (!keysMatch(req.headers.get('x-ana-followup-key'), Deno.env.get('ANA_FOLLOWUP_KEY'))) return json({ ok: false, error: 'not_authorized' }, 401);
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const accessToken = Deno.env.get('META_WHATSAPP_ACCESS_TOKEN') || '';
  const graphVersion = Deno.env.get('META_WHATSAPP_GRAPH_VERSION') || '';
  if (!url || !serviceKey) return json({ ok: false, error: 'not_configured' }, 503);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const setting = await db.from('invoice_whatsapp_settings_v1').select('mode').eq('id', 1).maybeSingle();
  const mode = invoiceMode(setting.data?.mode);
  if (mode === 'off') return json({ ok: true, skipped: 'off' });
  if (!isInvoiceSendWindow()) return json({ ok: true, skipped: 'outside_window' });
  if (!accessToken || !/^v\d+\.\d+$/.test(graphVersion)) return json({ ok: false, error: 'not_configured' }, 503);

  const account = await db.from('whatsapp_accounts').select('id,phone_number_id,phone_e164,is_active').eq('is_active', true).like('phone_e164', '%0975').maybeSingle();
  if (account.error || !account.data?.phone_number_id) return json({ ok: false, error: 'account_unavailable' }, 503);
  const testNumbers = Deno.env.get('ANA_FOLLOWUP_TEST_NUMBERS') || '';

  // 1) Notas recém-autorizadas viram itens da fila (uma vez por pedido e número de nota).
  const candidates = await db.from('invoice_whatsapp_candidates_v1').select('order_id,invoice_number,phone').order('authorized_at', { ascending: true }).limit(10);
  for (const c of candidates.data || []) {
    await db.from('invoice_whatsapp_events_v1').insert({ order_id: c.order_id, invoice_number: c.invoice_number, phone: c.phone, status: 'pending' });
  }
  // 2) Falha clara volta para a fila depois de 10 minutos, até o limite de tentativas.
  await db.from('invoice_whatsapp_events_v1').update({ status: 'pending', updated_at: new Date().toISOString() })
    .eq('status', 'failed').lt('attempts', MAX_ATTEMPTS).lt('updated_at', new Date(Date.now() - 10 * 60000).toISOString());

  const pending = await db.from('invoice_whatsapp_events_v1').select('id,order_id,invoice_number,phone,attempts,manual').eq('status', 'pending').order('created_at', { ascending: true }).limit(5);
  if (pending.error) return json({ ok: false, error: 'queue_failed', detail: clean(pending.error.message) }, 500);

  const templateRow = await db.from('whatsapp_templates_v1').select('status').eq('whatsapp_account_id', account.data.id).eq('name', INVOICE_TEMPLATE).eq('language', TEMPLATE_LANGUAGE).maybeSingle();
  const templateApproved = String(templateRow.data?.status || '').toUpperCase() === 'APPROVED';

  const results: any[] = [];
  for (const event of pending.data || []) {
    const eventId = String(event.id);
    const finish = (patch: Record<string, unknown>) => db.from('invoice_whatsapp_events_v1').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', eventId);
    // Reserva o item: só um processamento pega cada envio.
    const claim = await db.from('invoice_whatsapp_events_v1').update({ status: 'sending', attempts: Number(event.attempts || 0) + 1, updated_at: new Date().toISOString() })
      .eq('id', eventId).eq('status', 'pending').select('id').maybeSingle();
    if (claim.error || !claim.data) { results.push({ id: eventId, skipped: 'already_claimed' }); continue; }
    if (!mayInvoiceSend({ mode, phone: event.phone, testNumbers })) {
      await finish({ status: 'pending', attempts: Number(event.attempts || 0), detail: 'modo_teste_numero_nao_liberado' });
      results.push({ id: eventId, skipped: 'not_allowed' });
      continue;
    }
    try {
      const order = await db.from('orders').select('order_number,customer_id,customers(name)').eq('id', event.order_id).maybeSingle();
      const orderNumber = clean(order.data?.order_number, 20);
      const name = clean((order.data as any)?.customers?.name, 80);
      const to = String(event.phone || '').replace(/\D+/g, '');
      if (!to) { await finish({ status: 'skipped', detail: 'sem_telefone' }); results.push({ id: eventId, skipped: 'no_phone' }); continue; }

      const key = await db.rpc('get_bling_hub_key_v2');
      if (key.error || !key.data) { await finish({ status: 'failed', detail: 'bling_bridge_not_configured' }); results.push({ id: eventId, failed: 'bling_bridge_not_configured' }); continue; }
      const hub = await fetch(url.replace(/\/+$/, '') + '/functions/v1/admin-service-intelligence-v1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-dona-antonia-bling-hub-key': String(key.data) },
        body: JSON.stringify({ action: 'vitrine_bling_hub_internal', subaction: 'fiscal_document_pdf', source_order_id: event.order_id }),
        signal: AbortSignal.timeout(45000),
      });
      const doc: any = await hub.json().catch(() => ({}));
      if (!hub.ok || doc?.ok !== true || !doc?.base64) {
        await finish({ status: 'failed', detail: clean(doc?.error || 'danfe_indisponivel', 160) });
        results.push({ id: eventId, failed: clean(doc?.error || 'danfe_indisponivel', 80) });
        continue;
      }
      const invoiceNumber = clean(doc.invoice_number || event.invoice_number, 20);
      const filename = invoiceFilename(invoiceNumber, orderNumber);
      const uploaded: any = await uploadMetaMedia({
        accessToken, graphVersion, phoneNumberId: String(account.data.phone_number_id),
        mimeType: 'application/pdf', filename, bytes: base64ToBytes(String(doc.base64)), timeoutMs: 30000,
      });

      const wa = await db.from('conversations').select('service_window_expires_at').eq('whatsapp_account_id', account.data.id)
        .in('wa_contact_e164', [to, '+' + to]).order('service_window_expires_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
      const channel = chooseChannel({ windowExpiresAt: wa.data?.service_window_expires_at });
      if (channel === 'template' && !templateApproved) {
        await finish({ status: 'pending', attempts: Number(event.attempts || 0), detail: 'modelo_nota_fiscal_nao_aprovado' });
        results.push({ id: eventId, waiting: 'template_not_approved' });
        continue;
      }
      let sent: any;
      if (channel === 'document') {
        sent = await sendMediaViaMeta({
          accessToken, phoneNumberId: String(account.data.phone_number_id), toE164: to, mediaType: 'document', mediaId: uploaded.mediaId,
          caption: invoiceCaption({ name, orderNumber, invoiceNumber }), filename, graphVersion, timeoutMs: 15000,
        });
      } else {
        sent = await sendTemplateViaMeta({
          accessToken, phoneNumberId: String(account.data.phone_number_id), toE164: to, templateName: INVOICE_TEMPLATE, languageCode: TEMPLATE_LANGUAGE,
          components: invoiceTemplateComponents({ name, orderNumber, invoiceNumber, mediaId: uploaded.mediaId, filename }), graphVersion, timeoutMs: 15000,
        });
      }
      await finish({ status: 'sent', channel, provider_message_id: sent.providerMessageId, sent_at: new Date().toISOString(), detail: null });
      results.push({ id: eventId, sent: true, channel });
    } catch (error: any) {
      const code = clean(error instanceof MetaTransportError ? error.code : error?.message || 'envio_falhou', 120);
      // Resposta incerta (pode ter saído): fica como "sending" para não mandar a nota duas vezes.
      const uncertain = error instanceof MetaTransportError && error.uncertain === true;
      await finish({ status: uncertain ? 'sending' : 'failed', detail: code });
      results.push({ id: eventId, failed: code, uncertain });
    }
  }
  return json({ ok: true, mode, queued: (candidates.data || []).length, results });
});
