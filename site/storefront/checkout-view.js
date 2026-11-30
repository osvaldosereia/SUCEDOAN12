(() => {
  "use strict";

  // Tela de encomendar: a lista de produtos (que repete a cesta inteira) fica recolhida
  // num botão "Ver os N produtos", para a pessoa chegar direto ao telefone e ao pagamento.
  // Só muda a apresentação; o checkout.js continua desenhando e controlando a lista.
  const host = document.getElementById("order-review-items");
  if (!host) return;
  const sheet = document.getElementById("order-sheet");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "button button-outline button-wide order-review-toggle";
  toggle.setAttribute("aria-controls", "order-review-items");
  host.after(toggle);
  let expanded = false;

  function units() {
    return Array.from(host.querySelectorAll("output"))
      .reduce((sum, node) => sum + Math.max(0, parseInt(node.textContent, 10) || 0), 0);
  }

  function sync() {
    const count = host.children.length;
    const collapsible = count > 3;
    host.hidden = collapsible && !expanded;
    toggle.hidden = !collapsible;
    const total = units();
    toggle.textContent = expanded ? "Esconder os produtos" : "Ver os " + total + (total === 1 ? " produto" : " produtos");
    toggle.setAttribute("aria-expanded", String(expanded));
  }

  toggle.addEventListener("click", () => {
    expanded = !expanded;
    sync();
  });
  new MutationObserver(sync).observe(host, { childList: true, subtree: true, characterData: true });
  if (sheet) {
    new MutationObserver(() => {
      if (!sheet.hidden) {
        expanded = false;
        sync();
      }
    }).observe(sheet, { attributes: true, attributeFilter: ["hidden"] });
  }
  sync();
})();
