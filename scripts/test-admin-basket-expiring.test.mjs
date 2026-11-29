import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/admin/baskets-admin.js", import.meta.url), "utf8");
const start = source.indexOf("  const EXPIRING_SOON_DAYS");
const end = source.indexOf("  function brDate(", start);
assert.ok(start >= 0 && end > start);

function load(types) {
  const context = {
    state: { types },
    productCache: new Map(),
    canSelectAsBasketDefault: (product) => product.is_active !== false && product.basket_stock_reason !== "expired",
    Number, String, Date, Math,
  };
  runInNewContext(source.slice(start, end) + "\nglobalThis.expiring = basketExpiringSoon;", context);
  return context.expiring;
}

const option = (name, validity, quantities, extra = {}) => ({ product_id: name, product: { name, validity_date: validity, ...extra }, quantities });
const NOW = new Date(2026, 10, 29, 12, 0, 0);

test("lista produtos da cesta que vencem em até 7 dias, do mais próximo ao mais distante", () => {
  const expiring = load([{ options: [
    option("Leite", "2026-12-06", { grande: 2 }),
    option("Café", "2026-12-01", { grande: 1 }),
    option("Arroz", "2026-12-07", { grande: 1 }),
    option("Feijão", "2027-01-30", { grande: 1 }),
  ] }]);
  const names = Array.from(expiring("grande", NOW), (item) => item.name);
  assert.deepEqual(names, ["Café", "Leite"]);
});

test("ignora quantidade zero, já vencidos e produtos que não são da cesta", () => {
  const expiring = load([{ options: [
    option("Sem quantidade", "2026-12-02", { grande: 0 }),
    option("Outra cesta", "2026-12-02", { media: 1 }),
    option("Vencido", "2026-11-20", { grande: 1 }, { basket_stock_reason: "expired" }),
    option("Vence hoje", "2026-11-29", { grande: 1 }),
  ] }]);
  const names = Array.from(expiring("grande", NOW), (item) => item.name);
  assert.deepEqual(names, ["Vence hoje"]);
});

test("o aviso aparece junto do aviso de preço no Admin", () => {
  assert.match(source, /basket-expiring-soon/);
  assert.match(source, /Atenção: vencem em até/);
});
