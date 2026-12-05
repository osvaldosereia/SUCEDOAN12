import { createClient } from "npm:@supabase/supabase-js@2.58.0";
import { verifyAdminRequest } from "../_shared/admin-access-v1.ts";
import {
  addDays, behaviorReport, brief, customersReport, dayKey, liveReport, operationsReport, productsReport, resolvePeriod, salesReport,
} from "../_shared/reports-v1.mjs";

// Relatórios do Admin. Só leitura: junta pedidos, itens, clientes e navegação e devolve números prontos para os gráficos.
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ALLOWED_ORIGINS = new Set(["https://donaantonia.com.br", "https://www.donaantonia.com.br", "http://localhost:3000", "http://127.0.0.1:3000"]);
const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const SEGMENTS = new Set(["nunca_comprou", "novo", "recorrente", "fiel", "em_risco", "perdido"]);
const PAGE = 1000;

function cors(req: Request) {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://donaantonia.com.br",
    "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-admin-code, x-client-info",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
}
const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

// O Supabase devolve no máximo 1000 linhas por consulta: busca página por página.
async function fetchAll(build: (from: number, to: number) => any, max = 20000): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

const ORDER_COLS = "id,order_number,status,total,created_at,delivered_at,cancelled_at,cancel_reason,payment_method,source,basket_name_snapshot,delivery_address,customer_id,customer_snapshot";
const startIso = (day: string) => new Date(Date.parse(day + "T00:00:00Z") + 4 * 3600 * 1000).toISOString(); // 00:00 em Cuiabá

const loadOrders = (sinceDay: string) => fetchAll((a, b) => db.from("orders").select(ORDER_COLS).gte("created_at", startIso(sinceDay)).order("created_at", { ascending: false }).range(a, b));
const loadItems = (sinceDay: string) => fetchAll((a, b) => db.from("order_items").select("order_id,product_id,name_snapshot,quantity,line_total").gte("created_at", startIso(sinceDay)).range(a, b));
async function loadProducts() {
  const rows = await fetchAll((a, b) => db.from("products").select("id,name,cost,stock,is_offer,is_active,validity_date").range(a, b));
  return new Map(rows.map((p: any) => [p.id, p]));
}
const loadProfiles = () => fetchAll((a, b) => db.from("customer_profile_v1").select("*").range(a, b));
const uuid = (v: unknown) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || "")) ? String(v).toLowerCase() : "");

async function customerCard(id: string) {
  const [profile, orders, addresses, events, convo] = await Promise.all([
    db.from("customer_profile_v1").select("*").eq("customer_id", id).maybeSingle(),
    db.from("orders").select("id,order_number,status,total,created_at,payment_method,basket_name_snapshot,delivered_at").eq("customer_id", id).order("created_at", { ascending: false }).limit(30),
    db.from("customer_addresses").select("id,label,street,number,neighborhood,city,is_default,google_maps_url").eq("customer_id", id).eq("is_active", true).limit(10),
    db.from("site_events_v1").select("event,path,label,created_at,referrer_host").eq("customer_id", id).order("created_at", { ascending: false }).limit(60),
    db.from("conversations").select("id,status,last_inbound_at,last_outbound_at,opened_at").eq("customer_id", id).order("opened_at", { ascending: false }).limit(3),
  ]);
  if (profile.error) throw profile.error;
  if (!profile.data) return null;
  const p: any = profile.data;
  const timeline = [
    ...(orders.data || []).map((o: any) => ({ at: o.created_at, kind: "pedido", text: `Pedido ${o.order_number || ""} · R$ ${Number(o.total || 0).toFixed(2).replace(".", ",")}${o.basket_name_snapshot ? " · " + o.basket_name_snapshot : ""} · ${o.status}` })),
    ...(events.data || []).filter((e: any) => ["order_completed", "registration_completed", "checkout_open"].includes(e.event)).map((e: any) => ({ at: e.created_at, kind: "site", text: ({ order_completed: "Concluiu um pedido no site", registration_completed: "Fez o cadastro no site", checkout_open: "Abriu o checkout" } as any)[e.event] })),
    ...(convo.data || []).map((c: any) => ({ at: c.last_inbound_at || c.opened_at, kind: "whatsapp", text: "Conversa no WhatsApp" })),
  ].filter((x) => x.at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 40);
  return {
    profile: { ...brief(p), birthday_month: p.birthday_month, first_order_at: p.first_order_at, last_order_at: p.last_order_at, avg_days_between: p.avg_days_between, favorite_payment: p.favorite_payment, top_city: p.top_city, usual_weekday: p.usual_weekday, usual_hour: p.usual_hour },
    orders: orders.data || [],
    addresses: addresses.data || [],
    browsing: (events.data || []).filter((e: any) => e.event === "click" && e.label).slice(0, 15).map((e: any) => ({ at: e.created_at, label: e.label })),
    timeline,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "GET") return reply(req, { ok: false, error: "method_not_allowed" }, 405);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return reply(req, { ok: false, error: "server_config" }, 500);
  const origin = req.headers.get("origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin)) return reply(req, { ok: false, error: "origin_not_allowed" }, 403);
  const auth = (await verifyAdminRequest(req)).status;
  if (auth === "not_configured") return reply(req, { ok: false, error: "admin_auth_not_configured" }, 503);
  if (auth !== "valid") return reply(req, { ok: false, error: "admin_code_invalid" }, 401);

  const url = new URL(req.url);
  const action = String(url.searchParams.get("action") || "");
  const now = new Date().toISOString();
  const today = dayKey(now);
  const period = resolvePeriod(url.searchParams.get("from"), url.searchParams.get("to"), today);
  try {
    if (action === "live") {
      const orders = await loadOrders(addDays(today, -8));
      return reply(req, { ok: true, generated_at: now, ...liveReport({ orders, now }) });
    }
    if (action === "sales") {
      const [orders, items, products] = await Promise.all([loadOrders(period.prev_from), loadItems(period.prev_from), loadProducts()]);
      return reply(req, { ok: true, generated_at: now, ...salesReport({ orders, items, products, period }) });
    }
    if (action === "products") {
      const since = [period.from, addDays(today, -60)].sort()[0];
      const [orders, items, products] = await Promise.all([loadOrders(since), loadItems(since), loadProducts()]);
      return reply(req, { ok: true, generated_at: now, ...productsReport({ orders, items, products, period, today }) });
    }
    if (action === "customers") {
      const [profiles, orders, repurchase] = await Promise.all([
        loadProfiles(), loadOrders(period.from),
        fetchAll((a, b) => db.from("marketing_repurchase_state_v1").select("status").range(a, b)),
      ]);
      return reply(req, { ok: true, generated_at: now, ...customersReport({ profiles, orders, period, repurchase }) });
    }
    if (action === "operations") {
      const [orders, separations, stops] = await Promise.all([
        loadOrders(period.from),
        fetchAll((a, b) => db.from("order_separation_completions_v1").select("missing_items,completed_at,created_at").gte("created_at", startIso(period.from)).range(a, b)),
        fetchAll((a, b) => db.from("ops_delivery_stops").select("failure_reason,failed_at,created_at").gte("created_at", startIso(period.from)).range(a, b)),
      ]);
      return reply(req, { ok: true, generated_at: now, ...operationsReport({ orders, separations, stops, period }) });
    }
    if (action === "behavior") {
      const events = await fetchAll((a, b) => db.from("site_events_v1").select("visitor_id,session_id,event,label,props,referrer_host,utm,created_at").gte("created_at", startIso(period.from)).range(a, b), 50000);
      return reply(req, { ok: true, generated_at: now, ...behaviorReport({ events, period }) });
    }
    if (action === "segment") {
      const segment = String(url.searchParams.get("segment") || "");
      if (!SEGMENTS.has(segment)) return reply(req, { ok: false, error: "invalid_segment" }, 400);
      const rows = await fetchAll((a, b) => db.from("customer_profile_v1").select("*").eq("segment", segment).range(a, b));
      const list = rows.map(brief).sort((a: any, b: any) => b.total_spent - a.total_spent);
      return reply(req, { ok: true, segment, total: list.length, customers: list.slice(0, 300) });
    }
    if (action === "customer") {
      const id = uuid(url.searchParams.get("id"));
      if (!id) return reply(req, { ok: false, error: "invalid_customer" }, 400);
      const card = await customerCard(id);
      return card ? reply(req, { ok: true, ...card }) : reply(req, { ok: false, error: "customer_not_found" }, 404);
    }
    return reply(req, { ok: false, error: "invalid_action" }, 400);
  } catch (error) {
    console.error("admin_reports_failed", action, String((error as any)?.message || error).slice(0, 200));
    return reply(req, { ok: false, error: "report_failed" }, 500);
  }
});
