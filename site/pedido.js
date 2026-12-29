(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const supabase = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
  const money = (value) => {
    const amount = Number(value);
    return Number.isFinite(amount)
      ? amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
      : "—";
  };
  const statusText = (value) => ({
    new: "Pedido recebido",
    received: "Pedido recebido",
    storefront_received: "Pedido recebido",
    confirmed: "Pedido confirmado",
    processing: "Pedido em separação",
    separating: "Pedido em separação",
    ready: "Pedido em expedição",
    ready_for_delivery: "Pedido em expedição",
    out_for_delivery: "Pedido em expedição",
    delivered: "Pedido entregue",
    cancelled: "Pedido cancelado"
  })[String(value || "").toLowerCase()] || "Status em atualização";

  async function getJson(url, headers) {
    const response = await fetch(url, { method: "GET", headers, cache: "no-store", credentials: "omit" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "order_unavailable");
    return data;
  }

  function phoneDigits(value) {
    return String(value == null ? "" : value).replace(/\D/g, "");
  }

  function formatPhone(value) {
    const digits = phoneDigits(value);
    const local = digits.startsWith("55") && (digits.length === 12 || digits.length === 13)
      ? digits.slice(2)
      : digits;
    if (local.length === 11) return "(" + local.slice(0, 2) + ") " + local.slice(2, 7) + "-" + local.slice(7);
    if (local.length === 10) return "(" + local.slice(0, 2) + ") " + local.slice(2, 6) + "-" + local.slice(6);
    return "";
  }

  function whatsappNumber(value) {
    const digits = phoneDigits(value);
    if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) return digits;
    if (digits.length === 10 || digits.length === 11) return "55" + digits;
    return "";
  }

  function renderCustomer(snapshot, delivery) {
    const name = String(snapshot.customer_name || (snapshot.customer && snapshot.customer.name) || "Cliente").trim() || "Cliente";
    const nameTarget = $("order-customer-name");
    if (nameTarget) nameTarget.textContent = name;

    const phone = String(snapshot.customer_phone || snapshot.phone || "").trim();
    const phoneLink = $("order-customer-phone");
    const phoneEmpty = $("order-customer-phone-empty");
    const number = whatsappNumber(phone);
    if (phoneLink) {
      if (number) {
        phoneLink.href = "https://wa.me/" + number;
        phoneLink.textContent = formatPhone(phone) || phoneDigits(phone);
        phoneLink.setAttribute("aria-label", "Conversar pelo WhatsApp com " + name);
        phoneLink.hidden = false;
        if (phoneEmpty) phoneEmpty.hidden = true;
      } else {
        phoneLink.removeAttribute("href");
        phoneLink.hidden = true;
        if (phoneEmpty) phoneEmpty.hidden = false;
      }
    }

    const address = delivery && typeof delivery === "object" ? delivery : {};
    const firstLine = [address.street, address.number].filter(Boolean).join(", ");
    const secondLine = [address.complement, address.district || address.neighborhood].filter(Boolean).join(" · ");
    const cityLine = [address.city, address.state].filter(Boolean).join(" - ");
    const reference = address.reference ? "Referência: " + address.reference : "";
    const addressTarget = $("order-customer-address");
    if (addressTarget) {
      addressTarget.textContent =
        [firstLine, secondLine, cityLine, reference].filter(Boolean).join(" · ") || "Endereço não informado";
    }
  }

  function renderOrder(data) {
    const snapshot = data.snapshot || {};
    const items = Array.isArray(snapshot.items) ? snapshot.items : [];
    const delivery = snapshot.delivery && typeof snapshot.delivery === "object" ? snapshot.delivery : {};
    const dateLabel = delivery.label || delivery.date_label || delivery.date ||
      snapshot.delivery_date_label || snapshot.delivery_date || "";
    renderCustomer(snapshot, delivery);
    $("order-code").textContent = data.public_code ? "Pedido " + data.public_code : "Seu pedido";
    $("order-status").textContent = statusText(data.current_status);
    $("order-delivery").textContent = dateLabel ? "Entrega: " + dateLabel : "Data de entrega conforme combinado com a loja";
    const repeated = (Array.isArray(snapshot.baskets) ? snapshot.baskets : []).filter((basket) => Number(basket.quantity) > 1);
    $("order-items").innerHTML = repeated.map((basket) => '<p class="public-order-baskets"><strong>' + Number(basket.quantity) + ' cestas iguais: ' + esc(basket.name || "Cesta") + '</strong><br>As quantidades abaixo já somam todas as cestas.</p>').join("") + items.map((item) => {
      const quantity = Math.max(0, Number(item.quantity || 0));
      return '<article class="public-order-item">' +
        '<img src="' + esc(item.image_url || "/img/logoantonia5.png") + '" alt="" width="58" height="58" loading="lazy" decoding="async">' +
        '<div><strong>' + esc(item.name || "Produto") + '</strong><span>Quantidade: ' + quantity + '</span></div>' +
        '</article>';
    }).join("");
    const total = snapshot.final_total ?? snapshot.total ?? snapshot.total_amount ?? snapshot.original_total;
    $("order-total").textContent = money(total);
    $("order-result").hidden = false;
    $("order-loading").hidden = true;
    $("order-result").querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "/img/logoantonia5.png"; }, { once: true }));
  }

  async function loadOrder() {
    const params = new URLSearchParams(window.location.search);
    const capability = String(params.get("c") || "").trim();
    const publicToken = String(params.get("k") || "").trim();
    window.history.replaceState(null, "", window.location.pathname);
    if (!supabase || !key) throw new Error("invalid_link");

    if (/^[a-f0-9]{16}$/i.test(publicToken)) {
      const viewUrl = new URL(supabase + "/functions/v1/order-public-view-v1");
      viewUrl.searchParams.set("k", publicToken);
      const order = await getJson(viewUrl.toString(), { apikey: key });
      renderOrder(order);
      return;
    }

    if (!/^[a-f0-9]{64}$/i.test(capability)) throw new Error("invalid_link");
    const headers = { apikey: key, "x-customer-action-token": capability };
    const sessionUrl = new URL(supabase + "/functions/v1/order-customer-actions-v1");
    sessionUrl.searchParams.set("action", "session");
    const session = await getJson(sessionUrl.toString(), headers);
    const sessionPublicToken = String(session.public_token || "");
    if (!/^[a-f0-9]{16}$/i.test(sessionPublicToken)) throw new Error("order_unavailable");
    const viewUrl = new URL(supabase + "/functions/v1/order-public-view-v1");
    viewUrl.searchParams.set("k", sessionPublicToken);
    const order = await getJson(viewUrl.toString(), { apikey: key });
    renderOrder(order);
    setupEdit(capability, headers).catch(() => {});
  }

  const SIZE_KEYS = { economica: "economica", mini: "mini", pequena: "pequena", media: "media", grande: "grande" };
  const normalizeKey = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

  // Edição até a separação: o servidor decide se pode (pedido novo, sem separação e com os mesmos preços).
  async function setupEdit(capability, headers) {
    const block = $("order-edit");
    if (!block) return;
    const editUrl = new URL(supabase + "/functions/v1/order-customer-actions-v1");
    editUrl.searchParams.set("action", "edit_session");
    const edit = await getJson(editUrl.toString(), headers);
    const cart = Array.isArray(edit.cart) ? edit.cart : [];
    const baskets = cart.filter((line) => line && line.type === "basket_mold");
    const supported = edit.can_edit === true && baskets.length <= 1 && (!baskets.length || (Number(baskets[0].qty) >= 1 && Number(baskets[0].qty) <= 10));
    if (!supported) {
      const hint = $("order-edit-hint");
      if (edit.can_edit === true && hint) {
        hint.textContent = "Para alterar este pedido, fale com a loja pelo WhatsApp.";
        block.hidden = false;
        $("order-edit-button").hidden = true;
      } else if (hint && ["prices_changed", "edit_probe_failed"].includes(String(edit.reason || ""))) {
        hint.textContent = "Alguns valores mudaram desde o seu pedido. Para não cobrar diferente do combinado, fale com a loja pelo WhatsApp para alterar.";
        block.hidden = false;
        $("order-edit-button").hidden = true;
      }
      return;
    }
    $("order-edit-hint").textContent = "Você pode alterar este pedido até ele entrar em separação. O número continua o mesmo.";
    block.hidden = false;
    $("order-edit-button").addEventListener("click", () => {
      const basketLine = baskets[0] || null;
      const sizeKey = basketLine ? (SIZE_KEYS[normalizeKey((edit.basket_names || [])[0])] || "") : "";
      if (basketLine && !sizeKey) {
        $("order-edit-hint").textContent = "Não foi possível abrir este pedido para alteração. Fale com a loja pelo WhatsApp.";
        return;
      }
      const items = basketLine ? (Array.isArray(basketLine.components) ? basketLine.components : []).map((component) => ({
        position_id: String(component.position_id || ""),
        product_id: String(component.product_id || ""),
        quantity: Math.max(0, Math.trunc(Number(component.quantity || 0))),
        options: (Array.isArray(component.options) ? component.options : []).map((option) => ({
          product_id: String(option.product_id || ""),
          quantity: Math.max(0, Math.trunc(Number(option.quantity || 0)))
        })).filter((option) => option.product_id && option.quantity > 0)
      })).filter((item) => item.position_id && item.product_id) : [];
      const extras = (Array.isArray(edit.extras) ? edit.extras : []).map((row) => ({
        id: String(row.id || ""), quantity: Math.max(0, Math.trunc(Number(row.quantity || 0))),
        name: String(row.name || "Produto"), image_url: String(row.image_url || ""),
        price_cents: Number(row.price_cents || 0), stock_quantity: Number(row.stock_quantity || 0)
      })).filter((row) => row.id && row.quantity > 0);
      try {
        window.localStorage.setItem("dona-antonia:storefront-cart:v1", JSON.stringify({
          version: 2, saved_at: Date.now(), size_key: sizeKey, custom: !basketLine,
          basket_quantity: basketLine ? Number(basketLine.qty) : 1, share_code: basketLine ? String(basketLine.share_code || "") : "",
          items, extras, home_extras: []
        }));
        window.localStorage.setItem("dona-antonia:edit-order:v1", JSON.stringify({
          token: capability, version: Number(edit.version) || 0, order_number: String(edit.order_number || ""),
          phone: String(edit.phone_e164 || ""), total_cents: Number(edit.total_cents) || 0, saved_at: Date.now()
        }));
      } catch (_) {
        $("order-edit-hint").textContent = "Seu navegador não permitiu abrir a edição. Fale com a loja pelo WhatsApp.";
        return;
      }
      window.location.href = "../site/";
    });
  }

  loadOrder().catch(() => {
    $("order-loading").hidden = true;
    $("order-error").hidden = false;
  });
})();