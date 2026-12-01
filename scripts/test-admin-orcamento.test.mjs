import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const app = read("site/admin/orcamento/app.html");
const adminHtml = read("site/admin/index.html");
const adminJs = read("site/admin/admin.js");

test("o orçamento não usa mais o login automático por PIN", () => {
  assert.doesNotMatch(app, /admin-pin-auth|pin:\s*'000000'|da_finance_access_token|ADMIN_VERIFY_API/);
  assert.match(app, /isUserSession/, "a sessão vem do login individual do Admin");
  assert.match(app, /ADMIN_FUNCTIONS_PREFIX/);
});

test("as chamadas ao servidor passam como texto, para as melhorias lerem a ação", () => {
  assert.doesNotMatch(app, /fetch\(u,/, "fetch com objeto URL esconderia a ação (quote_save) das melhorias");
  assert.match(app, /fetch\(u\.toString\(\)/);
});

test("as cestas vêm da composição atual do site, com o preço de venda como total", () => {
  assert.match(app, /action=home_size_cards/);
  assert.match(app, /action=basket_by_size/);
  assert.doesNotMatch(app, /basket_admin|baskets_admin|presets-bonini/, "modelos antigos de cesta estão desatualizados");
  assert.match(app, /state\.manualTotalOverride=chosen\.basket\.basePrice/);
});

test("o Admin tem a aba Orçamentos que carrega a ferramenta só ao abrir", () => {
  assert.match(adminHtml, /data-view="quotes"/);
  assert.match(adminHtml, /id="quotes-frame"[^>]*data-src="orcamento\/app\.html\?embedded=1/);
  assert.doesNotMatch(adminHtml, /id="quotes-frame"[^>]* src=/, "sem src até a aba ser aberta");
  assert.match(adminJs, /name === "quotes"/);
});
