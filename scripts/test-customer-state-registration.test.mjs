import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const src=readFileSync(new URL("../supabase/functions/admin-service-intelligence-v1/index.ts",import.meta.url),"utf8");

test("sync do cliente envia a IE ao Bling",()=>{
  assert.match(src,/state_registration,state_registration_indicator"/);
  assert.match(src,/payload\.indicadorIe=ieIndicator/);
  assert.match(src,/"emailNotaFiscal","ie","indicadorIe"\]/);
});
