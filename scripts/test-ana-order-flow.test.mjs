import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  addressConfirmMessage, advanceOrderFlow, basketListMessage, compareBasketsText, deliveryButtonsMessage, deliveryTitle, explainSubmitError,
  cleanComplement, fetchBasketDetail, formatAddress, formatBasketProducts, isOrderReply, isServiceCity, orderConfirmedText, ordersAllowed, ordersMode,
  parseOrderReply, paymentButtonsMessage, paymentDetail, submitChatOrder, summaryMessage,
} from "../supabase/functions/_shared/ana-order-flow-v1.mjs";

const CATALOG = [
  { id: "4069e5be-10bf-4f5a-9b39-ebcce77cd9a9", key: "economica", name: "Econômica", price: "R$ 89,90", price_cents: 8990, available: true },
  { id: "4084fff0-3f1a-450e-83c3-4df434359595", key: "grande", name: "Grande", price: "R$ 410,00", price_cents: 41000, available: true },
  { id: "970ddaa6-984d-4540-b45a-80b604ee3b0a", key: "media", name: "Média", price: "R$ 340,00", price_cents: 34000, available: false },
];
const OPTIONS = [
  { date: "2026-12-01", label: "terça-feira, 01/12/2026" }, { date: "2026-12-02", label: "quarta-feira, 02/12/2026" }, { date: "2026-12-03", label: "quinta-feira, 03/12/2026" }, { date: "2026-12-04", label: "sexta-feira, 04/12/2026" },
];
const ADDRESS = { id: "11111111-1111-4111-8111-111111111111", street: "Rua das Flores", number: "123", complement: "Casa", neighborhood: "Centro", city: "Cuiabá", state: "MT" };
const CONVERSATION = { id: "735fccf1-d746-4e44-aaf9-62484ec79b75", customer_id: null, wa_contact_e164: "+5565984491018" };
const NOW = new Date("2026-11-30T14:00:00Z");

// Banco de mentira só com o que o fluxo usa em ana_order_drafts_v1.
function fakeDb() {
  const rows = [];
  let seq = 0;
  const matches = (row, filters) => filters.every(([key, value]) => row[key] === value);
  const builder = (action, payload) => {
    const filters = [];
    const chain = {
      eq(key, value) { filters.push([key, value]); return chain; },
      select() { return chain; },
      gte() { return chain; },
      limit() { return chain; },
      maybeSingle() {
        if (action === 'insert') { const row = { id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, status: 'open', step: 'basket', ...payload }; rows.push(row); return Promise.resolve({ data: { ...row }, error: null }); }
        const found = rows.find((row) => matches(row, filters));
        return Promise.resolve({ data: found ? { ...found } : null, error: null });
      },
      then(resolve) {
        let data = null;
        if (action === 'update') {
          const hit = rows.filter((row) => matches(row, filters));
          hit.forEach((row) => Object.assign(row, payload));
          data = hit.map((row) => ({ id: row.id }));
        }
        resolve({ data, error: null });
      },
    };
    return chain;
  };
  return { rows, from: () => ({ select: () => builder('select'), update: (payload) => builder('update', payload), insert: (payload) => builder('insert', payload) }) };
}

function makeDeps(overrides = {}) {
  const sent = { interactive: [], text: [] };
  const deps = {
    catalog: async () => CATALOG, deliveryOptions: async () => OPTIONS, address: async () => ADDRESS,
    basketDetail: async (id) => ({ id, name: "x", items: [{ name: "Arroz 5 kg Rei", quantity: 4 }, { name: "Feijão 1 kg", quantity: 2 }] }),
    createOrder: async () => ({ ok: true, order_id: "22222222-2222-4222-8222-222222222222", order_code: "DC07", public_url: "https://www.donaantonia.com.br/pedido/ABC" }),
    siteLink: async () => "https://www.donaantonia.com.br/site/?catalog_code=1234",
    sendInteractive: async (message) => { sent.interactive.push(message); return { ok: true }; },
    sendText: async (text) => { sent.text.push(text); return true; },
    ...overrides,
  };
  return { deps, sent };
}

test("códigos dos botões e chave ANA_ORDERS (desligada por padrão)", () => {
  assert.deepEqual(parseOrderReply("ana:o:b:grande"), { action: "basket", value: "grande" });
  assert.deepEqual(parseOrderReply("ana:o:pick:grande"), { action: "pick", value: "grande" });
  assert.deepEqual(parseOrderReply("ana:o:cmp"), { action: "compare" });
  assert.deepEqual(parseOrderReply("ana:o:d:2026-12-01"), { action: "delivery", value: "2026-12-01" });
  assert.deepEqual(parseOrderReply("ana:o:p:pix"), { action: "payment", value: "pix" });
  assert.equal(parseOrderReply("ana:o:p:cheque").action, "");
  assert.equal(parseOrderReply("ana:o:d:amanhã").action, "");
  assert.equal(isOrderReply("ana:o:ok"), true);
  assert.equal(isOrderReply("ana:pedido"), false);
  assert.equal(ordersMode(undefined), "off");
  assert.equal(ordersAllowed({ mode: "off", phone: "+5565984491018", testNumbers: "65984491018" }), false);
  assert.equal(ordersAllowed({ mode: "test", phone: "+5565984491018", testNumbers: "65984491018" }), true);
  assert.equal(ordersAllowed({ mode: "test", phone: "+5565911112222", testNumbers: "65984491018" }), false);
  assert.equal(ordersAllowed({ mode: "on", phone: "+5565911112222", testNumbers: "" }), true);
});

test("endereço: complemento com campos vazios não aparece, com valor continua", () => {
  assert.equal(cleanComplement("Quadra: . Frente: ."), "");
  assert.equal(cleanComplement("Quadra: 5 Frente: ."), "Quadra: 5");
  assert.equal(cleanComplement("Casa 2"), "Casa 2");
  assert.equal(cleanComplement(null), "");
  assert.equal(formatAddress({ ...ADDRESS, complement: "Quadra: . Frente: ." }), "Rua das Flores, 123 – Centro – Cuiabá/MT");
});

test("lista de cestas: só disponíveis, com preço, mais a opção de pedir pelo site", () => {
  const list = basketListMessage(CATALOG);
  const rows = list.action.sections[0].rows;
  assert.deepEqual(rows.map((row) => row.id), ["ana:o:b:economica", "ana:o:b:grande", "ana:o:cmp", "ana:o:site"]);
  assert.match(rows[1].description, /R\$ 410,00/);
  assert.equal(basketListMessage([]), null);
  assert.equal(basketListMessage([{ ...CATALOG[0], available: false }]), null);
});

test("datas (3 primeiras), endereço, pagamento e resumo respeitam os limites da Meta", () => {
  assert.equal(deliveryTitle("2026-12-01"), "ter 01/12");
  const dates = deliveryButtonsMessage(OPTIONS, "Grande");
  assert.equal(dates.action.buttons.length, 3);
  assert.equal(deliveryButtonsMessage([], "Grande"), null);
  assert.equal(formatAddress(ADDRESS), "Rua das Flores, 123 – Casa – Centro – Cuiabá/MT");
  assert.equal(addressConfirmMessage(ADDRESS).action.buttons.length, 2);
  assert.deepEqual(paymentButtonsMessage().action.buttons.map((b) => b.reply.title), ["Dinheiro", "Cartão de crédito", "Pix"]);
  const summary = summaryMessage({ basket_name: "Grande", price_label: "R$ 410,00", delivery_label: "terça-feira, 01/12/2026", address_text: formatAddress(ADDRESS), payment_method: "PIX" });
  assert.match(summary.body.text, /Cesta Grande: R\$ 410,00/);
  assert.match(summary.body.text, /Sem taxa de entrega/);
  assert.deepEqual(summary.action.buttons.map((b) => b.reply.id), ["ana:o:ok", "ana:o:alt", "ana:o:human"]);
  assert.equal(isServiceCity("Várzea Grande"), true);
  assert.equal(isServiceCity("Cuiabá"), true);
  assert.equal(isServiceCity("Rondonópolis"), false);
});

test("fluxo completo: ver a cesta → escolher → data → endereço → pagamento → resumo → confirmar cria o pedido", async () => {
  const db = fakeDb();
  let created = 0;
  const { deps, sent } = makeDeps({ createOrder: async (draft) => { created += 1; assert.equal(draft.price_cents, 41000); assert.equal(draft.payment_method, "PIX"); return { ok: true, order_id: "22222222-2222-4222-8222-222222222222", order_code: "DC07", public_url: "https://www.donaantonia.com.br/pedido/ABC" }; } });
  const run = (replyId) => advanceOrderFlow({ db, conversation: CONVERSATION, replyId, deps, now: NOW });
  assert.equal((await run("ana:o:start")).step, "basket");
  // ver os produtos da cesta (texto) e a pergunta "quer esta cesta?"
  assert.equal((await run("ana:o:b:grande")).step, "basket");
  assert.match(sent.text.at(-1), /Cesta Grande – R\$ 410,00\nVem com:\n• Arroz 5 kg Rei \(4\)\n• Feijão 1 kg \(2\)/);
  assert.deepEqual(sent.interactive.at(-1).action.buttons.map((b) => b.reply.id), ["ana:o:pick:grande", "ana:o:start", "ana:o:human"]);
  assert.equal(db.rows.at(-1).basket_id ?? null, null);
  assert.equal((await run("ana:o:pick:grande")).step, "delivery");
  assert.equal((await run("ana:o:d:2026-12-02")).step, "address");
  assert.equal((await run("ana:o:a:ok")).step, "payment");
  assert.equal((await run("ana:o:p:pix")).step, "summary");
  assert.equal(db.rows.at(-1).basket_name, "Grande");
  assert.equal(db.rows.at(-1).price_cents, 41000);
  assert.equal(db.rows.at(-1).delivery_date, "2026-12-02");
  assert.equal(db.rows.at(-1).status, "open");
  assert.equal(created, 0);
  const confirm = await run("ana:o:ok");
  assert.equal(confirm.step, "confirmed");
  assert.equal(confirm.reason, "order_confirmed");
  assert.equal(created, 1);
  assert.equal(db.rows.at(-1).status, "confirmed");
  assert.equal(db.rows.at(-1).order_code, "DC07");
  assert.match(sent.text.at(-1), /Pedido confirmado! ✅ Seu pedido é o DC07\. Já enviei para separação e em breve um atendente entrará em contato/);
  // toque repetido em "Confirmar": não cria outro pedido
  const again = await run("ana:o:ok");
  assert.equal(again.reason, "order_already_confirmed");
  assert.equal(created, 1);
});

test("comparar cestas mostra preço e quantidade de produtos e volta para a lista", async () => {
  const db = fakeDb();
  const { deps, sent } = makeDeps();
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  const result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:cmp", deps, now: NOW });
  assert.equal(result.step, "basket");
  assert.match(sent.text.at(-1), /Comparando as cestas:\n• Econômica: R\$ 89,90 – 2 produtos \(6 unidades\)\n• Grande: R\$ 410,00 – 2 produtos \(6 unidades\)/);
  assert.equal(sent.interactive.at(-1).type, "list");
});

test("produtos da cesta: cabe em 1200 caracteres e avisa quando corta", () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ name: "Produto número " + i + " de teste do catálogo", quantity: 2 }));
  const text = formatBasketProducts({ name: "Grande", price: "R$ 410,00", items });
  assert.ok(text.length <= 1200, String(text.length));
  assert.match(text, /… e mais \d+ itens \(todos no site\)$/);
  const short = formatBasketProducts({ name: "Mini", price: "R$ 180,00", items: [{ name: "Arroz", quantity: 1 }] });
  assert.equal(short, "Cesta Mini – R$ 180,00\nVem com:\n• Arroz");
  assert.match(compareBasketsText([{ name: "Mini", price: "R$ 180,00", items: [{ name: "A", quantity: 2 }, { name: "B", quantity: 3 }] }]), /Mini: R\$ 180,00 – 2 produtos \(5 unidades\)/);
});

test("confirmar: erros do site nunca duplicam pedido e sempre dão um caminho", async () => {
  const toSummary = async (createOrder) => {
    const db = fakeDb(); const made = makeDeps({ createOrder });
    const run = (replyId) => advanceOrderFlow({ db, conversation: CONVERSATION, replyId, deps: made.deps, now: NOW });
    for (const id of ["ana:o:start", "ana:o:pick:grande", "ana:o:d:2026-12-02", "ana:o:a:ok", "ana:o:p:pix"]) await run(id);
    return { db, run, ...made };
  };
  // valor mudou: mostra o novo total e pede nova confirmação
  let t = await toSummary(async () => ({ ok: false, error: "checkout_price_changed", actual_total_cents: 43000 }));
  let result = await t.run("ana:o:ok");
  assert.equal(result.step, "summary");
  assert.match(t.sent.interactive.at(-1).body.text, /R\$ 430,00/);
  assert.equal(t.db.rows.at(-1).status, "open");
  assert.equal(t.db.rows.at(-1).price_cents, 43000);
  // cesta acabou: volta para a lista
  t = await toSummary(async () => ({ ok: false, error: "stock_conflict" }));
  result = await t.run("ana:o:ok");
  assert.equal(result.step, "basket");
  // data indisponível: volta para as datas
  t = await toSummary(async () => ({ ok: false, error: "delivery_date_unavailable" }));
  result = await t.run("ana:o:ok");
  assert.equal(result.step, "delivery");
  // resposta incerta (timeout): não tenta de novo, equipe confere
  t = await toSummary(async () => ({ ok: false, error: "submit_uncertain", uncertain: true }));
  result = await t.run("ana:o:ok");
  assert.equal(result.handoff, true);
  assert.equal(result.reason, "order_submit_uncertain");
  assert.equal(t.db.rows.at(-1).status, "confirmed");
  // outro erro (ex.: limite de tentativas): equipe
  t = await toSummary(async () => ({ ok: false, error: "rate_limited" }));
  result = await t.run("ana:o:ok");
  assert.equal(result.reason, "order_submit_failed");
  assert.equal(explainSubmitError("delivery_date_unavailable"), "date");
  assert.equal(explainSubmitError("qualquer"), "human");
});

test("criação do pedido usa o mesmo caminho do site: composição padrão, total esperado e origem do WhatsApp", async () => {
  const calls = [];
  const detailBody = { ok: true, basket: { id: "4084fff0-3f1a-450e-83c3-4df434359595", name: "Grande", display_price_cents: 41000, composition_number: 1 }, items: [
    { position_id: "p1", product_id: "a1", name: "Arroz", quantity: 4, selected_options: [{ product_id: "a1", quantity: 4, name: "Arroz 5 kg" }] },
    { position_id: "p2", product_id: "b2", name: "Feijão", quantity: 2, selected_options: [] },
  ] };
  const fetchFn = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    if (String(url).includes("action=basket&")) return new Response(JSON.stringify(detailBody), { status: 200 });
    return new Response(JSON.stringify({ ok: true, order_id: "22222222-2222-4222-8222-222222222222", order_number: "DC07", order_public_url: "https://x/p/1" }), { status: 200 });
  };
  const draft = { basket_id: "4084fff0-3f1a-450e-83c3-4df434359595", price_cents: 41000, payment_method: "PIX", delivery_date: "2026-12-02", address_id: ADDRESS.id };
  const result = await submitChatOrder({ baseUrl: "https://abc.supabase.co", fetchFn, draft, conversation: CONVERSATION, storeLine: "0975" });
  assert.deepEqual(result, { ok: true, order_id: "22222222-2222-4222-8222-222222222222", order_code: "DC07", public_url: "https://x/p/1" });
  const payload = calls.at(-1).body;
  assert.match(calls.at(-1).url, /action=submit_order$/);
  assert.equal(payload.expected_total_cents, 41000);
  assert.equal(payload.whatsapp_origin, "0975");
  assert.equal(payload.marketing_context.campaign, "ana_chat");
  assert.equal(payload.items[0].type, "basket_mold");
  assert.deepEqual(payload.items[0].components.map((c) => c.position_id), ["p1", "p2"]);
  assert.equal(payload.items[0].components[0].options[0].quantity, 4);
  assert.equal(payload.delivery_customer_address_id, ADDRESS.id);
  // se o preço do site mudou desde o resumo, não envia nada
  calls.length = 0;
  const changed = await submitChatOrder({ baseUrl: "https://abc.supabase.co", fetchFn, draft: { ...draft, price_cents: 40000 }, conversation: CONVERSATION, storeLine: "1018" });
  assert.equal(changed.error, "checkout_price_changed");
  assert.equal(changed.actual_total_cents, 41000);
  assert.equal(calls.some((call) => /submit_order/.test(call.url)), false);
  // timeout ou erro do servidor = incerto (não repete)
  const uncertain = await submitChatOrder({ baseUrl: "https://abc.supabase.co", draft, conversation: CONVERSATION, fetchFn: async (url) => { if (String(url).includes("action=basket&")) return new Response(JSON.stringify(detailBody), { status: 200 }); throw new Error("timeout"); } });
  assert.equal(uncertain.uncertain, true);
  assert.equal((await fetchBasketDetail({ baseUrl: "http://inseguro", basketId: draft.basket_id })), null);
  assert.match(orderConfirmedText({ code: "DC07" }), /Pedido confirmado! ✅ Seu pedido é o DC07/);
});

test("segurança do fluxo: preço só do catálogo, cesta indisponível, data fora da lista, botão fora de ordem e rascunho vencido", async () => {
  // cesta indisponível ou inventada volta para a lista
  let db = fakeDb(); let { deps, sent } = makeDeps();
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  let result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:pick:media", deps, now: NOW });
  assert.equal(result.step, "basket");
  assert.equal(db.rows.at(-1).basket_id ?? null, null);
  // data fora das 3 primeiras opções é recusada e a pergunta é repetida
  db = fakeDb(); ({ deps, sent } = makeDeps());
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:pick:grande", deps, now: NOW });
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:d:2026-12-04", deps, now: NOW });
  assert.equal(result.step, "delivery");
  assert.equal(db.rows.at(-1).delivery_date ?? null, null);
  // pagamento sem passar pelo endereço recomeça pela cesta
  db = fakeDb(); ({ deps, sent } = makeDeps());
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:p:pix", deps, now: NOW });
  assert.equal(result.step, "basket");
  // rascunho vencido (mais de 2 h): recomeça
  db = fakeDb(); ({ deps, sent } = makeDeps());
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  const later = new Date(NOW.getTime() + 3 * 3600000);
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:d:2026-12-02", deps, now: later });
  assert.equal(result.step, "basket");
  assert.equal(db.rows.filter((row) => row.status === "open").length, 1);
});

test("quando só uma pessoa resolve: sem endereço, endereço fora de Cuiabá/Várzea Grande, falha no envio e botão de atendente", async () => {
  let db = fakeDb(); let { deps } = makeDeps({ address: async () => null });
  for (const id of ["ana:o:start", "ana:o:pick:grande"]) await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: id, deps, now: NOW });
  let result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:d:2026-12-01", deps, now: NOW });
  assert.equal(result.step, "address");
  assert.deepEqual(db.rows.at(-1).address_id ?? null, null);

  db = fakeDb(); ({ deps } = makeDeps({ address: async () => ({ ...ADDRESS, city: "Rondonópolis" }) }));
  for (const id of ["ana:o:start", "ana:o:pick:grande"]) await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: id, deps, now: NOW });
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:d:2026-12-01", deps, now: NOW });
  assert.equal(result.handoff, true);
  assert.equal(result.reason, "order_address_outside_area");

  db = fakeDb(); ({ deps } = makeDeps({ sendInteractive: async () => ({ ok: false, error: "meta_timeout", uncertain: true }) }));
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  assert.equal(result.handoff, true);
  assert.equal(result.reason, "order_send_uncertain");

  db = fakeDb(); ({ deps } = makeDeps({ catalog: async () => [] }));
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  assert.equal(result.step, "site");

  db = fakeDb(); ({ deps } = makeDeps());
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:human", deps, now: NOW });
  assert.equal(result.handoff, true);
  assert.equal(result.reason, "order_human");
});

test("worker e banco: criar pedido só com ANA_ORDERS, sem ela vira só consulta, e a tabela é restrita", () => {
  const worker = readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8");
  assert.match(worker, /featureMode\(db,'ANA_ORDERS'\)/);
  assert.match(worker, /if\(await ordersEnabledFor\(db,job\)\)return await handleOrderReply/);
  assert.match(worker, /handleOrderReply\(db,job,replyId,meta,model,true\)/);
  assert.match(worker, /order_send_uncertain/);
  const file = readdirSync("supabase/migrations").find((name) => name.endsWith("_ana_order_drafts_v1.sql"));
  assert.ok(file);
  const sql = readFileSync("supabase/migrations/" + file, "utf8");
  assert.match(sql, /create unique index if not exists ana_order_drafts_v1_one_open[^;]*where status = 'open'/);
  assert.match(sql, /revoke all on table public\.ana_order_drafts_v1 from public, anon, authenticated/);
  assert.match(sql, /interval '120 minutes'/);
});

test("Pix pode ser pago na entrega ou adiantado; dinheiro e cartão, na entrega", () => {
  assert.match(paymentDetail("PIX"), /na entrega ou adiantado \(chave 65984491018 \(Osvaldo Sereia Junior\)/);
  assert.equal(paymentDetail("Dinheiro"), "Dinheiro, na entrega");
  assert.equal(paymentDetail("Cartão de crédito"), "Cartão de crédito, na entrega");
  assert.match(paymentButtonsMessage().body.text, /adiantar o Pix/);
  const summary = summaryMessage({ basket_name: "Grande", price_label: "R$ 410,00", delivery_label: "terça-feira", address_text: "Rua A, 1", payment_method: "PIX" });
  assert.match(summary.body.text, /Pagamento: PIX, na entrega ou adiantado/);
  assert.ok(summary.body.text.length <= 1024);
});
