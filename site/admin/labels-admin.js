(() => {
  "use strict";
  // Etiquetas de volume 10x15 cm para impressora térmica (uma por volume), a partir do pedido aberto em Pedidos.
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

  function wrap(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = "";
    for (const word of words) {
      const test = line ? line + " " + word : word;
      if (ctx.measureText(test).width <= maxWidth || !line) line = test; else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
    return lines;
  }

  function drawLabel(data, volume, total) {
    const canvas = document.createElement("canvas");
    canvas.width = PX_W; canvas.height = PX_H;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, PX_W, PX_H);
    ctx.fillStyle = "#000"; ctx.textBaseline = "top";
    const margin = 76, inner = PX_W - margin * 2;
    ctx.lineWidth = 6; ctx.strokeRect(14, 14, PX_W - 28, PX_H - 28);

    ctx.font = `700 40px ${FONT}`; ctx.fillText("PEDIDO", margin, 44);
    // número do pedido, o maior possível na largura
    let size = 230;
    do { ctx.font = `900 ${size}px ${FONT}`; size -= 6; } while (ctx.measureText(data.number).width > inner && size > 80);
    ctx.fillText(data.number, margin, 84);

    // volume em faixa preta
    const bandY = 84 + size + 48;
    ctx.fillRect(margin, bandY, inner, 150);
    ctx.fillStyle = "#fff"; ctx.textAlign = "center";
    const volumeText = `VOLUME ${volume}/${total}`;
    let volumeSize = 110;
    do { ctx.font = `900 ${volumeSize}px ${FONT}`; volumeSize -= 4; } while (ctx.measureText(volumeText).width > inner - 40 && volumeSize > 40);
    ctx.fillText(volumeText, PX_W / 2, bandY + 18 + (110 - volumeSize) / 4);
    ctx.textAlign = "left"; ctx.fillStyle = "#000";

    let y = bandY + 150 + 36;
    if (data.basket) { ctx.font = `700 40px ${FONT}`; ctx.fillText(data.basket, margin, y); y += 58; }
    ctx.fillRect(margin, y, inner, 4); y += 20;

    ctx.font = `800 58px ${FONT}`;
    for (const line of wrap(ctx, data.name, inner).slice(0, 2)) { ctx.fillText(line, margin, y); y += 68; }
    ctx.font = `800 56px ${FONT}`; ctx.fillText(data.phone, margin, y + 6); y += 84;
    ctx.fillRect(margin, y, inner, 4); y += 20;

    ctx.font = `700 46px ${FONT}`;
    const lines = wrap(ctx, data.address, inner).slice(0, 5);
    for (const line of lines) { ctx.fillText(line, margin, y); y += 56; }
    if (data.reference) { ctx.font = `600 40px ${FONT}`; for (const line of wrap(ctx, data.reference, inner).slice(0, 2)) { ctx.fillText(line, margin, y); y += 48; } }

    ctx.font = `700 32px ${FONT}`; ctx.fillText("Dona Antônia", margin, PX_H - 76);
    return canvas;
  }

  const toJpeg = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.95));

  async function pdfFromPages(blobs) {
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
      object(pageObj(i), "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + PAGE_W + " " + PAGE_H + "] /Resources << /XObject << /Im0 " + imageObj(i) + " 0 R >> >> /Contents " + contentObj(i) + " 0 R >>");
      const content = "q " + PAGE_W + " 0 0 " + PAGE_H + " 0 0 cm /Im0 Do Q";
      object(contentObj(i), "<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
      offsets[imageObj(i)] = length;
      push(imageObj(i) + " 0 obj\n<< /Type /XObject /Subtype /Image /Width " + PX_W + " /Height " + PX_H + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n");
      push(jpeg); push("\nendstream\nendobj\n");
    }
    const total = 3 + count * 3;
    const xref = length;
    let table = "xref\n0 " + total + "\n0000000000 65535 f \n";
    for (let i = 1; i < total; i += 1) table += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    push(table + "trailer\n<< /Size " + total + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
    return new Blob(chunks, { type: "application/pdf" });
  }

  async function buildPdf(data, total) {
    const blobs = [];
    for (let v = 1; v <= total; v += 1) blobs.push(await toJpeg(drawLabel(data, v, total)));
    return pdfFromPages(blobs);
  }

  // ---------- janela ----------
  let current = null;
  function ensureDialog() {
    let dialog = $("order-labels-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "order-labels-dialog";
    dialog.className = "orders-dialog";
    dialog.innerHTML = `<div class="orders-dialog-body"><header class="orders-dialog-heading"><div><p class="eyebrow">Etiqueta 10x15 · impressora térmica</p><h2 id="order-labels-title">Etiquetas</h2></div><button class="icon-button" type="button" data-labels-close aria-label="Fechar">×</button></header>
      <p id="order-labels-note" class="admin-muted"></p>
      <label class="labels-count">Quantidade de volumes <input id="order-labels-count" type="number" min="1" max="12" step="1" inputmode="numeric"></label>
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

  async function run(print) {
    if (!current) return;
    const total = Math.min(12, Math.max(1, Math.round(Number($("order-labels-count").value) || 1)));
    const status = $("order-labels-status");
    status.textContent = "Montando etiquetas…";
    try {
      if (print && window.DonaThermalPrint?.isConfigured("label")) {
        const pages = [];
        for (let v = 1; v <= total; v += 1) pages.push(drawLabel(current.data, v, total));
        try {
          await window.DonaThermalPrint.printLabels(pages);
          status.textContent = total + " etiqueta(s) enviada(s) para a impressora.";
          return;
        } catch (error) {
          status.textContent = (error instanceof Error ? error.message : "Falha na impressão direta.") + " Abrindo o PDF no lugar…";
        }
      }
      const pdf = await buildPdf(current.data, total);
      const url = URL.createObjectURL(pdf);
      if (print) {
        const win = window.open(url, "_blank");
        if (!win) throw new Error("O navegador bloqueou a janela. Permita pop-ups ou use Baixar PDF.");
        status.textContent = "Etiquetas abertas. Escolha a impressora térmica e o papel 10x15 (ou configure a impressão direta em Pedidos › Impressoras).";
      } else {
        const link = document.createElement("a");
        link.href = url; link.download = `etiquetas-${current.data.number}.pdf`;
        document.body.appendChild(link); link.click(); link.remove();
        status.textContent = "PDF baixado.";
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Não foi possível montar as etiquetas.";
    }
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
      : "Pedido sem cesta: 1 volume. Ajuste se precisar.";
    $("order-labels-count").value = String(label.volumes || 1);
    $("order-labels-status").textContent = "";
    dialog.showModal();
  }

  // Impressão direta, sem janela: uma etiqueta por volume do pedido.
  async function printDirect(detail) {
    const data = describe(detail);
    const total = Math.min(12, Math.max(1, Math.round(Number(detail?.label?.volumes) || 1)));
    const pages = [];
    for (let v = 1; v <= total; v += 1) pages.push(drawLabel(data, v, total));
    await window.DonaThermalPrint.printLabels(pages);
    return total;
  }

  window.DonaOrderLabels = { printDirect, open, drawLabel, buildPdf, phonePretty, describe };
})();
