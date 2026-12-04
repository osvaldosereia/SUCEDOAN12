// App do entregador: acesso pelo link pessoal e a mesa de entregas (busca pelo código do pedido).
import { mountOrderDesk } from "./order-desk.js?v=2";

(() => {
  "use strict";
  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const endpoint = base + "/functions/v1/delivery-ops-v1";
  const TOKEN_KEY = "dona-antonia-delivery-driver-token";
  const $ = (id) => document.getElementById(id);
  const state = { token: "", mounted: false };

  function tokenFromHash() {
    const hash = String(window.location.hash || "").replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const token = params.get("token") || params.get("t") || hash;
    return /^[A-Za-z0-9_-]{40,60}$/.test(token) ? token : "";
  }

  function setAccessState(title, message, retry = false) {
    $("driver-access").hidden = false;
    $("driver-main").hidden = true;
    $("driver-access-title").textContent = title;
    $("driver-access-message").textContent = message;
    $("driver-retry").hidden = !retry;
  }

  async function send(action, init) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    init.headers = { apikey: key, authorization: "Bearer " + state.token, ...(init.headers || {}) };
    init.cache = "no-store";
    const response = await fetch(url.toString(), init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error || "delivery_request_failed");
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

  async function load() {
    if (!state.token) return;
    $("driver-retry").disabled = true;
    try {
      const me = await call("desk_me", {});
      $("driver-name").textContent = me.who || "Entregador";
      $("driver-access").hidden = true;
      $("driver-main").hidden = false;
      if (!state.mounted) {
        state.mounted = true;
        // O celular do entregador está na porta do cliente: só aqui existe o botão "Atualizar o localizador" (GPS).
        mountOrderDesk($("desk-root"), { call, upload, canSaveLocation: true });
      }
    } catch (error) {
      if (["driver_access_invalid", "driver_access_revoked"].includes(error.message)) {
        try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* sem armazenamento */ }
        state.token = "";
        setAccessState("Acesso inválido", "Este link venceu ou foi encerrado. Peça um novo link à loja.");
      } else if (error.status) setAccessState("Não foi possível abrir", "Tente de novo em instantes.", true);
      else setAccessState("Sem conexão", "Verifique a internet e tente novamente.", true);
    } finally { $("driver-retry").disabled = false; }
  }

  $("driver-retry").addEventListener("click", load);
  const incoming = tokenFromHash();
  if (incoming) {
    state.token = incoming;
    try { localStorage.setItem(TOKEN_KEY, incoming); } catch (_) { /* sem armazenamento */ }
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  } else {
    try { state.token = localStorage.getItem(TOKEN_KEY) || ""; } catch (_) { /* sem armazenamento */ }
  }
  if (state.token) load();
  else setAccessState("Ative o acesso", "Abra o link que a loja enviou pelo WhatsApp. Depois disso, este celular continua com acesso por 30 dias.");
})();
