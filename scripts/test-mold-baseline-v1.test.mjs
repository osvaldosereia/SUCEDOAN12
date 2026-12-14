import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { baselineRows } from "../supabase/functions/_shared/mold-baseline-v1.mjs";

const U1 = "11111111-1111-4111-8111-111111111111", U2 = "22222222-2222-4222-8222-222222222222", U3 = "33333333-3333-4333-8333-333333333333";
const uid = (v) => (/^[0-9a-f-]{36}$/i.test(String(v || "")) ? String(v) : "");
const stocks = (m) => (id) => m[id] ?? 0;

test("padrão com estoque: mantém o padrão", () => {
  const linked = [{ product_id: U1, metadata: { base_quantity: 2, substitute_product_id: U2 } }, { product_id: U2, metadata: { base_quantity: 0 } }];
  assert.deepEqual(baselineRows({ quantity: 2 }, linked, stocks({ [U1]: 5, [U2]: 9 }), uid), [{ product_id: U1, requested: 2 }]);
});

test("padrão sem estoque suficiente: entra o substituto do Admin (caso Creme Dental)", () => {
  const linked = [{ product_id: U1, metadata: { base_quantity: 2, substitute_product_id: U2 } }, { product_id: U2, metadata: { base_quantity: 0 } }];
  assert.deepEqual(baselineRows({ quantity: 2 }, linked, stocks({ [U1]: 1, [U2]: 198 }), uid), [{ product_id: U2, requested: 2 }]);
});

test("substituto sem estoque ou não ligado à posição: fica o padrão (vira reposição manual)", () => {
  const linked = [{ product_id: U1, metadata: { base_quantity: 2, substitute_product_id: U2 } }, { product_id: U2, metadata: { base_quantity: 0 } }];
  assert.deepEqual(baselineRows({ quantity: 2 }, linked, stocks({ [U1]: 1, [U2]: 1 }), uid), [{ product_id: U1, requested: 2 }]);
  const solo = [{ product_id: U1, metadata: { base_quantity: 2, substitute_product_id: U3 } }];
  assert.deepEqual(baselineRows({ quantity: 2 }, solo, stocks({ [U1]: 0, [U3]: 50 }), uid), [{ product_id: U1, requested: 2 }]);
});

test("sem base_quantity: só a primeira opção leva a quantidade da posição; soma quando dois caem no mesmo produto", () => {
  const linked = [{ product_id: U1, metadata: {} }, { product_id: U2, metadata: {} }];
  assert.deepEqual(baselineRows({ quantity: 3 }, linked, stocks({ [U1]: 9 }), uid), [{ product_id: U1, requested: 3 }]);
  const both = [{ product_id: U1, metadata: { base_quantity: 1, substitute_product_id: U2 } }, { product_id: U2, metadata: { base_quantity: 1 } }];
  assert.deepEqual(baselineRows({ quantity: 1 }, both, stocks({ [U1]: 0, [U2]: 5 }), uid), [{ product_id: U2, requested: 2 }]);
});

test("o cartão da vitrine usa a mesma regra de troca da página da cesta", () => {
  const src = readFileSync("supabase/functions/storefront-v2/index.ts", "utf8");
  assert.match(src, /for\(const row of baselineRows\(position,linked,stockOf,uid\)\)/);
  // a página da cesta continua com a regra do substituto
  assert.match(src, /substitute_product_id/);
});
