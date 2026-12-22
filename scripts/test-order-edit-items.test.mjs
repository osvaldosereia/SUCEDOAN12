import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { cartFromOrderItems } from "../supabase/functions/_shared/order-duplicate-basket-v1.mjs";

const source = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
const start = source.indexOf("async function editOrderItem");
const code = stripTypeScriptTypes(source.slice(start, source.indexOf("\n}\n", start) + 2));

// Banco em memória com o mínimo do supabase-js usado pela função.
function makeDb({ stock = {}, separation = [], order = {} } = {}) {
  const comp = (id, product_id, quantity, unit_price) => ({ id, order_id: "o", product_id, name_snapshot: product_id, quantity, unit_price,
    line_total: quantity * unit_price, metadata: { history_kind: "basket_mold_component", basket_id: "b", basket_quantity: 1 } });
  const tables = {
    orders: [{ id: "o", status: "confirmed", total: 105, subtotal: 110, fiscal_subtotal: 60, other_expenses: 50, discount: 5, updated_at: "v1", sync_status: "local", checkout_snapshot: {}, ...order }],
    order_items: [
      { id: "h", order_id: "o", product_id: null, name_snapshot: "Cesta", quantity: 1, unit_price: 90, line_total: 90, metadata: { history_kind: "basket_mold", basket_id: "b" } },
      comp("c1", "arroz", 1, 30), comp("c2", "feijao", 1, 10),
      { id: "l1", order_id: "o", product_id: "leite", name_snapshot: "leite", quantity: 2, unit_price: 10, line_total: 20, metadata: { history_kind: "product" } },
    ],
    products: [["oleo", 8], ["leite", 10], ["cafe", 25]].map(([id, price]) => ({ id, name: id, price, is_active: true })),
    vitrine_stock_reservations: ["arroz", "feijao", "leite"].map((product_id) => ({ order_id: "o", product_id, status: "reserved", quantity: 1 })),
    order_separation_assignments_v1: separation, order_separation_items_v1: [], order_separation_completions_v1: [],
  };
  const from = (name) => {
    const filters = [];
    let op = "select", patch = null, single = false;
    const query = {
      select: () => query, limit: () => query,
      eq: (key, value) => { filters.push((row) => String(row[key]) === String(value)); return query; },
      not: (key, _in, list) => { const ids = list.slice(1, -1).split(","); filters.push((row) => !ids.includes(row[key])); return query; },
      update: (value) => { op = "update"; patch = value; return query; },
      insert: (value) => { op = "insert"; patch = value; return query; },
      delete: () => { op = "delete"; return query; },
      maybeSingle: () => { single = true; return query; }, single: () => { single = true; return query; },
      then: (resolve, reject) => {
        let rows = tables[name].filter((row) => filters.every((test) => test(row)));
        if (op === "update") rows.forEach((row) => Object.assign(row, structuredClone(patch)));
        if (op === "delete") tables[name] = tables[name].filter((row) => !rows.includes(row));
        if (op === "insert") { rows = [{ id: "new", ...structuredClone(patch) }]; tables[name].push(...rows); }
        const data = structuredClone(rows);
        return Promise.resolve({ data: single ? data[0] || null : data, error: null }).then(resolve, reject);
      },
    };
    return query;
  };
  const rpc = async (name, args) => {
    if (name === "storefront_order_unit_price_v1") return { data: args.p_price };
    if (name !== "reserve_vitrine_order_stock_v1") return { data: {} };
    const demand = {};
    for (const row of tables.order_items) if (row.product_id) demand[row.product_id] = (demand[row.product_id] || 0) + Number(row.quantity);
    for (const [product_id, quantity] of Object.entries(demand)) {
      if ((stock[product_id] ?? 100) < quantity) {
        const lines = tables.order_items.filter((row) => row.product_id === product_id);
        if (!lines.every((row) => row.metadata.history_kind === "basket_mold_component")) return { data: { ok: false, error: "insufficient_stock", product_id } };
        lines.forEach((row) => { row.metadata.manual_replacement_required = true; });
        continue;
      }
      const kept = tables.vitrine_stock_reservations.find((row) => row.product_id === product_id);
      if (kept) kept.quantity = quantity; else tables.vitrine_stock_reservations.push({ order_id: "o", product_id, status: "reserved", quantity });
    }
    return { data: { ok: true } };
  };
  return { db: { from, rpc }, tables };
}
const edit = (ctx, input) => new Function("db", "uuid", "clean", "console", code + "; return editOrderItem;")(
  ctx.db, (v) => v || "", (v) => String(v ?? ""), { error() {} })({ order_id: "o", ...input });
const balanced = ({ tables }) => {
  const order = tables.orders[0];
  const sum = tables.order_items.filter((row) => row.product_id).reduce((total, row) => total + row.line_total, 0);
  assert.equal(order.fiscal_subtotal, sum);
  assert.equal(order.total, order.fiscal_subtotal + order.other_expenses - order.discount);
  const reserved = Object.fromEntries(tables.vitrine_stock_reservations.map((row) => [row.product_id, row.status]));
  assert.deepEqual(Object.keys(reserved).sort(), [...new Set(tables.order_items.map((row) => row.product_id).filter(Boolean))].sort());
  assert.ok(Object.values(reserved).every((status) => status === "reserved"));
};

test("troca produto da cesta e mantém pedido, cesta e reserva certos", async () => {
  const ctx = makeDb();
  assert.equal((await edit(ctx, { item_id: "c1", product_id: "oleo", quantity: 2 })).edited, true);
  assert.equal(ctx.tables.orders[0].total, 91);
  assert.equal(ctx.tables.order_items.find((row) => row.id === "h").line_total, 76);
  assert.equal(ctx.tables.order_items.find((row) => row.id === "c1").product_id, "oleo");
  balanced(ctx);
});

test("muda quantidade, retira e inclui", async () => {
  const ctx = makeDb();
  assert.equal((await edit(ctx, { item_id: "l1", quantity: 5 })).edited, true); balanced(ctx);
  assert.equal((await edit(ctx, { item_id: "c2", quantity: 0 })).edited, true); balanced(ctx);
  assert.equal((await edit(ctx, { product_id: "cafe", quantity: 1 })).edited, true); balanced(ctx);
  assert.equal((await edit(ctx, { product_id: "leite", quantity: 1 })).edited, true); balanced(ctx);
  assert.equal(ctx.tables.order_items.find((row) => row.id === "l1").quantity, 6);
  assert.equal(ctx.tables.orders[0].checkout_snapshot.admin_item_edits.length, 4);
});

test("sem estoque volta tudo ao que era, dentro e fora da cesta", async () => {
  for (const input of [{ item_id: "c1", product_id: "oleo", quantity: 2 }, { product_id: "oleo", quantity: 2 }, { item_id: "l1", product_id: "oleo", quantity: 2 }]) {
    const ctx = makeDb({ stock: { oleo: 1 } });
    const before = structuredClone(ctx.tables.order_items);
    assert.equal((await edit(ctx, input)).error, "insufficient_stock");
    assert.equal(ctx.tables.orders[0].total, 105);
    assert.deepEqual(ctx.tables.order_items.map((row) => [row.id, row.product_id, row.quantity, row.line_total]), before.map((row) => [row.id, row.product_id, row.quantity, row.line_total]));
    balanced(ctx);
  }
});

test("dá para retirar um produto mesmo com outro sem estoque", async () => {
  const ctx = makeDb({ stock: { leite: 0 } });
  assert.equal((await edit(ctx, { item_id: "c2", quantity: 0 })).edited, true);
});

test("não edita com separação iniciada, pedido avançado ou último item da cesta", async () => {
  assert.equal((await edit(makeDb({ separation: [{ order_id: "o" }] }), { item_id: "l1", quantity: 3 })).error, "separation_started");
  assert.equal((await edit(makeDb({ order: { status: "ready" } }), { item_id: "l1", quantity: 3 })).error, "order_not_editable");
  const ctx = makeDb();
  await edit(ctx, { item_id: "c1", quantity: 0 });
  assert.equal((await edit(ctx, { item_id: "c2", quantity: 0 })).error, "last_basket_item");
});

test("duplicar um pedido editado usa os produtos editados", () => {
  const cart = [{ type: "basket_mold", id: "B", qty: 2, pricing_model: "x", components: [] }, { type: "product", id: "velho", qty: 1 }];
  const item = (product_id, quantity, history_kind, extra) => ({ product_id, quantity, metadata: { history_kind, ...extra } });
  const rows = cartFromOrderItems(cart, [
    item(null, 2, "basket_mold", { basket_id: "b" }),
    item("arroz", 4, "basket_mold_component", { basket_id: "b", position_id: "p1" }),
    item("sal", 3, "basket_mold_component", { basket_id: "b", position_id: "p2" }),
    item("cafe", 1, "product"),
  ]);
  assert.equal(rows[0].qty, 2);
  assert.equal(rows[0].pricing_model, "x");
  assert.deepEqual(rows[0].components.map((row) => [row.product_id, row.quantity]), [["arroz", 2], ["sal", 1]]);
  assert.deepEqual(rows.slice(1), [{ id: "sal", qty: 1, type: "product" }, { id: "cafe", qty: 1, type: "product" }]);
});
