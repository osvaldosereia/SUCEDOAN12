(() => {
  "use strict";

  // Lista simples dos pedidos feitos neste aparelho. Sem login e sem cadastro: o navegador
  // guarda só o código do pedido, o link público de acompanhamento, a data e o total.
  const STORAGE_KEY = "dona-antonia-meus-pedidos-v1";
  const MAX_ORDERS = 10;
  const TRACKING_HOSTS = ["donaantonia.com.br", "www.donaantonia.com.br"];

  function safeTrackingUrl(value) {
    try {
      const url = new URL(String(value || ""));
      const token = url.searchParams.get("k") || "";
      if (url.protocol === "https:" && TRACKING_HOSTS.includes(url.hostname) &&
        url.pathname === "/p/" && /^[a-f0-9]{16}$/i.test(token)) return url.href;
    } catch (_) {
      // Link inválido não entra na lista.
    }
    return "";
  }

  function normalize(entry) {
    const url = safeTrackingUrl(entry && entry.url);
    const at = Number(entry && entry.at);
    if (!url || !Number.isFinite(at)) return null;
    const total = Number(entry.totalCents);
    return {
      code: String(entry.code || "").trim().slice(0, 24),
      url,
      at,
      totalCents: Number.isFinite(total) && total >= 0 ? Math.trunc(total) : null,
    };
  }

  function load() {
    try {
      const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
      return (Array.isArray(parsed) ? parsed : []).map(normalize).filter(Boolean).slice(0, MAX_ORDERS);
    } catch (_) {
      return [];
    }
  }

  function store(list) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_ORDERS)));
    } catch (_) {
      // Sem armazenamento, a lista simplesmente não é guardada.
    }
  }

  function save(order) {
    const entry = normalize({ ...order, at: Date.now() });
    if (!entry) return false;
    const list = [entry, ...load().filter((item) => item.url !== entry.url)];
    store(list);
    render();
    return true;
  }

  function clear() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch (_) {
      // Nada a apagar.
    }
    render();
  }

  const money = (cents) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const when = (time) => new Date(time).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });

  function render() {
    const host = document.getElementById("my-orders");
    if (!host) return;
    const list = load();
    host.hidden = list.length === 0;
    if (!list.length) {
      host.textContent = "";
      return;
    }
    host.textContent = "";
    const details = document.createElement("details");
    details.className = "my-orders-details";
    const summary = document.createElement("summary");
    summary.textContent = "Meus pedidos (" + list.length + ")";
    details.appendChild(summary);
    const ul = document.createElement("ul");
    ul.className = "my-orders-list";
    list.forEach((order) => {
      const li = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = order.code ? "Pedido " + order.code : "Pedido";
      const meta = document.createElement("span");
      meta.textContent = when(order.at) + (order.totalCents === null ? "" : " · " + money(order.totalCents));
      const link = document.createElement("a");
      link.className = "button button-outline";
      link.href = order.url;
      link.textContent = "Acompanhar";
      li.append(title, meta, link);
      ul.appendChild(li);
    });
    details.appendChild(ul);
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "my-orders-clear";
    forget.textContent = "Apagar a lista deste aparelho";
    forget.addEventListener("click", clear);
    details.appendChild(forget);
    host.appendChild(details);
  }

  window.DonaMyOrders = { save, load, clear, render, safeTrackingUrl };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
