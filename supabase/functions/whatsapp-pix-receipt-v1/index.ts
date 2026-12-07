import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { keysMatch } from "../_shared/order-alert-v1.mjs";
import { effectiveSwitchMode } from "../_shared/ana-switches-v1.mjs";
import { decidePrepaid, prepaidMode, prepaidNote, MARKABLE_STATUSES } from "../_shared/pix-prepaid-v1.mjs";
import {
  RECEIPT_BATCH, RECEIPT_INSTRUCTIONS, RECEIPT_MAX_ATTEMPTS, RECEIPT_SCHEMA, RECEIPT_WINDOW_MINUTES,
  hasRecentOrder, matchOrders, mediaKind, normalizeReceipt, pendingCandidates, receiptNote,
} from "../_shared/pix-receipt-v1.mjs";

// Comprovante de Pix: a cada minuto o agendamento do banco chama action=sweep com a chave interna.
// Para cada imagem/PDF novo de cliente, a ANA lê o arquivo (OpenAI) e, se for comprovante, grava um aviso interno
// na conversa (tabela attendance_notes_v1) com valor, pagador e a comparação com os pedidos do cliente.
// Nada é enviado ao cliente e o recebimento das mensagens (whatsapp-meta-webhook-v1) não é tocado.

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (() => {
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  } catch {
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  }
})();
const MODEL = Deno.env.get("ANA_RECEIPT_MODEL") || Deno.env.get("ANA_OPENAI_MODEL") || "gpt-6-luna";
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

const toBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const outputText = (data: any) => {
  if (typeof data?.output_text === "string") return data.output_text;
  for (const item of data?.output || []) for (const part of item?.content || []) if (typeof part?.text === "string") return part.text;
  return "";
};

async function readFile(apiKey: string, bytes: Uint8Array, media: { kind: string; mime: string }) {
  const data = "data:" + media.mime + ";base64," + toBase64(bytes);
  const content = media.kind === "pdf"
    ? [{ type: "input_file", filename: "comprovante.pdf", file_data: data }, { type: "input_text", text: "Leia este arquivo." }]
    : [{ type: "input_image", image_url: data }, { type: "input_text", text: "Leia esta imagem." }];
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL, store: false, max_output_tokens: 700, reasoning: { effort: "low" },
      instructions: RECEIPT_INSTRUCTIONS,
      input: [{ role: "user", content }],
      text: { format: { type: "json_schema", name: "pix_receipt", strict: true, schema: RECEIPT_SCHEMA } },
    }),
    signal: AbortSignal.timeout(45000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return { ok: false as const, error: "openai_http_" + response.status, detail: clip(body?.error?.message, 160) };
  try { return { ok: true as const, receipt: normalizeReceipt(JSON.parse(outputText(body) || "{}")) }; }
  catch { return { ok: false as const, error: "openai_parse_error", detail: "" }; }
}

async function customerOrders(conversationId: string) {
  const conversation = await db.from("conversations").select("customer_id").eq("id", conversationId).maybeSingle();
  const customerId = conversation.data?.customer_id;
  if (!customerId) return null;
  const since = new Date(Date.now() - 60 * 86400000).toISOString();
  const orders = await db.from("orders").select("id,order_number,total,status,created_at,delivered_at,cancelled_at,delivery_paid_ahead").eq("customer_id", customerId).gte("created_at", since)
    .order("created_at", { ascending: false }).limit(8);
  return orders.error ? null : (orders.data || []);
}

// Pix antecipado: marca o pedido como pago quando o comprovante bate com UM pedido em aberto do cliente.
// Chave: tabela pix_prepaid_settings_v1 (mode on/off). Desligada, só o aviso na conversa continua como sempre.
async function prepaidSettings() {
  try {
    const row = await db.from("pix_prepaid_settings_v1").select("mode,receiver_hints").eq("id", 1).maybeSingle();
    return row.error || !row.data ? { mode: "off", hints: "" } : { mode: prepaidMode(row.data.mode), hints: String(row.data.receiver_hints || "") };
  } catch { return { mode: "off", hints: "" }; }
}

async function note(conversationId: string, messageId: string, text: string, data: Record<string, unknown> = {}) {
  await db.from("attendance_notes_v1").upsert({
    conversation_id: conversationId, kind: "pix_prepaid", text, related_message_id: messageId, data,
  }, { onConflict: "related_message_id,kind", ignoreDuplicates: true });
}

async function markPaid(event: { id: string; order_id: string; message_id: string; conversation_id: string; amount_cents: number; transaction_id: string | null }, orderNumber: string) {
  const reference = ("ANA " + (event.transaction_id || event.message_id.slice(0, 8))).slice(0, 120);
  const marked = await db.rpc("ops3_mark_delivery_prepaid_v1", { p_order_id: event.order_id, p_method: "pix", p_reference: reference, p_operator_label: "ANA (comprovante)" });
  const now = new Date().toISOString();
  if (marked.error) {
    const error = clip(marked.error.message, 120);
    await db.from("pix_prepaid_events_v1").update({ status: "failed", detail: error, updated_at: now }).eq("id", event.id);
    await note(event.conversation_id, event.message_id, prepaidNote({ outcome: "failed", order: { order_number: orderNumber }, amountCents: event.amount_cents, error }));
    return "failed";
  }
  await db.from("pix_prepaid_events_v1").update({ status: "applied", applied_at: now, detail: null, updated_at: now }).eq("id", event.id);
  const text = prepaidNote({ outcome: "applied", order: { order_number: orderNumber }, amountCents: event.amount_cents });
  await note(event.conversation_id, event.message_id, text, { order_id: event.order_id });
  await db.from("site_alerts_v1").insert({
    kind: "pix_prepaid", severity: "info", title: ("Pix antecipado: " + orderNumber + " marcado como pago").slice(0, 160),
    body: ("A ANA leu o comprovante e marcou o pedido como pago. Confira no extrato do banco. " + (event.transaction_id ? "ID: " + event.transaction_id : "")).slice(0, 600),
    order_id: event.order_id, payload: { amount_cents: event.amount_cents, transaction_id: event.transaction_id },
  });
  return "applied";
}

async function maybePrepaid(message: any, receipt: any, orders: any[] | null) {
  const settings = await prepaidSettings();
  if (settings.mode !== "on" || !receipt?.is_pix_receipt) return null;
  const decision = decidePrepaid({ receipt, orders: orders || [], hints: settings.hints });
  if (decision.action === "none") {
    // Só avisa a equipe quando o comprovante parecia certo mas algo impediu; leitura que não é comprovante já ficou de fora.
    await note(message.conversation_id, message.id, prepaidNote({ outcome: "none", reason: decision.reason }));
    return { status: "none", reason: decision.reason };
  }
  const order = decision.order;
  const created = await db.from("pix_prepaid_events_v1").insert({
    message_id: message.id, conversation_id: message.conversation_id, order_id: order.id,
    amount_cents: receipt.amount_cents, transaction_id: receipt.transaction_id || null, status: "waiting",
  }).select("id").maybeSingle();
  if (created.error) {
    // 23505: o mesmo comprovante (mensagem ou ID da transação) já foi usado.
    const duplicate = String(created.error.code || "") === "23505";
    await note(message.conversation_id, message.id, duplicate ? "ℹ️ Este comprovante já foi usado para marcar um pedido como pago." : prepaidNote({ outcome: "failed", order, amountCents: receipt.amount_cents, error: clip(created.error.message, 80) }));
    return { status: duplicate ? "duplicate" : "failed" };
  }
  const event = { id: created.data.id, order_id: order.id, message_id: message.id, conversation_id: message.conversation_id, amount_cents: receipt.amount_cents, transaction_id: receipt.transaction_id || null };
  if (decision.action === "apply") return { status: await markPaid(event, order.order_number) };
  await note(message.conversation_id, message.id, prepaidNote({ outcome: "waiting", order, amountCents: receipt.amount_cents }));
  return { status: "waiting" };
}

// Comprovantes que chegaram antes de o pedido ficar pronto: marca quando o pedido chegar em "pronto".
async function applyWaitingPrepaid() {
  if ((await prepaidSettings()).mode !== "on") return 0;
  const waiting = await db.from("pix_prepaid_events_v1").select("id,order_id,message_id,conversation_id,amount_cents,transaction_id,created_at")
    .eq("status", "waiting").order("created_at", { ascending: true }).limit(10);
  if (waiting.error || !(waiting.data || []).length) return 0;
  const orders = await db.from("orders").select("id,order_number,status,delivered_at,cancelled_at,delivery_paid_ahead").in("id", waiting.data.map((row: any) => row.order_id));
  const byId = new Map((orders.data || []).map((row: any) => [row.id, row]));
  let applied = 0;
  for (const event of waiting.data as any[]) {
    const order: any = byId.get(event.order_id);
    const now = new Date().toISOString();
    const closed = !order || order.delivered_at || order.cancelled_at || order.delivery_paid_ahead || ["cancelled", "delivered"].includes(String(order.status));
    if (closed) {
      await db.from("pix_prepaid_events_v1").update({ status: "skipped", detail: "pedido_encerrado_ou_ja_pago", updated_at: now }).eq("id", event.id);
      continue;
    }
    if (!MARKABLE_STATUSES.includes(String(order.status))) {
      // Espera no máximo 3 dias.
      if (Date.now() - Date.parse(event.created_at) > 3 * 86400000) await db.from("pix_prepaid_events_v1").update({ status: "skipped", detail: "pedido_nao_ficou_pronto", updated_at: now }).eq("id", event.id);
      continue;
    }
    if (await markPaid(event, order.order_number) === "applied") applied += 1;
  }
  return applied;
}

// Chave do Admin (Admin › WhatsApp › ANA) vale mais que o segredo do Supabase; sem nenhuma das duas, fica desligado.
async function enabled() {
  let override: string | undefined;
  try {
    const row = await db.from("whatsapp_ana_switches_v1").select("mode").eq("feature", "ANA_PIX_RECEIPT").maybeSingle();
    if (!row.error && row.data?.mode) override = String(row.data.mode);
  } catch { /* sem a tabela: vale o segredo */ }
  return effectiveSwitchMode(override, Deno.env.get("ANA_PIX_RECEIPT")) === "on";
}

async function processMessage(apiKey: string, message: any, options: { dry?: boolean; force?: boolean } = {}) {
  // Só lê imagem de cliente com pedido recente (os pedidos também servem para comparar o valor depois).
  const orders = await customerOrders(message.conversation_id);
  if (!options.force && !hasRecentOrder(orders)) return { status: "skipped", reason: "no_recent_order" };
  const cache = await db.from("attendance_media_cache_v1").select("object_path,mime_type").eq("message_id", message.id).maybeSingle();
  if (cache.error) throw cache.error;
  if (!cache.data) {
    const age = Date.now() - new Date(message.created_at).getTime();
    return age < 4 * 60000 ? { status: "waiting" } : { status: "skipped", reason: "media_not_cached" };
  }
  const media = mediaKind(cache.data.mime_type);
  if (!media) return { status: "not_receipt", reason: "unsupported_type" };
  const file = await db.storage.from("attendance-media-v1").download(String(cache.data.object_path));
  if (file.error || !file.data) return { status: "retry", reason: "download_failed" };
  const bytes = new Uint8Array(await file.data.arrayBuffer());
  if (bytes.length > media.max) return { status: "skipped", reason: "file_too_large" };
  const read = await readFile(apiKey, bytes, media);
  if (!read.ok) return { status: "retry", reason: read.error, detail: read.detail };
  if (!read.receipt.is_pix_receipt) return { status: "not_receipt", receipt: read.receipt };
  const match = orders && read.receipt.amount_cents != null ? matchOrders(read.receipt.amount_cents, orders) : (orders ? matchOrders(null, orders) : null);
  const note = receiptNote(read.receipt, match);
  if (options.dry) return { status: "receipt", receipt: read.receipt, note, dry: true };
  const saved = await db.from("attendance_notes_v1").upsert({
    conversation_id: message.conversation_id, kind: "pix_receipt", text: note, related_message_id: message.id,
    data: { ...read.receipt, matched_orders: match ? match.exact.map((order: any) => order.order_number) : [] },
  }, { onConflict: "related_message_id,kind", ignoreDuplicates: true });
  if (saved.error) throw saved.error;
  let prepaid = null;
  try { prepaid = await maybePrepaid(message, read.receipt, orders); }
  catch (error: any) { console.error("pix_prepaid_failed", clip(error?.message || error, 200)); }
  return { status: "receipt", receipt: read.receipt, prepaid };
}

async function record(message: any, outcome: any, attempts: number) {
  const status = outcome.status === "retry" ? (attempts >= RECEIPT_MAX_ATTEMPTS ? "failed" : "pending") : outcome.status;
  await db.from("pix_receipt_reads_v1").upsert({
    message_id: message.id, conversation_id: message.conversation_id, status, attempts,
    result: outcome.receipt || null, error: clip(outcome.reason ? outcome.reason + (outcome.detail ? ": " + outcome.detail : "") : "", 300) || null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "message_id" });
}

async function sweep(input: any) {
  if (!input.message_id && !(await enabled())) return { ok: true, processed: 0, skipped: "switch_off" };
  const apiKey = await openAiKey();
  if (!apiKey) return { ok: true, processed: 0, skipped: "openai_not_configured" };
  // Teste manual de uma mensagem (sem gravar nada com dry_run).
  if (input.message_id) {
    const found = await db.from("whatsapp_messages_v1").select("id,conversation_id,direction,message_type,created_at").eq("id", String(input.message_id)).maybeSingle();
    if (!found.data) return { ok: false, error: "message_not_found" };
    const outcome = await processMessage(apiKey, found.data, { dry: input.dry_run !== false, force: input.force === true });
    return { ok: true, outcome };
  }
  let prepaidApplied = 0;
  try { prepaidApplied = await applyWaitingPrepaid(); } catch (error: any) { console.error("pix_prepaid_waiting_failed", clip(error?.message || error, 200)); }
  const since = new Date(Date.now() - RECEIPT_WINDOW_MINUTES * 60000).toISOString();
  const messages = await db.from("whatsapp_messages_v1").select("id,conversation_id,direction,message_type,created_at")
    .eq("direction", "inbound").in("message_type", ["image", "document"]).gte("created_at", since).order("created_at", { ascending: true }).limit(60);
  if (messages.error) throw messages.error;
  const ids = (messages.data || []).map((row: any) => row.id);
  if (!ids.length) return { ok: true, processed: 0, prepaid_applied: prepaidApplied };
  const reads = await db.from("pix_receipt_reads_v1").select("message_id,status,attempts").in("message_id", ids);
  if (reads.error) throw reads.error;
  const todo = pendingCandidates(messages.data, reads.data).slice(0, RECEIPT_BATCH);
  const attemptsOf = new Map((reads.data || []).map((row: any) => [String(row.message_id), Number(row.attempts || 0)]));
  let receipts = 0;
  for (const message of todo) {
    const attempts = (attemptsOf.get(String(message.id)) || 0) + 1;
    let outcome: any;
    try { outcome = await processMessage(apiKey, message); }
    catch (error: any) { outcome = { status: "retry", reason: "error", detail: clip(error?.message, 160) }; }
    if (outcome.status === "waiting") continue;
    await record(message, outcome, attempts);
    if (outcome.status === "receipt") receipts += 1;
  }
  return { ok: true, processed: todo.length, receipts, prepaid_applied: prepaidApplied };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "server_config" }, 500);
  if (!keysMatch(req.headers.get("x-alert-key"), Deno.env.get("ORDER_ALERT_KEY"))) return json({ ok: false, error: "not_authorized" }, 401);
  try {
    const input = await req.json().catch(() => ({}));
    return json(await sweep(input && typeof input === "object" ? input : {}));
  } catch (error: any) {
    console.error("pix_receipt_failed", clip(error?.message || error, 200));
    return json({ ok: false, error: "pix_receipt_failed" }, 500);
  }
});
