// Localizador (pin) do cliente para o Maps da entrega. Só funções puras; as chamadas ficam em delivery-ops.
// 1) Pedido novo chega: o sistema olha o cadastro do cliente e as conversas; se não achar, pede o localizador.
// 2) Entregador na porta do cliente: "Atualizar o localizador" salva o GPS do celular dele.
import { firstName } from './delivery-desk-v1.mjs';
import { decideLocator, pickLocatorEvidence, streetMentioned } from './delivery-locator-v1.mjs';

export const ASK_MIN_AGE_MS = 3 * 60 * 1000;        // dá tempo de a confirmação do pedido chegar primeiro
export const ASK_MAX_AGE_MS = 6 * 60 * 60 * 1000;   // só pedido recém-chegado: pedido antigo nunca é cobrado
export const LINK_MAX_AGE_MS = 48 * 60 * 60 * 1000; // procura o pin que o cliente mandou depois do pedido
export const GPS_MAX_ACCURACY_M = 500;              // pior que isso não serve para achar a casa
export const GPS_GOOD_ACCURACY_M = 60;              // até aqui o app salva direto
export const FAR_FROM_SAVED_M = 1500;               // ponto novo muito longe do salvo: o app pergunta antes

export const OPEN_ORDER_STATUSES = ['storefront_received', 'received', 'confirmed', 'processing', 'ready', 'out_for_delivery'];

const validPoint = (latitude, longitude) => {
  if (latitude == null || longitude == null || latitude === '' || longitude === '') return false;
  const lat = Number(latitude), lng = Number(longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
};

// GPS do celular do entregador: coordenada válida, dentro do Brasil e com precisão que preste.
export function normalizeDeskLocation(input = {}) {
  const latitudeText = String(input.latitude ?? '').trim();
  const longitudeText = String(input.longitude ?? '').trim();
  const accuracyText = String(input.accuracy_m ?? '').trim();
  const latitude = Number(latitudeText);
  const longitude = Number(longitudeText);
  const accuracy = Number(accuracyText);
  if (!latitudeText || !longitudeText || !validPoint(latitude, longitude)) throw new Error('invalid_location_coordinates');
  if (latitude < -34 || latitude > 6 || longitude < -74 || longitude > -34) throw new Error('location_outside_service_area');
  if (!accuracyText || !Number.isFinite(accuracy) || accuracy < 0) throw new Error('invalid_location_accuracy');
  if (accuracy > GPS_MAX_ACCURACY_M) throw new Error('location_accuracy_too_low');
  return { latitude, longitude, accuracy_m: Math.round(accuracy * 10) / 10 };
}

// ---------- o endereço do pedido é o mesmo de um endereço do cadastro? ----------
const plain = (value) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const STREET_WORDS = /\b(rua|r|avenida|av|travessa|tv|alameda|al|estrada|rodovia|praca|pc|beco|via)\b/g;
export const streetKey = (value) => plain(value).replace(/[^a-z0-9 ]+/g, ' ').replace(STREET_WORDS, ' ').replace(/\s+/g, ' ').trim();
export const numberKey = (value) => plain(value).replace(/[^a-z0-9]+/g, '');
const cityKey = (value) => plain(value).replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');
const NO_NUMBER = /^(sn|semnumero|semnum|0+)$/;

export function sameAddress(orderAddress, saved) {
  const a = orderAddress && typeof orderAddress === 'object' ? orderAddress : {};
  const b = saved && typeof saved === 'object' ? saved : {};
  const streetA = streetKey(a.street ?? a.address_line);
  if (streetA.length < 3 || streetA !== streetKey(b.street)) return false;
  const numberA = numberKey(a.number);
  // Sem número não dá para garantir que é a mesma casa.
  if (!numberA || NO_NUMBER.test(numberA) || numberA !== numberKey(b.number)) return false;
  const cityA = cityKey(a.city), cityB = cityKey(b.city);
  if (cityA && cityB && cityA !== cityB) return false;
  const postalA = digitsOnly(a.postal_code ?? a.zip_code), postalB = digitsOnly(b.postal_code);
  if (postalA.length === 8 && postalB.length === 8 && postalA !== postalB) return false;
  return true;
}

const stamp = (row) => Date.parse(String(row?.last_confirmed_at || row?.updated_at || '')) || 0;

// Endereço do cadastro que já tem coordenada e é o mesmo do pedido (o mais recentemente confirmado).
export function pickSavedAddress(orderAddress, savedAddresses) {
  const rows = (Array.isArray(savedAddresses) ? savedAddresses : [])
    .filter((row) => row && row.is_active !== false && validPoint(row.latitude, row.longitude) && sameAddress(orderAddress, row));
  rows.sort((a, b) => stamp(b) - stamp(a));
  return rows[0] || null;
}

// Pedido novo: já temos o localizador? De onde? Senão, é hora de pedir ao cliente?
export function planLocationCheck({ order, savedAddresses = [], evidences = [], now = new Date() } = {}) {
  if (!order || typeof order !== 'object') return { action: 'ask', askable: false };
  if (order.delivery_location_evidence_id) return { action: 'has_point', via: 'order_pin' };
  const rows = Array.isArray(savedAddresses) ? savedAddresses : [];
  const linked = order.delivery_customer_address_id
    ? rows.find((row) => row.id === order.delivery_customer_address_id && validPoint(row.latitude, row.longitude))
    : null;
  if (linked) return { action: 'has_point', via: 'linked_address' };
  const saved = pickSavedAddress(order.delivery_address, rows);
  if (saved) return { action: 'link_address', address_id: saved.id };
  const pin = pickLocatorEvidence(order, evidences, now);
  if (pin) {
    const decision = decideLocator({ distanceM: null, streetMatch: streetMentioned(pin, order.delivery_address) });
    if (decision.action === 'confirm') return { action: 'link_pin', evidence_id: pin.id, reason: decision.reason };
  }
  const age = new Date(now).getTime() - (Date.parse(String(order.created_at || '')) || new Date(now).getTime());
  return { action: 'ask', askable: age >= ASK_MIN_AGE_MS && age <= ASK_MAX_AGE_MS };
}

// Quais pedidos o ciclo de 5 minutos precisa olhar: os recém-chegados e os que já pedimos e esperam resposta.
export function sweepCandidates({ orders = [], events = [], now = new Date() } = {}) {
  const at = new Date(now).getTime();
  const byOrder = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    const kinds = byOrder.get(event.order_id) || {};
    kinds[event.kind] = event;
    byOrder.set(event.order_id, kinds);
  }
  const out = [];
  for (const order of Array.isArray(orders) ? orders : []) {
    if (!order?.id || order.delivery_location_evidence_id) continue;
    const created = Date.parse(String(order.created_at || ''));
    if (!Number.isFinite(created)) continue;
    const age = at - created;
    if (age < 0 || age > LINK_MAX_AGE_MS) continue;
    const kinds = byOrder.get(order.id) || {};
    const asked = kinds.location_auto?.status === 'accepted';
    const acked = Boolean(kinds.location_ack);
    const fresh = age <= ASK_MAX_AGE_MS;
    if (!fresh && !(asked && !acked)) continue;
    out.push({ order, asked, acked, age_ms: age, claimed: Boolean(kinds.location_auto) });
  }
  return out;
}

// ---------- textos ----------
export function locationRequestText({ name = '', code = '' } = {}) {
  const who = firstName(name);
  return `Olá${who ? `, ${who}` : ''}! Aqui é da Dona Antônia. Para o entregador chegar certinho${code ? ` com o seu pedido ${code}` : ''}, pode nos enviar o localizador? Toque no clipe (📎) › Localização › Enviar localização atual. Obrigado! 😊`;
}
export const locationRequestTemplateName = (channel) => `entregalocalizacao${channel}v1`;
export const locationRequestTemplateComponents = ({ name = '', code = '' } = {}) => [
  { type: 'body', parameters: [{ type: 'text', text: firstName(name) || 'cliente' }, { type: 'text', text: String(code || 'seu pedido').slice(0, 30) }] },
];
export function locationAckText({ name = '' } = {}) {
  const who = firstName(name);
  return `Recebido${who ? `, ${who}` : ''}! Já guardei o seu localizador para a entrega. Obrigado! 😊`;
}

// Origem do ponto que o Maps usa, em palavras para o entregador.
export function locationSourceLabel(source, capturedAt = '') {
  const words = { customer_whatsapp: 'enviado pelo cliente', driver: 'salvo pelo entregador', admin: 'confirmado pela loja', address: 'do cadastro do cliente' };
  const text = words[String(source || '')] || 'salvo no sistema';
  const date = /^\d{4}-\d{2}-\d{2}/.test(String(capturedAt || '')) ? `${String(capturedAt).slice(8, 10)}/${String(capturedAt).slice(5, 7)}` : '';
  return date ? `${text} · ${date}` : text;
}

// Variações do mesmo celular (com e sem o 9 depois do DDD): o WhatsApp e o site nem sempre gravam igual.
export function phoneVariants(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  const local = digits.startsWith('55') && (digits.length === 12 || digits.length === 13) ? digits.slice(2) : digits;
  if (local.length !== 10 && local.length !== 11) return [];
  // Só celular ganha o 9 (3º dígito de 6 a 9); telefone fixo continua como está.
  const withNine = local.length === 10 && /[6-9]/.test(local.charAt(2)) ? `${local.slice(0, 2)}9${local.slice(2)}` : local;
  const withoutNine = local.length === 11 && local.charAt(2) === '9' ? `${local.slice(0, 2)}${local.slice(3)}` : local;
  return [...new Set([local, withNine, withoutNine])].map((item) => `+55${item}`);
}
