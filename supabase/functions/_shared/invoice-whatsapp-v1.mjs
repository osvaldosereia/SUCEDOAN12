// Envio da nota fiscal (DANFE em PDF) ao WhatsApp do cliente quando a NF-e é autorizada.
// Só o que não depende de banco ou de rede fica aqui, para ser testado.
import { firstName } from './delivery-desk-v1.mjs';

export const INVOICE_TEMPLATE = 'nota_fiscal_v1';
export const TEMPLATE_LANGUAGE = 'pt_BR';
export const MAX_ATTEMPTS = 3;
export const SEND_OPEN_HOUR = 7;
export const SEND_CLOSE_HOUR = 21;

export function invoiceMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}

// Horário de Cuiabá (UTC-4, sem horário de verão). Fora de 7h–21h a nota espera a manhã.
export function isInvoiceSendWindow(now = new Date()) {
  const hour = (now.getUTCHours() + 24 - 4) % 24;
  return hour >= SEND_OPEN_HOUR && hour < SEND_CLOSE_HOUR;
}

const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function invoiceFilename(invoiceNumber, orderNumber) {
  const part = clean(invoiceNumber || orderNumber || 'nota', 30).replace(/[^A-Za-z0-9._-]+/g, '').replace(/\.{2,}/g, '.') || 'nota';
  return `NF-e-${part}.pdf`;
}

// Janela de 24 h aberta: mensagem de documento livre. Fechada: só o modelo aprovado.
export function chooseChannel({ windowExpiresAt, now = new Date() }) {
  const expires = Date.parse(String(windowExpiresAt || ''));
  return Number.isFinite(expires) && expires > now.getTime() + 60000 ? 'document' : 'template';
}

export function invoiceCaption({ name, orderNumber, invoiceNumber }) {
  const who = firstName(name) || 'cliente';
  const nf = invoiceNumber ? ` (NF-e ${clean(invoiceNumber, 20)})` : '';
  return `Olá, ${who}! Segue a nota fiscal${nf} do seu pedido ${clean(orderNumber, 20)} na Dona Antônia. Obrigado pela compra!`;
}

// Modelo: cabeçalho DOCUMENTO + corpo {{1}} primeiro nome, {{2}} número da NF-e, {{3}} número do pedido.
export function invoiceTemplateComponents({ name, orderNumber, invoiceNumber, mediaId, filename }) {
  return [
    { type: 'header', parameters: [{ type: 'document', document: { id: String(mediaId), filename: String(filename) } }] },
    { type: 'body', parameters: [
      { type: 'text', text: firstName(name) || 'cliente' },
      { type: 'text', text: clean(invoiceNumber, 20) || 'do pedido' },
      { type: 'text', text: clean(orderNumber, 20) || 'da compra' },
    ] },
  ];
}

// Texto para cadastrar o modelo na Meta (categoria Utilidade, cabeçalho Documento, português do Brasil).
export const TEMPLATE_BODY = 'Olá, {{1}}! Segue a nota fiscal (NF-e {{2}}) do seu pedido {{3}} na Dona Antônia. Obrigado pela compra!';

// Decide se o envio pode seguir. Modo "test" só envia para os números de teste.
export function mayInvoiceSend({ mode, phone, testNumbers }) {
  if (mode === 'on') return true;
  if (mode !== 'test') return false;
  const digits = String(phone || '').replace(/\D+/g, '');
  const allowed = String(testNumbers || '').split(',').map((n) => n.replace(/\D+/g, '')).filter(Boolean);
  return Boolean(digits) && allowed.includes(digits);
}
