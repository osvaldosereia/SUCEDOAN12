// Aba "Notas fiscais" do Admin: funções puras de período, busca, filtros e formatação.
import { normalizeSearch } from "./postsale-report.mjs?v=1";

export const FILTERS = [
  { key: "all", label: "Todas" },
  { key: "issued", label: "Emitidas" },
  { key: "pending", label: "Em andamento" },
  { key: "problem", label: "Com problema" },
  { key: "canceled", label: "Canceladas" },
];

export const ENTRY_FILTERS = [
  { key: "all", label: "Todas" },
  { key: "issued", label: "Registradas" },
  { key: "pending", label: "Em andamento" },
  { key: "problem", label: "Com problema" },
  { key: "canceled", label: "Canceladas" },
];
export const filtersFor = (type) => (String(type) === "0" ? ENTRY_FILTERS : FILTERS);

// "2026-12" -> { from: "2026-12-01", to: "2026-12-31" }
export function monthRange(month) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month || ""));
  if (!match) return null;
  const last = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return { from: `${match[1]}-${match[2]}-01`, to: `${match[1]}-${match[2]}-${String(last).padStart(2, "0")}` };
}

export function formatDocument(value) {
  const d = String(value || "").replace(/\D+/g, "");
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5");
  return d;
}

// "2026-12-07 15:01:46" -> "07/12 15:01"
export function formatIssued(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(String(value || ""));
  if (!match || match[1] === "0000") return "";
  return `${match[3]}/${match[2]}` + (match[4] ? ` ${match[4]}:${match[5]}` : "");
}

// Chave de acesso em blocos de 4, como aparece no DANFE.
export function formatAccessKey(value) {
  const d = String(value || "").replace(/\D+/g, "");
  return d.length === 44 ? d.replace(/(\d{4})(?=\d)/g, "$1 ") : "";
}

export function filterInvoices(list, { query = "", filter = "all" } = {}) {
  const needle = normalizeSearch(query);
  const digits = String(query || "").replace(/\D+/g, "");
  return (list || []).filter((item) => {
    if (filter !== "all" && item.group !== filter) return false;
    if (!needle) return true;
    const text = normalizeSearch([item.number, item.customer_name, item.order_number, item.city].filter(Boolean).join(" "));
    if (text.includes(needle)) return true;
    return digits.length >= 3 && ((item.document || "").includes(digits) || (item.number || "").replace(/^0+/, "").includes(digits.replace(/^0+/, "")));
  });
}

export function summarize(list) {
  const out = { total: 0, issued: 0, pending: 0, problem: 0, canceled: 0, issued_value: 0 };
  for (const item of list || []) {
    out.total += 1;
    out[item.group] = (out[item.group] || 0) + 1;
    if (item.group === "issued" && item.value != null) out.issued_value = Math.round((out.issued_value + item.value) * 100) / 100;
  }
  return out;
}

export function mergeInvoices(current, incoming) {
  const seen = new Set((current || []).map((item) => item.id));
  return [...(current || []), ...(incoming || []).filter((item) => !seen.has(item.id))];
}
