// Regras do rastreio de navegação: só aceita eventos conhecidos, só guarda o que não identifica a pessoa.

export const TRACK_EVENTS = new Set([
  "page_view", "click", "search", "checkout_open", "checkout_submit", "product_view", "basket_view", "time_on_page", "form_error",
]);
export const MAX_EVENTS_PER_REQUEST = 20;
export const MAX_EVENTS_PER_VISITOR_PER_DAY = 400;
const PROP_KEYS = new Set(["step", "section", "target", "depth", "seconds", "product_id", "size_key", "kind", "len"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const cleanUuid = (value) => (UUID_RE.test(String(value || "")) ? String(value).toLowerCase() : "");

const text = (value, max) => String(value == null ? "" : value).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// Só o caminho da página (sem ?consulta e sem #): evita guardar códigos e tokens que vão na URL.
export function cleanPath(value) {
  const raw = text(value, 300);
  if (!raw) return "";
  try {
    const url = new URL(raw, "https://donaantonia.com.br");
    return url.pathname.slice(0, 120);
  } catch {
    return raw.split(/[?#]/)[0].slice(0, 120);
  }
}

export function referrerHost(value) {
  try {
    const host = new URL(String(value || "")).hostname.toLowerCase();
    return host && !/(^|\.)donaantonia\.com\.br$/.test(host) ? host.slice(0, 80) : "";
  } catch {
    return "";
  }
}

export function cleanUtm(value) {
  const out = {};
  if (!value || typeof value !== "object") return out;
  for (const key of ["source", "medium", "campaign", "content"]) {
    const item = text(value[key], 60);
    if (item) out[key] = item;
  }
  return out;
}

export function cleanProps(value) {
  const out = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, raw] of Object.entries(value)) {
    if (!PROP_KEYS.has(key)) continue;
    if (typeof raw === "number" && Number.isFinite(raw)) out[key] = Math.round(raw * 100) / 100;
    else if (typeof raw === "string" || typeof raw === "boolean") out[key] = typeof raw === "boolean" ? raw : text(raw, 80);
  }
  return out;
}

// Transforma o corpo recebido em linhas prontas para gravar. Devolve [] se nada presta.
export function buildRows(body) {
  const visitor = cleanUuid(body && body.visitor_id);
  if (!visitor) return [];
  const session = cleanUuid(body.session_id) || null;
  const host = referrerHost(body.referrer);
  const utm = cleanUtm(body.utm);
  const events = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS_PER_REQUEST) : [];
  const rows = [];
  for (const item of events) {
    const event = text(item && item.event, 40);
    if (!TRACK_EVENTS.has(event)) continue;
    rows.push({
      visitor_id: visitor,
      session_id: session,
      event,
      path: cleanPath(item.path) || null,
      label: text(item.label, 80) || null,
      props: cleanProps(item.props),
      referrer_host: host || null,
      utm,
    });
  }
  return rows;
}
