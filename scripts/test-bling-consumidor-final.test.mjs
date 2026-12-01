import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const hub = readFileSync("supabase/functions/admin-service-intelligence-v1/index.ts", "utf8");

test("pedido de cliente sem CPF/CNPJ vai ao Bling no contato Consumidor Final", () => {
  assert.match(hub, /BLING_CONSUMIDOR_FINAL_CONTACT_ID/);
  assert.match(hub, /contactId=BLING_CONSUMIDOR_FINAL_CONTACT_ID;genericContact=true/);
  // só cai no contato genérico quando o cliente não tem contato nem documento válido
  assert.match(hub, /else if\(!contactId&&!blingHubValidCpfCnpj\(cq\.data\.cpf_cnpj\)\)\{\s*if\(BLING_CONSUMIDOR_FINAL_CONTACT_ID>0\)/);
  assert.match(hub, /observacoes:clean\("Cliente sem CPF\/CNPJ \(Consumidor Final\): "/);
});
