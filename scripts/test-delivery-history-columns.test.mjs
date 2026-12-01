import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Colunas reais de public.order_delivery_return_cases (conferidas no banco de produção).
const COLUMNS = new Set([
  "id", "order_id", "attempt_number", "reason_code", "reason_label", "note", "status",
  "recommended_disposition", "final_disposition", "failed_at", "failed_by", "returned_at",
  "returned_by", "closed_at", "resolution", "resolution_ref", "idempotency_key", "metadata",
  "reschedule_date", "reschedule_requested_at", // migração 20261201210000
]);

test("o histórico de entregas não entregues só pede colunas que existem na tabela", () => {
  const source = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
  const match = source.match(/from\("order_delivery_return_cases"\)\s*\.select\("([^"]+)"\)/);
  assert.ok(match, "consulta de order_delivery_return_cases não encontrada");
  const missing = match[1].split(",").map((name) => name.trim()).filter((name) => !COLUMNS.has(name));
  assert.deepEqual(missing, []);
});
