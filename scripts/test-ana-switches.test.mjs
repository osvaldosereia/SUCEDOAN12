import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { effectiveSwitchMode, isSwitchKey, ANA_SWITCHES } from '../supabase/functions/_shared/ana-switches-v1.mjs';

test('chave do Admin vale mais que o segredo; sem linha vale o segredo', () => {
  assert.equal(effectiveSwitchMode('off', 'on'), 'off');
  assert.equal(effectiveSwitchMode('on', 'off'), 'on');
  assert.equal(effectiveSwitchMode(undefined, 'on'), 'on');
  assert.equal(effectiveSwitchMode(undefined, 'test'), 'test');
  assert.equal(effectiveSwitchMode(undefined, 'qualquer'), 'off');
  assert.equal(effectiveSwitchMode(undefined, undefined), 'off');
});
test('só as seis chaves conhecidas', () => {
  assert.equal(ANA_SWITCHES.length, 6);
  assert.ok(isSwitchKey('ANA_PIX_RECEIPT'));
  assert.ok(isSwitchKey('ANA_BUTTONS'));
  assert.ok(!isSwitchKey('ANA_X'));
});
test('worker, lembrete e Admin usam a chave do Admin', () => {
  const worker = readFileSync('supabase/functions/whatsapp-ana-worker-v1/index.ts', 'utf8');
  for (const k of ['ANA_BUTTONS', 'ANA_PHOTOS', 'ANA_VOICE', 'ANA_ORDERS']) assert.match(worker, new RegExp(`featureMode\\(db,'${k}'\\)`));
  assert.ok(!/Deno\.env\.get\('ANA_(BUTTONS|PHOTOS|VOICE|ORDERS)'\)\|\|'off'/.test(worker));
  assert.match(readFileSync('supabase/functions/ana-followup-v1/index.ts', 'utf8'), /whatsapp_ana_switches_v1/);
  const admin = readFileSync('supabase/functions/site-admin-v1/index.ts', 'utf8');
  assert.match(admin, /whatsapp_ana_switch_set/);
  assert.match(readFileSync('site/admin/index.html', 'utf8'), /ana-switches-admin\.js/);
});

test("Admin: cartão Voz da Ana com exemplo e troca de voz; o worker usa a voz escolhida", () => {
  const admin = readFileSync("supabase/functions/site-admin-v1/index.ts", "utf8");
  for (const action of ["whatsapp_ana_voice", "whatsapp_ana_voice_sample", "whatsapp_ana_voice_set"]) assert.match(admin, new RegExp(`action === "${action}"`));
  assert.match(readFileSync("site/admin/index.html", "utf8"), /ana-voice-admin\.js/);
  assert.match(readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8"), /whatsapp_ana_settings_v1'\)\.select\('value'\)\.eq\('key','ANA_VOICE_NAME'\)/);
});
