// Aba "Entregas" do Admin: a mesa de entregas (busca pelo código do pedido, igual ao app do entregador)
// e, recolhido, o cadastro dos entregadores com o link do app de cada um.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const endpoint = base + "/functions/v1/delivery-ops-v1";
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const state = { desk: null, deskLoading: null, team: [], teamLoaded: false, links: {}, busy: false };

  const ERRORS = {
    admin_code_invalid: "A sessão do Admin venceu. Entre de novo.",
    driver_name_required: "Informe o nome do entregador.",
    driver_phone_required: "Cadastre o WhatsApp do entregador antes de gerar o link.",
    driver_phone_invalid: "Confira o WhatsApp do entregador, com DDD.",
    driver_not_active: "Ative o entregador antes de gerar o link.",
  };
  const friendly = (code) => ERRORS[String(code || "")] || "Não foi possível concluir. Tente de novo.";

  async function send(action, init) {
    const url = new URL(endpoint);
    url.searchParams.set("action", action);
    init.headers = { apikey: key, "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", ...(init.headers || {}) };
    init.cache = "no-store";
    const response = await fetch(url.toString(), init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error || "delivery_operation_failed");
      error.status = response.status;
      throw error;
    }
    return data;
  }
  const call = (action, payload) => send(action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {}) });
  function upload(action, fields, file) {
    const body = new FormData();
    Object.entries(fields || {}).forEach(([name, value]) => body.append(name, value));
    if (file) body.append(file.name, file.blob, file.filename);
    return send(action, { method: "POST", body });
  }

  function showMessage(message, error = false) {
    const node = $("delivery-admin-action-status");
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("is-error", error);
  }

  // ---------- mesa de entregas ----------
  function mountDesk() {
    if (state.desk) return Promise.resolve(state.desk);
    if (!state.deskLoading) {
      state.deskLoading = import("../entregador/order-desk.js?v=2").then((module) => {
        state.desk = module.mountOrderDesk($("delivery-desk-root"), { call, upload });
        return state.desk;
      }).catch((error) => {
        state.deskLoading = null;
        $("delivery-desk-root").innerHTML = '<p class="delivery-empty">Não foi possível abrir a busca de pedidos. Recarregue a página.</p>';
        throw error;
      });
    }
    return state.deskLoading;
  }

  // ---------- entregadores ----------
  function normalizePhone(value) {
    const digits = String(value || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.startsWith("55") && [12, 13].includes(digits.length)) return "+" + digits;
    if ([10, 11].includes(digits.length)) return "+55" + digits;
    return "invalid";
  }

  function phoneLabel(value) {
    const digits = String(value || "").replace(/\D/g, "").replace(/^55/, "");
    if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
    if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    return value || "";
  }

  function dateLabel(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Cuiaba" });
  }

  function accessMarkup(driver) {
    const link = state.links[driver.id];
    if (!link) return "";
    const digits = String(driver.phone_e164 || "").replace(/\D/g, "");
    const message = `Olá, ${driver.name}! Este é o seu acesso ao app de entregas da Dona Antônia. Abra pelo celular que você usa nas entregas: ${link}`;
    const whatsapp = digits ? "https://wa.me/" + digits + "?text=" + encodeURIComponent(message) : "";
    return `<div class="delivery-driver-access-link"><input type="text" readonly value="${esc(link)}" aria-label="Link do app do entregador"><button type="button" class="button button-outline" data-copy-link="${esc(driver.id)}">Copiar</button>${whatsapp ? `<a class="button button-primary" href="${esc(whatsapp)}" target="_blank" rel="noopener">Enviar no WhatsApp</a>` : ""}<small>Vale por 30 dias neste celular. Um novo link encerra o anterior.</small></div>`;
  }

  function renderTeam() {
    const host = $("delivery-driver-list");
    if (!state.team.length) {
      host.innerHTML = '<div class="delivery-empty">Cadastre o primeiro entregador.</div>';
      return;
    }
    host.innerHTML = state.team.map((driver) => {
      const access = driver.access
        ? `Link ativo até ${esc(dateLabel(driver.access.expires_at))}${driver.access.last_used_at ? " · usado em " + esc(dateLabel(driver.access.last_used_at)) : " · ainda não usado"}`
        : "Sem link ativo";
      const canLink = driver.is_active && driver.phone_e164;
      return `<article class="delivery-driver-row ${driver.is_active ? "is-active" : "is-inactive"}">
        <div><strong>${esc(driver.name)}</strong><small>${esc(phoneLabel(driver.phone_e164) || "Sem WhatsApp")}</small><em>${driver.is_active ? "Ativo" : "Inativo"}</em><small>${access}</small></div>
        <div class="delivery-driver-actions">
          <button type="button" class="button button-outline" data-edit-driver="${esc(driver.id)}">Editar</button>
          <button type="button" class="button button-primary" data-driver-link="${esc(driver.id)}" ${canLink ? "" : "disabled title='Cadastre o WhatsApp e deixe o entregador ativo'"}>Gerar link do app</button>
          ${driver.access ? `<button type="button" class="button button-outline" data-revoke-link="${esc(driver.id)}">Encerrar acesso</button>` : ""}
        </div>
        ${accessMarkup(driver)}
      </article>`;
    }).join("");
  }

  async function loadTeam() {
    try {
      const data = await send("admin_team", { method: "GET" });
      state.team = Array.isArray(data.drivers) ? data.drivers : [];
      state.teamLoaded = true;
      renderTeam();
    } catch (error) {
      $("delivery-driver-list").innerHTML = `<div class="delivery-empty">${esc(friendly(error.message))}</div>`;
    }
  }

  function resetDriverForm() {
    $("delivery-driver-id").value = "";
    $("delivery-driver-name").value = "";
    $("delivery-driver-phone").value = "";
    $("delivery-driver-active").checked = true;
    $("delivery-driver-save").textContent = "Cadastrar entregador";
    $("delivery-driver-cancel").hidden = true;
  }

  function editDriver(id) {
    const driver = state.team.find((row) => row.id === id);
    if (!driver) return;
    $("delivery-driver-id").value = driver.id;
    $("delivery-driver-name").value = driver.name || "";
    $("delivery-driver-phone").value = driver.phone_e164 || "";
    $("delivery-driver-active").checked = driver.is_active === true;
    $("delivery-driver-save").textContent = "Salvar entregador";
    $("delivery-driver-cancel").hidden = false;
    $("delivery-driver-name").focus();
  }

  async function runTeamAction(work, okMessage) {
    if (state.busy) return false;
    state.busy = true;
    try {
      await work();
      showMessage(okMessage);
      await loadTeam();
      return true;
    } catch (error) {
      showMessage(friendly(error.message), true);
      return false;
    } finally {
      state.busy = false;
    }
  }

  async function submitDriver(event) {
    event.preventDefault();
    const phone = normalizePhone($("delivery-driver-phone").value);
    if (phone === "invalid") return showMessage("Confira o WhatsApp: informe DDD e número.", true);
    const payload = {
      id: $("delivery-driver-id").value || null,
      name: $("delivery-driver-name").value.trim(),
      phone_e164: phone || null,
      is_active: $("delivery-driver-active").checked,
    };
    const saved = await runTeamAction(() => call("driver_save", payload), payload.id ? "Cadastro atualizado." : "Entregador cadastrado.");
    if (saved) resetDriverForm();
  }

  async function issueLink(driverId) {
    const driver = state.team.find((row) => row.id === driverId);
    if (driver?.access && !window.confirm("Gerar um novo link? O link anterior deixa de funcionar.")) return;
    await runTeamAction(async () => {
      const result = await call("issue_driver_access", { driver_id: driverId });
      const link = new URL("/site/entregador/", window.location.origin);
      link.hash = "token=" + result.token;
      state.links = { ...state.links, [driverId]: link.toString() };
    }, "Link criado. Envie pelo WhatsApp do entregador.");
  }

  async function revokeLink(driverId) {
    if (!window.confirm("Encerrar o acesso deste entregador ao app? Ele vai precisar de um novo link.")) return;
    await runTeamAction(async () => {
      await call("revoke_driver_access", { driver_id: driverId });
      delete state.links[driverId];
    }, "Acesso encerrado.");
  }

  function copyLink(driverId) {
    const link = state.links[driverId];
    if (!link) return;
    const done = () => showMessage("Link copiado.");
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(link).then(done, () => showMessage("Selecione o link e copie.", true));
    else showMessage("Selecione o link e copie.", true);
  }

  $("delivery-driver-form").addEventListener("submit", submitDriver);
  $("delivery-driver-cancel").addEventListener("click", resetDriverForm);
  $("delivery-team-section").addEventListener("toggle", (event) => { if (event.currentTarget.open && !state.teamLoaded) loadTeam(); });
  $("delivery-driver-list").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.editDriver) editDriver(button.dataset.editDriver);
    else if (button.dataset.driverLink) issueLink(button.dataset.driverLink);
    else if (button.dataset.revokeLink) revokeLink(button.dataset.revokeLink);
    else if (button.dataset.copyLink) copyLink(button.dataset.copyLink);
  });

  async function load() {
    await mountDesk().catch(() => null);
  }

  window.DonaDeliveryAdmin = { load };
})();
