// Vários pedidos do mesmo cliente para o mesmo endereço e o mesmo dia: o entregador precisa levar todos de uma vez.
const OPEN_STATUSES = ["ready", "out_for_delivery"];

const fold = (value) => String(value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Chave do endereço do pedido (rua + número + bairro), sem acento nem pontuação.
export function addressKey(address) {
  const a = address && typeof address === "object" ? address : {};
  const street = fold(a.street || a.address_line);
  const number = fold(a.number);
  if (!street) return "";
  return [street, number, fold(a.neighborhood || a.district)].join("|");
}

export function isOpenForDelivery(status) {
  return OPEN_STATUSES.includes(String(status || ""));
}

// order e candidates: pedidos já carregados (com delivery_address e delivery_customer_address_id).
// dayOf(order) devolve a data de entrega (AAAA-MM-DD). Devolve só os outros pedidos abertos do mesmo cliente,
// no mesmo endereço (mesmo cadastro de endereço, ou mesma rua, número e bairro) e no mesmo dia.
export function sameStopOrders(order, candidates, dayOf) {
  if (!order || !isOpenForDelivery(order.status) || !order.customer_id) return [];
  const day = dayOf(order);
  if (!day) return [];
  const addressId = order.delivery_customer_address_id || "";
  const key = addressKey(order.delivery_address);
  return (candidates || []).filter((other) => {
    if (!other || other.id === order.id || other.customer_id !== order.customer_id) return false;
    if (!isOpenForDelivery(other.status)) return false;
    if (dayOf(other) !== day) return false;
    if (addressId && other.delivery_customer_address_id === addressId) return true;
    const otherKey = addressKey(other.delivery_address);
    return Boolean(key) && key === otherKey;
  });
}
