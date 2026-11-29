import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FOLLOWUP_MESSAGE, followupAllowed, followupMode, followupRules, isFollowupWindow, keysMatch } from "../supabase/functions/_shared/ana-followup-v1.mjs";

const at = (iso) => new Date(iso);

test("chave ANA_FOLLOWUP: desligada por padrão; teste só para números de teste; 'on' para todos", () => {
  assert.equal(followupMode(undefined), "off");
  assert.equal(followupMode("qualquer"), "off");
  assert.equal(followupAllowed({ mode: "off", phone: "+5565984491018", testNumbers: "65984491018" }), false);
  assert.equal(followupAllowed({ mode: "test", phone: "+5565984491018", testNumbers: "" }), false);
  assert.equal(followupAllowed({ mode: "test", phone: "+5565984491018", testNumbers: "65 98449-1018" }), true);
  assert.equal(followupAllowed({ mode: "test", phone: "+5565911112222", testNumbers: "65984491018" }), false);
  assert.equal(followupAllowed({ mode: "on", phone: "+5565911112222", testNumbers: "" }), true);
});

test("só de segunda a sábado, das 8h às 18h de Cuiabá", () => {
  assert.equal(isFollowupWindow(at("2026-12-01T12:00:00Z")), true);   // terça 08:00 em Cuiabá
  assert.equal(isFollowupWindow(at("2026-12-01T11:59:00Z")), false);  // terça 07:59
  assert.equal(isFollowupWindow(at("2026-12-01T21:59:00Z")), true);   // terça 17:59
  assert.equal(isFollowupWindow(at("2026-12-01T22:00:00Z")), false);  // terça 18:00
  assert.equal(isFollowupWindow(at("2026-12-05T18:00:00Z")), true);   // sábado 14:00
  assert.equal(isFollowupWindow(at("2026-12-06T18:00:00Z")), false);  // domingo
});

test("mensagem curta, cordial e pergunta se houve dificuldade ou se pedirá depois", () => {
  assert.ok(FOLLOWUP_MESSAGE.length < 250);
  assert.match(FOLLOWUP_MESSAGE, /dificuldade/);
  assert.match(FOLLOWUP_MESSAGE, /mais tarde/);
  assert.doesNotMatch(FOLLOWUP_MESSAGE, /R\$|desconto|promo/i);
});

test("a chamada exige a chave interna", () => {
  assert.equal(keysMatch("abc123", "abc123"), true);
  assert.equal(keysMatch("abc124", "abc123"), false);
  assert.equal(keysMatch("", ""), false);
  assert.equal(keysMatch(null, "abc"), false);
  assert.equal(keysMatch("abc", undefined), false);
});

test("função: exige chave, respeita ANA_FOLLOWUP e horário, e só manda uma vez por visita", () => {
  const fn = readFileSync("supabase/functions/ana-followup-v1/index.ts", "utf8");
  assert.match(fn, /keysMatch\(req\.headers\.get\('x-ana-followup-key'\)/);
  assert.match(fn, /followupMode\(mode\)==='off'\)return json\(\{ok:true,skipped:'off'\}\)/);
  assert.match(fn, /isFollowupWindow\(\)/);
  assert.match(fn, /ops2_ana_begin_followup_send_v1/);
  assert.match(fn, /ops2_ana_finish_followup_v1/);
  const config = readFileSync("supabase/config.toml", "utf8");
  assert.match(config, /\[functions\.ana-followup-v1\]\s*verify_jwt = false/);
});

test("banco: uma mensagem por visita, janela de 90 min a 20 h, conversa só com a ANA, sem pedido depois da visita", () => {
  const sql = readFileSync("supabase/migrations/20261129155643_ana_followup_site_visitors_v1.sql", "utf8");
  assert.match(sql, /token_id uuid not null unique/);
  assert.match(sql, /interval '90 minutes'/);
  assert.match(sql, /interval '20 hours'/);
  assert.match(sql, /c\.mode='ai' and c\.human_required=false/);
  assert.match(sql, /c\.last_inbound_at < t\.redeemed_at/);
  assert.match(sql, /c\.last_inbound_at > now\(\)-interval '23 hours'/);
  assert.match(sql, /not exists \(\s*select 1 from public\.orders o/);
  assert.match(sql, /interval '3 days'/);
  assert.match(sql, /revoke execute on function public\.ops2_ana_begin_followup_send_v1\(uuid, text\) from public, anon, authenticated/);
});

test("atalhos de teste só valem no modo test; em 'on' e 'off' as regras reais não mudam", () => {
  assert.deepEqual(followupRules({ mode: "test", ignoreHours: "on", testMinutes: "3" }), { ignoreWindow: true, minMinutes: 3 });
  assert.deepEqual(followupRules({ mode: "test", ignoreHours: "off", testMinutes: "0" }), { ignoreWindow: false, minMinutes: 2 });
  assert.deepEqual(followupRules({ mode: "test", testMinutes: "500" }), { ignoreWindow: false, minMinutes: 90 });
  assert.deepEqual(followupRules({ mode: "on", ignoreHours: "on", testMinutes: "3" }), { ignoreWindow: false, minMinutes: 90 });
  assert.deepEqual(followupRules({ mode: "off", ignoreHours: "on", testMinutes: "3" }), { ignoreWindow: false, minMinutes: 90 });
  assert.deepEqual(followupRules({}), { ignoreWindow: false, minMinutes: 90 });
  const fn = readFileSync("supabase/functions/ana-followup-v1/index.ts", "utf8");
  assert.match(fn, /p_min_minutes:rules\.minMinutes/);
  assert.match(fn, /!rules\.ignoreWindow&&!isFollowupWindow\(\)/);
});
