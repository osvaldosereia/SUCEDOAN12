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

test("cadastro antigo sem CPF: o servidor avisa e o checkout pede o documento antes de seguir", () => {
  assert.match(server, /known=\{\.\.\.known,document_missing:true\}/);
  assert.match(checkout, /customer\.document_missing === true/);
  assert.match(checkout, /Seu cadastro está incompleto\. Falta o CPF ou CNPJ\./);
  assert.match(checkout, /Precisamos do seu CPF ou CNPJ para emitir a nota fiscal\./);
  assert.match(checkout, /documentMissingMode \? !\[11, 14\]/);
});

test("telefone salvo sem o nono dígito: documento e endereço usam o número do cadastro", () => {
  assert.match(server, /async function storedPhoneFor\(/);
  assert.match(server, /p_phone:await storedPhoneFor\(customer\.id,ph\),p_document:fullDocument/);
  assert.match(server, /return \{ok:true,phone:await storedPhoneFor\(customer\.id,ph\),document_last4:last4/);
  assert.match(server, /return \{ok:true,phone:await storedPhoneFor\(found\.customer\.id,ph\),customer:/);
});
