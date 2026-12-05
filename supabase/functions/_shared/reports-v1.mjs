// Cálculos dos relatórios do Admin. Funções puras: recebem linhas do banco e devolvem números prontos para gráficos.
// Dia e hora sempre em horário de Cuiabá (UTC-4, sem horário de verão).

const CUIABA_OFFSET_MS = -4 * 3600 * 1000;
const DAY_MS = 86400000;
export const OPEN_STATUSES = ["storefront_received", "confirmed", "processing", "ready", "out_for_delivery"];

const local = (iso) => new Date(Date.parse(iso) + CUIABA_OFFSET_MS);
export const dayKey = (iso) => (Number.isFinite(Date.parse(iso)) ? local(iso).toISOString().slice(0, 10) : "");
export const hourOf = (iso) => local(iso).getUTCHours();
export const weekdayOf = (iso) => local(iso).getUTCDay();
export const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((Date.parse(to + "T12:00:00Z") - Date.parse(from + "T12:00:00Z")) / DAY_MS);
const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : 0);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const isValidOrder = (order) => order && order.status !== "cancelled" && order.source !== "system_canary";
const customerName = (order) => {
  const snap = order.customer_snapshot && typeof order.customer_snapshot === "object" ? order.customer_snapshot : {};
  return String(snap.name || snap.display_name || order.delivery_address?.customer_name || "Cliente").slice(0, 80);
};

// Período pedido (from/to em AAAA-MM-DD, inclusive) e o período anterior de mesmo tamanho.
export function resolvePeriod(from, to, today) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  let end = re.test(String(to || "")) ? to : today;
  let start = re.test(String(from || "")) ? from : addDays(end, -29);
  if (start > end) [start, end] = [end, start];
  if (daysBetween(start, end) > 365) start = addDays(end, -365);
  const length = daysBetween(start, end) + 1;
  return { from: start, to: end, days: length, prev_from: addDays(start, -length), prev_to: addDays(start, -1) };
}

const inRange = (iso, from, to) => {
  const key = dayKey(iso);
  return key && key >= from && key <= to;
};

function groupSum(rows, keyFn, valueFn = (r) => num(r.total)) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    const entry = map.get(key) || { key, orders: 0, revenue: 0 };
    entry.orders += 1;
    entry.revenue += valueFn(row);
    map.set(key, entry);
  }
  return [...map.values()].map((e) => ({ ...e, revenue: round(e.revenue) })).sort((a, b) => b.revenue - a.revenue);
}

const totals = (orders) => {
  const revenue = orders.reduce((sum, o) => sum + num(o.total), 0);
  return { orders: orders.length, revenue: round(revenue), avg_ticket: orders.length ? round(revenue / orders.length) : 0 };
};

export function marginOf(items, products) {
  let revenue = 0;
  let cost = 0;
  let covered = 0;
  let outliers = 0;
  for (const item of items) {
    const lineTotal = num(item.line_total);
    const product = products.get(item.product_id);
    const unitCost = product ? num(product.cost) : 0;
    if (!(unitCost > 0) || !(lineTotal > 0)) continue;
    const lineCost = unitCost * num(item.quantity);
    // Custo bem acima do preço de venda costuma ser unidade errada (caixa x unidade): fica fora da conta.
    if (lineCost > lineTotal * 3) { outliers += 1; continue; }
    revenue += lineTotal;
    cost += lineCost;
    covered += 1;
  }
  return {
    revenue: round(revenue), cost: round(cost), profit: round(revenue - cost),
    margin_pct: revenue > 0 ? round(((revenue - cost) / revenue) * 100, 1) : null,
    coverage_pct: items.length ? round((covered / items.length) * 100, 1) : 0, outliers,
  };
}

export function salesReport({ orders, items, products, period }) {
  const valid = orders.filter(isValidOrder);
  const current = valid.filter((o) => inRange(o.created_at, period.from, period.to));
  const previous = valid.filter((o) => inRange(o.created_at, period.prev_from, period.prev_to));
  const allCurrent = orders.filter((o) => inRange(o.created_at, period.from, period.to));
  const cancelled = allCurrent.filter((o) => o.status === "cancelled").length;

  const daily = [];
  const byDay = new Map();
  for (const order of current) {
    const key = dayKey(order.created_at);
    const entry = byDay.get(key) || { orders: 0, revenue: 0 };
    entry.orders += 1;
    entry.revenue += num(order.total);
    byDay.set(key, entry);
  }
  const prevByDay = new Map();
  for (const order of previous) {
    const key = dayKey(order.created_at);
    const entry = prevByDay.get(key) || { orders: 0, revenue: 0 };
    entry.orders += 1;
    entry.revenue += num(order.total);
    prevByDay.set(key, entry);
  }
  for (let i = 0; i < period.days; i += 1) {
    const day = addDays(period.from, i);
    const now = byDay.get(day) || { orders: 0, revenue: 0 };
    const before = prevByDay.get(addDays(period.prev_from, i)) || { orders: 0, revenue: 0 };
    daily.push({ day, orders: now.orders, revenue: round(now.revenue), prev_orders: before.orders, prev_revenue: round(before.revenue) });
  }

  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const order of current) heat[weekdayOf(order.created_at)][hourOf(order.created_at)] += 1;

  const ids = new Set(current.map((o) => o.id));
  const periodItems = items.filter((item) => ids.has(item.order_id));
  const place = (o) => {
    const a = o.delivery_address && typeof o.delivery_address === "object" ? o.delivery_address : {};
    return { neighborhood: String(a.district || a.neighborhood || "").trim(), city: String(a.city || "").trim() };
  };
  return {
    period,
    totals: totals(current),
    previous_totals: totals(previous),
    cancelled: { count: cancelled, rate_pct: allCurrent.length ? round((cancelled / allCurrent.length) * 100, 1) : 0 },
    daily,
    payments: groupSum(current, (o) => o.payment_method || "não informado"),
    sources: groupSum(current, (o) => o.source || "outro"),
    baskets: groupSum(current, (o) => o.basket_name_snapshot || "Sem cesta (avulso)").slice(0, 12),
    cities: groupSum(current, (o) => place(o).city || "não informada").slice(0, 8),
    neighborhoods: groupSum(current.filter((o) => place(o).neighborhood), (o) => place(o).neighborhood + " · " + (place(o).city || "?")).slice(0, 12),
    heatmap: heat,
    margin: marginOf(periodItems, products),
  };
}

export function liveReport({ orders, now = new Date().toISOString() }) {
  const today = dayKey(now);
  const lastWeek = addDays(today, -7);
  const hourNow = hourOf(now);
  const valid = orders.filter(isValidOrder);
  const todayOrders = valid.filter((o) => dayKey(o.created_at) === today);
  const weekAgoOrders = valid.filter((o) => dayKey(o.created_at) === lastWeek);
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, today: 0, last_week: 0 }));
  for (const o of todayOrders) hours[hourOf(o.created_at)].today += 1;
  for (const o of weekAgoOrders) hours[hourOf(o.created_at)].last_week += 1;
  const sameTimeLastWeek = weekAgoOrders.filter((o) => hourOf(o.created_at) <= hourNow);
  const open = {};
  for (const status of OPEN_STATUSES) open[status] = 0;
  for (const o of orders) if (OPEN_STATUSES.includes(o.status) && o.source !== "system_canary") open[o.status] += 1;
  const delivered = valid.filter((o) => o.delivered_at && dayKey(o.delivered_at) === today).length;
  return {
    day: today,
    today: totals(todayOrders),
    last_week_same_time: totals(sameTimeLastWeek),
    last_week_full_day: totals(weekAgoOrders),
    delivered_today: delivered,
    cancelled_today: orders.filter((o) => o.status === "cancelled" && dayKey(o.created_at) === today).length,
    open_by_status: open,
    hours,
    latest: [...valid].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 8).map((o) => ({
      id: o.id, code: o.order_number || "", name: customerName(o), total: round(num(o.total)), status: o.status,
      payment: o.payment_method || "", basket: o.basket_name_snapshot || "", created_at: o.created_at,
    })),
  };
}

export function productsReport({ orders, items, products, period, today }) {
  const current = new Set(orders.filter((o) => isValidOrder(o) && inRange(o.created_at, period.from, period.to)).map((o) => o.id));
  const rows = new Map();
  for (const item of items) {
    if (!current.has(item.order_id)) continue;
    const key = item.product_id || item.name_snapshot;
    const entry = rows.get(key) || { product_id: item.product_id || null, name: String(item.name_snapshot || "").slice(0, 100), quantity: 0, revenue: 0, profit: 0, has_cost: false };
    entry.quantity += num(item.quantity);
    entry.revenue += num(item.line_total);
    const p = products.get(item.product_id);
    const cost = p ? num(p.cost) : 0;
    if (cost > 0 && cost * num(item.quantity) <= num(item.line_total) * 3) {
      entry.profit += num(item.line_total) - cost * num(item.quantity);
      entry.has_cost = true;
    }
    rows.set(key, entry);
  }
  const list = [...rows.values()].map((r) => ({ ...r, revenue: round(r.revenue), profit: round(r.profit), quantity: round(r.quantity, 1) }));
  const sold = new Set(list.map((r) => r.product_id).filter(Boolean));
  const soldRecently = new Set();
  const horizon = addDays(today, -60);
  const orderDay = new Map(orders.filter(isValidOrder).map((o) => [o.id, dayKey(o.created_at)]));
  for (const item of items) {
    const day = orderDay.get(item.order_id);
    if (day && day >= horizon && item.product_id) soldRecently.add(item.product_id);
  }
  const offers = list.filter((r) => products.get(r.product_id)?.is_offer);
  const offersRevenue = offers.reduce((s, r) => s + r.revenue, 0);
  const totalRevenue = list.reduce((s, r) => s + r.revenue, 0);
  const stale = [...products.values()]
    .filter((p) => p.is_active && num(p.stock) > 0 && !soldRecently.has(p.id) && !sold.has(p.id))
    .map((p) => ({ id: p.id, name: String(p.name || "").slice(0, 100), stock: round(num(p.stock), 1), stock_value: round(num(p.stock) * num(p.cost)) }))
    .sort((a, b) => b.stock_value - a.stock_value);
  const limit = addDays(today, 30);
  const expiring = [...products.values()]
    .filter((p) => p.is_active && num(p.stock) > 0 && p.validity_date && String(p.validity_date).slice(0, 10) <= limit)
    .map((p) => ({ id: p.id, name: String(p.name || "").slice(0, 100), stock: round(num(p.stock), 1), validity_date: String(p.validity_date).slice(0, 10), days_left: daysBetween(today, String(p.validity_date).slice(0, 10)) }))
    .sort((a, b) => a.days_left - b.days_left);
  return {
    period,
    top_quantity: [...list].sort((a, b) => b.quantity - a.quantity).slice(0, 15),
    top_revenue: [...list].sort((a, b) => b.revenue - a.revenue).slice(0, 15),
    top_profit: list.filter((r) => r.has_cost).sort((a, b) => b.profit - a.profit).slice(0, 15),
    offers: { products: offers.length, revenue: round(offersRevenue), share_pct: totalRevenue ? round((offersRevenue / totalRevenue) * 100, 1) : 0 },
    stale: { count: stale.length, stock_value: round(stale.reduce((s, p) => s + p.stock_value, 0)), top: stale.slice(0, 15) },
    expiring: { count: expiring.length, top: expiring.slice(0, 20) },
  };
}

export function customersReport({ profiles, orders, period, repurchase = [] }) {
  const segments = new Map();
  for (const p of profiles) {
    const entry = segments.get(p.segment) || { segment: p.segment, customers: 0, revenue: 0, avg_ticket_sum: 0, with_ticket: 0, opt_in: 0 };
    entry.customers += 1;
    entry.revenue += num(p.total_spent);
    if (p.avg_ticket != null) { entry.avg_ticket_sum += num(p.avg_ticket); entry.with_ticket += 1; }
    if (p.marketing_opt_in) entry.opt_in += 1;
    segments.set(p.segment, entry);
  }
  const valid = orders.filter((o) => isValidOrder(o) && inRange(o.created_at, period.from, period.to));
  const firstOrder = new Map(profiles.map((p) => [p.customer_id, p.first_order_at]));
  let newCustomers = 0;
  let returning = 0;
  const seen = new Set();
  for (const o of valid) {
    if (!o.customer_id || seen.has(o.customer_id)) continue;
    seen.add(o.customer_id);
    if (inRange(firstOrder.get(o.customer_id) || "", period.from, period.to)) newCustomers += 1;
    else returning += 1;
  }
  const months = Array(12).fill(0);
  for (const p of profiles) if (p.birthday_month >= 1 && p.birthday_month <= 12) months[p.birthday_month - 1] += 1;
  const queue = {};
  for (const row of repurchase) queue[row.status] = (queue[row.status] || 0) + 1;
  const buyers = profiles.filter((p) => p.orders_count > 0);
  return {
    period,
    segments: [...segments.values()].map((s) => ({ segment: s.segment, customers: s.customers, revenue: round(s.revenue), avg_ticket: s.with_ticket ? round(s.avg_ticket_sum / s.with_ticket) : 0, opt_in: s.opt_in })),
    period_customers: { new: newCustomers, returning },
    repeat_rate_pct: buyers.length ? round((buyers.filter((p) => p.orders_count >= 2).length / buyers.length) * 100, 1) : 0,
    avg_days_between: round(buyers.filter((p) => p.avg_days_between).reduce((s, p, _, a) => s + num(p.avg_days_between) / a.length, 0), 1),
    top_customers: [...buyers].sort((a, b) => num(b.total_spent) - num(a.total_spent)).slice(0, 10).map(brief),
    birthday_months: months,
    birthday_known: months.reduce((s, n) => s + n, 0),
    repurchase_queue: queue,
    top_neighborhoods: topCounts(buyers.map((p) => p.top_neighborhood).filter(Boolean), 10),
    payments: topCounts(buyers.map((p) => p.favorite_payment).filter(Boolean), 6),
    baskets: topCounts(buyers.map((p) => p.favorite_basket).filter(Boolean), 8),
  };
}

export function brief(p) {
  return {
    customer_id: p.customer_id, name: String(p.name || "").slice(0, 80), phone: p.phone || "", segment: p.segment,
    orders: p.orders_count, total_spent: round(num(p.total_spent)), avg_ticket: p.avg_ticket == null ? null : round(num(p.avg_ticket)),
    days_since_last: p.days_since_last, favorite_basket: p.favorite_basket || "", neighborhood: p.top_neighborhood || "",
    next_expected_order: p.next_expected_order || null, marketing_opt_in: p.marketing_opt_in === true,
  };
}

function topCounts(values, limit) {
  const map = new Map();
  for (const v of values) map.set(v, (map.get(v) || 0) + 1);
  return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, limit);
}

export function operationsReport({ orders, separations, stops, period }) {
  const current = orders.filter((o) => inRange(o.created_at, period.from, period.to));
  const valid = current.filter(isValidOrder);
  const hours = valid.filter((o) => o.delivered_at).map((o) => (Date.parse(o.delivered_at) - Date.parse(o.created_at)) / 3600000).filter((h) => h >= 0 && h < 24 * 30);
  const seps = separations.filter((s) => inRange(s.completed_at || s.created_at, period.from, period.to));
  const missing = new Map();
  let withMissing = 0;
  for (const s of seps) {
    const list = Array.isArray(s.missing_items) ? s.missing_items : [];
    if (list.length) withMissing += 1;
    for (const m of list) {
      const key = String(m.name || "").slice(0, 100);
      if (!key) continue;
      const entry = missing.get(key) || { name: key, times: 0, value: 0 };
      entry.times += 1;
      entry.value += num(m.line_total);
      missing.set(key, entry);
    }
  }
  const cancelDays = new Map();
  const reasons = new Map();
  for (const o of current.filter((x) => x.status === "cancelled")) {
    const day = dayKey(o.cancelled_at || o.created_at);
    cancelDays.set(day, (cancelDays.get(day) || 0) + 1);
    const reason = String(o.cancel_reason || "não informado").slice(0, 60);
    reasons.set(reason, (reasons.get(reason) || 0) + 1);
  }
  const delivered = new Map();
  for (const o of valid.filter((x) => x.delivered_at)) {
    const day = dayKey(o.delivered_at);
    delivered.set(day, (delivered.get(day) || 0) + 1);
  }
  const failures = new Map();
  for (const s of stops.filter((x) => x.failure_reason && inRange(x.failed_at || x.created_at, period.from, period.to))) {
    failures.set(s.failure_reason, (failures.get(s.failure_reason) || 0) + 1);
  }
  const sorted = [...hours].sort((a, b) => a - b);
  return {
    period,
    delivery_time: {
      samples: hours.length,
      avg_hours: hours.length ? round(hours.reduce((s, h) => s + h, 0) / hours.length, 1) : null,
      median_hours: sorted.length ? round(sorted[Math.floor(sorted.length / 2)], 1) : null,
    },
    separation: {
      total: seps.length, with_missing: withMissing, missing_rate_pct: seps.length ? round((withMissing / seps.length) * 100, 1) : 0,
      top_missing: [...missing.values()].sort((a, b) => b.times - a.times).slice(0, 12).map((m) => ({ ...m, value: round(m.value) })),
    },
    cancellations: {
      total: [...cancelDays.values()].reduce((s, n) => s + n, 0),
      by_reason: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    },
    deliveries_per_day: [...delivered.entries()].sort().map(([day, count]) => ({ day, count })),
    delivery_failures: [...failures.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  };
}

export function behaviorReport({ events, period }) {
  const rows = events.filter((e) => inRange(e.created_at, period.from, period.to));
  const visitors = new Set(rows.map((e) => e.visitor_id));
  const sessions = new Set(rows.map((e) => e.session_id).filter(Boolean));
  const stage = (name) => new Set(rows.filter((e) => e.event === name).map((e) => e.visitor_id)).size;
  const sources = new Map();
  const firstSeen = new Map();
  for (const e of rows) if (!firstSeen.has(e.visitor_id)) firstSeen.set(e.visitor_id, e);
  for (const e of firstSeen.values()) {
    const utm = e.utm && typeof e.utm === "object" ? e.utm : {};
    const key = utm.source || e.referrer_host || "direto";
    sources.set(key, (sources.get(key) || 0) + 1);
  }
  const clicks = new Map();
  for (const e of rows.filter((x) => x.event === "click" && x.label && x.label !== "(cadastro)")) clicks.set(e.label, (clicks.get(e.label) || 0) + 1);
  const times = rows.filter((e) => e.event === "time_on_page").map((e) => num(e.props?.seconds)).filter((s) => s > 0);
  const daily = new Map();
  for (const e of rows) {
    const key = dayKey(e.created_at);
    const set = daily.get(key) || new Set();
    set.add(e.visitor_id);
    daily.set(key, set);
  }
  const series = [];
  for (let i = 0; i < period.days; i += 1) {
    const day = addDays(period.from, i);
    series.push({ day, visitors: (daily.get(day) || new Set()).size });
  }
  const funnel = { visitors: visitors.size, checkout_open: stage("checkout_open"), checkout_submit: stage("checkout_submit"), orders: stage("order_completed") };
  return {
    period,
    has_data: rows.length > 0,
    visitors: visitors.size,
    sessions: sessions.size,
    page_views: rows.filter((e) => e.event === "page_view").length,
    avg_seconds_on_page: times.length ? round(times.reduce((s, t) => s + t, 0) / times.length, 0) : null,
    funnel,
    conversion_pct: funnel.visitors ? round((funnel.orders / funnel.visitors) * 100, 1) : 0,
    sources: [...sources.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    top_clicks: [...clicks.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 15),
    daily: series,
  };
}
