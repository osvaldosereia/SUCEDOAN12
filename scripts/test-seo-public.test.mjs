import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const home = read("site/index.html");

test("a loja não fica escondida enquanto confere a manutenção", () => {
  assert.doesNotMatch(home, /storefront-maintenance-checking"\)\.?/);
  assert.doesNotMatch(home, /classList\.add\("storefront-maintenance-checking"\)/);
  assert.equal((home.match(/<h1\b/g) || []).length, 1);
});

test("home tem título, descrição, canonical, Open Graph e dados estruturados", () => {
  assert.match(home, /<title>Cesta básica em Cuiabá e Várzea Grande \| Dona Antônia<\/title>/);
  assert.match(home, /<link rel="canonical" href="https:\/\/donaantonia\.com\.br\/site\/">/);
  assert.match(home, /property="og:image"/);
  const json = home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(json);
  assert.equal(JSON.parse(json[1])["@type"], "GroceryStore");
});

test("robots e sitemap existem e protegem as áreas privadas", () => {
  const robots = read("robots.txt");
  assert.match(robots, /Disallow: \/site\/admin\//);
  assert.match(robots, /Sitemap: https:\/\/donaantonia\.com\.br\/sitemap\.xml/);
  assert.match(read("sitemap.xml"), /<loc>https:\/\/donaantonia\.com\.br\/site\/<\/loc>/);
});

test("carrosséis de extras e ofertas acompanham a quantidade real de cartões", () => {
  const app = read("site/app.js");
  assert.match(app, /function syncCarouselSingleState/);
  assert.match(app, /carousel\.classList\.toggle\("is-single-option", carousel\.children\.length <= 1\)/);
  assert.match(app, /hasAttribute\("data-option-carousel"\)/);
});
