(() => {
  "use strict";
  // Impressão direta em impressora térmica (sem abrir a tela de impressão), via QZ Tray instalado no computador da loja.
  // Duas impressoras (podem ser a mesma): etiqueta 10x15 cm (volumes da cesta) e pedido 10x15 cm (lista de produtos).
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

  // ---------- pedido 10x15 cm ----------
  // Mesmo papel da etiqueta (800x1200 px, ~203 dpi). Lista longa continua em outras folhas 10x15, cada uma com o código do pedido.
  const PAGE_W = 800, PAGE_H = 1200;
  const MARGIN = 60, INNER = PAGE_W - MARGIN * 2;
  const TOP = 44, FOOTER = 78;                       // reserva do rodapé ("Página 1 de 2")
  const LIMIT = PAGE_H - FOOTER;
  const fontOf = (weight, size) => `${weight} ${size}px ${FONT}`;

  // Quebra o texto em linhas dentro da largura; palavra maior que a linha é partida letra a letra.
  function wrap(ctx, text, maxWidth) {
    const lines = []; let line = "";
    const fits = (value) => ctx.measureText(value).width <= maxWidth;
    for (const word of String(text == null ? "" : text).split(/\s+/).filter(Boolean)) {
      let rest = word;
      while (!fits(rest) && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && !fits(rest.slice(0, cut))) cut -= 1;
        if (line) { lines.push(line); line = ""; }
        lines.push(rest.slice(0, cut)); rest = rest.slice(cut);
      }
      const test = line ? line + " " + rest : rest;
      if (fits(test) || !line) line = test; else { lines.push(line); line = rest; }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  // Limita o número de linhas; a última termina com "…" quando o texto não cabe.
  function fitLines(ctx, text, width, maxLines) {
    const lines = wrap(ctx, text, width);
    if (lines.length <= maxLines) return lines;
    const kept = lines.slice(0, Math.max(1, maxLines));
    let last = kept[kept.length - 1];
    while (last.length > 1 && ctx.measureText(last + "…").width > width) last = last.slice(0, -1);
    kept[kept.length - 1] = last.replace(/[\s.,;-]+$/, "") + "…";
    return kept;
  }

  // Monta as folhas do pedido como listas de desenhos (sem tocar no canvas), para poder medir e testar.
  // `ctx` só precisa de `font` e `measureText`.
  function layoutTicket(ctx, data) {
    const pages = [];
    let ops = null, y = 0;
    const measure = (font, value) => { ctx.font = font; return ctx.measureText(value).width; };
    const text = (value, x, top, font, align = "left") => ops.push({ type: "text", text: String(value), x, y: top, font, align });
    const rule = (top, height = 4) => ops.push({ type: "rect", x: MARGIN, y: top, w: INNER, h: height });

    // código do pedido, o maior que couber na largura
    const code = (value, start, top) => {
      let size = start;
      while (measure(fontOf(900, size), value) > INNER && size > 56) size -= 6;
      text(value, MARGIN, top, fontOf(900, size));
      return size;
    };
    const header = (continued) => {
      ops = []; pages.push(ops);
      text("PEDIDO", MARGIN, TOP, fontOf(700, continued ? 28 : 34));
      text("Dona Antônia", PAGE_W - MARGIN, TOP + 2, fontOf(700, 30), "right");
      const top = TOP + (continued ? 34 : 42);
      const size = code(data.number, continued ? 84 : 128, top);
      y = top + size + (continued ? 14 : 16);
      if (continued) { rule(y); y += 18; }
    };
    const room = (height) => { if (y + height > LIMIT) header(true); };
    const block = (value, { size = 32, weight = 700, max = 4, step = size + 8 } = {}) => {
      const font = fontOf(weight, size);
      ctx.font = font;
      for (const line of fitLines(ctx, value, INNER, max)) { room(step); text(line, MARGIN, y, font); y += step; }
    };

    header(false);

    // entrega (o que mais importa para a rota) e, discreto, quando o pedido foi feito
    const deliveryFont = fontOf(900, 38), madeFont = fontOf(600, 24);
    const delivery = data.delivery ? "ENTREGA: " + data.delivery : "";
    const made = data.createdAt ? "Feito em " + data.createdAt : "";
    if (delivery) text(delivery, MARGIN, y, deliveryFont);
    if (delivery && made && measure(deliveryFont, delivery) + measure(madeFont, made) + 24 <= INNER) { text(made, PAGE_W - MARGIN, y + 12, madeFont, "right"); made && (y += 46); }
    else {
      if (delivery) y += 46;
      if (made) { text(made, MARGIN, y, madeFont); y += 32; }
    }
    y += 4; rule(y); y += 18;

    block(data.name, { size: 42, weight: 800, max: 2, step: 50 });
    if (data.phone) block(data.phone, { size: 38, weight: 800, max: 1, step: 46 });
    block(data.address, { size: 32, weight: 700, max: 4, step: 40 });
    if (data.reference) block(data.reference, { size: 28, weight: 600, max: 2, step: 34 });
    y += 10;

    // pagamento e total em destaque
    const total = (data.totals[data.totals.length - 1] || ["TOTAL", ""])[1];
    const totalFont = fontOf(900, 52);
    const totalWidth = measure(totalFont, total);
    ctx.font = fontOf(800, 34);
    const payLines = data.payment ? fitLines(ctx, data.payment, INNER - totalWidth - 70, 2) : [];
    const boxH = 16 + 24 + 6 + Math.max(56, payLines.length * 40) + 16;
    room(boxH + 20);
    ops.push({ type: "box", x: MARGIN, y, w: INNER, h: boxH, lineWidth: 5 });
    if (payLines.length) text("PAGAMENTO", MARGIN + 22, y + 16, fontOf(700, 24));
    text("TOTAL", PAGE_W - MARGIN - 22, y + 16, fontOf(700, 24), "right");
    payLines.forEach((line, index) => text(line, MARGIN + 22, y + 48 + index * 40, fontOf(800, 34)));
    text(total, PAGE_W - MARGIN - 22, y + 42, totalFont, "right");
    y += boxH + 22;

    // produtos
    room(40 + 46 + 12); text("PRODUTOS", MARGIN, y, fontOf(800, 28)); y += 34; rule(y, 3); y += 12;
    const itemFont = fontOf(700, 28);
    for (const item of data.items) {
      const label = `${item.quantity}x ${item.name}`;
      const price = brl.format(item.total);
      const priceWidth = measure(itemFont, price);
      ctx.font = itemFont;
      const lines = fitLines(ctx, label, INNER - priceWidth - 18, 5);
      room(lines.length * 34 + 10);
      lines.forEach((line, index) => {
        text(line, MARGIN, y, itemFont);
        if (index === 0) text(price, PAGE_W - MARGIN, y, itemFont, "right");
        y += 34;
      });
      y += 9;
    }
    if (!data.items.length) { room(44); text("Sem produtos neste pedido.", MARGIN, y, fontOf(600, 28)); y += 44; }

    // fechamento: valores, pagamento e observações ficam juntos na última folha.
    // Pedido de uma folha só já mostra total e pagamento no quadro do topo: o fechamento fica só com o que falta (produtos, entrega, observações).
    ctx.font = fontOf(700, 28);
    const notes = data.notes ? fitLines(ctx, "Obs.: " + data.notes, INNER, 6) : [];
    const notesH = notes.length ? 8 + notes.length * 34 : 0;
    ctx.font = fontOf(800, 28);
    const payment = data.payment ? fitLines(ctx, "Pagamento: " + data.payment, INNER, 2) : [];
    const parts = data.totals.slice(0, -1);
    const fullH = 18 + parts.length * 40 + 54 + payment.length * 36 + 8 + notesH;
    const compactH = parts.length || notes.length ? 18 + parts.length * 40 + notesH : 0;
    const compact = pages.length === 1 && y + compactH <= LIMIT;
    const before = pages.length;
    if (!compact) room(fullH);
    if (compact && !compactH) return pages;
    if (pages.length === before) { rule(y, 3); y += 18; }   // folha nova já começa com a linha do cabeçalho
    (compact ? parts : data.totals).forEach(([label, value], index, rows) => {
      const last = !compact && index === rows.length - 1;
      const font = fontOf(last ? 900 : 700, last ? 38 : 28);
      text(label, MARGIN, y, font); text(value, PAGE_W - MARGIN, y, font, "right"); y += last ? 54 : 40;
    });
    if (!compact) for (const line of payment) { text(line, MARGIN, y, fontOf(800, 28)); y += 36; }
    if (notes.length) { y += 8; for (const line of notes) { text(line, MARGIN, y, fontOf(700, 28)); y += 34; } }
    return pages;
  }

  function renderPage(ops, index, count) {
    const canvas = document.createElement("canvas");
    canvas.width = PAGE_W; canvas.height = PAGE_H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.fillStyle = "#000"; ctx.strokeStyle = "#000"; ctx.textBaseline = "top";
    ctx.lineWidth = 6; ctx.strokeRect(14, 14, PAGE_W - 28, PAGE_H - 28);
    for (const op of ops) {
      if (op.type === "rect") ctx.fillRect(op.x, op.y, op.w, op.h);
      else if (op.type === "box") { ctx.lineWidth = op.lineWidth || 4; ctx.strokeRect(op.x, op.y, op.w, op.h); }
      else { ctx.font = op.font; ctx.textAlign = op.align; ctx.fillText(op.text, op.x, op.y); }
    }
    if (count > 1) {
      ctx.font = fontOf(800, 32); ctx.textAlign = "right"; ctx.fillText(`Página ${index + 1} de ${count}`, PAGE_W - MARGIN, PAGE_H - 74);
      if (index < count - 1) { ctx.textAlign = "left"; ctx.font = fontOf(700, 28); ctx.fillText("continua na próxima folha", MARGIN, PAGE_H - 72); }
    }
    return canvas;
  }

  // Uma ou mais folhas 10x15 cm (canvas), na ordem de impressão.
  function drawTicketPages(data) {
    const probe = document.createElement("canvas").getContext("2d");
    const pages = layoutTicket(probe, data);
    return pages.map((ops, index) => renderPage(ops, index, pages.length));
  }

  const knownDate = (value) => (/n[ãa]o informada/i.test(String(value || "")) ? "" : String(value || ""));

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
      number: describe.number || info.number || "", createdAt: knownDate(info.createdAt), name: describe.name || "Cliente", phone: describe.phone || "",
      address: describe.address || "", reference: describe.reference || "", delivery: knownDate(info.delivery), payment: info.payment || "",
      notes: String(order.notes || order.customer_notes || order.observation || "").trim(), items, totals,
    };
  }

  async function printTicket(detail, info) {
    if (!detail?.order) throw new Error("Abra um pedido antes de imprimir.");
    return printTicketPages(drawTicketPages(ticketData(detail, info)));
  }
  async function printTicketPages(pages) { return printCanvases("ticket", pages, { widthMm: 100, heightMm: 150 }); }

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
      <label class="labels-count">Pedido (10x15 cm)<select id="thermal-ticket-printer"></select></label>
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
        await printLabels([window.DonaOrderLabels.drawLabel(data)]);
      } else {
        await printTicketPages(drawTicketPages({ number: "TESTE", createdAt: "", name: "Cliente de teste", phone: "(65) 99999-9999", address: "Rua de teste, 123 · Centro", reference: "", delivery: "", payment: "Pix",
          notes: "", items: [{ name: "Arroz 5kg", quantity: 1, total: 25.9 }, { name: "Feijão 1kg", quantity: 2, total: 17.8 }], totals: [["TOTAL", brl.format(43.7)]] }));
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
    isConfigured: (kind) => !!readConfig()[kind], printLabels, printTicket, openSettings, drawTicketPages, layoutTicket, ticketData,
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
