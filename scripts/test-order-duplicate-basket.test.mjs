import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { remapBasketRow, compatibleProducts } from "../supabase/functions/_shared/order-duplicate-basket-v1.mjs";

const P = (name, reais, sellable_stock = 50) => ({ name, sellable_stock, effective_price_cents: Math.round(reais * 100) });
const products = new Map(Object.entries({
  bonini: P("ARROZ TIO BONINI 5KG", 21.9, 0), koblenz: P("Arroz 5 kg - Koblenz Tipo 1", 25.9), caibi: P("Arroz 5 kg - Caibi Tipo 1", 20.9),
  arroz1: P("Arroz 1 kg - Koblenz Tipo 1", 6.49),
  bucha: P("Bucha de Lavar Louça", 2), esponja: P("Esponja de Aço Assolan 45 g", 2), biscoito: P("Biscoito de Leite Bulnez 270g", 5),
  leite: P("Leite em Pó Integral Instantâneo Ninho 380 g", 20), estranho: P("Ameixa Seca Tozzi 70 g", 5, 0),
}));
const component = (position_id, product_id, quantity) => ({ position_id, product_id, quantity, options: [{ product_id, quantity }] });
const options = (...list) => list.map(([product_id, base = 0]) => ({ product_id, base }));
const positions = [
  { id: "n1", options: options(["koblenz"], ["arroz1"], ["caibi", 4]) },
  { id: "n2", options: options(["bucha", 1], ["esponja", 1]) },
  { id: "n3", options: options(["biscoito", 1]) },
];
const row = { id: "b", type: "basket_mold", qty: 2, pricing_model: "configured_base_delta_v1", components: [
  component("v1", "bonini", 4), component("v2", "bucha", 1), component("v3", "esponja", 1), component("v4", "leite", 2), component("v5", "estranho", 1),
] };

test("encaixa nas posições atuais, sem acrescentar produto", () => {
  const result = remapBasketRow(row, positions, products);
  assert.deepEqual(result.row.components.map((item) => item.position_id), ["n1", "n2", "n3"]);
  assert.deepEqual(result.row.components[1].options, [{ product_id: "bucha", quantity: 1 }, { product_id: "esponja", quantity: 1 }]);
  assert.deepEqual(result.row.components[2].options, [{ product_id: "biscoito", quantity: 0 }]);
});

test("indisponível é trocado pelo compatível padrão da cesta; o resto fica avulso", () => {
  const result = remapBasketRow(row, positions, products);
  assert.deepEqual(result.row.components[0].options, [{ product_id: "caibi", quantity: 4 }]);
  assert.deepEqual(result.swaps, [{ replaced: "ARROZ TIO BONINI 5KG", by: "Arroz 5 kg - Caibi Tipo 1", quantity: 8 }]);
  assert.deepEqual(result.loose, [{ id: "leite", qty: 4, type: "product" }, { id: "estranho", qty: 2, type: "product" }]);
});

test("a troca respeita o estoque que sobra", () => {
  const low = new Map(products).set("caibi", P("Arroz 5 kg - Caibi Tipo 1", 20.9, 9));
  assert.equal(remapBasketRow(row, positions, low, new Map([["caibi", 2]])).swaps[0].by, "Arroz 5 kg - Koblenz Tipo 1");
  assert.equal(remapBasketRow(row, positions, low, new Map([["caibi", 1]])).swaps[0].by, "Arroz 5 kg - Caibi Tipo 1");
});

test("compatibilidade: mesmo tipo, tamanho e preço parecidos", () => {
  const ok = (a, pa, b, pb) => compatibleProducts(P(a, pa), P(b, pb));
  assert.ok(ok("Óleo de Soja SOYA 900 ml", 7.59, "Óleo de Soja Liza 900 ml", 8.39));
  assert.ok(ok("Macarrão Instantâneo Galinha Caipira MARUCHAN 80g", 1.79, "Macarrão Instantâneo Galinha Caipira Apti 70 g", 1.79));
  assert.ok(ok("Molho de Tomate 240 g - Quero", 2.29, "Molho de Tomate 300 g Pomodoro - Tradicional", 2.09));
  assert.ok(ok("MIST BOLO APTI 400G BAUNILHA", 4.89, "Mistura para Bolo de Chocolate Apti 400 g", 5.29));
  assert.ok(ok("Creme Dental Menta Closeup 70 g", 3.49, "Creme Dental Menta Americana Closeup 70 g", 3.49));
  assert.ok(ok("Papel Higiênico Folha Simples Personal 4 rolos de 30 m", 6, "Papel Higiênico Soberano 4 x 30 m, 4 rolos", 6));
  assert.ok(!ok("Óleo de Soja SOYA 900 ml", 7.59, "Azeite de Oliva Extra Virgem Andorinha 500 ml", 40));
  assert.ok(!ok("Óleo de Soja SOYA 900 ml", 7.59, "Vinagre de Álcool Castelo 750 ml", 4.69));
  assert.ok(!ok("Molho de Tomate 240 g - Quero", 2.29, "Molho de Tomate 320 g Heinz - Tradicional", 14.9));
  assert.ok(!ok("Macarrão Espagueti Liane 500g", 4, "Macarrão Espaguete Integral Liane 500g", 5));
  assert.ok(!ok("ARROZ TIO BONINI 5KG", 21.9, "Arroz 1 kg - Koblenz Tipo 1", 6.49));
  assert.ok(!ok("Biscoito Água e Sal Liane 270g", 5, "Biscoito de Leite Liane 270 g", 5));
});

test("o Admin usa o encaixe, grava e mostra as trocas", () => {
  const source = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../site/admin/orders-admin.js", import.meta.url), "utf8");
  assert.match(source, /const \{ items, swaps \} = await adaptBasketsToCurrentMold\(multiplied\)/);
  assert.match(source, /replacements_done: swaps\.map/);
  assert.match(ui, /TROCADOS AUTOMATICAMENTE/);
});
