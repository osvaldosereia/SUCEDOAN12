import assert from "node:assert/strict";
import test from "node:test";
import { fetchCustomerOrders, orderStatusLabel, pickCustomerOrders, summarizeCustomerOrder } from "../supabase/functions/_shared/ana-order-context-v1.mjs";
import { buildAnaDryRunInput, sanitizeCustomerOrders, ANA_DRY_RUN_INSTRUCTIONS } from "../supabase/functions/_shared/ana-policy-v1.mjs";
import { routeAnaMessage } from "../supabase/functions/_shared/ana-admin-config-v1.mjs";

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = new Date("2026-11-29T15:00:00Z"); // 11h em Cuiabá

test("situações em português claro, com entregue e cancelado vencendo o status", () => {
  assert.equal(orderStatusLabel({ status: "storefront_received" }), "Pedido recebido, aguardando confirmação da equipe");
  assert.equal(orderStatusLabel({ status: "ready" }), "Pedido separado, em expedição");
  assert.equal(orderStatusLabel({ status: "ready", delivered_at: "2026-11-28T10:00:00Z" }), "Pedido entregue");
  assert.equal(orderStatusLabel({ status: "ready", cancelled_at: "2026-11-28T10:00:00Z" }), "Pedido cancelado");
  assert.equal(orderStatusLabel({ status: "algo_novo" }), "Situação em atualização");
});

test("resumo do pedido leva só o que o cliente pode ver, sem endereço nem telefone", () => {
  const summary = summarizeCustomerOrder(
    { id: U(1), status: "confirmed", total: 349.4, phone_e164: "+5565999999999", payment_method: "pix" },
    { public_code: "DC044", final_total: 349.4, payment_label: "PIX", baskets: [{ name: "Média Completa" }],
      delivery: { delivery_date: "2026-11-30", delivery_label: "segunda-feira, 30/11/2026", street: "Rua 03, 34", district: "Centro" } },
    NOW);
  assert.equal(summary.code, "DC044");
  assert.equal(summary.status, "Pedido confirmado");
  assert.equal(summary.delivery_day, "amanhã");
  assert.equal(summary.payment, "PIX");
  assert.match(summary.total, /349,40/);
  assert.deepEqual(summary.baskets, ["Média Completa"]);
  assert.doesNotMatch(JSON.stringify(summary), /Rua 03|Centro|5565999999999/);
});

test("abertos primeiro, sem repetir, no máximo 3", () => {
  const rows = [
    { id: U(1), status: "ready", delivered_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z" },
    { id: U(2), status: "confirmed", created_at: "2026-11-20T00:00:00Z" },
    { id: U(3), status: "ready", delivered_at: "2026-11-25T00:00:00Z", created_at: "2026-11-25T00:00:00Z" },
    { id: U(4), status: "ready", delivered_at: "2026-11-27T00:00:00Z", created_at: "2026-11-27T00:00:00Z" },
    { id: U(2), status: "confirmed", created_at: "2026-11-20T00:00:00Z" },
  ];
  assert.deepEqual(pickCustomerOrders(rows).map((row) => row.id), [U(2), U(4), U(3)]);
});

function fakeDb({ conversation, orders = [], snapshots = [], fail = false }) {
  const calls = [];
  const query = (table) => {
    const state = { table, filters: {} };
    const chain = {
      select: () => chain,
      eq: (column, value) => { state.filters[column] = value; return chain; },
      in: (column, value) => { state.filters[column] = value; return chain; },
      gte: () => chain, order: () => chain, limit: () => chain,
      maybeSingle: async () => ({ data: table === "conversations" ? conversation : null, error: null }),
      then: (resolve) => {
        calls.push(state);
        if (fail) return resolve({ data: null, error: { message: "x" } });
        if (table === "orders") {
          const rows = orders.filter((row) => state.filters.customer_id ? row.customer_id === state.filters.customer_id : (state.filters.phone_e164 || []).includes(row.phone_e164));
          return resolve({ data: rows, error: null });
        }
        return resolve({ data: snapshots, error: null });
      },
    };
    return chain;
  };
  return { from: query, calls };
}

test("busca os pedidos do cliente vinculado e do mesmo número, nunca de outros", async () => {
  const db = fakeDb({
    conversation: { customer_id: U(9), wa_contact_e164: "+5565999999999" },
    orders: [
      { id: U(1), status: "confirmed", customer_id: U(9), phone_e164: "+5565911111111", created_at: "2026-11-28T00:00:00Z" },
      { id: U(2), status: "confirmed", customer_id: U(8), phone_e164: "+5565999999999", created_at: "2026-11-27T00:00:00Z" },
      { id: U(3), status: "confirmed", customer_id: U(7), phone_e164: "+5565988888888", created_at: "2026-11-29T00:00:00Z" },
    ],
    snapshots: [{ order_id: U(1), public_code: "AA001", snapshot: { final_total: 100, payment_label: "PIX", delivery: { delivery_date: "2026-11-29", delivery_label: "domingo" } } }],
  });
  const result = await fetchCustomerOrders(db, U(5), NOW);
  assert.deepEqual(result.map((order) => order.code || "?").sort(), ["?", "AA001"]);
  assert.equal(result.find((order) => order.code === "AA001").delivery_day, "hoje");
});

test("sem número nem cliente vinculado, ou com erro, a ANA não recebe pedido nenhum", async () => {
  assert.deepEqual(await fetchCustomerOrders(fakeDb({ conversation: { customer_id: null, wa_contact_e164: "" } }), U(5), NOW), []);
  assert.deepEqual(await fetchCustomerOrders(fakeDb({ conversation: { customer_id: U(9), wa_contact_e164: "+5565999999999" }, fail: true }), U(5), NOW), []);
  assert.deepEqual(await fetchCustomerOrders(fakeDb({ conversation: null }), "invalido", NOW), []);
});

test("a IA só recebe os campos permitidos dos pedidos", () => {
  const dirty = [{ code: "DC044", status: "Pedido confirmado", street: "Rua 03", phone: "+5565999999999", cpf: "123", total: "R$ 10,00", baskets: ["A", "B", "C", "D"] }];
  const clean = sanitizeCustomerOrders(dirty);
  assert.equal(clean.length, 1);
  assert.doesNotMatch(JSON.stringify(clean), /Rua 03|5565999999999|123/);
  assert.equal(clean[0].baskets.length, 3);
  const input = buildAnaDryRunInput({ inboundText: "cadê meu pedido?", operationalContext: { customer_orders: dirty } });
  assert.equal(input.operational_context.customer_orders[0].code, "DC044");
  assert.deepEqual(buildAnaDryRunInput({ inboundText: "oi" }).operational_context.customer_orders, []);
});

test("as instruções da ANA liberam customer_orders e proíbem inventar horário", () => {
  assert.match(ANA_DRY_RUN_INSTRUCTIONS, /customer_orders/);
  assert.match(ANA_DRY_RUN_INSTRUCTIONS, /Nunca informe horário de chegada/);
});

test("pergunta sobre o pedido deixa de ir direto para humano quando há pedido no contexto", () => {
  const configuration = {
    behavior: { tone: "cordial", emoji: "sparingly", conciseness: "short", first_greeting_enabled: true, first_greeting_link_mode: "normal", use_known_first_name_on_first_greeting: true },
    triggers: [], knowledge: [{ key: "a", title: "a", status: "published", content: "a" }], test_cases: [],
  };
  const text = "qual o valor do meu pedido";
  assert.equal(routeAnaMessage(configuration, text, "0975", { hasCustomerOrders: true }).path, "ai");
  const without = routeAnaMessage(configuration, text, "0975", {});
  assert.equal(without.path, "handoff");
  assert.equal(without.reason, "dynamic_data_requires_confirmation");
  assert.equal(routeAnaMessage(configuration, "quanto custa a cesta grande", "0975", { hasCustomerOrders: true }).path, "handoff");
});

test("o worker tem chave de emergência para desligar a consulta de pedido", async () => {
  const { readFileSync } = await import("node:fs");
  const worker = readFileSync(new URL("../supabase/functions/whatsapp-ana-worker-v1/index.ts", import.meta.url), "utf8");
  assert.match(worker, /ANA_ORDER_LOOKUP/);
  assert.match(worker, /return \[\];/);
  assert.doesNotMatch(worker, /await fetchCustomerOrders\(db,job/);
});
