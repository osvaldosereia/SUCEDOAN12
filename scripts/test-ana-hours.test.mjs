import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AFTER_HOURS_MESSAGE, AFTER_HOURS_PRICE_MESSAGE, CLOSED_DATES, afterHoursMessageFor, cuiabaClock, isHumanTeamOpen } from "../supabase/functions/_shared/ana-hours-v1.mjs";

// Cuiabá é UTC-4 o ano todo (sem horário de verão).
const at = (iso) => new Date(iso);

test("aberto de segunda a sexta das 8h às 18h e sábado das 8h às 12h (Cuiabá)", () => {
  assert.equal(isHumanTeamOpen(at("2026-11-30T12:00:00Z")), true);   // segunda 08:00
  assert.equal(isHumanTeamOpen(at("2026-11-30T21:59:00Z")), true);   // segunda 17:59
  assert.equal(isHumanTeamOpen(at("2026-12-05T12:00:00Z")), true);   // sábado 08:00
  assert.equal(isHumanTeamOpen(at("2026-12-05T15:59:00Z")), true);   // sábado 11:59
});

test("fechado antes das 8h, depois do expediente, sábado à tarde, domingo e feriados", () => {
  assert.equal(isHumanTeamOpen(at("2026-11-30T11:59:00Z")), false);  // segunda 07:59
  assert.equal(isHumanTeamOpen(at("2026-11-30T22:00:00Z")), false);  // segunda 18:00
  assert.equal(isHumanTeamOpen(at("2026-12-05T16:00:00Z")), false);  // sábado 12:00
  assert.equal(isHumanTeamOpen(at("2026-12-06T14:00:00Z")), false);  // domingo 10:00
  assert.equal(isHumanTeamOpen(at("2026-12-25T14:00:00Z")), false);  // Natal (sexta) 10:00
  assert.equal(isHumanTeamOpen(at("2027-04-08T14:00:00Z")), false);  // aniversário de Cuiabá
  assert.equal(isHumanTeamOpen(at("2027-03-26T14:00:00Z")), false);  // Sexta-feira Santa 2027
  assert.equal(isHumanTeamOpen(at("2027-02-08T14:00:00Z")), false);  // Carnaval 2027 (segunda)
  assert.equal(isHumanTeamOpen(at("2027-05-27T14:00:00Z")), false);  // Corpus Christi 2027
  assert.equal(isHumanTeamOpen(at("2027-03-25T14:00:00Z")), true);   // quinta normal
});

test("o relógio usa a data de Cuiabá, não a de UTC", () => {
  assert.deepEqual(cuiabaClock(at("2026-12-01T02:00:00Z")), { weekday: 1, hour: 22, year: 2026, month: 11, day: 30 }); // segunda 22h
});

test("mensagem de aviso curta, com horário e sem prometer hora de resposta", () => {
  assert.match(AFTER_HOURS_MESSAGE, /segunda a sexta, das 8h às 18h, e aos sábados, das 8h às 12h/);
  assert.ok(AFTER_HOURS_MESSAGE.length < 200);
});

test("pergunta de preço ou estoque fora do horário recebe o link do catálogo junto com o horário da equipe", () => {
  assert.equal(afterHoursMessageFor("dynamic_data_requires_confirmation"), AFTER_HOURS_PRICE_MESSAGE);
  assert.equal(afterHoursMessageFor("human_review_required"), AFTER_HOURS_MESSAGE);
  assert.equal(afterHoursMessageFor(undefined), AFTER_HOURS_MESSAGE);
  assert.match(AFTER_HOURS_PRICE_MESSAGE, /www\.donaantonia\.com\.br/);
  assert.match(AFTER_HOURS_PRICE_MESSAGE, /segunda a sexta, das 8h às 18h, e aos sábados, das 8h às 12h/);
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

test("08/12 (feriado, loja fechada) e a data nao aparece no checkout do site", async () => {
  const { readFileSync } = await import("node:fs");
  assert.equal(isHumanTeamOpen(new Date("2026-12-08T14:00:00Z")), false); // terca 10:00 em Cuiaba
  const site = readFileSync(new URL("../supabase/functions/storefront-v2/index.ts", import.meta.url), "utf8");
  assert.match(site, /const fixed=new Set\(\[[^\]]*"12-08"/);
});

test("Ano Novo 2027: abre em 31/12, fecha de 01 a 03/01 e volta na segunda", () => {
  assert.equal(isHumanTeamOpen(at("2026-12-31T14:00:00Z")), true);   // quinta 10:00
  assert.equal(isHumanTeamOpen(at("2027-01-01T14:00:00Z")), false);  // sexta
  assert.equal(isHumanTeamOpen(at("2027-01-02T14:00:00Z")), false);  // sábado 10:00
  assert.equal(isHumanTeamOpen(at("2027-01-03T14:00:00Z")), false);  // domingo
  assert.equal(isHumanTeamOpen(at("2027-01-04T14:00:00Z")), true);   // segunda
  assert.equal(isHumanTeamOpen(at("2027-01-09T14:00:00Z")), true);   // sábado seguinte normal
});

test("os dias avulsos fechados são os mesmos no checkout do site", () => {
  const site = readFileSync(new URL("../supabase/functions/storefront-v2/index.ts", import.meta.url), "utf8");
  const list = site.match(/const CLOSED_DATES=new Set\((\[[^\]]*\])\)/);
  assert.ok(list);
  assert.deepEqual(JSON.parse(list[1]), CLOSED_DATES);
  assert.match(site, /CLOSED_DATES\.has\(iso\(d\)\)/);
});
