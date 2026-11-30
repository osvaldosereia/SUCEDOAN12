// Alerta ao dono quando o site recusa pedidos em sequência.
//
// O banco decide quando avisar (ops2_order_rejection_alert_claim_v1: 3 ou mais recusas em 15 min, no máximo 1 aviso por hora).
// Aqui ficam o texto do motivo, a chave de liberação e os parâmetros do modelo aprovado na Meta.

export const ALERT_TEMPLATE_NAME = 'alertapedidosrecusados0975v1';
export const ALERT_TEMPLATE_LANGUAGE = 'pt_BR';

const REASONS = {
  insufficient_stock: 'estoque insuficiente',
  checkout_stock_changed: 'estoque insuficiente',
  product_unavailable: 'produto indisponível',
  basket_unavailable: 'cesta indisponível',
  basket_mold_unavailable: 'cesta indisponível',
  basket_mold_not_configured: 'cesta mal configurada no Admin',
  basket_mold_component_invalid: 'composição da cesta inválida',
  basket_mold_option_invalid: 'composição da cesta inválida',
  basket_mold_composition_invalid: 'composição da cesta inválida',
  basket_mold_legacy_pending: 'cesta ainda não migrada',
  checkout_price_changed: 'preço mudou durante a compra',
  delivery_date_unavailable: 'data de entrega indisponível',
  minimum_order_not_met: 'pedido abaixo do mínimo',
  rate_limited: 'muitas tentativas seguidas',
  invalid_payment: 'forma de pagamento inválida',
  delivery_details_required: 'endereço de entrega incompleto',
  customer_name_required: 'nome do cliente não informado',
  invalid_whatsapp_phone: 'telefone inválido',
};

export function reasonLabel(code) {
  const key = String(code ?? '').trim().toLowerCase();
  return REASONS[key] || 'erro ao enviar o pedido';
}

export function alertEnabled(value) {
  return String(value ?? '').trim().toLowerCase() === 'on';
}

// Só aceita número brasileiro completo. Com "+" o código do país tem de ser 55; sem "+", 10 ou 11 dígitos (DDD + número)
// ganham o 55. Qualquer outra coisa desliga o envio, para nunca mandar o aviso para um número errado.
export function alertRecipient(value) {
  const raw = String(value ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return /^55\d{10,11}$/.test(digits) ? '+' + digits : '';
  if (/^55\d{10,11}$/.test(digits)) return '+' + digits;
  if (/^\d{10,11}$/.test(digits)) return '+55' + digits;
  return '';
}

export function alertTemplateComponents({ minutes, count, reasonCode }) {
  const safe = (value) => String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || '-';
  return [{ type: 'body', parameters: [
    { type: 'text', text: safe(Math.max(1, Math.trunc(Number(minutes) || 15))) },
    { type: 'text', text: safe(Math.max(1, Math.trunc(Number(count) || 1))) },
    { type: 'text', text: safe(reasonLabel(reasonCode)) },
  ] }];
}

export function keysMatch(received, expected) {
  const a = String(received ?? '');
  const b = String(expected ?? '');
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}
