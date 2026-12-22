import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { remapBasketRow } from "../supabase/functions/_shared/order-duplicate-basket-v1.mjs";

const component = (position_id, product_id, quantity) => ({ position_id, product_id, quantity, options: [{ product_id, quantity }] });
const row = { id: "b", type: "basket_mold", qty: 2, pricing_model: "configured_base_delta_v1", components: [
  component("velha-1", "arroz", 4), component("velha-2", "bucha", 1), component("velha-3", "esponja", 1), component("velha-4", "leite", 2),
] };
const positions = [
  { id: "nova-1", options: ["outro", "arroz"] },
  { id: "nova-2", options: ["bucha", "esponja"] },
  { id: "nova-3", options: ["biscoito"] },
];

test("grade salva de novo: produtos vão para as posições atuais", () => {
  const result = remapBasketRow(row, positions);
  assert.deepEqual(result.row.components.map((item) => item.position_id), ["nova-1", "nova-2", "nova-3"]);
  assert.deepEqual(result.row.components[0].options, [{ product_id: "arroz", quantity: 4 }]);
  assert.deepEqual(result.row.components[1].options, [{ product_id: "bucha", quantity: 1 }, { product_id: "esponja", quantity: 1 }]);
  assert.equal(result.row.pricing_model, "configured_base_delta_v1");
});

test("posição nova não acrescenta produto e o que saiu da cesta vira avulso", () => {
  const result = remapBasketRow(row, positions);
  assert.deepEqual(result.row.components[2].options, [{ product_id: "biscoito", quantity: 0 }]);
  assert.deepEqual(result.loose, [{ id: "leite", qty: 4, type: "product" }]);
});

test("cesta que não mudou passa igual", () => {
  const same = [{ id: "velha-1", options: ["arroz"] }, { id: "velha-2", options: ["bucha"] }, { id: "velha-3", options: ["esponja"] }, { id: "velha-4", options: ["leite"] }];
  assert.equal(remapBasketRow(row, same).row, row);
});

test("duplicar pedido usa o encaixe", () => {
  const source = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
  assert.match(source, /const items = await adaptBasketsToCurrentMold\(multiplied\)/);
});
