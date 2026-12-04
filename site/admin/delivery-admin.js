// Mesa de entregas (busca pelo código do pedido): aba Entregas do Admin e página entregas.html, usada pelos entregadores.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const endpoint = base + "/functions/v1/delivery-ops-v1";
  const $ = (id) => document.getElementById(id);
  const state = { desk: null, deskLoading: null };
  const deskPage = document.body?.dataset?.adminScope === "desk";

  async function send(action, init, anonymous = false) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    init.headers = { apikey: key, ...(anonymous ? {} : { "x-admin-code": window.DonaAdminAuth?.getCode?.() || "" }), ...(init.headers || {}) };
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

  // O botão "Atualizar o localizador" lê o GPS do aparelho: só faz sentido no celular/tablet, na porta do cliente.
  const touchDevice = () => typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

  // Mesa sem login (tela de entrada da página de Entregas): o entregador só digita o código do pedido. Nada vai com credencial.
  const guestCall = (action, payload) => send(action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {}) }, true);
  function guestUpload(action, fields, file) {
    const body = new FormData();
    Object.entries(fields || {}).forEach(([name, value]) => body.append(name, value));
    if (file) body.append(file.name, file.blob, file.filename);
    return send(action, { method: "POST", body }, true);
  }
  function mountGuestDesk() {
    const root = $("public-desk-root");
    if (!root) return;
    import("../entregador/order-desk.js?v=5").then((module) => module.mountOrderDesk(root, { call: guestCall, upload: guestUpload, canSaveLocation: touchDevice() }))
      .catch(() => { root.innerHTML = '<p class="delivery-empty">Não foi possível abrir a busca de pedidos. Recarregue a página.</p>'; });
  }

  // ---------- mesa de entregas ----------
  function mountDesk() {
    if (state.desk) return Promise.resolve(state.desk);
    if (!state.deskLoading) {
      state.deskLoading = import("../entregador/order-desk.js?v=5").then((module) => {
        state.desk = module.mountOrderDesk($("delivery-desk-root"), { call, upload, canSaveLocation: touchDevice() });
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

  // Página só de Entregas: quando o login libera a tela, mostra quem entrou e monta a mesa.
  async function openDeskPage() {
    const who = $("desk-who");
    if (who) call("desk_me", {}).then((me) => { who.textContent = me.who || "Entregador"; }).catch(() => { who.textContent = "Entregador"; });
    await load();
  }
  if (deskPage) {
    mountGuestDesk();
    document.addEventListener("dona-admin-ready", () => { void openDeskPage(); });
    if ($("admin-app") && !$("admin-app").hidden) void openDeskPage();
  }

  window.DonaDeliveryAdmin = { load };
})();
