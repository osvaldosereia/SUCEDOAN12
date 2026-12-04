import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { verifyAdminRequest } from "../_shared/admin-access-v1.ts";
import { createSigningMaterial, signMessage } from "../_shared/qz-cert-v1.mjs";

// Assinatura dos pedidos do QZ Tray (impressão direta no computador da loja).
//  - certificate: devolve o certificado público do Admin (cria o par de chaves na primeira vez).
//  - sign: assina o texto que o QZ Tray manda, para ele reconhecer o Admin e não perguntar Allow/Block a cada impressão.
// Só com o login do Admin. A chave privada fica numa tabela que só o servidor lê e nunca sai daqui.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (() => {
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  } catch {
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  }
})();
const ALLOWED_ORIGINS = new Set(["https://donaantonia.com.br", "https://www.donaantonia.com.br", "http://localhost:8766", "http://localhost:8000", "http://127.0.0.1:8000"]);
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

function headers(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://donaantonia.com.br",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-admin-code, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  };
}
const respond = (req: Request, value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: headers(req) });

async function readMaterial() {
  const row = await db.from("qz_signing_v1").select("certificate,private_key").eq("id", 1).maybeSingle();
  if (row.error) throw row.error;
  return row.data?.certificate && row.data?.private_key ? { certificate: String(row.data.certificate), privateKey: String(row.data.private_key) } : null;
}
let cached: { certificate: string; privateKey: string } | null = null;
async function material(create: boolean) {
  if (cached) return cached;
  let found = await readMaterial();
  if (!found && create) {
    const made = await createSigningMaterial();
    const saved = await db.from("qz_signing_v1").upsert({ id: 1, certificate: made.certificate, private_key: made.privateKey }, { onConflict: "id", ignoreDuplicates: true });
    if (saved.error) throw saved.error;
    found = await readMaterial();
  }
  if (found) cached = found;
  return found;
}

async function handle(req: Request) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(req) });
  if (!["GET", "POST"].includes(req.method)) return respond(req, { ok: false, error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return respond(req, { ok: false, error: "server_config" }, 500);
  const origin = req.headers.get("origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin)) return respond(req, { ok: false, error: "origin_not_allowed" }, 403);
  const url = new URL(req.url);
  let input: Record<string, any> = Object.fromEntries(url.searchParams.entries());
  if (req.method === "POST") input = { ...input, ...await req.json().catch(() => ({})) };
  const action = String(input.action || url.searchParams.get("action") || "");
  try {
    const access = await verifyAdminRequest(req);
    if (access.status === "not_configured") return respond(req, { ok: false, error: "admin_auth_not_configured" }, 503);
    if (access.status !== "valid") return respond(req, { ok: false, error: "admin_code_invalid" }, 401);
    if (action === "certificate") {
      const found = await material(true);
      return respond(req, found ? { ok: true, certificate: found.certificate } : { ok: false, error: "not_configured" }, found ? 200 : 503);
    }
    if (action === "sign") {
      if (req.method !== "POST") return respond(req, { ok: false, error: "method_not_allowed" }, 405);
      const message = typeof input.message === "string" ? input.message : "";
      if (!message || message.length > 100000) return respond(req, { ok: false, error: "invalid_message" }, 400);
      const found = await material(false);
      if (!found) return respond(req, { ok: false, error: "not_configured" }, 503);
      return respond(req, { ok: true, signature: await signMessage(found.privateKey, message) });
    }
    return respond(req, { ok: false, error: "unknown_action" }, 400);
  } catch (error: any) {
    console.error("qz_sign_failed", String(error?.message || error).slice(0, 200));
    return respond(req, { ok: false, error: "qz_sign_failed" }, 500);
  }
}

Deno.serve(handle);
