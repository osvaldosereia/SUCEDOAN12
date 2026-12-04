import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("a página de atendimento do celular usa o login do Admin e só os módulos dela", () => {
  const page = read("site/admin/atendimento.html");
  assert.match(page, /<body class="admin-page atend-page">/);
  assert.match(page, /<script src="admin-auth\.js\?v=\d+" defer><\/script>/);
  assert.match(page, /<script src="atendimento\.js\?v=\d+" defer><\/script>/);
  assert.match(page, /<link rel="stylesheet" href="atendimento\.css\?v=\d+">/);
  assert.match(page, /<link rel="manifest" href="atendimento\.webmanifest">/);
  for (const id of ["admin-login", "admin-user-login-form", "admin-app", "admin-logout", "list", "messages", "composer", "draft", "seg", "chips"]) assert.match(page, new RegExp(`id="${id}"`), id);
  const scripts = [...page.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ["../config.js", "admin-auth.js", "atendimento.js"]);
  for (const file of ["site/admin/atendimento.css", "site/admin/atendimento.js", "site/admin/atendimento.webmanifest"]) assert.ok(existsSync(new URL("../" + file, import.meta.url)), file);
  assert.match(read("site/admin/atendimento.webmanifest"), /"start_url": "\/site\/admin\/atendimento\.html"/);
  assert.match(read("site/admin/index.html"), /href="atendimento\.html">Abrir no modo celular</);
});

test("o atendimento só fala com as funções de conversa que já existem no servidor, com chave de envio", () => {
  const js = read("site/admin/atendimento.js");
  const edge = read("supabase/functions/site-admin-v1/index.ts");
  const actions = new Set([...js.matchAll(/request\("(whatsapp_[a-z_]+)"/g)].map((m) => m[1]));
  assert.ok(actions.size >= 8, [...actions].join(","));
  for (const action of actions) assert.ok(edge.includes(`action === "${action}"`), action + " existe no servidor");
  assert.match(js, /whatsapp_conversation_send_media/);
  assert.match(js, /idempotency_key/);
  assert.match(js, /uid\("admin-text"\)/);
  assert.match(js, /uid\("admin-media"\)/);
  // janela de 24 horas respeitada na tela (o servidor também confere)
  assert.match(js, /WINDOW_MS = 24 \* 60 \* 60 \* 1000/);
  assert.match(js, /service_window_closed/);
  // mídia só de endereço do próprio Supabase
  assert.match(js, /url\.origin !== new URL\(base\)\.origin/);
  // nada de HTML solto do cliente: o texto das mensagens passa por esc()
  assert.ok(!/innerHTML\s*=\s*[^;]*text_body(?!.*esc|.*linkify)/.test(js.replace(/linkify\(message\.text_body/g, "ok")));
});

test("a lista de conversas devolve a última mensagem e o horário da última do cliente", () => {
  const edge = read("supabase/functions/site-admin-v1/index.ts");
  assert.match(edge, /const previewQuery = pageIds\.length/);
  assert.match(edge, /last_message: previewByConversation\.get\(uuid\(row\.id\)\) \|\| null/);
  assert.match(edge, /last_inbound_at: row\.last_inbound_at \|\| null/);
  assert.match(edge, /select\("id,whatsapp_account_id,wa_contact_e164,status,stage,mode,human_required,last_inbound_at"\)/);
  assert.match(edge, /last_inbound_at: conversation\.last_inbound_at \|\| null/);
  // a prévia é curta e sem dados de contato
  assert.match(edge, /\.slice\(0, 120\)/);
});
