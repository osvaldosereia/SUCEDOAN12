import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { invoiceType, invoiceGroup, invoiceRange, invoiceSituationFilter, shapeInvoice, summarizeInvoices, PAGE_SIZE } from "../supabase/functions/_shared/invoices-list-v1.mjs";
import { filtersFor, filterInvoices, formatAccessKey, formatDocument, formatIssued, mergeInvoices, monthRange, summarize } from "../site/admin/invoices-report.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const KEY = "51261251385335000106550010000005171416702752";
const row = (extra = {}) => ({
  id: 27641670275, numero: "000517", situacao: 6, dataEmissao: "2026-12-07 15:01:46", chaveAcesso: KEY,
  contato: { nome: "FUNDAÇÃO ESCOLA SUPERIOR DO MP", numeroDocumento: "97324271000134", endereco: { municipio: "Cuiabá", uf: "MT" } }, ...extra,
});

test("situações do Bling viram grupos", () => {
  assert.equal(invoiceGroup(5), "issued");
  assert.equal(invoiceGroup(6), "issued");
  assert.equal(invoiceGroup(7), "issued");
  assert.equal(invoiceGroup(1), "pending");
  assert.equal(invoiceGroup(3), "pending");
  assert.equal(invoiceGroup(4), "problem");
  assert.equal(invoiceGroup(9), "problem");
  assert.equal(invoiceGroup(2), "canceled");
});

test("período: padrão é o mês de hoje, valida e limita a 3 meses", () => {
  const today = new Date("2026-12-07T18:00:00Z");
  const range = invoiceRange("", "", today);
  assert.deepEqual([range.from, range.to, range.start, range.end], ["2026-12-01", "2026-12-07", "2026-12-01 00:00:00", "2026-12-07 23:59:59"]);
  assert.equal(invoiceRange("2026-12-10", "2026-12-01").ok, false);
  assert.equal(invoiceRange("2026-01-01", "2026-12-31").error, "range_too_long");
  assert.equal(invoiceRange("2026-02-30", "2026-03-05").ok, false);
  assert.equal(invoiceRange("2026-11-01", "2026-11-30").ok, true);
});

test("filtro de situação aceita só 1 a 11", () => {
  assert.equal(invoiceSituationFilter("5"), "5");
  assert.equal(invoiceSituationFilter("12"), "");
  assert.equal(invoiceSituationFilter("x"), "");
  assert.equal(invoiceSituationFilter(""), "");
});

test("nota completa: junta a lista e o detalhe do Bling", () => {
  const shaped = shapeInvoice(row(), { valorNota: 3995, serie: 1 }, { order_number: "DC117" });
  assert.equal(shaped.number, "000517");
  assert.equal(shaped.series, "1");
  assert.equal(shaped.value, 3995);
  assert.equal(shaped.status_label, "Emitida (DANFE)");
  assert.equal(shaped.group, "issued");
  assert.equal(shaped.access_key, KEY);
  assert.equal(shaped.document, "97324271000134");
  assert.equal(shaped.city, "Cuiabá");
  assert.equal(shaped.order_number, "DC117");
});

test("nota pendente: sem chave nem valor, sem inventar", () => {
  const shaped = shapeInvoice(row({ situacao: 1, chaveAcesso: "" }), null, null);
  assert.equal(shaped.access_key, null);
  assert.equal(shaped.value, null);
  assert.equal(shaped.group, "pending");
  assert.equal(shaped.order_number, null);
  assert.equal(shapeInvoice(row({ chaveAcesso: "123" })).access_key, null);
});

test("totais contam só valor das emitidas", () => {
  const list = [
    shapeInvoice(row(), { valorNota: 100.1 }), shapeInvoice(row({ id: 2, situacao: 5 }), { valorNota: 50.2 }),
    shapeInvoice(row({ id: 3, situacao: 1, chaveAcesso: "" })), shapeInvoice(row({ id: 4, situacao: 4 }), { valorNota: 999 }),
    shapeInvoice(row({ id: 5, situacao: 2 })),
  ];
  const sum = summarizeInvoices(list);
  assert.deepEqual(sum, { total: 5, issued: 2, pending: 1, problem: 1, canceled: 1, issued_value: 150.3 });
  assert.deepEqual(summarize(list), sum);
});

test("tela: período do mês, máscaras e busca", () => {
  assert.deepEqual(monthRange("2026-02"), { from: "2026-02-01", to: "2026-02-28" });
  assert.equal(monthRange("2026-13"), null);
  assert.equal(formatDocument("97324271000134"), "97.324.271/0001-34");
  assert.equal(formatDocument("46416653893"), "464.166.538-93");
  assert.equal(formatIssued("2026-12-07 15:01:46"), "07/12 15:01");
  assert.equal(formatIssued("0000-00-00 00:00:00"), "");
  assert.equal(formatAccessKey(KEY).split(" ").length, 11);
  assert.equal(formatAccessKey("123"), "");
  const list = [shapeInvoice(row(), { valorNota: 1 }, { order_number: "DC117" }), shapeInvoice(row({ id: 2, numero: "000515", situacao: 1, chaveAcesso: "", contato: { nome: "Tamires Carolina", numeroDocumento: "46416653893" } }))];
  assert.equal(filterInvoices(list, { query: "fundacao" }).length, 1);
  assert.equal(filterInvoices(list, { query: "97.324.271/0001-34" }).length, 1);
  assert.equal(filterInvoices(list, { query: "515" }).length, 1);
  assert.equal(filterInvoices(list, { query: "DC117" }).length, 1);
  assert.equal(filterInvoices(list, { filter: "pending" }).length, 1);
  assert.equal(filterInvoices(list, { filter: "problem" }).length, 0);
  assert.equal(mergeInvoices(list, [list[0], { id: 9 }]).length, 3);
});

test("só leitura: o hub não escreve no Bling e a migração é só cache", () => {
  const hub = read("../supabase/functions/admin-service-intelligence-v1/index.ts");
  const start = hub.indexOf("async function blingHubFiscalInvoicesList");
  const end = hub.indexOf("async function blingHubVitrineDanfePdf");
  const body = hub.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(body, /blingHubPostOnce|method:\s*"(POST|PUT|PATCH|DELETE)"/);
  assert.match(body, /fiscal_invoices_cache_v1/);
  assert.match(hub, /subaction==="fiscal_invoices_list"/);
  assert.match(hub, /subaction==="fiscal_invoice_pdf"/);
  const migration = read("../supabase/migrations/20261207170000_fiscal_invoices_cache_v1.sql");
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on public\.fiscal_invoices_cache_v1 from public, anon, authenticated/);
  const site = read("../supabase/functions/site-admin-v1/index.ts");
  assert.match(site, /action === "fiscal_invoices"\) result = await fiscalInvoicesList/);
  assert.equal(PAGE_SIZE, 40);
});

test("Admin: aba, painel e carga ligados", () => {
  const html = read("../site/admin/index.html");
  assert.match(html, /data-view="invoices"/);
  assert.match(html, /data-panel="invoices"/);
  assert.match(html, /invoices-admin\.js/);
  const admin = read("../site/admin/admin.js");
  assert.match(admin, /name === "invoices"\) window\.DonaInvoicesAdmin\?\.load\(\)/);
});

test("entrada x saída: só 0 vira entrada; abas e filtros acompanham", () => {
  assert.equal(invoiceType("0"), "0");
  assert.equal(invoiceType(0), "0");
  assert.equal(invoiceType("1"), "1");
  assert.equal(invoiceType(""), "1");
  assert.equal(invoiceType("abc"), "1");
  assert.equal(filtersFor("0").find((f) => f.key === "issued").label, "Registradas");
  assert.equal(filtersFor("1").find((f) => f.key === "issued").label, "Emitidas");
  assert.match(read("../supabase/functions/admin-service-intelligence-v1/index.ts"), /const tipo=invoiceType\(body\?\.tipo\)/);
  assert.match(read("../site/admin/index.html"), /data-invoices-type="0"/);
});
