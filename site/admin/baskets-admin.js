(() => {
  "use strict";

  // Cestas do Admin.
  //
  // Vocabulário único da tela:
  // - cesta: uma modalidade vendida na loja (ex.: Cesta Família);
  // - sessão: um grupo de produtos parecidos (ex.: Arroz), exibido como uma seção no site;
  // - produto: cada item da sessão; tem uma quantidade em cada cesta (0 = só opção de troca).

  const products = window.DonaAdminProductBridge;
  if (!products?.request) return;

  const { request, esc, money, effectivePrice, productCache, openProduct, toast } = products;
  const $ = (id) => document.getElementById(id);
  const ALERT_REFRESH_MS = 15 * 60 * 1000;
  const state = {
    baskets: [],
    types: [],
    pickerTypeKey: "",
    pickerQuery: "",
    pickerOffset: 0,
    pickerTotal: 0,
    pickerStatus: "all",
    pickerStockOnly: false,
    pickerProducts: [],
    pickerLoading: false,
    pickerError: "",
    pickerRequestId: 0,
    pickerDebounce: null,
    expandedTypeKeys: new Set(),
    draggedOption: null,
    loading: false,
    saving: false,
    dirty: false,
    creating: false,
    loaded: false,
    loadPromise: null,
    view: "sessions",
    viewBasketId: "",
    baseTypeVersions: {},
    basePriceVersions: {},
    loadedSignatures: new Map(),
    loadedPrices: new Map(),
    manageBaskets: [],
    manageOrderDirty: false,
    alertTimer: null,
  };

  function syncCatalogBasketMembership() {
    const catalogAdmin = window.DonaCatalogAdmin;
    if (typeof catalogAdmin?.syncBasketMembership === "function") {
      catalogAdmin.syncBasketMembership(productMembershipSnapshot());
    }
  }

  function markDirty() {
    state.dirty = true;
    const status = $("basket-dirty-state");
    if (status) {
      status.hidden = false;
      const changed = changedSessionCount();
      status.textContent = changed
        ? "Alterações não salvas · " + changed + (changed === 1 ? " sessão" : " sessões")
        : "Alterações não salvas";
    }
    syncCatalogBasketMembership();
  }

  function clearDirty() {
    state.dirty = false;
    const status = $("basket-dirty-state");
    if (status) status.hidden = true;
    syncCatalogBasketMembership();
  }

  function requireSavedGrid(action) {
    if (!state.dirty) return true;
    toast("Salve ou descarte as alterações da composição antes de " + action + ".");
    return false;
  }

  function populateBasketSources() {
    const select = $("basket-source-template");
    if (!select) return;
    const selected = select.value;
    const activeBaskets = state.baskets.filter((basket) => basket.is_active !== false);
    select.innerHTML = activeBaskets.map((basket) =>
      '<option value="' + esc(basket.id) + '">' + esc(basket.name) + '</option>'
    ).join("");
    if (activeBaskets.some((basket) => String(basket.id) === selected)) select.value = selected;
  }

  function openCreateBasketDialog() {
    if (!requireSavedGrid("criar outra cesta")) return;
    populateBasketSources();
    const form = $("basket-create-form");
    form?.reset();
    const dialog = $("basket-create-dialog");
    if (dialog && !dialog.open) dialog.showModal();
    $("basket-new-name")?.focus();
  }

  async function createBasketDraft(event) {
    event.preventDefault();
    if (state.creating || !requireSavedGrid("criar outra cesta")) return;
    const name = $("basket-new-name").value.trim();
    const sourceBasketId = $("basket-source-template").value;
    if (!name || !sourceBasketId) {
      toast("Informe o nome e escolha uma cesta para copiar.");
      return;
    }
    const submit = $("create-basket-submit");
    state.creating = true;
    submit.disabled = true;
    submit.textContent = "Criando…";
    try {
      const result = await request("basket_grid_create", {
        method: "POST",
        body: { name, source_basket_id: sourceBasketId },
      });
      $("basket-create-dialog").close();
      toast("Rascunho criado. Revise a composição e o valor antes de ativar.");
      await loadBaskets();
      const createdId = result.basket?.id;
      if (createdId) document.querySelector('[data-basket-card="' + createdId + '"]')?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (error) {
      toast(error.message || "Não foi possível criar a nova cesta.");
    } finally {
      state.creating = false;
      submit.disabled = false;
      submit.textContent = "Criar rascunho";
    }
  }

  async function setBasketActive(basketId, isActive, button) {
    if (!requireSavedGrid(isActive ? "ativar a cesta" : "tirar a cesta da loja")) return false;
    const basket = state.baskets.find((item) => String(item.id) === String(basketId))
      || state.manageBaskets.find((item) => String(item.id) === String(basketId));
    if (!basket) return false;
    const question = isActive
      ? "Ativar “" + basket.name + "” na loja? Ela ficará disponível para venda."
      : "Tirar “" + basket.name + "” da loja? Ela continua na grade como rascunho, com a composição guardada, para você reativar depois.";
    if (!window.confirm(question)) return false;
    const label = button?.textContent;
    if (button) { button.disabled = true; button.textContent = isActive ? "Ativando…" : "Tirando…"; }
    try {
      await request("basket_set_active", { method: "POST", body: { basket_id: basket.id, is_active: isActive } });
      toast(isActive ? "Cesta ativada na loja." : "Cesta tirada da loja. Ela continua na grade como rascunho.");
      await loadBaskets();
      if ($("basket-manage-dialog")?.open) await loadManageBaskets();
      refreshAlerts();
      return true;
    } catch (error) {
      toast(error.message || "Não foi possível alterar a situação da cesta.");
      return false;
    } finally {
      if (button?.isConnected) { button.disabled = false; button.textContent = label; }
    }
  }

  function typeKey(type, index = 0) {
    return String(type.id || type._key || ("new-" + index));
  }

  function findType(key) {
    return state.types.find((type, index) => typeKey(type, index) === String(key));
  }

  function sessionKey(type, index = 0) {
    return String(type.session_id || type.id || type._key || ("session-" + index));
  }

  function typeTitleField(key) {
    const host = $("admin-baskets");
    return host && Array.from(host.querySelectorAll("[data-type-title]"))
      .find((field) => field.dataset.typeTitle === String(key)) || null;
  }

  function sessionElement(key) {
    return document.getElementById("basket-type-" + key);
  }

  function revealSession(key, focusTitle = false) {
    state.expandedTypeKeys.add(String(key));
    if (state.view !== "sessions") setBasketView("sessions");
    else renderGrid();
    sessionElement(key)?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusTitle) typeTitleField(key)?.focus({ preventScroll: true });
  }

  function normalizeSessionSlots() {
    const nextBySession = new Map();
    state.types.forEach((type, index) => {
      const id = sessionKey(type, index);
      type.session_id = id;
      const next = (nextBySession.get(id) || 0) + 1;
      nextBySession.set(id, next);
      type.slot_order = next;
    });
  }

  function newUuid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
      const random = Math.random() * 16 | 0;
      return (char === "x" ? random : (random & 3 | 8)).toString(16);
    });
  }

  function quantityValue(value) {
    const number = Number(value || 0);
    return Number.isFinite(number) ? String(number) : "0";
  }

  // O preço é digitado como no Brasil ("1234,50"); ponto também é aceito.
  function priceInputValue(value) {
    if (typeof value === "string") return value;
    return (Math.max(0, Number(value || 0)) / 100).toFixed(2).replace(".", ",");
  }

  function parsePriceCents(value) {
    let normalized = String(value ?? "").trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
    if (normalized.includes(",")) normalized = normalized.replace(/\./g, "").replace(",", ".");
    if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(normalized)) return null;
    const number = Number(normalized);
    return Number.isFinite(number) && number >= 0 && number <= 1000000
      ? Math.round(number * 100)
      : null;
  }

  function productSellableStock(product) {
    if (product?.sellable_stock == null || product.sellable_stock === "") return null;
    const value = Number(product.sellable_stock);
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  function canSelectAsBasketDefault(product) {
    const sellable = productSellableStock(product);
    if (product?.basket_stock_reason && product.basket_stock_reason !== "available") return false;
    return product?.is_active !== false && (sellable === null || sellable > 0);
  }

  function productStatus(product) {
    if (product?.basket_stock_reason === "expired") return { text: "Validade vencida", className: "is-no-stock" };
    if (product?.basket_stock_reason === "price_unavailable") return { text: "Sem preço válido", className: "is-no-stock" };
    if (product?.basket_stock_reason === "stock_unavailable") return { text: "Saldo indisponível", className: "is-no-stock" };
    if (product?.is_active === true && productSellableStock(product) === 0) return { text: "Sem saldo vendável", className: "is-no-stock" };
    if (product?.is_active === true) return { text: "Ativo", className: "is-active" };
    if (product?.is_active === false) return { text: "Inativo", className: "is-inactive" };
    return { text: "Status indisponível", className: "is-unknown" };
  }

  function basketDefaultAvailability(type) {
    const unavailableProducts = new Set();
    const affectedBaskets = new Set();
    (type?.options || []).forEach((option, index) => {
      const configured = Object.entries(option.quantities || {}).filter(([, quantity]) => Number(quantity || 0) > 0);
      const product = option.product || productCache.get(String(option.product_id)) || {};
      if (!configured.length || canSelectAsBasketDefault(product)) return;
      unavailableProducts.add(String(option.product_id || product.id || "missing-" + index));
      configured.forEach(([basketId]) => affectedBaskets.add(String(basketId)));
    });
    return { productCount: unavailableProducts.size, basketCount: affectedBaskets.size };
  }

  function optionProduct(option) {
    return option.product || productCache.get(String(option.product_id)) || {};
  }

  function safeProductImageUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw, window.location.href);
      return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
    } catch (_) {
      return "";
    }
  }

  function productImageMarkup(product, className) {
    const imageUrl = safeProductImageUrl(product?.image_url);
    return '<span class="' + esc(className || "basket-product-photo") + '">' +
      (imageUrl ? '<img src="' + esc(imageUrl) + '" alt="" loading="lazy" decoding="async" draggable="false" data-basket-product-image>' : "") +
      '<span class="basket-product-photo-placeholder"' + (imageUrl ? " hidden" : "") + '>DA</span></span>';
  }

  function optionUnitPriceCents(option) {
    const product = optionProduct(option);
    const price = Number(product.effective_price_cents ?? effectivePrice(product));
    return Number.isFinite(price) && price >= 0 ? Math.round(price) : 0;
  }

  function costText(product) {
    const costNumber = product.cost == null || product.cost === "" ? null : Number(product.cost);
    return costNumber != null && Number.isFinite(costNumber) && costNumber >= 0
      ? "Custo " + money(Math.round(costNumber * 100))
      : "Custo não informado";
  }

  // Papel do produto no site: "troca" (outra marca do mesmo produto, padrão),
  // "leve" (aparece em "Leve também"), "ambos" (aparece nas duas) ou "oculto" (não aparece).
  const SITE_ROLES = [["troca", "Troca de marca"], ["leve", "Leve também"], ["ambos", "Troca e Leve também"], ["oculto", "Não mostrar"]];

  function optionRole(option) {
    const role = String(option?.metadata?.site_role || "");
    return role === "leve" || role === "ambos" || role === "oculto" ? role : "troca";
  }

  function setOptionRole(option, role) {
    const metadata = { ...(option.metadata || {}) };
    metadata.site_role = role === "leve" || role === "ambos" || role === "oculto" ? role : "troca";
    option.metadata = metadata;
  }

  // Substituto: quando o produto padrão acaba, o site coloca este no lugar e o Admin avisa no celular.
  function setOptionSubstitute(option, productId) {
    const metadata = { ...(option.metadata || {}) };
    if (productId) metadata.substitute_product_id = String(productId);
    else delete metadata.substitute_product_id;
    option.metadata = metadata;
  }

  function substituteMarkup(type, key, option, name) {
    if (!optionIsIncluded(option)) return "";
    const current = String(option?.metadata?.substitute_product_id || "");
    const choices = (type.options || []).filter((other) => String(other.product_id) !== String(option.product_id));
    if (!choices.length) return '<small class="basket-option-substitute is-missing">Sem substituto: adicione outro produto a esta sessão.</small>';
    const valid = choices.some((other) => String(other.product_id) === current);
    return '<label class="basket-option-substitute' + (valid ? "" : " is-missing") + '"><span>Se acabar, entra:</span>' +
      '<select data-option-substitute="' + esc(key) + '" data-product-id="' + esc(option.product_id) + '" aria-label="Produto que substitui ' + esc(name) + ' quando acabar">' +
      '<option value=""' + (valid ? "" : " selected") + '>Escolha o substituto</option>' +
      choices.map((other) => {
        const id = String(other.product_id);
        return '<option value="' + esc(id) + '"' + (valid && id === current ? " selected" : "") + '>' + esc(optionProduct(other).name || "Produto") + '</option>';
      }).join("") + '</select></label>';
  }

  function aisleSelectMarkup(type, key) {
    if (!Array.isArray(state.aisles)) return "";
    const current = String(type.aisle_key || "");
    const options = '<option value=""' + (current ? "" : " selected") + '>Escolha o corredor</option>' +
      state.aisles.map((aisle) => '<option value="' + esc(aisle.key) + '"' + (aisle.key === current ? " selected" : "") + '>' + esc(aisle.title) + '</option>').join("");
    return '<label class="basket-session-title-field basket-session-aisle-field"><span>Corredor no site</span><select data-type-aisle="' + esc(key) + '">' + options + '</select></label>';
  }

  // Assinatura do conteúdo de uma sessão (título, ordem dos produtos e quantidades).
  // Serve para marcar a sessão como "alterada" e para conferir só o que mudou ao salvar.
  function typeSignature(type) {
    return JSON.stringify([
      String(type.title || "").trim(),
      String(type.aisle_key || ""),
      (type.options || []).map((option) => [
        String(option.product_id),
        optionRole(option),
        String(option?.metadata?.substitute_product_id || ""),
        Object.entries(option.quantities || {})
          .map(([basketId, quantity]) => [String(basketId).toLowerCase(), Number(quantity || 0)])
          .filter(([, quantity]) => quantity !== 0)
          .sort(([left], [right]) => left.localeCompare(right)),
      ]),
    ]);
  }

  function isTypeChanged(type) {
    if (!type.id) return true;
    return state.loadedSignatures.get(String(type.id)) !== typeSignature(type);
  }

  function changedSessionCount() {
    const current = new Set(state.types.filter((type) => type.id).map((type) => String(type.id)));
    const removed = Array.from(state.loadedSignatures.keys()).filter((id) => !current.has(id)).length;
    return state.types.filter(isTypeChanged).length + removed;
  }

  function sessionQuantityTotal(type, basketId) {
    return (type.options || []).reduce((sum, option) => sum + Math.max(0, Number(option.quantities?.[basketId] || 0) || 0), 0);
  }

  function renderOptions(type, key) {
    const options = Array.isArray(type.options) ? type.options : [];
    const baskets = state.baskets || [];
    const rows = options.map((option, index) => {
      const product = optionProduct(option);
      const status = productStatus(product);
      const price = optionUnitPriceCents(option);
      const sellableStock = productSellableStock(product);
      const stock = sellableStock == null ? "vendável não informado" : "vendável " + quantityValue(sellableStock);
      const physical = product.stock == null ? "" : " · físico " + quantityValue(product.stock);
      const productId = String(option.product_id);
      const name = product.name || "Produto";
      const brand = [product.brand, product.sku && ("SKU " + product.sku)].filter(Boolean).join(" · ");
      const included = optionIsIncluded(option);
      const role = optionRole(option);
      const roleCell = '<td class="basket-grid-role-cell"><select data-option-role="' + esc(key) + '" data-product-id="' + esc(productId) + '" aria-label="Como ' + esc(name) + ' aparece no site">' +
        SITE_ROLES.map(([value, label]) => '<option value="' + value + '"' + (value === role ? " selected" : "") + '>' + label + '</option>').join("") + '</select></td>';
      const quantityCells = baskets.map((basket) => {
        const value = quantityValue(option.quantities?.[basket.id] ?? 0);
        return '<td class="basket-grid-qty"><input type="number" min="0" max="999" step="1" inputmode="numeric" value="' + esc(value) + '" data-option-quantity="' + esc(key) + '" data-type-key="' + esc(key) + '" data-product-id="' + esc(productId) + '" data-basket-id="' + esc(basket.id) + '" aria-label="Quantidade de ' + esc(name) + ' na cesta ' + esc(basket.name) + '"></td>';
      }).join("");
      return '<tr class="basket-grid-option' + (included ? " is-included" : "") + ' is-role-' + role + '" data-option-id="' + esc(productId) + '" data-type-key="' + esc(key) + '">' +
        '<td class="basket-grid-order-cell"><span class="basket-option-drag-grip" draggable="true" title="Arraste para mudar a ordem" aria-hidden="true">⠿</span>' +
          '<button class="basket-option-rank" type="button" data-rank-option="' + esc(productId) + '" data-type-key="' + esc(key) + '" title="Mover para outra posição" aria-label="Posição ' + (index + 1) + ' de ' + options.length + '. Mover ' + esc(name) + ' para outra posição">' + (index + 1) + '</button>' +
          '<span class="basket-option-move-buttons">' +
          '<button class="text-button" type="button" data-move-option="-1" data-type-key="' + esc(key) + '" data-product-id="' + esc(productId) + '" aria-label="Mover ' + esc(name) + ' para cima"' + (index === 0 ? " disabled" : "") + '>↑</button>' +
          '<button class="text-button" type="button" data-move-option="1" data-type-key="' + esc(key) + '" data-product-id="' + esc(productId) + '" aria-label="Mover ' + esc(name) + ' para baixo"' + (index === options.length - 1 ? " disabled" : "") + '>↓</button>' +
          '</span></td>' +
        '<td class="basket-grid-product-cell"><div class="basket-grid-product">' + productImageMarkup(product, "basket-grid-option-photo") +
          '<div class="basket-grid-option-copy"><strong>' + esc(name) + '</strong><span>' + esc(brand || "Marca e SKU não informados") + '</span>' +
          '<small><b>' + money(price) + '</b> / un. · ' + esc(stock) + esc(physical) + ' · ' + esc(costText(product)) + '</small>' +
          '<small class="basket-option-status ' + status.className + '">' + status.text + '</small>' + substituteMarkup(type, key, option, name) + '</div></div></td>' +
        roleCell + quantityCells +
        '<td class="basket-grid-actions-cell"><button class="text-button product-edit-mini" type="button" data-edit-product="' + esc(productId) + '">Editar</button>' +
          '<button class="text-button danger-text" type="button" data-remove-option="true" data-type-key="' + esc(key) + '" data-product-id="' + esc(productId) + '" aria-label="Remover ' + esc(name) + ' da sessão">Remover</button></td>' +
        '</tr>';
    }).join("");
    const head = '<thead><tr><th class="basket-grid-order-cell" scope="col">#</th><th class="basket-grid-product-cell" scope="col">Produto</th><th class="basket-grid-role-cell" scope="col" title="Troca de marca: aparece em Trocar. Leve também: aparece no fim do corredor. Não mostrar: fica fora do site.">No site</th>' +
      baskets.map((basket) => '<th class="basket-grid-qty" scope="col" title="' + esc(basket.name) + '"><span>' + esc(basket.name) + '</span>' + (basket.is_active === false ? '<small>rascunho</small>' : "") + '</th>').join("") +
      '<th class="basket-grid-actions-cell" scope="col"><span class="visually-hidden">Ações</span></th></tr></thead>';
    const foot = '<tfoot><tr><th class="basket-grid-total-label" colspan="3" scope="row">Unidades da sessão em cada cesta</th>' +
      baskets.map((basket) => '<td class="basket-grid-qty" data-session-total="' + esc(key) + '" data-basket-id="' + esc(basket.id) + '">' + sessionQuantityTotal(type, basket.id) + '</td>').join("") +
      '<td></td></tr></tfoot>';
    const table = rows
      ? '<div class="basket-qty-table-wrap"><table class="basket-qty-table" aria-label="Produtos da sessão ' + esc(type.title || "sem título") + '">' + head + '<tbody>' + rows + '</tbody>' + foot + '</table></div>'
      : '<p class="admin-muted basket-grid-empty-options">Nenhum produto nesta sessão. Use “Adicionar produtos” e busque no painel ao lado. Uma sessão precisa de pelo menos um produto para ser salva.</p>';
    return '<div class="basket-grid-products-heading"><p>Digite quantas unidades de cada produto vão em cada cesta. Zero deixa o produto só como opção no site; a coluna “No site” diz se ele aparece em Trocar, em “Leve também” ou não aparece.</p>' +
      '<div class="basket-grid-products-actions"><button class="button button-outline basket-grid-add-option" type="button" data-add-variation="' + esc(key) + '">Adicionar produtos</button>' +
      '<button class="button button-outline basket-grid-sort-options" type="button" data-sort-options="' + esc(key) + '">Ordenar A–Z</button></div></div>' + table;
  }

  function basketProductsSumCents(basketId) {
    return state.types.reduce((total, type) => {
      return total + (type.options || []).reduce((subtotal, option) => {
        const quantity = Number(option.quantities?.[basketId] || 0);
        const product = option.product || productCache.get(String(option.product_id)) || {};
        const unitPrice = Number(product.effective_price_cents ?? effectivePrice(product));
        if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice < 0) return subtotal;
        return subtotal + Math.round(unitPrice) * quantity;
      }, 0);
    }, 0);
  }

  // Produtos da composição padrão que a loja não consegue vender (vencido, sem saldo, inativo...).
  // A loja tira esses produtos da cesta e desconta o preço deles, então o valor exibido fica
  // abaixo do valor padrão digitado aqui. Este aviso mostra o tamanho do desconto e o motivo.
  function basketUnavailableImpact(basketId) {
    const items = [];
    let cents = 0;
    state.types.forEach((type) => {
      (type.options || []).forEach((option) => {
        const quantity = Number(option.quantities?.[basketId] || 0);
        if (!Number.isFinite(quantity) || quantity <= 0) return;
        const product = option.product || productCache.get(String(option.product_id)) || {};
        if (canSelectAsBasketDefault(product)) return;
        const unitPrice = Number(product.effective_price_cents ?? effectivePrice(product)) || 0;
        const lineCents = Math.round(unitPrice) * quantity;
        const status = productStatus(product);
        cents += lineCents;
        items.push({ name: String(product.name || "Produto"), reason: status.text, quantity, cents: lineCents });
      });
    });
    return { cents, items };
  }

  const EXPIRING_SOON_DAYS = 7;

  function localDateKey(date) {
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  // Produtos da composição padrão que ainda podem ser vendidos, mas vencem em poucos dias.
  function basketExpiringSoon(basketId, now = new Date()) {
    const today = localDateKey(now);
    const limitDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + EXPIRING_SOON_DAYS);
    const limit = localDateKey(limitDate);
    const items = [];
    state.types.forEach((type) => {
      (type.options || []).forEach((option) => {
        const quantity = Number(option.quantities?.[basketId] || 0);
        if (!Number.isFinite(quantity) || quantity <= 0) return;
        const product = option.product || productCache.get(String(option.product_id)) || {};
        if (!canSelectAsBasketDefault(product)) return;
        const validity = String(product.validity_date || "").slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(validity) || validity < today || validity > limit) return;
        items.push({ name: String(product.name || "Produto"), validity, quantity });
      });
    });
    return items.sort((left, right) => left.validity.localeCompare(right.validity));
  }

  function brDate(isoDate) {
    const [year, month, day] = isoDate.split("-");
    return day + "/" + month + "/" + year;
  }

  function basketUnavailableNoticeMarkup(basketId) {
    const impact = basketUnavailableImpact(basketId);
    const expiring = basketExpiringSoon(basketId);
    let html = "";
    if (impact.items.length) {
      const list = impact.items.map((item) =>
        "<li>" + esc(item.quantity + "x " + item.name) + " — <b>" + esc(item.reason) + "</b></li>").join("");
      html += '<strong>A loja vai mostrar ' + money(impact.cents) + ' a menos que o valor digitado.</strong>' +
        '<span>Estes produtos da composição padrão não podem ser vendidos agora e saem da cesta:</span><ul>' + list + '</ul>' +
        '<span>Passe a quantidade para outro produto da sessão, informe a nova validade ou tire o produto da cesta.</span>';
    }
    if (expiring.length) {
      const list = expiring.map((item) =>
        "<li>" + esc(item.quantity + "x " + item.name) + " — vence em <b>" + esc(brDate(item.validity)) + "</b></li>").join("");
      html += '<div class="basket-expiring-soon"><strong>Atenção: vencem em até ' + EXPIRING_SOON_DAYS + ' dias</strong>' +
        '<span>Se a validade não for atualizada, estes produtos saem da cesta e o preço na loja fica abaixo do digitado:</span><ul>' + list + '</ul></div>';
    }
    return html;
  }

  function basketProductsCostSummary(basketId) {
    let totalCents = 0;
    let missingProducts = 0;
    state.types.forEach((type) => {
      (type.options || []).forEach((option) => {
        const quantity = Number(option.quantities?.[basketId] || 0);
        if (!Number.isFinite(quantity) || quantity <= 0) return;
        const product = option.product || productCache.get(String(option.product_id)) || {};
        const rawCost = product.cost;
        if (rawCost == null || String(rawCost).trim() === "") {
          missingProducts += 1;
          return;
        }
        const unitCost = Number(rawCost);
        if (!Number.isFinite(unitCost) || unitCost < 0) {
          missingProducts += 1;
          return;
        }
        totalCents += Math.round((unitCost * quantity + Number.EPSILON) * 100);
      });
    });
    return { totalCents, missingProducts };
  }

  function percentText(value) {
    const formatted = Math.abs(value).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const sign = value > 0 ? "+" : value < 0 ? "−" : "";
    return sign + formatted + "%";
  }

  // Markup: quanto o preço está acima do custo. Margem: quanto do preço de venda sobra.
  function basketPriceCostMarkup(basketId, rawPrice) {
    const cost = basketProductsCostSummary(basketId);
    const priceCents = parsePriceCents(rawPrice);
    if (cost.missingProducts) return { state: "incomplete", value: "Não calculável", margin: "—" };
    if (priceCents == null) return { state: "unavailable", value: "Informe o preço", margin: "—" };
    if (cost.totalCents <= 0) return { state: "unavailable", value: "Custo zerado", margin: "—" };

    const differencePercent = ((priceCents - cost.totalCents) / cost.totalCents) * 100;
    const marginPercent = priceCents > 0 ? ((priceCents - cost.totalCents) / priceCents) * 100 : null;
    return {
      state: differencePercent > 0 ? "positive" : differencePercent < 0 ? "negative" : "neutral",
      value: percentText(differencePercent),
      margin: marginPercent == null ? "—" : percentText(marginPercent),
    };
  }

  function costSummaryText(cost) {
    return cost.missingProducts
      ? " · " + cost.missingProducts + (cost.missingProducts === 1 ? " produto sem custo" : " produtos sem custo")
      : "";
  }

  function updateBasketProductSums() {
    document.querySelectorAll("[data-basket-product-sum]").forEach((summary) => {
      const value = summary.querySelector("strong");
      if (value) value.textContent = money(basketProductsSumCents(summary.dataset.basketProductSum));
    });
    document.querySelectorAll("[data-basket-product-cost]").forEach((summary) => {
      const label = summary.querySelector(".basket-default-price-cost-label");
      const value = summary.querySelector("strong");
      const note = summary.querySelector(".basket-default-price-cost-note");
      const cost = basketProductsCostSummary(summary.dataset.basketProductCost);
      if (label) label.textContent = cost.missingProducts ? "Custo parcial:" : "Soma de custo:";
      if (value) value.textContent = money(cost.totalCents);
      if (note) note.textContent = costSummaryText(cost);
      summary.dataset.incomplete = cost.missingProducts ? "true" : "false";
    });
    document.querySelectorAll("[data-basket-unavailable]").forEach((notice) => {
      const html = basketUnavailableNoticeMarkup(notice.dataset.basketUnavailable);
      notice.innerHTML = html;
      notice.hidden = !html;
    });
    document.querySelectorAll("[data-basket-price-markup]").forEach((summary) => {
      const basket = state.baskets.find((item) => String(item.id) === String(summary.dataset.basketPriceMarkup));
      const markup = basketPriceCostMarkup(summary.dataset.basketPriceMarkup, basket?.default_price_value);
      const value = summary.querySelector("[data-markup-value]");
      const margin = summary.querySelector("[data-margin-value]");
      if (value) value.textContent = markup.value;
      if (margin) margin.textContent = markup.margin;
      summary.dataset.state = markup.state;
    });
  }

  function basketStatusBadge(basket) {
    return basket.is_active !== false
      ? '<span class="basket-state-badge is-live">Ativa na loja</span>'
      : '<span class="basket-state-badge is-draft">Rascunho · fora da loja</span>';
  }

  // Conferência com o que o site público mostra agora (só para cestas ativas).
  function basketSiteCheckMarkup(basket) {
    if (basket.is_active === false) return "";
    if (basket.site_checked !== true) return "";
    const differences = Array.isArray(basket.site_differences) ? basket.site_differences : [];
    const typed = Number(basket.default_price_cents);
    const site = basket.site_price_cents;
    let html = '<div class="basket-site-check" data-basket-site-check="' + esc(basket.id) + '">';
    if (typeof site === "number" && Number.isFinite(site)) {
      const same = site === typed;
      html += '<div class="basket-site-price" data-state="' + (same ? "ok" : "diff") + '">Preço no site agora: <strong>' + money(site) + '</strong> ' +
        (same ? '<span>· igual ao digitado</span>' : '<span>· diferente do digitado (' + money(typed) + ')</span>') + '</div>';
    }
    if (differences.length) {
      html += '<div class="basket-site-diff" role="alert"><strong>O site não está igual à sua configuração:</strong><ul>' +
        differences.map((item) => {
          const grid = Number(item.grid_quantity || 0);
          const siteQuantity = Number(item.site_quantity || 0);
          const text = grid > 0 && siteQuantity === 0 ? "saiu da cesta no site"
            : grid === 0 ? "está no site mas não na sua configuração"
            : "no site vai " + siteQuantity + " (você configurou " + grid + ")";
          return '<li>' + esc((grid > 0 ? grid : siteQuantity) + 'x ' + item.name) + ' <small>(' + esc(item.session) + ')</small> — <b>' + esc(text) + '</b></li>';
        }).join("") + '</ul>' +
        '<button class="button button-outline" type="button" data-basket-public-sync>Refazer as cestas no site</button></div>';
    } else if (typeof site === "number") {
      html += '<div class="basket-site-ok">Produtos: o site leva exatamente o que você configurou.</div>';
    }
    return html + '</div>';
  }

  async function syncPublicBaskets(button) {
    if (!requireSavedGrid("refazer as cestas no site")) return;
    const label = button?.textContent;
    if (button) { button.disabled = true; button.textContent = "Refazendo…"; }
    try {
      await request("basket_public_sync", { method: "POST", body: {} });
      toast("Cestas refeitas no site a partir da sua configuração.");
      await loadBaskets();
    } catch (error) {
      toast(error.message || "Não foi possível refazer as cestas no site.");
    } finally {
      if (button?.isConnected) { button.disabled = false; button.textContent = label; }
    }
  }

  function basketPriceCardsMarkup(baskets) {
    return '<section class="basket-default-prices" aria-labelledby="basket-default-prices-title">' +
      '<div class="basket-default-prices-heading"><h3 id="basket-default-prices-title">Valores padrão das cestas</h3><p>O preço de venda, o custo, o markup e a margem atualizam enquanto você edita.</p></div>' +
      '<div class="basket-default-prices-grid">' + baskets.map((basket) => {
        const cost = basketProductsCostSummary(basket.id);
        const defaultPrice = priceInputValue(basket.default_price_value ?? basket.default_price_cents);
        const markup = basketPriceCostMarkup(basket.id, defaultPrice);
        const basketIsActive = basket.is_active !== false;
        const activateButton = basketIsActive ? ""
          : '<button class="button button-outline basket-activate-button" type="button" data-activate-basket="' + esc(basket.id) + '">Ativar na loja</button>';
        const notice = basketUnavailableNoticeMarkup(basket.id);
        return '<div class="basket-default-price" data-basket-card="' + esc(basket.id) + '">' +
          '<div class="basket-default-price-heading"><span>' + esc(basket.name) + '</span>' + basketStatusBadge(basket) + '</div>' +
          '<label class="basket-default-price-input"><span>R$</span><input type="text" inputmode="decimal" autocomplete="off" value="' + esc(defaultPrice) + '" data-basket-price="' + esc(basket.id) + '" aria-label="Valor padrão da cesta ' + esc(basket.name) + '" placeholder="0,00"></label>' +
          '<small class="basket-default-price-sum" data-basket-product-sum="' + esc(basket.id) + '" aria-live="polite">Soma de venda: <strong>' + money(basketProductsSumCents(basket.id)) + '</strong></small>' +
          '<small class="basket-default-price-sum basket-default-price-cost" data-basket-product-cost="' + esc(basket.id) + '" data-incomplete="' + (cost.missingProducts ? "true" : "false") + '" aria-live="polite"><span class="basket-default-price-cost-label">' + (cost.missingProducts ? "Custo parcial:" : "Soma de custo:") + '</span><strong>' + money(cost.totalCents) + '</strong><span class="basket-default-price-cost-note">' + costSummaryText(cost) + '</span></small>' +
          '<small class="basket-default-price-sum basket-default-price-markup" data-basket-price-markup="' + esc(basket.id) + '" data-state="' + markup.state + '" aria-live="polite" title="Markup = (preço − custo) ÷ custo. Margem = (preço − custo) ÷ preço.">Markup: <strong data-markup-value>' + esc(markup.value) + '</strong> · Margem: <strong data-margin-value>' + esc(markup.margin) + '</strong></small>' +
          '<div class="basket-unavailable-notice" role="alert" data-basket-unavailable="' + esc(basket.id) + '"' + (notice ? "" : " hidden") + '>' + notice + '</div>' +
          basketSiteCheckMarkup(basket) +
          '<div class="basket-default-price-actions"><button class="text-button" type="button" data-view-basket="' + esc(basket.id) + '">Ver o que vai nesta cesta</button>' + activateButton + '</div>' +
          '</div>';
      }).join("") + '</div></section>';
  }

  function syncPickerTypeSelect() {
    const select = $("picker-type-select");
    if (!select) return;
    const current = state.pickerTypeKey;
    select.innerHTML = state.types.map((type, index) => {
      const key = typeKey(type, index);
      const label = String(type.title || "Nova sessão").trim() || "Nova sessão";
      return '<option value="' + esc(key) + '">' + esc(label) + '</option>';
    }).join("");
    if (state.types.some((type, index) => typeKey(type, index) === current)) select.value = current;
    else if (state.types.length) {
      state.pickerTypeKey = typeKey(state.types[0], 0);
      select.value = state.pickerTypeKey;
    }
    select.disabled = state.types.length === 0;
  }

  function renderPickerResults() {
    const host = $("picker-results");
    if (!host) return;
    const targetType = findType(state.pickerTypeKey);
    if (!targetType) {
      host.innerHTML = '<p class="admin-muted basket-picker-empty">Crie uma sessão para escolher onde incluir os produtos.</p>';
      const count = $("picker-result-count");
      if (count) count.textContent = "escolha uma sessão";
      const more = $("picker-more");
      if (more) { more.hidden = true; more.disabled = true; }
      return;
    }
    const targetIds = new Set((targetType.options || []).map((option) => String(option.product_id)));
    const rows = state.pickerProducts.map((product) => {
      const id = String(product.id);
      const sameType = targetIds.has(id);
      const memberships = state.types.filter((type) => (type.options || []).some((option) => String(option.product_id) === id));
      const elsewhere = memberships.filter((type) => type !== targetType);
      const status = productStatus(product);
      const stock = productSellableStock(product);
      const protectedElsewhere = elsewhere.some((type) => (type.options || []).length === 1
        && Object.values((type.options || []).find((option) => String(option.product_id) === id)?.quantities || {}).some((quantity) => Number(quantity || 0) > 0));
      const actionText = sameType ? "Já está nesta sessão" : (elsewhere.length ? (protectedElsewhere ? "Adicionar cópia" : "Mover para esta sessão") : "Adicionar");
      const whereText = elsewhere.length ? '<small class="basket-picker-where">Hoje em: ' + esc(elsewhere.map((type) => type.title || "sem título").join(", ")) + '</small>' : "";
      return '<article class="basket-picker-product"><div class="basket-picker-product-photo">' + productImageMarkup(product, "basket-picker-photo") + '</div><div class="basket-picker-product-info"><strong>' + esc(product.name || "Produto sem nome") + '</strong><small>' + esc([product.brand, product.sku && ("SKU " + product.sku), product.gtin && ("EAN " + product.gtin)].filter(Boolean).join(" · ") || "Marca e código não informados") + '</small><span class="basket-picker-product-meta"><b>' + money(product.effective_price_cents ?? effectivePrice(product)) + '</b><small>' + (stock == null ? "Saldo não informado" : "Vendável " + quantityValue(stock)) + '</small></span><span class="basket-option-status ' + status.className + '">' + status.text + '</span>' + whereText + '</div><button class="button ' + (sameType ? "button-outline" : "button-primary") + ' basket-picker-add" type="button" data-add-picker-product="' + esc(id) + '"' + (sameType ? " disabled" : "") + '>' + actionText + '</button></article>';
    }).join("");
    if (rows) host.innerHTML = rows + (state.pickerLoading ? '<p class="basket-picker-loading">Buscando mais produtos…</p>' : "");
    else if (state.pickerLoading) host.innerHTML = '<p class="admin-muted basket-picker-loading">Buscando produtos…</p>';
    else if (state.pickerError) host.innerHTML = '<p class="admin-muted basket-picker-error" role="alert">' + esc(state.pickerError) + '</p>';
    else host.innerHTML = '<p class="admin-muted basket-picker-empty">Nenhum produto encontrado. Ajuste a busca ou os filtros.</p>';
    const count = $("picker-result-count");
    if (count) count.textContent = state.pickerProducts.length + (state.pickerTotal ? " de " + state.pickerTotal : "") + " produtos";
    const more = $("picker-more");
    if (more) {
      more.hidden = state.pickerOffset >= state.pickerTotal || state.pickerTotal === 0;
      more.disabled = state.pickerLoading;
      more.textContent = state.pickerLoading ? "Carregando…" : "Carregar mais produtos";
    }
  }

  function sessionGroups() {
    const groups = [];
    const groupBySession = new Map();
    state.types.forEach((type, index) => {
      const sessionId = sessionKey(type, index);
      let group = groupBySession.get(sessionId);
      if (!group) {
        group = { sessionId, title: type.title || "", slots: [] };
        groupBySession.set(sessionId, group);
        groups.push(group);
      }
      group.slots.push({ type, index });
    });
    return groups;
  }

  function renderSessions() {
    const host = $("admin-baskets");
    if (!host) return;
    const types = state.types || [];
    if (!types.length) {
      host.innerHTML = '<p class="admin-muted basket-grid-empty">Nenhuma sessão cadastrada. Use “Nova sessão” para começar a montar as cestas.</p>';
      return;
    }
    const groups = sessionGroups();
    const sessions = groups.map((group, groupIndex) => {
      const entry = group.slots[0];
      const type = entry.type;
      const key = typeKey(type, entry.index);
      const expanded = state.expandedTypeKeys.has(key);
      const changed = isTypeChanged(type);
      const optionCount = (type.options || []).length;
      const includedCount = (type.options || []).filter(optionIsIncluded).length;
      const unavailable = basketDefaultAvailability(type);
      const warning = unavailable.productCount
        ? (unavailable.productCount + (unavailable.productCount === 1 ? " produto da composição indisponível" : " produtos da composição indisponíveis") + " em " + unavailable.basketCount + (unavailable.basketCount === 1 ? " cesta." : " cestas."))
        : "";
      const leveCount = (type.options || []).filter((option) => ["leve", "ambos"].includes(optionRole(option))).length;
      const hiddenCount = (type.options || []).filter((option) => optionRole(option) === "oculto").length;
      const aisleWarning = Array.isArray(state.aisles) && !type.aisle_key
        ? '<p class="basket-session-warning" role="status">⚠ Sem corredor: no site esta sessão aparece em “Outros produtos”.</p>' : "";
      const emptyWarning = optionCount ? "" : '<p class="basket-session-warning is-empty" role="status">Sessão sem produtos: adicione pelo menos um ou exclua a sessão.</p>';
      const titleField = '<label class="basket-session-title-field"><span>Título da sessão no site</span><input type="text" maxlength="180" placeholder="Ex.: Arroz" value="' + esc(group.title) + '" data-type-title="' + esc(key) + '"></label>';
      const orderButtons = '<div class="basket-grid-order"><button class="text-button" type="button" data-move-type="-1" data-type-key="' + esc(key) + '" aria-label="Subir sessão ' + esc(group.title || "sem título") + '"' + (groupIndex === 0 ? " disabled" : "") + '>↑</button><button class="text-button" type="button" data-move-type="1" data-type-key="' + esc(key) + '" aria-label="Descer sessão ' + esc(group.title || "sem título") + '"' + (groupIndex === groups.length - 1 ? " disabled" : "") + '>↓</button></div>';
      const toggle = '<button class="basket-type-toggle" type="button" data-toggle-type="' + esc(key) + '" aria-expanded="' + (expanded ? "true" : "false") + '" aria-controls="basket-type-details-' + esc(key) + '"><span class="basket-type-chevron" aria-hidden="true">' + (expanded ? "−" : "+") + '</span><span class="basket-type-summary-copy"><strong>' + (expanded ? "Fechar produtos" : "Abrir produtos") + '</strong><small>' + optionCount + (optionCount === 1 ? " produto" : " produtos") + ' · ' + includedCount + ' na composição' + (leveCount ? ' · ' + leveCount + ' em Leve também' : '') + (hiddenCount ? ' · ' + hiddenCount + ' não mostrados' : '') + '</small></span></button>';
      const deleteButton = '<button class="text-button danger-text" type="button" data-delete-type="' + esc(key) + '" aria-label="Excluir sessão ' + esc(group.title || "sem título") + '">Excluir sessão</button>';
      const changedBadge = changed ? '<span class="basket-session-changed" data-session-changed="' + esc(key) + '">' + (type.id ? "Alterada" : "Nova") + '</span>' : '<span class="basket-session-changed" data-session-changed="' + esc(key) + '" hidden>Alterada</span>';
      const details = expanded
        ? '<div class="basket-type-details basket-session-details" id="basket-type-details-' + esc(key) + '"><div class="basket-grid-variations">' + renderOptions(type, key) + '</div></div>'
        : '<div class="basket-type-details basket-session-details" id="basket-type-details-' + esc(key) + '" hidden></div>';
      return '<section class="basket-session-group' + (changed ? " is-changed" : "") + '" id="basket-type-' + esc(key) + '" data-session-group="' + esc(group.sessionId) + '"><div class="basket-session-heading"><div class="basket-session-title-row">' + titleField + aisleSelectMarkup(type, key) + '<div class="basket-session-actions">' + changedBadge + orderButtons + deleteButton + '</div></div>' + (warning ? '<p class="basket-session-warning" role="status">⚠ ' + esc(warning) + '</p>' : '') + aisleWarning + emptyWarning + toggle + '</div>' + details + '</section>';
    }).join("");
    const productTotal = types.reduce((sum, type) => sum + (type.options || []).length, 0);
    host.innerHTML = '<div class="basket-type-list-heading"><div><strong>Composição por sessão</strong><span>' + groups.length + (groups.length === 1 ? " sessão" : " sessões") + ' · ' + productTotal + ' produtos</span></div>' +
      '<div class="basket-type-list-actions"><button class="text-button" type="button" data-expand-all="true">Abrir todas</button><button class="text-button" type="button" data-collapse-all="true">Fechar todas</button></div></div>' +
      '<div class="basket-session-list">' + sessions + '</div>';
  }

  function renderByBasket() {
    const host = $("basket-by-basket");
    if (!host) return;
    const baskets = state.baskets || [];
    if (!baskets.length) {
      host.innerHTML = '<p class="admin-muted">Nenhuma cesta na grade.</p>';
      return;
    }
    if (!baskets.some((basket) => String(basket.id) === String(state.viewBasketId))) state.viewBasketId = String(baskets[0].id);
    const basket = baskets.find((item) => String(item.id) === String(state.viewBasketId));
    const chips = '<div class="basket-view-chips" role="tablist" aria-label="Escolha a cesta">' + baskets.map((item) =>
      '<button class="basket-view-chip' + (item === basket ? " active" : "") + '" type="button" role="tab" aria-selected="' + (item === basket ? "true" : "false") + '" data-view-basket="' + esc(item.id) + '">' + esc(item.name) + (item.is_active === false ? ' <small>rascunho</small>' : "") + '</button>').join("") + '</div>';
    const basketId = basket.id;
    const cost = basketProductsCostSummary(basketId);
    const markup = basketPriceCostMarkup(basketId, basket.default_price_value);
    const priceCents = parsePriceCents(basket.default_price_value);
    const groups = [];
    const emptySessions = [];
    let units = 0;
    state.types.forEach((type, index) => {
      const lines = (type.options || []).filter((option) => Number(option.quantities?.[basketId] || 0) > 0).map((option) => {
        const product = optionProduct(option);
        const quantity = Number(option.quantities[basketId]);
        const unit = optionUnitPriceCents(option);
        const status = productStatus(product);
        const sellable = canSelectAsBasketDefault(product);
        units += quantity;
        return '<li class="basket-view-line' + (sellable ? "" : " is-unavailable") + '"><span class="basket-view-qty">' + quantity + '×</span>' + productImageMarkup(product, "basket-view-photo") +
          '<span class="basket-view-name"><strong>' + esc(product.name || "Produto") + '</strong><small>' + money(unit) + ' / un.' + (sellable ? "" : ' · <b>' + esc(status.text) + ' — sai da cesta na loja</b>') + '</small></span><span class="basket-view-line-total">' + money(unit * quantity) + '</span></li>';
      });
      const key = typeKey(type, index);
      if (!lines.length) { emptySessions.push({ key, title: type.title || "sem título" }); return; }
      groups.push('<section class="basket-view-session"><header><h4>' + esc(type.title || "Sessão sem título") + '</h4><button class="text-button" type="button" data-jump-session="' + esc(key) + '">Editar sessão</button></header><ul>' + lines.join("") + '</ul></section>');
    });
    const notice = basketUnavailableNoticeMarkup(basketId);
    const summary = '<div class="basket-view-summary">' +
      '<div><span>Situação</span>' + basketStatusBadge(basket) + '</div>' +
      '<div><span>Preço na loja</span><strong>' + (priceCents == null ? "—" : money(priceCents)) + '</strong></div>' +
      '<div><span>Soma de venda dos itens</span><strong>' + money(basketProductsSumCents(basketId)) + '</strong></div>' +
      '<div><span>' + (cost.missingProducts ? "Custo parcial" : "Custo dos itens") + '</span><strong>' + money(cost.totalCents) + '</strong>' + (cost.missingProducts ? '<small>' + esc(costSummaryText(cost).replace(" · ", "")) + '</small>' : "") + '</div>' +
      '<div><span>Markup · margem</span><strong>' + esc(markup.value) + ' · ' + esc(markup.margin) + '</strong></div>' +
      '<div><span>Itens</span><strong>' + units + (units === 1 ? " unidade" : " unidades") + '</strong><small>' + groups.length + (groups.length === 1 ? " sessão" : " sessões") + '</small></div>' +
      '</div>';
    const empty = emptySessions.length
      ? '<p class="basket-view-empty-sessions"><strong>Sessões sem nada nesta cesta:</strong> ' + emptySessions.map((item) => '<button class="text-button" type="button" data-jump-session="' + esc(item.key) + '">' + esc(item.title) + '</button>').join(", ") + '</p>'
      : "";
    host.innerHTML = chips + '<article class="basket-view-card"><header class="basket-view-heading"><div><p class="eyebrow">Como o cliente recebe</p><h3>' + esc(basket.name) + '</h3></div></header>' + summary +
      (notice ? '<div class="basket-unavailable-notice" role="alert">' + notice + '</div>' : "") +
      (groups.length ? groups.join("") : '<p class="admin-muted">Esta cesta ainda não tem nenhum produto com quantidade.</p>') + empty + '</article>';
  }

  function renderGrid() {
    const pricesHost = $("basket-default-prices");
    if (pricesHost) pricesHost.innerHTML = basketPriceCardsMarkup(state.baskets || []);
    if (state.view === "baskets") renderByBasket();
    else renderSessions();
    syncPickerTypeSelect();
    renderPickerResults();
  }

  function setBasketView(view) {
    state.view = view === "baskets" ? "baskets" : "sessions";
    document.querySelectorAll("[data-basket-view-tab]").forEach((tab) => {
      const active = tab.dataset.basketViewTab === state.view;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    const workspace = document.querySelector(".basket-editor-workspace");
    if (workspace) workspace.hidden = state.view !== "sessions";
    const byBasket = $("basket-by-basket");
    if (byBasket) byBasket.hidden = state.view !== "baskets";
    renderGrid();
  }

  function applyGridData(data) {
    const createButton = $("add-basket-template");
    if (createButton) createButton.hidden = data.basket_drafts_enabled !== true;
    state.baskets = (data.baskets || []).map((basket) => ({
      ...basket,
      default_price_value: priceInputValue(basket.default_price_cents),
    }));
    state.aisles = Array.isArray(data.aisles) ? data.aisles : null;
    state.types = (data.types || []).map((type, index) => ({
      ...type,
      _key: type.id || ("loaded-" + index),
      session_id: type.session_id || type.id || ("legacy-session-" + index),
      slot_order: Number(type.slot_order || 1),
      options: (type.options || []).map((option) => {
        if (option.product) productCache.set(String(option.product_id), option.product);
        return {
          ...option,
          quantities: Object.fromEntries(state.baskets.map((basket) => [basket.id, Number(option.quantities?.[basket.id] || 0)])),
        };
      }),
      quantities: Object.fromEntries(state.baskets.map((basket) => [basket.id, Number(type.quantities?.[basket.id] || 0)])),
    }));
    recalculateAllTypeQuantities();
    state.baseTypeVersions = Object.fromEntries((data.types || []).filter((type) => type.id && type.version).map((type) => [String(type.id), String(type.version)]));
    state.basePriceVersions = Object.fromEntries((data.baskets || []).filter((basket) => basket.price_version != null).map((basket) => [String(basket.id), String(basket.price_version)]));
    state.loadedSignatures = new Map(state.types.filter((type) => type.id).map((type) => [String(type.id), typeSignature(type)]));
    state.loadedPrices = new Map(state.baskets.map((basket) => [String(basket.id), Number(basket.default_price_cents || 0)]));
    const validKeys = new Set(state.types.map((type, index) => typeKey(type, index)));
    state.expandedTypeKeys = new Set(Array.from(state.expandedTypeKeys).filter((key) => validKeys.has(key)));
    if (!state.expandedTypeKeys.size && state.types.length) state.expandedTypeKeys.add(typeKey(state.types[0], 0));
    if (!validKeys.has(state.pickerTypeKey)) state.pickerTypeKey = Array.from(state.expandedTypeKeys)[0] || "";
  }

  async function loadBaskets() {
    const host = $("admin-baskets");
    if (!host) return false;
    if (state.loading && state.loadPromise) return state.loadPromise;
    state.loading = true;
    host.innerHTML = '<p class="admin-muted">Carregando sessões e cestas…</p>';
    const operation = (async () => {
      try {
        const data = await request("basket_grid", { params: {} });
        applyGridData(data);
        state.loaded = true;
        clearDirty();
        populateBasketSources();
        renderGrid();
        if (state.types.length && !state.pickerProducts.length) loadPickerProducts(true);
        return true;
      } catch (error) {
        state.loaded = false;
        host.innerHTML = '<p class="admin-muted" role="alert">' + esc(error.message || "Não foi possível carregar a grade de cestas.") + '</p><button id="retry-baskets" class="button button-outline" type="button">Tentar novamente</button>';
        return false;
      } finally {
        state.loading = false;
        state.loadPromise = null;
      }
    })();
    state.loadPromise = operation;
    return operation;
  }

  // Abrir a seção Cestas pelo menu não pode apagar o que ainda não foi salvo.
  function openSection() {
    if (state.loaded && state.dirty) {
      renderGrid();
      markDirty();
      toast("Suas alterações não salvas continuam aqui.");
      return Promise.resolve(true);
    }
    return loadBaskets();
  }

  function refreshAfterExternalChange() {
    refreshAlerts();
    if (state.loaded && !state.dirty && !state.saving) loadBaskets();
  }

  function productMembershipSnapshot() {
    const memberships = new Map();
    const inclusion = new Map();
    state.types.forEach((type) => {
      (type.options || []).forEach((option) => {
        const productId = String(option.product_id || "");
        const typeId = String(type.id || "");
        if (!productId) return;
        const included = Object.values(option.quantities || {}).filter((quantity) => Number(quantity || 0) > 0).length;
        if (included) inclusion.set(productId, (inclusion.get(productId) || 0) + included);
        if (!typeId) return;
        const ids = memberships.get(productId) || [];
        if (!ids.includes(typeId)) ids.push(typeId);
        memberships.set(productId, ids);
      });
    });
    return {
      types: state.types.map((type) => ({ id: String(type.id || ""), title: String(type.title || ""), sort_order: Number(type.sort_order || 0) })),
      memberships,
      inclusion,
      dirty: state.dirty
    };
  }

  async function getProductMembershipData() {
    if (state.loading && state.loadPromise) await state.loadPromise;
    if (state.dirty) return productMembershipSnapshot();
    if (!state.loaded) {
      const loaded = await loadBaskets();
      if (!loaded) throw new Error("Não foi possível carregar as sessões das cestas.");
    }
    return productMembershipSnapshot();
  }

  async function setProductType(productId, productTypeId, product) {
    const id = String(productId || "");
    const targetId = String(productTypeId || "");
    if (!id) throw new Error("Produto inválido.");
    if (state.saving) throw new Error("A grade de cestas está sendo salva. Tente novamente.");
    if (state.dirty) throw new Error("Salve as alterações da grade de cestas antes de alterar o vínculo do produto.");
    if (state.loading && state.loadPromise) await state.loadPromise;
    if (!state.loaded) {
      const loaded = await loadBaskets();
      if (!loaded) throw new Error("Não foi possível carregar as sessões das cestas.");
    }
    if (state.dirty) throw new Error("Salve as alterações da grade de cestas antes de alterar o vínculo do produto.");

    const targetIndex = targetId
      ? state.types.findIndex((type) => String(type.id || "") === targetId)
      : -1;
    if (targetId && targetIndex < 0) throw new Error("A sessão selecionada não existe mais. Atualize a lista e tente novamente.");
    const memberships = state.types.filter((type) => (type.options || []).some((option) => String(option.product_id) === id));
    if (targetId && memberships.length === 1 && String(memberships[0].id || "") === targetId) return productMembershipSnapshot();
    if (!targetId && memberships.length === 0) return productMembershipSnapshot();

    const previousOption = state.types.flatMap((type) => type.options || []).find((option) => String(option.product_id) === id);
    const nextTypes = state.types.map((type) => ({
      ...type,
      options: (type.options || []).filter((option) => String(option.product_id) !== id)
    }));
    if (targetIndex >= 0) {
      const target = nextTypes[targetIndex];
      const existingTarget = state.types[targetIndex].options.find((option) => String(option.product_id) === id);
      target.options.push(existingTarget || previousOption || {
        product_id: id,
        product: product || productCache.get(id) || {},
        metadata: {},
        quantities: Object.fromEntries(state.baskets.map((basket) => [basket.id, 0]))
      });
    }
    const emptiedType = nextTypes.find((type) => (type.options || []).length === 0);
    if (emptiedType) {
      throw new Error("Não é possível tirar o último produto da sessão “" + (emptiedType.title || "sem título") + "”. Adicione outro produto nela ou exclua a sessão em Cestas.");
    }

    const previousTypes = state.types;
    state.types = nextTypes;
    recalculateAllTypeQuantities();
    markDirty();
    renderGrid();
    const saved = await saveGrid({ quiet: true });
    if (saved !== true) {
      const reloaded = await loadBaskets();
      if (!reloaded) {
        state.types = previousTypes;
        state.loaded = false;
        clearDirty();
        throw new Error("Não foi possível confirmar o vínculo salvo. Atualize a página e tente novamente.");
      }
      const persistedMemberships = state.types.filter((type) =>
        (type.options || []).some((option) => String(option.product_id) === id)
      );
      const persistedMatches = targetId
        ? persistedMemberships.length === 1 && String(persistedMemberships[0].id || "") === targetId
        : persistedMemberships.length === 0;
      if (!persistedMatches) {
        throw new Error("O vínculo não foi alterado. Confira a grade de cestas e tente novamente.");
      }
    }
    return productMembershipSnapshot();
  }

  function addType() {
    const key = "new-" + Date.now().toString(36) + "-" + state.types.length;
    state.types.push({
      id: null,
      _key: key,
      session_id: newUuid(),
      slot_order: 1,
      title: "",
      sort_order: state.types.length,
      options: [],
      quantities: Object.fromEntries(state.baskets.map((basket) => [basket.id, 0])),
    });
    state.pickerTypeKey = key;
    markDirty();
    revealSession(key, true);
    if (!state.pickerProducts.length && !state.pickerLoading) loadPickerProducts(true);
  }

  // Em telas menores o painel de produtos abre como gaveta, por cima da grade,
  // para a tabela de quantidades usar a largura toda.
  function setPickerOpen(open) {
    const picker = $("basket-product-picker");
    if (!picker) return;
    picker.classList.toggle("is-open", open);
    document.body.classList.toggle("basket-picker-open", open);
  }

  function openPicker(key) {
    const type = findType(key);
    if (!type) return;
    setPickerOpen(true);
    state.expandedTypeKeys.add(String(key));
    state.pickerTypeKey = String(key);
    renderGrid();
    $("picker-type-select").value = String(key);
    $("basket-product-picker")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    $("picker-query")?.focus({ preventScroll: true });
    if (!state.pickerProducts.length && !state.pickerLoading) loadPickerProducts(true);
  }

  function loadPickerProducts(reset) {
    const host = $("picker-results");
    if (!host) return;
    if (reset) {
      state.pickerOffset = 0;
      state.pickerTotal = 0;
      state.pickerProducts = [];
      state.pickerError = "";
      state.pickerRequestId += 1;
    } else if (state.pickerLoading || state.pickerOffset >= state.pickerTotal) {
      return;
    }
    const requestId = state.pickerRequestId;
    state.pickerLoading = true;
    renderPickerResults();
    const params = {
      q: state.pickerQuery,
      status: state.pickerStatus,
      offset: reset ? 0 : state.pickerOffset,
      limit: 24,
    };
    if (state.pickerStockOnly) params.segment = "substitution";
    request("products", { params }).then((data) => {
      if (requestId !== state.pickerRequestId) return;
      const products = data.products || [];
      state.pickerTotal = Number(data.total || 0);
      products.forEach((product) => productCache.set(String(product.id), product));
      state.pickerProducts = reset ? products : state.pickerProducts.concat(products);
      state.pickerOffset = (reset ? 0 : state.pickerOffset) + products.length;
      state.pickerError = "";
    }).catch((error) => {
      if (requestId !== state.pickerRequestId) return;
      state.pickerError = error.message || "Falha ao buscar produtos.";
    }).finally(() => {
      if (requestId !== state.pickerRequestId) return;
      state.pickerLoading = false;
      renderPickerResults();
    });
  }

  function recalculateTypeQuantities(type) {
    type.quantities = Object.fromEntries((state.baskets || []).map((basket) => [
      basket.id,
      (type.options || []).reduce((sum, option) => sum + Math.max(0, Number(option.quantities?.[basket.id] || 0)), 0),
    ]));
  }

  function recalculateAllTypeQuantities() {
    state.types.forEach(recalculateTypeQuantities);
  }

  function addPickerProduct(productId) {
    const id = String(productId || "");
    const targetIndex = state.types.findIndex((type, index) => typeKey(type, index) === state.pickerTypeKey);
    if (!id) return;
    if (targetIndex < 0) {
      toast("Escolha a sessão onde deseja adicionar o produto.");
      return;
    }
    const target = state.types[targetIndex];
    if ((target.options || []).some((option) => String(option.product_id) === id)) {
      toast("Este produto já está nesta sessão.");
      return;
    }

    const previousEntries = state.types.flatMap((type, index) =>
      (type.options || []).filter((option) => String(option.product_id) === id)
        .map((option) => ({ type, index, option }))
    );
    const previousOption = previousEntries[0]?.option || null;
    const product = productCache.get(id) || previousOption?.product || {};
    const preserveExistingComposition = previousEntries.some(({ type, option }) =>
      type !== target
      && (type.options || []).length === 1
      && Object.values(option.quantities || {}).some((quantity) => Number(quantity || 0) > 0)
    );
    if (previousOption && !preserveExistingComposition && optionIsIncluded(previousOption)) {
      const from = previousEntries[0].type.title || "sem título";
      if (!window.confirm("“" + (product.name || "Este produto") + "” está na composição da sessão “" + from + "”. Mover para “" + (target.title || "esta sessão") + "” levando as quantidades junto?")) return;
    }
    const nextTypes = state.types.map((type) => ({ ...type, options: (type.options || []).slice() }));

    if (!preserveExistingComposition) {
      nextTypes.forEach((type) => {
        type.options = type.options.filter((option) => String(option.product_id) !== id);
      });
    }

    const nextTarget = nextTypes[targetIndex];
    const zeroQuantities = Object.fromEntries((state.baskets || []).map((basket) => [basket.id, 0]));
    nextTarget.options.push(previousOption
      ? {
          ...previousOption,
          product,
          quantities: preserveExistingComposition
            ? zeroQuantities
            : { ...(previousOption.quantities || {}) },
        }
      : { product_id: id, product, metadata: {}, quantities: zeroQuantities });

    state.types = nextTypes;
    recalculateAllTypeQuantities();
    state.expandedTypeKeys.add(state.pickerTypeKey);
    markDirty();
    renderGrid();
    toast(preserveExistingComposition
      ? "Produto adicionado nesta sessão; a quantidade na outra sessão foi mantida."
      : previousOption
        ? "Produto movido para a sessão."
        : "Produto adicionado à sessão. Digite a quantidade em cada cesta.");
  }

  // Produtos incluídos em alguma cesta (quantidade maior que zero) vêm primeiro; os demais
  // seguem em ordem alfabética. A ordem salva aqui é a que o site público mostra.
  function optionIsIncluded(option) {
    return Object.values(option.quantities || {}).some((quantity) => Number(quantity || 0) > 0);
  }

  function sortTypeOptions(type) {
    const options = type.options || [];
    const nameOf = (option) => String(optionProduct(option).name || "");
    const before = options.map((option) => String(option.product_id)).join(",");
    const sorted = options.map((option, order) => ({ option, order }))
      .sort((left, right) =>
        Number(optionIsIncluded(right.option)) - Number(optionIsIncluded(left.option)) ||
        nameOf(left.option).localeCompare(nameOf(right.option), "pt-BR", { sensitivity: "base", numeric: true }) ||
        left.order - right.order)
      .map((entry) => entry.option);
    options.splice(0, options.length, ...sorted);
    return before !== sorted.map((option) => String(option.product_id)).join(",");
  }

  function sortOptions(typeKeyValue) {
    const targets = typeKeyValue ? [findType(typeKeyValue)].filter(Boolean) : state.types;
    const changed = targets.filter(sortTypeOptions).length;
    if (typeKeyValue) state.expandedTypeKeys.add(String(typeKeyValue));
    if (changed) markDirty();
    renderGrid();
    return changed;
  }

  function sortAllOptions() {
    const count = state.types.length;
    if (!count) return;
    if (!window.confirm("Reordenar os produtos das " + count + " sessões? Em cada uma, os que estão na composição vêm primeiro e o resto em ordem alfabética. Essa é a ordem que o cliente vê no site. Nada é gravado até você salvar.")) return;
    const changed = sortOptions("");
    toast(changed ? changed + (changed === 1 ? " sessão reordenada." : " sessões reordenadas.") + " Salve para aplicar no site." : "As sessões já estavam em ordem.");
  }

  function moveOption(typeKeyValue, productId, delta) {
    const type = findType(typeKeyValue);
    if (!type) return;
    const options = type.options || [];
    const index = options.findIndex((option) => String(option.product_id) === String(productId));
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= options.length) return;
    [options[index], options[nextIndex]] = [options[nextIndex], options[index]];
    state.expandedTypeKeys.add(String(typeKeyValue));
    markDirty();
    renderGrid();
  }

  function moveOptionTo(typeKeyValue, productId) {
    const type = findType(typeKeyValue);
    if (!type) return;
    const options = type.options || [];
    const index = options.findIndex((option) => String(option.product_id) === String(productId));
    if (index < 0 || options.length < 2) return;
    const name = optionProduct(options[index]).name || "o produto";
    const answer = window.prompt("Mover " + name + " para qual posição? (1 a " + options.length + ")", String(index + 1));
    if (answer == null) return;
    const position = Number(String(answer).trim());
    if (!Number.isInteger(position) || position < 1 || position > options.length) {
      toast("Informe uma posição de 1 a " + options.length + ".");
      return;
    }
    if (position - 1 === index) return;
    const [item] = options.splice(index, 1);
    options.splice(position - 1, 0, item);
    state.expandedTypeKeys.add(String(typeKeyValue));
    markDirty();
    renderGrid();
  }

  function reorderOption(typeKeyValue, productId, targetProductId) {
    const type = findType(typeKeyValue);
    if (!type) return;
    const options = type.options || [];
    if (String(productId) === String(targetProductId)) return;
    const from = options.findIndex((option) => String(option.product_id) === String(productId));
    const to = options.findIndex((option) => String(option.product_id) === String(targetProductId));
    if (from < 0 || to < 0) return;
    const [item] = options.splice(from, 1);
    const targetIndex = options.findIndex((option) => String(option.product_id) === String(targetProductId));
    options.splice(targetIndex, 0, item);
    state.expandedTypeKeys.add(String(typeKeyValue));
    markDirty();
    renderGrid();
  }

  function moveType(key, delta) {
    const selected = findType(key);
    if (!selected) return;
    const groups = [];
    const groupMap = new Map();
    state.types.forEach((type, index) => {
      const id = sessionKey(type, index);
      let group = groupMap.get(id);
      if (!group) {
        group = { id, rows: [] };
        groupMap.set(id, group);
        groups.push(group);
      }
      group.rows.push(type);
    });
    const current = groups.findIndex((group) => group.id === sessionKey(selected));
    const next = current + delta;
    if (current < 0 || next < 0 || next >= groups.length) return;
    const [moved] = groups.splice(current, 1);
    groups.splice(next, 0, moved);
    state.types = groups.flatMap((group) => group.rows);
    normalizeSessionSlots();
    markDirty();
    renderGrid();
    sessionElement(key)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function parseQuantity(value) {
    if (value === "" || value == null) return 0;
    const number = Number(String(value).replace(",", "."));
    return Number.isInteger(number) ? number : null;
  }

  // As quantidades ficam no estado a cada digitação. Antes de salvar, os campos visíveis
  // são lidos de novo (caso o navegador tenha alterado algum sem disparar evento).
  function syncRenderedQuantities() {
    for (const input of document.querySelectorAll("#admin-baskets [data-option-quantity]")) {
      const type = findType(input.dataset.typeKey);
      const option = (type?.options || []).find((item) => String(item.product_id) === String(input.dataset.productId || ""));
      if (!type || !option) continue;
      option.quantities ||= {};
      const quantity = parseQuantity(input.value);
      option.quantities[input.dataset.basketId] = quantity == null ? input.value : quantity;
    }
    recalculateAllTypeQuantities();
  }

  function focusQuantity(key, productId, basketId) {
    state.expandedTypeKeys.add(String(key));
    if (state.view !== "sessions") setBasketView("sessions");
    else renderGrid();
    const input = Array.from(document.querySelectorAll("#admin-baskets [data-option-quantity]")).find((field) =>
      field.dataset.typeKey === String(key) && field.dataset.productId === String(productId) && field.dataset.basketId === String(basketId));
    input?.scrollIntoView({ behavior: "smooth", block: "center" });
    input?.focus({ preventScroll: true });
  }

  function snapshotChangedTypes() {
    return state.types.filter(isTypeChanged).map((type, index) => ({
      id: type.id ? String(type.id) : "",
      session_id: sessionKey(type, index),
      title: String(type.title || "Sessão"),
      options: (type.options || []).map((option) => ({
        product_id: String(option.product_id),
        product_name: String(optionProduct(option).name || "Produto"),
        quantities: Object.fromEntries(state.baskets.map((basket) => [
          String(basket.id),
          Number(option.quantities?.[basket.id] || 0),
        ])),
      })),
    }));
  }

  function compareSavedQuantities(submitted) {
    const mismatches = [];
    for (const row of submitted) {
      const type = state.types.find((item, index) =>
        (row.id && String(item.id || "") === row.id)
        || sessionKey(item, index) === String(row.session_id)
      );
      if (!type) {
        mismatches.push({ session: row.title, product: "sessão ausente", basket: "", expected: "presente", actual: "ausente" });
        continue;
      }
      for (const item of row.options) {
        const option = (type.options || []).find((candidate) => String(candidate.product_id) === item.product_id);
        if (!option) {
          mismatches.push({ session: row.title, product: item.product_name, basket: "", expected: "presente", actual: "ausente" });
          continue;
        }
        for (const basket of state.baskets) {
          if (!Object.hasOwn(item.quantities, String(basket.id))) continue;
          const expected = Number(item.quantities[String(basket.id)] || 0);
          const actual = Number(option.quantities?.[basket.id] || 0);
          if (actual !== expected) {
            mismatches.push({ session: row.title, product: item.product_name, basket: basket.name, expected, actual });
          }
        }
      }
    }
    return mismatches;
  }

  function restoreSubmittedQuantities(submitted) {
    for (const row of submitted) {
      const type = state.types.find((item, index) =>
        (row.id && String(item.id || "") === row.id)
        || sessionKey(item, index) === String(row.session_id)
      );
      if (!type) continue;
      for (const item of row.options) {
        const option = (type.options || []).find((candidate) => String(candidate.product_id) === item.product_id);
        if (option) option.quantities = { ...option.quantities, ...item.quantities };
      }
    }
    recalculateAllTypeQuantities();
    renderGrid();
    markDirty();
  }

  // Conflito ao salvar: outra pessoa gravou as mesmas sessões. Trago a versão atual do
  // servidor só para essas sessões (e para as que eu não mexi); minhas outras alterações
  // continuam na tela para revisar e salvar de novo.
  async function rebaseAfterConflict(conflicts) {
    const fresh = await request("basket_grid", { params: {} });
    const conflictIds = new Set((conflicts || []).filter((item) => item.kind === "session").map((item) => String(item.id)));
    const conflictPrices = new Set((conflicts || []).filter((item) => item.kind === "price").map((item) => String(item.id)));
    const mine = state.types;
    const mineById = new Map(mine.filter((type) => type.id).map((type) => [String(type.id), type]));
    const loadedIds = new Set(state.loadedSignatures.keys());
    const keptMine = new Map();
    for (const type of mine) {
      if (!type.id || (isTypeChanged(type) && !conflictIds.has(String(type.id)))) keptMine.set(type.id ? String(type.id) : type._key, type);
    }
    const myDeleted = new Set(Array.from(loadedIds).filter((id) => !mineById.has(id) && !conflictIds.has(id)));
    const myPrices = new Map(state.baskets.map((basket) => [String(basket.id), basket.default_price_value]));
    const changedPrices = new Set(state.baskets.filter((basket) => parsePriceCents(basket.default_price_value) !== state.loadedPrices.get(String(basket.id))).map((basket) => String(basket.id)));

    applyGridData(fresh);
    const freshTypes = state.types.filter((type) => !myDeleted.has(String(type.id)));
    const merged = freshTypes.map((type) => {
      const own = keptMine.get(String(type.id));
      if (!own) return type;
      keptMine.delete(String(type.id));
      return {
        ...own,
        options: (own.options || []).map((option) => ({
          ...option,
          quantities: Object.fromEntries(state.baskets.map((basket) => [basket.id, option.quantities?.[basket.id] ?? 0])),
        })),
      };
    });
    for (const own of keptMine.values()) {
      merged.push({
        ...own,
        options: (own.options || []).map((option) => ({
          ...option,
          quantities: Object.fromEntries(state.baskets.map((basket) => [basket.id, option.quantities?.[basket.id] ?? 0])),
        })),
      });
    }
    state.types = merged;
    state.baskets.forEach((basket) => {
      const id = String(basket.id);
      if (changedPrices.has(id) && !conflictPrices.has(id) && myPrices.has(id)) basket.default_price_value = myPrices.get(id);
    });
    recalculateAllTypeQuantities();
    state.loaded = true;
    renderGrid();
    if (changedSessionCount() || state.baskets.some((basket) => parsePriceCents(basket.default_price_value) !== state.loadedPrices.get(String(basket.id)))) markDirty();
    else clearDirty();
  }

  async function handleSaveConflict(error) {
    const conflicts = error.data?.conflicts || [];
    const names = conflicts.map((item) => "• " + item.title).join("\n");
    const proceed = window.confirm(
      "Outra pessoa salvou mudanças nestes itens depois que você abriu a tela:\n\n" + names +
      "\n\nNada foi gravado. Quer carregar a versão atual desses itens? Suas alterações nas outras sessões continuam na tela para você revisar e salvar de novo."
    );
    if (!proceed) {
      toast("Nada foi gravado. Use “Atualizar” para ver a versão atual quando quiser.");
      return;
    }
    try {
      await rebaseAfterConflict(conflicts);
      toast("Carreguei a versão atual de " + conflicts.length + (conflicts.length === 1 ? " item" : " itens") + ". Revise e salve de novo.");
      conflicts.filter((item) => item.kind === "session").forEach((item) => {
        const type = state.types.find((candidate) => String(candidate.id) === String(item.id));
        if (type) state.expandedTypeKeys.add(typeKey(type));
      });
      renderGrid();
    } catch (rebaseError) {
      toast(rebaseError.message || "Não foi possível carregar a versão atual. Use “Atualizar”.");
    }
  }

  async function saveGrid(options = {}) {
    if (state.saving) return false;
    syncRenderedQuantities();
    const button = $("save-basket-grid");
    const payload = [];
    for (const [index, type] of state.types.entries()) {
      const key = typeKey(type, index);
      const title = String(type.title || "").trim();
      if (!title) {
        toast("Informe o título de cada sessão de produtos.");
        revealSession(key, true);
        return false;
      }
      if (!(type.options || []).length) {
        toast("A sessão “" + title + "” não tem produtos. Adicione pelo menos um produto ou exclua a sessão.");
        revealSession(key);
        return false;
      }
      const options = [];
      for (const option of type.options || []) {
        const quantities = {};
        for (const basket of state.baskets) {
          const value = parseQuantity(option.quantities?.[basket.id] ?? 0);
          if (value == null || value < 0 || value > 999) {
            toast("Informe uma quantidade inteira de 0 a 999 para " + (optionProduct(option).name || "o produto") + " na cesta " + basket.name + ".");
            focusQuantity(key, option.product_id, basket.id);
            return false;
          }
          quantities[basket.id] = value;
        }
        options.push({ product_id: option.product_id, metadata: option.metadata || {}, quantities });
      }
      const quantities = Object.fromEntries(state.baskets.map((basket) => [
        basket.id,
        options.reduce((sum, option) => sum + Number(option.quantities[basket.id] || 0), 0),
      ]));
      if (Object.values(quantities).some((quantity) => quantity > 999)) {
        toast("A soma dos produtos da sessão “" + title + "” não pode ultrapassar 999 unidades em uma cesta.");
        revealSession(key);
        return false;
      }
      payload.push({
        id: type.id || null,
        session_id: sessionKey(type, index),
        slot_order: 1,
        title,
        ...(Array.isArray(state.aisles) ? { aisle_key: type.aisle_key || null } : {}),
        quantities,
        options,
      });
    }
    if (!payload.length) {
      toast("Adicione pelo menos uma sessão de produtos.");
      return false;
    }
    const basketPrices = {};
    for (const basket of state.baskets) {
      const price = parsePriceCents(basket.default_price_value ?? priceInputValue(basket.default_price_cents));
      if (price == null) {
        toast("Informe um valor entre R$ 0,00 e R$ 1.000.000,00 para “" + basket.name + "”.");
        if (state.view !== "sessions") setBasketView("sessions");
        document.querySelector('[data-basket-price="' + basket.id + '"]')?.focus();
        return false;
      }
      basketPrices[basket.id] = price;
    }
    state.saving = true;
    if (button) {
      button.disabled = true;
      button.textContent = "Salvando…";
    }
    try {
      const submittedQuantities = snapshotChangedTypes();
      const result = await request("basket_grid_save", {
        method: "POST",
        body: {
          types: payload,
          basket_prices: basketPrices,
          base: { type_versions: state.baseTypeVersions, basket_price_versions: state.basePriceVersions },
        },
      });
      if (!await loadBaskets()) {
        toast("O envio foi aceito, mas não consegui conferir o resultado. Use “Atualizar” para ver a grade gravada.");
        return false;
      }
      const mismatches = compareSavedQuantities(submittedQuantities);
      if (mismatches.length) {
        restoreSubmittedQuantities(submittedQuantities);
        const first = mismatches.slice(0, 2).map((item) =>
          item.product + (item.basket ? " / " + item.basket : "") + ": esperado " + item.expected + ", recebido " + item.actual
        ).join("; ");
        toast("A conferência encontrou diferença e mantive os números na tela. " + first);
        return false;
      }
      const kept = Number(result.kept_remote_changes || 0);
      if (!options.quiet) {
        toast("Composição das cestas salva e conferida." + (kept ? " Mudanças que outra pessoa salvou em outras sessões foram mantidas." : ""));
      }
      refreshAlerts();
      return true;
    } catch (error) {
      if (error.code === "basket_grid_conflict") {
        await handleSaveConflict(error);
        return false;
      }
      toast(error.message || "Não foi possível salvar a composição das cestas.");
      return false;
    } finally {
      state.saving = false;
      if (button) {
        button.disabled = false;
        button.textContent = "Salvar alterações";
      }
    }
  }

  async function productSaved(product) {
    const productId = String(product.id);
    productCache.set(productId, product);
    state.pickerProducts = state.pickerProducts.map((item) => String(item.id) === productId ? product : item);

    state.types.forEach((type) => {
      (type.options || []).forEach((option) => {
        if (String(option.product_id) === productId) option.product = product;
      });
    });
    recalculateAllTypeQuantities();
    if (state.loaded) {
      const scroll = window.scrollY;
      renderGrid();
      window.scrollTo({ top: scroll });
    }
  }

  function updateSessionTotals(type, key) {
    document.querySelectorAll('[data-session-total="' + CSS.escape(String(key)) + '"]').forEach((cell) => {
      cell.textContent = String(sessionQuantityTotal(type, cell.dataset.basketId));
    });
    const badge = document.querySelector('[data-session-changed="' + CSS.escape(String(key)) + '"]');
    const changed = isTypeChanged(type);
    if (badge) badge.hidden = !changed;
    sessionElement(key)?.classList.toggle("is-changed", changed);
  }

  // ---------------------------------------------------------------------------
  // Histórico de versões da grade
  // ---------------------------------------------------------------------------

  function ensureDialog(id, className, title, eyebrow, hint) {
    let dialog = $(id);
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = id;
    dialog.className = "catalog-dialog " + className;
    dialog.innerHTML = '<div class="dialog-form"><header class="dialog-heading"><div><p class="eyebrow">' + esc(eyebrow) + '</p><h2>' + esc(title) + '</h2></div><button class="icon-button" type="button" data-close-dialog="' + esc(id) + '" aria-label="Fechar">×</button></header>' +
      '<p class="dialog-hint">' + hint + '</p><div class="' + className + '-body" data-dialog-body></div></div>';
    document.body.appendChild(dialog);
    return dialog;
  }

  const SOURCE_LABELS = {
    editor: "Editor de cestas",
    baseline: "Estado anterior às mudanças registradas",
    product_deactivated: "Produto desativado (troca automática)",
    basket_activated: "Cesta ativada",
  };

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  async function openHistory() {
    const dialog = ensureDialog("basket-history-dialog", "basket-history-dialog", "Histórico da grade", "Cestas",
      "Cada gravação fica registrada com quem salvou e o que mudou. “Carregar no editor” coloca aquela versão na tela; nada muda na loja até você clicar em <strong>Salvar alterações</strong>.");
    const body = dialog.querySelector("[data-dialog-body]");
    body.innerHTML = '<p class="admin-muted">Carregando histórico…</p>';
    if (!dialog.open) dialog.showModal();
    try {
      const data = await request("basket_grid_history", { params: {} });
      if (data.history_available === false) {
        body.innerHTML = '<p class="admin-muted" role="status">O histórico ainda não está ativo no banco de dados. As próximas gravações passam a ser registradas assim que ele for ativado.</p>';
        return;
      }
      const versions = data.versions || [];
      if (!versions.length) {
        body.innerHTML = '<p class="admin-muted">Nenhuma gravação registrada ainda. A primeira vez que você salvar a grade, o estado anterior e o novo ficam guardados aqui.</p>';
        return;
      }
      body.innerHTML = '<ol class="basket-history-list">' + versions.map((version, index) => {
        const summary = version.summary || {};
        const sessions = Array.isArray(summary.changed_sessions) ? summary.changed_sessions : [];
        const extra = Number(summary.changed_session_count || sessions.length) - sessions.length;
        const prices = Array.isArray(summary.price_changes) ? summary.price_changes : [];
        const lines = [];
        if (sessions.length) lines.push("Sessões: " + sessions.slice(0, 8).join(", ") + (sessions.length > 8 || extra > 0 ? " e mais " + (Math.max(0, sessions.length - 8) + Math.max(0, extra)) : ""));
        prices.forEach((price) => lines.push(price.name + ": " + money(price.from) + " → " + money(price.to)));
        if (!lines.length && version.source !== "baseline") lines.push("Sem mudança de conteúdo (só gravação).");
        return '<li class="basket-history-item"><div class="basket-history-meta"><strong>' + esc(formatDateTime(version.created_at)) + '</strong><span>' + esc(version.operator || "Admin") + ' · ' + esc(SOURCE_LABELS[version.source] || version.source || "") + '</span>' + (index === 0 ? '<span class="basket-state-badge is-live">Atual</span>' : "") + '</div>' +
          '<ul class="basket-history-changes">' + lines.map((line) => '<li>' + esc(line) + '</li>').join("") + '</ul>' +
          (index === 0 ? "" : '<button class="button button-outline" type="button" data-restore-version="' + esc(version.id) + '">Carregar no editor</button>') + '</li>';
      }).join("") + '</ol>';
    } catch (error) {
      body.innerHTML = '<p class="form-message error" role="alert">' + esc(error.message || "Não foi possível carregar o histórico.") + '</p>';
    }
  }

  async function restoreVersion(versionId, button) {
    if (state.dirty && !window.confirm("Há alterações não salvas na tela. Carregar esta versão e descartá-las?")) return;
    if (button) { button.disabled = true; button.textContent = "Carregando…"; }
    try {
      if (!state.loaded && !await loadBaskets()) throw new Error("Não foi possível carregar a grade atual.");
      const data = await request("basket_grid_history_get", { params: { id: versionId } });
      const snapshot = data.version?.snapshot || {};
      const productsById = data.products || {};
      Object.entries(productsById).forEach(([id, product]) => productCache.set(String(id), product));
      const snapshotBasketIds = new Set((snapshot.baskets || []).map((basket) => String(basket.id).toLowerCase()));
      const currentById = new Map(state.types.filter((type) => type.id).map((type) => [String(type.id).toLowerCase(), type]));
      const missingProducts = [];
      const restoredTypes = (snapshot.types || []).map((row, index) => {
        const current = currentById.get(String(row.id).toLowerCase());
        const options = (row.options || []).filter((option) => {
          if (productsById[option.product_id] || productCache.get(String(option.product_id))) return true;
          missingProducts.push(option.product_id);
          return false;
        }).map((option) => {
          const currentOption = (current?.options || []).find((item) => String(item.product_id) === String(option.product_id));
          const quantities = Object.fromEntries(state.baskets.map((basket) => {
            const key = String(basket.id).toLowerCase();
            if (snapshotBasketIds.has(key)) return [basket.id, Number(option.quantities?.[key] || 0)];
            return [basket.id, Number(currentOption?.quantities?.[basket.id] || 0)];
          }));
          return {
            product_id: String(option.product_id),
            metadata: option.metadata || {},
            product: productsById[option.product_id] || productCache.get(String(option.product_id)) || {},
            quantities,
          };
        });
        return {
          id: current ? current.id : String(row.id),
          _key: current?._key || String(row.id) || ("restored-" + index),
          session_id: row.session_id || row.id,
          slot_order: 1,
          title: row.title,
          aisle_key: row.aisle_key !== undefined ? row.aisle_key : (current ? current.aisle_key : null),
          sort_order: index,
          options,
          quantities: {},
        };
      });
      state.types = restoredTypes;
      state.baskets.forEach((basket) => {
        const key = String(basket.id).toLowerCase();
        if (snapshot.basket_prices && Object.hasOwn(snapshot.basket_prices, key)) basket.default_price_value = priceInputValue(Number(snapshot.basket_prices[key] || 0));
      });
      recalculateAllTypeQuantities();
      state.expandedTypeKeys = new Set();
      markDirty();
      setBasketView(state.view);
      $("basket-history-dialog")?.close();
      toast("Versão de " + formatDateTime(data.version.created_at) + " carregada na tela. Revise e clique em “Salvar alterações” para aplicar na loja." +
        (missingProducts.length ? " " + missingProducts.length + " produto(s) que não existem mais ficaram de fora." : ""));
    } catch (error) {
      toast(error.message || "Não foi possível carregar essa versão.");
    } finally {
      if (button?.isConnected) { button.disabled = false; button.textContent = "Carregar no editor"; }
    }
  }

  // ---------------------------------------------------------------------------
  // Gestão das cestas (nome, descrição, foto, ordem e situação)
  // ---------------------------------------------------------------------------

  function manageStatus(basket) {
    if (basket.is_active) return '<span class="basket-state-badge is-live">Ativa na loja</span>';
    if (basket.in_grid) return '<span class="basket-state-badge is-draft">Rascunho · fora da loja</span>';
    if (basket.has_composition) return '<span class="basket-state-badge is-off">Inativa · fora da grade</span>';
    return '<span class="basket-state-badge is-off">Sem composição</span>';
  }

  function renderManageBaskets(message = "") {
    const dialog = $("basket-manage-dialog");
    if (!dialog) return;
    const body = dialog.querySelector("[data-dialog-body]");
    const list = state.manageBaskets;
    body.innerHTML = '<p class="form-message" role="status" aria-live="polite" data-manage-status>' + esc(message) + '</p>' +
      '<ol class="basket-manage-list">' + list.map((basket, index) => {
        const image = safeProductImageUrl(basket.image_url);
        let statusAction = "";
        if (basket.is_active) statusAction = '<button class="button button-outline danger-text" type="button" data-manage-deactivate="' + esc(basket.id) + '">Tirar da loja</button>';
        else if (basket.in_grid) statusAction = '<button class="button button-outline" type="button" data-manage-activate="' + esc(basket.id) + '">Ativar na loja</button>';
        else if (basket.has_composition) statusAction = '<button class="button button-outline" type="button" data-manage-include="' + esc(basket.id) + '" title="Traz a cesta para a grade como rascunho, fora da loja, para revisar a composição antes de ativar">Trazer para a grade</button>';
        return '<li class="basket-manage-item" data-manage-basket="' + esc(basket.id) + '">' +
          '<div class="basket-manage-order"><button class="text-button" type="button" data-manage-move="-1" aria-label="Subir ' + esc(basket.name) + '"' + (index === 0 ? " disabled" : "") + '>↑</button><span>' + (index + 1) + '</span><button class="text-button" type="button" data-manage-move="1" aria-label="Descer ' + esc(basket.name) + '"' + (index === list.length - 1 ? " disabled" : "") + '>↓</button></div>' +
          '<div class="basket-manage-photo">' + (image ? '<img src="' + esc(image) + '" alt="" loading="lazy">' : '<span class="basket-product-photo-placeholder">DA</span>') +
          '<label class="text-button basket-manage-photo-pick">Trocar foto<input type="file" accept="image/*" data-manage-photo hidden></label><small data-manage-photo-note></small></div>' +
          '<div class="basket-manage-fields"><label>Nome<input type="text" maxlength="120" value="' + esc(basket.name) + '" data-manage-name></label>' +
          '<label>Descrição no site<textarea rows="3" maxlength="1000" data-manage-description>' + esc(basket.description) + '</textarea></label></div>' +
          '<div class="basket-manage-actions">' + manageStatus(basket) + '<button class="button button-primary" type="button" data-manage-save="' + esc(basket.id) + '">Salvar dados</button>' + statusAction + '</div>' +
          '</li>';
      }).join("") + '</ol>' +
      '<div class="basket-manage-footer"><span>A ordem define como as cestas aparecem na loja.</span><button class="button button-primary" type="button" data-manage-save-order' + (state.manageOrderDirty ? "" : " disabled") + '>Salvar ordem</button></div>';
  }

  async function loadManageBaskets(message = "") {
    const data = await request("basket_manage_list", { params: {} });
    state.manageBaskets = data.baskets || [];
    state.manageOrderDirty = false;
    renderManageBaskets(message);
  }

  async function openManageBaskets() {
    const dialog = ensureDialog("basket-manage-dialog", "basket-manage-dialog", "Gerenciar cestas", "Cestas",
      "Edite nome, descrição, foto e ordem de cada cesta. Os itens e valores ficam na grade. Tirar ou ativar uma cesta exige a grade salva.");
    dialog.querySelector("[data-dialog-body]").innerHTML = '<p class="admin-muted">Carregando cestas…</p>';
    if (!dialog.open) dialog.showModal();
    try {
      await loadManageBaskets();
    } catch (error) {
      dialog.querySelector("[data-dialog-body]").innerHTML = '<p class="form-message error" role="alert">' + esc(error.message || "Não foi possível carregar as cestas.") + '</p>';
    }
  }

  function setManageStatus(text) {
    const node = document.querySelector("#basket-manage-dialog [data-manage-status]");
    if (node) node.textContent = text;
  }

  async function saveManageBasket(basketId, button) {
    const item = document.querySelector('#basket-manage-dialog [data-manage-basket="' + CSS.escape(basketId) + '"]');
    if (!item) return;
    const name = item.querySelector("[data-manage-name]").value.trim();
    const description = item.querySelector("[data-manage-description]").value;
    const file = item.querySelector("[data-manage-photo]").files?.[0] || null;
    if (name.length < 2) { setManageStatus("Informe um nome com pelo menos 2 caracteres."); return; }
    button.disabled = true;
    button.textContent = "Salvando…";
    try {
      const body = { basket_id: basketId, name, description };
      if (file) {
        if (typeof products.compressImageFile !== "function") throw new Error("Atualize a página para enviar fotos.");
        const blob = await products.compressImageFile(file);
        body.image_upload = { content_type: blob.type, base64: await products.blobToBase64(blob) };
      }
      const result = await request("basket_meta_save", { method: "POST", body });
      const saved = result.basket || {};
      state.manageBaskets = state.manageBaskets.map((basket) => String(basket.id) === String(basketId) ? { ...basket, ...saved } : basket);
      const gridBasket = state.baskets.find((basket) => String(basket.id) === String(basketId));
      if (gridBasket && saved.name) gridBasket.name = saved.name;
      if (state.loaded) renderGrid();
      populateBasketSources();
      renderManageBaskets("Dados de “" + (saved.name || name) + "” salvos.");
    } catch (error) {
      setManageStatus(error.message || "Não foi possível salvar a cesta.");
      button.disabled = false;
      button.textContent = "Salvar dados";
    }
  }

  function moveManageBasket(basketId, delta) {
    const list = state.manageBaskets;
    const index = list.findIndex((basket) => String(basket.id) === String(basketId));
    const next = index + delta;
    if (index < 0 || next < 0 || next >= list.length) return;
    // Preserva o que já foi digitado nos campos antes de redesenhar.
    document.querySelectorAll("#basket-manage-dialog [data-manage-basket]").forEach((node) => {
      const basket = list.find((item) => String(item.id) === node.dataset.manageBasket);
      if (!basket) return;
      basket.name = node.querySelector("[data-manage-name]").value;
      basket.description = node.querySelector("[data-manage-description]").value;
    });
    [list[index], list[next]] = [list[next], list[index]];
    state.manageOrderDirty = true;
    renderManageBaskets("Ordem alterada. Clique em “Salvar ordem” para aplicar na loja.");
  }

  async function saveManageOrder(button) {
    button.disabled = true;
    button.textContent = "Salvando…";
    try {
      const data = await request("basket_reorder", { method: "POST", body: { basket_ids: state.manageBaskets.map((basket) => basket.id) } });
      state.manageBaskets = data.baskets || state.manageBaskets;
      state.manageOrderDirty = false;
      renderManageBaskets("Ordem das cestas salva.");
      if (!state.dirty) loadBaskets();
    } catch (error) {
      setManageStatus(error.message || "Não foi possível salvar a ordem.");
      button.disabled = false;
      button.textContent = "Salvar ordem";
    }
  }

  async function includeManageBasket(basketId, button) {
    if (!requireSavedGrid("trazer a cesta para a grade")) return;
    button.disabled = true;
    try {
      const data = await request("basket_grid_include", { method: "POST", body: { basket_id: basketId } });
      state.manageBaskets = data.baskets || state.manageBaskets;
      renderManageBaskets("Cesta trazida para a grade como rascunho. Revise a composição e o valor antes de ativar.");
      await loadBaskets();
    } catch (error) {
      setManageStatus(error.message || "Não foi possível trazer a cesta para a grade.");
      button.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Alerta no menu: produtos da composição indisponíveis ou vencendo
  // ---------------------------------------------------------------------------

  async function refreshAlerts() {
    const tab = document.querySelector('.nav-tab[data-view="baskets"]');
    if (!tab || !window.DonaAdminAuth?.getCode) return;
    try {
      const data = await request("basket_alerts", { params: {} });
      const unavailable = Number(data.unavailable_count || 0);
      const expiring = Number(data.expiring_count || 0);
      let badge = tab.querySelector(".nav-alert-badge");
      if (!unavailable && !expiring) {
        badge?.remove();
        tab.removeAttribute("title");
        return;
      }
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "nav-alert-badge";
        tab.appendChild(badge);
      }
      badge.dataset.level = unavailable ? "danger" : "warning";
      badge.textContent = String(unavailable || expiring);
      const parts = [];
      if (unavailable) parts.push(unavailable + (unavailable === 1 ? " produto da composição não pode ser vendido" : " produtos da composição não podem ser vendidos"));
      if (expiring) parts.push(expiring + (expiring === 1 ? " vence" : " vencem") + " em até " + EXPIRING_SOON_DAYS + " dias");
      const text = "Cestas: " + parts.join(" e ") + ".";
      tab.title = text;
      badge.setAttribute("aria-label", text);
    } catch (_) {
      // Sem alerta quando o acesso expirou ou o servidor não respondeu; a tela de Cestas mostra os avisos.
    }
  }

  function startAlerts() {
    refreshAlerts();
    window.clearInterval(state.alertTimer);
    state.alertTimer = window.setInterval(refreshAlerts, ALERT_REFRESH_MS);
  }

  function bind() {
    document.addEventListener("click", (event) => {
      const target = event.target.closest("button");
      if (!target) return;
      if (target.id === "retry-baskets") { loadBaskets(); return; }
      if (target.id === "close-basket-picker") { setPickerOpen(false); return; }
      if (target.id === "add-basket-type") { addType(); return; }
      if (target.id === "sort-basket-options") { sortAllOptions(); return; }
      if (target.id === "add-basket-template") { openCreateBasketDialog(); return; }
      if (target.id === "open-basket-history") { openHistory(); return; }
      if (target.id === "open-basket-manage") { openManageBaskets(); return; }
      if (target.dataset.basketViewTab) { setBasketView(target.dataset.basketViewTab); return; }
      if (target.dataset.viewBasket) { state.viewBasketId = target.dataset.viewBasket; setBasketView("baskets"); return; }
      if (target.dataset.jumpSession) { revealSession(target.dataset.jumpSession); return; }
      if (target.matches?.("[data-basket-public-sync]")) { syncPublicBaskets(target); return; }
      if (target.dataset.activateBasket) { setBasketActive(target.dataset.activateBasket, true, target); return; }
      if (target.dataset.closeDialog) { $(target.dataset.closeDialog)?.close(); return; }
      if (target.dataset.restoreVersion) { restoreVersion(target.dataset.restoreVersion, target); return; }
      if (target.dataset.manageSave) { saveManageBasket(target.dataset.manageSave, target); return; }
      if (target.dataset.manageMove) { moveManageBasket(target.closest("[data-manage-basket]")?.dataset.manageBasket, Number(target.dataset.manageMove)); return; }
      if (target.matches("[data-manage-save-order]")) { saveManageOrder(target); return; }
      if (target.dataset.manageActivate) { setBasketActive(target.dataset.manageActivate, true, target); return; }
      if (target.dataset.manageDeactivate) { setBasketActive(target.dataset.manageDeactivate, false, target); return; }
      if (target.dataset.manageInclude) { includeManageBasket(target.dataset.manageInclude, target); return; }
      if (target.id === "reload-baskets") {
        if (state.dirty && !window.confirm("Há alterações não salvas. Atualizar e descartá-las?")) return;
        loadBaskets(); return;
      }
      if (target.id === "save-basket-grid") { saveGrid(); return; }
      if (target.dataset.expandAll) {
        state.types.forEach((type, index) => state.expandedTypeKeys.add(typeKey(type, index)));
        renderGrid();
        return;
      }
      if (target.dataset.collapseAll) { state.expandedTypeKeys.clear(); renderGrid(); return; }
      if (target.dataset.toggleType != null) {
        const key = String(target.dataset.toggleType);
        if (state.expandedTypeKeys.has(key)) state.expandedTypeKeys.delete(key);
        else {
          state.expandedTypeKeys.add(key);
          state.pickerTypeKey = key;
        }
        renderGrid();
        return;
      }
      if (target.dataset.addVariation != null) { openPicker(target.dataset.addVariation); return; }
      if (target.dataset.addPickerProduct != null) { addPickerProduct(target.dataset.addPickerProduct); return; }
      if (target.dataset.sortOptions != null) { sortOptions(target.dataset.sortOptions); return; }
      if (target.dataset.rankOption != null) { moveOptionTo(target.dataset.typeKey, target.dataset.rankOption); return; }
      if (target.dataset.moveOption != null) { moveOption(target.dataset.typeKey, target.dataset.productId, Number(target.dataset.moveOption)); return; }
      if (target.dataset.moveType != null) { moveType(target.dataset.typeKey, Number(target.dataset.moveType)); return; }
      if (target.dataset.removeOption != null) {
        const type = findType(target.dataset.typeKey);
        if (!type) return;
        const productId = String(target.dataset.productId);
        const option = type.options.find((item) => String(item.product_id) === productId);
        if (!option) return;
        const name = optionProduct(option).name || "este produto";
        if (optionIsIncluded(option) && !window.confirm("Remover “" + name + "” da sessão? Ele está na composição de alguma cesta e as quantidades dele serão zeradas.")) return;
        type.options = type.options.filter((item) => String(item.product_id) !== productId);
        recalculateAllTypeQuantities();
        markDirty();
        renderGrid();
        return;
      }
      if (target.dataset.deleteType != null) {
        const type = findType(target.dataset.deleteType);
        if (!type) return;
        const included = (type.options || []).filter(optionIsIncluded).length;
        if (!window.confirm("Excluir a sessão “" + (type.title || "sem título") + "”" + (included ? " e tirar " + included + (included === 1 ? " produto" : " produtos") + " da composição das cestas" : "") + "? Nada é gravado até você salvar.")) return;
        state.types = state.types.filter((item, index) => typeKey(item, index) !== target.dataset.deleteType);
        normalizeSessionSlots();
        recalculateAllTypeQuantities();
        state.expandedTypeKeys.delete(target.dataset.deleteType);
        if (state.pickerTypeKey === target.dataset.deleteType) state.pickerTypeKey = state.types[0] ? typeKey(state.types[0], 0) : "";
        markDirty();
        renderGrid();
        return;
      }
      if (target.dataset.editProduct) openProduct(productCache.get(String(target.dataset.editProduct)));
      if (target.id === "picker-more") loadPickerProducts(false);
      if (target.dataset.dialogClose === "basket-create-dialog") $("basket-create-dialog").close();
    });

    document.addEventListener("change", (event) => {
      if (!event.target.matches?.("#basket-manage-dialog [data-manage-photo]")) return;
      const file = event.target.files?.[0];
      const note = event.target.closest(".basket-manage-photo")?.querySelector("[data-manage-photo-note]");
      if (note) note.textContent = file ? "Nova foto: " + file.name + " (salve para enviar)" : "";
    });

    $("admin-baskets").addEventListener("input", (event) => {
      const key = event.target.dataset.typeTitle || event.target.dataset.optionQuantity;
      if (!key) return;
      const type = findType(key);
      if (!type) return;
      if (event.target.dataset.typeTitle != null) {
        const title = event.target.value;
        const sessionId = sessionKey(type);
        state.types.forEach((sibling, index) => {
          if (sessionKey(sibling, index) === sessionId) sibling.title = title;
        });
        syncPickerTypeSelect();
      }
      if (event.target.dataset.optionQuantity != null) {
        const productId = String(event.target.dataset.productId || "");
        const option = (type.options || []).find((row) => String(row.product_id) === productId);
        if (!option) return;
        option.quantities ||= {};
        const quantity = parseQuantity(event.target.value);
        option.quantities[event.target.dataset.basketId] = quantity == null ? event.target.value : quantity;
        recalculateTypeQuantities(type);
        event.target.closest(".basket-grid-option")?.classList.toggle("is-included", optionIsIncluded(option));
        updateBasketProductSums();
      }
      updateSessionTotals(type, key);
      markDirty();
    });

    $("admin-baskets").addEventListener("change", (event) => {
      const aisleKey = event.target.dataset.typeAisle;
      const roleKey = event.target.dataset.optionRole;
      const substituteKey = event.target.dataset.optionSubstitute;
      const key = aisleKey || roleKey || substituteKey;
      if (!key) return;
      const type = findType(key);
      if (!type) return;
      if (aisleKey) {
        type.aisle_key = event.target.value || null;
        markDirty();
        renderGrid();
        return;
      }
      const option = (type.options || []).find((row) => String(row.product_id) === String(event.target.dataset.productId || ""));
      if (!option) return;
      if (substituteKey) {
        setOptionSubstitute(option, event.target.value);
        event.target.closest(".basket-option-substitute")?.classList.toggle("is-missing", !event.target.value);
        markDirty();
        return;
      }
      setOptionRole(option, event.target.value);
      const row = event.target.closest(".basket-grid-option");
      if (row) {
        row.classList.remove("is-role-troca", "is-role-leve", "is-role-ambos", "is-role-oculto");
        row.classList.add("is-role-" + optionRole(option));
      }
      updateSessionTotals(type, key);
      markDirty();
    });

    document.addEventListener("input", (event) => {
      if (event.target.dataset.basketPrice == null) return;
      const basket = state.baskets.find((item) => String(item.id) === String(event.target.dataset.basketPrice));
      if (basket) basket.default_price_value = event.target.value;
      updateBasketProductSums();
      markDirty();
    });

    $("basket-create-form").addEventListener("submit", createBasketDraft);

    $("picker-search").addEventListener("submit", (event) => {
      event.preventDefault();
      window.clearTimeout(state.pickerDebounce);
      state.pickerQuery = $("picker-query").value.trim();
      loadPickerProducts(true);
    });
    $("picker-query").addEventListener("input", () => {
      state.pickerQuery = $("picker-query").value.trim();
      window.clearTimeout(state.pickerDebounce);
      state.pickerDebounce = window.setTimeout(() => loadPickerProducts(true), 280);
    });
    $("picker-status").addEventListener("change", () => {
      state.pickerStatus = $("picker-status").value;
      loadPickerProducts(true);
    });
    $("picker-stock-only").addEventListener("change", () => {
      state.pickerStockOnly = $("picker-stock-only").checked;
      loadPickerProducts(true);
    });
    $("picker-type-select").addEventListener("change", () => {
      state.pickerTypeKey = $("picker-type-select").value;
      renderPickerResults();
    });

    const list = $("admin-baskets");
    list.addEventListener("dragstart", (event) => {
      const card = event.target.closest?.(".basket-option-drag-grip") ? event.target.closest(".basket-grid-option") : null;
      if (!card) { event.preventDefault(); return; }
      state.draggedOption = { typeKey: card.dataset.typeKey, productId: card.dataset.optionId };
      card.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.dataset.optionId);
      if (event.dataTransfer.setDragImage) event.dataTransfer.setDragImage(card, 20, 20);
    });
    list.addEventListener("dragover", (event) => {
      const card = event.target.closest(".basket-grid-option");
      if (!state.draggedOption || !card || card.dataset.typeKey !== state.draggedOption.typeKey) return;
      event.preventDefault();
      card.classList.add("is-drop-target");
    });
    list.addEventListener("dragleave", (event) => event.target.closest(".basket-grid-option")?.classList.remove("is-drop-target"));
    list.addEventListener("drop", (event) => {
      const card = event.target.closest(".basket-grid-option");
      if (!state.draggedOption || !card || card.dataset.typeKey !== state.draggedOption.typeKey) return;
      event.preventDefault();
      reorderOption(state.draggedOption.typeKey, state.draggedOption.productId, card.dataset.optionId);
    });
    list.addEventListener("dragend", () => {
      state.draggedOption = null;
      list.querySelectorAll(".is-dragging, .is-drop-target").forEach((card) => card.classList.remove("is-dragging", "is-drop-target"));
    });
    document.addEventListener("error", (event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement) || !image.matches("[data-basket-product-image]")) return;
      image.hidden = true;
      const placeholder = image.nextElementSibling;
      if (placeholder?.classList.contains("basket-product-photo-placeholder")) placeholder.hidden = false;
    }, true);

    // Quantidades: o número já vem selecionado ao entrar no campo; Enter vai para a linha de baixo na mesma cesta e Shift+Enter para a de cima.
    $("admin-baskets").addEventListener("focusin", (event) => {
      if (event.target.matches?.("input[data-option-quantity]")) event.target.select();
    });
    $("admin-baskets").addEventListener("keydown", (event) => {
      const input = event.target;
      if (event.key !== "Enter" || !input.matches?.("input[data-option-quantity]")) return;
      const table = input.closest("table");
      if (!table) return;
      const column = Array.from(table.querySelectorAll("input[data-option-quantity]")).filter((field) => field.dataset.basketId === input.dataset.basketId);
      const next = column[column.indexOf(input) + (event.shiftKey ? -1 : 1)];
      if (!next) return;
      event.preventDefault();
      next.focus();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && $("basket-product-picker")?.classList.contains("is-open") && !document.querySelector("dialog[open]")) setPickerOpen(false);
    });
    document.addEventListener("dona-admin-ready", startAlerts);
    if ($("admin-app") && !$("admin-app").hidden) startAlerts();
  }

  window.addEventListener("beforeunload", (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  bind();
  window.DonaBasketAdmin = { loadBaskets, openSection, productSaved, getProductMembershipData, setProductType, refreshAfterExternalChange, refreshAlerts };
})();
