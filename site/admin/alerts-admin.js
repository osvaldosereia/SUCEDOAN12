// Seção "Alertas" do Admin: lista os avisos do sistema. O card de "cesta entregue" mostra cliente, endereço, produtos,
// prazo e quem entregou, com botões para abrir o pedido, falar com o cliente, abrir o mapa e marcar como lido.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const endpoint = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/delivery-ops-v1";
  const $ = (id) => document.getElementById(id);
  const state = { kind: "", loading: false, byId: new Map() };
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const KIND_LABELS = { delivery_completed: "Cesta entregue", task: "Tarefa", pix_prepaid: "Pix antecipado", cancel_request: "Pedido de cancelamento" };
  const money = (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value) || 0);
  const safeUrl = (value, prefix) => (typeof value === "string" && value.startsWith(prefix) ? value : "");

  async function send(action, init, params) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    Object.entries(params || {}).forEach(([name, value]) => { if (value) url.searchParams.set(name, value); });
    init.headers = { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", ...(init.headers || {}) };
    init.cache = "no-store";
    const response = await fetch(url.toString(), init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "alerts_failed");
    return data;
  }

  const fullDate = (value) => {
    const time = Date.parse(value);
    if (!Number.isFinite(time)) return "";
    return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Cuiaba", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(time));
  };
  function agoLabel(value) {
    const minutes = Math.round((Date.now() - Date.parse(value)) / 60000);
    if (!Number.isFinite(minutes) || minutes < 0) return fullDate(value);
    if (minutes < 1) return "agora";
    if (minutes < 60) return "há " + minutes + " min";
    if (minutes < 24 * 60) return "há " + Math.floor(minutes / 60) + " h";
    return fullDate(value);
  }

  function setBadge(count) {
    const badge = $("alerts-unread-badge");
    if (!badge) return;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = !(count > 0);
  }

  function punctualityChip(info) {
    if (!info) return "";
    if (info.kind === "on_time") return '<span class="alerts-chip is-ok">No dia combinado</span>';
    if (info.kind === "late") return `<span class="alerts-chip is-bad">${info.days} dia${info.days > 1 ? "s" : ""} depois do combinado</span>`;
    if (info.kind === "early") return `<span class="alerts-chip is-warn">${info.days} dia${info.days > 1 ? "s" : ""} antes do combinado</span>`;
    return "";
  }

  function summaryText(alert) {
    const p = alert.payload || {};
    const d = alert.details || {};
    return [
      "Pedido " + (p.order_code || "") + " entregue",
      d.customer_name || p.customer_name || "",
      money(p.total) + (p.payment_label ? " · " + p.payment_label : ""),
      d.address && d.address.main ? [d.address.main, d.address.sub].filter(Boolean).join(" · ") : "",
      p.delivered_by ? "Entregue por " + p.delivered_by : "",
    ].filter(Boolean).join("\n");
  }

  function deliveryCard(alert) {
    const p = alert.payload || {};
    const d = alert.details || {};
    const code = p.order_code || alert.title;
    const name = d.customer_name || p.customer_name || "Cliente";
    const phone = d.phone_display ? `<span>${esc(d.phone_display)}</span>` : "";
    const address = d.address && d.address.main
      ? `<div><dt>Endereço</dt><dd>${esc(d.address.main)}${d.address.sub ? `<small>${esc(d.address.sub)}</small>` : ""}</dd></div>` : "";
    const planned = d.delivery_date_label ? `<div><dt>Entrega combinada</dt><dd>${esc(d.delivery_date_label)}</dd></div>` : "";
    const when = d.delivered_at || alert.created_at;
    const by = p.delivered_by ? `<small>por ${esc(p.delivered_by)}</small>` : "";
    const repeat = d.customer_orders > 1 ? `<span class="alerts-chip">${d.customer_orders}º pedido do cliente</span>` : d.customer_orders === 1 ? '<span class="alerts-chip is-new">Primeiro pedido</span>' : "";
    const warning = d.status && d.status !== "delivered" ? `<span class="alerts-chip is-bad">Agora: ${esc(d.status_label || d.status)}</span>` : "";
    const items = Array.isArray(d.items) ? d.items : [];
    const products = items.length
      ? `<details class="alerts-products"><summary>Produtos (${esc(d.item_count || items.length)})</summary><ul>${items.map((i) => `<li><b>${esc(i.quantity)}×</b> ${esc(i.name)}</li>`).join("")}</ul></details>` : "";
    const wa = safeUrl(d.whatsapp_url, "https://wa.me/");
    const maps = safeUrl(d.maps_url, "https://");
    const tel = d.phone_call ? "tel:" + String(d.phone_call).replace(/[^+\d]/g, "") : "";
    const actions = [
      alert.order_id ? '<button type="button" class="alerts-btn is-main" data-alert-act="open">📦 Ver pedido</button>' : "",
      wa ? `<a class="alerts-btn" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : "",
      tel ? `<a class="alerts-btn" href="${esc(tel)}">📞 Ligar</a>` : "",
      maps ? `<a class="alerts-btn" href="${esc(maps)}" target="_blank" rel="noopener">🧭 Mapa</a>` : "",
      '<button type="button" class="alerts-btn" data-alert-act="copy">📋 Copiar resumo</button>',
      alert.read_at ? "" : '<button type="button" class="alerts-btn is-quiet" data-alert-act="read">✓ Marcar como lido</button>',
    ].join("");
    return `<li class="alerts-item is-delivery${alert.read_at ? "" : " is-unread"}" data-alert-id="${esc(alert.id)}">
      <div class="alerts-card-head">
        <span class="alerts-dot" aria-hidden="true"></span>
        <strong>Pedido ${esc(code)} entregue</strong>
        <time datetime="${esc(when)}" title="${esc(fullDate(when))}">${esc(agoLabel(when))}</time>
      </div>
      <div class="alerts-chips">
        <span class="alerts-chip is-money">${esc(money(p.total))}</span>
        ${p.payment_label ? `<span class="alerts-chip">${esc(p.payment_label)}</span>` : ""}
        ${punctualityChip(d.punctuality)}${repeat}${warning}
      </div>
      <dl class="alerts-grid">
        <div><dt>Cliente</dt><dd>${esc(name)}${phone ? `<small>${phone}</small>` : ""}</dd></div>
        ${address}${planned}
        <div><dt>Entregue</dt><dd>${esc(fullDate(when))}${by}</dd></div>
      </dl>
      ${products}
      <div class="alerts-actions">${actions}</div>
    </li>`;
  }

  // Tarefa para a equipe: o que fazer, por quê, passo a passo, texto para copiar e links úteis.
  function taskCard(alert) {
    const p = alert.payload || {};
    const done = Boolean(alert.read_at);
    const steps = Array.isArray(p.steps) ? p.steps : [];
    const links = (Array.isArray(p.links) ? p.links : []).filter((link) => safeUrl(link && link.url, "https://"));
    const copy = typeof p.copy === "string" && p.copy ? p.copy : "";
    return `<li class="alerts-item is-task${done ? " is-done" : " is-unread"}" data-alert-id="${esc(alert.id)}">
      <div class="alerts-card-head">
        <span class="alerts-dot" aria-hidden="true"></span>
        <strong>${esc(alert.title)}</strong>
        <span class="alerts-chip ${done ? "is-ok" : "is-warn"}">${done ? "Feita" : "Para fazer"}</span>
      </div>
      <p class="alerts-why">${esc(alert.body)}</p>
      ${done ? "" : `<ol class="alerts-steps">${steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>`}
      ${copy && !done ? `<pre class="alerts-copy-text">${esc(copy)}</pre>` : ""}
      <div class="alerts-actions">
        ${done ? "" : links.map((link) => `<a class="alerts-btn is-main" href="${esc(link.url)}" target="_blank" rel="noopener">${esc(link.label || "Abrir")}</a>`).join("")}
        ${copy && !done ? '<button type="button" class="alerts-btn" data-alert-act="copytext">📋 Copiar texto</button>' : ""}
        ${done ? "" : '<button type="button" class="alerts-btn is-quiet" data-alert-act="read">✓ Marcar como feita</button>'}
      </div>
    </li>`;
  }

  function genericCard(alert) {
    return `<li class="alerts-item${alert.read_at ? "" : " is-unread"}" data-severity="${esc(alert.severity)}" data-alert-id="${esc(alert.id)}">
      <div class="alerts-card-head"><span class="alerts-dot" aria-hidden="true"></span><strong>${esc(alert.title)}</strong><time datetime="${esc(alert.created_at)}">${esc(fullDate(alert.created_at))}</time></div>
      ${alert.body ? `<p>${esc(alert.body)}</p>` : ""}
      <small>${esc(KIND_LABELS[alert.kind] || alert.kind)}</small>
      ${alert.read_at ? "" : '<div class="alerts-actions"><button type="button" class="alerts-btn is-quiet" data-alert-act="read">✓ Marcar como lido</button></div>'}
    </li>`;
  }

  function render(alerts) {
    const list = $("alerts-list");
    if (!list) return;
    state.byId = new Map(alerts.map((alert) => [alert.id, alert]));
    // Tarefas pendentes primeiro (por prioridade); o resto segue do mais novo para o mais antigo.
    const rank = (alert) => (alert.kind === "task" && !alert.read_at ? (Number(alert.payload && alert.payload.priority) || 9) : 100);
    const ordered = alerts.slice().sort((a, b) => rank(a) - rank(b));
    const card = (alert) => (alert.kind === "delivery_completed" ? deliveryCard(alert) : alert.kind === "task" ? taskCard(alert) : genericCard(alert));
    list.innerHTML = alerts.length
      ? ordered.map(card).join("")
      : '<li class="alerts-empty">Nenhum alerta por enquanto.</li>';
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    const message = $("alerts-message");
    try {
      const data = await send("admin_alerts", { method: "GET" }, { kind: state.kind });
      render(data.alerts || []);
      setBadge(Number(data.unread) || 0);
      if (message) message.textContent = "";
    } catch (_) {
      if (message) message.textContent = "Não foi possível carregar os alertas. Tente de novo.";
    } finally {
      state.loading = false;
    }
  }

  async function markRead(ids) {
    try {
      await send("admin_alerts_read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids && ids.length ? { ids } : {}) });
      await load();
    } catch (_) {
      const message = $("alerts-message");
      if (message) message.textContent = "Não foi possível marcar como lido.";
    }
  }

  async function copySummary(alert, button, idleLabel) {
    try {
      await navigator.clipboard.writeText(alert.text != null ? String(alert.text) : summaryText(alert));
      button.textContent = "✓ Copiado";
    } catch (_) {
      button.textContent = "Não copiou";
    }
    setTimeout(() => { button.textContent = idleLabel || "📋 Copiar resumo"; }, 1800);
  }

  // Só o número de não lidos, para a bolinha no menu (sem abrir a lista).
  async function refreshBadge() {
    try { setBadge(Number((await send("admin_alerts", { method: "GET" }, { limit: "1" })).unread) || 0); } catch (_) { /* a bolinha só some */ }
  }

  document.addEventListener("click", (event) => {
    const filter = event.target.closest?.("[data-alert-kind]");
    if (filter) {
      state.kind = filter.dataset.alertKind || "";
      document.querySelectorAll(".alerts-filter").forEach((button) => button.classList.toggle("active", button === filter));
      void load();
      return;
    }
    if (event.target.closest?.("#alerts-mark-read")) { void markRead(); return; }
    const button = event.target.closest?.("[data-alert-act]");
    const card = button?.closest?.("[data-alert-id]");
    const alert = card ? state.byId.get(card.dataset.alertId) : null;
    if (!button || !alert) return;
    if (button.dataset.alertAct === "read") void markRead([alert.id]);
    if (button.dataset.alertAct === "copy") void copySummary(alert, button);
    if (button.dataset.alertAct === "copytext") void copySummary({ text: alert.payload && alert.payload.copy }, button, "📋 Copiar texto");
    if (button.dataset.alertAct === "open" && alert.order_id) window.DonaOrdersAdmin?.openOrder?.(alert.order_id);
  });
  document.addEventListener("dona-admin-ready", () => { void refreshBadge(); setInterval(refreshBadge, 60000); });

  window.DonaAlertsAdmin = { load };
})();
