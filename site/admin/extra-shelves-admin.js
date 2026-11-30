(() => {
  "use strict";

  // Produtos Extras da página da cesta: andares (Higiene, Bebê...) e seções (Shampoo, Fraldas...).
  // Cada seção é uma regra: subcategoria do produto, sub-subcategorias e palavras no nome.
  // Os produtos que já estão em alguma sessão da cesta nunca aparecem (a regra fica no banco).

  const config = window.DONA_SITE_CONFIG || {};
  const supabase = String(config.supabaseUrl || "").replace(/\/$/, "");
  const publishableKey = config.publishableKey || "";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);

  const state = { floors: [], shelves: [], categories: [], loaded: false, loading: false, saving: false, dirty: false, open: new Set() };
  let bound = false;
  let tempId = 0;

  async function adminRequest(action, values) {
    if (!supabase || !publishableKey) throw new Error("A configuração do Admin está incompleta.");
    const response = await fetch(supabase + "/functions/v1/site-admin-v1", {
      method: "POST",
      headers: {
        apikey: publishableKey,
        "x-admin-code": window.DonaAdminAuth && window.DonaAdminAuth.getCode ? window.DonaAdminAuth.getCode() : "",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(Object.assign({ action }, values || {})),
      cache: "no-store"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      if (data.error === "admin_code_invalid") throw new Error("O acesso ao Admin expirou. Entre novamente.");
      throw new Error(data.message || "Não foi possível salvar os Produtos Extras.");
    }
    return data;
  }

  // Palavras: na tela, separadas por vírgula; no banco, uma expressão "a|b|c".
  const wordsToText = (pattern) => String(pattern || "").split("|").map((word) => word.trim()).filter(Boolean).join(", ");
  const textToWords = (text) => String(text || "").split(",").map((word) => word.trim()).filter(Boolean).join("|");

  function groupNames() {
    return [...new Set(state.categories.map((row) => row.group))];
  }

  function subgroupsOf(group) {
    return state.categories.filter((row) => row.group === group && row.subgroup);
  }

  function setStatus(message, kind) {
    state.status = { message: message || "", kind: kind || "" };
    const node = $("extra-shelves-status");
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("error", kind === "error");
    node.classList.toggle("success", kind === "success");
  }

  function markDirty() {
    state.dirty = true;
    const save = $("extra-shelves-save");
    if (save) save.disabled = state.saving;
    setStatus("Há alterações não salvas.", "");
  }

  function shelfMarkup(shelf, index, list) {
    const id = esc(shelf._id);
    const group = (shelf.groups || [])[0] || "";
    const extraGroups = (shelf.groups || []).slice(1);
    const subgroupOptions = subgroupsOf(group);
    const chosen = new Set(shelf.subgroups || []);
    const groupOptions = ['<option value="">Escolha a subcategoria</option>']
      .concat(groupNames().map((name) => '<option value="' + esc(name) + '"' + (name === group ? " selected" : "") + ">" + esc(name) + "</option>"));
    if (group && !groupNames().includes(group)) groupOptions.push('<option value="' + esc(group) + '" selected>' + esc(group) + " (sem produtos)</option>");
    const subs = subgroupOptions.length
      ? '<div class="xs-subgroups">' + subgroupOptions.map((row) =>
        '<label><input type="checkbox" data-xs-subgroup="' + id + '" value="' + esc(row.subgroup) + '"' + (chosen.has(row.subgroup) ? " checked" : "") + "> " +
        esc(row.subgroup) + " <small>(" + row.count + ")</small></label>").join("") + "</div>" +
        '<p class="admin-muted xs-hint">Sem nenhuma marcada, entram todas desta subcategoria.</p>'
      : '<p class="admin-muted xs-hint">Esta subcategoria não tem divisões. Entram todos os produtos dela.</p>';
    const count = shelf.product_count == null ? "nova" : shelf.product_count + (shelf.product_count === 1 ? " produto no site" : " produtos no site");
    return '<article class="xs-shelf' + (shelf.is_active === false ? " is-inactive" : "") + '" data-xs-shelf="' + id + '">' +
      '<div class="xs-shelf-head"><label class="xs-title">Nome da seção<input type="text" maxlength="60" value="' + esc(shelf.title) + '" data-xs-shelf-title="' + id + '"></label>' +
      '<span class="xs-count' + (shelf.product_count === 0 ? " is-empty" : "") + '">' + esc(count) + "</span>" +
      '<div class="xs-actions"><button class="text-button" type="button" data-xs-shelf-move="-1" data-xs-id="' + id + '"' + (index === 0 ? " disabled" : "") + ' aria-label="Subir seção">↑</button>' +
      '<button class="text-button" type="button" data-xs-shelf-move="1" data-xs-id="' + id + '"' + (index === list.length - 1 ? " disabled" : "") + ' aria-label="Descer seção">↓</button>' +
      '<label class="xs-active"><input type="checkbox" data-xs-shelf-active="' + id + '"' + (shelf.is_active === false ? "" : " checked") + "> No site</label>" +
      '<button class="text-button danger-text" type="button" data-xs-shelf-delete="' + id + '">Excluir</button></div></div>' +
      '<div class="xs-rule"><label>Subcategoria do produto<select data-xs-group="' + id + '">' + groupOptions.join("") + "</select></label>" +
      (extraGroups.length ? '<p class="admin-muted xs-hint">Também inclui: ' + esc(extraGroups.join(", ")) + "</p>" : "") +
      subs +
      '<div class="xs-words"><label>O nome precisa ter (separe por vírgula)<input type="text" maxlength="200" placeholder="Ex.: aerosol, spray" value="' + esc(wordsToText(shelf.name_pattern)) + '" data-xs-pattern="' + id + '"></label>' +
      '<label>O nome não pode ter<input type="text" maxlength="200" placeholder="Ex.: molho de tomate" value="' + esc(wordsToText(shelf.name_exclude)) + '" data-xs-exclude="' + id + '"></label></div></div>' +
      "</article>";
  }

  function render() {
    const host = $("extra-shelves-admin");
    if (!host) return;
    if (!state.loaded) {
      host.innerHTML = '<p class="admin-muted">Carregando andares e seções…</p>';
      return;
    }
    const floors = state.floors.map((floor, index) => {
      const id = esc(floor._id);
      const shelves = state.shelves.filter((shelf) => shelf.floor_key === floor._id);
      const total = shelves.reduce((sum, shelf) => sum + Number(shelf.product_count || 0), 0);
      const open = state.open.has(floor._id);
      return '<section class="xs-floor' + (floor.is_active === false ? " is-inactive" : "") + '">' +
        '<div class="xs-floor-head"><label class="xs-title">Andar<input type="text" maxlength="60" value="' + esc(floor.title) + '" data-xs-floor-title="' + id + '"></label>' +
        '<span class="xs-count">' + shelves.length + (shelves.length === 1 ? " seção · " : " seções · ") + total + " produtos</span>" +
        '<div class="xs-actions"><button class="text-button" type="button" data-xs-floor-move="-1" data-xs-id="' + id + '"' + (index === 0 ? " disabled" : "") + ' aria-label="Subir andar">↑</button>' +
        '<button class="text-button" type="button" data-xs-floor-move="1" data-xs-id="' + id + '"' + (index === state.floors.length - 1 ? " disabled" : "") + ' aria-label="Descer andar">↓</button>' +
        '<label class="xs-active"><input type="checkbox" data-xs-floor-active="' + id + '"' + (floor.is_active === false ? "" : " checked") + "> No site</label>" +
        '<button class="text-button danger-text" type="button" data-xs-floor-delete="' + id + '">Excluir andar</button></div></div>' +
        '<button class="xs-toggle" type="button" data-xs-floor-toggle="' + id + '" aria-expanded="' + (open ? "true" : "false") + '">' + (open ? "− Fechar seções" : "+ Abrir seções") + "</button>" +
        (open ? '<div class="xs-shelves">' + shelves.map((shelf, shelfIndex) => shelfMarkup(shelf, shelfIndex, shelves)).join("") +
          '<button class="button button-outline" type="button" data-xs-shelf-add="' + id + '">+ Nova seção neste andar</button></div>' : "") +
        "</section>";
    }).join("");
    host.innerHTML = '<div class="section-title xs-heading"><div><h2>Produtos Extras do site</h2>' +
      "<p>Andares e seções que aparecem depois dos produtos da cesta. Só entram produtos com estoque, com foto e que não estão em nenhuma sessão da cesta. A ordem é: ofertas, mais vendidos e nome.</p></div>" +
      '<div class="xs-top-actions"><button class="button button-outline" type="button" id="extra-shelves-add-floor">+ Novo andar</button>' +
      '<button class="button button-primary" type="button" id="extra-shelves-save"' + (state.saving ? " disabled" : "") + ">" + (state.saving ? "Salvando…" : "Salvar") + "</button></div></div>" +
      '<p id="extra-shelves-status" class="form-message' + (state.status && state.status.kind ? " " + state.status.kind : "") + '" role="status" aria-live="polite">' + esc(state.status ? state.status.message : "") + "</p>" +
      '<div class="xs-floors">' + (floors || '<p class="empty-state">Nenhum andar. Use “Novo andar”.</p>') + "</div>";
  }

  function apply(data) {
    tempId = 0;
    state.floors = (data.floors || []).map((floor) => ({ ...floor, _id: String(floor.key) }));
    state.shelves = (data.shelves || []).map((shelf) => ({ ...shelf, _id: "s:" + String(shelf.key), floor_key: String(shelf.floor_key) }));
    state.categories = Array.isArray(data.categories) ? data.categories : [];
    state.loaded = true;
    state.dirty = false;
  }

  async function load() {
    if (state.loading) return;
    bind();
    if (state.dirty && state.loaded) { render(); return; }
    state.loading = true;
    render();
    try {
      apply(await adminRequest("extra_shelves_admin_list"));
      render();
    } catch (error) {
      const host = $("extra-shelves-admin");
      if (host) host.innerHTML = '<p class="form-message error">' + esc(error.message || "Não foi possível carregar os Produtos Extras.") + "</p>";
    } finally {
      state.loading = false;
    }
  }

  async function save() {
    if (state.saving) return;
    const payload = {
      floors: state.floors.map((floor) => ({ key: floor.key || "", client_key: floor._id, title: floor.title, is_active: floor.is_active !== false })),
      shelves: state.floors.flatMap((floor) => state.shelves.filter((shelf) => shelf.floor_key === floor._id).map((shelf) => ({
        key: shelf.key || "", floor_key: floor._id, title: shelf.title, is_active: shelf.is_active !== false,
        groups: shelf.groups || [], subgroups: shelf.subgroups || [], name_pattern: shelf.name_pattern || "", name_exclude: shelf.name_exclude || ""
      })))
    };
    const missing = payload.shelves.find((shelf) => !shelf.groups.length);
    if (missing) { setStatus("Escolha a subcategoria da seção “" + (missing.title || "sem nome") + "”.", "error"); return; }
    state.saving = true;
    render();
    try {
      apply(await adminRequest("extra_shelves_admin_save", payload));
      state.saving = false;
      render();
      setStatus("Salvo. O site mostra a mudança em até 2 minutos.", "success");
    } catch (error) {
      state.saving = false;
      render();
      setStatus(error.message || "Não foi possível salvar.", "error");
    }
  }

  function findFloor(id) { return state.floors.find((floor) => floor._id === id); }
  function findShelf(id) { return state.shelves.find((shelf) => shelf._id === id); }

  function move(list, item, delta) {
    const index = list.indexOf(item);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= list.length) return;
    list.splice(index, 1);
    list.splice(target, 0, item);
  }

  function bind() {
    if (bound) return;
    const host = $("extra-shelves-admin");
    if (!host) return;
    host.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      if (button.id === "extra-shelves-save") { save(); return; }
      if (button.id === "extra-shelves-add-floor") {
        const floor = { _id: "new-floor-" + (++tempId), key: "", title: "Novo andar", is_active: true };
        state.floors.push(floor);
        state.open.add(floor._id);
        markDirty(); render(); return;
      }
      const d = button.dataset;
      if (d.xsFloorToggle) {
        if (state.open.has(d.xsFloorToggle)) state.open.delete(d.xsFloorToggle); else state.open.add(d.xsFloorToggle);
        render(); return;
      }
      if (d.xsFloorMove) { move(state.floors, findFloor(d.xsId), Number(d.xsFloorMove)); markDirty(); render(); return; }
      if (d.xsShelfMove) {
        const shelf = findShelf(d.xsId);
        if (!shelf) return;
        const siblings = state.shelves.filter((row) => row.floor_key === shelf.floor_key);
        move(siblings, shelf, Number(d.xsShelfMove));
        state.shelves = state.shelves.filter((row) => row.floor_key !== shelf.floor_key).concat(siblings);
        markDirty(); render(); return;
      }
      if (d.xsFloorDelete) {
        const floor = findFloor(d.xsFloorDelete);
        if (!floor || !window.confirm("Excluir o andar “" + floor.title + "” e as seções dele? Nada é gravado até você salvar.")) return;
        state.floors = state.floors.filter((row) => row !== floor);
        state.shelves = state.shelves.filter((row) => row.floor_key !== floor._id);
        markDirty(); render(); return;
      }
      if (d.xsShelfDelete) {
        const shelf = findShelf(d.xsShelfDelete);
        if (!shelf || !window.confirm("Excluir a seção “" + shelf.title + "”? Nada é gravado até você salvar.")) return;
        state.shelves = state.shelves.filter((row) => row !== shelf);
        markDirty(); render(); return;
      }
      if (d.xsShelfAdd) {
        state.shelves.push({ _id: "new-shelf-" + (++tempId), key: "", floor_key: d.xsShelfAdd, title: "Nova seção", is_active: true, groups: [], subgroups: [], name_pattern: "", name_exclude: "", product_count: null });
        markDirty(); render(); return;
      }
    });
    host.addEventListener("input", (event) => {
      const d = event.target.dataset;
      if (d.xsFloorTitle) { const floor = findFloor(d.xsFloorTitle); if (floor) { floor.title = event.target.value; markDirty(); } return; }
      if (d.xsShelfTitle) { const shelf = findShelf(d.xsShelfTitle); if (shelf) { shelf.title = event.target.value; markDirty(); } return; }
      if (d.xsPattern) { const shelf = findShelf(d.xsPattern); if (shelf) { shelf.name_pattern = textToWords(event.target.value); markDirty(); } return; }
      if (d.xsExclude) { const shelf = findShelf(d.xsExclude); if (shelf) { shelf.name_exclude = textToWords(event.target.value); markDirty(); } }
    });
    host.addEventListener("change", (event) => {
      const d = event.target.dataset;
      if (d.xsFloorActive) { const floor = findFloor(d.xsFloorActive); if (floor) { floor.is_active = event.target.checked; markDirty(); render(); } return; }
      if (d.xsShelfActive) { const shelf = findShelf(d.xsShelfActive); if (shelf) { shelf.is_active = event.target.checked; markDirty(); render(); } return; }
      if (d.xsGroup) {
        const shelf = findShelf(d.xsGroup);
        if (!shelf) return;
        const rest = (shelf.groups || []).slice(1);
        shelf.groups = event.target.value ? [event.target.value].concat(rest.filter((name) => name !== event.target.value)) : rest;
        shelf.subgroups = [];
        markDirty(); render(); return;
      }
      if (d.xsSubgroup) {
        const shelf = findShelf(d.xsSubgroup);
        if (!shelf) return;
        const set = new Set(shelf.subgroups || []);
        if (event.target.checked) set.add(event.target.value); else set.delete(event.target.value);
        shelf.subgroups = [...set];
        markDirty();
      }
    });
    bound = true;
  }

  window.DonaExtraShelvesAdmin = { load };
})();
