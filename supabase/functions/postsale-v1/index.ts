import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { sendTemplateViaMeta, MetaTransportError } from '../_shared/whatsapp-meta-transport-v1.mjs';
import { keysMatch, followupAllowed, isFollowupWindow } from '../_shared/ana-followup-v1.mjs';
import { FEEDBACK_TEMPLATE, TEMPLATE_LANGUAGE, feedbackComponents, feedbackText, postsaleMode } from '../_shared/postsale-v1.mjs';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const clean = (value: unknown, max = 180) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// Chamada a cada 10 minutos pelo agendamento do banco (cron 'postsale-feedback-v1') com a chave interna no cabeçalho.
// Liberação: tabela postsale_settings_v1 (FEEDBACK = off | test | on). Sem linha, fica desligado.
// 'test' só envia para os números de ANA_FOLLOWUP_TEST_NUMBERS. O modelo precisa estar APROVADO na Meta.
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  if (!keysMatch(req.headers.get('x-ana-followup-key'), Deno.env.get('ANA_FOLLOWUP_KEY'))) return json({ ok: false, error: 'not_authorized' }, 401);
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const accessToken = Deno.env.get('META_WHATSAPP_ACCESS_TOKEN') || '';
  const graphVersion = Deno.env.get('META_WHATSAPP_GRAPH_VERSION') || '';
  if (!url || !serviceKey) return json({ ok: false, error: 'not_configured' }, 503);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const setting = await db.from('postsale_settings_v1').select('mode').eq('feature', 'FEEDBACK').maybeSingle();
  const mode = postsaleMode(setting.data?.mode);
  if (mode === 'off') return json({ ok: true, skipped: 'off' });
  if (!isFollowupWindow()) return json({ ok: true, skipped: 'outside_window' });
  if (!accessToken || !/^v\d+\.\d+$/.test(graphVersion)) return json({ ok: false, error: 'not_configured' }, 503);

  const account = await db.from('whatsapp_accounts').select('id,phone_number_id,phone_e164,is_active').eq('is_active', true).like('phone_e164', '%0975').maybeSingle();
  if (account.error || !account.data?.phone_number_id) return json({ ok: false, error: 'account_unavailable' }, 503);
  const template = await db.from('whatsapp_templates_v1').select('status').eq('whatsapp_account_id', account.data.id).eq('name', FEEDBACK_TEMPLATE).eq('language', TEMPLATE_LANGUAGE).maybeSingle();
  if (String(template.data?.status || '').toUpperCase() !== 'APPROVED') return json({ ok: true, skipped: 'template_not_approved' });

  const candidates = await db.from('postsale_feedback_candidates_v1').select('order_id,order_number,customer_id,name,phone').order('delivered_at', { ascending: true }).limit(5);
  if (candidates.error) return json({ ok: false, error: 'candidates_failed', detail: clean(candidates.error.message) }, 500);
  const testNumbers = Deno.env.get('ANA_FOLLOWUP_TEST_NUMBERS') || '';
  const results: any[] = [];
  for (const c of candidates.data || []) {
    if (!followupAllowed({ mode, phone: c.phone, testNumbers })) { results.push({ order_id: c.order_id, skipped: 'not_allowed' }); continue; }
    const claim = await db.from('postsale_events_v1').insert({
      kind: 'delivery_feedback', dedupe_key: String(c.order_id), customer_id: c.customer_id, order_id: c.order_id, phone: c.phone, status: 'sending',
    }).select('id').single();
    if (claim.error) { results.push({ order_id: c.order_id, skipped: String(claim.error.code) === '23505' ? 'already_claimed' : 'claim_failed' }); continue; }
    const eventId = String(claim.data.id);
    const to = String(c.phone || '').replace(/\D+/g, '');
    try {
      const sent: any = await sendTemplateViaMeta({
        accessToken, phoneNumberId: String(account.data.phone_number_id), toE164: to, templateName: FEEDBACK_TEMPLATE, languageCode: TEMPLATE_LANGUAGE,
        components: feedbackComponents({ name: c.name, orderNumber: c.order_number, eventId }), graphVersion, timeoutMs: 15000,
      });
      await db.from('postsale_events_v1').update({ status: 'sent', provider_message_id: sent.providerMessageId, updated_at: new Date().toISOString() }).eq('id', eventId);
      results.push({ order_id: c.order_id, sent: true });
    } catch (error: any) {
      const code = clean(error instanceof MetaTransportError ? error.code : error?.message || 'meta_send_error', 120);
      // Resposta incerta (pode ter saído): fica como "sending" para não duplicar a pergunta; erro claro vira "failed".
      const uncertain = error instanceof MetaTransportError && error.uncertain === true;
      await db.from('postsale_events_v1').update({ status: uncertain ? 'sending' : 'failed', detail: code, updated_at: new Date().toISOString() }).eq('id', eventId);
      results.push({ order_id: c.order_id, failed: code });
    }
  }
  return json({ ok: true, mode, candidates: (candidates.data || []).length, results });
});
