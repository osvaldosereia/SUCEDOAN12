import { buildMapsHref, buildWazeHref, deliveryNoticeFailureMessage, driverRouteSummary, movePlannedStop, paidAheadLabel, pickFocusStop } from "../admin/delivery-domain.mjs?v=5";
import { compressPhoto } from "./driver-photo.mjs?v=1";

(() => {
  "use strict";
  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const endpoint = base + "/functions/v1/delivery-ops-v1";
  const TOKEN_KEY = "dona-antonia-delivery-driver-token";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const money = (value) => Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const state = {
    token: "", driver: null, runs: [], busy: false, focusStopId: "",
    dialogStop: null, locationCapture: null, photos: {}, previews: {},
    toastTimer: 0, notifiedStops: new Set(), rescheduled: {}, eta: {}, askedLocation: {},
  };

  // ---------- acesso e chamadas ----------
  function tokenFromHash() {
    const hash = String(window.location.hash || "").replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const token = params.get("token") || params.get("t") || hash;
    return /^[A-Za-z0-9_-]{40,60}$/.test(token) ? token : "";
  }

  function setAccessState(title, message, retry = false) {
    $("driver-access").hidden = false;
    $("driver-main").hidden = true;
    $("driver-refresh").hidden = true;
    $("driver-access-title").textContent = title;
    $("driver-access-message").textContent = message;
    $("driver-retry").hidden = !retry;
  }

  function toast(message, error = false) {
    const node = $("driver-toast");
    node.textContent = message || "";
    node.classList.toggle("is-error", error);
    node.classList.toggle("is-visible", Boolean(message));
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => { node.classList.remove("is-visible", "is-error"); }, 6000);
  }

  async function send(action, init) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    init.headers = { apikey: key, authorization: "Bearer " + state.token, ...(init.headers || {}) };
    init.cache = "no-store";
    const response = await fetch(url.toString(), init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error || "delivery_request_failed");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  const request = (action, method = "GET", payload) => send(action, method === "GET"
    ? { method }
    : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {}) });

  function upload(action, stopId, blob, filename) {
    const body = new FormData();
    body.append("stop_id", stopId);
    body.append("photo", blob, filename);
    return send(action, { method: "POST", body });
  }

  function friendlyError(code) {
    const map = {
      driver_access_invalid: "Este link não é válido. Peça um novo acesso à loja.",
      driver_access_revoked: "Este acesso foi encerrado. Peça um novo link à loja.",
      driver_run_not_found: "Esta rota não está mais disponível. Atualize a tela.",
      driver_stop_not_found: "Esta entrega não está mais na sua rota. Atualize a tela.",
      stop_not_out_for_delivery: "Esta entrega ainda não saiu ou já foi encerrada. Atualize a tela.",
      delivery_not_due: "Esta rota é de outro dia. Só dá para iniciar no dia da entrega.",
      run_not_ready_for_dispatch: "A loja ainda precisa liberar esta rota.",
      run_has_no_pending_stops: "Não há entregas pendentes nesta rota.",
      failure_reason_required: "Escolha o que aconteceu.",
      failure_note_required: "Escreva uma observação curta.",
      order_not_in_delivery: "Este pedido não está em rota. Fale com a loja.",
      invalid_location_coordinates: "Não foi possível ler o GPS. Tente de novo em local aberto.",
      invalid_location_accuracy: "Não foi possível ler a precisão do GPS. Tente de novo.",
      alternate_location_label_required: "Dê um nome curto ao ponto, por exemplo: Portão lateral.",
      primary_location_required: "Salve primeiro a localização principal do endereço.",
      saved_location_not_available: "Esse ponto não pertence a este endereço.",
      save_location_before_photo: "Salve a localização do endereço antes da foto.",
      address_photo_required: "Tire uma foto primeiro.",
      address_photo_type_invalid: "Use uma foto JPG, PNG ou WebP.",
      address_photo_empty: "A foto veio vazia. Tire outra.",
      address_photo_too_large: "A foto ficou grande demais. Tire outra.",
      address_photo_upload_failed: "Não foi possível enviar a foto. Verifique a internet e tente de novo.",
      address_photo_save_failed: "A foto foi enviada, mas não foi registrada. Tente de novo.",
      address_photo_compression_failed: "Não foi possível preparar a foto. Tire outra.",
      address_photo_decode_failed: "O celular não abriu essa imagem. Tire a foto direto pela câmera.",
      customer_address_mismatch: "O endereço não confere com o pedido. Fale com a loja.",
      route_locked: "A ordem não pode mais ser alterada depois que a rota saiu.",
      payment_method_required: "Escolha a forma de pagamento.",
      payment_already_paid_ahead: "Este pedido já foi pago antes. Não precisa trocar.",
      note_text_required: "Escreva a dica ou toque em uma pronta.",
      note_audio_too_large: "Áudio muito grande. Grave até 30 segundos.",
      note_audio_type_invalid: "Este celular gravou em um formato não aceito. Escreva a dica.",
      save_location_before_photo: "Salve primeiro o local deste endereço (botão Salvar local e foto).",
      invalid_reschedule_days: "Escolha um dia entre 1 e 5.",
      next_stop_template_disabled: "O aviso automático está pausado. Avise o cliente pelo WhatsApp.",
      next_stop_template_not_approved: "O aviso automático ainda não foi aprovado. Avise o cliente pelo WhatsApp.",
      meta_transport_not_configured: "O aviso automático não está configurado. Avise o cliente pelo WhatsApp.",
      whatsapp_account_missing: "Não achamos o WhatsApp deste pedido. Avise o cliente manualmente.",
      customer_phone_missing: "O pedido não tem WhatsApp do cliente.",
      meta_send_uncertain: "O WhatsApp não confirmou o aviso. Confira a conversa antes de repetir.",
      notification_not_retryable: "O aviso ainda está sendo confirmado. Aguarde um pouco.",
      notification_retry_limit: "Limite de tentativas atingido. Avise o cliente pelo WhatsApp.",
    };
    return map[code] || "Não foi possível concluir (" + String(code || "erro").replaceAll("_", " ") + ").";
  }

  // ---------- dados de exibição ----------
  const orderOf = (stop) => stop?.order || {};
  function orderName(stop) {
    const order = orderOf(stop);
    const customer = order.customer_snapshot || {};
    const address = order.delivery_address || stop?.address || {};
    return customer.display_name || customer.name || customer.full_name || address.customer_name || address.recipient_name || stop?.customer_name_snapshot || "Cliente";
  }
  function orderNumber(stop) {
    const order = orderOf(stop);
    return order.public_code || order.order_number || stop?.order_number_snapshot || String(stop?.order_id || "").slice(0, 8).toUpperCase();
  }
  function addressLines(stop) {
    const address = orderOf(stop).delivery_address || stop?.address_snapshot || {};
    const line1 = [address.street || address.address_line, address.number].filter(Boolean).join(", ");
    const line2 = [address.complement, address.neighborhood || address.district].filter(Boolean).join(" · ");
    return {
      main: line1 || address.raw_text || address.formatted_address || "Endereço não informado",
      sub: line2,
      reference: address.reference || "",
    };
  }
  const stopPhone = (stop) => orderOf(stop).phone_e164 || stop?.phone_snapshot || "";
  function phoneDigits(phone) {
    const digits = String(phone || "").replace(/\D/g, "");
    return digits ? (digits.startsWith("55") ? digits : "55" + digits) : "";
  }
  function phonePretty(phone) {
    const d = phoneDigits(phone).replace(/^55/, "");
    return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : d;
  }
  // Aviso para a loja (0975) com o pedido não entregue: abre o WhatsApp do entregador com a mensagem pronta.
  function askLocationHref(stop) {
    const text = `Olá! Sou o entregador da Dona Antônia, pedido ${orderNumber(stop)}. Pode me enviar sua localização (ícone de clipe › Localização) para eu chegar certinho? Obrigado!`;
    return `https://wa.me/${phoneDigits(stopPhone(stop))}?text=${encodeURIComponent(text)}`;
  }
  const STORE_PHONE = "5565998150975";
  function storeNoticeHref(stop) {
    const text = `Pedido nº ${orderNumber(stop)} NÃO foi entregue.\nCliente: ${orderName(stop)}\nTelefone: ${phonePretty(stopPhone(stop)) || "não informado"}${stop.failure_reason ? "\nMotivo: " + stop.failure_reason : ""}${state.rescheduled[stop.id] ? "\nNovo dia pedido: " + state.rescheduled[stop.id] : ""}`;
    return `https://wa.me/${STORE_PHONE}?text=${encodeURIComponent(text)}`;
  }
  const mapStop = (stop) => ({ ...stop, address: orderOf(stop).delivery_address || stop.address_snapshot });
  const totalOf = (stop) => orderOf(stop).total ?? (Number(stop.total_cents || 0) / 100);
  function paymentBadge(stop) {
    const order = orderOf(stop);
    if (order.delivery_paid_ahead === true) return `<div class="driver-pay is-paid">${esc(paidAheadLabel(order))}</div>`;
    return `<div class="driver-pay is-collect"><span>COBRAR</span><strong>${esc(money(totalOf(stop)))}</strong><small>${esc(order.payment_display || "Forma a confirmar")}</small></div>`;
  }
  function shortDate(value) {
    const date = value ? new Date(value) : null;
    return date && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date) : "";
  }
  const orderedStops = (run) => [...(run.stops || [])].sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0));
  function findStop(stopId) {
    for (const run of state.runs) {
      const stop = (run.stops || []).find((item) => item.id === stopId);
      if (stop) return { run, stop };
    }
    return { run: null, stop: null };
  }

  // ---------- telas ----------
  function renderFocus(run, stop) {
    const lines = addressLines(stop);
    const phone = phoneDigits(stopPhone(stop));
    const maps = buildMapsHref(mapStop(stop));
    const waze = buildWazeHref(mapStop(stop));
    const photo = stop.address_photo?.url
      ? `<a class="driver-facade" href="${esc(stop.address_photo.url)}" target="_blank" rel="noopener"><img src="${esc(stop.address_photo.url)}" alt="Foto da frente da casa" loading="lazy"><span>Frente da casa${stop.address_photo.captured_at ? " · " + esc(shortDate(stop.address_photo.captured_at)) : ""}</span></a>`
      : "";
    const location = stop.destination_confidence === "confirmed"
      ? `<span class="driver-tag is-ok">📍 Localização confirmada${stop.destination_label ? " · " + esc(stop.destination_label) : ""}</span>`
      : maps ? `<span class="driver-tag is-ok">📍 Localizador do cliente</span>`
        : `<span class="driver-tag is-warn">📍 Sem localizador do cliente. Peça no WhatsApp.</span>`;
    const notified = state.notifiedStops.has(stop.id);
    return `<article class="driver-card driver-focus" data-stop="${esc(stop.id)}">
      <div class="driver-focus-top"><span class="driver-seq">${esc(stop.sequence || "•")}</span><div><p class="driver-eyebrow">PRÓXIMA ENTREGA · PEDIDO ${esc(orderNumber(stop))}</p><h2>${esc(orderName(stop))}</h2></div></div>
      ${phone ? `<a class="driver-phone-big" href="tel:+${esc(phone)}">📞 ${esc(phonePretty(stopPhone(stop)))}</a>` : ""}
      ${paymentBadge(stop)}
      ${orderOf(stop).delivery_paid_ahead === true ? "" : `<button class="driver-link" type="button" data-open-pay="${esc(stop.id)}">💳 Trocar forma de pagamento</button>`}
      <p class="driver-address"><strong>${esc(lines.main)}</strong>${lines.sub ? `<span>${esc(lines.sub)}</span>` : ""}${lines.reference ? `<span class="driver-reference">Referência: ${esc(lines.reference)}</span>` : ""}</p>
      ${location}
      ${photo}
      ${notesBlock(stop)}
      <div class="driver-quick">
        ${maps ? `<a class="driver-quick-btn is-primary" href="${esc(maps)}" target="_blank" rel="noopener"><b>🧭</b>Abrir no Maps</a>`
          : phone ? (state.askedLocation[stop.id]
            ? `<button class="driver-quick-btn" type="button" disabled><b>✓</b>Localização pedida</button>`
            : `<button class="driver-quick-btn is-primary" type="button" data-ask-location="${esc(stop.id)}"><b>📍</b>Pedir localização</button>`) : ""}
        ${waze ? `<a class="driver-quick-btn" href="${esc(waze)}" target="_blank" rel="noopener"><b>🚗</b>Waze</a>` : ""}
        ${phone ? `<a class="driver-quick-btn" href="tel:+${esc(phone)}"><b>📞</b>Ligar</a>` : ""}
        ${phone ? `<a class="driver-quick-btn" href="https://wa.me/${esc(phone)}" target="_blank" rel="noopener"><b>💬</b>WhatsApp</a>` : ""}
      </div>
      ${etaBlock(stop, notified)}
      ${itemsList(stop)}
      <button class="driver-link" type="button" data-open-address="${esc(stop.id)}">📍 Salvar local e foto da frente da casa</button>
      <div class="driver-focus-actions">
        <button class="driver-button driver-button-danger-outline" type="button" data-open-fail="${esc(stop.id)}">Ocorrência</button>
        <button class="driver-button driver-button-success" type="button" data-open-deliver="${esc(stop.id)}">Entreguei ✓</button>
      </div>
    </article>`;
  }

  function itemsList(stop) {
    const items = Array.isArray(orderOf(stop).items) ? orderOf(stop).items : [];
    if (!items.length) return "";
    return `<details class="driver-items"><summary>Itens do pedido (${items.length})</summary><ul>${items.map((item) => `<li>${esc(item.quantity)} × ${esc(item.name)}</li>`).join("")}</ul></details>`;
  }

  function renderStopRow(run, stop, index, list) {
    const lines = addressLines(stop);
    const status = stop.status;
    const tag = status === "delivered" ? `<span class="driver-state is-done">ENTREGUE</span>`
      : status === "failed" ? `<span class="driver-state is-failed">NÃO ENTREGUE</span>`
        : status === "cancelled" ? `<span class="driver-state">Cancelada</span>` : "";
    const canSort = run.status === "planned" && !run.loading_started_at && !run.loaded_at && status === "planned";
    const sort = canSort
      ? `<div class="driver-sort"><button type="button" aria-label="Subir" data-sort="-1" data-run="${esc(run.id)}" data-stop-id="${esc(stop.id)}" ${index === 0 ? "disabled" : ""}>↑</button><button type="button" aria-label="Descer" data-sort="1" data-run="${esc(run.id)}" data-stop-id="${esc(stop.id)}" ${index === list.length - 1 ? "disabled" : ""}>↓</button></div>`
      : "";
    const pick = run.status === "dispatched" && status === "out_for_delivery"
      ? `<button class="driver-chip-button" type="button" data-focus="${esc(stop.id)}">Ir para esta</button>`
      : "";
    const pay = status === "delivered" ? "Recebido " + money(totalOf(stop)) : orderOf(stop).delivery_paid_ahead === true ? "Pago" : "Cobrar " + money(totalOf(stop));
    const notice = status === "failed" ? `<a class="driver-chip-button" href="${esc(storeNoticeHref(stop))}" target="_blank" rel="noopener">Avisar a loja</a>` : "";
    return `<li class="driver-row is-${esc(status)}">
      <span class="driver-seq is-small">${esc(stop.sequence || index + 1)}</span>
      <div class="driver-row-copy"><strong>${esc(orderName(stop))}</strong><span>${esc(lines.main)}${lines.sub ? " · " + esc(lines.sub) : ""}</span><small>Pedido ${esc(orderNumber(stop))} · ${esc(pay)}${stop.failure_reason ? " · " + esc(stop.failure_reason) : ""}</small></div>
      <div class="driver-row-side">${tag}${pick}${notice}${sort}</div>
    </li>`;
  }

  function renderRun(run) {
    const stops = orderedStops(run).filter((stop) => stop.status !== "cancelled");
    const focus = pickFocusStop(run, state.focusStopId);
    const open = stops.filter((stop) => ["planned", "out_for_delivery"].includes(stop.status) && stop.id !== focus?.id);
    const closed = stops.filter((stop) => ["delivered", "failed"].includes(stop.status));
    let head = "";
    if (run.status === "planned") {
      head = `<div class="driver-card driver-start">
        <p class="driver-eyebrow">ROTA DE ${esc(/^\d{4}-\d{2}-\d{2}$/.test(run.service_date || "") ? run.service_date.split("-").reverse().join("/") : "HOJE")}</p>
        <h2>${stops.length} entrega${stops.length === 1 ? "" : "s"} para fazer</h2>
        <p>Confira a carga e a ordem abaixo. Quando sair da loja, toque em Iniciar rota.</p>
        <button class="driver-button driver-button-primary" type="button" data-start-run="${esc(run.id)}">Iniciar rota</button>
      </div>`;
    } else if (run.status === "dispatched" && !focus) {
      head = `<div class="driver-card driver-done"><h2>Rota concluída 🎉</h2><p>Volte à loja para prestar contas.</p></div>`;
    } else if (run.status === "completed") {
      head = `<div class="driver-card driver-done"><h2>Rota concluída</h2><p>${closed.length} parada${closed.length === 1 ? "" : "s"} registrada${closed.length === 1 ? "" : "s"}.</p></div>`;
    }
    const pendingList = (run.status === "planned" ? stops : open);
    return `<section class="driver-run">
      ${head}
      ${focus ? renderFocus(run, focus) : ""}
      ${pendingList.length ? `<h3 class="driver-list-title">${run.status === "planned" ? "Ordem das paradas" : "Próximas paradas"} (${pendingList.length})</h3><ol class="driver-list">${pendingList.map((stop, index, list) => renderStopRow(run, stop, index, list)).join("")}</ol>` : ""}
      ${closed.length ? `<h3 class="driver-list-title">Finalizadas (${closed.length})</h3><ol class="driver-list driver-closed">${closed.map((stop, index, list) => renderStopRow(run, stop, index, list)).join("")}</ol>` : ""}
    </section>`;
  }

  function render() {
    $("driver-name").textContent = state.driver?.name || "Entregador";
    const summary = driverRouteSummary(state.runs);
    $("driver-sum-pending").textContent = String(summary.pending);
    $("driver-sum-done").textContent = String(summary.delivered);
    $("driver-sum-failed").textContent = String(summary.failed);
    $("driver-sum-collect").textContent = money(summary.toCollectCents / 100);
    const progress = summary.total ? Math.round(((summary.delivered + summary.failed) / summary.total) * 100) : 0;
    $("driver-progress-bar").style.width = progress + "%";
    document.querySelector(".driver-progress").setAttribute("aria-valuenow", String(progress));
    const host = $("driver-routes");
    const openDetails = host.querySelector("details.driver-closed[open]") !== null;
    host.innerHTML = state.runs.length
      ? state.runs.map(renderRun).join("")
      : `<div class="driver-card driver-empty"><h2>Nenhuma rota agora</h2><p>Quando a loja montar sua rota, ela aparece aqui. A tela atualiza sozinha.</p></div>`;
    if (openDetails) host.querySelectorAll("details.driver-closed").forEach((node) => { node.open = true; });
    $("driver-status").textContent = "Atualizado às " + new Intl.DateTimeFormat("pt-BR", { timeStyle: "short" }).format(new Date());
  }

  async function refresh() {
    const data = await request("driver_session");
    state.driver = data.driver || state.driver;
    state.runs = Array.isArray(data.runs) ? data.runs : [];
    render();
  }

  async function load() {
    if (!state.token || state.busy) return;
    state.busy = true;
    try {
      await refresh();
      $("driver-access").hidden = true;
      $("driver-main").hidden = false;
      $("driver-refresh").hidden = false;
    } catch (error) {
      if (["driver_access_invalid", "driver_access_revoked"].includes(error.message)) {
        try { localStorage.removeItem(TOKEN_KEY); } catch (_) {}
        state.token = "";
      }
      if (error.status) setAccessState("Não foi possível abrir as entregas", friendlyError(error.message), Boolean(state.token));
      else if (!$("driver-main").hidden) toast("Sem internet agora. Tentando de novo em instantes.", true);
      else setAccessState("Sem conexão", "Verifique a internet e tente novamente.", true);
    } finally {
      state.busy = false;
    }
  }

  async function act(work) {
    if (state.busy) return false;
    state.busy = true;
    try { await work(); return true; }
    catch (error) { toast(friendlyError(error.message), true); return false; }
    finally { state.busy = false; }
  }

  // ---------- ações da rota ----------
  function startRun(runId) {
    if (!window.confirm("Iniciar a rota agora? Todos os pedidos desta rota passam para \"saiu para entrega\".")) return;
    act(async () => {
      await request("driver_start_run", "POST", { run_id: runId });
      await refresh();
      toast("Rota iniciada. Boa entrega!");
    });
  }

  function sortStop(runId, stopId, direction) {
    const run = state.runs.find((item) => item.id === runId);
    if (!run) return;
    act(async () => {
      const stops = movePlannedStop(run.stops, stopId, Number(direction), { runStatus: run.status, loadingStarted: Boolean(run.loading_started_at || run.loaded_at) });
      await request("driver_reorder", "POST", { run_id: runId, stop_ids: stops.map((stop) => stop.id || stop.stop_id) });
      await refresh();
    });
  }

  // Início da entrega: calcula o tempo pelo trajeto e o entregador confirma o aviso ao cliente.
  const ETA_OPTIONS = [5, 10, 15, 20, 25, 30, 40, 50, 60];
  function etaBlock(stop, notified) {
    const info = state.eta[stop.id];
    if (notified) return `<div class="driver-eta"><p class="driver-eta-note">Cliente avisado ✓</p></div>`;
    if (!info) return `<div class="driver-eta"><button class="driver-button driver-button-primary" type="button" data-start-eta="${esc(stop.id)}">Iniciar entrega</button><p class="driver-eta-note">Calcula o tempo e avisa o cliente.</p></div>`;
    if (info.loading) return `<div class="driver-eta"><p class="driver-eta-note">Calculando o tempo…</p></div>`;
    const minutes = info.minutes || 15;
    const options = [...new Set([...ETA_OPTIONS, minutes])].sort((x, y) => x - y)
      .map((value) => `<option value="${value}"${value === minutes ? " selected" : ""}>em até ${value} min</option>`).join("");
    const note = info.minutes ? `Chegada em cerca de ${minutes} min.` : "Não consegui calcular. Escolha o tempo.";
    return `<div class="driver-eta is-confirm"><p class="driver-eta-note"><strong>${esc(note)}</strong></p>
      <select data-eta-stop="${esc(stop.id)}" aria-label="Previsão de chegada">${options}</select>
      <button class="driver-button driver-button-success" type="button" data-notify="${esc(stop.id)}">Avisar o cliente</button></div>`;
  }

  // Pede a localização pelo número com a conversa mais recente; fora da janela de 24 h abre o WhatsApp do entregador.
  async function askLocation(stopId, button) {
    const { stop } = findStop(stopId);
    if (!stop || state.busy) return;
    button.disabled = true;
    state.busy = true;
    try {
      const result = await request("driver_ask_location", "POST", { stop_id: stopId });
      if (result.requested) {
        state.askedLocation[stopId] = true;
        toast(result.duplicate ? "Já pedimos a localização há pouco." : "Pedido enviado ao cliente" + (result.channel ? " pelo número " + result.channel : "") + ". Quando ele responder, toque em ↻ para atualizar.");
        render();
      } else {
        toast("Fora da janela de 24 h. Abrindo o seu WhatsApp para pedir.");
        window.open(askLocationHref(stop), "_blank", "noopener");
        button.disabled = false;
      }
    } catch (error) {
      toast(friendlyError(error.message), true);
      button.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function startEta(stopId) {
    if (state.busy || state.eta[stopId]?.loading) return;
    state.eta[stopId] = { loading: true };
    render();
    let minutes = 0;
    try {
      const position = await new Promise((resolve, reject) => {
        if (!navigator.geolocation?.getCurrentPosition) return reject(new Error("no_gps"));
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
      });
      const result = await request("driver_eta", "POST", { stop_id: stopId, latitude: position.coords.latitude, longitude: position.coords.longitude });
      minutes = Number(result.eta_minutes) || 0;
    } catch (_) { minutes = 0; }
    state.eta[stopId] = { minutes };
    render();
  }

  async function notify(stopId, button) {
    const { stop } = findStop(stopId);
    if (!stop || state.busy) return;
    const eta = Number(document.querySelector(`[data-eta-stop="${CSS.escape(stopId)}"]`)?.value || 15);
    button.disabled = true;
    button.textContent = "Enviando aviso…";
    state.busy = true;
    try {
      let result;
      try {
        result = await request("driver_next_notice", "POST", { stop_id: stopId, eta_minutes: eta });
      } catch (error) {
        if (error.message !== "notification_requires_explicit_retry" || !window.confirm("O aviso anterior falhou. Enviar de novo?")) throw error;
        result = await request("driver_next_notice", "POST", { stop_id: stopId, eta_minutes: eta, retry: true });
      }
      state.notifiedStops.add(stopId);
      toast(result.duplicate ? "Este cliente já tinha sido avisado." : `Cliente avisado: chegada em até ${eta} minutos.`);
      render();
    } catch (error) {
      toast(deliveryNoticeFailureMessage(error.message, friendlyError(error.message), false), true);
      button.disabled = error.message === "meta_accepted_status_uncertain";
      button.textContent = "Tentar avisar de novo";
    } finally {
      state.busy = false;
    }
  }

  // ---------- dicas do endereço (texto e áudio) ----------
  const NOTE_CHIPS = ["Portão azul", "Tocar a campainha", "Cão solto", "Entregar na portaria", "Casa dos fundos", "Esquina", "Ligar ao chegar"];
  function notesBlock(stop) {
    const notes = Array.isArray(stop.address_notes) ? stop.address_notes : [];
    const rows = notes.map((note) => note.kind === "audio"
      ? `<li><audio controls preload="none" src="${esc(note.audio_url)}"></audio><button class="driver-note-del" type="button" aria-label="Apagar áudio" data-note-del="${esc(note.id)}" data-note-stop="${esc(stop.id)}">×</button></li>`
      : `<li><span>📝 ${esc(note.text)}</span><button class="driver-note-del" type="button" aria-label="Apagar dica" data-note-del="${esc(note.id)}" data-note-stop="${esc(stop.id)}">×</button></li>`).join("");
    return `<div class="driver-notes"><p class="driver-field-title">Dicas do endereço</p>${rows ? `<ul class="driver-note-list">${rows}</ul>` : `<p class="driver-hint">Nenhuma dica ainda.</p>`}
      <div class="driver-note-actions"><button class="driver-button driver-button-outline" type="button" data-open-note="${esc(stop.id)}">✏️ Adicionar dica</button><button class="driver-button driver-button-outline" type="button" data-open-audio="${esc(stop.id)}">🎙️ Gravar áudio</button></div></div>`;
  }

  function openNote(stopId) {
    const { stop } = findStop(stopId);
    if (!stop) return;
    state.dialogStop = stop;
    $("driver-note-title").textContent = orderName(stop) + " · " + addressLines(stop).main;
    $("driver-note-text").value = "";
    $("driver-note-error").textContent = "";
    $("driver-note-chips").innerHTML = NOTE_CHIPS.map((chip) => `<button type="button" class="driver-chip-button" data-note-chip="${esc(chip)}">${esc(chip)}</button>`).join("");
    $("driver-note-dialog").showModal();
  }

  async function saveNote(event) {
    event.preventDefault();
    const stop = state.dialogStop;
    const text = $("driver-note-text").value.trim();
    if (!stop || state.busy) return;
    if (!text) return void ($("driver-note-error").textContent = "Escreva ou toque em uma dica pronta.");
    state.busy = true;
    $("driver-note-save").disabled = true;
    try {
      await request("driver_note_save", "POST", { stop_id: stop.id, text });
      $("driver-note-dialog").close();
      await refresh();
      toast("Dica salva para as próximas entregas.");
    } catch (error) {
      $("driver-note-error").textContent = friendlyError(error.message);
    } finally {
      state.busy = false;
      $("driver-note-save").disabled = false;
    }
  }

  async function deleteNote(noteId, stopId) {
    if (!window.confirm("Apagar esta dica?")) return;
    await act(async () => { await request("driver_note_delete", "POST", { stop_id: stopId, note_id: noteId }); await refresh(); });
  }

  const AUDIO_MAX_SECONDS = 30;
  const recorder = { media: null, stream: null, chunks: [], timer: 0, started: 0, blob: null, seconds: 0 };
  function audioTimerText(seconds) { return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0"); }
  function stopStream() { if (recorder.stream) recorder.stream.getTracks().forEach((track) => track.stop()); recorder.stream = null; }

  function openAudio(stopId) {
    const { stop } = findStop(stopId);
    if (!stop) return;
    state.dialogStop = stop;
    $("driver-audio-title").textContent = orderName(stop) + " · " + addressLines(stop).main;
    recorder.blob = null; recorder.seconds = 0;
    $("driver-audio-timer").textContent = "0:00";
    $("driver-audio-record").textContent = "🎙️ Gravar";
    $("driver-audio-record").hidden = false;
    $("driver-audio-preview").hidden = true;
    $("driver-audio-save").hidden = true;
    $("driver-audio-error").textContent = "";
    $("driver-audio-dialog").showModal();
  }

  async function toggleRecording() {
    const button = $("driver-audio-record");
    if (recorder.media && recorder.media.state === "recording") { recorder.media.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      $("driver-audio-error").textContent = "Este celular não permite gravar pelo navegador. Escreva a dica.";
      return;
    }
    try {
      recorder.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (_) {
      $("driver-audio-error").textContent = "Permita o microfone para gravar.";
      return;
    }
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((type) => MediaRecorder.isTypeSupported?.(type)) || "";
    recorder.chunks = [];
    recorder.media = new MediaRecorder(recorder.stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
    recorder.media.ondataavailable = (event) => { if (event.data && event.data.size) recorder.chunks.push(event.data); };
    recorder.media.onstop = () => {
      window.clearInterval(recorder.timer);
      stopStream();
      recorder.seconds = Math.max(1, Math.round((Date.now() - recorder.started) / 1000));
      recorder.blob = new Blob(recorder.chunks, { type: recorder.media.mimeType || mime || "audio/webm" });
      const preview = $("driver-audio-preview");
      if (preview.src) URL.revokeObjectURL(preview.src);
      preview.src = URL.createObjectURL(recorder.blob);
      preview.hidden = false;
      $("driver-audio-save").hidden = false;
      button.textContent = "🎙️ Gravar de novo";
    };
    recorder.started = Date.now();
    recorder.media.start();
    button.textContent = "⏹ Parar";
    $("driver-audio-preview").hidden = true;
    $("driver-audio-save").hidden = true;
    $("driver-audio-error").textContent = "";
    recorder.timer = window.setInterval(() => {
      const seconds = Math.round((Date.now() - recorder.started) / 1000);
      $("driver-audio-timer").textContent = audioTimerText(Math.min(seconds, AUDIO_MAX_SECONDS));
      if (seconds >= AUDIO_MAX_SECONDS && recorder.media.state === "recording") recorder.media.stop();
    }, 250);
  }

  async function saveAudio() {
    const stop = state.dialogStop;
    if (!stop || !recorder.blob || state.busy) return;
    state.busy = true;
    $("driver-audio-save").disabled = true;
    $("driver-audio-error").textContent = "Enviando…";
    try {
      const body = new FormData();
      body.append("stop_id", stop.id);
      body.append("audio", recorder.blob, "dica." + (recorder.blob.type.includes("mp4") ? "m4a" : "webm"));
      body.append("duration_seconds", String(Math.min(recorder.seconds, AUDIO_MAX_SECONDS)));
      await send("driver_note_audio", { method: "POST", body });
      $("driver-audio-dialog").close();
      await refresh();
      toast("Áudio salvo para as próximas entregas.");
    } catch (error) {
      $("driver-audio-error").textContent = friendlyError(error.message);
    } finally {
      state.busy = false;
      $("driver-audio-save").disabled = false;
    }
  }

  // ---------- fotos ----------
  async function pickPhoto(slot, input, preview, status) {
    const file = input.files?.[0];
    if (state.previews[slot]) URL.revokeObjectURL(state.previews[slot]);
    state.previews[slot] = "";
    state.photos[slot] = null;
    preview.hidden = true;
    if (!file) return null;
    status.textContent = "Preparando foto…";
    try {
      const blob = await compressPhoto(file);
      state.photos[slot] = blob;
      state.previews[slot] = URL.createObjectURL(blob);
      preview.src = state.previews[slot];
      preview.hidden = false;
      status.textContent = `Foto pronta (${Math.max(1, Math.round(blob.size / 1024))} KB).`;
      return blob;
    } catch (error) {
      status.textContent = friendlyError(error.message);
      return null;
    }
  }

  function clearPhoto(slot, input, preview, status) {
    if (state.previews[slot]) URL.revokeObjectURL(state.previews[slot]);
    state.previews[slot] = "";
    state.photos[slot] = null;
    input.value = "";
    preview.hidden = true;
    preview.removeAttribute("src");
    if (status) status.textContent = "";
  }

  // ---------- entregar ----------
  function openDeliver(stopId) {
    const { stop } = findStop(stopId);
    if (!stop || stop.status !== "out_for_delivery") return toast(friendlyError("stop_not_out_for_delivery"), true);
    state.dialogStop = stop;
    const order = orderOf(stop);
    const prepaid = order.delivery_paid_ahead === true;
    $("driver-deliver-title").textContent = "Pedido " + orderNumber(stop) + " · " + orderName(stop);
    $("driver-deliver-payment-note").innerHTML = prepaid
      ? `<strong>PAGO ADIANTADO.</strong> Não cobre o cliente.`
      : `Receba <strong>${esc(money(totalOf(stop)))}</strong> e marque a forma de pagamento.`;
    $("driver-payment-field").hidden = prepaid;
    document.querySelectorAll('input[name="driver-method"]').forEach((input) => { input.checked = false; });
    const expected = document.querySelector(`input[name="driver-method"][value="${CSS.escape(order.payment_method || "")}"]`);
    if (!prepaid && expected) expected.checked = true;
    $("driver-receiver-name").value = "";
    clearPhoto("proof", $("driver-proof-input"), $("driver-proof-preview"), $("driver-proof-status"));
    $("driver-deliver-error").textContent = "";
    $("driver-deliver-dialog").showModal();
  }

  async function confirmDeliver(event) {
    event.preventDefault();
    const stop = state.dialogStop;
    if (!stop || state.busy) return;
    const prepaid = orderOf(stop).delivery_paid_ahead === true;
    const method = prepaid ? "" : (document.querySelector('input[name="driver-method"]:checked')?.value || "");
    if (!prepaid && !method) {
      $("driver-deliver-error").textContent = friendlyError("payment_method_required");
      return;
    }
    $("driver-deliver-confirm").disabled = true;
    state.busy = true;
    try {
      if (state.photos.proof) {
        $("driver-deliver-error").textContent = "Enviando foto…";
        await upload("driver_upload_proof_photo", stop.id, state.photos.proof, "entrega.jpg");
      }
      $("driver-deliver-error").textContent = "Registrando entrega…";
      await request("driver_complete", "POST", { stop_id: stop.id, method, receiver_name: $("driver-receiver-name").value.trim() });
      $("driver-deliver-dialog").close();
      state.dialogStop = null;
      state.focusStopId = "";
      await refresh();
      toast("Entrega registrada ✓");
      if (navigator.vibrate) navigator.vibrate(80);
    } catch (error) {
      $("driver-deliver-error").textContent = friendlyError(error.message);
    } finally {
      state.busy = false;
      $("driver-deliver-confirm").disabled = false;
    }
  }

  // ---------- ocorrência ----------
  // Dia de entrega daqui a N dias úteis (sem domingo), no mesmo critério do servidor.
  function deliveryDayLabel(days) {
    const date = new Date();
    let left = days;
    while (left > 0) { date.setDate(date.getDate() + 1); if (date.getDay() !== 0) left -= 1; }
    const name = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit" }).format(date);
    return (days === 1 ? "Próximo dia de entrega · " : `Daqui a ${days} dias de entrega · `) + name;
  }

  function openPay(stopId) {
    const { stop } = findStop(stopId);
    if (!stop) return;
    state.dialogStop = stop;
    $("driver-pay-title").textContent = "Pedido " + orderNumber(stop) + " · " + orderName(stop);
    document.querySelectorAll('input[name="driver-pay-method"]').forEach((input) => { input.checked = input.value === orderOf(stop).payment_method; });
    $("driver-pay-error").textContent = "";
    $("driver-pay-dialog").showModal();
  }

  async function confirmPay(event) {
    event.preventDefault();
    const stop = state.dialogStop;
    const method = document.querySelector('input[name="driver-pay-method"]:checked')?.value || "";
    if (!stop || state.busy) return;
    if (!method) return void ($("driver-pay-error").textContent = friendlyError("payment_method_required"));
    state.busy = true;
    $("driver-pay-confirm").disabled = true;
    try {
      await request("driver_set_payment", "POST", { stop_id: stop.id, method });
      $("driver-pay-dialog").close();
      await refresh();
      toast("Forma de pagamento atualizada.");
    } catch (error) {
      $("driver-pay-error").textContent = friendlyError(error.message);
    } finally {
      state.busy = false;
      $("driver-pay-confirm").disabled = false;
    }
  }

  async function removeFacade() {
    const stop = state.dialogStop;
    if (!stop || state.busy || !window.confirm("Remover a foto da frente da casa?")) return;
    const ok = await act(async () => {
      await request("driver_remove_address_photo", "POST", { stop_id: stop.id });
      await refresh();
    });
    if (ok) {
      const fresh = findStop(stop.id).stop;
      if (fresh) state.dialogStop = fresh;
      syncAddress();
      toast("Foto removida.");
    }
  }

  function openFail(stopId) {
    const { stop } = findStop(stopId);
    if (!stop || stop.status !== "out_for_delivery") return toast(friendlyError("stop_not_out_for_delivery"), true);
    state.dialogStop = stop;
    $("driver-fail-title").textContent = "Pedido " + orderNumber(stop) + " · " + orderName(stop);
    document.querySelectorAll('input[name="driver-reason"]').forEach((input) => { input.checked = false; });
    $("driver-fail-note").value = "";
    clearPhoto("fail", $("driver-fail-photo-input"), $("driver-fail-photo-preview"), $("driver-fail-photo-status"));
    $("driver-fail-error").textContent = "";
    $("driver-fail-reschedule").innerHTML = `<option value="0">Decidir depois com a loja</option>` + [1, 2, 3, 4, 5].map((days) => `<option value="${days}">${esc(deliveryDayLabel(days))}</option>`).join("");
    $("driver-fail-dialog").showModal();
  }

  async function confirmFail(event) {
    event.preventDefault();
    const stop = state.dialogStop;
    if (!stop || state.busy) return;
    const reason = document.querySelector('input[name="driver-reason"]:checked')?.value || "";
    const note = $("driver-fail-note").value.trim();
    if (!reason) return void ($("driver-fail-error").textContent = friendlyError("failure_reason_required"));
    if (reason === "other" && !note) return void ($("driver-fail-error").textContent = friendlyError("failure_note_required"));
    $("driver-fail-confirm").disabled = true;
    state.busy = true;
    try {
      if (state.photos.fail) {
        $("driver-fail-error").textContent = "Enviando foto…";
        await upload("driver_upload_proof_photo", stop.id, state.photos.fail, "ocorrencia.jpg");
      }
      $("driver-fail-error").textContent = "Registrando ocorrência…";
      const rescheduleDays = Number($("driver-fail-reschedule").value || 0);
      await request("driver_fail", "POST", { stop_id: stop.id, reason_code: reason, note, ...(rescheduleDays ? { reschedule_days: rescheduleDays } : {}) });
      $("driver-fail-dialog").close();
      state.dialogStop = null;
      state.focusStopId = "";
      await refresh();
      if (rescheduleDays) state.rescheduled[stop.id] = deliveryDayLabel(rescheduleDays).split(" · ")[1];
      toast(rescheduleDays ? "Registrado. Novo dia pedido: " + deliveryDayLabel(rescheduleDays).split(" · ")[1] + ". Toque em Avisar a loja." : "Ocorrência registrada. Toque em Avisar a loja.");
    } catch (error) {
      $("driver-fail-error").textContent = friendlyError(error.message);
    } finally {
      state.busy = false;
      $("driver-fail-confirm").disabled = false;
    }
  }

  // ---------- local e foto da fachada ----------
  function openAddress(stopId) {
    const { stop } = findStop(stopId);
    if (!stop) return;
    state.dialogStop = stop;
    state.locationCapture = null;
    $("driver-address-title").textContent = orderName(stop) + " · " + addressLines(stop).main;
    $("driver-location-mode").value = "primary";
    $("driver-location-label").value = "";
    $("driver-location-capture-status").textContent = "Fique em frente ao portão e toque para capturar.";
    $("driver-location-error").textContent = "";
    $("driver-location-save").disabled = true;
    clearPhoto("facade", $("driver-address-photo-input"), $("driver-address-photo-preview"), $("driver-address-photo-status"));
    $("driver-address-photo-save").hidden = true;
    syncAddress();
    $("driver-address-dialog").showModal();
  }

  function syncAddress() {
    const stop = state.dialogStop;
    if (!stop) return;
    const hasPoint = stop.destination_latitude != null && stop.destination_longitude != null;
    $("driver-address-current").textContent = hasPoint
      ? `${stop.destination_confidence === "confirmed" ? "Localização confirmada" : "Ponto do pedido"}${stop.destination_label ? " · " + stop.destination_label : ""}${stop.destination_captured_at ? " · " + shortDate(stop.destination_captured_at) : ""}`
      : "Este endereço ainda não tem localização salva.";
    const mode = $("driver-location-mode");
    mode.querySelector('option[value="alternate"]').disabled = !stop.address_has_primary_location;
    if (mode.value === "alternate" && !stop.address_has_primary_location) mode.value = "primary";
    $("driver-location-label-field").hidden = mode.value !== "alternate";
    const saved = Array.isArray(stop.saved_locations) ? stop.saved_locations : [];
    $("driver-saved-location-section").hidden = !saved.length;
    $("driver-saved-location-select").innerHTML = `<option value="">Selecione</option>` + saved.map((item) => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join("");
    $("driver-saved-location-use").disabled = true;
    const hasAddress = Boolean(stop.customer_address_id || orderOf(stop).delivery_customer_address_id);
    $("driver-address-photo-input").disabled = !hasAddress;
    if (!hasAddress) $("driver-address-photo-status").textContent = "Salve primeiro a localização para ligar a foto ao endereço.";
    const savedPhoto = stop.address_photo;
    $("driver-address-saved-photo").hidden = !savedPhoto?.url;
    if (savedPhoto?.url) $("driver-address-saved-photo").src = savedPhoto.url;
    $("driver-address-photo-remove").hidden = !savedPhoto?.url;
    $("driver-address-saved-photo-date").textContent = savedPhoto?.url ? "Foto atual" + (savedPhoto.captured_at ? " · " + shortDate(savedPhoto.captured_at) : "") : "";
  }

  function captureLocation() {
    if (!navigator.geolocation?.getCurrentPosition) {
      $("driver-location-capture-status").textContent = "Este celular não liberou o GPS para o navegador.";
      return;
    }
    const button = $("driver-location-capture");
    button.disabled = true;
    $("driver-location-capture-status").textContent = "Lendo o GPS…";
    navigator.geolocation.getCurrentPosition((position) => {
      state.locationCapture = { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy_m: position.coords.accuracy };
      $("driver-location-capture-status").textContent = `GPS capturado (precisão de ${Math.round(position.coords.accuracy)} m).`;
      $("driver-location-save").disabled = false;
      button.disabled = false;
    }, (error) => {
      $("driver-location-capture-status").textContent = error.code === 1 ? "Permita o acesso à localização nas configurações do navegador." : "Não deu para ler o GPS. Tente em local aberto.";
      button.disabled = false;
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }

  function saveLocation() {
    const stop = state.dialogStop;
    if (!stop || !state.locationCapture) return;
    const mode = $("driver-location-mode").value;
    const label = $("driver-location-label").value.trim();
    if (mode === "alternate" && !label) return void ($("driver-location-error").textContent = friendlyError("alternate_location_label_required"));
    if (state.locationCapture.accuracy_m > 100 && !window.confirm(`A precisão do GPS está em ${Math.round(state.locationCapture.accuracy_m)} m. Salvar mesmo assim?`)) return;
    act(async () => {
      await request("driver_save_location", "POST", { stop_id: stop.id, ...state.locationCapture, mode, label });
      await refresh();
      state.dialogStop = findStop(stop.id).stop || stop;
      state.locationCapture = null;
      $("driver-location-save").disabled = true;
      syncAddress();
      $("driver-location-capture-status").textContent = "Localização salva. Os botões Maps e Waze já usam este ponto.";
    });
  }

  function useSavedLocation() {
    const stop = state.dialogStop;
    const evidenceId = $("driver-saved-location-select").value;
    if (!stop || !evidenceId) return;
    act(async () => {
      await request("driver_select_saved_location", "POST", { stop_id: stop.id, location_evidence_id: evidenceId });
      await refresh();
      state.dialogStop = findStop(stop.id).stop || stop;
      syncAddress();
      toast("Ponto aplicado a esta entrega.");
    });
  }

  function saveFacade() {
    const stop = state.dialogStop;
    if (!stop || !state.photos.facade) return;
    $("driver-address-photo-save").disabled = true;
    $("driver-address-photo-status").textContent = "Enviando foto…";
    act(async () => {
      await upload("driver_upload_address_photo", stop.id, state.photos.facade, "fachada.jpg");
      await refresh();
      state.dialogStop = findStop(stop.id).stop || stop;
      clearPhoto("facade", $("driver-address-photo-input"), $("driver-address-photo-preview"), null);
      $("driver-address-photo-save").hidden = true;
      syncAddress();
      $("driver-address-photo-status").textContent = "Foto da fachada salva para as próximas entregas.";
    }).then((ok) => { if (!ok) $("driver-address-photo-save").disabled = false; });
  }

  // ---------- eventos ----------
  document.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.closeDialog !== undefined) button.closest("dialog")?.close();
    if (button.dataset.startRun) startRun(button.dataset.startRun);
    if (button.dataset.sort) sortStop(button.dataset.run, button.dataset.stopId, button.dataset.sort);
    if (button.dataset.askLocation) askLocation(button.dataset.askLocation, button);
    if (button.dataset.startEta) startEta(button.dataset.startEta);
    if (button.dataset.notify) notify(button.dataset.notify, button);
    if (button.dataset.openDeliver) openDeliver(button.dataset.openDeliver);
    if (button.dataset.openFail) openFail(button.dataset.openFail);
    if (button.dataset.openAddress) openAddress(button.dataset.openAddress);
    if (button.dataset.openPay) openPay(button.dataset.openPay);
    if (button.dataset.openNote) openNote(button.dataset.openNote);
    if (button.dataset.openAudio) openAudio(button.dataset.openAudio);
    if (button.dataset.noteDel) deleteNote(button.dataset.noteDel, button.dataset.noteStop);
    if (button.dataset.noteChip) { const box = $("driver-note-text"); box.value = (box.value ? box.value.replace(/[ .]*$/, ". ") : "") + button.dataset.noteChip; }
    if (button.dataset.focus) {
      state.focusStopId = button.dataset.focus;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });
  $("driver-deliver-form").addEventListener("submit", confirmDeliver);
  $("driver-fail-form").addEventListener("submit", confirmFail);
  $("driver-proof-input").addEventListener("change", () => pickPhoto("proof", $("driver-proof-input"), $("driver-proof-preview"), $("driver-proof-status")));
  $("driver-fail-photo-input").addEventListener("change", () => pickPhoto("fail", $("driver-fail-photo-input"), $("driver-fail-photo-preview"), $("driver-fail-photo-status")));
  $("driver-address-photo-input").addEventListener("change", async () => {
    const blob = await pickPhoto("facade", $("driver-address-photo-input"), $("driver-address-photo-preview"), $("driver-address-photo-status"));
    $("driver-address-photo-save").hidden = !blob;
    $("driver-address-photo-save").disabled = !blob;
  });
  $("driver-address-photo-save").addEventListener("click", saveFacade);
  $("driver-address-photo-remove").addEventListener("click", removeFacade);
  $("driver-pay-form").addEventListener("submit", confirmPay);
  $("driver-note-form").addEventListener("submit", saveNote);
  $("driver-audio-record").addEventListener("click", toggleRecording);
  $("driver-audio-save").addEventListener("click", saveAudio);
  $("driver-audio-dialog").addEventListener("close", () => { if (recorder.media && recorder.media.state === "recording") recorder.media.stop(); stopStream(); window.clearInterval(recorder.timer); });
  $("driver-location-capture").addEventListener("click", captureLocation);
  $("driver-location-save").addEventListener("click", saveLocation);
  $("driver-location-mode").addEventListener("change", syncAddress);
  $("driver-saved-location-select").addEventListener("change", (event) => { $("driver-saved-location-use").disabled = !event.target.value; });
  $("driver-saved-location-use").addEventListener("click", useSavedLocation);
  $("driver-refresh").addEventListener("click", load);
  $("driver-retry").addEventListener("click", load);

  const incoming = tokenFromHash();
  if (incoming) {
    state.token = incoming;
    try { localStorage.setItem(TOKEN_KEY, incoming); } catch (_) {}
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  } else {
    try { state.token = localStorage.getItem(TOKEN_KEY) || ""; } catch (_) {}
  }
  if (state.token) load();
  else setAccessState("Ative o acesso", "Abra o link que a loja enviou pelo WhatsApp. Depois disso, este celular continua com acesso por 30 dias.");

  window.setInterval(() => {
    if (state.token && !state.busy && !document.querySelector("dialog[open]") && document.visibilityState === "visible") load();
  }, 45000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.token) load(); });
})();
