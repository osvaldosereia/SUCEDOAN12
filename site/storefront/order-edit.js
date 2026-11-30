(() => {
  "use strict";

  // Modo "editar pedido": o carrinho é restaurado pelo próprio site (mesma chave do carrinho salvo);
  // aqui só guardamos a chave do pedido, mostramos o aviso e ajudamos o checkout a salvar no mesmo pedido.
  const STORAGE_KEY = "dona-antonia:edit-order:v1";
  const MAX_AGE_MS = 6 * 60 * 60 * 1000;

  function read() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "null");
      const savedAt = Number(saved && saved.saved_at || 0);
      if (!saved || !/^[a-f0-9]{64}$/i.test(String(saved.token || "")) || !Number.isFinite(savedAt) ||
          Date.now() - savedAt > MAX_AGE_MS || savedAt > Date.now() + 60000) {
        window.localStorage.removeItem(STORAGE_KEY);
        return null;
      }
      return {
        token: String(saved.token),
        version: Math.max(0, Math.trunc(Number(saved.version || 0))),
        orderNumber: String(saved.order_number || "").slice(0, 24),
        phone: String(saved.phone || "").slice(0, 24),
        totalCents: Math.max(0, Math.trunc(Number(saved.total_cents || 0)))
      };
    } catch (_) {
      return null;
    }
  }

  function clear() {
    try { window.localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    const banner = document.getElementById("order-edit-banner");
    if (banner) banner.remove();
  }

  function money(cents) {
    return (Number(cents || 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  }

  function showBanner() {
    const edit = read();
    if (!edit || document.getElementById("order-edit-banner")) return;
    const banner = document.createElement("div");
    banner.id = "order-edit-banner";
    banner.className = "order-edit-banner";
    banner.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = "Você está editando o pedido " + (edit.orderNumber || "") +
      (edit.totalCents ? " (total atual " + money(edit.totalCents) + ")" : "") +
      ". Faça as mudanças e salve. O número do pedido não muda.";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancelar edição";
    cancel.addEventListener("click", () => {
      clear();
      try { window.localStorage.removeItem("dona-antonia:storefront-cart:v1"); } catch (_) {}
      window.location.reload();
    });
    banner.append(text, cancel);
    document.body.insertBefore(banner, document.body.firstChild);
  }

  window.DonaOrderEdit = { read, clear, showBanner, STORAGE_KEY };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showBanner);
  else showBanner();
})();
