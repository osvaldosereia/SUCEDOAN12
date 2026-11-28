import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

test("viewing a basket keeps it out of the cart until it is added", async () => {
  const source = await readFile(new URL("./checkout.js", import.meta.url), "utf8");
  const window = {};
  runInNewContext(source, { window, Map, Set, Number, String, Math, Array, Object, URL, Date, RegExp });
  const badge = { textContent: "", hidden: false };
  const button = { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
  const basketData = {
    basket: { name: "Cesta Grande" },
    items: [
      { position_id: "rice", quantity: 4, selected_options: [{ product_id: "rice", quantity: 4, name: "Arroz" }] },
      { position_id: "beans", quantity: 5, selected_options: [{ product_id: "beans", quantity: 5, name: "Feijão" }] }
    ],
    totalCents: 10000,
    extraSelections: new Map([["sugar", { id: "sugar", quantity: 3, name: "Açúcar" }]]),
    orderable: true
  };
  const state = {
    activeKey: "grande",
    cartKey: "",
    baskets: new Map([["grande", basketData]]),
    homeExtraSelections: new Map([["oil", { id: "oil", quantity: 2, name: "Óleo" }]])
  };
  const api = window.DonaStorefrontCheckout.create({
    state,
    $: (id) => id === "sidebar-checkout" ? button : badge,
    esc: String,
    phoneDigits: String,
    money: String,
    toast() {},
    request: async () => ({}),
    whatsappNumber: String,
    quantityOf: (item) => item.quantity,
    closeSheet() {},
    showSheet() {},
    changeBasketItemQuantity() {},
    attachHomeSelections() {},
    onHomeExtraQuantityChanged() {},
    onCustomOrderSubmitted() {},
    onCartCleared() {},
    onOrderSubmitted() {}
  });

  assert.equal(api.updateSidebarCheckoutCount(), 2);
  assert.equal(badge.textContent, "2");

  basketData.extraSelections.set("oil", { id: "oil", quantity: 2, name: "Óleo" });
  state.cartKey = "grande";
  assert.equal(api.updateSidebarCheckoutCount(), 6);
  assert.equal(badge.textContent, "6");
});

test("legacy basket previews migrate to an extras-only cart", async () => {
  const source = await readFile(new URL("./checkout.js", import.meta.url), "utf8");
  const window = {};
  runInNewContext(source, { window, Map, Set, Number, String, Math, Array, Object, URL, Date, RegExp });
  const migrate = window.DonaStorefrontCheckout.migrateSavedCartSnapshot;
  assert.equal(typeof migrate, "function");

  const legacy = migrate({
    version: 1,
    size_key: "grande",
    custom: false,
    items: [{ position_id: "rice", product_id: "rice", quantity: 4 }],
    extras: [{ id: "soap", quantity: 2 }],
    home_extras: [{ id: "soap", quantity: 2 }]
  });

  assert.equal(legacy.version, 2);
  assert.equal(legacy.size_key, "");
  assert.equal(legacy.custom, true);
  assert.equal(legacy.items.length, 0);
  assert.equal(legacy.extras[0].id, "soap");
  assert.equal(legacy.home_extras[0].id, "soap");
  assert.equal(legacy.legacy_basket_preview, true);
});

test("legacy custom carts keep their products during migration", async () => {
  const source = await readFile(new URL("./checkout.js", import.meta.url), "utf8");
  const window = {};
  runInNewContext(source, { window, Map, Set, Number, String, Math, Array, Object, URL, Date, RegExp });
  const migrated = window.DonaStorefrontCheckout.migrateSavedCartSnapshot({
    version: 1, size_key: "", custom: true, items: [],
    extras: [{ id: "rice", quantity: 2 }], home_extras: []
  });

  assert.equal(migrated.version, 2);
  assert.equal(migrated.custom, true);
  assert.equal(migrated.extras[0].id, "rice");
  assert.equal(migrated.legacy_basket_preview, undefined);
});

test("confirmed version 2 baskets remain in the cart during migration", async () => {
  const source = await readFile(new URL("./checkout.js", import.meta.url), "utf8");
  const window = {};
  runInNewContext(source, { window, Map, Set, Number, String, Math, Array, Object, URL, Date, RegExp });
  const saved = {
    version: 2, size_key: "media", custom: false,
    items: [{ position_id: "rice", product_id: "rice", quantity: 3 }],
    extras: [], home_extras: []
  };
  const migrated = window.DonaStorefrontCheckout.migrateSavedCartSnapshot(saved);

  assert.equal(migrated.version, 2);
  assert.equal(migrated.size_key, "media");
  assert.equal(migrated.custom, false);
  assert.equal(migrated.items.length, 1);
  assert.equal(migrated.legacy_basket_preview, undefined);
});

test("quando o envio do pedido falha, o cliente pode mandar o pedido pronto pelo WhatsApp da loja", async () => {
  const source = await readFile(new URL("./checkout.js", import.meta.url), "utf8");
  const window = {};
  const payment = { value: "pix", closest: () => ({ textContent: "  Pix  " }) };
  const document = { querySelector: (selector) => (selector.includes("payment") ? payment : null) };
  runInNewContext(source, { window, document, Map, Set, Number, String, Math, Array, Object, URL, Date, RegExp, encodeURIComponent });
  const basketData = {
    basket: { name: "Cesta Grande" },
    items: [{ position_id: "rice", quantity: 4, selected_options: [{ product_id: "rice", quantity: 4, name: "Arroz" }] }],
    totalCents: 40742,
    extraSelections: new Map([["sugar", { id: "sugar", quantity: 3, name: "Açúcar" }]]),
    orderable: true,
  };
  const state = {
    activeKey: "grande", cartKey: "grande", baskets: new Map([["grande", basketData]]),
    homeExtraSelections: new Map(),
    customer: { display_name: "Maria", phone: "+5565999990000",
      address: { street: "Rua A", number: "10", neighborhood: "Centro", city: "Cuiabá" } },
  };
  const elements = { "delivery-date": { value: "2026-12-01", selectedOptions: [{ textContent: "Segunda, 01/12" }] } };
  const api = window.DonaStorefrontCheckout.create({
    state, $: (id) => elements[id] || { textContent: "", hidden: false }, esc: String, phoneDigits: String,
    money: (cents) => "R$ " + (cents / 100).toFixed(2), toast() {}, request: async () => ({}), whatsappNumber: String,
    quantityOf: (item) => item.quantity, closeSheet() {}, showSheet() {}, changeBasketItemQuantity() {},
    attachHomeSelections() {}, onHomeExtraQuantityChanged() {}, onCustomOrderSubmitted() {}, onCartCleared() {}, onOrderSubmitted() {},
  });

  const url = new URL(api.orderWhatsappFallbackUrl());
  assert.equal(url.origin + url.pathname, "https://wa.me/5565998150975");
  const text = url.searchParams.get("text");
  assert.match(text, /Cesta Grande/);
  assert.match(text, /4x Arroz/);
  assert.match(text, /3x Açúcar/);
  assert.match(text, /Total: R\$ \d+\.\d{2}/);
  assert.match(text, /Entrega: Segunda, 01\/12/);
  assert.match(text, /Pagamento: Pix/);
  assert.match(text, /Cliente: Maria · \+5565999990000/);
  assert.match(text, /Endereço: Rua A, 10 · Centro · Cuiabá/);

  state.baskets.clear();
  assert.equal(api.orderWhatsappFallbackUrl(), "", "sem carrinho não há o que enviar");
});
