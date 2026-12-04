import assert from "node:assert/strict";
import test from "node:test";
import {
  ASK_MAX_AGE_MS, ASK_MIN_AGE_MS, FAR_FROM_SAVED_M, GPS_GOOD_ACCURACY_M, GPS_MAX_ACCURACY_M, LINK_MAX_AGE_MS, OPEN_ORDER_STATUSES,
  locationAckText, locationRequestTemplateComponents, locationRequestTemplateName, locationRequestText, locationSourceLabel,
  normalizeDeskLocation, numberKey, phoneVariants, pickSavedAddress, planLocationCheck, sameAddress, streetKey, sweepCandidates,
} from "../supabase/functions/_shared/delivery-location-v1.mjs";
import { pickLocatorEvidence } from "../supabase/functions/_shared/delivery-locator-v1.mjs";

const NOW = new Date("2026-12-04T15:00:00Z");
const minutesAgo = (minutes) => new Date(NOW.getTime() - minutes * 60000).toISOString();
const address = { street: "Rua das Flores", number: "102", district: "Jardim Cuiabá", city: "Cuiabá", state: "MT", postal_code: "78000-000" };
const saved = (extra = {}) => ({ id: "a1", street: "R. das Flores", number: "102", city: "Cuiabá", postal_code: "78000000", latitude: -15.6014, longitude: -56.0979, is_active: true, last_confirmed_at: "2026-11-20T10:00:00Z", ...extra });
const order = (extra = {}) => ({ id: "o1", customer_id: "c1", conversation_id: null, created_at: minutesAgo(10), delivery_address: address, ...extra });
const pin = (extra = {}) => ({ id: "p1", customer_id: "c1", direction: "inbound", latitude: -15.6, longitude: -56.1, captured_at: minutesAgo(30), ...extra });

test("GPS do entregador: coordenada válida, dentro do Brasil, com precisão que preste", () => {
  assert.deepEqual(normalizeDeskLocation({ latitude: "-15.6014", longitude: "-56.0979", accuracy_m: "12.34" }), { latitude: -15.6014, longitude: -56.0979, accuracy_m: 12.3 });
  assert.equal(normalizeDeskLocation({ latitude: -15.6, longitude: -56.1, accuracy_m: 0 }).accuracy_m, 0);
  const fail = (input, code) => assert.throws(() => normalizeDeskLocation(input), new RegExp(`^Error: ${code}$`));
  fail({}, "invalid_location_coordinates");
  fail({ latitude: "", longitude: -56.1, accuracy_m: 5 }, "invalid_location_coordinates");
  fail({ latitude: 0, longitude: 0, accuracy_m: 5 }, "invalid_location_coordinates");
  fail({ latitude: 95, longitude: -56.1, accuracy_m: 5 }, "invalid_location_coordinates");
  fail({ latitude: "abc", longitude: -56.1, accuracy_m: 5 }, "invalid_location_coordinates");
  fail({ latitude: 40.7, longitude: -74.0, accuracy_m: 5 }, "location_outside_service_area");   // Nova York: o celular não está no Brasil
  fail({ latitude: -15.6, longitude: -56.1 }, "invalid_location_accuracy");
  fail({ latitude: -15.6, longitude: -56.1, accuracy_m: -3 }, "invalid_location_accuracy");
  fail({ latitude: -15.6, longitude: -56.1, accuracy_m: GPS_MAX_ACCURACY_M + 1 }, "location_accuracy_too_low");
  assert.equal(normalizeDeskLocation({ latitude: -15.6, longitude: -56.1, accuracy_m: GPS_MAX_ACCURACY_M }).accuracy_m, GPS_MAX_ACCURACY_M);
  assert.ok(GPS_GOOD_ACCURACY_M < GPS_MAX_ACCURACY_M && FAR_FROM_SAVED_M > 0);
});

test("mesmo endereço: abreviação da rua, acento e maiúscula não importam; número e cidade importam", () => {
  assert.equal(streetKey("R. das FLORES"), "das flores");
  assert.equal(streetKey("Avenida Fernando Corrêa da Costa"), "fernando correa da costa");
  assert.equal(numberKey(" 102-A "), "102a");
  assert.equal(sameAddress(address, saved()), true);
  assert.equal(sameAddress({ ...address, street: "rua das flores", city: "CUIABA" }, saved()), true);
  assert.equal(sameAddress(address, saved({ number: "103" })), false);
  assert.equal(sameAddress(address, saved({ street: "Rua das Palmeiras" })), false);
  assert.equal(sameAddress(address, saved({ city: "Várzea Grande" })), false);
  assert.equal(sameAddress(address, saved({ postal_code: "78005-100" })), false);
  assert.equal(sameAddress(address, saved({ postal_code: null })), true, "sem CEP no cadastro não impede");
  assert.equal(sameAddress({ ...address, postal_code: "" }, saved()), true);
  // sem número não dá para garantir a casa
  assert.equal(sameAddress({ ...address, number: "s/n" }, saved({ number: "S/N" })), false);
  assert.equal(sameAddress({ ...address, number: "" }, saved({ number: "" })), false);
  assert.equal(sameAddress({ ...address, street: "" }, saved()), false);
  assert.equal(sameAddress(null, saved()), false);
});

test("endereço do cadastro com coordenada: ignora inativo e sem coordenada, prefere o confirmado mais recente", () => {
  const rows = [
    saved({ id: "sem-coord", latitude: null, longitude: null }),
    saved({ id: "inativo", is_active: false }),
    saved({ id: "antigo", last_confirmed_at: "2026-10-01T00:00:00Z" }),
    saved({ id: "novo", last_confirmed_at: "2026-12-01T00:00:00Z" }),
    saved({ id: "outro-numero", number: "9" }),
  ];
  assert.equal(pickSavedAddress(address, rows).id, "novo");
  assert.equal(pickSavedAddress(address, rows.slice(0, 2)), null);
  assert.equal(pickSavedAddress(address, []), null);
  assert.equal(pickSavedAddress(address, null), null);
});

test("pedido novo: primeiro o que já temos (pedido, cadastro, conversa); só então pede ao cliente", () => {
  // já tem o localizador no pedido
  assert.deepEqual(planLocationCheck({ order: order({ delivery_location_evidence_id: "e1" }), now: NOW }), { action: "has_point", via: "order_pin" });
  // endereço já ligado ao pedido e com coordenada
  assert.deepEqual(planLocationCheck({ order: order({ delivery_customer_address_id: "a1" }), savedAddresses: [saved()], now: NOW }), { action: "has_point", via: "linked_address" });
  // endereço do cadastro com o mesmo rua e número: liga
  assert.deepEqual(planLocationCheck({ order: order(), savedAddresses: [saved()], now: NOW }), { action: "link_address", address_id: "a1" });
  // pin do cliente nas últimas conversas
  const viaPin = planLocationCheck({ order: order(), savedAddresses: [saved({ number: "999" })], evidences: [pin()], now: NOW });
  assert.equal(viaPin.action, "link_pin");
  assert.equal(viaPin.evidence_id, "p1");
  // pin de outra pessoa, de outro pedido ou mais velho que 30 dias não serve
  for (const bad of [pin({ customer_id: "c9" }), pin({ order_id: "o0" }), pin({ direction: "outbound" }), pin({ captured_at: "2026-09-01T00:00:00Z" }), pin({ latitude: 0, longitude: 0 })]) {
    assert.equal(planLocationCheck({ order: order(), evidences: [bad], now: NOW }).action, "ask");
  }
  // nada encontrado: pede (só se o pedido chegou há pouco)
  assert.deepEqual(planLocationCheck({ order: order({ created_at: minutesAgo(10) }), now: NOW }), { action: "ask", askable: true });
  assert.deepEqual(planLocationCheck({ order: order({ created_at: minutesAgo(1) }), now: NOW }), { action: "ask", askable: false });
  assert.deepEqual(planLocationCheck({ order: order({ created_at: minutesAgo(60 * 7) }), now: NOW }), { action: "ask", askable: false });
  assert.deepEqual(planLocationCheck({ order: null, now: NOW }), { action: "ask", askable: false });
});

test("pin enviado em outra conversa com o mesmo celular também vale (cliente sem vínculo no cadastro)", () => {
  const stranger = pin({ customer_id: null, conversation_id: "conv-phone" });
  assert.equal(pickLocatorEvidence(order(), [stranger], NOW), null);
  const withPhoneConversation = order({ conversation_ids: ["conv-phone"] });
  assert.equal(pickLocatorEvidence(withPhoneConversation, [stranger], NOW).id, "p1");
  assert.equal(planLocationCheck({ order: withPhoneConversation, evidences: [stranger], now: NOW }).action, "link_pin");
  assert.equal(pickLocatorEvidence(order({ conversation_ids: ["outra"] }), [stranger], NOW), null);
});

test("ciclo de 5 minutos: olha pedido recém-chegado e quem já pediu e espera resposta; nunca pedido antigo", () => {
  const orders = [
    { id: "novo", created_at: minutesAgo(5) },
    { id: "antigo-nunca-pedido", created_at: minutesAgo(60 * 20) },
    { id: "antigo-esperando", created_at: minutesAgo(60 * 20) },
    { id: "antigo-respondido", created_at: minutesAgo(60 * 20) },
    { id: "muito-antigo", created_at: minutesAgo(60 * 60) },
    { id: "com-ponto", created_at: minutesAgo(5), delivery_location_evidence_id: "e1" },
    { id: "futuro", created_at: minutesAgo(-30) },
    { id: "data-ruim", created_at: "ontem" },
    { created_at: minutesAgo(5) },
  ];
  const events = [
    { order_id: "antigo-esperando", kind: "location_auto", status: "accepted" },
    { order_id: "antigo-respondido", kind: "location_auto", status: "accepted" },
    { order_id: "antigo-respondido", kind: "location_ack", status: "accepted" },
    { order_id: "muito-antigo", kind: "location_auto", status: "accepted" },
  ];
  const picked = sweepCandidates({ orders, events, now: NOW });
  assert.deepEqual(picked.map((item) => item.order.id), ["novo", "antigo-esperando"]);
  assert.equal(picked[0].asked, false);
  assert.equal(picked[1].asked, true);
  assert.equal(picked[1].acked, false);
  assert.ok(ASK_MIN_AGE_MS < ASK_MAX_AGE_MS && ASK_MAX_AGE_MS < LINK_MAX_AGE_MS);
});

test("mensagens ao cliente falam em localizador e ensinam o caminho no WhatsApp", () => {
  const text = locationRequestText({ name: "maria silva", code: "DC080" });
  assert.match(text, /^Olá, maria! Aqui é da Dona Antônia\./);
  assert.match(text, /pedido DC080/);
  assert.match(text, /localizador/);
  assert.match(text, /clipe \(📎\) › Localização › Enviar localização atual/);
  assert.doesNotMatch(locationRequestText({}), /pedido/);
  assert.match(locationRequestText({}), /^Olá! /);
  assert.equal(locationRequestTemplateName("1018"), "entregalocalizacao1018v1");
  assert.equal(locationRequestTemplateName("0975"), "entregalocalizacao0975v1");
  assert.deepEqual(locationRequestTemplateComponents({ name: "Maria Silva", code: "DC080" }), [{ type: "body", parameters: [{ type: "text", text: "Maria" }, { type: "text", text: "DC080" }] }]);
  assert.equal(locationRequestTemplateComponents({}).at(0).parameters[0].text, "cliente");
  assert.equal(locationAckText({ name: "Maria Silva" }), "Recebido, Maria! Já guardei o seu localizador para a entrega. Obrigado! 😊");
  assert.match(locationAckText({}), /^Recebido! /);
});

test("origem do ponto do Maps em palavras simples", () => {
  assert.equal(locationSourceLabel("customer_whatsapp", "2026-12-03T10:00:00Z"), "enviado pelo cliente · 03/12");
  assert.equal(locationSourceLabel("driver", "2026-11-28T10:00:00Z"), "salvo pelo entregador · 28/11");
  assert.equal(locationSourceLabel("address", ""), "do cadastro do cliente");
  assert.equal(locationSourceLabel("admin", "2026-12-01"), "confirmado pela loja · 01/12");
  assert.equal(locationSourceLabel("coisa-nova", null), "salvo no sistema");
});

test("celular com e sem o 9 depois do DDD", () => {
  assert.deepEqual(phoneVariants("+5565992807116").sort(), ["+556592807116", "+5565992807116"]);
  assert.deepEqual(phoneVariants("+556592807116").sort(), ["+556592807116", "+5565992807116"]);
  assert.deepEqual(phoneVariants("65992807116").sort(), ["+556592807116", "+5565992807116"]);
  assert.deepEqual(phoneVariants("6533211234"), ["+556533211234"], "telefone fixo não ganha o 9");
  assert.deepEqual(phoneVariants("123"), []);
  assert.deepEqual(phoneVariants(null), []);
});

test("status de pedido em aberto inclui pedido novo e pronto, e não inclui entregue nem cancelado", () => {
  for (const status of ["storefront_received", "confirmed", "processing", "ready", "out_for_delivery"]) assert.ok(OPEN_ORDER_STATUSES.includes(status), status);
  for (const status of ["delivered", "cancelled", "returned"]) assert.ok(!OPEN_ORDER_STATUSES.includes(status), status);
});
