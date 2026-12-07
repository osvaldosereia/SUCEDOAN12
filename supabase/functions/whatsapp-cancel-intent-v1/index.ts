import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { keysMatch } from "../_shared/order-alert-v1.mjs";
import {
  CANCEL_BATCH, CANCEL_INSTRUCTIONS, CANCEL_MAX_ATTEMPTS, CANCEL_SCHEMA, CANCEL_WINDOW_MINUTES, ORDER_RECENT_DAYS,
  cancelAlertText, cancelMode, decideCancel, mayBeCancelRequest, normalizeCancelRead,
} from "../_shared/cancel-intent-v1.mjs";

// Pedido de cancelamento pelo WhatsApp. A cada minuto o agendamento do banco chama esta função com a chave interna.
// Lê só mensagens de TEXTO de clientes, depois de um filtro de palavras, e pergunta à IA se é um pedido claro de cancelamento.
// Modo (tabela cancel_intent_settings_v1): off | alert (só avisa nos Alertas e na conversa) | auto (também cancela o pedido
// que ainda não foi separado). Pedido já separado, em rota ou com mais de um candidato nunca é cancelado sozinho.
// Nada é enviado ao cliente.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (() => {
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  } catch {
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  }
})();
const MODEL = Deno.env.get("ANA_CANCEL_MODEL") || Deno.env.get("ANA_OPENAI_MODEL") || "gpt-6-luna";
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
const clip = (value: unknown, max = 200) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

async function openAiKey() {
  const direct = Deno.env.get("OPENAI_API_KEY") || "";
  if (direct) return direct;
  try {
    const result = await db.rpc("get_conversation_worker_provider_secret_v1");
    return typeof result.data === "string" ? result.data.trim() : "";
  } catch { return ""; }
}

const outputText = (data: any) => {
  if (typeof data?.output_text === "string") return data.output_text;
  for (const item of data?.output || []) for (const part of item?.content || []) if (typeof part?.text === "string") return part.text;
  return "";
};

async function readMessage(apiKey: string, text: string) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL, store: false, max_output_tokens: 300, reasoning: { effort: "low" },
      instructions: CANCEL_INSTRUCTIONS,
      input: [{ role: "user", content: [{ type: "input_text", text: "Mensagem do cliente:\n" + text.slice(0, 600) }] }],
      text: { format: { type: "json_schema", name: "cancel_intent", strict: true, schema: CANCEL_SCHEMA } },
    }),
    signal: AbortSignal.timeout(30000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false as const, error: "openai_http_" + response.status };
  try { return { ok: true as const, read: normalizeCancelRead(JSON.parse(outputText(body) || "{}")) }; }
  catch { return { ok: false as const, error: "openai_parse_error" }; }
}

async function customerOrders(conversationId: string) {
  const conversation = await db.from("conversations").select("customer_id").eq("id", conversationId).maybeSingle();
  const customerId = conversation.data?.customer_id;
  if (!customerId) return null;
  const since = new Date(Date.now() - ORDER_RECENT_DAYS * 86400000).toISOString();
  const orders = await db.from("orders").select("id,order_number,total,status,created_at,delivered_at,cancelled_at").eq("customer_id", customerId)
    .gte("created_at", since).order("created_at", { ascending: false }).limit(8);
  return orders.error ? null : (orders.data || []);
}

async function notify(message: any, order: any, severity: "info" | "warning" | "error", text: { title: string; body: string }, data: Record<string, unknown>) {
  await db.from("attendance_notes_v1").upsert({
    conversation_id: message.conversation_id, kind: "cancel_request", text: (text.title + ". " + text.body).slice(0, 1900),
    related_message_id: message.id, data,
  }, { onConflict: "related_message_id,kind", ignoreDuplicates: true });
  await db.from("site_alerts_v1").insert({
    kind: "cancel_request", severity, title: text.title.slice(0, 160), body: text.body.slice(0, 600),
    order_id: order?.id || null, payload: { conversation_id: message.conversation_id, message_id: message.id, ...data },
  });
}

async function processMessage(apiKey: string, mode: string, message: any) {
  const orders = await customerOrders(message.conversation_id);
  if (!orders || !orders.some((order: any) => !order.delivered_at && !order.cancelled_at)) return { status: "skipped", action: "none", reason: "no_open_order" };
  const read = await readMessage(apiKey, String(message.text_body || ""));
  if (!read.ok) return { status: "retry", reason: read.error };
  const decision: any = decideCancel({ mode, read: read.read, orders });
  if (decision.action === "none") return { status: "done", action: "none", result: read.read };
  const customerText = String(message.text_body || "");
  if (decision.action === "cancel") {
    const order = decision.order;
    const result = await db.rpc("ops2_admin_cancel_site_order_v1", { p_order_id: order.id });
    if (!result.error && result.data?.ok === true) {
      await db.from("orders").update({ cancel_reason: "Cliente pediu pelo WhatsApp", cancelled_by: "ANA (pedido do cliente)" }).eq("id", order.id);
      await notify(message, order, "warning", cancelAlertText({ outcome: "cancelled", order, read: read.read, customerText }), { action: "cancelled", order_number: order.order_number });
      return { status: "done", action: "cancelled", order_id: order.id, result: read.read };
    }
    // O banco recusou (o pedido andou entre a leitura e o cancelamento): vira alerta urgente.
    decision.action = "alert"; decision.urgency = "urgent"; decision.reason = "already_separated";
  }
  const text = cancelAlertText({ outcome: "alert", order: decision.order, read: read.read, customerText, reason: decision.reason });
  await notify(message, decision.order || null, decision.urgency === "urgent" ? "error" : "warning", text, { action: "alert", reason: decision.reason, order_number: decision.order?.order_number || null });
  return { status: "done", action: "alert", order_id: decision.order?.id || null, result: read.read };
}

async function sweep() {
  const settings = await db.from("cancel_intent_settings_v1").select("mode").eq("id", 1).maybeSingle();
  const mode = cancelMode(settings.data?.mode);
  if (mode === "off") return { ok: true, processed: 0, skipped: "off" };
  const apiKey = await openAiKey();
  if (!apiKey) return { ok: true, processed: 0, skipped: "openai_not_configured" };
  const since = new Date(Date.now() - CANCEL_WINDOW_MINUTES * 60000).toISOString();
  const messages = await db.from("whatsapp_messages_v1").select("id,conversation_id,text_body,created_at")
    .eq("direction", "inbound").eq("message_type", "text").gte("created_at", since).order("created_at", { ascending: true }).limit(120);
  if (messages.error) throw messages.error;
  const candidates = (messages.data || []).filter((row: any) => mayBeCancelRequest(row.text_body));
  if (!candidates.length) return { ok: true, processed: 0 };
  const reads = await db.from("cancel_intent_reads_v1").select("message_id,status,attempts").in("message_id", candidates.map((row: any) => row.id));
  if (reads.error) throw reads.error;
  const seen = new Map((reads.data || []).map((row: any) => [String(row.message_id), row]));
  const todo = candidates.filter((row: any) => {
    const previous: any = seen.get(String(row.id));
    return !previous || (previous.status === "pending" && Number(previous.attempts) < CANCEL_MAX_ATTEMPTS) || (previous.status === "failed" && Number(previous.attempts) < CANCEL_MAX_ATTEMPTS);
  }).slice(0, CANCEL_BATCH);
  const acted: unknown[] = [];
  for (const message of todo) {
    const attempts = Number((seen.get(String(message.id)) as any)?.attempts || 0) + 1;
    // Reserva a mensagem antes de agir: nunca age duas vezes na mesma mensagem.
    const claim = await db.from("cancel_intent_reads_v1").upsert({ message_id: message.id, conversation_id: message.conversation_id, status: "pending", attempts, updated_at: new Date().toISOString() }, { onConflict: "message_id" });
    if (claim.error) continue;
    let outcome: any;
    try { outcome = await processMessage(apiKey, mode, message); }
    catch (error: any) { outcome = { status: "retry", reason: clip(error?.message, 160) }; }
    const finalStatus = outcome.status === "retry" ? (attempts >= CANCEL_MAX_ATTEMPTS ? "failed" : "pending") : outcome.status;
    await db.from("cancel_intent_reads_v1").update({
      status: finalStatus, result: outcome.result || null, action: outcome.action || null, order_id: outcome.order_id || null,
      error: outcome.reason ? clip(outcome.reason, 200) : null, updated_at: new Date().toISOString(),
    }).eq("message_id", message.id);
    if (outcome.action === "cancelled" || outcome.action === "alert") acted.push({ message_id: message.id, action: outcome.action });
  }
  return { ok: true, mode, processed: todo.length, acted: acted.length };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "server_config" }, 500);
  if (!keysMatch(req.headers.get("x-alert-key"), Deno.env.get("ORDER_ALERT_KEY"))) return json({ ok: false, error: "not_authorized" }, 401);
  try {
    return json(await sweep());
  } catch (error: any) {
    console.error("cancel_intent_failed", clip(error?.message || error, 200));
    return json({ ok: false, error: "cancel_intent_failed" }, 500);
  }
});
