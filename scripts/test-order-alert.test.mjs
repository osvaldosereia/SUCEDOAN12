import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  ALERT_TEMPLATE_NAME, alertEnabled, alertRecipient, alertTemplateComponents, keysMatch, reasonLabel,
} from "../supabase/functions/_shared/order-alert-v1.mjs";

test("motivo em português claro; código desconhecido não vaza texto técnico", () => {
  assert.equal(reasonLabel("insufficient_stock"), "estoque insuficiente");
  assert.equal(reasonLabel("delivery_date_unavailable"), "data de entrega indisponível");
  assert.equal(reasonLabel("checkout_price_changed"), "preço mudou durante a compra");
  assert.equal(reasonLabel("algo_inesperado_xyz"), "erro ao enviar o pedido");
  assert.equal(reasonLabel(null), "erro ao enviar o pedido");
});

test("só liga com ORDER_ALERT=on e só aceita número brasileiro completo", () => {
  assert.equal(alertEnabled(undefined), false);
  assert.equal(alertEnabled("off"), false);
  assert.equal(alertEnabled("ON"), true);
  assert.equal(alertRecipient("65984491018"), "+5565984491018");
  assert.equal(alertRecipient("(65) 98449-1018"), "+5565984491018");
  assert.equal(alertRecipient("+55 65 98449-1018"), "+5565984491018");
  assert.equal(alertRecipient("1234"), "");
  assert.equal(alertRecipient(""), "");
  assert.equal(alertRecipient(undefined), "");
  assert.equal(alertRecipient("+1 415 555 0100"), "");
  assert.equal(alertRecipient("14155550100"), "+5514155550100");
  assert.equal(alertRecipient("5565984491018"), "+5565984491018");
  assert.equal(alertRecipient("+44 20 7946 0958"), "");
});

test("parâmetros do modelo aprovado: minutos, quantidade e motivo, nessa ordem", () => {
  assert.equal(ALERT_TEMPLATE_NAME, "alertapedidosrecusados0975v1");
  const components = alertTemplateComponents({ minutes: 15, count: 4, reasonCode: "insufficient_stock" });
  assert.deepEqual(components, [{ type: "body", parameters: [
    { type: "text", text: "15" }, { type: "text", text: "4" }, { type: "text", text: "estoque insuficiente" },
  ] }]);
  const odd = alertTemplateComponents({ minutes: "x", count: 0, reasonCode: "a\nb" });
  assert.equal(odd[0].parameters[0].text, "15");
  assert.equal(odd[0].parameters[1].text, "1");
});

test("a chamada exige a chave interna", () => {
  assert.equal(keysMatch("abc", "abc"), true);
  assert.equal(keysMatch("abd", "abc"), false);
  assert.equal(keysMatch("", ""), false);
  assert.equal(keysMatch(null, "abc"), false);
});

test("função: exige chave, respeita ORDER_ALERT e destinatário, não manda para a própria linha e registra o resultado", () => {
  const fn = readFileSync("supabase/functions/order-rejection-alert-v1/index.ts", "utf8");
  assert.match(fn, /keysMatch\(req\.headers\.get\('x-alert-key'\)/);
  assert.match(fn, /skipped:'off'/);
  assert.match(fn, /skipped:'no_recipient'/);
  assert.match(fn, /ops2_order_rejection_alert_claim_v1/);
  assert.match(fn, /recipient_is_sender/);
  assert.match(fn, /ops2_order_rejection_alert_finish_v1/);
  const config = readFileSync("supabase/config.toml", "utf8");
  assert.match(config, /\[functions\.order-rejection-alert-v1\]\s*verify_jwt = false/);
});

test("banco: 3 recusas em 15 min, 1 aviso por hora, decisão atômica e acesso só do servidor", () => {
  const file = readdirSync("supabase/migrations").find((name) => name.endsWith("_order_rejection_alert_v1.sql"));
  assert.ok(file);
  const sql = readFileSync("supabase/migrations/" + file, "utf8");
  assert.match(sql, /coalesce\(p_window_minutes,15\)/);
  assert.match(sql, /coalesce\(p_threshold,3\)/);
  assert.match(sql, /coalesce\(p_cooldown_minutes,60\)/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\('order-rejection-alert',0\)\)/);
  assert.match(sql, /revoke execute on function public\.ops2_order_rejection_alert_claim_v1\(integer, integer, integer\) from public, anon, authenticated/);
  assert.match(sql, /revoke all on table public\.order_rejection_alerts_v1 from public, anon, authenticated/);
});
