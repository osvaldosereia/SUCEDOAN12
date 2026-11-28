import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { verifyAdminCode } from "./admin-code-v1.ts";
import { evaluateAdminRequest, FAILURE_LIMIT, FAILURE_WINDOW_MINUTES } from "./admin-access-core-v1.mjs";

export type AdminAccess = {
  status: "valid" | "invalid" | "not_configured" | "rate_limited" | "forbidden";
  kind?: "code" | "user";
  role?: string;
  userId?: string | null;
  name?: string | null;
};

let client: ReturnType<typeof createClient> | null = null;

function db() {
  if (client) return client;
  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((part) => part.toString(16).padStart(2, "0")).join("");
}

const deps = {
  verifyCode: (supplied: string) => verifyAdminCode(supplied),
  log: (message: string, error: unknown) =>
    console.error(message, error instanceof Error ? error.message : String(error ?? "")),
  async originKey(req: Request) {
    const forwarded = (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "")
      .split(",")[0].trim();
    return await sha256Hex("dona-admin-access:" + (forwarded || "unknown"));
  },
  async tooManyFailures(originKey: string) {
    const since = new Date(Date.now() - FAILURE_WINDOW_MINUTES * 60_000).toISOString();
    const result = await db().from("admin_auth_failures_v1")
      .select("id", { count: "exact", head: true })
      .eq("origin_key", originKey).gte("failed_at", since);
    if (result.error) throw result.error;
    return (result.count || 0) >= FAILURE_LIMIT;
  },
  async recordFailure(originKey: string) {
    const result = await db().from("admin_auth_failures_v1").insert({ origin_key: originKey });
    if (result.error) throw result.error;
  },
  async getUser(token: string) {
    const result = await db().auth.getUser(token);
    if (result.error || !result.data?.user?.id) return null;
    return { id: result.data.user.id };
  },
  async getAdminUser(userId: string) {
    const result = await db().from("admin_users")
      .select("role,is_active,display_name").eq("user_id", userId).maybeSingle();
    if (result.error) throw result.error;
    return result.data;
  },
};

/** Confere quem está chamando o Admin: login individual ou código de acesso. */
export async function verifyAdminRequest(req: Request): Promise<AdminAccess> {
  return await evaluateAdminRequest(req, deps) as AdminAccess;
}
