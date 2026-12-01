import assert from "node:assert/strict";
import test from "node:test";
import {
  basketGridTypeVersion,
  basketGridPriceVersion,
  mergeBasketGrid,
  basketGridChangedTitles,
} from "../supabase/functions/_shared/basket-grid-merge-v1.mjs";

const baskets = [{ id: "grande", name: "Grande", default_price_cents: 30000 }, { id: "media", name: "Média", default_price_cents: 20000 }];
const session = (id, title, options) => ({ id, session_id: id, title, options: options.map(([product_id, quantities]) => ({ product_id, metadata: {}, quantities })) });
const grid = (types, prices = {}) => ({
  types,
  baskets: baskets.map((basket) => ({ ...basket, default_price_cents: prices[basket.id] ?? basket.default_price_cents })),
});
const baseOf = (current) => ({
  type_versions: Object.fromEntries(current.types.map((type) => [type.id, basketGridTypeVersion(type)])),
  basket_price_versions: Object.fromEntries(current.baskets.map((basket) => [basket.id, basketGridPriceVersion(basket.default_price_cents)])),
});
const pricesOf = (current) => Object.fromEntries(current.baskets.map((basket) => [basket.id, basket.default_price_cents]));

const arroz = session("t-arroz", "Arroz", [["p-arroz", { grande: 1, media: 1 }], ["p-arroz2", { grande: 0, media: 0 }]]);
const feijao = session("t-feijao", "Feijão", [["p-feijao", { grande: 2, media: 1 }]]);

test("a versão ignora cestas com zero e muda com título, ordem ou quantidade", () => {
  const plain = basketGridTypeVersion(arroz);
  const withNewBasket = basketGridTypeVersion(session("t-arroz", "Arroz", [["p-arroz", { grande: 1, media: 1, nova: 0 }], ["p-arroz2", {}]]));
  assert.equal(withNewBasket, plain);
  assert.notEqual(basketGridTypeVersion({ ...arroz, title: "Arroz branco" }), plain);
  assert.notEqual(basketGridTypeVersion({ ...arroz, options: arroz.options.slice().reverse() }), plain);
  assert.notEqual(basketGridTypeVersion(session("t-arroz", "Arroz", [["p-arroz", { grande: 2, media: 1 }], ["p-arroz2", {}]])), plain);
});

test("sem mudança alheia, a grade enviada vale inteira", () => {
  const current = grid([arroz, feijao]);
  const mine = [session("t-arroz", "Arroz", [["p-arroz", { grande: 3, media: 1 }], ["p-arroz2", { grande: 0, media: 0 }]]), feijao];
  const merged = mergeBasketGrid(current, { types: mine, basket_prices: { grande: 31000, media: 20000 } }, baseOf(current));
  assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.types[0].options[0].quantities.grande, 3);
  assert.equal(merged.basket_prices.grande, 31000);
  assert.deepEqual(merged.changed_titles, ["Arroz"]);
});

test("duas pessoas em sessões diferentes: as duas alterações ficam", () => {
  const loaded = grid([arroz, feijao]);
  const base = baseOf(loaded);
  // Outra pessoa salvou o Feijão depois que eu abri a tela.
  const remoteFeijao = session("t-feijao", "Feijão", [["p-feijao", { grande: 5, media: 1 }]]);
  const current = grid([arroz, remoteFeijao]);
  // Eu mudei só o Arroz; meu Feijão ainda é o antigo.
  const mine = [session("t-arroz", "Arroz", [["p-arroz", { grande: 4, media: 1 }], ["p-arroz2", { grande: 0, media: 0 }]]), feijao];
  const merged = mergeBasketGrid(current, { types: mine, basket_prices: pricesOf(loaded) }, base);
  assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.types.find((type) => type.id === "t-arroz").options[0].quantities.grande, 4);
  assert.equal(merged.types.find((type) => type.id === "t-feijao").options[0].quantities.grande, 5);
  assert.equal(merged.kept_remote, 1);
});

test("duas pessoas na mesma sessão: conflito e nada é decidido sozinho", () => {
  const loaded = grid([arroz, feijao]);
  const base = baseOf(loaded);
  const current = grid([session("t-arroz", "Arroz", [["p-arroz", { grande: 9, media: 1 }], ["p-arroz2", {}]]), feijao]);
  const mine = [session("t-arroz", "Arroz", [["p-arroz", { grande: 2, media: 1 }], ["p-arroz2", {}]]), feijao];
  const merged = mergeBasketGrid(current, { types: mine, basket_prices: pricesOf(loaded) }, base);
  assert.deepEqual(merged.conflicts.map((item) => [item.kind, item.title]), [["session", "Arroz"]]);
});

test("mesma mudança feita pelos dois não é conflito", () => {
  const loaded = grid([arroz]);
  const same = session("t-arroz", "Arroz", [["p-arroz", { grande: 2, media: 1 }], ["p-arroz2", {}]]);
  const merged = mergeBasketGrid(grid([same]), { types: [same], basket_prices: pricesOf(loaded) }, baseOf(loaded));
  assert.equal(merged.conflicts.length, 0);
});

test("preço: o que só outra pessoa mudou é mantido; os dois mudando gera conflito", () => {
  const loaded = grid([arroz]);
  const base = baseOf(loaded);
  const current = grid([arroz], { grande: 32000 });
  const kept = mergeBasketGrid(current, { types: [arroz], basket_prices: pricesOf(loaded) }, base);
  assert.equal(kept.conflicts.length, 0);
  assert.equal(kept.basket_prices.grande, 32000);
  const clash = mergeBasketGrid(current, { types: [arroz], basket_prices: { grande: 31000, media: 20000 } }, base);
  assert.deepEqual(clash.conflicts.map((item) => [item.kind, item.title]), [["price", "Grande"]]);
});

test("sessão criada por outra pessoa é preservada; a que eu excluí sai", () => {
  const loaded = grid([arroz, feijao]);
  const base = baseOf(loaded);
  const oleo = session("t-oleo", "Óleo", [["p-oleo", { grande: 1, media: 1 }]]);
  const current = grid([arroz, feijao, oleo]);
  const merged = mergeBasketGrid(current, { types: [arroz], basket_prices: pricesOf(loaded) }, base);
  assert.equal(merged.conflicts.length, 0);
  assert.deepEqual(merged.types.map((type) => type.id), ["t-arroz", "t-oleo"]);
});

test("excluir uma sessão que outra pessoa alterou gera conflito", () => {
  const loaded = grid([arroz, feijao]);
  const base = baseOf(loaded);
  const current = grid([arroz, session("t-feijao", "Feijão", [["p-feijao", { grande: 7, media: 1 }]])]);
  const merged = mergeBasketGrid(current, { types: [arroz], basket_prices: pricesOf(loaded) }, base);
  assert.deepEqual(merged.conflicts.map((item) => item.reason), ["deleted_but_changed_remotely"]);
});

test("cesta criada depois que abri a tela recebe as quantidades do banco", () => {
  const loaded = grid([arroz]);
  const base = baseOf(loaded);
  const current = { types: [session("t-arroz", "Arroz", [["p-arroz", { grande: 1, media: 1, nova: 2 }], ["p-arroz2", {}]])], baskets: [...loaded.baskets, { id: "nova", name: "Nova", default_price_cents: 10000 }] };
  const mine = [session("t-arroz", "Arroz", [["p-arroz", { grande: 1, media: 1 }], ["p-arroz2", { grande: 0, media: 0 }]])];
  const merged = mergeBasketGrid(current, { types: mine, basket_prices: pricesOf(loaded) }, base);
  assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.types[0].options[0].quantities.nova, 2);
  assert.equal(merged.basket_prices.nova, 10000);
});

test("o histórico lista as sessões novas, alteradas e excluídas", () => {
  const before = grid([arroz, feijao]);
  const after = { types: [session("t-arroz", "Arroz", [["p-arroz", { grande: 2 }]]), session("t-oleo", "Óleo", [["p-oleo", { grande: 1 }]])] };
  assert.deepEqual(basketGridChangedTitles(before, after), ["Arroz", "Óleo (nova)", "Feijão (excluída)"]);
});

test("o corredor e o papel do produto no site mudam a versão da sessão", () => {
  const base = { id: "t", title: "Açúcar", options: [{ product_id: "p1", metadata: {}, quantities: { b: 1 } }, { product_id: "p2", metadata: {}, quantities: {} }] };
  const troca = { ...base, options: [base.options[0], { ...base.options[1], metadata: { site_role: "troca" } }] };
  const leve = { ...base, options: [base.options[0], { ...base.options[1], metadata: { site_role: "leve" } }] };
  const comCorredor = { ...base, aisle_key: "doces" };
  assert.equal(basketGridTypeVersion(troca), basketGridTypeVersion(base), "troca é o padrão");
  assert.notEqual(basketGridTypeVersion(leve), basketGridTypeVersion(base));
  assert.notEqual(basketGridTypeVersion(comCorredor), basketGridTypeVersion(base));
  const merged = mergeBasketGrid({ types: [base], baskets: [{ id: "b", default_price_cents: 100 }] }, { types: [{ ...leve, aisle_key: "doces" }], basket_prices: {} }, { type_versions: { t: basketGridTypeVersion(base) } });
  assert.equal(merged.conflicts.length, 0);
  assert.equal(merged.types[0].aisle_key, "doces");
  assert.equal(merged.types[0].options[1].metadata.site_role, "leve");
});

test("o papel \"ambos\" (troca e Leve também) muda a versão da sessão", () => {
  const base = { id: "t", title: "Café", options: [{ product_id: "p1", metadata: {}, quantities: { b: 1 } }, { product_id: "p2", metadata: { site_role: "leve" }, quantities: {} }] };
  const ambos = { ...base, options: [base.options[0], { ...base.options[1], metadata: { site_role: "ambos" } }] };
  assert.notEqual(basketGridTypeVersion(ambos), basketGridTypeVersion(base));
});
