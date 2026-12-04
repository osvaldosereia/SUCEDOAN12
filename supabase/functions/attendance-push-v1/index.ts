import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import webpush from "npm:web-push@3.6.7";
import { verifyAdminRequest } from "../_shared/admin-access-v1.ts";
import { keysMatch } from "../_shared/order-alert-v1.mjs";
import {
  SWEEP_BATCH, buildNotifications, notificationsFor, payloadFor, subscriptionOutcome, validSubscription,
} from "../_shared/attendance-push-v1.mjs";

// Aviso no celular (Web Push) para o atendimento do WhatsApp.
//  - sweep: chamado pelo agendamento do banco a cada minuto (chave interna). Avisa as mensagens novas dos clientes.
//  - public_key / subscribe / unsubscribe / test: chamados pela página de atendimento, só com o login do Admin.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (() => {
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  } catch {
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  }
})();
const ENV_VAPID_PUBLIC = (Deno.env.get("ATTENDANCE_VAPID_PUBLIC_KEY") || "").trim();
const ENV_VAPID_PRIVATE = (Deno.env.get("ATTENDANCE_VAPID_PRIVATE_KEY") || "").trim();
const VAPID_SUBJECT = "https://donaantonia.com.br";
const ALLOWED_ORIGINS = new Set(["https://donaantonia.com.br", "https://www.donaantonia.com.br", "http://localhost:8766", "http://localhost:8000", "http://127.0.0.1:8000"]);
const MAX_PER_DEVICE = 8;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const clean = (value: unknown, max = 300) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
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

// As chaves dos avisos vêm dos segredos da função; se não existirem, a função cria um par na primeira vez e guarda
// na tabela de estado (que só o servidor lê).
let vapid: { publicKey: string; privateKey: string } | null = null;
async function loadVapid(create: boolean) {
  if (vapid) return vapid;
  let found = ENV_VAPID_PUBLIC && ENV_VAPID_PRIVATE ? { publicKey: ENV_VAPID_PUBLIC, privateKey: ENV_VAPID_PRIVATE } : null;
  if (!found) {
    const read = async () => {
      const row = await db.from("attendance_push_state_v1").select("vapid_public,vapid_private").eq("id", 1).maybeSingle();
      if (row.error) throw row.error;
      return row.data?.vapid_public && row.data?.vapid_private ? { publicKey: String(row.data.vapid_public), privateKey: String(row.data.vapid_private) } : null;
    };
    found = await read();
    if (!found && create) {
      const keys = webpush.generateVAPIDKeys();
      const saved = await db.from("attendance_push_state_v1").update({ vapid_public: keys.publicKey, vapid_private: keys.privateKey })
        .eq("id", 1).is("vapid_public", null);
      if (saved.error) throw saved.error;
      found = await read();
    }
  }
  if (!found) return null;
  webpush.setVapidDetails(VAPID_SUBJECT, found.publicKey, found.privateKey);
  vapid = found;
  return vapid;
}

async function sendOne(sub: { endpoint: string; p256dh: string; auth: string }, payload: string) {
  try {
    const result = await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload,
      { TTL: 3600, urgency: "high", timeout: 8000 },
    );
    return { status: Number(result?.statusCode) || 201 };
  } catch (error: any) {
    return { status: Number(error?.statusCode) || 0, message: clean(error?.body || error?.message, 160) };
  }
}

async function sweep() {
  if (!(await loadVapid(false))) return { sent: 0, skipped: "vapid_not_configured" };
  const state = await db.from("attendance_push_state_v1").select("last_message_at").eq("id", 1).maybeSingle();
  if (state.error) throw state.error;
  if (!state.data) {
    const now = new Date().toISOString();
    const created = await db.from("attendance_push_state_v1").upsert({ id: 1, last_message_at: now }, { onConflict: "id" });
    if (created.error) throw created.error;
    return { sent: 0, initialized: true };
  }
  const cursor = String(state.data.last_message_at);
  const messages = await db.from("whatsapp_messages_v1")
    .select("conversation_id,message_type,text_body,created_at,metadata")
    .eq("direction", "inbound").gt("created_at", cursor)
    .order("created_at", { ascending: true }).limit(SWEEP_BATCH);
  if (messages.error) throw messages.error;
  const rows = messages.data || [];
  if (!rows.length) return { sent: 0, messages: 0 };

  const subscriptions = await db.from("attendance_push_subscriptions_v1").select("endpoint,p256dh,auth,only_human,failures");
  if (subscriptions.error) throw subscriptions.error;
  const devices = subscriptions.data || [];

  const info = new Map<string, any>();
  if (devices.length) {
    const ids = Array.from(new Set(rows.map((row: any) => String(row.conversation_id))));
    const conversations = await db.from("conversations").select("id,wa_contact_e164,customer_id,whatsapp_account_id,human_required").in("id", ids);
    if (conversations.error) throw conversations.error;
    const customerIds = Array.from(new Set((conversations.data || []).map((c: any) => c.customer_id).filter(Boolean)));
    const accountIds = Array.from(new Set((conversations.data || []).map((c: any) => c.whatsapp_account_id).filter(Boolean)));
    const [customers, accounts] = await Promise.all([
      customerIds.length ? db.from("customers").select("id,name").in("id", customerIds) : Promise.resolve({ data: [], error: null }),
      accountIds.length ? db.from("whatsapp_accounts").select("id,phone_e164").in("id", accountIds) : Promise.resolve({ data: [], error: null }),
    ]);
    const nameByCustomer = new Map((customers.error ? [] : customers.data || []).map((c: any) => [c.id, clean(c.name, 80)]));
    const lastFourByAccount = new Map((accounts.error ? [] : accounts.data || []).map((a: any) => [a.id, String(a.phone_e164 || "").replace(/\D/g, "").slice(-4)]));
    const profileName = new Map<string, string>();
    for (const row of rows as any[]) {
      const meta = row.metadata && typeof row.metadata === "object" ? row.metadata : {};
      const name = clean(meta.contact_name || meta.profile_name || "", 80);
      if (name) profileName.set(String(row.conversation_id), name);
    }
    for (const c of conversations.data || []) {
      const last4 = String(c.wa_contact_e164 || "").replace(/\D/g, "").slice(-4);
      info.set(c.id, {
        name: nameByCustomer.get(c.customer_id) || profileName.get(c.id) || (last4 ? "Contato ••" + last4 : "Contato"),
        channel: lastFourByAccount.get(c.whatsapp_account_id) || "",
        humanRequired: c.human_required === true,
      });
    }
  }

  const { notifications, cursor: newCursor } = buildNotifications(rows, info);
  let sent = 0;
  const gone: string[] = [];
  for (const device of devices as any[]) {
    let list = notificationsFor(device, notifications);
    if (list.length > MAX_PER_DEVICE) {
      const extra = list.length - (MAX_PER_DEVICE - 1);
      list = list.slice(-(MAX_PER_DEVICE - 1));
      list.unshift({ conversation_id: "", title: "Atendimento", body: extra + " conversas com mensagens novas", tag: "conv-more", count: extra, at: "", human_required: false });
    }
    let outcome = { keep: true, failures: Number(device.failures) || 0 };
    for (const notification of list) {
      const payload = notification.conversation_id ? payloadFor(notification) : JSON.stringify({ title: notification.title, body: notification.body, tag: notification.tag, url: "/site/admin/atendimento.html", count: notification.count });
      const result = await sendOne(device, payload);
      outcome = subscriptionOutcome(result.status, outcome.failures);
      if (result.status >= 200 && result.status < 300) sent += 1;
      if (!outcome.keep) break;
    }
    if (!outcome.keep) gone.push(device.endpoint);
    else if (list.length) {
      await db.from("attendance_push_subscriptions_v1").update(outcome.failures === 0 ? { failures: 0, last_ok_at: new Date().toISOString() } : { failures: outcome.failures }).eq("endpoint", device.endpoint);
    }
  }
  if (gone.length) await db.from("attendance_push_subscriptions_v1").delete().in("endpoint", gone);
  if (newCursor) {
    const moved = await db.from("attendance_push_state_v1").update({ last_message_at: newCursor, updated_at: new Date().toISOString() }).eq("id", 1);
    if (moved.error) throw moved.error;
  }
  return { sent, messages: rows.length, conversations: notifications.length, devices: devices.length, removed: gone.length };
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
  const action = clean(input.action, 40);
  try {
    // Chamado pelo agendamento do banco, com a chave interna (sem login de pessoa).
    if (action === "sweep") {
      if (req.method !== "POST") return respond(req, { ok: false, error: "method_not_allowed" }, 405);
      if (!keysMatch(req.headers.get("x-alert-key"), Deno.env.get("ORDER_ALERT_KEY"))) return respond(req, { ok: false, error: "not_authorized" }, 401);
      return respond(req, { ok: true, ...(await sweep()) });
    }
    const access = await verifyAdminRequest(req);
    if (access.status === "not_configured") return respond(req, { ok: false, error: "admin_auth_not_configured" }, 503);
    if (access.status !== "valid") return respond(req, { ok: false, error: "admin_code_invalid" }, 401);
    if (action === "public_key") {
      const keys = await loadVapid(true);
      return respond(req, { ok: true, configured: Boolean(keys), public_key: keys?.publicKey || "" });
    }
    if (req.method !== "POST") return respond(req, { ok: false, error: "method_not_allowed" }, 405);
    if (action === "subscribe") {
      const sub = validSubscription(input.subscription);
      if (!sub) return respond(req, { ok: false, error: "invalid_subscription" }, 400);
      const saved = await db.from("attendance_push_subscriptions_v1").upsert({
        endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, only_human: input.only_human === true,
        user_agent: clean(req.headers.get("user-agent"), 300) || null, failures: 0,
      }, { onConflict: "endpoint" });
      if (saved.error) throw saved.error;
      return respond(req, { ok: true, subscribed: true, only_human: input.only_human === true });
    }
    if (action === "unsubscribe") {
      const endpoint = String(input.endpoint || "");
      if (!/^https:\/\//.test(endpoint)) return respond(req, { ok: false, error: "invalid_subscription" }, 400);
      const removed = await db.from("attendance_push_subscriptions_v1").delete().eq("endpoint", endpoint);
      if (removed.error) throw removed.error;
      return respond(req, { ok: true, subscribed: false });
    }
    if (action === "test") {
      if (!(await loadVapid(false))) return respond(req, { ok: false, error: "vapid_not_configured" }, 503);
      const endpoint = String(input.endpoint || "");
      const found = await db.from("attendance_push_subscriptions_v1").select("endpoint,p256dh,auth").eq("endpoint", endpoint).maybeSingle();
      if (found.error) throw found.error;
      if (!found.data) return respond(req, { ok: false, error: "subscription_not_found" }, 404);
      const result = await sendOne(found.data, JSON.stringify({ title: "Atendimento Dona Antônia", body: "Pronto! Os avisos estão funcionando neste aparelho. 🔔", tag: "conv-test", url: "/site/admin/atendimento.html", count: 1 }));
      return respond(req, { ok: result.status >= 200 && result.status < 300, status: result.status });
    }
    return respond(req, { ok: false, error: "unknown_action" }, 400);
  } catch (error: any) {
    console.error("attendance_push_failed", clean(error?.message || error, 200));
    return respond(req, { ok: false, error: "attendance_push_failed" }, 500);
  }
}

Deno.serve(handle);
