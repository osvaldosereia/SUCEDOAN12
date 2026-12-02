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
