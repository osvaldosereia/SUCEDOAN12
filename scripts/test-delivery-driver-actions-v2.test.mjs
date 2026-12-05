import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const server = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../site/entregador/order-desk.js", import.meta.url), "utf8");

test("servidor: trocar pagamento, remover foto e pedir novo dia (1 a 5, sem domingo)", () => {
  assert.match(server, /action === "driver_set_payment"/);
  assert.match(server, /action === "driver_remove_address_photo"/);
  assert.match(server, /rescheduleDays < 1 \|\| rescheduleDays > 5/);
  assert.match(server, /getUTCDay\(\) !== 0/);
  assert.match(server, /payment_already_paid_ahead/);
});

test("aviso da entrega concluída vai para a seção Alertas do Admin, não para o WhatsApp, uma vez por parada", () => {
  assert.doesNotMatch(server, /STORE_ALERT_PHONE|STORE_ALERT_TEMPLATE|entregaconcluida1018v1/);
  assert.match(server, /delivery_store_alerts_v1"\)\.insert\(\{ stop_id: stopId/);
  assert.match(server, /from\("site_alerts_v1"\)\.insert\(\{\s+kind: "delivery_completed"/);
  assert.equal((server.match(/alertStoreDeliveredInBackground\(stopId, order, method, /g) || []).length, 2);
  assert.match(server, /action === "admin_alerts" && req\.method === "GET"/);
  assert.match(server, /action === "admin_alerts_read" && req\.method === "POST"/);
});

test("mesa de entregas: aviso de próxima entrega e pedido de localização saem pela conversa mais recente", () => {
  assert.match(server, /case "desk_notice_next"/);
  assert.match(server, /case "desk_ask_location"/);
  assert.match(server, /order\("last_inbound_at", \{ ascending: false \}\)/);
  assert.match(server, /const whatsapp = await noticeWhatsappAccount\(order\)/);
  assert.match(server, /sendTextViaMeta\(\{ accessToken: META_TOKEN, phoneNumberId: String\(target\.account\.phone_number_id\), toE164: target\.to/);
  assert.match(server, /return \{ requested: false, manual: true, reason: "outside_window" \}/);
  assert.match(app, /data-act="notice"/);
  assert.match(app, /data-act="ask-location"/);
});
