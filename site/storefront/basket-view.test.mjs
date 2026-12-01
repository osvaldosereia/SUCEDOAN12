import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

function loadView() {
  const window = {};
  const document = { addEventListener() {}, getElementById() { return null; } };
  const source = readFileSync(new URL("./basket-view.js", import.meta.url), "utf8");
  runInNewContext(source, { window, document, Map, Set, Number, String, Math, Array, Object, Promise, Element: class {} });
  return window.DonaStorefrontBasketView;
}

function loadBasket(request, data) {
  const window = { addEventListener() {} };
  const source = readFileSync(new URL("./basket.js", import.meta.url), "utf8");
  runInNewContext(source, { window, Map, Set, Number, String, Math, Array, Object, Promise, requestAnimationFrame() {} });
  const state = { activeKey: "grande", baskets: new Map([["grande", data]]) };
  const toasts = [];
  const api = window.DonaStorefrontBasket.create({
    state, $: () => ({ hidden: true, addEventListener() {} }), request, toast: (message) => toasts.push(message),
    renderDetailPreservingScroll() {}, quantityOf: (item) => item.quantity, money: String
  });
  return { api, toasts };
}

const option = (product_id, quantity, price_cents, name = product_id) => ({ product_id, quantity, price_cents, name });

function basketData() {
  return {
    basket: { id: "b1", composition_number: 1 },
    baseTotalCents: 41000,
    totalCents: 41000,
    baseComposition: {
      arroz: { options: [option("rei", 4, 1883, "Arroz Rei")] },
      feijao: { options: [option("carioca", 4, 799, "Feijão Carioca")] },
      tempero: { options: [option("sal", 1, 329, "Sal"), option("jonas", 1, 343, "Tempero Jonas")] },
      acucar: { options: [option("doce", 3, 629, "Açúcar")] }
    },
    items: [
      { position_id: "arroz", label: "Arroz", product_id: "rei", quantity: 4, selected_options: [option("rei", 4, 1883, "Arroz Rei")] },
      { position_id: "feijao", label: "Feijão", product_id: "carioca", quantity: 4, selected_options: [option("carioca", 4, 799, "Feijão Carioca")] },
      { position_id: "tempero", label: "Temperos", product_id: "sal", quantity: 2, selected_options: [option("sal", 1, 329, "Sal"), option("jonas", 1, 343, "Tempero Jonas")] },
      { position_id: "acucar", label: "Açúcar, Geléias, Doces...", product_id: "doce", quantity: 3, selected_options: [option("doce", 3, 629, "Açúcar")] }
    ]
  };
}

test("a cesta sem mudanças não mostra mudanças, mesmo com dois produtos na mesma posição", () => {
  const view = loadView();
  assert.deepEqual(Array.from(view.changesFor(basketData())), []);
});

test("a contagem soma as unidades de todos os produtos", () => {
  const view = loadView();
  assert.equal(view.unitCount(basketData()), 4 + 4 + 2 + 3);
});

test("o resumo usa o valor unitário de cada produto", () => {
  const view = loadView();
  const data = basketData();
  data.items[0].selected_options = [option("caibi", 4, 2090, "Arroz Caibi")];
  data.items[1].selected_options = [option("carioca", 4, 799, "Feijão Carioca"), option("preto", 2, 679, "Feijão Preto")];
  data.items[3].selected_options = [];
  data.items[3].quantity = 0;
  data.items[2].selected_options = [option("sal", 3, 329, "Sal"), option("jonas", 1, 343, "Tempero Jonas")];
  data.totalCents = 41000 + 4 * (2090 - 1883) + 2 * 679 - 3 * 629 + 2 * 329;
  const lines = Array.from(view.changesFor(data)).map((line) => [line.text, line.cents]);
  assert.deepEqual(lines, [
    ["Trocou Arroz Rei por Arroz Caibi", 828],
    ["Adicionou 2 Feijão Preto", 1358],
    ["Sal: de 1 para 3", 658],
    ["Tirou Açúcar", -1887]
  ]);
});

test("uma diferença do servidor aparece como ajuste, sem esconder o total", () => {
  const view = loadView();
  const data = basketData();
  data.items[3].selected_options = [];
  data.items[3].quantity = 0;
  data.totalCents = 41000 - 1887 + 100;
  const lines = Array.from(view.changesFor(data));
  assert.equal(lines.at(-1).text, "Outros ajustes da cesta");
  assert.equal(lines.at(-1).cents, 100);
});

test("corredores e nomes curtos vêm do rótulo da posição", () => {
  const view = loadView();
  assert.equal(view.aisleOf("Feijão"), "Arroz e feijão");
  assert.equal(view.aisleOf("Óleo de Soja, Azeite, Vinagre..."), "Mercearia");
  assert.equal(view.aisleOf("Sabonete"), "Higiene");
  assert.equal(view.aisleOf("Sabão em Barra"), "Limpeza");
  assert.equal(view.aisleOf("Algo novo"), "Outros produtos");
  assert.equal(view.shortName("Açúcar, Geléias, Doces, Leite Conensado, Chocolates..."), "açúcar");
  assert.equal(view.shortName("Feijão"), "feijão");
});

test("trocar envia a nova marca com a mesma quantidade e o servidor calcula o preço", async () => {
  const data = basketData();
  data.items[0]._alternatives = [{ product_id: "rei", stock_quantity: 100, price_cents: 1883 }, { product_id: "caibi", stock_quantity: 50, price_cents: 2090, name: "Arroz Caibi" }];
  let body;
  const { api } = loadBasket(async (action, options) => {
    assert.equal(action, "basket_mold_quote");
    body = options.body;
    return { basket: data.basket, total_cents: 41828, items: data.items };
  }, data);
  assert.equal(await api.setOptionQuantities("arroz", [{ product_id: "rei", quantity: 0 }, { product_id: "caibi", quantity: 4 }]), true);
  const arroz = body.items.find((row) => row.position_id === "arroz");
  assert.deepEqual(JSON.parse(JSON.stringify(arroz.options)), [{ product_id: "caibi", quantity: 4 }]);
  assert.equal(arroz.quantity, 4);
  assert.equal(data.totalCents, 41828);
});

test("levar também mantém o produto da cesta e soma o novo", async () => {
  const data = basketData();
  data.items[1]._alternatives = [{ product_id: "preto", stock_quantity: 9, price_cents: 679 }];
  let body;
  const { api } = loadBasket(async (_, options) => { body = options.body; return { basket: data.basket, total_cents: 41679, items: data.items }; }, data);
  await api.setOptionQuantities("feijao", [{ product_id: "preto", quantity: 1 }]);
  const feijao = body.items.find((row) => row.position_id === "feijao");
  assert.deepEqual(JSON.parse(JSON.stringify(feijao.options)), [{ product_id: "carioca", quantity: 4 }, { product_id: "preto", quantity: 1 }]);
  assert.equal(feijao.quantity, 5);
});

test("tirar zera a posição e não passa do estoque ao aumentar", async () => {
  const data = basketData();
  data.items[3]._alternatives = [{ product_id: "doce", stock_quantity: 3, price_cents: 629 }];
  let calls = 0;
  let body;
  const { api, toasts } = loadBasket(async (_, options) => { calls += 1; body = options.body; return { basket: data.basket, total_cents: 39113, items: data.items }; }, data);
  assert.equal(await api.setOptionQuantities("acucar", [{ product_id: "doce", quantity: 4 }]), false);
  assert.equal(calls, 0);
  assert.equal(toasts.length, 1);
  await api.setOptionQuantities("acucar", [{ product_id: "doce", quantity: 0 }]);
  const acucar = body.items.find((row) => row.position_id === "acucar");
  assert.equal(acucar.quantity, 0);
  assert.equal(acucar.options.length, 0);
});

test("a composição original guarda todos os produtos de cada posição", async () => {
  const { api } = loadBasket(async () => ({
    basket: { id: "b1", display_price_cents: 41000, stock_quantity: 2 },
    items: [{ position_id: "tempero", product_id: "sal", quantity: 2, price_cents: 329,
      selected_options: [{ product_id: "sal", quantity: 1, price_cents: 329 }, { product_id: "jonas", quantity: 1, price_cents: 343 }] }]
  }), { items: [] });
  const detail = await api.basketForSize("grande");
  assert.equal(detail.baseTotalCents, 41000);
  assert.deepEqual(detail.baseComposition.tempero.options.map((row) => [row.product_id, row.quantity]), [["sal", 1], ["jonas", 1]]);
});

function aisleView(info) {
  const window = {};
  const document = { addEventListener() {}, getElementById() { return null; } };
  const source = readFileSync(new URL("./basket-view.js", import.meta.url), "utf8");
  runInNewContext(source, { window, document, Map, Set, Number, String, Math, Array, Object, Promise, Date, Element: class {} });
  const data = basketData();
  data.detailLoaded = true;
  const state = { activeKey: "grande", baskets: new Map([["grande", data]]) };
  const calls = [];
  let rerenders = 0;
  const view = window.DonaStorefrontBasketView.create({
    state, $: () => null, esc: (value) => String(value), money: (cents) => "R$" + cents, toast() {}, basket: {},
    basketImage: () => "", request: async (action, options) => { calls.push([action, options.params]); return info; },
    rerender: () => { rerenders += 1; }
  });
  return { view, data, calls, rerenders: () => rerenders };
}

const aisleInfo = {
  ok: true,
  aisles: [
    { key: "basicos", title: "Arroz, feijão e óleo", position_ids: ["arroz", "feijao"] },
    { key: "doces", title: "Açúcar, farinhas e bolo", position_ids: ["acucar"] }
  ],
  position_roles: { acucar: { geleia: "leve", chinelo: "oculto" } },
  leve: {
    basicos: [],
    doces: [
      { position_id: "acucar", product_id: "geleia", name: "Geleia", price_cents: 900, stock_quantity: 5, is_offer: true },
      { position_id: "acucar", product_id: "doce", name: "Açúcar", price_cents: 629, stock_quantity: 9 },
      { position_id: "acucar", product_id: "cond", name: "Leite condensado", price_cents: 700, stock_quantity: 3 },
      { position_id: "acucar", product_id: "creme", name: "Creme de leite", price_cents: 400, stock_quantity: 3 },
      { position_id: "acucar", product_id: "zero", name: "Sem estoque", price_cents: 400, stock_quantity: 0 }
    ]
  }
};

test("corredores vêm do servidor e o Leve também vira carrossel com setas", async () => {
  const { view, data, calls, rerenders } = aisleView(aisleInfo);
  view.productListMarkup(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls.map(([action]) => action), ["basket_aisles"]);
  assert.equal(rerenders(), 1);
  const html = view.productListMarkup(data);
  assert.match(html, /Arroz, feijão e óleo[\s\S]*Açúcar, farinhas e bolo[\s\S]*Outros produtos/);
  assert.match(html, /Outros produtos[\s\S]*Fim da [\s\S]*id="bv-leve-heading">Leve também[\s\S]*bv-leve-title">Açúcar, farinhas e bolo/, "Leve também fica depois do fim da cesta, com o nome do corredor");
  assert.ok(html.indexOf("bv-leve-section") > html.indexOf("bv-end"), "nenhum Leve também entre os corredores");
  assert.equal((html.match(/Leve também/g) || []).length, 1, "corredor sem produtos a mais não mostra o bloco");
  assert.equal((html.match(/data-bv-action="leve-add"/g) || []).length, 3, "todos os produtos ficam no carrossel");
  assert.match(html, /data-bv-action="leve-prev"[\s\S]*Veja mais 1 produto<[\s\S]*data-bv-action="leve-next"/, "setas dos dois lados com o aviso no meio");
  assert.doesNotMatch(html, /data-bv-product="doce" aria-label="Colocar/, "produto que já está na cesta não aparece");
  assert.doesNotMatch(html, /Sem estoque/);
  assert.equal(calls.length, 1, "a consulta é feita uma vez só");
});

test("a janela de troca mostra só outras marcas do mesmo produto", async () => {
  const { view, data } = aisleView(aisleInfo);
  view.productListMarkup(data);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const item = data.items.find((row) => row.position_id === "acucar");
  item._optionsLoaded = true;
  item._alternatives = [
    { product_id: "doce", name: "Açúcar", stock_quantity: 9 },
    { product_id: "geleia", name: "Geleia", stock_quantity: 5 },
    { product_id: "chinelo", name: "Chinelo", stock_quantity: 5 }
  ];
  const html = view.productListMarkup(data);
  assert.doesNotMatch(html, /data-bv-action="options" data-bv-pos="acucar"/, "sem outra marca de açúcar, não há botão de troca");
  item._alternatives.push({ product_id: "uniao", name: "Açúcar União", stock_quantity: 4 });
  assert.match(view.productListMarkup(data), /data-bv-action="options" data-bv-pos="acucar"/);
});

test("Produtos Extras: andares com seções, ofertas no topo e quantidade do carrinho", async () => {
  const window = {};
  const document = { addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } };
  const source = readFileSync(new URL("./basket-view.js", import.meta.url), "utf8");
  runInNewContext(source, { window, document, Map, Set, Number, String, Math, Array, Object, Promise, Date, Element: class {} });
  const data = basketData();
  data.detailLoaded = true;
  data.extraSelections = new Map([["fralda", { id: "fralda", quantity: 2 }]]);
  const state = { activeKey: "grande", baskets: new Map([["grande", data]]) };
  const product = (id, extra = {}) => ({ id, name: id, price_cents: 1000, stock_quantity: 5, ...extra });
  const info = {
    offers: ["oferta"],
    floors: [
      { key: "bebe", title: "Bebê", shelves: [{ key: "fraldas", title: "Fraldas", product_ids: ["fralda"] }, { key: "banho", title: "Banho", product_ids: ["sabonete"] }] },
      { key: "pets", title: "Pets", shelves: [{ key: "pets", title: "Cães e gatos", product_ids: ["racao", "sem-estoque"] }] }
    ],
    products: { oferta: product("oferta", { is_offer: true, regular_price_cents: 1250 }), fralda: product("fralda"), sabonete: product("sabonete"), racao: product("racao"), "sem-estoque": product("sem-estoque", { stock_quantity: 0 }) }
  };
  const semCarrinho = window.DonaStorefrontBasketView.create({ state, $: () => null, esc: String, money: (c) => "R$" + c, toast() {}, basket: {}, request: async () => info });
  assert.equal(semCarrinho.extrasMarkup(data), "", "sem a função de carrinho dos extras, fica a vitrine antiga");
  const view = window.DonaStorefrontBasketView.create({ state, $: () => null, esc: String, money: (c) => "R$" + c, toast() {}, basket: {},
    request: async () => info, rerender() {}, extras: { setExtraQuantity() { return true; } } });
  assert.equal(view.extrasMarkup(data), "");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const html = view.extrasMarkup(data);
  assert.equal(state.extraShelvesReady, true);
  assert.match(html, /Ofertas do dia[\s\S]*Oferta −20%[\s\S]*Bebê[\s\S]*aria-pressed="true">Fraldas<[\s\S]*Banho[\s\S]*Pets/);
  assert.match(html, /data-bv-action="extra-dec"[^>]*data-bv-product="fralda"[\s\S]*<span aria-live="polite">2<\/span>/, "produto no carrinho mostra − 2 +");
  assert.doesNotMatch(html, /sem-estoque/);
  assert.doesNotMatch(html, /bv-shelf-tabs" role="group" aria-label="Seções de Pets"/, "andar com uma seção não mostra abas");
});
