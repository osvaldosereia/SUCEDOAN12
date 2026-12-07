// Lista de notas fiscais para o Admin: regras puras (período, situação, formato da linha, totais).
// A leitura no Bling fica no hub; aqui só se decide o que perguntar e como mostrar.

export const SITUATION_LABELS = {
  1: "Pendente", 2: "Cancelada", 3: "Aguardando recibo", 4: "Rejeitada", 5: "Autorizada", 6: "Emitida (DANFE)",
  7: "Registrada", 8: "Aguardando protocolo", 9: "Denegada", 10: "Consultando situação", 11: "Bloqueada",
};
export const ISSUED_SITUATIONS = [5, 6, 7];
export const PROBLEM_SITUATIONS = [4, 9, 11];
export const PENDING_SITUATIONS = [1, 3, 8, 10];
export const PAGE_SIZE = 40;
export const MAX_RANGE_DAYS = 93;
// Situações que não mudam mais: o valor e os dados da nota podem ficar guardados.
export const FINAL_SITUATIONS = [2, 4, 5, 6, 7, 9];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = (value) => {
  const ms = Date.parse(value + "T00:00:00Z");
  // "2026-02-30" passa no Date.parse (vira 2 de março): só vale se a data voltar igual.
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value ? NaN : ms;
};

export function invoiceGroup(situation) {
  const id = Number(situation);
  if (ISSUED_SITUATIONS.includes(id)) return "issued";
  if (id === 2) return "canceled";
  if (PROBLEM_SITUATIONS.includes(id)) return "problem";
  return "pending";
}

// Período pedido pelo Admin ("2026-12-01" a "2026-12-31"), no formato que o Bling espera.
export function invoiceRange(from, to, today = new Date()) {
  const todayIso = new Date(today.getTime() - 3 * 3600000).toISOString().slice(0, 10);
  const end = DAY.test(String(to || "")) ? String(to) : todayIso;
  const start = DAY.test(String(from || "")) ? String(from) : end.slice(0, 8) + "01";
  if (Number.isNaN(dayMs(start)) || Number.isNaN(dayMs(end))) return { ok: false, error: "invalid_range" };
  if (dayMs(start) > dayMs(end)) return { ok: false, error: "invalid_range" };
  if ((dayMs(end) - dayMs(start)) / 86400000 > MAX_RANGE_DAYS) return { ok: false, error: "range_too_long" };
  return { ok: true, from: start, to: end, start: start + " 00:00:00", end: end + " 23:59:59" };
}

// 1 = nota de saída (a loja vendeu), 0 = nota de entrada (compra de fornecedor). Qualquer outra coisa vira saída.
export function invoiceType(value) {
  return String(value) === "0" ? "0" : "1";
}

export function invoiceSituationFilter(value) {
  const id = Number(value);
  return Number.isInteger(id) && id >= 1 && id <= 11 ? String(id) : "";
}

const digits = (value) => String(value ?? "").replace(/\D+/g, "");
const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const moneyOrNull = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

// `row` é uma linha da lista do Bling; `detail` (opcional) é a nota completa; `order` o pedido da loja, se houver.
export function shapeInvoice(row, detail = null, order = null) {
  const source = { ...(row || {}), ...(detail || {}) };
  const situation = Number(source.situacao?.id ?? source.situacao) || 0;
  const contact = source.contato || {};
  const address = contact.endereco || {};
  const accessKey = digits(source.chaveAcesso);
  return {
    id: Number(source.id) || null,
    number: text(source.numero, 20) || null,
    series: source.serie == null || source.serie === "" ? null : text(source.serie, 8),
    issued_at: text(source.dataEmissao, 30) || null,
    situation,
    status_label: SITUATION_LABELS[situation] || "Situação " + situation,
    group: invoiceGroup(situation),
    customer_name: text(contact.nome, 120) || null,
    document: digits(contact.numeroDocumento) || null,
    city: text(address.municipio, 60) || null,
    uf: text(address.uf, 2) || null,
    access_key: accessKey.length === 44 ? accessKey : null,
    value: moneyOrNull(source.valorNota),
    order_number: text(order?.order_number, 20) || null,
  };
}

export function summarizeInvoices(list) {
  const out = { total: 0, issued: 0, pending: 0, problem: 0, canceled: 0, issued_value: 0 };
  for (const item of list || []) {
    out.total += 1;
    out[item.group] = (out[item.group] || 0) + 1;
    if (item.group === "issued" && item.value != null) out.issued_value = Math.round((out.issued_value + item.value) * 100) / 100;
  }
  return out;
}
