// Pedido de cancelamento pelo WhatsApp: a ANA lê a mensagem do cliente e, se ele pede para cancelar o pedido,
// avisa a equipe e (só quando o modo permite e é seguro) cancela. Aqui só a parte sem banco e sem rede, para testar.

export const CANCEL_WINDOW_MINUTES = 120;
export const CANCEL_BATCH = 8;
export const CANCEL_MAX_ATTEMPTS = 3;
export const AUTO_MIN_CONFIDENCE = 0.85;
export const ORDER_RECENT_DAYS = 10;

export const cancelMode = (value) => {
  const mode = String(value ?? "").trim().toLowerCase();
  return mode === "alert" || mode === "auto" ? mode : "off";
};

const fold = (value) => String(value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Filtro barato antes de chamar a IA: só mensagens que falam em cancelar/desistir/não querer mais.
const CANCEL_WORDS = /\b(cancel\w*|desist\w*|anul\w*|desfaz\w*|nao (quero|vou querer|preciso|precisa|vou querer) mais|nao quero (mais )?(o pedido|a cesta|a compra)|nao vou (querer|levar|receber)|pode (tirar|desconsiderar)|esquece (o )?pedido|ignora (o )?pedido|estorn\w*)\b/;

export function mayBeCancelRequest(text) {
  const t = fold(text).replace(/\s+/g, " ").trim();
  return t.length >= 4 && t.length <= 600 && CANCEL_WORDS.test(t);
}

export const CANCEL_INSTRUCTIONS = [
  "Você lê UMA mensagem que um cliente de um mercado de cestas básicas mandou pelo WhatsApp.",
  "Decida se o cliente está PEDINDO para cancelar um pedido que ele já fez (ex.: \"cancela meu pedido\", \"desisti, pode cancelar\", \"não quero mais\", \"não preciso mais da cesta\").",
  "Marque asks_to_cancel true somente quando for um pedido claro de cancelamento, no presente ou no imperativo.",
  "Perguntas (\"posso cancelar?\", \"como cancelo?\"), reclamações, pedir troca ou mudança de endereço/data/produto, negações (\"não cancela\", \"não quero cancelar\"), cancelar outra coisa (cartão, conta, assinatura) e conversas sobre pedidos passados: asks_to_cancel false.",
  "is_question é true se a mensagem só pergunta sobre cancelar, sem pedir de fato.",
  "order_code: se o cliente citar o código do pedido (ex.: DC114 ou 114), devolva exatamente como ele escreveu; senão null.",
  "Nunca invente. confidence vai de 0 a 1.",
].join("\n");

export const CANCEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["asks_to_cancel", "is_question", "confidence", "order_code", "reason"],
  properties: {
    asks_to_cancel: { type: "boolean" },
    is_question: { type: "boolean" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    order_code: { type: ["string", "null"] },
    reason: { type: "string", maxLength: 160 },
  },
};

export function normalizeCancelRead(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const confidence = Math.max(0, Math.min(1, Number(value.confidence) || 0));
  const code = String(value.order_code ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 20);
  return {
    asks_to_cancel: value.asks_to_cancel === true,
    is_question: value.is_question === true,
    confidence,
    order_code: code || null,
    reason: String(value.reason ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 160),
  };
}

const CLOSED = ["cancelled", "canceled", "delivered", "returned", "refunded", "voided"];
// Estados em que o Admin já cancela sozinho (antes da separação e do envio ao Bling). Espelha ops2_admin_cancel_site_order_v1.
export const AUTO_CANCEL_STATUSES = ["storefront_received", "received", "confirmed", "processing"];

export const isOpenOrder = (order) => order && !order.delivered_at && !order.cancelled_at && !CLOSED.includes(String(order.status || "").toLowerCase());

const digits = (value) => String(value ?? "").replace(/\D+/g, "");

// Descobre de qual pedido o cliente fala: o código citado ou o único pedido em aberto.
export function pickOrder({ orders, orderCode }) {
  const open = (Array.isArray(orders) ? orders : []).filter(isOpenOrder);
  const wanted = digits(orderCode);
  if (wanted) {
    const hit = open.filter((order) => digits(order.order_number).replace(/^0+/, "") === wanted.replace(/^0+/, ""));
    if (hit.length === 1) return { order: hit[0], how: "code", open };
  }
  if (open.length === 1) return { order: open[0], how: "only_open", open };
  return { order: null, how: open.length ? "ambiguous" : "none", open };
}

/**
 * Decide o que fazer com a leitura. mode: off | alert | auto.
 * - não é pedido de cancelamento claro: nada.
 * - modo alert, pedido ambíguo ou fora do estado seguro: só avisa a equipe (urgente quando já está separado/em rota).
 * - modo auto + um pedido certo + estado antes da separação + confiança alta: cancela.
 */
export function decideCancel({ mode, read, orders }) {
  if (!read?.asks_to_cancel || read.is_question) return { action: "none", reason: "not_a_clear_request" };
  if (mode === "off") return { action: "none", reason: "off" };
  const picked = pickOrder({ orders, orderCode: read.order_code });
  if (!picked.order) return { action: "alert", urgency: "normal", reason: picked.how === "none" ? "no_open_order" : "more_than_one_open_order", open: picked.open };
  const order = picked.order;
  const status = String(order.status || "").toLowerCase();
  const separated = !AUTO_CANCEL_STATUSES.includes(status);
  if (separated) return { action: "alert", urgency: "urgent", reason: "already_separated", order, open: picked.open };
  if (mode === "auto" && read.confidence >= AUTO_MIN_CONFIDENCE) return { action: "cancel", order, how: picked.how, open: picked.open };
  return { action: "alert", urgency: "normal", reason: mode === "auto" ? "low_confidence" : "alert_only_mode", order, open: picked.open };
}

export const REASON_TEXT = {
  no_open_order: "o cliente não tem pedido em aberto",
  more_than_one_open_order: "o cliente tem mais de um pedido em aberto e não disse qual",
  already_separated: "o pedido já foi separado (ou está na entrega): o sistema não cancela sozinho porque a nota fiscal e o Bling já podem ter sido gerados",
  low_confidence: "a ANA não teve certeza suficiente para cancelar sozinha",
  alert_only_mode: "o cancelamento automático está desligado",
};

export function cancelAlertText({ outcome, order, read, customerText, reason }) {
  const code = order?.order_number || "";
  const quote = String(customerText ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (outcome === "cancelled") return { title: `Pedido ${code} cancelado a pedido do cliente`, body: `A ANA cancelou o pedido porque o cliente pediu: "${quote}". Avise o cliente que está cancelado.` };
  const why = REASON_TEXT[reason] || reason || "";
  const title = code ? `Cliente pediu para cancelar o pedido ${code}` : "Cliente pediu para cancelar o pedido";
  return { title: title.slice(0, 160), body: `"${quote}". ${why ? why.charAt(0).toUpperCase() + why.slice(1) + "." : ""} Confira o pedido e responda ao cliente.`.slice(0, 600) };
}
