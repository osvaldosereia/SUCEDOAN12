import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync("supabase/migrations/20261214210000_cesta_vende_sem_estoque_v1.sql", "utf8");

test("migração: checkout, reserva, separação e gatilho de estoque da cesta", () => {
  assert.match(sql, /v_existing_stock:=case when v_product\.is_active is true then 1000000 else 0 end;/);
  assert.match(sql, /if r\.basket_components_only then v_available:=greatest\(v_available,r\.quantity\); end if;/);
  assert.match(sql, /stock=greatest\(0,v_stock\+v_delta\)/);
  assert.match(sql, /stock=greatest\(0,v_stock-r\.quantity\)/);
  // o gatilho não tira mais o produto da cesta nem a troca pelo próximo quando o estoque zera
  const trigger = sql.slice(sql.indexOf("create or replace function public.enforce_zero_stock_inactive"));
  assert.doesNotMatch(trigger, /handle_basket_product_unavailable_v1\(new\.id\);\s*\n\s*if v_keep_active then\s*\n\s*new\.is_active:=true;\s*\n\s*elsif/);
  assert.match(trigger, /if not v_in_basket and v_authority<>'bling' then/);
  // as âncoras faltando derrubam a migração em vez de passar em silêncio
  assert.equal((sql.match(/anchor_missing_/g) || []).length, 4);
});
