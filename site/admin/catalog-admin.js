(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const supabaseUrl = String(config.supabaseUrl || "").replace(/\/$/, "");
  const publishableKey = config.publishableKey || "";
  const adminCode = () => window.DonaAdminAuth?.getCode?.() || "";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const cents = (value) => Math.round(Number(value || 0));
  const money = (value) => (cents(value) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const MAX_PRODUCT_IMAGE_BYTES = 50 * 1024;
  const state = {
    productCache: new Map(), productsOffset: 0, productsTotal: 0, productsRequestId: 0, productsLoadingMore: false,
    productsQuery: "", productsStatus: "active", productsSegment: "all", toastTimer: 0,
    basketProductTypes: [], productBasketMemberships: new Map(), productBasketInclusion: new Map(), basketProductMetadataReady: false,
    basketProductMetadataLoading: null, basketProductMetadataError: "", basketProductMetadataDirty: false,
    productImage: { blob: null, previewUrl: "", token: 0, compressing: false },
    savingProduct: false, generatingProductImage: false,
  };

  async function request(action, options = {}) {
    const url = new URL(`${supabaseUrl}/functions/v1/site-admin-v1`);
    if (options.method !== "POST") {
      url.searchParams.set("action", action);
      Object.entries(options.params || {}).forEach(([key, value]) => url.searchParams.set(key, String(value ?? "")));
    }
    const headers = { apikey: publishableKey, "x-admin-code": adminCode() };
    const init = { method: options.method || "GET", headers, cache: "no-store" };
    if (options.method === "POST") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify({ action, ...(options.body || {}) });
    }
    // Não interromper gravações: somente as consultas GET têm timeout.
    const readRequest = init.method === "GET";
    const controller = readRequest && typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 16000) : null;
    if (controller) init.signal = controller.signal;
    try {
      const response = await fetch(url.toString(), init);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        const failure = new Error(data.message || data.error || "Não foi possível concluir a operação.");
        failure.code = data.error || "";
        failure.status = response.status;
        failure.data = data;
        throw failure;
      }
      return data;
    } catch (error) {
      if (controller?.signal.aborted) throw new Error("O Supabase demorou demais para responder. Tente novamente.");
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function toast(message) {
    const node = $("admin-toast");
    if (!node) return;
    node.textContent = message;
    node.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
  }

  function effectivePrice(product) {
    const value = product.is_offer && product.offer_price != null ? product.offer_price : product.price;
    return Math.round(Number(value || 0) * 100);
  }

  function syncProductSearchForm(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  const MOST_SOLD_TAG = "mais-vendidos";
  function isMostSoldTag(value) {
    return String(value || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLocaleLowerCase("pt-BR")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") === MOST_SOLD_TAG;
  }
  function isMostSoldProduct(product) {
    const tags = Array.isArray(product?.tags) ? product.tags : [];
    return product?.storefront_featured === true || tags.some(isMostSoldTag);
  }

  function applyProductBasketMetadata(data) {
    state.basketProductTypes = (data.types || []).filter((type) => String(type.id || "").trim());
    state.productBasketMemberships = data.memberships instanceof Map ? data.memberships : new Map();
    state.productBasketInclusion = data.inclusion instanceof Map ? data.inclusion : new Map();
    state.basketProductMetadataDirty = data.dirty === true;
    state.basketProductMetadataReady = true;
    state.basketProductMetadataError = "";
    refreshProductBasketSelectors();
  }

  async function loadProductBasketMetadata() {
    if (state.basketProductMetadataReady && !state.basketProductMetadataError) return;
    if (state.basketProductMetadataLoading) return state.basketProductMetadataLoading;
    const basketAdmin = window.DonaBasketAdmin;
    if (!basketAdmin?.getProductMembershipData) throw new Error("O módulo de cestas ainda não está disponível.");
    state.basketProductMetadataReady = false;
    state.basketProductMetadataError = "";
    refreshProductBasketSelectors();
    const operation = basketAdmin.getProductMembershipData()
      .then(applyProductBasketMetadata)
      .catch((error) => {
        state.basketProductMetadataReady = true;
        state.basketProductMetadataError = error.message || "Não foi possível carregar as sessões das cestas.";
        refreshProductBasketSelectors();
        throw error;
      })
      .finally(() => { state.basketProductMetadataLoading = null; });
    state.basketProductMetadataLoading = operation;
    return operation;
  }

  // Ao desativar um produto que está na composição das cestas, o servidor passa a quantidade
  // dele para o produto mais parecido da mesma sessão. Este texto conta o que aconteceu.
  function basketAdjustmentMessage(result, base) {
    const changes = Number(result?.default_product_changes || 0);
    if (changes > 0 && result?.default_adjustment_warning) {
      return base + " A quantidade dele nas cestas passou para outro produto em " + changes + (changes === 1 ? " sessão" : " sessões") + ", mas em alguma sessão não houve substituto com saldo: confira em Cestas.";
    }
    if (changes > 0) return base + " A quantidade dele nas cestas passou para o produto mais parecido em " + changes + (changes === 1 ? " sessão." : " sessões.");
    if (result?.default_adjustment_warning) return base + " Ele estava na composição das cestas e não havia substituto com saldo: confira em Cestas.";
    return base;
  }

  function productBasketTypeSelect(product) {
    const productId = String(product.id || "");
    const memberships = state.productBasketMemberships.get(productId) || [];
    const selectedId = memberships.find((id) => state.basketProductTypes.some((type) => String(type.id) === String(id))) || "";
    const unavailable = !state.basketProductMetadataReady || Boolean(state.basketProductMetadataError) || state.basketProductMetadataDirty;
    const title = state.basketProductMetadataError || (state.basketProductMetadataDirty
      ? "Salve as alterações da grade de cestas antes de alterar este vínculo."
      : !state.basketProductMetadataReady ? "Carregando as sessões das cestas."
      : "");
    let options = '<option value="">Nenhum</option>';
    if (!state.basketProductMetadataReady) {
      options = '<option value="">Carregando cestas…</option>';
    } else if (state.basketProductMetadataError) {
      options = '<option value="">Falha ao carregar cestas</option>';
    } else {
      options += state.basketProductTypes.map((type) =>
        '<option value="' + esc(type.id) + '"' + (String(type.id) === String(selectedId) ? " selected" : "") + ">" + esc(type.title || "Sessão sem título") + "</option>"
      ).join("");
    }
    return '<label class="product-basket-select"><span>Sessão da cesta</span><select data-product-basket-type="' + esc(productId) + '" aria-label="Sessão da cesta para ' + esc(product.name || "produto") + '"' + (unavailable ? " disabled" : "") + (title ? ' title="' + esc(title) + '"' : "") + ">" + options + "</select></label>";
  }

  function refreshProductBasketSelectors() {
    document.querySelectorAll("#products-result [data-product-basket-type]").forEach((select) => {
      const product = state.productCache.get(String(select.dataset.productBasketType));
      if (!product) return;
      const label = select.closest(".product-basket-select");
      if (label) label.outerHTML = productBasketTypeSelect(product);
    });
  }

  function renderProducts(products, append) {
    const host = $("products-result");
    const rows = products.map((product) => {
      const stockNumber = product.stock == null ? NaN : Number(product.stock);
      const stock = Number.isFinite(stockNumber) ? stockNumber.toLocaleString("pt-BR", { maximumFractionDigits: 3 }) : "—";
      return `<article class="admin-product-card">
        ${product.image_url ? `<img src="${esc(product.image_url)}" alt="" width="64" height="64" loading="lazy" decoding="async">` : '<span class="product-image-placeholder">DA</span>'}
        <div class="admin-product-info"><div class="product-name-inline"><input class="product-name-input" type="text" maxlength="240" autocomplete="off" data-product-name-input="${esc(product.id)}" value="${esc(product.name)}" aria-label="Nome do produto: ${esc(product.name)}"><button class="button button-outline product-name-save" type="button" data-save-product-name="${esc(product.id)}" disabled>Salvar</button></div><span>${esc([product.brand, product.sku && `SKU ${product.sku}`].filter(Boolean).join(" · "))}</span><span class="product-stock">Estoque: ${esc(stock)}</span><b>${money(effectivePrice(product))}${product.is_offer ? " · oferta" : ""}</b></div>
        <div class="admin-product-actions"><label class="product-active-toggle"><input type="checkbox" data-toggle-product="${esc(product.id)}" aria-label="Ativar ${esc(product.name)} no catálogo" ${product.is_active === true ? "checked" : ""}><span class="product-switch" aria-hidden="true"></span><span>${product.is_active === true ? "Ativo" : "Inativo"}</span></label><label class="product-active-toggle product-most-sold-toggle"><input type="checkbox" data-toggle-most-sold="${esc(product.id)}" aria-label="Exibir ${esc(product.name)} em Mais Vendidos" ${isMostSoldProduct(product) ? "checked" : ""}><span class="product-switch" aria-hidden="true"></span><span>Mais Vendidos</span></label>${productBasketTypeSelect(product)}<button class="button button-outline" type="button" data-edit-product="${esc(product.id)}">Editar</button><button class="button button-outline" type="button" data-clone-product="${esc(product.id)}">Clonar</button></div>
      </article>`;
    }).join("");
    if (!append) host.innerHTML = rows || '<p class="admin-muted">Nenhum produto encontrado.</p>';
    else host.insertAdjacentHTML("beforeend", rows);
  }

  async function loadProducts(reset = true) {
    let requestId;
    if (reset) {
      requestId = ++state.productsRequestId;
      state.productsOffset = 0;
      state.productsTotal = 0;
      state.productsLoadingMore = false;
      $("products-more").hidden = true;
      $("products-more").disabled = false;
      $("products-result").innerHTML = '<p class="admin-muted">Carregando produtos…</p>';
    } else {
      if (state.productsLoadingMore) return;
      state.productsLoadingMore = true;
      requestId = state.productsRequestId;
      $("products-more").disabled = true;
    }
    const host = $("products-result");
    const offset = reset ? 0 : state.productsOffset;
    loadProductBasketMetadata().catch(() => {});
    try {
      const data = await request("products", { params: { q: state.productsQuery, status: state.productsStatus, segment: state.productsSegment, offset, limit: state.productsSegment === "on_offer" ? 50 : 5 } });
      if (requestId !== state.productsRequestId) return;
      state.productsTotal = Number(data.total || 0);
      (data.products || []).forEach((product) => state.productCache.set(String(product.id), product));
      renderProducts(data.products || [], !reset);
      if (reset && state.productsSegment === "on_offer") {
        const summary = document.createElement("p");
        summary.className = "admin-muted";
        const total = state.productsTotal;
        summary.textContent = total + (total === 1 ? " produto com oferta ativa." : " produtos com oferta ativa.");
        $("products-result").prepend(summary);
      }
      state.productsOffset = offset + (data.products || []).length;
      $("products-more").hidden = state.productsOffset >= state.productsTotal;
    } catch (error) {
      if (requestId !== state.productsRequestId) return;
      const message = '<p class="admin-muted">' + esc(error.message || "Não foi possível carregar produtos.") + "</p>";
      if (reset) host.innerHTML = message;
      else host.insertAdjacentHTML("beforeend", message);
    } finally {
      if (requestId === state.productsRequestId) {
        state.productsLoadingMore = false;
        $("products-more").disabled = false;
      }
    }
  }

  async function setProductBasketType(event) {
    const select = event.target;
    if (!select.matches("[data-product-basket-type]")) return;
    const productId = String(select.dataset.productBasketType);
    const productTypeId = String(select.value || "");
    const product = state.productCache.get(productId);
    const previous = state.productBasketMemberships.get(productId) || [];
    const previousTypeId = previous.find((id) => state.basketProductTypes.some((type) => String(type.id) === String(id))) || "";
    if (productTypeId === String(previousTypeId) && previous.length <= 1) return;
    const basketAdmin = window.DonaBasketAdmin;
    if (!basketAdmin?.setProductType) {
      refreshProductBasketSelectors();
      toast("Não foi possível carregar a administração das cestas. Atualize a página.");
      return;
    }
    // Esta troca grava a grade de cestas na hora. Quando o produto já tem quantidade em
    // alguma cesta, o operador confirma antes, porque o preço e a composição mudam.
    const includedIn = Number(state.productBasketInclusion?.get(productId) || 0);
    const productName = product?.name || "este produto";
    const targetTitle = select.selectedOptions?.[0]?.textContent || "outra sessão";
    if (!productTypeId) {
      const question = includedIn > 0
        ? "Tirar “" + productName + "” de todas as cestas? Ele está na composição de " + includedIn + (includedIn === 1 ? " cesta" : " cestas") + " e o preço delas na loja vai mudar."
        : "Tirar “" + productName + "” das sessões das cestas? Ele deixa de aparecer como opção de troca.";
      if (!window.confirm(question)) { refreshProductBasketSelectors(); return; }
    } else if (includedIn > 0 && previousTypeId) {
      if (!window.confirm("Mover “" + productName + "” para a sessão “" + targetTitle + "”? As quantidades dele nas " + includedIn + (includedIn === 1 ? " cesta" : " cestas") + " vão junto.")) {
        refreshProductBasketSelectors();
        return;
      }
    }
    select.disabled = true;
    try {
      const data = await basketAdmin.setProductType(productId, productTypeId, product);
      applyProductBasketMetadata(data);
      toast(productTypeId ? "Produto vinculado à sessão da cesta." : "Produto removido das cestas.");
    } catch (error) {
      try {
        applyProductBasketMetadata(await basketAdmin.getProductMembershipData());
      } catch (syncError) {
        state.basketProductMetadataReady = true;
        state.basketProductMetadataError = syncError.message || "Não foi possível confirmar o vínculo salvo. Atualize a lista.";
        refreshProductBasketSelectors();
      }
      toast(error.message || "Não foi possível alterar o vínculo do produto.");
    } finally {
      refreshProductBasketSelectors();
    }
  }

  function updateProductNameSaveState(input) {
    const card = input.closest(".admin-product-card");
    const saveButton = card?.querySelector("[data-save-product-name]");
    if (!saveButton) return;
    const product = state.productCache.get(String(input.dataset.productNameInput));
    const value = String(input.value || "").trim();
    saveButton.disabled = input.disabled || !value || value === String(product?.name || "").trim();
  }

  async function saveProductName(button) {
    const productId = String(button.dataset.saveProductName || "");
    const card = button.closest(".admin-product-card");
    const input = card?.querySelector("[data-product-name-input]");
    const cached = state.productCache.get(productId);
    if (!productId || !card || !input || !cached) return;
    const name = String(input.value || "").trim();
    if (!name) {
      toast("Informe o nome do produto.");
      input.focus();
      return;
    }
    if (name === String(cached.name || "").trim()) {
      updateProductNameSaveState(input);
      return;
    }

    button.disabled = true;
    button.textContent = "Salvando…";
    input.disabled = true;
    card.setAttribute("aria-busy", "true");
    try {
      const result = await request("product_rename", { method: "POST", body: { id: productId, name } });
      if (!result?.product || String(result.product.id) !== productId) {
        throw new Error("O servidor não confirmou a alteração do nome.");
      }
      const product = Object.assign({}, cached, result.product, {
        effective_price_cents: effectivePrice(result.product)
      });
      state.productCache.set(productId, product);
      input.value = product.name;
      input.setAttribute("aria-label", "Nome do produto: " + product.name);
      const activeToggle = card.querySelector("[data-toggle-product]");
      if (activeToggle) activeToggle.setAttribute("aria-label", "Ativar " + product.name + " no catálogo");
      const mostSoldToggle = card.querySelector("[data-toggle-most-sold]");
      if (mostSoldToggle) mostSoldToggle.setAttribute("aria-label", "Exibir " + product.name + " em Mais Vendidos");
      input.disabled = false;
      button.textContent = "Salvo";
      button.disabled = true;
      card.removeAttribute("aria-busy");
      const basketUpdate = window.DonaBasketAdmin?.productSaved?.(product);
      if (basketUpdate && typeof basketUpdate.then === "function") basketUpdate.catch(() => {});
      window.setTimeout(() => {
        if (button.isConnected && button.textContent === "Salvo") button.textContent = "Salvar";
      }, 1400);
      toast("Nome do produto salvo.");
    } catch (error) {
      input.disabled = false;
      button.textContent = "Salvar";
      card.removeAttribute("aria-busy");
      updateProductNameSaveState(input);
      toast(error.message || "Não foi possível salvar o nome do produto.");
      input.focus();
    }
  }

  async function setProductActive(event) {
    const input = event.target;
    if (!input.matches("[data-toggle-product]")) return;
    const productId = String(input.dataset.toggleProduct);
    const isActive = input.checked;
    const card = input.closest(".admin-product-card");
    input.disabled = true;
    try {
      const result = await request("product_set_active", { method: "POST", body: { id: productId, is_active: isActive } });
      if (result?.product?.is_active !== isActive) {
        throw new Error("O servidor não confirmou a alteração do produto. Tente novamente.");
      }
      const confirmedActive = result.product.is_active;
      const cached = state.productCache.get(productId) || {};
      state.productCache.set(productId, Object.assign({}, cached, result.product, { is_active: confirmedActive }));
      input.checked = confirmedActive;
      const statusLabel = input.closest(".product-active-toggle")?.querySelector("span:last-child");
      if (statusLabel) statusLabel.textContent = confirmedActive ? "Ativo" : "Inativo";
      toast(confirmedActive ? "Produto ativado no catálogo." : basketAdjustmentMessage(result, "Produto desativado no catálogo."));
      if (!confirmedActive && Number(result.default_product_changes || 0) > 0) window.DonaBasketAdmin?.refreshAfterExternalChange?.();

      const leavesCurrentFilter =
        (state.productsStatus === "active" && !isActive) ||
        (state.productsStatus === "inactive" && isActive);
      if (leavesCurrentFilter && card) {
        card.remove();
        state.productsTotal = Math.max(0, state.productsTotal - 1);
        state.productsOffset = Math.max(0, state.productsOffset - 1);
        $("products-more").hidden = state.productsOffset >= state.productsTotal;
        if (!$("products-result").querySelector(".admin-product-card")) {
          $("products-result").innerHTML = '<p class="admin-muted">Nenhum produto encontrado.</p>';
        }
      }
    } catch (error) {
      input.checked = !isActive;
      toast(error.message || "Não foi possível alterar o produto.");
    } finally {
      input.disabled = false;
    }
  }

  async function setProductMostSold(event) {
    const input = event.target;
    if (!input.matches("[data-toggle-most-sold]")) return;
    const productId = String(input.dataset.toggleMostSold);
    const isMostSold = input.checked;
    input.disabled = true;
    try {
      const result = await request("product_set_most_sold", {
        method: "POST",
        body: { id: productId, is_most_sold: isMostSold }
      });
      if (result?.product?.storefront_featured !== isMostSold) {
        throw new Error("O servidor não confirmou a alteração de Mais Vendidos. Tente novamente.");
      }
      const cached = state.productCache.get(productId) || {};
      state.productCache.set(productId, Object.assign({}, cached, result.product));
      input.checked = result.product.storefront_featured;
      toast(isMostSold ? "Produto incluído em Mais Vendidos." : "Produto removido de Mais Vendidos.");
    } catch (error) {
      input.checked = !isMostSold;
      toast(error.message || "Não foi possível alterar Mais Vendidos.");
    } finally {
      input.disabled = false;
    }
  }

  function setProductImagePreview(source) {
    const image = $("product-image-preview");
    const empty = $("product-image-empty");
    const url = String(source || "").trim();
    image.hidden = !url;
    empty.hidden = Boolean(url);
    if (url) image.src = url;
    else image.removeAttribute("src");
  }

  function setProductImageStatus(message, status = "") {
    const node = $("product-image-status");
    node.textContent = message;
    node.dataset.state = status;
  }

  function updateProductSaveButton() {
    const button = $("save-product");
    if (!button) return;
    const busy = state.productImage.compressing || state.savingProduct || state.generatingProductImage;
    button.disabled = busy;
    button.textContent = state.productImage.compressing
      ? "Preparando imagem…"
      : state.generatingProductImage ? "Aguarde a imagem…"
      : state.savingProduct ? "Salvando…" : "Salvar produto";
    updateProductImageAiButton();
  }

  function updateProductImageAiButton() {
    const button = $("product-image-ai");
    if (!button) return;
    const form = $("product-form");
    const productId = String($("product-id").value || "").trim();
    const imageUrl = String(form.elements.image_url.value || "").trim();
    const cached = productId ? state.productCache.get(productId) : null;
    const savedImageUrl = String(cached?.image_url || "").trim();
    const imageChanged = Boolean(cached && imageUrl !== savedImageUrl);
    const hasPendingUpload = Boolean(state.productImage.blob || state.productImage.compressing);
    button.disabled = state.generatingProductImage || state.savingProduct || !productId || !imageUrl || imageChanged || hasPendingUpload;
    button.textContent = state.generatingProductImage ? "Gerando e revisando PNG…" : "Gerar PNG transparente com OpenAI";
    button.setAttribute("aria-busy", String(state.generatingProductImage));
    $("product-image-select").disabled = state.generatingProductImage;
    $("product-image-google-search").disabled = state.generatingProductImage;
    form.elements.image_url.disabled = state.generatingProductImage;
    button.title = !productId ? "Salve o produto com uma foto antes de gerar a imagem."
      : imageChanged || hasPendingUpload ? "Salve primeiro a foto que você acabou de alterar."
      : !imageUrl ? "Este produto ainda não tem uma foto salva."
      : "Gera, revisa e aplica a foto PNG transparente ao catálogo.";
  }

  function clearProductImageSelection() {
    const pending = state.productImage;
    pending.token += 1;
    pending.blob = null;
    pending.compressing = false;
    if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
    pending.previewUrl = "";
    const input = $("product-image-file");
    if (input) input.value = "";
    updateProductSaveButton();
  }

  function resetProductImageSelection() {
    clearProductImageSelection();
    const imageUrl = $("product-form").elements.image_url.value;
    setProductImagePreview(imageUrl);
    setProductImageStatus(imageUrl
      ? "Imagem atual do produto. Você pode trocar por arquivo ou endereço."
      : "Selecione uma imagem para compactar em até 50 KB.");
  }

  function productImageUrlInputChanged() {
    if (state.productImage.blob || state.productImage.compressing) {
      clearProductImageSelection();
      setProductImageStatus("O endereço informado será usado ao salvar.");
    }
    updateProductImageAiButton();
  }

  function productImageUrlChanged(event) {
    clearProductImageSelection();
    const imageUrl = event.currentTarget.value;
    setProductImagePreview(imageUrl);
    setProductImageStatus(imageUrl.trim()
      ? "O endereço informado será usado ao salvar."
      : "Selecione uma imagem para compactar em até 50 KB.");
    updateProductImageAiButton();
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  }

  async function decodeProductImage(file) {
    if (typeof createImageBitmap === "function") {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw(context, width, height) { context.drawImage(bitmap, 0, 0, width, height); },
        close() { bitmap.close?.(); },
      };
    }
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = await new Promise((resolve, reject) => {
        const node = new Image();
        node.onload = () => resolve(node);
        node.onerror = () => reject(new Error("Não foi possível abrir essa imagem."));
        node.src = objectUrl;
      });
      return {
        width: image.naturalWidth,
        height: image.naturalHeight,
        draw(context, width, height) { context.drawImage(image, 0, 0, width, height); },
        close() { URL.revokeObjectURL(objectUrl); },
      };
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      throw error;
    }
  }

  async function compressProductImage(file, token) {
    return compressImageFile(file, () => token !== state.productImage.token);
  }

  async function compressImageFile(file, isCancelled = () => false) {
    const supportedType = /^image\/(jpeg|png|webp|avif|gif|bmp)$/i;
    if (!file.type || !supportedType.test(file.type)) {
      throw new Error("Use uma imagem JPG, PNG, WebP, AVIF, GIF ou BMP.");
    }
    if (!file.size) throw new Error("O arquivo selecionado está vazio.");

    const decoded = await decodeProductImage(file);
    if (!decoded.width || !decoded.height) {
      decoded.close();
      throw new Error("Não foi possível abrir essa imagem.");
    }

    const canvas = document.createElement("canvas");
    let outputType = "";
    try {
      const maxDimensions = [1600, 1280, 1024, 860, 720, 600, 500, 420, 360, 300, 240, 192];
      const qualities = [0.82, 0.72, 0.62, 0.52, 0.42, 0.32, 0.24];
      const sourceMax = Math.max(decoded.width, decoded.height);

      for (const maxDimension of maxDimensions) {
        if (isCancelled()) throw new Error("Preparação cancelada.");
        const scale = Math.min(1, maxDimension / sourceMax);
        const width = Math.max(1, Math.round(decoded.width * scale));
        const height = Math.max(1, Math.round(decoded.height * scale));
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d", { alpha: true });
        if (!context) throw new Error("Não foi possível preparar a imagem.");
        context.clearRect(0, 0, width, height);
        decoded.draw(context, width, height);

        for (const quality of qualities) {
          if (isCancelled()) throw new Error("Preparação cancelada.");
          let blob;
          if (!outputType) {
            const webp = await canvasToBlob(canvas, "image/webp", quality);
            if (webp?.type === "image/webp") {
              outputType = "image/webp";
              blob = webp;
            } else {
              outputType = "image/jpeg";
              const jpegContext = canvas.getContext("2d");
              jpegContext.fillStyle = "#fff";
              jpegContext.globalCompositeOperation = "destination-over";
              jpegContext.fillRect(0, 0, width, height);
              jpegContext.globalCompositeOperation = "source-over";
              blob = await canvasToBlob(canvas, "image/jpeg", quality);
            }
          } else {
            if (outputType === "image/jpeg") {
              const jpegContext = canvas.getContext("2d");
              jpegContext.fillStyle = "#fff";
              jpegContext.globalCompositeOperation = "destination-over";
              jpegContext.fillRect(0, 0, width, height);
              jpegContext.globalCompositeOperation = "source-over";
            }
            blob = await canvasToBlob(canvas, outputType, quality);
          }
          if (blob?.type === outputType && blob.size <= MAX_PRODUCT_IMAGE_BYTES) return blob;
        }
      }
      throw new Error("Não foi possível reduzir essa imagem para até 50 KB. Escolha outra imagem.");
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      decoded.close();
    }
  }

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  async function selectProductImage(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    const pending = state.productImage;
    pending.token += 1;
    const token = pending.token;
    pending.blob = null;
    pending.compressing = true;
    if (pending.previewUrl) URL.revokeObjectURL(pending.previewUrl);
    pending.previewUrl = "";
    setProductImagePreview($("product-form").elements.image_url.value);
    setProductImageStatus("Compactando a imagem para até 50 KB…");
    updateProductSaveButton();

    try {
      const blob = await compressProductImage(file, token);
      if (token !== pending.token) return;
      pending.blob = blob;
      pending.previewUrl = URL.createObjectURL(blob);
      setProductImagePreview(pending.previewUrl);
      setProductImageStatus("Imagem pronta: " + Math.ceil(blob.size / 1024) + " KB (máximo 50 KB).");
    } catch (error) {
      if (token !== pending.token) return;
      setProductImagePreview($("product-form").elements.image_url.value);
      setProductImageStatus(error.message || "Não foi possível preparar essa imagem.", "error");
    } finally {
      if (token === pending.token) {
        pending.compressing = false;
        updateProductSaveButton();
      }
    }
  }

  function productImageAiErrorMessage(error) {
    const message = String(error?.message || error || "");
    if (message.includes("admin_auth_not_configured")) return "O acesso administrativo da geração de imagens não está configurado.";
    if (message.includes("admin_code_invalid") || message.includes("admin_auth_required")) return "Sua sessão administrativa expirou. Atualize a página e entre novamente.";
    if (message.includes("product_image_missing")) return "Este produto não tem uma foto salva para usar como referência.";
    if (message.includes("openai_key_missing")) return "A conexão de geração de imagens ainda não está configurada.";
    if (message.includes("validator_invalid_json")) return "A revisão automática da IA não terminou corretamente. A foto atual foi mantida; tente novamente.";
    if (message.includes("visual_validation_failed") || message.includes("openai_transparency_missing")) return "A imagem não passou na revisão de qualidade. A foto atual do catálogo foi mantida; você pode tentar novamente.";
    if (message.includes("openai_http_429")) return "A geração está temporariamente ocupada. Aguarde um pouco e tente novamente.";
    return "Não foi possível gerar a imagem agora. A foto atual do catálogo foi mantida; tente novamente.";
  }

  async function generateProductCatalogImage() {
    const productId = String($("product-id").value || "").trim();
    const form = $("product-form");
    const imageUrl = String(form.elements.image_url.value || "").trim();
    const cached = productId ? state.productCache.get(productId) : null;
    const savedImageUrl = String(cached?.image_url || "").trim();
    if (!productId) {
      setProductImageStatus("Salve o produto antes de gerar a imagem transparente.", "error");
      return;
    }
    if (!imageUrl) {
      setProductImageStatus("Salve uma foto do produto antes de gerar a imagem transparente.", "error");
      return;
    }
    if (state.productImage.blob || state.productImage.compressing || (cached && savedImageUrl !== imageUrl)) {
      setProductImageStatus("Salve primeiro a alteração da foto e depois gere a imagem de catálogo.", "error");
      return;
    }
    if (state.generatingProductImage || state.savingProduct) return;

    state.generatingProductImage = true;
    updateProductSaveButton();
    setProductImageStatus("Enviando a foto para gerar e revisar o PNG. Isso pode levar alguns minutos; a foto atual só será trocada se a revisão for aprovada.", "working");
    try {
      const response = await fetch(`${supabaseUrl}/functions/v1/product-image-openai-v1`, {
        method: "POST",
        headers: {
          apikey: publishableKey,
          "x-admin-code": adminCode(),
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ event: "standardize", product_id: productId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(String(data.error || data.message || "image_generation_failed"));

      const updatedProduct = cached ? { ...cached, image_url: data.image_url, image_original_url: data.image_original_url, image_ai_url: data.image_url, image_ai_status: "completed" } : null;
      if (updatedProduct) state.productCache.set(productId, updatedProduct);
      if (String($("product-id").value || "").trim() === productId) {
        form.elements.image_url.value = data.image_url;
        clearProductImageSelection();
        setProductImagePreview(data.image_url);
        setProductImageStatus("PNG transparente aprovado e aplicado no catálogo. A foto original foi preservada.", "success");
      }
      toast("Imagem PNG transparente aplicada ao produto.");
      loadProducts(true);
    } catch (error) {
      console.error("product image generation", error);
      if (String($("product-id").value || "").trim() === productId) {
        setProductImageStatus(productImageAiErrorMessage(error), "error");
      }
      toast(productImageAiErrorMessage(error));
    } finally {
      state.generatingProductImage = false;
      updateProductSaveButton();
    }
  }

  function searchProductImageGoogle() {
    const form = $("product-form");
    const terms = [form.elements.brand.value, form.elements.name.value]
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .join(" ") || "produto";
    const url = "https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(terms);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function searchProductNcmGoogle() {
    const form = $("product-form");
    const terms = [
      form.elements.name.value,
      form.elements.brand.value,
      form.elements.packaging.value,
      form.elements.gtin.value,
      "NCM Brasil"
    ]
      .map((value) => String(value || "").trim())
      .filter(Boolean)
      .join(" ");
    const url = "https://www.google.com/search?q=" + encodeURIComponent(terms);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function openProduct(product = null) {
    const form = $("product-form");
    form.reset();
    $("product-id").value = product?.id || "";
    $("product-dialog-title").textContent = product ? "Editar produto" : "Novo produto";
    $("product-clone-note").hidden = true;
    $("product-save-message").textContent = "";
    const textFields = ["name", "brand", "sku", "gtin", "ncm", "packaging", "unit", "supplier", "category", "subcategory", "subsubcategory", "storefront_category", "sales_category", "validity_date", "gondola", "shelf", "sort_order", "image_url", "description_short", "description_long", "customer_category", "customer_subcategory", "customer_subsubcategory"];
    textFields.forEach((name) => { form.elements[name].value = product?.[name] ?? (name === "sort_order" ? 0 : ""); });
    ["price", "offer_price", "cost", "stock", "min_stock"].forEach((name) => { form.elements[name].value = product?.[name] ?? ""; });
    resetProductImageSelection();
    const productTags = Array.isArray(product?.tags) ? product.tags : String(product?.tags || "").split(",");
    form.elements.tags.value = productTags.filter((tag) => !isMostSoldTag(tag)).join(", ");
    ["is_active", "is_offer", "is_upsell"].forEach((name) => { form.elements[name].checked = product ? product[name] === true : name === "is_active"; });
    form.elements.storefront_featured.checked = product ? isMostSoldProduct(product) : false;
    $("product-dialog").showModal();
    updateProductSaveButton();
  }

  function cloneProduct(product) {
    if (!product) return;
    openProduct({ ...product, id: "", gtin: "", image_url: "" });
    $("product-dialog-title").textContent = "Novo produto baseado neste";
    $("product-clone-note").hidden = false;
    const nameField = $("product-form").elements.name;
    nameField.focus();
    nameField.select();
  }

  async function saveProduct(event) {
    event.preventDefault();
    if (state.generatingProductImage) {
      $("product-save-message").textContent = "Aguarde a geração e a revisão da nova imagem terminarem.";
      return;
    }
    if (state.productImage.compressing) {
      $("product-save-message").textContent = "Aguarde a preparação da imagem terminar.";
      return;
    }
    const data = syncProductSearchForm(event.currentTarget);
    data.id = $("product-id").value || null;
    ["is_active", "is_offer", "is_upsell", "storefront_featured"].forEach((name) => { data[name] = event.currentTarget.elements[name].checked; });
    const productTags = String(data.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean);
    data.storefront_featured = data.storefront_featured === true || productTags.some(isMostSoldTag);
    data.tags = productTags.filter((tag) => !isMostSoldTag(tag));
    if (data.storefront_featured) data.tags.push(MOST_SOLD_TAG);
    state.savingProduct = true;
    updateProductSaveButton();
    $("product-save-message").textContent = "";
    try {
      if (state.productImage.blob) {
        data.image_upload = {
          content_type: state.productImage.blob.type,
          base64: await blobToBase64(state.productImage.blob),
        };
      }
      const result = await request("product_save", { method: "POST", body: data });
      const product = Object.assign({}, result.product, { effective_price_cents: effectivePrice(result.product) });
      state.productCache.set(String(product.id), product);
      $("product-dialog").close();
      const basketUpdate = window.DonaBasketAdmin?.productSaved?.(product);
      if (basketUpdate && typeof basketUpdate.then === "function") await basketUpdate;
      toast(basketAdjustmentMessage(result, "Produto salvo."));
      if (Number(result.default_product_changes || 0) > 0) window.DonaBasketAdmin?.refreshAfterExternalChange?.();
      await loadProducts(true);
    } catch (error) {
      $("product-save-message").textContent = error.message || "Não foi possível salvar o produto.";
    } finally {
      state.savingProduct = false;
      updateProductSaveButton();
    }
  }

  function bind() {
    $("product-form").addEventListener("submit", saveProduct);
    $("product-image-file").addEventListener("change", selectProductImage);
    $("product-image-select").addEventListener("click", () => $("product-image-file").click());
    $("product-form").elements.image_url.addEventListener("input", productImageUrlInputChanged);
    $("product-form").elements.image_url.addEventListener("change", productImageUrlChanged);
    $("product-image-google-search").addEventListener("click", searchProductImageGoogle);
    $("product-ncm-google-search").addEventListener("click", searchProductNcmGoogle);
    $("product-image-ai").addEventListener("click", generateProductCatalogImage);
    $("product-dialog").addEventListener("close", resetProductImageSelection);
    $("products-result").addEventListener("change", setProductActive);
    $("products-result").addEventListener("change", setProductMostSold);
    $("products-result").addEventListener("change", setProductBasketType);
    $("products-result").addEventListener("input", (event) => {
      const input = event.target.closest("[data-product-name-input]");
      if (input) updateProductNameSaveState(input);
    });
    $("products-result").addEventListener("keydown", (event) => {
      const input = event.target.closest("[data-product-name-input]");
      if (!input || event.key !== "Enter") return;
      event.preventDefault();
      const saveButton = input.closest(".admin-product-card")?.querySelector("[data-save-product-name]");
      if (saveButton && !saveButton.disabled) saveProductName(saveButton);
    });
    $("products-result").addEventListener("click", (event) => {
      const saveNameButton = event.target.closest("[data-save-product-name]");
      if (saveNameButton) {
        saveProductName(saveNameButton);
        return;
      }
      const cloneButton = event.target.closest("[data-clone-product]");
      if (cloneButton) {
        cloneProduct(state.productCache.get(String(cloneButton.dataset.cloneProduct)));
        return;
      }
      const editButton = event.target.closest("[data-edit-product]");
      if (editButton) openProduct(state.productCache.get(String(editButton.dataset.editProduct)));
    });
    $("product-search").addEventListener("submit", (event) => {
      event.preventDefault();
      state.productsQuery = $("product-query").value.trim();
      state.productsStatus = $("product-status").value;
      state.productsSegment = $("product-segment").value;
      loadProducts(true);
    });
    $("product-status").addEventListener("change", () => $("product-search").requestSubmit());
    $("product-segment").addEventListener("change", () => $("product-search").requestSubmit());
    document.addEventListener("click", (event) => {
      const target = event.target.closest("button");
      if (!target) return;
      if (target.id === "new-product") openProduct();
      if (target.id === "products-more") loadProducts(false);
      if (target.dataset.dialogClose === "product-dialog") $("product-dialog").close();
    });
  }

  bind();
  window.DonaCatalogAdmin = { loadProducts, syncBasketMembership: applyProductBasketMetadata };
  window.DonaAdminProductBridge = {
    request,
    esc,
    money,
    effectivePrice,
    productCache: state.productCache,
    openProduct,
    toast,
    compressImageFile,
    blobToBase64,
  };
})();
