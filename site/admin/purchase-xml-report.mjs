// Aba "Compras (XML)" do Admin: leitura de arquivos (XML solto ou ZIP do Bling), envio em lotes e lista do mês.
import { normalizeSearch } from "./postsale-report.mjs?v=1";

export const MAX_FILES = 300;
export const BATCH = 10;
export const MAX_XML_BYTES = 1_500_000;

const isXmlName = (name) => /\.xml$/i.test(String(name || "")) && !/(^|[\\/])__MACOSX[\\/]/.test(String(name || "")) && !/(^|[\\/])\._/.test(String(name || ""));
const utf8 = (bytes) => new TextDecoder("utf-8").decode(bytes);
const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);

// Lê um ZIP (armazenado ou deflate) e devolve só os .xml: [{ name, bytes }]. Sem biblioteca externa.
export async function readZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (u32(view, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("zip_invalid");
  const total = u16(view, end + 10);
  let pos = u32(view, end + 16);
  const out = [];
  for (let n = 0; n < total; n++) {
    if (pos + 46 > bytes.length || u32(view, pos) !== 0x02014b50) throw new Error("zip_invalid");
    const method = u16(view, pos + 10);
    const compressed = u32(view, pos + 20);
    const size = u32(view, pos + 24);
    const nameLen = u16(view, pos + 28), extraLen = u16(view, pos + 30), commentLen = u16(view, pos + 32);
    const local = u32(view, pos + 42);
    const name = utf8(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (!isXmlName(name)) continue;
    if (size > MAX_XML_BYTES) { out.push({ name, error: "xml_too_large" }); continue; }
    if (local + 30 > bytes.length || u32(view, local) !== 0x04034b50) throw new Error("zip_invalid");
    const start = local + 30 + u16(view, local + 26) + u16(view, local + 28);
    const raw = bytes.subarray(start, start + compressed);
    if (method === 0) out.push({ name, bytes: raw });
    else if (method === 8) {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out.push({ name, bytes: new Uint8Array(await new Response(stream).arrayBuffer()) });
    } else out.push({ name, error: "zip_method_unsupported" });
    if (out.length > MAX_FILES) throw new Error("too_many_files");
  }
  return out;
}

// Arquivos soltos e ZIPs viram uma lista única de { name, xml } (ou { name, error }).
export async function collectXmlFiles(files) {
  const out = [];
  for (const file of files) {
    const name = String(file.name || "");
    const buffer = new Uint8Array(await file.arrayBuffer());
    const zipped = /\.zip$/i.test(name) || (buffer[0] === 0x50 && buffer[1] === 0x4b);
    if (zipped) {
      for (const item of await readZip(buffer)) out.push(item.error ? { name: item.name, error: item.error } : { name: item.name.split(/[\\/]/).pop(), xml: utf8(item.bytes) });
    } else if (isXmlName(name)) {
      out.push(buffer.length > MAX_XML_BYTES ? { name, error: "xml_too_large" } : { name, xml: utf8(buffer) });
    } else out.push({ name, error: "not_xml" });
    if (out.length > MAX_FILES) throw new Error("too_many_files");
  }
  return out;
}

export function chunk(list, size = BATCH) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const REASONS = {
  not_xml: "Não é um arquivo XML",
  xml_too_large: "Arquivo grande demais para uma nota",
  zip_method_unsupported: "ZIP em formato não suportado",
  invalid_nfe_key: "Não é uma NF-e (chave inválida)",
  nfe_not_authorized: "Nota não autorizada na SEFAZ",
  xml_size_invalid: "Arquivo vazio ou grande demais",
};
export const reasonText = (code) => REASONS[code] || (String(code || "").startsWith("xml_storage_failed") ? "Não consegui guardar o arquivo" : "Não foi possível ler esta nota");

// Resultado de cada arquivo para a tela: nova, já estava ou com problema.
export function fileOutcome(row) {
  if (!row || row.ok === false || row.error) return { kind: "error", label: reasonText(row?.error) };
  if (row.duplicate) return { kind: "duplicate", label: "Já estava no sistema" };
  return { kind: "new", label: "Importada" };
}

export function summarizeRun(rows) {
  const out = { total: 0, created: 0, duplicate: 0, error: 0 };
  for (const row of rows || []) {
    out.total += 1;
    const kind = fileOutcome(row).kind;
    if (kind === "new") out.created += 1; else out[kind] += 1;
  }
  return out;
}

export function filterDocuments(list, query = "") {
  const needle = normalizeSearch(query);
  const digits = String(query || "").replace(/\D+/g, "");
  if (!needle) return list || [];
  return (list || []).filter((doc) => {
    if (normalizeSearch([doc.supplier_name, doc.number].filter(Boolean).join(" ")).includes(needle)) return true;
    return digits.length >= 3 && ((doc.supplier_document || "").includes(digits) || (doc.number || "").includes(digits.replace(/^0+/, "")));
  });
}

export function summarizeDocuments(list) {
  const suppliers = new Set();
  let total = 0;
  for (const doc of list || []) { total += Number(doc.total) || 0; suppliers.add(doc.supplier_document || doc.supplier_name || doc.id); }
  return { count: (list || []).length, total: Math.round(total * 100) / 100, suppliers: suppliers.size };
}

// Dia de emissão no horário de Cuiabá (UTC-3), para uma nota das 22h não cair no dia seguinte.
export function localDay(iso) {
  const ms = Date.parse(iso || "");
  return Number.isNaN(ms) ? "" : new Date(ms - 3 * 3600000).toISOString().slice(0, 10);
}

// Agrupa por dia de emissão (mais recente primeiro) para a lista ficar fácil de percorrer.
export function groupByIssueDay(list) {
  const map = new Map();
  for (const doc of list || []) {
    const day = localDay(doc.issued_at) || "sem-data";
    if (!map.has(day)) map.set(day, []);
    map.get(day).push(doc);
  }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, docs]) => ({ day, docs, total: docs.reduce((sum, d) => sum + (Number(d.total) || 0), 0) }));
}

export function dayText(day) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "Sem data";
}
