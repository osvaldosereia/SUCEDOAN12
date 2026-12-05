// Seção "Relatórios" do Admin: abas com números em tempo quase real, gráficos desenhados na própria página (sem bibliotecas)
// e a ficha completa de cada cliente. Os dados vêm da função admin-reports-v1 (só leitura).
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const endpoint = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/admin-reports-v1";
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const money = (v) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(v) || 0);
  const int = (v) => new Intl.NumberFormat("pt-BR").format(Math.round(Number(v) || 0));
  const COLORS = ["#7e3029", "#c58a00", "#1f6b3a", "#123c78", "#8a5a9e", "#4a8c8c", "#b3261e", "#6b6258"];
  const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const SEGMENTS = {
    nunca_comprou: ["Nunca comprou", "Cadastrados que ainda não fizeram o primeiro pedido."],
    novo: ["Novos", "Primeiro pedido nos últimos 30 dias."],
    recorrente: ["Recorrentes", "Compram de novo dentro do ritmo habitual."],
    fiel: ["Fiéis", "Quatro pedidos ou mais e em dia."],
    em_risco: ["Em risco", "Passaram do ritmo habitual de compra."],
    perdido: ["Perdidos", "Muito acima do ritmo habitual sem comprar."],
  };
  const STATUS = { storefront_received: "Recebido", confirmed: "Confirmado", processing: "Em preparo", ready: "Pronto", out_for_delivery: "Saiu p/ entrega", delivered: "Entregue", cancelled: "Cancelado" };
  const PAY = { pix: "Pix", credit_card: "Cartão de crédito", cash: "Dinheiro", food_card: "Vale-alimentação", meal_card: "Vale-refeição" };
  const payLabel = (v) => PAY[v] || v || "Não informado";
  const state = { tab: "live", preset: "30", from: "", to: "", timer: 0, loading: 0, segment: "" };

  async function api(action, params) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    Object.entries(params || {}).forEach(([k, v]) => { if (v) url.searchParams.set(k, v); });
    const response = await fetch(url.toString(), { cache: "no-store", headers: { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "" } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "report_failed");
    return data;
  }

  // ---------- período ----------
  const pad = (n) => String(n).padStart(2, "0");
  const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  function periodParams() {
    const today = new Date();
    if (state.preset === "custom") return { from: state.from, to: state.to };
    if (state.preset === "month") return { from: dayStr(new Date(today.getFullYear(), today.getMonth(), 1)), to: dayStr(today) };
    const days = Number(state.preset) || 30;
    return { from: dayStr(new Date(today.getTime() - (days - 1) * 86400000)), to: dayStr(today) };
  }

  // ---------- peças visuais ----------
  const shortDay = (day) => day.slice(8, 10) + "/" + day.slice(5, 7);
  const delta = (now, before) => {
    if (!before) return now ? '<span class="rp-delta is-up">novo</span>' : "";
    const pct = ((now - before) / before) * 100;
    if (!Number.isFinite(pct) || Math.abs(pct) < 0.5) return '<span class="rp-delta">igual ao anterior</span>';
    return `<span class="rp-delta ${pct > 0 ? "is-up" : "is-down"}">${pct > 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(0)}% vs. anterior</span>`;
  };
  const kpi = (label, value, extra) => `<div class="rp-kpi"><span>${esc(label)}</span><strong>${value}</strong>${extra || ""}</div>`;
  const card = (title, body, wide) => `<section class="rp-card${wide ? " is-wide" : ""}"><h4>${esc(title)}</h4>${body}</section>`;
  const empty = (text) => `<p class="rp-empty">${esc(text || "Ainda sem dados neste período.")}</p>`;
  const insights = (list) => (list.length ? `<ul class="rp-insights">${list.map((t) => `<li>💡 ${t}</li>`).join("")}</ul>` : "");

  function bars(rows, { value = (r) => r.revenue, label = (r) => r.key || r.name || r.label, fmt = money, sub } = {}) {
    if (!rows || !rows.length) return empty();
    const max = Math.max(...rows.map((r) => Number(value(r)) || 0), 1);
    return `<ul class="rp-bars">${rows.map((r, i) => `<li><span class="rp-bar-label" title="${esc(label(r))}">${esc(label(r))}</span>
      <span class="rp-bar-track"><i style="width:${Math.max(2, (Number(value(r)) / max) * 100)}%;background:${COLORS[i % COLORS.length]}"></i></span>
      <b>${esc(fmt(value(r)))}</b>${sub ? `<small>${esc(sub(r))}</small>` : ""}</li>`).join("")}</ul>`;
  }

  function lineChart(labels, series, { fmt = int, height = 190 } = {}) {
    const W = 720, H = height, L = 46, R = 10, T = 12, B = 26;
    const all = series.flatMap((s) => s.values);
    const max = Math.max(...all, 1);
    const x = (i) => L + (labels.length <= 1 ? 0 : (i / (labels.length - 1)) * (W - L - R));
    const y = (v) => T + (1 - v / max) * (H - T - B);
    const grid = [0, 0.5, 1].map((f) => `<line x1="${L}" x2="${W - R}" y1="${y(max * f)}" y2="${y(max * f)}" class="rp-grid"/><text x="${L - 6}" y="${y(max * f) + 4}" text-anchor="end" class="rp-axis">${esc(fmt(max * f))}</text>`).join("");
    const step = Math.max(1, Math.ceil(labels.length / 8));
    const ticks = labels.map((l, i) => (i % step === 0 ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="rp-axis">${esc(l)}</text>` : "")).join("");
    const paths = series.map((s) => {
      const d = s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
      const area = s.fill ? `<path d="${d} L${x(s.values.length - 1).toFixed(1)},${y(0)} L${x(0)},${y(0)} Z" fill="${s.color}" opacity=".12"/>` : "";
      return `${area}<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.dashed ? 1.6 : 2.4}" ${s.dashed ? 'stroke-dasharray="5 4"' : ""} stroke-linejoin="round"/>`;
    }).join("");
    const legend = series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join("");
    return `<svg viewBox="0 0 ${W} ${H}" class="rp-svg" role="img">${grid}${paths}${ticks}</svg><div class="rp-legend">${legend}</div>`;
  }

  function columns(labels, series, { height = 170 } = {}) {
    const W = 720, H = height, L = 30, B = 24, T = 8;
    const max = Math.max(...series.flatMap((s) => s.values), 1);
    const slot = (W - L) / labels.length;
    const bw = slot / (series.length + 0.6);
    const rects = labels.map((_, i) => series.map((s, j) => {
      const h = (s.values[i] / max) * (H - T - B);
      return `<rect x="${(L + i * slot + j * bw + bw * 0.3).toFixed(1)}" y="${(H - B - h).toFixed(1)}" width="${(bw * 0.9).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${s.color}" opacity="${s.light ? 0.4 : 1}"><title>${esc(labels[i])}: ${esc(s.name)} ${s.values[i]}</title></rect>`;
    }).join("")).join("");
    const ticks = labels.map((l, i) => (i % 2 === 0 ? `<text x="${L + i * slot + slot / 2}" y="${H - 8}" text-anchor="middle" class="rp-axis">${esc(l)}</text>` : "")).join("");
    return `<svg viewBox="0 0 ${W} ${H}" class="rp-svg" role="img">${rects}${ticks}</svg><div class="rp-legend">${series.map((s) => `<span><i style="background:${s.color};opacity:${s.light ? 0.4 : 1}"></i>${esc(s.name)}</span>`).join("")}</div>`;
  }

  function donut(rows, { fmt = int, value = (r) => r.revenue, label = (r) => r.key || r.name } = {}) {
    if (!rows || !rows.length) return empty();
    const total = rows.reduce((s, r) => s + (Number(value(r)) || 0), 0) || 1;
    let acc = 0;
    const R = 52, C = 2 * Math.PI * R;
    const arcs = rows.map((r, i) => {
      const part = (Number(value(r)) || 0) / total;
      const dash = `${(part * C).toFixed(2)} ${(C - part * C).toFixed(2)}`;
      const off = -acc * C;
      acc += part;
      return `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="22" stroke-dasharray="${dash}" stroke-dashoffset="${off.toFixed(2)}" transform="rotate(-90 70 70)"/>`;
    }).join("");
    return `<div class="rp-donut"><svg viewBox="0 0 140 140" role="img">${arcs}<text x="70" y="75" text-anchor="middle" class="rp-donut-total">${esc(fmt(total))}</text></svg>
      <ul>${rows.map((r, i) => `<li><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(label(r))} <b>${Math.round(((Number(value(r)) || 0) / total) * 100)}%</b></li>`).join("")}</ul></div>`;
  }

  function heatmap(matrix) {
    const max = Math.max(...matrix.flat(), 1);
    const hours = Array.from({ length: 16 }, (_, i) => i + 6);
    const head = `<div class="rp-heat-row"><span></span>${hours.map((h) => `<small>${h}</small>`).join("")}</div>`;
    const rows = matrix.map((row, d) => `<div class="rp-heat-row"><span>${WEEKDAYS[d]}</span>${hours.map((h) => `<i title="${WEEKDAYS[d]} ${h}h: ${row[h]} pedido(s)" style="background:rgba(126,48,41,${(0.06 + (row[h] / max) * 0.94).toFixed(2)})">${row[h] || ""}</i>`).join("")}</div>`).join("");
    return `<div class="rp-heat">${head}${rows}</div>`;
  }

  function funnel(steps) {
    const top = Math.max(steps[0].value, 1);
    return `<ul class="rp-funnel">${steps.map((s, i) => `<li><span>${esc(s.label)}</span><i style="width:${Math.max(3, (s.value / top) * 100)}%;background:${COLORS[i]}"></i><b>${int(s.value)}</b></li>`).join("")}</ul>`;
  }

  // ---------- abas ----------
  const tabs = {
    async live() {
      const d = await api("live");
      const o = d.open_by_status || {};
      const diff = d.today.revenue - d.last_week_same_time.revenue;
      const hint = [];
      if (d.last_week_same_time.orders || d.today.orders) hint.push(`Hoje: <b>${d.today.orders}</b> pedido(s) e <b>${money(d.today.revenue)}</b>. Na mesma hora da semana passada: ${d.last_week_same_time.orders} pedido(s) e ${money(d.last_week_same_time.revenue)} (${diff >= 0 ? "+" : "−"}${money(Math.abs(diff))}).`);
      const labels = d.hours.map((h) => h.hour + "h");
      return `${insights(hint)}
        <div class="rp-kpis">${kpi("Pedidos hoje", int(d.today.orders), delta(d.today.orders, d.last_week_same_time.orders))}${kpi("Faturamento hoje", money(d.today.revenue), delta(d.today.revenue, d.last_week_same_time.revenue))}${kpi("Ticket médio", money(d.today.avg_ticket))}${kpi("Entregues hoje", int(d.delivered_today))}${kpi("Cancelados hoje", int(d.cancelled_today))}</div>
        <div class="rp-grid-2">
          ${card("Pedidos por hora (hoje × mesma semana passada)", columns(labels, [{ name: "Hoje", color: "#7e3029", values: d.hours.map((h) => h.today) }, { name: "Semana passada", color: "#7e3029", light: true, values: d.hours.map((h) => h.last_week) }]), true)}
          ${card("Fila agora", `<ul class="rp-status">${Object.keys(STATUS).filter((k) => k in o).map((k) => `<li class="${o[k] ? "has" : ""}"><span>${STATUS[k]}</span><b>${o[k]}</b></li>`).join("")}</ul>`)}
          ${card("Últimos pedidos", d.latest.length ? `<ul class="rp-list">${d.latest.map((p) => `<li><button type="button" data-open-order="${esc(p.id)}"><b>${esc(p.code)}</b> ${esc(p.name)}</button><span>${money(p.total)} · ${esc(payLabel(p.payment))}</span><em>${esc(STATUS[p.status] || p.status)}</em></li>`).join("")}</ul>` : empty())}
        </div>
        <p class="rp-foot">Atualiza sozinho a cada 20 segundos. Último cálculo: ${new Date(d.generated_at).toLocaleTimeString("pt-BR")}.</p>`;
    },

    async sales() {
      const d = await api("sales", periodParams());
      const t = d.totals, p = d.previous_totals, m = d.margin;
      const tips = [];
      const best = d.heatmap.map((row, i) => [i, row.reduce((s, n) => s + n, 0)]).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1]) tips.push(`Dia da semana mais forte: <b>${["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"][best[0]]}</b> (${best[1]} pedidos no período).`);
      if (d.payments[0]) tips.push(`Forma de pagamento que mais vende: <b>${esc(payLabel(d.payments[0].key))}</b> (${Math.round((d.payments[0].revenue / (t.revenue || 1)) * 100)}% do faturamento).`);
      if (m.margin_pct != null && m.coverage_pct >= 50) tips.push(`Margem bruta estimada: <b>${m.margin_pct.toFixed(1).replace(".", ",")}%</b> (${money(m.profit)}), calculada em ${m.coverage_pct.toFixed(0)}% dos itens que têm custo cadastrado.`);
      if (d.cancelled.rate_pct >= 15) tips.push(`Atenção: <b>${d.cancelled.rate_pct.toFixed(0)}%</b> dos pedidos do período foram cancelados.`);
      const labels = d.daily.map((x) => shortDay(x.day));
      return `${insights(tips)}
        <div class="rp-kpis">${kpi("Faturamento", money(t.revenue), delta(t.revenue, p.revenue))}${kpi("Pedidos", int(t.orders), delta(t.orders, p.orders))}${kpi("Ticket médio", money(t.avg_ticket), delta(t.avg_ticket, p.avg_ticket))}${kpi("Margem bruta", m.margin_pct == null ? "—" : m.margin_pct.toFixed(1).replace(".", ",") + "%", `<span class="rp-delta">${m.coverage_pct.toFixed(0)}% dos itens com custo</span>`)}${kpi("Cancelamentos", d.cancelled.rate_pct.toFixed(0) + "%", `<span class="rp-delta">${d.cancelled.count} pedido(s)</span>`)}</div>
        <div class="rp-grid-2">
          ${card("Faturamento por dia", lineChart(labels, [{ name: "Período", color: "#7e3029", fill: true, values: d.daily.map((x) => x.revenue) }, { name: "Período anterior", color: "#6b6258", dashed: true, values: d.daily.map((x) => x.prev_revenue) }], { fmt: (v) => "R$ " + int(v) }), true)}
          ${card("Pedidos por dia", lineChart(labels, [{ name: "Período", color: "#1f6b3a", fill: true, values: d.daily.map((x) => x.orders) }, { name: "Período anterior", color: "#6b6258", dashed: true, values: d.daily.map((x) => x.prev_orders) }]), true)}
          ${card("Forma de pagamento", donut(d.payments, { label: (r) => payLabel(r.key), fmt: money }))}
          ${card("Cestas mais vendidas", bars(d.baskets, { sub: (r) => r.orders + " pedidos" }))}
          ${card("Quando os clientes compram (dia × hora)", heatmap(d.heatmap), true)}
          ${card("Cidades", bars(d.cities, { sub: (r) => r.orders + " pedidos" }))}
          ${card("Bairros que mais compram", bars(d.neighborhoods, { sub: (r) => r.orders + " pedidos" }))}
          ${card("Origem dos pedidos", donut(d.sources, { label: (r) => r.key, value: (r) => r.orders }))}
        </div>`;
    },

    async products() {
      const d = await api("products", periodParams());
      const rowsHtml = (rows, show) => (rows.length ? `<table class="rp-table"><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${show(r)}</td></tr>`).join("")}</tbody></table>` : empty());
      const tips = [];
      if (d.expiring.count) tips.push(`<b>${d.expiring.count}</b> produto(s) com estoque vencem nos próximos 30 dias.`);
      if (d.stale.count) tips.push(`<b>${d.stale.count}</b> produto(s) ativos com estoque não saem há 60 dias (${money(d.stale.stock_value)} parados em custo).`);
      if (d.offers.products) tips.push(`As ofertas representam <b>${d.offers.share_pct.toFixed(0)}%</b> do faturamento de produtos no período.`);
      return `${insights(tips)}
        <div class="rp-grid-2">
          ${card("Mais vendidos (quantidade)", rowsHtml(d.top_quantity, (r) => int(r.quantity) + " un."))}
          ${card("Maior faturamento", rowsHtml(d.top_revenue, (r) => money(r.revenue)))}
          ${card("Maior lucro estimado", rowsHtml(d.top_profit, (r) => money(r.profit)))}
          ${card("Vencendo em 30 dias", rowsHtml(d.expiring.top, (r) => `${esc(r.validity_date.split("-").reverse().join("/"))} · ${r.days_left < 0 ? "vencido" : r.days_left + " dia(s)"} · ${int(r.stock)} un.`))}
          ${card("Parados há 60 dias (maior valor em estoque)", rowsHtml(d.stale.top, (r) => `${int(r.stock)} un. · ${money(r.stock_value)}`), true)}
        </div>`;
    },

    async customers() {
      const d = await api("customers", periodParams());
      const seg = Object.fromEntries(d.segments.map((s) => [s.segment, s]));
      const tips = [];
      if (seg.em_risco) tips.push(`<b>${seg.em_risco.customers}</b> clientes estão em risco de parar de comprar. Toque em "Em risco" para ver a lista e chamar no WhatsApp.`);
      if (seg.nunca_comprou) tips.push(`<b>${seg.nunca_comprou.customers}</b> cadastrados nunca fizeram um pedido: ótimo público para uma oferta de primeira compra.`);
      tips.push(`<b>${d.repeat_rate_pct.toFixed(0)}%</b> dos compradores já voltaram a comprar${d.avg_days_between ? `, em média a cada <b>${Math.round(d.avg_days_between)}</b> dias` : ""}.`);
      const cards = Object.keys(SEGMENTS).map((k) => {
        const s = seg[k] || { customers: 0, revenue: 0, avg_ticket: 0 };
        return `<button type="button" class="rp-seg" data-segment="${k}"><strong>${int(s.customers)}</strong><span>${SEGMENTS[k][0]}</span><small>${SEGMENTS[k][1]}</small>${s.avg_ticket ? `<em>ticket médio ${money(s.avg_ticket)}</em>` : ""}</button>`;
      }).join("");
      const q = d.repurchase_queue || {};
      const months = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
      return `${insights(tips)}
        <div class="rp-segs">${cards}</div>
        <div class="rp-grid-2">
          ${card("Clientes novos × que voltaram (no período)", donut([{ name: "Novos", n: d.period_customers.new }, { name: "Voltaram", n: d.period_customers.returning }], { value: (r) => r.n, label: (r) => r.name }))}
          ${card("Fila de recompra", `<ul class="rp-status">${[["ready", "Prontos para contato"], ["scheduled", "Agendados"], ["no_purchase", "Sem compra"], ["blocked_opt_out", "Pediram para não receber"], ["not_eligible", "Não elegíveis"]].map(([k, l]) => `<li class="${q[k] ? "has" : ""}"><span>${l}</span><b>${q[k] || 0}</b></li>`).join("")}</ul>`)}
          ${card("Melhores clientes (total gasto)", `<table class="rp-table"><tbody>${d.top_customers.map((c) => `<tr><td><button type="button" class="rp-link" data-customer="${esc(c.customer_id)}">${esc(c.name)}</button></td><td>${c.orders} pedidos · ${money(c.total_spent)}</td></tr>`).join("")}</tbody></table>`)}
          ${card("Cesta favorita dos clientes", bars(d.baskets, { value: (r) => r.count, fmt: int }))}
          ${card("Pagamento favorito", donut(d.payments, { value: (r) => r.count, label: (r) => payLabel(r.name) }))}
          ${card("Bairros com mais clientes", bars(d.top_neighborhoods, { value: (r) => r.count, fmt: int }))}
          ${card(`Aniversários cadastrados (${d.birthday_known})`, d.birthday_known ? columns(months, [{ name: "Clientes", color: "#8a5a9e", values: d.birthday_months }], { height: 140 }) : empty("O cadastro novo já pergunta o mês. Os dados vão aparecendo aqui."))}
        </div>`;
    },

    async operations() {
      const d = await api("operations", periodParams());
      const tips = [];
      if (d.separation.total) tips.push(`Faltou item em <b>${d.separation.missing_rate_pct.toFixed(0)}%</b> das separações (${d.separation.with_missing} de ${d.separation.total}).`);
      if (d.separation.top_missing[0]) tips.push(`Item que mais falta: <b>${esc(d.separation.top_missing[0].name)}</b> (${d.separation.top_missing[0].times}×).`);
      if (d.delivery_time.avg_hours != null) tips.push(`Do pedido à entrega: média de <b>${d.delivery_time.avg_hours.toFixed(1).replace(".", ",")} h</b> (${d.delivery_time.samples} entregas medidas).`);
      return `${insights(tips)}
        <div class="rp-kpis">${kpi("Tempo até a entrega", d.delivery_time.avg_hours == null ? "—" : d.delivery_time.avg_hours.toFixed(1).replace(".", ",") + " h", `<span class="rp-delta">mediana ${d.delivery_time.median_hours == null ? "—" : d.delivery_time.median_hours.toFixed(1).replace(".", ",") + " h"}</span>`)}${kpi("Separações", int(d.separation.total))}${kpi("Com falta de item", d.separation.missing_rate_pct.toFixed(0) + "%", `<span class="rp-delta">${d.separation.with_missing} separações</span>`)}${kpi("Cancelamentos", int(d.cancellations.total))}</div>
        <div class="rp-grid-2">
          ${card("Itens que mais faltaram na separação", bars(d.separation.top_missing, { value: (r) => r.times, fmt: (v) => v + "×", sub: (r) => money(r.value) }))}
          ${card("Motivos de cancelamento", bars(d.cancellations.by_reason, { value: (r) => r.count, label: (r) => r.reason, fmt: int }))}
          ${card("Entregas por dia", d.deliveries_per_day.length ? columns(d.deliveries_per_day.map((x) => shortDay(x.day)), [{ name: "Entregas", color: "#1f6b3a", values: d.deliveries_per_day.map((x) => x.count) }]) : empty("A hora da entrega só é registrada nas entregas feitas depois de hoje."))}
          ${card("Motivos de entrega não realizada", bars(d.delivery_failures, { value: (r) => r.count, label: (r) => r.reason, fmt: int }))}
        </div>`;
    },

    async behavior() {
      const d = await api("behavior", periodParams());
      if (!d.has_data) return `<p class="rp-empty rp-big">O rastreio acabou de ser ligado. Assim que os primeiros visitantes navegarem no site, os números aparecem aqui: de onde vêm, o que clicam e onde desistem do pedido.</p>`;
      const steps = [{ label: "Visitantes", value: d.funnel.visitors }, { label: "Abriram o checkout", value: d.funnel.checkout_open }, { label: "Tentaram finalizar", value: d.funnel.checkout_submit }, { label: "Pedidos concluídos", value: d.funnel.orders }];
      return `<div class="rp-kpis">${kpi("Visitantes", int(d.visitors))}${kpi("Sessões", int(d.sessions))}${kpi("Páginas vistas", int(d.page_views))}${kpi("Conversão", d.conversion_pct.toFixed(1).replace(".", ",") + "%", '<span class="rp-delta">visitantes que pediram</span>')}${kpi("Tempo médio na página", d.avg_seconds_on_page == null ? "—" : d.avg_seconds_on_page + " s")}</div>
        <div class="rp-grid-2">
          ${card("Visitantes por dia", lineChart(d.daily.map((x) => shortDay(x.day)), [{ name: "Visitantes", color: "#123c78", fill: true, values: d.daily.map((x) => x.visitors) }]), true)}
          ${card("Funil: da visita ao pedido", funnel(steps))}
          ${card("De onde vêm", donut(d.sources, { value: (r) => r.count, label: (r) => r.name }))}
          ${card("O que mais clicam", bars(d.top_clicks, { value: (r) => r.count, label: (r) => r.label, fmt: int }), true)}
        </div>`;
    },
  };

  // ---------- janelas (lista por segmento e ficha do cliente) ----------
  function dialog(html) {
    let box = $("reports-dialog");
    if (!box) {
      box = document.createElement("dialog");
      box.id = "reports-dialog";
      box.className = "rp-dialog";
      document.body.appendChild(box);
      box.addEventListener("click", (e) => { if (e.target === box || e.target.closest("[data-rp-close]")) box.close(); });
    }
    box.innerHTML = `<button type="button" class="rp-close" data-rp-close aria-label="Fechar">×</button>${html}`;
    if (!box.open) box.showModal();
    return box;
  }
  const waLink = (phone) => { const d = String(phone || "").replace(/\D/g, ""); return d ? "https://wa.me/" + d : ""; };

  async function openSegment(segment) {
    state.segment = segment;
    dialog(`<h3>${esc(SEGMENTS[segment][0])}</h3><p class="rp-empty">Carregando…</p>`);
    try {
      const d = await api("segment", { segment });
      const rows = d.customers.map((c) => `<tr><td><button type="button" class="rp-link" data-customer="${esc(c.customer_id)}">${esc(c.name || "Sem nome")}</button><small>${esc(c.neighborhood)}</small></td><td>${c.orders}</td><td>${money(c.total_spent)}</td><td>${c.days_since_last == null ? "—" : c.days_since_last + " d"}</td><td>${esc(c.favorite_basket || "—")}</td><td>${c.marketing_opt_in ? "sim" : "não"}</td><td>${waLink(c.phone) ? `<a class="rp-wa" href="${esc(waLink(c.phone))}" target="_blank" rel="noopener">WhatsApp</a>` : ""}</td></tr>`).join("");
      dialog(`<h3>${esc(SEGMENTS[segment][0])} <small>${d.total} cliente(s)${d.total > d.customers.length ? ", mostrando " + d.customers.length : ""}</small></h3><p class="rp-sub">${esc(SEGMENTS[segment][1])}</p>
        <div class="rp-actions"><button type="button" class="rp-btn" data-export="${esc(segment)}">⬇ Baixar planilha (CSV)</button></div>
        <div class="rp-scroll"><table class="rp-table is-wide"><thead><tr><th>Cliente</th><th>Pedidos</th><th>Total gasto</th><th>Sem comprar</th><th>Cesta favorita</th><th>Aceita ofertas</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`);
      dialog.last = d.customers;
    } catch (_) { dialog(`<h3>${esc(SEGMENTS[segment][0])}</h3><p class="rp-empty">Não foi possível carregar a lista.</p>`); }
  }

  function exportCsv(segment) {
    const list = dialog.last || [];
    const cell = (v) => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const lines = [["Nome", "Telefone", "Pedidos", "Total gasto", "Ticket médio", "Dias sem comprar", "Cesta favorita", "Bairro", "Aceita ofertas"].map(cell).join(";")]
      .concat(list.map((c) => [c.name, c.phone, c.orders, String(c.total_spent).replace(".", ","), String(c.avg_ticket ?? "").replace(".", ","), c.days_since_last ?? "", c.favorite_basket, c.neighborhood, c.marketing_opt_in ? "sim" : "não"].map(cell).join(";")));
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "clientes-" + segment + ".csv";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  async function openCustomer(id) {
    dialog('<p class="rp-empty">Carregando ficha…</p>');
    try {
      const d = await api("customer", { id });
      const p = d.profile;
      const wa = waLink(p.phone);
      const next = p.next_expected_order ? p.next_expected_order.split("-").reverse().join("/") : "—";
      dialog(`<h3>${esc(p.name || "Cliente")} <span class="rp-tag">${esc((SEGMENTS[p.segment] || [p.segment])[0])}</span></h3>
        <p class="rp-sub">${esc(p.phone)} · ${esc([p.neighborhood, p.top_city].filter(Boolean).join(" · ") || "sem endereço")} · ${p.marketing_opt_in ? "aceita ofertas" : "não aceita ofertas"}</p>
        <div class="rp-actions">${wa ? `<a class="rp-btn is-main" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ""}</div>
        <div class="rp-kpis is-small">${kpi("Pedidos", int(p.orders))}${kpi("Total gasto", money(p.total_spent))}${kpi("Ticket médio", p.avg_ticket == null ? "—" : money(p.avg_ticket))}${kpi("Última compra", p.days_since_last == null ? "—" : p.days_since_last + " dias atrás")}${kpi("Compra a cada", p.avg_days_between ? Math.round(p.avg_days_between) + " dias" : "—")}${kpi("Próxima prevista", next)}</div>
        <p class="rp-sub">Cesta favorita: <b>${esc(p.favorite_basket || "—")}</b> · Pagamento: <b>${esc(payLabel(p.favorite_payment))}</b> · Costuma pedir: <b>${p.usual_weekday == null ? "—" : WEEKDAYS[p.usual_weekday] + " às " + p.usual_hour + "h"}</b> · Aniversário: <b>${p.birthday_month ? ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][p.birthday_month - 1] : "não informado"}</b></p>
        <div class="rp-grid-2">
          ${card("Linha do tempo", d.timeline.length ? `<ul class="rp-timeline">${d.timeline.map((t) => `<li><time>${new Date(t.at).toLocaleDateString("pt-BR")}</time><span>${esc(t.text)}</span></li>`).join("")}</ul>` : empty())}
          ${card("Endereços", d.addresses.length ? `<ul class="rp-list">${d.addresses.map((a) => `<li><span>${esc([a.street, a.number].filter(Boolean).join(", "))} · ${esc(a.neighborhood || "")} · ${esc(a.city || "")}</span>${a.is_default ? "<em>principal</em>" : ""}</li>`).join("")}</ul>` : empty())}
          ${card("Pedidos", d.orders.length ? `<ul class="rp-list">${d.orders.slice(0, 12).map((o) => `<li><button type="button" data-open-order="${esc(o.id)}"><b>${esc(o.order_number || "")}</b> ${new Date(o.created_at).toLocaleDateString("pt-BR")}</button><span>${money(o.total)}${o.basket_name_snapshot ? " · " + esc(o.basket_name_snapshot) : ""}</span><em>${esc(STATUS[o.status] || o.status)}</em></li>`).join("")}</ul>` : empty())}
          ${card("Navegação recente no site", d.browsing.length ? `<ul class="rp-list">${d.browsing.map((b) => `<li><span>${esc(b.label)}</span><em>${new Date(b.at).toLocaleDateString("pt-BR")}</em></li>`).join("")}</ul>` : empty("Ainda sem navegação registrada para este cliente."))}
        </div>`);
    } catch (_) { dialog('<p class="rp-empty">Não foi possível abrir a ficha.</p>'); }
  }

  // ---------- controle da tela ----------
  async function render() {
    const body = $("reports-body");
    if (!body) return;
    const ticket = ++state.loading;
    window.clearTimeout(state.timer);
    body.innerHTML = '<p class="rp-empty">Carregando…</p>';
    try {
      const html = await tabs[state.tab]();
      if (ticket !== state.loading) return;
      body.innerHTML = html;
      if (state.tab === "live") state.timer = window.setTimeout(() => { if (isVisible()) refreshLive(); }, 20000);
    } catch (_) {
      if (ticket === state.loading) body.innerHTML = '<p class="rp-empty">Não foi possível carregar este relatório. Tente de novo em instantes.</p>';
    }
  }
  const isVisible = () => { const panel = document.querySelector('[data-panel="reports"]'); return Boolean(panel && !panel.hidden && state.tab === "live"); };
  async function refreshLive() {
    const ticket = ++state.loading;
    try {
      const html = await tabs.live();
      if (ticket === state.loading && state.tab === "live") { $("reports-body").innerHTML = html; state.timer = window.setTimeout(() => { if (isVisible()) refreshLive(); }, 20000); }
    } catch (_) { state.timer = window.setTimeout(() => { if (isVisible()) refreshLive(); }, 40000); }
  }

  function syncControls() {
    document.querySelectorAll("[data-report-tab]").forEach((b) => b.classList.toggle("active", b.dataset.reportTab === state.tab));
    document.querySelectorAll("[data-report-preset]").forEach((b) => b.classList.toggle("active", b.dataset.reportPreset === state.preset));
    const periodBox = $("reports-period");
    if (periodBox) periodBox.hidden = state.tab === "live";
    const custom = $("reports-custom");
    if (custom) custom.hidden = state.preset !== "custom";
  }

  document.addEventListener("click", (event) => {
    const t = event.target;
    const tabBtn = t.closest?.("[data-report-tab]");
    if (tabBtn) { state.tab = tabBtn.dataset.reportTab; syncControls(); void render(); return; }
    const presetBtn = t.closest?.("[data-report-preset]");
    if (presetBtn) { state.preset = presetBtn.dataset.reportPreset; syncControls(); if (state.preset !== "custom") void render(); return; }
    if (t.closest?.("#reports-apply")) { state.from = $("reports-from").value; state.to = $("reports-to").value; if (state.from && state.to) void render(); return; }
    const seg = t.closest?.("[data-segment]");
    if (seg) { void openSegment(seg.dataset.segment); return; }
    const cust = t.closest?.("[data-customer]");
    if (cust) { void openCustomer(cust.dataset.customer); return; }
    const exp = t.closest?.("[data-export]");
    if (exp) { exportCsv(exp.dataset.export); return; }
    const order = t.closest?.("[data-open-order]");
    if (order) {
      const dlg = $("reports-dialog");
      if (dlg && dlg.open) dlg.close();
      window.DonaAdminSetView?.("orders");
      setTimeout(() => window.DonaOrdersAdmin?.openOrder?.(order.dataset.openOrder), 400);
    }
  });

  window.DonaReportsAdmin = { load() { syncControls(); void render(); } };
})();
