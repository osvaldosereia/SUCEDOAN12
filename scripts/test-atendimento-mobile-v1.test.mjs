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

test("etapa 2: lida pela equipe e respostas prontas ficam no servidor, sem tabela nova de respostas", () => {
  const edge = read("supabase/functions/site-admin-v1/index.ts");
  const js = read("site/admin/atendimento.js");
  const sql = read("supabase/migrations/20261204160000_attendance_reads_quick_replies_v1.sql");
  for (const action of ["whatsapp_conversation_mark_read", "whatsapp_quick_replies_list", "whatsapp_quick_reply_save", "whatsapp_quick_reply_delete"]) {
    assert.ok(edge.includes(`action === "${action}"`), action);
    assert.ok(js.includes(`"${action}"`), action + " na tela");
  }
  // contagem de não lidas na lista, sem derrubar a lista se a tabela ainda não existir
  assert.match(edge, /const readsAvailable = !readsResult\.error && !inboundResult\.error/);
  assert.match(edge, /unread_count: readsAvailable \? unreadByConversation\.get\(uuid\(row\.id\)\) \|\| 0 : null/);
  assert.match(js, /typeof item\.unread_count === "number"/);
  // respostas prontas usam a tabela que já existia (título e texto); apagar só desativa
  assert.match(edge, /from\("attendance_quick_replies_v1"\)\.select\("id,title,content,sort_order,created_at"\)/);
  assert.match(edge, /update\(\{ is_active: false \}\)\.eq\("id", id\)/);
  assert.ok(!/create table[^;]*attendance_quick_replies_v1/i.test(sql.replace(/--.*$/gm, "")), "não recria a tabela de respostas prontas");
  // migração: tabela fechada para o público e tudo que existe começa como lido
  assert.match(sql, /create table if not exists public\.attendance_conversation_reads_v1/);
  assert.match(sql, /conversation_id uuid primary key references public\.conversations \(id\) on delete cascade/);
  assert.match(sql, /enable row level security;/);
  assert.match(sql, /revoke all on public\.attendance_conversation_reads_v1 from public, anon, authenticated;/);
  assert.ok(!/create policy/i.test(sql));
  assert.match(sql, /insert into public\.attendance_conversation_reads_v1 \(conversation_id, last_read_at\)\s+select id, now\(\) from public\.conversations/);
});

test("etiquetas pelo celular: criar, editar, excluir, aplicar na conversa e filtrar a lista", () => {
  const js = read("site/admin/atendimento.js");
  const edge = read("supabase/functions/site-admin-v1/index.ts");
  for (const action of ["whatsapp_labels_list", "whatsapp_label_save", "whatsapp_label_deactivate", "whatsapp_conversation_labels_set"]) {
    assert.ok(js.includes(`"${action}"`), action + " na tela");
    assert.ok(edge.includes(`action === "${action}"`), action + " no servidor");
  }
  assert.match(js, /label_id: state\.labelFilter \|\| ""/);
  // a cor enviada é sempre do formato que o servidor exige (#rrggbb)
  for (const color of js.match(/LABEL_COLORS = \[([^\]]+)\]/)[1].match(/#[0-9a-f]{6}/gi)) assert.match(color, /^#[0-9a-f]{6}$/);
  // etiquetas automáticas do sistema não podem ser aplicadas nem excluídas pela tela
  assert.match(js, /locked \? " disabled"|mode === "apply" && locked/);
  assert.match(js, /locked = label && label\.system_managed === true/);
});
