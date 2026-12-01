import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  PHOTO_BASE_URL, PHOTO_KEYS, basketPhotoUrl, fetchBasketPhoto, photoCaption, photoRequest, basketBrowseRequest, photosAllowed, photosMode, resetPhotoCache,
} from "../supabase/functions/_shared/ana-photos-v1.mjs";
import { advanceOrderFlow } from "../supabase/functions/_shared/ana-order-flow-v1.mjs";

const jpeg = () => { const bytes = new Uint8Array(2000); bytes.set([0xff, 0xd8, 0xff, 0xe0]); return bytes; };
const imageResponse = (bytes = jpeg(), type = "image/jpeg", status = 200) => new Response(bytes, { status, headers: { "content-type": type } });

test("pedido de foto: precisa falar de foto E de cesta; reconhece o tamanho", () => {
  assert.deepEqual(photoRequest("Me manda a foto da cesta grande"), { wants: true, key: "grande" });
  assert.deepEqual(photoRequest("Tem foto das cestas?"), { wants: true, key: null });
  assert.deepEqual(photoRequest("queria ver a imagem da Econômica"), { wants: true, key: "economica" });
  assert.deepEqual(photoRequest("foto da cesta MÉDIA por favor"), { wants: true, key: "media" });
  assert.equal(photoRequest("tem foto do arroz?").wants, false);
  assert.equal(photoRequest("quanto custa a cesta grande?").wants, false);
  assert.equal(photoRequest("oi").wants, false);
  assert.equal(photoRequest("").wants, false);
});

test("a foto vem do site (JPEG leve); chave inválida não vira endereço", () => {
  assert.equal(basketPhotoUrl("grande"), "https://donaantonia.com.br/site/assets/cestas-wa/cesta-grande.jpg");
  assert.equal(basketPhotoUrl("ECONOMICA"), "https://donaantonia.com.br/site/assets/cestas-wa/cesta-economica.jpg");
  assert.equal(basketPhotoUrl("../../etc/passwd"), "");
  assert.equal(basketPhotoUrl("gigante"), "");
  assert.equal(basketPhotoUrl(null), "");
});

test("baixa a foto, confere que é JPEG de verdade e guarda 10 minutos", async () => {
  resetPhotoCache();
  let calls = 0;
  const ok = async () => { calls += 1; return imageResponse(); };
  const first = await fetchBasketPhoto({ key: "grande", fetchFn: ok, now: 1_000_000 });
  const second = await fetchBasketPhoto({ key: "grande", fetchFn: ok, now: 1_300_000 });
  assert.equal(first.byteLength, 2000);
  assert.equal(second.byteLength, 2000);
  assert.equal(calls, 1);
  resetPhotoCache();
  assert.equal(await fetchBasketPhoto({ key: "grande", fetchFn: async () => imageResponse(jpeg(), "text/html") }), null);
  assert.equal(await fetchBasketPhoto({ key: "grande", fetchFn: async () => imageResponse(new Uint8Array(2000), "image/jpeg") }), null);
  assert.equal(await fetchBasketPhoto({ key: "grande", fetchFn: async () => imageResponse(new Uint8Array(3 * 1024 * 1024).fill(1), "image/jpeg") }), null);
  assert.equal(await fetchBasketPhoto({ key: "grande", fetchFn: async () => imageResponse(jpeg(), "image/jpeg", 404) }), null);
  assert.equal(await fetchBasketPhoto({ key: "grande", fetchFn: async () => { throw new Error("rede"); } }), null);
  assert.equal(await fetchBasketPhoto({ key: "inexistente", fetchFn: async () => imageResponse() }), null);
});

test("legenda e chave ANA_PHOTOS (desligada por padrão)", () => {
  assert.equal(photoCaption({ name: "Grande", price: "R$ 410,00" }), "Cesta Grande – R$ 410,00");
  assert.equal(photoCaption({ name: "Mini", price: "" }), "Cesta Mini");
  assert.equal(photosMode(undefined), "off");
  assert.equal(photosAllowed({ mode: "off", phone: "+5565984491018", testNumbers: "65984491018" }), false);
  assert.equal(photosAllowed({ mode: "test", phone: "+5565984491018", testNumbers: "65984491018" }), true);
  assert.equal(photosAllowed({ mode: "test", phone: "+5565911112222", testNumbers: "65984491018" }), false);
  assert.equal(photosAllowed({ mode: "on", phone: "+5565911112222", testNumbers: "" }), true);
});

test("no pedido pelo chat a foto vai antes da lista de produtos, e falha na foto não bloqueia", async () => {
  const CATALOG = [{ id: "4084fff0-3f1a-450e-83c3-4df434359595", key: "grande", name: "Grande", price: "R$ 410,00", price_cents: 41000, available: true }];
  const rows = [];
  const db = { from: () => ({
    select: () => { const c = { eq() { return c; }, gte() { return c; }, limit() { return c; }, maybeSingle: async () => ({ data: rows.find((r) => r.status === "open") ? { ...rows.find((r) => r.status === "open") } : null, error: null }) }; return c; },
    update: (payload) => { const c = { eq() { return c; }, select() { return c; }, then(resolve) { rows.forEach((r) => Object.assign(r, payload)); resolve({ data: [], error: null }); } }; return c; },
    insert: (payload) => { const c = { select() { return c; }, maybeSingle: async () => { const row = { id: "00000000-0000-4000-8000-000000000001", status: "open", step: "basket", expires_at: new Date(Date.now() + 3600000).toISOString(), ...payload }; rows.push(row); return { data: { ...row }, error: null }; } }; return c; },
  }) };
  const order = [];
  const baseDeps = {
    catalog: async () => CATALOG, basketDetail: async () => ({ items: [{ name: "Arroz", quantity: 4 }] }), deliveryOptions: async () => [], address: async () => null,
    siteLink: async () => "https://x", createOrder: async () => ({ ok: false }),
    sendInteractive: async () => { order.push("botoes"); return { ok: true }; }, sendText: async () => { order.push("produtos"); return true; },
  };
  const conversation = { id: "735fccf1-d746-4e44-aaf9-62484ec79b75", customer_id: null, wa_contact_e164: "+5565984491018" };
  await advanceOrderFlow({ db, conversation, replyId: "ana:o:start", deps: baseDeps });
  order.length = 0;
  await advanceOrderFlow({ db, conversation, replyId: "ana:o:b:grande", deps: { ...baseDeps, sendPhoto: async (basket) => { order.push("foto:" + basket.key); } } });
  assert.deepEqual(order, ["foto:grande", "produtos", "botoes"]);
  order.length = 0;
  const result = await advanceOrderFlow({ db, conversation, replyId: "ana:o:b:grande", deps: { ...baseDeps, sendPhoto: async () => { throw new Error("falhou"); } } });
  assert.equal(result.ok, true);
  assert.deepEqual(order, ["produtos", "botoes"]);
});

test("worker e banco: só com ANA_PHOTOS, foto com travas do atendimento e acesso restrito", () => {
  const worker = readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8");
  assert.match(worker, /featureMode\(db,'ANA_PHOTOS'\)/);
  assert.match(worker, /photoRequest\(inboundText\)/);
  assert.match(worker, /return await handleOrderReply\(db,job,basket\?`ana:o:b:\$\{basket\.key\}`:'ana:o:start',meta,model,!ordersOn\)/);
  assert.match(worker, /ana_photo_ask_which/);
  assert.match(worker, /handleOrderReply\(db,job,replyId,meta,model,true\)/);
  assert.match(worker, /ops2_ana_begin_live_image_send_v1/);
  assert.match(worker, /ops2_ana_accept_live_image_outbound_v1/);
  assert.match(worker, /mimeType:'image\/jpeg'/);
  const file = readdirSync("supabase/migrations").find((name) => name.endsWith("_ana_live_image_send_v1.sql"));
  assert.ok(file);
  const sql = readFileSync("supabase/migrations/" + file, "utf8");
  assert.match(sql, /ops2_attendance_ai_gate_v1\(v_job\.conversation_id\)/);
  assert.match(sql, /interval '24 hours'/);
  assert.match(sql, /'ana-live-image:'/);
  assert.match(sql, /revoke execute on function public\.ops2_ana_begin_live_image_send_v1\(uuid, text, integer\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.ops2_ana_accept_live_image_outbound_v1\(uuid, text, text, timestamptz\) to service_role/);
});

test("as fotos enviadas existem no repositório e são JPEG de verdade (nada de PNG com nome .jpg)", () => {
  assert.equal(PHOTO_BASE_URL, "https://donaantonia.com.br/site/assets/cestas-wa/");
  for (const key of PHOTO_KEYS) {
    const path = `site/assets/cestas-wa/cesta-${key}.jpg`;
    assert.ok(existsSync(path), path);
    const bytes = readFileSync(path);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], `${path} não é JPEG`);
    assert.ok(bytes.byteLength > 5000 && bytes.byteLength < 1.5 * 1024 * 1024, `${path} com tamanho estranho`);
  }
});

// Banco de mentira mínimo (rascunhos) para os testes do menu de fotos.
function draftDb() {
  const rows = [];
  const hit = (row, f) => f.every(([k, v]) => row[k] === v);
  const b = (action, payload) => { const f = []; const c = {
    eq(k, v) { f.push([k, v]); return c; }, select() { return c; }, gte() { return c; }, limit() { return c; },
    maybeSingle() { if (action === "insert") { const row = { id: "00000000-0000-4000-8000-" + String(rows.length + 1).padStart(12, "0"), status: "open", step: "basket", expires_at: new Date(Date.now() + 3600000).toISOString(), ...payload }; rows.push(row); return Promise.resolve({ data: { ...row }, error: null }); } const r = rows.find((x) => hit(x, f)); return Promise.resolve({ data: r ? { ...r } : null, error: null }); },
    then(res) { let data = null; if (action === "update") { const h = rows.filter((x) => hit(x, f)); h.forEach((x) => Object.assign(x, payload)); data = h.map((x) => ({ id: x.id })); } res({ data, error: null }); },
  }; return c; };
  return { rows, from: () => ({ select: () => b("select"), update: (p) => b("update", p), insert: (p) => b("insert", p) }) };
}
const CAT = [
  { id: "4069e5be-10bf-4f5a-9b39-ebcce77cd9a9", key: "economica", name: "Econômica", price: "R$ 89,90", price_cents: 8990, available: true },
  { id: "4084fff0-3f1a-450e-83c3-4df434359595", key: "grande", name: "Grande", price: "R$ 410,00", price_cents: 41000, available: true },
];
const CONV = { id: "735fccf1-d746-4e44-aaf9-62484ec79b75", customer_id: null, wa_contact_e164: "+5565984491018" };
function depsFor(log, extra = {}) {
  return {
    catalog: async () => CAT, basketDetail: async () => ({ items: [{ name: "Arroz 5 kg", quantity: 4 }] }), deliveryOptions: async () => [{ date: "2026-12-01", label: "terça" }],
    address: async () => null, siteLink: async () => "https://www.donaantonia.com.br/site/?catalog_code=1234", createOrder: async () => ({ ok: false }),
    sendPhoto: async (basket) => { log.push("foto:" + basket.key); },
    sendInteractive: async (m) => { log.push("interativo:" + (m.type === "list" ? "lista" : m.action.buttons.map((x) => x.reply.id).join(","))); return { ok: true }; },
    sendText: async (t) => { log.push("texto:" + t.split("\n")[0].slice(0, 40)); return true; },
    ...extra,
  };
}

test("pedido de foto sem dizer a cesta: menu para escolher UMA; escolhida, vem foto + produtos + botões (sem rascunho)", async () => {
  const log = [];
  const db = draftDb();
  const deps = depsFor(log, { browseOnly: true });
  await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:start", deps });
  assert.deepEqual(log, ["interativo:lista"]);
  log.length = 0;
  await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:b:grande", deps });
  assert.deepEqual(log, ["foto:grande", "texto:Cesta Grande – R$ 410,00", "interativo:ana:o:pick:grande,ana:o:start,ana:o:human"]);
  assert.equal(db.rows.length, 0);
});

test("modo só de consulta: 'Quero esta cesta' e qualquer passo de pedido vão para o site, sem criar rascunho", async () => {
  const log = [];
  const db = draftDb();
  const deps = depsFor(log, { browseOnly: true });
  const pick = await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:pick:grande", deps });
  assert.equal(pick.step, "site");
  const pay = await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:p:pix", deps });
  assert.equal(pay.step, "site");
  const confirm = await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:ok", deps });
  assert.equal(confirm.step, "site");
  assert.equal(db.rows.length, 0);
  assert.equal(log.filter((entry) => entry.startsWith("texto:")).length, 3);
});

test("com o pedido pelo chat ligado, ver a cesta e tocar em 'Quero esta cesta' começa o pedido (cria o rascunho só aí)", async () => {
  const log = [];
  const db = draftDb();
  const deps = depsFor(log);
  await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:b:economica", deps });
  assert.equal(db.rows.length, 0);
  const pick = await advanceOrderFlow({ db, conversation: CONV, replyId: "ana:o:pick:economica", deps });
  assert.equal(pick.step, "delivery");
  assert.equal(db.rows.length, 1);
  assert.equal(db.rows[0].basket_key, "economica");
  assert.equal(db.rows[0].price_cents, 8990);
  assert.equal(db.rows[0].step, "delivery");
});

test("pergunta de valor ou modelos das cestas abre a lista com preço", () => {
  assert.deepEqual(basketBrowseRequest("Olá, qual o valor das cestas básicas?"), { wants: true, key: null });
  assert.deepEqual(basketBrowseRequest("qual o link do site para eu ver os kits promocionais e ofertas"), { wants: true, key: null });
  assert.deepEqual(basketBrowseRequest("Quanto custa a cesta grande?"), { wants: true, key: "grande" });
  assert.deepEqual(basketBrowseRequest("tem cesta básica?"), { wants: true, key: null });
  assert.deepEqual(basketBrowseRequest("Oi vende cesta em 15 dia"), { wants: true, key: null }, "pergunta se vende cesta: mostra as cestas");
  assert.deepEqual(basketBrowseRequest("quero a cesta grande"), { wants: false, key: null }, "sem pergunta de valor ou modelo, segue o fluxo normal");
});

test("perguntas de pedido, entrega e pagamento não são desviadas para a lista", () => {
  for (const text of [
    "quero fazer um pedido de uma cesta", "quanto fica a entrega da cesta grande?", "posso pagar a cesta no pix?",
    "minha cesta atrasou, quando chega?", "quero cancelar o pedido da cesta", "qual o valor do frete?", "qual o preço do arroz?",
  ]) assert.equal(basketBrowseRequest(text).wants, false, text);
});
