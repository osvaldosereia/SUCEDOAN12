import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { buildRows, MAX_EVENTS_PER_VISITOR_PER_DAY } from "../_shared/site-track-v1.mjs";

// Recebe os eventos de navegação do site (lotes pequenos) e grava só neste banco. Sem serviço de terceiros.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ALLOWED_ORIGINS = new Set(["https://donaantonia.com.br", "https://www.donaantonia.com.br"]);
const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

function cors(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://donaantonia.com.br",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}
const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

async function sha(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return reply(req, { ok: false, error: "method_not_allowed" }, 405);
  try {
    // O navegador manda texto simples (sendBeacon não faz pré-consulta); o conteúdo é JSON.
    const raw = await req.text();
    if (raw.length > 20000) return reply(req, { ok: false, error: "too_large" }, 413);
    let body: any = {};
    try { body = JSON.parse(raw || "{}"); } catch { return reply(req, { ok: false, error: "invalid_body" }, 400); }
    const rows = buildRows(body);
    if (!rows.length) return reply(req, { ok: true, saved: 0 });

    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
    const [byIp, byVisitor] = await Promise.all([
      db.rpc("consume_public_rate_limit", { p_rate_key: "site-track:ip:" + await sha(ip), p_bucket: "site_track", p_limit: 240, p_window_seconds: 600 }),
      db.rpc("consume_public_rate_limit", { p_rate_key: "site-track:visitor:" + rows[0].visitor_id, p_bucket: "site_track", p_limit: 120, p_window_seconds: 600 }),
    ]);
    if (byIp.error || byVisitor.error) return reply(req, { ok: true, saved: 0 }); // nunca atrapalha o site
    if (byIp.data !== true || byVisitor.data !== true) return reply(req, { ok: false, error: "rate_limited" }, 429);

    // Teto por visitante por dia: evita que um aparelho com defeito encha o banco.
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const today = await db.from("site_events_v1").select("id", { count: "exact", head: true }).eq("visitor_id", rows[0].visitor_id).gte("created_at", since);
    if (!today.error && (today.count || 0) >= MAX_EVENTS_PER_VISITOR_PER_DAY) return reply(req, { ok: true, saved: 0, capped: true });

    // Se este navegador já foi ligado a um cliente, os eventos novos já entram com o cliente.
    const link = await db.from("site_visitor_links_v1").select("customer_id").eq("visitor_id", rows[0].visitor_id).maybeSingle();
    const customerId = link.data?.customer_id || null;
    const saved = await db.from("site_events_v1").insert(rows.map((row) => ({ ...row, customer_id: customerId })));
    if (saved.error) { console.error("site_track_insert", saved.error.code || "unknown"); return reply(req, { ok: true, saved: 0 }); }

    // Limpeza ocasional (1 em 200 chamadas): remove eventos com mais de 13 meses.
    if (Math.random() < 0.005) {
      const purged = await db.rpc("site_events_purge_v1", { p_days: 400 });
      if (purged.error) console.error("site_track_purge", purged.error.code || "unknown");
    }
    return reply(req, { ok: true, saved: rows.length });
  } catch (error) {
    console.error("site_track_failed", String((error as Error)?.message || error).slice(0, 160));
    return reply(req, { ok: true, saved: 0 });
  }
});
