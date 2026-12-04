// Atendimento no celular: as conversas dos dois números do WhatsApp com o jeito do aplicativo do WhatsApp.
// Usa as mesmas funções do servidor da aba Conversas do Admin (site-admin-v1); só a tela é nova.
(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const base = String(config.supabaseUrl || "").replace(/\/$/, "");
  const key = config.publishableKey || "";
  const endpoint = base + "/functions/v1/site-admin-v1";
  const $ = (id) => document.getElementById(id);
  const WINDOW_MS = 24 * 60 * 60 * 1000;
  const POLL_MS = 8000;
  const MAX_FILE = { image: 5, video: 16, audio: 16, document: 100 };

  // ---------- memória deste aparelho (só conveniência) ----------
  const PUSH_URL = base + "/functions/v1/attendance-push-v1";
  const LS = { push: "dona-atend-push-v1", seen: "dona-atend-seen-v1", base: "dona-atend-base-v1", sound: "dona-atend-sound-v1", quick: "dona-atend-quick-v1" };
  const store = {
    get(name, fallback) { try { const raw = localStorage.getItem(name); return raw == null ? fallback : JSON.parse(raw); } catch (_) { return fallback; } },
    set(name, value) { try { localStorage.setItem(name, JSON.stringify(value)); } catch (_) { /* sem armazenamento */ } },
  };
  const DEFAULT_QUICK = ["Olá! Já estou vendo o seu pedido.", "Seu pedido saiu para entrega.", "Pode me enviar a sua localização?", "Obrigada pelo contato!"];
  let baseline = store.get(LS.base, "");
  if (!baseline) { baseline = new Date().toISOString(); store.set(LS.base, baseline); }

  const state = {
    items: [], accounts: [], account: "", chip: "all", search: "", cursor: null, listBusy: false, listRequest: 0, firstLoad: true,
    selectedId: "", conv: null, messages: [], before: null, locals: [], msgBusy: false, labels: null,
    drafts: new Map(), pendingText: new Map(), pendingMedia: null, uncertain: new Map(), sending: new Set(),
    file: null, quick: null, labelFilter: "", labelMode: "apply", media: new Map(), sound: store.get(LS.sound, true), audioCtx: null, favoriteBusy: false,
  };

  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const COLORS = ["#7e3029", "#2a7f62", "#a06a1a", "#4a5fa8", "#8a4a8c", "#3d7a8a", "#9a4a2a"];
  const hash = (text) => { let h = 0; for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) >>> 0; return h; };

  // ---------- datas ----------
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const hhmm = (date) => new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(date);
  function dayLabel(date, short) {
    const now = new Date();
    if (sameDay(date, now)) return short ? hhmm(date) : "Hoje";
    const yesterday = new Date(now.getTime() - 86400000);
    if (sameDay(date, yesterday)) return "Ontem";
    if (now.getTime() - date.getTime() < 6 * 86400000) return new Intl.DateTimeFormat("pt-BR", { weekday: short ? "short" : "long" }).format(date).replace(".", "");
    return new Intl.DateTimeFormat("pt-BR", short ? { day: "2-digit", month: "2-digit", year: "2-digit" } : { day: "2-digit", month: "long", year: "numeric" }).format(date);
  }
  const asDate = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date; };

  // ---------- servidor ----------
  async function request(action, values) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { apikey: key, "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ action }, values || {})),
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.message || data.error || "Não foi possível concluir.");
      error.code = data.error || "";
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function toast(text) {
    const node = $("toast");
    node.textContent = text;
    node.classList.add("on");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => node.classList.remove("on"), 4200);
  }

  // ---------- lido / não lido (neste aparelho) ----------
  const seenMap = () => store.get(LS.seen, {});
  function lastInboundAt(item) {
    const last = item.last_message;
    if (last && last.direction === "inbound" && last.at) return last.at;
    return null;
  }
  function isUnread(item) {
    if (typeof item.unread_count === "number") return item.unread_count > 0;
    const at = lastInboundAt(item);
    if (!at) return false;
    const seen = seenMap()[item.id] || baseline;
    return new Date(at).getTime() > new Date(seen).getTime();
  }
  function markSeen(id, { force = false } = {}) {
    const listed = state.items.find((item) => item.id === id);
    // marca guardada no servidor (vale em qualquer aparelho); só chama quando há algo novo ou ao abrir
    if (force || (listed && listed.unread_count > 0)) {
      if (listed) listed.unread_count = 0;
      request("whatsapp_conversation_mark_read", { conversation_id: id }).catch(() => {});
    }
    const map = seenMap();
    map[id] = new Date().toISOString();
    const ids = Object.keys(map);
    if (ids.length > 400) for (const old of ids.slice(0, ids.length - 400)) delete map[old];
    store.set(LS.seen, map);
  }

  // ---------- som de aviso ----------
  function beep() {
    if (!state.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      state.audioCtx = state.audioCtx || new Ctx();
      const ctx = state.audioCtx;
      if (ctx.state === "suspended") void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.setValueAtTime(1175, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.32);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.34);
      if (navigator.vibrate) navigator.vibrate(120);
    } catch (_) { /* sem som */ }
  }
  document.addEventListener("pointerdown", () => { if (state.audioCtx && state.audioCtx.state === "suspended") void state.audioCtx.resume(); }, { passive: true });

  // ---------- lista ----------
  function displayName(item) {
    const name = item.customer_name || item.whatsapp_profile_name || "";
    return name || (item.phone_last4 ? "Contato ••" + item.phone_last4 : "Contato");
  }
  const initials = (name) => {
    const parts = String(name).replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  };
  function avatarHtml(item, small) {
    const color = COLORS[hash(item.id) % COLORS.length];
    const tagColor = item.channel_number === "0975" ? "#7e3029" : "#2a7f62";
    return `<div class="avatar${small ? " sm" : ""}" style="background:${color}">${esc(initials(displayName(item)))}${item.channel_number ? `<em style="background:${tagColor}">${esc(item.channel_number)}</em>` : ""}</div>`;
  }
  const TYPE_PREVIEW = { image: "📷 Foto", audio: "🎤 Áudio", video: "🎥 Vídeo", document: "📄 Documento", location: "📍 Localização", sticker: "Figurinha", interactive: "Mensagem interativa", button: "Botão", reaction: "Reação" };
  function tickHtml(status) {
    const code = String(status || "").toLowerCase();
    if (code === "read") return '<span class="tick read">✓✓</span>';
    if (code === "delivered") return '<span class="tick">✓✓</span>';
    if (code === "sent") return '<span class="tick">✓</span>';
    if (code === "failed" || code === "rejected") return '<span class="tick bad">!</span>';
    if (code) return '<span class="tick">🕓</span>';
    return "";
  }
  function previewHtml(item) {
    const last = item.last_message;
    if (!last) return "";
    const text = last.text || TYPE_PREVIEW[last.type] || "Mensagem";
    const label = last.text && TYPE_PREVIEW[last.type] && last.type !== "text" ? TYPE_PREVIEW[last.type] + " " + last.text : (TYPE_PREVIEW[last.type] && !last.text ? TYPE_PREVIEW[last.type] : text);
    return (last.direction === "outbound" ? tickHtml(last.status) : "") + esc(label);
  }
  function rowHtml(item) {
    const unread = isUnread(item);
    const stamp = asDate(item.last_message?.at || item.last_activity_at);
    const tags = [];
    if (String(item.mode || "").toLowerCase() !== "paused" && item.human_required) tags.push('<span class="human">Atendente</span>');
    if (item.is_in_orders) tags.push('<span class="order">Pedido</span>');
    else if (item.is_interested) tags.push("<span>Interessado</span>");
    for (const label of (Array.isArray(item.labels) ? item.labels : []).slice(0, 2)) tags.push(`<span>${esc(label.name || "Etiqueta")}</span>`);
    return `<button type="button" class="row${unread ? " unread" : ""}" data-id="${esc(item.id)}"${item.id === state.selectedId ? ' aria-current="true"' : ""}>
      ${avatarHtml(item, false)}
      <div class="row-main"><div class="row-top"><b>${item.is_favorite ? "⭐ " : ""}${esc(displayName(item))}</b><small>${stamp ? esc(dayLabel(stamp, true)) : ""}</small></div>
      <div class="row-bot"><p>${previewHtml(item)}</p>${unread ? (item.unread_count > 0 ? `<span class="badge" aria-label="${item.unread_count} não lida${item.unread_count === 1 ? "" : "s"}">${item.unread_count > 99 ? "99+" : item.unread_count}</span>` : '<span class="dot" aria-label="Não lida"></span>') : ""}</div>
      ${tags.length ? `<div class="tags">${tags.join("")}</div>` : ""}</div></button>`;
  }
  function visibleItems() {
    let items = state.items;
    if (state.chip === "unread") items = items.filter(isUnread);
    const text = state.search.trim();
    if (text && text.replace(/\D/g, "").length < 4) {
      const needle = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      items = items.filter((item) => displayName(item).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().includes(needle));
    }
    return items;
  }
  function renderList() {
    const host = $("list");
    const top = host.scrollTop;
    const items = visibleItems();
    host.innerHTML = items.length ? items.map(rowHtml).join("") : `<p class="empty-list">${state.listBusy ? "Carregando…" : "Nenhuma conversa aqui."}</p>`;
    host.scrollTop = top;
    $("list-more").hidden = !state.cursor;
    renderSegments();
    const unread = state.items.filter(isUnread).length;
    document.title = (unread ? "(" + unread + ") " : "") + "Atendimento · Dona Antônia";
  }
  function renderSegments() {
    const host = $("seg");
    const counts = new Map();
    for (const item of state.items) if (isUnread(item)) counts.set(item.channel_number, (counts.get(item.channel_number) || 0) + 1);
    const total = state.items.filter(isUnread).length;
    const buttons = [`<button type="button" role="tab" data-account="" aria-selected="${state.account === ""}">Todas${total ? `<i>${total}</i>` : ""}</button>`];
    for (const account of state.accounts.filter((a) => a.active !== false)) {
      const n = counts.get(account.number_last4) || 0;
      buttons.push(`<button type="button" role="tab" data-account="${esc(account.id)}" aria-selected="${state.account === account.id}">${esc(account.number_last4 || account.name)}${n ? `<i>${n}</i>` : ""}</button>`);
    }
    host.innerHTML = buttons.join("");
  }
  const CHIPS = [["all", "Todas"], ["unread", "Não lidas"], ["human", "Atendente"], ["favorites", "⭐ Favoritas"], ["interested", "Interessados"], ["orders", "Pedidos"]];
  function renderChips() {
    const active = state.labelFilter && (state.labels || []).find((label) => label.id === state.labelFilter);
    const labelChip = `<button type="button" data-chip="label" aria-pressed="${Boolean(state.labelFilter)}">🏷️ ${active ? esc(active.name) + " ×" : "Etiqueta"}</button>`;
    $("chips").innerHTML = CHIPS.map(([id, label]) => `<button type="button" data-chip="${id}" aria-pressed="${state.chip === id}">${label}</button>`).join("") + labelChip;
  }

  async function loadList({ append = false, silent = false } = {}) {
    if (append && state.listBusy) return;
    const digits = state.search.replace(/\D/g, "");
    const requestId = ++state.listRequest;
    state.listBusy = true;
    if (!silent && !append) { state.cursor = null; $("list-status").textContent = "Carregando conversas…"; }
    try {
      const data = await request("whatsapp_conversation_list", {
        cursor: append ? state.cursor : null,
        quick_filter: ["favorites", "interested", "orders"].includes(state.chip) ? state.chip : "all",
        filter: state.chip === "human" ? "human" : "all",
        search: digits.length >= 4 ? digits : "",
        account_id: state.account || "",
        label_id: state.labelFilter || "",
      });
      if (requestId !== state.listRequest) return;
      const incoming = Array.isArray(data.items) ? data.items : [];
      if (Array.isArray(data.accounts) && data.accounts.length) state.accounts = data.accounts;
      const before = new Map(state.items.map((item) => [item.id, item]));
      if (append) {
        const known = new Set(state.items.map((item) => item.id));
        state.items = state.items.concat(incoming.filter((item) => !known.has(item.id)));
        state.cursor = data.next_cursor || null;
      } else if (silent) {
        const ids = new Set(incoming.map((item) => item.id));
        state.items = incoming.concat(state.items.filter((item) => !ids.has(item.id)));
        state.cursor = state.cursor || data.next_cursor || null;
      } else {
        state.items = incoming;
        state.cursor = data.next_cursor || null;
      }
      // aviso quando chega mensagem nova do cliente (depois da primeira carga)
      if (!state.firstLoad && (silent || append === false)) {
        const fresh = incoming.filter((item) => {
          const at = lastInboundAt(item);
          const prev = before.get(item.id);
          const prevAt = prev ? lastInboundAt(prev) : null;
          return at && isUnread(item) && item.id !== state.selectedId && (!prevAt || new Date(at) > new Date(prevAt));
        });
        if (fresh.length) beep();
      }
      state.firstLoad = false;
      const total = Number(data.total) || state.items.length;
      $("list-status").textContent = total + " conversa" + (total === 1 ? "" : "s") + " · mais recentes primeiro";
      renderList();
    } catch (error) {
      if (requestId !== state.listRequest) return;
      if (!silent) $("list-status").textContent = error instanceof Error ? error.message : "Não foi possível carregar as conversas.";
    } finally {
      if (requestId === state.listRequest) state.listBusy = false;
    }
  }

  // ---------- conversa ----------
  const isOpenWindow = () => {
    const at = state.conv?.last_inbound_at || state.items.find((item) => item.id === state.selectedId)?.last_inbound_at;
    const date = at ? asDate(at) : null;
    return Boolean(date && Date.now() - date.getTime() < WINDOW_MS);
  };
  function windowText() {
    const at = state.conv?.last_inbound_at || state.items.find((item) => item.id === state.selectedId)?.last_inbound_at;
    const date = at ? asDate(at) : null;
    if (!date) return "";
    const left = WINDOW_MS - (Date.now() - date.getTime());
    if (left <= 0) return "janela fechada";
    const hours = Math.floor(left / 3600000);
    return hours >= 1 ? "responde por mais " + hours + " h" : "responde por mais " + Math.max(1, Math.round(left / 60000)) + " min";
  }
  function currentItem() {
    return Object.assign({}, state.items.find((item) => item.id === state.selectedId) || {}, state.conv || {}, { id: state.selectedId });
  }
  function renderHeader() {
    const item = currentItem();
    $("chat-avatar").outerHTML = avatarHtml(item, true).replace('class="avatar sm"', 'id="chat-avatar" class="avatar sm"');
    $("chat-name").textContent = displayName(item);
    const ana = String(item.mode || "").toLowerCase();
    $("chat-sub").textContent = [item.channel_number ? "número " + item.channel_number : "", windowText(), ana === "paused" ? "ANA desligada" : ana === "ai" ? "ANA ativa" : ""].filter(Boolean).join(" · ");
    const fav = $("btn-fav");
    const on = item.is_favorite === true;
    fav.setAttribute("aria-pressed", String(on));
    fav.setAttribute("aria-label", on ? "Remover dos favoritos" : "Favoritar");
    const banner = $("ana-banner");
    if (ana === "ai") {
      banner.hidden = false;
      banner.className = "ana-banner";
      banner.innerHTML = '<span>🤖 A ANA está atendendo esta conversa</span><button type="button" data-ana="off">Assumir</button>';
    } else if (ana === "paused") {
      banner.hidden = false;
      banner.className = "ana-banner off";
      banner.innerHTML = '<span>A ANA está desligada nesta conversa</span><button type="button" data-ana="on">Religar ANA</button>';
    } else banner.hidden = true;
    syncComposer();
  }

  const linkify = (text) => esc(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  function mediaHtml(message) {
    const type = message.message_type;
    const cached = state.media.get(message.id);
    const caption = message.text_body && type !== "audio" ? `<div>${linkify(message.text_body)}</div>` : "";
    if (cached && Date.now() < cached.until) {
      if (type === "image") return `<div class="media"><img src="${esc(cached.url)}" alt="${esc(message.text_body || "Foto")}" loading="lazy"></div>${caption}`;
      if (type === "audio") return `<div class="media"><audio controls preload="metadata" src="${esc(cached.url)}"></audio></div>`;
      if (type === "video") return `<div class="media"><video controls playsinline preload="metadata" src="${esc(cached.url)}"></video></div>${caption}`;
      return `<div class="media"><a class="file-link" href="${esc(cached.url)}" target="_blank" rel="noopener noreferrer">📄 ${esc(cached.filename || message.media_filename || "Baixar documento")}</a></div>${caption}`;
    }
    const labels = { image: ["🖼", "Foto", "Toque para abrir"], audio: ["▶", "Áudio", "Toque para ouvir"], video: ["▶", "Vídeo", "Toque para assistir"], document: ["↓", message.media_filename || "Documento", "Toque para baixar"] };
    const [icon, title, hint] = labels[type] || labels.document;
    return `<div class="media"><button type="button" class="media-btn" data-media="${esc(message.id)}" data-type="${esc(type)}"><i>${icon}</i><span><b>${esc(title)}</b><small>${esc(hint)}</small></span></button></div>${caption}`;
  }
  function locationHtml(message) {
    const loc = message.location;
    const lat = Number(loc?.latitude), lng = Number(loc?.longitude);
    const ok = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    const address = String(loc?.address || message.text_body || "").trim();
    return `<div class="loc"><div class="map">📍</div><div class="n"><b>${esc(loc?.name || "Localização")}</b>${address ? `<span>${esc(address)}</span>` : ""}${ok ? `<a href="https://maps.google.com/?q=${encodeURIComponent(lat + "," + lng)}" target="_blank" rel="noopener noreferrer">Abrir no mapa</a>` : ""}</div></div>`;
  }
  function noteHtml(message) {
    const stamp = asDate(message.message_at);
    const lines = String(message.text_body || "").split("\n");
    const [title, ...rest] = lines;
    return `<article class="note-card" data-id="${esc(message.id)}"><b>${esc(title || "Aviso")}</b><div>${rest.map((line) => `<p>${esc(line)}</p>`).join("")}</div><span class="meta">Só a equipe vê${stamp ? " · " + hhmm(stamp) : ""}</span></article>`;
  }
  function bubbleHtml(message, local) {
    if (message.direction === "internal") return noteHtml(message);
    const type = String(message.message_type || "").toLowerCase();
    const out = message.direction === "outbound";
    let body;
    if (["image", "audio", "video", "document"].includes(type)) body = mediaHtml(message);
    else if (type === "location") body = locationHtml(message);
    else body = linkify(String(message.text_body || "").trim() || TYPE_PREVIEW[type] || "Conteúdo não disponível");
    const stamp = asDate(message.message_at);
    return `<article class="msg ${out ? "out" : "in"}${local ? " local" : ""}" data-id="${esc(message.id)}">${body}<span class="meta">${stamp ? hhmm(stamp) : ""}${out ? tickHtml(message.status_current) : ""}</span></article>`;
  }
  function renderMessages({ keepBottom = true, prependFrom = null } = {}) {
    const host = $("messages");
    const nearBottom = host.scrollHeight - host.scrollTop - host.clientHeight < 140;
    const oldHeight = host.scrollHeight;
    const parts = [];
    if (state.before) parts.push('<button type="button" class="older" id="btn-older">Mensagens anteriores</button>');
    let lastDay = "";
    const all = state.messages.concat(state.locals);
    for (const message of all) {
      const date = asDate(message.message_at);
      const label = date ? dayLabel(date, false) : "";
      if (label && label !== lastDay) { parts.push(`<div class="day">${esc(label)}</div>`); lastDay = label; }
      parts.push(bubbleHtml(message, String(message.id).startsWith("local-")));
    }
    if (!all.length) parts.push('<div class="day">Sem mensagens</div>');
    host.innerHTML = parts.join("");
    if (prependFrom) host.scrollTop = host.scrollHeight - oldHeight + prependFrom;
    else if (keepBottom && nearBottom) host.scrollTop = host.scrollHeight;
    autoLoadImages();
  }
  let imageObserver = null;
  function autoLoadImages() {
    if (!("IntersectionObserver" in window)) return;
    imageObserver = imageObserver || new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) { imageObserver.unobserve(entry.target); void loadMedia(entry.target); }
    }, { root: $("messages"), rootMargin: "200px" });
    imageObserver.disconnect();
    for (const node of $("messages").querySelectorAll('.media-btn[data-type="image"]')) imageObserver.observe(node);
  }
  async function loadMedia(button) {
    const id = button.dataset.media;
    const conversationId = state.selectedId;
    if (!id || !conversationId || button.dataset.busy) return;
    button.dataset.busy = "1";
    try {
      const data = await request("whatsapp_conversation_media", { conversation_id: conversationId, message_id: id });
      const url = new URL(data.url);
      if (url.protocol !== "https:" || url.origin !== new URL(base).origin) throw new Error("invalid_media_url");
      state.media.set(id, { url: url.href, filename: data.filename || "", until: Date.now() + 8 * 60 * 1000 });
      if (state.selectedId === conversationId) renderMessages({ keepBottom: false });
    } catch (error) {
      delete button.dataset.busy;
      const hint = button.querySelector("small");
      if (hint) hint.textContent = error?.code === "media_not_cached" || error?.code === "media_not_available" ? "Arquivo indisponível" : "Não abriu. Toque para tentar de novo.";
    }
  }

  const messageSignature = (list) => list.map((m) => m.id + ":" + m.status_current).join("|");
  async function loadMessages({ silent = false, older = false } = {}) {
    const id = state.selectedId;
    if (!id || state.msgBusy) return;
    state.msgBusy = true;
    const cursor = older ? state.before : null;
    try {
      const data = await request("whatsapp_conversation_messages", { conversation_id: id, before_created_at: cursor?.created_at || "", before_id: cursor?.id || "", include_notes: true });
      if (state.selectedId !== id) return;
      state.conv = Object.assign({}, state.conv || {}, data.conversation || {});
      const incoming = Array.isArray(data.messages) ? data.messages : [];
      if (older) {
        const host = $("messages");
        const keep = host.scrollTop;
        const known = new Set(state.messages.map((m) => m.id));
        state.messages = incoming.filter((m) => !known.has(m.id)).concat(state.messages);
        state.before = data.next_before || null;
        renderMessages({ prependFrom: keep });
      } else {
        const previous = messageSignature(state.messages);
        const hadInbound = state.messages.filter((m) => m.direction === "inbound").length;
        // mantém mensagens mais antigas já carregadas; a página mais nova substitui pelo id
        const ids = new Set(incoming.map((m) => m.id));
        const olderKept = state.messages.filter((m) => !ids.has(m.id) && incoming.length && String(m.message_at) < String(incoming[0].message_at));
        state.messages = olderKept.concat(incoming);
        if (!silent || !olderKept.length) state.before = data.next_before || state.before;
        if (state.locals.length) state.locals = state.locals.filter((l) => !incoming.some((m) => m.direction === "outbound" && m.text_body === l.text_body && Math.abs(new Date(m.message_at) - new Date(l.message_at)) < 120000));
        if (messageSignature(state.messages) !== previous || !silent) renderMessages();
        if (silent && incoming.filter((m) => m.direction === "inbound").length + olderKept.filter((m) => m.direction === "inbound").length > hadInbound) beep();
        markSeen(id);
        renderList();
      }
      renderHeader();
    } catch (error) {
      if (!silent && state.selectedId === id) toast(error instanceof Error ? error.message : "Não foi possível abrir a conversa.");
    } finally {
      state.msgBusy = false;
    }
  }

  async function openConversation(id, { push = true } = {}) {
    if (!id) return;
    if (state.selectedId) state.drafts.set(state.selectedId, $("draft").value);
    state.selectedId = id;
    state.conv = null;
    state.messages = [];
    state.locals = [];
    state.before = null;
    state.file = null;
    $("chat-empty").hidden = true;
    $("chat-body").hidden = false;
    $("draft").value = state.drafts.get(id) || "";
    $("atend").classList.add("in-chat");
    if (push && history.state?.chat !== id) history.pushState({ chat: id }, "");
    renderFileBar();
    renderHeader();
    $("messages").innerHTML = '<div class="day">Carregando…</div>';
    markSeen(id, { force: true });
    renderList();
    state.msgBusy = false;
    await loadMessages();
    $("messages").scrollTop = $("messages").scrollHeight;
    refreshAlerts();
    autosize();
  }
  function closeConversation() {
    finishRecording(true);
    if (state.selectedId) state.drafts.set(state.selectedId, $("draft").value);
    state.selectedId = "";
    $("atend").classList.remove("in-chat");
    $("chat-body").hidden = true;
    $("chat-empty").hidden = false;
    renderList();
  }
  window.addEventListener("popstate", () => { if (!history.state?.chat && state.selectedId) closeConversation(); });

  // ---------- escrever e enviar ----------
  function autosize() {
    const box = $("draft");
    box.style.height = "auto";
    box.style.height = Math.min(box.scrollHeight, 128) + "px";
  }
  const rec = { recorder: null, stream: null, chunks: [], timer: 0, started: 0, cancel: false, info: null };
  function syncComposer() {
    const open = isOpenWindow();
    $("composer").hidden = !open || Boolean(rec.recorder);
    $("quick").hidden = !open || !quickList().length || !state.quickShown;
    const note = $("closed-note");
    note.hidden = open || !state.selectedId;
    if (!open) note.innerHTML = "<b>A janela de 24 horas fechou.</b><br>Passou um dia desde a última mensagem do cliente, e o WhatsApp só permite responder com um modelo aprovado. Quando o cliente escrever de novo, a janela abre.";
    const locked = state.uncertain.has(state.selectedId);
    const text = $("draft").value.trim();
    const mic = open && !locked && !text && !state.file && !state.sending.has(state.selectedId) && Boolean(recorderType());
    $("btn-mic").hidden = !mic;
    $("btn-send").hidden = mic;
    $("btn-send").disabled = !open || locked || state.sending.has(state.selectedId) || (!text && !state.file) || $("draft").value.length > (state.file ? 1024 : 4000);
  }
  function refreshAlerts() {
    const alert = $("send-alert");
    const pending = state.uncertain.get(state.selectedId);
    if (!pending) { alert.hidden = true; return; }
    alert.hidden = false;
    alert.innerHTML = '<span>Não deu para confirmar o último envio. Confira antes de mandar de novo.</span><button type="button" data-check-send>Conferir</button>';
    syncComposer();
  }
  const sendError = (error) => {
    const code = error?.code || "";
    const map = {
      service_window_closed: "A janela de 24 horas fechou. Só dá para responder quando o cliente escrever de novo.",
      human_send_not_homologated: "Este número ainda não está liberado para atendimento pelo Admin.",
      meta_transport_not_configured: "O envio de mensagens não está configurado.",
      meta_canary_destination_blocked: "Este contato não está liberado para envio.",
      rate_limited: "Muitas mensagens seguidas. Aguarde um pouco.",
      media_file_too_large: "O arquivo é grande demais para este formato.",
      meta_media_type_not_allowed: "O WhatsApp não aceita este tipo de arquivo.",
      media_caption_too_long: "A legenda passou de 1.024 letras.",
    };
    return map[code] || (code.startsWith("meta_media_") ? "O arquivo não passou na conferência de formato." : (error instanceof Error ? error.message : "Não foi possível enviar."));
  };
  const isUncertain = (error) => error?.data?.uncertain === true || error?.code === "meta_send_uncertain" || error?.code === "duplicate_not_dispatchable" || !error?.status || (error?.status >= 500 && error?.data?.uncertain !== false);
  const uid = (prefix) => prefix + ":" + (window.crypto?.randomUUID ? window.crypto.randomUUID() : Date.now() + ":" + Math.random().toString(36).slice(2, 14));

  async function sendCurrent(event) {
    event.preventDefault();
    const id = state.selectedId;
    if (!id || state.sending.has(id) || state.uncertain.has(id) || !isOpenWindow()) return;
    const box = $("draft");
    const text = box.value.trim();
    if (state.file) return sendFile(id, text);
    if (!text) return;
    let pending = state.pendingText.get(id);
    if (!pending || pending.text !== text) { pending = { key: uid("admin-text"), text }; state.pendingText.set(id, pending); }
    state.sending.add(id);
    const local = { id: "local-" + pending.key, direction: "outbound", message_type: "text", text_body: text, status_current: "pending", message_at: new Date().toISOString() };
    state.locals.push(local);
    box.value = "";
    state.drafts.set(id, "");
    autosize();
    renderMessages();
    syncComposer();
    try {
      await request("whatsapp_conversation_send_text", { conversation_id: id, text, idempotency_key: pending.key });
      state.pendingText.delete(id);
      state.sending.delete(id);
      await loadMessages({ silent: true });
      state.locals = state.locals.filter((l) => l.id !== local.id);
      if (state.selectedId === id) renderMessages();
      void loadList({ silent: true });
    } catch (error) {
      state.sending.delete(id);
      if (isUncertain(error)) state.uncertain.set(id, { key: pending.key, text, type: "text" });
      else { state.pendingText.delete(id); state.locals = state.locals.filter((l) => l.id !== local.id); if (state.selectedId === id && !box.value) { box.value = text; autosize(); } }
      if (state.selectedId === id) { renderMessages(); toast(sendError(error)); refreshAlerts(); }
    }
    syncComposer();
  }

  async function sendFile(id, caption) {
    const file = state.file;
    if (!file) return;
    if (caption.length > 1024) { toast("A legenda passou de 1.024 letras."); return; }
    const fingerprint = [id, file.name, file.size, file.lastModified, caption].join("|");
    if (!state.pendingMedia || state.pendingMedia.fingerprint !== fingerprint) state.pendingMedia = { key: uid("admin-media"), fingerprint };
    const pending = state.pendingMedia;
    state.sending.add(id);
    syncComposer();
    toast("Enviando…");
    try {
      const form = new FormData();
      form.set("conversation_id", id);
      form.set("idempotency_key", pending.key);
      form.set("caption", caption);
      form.set("file", file, file.name);
      const response = await fetch(endpoint + "?action=whatsapp_conversation_send_media", {
        method: "POST", headers: { apikey: key, "x-admin-code": window.DonaAdminAuth?.getCode?.() || "" }, body: form, cache: "no-store", signal: AbortSignal.timeout(60000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) {
        const error = new Error(data.message || data.error || "Não foi possível enviar o arquivo.");
        error.code = data.error || ""; error.status = response.status; error.data = data;
        throw error;
      }
      state.pendingMedia = null;
      state.file = null;
      $("draft").value = "";
      state.drafts.set(id, "");
      autosize();
      renderFileBar();
      state.sending.delete(id);
      await loadMessages({ silent: true });
      renderMessages();
      void loadList({ silent: true });
    } catch (error) {
      state.sending.delete(id);
      if (isUncertain(error)) { state.uncertain.set(id, { key: pending.key, text: caption, type: "media" }); refreshAlerts(); }
      else state.pendingMedia = null;
      toast(sendError(error));
    }
    syncComposer();
  }

  async function checkSend() {
    const id = state.selectedId;
    const pending = state.uncertain.get(id);
    if (!id || !pending) return;
    try {
      const result = await request("whatsapp_conversation_send_status", { conversation_id: id, idempotency_key: pending.key });
      const status = String(result.status || "unknown").toLowerCase();
      if (["sent", "delivered", "read"].includes(status)) {
        state.uncertain.delete(id); state.pendingText.delete(id); state.pendingMedia = null;
        if (pending.type === "media") { state.file = null; renderFileBar(); }
        $("draft").value = ""; autosize();
        toast("Envio confirmado.");
        await loadMessages({ silent: true });
      } else if (status === "failed" || status === "rejected") {
        state.uncertain.delete(id); state.pendingText.delete(id); state.pendingMedia = null;
        if (pending.type === "text" && !$("draft").value) { $("draft").value = pending.text; autosize(); }
        toast("Este envio não saiu. Você pode mandar de novo.");
      } else toast("Ainda sem confirmação. Tente conferir de novo em instantes.");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Não consegui conferir agora.");
    }
    refreshAlerts();
    syncComposer();
  }

  // ---------- gravar áudio ----------
  // O WhatsApp só aceita áudio em alguns formatos (m4a/aac, ogg com opus, mp3). Se o navegador só grava em outro (webm), o botão não aparece.
  const REC_TYPES = [["audio/mp4", "m4a"], ["audio/ogg;codecs=opus", "ogg"], ["audio/ogg", "ogg"], ["audio/mpeg", "mp3"]];
  function recorderType() {
    if (!navigator.mediaDevices?.getUserMedia || typeof window.MediaRecorder !== "function") return null;
    for (const [type, ext] of REC_TYPES) { try { if (window.MediaRecorder.isTypeSupported(type)) return { type, ext }; } catch (_) { /* tenta o próximo */ } }
    return null;
  }
  const clock = (ms) => { const total = Math.floor(ms / 1000); return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0"); };
  function stopStream() { if (rec.stream) rec.stream.getTracks().forEach((track) => track.stop()); rec.stream = null; clearInterval(rec.timer); }
  async function startRecording() {
    const info = recorderType();
    const id = state.selectedId;
    if (!info || !id || rec.recorder) return;
    try {
      rec.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (_) { toast("Não consegui usar o microfone. Libere o microfone para este site nas configurações."); return; }
    rec.info = info; rec.chunks = []; rec.cancel = false;
    const recorder = new window.MediaRecorder(rec.stream, { mimeType: info.type });
    rec.recorder = recorder;
    recorder.addEventListener("dataavailable", (event) => { if (event.data && event.data.size) rec.chunks.push(event.data); });
    recorder.addEventListener("stop", () => {
      const chunks = rec.chunks; rec.chunks = []; rec.recorder = null; stopStream();
      $("rec-bar").hidden = true; $("composer").hidden = !isOpenWindow(); syncComposer();
      if (rec.cancel || !chunks.length || state.selectedId !== id) return;
      const blob = new Blob(chunks, { type: info.type.split(";")[0] });
      if (blob.size < 800) { toast("Gravação muito curta."); return; }
      const file = new File([blob], "audio-" + Date.now() + "." + info.ext, { type: blob.type });
      state.file = file; state.pendingMedia = null;
      void sendFile(id, "");
    });
    recorder.start(250);
    rec.started = Date.now();
    $("rec-time").textContent = "0:00";
    $("composer").hidden = true;
    $("rec-bar").hidden = false;
    rec.timer = setInterval(() => { $("rec-time").textContent = clock(Date.now() - rec.started); if (Date.now() - rec.started > 5 * 60 * 1000) finishRecording(false); }, 250);
  }
  function finishRecording(cancel) {
    if (!rec.recorder) return;
    rec.cancel = cancel;
    try { rec.recorder.stop(); } catch (_) { rec.recorder = null; stopStream(); $("rec-bar").hidden = true; syncComposer(); }
  }

  // ---------- anexos ----------
  const fileKind = (file) => file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : file.type.startsWith("audio/") ? "audio" : "document";
  function setFile(file) {
    if (!file) return;
    const kind = fileKind(file);
    if (file.size > MAX_FILE[kind] * 1024 * 1024) { toast("Arquivo grande demais: o limite é " + MAX_FILE[kind] + " MB."); return; }
    state.file = file;
    state.pendingMedia = null;
    renderFileBar();
    syncComposer();
    $("draft").focus();
  }
  function renderFileBar() {
    const bar = $("file-bar");
    const file = state.file;
    bar.hidden = !file;
    if (!file) { bar.innerHTML = ""; return; }
    const size = file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(file.size / 1024)) + " KB";
    const thumb = file.type.startsWith("image/") ? `<img alt="" src="${esc(URL.createObjectURL(file))}">` : '<span style="flex:none;font-size:1.6rem">📎</span>';
    bar.innerHTML = `${thumb}<span>${esc(file.name)}<small>${size} · escreva uma legenda, se quiser</small></span><button type="button" data-remove-file aria-label="Remover anexo">×</button>`;
  }

  // ---------- janelas de baixo ----------
  function openSheet(html) { $("sheet").innerHTML = html; $("sheet").hidden = false; $("sheet-shade").hidden = false; }
  function closeSheet() { $("sheet").hidden = true; $("sheet-shade").hidden = true; $("sheet").innerHTML = ""; }
  $("sheet-shade").addEventListener("click", closeSheet);
  function attachSheet() {
    openSheet(`<h3>Enviar</h3><div class="grid">
      <button type="button" data-pick="camera"><i style="background:#d3396d">📷</i>Câmera</button>
      <button type="button" data-pick="photo"><i style="background:#ac44cf">🖼️</i>Fotos</button>
      <button type="button" data-pick="doc"><i style="background:#7e57c2">📄</i>Documento</button>
      <button type="button" data-pick="audio"><i style="background:#ff7043">🎧</i>Áudio</button></div>`);
  }
  // Respostas prontas: ficam no servidor (valem em qualquer aparelho). Se o servidor não responder, usa as deste aparelho.
  const quickList = () => state.quick ? state.quick.map((reply) => ({ title: reply.title, body: reply.body })) : (() => { const list = store.get(LS.quick, null); return (Array.isArray(list) ? list : DEFAULT_QUICK).map((text) => ({ title: text.slice(0, 28), body: text })); })();
  async function loadQuick() {
    try {
      const data = await request("whatsapp_quick_replies_list");
      state.quick = Array.isArray(data.replies) ? data.replies : null;
    } catch (_) { state.quick = null; }
    renderQuick();
  }
  async function addQuick(title, text) {
    if (state.quick) {
      try { const data = await request("whatsapp_quick_reply_save", { title, body: text }); state.quick = state.quick.concat([data.reply]); return; }
      catch (error) { toast(error instanceof Error ? error.message : "Não consegui salvar."); return; }
    }
    store.set(LS.quick, quickList().map((q) => q.body).concat([text]).slice(0, 20));
  }
  async function deleteQuick(index) {
    if (state.quick) {
      const reply = state.quick[index];
      if (!reply) return;
      try { await request("whatsapp_quick_reply_delete", { id: reply.id }); state.quick.splice(index, 1); }
      catch (error) { toast(error instanceof Error ? error.message : "Não consegui apagar."); }
      return;
    }
    const list = quickList().map((q) => q.body); list.splice(index, 1); store.set(LS.quick, list);
  }
  function renderQuick() {
    const host = $("quick");
    // Painel que sobe acima do campo de escrever: cada resposta mostra o título e o começo do texto (toque em ⌄ para ver tudo).
    const cards = quickList().map((reply, i) => `<div class="quick-card"><button type="button" class="quick-pick" data-quick="${i}"><b>${esc(reply.title)}</b><span>${esc(reply.body)}</span></button><button type="button" class="quick-more" data-qx aria-label="Ver o texto completo" aria-expanded="false">⌄</button></div>`).join("");
    host.innerHTML = `<div class="quick-head"><b>Respostas prontas</b><span><button type="button" data-quick-manage>Gerenciar</button><button type="button" data-quick-close aria-label="Fechar">×</button></span></div><div class="quick-list">${cards}</div>`;
  }
  function quickSheet() {
    const rows = quickList().map((reply, i) => `<div class="qr-item"><span><b>${esc(reply.title)}</b><small>${esc(reply.body.slice(0, 90))}${reply.body.length > 90 ? "…" : ""}</small></span><button type="button" data-qr-del="${i}" aria-label="Apagar">×</button></div>`).join("");
    openSheet(`<h3>Respostas prontas</h3>${rows || '<p class="empty-list">Nenhuma ainda.</p>'}
      <form class="qr-add" id="qr-form"><input id="qr-title" maxlength="80" placeholder="Nome (ex.: Pagamento)" autocomplete="off"><textarea id="qr-input" maxlength="1000" rows="3" placeholder="Texto da resposta pronta" autocomplete="off"></textarea><button type="submit">Salvar</button></form>
      <p class="list-status">${state.quick ? "Valem em todos os aparelhos." : "Ficam guardadas neste aparelho."} Toque numa delas, na conversa, para colocar o texto na mensagem.</p>`);
  }
  const LABEL_COLORS = ["#7e3029", "#d9534f", "#e67e22", "#d4a017", "#2a7f62", "#1f8a70", "#3d7a8a", "#4a5fa8", "#8a4a8c", "#6b6b6b"];
  async function ensureLabels(force = false) {
    if (state.labels && !force) return true;
    try { state.labels = (await request("whatsapp_labels_list")).labels || []; renderChips(); return true; }
    catch (error) { openSheet(`<h3>Etiquetas</h3><p class="list-status">${esc(error instanceof Error ? error.message : "Não foi possível carregar.")}</p>`); return false; }
  }
  // mode: "apply" (marcar na conversa aberta), "filter" (filtrar a lista) ou "manage" (só criar e editar)
  async function labelSheet(mode = "apply") {
    state.labelMode = mode;
    openSheet('<h3>Etiquetas</h3><p class="list-status">Carregando…</p>');
    if (await ensureLabels()) drawLabelSheet();
  }
  function drawLabelSheet() {
    const mode = state.labelMode;
    const item = currentItem();
    const manual = new Set((item.manual_label_ids || []).map(String));
    const auto = new Set((item.auto_label_ids || []).map(String));
    const rows = (state.labels || []).map((label) => {
      const on = mode === "apply" && (manual.has(label.id) || auto.has(label.id));
      const locked = label.system_managed === true || auto.has(label.id);
      const main = mode === "manage"
        ? `<span class="lab-name"><i style="background:${esc(label.color)}"></i>${esc(label.name)}</span>`
        : `<button type="button" class="lab-pick" data-label-${mode === "filter" ? "filter" : "apply"}="${esc(label.id)}" aria-pressed="${on}"${mode === "apply" && locked ? " disabled" : ""}><i style="background:${esc(label.color)}"></i>${esc(label.name)}${locked && mode === "apply" ? " · automática" : ""}</button>`;
      return `<div class="lab-row">${main}<button type="button" class="lab-edit" data-label-edit="${esc(label.id)}" aria-label="Editar ${esc(label.name)}">✎</button></div>`;
    }).join("");
    const title = mode === "filter" ? "Filtrar por etiqueta" : mode === "manage" ? "Etiquetas" : "Etiquetas da conversa";
    openSheet(`<h3>${title}</h3><div class="lab-list">${rows || '<p class="list-status">Nenhuma etiqueta criada ainda.</p>'}</div>
      <button type="button" class="primary wide" data-label-new>+ Nova etiqueta</button>`);
  }
  function labelForm(label) {
    const color = (label && label.color) || LABEL_COLORS[0];
    const swatches = LABEL_COLORS.map((c) => `<button type="button" class="swatch" data-swatch="${c}" style="background:${c}" aria-pressed="${c === color.toLowerCase()}" aria-label="Cor ${c}"></button>`).join("");
    const locked = label && label.system_managed === true;
    openSheet(`<h3>${label ? "Editar etiqueta" : "Nova etiqueta"}</h3>
      <form id="label-form" data-id="${label ? esc(label.id) : ""}" data-color="${esc(color)}" class="label-form">
        <input id="label-name" maxlength="60" placeholder="Nome da etiqueta" value="${label ? esc(label.name) : ""}" autocomplete="off"${locked ? " readonly" : ""} required>
        ${locked ? '<p class="list-status">O nome desta etiqueta é usado por uma automação. Só a cor pode mudar.</p>' : ""}
        <div class="swatches">${swatches}</div>
        <div class="label-actions"><button type="button" data-label-back>Voltar</button>${label && !locked ? '<button type="button" class="danger-btn" data-label-delete>Excluir</button>' : ""}<button type="submit" class="primary">Salvar</button></div>
      </form>`);
    if (!label) setTimeout(() => $("label-name")?.focus(), 100);
  }
  async function saveLabel(form) {
    const id = form.dataset.id || "";
    const name = $("label-name").value.trim().replace(/\s+/g, " ");
    if (name.length < 2) { toast("Digite um nome com pelo menos 2 letras."); return; }
    try {
      const result = await request("whatsapp_label_save", { id, name, color: form.dataset.color });
      const saved = result.label;
      if (!saved?.id) throw new Error("O servidor não devolveu a etiqueta.");
      const list = state.labels || (state.labels = []);
      const at = list.findIndex((label) => label.id === saved.id);
      if (at >= 0) list[at] = saved; else list.push(saved);
      list.sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || a.name.localeCompare(b.name, "pt-BR"));
      toast(id ? "Etiqueta atualizada." : "Etiqueta criada.");
      renderChips();
      await loadList({ silent: true });
      if (state.selectedId && state.conv) await loadMessages({ silent: true });
      drawLabelSheet();
    } catch (error) { toast(error instanceof Error ? error.message : "Não consegui salvar a etiqueta."); }
  }
  async function deleteLabel(id) {
    const label = (state.labels || []).find((item) => item.id === id);
    if (!label || !window.confirm("Excluir a etiqueta “" + label.name + "”? Ela some das conversas e dos filtros.")) return;
    try {
      await request("whatsapp_label_deactivate", { id });
      state.labels = state.labels.filter((item) => item.id !== id);
      if (state.labelFilter === id) state.labelFilter = "";
      toast("Etiqueta excluída.");
      renderChips();
      await loadList({ silent: true });
      drawLabelSheet();
    } catch (error) { toast(error instanceof Error ? error.message : "Não consegui excluir."); }
  }
  async function toggleLabel(labelId) {
    const id = state.selectedId;
    const item = currentItem();
    const manual = new Set((item.manual_label_ids || []).map(String));
    if (manual.has(labelId)) manual.delete(labelId); else manual.add(labelId);
    try {
      const data = await request("whatsapp_conversation_labels_set", { conversation_id: id, label_ids: Array.from(manual) });
      state.conv = Object.assign({}, state.conv || {}, data);
      const listed = state.items.find((row) => row.id === id);
      if (listed) Object.assign(listed, data);
      drawLabelSheet();
      renderList();
    } catch (error) { toast(error instanceof Error ? error.message : "Não consegui salvar a etiqueta."); }
  }
  async function toggleFavorite() {
    const id = state.selectedId;
    if (!id || state.favoriteBusy) return;
    const item = currentItem();
    const on = item.is_favorite === true;
    state.favoriteBusy = true;
    try {
      await request("whatsapp_conversation_favorite", { mode: on ? "remove" : "add", conversation_id: id });
      const listed = state.items.find((row) => row.id === id);
      if (listed) listed.is_favorite = !on;
      state.conv = Object.assign({}, state.conv || {}, { is_favorite: !on });
      renderHeader();
      renderList();
      toast(on ? "Tirada dos favoritos." : "Conversa favoritada.");
    } catch (error) { toast(error instanceof Error ? error.message : "Não consegui favoritar."); }
    state.favoriteBusy = false;
  }
  async function setAna(enabled) {
    const id = state.selectedId;
    if (!id) return;
    if (!enabled && !window.confirm("Assumir a conversa e desligar a ANA aqui? Ela só volta quando você religar.")) return;
    try {
      const data = await request("whatsapp_conversation_ana_mode", { conversation_id: id, enabled });
      state.conv = Object.assign({}, state.conv || {}, data, { id });
      const listed = state.items.find((row) => row.id === id);
      if (listed) Object.assign(listed, data);
      renderHeader();
      renderList();
      toast(enabled ? "ANA religada nesta conversa." : "Você assumiu a conversa.");
    } catch (error) { toast(error instanceof Error ? error.message : "Não consegui mudar a ANA."); }
  }
  function chatMenu() {
    const item = currentItem();
    const ana = String(item.mode || "").toLowerCase();
    openSheet(`<div class="menu">
      <button type="button" data-menu="labels">🏷️ Etiquetas</button>
      <button type="button" data-menu="fav">${item.is_favorite ? "☆ Tirar dos favoritos" : "⭐ Favoritar"}</button>
      ${ana === "paused" ? '<button type="button" data-menu="ana-on">🤖 Religar a ANA</button>' : '<button type="button" data-menu="ana-off">✋ Assumir (desligar a ANA)</button>'}
      <button type="button" data-menu="quick">💬 Respostas prontas</button>
      <button type="button" data-menu="refresh">↻ Atualizar</button></div>`);
  }
  function listMenu() {
    openSheet(`<div class="menu">
      <button type="button" data-menu="fullscreen">⛶ Tela cheia</button>
      <button type="button" data-menu="push">🔔 Avisos com a tela fechada</button>
      <button type="button" data-menu="sound">${state.sound ? "🔔 Som de aviso: ligado" : "🔕 Som de aviso: desligado"}</button>
      <button type="button" data-menu="labels-manage">🏷️ Criar e editar etiquetas</button>
      <button type="button" data-menu="quick">💬 Respostas prontas</button>
      <button type="button" data-menu="refresh">↻ Atualizar</button>
      <button type="button" data-menu="admin">⚙️ Abrir o Admin</button>
      <button type="button" class="danger" data-menu="logout">Sair</button></div>`);
  }

  // ---------- eventos ----------
  $("list").addEventListener("click", (event) => { const row = event.target.closest(".row"); if (row) void openConversation(row.dataset.id); });
  $("seg").addEventListener("click", (event) => { const button = event.target.closest("button"); if (!button) return; state.account = button.dataset.account || ""; void loadList(); });
  $("chips").addEventListener("click", (event) => { const button = event.target.closest("button"); if (!button) return; if (button.dataset.chip === "label") { if (state.labelFilter) { state.labelFilter = ""; renderChips(); void loadList(); } else void labelSheet("filter"); return; } state.chip = button.dataset.chip; renderChips(); renderList(); if (state.chip !== "unread") void loadList(); });
  $("list-more").addEventListener("click", () => void loadList({ append: true }));
  $("btn-search").addEventListener("click", () => { const row = $("search-row"); row.hidden = !row.hidden; if (!row.hidden) $("search").focus(); else { $("search").value = ""; state.search = ""; void loadList(); } });
  let searchTimer = 0;
  $("search").addEventListener("input", () => { state.search = $("search").value; renderList(); clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (state.search.replace(/\D/g, "").length >= 4 || !state.search) void loadList(); }, 400); });
  $("btn-list-menu").addEventListener("click", listMenu);
  $("btn-chat-menu").addEventListener("click", chatMenu);
  $("btn-fav").addEventListener("click", () => void toggleFavorite());
  $("btn-back").addEventListener("click", () => { if (history.state?.chat) history.back(); else closeConversation(); });
  $("chat-title").addEventListener("click", chatMenu);
  $("btn-attach").addEventListener("click", attachSheet);
  $("btn-mic").addEventListener("click", () => void startRecording());
  $("rec-cancel").addEventListener("click", () => finishRecording(true));
  $("rec-send").addEventListener("click", () => finishRecording(false));
  $("btn-quick").addEventListener("click", () => { state.quickShown = !state.quickShown; renderQuick(); syncComposer(); });
  $("composer").addEventListener("submit", (event) => void sendCurrent(event));
  $("draft").addEventListener("input", () => { autosize(); syncComposer(); });
  $("ana-banner").addEventListener("click", (event) => { const button = event.target.closest("[data-ana]"); if (button) void setAna(button.dataset.ana === "on"); });
  $("send-alert").addEventListener("click", (event) => { if (event.target.closest("[data-check-send]")) void checkSend(); });
  $("file-bar").addEventListener("click", (event) => { if (event.target.closest("[data-remove-file]")) { state.file = null; state.pendingMedia = null; renderFileBar(); syncComposer(); } });
  $("quick").addEventListener("click", (event) => {
    if (event.target.closest("[data-quick-close]")) { state.quickShown = false; syncComposer(); return; }
    if (event.target.closest("[data-quick-manage]")) { state.quickShown = false; syncComposer(); quickSheet(); return; }
    const more = event.target.closest("[data-qx]");
    if (more) { const card = more.closest(".quick-card"); const open = card.classList.toggle("open"); more.setAttribute("aria-expanded", String(open)); more.textContent = open ? "⌃" : "⌄"; return; }
    const button = event.target.closest("[data-quick]");
    if (!button) return;
    const text = (quickList()[Number(button.dataset.quick)] || {}).body || "";
    const box = $("draft");
    box.value = (box.value ? box.value.replace(/\s*$/, " ") : "") + text;
    state.quickShown = false;
    autosize(); syncComposer(); box.focus();
  });
  $("messages").addEventListener("click", (event) => {
    if (event.target.closest("#btn-older")) { void loadMessages({ older: true }); return; }
    const media = event.target.closest(".media-btn");
    if (media) void loadMedia(media);
  });
  for (const [id, picker] of [["file-camera", "camera"], ["file-photo", "photo"], ["file-doc", "doc"], ["file-audio", "audio"]]) {
    $(id).addEventListener("change", () => { const file = $(id).files && $(id).files[0]; $(id).value = ""; if (file) setFile(file); });
    void picker;
  }
  $("sheet").addEventListener("click", (event) => {
    const pick = event.target.closest("[data-pick]");
    if (pick) { closeSheet(); $({ camera: "file-camera", photo: "file-photo", doc: "file-doc", audio: "file-audio" }[pick.dataset.pick]).click(); return; }
    const apply = event.target.closest("[data-label-apply]");
    if (apply) { void toggleLabel(apply.dataset.labelApply); return; }
    const filter = event.target.closest("[data-label-filter]");
    if (filter) { state.labelFilter = filter.dataset.labelFilter; closeSheet(); renderChips(); void loadList(); return; }
    const edit = event.target.closest("[data-label-edit]");
    if (edit) { labelForm((state.labels || []).find((l) => l.id === edit.dataset.labelEdit)); return; }
    if (event.target.closest("[data-label-new]")) { labelForm(null); return; }
    if (event.target.closest("[data-label-back]")) { drawLabelSheet(); return; }
    const push = event.target.closest("[data-push]");
    if (push) { const what = push.dataset.push; if (what === "on") void enablePush(); else if (what === "off") void disablePush(); else void testPush(); return; }
    const labelDel = event.target.closest("[data-label-delete]");
    if (labelDel) { void deleteLabel(labelDel.closest("form").dataset.id); return; }
    const swatch = event.target.closest("[data-swatch]");
    if (swatch) { const form = swatch.closest("form"); form.dataset.color = swatch.dataset.swatch; form.querySelectorAll(".swatch").forEach((b) => b.setAttribute("aria-pressed", String(b === swatch))); return; }
    const del = event.target.closest("[data-qr-del]");
    if (del) { void deleteQuick(Number(del.dataset.qrDel)).then(() => { renderQuick(); quickSheet(); }); return; }
    const menu = event.target.closest("[data-menu]");
    if (!menu) return;
    const action = menu.dataset.menu;
    if (action === "labels") void labelSheet("apply");
    else if (action === "labels-manage") void labelSheet("manage");
    else if (action === "quick") quickSheet();
    else if (action === "fav") { closeSheet(); void toggleFavorite(); }
    else if (action === "ana-on") { closeSheet(); void setAna(true); }
    else if (action === "ana-off") { closeSheet(); void setAna(false); }
    else if (action === "refresh") { closeSheet(); void refreshNow(); }
    else if (action === "push") void pushSheet();
    else if (action === "fullscreen") void fullscreenSheet();
    else if (action === "sound") { state.sound = !state.sound; store.set(LS.sound, state.sound); if (state.sound) beep(); listMenu(); }
    else if (action === "admin") location.href = "./";
    else if (action === "logout") { closeSheet(); $("admin-logout").click(); }
  });
  $("sheet").addEventListener("change", (event) => { if (event.target.id === "push-only-human") void savePushPreference(event.target.checked); });
  $("sheet").addEventListener("submit", (event) => {
    if (event.target.id === "label-form") { event.preventDefault(); void saveLabel(event.target); return; }
    if (event.target.id !== "qr-form") return;
    event.preventDefault();
    const text = $("qr-input").value.trim().slice(0, 1000);
    const title = $("qr-title").value.trim().slice(0, 80) || text.slice(0, 28);
    if (!text) return;
    void addQuick(title, text).then(() => { renderQuick(); quickSheet(); });
  });

  // ---------- aviso com a tela fechada (Web Push) ----------
  const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const standalone = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
  const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  async function pushCall(action, values) {
    const response = await fetch(PUSH_URL + "?action=" + action, {
      method: "POST",
      headers: { apikey: key, "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", "Content-Type": "application/json" },
      body: JSON.stringify(values || {}),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) { const error = new Error(data.error || "Não foi possível concluir."); error.code = data.error || ""; error.status = response.status; throw error; }
    return data;
  }
  const keyBytes = (text) => { const pad = "=".repeat((4 - (text.length % 4)) % 4); const raw = atob((text + pad).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
  async function currentSubscription() {
    if (!pushSupported()) return null;
    try { const reg = await navigator.serviceWorker.getRegistration("./"); return reg ? await reg.pushManager.getSubscription() : null; } catch (_) { return null; }
  }
  // Tela cheia de verdade: no Android o navegador deixa pedir; no iPhone só instalando na tela inicial (abre sem nenhuma barra).
  async function fullscreenSheet() {
    const root = document.documentElement;
    if (standalone()) { openSheet('<h3>⛶ Tela cheia</h3><p class="list-status" style="font-size:.92rem;padding:0 6px 10px">O atendimento já está aberto como aplicativo, sem as barras do navegador.</p>'); return; }
    if (root.requestFullscreen && !isIos()) {
      try { await root.requestFullscreen({ navigationUI: "hide" }); closeSheet(); return; } catch (_) { /* cai nas instruções */ }
    }
    const steps = isIos()
      ? "Toque em Compartilhar (□↑) e depois em “Adicionar à Tela de Início”. Abra o atendimento pelo ícone novo: ele abre sem as barras do Safari."
      : "No menu do navegador (⋮), escolha “Instalar app” ou “Adicionar à tela inicial”. Abra o atendimento pelo ícone novo: ele abre sem as barras do navegador.";
    openSheet(`<h3>⛶ Tela cheia</h3><p class="list-status" style="font-size:.92rem;padding:0 6px 10px">${esc(steps)}</p>`);
  }
  async function pushSheet() {
    const sub = await currentSubscription();
    const granted = Notification.permission === "granted" && sub;
    const onlyHuman = store.get(LS.push, {}).onlyHuman === true;
    let text;
    if (!pushSupported()) text = "Este navegador não permite avisos com a tela fechada.";
    else if (isIos() && !standalone()) text = "No iPhone, o aviso só funciona com o atendimento instalado na tela inicial: toque em Compartilhar (□↑) e depois em “Adicionar à Tela de Início”. Abra pelo ícone novo e ligue o aviso aqui.";
    else if (Notification.permission === "denied") text = "O aviso está bloqueado neste aparelho. Libere as notificações deste site nas configurações do navegador e volte aqui.";
    else text = granted ? "Os avisos estão ligados neste aparelho. Chega uma notificação quando um cliente escrever, mesmo com a tela fechada." : "Receba uma notificação no celular quando um cliente escrever, mesmo com a tela fechada.";
    const can = pushSupported() && !(isIos() && !standalone()) && Notification.permission !== "denied";
    openSheet(`<h3>🔔 Avisos com a tela fechada</h3><p class="list-status" style="font-size:.92rem;padding:0 6px 10px">${esc(text)}</p>
      ${can ? `<label class="check-row"><input type="checkbox" id="push-only-human"${onlyHuman ? " checked" : ""}><span>Avisar só quando a conversa precisar de atendente</span></label>
      <div class="label-actions">${granted ? '<button type="button" data-push="test">Enviar teste</button><button type="button" class="danger-btn" data-push="off">Desligar</button>' : '<button type="button" class="primary" data-push="on">Ligar os avisos</button>'}</div>` : ""}`);
  }
  async function enablePush() {
    try {
      const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") { toast("Sem a permissão do navegador não dá para avisar."); return pushSheet(); }
      const config = await pushCall("public_key");
      if (!config.configured || !config.public_key) { toast("Os avisos ainda não foram ativados no servidor."); return; }
      const reg = await navigator.serviceWorker.register("atendimento-sw.js", { scope: "./" });
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(config.public_key) });
      const onlyHuman = Boolean($("push-only-human")?.checked);
      store.set(LS.push, { onlyHuman });
      await pushCall("subscribe", { subscription: sub.toJSON(), only_human: onlyHuman });
      toast("Avisos ligados. Mandei uma notificação de teste.");
      await pushCall("test", { endpoint: sub.endpoint }).catch(() => {});
      await pushSheet();
    } catch (error) { toast(error instanceof Error ? "Não consegui ligar os avisos: " + error.message : "Não consegui ligar os avisos."); }
  }
  async function disablePush() {
    try {
      const sub = await currentSubscription();
      if (sub) { await pushCall("unsubscribe", { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
      toast("Avisos desligados neste aparelho.");
      await pushSheet();
    } catch (error) { toast(error instanceof Error ? error.message : "Não consegui desligar."); }
  }
  async function testPush() {
    const sub = await currentSubscription();
    if (!sub) { toast("Os avisos não estão ligados."); return; }
    try { const result = await pushCall("test", { endpoint: sub.endpoint }); toast(result.ok ? "Teste enviado. Pode bloquear a tela para ver." : "O teste não chegou."); }
    catch (error) { toast(error?.code === "subscription_not_found" ? "Este aparelho saiu da lista. Desligue e ligue de novo." : "Não consegui testar agora."); }
  }
  async function savePushPreference(onlyHuman) {
    store.set(LS.push, { onlyHuman });
    const sub = await currentSubscription();
    if (sub) pushCall("subscribe", { subscription: sub.toJSON(), only_human: onlyHuman }).catch(() => {});
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => { if (event.data?.type === "open-conversation" && event.data.id) void openConversation(String(event.data.id)); });
  }

  // ---------- atualização automática ----------
  async function refreshNow() {
    await loadList({ silent: true });
    if (state.selectedId) await loadMessages({ silent: true });
  }
  setInterval(() => {
    const app = $("admin-app");
    if (document.visibilityState !== "visible" || !app || app.hidden || state.listBusy) return;
    void refreshNow();
  }, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !$("admin-app").hidden) void refreshNow(); });

  // Altura visível de verdade (sem as barras do navegador e acompanhando o teclado): o campo de escrever nunca fica escondido.
  const fitHeight = () => {
    const root = document.documentElement;
    const view = window.visualViewport;
    const visible = Math.round(view ? view.height : window.innerHeight);
    // Normal: a tela usa top/bottom 0 e o navegador cuida das barras. Teclado aberto sem a página encolher (iPhone): usa a área visível.
    const keyboard = Boolean(view) && root.clientHeight - visible > 120 && visible > 120;
    root.classList.toggle("kb-open", keyboard);
    if (keyboard) { root.style.setProperty("--app-h", visible + "px"); root.style.setProperty("--app-top", Math.round(view.offsetTop || 0) + "px"); }
    else { root.style.removeProperty("--app-h"); root.style.removeProperty("--app-top"); }
    if (window.scrollY) window.scrollTo(0, 0);
  };
  fitHeight();
  window.addEventListener("resize", fitHeight);
  window.addEventListener("orientationchange", () => setTimeout(fitHeight, 300));
  window.addEventListener("pageshow", fitHeight);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", fitHeight);
    window.visualViewport.addEventListener("scroll", fitHeight);
  }
  document.addEventListener("dona-admin-ready", () => { fitHeight(); setTimeout(fitHeight, 400); });
  $("draft").addEventListener("focus", () => setTimeout(fitHeight, 350));

  function start() {
    renderChips();
    renderSegments();
    renderQuick();
    void loadList().then(() => { const wanted = new URLSearchParams(location.search).get("c"); if (wanted && /^[0-9a-f-]{36}$/i.test(wanted)) { history.replaceState(null, "", location.pathname); void openConversation(wanted, { push: true }); } });
    void loadQuick();
    void ensureLabels().then(() => renderList());
  }
  let started = false;
  const go = () => { if (started) return; started = true; start(); };
  document.addEventListener("dona-admin-ready", go);
  if ($("admin-app") && !$("admin-app").hidden) go();
})();
