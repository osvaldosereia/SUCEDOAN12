import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { redactWebhookPayload } from "../_shared/whatsapp-core-v1.mjs";
import { classifyCustomerConfirmation } from "../_shared/ana-customer-confirmation-v1.mjs";
import { findPostorderReply } from "../_shared/order-postorder-quickreply-v1.mjs";
import { findPromoReply } from "../_shared/delivery-desk-v1.mjs";
import {sendTextViaMeta,sendInteractiveViaMeta} from "../_shared/whatsapp-meta-transport-v1.mjs";
import { findRatingReply, ratingReply, reviewInteractive } from "../_shared/postsale-v1.mjs";
import { fetchMetaMediaInfo, fetchMetaMediaResponse } from "../_shared/whatsapp-meta-media-v1.mjs";
import { cacheInboundMetaMedia } from "../_shared/whatsapp-inbound-media-cache-v1.mjs";
import { isExactMarketingOptOutReply } from "../_shared/marketing-optout-keyword-v1.mjs";
import {
  extractMetaPhoneNumberIds,
  hasMetaMessageOrStatusEvents,
  normalizeMetaWebhook,
  templateEventsFromMeta,
  verifyMetaChallenge,
  verifyMetaSignature,
} from "../_shared/whatsapp-meta-webhook-v1.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
// Prefer the long-lived legacy service JWT when available.
// The new opaque sb_secret_ key is proxied to short-lived JWTs and may be
// rejected as PGRST303 ("JWT issued at future") during clock skew incidents.
const SERVICE_KEY = (() => {
  const legacy = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  if (legacy.startsWith("eyJ")) return legacy;
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || legacy;
  } catch {
    return legacy;
  }
})();
const APP_SECRET = Deno.env.get("META_WHATSAPP_APP_SECRET") || "";
const VERIFY_TOKEN = Deno.env.get("META_WHATSAPP_VERIFY_TOKEN") || "";
const META_APP_ID = (Deno.env.get("META_APP_ID") || Deno.env.get("WHATSAPP_APP_ID") || "").trim();
const META_ACCESS_TOKEN = (Deno.env.get("META_WHATSAPP_ACCESS_TOKEN") || "").trim();
const META_GRAPH_VERSION = (Deno.env.get("META_WHATSAPP_GRAPH_VERSION") || "v24.0").trim();
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});

let coexistenceSubscriptionCheckedAt = 0;
let coexistenceSubscriptionCheck: Promise<void> | null = null;

function subscriptionFields(row: any) {
  const raw = Array.isArray(row?.fields) ? row.fields : [];
  return raw.map((field: any) => {
    if (typeof field === "string") return field.trim();
    if (field && typeof field === "object") return String(field.name || field.field || "").trim();
    return "";
  }).filter(Boolean);
}

async function discoverMetaAppSubscription() {
  if (!APP_SECRET) return null;

  const directCandidates = META_APP_ID ? [META_APP_ID] : [];
  const candidates = new Set(directCandidates);

  if (!META_APP_ID && META_ACCESS_TOKEN) {
    const accounts = await db.from("whatsapp_accounts")
      .select("waba_id")
      .eq("is_active", true)
      .not("waba_id", "is", null);
    if (!accounts.error) {
      for (const row of accounts.data || []) {
        const wabaId = String((row as any)?.waba_id || "").trim();
        if (!/^\d{5,30}$/.test(wabaId)) continue;
        try {
          const response = await fetch(
            `https://graph.facebook.com/${META_GRAPH_VERSION}/${wabaId}/subscribed_apps`,
            {
              headers: { Authorization: `Bearer ${META_ACCESS_TOKEN}`, Accept: "application/json" },
              signal: AbortSignal.timeout(10000),
            },
          );
          const body = await response.json().catch(() => ({}));
          if (!response.ok) continue;
          for (const item of Array.isArray(body?.data) ? body.data : []) {
            const candidate = String(item?.whatsapp_business_api_data?.id || "").trim();
            if (/^\d{5,30}$/.test(candidate)) candidates.add(candidate);
          }
        } catch {
          // Best-effort discovery; the next subscribed WABA may still identify the app.
        }
      }
    }
  }

  for (const appId of candidates) {
    const appAccessToken = `${appId}|${APP_SECRET}`;
    const endpoint = `https://graph.facebook.com/${META_GRAPH_VERSION}/${appId}/subscriptions`;
    try {
      const response = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${appAccessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10000),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok) return { appId, endpoint, appAccessToken, body };
    } catch {
      // Candidate belongs to another provider/app; continue without exposing IDs.
    }
  }

  return null;
}

async function ensureCoexistenceEchoSubscription() {
  const now = Date.now();
  if (now - coexistenceSubscriptionCheckedAt < 6 * 60 * 60 * 1000) return;
  if (coexistenceSubscriptionCheck) return coexistenceSubscriptionCheck;

  coexistenceSubscriptionCheck = (async () => {
    coexistenceSubscriptionCheckedAt = now;
    if (!APP_SECRET || !VERIFY_TOKEN || !SUPABASE_URL) {
      console.warn("whatsapp-meta-webhook-v1 coexistence subscription not configured");
      return;
    }

    const discovered = await discoverMetaAppSubscription();
    if (!discovered) {
      console.warn("whatsapp-meta-webhook-v1 coexistence app unresolved");
      return;
    }

    const subscription = (Array.isArray(discovered.body?.data) ? discovered.body.data : [])
      .find((row: any) => String(row?.object || "") === "whatsapp_business_account");
    const fields = subscriptionFields(subscription);
    if (fields.includes("smb_message_echoes")) {
      console.info("whatsapp-meta-webhook-v1 coexistence subscription ok");
      return;
    }

    const callbackUrl = `${SUPABASE_URL.replace(/\/+$/, "")}/functions/v1/whatsapp-meta-webhook-v1`;
    const mergedFields = [...new Set([...fields, "messages", "smb_message_echoes"])];
    const body = new URLSearchParams({
      object: "whatsapp_business_account",
      callback_url: callbackUrl,
      verify_token: VERIFY_TOKEN,
      fields: mergedFields.join(","),
    });
    const updated = await fetch(discovered.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${discovered.appAccessToken}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
    const updatedBody = await updated.json().catch(() => ({}));
    if (!updated.ok || updatedBody?.success !== true) {
      console.warn("whatsapp-meta-webhook-v1 coexistence subscription update failed", updated.status);
      return;
    }
    console.info("whatsapp-meta-webhook-v1 coexistence subscription repaired", mergedFields.join(","));
  })().catch((error) => {
    console.warn("whatsapp-meta-webhook-v1 coexistence subscription exception", errorText(error).slice(0, 180));
  }).finally(() => {
    coexistenceSubscriptionCheck = null;
  });

  return coexistenceSubscriptionCheck;
}

async function readBodyLimited(req: Request, maxBytes = MAX_BODY_BYTES) {
  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("payload_too_large");
  const reader = req.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value?.byteLength || 0;
      if (total > maxBytes) throw new Error("payload_too_large");
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    try { reader.releaseLock(); } catch { /* no-op */ }
  }
}

async function accountMap(phoneNumberIds: string[]) {
  if (!phoneNumberIds.length) return new Map<string, string>();
  const q = await db.from("whatsapp_accounts")
    .select("id,phone_number_id,is_active")
    .in("phone_number_id", phoneNumberIds)
    .eq("is_active", true);
  if (q.error) throw q.error;
  return new Map((q.data || []).map((row: any) => [String(row.phone_number_id), String(row.id)]));
}

async function persistMessage(message: any, payloadHash: string, safePayload: unknown) {
  const result = await db.rpc("whatsapp_ingest_event_v1", {
    p_whatsapp_account_id: message.whatsapp_account_id,
    p_provider: "meta",
    p_provider_event_id: message.provider_event_id,
    p_event_type: message.event_type,
    p_provider_message_id: message.provider_message_id,
    p_phone_e164: message.phone_e164,
    p_received_at: message.received_at,
    p_payload_hash: payloadHash,
    p_payload: safePayload,
    p_message: message.message,
  });
  if (result.error) throw result.error;
  if (result.data?.ok !== true) throw new Error(String(result.data?.error || "meta_ingest_failed"));
  return result.data;
}

async function enqueueAnaForInbound(message: any, ingestResult: any) {
  if (message?.event_type !== "message.received" || message?.message?.direction !== "inbound" || !ingestResult?.message_id) return false;
  const queued = await db.rpc("ops2_ana_enqueue_live_job_v1", { p_inbound_message_id: ingestResult.message_id });
  if (queued.error) {
    console.error("whatsapp-meta-webhook-v1 ana enqueue failed", errorText(queued.error).slice(0, 300));
    return false;
  }
  if (queued.data?.ok !== true || !queued.data?.job_id) return false;

  // Queue execution after acknowledging Meta's webhook; duplicate callbacks are
  // collapsed by the canonical message and job idempotency constraints.
  EdgeRuntime.waitUntil((async () => {
    try {
      const response = await fetch(`${SUPABASE_URL.replace(/\/+$/, "")}/functions/v1/whatsapp-ana-worker-v1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
        body: JSON.stringify({ mode: "live", limit: 1 }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) console.error("whatsapp-meta-webhook-v1 ana worker status", response.status);
    } catch (error) {
      console.error("whatsapp-meta-webhook-v1 ana worker invoke failed", errorText(error).slice(0, 300));
    }
  })());
  return true;
}

function enqueueInboundMediaCache(message: any, ingestResult: any) {
  if (message?.event_type !== "message.received" || message?.message?.direction !== "inbound" || !ingestResult?.message_id) return false;
  const persistedMessage = Object.assign({}, message.message, { id: String(ingestResult.message_id) });
  EdgeRuntime.waitUntil((async () => {
    const result = await cacheInboundMetaMedia({
      db,
      message: persistedMessage,
      accessToken: META_ACCESS_TOKEN,
      graphVersion: META_GRAPH_VERSION,
      fetchMediaInfo: fetchMetaMediaInfo,
      fetchMediaResponse: fetchMetaMediaResponse,
    });
    if (result?.error) console.warn("whatsapp-meta-webhook-v1 inbound media cache", result.error);
  })().catch((error) => {
    console.warn("whatsapp-meta-webhook-v1 inbound media cache", errorText(error).slice(0, 120));
  }));
  return true;
}


// Resposta aos botões do agradecimento da entrega ("Sim, pode enviar" / "Agora não"): registra o aceite de promoções.
async function applyPromoReply(payload: any, message: any, ingestResult: any) {
  if (message?.event_type !== "message.received" || message?.message?.direction !== "inbound" || ingestResult?.duplicate === true) return null;
  const decision = findPromoReply(payload, message?.provider_message_id);
  if (!decision) return null;
  let query = db.from("whatsapp_messages_v1").select("id,conversation_id,customer_id,received_at,created_at");
  if (ingestResult?.message_id) query = query.eq("id", ingestResult.message_id);
  else if (message?.provider_message_id && message?.whatsapp_account_id) {
    query = query.eq("whatsapp_account_id", message.whatsapp_account_id).eq("provider_message_id", message.provider_message_id);
  } else return { recognized: true, ok: false };
  const found = await query.maybeSingle();
  if (found.error) throw found.error;
  const row = found.data;
  if (!row) return { recognized: true, ok: false };
  let customerId = row.customer_id;
  if (!customerId && row.conversation_id) {
    const conversation = await db.from("conversations").select("customer_id").eq("id", row.conversation_id).maybeSingle();
    if (conversation.error) throw conversation.error;
    customerId = conversation.data?.customer_id || null;
  }
  if (!customerId) return { recognized: true, ok: false, decision };
  const recorded = await db.rpc("marketing_record_consent_v1", {
    p_customer_id: customerId,
    p_decision: decision,
    p_source: "delivery_thanks_whatsapp",
    p_source_ref: String(row.conversation_id || ""),
    p_source_event_key: `delivery-promo-reply:${row.id}`,
    p_consent_text_version: "delivery-thanks-promo-v1",
    p_consent_text_snapshot: decision === "opt_in"
      ? "Sim, pode enviar promoções e novidades da Dona Antônia pelo WhatsApp (resposta ao agradecimento da entrega)."
      : "Agora não (resposta ao agradecimento da entrega).",
    p_occurred_at: row.received_at || row.created_at,
    p_recorded_by: "customer_whatsapp",
    p_metadata: { channel: "whatsapp", scope: "whatsapp_marketing", button: decision },
  });
  if (recorded.error) throw recorded.error;
  return { recognized: true, ok: recorded.data?.ok === true, decision, idempotent: recorded.data?.idempotent === true };
}

async function acknowledgePromoReply(message: any, outcome: any) {
  if (!META_ACCESS_TOKEN || !outcome?.recognized || !outcome.ok || outcome.idempotent === true) return;
  const text = outcome.decision === "opt_in"
    ? "Combinado! 😊 Vamos te enviar as promoções e novidades da Dona Antônia por aqui. Para parar, é só responder SAIR."
    : "Tudo bem! 😊 Não vamos enviar promoções. Você continua recebendo os avisos sobre os seus pedidos.";
  try {
    await sendTextViaMeta({
      accessToken: META_ACCESS_TOKEN,
      phoneNumberId: String(message.phone_number_id || ""),
      toE164: String(message.phone_e164 || ""),
      text,
      graphVersion: META_GRAPH_VERSION,
      timeoutMs: 9000,
    });
  } catch (error) {
    console.warn("promo_reply_ack_failed", String((error as Error)?.name || "unavailable").slice(0, 80));
  }
}

// Nota da entrega (botões Ótima / Boa / Ruim do modelo avaliacao_entrega_v1): grava a nota; "Ruim" vira alerta no Admin.
async function applyPostsaleRating(payload: any, message: any, ingestResult: any) {
  if (message?.event_type !== "message.received" || message?.message?.direction !== "inbound" || ingestResult?.duplicate === true) return null;
  const reply = findRatingReply(payload, message?.provider_message_id);
  if (!reply) return null;
  const applied = await db.rpc("postsale_apply_rating_v1", { p_event_id: reply.eventId, p_rating: reply.rating });
  if (applied.error || applied.data?.ok !== true) return { recognized: true, ok: false };
  return { recognized: true, ok: true, already: applied.data.already === true, rating: String(applied.data.rating || reply.rating), name: String(applied.data.name || "") };
}

async function acknowledgePostsaleRating(message: any, outcome: any) {
  if (!META_ACCESS_TOKEN || !outcome?.recognized || !outcome.ok || outcome.already === true) return;
  const answer = ratingReply(outcome.rating, outcome.name);
  try {
    const base = { accessToken: META_ACCESS_TOKEN, phoneNumberId: String(message.phone_number_id || ""), toE164: String(message.phone_e164 || ""), graphVersion: META_GRAPH_VERSION, timeoutMs: 9000 };
    if (answer.kind === "review") await sendInteractiveViaMeta({ ...base, interactive: reviewInteractive(answer.text, answer.button || "Avaliar no Google") });
    else await sendTextViaMeta({ ...base, text: answer.text });
  } catch (error) {
    console.warn("postsale_rating_ack_failed", String((error as Error)?.name || "unavailable").slice(0, 80));
  }
}

async function applyMarketingOptOut(message: any, ingestResult: any) {
  if (message?.event_type !== "message.received" || message?.message?.direction !== "inbound") return null;
  if (!["text", "button", "interactive"].includes(String(message?.message?.message_type || ""))) return null;

  // Read the persisted message. For a retried Meta callback, resolve it by its
  // WAMID so a transient database failure cannot lose the opt-out event.
  let canonicalQuery = db.from("whatsapp_messages_v1")
    .select("id,conversation_id,customer_id,whatsapp_account_id,direction,message_type,text_body,received_at,created_at");
  if (ingestResult?.message_id) {
    canonicalQuery = canonicalQuery.eq("id", ingestResult.message_id);
  } else if (message?.provider_message_id && message?.whatsapp_account_id) {
    canonicalQuery = canonicalQuery
      .eq("whatsapp_account_id", message.whatsapp_account_id)
      .eq("provider_message_id", message.provider_message_id);
  } else {
    return null;
  }

  const canonicalResult = await canonicalQuery.maybeSingle();
  if (canonicalResult.error) throw canonicalResult.error;
  const canonicalMessage = canonicalResult.data;
  if (!canonicalMessage || canonicalMessage.direction !== "inbound") return null;
  if (!["text", "button", "interactive"].includes(String(canonicalMessage.message_type || ""))) return null;
  if (!isExactMarketingOptOutReply(canonicalMessage.text_body)) return null;

  let customerId = canonicalMessage.customer_id;
  if (!customerId && canonicalMessage.conversation_id) {
    const conversation = await db.from("conversations")
      .select("customer_id")
      .eq("id", canonicalMessage.conversation_id)
      .maybeSingle();
    if (conversation.error) throw conversation.error;
    customerId = conversation.data?.customer_id || null;
  }
  if (!customerId) return { matched: true, ok: false, missing_customer: true };

  const recorded = await db.rpc("marketing_record_consent_v1", {
    p_customer_id: customerId,
    p_decision: "opt_out",
    p_source: "customer_whatsapp_marketing_optout",
    p_source_ref: String(canonicalMessage.conversation_id || ""),
    p_source_event_key: `whatsapp-marketing-optout:${canonicalMessage.id}`,
    p_consent_text_version: "whatsapp-marketing-optout-keyword-v1",
    p_consent_text_snapshot: String(canonicalMessage.text_body || ""),
    p_occurred_at: canonicalMessage.received_at || canonicalMessage.created_at,
    p_recorded_by: "customer_whatsapp",
    p_metadata: {
      scope: "all_marketing",
      channel: "whatsapp",
      incoming_message_id: canonicalMessage.id,
      matching: "exact_normalized_message",
      keyword: "SAIR",
    },
  });
  if (recorded.error) throw recorded.error;
  if (recorded.data?.ok !== true) {
    throw new Error(String(recorded.data?.error || "marketing_optout_record_failed"));
  }
  return {
    matched: true,
    ok: true,
    idempotent: recorded.data?.idempotent === true,
    event_id: recorded.data?.event_id || null,
  };
}

async function acknowledgeMarketingOptOut(message: any, outcome: any) {
  if (!META_ACCESS_TOKEN || !outcome?.matched || outcome?.idempotent === true) return;
  const text = outcome.ok
    ? "Pronto! Seu número foi descadastrado das mensagens de marketing da Dona Antônia. Você ainda poderá receber mensagens necessárias sobre pedidos."
    : "Não consegui localizar seu cadastro para confirmar o descadastro. Por favor, fale com a Dona Antônia para remover seu número das ofertas.";
  try {
    await sendTextViaMeta({
      accessToken: META_ACCESS_TOKEN,
      phoneNumberId: String(message.phone_number_id || ""),
      toE164: String(message.phone_e164 || ""),
      text,
      graphVersion: META_GRAPH_VERSION,
      timeoutMs: 9000,
    });
  } catch (error) {
    console.warn("marketing_optout_ack_failed", String((error as Error)?.name || "unavailable").slice(0, 80));
  }
}

async function applyCustomerConfirmationSignal(message: any, ingestResult: any) {
  if (message?.event_type !== "message.received" || message?.message?.direction !== "inbound" || !ingestResult?.message_id) return null;

  // Read the canonical row written by whatsapp_ingest_event_v1; do not make
  // confirmation decisions from raw provider JSON or an unpersisted payload.
  const canonicalResult = await db.from("whatsapp_messages_v1")
    .select("id,conversation_id,direction,message_type,text_body,received_at,created_at")
    .eq("id", ingestResult.message_id)
    .maybeSingle();
  if (canonicalResult.error) throw canonicalResult.error;
  const canonicalMessage = canonicalResult.data;
  if (!canonicalMessage || canonicalMessage.direction !== "inbound" || !["text","button","interactive"].includes(String(canonicalMessage.message_type || ""))) return null;

  const requestResult = await db.from("customer_profile_confirmation_requests_v1")
    .select("id,conversation_id,status,suggestion_ids,expires_at,outbound_message_id,confirmation_summary")
    .eq("conversation_id", canonicalMessage.conversation_id)
    .eq("status", "pending")
    .gt("expires_at", canonicalMessage.received_at || canonicalMessage.created_at)
    .maybeSingle();
  if (requestResult.error) throw requestResult.error;
  const request = requestResult.data;
  if (!request || !request.outbound_message_id) return null;

  const outboundResult = await db.from("whatsapp_messages_v1")
    .select("id,conversation_id,direction,sent_at,created_at")
    .eq("id", request.outbound_message_id)
    .maybeSingle();
  if (outboundResult.error) throw outboundResult.error;
  const outbound = outboundResult.data;
  if (!outbound || outbound.direction !== "outbound" || outbound.conversation_id !== canonicalMessage.conversation_id) return null;

  const ids = Array.isArray(request.suggestion_ids) ? request.suggestion_ids : [];
  const suggestionsResult = ids.length
    ? await db.from("customer_profile_suggestions_v1").select("field_name,normalized_value").in("id", ids)
    : { data: [], error: null };
  if (suggestionsResult.error) throw suggestionsResult.error;

  const classified = classifyCustomerConfirmation({
    message: canonicalMessage,
    pendingRequest: {
      ...request,
      outbound_sent_at: outbound.sent_at || outbound.created_at,
      suggestions: suggestionsResult.data || [],
    },
  });
  if (classified.decision === "none" || !classified.request_id) return null;

  const applied = await db.rpc("ops2_ana_customer_confirmation_apply_signal_v1", {
    p_request_id: classified.request_id,
    p_message_id: canonicalMessage.id,
    p_decision: classified.decision,
  });
  if (applied.error) throw applied.error;
  if (applied.data?.ok !== true && !["confirmation_request_expired","confirmation_message_before_request","confirmation_request_not_pending"].includes(String(applied.data?.error || ""))) {
    throw new Error(String(applied.data?.error || "ana_confirmation_signal_failed"));
  }
  return applied.data?.ok === true ? applied.data : null;
}

// Reply actions are accepted only from signed Meta webhook events. The sender,
// channel, one-time nonce and the order's unchanged amount/version are verified
// again by a service-only SQL function before confirmation is committed.
async function acknowledgePostorderQuickReply(message:any,decision:any){
  if(!META_ACCESS_TOKEN||!decision?.recognized)return;
  const text=decision.ok
    ?decision.action==="confirm"
      ?"✅ Pedido confirmado! Já foi encaminhado para a separação."
      :"✏️ Seu pedido continua aguardando confirmação. Para acrescentar produtos, use a mensagem de ofertas. Para retirar ou trocar um item, descreva o ajuste aqui."
    :"⚠️ Não foi possível concluir esta ação. Abra o link do seu pedido recebido anteriormente e confira os dados.";
  try{
    await sendTextViaMeta({
      accessToken:META_ACCESS_TOKEN,phoneNumberId:String(message.phone_number_id||""),
      toE164:String(message.phone_e164||""),text,graphVersion:META_GRAPH_VERSION,
      timeoutMs:9000
    });
  }catch(error){
    // An acknowledgement is never a reason to replay a successful order
    // confirmation or request that Meta retry the inbound button event.
    console.warn("postorder_reply_ack_failed",String((error as Error)?.name||"unavailable").slice(0,80));
  }
}
async function applyPostorderQuickReply(payload:any,message:any,ingest:any){
  if(message?.message?.direction!=="inbound"||ingest?.duplicate===true)return null;
  const parsed=findPostorderReply(payload,message?.provider_message_id);
  if(!parsed)return null;
  const encoded=new TextEncoder().encode(parsed.nonce);
  const digest=await crypto.subtle.digest("SHA-256",encoded);
  const nonceHash=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
  const applied=await db.rpc("ops4_apply_postorder_quickreply_v1",{
    p_order_id:parsed.orderId,
    p_account_id:message.whatsapp_account_id,
    p_phone_e164:String(message.phone_e164||"").replace(/\D/g,""),
    p_action:parsed.action,
    p_nonce_hash:nonceHash,
    p_provider_message_id:message.provider_message_id
  });
  if(applied.error)throw new Error("order_quickreply_apply_failed");
  return {recognized:true,action:parsed.action,ok:applied.data?.ok===true,
    error:String(applied.data?.error||"").slice(0,80)};
}
async function persistStatus(status: any, payloadHash: string) {
  const eventKey = `status:${status.provider_message_id}:${status.status}:${status.occurred_at || "unknown"}`;
  const capture = await db.rpc("whatsapp_ingest_event_v1", {
    p_whatsapp_account_id: status.whatsapp_account_id,
    p_provider: "meta",
    p_provider_event_id: eventKey,
    p_event_type: `message.status.${status.status}`,
    p_provider_message_id: status.provider_message_id,
    p_phone_e164: status.recipient_phone_e164,
    p_received_at: status.occurred_at,
    p_payload_hash: payloadHash,
    p_payload: status.payload || {},
    p_message: null,
  });
  if (capture.error) throw capture.error;
  if (capture.data?.ok !== true) throw new Error(String(capture.data?.error || "meta_status_capture_failed"));

  const recorded = await db.rpc("whatsapp_record_status_v1", {
    p_whatsapp_account_id: status.whatsapp_account_id,
    p_provider: "meta",
    p_provider_message_id: status.provider_message_id,
    p_status: status.status,
    p_occurred_at: status.occurred_at,
    p_received_at: new Date().toISOString(),
    p_error_code: status.error_code,
    p_error_title: status.error_title,
    p_error_detail: status.error_detail,
    p_payload: status.payload || {},
  });
  if (recorded.error) throw recorded.error;

  const eventId = capture.data?.event_id || null;
  if (recorded.data?.ok === true && eventId) {
    const normalized = await db.from("whatsapp_webhook_events_v1")
      .update({ status: "normalized", processed_at: new Date().toISOString(), last_error: null })
      .eq("id", eventId);
    if (normalized.error) throw normalized.error;
  }

  return {
    captured: true,
    duplicate: capture.data?.duplicate === true,
    recorded: recorded.data?.ok === true,
    pendingReason: recorded.data?.ok === true ? null : String(recorded.data?.error || "status_not_reconciled"),
  };
}

async function persistTemplateEvent(event: any) {
  const applied = await db.rpc("whatsapp_apply_template_event_v1", {
    p_waba_id: event.waba_id,
    p_meta_template_id: event.meta_template_id,
    p_template_name: event.template_name,
    p_language: event.language,
    p_event_type: event.event_type,
    p_status: event.status,
    p_quality_rating: event.quality_rating,
    p_reason: event.reason,
    p_provider_event_key: event.provider_event_key,
    p_payload: event.payload,
    p_occurred_at: event.occurred_at,
  });
  if (applied.error) throw applied.error;
  if (applied.data?.ok !== true) throw new Error(String(applied.data?.error || "meta_template_event_apply_failed"));
  return applied.data;
}

Deno.serve(async (req: Request) => {
  try {
    if (req.method === "GET") {
      if (!VERIFY_TOKEN) return json({ ok: false, error: "verify_token_not_configured" }, 503);
      const challenge = verifyMetaChallenge(new URL(req.url), VERIFY_TOKEN);
      if (!challenge.ok) return json({ ok: false, error: challenge.error }, 403);
      return new Response(challenge.challenge, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }

    if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    if (!APP_SECRET || !VERIFY_TOKEN || !SUPABASE_URL || !SERVICE_KEY) return json({ ok: false, error: "webhook_not_configured" }, 503);

    let rawBody = "";
    try { rawBody = await readBodyLimited(req); } catch (error) {
      if (errorText(error) === "payload_too_large") return json({ ok: false, error: "payload_too_large" }, 413);
      throw error;
    }

    const signature = req.headers.get("x-hub-signature-256");
    if (!await verifyMetaSignature(rawBody, signature, APP_SECRET)) return json({ ok: false, error: "invalid_signature" }, 401);

    let payload: any;
    try { payload = JSON.parse(rawBody); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
    if (payload?.object !== "whatsapp_business_account") return json({ ok: false, error: "unsupported_object" }, 400);

    // Durante uma campanha PapoAI, eventos exclusivos de entrega/leitura
    // são persistidos em lote e reconciliados depois pelo pg_cron.
    // Mensagens recebidas, ecos e eventos de templates usam o fluxo normal.
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    let statusOnly = entries.length > 0;
    let statusCount = 0;
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      if (!changes.length) { statusOnly = false; break; }
      for (const change of changes) {
        const value = change?.value || {};
        const statuses = Array.isArray(value.statuses) ? value.statuses : [];
        if (change?.field !== "messages" || !statuses.length ||
            (Array.isArray(value.messages) && value.messages.length) ||
            (Array.isArray(value.message_echoes) && value.message_echoes.length)) {
          statusOnly = false;
          break;
        }
        statusCount += statuses.length;
      }
      if (!statusOnly) break;
    }
    if (statusOnly && statusCount > 0) {
      const buffered = await db.rpc("whatsapp_papoai_guard_buffer_v1", { p_payload: payload });
      if (buffered.error) {
        console.error("whatsapp-papoai-guard buffer", errorText(buffered.error).slice(0, 160));
        // Nunca retornar 200 se a persistência durável falhou: Meta poderá reenviar.
        return json({ ok: false, error: "guard_buffer_unavailable" }, 503);
      }
      if (buffered.data?.buffered === true) return json({
        ok: true, protected_campaign: true,
        buffered: !buffered.data.duplicate, duplicate: buffered.data.duplicate === true,
      }, 200);
    }

    // Keep the app-level WhatsApp Business Account webhook subscription healthy.
    // This is required in Coexistence mode so messages typed in the WhatsApp
    // Business mobile app arrive here as smb_message_echoes.
    EdgeRuntime.waitUntil(ensureCoexistenceEchoSubscription());

    const templateEvents = templateEventsFromMeta(payload);
    let templateEventsCaptured = 0;
    let templateEventsUnmatched = 0;
    let templateEventsDuplicates = 0;
    for (const event of templateEvents) {
      const result = await persistTemplateEvent(event);
      templateEventsCaptured += 1;
      if (result?.unmatched === true) templateEventsUnmatched += 1;
      if (result?.duplicate === true) templateEventsDuplicates += 1;
    }

    const messageOrStatusEvents = hasMetaMessageOrStatusEvents(payload);
    const phoneNumberIds = extractMetaPhoneNumberIds(payload);
    if (!phoneNumberIds.length) {
      if (messageOrStatusEvents) return json({ ok: false, error: "meta_account_unresolved", unknown_phone_number_ids: [] }, 422);
      if (templateEventsCaptured > 0) return json({
        ok: true,
        inbound_normalized: 0,
        inbound_duplicates: 0,
        statuses_captured: 0,
        statuses_recorded: 0,
        statuses_pending: 0,
        template_events_captured: templateEventsCaptured,
        template_events_unmatched: templateEventsUnmatched,
        template_events_duplicates: templateEventsDuplicates,
      });
      return json({ ok: true, ignored: true, reason: "no_message_phone_number_id", template_events_captured: 0, template_events_unmatched: 0 });
    }

    const accounts = await accountMap(phoneNumberIds);
    const normalized = await normalizeMetaWebhook({ payload, rawBody, accountByPhoneNumberId: accounts });
    if (normalized.unknownPhoneNumberIds.length || normalized.messages.some((m: any) => !m.associable) || normalized.statuses.some((s: any) => !s.associable)) {
      console.warn("whatsapp-meta-webhook-v1 unmapped account", normalized.unknownPhoneNumberIds.join(",").slice(0, 300));
      return json({ ok: true, ignored: true, reason: "meta_account_unresolved", unknown_phone_number_ids: normalized.unknownPhoneNumberIds }, 200);
    }

    const safePayload = redactWebhookPayload(payload);
    let inboundNormalized = 0;
    let inboundDuplicates = 0;
    let echoesNormalized = 0;
    let echoesDuplicates = 0;
    let anaConfirmationsApplied = 0;
    let anaJobsQueued = 0;
    let postorderRepliesApplied = 0;
    let marketingOptOutMatches = 0;
    let marketingOptOutsApplied = 0;
    for (const message of normalized.messages) {
      const result = await persistMessage(message, normalized.payloadHash, safePayload);
      enqueueInboundMediaCache(message, result);
      const isEcho = message?.message?.direction === "outbound" && message?.message?.metadata?.source_event === "smb_message_echoes";
      if (isEcho) {
        if (result?.duplicate === true) echoesDuplicates += 1;
        else echoesNormalized += 1;
      } else {
        if (result?.duplicate === true) inboundDuplicates += 1;
        else inboundNormalized += 1;
      }
      const matchedPostorderButton=findPostorderReply(payload,message?.provider_message_id);
      // A repeated delivery of the same Meta event never triggers new messages.
      if(matchedPostorderButton&&result?.duplicate===true)continue;
      const postorder = await applyPostorderQuickReply(payload,message,result);
      if(postorder?.recognized===true){
        if(postorder.ok)postorderRepliesApplied+=1;
        await acknowledgePostorderQuickReply(message,postorder);
        // Do not send a second ANA answer to a structured purchase button.
        continue;
      }
      const matchedPromoReply = findPromoReply(payload, message?.provider_message_id);
      if (matchedPromoReply && result?.duplicate === true) continue;
      const promoReply = await applyPromoReply(payload, message, result);
      if (promoReply?.recognized === true) {
        await acknowledgePromoReply(message, promoReply);
        // Resposta ao botão do agradecimento: a assistente não responde por cima.
        continue;
      }
      const matchedPostsaleRating = findRatingReply(payload, message?.provider_message_id);
      if (matchedPostsaleRating && result?.duplicate === true) continue;
      const postsaleRating = await applyPostsaleRating(payload, message, result);
      if (postsaleRating?.recognized === true) {
        await acknowledgePostsaleRating(message, postsaleRating);
        // Resposta ao botão da pesquisa de entrega: a assistente não responde por cima.
        continue;
      }
      const marketingOptOut = await applyMarketingOptOut(message, result);
      if (marketingOptOut?.matched === true) {
        marketingOptOutMatches += 1;
        if (marketingOptOut.ok === true) marketingOptOutsApplied += 1;
        await acknowledgeMarketingOptOut(message, marketingOptOut);
        // A marketing unsubscribe must never be answered by the sales assistant.
        continue;
      }
      const confirmation = await applyCustomerConfirmationSignal(message, result);
      if (confirmation?.ok === true) anaConfirmationsApplied += 1;
      if (await enqueueAnaForInbound(message, result)) anaJobsQueued += 1;
    }

    let statusesCaptured = 0;
    let statusesRecorded = 0;
    let statusesPending = 0;
    for (const status of normalized.statuses) {
      const result = await persistStatus(status, normalized.payloadHash);
      statusesCaptured += 1;
      if (result.recorded) statusesRecorded += 1;
      else statusesPending += 1;
    }

    return json({
      ok: true,
      inbound_normalized: inboundNormalized,
      inbound_duplicates: inboundDuplicates,
      echoes_normalized: echoesNormalized,
      echoes_duplicates: echoesDuplicates,
      ana_confirmations_applied: anaConfirmationsApplied,
      ana_jobs_queued: anaJobsQueued,
      postorder_quickreplies_applied: postorderRepliesApplied,
      marketing_optout_matches: marketingOptOutMatches,
      marketing_optouts_applied: marketingOptOutsApplied,
      statuses_captured: statusesCaptured,
      statuses_recorded: statusesRecorded,
      statuses_pending: statusesPending,
      template_events_captured: templateEventsCaptured,
      template_events_unmatched: templateEventsUnmatched,
      template_events_duplicates: templateEventsDuplicates,
    });
  } catch (error) {
    console.error("whatsapp-meta-webhook-v1", errorText(error).slice(0, 500));
    return json({ ok: false, error: "webhook_internal_error" }, 500);
  }
});


