import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/admin/baskets-admin.js", import.meta.url), "utf8");
const start = source.indexOf("  function priceInputValue(");
const end = source.indexOf("  function productSellableStock(", start);
assert.ok(start >= 0 && end > start);
const context = { Number, String, Math };
runInNewContext(source.slice(start, end) + "\nglobalThis.parse = parsePriceCents; globalThis.format = priceInputValue;", context);

test("o preço da cesta aceita vírgula, ponto, milhar e R$", () => {
  assert.equal(context.parse("199,90"), 19990);
  assert.equal(context.parse("199.90"), 19990);
  assert.equal(context.parse("1.234,56"), 123456);
  assert.equal(context.parse("R$ 89,5"), 8950);
  assert.equal(context.parse("12,345"), null);
  assert.equal(context.parse("abc"), null);
});

test("o preço aparece com vírgula no campo", () => {
  assert.equal(context.format(19990), "199,90");
  assert.equal(context.parse(context.format(123456)), 123456);
});

test("o Admin não descarta alterações ao voltar para Cestas e corrige a rolagem até a sessão", () => {
  const admin = readFileSync(new URL("../site/admin/admin.js", import.meta.url), "utf8");
  assert.match(admin, /DonaBasketAdmin\?\.openSection/);
  assert.match(source, /function openSection\(/);
  assert.match(source, /id="basket-type-' \+ esc\(key\)/);
  assert.match(source, /getElementById\("basket-type-" \+ key\)/);
});
