import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { expectedVerifyJwt } from "./deploy/verify-deployed.mjs";
import { listFunctions, selectFunctions, sharedClosure } from "./deploy/functions-to-deploy.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "fns-"));
  const write = (path, text = "export {};\n") => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write("alpha/index.ts", 'import { a } from "../_shared/a.mjs";\n');
  write("beta/index.ts", 'import { c } from "../_shared/c.mjs";\n');
  write("gamma/index.ts", "// sem imports\n");
  write("_shared/a.mjs", 'import { b } from "./b.mjs";\n');
  write("_shared/b.mjs");
  write("_shared/c.mjs");
  return root;
}

test("lista só as pastas de funções, sem _shared", () => {
  assert.deepEqual(listFunctions(fixture()), ["alpha", "beta", "gamma"]);
});

test("mudança dentro de uma função publica só ela", () => {
  const root = fixture();
  assert.deepEqual(selectFunctions(["supabase/functions/gamma/index.ts"], root), ["gamma"]);
});

test("mudança em _shared publica as funções que importam, inclusive de forma indireta", () => {
  const root = fixture();
  assert.deepEqual([...sharedClosure("alpha", root)].sort(), ["a.mjs", "b.mjs"]);
  assert.deepEqual(selectFunctions(["supabase/functions/_shared/b.mjs"], root), ["alpha"]);
  assert.deepEqual(selectFunctions(["supabase/functions/_shared/c.mjs"], root), ["beta"]);
});

test("arquivos de fora de supabase/functions não publicam nada", () => {
  assert.deepEqual(selectFunctions(["site/admin/admin.js", "docs/x.md"], fixture()), []);
});

test("verify_jwt esperado é lido do config.toml", () => {
  const text = '[functions.a]\nverify_jwt = false\n\n[functions.b]\nverify_jwt = true\n';
  assert.equal(expectedVerifyJwt(text, "a"), false);
  assert.equal(expectedVerifyJwt(text, "b"), true);
  assert.equal(expectedVerifyJwt(text, "c"), null);
});

test("toda função do repositório tem verify_jwt em supabase/config.toml, e só elas", () => {
  const config = readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");
  const dirs = listFunctions(new URL("../supabase/functions", import.meta.url).pathname);
  const configured = [...config.matchAll(/\[functions\.([^\]]+)\]\s*\nverify_jwt\s*=\s*(?:true|false)/g)].map((m) => m[1]).sort();
  assert.deepEqual(configured, dirs);
});

test("a pasta de arquivo não é publicada: nenhuma função arquivada está em supabase/functions", () => {
  const live = new Set(readdirSync(new URL("../supabase/functions", import.meta.url).pathname));
  const archived = readdirSync(new URL("../supabase/functions-archive", import.meta.url).pathname)
    .filter((name) => name !== "README.md");
  const both = archived.filter((name) => live.has(name));
  assert.deepEqual(both, []);
});
