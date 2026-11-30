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
  if (value === 'ana:o:cmp') return { action: 'compare' };
  if (value === 'ana:o:a:ok') return { action: 'address_ok' };
  if (value === 'ana:o:a:other') return { action: 'address_other' };
  let match = /^ana:o:b:([a-z0-9_-]{2,30})$/.exec(value);
  if (match) return { action: 'basket', value: match[1] };
  match = /^ana:o:pick:([a-z0-9_-]{2,30})$/.exec(value);
  if (match) return { action: 'pick', value: match[1] };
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
    .slice(0, 8)
    .map((item) => ({ id: `ana:o:b:${item.key}`, title: item.name, description: `${item.price} · ver produtos` }));
  if (!rows.length) return null;
  if (rows.length > 1) rows.push({ id: 'ana:o:cmp', title: 'Comparar cestas', description: 'Preço e quantidade de produtos' });
  rows.push({ id: 'ana:o:site', title: 'Prefiro o site', description: 'Escolher pelo catálogo' });
  return buildListMessage({
    body: 'Qual cesta você quer? Toque em "Ver cestas": ao escolher uma, eu mostro tudo o que vem nela. Entregamos em Cuiabá e Várzea Grande, sem taxa de entrega. 😊',
    buttonLabel: 'Ver cestas', sectionTitle: 'Cestas', rows,
  });
}

// Depois de mostrar os produtos: escolher esta cesta, ver outra ou falar com a equipe.
export function basketPickMessage(basket) {
  return buildButtonsMessage({
    body: `Quer a cesta ${clean(basket?.name, 40)} (${clean(basket?.price, 20)})?`,
    buttons: [{ id: `ana:o:pick:${basket.key}`, title: 'Quero esta cesta' }, { id: 'ana:o:start', title: 'Ver outra cesta' }, { id: 'ana:o:human', title: 'Falar com atendente' }],
  });
}

// Produtos de uma cesta (como o site mostra). O WhatsApp da ANA limita o texto a 1200 caracteres.
export function formatBasketProducts(detail, maxChars = 1100) {
  const header = `Cesta ${clean(detail?.name, 40)} – ${clean(detail?.price, 20)}\nVem com:`;
  const lines = (Array.isArray(detail?.items) ? detail.items : []).map((item) => `• ${clean(item?.name, 44)}${Number(item?.quantity) > 1 ? ` (${Math.trunc(Number(item.quantity))})` : ''}`);
  let text = header;
  let shown = 0;
  for (const line of lines) {
    const tail = `\n… e mais ${lines.length - shown} itens (todos no site)`;
    if ((text + '\n' + line + tail).length > maxChars && shown < lines.length - 1) { text += tail; return text; }
    text += '\n' + line;
    shown += 1;
  }
  return text;
}

export function compareBasketsText(details) {
  const lines = (Array.isArray(details) ? details : []).map((detail) => {
    const items = Array.isArray(detail?.items) ? detail.items : [];
    const units = items.reduce((total, item) => total + Math.max(0, Math.trunc(Number(item?.quantity) || 0)), 0);
    return `• ${clean(detail?.name, 40)}: ${clean(detail?.price, 20)} – ${items.length} produtos (${units} unidades)`;
  });
  return `Comparando as cestas:\n${lines.join('\n')}`;
}

export function deliveryButtonsMessage(options, basketName) {
  const dates = (Array.isArray(options) ? options : []).filter((option) => /^\d{4}-\d{2}-\d{2}$/.test(String(option?.date ?? ''))).slice(0, 3);
  if (!dates.length) return null;
  return buildButtonsMessage({
    body: `Cesta ${clean(basketName, 40)} escolhida. Para qual dia você quer a entrega?`,
    buttons: dates.map((option) => ({ id: `ana:o:d:${option.date}`, title: deliveryTitle(option.date) })),
  });
}

// Complemento do cadastro às vezes vem com campos vazios ("Quadra: . Frente: ."): tira os rótulos sem valor.
export function cleanComplement(value) {
  return clean(value, 120).replace(/[\p{L}]+:\s*(?:[.,;-]+\s*)?(?=[\p{L}]+:|$)/gu, '').replace(/\s+/g, ' ').trim().replace(/^[.,;-]+|[.,;-]+$/g, '').trim().slice(0, 60);
}

export function formatAddress(address) {
  const parts = [
    [clean(address?.street, 120), clean(address?.number, 20)].filter(Boolean).join(', '),
    cleanComplement(address?.complement),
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
    body: 'Como você prefere pagar? O pagamento é feito na entrega e, se preferir, você pode adiantar o Pix.',
    buttons: [{ id: 'ana:o:p:dinheiro', title: 'Dinheiro' }, { id: 'ana:o:p:cartao', title: 'Cartão de crédito' }, { id: 'ana:o:p:pix', title: 'Pix' }],
  });
}

export function summaryMessage(draft) {
  const lines = [
    'Resumo do seu pedido:',
    `• Cesta ${clean(draft.basket_name, 40)}: ${clean(draft.price_label, 20)}`,
    `• Entrega: ${clean(draft.delivery_label, 60)}`,
    `• Endereço: ${clean(draft.address_text, 240)}`,
    `• Pagamento: ${paymentDetail(draft.payment_method)}`,
    `Total: ${clean(draft.price_label, 20)}. Sem taxa de entrega.`,
    'Está tudo certo?',
  ];
  return buildButtonsMessage({
    body: lines.join('\n'),
    buttons: [{ id: 'ana:o:ok', title: 'Confirmar pedido' }, { id: 'ana:o:alt', title: 'Alterar' }, { id: 'ana:o:human', title: 'Falar com atendente' }],
  });
}

// Pix pode ser pago na entrega ou adiantado (o Admin marca "pago adiantado"); dinheiro e cartão, na entrega.
export const PIX_KEY_TEXT = '65984491018 (Osvaldo Sereia Junior)';
export function paymentDetail(method) {
  const label = clean(method, 40);
  if (/^pix$/i.test(label)) return `PIX, na entrega ou adiantado (chave ${PIX_KEY_TEXT}; se pagar antes, avise a equipe)`;
  return `${label}, na entrega`;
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

// ---- Detalhe da cesta e criação do pedido (mesmo caminho do site: storefront-v2) ----
export async function fetchBasketDetail({ baseUrl, basketId, fetchFn = fetch, timeoutMs = 8000 } = {}) {
  const origin = String(baseUrl ?? '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin) || !/^[0-9a-f-]{36}$/i.test(String(basketId ?? ''))) return null;
  try {
    const response = await fetchFn(`${origin}/functions/v1/storefront-v2?action=basket&basket_id=${basketId}@1`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.ok !== true || !data.basket) return null;
    const items = [];
    const components = [];
    for (const item of Array.isArray(data.items) ? data.items : []) {
      const selected = (Array.isArray(item?.selected_options) ? item.selected_options : []).filter((option) => option?.product_id && Number(option.quantity) > 0);
      if (selected.length) selected.forEach((option) => items.push({ name: clean(option.name, 80), quantity: Math.trunc(Number(option.quantity)) }));
      else if (item?.name && Number(item.quantity) > 0) items.push({ name: clean(item.name, 80), quantity: Math.trunc(Number(item.quantity)) });
      const quantity = selected.reduce((total, option) => total + Math.trunc(Number(option.quantity)), 0);
      components.push({
        position_id: item?.position_id,
        product_id: selected[0]?.product_id || item?.product_id,
        quantity: selected.length ? quantity : Math.max(0, Math.trunc(Number(item?.quantity) || 0)),
        options: selected.map((option) => ({ product_id: option.product_id, quantity: Math.trunc(Number(option.quantity)) })),
      });
    }
    const cents = Number(data.basket.display_price_cents);
    return {
      id: String(data.basket.id), name: clean(data.basket.name, 40), price_cents: Number.isSafeInteger(cents) ? cents : 0,
      price: Number.isSafeInteger(cents) && cents > 0 ? (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '',
      composition_number: Number(data.basket.composition_number) || 1, items, components,
    };
  } catch (_) {
    return null;
  }
}

// Cria o pedido pelo MESMO caminho do site (submit_order): o servidor confere total, estoque, data, endereço e mínimo.
export async function submitChatOrder({ baseUrl, fetchFn = fetch, draft, conversation, storeLine, timeoutMs = 20000 } = {}) {
  const origin = String(baseUrl ?? '').replace(/\/+$/, '');
  const detail = await fetchBasketDetail({ baseUrl: origin, basketId: draft?.basket_id, fetchFn });
  if (!detail || !detail.components.length) return { ok: false, error: 'basket_mold_unavailable' };
  if (detail.price_cents !== Number(draft.price_cents)) return { ok: false, error: 'checkout_price_changed', actual_total_cents: detail.price_cents };
  const payload = {
    whatsapp_phone: String(conversation?.wa_contact_e164 ?? ''),
    payment_method: String(draft.payment_method),
    items: [{ type: 'basket_mold', id: detail.id, qty: 1, composition_number: detail.composition_number, components: detail.components }],
    expected_total_cents: detail.price_cents,
    delivery_date: String(draft.delivery_date),
    delivery_customer_address_id: String(draft.address_id),
    customer_details: { address: { id: String(draft.address_id) } },
    ...(['0975', '1018'].includes(String(storeLine)) ? { whatsapp_origin: String(storeLine) } : {}),
    marketing_context: { campaign: 'ana_chat' },
  };
  let response;
  try {
    response = await fetchFn(`${origin}/functions/v1/storefront-v2?action=submit_order`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (_) {
    return { ok: false, error: 'submit_uncertain', uncertain: true };
  }
  let data = null;
  try { data = await response.json(); } catch (_) { /* sem corpo */ }
  if (response.ok && data?.ok === true) {
    return { ok: true, order_id: String(data.order_id ?? ''), order_code: clean(data.order_number ?? data.order_public_code, 40), public_url: clean(data.order_public_url, 300) };
  }
  if (response.status >= 500 || !data) return { ok: false, error: 'submit_uncertain', uncertain: true };
  return { ok: false, error: clean(data?.error, 80) || 'order_failed', actual_total_cents: Number.isSafeInteger(data?.actual_total_cents) ? data.actual_total_cents : null };
}

export function orderConfirmedText({ code, publicUrl } = {}) {
  return `Pedido confirmado! ✅${code ? ` Seu pedido é o ${code}.` : ''} Já enviei para separação e em breve um atendente entrará em contato.${publicUrl ? `\nAcompanhe aqui: ${publicUrl}` : ''}\nObrigada pela preferência! 😊`;
}

// Erro do site → o que fazer: refazer o resumo, escolher outra cesta/data ou chamar a equipe.
export function explainSubmitError(error) {
  const code = String(error ?? '');
  if (code === 'checkout_price_changed') return 'price_changed';
  if (['stock_conflict', 'all_items_unavailable', 'basket_mold_unavailable', 'basket_mold_legacy_pending', 'basket_mold_not_configured', 'basket_mold_composition_invalid', 'basket_mold_component_invalid'].includes(code)) return 'unavailable';
  if (code === 'delivery_date_unavailable') return 'date';
  return 'human';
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
// deps: { catalog(), basketDetail(id), deliveryOptions(), address(), siteLink(), sendInteractive(message), sendText(text), createOrder(draft), sendPhoto?(basket), browseOnly? }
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

  const browseOnly = deps.browseOnly === true;
  const findBasket = async (key) => (await deps.catalog()).find((item) => item.key === key && item.available && item.id && item.price_cents > 0);

  // Ver uma cesta: foto (a do site, quando liberada), lista de produtos e "quero esta / ver outra". Não depende de rascunho.
  const viewBasket = async (key) => {
    const basket = await findBasket(key);
    if (!basket) return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
    if (typeof deps.sendPhoto === 'function') { try { await deps.sendPhoto(basket); } catch (_) { /* segue sem foto */ } }
    const detail = await deps.basketDetail(basket.id);
    if (detail?.items?.length) {
      const shown = await deps.sendText(formatBasketProducts({ name: basket.name, price: basket.price, items: detail.items }));
      if (!shown) return { ok: false, handoff: true, reason: 'order_send_failed' };
    }
    return await sendStep(basketPickMessage(basket), 'basket', {}, null);
  };

  const viewCompare = async () => {
    const catalog = await deps.catalog();
    const available = catalog.filter((item) => item.available && item.id && item.price_cents > 0).slice(0, 8);
    const details = (await Promise.all(available.map(async (item) => {
      const detail = await deps.basketDetail(item.id);
      return detail ? { name: item.name, price: item.price, items: detail.items } : null;
    }))).filter(Boolean);
    if (details.length) {
      const shown = await deps.sendText(compareBasketsText(details));
      if (!shown) return { ok: false, handoff: true, reason: 'order_send_failed' };
    }
    return await sendStep(basketListMessage(catalog), 'basket', {}, null);
  };

  if (reply.action === 'basket') return await viewBasket(reply.value);
  if (reply.action === 'compare') return await viewCompare();

  // Modo só de consulta (pedido pelo chat desligado): ver cestas, fotos e produtos; para pedir, vai para o site.
  if (browseOnly) {
    if (reply.action === 'start' || reply.action === 'change') {
      const list = basketListMessage(await deps.catalog());
      return list ? await sendStep(list, 'basket', {}, null) : await toSite('No momento não consegui listar as cestas por aqui. Veja pelo site:');
    }
    if (reply.action === 'pick') {
      const basket = await findBasket(reply.value);
      return await toSite(`Perfeito${basket ? `, a cesta ${basket.name}` : ''}! Para fazer o pedido, acesse:`);
    }
    return await toSite('Para fazer seu pedido, acesse:');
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

  // Escolheu a cesta ("Quero esta cesta"): começa (ou recomeça) o rascunho já com a cesta.
  if (reply.action === 'pick') {
    const basket = await findBasket(reply.value);
    if (!basket) return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
    const draft = await startDraft(db, conversationId, now);
    if (!draft) return { ok: false, handoff: true, reason: 'order_draft_failed' };
    return await sendStep(deliveryButtonsMessage(await deps.deliveryOptions(), basket.name), 'delivery', {
      basket_id: basket.id, basket_key: basket.key, basket_name: basket.name, price_cents: basket.price_cents, price_label: basket.price,
    }, draft);
  }

  const draft = await getOpenDraft(db, conversationId, now);
  if (!draft && reply.action === 'confirm') {
    // Toque repetido em "Confirmar" depois do pedido criado: responde sem criar outro.
    const since = new Date(now.getTime() - 30 * 60000).toISOString();
    const done = await db.from('ana_order_drafts_v1').select('id').eq('conversation_id', conversationId).eq('status', 'confirmed').gte('updated_at', since).limit(1).maybeSingle();
    if (done.data?.id) {
      const sent = await deps.sendText('Seu pedido já foi confirmado! Em breve um atendente entrará em contato. 😊');
      return sent ? { ok: true, step: 'confirmed', reason: 'order_already_confirmed' } : { ok: false, handoff: true, reason: 'order_send_failed' };
    }
  }
  if (!draft) {
    // Botão antigo (rascunho expirou ou já foi encerrado): recomeça do início.
    return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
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

  if (reply.action === 'confirm' && draft.step === 'summary' && draft.payment_method && draft.basket_id && draft.delivery_date && draft.address_id) {
    // Uma confirmação = um pedido: só quem "reivindica" o rascunho aberto cria o pedido; toque repetido não duplica.
    const claim = await db.from('ana_order_drafts_v1').update({ status: 'confirmed', updated_at: now.toISOString() }).eq('id', draft.id).eq('status', 'open').select('id');
    if (claim.error || !Array.isArray(claim.data) || claim.data.length !== 1) {
      const sent = await deps.sendText('Seu pedido já foi confirmado! Em breve um atendente entrará em contato. 😊');
      return sent ? { ok: true, step: 'confirmed', reason: 'order_already_confirmed' } : { ok: false, handoff: true, reason: 'order_send_failed' };
    }
    const result = await deps.createOrder(draft);
    if (result?.ok === true) {
      await patchDraft(db, draft.id, { order_id: result.order_id || null, order_code: result.order_code || null, order_public_url: result.public_url || null }, now);
      const sent = await deps.sendText(orderConfirmedText({ code: result.order_code, publicUrl: result.public_url }));
      return { ok: true, step: 'confirmed', reason: sent ? 'order_confirmed' : 'order_confirmed_text_failed', order_id: result.order_id || null };
    }
    // Falha: a regra é nunca criar pedido em duplicidade. Se ficou incerto (o site pode ter criado), a equipe confere.
    if (result?.uncertain) {
      await patchDraft(db, draft.id, { last_error: 'submit_uncertain' }, now);
      return { ok: false, handoff: true, reason: 'order_submit_uncertain', error: 'submit_uncertain' };
    }
    const kind = explainSubmitError(result?.error);
    await patchDraft(db, draft.id, { status: kind === 'human' ? 'cancelled' : 'open', last_error: clean(result?.error, 80) }, now);
    if (kind === 'price_changed') {
      const cents = Number(result.actual_total_cents);
      const detail = Number.isSafeInteger(cents) && cents > 0 ? { price_cents: cents, price_label: (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) } : null;
      if (detail) {
        await patchDraft(db, draft.id, { price_cents: detail.price_cents, price_label: detail.price_label }, now);
        return await sendStep(summaryMessage({ ...draft, price_label: detail.price_label }), 'summary', {}, draft);
      }
    }
    if (kind === 'unavailable') return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
    if (kind === 'date') return await sendStep(deliveryButtonsMessage(await deps.deliveryOptions(), draft.basket_name), 'delivery', {}, draft);
    return { ok: false, handoff: true, reason: 'order_submit_failed', error: clean(result?.error, 80) };
  }

  // Botão fora de ordem (toque repetido ou de uma mensagem antiga): recomeça pela escolha da cesta.
  return await advanceOrderFlow({ db, conversation, replyId: 'ana:o:start', deps, now });
}
