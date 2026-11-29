import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/admin/baskets-admin.js", import.meta.url), "utf8");
const start = source.indexOf("  function optionIsIncluded(");
const end = source.indexOf("  function sortOptions(", start);
assert.ok(start >= 0 && end > start);
const context = { Number, String, Object, Array };
runInNewContext(
  "function optionProduct(option) { return option.product || {}; }\n" + source.slice(start, end) +
  "\nglobalThis.sortTypeOptions = sortTypeOptions;", context);

const opt = (id, name, quantities) => ({ product_id: id, product: { name }, quantities });

test("incluídos em alguma cesta vêm primeiro e todos em ordem alfabética", () => {
  const type = { options: [
    opt("1", "Zebra", { grande: 0 }),
    opt("2", "Água sanitária", { grande: 0 }),
    opt("3", "Óleo", { grande: 1, media: 0 }),
    opt("4", "Arroz", { media: 2 }),
    opt("5", "arroz parboilizado", {}),
  ] };
  assert.equal(context.sortTypeOptions(type), true);
  assert.deepEqual(type.options.map((o) => o.product.name), ["Arroz", "Óleo", "Água sanitária", "arroz parboilizado", "Zebra"]);
});

test("ordem repetida não conta como mudança e empate mantém a ordem atual", () => {
  const type = { options: [opt("a", "Sal", {}), opt("b", "Sal", {})] };
  assert.equal(context.sortTypeOptions(type), false);
  assert.deepEqual(type.options.map((o) => o.product_id), ["a", "b"]);
});

test("os botões de ordenar existem no Admin e a ordem manual continua possível", () => {
  const html = readFileSync(new URL("../site/admin/index.html", import.meta.url), "utf8");
  assert.match(html, /id="sort-basket-options"/);
  assert.match(source, /data-sort-options=/);
  assert.match(source, /function reorderOption\(/);
  assert.match(source, /data-move-option="-1"/);
});
