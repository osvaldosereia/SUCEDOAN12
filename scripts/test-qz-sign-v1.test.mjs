import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSigningMaterial, fromPem, signMessage } from "../supabase/functions/_shared/qz-cert-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("QZ: certificado autoassinado é X.509 válido e a assinatura confere com a chave pública", async () => {
  const material = await createSigningMaterial();
  assert.match(material.certificate, /^-----BEGIN CERTIFICATE-----\n/);
  assert.match(material.privateKey, /^-----BEGIN PRIVATE KEY-----\n/);
  const signature = await signMessage(material.privateKey, "texto do QZ");
  // confere a assinatura RSA SHA-512 com a chave pública do certificado, só pela Web Crypto
  const der = fromPem(material.certificate);
  assert.equal(der[0], 0x30);
  const cert = await crypto.subtle.importKey("spki", extractSpki(der), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cert, Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)), new TextEncoder().encode("texto do QZ"));
  assert.equal(ok, true);
  const other = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cert, Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)), new TextEncoder().encode("outro texto"));
  assert.equal(other, false);
  try {
    const dir = mkdtempSync(join(tmpdir(), "qz-"));
    writeFileSync(join(dir, "c.pem"), material.certificate);
    const out = execFileSync("openssl", ["x509", "-in", join(dir, "c.pem"), "-noout", "-subject", "-enddate"], { encoding: "utf8" });
    assert.match(out, /Dona Antonia/);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
});

// Lê o SubjectPublicKeyInfo dentro do TBS do certificado (6º elemento).
function extractSpki(der) {
  const readLen = (at) => (der[at] < 128 ? [der[at], 1] : [der.slice(at + 1, at + 1 + (der[at] & 0x7f)).reduce((n, b) => n * 256 + b, 0), 1 + (der[at] & 0x7f)]);
  const children = (start, end) => { const list = []; let at = start; while (at < end) { const [len, size] = readLen(at + 1); list.push([at, at + 1 + size + len, at + 1 + size]); at += 1 + size + len; } return list; };
  const [certStart, certEnd] = [0, der.length];
  const [, , certBody] = children(certStart, certEnd)[0];
  const [tbsFrom, tbsTo, tbsBody] = children(certBody, certEnd)[0];
  const parts = children(tbsBody, tbsTo);
  const [a, b] = parts[6];
  return der.slice(a, b);
}

test("QZ: função qz-sign-v1 só com login do Admin, cria a chave na primeira vez e a tabela é só do servidor", () => {
  const fn = read("supabase/functions/qz-sign-v1/index.ts");
  assert.match(fn, /verifyAdminRequest\(req\)/);
  assert.match(fn, /admin_code_invalid/);
  assert.match(fn, /action === "certificate"/);
  assert.match(fn, /action === "sign"/);
  assert.match(fn, /material\(true\)/);
  assert.match(fn, /material\(false\)/);
  assert.match(read("supabase/config.toml"), /\[functions\.qz-sign-v1\]\nverify_jwt = false/);
  const sql = read("supabase/migrations/20261204190000_qz_signing_v1.sql");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on public\.qz_signing_v1 from public, anon, authenticated/);
  assert.match(sql, /grant select, insert, update, delete on public\.qz_signing_v1 to service_role/);
  assert.doesNotMatch(sql, /BEGIN (PRIVATE|CERTIFICATE)/);
});

test("QZ: página assina os pedidos (SHA512) e oferece baixar o certificado", () => {
  const js = read("site/admin/thermal-print-admin.js");
  assert.match(js, /setSignatureAlgorithm\("SHA512"\)/);
  assert.match(js, /setCertificatePromise/);
  assert.match(js, /setSignaturePromise/);
  assert.match(js, /setupSecurity\(qz\);/);
  assert.match(js, /dona-antonia-qz\.crt/);
  assert.match(js, /Baixar certificado do Admin/);
  assert.match(js, /Site Manager/);
});
