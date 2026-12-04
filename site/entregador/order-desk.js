// Mesa de entregas: o entregador digita o código do pedido e vê o cartão com tudo o que precisa.
// Usada na aba Entregas do Admin e na página entregas.html (login do entregador). Quem monta informa como falar com o servidor.
import { compressPhoto } from "./driver-photo.mjs";
import { distanceLabel, judgeFix, watchBestPosition } from "./driver-gps.mjs";

const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const RECENT_KEY = "dona-antonia-desk-recent";
const NOTE_CHIPS = ["Portão azul", "Tocar a campainha", "Cão solto", "Entregar na portaria", "Casa dos fundos", "Esquina", "Ligar ao chegar"];
const METHODS = [
  ["pix", "Pix"], ["cash", "Dinheiro"], ["credit_card", "Cartão/link"], ["food_card", "Cartão alimentação"], ["meal_card", "Cartão refeição"], ["other", "Outro"],
];
const ERRORS = {
  order_not_found: "Pedido não encontrado. Confira o código.",
  invalid_order_code: "Digite o código completo do pedido, como DC056.",
  order_not_ready_for_delivery: "Este pedido ainda não está pronto para entrega.",
  payment_method_required: "Escolha a forma de pagamento.",
  failure_reason_required: "Escolha o que aconteceu.",
  separation_not_completed: "A separação deste pedido ainda não foi concluída.",
  separation_has_pending_items: "A separação deste pedido ainda tem produtos sem conferir.",
  separation_stock_not_applied: "A separação deste pedido ainda não foi concluída.",
  delivery_return_open: "Existe uma entrega anterior em aberto neste pedido. Fale com a loja.",
  payment_already_captured: "O pagamento deste pedido já foi registrado de outra forma. Fale com a loja.",
  order_not_reschedulable: "Este pedido não pode mudar de dia.",
  meta_send_uncertain: "O WhatsApp não confirmou o envio. Confira a conversa antes de repetir.",
  meta_transport_not_configured: "O envio de mensagens não está configurado.",
  order_address_unavailable: "Este pedido não tem endereço completo para guardar a foto.",
  order_address_missing: "Este pedido não tem endereço completo para guardar a foto.",
  save_location_before_photo: "Este pedido não tem endereço completo para guardar a dica.",
  address_photo_type_invalid: "Use uma foto (JPG, PNG ou WebP).",
  address_photo_too_large: "A foto ficou grande demais. Tire outra.",
  note_text_required: "Escreva a dica ou toque em uma pronta.",
  note_audio_too_large: "Áudio muito grande. Grave até 30 segundos.",
  note_audio_type_invalid: "Este celular gravou em um formato não aceito. Escreva a dica.",
  admin_code_invalid: "Sua sessão venceu. Entre de novo.",
  desk_access_unavailable: "Não consegui conferir o seu acesso agora. Tente de novo.",
  gps_denied: "O celular não deixou ler o GPS. Permita a localização para este site nas configurações do navegador e tente de novo.",
  gps_unsupported: "Este celular não consegue ler o GPS pelo navegador.",
  gps_timeout: "Não achei o sinal do GPS. Vá para um lugar aberto, sem nada em cima, e tente de novo.",
  gps_unavailable: "Não achei o sinal do GPS. Vá para um lugar aberto, sem nada em cima, e tente de novo.",
  invalid_location_coordinates: "Não consegui ler a posição do celular. Tente de novo.",
  invalid_location_accuracy: "Não consegui medir a precisão do GPS. Tente de novo.",
  location_outside_service_area: "A posição lida fica fora da região de entrega. Confira o GPS do celular e tente de novo.",
  location_accuracy_too_low: "O GPS está pouco preciso. Vá para um lugar aberto e tente de novo.",
  location_save_failed: "Não consegui salvar o localizador. Tente de novo.",
};
const friendly = (code) => ERRORS[String(code || "")] || "Não foi possível concluir. Tente de novo.";

const normalizeCode = (value) => String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 30);

function recent() { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]").filter((x) => typeof x === "string").slice(0, 6); } catch (_) { return []; } }
function remember(code) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([code, ...recent().filter((x) => x !== code)].slice(0, 6))); } catch (_) { /* sem armazenamento */ }
}

// canSaveLocation: quem monta liga só em celular/tablet (o aparelho está na porta do cliente). geolocation: para testes.
// readOnly: consulta sem login, só mostra o cartão (sem foto, ações, localizador do GPS nem dicas).
export function mountOrderDesk(root, { call, upload, canSaveLocation = false, readOnly = false, geolocation = globalThis.navigator?.geolocation } = {}) {
  const codeId = readOnly ? "odesk-code-public" : "odesk-code";
  const state = { card: null, busy: false, toast: 0 };
  root.classList.add("odesk");
  root.innerHTML = `
    <form class="odesk-search" autocomplete="off">
      <label for="${codeId}">Código do pedido</label>
      <div class="odesk-search-row">
        <input id="${codeId}" name="code" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="30" placeholder="Ex.: DC056">
        <button type="submit" class="odesk-btn odesk-btn-primary">Buscar</button>
      </div>
      <p class="odesk-recent" hidden></p>
    </form>
    <p class="odesk-message" role="status" aria-live="polite"></p>
    <div class="odesk-card-host"></div>
    <dialog class="odesk-dialog"></dialog>
    <p class="odesk-toast" role="status" aria-live="polite"></p>`;
  const $ = (selector) => root.querySelector(selector);
  const form = $(".odesk-search");
  const input = $(`#${codeId}`);
  const message = $(".odesk-message");
  const host = $(".odesk-card-host");
  const dialog = $(".odesk-dialog");

  function toast(text, bad = false) {
    const node = $(".odesk-toast");
    node.textContent = text;
    node.className = "odesk-toast is-visible" + (bad ? " is-bad" : "");
    window.clearTimeout(state.toast);
    state.toast = window.setTimeout(() => { node.className = "odesk-toast"; }, 6000);
  }
  function renderRecent() {
    const list = recent();
    const node = $(".odesk-recent");
    node.hidden = !list.length;
    node.innerHTML = list.length ? "Últimos: " + list.map((code) => `<button type="button" data-recent="${esc(code)}">${esc(code)}</button>`).join("") : "";
  }
  // fail: quando a janela está aberta o aviso de erro vai dentro dela (o aviso da tela fica atrás da janela).
  async function run(work, fail = null) {
    if (state.busy) return null;
    state.busy = true;
    root.classList.add("is-busy");
    try { return await work(); }
    catch (error) {
      const text = friendly(error && error.message);
      if (fail) fail(text); else toast(text, true);
      return null;
    }
    finally { state.busy = false; root.classList.remove("is-busy"); }
  }

  // ---------- busca ----------
  async function find(rawCode, silent = false) {
    const code = normalizeCode(rawCode);
    if (code.length < 3) { message.textContent = friendly("invalid_order_code"); return; }
    input.value = code;
    if (!silent) { message.textContent = "Buscando…"; host.innerHTML = ""; }
    state.busy = true;
    try {
      const data = await call("desk_find", { code });
      state.card = data.card;
      message.textContent = "";
      remember(data.card.order.code);
      renderRecent();
      render();
    } catch (error) {
      state.card = null;
      host.innerHTML = "";
      message.textContent = friendly(error && error.message);
    } finally { state.busy = false; }
  }
  const refresh = () => state.card && find(state.card.order.code, true);

  // ---------- cartão ----------
  function render() {
    const card = state.card;
    if (!card) { host.innerHTML = ""; return; }
    const o = card.order;
    const noAct = !card.can_act;
    const phone = o.phone_call ? `<a class="odesk-phone" href="tel:${esc(o.phone_call)}">📞 ${esc(o.phone_display)}</a>` : `<p class="odesk-hint">Sem telefone no pedido.</p>`;
    const banner = o.status === "delivered" ? `<p class="odesk-banner is-ok">Pedido já entregue ✓</p>`
      : noAct ? `<p class="odesk-banner">${esc(o.status_label)}. Ainda não dá para entregar.</p>` : "";
    const failure = card.failure ? `<p class="odesk-banner is-bad">Última tentativa: ${esc(card.failure.label)}</p>` : "";
    const eggs = o.has_eggs ? `<p class="odesk-banner is-eggs">🥚 ATENÇÃO: este pedido tem OVOS. Leve com cuidado.</p>` : "";
    const photo = card.photo
      ? `<img class="odesk-photo" src="${esc(card.photo.url)}" alt="Foto da frente da casa">`
      : `<div class="odesk-photo is-empty">Sem foto da frente da casa</div>`;
    // Localizador: o botão do Maps usa só as coordenadas salvas. O entregador pode trocá-las pelo GPS do celular na porta do cliente.
    const canLocate = canSaveLocation && ["ready", "out_for_delivery", "delivered"].includes(o.status);
    const update = canLocate
      ? `<button type="button" class="odesk-btn odesk-btn-outline odesk-btn-stack" data-act="save-location">📍 Atualizar o localizador<small>Toque quando estiver na porta do cliente</small></button>`
      : "";
    const maps = card.maps_url
      ? `<div class="odesk-locator"><a class="odesk-btn odesk-btn-primary" href="${esc(card.maps_url)}" target="_blank" rel="noopener">🧭 Abrir no Maps</a>${card.location && card.location.label ? `<p class="odesk-locnote">Localizador ${esc(card.location.label)}</p>` : ""}${update}</div>`
      : `<div class="odesk-locator"><p class="odesk-locnote is-missing">Este pedido ainda não tem localizador.</p><button type="button" class="odesk-btn odesk-btn-primary" data-act="ask-location">📍 Pedir localização ao cliente</button>${update}</div>`;
    const notes = (card.notes || []).map((n) => n.kind === "audio"
      ? `<li><audio controls preload="none" src="${esc(n.audio_url)}"></audio><button type="button" class="odesk-x" data-note-del="${esc(n.id)}" aria-label="Apagar áudio">×</button></li>`
      : `<li><span>📝 ${esc(n.text)}</span><button type="button" class="odesk-x" data-note-del="${esc(n.id)}" aria-label="Apagar dica">×</button></li>`).join("");
    if (readOnly) {
      host.innerHTML = `<article class="odesk-card is-readonly">
      ${photo}
      <div class="odesk-head"><div><small>PEDIDO</small><h2>${esc(o.code)}</h2></div><span class="odesk-chip">${esc(o.status_label)}</span></div>
      ${banner}${failure}${eggs}
      <h3 class="odesk-name">${esc(o.customer_name)}</h3>
      <p class="odesk-address"><strong>${esc(o.address.main)}</strong>${o.address.sub ? `<span>${esc(o.address.sub)}</span>` : ""}${o.address.reference ? `<span>Ref.: ${esc(o.address.reference)}</span>` : ""}</p>
      <div class="odesk-money"><span>${o.payment.paid_ahead ? "JÁ PAGO" : "COBRAR"}</span><strong>${esc(o.total_label)}</strong><small>${esc(o.payment.label || "Forma a confirmar")}</small></div>
      <button type="button" class="odesk-btn odesk-btn-outline" data-act="items">📋 Ver produtos (${o.item_count})</button>
      ${card.maps_url ? `<div class="odesk-locator"><a class="odesk-btn odesk-btn-primary" href="${esc(card.maps_url)}" target="_blank" rel="noopener">🧭 Abrir no Maps</a></div>` : ""}
      <p class="odesk-hint">Para confirmar a entrega, entre com seu e-mail e senha.</p>
    </article>`;
      return;
    }
    host.innerHTML = `<article class="odesk-card">
      ${photo}
      <label class="odesk-btn odesk-btn-outline odesk-file">📷 ${card.photo ? "Trocar a foto da casa" : "Tirar foto da casa"}
        <input type="file" accept="image/*" capture="environment" data-photo></label>
      <div class="odesk-head"><div><small>PEDIDO</small><h2>${esc(o.code)}</h2></div><span class="odesk-chip">${esc(o.status_label)}</span></div>
      ${banner}${failure}${eggs}
      <h3 class="odesk-name">${esc(o.customer_name)}</h3>
      ${phone}
      <p class="odesk-address"><strong>${esc(o.address.main)}</strong>${o.address.sub ? `<span>${esc(o.address.sub)}</span>` : ""}${o.address.reference ? `<span>Ref.: ${esc(o.address.reference)}</span>` : ""}</p>
      <div class="odesk-money"><span>${o.payment.paid_ahead ? "JÁ PAGO" : "COBRAR"}</span><strong>${esc(o.total_label)}</strong><small>${esc(o.payment.label || "Forma a confirmar")}</small></div>
      <button type="button" class="odesk-btn odesk-btn-outline" data-act="items">📋 Ver produtos (${o.item_count})</button>
      <div class="odesk-actions">
        ${maps}
        <button type="button" class="odesk-btn odesk-btn-outline" data-act="notice" ${noAct ? "disabled" : ""}>💬 Avisar: é a próxima entrega</button>
        <button type="button" class="odesk-btn odesk-btn-ok" data-act="deliver" ${noAct ? "disabled" : ""}>✅ Confirmar entrega</button>
        <div class="odesk-pair">
          <button type="button" class="odesk-btn odesk-btn-bad" data-act="fail" ${noAct ? "disabled" : ""}>❌ Não entregue</button>
          <button type="button" class="odesk-btn odesk-btn-outline" data-act="next-day" ${!card.next_day || ["delivered", "cancelled"].includes(o.status) ? "disabled" : ""}>📅 Entregar amanhã</button>
        </div>
      </div>
      <details class="odesk-notes"><summary>Dicas do endereço (${(card.notes || []).length})</summary>
        ${notes ? `<ul>${notes}</ul>` : `<p class="odesk-hint">Nenhuma dica ainda.</p>`}
        <div class="odesk-pair"><button type="button" class="odesk-btn odesk-btn-outline" data-act="note">✏️ Escrever dica</button><button type="button" class="odesk-btn odesk-btn-outline" data-act="audio">🎙️ Gravar áudio</button></div>
      </details>
    </article>`;
  }

  // ---------- janelas ----------
  function openDialog(html) { dialog.innerHTML = html; if (!dialog.open) dialog.showModal(); }
  const closeDialog = () => { if (dialog.open) dialog.close(); };
  dialog.addEventListener("click", (event) => { if (event.target === dialog || event.target.closest("[data-close]")) closeDialog(); });
  dialog.addEventListener("close", () => { stopRecording(true); stopGps(); });
  const head = (title) => `<header class="odesk-dhead"><h2>${esc(title)}</h2><button type="button" class="odesk-x" data-close aria-label="Fechar">×</button></header>`;

  // Produtos do pedido em 2 colunas: foto grande, quantidade em destaque no canto da foto e o nome pequeno embaixo.
  const NO_PHOTO = `<span class="odesk-item-nophoto" aria-hidden="true">📦</span>`;
  function showItems() {
    const o = state.card.order;
    const amount = (value) => (Number.isInteger(value) ? value : String(value).replace(".", ","));
    const tiles = o.items.map((i) => `<li class="odesk-item">
      <div class="odesk-item-photo">${i.image_url ? `<img src="${esc(i.image_url)}" alt="" loading="lazy" decoding="async">` : NO_PHOTO}<b class="odesk-item-qty">${esc(amount(i.quantity))}×</b></div>
      <span class="odesk-item-name">${esc(i.name)}</span></li>`).join("");
    openDialog(`${head("Produtos do pedido " + o.code)}<ul class="odesk-items is-photos">${tiles || "<li>Sem produtos.</li>"}</ul>`);
    dialog.querySelectorAll(".odesk-item-photo img").forEach((img) => { if (img.complete && img.naturalWidth === 0) photoFailed(img); });
  }
  // Foto que não carrega vira o quadro neutro (a quantidade e o nome continuam visíveis).
  const photoFailed = (img) => img.replaceWith(Object.assign(document.createElement("span"), { className: "odesk-item-nophoto", textContent: "📦" }));
  dialog.addEventListener("error", (event) => { if (event.target instanceof HTMLImageElement && event.target.closest(".odesk-item-photo")) photoFailed(event.target); }, true);

  function askDeliver() {
    const o = state.card.order;
    if (o.payment.paid_ahead) {
      openDialog(`${head("Confirmar entrega")}<p class="odesk-dtext">Pedido <b>${esc(o.code)}</b> já foi pago antes. Não cobre o cliente.</p>
        <button type="button" class="odesk-btn odesk-btn-ok" data-confirm-deliver>Confirmar entrega</button><p class="odesk-error"></p>`);
      return;
    }
    openDialog(`${head("Confirmar entrega")}<p class="odesk-dtext">Receba <b>${esc(o.total_label)}</b> e marque como o cliente pagou:</p>
      <fieldset class="odesk-methods">${METHODS.map(([value, label]) => `<label><input type="radio" name="method" value="${value}" ${o.payment.method === value ? "checked" : ""}><span>${esc(label)}</span></label>`).join("")}</fieldset>
      <button type="button" class="odesk-btn odesk-btn-ok" data-confirm-deliver>Confirmar entrega</button><p class="odesk-error"></p>`);
  }
  async function doDeliver() {
    const method = (dialog.querySelector('input[name="method"]:checked') || {}).value || "";
    if (!state.card.order.payment.paid_ahead && !method) { dialog.querySelector(".odesk-error").textContent = friendly("payment_method_required"); return; }
    const done = await run(() => call("desk_deliver", { order_id: state.card.order.id, method }));
    if (done) { closeDialog(); toast("Entrega confirmada ✓"); await refresh(); }
  }

  function askFail() {
    openDialog(`${head("O que aconteceu?")}
      <fieldset class="odesk-methods is-column">
        <label><input type="radio" name="reason" value="customer_absent"><span>Cliente não estava</span></label>
        <label><input type="radio" name="reason" value="customer_cancelled"><span>Cliente cancelou o pedido</span></label>
      </fieldset>
      <button type="button" class="odesk-btn odesk-btn-bad" data-confirm-fail>Registrar: não entregue</button><p class="odesk-error"></p>`);
  }
  async function doFail() {
    const reason = (dialog.querySelector('input[name="reason"]:checked') || {}).value || "";
    if (!reason) { dialog.querySelector(".odesk-error").textContent = friendly("failure_reason_required"); return; }
    const done = await run(() => call("desk_fail", { order_id: state.card.order.id, reason }));
    if (done) { closeDialog(); toast("Registrado: não entregue."); await refresh(); }
  }

  function askNextDay() {
    const next = state.card.next_day;
    openDialog(`${head("Entregar amanhã")}<p class="odesk-dtext">Mudar a entrega para <b>${esc(next.label)}</b>? Só a data muda.</p>
      <button type="button" class="odesk-btn odesk-btn-primary" data-confirm-next-day>Sim, mudar a data</button><p class="odesk-error"></p>`);
  }
  async function doNextDay() {
    const done = await run(() => call("desk_next_day", { order_id: state.card.order.id }));
    if (done) { closeDialog(); toast("Entrega mudada para " + done.label + "."); await refresh(); }
  }

  async function notice() {
    const done = await run(() => call("desk_notice_next", { order_id: state.card.order.id }));
    if (!done) return;
    if (done.sent) { toast(done.duplicate ? "O cliente já foi avisado há pouco." : "Cliente avisado ✓"); await refresh(); return; }
    toast("Não consegui avisar pelo sistema. Abrindo o WhatsApp.");
    if (done.phone) window.open(`https://wa.me/${done.phone.replace(/\D/g, "")}?text=${encodeURIComponent(done.text || "")}`, "_blank", "noopener");
  }
  async function askLocation() {
    const done = await run(() => call("desk_ask_location", { order_id: state.card.order.id }));
    if (!done) return;
    if (done.requested) { toast(done.duplicate ? "Já pedimos há pouco." : "Pedido enviado ao cliente. Quando ele responder, busque o pedido de novo."); return; }
    toast("Fora das 24 h do cliente. Abrindo o WhatsApp.");
    if (done.phone) window.open(`https://wa.me/${done.phone.replace(/\D/g, "")}?text=${encodeURIComponent(done.text || "")}`, "_blank", "noopener");
  }

  // ---------- atualizar o localizador (GPS do celular do entregador, na porta do cliente) ----------
  const gps = { token: 0, watch: null, fix: null };
  function stopGps() { gps.token += 1; if (gps.watch) gps.watch.stop(); gps.watch = null; }
  const locateStep = (html) => { const box = dialog.querySelector("[data-locate-step]"); if (box) box.innerHTML = html; };
  const locateStart = (label) => `<button type="button" class="odesk-btn odesk-btn-ok" data-locate-start>${label}</button>`;
  const locateCancel = `<button type="button" class="odesk-btn odesk-btn-outline" data-close>Cancelar</button>`;

  function askSaveLocation() {
    const hasPoint = Boolean(state.card.location);
    stopGps();
    // O texto de abertura fica dentro do passo: cada passo seguinte (lendo, fraco, longe, erro) troca tudo e mostra só o que importa.
    openDialog(`${head("Atualizar o localizador")}<div class="odesk-locate" data-locate-step>
      <p class="odesk-dtext">${hasPoint ? "O botão do Maps vai passar a levar para o lugar onde você está agora." : "Este pedido ainda não tem localizador."} Fique <b>na porta do cliente</b> e toque no botão.</p>
      ${locateStart("📍 Estou na porta: salvar aqui")}</div>`);
  }

  // Lê o GPS por alguns segundos (a melhor leitura vale) e decide: salvar, pedir mais precisão ou perguntar se ficou longe.
  async function readLocation() {
    stopGps();
    const token = gps.token;
    locateStep(`<p class="odesk-reading" role="status">⏳ Lendo o GPS… fique parado alguns segundos.</p><p class="odesk-hint" data-gps-accuracy></p>${locateCancel}`);
    const watch = watchBestPosition({
      geolocation,
      onUpdate: ({ accuracy }) => {
        const node = token === gps.token ? dialog.querySelector("[data-gps-accuracy]") : null;
        if (node) node.textContent = `Precisão agora: ${Math.round(accuracy)} m`;
      },
    });
    gps.watch = watch;
    let fix;
    try { fix = await watch.promise; }
    catch (error) {
      if (token !== gps.token || (error && error.cancelled)) return;
      gps.watch = null;
      locateStep(`<p class="odesk-error">${esc(friendly(error && error.message))}</p>${locateStart("Tentar de novo")}${locateCancel}`);
      return;
    }
    if (token !== gps.token) return;
    gps.watch = null;
    gps.fix = fix;
    const verdict = judgeFix(fix, state.card.location);
    if (verdict.action === "save") { await saveLocation(); return; }
    if (verdict.action === "far") {
      locateStep(`<p class="odesk-dtext">Este ponto fica a <b>${esc(distanceLabel(verdict.distance_m))}</b> do localizador que estava salvo. Você está mesmo na porta do cliente?</p>
        <button type="button" class="odesk-btn odesk-btn-ok" data-locate-save>Sim, salvar aqui</button>${locateCancel}`);
      return;
    }
    const measured = verdict.accuracy_m ? ` (erro de uns ${esc(verdict.accuracy_m)} m)` : "";
    locateStep(`<p class="odesk-dtext">O GPS ainda está pouco preciso${measured}. Vá para um lugar aberto, sem nada em cima, e tente de novo.</p>
      ${locateStart("Tentar de novo")}
      ${verdict.can_force ? `<button type="button" class="odesk-btn odesk-btn-outline" data-locate-save>Salvar mesmo assim</button>` : `<p class="odesk-hint">O localizador que já estava salvo continua valendo.</p>`}${locateCancel}`);
  }

  async function saveLocation() {
    const fix = gps.fix;
    if (!fix || !state.card || state.busy) return;
    locateStep(`<p class="odesk-reading" role="status">Salvando…</p>`);
    const done = await run(
      () => call("desk_save_location", { order_id: state.card.order.id, latitude: fix.latitude, longitude: fix.longitude, accuracy_m: Math.round(fix.accuracy * 10) / 10 }),
      (text) => locateStep(`<p class="odesk-error">${esc(text)}</p>${locateStart("Tentar de novo")}${locateCancel}`),
    );
    if (!done) return;
    gps.fix = null;
    closeDialog();
    toast("Localizador atualizado ✓ O Maps agora leva até aqui.");
    await refresh();
  }

  // ---------- foto da casa ----------
  async function sendPhoto(file) {
    if (!file) return;
    const done = await run(async () => {
      const blob = await compressPhoto(file);
      return upload("desk_photo", { order_id: state.card.order.id }, { name: "photo", blob, filename: "fachada.jpg" });
    });
    if (done) { toast("Foto salva ✓"); await refresh(); }
  }

  // ---------- dicas do endereço ----------
  function askNote() {
    openDialog(`${head("Dica do endereço")}<div class="odesk-chips">${NOTE_CHIPS.map((c) => `<button type="button" data-chip="${esc(c)}">${esc(c)}</button>`).join("")}</div>
      <label class="odesk-field">Escreva uma dica<textarea maxlength="300" rows="3" placeholder="Ex.: portão azul, ao lado da padaria"></textarea></label>
      <button type="button" class="odesk-btn odesk-btn-primary" data-save-note>Salvar dica</button><p class="odesk-error"></p>`);
  }
  async function saveNote() {
    const text = dialog.querySelector("textarea").value.trim();
    if (!text) { dialog.querySelector(".odesk-error").textContent = friendly("note_text_required"); return; }
    const done = await run(() => call("desk_note_save", { order_id: state.card.order.id, text }));
    if (done) { closeDialog(); toast("Dica salva ✓"); await refresh(); }
  }
  async function deleteNote(noteId) {
    if (!window.confirm("Apagar esta dica?")) return;
    const done = await run(() => call("desk_note_delete", { order_id: state.card.order.id, note_id: noteId }));
    if (done) await refresh();
  }

  const rec = { media: null, stream: null, chunks: [], timer: 0, started: 0, blob: null, seconds: 0 };
  function stopStream() { if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop()); rec.stream = null; }
  function stopRecording(silent) {
    window.clearInterval(rec.timer);
    if (rec.media && rec.media.state === "recording") { if (silent) rec.media.onstop = null; rec.media.stop(); }
    stopStream();
  }
  function askAudio() {
    rec.blob = null; rec.seconds = 0;
    openDialog(`${head("Áudio do endereço")}<p class="odesk-dtext">Grave com o celular parado. Até 30 segundos.</p>
      <p class="odesk-timer">0:00</p><button type="button" class="odesk-btn odesk-btn-bad" data-record>🎙️ Gravar</button>
      <audio controls hidden></audio><button type="button" class="odesk-btn odesk-btn-primary" data-save-audio hidden>Salvar áudio</button><p class="odesk-error"></p>`);
  }
  async function toggleRecording() {
    const button = dialog.querySelector("[data-record]");
    const error = dialog.querySelector(".odesk-error");
    if (rec.media && rec.media.state === "recording") { rec.media.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { error.textContent = "Este celular não permite gravar pelo navegador. Escreva a dica."; return; }
    try { rec.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (_) { error.textContent = "Permita o microfone para gravar."; return; }
    const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((t) => MediaRecorder.isTypeSupported?.(t)) || "";
    rec.chunks = [];
    rec.media = new MediaRecorder(rec.stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
    rec.media.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    rec.media.onstop = () => {
      window.clearInterval(rec.timer); stopStream();
      rec.seconds = Math.max(1, Math.round((Date.now() - rec.started) / 1000));
      rec.blob = new Blob(rec.chunks, { type: rec.media.mimeType || mime || "audio/webm" });
      const player = dialog.querySelector("audio"); const save = dialog.querySelector("[data-save-audio]");
      if (!player) return;
      player.src = URL.createObjectURL(rec.blob); player.hidden = false; save.hidden = false; button.textContent = "🎙️ Gravar de novo";
    };
    rec.started = Date.now(); rec.media.start(); button.textContent = "⏹ Parar"; error.textContent = "";
    rec.timer = window.setInterval(() => {
      const seconds = Math.round((Date.now() - rec.started) / 1000);
      const timer = dialog.querySelector(".odesk-timer");
      if (timer) timer.textContent = Math.floor(Math.min(seconds, 30) / 60) + ":" + String(Math.min(seconds, 30) % 60).padStart(2, "0");
      if (seconds >= 30 && rec.media.state === "recording") rec.media.stop();
    }, 250);
  }
  async function saveAudio() {
    if (!rec.blob) return;
    const done = await run(() => upload("desk_note_audio", { order_id: state.card.order.id, duration_seconds: String(Math.min(rec.seconds, 30)) },
      { name: "audio", blob: rec.blob, filename: "dica." + (rec.blob.type.includes("mp4") ? "m4a" : "webm") }));
    if (done) { closeDialog(); toast("Áudio salvo ✓"); await refresh(); }
  }

  // ---------- eventos ----------
  form.addEventListener("submit", (event) => { event.preventDefault(); find(input.value); });
  $(".odesk-recent").addEventListener("click", (event) => { const b = event.target.closest("[data-recent]"); if (b) find(b.dataset.recent); });
  host.addEventListener("change", (event) => { const f = event.target.closest("[data-photo]"); if (f && f.files && f.files[0]) { sendPhoto(f.files[0]); f.value = ""; } });
  host.addEventListener("click", (event) => {
    const del = event.target.closest("[data-note-del]");
    if (del) return void deleteNote(del.dataset.noteDel);
    const button = event.target.closest("[data-act]");
    if (!button || button.disabled) return;
    const act = button.dataset.act;
    if (act === "items") showItems();
    else if (act === "deliver") askDeliver();
    else if (act === "fail") askFail();
    else if (act === "next-day") askNextDay();
    else if (act === "notice") notice();
    else if (act === "ask-location") askLocation();
    else if (act === "save-location") askSaveLocation();
    else if (act === "note") askNote();
    else if (act === "audio") askAudio();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-confirm-deliver]")) doDeliver();
    else if (event.target.closest("[data-confirm-fail]")) doFail();
    else if (event.target.closest("[data-confirm-next-day]")) doNextDay();
    else if (event.target.closest("[data-save-note]")) saveNote();
    else if (event.target.closest("[data-record]")) toggleRecording();
    else if (event.target.closest("[data-save-audio]")) saveAudio();
    else if (event.target.closest("[data-locate-start]")) readLocation();
    else if (event.target.closest("[data-locate-save]")) saveLocation();
    const chip = event.target.closest("[data-chip]");
    if (chip) { const box = dialog.querySelector("textarea"); box.value = (box.value ? box.value.replace(/[ .]*$/, ". ") : "") + chip.dataset.chip; }
  });

  renderRecent();
  return { find, refresh };
}
