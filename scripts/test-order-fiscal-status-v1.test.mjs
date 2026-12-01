import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fiscalReasonText, orderFiscalStatus } from "../supabase/functions/_shared/order-fiscal-status-v1.mjs";

test("no separation record means no fiscal badge", () => {
  assert.equal(orderFiscalStatus(null), null);
});

test("authorized invoices are shown as ok", () => {
  assert.equal(orderFiscalStatus({ bling_verified: true, fiscal_auto_authorized: true, fiscal_auto_stage: "authorized" }).state, "ok");
});

test("orders that never reached Bling explain why", () => {
  const status = orderFiscalStatus({ bling_verified: false, bling_verify_error: "transition_has_actions" });
  assert.equal(status.state, "attention");
  assert.equal(status.label, "Não enviado ao Bling");
  assert.match(status.detail, /Em aberto/);
  assert.match(orderFiscalStatus({ bling_verified: false, bling_verify_error: "oauth_http_400:[object Object]" }).detail, /Reautorize/);
});

test("a later success wins over an old Bling error", () => {
  const status = orderFiscalStatus({ bling_verified: true, bling_verify_error: "order_not_write_eligible", fiscal_auto_stage: "processing" });
  assert.equal(status.state, "pending");
});

test("fiscal blocks after Bling are attention items with a reason", () => {
  const status = orderFiscalStatus({ bling_verified: true, fiscal_auto_attempted: false, fiscal_auto_stage: "review_required", fiscal_auto_error: "fiscal_dispatch_not_eligible" });
  assert.equal(status.state, "attention");
  assert.match(status.detail, /pré-checagem fiscal/);
  assert.equal(orderFiscalStatus({ bling_verified: true, fiscal_auto_stage: "paused", fiscal_auto_skipped: true, fiscal_auto_error: "fiscal_invoice_sending_disabled" }).label, "NF-e não emitida");
});

test("unknown codes are shown as technical reasons", () => {
  assert.equal(fiscalReasonText("weird_code"), "Motivo técnico: weird_code");
  assert.equal(fiscalReasonText(""), "");
});

test("orders list and cards carry the fiscal status", () => {
  const edge = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
  const admin = readFileSync(new URL("../site/admin/orders-admin.js", import.meta.url), "utf8");
  assert.match(edge, /attachOrderFiscalStatus\(await attachOrderWhatsappNotices/);
  assert.match(admin, /orderFiscalMarkup\(order\) \+/);
});
