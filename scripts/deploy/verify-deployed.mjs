// Depois da publicação, confere no Supabase se cada função está ATIVA e com o verify_jwt
// igual ao supabase/config.toml.
//
// Uso: SUPABASE_ACCESS_TOKEN=... node scripts/deploy/verify-deployed.mjs <slug> [<slug> ...]
import { readFileSync } from "node:fs";

const PROJECT_REF = "ssbesxgaijknwsjbsbcz";

export function expectedVerifyJwt(configText, slug) {
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = configText.match(new RegExp(`\\[functions\\.${escaped}\\]\\s*\\nverify_jwt\\s*=\\s*(true|false)`));
  return match ? match[1] === "true" : null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const slugs = process.argv.slice(2);
  if (!token || !slugs.length) {
    console.error("Informe SUPABASE_ACCESS_TOKEN e ao menos uma função.");
    process.exit(2);
  }
  const config = readFileSync("supabase/config.toml", "utf8");
  let failed = false;
  for (const slug of slugs) {
    const expected = expectedVerifyJwt(config, slug);
    const response = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/functions/${slug}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const info = response.ok ? await response.json() : null;
    const ok = info && info.status === "ACTIVE" && info.verify_jwt === expected;
    console.log(`${ok ? "ok  " : "ERRO"} ${slug} versão=${info?.version ?? "?"} verify_jwt=${info?.verify_jwt ?? "?"} esperado=${expected}`);
    if (!ok) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
