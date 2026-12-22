import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
const ui = readFileSync(new URL("../site/admin/orders-admin.js", import.meta.url), "utf8");
const start = source.indexOf("async function sendOrderToCustomer");
const code = stripTypeScriptTypes(source.slice(start, source.indexOf("\n}\n", start) + 2));

function run({ order, row, reply, input = {}, resetOk = true }) {
  const calls = { fetch: [], updates: [] };
  const table = (name) => {
    let updating = false;
    const query = {
      select: () => query, eq: () => query,
      update: (patch) => { updating = true; calls.updates.push(patch); return query; },
      maybeSingle: async () => ({ data: updating ? (resetOk ? { id: "x" } : null) : name === "orders" ? order : row }),
    };
    return query;
  };
  const db = { from: table, rpc: async () => ({}) };
  const fetch = async (url, options) => { calls.fetch.push([url, JSON.parse(options.body)]); return { json: async () => reply }; };
  const fn = new Function("db", "fetch", "uuid", "clean", "SUPABASE_URL", "SERVICE_ROLE_KEY", code + "; return sendOrderToCustomer;")(
    db, fetch, (v) => v || "", (v) => String(v ?? ""), "https://x", "k");
  return fn({ order_id: "o1", ...input }).then((result) => ({ result, calls }));
}
const order = { id: "o1", status: "confirmed", checkout_snapshot: {} };
const old = new Date(Date.now() - 3600000).toISOString();
const sent = { ok: true, status: "sent" };

test("mensagem parada na fila é enviada pelo mesmo serviço do site", async () => {
  const { result, calls } = await run({ order, row: { id: "r", status: "pending", updated_at: old }, reply: sent });
  assert.equal(result.sent, true);
  assert.match(calls.fetch[0][0], /admin-orders-v1$/);
  assert.deepEqual(calls.fetch[0][1], { order_id: "o1", dispatch_scope: "admin_manual" });
});

test("já enviada só vai de novo com reenvio explícito e depois de 2 minutos", async () => {
  const row = { id: "r", status: "sent", sent_at: old, updated_at: old };
  assert.equal((await run({ order, row, reply: sent })).calls.fetch.length, 0);
  assert.equal((await run({ order, row, reply: sent, input: { resend: true } })).result.sent, true);
  const recent = { ...row, sent_at: new Date().toISOString() };
  assert.equal((await run({ order, row: recent, reply: sent, input: { resend: true } })).result.error, "order_message_just_sent");
});

test("não envia cancelado, com troca pendente, em envio ou alterado por outra tela", async () => {
  const row = { id: "r", status: "pending", updated_at: old };
  const cases = [
    { order: { ...order, status: "cancelled" }, row },
    { order: { ...order, checkout_snapshot: { pending_replacements: [{}] } }, row },
    { order, row: { ...row, status: "sending", updated_at: new Date().toISOString() } },
    { order, row, resetOk: false },
    { order, row: null },
  ];
  for (const item of cases) {
    const { result, calls } = await run({ ...item, reply: sent });
    assert.ok(result.error);
    assert.equal(calls.fetch.length, 0);
  }
});

test("falha e envio sem confirmação não aparecem como enviado", async () => {
  const row = { id: "r", status: "pending", updated_at: old };
  assert.equal((await run({ order, row, reply: { ok: false, status: "failed", error: "x" } })).result.error, "order_message_failed");
  assert.equal((await run({ order, row, reply: { ok: false, status: "failed", uncertain: true } })).result.error, "order_message_uncertain");
});

test("tela tem o botão e a rota existe", () => {
  assert.match(source, /action === "order_send_customer_message"/);
  assert.match(ui, /data-order-send-customer/);
  assert.match(ui, /Enviar pedido ao cliente/);
});
