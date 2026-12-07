import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { verifyAdminRequest } from "../_shared/admin-access-v1.ts";
import { deliveryDateForOrder, isScheduledForDate, serviceDateInCuiaba } from "../_shared/delivery-date-v1.mjs";
import { sameStopOrders } from "../_shared/delivery-same-stop-v1.mjs";
import { punctuality, customerOrderCounts } from "../_shared/delivery-alert-card-v1.mjs";
import { ADMIN_TASKS } from "../_shared/admin-tasks-v1.mjs";
import { sendTemplateViaMeta, sendTextViaMeta, sendInteractiveViaMeta, MetaTransportError } from "../_shared/whatsapp-meta-transport-v1.mjs";
import { validateNoteText, validateNoteAudio, notesToPrune, AUDIO_KEEP_PER_ADDRESS } from "../_shared/delivery-address-notes-v1.mjs";
import {
  FAIL_REASONS, codeLooksValid, dateLabelBr, firstName, hasEggs, mapsUrl, nextDayFor, nextNoticeText, phoneDisplay, phoneForCall,
  productIdsMissingImage, thanksInteractive, thanksTemplateComponents, thanksTemplateName, thanksText, visibleItems,
} from "../_shared/delivery-desk-v1.mjs";
import { routeEta, roundEtaMinutes } from "../_shared/delivery-eta-v1.mjs";
import { channelForWhatsappAccount, driverVisibleRuns, normalizeDriverPhone, normalizeStopIds } from "../_shared/delivery-ops-validation-v1.mjs";
import { incrementNotificationAttemptCount, sendAndPersistDeliveryNotice } from "../_shared/delivery-notification-state-v1.mjs";
import { normalizeDriverLocationInput, validateAddressPhoto } from "../_shared/delivery-driver-address-v1.mjs";
import { buildOptimizeToursRequest, parseCoordinateText, parseDepot, parseOptimizeToursResponse, planLocal } from "../_shared/delivery-route-plan-v1.mjs";
import { addressQuery, decideLocator, haversineMeters, pickLocatorEvidence, streetMentioned } from "../_shared/delivery-locator-v1.mjs";
import {
  LINK_MAX_AGE_MS, OPEN_ORDER_STATUSES, locationAckText, locationRequestTemplateComponents, locationRequestTemplateName, locationRequestText,
  locationSourceLabel, normalizeDeskLocation, phoneVariants, planLocationCheck, sweepCandidates,
} from "../_shared/delivery-location-v1.mjs";
import { keysMatch } from "../_shared/order-alert-v1.mjs";
import { evaluateDeskUser } from "../_shared/delivery-desk-access-v1.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (() => {
  try {
    return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  } catch {
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  }
})();
const META_TOKEN = (Deno.env.get("META_WHATSAPP_ACCESS_TOKEN") || "").trim();
const META_VERSION = (Deno.env.get("META_WHATSAPP_GRAPH_VERSION") || "").trim();
const ROUTE_OPTIMIZATION_SA = (Deno.env.get("GOOGLE_ROUTE_OPTIMIZATION_SA") || "").trim();
const DELIVERY_DEPOT = parseDepot(Deno.env.get("DELIVERY_DEPOT"));
const GOOGLE_MAPS_API_KEY = (Deno.env.get("GOOGLE_MAPS_API_KEY") || "").trim();
const ALLOWED_ORIGINS = new Set([
  "https://donaantonia.com.br",
  "https://www.donaantonia.com.br",
  "http://localhost:3000",
  "http://localhost:4173",
  "http://localhost:5173",
  "http://localhost:8000",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:8000",
]);
const db = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type JsonRecord = Record<string, any>;
type Channel = "0975" | "1018";
const OP_SOURCES = ["vitrine", "storefront_v2", "manual_whatsapp", "papoai", "reorder"];
// Só pedido do site recebe o pedido automático do localizador (pedido feito na conversa já tem o cliente falando com a loja).
const SITE_SOURCES = ["vitrine", "storefront_v2"];
const TEMPLATE_LANGUAGE = "pt_BR";

class ApiFailure extends Error {
  status: number;
  details?: unknown;
  constructor(code: string, status = 400, details?: unknown) {
    super(code);
    this.status = status;
    this.details = details;
  }
}

function corsHeaders(req: Request) {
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

function respond(req: Request, value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: corsHeaders(req) });
}

const clean = (value: unknown, max = 500) =>
  String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const uuid = (value: unknown) => {
  const text = clean(value, 64);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text) ? text : "";
};
const asObject = (value: unknown): JsonRecord =>
  value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
const jsonError = (error: any) => clean(error?.message || error, 220);
const normalizeEta = (value: unknown) => {
  const text = clean(value, 4);
  if (!/^\d{1,3}$/.test(text)) throw new ApiFailure("invalid_eta", 400);
  const n = Number(text);
  if (n < 5 || n > 120) throw new ApiFailure("invalid_eta", 400);
  return n;
};
const amountCents = (value: unknown) => Math.round(Number(value || 0) * 100);
const formatMoney = (value: unknown) => {
  const n = Number(value || 0);
  return Number.isFinite(n) ? new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n) : "R$ 0,00";
};
const paymentLabel = (method: unknown, paidAhead = false) => {
  const normalized = clean(method, 40).toLowerCase();
  if (paidAhead) return normalized === "pix" ? "Pix pago antecipadamente — não cobrar" : "Link de pagamento já pago — não cobrar";
  return ({ pix: "Pix na entrega", cash: "Dinheiro na entrega", credit_card: "Cartão/link na entrega", food_card: "Cartão alimentação", meal_card: "Cartão refeição", other: "Outro" } as Record<string, string>)[normalized] || "Forma de pagamento a confirmar";
};

async function requireAdmin(req: Request) {
  const status = (await verifyAdminRequest(req)).status;
  if (status === "not_configured") throw new ApiFailure("admin_auth_not_configured", 503);
  if (status !== "valid") throw new ApiFailure("admin_code_invalid", 401);
}

async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((part) => part.toString(16).padStart(2, "0")).join("");
}

function makeAccessToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function requireDriver(req: Request) {
  const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(bearer)) throw new ApiFailure("driver_access_invalid", 401);
  const tokenHash = await sha256Hex(bearer);
  const access = await db.from("delivery_driver_access_v1")
    .select("id,driver_id,expires_at")
    .eq("token_hash", tokenHash)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (access.error) throw new ApiFailure("driver_access_unavailable", 503);
  if (!access.data) throw new ApiFailure("driver_access_invalid", 401);
  const driver = await db.from("delivery_drivers_v1")
    .select("id,name,phone_e164,is_active,home_region_id")
    .eq("id", access.data.driver_id)
    .eq("is_active", true)
    .maybeSingle();
  if (driver.error) throw new ApiFailure("driver_access_unavailable", 503);
  if (!driver.data) throw new ApiFailure("driver_access_revoked", 401);
  await db.from("delivery_driver_access_v1").update({ last_used_at: new Date().toISOString() }).eq("id", access.data.id);
  return { tokenId: access.data.id, driver: driver.data };
}

async function deliveryRuns() {
  const result = await db.rpc("get_ops_delivery_runs_today_v2");
  if (result.error) throw result.error;
  return asObject(result.data);
}

async function catalog() {
  const result = await db.rpc("smart_delivery_catalog_v1");
  if (result.error) throw result.error;
  return asObject(result.data);
}

async function ordersByIds(ids: string[]) {
  const unique = [...new Set(ids.map(uuid).filter(Boolean))];
  if (!unique.length) return [];
  const ordersResult = await db.from("orders")
    .select("id,order_number,status,total,created_at,updated_at,phone_e164,delivery_address,customer_snapshot,checkout_snapshot,payment_method,source,customer_id,conversation_id,whatsapp_account_id,delivery_customer_address_id,delivery_location_evidence_id,delivery_region_id,delivery_paid_ahead,delivery_paid_ahead_method,delivery_paid_ahead_reference,delivery_paid_ahead_at")
    .in("id", unique)
    .in("source", OP_SOURCES);
  if (ordersResult.error) throw ordersResult.error;
  const itemResult = await db.from("order_items")
    .select("id,order_id,name_snapshot,quantity,unit_price,line_total,sku_snapshot,metadata")
    .in("order_id", unique)
    .order("created_at", { ascending: true });
  if (itemResult.error) throw itemResult.error;
  const itemsByOrder = new Map<string, JsonRecord[]>();
  for (const item of itemResult.data || []) {
    const list = itemsByOrder.get(item.order_id) || [];
    if (!item.metadata?.history_kind?.includes?.("component")) {
      list.push({
        id: item.id,
        name: item.name_snapshot || "Produto",
        quantity: Number(item.quantity || 0),
        unit_price: Number(item.unit_price || 0),
        line_total: Number(item.line_total || 0),
      });
    }
    itemsByOrder.set(item.order_id, list);
  }
  return (ordersResult.data || []).map((order: any) => ({
    ...order,
    total_cents: amountCents(order.total),
    items: itemsByOrder.get(order.id) || [],
    payment_display: paymentLabel(order.delivery_paid_ahead ? order.delivery_paid_ahead_method : order.payment_method, order.delivery_paid_ahead === true),
  }));
}

// Conversas do mesmo celular do pedido (o pedido do site quase nunca nasce ligado a uma conversa).
// Guarda os ids em order.conversation_ids para o localizador achar o pin que o cliente já mandou.
async function attachPhoneConversations(orders: JsonRecord[]) {
  const phones = [...new Set(orders.flatMap((order) => phoneVariants(order.phone_e164 || asObject(order.delivery_address).phone)))];
  if (!phones.length) return orders;
  const wanted = [...new Set(phones.flatMap((phone) => [phone, phone.replace(/^\+/, "")]))];
  const rows = await db.from("conversations").select("id,wa_contact_e164").in("wa_contact_e164", wanted).limit(500);
  if (rows.error) throw rows.error;
  const byPhone = new Map<string, string[]>();
  for (const row of rows.data || []) {
    for (const variant of phoneVariants(row.wa_contact_e164)) byPhone.set(variant, [...(byPhone.get(variant) || []), String(row.id)]);
  }
  for (const order of orders) {
    const ids = phoneVariants(order.phone_e164 || asObject(order.delivery_address).phone).flatMap((variant) => byPhone.get(variant) || []);
    order.conversation_ids = [...new Set(ids)];
  }
  return orders;
}

async function locationEvidenceForOrders(orders: JsonRecord[]) {
  const conversations = [...new Set(orders.flatMap((order) => [uuid(order.conversation_id), ...(Array.isArray(order.conversation_ids) ? order.conversation_ids.map(uuid) : [])]).filter(Boolean))];
  const customers = [...new Set(orders.map((order) => uuid(order.customer_id)).filter(Boolean))];
  const queries = [];
  if (conversations.length) queries.push(db.from("customer_location_evidence_v1")
    .select("id,customer_id,customer_address_id,order_id,conversation_id,whatsapp_message_id,source,direction,latitude,longitude,label,address_text,confidence,captured_at,metadata")
    .in("conversation_id", conversations).order("captured_at", { ascending: false }).limit(1000));
  if (customers.length) queries.push(db.from("customer_location_evidence_v1")
    .select("id,customer_id,customer_address_id,order_id,conversation_id,whatsapp_message_id,source,direction,latitude,longitude,label,address_text,confidence,captured_at,metadata")
    .in("customer_id", customers).order("captured_at", { ascending: false }).limit(1000));
  const results = await Promise.all(queries);
  for (const result of results) if (result.error) throw result.error;
  const byId = new Map<string, JsonRecord>();
  for (const result of results) for (const row of result.data || []) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => Date.parse(b.captured_at || "") - Date.parse(a.captured_at || ""));
}

function pemToBytes(pem: string) {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

const base64Url = (bytes: Uint8Array | string) => {
  const raw = typeof bytes === "string" ? bytes : String.fromCharCode(...bytes);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

let googleTokenCache: { token: string; expiresAt: number } | null = null;

async function googleAccessToken(account: JsonRecord) {
  if (googleTokenCache && googleTokenCache.expiresAt > Date.now() + 60000) return googleTokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const key = await crypto.subtle.importKey("pkcs8", pemToBytes(String(account.private_key || "")),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(header + "." + claims)));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: header + "." + claims + "." + base64Url(signature) }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error("google_auth_failed");
  googleTokenCache = { token: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3000) * 1000 };
  return googleTokenCache.token;
}

async function optimizeWithGoogle(stops: JsonRecord[], driverIds: string[], serviceDate: string, depot: JsonRecord | null) {
  const account = JSON.parse(ROUTE_OPTIMIZATION_SA);
  if (!account.project_id || !account.client_email || !account.private_key) throw new Error("google_service_account_invalid");
  const token = await googleAccessToken(account);
  const response = await fetch(`https://routeoptimization.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}:optimizeTours`, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(buildOptimizeToursRequest({ stops, driverIds, depot, serviceDate })),
    signal: AbortSignal.timeout(45000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("google_optimize_failed_" + response.status);
  return parseOptimizeToursResponse(data, stops, driverIds);
}

// Local de saída dos entregadores: o que foi salvo no Admin vale mais que o segredo
// DELIVERY_DEPOT. Se a tabela ainda não existir, segue sem quebrar.
let depotCache: { value: JsonRecord | null; at: number } | null = null;

async function loadDepot(): Promise<JsonRecord | null> {
  if (depotCache && Date.now() - depotCache.at < 60000) return depotCache.value;
  let value: JsonRecord | null = null;
  const query = await db.from("delivery_depot_v1").select("latitude,longitude,address,source,updated_at").eq("id", true).maybeSingle();
  if (query.error) console.error("delivery_depot_load", jsonError(query.error));
  const saved = !query.error && query.data ? parseDepot(`${query.data.latitude},${query.data.longitude}`) : null;
  if (saved) value = { ...saved, address: query.data.address || "", source: query.data.source || "admin", updated_at: query.data.updated_at };
  else if (DELIVERY_DEPOT) value = { ...DELIVERY_DEPOT, address: "", source: "env", updated_at: null };
  depotCache = { value, at: Date.now() };
  return value;
}

async function saveDepot(input: JsonRecord) {
  const point = parseCoordinateText(clean(input.coordinates, 600))
    || parseDepot(`${Number(input.latitude)},${Number(input.longitude)}`);
  if (!point) throw new ApiFailure("depot_coordinates_invalid", 400);
  const source = clean(input.source, 20) === "gps" ? "gps" : "manual";
  const saved = await db.from("delivery_depot_v1").upsert({
    id: true,
    latitude: point.latitude,
    longitude: point.longitude,
    address: clean(input.address, 200) || "",
    source,
    updated_at: new Date().toISOString(),
  }, { onConflict: "id" });
  if (saved.error) throw new ApiFailure(jsonError(saved.error), 500);
  depotCache = null;
  return { depot: await loadDepot() };
}

// Pedidos prontos para hoje que ainda podem mudar de entregador ou de ordem.
async function routePlanCandidates(serviceDate: string) {
  const ordersQuery = await db.from("orders")
    .select("id,order_number,status,created_at,checkout_snapshot,customer_snapshot,delivery_address,delivery_customer_address_id,delivery_location_evidence_id")
    .in("source", OP_SOURCES).eq("status", "ready").limit(300);
  if (ordersQuery.error) throw ordersQuery.error;
  const orders = (ordersQuery.data || []).filter((order: any) => isScheduledForDate(order, serviceDate));
  const ids = orders.map((order: any) => order.id);
  if (!ids.length) return { located: [], unlocated: [] };
  const stopsQuery = await db.from("ops_delivery_stops").select("order_id,status,run_id,loaded_at")
    .in("order_id", ids).in("status", ["planned", "out_for_delivery"]);
  if (stopsQuery.error) throw stopsQuery.error;
  const runIds = [...new Set((stopsQuery.data || []).map((stop: any) => stop.run_id))];
  const runsQuery = runIds.length
    ? await db.from("ops_delivery_runs").select("id,status,loading_started_at,loaded_at").in("id", runIds)
    : { data: [], error: null } as any;
  if (runsQuery.error) throw runsQuery.error;
  const lockedRuns = new Set((runsQuery.data || []).filter((run: any) => run.status !== "planned" || run.loading_started_at || run.loaded_at).map((run: any) => run.id));
  const locked = new Set((stopsQuery.data || []).filter((stop: any) => stop.status !== "planned" || stop.loaded_at || lockedRuns.has(stop.run_id)).map((stop: any) => stop.order_id));
  const free = orders.filter((order: any) => !locked.has(order.id));
  const evidenceIds = free.map((order: any) => uuid(order.delivery_location_evidence_id)).filter(Boolean);
  const addressIds = free.map((order: any) => uuid(order.delivery_customer_address_id)).filter(Boolean);
  const [evidenceQuery, addressQuery] = await Promise.all([
    evidenceIds.length ? db.from("customer_location_evidence_v1").select("id,latitude,longitude").in("id", evidenceIds) : Promise.resolve({ data: [], error: null } as any),
    addressIds.length ? db.from("customer_addresses").select("id,latitude,longitude").in("id", addressIds) : Promise.resolve({ data: [], error: null } as any),
  ]);
  if (evidenceQuery.error) throw evidenceQuery.error;
  if (addressQuery.error) throw addressQuery.error;
  const evidenceById = new Map((evidenceQuery.data || []).map((row: any) => [row.id, row]));
  const addressById = new Map((addressQuery.data || []).map((row: any) => [row.id, row]));
  const located: JsonRecord[] = [];
  const unlocated: JsonRecord[] = [];
  for (const order of free) {
    const point: any = evidenceById.get(order.delivery_location_evidence_id) || addressById.get(order.delivery_customer_address_id);
    const lat = Number(point?.latitude);
    const lng = Number(point?.longitude);
    if (point && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) located.push({ order_id: order.id, latitude: lat, longitude: lng });
    else unlocated.push({ order_id: order.id });
  }
  return { located, unlocated };
}

async function suggestRoutes(input: JsonRecord) {
  const serviceDate = serviceDateInCuiaba();
  if (!serviceDate) throw new ApiFailure("service_date_unavailable", 503);
  const driversQuery = await db.from("delivery_drivers_v1").select("id,name").eq("is_active", true).order("name");
  if (driversQuery.error) throw driversQuery.error;
  const wanted = new Set((Array.isArray(input.driver_ids) ? input.driver_ids : []).map(uuid).filter(Boolean));
  const driverIds = (driversQuery.data || []).map((driver: any) => driver.id).filter((id: string) => !wanted.size || wanted.has(id));
  if (!driverIds.length) throw new ApiFailure("no_active_drivers", 409);
  const { located, unlocated } = await routePlanCandidates(serviceDate);
  if (!located.length) return { service_date: serviceDate, method: "none", routes: [], unlocated: unlocated.map((row) => row.order_id), skipped: [] };
  const depot = await loadDepot();
  let method = "local";
  let warning = "";
  let plan: { routes: JsonRecord[]; skipped: string[] } | null = null;
  if (ROUTE_OPTIMIZATION_SA) {
    try {
      plan = await optimizeWithGoogle(located, driverIds, serviceDate, depot);
      method = "google";
    } catch (error) {
      console.error("delivery_route_optimization", jsonError(error));
      warning = "google_unavailable";
    }
  }
  if (!plan) plan = { routes: planLocal({ stops: located, driverIds, depot }), skipped: [] };
  return {
    service_date: serviceDate,
    method,
    warning,
    depot_configured: Boolean(depot),
    depot,
    routes: plan.routes,
    skipped: plan.skipped,
    unlocated: unlocated.map((row) => row.order_id),
  };
}

async function applyRoutePlan(input: JsonRecord) {
  const serviceDate = serviceDateInCuiaba();
  if (!serviceDate) throw new ApiFailure("service_date_unavailable", 503);
  const routes = (Array.isArray(input.routes) ? input.routes : []).slice(0, 20).map((route: any) => ({
    driver_id: uuid(route?.driver_id),
    order_ids: (Array.isArray(route?.order_ids) ? route.order_ids : []).map(uuid).filter(Boolean).slice(0, 30),
  })).filter((route: any) => route.driver_id && route.order_ids.length);
  if (!routes.length) throw new ApiFailure("route_plan_empty", 400);
  const method = clean(input.method, 20) === "google" ? "google_route_optimization" : "local_sweep";
  const failures: JsonRecord[] = [];
  let assigned = 0;
  for (const route of routes) {
    for (const orderId of route.order_ids) {
      try {
        await assignOrder({ order_id: orderId, driver_id: route.driver_id, operator: "Sugestão de rota" });
        assigned += 1;
      } catch (error) {
        failures.push({ order_id: orderId, driver_id: route.driver_id, error: error instanceof ApiFailure ? error.message : "assign_failed" });
      }
    }
    const runQuery = await db.from("ops_delivery_runs").select("id")
      .eq("driver_id", route.driver_id).eq("service_date", serviceDate).eq("status", "planned").limit(1).maybeSingle();
    if (runQuery.error || !runQuery.data) continue;
    const stopsQuery = await db.from("ops_delivery_stops").select("id,order_id,sequence")
      .eq("run_id", runQuery.data.id).eq("status", "planned").order("sequence", { ascending: true });
    if (stopsQuery.error) continue;
    const position = new Map(route.order_ids.map((id: string, index: number) => [id, index]));
    const ordered = [...(stopsQuery.data || [])].sort((a: any, b: any) =>
      (position.has(a.order_id) ? Number(position.get(a.order_id)) : 1000 + Number(a.sequence)) -
      (position.has(b.order_id) ? Number(position.get(b.order_id)) : 1000 + Number(b.sequence)));
    const reorder = await db.rpc("smart_delivery_reorder_stops_v1", {
      p_run_id: runQuery.data.id,
      p_stop_ids: ordered.map((stop: any) => stop.id),
      p_actor_label: "Sugestão de rota",
    });
    if (reorder.error) {
      failures.push({ driver_id: route.driver_id, error: jsonError(reorder.error) });
      continue;
    }
    await db.from("ops_delivery_runs").update({
      optimizer_provider: method,
      optimizer_payload: { applied_at: new Date().toISOString(), order_ids: route.order_ids },
      updated_at: new Date().toISOString(),
    }).eq("id", runQuery.data.id);
  }
  return { assigned, failures };
}

async function confirmLocation(input: JsonRecord, source = "delivery_admin") {
  const orderId = uuid(input.order_id);
  const evidenceId = uuid(input.location_evidence_id);
  if (!orderId || !evidenceId) throw new ApiFailure("invalid_location_confirmation");
  const result = await db.rpc("smart_delivery_confirm_order_location_v1", {
    p_order_id: orderId,
    p_location_evidence_id: evidenceId,
    p_region_id: uuid(input.region_id) || null,
    p_confirmation_source: source,
    p_actor_user_id: null,
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function geocodeAddress(query: string) {
  if (!GOOGLE_MAPS_API_KEY || !query) return null;
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("address", query);
  url.searchParams.set("region", "br");
  url.searchParams.set("language", "pt-BR");
  url.searchParams.set("components", "country:BR");
  url.searchParams.set("key", GOOGLE_MAPS_API_KEY);
  try {
    const response = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
    const data = await response.json().catch(() => ({}));
    if (data?.status !== "OK" || !Array.isArray(data.results) || !data.results.length) {
      return { ok: false, status: clean(data?.status || response.status, 40) };
    }
    const top = data.results[0];
    const location = top?.geometry?.location || {};
    return {
      ok: true,
      latitude: Number(location.lat),
      longitude: Number(location.lng),
      // Endereço achado só no nível de bairro/cidade não serve para medir distância.
      precise: ["ROOFTOP", "RANGE_INTERPOLATED"].includes(String(top?.geometry?.location_type || "")),
    };
  } catch (error) {
    console.error("delivery_geocode", jsonError(error));
    return { ok: false, status: "geocode_unavailable" };
  }
}

// Procura o pin do WhatsApp de cada pedido em preparo ou em rota sem localização
// confirmada, confere com o endereço digitado e salva quando bate. O resultado
// da conferência fica no metadata do pin para não geocodificar o mesmo endereço
// de novo a cada abertura do Admin.
async function autoLocateOrders() {
  const ordersQuery = await db.from("orders")
    .select("id,order_number,status,created_at,customer_id,conversation_id,delivery_address,delivery_location_evidence_id")
    .in("source", OP_SOURCES).in("status", ["confirmed", "processing", "ready", "out_for_delivery"])
    .is("delivery_location_evidence_id", null)
    .order("created_at", { ascending: false }).limit(150);
  if (ordersQuery.error) throw ordersQuery.error;
  const orders = ordersQuery.data || [];
  const evidences = orders.length ? await locationEvidenceForOrders(orders) : [];
  const confirmed: JsonRecord[] = [];
  const review: JsonRecord[] = [];
  let geocoded = 0;
  for (const order of orders) {
    const evidence: any = pickLocatorEvidence(order, evidences);
    if (!evidence) continue;
    const query = addressQuery(order.delivery_address);
    const previous = asObject(asObject(evidence.metadata).locator_check);
    let distance: number | null = null;
    if (previous.order_id === order.id && previous.query === query && previous.distance_m != null) {
      distance = Number(previous.distance_m);
    } else if (GOOGLE_MAPS_API_KEY && query && geocoded < 30) {
      geocoded += 1;
      const point = await geocodeAddress(query);
      if (point?.ok && point.precise) distance = haversineMeters(point, evidence);
      const check = { order_id: order.id, query, distance_m: distance, geocode_status: point?.ok ? (point.precise ? "ok" : "imprecise") : point?.status || "failed", checked_at: new Date().toISOString() };
      const saved = await db.from("customer_location_evidence_v1")
        .update({ metadata: { ...asObject(evidence.metadata), locator_check: check } }).eq("id", evidence.id);
      if (saved.error) console.error("delivery_locator_check_save", jsonError(saved.error));
    }
    const decision = decideLocator({ distanceM: distance, streetMatch: streetMentioned(evidence, order.delivery_address) });
    if (decision.action === "confirm") {
      try {
        await confirmLocation({ order_id: order.id, location_evidence_id: evidence.id }, "auto_whatsapp_pin");
        confirmed.push({ order_id: order.id, location_evidence_id: evidence.id, reason: decision.reason, distance_m: decision.distance_m });
        continue;
      } catch (error) {
        console.error("delivery_locator_confirm", jsonError(error));
      }
    }
    review.push({ order_id: order.id, location_evidence_id: evidence.id, reason: decision.reason, distance_m: decision.distance_m });
  }
  return { confirmed, review, geocoded, geocoding_enabled: Boolean(GOOGLE_MAPS_API_KEY) };
}

async function adminDashboard() {
  const serviceDate = serviceDateInCuiaba();
  if (!serviceDate) throw new ApiFailure("service_date_unavailable", 503);
  const [runsData, catalogData, readyQuery, futureRunQuery] = await Promise.all([
    deliveryRuns(),
    catalog(),
    db.from("orders")
      .select("id,order_number,status,total,created_at,updated_at,phone_e164,delivery_address,customer_snapshot,checkout_snapshot,payment_method,source,customer_id,conversation_id,whatsapp_account_id,delivery_customer_address_id,delivery_location_evidence_id,delivery_region_id,delivery_paid_ahead,delivery_paid_ahead_method,delivery_paid_ahead_reference,delivery_paid_ahead_at")
      .in("source", OP_SOURCES).in("status", ["ready", "out_for_delivery"])
      .order("created_at", { ascending: false }).limit(300),
    db.from("ops_delivery_runs")
      .select("id,service_date,vehicle_key,status,operator_label,created_at,updated_at,dispatched_at,completed_at,region_id,driver_id,vehicle_id")
      .gt("service_date", serviceDate).in("status", ["planned", "dispatched"])
      .order("service_date", { ascending: true }).limit(300),
  ]);
  if (readyQuery.error) throw readyQuery.error;
  if (futureRunQuery.error) throw futureRunQuery.error;
  const futureRunIds = (futureRunQuery.data || []).map((run: any) => run.id);
  const futureStopsQuery = futureRunIds.length
    ? await db.from("ops_delivery_stops")
      .select("id,run_id,order_id,sequence,status,address_snapshot,phone_snapshot,customer_name_snapshot,order_number_snapshot,total_cents,payment_method_snapshot,maps_url_snapshot,customer_address_id,location_evidence_id,region_id,destination_latitude,destination_longitude,destination_confidence,failed_at,failure_reason,returned_at,proof_metadata")
      .in("run_id", futureRunIds).order("sequence", { ascending: true })
    : { data: [], error: null } as any;
  if (futureStopsQuery.error) throw futureStopsQuery.error;
  const allDrivers = catalogData.drivers || [];
  const allRegions = catalogData.regions || [];
  const allVehicles = catalogData.vehicles || [];
  const futureRuns = (futureRunQuery.data || []).map((run: any) => ({
    ...run,
    driver: allDrivers.find((row: any) => row.id === run.driver_id) || null,
    region: allRegions.find((row: any) => row.id === run.region_id) || null,
    vehicle: allVehicles.find((row: any) => row.id === run.vehicle_id) || null,
    stops: (futureStopsQuery.data || []).filter((stop: any) => stop.run_id === run.id).map((stop: any) => ({ ...stop, stop_id: stop.id })),
  }));
  const runs = [...(Array.isArray(runsData.runs) ? runsData.runs : []), ...futureRuns];
  const routeOrderIds = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => uuid(stop.order_id)).filter(Boolean));
  const allOrders = await ordersByIds([...readyQuery.data.map((order: any) => order.id), ...routeOrderIds]);
  const orderById = new Map(allOrders.map((order: any) => [order.id, order]));
  const stopIds = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => uuid(stop.stop_id || stop.id)).filter(Boolean));
  const stopDetailsQuery = stopIds.length
    ? await db.from("ops_delivery_stops")
      .select("id,customer_address_id,location_evidence_id,destination_latitude,destination_longitude,destination_confidence")
      .in("id", stopIds)
    : { data: [], error: null } as any;
  if (stopDetailsQuery.error) throw stopDetailsQuery.error;
  const stopDetails = new Map((stopDetailsQuery.data || []).map((stop: any) => [stop.id, stop]));
  const routeStops = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => {
    const stopId = stop.stop_id || stop.id;
    return {
      ...stop,
      ...(stopDetails.get(stopId) || {}),
      id: stopId,
      order: orderById.get(stop.order_id) || null,
    };
  }));
  const addressContext = await enrichAddressContext([
    ...allOrders.filter((order: any) => order.status === "out_for_delivery" ||
      (order.status === "ready" && isScheduledForDate(order, serviceDate))).map((order: any) => ({
      id: `order:${order.id}`,
      customer_address_id: order.delivery_customer_address_id,
      location_evidence_id: order.delivery_location_evidence_id,
      order,
    })),
    ...routeStops,
  ]);
  const addressReferenceByOrderId = new Map<string, JsonRecord>();
  const addressReferenceByStopId = new Map<string, JsonRecord>();
  for (const context of addressContext) {
    const orderId = uuid(context.order?.id);
    const stopId = uuid(context.id);
    if (orderId) addressReferenceByOrderId.set(orderId, context);
    if (stopId && !String(context.id).startsWith("order:")) addressReferenceByStopId.set(stopId, context);
  }
  const enrichedOrders = allOrders.map((order: any) => ({
    ...order,
    address_reference: addressReferenceByOrderId.get(order.id) || null,
  }));
  const enrichedOrderById = new Map(enrichedOrders.map((order: any) => [order.id, order]));
  const enrichedRuns = runs.map((run: any) => ({
    ...run,
    stops: (run.stops || []).map((stop: any) => {
      const stopId = stop.stop_id || stop.id;
      return {
        ...stop,
        ...(stopDetails.get(stopId) || {}),
        id: stopId,
        order: enrichedOrderById.get(stop.order_id) || null,
        address_reference: addressReferenceByStopId.get(stopId) || addressReferenceByOrderId.get(stop.order_id) || null,
      };
    }),
  }));
  const locations = await locationEvidenceForOrders(enrichedOrders);
  return {
    service_date: serviceDate,
    orders: enrichedOrders.filter((order: any) => ["ready", "out_for_delivery"].includes(order.status)),
    runs: enrichedRuns,
    catalog: catalogData,
    locations,
  };
}

async function driverSession(driver: JsonRecord) {
  // Pedidos com pin do cliente no WhatsApp ganham o destino antes da rota ser exibida.
  try { await autoLocateOrders(); } catch (error) { console.error("driver_auto_locate", jsonError(error)); }
  const [runsData, driverQuery] = await Promise.all([
    deliveryRuns(),
    db.from("delivery_drivers_v1").select("id,name,phone_e164,home_region_id").eq("id", driver.id).maybeSingle(),
  ]);
  if (driverQuery.error) throw driverQuery.error;
  const runs = driverVisibleRuns(runsData.runs, driver.id);
  const ids = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => uuid(stop.order_id)).filter(Boolean));
  const stopIds = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => uuid(stop.stop_id || stop.id)).filter(Boolean));
  const [orders, stopDetailsQuery] = await Promise.all([
    ordersByIds(ids),
    stopIds.length
      ? db.from("ops_delivery_stops")
        .select("id,customer_address_id,location_evidence_id,loaded_at,custody_confirmed_at,destination_latitude,destination_longitude,destination_confidence")
        .in("id", stopIds)
      : Promise.resolve({ data: [], error: null } as any),
  ]);
  if (stopDetailsQuery.error) throw stopDetailsQuery.error;
  const byId = new Map(orders.map((order: any) => [order.id, order]));
  const stopDetails = new Map((stopDetailsQuery.data || []).map((stop: any) => [stop.id, stop]));
  const flatStops = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => {
    const stopId = stop.stop_id || stop.id;
    return { ...stop, ...(stopDetails.get(stopId) || {}), id: stopId, order: byId.get(stop.order_id) || null };
  }));
  const mediaStops = await enrichAddressContext(flatStops);
  const enrichedByStopId = new Map(mediaStops.map((stop: any) => [stop.id, stop]));
  const enrichedRuns = runs.map((run: any) => ({
    ...run,
    stops: (run.stops || []).map((stop: any) => enrichedByStopId.get(stop.stop_id || stop.id) || stop),
  }));
  return { driver: driverQuery.data || driver, runs: enrichedRuns, refreshed_at: new Date().toISOString() };
}

async function enrichAddressContext(stops: JsonRecord[]) {
  const addressIds = [...new Set(stops.map((stop) => uuid(stop.customer_address_id || stop.order?.delivery_customer_address_id)).filter(Boolean))];
  if (!addressIds.length) return stops;
  const currentEvidenceIds = [...new Set(stops.map((stop) => uuid(stop.location_evidence_id)).filter(Boolean))];
  const [photosQuery, alternativesQuery, currentQuery, addressesQuery, notesQuery] = await Promise.all([
    db.from("customer_address_reference_photos_v1")
      .select("customer_address_id,storage_path,captured_at")
      .in("customer_address_id", addressIds)
      .order("captured_at", { ascending: false }).limit(1000),
    db.from("customer_location_evidence_v1")
      .select("id,customer_address_id,latitude,longitude,label,captured_at,metadata")
      .in("customer_address_id", addressIds).eq("source", "driver").eq("confidence", "confirmed")
      .contains("metadata", { capture_mode: "alternate" })
      .order("captured_at", { ascending: false }).limit(500),
    currentEvidenceIds.length
      ? db.from("customer_location_evidence_v1")
        .select("id,label,source,captured_at,confidence,metadata")
        .in("id", currentEvidenceIds)
      : Promise.resolve({ data: [], error: null } as any),
    db.from("customer_addresses").select("id,latitude,longitude").in("id", addressIds).eq("is_active", true),
    db.from("customer_address_notes_v1")
      .select("id,customer_address_id,kind,text_body,storage_path,duration_seconds,created_at")
      .in("customer_address_id", addressIds).order("created_at", { ascending: false }).limit(500),
  ]);
  for (const result of [photosQuery, alternativesQuery, currentQuery, addressesQuery]) if (result.error) throw result.error;
  // Dicas do endereço: só as mais recentes; áudio com link temporário. Falha aqui não derruba a rota.
  const notesByAddress = new Map<string, JsonRecord[]>();
  if (!notesQuery.error) {
    const kept = (notesQuery.data || []).filter((row: any) => !notesToPrune((notesQuery.data || []).filter((other: any) => other.customer_address_id === row.customer_address_id)).some((x: any) => x.id === row.id));
    await Promise.all(kept.map(async (row: any) => {
      let audio_url: string | null = null;
      if (row.kind === "audio" && row.storage_path) {
        const signed = await db.storage.from("delivery-proof-v1").createSignedUrl(row.storage_path, 3600);
        audio_url = signed.error ? null : signed.data?.signedUrl || null;
        if (!audio_url) return;
      }
      const list = notesByAddress.get(row.customer_address_id) || [];
      list.push({ id: row.id, kind: row.kind, text: row.text_body || "", audio_url, duration_seconds: row.duration_seconds || null, created_at: row.created_at });
      notesByAddress.set(row.customer_address_id, list);
    }));
    for (const list of notesByAddress.values()) list.sort((a: any, b: any) => Date.parse(b.created_at) - Date.parse(a.created_at));
  }

  const latestPhotoByAddress = new Map<string, JsonRecord>();
  for (const photo of photosQuery.data || []) {
    if (!latestPhotoByAddress.has(photo.customer_address_id)) latestPhotoByAddress.set(photo.customer_address_id, photo);
  }
  const signedPhotoByAddress = new Map<string, JsonRecord>();
  await Promise.all([...latestPhotoByAddress.entries()].map(async ([addressId, photo]) => {
    const signed = await db.storage.from("delivery-proof-v1").createSignedUrl(photo.storage_path, 3600);
    if (!signed.error && signed.data?.signedUrl) {
      signedPhotoByAddress.set(addressId, { url: signed.data.signedUrl, captured_at: photo.captured_at });
    }
  }));
  const alternatesByAddress = new Map<string, JsonRecord[]>();
  for (const row of alternativesQuery.data || []) {
    const list = alternatesByAddress.get(row.customer_address_id) || [];
    list.push({
      id: row.id,
      label: row.label || "Ponto alternativo",
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
      captured_at: row.captured_at,
    });
    alternatesByAddress.set(row.customer_address_id, list);
  }
  const currentById = new Map((currentQuery.data || []).map((row: any) => [row.id, row]));
  const addressById = new Map((addressesQuery.data || []).map((row: any) => [row.id, row]));
  return stops.map((stop) => {
    const addressId = uuid(stop.customer_address_id || stop.order?.delivery_customer_address_id);
    const currentEvidence = currentById.get(stop.location_evidence_id);
    const address = addressById.get(addressId);
    const addressLat = Number(address?.latitude);
    const addressLng = Number(address?.longitude);
    return {
      ...stop,
      address_photo: signedPhotoByAddress.get(addressId) || null,
      address_notes: notesByAddress.get(addressId) || [],
      saved_locations: alternatesByAddress.get(addressId) || [],
      primary_latitude: address?.latitude == null ? null : addressLat,
      primary_longitude: address?.longitude == null ? null : addressLng,
      address_has_primary_location: address?.latitude != null && address?.longitude != null &&
        Number.isFinite(addressLat) && Number.isFinite(addressLng) && !(addressLat === 0 && addressLng === 0),
      destination_label: currentEvidence?.label || "",
      destination_source: currentEvidence?.source || "",
      destination_captured_at: currentEvidence?.captured_at || null,
    };
  });
}

async function saveDriver(input: JsonRecord) {
  const name = clean(input.name, 120);
  if (!name) throw new ApiFailure("driver_name_required");
  const isActive = input.is_active !== false;
  let phone: string | null;
  try { phone = normalizeDriverPhone(input.phone_e164, false); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const result = await db.rpc("smart_delivery_driver_save_v1", {
    p_id: uuid(input.id) || null,
    p_name: name,
    p_phone_e164: phone,
    p_home_region_id: uuid(input.home_region_id) || null,
    p_is_active: isActive,
    p_metadata: asObject(input.metadata),
    p_actor_user_id: null,
  });
  if (result.error) throw result.error;
  return { id: uuid(result.data) || uuid(result.data?.id) };
}

async function saveRegion(input: JsonRecord) {
  const name = clean(input.name, 120);
  const code = clean(input.code, 60).toLowerCase();
  if (!name || !code) throw new ApiFailure("region_required");
  const result = await db.rpc("smart_delivery_region_save_v1", {
    p_id: uuid(input.id) || null,
    p_code: code,
    p_name: name,
    p_city: clean(input.city, 120) || null,
    p_state: clean(input.state, 2).toUpperCase() || "MT",
    p_priority: Math.max(0, Math.min(10000, Number(input.priority || 100))),
    p_is_active: input.is_active !== false,
    p_notes: clean(input.notes, 500) || null,
    p_polygon_geojson: null,
    p_actor_user_id: null,
  });
  if (result.error) throw result.error;
  return { id: uuid(result.data) || uuid(result.data?.id) };
}

async function saveVehicle(input: JsonRecord) {
  const label = clean(input.label, 120);
  if (!label) throw new ApiFailure("vehicle_label_required");
  const result = await db.rpc("smart_delivery_vehicle_save_v1", {
    p_id: uuid(input.id) || null,
    p_label: label,
    p_plate: clean(input.plate, 20) || null,
    p_vehicle_type: clean(input.vehicle_type, 60) || null,
    p_capacity_units: input.capacity_units == null || input.capacity_units === "" ? null : Math.max(1, Math.min(10000, Number(input.capacity_units))),
    p_is_active: input.is_active !== false,
    p_metadata: asObject(input.metadata),
    p_actor_user_id: null,
  });
  if (result.error) throw result.error;
  return { id: uuid(result.data) || uuid(result.data?.id) };
}

async function assignOrder(input: JsonRecord) {
  const orderId = uuid(input.order_id);
  const driverId = uuid(input.driver_id);
  if (!orderId || !driverId) throw new ApiFailure("invalid_order_or_driver");
  const orderResult = await db.from("orders")
    .select("id,status,source,created_at,checkout_snapshot")
    .eq("id", orderId).in("source", OP_SOURCES).maybeSingle();
  if (orderResult.error) throw orderResult.error;
  const order = orderResult.data;
  if (!order) throw new ApiFailure("order_not_found", 404);
  if (!["ready", "out_for_delivery"].includes(String(order.status || ""))) throw new ApiFailure("order_not_ready", 409);
  const serviceDate = deliveryDateForOrder(order);
  const today = serviceDateInCuiaba();
  if (!serviceDate || !today) throw new ApiFailure("service_date_unavailable", 503);
  if (serviceDate < today) throw new ApiFailure("order_delivery_date_in_past", 409);
  if (new Date(serviceDate + "T12:00:00Z").getUTCDay() === 0) throw new ApiFailure("delivery_not_available_sunday", 409);

  const existingStop = await db.from("ops_delivery_stops")
    .select("id,run_id,status")
    .eq("order_id", orderId).in("status", ["planned", "out_for_delivery"]).maybeSingle();
  if (existingStop.error) throw existingStop.error;
  if (existingStop.data) {
    const runResult = await db.from("ops_delivery_runs").select("id,driver_id,status,service_date")
      .eq("id", existingStop.data.run_id).maybeSingle();
    if (runResult.error) throw runResult.error;
    const run = runResult.data;
    if (!run) throw new ApiFailure("run_not_found", 404);
    if (run.driver_id !== driverId) {
      if (existingStop.data.status !== "planned" || run.status !== "planned") {
        throw new ApiFailure("order_already_dispatched", 409);
      }
          const reassigned = await db.rpc("smart_delivery_admin_reassign_stop_v1", {
        p_stop_id: existingStop.data.id,
        p_new_driver_id: driverId,
        p_operator_label: clean(input.operator, 80) || "Admin",
      });
      if (reassigned.error) throw new ApiFailure(jsonError(reassigned.error), 409);
    }
  }
  const result = await db.rpc("smart_delivery_admin_assign_order_v1", {
    p_order_id: orderId,
    p_driver_id: driverId,
    p_operator_label: clean(input.operator, 80) || "Admin",
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function adminReleaseStop(input: JsonRecord, serviceDate: string | null = null) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const result = await db.rpc("smart_delivery_admin_release_stop_v1", {
    p_stop_id: stopId,
    p_service_date: serviceDate,
    p_operator_label: clean(input.operator, 80) || "Admin",
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function adminRescheduleStop(input: JsonRecord) {
  const serviceDate = clean(input.service_date, 10);
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(serviceDate)
    ? new Date(serviceDate + "T00:00:00.000Z")
    : null;
  if (!parsedDate || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== serviceDate) {
    throw new ApiFailure("invalid_delivery_date");
  }
  return adminReleaseStop(input, serviceDate);
}

async function adminReassignStop(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  const driverId = uuid(input.driver_id);
  if (!stopId || !driverId) throw new ApiFailure("invalid_stop_or_driver");
  const result = await db.rpc("smart_delivery_admin_reassign_stop_v1", {
    p_stop_id: stopId,
    p_new_driver_id: driverId,
    p_operator_label: clean(input.operator, 80) || "Admin",
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function adminReorderStops(input: JsonRecord) {
  const runId = uuid(input.run_id);
  if (!runId) throw new ApiFailure("invalid_run");
  let stopIds: string[];
  try { stopIds = normalizeStopIds(input.stop_ids); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const result = await db.rpc("smart_delivery_reorder_stops_v1", {
    p_run_id: runId,
    p_stop_ids: stopIds,
    p_actor_label: clean(input.operator, 80) || "Admin",
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function adminFailStop(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const current = await db.from("ops_delivery_stops").select("id,status,order_id").eq("id", stopId).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) throw new ApiFailure("stop_not_found", 404);
  if (current.data.status === "failed") {
    return { stop_id: stopId, order_id: current.data.order_id, status: "failed", already_failed: true };
  }
  await ensureAdminStopDispatched(stopId);
  const result = await db.rpc("smart_delivery_admin_fail_stop_v1", {
    p_stop_id: stopId,
    p_operator_label: clean(input.operator, 80) || "Admin",
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function driverForAdminStop(stopId: string) {
  const stopResult = await db.from("ops_delivery_stops").select("id,run_id,status,order_id").eq("id", stopId).maybeSingle();
  if (stopResult.error) throw stopResult.error;
  if (!stopResult.data) throw new ApiFailure("stop_not_found", 404);
  const runResult = await db.from("ops_delivery_runs").select("driver_id").eq("id", stopResult.data.run_id).maybeSingle();
  if (runResult.error) throw runResult.error;
  const driverId = uuid(runResult.data?.driver_id);
  if (!driverId) throw new ApiFailure("route_driver_missing", 409);
  const driverResult = await db.from("delivery_drivers_v1").select("id,name,phone_e164,is_active").eq("id", driverId).maybeSingle();
  if (driverResult.error) throw driverResult.error;
  if (!driverResult.data?.is_active) throw new ApiFailure("driver_not_active", 409);
  return driverResult.data;
}

async function adminNextNotice(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  normalizeEta(input.eta_minutes);
  await ensureAdminStopDispatched(stopId);
  return await notifyNextStop(await driverForAdminStop(stopId), input);
}

async function adminSaveLocation(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  await ensureAdminStopDispatched(stopId);
  return await driverSaveLocation(await driverForAdminStop(stopId), input);
}

async function adminSelectSavedLocation(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  await ensureAdminStopDispatched(stopId);
  return await driverSelectSavedLocation(await driverForAdminStop(stopId), input);
}

async function adminUploadAddressPhoto(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  await ensureAdminStopDispatched(stopId);
  return await driverUploadAddressPhoto(await driverForAdminStop(stopId), input);
}

async function attachOrderWhatsappSource(orders: any[]) {
  if (!orders.length) return orders;
  const needsConversationLookup = [...new Set(orders
    .filter((order) => !uuid(order.whatsapp_account_id))
    .map((order) => uuid(order.conversation_id))
    .filter(Boolean))];
  const accountByConversation = new Map<string, string>();
  if (needsConversationLookup.length) {
    const conversationResult = await db.from("conversations")
      .select("id,whatsapp_account_id")
      .in("id", needsConversationLookup);
    if (conversationResult.error) throw conversationResult.error;
    for (const conversation of conversationResult.data || []) {
      accountByConversation.set(uuid(conversation.id), uuid(conversation.whatsapp_account_id));
    }
  }
  const accountIds = [...new Set(orders.map((order) =>
    uuid(order.whatsapp_account_id) || accountByConversation.get(uuid(order.conversation_id)) || "",
  ).filter(Boolean))];
  const accountResult = accountIds.length
    ? await db.from("whatsapp_accounts").select("id,display_name,slug,phone_e164").in("id", accountIds)
    : { data: [], error: null };
  if (accountResult.error) throw accountResult.error;
  const accounts = new Map((accountResult.data || []).map((account: any) => [uuid(account.id), account]));
  return orders.map((order) => {
    const accountId = uuid(order.whatsapp_account_id) || accountByConversation.get(uuid(order.conversation_id)) || "";
    const account: any = accounts.get(accountId) || {};
    return {
      ...order,
      conversation_id: uuid(order.conversation_id) || null,
      source_whatsapp_phone_e164: clean(account.phone_e164, 32) || null,
      source_whatsapp_channel: clean(account.display_name || account.slug || "", 120) || null,
    };
  });
}

async function adminDeliveryHistory(kind: string) {
  if (kind === "delivered") {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const result = await db.from("orders")
      .select("id,order_number,status,total,created_at,updated_at,delivered_at,phone_e164,delivery_address,customer_snapshot,checkout_snapshot,payment_method,source,conversation_id,whatsapp_account_id")
      .in("source", OP_SOURCES).eq("status", "delivered")
      .or(`delivered_at.gte.${since},and(delivered_at.is.null,updated_at.gte.${since})`)
      .order("delivered_at", { ascending: false, nullsFirst: false })
      .order("updated_at", { ascending: false }).limit(500);
    if (result.error) throw result.error;
    return { kind, orders: await attachOrderWhatsappSource(result.data || []), since };
  }
  if (kind !== "not_delivered") throw new ApiFailure("history_kind_invalid");
  const cases = await db.from("order_delivery_return_cases")
    .select("id,order_id,attempt_number,status,failed_at,returned_at,closed_at,reason_label,note,reschedule_date")
    .order("failed_at", { ascending: false }).limit(500);
  if (cases.error) throw cases.error;
  const orders = await attachOrderWhatsappSource(await ordersByIds((cases.data || []).map((row: any) => row.order_id)));
  const orderById = new Map(orders.map((order: any) => [order.id, order]));
  return {
    kind,
    orders: (cases.data || []).map((entry: any) => ({
      ...(orderById.get(entry.order_id) || {}),
      delivery_failure_case: entry,
    })).filter((order: any) => order.id),
  };
}

async function ensureAdminStopDispatched(stopId: string) {
  const stopResult = await db.from("ops_delivery_stops")
    .select("id,status,run_id,order_id").eq("id", stopId).maybeSingle();
  if (stopResult.error) throw stopResult.error;
  const stop = stopResult.data;
  if (!stop) throw new ApiFailure("stop_not_found", 404);
  if (!["planned", "out_for_delivery"].includes(stop.status)) throw new ApiFailure("stop_not_out_for_delivery", 409);
  const runResult = await db.from("ops_delivery_runs")
    .select("id,status,service_date").eq("id", stop.run_id).maybeSingle();
  if (runResult.error) throw runResult.error;
  const run = runResult.data;
  if (!run) throw new ApiFailure("run_not_found", 404);
  if (run.service_date !== serviceDateInCuiaba()) throw new ApiFailure("delivery_not_due", 409);
  const nextResult = await db.from("ops_delivery_stops")
    .select("id")
    .eq("run_id", run.id)
    .in("status", ["planned", "out_for_delivery"])
    .order("sequence", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (nextResult.error) throw nextResult.error;
  if (nextResult.data?.id !== stopId) throw new ApiFailure("stop_is_not_next", 409);
  if (stop.status === "out_for_delivery" && run.status === "dispatched") return stop;
  if (run.status === "planned") {
    const dispatched = await db.rpc("smart_delivery_admin_dispatch_run_v1", {
      p_run_id: run.id,
      p_operator_label: "Admin",
    });
    if (dispatched.error) throw new ApiFailure(jsonError(dispatched.error), 409);
  } else if (run.status === "dispatched") {
    const started = await db.rpc("ops4_start_dispatch_v1", {
      p_order_id: stop.order_id,
      p_operator_label: "Admin",
      p_idempotency_key: "dispatch-v4:" + stop.order_id,
    });
    if (started.error) throw new ApiFailure(jsonError(started.error), 409);
    const synced = await db.rpc("ops_sync_delivery_stop_v1", {
      p_order_id: stop.order_id,
      p_order_status: "out_for_delivery",
    });
    if (synced.error) throw new ApiFailure(jsonError(synced.error), 409);
  } else {
    throw new ApiFailure("run_not_dispatched", 409);
  }
  const refreshed = await db.from("ops_delivery_stops")
    .select("id,status,run_id,order_id").eq("id", stopId).maybeSingle();
  if (refreshed.error) throw refreshed.error;
  if (refreshed.data?.status !== "out_for_delivery") throw new ApiFailure("stop_not_out_for_delivery", 409);
  return refreshed.data;
}

// Detalhes ao vivo do pedido de cada alerta de entrega (cliente, endereço, produtos, prazo). Funciona também para alertas antigos.
async function alertOrderDetails(ids: string[]) {
  const out = new Map<string, JsonRecord>();
  if (!ids.length) return out;
  try {
    const orders: any[] = await ordersByIds(ids);
    const stamps = await db.from("orders").select("id,delivered_at,status").in("id", ids);
    if (stamps.error) throw stamps.error;
    const stampById = new Map((stamps.data || []).map((row: any) => [String(row.id), row]));
    const addressIds = [...new Set(orders.map((order) => uuid(order.delivery_customer_address_id)).filter(Boolean))];
    const customerIds = [...new Set(orders.map((order) => uuid(order.customer_id)).filter(Boolean))];
    const [coords, history] = await Promise.all([
      addressIds.length ? db.from("customer_addresses").select("id,latitude,longitude").in("id", addressIds) : Promise.resolve({ data: [], error: null } as any),
      customerIds.length ? db.from("orders").select("customer_id,status").in("customer_id", customerIds).limit(2000) : Promise.resolve({ data: [], error: null } as any),
    ]);
    const pointById = new Map((coords.data || []).map((row: any) => [String(row.id), row]));
    const counts = customerOrderCounts(history.error ? [] : history.data || []);
    for (const order of orders) {
      const stamp: any = stampById.get(String(order.id)) || {};
      const address = asObject(order.delivery_address);
      const street = clean(address.street || address.address_line, 160);
      const main = [street, clean(address.number, 20)].filter(Boolean).join(", ") || clean(address.raw_text || address.formatted_address, 200) || "";
      const sub = [clean(address.complement, 100), clean(address.neighborhood || address.district, 100), [clean(address.city, 80), clean(address.state, 4)].filter(Boolean).join(" - ")].filter(Boolean).join(" · ");
      const point: any = pointById.get(String(order.delivery_customer_address_id)) || null;
      const phoneRaw = clean(order.phone_e164 || address.phone, 32);
      const call = phoneForCall(phoneRaw);
      const plannedDay = deliveryDateForOrder(order) || "";
      const deliveredDay = stamp.delivered_at ? cuiabaDay(String(stamp.delivered_at)) : "";
      const items = (order.items || []).slice(0, 60).map((item: JsonRecord) => ({ name: clean(item.name, 120), quantity: Number(item.quantity || 0) }));
      const status = String(stamp.status || order.status || "");
      out.set(String(order.id), {
        customer_name: deskCustomerName(order),
        phone_display: phoneDisplay(phoneRaw),
        phone_call: call,
        whatsapp_url: call ? "https://wa.me/" + call.replace(/\D/g, "") : "",
        address: { main, sub },
        maps_url: point ? mapsUrl(point.latitude, point.longitude) : "",
        items,
        item_count: (order.items || []).length,
        delivery_date_label: dateLabelBr(plannedDay),
        delivered_at: stamp.delivered_at || null,
        punctuality: punctuality(plannedDay, deliveredDay),
        customer_orders: counts.get(String(order.customer_id)) || 0,
        status,
        status_label: DESK_STATUS_LABELS[status] || status,
      });
    }
  } catch (error) {
    console.error("alert_order_details", jsonError(error));
  }
  return out;
}

// Cria (uma única vez) os alertas de tarefas definidos em admin-tasks-v1.mjs. O id vem da chave da tarefa, então nunca duplica.
let adminTasksSyncedAt = 0;
async function adminTaskId(key: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("admin-task:" + key)));
  const hex = Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
async function syncAdminTasks() {
  if (Date.now() - adminTasksSyncedAt < 5 * 60 * 1000) return;
  adminTasksSyncedAt = Date.now();
  try {
    const rows = [];
    for (const task of ADMIN_TASKS) {
      rows.push({
        id: await adminTaskId(task.key), kind: "task", severity: "warning", title: task.title.slice(0, 160), body: task.why.slice(0, 600),
        payload: { task_key: task.key, priority: task.priority, steps: task.steps, copy: task.copy || null, links: task.links || [] },
      });
    }
    // Produtos ativos que ainda não existem no Bling travam o envio de pedidos. Um aviso por semana enquanto houver.
    const unlinked = await db.from("products").select("name,sku,gtin,sync_status,updated_at")
      .eq("is_active", true).is("bling_product_id", null).order("name").limit(60);
    if (!unlinked.error) {
      const stale = (unlinked.data || []).filter((row: any) => !(row.sync_status === "pending_bling" && Date.now() - Date.parse(row.updated_at || "") < 24 * 3600 * 1000));
      if (stale.length) {
        const week = new Date(Date.now() - 4 * 3600 * 1000);
        const yearStart = Date.UTC(week.getUTCFullYear(), 0, 1);
        const weekKey = week.getUTCFullYear() + "-W" + Math.floor((week.getTime() - yearStart) / (7 * 86400000));
        const noGtin = stale.filter((row: any) => String(row.gtin || "").replace(/\D/g, "").length < 8);
        rows.push({
          id: await adminTaskId("bling_unlinked_products:" + weekKey), kind: "task", severity: "warning",
          title: stale.length + " produto(s) ativo(s) ainda não estão no Bling",
          body: "Pedido com produto que não existe no Bling não consegue ser enviado ao Bling nem gerar nota. Produtos: " + stale.slice(0, 6).map((row: any) => row.name).join("; ") + (stale.length > 6 ? " e mais " + (stale.length - 6) : "") + ".",
          payload: { task_key: "bling_unlinked_products", priority: 1, steps: [
            "Produto sem código de barras válido (GTIN) não é cadastrado no Bling: abra o produto no Admin e preencha o código de barras." + (noGtin.length ? " Sem código de barras agora: " + noGtin.slice(0, 5).map((row: any) => row.name).join("; ") + "." : ""),
            "Os demais entram sozinhos na fila do Bling (roda a cada 2 minutos). Se continuarem aqui na semana que vem, peça ao Claude para revisar a fila.",
            "Em um pedido já separado, use o botão \"Reenviar ao Bling\" depois que o produto estiver cadastrado.",
          ], copy: null, links: [] },
        });
      }
    }
    const saved = await db.from("site_alerts_v1").upsert(rows, { onConflict: "id", ignoreDuplicates: true });
    if (saved.error) throw saved.error;
  } catch (error) {
    adminTasksSyncedAt = 0;
    console.error("admin_tasks_sync", jsonError(error));
  }
}

// Seção "Alertas" do Admin: lista os avisos (mais novos primeiro) e marca como lidos.
async function adminAlerts(input: JsonRecord) {
  const kind = clean(input.kind, 60);
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 100);
  await syncAdminTasks();
  let query = db.from("site_alerts_v1").select("id,kind,severity,title,body,order_id,payload,created_at,read_at").order("created_at", { ascending: false }).limit(limit);
  if (kind) query = query.eq("kind", kind);
  const [list, unread] = await Promise.all([
    query,
    db.from("site_alerts_v1").select("id", { count: "exact", head: true }).is("read_at", null),
  ]);
  if (list.error) throw list.error;
  if (unread.error) throw unread.error;
  const rows: any[] = list.data || [];
  const details = input.details === "0" || limit <= 1
    ? new Map<string, JsonRecord>()
    : await alertOrderDetails([...new Set(rows.filter((row) => row.kind === "delivery_completed").map((row) => uuid(row.order_id)).filter(Boolean))] as string[]);
  return { alerts: rows.map((row) => ({ ...row, details: details.get(String(row.order_id)) || null })), unread: unread.count || 0 };
}

async function adminAlertsRead(input: JsonRecord) {
  const ids = (Array.isArray(input.ids) ? input.ids : []).map((value: unknown) => uuid(value)).filter(Boolean).slice(0, 200);
  const now = new Date().toISOString();
  // "Marcar tudo como lido" não conclui tarefas: elas só saem quando a própria tarefa é marcada como feita.
  const update = db.from("site_alerts_v1").update({ read_at: now }).is("read_at", null);
  const result = ids.length ? await update.in("id", ids) : await update.neq("kind", "task");
  if (result.error) throw result.error;
  return { marked: true };
}

async function adminCompleteStop(input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const initialStop = await db.from("ops_delivery_stops")
    .select("id,status,run_id,order_id")
    .eq("id", stopId).maybeSingle();
  if (initialStop.error) throw initialStop.error;
  if (!initialStop.data) throw new ApiFailure("stop_not_found", 404);
  if (initialStop.data.status === "delivered") return { stop_id: stopId, order_id: initialStop.data.order_id, status: "delivered", already_delivered: true };
  const orders = await ordersByIds([initialStop.data.order_id]);
  const order: any = orders[0];
  if (!order) throw new ApiFailure("order_not_found", 404);
  const prepaid = order.delivery_paid_ahead === true;
  const method = prepaid ? clean(order.delivery_paid_ahead_method, 30).toLowerCase() : clean(input.method, 30).toLowerCase();
  if (!prepaid && !["pix", "cash", "credit_card", "food_card", "meal_card", "other"].includes(method)) {
    throw new ApiFailure("payment_method_required", 400);
  }
  const stop = await ensureAdminStopDispatched(stopId);
  const runResult = await db.from("ops_delivery_runs").select("id,status").eq("id", stop.run_id).maybeSingle();
  if (runResult.error) throw runResult.error;
  if (runResult.data?.status !== "dispatched") throw new ApiFailure("stop_not_out_for_delivery", 409);
  const result = await db.rpc("smart_delivery_complete_stop_v1", {
    p_stop_id: stopId,
    p_method: method,
    p_amount_cents: order.total_cents,
    p_operator_label: clean(input.operator, 80) || "Admin",
    p_idempotency_key: "driver-delivery-v1:" + stop.order_id,
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  alertStoreDeliveredInBackground(stopId, order, method, clean(input.operator, 80) || "Admin");
  return result.data || {};
}

async function markPrepaid(input: JsonRecord) {
  const orderId = uuid(input.order_id);
  const method = clean(input.method, 30).toLowerCase();
  if (!orderId || !["pix", "credit_card"].includes(method)) throw new ApiFailure("invalid_prepaid_payment");
  const result = await db.rpc("ops3_mark_delivery_prepaid_v1", {
    p_order_id: orderId,
    p_method: method,
    p_reference: clean(input.reference, 120) || null,
    p_operator_label: clean(input.operator, 80) || "Operação",
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function adminTeam() {
  const drivers = await db.from("delivery_drivers_v1")
    .select("id,name,phone_e164,is_active")
    .order("is_active", { ascending: false }).order("name", { ascending: true });
  if (drivers.error) throw drivers.error;
  const ids = (drivers.data || []).map((row: any) => row.id);
  const access = ids.length
    ? await db.from("delivery_driver_access_v1")
      .select("driver_id,issued_at,expires_at,last_used_at")
      .in("driver_id", ids).is("revoked_at", null)
      .order("issued_at", { ascending: false })
    : { data: [], error: null } as any;
  if (access.error) throw access.error;
  const now = Date.now();
  const current = new Map<string, JsonRecord>();
  for (const row of access.data || []) {
    if (!current.has(row.driver_id) && Date.parse(row.expires_at) > now) current.set(row.driver_id, row);
  }
  return {
    drivers: (drivers.data || []).map((row: any) => ({
      id: row.id,
      name: row.name,
      phone_e164: row.phone_e164 || null,
      is_active: row.is_active === true,
      access: current.get(row.id) || null,
    })),
  };
}

async function issueDriverAccess(input: JsonRecord) {
  const driverId = uuid(input.driver_id);
  if (!driverId) throw new ApiFailure("invalid_driver");
  const driverResult = await db.from("delivery_drivers_v1")
    .select("id,name,is_active,phone_e164")
    .eq("id", driverId).eq("is_active", true).maybeSingle();
  if (driverResult.error) throw driverResult.error;
  if (!driverResult.data) throw new ApiFailure("driver_not_active", 409);
  try { normalizeDriverPhone(driverResult.data.phone_e164, true); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const token = makeAccessToken();
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const revoked = await db.from("delivery_driver_access_v1")
    .update({ revoked_at: now.toISOString() }).eq("driver_id", driverId).is("revoked_at", null);
  if (revoked.error) throw revoked.error;
  const created = await db.from("delivery_driver_access_v1").insert({
    driver_id: driverId,
    token_hash: tokenHash,
    issued_at: now.toISOString(),
    expires_at: expiresAt,
    created_by: "admin_code",
  }).select("id").single();
  if (created.error) throw created.error;
  return { token, driver_name: driverResult.data.name, expires_at: expiresAt };
}

async function revokeDriverAccess(input: JsonRecord) {
  const driverId = uuid(input.driver_id);
  if (!driverId) throw new ApiFailure("invalid_driver");
  const result = await db.from("delivery_driver_access_v1")
    .update({ revoked_at: new Date().toISOString() })
    .eq("driver_id", driverId).is("revoked_at", null).select("id");
  if (result.error) throw result.error;
  return { revoked_count: result.data?.length || 0 };
}

async function routeForDriver(driverId: string) {
  const data = await deliveryRuns();
  const runs = (Array.isArray(data.runs) ? data.runs : [])
    .filter((run: any) => run.driver_id === driverId && ["planned", "dispatched"].includes(run.status));
  const stopIds = runs.flatMap((run: any) => (run.stops || []).map((stop: any) => uuid(stop.stop_id || stop.id)).filter(Boolean));
  const stopsQuery = stopIds.length
    ? await db.from("ops_delivery_stops").select("id,status,sequence,run_id,order_id,customer_address_id,location_evidence_id,loaded_at,custody_confirmed_at,destination_latitude,destination_longitude,destination_confidence,proof_metadata").in("id", stopIds)
    : { data: [], error: null } as any;
  if (stopsQuery.error) throw stopsQuery.error;
  const byId = new Map((stopsQuery.data || []).map((stop: any) => [stop.id, stop]));
  return { ...data, runs: runs.map((run: any) => ({
    ...run,
    stops: (run.stops || []).map((stop: any) => ({ ...stop, ...(byId.get(stop.stop_id || stop.id) || {}), id: stop.stop_id || stop.id })),
  })) };
}

async function driverReorder(driver: JsonRecord, input: JsonRecord) {
  const runId = uuid(input.run_id);
  const route = await routeForDriver(driver.id);
  const run = route.runs.find((row: any) => row.id === runId);
  if (!run) throw new ApiFailure("driver_run_not_found", 404);
  let ids: string[];
  try { ids = normalizeStopIds(input.stop_ids); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const result = await db.rpc("smart_delivery_reorder_stops_v1", {
    p_run_id: runId,
    p_stop_ids: ids,
    p_actor_label: clean(driver.name, 80),
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function driverComplete(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const { stop, order } = await activeDriverStop(driver, stopId);
  const paidAhead = order.delivery_paid_ahead === true;
  const method = paidAhead ? order.delivery_paid_ahead_method : clean(input.method, 30).toLowerCase();
  if (!paidAhead && !["pix", "cash", "credit_card", "food_card", "meal_card", "other"].includes(method)) {
    throw new ApiFailure("payment_method_required", 400);
  }
  const result = await db.rpc("smart_delivery_complete_stop_v1", {
    p_stop_id: stopId,
    p_method: method,
    p_amount_cents: order.total_cents,
    p_operator_label: clean(driver.name, 80),
    p_idempotency_key: "driver-delivery-v1:" + stop.order_id,
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  try {
    await mergeStopProof(stopId, {
      delivered_by: clean(driver.name, 80),
      delivered_at: new Date().toISOString(),
      receiver_name: clean(input.receiver_name, 80) || null,
    });
  } catch (error) {
    console.error("delivery_proof_metadata", jsonError(error));
  }
  alertStoreDeliveredInBackground(stopId, order, method, clean(driver.name, 80));
  return result.data || {};
}

// Entrega concluída: o aviso vai para a seção "Alertas" do Admin (site_alerts_v1), não mais para o WhatsApp da loja.
// A linha em delivery_store_alerts_v1 continua valendo como trava: uma entrega gera um único alerta.
async function alertStoreDelivered(stopId: string, order: JsonRecord, method: string, operator = "") {
  try {
    const claim = await db.from("delivery_store_alerts_v1").insert({ stop_id: stopId, order_id: uuid(order.id) || null }).select("stop_id").maybeSingle();
    if (claim.error) {
      if (String(claim.error.code || "") !== "23505") console.error("store_alert_claim", jsonError(claim.error));
      return;
    }
    const customer: any = order.customer_snapshot || {};
    const code = clean(order.order_number || order.public_code || order.id, 30);
    const name = clean(customer.display_name || customer.name || customer.full_name || "Cliente", 80);
    const payment = paymentLabel(method || order.payment_method, order.delivery_paid_ahead === true);
    const saved = await db.from("site_alerts_v1").insert({
      kind: "delivery_completed",
      severity: "info",
      title: "Pedido " + code + " entregue",
      body: [name, formatMoney(order.total), payment].filter(Boolean).join(" · "),
      order_id: uuid(order.id) || null,
      payload: { order_code: code, customer_name: name, total: Number(order.total || 0), payment_label: payment, stop_id: stopId, delivered_by: clean(operator, 80) || null },
    });
    if (saved.error) throw saved.error;
    await db.from("delivery_store_alerts_v1").update({ status: "accepted", updated_at: new Date().toISOString() }).eq("stop_id", stopId);
  } catch (error) {
    console.error("store_alert_failed", jsonError(error));
    try { await db.from("delivery_store_alerts_v1").update({ status: "failed", last_error: clean((error as any)?.code || (error as any)?.message, 120), updated_at: new Date().toISOString() }).eq("stop_id", stopId); } catch (_) {}
  }
}
function alertStoreDeliveredInBackground(stopId: string, order: JsonRecord, method: string, operator = "") {
  const task = alertStoreDelivered(stopId, order, method, operator);
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(task); else void task;
}

async function noteAddressId(driver: JsonRecord, stopId: string) {
  const { stop, order } = await activeDriverStop(driver, stopId);
  const addressId = uuid(stop.customer_address_id || order.delivery_customer_address_id);
  if (!addressId) throw new ApiFailure("save_location_before_photo", 409);
  return { stop, order, addressId };
}

async function pruneAddressNotes(addressId: string) {
  const rows = await db.from("customer_address_notes_v1").select("id,kind,storage_path,created_at").eq("customer_address_id", addressId);
  if (rows.error) { console.error("address_notes_prune", jsonError(rows.error)); return; }
  const drop = notesToPrune(rows.data || []);
  if (!drop.length) return;
  const paths = drop.map((row: any) => row.storage_path).filter(Boolean);
  await db.from("customer_address_notes_v1").delete().in("id", drop.map((row: any) => row.id));
  if (paths.length) await db.storage.from("delivery-proof-v1").remove(paths);
}

async function driverNoteSave(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  let text: string;
  try { text = validateNoteText(input.text); } catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const { stop, order, addressId } = await noteAddressId(driver, stopId);
  const saved = await db.from("customer_address_notes_v1").insert({
    customer_address_id: addressId, stop_id: stopId, order_id: order.id, driver_id: driver.id, kind: "text", text_body: text,
  }).select("id").single();
  if (saved.error) throw saved.error;
  await pruneAddressNotes(addressId);
  return { note_id: saved.data.id };
}

async function driverNoteAudio(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const audio: any = input.audio;
  if (!audio || typeof audio.arrayBuffer !== "function") throw new ApiFailure("note_audio_required", 400);
  let info;
  try { info = validateNoteAudio(audio, input.duration_seconds); } catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const { order, addressId } = await noteAddressId(driver, stopId);
  const objectPath = `address-notes/${addressId}/${crypto.randomUUID()}.${info.extension}`;
  const upload = await db.storage.from("delivery-proof-v1").upload(objectPath, new Uint8Array(await audio.arrayBuffer()), {
    contentType: info.contentType, cacheControl: "31536000", upsert: false,
  });
  if (upload.error) throw new ApiFailure("note_audio_upload_failed", 502);
  const saved = await db.from("customer_address_notes_v1").insert({
    customer_address_id: addressId, stop_id: stopId, order_id: order.id, driver_id: driver.id, kind: "audio",
    storage_path: objectPath, content_type: info.contentType, size_bytes: info.sizeBytes, duration_seconds: info.durationSeconds,
  }).select("id").single();
  if (saved.error) {
    await db.storage.from("delivery-proof-v1").remove([objectPath]);
    throw new ApiFailure("note_audio_save_failed", 500);
  }
  await pruneAddressNotes(addressId);
  return { note_id: saved.data.id, keep: AUDIO_KEEP_PER_ADDRESS };
}

async function driverNoteDelete(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id), noteId = uuid(input.note_id);
  if (!stopId || !noteId) throw new ApiFailure("invalid_note");
  const { addressId } = await noteAddressId(driver, stopId);
  const note = await db.from("customer_address_notes_v1").select("id,storage_path").eq("id", noteId).eq("customer_address_id", addressId).maybeSingle();
  if (note.error) throw note.error;
  if (!note.data) throw new ApiFailure("note_not_found", 404);
  const removed = await db.from("customer_address_notes_v1").delete().eq("id", noteId);
  if (removed.error) throw removed.error;
  if (note.data.storage_path) await db.storage.from("delivery-proof-v1").remove([note.data.storage_path]);
  return { removed: true };
}

async function mergeStopProof(stopId: string, patch: JsonRecord) {
  const current = await db.from("ops_delivery_stops").select("proof_metadata").eq("id", stopId).maybeSingle();
  if (current.error) throw current.error;
  const previous = asObject(current.data?.proof_metadata);
  const next: JsonRecord = { ...previous, ...patch };
  if (Array.isArray(patch.photos)) next.photos = [...(Array.isArray(previous.photos) ? previous.photos : []), ...patch.photos].slice(-5);
  const saved = await db.from("ops_delivery_stops").update({ proof_metadata: next, updated_at: new Date().toISOString() }).eq("id", stopId);
  if (saved.error) throw saved.error;
  return next;
}

async function driverStartRun(driver: JsonRecord, input: JsonRecord) {
  const runId = uuid(input.run_id);
  if (!runId) throw new ApiFailure("invalid_run");
  const route = await routeForDriver(driver.id);
  const run = route.runs.find((row: any) => row.id === runId);
  if (!run) throw new ApiFailure("driver_run_not_found", 404);
  if (run.status === "dispatched") return { run_id: runId, status: "dispatched", already_dispatched: true };
  const result = await db.rpc("smart_delivery_admin_dispatch_run_v1", {
    p_run_id: runId,
    p_operator_label: clean(driver.name, 80),
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

const DRIVER_FAILURE_REASONS: Record<string, string> = {
  customer_absent: "Cliente ausente",
  address_not_found: "Endereço não encontrado",
  reschedule: "Cliente pediu outro dia",
  payment_failed: "Sem pagamento",
  customer_refused: "Cliente recusou",
  vehicle_route: "Problema no veículo ou na rota",
  other: "Outro motivo",
};

async function driverFail(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const reasonCode = clean(input.reason_code, 40);
  const reasonLabel = DRIVER_FAILURE_REASONS[reasonCode];
  if (!reasonLabel) throw new ApiFailure("failure_reason_required", 400);
  const note = clean(input.note, 300) || null;
  if (reasonCode === "other" && !note) throw new ApiFailure("failure_note_required", 400);
  await activeDriverStop(driver, stopId);
  const rescheduleDays = Math.trunc(Number(input.reschedule_days || 0));
  if (rescheduleDays !== 0 && (rescheduleDays < 1 || rescheduleDays > 5)) throw new ApiFailure("invalid_reschedule_days", 400);
  const rescheduleDate = rescheduleDays ? addDeliveryDays(serviceDateInCuiaba(), rescheduleDays) : null;
  const result = await db.rpc("smart_delivery_admin_fail_stop_v1", {
    p_stop_id: stopId,
    p_operator_label: clean(driver.name, 80),
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  const caseId = uuid(result.data?.case_id);
  const label = note ? `${reasonLabel}: ${note}` : reasonLabel;
  if (caseId) {
    const updated = await db.from("order_delivery_return_cases")
      .update({ reason_code: reasonCode, reason_label: reasonLabel, note,
        ...(rescheduleDate ? { reschedule_date: rescheduleDate, reschedule_requested_at: new Date().toISOString() } : {}) })
      .eq("id", caseId);
    if (updated.error) console.error("delivery_failure_reason", jsonError(updated.error));
  }
  const stopUpdate = await db.from("ops_delivery_stops")
    .update({ failure_reason: label.slice(0, 300), updated_at: new Date().toISOString() })
    .eq("id", stopId);
  if (stopUpdate.error) console.error("delivery_failure_reason_stop", jsonError(stopUpdate.error));
  return { ...(result.data || {}), reason_code: reasonCode, reason_label: reasonLabel, reschedule_date: rescheduleDate };
}

// N dias de entrega a partir de hoje (Cuiabá), sem domingos.
function addDeliveryDays(fromDate: string, days: number): string {
  const date = new Date(fromDate + "T12:00:00.000Z");
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0) left -= 1;
  }
  return date.toISOString().slice(0, 10);
}

const DRIVER_PAYMENT_METHODS = ["pix", "cash", "credit_card", "food_card", "meal_card"];

async function driverSetPayment(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const method = clean(input.method, 30).toLowerCase();
  if (!DRIVER_PAYMENT_METHODS.includes(method)) throw new ApiFailure("payment_method_required", 400);
  const { order } = await activeDriverStop(driver, stopId);
  if (order.delivery_paid_ahead === true) throw new ApiFailure("payment_already_paid_ahead", 409);
  const saved = await db.from("orders").update({ payment_method: method, updated_at: new Date().toISOString() }).eq("id", order.id);
  if (saved.error) throw saved.error;
  return { payment_method: method, payment_display: paymentLabel(method, false) };
}

async function driverRemoveAddressPhoto(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const { stop, order } = await activeDriverStop(driver, stopId);
  const addressId = uuid(stop.customer_address_id || order.delivery_customer_address_id);
  if (!addressId) throw new ApiFailure("save_location_before_photo", 409);
  const rows = await db.from("customer_address_reference_photos_v1").select("id,storage_path").eq("customer_address_id", addressId);
  if (rows.error) throw rows.error;
  const paths = (rows.data || []).map((row: any) => row.storage_path).filter(Boolean);
  const deleted = await db.from("customer_address_reference_photos_v1").delete().eq("customer_address_id", addressId);
  if (deleted.error) throw deleted.error;
  if (paths.length) {
    const removed = await db.storage.from("delivery-proof-v1").remove(paths);
    if (removed.error) console.error("delivery_address_photo_remove", jsonError(removed.error));
  }
  return { removed: paths.length };
}

async function driverUploadProofPhoto(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const { stop } = await activeDriverStop(driver, stopId);
  const photo = input.photo;
  if (!photo || typeof photo.arrayBuffer !== "function") throw new ApiFailure("address_photo_required");
  let photoInfo;
  try { photoInfo = validateAddressPhoto(photo); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const objectPath = `delivery-proofs/${stop.order_id}/${stopId}/${crypto.randomUUID()}.${photoInfo.extension}`;
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const upload = await db.storage.from("delivery-proof-v1").upload(objectPath, bytes, {
    contentType: photoInfo.contentType,
    cacheControl: "31536000",
    upsert: false,
  });
  if (upload.error) throw new ApiFailure("address_photo_upload_failed", 502);
  try {
    await mergeStopProof(stopId, {
      photos: [{ storage_path: objectPath, size_bytes: photoInfo.sizeBytes, captured_at: new Date().toISOString(), driver_id: driver.id }],
    });
  } catch (error) {
    console.error("delivery_proof_photo_metadata", jsonError(error));
    throw new ApiFailure("address_photo_save_failed", 500);
  }
  return { ok: true, photo: { storage_path: objectPath, size_bytes: photoInfo.sizeBytes } };
}

// The driver may serve the open stops of a dispatched route in any order:
// customers are often absent or ask for a later visit, so the route order is
// a suggestion and not a lock.
async function activeDriverStop(driver: JsonRecord, stopId: string) {
  const route = await routeForDriver(driver.id);
  const run = route.runs.find((row: any) => row.status === "dispatched" && (row.stops || []).some((stop: any) => stop.id === stopId));
  if (!run) throw new ApiFailure("driver_stop_not_found", 404);
  const stop = (run.stops || []).find((row: any) => row.id === stopId);
  if (!stop || stop.status !== "out_for_delivery") throw new ApiFailure("stop_not_out_for_delivery", 409);
  const orders = await ordersByIds([stop.order_id]);
  const order: any = orders[0];
  if (!order) throw new ApiFailure("order_not_found", 404);
  return { run, stop, order };
}

async function driverSaveLocation(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  let location;
  try { location = normalizeDriverLocationInput(input); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }
  await activeDriverStop(driver, stopId);
  const result = await db.rpc("smart_delivery_driver_save_location_v1", {
    p_stop_id: stopId,
    p_driver_id: driver.id,
    p_latitude: location.latitude,
    p_longitude: location.longitude,
    p_accuracy_m: location.accuracy_m,
    p_mode: location.mode,
    p_label: location.label || null,
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function driverSelectSavedLocation(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  const evidenceId = uuid(input.location_evidence_id);
  if (!stopId || !evidenceId) throw new ApiFailure("invalid_saved_location");
  await activeDriverStop(driver, stopId);
  const result = await db.rpc("smart_delivery_driver_select_location_v1", {
    p_stop_id: stopId,
    p_driver_id: driver.id,
    p_location_evidence_id: evidenceId,
  });
  if (result.error) throw new ApiFailure(jsonError(result.error), 409);
  return result.data || {};
}

async function driverUploadAddressPhoto(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const { stop, order } = await activeDriverStop(driver, stopId);
  const photo = input.photo;
  if (!photo || typeof photo.arrayBuffer !== "function") throw new ApiFailure("address_photo_required");
  let photoInfo;
  try { photoInfo = validateAddressPhoto(photo); }
  catch (error) { throw new ApiFailure(jsonError(error), 400); }

  const addressId = uuid(stop.customer_address_id || order.delivery_customer_address_id);
  if (!addressId) throw new ApiFailure("save_location_before_photo", 409);
  const address = await db.from("customer_addresses")
    .select("id")
    .eq("id", addressId)
    .eq("customer_id", order.customer_id)
    .eq("is_active", true)
    .maybeSingle();
  if (address.error) throw address.error;
  if (!address.data) throw new ApiFailure("customer_address_mismatch", 409);

  const objectPath = `customer-addresses/${addressId}/${stopId}/${crypto.randomUUID()}.${photoInfo.extension}`;
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const upload = await db.storage.from("delivery-proof-v1").upload(objectPath, bytes, {
    contentType: photoInfo.contentType,
    cacheControl: "31536000",
    upsert: false,
  });
  if (upload.error) throw new ApiFailure("address_photo_upload_failed", 502);

  const saved = await db.from("customer_address_reference_photos_v1").insert({
    customer_address_id: addressId,
    stop_id: stopId,
    order_id: order.id,
    driver_id: driver.id,
    storage_path: objectPath,
    content_type: photoInfo.contentType,
    size_bytes: photoInfo.sizeBytes,
  }).select("id,captured_at").single();
  if (saved.error) {
    const removed = await db.storage.from("delivery-proof-v1").remove([objectPath]);
    if (removed.error) console.error("delivery_address_photo_orphan", jsonError(removed.error));
    throw new ApiFailure("address_photo_save_failed", 500);
  }
  return { ok: true, photo: { id: saved.data.id, captured_at: saved.data.captured_at } };
}

async function activeWhatsappAccount(order: JsonRecord): Promise<{ account: JsonRecord; channel: Channel }> {
  const select = "id,phone_e164,phone_number_id,waba_id,is_active,slug";
  const loadAccount = async (id: string) => {
    const result = await db.from("whatsapp_accounts").select(select).eq("id", id).maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) return null;
    if (!result.data.is_active) throw new ApiFailure("whatsapp_account_inactive", 409);
    const channel = channelForWhatsappAccount(result.data) as Channel | null;
    if (!channel) throw new ApiFailure("whatsapp_account_channel_unknown", 409);
    return { account: result.data, channel };
  };

  const orderAccountId = uuid(order.whatsapp_account_id);
  if (orderAccountId) {
    const account = await loadAccount(orderAccountId);
    if (account) return account;
  }
  const conversationId = uuid(order.conversation_id);
  if (conversationId) {
    const conversation = await db.from("conversations").select("whatsapp_account_id").eq("id", conversationId).maybeSingle();
    if (conversation.error) throw conversation.error;
    const conversationAccountId = uuid(conversation.data?.whatsapp_account_id);
    if (conversationAccountId) {
      const account = await loadAccount(conversationAccountId);
      if (account) return account;
    }
  }
  const fallback = await db.from("whatsapp_accounts").select(select)
    .eq("slug", "dona-antonia-0975").eq("is_active", true).maybeSingle();
  if (fallback.error) throw fallback.error;
  if (fallback.data) {
    const channel = channelForWhatsappAccount(fallback.data) as Channel | null;
    if (channel) return { account: fallback.data, channel };
  }
  throw new ApiFailure("whatsapp_account_missing", 409);
}

// Qual número avisa o cliente: o que recebeu mensagem dele mais recentemente (1018 ou 0975).
// Sem conversa, vale o número do pedido.
async function noticeWhatsappAccount(order: JsonRecord): Promise<{ account: JsonRecord; channel: Channel; conversation_id: string | null }> {
  try {
    const filters: string[] = [];
    const customerId = uuid(order.customer_id);
    if (customerId) filters.push("customer_id.eq." + customerId);
    const phone = clean(order.phone_e164, 32);
    if (/^\+?\d{10,15}$/.test(phone)) filters.push("wa_contact_e164.eq." + (phone.startsWith("+") ? phone : "+" + phone));
    if (filters.length) {
      const recent = await db.from("conversations").select("id,whatsapp_account_id,last_inbound_at")
        .or(filters.join(",")).not("last_inbound_at", "is", null).order("last_inbound_at", { ascending: false }).limit(5);
      if (recent.error) throw recent.error;
      for (const row of recent.data || []) {
        const accountId = uuid(row.whatsapp_account_id);
        if (!accountId) continue;
        const account = await db.from("whatsapp_accounts").select("id,phone_e164,phone_number_id,waba_id,is_active,slug").eq("id", accountId).maybeSingle();
        if (account.error || !account.data?.is_active) continue;
        const channel = channelForWhatsappAccount(account.data) as Channel | null;
        if (channel) return { account: account.data, channel, conversation_id: uuid(row.id) };
      }
    }
  } catch (error) {
    console.error("notice_account_recent", jsonError(error));
  }
  const fallback = await activeWhatsappAccount(order);
  return { ...fallback, conversation_id: uuid(order.conversation_id) || null };
}

// Previsão de chegada pelo trajeto, a partir da posição do entregador até o localizador do cliente.
async function driverEta(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  const latitude = Number(input.latitude), longitude = Number(input.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new ApiFailure("invalid_position", 400);
  const { order } = await activeDriverStop(driver, stopId);
  const stopRow = await db.from("ops_delivery_stops").select("destination_latitude,destination_longitude,destination_confidence").eq("id", stopId).maybeSingle();
  if (stopRow.error) throw stopRow.error;
  const to = { latitude: Number(stopRow.data?.destination_latitude), longitude: Number(stopRow.data?.destination_longitude) };
  if (!["confirmed", "saved"].includes(String(stopRow.data?.destination_confidence || "")) || !Number.isFinite(to.latitude) || !Number.isFinite(to.longitude)) {
    throw new ApiFailure("destination_missing", 409);
  }
  const route = await routeEta({ from: { latitude, longitude }, to, orsKey: (Deno.env.get("ORS_API_KEY") || "").trim() });
  const chosen = await noticeWhatsappAccount(order);
  return { eta_minutes: roundEtaMinutes(route.seconds), distance_km: Math.round((route.meters / 1000) * 10) / 10, source: route.source, channel: chosen.channel };
}

// Pedido de localização ao cliente, sem sair do app: usa o número com a conversa mais recente (janela de 24 h aberta).
// Sem janela aberta não dá para mandar texto livre: o app abre o WhatsApp do entregador como reserva.
async function locationRequestTarget(order: JsonRecord) {
  const filters: string[] = [];
  const customerId = uuid(order.customer_id);
  if (customerId) filters.push("customer_id.eq." + customerId);
  const orderConversation = uuid(order.conversation_id);
  if (orderConversation) filters.push("id.eq." + orderConversation);
  const phone = clean(order.phone_e164, 32);
  if (/^\+?\d{10,15}$/.test(phone)) filters.push("wa_contact_e164.eq." + (phone.startsWith("+") ? phone : "+" + phone));
  if (!filters.length) return null;
  const since = new Date(Date.now() - 23.5 * 60 * 60 * 1000).toISOString();
  const rows = await db.from("conversations").select("id,whatsapp_account_id,wa_contact_e164,last_inbound_at")
    .or(filters.join(",")).gte("last_inbound_at", since).order("last_inbound_at", { ascending: false }).limit(5);
  if (rows.error) throw rows.error;
  for (const row of rows.data || []) {
    const accountId = uuid(row.whatsapp_account_id);
    if (!accountId || !/^\+?\d{10,15}$/.test(String(row.wa_contact_e164 || ""))) continue;
    const account = await db.from("whatsapp_accounts").select("id,phone_e164,phone_number_id,is_active,slug").eq("id", accountId).maybeSingle();
    if (account.error || !account.data?.is_active || !/^\d{5,30}$/.test(String(account.data.phone_number_id || ""))) continue;
    const channel = channelForWhatsappAccount(account.data) as Channel | null;
    if (channel) return { account: account.data, channel, conversation_id: String(row.id), to: String(row.wa_contact_e164) };
  }
  return null;
}

async function driverAskLocation(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  if (!stopId) throw new ApiFailure("invalid_stop");
  if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) throw new ApiFailure("meta_transport_not_configured", 503);
  const { order } = await activeDriverStop(driver, stopId);
  const stopRow = await db.from("ops_delivery_stops").select("proof_metadata").eq("id", stopId).maybeSingle();
  if (stopRow.error) throw stopRow.error;
  const previous = Date.parse(String(asObject(asObject(stopRow.data?.proof_metadata)).location_requested_at || ""));
  if (Number.isFinite(previous) && Date.now() - previous < 10 * 60 * 1000) return { requested: true, duplicate: true };
  const target = await locationRequestTarget(order);
  if (!target) return { requested: false, manual: true, reason: "outside_window" };
  const code = clean(order.order_number || order.public_code, 30);
  const text = `Olá! Aqui é da Dona Antônia. Para o entregador chegar certinho${code ? " com o pedido " + code : ""}, pode nos enviar a sua localização? Toque no clipe (📎) › Localização › Enviar localização atual. Obrigado! 😊`;
  let sent: any;
  try {
    sent = await sendTextViaMeta({ accessToken: META_TOKEN, phoneNumberId: String(target.account.phone_number_id), toE164: target.to, text, graphVersion: META_VERSION, timeoutMs: 15000 });
  } catch (error: any) {
    if (error instanceof MetaTransportError && error.uncertain === true) throw new ApiFailure("meta_send_uncertain", 409);
    return { requested: false, manual: true, reason: clean(error instanceof MetaTransportError ? error.code : "meta_send_error", 80) };
  }
  const acceptedAt = new Date().toISOString();
  try {
    await db.from("whatsapp_messages_v1").insert({
      conversation_id: target.conversation_id, whatsapp_account_id: target.account.id, customer_id: order.customer_id || null,
      direction: "outbound", message_type: "text", provider: "meta", provider_message_id: sent.providerMessageId, text_body: text,
      status_current: "accepted", sender_kind: "automation", sent_at: acceptedAt,
      metadata: { source: "delivery_location_request", order_id: order.id, stop_id: stopId },
    });
    await db.from("conversations").update({ last_outbound_at: acceptedAt, updated_at: acceptedAt }).eq("id", target.conversation_id);
  } catch (error) { console.error("location_request_persist", jsonError(error)); }
  try { await mergeStopProof(stopId, { location_requested_at: acceptedAt, location_requested_channel: target.channel }); } catch (error) { console.error("location_request_mark", jsonError(error)); }
  return { requested: true, channel: target.channel };
}

async function persistNotificationMessage(order: JsonRecord, account: JsonRecord, providerMessageId: string, templateName: string, notificationId: string) {
  const conversationId = uuid(order.conversation_id);
  const acceptedAt = new Date().toISOString();
  if (!conversationId) return;
  const existing = await db.from("whatsapp_messages_v1").select("id")
    .eq("whatsapp_account_id", account.id).eq("provider_message_id", providerMessageId).maybeSingle();
  if (existing.error) throw existing.error;
  if (!existing.data) {
    const inserted = await db.from("whatsapp_messages_v1").insert({
      conversation_id: conversationId,
      whatsapp_account_id: account.id,
      customer_id: order.customer_id || null,
      direction: "outbound",
      message_type: "template",
      provider: "meta",
      provider_message_id: providerMessageId,
      status_current: "accepted",
      sender_kind: "automation",
      sent_at: acceptedAt,
      metadata: { source: "delivery_next_stop_notice", order_id: order.id, notification_id: notificationId, template_name: templateName, language: TEMPLATE_LANGUAGE },
    });
    if (inserted.error && String(inserted.error.code || "") !== "23505") throw inserted.error;
  }
  await db.from("conversations").update({ last_outbound_at: acceptedAt, updated_at: acceptedAt }).eq("id", conversationId);
}

async function notifyNextStop(driver: JsonRecord, input: JsonRecord) {
  const stopId = uuid(input.stop_id);
  const eta = normalizeEta(input.eta_minutes);
  if (!stopId) throw new ApiFailure("invalid_stop");
  if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) throw new ApiFailure("meta_transport_not_configured", 503);
  const route = await routeForDriver(driver.id);
  const run = route.runs.find((row: any) => (row.stops || []).some((stop: any) => stop.id === stopId));
  if (!run || run.status !== "dispatched") throw new ApiFailure("run_not_dispatched", 409);
  const next = (run.stops || []).find((stop: any) => stop.id === stopId);
  if (!next || next.status !== "out_for_delivery") throw new ApiFailure("stop_not_out_for_delivery", 409);
  const order = (await ordersByIds([next.order_id]))[0];
  if (!order) throw new ApiFailure("order_not_found", 404);
  const whatsapp = await noticeWhatsappAccount(order);
  const { account, channel } = whatsapp;
  const noticeOrder = { ...order, conversation_id: whatsapp.conversation_id || order.conversation_id };
  const setting = await db.from("order_separation_whatsapp_settings_v1")
    .select("is_enabled,active_template_name")
    .eq("notification_kind", "driver_next_stop").eq("channel", channel).maybeSingle();
  if (setting.error) throw setting.error;
  if (!setting.data?.is_enabled) throw new ApiFailure("next_stop_template_disabled", 409);
  const templateName = clean(setting.data.active_template_name, 160);
  if (!account || !/^\d{5,30}$/.test(String(account.phone_number_id || ""))) throw new ApiFailure("whatsapp_account_missing", 409);
  const approved = await db.from("whatsapp_templates_v1").select("status,category,components")
    .eq("whatsapp_account_id", account.id).eq("name", templateName).eq("language", TEMPLATE_LANGUAGE).maybeSingle();
  if (approved.error) throw approved.error;
  if (String(approved.data?.status || "").toUpperCase() !== "APPROVED" || String(approved.data?.category || "").toUpperCase() !== "UTILITY") {
    throw new ApiFailure("next_stop_template_not_approved", 409);
  }
  const phone = clean(order.phone_e164 || next.phone_snapshot, 32);
  if (!phone) throw new ApiFailure("customer_phone_missing", 409);
  const variables = [
    clean(order.order_number || next.order_number_snapshot || next.order_id, 30),
    String(eta),
    clean(driver.name, 120),
    clean(driver.phone_e164, 32),
    formatMoney(order.total),
    paymentLabel(order.delivery_paid_ahead ? order.delivery_paid_ahead_method : order.payment_method, order.delivery_paid_ahead === true),
  ];
  const components = [{ type: "body", parameters: variables.map((text) => ({ type: "text", text })) }];

  let notification: any;
  const inserted = await db.from("delivery_customer_notifications_v1").insert({
    run_id: run.id,
    stop_id: stopId,
    order_id: order.id,
    driver_id: driver.id,
    channel,
    template_name: templateName,
    eta_minutes: eta,
    status: "sending",
    attempt_count: 1,
    payload: { order_code: variables[0], eta_minutes: eta, payment: variables[5] },
  }).select("id,status,provider_message_id").maybeSingle();
  if (inserted.error && String(inserted.error.code || "") !== "23505") throw inserted.error;
  if (!inserted.error) notification = inserted.data;
  else {
    const existing = await db.from("delivery_customer_notifications_v1").select("id,status,provider_message_id,attempt_count")
      .eq("run_id", run.id).eq("stop_id", stopId).maybeSingle();
    if (existing.error) throw existing.error;
    if (existing.data?.status === "accepted") return { ok: true, status: "accepted", duplicate: true, notification_id: existing.data.id };
    if (["sending", "uncertain"].includes(String(existing.data?.status))) throw new ApiFailure("notification_not_retryable", 409);
    if (existing.data?.status === "failed" && input.retry !== true) throw new ApiFailure("notification_requires_explicit_retry", 409);
    let nextAttemptCount: number;
    try { nextAttemptCount = incrementNotificationAttemptCount(existing.data?.attempt_count); }
    catch (error) { throw new ApiFailure(jsonError(error), 409); }
    const claimed = await db.from("delivery_customer_notifications_v1")
      .update({ status: "sending", eta_minutes: eta, template_name: templateName, last_error: null,
        attempt_count: nextAttemptCount, updated_at: new Date().toISOString() })
      .eq("id", existing.data.id).eq("status", "failed").select("id,status,provider_message_id").maybeSingle();
    if (claimed.error) throw claimed.error;
    if (!claimed.data) throw new ApiFailure("notification_claim_failed", 409);
    notification = claimed.data;
  }

  let sent: any;
  try {
    sent = await sendAndPersistDeliveryNotice({
      send: () => sendTemplateViaMeta({
        accessToken: META_TOKEN,
        phoneNumberId: String(account.phone_number_id),
        toE164: phone,
        templateName,
        languageCode: TEMPLATE_LANGUAGE,
        components,
        graphVersion: META_VERSION,
        timeoutMs: 15000,
      }),
      markAccepted: async (providerMessageId: string) => {
        const acceptedAt = new Date().toISOString();
        const saved = await db.from("delivery_customer_notifications_v1").update({
          status: "accepted", provider_message_id: providerMessageId, accepted_at: acceptedAt,
          updated_at: acceptedAt, last_error: null,
        }).eq("id", notification.id).eq("status", "sending").select("id").maybeSingle();
        if (saved.error) throw saved.error;
        if (!saved.data) throw new Error("notification_acceptance_update_not_applied");
      },
      markUncertain: async (providerMessageId: string, reason: string) => {
        const result = await db.from("delivery_customer_notifications_v1").update({
          status: "uncertain", provider_message_id: providerMessageId, last_error: reason,
          updated_at: new Date().toISOString(),
        }).eq("id", notification.id).eq("status", "sending");
        if (result.error) throw result.error;
      },
      markTransportFailure: async (error: unknown) => {
        const uncertain = !(error instanceof MetaTransportError) || error.uncertain === true;
        const errorCode = error instanceof MetaTransportError ? error.code : "unexpected_transport_error";
        const result = await db.from("delivery_customer_notifications_v1").update({
          status: uncertain ? "uncertain" : "failed", last_error: errorCode, updated_at: new Date().toISOString(),
        }).eq("id", notification.id).eq("status", "sending");
        if (result.error) throw result.error;
      },
    });
  } catch (error) {
    if (error instanceof Error && (error as any).code === "meta_accepted_status_uncertain") {
      throw new ApiFailure("meta_accepted_status_uncertain", 503);
    }
    const uncertain = !(error instanceof MetaTransportError) || error.uncertain === true;
    const errorCode = error instanceof MetaTransportError ? error.code : "unexpected_transport_error";
    if (uncertain) throw new ApiFailure("meta_send_uncertain", 503);
    throw new ApiFailure(errorCode, 502);
  }

  let conversationLogSaved = true;
  try {
    await persistNotificationMessage(noticeOrder, account, sent.providerMessageId, templateName, notification.id);
  } catch (error) {
    conversationLogSaved = false;
    console.error("delivery_notice_message_persist", jsonError(error));
  }
  return { ok: true, status: "accepted", notification_id: notification.id, provider_message_id: sent.providerMessageId, eta_minutes: eta, conversation_log_saved: conversationLogSaved };
}

// ============================================================================
// Mesa de entregas: o entregador digita o código do pedido e vê o cartão com tudo.
// Vale para a aba Entregas do Admin (dono e equipe) e para o login próprio de entregador (só esta mesa).
// Não há mais link nem app do entregador, e a entrega não é dividida por entregador no sistema.
// ============================================================================
type DeskCaller = { kind: "admin" | "desk" | "guest"; label: string; userId?: string };
const DESK_STATUS_LABELS: Record<string, string> = {
  created: "Pedido novo", storefront_received: "Pedido novo", received: "Pedido novo", confirmed: "Em separação", processing: "Em separação",
  ready: "Pronto para entrega", out_for_delivery: "Em entrega", delivered: "Entregue", cancelled: "Cancelado", returned: "Devolvido",
};
const DESK_PAYMENT_METHODS = ["pix", "cash", "credit_card", "food_card", "meal_card", "other"];

// Cadastro dos logins de entregador (delivery_desk_users_v1): só o service_role lê.
const deskUserDeps = {
  log: (message: string, error: unknown) => console.error(message, jsonError(error)),
  async getUser(token: string) {
    const result = await db.auth.getUser(token);
    // Token vencido ou inventado: login inválido. Falha do próprio serviço de login: não é culpa do entregador.
    if (result.error) {
      const status = Number((result.error as any).status || 0);
      if (status === 0 || status >= 500) throw result.error;
      return null;
    }
    return result.data?.user?.id ? { id: result.data.user.id } : null;
  },
  async getDeskUser(userId: string) {
    const result = await db.from("delivery_desk_users_v1").select("display_name,is_active").eq("user_id", userId).maybeSingle();
    if (result.error) throw result.error;
    return result.data;
  },
};

async function deskCaller(req: Request): Promise<DeskCaller> {
  const access = await verifyAdminRequest(req);
  if (access.status === "not_configured") throw new ApiFailure("admin_auth_not_configured", 503);
  if (access.status === "valid") return { kind: "admin", label: clean(access.name, 80) || "Admin" };
  // Usuário que existe mas não é do Admin: pode ser um entregador com login próprio (só a mesa de entregas).
  if (access.status === "forbidden" && !req.headers.get("x-admin-code")) {
    const bearer = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const desk = await evaluateDeskUser(bearer, deskUserDeps);
    if (desk.status === "valid") return { kind: "desk", label: desk.name, userId: desk.userId };
    if (desk.status === "unavailable") throw new ApiFailure("desk_access_unavailable", 503);
  }
  // Decisão do dono: o entregador usa a mesa sem login, só com o código do pedido. Quem manda código do Admin errado continua recebendo 401.
  if (!req.headers.get("x-admin-code")) {
    if (deskGuestTooMany(req)) throw new ApiFailure("too_many_requests", 429);
    return { kind: "guest", label: "Entregador (sem login)" };
  }
  throw new ApiFailure("admin_code_invalid", 401);
}

function deskRpcError(error: any) {
  const text = clean(error?.message || error, 200);
  const known = text.match(/(separation_not_completed|separation_stock_not_applied|separation_has_pending_items|order_not_ready_for_dispatch|order_not_out_for_delivery|order_not_in_delivery|delivery_return_open|payment_total_mismatch|payment_already_captured|invalid_payment_method|order_already_delivered|order_not_reschedulable|delivery_not_available_sunday|delivery_date_in_past|order_stock_consume_failed[a-z_:]*|dispatch_not_allowed|invalid_order_total)/);
  return known ? known[1].replace(/:.*$/, "") : "delivery_desk_failed";
}

async function deskResolveOrder(input: JsonRecord): Promise<JsonRecord> {
  let id = uuid(input.order_id);
  if (!id) {
    const code = clean(input.code, 40);
    if (!codeLooksValid(code)) throw new ApiFailure("invalid_order_code", 400);
    const found = await db.rpc("ops_desk_find_orders_v1", { p_code: code });
    if (found.error) throw found.error;
    const ids = (Array.isArray(found.data) ? found.data : []).map((value: unknown) => uuid(value)).filter(Boolean);
    for (const candidate of ids) {
      const rows = await ordersByIds([candidate]);
      if (rows[0]) { id = candidate; break; }
    }
    if (!id) throw new ApiFailure("order_not_found", 404);
  }
  const [order] = await ordersByIds([id]);
  if (!order) throw new ApiFailure("order_not_found", 404);
  return order;
}

function deskCustomerName(order: JsonRecord) {
  const customer = asObject(order.customer_snapshot);
  const address = asObject(order.delivery_address);
  return clean(customer.display_name || customer.name || customer.full_name || address.customer_name || address.recipient_name, 120);
}

// Já temos o localizador deste pedido? Procura no cadastro do cliente (mesma rua e número com coordenada)
// e nas conversas (pin que o cliente mandou, inclusive em outra conversa com o mesmo celular).
// Achou: liga ao pedido. Não achou: devolve a decisão ("ask") para quem chamou decidir se pede ao cliente.
async function resolveKnownLocation(orderIn: JsonRecord): Promise<{ resolved: boolean; via?: string; plan?: JsonRecord }> {
  const order: JsonRecord = { ...orderIn };
  const customerId = uuid(order.customer_id);
  const addresses = customerId
    ? await db.from("customer_addresses").select("id,street,number,city,postal_code,latitude,longitude,is_active,last_confirmed_at,updated_at")
      .eq("customer_id", customerId).eq("is_active", true).not("latitude", "is", null).not("longitude", "is", null).limit(60)
    : { data: [], error: null };
  if (addresses.error) throw addresses.error;
  await attachPhoneConversations([order]);
  const evidences = await locationEvidenceForOrders([order]);
  const plan: JsonRecord = planLocationCheck({ order, savedAddresses: addresses.data || [], evidences });
  if (plan.action === "has_point") return { resolved: true, via: String(plan.via), plan };
  if (plan.action === "link_address") {
    const linked = await db.from("orders").update({ delivery_customer_address_id: plan.address_id, updated_at: new Date().toISOString() })
      .eq("id", order.id).is("delivery_location_evidence_id", null);
    if (linked.error) throw linked.error;
    return { resolved: true, via: "saved_address", plan };
  }
  if (plan.action === "link_pin") {
    await confirmLocation({ order_id: order.id, location_evidence_id: plan.evidence_id }, "auto_whatsapp_pin");
    return { resolved: true, via: "recent_pin", plan };
  }
  return { resolved: false, plan };
}

async function deskAutoLocate(order: JsonRecord) {
  return (await resolveKnownLocation(order)).resolved;
}

const cuiabaDay = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba" }).format(new Date(time)) : "";
};

// Outros pedidos abertos do mesmo cliente, no mesmo endereço e dia: o app do entregador avisa para levar todos juntos.
async function deskSameStop(order: JsonRecord) {
  try {
    const customerId = uuid(order.customer_id);
    if (!customerId || !["ready", "out_for_delivery"].includes(String(order.status))) return null;
    const found = await db.from("orders").select("id").eq("customer_id", customerId).in("status", ["ready", "out_for_delivery"]).neq("id", order.id).limit(30);
    if (found.error) throw found.error;
    const ids = (found.data || []).map((row: any) => uuid(row.id)).filter(Boolean);
    if (!ids.length) return null;
    const others = sameStopOrders(order, await ordersByIds(ids), (row: JsonRecord) => deliveryDateForOrder(row) || "");
    if (!others.length) return null;
    return {
      count: others.length + 1,
      others: others.map((row: JsonRecord) => ({ code: clean(row.order_number, 40), total_label: formatMoney(row.total) })),
    };
  } catch (error) {
    console.error("desk_same_stop", jsonError(error));
    return null;
  }
}

async function deskCard(orderIn: JsonRecord) {
  let order = orderIn;
  if (["ready", "out_for_delivery"].includes(String(order.status)) && !order.delivery_location_evidence_id && order.customer_id) {
    try {
      if (await deskAutoLocate(order)) order = (await ordersByIds([order.id]))[0] || order;
    } catch (error) { console.error("desk_auto_locate", jsonError(error)); }
  }
  const addressId = uuid(order.delivery_customer_address_id);
  const evidenceId = uuid(order.delivery_location_evidence_id);
  const [itemsQ, photoQ, addressQ, evidenceQ, caseQ, eventsQ, customerQ, notesQ] = await Promise.all([
    db.from("order_items").select("name_snapshot,quantity,product_id,metadata").eq("order_id", order.id).order("created_at", { ascending: true }),
    addressId ? db.from("customer_address_reference_photos_v1").select("storage_path,captured_at").eq("customer_address_id", addressId).order("captured_at", { ascending: false }).limit(1) : Promise.resolve({ data: [], error: null } as any),
    addressId ? db.from("customer_addresses").select("latitude,longitude,last_confirmed_at").eq("id", addressId).maybeSingle() : Promise.resolve({ data: null, error: null } as any),
    evidenceId ? db.from("customer_location_evidence_v1").select("latitude,longitude,source,captured_at").eq("id", evidenceId).maybeSingle() : Promise.resolve({ data: null, error: null } as any),
    db.from("order_delivery_return_cases").select("reason_label,failed_at,status,attempt_number").eq("order_id", order.id).order("failed_at", { ascending: false }).limit(1),
    db.from("delivery_desk_events_v1").select("kind,status,updated_at").eq("order_id", order.id),
    order.customer_id ? db.from("customers").select("name,marketing_opt_in,marketing_consent_updated_at").eq("id", order.customer_id).maybeSingle() : Promise.resolve({ data: null, error: null } as any),
    addressId ? db.from("customer_address_notes_v1").select("id,kind,text_body,storage_path,duration_seconds,created_at").eq("customer_address_id", addressId).order("created_at", { ascending: false }).limit(20) : Promise.resolve({ data: [], error: null } as any),
  ]);
  if (itemsQ.error) throw itemsQ.error;
  // Foto de cada produto: a do pedido (o que o cliente viu) e, na falta, a do cadastro. Sem foto, o app mostra um quadro neutro.
  const productImages = new Map<string, string>();
  const missingImages = productIdsMissingImage(itemsQ.data || []);
  if (missingImages.length) {
    const found = await db.from("products").select("id,image_url").in("id", missingImages);
    if (found.error) console.error("desk_item_images", jsonError(found.error));
    for (const row of found.data || []) if (row.image_url) productImages.set(String(row.id).toLowerCase(), String(row.image_url));
  }
  const items = visibleItems(itemsQ.data || [], productImages);
  let photo: JsonRecord | null = null;
  const photoRow: any = (photoQ.data || [])[0];
  if (photoRow?.storage_path) {
    const signed = await db.storage.from("delivery-proof-v1").createSignedUrl(photoRow.storage_path, 3600);
    if (!signed.error && signed.data?.signedUrl) photo = { url: signed.data.signedUrl, captured_at: photoRow.captured_at };
  }
  const notes: JsonRecord[] = [];
  const keptNotes = notesToPrune(notesQ.error ? [] : notesQ.data || []);
  const droppedIds = new Set(keptNotes.map((row: any) => row.id));
  for (const row of (notesQ.error ? [] : notesQ.data || []).filter((row: any) => !droppedIds.has(row.id))) {
    let audio_url: string | null = null;
    if (row.kind === "audio" && row.storage_path) {
      const signed = await db.storage.from("delivery-proof-v1").createSignedUrl(row.storage_path, 3600);
      audio_url = signed.error ? null : signed.data?.signedUrl || null;
      if (!audio_url) continue;
    }
    notes.push({ id: row.id, kind: row.kind, text: row.text_body || "", audio_url, duration_seconds: row.duration_seconds || null, created_at: row.created_at });
  }
  const fromEvidence = evidenceQ.data?.latitude != null;
  const point = fromEvidence ? evidenceQ.data : addressQ.data;
  const maps = mapsUrl(point?.latitude, point?.longitude);
  // De onde vem o ponto do Maps (o app mostra isso e avisa se o ponto novo do GPS fica longe dele).
  const location = maps
    ? {
      latitude: Number(point.latitude), longitude: Number(point.longitude),
      label: locationSourceLabel(fromEvidence ? evidenceQ.data.source : "address", cuiabaDay(String((fromEvidence ? evidenceQ.data.captured_at : addressQ.data?.last_confirmed_at) || ""))),
    }
    : null;
  const address = asObject(order.delivery_address);
  const street = clean(address.street || address.address_line, 160);
  const main = [street, clean(address.number, 20)].filter(Boolean).join(", ") || clean(address.raw_text || address.formatted_address, 200) || "Endereço não informado";
  const sub = [clean(address.complement, 100), clean(address.neighborhood || address.district, 100), [clean(address.city, 80), clean(address.state, 4)].filter(Boolean).join(" - ")].filter(Boolean).join(" · ");
  const paidAhead = order.delivery_paid_ahead === true;
  const method = clean(paidAhead ? order.delivery_paid_ahead_method : order.payment_method, 30).toLowerCase();
  const phoneRaw = clean(order.phone_e164 || address.phone, 32);
  const caseRow: any = (caseQ.data || [])[0];
  const openCase = caseRow && ["returning", "returned_review"].includes(String(caseRow.status)) ? caseRow : null;
  const events = new Map((eventsQ.data || []).map((row: any) => [row.kind, row]));
  const status = String(order.status || "");
  const deliveryDate = deliveryDateForOrder(order) || "";
  return {
    order: {
      id: order.id,
      code: clean(order.order_number, 40),
      status,
      status_label: DESK_STATUS_LABELS[status] || status,
      delivery_date: deliveryDate,
      delivery_date_label: dateLabelBr(deliveryDate),
      total: Number(order.total || 0),
      total_label: formatMoney(order.total),
      payment: { method, label: paymentLabel(method, paidAhead), paid_ahead: paidAhead },
      customer_name: deskCustomerName(order) || clean(customerQ.data?.name, 120) || "Cliente",
      phone_display: phoneDisplay(phoneRaw),
      phone_call: phoneForCall(phoneRaw),
      address: { main, sub, reference: clean(address.reference, 200) },
      items,
      item_count: items.length,
      has_eggs: hasEggs(items),
    },
    photo,
    maps_url: maps,
    location,
    failure: openCase ? { label: clean(caseRow.reason_label, 120), at: caseRow.failed_at } : null,
    can_act: ["ready", "out_for_delivery"].includes(status),
    next_day: (() => { try { const date = nextDayFor(deliveryDate, serviceDateInCuiaba()); return { date, label: dateLabelBr(date) }; } catch { return null; } })(),
    notice_at: events.get("next_notice")?.status === "accepted" ? events.get("next_notice")?.updated_at : null,
    notes,
    same_stop: await deskSameStop(order),
  };
}

async function deskFind(_caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  return { card: await deskCard(order) };
}

const deskGuestHits = new Map<string, number[]>();
function deskGuestTooMany(req: Request): boolean {
  const ip = clean(req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "unknown", 64);
  const now = Date.now();
  const hits = (deskGuestHits.get(ip) || []).filter((at) => now - at < 60_000);
  hits.push(now);
  deskGuestHits.set(ip, hits);
  if (deskGuestHits.size > 2000) for (const [key, list] of deskGuestHits) if (!list.some((at) => now - at < 60_000)) deskGuestHits.delete(key);
  return hits.length > 60;
}

async function deskPhoto(caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  const photo = input.photo;
  if (!photo || typeof photo.arrayBuffer !== "function") throw new ApiFailure("address_photo_required", 400);
  let info;
  try { info = validateAddressPhoto(photo); } catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const ensured = await db.rpc("ops_desk_ensure_order_address_v1", { p_order_id: order.id });
  if (ensured.error) throw new ApiFailure(deskRpcError(ensured.error) === "delivery_desk_failed" ? "order_address_unavailable" : deskRpcError(ensured.error), 409);
  const addressId = uuid(ensured.data);
  if (!addressId) throw new ApiFailure("order_address_unavailable", 409);
  const objectPath = `customer-addresses/${addressId}/desk-${order.id}/${crypto.randomUUID()}.${info.extension}`;
  const upload = await db.storage.from("delivery-proof-v1").upload(objectPath, new Uint8Array(await photo.arrayBuffer()), {
    contentType: info.contentType, cacheControl: "31536000", upsert: false,
  });
  if (upload.error) throw new ApiFailure("address_photo_upload_failed", 502);
  const saved = await db.from("customer_address_reference_photos_v1").insert({
    customer_address_id: addressId, order_id: order.id, storage_path: objectPath, content_type: info.contentType,
    size_bytes: info.sizeBytes, uploaded_by: caller.label,
  }).select("id").single();
  if (saved.error) {
    await db.storage.from("delivery-proof-v1").remove([objectPath]);
    throw new ApiFailure("address_photo_save_failed", 500);
  }
  // Fica só a foto mais nova do endereço.
  const older = await db.from("customer_address_reference_photos_v1").select("id,storage_path").eq("customer_address_id", addressId).neq("id", saved.data.id);
  if (!older.error && (older.data || []).length) {
    await db.from("customer_address_reference_photos_v1").delete().in("id", older.data.map((row: any) => row.id));
    await db.storage.from("delivery-proof-v1").remove(older.data.map((row: any) => row.storage_path).filter(Boolean));
  }
  return { saved: true };
}

async function deskSendText(order: JsonRecord, target: JsonRecord, text: string, source: string) {
  let sent: any;
  try {
    sent = await sendTextViaMeta({ accessToken: META_TOKEN, phoneNumberId: String(target.account.phone_number_id), toE164: target.to, text, graphVersion: META_VERSION, timeoutMs: 15000 });
  } catch (error: any) {
    if (error instanceof MetaTransportError && error.uncertain === true) throw new ApiFailure("meta_send_uncertain", 409);
    return { ok: false, reason: clean(error instanceof MetaTransportError ? error.code : "meta_send_error", 80) };
  }
  await deskPersistMessage(order, target, "text", sent.providerMessageId, text, source);
  return { ok: true };
}

async function deskPersistMessage(order: JsonRecord, target: JsonRecord, type: string, providerMessageId: string, text: string, source: string) {
  const at = new Date().toISOString();
  try {
    await db.from("whatsapp_messages_v1").insert({
      conversation_id: target.conversation_id, whatsapp_account_id: target.account.id, customer_id: order.customer_id || null,
      direction: "outbound", message_type: type, provider: "meta", provider_message_id: providerMessageId, text_body: text,
      status_current: "accepted", sender_kind: "automation", sent_at: at, metadata: { source, order_id: order.id },
    });
    await db.from("conversations").update({ last_outbound_at: at, updated_at: at }).eq("id", target.conversation_id);
  } catch (error) { console.error("desk_persist_message", jsonError(error)); }
}

async function deskTemplateApproved(accountId: string, name: string) {
  const row = await db.from("whatsapp_templates_v1").select("status,category").eq("whatsapp_account_id", accountId).eq("name", name).eq("language", TEMPLATE_LANGUAGE).maybeSingle();
  return !row.error && String(row.data?.status || "").toUpperCase() === "APPROVED";
}

async function deskEventRecent(orderId: string, kind: string, minutes: number) {
  const row = await db.from("delivery_desk_events_v1").select("status,updated_at").eq("order_id", orderId).eq("kind", kind).maybeSingle();
  if (row.error || !row.data) return false;
  return row.data.status === "accepted" && Date.now() - Date.parse(String(row.data.updated_at)) < minutes * 60 * 1000;
}
async function deskEventSave(orderId: string, kind: string, status: string, detail = "") {
  const now = new Date().toISOString();
  const saved = await db.from("delivery_desk_events_v1").upsert({ order_id: orderId, kind, status, detail: detail || null, updated_at: now }, { onConflict: "order_id,kind" });
  if (saved.error) console.error("desk_event_save", jsonError(saved.error));
}

// "Sua cesta é a próxima entrega": sai pelo número em que o cliente conversou por último.
async function deskNoticeNext(_caller: DeskCaller, input: JsonRecord) {
  if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) throw new ApiFailure("meta_transport_not_configured", 503);
  const order = await deskResolveOrder(input);
  if (!["ready", "out_for_delivery"].includes(String(order.status))) throw new ApiFailure("order_not_ready_for_delivery", 409);
  if (await deskEventRecent(order.id, "next_notice", 10)) return { sent: true, duplicate: true };
  const name = deskCustomerName(order);
  const text = nextNoticeText({ name, code: clean(order.order_number, 40) });
  const target = await locationRequestTarget(order);
  if (target) {
    const result = await deskSendText(order, target, text, "delivery_desk_next");
    if (result.ok) { await deskEventSave(order.id, "next_notice", "accepted", target.channel); return { sent: true, channel: target.channel }; }
  }
  // Fora das 24 h: modelo aprovado do número da conversa mais recente.
  try {
    const whatsapp = await noticeWhatsappAccount(order);
    const setting = await db.from("order_separation_whatsapp_settings_v1").select("is_enabled,active_template_name")
      .eq("notification_kind", "driver_next_stop").eq("channel", whatsapp.channel).maybeSingle();
    const templateName = clean(setting.data?.active_template_name, 160);
    const to = clean(order.phone_e164 || asObject(order.delivery_address).phone, 32);
    if (setting.data?.is_enabled === true && templateName && to && await deskTemplateApproved(whatsapp.account.id, templateName)) {
      // A entrega não é dividida por entregador no sistema: o aviso fala em nome da equipe, com o WhatsApp da loja.
      const driverName = "nossa equipe";
      const driverPhone = phoneDisplay(clean(whatsapp.account.phone_e164, 32));
      const variables = [clean(order.order_number, 30), "10", driverName, driverPhone || "(65) 98449-1018", formatMoney(order.total),
        paymentLabel(order.delivery_paid_ahead ? order.delivery_paid_ahead_method : order.payment_method, order.delivery_paid_ahead === true)];
      const sent: any = await sendTemplateViaMeta({
        accessToken: META_TOKEN, phoneNumberId: String(whatsapp.account.phone_number_id), toE164: to, templateName, languageCode: TEMPLATE_LANGUAGE,
        components: [{ type: "body", parameters: variables.map((value) => ({ type: "text", text: value })) }], graphVersion: META_VERSION, timeoutMs: 15000,
      });
      if (whatsapp.conversation_id) {
        await deskPersistMessage(order, { account: whatsapp.account, conversation_id: whatsapp.conversation_id }, "template", sent.providerMessageId, text, "delivery_desk_next");
      }
      await deskEventSave(order.id, "next_notice", "accepted", whatsapp.channel);
      return { sent: true, channel: whatsapp.channel, template: true };
    }
  } catch (error: any) {
    if (error instanceof MetaTransportError && error.uncertain === true) throw new ApiFailure("meta_send_uncertain", 409);
    console.error("desk_notice_next_template", jsonError(error));
  }
  return { sent: false, manual: true, text, phone: phoneForCall(clean(order.phone_e164, 32)) };
}

// Como pedir o localizador ao cliente: texto livre se a conversa está dentro das 24 h; senão o modelo aprovado
// (entregalocalizacao1018v1 / entregalocalizacao0975v1) do número em que ele conversou por último.
type LocationRoute = { kind: "text"; target: JsonRecord } | { kind: "template"; whatsapp: { account: JsonRecord; channel: Channel; conversation_id: string | null }; templateName: string; to: string } | { kind: "none"; reason: string };

async function locationRequestRoute(order: JsonRecord): Promise<LocationRoute> {
  const target = await locationRequestTarget(order);
  if (target) return { kind: "text", target };
  const to = clean(order.phone_e164 || asObject(order.delivery_address).phone, 32);
  if (!/^\+?\d{10,15}$/.test(to)) return { kind: "none", reason: "no_phone" };
  try {
    const whatsapp = await noticeWhatsappAccount(order);
    const templateName = locationRequestTemplateName(whatsapp.channel);
    if (!(await deskTemplateApproved(whatsapp.account.id, templateName))) return { kind: "none", reason: "template_unavailable" };
    return { kind: "template", whatsapp, templateName, to };
  } catch (error) {
    console.error("location_request_route", jsonError(error));
    return { kind: "none", reason: "no_account" };
  }
}

async function deliverLocationRequest(order: JsonRecord, route: LocationRoute, source: string): Promise<{ ok: boolean; channel?: string; template?: boolean; reason?: string }> {
  if (route.kind === "none") return { ok: false, reason: route.reason };
  const name = deskCustomerName(order);
  const code = clean(order.order_number, 30);
  const text = locationRequestText({ name, code });
  if (route.kind === "text") {
    const result = await deskSendText(order, route.target, text, source);
    return result.ok ? { ok: true, channel: route.target.channel } : { ok: false, reason: String((result as any).reason || "send_failed") };
  }
  try {
    const sent: any = await sendTemplateViaMeta({
      accessToken: META_TOKEN, phoneNumberId: String(route.whatsapp.account.phone_number_id), toE164: route.to, templateName: route.templateName,
      languageCode: TEMPLATE_LANGUAGE, components: locationRequestTemplateComponents({ name, code }), graphVersion: META_VERSION, timeoutMs: 15000,
    });
    if (route.whatsapp.conversation_id) {
      await deskPersistMessage(order, { account: route.whatsapp.account, conversation_id: route.whatsapp.conversation_id }, "template", sent.providerMessageId, text, source);
    }
    return { ok: true, channel: route.whatsapp.channel, template: true };
  } catch (error: any) {
    if (error instanceof MetaTransportError && error.uncertain === true) throw new ApiFailure("meta_send_uncertain", 409);
    return { ok: false, reason: clean(error instanceof MetaTransportError ? error.code : "meta_send_error", 80) };
  }
}

// Botão "Pedir localização ao cliente" do card.
async function deskAskLocation(_caller: DeskCaller, input: JsonRecord) {
  if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) throw new ApiFailure("meta_transport_not_configured", 503);
  const order = await deskResolveOrder(input);
  if (await deskEventRecent(order.id, "location_request", 10)) return { requested: true, duplicate: true };
  const route = await locationRequestRoute(order);
  const done = await deliverLocationRequest(order, route, "delivery_location_request");
  if (!done.ok) {
    return { requested: false, manual: true, text: locationRequestText({ name: deskCustomerName(order), code: clean(order.order_number, 30) }), phone: phoneForCall(clean(order.phone_e164, 32)) };
  }
  await deskEventSave(order.id, "location_request", "accepted", done.channel || "");
  return { requested: true, channel: done.channel, template: done.template === true };
}

// Pedido novo do site: se o sistema não achou o localizador, pede uma vez ao cliente. Devolve o que aconteceu.
async function askLocationAuto(order: JsonRecord): Promise<string> {
  if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) return "not_configured";
  // Sem janela de 24 h e sem modelo aprovado não há como pedir. Não marca nada: tenta de novo no próximo ciclo
  // (o modelo pode ser aprovado a qualquer momento) até o pedido deixar de ser recém-chegado.
  const route = await locationRequestRoute(order);
  if (route.kind === "none") return route.reason;
  const claim = await db.from("delivery_desk_events_v1").insert({ order_id: order.id, kind: "location_auto", status: "sending" });
  if (claim.error) {
    if (String(claim.error.code || "") !== "23505") console.error("location_auto_claim", jsonError(claim.error));
    return "already";
  }
  try {
    const done = await deliverLocationRequest(order, route, "delivery_location_auto");
    if (done.ok) { await deskEventSave(order.id, "location_auto", "accepted", done.channel || ""); return "asked"; }
    await deskEventSave(order.id, "location_auto", "failed", clean(done.reason, 120));
    return "failed";
  } catch (error) {
    await deskEventSave(order.id, "location_auto", "failed", clean((error as any)?.message || (error as any)?.code, 120));
    return "failed";
  }
}

// Cliente mandou o localizador que pedimos: confirma que recebeu (uma vez). A conversa acabou de receber o pin, então a janela está aberta.
async function sendLocationAck(order: JsonRecord): Promise<string> {
  if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) return "not_configured";
  const claim = await db.from("delivery_desk_events_v1").insert({ order_id: order.id, kind: "location_ack", status: "sending" });
  if (claim.error) {
    if (String(claim.error.code || "") !== "23505") console.error("location_ack_claim", jsonError(claim.error));
    return "already";
  }
  try {
    const target = await locationRequestTarget(order);
    if (!target) { await deskEventSave(order.id, "location_ack", "skipped", "no_window"); return "skipped"; }
    const result = await deskSendText(order, target, locationAckText({ name: deskCustomerName(order) }), "delivery_location_ack");
    await deskEventSave(order.id, "location_ack", result.ok ? "accepted" : "failed", result.ok ? target.channel : clean((result as any).reason, 120));
    return result.ok ? "sent" : "failed";
  } catch (error) {
    await deskEventSave(order.id, "location_ack", "failed", clean((error as any)?.message || (error as any)?.code, 120));
    return "failed";
  }
}

// Ciclo a cada 5 minutos (agendado no banco): para cada pedido novo do site, olha o cadastro do cliente e as conversas;
// não achou, pede o localizador ao cliente. Também liga o pin que chegou depois do pedido e agradece quando foi resposta ao nosso pedido.
async function locationSweep() {
  const since = new Date(Date.now() - LINK_MAX_AGE_MS).toISOString();
  const rows = await db.from("orders")
    .select("id,order_number,status,created_at,phone_e164,delivery_address,customer_snapshot,customer_id,conversation_id,whatsapp_account_id,delivery_customer_address_id,delivery_location_evidence_id,source")
    .in("source", OP_SOURCES).in("status", OPEN_ORDER_STATUSES).is("delivery_location_evidence_id", null)
    .gte("created_at", since).order("created_at", { ascending: false }).limit(80);
  if (rows.error) throw rows.error;
  const orders = rows.data || [];
  const summary: JsonRecord = { orders: orders.length, checked: 0, linked_address: 0, linked_pin: 0, already: 0, asked: 0, acked: 0, waiting: 0, failed: 0 };
  if (!orders.length) return summary;
  const events = await db.from("delivery_desk_events_v1").select("order_id,kind,status,detail,updated_at")
    .in("order_id", orders.map((order: any) => String(order.id))).in("kind", ["location_auto", "location_ack"]);
  if (events.error) throw events.error;
  for (const item of sweepCandidates({ orders, events: events.data || [] })) {
    summary.checked += 1;
    try {
      const found = await resolveKnownLocation(item.order);
      if (found.resolved) {
        if (found.via === "saved_address") summary.linked_address += 1;
        else if (found.via === "recent_pin") {
          summary.linked_pin += 1;
          if (item.asked && !item.acked && (await sendLocationAck(item.order)) === "sent") summary.acked += 1;
        } else summary.already += 1;
        continue;
      }
      if (item.claimed || found.plan?.askable !== true || !SITE_SOURCES.includes(String(item.order.source))) { summary.waiting += 1; continue; }
      const outcome = await askLocationAuto(item.order);
      if (outcome === "asked") summary.asked += 1;
      else if (outcome === "failed") summary.failed += 1;
      else summary.waiting += 1;
    } catch (error) {
      summary.failed += 1;
      console.error("location_sweep_order", jsonError(error));
    }
  }
  return summary;
}

// Entregador na porta do cliente: o GPS do celular dele vira o localizador do endereço (e do Maps nas próximas entregas).
// Quem usa a mesa (login do Admin ou login de entregador) pode gravar; a tela só oferece o botão em celular/tablet e
// a leitura exige precisão boa, então o ponto vem do aparelho de quem está na porta.
async function deskSaveLocation(caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  if (String(order.status) === "cancelled") throw new ApiFailure("order_not_ready_for_delivery", 409);
  let spot: { latitude: number; longitude: number; accuracy_m: number };
  try { spot = normalizeDeskLocation(input); } catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const previous = await currentOrderPoint(order);
  const now = new Date().toISOString();
  const address = asObject(order.delivery_address);
  const customerId = uuid(order.customer_id);
  const inserted = await db.from("customer_location_evidence_v1").insert({
    customer_id: customerId || null, conversation_id: uuid(order.conversation_id) || null, order_id: order.id,
    source: "driver", direction: "internal", latitude: spot.latitude, longitude: spot.longitude,
    label: "Localizador salvo pelo entregador",
    address_text: [clean(address.street, 120), clean(address.number, 20), clean(address.neighborhood || address.district, 80), clean(address.city, 80)].filter(Boolean).join(", ") || null,
    confidence: "confirmed", confirmation_source: "delivery_desk", confirmed_at: now, captured_at: now,
    metadata: { accuracy_m: spot.accuracy_m, operator: caller.label, caller: caller.kind, previous_point: previous },
  }).select("id").single();
  if (inserted.error || !inserted.data?.id) { console.error("desk_location_insert", jsonError(inserted.error)); throw new ApiFailure("location_save_failed", 500); }
  const evidenceId = String(inserted.data.id);
  if (customerId) {
    let confirmed: any;
    try {
      confirmed = await confirmLocation({ order_id: order.id, location_evidence_id: evidenceId }, "delivery_desk");
    } catch (error) {
      await db.from("customer_location_evidence_v1").delete().eq("id", evidenceId);
      throw error;
    }
    const addressId = uuid(confirmed?.customer_address_id) || uuid(order.delivery_customer_address_id);
    if (addressId) {
      const mapsLink = await db.from("customer_addresses")
        .update({ google_maps_url: `https://www.google.com/maps/search/?api=1&query=${spot.latitude}%2C${spot.longitude}`, updated_at: now }).eq("id", addressId);
      if (mapsLink.error) console.error("desk_location_maps_url", jsonError(mapsLink.error));
    }
  } else {
    // Cliente sem cadastro: o ponto fica só neste pedido.
    const linked = await db.from("orders").update({ delivery_location_evidence_id: evidenceId, updated_at: now }).eq("id", order.id);
    if (linked.error) {
      await db.from("customer_location_evidence_v1").delete().eq("id", evidenceId);
      throw new ApiFailure("location_save_failed", 500);
    }
  }
  return { saved: true, accuracy_m: spot.accuracy_m, maps_url: mapsUrl(spot.latitude, spot.longitude) };
}

// Ponto que o Maps usa hoje neste pedido (para guardar o anterior no histórico do ponto novo).
async function currentOrderPoint(order: JsonRecord) {
  const evidenceId = uuid(order.delivery_location_evidence_id);
  if (evidenceId) {
    const row = await db.from("customer_location_evidence_v1").select("latitude,longitude,source").eq("id", evidenceId).maybeSingle();
    if (!row.error && row.data?.latitude != null) return { latitude: Number(row.data.latitude), longitude: Number(row.data.longitude), source: String(row.data.source || "") };
  }
  const addressId = uuid(order.delivery_customer_address_id);
  if (addressId) {
    const row = await db.from("customer_addresses").select("latitude,longitude").eq("id", addressId).maybeSingle();
    if (!row.error && row.data?.latitude != null) return { latitude: Number(row.data.latitude), longitude: Number(row.data.longitude), source: "address" };
  }
  return null;
}

// Agradecimento depois da entrega, com os botões "Sim, pode enviar" e "Agora não" para as promoções.
async function deskThanks(order: JsonRecord) {
  try {
    if (!META_TOKEN || !/^v\d+\.\d+$/.test(META_VERSION)) return;
    const customer = order.customer_id
      ? (await db.from("customers").select("name,marketing_consent_updated_at").eq("id", order.customer_id).maybeSingle()).data
      : null;
    if (customer?.marketing_consent_updated_at) return; // já respondeu antes: não pergunta de novo
    const claim = await db.from("delivery_desk_events_v1").insert({ order_id: order.id, kind: "thanks", status: "sending" });
    if (claim.error) { if (String(claim.error.code || "") !== "23505") console.error("desk_thanks_claim", jsonError(claim.error)); return; }
    const name = deskCustomerName(order) || clean(customer?.name, 120);
    const target = await locationRequestTarget(order);
    if (target) {
      try {
        const sent: any = await sendInteractiveViaMeta({
          accessToken: META_TOKEN, phoneNumberId: String(target.account.phone_number_id), toE164: target.to,
          interactive: thanksInteractive({ name }), graphVersion: META_VERSION, timeoutMs: 15000,
        });
        await deskPersistMessage(order, target, "interactive", sent.providerMessageId, thanksText({ name }), "delivery_desk_thanks");
        await deskEventSave(order.id, "thanks", "accepted", target.channel);
        return;
      } catch (error) { console.error("desk_thanks_interactive", jsonError(error)); }
    }
    const whatsapp = await noticeWhatsappAccount(order);
    const templateName = thanksTemplateName(whatsapp.channel);
    const to = clean(order.phone_e164 || asObject(order.delivery_address).phone, 32);
    if (!to || !(await deskTemplateApproved(whatsapp.account.id, templateName))) { await deskEventSave(order.id, "thanks", "skipped", "template_unavailable"); return; }
    const sent: any = await sendTemplateViaMeta({
      accessToken: META_TOKEN, phoneNumberId: String(whatsapp.account.phone_number_id), toE164: to, templateName, languageCode: TEMPLATE_LANGUAGE,
      components: thanksTemplateComponents(name), graphVersion: META_VERSION, timeoutMs: 15000,
    });
    if (whatsapp.conversation_id) await deskPersistMessage(order, { account: whatsapp.account, conversation_id: whatsapp.conversation_id }, "template", sent.providerMessageId, thanksText({ name }), "delivery_desk_thanks");
    await deskEventSave(order.id, "thanks", "accepted", whatsapp.channel);
  } catch (error) {
    console.error("desk_thanks", jsonError(error));
    await deskEventSave(order.id, "thanks", "failed", clean((error as any)?.code || (error as any)?.message, 120));
  }
}
function deskBackground(task: Promise<unknown>) {
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(task); else void task;
}

async function deskDeliver(caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  if (order.status === "delivered") return { delivered: true, already: true };
  if (!["ready", "out_for_delivery"].includes(String(order.status))) throw new ApiFailure("order_not_ready_for_delivery", 409);
  const paidAhead = order.delivery_paid_ahead === true;
  const method = clean(paidAhead ? order.delivery_paid_ahead_method : input.method, 30).toLowerCase();
  if (!DESK_PAYMENT_METHODS.includes(method)) throw new ApiFailure("payment_method_required", 400);
  const result = await db.rpc("ops_desk_deliver_order_v1", { p_order_id: order.id, p_method: method, p_operator: caller.label });
  if (result.error) throw new ApiFailure(deskRpcError(result.error), 409);
  alertStoreDeliveredInBackground(order.id, order, method, caller.label);
  deskBackground(deskThanks(order));
  return { delivered: true, payment_method: method };
}

async function deskFail(caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  const reason = (FAIL_REASONS as Record<string, { code: string; label: string }>)[clean(input.reason, 40)];
  if (!reason) throw new ApiFailure("failure_reason_required", 400);
  if (!["ready", "out_for_delivery"].includes(String(order.status))) throw new ApiFailure("order_not_ready_for_delivery", 409);
  const result = await db.rpc("ops_desk_register_failure_v1", {
    p_order_id: order.id, p_reason_code: reason.code, p_reason_label: reason.label, p_note: clean(input.note, 300) || null, p_operator: caller.label,
  });
  if (result.error) throw new ApiFailure(deskRpcError(result.error), 409);
  return { failed: true, reason: reason.label };
}

async function deskNextDay(caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  if (["delivered", "cancelled"].includes(String(order.status))) throw new ApiFailure("order_not_reschedulable", 409);
  const today = serviceDateInCuiaba();
  const date = nextDayFor(deliveryDateForOrder(order) || "", today);
  const result = await db.rpc("ops_desk_change_delivery_date_v1", { p_order_id: order.id, p_date: date, p_operator: caller.label });
  if (result.error) throw new ApiFailure(deskRpcError(result.error), 409);
  return { date, label: dateLabelBr(date) };
}

async function deskNoteAddress(order: JsonRecord) {
  const ensured = await db.rpc("ops_desk_ensure_order_address_v1", { p_order_id: order.id });
  const addressId = uuid(ensured.data);
  if (ensured.error || !addressId) throw new ApiFailure("save_location_before_photo", 409);
  return addressId;
}

async function deskNoteSave(_caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  let text: string;
  try { text = validateNoteText(input.text); } catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const addressId = await deskNoteAddress(order);
  const saved = await db.from("customer_address_notes_v1").insert({
    customer_address_id: addressId, order_id: order.id, driver_id: null, kind: "text", text_body: text,
  }).select("id").single();
  if (saved.error) throw saved.error;
  await pruneAddressNotes(addressId);
  return { note_id: saved.data.id };
}

async function deskNoteAudio(_caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  const audio: any = input.audio;
  if (!audio || typeof audio.arrayBuffer !== "function") throw new ApiFailure("note_audio_required", 400);
  let info;
  try { info = validateNoteAudio(audio, input.duration_seconds); } catch (error) { throw new ApiFailure(jsonError(error), 400); }
  const addressId = await deskNoteAddress(order);
  const objectPath = `address-notes/${addressId}/${crypto.randomUUID()}.${info.extension}`;
  const upload = await db.storage.from("delivery-proof-v1").upload(objectPath, new Uint8Array(await audio.arrayBuffer()), { contentType: info.contentType, cacheControl: "31536000", upsert: false });
  if (upload.error) throw new ApiFailure("note_audio_upload_failed", 502);
  const saved = await db.from("customer_address_notes_v1").insert({
    customer_address_id: addressId, order_id: order.id, driver_id: null, kind: "audio",
    storage_path: objectPath, content_type: info.contentType, size_bytes: info.sizeBytes, duration_seconds: info.durationSeconds,
  }).select("id").single();
  if (saved.error) { await db.storage.from("delivery-proof-v1").remove([objectPath]); throw new ApiFailure("note_audio_save_failed", 500); }
  await pruneAddressNotes(addressId);
  return { note_id: saved.data.id };
}

async function deskNoteDelete(_caller: DeskCaller, input: JsonRecord) {
  const order = await deskResolveOrder(input);
  const noteId = uuid(input.note_id);
  const addressId = uuid(order.delivery_customer_address_id);
  if (!noteId || !addressId) throw new ApiFailure("invalid_note");
  const note = await db.from("customer_address_notes_v1").select("id,storage_path").eq("id", noteId).eq("customer_address_id", addressId).maybeSingle();
  if (note.error) throw note.error;
  if (!note.data) throw new ApiFailure("note_not_found", 404);
  const removed = await db.from("customer_address_notes_v1").delete().eq("id", noteId);
  if (removed.error) throw removed.error;
  if (note.data.storage_path) await db.storage.from("delivery-proof-v1").remove([note.data.storage_path]);
  return { removed: true };
}

async function handleDeskAction(action: string, caller: DeskCaller, input: JsonRecord, method: string) {
  if (action === "desk_me") {
    // Login de entregador: anota o último acesso (só para o dono saber quem usa). Falha aqui não impede de entrar.
    if (caller.kind === "desk" && caller.userId) {
      const seen = await db.from("delivery_desk_users_v1").update({ last_login_at: new Date().toISOString() }).eq("user_id", caller.userId);
      if (seen.error) console.error("desk_last_login", jsonError(seen.error));
    }
    return { who: caller.label, kind: caller.kind };
  }
  if (action === "desk_find") return await deskFind(caller, input);
  if (method !== "POST") throw new ApiFailure("method_not_allowed", 405);
  switch (action) {
    case "desk_photo": return await deskPhoto(caller, input);
    case "desk_notice_next": return await deskNoticeNext(caller, input);
    case "desk_ask_location": return await deskAskLocation(caller, input);
    case "desk_save_location": return await deskSaveLocation(caller, input);
    case "desk_deliver": return await deskDeliver(caller, input);
    case "desk_fail": return await deskFail(caller, input);
    case "desk_next_day": return await deskNextDay(caller, input);
    case "desk_note_save": return await deskNoteSave(caller, input);
    case "desk_note_audio": return await deskNoteAudio(caller, input);
    case "desk_note_delete": return await deskNoteDelete(caller, input);
    default: throw new ApiFailure("action_not_allowed", 404);
  }
}

async function handle(req: Request) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (!['GET', 'POST'].includes(req.method)) return respond(req, { ok: false, error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_KEY) return respond(req, { ok: false, error: "server_config" }, 500);
  const origin = req.headers.get("origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin)) return respond(req, { ok: false, error: "origin_not_allowed" }, 403);

  const url = new URL(req.url);
  let input: JsonRecord = Object.fromEntries(url.searchParams.entries());
  if (req.method === "POST" && ["driver_upload_address_photo", "admin_upload_address_photo", "driver_upload_proof_photo", "driver_note_audio", "desk_photo", "desk_note_audio"].includes(clean(input.action, 48))) {
    try {
      const form = await req.formData();
      input = { ...input, stop_id: form.get("stop_id"), order_id: form.get("order_id") ?? input.order_id, code: form.get("code") ?? input.code, photo: form.get("photo"), audio: form.get("audio"), duration_seconds: form.get("duration_seconds") };
    } catch {
      return respond(req, { ok: false, error: "address_photo_required" }, 400);
    }
  } else if (req.method === "POST") {
    input = { ...input, ...await req.json().catch(() => ({})) };
  }
  const action = clean(input.action, 48);
  const driverActions = new Set(["driver_session", "driver_reorder", "driver_complete", "driver_next_notice", "driver_save_location", "driver_select_saved_location", "driver_upload_address_photo", "driver_start_run", "driver_fail", "driver_upload_proof_photo", "driver_set_payment", "driver_remove_address_photo", "driver_eta", "driver_note_save", "driver_note_audio", "driver_note_delete", "driver_ask_location"]);
  try {
    // Chamado pelo agendamento do banco (a cada 5 minutos) com a chave interna, sem login de pessoa.
    if (action === "location_sweep") {
      if (req.method !== "POST") return respond(req, { ok: false, error: "method_not_allowed" }, 405);
      if (!keysMatch(req.headers.get("x-alert-key"), Deno.env.get("ORDER_ALERT_KEY"))) return respond(req, { ok: false, error: "not_authorized" }, 401);
      return respond(req, { ok: true, ...(await locationSweep()) });
    }
    if (action.startsWith("desk_")) {
      const caller = await deskCaller(req);
      return respond(req, { ok: true, ...(await handleDeskAction(action, caller, input, req.method)) });
    }
    if (driverActions.has(action)) {
      const session = await requireDriver(req);
      if (action === "driver_session") return respond(req, { ok: true, ...(await driverSession(session.driver)) });
      if (req.method !== "POST") return respond(req, { ok: false, error: "method_not_allowed" }, 405);
      if (action === "driver_reorder") return respond(req, { ok: true, ...(await driverReorder(session.driver, input)) });
      if (action === "driver_complete") return respond(req, { ok: true, ...(await driverComplete(session.driver, input)) });
      if (action === "driver_next_notice") return respond(req, await notifyNextStop(session.driver, input));
      if (action === "driver_save_location") return respond(req, { ok: true, ...(await driverSaveLocation(session.driver, input)) });
      if (action === "driver_select_saved_location") return respond(req, { ok: true, ...(await driverSelectSavedLocation(session.driver, input)) });
      if (action === "driver_upload_address_photo") return respond(req, await driverUploadAddressPhoto(session.driver, input));
      if (action === "driver_upload_proof_photo") return respond(req, await driverUploadProofPhoto(session.driver, input));
      if (action === "driver_start_run") return respond(req, { ok: true, ...(await driverStartRun(session.driver, input)) });
      if (action === "driver_ask_location") return respond(req, { ok: true, ...(await driverAskLocation(session.driver, input)) });
      if (action === "driver_note_save") return respond(req, { ok: true, ...(await driverNoteSave(session.driver, input)) });
      if (action === "driver_note_audio") return respond(req, { ok: true, ...(await driverNoteAudio(session.driver, input)) });
      if (action === "driver_note_delete") return respond(req, { ok: true, ...(await driverNoteDelete(session.driver, input)) });
      if (action === "driver_eta") return respond(req, { ok: true, ...(await driverEta(session.driver, input)) });
      if (action === "driver_set_payment") return respond(req, { ok: true, ...(await driverSetPayment(session.driver, input)) });
      if (action === "driver_remove_address_photo") return respond(req, { ok: true, ...(await driverRemoveAddressPhoto(session.driver, input)) });
      if (action === "driver_fail") return respond(req, { ok: true, ...(await driverFail(session.driver, input)) });
    }

    await requireAdmin(req);
    if (action === "admin_dashboard" && req.method === "GET") return respond(req, { ok: true, ...(await adminDashboard()) });
    if (action === "admin_delivery_history" && req.method === "GET") return respond(req, { ok: true, ...(await adminDeliveryHistory(clean(input.kind, 32))) });
    if (action === "admin_alerts" && req.method === "GET") return respond(req, { ok: true, ...(await adminAlerts(input)) });
    if (action === "admin_alerts_read" && req.method === "POST") return respond(req, { ok: true, ...(await adminAlertsRead(input)) });
    if (action === "admin_depot" && req.method === "GET") return respond(req, { ok: true, depot: await loadDepot() });
    if (action === "admin_team" && req.method === "GET") return respond(req, { ok: true, ...(await adminTeam()) });
    if (req.method !== "POST") return respond(req, { ok: false, error: "method_not_allowed" }, 405);
    if (action === "depot_save") return respond(req, { ok: true, ...(await saveDepot(input)) });
    if (action === "driver_save") return respond(req, { ok: true, ...(await saveDriver(input)) });
    if (action === "region_save") return respond(req, { ok: true, ...(await saveRegion(input)) });
    if (action === "vehicle_save") return respond(req, { ok: true, ...(await saveVehicle(input)) });
    if (action === "suggest_routes") return respond(req, { ok: true, ...(await suggestRoutes(input)) });
    if (action === "apply_route_plan") return respond(req, { ok: true, ...(await applyRoutePlan(input)) });
    if (action === "assign_order") return respond(req, { ok: true, ...(await assignOrder(input)) });
    if (action === "admin_reorder_stops") return respond(req, { ok: true, ...(await adminReorderStops(input)) });
    if (action === "admin_fail_stop") return respond(req, { ok: true, ...(await adminFailStop(input)) });
    if (action === "admin_next_notice") return respond(req, await adminNextNotice(input));
    if (action === "admin_save_location") return respond(req, { ok: true, ...(await adminSaveLocation(input)) });
    if (action === "admin_select_saved_location") return respond(req, { ok: true, ...(await adminSelectSavedLocation(input)) });
    if (action === "admin_upload_address_photo") return respond(req, await adminUploadAddressPhoto(input));
    if (action === "confirm_location") return respond(req, { ok: true, ...(await confirmLocation(input)) });
    if (action === "auto_locate_orders") return respond(req, { ok: true, ...(await autoLocateOrders()) });
    if (action === "admin_cancel_stop") return respond(req, { ok: true, ...(await adminReleaseStop(input)) });
    if (action === "admin_reschedule_stop") return respond(req, { ok: true, ...(await adminRescheduleStop(input)) });
    if (action === "admin_reassign_stop") return respond(req, { ok: true, ...(await adminReassignStop(input)) });
    if (action === "admin_complete_stop") return respond(req, { ok: true, ...(await adminCompleteStop(input)) });
    if (action === "mark_prepaid") return respond(req, { ok: true, ...(await markPrepaid(input)) });
    if (action === "issue_driver_access") return respond(req, { ok: true, ...(await issueDriverAccess(input)) });
    if (action === "revoke_driver_access") return respond(req, { ok: true, ...(await revokeDriverAccess(input)) });
    return respond(req, { ok: false, error: "action_not_allowed" }, 404);
  } catch (error) {
    const status = error instanceof ApiFailure ? error.status : 500;
    const code = error instanceof ApiFailure ? error.message : "delivery_ops_error";
    if (!(error instanceof ApiFailure)) console.error("delivery_ops_v1", jsonError(error));
    return respond(req, { ok: false, error: code, ...(error instanceof ApiFailure && error.details ? { details: error.details } : {}) }, status);
  }
}

Deno.serve(handle);

