import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as carrinho from "../site/loja/carrinho.mjs";
import { linkDoCodigo, mensagem, dataBr, medidas } from "../site/loja/partilha.mjs";
import { cartFromOrderItems } from "../supabase/functions/_shared/order-duplicate-basket-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const sql = read("supabase/migrations/20261230100000_cestas_compartilhadas_v1.sql");
const store = read("supabase/functions/storefront-v2/index.ts");
const admin = read("supabase/functions/site-admin-v1/index.ts");
const orders = read("site/admin/orders-admin.js");

test("código tem 2 letras e 2 números, sem letras que se confundem", () => {
  assert.match(sql, /\^\[A-HJKMNPR-Z\]\{2\}\[0-9\]\{2\}\$/);
  assert.equal(linkDoCodigo("AB27"), "https://donaantonia.com.br/site/#codigo/AB27");
});

test("mensagem leva nome, valor, validade e código, sem dado de quem mandou", () => {
  const texto = mensagem("Cesta Média", 34000, "AB27", "2027-01-01");
  for (const parte of [/Cesta Média/, /340,00/, /01\/01\/2027/, /AB27/]) assert.match(texto, parte);
  assert.equal(dataBr("2027-01-01"), "01/01/2027");
});

test("imagem da cesta cresce com os produtos, 5 por linha", () => {
  assert.equal(medidas(27).colunas, 5);
  assert.ok(medidas(50).colunas >= 5);
});

test("tabela e funções das cestas compartilhadas só para o servidor", () => {
  assert.match(sql, /shared_baskets_v1 enable row level security/);
  assert.doesNotMatch(sql, /grant[^;]*to (anon|authenticated)/i);
});

test("preço do código é fechado no banco e no orçamento, e vencido é recusado", () => {
  assert.match(sql, /shared_basket_unit_price_v1/);
  assert.match(store, /shared_basket_expired/);
  assert.match(store, /shareAllowed/);
});

test("pedido duplicado no Admin não reaproveita o código", () => {
  assert.match(admin, /sourceCart\.map\(\(\{ share_code: _code, \.\.\.row \}/);
});

test("quantidade de cestas iguais começa em 1, tem limite e vai no pedido", () => {
  assert.equal(carrinho.MAXIMO_DE_CESTAS, 10);
  const linha = cartFromOrderItems([{ type: "basket_mold", id: "b", qty: 3 }], [
    { product_id: "p", quantity: 6, metadata: { history_kind: "basket_mold_component", basket_id: "b", position_id: "x" } },
  ]);
  assert.deepEqual([linha[0].qty, linha[0].components[0].quantity], [3, 2]);
});

test("Admin, página do pedido e WhatsApp dizem quantas cestas iguais são", () => {
  assert.match(orders, /CESTAS IGUAIS/);
  assert.match(orders, /em cada cesta/);
  assert.match(read("site/pedido.js"), /cestas iguais/);
  assert.match(read("supabase/functions/admin-orders-v1/index.ts"), /\["basket","basket_mold"\]\.includes\(text\(item\.type,30\)\)/);
});

test("Admin: tela dos códigos lista, mostra os pedidos e abre a loja no código", () => {
  const tela = read("site/admin/shared-baskets-admin.js");
  assert.match(tela, /shared_baskets_list/);
  assert.match(tela, /shared_basket_detail/);
  assert.match(tela, /href="\.\.\/#codigo\/\$\{encodeURIComponent\(code\)\}"/);
  assert.match(read("site/admin/admin.js"), /DonaSharedBasketsAdmin\?\.load\(\)/);
  const lista = admin.slice(admin.indexOf("async function sharedBasketsList()"), admin.indexOf("async function sharedBasketDetail("));
  // Pedido cancelado não conta, e a lista não traz telefone nem nome de cliente.
  assert.match(lista, /cancelled/);
  assert.doesNotMatch(lista, /phone|customer/);
});
