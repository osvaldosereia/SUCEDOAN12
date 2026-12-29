import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const edge = readFileSync(new URL("../supabase/functions/storefront-v2/index.ts", import.meta.url), "utf8");
const checkout = readFileSync(new URL("../site/storefront/checkout.js", import.meta.url), "utf8");
const publicPages = ["../site/loja-classica.html", "../site/experimento.html", "../site/versao-anterior.html"]
  .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"));

function edgeFunctions() {
  const helpers = edge.split("\n").filter((line) => /^const (txt|uid)=/.test(line)).join("\n");
  const start = edge.indexOf("function publicCheckoutCustomer(");
  const end = edge.indexOf("async function allowCustomerAddressAttempts(", start);
  assert.ok(start >= 0 && end > start);
  const context = {};
  runInNewContext(stripTypeScriptTypes(helpers + "\n" + edge.slice(start, end) +
    "\nglobalThis.api = { maskedCheckoutCustomer, publicCustomerLookupResponse };"), context);
  return context.api;
}

const ADDRESS_ID = "11111111-1111-4111-8111-111111111111";
const storedCustomer = {
  id: "22222222-2222-4222-8222-222222222222", display_name: "Maria da Silva Souza", phone: "+5565984491018",
  registration_complete: false, document_present: true, document_last4: "9153", cpf_cnpj: "12345678909",
  addresses: [{
    id: ADDRESS_ID, label: "Casa", street: "Rua das Palmeiras", number: "123", complement: "Apto 4",
    neighborhood: "Centro", city: "Cuiabá", state: "MT", postal_code: "78000-000", reference: "Portão azul", is_default: true,
  }],
};

test("o cliente reconhecido pelo telefone entra sem CPF e vê só primeiro nome, rua e bairro", () => {
  const { maskedCheckoutCustomer } = edgeFunctions();
  const masked = JSON.parse(JSON.stringify(maskedCheckoutCustomer({ ...storedCustomer, address: storedCustomer.addresses[0] })));
  assert.equal(masked.display_name, "Maria");
  assert.equal(masked.masked, true);
  assert.equal(masked.registration_complete, true, "nome e endereço bastam; o CPF não é exigido");
  const address = masked.addresses[0];
  assert.equal(address.id, ADDRESS_ID);
  assert.equal(address.street, "Rua das Palmeiras");
  assert.equal(address.neighborhood, "Centro");
  assert.equal(address.number, "•••");
  assert.equal(address.complement, "");
  assert.equal(address.postal_code, "");
  assert.equal(address.reference, "");
  const raw = JSON.stringify(masked);
  for (const secret of ["123", "Apto", "78000", "Portão", "9153", "12345678909", "Souza", "5565984491018"]) {
    assert.ok(!raw.includes(secret), "não pode vazar: " + secret);
  }
});

test("cliente sem endereço utilizável não é marcado como completo", () => {
  const { maskedCheckoutCustomer } = edgeFunctions();
  const masked = JSON.parse(JSON.stringify(maskedCheckoutCustomer({ ...storedCustomer, addresses: [], address: null })));
  assert.equal(masked.registration_complete, false);
  assert.deepEqual(masked.addresses, []);
});

test("a busca por telefone devolve o cliente mascarado e nunca pede documento quando ele é conhecido", () => {
  const { maskedCheckoutCustomer, publicCustomerLookupResponse } = edgeFunctions();
  const known = maskedCheckoutCustomer({ ...storedCustomer, address: storedCustomer.addresses[0] });
  const found = JSON.parse(JSON.stringify(publicCustomerLookupResponse(true, false, known)));
  assert.equal(found.found, true);
  assert.equal(found.customer.requires_document_verification, false);
  assert.equal(found.customer.display_name, "Maria");
  assert.deepEqual(JSON.parse(JSON.stringify(publicCustomerLookupResponse(false, false, null))), {
    ok: true, found: false, ambiguous: false, customer: null,
  });
  // sem perfil carregável o servidor cai no fluxo antigo, que confirma o documento
  assert.equal(JSON.parse(JSON.stringify(publicCustomerLookupResponse(true, false, null))).customer.requires_document_verification, true);
});

test("address lookup and creation verify the document before revealing or saving an address", () => {
  const addressLookup = edge.slice(edge.indexOf("async function customerAddressLookup("), edge.indexOf("async function customerAddressAdd("));
  const addressAdd = edge.slice(edge.indexOf("async function customerAddressAdd("), edge.indexOf("async function registerCustomer("));
  assert.match(addressLookup, /verifyCheckoutCustomerDocument\(req,input\)/);
  assert.match(addressLookup, /publicCheckoutCustomer\(verified\.customer\)/);
  assert.match(addressAdd, /verifyCheckoutCustomerDocument\(req,input\)/);
  assert.match(addressAdd, /p_document_last4:verified\.document_last4/);
  assert.doesNotMatch(addressAdd, /customer\.document_last4/);
});

test("o checkout público usa o cliente mascarado e não manda o primeiro nome como destinatário", () => {
  assert.match(checkout, /customer\.requires_document_verification === false/);
  assert.match(checkout, /customer\.masked === true \? ""/);
  for (const page of publicPages) {
    assert.match(page, /id="customer-document-verification"/, "a tela de confirmação segue disponível como reserva");
  }
});

test("sem CPF, cadastro e novo endereço usam as funções v2 e o cadastro é completo com nome e endereço", () => {
  const helpers = edge.split("\n").filter((line) => /^const (txt|uid)=/.test(line)).join("\n");
  const start = edge.indexOf("function checkoutReady(");
  const end = edge.indexOf("// Cliente identificado só pelo telefone", start);
  const context = {};
  runInNewContext(stripTypeScriptTypes(helpers + "\n" + edge.slice(start, end) + "\nglobalThis.checkoutReady = checkoutReady;"), context);
  const base = { display_name: "Maria", registration_complete: false,
    address: { street: "Rua A", number: "10", neighborhood: "Centro", city: "Cuiabá" } };
  assert.equal(context.checkoutReady(base).registration_complete, true);
  assert.equal(context.checkoutReady({ ...base, address: { street: "Rua A" } }).registration_complete, false);
  assert.equal(context.checkoutReady({ ...base, display_name: "" }).registration_complete, false);

  const addressAdd = edge.slice(edge.indexOf("async function customerAddressAdd("), edge.indexOf("async function registerCustomer("));
  assert.match(addressAdd, /ops3_storefront_customer_address_add_v2/);
  assert.match(addressAdd, /resolveCheckoutCustomerByPhone\(req,input\)/);
  assert.match(addressAdd, /ops3_storefront_customer_address_add_v1/, "com documento segue o fluxo antigo");
  const register = edge.slice(edge.indexOf("async function registerCustomer("), edge.indexOf("function kickWhatsappOrderOutbound("));
  assert.match(register, /documentDigits\s*\?await db\.rpc\("ops3_storefront_customer_register_v1"/);
  assert.match(register, /ops3_storefront_customer_register_v2/);
});

test("o formulário do checkout não mostra nem exige CPF", () => {
  assert.doesNotMatch(checkout, /customer-document"\)\.required = true/);
  assert.doesNotMatch(checkout, /customer-document-field"\)\.hidden = false/);
  assert.match(checkout, /customer-document-field"\)\.hidden = true/);
});

test("as funções v2 do banco só podem ser executadas pelo servidor (service_role)", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261128230118_storefront_customer_without_document_v2.sql", import.meta.url), "utf8");
  for (const name of ["ops3_storefront_customer_register_v2", "ops3_storefront_customer_address_add_v2"]) {
    assert.match(sql, new RegExp("revoke all on function public\\." + name + "\\([^)]*\\) from public, anon, authenticated"));
    assert.match(sql, new RegExp("grant execute on function public\\." + name + "\\([^)]*\\) to service_role"));
  }
  assert.doesNotMatch(sql, /cpf_cnpj\s*=/i, "não grava documento");
});

test("botão do WhatsApp só aparece depois de 3 falhas seguidas", () => {
  const src = readFileSync(new URL("../site/storefront/checkout.js", import.meta.url), "utf8");
  assert.match(src, /WHATSAPP_FALLBACK_AFTER_FAILURES = 3/);
  assert.match(src, /orderFailureCount < WHATSAPP_FALLBACK_AFTER_FAILURES/);
  assert.match(src, /if \(!conflictNames\.length\) orderFailureCount \+= 1;/);
});

test("pedido recusado grava só o código do motivo e um código irreversível do cliente (HMAC com chave secreta), sem atrapalhar a resposta", () => {
  assert.match(edge, /from\("storefront_order_rejections_v1"\)\.insert\(\{error_code:/);
  // nunca nome, endereço ou telefone: o único campo ligado ao cliente é o código HMAC
  assert.doesNotMatch(edge, /storefront_order_rejections_v1"\)\.insert\(\{[^}]*(name|address|whatsapp)/i);
  assert.doesNotMatch(edge, /storefront_order_rejections_v1"\)\.insert\(\{[^}]*phone(?!_hash)/i);
  assert.match(edge, /phone_hash:rejectionCode/);
  assert.match(edge, /name:"HMAC",hash:"SHA-256"/);
  assert.match(edge, /REJECTION_HASH_KEY/);
});

test("checkout busca o cadastro sozinho quando o telefone está completo", () => {
  assert.match(checkout, /function scheduleAutoLookup\(\)/);
  assert.match(checkout, /digits\.length === 11 \|\| \(digits\.length === 10 && !\/\[6-9\]\/\.test\(digits\.charAt\(2\)\)\)/);
  assert.match(checkout, /scheduleAutoLookup\(\);\n      \}\);/);
  assert.match(checkout, /\$\("lookup-button"\)\.addEventListener\("click", lookupCustomer\)/);
});

test("checkout preenche o endereço pelo CEP e já marca a primeira data de entrega", () => {
  assert.match(checkout, /async function fillAddressFromCep\(\)/);
  assert.match(checkout, /viacep\.com\.br\/ws\//);
  assert.match(checkout, /data\.uf !== "MT"/);
  assert.match(checkout, /Entregamos só em Cuiabá e Várzea Grande/);
  assert.match(checkout, /\$\("customer-postal-code"\)\.addEventListener\("input", fillAddressFromCep\)/);
  assert.match(checkout, /select\.value = keptPrevious \? previousDate : options\[0\]\.date/);
  const html = readFileSync(new URL("../site/loja-classica.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="customer-postal-code"') < html.indexOf('id="customer-street"'));
});
