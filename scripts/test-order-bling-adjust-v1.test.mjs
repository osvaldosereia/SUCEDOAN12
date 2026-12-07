import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { orderFiscalStatus } from "../supabase/functions/_shared/order-fiscal-status-v1.mjs";

const source = readFileSync(new URL("../supabase/functions/site-admin-v1/index.ts", import.meta.url), "utf8");
const ui = readFileSync(new URL("../site/admin/orders-admin.js", import.meta.url), "utf8");

test("pedido não enviado ao Bling oferece reenvio e lista produtos sem cadastro", () => {
  const status = orderFiscalStatus({
    bling_verified: false, bling_verify_error: "order_not_write_eligible",
    bling_verify_unresolved: [{ name: "Lava-Roupas Brilhante 2,2 kg", reason: "product_not_linked", product_id: "x" }],
  });
  assert.equal(status.can_resend, true);
  assert.equal(status.can_create_products, true);
  assert.match(status.detail, /Lava-Roupas Brilhante/);
});

test("pedido já enviado não oferece reenvio", () => {
  const status = orderFiscalStatus({ bling_verified: true, fiscal_auto_stage: "processing" });
  assert.notEqual(status.can_resend, true);
});

test("rotas de reenvio e ajuste existem e bloqueiam nota autorizada", () => {
  assert.match(source, /action === "order_resend_bling"/);
  assert.match(source, /action === "order_adjust_total"/);
  assert.equal((source.match(/invoice_already_authorized/g) || []).length >= 2, true);
  assert.match(source, /adjustment_exceeds_total/);
});

test("ajuste: desconto reduz e acréscimo aumenta o total, e reenvia ao Bling após a separação", () => {
  assert.match(source, /kind === "discount" \? beforeCents - amountCents : beforeCents \+ amountCents/);
  assert.match(source, /if \(separation\.done\) \{\s*try \{\s*const result: any = await runSeparationFiscalIntegration/);
});

test("cadastro de produto no Bling só acontece quando o operador confirma", () => {
  assert.match(source, /input\.create_missing_products === true/);
  assert.match(ui, /window\.confirm\("O Bling não aceitou o pedido porque estes produtos/);
});

test("duplicar pedido multiplica as quantidades e usa o checkout normal", () => {
  assert.match(source, /action === "order_duplicate"/);
  assert.match(source, /create_vitrine_cart_order_v3/);
  assert.match(source, /qty: Math\.min\(999, Math\.round\(Number\(row\.qty \|\| 1\) \* multiplier\)\)/);
  assert.match(source, /delete customer\.expected_total_cents/);
  assert.match(ui, /data-order-duplicate/);
});

test("duplicar mantém produtos indisponíveis numa lista para substituir e a troca reserva estoque", () => {
  assert.match(source, /pending_replacements: pending/);
  assert.match(source, /action === "order_replace_pending"/);
  assert.match(source, /reserve_vitrine_order_stock_v1/);
  assert.match(source, /order_already_confirmed/);
  assert.match(ui, /PRODUTOS PARA SUBSTITUIR/);
  assert.match(ui, /ainda sem substituição/);
});

test("pedido preso atrás de outra nota mostra qual pedido e qual nota estão travando", async () => {
  assert.match(source, /fiscalLockHolderNote/);
  assert.match(source, /fiscal_auto_blocked_by/);
  const { orderFiscalStatus } = await import("../supabase/functions/_shared/order-fiscal-status-v1.mjs");
  const status = orderFiscalStatus({
    bling_verified: true, fiscal_auto_attempted: true, fiscal_auto_stage: "blocked",
    fiscal_auto_error: "fiscal_operation_in_progress",
    fiscal_auto_blocked_by: "Aguardando a nota 000507 do pedido DC104, que ainda não foi autorizada no Bling.",
  });
  assert.match(status.detail, /000507 do pedido DC104/);
});

test("trava fiscal única não fica presa: solta ao ficar pendente e é retomada se abandonada", () => {
  const hub = readFileSync(new URL("../supabase/functions/admin-service-intelligence-v1/index.ts", import.meta.url), "utf8");
  assert.match(hub, /async function releaseStaleFiscalLock/);
  assert.match(hub, /FISCAL_LOCK_STALE_MS=300000/);
  assert.match(hub, /dispatch_fiscal_stale_lock_released/);
  // caminho manual: não mantém mais a trava quando a nota fica pendente
  assert.doesNotMatch(hub, /operation_closed:false,reconcile_only_next:true,production_mode/);
  assert.match(hub, /releaseStaleFiscalLock\(sb,preview\.source_order_id\)/);
  assert.match(hub, /releaseStaleFiscalLock\(sb,sourceOrderId\)/);
});
