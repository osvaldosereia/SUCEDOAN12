(() => {
  "use strict";

  // Página da cesta pensada para quem tem pouca familiaridade com sites:
  // um cartão por produto, com foto, quantidade em unidades e botões escritos.
  // O preço é sempre o calculado pelo servidor; aqui só mostramos o que mudou.

  const AISLES = [
    ["Arroz e feijão", /^(arroz|feij)/i],
    ["Mercearia", /^(a[çc][úu]car|[óo]leo|trigo|farinha|macarr|molho|miojo|milho|sardinha|temper|sal\b|bolo|creme de leite|leite condensado)/i],
    ["Café da manhã e lanche", /^(caf[ée]|leite|achocolat|cereal|bolach|biscoit|suco|ovo|p[ãa]o)/i],
    ["Higiene", /^(sabonete|papel|creme dental|escova|shampoo|desodor|absorv)/i],
    ["Limpeza", /^(lava|sab[ãa]o|amaciante|[áa]gua sanit|desinfet|detergente|palha|esponja|bucha|limpa|vassour|balde)/i]
  ];
  const OTHER_AISLE = "Outros produtos";

  function aisleOf(label) {
    const text = String(label || "").trim();
    const found = AISLES.find(([, pattern]) => pattern.test(text));
    return found ? found[0] : OTHER_AISLE;
  }

  function shortName(label) {
    const first = String(label || "").split(/,|\.\.\.|…/)[0].replace(/\s+·\s+Padrão\s+\d+$/i, "").trim();
    const lower = first.toLocaleLowerCase("pt-BR");
    return lower && lower.length <= 28 ? lower : "";
  }

  function units(quantity) {
    return Number(quantity) === 1 ? "unidade" : "unidades";
  }

  function toInt(value) {
    return Math.max(0, Math.trunc(Number(value || 0)));
  }

  function alternativesOf(item) {
    return Array.isArray(item && item._alternatives) ? item._alternatives : [];
  }

  function optionsOf(item) {
    const alternatives = new Map(alternativesOf(item).map((option) => [String(option.product_id), option]));
    const rows = (Array.isArray(item && item.selected_options) ? item.selected_options : [])
      .filter((option) => option && option.product_id && toInt(option.quantity) > 0);
    const source = rows.length ? rows : (item && item.product_id && toInt(item.quantity) > 0
      ? [{ product_id: item.product_id, quantity: item.quantity, name: item.name, image_url: item.image_url, price_cents: item.price_cents, stock_quantity: item.stock_quantity }]
      : []);
    return source.map((option) => {
      const id = String(option.product_id);
      const alternative = alternatives.get(id) || {};
      return {
        product_id: id,
        quantity: toInt(option.quantity),
        name: option.name || alternative.name || item.name || "Produto",
        image_url: option.image_url || alternative.image_url || item.image_url || "",
        price_cents: Number(option.price_cents ?? alternative.price_cents ?? item.price_cents ?? 0),
        stock_quantity: toInt(alternative.stock_quantity ?? option.stock_quantity ?? 0)
      };
    });
  }

  function baseOf(data, item) {
    const composition = data && data.baseComposition;
    return composition ? composition[String(item.position_id)] || null : null;
  }

  function baseOptions(base) {
    return base && Array.isArray(base.options) ? base.options.filter((row) => row && row.product_id && toInt(row.quantity) > 0) : [];
  }

  // Compara a posição com a cesta como ela veio: o que saiu, o que entrou e o que mudou de quantidade.
  function compare(base, options) {
    const original = baseOptions(base);
    const originalIds = new Set(original.map((row) => String(row.product_id)));
    const currentIds = new Set(options.map((row) => row.product_id));
    const missing = original.filter((row) => !currentIds.has(String(row.product_id)));
    const added = options.filter((row) => !originalIds.has(row.product_id));
    const kept = options.filter((row) => originalIds.has(row.product_id)).map((row) => ({
      option: row,
      before: toInt((original.find((entry) => String(entry.product_id) === row.product_id) || {}).quantity)
    }));
    return { original, missing, added, kept, swapped: missing.length > 0 && added.length > 0 };
  }

  const sumCents = (rows) => rows.reduce((sum, row) => sum + toInt(row.quantity) * Number(row.price_cents || 0), 0);
  const names = (rows) => rows.map((row) => row.name).join(" e ");

  // Lista o que o cliente mudou em relação à cesta como ela veio.
  // Cada valor usa o preço unitário do produto; a soma é conferida com o total do servidor.
  function changesFor(data) {
    const lines = [];
    if (!data || !Array.isArray(data.items) || !data.baseComposition) return lines;
    data.items.forEach((item) => {
      const { missing, added, kept, swapped } = compare(baseOf(data, item), optionsOf(item));
      if (swapped) {
        lines.push({ text: "Trocou " + names(missing) + " por " + names(added), cents: sumCents(added) - sumCents(missing) });
      } else {
        missing.forEach((row) => lines.push({ text: "Tirou " + row.name, cents: -sumCents([row]) }));
        added.forEach((row) => lines.push({ text: "Adicionou " + row.quantity + " " + row.name, cents: sumCents([row]) }));
      }
      kept.forEach(({ option, before }) => {
        if (option.quantity !== before) lines.push({ text: option.name + ": de " + before + " para " + option.quantity, cents: (option.quantity - before) * option.price_cents });
      });
    });
    if (lines.length && Number.isFinite(Number(data.baseTotalCents)) && Number.isFinite(Number(data.totalCents))) {
      const expected = lines.reduce((sum, line) => sum + line.cents, 0);
      const difference = Number(data.totalCents) - Number(data.baseTotalCents) - expected;
      if (difference !== 0) lines.push({ text: "Outros ajustes da cesta", cents: difference });
    }
    return lines;
  }

  function unitCount(data) {
    return (data && Array.isArray(data.items) ? data.items : [])
      .reduce((sum, item) => sum + optionsOf(item).reduce((total, option) => total + option.quantity, 0), 0);
  }

  function create({ state, $, esc, money, toast, basket, basketImage, request, rerender, extras }) {
    const signed = (cents) => (cents < 0 ? "− " : "+ ") + money(Math.abs(cents));
    const dialog = { type: "", positionId: "", productId: "", opener: null };

    // Corredores e "Leve também" vêm do servidor (grade do Admin). Enquanto não chegam,
    // ou se falharem, a página usa os grupos fixos de AISLES e não mostra o "Leve também".
    const aisleCache = new Map();
    const leveScroll = new Map();

    function aisleKeyOf(data) {
      return data && data.basket && data.basket.id ? String(data.basket.id) + "@" + String(data.basket.composition_number || 1) : "";
    }

    function aisleInfo(data) {
      const key = aisleKeyOf(data);
      if (!key || typeof request !== "function") return null;
      const cached = aisleCache.get(key);
      if (cached && !(cached.status === "error" && Date.now() - cached.at > 30000)) return cached.status === "ok" ? cached.info : null;
      aisleCache.set(key, { status: "loading" });
      Promise.resolve()
        .then(() => request("basket_aisles", { params: { basket_id: data.basket.id, composition_number: data.basket.composition_number || 1 } }))
        .then((info) => {
          aisleCache.set(key, { status: "ok", info: {
            aisles: Array.isArray(info && info.aisles) ? info.aisles : [],
            roles: info && info.position_roles && typeof info.position_roles === "object" ? info.position_roles : {},
            leve: info && info.leve && typeof info.leve === "object" ? info.leve : {}
          } });
        })
        .catch(() => { aisleCache.set(key, { status: "error", at: Date.now() }); })
        .then(() => {
          const current = activeData();
          if (current && aisleKeyOf(current) === key && typeof rerender === "function") rerender();
        });
      return null;
    }

    function roleOf(data, positionId, productId) {
      const info = aisleInfo(data);
      const roles = info && info.roles[String(positionId)];
      return (roles && roles[String(productId)]) || "troca";
    }

    // Na janela de troca só aparecem outras marcas do mesmo produto.
    function swapChoices(data, item) {
      return alternativesOf(item).filter((option) => roleOf(data, item.position_id, option.product_id) === "troca");
    }

    // Produtos Extras: andares (Higiene, Bebê…) e seções (Shampoo, Fraldas…), só com produtos
    // de fora da cesta. A lista vem do servidor (extra_shelves); sem ela, fica a vitrine antiga.
    let shelfCache = null;
    const activeShelf = new Map();

    function shelvesInfo() {
      if (typeof request !== "function" || !extras || typeof extras.setExtraQuantity !== "function") return null;
      if (shelfCache && !(shelfCache.status === "error" && Date.now() - shelfCache.at > 30000)) return shelfCache.status === "ok" ? shelfCache.info : null;
      shelfCache = { status: "loading" };
      Promise.resolve()
        .then(() => request("extra_shelves", {}))
        .then((info) => {
          const floors = Array.isArray(info && info.floors) ? info.floors : [];
          const products = info && info.products && typeof info.products === "object" ? info.products : {};
          const offers = Array.isArray(info && info.offers) ? info.offers : [];
          shelfCache = floors.length || offers.length
            ? { status: "ok", info: { floors, offers, products } }
            : { status: "error", at: Date.now() };
        })
        .catch(() => { shelfCache = { status: "error", at: Date.now() }; })
        .then(() => { if (activeData() && typeof rerender === "function") rerender(); });
      return null;
    }

    function extraQuantity(data, productId) {
      const selected = data && data.extraSelections instanceof Map ? data.extraSelections.get(String(productId)) : null;
      return selected ? toInt(selected.quantity) : 0;
    }

    function extraCardMarkup(data, product, trackKey) {
      const id = esc(product.id);
      const name = esc(product.name || "Produto");
      const quantity = extraQuantity(data, product.id);
      const stock = toInt(product.stock_quantity);
      const regular = Number(product.regular_price_cents || 0);
      const price = Number(product.price_cents || 0);
      const off = product.is_offer && regular > price ? Math.round((1 - price / regular) * 100) : 0;
      const where = ' data-bv-aisle="' + esc(trackKey) + '" data-bv-pos="" data-bv-product="' + id + '"';
      const control = quantity > 0
        ? '<div class="bv-extra-stepper" role="group" aria-label="Quantidade de ' + name + '">' +
          '<button type="button" data-bv-action="extra-dec"' + where + ' aria-label="Diminuir ' + name + '">−</button>' +
          '<span aria-live="polite">' + quantity + "</span>" +
          '<button type="button" data-bv-action="extra-inc"' + where + ' aria-label="Aumentar ' + name + '"' + (quantity >= stock ? " disabled" : "") + ">+</button></div>"
        : '<button type="button" class="bv-leve-add" data-bv-action="extra-add"' + where + ' aria-label="Adicionar ' + name + ' ao pedido">＋ Adicionar ao pedido</button>';
      return '<article class="bv-leve-card' + (quantity > 0 ? " is-in-basket" : "") + '">' +
        (product.is_offer ? '<span class="bv-leve-offer">Oferta' + (off >= 1 ? " −" + off + "%" : "") + "</span>" : "") + photo(product.image_url, "") +
        '<h5 class="bv-name">' + name + '</h5><p class="bv-price"><b>' + money(price) + "</b> cada</p>" + control + "</article>";
    }

    function carouselMarkup(data, products, trackKey) {
      const first = wide() ? 3 : 2;
      const rest = Math.max(0, products.length - first);
      const nav = rest > 0
        ? '<div class="bv-leve-nav">' +
          '<button type="button" class="bv-leve-arrow" data-bv-action="leve-prev" data-bv-aisle="' + esc(trackKey) + '" aria-label="Ver os produtos anteriores" disabled>←</button>' +
          '<span class="bv-leve-more" aria-live="polite">' + leveMoreText(rest) + "</span>" +
          '<button type="button" class="bv-leve-arrow" data-bv-action="leve-next" data-bv-aisle="' + esc(trackKey) + '" aria-label="Ver mais produtos">→</button></div>'
        : "";
      return '<div class="bv-leve-track" data-bv-leve-track="' + esc(trackKey) + '">' +
        products.map((product) => extraCardMarkup(data, product, trackKey)).join("") + "</div>" + nav;
    }

    function extrasMarkup(data) {
      const info = data && data.detailLoaded ? shelvesInfo() : null;
      state.extraShelvesReady = Boolean(info);
      if (!info) return "";
      const pick = (ids) => (Array.isArray(ids) ? ids : []).map((id) => info.products[String(id)]).filter((product) => product && toInt(product.stock_quantity) > 0);
      const offers = pick(info.offers);
      let html = "";
      if (offers.length) {
        html += '<div class="bv-leve bv-shelf bv-shelf-offers"><h4 class="bv-leve-title">Ofertas do dia</h4>' + carouselMarkup(data, offers, "x-ofertas") + "</div>";
      }
      info.floors.forEach((floor) => {
        const shelves = (floor.shelves || []).filter((shelf) => pick(shelf.product_ids).length);
        if (!shelves.length) return;
        const activeKey = shelves.some((shelf) => shelf.key === activeShelf.get(floor.key)) ? activeShelf.get(floor.key) : shelves[0].key;
        const active = shelves.find((shelf) => shelf.key === activeKey);
        const tabs = shelves.length > 1
          ? '<div class="bv-shelf-tabs" role="group" aria-label="Seções de ' + esc(floor.title) + '">' + shelves.map((shelf) =>
            '<button type="button" data-bv-action="extra-shelf" data-bv-aisle="' + esc(floor.key) + '" data-bv-pos="" data-bv-product="' + esc(shelf.key) + '" aria-pressed="' + (shelf.key === activeKey ? "true" : "false") + '">' + esc(shelf.title) + "</button>").join("") + "</div>"
          : "";
        html += '<div class="bv-leve bv-shelf" data-bv-floor="' + esc(floor.key) + '"><h4 class="bv-leve-title">' + esc(floor.title) + "</h4>" + tabs +
          carouselMarkup(data, pick(active.product_ids), "x-" + floor.key) + "</div>";
      });
      if (!html) return "";
      return '<section class="bv-extras" aria-labelledby="bv-extras-title"><div class="bv-extras-head"><h3 class="bv-extras-title" id="bv-extras-title">Produtos Extras</h3>' +
        '<p class="bv-extras-note">Não fazem parte da cesta. Leve se quiser.</p></div>' + html + "</section>";
    }

    function wide() {
      return typeof window.matchMedia === "function" && window.matchMedia("(min-width: 640px)").matches;
    }

    function activeData() {
      return state.baskets.get(state.activeKey);
    }

    function itemOf(data, positionId) {
      return data && data.items.find((row) => String(row.position_id) === String(positionId));
    }

    function photo(src, alt) {
      return '<div class="bv-photo"><img src="' + esc(src || "../img/logoantonia5.png") + '" alt="' + esc(alt || "") +
        '" loading="lazy" decoding="async" width="160" height="160"></div>';
    }

    function canChooseOthers(data, item) {
      if (item._optionsLoaded) return swapChoices(data, item).length > 1;
      const info = aisleInfo(data);
      const notSwaps = Object.keys(info && info.roles[String(item.position_id)] || {}).length;
      return Math.max(Number(item.alternative_count || 0), alternativesOf(item).length) - notSwaps > 1;
    }

    // As opções de uma posição nem sempre são marcas do mesmo produto
    // (ex.: café e chá, açúcar e geleia); o rótulo diz só o que o botão faz.
    function optionsLabel() {
      return "Trocar ou adicionar";
    }

    function cardMarkup(data, item, option, state_) {
      const pos = esc(item.position_id);
      const id = esc(option.product_id);
      const busy = data.changing ? " disabled" : "";
      let cls = "bv-card";
      let tag = "";
      const kept = state_.kept.find((entry) => entry.option.product_id === option.product_id);
      if (kept && option.quantity !== kept.before) {
        cls += " is-changed";
        tag = '<span class="bv-tag bv-tag-changed">' + (option.quantity > kept.before ? "▲ Você aumentou" : "▼ Você diminuiu") + " (era " + kept.before + ")</span>";
      } else if (!kept && state_.swapped) {
        cls += " is-swapped";
        tag = '<span class="bv-tag bv-tag-swapped">⇄ Você trocou</span>';
      } else if (!kept) {
        cls += " is-added";
        tag = '<span class="bv-tag bv-tag-added">＋ Você adicionou</span>';
      }
      const atStock = option.stock_quantity > 0 && option.quantity >= option.stock_quantity;
      const name = esc(option.name);
      return '<article class="' + cls + '" data-product-row="' + pos + '" data-bv-card="' + id + '">' +
        '<div class="bv-head">' + photo(option.image_url, "") +
        '<div class="bv-text"><h4 class="bv-name">' + name + '</h4><p class="bv-price">' + money(option.price_cents) + " cada</p>" + tag + "</div></div>" +
        '<div class="bv-controls"><div class="bv-stepper">' +
        '<button type="button" data-bv-action="dec" data-bv-pos="' + pos + '" data-bv-product="' + id + '" aria-label="Diminuir ' + name + '"' + busy + '>−</button>' +
        '<span class="bv-qty" aria-live="polite">' + option.quantity + "<small>" + units(option.quantity) + "</small></span>" +
        '<button type="button" data-bv-action="inc" data-bv-pos="' + pos + '" data-bv-product="' + id + '" aria-label="Aumentar ' + name + '"' + (busy || (atStock ? " disabled" : "")) + ">+</button>" +
        '</div><button type="button" class="bv-remove" data-bv-action="remove" data-bv-pos="' + pos + '" data-bv-product="' + id + '" aria-label="Tirar ' + name + ' da cesta"' + busy + ">✕ Tirar</button></div>" +
        (roleOf(data, item.position_id, option.product_id) === "troca" && canChooseOthers(data, item)
          ? '<button type="button" class="bv-options" data-bv-action="options" data-bv-pos="' + pos + '" data-bv-product="' + id + '"' + busy + ">" + esc(optionsLabel(item)) + "</button>"
          : "") +
        "</article>";
    }

    function removedMarkup(data, item, base, optional) {
      // base: produto como veio na cesta (ou o produto padrão, quando a posição é opcional).
      const pos = esc(item.position_id);
      const busy = data.changing ? " disabled" : "";
      return '<article class="bv-card ' + (optional ? "is-optional" : "is-removed") + '" data-product-row="' + pos + '" data-bv-card="' + esc(base.product_id) + '">' +
        '<div class="bv-head">' + photo(base.image_url, "") +
        '<div class="bv-text"><h4 class="bv-name">' + esc(base.name) + '</h4><p class="bv-price">' +
        (optional ? money(Number(base.price_cents || 0)) + " cada · não vem nesta cesta" : "Você tirou este produto") + "</p></div></div>" +
        '<button type="button" class="bv-restore" data-bv-action="' + (optional ? "add-optional" : "restore") + '" data-bv-pos="' + pos + '" data-bv-product="' + esc(base.product_id) + '"' + busy + ">" +
        (optional ? "＋ Colocar na cesta" : "↩ Colocar de volta na cesta") + "</button>" +
        (optional && canChooseOthers(data, item)
          ? '<button type="button" class="bv-options" data-bv-action="options" data-bv-pos="' + pos + '" data-bv-product=""' + busy + ">" + esc(optionsLabel(item)) + "</button>"
          : "") +
        "</article>";
    }

    function positionMarkup(data, item) {
      const base = baseOf(data, item);
      const options = optionsOf(item);
      const state_ = compare(base, options);
      const cards = options.map((option) => cardMarkup(data, item, option, state_));
      if (!state_.swapped) state_.missing.forEach((row) => cards.push(removedMarkup(data, item, row, false)));
      return cards.join("");
    }

    function isOptional(data, item) {
      const base = baseOf(data, item);
      return Boolean(base && !baseOptions(base).length && !optionsOf(item).length && base.fallback && base.fallback.product_id);
    }

    function leveMarkup(data, info, aisleKey, title) {
      const inBasket = new Set();
      data.items.forEach((item) => optionsOf(item).forEach((option) => inBasket.add(String(item.position_id) + ":" + option.product_id)));
      const list = (info.leve[aisleKey] || []).filter((product) => product && toInt(product.stock_quantity) > 0 &&
        itemOf(data, product.position_id) && !inBasket.has(String(product.position_id) + ":" + String(product.product_id)));
      if (!list.length) return "";
      const first = wide() ? 3 : 2;
      const rest = Math.max(0, list.length - first);
      const busy = data.changing ? " disabled" : "";
      const cards = list.map((product) => {
        const name = esc(product.name || "Produto");
        return '<article class="bv-leve-card">' + (product.is_offer ? '<span class="bv-leve-offer">Oferta</span>' : "") + photo(product.image_url, "") +
          '<h5 class="bv-name">' + name + '</h5><p class="bv-price"><b>' + money(Number(product.price_cents || 0)) + "</b> cada</p>" +
          '<button type="button" class="bv-leve-add" data-bv-action="leve-add" data-bv-aisle="' + esc(aisleKey) + '" data-bv-pos="' + esc(product.position_id) +
          '" data-bv-product="' + esc(product.product_id) + '" aria-label="Colocar ' + name + ' na cesta"' + busy + ">＋ Colocar na cesta</button></article>";
      }).join("");
      // Carrossel com setas grandes dos dois lados e o aviso de quantos produtos faltam ver.
      const nav = rest > 0
        ? '<div class="bv-leve-nav">' +
          '<button type="button" class="bv-leve-arrow" data-bv-action="leve-prev" data-bv-aisle="' + esc(aisleKey) + '" aria-label="Ver os produtos anteriores" disabled>←</button>' +
          '<span class="bv-leve-more" aria-live="polite">' + leveMoreText(rest) + "</span>" +
          '<button type="button" class="bv-leve-arrow" data-bv-action="leve-next" data-bv-aisle="' + esc(aisleKey) + '" aria-label="Ver mais produtos">→</button></div>'
        : "";
      return '<div class="bv-leve" data-bv-leve="' + esc(aisleKey) + '"><h4 class="bv-leve-title">' + esc(title || "Leve também") + '</h4>' +
        '<div class="bv-leve-track" data-bv-leve-track="' + esc(aisleKey) + '">' + cards + "</div>" + nav + "</div>";
    }

    function leveMoreText(rest) {
      return rest > 0 ? "Veja mais " + rest + " " + (rest === 1 ? "produto" : "produtos") : "Você viu todos";
    }

    // Atualiza setas e aviso conforme a posição do carrossel e guarda a posição para o próximo desenho.
    function updateLeveNav(track) {
      if (!track || !track.parentElement) return;
      const box = track.parentElement;
      const key = track.getAttribute("data-bv-leve-track") || "";
      const data = activeData();
      if (data) leveScroll.set(aisleKeyOf(data) + ":" + key, track.scrollLeft);
      const cards = Array.from(track.children);
      const limit = track.scrollLeft + track.clientWidth;
      const rest = cards.filter((card) => card.offsetLeft + card.offsetWidth / 2 > limit).length;
      const prev = box.querySelector('[data-bv-action="leve-prev"]');
      const next = box.querySelector('[data-bv-action="leve-next"]');
      const text = box.querySelector(".bv-leve-more");
      if (prev) prev.disabled = track.scrollLeft <= 4;
      if (next) next.disabled = rest === 0;
      if (text) text.textContent = leveMoreText(rest);
    }

    function restoreLeve() {
      const data = activeData();
      if (!data || typeof document.querySelectorAll !== "function") return;
      document.querySelectorAll("[data-bv-leve-track]").forEach((track) => {
        const saved = leveScroll.get(aisleKeyOf(data) + ":" + (track.getAttribute("data-bv-leve-track") || ""));
        if (saved) track.scrollLeft = saved;
        updateLeveNav(track);
      });
    }

    function productListMarkup(data) {
      const optional = data.items.filter((item) => isOptional(data, item));
      const regular = data.items.filter((item) => !isOptional(data, item));
      const info = aisleInfo(data);
      let groups;
      if (info && info.aisles.length) {
        const byId = new Map(regular.map((item) => [String(item.position_id), item]));
        const used = new Set();
        groups = info.aisles.map((aisle) => {
          const items = (Array.isArray(aisle.position_ids) ? aisle.position_ids : []).map((id) => byId.get(String(id))).filter(Boolean);
          items.forEach((item) => used.add(String(item.position_id)));
          return { key: String(aisle.key || ""), title: String(aisle.title || ""), items };
        });
        const rest = regular.filter((item) => !used.has(String(item.position_id)));
        if (rest.length) groups.push({ key: "", title: OTHER_AISLE, items: rest });
      } else {
        const byName = new Map();
        regular.forEach((item) => {
          const name = aisleOf(item.label);
          if (!byName.has(name)) byName.set(name, []);
          byName.get(name).push(item);
        });
        groups = AISLES.map(([name]) => name).concat(OTHER_AISLE).filter((name) => byName.has(name))
          .map((name) => ({ key: "", title: name, items: byName.get(name) }));
      }
      const sections = groups.map((group) => {
        const cards = group.items.map((item) => positionMarkup(data, item)).join("");
        if (!cards) return "";
        return '<section class="bv-aisle" aria-label="' + esc(group.title) + '"><h3 class="bv-aisle-title">' + esc(group.title) + "</h3>" +
          '<div class="bv-cards">' + cards + "</div></section>";
      }).join("");
      // Opcionais: NÃO fazem parte da cesta. Ficam depois do fecho verde, num bloco azul à parte (pedido do dono em 04/12/2026:
      // a fileira de produtos logo após os da cesta confundia, parecia fazer parte dela).
      const optionalSection = optional.length
        ? '<section class="bv-aisle bv-optional" aria-label="Produtos opcionais, fora da cesta"><h3 class="bv-optional-title">Quer colocar mais alguma coisa?</h3>' +
          '<p class="bv-optional-note">Estes produtos <strong>não fazem parte da cesta</strong>. Só entram no pedido se você tocar em “Colocar na cesta”.</p>' +
          '<div class="bv-cards">' +
          optional.map((item) => removedMarkup(data, item, baseOf(data, item).fallback, true)).join("") + "</div></section>"
        : "";
      // "Leve também": todos juntos, depois dos produtos da cesta, um bloco por corredor.
      const leveBlocks = info ? groups.filter((group) => group.key).map((group) => leveMarkup(data, info, group.key, group.title)).join("") : "";
      const leveSection = leveBlocks
        ? '<section class="bv-aisle bv-leve-section" aria-labelledby="bv-leve-heading"><h3 class="bv-aisle-title" id="bv-leve-heading">Leve também</h3>' +
          '<p class="bv-leve-intro">Para levar a mais junto com a cesta.</p>' + leveBlocks + "</section>"
        : "";
      const count = unitCount(data);
      return '<div class="bv-intro"><p class="bv-count"><strong>' + count + " " + (count === 1 ? "produto" : "produtos") + "</strong> nesta cesta</p>" +
        "</div>" +
        '<div class="bv-list' + (data.changing ? " is-busy" : "") + '">' + sections + "</div>" +
        // Fecho bem visível: daqui para baixo nada faz parte da cesta.
        '<div class="bv-end" role="note"><strong>✓ Fim da ' + esc(basketTitle(data)) + "</strong><span>" + count + " " + (count === 1 ? "produto" : "produtos") +
        " · " + money(Number(data.totalCents || 0)) + "</span></div>" + optionalSection + leveSection;
    }

    function basketTitle(data) {
      const name = String(data && data.basket && data.basket.name || "").trim();
      return /^cesta\b/i.test(name) ? name : "Cesta " + name;
    }

    function changesMarkup(lines) {
      return lines.map((line) => '<div class="bv-change"><span>' + esc(line.text) + '</span><b class="' + (line.cents < 0 ? "is-less" : "is-more") + '">' + signed(line.cents) + "</b></div>").join("");
    }

    function updateFooter(data) {
      restoreLeve();
      const link = $("bv-changes-link");
      const label = $("detail-total-label");
      const side = $("bv-side");
      const lines = data && data.detailLoaded && !data.error ? changesFor(data) : [];
      if (link) {
        link.hidden = !lines.length;
        link.textContent = "Ver o que mudei (" + lines.length + ")";
      }
      if (label) label.classList.toggle("bv-label-replaced", lines.length > 0);
      if (side) {
        if (!data || !data.detailLoaded || data.error) {
          side.innerHTML = "";
        } else {
          const count = unitCount(data);
          const image = typeof basketImage === "function" && state.activeKey ? basketImage(state.activeKey) : "";
          side.innerHTML = '<div class="bv-side-head">' + (image ? '<img src="' + esc(image) + '" alt="" width="72" height="72">' : "") +
            "<div><strong>" + esc(/^cesta\b/i.test(String(data.basket && data.basket.name || "")) ? data.basket.name : "Cesta " + (data.basket && data.basket.name || "")) + "</strong><span>" + count + " " + (count === 1 ? "produto" : "produtos") + "</span></div></div>" +
            '<div class="bv-side-changes"><h4>O que você mudou</h4>' +
            (lines.length ? changesMarkup(lines) : "<p>Nenhuma mudança. A cesta vem como está.</p>") + "</div>";
          side.querySelectorAll("img").forEach((img) => img.addEventListener("error", () => { img.hidden = true; }, { once: true }));
        }
      }
    }

    function stockAvailable(option) {
      return toInt(option && option.stock_quantity) > 0 && option.is_active !== false;
    }

    function optionsDialog(data, item) {
      const current = optionsOf(item);
      const from = current.find((option) => option.product_id === String(dialog.productId)) || null;
      const selectedIds = new Set(current.map((option) => option.product_id));
      const title = from ? "Trocar ou adicionar" : "Escolha o produto";
      let body = "";
      current.forEach((option) => {
        body += '<div class="bv-opt is-current">' + photo(option.image_url, "") + '<div class="bv-text"><h4 class="bv-name">' + esc(option.name) +
          '</h4><p class="bv-in">✓ Na sua cesta: ' + option.quantity + "</p></div></div>";
      });
      const loading = !item._optionsLoaded && !item._optionsError;
      const others = swapChoices(data, item).filter((option) => !selectedIds.has(String(option.product_id)) && stockAvailable(option));
      body += '<p class="bv-opt-label">Outras marcas</p>';
      if (loading) body += '<p class="bv-status" role="status">Carregando as outras marcas…</p>';
      else if (item._optionsError) body += '<p class="bv-status" role="alert">Não foi possível carregar as outras marcas.</p><button type="button" class="bv-secondary" data-bv-action="retry-options" data-bv-pos="' + esc(item.position_id) + '">Tentar novamente</button>';
      else if (!others.length) body += '<p class="bv-status">No momento não há outras marcas disponíveis.</p>';
      const busy = data.changing ? " disabled" : "";
      if (others.length) body += '<div class="bv-opt-grid">';
      others.forEach((option) => {
        const id = esc(option.product_id);
        const canSwap = Boolean(from) && toInt(option.stock_quantity) >= from.quantity;
        body += '<div class="bv-opt">' + '<div class="bv-opt-row">' + photo(option.image_url, "") +
          '<div class="bv-text"><h4 class="bv-name">' + esc(option.name || "Produto") + '</h4><p class="bv-price"><b>' + money(Number(option.price_cents || 0)) + "</b> cada</p></div></div>" +
          '<div class="bv-two">' +
          (from ? '<button type="button" class="bv-swap" data-bv-action="swap" data-bv-pos="' + esc(item.position_id) + '" data-bv-product="' + id + '"' + (canSwap ? busy : " disabled") + ">Trocar por este</button>" : "") +
          '<button type="button" class="bv-also" data-bv-action="also" data-bv-pos="' + esc(item.position_id) + '" data-bv-product="' + id + '"' + busy + ">＋ " + (from ? "Levar também" : "Colocar na cesta") + "</button></div></div>";
      });
      if (others.length) body += "</div>";
      return { title, sub: "", body, foot: '<button type="button" class="bv-secondary" data-bv-close>Voltar para a cesta</button>' };
    }

    function removeDialog(data, item) {
      const option = optionsOf(item).find((row) => row.product_id === String(dialog.productId));
      if (!option) return null;
      const busy = data.changing ? " disabled" : "";
      return {
        title: "Tirar da cesta?",
        sub: "",
        body: '<div class="bv-opt is-plain">' + photo(option.image_url, "") + '<div class="bv-text"><h4 class="bv-name">' + esc(option.name) + '</h4><p class="bv-price">' +
          option.quantity + " " + units(option.quantity) + '</p></div></div><p class="bv-money">Sua cesta fica <b>' + money(option.quantity * option.price_cents) +
          " mais barata.</b></p>",
        foot: '<button type="button" class="bv-primary" data-bv-action="remove-confirm" data-bv-pos="' + esc(item.position_id) + '" data-bv-product="' + esc(option.product_id) + '"' + busy + ">Sim, tirar da cesta</button>" +
          '<button type="button" class="bv-secondary" data-bv-close>Não, deixar na cesta</button>'
      };
    }

    function summaryDialog(data) {
      const lines = changesFor(data);
      if (!lines.length) return null;
      return {
        title: "O que você mudou",
        sub: "",
        body: '<div class="bv-summary">' + changesMarkup(lines) +
          '<div class="bv-change bv-total"><span>Total da cesta</span><b>' + money(Number(data.totalCents || 0)) + "</b></div></div>",
        foot: '<button type="button" class="bv-secondary" data-bv-close>Voltar para a cesta</button>'
      };
    }

    function ensureDialogNode() {
      let node = document.getElementById("bv-dialog");
      if (node) return node;
      node = document.createElement("div");
      node.id = "bv-dialog";
      node.className = "bv-dialog";
      node.hidden = true;
      node.innerHTML = '<div class="bv-backdrop" data-bv-close></div><div class="bv-panel" role="dialog" aria-modal="true" aria-labelledby="bv-dialog-title"></div>';
      document.body.appendChild(node);
      return node;
    }

    function renderDialog() {
      const node = document.getElementById("bv-dialog");
      if (!node || node.hidden) return;
      const data = activeData();
      const item = itemOf(data, dialog.positionId);
      let content = null;
      if (data && dialog.type === "summary") content = summaryDialog(data);
      else if (data && item && dialog.type === "options") content = optionsDialog(data, item);
      else if (data && item && dialog.type === "remove") content = removeDialog(data, item);
      if (!content) {
        closeDialog();
        return;
      }
      const panel = node.querySelector(".bv-panel");
      const previous = panel.querySelector(".bv-panel-body");
      const scrollTop = previous ? previous.scrollTop : 0;
      panel.innerHTML = '<div class="bv-panel-head"><h2 id="bv-dialog-title">' + esc(content.title) + "</h2>" +
        (content.sub ? '<div class="bv-panel-sub">' + content.sub + "</div>" : "") +
        '<button type="button" class="bv-close" data-bv-close aria-label="Fechar">✕</button></div>' +
        '<div class="bv-panel-body">' + content.body + "</div>" +
        '<div class="bv-panel-foot">' + content.foot + "</div>";
      panel.querySelector(".bv-panel-body").scrollTop = scrollTop;
      panel.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
    }

    function openDialog(type, positionId, productId, opener) {
      const node = ensureDialogNode();
      Object.assign(dialog, { type, positionId: String(positionId || ""), productId: String(productId || ""), opener: opener || null });
      node.hidden = false;
      document.body.classList.add("bv-dialog-open");
      renderDialog();
      const panel = node.querySelector(".bv-panel");
      const first = panel && (panel.querySelector(".bv-panel-foot .bv-primary") || panel.querySelector(".bv-close"));
      if (first) first.focus({ preventScroll: true });
    }

    function closeDialog() {
      const node = document.getElementById("bv-dialog");
      if (!node || node.hidden) return;
      node.hidden = true;
      document.body.classList.remove("bv-dialog-open");
      const opener = dialog.opener;
      Object.assign(dialog, { type: "", positionId: "", productId: "", opener: null });
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    }

    async function openOptions(positionId, productId, opener) {
      openDialog("options", positionId, productId, opener);
      await basket.ensureAllOptions(positionId);
      if (dialog.type === "options" && dialog.positionId === String(positionId)) renderDialog();
    }

    function setQuantities(positionId, updates, message) {
      return basket.setOptionQuantities(positionId, updates, message);
    }

    async function handle(action, button) {
      const data = activeData();
      if (!data || !data.detailLoaded) return;
      const positionId = button.dataset.bvPos || "";
      const productId = button.dataset.bvProduct || "";
      const item = itemOf(data, positionId);
      if (action === "summary") { openDialog("summary", "", "", button); return; }
      if (action === "retry-options") {
        if (item) { item._optionsError = false; renderDialog(); await basket.ensureAllOptions(positionId); renderDialog(); }
        return;
      }
      if (action === "extra-shelf") {
        const floorKey = button.dataset.bvAisle || "";
        activeShelf.set(floorKey, productId);
        leveScroll.delete(aisleKeyOf(data) + ":x-" + floorKey);
        if (typeof rerender === "function") rerender();
        const again = document.querySelector('[data-bv-action="extra-shelf"][data-bv-aisle="' + floorKey + '"][data-bv-product="' + productId + '"]');
        if (again && typeof again.focus === "function") again.focus({ preventScroll: true });
        return;
      }
      if (action === "extra-add" || action === "extra-inc" || action === "extra-dec") {
        const info = shelvesInfo();
        const product = info && info.products[String(productId)];
        if (!product || !extras) return;
        const current = extraQuantity(data, productId);
        const next = action === "extra-dec" ? current - 1 : current + 1;
        if (next > toInt(product.stock_quantity)) { toast("Não há estoque suficiente desse produto agora."); return; }
        extras.setExtraQuantity(product, next);
        if (typeof rerender === "function") rerender();
        const trackKey = button.dataset.bvAisle || "";
        const target = document.querySelector('[data-bv-action="' + (next > 0 ? (action === "extra-dec" ? "extra-dec" : "extra-inc") : "extra-add") + '"][data-bv-aisle="' + trackKey + '"][data-bv-product="' + productId + '"]');
        if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
        if (action === "extra-add") toast("Adicionado ao pedido.");
        return;
      }
      if (action === "leve-prev" || action === "leve-next") {
        const track = button.closest(".bv-leve") && button.closest(".bv-leve").querySelector("[data-bv-leve-track]");
        if (track) track.scrollBy({ left: (action === "leve-next" ? 1 : -1) * Math.max(1, track.clientWidth), behavior: "smooth" });
        return;
      }
      if (!item || data.changing) return;
      const options = optionsOf(item);
      if (action === "leve-add") {
        const info = aisleInfo(data);
        const product = info && (info.leve[button.dataset.bvAisle || ""] || [])
          .find((row) => String(row.product_id) === String(productId) && String(row.position_id) === String(positionId));
        if (!product) return;
        const existing = options.find((row) => row.product_id === String(productId));
        if (await setQuantities(positionId, [{ product_id: String(product.product_id), quantity: (existing ? existing.quantity : 0) + 1, choice: product }],
          "Não foi possível colocar esse produto agora. A cesta não mudou.")) {
          toast("Colocado na cesta.");
        }
        return;
      }
      const option = options.find((row) => row.product_id === String(productId));
      const base = baseOf(data, item);
      if (action === "options") { await openOptions(positionId, productId, button); return; }
      if (action === "remove") { openDialog("remove", positionId, productId, button); return; }
      if (action === "dec") {
        if (!option) return;
        if (option.quantity <= 1) { openDialog("remove", positionId, productId, button); return; }
        await setQuantities(positionId, [{ product_id: option.product_id, quantity: option.quantity - 1 }]);
        return;
      }
      if (action === "inc") {
        if (!option) return;
        await setQuantities(positionId, [{ product_id: option.product_id, quantity: option.quantity + 1 }]);
        return;
      }
      if (action === "remove-confirm") {
        if (!option) { closeDialog(); return; }
        closeDialog();
        if (await setQuantities(positionId, [{ product_id: option.product_id, quantity: 0 }])) {
          toast("Produto tirado da cesta.");
        }
        return;
      }
      if (action === "restore" || action === "add-optional") {
        const row = action === "restore"
          ? baseOptions(base).find((entry) => String(entry.product_id) === String(productId))
          : base && base.fallback;
        if (!row || !row.product_id) return;
        const quantity = action === "restore" ? Math.max(1, toInt(row.quantity)) : 1;
        await setQuantities(positionId, [{ product_id: row.product_id, quantity, choice: row }]);
        return;
      }
      if (action === "swap" || action === "also") {
        const choice = alternativesOf(item).find((row) => String(row.product_id) === String(productId));
        if (!choice) return;
        const existing = options.find((row) => row.product_id === String(productId));
        const from = options.find((row) => row.product_id === String(dialog.productId));
        let updates;
        if (action === "swap" && from) {
          updates = [{ product_id: from.product_id, quantity: 0 }, { product_id: choice.product_id, quantity: (existing ? existing.quantity : 0) + from.quantity, choice }];
        } else {
          updates = [{ product_id: choice.product_id, quantity: (existing ? existing.quantity : 0) + 1, choice }];
        }
        closeDialog();
        if (await setQuantities(positionId, updates, "Essa troca não está disponível agora. A escolha anterior foi mantida.")) {
          toast(action === "swap" ? "Pronto, produto trocado." : "Colocado na cesta.");
        }
      }
    }

    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("[data-bv-close]")) { closeDialog(); return; }
      const button = target.closest("[data-bv-action]");
      if (!button || button.disabled) return;
      event.preventDefault();
      void handle(button.dataset.bvAction, button);
    });
    if (typeof window.addEventListener === "function") window.addEventListener("resize", () => restoreLeve(), { passive: true });
    document.addEventListener("scroll", (event) => {
      const target = event.target;
      if (target && typeof target.getAttribute === "function" && target.hasAttribute("data-bv-leve-track")) updateLeveNav(target);
    }, { capture: true, passive: true });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDialog();
    });

    return {
      productListMarkup,
      extrasMarkup,
      updateFooter,
      refreshDialog: renderDialog,
      closeDialog,
      changesFor,
      unitCount
    };
  }

  window.DonaStorefrontBasketView = { create, changesFor, unitCount, aisleOf, shortName };
})();
