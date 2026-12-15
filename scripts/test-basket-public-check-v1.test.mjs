import assert from "node:assert/strict";
import test from "node:test";
import { publicQuantitiesFromMold, comparePublicComposition } from "../supabase/functions/_shared/basket-public-check-v1.mjs";

const types = [{
  id: "t-feijao", title: "Feijão",
  options: [
    { product_id: "koblenz", product: { name: "Feijão Koblenz" }, quantities: { b1: 2 } },
    { product_id: "dona-de", product: { name: "Feijão Dona Dê" }, quantities: { b1: 0 } },
  ],
}];
const positions = [{ id: "p1", quantity: 2, metadata: { site_basket_product_type_id: "t-feijao" } }];

test("site igual à grade: nenhuma diferença", () => {
  const site = publicQuantitiesFromMold(positions, [
    { position_id: "p1", product_id: "koblenz", sort_order: 0, metadata: { base_quantity: 2 } },
    { position_id: "p1", product_id: "dona-de", sort_order: 1, metadata: { base_quantity: 0 } },
  ]);
  assert.deepEqual(comparePublicComposition(types, "b1", site), []);
});

test("produto da grade que o sistema tirou do site aparece como diferença", () => {
  const site = publicQuantitiesFromMold(positions, [
    { position_id: "p1", product_id: "dona-de", sort_order: 0, metadata: { base_quantity: 0 } },
  ]);
  assert.deepEqual(comparePublicComposition(types, "b1", site), [
    { session: "Feijão", product_id: "koblenz", name: "Feijão Koblenz", grid_quantity: 2, site_quantity: 0 },
  ]);
});

test("produto no site que a grade não leva também é diferença", () => {
  const site = publicQuantitiesFromMold(positions, [
    { position_id: "p1", product_id: "koblenz", sort_order: 0, metadata: { base_quantity: 1 } },
    { position_id: "p1", product_id: "dona-de", sort_order: 1, metadata: { base_quantity: 1 } },
  ]);
  const diffs = comparePublicComposition(types, "b1", site);
  assert.equal(diffs.length, 2);
  assert.deepEqual(diffs.map((d) => [d.product_id, d.grid_quantity, d.site_quantity]), [["koblenz", 2, 1], ["dona-de", 0, 1]]);
});

test("sem base_quantity, o primeiro produto leva a quantidade da posição", () => {
  const site = publicQuantitiesFromMold(positions, [
    { position_id: "p1", product_id: "koblenz", sort_order: 0, metadata: {} },
    { position_id: "p1", product_id: "dona-de", sort_order: 1, metadata: {} },
  ]);
  assert.equal(site.get("t-feijao:koblenz"), 2);
  assert.equal(site.get("t-feijao:dona-de"), 0);
});
