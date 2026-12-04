// Regras do relatório de Pós-venda (sem tela): filtrar, agrupar por dia, resumir e dar nome às coisas.
// A tela fica em postsale-admin.js; aqui só há funções puras, fáceis de testar.

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

export const STATUS_LABELS = {
  storefront_received: "Novo", received: "Novo", confirmed: "Confirmado", processing: "Separando",
  ready: "Pronto", out_for_delivery: "Em entrega", delivered: "Entregue",
};

export const FILTERS = [
  ["all", "Todos os pedidos"],
  ["first", "Primeira compra"],
  ["repeat", "Já compraram antes"],
  ["promo", "Aceitam promoções"],
  ["delivered", "Só entregues"],
];

// Minúsculas e sem acento: "JOSÉ", "jose" e "José" são a mesma busca.
export const normalizeSearch = (value) =>
  String(value == null ? "" : value).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export function monthKeyOf(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba", year: "numeric", month: "2-digit" }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${get("year")}-${get("month")}`;
}

export function shiftMonth(key, delta) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(key || ""));
  if (!match) return monthKeyOf();
  const index = Number(match[1]) * 12 + (Number(match[2]) - 1) + Number(delta || 0);
  const year = Math.floor(index / 12);
  return `${String(year).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthLabel(key) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(key || ""));
  return match ? `${MONTHS[Number(match[2]) - 1] || ""} de ${match[1]}` : "";
}

// "2026-12-04" -> "sex, 04/12"
export function dayLabel(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ""));
  if (!match) return "";
  const weekday = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12)).getUTCDay();
  return `${WEEKDAYS[weekday]}, ${match[3]}/${match[2]}`;
}

const digits = (value) => String(value == null ? "" : value).replace(/\D/g, "");

export function matchesFilter(order, filter) {
  if (filter === "first") return Number(order.nth) === 1;
  if (filter === "repeat") return Number(order.nth) > 1;
  if (filter === "promo") return order.marketing_opt_in === true;
  if (filter === "delivered") return order.status === "delivered";
  return true;
}

export function matchesQuery(order, query) {
  const text = normalizeSearch(query);
  if (!text) return true;
  const queryDigits = digits(text);
  const haystack = normalizeSearch([order.name, order.order_number].filter(Boolean).join(" "));
  if (haystack.includes(text)) return true;
  // Telefone e código só com números ("056" acha DC056; "99815" acha o celular).
  if (queryDigits.length >= 3 && /^[\d\s().+-]+$/.test(text)) {
    return digits(order.phone).includes(queryDigits) || digits(order.order_number).includes(queryDigits);
  }
  return false;
}

export function filterOrders(orders, { query = "", filter = "all" } = {}) {
  return (Array.isArray(orders) ? orders : []).filter((order) => matchesFilter(order, filter) && matchesQuery(order, query));
}

export function groupByDay(orders) {
  const days = new Map();
  for (const order of Array.isArray(orders) ? orders : []) {
    const day = String(order.day || "").slice(0, 10);
    if (!day) continue;
    if (!days.has(day)) days.set(day, { day, label: dayLabel(day), orders: [], total: 0 });
    const group = days.get(day);
    group.orders.push(order);
    group.total += Number(order.total || 0);
  }
  return [...days.values()]
    .sort((a, b) => (a.day < b.day ? 1 : -1))
    .map((group) => ({
      ...group,
      total: Math.round(group.total * 100) / 100,
      orders: group.orders.sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1)),
    }));
}

export function summarize(orders) {
  const list = Array.isArray(orders) ? orders : [];
  const customers = new Set(list.map((order) => order.customer_id || digits(order.phone) || order.id));
  const total = list.reduce((sum, order) => sum + Number(order.total || 0), 0);
  return {
    orders: list.length,
    total: Math.round(total * 100) / 100,
    customers: customers.size,
    firstPurchases: list.filter((order) => Number(order.nth) === 1).length,
    repeatPurchases: list.filter((order) => Number(order.nth) > 1).length,
    delivered: list.filter((order) => order.status === "delivered").length,
  };
}

export function purchaseLabel(order) {
  const nth = Number(order?.nth);
  return Number.isFinite(nth) && nth >= 1 ? (nth === 1 ? "1ª compra" : `${nth}ª compra`) : "";
}

// "anterior há 18 dias" (só para quem já comprou antes).
export function gapLabel(order) {
  if (!(Number(order?.nth) > 1) || !order.previous_at) return "";
  const days = Math.round((Date.parse(order.created_at) - Date.parse(order.previous_at)) / 86400000);
  if (!Number.isFinite(days) || days < 0) return "";
  if (days === 0) return "anterior no mesmo dia";
  return days === 1 ? "anterior há 1 dia" : `anterior há ${days} dias`;
}

export function consentLabel(order) {
  if (order?.marketing_opt_in === true) return { kind: "yes", text: "Aceita promoções" };
  if (order?.marketing_opt_in === false) return { kind: "no", text: "Sem promoções" };
  return { kind: "unknown", text: "" };
}

export const statusLabel = (status) => STATUS_LABELS[String(status || "")] || "";

// "+5565998150975" -> "tel:+5565998150975"; vazio quando não há número utilizável.
export function phoneHref(phone) {
  const all = digits(phone);
  if (all.length < 10) return "";
  return "tel:+" + (all.startsWith("55") ? all : "55" + all);
}
