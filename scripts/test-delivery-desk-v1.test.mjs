import assert from "node:assert/strict";
import test from "node:test";
import {
  FAIL_REASONS, codeLooksValid, dateLabelBr, findPromoReply, firstName, hasEggs, isEggName, mapsUrl, nextDayFor, nextDeliveryDate,
  nextNoticeText, normalizeCode, normalizeText, parsePromoReply, phoneDisplay, phoneForCall, thanksInteractive, thanksTemplateComponents,
  thanksTemplateName, visibleItems,
} from "../supabase/functions/_shared/delivery-desk-v1.mjs";

test("código do pedido: maiúscula, minúscula e separadores não importam", () => {
  for (const typed of ["DC056", "dc056", "Dc056", " dc 056 ", "DC-056"]) assert.equal(normalizeCode(typed), "dc056");
  assert.equal(normalizeCode("DA-261005-9A64E0DF"), "da2610059a64e0df");
  assert.equal(codeLooksValid("dc"), false);
  assert.equal(codeLooksValid("dc056"), true);
});

test("busca sem acento nem maiúscula", () => {
  assert.equal(normalizeText("  AÇÚCAR  Cristal "), "acucar cristal");
  assert.equal(normalizeText("Pão de Açúcar"), "pao de acucar");
});

test("aviso de ovo: só ovo de verdade, não macarrão com ovos nem Ovomaltine", () => {
  assert.equal(isEggName("Ovo - 1 Duzia Unidade"), true);
  assert.equal(isEggName("OVO - 1 DUZIA"), true);
  assert.equal(isEggName("Ovos Brancos 30 un"), true);
  assert.equal(isEggName("Cartela com 30 Ovos"), true);
  assert.equal(isEggName("Macarrão Espaguete com Ovos QDelícia 500 g"), false);
  assert.equal(isEggName("Ovomaltine 400 g"), false);
  assert.equal(isEggName("Achocolatado Novo Sabor"), false);
  assert.equal(hasEggs([{ name: "Arroz 5 kg" }, { name: "Ovo - 1 Duzia Unidade" }]), true);
  assert.equal(hasEggs([{ name: "Macarrão com Ovos" }]), false);
});

test("lista de produtos esconde a linha da cesta quando há itens dentro dela", () => {
  const rows = [
    { name_snapshot: "Média Completa", quantity: 1, metadata: { history_kind: "basket_mold" } },
    { name_snapshot: "Arroz 5 kg", quantity: 2, metadata: { history_kind: "basket_mold_component" } },
    { name_snapshot: "Sabão", quantity: 1, metadata: { history_kind: "product" } },
  ];
  assert.deepEqual(visibleItems(rows), [{ name: "Arroz 5 kg", quantity: 2, image_url: null }, { name: "Sabão", quantity: 1, image_url: null }]);
  assert.deepEqual(visibleItems([rows[0]]), [{ name: "Média Completa", quantity: 1, image_url: null }]);
});

test("entregar no dia seguinte: pula domingo e feriado e parte de hoje ou da data marcada", () => {
  assert.equal(nextDeliveryDate("2026-12-04"), "2026-12-05");          // sexta -> sábado
  assert.equal(nextDeliveryDate("2026-12-07"), "2026-12-09");          // segunda -> quarta (08/12 a loja fecha)
  assert.equal(nextDeliveryDate("2026-12-05"), "2026-12-07");          // sábado -> segunda (pula domingo)
  assert.equal(nextDeliveryDate("2026-12-24"), "2026-12-26");          // véspera de Natal -> sábado (pula 25/12)
  assert.equal(nextDeliveryDate("2026-12-30"), "2026-12-31");          // 31/12 a loja abre
  assert.equal(nextDeliveryDate("2026-12-31"), "2027-01-04");          // fechada de 01 a 03/01 -> segunda
  assert.equal(nextDayFor("2026-12-01", "2026-12-04"), "2026-12-05");  // data antiga: parte de hoje
  assert.equal(nextDayFor("2026-12-04", "2026-12-04"), "2026-12-05");  // marcada para hoje
  assert.equal(nextDayFor("2026-12-10", "2026-12-04"), "2026-12-11");  // marcada para depois: dia seguinte a ela
  assert.equal(nextDayFor("", "2026-12-04"), "2026-12-05");
  assert.equal(dateLabelBr("2026-12-05"), "sábado, 05/12");
});

test("telefone para ligar com nono dígito e DDD", () => {
  assert.equal(phoneForCall("+556592807116"), "+5565992807116");   // cadastro antigo sem o 9
  assert.equal(phoneForCall("+5565992807116"), "+5565992807116");
  assert.equal(phoneForCall("65992807116"), "+5565992807116");
  assert.equal(phoneForCall("6533211234"), "+556533211234");        // fixo continua fixo
  assert.equal(phoneForCall("123"), "");
  assert.equal(phoneDisplay("+556592807116"), "(65) 99280-7116");
});

test("link do Maps só com coordenadas válidas", () => {
  assert.equal(mapsUrl(-15.6, -56.09), "https://www.google.com/maps/dir/?api=1&destination=-15.6,-56.09");
  assert.equal(mapsUrl(0, 0), "");
  assert.equal(mapsUrl(null, 5), "");
});

test("mensagens: próxima entrega e agradecimento com dois botões", () => {
  assert.equal(firstName("Maria Souza"), "Maria");
  assert.match(nextNoticeText({ name: "Maria Souza", code: "DC056" }), /^Olá, Maria! Sua cesta \(pedido DC056\) é a nossa próxima entrega e chega em alguns minutos\./);
  const interactive = thanksInteractive({ name: "Maria Souza" });
  assert.equal(interactive.type, "button");
  assert.deepEqual(interactive.action.buttons.map((b) => b.reply.title), ["Sim, pode enviar", "Agora não"]);
  for (const b of interactive.action.buttons) assert.ok(b.reply.title.length <= 20);
  assert.equal(thanksTemplateName("1018"), "entregaagradecimento1018v1");
  assert.deepEqual(thanksTemplateComponents("Maria Souza").map((c) => c.type), ["body", "button", "button"]);
});

test("resposta do cliente aos botões do agradecimento", () => {
  assert.equal(parsePromoReply("DAP:S"), "opt_in");
  assert.equal(parsePromoReply("DAP:N"), "opt_out");
  assert.equal(parsePromoReply("DA4:C:x"), null);
  const payload = (message) => ({ entry: [{ changes: [{ value: { messages: [message] } }] }] });
  assert.equal(findPromoReply(payload({ id: "w1", type: "button", button: { payload: "DAP:S", text: "Sim, pode enviar" } }), "w1"), "opt_in");
  assert.equal(findPromoReply(payload({ id: "w2", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "DAP:N" } } }), "w2"), "opt_out");
  assert.equal(findPromoReply(payload({ id: "w3", type: "text", text: { body: "DAP:S" } }), "w3"), null);
  assert.equal(findPromoReply(payload({ id: "w1", type: "button", button: { payload: "DAP:S" } }), "outro"), null);
});

test("motivos de não entrega usam códigos aceitos pelo banco", () => {
  assert.deepEqual(Object.keys(FAIL_REASONS), ["customer_absent", "customer_cancelled"]);
  assert.equal(FAIL_REASONS.customer_cancelled.code, "customer_refused");
  assert.equal(FAIL_REASONS.customer_cancelled.label, "Cliente cancelou o pedido");
});
