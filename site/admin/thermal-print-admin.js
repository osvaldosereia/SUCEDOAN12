(() => {
  "use strict";
  // Impressão direta em impressora térmica (sem abrir a tela de impressão), via QZ Tray instalado no computador da loja.
  // Duas impressoras (podem ser a mesma): etiqueta (volumes da cesta) e pedido (uma folha com entrega, pagamento e volumes).
  // Cada uma sai em 10x15 cm (térmica) ou em folha A5 (Epson L1250 e parecidas, a jato de tinta).
  // O nome de cada impressora e o papel são escolhidos em "Impressoras" e ficam guardados neste navegador.
  const QZ_SRC = "https://cdn.jsdelivr.net/npm/qz-tray@2.2.4/qz-tray.js";
  const STORE_KEY = "dona-thermal-printers-v1";
  const PAPERS = {
    "10x15": { widthMm: 100, heightMm: 150, density: 203, colorType: "blackwhite", interpolation: "nearest-neighbor" },
    a5: { widthMm: 148, heightMm: 210, density: 300, colorType: "color", interpolation: "bicubic" },
  };
  const FONT = '"Arial", "Helvetica", sans-serif';
  const $ = (id) => document.getElementById(id);
  const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

  // ---------- configuração ----------
  function readConfig() {
    const paper = (value) => (value === "a5" ? "a5" : "10x15");
    try { const value = JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); return { label: String(value.label || ""), ticket: String(value.ticket || ""), labelPaper: paper(value.labelPaper), ticketPaper: paper(value.ticketPaper) }; }
    catch { return { label: "", ticket: "", labelPaper: "10x15", ticketPaper: "10x15" }; }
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
  // O QZ Tray só deixa de perguntar "Allow/Block" quando o site assina os pedidos. O servidor guarda a chave e assina (qz-sign-v1);
  // se a assinatura não estiver disponível, segue sem assinar (o QZ pergunta a cada impressão).
  const siteConfig = window.DONA_SITE_CONFIG || {};
  const SIGN_URL = String(siteConfig.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/qz-sign-v1";
  async function signCall(action, values) {
    const response = await fetch(SIGN_URL + "?action=" + action, {
      method: "POST",
      headers: { apikey: siteConfig.publishableKey || "", "x-admin-code": window.DonaAdminAuth?.getCode?.() || "", "Content-Type": "application/json" },
      body: JSON.stringify(values || {}), cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "Não foi possível assinar.");
    return data;
  }
  let certificatePromise = null;
  const certificate = () => (certificatePromise = certificatePromise || signCall("certificate").then((data) => data.certificate).catch((error) => { certificatePromise = null; throw error; }));
  let securityReady = false;
  function setupSecurity(qz) {
    if (securityReady || !qz.security) return;
    securityReady = true;
    qz.security.setSignatureAlgorithm("SHA512");
    qz.security.setCertificatePromise((resolve) => { certificate().then(resolve, () => resolve()); });
    qz.security.setSignaturePromise((toSign) => (resolve) => { signCall("sign", { message: toSign }).then((data) => resolve(data.signature), () => resolve()); });
  }
  async function downloadCertificate() {
    const pem = await certificate();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([pem], { type: "application/x-x509-ca-cert" }));
    link.download = "dona-antonia-qz.crt";
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  async function connect() {
    const qz = await loadQz();
    setupSecurity(qz);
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

  const inches = (mm) => Math.round(mm / 25.4 * 1000) / 1000;
  const paperOf = (kind) => readConfig()[kind + "Paper"] || "10x15";

  // Manda a página direto para a impressora do tipo escolhido: "label" ou "ticket".
  // `draw(scale)` devolve o canvas 800x1200 da etiqueta/pedido; em A5 ele é refeito em alta resolução e centralizado na folha.
  async function printPages(kind, draw, total = 1) {
    const settings = readConfig();
    const printer = settings[kind];
    if (!printer) throw new Error("Escolha a impressora em \"Impressoras\" antes de imprimir.");
    const paper = PAPERS[settings[kind + "Paper"]] || PAPERS["10x15"];
    const page = paper === PAPERS.a5 ? window.DonaOrderLabels.onA5(draw) : draw(1);
    const qz = await connect();
    const name = await resolvePrinter(kind, printer);
    const config = qz.configs.create(name, {
      // No QZ Tray a densidade acompanha a unidade (em "mm" seria pontos por milímetro e a imagem sairia minúscula, no canto, e a folha em branco).
      // Em polegadas, 300 é 300 dpi: a imagem de 1748x2480 px ocupa exatamente os 148x210 mm da folha.
      units: "in", size: { width: inches(paper.widthMm), height: inches(paper.heightMm) }, margins: 0, density: paper.density,
      colorType: paper.colorType, interpolation: paper.interpolation, scaleContent: true, orientation: "portrait", copies: 1,
    });
    const data = pngBase64(page);
    try {
      await qz.print(config, Array.from({ length: Math.max(1, total) }, () => ({ type: "pixel", format: "image", flavor: "base64", data })));
    } catch (error) { throw new Error(explainPrintError(error, name, paper === PAPERS.a5)); }
  }

  // O Windows pode chamar a mesma impressora de jeitos um pouco diferentes (ex.: "EPSON L1250 Series" e "EPSON L1250 Series (Copiar 1)").
  // Antes de imprimir, confere o nome guardado com o que o QZ Tray enxerga agora e usa o nome certo; se não achar, mostra a lista.
  const sameName = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  async function resolvePrinter(kind, saved) {
    const all = await listPrinters();
    let hit = all.find((name) => name === saved) || all.find((name) => sameName(name) === sameName(saved));
    if (!hit) {
      const model = sameName(saved).match(/\b[a-z]{1,2}\d{3,4}\b/)?.[0];
      const near = model ? all.filter((name) => sameName(name).includes(model)) : [];
      if (near.length === 1) hit = near[0];
    }
    if (!hit) {
      throw new Error(`O QZ Tray não encontrou a impressora "${saved}" neste computador. Impressoras que ele enxerga: ${all.length ? all.join("; ") : "nenhuma"}. Abra "Impressoras", toque em "Verificar conexão" e escolha a impressora de novo.`);
    }
    if (hit !== saved) { const config = readConfig(); config[kind] = hit; writeConfig(config); }
    return hit;
  }
  function explainPrintError(error, printer, a5) {
    const raw = String((error && (error.message || error)) || "");
    if (/not found|cannot find|could not find|no printer|unknown printer|não encontr/i.test(raw)) return `O Windows não achou a impressora "${printer}". Confira se ela está ligada, sem pausa na fila, e se o driver está instalado (Configurações › Impressoras e scanners). Depois toque em "Verificar conexão" em Impressoras.`;
    if (/driver/i.test(raw)) return `O driver da impressora "${printer}" não respondeu. Reinstale ou atualize o driver da Epson, ligue a impressora e tente de novo. (QZ Tray: ${raw.slice(0, 160)})`;
    if (/paper|media|size/i.test(raw)) return `A impressora não aceitou o tamanho do papel${a5 ? " A5" : ""}. Em Preferências de impressão da Epson, deixe o papel ${a5 ? "em A5" : "no tamanho da etiqueta"} e tente de novo. (QZ Tray: ${raw.slice(0, 160)})`;
    return raw || "Não foi possível imprimir.";
  }

  async function printLabels(draw, total = 1) { return printPages("label", draw, total); }

  // ---------- pedido 10x15 cm ----------
  // Uma folha só, do mesmo tamanho da etiqueta (800x1200 px, ~203 dpi): dados da entrega, pagamento e total e, no rodapé,
  // os mesmos quadros de VOLUMES da etiqueta. Não leva a lista de produtos.
  const PAGE_W = 800, PAGE_H = 1200;
  const MARGIN = 60, INNER = PAGE_W - MARGIN * 2;
  const TOP = 44;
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

  // Monta a folha como uma lista de desenhos (sem tocar no canvas), para poder medir e testar.
  // `ctx` só precisa de `font` e `measureText`. Tudo termina acima do rodapé de volumes.
  function layoutTicket(ctx, data) {
    const ops = [];
    const limit = (window.DonaOrderLabels?.volumeFooterTop || 970) - 14;
    const measure = (font, value) => { ctx.font = font; return ctx.measureText(value).width; };
    const text = (value, x, top, font, align = "left") => ops.push({ type: "text", text: String(value), x, y: top, font, align });
    const rule = (top, height = 4) => ops.push({ type: "rect", x: MARGIN, y: top, w: INNER, h: height });
    const lines = (value, font, max, width = INNER) => { ctx.font = font; return fitLines(ctx, value, width, max); };
    let y = TOP;

    // topo: pedido, o maior possível na largura
    text("PEDIDO", MARGIN, y, fontOf(700, 34));
    text("Dona Antônia", PAGE_W - MARGIN, y + 2, fontOf(700, 30), "right");
    y += 42;
    let size = 150;
    while (measure(fontOf(900, size), data.number) > INNER && size > 56) size -= 6;
    text(data.number, MARGIN, y, fontOf(900, size));
    y += size + 16;

    const basketFont = fontOf(700, 34);
    if (data.basket) { for (const line of lines(data.basket, basketFont, 2)) { text(line, MARGIN, y, basketFont); y += 42; } y += 4; }

    // entrega (o que mais importa para a rota) e, discreto, quando o pedido foi feito
    const deliveryFont = fontOf(900, 38), madeFont = fontOf(600, 24);
    const delivery = data.delivery ? "ENTREGA: " + data.delivery : "";
    const made = data.createdAt ? "Feito em " + data.createdAt : "";
    if (delivery) text(delivery, MARGIN, y, deliveryFont);
    if (delivery && made && measure(deliveryFont, delivery) + measure(madeFont, made) + 24 <= INNER) { text(made, PAGE_W - MARGIN, y + 12, madeFont, "right"); y += 46; }
    else {
      if (delivery) y += 46;
      if (made) { text(made, MARGIN, y, madeFont); y += 32; }
    }
    y += 4; rule(y); y += 18;

    // cliente e endereço
    const nameFont = fontOf(800, 44), phoneFont = fontOf(800, 40), addressFont = fontOf(700, 34), referenceFont = fontOf(600, 30);
    const nameLines = lines(data.name, nameFont, 2);
    const referenceLines = data.reference ? lines(data.reference, referenceFont, 2) : [];

    // quadro do pagamento e total
    const total = (data.totals[data.totals.length - 1] || ["TOTAL", ""])[1];
    const totalFont = fontOf(900, 52), payFont = fontOf(800, 34);
    const totalWidth = measure(totalFont, total);
    const payLines = data.payment ? lines(data.payment, payFont, 2, INNER - totalWidth - 70) : [];
    const boxH = 16 + 24 + 6 + Math.max(56, payLines.length * 40) + 16;

    // o endereço ocupa o que sobrar (no mínimo 2 linhas), sem passar do quadro do pagamento
    const below = (referenceLines.length ? referenceLines.length * 36 + 10 : 0) + boxH + 20;
    const roomForAddress = limit - (y + nameLines.length * 52 + (data.phone ? 48 : 0)) - below;
    const addressLines = lines(data.address, addressFont, Math.max(2, Math.min(5, Math.floor(roomForAddress / 42))));

    for (const line of nameLines) { text(line, MARGIN, y, nameFont); y += 52; }
    if (data.phone) { text(data.phone, MARGIN, y, phoneFont); y += 48; }
    for (const line of addressLines) { text(line, MARGIN, y, addressFont); y += 42; }
    if (referenceLines.length) { y += 6; for (const line of referenceLines) { text(line, MARGIN, y, referenceFont); y += 36; } y += 4; }
    y += 6;

    ops.push({ type: "box", x: MARGIN, y, w: INNER, h: boxH, lineWidth: 5 });
    if (payLines.length) text("PAGAMENTO", MARGIN + 22, y + 16, fontOf(700, 24));
    text("TOTAL", PAGE_W - MARGIN - 22, y + 16, fontOf(700, 24), "right");
    payLines.forEach((line, index) => text(line, MARGIN + 22, y + 48 + index * 40, payFont));
    text(total, PAGE_W - MARGIN - 22, y + 42, totalFont, "right");
    y += boxH + 18;

    // com o que sobrar: observações do pedido e, se couber, produtos/entrega
    const noteFont = fontOf(700, 28);
    if (data.notes && limit - y >= 36) {
      for (const line of lines("Obs.: " + data.notes, noteFont, Math.min(5, Math.floor((limit - y) / 34)))) { text(line, MARGIN, y, noteFont); y += 34; }
      y += 6;
    }
    const parts = data.totals.slice(0, -1);
    if (parts.length && limit - y >= parts.length * 38) {
      for (const [label, value] of parts) { text(label, MARGIN, y, fontOf(700, 28)); text(value, PAGE_W - MARGIN, y, fontOf(700, 28), "right"); y += 38; }
    }
    return ops;
  }

  // A folha pronta (canvas): borda, o conteúdo e o rodapé de volumes igual ao da etiqueta.
  function drawTicket(data, scale = 1, accents = false) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(PAGE_W * scale); canvas.height = Math.round(PAGE_H * scale);
    const ctx = canvas.getContext("2d");
    if (scale !== 1) ctx.scale(scale, scale);
    const ops = layoutTicket(ctx, data);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.fillStyle = "#000"; ctx.strokeStyle = "#000"; ctx.textBaseline = "top";
    ctx.lineWidth = 6; ctx.strokeRect(14, 14, PAGE_W - 28, PAGE_H - 28);
    // Folha A5 colorida: detalhes coloridos (faixa no topo, linhas, títulos e quadro do pagamento) para a impressora usar um pouco de cada tinta.
    const ink = window.DonaOrderLabels?.INK || {};
    if (accents) window.DonaOrderLabels?.drawAccentBand?.(ctx);
    const titles = new Set(["PEDIDO", "Dona Antônia", "PAGAMENTO", "TOTAL"]);
    for (const op of ops) {
      if (op.type === "rect") { if (accents) ctx.fillStyle = ink.magenta || "#000"; ctx.fillRect(op.x, op.y, op.w, op.h); ctx.fillStyle = "#000"; }
      else if (op.type === "box") { if (accents) ctx.strokeStyle = ink.cyan || "#000"; ctx.lineWidth = op.lineWidth || 4; ctx.strokeRect(op.x, op.y, op.w, op.h); ctx.strokeStyle = "#000"; }
      else { if (accents && titles.has(op.text)) ctx.fillStyle = ink.brand || "#000"; ctx.font = op.font; ctx.textAlign = op.align; ctx.fillText(op.text, op.x, op.y); ctx.fillStyle = "#000"; }
    }
    window.DonaOrderLabels?.drawVolumeFooter?.(ctx, accents);
    return canvas;
  }

  const knownDate = (value) => (/n[ãa]o informada/i.test(String(value || "")) ? "" : String(value || ""));

  function ticketData(detail, givenInfo) {
    const order = detail?.order || {};
    const info = givenInfo || window.__donaOrderPrintInfo || {};
    const describe = window.DonaOrderLabels?.describe?.(detail) || {};
    const totals = [];
    const subtotal = Number(order.subtotal ?? NaN), delivery = Number(order.delivery_fee ?? NaN), total = Number(order.total ?? NaN);
    if (Number.isFinite(subtotal) && Number.isFinite(delivery) && delivery > 0) { totals.push(["Produtos", brl.format(subtotal)], ["Entrega", brl.format(delivery)]); }
    totals.push(["TOTAL", Number.isFinite(total) ? brl.format(total) : "—"]);
    return {
      number: describe.number || info.number || "", basket: describe.basket || "", createdAt: knownDate(info.createdAt), name: describe.name || "Cliente", phone: describe.phone || "",
      address: describe.address || "", reference: describe.reference || "", delivery: knownDate(info.delivery), payment: info.payment || "",
      notes: String(order.notes || order.customer_notes || order.observation || "").trim(), totals,
    };
  }

  async function printTicket(detail, info) {
    if (!detail?.order) throw new Error("Abra um pedido antes de imprimir.");
    const ticket = ticketData(detail, info);
    return printPages("ticket", (scale, accents) => drawTicket(ticket, scale, accents), 1);
  }

  // ---------- janela "Impressoras" ----------
  const QZ_DOWNLOAD = "https://qz.io/download/";
  function ensureDialog() {
    let dialog = $("thermal-printers-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "thermal-printers-dialog";
    dialog.className = "orders-dialog";
    const paperOptions = '<option value="10x15">Etiqueta térmica 10x15 cm</option><option value="a5">Folha A5 (Epson L1250)</option>';
    dialog.innerHTML = `<div class="orders-dialog-body"><header class="orders-dialog-heading"><div><p class="eyebrow">Impressão direta · QZ Tray</p><h2>Impressoras</h2></div><button class="icon-button" type="button" data-thermal-close aria-label="Fechar">×</button></header>
      <div class="thermal-scroll">
      <details id="thermal-guide" class="thermal-guide" open>
        <summary>Primeiro: programa que precisa ser instalado no computador</summary>
        <p class="admin-muted">O navegador não consegue mandar direto para a impressora sozinho. Por isso este computador precisa do <strong>QZ Tray</strong> (gratuito), um programa pequeno que fica aberto perto do relógio do Windows e entrega a impressão.</p>
        <ol>
          <li><a href="${QZ_DOWNLOAD}" target="_blank" rel="noopener noreferrer"><strong>Baixar o QZ Tray</strong></a> (qz.io/download) e escolher <em>Windows</em>. Abra o arquivo baixado e clique em avançar até terminar.</li>
          <li>Abra o <strong>QZ Tray</strong>. Um ícone aparece perto do relógio (canto da tela). Ele precisa ficar aberto para imprimir.</li>
          <li>O QZ vai mostrar um aviso perguntando se permite este site (Allow / Block). Marque <strong>Remember this decision</strong> (lembrar) e clique <strong>Allow</strong> (permitir). Se a caixa "Remember" estiver cinza ou o aviso voltar a cada impressão, toque em <button id="thermal-cert" class="button button-outline" type="button">Baixar certificado do Admin</button>, abra o QZ Tray (clique direito no ícone perto do relógio › <em>Advanced</em> › <em>Site Manager</em>), toque no <strong>+</strong> e escolha o arquivo <em>dona-antonia-qz.crt</em>. Depois disso o aviso não aparece mais.</li>
          <li><strong>Epson L1250:</strong> instale o driver pelo site da Epson (<a href="https://epson.com.br" target="_blank" rel="noopener noreferrer">epson.com.br</a> › Suporte › procure por L1250) e deixe a impressora ligada (USB ou Wi-Fi). Em <em>Impressoras e scanners › Epson L1250 › Preferências de impressão</em>, deixe o papel em <strong>A5</strong> e coloque as folhas A5 na bandeja.</li>
          <li>Volte aqui, toque em <strong>Verificar conexão</strong>, escolha a impressora e salve.</li>
        </ol>
        <p><button id="thermal-check" class="button button-outline" type="button">Verificar conexão</button> <span id="thermal-qz-state" class="admin-muted" role="status" aria-live="polite"></span></p>
      </details>
      <label class="labels-count">Etiqueta da cesta · impressora<select id="thermal-label-printer"></select></label>
      <label class="labels-count">Etiqueta da cesta · papel<select id="thermal-label-paper">${paperOptions}</select></label>
      <label class="labels-count">Pedido · impressora<select id="thermal-ticket-printer"></select></label>
      <label class="labels-count">Pedido · papel<select id="thermal-ticket-paper">${paperOptions}</select></label>
      <p><button id="thermal-preset-epson" class="button button-outline" type="button">Usar a Epson L1250 em A5 para etiqueta e pedido</button></p>
      <label class="labels-count thermal-station"><span><input id="thermal-station" type="checkbox"> Este computador é a <strong>estação de impressão</strong></span><small class="admin-muted">Deixe o Admin aberto aqui. Quando qualquer pessoa concluir uma separação, em qualquer aparelho, a etiqueta e o pedido saem sozinhos nas impressoras acima.</small></label>
      <p id="thermal-status" class="form-message" role="status" aria-live="polite"></p>
      </div>
      <footer class="orders-dialog-actions"><button id="thermal-save" class="button button-primary" type="button">Salvar</button><button id="thermal-test-label" class="button button-outline" type="button">Testar etiqueta</button><button id="thermal-test-ticket" class="button button-outline" type="button">Testar pedido</button><button class="button button-outline" type="button" data-thermal-close>Fechar</button></footer></div>`;
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => { if (event.target === dialog || event.target.closest("[data-thermal-close]")) dialog.close(); });
    $("thermal-save").addEventListener("click", () => {
      saveFromForm();
      try { localStorage.setItem("dona-print-station-v1", $("thermal-station").checked ? "on" : "off"); } catch { /* sem armazenamento */ }
      window.dispatchEvent(new Event("dona-print-station-changed"));
      status($("thermal-station").checked ? "Salvo. Esta é a estação de impressão: deixe o Admin aberto." : "Impressoras salvas.");
    });
    $("thermal-test-label").addEventListener("click", () => test("label"));
    $("thermal-test-ticket").addEventListener("click", () => test("ticket"));
    $("thermal-check").addEventListener("click", () => refreshPrinters());
    $("thermal-cert").addEventListener("click", async () => {
      try { await downloadCertificate(); status("Certificado baixado (dona-antonia-qz.crt). Importe no QZ Tray em Advanced › Site Manager › +."); }
      catch { status("Não foi possível gerar o certificado agora. Entre de novo no Admin e tente outra vez."); }
    });
    $("thermal-preset-epson").addEventListener("click", () => {
      const select = $("thermal-label-printer");
      const epson = Array.from(select.options).map((option) => option.value).find((name) => /l1250/i.test(name));
      if (!epson) { status("Não encontrei a Epson L1250 na lista. Instale o driver, deixe a impressora ligada e toque em Verificar conexão."); return; }
      $("thermal-label-printer").value = epson; $("thermal-ticket-printer").value = epson;
      $("thermal-label-paper").value = "a5"; $("thermal-ticket-paper").value = "a5";
      status("Epson L1250 em A5 escolhida para etiqueta e pedido. Toque em Salvar e depois em Testar.");
    });
    return dialog;
  }
  const status = (message) => { const el = $("thermal-status"); if (el) el.textContent = message; };
  function saveFromForm() {
    writeConfig({ label: $("thermal-label-printer").value, ticket: $("thermal-ticket-printer").value, labelPaper: $("thermal-label-paper").value, ticketPaper: $("thermal-ticket-paper").value });
  }
  function fillSelect(select, printers, value) {
    const options = ['<option value="">Escolha a impressora</option>'].concat(printers.map((name) => `<option value="${name.replace(/"/g, "&quot;")}">${name.replace(/</g, "&lt;")}</option>`));
    select.innerHTML = options.join("");
    select.value = printers.includes(value) ? value : "";
  }
  async function test(kind) {
    try {
      saveFromForm();
      status("Enviando teste…");
      if (kind === "label") {
        const data = { number: "TESTE", name: "Cliente de teste", phone: "(65) 99999-9999", address: "Rua de teste, 123 · Centro", reference: "", basket: "Cesta de teste" };
        await printLabels((scale, accents) => window.DonaOrderLabels.drawLabel(data, scale, accents), 1);
      } else {
        const data = { number: "TESTE", basket: "Cesta de teste", createdAt: "", name: "Cliente de teste", phone: "(65) 99999-9999", address: "Rua de teste, 123 · Centro", reference: "", delivery: "", payment: "Pix",
          notes: "", totals: [["TOTAL", brl.format(43.7)]] };
        await printPages("ticket", (scale, accents) => drawTicket(data, scale, accents), 1);
      }
      status("Teste enviado para a impressora.");
    } catch (error) { status(error instanceof Error ? error.message : "Não foi possível imprimir o teste."); }
  }
  async function refreshPrinters() {
    const config = readConfig();
    $("thermal-qz-state").textContent = "Procurando o QZ Tray…";
    try {
      const printers = await listPrinters();
      const keepLabel = $("thermal-label-printer").value || config.label, keepTicket = $("thermal-ticket-printer").value || config.ticket;
      fillSelect($("thermal-label-printer"), printers, keepLabel);
      fillSelect($("thermal-ticket-printer"), printers, keepTicket);
      $("thermal-qz-state").textContent = "QZ Tray conectado ✓ · " + printers.length + " impressora(s) encontrada(s).";
      status(printers.length ? "" : "Nenhuma impressora encontrada no computador.");
      $("thermal-guide").open = false;
    } catch (error) {
      $("thermal-qz-state").textContent = "Não conectou.";
      $("thermal-guide").open = true;
      status(error instanceof Error ? error.message : "Não foi possível falar com o QZ Tray.");
    }
  }
  async function openSettings() {
    const dialog = ensureDialog();
    const config = readConfig();
    fillSelect($("thermal-label-printer"), config.label ? [config.label] : [], config.label);
    fillSelect($("thermal-ticket-printer"), config.ticket ? [config.ticket] : [], config.ticket);
    $("thermal-label-paper").value = config.labelPaper; $("thermal-ticket-paper").value = config.ticketPaper;
    try { $("thermal-station").checked = localStorage.getItem("dona-print-station-v1") === "on"; } catch { $("thermal-station").checked = false; }
    $("thermal-qz-state").textContent = "";
    status("");
    dialog.showModal();
    await refreshPrinters();
  }

  window.DonaThermalPrint = {
    isConfigured: (kind) => !!readConfig()[kind], paperOf, printLabels, printTicket, openSettings, drawTicket, layoutTicket, ticketData,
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
