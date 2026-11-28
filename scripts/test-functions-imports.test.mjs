import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "functions");

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|mjs|js)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

// Imports relativos estáticos e dinâmicos (import "x", from "x", import("x")).
function relativeImports(text) {
  const found = new Set();
  const pattern = /(?:from\s+|import\s+|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g;
  for (const match of text.matchAll(pattern)) found.add(match[1]);
  return [...found];
}

test("todo import relativo das Edge Functions aponta para um arquivo que existe", () => {
  const broken = [];
  for (const file of sourceFiles(root)) {
    for (const spec of relativeImports(readFileSync(file, "utf8"))) {
      if (!existsSync(resolve(dirname(file), spec))) {
        broken.push(`${relative(root, file)} importa ${spec}`);
      }
    }
  }
  assert.deepEqual(broken, []);
});

test("nenhuma função importa arquivo de outra função (cada pasta publica sozinha)", () => {
  const crossing = [];
  for (const slug of readdirSync(root).filter((n) => !n.startsWith("_") && !n.startsWith(".") && statSync(join(root, n)).isDirectory())) {
    for (const file of sourceFiles(join(root, slug))) {
      for (const spec of relativeImports(readFileSync(file, "utf8"))) {
        const target = relative(root, resolve(dirname(file), spec)).split("/");
        if (target[0] !== slug && target[0] !== "_shared" && !target[0].startsWith("..")) {
          crossing.push(`${relative(root, file)} importa ${spec}`);
        }
      }
    }
  }
  assert.deepEqual(crossing, []);
});
