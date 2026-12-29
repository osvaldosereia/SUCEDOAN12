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
  // Código do pedido sem pontuação, acento nem maiúscula: "DC-056" e "dc056" viram "dc056".
  const codeKey = (value) => String(value == null ? "" : value).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  function orderMatchesCode(order, key) {
    return [order.order_number, order.public_code, orderNumber(order)].map(codeKey).some((code) => code && (/^\d+$/.test(key) ? code.endsWith(key) : code.includes(key)));
  }
  const state = { stage: "new", orders: [], currentOrder: null, separation: null, busy: false, refreshTimer: 0, separatorKey: "", replacementSearch: null, deletingOrderId: "", searchCode: "", visibleOrderCount: 5, resendingOrderId: "" };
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
      (fiscal.detail ? "<small>" + esc(fiscal.detail) + "</small>" : "") + invoiceWhatsappLine(order) + "</span>";
  }

  const invoiceWhatsappDetails = {
    modelo_nota_fiscal_nao_aprovado: "aguardando a Meta aprovar o modelo da nota",
    danfe_indisponivel: "o PDF da nota ainda não está disponível no Bling",
    sem_telefone: "o cliente não tem WhatsApp cadastrado",
  };

  function invoiceWhatsappLine(order) {
    const info = order.invoice_whatsapp;
    if (!info || order.fiscal_status?.state !== "ok") return "";
    const reason = info.detail ? (invoiceWhatsappDetails[info.detail] || info.detail) : "";
    if (info.status === "sent") return "<small class='order-invoice-wa is-ok'>Nota enviada ao cliente pelo WhatsApp" + (info.sent_at ? " em " + esc(new Date(info.sent_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })) : "") + "</small>";
    if (info.status === "failed") return "<small class='order-invoice-wa is-bad'>Não consegui enviar a nota pelo WhatsApp" + (reason ? ": " + esc(reason) : "") + "</small>";
    if (info.status === "sending") return "<small class='order-invoice-wa'>Enviando a nota pelo WhatsApp… se passar de 10 minutos, confira antes de reenviar.</small>";
    if (info.status === "skipped") return "<small class='order-invoice-wa is-bad'>Nota não enviada pelo WhatsApp" + (reason ? ": " + esc(reason) : "") + "</small>";
    return "<small class='order-invoice-wa'>Nota na fila para o WhatsApp do cliente" + (reason ? " (" + esc(reason) + ")" : "") + "</small>";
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

  function receivedNoticeLine(notice) {
    return notice?.status === "pending"
      ? "<span class='notice-pending'><strong>Pedido recebido</strong> Ainda não enviado ao cliente</span>"
      : renderWhatsAppNoticeLine("Pedido recebido", notice);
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
    const lines = [receivedNoticeLine(notices.received)];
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
    const lines = [receivedNoticeLine(notices.received)];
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

  // Pedido com várias cestas iguais (ou feito com código de cesta compartilhada): aparece antes dos produtos.
  function sameBaskets(order) {
    const plan = order && order.checkout_snapshot && order.checkout_snapshot.separation_plan;
    return (Array.isArray(plan) ? plan : []).map((row) => ({ name: String(row.basket_name || "Cesta"), quantity: Number(row.quantity || 1) })).filter((row) => row.quantity > 1);
  }
  function basketsMarkup(order, full) {
    const repeated = sameBaskets(order);
    const cart = order && order.checkout_snapshot && order.checkout_snapshot.cart;
    const codes = (Array.isArray(cart) ? cart : []).map((row) => row && row.share_code).filter(Boolean);
    if (!repeated.length && !codes.length) return "";
    return "<span class='order-same-baskets'>" +
      repeated.map((row) => "<strong>" + esc(row.quantity) + " CESTAS IGUAIS: " + esc(row.name) + "</strong>").join("") +
      (repeated.length && full ? "<span>As quantidades abaixo já somam todas as cestas.</span>" : "") +
      codes.map((code) => "<span>Cesta compartilhada, código " + esc(code) + "</span>").join("") + "</span>";
  }

  function renderList() {
    const list = $("orders-list");
    const status = $("orders-status");
    const attentionOnly = $("orders-notice-attention")?.checked === true;
    const stageOrders = state.stage === "expedition"
      ? state.orders.filter((order) => ["ready", "out_for_delivery"].includes(String(order.status || "")) && !order.delivery_failure_case)
      : state.orders;
    const searchCode = String(state.searchCode || "");
    if (searchCode && searchCode.length < 3) {
      status.textContent = "Digite pelo menos 3 letras ou números do código do pedido.";
      list.innerHTML = "";
      return;
    }
    const searchedOrders = searchCode
      ? stageOrders.filter((order) => orderMatchesCode(order, searchCode))
      : stageOrders;
    const visibleOrders = attentionOnly ? searchedOrders.filter(orderHasWhatsAppAttention) : searchedOrders;
    const cardsToRender = visibleOrders.slice(0, state.visibleOrderCount);
    status.textContent = visibleOrders.length
      ? "Mostrando " + cardsToRender.length + " de " + visibleOrders.length + (attentionOnly ? " pedidos para conferir no WhatsApp." : " pedidos.")
      : searchCode
        ? "Nenhum pedido encontrado com este código."
        : attentionOnly ? "Nenhum pedido exige conferência dos avisos de WhatsApp." : "Nenhum pedido nesta etapa.";
    list.innerHTML = cardsToRender.map((order) => {
      const delivered = state.stage === "delivered";
      const notDelivered = state.stage === "not_delivered";
      const action = state.stage === "new"
        ? "<button class='button button-primary order-action' type='button' data-order-confirm='" + esc(order.id) + "'>Confirmar</button>"
        : state.stage === "separating"
          ? "<button class='button button-primary order-action' type='button' data-order-separate='" + esc(order.id) + "'>SEPARAR</button>"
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
      const adjustable = ["storefront_received", "received", "confirmed", "processing", "ready"].includes(String(order.status || ""))
        && !delivered && !notDelivered && order.fiscal_status?.state !== "ok";
      const valueActions = (order.fiscal_status?.can_resend
          ? "<button class='button button-primary order-resend-bling' type='button' data-order-resend='" + esc(order.id) + "'" + (state.resendingOrderId === order.id ? " disabled" : "") + ">" + (state.resendingOrderId === order.id ? "Enviando…" : (order.fiscal_status.resend_label || "Reenviar ao Bling")) + "</button>"
          : "")
        + (adjustable ? "<button class='button button-outline order-adjust-value' type='button' data-order-adjust='" + esc(order.id) + "'>Ajustar valor</button>" : "");
      const invoiceAction = order.fiscal_status?.state === "ok" && state.stage !== "new"
        ? "<button class='button button-outline order-invoice-wa-send' type='button' data-order-invoice-wa='" + esc(order.id) + "'>" + (order.invoice_whatsapp?.status === "sent" ? "Reenviar nota no WhatsApp" : "Enviar nota no WhatsApp") + "</button>"
        : "";
      const pendingList = pendingReplacements(order);
      const messageStatus = String(order.whatsapp_notices?.received?.status || "");
      const messageSent = ["accepted", "sent", "awaiting_delivery", "delivered", "read"].includes(messageStatus);
      const messageAction = ["new", "separating", "expedition"].includes(state.stage) && messageStatus && messageStatus !== "unrecorded"
        ? "<button class='button " + (messageSent ? "button-outline" : "button-primary") + " order-send-customer' type='button' data-order-send-customer='" + esc(order.id) + "' data-resend='" + (messageSent ? "1" : "") + "'>" + (messageSent ? "Reenviar pedido ao cliente" : "Enviar pedido ao cliente") + "</button>"
        : "";
      const editItemsAction = ["storefront_received", "received", "confirmed"].includes(String(order.status || "")) && !order.bling_order_id
        ? "<button class='button button-outline order-edit-items' type='button' data-order-edit-items='" + esc(order.id) + "'>Editar produtos</button>"
        : "";
      const pendingBlock = pendingList.length
        ? "<span class='order-card-pending'><span>PRODUTOS PARA SUBSTITUIR (" + pendingList.length + ")</span>" +
          pendingList.slice(0, 6).map((item) => "<strong>" + esc(item.quantity) + "x " + esc(item.name) + " <small>" + (item.reason === "inactive" ? "inativo" : "sem estoque") + "</small></strong>").join("") +
          (pendingList.length > 6 ? "<small>e mais " + (pendingList.length - 6) + "…</small>" : "") + "</span>"
        : "";
      const autoSwaps = state.stage === "new" ? automaticSwaps(order) : [];
      const swapsBlock = autoSwaps.length
        ? "<span class='order-card-pending order-card-swaps'><span>TROCADOS AUTOMATICAMENTE (" + autoSwaps.length + ")</span>" +
          autoSwaps.map((item) => "<strong>" + esc(item.quantity) + "x " + esc(item.replaced) + " → " + esc(item.by) + "</strong>").join("") + "</span>"
        : "";
      const pendingAction = pendingList.length
        ? "<button class='button button-primary order-pending-open' type='button' data-order-pending='" + esc(order.id) + "'>Substituir produtos</button>"
        : "";
      const duplicateAction = ["expedition", "delivered"].includes(state.stage)
        ? "<button class='button button-outline order-duplicate' type='button' data-order-duplicate='" + esc(order.id) + "'>Novo pedido igual a este</button>"
        : "";
      const printActions = "<div class='order-print-actions'><button class='button button-outline' type='button' data-order-print='label' data-order-print-id='" + esc(order.id) + "'>Etiqueta</button><button class='button button-outline' type='button' data-order-print='ticket' data-order-print-id='" + esc(order.id) + "'>Imprimir pedido</button></div>";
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
          basketsMarkup(order, false) +
          sourceChannelMarkup +
          customerPhoneMarkup +
          deliveryDetails +
          swapsBlock +
          pendingBlock +
          orderWhatsAppNoticeMarkup(order) +
          orderFiscalMarkup(order) +
          "<span class='order-card-bottom'><span>Valor do pedido</span><strong>" + esc(money(order.total)) + "</strong></span>" +
        "</button>" +
        "<div class='order-card-action'>" + action + pendingAction + editItemsAction + messageAction + valueActions + invoiceAction + duplicateAction + conversationAction + printActions + deleteAction + "</div>" +
      "</article>";
    }).join("");
    if (visibleOrders.length > cardsToRender.length) {
      list.insertAdjacentHTML("beforeend", "<button class='button button-outline orders-more-button' type='button' data-orders-more>Ver mais pedidos</button>");
    }
    if (!visibleOrders.length) {
      const emptyMessage = !state.orders.length && !searchCode && !attentionOnly
        ? "Os pedidos aparecerão aqui quando forem registrados."
        : searchCode ? "Nenhum pedido encontrado com este código."
          : attentionOnly ? "Nenhum pedido exige conferência dos avisos de WhatsApp."
            : "Nenhum pedido nesta etapa.";
      list.innerHTML = "<div class='orders-empty'>" + esc(emptyMessage) + "</div>";
    }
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
      }
      renderList();
    } catch (error) {
      status.textContent = error.message || "Não foi possível carregar os pedidos.";
      list.innerHTML = "";
    }
  }

  function setStage(stage) {
    state.stage = stage;
    state.searchCode = "";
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
        basketsMarkup(order, true) +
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
    const repeated = sameBaskets(separation.order), copies = repeated.length === 1 ? repeated[0].quantity : 1;
    $("separation-items").innerHTML = basketsMarkup(separation.order, true) + separation.items.map((item) => {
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
        "<div class='separation-item-copy'><strong>" + esc(displayName) + "</strong><span class='separation-item-quantity'>Quantidade <b>" + esc(item.quantity) + "</b>" + (copies > 1 && item.kind === "basket_mold_component" && Number(item.quantity) % copies === 0 ? " (" + esc(Number(item.quantity) / copies) + " em cada cesta)" : "") + "</span><small>" + esc(chosenLabel) + (item.state === "missing" ? " · abatido " + esc(money(item.line_total)) : "") + "</small></div>" +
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

  async function sendInvoiceWhatsapp(id, button) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order) return;
    if (order.invoice_whatsapp?.status === "sent" && !window.confirm("A nota já foi enviada ao cliente. Enviar de novo?")) return;
    if (button) button.disabled = true;
    try {
      const result = await api("POST", "order_invoice_whatsapp", { order_id: id });
      toast(result.message || "Pedido na fila.");
      await loadOrders();
    } catch (error) {
      toast(error.message || "Não foi possível enviar a nota.");
      if (button) button.disabled = false;
    }
  }

  async function resendToBling(id, createMissing) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order || state.resendingOrderId) return;
    state.resendingOrderId = String(id);
    renderList();
    try {
      const result = await api("POST", "order_resend_bling", { order_id: id, create_missing_products: createMissing === true });
      if (result.invoice_checked) {
        toast(result.message || "Nota consultada no Bling.");
      } else if (result.sent) {
        toast(result.message || "Pedido " + orderNumber(order) + " enviado ao Bling.");
      } else {
        const missing = (result.unresolved_products || []).filter((row) => row.reason === "product_not_linked");
        if (result.can_create_products && !createMissing
          && window.confirm("O Bling não aceitou o pedido porque estes produtos não têm cadastro lá:\n\n" + missing.slice(0, 8).map((row) => "• " + (row.name || row.sku)).join("\n") + "\n\nCadastrar esses produtos no Bling e reenviar o pedido?")) {
          state.resendingOrderId = "";
          await resendToBling(id, true);
          return;
        }
        toast(result.message || "O Bling não aceitou o pedido.");
      }
      await loadOrders();
    } catch (error) {
      toast(error.message || "Não foi possível reenviar ao Bling.");
    } finally {
      state.resendingOrderId = "";
      renderList();
    }
  }

  function brlToCents(text) {
    const clean = String(text || "").replace(/[^0-9,.-]/g, "");
    if (!clean) return 0;
    const normalized = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean;
    const value = Number(normalized);
    return Number.isFinite(value) ? Math.round(value * 100) : 0;
  }

  function openAdjustDialog(id) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order) return;
    const total = Math.round(Number(order.total || 0) * 100);
    let dialog = $("order-adjust-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "order-adjust-dialog";
      dialog.className = "order-adjust-dialog";
      document.body.appendChild(dialog);
    }
    dialog.innerHTML = "<form method='dialog' class='order-adjust-form'>" +
      "<h3>Ajustar valor do pedido " + esc(orderNumber(order)) + "</h3>" +
      "<p class='order-adjust-current'>Valor atual: <strong>" + esc(money(order.total)) + "</strong></p>" +
      "<div class='order-adjust-kinds' role='radiogroup'>" +
        "<label><input type='radio' name='kind' value='discount' checked> Desconto <small>entra como desconto na nota</small></label>" +
        "<label><input type='radio' name='kind' value='extra'> Acréscimo <small>entra como despesa extra na nota</small></label>" +
      "</div>" +
      "<label class='order-adjust-field'>Valor (R$)<input type='text' inputmode='decimal' name='amount' placeholder='0,00' autocomplete='off'></label>" +
      "<label class='order-adjust-field'>Motivo (opcional)<input type='text' name='reason' maxlength='160' placeholder='Ex.: cliente antigo, frete combinado'></label>" +
      "<p class='order-adjust-preview' aria-live='polite'></p>" +
      "<div class='order-adjust-actions'><button class='button button-outline' type='button' data-adjust-cancel>Cancelar</button><button class='button button-primary' type='button' data-adjust-save>Aplicar</button></div>" +
    "</form>";
    const form = dialog.querySelector("form");
    const preview = dialog.querySelector(".order-adjust-preview");
    const read = () => {
      const kind = form.elements.kind.value;
      const amount = brlToCents(form.elements.amount.value);
      const after = kind === "discount" ? total - amount : total + amount;
      return { kind, amount, after };
    };
    const refresh = () => {
      const { kind, amount, after } = read();
      preview.classList.toggle("is-error", amount > 0 && after < 0);
      preview.textContent = !amount ? "" : after < 0 ? "O desconto é maior que o valor do pedido."
        : "Novo valor: " + money(after / 100) + (order.bling_order_id || order.fiscal_status ? " (o pedido será atualizado no Bling)" : "");
    };
    form.addEventListener("input", refresh);
    form.addEventListener("submit", (event) => event.preventDefault());
    dialog.querySelector("[data-adjust-cancel]").addEventListener("click", () => dialog.close());
    dialog.querySelector("[data-adjust-save]").addEventListener("click", async (event) => {
      const { kind, amount, after } = read();
      if (!amount) { toast("Informe o valor do ajuste."); return; }
      if (after < 0) { toast("O desconto é maior que o valor do pedido."); return; }
      const saveButton = event.currentTarget;
      saveButton.disabled = true;
      saveButton.textContent = "Aplicando…";
      try {
        const result = await api("POST", "order_adjust_total", { order_id: id, kind, amount_cents: amount, reason: form.elements.reason.value.trim() });
        dialog.close();
        toast(result.message || "Valor do pedido ajustado.");
        await loadOrders();
      } catch (error) {
        toast(error.message || "Não foi possível ajustar o valor.");
        saveButton.disabled = false;
        saveButton.textContent = "Aplicar";
      }
    });
    dialog.showModal();
    form.elements.amount.focus();
  }

  // Editar os produtos do pedido: cada mudança é gravada na hora e o total é recalculado.
  async function openEditItemsDialog(id) {
    let dialog = $("order-edit-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "order-edit-dialog";
      dialog.className = "order-adjust-dialog order-pending-dialog order-edit-dialog";
      document.body.appendChild(dialog);
      dialog.addEventListener("close", () => { dialog.innerHTML = ""; loadOrders(); });
    }
    let busy = false;
    const save = async (payload) => {
      if (busy) return;
      busy = true;
      dialog.classList.add("is-saving");
      try {
        const result = await api("POST", "order_edit_item", Object.assign({ order_id: id }, payload));
        toast(result.message || "Pedido atualizado.");
      } catch (error) { toast(error.message || "Não foi possível mudar o produto."); }
      await render();
      busy = false;
      dialog.classList.remove("is-saving");
    };
    const bindSearch = (box, onChoose) => {
      const input = box.querySelector("input[type='search']");
      const results = box.querySelector(".pending-results");
      let timer = 0;
      let requestId = 0;
      input.addEventListener("input", () => {
        window.clearTimeout(timer);
        const mine = ++requestId;
        const term = input.value.trim();
        if (term.length < 2) { results.innerHTML = ""; return; }
        timer = window.setTimeout(async () => {
          results.innerHTML = "<p>Buscando…</p>";
          try {
            const result = await api("GET", "products", { q: term, status: "active", segment: "substitution", limit: 12 });
            if (mine !== requestId) return;
            const products = (Array.isArray(result.products) ? result.products : []).filter((product) => Number(product.stock) > 0);
            results.innerHTML = products.length ? products.map((product) => {
              const price = product.is_offer === true && product.offer_price != null ? product.offer_price : product.price;
              return "<button type='button' class='replacement-option' data-choice='" + esc(product.id) + "'>" +
                "<img src='" + esc(product.image_url || "../img/logoantonia5.png") + "' alt='' loading='lazy'>" +
                "<span><strong>" + esc(product.name || "Produto") + "</strong><small>estoque " + esc(Number(product.stock).toLocaleString("pt-BR")) + " · " + esc(money(price)) + "</small></span><b>Usar</b></button>";
            }).join("") : "<p>Nenhum produto ativo com estoque encontrado.</p>";
          } catch (error) { if (mine === requestId) results.innerHTML = "<p class='form-message'>" + esc(error.message || "Não foi possível buscar.") + "</p>"; }
        }, 280);
      });
      results.addEventListener("click", (event) => {
        const option = event.target.closest("[data-choice]");
        if (option) onChoose(option.dataset.choice);
      });
    };
    const render = async () => {
      const scroll = dialog.scrollTop;
      let result;
      try { result = await api("GET", "order_detail", { order_id: id }); }
      catch (error) {
        dialog.innerHTML = "<div class='order-adjust-form'><p class='form-message'>" + esc(error.message || "Não foi possível abrir o pedido.") + "</p><button class='button button-primary' type='button' data-edit-close>Fechar</button></div>";
        dialog.querySelector("[data-edit-close]").addEventListener("click", () => dialog.close());
        return;
      }
      const order = result.order || {};
      const items = (Array.isArray(result.items) ? result.items : []).filter((item) => item.editable);
      const waiting = pendingReplacements(order).length;
      dialog.innerHTML = "<div class='order-adjust-form'>" +
        "<h3>Editar produtos do " + esc(orderNumber(order)) + "</h3>" +
        "<p class='order-adjust-current'>Troque, mude a quantidade, retire ou inclua produtos. Cada mudança é salva na hora. Total: <strong>" + esc(money(order.total)) + "</strong></p>" +
        (waiting ? "<p class='order-adjust-current'><strong>" + waiting + " produto(s) indisponível(is)</strong> ficaram fora. Resolva em <strong>Substituir produtos</strong>, no cartão do pedido.</p>" : "") +
        "<section class='pending-item' data-edit-add><strong>Incluir produto</strong><input type='search' class='pending-search' placeholder='Buscar produto para incluir' autocomplete='off'><div class='pending-results'></div></section>" +
        items.map((item) =>
          "<section class='pending-item' data-edit-item='" + esc(item.id) + "'>" +
            "<div class='order-edit-row'><img src='" + esc(item.image_url || "../img/logoantonia5.png") + "' alt='' loading='lazy'>" +
              "<div class='order-edit-name'><strong>" + esc(item.name) + "</strong><small>" + esc(money(item.unit_price)) + " cada · " + esc(money(item.line_total)) + (item.basket_name ? " · da cesta " + esc(item.basket_name) : "") + "</small></div></div>" +
            "<div class='order-edit-actions'><label>Qtd. <input type='number' min='1' max='999' step='1' inputmode='numeric' value='" + esc(Number(item.quantity)) + "'></label>" +
              "<button class='button button-outline' type='button' data-edit-swap>Trocar</button>" +
              "<button class='button button-outline' type='button' data-edit-remove>Retirar</button></div>" +
            "<div class='order-edit-swap' hidden><input type='search' class='pending-search' placeholder='Buscar produto para colocar no lugar' autocomplete='off'><div class='pending-results'></div></div>" +
          "</section>").join("") +
        "<div class='order-adjust-actions'><button class='button button-primary' type='button' data-edit-close>Concluir</button></div></div>";
      dialog.querySelector("[data-edit-close]").addEventListener("click", () => dialog.close());
      bindSearch(dialog.querySelector("[data-edit-add]"), (productId) => save({ product_id: productId, quantity: 1 }));
      dialog.querySelectorAll("[data-edit-item]").forEach((section) => {
        const item = items.find((row) => String(row.id) === section.dataset.editItem);
        const input = section.querySelector("input[type='number']");
        input.addEventListener("change", () => {
          const quantity = Number(input.value);
          if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) { toast("Informe a quantidade de 1 a 999."); input.value = Number(item.quantity); return; }
          save({ item_id: item.id, quantity: quantity });
        });
        section.querySelector("[data-edit-swap]").addEventListener("click", () => {
          const box = section.querySelector(".order-edit-swap");
          box.hidden = !box.hidden;
          if (!box.hidden) box.querySelector("input").focus();
        });
        section.querySelector("[data-edit-remove]").addEventListener("click", () => {
          if (window.confirm("Retirar \"" + item.name + "\" do pedido?")) save({ item_id: item.id, quantity: 0 });
        });
        bindSearch(section.querySelector(".order-edit-swap"), (productId) => save({ item_id: item.id, product_id: productId, quantity: Number(item.quantity) }));
      });
      dialog.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
      dialog.scrollTop = scroll;
    };
    dialog.innerHTML = "<div class='order-adjust-form'><p class='order-adjust-current'>Carregando produtos…</p></div>";
    if (!dialog.open) dialog.showModal();
    await render();
  }

  async function sendOrderToCustomer(id, button) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order) return;
    if (pendingReplacements(order).length) { toast("Substitua os produtos indisponíveis antes de enviar o pedido ao cliente."); return; }
    const resend = button.dataset.resend === "1";
    if (!window.confirm((resend ? "Reenviar" : "Enviar") + " o pedido " + orderNumber(order) + " (" + money(order.total) + ") para o WhatsApp do cliente?")) return;
    button.disabled = true;
    button.textContent = "Enviando…";
    try {
      const result = await api("POST", "order_send_customer_message", { order_id: id, resend: resend });
      toast(result.message || "Pedido enviado ao cliente.");
    } catch (error) {
      toast(error.message || "Não foi possível enviar o pedido ao cliente.");
    }
    await loadOrders();
  }

  function openDuplicateDialog(id) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order) return;
    let dialog = $("order-duplicate-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "order-duplicate-dialog";
      dialog.className = "order-adjust-dialog";
      document.body.appendChild(dialog);
    }
    const today = new Date(Date.now() - 4 * 3600 * 1000).toISOString().slice(0, 10);
    dialog.innerHTML = "<form method='dialog' class='order-adjust-form'>" +
      "<h3>Novo pedido igual ao " + esc(orderNumber(order)) + "</h3>" +
      "<p class='order-adjust-current'>Cria um pedido novo, em <strong>Novo</strong>, com os mesmos produtos, cliente e endereço. Preços e estoque são os de hoje. Produto indisponível da cesta é trocado por um compatível.</p>" +
      "<label class='order-adjust-field'>Quantidade (multiplica todos os produtos)<input type='number' name='quantity' min='1' max='50' step='1' value='1' inputmode='numeric'></label>" +
      "<label class='order-adjust-field'>Data da entrega<input type='date' name='date' min='" + today + "' value='" + today + "'></label>" +
      "<p class='order-adjust-preview' aria-live='polite'>Depois de criar, você pode trocar, retirar ou incluir produtos. O cliente só recebe a lista quando você tocar em <strong>Enviar pedido ao cliente</strong>.</p>" +
      "<div class='order-adjust-actions'><button class='button button-outline' type='button' data-dup-cancel>Cancelar</button><button class='button button-primary' type='button' data-dup-save>Criar pedido</button></div>" +
    "</form>";
    const form = dialog.querySelector("form");
    dialog.querySelector("[data-dup-cancel]").addEventListener("click", () => dialog.close());
    dialog.querySelector("[data-dup-save]").addEventListener("click", async (event) => {
      const quantity = Math.round(Number(form.elements.quantity.value));
      const date = form.elements.date.value;
      if (!(quantity >= 1 && quantity <= 50)) { toast("Informe a quantidade de 1 a 50."); return; }
      if (!date) { toast("Escolha a data da entrega."); return; }
      const saveButton = event.currentTarget;
      saveButton.disabled = true;
      saveButton.textContent = "Criando…";
      try {
        const result = await api("POST", "order_duplicate", { order_id: id, quantity: quantity, delivery_date: date });
        dialog.close();
        toast(result.message || "Pedido criado.");
        await loadOrders();
        if (result.order_id) await openEditItemsDialog(result.order_id);
      } catch (error) {
        toast(error.message || "Não foi possível criar o pedido.");
        saveButton.disabled = false;
        saveButton.textContent = "Criar pedido";
      }
    });
    dialog.showModal();
    form.elements.quantity.focus();
    form.elements.quantity.select();
  }

  function automaticSwaps(order) {
    const list = order && order.checkout_snapshot && order.checkout_snapshot.replacements_done;
    return Array.isArray(list) ? list.filter((item) => item && item.auto === true) : [];
  }

  function pendingReplacements(order) {
    const list = order && order.checkout_snapshot && order.checkout_snapshot.pending_replacements;
    return Array.isArray(list) ? list.filter((item) => item && item.product_id) : [];
  }

  function openPendingDialog(id) {
    const order = state.orders.find((row) => String(row.id) === String(id));
    if (!order) return;
    let dialog = $("order-pending-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "order-pending-dialog";
      dialog.className = "order-adjust-dialog order-pending-dialog";
      document.body.appendChild(dialog);
      dialog.addEventListener("close", () => { dialog.innerHTML = ""; });
    }
    const render = () => {
      const current = state.orders.find((row) => String(row.id) === String(id));
      const list = current ? pendingReplacements(current) : [];
      if (!list.length) { if (dialog.open) dialog.close(); return; }
      dialog.innerHTML = "<div class='order-adjust-form'>" +
        "<h3>Substituir produtos do " + esc(orderNumber(current)) + "</h3>" +
        "<p class='order-adjust-current'>Estes produtos estão inativos ou sem estoque, então ficaram fora do pedido. Troque por outro produto ou retire da lista. Valor atual: <strong>" + esc(money(current.total)) + "</strong></p>" +
        list.map((item) =>
          "<section class='pending-item' data-pending='" + esc(item.product_id) + "'>" +
            "<div class='pending-item-head'><strong>" + esc(item.quantity) + "x " + esc(item.name) + "</strong><small>" + (item.reason === "inactive" ? "Produto inativo" : "Sem estoque (disponível " + esc(item.available || 0) + ")") + "</small></div>" +
            "<input type='search' class='pending-search' placeholder='Buscar produto para colocar no lugar' autocomplete='off'>" +
            "<div class='pending-results'></div>" +
            "<div class='pending-chosen' hidden></div>" +
            "<button class='button button-outline pending-dismiss' type='button'>Retirar da lista</button>" +
          "</section>").join("") +
        "<div class='order-adjust-actions'><button class='button button-primary' type='button' data-pending-close>Fechar</button></div></div>";
      dialog.querySelector("[data-pending-close]").addEventListener("click", () => dialog.close());
      dialog.querySelectorAll(".pending-item").forEach((section) => bindPendingItem(section, current));
    };
    const bindPendingItem = (section, current) => {
      const pendingId = section.dataset.pending;
      const entry = pendingReplacements(current).find((item) => String(item.product_id) === pendingId);
      const results = section.querySelector(".pending-results");
      const chosen = section.querySelector(".pending-chosen");
      const search = section.querySelector(".pending-search");
      let timer = 0;
      let requestId = 0;
      const refreshAfter = async (message) => { toast(message); await loadOrders(); render(); };
      section.querySelector(".pending-dismiss").addEventListener("click", async () => {
        if (!window.confirm("Retirar \"" + entry.name + "\" do pedido? Ele não será entregue nem cobrado.")) return;
        try {
          const result = await api("POST", "order_replace_pending", { order_id: id, pending_product_id: pendingId, dismiss: true });
          await refreshAfter(result.message || "Produto retirado.");
        } catch (error) { toast(error.message || "Não foi possível retirar o produto."); }
      });
      search.addEventListener("input", () => {
        window.clearTimeout(timer);
        const term = search.value.trim();
        if (term.length < 2) { results.innerHTML = ""; return; }
        timer = window.setTimeout(async () => {
          const mine = ++requestId;
          results.innerHTML = "<p>Buscando…</p>";
          try {
            const result = await api("GET", "products", { q: term, status: "active", segment: "substitution", limit: 12 });
            if (mine !== requestId) return;
            const products = (Array.isArray(result.products) ? result.products : []).filter((product) => String(product.id) !== pendingId && Number(product.stock) > 0);
            results.innerHTML = products.length ? products.map((product) => {
              const price = product.is_offer === true && product.offer_price != null ? product.offer_price : product.price;
              return "<button type='button' class='replacement-option' data-choice='" + esc(product.id) + "' data-name='" + esc(product.name || "Produto") + "' data-price='" + esc(price) + "'>" +
                "<img src='" + esc(product.image_url || "../img/logoantonia5.png") + "' alt='' loading='lazy'>" +
                "<span><strong>" + esc(product.name || "Produto") + "</strong><small>estoque " + esc(Number(product.stock).toLocaleString("pt-BR")) + " · " + esc(money(price)) + "</small></span><b>Usar</b></button>";
            }).join("") : "<p>Nenhum produto ativo com estoque encontrado.</p>";
            results.querySelectorAll("img").forEach((image) => image.addEventListener("error", () => { image.src = "../img/logoantonia5.png"; }, { once: true }));
          } catch (error) { if (mine === requestId) results.innerHTML = "<p class='form-message'>" + esc(error.message || "Não foi possível buscar.") + "</p>"; }
        }, 280);
      });
      results.addEventListener("click", (event) => {
        const option = event.target.closest("[data-choice]");
        if (!option) return;
        results.innerHTML = "";
        chosen.hidden = false;
        chosen.innerHTML = "<p>Trocar por <strong>" + esc(option.dataset.name) + "</strong> (" + esc(money(option.dataset.price)) + " cada)</p>" +
          "<label class='order-adjust-field'>Quantidade<input type='number' class='pending-qty' min='1' max='999' step='1' value='" + esc(entry.quantity) + "'></label>" +
          "<button class='button button-primary pending-confirm' type='button'>Trocar produto</button>";
        chosen.querySelector(".pending-confirm").addEventListener("click", async (clickEvent) => {
          const button = clickEvent.currentTarget;
          button.disabled = true;
          try {
            const result = await api("POST", "order_replace_pending", {
              order_id: id, pending_product_id: pendingId, replacement_product_id: option.dataset.choice,
              quantity: Math.round(Number(chosen.querySelector(".pending-qty").value)),
            });
            await refreshAfter(result.message || "Produto trocado.");
          } catch (error) { toast(error.message || "Não foi possível trocar o produto."); button.disabled = false; }
        });
      });
    };
    render();
    if (!dialog.open) dialog.showModal();
  }

  async function confirmOrder(id) {
    const pendingOrder = state.orders.find((row) => String(row.id) === String(id));
    const pendingCount = pendingOrder ? pendingReplacements(pendingOrder).length : 0;
    if (pendingCount && !window.confirm("Este pedido tem " + pendingCount + " produto(s) inativo(s) ou sem estoque ainda sem substituição. Eles NÃO serão entregues nem cobrados. Confirmar mesmo assim?")) return;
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

  // Imprime direto: "label" = etiquetas, "ticket" = pedido (uma folha), em 10x15 ou A5 conforme "Impressoras". Lança erro se não conseguir.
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
    state.searchCode = codeKey(input.value).slice(0, 12);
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
    if (button.dataset.orderResend) resendToBling(button.dataset.orderResend);
    if (button.dataset.orderAdjust) openAdjustDialog(button.dataset.orderAdjust);
    if (button.dataset.orderDuplicate) openDuplicateDialog(button.dataset.orderDuplicate);
    if (button.dataset.orderPending) openPendingDialog(button.dataset.orderPending);
    if (button.dataset.orderEditItems) openEditItemsDialog(button.dataset.orderEditItems);
    if (button.dataset.orderSendCustomer) sendOrderToCustomer(button.dataset.orderSendCustomer, button);
    if (button.dataset.orderInvoiceWa) sendInvoiceWhatsapp(button.dataset.orderInvoiceWa, button);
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
  window.DonaOrdersAdmin = { loadOrders: loadOrders, openOrder: openOrder, api: api };
  window.setInterval(() => { if (!$("admin-view").hidden && !document.querySelector("[data-panel='orders']").hidden) loadOrders(); }, 45000);
})();

