import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  buildButtonsMessage, buildListMessage, buildMenuMessage, buttonsAllowed, buttonsMode, interactiveReplyId, menuRequested, MENU_BUTTONS,
} from "../supabase/functions/_shared/ana-interactive-v1.mjs";
import { describeOrdersForCustomer } from "../supabase/functions/_shared/ana-order-context-v1.mjs";
import { sendInteractiveViaMeta } from "../supabase/functions/_shared/whatsapp-meta-transport-v1.mjs";

test("menu: três botões com código ana:, título de até 20 caracteres", () => {
  const menu = buildMenuMessage();
  assert.equal(menu.type, "button");
  assert.deepEqual(menu.action.buttons.map((b) => b.reply.id), ["ana:pedido", "ana:acompanhar", "ana:humano"]);
  for (const button of MENU_BUTTONS) assert.ok(button.title.length <= 20, button.title);
});

test("botões e lista recusam o que a Meta recusaria (limites e códigos)", () => {
  assert.throws(() => buildButtonsMessage({ body: "Oi", buttons: [] }));
  assert.throws(() => buildButtonsMessage({ body: "Oi", buttons: [1, 2, 3, 4].map((n) => ({ id: "ana:b" + n, title: "B" + n })) }));
  assert.throws(() => buildButtonsMessage({ body: "Oi", buttons: [{ id: "x:sem-prefixo", title: "Ok" }] }));
  assert.throws(() => buildButtonsMessage({ body: "Oi", buttons: [{ id: "ana:a", title: "Um título bem comprido demais" }] }));
  assert.throws(() => buildButtonsMessage({ body: "Oi", buttons: [{ id: "ana:a", title: "A" }, { id: "ana:a", title: "B" }] }));
  assert.throws(() => buildButtonsMessage({ body: "", buttons: [{ id: "ana:a", title: "A" }] }));
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: "ana:r" + i, title: "Cesta " + i, description: "R$ 10,00" }));
  assert.equal(buildListMessage({ body: "Escolha", rows }).action.sections[0].rows.length, 10);
  assert.throws(() => buildListMessage({ body: "Escolha", rows: [...rows, { id: "ana:r11", title: "Extra" }] }));
  assert.throws(() => buildListMessage({ body: "Escolha", rows: [] }));
});

test("só código da ANA vale como resposta; botão de modelo de mensagem (ex.: pedido) é ignorado", () => {
  assert.equal(interactiveReplyId({ metadata: { interactive: { button_reply: { id: "ana:pedido", title: "Fazer pedido" } } } }), "ana:pedido");
  assert.equal(interactiveReplyId({ metadata: { interactive: { list_reply: { id: "ana:cesta:grande", title: "Grande" } } } }), "ana:cesta:grande");
  assert.equal(interactiveReplyId({ metadata: { interactive: { button_reply: { id: "confirmar_pedido" } } } }), "");
  assert.equal(interactiveReplyId({ metadata: { interactive: { button_reply: { id: "ana:ABC <script>" } } } }), "");
  assert.equal(interactiveReplyId({ metadata: {} }), "");
  assert.equal(interactiveReplyId(null), "");
});

test("palavras que abrem o menu", () => {
  for (const text of ["menu", "Menu!", "opções", "Opcoes", "ajuda", "Iniciar", "começar", "início"]) assert.equal(menuRequested(text), true, text);
  for (const text of ["quero o menu da cesta", "oi", "preciso de ajuda com meu pedido", ""]) assert.equal(menuRequested(text), false, text);
});

test("ANA_BUTTONS: desligado por padrão, teste só para números de teste, 'on' para todos", () => {
  assert.equal(buttonsMode(undefined), "off");
  assert.equal(buttonsAllowed({ mode: "off", phone: "+5565984491018", testNumbers: "65984491018" }), false);
  assert.equal(buttonsAllowed({ mode: "test", phone: "+5565984491018", testNumbers: "65 98449-1018" }), true);
  assert.equal(buttonsAllowed({ mode: "test", phone: "+5565911112222", testNumbers: "65984491018" }), false);
  assert.equal(buttonsAllowed({ mode: "on", phone: "+5565911112222", testNumbers: "" }), true);
});

test("acompanhar pedido: texto fixo, sem horário de chegada", () => {
  const none = describeOrdersForCustomer([]);
  assert.match(none, /Não encontrei pedidos recentes/);
  const text = describeOrdersForCustomer([
    { code: "DC04", status: "Pedido separado, em expedição", delivered: false, cancelled: false, delivery_date: "2026-11-30", delivery_day: "amanhã", total: "R$ 410,00" },
    { code: "DC03", status: "Pedido entregue", delivered: true, cancelled: false, delivery_date: "2026-11-27", delivery_day: "", total: "R$ 89,90" },
  ]);
  assert.match(text, /Seus pedidos recentes/);
  assert.match(text, /Pedido DC04: Pedido separado, em expedição\. Entrega: amanhã \(30\/11\)\. Total R\$ 410,00\./);
  assert.match(text, /Pedido DC03: Pedido entregue\. Total R\$ 89,90\./);
  assert.doesNotMatch(text, /Entrega: .*27\/11/);
  assert.match(text, /horário exato da entrega depende da rota/);
});

test("transporte: envia a mensagem interativa e recusa estrutura inválida", async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), { status: 200 }); };
  const base = { accessToken: "t", phoneNumberId: "123456789", toE164: "+5565984491018", graphVersion: "v23.0", fetchImpl };
  const result = await sendInteractiveViaMeta({ ...base, interactive: buildMenuMessage() });
  assert.equal(result.providerMessageId, "wamid.X");
  assert.equal(bodies[0].type, "interactive");
  assert.equal(bodies[0].interactive.action.buttons.length, 3);
  await assert.rejects(() => sendInteractiveViaMeta({ ...base, interactive: { type: "button", body: { text: "Oi" }, action: { buttons: [] } } }));
  await assert.rejects(() => sendInteractiveViaMeta({ ...base, interactive: { type: "outro", body: { text: "Oi" } } }));
  assert.equal(bodies.length, 1);
});

test("worker: botões só com ANA_BUTTONS, resposta do botão decidida por código, humano e erro viram atendimento", () => {
  const worker = readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8");
  assert.match(worker, /featureMode\(db,'ANA_BUTTONS'\)/);
  assert.match(worker, /if\(replyId\)return await handleButtonReply/);
  assert.match(worker, /menuRequested\(inboundText\)/);
  assert.match(worker, /replyId==='ana:humano'/);
  assert.match(worker, /replyId==='ana:pedido'/);
  assert.match(worker, /replyId==='ana:acompanhar'/);
  assert.match(worker, /button_unknown/);
  assert.match(worker, /buttons_disabled/);
  assert.match(worker, /menu_send_uncertain/);
});

test("banco: fila aceita só botão/lista com código ana: e o envio interativo tem as mesmas travas do texto", () => {
  const file = readdirSync("supabase/migrations").find((name) => name.endsWith("_ana_interactive_buttons_v1.sql"));
  assert.ok(file);
  const sql = readFileSync("supabase/migrations/" + file, "utf8");
  assert.match(sql, /\^ana:\[a-z0-9_:-\]\{1,60\}\$/);
  assert.match(sql, /ops2_attendance_ai_gate_v1\(v_job\.conversation_id\)/);
  assert.match(sql, /interval '24 hours'/);
  assert.match(sql, /revoke execute on function public\.ops2_ana_begin_live_interactive_send_v1\(uuid, jsonb\) from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.ops2_ana_accept_live_interactive_outbound_v1\(uuid, text, timestamptz\) to service_role/);
});

// ---- Botão de link (cta_url) ----
import { buildCtaUrlMessage, splitSiteLink } from '../supabase/functions/_shared/ana-interactive-v1.mjs';
import assert2 from 'node:assert/strict';
import test2 from 'node:test';

test2('splitSiteLink separa o link personalizado do texto', () => {
  const r = splitSiteLink('Olá Maria! 😊 Para ver o catálogo e fazer seu pedido, acesse: https://www.donaantonia.com.br/site/?catalog_code=1234\n');
  assert2.equal(r.url, 'https://www.donaantonia.com.br/site/?catalog_code=1234');
  assert2.equal(r.body, 'Olá Maria! 😊 Para ver o catálogo e fazer seu pedido, acesse:');
});
test2('splitSiteLink aceita www sem https e ponto final', () => {
  const r = splitSiteLink('Para fazer seu pedido, acesse www.donaantonia.com.br. Qualquer dúvida me chame.');
  assert2.equal(r.url, 'https://www.donaantonia.com.br/site/');
  assert2.ok(!r.body.includes('donaantonia'));
});
test2('splitSiteLink ignora texto sem link, com 2 links ou link de outro site', () => {
  assert2.equal(splitSiteLink('Olá, tudo bem?'), null);
  assert2.equal(splitSiteLink('www.donaantonia.com.br e https://www.donaantonia.com.br/site/'), null);
  assert2.equal(splitSiteLink('Acesse https://golpe.com/x para ver ofertas'), null);
  assert2.equal(splitSiteLink('www.donaantonia.com.br'), null);
});
test2('buildCtaUrlMessage monta o botão e recusa outros endereços', () => {
  const m = buildCtaUrlMessage({ body: 'Veja o catálogo:', url: 'https://www.donaantonia.com.br/site/?catalog_code=1234' });
  assert2.deepEqual(m, { type: 'cta_url', body: { text: 'Veja o catálogo:' }, action: { name: 'cta_url', parameters: { display_text: 'Abrir catálogo', url: 'https://www.donaantonia.com.br/site/?catalog_code=1234' } } });
  assert2.throws(() => buildCtaUrlMessage({ body: 'x', url: 'https://outro.com/' }));
  assert2.throws(() => buildCtaUrlMessage({ body: 'x', buttonText: 'a'.repeat(21) === 'a'.repeat(21) ? '' : 'ok', url: 'https://www.donaantonia.com.br/' }));
});
test2('transporte envia cta_url e rejeita endereço de fora', async () => {
  let sent;
  const fetchImpl = async (_u, o) => { sent = JSON.parse(o.body); return new Response(JSON.stringify({ messages: [{ id: 'wamid.X' }] }), { status: 200 }); };
  const ok = buildCtaUrlMessage({ body: 'Veja:', url: 'https://www.donaantonia.com.br/site/' });
  await sendInteractiveViaMeta({ accessToken: 't', phoneNumberId: '123456789', toE164: '+5565984491018', interactive: ok, graphVersion: 'v23.0', fetchImpl });
  assert2.equal(sent.interactive.type, 'cta_url');
  await assert2.rejects(sendInteractiveViaMeta({ accessToken: 't', phoneNumberId: '123456789', toE164: '+5565984491018', interactive: { ...ok, action: { name: 'cta_url', parameters: { display_text: 'Abrir', url: 'https://outro.com/' } } }, graphVersion: 'v23.0', fetchImpl }));
});

test2('worker: texto com link do site vira botão, com texto como reserva', () => {
  const worker = readFileSync('supabase/functions/whatsapp-ana-worker-v1/index.ts', 'utf8');
  assert2.match(worker, /splitSiteLink\(result\.response_text\)/);
  assert2.match(worker, /link_button_send_uncertain/);
});
