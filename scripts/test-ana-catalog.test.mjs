import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fetchBasketCatalog, formatBrl, mentionsBasketOrPrice, resetBasketCatalogCache, summarizeBasketCatalog } from "../supabase/functions/_shared/ana-catalog-context-v1.mjs";
import { buildAnaDryRunInput, ANA_DRY_RUN_INSTRUCTIONS, sanitizeBasketCatalog } from "../supabase/functions/_shared/ana-policy-v1.mjs";
import { routeAnaMessage } from "../supabase/functions/_shared/ana-admin-config-v1.mjs";

const payload = { ok: true, baskets: [
  { id: "1", name: "Econômica", display_price_cents: 8990, stock_quantity: 2, image_url: "https://x/y.png" },
  { id: "2", name: "Grande", display_price_cents: 41000, stock_quantity: 0 },
  { id: "3", name: "Sem preço", display_price_cents: null, stock_quantity: 5 },
] };
const config = JSON.parse(readFileSync(new URL("./fixtures/ana-config-ativa.json", import.meta.url), "utf8"));

test("preço em reais, só nome/preço/disponibilidade (sem estoque, id ou imagem), cestas sem preço ficam de fora", () => {
  assert.equal(formatBrl(41000).replace(/ /g, " "), "R$ 410,00");
  assert.equal(formatBrl(0), "");
  assert.equal(formatBrl(null), "");
  const list = summarizeBasketCatalog(payload);
  assert.equal(list.length, 2);
  assert.deepEqual(Object.keys(list[0]).sort(), ["available", "id", "key", "name", "price", "price_cents"]);
  assert.equal(list[0].available, true);
  assert.equal(list[1].available, false);
});

test("só consulta o catálogo quando a conversa fala de preço, cesta ou disponibilidade", () => {
  for (const text of ["Qual o valor da cesta grande?", "Quanto custa a Econômica", "tem estoque?", "Tem cesta disponível?", "preço"]) assert.equal(mentionsBasketOrPrice(text), true, text);
  for (const text of ["Oi", "Bom dia", "Obrigado", "Quero falar com atendente"]) assert.equal(mentionsBasketOrPrice(text), false, text);
});

test("busca no site, guarda por 1 minuto e devolve lista vazia em qualquer erro", async () => {
  resetBasketCatalogCache();
  let calls = 0, url = "";
  const ok = async (u) => { calls += 1; url = u; return new Response(JSON.stringify(payload), { status: 200 }); };
  const first = await fetchBasketCatalog({ baseUrl: "https://abc.supabase.co/", fetchFn: ok, now: 1_000_000 });
  const second = await fetchBasketCatalog({ baseUrl: "https://abc.supabase.co", fetchFn: ok, now: 1_030_000 });
  assert.equal(first.length, 2);
  assert.equal(second.length, 2);
  assert.equal(calls, 1);
  assert.equal(url, "https://abc.supabase.co/functions/v1/storefront-v2?action=home_catalog_cards");
  resetBasketCatalogCache();
  assert.deepEqual(await fetchBasketCatalog({ baseUrl: "https://abc.supabase.co", fetchFn: async () => new Response("{}", { status: 500 }) }), []);
  assert.deepEqual(await fetchBasketCatalog({ baseUrl: "https://abc.supabase.co", fetchFn: async () => { throw new Error("rede"); } }), []);
  assert.deepEqual(await fetchBasketCatalog({ baseUrl: "http://inseguro", fetchFn: ok }), []);
  assert.deepEqual(await fetchBasketCatalog({ baseUrl: "", fetchFn: ok }), []);
});

test("a IA recebe só o que está no formato esperado e a instrução manda citar o valor exato", () => {
  const clean = sanitizeBasketCatalog([{ name: "Grande", price: "R$ 410,00", available: true, secret: "x" }, { name: "Fake", price: "grátis", available: true }, { name: "", price: "R$ 1,00" }]);
  assert.deepEqual(clean, [{ name: "Grande", price: "R$ 410,00", available: true }]);
  const input = buildAnaDryRunInput({ inboundText: "valor da cesta grande", operationalContext: { basket_catalog: [{ name: "Grande", price: "R$ 410,00", available: true }] } });
  assert.equal(input.operational_context.basket_catalog[0].price, "R$ 410,00");
  assert.match(ANA_DRY_RUN_INSTRUCTIONS, /basket_catalog/);
  assert.match(ANA_DRY_RUN_INSTRUCTIONS, /Não cobramos taxa de entrega/);
});

test("com o catálogo no contexto, preço de CESTA vai para a ANA; preço de produto avulso e sem catálogo continuam para a equipe", () => {
  const route = (text, ctx) => routeAnaMessage(config, text, "all", { humanMode: false, ...ctx });
  assert.equal(route("Qual o valor da cesta grande?", { hasBasketCatalog: true }).path, "ai");
  assert.equal(route("Quanto custa a cesta Econômica?", { hasBasketCatalog: true }).path, "ai");
  assert.equal(route("Qual o valor da cesta grande?", { hasBasketCatalog: false }).path, "handoff");
  assert.equal(route("Qual o preço do arroz?", { hasBasketCatalog: true }).path, "handoff");
  assert.equal(route("Tem estoque de arroz?", { hasBasketCatalog: true }).path, "handoff");
});

test("worker e Admin carregam o catálogo e respeitam a chave de emergência ANA_CATALOG=off", () => {
  const worker = readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8");
  assert.match(worker, /ANA_CATALOG/);
  assert.match(worker, /hasBasketCatalog:basketCatalog\.length>0/);
  assert.match(worker, /operationalContext\(customerFirstName,customerOrders,isAudio\?'audio_transcript':'text',basketCatalog\)/);
  const admin = readFileSync("supabase/functions/site-admin-v1/index.ts", "utf8");
  assert.match(admin, /ANA_CATALOG/);
  assert.match(admin, /hasBasketCatalog: basketCatalog\.length > 0/);
});
