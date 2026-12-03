import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sellableStock, lowStockThreshold, isLowStock, stockAlertComponents } from "../supabase/functions/_shared/basket-stock-alert-v1.mjs";
import { basketGridTypeVersion } from "../supabase/functions/_shared/basket-grid-merge-v1.mjs";

test("regra de estoque vendável segue a autoridade do estoque", () => {
  assert.equal(sellableStock({ is_active: true, stock_authority: "bling", loose_sellable_stock: 7 }, null, "2026-12-03"), 7);
  assert.equal(sellableStock({ is_active: false, stock_authority: "bling", loose_sellable_stock: 7 }, null, "2026-12-03"), 0);
  const site = { is_active: true, price: 5, sellable_stock: 9, validity_date: "2026-12-01" };
  assert.equal(sellableStock({ is_active: true, stock_authority: "supabase" }, site, "2026-12-03"), 0);
  assert.equal(sellableStock({ is_active: true, stock_authority: "supabase" }, { ...site, validity_date: null }, "2026-12-03"), 9);
});

test("no fim = menos de 5 cestas (mínimo 5 unidades)", () => {
  assert.equal(lowStockThreshold(1), 5);
  assert.equal(lowStockThreshold(3), 15);
  assert.equal(isLowStock(14, 3), true);
  assert.equal(isLowStock(15, 3), false);
  assert.equal(isLowStock(0, 1), true);
});

test("o aviso informa produto, estoque e substituto", () => {
  const [body] = stockAlertComponents({ productName: "Arroz 5kg", stock: 3.9, substituteName: "Arroz 2kg" });
  assert.deepEqual(body.parameters.map((p) => p.text), ["Arroz 5kg", "3", "Arroz 2kg"]);
});

test("o substituto entra na versão da sessão do Admin", () => {
  const base = { id: "t", name: "x", options: [{ product_id: "p1", quantities: { b: 1 }, metadata: {} }] };
  const withSub = { ...base, options: [{ product_id: "p1", quantities: { b: 1 }, metadata: { substitute_product_id: "p2" } }] };
  assert.notEqual(basketGridTypeVersion(base), basketGridTypeVersion(withSub));
});

test("função de alerta de estoque está ligada à chave interna e sem JWT", () => {
  const fn = readFileSync("supabase/functions/basket-stock-alert-v1/index.ts", "utf8");
  assert.match(fn, /keysMatch\(req\.headers\.get\('x-alert-key'\)/);
  assert.match(fn, /basket_stock_alert_claim_v1/);
  assert.match(readFileSync("supabase/config.toml", "utf8"), /\[functions\.basket-stock-alert-v1\]\s*verify_jwt = false/);
});
