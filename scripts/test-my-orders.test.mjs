import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/storefront/my-orders.js", import.meta.url), "utf8");
const URL_OK = (n) => "https://donaantonia.com.br/p/?k=" + String(n).padStart(16, "a").slice(-16);

function load(initial) {
  const store = new Map(initial ? [["dona-antonia-meus-pedidos-v1", initial]] : []);
  const window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  const document = { readyState: "complete", getElementById: () => null, addEventListener() {} };
  runInNewContext(source, { window, document, URL, JSON, Date, Number, String, Array, Math, console });
  return { api: window.DonaMyOrders, store };
}

test("guarda o pedido feito, só com código, link, data e total", () => {
  const { api, store } = load();
  assert.equal(api.save({ code: "DA-1", url: URL_OK("1"), totalCents: 18000, name: "Maria", phone: "65999999999" }), true);
  const raw = store.get("dona-antonia-meus-pedidos-v1");
  assert.doesNotMatch(raw, /Maria|65999999999/);
  const [first] = api.load();
  assert.equal(first.code, "DA-1");
  assert.equal(first.totalCents, 18000);
});

test("recusa link que não é o de acompanhamento da loja", () => {
  const { api } = load();
  assert.equal(api.save({ code: "X", url: "https://outro-site.com/p/?k=aaaaaaaaaaaaaaaa", totalCents: 1 }), false);
  assert.equal(api.save({ code: "X", url: "http://donaantonia.com.br/p/?k=aaaaaaaaaaaaaaaa", totalCents: 1 }), false);
  assert.equal(api.save({ code: "X", url: "https://donaantonia.com.br/p/?k=curto", totalCents: 1 }), false);
  assert.equal(api.load().length, 0);
});

test("o mesmo pedido não duplica e a lista guarda no máximo 10", () => {
  const { api } = load();
  api.save({ code: "A", url: URL_OK("1"), totalCents: 100 });
  api.save({ code: "A", url: URL_OK("1"), totalCents: 100 });
  assert.equal(api.load().length, 1);
  for (let i = 2; i <= 14; i += 1) api.save({ code: "P" + i, url: URL_OK(i), totalCents: 100 });
  assert.equal(api.load().length, 10);
  assert.equal(api.load()[0].code, "P14");
});

test("dado corrompido no aparelho vira lista vazia, sem erro", () => {
  const { api } = load("{isso nao e json");
  assert.equal(api.load().length, 0);
});

test("apagar a lista limpa o aparelho", () => {
  const { api, store } = load();
  api.save({ code: "A", url: URL_OK("1"), totalCents: 100 });
  api.clear();
  assert.equal(store.has("dona-antonia-meus-pedidos-v1"), false);
});
