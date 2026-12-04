import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { itemImageUrl, productIdsMissingImage, visibleItems } from "../supabase/functions/_shared/delivery-desk-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const ID_A = "4a0380fc-3c73-4de5-bc0a-b30333b375c8";
const ID_B = "cf6fcfbe-e45c-45f7-a6ae-5ffafa5cabd0";

test("foto do produto: a do pedido vale primeiro; sem ela, a do cadastro; sem nenhuma, fica sem foto", () => {
  const catalog = new Map([[ID_A, "https://donaantonia.com.br/site/img/a.webp"], [ID_B, "https://donaantonia.com.br/site/img/b.webp"]]);
  const rows = [
    { name_snapshot: "Feijão", quantity: "2.000", metadata: { image_url: "https://donaantonia.com.br/site/img/do-pedido.webp", selected_product_id: ID_A, history_kind: "basket_mold_component" } },
    { name_snapshot: "Arroz", quantity: 1, product_id: ID_A, metadata: {} },
    { name_snapshot: "Açúcar", quantity: 1, product_id: null, metadata: { selected_product_id: ID_B.toUpperCase() } },
    { name_snapshot: "Sabonete", quantity: 3, product_id: "00000000-0000-4000-8000-000000000000", metadata: {} },
  ];
  assert.deepEqual(visibleItems(rows, catalog), [
    { name: "Feijão", quantity: 2, image_url: "https://donaantonia.com.br/site/img/do-pedido.webp" },
    { name: "Arroz", quantity: 1, image_url: "https://donaantonia.com.br/site/img/a.webp" },
    { name: "Açúcar", quantity: 1, image_url: "https://donaantonia.com.br/site/img/b.webp" },
    { name: "Sabonete", quantity: 3, image_url: null },
  ]);
  assert.equal(itemImageUrl(rows[0], null), "https://donaantonia.com.br/site/img/do-pedido.webp");
  assert.equal(itemImageUrl(rows[1], null), "", "sem o cadastro à mão não inventa foto");
});

test("só busca no cadastro os produtos que vieram sem foto no pedido", () => {
  const rows = [
    { product_id: ID_A, metadata: { image_url: "https://x.test/a.webp" } },
    { product_id: ID_B.toUpperCase(), metadata: {} },
    { product_id: ID_B, metadata: { selected_product_id: ID_B } },
    { product_id: null, metadata: {} },
    { product_id: "não-é-id", metadata: { image_url: "" } },
  ];
  assert.deepEqual(productIdsMissingImage(rows), [ID_B]);
  assert.deepEqual(productIdsMissingImage(null), []);
});

test("foto só aceita endereço https (nada de javascript:, data:, http ou texto solto)", () => {
  for (const bad of ["javascript:alert(1)", "data:image/png;base64,AAAA", "http://donaantonia.com.br/a.webp", "//x.test/a.webp", "foto.webp", "https://x.test/a b.webp", 'https://x.test/a".webp', "", null, undefined, 42]) {
    assert.equal(itemImageUrl({ metadata: { image_url: bad } }, null), "", String(bad));
  }
  assert.equal(itemImageUrl({ metadata: { image_url: " https://ssbesxgaijknwsjbsbcz.supabase.co/storage/v1/object/public/product-images/a.webp " } }, null), "https://ssbesxgaijknwsjbsbcz.supabase.co/storage/v1/object/public/product-images/a.webp");
  assert.equal(itemImageUrl({ metadata: { image_url: "https://x.test/" + "a".repeat(600) } }, null), "", "endereço absurdamente longo não vale");
});

test("a linha da cesta continua escondida e cada produto leva a sua foto", () => {
  const rows = [
    { name_snapshot: "Mini Completa", quantity: 1, metadata: { history_kind: "basket_mold", image_url: "https://x.test/cesta.webp" } },
    { name_snapshot: "Café", quantity: 1, metadata: { history_kind: "basket_mold_component", image_url: "https://x.test/cafe.webp" } },
  ];
  assert.deepEqual(visibleItems(rows), [{ name: "Café", quantity: 1, image_url: "https://x.test/cafe.webp" }]);
});

test("servidor monta o card com a foto de cada produto sem derrubar o card se o cadastro falhar", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  assert.match(edge, /select\("name_snapshot,quantity,product_id,metadata"\)/);
  assert.match(edge, /const missingImages = productIdsMissingImage\(itemsQ\.data \|\| \[\]\)/);
  assert.match(edge, /db\.from\("products"\)\.select\("id,image_url"\)\.in\("id", missingImages\)/);
  assert.match(edge, /if \(found\.error\) console\.error\("desk_item_images", jsonError\(found\.error\)\)/);
  assert.match(edge, /const items = visibleItems\(itemsQ\.data \|\| \[\], productImages\)/);
});

test("Ver produtos: 2 colunas, foto grande, quantidade em destaque na foto e nome pequeno", () => {
  const js = read("site/entregador/order-desk.js");
  const css = read("site/entregador/order-desk.css");
  assert.match(js, /<ul class="odesk-items is-photos">/);
  assert.match(js, /class="odesk-item-photo"/);
  assert.match(js, /<img src="\$\{esc\(i\.image_url\)\}" alt="" loading="lazy" decoding="async">/);
  assert.match(js, /<b class="odesk-item-qty">\$\{esc\(amount\(i\.quantity\)\)\}×<\/b>/);
  assert.match(js, /<span class="odesk-item-name">\$\{esc\(i\.name\)\}<\/span>/);
  assert.match(js, /dialog\.addEventListener\("error", \(event\) => \{ if \(event\.target instanceof HTMLImageElement/, "foto que não carrega vira quadro neutro");
  assert.match(css, /\.odesk-items\.is-photos \{ grid-template-columns: 1fr 1fr;/);
  assert.match(css, /\.odesk-item-photo \{[^}]*aspect-ratio: 1 \/ 1;/);
  assert.match(css, /\.odesk-item-photo img \{[^}]*object-fit: contain;/);
  assert.match(css, /\.odesk-item-qty \{[^}]*font-size: 1\.35rem; font-weight: 900;/);
  assert.match(css, /\.odesk-item-name \{[^}]*font-size: \.78rem;/);
});
