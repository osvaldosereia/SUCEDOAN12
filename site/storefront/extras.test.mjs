import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

for (const module of ["extras.js", "experimento-extras.js"]) {
test(module + " binds extra-product controls once", async () => {
  const source = await readFile(new URL("./" + module, import.meta.url), "utf8");
  const window = {};
  const document = { activeElement: null };
  runInNewContext(source, { window, document, Map, Set, Number, String, Math, Array });
  const product = { id: "product-1", name: "Extra", price_cents: 100, stock_quantity: 8 };
  const data = { extraSelections: new Map(), extraCategories: [{ key: "extras", products: [product] }] };
  const output = { textContent: "0" };
  const card = {
    dataset: { extraProduct: "product-1" },
    classList: { toggle() {} },
    contains() { return false; },
    querySelector(selector) {
      if (selector.includes("data-extra-quantity")) return output;
      if (selector.includes('data-delta="-1"')) return { disabled: true };
      if (selector.includes('data-delta="1"')) return { disabled: false };
      return null;
    },
  };
  const content = { querySelectorAll() { return [card]; } };
  const detailTotal = { textContent: "" };
  const productButton = {
    dataset: { extraAdjust: "product-1", delta: "1" },
    handlers: [],
    addEventListener(type, handler) { this.handlers.push({ type, handler }); },
  };
  const container = {
    dataset: {},
    handlers: [],
    closest(selector) { return selector === "[data-extra-controls-bound='true']" && this.dataset.extraControlsBound === "true" ? this : null; },
    querySelectorAll() { return []; },
    contains(button) { return button === productButton; },
    addEventListener(type, handler) { this.handlers.push({ type, handler }); },
  };
  const scrollContainer = {
    dataset: {},
    handlers: [],
    querySelectorAll() { return []; },
    closest(selector) {
      if (selector !== "[data-extra-controls-bound='true']") return null;
      if (this.dataset.extraControlsBound === "true") return this;
      return container.dataset.extraControlsBound === "true" ? container : null;
    },
    contains(button) { return button === productButton; },
    addEventListener(type, handler) { this.handlers.push({ type, handler }); },
  };
  const api = window.DonaStorefrontExtras.create({
    state: { baskets: new Map([["basket", data]]), activeKey: "basket", homeExtraProducts: new Map(), homeExtraSelections: new Map() },
    $: (id) => id === "detail-content" ? content : detailTotal,
    esc: String,
    money: String,
    request: async () => ({}),
    toast() {},
  });

  api.bindExtraProductControls(container);
  api.bindExtraProductControls(scrollContainer);

  assert.equal(container.handlers.filter((item) => item.type === "click").length, 1);
  assert.equal(scrollContainer.handlers.filter((item) => item.type === "click").length, 0);
  assert.equal(productButton.handlers.length, 0);
  const click = { target: { closest: (selector) => selector === "[data-extra-adjust]" ? productButton : null } };
  scrollContainer.handlers.filter((item) => item.type === "click").forEach((item) => item.handler(click));
  container.handlers.filter((item) => item.type === "click").forEach((item) => item.handler(click));
  assert.equal(data.extraSelections.get("product-1").quantity, 1);
});
}

test("refineSubcategory divide grupos genéricos e une nomes parecidos", async () => {
  const source = await readFile(new URL("./experimento-extras.js", import.meta.url), "utf8");
  const window = {};
  runInNewContext(source, { window, document: { activeElement: null }, Map, Set, Number, String, Math, Array });
  const refine = (subcategory, name) => window.DonaStorefrontExtras.refineSubcategory({ subcategory, name });
  assert.equal(refine("Alimentos", "Arroz 5 kg - Caibi Tipo 1"), "Arroz e feijão");
  assert.equal(refine("Alimentos", "Macarrão Penne Integral Galo 500 g"), "Massas");
  assert.equal(refine("Alimentos", "Orégano Diodoro 5 g"), "Temperos");
  assert.equal(refine("Lavanderia", "Sabão em Pó Roxo Minuano 800 g"), "Sabão em pó");
  assert.equal(refine("Lavanderia", "Sabão em Barra Estrela 80g - Coco"), "Sabão em barra");
  assert.equal(refine("Lavanderia", "Amaciante 2 Litros Assim - Azul"), "Amaciantes");
  assert.equal(refine("Lavanderia", "Lava-Roupas Líquido 3 Litros Omo - Puro Cuidado"), "Lava-roupas líquido");
  assert.equal(refine("Limpeza da Casa", "Desinfetante Pinho Sol 1 Litro - Original"), "Desinfetantes");
  assert.equal(refine("Limpeza da Casa", "Limpador Multiuso Eucalipto Coala 120 ml"), "Limpadores e multiuso");
  assert.equal(refine("Molhos de Tomate", "Molho de Tomate 300 g"), "Molhos");
  assert.equal(refine("Shampoo", "Shampoo Seda"), "Shampoo");
});
