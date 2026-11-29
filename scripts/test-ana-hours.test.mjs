import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AFTER_HOURS_MESSAGE, AFTER_HOURS_PRICE_MESSAGE, afterHoursMessageFor, cuiabaClock, isHumanTeamOpen } from "../supabase/functions/_shared/ana-hours-v1.mjs";

// Cuiabá é UTC-4 o ano todo (sem horário de verão).
const at = (iso) => new Date(iso);

test("aberto de segunda a sábado, das 8h às 17h de Cuiabá", () => {
  assert.equal(isHumanTeamOpen(at("2026-11-30T12:00:00Z")), true);   // segunda 08:00
  assert.equal(isHumanTeamOpen(at("2026-11-30T20:59:00Z")), true);   // segunda 16:59
  assert.equal(isHumanTeamOpen(at("2026-12-05T15:00:00Z")), true);   // sábado 11:00
});

test("fechado antes das 8h, a partir das 17h e aos domingos", () => {
  assert.equal(isHumanTeamOpen(at("2026-11-30T11:59:00Z")), false);  // segunda 07:59
  assert.equal(isHumanTeamOpen(at("2026-11-30T21:00:00Z")), false);  // segunda 17:00
  assert.equal(isHumanTeamOpen(at("2026-11-30T03:00:00Z")), false);  // domingo 23:00 em Cuiabá
  assert.equal(isHumanTeamOpen(at("2026-11-29T16:00:00Z")), false);  // domingo 12:00
  assert.equal(isHumanTeamOpen(at("2026-12-06T14:00:00Z")), false);  // domingo 10:00
});

test("o relógio usa a data de Cuiabá, não a de UTC", () => {
  assert.deepEqual(cuiabaClock(at("2026-12-01T02:00:00Z")), { weekday: 1, hour: 22 }); // segunda 22h
});

test("mensagem de aviso curta, com horário e sem prometer hora de resposta", () => {
  assert.match(AFTER_HOURS_MESSAGE, /segunda a sábado, das 8h às 17h/);
  assert.ok(AFTER_HOURS_MESSAGE.length < 200);
});

test("pergunta de preço ou estoque fora do horário recebe o link do catálogo junto com o horário da equipe", () => {
  assert.equal(afterHoursMessageFor("dynamic_data_requires_confirmation"), AFTER_HOURS_PRICE_MESSAGE);
  assert.equal(afterHoursMessageFor("human_review_required"), AFTER_HOURS_MESSAGE);
  assert.equal(afterHoursMessageFor(undefined), AFTER_HOURS_MESSAGE);
  assert.match(AFTER_HOURS_PRICE_MESSAGE, /www\.donaantonia\.com\.br/);
  assert.match(AFTER_HOURS_PRICE_MESSAGE, /segunda a sábado, das 8h às 17h/);
  assert.ok(AFTER_HOURS_PRICE_MESSAGE.length < 260);
});

test("o worker avisa fora do horário só nos encaminhamentos para a equipe e tem chave de emergência", () => {
  const worker = readFileSync(new URL("../supabase/functions/whatsapp-ana-worker-v1/index.ts", import.meta.url), "utf8");
  assert.match(worker, /ANA_AFTER_HOURS/);
  assert.match(worker, /if\(isHumanTeamOpen\(\)\)return false/);
  assert.match(worker, /finishHandoff\(db,job,meta,\{[^}]*p_reason:'human_review_required'/);
  assert.match(worker, /finishHandoff\(db,job,meta,\{p_job_id:job\.id,p_status:'skipped',p_decision:'handoff',p_reason:routed\.reason/);
  // quem já está com um humano (porta da IA fechada) não recebe aviso
  assert.doesNotMatch(worker, /finishHandoff\(db,job,meta,\{[^}]*ai_gate_closed/);
  assert.doesNotMatch(worker, /finishHandoff\(db,job,meta,\{[^}]*human_takeover/);
});
