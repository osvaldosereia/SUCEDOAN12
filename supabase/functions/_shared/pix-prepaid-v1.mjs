// Pix antecipado: decide, a partir do comprovante lido pela ANA, se um pedido pode ser marcado como pago.
// Só a decisão fica aqui (sem banco e sem rede), para ser testada.
import { brl } from "./pix-receipt-v1.mjs";

export const MAX_RECEIPT_AGE_HOURS = 72;
// Pedido que ainda pode ser marcado pelo banco (ops3_mark_delivery_prepaid_v1 só aceita estes dois).
export const MARKABLE_STATUSES = ["ready", "out_for_delivery"];
const CLOSED_STATUSES = ["cancelled", "canceled", "delivered", "returned", "refunded", "voided"];

export const prepaidMode = (value) => (String(value ?? "").trim().toLowerCase() === "on" ? "on" : "off");

const fold = (value) => String(value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function receiverMatches(receiverName, hints) {
  const name = fold(receiverName);
  const list = String(hints ?? "").split(",").map((item) => fold(item).trim()).filter(Boolean);
  return Boolean(name) && list.length > 0 && list.some((hint) => name.includes(hint));
}

// "07/12/2026 11:30", "07/12/2026" ou ISO. Sem data legível devolve null (não bloqueia, mas fica registrado).
export function parseReceiptDate(text) {
  const raw = String(text ?? "");
  const br = raw.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\D+(\d{1,2}):(\d{2}))?/);
  if (br) return new Date(Date.UTC(Number(br[3]), Number(br[2]) - 1, Number(br[1]), Number(br[4] || 12) + 4, Number(br[5] || 0)));
  const iso = Date.parse(raw);
  return Number.isFinite(iso) ? new Date(iso) : null;
}

const isOpen = (order) => order && !order.delivered_at && !order.cancelled_at && !order.delivery_paid_ahead
  && !CLOSED_STATUSES.includes(String(order.status || "").toLowerCase());

/**
 * receipt: leitura normalizada; orders: pedidos do cliente [{id,order_number,total,status,delivered_at,cancelled_at,delivery_paid_ahead}].
 * Devolve {action:'apply'|'wait'|'none', order?, reason}. Só age com certeza: valor igual a UM pedido em aberto e recebedor conhecido.
 */
export function decidePrepaid({ receipt, orders, hints, now = new Date() }) {
  if (!receipt?.is_pix_receipt) return { action: "none", reason: "not_receipt" };
  if (receipt.legible === false) return { action: "none", reason: "illegible" };
  if (receipt.is_scheduled) return { action: "none", reason: "scheduled" };
  if (receipt.amount_cents == null) return { action: "none", reason: "no_amount" };
  if (!receiverMatches(receipt.receiver_name, hints)) return { action: "none", reason: "receiver_mismatch" };
  const when = parseReceiptDate(receipt.paid_at);
  if (when && now.getTime() - when.getTime() > MAX_RECEIPT_AGE_HOURS * 3600000) return { action: "none", reason: "old_receipt" };
  const matches = (Array.isArray(orders) ? orders : []).filter((order) => isOpen(order) && Math.round(Number(order.total) * 100) === receipt.amount_cents);
  if (matches.length === 0) return { action: "none", reason: "no_open_order_with_this_amount" };
  if (matches.length > 1) return { action: "none", reason: "more_than_one_order_with_this_amount" };
  const order = matches[0];
  return { action: MARKABLE_STATUSES.includes(String(order.status).toLowerCase()) ? "apply" : "wait", order, reason: "ok" };
}

export const REASON_TEXT = {
  receiver_mismatch: "o recebedor do comprovante não é o da loja",
  old_receipt: "o comprovante é antigo (mais de 3 dias)",
  scheduled: "o Pix está agendado, não pago",
  illegible: "a imagem está difícil de ler",
  no_amount: "não consegui ler o valor",
  no_open_order_with_this_amount: "nenhum pedido em aberto do cliente tem este valor",
  more_than_one_order_with_this_amount: "mais de um pedido do cliente tem este valor",
};

export function prepaidNote({ outcome, order, amountCents, reason, error }) {
  const code = order?.order_number || "";
  const value = amountCents != null ? brl(amountCents) : "";
  if (outcome === "applied") return `✅ ANA marcou o pedido ${code} como PAGO por Pix antecipado (${value}). O entregador verá "Pago antecipado". Confira no extrato do banco.`;
  if (outcome === "waiting") return `⏳ Comprovante de ${value} bate com o pedido ${code}. Assim que a separação terminar, a ANA marca como pago por Pix antecipado.`;
  if (outcome === "failed") return `⚠️ Não consegui marcar o pedido ${code} como pago${error ? " (" + error + ")" : ""}. Marque manualmente em Entregas.`;
  return `ℹ️ Não marquei como pago: ${REASON_TEXT[reason] || reason || "sem certeza"}.`;
}
