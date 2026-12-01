(() => {
  "use strict";

  const HOME_EXTRA_INITIAL_PAGE_SIZE = 6;
  const HOME_EXTRA_MORE_PAGE_SIZE = 6;
  const BASKET_EXTRA_INITIAL_PAGE_SIZE = 8;
  const BASKET_EXTRA_MORE_PAGE_SIZE = 12;
  const OFFER_INITIAL_PAGE_SIZE = 3;
  const OFFER_MORE_PAGE_SIZE = 12;
  const HOME_EXTRA_PREFETCH_MARGIN = "140px 0px";
  // Ao escolher uma categoria no menu, a lista inteira vem de uma vez (para montar as
  // subcategorias com contagem) e a tela mostra os produtos de 24 em 24.
  const HOME_EXTRA_WHOLE_PAGE_SIZE = 100;
  const HOME_EXTRA_SHOWN_STEP = 24;
  const OTHER_SUBCATEGORY = "Outros";

  const EXTRA_CATEGORIES = [
    { key: "mais_vendidos", label: "Mais vendidos", special: true },
    { key: "mercearia", label: "Mercearia" },
    { key: "limpeza_lavanderia", label: "Limpeza e lavanderia" },
    { key: "higiene_beleza", label: "Higiene e beleza" },
    { key: "casa_pet", label: "Casa e pet" }
  ];
  const BUILDER_CATEGORY_DEFAULTS = EXTRA_CATEGORIES.filter((category) => category.key !== "mais_vendidos");

  // Subcategorias genéricas do cadastro ("Alimentos", "Lavanderia", "Limpeza da Casa") são
  // divididas pelo nome do produto; nomes quase iguais são unidos. Só afeta a navegação da loja.
  const SUBCATEGORY_ALIASES = {
    "Molhos e Condimentos": "Molhos", "Molhos de Tomate": "Molhos",
    "Arroz": "Arroz e feijão", "Milho para Pipoca": "Farinhas",
    "Confeitaria": "Doces e confeitaria", "Doces e Sobremesas": "Doces e confeitaria", "Chocolates e Doces": "Doces e confeitaria",
    "Sabão em Pó": "Sabão em pó", "Água Sanitária e Cloro": "Água sanitária",
    "Esponjas e Buchas": "Detergentes e esponjas", "Detergentes": "Detergentes e esponjas", "Limpadores": "Limpadores e multiuso"
  };
  const SUBCATEGORY_SPLITS = {
    "Alimentos": [
      [/^(arroz|feij)/i, "Arroz e feijão"],
      [/^(macarr|lasanha)/i, "Massas"],
      [/^(biscoito|show gol)/i, "Biscoitos"],
      [/^molho/i, "Molhos"],
      [/^(farinha|milho)/i, "Farinhas"],
      [/^(mistura|leite condensado|creme de leite|goiabada)/i, "Doces e confeitaria"],
      [/^a[çc][úu]car/i, "Açúcar"]
    ],
    "Lavanderia": [
      [/amaciante/i, "Amaciantes"],
      [/s[aã]o em barra|s[aã]o barra|sabao barra|barra/i, "Sabão em barra"],
      [/p[óo]|tixan/i, "Sabão em pó"],
      [/lava-roupas l[ií]quido/i, "Lava-roupas líquido"],
      [/tira-?manchas|perfume para roupas/i, "Tira-manchas e perfumes"]
    ],
    "Limpeza da Casa": [
      [/[áa]gua sanit|agua sanit/i, "Água sanitária"],
      [/desinfetante|desodorizante/i, "Desinfetantes"],
      [/detergente|esponja/i, "Detergentes e esponjas"],
      [/aromatizador|ess[êe]ncia|glade/i, "Aromatizantes"]
    ]
  };
  const SUBCATEGORY_FALLBACKS = { "Alimentos": "Temperos", "Limpeza da Casa": "Limpadores e multiuso" };

  function refineSubcategory(product) {
    const raw = String(product && product.subcategory || "").trim();
    const rules = SUBCATEGORY_SPLITS[raw];
    if (rules) {
      const name = String(product && product.name || "");
      const hit = rules.find(([pattern]) => pattern.test(name));
      return hit ? hit[1] : (SUBCATEGORY_FALLBACKS[raw] || raw);
    }
    return SUBCATEGORY_ALIASES[raw] || raw;
  }

  function create({ state, $, esc, money, request, toast, productChoiceMarkup, productCarouselMarkup, productCarouselClassName }) {
    let homeExtraObserver = null;
    let homeExtraLoadQueue = Promise.resolve();
    let publicOffersPromise = null;
    let publicOffersLoaded = false;
    let publicOffersLoading = false;
    let publicOffersError = false;
    let publicOfferProducts = [];
    let publicOfferVisibleCount = 0;
    let homeBuilderCategoriesPromise = null;
    function extraTotalCents(data) {
      const selections = data && data.extraSelections instanceof Map ? data.extraSelections : new Map();
      return Array.from(selections.values()).reduce((total, item) =>
        total + Math.max(0, Number(item.price_cents || 0)) * Math.max(0, Math.trunc(Number(item.quantity || 0))), 0);
    }
  
    function displayedTotalCents(data) {
      return Math.max(0, Number(data && data.totalCents || 0)) + extraTotalCents(data);
    }
  
    function createProductSearchState() {
      return { query: "", products: [], nextOffset: null, hasMore: false, loading: false, pending: false, error: false, sequence: 0, timer: 0, lastOffset: 0 };
    }

    const homeExtrasSearchState = createProductSearchState();
    let productSearchBound = false;

    function normalizeProductSearchText(value) {
      return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").replace(/[^a-z0-9]+/g, " ").trim();
    }

    function productSearchStateFor(scope, data) {
      if (scope === "home-extras") return homeExtrasSearchState;
      const current = data || state.baskets.get(state.activeKey);
      if (!current) return null;
      if (!current.extraProductSearch) current.extraProductSearch = createProductSearchState();
      return current.extraProductSearch;
    }

    function productSearchRootFor(scope, data) {
      if (scope === "home-extras") return $("home-extra-product-search");
      if (scope === "basket-extras") {
        if (data && state.baskets.get(state.activeKey) !== data) return null;
        const content = $("detail-content");
        return content && content.querySelector('[data-product-search-root="basket-extras"]');
      }
      return null;
    }

    function productSearchStatus(search) {
      const normalized = normalizeProductSearchText(search.query);
      if (!normalized) return "";
      if (normalized.length < 2) return "Digite pelo menos 2 caracteres para buscar.";
      if (search.pending || search.loading) return search.products.length ? "Carregando mais produtos…" : "Buscando produtos…";
      if (search.error) return search.products.length ? "Não foi possível carregar mais produtos." : "Não foi possível concluir a busca.";
      if (!search.products.length) return "Nenhum produto encontrado. Confira o nome ou código.";
      return search.products.length + (search.hasMore ? " produtos carregados." : " produtos encontrados.");
    }

    function productSearchResultsMarkup(scope, search, data) {
      const products = Array.isArray(search.products) ? search.products : [];
      const list = products.length
        ? productCarouselMarkup(products, {
          className: "product-search-results-carousel",
          role: "list",
          ariaLabel: scope === "basket-extras"
            ? "Resultados dos produtos extras. Deslize horizontalmente para ver os produtos."
            : "Resultados da busca. Deslize horizontalmente para ver os produtos.",
          renderItem: (product) => scope === "basket-extras"
            ? extraProductMarkup(data, product)
            : homeExtraProductMarkup(product)
        })
        : "";
      const action = search.error
        ? '<button class="button button-outline product-search-more" type="button" data-product-search-retry="' + esc(scope) + '">Tentar novamente</button>'
        : search.hasMore && !search.loading
          ? '<button class="button button-outline product-search-more" type="button" data-product-search-more="' + esc(scope) + '">Ver mais produtos</button>'
          : "";
      return list + action;
    }

    function productSearchPanelMarkup(scope, label, placeholder, search, data) {
      const normalized = normalizeProductSearchText(search.query);
      const searching = normalized.length >= 2;
      return '<div class="product-search product-search-compact" data-product-search-root="' + esc(scope) + '">' +
        '<label class="product-search-label" for="basket-extra-product-search-input">' + esc(label) + '</label>' +
        '<div class="product-search-control">' +
        '<input id="basket-extra-product-search-input" data-product-search-input="' + esc(scope) + '" type="search" maxlength="100" autocomplete="off" enterkeyhint="search" placeholder="' + esc(placeholder) + '" value="' + esc(search.query) + '" aria-describedby="basket-extra-product-search-status">' +
        '<button class="product-search-clear" type="button" data-product-search-clear="' + esc(scope) + '" aria-label="Limpar busca" hidden>×</button></div>' +
        '<p id="basket-extra-product-search-status" class="product-search-status" data-product-search-status="' + esc(scope) + '" role="status" aria-live="polite">' + esc(productSearchStatus(search)) + '</p>' +
        '<div class="product-search-results" data-product-search-results="' + esc(scope) + '"' + (searching ? "" : " hidden") + '>' +
        productSearchResultsMarkup(scope, search, data) + "</div></div>";
    }

    function renderProductSearch(scope, data) {
      const search = productSearchStateFor(scope, data);
      const root = productSearchRootFor(scope, data);
      if (!search || !root) return;
      const normalized = normalizeProductSearchText(search.query);
      const searching = normalized.length >= 2;
      const input = root.querySelector("[data-product-search-input]");
      const clear = root.querySelector("[data-product-search-clear]");
      const status = root.querySelector("[data-product-search-status]");
      const results = root.querySelector("[data-product-search-results]");
      if (input && input.value !== search.query) input.value = search.query;
      if (clear) clear.hidden = !search.query;
      if (status) status.textContent = productSearchStatus(search);
      if (results) {
        results.hidden = !searching;
        results.setAttribute("aria-busy", String(search.pending || search.loading));
        results.innerHTML = productSearchResultsMarkup(scope, search, data);
        if (scope === "basket-extras") bindExtraProductControls(results);
        else bindHomeSearchProductCards(results);
      }
      if (scope === "home-extras") {
        const categories = $("home-extra-categories");
        if (categories) categories.hidden = searching;
      } else if (scope === "basket-extras") {
        const categories = root.querySelector("[data-extra-category-list]");
        if (categories) categories.hidden = searching;
      }
    }

    async function loadProductSearchPage(scope, data, offset, sequence) {
      const search = productSearchStateFor(scope, data);
      if (!search || search.sequence !== sequence || (scope === "basket-extras" && state.baskets.get(state.activeKey) !== data)) return;
      search.pending = false;
      search.loading = true;
      search.error = false;
      search.lastOffset = offset;
      renderProductSearch(scope, data);
      try {
        const params = { q: search.query, limit: scope === "home-extras" ? 6 : 12, offset };
        const result = await request("products", { params });
        if (search.sequence !== sequence || (scope === "basket-extras" && state.baskets.get(state.activeKey) !== data)) return;
        const fetched = Array.isArray(result.products) ? result.products : [];
        if (!(state.homeExtraProducts instanceof Map)) state.homeExtraProducts = new Map();
        fetched.forEach((product) => {
          const id = String(product.id || "");
          if (id) state.homeExtraProducts.set(id, product);
        });
        if (offset > 0) {
          const unique = new Map(search.products.map((product) => [String(product.id), product]));
          fetched.forEach((product) => unique.set(String(product.id), product));
          search.products = Array.from(unique.values());
        } else {
          search.products = fetched;
        }
        search.nextOffset = result.next_offset == null ? null : Number(result.next_offset);
        search.hasMore = result.next_offset != null;
      } catch (_) {
        if (search.sequence === sequence) search.error = true;
      } finally {
        if (search.sequence === sequence) {
          search.loading = false;
          search.pending = false;
          renderProductSearch(scope, data);
        }
      }
    }

    function setProductSearchQuery(scope, input) {
      const data = scope === "basket-extras" ? state.baskets.get(state.activeKey) : null;
      const search = productSearchStateFor(scope, data);
      if (!search) return;
      search.query = String(input.value || "").trim().slice(0, 100);
      search.sequence += 1;
      const sequence = search.sequence;
      if (search.timer) window.clearTimeout(search.timer);
      search.products = [];
      search.nextOffset = null;
      search.hasMore = false;
      search.loading = false;
      search.error = false;
      search.lastOffset = 0;
      search.pending = normalizeProductSearchText(search.query).length >= 2;
      renderProductSearch(scope, data);
      if (!search.pending) return;
      search.timer = window.setTimeout(() => loadProductSearchPage(scope, data, 0, sequence), 280);
    }

    function bindHomeSearchProductCards(container) {
      if (!container) return;
      container.querySelectorAll("[data-home-extra-adjust]").forEach((button) => {
        button.addEventListener("click", () => changeHomeExtraQuantity(button.dataset.homeExtraAdjust, Number(button.dataset.delta || 0)));
      });
      container.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => {
        image.src = "../img/logoantonia5.png";
      }, { once: true }));
    }

    function bindProductSearchEvents(container) {
      if (!container || container.dataset.productSearchBound === "true") return;
      container.dataset.productSearchBound = "true";
      container.addEventListener("input", (event) => {
        const input = event.target.closest("[data-product-search-input]");
        if (!input || !container.contains(input)) return;
        setProductSearchQuery(input.dataset.productSearchInput, input);
      });
      container.addEventListener("click", (event) => {
        const clear = event.target.closest("[data-product-search-clear]");
        if (clear && container.contains(clear)) {
          const scope = clear.dataset.productSearchClear;
          const root = productSearchRootFor(scope, scope === "basket-extras" ? state.baskets.get(state.activeKey) : null);
          const input = root && root.querySelector("[data-product-search-input]");
          if (input) {
            input.value = "";
            setProductSearchQuery(scope, input);
            input.focus({ preventScroll: true });
          }
          return;
        }
        const more = event.target.closest("[data-product-search-more]");
        const retry = event.target.closest("[data-product-search-retry]");
        const action = more || retry;
        if (!action || !container.contains(action)) return;
        const scope = action.dataset.productSearchMore || action.dataset.productSearchRetry;
        const data = scope === "basket-extras" ? state.baskets.get(state.activeKey) : null;
        const search = productSearchStateFor(scope, data);
        if (!search || search.loading) return;
        loadProductSearchPage(scope, data, retry ? search.lastOffset : (search.nextOffset || 0), search.sequence);
      });
    }

    function bindProductSearch() {
      if (productSearchBound) return;
      bindProductSearchEvents($("home-extra-product-search"));
      bindProductSearchEvents($("detail-content"));
      productSearchBound = true;
    }

    function extraCategoriesFor(data) {
      if (!Array.isArray(data.extraCategories)) {
        data.extraCategories = EXTRA_CATEGORIES.map((category) => ({
          key: category.key, label: category.label, expanded: false, loaded: false,
          loading: false, error: false, products: [], nextOffset: 0, hasMore: true
        }));
      }
      if (!(data.extraSelections instanceof Map)) data.extraSelections = new Map();
      return data.extraCategories;
    }
  
    function extraProductMarkup(data, product) {
      const id = String(product.id || "");
      const selected = data.extraSelections.get(id);
      const quantity = selected ? Number(selected.quantity || 0) : 0;
      const stock = Math.max(0, Number(product.stock_quantity || 0));
      return productChoiceMarkup(product, {
        role: "listitem",
        quantity,
        attributes: { "data-extra-product": id },
        quantityAttributes: { "data-extra-quantity": id },
        adjustAttributes: { "data-extra-adjust": id },
        decreaseDisabled: quantity <= 0,
        increaseDisabled: quantity >= stock
      });
    }
  
    function offerStatusText(data) {
      if (data.offersLoading) return "Carregando ofertas…";
      if (data.offersError) return "Não foi possível carregar as ofertas.";
      if (data.offersLoaded && !(data.offerProducts || []).length) return "Nenhum produto em oferta disponível no momento.";
      return "";
    }

    function offerCategoryMarkup(data) {
      const products = Array.isArray(data.offerProducts) ? data.offerProducts : [];
      const visibleCount = Math.max(OFFER_INITIAL_PAGE_SIZE, Math.trunc(Number(data.offerVisibleCount || OFFER_INITIAL_PAGE_SIZE)));
      const visible = products.slice(0, visibleCount);
      const expanded = data.offersExpanded === true;
      const status = offerStatusText(data);
      return '<section class="extra-category" data-extra-offers-card>' +
        '<button class="extra-category-toggle" type="button" data-offers-toggle aria-expanded="' + String(expanded) + '" aria-controls="extra-panel-offers">' +
        '<span>Ofertas</span><span class="variation-chevron" aria-hidden="true">' + (expanded ? "−" : "+") + '</span></button>' +
        '<div class="extra-category-panel" id="extra-panel-offers"' + (expanded ? "" : " hidden") + '>' +
        productCarouselMarkup(visible, {
          className: "extra-product-list",
          attributes: { "data-offers-list": null },
          role: "list",
          ariaLabel: "Produtos em oferta. Deslize horizontalmente para ver os produtos.",
          renderItem: (product) => extraProductMarkup(data, product)
        }) +
        '<p class="extra-product-status" data-offers-status role="status">' + esc(status) + '</p>' +
        '<button class="button button-outline extra-product-more" type="button" data-offers-more' + (products.length > visible.length ? "" : " hidden") + (data.offersLoading ? " disabled" : "") + '>Carregar mais ofertas</button>' +
        '<button class="button button-outline extra-product-more" type="button" data-offers-retry' + (data.offersError ? "" : " hidden") + '>Tentar novamente</button>' +
        '</div></section>';
    }

    function extraCategoriesMarkup(data) {
      const categories = extraCategoriesFor(data);
      const search = productSearchStateFor("basket-extras", data);
      // Com a vitrine nova de Produtos Extras (andares e seções), aqui fica só a busca.
      if (state.extraShelvesReady === true) {
        return '<section class="extras-section extras-search-only" aria-labelledby="extras-search-title"><h3 id="extras-search-title">Procurar outro produto</h3>' +
          productSearchPanelMarkup("basket-extras", "Digite o nome do produto", "Ex.: fralda, desodorante, pilha", search, data) + "</section>";
      }
      const activeSearch = normalizeProductSearchText(search.query).length >= 2;
      const searchPanel = productSearchPanelMarkup("basket-extras", "Buscar um produto extra", "Ex.: arroz, sabão ou óleo", search, data);
      const emptyMessage = data.extraCategoriesConfigured && !categories.length
        ? '<p class="extra-sections-empty">Nenhuma seção extra está ativa no momento.</p>'
        : "";
      return '<section class="extras-section" aria-labelledby="extras-title"><h3 id="extras-title">Produtos Extras</h3>' + searchPanel + emptyMessage + '<div class="extra-category-list" data-extra-category-list' + (activeSearch ? " hidden" : "") + '>' +
        offerCategoryMarkup(data) + categories.map((category) => {
          const panelId = "extra-panel-" + category.key;
          const status = category.loading
            ? category.products.length ? "Carregando mais produtos…" : "Carregando produtos…"
            : category.error ? "Não foi possível carregar. Tente novamente."
              : category.loaded && !category.products.length ? "Nenhum produto disponível nesta categoria."
                : "";
          const products = productCarouselMarkup(category.products, {
            className: "extra-product-list",
            attributes: { "data-extra-list": category.key },
            role: "list",
            ariaLabel: "Produtos de " + category.label + ". Deslize horizontalmente para ver os produtos.",
            renderItem: (product) => extraProductMarkup(data, product)
          });
          return '<section class="extra-category" data-extra-category-card="' + esc(category.key) + '">' +
            '<button class="extra-category-toggle" type="button" data-extra-category="' + esc(category.key) + '" aria-expanded="' + String(category.expanded) + '" aria-controls="' + esc(panelId) + '">' +
            '<span>' + esc(category.label) + '</span><span class="variation-chevron" aria-hidden="true">' + (category.expanded ? "−" : "+") + '</span></button>' +
            '<div class="extra-category-panel" id="' + esc(panelId) + '"' + (category.expanded ? "" : " hidden") + '>' +
            products +
            '<p class="extra-product-status" data-extra-status="' + esc(category.key) + '" role="status">' + esc(status) + '</p>' +
            '<button class="button button-outline extra-product-more" type="button" data-extra-retry="' + esc(category.key) + '"' + (category.error ? "" : " hidden") + (category.loading ? " disabled" : "") + '>Tentar novamente</button></div></section>';
        }).join("") + '</div></section>';
    }
  
  
    function bindExtraProductControls(container) {
      if (!container) return;
      container.querySelectorAll("[data-extra-list]").forEach((listElement) => {
        if (listElement.dataset.autoLoadBound === "true") return;
        listElement.dataset.autoLoadBound = "true";
        listElement.addEventListener("scroll", () => {
          if (listElement._extraLoadFrame) return;
          listElement._extraLoadFrame = window.requestAnimationFrame(() => {
            listElement._extraLoadFrame = 0;
            loadMoreExtraProducts(listElement);
          });
        }, { passive: true });
      });
      if (container.closest?.("[data-extra-controls-bound='true']")) return;
      container.dataset.extraControlsBound = "true";
      container.addEventListener("click", (event) => {
        const offersToggle = event.target?.closest?.("[data-offers-toggle]");
        if (offersToggle && container.contains(offersToggle)) {
          toggleOffers();
          return;
        }
        const offersMore = event.target?.closest?.("[data-offers-more]");
        if (offersMore && container.contains(offersMore) && !offersMore.disabled) {
          showMoreOffers();
          return;
        }
        const offersRetry = event.target?.closest?.("[data-offers-retry]");
        if (offersRetry && container.contains(offersRetry) && !offersRetry.disabled) {
          const data = state.baskets.get(state.activeKey);
          if (data) loadOffers(data);
          return;
        }
        const retryButton = event.target?.closest?.("[data-extra-retry]");
        if (retryButton && container.contains(retryButton) && !retryButton.disabled) {
          const categoryCard = retryButton.closest("[data-extra-category-card]");
          const listElement = categoryCard && categoryCard.querySelector("[data-extra-list]");
          const data = state.baskets.get(state.activeKey);
          const category = data && extraCategoriesFor(data).find((entry) => entry.key === String(retryButton.dataset.extraRetry));
          if (data && category && listElement) loadExtraCategory(data, category, listElement);
          return;
        }
        const button = event.target?.closest?.("[data-extra-adjust]");
        if (!button || !container.contains(button) || button.disabled) return;
        changeExtraQuantity(button.dataset.extraAdjust, Number(button.dataset.delta || 0));
      });
    }
    function toggleExtraCategory(categoryKey) {
      const data = state.baskets.get(state.activeKey);
      const category = data && extraCategoriesFor(data).find((entry) => entry.key === String(categoryKey));
      if (!data || !category) return;
      category.expanded = !category.expanded;
      const content = $("detail-content");
      const button = content.querySelector('[data-extra-category="' + category.key + '"]');
      const list = content.querySelector('[data-extra-list="' + category.key + '"]');
      const panel = list && list.parentElement;
      if (button) {
        button.setAttribute("aria-expanded", String(category.expanded));
        const icon = button.querySelector(".variation-chevron");
        if (icon) icon.textContent = category.expanded ? "−" : "+";
      }
      if (panel) panel.hidden = !category.expanded;
      if (category.expanded && (!category.loaded || category.error)) {
        loadExtraCategory(data, category, list);
      }
    }
  
    function updateOffersPanel(data) {
      const content = $("detail-content");
      if (!data || state.baskets.get(state.activeKey) !== data || !content) return;
      const card = content.querySelector("[data-extra-offers-card]");
      if (!card) return;
      const products = Array.isArray(data.offerProducts) ? data.offerProducts : [];
      const visibleCount = Math.max(OFFER_INITIAL_PAGE_SIZE, Math.trunc(Number(data.offerVisibleCount || OFFER_INITIAL_PAGE_SIZE)));
      const visible = products.slice(0, visibleCount);
      const list = card.querySelector("[data-offers-list]");
      const status = card.querySelector("[data-offers-status]");
      const more = card.querySelector("[data-offers-more]");
      const retry = card.querySelector("[data-offers-retry]");
      const button = card.querySelector("[data-offers-toggle]");
      const panel = card.querySelector("#extra-panel-offers");
      if (list) list.innerHTML = visible.map((product) => extraProductMarkup(data, product)).join("");
      if (status) status.textContent = offerStatusText(data);
      if (more) {
        more.hidden = products.length <= visible.length;
        more.disabled = data.offersLoading === true;
      }
      if (retry) retry.hidden = data.offersError !== true;
      if (button) button.setAttribute("aria-expanded", String(data.offersExpanded === true));
      if (panel) panel.hidden = data.offersExpanded !== true;
    }

    async function loadOffers(data) {
      if (!data || data.offersLoading || (data.offersLoaded && !data.offersError)) return;
      data.offersLoading = true;
      data.offersError = false;
      updateOffersPanel(data);
      try {
        const result = await request("offers");
        const products = Array.isArray(result.offers) ? result.offers : [];
        const unique = new Map();
        products.forEach((product) => {
          const id = String(product && (product.id || product.product_id) || "");
          if (!id || product.is_offer !== true || Number(product.stock_quantity || 0) <= 0 || product.price_available === false) return;
          unique.set(id, Object.assign({}, product, { id }));
        });
        data.offerProducts = Array.from(unique.values());
        data.offerVisibleCount = Math.min(OFFER_INITIAL_PAGE_SIZE, data.offerProducts.length);
        data.offersLoaded = true;
        data.offersError = false;
      } catch (_) {
        data.offersError = true;
        data.offersLoaded = false;
      } finally {
        data.offersLoading = false;
        updateOffersPanel(data);
      }
    }

    function toggleOffers() {
      const data = state.baskets.get(state.activeKey);
      if (!data) return;
      data.offersExpanded = data.offersExpanded !== true;
      updateOffersPanel(data);
      if (data.offersExpanded && (!data.offersLoaded || data.offersError)) loadOffers(data);
    }

    function showMoreOffers() {
      const data = state.baskets.get(state.activeKey);
      if (!data || data.offersLoading || !data.offersLoaded) return;
      data.offerVisibleCount = Math.min(
        data.offerProducts.length,
        Math.max(OFFER_INITIAL_PAGE_SIZE, Number(data.offerVisibleCount || OFFER_INITIAL_PAGE_SIZE)) + OFFER_MORE_PAGE_SIZE
      );
      updateOffersPanel(data);
    }

    function loadMoreExtraProducts(listElement) {
      if (!listElement || !listElement.isConnected || $("detail-sheet").hidden) return;
      const data = state.baskets.get(state.activeKey);
      const categoryKey = String(listElement.dataset.extraList || "");
      const category = data && extraCategoriesFor(data).find((entry) => entry.key === categoryKey);
      const panel = listElement.closest(".extra-category-panel");
      if (!category || !category.expanded || (panel && panel.hidden) || !category.loaded ||
          !category.hasMore || category.loading || category.error || listElement.clientWidth <= 0) return;
      const remaining = Math.max(0, listElement.scrollWidth - listElement.clientWidth - listElement.scrollLeft);
      const prefetchDistance = Math.max(320, Math.round(listElement.clientWidth * 0.35));
      if (remaining <= prefetchDistance) {
        loadExtraCategory(data, category, listElement);
      }
    }
  
    async function loadExtraCategory(data, category, listElement) {
      if (!category || category.loading || !category.hasMore) return;
      category.loading = true;
      category.error = false;

      const sameActiveBasket = () => {
        const activeData = state.baskets.get(state.activeKey);
        if (!activeData) return null;
        const sourceId = String(data.basket && data.basket.id || "");
        const activeId = String(activeData.basket && activeData.basket.id || "");
        if (sourceId ? sourceId !== activeId : activeData !== data) return null;
        const activeCategory = extraCategoriesFor(activeData).find((entry) => entry.key === String(category.key));
        return activeCategory ? { data: activeData, category: activeCategory } : null;
      };
      const activeAtStart = sameActiveBasket();
      if (activeAtStart && activeAtStart.category !== category) activeAtStart.category.loading = true;
      const currentElements = () => {
        const content = $("detail-content");
        if (!content) return {};
        const card = Array.from(content.querySelectorAll("[data-extra-category-card]"))
          .find((element) => String(element.dataset.extraCategoryCard || "") === String(category.key));
        return {
          card,
          list: card && card.querySelector("[data-extra-list]"),
          status: card && card.querySelector("[data-extra-status]"),
          retry: card && card.querySelector("[data-extra-retry]")
        };
      };

      const initial = currentElements();
      if (initial.status) initial.status.textContent = category.products.length ? "Carregando mais produtos…" : "Carregando produtos…";
      if (initial.retry) {
        initial.retry.disabled = true;
        initial.retry.textContent = "Tentando novamente…";
      }
      try {
        let fetched = [];
        let pages = 0;
        do {
          const pageSize = category.loaded ? BASKET_EXTRA_MORE_PAGE_SIZE : BASKET_EXTRA_INITIAL_PAGE_SIZE;
          const result = category.searchEnabled
            ? await request("basket_extra_products", { params: {
              basket_id: String(data.basket && data.basket.id || ""),
              theme_id: category.key,
              limit: pageSize,
              offset: category.nextOffset
            } })
            : await request("products", { params: {
              category: category.key,
              limit: pageSize,
              offset: category.nextOffset
            } });
          fetched = Array.isArray(result.products) ? result.products : [];
          category.nextOffset = result.next_offset == null ? category.nextOffset : Number(result.next_offset);
          category.hasMore = result.next_offset != null;
          pages += 1;
        } while (!fetched.length && category.hasMore && pages < 8);
        const mergeProducts = (current, incoming) => {
          const merged = new Map();
          for (const product of [...(current || []), ...(incoming || [])]) {
            const id = String(product && product.id || "");
            if (id) merged.set(id, product);
          }
          return Array.from(merged.values());
        };
        category.products = mergeProducts(category.products, fetched);
        category.loaded = true;

        const active = sameActiveBasket();
        if (active) {
          if (active.category !== category) {
            active.category.products = mergeProducts(active.category.products, category.products);
            active.category.nextOffset = category.nextOffset;
            active.category.hasMore = category.hasMore;
            active.category.loaded = category.loaded;
            active.category.error = false;
          }
          const elements = currentElements();
          if (elements.list && !$("detail-sheet").hidden) {
            const renderedIds = new Set(Array.from(elements.list.querySelectorAll("[data-extra-product]"))
              .map((card) => String(card.dataset.extraProduct || "")));
            const additions = active.category.products.filter((product) => {
              const id = String(product && product.id || "");
              if (!id || renderedIds.has(id)) return false;
              renderedIds.add(id);
              return true;
            });
            if (additions.length) {
              const firstAddedChild = elements.list.children.length;
              elements.list.insertAdjacentHTML("beforeend", additions
                .map((product) => extraProductMarkup(active.data, product)).join(""));
              Array.from(elements.list.children).slice(firstAddedChild).forEach((card) => {
                const image = card.querySelector("img");
                if (image) image.addEventListener("error", () => {
                  image.src = "../img/logoantonia5.png";
                }, { once: true });
              });
            }
            if (elements.status) elements.status.textContent = !active.category.products.length
              ? "Nenhum produto disponível nesta categoria."
              : "";
          }
        }
      } catch (_) {
        category.error = true;
        const active = sameActiveBasket();
        if (active) {
          if (active.category !== category) active.category.error = true;
          const elements = currentElements();
          if (elements.status && !$("detail-sheet").hidden) {
            elements.status.textContent = "Não foi possível carregar. Tente novamente.";
          }
        }
      } finally {
        category.loading = false;
        const active = sameActiveBasket();
        if (active) active.category.loading = false;
        const elements = currentElements();
        const currentCategory = active ? active.category : category;
        if (elements.retry) {
          elements.retry.hidden = currentCategory.error !== true;
          elements.retry.disabled = false;
          elements.retry.textContent = "Tentar novamente";
        }
      }
    }

    function registerFetchedProducts(fetched) {
      fetched.forEach((product) => {
        const id = String(product.id || "");
        if (!id) return;
        state.homeExtraProducts.set(id, product);
        const active = state.baskets.get(state.activeKey);
        const existing = active && active.extraSelections instanceof Map ? active.extraSelections.get(id) : null;
        if (existing && !state.homeExtraSelections.has(id)) {
          if (!(active.homeExtraProductIds instanceof Set)) active.homeExtraProductIds = new Set();
          active.homeExtraProductIds.add(id);
          setHomeExtraQuantity(product, Number(existing.quantity || 0), active);
        } else {
          updateHomeExtraCard(id);
        }
      });
    }

    function subcategoryOf(product) {
      return refineSubcategory(product) || OTHER_SUBCATEGORY;
    }

    // Traz a categoria inteira em páginas grandes; depois disso o filtro por subcategoria é local.
    function loadWholeCategory(category) {
      if (!category) return Promise.resolve(false);
      if (category.fullLoaded) return Promise.resolve(true);
      if (category.wholePromise) return category.wholePromise;
      category.loading = true;
      category.error = false;
      renderHomeExtras();
      const load = async () => {
        try {
          const all = [];
          let offset = 0;
          for (let page = 0; page < 20; page += 1) {
            const result = await request("products", { params: { category: category.key, limit: HOME_EXTRA_WHOLE_PAGE_SIZE, offset } });
            const rows = Array.isArray(result.products) ? result.products : [];
            rows.forEach((product) => all.push(product));
            if (result.next_offset == null || !rows.length) break;
            offset = Number(result.next_offset);
          }
          category.products = all;
          category.loaded = true;
          category.hasMore = false;
          category.fullLoaded = true;
          category.visible = HOME_EXTRA_SHOWN_STEP;
          registerFetchedProducts(all);
        } catch (_) {
          category.error = true;
        } finally {
          category.loading = false;
          category.wholePromise = null;
          renderHomeExtras();
        }
        return category.fullLoaded === true;
      };
      const pending = homeExtraLoadQueue.then(load, load);
      category.wholePromise = pending;
      homeExtraLoadQueue = pending.catch(() => {});
      return pending;
    }

    function visibleProductsOf(category) {
      if (!category.fullLoaded) return category.products;
      const wanted = category.subFilter;
      return wanted ? category.products.filter((product) => subcategoryOf(product) === wanted) : category.products;
    }

    function activeCategoryKey() {
      const hash = String(window.location.hash || "").replace(/^#/, "");
      return hash.indexOf("categoria/") === 0 ? decodeURIComponent(hash.slice("categoria/".length)) : "";
    }

    // Faixa de subcategorias da categoria aberta (Higiene e beleza → Shampoo, Desodorantes…).
    function renderBuilderSubnav() {
      const host = $("home-extra-subcategory-tabs");
      if (!host) return;
      const key = activeCategoryKey();
      const category = key ? homeCategoriesFor().find((entry) => entry.key === key) : null;
      if (!category) { host.hidden = true; host.innerHTML = ""; return; }
      host.hidden = false;
      if (category.error) { host.innerHTML = '<span class="home-extra-subcategory-status" role="status">Não foi possível carregar as seções.</span>'; return; }
      if (!category.fullLoaded) { host.innerHTML = '<span class="home-extra-subcategory-status" role="status">Carregando seções…</span>'; return; }
      const counts = new Map();
      category.products.forEach((product) => counts.set(subcategoryOf(product), (counts.get(subcategoryOf(product)) || 0) + 1));
      const subs = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"));
      const chip = (label, count, value) => '<button type="button" class="home-extra-subcategory-tab' + ((category.subFilter || "") === value ? " is-active" : "") +
        '" data-home-extra-sub="' + esc(value) + '" aria-pressed="' + String((category.subFilter || "") === value) + '">' + esc(label) +
        ' <small>' + count + '</small></button>';
      host.innerHTML = '<span class="home-extra-subcategory-label">' + esc(category.label) + ':</span>' +
        chip("Todas", category.products.length, "") + subs.map(([name, count]) => chip(name, count, name)).join("");
      const activeChip = host.querySelector(".is-active");
      if (activeChip && typeof activeChip.scrollIntoView === "function" && host.scrollWidth > host.clientWidth) {
        host.scrollLeft = Math.max(0, activeChip.offsetLeft - 40);
      }
    }

    function chooseSubcategory(value) {
      const category = homeCategoriesFor().find((entry) => entry.key === activeCategoryKey());
      if (!category || !category.fullLoaded) return;
      category.subFilter = value || null;
      category.visible = HOME_EXTRA_SHOWN_STEP;
      renderHomeExtras();
      const section = document.querySelector('[data-home-extra-section="' + category.key.replace(/["\\]/g, "") + '"]');
      if (section && typeof section.scrollIntoView === "function") section.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function freshHomeCategory(category) {
      return { key: category.key, label: category.label, products: [], loaded: false, loading: false, error: false, nextOffset: 0, hasMore: true };
    }

    function homeCategoriesFor() {
      if (!Array.isArray(state.homeExtraCategories)) state.homeExtraCategories = [EXTRA_CATEGORIES[0], ...BUILDER_CATEGORY_DEFAULTS].map(freshHomeCategory);
      if (!state.homeExtraCategories.some((category) => category.key === "mais_vendidos")) state.homeExtraCategories.unshift(freshHomeCategory(EXTRA_CATEGORIES[0]));
      if (!(state.homeExtraSelections instanceof Map)) state.homeExtraSelections = new Map();
      if (!(state.homeExtraProducts instanceof Map)) state.homeExtraProducts = new Map();
      return state.homeExtraCategories;
    }

    function applyBuilderCategories(rows) {
      const current = new Map(homeCategoriesFor().map((category) => [String(category.key), category]));
      const allowed = new Map(BUILDER_CATEGORY_DEFAULTS.map((category) => [category.key, category]));
      const popular = current.get("mais_vendidos") || freshHomeCategory(EXTRA_CATEGORIES[0]);
      const configured = rows.map((row) => {
        const key = String(row && (row.category_key || row.key) || "").trim(), fallback = allowed.get(key);
        if (!fallback) return null;
        const category = current.get(key) || freshHomeCategory(fallback);
        category.key = key; category.label = String(row.label || fallback.label).trim().slice(0, 80) || fallback.label;
        return category;
      }).filter(Boolean);
      state.homeExtraCategories = [popular, ...configured];
      return state.homeExtraCategories;
    }

    function loadBuilderCategories() {
      if (!homeBuilderCategoriesPromise) {
        homeBuilderCategoriesPromise = request("builder_categories").then((result) => {
          if (!Array.isArray(result.categories)) throw new Error("invalid categories");
          return applyBuilderCategories(result.categories);
        }).catch(() => applyBuilderCategories(BUILDER_CATEGORY_DEFAULTS.map((category) => ({ category_key: category.key, label: category.label }))));
      }
      return homeBuilderCategoriesPromise;
    }

    function homeProductSelection(product, quantity) {
      return {
        id: String(product.id),
        name: product.name || "Produto",
        image_url: product.image_url || "",
        price_cents: Number(product.price_cents || 0),
        stock_quantity: Number(product.stock_quantity || 0),
        quantity: Number(quantity || 0)
      };
    }

    function homeExtraProductMarkup(product) {
      const id = String(product.id || "");
      const selection = state.homeExtraSelections.get(id);
      const quantity = Number(selection && selection.quantity || 0);
      const stock = Math.max(0, Number(product.stock_quantity || 0));
      return productChoiceMarkup(product, {
        tag: "article",
        role: "listitem",
        quantity,
        attributes: { "data-home-extra-product": id },
        quantityAttributes: { "data-home-extra-quantity": id },
        adjustAttributes: { "data-home-extra-adjust": id },
        decreaseDisabled: quantity <= 0,
        increaseDisabled: quantity >= stock
      });
    }

    function publicOffersStatusText() {
      if (publicOffersLoading) return "Carregando ofertas de hoje…";
      if (publicOffersError) return "Não foi possível carregar as ofertas. Tente novamente.";
      if (!publicOfferProducts.length) return "Nenhum produto em oferta disponível no momento.";
      return publicOfferProducts.length + (publicOfferProducts.length === 1 ? " produto em oferta hoje." : " produtos em oferta hoje.");
    }

    function renderPublicOffers() {
      const host = $("public-offers-products");
      const status = $("public-offers-status");
      const retry = $("public-offers-retry");
      if (!host || !status) return;
      status.textContent = publicOffersStatusText();
      status.dataset.error = String(publicOffersError);
      if (retry) {
        retry.hidden = !publicOffersError;
        retry.disabled = publicOffersLoading;
      }
      const visibleProducts = publicOfferProducts.slice(0, publicOfferVisibleCount);
      host.className = productCarouselClassName(visibleProducts.length, "public-offers-grid");
      host.innerHTML = visibleProducts.map(homeExtraProductMarkup).join("");
      const more = $("public-offers-more");
      if (more) {
        more.hidden = publicOfferProducts.length <= visibleProducts.length;
        more.disabled = publicOffersLoading;
      }
      host.querySelectorAll("[data-home-extra-adjust]").forEach((button) => {
        button.addEventListener("click", () => changeHomeExtraQuantity(button.dataset.homeExtraAdjust, Number(button.dataset.delta || 0)));
      });
      host.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => {
        image.src = "../img/logoantonia5.png";
      }, { once: true }));
    }

    function showMorePublicOffers() {
      publicOfferVisibleCount = Math.min(publicOfferProducts.length, publicOfferVisibleCount + 6);
      renderPublicOffers();
    }

    async function loadPublicOffers(force = false) {
      if (publicOffersLoading && publicOffersPromise) return publicOffersPromise;
      if (publicOffersLoaded && !publicOffersError && !force) return publicOfferProducts;
      publicOffersLoading = true;
      publicOffersError = false;
      if (force) publicOfferVisibleCount = Math.min(6, publicOfferProducts.length);
      homeCategoriesFor();
      renderPublicOffers();
      publicOffersPromise = (async () => {
        try {
          const result = await request("offers");
          const unique = new Map();
          (Array.isArray(result.offers) ? result.offers : []).forEach((product) => {
            const id = String(product && (product.id || product.product_id) || "");
            if (!id || product.is_offer !== true || Number(product.stock_quantity || 0) <= 0 || product.price_available === false) return;
            unique.set(id, Object.assign({}, product, { id }));
          });
          publicOfferProducts = Array.from(unique.values());
          publicOfferVisibleCount = Math.min(6, publicOfferProducts.length);
          publicOfferProducts.forEach((product) => state.homeExtraProducts.set(String(product.id), product));
          publicOffersLoaded = true;
          publicOffersError = false;
          return publicOfferProducts;
        } catch (_) {
          publicOffersError = true;
          publicOffersLoaded = false;
          publicOfferProducts = [];
          publicOfferVisibleCount = 0;
          return [];
        } finally {
          publicOffersLoading = false;
          renderPublicOffers();
        }
      })();
      return publicOffersPromise;
    }

    function initPublicOffers() {
      const host = $("public-offers-products");
      const retry = $("public-offers-retry");
      const more = $("public-offers-more");
      if (!host) return;
      homeCategoriesFor();
      if (retry && retry.dataset.bound !== "true") {
        retry.dataset.bound = "true";
        retry.addEventListener("click", () => { loadPublicOffers(true); });
      }
      if (more && more.dataset.bound !== "true") {
        more.dataset.bound = "true";
        more.addEventListener("click", showMorePublicOffers);
      }
      renderPublicOffers();
      loadPublicOffers();
    }

    function homeExtraCategoryMarkup(category) {
      const panelId = "home-extra-" + category.key, popular = category.key === "mais_vendidos";
      const href = popular ? "#mais-vendidos" : "#categoria/" + encodeURIComponent(category.key);
      const navAttrs = popular ? ' data-experiment-nav="popular"' : ' data-experiment-nav="category" data-category-key="' + esc(category.key) + '"';
      const status = category.loading ? (category.products.length ? "Carregando mais produtos…" : "Carregando produtos…")
        : category.error ? "Não foi possível carregar os produtos." : category.loaded && !visibleProductsOf(category).length ? "Nenhum produto disponível nesta categoria." : "";
      const placeholders = !category.loaded && !category.error
        ? Array.from({ length: HOME_EXTRA_INITIAL_PAGE_SIZE }, () => null)
        : [];
      const filtered = visibleProductsOf(category);
      const shownCount = category.fullLoaded ? Math.min(filtered.length, category.visible || HOME_EXTRA_SHOWN_STEP) : filtered.length;
      const shown = category.fullLoaded ? filtered.slice(0, shownCount) : filtered;
      const carouselItems = shown.length ? shown : placeholders;
      const carouselHint = carouselItems.length > 1 ? ". Deslize horizontalmente para ver os produtos." : "";
      const productsMarkup = productCarouselMarkup(carouselItems, {
        className: "home-extra-product-carousel",
        attributes: { "data-home-extra-grid": category.key },
        role: "list",
        ariaLabel: "Produtos de " + category.label + carouselHint,
        renderItem: (product) => product
          ? homeExtraProductMarkup(product)
          : '<div class="home-extra-skeleton" aria-hidden="true"><span></span><i></i><small></small><em></em></div>'
      });
      const wholeMore = category.fullLoaded && filtered.length > shownCount
        ? '<button class="button button-outline home-extra-more" type="button" data-home-extra-showmore="' + esc(category.key) + '">Ver mais produtos (' + (filtered.length - shownCount) + ' restantes)</button>' : "";
      const loadMore = category.fullLoaded ? wholeMore : category.error
        ? '<button class="button button-outline home-extra-more" type="button" data-home-extra-retry="' + esc(category.key) + '">Tentar novamente</button>'
        : category.loaded && category.hasMore
          ? '<button class="button button-outline home-extra-more" type="button" data-home-extra-more="' + esc(category.key) + '"' + (category.loading ? " disabled" : "") + '>' + (category.loading ? "Carregando produtos…" : category.products.length ? "Ver mais produtos" : "Carregar produtos") + '</button>' : "";
      return '<section class="home-extra-category" data-home-extra-section="' + esc(category.key) + '" aria-labelledby="' + esc(panelId) + '-title">' +
        '<div class="home-extra-category-heading"><h3 id="' + esc(panelId) + '-title"><a class="home-extra-category-link" href="' + href + '"' + navAttrs + '>' + esc(category.label) + '</a>' +
        (category.fullLoaded ? ' <small class="home-extra-category-count">' + filtered.length + (filtered.length === 1 ? " produto" : " produtos") + (category.subFilter ? " em " + esc(category.subFilter) : "") + '</small>' : '') + '</h3></div>' +
        productsMarkup +
        (status ? '<p class="home-extra-status" role="status">' + esc(status) + '</p>' : '') + loadMore + '</section>';
    }

    function renderBuilderTabs(categories) {
      const host = $("home-extra-category-tabs"); if (!host) return;
      const hash = String(window.location.hash || "").replace(/^#/, "");
      const tabs = [
        { nav: "popular", label: "Mais vendidos", href: "#mais-vendidos", active: hash === "" || hash === "monte-sua-cesta" || hash === "mais-vendidos" },
        { nav: "offers", label: "Ofertas", href: "#ofertas", active: hash === "ofertas" },
        ...categories.map((category) => ({ nav: "category", key: category.key, label: category.label, href: "#categoria/" + encodeURIComponent(category.key), active: hash === "categoria/" + category.key }))
      ];
      host.innerHTML = tabs.map((tab) => '<a class="home-extra-category-tab' + (tab.active ? " is-active" : "") + '" href="' + esc(tab.href) +
        '" data-experiment-nav="' + tab.nav + '"' + (tab.key ? ' data-category-key="' + esc(tab.key) + '"' : "") +
        (tab.active ? ' aria-current="page"' : "") + '>' + esc(tab.label) + '</a>').join("");
    }

    function homeFocusSnapshot(host) {
      const active = document.activeElement;
      if (!active || !host.contains(active)) return null;
      if (active.matches("[data-home-extra-adjust]")) {
        return { kind: "adjust", key: active.closest("[data-home-extra-section]")?.dataset.homeExtraSection || "", id: active.dataset.homeExtraAdjust, delta: active.dataset.delta };
      }
      if (active.matches("[data-home-extra-more]")) return { kind: "more", key: active.dataset.homeExtraMore };
      if (active.matches("[data-home-extra-retry]")) return { kind: "retry", key: active.dataset.homeExtraRetry };
      return null;
    }

    function restoreHomeFocus(host, focus) {
      if (!focus) return;
      const section = Array.from(host.querySelectorAll("[data-home-extra-section]"))
        .find((entry) => entry.dataset.homeExtraSection === focus.key);
      if (!section) return;
      const controls = Array.from(section.querySelectorAll("[data-home-extra-adjust]"));
      let target = focus.kind === "more"
        ? section.querySelector("[data-home-extra-more]")
        : focus.kind === "retry"
          ? section.querySelector("[data-home-extra-retry]")
          : controls.find((button) => button.dataset.homeExtraAdjust === focus.id && button.dataset.delta === focus.delta);
      if (!target || target.disabled) {
        if (focus.kind === "adjust") {
          target = controls.find((button) => button.dataset.homeExtraAdjust === focus.id && !button.disabled) ||
            controls.find((button) => !button.disabled);
        }
        if (!target || target.disabled) target = controls.find((button) => !button.disabled);
        if (!target) target = section.querySelector(".home-extra-category-heading h3");
      }
      if (target) target.focus({ preventScroll: true });
    }

    function renderHomeExtras() {
      const all = homeCategoriesFor(), popular = all.filter((category) => category.key === "mais_vendidos"), categories = all.filter((category) => category.key !== "mais_vendidos");
      if (homeExtraObserver) homeExtraObserver.disconnect();
      [{ node: $("home-extra-popular"), items: popular }, { node: $("home-extra-categories"), items: categories }].forEach(({ node, items }) => {
        if (!node) return;
        const focus = homeFocusSnapshot(node);
        node.innerHTML = items.length ? items.map(homeExtraCategoryMarkup).join("") : '<p class="home-extra-empty">Nenhuma categoria está ativa no momento.</p>';
        node.querySelectorAll("[data-home-extra-adjust]").forEach((button) => button.addEventListener("click", () => changeHomeExtraQuantity(button.dataset.homeExtraAdjust, Number(button.dataset.delta || 0))));
        node.querySelectorAll("[data-home-extra-more]").forEach((button) => button.addEventListener("click", () => {
          const category = all.find((entry) => entry.key === button.dataset.homeExtraMore); if (category) loadHomeExtraCategory(category);
        }));
        node.querySelectorAll("[data-home-extra-showmore]").forEach((button) => button.addEventListener("click", () => {
          const category = all.find((entry) => entry.key === button.dataset.homeExtraShowmore);
          if (category) { category.visible = (category.visible || HOME_EXTRA_SHOWN_STEP) + HOME_EXTRA_SHOWN_STEP; renderHomeExtras(); }
        }));
        node.querySelectorAll("[data-home-extra-retry]").forEach((button) => button.addEventListener("click", () => {
          const category = all.find((entry) => entry.key === button.dataset.homeExtraRetry); if (category) loadHomeExtraCategory(category);
        }));
        node.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
        restoreHomeFocus(node, focus);
      });
      renderBuilderTabs(categories);
      renderBuilderSubnav();
      renderHomeExtraSummary();
      if (homeExtraObserver) document.querySelectorAll("#home-extra-popular [data-home-extra-section], #home-extra-categories [data-home-extra-section]").forEach((section) => {
        const category = all.find((entry) => entry.key === section.dataset.homeExtraSection);
        if (category && !category.loaded && !category.loading && !category.error) homeExtraObserver.observe(section);
      });
    }

    function renderHomeExtraSummary() {
      const summary = $("home-extra-summary");
      if (!summary) return;
      const selections = state.homeExtraSelections instanceof Map ? Array.from(state.homeExtraSelections.values()) : [];
      const quantity = selections.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.quantity || 0))), 0);
      const subtotal = selections.reduce((sum, item) =>
        sum + Math.max(0, Number(item.price_cents || 0)) * Math.max(0, Math.trunc(Number(item.quantity || 0))), 0);
      summary.hidden = quantity === 0;
      document.body.classList.toggle("has-home-extra-selection", quantity > 0);
      const count = $("home-extra-summary-count");
      const total = $("home-extra-summary-total");
      const hint = $("home-extra-summary-hint");
      if (count) count.textContent = quantity + (quantity === 1 ? " produto" : " produtos");
      if (total) total.textContent = money(subtotal);
      if (hint) {
        hint.textContent = subtotal < 7500 ? "Faltam " + money(7500 - subtotal) + " para o pedido mínimo." : "";
        hint.hidden = subtotal >= 7500;
      }
    }

    function updateHomeExtraCard(productId) {
      const id = String(productId);
      const selection = state.homeExtraSelections.get(id);
      const quantity = Number(selection && selection.quantity || 0);
      const hosts = ["home-extra-popular", "home-extra-categories", "home-extra-product-search-results", "public-offers-products"]
        .map((hostId) => $(hostId)).filter(Boolean);
      hosts.forEach((host) => host.querySelectorAll("[data-home-extra-product]").forEach((card) => {
        if (card.dataset.homeExtraProduct !== id) return;
        const active = document.activeElement;
        const focusedDelta = active && card.contains(active) && active.matches("[data-home-extra-adjust]")
          ? active.dataset.delta
          : "";
        const product = state.homeExtraProducts.get(id);
        const stock = Math.max(0, Number(product && product.stock_quantity || selection && selection.stock_quantity || 0));
        const output = card.querySelector("[data-home-extra-quantity]");
        const minus = card.querySelector('[data-home-extra-adjust][data-delta="-1"]');
        const plus = card.querySelector('[data-home-extra-adjust][data-delta="1"]');
        if (output) output.textContent = String(quantity);
        const selectedLabel = card.querySelector(".product-choice-selected-label");
        if (selectedLabel) {
          selectedLabel.textContent = "Na cesta: " + quantity;
          selectedLabel.hidden = quantity <= 0;
        }
        card.classList.toggle("is-selected", quantity > 0);
        if (minus) minus.disabled = quantity <= 0;
        if (plus) plus.disabled = quantity >= stock;
        if (focusedDelta) {
          let target = focusedDelta === "1" ? plus : minus;
          if (target && target.disabled) target = focusedDelta === "1" ? minus : plus;
          if (target && !target.disabled) target.focus({ preventScroll: true });
        }
      }));
    }

    function syncHomeExtraSelection(productId) {
      renderHomeExtraSummary();
      updateHomeExtraCard(productId);
    }

    function homeSelectionReviewMarkup(data) {
      const selections = data && data.extraSelections instanceof Map ? data.extraSelections : new Map();
      const ids = data && data.homeExtraProductIds instanceof Set ? Array.from(data.homeExtraProductIds) : [];
      const items = ids.map((id) => {
        const selected = selections.get(id);
        if (!selected || Number(selected.quantity || 0) <= 0) return null;
        return { id, product: state.homeExtraProducts.get(id) || selected, selected };
      }).filter(Boolean);
      if (!items.length) return "";
      return '<section class="home-extra-review" aria-labelledby="home-extra-review-title"><h3 id="home-extra-review-title">Extras escolhidos</h3>' +
        items.map(({ id, product, selected }) => {
          const name = product.name || selected.name || "Produto";
          const quantity = Number(selected.quantity || 0);
          const price = Number(selected.price_cents || product.price_cents || 0);
          const stock = Math.max(0, Number(product.stock_quantity || selected.stock_quantity || 0));
          return '<article class="home-extra-review-item" data-home-extra-review-item="' + esc(id) + '">' +
            '<div class="home-extra-review-copy"><strong>' + esc(name) + '</strong><span>' + esc(money(price * quantity)) + '</span></div>' +
            '<div class="quantity-stepper"><button class="quantity-button" type="button" data-home-review-adjust="' + esc(id) + '" data-delta="-1" aria-label="Diminuir ' + esc(name) + '"' + (quantity <= 0 ? " disabled" : "") + '>−</button>' +
            '<output class="quantity-value" data-home-review-quantity="' + esc(id) + '" aria-live="polite">' + quantity + '</output>' +
            '<button class="quantity-button" type="button" data-home-review-adjust="' + esc(id) + '" data-delta="1" aria-label="Adicionar ' + esc(name) + '"' + (quantity >= stock ? " disabled" : "") + '>+</button></div></article>';
        }).join("") + '</section>';
    }

    function isActiveVisibleBasket(data) {
      return !!data && state.baskets.get(state.activeKey) === data && !$("detail-sheet").hidden;
    }

    function updateBasketExtraCards(productId, quantity, stockQuantity) {
      const content = $("detail-content");
      if (!content) return;
      const id = String(productId);
      const stock = Math.max(0, Number(stockQuantity || 0));
      content.querySelectorAll("[data-extra-product]").forEach((card) => {
        if (card.dataset.extraProduct !== id) return;
        const active = document.activeElement;
        const focusedDelta = active && card.contains(active) && active.matches("[data-extra-adjust]")
          ? active.dataset.delta
          : "";
        const output = card.querySelector('[data-extra-quantity="' + id + '"]');
        const minus = card.querySelector('[data-extra-adjust][data-delta="-1"]');
        const plus = card.querySelector('[data-extra-adjust][data-delta="1"]');
        if (output) output.textContent = String(quantity);
        const selectedLabel = card.querySelector(".product-choice-selected-label");
        if (selectedLabel) {
          selectedLabel.textContent = "Na cesta: " + quantity;
          selectedLabel.hidden = Number(quantity) <= 0;
        }
        card.classList.toggle("is-selected", Number(quantity) > 0);
        if (minus) minus.disabled = quantity <= 0;
        if (plus) plus.disabled = quantity >= stock;
        if (focusedDelta) {
          let target = focusedDelta === "1" ? plus : minus;
          if (target && target.disabled) target = focusedDelta === "1" ? minus : plus;
          if (target && !target.disabled) target.focus({ preventScroll: true });
        }
      });
    }

    function refreshHomeSelectionReview(data) {
      const content = $("detail-content");
      const mount = content && content.querySelector("[data-home-extra-review-mount]");
      if (!mount || !isActiveVisibleBasket(data)) return;
      const active = document.activeElement;
      const focused = mount.contains(active) && active.matches("[data-home-review-adjust]")
        ? { id: active.dataset.homeReviewAdjust, delta: active.dataset.delta }
        : null;
      mount.innerHTML = homeSelectionReviewMarkup(data);
      bindHomeSelectionControls(mount, data);
      if (focused) {
        const controls = Array.from(mount.querySelectorAll("[data-home-review-adjust]"));
        let target = controls.find((button) => button.dataset.homeReviewAdjust === focused.id && button.dataset.delta === focused.delta);
        if (!target || target.disabled) target = controls.find((button) => !button.disabled);
        if (target) target.focus({ preventScroll: true });
        else {
          const nextCategory = content.querySelector("[data-extra-category]");
          if (nextCategory) nextCategory.focus({ preventScroll: true });
        }
      }
    }

    function bindHomeSelectionControls(container, data) {
      if (!container) return;
      container.querySelectorAll("[data-home-review-adjust]").forEach((button) => {
        button.addEventListener("click", () => changeBasketHomeQuantity(data, button.dataset.homeReviewAdjust, Number(button.dataset.delta || 0)));
      });
    }

    function changeBasketHomeQuantity(data, productId, delta) {
      const id = String(productId || "");
      if (!data || !id || !delta || !(data.extraSelections instanceof Map)) return;
      const current = data.extraSelections.get(id);
      const product = state.homeExtraProducts.get(id) || current;
      if (!product) return;
      const currentQuantity = Number(current && current.quantity || 0);
      const stock = Math.max(0, Number(product.stock_quantity || current && current.stock_quantity || 0));
      const quantity = Math.max(0, Math.min(stock, currentQuantity + (Number(delta) > 0 ? 1 : -1)));
      if (quantity === currentQuantity) return;
      if (quantity === 0) data.extraSelections.delete(id);
      else data.extraSelections.set(id, homeProductSelection(product, quantity));
      if (state.homeExtraProducts.has(id)) syncHomeSelectionFromBasket(product, quantity, data);
      else {
        if (isActiveVisibleBasket(data)) $("detail-total").textContent = money(displayedTotalCents(data));
        refreshHomeSelectionReview(data);
      }
    }

    function setHomeExtraQuantity(product, quantity, data) {
      const id = String(product && product.id || "");
      if (!id) return;
      const selection = homeProductSelection(product, quantity);
      if (quantity > 0) state.homeExtraSelections.set(id, selection);
      else state.homeExtraSelections.delete(id);
      if (data) {
        if (!(data.extraSelections instanceof Map)) data.extraSelections = new Map();
        if (quantity > 0) data.extraSelections.set(id, selection);
        else data.extraSelections.delete(id);
        if (!(data.homeExtraProductIds instanceof Set)) data.homeExtraProductIds = new Set();
        data.homeExtraProductIds.add(id);
        if (isActiveVisibleBasket(data)) $("detail-total").textContent = money(displayedTotalCents(data));
        refreshHomeSelectionReview(data);
      }
      updateHomeExtraCard(id);
      updateBasketExtraCards(id, quantity, product.stock_quantity);
      renderHomeExtraSummary();
      if (typeof state.updateSidebarCheckoutCount === "function") state.updateSidebarCheckoutCount();
    }

    function syncHomeSelectionFromBasket(product, quantity, data) {
      if (!product || !state.homeExtraProducts.has(String(product.id))) return;
      setHomeExtraQuantity(product, quantity, data);
    }

    function changeHomeExtraQuantity(productId, delta) {
      const id = String(productId || "");
      const product = state.homeExtraProducts.get(id);
      if (!product || !delta) return;
      const current = state.homeExtraSelections.get(id);
      const currentQuantity = Number(current && current.quantity || 0);
      const stock = Math.max(0, Number(product.stock_quantity || 0));
      const quantity = Math.max(0, Math.min(stock, currentQuantity + (Number(delta) > 0 ? 1 : -1)));
      if (quantity === currentQuantity) return;
      setHomeExtraQuantity(product, quantity, state.baskets.get(state.activeKey));
    }

    function loadHomeExtraCategory(category) {
      if (!category) return Promise.resolve(false);
      if (category.loading && category.loadPromise) return category.loadPromise;
      if (category.loading || !category.hasMore) return Promise.resolve(category.loaded);
      category.loading = true;
      category.error = false;
      renderHomeExtras();
      const load = async () => {
        try {
          if (category.fullLoaded) return;
          const result = await request("products", { params: {
            category: category.key, limit: category.loaded ? HOME_EXTRA_MORE_PAGE_SIZE : HOME_EXTRA_INITIAL_PAGE_SIZE, offset: category.nextOffset
          } });
          const fetched = Array.isArray(result.products) ? result.products : [];
          category.nextOffset = result.next_offset == null ? category.nextOffset : Number(result.next_offset);
          category.hasMore = result.next_offset != null;
          category.products = category.products.concat(fetched);
          category.loaded = true;
          registerFetchedProducts(fetched);
        } catch (_) {
          category.error = true;
        } finally {
          category.loading = false;
          renderHomeExtras();
        }
      };
      const pending = homeExtraLoadQueue.then(load, load);
      category.loadPromise = pending;
      homeExtraLoadQueue = pending.catch(() => {});
      return pending;
    }

    function clearHomeExtraSelections() {
      homeCategoriesFor();
      const selectedIds = new Set(Array.from(state.homeExtraSelections.keys()).map(String));
      state.homeExtraSelections.clear();
      selectedIds.forEach((id) => updateHomeExtraCard(id));
      state.baskets.forEach((data) => {
        if (!(data.homeExtraProductIds instanceof Set) || !(data.extraSelections instanceof Map)) return;
        selectedIds.forEach((id) => {
          if (!data.homeExtraProductIds.has(id)) return;
          data.extraSelections.delete(id);
          data.homeExtraProductIds.delete(id);
        });
        refreshHomeSelectionReview(data);
        if (isActiveVisibleBasket(data)) $("detail-total").textContent = money(displayedTotalCents(data));
      });
      renderHomeExtras();
      if (typeof state.updateSidebarCheckoutCount === "function") state.updateSidebarCheckoutCount();
    }

    function ensureHomeCategory(key) {
      const category = homeCategoriesFor().find((entry) => String(entry.key) === String(key));
      if (!category) return Promise.resolve(false);
      if (category.key === "mais_vendidos") {
        if (category.loaded) return Promise.resolve(true);
        return loadHomeExtraCategory(category).then(() => category.loaded && !category.error);
      }
      return loadWholeCategory(category).then(() => category.fullLoaded === true);
    }

    function initHomeExtras() {
      const host = $("home-extra-categories");
      if (!host) return;
      bindProductSearch(); initPublicOffers();
      if (state.homeExtraStarted) return;
      document.addEventListener("click", (event) => {
        const chip = event.target instanceof Element ? event.target.closest("[data-home-extra-sub]") : null;
        if (chip) chooseSubcategory(chip.dataset.homeExtraSub || "");
      });
      state.homeExtraStarted = true;
      if (typeof window.IntersectionObserver === "function") {
        homeExtraObserver = new IntersectionObserver((entries) => entries.filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top).forEach((entry) => {
            const category = homeCategoriesFor().find((item) => item.key === entry.target.dataset.homeExtraSection);
            homeExtraObserver.unobserve(entry.target);
            if (category && !category.loaded && !category.loading && !category.error) loadHomeExtraCategory(category);
          }), { rootMargin: HOME_EXTRA_PREFETCH_MARGIN });
      }
      renderHomeExtras();
      loadBuilderCategories().then(() => {
        renderHomeExtras();
        if (!homeExtraObserver) homeCategoriesFor().reduce((queue, category) => queue.then(() => loadHomeExtraCategory(category)), Promise.resolve());
      });
    }

    function attachHomeSelections(data) {
      if (!data) return data;
      homeCategoriesFor();
      if (!(data.extraSelections instanceof Map)) data.extraSelections = new Map();
      const managed = data.homeExtraProductIds instanceof Set ? new Set(data.homeExtraProductIds) : new Set();
      managed.forEach((id) => {
        if (!state.homeExtraSelections.has(id)) data.extraSelections.delete(id);
      });
      state.homeExtraSelections.forEach((item, id) => {
        data.extraSelections.set(id, homeProductSelection(item, item.quantity));
        managed.add(id);
      });
      data.homeExtraProductIds = managed;
      refreshHomeSelectionReview(data);
      return data;
    }

    function changeExtraQuantity(productId, delta) {
      const data = state.baskets.get(state.activeKey);
      if (!data || !productId || !delta) return;
      const category = extraCategoriesFor(data).find((entry) => entry.products.some((product) => String(product.id) === String(productId)));
      const searched = data.extraProductSearch && Array.isArray(data.extraProductSearch.products)
        ? data.extraProductSearch.products.find((entry) => String(entry.id) === String(productId))
        : null;
      const offer = Array.isArray(data.offerProducts)
        ? data.offerProducts.find((entry) => String(entry.id) === String(productId))
        : null;
      const product = (category && category.products.find((entry) => String(entry.id) === String(productId))) ||
        searched || offer || state.homeExtraProducts.get(String(productId));
      if (!product) return;
      const current = data.extraSelections.get(String(productId));
      const currentQuantity = Number(current && current.quantity || 0);
      const quantity = Math.max(0, Math.min(Number(product.stock_quantity || 0), currentQuantity + (Number(delta) > 0 ? 1 : -1)));
      if (quantity === currentQuantity) return;
      if (quantity === 0) data.extraSelections.delete(String(productId));
      else data.extraSelections.set(String(productId), {
        id: String(product.id), name: product.name || "Produto", image_url: product.image_url || "",
        price_cents: Number(product.price_cents || 0), stock_quantity: Number(product.stock_quantity || 0), quantity
      });
      if (state.homeExtraProducts.has(String(productId))) syncHomeSelectionFromBasket(product, quantity, data);
      updateBasketExtraCards(productId, quantity, product.stock_quantity);
      $("detail-total").textContent = money(displayedTotalCents(data));
      if (typeof state.updateSidebarCheckoutCount === "function") state.updateSidebarCheckoutCount();
    }

    // Define a quantidade de um produto extra da cesta (vitrine de Produtos Extras).
    function setExtraQuantity(product, quantity) {
      const data = state.baskets.get(state.activeKey);
      if (!data || !product || !product.id) return false;
      if (!(data.extraSelections instanceof Map)) data.extraSelections = new Map();
      const id = String(product.id);
      const stock = Math.max(0, Math.trunc(Number(product.stock_quantity || 0)));
      const next = Math.max(0, Math.min(stock, Math.trunc(Number(quantity || 0))));
      if (next === 0) data.extraSelections.delete(id);
      else data.extraSelections.set(id, {
        id, name: product.name || "Produto", image_url: product.image_url || "",
        price_cents: Number(product.price_cents || 0), stock_quantity: stock, quantity: next
      });
      updateBasketExtraCards(id, next, stock);
      $("detail-total").textContent = money(displayedTotalCents(data));
      if (typeof state.updateSidebarCheckoutCount === "function") state.updateSidebarCheckoutCount();
      return true;
    }

    return {
      setExtraQuantity,
      extraTotalCents,
      displayedTotalCents,
      extraCategoriesFor,
      extraCategoriesMarkup,
      bindExtraProductControls,
      toggleExtraCategory,
      initHomeExtras,
      initPublicOffers,
      loadPublicOffers,
      ensureHomeCategory,
      syncBuilderNav: renderBuilderSubnav,
      chooseSubcategory,
      clearHomeExtraSelections,
      syncHomeExtraSelection,
      homeSelectionReviewMarkup,
      bindHomeSelectionControls,
      attachHomeSelections
    };
  }

  window.DonaStorefrontExtras = { create, refineSubcategory };
})();
