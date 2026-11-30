import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { basketSellableStock, todayInCuiaba } from "../supabase/functions/_shared/basket-sellable-stock-v1.mjs";
import * as basketGridMerge from "../supabase/functions/_shared/basket-grid-merge-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const source = stripTypeScriptTypes(
  read("supabase/functions/_shared/admin-code-v1.ts").replace(/^export /gm, "") +
  'async function verifyAdminRequest(req) { return { status: verifyAdminCode(req.headers.get("x-admin-code")), kind: "user", name: "Maria Operadora" }; }\n' +
  read("supabase/functions/site-admin-v1/index.ts").replace(/^import .*;\s*$/gm, ""),
);
const testCode = "fixture-admin-access";

import { BASKET_A, BASKET_B, TYPE_ARROZ, TYPE_FEIJAO, ARROZ_1, ARROZ_2, FEIJAO, memoryDb, baseTables } from "./fixtures/basket-admin-memory-db.mjs";

function admin(tables = baseTables()) {
  const memory = memoryDb(tables);
  let handler;
  runInNewContext(source, {
    Deno: { env: { get: (key) => key === "DONA_ADMIN_CODE" ? testCode : "fixture" }, serve(fn) { handler = fn; } },
    createClient: () => memory.db, URL, Request, Response, Blob, crypto, basketSellableStock, todayInCuiaba, ...basketGridMerge,
    console: { error() {} },
  });
  const request = (action, body) => handler(new Request("https://fixture.test/?action=" + action, {
    headers: { "x-admin-code": testCode },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  }));
  return { tables, log: memory.log, request };
}

function payloadFrom(grid, edit = () => {}) {
  const types = grid.types.map((type) => ({
    id: type.id,
    session_id: type.session_id,
    title: type.title,
    options: type.options.map((option) => ({ product_id: option.product_id, metadata: option.metadata, quantities: { ...option.quantities } })),
  }));
  edit(types);
  return {
    types,
    basket_prices: Object.fromEntries(grid.baskets.map((basket) => [basket.id, basket.default_price_cents])),
    base: {
      type_versions: Object.fromEntries(grid.types.map((type) => [type.id, type.version])),
      basket_price_versions: Object.fromEntries(grid.baskets.map((basket) => [basket.id, basket.price_version])),
    },
  };
}

test("a grade informa a versão de cada sessão e de cada preço", async () => {
  const { request } = admin();
  const data = await (await request("basket_grid")).json();
  assert.ok(data.types.every((type) => typeof type.version === "string" && type.version.length >= 8));
  assert.deepEqual(data.baskets.map((basket) => basket.price_version), ["30000", "20000"]);
});

test("salvar grava o nome de quem salvou e guarda o histórico com o estado anterior", async () => {
  const fixture = admin();
  const grid = await (await fixture.request("basket_grid")).json();
  const body = payloadFrom(grid, (types) => { types[0].options[0].quantities[BASKET_A] = 3; });
  const response = await fixture.request("basket_grid_save", body);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const rpc = fixture.log.find((entry) => entry.rpc === "site_admin_save_basket_grid_with_prices_v2");
  assert.equal(rpc.args.p_operator, "Maria Operadora");
  assert.equal(rpc.args.p_rows[0].options[0].quantities[BASKET_A], 3);
  const history = fixture.tables.site_basket_grid_versions;
  assert.deepEqual(history.map((row) => row.source), ["baseline", "editor"]);
  assert.deepEqual(history[1].summary.changed_sessions, ["Arroz"]);
  assert.equal(history[1].operator, "Maria Operadora");
});

test("se outra pessoa salvou a mesma sessão, nada é gravado e o Admin recebe o conflito", async () => {
  const fixture = admin();
  const grid = await (await fixture.request("basket_grid")).json();
  const body = payloadFrom(grid, (types) => { types[0].options[0].quantities[BASKET_A] = 3; });
  fixture.tables.site_basket_product_type_option_quantities[0].quantity = 5; // edição alheia no Arroz
  const response = await fixture.request("basket_grid_save", body);
  assert.equal(response.status, 409);
  const data = await response.json();
  assert.equal(data.error, "basket_grid_conflict");
  assert.deepEqual(data.conflicts.map((item) => item.title), ["Arroz"]);
  assert.equal(fixture.log.some((entry) => entry.rpc), false);
});

test("se outra pessoa salvou outra sessão, a edição dela é mantida", async () => {
  const fixture = admin();
  const grid = await (await fixture.request("basket_grid")).json();
  const body = payloadFrom(grid, (types) => { types[0].options[0].quantities[BASKET_A] = 3; });
  fixture.tables.site_basket_product_type_option_quantities[4].quantity = 4; // Feijão na Grande, salvo por outra pessoa
  const response = await fixture.request("basket_grid_save", body);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).kept_remote_changes, 1);
  const rpc = fixture.log.find((entry) => entry.rpc === "site_admin_save_basket_grid_with_prices_v2");
  const feijao = rpc.args.p_rows.find((row) => row.id === TYPE_FEIJAO);
  assert.equal(feijao.options[0].quantities[BASKET_A], 4);
  assert.equal(rpc.args.p_rows.find((row) => row.id === TYPE_ARROZ).options[0].quantities[BASKET_A], 3);
});

test("desativar um produto passa a quantidade dele para o substituto da sessão", async () => {
  const fixture = admin();
  fixture.tables.products[0].metadata = {};
  const response = await fixture.request("product_set_active", { id: ARROZ_1, is_active: false });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.default_product_changes, 1);
  const rpc = fixture.log.find((entry) => entry.rpc === "site_admin_save_basket_grid_with_prices_v2");
  const arroz = rpc.args.p_rows.find((row) => row.id === TYPE_ARROZ);
  const byProduct = JSON.parse(JSON.stringify(Object.fromEntries(arroz.options.map((option) => [option.product_id, option.quantities]))));
  assert.deepEqual(byProduct[ARROZ_1], { [BASKET_A]: 0, [BASKET_B]: 0 });
  assert.deepEqual(byProduct[ARROZ_2], { [BASKET_A]: 2, [BASKET_B]: 1 });
  assert.equal(rpc.args.p_operator, "Ajuste automático (produto desativado)");
});

test("o alerta do menu conta os produtos da composição que a loja não vende", async () => {
  const { request } = admin();
  const data = await (await request("basket_alerts")).json();
  assert.equal(data.unavailable_count, 2); // Feijão vencido nas duas cestas
  assert.deepEqual(data.baskets.map((basket) => basket.unavailable[0].reason), ["expired", "expired"]);
});

test("não deixa tirar da loja a única cesta ativa e guarda a composição como rascunho", async () => {
  const fixture = admin();
  fixture.tables.basket_templates[1].is_active = false;
  const refused = await fixture.request("basket_set_active", { basket_id: BASKET_A, is_active: false });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "last_active_basket");

  const other = admin();
  const ok = await other.request("basket_set_active", { basket_id: BASKET_B, is_active: false });
  assert.equal(ok.status, 200);
  assert.equal(other.tables.basket_molds[1].metadata.site_admin_basket_grid_draft, true);
  assert.equal(other.tables.basket_templates[1].is_active, false);
});

test("a gestão das cestas não aceita nome repetido", async () => {
  const { request } = admin();
  const response = await request("basket_meta_save", { basket_id: BASKET_B, name: "grande", description: "" });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "basket_name_exists");
});
