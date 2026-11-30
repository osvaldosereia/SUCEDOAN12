// Banco em memória e grade de cestas fictícia para os testes do Admin de cestas.
// Usado por scripts/test-admin-basket-grid-save.test.mjs.
export const BASKET_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const BASKET_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const TYPE_ARROZ = "11111111-1111-4111-8111-111111111111";
export const TYPE_FEIJAO = "22222222-2222-4222-8222-222222222222";
export const ARROZ_1 = "33333333-3333-4333-8333-333333333333";
export const ARROZ_2 = "44444444-4444-4444-8444-444444444444";
export const FEIJAO = "55555555-5555-4555-8555-555555555555";

// Banco em memória com o mínimo da API do supabase-js usada pelo site-admin-v1.
export function memoryDb(tables, rpcResults = {}) {
  const log = [];
  function builder(table) {
    const rows = tables[table] ||= [];
    const filters = [];
    let mode = "select";
    let payload = null;
    let rangeFrom = 0;
    let rangeTo = Infinity;
    let orderKey = null;
    let descending = false;
    const matches = (row) => filters.every((filter) => filter(row));
    const run = () => {
      if (mode === "insert") {
        const list = Array.isArray(payload) ? payload : [payload];
        list.forEach((row) => rows.push({ id: rows.length + 1, ...row }));
        log.push({ table, mode, payload: list });
        return { data: list, error: null };
      }
      if (mode === "update") {
        const changed = rows.filter(matches);
        changed.forEach((row) => Object.assign(row, payload));
        log.push({ table, mode, payload, count: changed.length });
        return { data: changed.map((row) => ({ ...row })), error: null };
      }
      if (mode === "upsert") {
        log.push({ table, mode, payload });
        return { data: payload, error: null };
      }
      if (mode === "delete") {
        const keep = rows.filter((row) => !matches(row));
        log.push({ table, mode, removed: rows.length - keep.length });
        rows.splice(0, rows.length, ...keep);
        return { data: [], error: null };
      }
      let result = rows.filter(matches);
      if (orderKey) result = result.slice().sort((a, b) => (a[orderKey] > b[orderKey] ? 1 : a[orderKey] < b[orderKey] ? -1 : 0) * (descending ? -1 : 1));
      result = result.slice(rangeFrom, rangeTo === Infinity ? undefined : rangeTo + 1);
      return { data: result.map((row) => ({ ...row })), error: null };
    };
    const query = {
      select() { return this; },
      eq(column, value) { filters.push((row) => String(row[column]) === String(value)); return this; },
      in(column, values) { const set = new Set(values.map(String)); filters.push((row) => set.has(String(row[column]))); return this; },
      lte(column, value) { filters.push((row) => row[column] <= value); return this; },
      order(column, options = {}) { if (!orderKey) { orderKey = column; descending = options.ascending === false; } return this; },
      range(from, to) { rangeFrom = from; rangeTo = to; return this; },
      limit(count) { rangeTo = rangeFrom + count - 1; return this; },
      insert(value) { mode = "insert"; payload = value; return this; },
      update(value) { mode = "update"; payload = value; return this; },
      upsert(value) { mode = "upsert"; payload = value; return this; },
      delete() { mode = "delete"; return this; },
      maybeSingle() { const result = run(); return Promise.resolve({ data: result.data?.[0] ?? null, error: null }); },
      single() { const result = run(); return Promise.resolve({ data: result.data?.[0] ?? null, error: null }); },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return query;
  }
  return {
    log,
    db: {
      from: builder,
      async rpc(name, args) {
        log.push({ rpc: name, args });
        return { data: rpcResults[name] ?? {}, error: null };
      },
      storage: { from: () => ({ upload: async () => ({}), getPublicUrl: () => ({ data: { publicUrl: "" } }), remove: async () => ({}) }) },
    },
  };
}

export function baseTables() {
  const product = (id, name, price, extra = {}) => ({ id, name, price, is_active: true, cost: 1, ...extra });
  const stock = (id, quantity, extra = {}) => ({ product_id: id, sellable_stock: quantity, is_active: true, price: 5, validity_date: "2099-01-01", ...extra });
  const checkout = (id, quantity) => ({ product_id: id, is_active: true, stock_authority: "supabase", ean_sellable_stock: quantity });
  return {
    basket_categories: [{ id: "category", slug: "cestas-completas" }],
    basket_templates: [
      { id: BASKET_A, name: "Grande", is_active: true, sort_order: 0, category_id: "category" },
      { id: BASKET_B, name: "Pequena", is_active: true, sort_order: 1, category_id: "category" },
    ],
    basket_molds: [
      { id: "mold-a", basket_id: BASKET_A, metadata: { site_admin_default_price_cents: 30000 } },
      { id: "mold-b", basket_id: BASKET_B, metadata: { site_admin_default_price_cents: 20000 } },
    ],
    site_basket_product_types: [
      { id: TYPE_ARROZ, title: "Arroz", session_id: TYPE_ARROZ, slot_order: 1, sort_order: 0 },
      { id: TYPE_FEIJAO, title: "Feijão", session_id: TYPE_FEIJAO, slot_order: 1, sort_order: 1 },
    ],
    site_basket_product_type_options: [
      { product_type_id: TYPE_ARROZ, product_id: ARROZ_1, sort_order: 0, metadata: {} },
      { product_type_id: TYPE_ARROZ, product_id: ARROZ_2, sort_order: 1, metadata: {} },
      { product_type_id: TYPE_FEIJAO, product_id: FEIJAO, sort_order: 0, metadata: {} },
    ],
    site_basket_product_type_quantities: [],
    site_basket_product_type_option_quantities: [
      { product_type_id: TYPE_ARROZ, product_id: ARROZ_1, basket_id: BASKET_A, quantity: 2 },
      { product_type_id: TYPE_ARROZ, product_id: ARROZ_1, basket_id: BASKET_B, quantity: 1 },
      { product_type_id: TYPE_ARROZ, product_id: ARROZ_2, basket_id: BASKET_A, quantity: 0 },
      { product_type_id: TYPE_ARROZ, product_id: ARROZ_2, basket_id: BASKET_B, quantity: 0 },
      { product_type_id: TYPE_FEIJAO, product_id: FEIJAO, basket_id: BASKET_A, quantity: 1 },
      { product_type_id: TYPE_FEIJAO, product_id: FEIJAO, basket_id: BASKET_B, quantity: 1 },
    ],
    products: [product(ARROZ_1, "Arroz A", 5), product(ARROZ_2, "Arroz B", 5.2), product(FEIJAO, "Feijão", 7)],
    storefront_product_sellable_stock_v1: [stock(ARROZ_1, 10), stock(ARROZ_2, 8), stock(FEIJAO, 4, { validity_date: "2020-01-01" })],
    storefront_ean_sellable_stock_v1: [checkout(ARROZ_1, 10), checkout(ARROZ_2, 8), checkout(FEIJAO, 4)],
    site_basket_grid_versions: [],
  };
}

