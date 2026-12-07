(() => {
  "use strict";

  // Rastreio de navegação da Dona Antônia. Tudo fica no nosso próprio sistema (nada vai para pixels de terceiros).
  // Guarda: páginas vistas, de onde a pessoa veio, cliques em botões e links, passos do checkout e tempo na página.
  // Nunca guarda: o que é digitado nos campos, telefone, CPF, endereço ou senhas.
  const config = window.DONA_SITE_CONFIG || {};
  const ENDPOINT = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/site-track-v1";
  const KEYS = { visitor: "dona-visitor-v1", session: "dona-session-v1", off: "dona-track-off", ack: "dona-privacy-ack-v1", first: "dona-first-touch-v1" };
  const PRIVATE_AREAS = "#customer-registration, #customer-card, #customer-document-verification, .customer-address-book";
  const MAX_EVENTS_PER_PAGE = 80;
  const FLUSH_MS = 4000;

  const store = {
    get(area, key) { try { return window[area].getItem(key); } catch (_) { return null; } },
    set(area, key, value) { try { window[area].setItem(key, value); } catch (_) { /* navegador bloqueou o armazenamento */ } },
  };

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }

  const isBot = /bot|crawl|spider|headless|lighthouse/i.test(navigator.userAgent || "") || navigator.webdriver === true;
  const enabled = () => !isBot && navigator.doNotTrack !== "1" && store.get("localStorage", KEYS.off) !== "1";

  function visitorId() {
    let id = store.get("localStorage", KEYS.visitor);
    if (!id) { id = uuid(); store.set("localStorage", KEYS.visitor, id); }
    return id;
  }
  function sessionId() {
    let id = store.get("sessionStorage", KEYS.session);
    if (!id) { id = uuid(); store.set("sessionStorage", KEYS.session, id); }
    return id;
  }

  // Origem da visita: vale a primeira da sessão (link do WhatsApp, Instagram, Google…).
  function firstTouch() {
    const saved = store.get("sessionStorage", KEYS.first);
    if (saved) { try { return JSON.parse(saved); } catch (_) { /* refaz abaixo */ } }
    const params = new URLSearchParams(location.search);
    const utm = {};
    ["source", "medium", "campaign", "content"].forEach((name) => { const v = params.get("utm_" + name); if (v) utm[name] = v.slice(0, 60); });
    const touch = { referrer: document.referrer || "", utm };
    store.set("sessionStorage", KEYS.first, JSON.stringify(touch));
    return touch;
  }

  let queue = [];
  let sent = 0;
  let timer = 0;

  function payload(events) {
    const touch = firstTouch();
    return JSON.stringify({ visitor_id: visitorId(), session_id: sessionId(), referrer: touch.referrer, utm: touch.utm, events });
  }

  function flush(final) {
    window.clearTimeout(timer);
    timer = 0;
    if (!queue.length || !ENDPOINT.startsWith("https://")) { queue = []; return; }
    const body = payload(queue.splice(0, queue.length));
    try {
      if (final && navigator.sendBeacon) { navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "text/plain;charset=UTF-8" })); return; }
      fetch(ENDPOINT, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain;charset=UTF-8" } }).catch(() => {});
    } catch (_) { /* rastreio nunca pode atrapalhar o site */ }
  }

  function track(event, props, label) {
    if (!enabled() || sent >= MAX_EVENTS_PER_PAGE) return;
    sent += 1;
    queue.push({ event, path: location.pathname, label: label || "", props: props || {} });
    if (queue.length >= 12) flush(false);
    else if (!timer) timer = window.setTimeout(() => flush(false), FLUSH_MS);
  }

  function pageView() {
    const hash = String(location.hash || "").replace(/^#/, "");
    track("page_view", /^[a-z0-9_-]{1,40}$/i.test(hash) ? { section: hash } : {});
  }

  function labelOf(element) {
    if (element.closest(PRIVATE_AREAS)) return "(cadastro)";
    const text = element.getAttribute("aria-label") || element.innerText || element.textContent || "";
    return text.replace(/\s+/g, " ").trim().slice(0, 60);
  }

  document.addEventListener("click", (event) => {
    if (!enabled()) return;
    const origin = event.target && event.target.closest ? event.target : null;
    if (!origin || origin.closest("input, textarea, select")) return;
    const element = origin.closest("button, a, summary, [role='button']");
    if (!element) return;
    const props = {};
    const row = element.closest("[data-product-row]");
    if (row && row.dataset.productRow) props.product_id = String(row.dataset.productRow).slice(0, 60);
    const section = element.closest("[id]");
    if (section && section.id && /^[a-z0-9_-]{1,40}$/i.test(section.id)) props.section = section.id;
    if (element.id && /^[a-z0-9_-]{1,40}$/i.test(element.id)) props.target = element.id;
    track("click", props, labelOf(element));
    if (/checkout/i.test(element.id || "")) track("checkout_open", {});
    if (element.id === "confirm-order") track("checkout_submit", {});
  }, true);

  window.addEventListener("hashchange", pageView);
  window.addEventListener("popstate", pageView);

  let visibleSince = Date.now();
  let visibleSeconds = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      visibleSeconds += (Date.now() - visibleSince) / 1000;
      if (visibleSeconds >= 3) track("time_on_page", { seconds: Math.round(visibleSeconds) });
      visibleSeconds = 0;
      flush(true);
    } else {
      visibleSince = Date.now();
    }
  });
  window.addEventListener("pagehide", () => flush(true));

  // Aviso curto de privacidade, uma vez por aparelho.
  function showNotice() {
    if (store.get("localStorage", KEYS.ack) === "1" || !enabled() || document.getElementById("privacy-notice")) return;
    const box = document.createElement("div");
    box.id = "privacy-notice";
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", "Aviso de privacidade");
    box.innerHTML =
      '<p>Usamos dados de navegação, só no nosso sistema, para melhorar o site e suas ofertas. Não vendemos seus dados. ' +
      '<a href="/site/privacidade.html">Saiba mais</a></p>' +
      '<div><button type="button" data-privacy="ok">Entendi</button><button type="button" data-privacy="off">Não quero ser rastreado</button></div>';
    const style = document.createElement("style");
    style.textContent =
      "#privacy-notice{position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483000;max-width:560px;margin:0 auto;padding:12px 14px;" +
      "background:#fff;color:#2b2420;border:1px solid #e3d9cd;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.18);font:14px/1.4 system-ui,sans-serif}" +
      "#privacy-notice p{margin:0 0 10px}#privacy-notice a{color:#7e3029;font-weight:700}" +
      "#privacy-notice div{display:flex;gap:8px;flex-wrap:wrap}" +
      "#privacy-notice button{padding:8px 14px;border-radius:10px;border:1px solid #7e3029;background:#7e3029;color:#fff;font:inherit;font-weight:700;cursor:pointer}" +
      "#privacy-notice button[data-privacy=off]{background:#fff;color:#7e3029}";
    document.head.appendChild(style);
    box.addEventListener("click", (event) => {
      const choice = event.target && event.target.dataset && event.target.dataset.privacy;
      if (!choice) return;
      store.set("localStorage", KEYS.ack, "1");
      if (choice === "off") { store.set("localStorage", KEYS.off, "1"); queue = []; }
      box.remove();
      style.remove();
    });
    document.body.appendChild(box);
  }

  window.DonaTrack = {
    visitorId,
    enabled,
    event: track,
    optOut() { store.set("localStorage", KEYS.off, "1"); queue = []; },
    optIn() { try { window.localStorage.removeItem(KEYS.off); } catch (_) { /* sem armazenamento */ } },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { pageView(); showNotice(); });
  else { pageView(); showNotice(); }
})();
