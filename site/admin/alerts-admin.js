// Seção "Alertas" do Admin: lista os avisos do sistema (primeiro tipo: cesta entregue) e marca como lidos.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const endpoint = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/delivery-ops-v1";
  const $ = (id) => document.getElementById(id);
  const state = { kind: "", loading: false };
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const KIND_LABELS = { delivery_completed: "Cesta entregue" };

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

  function whenLabel(value) {
    const time = Date.parse(value);
    if (!Number.isFinite(time)) return "";
    return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Cuiaba", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(time));
  }

  function setBadge(count) {
    const badge = $("alerts-unread-badge");
    if (!badge) return;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = !(count > 0);
  }

  function render(alerts) {
    const list = $("alerts-list");
    if (!list) return;
    if (!alerts.length) { list.innerHTML = '<li class="alerts-empty">Nenhum alerta por enquanto.</li>'; return; }
    list.innerHTML = alerts.map((alert) => `<li class="alerts-item${alert.read_at ? "" : " is-unread"}" data-severity="${esc(alert.severity)}">
      <div class="alerts-item-head"><strong>${esc(alert.title)}</strong><time datetime="${esc(alert.created_at)}">${esc(whenLabel(alert.created_at))}</time></div>
      ${alert.body ? `<p>${esc(alert.body)}</p>` : ""}
      <small>${esc(KIND_LABELS[alert.kind] || alert.kind)}</small>
    </li>`).join("");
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

  async function markAllRead() {
    try {
      await send("admin_alerts_read", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      await load();
    } catch (_) {
      const message = $("alerts-message");
      if (message) message.textContent = "Não foi possível marcar como lido.";
    }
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
    }
    if (event.target.closest?.("#alerts-mark-read")) void markAllRead();
  });
  document.addEventListener("dona-admin-ready", () => { void refreshBadge(); setInterval(refreshBadge, 60000); });

  window.DonaAlertsAdmin = { load };
})();
