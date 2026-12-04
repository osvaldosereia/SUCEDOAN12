// Liga o localizador (pin do WhatsApp) que o cliente mandou ao pedido e decide
// se ele bate com o endereço digitado. Só funções puras; as chamadas ficam em
// delivery-ops-v1.

export const LOCATOR_CONFIRM_METERS = 300;
export const LOCATOR_MAX_AGE_DAYS = 30;

const validPoint = (lat, lng) => {
  const a = Number(lat);
  const b = Number(lng);
  return lat != null && lng != null && Number.isFinite(a) && Number.isFinite(b) &&
    a >= -90 && a <= 90 && b >= -180 && b <= 180 && !(a === 0 && b === 0);
};

export function haversineMeters(a, b) {
  if (!validPoint(a?.latitude, a?.longitude) || !validPoint(b?.latitude, b?.longitude)) return null;
  const rad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export function addressQuery(address) {
  const a = address && typeof address === "object" ? address : {};
  const street = String(a.street || a.address_line || "").trim();
  if (!street) return "";
  const cityState = [a.city, a.state].map((v) => String(v || "").trim()).filter(Boolean).join(" - ");
  const postal = String(a.postal_code || a.zip_code || "").trim();
  return [
    [street, String(a.number || "").trim()].filter(Boolean).join(", "),
    String(a.neighborhood || a.district || "").trim(),
    cityState,
    postal,
    "Brasil",
  ].filter(Boolean).join(", ");
}

const normalize = (value) => String(value || "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/[^a-z0-9 ]+/g, " ")
  .replace(/\b(rua|r|avenida|av|travessa|tv|alameda|al|estrada|rodovia|praca|pc)\b/g, " ")
  .replace(/\s+/g, " ").trim();

// O texto que acompanha o pin (nome/endereço do lugar) menciona a rua do pedido?
export function streetMentioned(evidence, address) {
  const street = normalize(address?.street || address?.address_line);
  if (street.length < 4) return false;
  const text = normalize([evidence?.address_text, evidence?.label].filter(Boolean).join(" "));
  return Boolean(text) && text.includes(street);
}

// Pin mais recente do cliente para este pedido: mesma conversa (a do pedido ou qualquer
// conversa com o mesmo celular, em order.conversation_ids) ou mesmo cliente, enviado pelo
// cliente, nos 30 dias antes do pedido ou depois dele, e ainda não usado em outro pedido.
export function pickLocatorEvidence(order, evidences, now = new Date()) {
  const created = Date.parse(order?.created_at || "") || now.getTime();
  const oldest = created - LOCATOR_MAX_AGE_DAYS * 86400000;
  const phoneConversations = Array.isArray(order?.conversation_ids) ? order.conversation_ids : [];
  const candidates = (Array.isArray(evidences) ? evidences : []).filter((row) => {
    if (!validPoint(row?.latitude, row?.longitude)) return false;
    if (row.direction && row.direction !== "inbound") return false;
    if (row.order_id && row.order_id !== order?.id) return false;
    const sameConversation = row.conversation_id && (row.conversation_id === order?.conversation_id || phoneConversations.includes(row.conversation_id));
    const sameCustomer = row.customer_id && row.customer_id === order?.customer_id;
    if (!sameConversation && !sameCustomer) return false;
    const at = Date.parse(row.captured_at || "");
    return Number.isFinite(at) && at >= oldest && at <= now.getTime() + 60000;
  });
  candidates.sort((a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at));
  return candidates[0] || null;
}

// O pin que o cliente mandou no WhatsApp vale mais que o endereço digitado (que quase nunca bate).
// confirm: salva no cadastro do cliente e vira o destino da entrega. review: só quando o pin está
// a mais de LOCATOR_FAR_METERS do endereço digitado (provável pin de outra cidade).
export const LOCATOR_FAR_METERS = 30000;
export function decideLocator({ distanceM = null, streetMatch = false } = {}) {
  if (distanceM != null && distanceM <= LOCATOR_CONFIRM_METERS) return { action: "confirm", reason: "near_address", distance_m: distanceM };
  if (distanceM != null && distanceM > LOCATOR_FAR_METERS) return { action: "review", reason: "far_from_address", distance_m: distanceM };
  return { action: "confirm", reason: streetMatch ? "street_matches" : "customer_pin", distance_m: distanceM };
}
