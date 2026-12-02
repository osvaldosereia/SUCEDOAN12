(() => {
  "use strict";
  // Cartão "Voz da Ana" (Admin › WhatsApp › ANA): ouvir as vozes masculinas e escolher qual a Ana usa nas respostas em áudio.
  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let host = null;
  let player = null;
  let state = { current: "", voices: [], busy: "" };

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

  function render(message) {
    host.innerHTML = `<div class="ana-switches-head"><h3>Voz da Ana</h3><p>Ouça e escolha a voz das respostas em áudio. Vale para todos os clientes.</p></div>` +
      state.voices.map((voice) => {
        const active = voice.key === state.current;
        const busy = state.busy === voice.key;
        return `<div class="ana-switch-row"><div class="ana-switch-text"><strong>${esc(voice.label)}${active ? " · em uso" : ""}</strong><span>${esc(voice.hint)}</span></div>` +
          `<button type="button" class="button button-outline" data-voice-play="${esc(voice.key)}" ${state.busy ? "disabled" : ""}>${busy ? "Gerando…" : "▶ Ouvir exemplo"}</button>` +
          `<button type="button" class="button ${active ? "button-outline" : "button-primary"}" data-voice-use="${esc(voice.key)}" ${active || state.busy ? "disabled" : ""}>${active ? "Em uso" : "Usar esta voz"}</button></div>`;
      }).join("") + `<p class="ana-switches-msg" role="status" aria-live="polite">${esc(message || "")}</p>`;
  }

  async function load() {
    if (!host) return;
    try {
      const data = await call("whatsapp_ana_voice");
      state = { current: data.current, voices: data.voices || [], busy: "" };
      render();
    } catch (error) { host.innerHTML = `<p class="admin-muted">${esc(error.message)}</p>`; }
  }

  async function play(key) {
    state.busy = key; render("Gerando o exemplo…");
    try {
      const data = await call("whatsapp_ana_voice_sample", { voice: key });
      if (player) player.pause();
      player = new Audio("data:" + (data.mime || "audio/mpeg") + ";base64," + data.audio_base64);
      state.busy = ""; render("Tocando: " + (state.voices.find((v) => v.key === key)?.label || key));
      await player.play();
    } catch (error) { state.busy = ""; render(error.message || "Não foi possível tocar o exemplo."); }
  }

  async function use(key) {
    const label = state.voices.find((v) => v.key === key)?.label || key;
    if (!window.confirm(`Usar a voz ${label} nas respostas em áudio da Ana para todos os clientes?`)) return;
    state.busy = key; render("Salvando…");
    try {
      const data = await call("whatsapp_ana_voice_set", { voice: key });
      state = { current: data.current, voices: data.voices || state.voices, busy: "" };
      render("Pronto. A Ana usa a voz " + label + " a partir da próxima resposta em áudio.");
    } catch (error) { state.busy = ""; render(error.message); }
  }

  function onClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    const playButton = target?.closest("[data-voice-play]");
    const useButton = target?.closest("[data-voice-use]");
    if (playButton && !playButton.disabled) play(playButton.dataset.voicePlay);
    else if (useButton && !useButton.disabled) use(useButton.dataset.voiceUse);
  }

  function init() {
    const panel = document.getElementById("whatsapp-section-ana");
    if (!panel || host) return;
    host = document.createElement("section");
    host.className = "ana-switches ana-voice";
    const anchor = document.getElementById("whatsapp-ana-status");
    panel.insertBefore(host, anchor || panel.firstChild);
    host.addEventListener("click", onClick);
    host.textContent = "Carregando…";
    document.getElementById("whatsapp-section-tab-ana")?.addEventListener("click", load);
    if (!panel.hidden) load();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
