// Aba "Notas fiscais" do Admin: as notas de saída do período, direto do Bling, com busca, filtro e PDF.
// Só leitura: nada é emitido, enviado ou cancelado por aqui.
import { monthKeyOf, monthLabel, shiftMonth } from "./postsale-report.mjs?v=1";
import { filterInvoices, filtersFor, formatAccessKey, formatDocument, formatIssued, mergeInvoices, monthRange, summarize } from "./invoices-report.mjs?v=1";

(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const adminFunction = String(config.adminFunction || "site-admin-v1");
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const state = { type: "1", month: monthKeyOf(), loadedMonth: "", invoices: [], page: 1, hasMore: false, incomplete: 0, query: "", filter: "all", loading: false, error: "", requestId: 0, toastTimer: 0 };

  function toast(message) {
    const node = $("admin-toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => node.classList.remove("show"), 3800);
  }

  async function call(action, params) {
    const url = new URL(base + "/functions/v1/" + adminFunction);
    url.searchParams.set("action", action);
    for (const [key, value] of Object.entries(params || {})) url.searchParams.set(key, String(value));
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "" },
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.message || data.error || "Não foi possível consultar as notas.");
    return data;
  }

  function renderSummary() {
    const sum = summarize(state.invoices);
    const entry = state.type === "0";
    const items = [
      [plural(sum.issued, entry ? "registrada" : "emitida", entry ? "registradas" : "emitidas"), entry ? "Notas registradas" : "Notas emitidas"],
      [money(sum.issued_value), entry ? "Valor das compras" : "Valor emitido"],
      [String(sum.pending), "Em andamento"],
      [String(sum.problem), "Com problema"],
    ];
    $("invoices-summary").innerHTML = items.map(([value, label], index) => `<div class="${index === 3 && sum.problem ? "is-alert" : ""}"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join("");
  }

  function rowMarkup(item) {
    const where = [item.city, item.uf].filter(Boolean).join("/");
    const meta = [
      `<span class="invoices-number">NF ${esc(item.number || "—")}${item.series ? " · série " + esc(item.series) : ""}</span>`,
      `<span class="invoices-chip is-${esc(item.group)}">${esc(item.status_label)}</span>`,
      formatIssued(item.issued_at) ? `<span>${esc(formatIssued(item.issued_at))}</span>` : "",
      item.order_number ? `<span class="invoices-order">Pedido ${esc(item.order_number)}</span>` : "",
    ].filter(Boolean).join("");
    const doc = [formatDocument(item.document), where].filter(Boolean).join(" · ");
    const canPdf = Boolean(item.access_key) && item.group === "issued";
    return `<li class="invoices-row">
      <div class="invoices-main"><strong class="invoices-name">${esc(item.customer_name || (state.type === "0" ? "Sem fornecedor" : "Sem destinatário"))}</strong><span class="invoices-value">${item.value == null ? "—" : esc(money(item.value))}</span></div>
      <div class="invoices-meta">${meta}</div>
      ${doc ? `<div class="invoices-doc">${esc(doc)}</div>` : ""}
      <div class="invoices-actions">
        <button type="button" class="button button-outline" data-act="pdf" data-id="${esc(item.id)}" ${canPdf ? "" : "disabled"} ${canPdf ? "" : "title='O PDF só existe depois que a nota é autorizada'"}>Abrir PDF</button>
        <button type="button" class="button button-outline" data-act="key" data-id="${esc(item.id)}" ${item.access_key ? "" : "disabled"}>Copiar chave</button>
        ${item.order_number ? `<button type="button" class="button button-outline" data-act="order" data-order="${esc(item.order_number)}">Ver pedido</button>` : ""}
      </div>
    </li>`;
  }

  function render() {
    $("invoices-month").textContent = monthLabel(state.month);
    $("invoices-subtitle").textContent = state.type === "0" ? "Notas de entrada (compras de fornecedores) registradas no Bling, por mês." : "Notas de saída do mês, direto do Bling.";
    document.querySelectorAll("[data-invoices-type]").forEach((button) => {
      const on = button.dataset.invoicesType === state.type;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
    $("invoices-next").disabled = state.month >= monthKeyOf();
    renderSummary();
    $("invoices-filter").innerHTML = filtersFor(state.type).map((f) => `<option value="${f.key}" ${f.key === state.filter ? "selected" : ""}>${esc(f.label)}</option>`).join("");
    const visible = filterInvoices(state.invoices, { query: state.query, filter: state.filter });
    const status = $("invoices-status");
    if (state.error) status.textContent = state.error;
    else if (state.loading && !state.invoices.length) status.textContent = "Consultando o Bling…";
    else if (!state.invoices.length) status.textContent = state.type === "0" ? "O Bling não tem nenhuma nota de entrada registrada neste mês. Compras de fornecedores só aparecem aqui depois de importadas no Bling." : "Nenhuma nota neste mês.";
    else if (!visible.length) status.textContent = "Nenhuma nota com esta busca.";
    else status.textContent = `${plural(visible.length, "nota", "notas")}${visible.length !== state.invoices.length ? " de " + state.invoices.length : ""}.${state.incomplete ? " Alguns valores ainda não carregaram; atualize para completar." : ""}`;
    $("invoices-list").innerHTML = visible.map(rowMarkup).join("");
    const more = $("invoices-more");
    more.hidden = !state.hasMore;
    more.disabled = state.loading;
    more.textContent = state.loading ? "Carregando…" : "Carregar mais notas";
  }

  async function load({ month = state.month, page = 1, type = state.type } = {}) {
    const request = ++state.requestId;
    const fresh = page === 1;
    state.month = month;
    state.type = type;
    state.loading = true;
    state.error = "";
    if (fresh && (month !== state.loadedMonth || type !== state.loadedType)) { state.invoices = []; state.hasMore = false; }
    render();
    try {
      const range = monthRange(month);
      const data = await call("fiscal_invoices", { from: range.from, to: range.to, page, tipo: state.type });
      if (request !== state.requestId) return;
      state.invoices = fresh ? data.invoices || [] : mergeInvoices(state.invoices, data.invoices);
      state.page = page;
      state.hasMore = Boolean(data.has_more);
      state.incomplete = Number(data.incomplete_values) || 0;
      state.loadedMonth = month;
      state.loadedType = type;
    } catch (error) {
      if (request !== state.requestId) return;
      if (fresh) { state.invoices = []; state.loadedMonth = ""; }
      state.error = error.message || "Não foi possível consultar as notas.";
    }
    state.loading = false;
    render();
  }

  async function openPdf(item, button) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "Abrindo…";
    // Abre a aba antes da espera, senão o navegador bloqueia a janela.
    const tab = window.open("", "_blank");
    try {
      const data = await call("fiscal_invoice_pdf", { access_key: item.access_key });
      const bytes = Uint8Array.from(atob(data.content), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      if (tab) tab.location.href = url; else window.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (error) {
      if (tab) tab.close();
      toast(error.message || "Não foi possível abrir o PDF.");
    }
    button.disabled = false;
    button.textContent = label;
  }

  async function copyKey(item) {
    const key = formatAccessKey(item.access_key).replace(/\s+/g, "");
    try {
      await navigator.clipboard.writeText(key);
      toast("Chave de acesso copiada.");
    } catch {
      window.prompt("Copie a chave de acesso:", key);
    }
  }

  $("invoices-list").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-act]");
    if (!button || button.disabled) return;
    const item = state.invoices.find((row) => String(row.id) === button.dataset.id);
    if (button.dataset.act === "pdf" && item) void openPdf(item, button);
    else if (button.dataset.act === "key" && item) void copyKey(item);
    else if (button.dataset.act === "order") {
      window.DonaAdminSetView?.("orders");
      window.DonaOrdersAdmin?.openOrder?.(button.dataset.order);
    }
  });
  document.querySelectorAll("[data-invoices-step]").forEach((button) => button.addEventListener("click", () => {
    const next = shiftMonth(state.month, Number(button.dataset.invoicesStep));
    if (next > monthKeyOf()) return;
    void load({ month: next });
  }));
  document.querySelectorAll("[data-invoices-type]").forEach((button) => button.addEventListener("click", () => {
    if (button.dataset.invoicesType === state.type) return;
    state.filter = "all";
    void load({ month: state.month, type: button.dataset.invoicesType });
  }));
  $("invoices-search").addEventListener("input", (event) => { state.query = event.target.value; render(); });
  $("invoices-filter").addEventListener("change", (event) => { state.filter = event.target.value; render(); });
  $("invoices-more").addEventListener("click", () => void load({ month: state.month, page: state.page + 1 }));
  $("invoices-refresh").addEventListener("click", () => void load({ month: state.month }));

  window.DonaInvoicesAdmin = { load: () => load({ month: state.month }) };
})();
