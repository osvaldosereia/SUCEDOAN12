(() => {
  "use strict";
  // Janela "Etiquetas" (Pedidos): etiqueta avulsa por código do pedido e volumes de cada tipo de cesta.
  // Os volumes definem quantas etiquetas saem por cesta; a etiqueta em si não mostra esse número.
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const MIN = 1, MAX = 6;
  const state = { loaded: false, loading: false, saved: [], types: [], busy: false };

  const api = (method, action, payload) => {
    const call = window.DonaOrdersAdmin?.api;
    if (!call) return Promise.reject(new Error("A lista de pedidos ainda não carregou. Atualize a página."));
    return call(method, action, payload);
  };
  const say = (id, message, isError = false) => {
    const node = $(id);
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("is-error", !!isError);
  };

  function ensureDialog() {
    let dialog = $("labels-manage-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "labels-manage-dialog";
    dialog.className = "orders-dialog";
    dialog.innerHTML = `<div class="orders-dialog-body"><header class="orders-dialog-heading"><div><p class="eyebrow">Etiqueta 10x15 · impressora térmica</p><h2>Etiquetas</h2></div><button class="icon-button" type="button" data-labels-manage-close aria-label="Fechar">×</button></header>
      <div class="labels-manage-scroll">
        <section class="labels-manage-section">
          <h3>Etiqueta avulsa</h3>
          <p class="admin-muted">Digite o código do pedido e quantas etiquetas quer imprimir.</p>
          <form id="labels-manage-form" class="labels-manage-form" autocomplete="off">
            <label class="labels-manage-field">Código do pedido<input id="labels-manage-code" type="text" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="Ex.: DC077"></label>
            <label class="labels-manage-field labels-manage-qty">Quantidade<input id="labels-manage-count" type="number" min="1" max="12" step="1" value="1" inputmode="numeric"></label>
            <div class="labels-manage-actions"><button id="labels-manage-print" class="button button-primary" type="submit">Imprimir</button><button id="labels-manage-pdf" class="button button-outline" type="button">Baixar PDF</button></div>
          </form>
          <p id="labels-manage-status" class="form-message" role="status" aria-live="polite"></p>
        </section>
        <section class="labels-manage-section">
          <h3>Volumes por cesta</h3>
          <p class="admin-muted">Quantas etiquetas saem para cada cesta do pedido. A etiqueta não mostra esse número: a expedição marca com X, a caneta, o quadro do total (mais de 6: escreve o número na linha).</p>
          <div id="labels-manage-volumes" class="labels-manage-volumes" aria-live="polite"></div>
          <p id="labels-manage-volumes-status" class="form-message" role="status" aria-live="polite"></p>
          <div class="labels-manage-actions"><button id="labels-manage-save" class="button button-primary" type="button" disabled>Salvar volumes</button></div>
        </section>
      </div>
      <footer class="orders-dialog-actions"><button class="button button-outline" type="button" data-labels-manage-close>Fechar</button></footer></div>`;
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target.closest("[data-labels-manage-close]")) dialog.close();
    });
    $("labels-manage-form").addEventListener("submit", (event) => { event.preventDefault(); void submit(true); });
    $("labels-manage-pdf").addEventListener("click", () => submit(false));
    $("labels-manage-volumes").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-step]");
      if (!button) return;
      const row = button.closest("[data-key]");
      const type = state.types.find((entry) => entry.key === row?.dataset.key);
      if (!type) return;
      type.volumes = Math.min(MAX, Math.max(MIN, type.volumes + Number(button.dataset.step)));
      renderVolumes();
    });
    $("labels-manage-save").addEventListener("click", saveVolumes);
    return dialog;
  }

  // ---------- etiqueta avulsa ----------
  async function submit(print) {
    if (state.busy) return;
    const labels = window.DonaOrderLabels;
    if (!labels?.deliver) return say("labels-manage-status", "As etiquetas ainda não carregaram. Atualize a página.", true);
    const code = $("labels-manage-code").value.trim();
    if (code.replace(/[^A-Za-z0-9]/g, "").length < 3) return say("labels-manage-status", "Digite o código completo do pedido.", true);
    const total = labels.clampCount($("labels-manage-count").value);
    $("labels-manage-count").value = String(total);
    state.busy = true;
    $("labels-manage-print").disabled = true; $("labels-manage-pdf").disabled = true;
    say("labels-manage-status", "Procurando o pedido…");
    try {
      const detail = await api("GET", "order_find", { code });
      const data = labels.describe(detail);
      const ok = await labels.deliver(data, total, print, (message) => say("labels-manage-status", `${data.number} · ${data.name} — ${message}`));
      if (ok) { $("labels-manage-code").value = ""; $("labels-manage-code").focus(); }
    } catch (error) {
      say("labels-manage-status", error instanceof Error ? error.message : "Não foi possível encontrar o pedido.", true);
    } finally {
      state.busy = false;
      $("labels-manage-print").disabled = false; $("labels-manage-pdf").disabled = false;
    }
  }

  // ---------- volumes por cesta ----------
  function renderVolumes() {
    const host = $("labels-manage-volumes");
    if (state.loading) { host.innerHTML = '<p class="admin-muted">Carregando…</p>'; return; }
    if (!state.types.length) { host.innerHTML = '<p class="admin-muted">Nenhum tipo de cesta ativo.</p>'; $("labels-manage-save").disabled = true; return; }
    host.innerHTML = state.types.map((type) => `<div class="labels-volume-row" data-key="${esc(type.key)}">
      <span class="labels-volume-name">${esc(type.label)}</span>
      <div class="labels-stepper"><button type="button" data-step="-1" aria-label="Menos um volume em ${esc(type.label)}" ${type.volumes <= MIN ? "disabled" : ""}>−</button><output aria-label="Volumes de ${esc(type.label)}">${type.volumes}</output><button type="button" data-step="1" aria-label="Mais um volume em ${esc(type.label)}" ${type.volumes >= MAX ? "disabled" : ""}>+</button></div>
    </div>`).join("");
    const changed = state.types.some((type, index) => type.volumes !== state.saved[index]);
    $("labels-manage-save").disabled = !changed || state.busy;
  }

  async function loadVolumes() {
    state.loading = true; renderVolumes(); say("labels-manage-volumes-status", "");
    try {
      const data = await api("GET", "label_volumes_get");
      state.types = (Array.isArray(data.types) ? data.types : []).map((type) => ({ key: String(type.key), label: String(type.label || type.key), volumes: Math.min(MAX, Math.max(MIN, Math.round(Number(type.volumes)) || MIN)) }));
      state.saved = state.types.map((type) => type.volumes);
      state.loaded = true;
    } catch (error) {
      state.types = []; state.saved = [];
      say("labels-manage-volumes-status", error instanceof Error ? error.message : "Não foi possível carregar os volumes.", true);
    }
    state.loading = false; renderVolumes();
  }

  async function saveVolumes() {
    if (state.busy) return;
    state.busy = true; $("labels-manage-save").disabled = true;
    say("labels-manage-volumes-status", "Salvando…");
    try {
      const data = await api("POST", "label_volumes_save", { types: state.types.map((type) => ({ key: type.key, volumes: type.volumes })) });
      state.types = (Array.isArray(data.types) ? data.types : state.types).map((type) => ({ key: String(type.key), label: String(type.label || type.key), volumes: Number(type.volumes) }));
      state.saved = state.types.map((type) => type.volumes);
      say("labels-manage-volumes-status", "Volumes salvos. Os próximos pedidos já usam estes números.");
    } catch (error) {
      say("labels-manage-volumes-status", error instanceof Error ? error.message : "Não foi possível salvar.", true);
    } finally {
      state.busy = false; renderVolumes();
    }
  }

  function open() {
    const dialog = ensureDialog();
    say("labels-manage-status", "");
    dialog.showModal();
    $("labels-manage-code").focus();
    void loadVolumes();
  }

  document.addEventListener("click", (event) => { if (event.target.closest("#orders-labels-manage-open")) open(); });
  window.DonaLabelsManage = { open };
})();
