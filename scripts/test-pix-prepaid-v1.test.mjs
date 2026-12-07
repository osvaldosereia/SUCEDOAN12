import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decidePrepaid, receiverMatches, parseReceiptDate, prepaidMode, prepaidNote } from "../supabase/functions/_shared/pix-prepaid-v1.mjs";

const fn = readFileSync(new URL("../supabase/functions/whatsapp-pix-receipt-v1/index.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/20261207150000_pix_prepaid_v1.sql", import.meta.url), "utf8");
const NOW = new Date("2026-12-07T15:00:00Z");
const receipt = (extra = {}) => ({ is_pix_receipt: true, legible: true, is_scheduled: false, amount_cents: 62000, receiver_name: "OSVALDO SEREIA JUNIOR", paid_at: "07/12/2026 11:20", transaction_id: "E123", ...extra });
const order = (extra = {}) => ({ id: "o1", order_number: "DC114", total: 620, status: "ready", delivered_at: null, cancelled_at: null, delivery_paid_ahead: false, ...extra });

test("recebedor precisa conter o nome da loja (sem acento e sem diferença de maiúscula)", () => {
  assert.equal(receiverMatches("Osvaldo Sereia Jr", "sereia"), true);
  assert.equal(receiverMatches("JOSÉ DA SILVA", "sereia"), false);
  assert.equal(receiverMatches("João Séreia", "sereia, dona antonia"), true);
  assert.equal(receiverMatches("Osvaldo Sereia", ""), false);
  assert.equal(receiverMatches(null, "sereia"), false);
});

test("data do comprovante: formato brasileiro e ISO; texto solto vira null", () => {
  assert.ok(parseReceiptDate("07/12/2026 11:20") instanceof Date);
  assert.ok(parseReceiptDate("2026-12-07T11:20:00Z") instanceof Date);
  assert.equal(parseReceiptDate("hoje cedo"), null);
});

test("valor igual a UM pedido pronto: marca como pago", () => {
  const result = decidePrepaid({ receipt: receipt(), orders: [order()], hints: "sereia", now: NOW });
  assert.equal(result.action, "apply");
  assert.equal(result.order.order_number, "DC114");
});

test("pedido ainda em separação: espera ficar pronto", () => {
  const result = decidePrepaid({ receipt: receipt(), orders: [order({ status: "storefront_received" })], hints: "sereia", now: NOW });
  assert.equal(result.action, "wait");
});

test("não marca quando falta certeza", () => {
  const base = { hints: "sereia", now: NOW };
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ receiver_name: "Maria" }), orders: [order()] }).reason, "receiver_mismatch");
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ is_scheduled: true }), orders: [order()] }).reason, "scheduled");
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ legible: false }), orders: [order()] }).reason, "illegible");
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ amount_cents: null }), orders: [order()] }).reason, "no_amount");
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ paid_at: "01/12/2026 10:00" }), orders: [order()] }).reason, "old_receipt");
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ amount_cents: 61000 }), orders: [order()] }).reason, "no_open_order_with_this_amount");
  assert.equal(decidePrepaid({ ...base, receipt: receipt(), orders: [order(), order({ id: "o2", order_number: "DC115" })] }).reason, "more_than_one_order_with_this_amount");
  assert.equal(decidePrepaid({ ...base, receipt: receipt({ is_pix_receipt: false }), orders: [order()] }).reason, "not_receipt");
});

test("pedido entregue, cancelado ou já pago não é marcado de novo", () => {
  const base = { receipt: receipt(), hints: "sereia", now: NOW };
  for (const extra of [{ status: "delivered" }, { status: "cancelled" }, { delivered_at: "2026-12-07T12:00:00Z" }, { delivery_paid_ahead: true }]) {
    assert.equal(decidePrepaid({ ...base, orders: [order(extra)] }).action, "none");
  }
});

test("modo desligado por padrão e texto do aviso", () => {
  assert.equal(prepaidMode(undefined), "off");
  assert.equal(prepaidMode("ON"), "on");
  assert.match(prepaidNote({ outcome: "applied", order: { order_number: "DC114" }, amountCents: 62000 }), /DC114.*PAGO.*R\$\s?620,00/);
  assert.match(prepaidNote({ outcome: "none", reason: "receiver_mismatch" }), /recebedor/);
});

test("função e migração: só age com a chave ligada, uma vez por comprovante, e nasce desligada", () => {
  assert.match(migration, /mode text not null default 'off'/);
  assert.match(migration, /unique index if not exists pix_prepaid_events_v1_tx_idx/i);
  assert.match(migration, /message_id uuid not null unique/);
  assert.match(fn, /if \(settings\.mode !== "on"/);
  assert.match(fn, /ops3_mark_delivery_prepaid_v1/);
  assert.match(fn, /23505/);
});
