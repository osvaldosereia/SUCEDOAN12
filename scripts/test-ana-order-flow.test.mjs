import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  addressConfirmMessage, advanceOrderFlow, basketListMessage, deliveryButtonsMessage, deliveryTitle, formatAddress, isOrderReply,
  isServiceCity, ordersAllowed, ordersMode, parseOrderReply, paymentButtonsMessage, summaryMessage,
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
      maybeSingle() {
        if (action === 'insert') { const row = { id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, status: 'open', step: 'basket', ...payload }; rows.push(row); return Promise.resolve({ data: { ...row }, error: null }); }
        const found = rows.find((row) => matches(row, filters));
        return Promise.resolve({ data: found ? { ...found } : null, error: null });
      },
      then(resolve) {
        if (action === 'update') rows.filter((row) => matches(row, filters)).forEach((row) => Object.assign(row, payload));
        resolve({ error: null });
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
    siteLink: async () => "https://www.donaantonia.com.br/site/?catalog_code=1234",
    sendInteractive: async (message) => { sent.interactive.push(message); return { ok: true }; },
    sendText: async (text) => { sent.text.push(text); return true; },
    ...overrides,
  };
  return { deps, sent };
}

test("códigos dos botões e chave ANA_ORDERS (desligada por padrão)", () => {
  assert.deepEqual(parseOrderReply("ana:o:b:grande"), { action: "basket", value: "grande" });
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

test("lista de cestas: só disponíveis, com preço, mais a opção de pedir pelo site", () => {
  const list = basketListMessage(CATALOG);
  const rows = list.action.sections[0].rows;
  assert.deepEqual(rows.map((row) => row.id), ["ana:o:b:economica", "ana:o:b:grande", "ana:o:site"]);
  assert.equal(rows[1].description, "R$ 410,00");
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

test("fluxo completo até o resumo: cesta → data → endereço → pagamento → resumo, sem criar pedido", async () => {
  const db = fakeDb();
  const { deps, sent } = makeDeps();
  const run = (replyId) => advanceOrderFlow({ db, conversation: CONVERSATION, replyId, deps, now: NOW });
  assert.equal((await run("ana:o:start")).step, "basket");
  assert.equal((await run("ana:o:b:grande")).step, "delivery");
  assert.equal((await run("ana:o:d:2026-12-02")).step, "address");
  assert.equal((await run("ana:o:a:ok")).step, "payment");
  assert.equal((await run("ana:o:p:pix")).step, "summary");
  const draft = db.rows[0];
  assert.equal(draft.basket_name, "Grande");
  assert.equal(draft.price_cents, 41000);
  assert.equal(draft.delivery_date, "2026-12-02");
  assert.equal(draft.payment_method, "PIX");
  assert.equal(draft.status, "open");
  assert.equal(sent.interactive.length, 5);
  // Confirmar ainda NÃO cria pedido: manda para o site e encerra o rascunho.
  const confirm = await run("ana:o:ok");
  assert.equal(confirm.step, "site");
  assert.equal(db.rows[0].status, "cancelled");
  assert.equal(db.rows[0].order_id ?? null, null);
  assert.match(sent.text.at(-1), /catalog_code=1234/);
});

test("segurança do fluxo: preço só do catálogo, cesta indisponível, data fora da lista, botão fora de ordem e rascunho vencido", async () => {
  // cesta indisponível ou inventada volta para a lista
  let db = fakeDb(); let { deps, sent } = makeDeps();
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  let result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:b:media", deps, now: NOW });
  assert.equal(result.step, "basket");
  assert.equal(db.rows.at(-1).basket_id ?? null, null);
  // data fora das 3 primeiras opções é recusada e a pergunta é repetida
  db = fakeDb(); ({ deps, sent } = makeDeps());
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:start", deps, now: NOW });
  await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:b:grande", deps, now: NOW });
  result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:d:2026-12-04", deps, now: NOW });
  assert.equal(result.step, "delivery");
  assert.equal(db.rows[0].delivery_date ?? null, null);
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
  for (const id of ["ana:o:start", "ana:o:b:grande"]) await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: id, deps, now: NOW });
  let result = await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: "ana:o:d:2026-12-01", deps, now: NOW });
  assert.equal(result.step, "address");
  assert.deepEqual(db.rows[0].address_id ?? null, null);

  db = fakeDb(); ({ deps } = makeDeps({ address: async () => ({ ...ADDRESS, city: "Rondonópolis" }) }));
  for (const id of ["ana:o:start", "ana:o:b:grande"]) await advanceOrderFlow({ db, conversation: CONVERSATION, replyId: id, deps, now: NOW });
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

test("worker e banco: só com ANA_ORDERS, botão antigo vira atendimento e a tabela é restrita", () => {
  const worker = readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8");
  assert.match(worker, /ANA_ORDERS'\)\|\|'off'/);
  assert.match(worker, /if\(await ordersEnabledFor\(db,job\)\)return await handleOrderReply/);
  assert.match(worker, /orders_disabled/);
  assert.match(worker, /order_send_uncertain/);
  const file = readdirSync("supabase/migrations").find((name) => name.endsWith("_ana_order_drafts_v1.sql"));
  assert.ok(file);
  const sql = readFileSync("supabase/migrations/" + file, "utf8");
  assert.match(sql, /create unique index if not exists ana_order_drafts_v1_one_open[^;]*where status = 'open'/);
  assert.match(sql, /revoke all on table public\.ana_order_drafts_v1 from public, anon, authenticated/);
  assert.match(sql, /interval '120 minutes'/);
});
