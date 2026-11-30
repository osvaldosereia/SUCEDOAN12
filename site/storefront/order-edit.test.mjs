import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("./order-edit.js", import.meta.url), "utf8");
const checkout = readFileSync(new URL("./checkout.js", import.meta.url), "utf8");
const TOKEN = "a".repeat(64);

function load(initial) {
  const store = new Map(initial ? [["dona-antonia:edit-order:v1", JSON.stringify(initial)]] : []);
  const window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    }
  };
  const document = { readyState: "complete", getElementById: () => null, createElement: () => ({ setAttribute() {}, append() {}, addEventListener() {}, remove() {} }), body: { insertBefore() {}, firstChild: null }, addEventListener() {} };
  vm.runInNewContext(source, { window, document, Date, Number, String, Math, JSON });
  return { api: window.DonaOrderEdit, store };
}

test("lê o pedido em edição guardado no aparelho", () => {
  const { api } = load({ token: TOKEN, version: 2, order_number: "DC046", phone: "+5565900000001", total_cents: 7990, saved_at: Date.now() });
  const edit = api.read();
  assert.equal(edit.token, TOKEN);
  assert.equal(edit.version, 2);
  assert.equal(edit.orderNumber, "DC046");
});

test("descarta chave inválida ou antiga e limpa o aparelho", () => {
  const bad = load({ token: "curta", version: 0, saved_at: Date.now() });
  assert.equal(bad.api.read(), null);
  assert.equal(bad.store.size, 0);
  const old = load({ token: TOKEN, version: 0, saved_at: Date.now() - 7 * 60 * 60 * 1000 });
  assert.equal(old.api.read(), null);
  assert.equal(old.store.size, 0);
});

test("clear apaga a edição", () => {
  const { api, store } = load({ token: TOKEN, version: 0, saved_at: Date.now() });
  api.clear();
  assert.equal(store.size, 0);
});

test("o checkout manda a chave e a versão só em modo edição", () => {
  assert.match(checkout, /\.\.\.\(editMode \? \{ edit_token: editMode\.token, edit_version: editMode\.version \} : \{\}\)/);
  assert.match(checkout, /Salvar alterações/);
  assert.match(checkout, /separation_started:/);
});
