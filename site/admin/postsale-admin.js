// Aba "Pós-venda" do Admin: quem comprou em cada dia do mês, com o valor e atalhos para o cadastro,
// o pedido e a conversa. A intenção é começar o pós-venda a partir destes dados.
import { FILTERS, consentLabel, filterOrders, gapLabel, groupByDay, monthKeyOf, monthLabel, phoneHref, purchaseLabel, shiftMonth, statusLabel, summarize } from "./postsale-report.mjs?v=1";

(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const adminFunction = String(config.adminFunction || "site-admin-v1");
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const state = { month: monthKeyOf(), loadedMonth: "", orders: [], query: "", filter: "all", loadingMonth: "", error: "", requestId: 0, openDays: null, toastTimer: 0 };

  function toast(message) {
    const node = $("admin-toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => node.classList.remove("show"), 3800);
  }

  async function fetchReport(month) {
    const url = new URL(base + "/functions/v1/" + adminFunction);
    url.searchParams.set("action", "postsale_report");
    url.searchParams.set("month", month);
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "" },
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.message || data.error || "Não foi possível carregar o relatório.");
    return Array.isArray(data.orders) ? data.orders : [];
  }

  function renderSummary(all) {
    const sum = summarize(all);
    const items = [
      [plural(sum.orders, "pedido", "pedidos"), "Pedidos no mês"],
      [money(sum.total), "Vendido"],
      [plural(sum.customers, "cliente", "clientes"), "Compraram"],
      [String(sum.firstPurchases), "Primeira compra"],
      [String(sum.repeatPurchases), "Já eram clientes"],
    ];
    $("postsale-summary").innerHTML = items.map(([value, label]) => `<div><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join("");
  }

  function rowMarkup(order) {
    const purchase = purchaseLabel(order);
    const gap = gapLabel(order);
    const consent = consentLabel(order);
    const status = statusLabel(order.status);
    const call = phoneHref(order.phone);
    const meta = [
      `<span class="postsale-code">${esc(order.order_number || "")}</span>`,
      purchase ? `<span class="postsale-chip ${Number(order.nth) === 1 ? "is-first" : ""}">${esc(purchase)}</span>` : "",
      gap ? `<span class="postsale-note">${esc(gap)}</span>` : "",
      consent.text ? `<span class="postsale-chip is-${consent.kind}">${esc(consent.text)}</span>` : "",
      status ? `<span class="postsale-note">${esc(status)}</span>` : "",
    ].filter(Boolean).join("");
    const chatOk = order.conversation_id || order.phone;
    return `<li class="postsale-row">
      <div class="postsale-main"><strong class="postsale-name">${esc(order.name || "Cliente")}</strong><span class="postsale-value">${esc(money(order.total))}</span></div>
      <div class="postsale-meta">${meta}</div>
      <div class="postsale-actions">
        <button type="button" class="button button-outline" data-act="customer" data-customer="${esc(order.customer_id || "")}" ${order.customer_id ? "" : "disabled title='Compra sem cadastro de cliente'"}>Cadastro</button>
        <button type="button" class="button button-outline" data-act="order" data-order="${esc(order.id)}">Pedido</button>
        <button type="button" class="button button-outline" data-act="chat" data-order="${esc(order.id)}" ${chatOk ? "" : "disabled"}>WhatsApp</button>
        ${call ? `<a class="button button-outline" href="${esc(call)}">Ligar</a>` : ""}
      </div>
    </li>`;
  }

  function render() {
    $("postsale-month").textContent = monthLabel(state.month);
    $("postsale-next").disabled = state.month >= monthKeyOf();
    const all = state.orders;
    renderSummary(all);
    const visible = filterOrders(all, { query: state.query, filter: state.filter });
    const days = groupByDay(visible);
    const status = $("postsale-status");
    if (state.error) status.textContent = state.error;
    else if (state.loadingMonth) status.textContent = "Carregando…";
    else if (!all.length) status.textContent = "Nenhuma compra neste mês.";
    else if (!visible.length) status.textContent = "Nenhuma compra com esta busca.";
    else status.textContent = `${plural(visible.length, "compra", "compras")}${visible.length !== all.length ? " de " + all.length : ""}.`;
    if (!state.openDays) state.openDays = new Set(days.slice(0, 1).map((group) => group.day));
    $("postsale-days").innerHTML = days.map((group) => `<details class="postsale-day" data-day="${esc(group.day)}" ${state.openDays.has(group.day) ? "open" : ""}>
      <summary><span class="postsale-day-name">${esc(group.label)}</span><span class="postsale-day-meta">${esc(plural(group.orders.length, "compra", "compras"))} · <strong>${esc(money(group.total))}</strong></span></summary>
      <ul class="postsale-list">${group.orders.map(rowMarkup).join("")}</ul>
    </details>`).join("");
  }

  async function load(month = state.month) {
    state.month = month;
    state.loadingMonth = month;
    state.error = "";
    if (month !== state.loadedMonth) state.orders = [];
    const request = ++state.requestId;
    render();
    try {
      const orders = await fetchReport(month);
      if (request !== state.requestId) return;
      state.orders = orders;
      state.loadedMonth = month;
      state.openDays = null;
    } catch (error) {
      if (request !== state.requestId) return;
      state.orders = [];
      state.loadedMonth = "";
      state.error = error.message || "Não foi possível carregar o relatório.";
    }
    state.loadingMonth = "";
    render();
  }

  function openChat(orderId) {
    const order = state.orders.find((row) => row.id === orderId);
    const open = window.DonaWhatsAppConversations?.openOrderConversation;
    if (!order || !open) return toast("A conversa do WhatsApp ainda não está disponível.");
    void open({ conversationId: order.conversation_id || "", phone: order.phone || "", orderNumber: order.order_number || "", customerName: order.name || "" });
  }

  $("postsale-days").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-act]");
    if (!button || button.disabled) return;
    if (button.dataset.act === "customer") {
      window.DonaAdminSetView?.("customers");
      window.DonaAdminOpenCustomer?.(button.dataset.customer);
    } else if (button.dataset.act === "order") {
      if (window.DonaOrdersAdmin?.openOrder) window.DonaOrdersAdmin.openOrder(button.dataset.order);
      else toast("A lista de pedidos ainda não está disponível.");
    } else if (button.dataset.act === "chat") openChat(button.dataset.order);
  });
  $("postsale-days").addEventListener("toggle", (event) => {
    const day = event.target?.dataset?.day;
    if (!day || !state.openDays) return;
    if (event.target.open) state.openDays.add(day); else state.openDays.delete(day);
  }, true);
  document.querySelectorAll("[data-postsale-step]").forEach((button) => button.addEventListener("click", () => load(shiftMonth(state.month, Number(button.dataset.postsaleStep)))));
  $("postsale-search").addEventListener("input", (event) => { state.query = event.target.value; state.openDays = null; render(); });
  $("postsale-filter").innerHTML = FILTERS.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("");
  $("postsale-filter").addEventListener("change", (event) => { state.filter = event.target.value; state.openDays = null; render(); });
  $("postsale-open-all").addEventListener("click", () => { state.openDays = new Set(groupByDay(filterOrders(state.orders, { query: state.query, filter: state.filter })).map((g) => g.day)); render(); });
  $("postsale-close-all").addEventListener("click", () => { state.openDays = new Set(); render(); });

  window.DonaPostsaleAdmin = { load: () => load(state.month) };
})();
