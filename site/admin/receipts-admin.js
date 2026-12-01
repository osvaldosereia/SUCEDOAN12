(() => {
  "use strict";

  // Recibos: formulário, prévia e exportação em PDF ou JPG, nos formatos A4 e celular.
  // O recibo é desenhado numa tela (canvas); o JPG sai dela e o PDF é uma página com essa mesma imagem.
  // O histórico fica neste navegador (localStorage).

  const STORE_KEY = "dona-antonia-recibos-v1";
  const ISSUER_KEY = "dona-antonia-recibos-emitente-v1";
  const LOGO_URL = "../../img/logoantonia5.png";
  const FONT = '"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  const BRAND = "#7e3029";
  const INK = "#2b2420";
  const MUTED = "#6d6258";
  const LINE = "#e0d3c4";
  const CREAM = "#fbf6ee";
  const LAYOUTS = {
    a4: { label: "A4", width: 1240, height: 1754, pdfWidth: 595.28 },
    celular: { label: "Celular", width: 1080, height: 0, pdfWidth: 360 }
  };
  const PAYMENTS = ["Pix", "Dinheiro", "Cartão de débito", "Cartão de crédito", "Transferência bancária", "Vale-alimentação", "Boleto", "Outra"];
  const DEFAULT_ISSUER = {
    name: "Super Cestas Básicas Dona Antônia", document: "51.385.335/0001-06", phone: "(65) 99815-0975",
    email: "atendimento@donaantonia.com.br", site: "donaantonia.com.br", city: "Cuiabá - MT", signer: ""
  };

  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const state = { layout: "a4", logo: null, bound: false, rendering: null, history: [], current: "" };

  // ---------- valores ----------
  function parseMoney(value) {
    let text = String(value == null ? "" : value).replace(/R\$/gi, "").replace(/\s/g, "").trim();
    if (!text) return 0;
    if (text.includes(",") && text.includes(".")) text = text.replace(/\./g, "").replace(",", ".");
    else if (text.includes(",")) text = text.replace(",", ".");
    const number = Number(text.replace(/[^0-9.-]/g, ""));
    return Number.isFinite(number) ? Math.max(0, Math.round(number * 100) / 100) : 0;
  }
  const money = (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value || 0);
  const inputMoney = (value) => (value > 0 ? value.toFixed(2).replace(".", ",") : "");

  const UNITS = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "quatorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
  const TENS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
  const HUNDREDS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];

  function below1000(n) {
    if (n === 0) return "";
    if (n === 100) return "cem";
    const parts = [];
    const hundreds = Math.floor(n / 100);
    const rest = n % 100;
    if (hundreds) parts.push(HUNDREDS[hundreds]);
    if (rest) {
      if (rest < 20) parts.push(UNITS[rest]);
      else parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? " e " + UNITS[rest % 10] : ""));
    }
    return parts.join(" e ");
  }

  function integerWords(n) {
    if (n === 0) return "zero";
    const groups = [];
    let rest = n;
    for (const [size, singular, plural] of [[1e9, "bilhão", "bilhões"], [1e6, "milhão", "milhões"], [1e3, "mil", "mil"]]) {
      const value = Math.floor(rest / size);
      rest %= size;
      if (value > 0) groups.push({ value, text: size === 1e3 && value === 1 ? "mil" : below1000(value) + " " + (value === 1 ? singular : plural) });
    }
    if (rest > 0) groups.push({ value: rest, text: below1000(rest) });
    return groups.map((group, index) => {
      if (index === 0) return group.text;
      const last = index === groups.length - 1;
      const joinWithE = last && (group.value < 100 || group.value % 100 === 0);
      const afterThousand = groups[index - 1].text.endsWith("mil");
      return (joinWithE ? " e " : afterThousand ? " " : ", ") + group.text;
    }).join("");
  }

  function amountInWords(value) {
    const cents = Math.round(value * 100);
    const reais = Math.floor(cents / 100);
    const centavos = cents % 100;
    const parts = [];
    if (reais > 0) {
      const ofReais = reais >= 1e6 && reais % 1e6 === 0;
      parts.push(integerWords(reais) + (ofReais ? " de reais" : reais === 1 ? " real" : " reais"));
    }
    if (centavos > 0) parts.push(integerWords(centavos) + (centavos === 1 ? " centavo" : " centavos"));
    return parts.join(" e ") || "zero reais";
  }

  function longDate(iso) {
    const date = new Date(String(iso || "") + "T12:00:00Z");
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(date);
  }
  const todayIso = () => {
    const now = new Date(Date.now() - 4 * 3600000); // Cuiabá (UTC-4)
    return now.toISOString().slice(0, 10);
  };

  // ---------- armazenamento ----------
  function readJson(key, fallback) {
    try { const value = JSON.parse(window.localStorage.getItem(key) || "null"); return value == null ? fallback : value; } catch (_) { return fallback; }
  }
  function writeJson(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* sem armazenamento, o histórico não é guardado */ }
  }
  const loadHistory = () => { const list = readJson(STORE_KEY, []); return Array.isArray(list) ? list : []; };
  function nextNumber() {
    const highest = loadHistory().reduce((max, item) => Math.max(max, parseInt(item.number, 10) || 0), 0);
    return String(highest + 1).padStart(4, "0");
  }

  // ---------- tela ----------
  function markup() {
    const payments = PAYMENTS.map((name) => '<option value="' + esc(name) + '">' + esc(name) + "</option>").join("");
    return '<div class="section-title"><div><h2>Recibos</h2><p>Preencha, confira a prévia e baixe em PDF ou JPG, em A4 ou no tamanho do celular.</p></div>' +
      '<button class="button button-outline" type="button" id="rc-new">Novo recibo</button></div>' +
      '<div class="rc-layout"><div class="rc-form-col">' +
      '<form id="rc-form" class="rc-form" novalidate>' +
      '<div class="rc-grid"><label>Número<input id="rc-number" maxlength="12" autocomplete="off"></label>' +
      '<label>Data<input id="rc-date" type="date"></label>' +
      '<label>Valor (R$)<input id="rc-amount" inputmode="decimal" placeholder="0,00" autocomplete="off"></label></div>' +
      '<label>Recebi de<input id="rc-payer" maxlength="120" placeholder="Nome de quem pagou" autocomplete="off"></label>' +
      '<label>CPF ou CNPJ de quem pagou <small>(opcional)</small><input id="rc-payer-doc" maxlength="24" inputmode="numeric" autocomplete="off"></label>' +
      '<label>Referente a<textarea id="rc-description" rows="3" maxlength="400" placeholder="Ex.: pagamento da cesta básica Grande, pedido DA1234"></textarea></label>' +
      '<div class="rc-grid rc-grid-2"><label>Forma de pagamento<select id="rc-payment">' + payments + "</select></label>" +
      '<label>Local<input id="rc-city" maxlength="60" autocomplete="off"></label></div>' +
      '<label>Observação <small>(opcional)</small><textarea id="rc-note" rows="2" maxlength="240"></textarea></label>' +
      '<details class="rc-issuer"><summary>Dados de quem emite o recibo</summary><div class="rc-grid rc-grid-2">' +
      '<label>Nome da empresa<input id="rc-issuer-name" maxlength="100"></label><label>CNPJ<input id="rc-issuer-doc" maxlength="24"></label>' +
      '<label>Telefone<input id="rc-issuer-phone" maxlength="30"></label><label>E-mail<input id="rc-issuer-email" maxlength="80"></label>' +
      '<label>Site<input id="rc-issuer-site" maxlength="60"></label><label>Nome de quem assina <small>(opcional)</small><input id="rc-signer" maxlength="80"></label></div></details>' +
      '<p id="rc-status" class="form-message" role="status" aria-live="polite"></p></form>' +
      '<section class="rc-history"><h3>Recibos deste navegador</h3><div id="rc-history-list"></div></section></div>' +
      '<div class="rc-preview-col"><div class="rc-toolbar"><div class="rc-switch" role="group" aria-label="Formato da página">' +
      '<button type="button" class="rc-switch-btn is-active" data-rc-layout="a4" aria-pressed="true">A4</button>' +
      '<button type="button" class="rc-switch-btn" data-rc-layout="celular" aria-pressed="false">Celular</button></div>' +
      '<div class="rc-export"><button class="button button-primary" type="button" data-rc-export="pdf">Baixar PDF</button>' +
      '<button class="button button-primary" type="button" data-rc-export="jpg">Baixar JPG</button>' +
      '<button class="button button-outline" type="button" id="rc-share" hidden>Compartilhar</button></div></div>' +
      '<div class="rc-stage"><canvas id="rc-canvas" aria-label="Prévia do recibo"></canvas></div></div></div>';
  }

  function issuerValues() {
    return {
      name: $("rc-issuer-name").value.trim(), document: $("rc-issuer-doc").value.trim(), phone: $("rc-issuer-phone").value.trim(),
      email: $("rc-issuer-email").value.trim(), site: $("rc-issuer-site").value.trim(), signer: $("rc-signer").value.trim(), city: $("rc-city").value.trim()
    };
  }

  function readForm() {
    return {
      number: $("rc-number").value.trim(), date: $("rc-date").value, amount: parseMoney($("rc-amount").value),
      payer: $("rc-payer").value.trim(), payerDoc: $("rc-payer-doc").value.trim(), description: $("rc-description").value.trim(),
      payment: $("rc-payment").value, note: $("rc-note").value.trim(), issuer: issuerValues()
    };
  }

  function fillForm(data) {
    const issuer = Object.assign({}, DEFAULT_ISSUER, data.issuer || {});
    $("rc-number").value = data.number || "";
    $("rc-date").value = data.date || todayIso();
    $("rc-amount").value = inputMoney(data.amount || 0);
    $("rc-payer").value = data.payer || "";
    $("rc-payer-doc").value = data.payerDoc || "";
    $("rc-description").value = data.description || "";
    $("rc-payment").value = PAYMENTS.includes(data.payment) ? data.payment : "Pix";
    $("rc-note").value = data.note || "";
    $("rc-city").value = issuer.city;
    $("rc-issuer-name").value = issuer.name; $("rc-issuer-doc").value = issuer.document; $("rc-issuer-phone").value = issuer.phone;
    $("rc-issuer-email").value = issuer.email; $("rc-issuer-site").value = issuer.site; $("rc-signer").value = issuer.signer;
  }

  function setStatus(message, kind) {
    const node = $("rc-status");
    if (!node) return;
    node.textContent = message || "";
    node.classList.toggle("error", kind === "error");
    node.classList.toggle("success", kind === "success");
  }

  // ---------- desenho ----------
  function loadLogo() {
    if (state.logo) return Promise.resolve(state.logo);
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => { state.logo = image; resolve(image); };
      image.onerror = () => resolve(null);
      image.src = LOGO_URL;
    });
  }

  // Quebra um texto com trechos em negrito em linhas que cabem na largura.
  function wrapRich(ctx, segments, maxWidth, size) {
    const words = [];
    segments.forEach((segment) => String(segment.t || "").split(/(\s+)/).forEach((part) => { if (part) words.push({ t: part, b: segment.b === true }); }));
    const lines = [[]];
    let width = 0;
    words.forEach((word) => {
      ctx.font = (word.b ? "700 " : "400 ") + size + "px " + FONT;
      const w = ctx.measureText(word.t).width;
      if (/^\s+$/.test(word.t)) {
        if (lines[lines.length - 1].length) { lines[lines.length - 1].push({ ...word, w }); width += w; }
        return;
      }
      if (width + w > maxWidth && lines[lines.length - 1].length) { lines.push([]); width = 0; }
      lines[lines.length - 1].push({ ...word, w }); width += w;
    });
    return lines.map((line) => { while (line.length && /^\s+$/.test(line[line.length - 1].t)) line.pop(); return line; });
  }

  function drawRich(ctx, lines, x, y, size, lineHeight, color) {
    ctx.fillStyle = color;
    ctx.textBaseline = "alphabetic";
    lines.forEach((line, index) => {
      let cursor = x;
      line.forEach((word) => { ctx.font = (word.b ? "700 " : "400 ") + size + "px " + FONT; ctx.fillText(word.t, cursor, y + index * lineHeight); cursor += word.w; });
    });
    return y + lines.length * lineHeight;
  }

  function paint(canvas, layoutKey, data, logo, drawing) {
    const layout = LAYOUTS[layoutKey];
    const compact = layoutKey === "celular";
    const W = layout.width;
    const ctx = canvas.getContext("2d");
    const margin = compact ? 64 : 96;
    const inner = W - margin * 2;
    const k = compact ? 1.12 : 1; // celular: letras um pouco maiores
    const issuer = Object.assign({}, DEFAULT_ISSUER, data.issuer || {});
    if (drawing) {
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = LINE; ctx.lineWidth = 3; ctx.strokeRect(30, 30, W - 60, canvas.height - 60);
      ctx.fillStyle = BRAND; ctx.fillRect(30, 30, W - 60, 16);
    }
    let y = 110;
    // cabeçalho
    const logoH = compact ? 120 : 104;
    const logoW = logo ? Math.round(logo.width * (logoH / logo.height)) : 0;
    const issuerLines = compact
      ? [issuer.name, issuer.document ? "CNPJ " + issuer.document : "", [issuer.phone, issuer.email].filter(Boolean).join(" · "), issuer.site].filter(Boolean)
      : [issuer.name, issuer.document ? "CNPJ " + issuer.document : "", issuer.phone, issuer.email, issuer.site].filter(Boolean);
    if (compact) {
      if (drawing && logo) ctx.drawImage(logo, (W - logoW) / 2, y, logoW, logoH);
      y += logoH + 40;
      issuerLines.forEach((text, index) => {
        if (drawing) { ctx.textAlign = "center"; ctx.fillStyle = index === 0 ? INK : MUTED; ctx.font = (index === 0 ? "700 " : "400 ") + Math.round((index === 0 ? 36 : 28) * k) + "px " + FONT; ctx.fillText(text, W / 2, y, inner); }
        y += index === 0 ? 48 : 40;
      });
      y += 30;
    } else {
      if (drawing && logo) ctx.drawImage(logo, margin, y, logoW, logoH);
      let ty = y + 26;
      issuerLines.forEach((text, index) => {
        if (drawing) { ctx.textAlign = "right"; ctx.fillStyle = index === 0 ? INK : MUTED; ctx.font = (index === 0 ? "700 " : "400 ") + (index === 0 ? 30 : 24) + "px " + FONT; ctx.fillText(text, W - margin, ty, inner - logoW - 30); }
        ty += index === 0 ? 40 : 31;
      });
      y += Math.max(logoH, ty - y) + 36;
    }
    if (drawing) { ctx.fillStyle = BRAND; ctx.fillRect(margin, y, inner, 4); }
    y += compact ? 130 : 100;
    // título
    if (compact) {
      if (drawing) { ctx.textAlign = "center"; ctx.fillStyle = BRAND; ctx.font = "800 " + Math.round(84 * k) + "px " + FONT; ctx.fillText("RECIBO", W / 2, y); ctx.fillStyle = MUTED; ctx.font = "700 " + Math.round(34 * k) + "px " + FONT; ctx.fillText("Nº " + (data.number || "—"), W / 2, y + 56); }
      y += 120;
    } else {
      if (drawing) { ctx.textAlign = "left"; ctx.fillStyle = BRAND; ctx.font = "800 96px " + FONT; ctx.fillText("RECIBO", margin, y); ctx.textAlign = "right"; ctx.fillStyle = MUTED; ctx.font = "700 40px " + FONT; ctx.fillText("Nº " + (data.number || "—"), W - margin, y); }
      y += 70;
    }
    // valor
    const boxH = compact ? 200 : 196;
    if (drawing) {
      ctx.fillStyle = CREAM; ctx.strokeStyle = LINE; ctx.lineWidth = 3;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(margin, y, inner, boxH, 22); else ctx.rect(margin, y, inner, boxH);
      ctx.fill(); ctx.stroke();
      ctx.textAlign = "left"; ctx.fillStyle = MUTED; ctx.font = "700 " + Math.round(26 * k) + "px " + FONT; ctx.fillText("VALOR RECEBIDO", margin + 36, y + 52);
      ctx.fillStyle = INK; ctx.font = "800 " + Math.round(84 * k) + "px " + FONT; ctx.fillText(money(data.amount), margin + 36, y + boxH - 38, inner - 72);
    }
    y += boxH + (compact ? 70 : 76);
    // texto principal
    const size = Math.round(36 * k);
    const lh = Math.round(size * 1.6);
    ctx.textAlign = "left";
    const payer = data.payer || "—";
    const segments = [{ t: "Recebi de " }, { t: payer, b: true }];
    if (data.payerDoc) segments.push({ t: ", inscrito(a) no CPF/CNPJ " }, { t: data.payerDoc, b: true });
    segments.push({ t: ", a importância de " }, { t: money(data.amount), b: true }, { t: " (" + amountInWords(data.amount) + ")" });
    segments.push({ t: ", referente a " }, { t: data.description || "—", b: true }, { t: ". Pagamento realizado por " }, { t: data.payment || "—", b: true }, { t: ". Por ser verdade, firmo o presente recibo, dando plena e geral quitação do valor recebido." });
    const lines = wrapRich(ctx, segments, inner, size);
    if (drawing) y = drawRich(ctx, lines, margin, y, size, lh, INK); else y += lines.length * lh;
    if (data.note) {
      y += 24;
      const noteLines = wrapRich(ctx, [{ t: "Observação: ", b: true }, { t: data.note }], inner, Math.round(30 * k));
      if (drawing) y = drawRich(ctx, noteLines, margin, y, Math.round(30 * k), Math.round(30 * k * 1.55), MUTED); else y += noteLines.length * Math.round(30 * k * 1.55);
    }
    // local e data
    y += compact ? 70 : 90;
    const place = [issuer.city, longDate(data.date)].filter(Boolean).join(", ");
    if (drawing) { ctx.textAlign = compact ? "center" : "right"; ctx.fillStyle = INK; ctx.font = "400 " + Math.round(34 * k) + "px " + FONT; ctx.fillText(place, compact ? W / 2 : W - margin, y, inner); }
    y += compact ? 150 : 190;
    // assinatura
    const signW = compact ? inner * 0.8 : 560;
    const signX = (W - signW) / 2;
    if (drawing) {
      ctx.fillStyle = INK; ctx.fillRect(signX, y, signW, 3);
      ctx.textAlign = "center"; ctx.font = "700 " + Math.round(32 * k) + "px " + FONT; ctx.fillText(issuer.signer || issuer.name, W / 2, y + 48, signW + 80);
      ctx.fillStyle = MUTED; ctx.font = "400 " + Math.round(26 * k) + "px " + FONT;
      ctx.fillText(issuer.signer ? issuer.name : (issuer.document ? "CNPJ " + issuer.document : ""), W / 2, y + 90, signW + 80);
    }
    y += 150;
    return y;
  }

  async function renderCanvas(layoutKey, data) {
    if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (_) { /* segue com a fonte padrão */ } }
    const logo = await loadLogo();
    const layout = LAYOUTS[layoutKey];
    const probe = document.createElement("canvas");
    probe.width = layout.width; probe.height = 4000;
    const needed = paint(probe, layoutKey, data, logo, false);
    const canvas = document.createElement("canvas");
    canvas.width = layout.width;
    canvas.height = layout.height || Math.max(needed + 40, 1500);
    paint(canvas, layoutKey, data, logo, true);
    return canvas;
  }

  async function refreshPreview() {
    const target = $("rc-canvas");
    if (!target) return;
    const token = Symbol("preview");
    state.rendering = token;
    const canvas = await renderCanvas(state.layout, readForm());
    if (state.rendering !== token) return;
    target.width = canvas.width; target.height = canvas.height;
    target.getContext("2d").drawImage(canvas, 0, 0);
    target.classList.toggle("is-mobile", state.layout === "celular");
  }
  let previewTimer = 0;
  const queuePreview = () => { window.clearTimeout(previewTimer); previewTimer = window.setTimeout(refreshPreview, 120); };

  // ---------- exportação ----------
  const canvasBlob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));

  async function pdfFromJpeg(blob, pixelWidth, pixelHeight, pageWidth) {
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    const pageHeight = Math.round((pageWidth * pixelHeight / pixelWidth) * 100) / 100;
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let length = 0;
    const push = (data) => { const bytes = typeof data === "string" ? enc.encode(data) : data; chunks.push(bytes); length += bytes.length; };
    const object = (number, body) => { offsets[number] = length; push(number + " 0 obj\n"); push(body); push("\nendobj\n"); };
    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    object(1, "<< /Type /Catalog /Pages 2 0 R >>");
    object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + pageWidth + " " + pageHeight + "] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>");
    const content = "q " + pageWidth + " 0 0 " + pageHeight + " 0 0 cm /Im0 Do Q";
    object(4, "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
    offsets[5] = length;
    push("5 0 obj\n<< /Type /XObject /Subtype /Image /Width " + pixelWidth + " /Height " + pixelHeight + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n");
    push(jpeg);
    push("\nendstream\nendobj\n");
    const xref = length;
    let table = "xref\n0 6\n0000000000 65535 f \n";
    for (let i = 1; i <= 5; i += 1) table += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    push(table + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
    return new Blob(chunks, { type: "application/pdf" });
  }

  function fileName(data, kind) {
    const slug = String(data.payer || "cliente").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "cliente";
    return "recibo-" + (data.number || "sem-numero") + "-" + slug + "-" + (state.layout === "a4" ? "a4" : "celular") + "." + kind;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = name;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function validate(data) {
    if (!data.number) return "Informe o número do recibo.";
    if (!data.date) return "Informe a data.";
    if (!(data.amount > 0)) return "Informe o valor recebido.";
    if (!data.payer) return "Informe de quem foi recebido.";
    if (!data.description) return "Informe a que se refere o pagamento.";
    return "";
  }

  async function buildFile(kind) {
    const data = readForm();
    const problem = validate(data);
    if (problem) { setStatus(problem, "error"); return null; }
    const canvas = await renderCanvas(state.layout, data);
    const jpeg = await canvasBlob(canvas);
    if (!jpeg) { setStatus("Não foi possível gerar a imagem agora. Tente de novo.", "error"); return null; }
    const layout = LAYOUTS[state.layout];
    const blob = kind === "pdf" ? await pdfFromJpeg(jpeg, canvas.width, canvas.height, layout.pdfWidth) : jpeg;
    saveToHistory(data);
    return { blob, name: fileName(data, kind), data };
  }

  async function exportAs(kind) {
    setStatus("Gerando…", "");
    const file = await buildFile(kind);
    if (!file) return;
    download(file.blob, file.name);
    setStatus("Pronto: " + file.name, "success");
  }

  async function shareFile() {
    const file = await buildFile("jpg");
    if (!file) return;
    const shared = new File([file.blob], file.name, { type: "image/jpeg" });
    try {
      if (navigator.canShare && navigator.canShare({ files: [shared] })) { await navigator.share({ files: [shared], title: "Recibo " + file.data.number }); setStatus("Recibo compartilhado.", "success"); return; }
    } catch (error) {
      if (error && error.name === "AbortError") return;
    }
    download(file.blob, file.name);
    setStatus("Este aparelho não compartilha arquivos. O JPG foi baixado.", "");
  }

  // ---------- histórico ----------
  function saveToHistory(data) {
    writeJson(ISSUER_KEY, data.issuer);
    const list = loadHistory().filter((item) => item.number !== data.number);
    list.unshift({ number: data.number, savedAt: new Date().toISOString(), data });
    writeJson(STORE_KEY, list.slice(0, 80));
    renderHistory();
  }

  function renderHistory() {
    const host = $("rc-history-list");
    if (!host) return;
    state.history = loadHistory();
    if (!state.history.length) { host.innerHTML = '<p class="admin-muted">Os recibos que você baixar aparecem aqui, só neste navegador.</p>'; return; }
    host.innerHTML = state.history.slice(0, 30).map((item) => {
      const d = item.data || {};
      return '<div class="rc-history-row"><div><strong>Nº ' + esc(item.number) + " · " + esc(money(d.amount)) + "</strong><small>" + esc(d.payer || "") + " · " + esc(longDate(d.date)) + "</small></div>" +
        '<div class="rc-history-actions"><button class="text-button" type="button" data-rc-open="' + esc(item.number) + '">Abrir</button>' +
        '<button class="text-button danger-text" type="button" data-rc-delete="' + esc(item.number) + '">Excluir</button></div></div>';
    }).join("");
  }

  function newReceipt() {
    const issuer = Object.assign({}, DEFAULT_ISSUER, readJson(ISSUER_KEY, {}));
    fillForm({ number: nextNumber(), date: todayIso(), payment: "Pix", issuer });
    setStatus("", "");
    refreshPreview();
  }

  function bind() {
    if (state.bound) return;
    const root = $("receipts-admin");
    root.addEventListener("input", (event) => { if (event.target.closest("#rc-form")) queuePreview(); });
    root.addEventListener("change", (event) => { if (event.target.closest("#rc-form")) queuePreview(); });
    $("rc-amount").addEventListener("blur", () => { const v = parseMoney($("rc-amount").value); $("rc-amount").value = inputMoney(v); queuePreview(); });
    root.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.id === "rc-new") { newReceipt(); return; }
      if (button.id === "rc-share") { shareFile(); return; }
      if (button.dataset.rcLayout) {
        state.layout = button.dataset.rcLayout;
        root.querySelectorAll("[data-rc-layout]").forEach((item) => { const on = item === button; item.classList.toggle("is-active", on); item.setAttribute("aria-pressed", String(on)); });
        refreshPreview(); return;
      }
      if (button.dataset.rcExport) { exportAs(button.dataset.rcExport); return; }
      if (button.dataset.rcOpen) {
        const item = loadHistory().find((row) => row.number === button.dataset.rcOpen);
        if (item) { fillForm(item.data); setStatus("Recibo Nº " + item.number + " aberto.", ""); refreshPreview(); window.scrollTo({ top: 0, behavior: "smooth" }); }
        return;
      }
      if (button.dataset.rcDelete) {
        if (!window.confirm("Excluir o recibo Nº " + button.dataset.rcDelete + " do histórico deste navegador?")) return;
        writeJson(STORE_KEY, loadHistory().filter((row) => row.number !== button.dataset.rcDelete));
        renderHistory();
      }
    });
    if (navigator.canShare && navigator.share) $("rc-share").hidden = false;
    state.bound = true;
  }

  function open() {
    const root = $("receipts-admin");
    if (!root) return;
    if (!root.dataset.ready) {
      root.innerHTML = markup();
      root.dataset.ready = "true";
      bind();
      renderHistory();
      newReceipt();
    } else {
      refreshPreview();
    }
  }

  window.DonaReceiptsAdmin = { open, amountInWords, parseMoney };
})();
