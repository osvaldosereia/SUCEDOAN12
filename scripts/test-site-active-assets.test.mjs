import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../", import.meta.url);
const has = (path) => existsSync(new URL(path, root));
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("the admin loads exactly one copy of the WhatsApp editor", () => {
  const references = [...read("site/admin/index.html").matchAll(/<script\b[^>]*\bsrc="(whatsapp-admin[^"?]*\.js)(?:\?[^"]*)?"/g)];
  assert.deepEqual(references.map((ref) => ref[1]), ["whatsapp-admin-fixed.js"]);
  assert.ok(has("site/admin/whatsapp-admin-fixed.js"));
  assert.ok(!has("site/admin/whatsapp-admin.js"));
  assert.ok(!has("site/admin/whatsapp-admin-runtime.js"));
});

test("the public checkout pages use a common version of the checkout code", () => {
  const entries = ["site/loja-classica.html", "site/experimento.html", "site/versao-anterior.html"];
  const versions = entries.map((entry) => {
    const scripts = [...read(entry).matchAll(/<script\b[^>]*\bsrc="storefront\/checkout\.js\?v=([1-9]\d*)"/g)];
    assert.equal(scripts.length, 1, entry);
    return scripts[0][1];
  });
  assert.equal(new Set(versions).size, 1);
});

test("the old driver page is only a notice and the deliveries page carries the desk", () => {
  const notice = read("site/entregador/index.html");
  assert.doesNotMatch(notice, /<script/, "the notice runs no script");
  assert.match(notice, /<meta http-equiv="refresh" content="\d+; url=\.\.\/admin\/entregas\.html">/);
  assert.match(notice, /<link rel="stylesheet" href="aviso\.css\?v=\d+">/);
  assert.ok(has("site/entregador/aviso.css"));
  for (const gone of ["site/entregador/driver.js", "site/entregador/driver.css", "site/entregador/manifest.webmanifest"]) assert.ok(!has(gone), gone + " saiu");
  // os módulos da mesa seguem no mesmo lugar, usados pelo Admin e pela página de Entregas
  for (const kept of ["site/entregador/order-desk.js", "site/entregador/order-desk.css", "site/entregador/driver-gps.mjs", "site/entregador/driver-photo.mjs"]) assert.ok(has(kept), kept);

  const page = read("site/admin/entregas.html");
  assert.match(page, /<body class="admin-page desk-page" data-admin-scope="desk">/);
  assert.match(page, /<script src="admin-auth\.js\?v=\d+" defer><\/script>/);
  assert.match(page, /<script type="module" src="delivery-admin\.js\?v=\d+"><\/script>/);
  assert.match(page, /<link rel="stylesheet" href="entregas\.css\?v=\d+">/);
  assert.match(page, /id="delivery-desk-root"/);
  assert.match(page, /id="admin-logout"/);
  for (const file of ["site/admin/entregas.css", "site/admin/entregas.webmanifest"]) assert.ok(has(file), file);
  // a página só liga a mesa; nenhum módulo das outras abas do Admin
  const scripts = [...page.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ["../config.js", "admin-auth.js", "delivery-admin.js"]);
  // as versões que o Admin completo carrega são as mesmas da página de Entregas
  const admin = read("site/admin/index.html");
  for (const asset of ["admin-auth\\.js", "delivery-admin\\.js", "delivery-admin\\.css", "admin\\.css"]) {
    const version = (html) => html.match(new RegExp(`(?:=")${asset}\\?v=(\\d+)`))?.[1];
    assert.ok(version(page), asset);
    assert.equal(version(page), version(admin), asset + " na mesma versão");
  }
  assert.match(read("site/admin/entregas.webmanifest"), /"start_url": "\/site\/admin\/entregas\.html"/);
});
