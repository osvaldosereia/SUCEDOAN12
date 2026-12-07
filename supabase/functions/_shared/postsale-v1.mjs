// Pós-venda: pergunta como foi a entrega e, se foi boa, convida para avaliar a loja no Google.
// Só o que não depende de banco ou de rede fica aqui, para ser testado.
import { firstName } from './delivery-desk-v1.mjs';

export const GOOGLE_REVIEW_URL = 'https://g.page/r/CaIREJtO1L6WEAE/review';
export const FEEDBACK_TEMPLATE = 'avaliacao_entrega_v1';
export const TEMPLATE_LANGUAGE = 'pt_BR';
export const RATINGS = ['otima', 'boa', 'ruim'];
const PREFIX = 'ps1:fb:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function postsaleMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}

// Texto que vai nos botões de resposta rápida: cada um carrega a nota e o código do envio.
export const ratingPayload = (rating, eventId) => `${PREFIX}${rating}:${eventId}`;

export function parseRatingPayload(raw) {
  const text = String(raw ?? '');
  if (!text.startsWith(PREFIX) || text.length > 80) return null;
  const [rating, eventId] = text.slice(PREFIX.length).split(':');
  if (!RATINGS.includes(rating) || !UUID.test(eventId || '')) return null;
  return { rating, eventId: eventId.toLowerCase() };
}

// Corpo do modelo: {{1}} primeiro nome, {{2}} número do pedido; 3 botões (Ótima, Boa, Ruim).
export function feedbackComponents({ name, orderNumber, eventId }) {
  return [
    { type: 'body', parameters: [
      { type: 'text', text: firstName(name) || 'cliente' },
      { type: 'text', text: String(orderNumber || '').replace(/[\n\t]+/g, ' ').trim().slice(0, 40) || 'da entrega' },
    ] },
    ...RATINGS.map((rating, index) => ({
      type: 'button', sub_type: 'quick_reply', index: String(index),
      parameters: [{ type: 'payload', payload: ratingPayload(rating, eventId) }],
    })),
  ];
}

export function feedbackText({ name, orderNumber }) {
  const who = firstName(name) || 'cliente';
  return `Olá, ${who}! Seu pedido ${orderNumber || ''} da Dona Antônia foi entregue. Como foi a sua experiência com a entrega?`.replace(/\s+/g, ' ');
}

// Resposta do cliente à nota (dentro da janela de 24 h aberta pelo toque no botão).
export function ratingReply(rating, name = '') {
  const who = firstName(name);
  const hello = who ? `, ${who}` : '';
  if (rating === 'otima') return { kind: 'review', text: `Que bom saber${hello}! 😊 Sua opinião ajuda muito a Dona Antônia. Se puder, conte para outras pessoas como foi, é rapidinho:`, button: 'Avaliar no Google' };
  if (rating === 'boa') return { kind: 'text', text: `Obrigado${hello}! 😊 Vamos continuar melhorando. Se quiser contar o que podemos fazer melhor, é só responder por aqui.` };
  return { kind: 'text', text: `Sinto muito${hello}. 😔 Já avisei nossa equipe e vamos entrar em contato para entender o que aconteceu e resolver. Se quiser adiantar, pode contar por aqui.` };
}

export function reviewInteractive(body, button) {
  return { type: 'cta_url', body: { text: body }, action: { name: 'cta_url', parameters: { display_text: button, url: GOOGLE_REVIEW_URL } } };
}

// Notas que chegam como toque de botão no webhook da Meta.
export function findRatingReply(payload, messageId) {
  if (typeof messageId !== 'string' || !messageId || messageId.length > 240) return null;
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const message of Array.isArray(change?.value?.messages) ? change.value.messages : []) {
        if (message?.id !== messageId) continue;
        const raw = message?.type === 'button' ? message?.button?.payload
          : message?.type === 'interactive' && message?.interactive?.type === 'button_reply' ? message.interactive?.button_reply?.id : null;
        return parseRatingPayload(raw);
      }
    }
  }
  return null;
}
