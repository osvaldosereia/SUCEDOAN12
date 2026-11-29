// Pedidos do próprio cliente para a ANA responder "cadê meu pedido?" sem inventar nada.
//
// Regras de segurança:
// - só entram pedidos ligados à conversa: pelo cliente vinculado OU pelo mesmo número de WhatsApp
//   que está conversando (o número vem da Meta, não do que o cliente digita);
// - nunca sai endereço, CPF, telefone ou itens; só código, situação, data de entrega, pagamento, total e nome das cestas;
// - qualquer erro devolve lista vazia: a ANA então não afirma nada sobre pedido.

const clean = (value, max = 120) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIME_ZONE = 'America/Cuiaba';
const MAX_ORDERS = 3;
const LOOKBACK_DAYS = 45;

const STATUS_LABELS = {
  new: 'Pedido recebido',
  received: 'Pedido recebido',
  storefront_received: 'Pedido recebido, aguardando confirmação da equipe',
  confirmed: 'Pedido confirmado',
  processing: 'Pedido em separação',
  separating: 'Pedido em separação',
  ready: 'Pedido separado, em expedição',
  ready_for_delivery: 'Pedido separado, em expedição',
  out_for_delivery: 'Pedido saiu para entrega',
  delivered: 'Pedido entregue',
  cancelled: 'Pedido cancelado',
};

export function orderStatusLabel(order = {}) {
  if (order.cancelled_at || String(order.status || '').toLowerCase() === 'cancelled') return STATUS_LABELS.cancelled;
  if (order.delivered_at || String(order.status || '').toLowerCase() === 'delivered') return STATUS_LABELS.delivered;
  return STATUS_LABELS[String(order.status || '').toLowerCase()] || 'Situação em atualização';
}

function cuiabaDay(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  return parts; // AAAA-MM-DD
}

function relativeDay(isoDate, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return '';
  const today = cuiabaDay(now);
  if (!today) return '';
  const diff = Math.round((Date.parse(isoDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  if (diff === 0) return 'hoje';
  if (diff === 1) return 'amanhã';
  if (diff === -1) return 'ontem';
  return '';
}

const money = (value) => {
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0
    ? amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    : '';
};

export function summarizeCustomerOrder(order = {}, snapshot = {}, now = new Date()) {
  const delivery = snapshot && typeof snapshot.delivery === 'object' && snapshot.delivery ? snapshot.delivery : {};
  const deliveryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(delivery.delivery_date || '')) ? String(delivery.delivery_date) : '';
  const baskets = (Array.isArray(snapshot?.baskets) ? snapshot.baskets : [])
    .map((basket) => clean(basket?.name, 60)).filter(Boolean).slice(0, 3);
  const cancelled = Boolean(order.cancelled_at) || String(order.status || '').toLowerCase() === 'cancelled';
  const delivered = !cancelled && (Boolean(order.delivered_at) || String(order.status || '').toLowerCase() === 'delivered');
  return {
    code: clean(snapshot?.public_code || order.order_number, 24),
    status: orderStatusLabel(order),
    delivered,
    cancelled,
    delivery_date: deliveryDate,
    delivery_day: deliveryDate ? relativeDay(deliveryDate, now) : '',
    delivery_label: clean(delivery.delivery_label, 60),
    payment: clean(snapshot?.payment_label || order.payment_method, 40),
    total: money(snapshot?.final_total ?? snapshot?.total ?? order.total),
    baskets,
  };
}

function orderSort(left, right) {
  return Date.parse(right.created_at || 0) - Date.parse(left.created_at || 0);
}

// Abertos primeiro; depois os mais recentes, no máximo MAX_ORDERS.
export function pickCustomerOrders(rows = []) {
  const unique = new Map();
  rows.forEach((row) => { if (row && UUID.test(String(row.id || ''))) unique.set(String(row.id), row); });
  const all = [...unique.values()].sort(orderSort);
  const isOpen = (row) => !row.cancelled_at && !row.delivered_at && !['cancelled', 'delivered'].includes(String(row.status || '').toLowerCase());
  const open = all.filter(isOpen);
  const closed = all.filter((row) => !isOpen(row));
  return [...open, ...closed].slice(0, MAX_ORDERS);
}

const ORDER_COLUMNS = 'id,order_number,status,total,payment_method,delivered_at,cancelled_at,created_at,customer_id,phone_e164';

export async function fetchCustomerOrders(db, conversationId, now = new Date()) {
  try {
    const id = String(conversationId ?? '').trim();
    if (!UUID.test(id)) return [];
    const conversation = await db.from('conversations').select('customer_id,wa_contact_e164').eq('id', id).maybeSingle();
    if (conversation.error || !conversation.data) return [];
    const customerId = UUID.test(String(conversation.data.customer_id || '')) ? String(conversation.data.customer_id) : '';
    const digits = String(conversation.data.wa_contact_e164 || '').replace(/\D/g, '');
    const since = new Date(now.getTime() - LOOKBACK_DAYS * 86400000).toISOString();
    const queries = [];
    if (customerId) {
      queries.push(db.from('orders').select(ORDER_COLUMNS).eq('customer_id', customerId).gte('created_at', since).order('created_at', { ascending: false }).limit(6));
    }
    if (digits.length >= 10 && digits.length <= 15) {
      queries.push(db.from('orders').select(ORDER_COLUMNS).in('phone_e164', ['+' + digits, digits]).gte('created_at', since).order('created_at', { ascending: false }).limit(6));
    }
    if (!queries.length) return [];
    const results = await Promise.all(queries);
    if (results.some((result) => result.error)) return [];
    const rows = pickCustomerOrders(results.flatMap((result) => result.data || []));
    if (!rows.length) return [];
    const snapshots = await db.from('order_public_snapshots_v1').select('order_id,snapshot,public_code').in('order_id', rows.map((row) => row.id));
    const byOrder = new Map((snapshots.error ? [] : snapshots.data || []).map((row) => [String(row.order_id), { ...(row.snapshot || {}), public_code: row.public_code }]));
    return rows.map((row) => summarizeCustomerOrder(row, byOrder.get(String(row.id)) || {}, now));
  } catch (_) {
    return [];
  }
}

// Texto fixo (sem IA) para o botão "Acompanhar pedido". Nunca informa horário de chegada.
export function describeOrdersForCustomer(orders = []) {
  const list = (Array.isArray(orders) ? orders : []).slice(0, MAX_ORDERS).filter((order) => order && (order.code || order.status));
  if (!list.length) {
    return 'Não encontrei pedidos recentes neste número. Se você pediu com outro número, me diga o código do pedido ou toque em "Falar com atendente".';
  }
  const lines = list.map((order) => {
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(order.delivery_date || ''));
    const day = date ? `${date[3]}/${date[2]}` : '';
    const when = order.delivered || order.cancelled || !day ? '' : ` Entrega: ${order.delivery_day ? order.delivery_day + ' (' + day + ')' : day}.`;
    const total = order.total ? ` Total ${order.total}.` : '';
    return `• Pedido ${order.code || ''}: ${order.status}.${when}${total}`.replace(/\s+/g, ' ').trim();
  });
  return `${list.length > 1 ? 'Seus pedidos recentes' : 'Seu pedido recente'}:\n${lines.join('\n')}\nO horário exato da entrega depende da rota; se precisar dele, toque em "Falar com atendente".`;
}
