(() => {
  "use strict";
  // Impressão direta em impressora térmica (sem abrir a tela de impressão), via QZ Tray instalado no computador da loja.
  // Duas impressoras: etiqueta 10x15 cm (volumes da cesta) e pedido 80 mm de largura (lista de produtos).
  // O nome de cada impressora é escolhido em "Impressoras" e fica guardado neste navegador.
  const QZ_SRC = "https://cdn.jsdelivr.net/npm/qz-tray@2.2.4/qz-tray.js";
  const STORE_KEY = "dona-thermal-printers-v1";
  const DPI = 203;
  const FONT = '"Arial", "Helvetica", sans-serif';
  const $ = (id) => document.getElementById(id);
  const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

  // ---------- configuração ----------
  function readConfig() {
    try { const value = JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); return { label: String(value.label || ""), ticket: String(value.ticket || "") }; }
    catch { return { label: "", ticket: "" }; }
  }
  function writeConfig(config) { try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch { /* sem armazenamento: não guarda */ } }

  // ---------- QZ Tray ----------
  let qzPromise = null;
  function loadQz() {
    if (window.qz) return Promise.resolve(window.qz);
    if (!qzPromise) {
      qzPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = QZ_SRC; script.async = true;
        script.onload = () => (window.qz ? resolve(window.qz) : reject(new Error("QZ Tray não carregou.")));
        script.onerror = () => { qzPromise = null; reject(new Error("Não foi possível carregar o QZ Tray (sem internet?).")); };
        document.head.appendChild(script);
      });
    }
    return qzPromise;
  }
  async function connect() {
    const qz = await loadQz();
    if (!qz.websocket.isActive()) {
      try { await qz.websocket.connect({ retries: 1, delay: 1 }); }
      catch { throw new Error("O QZ Tray não está aberto neste computador. Abra o programa QZ Tray (ícone na barra do Windows) e tente de novo."); }
    }
    return qz;
  }
  async function listPrinters() {
    const qz = await connect();
    const found = await qz.printers.find();
    return (Array.isArray(found) ? found : [found]).filter(Boolean).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }

  const pngBase64 = (canvas) => canvas.toDataURL("image/png").split(",")[1];

  // Manda as páginas (canvas) direto para a impressora do tipo escolhido: "label" ou "ticket".
  async function printCanvases(kind, canvases, size) {
    const printer = readConfig()[kind];
    if (!printer) throw new Error("Escolha a impressora em \"Impressoras\" antes de imprimir.");
    const qz = await connect();
    const config = qz.configs.create(printer, {
      units: "mm", size: { width: size.widthMm, height: size.heightMm }, margins: 0, density: DPI,
      colorType: "blackwhite", interpolation: "nearest-neighbor", scaleContent: true, orientation: "portrait", copies: 1,
    });
    await qz.print(config, canvases.map((canvas) => ({ type: "pixel", format: "image", flavor: "base64", data: pngBase64(canvas) })));
  }

  async function printLabels(canvases) { return printCanvases("label", canvases, { widthMm: 100, heightMm: 150 }); }

  // ---------- pedido 80 mm ----------
  const TICKET_W = Math.round(80 / 25.4 * DPI); // 640 px
  const MIN_H = Math.round(150 / 25.4 * DPI);   // 150 mm

  function wrap(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = []; let line = "";
    for (const word of words) {
      const test = line ? line + " " + word : word;
      if (ctx.measureText(test).width <= maxWidth || !line) line = test; else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  // Desenha uma vez só para medir a altura e outra para valer, assim o cupom nunca corta produtos.
  function drawTicket(data) {
    const paint = (ctx, draw) => {
      const margin = 26, inner = TICKET_W - margin * 2;
      let y = 24;
      const text = (value, { size = 28, weight = 700, align = "left", gap = 8, max = 99 } = {}) => {
        ctx.font = `${weight} ${size}px ${FONT}`; ctx.textAlign = align;
        const x = align === "center" ? TICKET_W / 2 : margin;
        for (const line of wrap(ctx, value, inner).slice(0, max)) { if (draw) ctx.fillText(line, x, y); y += size + gap; }
      };
      const rule = () => { if (draw) ctx.fillRect(margin, y, inner, 3); y += 16; };
      text("DONA ANTÔNIA", { size: 34, weight: 900, align: "center" });
      text("PEDIDO " + data.number, { size: 46, weight: 900, align: "center", gap: 10 });
      if (data.createdAt) text(data.createdAt, { size: 24, weight: 600, align: "center" });
      rule();
      text(data.name, { size: 32, weight: 800 });
      if (data.phone) text(data.phone, { size: 28 });
      text(data.address, { size: 26, weight: 600 });
      if (data.reference) text(data.reference, { size: 24, weight: 600 });
      if (data.delivery) text("ENTREGA: " + data.delivery, { size: 28, weight: 800 });
      rule();
      for (const item of data.items) {
        const label = `${item.quantity}x ${item.name}`;
        ctx.font = `700 26px ${FONT}`;
        const price = brl.format(item.total);
        const priceW = ctx.measureText(price).width;
        const lines = wrap(ctx, label, inner - priceW - 14);
        lines.forEach((line, index) => {
          if (draw) { ctx.textAlign = "left"; ctx.fillText(line, margin, y); if (index === 0) { ctx.textAlign = "right"; ctx.fillText(price, TICKET_W - margin, y); } }
          y += 34;
        });
        y += 6;
      }
      rule();
      for (const [label, value] of data.totals) {
        ctx.font = `700 28px ${FONT}`;
        if (draw) { ctx.textAlign = "left"; ctx.fillText(label, margin, y); ctx.textAlign = "right"; ctx.fillText(value, TICKET_W - margin, y); }
        y += 38;
      }
      if (data.payment) text("Pagamento: " + data.payment, { size: 28, weight: 800, gap: 10 });
      if (data.notes) { rule(); text("Obs.: " + data.notes, { size: 26, weight: 700 }); }
      y += 18;
      return y;
    };
    const probe = document.createElement("canvas"); probe.width = TICKET_W; probe.height = 10;
    const height = Math.max(MIN_H, paint(probe.getContext("2d"), false));
    const canvas = document.createElement("canvas"); canvas.width = TICKET_W; canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, TICKET_W, height);
    ctx.fillStyle = "#000"; ctx.textBaseline = "top";
    paint(ctx, true);
    return canvas;
  }

  function ticketData(detail, givenInfo) {
    const order = detail?.order || {};
    const info = givenInfo || window.__donaOrderPrintInfo || {};
    const describe = window.DonaOrderLabels?.describe?.(detail) || {};
    const items = (Array.isArray(detail?.items) ? detail.items : []).map((item) => ({
      name: String(item.name || "Produto"), quantity: Number(item.quantity || 0), total: Number(item.line_total ?? Number(item.unit_price || 0) * Number(item.quantity || 0)),
    }));
    const totals = [];
    const subtotal = Number(order.subtotal ?? NaN), delivery = Number(order.delivery_fee ?? NaN), total = Number(order.total ?? NaN);
    if (Number.isFinite(subtotal) && Number.isFinite(delivery) && delivery > 0) { totals.push(["Produtos", brl.format(subtotal)], ["Entrega", brl.format(delivery)]); }
    totals.push(["TOTAL", brl.format(Number.isFinite(total) ? total : items.reduce((sum, item) => sum + item.total, 0))]);
    return {
      number: describe.number || info.number || "", createdAt: info.createdAt || "", name: describe.name || "Cliente", phone: describe.phone || "",
      address: describe.address || "", reference: describe.reference || "", delivery: info.delivery || "", payment: info.payment || "",
      notes: String(order.notes || order.customer_notes || order.observation || "").trim(), items, totals,
    };
  }

  async function printTicket(detail, info) {
    if (!detail?.order) throw new Error("Abra um pedido antes de imprimir.");
    const canvas = drawTicket(ticketData(detail, info));
    const heightMm = Math.round(canvas.height / DPI * 25.4 * 10) / 10;
    return printCanvases("ticket", [canvas], { widthMm: 80, heightMm });
  }

  // ---------- janela "Impressoras" ----------
  function ensureDialog() {
    let dialog = $("thermal-printers-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "thermal-printers-dialog";
    dialog.className = "orders-dialog";
    dialog.innerHTML = `<div class="orders-dialog-body"><header class="orders-dialog-heading"><div><p class="eyebrow">Impressão direta · QZ Tray</p><h2>Impressoras</h2></div><button class="icon-button" type="button" data-thermal-close aria-label="Fechar">×</button></header>
      <p class="admin-muted">Instale e abra o QZ Tray neste computador (qz.io). Depois escolha qual impressora imprime cada coisa. Vale só para este navegador.</p>
      <label class="labels-count">Etiqueta da cesta (10x15 cm)<select id="thermal-label-printer"></select></label>
      <label class="labels-count">Pedido (80 mm de largura)<select id="thermal-ticket-printer"></select></label>
      <label class="labels-count thermal-station"><span><input id="thermal-station" type="checkbox"> Este computador é a <strong>estação de impressão</strong></span><small class="admin-muted">Deixe o Admin aberto aqui. Quando qualquer pessoa concluir uma separação, em qualquer aparelho, a etiqueta e o pedido saem sozinhos nas impressoras acima.</small></label>
      <p id="thermal-status" class="form-message" role="status" aria-live="polite"></p>
      <footer class="orders-dialog-actions"><button id="thermal-save" class="button button-primary" type="button">Salvar</button><button id="thermal-test-label" class="button button-outline" type="button">Testar etiqueta</button><button id="thermal-test-ticket" class="button button-outline" type="button">Testar pedido</button><button class="button button-outline" type="button" data-thermal-close>Fechar</button></footer></div>`;
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => { if (event.target === dialog || event.target.closest("[data-thermal-close]")) dialog.close(); });
    $("thermal-save").addEventListener("click", () => {
      writeConfig({ label: $("thermal-label-printer").value, ticket: $("thermal-ticket-printer").value });
      try { localStorage.setItem("dona-print-station-v1", $("thermal-station").checked ? "on" : "off"); } catch { /* sem armazenamento */ }
      window.dispatchEvent(new Event("dona-print-station-changed"));
      status($("thermal-station").checked ? "Salvo. Esta é a estação de impressão: deixe o Admin aberto." : "Impressoras salvas.");
    });
    $("thermal-test-label").addEventListener("click", () => test("label"));
    $("thermal-test-ticket").addEventListener("click", () => test("ticket"));
    return dialog;
  }
  const status = (message) => { const el = $("thermal-status"); if (el) el.textContent = message; };
  function fillSelect(select, printers, value) {
    const options = ['<option value="">Escolha a impressora</option>'].concat(printers.map((name) => `<option value="${name.replace(/"/g, "&quot;")}">${name.replace(/</g, "&lt;")}</option>`));
    select.innerHTML = options.join("");
    select.value = printers.includes(value) ? value : "";
  }
  async function test(kind) {
    try {
      writeConfig({ label: $("thermal-label-printer").value, ticket: $("thermal-ticket-printer").value });
      status("Enviando teste…");
      if (kind === "label") {
        const data = { number: "TESTE", name: "Cliente de teste", phone: "(65) 99999-9999", address: "Rua de teste, 123 · Centro", reference: "", basket: "Cesta de teste" };
        await printLabels([window.DonaOrderLabels.drawLabel(data, 1, 1)]);
      } else {
        const canvas = drawTicket({ number: "TESTE", createdAt: "", name: "Cliente de teste", phone: "(65) 99999-9999", address: "Rua de teste, 123 · Centro", reference: "", delivery: "", payment: "Pix",
          notes: "", items: [{ name: "Arroz 5kg", quantity: 1, total: 25.9 }, { name: "Feijão 1kg", quantity: 2, total: 17.8 }], totals: [["TOTAL", brl.format(43.7)]] });
        await printCanvases("ticket", [canvas], { widthMm: 80, heightMm: Math.round(canvas.height / DPI * 25.4 * 10) / 10 });
      }
      status("Teste enviado para a impressora.");
    } catch (error) { status(error instanceof Error ? error.message : "Não foi possível imprimir o teste."); }
  }
  async function openSettings() {
    const dialog = ensureDialog();
    const config = readConfig();
    fillSelect($("thermal-label-printer"), config.label ? [config.label] : [], config.label);
    fillSelect($("thermal-ticket-printer"), config.ticket ? [config.ticket] : [], config.ticket);
    try { $("thermal-station").checked = localStorage.getItem("dona-print-station-v1") === "on"; } catch { $("thermal-station").checked = false; }
    status("Procurando impressoras…");
    dialog.showModal();
    try {
      const printers = await listPrinters();
      fillSelect($("thermal-label-printer"), printers, config.label);
      fillSelect($("thermal-ticket-printer"), printers, config.ticket);
      status(printers.length ? "" : "Nenhuma impressora encontrada no computador.");
    } catch (error) { status(error instanceof Error ? error.message : "Não foi possível falar com o QZ Tray."); }
  }

  window.DonaThermalPrint = {
    isConfigured: (kind) => !!readConfig()[kind], printLabels, printTicket, openSettings, drawTicket, ticketData,
  };
  document.addEventListener("click", async (event) => {
    if (event.target.closest("#orders-printers-open")) { openSettings(); return; }
    if (event.target.closest("#order-ticket-print")) {
      const button = event.target.closest("#order-ticket-print");
      const original = button.textContent; button.disabled = true; button.textContent = "Imprimindo…";
      try {
        if (!window.DonaThermalPrint.isConfigured("ticket")) { await openSettings(); return; }
        await printTicket(window.__donaOrderDetail);
        button.textContent = "Enviado ✓";
      } catch (error) { window.alert(error instanceof Error ? error.message : "Não foi possível imprimir o pedido."); button.textContent = original; }
      finally { window.setTimeout(() => { button.disabled = false; button.textContent = original; }, 1500); }
    }
  });
})();
