import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { keysMatch } from "../_shared/order-alert-v1.mjs";
import { effectiveSwitchMode } from "../_shared/ana-switches-v1.mjs";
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
  const orders = await db.from("orders").select("order_number,total,status,created_at").eq("customer_id", customerId).gte("created_at", since)
    .order("created_at", { ascending: false }).limit(8);
  return orders.error ? null : (orders.data || []);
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
  return { status: "receipt", receipt: read.receipt };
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
  const since = new Date(Date.now() - RECEIPT_WINDOW_MINUTES * 60000).toISOString();
  const messages = await db.from("whatsapp_messages_v1").select("id,conversation_id,direction,message_type,created_at")
    .eq("direction", "inbound").in("message_type", ["image", "document"]).gte("created_at", since).order("created_at", { ascending: true }).limit(60);
  if (messages.error) throw messages.error;
  const ids = (messages.data || []).map((row: any) => row.id);
  if (!ids.length) return { ok: true, processed: 0 };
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
  return { ok: true, processed: todo.length, receipts };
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
