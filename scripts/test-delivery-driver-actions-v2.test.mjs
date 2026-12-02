import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const server = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
const app = readFileSync(new URL("../site/entregador/driver.js", import.meta.url), "utf8");

test("servidor: trocar pagamento, remover foto e pedir novo dia (1 a 5, sem domingo)", () => {
  assert.match(server, /action === "driver_set_payment"/);
  assert.match(server, /action === "driver_remove_address_photo"/);
  assert.match(server, /rescheduleDays < 1 \|\| rescheduleDays > 5/);
  assert.match(server, /getUTCDay\(\) !== 0/);
  assert.match(server, /payment_already_paid_ahead/);
});

test("app: botões novos, finalizadas visíveis com etiqueta e aviso para a loja 0975", () => {
  assert.match(app, /data-open-pay/);
  assert.match(app, /driver_remove_address_photo/);
  assert.match(app, /reschedule_days/);
  assert.match(app, /5565998150975/);
  assert.match(app, /NÃO ENTREGUE/);
  assert.match(app, />ENTREGUE</);
  assert.ok(!/<details class="driver-closed">/.test(app));
});

test("localizador: sessão do entregador confirma o pin do cliente e o app não busca pelo endereço digitado", () => {
  assert.match(server, /async function driverSession\(driver: JsonRecord\) \{\s*\/\/[^\n]*\n\s*try \{ await autoLocateOrders\(\)/);
  assert.match(app, /Pedir localização/);
  assert.match(app, /Abrir no Maps/);
  assert.ok(!/Mapa pelo endereço digitado/.test(app));
});

test("aviso da entrega concluída vai para o 0975 só pelo canal 1018, uma vez por parada", () => {
  assert.match(server, /STORE_ALERT_PHONE = "\+5565998150975"/);
  assert.match(server, /STORE_ALERT_ACCOUNT_SLUG = "dona-antonia-1018"/);
  assert.match(server, /STORE_ALERT_TEMPLATE = "entregaconcluida1018v1"/);
  assert.match(server, /delivery_store_alerts_v1"\)\.insert\(\{ stop_id: stopId/);
  assert.equal((server.match(/alertStoreDeliveredInBackground\(stopId, order, method\)/g) || []).length, 2);
});

test("iniciar entrega: calcula o tempo pelo trajeto e o aviso sai pelo número da conversa mais recente", () => {
  assert.match(server, /action === "driver_eta"/);
  assert.match(server, /routeEta\(\{ from: \{ latitude, longitude \}, to, orsKey/);
  assert.match(server, /order\("last_inbound_at", \{ ascending: false \}\)/);
  assert.match(server, /const whatsapp = await noticeWhatsappAccount\(order\)/);
  assert.match(app, /data-start-eta/);
  assert.match(app, /Avisar o cliente/);
  assert.match(app, /driver_eta/);
});

test("pedir localização sai pelo app, pelo número com conversa aberta mais recente, com reserva manual", () => {
  assert.match(server, /action === "driver_ask_location"/);
  assert.match(server, /\.order\("last_inbound_at", \{ ascending: false \}\)/);
  assert.match(server, /sendTextViaMeta\(\{ accessToken: META_TOKEN, phoneNumberId: String\(target\.account\.phone_number_id\), toE164: target\.to/);
  assert.match(server, /return \{ requested: false, manual: true, reason: "outside_window" \}/);
  assert.match(app, /data-ask-location/);
  assert.match(app, /Fora da janela de 24 h\. Abrindo o seu WhatsApp/);
});
