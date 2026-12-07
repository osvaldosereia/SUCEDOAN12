import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  invoiceMode, isInvoiceSendWindow, invoiceFilename, chooseChannel, invoiceCaption,
  invoiceTemplateComponents, mayInvoiceSend, TEMPLATE_BODY, INVOICE_TEMPLATE,
} from "../supabase/functions/_shared/invoice-whatsapp-v1.mjs";
import { sendTemplateViaMeta } from "../supabase/functions/_shared/whatsapp-meta-transport-v1.mjs";

const worker = readFileSync(new URL("../supabase/functions/invoice-whatsapp-v1/index.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/20261207120000_invoice_whatsapp_v1.sql", import.meta.url), "utf8");
const admin = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");

test("modo só liga com on ou test; sem valor fica desligado", () => {
  assert.equal(invoiceMode("on"), "on");
  assert.equal(invoiceMode(" TEST "), "test");
  assert.equal(invoiceMode(undefined), "off");
  assert.equal(invoiceMode("qualquer"), "off");
});

test("janela de envio é de 7h às 21h em Cuiabá", () => {
  assert.equal(isInvoiceSendWindow(new Date("2026-12-07T10:59:00Z")), false); // 6h59
  assert.equal(isInvoiceSendWindow(new Date("2026-12-07T11:00:00Z")), true);  // 7h
  assert.equal(isInvoiceSendWindow(new Date("2026-12-08T00:59:00Z")), true);  // 20h59
  assert.equal(isInvoiceSendWindow(new Date("2026-12-08T01:00:00Z")), false); // 21h
});

test("janela de 24h aberta manda documento; fechada ou quase vencendo usa o modelo", () => {
  const now = new Date("2026-12-07T15:00:00Z");
  assert.equal(chooseChannel({ windowExpiresAt: "2026-12-08T10:00:00Z", now }), "document");
  assert.equal(chooseChannel({ windowExpiresAt: "2026-12-07T14:00:00Z", now }), "template");
  assert.equal(chooseChannel({ windowExpiresAt: "2026-12-07T15:00:30Z", now }), "template");
  assert.equal(chooseChannel({ windowExpiresAt: null, now }), "template");
});

test("nome do arquivo e legenda são seguros", () => {
  assert.equal(invoiceFilename("000509", "DC114"), "NF-e-000509.pdf");
  assert.equal(invoiceFilename("../../x/ y", "DC1"), "NF-e-.xy.pdf");
  assert.doesNotMatch(invoiceFilename("a/b\\c", "DC1"), /[\\/]/);
  assert.match(invoiceFilename("", "DC114"), /^NF-e-DC114\.pdf$/);
  const caption = invoiceCaption({ name: "Maria da Silva", orderNumber: "DC114", invoiceNumber: "000509" });
  assert.match(caption, /Olá, Maria!/);
  assert.match(caption, /NF-e 000509/);
  assert.ok(caption.length < 1024);
});

test("componentes do modelo têm cabeçalho de documento e 3 variáveis no corpo", () => {
  const components = invoiceTemplateComponents({ name: "Ana", orderNumber: "DC114", invoiceNumber: "000509", mediaId: "123456789", filename: "NF-e-000509.pdf" });
  assert.equal(components[0].type, "header");
  assert.deepEqual(components[0].parameters[0], { type: "document", document: { id: "123456789", filename: "NF-e-000509.pdf" } });
  assert.deepEqual(components[1].parameters.map((p) => p.text), ["Ana", "000509", "DC114"]);
  assert.equal((TEMPLATE_BODY.match(/\{\{\d\}\}/g) || []).length, 3);
  assert.equal(INVOICE_TEMPLATE, "nota_fiscal_v1");
});

test("transporte da Meta aceita cabeçalho de documento e recusa nome de arquivo perigoso", async () => {
  let body;
  const fetchImpl = async (_url, options) => { body = JSON.parse(options.body); return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.1" }] }) }; };
  const base = { accessToken: "t", phoneNumberId: "123456789", toE164: "5565999999999", templateName: INVOICE_TEMPLATE, languageCode: "pt_BR", graphVersion: "v21.0", fetchImpl };
  const result = await sendTemplateViaMeta({ ...base, components: invoiceTemplateComponents({ name: "Ana", orderNumber: "DC1", invoiceNumber: "1", mediaId: "1234567890", filename: "NF-e-1.pdf" }) });
  assert.equal(result.ok, true);
  assert.equal(body.template.components[0].parameters[0].document.id, "1234567890");
  await assert.rejects(() => sendTemplateViaMeta({ ...base, components: [{ type: "header", parameters: [{ type: "document", document: { id: "1234567890", filename: "../x.pdf" } }] }] }));
  await assert.rejects(() => sendTemplateViaMeta({ ...base, components: [{ type: "header", parameters: [{ type: "image", image: { id: "1234567890" } }] }] }));
});

test("modo teste só envia para números liberados", () => {
  assert.equal(mayInvoiceSend({ mode: "on", phone: "5565999999999", testNumbers: "" }), true);
  assert.equal(mayInvoiceSend({ mode: "off", phone: "5565999999999", testNumbers: "5565999999999" }), false);
  assert.equal(mayInvoiceSend({ mode: "test", phone: "+55 65 99999-9999", testNumbers: "5565999999999" }), true);
  assert.equal(mayInvoiceSend({ mode: "test", phone: "5565888888888", testNumbers: "5565999999999" }), false);
});

test("migração nasce desligada, não duplica envio e só olha notas autorizadas recentes", () => {
  assert.match(migration, /mode text not null default 'off'/);
  assert.match(migration, /unique \(order_id, invoice_number\)/);
  assert.match(migration, /dispatch_fiscal_status = 'authorized'/);
  assert.match(migration, /interval '48 hours'/);
  assert.match(migration, /revoke all on public\.invoice_whatsapp_settings_v1, public\.invoice_whatsapp_events_v1 from public, anon, authenticated/);
});

test("worker exige a chave interna, respeita a chave geral e não repete envio incerto", () => {
  assert.match(worker, /keysMatch\(req\.headers\.get\('x-ana-followup-key'\)/);
  assert.match(worker, /if \(mode === 'off'\) return json\(\{ ok: true, skipped: 'off' \}\)/);
  assert.match(worker, /uncertain \? 'sending' : 'failed'/);
  assert.match(worker, /\.eq\('status', 'pending'\)\.select\('id'\)\.maybeSingle\(\)/);
  assert.match(worker, /subaction: 'fiscal_document_pdf'/);
  assert.match(worker, /modelo_nota_fiscal_nao_aprovado/);
});

test("Admin: reenvio só com nota autorizada e com a chave geral ligada", () => {
  assert.match(admin, /action === "order_invoice_whatsapp"/);
  assert.match(admin, /dispatch_fiscal_status !== "authorized"/);
  assert.match(admin, /O envio da nota pelo WhatsApp está desligado/);
});

test("tarefas manuais dos Alertas: chaves únicas e todas com passos", async () => {
  const { ADMIN_TASKS } = await import("../supabase/functions/_shared/admin-tasks-v1.mjs");
  const keys = ADMIN_TASKS.map((task) => task.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of ["run_pending_migrations", "invoice_whatsapp_enable", "fix_ncm_and_pending_invoice", "fix_product_gtins", "ana_offers_decision"]) assert.ok(keys.includes(key), key);
  for (const task of ADMIN_TASKS) {
    assert.ok(task.title && task.why && Array.isArray(task.steps) && task.steps.length >= 2, task.key);
    assert.ok(task.title.length <= 160 && task.why.length <= 600, task.key + " tamanho");
  }
});
