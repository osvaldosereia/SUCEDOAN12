import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PUSH_BODY_MAX, SUBSCRIPTION_MAX_FAILURES, buildNotifications, notificationsFor, payloadFor, previewText, subscriptionOutcome, validSubscription,
} from "../supabase/functions/_shared/attendance-push-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const row = (conversation_id, text, at, message_type = "text") => ({ conversation_id, text_body: text, message_type, created_at: at });

test("a prévia mostra o texto, ou o tipo da mensagem, em uma linha curta", () => {
  assert.equal(previewText(row(C1, "  Oi,\n tudo   bem? ", "x")), "Oi, tudo bem?");
  assert.equal(previewText(row(C1, "", "x", "image")), "📷 Foto");
  assert.equal(previewText(row(C1, "Esse é o portão", "x", "image")), "📷 Foto Esse é o portão");
  assert.equal(previewText(row(C1, "", "x", "location")), "📍 Localização");
  assert.equal(previewText(row(C1, "", "x", "estranho")), "Nova mensagem");
  const long = previewText(row(C1, "a".repeat(500), "x"));
  assert.ok(long.length <= PUSH_BODY_MAX && long.endsWith("…"));
});

test("uma notificação por conversa, com a última mensagem e a contagem das outras", () => {
  const info = new Map([[C1, { name: "Maria Souza", channel: "1018", humanRequired: true }], [C2, { name: "", channel: "0975" }]]);
  const { notifications, cursor } = buildNotifications([
    row(C1, "Bom dia", "2026-12-04T10:00:00Z"),
    row(C2, "", "2026-12-04T10:00:30Z", "audio"),
    row(C1, "Meu pedido saiu?", "2026-12-04T10:01:00Z"),
  ], info);
  assert.equal(cursor, "2026-12-04T10:01:00Z");
  assert.equal(notifications.length, 2);
  assert.deepEqual(notifications.map((n) => [n.title, n.body, n.tag, n.count, n.human_required]), [
    ["Contato · 0975", "🎤 Áudio", "conv-" + C2, 1, false],
    ["Maria Souza · 1018", "Meu pedido saiu? (+1)", "conv-" + C1, 2, true],
  ]);
  assert.deepEqual(buildNotifications([], info), { notifications: [], cursor: null });
});

test("assinatura 'só atendente' recebe apenas conversas que precisam de atendente", () => {
  const list = [{ human_required: true, tag: "a" }, { human_required: false, tag: "b" }];
  assert.deepEqual(notificationsFor({ only_human: true }, list).map((n) => n.tag), ["a"]);
  assert.deepEqual(notificationsFor({ only_human: false }, list).map((n) => n.tag), ["a", "b"]);
});

test("o toque na notificação abre a conversa certa, só dentro do atendimento", () => {
  const payload = JSON.parse(payloadFor({ conversation_id: C1, title: "T", body: "B", tag: "conv-" + C1, count: 1 }));
  assert.equal(payload.url, "/site/admin/atendimento.html?c=" + C1);
  assert.deepEqual(Object.keys(payload).sort(), ["body", "count", "tag", "title", "url"]);
});

test("aparelho que cancelou sai da lista; falhas seguidas também", () => {
  assert.deepEqual(subscriptionOutcome(201, 3), { keep: true, failures: 0 });
  assert.equal(subscriptionOutcome(410, 0).keep, false);
  assert.equal(subscriptionOutcome(404, 0).keep, false);
  assert.equal(subscriptionOutcome(500, 0).keep, true);
  assert.equal(subscriptionOutcome(0, SUBSCRIPTION_MAX_FAILURES - 1).keep, false);
});

test("só aceita assinatura de push bem formada, por https", () => {
  const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc123def456", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } };
  assert.deepEqual(validSubscription(good), { endpoint: good.endpoint, p256dh: good.keys.p256dh, auth: good.keys.auth });
  assert.equal(validSubscription({ ...good, endpoint: "http://x.test/abcdefghij" }), null);
  assert.equal(validSubscription({ ...good, keys: { p256dh: "curto", auth: "a".repeat(22) } }), null);
  assert.equal(validSubscription(null), null);
});

test("função: varredura só com a chave interna; o resto só com login do Admin", () => {
  const edge = read("supabase/functions/attendance-push-v1/index.ts");
  const sweepAt = edge.indexOf('if (action === "sweep")');
  const adminAt = edge.indexOf("await verifyAdminRequest(req)");
  assert.ok(sweepAt > 0 && adminAt > sweepAt);
  assert.match(edge, /keysMatch\(req\.headers\.get\("x-alert-key"\), Deno\.env\.get\("ORDER_ALERT_KEY"\)\)/);
  assert.match(edge, /if \(access\.status !== "valid"\) return respond\(req, \{ ok: false, error: "admin_code_invalid" \}, 401\)/);
  for (const action of ["public_key", "subscribe", "unsubscribe", "test"]) assert.ok(edge.indexOf(`action === "${action}"`) > adminAt, action);
  // sem chaves de aviso configuradas, a varredura não anda (não perde mensagens)
  assert.match(edge, /if \(!\(await loadVapid\(false\)\)\) return \{ sent: 0, skipped: "vapid_not_configured" \}/);
  // o ponto de leitura só avança depois de tentar enviar
  assert.ok(edge.indexOf("sendOne(device, payload)") < edge.indexOf('update({ last_message_at: newCursor'));
  assert.match(read("supabase/config.toml"), /\[functions\.attendance-push-v1\]\nverify_jwt = false/);
});

test("migração: tabelas fechadas ao público e agendamento por minuto com a chave interna", () => {
  const sql = read("supabase/migrations/20261204170000_attendance_push_v1.sql");
  for (const table of ["attendance_push_subscriptions_v1", "attendance_push_state_v1"]) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security;`));
    assert.match(sql, new RegExp(`revoke all on public\\.${table} from public, anon, authenticated;`));
  }
  assert.ok(!/create policy/i.test(sql));
  assert.match(sql, /insert into public\.attendance_push_state_v1 \(id, last_message_at\) values \(1, now\(\)\)/);
  assert.match(sql, /cron\.schedule\('attendance-push-sweep-v1', '\* \* \* \* \*'/);
  assert.match(sql, /functions\/v1\/attendance-push-v1\?action=sweep/);
  assert.match(sql, /vault\.decrypted_secrets where name='order_alert_key_v1'/);
});

test("página e aviso: service worker só abre o atendimento e a página liga e desliga os avisos", () => {
  const sw = read("site/admin/atendimento-sw.js");
  assert.match(sw, /addEventListener\("push"/);
  assert.match(sw, /addEventListener\("notificationclick"/);
  assert.match(sw, /data\.url\.startsWith\("\/site\/admin\/"\)/);
  const js = read("site/admin/atendimento.js");
  for (const needle of ['"public_key"', '"subscribe"', '"unsubscribe"', '"test"', "userVisibleOnly: true", 'register("atendimento-sw.js"']) assert.ok(js.includes(needle), needle);
  assert.match(js, /Notification\.requestPermission\(\)/);
});

test("gravação de áudio só usa formatos que o WhatsApp aceita", () => {
  const js = readFileSync(new URL("../site/admin/atendimento.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../site/admin/atendimento.html", import.meta.url), "utf8");
  assert.match(js, /REC_TYPES = \[\["audio\/mp4"/);
  assert.doesNotMatch(js.match(/REC_TYPES = [^;]*;/)[0], /webm/);
  assert.match(js, /function recorderType\(\)/);
  assert.match(html, /id="btn-mic"/);
  assert.match(html, /id="rec-bar"/);
});

test("tela do atendimento: ocupa a área visível (top/bottom 0), sem min-height de 100vh que empurra o campo para baixo da barra", () => {
  const css = readFileSync(new URL("../site/admin/atendimento.css", import.meta.url), "utf8");
  const js = readFileSync(new URL("../site/admin/atendimento.js", import.meta.url), "utf8");
  assert.match(css, /\.atend-page #admin-app \{ position: fixed; top: 0; left: 0; right: 0; bottom: 0; height: auto; min-height: 0; \}/);
  assert.doesNotMatch(css, /height: (100vh|var\(--app-h, 100dvh\))/);
  assert.match(css, /html\.kb-open \.atend-page #admin-app/);
  assert.match(js, /classList\.toggle\("kb-open", keyboard\)/);
  assert.match(js, /data-menu="fullscreen"/);
});

test("respostas prontas: painel que sobe com título e começo do texto, com ⌄ para ver tudo", () => {
  const js = readFileSync(new URL("../site/admin/atendimento.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../site/admin/atendimento.css", import.meta.url), "utf8");
  assert.match(js, /class="quick-pick" data-quick=/);
  assert.match(js, /data-qx/);
  assert.match(js, /data-quick-close/);
  assert.match(css, /\.quick-pick span \{[^}]*-webkit-line-clamp: 3/);
  assert.match(css, /\.quick-card\.open \.quick-pick span/);
});

test("concluir separação: saldo insuficiente diz qual produto está com o estoque errado", () => {
  const fn = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
  assert.match(fn, /separation_stock_below_zero:\(\[0-9a-f-\]\{36\}\)/);
  assert.match(fn, /Corrija o estoque desse produto em Produtos/);
  assert.match(fn, /throw applied\.error;/);
});
