import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mayBeCancelRequest, normalizeCancelRead, pickOrder, decideCancel, cancelMode, cancelAlertText, AUTO_MIN_CONFIDENCE } from "../supabase/functions/_shared/cancel-intent-v1.mjs";

const fn = readFileSync(new URL("../supabase/functions/whatsapp-cancel-intent-v1/index.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/20261207160000_cancel_intent_v1.sql", import.meta.url), "utf8");
const read = (extra = {}) => normalizeCancelRead({ asks_to_cancel: true, is_question: false, confidence: 0.95, order_code: null, reason: "pede cancelar", ...extra });
const order = (extra = {}) => ({ id: "o1", order_number: "DC114", total: 620, status: "storefront_received", delivered_at: null, cancelled_at: null, ...extra });

test("filtro de palavras pega frases reais de cancelamento e ignora o resto", () => {
  for (const text of ["Pode cancelar esse então por favor", "Oi quero cancelar", "Gostaria de fazer o cancelamento", "Cancelar", "Pode cancelar", "Desisti, não quero mais", "não vou querer mais a cesta"]) {
    assert.equal(mayBeCancelRequest(text), true, text);
  }
  for (const text of ["Bom dia, tudo bem?", "Quero a cesta grande", "Qual o valor da entrega?", "ok", "Pode entregar amanhã"]) {
    assert.equal(mayBeCancelRequest(text), false, text);
  }
  assert.equal(mayBeCancelRequest("x".repeat(700) + " cancelar"), false);
});

test("leitura da IA é normalizada e sem inventar", () => {
  const value = normalizeCancelRead({ asks_to_cancel: "sim", confidence: 7, order_code: " DC-114! ", reason: "ok\n" });
  assert.equal(value.asks_to_cancel, false);
  assert.equal(value.confidence, 1);
  assert.equal(value.order_code, "DC114");
});

test("escolhe o pedido pelo código citado ou pelo único em aberto", () => {
  const orders = [order(), order({ id: "o2", order_number: "DC120" }), order({ id: "o3", order_number: "DC090", status: "delivered", delivered_at: "2026-12-01" })];
  assert.equal(pickOrder({ orders, orderCode: "DC114" }).order.id, "o1");
  assert.equal(pickOrder({ orders, orderCode: "120" }).order.id, "o2");
  assert.equal(pickOrder({ orders, orderCode: null }).how, "ambiguous");
  assert.equal(pickOrder({ orders: [order()], orderCode: null }).how, "only_open");
  assert.equal(pickOrder({ orders: [order({ status: "cancelled" })], orderCode: null }).how, "none");
});

test("modo desligado não faz nada; só pedido claro conta", () => {
  assert.equal(cancelMode(undefined), "off");
  assert.equal(cancelMode("AUTO"), "auto");
  assert.equal(decideCancel({ mode: "off", read: read(), orders: [order()] }).action, "none");
  assert.equal(decideCancel({ mode: "auto", read: read({ is_question: true }), orders: [order()] }).action, "none");
  assert.equal(decideCancel({ mode: "auto", read: read({ asks_to_cancel: false }), orders: [order()] }).action, "none");
});

test("modo alert só avisa; auto cancela apenas pedido ainda não separado e com confiança alta", () => {
  assert.equal(decideCancel({ mode: "alert", read: read(), orders: [order()] }).action, "alert");
  assert.equal(decideCancel({ mode: "auto", read: read(), orders: [order()] }).action, "cancel");
  assert.equal(decideCancel({ mode: "auto", read: read({ confidence: AUTO_MIN_CONFIDENCE - 0.1 }), orders: [order()] }).reason, "low_confidence");
});

test("pedido separado ou em rota nunca é cancelado sozinho: alerta urgente", () => {
  for (const status of ["ready", "out_for_delivery", "separating", "separated"]) {
    const decision = decideCancel({ mode: "auto", read: read(), orders: [order({ status })] });
    assert.equal(decision.action, "alert", status);
    assert.equal(decision.urgency, "urgent", status);
    assert.equal(decision.reason, "already_separated", status);
  }
});

test("dois pedidos em aberto sem código: avisa em vez de adivinhar", () => {
  const decision = decideCancel({ mode: "auto", read: read(), orders: [order(), order({ id: "o2", order_number: "DC120" })] });
  assert.equal(decision.action, "alert");
  assert.equal(decision.reason, "more_than_one_open_order");
});

test("textos do aviso citam o pedido e a mensagem do cliente", () => {
  const cancelled = cancelAlertText({ outcome: "cancelled", order: order(), customerText: "Pode cancelar" });
  assert.match(cancelled.title, /DC114 cancelado/);
  const urgent = cancelAlertText({ outcome: "alert", order: order({ status: "ready" }), customerText: "Pode cancelar", reason: "already_separated" });
  assert.match(urgent.title, /DC114/);
  assert.match(urgent.body, /já foi separado/);
  assert.ok(urgent.body.length <= 600);
});

test("função e migração: nasce desligada, só texto, uma ação por mensagem, usa o cancelamento do banco", () => {
  assert.match(migration, /mode text not null default 'off'/);
  assert.match(migration, /message_id uuid primary key/);
  assert.match(fn, /eq\("message_type", "text"\)/);
  assert.match(fn, /ops2_admin_cancel_site_order_v1/);
  assert.match(fn, /if \(mode === "off"\)/);
  assert.match(fn, /onConflict: "message_id"/);
});
