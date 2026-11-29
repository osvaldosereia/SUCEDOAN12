import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const edge = read("supabase/functions/site-admin-v1/index.ts");
const admin = read("site/admin/orders-admin.js");

test("cancelar pedido grava motivo e autor sem desfazer o cancelamento se a gravação falhar", () => {
  assert.match(edge, /async function cancelSiteOrder\(input: any, cancelledBy = "Admin"\)/);
  assert.match(edge, /update\(\{ cancel_reason: reason \|\| null, cancelled_by:/);
  assert.match(edge, /console\.error\("order_cancel_reason_save_failed"/);
  assert.match(edge, /cancelSiteOrder\(input, adminAccess\.name/);
});

test("o Admin pergunta o motivo (opcional) e desiste se a pessoa apertar Cancelar", () => {
  assert.match(admin, /window\.prompt\("Motivo do cancelamento/);
  assert.match(admin, /if \(reason === null\) return;/);
  assert.match(admin, /order_cancel", \{ order_id: id, reason:/);
});

test("a migração das colunas existe", () => {
  const sql = read("supabase/migrations/20261129062646_orders_cancel_reason_and_author_v1.sql");
  assert.match(sql, /add column if not exists cancel_reason text/);
  assert.match(sql, /add column if not exists cancelled_by text/);
});
