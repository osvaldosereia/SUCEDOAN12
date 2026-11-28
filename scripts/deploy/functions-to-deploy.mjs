// Decide quais Edge Functions precisam ser publicadas depois de uma mudança.
//
// Uso: node scripts/deploy/functions-to-deploy.mjs <commit-base> <commit-final>
// Imprime um slug por linha. Uma mudança em _shared/ seleciona todas as funções que
// importam o arquivo, direta ou indiretamente.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const FUNCTIONS_DIR = "supabase/functions";
const SOURCE = /\.(ts|mjs|js)$/;

export function listFunctions(root = FUNCTIONS_DIR) {
  return readdirSync(root)
    .filter((name) => !name.startsWith("_") && !name.startsWith(".") && statSync(join(root, name)).isDirectory())
    .sort();
}

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (SOURCE.test(name)) out.push(path);
  }
  return out;
}

function sharedImportsOf(file) {
  const text = readFileSync(file, "utf8");
  const found = new Set();
  for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*)["']((?:\.\.?\/)+[^"']*_shared\/[^"']+|\.\/[^"']+)["']/g)) {
    const spec = match[1];
    const shared = spec.match(/_shared\/(.+)$/);
    found.add(shared ? shared[1] : spec.replace(/^\.\//, ""));
  }
  return found;
}

// Arquivos de _shared/ que a função usa, incluindo os que outros arquivos de _shared/ importam.
export function sharedClosure(slug, root = FUNCTIONS_DIR) {
  const sharedRoot = join(root, "_shared");
  const seen = new Set();
  const queue = [];
  for (const file of sourceFiles(join(root, slug))) {
    for (const name of sharedImportsOf(file)) queue.push(name);
  }
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const path = join(sharedRoot, name);
    if (!existsSync(path) || !SOURCE.test(name)) continue;
    for (const next of sharedImportsOf(path)) queue.push(next);
  }
  return seen;
}

export function selectFunctions(changedFiles, root = FUNCTIONS_DIR) {
  const functions = listFunctions(root);
  const selected = new Set();
  const sharedChanged = new Set();
  for (const file of changedFiles) {
    const match = file.match(/^supabase\/functions\/([^/]+)\/(.+)$/);
    if (!match) continue;
    if (match[1] === "_shared") sharedChanged.add(match[2]);
    else if (functions.includes(match[1])) selected.add(match[1]);
  }
  if (sharedChanged.size) {
    for (const slug of functions) {
      const used = sharedClosure(slug, root);
      if ([...sharedChanged].some((name) => used.has(name))) selected.add(slug);
    }
  }
  return [...selected].sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head || /^0+$/.test(base)) {
    console.error("Informe o commit base e o final (o base não pode ser vazio).");
    process.exit(2);
  }
  const diff = execFileSync("git", ["diff", "--name-only", base, head, "--", FUNCTIONS_DIR], { encoding: "utf8" });
  for (const slug of selectFunctions(diff.split("\n").filter(Boolean))) console.log(slug);
}
