import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  consentLabel, dayLabel, filterOrders, gapLabel, groupByDay, monthLabel, normalizeSearch, phoneHref, purchaseLabel, shiftMonth, statusLabel, summarize,
} from "../site/admin/postsale-report.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

const orders = [
  { id: "1", order_number: "DC056", name: "José da Conceição", phone: "+5565998150975", day: "2026-12-04", created_at: "2026-12-04T13:00:00Z", total: 210, status: "delivered", customer_id: "c1", nth: 1, marketing_opt_in: true },
  { id: "2", order_number: "DC057", name: "Maria Souza", phone: "+5565991112222", day: "2026-12-04", created_at: "2026-12-04T15:30:00Z", total: 99.9, status: "ready", customer_id: "c2", nth: 3, previous_at: "2026-11-16T12:00:00Z", marketing_opt_in: false },
  { id: "3", order_number: "DC040", name: "Ana Lima", phone: "+5565993334444", day: "2026-12-02", created_at: "2026-12-02T12:00:00Z", total: 150, status: "delivered", customer_id: "c1", nth: 2, previous_at: "2026-11-20T12:00:00Z", marketing_opt_in: true },
  { id: "4", order_number: "DA-777", name: "Sem Cadastro", phone: "", day: "2026-12-02", created_at: "2026-12-02T16:00:00Z", total: 40, status: "processing", customer_id: null, nth: null, marketing_opt_in: null },
];

test("busca sem maiúscula, minúscula nem acento", () => {
  assert.equal(normalizeSearch("  JOSÉ   da  Conceição "), "jose da conceicao");
  assert.deepEqual(filterOrders(orders, { query: "JOSE" }).map((o) => o.id), ["1"]);
  assert.deepEqual(filterOrders(orders, { query: "conceição" }).map((o) => o.id), ["1"]);
  assert.deepEqual(filterOrders(orders, { query: "dc057" }).map((o) => o.id), ["2"]);
  assert.deepEqual(filterOrders(orders, { query: "da-777" }).map((o) => o.id), ["4"]);
});

test("busca só com números acha o código e o telefone", () => {
  assert.deepEqual(filterOrders(orders, { query: "056" }).map((o) => o.id), ["1"]);
  assert.deepEqual(filterOrders(orders, { query: "(65) 99111" }).map((o) => o.id), ["2"]);
  assert.deepEqual(filterOrders(orders, { query: "99" }).length, 0, "menos de 3 números não vira telefone");
});

test("filtros: primeira compra, recompra, aceitam promoções, entregues", () => {
  assert.deepEqual(filterOrders(orders, { filter: "first" }).map((o) => o.id), ["1"]);
  assert.deepEqual(filterOrders(orders, { filter: "repeat" }).map((o) => o.id), ["2", "3"]);
  assert.deepEqual(filterOrders(orders, { filter: "promo" }).map((o) => o.id), ["1", "3"]);
  assert.deepEqual(filterOrders(orders, { filter: "delivered" }).map((o) => o.id), ["1", "3"]);
  assert.equal(filterOrders(orders, { filter: "all" }).length, 4);
});

test("agrupa por dia, do mais recente ao mais antigo, com o total do dia", () => {
  const days = groupByDay(orders);
  assert.deepEqual(days.map((d) => d.day), ["2026-12-04", "2026-12-02"]);
  assert.equal(days[0].label, "sex, 04/12");
  assert.equal(days[0].total, 309.9);
  assert.deepEqual(days[0].orders.map((o) => o.id), ["2", "1"], "compra mais recente primeiro");
  assert.equal(days[1].total, 190);
});

test("resumo do mês", () => {
  assert.deepEqual(summarize(orders), { orders: 4, total: 499.9, customers: 3, firstPurchases: 1, repeatPurchases: 2, delivered: 2 });
  assert.deepEqual(summarize([]), { orders: 0, total: 0, customers: 0, firstPurchases: 0, repeatPurchases: 0, delivered: 0 });
});

test("meses e dias em português", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-05", 0), "2026-05");
  assert.equal(monthLabel("2026-12"), "dezembro de 2026");
  assert.equal(dayLabel("2026-12-04"), "sex, 04/12");
  assert.equal(dayLabel("lixo"), "");
});

test("rótulos da compra, do intervalo, da autorização e do telefone", () => {
  assert.equal(purchaseLabel(orders[0]), "1ª compra");
  assert.equal(purchaseLabel(orders[1]), "3ª compra");
  assert.equal(purchaseLabel(orders[3]), "");
  assert.equal(gapLabel(orders[1]), "anterior há 18 dias");
  assert.equal(gapLabel(orders[0]), "");
  assert.equal(gapLabel({ nth: 2, created_at: "2026-12-04T12:00:00Z", previous_at: "2026-12-03T12:00:00Z" }), "anterior há 1 dia");
  assert.deepEqual(consentLabel(orders[0]), { kind: "yes", text: "Aceita promoções" });
  assert.deepEqual(consentLabel(orders[1]), { kind: "no", text: "Sem promoções" });
  assert.deepEqual(consentLabel(orders[3]), { kind: "unknown", text: "" });
  assert.equal(statusLabel("out_for_delivery"), "Em entrega");
  assert.equal(phoneHref("+5565998150975"), "tel:+5565998150975");
  assert.equal(phoneHref("65998150975"), "tel:+5565998150975");
  assert.equal(phoneHref("123"), "");
});

test("aba Pós-venda: menu, painel, script e atalhos do Admin", () => {
  const html = read("site/admin/index.html");
  assert.match(html, /data-view="postsale"/);
  assert.match(html, /data-panel="postsale"/);
  for (const id of ["postsale-month", "postsale-summary", "postsale-search", "postsale-filter", "postsale-days", "postsale-status"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /<script type="module" src="postsale-admin\.js\?v=\d+"><\/script>/);
  assert.match(html, /postsale-admin\.css\?v=\d+/);
  const admin = read("site/admin/admin.js");
  assert.match(admin, /postsale: "Pós-venda"/);
  assert.match(admin, /name === "postsale"\) window\.DonaPostsaleAdmin\?\.load\(\)/);
  assert.match(admin, /window\.DonaAdminOpenCustomer = openCustomer/);
  const page = read("site/admin/postsale-admin.js");
  assert.match(page, /DonaAdminSetView\?\.\("customers"\)/);
  assert.match(page, /DonaOrdersAdmin\.openOrder/);
  assert.match(page, /openOrderConversation/);
  assert.match(page, /action", "postsale_report"/);
});

test("servidor: relatório do mês vem do banco, só para o Admin", () => {
  const site = read("supabase/functions/site-admin-v1/index.ts");
  assert.match(site, /action === "postsale_report"\) result = await postsaleReport\(input\)/);
  assert.match(site, /db\.rpc\("ops_postsale_report_v1", \{ p_from: from, p_to: to \}\)/);
  const migration = read("supabase/migrations/20261204100000_delivery_desk_v1.sql");
  assert.match(migration, /grant execute on function public\.ops_postsale_report_v1\(date, date\) to service_role/);
  assert.match(migration, /revoke all on function public\.ops_postsale_report_v1\(date, date\) from public, anon, authenticated/);
});
