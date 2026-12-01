import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const checkout = readFileSync("site/storefront/checkout.js", "utf8");
const server = readFileSync("supabase/functions/storefront-v2/index.ts", "utf8");

test("checkout: cliente novo informa CPF/CNPJ obrigatório; outro endereço não pede", () => {
  assert.match(checkout, /\$\("customer-document-field"\)\.hidden = existingAddressMode;/);
  assert.match(checkout, /\$\("customer-document"\)\.required = !existingAddressMode;/);
  assert.match(checkout, /document_required: "Informe o CPF ou CNPJ/);
});

test("servidor: cadastro pelo checkout exige documento válido antes de criar o cliente", () => {
  const register = server.slice(server.indexOf("async function registerCustomer"));
  const guard = register.indexOf('return {error:"document_required",status:400}');
  assert.ok(guard > 0);
  assert.ok(guard < register.indexOf("customerIdByPhone(ph)"));
  assert.match(register, /validBrazilDocument\(documentDigits\)\)return \{error:"invalid_document"/);
});
