import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as r from "../supabase/functions/_shared/reports-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const today = "2026-12-05";
const at = (day, hour = 14) => `${day}T${String(hour).padStart(2, "0")}:00:00Z`;
const order = (id, day, total, extra = {}) => ({ id, order_number: "DC" + id, status: "ready", total, created_at: at(day), payment_method: "pix", source: "vitrine", basket_name_snapshot: "Pequena Completa", delivery_address: { district: "Centro", city: "Cuiabá" }, customer_id: "c1", customer_snapshot: { name: "Maria" }, ...extra });

test("dia e hora usam o horário de Cuiabá (UTC-4)", () => {
  assert.equal(r.dayKey("2026-12-06T02:30:00Z"), "2026-12-05");
  assert.equal(r.hourOf("2026-12-05T14:00:00Z"), 10);
  assert.equal(r.addDays("2026-12-31", 1), "2027-01-01");
});

test("período: padrão de 30 dias, troca datas invertidas e compara com o período anterior de mesmo tamanho", () => {
  const p = r.resolvePeriod("", "", today);
  assert.equal(p.days, 30);
  assert.equal(p.to, today);
  assert.equal(r.daysBetween(p.prev_to, p.from), 1);
  const swapped = r.resolvePeriod("2026-12-05", "2026-11-25", today);
  assert.equal(swapped.from, "2026-11-25");
});

test("vendas: totais, cancelados fora do faturamento, comparação e margem sem custos absurdos", () => {
  const period = r.resolvePeriod("2026-11-26", "2026-12-05", today);
  const orders = [order("1", "2026-12-05", 100), order("2", "2026-12-04", 200), order("3", "2026-11-20", 50), order("4", "2026-12-05", 999, { status: "cancelled" }), order("5", "2026-12-05", 5, { source: "system_canary" })];
  const items = [
    { order_id: "1", product_id: "a", quantity: 2, line_total: 50 },
    { order_id: "2", product_id: "b", quantity: 1, line_total: 10 },
  ];
  const products = new Map([["a", { id: "a", cost: 20 }], ["b", { id: "b", cost: 500 }]]);
  const s = r.salesReport({ orders, items, products, period });
  assert.deepEqual(s.totals, { orders: 2, revenue: 300, avg_ticket: 150 });
  assert.equal(s.previous_totals.orders, 1);
  assert.equal(s.cancelled.count, 1);
  assert.equal(s.daily.length, 10);
  assert.equal(s.margin.margin_pct, 20);
  assert.equal(s.margin.outliers, 1);
  assert.equal(s.payments[0].key, "pix");
});

test("ao vivo: hoje contra a mesma hora da semana passada e fila por status", () => {
  const now = "2026-12-05T15:30:00Z";
  const orders = [order("1", "2026-12-05", 100), order("2", "2026-11-28", 80), order("3", "2026-11-28", 60, { created_at: "2026-11-28T23:00:00Z" }), order("4", "2026-12-05", 40, { status: "confirmed" })];
  const live = r.liveReport({ orders, now });
  assert.equal(live.today.orders, 2);
  assert.equal(live.last_week_same_time.orders, 1);
  assert.equal(live.last_week_full_day.orders, 2);
  assert.equal(live.open_by_status.ready, 3);
  assert.equal(live.open_by_status.confirmed, 1);
  assert.equal(live.hours.length, 24);
});

test("clientes: segmentos, novos x que voltaram e fila de recompra", () => {
  const period = r.resolvePeriod("2026-11-26", "2026-12-05", today);
  const profiles = [
    { customer_id: "c1", segment: "fiel", orders_count: 5, total_spent: 1000, avg_ticket: 200, first_order_at: "2026-06-01T00:00:00Z", marketing_opt_in: true, birthday_month: 3, avg_days_between: 20 },
    { customer_id: "c2", segment: "novo", orders_count: 1, total_spent: 100, avg_ticket: 100, first_order_at: "2026-12-01T12:00:00Z", marketing_opt_in: false },
    { customer_id: "c3", segment: "nunca_comprou", orders_count: 0, total_spent: 0 },
  ];
  const orders = [order("1", "2026-12-04", 100, { customer_id: "c1" }), order("2", "2026-12-02", 100, { customer_id: "c2" })];
  const c = r.customersReport({ profiles, orders, period, repurchase: [{ status: "ready" }, { status: "ready" }, { status: "scheduled" }] });
  assert.deepEqual(c.period_customers, { new: 1, returning: 1 });
  assert.equal(c.repurchase_queue.ready, 2);
  assert.equal(c.birthday_months[2], 1);
  assert.equal(c.repeat_rate_pct, 50);
  assert.equal(c.segments.find((s) => s.segment === "nunca_comprou").customers, 1);
});

test("operação: taxa de falta na separação e itens que mais faltam", () => {
  const period = r.resolvePeriod("2026-11-26", "2026-12-05", today);
  const separations = [
    { completed_at: at("2026-12-03"), missing_items: [{ name: "Arroz", line_total: 26.9 }] },
    { completed_at: at("2026-12-03"), missing_items: [] },
    { completed_at: at("2026-12-04"), missing_items: [{ name: "Arroz", line_total: 26.9 }, { name: "Feijão", line_total: 8 }] },
  ];
  const o = r.operationsReport({ orders: [order("1", "2026-12-03", 100, { delivered_at: at("2026-12-04", 14) })], separations, stops: [], period });
  assert.equal(o.separation.total, 3);
  assert.equal(o.separation.missing_rate_pct, 66.7);
  assert.equal(o.separation.top_missing[0].name, "Arroz");
  assert.equal(o.separation.top_missing[0].times, 2);
  assert.equal(o.delivery_time.avg_hours, 24);
});

test("navegação: funil por visitante, origem e cliques sem dados de cadastro", () => {
  const period = r.resolvePeriod("2026-11-26", "2026-12-05", today);
  const ev = (visitor, event, extra = {}) => ({ visitor_id: visitor, session_id: visitor + "s", event, created_at: at("2026-12-05"), props: {}, utm: {}, ...extra });
  const b = r.behaviorReport({ period, events: [
    ev("v1", "page_view", { referrer_host: "l.instagram.com" }), ev("v1", "checkout_open"), ev("v1", "order_completed"),
    ev("v2", "page_view"), ev("v2", "click", { label: "Montar cesta" }), ev("v2", "click", { label: "(cadastro)" }),
  ] });
  assert.equal(b.visitors, 2);
  assert.equal(b.funnel.orders, 1);
  assert.equal(b.conversion_pct, 50);
  assert.equal(b.top_clicks.length, 1);
  assert.ok(b.sources.some((s) => s.name === "l.instagram.com"));
  assert.equal(r.behaviorReport({ period, events: [] }).has_data, false);
});

test("função de relatórios exige código do Admin, é só leitura e está no config", () => {
  const fn = read("supabase/functions/admin-reports-v1/index.ts");
  assert.match(fn, /verifyAdminRequest/);
  assert.match(fn, /req\.method !== "GET"/);
  assert.doesNotMatch(fn, /\.(insert|update|delete|upsert)\(/);
  assert.match(read("supabase/config.toml"), /\[functions\.admin-reports-v1\]\s+verify_jwt = false/);
});

test("Admin: menu e painel de relatórios, ficha do cliente e exportação", () => {
  const html = read("site/admin/index.html");
  assert.match(html, /data-view="reports"/);
  assert.match(html, /data-panel="reports"/);
  for (const tab of ["live", "sales", "products", "customers", "operations", "behavior"]) assert.ok(html.includes(`data-report-tab="${tab}"`), tab);
  assert.match(read("site/admin/admin.js"), /DonaReportsAdmin\?\.load\(\)/);
  const js = read("site/admin/reports-admin.js");
  assert.match(js, /api\("customer"/);
  assert.match(js, /data-export/);
  assert.match(js, /wa\.me/);
});
