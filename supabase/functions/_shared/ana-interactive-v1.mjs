// Botões e listas da ANA (mensagens interativas do WhatsApp).
//
// Todo botão/lista da ANA tem código começando com "ana:", assim a resposta do cliente nunca se confunde com os botões
// dos modelos de mensagem (ex.: confirmação de pedido). O fluxo guiado é decidido por código, não pela IA.

import { isTestNumber } from './ana-voice-v1.mjs';

export const REPLY_PREFIX = 'ana:';
const ID_PATTERN = /^ana:[a-z0-9_:-]{1,60}$/;
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export class InteractiveError extends Error {}

function fail(code) { throw new InteractiveError(code); }

export function buildButtonsMessage({ body, buttons } = {}) {
  const text = clean(body, 1024);
  if (!text || !Array.isArray(buttons) || buttons.length < 1 || buttons.length > 3) fail('buttons_invalid');
  const seen = new Set();
  const safe = buttons.map((button) => {
    const id = String(button?.id ?? '');
    const title = clean(button?.title, 20);
    if (!ID_PATTERN.test(id) || !title || title !== String(button.title).trim() || seen.has(id)) fail('button_invalid');
    seen.add(id);
    return { type: 'reply', reply: { id, title } };
  });
  return { type: 'button', body: { text }, action: { buttons: safe } };
}

export function buildListMessage({ body, buttonLabel = 'Ver opções', sectionTitle = 'Opções', rows } = {}) {
  const text = clean(body, 1024);
  const label = clean(buttonLabel, 20);
  if (!text || !label || !Array.isArray(rows) || rows.length < 1 || rows.length > 10) fail('list_invalid');
  const seen = new Set();
  const safeRows = rows.map((row) => {
    const id = String(row?.id ?? '');
    const title = clean(row?.title, 24);
    const description = clean(row?.description, 72);
    if (!ID_PATTERN.test(id) || !title || seen.has(id)) fail('row_invalid');
    seen.add(id);
    return { id, title, ...(description ? { description } : {}) };
  });
  return { type: 'list', body: { text }, action: { button: label, sections: [{ title: clean(sectionTitle, 24) || 'Opções', rows: safeRows }] } };
}

// Código do botão/lista que o cliente tocou. Vazio se não for da ANA.
export function interactiveReplyId(message) {
  const interactive = message?.metadata?.interactive;
  const id = String(interactive?.button_reply?.id ?? interactive?.list_reply?.id ?? '');
  return ID_PATTERN.test(id) ? id : '';
}

export function interactiveBodyText(interactive) {
  return clean(interactive?.body?.text, 1024);
}

// ---- Menu inicial ----
export const MENU_BODY = 'Como posso ajudar? 😊';
export const MENU_BUTTONS = [
  { id: 'ana:pedido', title: 'Fazer pedido' },
  { id: 'ana:acompanhar', title: 'Acompanhar pedido' },
  { id: 'ana:humano', title: 'Falar com atendente' },
];

export function buildMenuMessage() {
  return buildButtonsMessage({ body: MENU_BODY, buttons: MENU_BUTTONS });
}

export function menuRequested(text) {
  const value = String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/[!?.\s]+$/g, '');
  return ['menu', 'opcoes', 'ajuda', 'iniciar', 'comecar', 'inicio'].includes(value);
}

// ---- Liberação: ANA_BUTTONS = off (padrão) | test (só ANA_BUTTONS_TEST_NUMBERS) | on ----
export function buttonsMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}

export function buttonsAllowed({ mode, phone, testNumbers }) {
  const current = buttonsMode(mode);
  if (current === 'on') return true;
  if (current === 'test') return isTestNumber(phone, testNumbers);
  return false;
}
