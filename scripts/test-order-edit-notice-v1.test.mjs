import test from "node:test";
import assert from "node:assert/strict";
import { diffOrderEdit, changesText, hasVisibleChange, buildOrderEditComponents, buildOrderEditedTemplate, orderEditTemplateName } from "../supabase/functions/_shared/order-edit-notice-v1.mjs";

const item = (product_id, name, quantity) => ({ product_id, name, quantity });

test("DC089: retirou dois itens e o total caiu", () => {
  const before = { total: 211.56, items: [item("a", "Arroz 5 kg", 1), item("p", "Patê de Atum 170 g", 1), item("x", "Páprica 25 g", 1)] };
  const after = { total: 199.77, items: [item("a", "Arroz 5 kg", 1)] };
  const d = diffOrderEdit(before, after);
  assert.deepEqual(d.removed.map((r) => r.name), ["Patê de Atum 170 g", "Páprica 25 g"]);
  assert.equal(d.added.length, 0);
  assert.equal(d.old_total, 211.56);
  assert.equal(d.new_total, 199.77);
  assert.equal(changesText(d), "Retirado: 1x Patê de Atum 170 g, 1x Páprica 25 g");
});

test("adicionou e mudou quantidade", () => {
  const d = diffOrderEdit(
    { total: 10, items: [item("a", "Arroz", 1), item("b", "Feijão", 1)] },
    { total: 30, items: [item("a", "Arroz", 3), item("b", "Feijão", 1), item("c", "Café", 2)] });
  assert.deepEqual(d.added, [{ name: "Café", quantity: 2 }]);
  assert.deepEqual(d.changed, [{ name: "Arroz", from: 1, to: 3 }]);
  assert.equal(changesText(d), "Adicionado: 2x Café • Quantidade alterada: Arroz (de 1 para 3)");
});

test("sem mudança visível", () => {
  const s = { total: 5, items: [item("a", "Arroz", 1)] };
  assert.equal(hasVisibleChange(diffOrderEdit(s, s)), false);
  assert.equal(hasVisibleChange(diffOrderEdit(s, { ...s, total: 6 })), true);
});

test("texto longo é cortado sem quebra de linha", () => {
  const items = Array.from({ length: 60 }, (_, i) => item("p" + i, "Produto numero " + i + " com nome comprido", 1));
  const text = changesText(diffOrderEdit({ total: 100, items }, { total: 1, items: [] }), 300);
  assert.ok(text.length <= 340, String(text.length));
  assert.ok(!/[\n\t]/.test(text));
  assert.match(text, /mais \d+ item\(ns\)/);
});

test("modelo e componentes", () => {
  assert.equal(orderEditTemplateName("0975"), "pedidoalterado0975v1");
  assert.throws(() => orderEditTemplateName("9999"));
  const t = buildOrderEditedTemplate("1018");
  assert.equal(t.category, "UTILITY");
  const comps = buildOrderEditComponents(["AB123", "Retirado: 1x A", "R$ 10,00", "R$ 9,00"], "0123456789abcdef", t.components);
  assert.equal(comps[0].parameters.length, 4);
  assert.equal(comps[1].parameters[0].text, "0123456789abcdef");
  assert.equal(buildOrderEditComponents(["a", "b", "c"], "0123456789abcdef", t.components), null);
  assert.equal(buildOrderEditComponents(["a", "b", "c", "d"], "curto", t.components), null);
  assert.equal(buildOrderEditComponents(["a", "b", "c", "d"], "0123456789abcdef", [{ type: "BODY", text: "{{1}}" }]), null);
});

import { readFileSync } from "node:fs";
test("contrato: checkout chama o aviso só nas edições e a função/migração concordam", () => {
  const store = readFileSync("supabase/functions/storefront-v2/index.ts", "utf8");
  assert.match(store, /if\(orderId&&ph&&editOrderId\)kickWhatsappOrderEditNotice\(orderId,Number\(created\.data\?\.edit_version\|\|0\)\)/);
  assert.match(store, /\/functions\/v1\/order-edit-notify-v1/);
  const fn = readFileSync("supabase/functions/order-edit-notify-v1/index.ts", "utf8");
  const mig = readFileSync("supabase/migrations/20261204210000_order_edit_notices_v1.sql", "utf8");
  assert.match(fn, /order_edit_customer_notices_v1/);
  assert.match(mig, /unique \(order_id, edit_version\)/);
  assert.match(mig, /order-edit-notice-sweep-v1/);
  assert.match(fn, /keysMatch\(req\.headers\.get\("x-alert-key"\)/);
  assert.match(readFileSync("supabase/config.toml", "utf8"), /\[functions\.order-edit-notify-v1\]\nverify_jwt = false/);
});
