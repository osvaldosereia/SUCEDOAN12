// Organização do Admin: seis áreas (Hoje, WhatsApp, Produtos, Clientes, Dinheiro, Ajustes), cada uma com as suas telas.
// Aqui só tem navegação e o resumo do dia. Cada tela continua no seu próprio módulo, aberta pelo mesmo botão de sempre (.nav-tab).
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const groups = [...document.querySelectorAll("[data-area-group]")];
  const areaButtons = [...document.querySelectorAll("[data-area]")];
  const moreButton = $("area-more");
  const sheet = $("area-more-sheet");
  const lastView = {};
  let currentArea = "hoje";
  let summary = null;
  let tasks = 0;
  let loading = false;
  let loadedAt = 0;

  const tabOf = (view) => document.querySelector(`.nav-tab[data-view="${view}"]`);
  // Abre pelo próprio botão da tela, para valer tudo o que já é ligado nele.
  const openView = (view) => tabOf(view)?.click();

  // ---------- áreas ----------

  function openArea(area) {
    const tabs = [...(groups.find((group) => group.dataset.areaGroup === area)?.querySelectorAll(".nav-tab") || [])];
    // Tocar na área em que já se está volta para a primeira tela dela.
    const view = area === currentArea ? tabs[0]?.dataset.view : lastView[area] || tabs[0]?.dataset.view;
    openView(view);
  }

  function shown(view) {
    const group = tabOf(view)?.closest("[data-area-group]");
    if (!group) return;
    currentArea = group.dataset.areaGroup;
    lastView[currentArea] = view;
    groups.forEach((item) => { item.hidden = item !== group; });
    document.querySelector(".area-tabs")?.classList.toggle("is-single", group.querySelectorAll(".nav-tab").length < 2);
    areaButtons.forEach((button) => {
      const active = button.dataset.area === currentArea;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
    });
    moreButton?.classList.toggle("active", ["dinheiro", "ajustes"].includes(currentArea));
    closeSheet();
    tabOf(view).scrollIntoView({ block: "nearest", inline: "center" });
    window.scrollTo(0, 0);
    if (view === "overview" && Date.now() - loadedAt > 30000) loadToday();
  }

  // O número de cada área é a soma dos avisos das telas dela (Alertas, Cestas).
  function syncBadges() {
    groups.forEach((group) => {
      const total = [...group.querySelectorAll(".alerts-badge:not([hidden]), .nav-alert-badge")].reduce((sum, node) => sum + (parseInt(node.textContent, 10) || 0), 0);
      const badge = document.querySelector(`[data-area="${group.dataset.areaGroup}"] .area-badge`);
      if (!badge) return;
      const text = total > 99 ? "99+" : String(total);
      if (badge.textContent !== text) badge.textContent = text;
      badge.hidden = !total;
      badge.setAttribute("aria-label", total === 1 ? "1 aviso" : text + " avisos");
    });
    if (summary) renderToday();
  }

  // ---------- "Mais" no celular ----------

  function closeSheet() {
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    moreButton.setAttribute("aria-expanded", "false");
  }

  function toggleSheet() {
    if (!sheet.hidden) { closeSheet(); return; }
    sheet.innerHTML = ["dinheiro", "ajustes"].map((area) => {
      const group = groups.find((item) => item.dataset.areaGroup === area);
      return `<p>${esc(group.querySelector(".nav-group-label").textContent)}</p>` + [...group.querySelectorAll(".nav-tab")].map((tab) =>
        `<button type="button" data-sheet-view="${esc(tab.dataset.view)}">${tab.innerHTML}</button>`).join("");
    }).join("");
    sheet.hidden = false;
    moreButton.setAttribute("aria-expanded", "true");
    sheet.querySelector("button")?.focus({ preventScroll: true });
  }

  // ---------- Hoje ----------

  async function request(path, options) {
    const response = await fetch(base + path, {
      cache: "no-store",
      ...options,
      headers: { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", "Content-Type": "application/json" },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "summary_failed");
    return data;
  }

  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

  function pendingItems() {
    const items = [];
    if ($("storefront-maintenance-control")?.dataset.enabled === "true") items.push(["A loja está fechada para manutenção", "Os clientes não conseguem pedir pelo site.", "settings", "Abrir Ajustes"]);
    if (summary.human_waiting) items.push([plural(summary.human_waiting, "cliente espera", "clientes esperam") + " resposta de uma pessoa", "Mandaram mensagem no WhatsApp nas últimas 24 horas.", "whatsapp", "Abrir WhatsApp"]);
    const baskets = tabOf("baskets")?.querySelector(".nav-alert-badge");
    if (baskets) items.push([baskets.dataset.level === "danger" ? "Tem produto em falta nas cestas" : "Tem produto das cestas perto de vencer", String(baskets.getAttribute("aria-label") || "").replace(/^Cestas: /, "").replace(/^./, (ch) => ch.toUpperCase()), "baskets", "Ver cestas"]);
    if (tasks) items.push([plural(tasks, "tarefa para fazer", "tarefas para fazer"), "O passo a passo de cada uma está em Alertas.", "alerts", "Ver tarefas"]);
    return items;
  }

  function renderToday() {
    const steps = [
      ["new", summary.new_orders, "Novos", "Confirmar"],
      ["separating", summary.separating, "Para separar", "Separar"],
      ["delivery", summary.deliver_today, "Para entregar hoje", "Ver entregas"],
    ];
    const stepsHtml = steps.map(([key, count, title, action]) =>
      `<button type="button" class="today-step" data-today-step="${key}"><span>${title}</span><strong>${esc(count)}</strong><em>${action}</em></button>`).join("");
    if ($("today-steps").innerHTML !== stepsHtml) $("today-steps").innerHTML = stepsHtml;
    const items = pendingItems();
    const html = items.length
      ? "<h3>Precisa de você</h3>" + items.map(([title, text, view, action]) =>
        `<div class="today-item"><p><strong>${esc(title)}</strong><span>${esc(text)}</span></p><button type="button" class="button button-outline" data-today-view="${view}">${action}</button></div>`).join("")
      : "<h3>Nada pendente agora</h3>";
    const box = $("today-pending");
    box.hidden = false;
    box.classList.toggle("is-clear", !items.length);
    if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
  }

  async function loadToday() {
    if (loading || !$("today-steps") || $("admin-app")?.hidden) return;
    loading = true;
    const button = $("today-reload");
    button.disabled = true;
    $("today-date").textContent = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Cuiaba", weekday: "long", day: "numeric", month: "long" }).format(new Date()).replace(/^./, (ch) => ch.toUpperCase());
    try {
      const [today, alerts] = await Promise.all([
        request("site-admin-v1", { method: "POST", body: JSON.stringify({ action: "today_summary" }) }),
        // As tarefas vêm da mesma lista da tela Alertas; se falhar, o resumo aparece sem elas.
        request("delivery-ops-v1?action=admin_alerts&kind=task&details=0", { method: "GET" }).catch(() => ({ alerts: [] })),
      ]);
      summary = today;
      tasks = (alerts.alerts || []).filter((alert) => !alert.read_at).length;
      loadedAt = Date.now();
      renderToday();
    } catch (_) {
      if (!summary) $("today-steps").innerHTML = '<p class="form-message error">Não foi possível carregar o resumo. Toque em Atualizar.</p>';
    } finally {
      loading = false;
      button.disabled = false;
    }
  }

  function openStep(step) {
    if (step === "delivery") { openView("delivery"); return; }
    openView("orders");
    document.querySelector(`[data-order-stage="${step}"]`)?.click();
  }

  // ---------- ligações ----------

  areaButtons.forEach((button) => button.addEventListener("click", () => openArea(button.dataset.area)));
  moreButton?.addEventListener("click", (event) => { event.stopPropagation(); toggleSheet(); });
  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-sheet-view],[data-today-view],[data-today-step],[data-settings-go]");
    if (!target) { if (!event.target.closest("#area-more-sheet")) closeSheet(); return; }
    if (target.dataset.sheetView) openView(target.dataset.sheetView);
    else if (target.dataset.todayView) {
      openView(target.dataset.todayView);
      if (target.dataset.todayView === "whatsapp") $("whatsapp-section-tab-conversations")?.click();
    }
    else if (target.dataset.todayStep) openStep(target.dataset.todayStep);
    else if (target.dataset.settingsGo === "printers") $("orders-printers-open")?.click();
    else if (target.dataset.settingsGo === "ana") { openView("whatsapp"); $("whatsapp-section-tab-ana")?.click(); }
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !sheet?.hidden) { closeSheet(); moreButton.focus(); } });
  $("today-reload")?.addEventListener("click", loadToday);

  const nav = document.querySelector(".area-tabs");
  if (nav) new MutationObserver(syncBadges).observe(nav, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden", "data-level"] });
  const maintenance = $("storefront-maintenance-control");
  if (maintenance) new MutationObserver(() => { if (summary) renderToday(); }).observe(maintenance, { attributes: true, attributeFilter: ["data-enabled"] });
  const app = $("admin-app");
  if (app) {
    if (app.hidden) new MutationObserver((_, observer) => { if (!app.hidden) { observer.disconnect(); loadToday(); } }).observe(app, { attributes: true, attributeFilter: ["hidden"] });
    else loadToday();
  }
  window.setInterval(() => { if (!document.hidden && currentArea === "hoje" && lastView.hoje !== "orders" && lastView.hoje !== "delivery") loadToday(); }, 120000);

  window.DonaPainelAdmin = { shown, loadToday };
})();
