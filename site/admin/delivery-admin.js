// Aba "Entregas" do Admin: a mesa de entregas (busca pelo código do pedido, igual ao app do entregador).
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const endpoint = base + "/functions/v1/delivery-ops-v1";
  const $ = (id) => document.getElementById(id);
  const state = { desk: null, deskLoading: null };

  async function send(action, init) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    init.headers = { apikey: key, "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", ...(init.headers || {}) };
    init.cache = "no-store";
    const response = await fetch(url.toString(), init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error || "delivery_operation_failed");
      error.status = response.status;
      throw error;
    }
    return data;
  }
  const call = (action, payload) => send(action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {}) });
  function upload(action, fields, file) {
    const body = new FormData();
    Object.entries(fields || {}).forEach(([name, value]) => body.append(name, value));
    if (file) body.append(file.name, file.blob, file.filename);
    return send(action, { method: "POST", body });
  }

  // ---------- mesa de entregas ----------
  function mountDesk() {
    if (state.desk) return Promise.resolve(state.desk);
    if (!state.deskLoading) {
      state.deskLoading = import("../entregador/order-desk.js?v=2").then((module) => {
        state.desk = module.mountOrderDesk($("delivery-desk-root"), { call, upload });
        return state.desk;
      }).catch((error) => {
        state.deskLoading = null;
        $("delivery-desk-root").innerHTML = '<p class="delivery-empty">Não foi possível abrir a busca de pedidos. Recarregue a página.</p>';
        throw error;
      });
    }
    return state.deskLoading;
  }

  async function load() {
    await mountDesk().catch(() => null);
  }

  window.DonaDeliveryAdmin = { load };
})();
