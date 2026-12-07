import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  GOOGLE_REVIEW_URL, feedbackComponents, parseRatingPayload, ratingPayload, ratingReply, reviewInteractive, findRatingReply, postsaleMode,
} from '../supabase/functions/_shared/postsale-v1.mjs';
import { sendInteractiveViaMeta } from '../supabase/functions/_shared/whatsapp-meta-transport-v1.mjs';

const ID = '3f1c2a64-8d5e-4b7a-9c10-2e4f6a8b0c1d';

test('nota: o código do botão volta inteiro e rejeita lixo', () => {
  assert.deepEqual(parseRatingPayload(ratingPayload('ruim', ID)), { rating: 'ruim', eventId: ID });
  for (const bad of ['', null, 'ps1:fb:otima', 'ps1:fb:pessima:' + ID, 'x:' + ID, 'ps1:fb:boa:nao-e-uuid', 'ps1:fb:boa:' + ID + 'x'.repeat(60)]) {
    assert.equal(parseRatingPayload(bad), null);
  }
});

test('modelo: 2 variáveis no corpo e 3 botões com o código do envio', () => {
  const c = feedbackComponents({ name: 'Maria Souza', orderNumber: 'DA-1234', eventId: ID });
  assert.equal(c[0].parameters[0].text, 'Maria');
  assert.equal(c[0].parameters[1].text, 'DA-1234');
  assert.equal(c.filter((x) => x.type === 'button').length, 3);
  assert.deepEqual(c.filter((x) => x.type === 'button').map((x) => parseRatingPayload(x.parameters[0].payload).rating), ['otima', 'boa', 'ruim']);
  assert.equal(feedbackComponents({ name: '', orderNumber: '', eventId: ID })[0].parameters[0].text, 'cliente');
});

test('resposta: só "Ótima" leva o botão do Google', () => {
  assert.equal(ratingReply('otima', 'Ana').kind, 'review');
  assert.equal(ratingReply('boa', 'Ana').kind, 'text');
  assert.equal(ratingReply('ruim', 'Ana').kind, 'text');
  assert.match(ratingReply('ruim').text, /entrar em contato/);
});

test('botão do Google passa pela validação do envio e o link é o da loja', async () => {
  assert.equal(GOOGLE_REVIEW_URL, 'https://g.page/r/CaIREJtO1L6WEAE/review');
  const r = ratingReply('otima', 'Ana');
  let sent;
  await sendInteractiveViaMeta({
    accessToken: 'tok', phoneNumberId: '1234567890', toE164: '5565999990000', graphVersion: 'v21.0',
    interactive: reviewInteractive(r.text, r.button),
    fetchImpl: async (_url, init) => { sent = JSON.parse(init.body); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.X' }] }), text: async () => '{"messages":[{"id":"wamid.X"}]}' }; },
  });
  assert.equal(sent.interactive.action.parameters.url, GOOGLE_REVIEW_URL);
  await assert.rejects(() => sendInteractiveViaMeta({
    accessToken: 'tok', phoneNumberId: '1234567890', toE164: '5565999990000', graphVersion: 'v21.0',
    interactive: { type: 'cta_url', body: { text: 'x' }, action: { name: 'cta_url', parameters: { display_text: 'Abrir', url: 'https://g.page/r/abc/evil' } } },
    fetchImpl: async () => { throw new Error('não deveria enviar'); },
  }));
});

test('webhook: acha o toque no botão pelo id da mensagem', () => {
  const payload = { entry: [{ changes: [{ value: { messages: [
    { id: 'wamid.A', type: 'button', button: { payload: ratingPayload('boa', ID), text: 'Boa' } },
    { id: 'wamid.B', type: 'text', text: { body: 'oi' } },
  ] } }] }] };
  assert.deepEqual(findRatingReply(payload, 'wamid.A'), { rating: 'boa', eventId: ID });
  assert.equal(findRatingReply(payload, 'wamid.B'), null);
  assert.equal(findRatingReply(payload, ''), null);
});

test('chave: sem linha, ou com valor estranho, fica desligado', () => {
  assert.equal(postsaleMode(undefined), 'off');
  assert.equal(postsaleMode('ON'), 'on');
  assert.equal(postsaleMode('talvez'), 'off');
});

test('migração e função: começa desligada, nota única, alerta de nota Ruim e chave interna', () => {
  const sql = fs.readFileSync('supabase/migrations/20261206210000_postsale_feedback_v1.sql', 'utf8');
  assert.match(sql, /mode text not null default 'off'/);
  assert.match(sql, /unique \(kind, dedupe_key\)/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /'feedback_ruim'/);
  const fn = fs.readFileSync('supabase/functions/postsale-v1/index.ts', 'utf8');
  assert.match(fn, /keysMatch\(req\.headers\.get\('x-ana-followup-key'\)/);
  assert.match(fn, /postsaleMode\(setting\.data\?\.mode\)/);
  assert.match(fn, /'APPROVED'/);
  assert.match(fs.readFileSync('supabase/config.toml', 'utf8'), /\[functions\.postsale-v1\]\s+verify_jwt = false/);
});
