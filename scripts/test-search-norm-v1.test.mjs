import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyNormalizedSearch, normalizeSearchText, searchTerms } from "../supabase/functions/_shared/search-norm-v1.mjs";

// Todas as buscas do Admin ignoram maiúscula, minúscula e acento.

const fakeQuery = () => {
  const calls = [];
  const query = { calls, ilike(column, pattern) { calls.push([column, pattern]); return query; } };
  return query;
};

test("normalizeSearchText: minúsculas, sem acento, espaços arrumados", () => {
  assert.equal(normalizeSearchText("  JOSÉ   da Conceição  "), "jose da conceicao");
  assert.equal(normalizeSearchText("Ação & Café — Pão de Açúcar"), "acao & cafe — pao de acucar");
  assert.equal(normalizeSearchText("ÀÉÎÕÜ ç Ñ"), "aeiou c n");
  assert.equal(normalizeSearchText(null), "");
  assert.equal(normalizeSearchText(undefined), "");
  assert.equal(normalizeSearchText(1234), "1234");
});

test("searchTerms: separa as palavras e tira os caracteres especiais do filtro", () => {
  assert.deepEqual(searchTerms("  Maria,  JOSÉ (Lima) "), ["maria", "jose", "lima"]);
  assert.deepEqual(searchTerms("100%_óleo*soja"), ["100", "oleo", "soja"]);
  assert.deepEqual(searchTerms("a,b%c(d)e*f\"g'h\\i_j:k;l", 12), ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]);
  assert.deepEqual(searchTerms("   "), []);
  assert.equal(searchTerms("um dois tres quatro cinco seis sete oito").length, 6, "no máximo 6 palavras");
  assert.equal(searchTerms("um dois tres quatro", 2).length, 2);
  assert.ok(searchTerms("DC-077").includes("dc-077"), "o hífen do código é mantido");
});

test("applyNormalizedSearch: uma condição ilike por palavra, na coluna search_norm", () => {
  const query = fakeQuery();
  const result = applyNormalizedSearch(query, "JOSÉ Conceição");
  assert.equal(result, query, "devolve a mesma consulta, encadeada");
  assert.deepEqual(query.calls, [["search_norm", "%jose%"], ["search_norm", "%conceicao%"]]);
  const other = fakeQuery();
  applyNormalizedSearch(other, "Café", "name_norm");
  assert.deepEqual(other.calls, [["name_norm", "%cafe%"]]);
  const empty = fakeQuery();
  applyNormalizedSearch(empty, "  ,%  ");
  assert.deepEqual(empty.calls, [], "busca vazia não filtra nada");
});

test("buscas do servidor usam a busca sem acento nem maiúscula", () => {
  const siteAdmin = readFileSync("supabase/functions/site-admin-v1/index.ts", "utf8");
  const products = readFileSync("supabase/functions/admin-products-live-v1/index.ts", "utf8");
  const service = readFileSync("supabase/functions/admin-service-intelligence-v1/index.ts", "utf8");
  for (const source of [siteAdmin, products, service]) assert.match(source, /import \{ applyNormalizedSearch(?:, normalizeSearchText)? \} from "\.\.\/_shared\/search-norm-v1\.mjs"/);
  assert.ok((siteAdmin.match(/applyNormalizedSearch\(/g) || []).length >= 3, "clientes, ofertas e produtos");
  assert.ok((products.match(/applyNormalizedSearch\(/g) || []).length >= 5, "produtos, cestas, orçamentos e pedidos");
  assert.ok((service.match(/applyNormalizedSearch\(/g) || []).length >= 2, "produtos e clientes");
  assert.match(service, /import \{ applyNormalizedSearch, normalizeSearchText \} from/);
  assert.match(service, /normalizeSearchText\(row\?\.title\)\.includes\(wanted\)/, "lista de conhecimento da Ana também sem acento");
  for (const source of [siteAdmin, products, service]) {
    assert.doesNotMatch(source, /\.or\(`name\.ilike\.%\$\{(?:q|search|queryText)\}%/, "nenhuma busca antiga com ilike direto no texto digitado");
  }
});

test("banco: coluna search_norm gerada com a mesma regra em produtos, clientes, pedidos e orçamentos", () => {
  const migration = readFileSync("supabase/migrations/20261204100000_delivery_desk_v1.sql", "utf8");
  assert.match(migration, /create or replace function public\.norm_search\(p_text text\)/);
  assert.match(migration, /immutable/i);
  for (const table of ["products", "customers", "orders", "sales_quotes"]) {
    assert.match(migration, new RegExp(`alter table public\\.${table} add column if not exists search_norm text`));
  }
});

test("telas do Admin: busca de pedidos, cestas e categorias também ignora acento e maiúscula", () => {
  const taxonomy = readFileSync("site/admin/taxonomy-admin.js", "utf8");
  assert.match(taxonomy, /normalize\("NFD"\)/);
  const orders = readFileSync("site/admin/orders-admin.js", "utf8");
  assert.match(orders, /const codeKey = /);
  assert.match(orders, /normalize\("NFD"\)/);
});
