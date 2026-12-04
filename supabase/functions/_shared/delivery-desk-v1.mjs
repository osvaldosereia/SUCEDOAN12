// Mesa de entregas: o entregador digita o código do pedido e vê o cartão com tudo o que precisa.
// Regras puras (sem banco nem rede), usadas pelo servidor e pelos testes.
import { isBusinessHoliday } from './ana-hours-v1.mjs';

// Motivos de entrega que não deu certo. "Cliente cancelou" usa o código aceito pelo banco (customer_refused).
export const FAIL_REASONS = Object.freeze({
  customer_absent: Object.freeze({ code: 'customer_absent', label: 'Cliente não estava' }),
  customer_cancelled: Object.freeze({ code: 'customer_refused', label: 'Cliente cancelou o pedido' }),
});

export const PROMO_YES = 'DAP:S';
export const PROMO_NO = 'DAP:N';

// Código do pedido sem diferenciar maiúscula/minúscula nem separadores: "dc-056", "DC 056" e "DC056" são o mesmo.
export function normalizeCode(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
export const codeLooksValid = (value) => { const code = normalizeCode(value); return code.length >= 3 && code.length <= 30; };

// Minúscula e sem acento, para qualquer busca.
export function normalizeText(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Ovo de verdade (frágil): "Ovo - 1 Dúzia", "Ovos Brancos", "Cartela com 30 Ovos".
// Não pega "Macarrão com Ovos", "Ovomaltine" nem "Novo".
export function isEggName(name) {
  const text = normalizeText(name);
  if (!text) return false;
  if (/^ovos?(\s|-|,|$)/.test(text)) return true;
  return /\bovos?\b/.test(text) && /\b(cartela|bandeja|duzia|caixa de ovos|cx de ovos)\b/.test(text);
}
export const hasEggs = (items) => (Array.isArray(items) ? items : []).some((item) => isEggName(item?.name));

// Lista de produtos do pedido: se há itens dentro da cesta, a linha da cesta some e ficam os produtos.
export function visibleItems(allItems) {
  const rows = Array.isArray(allItems) ? allItems : [];
  const hasComponents = rows.some((row) => ['basket_mold_component', 'basket_component'].includes(String(row?.metadata?.history_kind || '')));
  return rows
    .filter((row) => !(hasComponents && ['basket_mold', 'basket'].includes(String(row?.metadata?.history_kind || ''))))
    .map((row) => ({ name: String(row?.name_snapshot || row?.name || 'Produto'), quantity: Number(row?.quantity) || 0 }));
}

const dayMs = 86400000;
const toParts = (date) => ({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() });
const isoDay = (date) => date.toISOString().slice(0, 10);

// Próximo dia de entrega depois de `fromDate` (AAAA-MM-DD): pula domingo e feriado.
export function nextDeliveryDate(fromDate, holiday = isBusinessHoliday) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fromDate || ''))) throw new Error('invalid_date');
  const date = new Date(`${fromDate}T12:00:00.000Z`);
  for (let guard = 0; guard < 14; guard += 1) {
    date.setTime(date.getTime() + dayMs);
    const parts = toParts(date);
    if (date.getUTCDay() !== 0 && !holiday(parts.year, parts.month, parts.day)) return isoDay(date);
  }
  throw new Error('no_delivery_date');
}

// Para o botão "Entregar amanhã": parte de hoje, ou da data já marcada se for depois de hoje.
export function nextDayFor(currentDate, today, holiday = isBusinessHoliday) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(String(currentDate || '')) && currentDate > today ? currentDate : today;
  return nextDeliveryDate(base, holiday);
}

export function dateLabelBr(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return '';
  const date = new Date(`${isoDate}T12:00:00.000Z`);
  const weekday = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'][date.getUTCDay()];
  return `${weekday}, ${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;
}

// Telefone para ligar de verdade: +55, DDD e nono dígito (cadastros antigos guardam o celular sem o 9).
export function phoneForCall(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  let local = digits.startsWith('55') && (digits.length === 12 || digits.length === 13) ? digits.slice(2) : digits;
  if (local.length === 10 && /[6-9]/.test(local.charAt(2))) local = `${local.slice(0, 2)}9${local.slice(2)}`;
  return local.length === 10 || local.length === 11 ? `+55${local}` : '';
}
export function phoneDisplay(value) {
  const call = phoneForCall(value);
  if (!call) return String(value ?? '');
  const local = call.slice(3);
  return local.length === 11 ? `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}` : `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
}

export const mapsUrl = (latitude, longitude) => {
  if (latitude == null || longitude == null || latitude === '' || longitude === '') return '';
  const lat = Number(latitude), lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return '';
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
};

export function firstName(full) {
  const name = String(full ?? '').trim().split(/\s+/)[0] || '';
  return /^[\p{L}][\p{L}'’-]{1,31}$/u.test(name) ? name : '';
}

export function nextNoticeText({ name = '', code = '' } = {}) {
  const who = firstName(name);
  return `Olá${who ? `, ${who}` : ''}! Sua cesta${code ? ` (pedido ${code})` : ''} é a nossa próxima entrega e chega em alguns minutos. 😊 Se precisar, é só responder por aqui.`;
}

export function thanksText({ name = '' } = {}) {
  const who = firstName(name);
  return `Olá${who ? `, ${who}` : ''}! Sua entrega da Dona Antônia foi concluída. Muito obrigado! 😊 Podemos te enviar nossas promoções e novidades por aqui?`;
}

// Mensagem com dois botões (dentro das 24 h da conversa). Fora delas vai o modelo aprovado.
export function thanksInteractive({ name = '' } = {}) {
  return {
    type: 'button',
    body: { text: thanksText({ name }) },
    action: { buttons: [
      { type: 'reply', reply: { id: PROMO_YES, title: 'Sim, pode enviar' } },
      { type: 'reply', reply: { id: PROMO_NO, title: 'Agora não' } },
    ] },
  };
}
export const thanksTemplateName = (channel) => `entregaagradecimento${channel}v1`;
export const thanksTemplateComponents = (name) => [
  { type: 'body', parameters: [{ type: 'text', text: firstName(name) || 'cliente' }] },
  { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: PROMO_YES }] },
  { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: PROMO_NO }] },
];

// Resposta do cliente aos botões do agradecimento ("Sim, pode enviar" / "Agora não").
export function parsePromoReply(raw) {
  if (raw === PROMO_YES) return 'opt_in';
  if (raw === PROMO_NO) return 'opt_out';
  return null;
}
export function findPromoReply(payload, messageId) {
  if (typeof messageId !== 'string' || !messageId || messageId.length > 240) return null;
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const message of Array.isArray(change?.value?.messages) ? change.value.messages : []) {
        if (message?.id !== messageId) continue;
        const raw = message?.type === 'button' ? message?.button?.payload
          : message?.type === 'interactive' && message?.interactive?.type === 'button_reply' ? message.interactive?.button_reply?.id : null;
        return parsePromoReply(raw);
      }
    }
  }
  return null;
}
