import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const html = read("site/admin/index.html");
const admin = read("site/admin/admin.js");
const edge = read("supabase/functions/site-admin-v1/index.ts");
const TELAS = ["overview", "reports", "orders", "quotes", "delivery", "alerts", "invoices", "purchase-xml", "quick-balance", "customers", "postsale", "receipts", "cards", "baskets", "extra-sections", "builder-categories", "products", "whatsapp", "instagram"];

test("nenhuma tela do Admin se perdeu na nova organização", () => {
  for (const tela of [...TELAS, "featured", "shared-baskets", "settings"]) {
    assert.equal(html.split(`data-view="${tela}"`).length, 2, "um botão para " + tela);
    assert.equal(html.split(`data-panel="${tela}"`).length, 2, "um painel para " + tela);
  }
  const areas = [...html.matchAll(/data-area="(\w+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(areas, [...html.matchAll(/data-area-group="(\w+)"/g)].map((m) => m[1]).sort());
  assert.equal(areas.length, 6);
  for (const id of ["storefront-maintenance-toggle", "bling-reauthorize", "alerts-unread-badge", "orders-printers-open", "area-more-sheet"]) assert.equal(html.split(`id="${id}"`).length, 2, id);
  assert.match(admin, /DonaPainelAdmin\?\.shown\(name\)/);
});

test("Destaques: lista, salva na hora e tem limite no servidor e no banco", () => {
  const js = read("site/admin/featured-admin.js");
  assert.match(js, /featured_products_list/);
  assert.match(js, /featured_products_save/);
  assert.match(edge, /action === "featured_products_save"/);
  assert.match(edge, /const FEATURED_LIMIT = 24/);
  // O aviso de vencido precisa da validade vinda do servidor.
  assert.match(js, /vencido em/);
  const lista = edge.slice(edge.indexOf("async function featuredProductsList()"), edge.indexOf("async function featuredProductsSave("));
  assert.match(lista, /validity_date/);
  const sql = read("supabase/migrations/20261229200000_site_featured_products_v1.sql");
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /featured_too_many/);
  assert.match(sql, /revoke all[\s\S]*anon/i);
  assert.match(read("supabase/functions/storefront-v2/index.ts"), /site_featured_products/);
});

test("Hoje usa só contagens e não traz dados de clientes", () => {
  const inicio = edge.indexOf("async function todaySummary()");
  const fn = edge.slice(inicio, edge.indexOf("\n}\n", inicio));
  assert.match(fn, /head: true/);
  assert.doesNotMatch(fn, /customer|phone|wa_contact/);
});

test("Entregas e Atendimento continuam com os seus próprios arquivos", () => {
  const entregas = read("site/admin/entregas.html"), atendimento = read("site/admin/atendimento.html");
  for (const pagina of [entregas, atendimento]) assert.doesNotMatch(pagina, /painel-admin|featured-admin/);
});
