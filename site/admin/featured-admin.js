// Destaques: produtos que a loja oferece antes de fechar o pedido, na ordem escolhida aqui. Cada mudança é salva na hora.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const endpoint = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/site-admin-v1";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const money = (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value) || 0);
  const state = { products: [], limit: 24, ready: false, removed: null, results: null, query: "", saving: null, dirty: false };
  let searchTimer = 0;
  let searchNumber = 0;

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
      throw new Error(data.message || "Não foi possível salvar os destaques. Tente de novo.");
    }
    return data;
  }

  const priceOf = (product) => (product.is_offer && Number(product.offer_price) > 0 ? product.offer_price : product.price);
  const image = (product) => (product.image_url ? `<img src="${esc(product.image_url)}" alt="" loading="lazy">` : '<span class="fd-noimg" aria-hidden="true"></span>');
  const listed = (id) => state.products.some((product) => product.id === id);
  // Validade que já passou (vale até o fim do dia, no horário de Cuiabá), do mesmo jeito que a loja confere.
  function expiredOn(product) {
    const date = String(product.validity_date || "").slice(0, 10);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba" }).format(new Date());
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && date < today ? date.split("-").reverse().join("/") : "";
  }
  // Produto que está na lista mas a loja não mostra: dizer o motivo.
  function hiddenReason(product) {
    if (product.is_active === false) return "Não aparece na loja: produto inativo.";
    if (!(Number(priceOf(product)) > 0)) return "Não aparece na loja: produto sem preço.";
    const expired = expiredOn(product);
    const noStock = !(Number(product.sellable_stock) > 0);
    if (expired) return `Não aparece na loja: vencido em ${expired}${noStock ? " e sem estoque" : ""}. Confira a validade em Produtos.`;
    if (noStock) return "Não aparece na loja agora: sem estoque.";
    return "";
  }

  function status(message, kind) {
    const node = $("featured-status");
    if (!node) return;
    node.textContent = message || "";
    node.className = "form-message" + (kind ? " " + kind : "");
  }

  function resultsHtml() {
    if (state.products.length >= state.limit) return `<p class="admin-muted">A lista está cheia: ${state.limit} produtos. Tire um para adicionar outro.</p>`;
    if (!state.results) return "";
    if (typeof state.results === "string") return `<p class="admin-muted">${esc(state.results)}</p>`;
    if (!state.results.length) return '<p class="admin-muted">Nenhum produto ativo com esse nome.</p>';
    return state.results.map((product) => `<div class="fd-row">${image(product)}<span class="fd-name">${esc(product.name)}<small>${esc(money(priceOf(product)))}</small>${hiddenReason(product) ? `<small class="fd-warn">${esc(hiddenReason(product))}</small>` : ""}</span>${listed(product.id)
      ? '<span class="fd-listed">Já está</span>'
      : `<button type="button" class="button button-primary" data-fd-add="${esc(product.id)}" aria-label="Adicionar ${esc(product.name)}">Adicionar</button>`}</div>`).join("");
  }

  function listHtml() {
    const last = state.products.length - 1;
    const undo = state.removed ? `<p class="fd-undo" role="status"><span>${esc(state.removed.product.name)} saiu dos destaques.</span><button type="button" class="button button-outline" data-fd-undo>Desfazer</button></p>` : "";
    return `<h3>${state.products.length ? `Na lista: ${state.products.length} de ${state.limit}` : "Nenhum produto em destaque"}</h3>${undo}
      ${state.products.length ? "" : "<p>Sem destaques, a loja mostra só a busca e os tipos de produto.</p>"}
      <ol class="fd-list">${state.products.map((product, index) => `<li class="fd-item"><div class="fd-row">${image(product)}<span class="fd-name">${index + 1}. ${esc(product.name)}<small>${esc(money(priceOf(product)))}</small>${hiddenReason(product) ? `<small class="fd-warn">${esc(hiddenReason(product))}</small>` : ""}</span></div>
        <div class="fd-actions">
          <button type="button" class="button button-outline" data-fd-up="${esc(product.id)}" aria-label="Subir ${esc(product.name)}" ${index ? "" : "disabled"}>↑</button>
          <button type="button" class="button button-outline" data-fd-down="${esc(product.id)}" aria-label="Descer ${esc(product.name)}" ${index < last ? "" : "disabled"}>↓</button>
          <button type="button" class="button button-outline" data-fd-top="${esc(product.id)}" aria-label="Pôr ${esc(product.name)} em primeiro" ${index ? "" : "disabled"}>1º lugar</button>
          <button type="button" class="button button-outline fd-remove" data-fd-remove="${esc(product.id)}" aria-label="Tirar ${esc(product.name)}">Tirar</button>
        </div></li>`).join("")}</ol>`;
  }

  function renderResults() { $("featured-results").innerHTML = resultsHtml(); }
  function renderList() { $("featured-list").innerHTML = listHtml(); }

  function render() {
    const host = $("featured-admin");
    if (!$("featured-search")) {
      host.innerHTML = `<label class="fd-label" for="featured-search">Adicionar um produto</label>
        <input id="featured-search" class="fd-search" type="search" autocomplete="off" enterkeyhint="search" maxlength="80" placeholder="Nome do produto">
        <div id="featured-results" aria-live="polite"></div>
        <p id="featured-status" class="form-message" role="status" aria-live="polite"></p>
        <div id="featured-list"></div>
        <a class="button button-outline fd-store" href="../" target="_blank" rel="noopener">Abrir a loja</a>`;
      $("featured-search").addEventListener("input", (event) => {
        state.query = event.target.value.trim();
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(search, 300);
      });
    }
    renderResults();
    renderList();
  }

  async function search() {
    const number = ++searchNumber;
    if (state.query.length < 2) { state.results = null; renderResults(); return; }
    try {
      const data = await request("products", { q: state.query, limit: 12, status: "active" });
      if (number !== searchNumber) return;
      state.results = data.products || [];
    } catch (_) {
      if (number !== searchNumber) return;
      state.results = "Não foi possível buscar agora. Tente de novo.";
    }
    renderResults();
  }

  // Salva a lista inteira; se mudar durante o envio, manda de novo a versão mais nova.
  async function save() {
    state.dirty = true;
    if (state.saving) return state.saving;
    state.saving = (async () => {
      status("Salvando…");
      try {
        while (state.dirty) {
          state.dirty = false;
          await request("featured_products_save", { product_ids: state.products.map((product) => product.id) });
        }
        status("Salvo. Já vale na loja.", "success");
      } catch (error) {
        state.dirty = false;
        // A tela volta a mostrar o que está valendo de verdade.
        await reload().catch(() => {});
        status(error.message, "error");
      } finally {
        state.saving = null;
      }
    })();
    return state.saving;
  }

  async function reload() {
    const data = await request("featured_products_list");
    state.products = data.products || [];
    state.limit = Number(data.limit) || 24;
    state.ready = true;
    state.removed = null;
    render();
  }

  async function load() {
    const host = $("featured-admin");
    if (!host || state.saving) return;
    if (!state.ready) host.innerHTML = '<p class="admin-muted" role="status">Carregando os destaques…</p>';
    try {
      await reload();
    } catch (_) {
      if (state.ready) { status("Não foi possível atualizar a lista. Tente de novo.", "error"); return; }
      host.innerHTML = '<p class="form-message error" role="status">Não foi possível carregar os destaques.</p><button type="button" class="button button-outline" data-fd-retry>Tentar de novo</button>';
    }
  }

  function change(mutate, focus) {
    mutate();
    renderList();
    renderResults();
    const node = focus && document.querySelector(focus.split(",").map((part) => part.trim() + ":not(:disabled)").join(","));
    if (node) { node.focus({ preventScroll: true }); node.scrollIntoView({ block: "nearest" }); }
    void save();
  }

  function move(id, target) {
    const from = state.products.findIndex((product) => product.id === id);
    const to = target === "top" ? 0 : from + target;
    if (from < 0 || to < 0 || to >= state.products.length || to === from) return;
    const same = target === 1 ? "down" : "up";
    change(() => {
      state.removed = null;
      state.products.splice(to, 0, state.products.splice(from, 1)[0]);
    }, null);
    const next = document.querySelector(`[data-fd-${same}="${id}"]:not(:disabled)`) || document.querySelector(`[data-fd-remove="${id}"]`);
    next?.focus({ preventScroll: true });
    next?.closest(".fd-item")?.scrollIntoView({ block: "nearest" });
  }

  $("featured-admin")?.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const data = button.dataset;
    if ("fdRetry" in data) { void load(); return; }
    if (data.fdUp) { move(data.fdUp, -1); return; }
    if (data.fdDown) { move(data.fdDown, 1); return; }
    if (data.fdTop) { move(data.fdTop, "top"); return; }
    if (data.fdAdd) {
      const product = Array.isArray(state.results) && state.results.find((item) => item.id === data.fdAdd);
      if (!product || listed(product.id) || state.products.length >= state.limit) return;
      change(() => {
        state.removed = null;
        state.products.push(product);
        state.results = null;
        state.query = "";
        $("featured-search").value = "";
      }, `[data-fd-remove="${product.id}"]`);
      return;
    }
    if (data.fdRemove) {
      const index = state.products.findIndex((product) => product.id === data.fdRemove);
      if (index < 0) return;
      change(() => { state.removed = { index, product: state.products.splice(index, 1)[0] }; }, "[data-fd-undo]");
      return;
    }
    if ("fdUndo" in data && state.removed) {
      const { index, product } = state.removed;
      change(() => { state.products.splice(index, 0, product); state.removed = null; }, `[data-fd-remove="${product.id}"]`);
    }
  });

  window.DonaFeaturedAdmin = { load };
})();
