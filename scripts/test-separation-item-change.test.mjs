import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ui = readFileSync("site/admin/orders-admin.js", "utf8");
const server = readFileSync("supabase/functions/site-admin-v1/index.ts", "utf8");
const sql = readFileSync("supabase/migrations/20261202120000_order_separation_item_change_v1.sql", "utf8");

test("Admin: produto já conferido pode ser corrigido (Encontrado <-> Não encontrado)", () => {
  assert.match(ui, /function separationButton\(/);
  assert.match(ui, /change: wasChecked,/);
  // o botão do estado atual fica marcado e desligado; Substituir só vale para pendente
  assert.match(ui, /\(target === "substituted" && done\)/);
  assert.ok(!/state\.busy \|\| done \|\| !hasSeparator/.test(ui));
});

test("servidor: ação de correção usa a função nova e nunca aceita 'substituted'", () => {
  assert.match(server, /input\.change === true && state !== "substituted"/);
  assert.match(server, /ops2_admin_change_order_separation_item_v1/);
});

test("banco: a correção trava ao concluir a separação, reativa o produto e devolve a reserva", () => {
  assert.match(sql, /separation_already_completed/);
  assert.match(sql, /item_not_checked_yet/);
  assert.match(sql, /update public\.products set is_active = true/);
  assert.match(sql, /set status = 'reserved'/);
  assert.match(sql, /grant execute on function public\.ops2_admin_change_order_separation_item_v1/);
});

test("separação: cards verticais, foto grande, quantidade em destaque e botões empilhados", () => {
  const css = readFileSync("site/admin/orders-admin.css", "utf8");
  assert.match(css, /\.separation-sheet \.separation-item \{\s*display: flex; flex-direction: column;/);
  assert.match(css, /\.separation-sheet \.separation-item-quantity b \{ font-size: 2\.2rem;/);
  assert.match(css, /\.separation-sheet \.separation-item-actions \{\s*display: grid; grid-template-columns: 1fr;/);
  assert.match(ui, /Quantidade <b>/);
});

test("separação: etiqueta grande no meio da foto e botão clicado apagado", () => {
  const css = readFileSync("site/admin/orders-admin.css", "utf8");
  assert.match(ui, /function separationStamp\(/);
  for (const text of ["SEPARADO ✓", "NÃO ENCONTRADO", "SUBSTITUÍDO"]) assert.ok(ui.includes(text));
  assert.match(css, /\.separation-stamp \{\s*position: absolute; left: 50%; top: 50%/);
  assert.match(css, /button\.is-current:disabled \{ opacity: \.38;/);
});
