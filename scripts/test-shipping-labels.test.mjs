import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_LABEL_VOLUMES, labelSizeKey, shippingLabelInfo } from "../supabase/functions/_shared/shipping-label-v1.mjs";

const item = (name, kind, quantity = 1) => ({ name_snapshot: name, quantity, metadata: { history_kind: kind } });

test("volumes por cesta: Econômica 1, Mini 2, Pequena 2, Média e Grande 3", () => {
  assert.equal(shippingLabelInfo([item("Econômica", "basket_mold")]).volumes, 1);
  assert.equal(shippingLabelInfo([item("Mini Completa", "basket_mold")]).volumes, 2);
  assert.equal(shippingLabelInfo([item("Pequena Bonini", "basket")]).volumes, 2);
  assert.equal(shippingLabelInfo([item("Média Só Alimento", "basket_mold")]).volumes, 3);
  assert.equal(shippingLabelInfo([item("Grande Completa", "basket_mold")]).volumes, 3);
});

test("4 ou mais produtos fora da cesta ganham mais 1 volume; componentes da cesta não contam", () => {
  const components = [item("Arroz", "basket_mold_component"), item("Feijão", "basket_component")];
  const three = ["a", "b", "c"].map((n) => item(n, "product"));
  assert.equal(shippingLabelInfo([item("Média", "basket_mold"), ...components, ...three]).volumes, 3);
  const four = [...three, item("d", null)];
  const info = shippingLabelInfo([item("Média", "basket_mold"), ...components, ...four]);
  assert.equal(info.volumes, 4);
  assert.equal(info.extra_volume, 1);
});

test("duas cestas somam os volumes e pedido sem cesta tem 1 volume", () => {
  assert.equal(shippingLabelInfo([item("Pequena", "basket_mold", 2)]).volumes, 4);
  assert.equal(shippingLabelInfo([item("Sabão", "product"), item("Café", "product")]).volumes, 1);
});

test("Admin: botão Etiquetas 10x15 no pedido e PDF no tamanho 100x150 mm", () => {
  const html = readFileSync("site/admin/index.html", "utf8");
  assert.match(html, /id="order-labels-open"/);
  assert.match(html, /labels-admin\.js/);
  const js = readFileSync("site/admin/labels-admin.js", "utf8");
  assert.match(js, /100 \* MM/);
  assert.match(js, /150 \* MM/);
  assert.match(readFileSync("supabase/functions/site-admin-v1/index.ts", "utf8"), /label: shippingLabelInfo\(allItems, await labelVolumeSettings\(\)\)/);
});

test("volumes editados no Admin valem para o tipo todo, com limite de 1 a 6", () => {
  const volumes = { economica: 1, mini: 2, pequena: 4, media: 3, grande: 5 };
  assert.equal(shippingLabelInfo([item("Pequena Completa", "basket_mold")], volumes).volumes, 4);
  assert.equal(shippingLabelInfo([item("Pequena Koblenz", "basket_mold", 2)], volumes).volumes, 8);
  assert.equal(shippingLabelInfo([item("Grande Só Alimento", "basket_mold")], volumes).volumes, 5);
  assert.equal(shippingLabelInfo([item("Mini", "basket_mold")], { mini: 99 }).volumes, 6);
  assert.equal(shippingLabelInfo([item("Mini", "basket_mold")], { mini: 0 }).volumes, 1);
  assert.equal(shippingLabelInfo([item("Cesta Nova", "basket_mold")], volumes).volumes, 1);
  assert.equal(shippingLabelInfo([item("Média", "basket_mold")], {}).volumes, 3, "sem configuração vale o padrão");
  assert.equal(shippingLabelInfo([item("Média", "basket_mold")], null).volumes, 3);
  assert.deepEqual(DEFAULT_LABEL_VOLUMES, { economica: 1, mini: 2, pequena: 2, media: 3, grande: 3 });
  assert.equal(labelSizeKey("Média"), "media");
  assert.equal(labelSizeKey("Cesta Família!"), "cestafamilia");
});

test("servidor: volumes por cesta no banco, só para o Admin, com busca de pedido pelo código", () => {
  const server = readFileSync("supabase/functions/site-admin-v1/index.ts", "utf8");
  assert.match(server, /action === "label_volumes_get"\) result = await labelVolumesGet\(\)/);
  assert.match(server, /action === "label_volumes_save"\) result = await labelVolumesSave\(input\)/);
  assert.match(server, /action === "order_find"\) result = await orderFindByCode\(input\)/);
  assert.match(server, /volumes < 1 \|\| volumes > 6/);
  const migration = readFileSync("supabase/migrations/20261204110000_basket_label_volumes_v1.sql", "utf8");
  assert.match(migration, /create table if not exists public\.basket_label_volumes_v1/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on public\.basket_label_volumes_v1 from public, anon, authenticated/);
  for (const [key, volumes] of Object.entries(DEFAULT_LABEL_VOLUMES)) assert.match(migration, new RegExp(`'${key}', '[^']+', ${volumes}`));
});
