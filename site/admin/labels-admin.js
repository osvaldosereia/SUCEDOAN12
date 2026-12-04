(() => {
  "use strict";
  // Etiquetas de volume 10x15 cm para impressora térmica (uma por volume), a partir do pedido aberto em Pedidos.
  // Todas saem iguais: o total de volumes pode mudar, então a etiqueta não diz quantos são.
  // No rodapé fica "VOLUMES" com 6 quadros (1 a 6) para a expedição marcar um X, com caneta, no total de volumes
  // e, depois deles, uma linha sem quadro para escrever o número quando forem mais de 6.
  const MM = 72 / 25.4;
  const PAGE_W = Math.round(100 * MM * 100) / 100;   // 100 mm
  const PAGE_H = Math.round(150 * MM * 100) / 100;   // 150 mm
  const PX_W = 800, PX_H = 1200;                       // ~203 dpi
  const FONT = '"Arial", "Helvetica", sans-serif';
  const $ = (id) => document.getElementById(id);

  function onlyDigits(value) { return String(value || "").replace(/\D/g, ""); }
  function phonePretty(value) {
    let d = onlyDigits(value);
    if (d.startsWith("55") && d.length > 11) d = d.slice(2);
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return String(value || "");
  }
  function customerName(order) {
    const c = order.customer_snapshot || {};
    return c.display_name || c.name || c.full_name || "Cliente";
  }
  function addressText(order) {
    const a = order.delivery_address || {};
    if (typeof a === "string") return a;
    const street = a.street || a.address_line || "";
    return [street && [street, a.number].filter(Boolean).join(", "), a.complement, a.neighborhood || a.district,
      [a.city, a.state].filter(Boolean).join(" - "), a.postal_code ? "CEP " + a.postal_code : ""].filter(Boolean).join(" · ")
      || a.raw_text || a.formatted_address || "Endereço não informado";
  }
  function referenceText(order) { const a = order.delivery_address || {}; return typeof a === "object" && a.reference ? "Ref.: " + a.reference : ""; }

  // Quebra o texto em linhas dentro da largura; palavra maior que a linha é partida letra a letra.
  function wrap(ctx, text, maxWidth) {
    const lines = [];
    let line = "";
    const fits = (value) => ctx.measureText(value).width <= maxWidth;
    for (const word of String(text == null ? "" : text).split(/\s+/).filter(Boolean)) {
      let rest = word;
      while (!fits(rest) && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && !fits(rest.slice(0, cut))) cut -= 1;
        if (line) { lines.push(line); line = ""; }
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      const test = line ? line + " " + rest : rest;
      if (fits(test) || !line) line = test; else { lines.push(line); line = rest; }
    }
    if (line) lines.push(line);
    return lines;
  }

  // Linhas do texto dentro da largura; se passar do limite, a última termina com "…".
  function fitLines(ctx, text, width, maxLines) {
    const lines = wrap(ctx, text, width);
    if (lines.length <= maxLines) return lines;
    const kept = lines.slice(0, Math.max(1, maxLines));
    let last = kept[kept.length - 1];
    while (last.length > 1 && ctx.measureText(last + "…").width > width) last = last.slice(0, -1);
    kept[kept.length - 1] = last.replace(/[\s.,;-]+$/, "") + "…";
    return kept;
  }

  // Rodapé igual na etiqueta e no pedido: "VOLUMES", 6 quadros numerados (a expedição faz um X no total)
  // e, depois deles, um espaço só com a linha de baixo, sem quadro, para escrever o número quando passar de 6.
  const VOLUME_BOXES = 6;
  const FOOTER = (() => {
    const boxH = 104, gap = 14, boxW = 84;
    const boxTop = PX_H - 44 - boxH;
    const captionY = boxTop - 58;
    return { boxH, gap, boxW, boxTop, captionY, top: captionY - 24 };
  })();

  // Desenha o rodapé e devolve até onde o conteúdo de cima pode descer.
  function drawVolumeFooter(ctx, accents = false) {
    const { boxH, gap, boxW, boxTop, captionY } = FOOTER;
    const margin = 60;
    ctx.fillStyle = "#000"; ctx.strokeStyle = "#000"; ctx.textBaseline = "top"; ctx.textAlign = "left";
    if (accents) ctx.fillStyle = INK.brand;
    ctx.font = `800 44px ${FONT}`; ctx.fillText("VOLUMES", margin, captionY);
    ctx.fillStyle = "#000";
    ctx.lineWidth = 5;
    ctx.font = `700 52px ${FONT}`; ctx.textAlign = "center";
    for (let n = 1; n <= VOLUME_BOXES; n += 1) {
      const x = margin + (n - 1) * (boxW + gap);
      ctx.strokeRect(x, boxTop, boxW, boxH);
      ctx.fillText(String(n), x + boxW / 2, boxTop + (boxH - 52) / 2 + 2);
    }
    const lineX = margin + VOLUME_BOXES * (boxW + gap);
    ctx.fillRect(lineX, boxTop + boxH - 2.5, PX_W - margin - lineX, 5);
    ctx.textAlign = "left";
    return FOOTER.top;
  }

  // Folha A5 (148x210 mm) para a Epson L1250: a mesma etiqueta/pedido (desenhada sem perder nitidez, em ~300 dpi)
  // centralizada com 10 mm de folga em cima e embaixo, que a impressora a jato de tinta precisa para não cortar a borda.
  const A5 = { w: 1748, h: 2480, ptW: Math.round(148 * MM * 100) / 100, ptH: Math.round(210 * MM * 100) / 100 };
  const A5_CONTENT_H = Math.round(190 / 25.4 * 300);
  // Na folha A5 (impressora colorida) a etiqueta leva alguns detalhes coloridos (faixa ciano/magenta/amarelo/vinho no topo,
  // linhas e títulos coloridos). Servem para a impressora usar um pouco de cada tinta e os bicos não entupirem por falta de uso.
  const INK = { cyan: "#00aeef", magenta: "#ec008c", yellow: "#f5b800", brand: "#7e3029" };
  function drawAccentBand(ctx) {
    const margin = 60, inner = PX_W - margin * 2, gap = 8, w = (inner - gap * 3) / 4;
    [INK.cyan, INK.magenta, INK.yellow, INK.brand].forEach((color, i) => { ctx.fillStyle = color; ctx.fillRect(margin + i * (w + gap), 22, w, 12); });
    ctx.fillStyle = "#000";
  }
  function onA5(draw) {
    const page = draw(A5_CONTENT_H / PX_H, true);
    const sheet = document.createElement("canvas");
    sheet.width = A5.w; sheet.height = A5.h;
    const ctx = sheet.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, A5.w, A5.h);
    ctx.drawImage(page, Math.round((A5.w - page.width) / 2), Math.round((A5.h - page.height) / 2));
    return sheet;
  }
  const paperOf = () => (window.DonaThermalPrint?.paperOf?.("label") === "a5" ? "a5" : "10x15");

  function drawLabel(data, scale = 1, accents = false) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(PX_W * scale); canvas.height = Math.round(PX_H * scale);
    const ctx = canvas.getContext("2d");
    if (scale !== 1) ctx.scale(scale, scale);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, PX_W, PX_H);
    ctx.fillStyle = "#000"; ctx.strokeStyle = "#000"; ctx.textBaseline = "top"; ctx.textAlign = "left";
    const margin = 60, inner = PX_W - margin * 2;
    ctx.lineWidth = 6; ctx.strokeRect(14, 14, PX_W - 28, PX_H - 28);
    const contentBottom = drawVolumeFooter(ctx, accents);
    if (accents) drawAccentBand(ctx);
    const color = (value) => { if (accents) ctx.fillStyle = value; };

    // topo: pedido, o maior possível na largura
    color(INK.brand);
    ctx.font = `700 38px ${FONT}`; ctx.fillText("PEDIDO", margin, 44);
    ctx.font = `700 32px ${FONT}`; ctx.textAlign = "right"; ctx.fillText("Dona Antônia", PX_W - margin, 48); ctx.textAlign = "left";
    color("#000");
    let size = 220;
    do { ctx.font = `900 ${size}px ${FONT}`; size -= 6; } while (ctx.measureText(data.number).width > inner && size > 80);
    ctx.fillText(data.number, margin, 84);
    let y = 84 + size + 44;

    if (data.basket) {
      ctx.font = `700 38px ${FONT}`;
      for (const line of fitLines(ctx, data.basket, inner, 2)) { ctx.fillText(line, margin, y); y += 48; }
      y += 6;
    }
    color(INK.magenta); ctx.fillRect(margin, y, inner, 4); color("#000"); y += 22;

    ctx.font = `800 60px ${FONT}`;
    for (const line of fitLines(ctx, data.name, inner, 2)) { ctx.fillText(line, margin, y); y += 70; }
    ctx.font = `800 56px ${FONT}`; ctx.fillText(data.phone, margin, y + 4); y += 80;
    color(INK.cyan); ctx.fillRect(margin, y, inner, 4); color("#000"); y += 22;

    // endereço e referência ocupam o que sobrar até o rodapé, sem encostar nele
    ctx.font = `600 40px ${FONT}`;
    const referenceLines = data.reference ? Math.min(2, wrap(ctx, data.reference, inner).length) : 0;
    const addressLines = Math.max(1, Math.floor((contentBottom - y - referenceLines * 46) / 56));
    ctx.font = `700 46px ${FONT}`;
    for (const line of fitLines(ctx, data.address, inner, addressLines)) { ctx.fillText(line, margin, y); y += 56; }
    if (data.reference) {
      ctx.font = `600 40px ${FONT}`;
      const room = Math.max(1, Math.min(referenceLines, Math.floor((contentBottom - y) / 46)));
      for (const line of fitLines(ctx, data.reference, inner, room)) { ctx.fillText(line, margin, y); y += 46; }
    }
    return canvas;
  }

  const toJpeg = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));

  async function pdfFromPages(blobs, dims = { ptW: PAGE_W, ptH: PAGE_H, pxW: PX_W, pxH: PX_H }) {
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let length = 0;
    const push = (data) => { const bytes = typeof data === "string" ? enc.encode(data) : data; chunks.push(bytes); length += bytes.length; };
    const count = blobs.length;
    // objetos: 1 catálogo, 2 páginas, depois 3 por página (página, conteúdo, imagem)
    const pageObj = (i) => 3 + i * 3, contentObj = (i) => 4 + i * 3, imageObj = (i) => 5 + i * 3;
    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    const object = (number, body) => { offsets[number] = length; push(number + " 0 obj\n"); push(body); push("\nendobj\n"); };
    object(1, "<< /Type /Catalog /Pages 2 0 R >>");
    object(2, "<< /Type /Pages /Kids [" + blobs.map((_, i) => pageObj(i) + " 0 R").join(" ") + "] /Count " + count + " >>");
    for (let i = 0; i < count; i += 1) {
      const jpeg = new Uint8Array(await blobs[i].arrayBuffer());
      object(pageObj(i), "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + dims.ptW + " " + dims.ptH + "] /Resources << /XObject << /Im0 " + imageObj(i) + " 0 R >> >> /Contents " + contentObj(i) + " 0 R >>");
      const content = "q " + dims.ptW + " 0 0 " + dims.ptH + " 0 0 cm /Im0 Do Q";
      object(contentObj(i), "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
      offsets[imageObj(i)] = length;
      push(imageObj(i) + " 0 obj\n<< /Type /XObject /Subtype /Image /Width " + dims.pxW + " /Height " + dims.pxH + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n");
      push(jpeg); push("\nendstream\nendobj\n");
    }
    const total = 3 + count * 3;
    const xref = length;
    let table = "xref\n0 " + total + "\n0000000000 65535 f \n";
    for (let i = 1; i < total; i += 1) table += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    push(table + "trailer\n<< /Size " + total + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
    return new Blob(chunks, { type: "application/pdf" });
  }

  // As etiquetas são todas iguais: desenha uma vez e repete nas páginas.
  async function buildPdf(data, total) {
    const a5 = paperOf() === "a5";
    const jpeg = await toJpeg(a5 ? onA5((scale, accents) => drawLabel(data, scale, accents)) : drawLabel(data));
    return pdfFromPages(Array.from({ length: total }, () => jpeg), a5 ? { ptW: A5.ptW, ptH: A5.ptH, pxW: A5.w, pxH: A5.h } : undefined);
  }

  // ---------- janela ----------
  let current = null;
  function ensureDialog() {
    let dialog = $("order-labels-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "order-labels-dialog";
    dialog.className = "orders-dialog";
    dialog.innerHTML = `<div class="orders-dialog-body"><header class="orders-dialog-heading"><div><p id="order-labels-paper" class="eyebrow">Etiqueta 10x15 · impressora térmica</p><h2 id="order-labels-title">Etiquetas</h2></div><button class="icon-button" type="button" data-labels-close aria-label="Fechar">×</button></header>
      <p id="order-labels-note" class="admin-muted"></p>
      <label class="labels-count">Quantidade de etiquetas <input id="order-labels-count" type="number" min="1" max="12" step="1" inputmode="numeric"></label>
      <p class="admin-muted">As etiquetas saem todas iguais. Marque um X, com caneta, no quadro do total de volumes (mais de 6: escreva o número na linha).</p>
      <p id="order-labels-status" class="form-message" role="status" aria-live="polite"></p>
      <footer class="orders-dialog-actions"><button id="order-labels-print" class="button button-primary" type="button">Imprimir</button><button id="order-labels-download" class="button button-outline" type="button">Baixar PDF</button><button class="button button-outline" type="button" data-labels-close>Fechar</button></footer></div>`;
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target.closest("[data-labels-close]")) dialog.close();
    });
    $("order-labels-download").addEventListener("click", () => run(false));
    $("order-labels-print").addEventListener("click", () => run(true));
    return dialog;
  }

  const clampCount = (value) => Math.min(12, Math.max(1, Math.round(Number(value) || 1)));

  // Entrega as etiquetas: impressão direta quando há impressora escolhida; senão PDF (abre para imprimir ou baixa).
  async function deliver(data, total, print, setStatus) {
    setStatus("Montando etiquetas…");
    try {
      if (print && window.DonaThermalPrint?.isConfigured("label")) {
        try {
          await window.DonaThermalPrint.printLabels((scale, accents) => drawLabel(data, scale, accents), total);
          setStatus(total + " etiqueta(s) enviada(s) para a impressora.");
          return true;
        } catch (error) {
          setStatus((error instanceof Error ? error.message : "Falha na impressão direta.") + " Abrindo o PDF no lugar…");
        }
      }
      const pdf = await buildPdf(data, total);
      const url = URL.createObjectURL(pdf);
      if (print) {
        const win = window.open(url, "_blank");
        if (!win) throw new Error("O navegador bloqueou a janela. Permita pop-ups ou use Baixar PDF.");
        setStatus(paperOf() === "a5" ? "Etiquetas abertas. Escolha a Epson L1250 e o papel A5 (ou configure a impressão direta em Pedidos › Impressoras)." : "Etiquetas abertas. Escolha a impressora térmica e o papel 10x15 (ou configure a impressão direta em Pedidos › Impressoras).");
      } else {
        const link = document.createElement("a");
        link.href = url; link.download = `etiquetas-${data.number}.pdf`;
        document.body.appendChild(link); link.click(); link.remove();
        setStatus("PDF baixado.");
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
      return true;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Não foi possível montar as etiquetas.");
      return false;
    }
  }

  async function run(print) {
    if (!current) return;
    await deliver(current.data, clampCount($("order-labels-count").value), print, (message) => { $("order-labels-status").textContent = message; });
  }

  function describe(detail) {
    const order = detail?.order || {};
    const label = detail?.label || { volumes: 1, basket_names: [], extra_products: 0 };
    const number = String(order.order_number || order.public_code || String(order.id || "").slice(0, 8)).toUpperCase();
    return {
      number,
      name: customerName(order),
      phone: phonePretty(order.phone_e164 || order.phone || ""),
      address: addressText(order),
      reference: referenceText(order),
      basket: (label.basket_names || []).join(" + "),
    };
  }

  function open(detail) {
    const order = detail?.order || {};
    const label = detail?.label || { volumes: 1, basket_names: [], extra_products: 0 };
    const number = describe(detail).number;
    current = { data: describe(detail) };
    const dialog = ensureDialog();
    $("order-labels-title").textContent = "Etiquetas · pedido " + number;
    $("order-labels-note").textContent = label.basket_names?.length
      ? `${label.basket_names.join(" + ")}${label.extra_products ? " · " + label.extra_products + " produto(s) fora da cesta" : ""}${label.extra_volume ? " (+1 volume)" : ""}`
      : "Pedido sem cesta: 1 etiqueta. Ajuste se precisar.";
    $("order-labels-paper").textContent = paperOf() === "a5" ? "Etiqueta em folha A5 · Epson L1250" : "Etiqueta 10x15 · impressora térmica";
    $("order-labels-count").value = String(label.volumes || 1);
    $("order-labels-status").textContent = "";
    dialog.showModal();
  }

  // Impressão direta, sem janela: uma etiqueta por volume do pedido (ou a quantidade pedida).
  async function printDirect(detail, count) {
    const data = describe(detail);
    const total = clampCount(count ?? detail?.label?.volumes);
    await window.DonaThermalPrint.printLabels((scale, accents) => drawLabel(data, scale, accents), total);
    return total;
  }

  window.DonaOrderLabels = { onA5, A5, INK, drawAccentBand, printDirect, open, deliver, clampCount, drawLabel, drawVolumeFooter, volumeFooterTop: FOOTER.top, buildPdf, phonePretty, describe };
})();
