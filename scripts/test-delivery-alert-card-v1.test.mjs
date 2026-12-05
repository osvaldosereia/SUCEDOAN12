import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { punctuality, customerOrderCounts } from "../supabase/functions/_shared/delivery-alert-card-v1.mjs";

test("pontualidade: no dia, atrasada e adiantada", () => {
  assert.deepEqual(punctuality("2026-12-05", "2026-12-05"), { kind: "on_time", days: 0 });
  assert.deepEqual(punctuality("2026-12-05", "2026-12-07"), { kind: "late", days: 2 });
  assert.deepEqual(punctuality("2026-12-05", "2026-12-04"), { kind: "early", days: 1 });
  assert.deepEqual(punctuality("", "2026-12-04"), { kind: "unknown", days: 0 });
  assert.deepEqual(punctuality("2026-12-05", ""), { kind: "unknown", days: 0 });
});

test("contagem de pedidos por cliente ignora cancelados e linhas sem cliente", () => {
  const counts = customerOrderCounts([
    { customer_id: "a", status: "delivered" }, { customer_id: "a", status: "ready" }, { customer_id: "a", status: "cancelled" },
    { customer_id: "b", status: "delivered" }, { customer_id: null, status: "delivered" },
  ]);
  assert.equal(counts.get("a"), 2);
  assert.equal(counts.get("b"), 1);
  assert.equal(counts.size, 2);
});

test("servidor: alerta guarda quem entregou e a lista traz os detalhes do pedido", () => {
  const server = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
  assert.match(server, /delivered_by: clean\(operator, 80\) \|\| null/);
  assert.match(server, /alertStoreDeliveredInBackground\(order\.id, order, method, caller\.label\)/);
  assert.match(server, /alerts: rows\.map\(\(row\) => \(\{ \.\.\.row, details: details\.get\(String\(row\.order_id\)\) \|\| null \}\)\)/);
});

test("card: botões de pedido, WhatsApp, ligar, mapa, copiar e lido, só com links seguros", () => {
  const js = readFileSync(new URL("../site/admin/alerts-admin.js", import.meta.url), "utf8");
  for (const act of ['data-alert-act="open"', 'data-alert-act="copy"', 'data-alert-act="read"']) assert.ok(js.includes(act), act);
  assert.match(js, /DonaOrdersAdmin\?\.openOrder\?\.\(alert\.order_id\)/);
  assert.match(js, /safeUrl\(d\.whatsapp_url, "https:\/\/wa\.me\/"\)/);
  assert.match(js, /safeUrl\(d\.maps_url, "https:\/\/"\)/);
});
