// Cestas compartilhadas: códigos criados no site, a validade de cada um e os pedidos que vieram deles.
// O pedido pelo cliente é feito na própria loja, aberta no código, para valer o mesmo preço e as mesmas regras.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const endpoint = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/site-admin-v1";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const money = (cents) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format((Number(cents) || 0) / 100);
  const day = (iso) => String(iso || "").slice(0, 10).split("-").reverse().join("/");
  const times = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const NAMES = { economica: "Cesta Econômica", mini: "Cesta Mini", pequena: "Cesta Pequena", media: "Cesta Média", grande: "Cesta Grande" };
  const state = { baskets: [], limit: 100, ready: false, query: "", details: new Map(), open: new Set(), loading: false };

  async function request(action, values) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { apikey: config.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, action }),
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      if (data.error === "admin_code_invalid") throw new Error("O acesso ao Admin expirou. Entre novamente.");
      throw new Error(data.message || "Não foi possível carregar agora. Tente de novo.");
    }
    return data;
  }

  function productsHtml(code) {
    const detail = state.details.get(code);
    if (!detail) return '<p class="admin-muted" role="status">Carregando os produtos…</p>';
    if (typeof detail === "string") return `<p class="form-message error">${esc(detail)}</p>`;
    const changes = [
      ...detail.swaps.map((swap) => `${swap.quantity} ${swap.from} está inativo. No lugar vai ${swap.to}, pelo mesmo preço.`),
      ...detail.removed.map((item) => `${item.quantity} ${item.name} está inativo e saiu da cesta. O valor já foi descontado.`),
    ];
    return `${changes.length ? `<p class="sb-warn">${changes.map(esc).join("<br>")}<br><strong>A cesta abre por ${esc(money(detail.price_cents))}.</strong></p>` : ""}
      <ul class="sb-products">${detail.products.map((product) => `<li>${product.image_url ? `<img src="${esc(product.image_url)}" alt="" loading="lazy">` : ""}<span><strong>${esc(product.quantity)}x</strong> ${esc(product.name)}</span></li>`).join("")}</ul>`;
  }

  // O número de quem pediu o lembrete não vem para a tela; ele aparece na conversa do WhatsApp depois do envio.
  const NOT_SENT = { already_ordered: "a pessoa já fez o pedido", opt_out: "a pessoa não quer receber promoções", expired: "o prazo da cesta terminou", basket_unavailable: "a cesta está inativa" };
  function reminderText(reminder) {
    if (reminder.status === "accepted") return "Lembrete enviado no WhatsApp";
    if (reminder.status === "pending" || reminder.status === "sending") return `Lembrete marcado para ${day(reminder.send_on)}`;
    return `Lembrete não enviado: ${NOT_SENT[reminder.last_error] || "o WhatsApp não aceitou"}`;
  }

  function cardHtml(basket) {
    const { code, orders } = basket, open = state.open.has(code);
    return `<article class="sb-card ${basket.expired ? "is-expired" : ""}">
      <div class="sb-top"><strong class="sb-code">${esc(code)}</strong><span>${esc(NAMES[basket.size_key] || "Cesta")} · ${esc(money(basket.price_cents))}<small class="${basket.expired ? "is-over" : "is-valid"}">${basket.expired ? "Venceu em" : "Vale até"} ${esc(day(basket.valid_on))}</small></span></div>
      <p class="sb-uses">Compartilhada ${times(Number(basket.share_count), "vez", "vezes")} · aberta ${times(Number(basket.open_count), "vez", "vezes")}</p>
      ${(basket.reminders || []).map((reminder) => `<p class="sb-uses">${esc(reminderText(reminder))}</p>`).join("")}
      ${orders.length ? `<div class="sb-orders"><strong>Gerou ${times(orders.length, "pedido", "pedidos")}: ${esc(money(orders.reduce((sum, order) => sum + Number(order.total) * 100, 0)))}</strong>${orders.map((order) => `<button type="button" class="button button-outline" data-sb-order="${esc(order.id)}" aria-label="Abrir o pedido ${esc(order.number)}">${esc(order.number)}</button>`).join("")}</div>` : '<p class="sb-uses">Nenhum pedido ainda.</p>'}
      <div class="sb-actions">${basket.expired ? "" : `<a class="button button-primary" href="../#codigo/${encodeURIComponent(code)}" target="_blank" rel="noopener" aria-label="Fazer pedido com o código ${esc(code)}">Fazer pedido</a>`}<button type="button" class="button button-outline" data-sb-products="${esc(code)}" aria-expanded="${open}">${open ? "Fechar produtos" : "Ver produtos"}</button></div>
      ${open ? productsHtml(code) : ""}</article>`;
  }

  function listHtml() {
    if (!state.baskets.length) return '<p class="admin-muted">Nenhuma cesta foi compartilhada ainda.</p>';
    if (state.query) {
      const found = state.baskets.filter((basket) => basket.code.startsWith(state.query));
      return found.length ? `<div class="sb-list">${found.map(cardHtml).join("")}</div>`
        : `<p class="admin-muted" role="status">Nenhum código ${state.query.length < 4 ? "começa com" : "igual a"} ${esc(state.query)}. Confira na imagem que o cliente recebeu.</p>`;
    }
    const valid = state.baskets.filter((basket) => !basket.expired), old = state.baskets.filter((basket) => basket.expired);
    return `${valid.length ? `<div class="sb-list">${valid.map(cardHtml).join("")}</div>` : '<p class="admin-muted">Nenhum código valendo agora.</p>'}
      ${old.length ? `<details class="sb-old" ${state.oldOpen ? "open" : ""}><summary>Códigos vencidos (${old.length})</summary><div class="sb-list">${old.map(cardHtml).join("")}</div></details>` : ""}
      ${state.baskets.length >= state.limit ? `<p class="admin-muted">Aparecem os ${state.limit} códigos mais novos.</p>` : ""}`;
  }

  const renderList = () => { $("shared-baskets-list").innerHTML = listHtml(); };

  function render() {
    if (!$("shared-baskets-code")) {
      $("shared-baskets-admin").innerHTML = `<label class="fd-label" for="shared-baskets-code">Digite o código do cliente</label>
        <input id="shared-baskets-code" class="fd-search" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="6" placeholder="Ex.: AB27">
        <p id="shared-baskets-status" class="form-message" role="status" aria-live="polite"></p>
        <div id="shared-baskets-list"></div>`;
      $("shared-baskets-code").addEventListener("input", (event) => {
        state.query = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
        renderList();
      });
      // "toggle" não sobe pela página: precisa ser ouvido na captura.
      $("shared-baskets-list").addEventListener("toggle", (event) => { if (event.target.matches(".sb-old")) state.oldOpen = event.target.open; }, true);
    }
    renderList();
  }

  async function load() {
    const host = $("shared-baskets-admin");
    if (!host || state.loading) return;
    state.loading = true;
    if (!state.ready) host.innerHTML = '<p class="admin-muted" role="status">Carregando as cestas compartilhadas…</p>';
    try {
      const data = await request("shared_baskets_list");
      state.baskets = data.baskets || [];
      state.limit = Number(data.limit) || 100;
      state.ready = true;
      state.details.clear();
      state.open.clear();
      render();
      $("shared-baskets-status").textContent = "";
    } catch (error) {
      if (state.ready) $("shared-baskets-status").textContent = error.message;
      else host.innerHTML = `<p class="form-message error" role="status">${esc(error.message)}</p><button type="button" class="button button-outline" data-sb-retry>Tentar de novo</button>`;
    } finally {
      state.loading = false;
    }
  }

  async function toggleProducts(code) {
    if (state.open.has(code)) { state.open.delete(code); renderList(); } else {
      state.open.add(code);
      renderList();
      if (typeof state.details.get(code) !== "object") {
        try { state.details.set(code, await request("shared_basket_detail", { code })); } catch (error) { state.details.set(code, error.message); }
        renderList();
      }
    }
    document.querySelector(`[data-sb-products="${code}"]`)?.focus({ preventScroll: true });
  }

  $("shared-baskets-admin")?.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if ("sbRetry" in button.dataset) void load();
    if (button.dataset.sbProducts) void toggleProducts(button.dataset.sbProducts);
    if (button.dataset.sbOrder) window.DonaOrdersAdmin?.openOrder(button.dataset.sbOrder);
  });
  $("shared-baskets-reload")?.addEventListener("click", () => void load());

  window.DonaSharedBasketsAdmin = { load };
})();
