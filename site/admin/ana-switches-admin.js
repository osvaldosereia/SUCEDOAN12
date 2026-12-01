(() => {
  "use strict";
  // Chaves da ANA no Admin (WhatsApp › ANA): mostra o que está ligado e liga/desliga com um clique.
  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let host = null;

  async function call(action, payload) {
    const response = await fetch(base + "/functions/v1/site-admin-v1", {
      method: "POST",
      headers: { apikey: config.publishableKey || "", "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ action }, payload || {})),
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.message || data.error || "Não foi possível falar com o servidor.");
    return data;
  }

  function stateLabel(item) {
    if (item.mode === "on") return "Ligado";
    if (item.mode === "test") return "Só em teste";
    return "Desligado";
  }

  function render(list) {
    host.innerHTML = `<div class="ana-switches-head"><h3>Recursos da ANA</h3><p>Ligue ou desligue na hora. Vale para todos os clientes.</p></div>` +
      list.map((item) => {
        const on = item.mode === "on";
        const note = item.mode === "test" ? "Hoje só os números de teste recebem." : "";
        return `<div class="ana-switch-row"><div class="ana-switch-text"><strong>${esc(item.label)}</strong><span>${esc(item.help)} ${esc(note)}</span></div>` +
          `<span class="ana-switch-state ${on ? "is-on" : "is-off"}">${stateLabel(item)}</span>` +
          `<button type="button" class="button ${on ? "button-outline" : "button-primary"}" data-switch="${esc(item.key)}" data-mode="${on ? "off" : "on"}">${on ? "Desligar" : "Ligar"}</button></div>`;
      }).join("") + `<p class="ana-switches-msg" role="status" aria-live="polite"></p>`;
  }

  async function load() {
    if (!host) return;
    try { render((await call("whatsapp_ana_switches")).switches || []); }
    catch (error) { host.innerHTML = `<p class="admin-muted">${esc(error.message)}</p>`; }
  }

  async function onClick(event) {
    const button = event.target instanceof Element ? event.target.closest("[data-switch]") : null;
    if (!button || button.disabled) return;
    const turningOn = button.dataset.mode === "on";
    const label = button.closest(".ana-switch-row")?.querySelector("strong")?.textContent || "este recurso";
    if (!window.confirm(`${turningOn ? "Ligar" : "Desligar"} "${label}" para todos os clientes agora?`)) return;
    button.disabled = true;
    try { render((await call("whatsapp_ana_switch_set", { feature: button.dataset.switch, mode: button.dataset.mode })).switches || []); }
    catch (error) { button.disabled = false; const msg = host.querySelector(".ana-switches-msg"); if (msg) msg.textContent = error.message; }
  }

  function init() {
    const panel = document.getElementById("whatsapp-section-ana");
    if (!panel || host) return;
    host = document.createElement("section");
    host.className = "ana-switches";
    const anchor = document.getElementById("whatsapp-ana-status");
    panel.insertBefore(host, anchor || panel.firstChild);
    host.addEventListener("click", onClick);
    host.textContent = "Carregando…";
    document.getElementById("whatsapp-section-tab-ana")?.addEventListener("click", load);
    document.getElementById("whatsapp-ana-refresh")?.addEventListener("click", load);
    if (!panel.hidden) load();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
