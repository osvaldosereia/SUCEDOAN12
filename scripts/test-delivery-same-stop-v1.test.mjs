import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addressKey, sameStopOrders } from "../supabase/functions/_shared/delivery-same-stop-v1.mjs";

const day = (order) => order.day || "";
const base = { customer_id: "c1", status: "ready", day: "2026-12-07", delivery_address: { street: "Rua das Hortênsias", number: "308", neighborhood: "Centro" } };
const order = (extra) => ({ ...base, ...extra });

test("addressKey ignora acento, maiúscula e pontuação", () => {
  assert.equal(addressKey({ street: "Rua das Hortênsias.", number: "308", neighborhood: "CENTRO" }), addressKey({ street: "rua das hortensias", number: "308", neighborhood: "Centro" }));
  assert.equal(addressKey({}), "");
});

test("mesmo cliente, mesmo endereço e mesmo dia: devolve os outros pedidos abertos", () => {
  const current = order({ id: "a" });
  const others = sameStopOrders(current, [current, order({ id: "b" }), order({ id: "c", status: "out_for_delivery" })], day);
  assert.deepEqual(others.map((row) => row.id), ["b", "c"]);
});

test("não junta pedido de outro dia, outro endereço, outro cliente ou já entregue", () => {
  const current = order({ id: "a" });
  const candidates = [
    order({ id: "d", day: "2026-12-08" }),
    order({ id: "e", delivery_address: { street: "Rua Sete", number: "11", neighborhood: "Centro" } }),
    order({ id: "f", customer_id: "c2" }),
    order({ id: "g", status: "delivered" }),
    order({ id: "h", status: "cancelled" }),
  ];
  assert.deepEqual(sameStopOrders(current, candidates, day), []);
});

test("mesmo cadastro de endereço junta mesmo com o texto do endereço diferente", () => {
  const current = order({ id: "a", delivery_customer_address_id: "addr1" });
  const other = order({ id: "b", delivery_customer_address_id: "addr1", delivery_address: { street: "R. Hortênsias", number: "308A" } });
  assert.deepEqual(sameStopOrders(current, [other], day).map((row) => row.id), ["b"]);
});

test("pedido atual já entregue ou sem cliente não gera aviso", () => {
  assert.deepEqual(sameStopOrders(order({ id: "a", status: "delivered" }), [order({ id: "b" })], day), []);
  assert.deepEqual(sameStopOrders(order({ id: "a", customer_id: null }), [order({ id: "b", customer_id: null })], day), []);
});

test("servidor e app: o cartão traz same_stop e o app mostra o aviso", () => {
  const server = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
  const app = readFileSync(new URL("../site/entregador/order-desk.js", import.meta.url), "utf8");
  assert.match(server, /same_stop: await deskSameStop\(order\)/);
  assert.match(app, /odesk-banner is-multi/);
  assert.match(app, /\$\{banner\}\$\{failure\}\$\{multi\}\$\{eggs\}/);
});

test("alertas: migração fechada ao público e aba no Admin", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261205170000_site_alerts_v1.sql", import.meta.url), "utf8");
  const html = readFileSync(new URL("../site/admin/index.html", import.meta.url), "utf8");
  const admin = readFileSync(new URL("../site/admin/admin.js", import.meta.url), "utf8");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.site_alerts_v1 from public, anon, authenticated/);
  assert.match(html, /data-view="alerts"/);
  assert.match(html, /data-panel="alerts"/);
  assert.match(admin, /DonaAlertsAdmin\?\.load\(\)/);
});
