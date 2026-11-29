// Pedido pelo WhatsApp com a ANA (etapa E2.2: rascunho e resumo, SEM criar pedido).
//
// Fluxo por botões e listas (códigos "ana:o:..."): cesta → data → endereço → pagamento → resumo.
// O preço vem do catálogo do site, nunca da IA nem do cliente. Esta etapa termina no resumo; confirmar ainda manda para o site.

import { buildButtonsMessage, buildListMessage } from './ana-interactive-v1.mjs';
import { isTestNumber } from './ana-voice-v1.mjs';

export const SITE_URL = 'https://www.donaantonia.com.br/site/';
export const DRAFT_TTL_MINUTES = 120;
const SERVICE_CITIES = ['cuiaba', 'varzea grande'];
const PAYMENTS = { dinheiro: 'Dinheiro', cartao: 'Cartão de crédito', pix: 'PIX' };

const clean = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const norm = (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// ---- Liberação: ANA_ORDERS = off (padrão) | test (só ANA_ORDERS_TEST_NUMBERS) | on ----
export function ordersMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}
export function ordersAllowed({ mode, phone, testNumbers }) {
  const current = ordersMode(mode);
  if (current === 'on') return true;
  if (current === 'test') return isTestNumber(phone, testNumbers);
  return false;
}

// ---- Códigos dos botões ----
export function parseOrderReply(id) {
  const value = String(id ?? '');
  if (value === 'ana:o:start') return { action: 'start' };
  if (value === 'ana:o:ok') return { action: 'confirm' };
  if (value === 'ana:o:alt') return { action: 'change' };
  if (value === 'ana:o:human') return { action: 'human' };
  if (value === 'ana:o:site') return { action: 'site' };
  if (value === 'ana:o:a:ok') return { action: 'address_ok' };
  if (value === 'ana:o:a:other') return { action: 'address_other' };
  let match = /^ana:o:b:([a-z0-9_-]{2,30})$/.exec(value);
  if (match) return { action: 'basket', value: match[1] };
  match = /^ana:o:d:(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (match) return { action: 'delivery', value: match[1] };
  match = /^ana:o:p:(dinheiro|cartao|pix)$/.exec(value);
  if (match) return { action: 'payment', value: match[1] };
  return { action: '' };
}

export function isOrderReply(id) {
  return /^ana:o:/.test(String(id ?? ''));
}

// ---- Textos e mensagens de cada passo ----
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

export function deliveryTitle(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate ?? ''));
  if (!match) return '';
  const weekday = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
  return `${WEEKDAYS[weekday]} ${match[3]}/${match[2]}`;
}

export function basketListMessage(catalog) {
  const rows = (Array.isArray(catalog) ? catalog : [])
    .filter((item) => item?.available && item.key && item.id && item.price_cents > 0)
    .slice(0, 9)
    .map((item) => ({ id: `ana:o:b:${item.key}`, title: item.name, description: item.price }));
  if (!rows.length) return null;
  rows.push({ id: 'ana:o:site', title: 'Prefiro o site', description: 'Escolher pelo catálogo' });
  return buildListMessage({
    body: 'Qual cesta você quer? Toque em "Ver cestas" para escolher. Entregamos em Cuiabá e Várzea Grande, sem taxa de entrega. 😊',
    buttonLabel: 'Ver cestas', sectionTitle: 'Cestas', rows,
  });
}

export function deliveryButtonsMessage(options, basketName) {
  const dates = (Array.isArray(options) ? options : []).filter((option) => /^\d{4}-\d{2}-\d{2}$/.test(String(option?.date ?? ''))).slice(0, 3);
  if (!dates.length) return null;
  return buildButtonsMessage({
    body: `Cesta ${clean(basketName, 40)} escolhida. Para qual dia você quer a entrega?`,
    buttons: dates.map((option) => ({ id: `ana:o:d:${option.date}`, title: deliveryTitle(option.date) })),
  });
}

export function formatAddress(address) {
  const parts = [
    [clean(address?.street, 120), clean(address?.number, 20)].filter(Boolean).join(', '),
    clean(address?.complement, 60),
    clean(address?.neighborhood, 80),
    [clean(address?.city, 60), clean(address?.state, 2)].filter(Boolean).join('/'),
  ].filter(Boolean);
  return parts.join(' – ');
}

export function isServiceCity(city) {
  return SERVICE_CITIES.includes(norm(city));
}

export function addressConfirmMessage(address) {
  return buildButtonsMessage({
    body: `Vamos entregar neste endereço?\n${formatAddress(address)}`,
    buttons: [{ id: 'ana:o:a:ok', title: 'Sim, nesse endereço' }, { id: 'ana:o:a:other', title: 'Outro endereço' }],
  });
}

export function noAddressMessage() {
  return buildButtonsMessage({
    body: 'Não encontrei um endereço de entrega no seu cadastro. Para cadastrar e fazer o pedido, use o site, ou chame a equipe.',
    buttons: [{ id: 'ana:o:site', title: 'Pedir pelo site' }, { id: 'ana:o:human', title: 'Falar com atendente' }],
  });
}

export function paymentButtonsMessage() {
  return buildButtonsMessage({
    body: 'Como você prefere pagar? O pagamento é feito na entrega.',
    buttons: [{ id: 'ana:o:p:dinheiro', title: 'Dinheiro' }, { id: 'ana:o:p:cartao', title: 'Cartão de crédito' }, { id: 'ana:o:p:pix', title: 'Pix' }],
  });
}

export function summaryMessage(draft) {
  const lines = [
    'Resumo do seu pedido:',
    `• Cesta ${clean(draft.basket_name, 40)}: ${clean(draft.price_label, 20)}`,
    `• Entrega: ${clean(draft.delivery_label, 60)}`,
    `• Endereço: ${clean(draft.address_text, 240)}`,
    `• Pagamento: ${clean(draft.payment_method, 40)} (na entrega)`,
    `Total: ${clean(draft.price_label, 20)}. Sem taxa de entrega.`,
    'Está tudo certo?',
  ];
  return buildButtonsMessage({
    body: lines.join('\n'),
    buttons: [{ id: 'ana:o:ok', title: 'Confirmar pedido' }, { id: 'ana:o:alt', title: 'Alterar' }, { id: 'ana:o:human', title: 'Falar com atendente' }],
  });
}

export function paymentLabel(key) {
  return PAYMENTS[key] || '';
}

// ---- Dados do site ----
export async function fetchDeliveryOptions({ baseUrl, fetchFn = fetch, timeoutMs = 5000 } = {}) {
  const origin = String(baseUrl ?? '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin)) return [];
  try {
    const response = await fetchFn(`${origin}/functions/v1/storefront-v2?action=delivery_options`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return [];
    const data = await response.json();
    return (Array.isArray(data?.options) ? data.options : [])
      .map((option) => ({ date: String(option?.date ?? ''), label: clean(option?.label, 60) }))
      .filter((option) => /^\d{4}-\d{2}-\d{2}$/.test(option.date));
  } catch (_) {
    return [];
  }
}

// Endereço de entrega do cliente (cadastro). Só do próprio cliente da conversa; nunca do que foi digitado.
export async function loadCustomerAddress(db, conversation) {
  try {
    let customerId = String(conversation?.customer_id ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(customerId)) {
      const digits = String(conversation?.wa_contact_e164 ?? '').replace(/\D/g, '');
      if (digits.length < 10) return null;
      const found = await db.from('customers').select('id').in('primary_whatsapp_e164', ['+' + digits, digits]).limit(1).maybeSingle();
      if (found.error || !found.data?.id) return null;
      customerId = String(found.data.id);
    }
    const result = await db.from('customer_addresses')
      .select('id,street,number,complement,neighborhood,city,state')
      .eq('customer_id', customerId).eq('is_active', true)
      .order('is_default', { ascending: false }).order('created_at', { ascending: true }).limit(1).maybeSingle();
    if (result.error || !result.data?.id || !result.data.street) return null;
    return result.data;
  } catch (_) {
    return null;
  }
}

// ---- Rascunho do pedido (tabela ana_order_drafts_v1) ----
export async function getOpenDraft(db, conversationId, now = new Date()) {
  const result = await db.from('ana_order_drafts_v1').select('*').eq('conversation_id', conversationId).eq('status', 'open').maybeSingle();
  if (result.error || !result.data) return null;
  if (Date.parse(result.data.expires_at) <= now.getTime()) {
    await db.from('ana_order_drafts_v1').update({ status: 'expired', updated_at: now.toISOString() }).eq('id', result.data.id);
    return null;
  }
  return result.data;
}

async function patchDraft(db, id, patch, now) {
  const result = await db.from('ana_order_drafts_v1').update({ ...patch, updated_at: now.toISOString() }).eq('id', id);
  return !result.error;
}

async function startDraft(db, conversationId, now) {
  await db.from('ana_order_drafts_v1').update({ status: 'cancelled', updated_at: now.toISOString() }).eq('conversation_id', conversationId).eq('status', 'open');
  const expires = new Date(now.getTime() + DRAFT_TTL_MINUTES * 60000).toISOString();
  const result = await db.from('ana_order_drafts_v1').insert({ conversation_id: conversationId, step: 'basket', expires_at: expires }).select('*').maybeSingle();
  return result.error ? null : result.data;
}

// Avança o pedido um passo. Devolve { ok, step, reason } ou { ok:false, handoff:true, reason } quando só uma pessoa resolve.
// deps: { catalog(), deliveryOptions(), address(), siteLink(), sendInteractive(message), sendText(text) }
export async function advanceOrderFlow({ db, conversation, replyId, deps, now = new Date() }) {
  const reply = parseOrderReply(replyId);
  const conversationId = String(conversation?.id ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(conversationId)) return { ok: false, handoff: true, reason: 'order_conversation_invalid' };
  const sendStep = async (message, step, patch = {}, draft) => {
    if (!message) return { ok: false, handoff: true, reason: 'order_step_unavailable' };
    const sent = await deps.sendInteractive(message);
    if (sent?.ok !== true) return { ok: false, handoff: true, reason: sent?.uncertain ? 'order_send_uncertain' : 'order_send_failed', error: sent?.error };
    if (draft) await patchDraft(db, draft.id, { step, ...patch }, now);
    return { ok: true, step, reason: 'order_step_' + step };
  };
  const toSite = async (text) => {
    const link = await deps.siteLink();
    const sent = await deps.sendText(`${text}\n${link}`);
    return sent ? { ok: true, step: 'site', reason: 'order_to_site' } : { ok: false, handoff: true, reason: 'order_send_failed' };
  };

  if (reply.action === 'human') return { ok: false, handoff: true, reason: 'order_human' };
  if (reply.action === 'site') {
    const open = await getOpenDraft(db, conversationId, now);
    if (open) await patchDraft(db, open.id, { status: 'cancelled' }, now);
    return await toSite('Sem problema! Para escolher os produtos e fazer seu pedido, acesse:');
  }

  if (reply.action === 'start' || reply.action === 'change') {
    const draft = await startDraft(db, conversationId, now);
    if (!draft) return { ok: false, handoff: true, reason: 'order_draft_failed' };
    const list = basketListMessage(await deps.catalog());
    if (!list) {
      await patchDraft(db, draft.id, { status: 'cancelled' }, now);
      return await toSite('No momento não consegui listar as cestas por aqui. Faça seu pedido pelo site:');
    }
    return await sendStep(list, 'basket', {}, draft);
  }

  const draft = await getOpenDraft(db, conversationId, now);
  if (!draft) {
    // Botão antigo (rascunho expirou ou já foi encerrado): recomeça do início.
    return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
  }

  if (reply.action === 'basket' && draft.step === 'basket') {
    const basket = (await deps.catalog()).find((item) => item.key === reply.value && item.available && item.id && item.price_cents > 0);
    if (!basket) return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
    const options = await deps.deliveryOptions();
    const message = deliveryButtonsMessage(options, basket.name);
    const labels = Object.fromEntries(options.map((option) => [option.date, option.label]));
    const result = await sendStep(message, 'delivery', {
      basket_id: basket.id, basket_key: basket.key, basket_name: basket.name, price_cents: basket.price_cents, price_label: basket.price,
    }, draft);
    return result;
  }

  if (reply.action === 'delivery' && draft.step === 'delivery') {
    const options = await deps.deliveryOptions();
    const chosen = options.slice(0, 3).find((option) => option.date === reply.value);
    if (!chosen) return await sendStep(deliveryButtonsMessage(options, draft.basket_name), 'delivery', {}, draft);
    const address = await deps.address();
    const patch = { delivery_date: chosen.date, delivery_label: chosen.label || deliveryTitle(chosen.date) };
    if (!address) return await sendStep(noAddressMessage(), 'address', patch, draft);
    if (!isServiceCity(address.city)) return { ok: false, handoff: true, reason: 'order_address_outside_area' };
    return await sendStep(addressConfirmMessage(address), 'address', { ...patch, address_id: address.id, address_text: formatAddress(address) }, draft);
  }

  if (reply.action === 'address_ok' && draft.step === 'address' && draft.address_id) {
    return await sendStep(paymentButtonsMessage(), 'payment', {}, draft);
  }
  if (reply.action === 'address_other') {
    await patchDraft(db, draft.id, { status: 'cancelled' }, now);
    return await toSite('Para entregar em outro endereço, faça o pedido pelo site (lá você cadastra o endereço):');
  }

  if (reply.action === 'payment' && draft.step === 'payment') {
    const method = paymentLabel(reply.value);
    return await sendStep(summaryMessage({ ...draft, payment_method: method }), 'summary', { payment_method: method }, draft);
  }

  if (reply.action === 'confirm' && draft.step === 'summary' && draft.payment_method) {
    // E2.2: ainda não cria o pedido. A confirmação por aqui chega na etapa E2.3.
    await patchDraft(db, draft.id, { status: 'cancelled' }, now);
    return await toSite('Seu resumo está pronto! Por enquanto, finalize o pedido pelo site (seus dados já estão cadastrados):');
  }

  // Botão fora de ordem (toque repetido ou de uma mensagem antiga): recomeça pela escolha da cesta.
  return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
}
