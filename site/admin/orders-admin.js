(() => {
  "use strict";
  const config = window.DONA_SITE_CONFIG || {};
  const supabase = String(config.supabaseUrl || "").replace(/\/$/, "");
  const adminFunction = String(config.adminFunction || "site-admin-v1");
  const deliveryFunction = supabase + "/functions/v1/delivery-ops-v1";
  const publishableKey = config.publishableKey || "";
  const accessCode = () => window.DonaAdminAuth?.getCode?.() || "";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const state = { stage: "new", orders: [], currentOrder: null, separation: null, busy: false, refreshTimer: 0, separatorKey: "", replacementSearch: null, deletingOrderId: "", deliveryContext: null, searchSuffix: "", visibleOrderCount: 5 };
  const separatorNames = { jose: "José", claudio: "Cláudio", jovenil: "Jovenil", kelly: "Kelly" };

  async function api(method, action, payload) {
    const url = new URL(supabase + "/functions/v1/" + adminFunction);
    const headers = { apikey: publishableKey, "x-admin-code": accessCode() };
    const init = { method: method, headers: headers, cache: "no-store" };
    if (method === "GET") {
      url.searchParams.set("action", action);
      Object.entries(payload || {}).forEach(([key, value]) => url.searchParams.set(key, String(value == null ? "" : value)));
    } else {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(Object.assign({ action: action }, payload || {}));
    }
    const response = await fetch(url.toString(), init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.message || data.error || "Não foi possível concluir a operação.");
    return data;
  }

  function toast(message) {
    const node = $("admin-toast");
    node.textContent = message;
    node.classList.add("show");
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => node.classList.remove("show"), 3800);
  }

  function date(value) {
    if (!value) return "Data não informada";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? "Data não informada" : new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(parsed);
  }

  function scheduledDate(order) {
    const value = order?.checkout_snapshot?.delivery?.date || order?.delivery_date || order?.created_at;
    const dateOnly = String(value || "").slice(0, 10);
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(dateOnly)
      ? new Date(dateOnly + "T12:00:00")
      : new Date(value || "");
    return Number.isNaN(parsed.getTime())
      ? "Data não informada"
      : new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }).format(parsed);
  }

  async function deliveryHistory(kind) {
    const url = new URL(deliveryFunction);
    url.searchParams.set("action", "admin_delivery_history");
    url.searchParams.set("kind", kind);
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { apikey: publishableKey, "x-admin-code": accessCode() },
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "Não foi possível carregar o histórico de entregas.");
    return data;
  }

  function customerName(order) {
    const customer = order.customer_snapshot || {};
    return customer.display_name || customer.name || customer.full_name || "Cliente";
  }

  function deliveryAddress(order) {
    const address = order.delivery_address || {};
    if (typeof address === "string") return address;
    const street = address.street || address.address_line || "";
    const line = [street && [street, address.number].filter(Boolean).join(", "), address.complement,
      address.neighborhood || address.district, [address.city, address.state].filter(Boolean).join(" - "),
      address.postal_code ? "CEP " + address.postal_code : ""].filter(Boolean).join(" · ");
    return line || address.raw_text || address.formatted_address || "Endereço não informado";
  }

  function storeWhatsappNumber(sourcePhone, sourceChannel) {
    const digits = String(sourcePhone || "").replace(/\D/g, "");
    if (digits.endsWith("0975")) return "0975";
    if (digits.endsWith("1018")) return "1018";
    return String(sourceChannel || "").match(/(?:0975|1018)/)?.[0] || "";
  }

  function formatWhatsappNumber(value) {
    const digits = String(value || "").replace(/\D/g, "");
    if (digits.startsWith("55") && digits.length === 13) {
      const local = digits.slice(2);
      return "+55 (" + local.slice(0, 2) + ") " + local.slice(2, 7) + "-" + local.slice(7);
    }
    return String(value || "");
  }

  function paymentName(order) {
    const method = String(order.delivery_paid_ahead ? order.delivery_paid_ahead_method : order.payment_method || "").toLowerCase();
    const labels = { cash: "Dinheiro", money: "Dinheiro", pix: "Pix", credit_card: "Cartão/link", card: "Cartão", debit_card: "Cartão de débito", food_card: "Cartão alimentação", meal_card: "Cartão refeição", other: "Outro" };
    const label = labels[method] || method || "A confirmar";
    return order.delivery_paid_ahead ? "Pago antecipado · " + label : label;
  }

  function orderFiscalMarkup(order) {
    const fiscal = order.fiscal_status;
    if (!fiscal || !fiscal.label) return "";
    const icon = fiscal.state === "ok" ? "✓" : fiscal.state === "pending" ? "…" : "!";
    return "<span class='order-fiscal-status is-" + esc(fiscal.state) + "'><span>NOTA FISCAL</span><strong>" + icon + " " + esc(fiscal.label) + "</strong>" +
      (fiscal.detail ? "<small>" + esc(fiscal.detail) + "</small>" : "") + "</span>";
  }

  function orderNumber(order) {
    return order.public_code || order.order_number || String(order.id || "").slice(0, 8).toUpperCase();
  }

  const whatsappNoticeLabels = {
    accepted: "Aceita pela Meta, aguardando entrega",
    sent: "Enviada, aguardando confirmação",
    awaiting_delivery: "A Meta recebeu o aviso, aguardando entrega",
    delivered: "Entregue",
    read: "Lida",
    failed: "Falhou",
    retry: "Nova tentativa aguardando a fila",
    uncertain: "Envio sem confirmação. Verifique antes de reenviar",
    pending: "Aviso aguardando configuração",
    suppressed: "Envio desativado",
    sending: "Enviando",
    unrecorded: "Sem registro de envio",
  };

  function whatsappNoticeDetail(notice) {
    const code = String(notice && notice.error_code || "").trim();
    if (code === "130403") return "Confira se o contato está bloqueado no número comercial.";
    if (code === "131026") return "Confirme com o cliente se o número recebe WhatsApp.";
    if (code === "meta_invalid_request" || code === "100") return "O formato do aviso precisa ser corrigido.";
    if (code && /^[0-9]{1,10}$/.test(code)) return "Código Meta " + code + ".";
    if (code && /^meta_[a-z_]{1,40}$/.test(code)) return "Falha ao montar ou enviar o aviso.";
    return "";
  }

  function renderWhatsAppNoticeLine(title, notice) {
    const item = notice || { status: "unrecorded" };
    const status = String(item.status || "unrecorded").toLowerCase();
    const statusLabel = whatsappNoticeLabels[status] || "Status " + status;
    const issue = whatsappNoticeDetail(item);
    const style = ["failed", "uncertain", "unrecorded"].includes(status)
      ? "notice-failed"
      : ["pending", "retry"].includes(status)
        ? "notice-pending"
        : ["delivered", "read"].includes(status) ? "notice-delivered" : "";
    return "<span class='" + style + "'><strong>" + esc(title) + "</strong> " +
      esc(statusLabel) + (issue ? " · " + esc(issue) : "") + "</span>";
  }

  function orderHasWhatsAppAttention(order) {
    if (order.whatsapp_notice_tracking_available === false) return true;
    const statuses = Object.values(order.whatsapp_notices || {}).map((item) => String(item && item.status || ""));
    if (["ready", "out_for_delivery", "delivered"].includes(String(order.status || "")) &&
      !order.whatsapp_notices?.separation) statuses.push("unrecorded");
    if (!order.whatsapp_notices?.received) statuses.push("unrecorded");
    return statuses.some((status) => ["failed", "retry", "uncertain", "pending", "unrecorded"].includes(status));
  }

  function orderWhatsAppNoticeMarkup(order) {
    if (order.whatsapp_notice_tracking_available === false) {
      return "<span class='notice-failed'><strong>WhatsApp</strong> Não foi possível consultar os avisos.</span>";
    }
    const notices = order.whatsapp_notices || {};
    const lines = [renderWhatsAppNoticeLine("Pedido recebido", notices.received)];
    if (["ready", "out_for_delivery", "delivered"].includes(String(order.status || ""))) {
      lines.push(renderWhatsAppNoticeLine("Separação", notices.separation));
    }
    return "<span class='order-whatsapp-status'>" + lines.join("") + "</span>";
  }

  function orderWhatsAppNoticeDetail(order) {
    if (order.whatsapp_notice_tracking_available === false) {
      return "<div class='order-notice-issue'><strong>Avisos do WhatsApp</strong> Não foi possível consultar os envios. Atualize a janela e confira as conversas.</div>";
    }
    const notices = order.whatsapp_notices || {};
    const lines = [renderWhatsAppNoticeLine("Pedido recebido", notices.received)];
    if (["ready", "out_for_delivery", "delivered"].includes(String(order.status || ""))) {
      lines.push(renderWhatsAppNoticeLine("Pedido separado para expedição", notices.separation));
    }
    return "<div class='order-notice-issue'><strong>Avisos do WhatsApp</strong>" +
      lines.join("") + "</div>";
  }

  function editedBadgeMarkup(order) {
    const snapshot = order && order.checkout_snapshot || {};
    const count = Number(snapshot.edit_count || 0);
    if (!(count > 0)) return "";
    const when = snapshot.last_edited_at ? " em " + date(snapshot.last_edited_at) : "";
    return "<span class='order-edited-badge'>Editado pelo cliente" + (count > 1 ? " (" + count + "x)" : "") + esc(when) + "</span>";
  }

  function renderList() {
    const list = $("orders-list");
    const status = $("orders-status");
    const attentionOnly = $("orders-notice-attention")?.checked === true;
    const activeAssignments = new Set((state.deliveryContext?.assignments || []).map((item) => item.order_id));
    const stageOrders = state.stage === "expedition"
      ? state.orders.filter((order) => String(order.status || "") === "ready" ||
        (String(order.status || "") === "out_for_delivery" && (!state.deliveryContext || activeAssignments.has(order.id))))
      : state.orders;
    const searchSuffix = String(state.searchSuffix || "");
    if (searchSuffix && searchSuffix.length < 3) {
      status.textContent = "Digite os 3 últimos dígitos do pedido.";
      list.innerHTML = "";
      return;
    }
    const searchedOrders = searchSuffix
      ? stageOrders.filter((order) => String(order.order_number || orderNumber(order)).replace(/\D/g, "").endsWith(searchSuffix))
      : stageOrders;
    const visibleOrders = attentionOnly ? searchedOrders.filter(orderHasWhatsAppAttention) : searchedOrders;
    const cardsToRender = visibleOrders.slice(0, state.visibleOrderCount);
    status.textContent = visibleOrders.length
      ? "Mostrando " + cardsToRender.length + " de " + visibleOrders.length + (attentionOnly ? " pedidos para conferir no WhatsApp." : " pedidos.")
      : searchSuffix
        ? "Nenhum pedido encontrado com final " + searchSuffix + "."
        : attentionOnly ? "Nenhum pedido exige conferência dos avisos de WhatsApp." : "Nenhum pedido nesta etapa.";
    list.innerHTML = cardsToRender.map((order) => {
      const delivered = state.stage === "delivered";
      const notDelivered = state.stage === "not_delivered";
      const assignment = (state.deliveryContext?.assignments || []).find((item) => item.order_id === order.id);
      const action = state.stage === "new"
        ? "<button class='button button-primary order-action' type='button' data-order-confirm='" + esc(order.id) + "'>Confirmar</button>"
        : state.stage === "separating"
          ? "<button class='button button-primary order-action' type='button' data-order-separate='" + esc(order.id) + "'>SEPARAR</button>"
          : state.stage === "expedition"
            ? renderDriverSelector(order, assignment)
            : delivered
              ? "<div class='delivered-stamp' aria-label='Pedido entregue'>ENTREGUE</div>"
              : notDelivered
                ? "<div class='not-delivered-stamp'>NÃO ENTREGUE</div>"
                : "";
      const cancelable = ["storefront_received", "received", "confirmed", "processing"].includes(String(order.status || ""))
        && !order.bling_order_id && order.sync_status === "local";
      const deleteAction = cancelable
        ? "<button class='button button-outline order-delete' type='button' data-order-delete='" + esc(order.id) + "'" + (state.deletingOrderId === order.id ? " disabled" : "") + ">Excluir</button>"
        : "";
      const printActions = "<div class='order-print-actions'><button class='button button-outline' type='button' data-order-print='label' data-order-print-id='" + esc(order.id) + "'>Etiqueta 10x15</button><button class='button button-outline' type='button' data-order-print='ticket' data-order-print-id='" + esc(order.id) + "'>Imprimir pedido</button></div>";
      const phone = order.phone_e164 || order.phone || "";
      const sourcePhone = order.source_whatsapp_phone_e164 || "";
      const sourceChannel = order.source_whatsapp_channel || "";
      const sourceNumber = storeWhatsappNumber(sourcePhone, sourceChannel);
      const customerPhoneMarkup = phone
        ? "<span class='order-card-phone'><span>CELULAR DO CLIENTE</span><strong>" + esc(phone) + "</strong></span>"
        : "<span class='order-card-phone'>Celular do cliente não informado</span>";
      const sourceChannelMarkup = sourcePhone || sourceChannel
        ? "<span class='order-card-channel'><span>PEDIDO RECEBIDO NO WHATSAPP DA LOJA</span><strong>" + esc(sourceNumber ? "Número " + sourceNumber : sourceChannel || "WhatsApp da loja") + "</strong>" + (sourcePhone ? "<small>" + esc(formatWhatsappNumber(sourcePhone)) + "</small>" : "") + "</span>"
        : String(order.source || "").toLowerCase().includes("whatsapp")
          ? "<span class='order-card-channel'><span>ORIGEM DO PEDIDO</span><strong>WhatsApp</strong></span>"
          : "";
      const conversationAction = order.conversation_id || phone
        ? "<button class='button button-outline order-conversation-action' type='button' data-order-conversation='" + esc(order.conversation_id || "") + "' data-order-conversation-phone='" + esc(phone) + "' data-order-number='" + esc(orderNumber(order)) + "' data-order-customer='" + esc(customerName(order)) + "'>Abrir conversa</button>"
        : "";
      const deliveryDetails = state.stage === "expedition"
        ? "<span class='order-delivery-date'><span>DATA DA ENTREGA</span><strong>" + esc(scheduledDate(order)) + "</strong></span>" +
          "<span class='order-card-address'><span>ENDEREÇO DE ENTREGA</span><strong>" + esc(deliveryAddress(order)) + "</strong></span>"
        : notDelivered
          ? "<span class='delivery-history-date'>Não entregue em " + esc(date(order.delivery_failure_case?.failed_at || order.updated_at)) + "</span>" + (order.delivery_failure_case?.reason_label ? "<span class='delivery-history-date'>Motivo: " + esc(order.delivery_failure_case.reason_label) + "</span>" : "") + (order.delivery_failure_case?.reschedule_date ? "<span class='delivery-history-date'><strong>Entregador pediu reagendar para " + esc(String(order.delivery_failure_case.reschedule_date).split("-").reverse().join("/")) + "</strong></span>" : "")
          : delivered
          ? "<span class='delivery-history-date'>Entregue em " + esc(date(order.delivered_at || order.updated_at)) + "</span>"
            : "";
      return "<article class='order-card " + (state.stage === "expedition" ? "order-card-expedition" : "") + "'>" +
        "<button class='order-card-open' type='button' data-order-open='" + esc(order.id) + "' aria-label='Ver produtos do pedido " + esc(orderNumber(order)) + "'>" +
          "<span class='order-card-top'><strong>" + esc(orderNumber(order)) + "</strong><time>" + esc(date(order.created_at)) + "</time></span>" +
          "<span class='order-card-name'>" + esc(customerName(order)) + "</span>" +
          editedBadgeMarkup(order) +
          sourceChannelMarkup +
          customerPhoneMarkup +
          deliveryDetails +
          orderWhatsAppNoticeMarkup(order) +
          orderFiscalMarkup(order) +
          "<span class='order-card-bottom'><span>Valor do pedido</span><strong>" + esc(money(order.total)) + "</strong></span>" +
        "</button>" +
        "<div class='order-card-action'>" + action + conversationAction + printActions + deleteAction + "</div>" +
      "</article>";
    }).join("");
    if (visibleOrders.length > cardsToRender.length) {
      list.insertAdjacentHTML("beforeend", "<button class='button button-outline orders-more-button' type='button' data-orders-more>Ver mais pedidos</button>");
    }
    if (!visibleOrders.length) {
      const emptyMessage = !state.orders.length && !searchSuffix && !attentionOnly
        ? "Os pedidos aparecerão aqui quando forem registrados."
        : searchSuffix ? "Nenhum pedido encontrado com final " + searchSuffix + "."
          : attentionOnly ? "Nenhum pedido exige conferência dos avisos de WhatsApp."
            : "Nenhum pedido nesta etapa.";
      list.innerHTML = "<div class='orders-empty'>" + esc(emptyMessage) + "</div>";
    }
  }

  function renderDriverSelector(order, assignment) {
    const assignedId = assignment?.driver_id || "";
    const drivers = (state.deliveryContext?.drivers || []).filter((driver) => driver.is_active || driver.id === assignedId);
    const options = drivers.map((driver) =>
      "<option value='" + esc(driver.id) + "' " + (driver.id === assignedId ? "selected" : "") + ">" + esc(driver.name) + "</option>"
    ).join("");
    const isLocked = assignment?.locked === true;
    const help = assignment
      ? (isLocked ? "Em entrega com " : "Atribuído a ") + esc(assignment.driver_name || "entregador") + (assignment.service_date ? " · " + esc(assignment.service_date) : "")
      : drivers.length ? "Escolha quem fará esta entrega." : "Cadastre um entregador em Entregas.";
    return "<label class='order-driver-select'><span>ENTREGADOR</span><select data-order-driver='" + esc(order.id) + "' aria-label='Selecionar entregador para o pedido " + esc(orderNumber(order)) + "' " + (!drivers.length || isLocked ? "disabled" : "") + "><option value=''>Selecionar entregador</option>" + options + "</select><small>" + help + "</small></label>";
  }

  async function loadOrders() {
    const status = $("orders-status");
    const list = $("orders-list");
    if (!list || $("admin-view").hidden) return;
    status.textContent = "Carregando pedidos…";
    try {
      if (state.stage === "delivered" || state.stage === "not_delivered") {
        const result = await deliveryHistory(state.stage);
        state.orders = Array.isArray(result.orders) ? result.orders : [];
      } else {
        const result = await api("GET", "orders_list", { stage: state.stage });
        state.orders = Array.isArray(result.orders) ? result.orders : [];
        if (state.stage === "expedition") {
          try { state.deliveryContext = await window.DonaDeliveryAdmin?.getContext?.() || null; }
          catch (_) { state.deliveryContext = null; }
        }
      }
      renderList();
    } catch (error) {
      status.textContent = error.message || "Não foi possível carregar os pedidos.";
      list.innerHTML = "";
    }
  }

  function setStage(stage) {
    state.stage = stage;
    state.searchSuffix = "";
    state.visibleOrderCount = 5;
    const searchInput = $("orders-search-suffix");
    if (searchInput) searchInput.value = "";
    document.querySelectorAll("[data-order-stage]").forEach((button) => button.classList.toggle("active", button.dataset.orderStage === stage));
    loadOrders();
  }

  async function openOrder(id) {
    const dialog = $("order-detail-dialog");
    $("order-detail-title").textContent = "Carregando pedido…";
    $("order-detail-summary").innerHTML = "";
    $("order-detail-items").innerHTML = "<p class='admin-muted'>Carregando produtos…</p>";
    dialog.showModal();
    try {
      const result = await api("GET", "order_detail", { order_id: id });
      const order = result.order || {};
      state.currentOrder = order;
      window.__donaOrderDetail = result;
      window.__donaOrderPrintInfo = { number: orderNumber(order), createdAt: date(order.created_at), delivery: scheduledDate(order), payment: paymentName(order) };
      const labelsButton = $("order-labels-open");
      if (labelsButton) labelsButton.hidden = false;
      const ticketButton = $("order-ticket-print");
      if (ticketButton) ticketButton.hidden = false;
      $("order-detail-title").textContent = "Pedido " + orderNumber(order);
      $("order-detail-summary").innerHTML =
        "<div><span>Cliente</span><strong>" + esc(customerName(order)) + "</strong></div>" +
        "<div><span>Telefone</span><strong>" + esc(order.phone_e164 || order.phone || "—") + "</strong></div>" +
        "<div><span>Data</span><strong>" + esc(date(order.created_at)) + "</strong></div>" +
        "<div><span>Total</span><strong>" + esc(money(order.total)) + "</strong></div>" +
        "<div><span>Pagamento</span><strong>" + esc(paymentName(order)) + "</strong></div>" +
        "<div class='order-detail-address'><span>Endereço de entrega</span><strong>" + esc(deliveryAddress(order)) + "</strong></div>" +
        orderWhatsAppNoticeDetail(order);
      const items = Array.isArray(result.items) ? result.items : [];
      $("order-detail-items").innerHTML = items.length ? items.map((item) =>
        "<article class='order-detail-item'><img src='" + esc(item.image_url || "../img/logoantonia5.png") + "' alt='' loading='lazy'><div><strong>" + esc(item.name || "Produto") + "</strong><span>Quantidade: " + esc(item.quantity) + "</span></div><strong>" + esc(money(item.line_total)) + "</strong></article>"
      ).join("") : "<p class='admin-muted'>Este pedido não possui produtos visíveis.</p>";
      $("order-detail-items").querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
    } catch (error) {
      $("order-detail-items").innerHTML = "<p class='form-message'>" + esc(error.message || "Não foi possível abrir os produtos.") + "</p>";
    }
  }

  function unwrapSeparation(result) {
    return result.separation || result.data || result;
  }

  async function loadSeparation(orderId, options = {}) {
    const list = $("separation-items");
    const previousScrollTop = options.preserveScroll && list ? list.scrollTop : 0;
    const result = await api("GET", "order_separation", { order_id: orderId });
    const separation = unwrapSeparation(result);
    const details = await api("GET", "order_detail", { order_id: orderId });
    const sourceOrder = details.order || {};
    const rows = Array.isArray(separation.items) ? separation.items : [];
    state.separation = {
      orderId: orderId,
      order: sourceOrder,
      orderUpdatedAt: separation.order_updated_at || separation.orderUpdatedAt || separation.updated_at || sourceOrder.updated_at || "",
      items: rows.map((item) => Object.assign({}, item, {
        id: item.order_item_id || item.orderItemId || item.id,
        name: item.name || item.name_snapshot || item.product_name || "Produto",
        image_url: item.image_url || item.metadata && item.metadata.image_url || "",
        quantity: item.quantity ?? item.qty ?? 0,
        unit_price: item.unit_price ?? item.price ?? 0,
        line_total: item.line_total ?? Number(item.unit_price || item.price || 0) * Number(item.quantity || item.qty || 0),
        state: item.state || item.status || "pending",
        substitution: item.substitution || null
      })),
      separatorKey: separation.separator_key || separation.assignment && separation.assignment.separator_key || separation.separator && (separation.separator.key || separation.separator) || ""
    };
    state.separatorKey = state.separation.separatorKey;
    renderSeparation();
    if (options.preserveScroll && list) list.scrollTop = previousScrollTop;
  }

  function separationMissingValue() {
    const separation = state.separation;
    if (!separation) return 0;
    return separation.items.filter((item) => item.state === "missing").reduce((sum, item) => sum + Number(item.line_total || 0), 0);
  }

  // Produto já conferido pode ser corrigido (Encontrado <-> Não encontrado). Substituir só vale para produto ainda pendente.
  function separationButton(item, target, aria, icon, label, done, hasSeparator) {
    const current = (target === "separated" && item.state === "separated")
      || (target === "missing" && item.state === "missing")
      || (target === "substituted" && item.state === "substituted");
    const blocked = state.busy || !hasSeparator || current || (target === "substituted" && done);
    return "<button type='button' data-separation-item='" + esc(item.id) + "' data-separation-state='" + target + "' aria-label='" + esc(aria) + "'" +
      (current ? " aria-pressed='true' class='is-current'" : "") + (blocked ? " disabled" : "") + ">" + icon + "<span class='separation-action-label'> · " + label + "</span></button>";
  }

  // Etiqueta grande no meio da foto depois que o produto é conferido.
  function separationStamp(item) {
    if (item.state === "separated") return "<span class='separation-stamp is-separated'>SEPARADO ✓</span>";
    if (item.state === "missing") return "<span class='separation-stamp is-missing'>NÃO ENCONTRADO</span>";
    if (item.state === "substituted") return "<span class='separation-stamp is-substituted'>SUBSTITUÍDO</span>";
    return "";
  }

  function renderSeparation() {
    const separation = state.separation;
    if (!separation) return;
    const totalCount = separation.items.length;
    const doneCount = separation.items.filter((item) => ["separated", "missing", "substituted"].includes(item.state)).length;
    const total = Math.max(0, Number(separation.order.total || 0) - separationMissingValue());
    const hasSeparator = Boolean(separation.separatorKey);
    const assignmentHint = $("separation-assignment-hint");
    if (assignmentHint) {
      assignmentHint.textContent = hasSeparator
        ? "Marque cada produto como encontrado, não encontrado ou substituído."
        : "Selecione o responsável para liberar os botões dos produtos.";
      assignmentHint.classList.toggle("is-ready", hasSeparator);
    }
    $("separation-title").textContent = "Pedido " + orderNumber(separation.order);
    $("order-separator").value = separation.separatorKey;
    $("separation-progress").textContent = doneCount + " de " + totalCount + " produtos conferidos";
    $("separation-total-value").textContent = money(total);
    $("separation-items").innerHTML = separation.items.map((item) => {
      const done = ["separated", "missing", "substituted"].includes(item.state);
      const chosenLabel = item.state === "separated" ? "Encontrado"
        : item.state === "missing" ? "Não encontrado"
          : item.state === "substituted" ? "Substituído por " + ((item.substitution && item.substitution.replacement_name) || item.name)
            : "Pendente";
      const displayName = item.state === "substituted" && item.substitution && item.substitution.original_name
        ? item.substitution.original_name + " → " + item.name
        : item.name;
      const cardClass = item.state === "missing" ? "is-missing"
        : item.state === "separated" ? "is-separated"
          : item.state === "substituted" ? "is-substituted" : "";
      const replacementSearch = state.replacementSearch && state.replacementSearch.itemId === String(item.id)
        ? "<div class='separation-replacement-search'><label for='replacement-product-query-" + esc(item.id) + "'>Buscar produto substituto</label><input id='replacement-product-query-" + esc(item.id) + "' type='search' autocomplete='off' data-ean-camera-input data-replacement-query='" + esc(item.id) + "' value='" + esc(state.replacementSearch.query || "") + "' placeholder='Nome, marca, SKU, GTIN ou EAN'><div class='replacement-results' data-replacement-results='" + esc(item.id) + "' role='listbox' aria-label='Produtos disponíveis'>Digite pelo menos 2 caracteres.</div></div>"
        : "";
      return "<article class='separation-item " + cardClass + "'>" +
        "<div class='separation-photo'><img src='" + esc(item.image_url || "../img/logoantonia5.png") + "' alt='' loading='lazy'>" + separationStamp(item) + "</div>" +
        "<div class='separation-item-copy'><strong>" + esc(displayName) + "</strong><span class='separation-item-quantity'>Quantidade <b>" + esc(item.quantity) + "</b></span><small>" + esc(chosenLabel) + (item.state === "missing" ? " · abatido " + esc(money(item.line_total)) : "") + "</small></div>" +
        "<div class='separation-item-actions'>" +
          separationButton(item, "separated", "Confirmar produto encontrado", "OK", "Encontrado", done, hasSeparator) +
          separationButton(item, "missing", "Confirmar produto não encontrado", "X", "Não encontrado", done, hasSeparator) +
          separationButton(item, "substituted", "Substituir produto", "↔", "Substituir", done, hasSeparator) + "</div>" +
        replacementSearch +
      "</article>";
    }).join("");
    $("separation-items").querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
    $("confirm-separation").disabled = state.busy || totalCount === 0 || doneCount !== totalCount || !separation.separatorKey;
  }

  async function openSeparation(id) {
    $("separation-message").textContent = "";
    $("separation-items").innerHTML = "<p class='admin-muted'>Carregando produtos…</p>";
    $("separation-total-value").textContent = "—";
    $("order-separation-dialog").showModal();
    try {
      await loadSeparation(id);
    } catch (error) {
      $("separation-message").textContent = error.message || "Não foi possível abrir a separação.";
    }
  }

  function openReplacementSearch(itemId) {
    if (!state.separation || state.busy) return;
    if (state.replacementSearch && state.replacementSearch.timer) window.clearTimeout(state.replacementSearch.timer);
    state.replacementSearch = { itemId: String(itemId), query: "", requestId: 0, timer: 0 };
    renderSeparation();
    const input = Array.from($("separation-items").querySelectorAll("[data-replacement-query]"))
      .find((node) => node.dataset.replacementQuery === String(itemId));
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "nearest" });
    }
  }

  function replacementResultsNode(itemId) {
    return Array.from($("separation-items").querySelectorAll("[data-replacement-results]"))
      .find((node) => node.dataset.replacementResults === String(itemId));
  }

  async function searchReplacementProducts(itemId, query) {
    const search = state.replacementSearch;
    if (!search || search.itemId !== String(itemId)) return;
    const term = String(query || "").trim();
    const requestId = ++search.requestId;
    const resultsNode = replacementResultsNode(itemId);
    if (!resultsNode) return;
    if (term.length < 2) {
      resultsNode.innerHTML = "<p>Digite pelo menos 2 caracteres.</p>";
      return;
    }
    resultsNode.innerHTML = "<p>Buscando produtos…</p>";
    try {
      const result = await api("GET", "products", { q: term, status: "active", segment: "substitution", limit: 20 });
      if (!state.replacementSearch || state.replacementSearch.itemId !== String(itemId) || state.replacementSearch.requestId !== requestId) return;
      const current = state.separation && state.separation.items.find((row) => String(row.id) === String(itemId));
      const products = (Array.isArray(result.products) ? result.products : [])
        .filter((product) => String(product.id) !== String(current && current.product_id) && Number(product.stock) > 0);
      if (!products.length) {
        resultsNode.innerHTML = "<p>Nenhum produto ativo com estoque encontrado.</p>";
        return;
      }
      resultsNode.innerHTML = products.map((product) => {
        const productPrice = product.is_offer === true && product.offer_price != null ? product.offer_price : product.price;
        const stock = Number(product.stock);
        return "<button type='button' class='replacement-option' role='option' data-replacement-choice='1' data-order-item-id='" + esc(itemId) + "' data-product-id='" + esc(product.id) + "' data-product-name='" + esc(product.name || "Produto") + "'>" +
          "<img src='" + esc(product.image_url || "../img/logoantonia5.png") + "' alt='' loading='lazy'>" +
          "<span><strong>" + esc(product.name || "Produto") + "</strong><small>" + esc(product.brand || "") + " · estoque " + esc(Number.isFinite(stock) ? stock.toLocaleString("pt-BR") : "—") + " · " + esc(money(productPrice)) + "</small></span>" +
          "<b>Usar</b></button>";
      }).join("");
      resultsNode.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
    } catch (error) {
      if (state.replacementSearch && state.replacementSearch.requestId === requestId && resultsNode.isConnected) {
        resultsNode.innerHTML = "<p class='form-message'>" + esc(error.message || "Não foi possível buscar produtos.") + "</p>";
      }
    }
  }

  function scheduleReplacementSearch(input) {
    const search = state.replacementSearch;
    if (!search || search.itemId !== input.dataset.replacementQuery) return;
    search.query = input.value;
    search.requestId += 1;
    if (search.timer) window.clearTimeout(search.timer);
    const itemId = search.itemId;
    const query = search.query;
    search.timer = window.setTimeout(() => searchReplacementProducts(itemId, query), 220);
  }

  async function useReplacement(itemId, productId, productName) {
    const separation = state.separation;
    if (!separation || state.busy || !separation.separatorKey) return;
    state.busy = true;
    renderSeparation();
    $("separation-message").textContent = "Registrando substituição e reservando estoque…";
    try {
      await api("POST", "order_separation_item", {
        order_id: separation.orderId,
        order_item_id: itemId,
        state: "substituted",
        replacement_product_id: productId,
        expected_order_updated_at: separation.orderUpdatedAt,
        separator_key: separation.separatorKey
      });
      state.replacementSearch = null;
      await loadSeparation(separation.orderId, { preserveScroll: true });
      $("separation-message").textContent = "Produto substituído por " + productName + ". O original foi inativado na vitrine e o valor original foi mantido.";
    } catch (error) {
      $("separation-message").textContent = error.message || "Não foi possível substituir o produto.";
      try { await loadSeparation(separation.orderId, { preserveScroll: true }); } catch (_) {}
    } finally {
      state.busy = false;
      renderSeparation();
      if (state.replacementSearch) searchReplacementProducts(state.replacementSearch.itemId, state.replacementSearch.query);
    }
  }

  async function deleteOrder(id) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order) return;
    if (!window.confirm("Excluir o pedido " + orderNumber(order) + "? Ele será cancelado e removido das listas. O histórico será preservado.")) return;
    // O motivo é opcional, mas fica gravado no pedido junto com quem cancelou.
    const reason = window.prompt("Motivo do cancelamento (opcional). Ex.: cliente desistiu, pedido duplicado, sem estoque.", "");
    if (reason === null) return;
    state.deletingOrderId = String(id);
    renderList();
    try {
      await api("POST", "order_cancel", { order_id: id, reason: String(reason).trim().slice(0, 200) });
      toast("Pedido " + orderNumber(order) + " excluído da operação.");
      await loadOrders();
    } catch (error) {
      toast(error.message || "Não foi possível excluir o pedido.");
    } finally {
      state.deletingOrderId = "";
      renderList();
    }
  }

  async function confirmOrder(id) {
    if (!window.confirm("Confirmar o pedido e enviá-lo para Separar?")) return;
    try {
      await api("POST", "order_confirm", { order_id: id });
      toast("Pedido confirmado e enviado para Separar.");
      setStage("separating");
    } catch (error) {
      toast(error.message || "Não foi possível confirmar o pedido.");
    }
  }

  async function chooseSeparator(key) {
    if (!state.separation || !key || state.busy) return;
    state.busy = true;
    renderSeparation();
    $("separation-message").textContent = "Salvando responsável…";
    try {
      await api("POST", "order_set_separator", { order_id: state.separation.orderId, separator_key: key });
      await loadSeparation(state.separation.orderId);
      $("separation-message").textContent = "";
    } catch (error) {
      $("separation-message").textContent = error.message || "Não foi possível salvar o separador.";
      $("order-separator").value = state.separatorKey;
    } finally {
      state.busy = false;
      renderSeparation();
    }
  }

  async function markItem(id, itemState) {
    const separation = state.separation;
    if (!separation || state.busy || !separation.separatorKey) {
      $("separation-message").textContent = "Selecione o separador antes de conferir os produtos.";
      return;
    }
    const previous = separation.items.find((row) => String(row.id) === String(id));
    const wasChecked = Boolean(previous && ["separated", "missing", "substituted"].includes(previous.state));
    state.busy = true;
    renderSeparation();
    $("separation-message").textContent = "Salvando conferência…";
    try {
      await api("POST", "order_separation_item", {
        order_id: separation.orderId,
        order_item_id: id,
        state: itemState,
        change: wasChecked,
        expected_order_updated_at: separation.orderUpdatedAt,
        separator_key: separation.separatorKey
      });
      await loadSeparation(separation.orderId, { preserveScroll: true });
      $("separation-message").textContent = itemState === "separated"
        ? (wasChecked ? "Corrigido: produto encontrado." : "Produto marcado como encontrado.")
        : (wasChecked ? "Corrigido: produto não encontrado." : "Produto marcado como não encontrado e inativado na vitrine.");
    } catch (error) {
      $("separation-message").textContent = error.message || "Não foi possível salvar a conferência.";
      try { await loadSeparation(separation.orderId, { preserveScroll: true }); } catch (_) {}
    } finally {
      state.busy = false;
      renderSeparation();
    }
  }

  // Imprime direto: "label" = etiquetas 10x15, "ticket" = pedido 80 mm. Lança erro se não conseguir.
  async function printKinds(orderId, kinds) {
    const thermal = window.DonaThermalPrint;
    if (!thermal) throw new Error("Impressão direta indisponível. Atualize a página (Ctrl+F5).");
    if (kinds.some((kind) => !thermal.isConfigured(kind))) throw new Error("Escolha as impressoras em \"Impressoras\" antes de imprimir.");
    const detail = await api("GET", "order_detail", { order_id: orderId });
    const order = detail.order || {};
    const info = { number: orderNumber(order), createdAt: date(order.created_at), delivery: scheduledDate(order), payment: paymentName(order) };
    if (kinds.includes("label")) await window.DonaOrderLabels.printDirect(detail);
    if (kinds.includes("ticket")) await thermal.printTicket(detail, info);
  }

  // Botões da lista: imprimem sem abrir o pedido.
  async function printOrderDocs(orderId, which, button) {
    const thermal = window.DonaThermalPrint;
    const kinds = which === "both" ? ["label", "ticket"] : [which];
    if (thermal && kinds.some((kind) => !thermal.isConfigured(kind))) { toast("Escolha as impressoras em \"Impressoras\" antes de imprimir."); thermal.openSettings(); return false; }
    const original = button ? button.textContent : "";
    if (button) { button.disabled = true; button.textContent = "Imprimindo…"; }
    try {
      await printKinds(orderId, kinds);
      if (button) button.textContent = "Enviado ✓";
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Não foi possível imprimir.");
      if (button) button.textContent = original;
      return false;
    } finally {
      if (button) window.setTimeout(() => { button.disabled = false; button.textContent = original; }, 1500);
    }
  }

  // Estação de impressão: este computador imprime sozinho tudo que a fila pedir (separação concluída em qualquer aparelho).
  const STATION_KEY = "dona-print-station-v1";
  const stationState = { timer: null, busy: false };
  function stationEnabled() { try { return localStorage.getItem(STATION_KEY) === "on"; } catch { return false; } }
  async function stationTick() {
    if (stationState.busy || !stationEnabled()) return;
    const app = $("admin-app");
    if (!app || app.hidden) return;
    stationState.busy = true;
    try {
      const claim = await api("POST", "print_jobs_claim", { station: "loja", limit: 6 });
      for (const job of claim.jobs || []) {
        try {
          await printKinds(job.order_id, [job.kind]);
          await api("POST", "print_jobs_finish", { id: job.id, status: "done" });
        } catch (error) {
          try { await api("POST", "print_jobs_finish", { id: job.id, status: "failed", error: error instanceof Error ? error.message : "falha" }); } catch (_) {}
        }
      }
    } catch (_) {
      // sem sessão ou sem rede: tenta de novo no próximo ciclo
    } finally {
      stationState.busy = false;
    }
  }
  function syncStation() {
    if (stationState.timer) { window.clearInterval(stationState.timer); stationState.timer = null; }
    if (stationEnabled()) { stationState.timer = window.setInterval(stationTick, 5000); stationTick(); }
  }
  window.addEventListener("dona-print-station-changed", syncStation);
  window.addEventListener("storage", (event) => { if (event.key === STATION_KEY) syncStation(); });
  syncStation();

  async function completeSeparation() {
    const separation = state.separation;
    if (!separation || state.busy) return;
    state.busy = true;
    renderSeparation();
    $("separation-message").textContent = "Atualizando pedido e estoque…";
    try {
      const result = await api("POST", "order_complete_separation", {
        order_id: separation.orderId,
        expected_order_updated_at: separation.orderUpdatedAt
      });
      const applied = result.applied || {};
      $("order-separation-dialog").close();
      state.separation = null;
      toast("Separação confirmada. Total atualizado para " + money(applied.final_total ?? (result.prepared && result.prepared.final_total) ?? result.total ?? separation.order.total ?? 0) + ".");
      setStage("expedition");
      // A etiqueta e o pedido entram na fila de impressão no servidor; a estação da loja imprime.
    } catch (error) {
      $("separation-message").textContent = error.message || "Não foi possível concluir a separação.";
      try { await loadSeparation(separation.orderId); } catch (_) {}
    } finally {
      state.busy = false;
      renderSeparation();
    }
  }

  document.querySelectorAll("[data-order-stage]").forEach((button) => button.addEventListener("click", () => setStage(button.dataset.orderStage)));
  $("orders-notice-attention").addEventListener("change", renderList);
  $("orders-reload").addEventListener("click", loadOrders);
  $("orders-search-suffix")?.addEventListener("input", (event) => {
    const input = event.currentTarget;
    const digits = String(input.value || "").replace(/\D/g, "").slice(0, 3);
    if (input.value !== digits) input.value = digits;
    state.searchSuffix = digits;
    state.visibleOrderCount = 5;
    renderList();
  });
  $("order-separator").addEventListener("change", (event) => chooseSeparator(event.target.value));
  $("confirm-separation").addEventListener("click", completeSeparation);
  $("orders-list").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-orders-more")) {
      state.visibleOrderCount += 5;
      renderList();
      return;
    }
    if (button.dataset.orderOpen) openOrder(button.dataset.orderOpen);
    if (button.dataset.orderPrint) printOrderDocs(button.dataset.orderPrintId, button.dataset.orderPrint, button);
    if (button.dataset.orderConfirm) confirmOrder(button.dataset.orderConfirm);
    if (button.dataset.orderSeparate) openSeparation(button.dataset.orderSeparate);
    if (button.dataset.orderDeliveryOpen) window.DonaDeliveryAdmin?.openForOrder(button.dataset.orderDeliveryOpen);
    if (button.hasAttribute("data-order-conversation")) {
      const openConversation = window.DonaWhatsAppConversations?.openOrderConversation;
      if (openConversation) {
        void openConversation({
          conversationId: button.dataset.orderConversation || "",
          phone: button.dataset.orderConversationPhone || "",
          orderNumber: button.dataset.orderNumber || "",
          customerName: button.dataset.orderCustomer || "",
        });
      } else toast("A sessão de conversas do WhatsApp ainda não está disponível.");
    }
    if (button.dataset.orderDelete) deleteOrder(button.dataset.orderDelete);
  });
  $("orders-list").addEventListener("change", async (event) => {
    const select = event.target.closest("[data-order-driver]");
    if (!select) return;
    if (!select.value) {
      await loadOrders();
      return;
    }
    const orderId = select.dataset.orderDriver;
    select.disabled = true;
    try {
      const saved = await window.DonaDeliveryAdmin?.assignOrder?.(orderId, select.value);
      if (!saved) throw new Error("Não foi possível atribuir o entregador.");
      toast("Entrega atribuída ao entregador.");
      await loadOrders();
    } catch (error) {
      toast(error.message || "Não foi possível atribuir o entregador.");
      await loadOrders();
    } finally {
      select.disabled = false;
    }
  });
  $("separation-items").addEventListener("click", (event) => {
    const choice = event.target.closest("[data-replacement-choice]");
    if (choice) {
      useReplacement(choice.dataset.orderItemId, choice.dataset.productId, choice.dataset.productName);
      return;
    }
    const button = event.target.closest("[data-separation-item]");
    if (!button) return;
    if (button.dataset.separationState === "substituted") openReplacementSearch(button.dataset.separationItem);
    else markItem(button.dataset.separationItem, button.dataset.separationState);
  });
  $("separation-items").addEventListener("input", (event) => {
    const input = event.target.closest("[data-replacement-query]");
    if (input) scheduleReplacementSearch(input);
  });
  document.querySelectorAll("[data-orders-close]").forEach((button) => button.addEventListener("click", () => $(button.dataset.ordersClose).close()));
  $("order-labels-open")?.addEventListener("click", () => window.DonaOrderLabels?.open(window.__donaOrderDetail));
  $("order-detail-dialog").addEventListener("click", (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  $("order-separation-dialog").addEventListener("click", (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  window.DonaOrdersAdmin = { loadOrders: loadOrders, openOrder: openOrder };
  window.setInterval(() => { if (!$("admin-view").hidden && !document.querySelector("[data-panel='orders']").hidden) loadOrders(); }, 45000);
})();

