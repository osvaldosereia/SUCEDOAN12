import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("a aba Entregas do Admin é só a busca por código (sem cadastro de entregadores)", () => {
  const html = read("site/admin/index.html");
  const start = html.indexOf('data-panel="delivery"');
  const end = html.indexOf('data-panel="instagram"');
  const panel = html.slice(start, end);
  assert.match(panel, /id="delivery-desk-root"/);
  for (const gone of ["delivery-team-section", "delivery-driver-form", "delivery-driver-list", "delivery-admin-action-status", "Entregadores", "Cadastro e link do app",
    "delivery-route-plan", "delivery-routes-list", "delivery-driver-tabs", "delivery-depot", "delivery-suggest-routes"]) {
    assert.ok(!panel.includes(gone), gone + " não existe mais");
  }
  assert.ok(!html.includes("delivery-address-dialog"));
  assert.match(html, /href="\.\.\/entregador\/order-desk\.css\?v=\d+"/);
  assert.match(read("site/admin/admin.js"), /name === "delivery"\) window\.DonaDeliveryAdmin\?\.load\(\)/);
});

test("Admin e a página de Entregas montam a mesma mesa, com o login de quem entrou", () => {
  const js = read("site/admin/delivery-admin.js");
  assert.match(js, /import\("\.\.\/entregador\/order-desk\.js\?v=\d+"\)/);
  assert.match(js, /mountOrderDesk\(\$\("delivery-desk-root"\), \{ call, upload, canSaveLocation: touchDevice\(\) \}\)/);
  assert.match(js, /"x-admin-code": window\.DonaAdminAuth\?\.getCode\?\.\(\)/);
  assert.match(js, /window\.DonaDeliveryAdmin = \{ load \}/);
  for (const gone of ["admin_team", "issue_driver_access", "revoke_driver_access", "driver_save", "delivery-driver", "delivery-team"]) assert.ok(!js.includes(gone), gone + " saiu da tela");
  assert.ok(js.split("\n").length < 90, "o arquivo ficou pequeno");
  const css = read("site/admin/delivery-admin.css");
  for (const gone of [".delivery-driver", ".delivery-team", ".delivery-active-toggle", ".delivery-form-actions"]) assert.ok(!css.includes(gone), gone + " saiu dos estilos");
});

test("lista de pedidos: sem seleção de entregador e sem atalho de entrega; pedidos que voltaram ficam fora da expedição", () => {
  const orders = read("site/admin/orders-admin.js");
  assert.ok(!/order-driver-select|data-order-driver|renderDriverSelector|deliveryContext|data-order-delivery-open|ENTREGADOR/.test(orders));
  assert.ok(!/ENTREGADOR|Selecionar entregador/.test(read("site/admin/orders-admin.css")));
  assert.match(orders, /!order\.delivery_failure_case/);
  const site = read("supabase/functions/site-admin-v1/index.ts");
  assert.match(site, /async function attachOpenReturnCases/);
  assert.match(site, /\.neq\("status", "closed"\)/);
});

test("servidor lista entregadores com o estado do link, só para o Admin", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  const adminAuth = edge.indexOf("await requireAdmin(req);\n    if (action === \"admin_dashboard\"");
  const adminTeam = edge.indexOf('action === "admin_team"');
  assert.ok(adminAuth > 0 && adminTeam > adminAuth, "admin_team só depois de requireAdmin");
  assert.match(edge, /async function adminTeam\(\)/);
  assert.match(edge, /\.is\("revoked_at", null\)/);
});
