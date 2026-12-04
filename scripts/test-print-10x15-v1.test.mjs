import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Etiqueta e pedido saem em 10x15 cm (800x1200 px). Estes testes rodam os scripts do Admin com um canvas de mentira
// que só registra o que foi desenhado, para conferir o conteúdo e a divisão em folhas sem navegador.

function makeCanvas() {
  const calls = [];
  const ctx = {
    font: "16px Arial", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic",
    measureText(text) { const size = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] || 16); return { width: String(text).length * size * 0.55 }; },
    fillText(text, x, y) { calls.push({ kind: "text", text: String(text), x, y, font: this.font, align: this.textAlign }); },
    fillRect(x, y, w, h) { calls.push({ kind: "fillRect", x, y, w, h }); },
    strokeRect(x, y, w, h) { calls.push({ kind: "strokeRect", x, y, w, h, lineWidth: this.lineWidth }); },
    scale(x, y) { calls.push({ kind: "scale", x, y }); },
    drawImage(image, x, y) { calls.push({ kind: "drawImage", image, x, y }); },
  };
  return { width: 0, height: 0, calls, ctx, getContext: () => ctx, toDataURL: () => "data:image/png;base64,AAAA" };
}

function loadAdminPrinting() {
  const sandbox = { console, Intl, Math, Number, String, Array, Object, Promise, Date, JSON, URL, Blob, TextEncoder, Uint8Array, Error, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  sandbox.localStorage = { getItem: () => null, setItem() {} };
  sandbox.document = {
    getElementById: () => null,
    addEventListener() {},
    createElement: (tag) => (tag === "canvas" ? makeCanvas() : { style: {}, appendChild() {} }),
    head: { appendChild() {} },
    body: { appendChild() {} },
  };
  vm.createContext(sandbox);
  for (const file of ["site/admin/labels-admin.js", "site/admin/thermal-print-admin.js"]) vm.runInContext(readFileSync(file, "utf8"), sandbox, { filename: file });
  return sandbox;
}

const sizeOf = (font) => Number(/(\d+)px/.exec(font)?.[1] || 0);
const texts = (calls) => calls.filter((call) => call.kind === "text");
const widthOf = (ctx, call) => { ctx.font = call.font; return ctx.measureText(call.text).width; };

const orderData = (extra = {}) => ({
  number: "DC077", basket: "Pequena Completa", createdAt: "04/12/2026 14:32", name: "Maiara Andressa Moraes Goncalves", phone: "(65) 99907-1719",
  address: "Cuiabá Mt, 81 · Quadra 14 · Osmar Cabral · Cuiabá - MT · CEP 78093670", reference: "Ref.: portão azul ao lado da padaria",
  delivery: "sex., 05/12/2026", payment: "Pix", notes: "",
  totals: [["Produtos", "R$ 100,00"], ["Entrega", "R$ 8,00"], ["TOTAL", "R$ 108,00"]], ...extra,
});

// Rodapé de volumes: legenda, 6 quadros numerados e um sétimo espaço só com a linha de baixo (sem quadro).
function assertVolumeFooter(canvas, label) {
  const written = texts(canvas.calls).map((call) => call.text);
  assert.ok(written.includes("VOLUMES"), `${label}: falta a legenda VOLUMES`);
  assert.deepEqual(written.filter((text) => /^[1-6]$/.test(text)), ["1", "2", "3", "4", "5", "6"], `${label}: quadros de 1 a 6`);
  assert.ok(!written.includes("7"), `${label}: o sétimo espaço fica em branco`);
  const boxes = canvas.calls.filter((call) => call.kind === "strokeRect" && call.h === 104);
  assert.equal(boxes.length, 6, `${label}: seis quadros e só seis`);
  assert.ok(boxes.every((box) => box.y > 900 && box.y + box.h < 1200), `${label}: quadros na parte inferior`);
  const caption = texts(canvas.calls).find((call) => call.text === "VOLUMES");
  assert.ok(caption.y < boxes[0].y, `${label}: VOLUMES logo acima dos quadros`);
  const line = canvas.calls.find((call) => call.kind === "fillRect" && call.h === 5 && call.y > 900);
  assert.ok(line, `${label}: linha do sétimo espaço`);
  const last = boxes[boxes.length - 1];
  assert.ok(line.x >= last.x + last.w, `${label}: a linha fica depois do sexto quadro`);
  assert.ok(Math.abs(line.y + line.h / 2 - (last.y + last.h)) < 1, `${label}: a linha fica na altura da base dos quadros`);
  assert.ok(line.x + line.w <= 740 + 0.5, `${label}: a linha respeita a margem`);
  assert.ok(line.w >= 60, `${label}: espaço suficiente para escrever o número`);
  assert.equal(canvas.calls.filter((call) => call.kind === "strokeRect" && call.y > 1000).length, 6, `${label}: o sétimo espaço não tem quadro`);
}

test("etiqueta 10x15: sem total de volumes, com VOLUMES, 6 quadros numerados e linha para mais de 6", () => {
  const { window } = loadAdminPrinting();
  const canvas = window.DonaOrderLabels.drawLabel({ number: "DC077", name: "Maiara Moraes", phone: "(65) 99907-1719", address: "Rua A, 10 · Centro", reference: "Ref.: portão azul", basket: "Pequena Completa" });
  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 1200);
  const written = texts(canvas.calls).map((call) => call.text);
  assert.ok(!written.some((text) => /\d\s*\/\s*\d/.test(text)), "a etiqueta não pode dizer quantos volumes são (1/2)");
  assert.ok(!written.some((text) => /^volume\b/i.test(text) && text !== "VOLUMES"), "nada de 'VOLUME 1'");
  assertVolumeFooter(canvas, "etiqueta");
});

test("etiqueta: nenhum texto passa da margem, mesmo com nome e endereço enormes ou palavra sem espaço", () => {
  const { window } = loadAdminPrinting();
  const canvas = window.DonaOrderLabels.drawLabel({
    number: "DA-1234567890", name: "MARIA APARECIDA DOS SANTOS DE OLIVEIRA PEREIRA E SILVA ALBUQUERQUESUPERLONGOSOBRENOMEQUENAOQUEBRA", phone: "(65) 99999-9999",
    address: "Avenida Governador Jaime Campos, 1234, Edifício Residencial Parque das Flores, Bloco C, Apartamento 1502, Bairro Centro Sul, Cuiabá - MT · CEP 78000-000 · portaria 24 horas",
    reference: "Ref.: ao lado do supermercado grande com estacionamento amarelo e uma farmácia na esquina", basket: "2x Pequena Completa + Média Completa + Econômica",
  });
  for (const call of texts(canvas.calls)) {
    assert.ok(widthOf(canvas.ctx, call) <= 680 + 1, `texto largo demais: ${call.text}`);
  }
});

test("pedido 10x15: uma folha só, sem lista de produtos, com os mesmos quadros de VOLUMES da etiqueta", () => {
  const { window } = loadAdminPrinting();
  const canvas = window.DonaThermalPrint.drawTicket(orderData({ items: Array.from({ length: 60 }, (_, index) => ({ name: `Produto ${index + 1}`, quantity: 1, total: 10 })) }));
  assert.ok(!Array.isArray(canvas), "uma folha, não uma lista de folhas");
  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 1200);
  const written = texts(canvas.calls).map((call) => call.text);
  assert.ok(written.includes("DC077"));
  assert.ok(written.includes("Pequena Completa"));
  assert.ok(written.includes("ENTREGA: sex., 05/12/2026"));
  assert.ok(written.includes("(65) 99907-1719"));
  assert.ok(written.some((text) => /Quadra 14/.test(text)) || written.some((text) => /Cuiabá Mt/.test(text)));
  assert.ok(written.includes("PAGAMENTO") && written.includes("Pix") && written.includes("TOTAL") && written.includes("R$ 108,00"));
  assert.ok(!written.includes("PRODUTOS"), "sem a lista de produtos");
  assert.ok(!written.some((text) => /^\d+x /.test(text) || /^Produto \d+/.test(text)), "nenhum produto impresso");
  assert.ok(!written.some((text) => /^Página/.test(text) || /continua/i.test(text)), "sem páginas");
  assertVolumeFooter(canvas, "pedido");
});

test("pedido 10x15: o rodapé de volumes é o mesmo da etiqueta (mesmos desenhos, mesmas posições)", () => {
  const { window } = loadAdminPrinting();
  const label = window.DonaOrderLabels.drawLabel({ number: "DC077", name: "Ana", phone: "(65) 99999-9999", address: "Rua A, 1", reference: "", basket: "" });
  const ticket = window.DonaThermalPrint.drawTicket(orderData());
  const footer = (canvas) => canvas.calls.filter((call) => (call.kind === "strokeRect" && call.y > 1000) || (call.kind === "fillRect" && call.h === 5 && call.y > 1000)
    || (call.kind === "text" && (call.text === "VOLUMES" || /^[1-6]$/.test(call.text))))
    .map((call) => JSON.stringify({ ...call, font: undefined }));
  assert.deepEqual(Array.from(footer(ticket)), Array.from(footer(label)));
});

test("pedido 10x15: tudo cabe acima do rodapé e das margens, mesmo com dados enormes (corta com …)", () => {
  const { window } = loadAdminPrinting();
  const probe = makeCanvas();
  const footerTop = window.DonaOrderLabels.volumeFooterTop;
  assert.ok(footerTop > 900 && footerTop < 1050);
  const hugeAddress = "Avenida Governador Jaime Campos, 1234, Edifício Residencial Parque das Flores, Bloco C, Apartamento 1502, Bairro Centro Sul, Cuiabá - MT · CEP 78000-000 · portaria 24 horas, falar com o porteiro Sebastião ".repeat(3);
  const cases = [
    orderData(),
    orderData({ name: "MARIA APARECIDA DOS SANTOS DE OLIVEIRA PEREIRA E SILVA ALBUQUERQUESUPERLONGOSOBRENOMEQUENAOQUEBRA ".repeat(2), address: hugeAddress, reference: "Ref.: ao lado do supermercado grande com estacionamento amarelo e uma farmácia na esquina ".repeat(3), notes: "Observação longa ".repeat(40), payment: "Cartão de crédito na entrega (maquininha) ".repeat(3), basket: "2x Pequena Completa + Média Completa + Econômica + Grande ".repeat(2), number: "DA-1234567890" }),
    orderData({ delivery: "", createdAt: "", phone: "", reference: "", payment: "", notes: "", basket: "", totals: [["TOTAL", "R$ 1.234,56"]] }),
  ];
  for (const data of cases) {
    const ops = window.DonaThermalPrint.layoutTicket(probe.ctx, data);
    assert.ok(ops.length > 5);
    for (const op of ops) {
      if (op.type === "text") {
        assert.ok(op.y + sizeOf(op.font) <= footerTop, `texto invade o rodapé de volumes: ${op.text}`);
        probe.ctx.font = op.font;
        const width = probe.ctx.measureText(op.text).width;
        assert.ok(width <= 680 + 1, `texto passa da margem: ${op.text}`);
        const edge = op.align === "right" ? op.x : op.x + width;
        assert.ok(edge <= 740 + 1, `texto passa da margem direita: ${op.text}`);
      } else if (op.type === "rect" || op.type === "box") {
        assert.ok(op.y + (op.h || 0) <= footerTop, "linha ou quadro invade o rodapé de volumes");
      }
    }
  }
  const crowded = window.DonaThermalPrint.layoutTicket(probe.ctx, cases[1]).filter((op) => op.type === "text").map((op) => op.text);
  assert.ok(crowded.some((text) => text.endsWith("…")), "texto grande demais é cortado com reticências");
  assert.ok(crowded.some((text) => /^Obs\.:/.test(text)) || crowded.length > 10);
});

test("pedido 10x15: observações e valores de produtos/entrega entram quando há espaço", () => {
  const { window } = loadAdminPrinting();
  const probe = makeCanvas();
  const written = (data) => window.DonaThermalPrint.layoutTicket(probe.ctx, data).filter((op) => op.type === "text").map((op) => op.text);
  const rich = written(orderData({ notes: "Ligar antes de chegar." }));
  assert.ok(rich.some((text) => /Obs\.: Ligar antes de chegar/.test(text)));
  assert.ok(rich.includes("Produtos") && rich.includes("Entrega"));
  const plain = written(orderData({ totals: [["TOTAL", "R$ 50,00"]] }));
  assert.ok(!plain.includes("Produtos") && !plain.includes("Entrega") && !plain.some((text) => /^Obs/.test(text)));
});

test("pedido 10x15: datas 'não informada' não são impressas e os valores vêm do pedido, sem produtos", () => {
  const { window } = loadAdminPrinting();
  const detail = {
    order: { order_number: "dc077", subtotal: 120, delivery_fee: 8, total: 128, customer_snapshot: { display_name: "Ana Lima" }, phone_e164: "+5565999071719", delivery_address: { street: "Rua A", number: "10" } },
    items: [{ name: "Arroz 5kg", quantity: 2, line_total: 40 }],
    label: { volumes: 2, basket_names: ["Pequena Completa"] },
  };
  const data = window.DonaThermalPrint.ticketData(detail, { createdAt: "Data não informada", delivery: "Data não informada", payment: "Pix" });
  assert.equal(data.delivery, "");
  assert.equal(data.createdAt, "");
  assert.equal(data.number, "DC077");
  assert.equal(data.name, "Ana Lima");
  assert.equal(data.basket, "Pequena Completa");
  assert.equal(data.payment, "Pix");
  assert.deepEqual(Array.from(data.totals, ([label]) => label), ["Produtos", "Entrega", "TOTAL"]);
  assert.equal("items" in data, false, "o pedido impresso não leva produtos");
  const withDates = window.DonaThermalPrint.ticketData(detail, { createdAt: "04/12/2026 14:32", delivery: "sex., 05/12/2026", payment: "Pix" });
  assert.equal(withDates.delivery, "sex., 05/12/2026");
  assert.equal(withDates.createdAt, "04/12/2026 14:32");
});

test("Admin: pedido e etiqueta saem em 10x15 (térmica) ou A5 (Epson), escolhido em Impressoras", () => {
  const thermal = readFileSync("site/admin/thermal-print-admin.js", "utf8");
  const html = readFileSync("site/admin/index.html", "utf8");
  const orders = readFileSync("site/admin/orders-admin.js", "utf8");
  assert.doesNotMatch(thermal + html + orders, /80 mm|80mm|TICKET_W/);
  assert.match(thermal, /"10x15": \{ widthMm: 100, heightMm: 150, density: 203/);
  assert.match(thermal, /a5: \{ widthMm: 148, heightMm: 210, density: 300, colorType: "color"/);
  assert.match(thermal, /printPages\("ticket", \(scale, accents\) => drawTicket\(ticket, scale, accents\), 1\)/);
  assert.doesNotMatch(thermal, /Página|continua na próxima|PRODUTOS/, "pedido de uma folha, sem lista de produtos");
  assert.match(thermal, /return printPages\("label", draw, total\)/);
  assert.match(thermal, /Pedido · papel/);
  assert.match(thermal, /Etiqueta da cesta · papel/);
  assert.match(html, />Imprimir pedido</);
});

test("Admin: Impressoras explica o QZ Tray (download) e a Epson L1250 em A5", () => {
  const thermal = readFileSync("site/admin/thermal-print-admin.js", "utf8");
  assert.match(thermal, /https:\/\/qz\.io\/download\//);
  assert.match(thermal, /Baixar o QZ Tray/);
  assert.match(thermal, /Remember this decision/);
  assert.match(thermal, /Epson L1250/);
  assert.match(thermal, /Verificar conexão/);
  assert.match(thermal, /Usar a Epson L1250 em A5 para etiqueta e pedido/);
});

test("A5: etiqueta e pedido são refeitos em alta resolução e centralizados numa folha de 148x210 mm", () => {
  const { window } = loadAdminPrinting();
  const label = window.DonaOrderLabels;
  assert.equal(label.A5.w, 1748);
  assert.equal(label.A5.h, 2480);
  const sheet = label.onA5((scale) => label.drawLabel({ number: "DC077", name: "Ana", phone: "(65) 99999-9999", address: "Rua A, 1", reference: "", basket: "" }, scale));
  assert.equal(sheet.width, 1748);
  assert.equal(sheet.height, 2480);
  const image = sheet.calls.find((call) => call.kind === "drawImage");
  assert.ok(image, "a página foi colocada na folha");
  assert.equal(image.image.height, 2244, "190 mm de altura a 300 dpi");
  assert.ok(image.y >= 100 && image.y + image.image.height <= 2480 - 100, "folga de cerca de 10 mm em cima e embaixo");
  assert.ok(image.x >= 100 && image.x + image.image.width <= 1748 - 100, "folga dos lados");
  assert.ok(Math.abs(image.x * 2 + image.image.width - 1748) <= 1, "centralizada na largura");
  const scaled = image.image.calls.find((call) => call.kind === "scale");
  assert.ok(scaled && Math.abs(scaled.x - 2244 / 1200) < 0.001, "o desenho é ampliado (nitidez), não esticado depois");
  const ticket = window.DonaThermalPrint.drawTicket(orderData(), 1.87);
  assert.ok(ticket.calls.some((call) => call.kind === "scale" && call.x === 1.87));
  assert.equal(ticket.width, Math.round(800 * 1.87));
  const plain = window.DonaThermalPrint.drawTicket(orderData());
  assert.ok(!plain.calls.some((call) => call.kind === "scale"), "em 10x15 nada muda");
  assert.equal(plain.width, 800);
});

test("A5: PDF e impressão usam a folha A5 quando o papel escolhido é A5", () => {
  const labels = readFileSync("site/admin/labels-admin.js", "utf8");
  assert.match(labels, /ptW: Math\.round\(148 \* MM/);
  assert.match(labels, /ptH: Math\.round\(210 \* MM/);
  assert.match(labels, /paperOf\(\) === "a5"/);
  assert.match(labels, /printLabels\(\(scale, accents\) => drawLabel\(data, scale, accents\), total\)/);
});

test("Admin: janela Etiquetas com etiqueta avulsa por código e volumes de 1 a 6 por cesta", () => {
  const html = readFileSync("site/admin/index.html", "utf8");
  assert.match(html, /id="orders-labels-manage-open"[^>]*>Etiquetas</);
  assert.match(html, /<script src="labels-manage-admin\.js\?v=\d+" defer><\/script>/);
  const manage = readFileSync("site/admin/labels-manage-admin.js", "utf8");
  assert.match(manage, /api\("GET", "order_find", \{ code \}\)/);
  assert.match(manage, /api\("GET", "label_volumes_get"\)/);
  assert.match(manage, /api\("POST", "label_volumes_save", \{ types:/);
  assert.match(manage, /const MIN = 1, MAX = 6/);
  assert.match(manage, /labels\.deliver\(data, total, print/);
  const labels = readFileSync("site/admin/labels-admin.js", "utf8");
  assert.match(labels, /window\.DonaOrderLabels = \{[^}]*\bdeliver\b[^}]*\bclampCount\b/);
  assert.match(readFileSync("site/admin/orders-admin.js", "utf8"), /window\.DonaOrdersAdmin = \{[^}]*api: api/);
  assert.doesNotMatch(readFileSync("site/admin/labels-manage-admin.js", "utf8"), /select|entregador/i, "sem seleção de entregador");
});

test("Impressão direta: confere o nome da impressora com o que o QZ Tray enxerga e explica os erros em português", () => {
  const thermal = readFileSync("site/admin/thermal-print-admin.js", "utf8");
  assert.match(thermal, /async function resolvePrinter\(kind, saved\)/);
  assert.match(thermal, /const name = await resolvePrinter\(kind, printer\)/);
  assert.match(thermal, /O QZ Tray não encontrou a impressora/);
  assert.match(thermal, /function explainPrintError/);
  assert.match(thermal, /O driver da impressora/);
  assert.match(thermal, /não aceitou o tamanho do papel/);
});

test("A5 colorida: detalhes coloridos só na folha A5 (usa um pouco de cada tinta); 10x15 térmica continua preto e branco", () => {
  const { window } = loadAdminPrinting();
  const labels = window.DonaOrderLabels;
  const fills = (canvas) => canvas.calls.filter((call) => call.kind === "fillRect").length;
  const data = { number: "DC077", name: "Ana", phone: "(65) 99999-9999", address: "Rua A, 1", reference: "", basket: "" };
  const colors = (draw) => { const used = new Set(); const canvas = draw(); const ctx = canvas.getContext("2d"); return { canvas, used, ctx }; };
  assert.deepEqual(Object.keys(labels.INK).sort(), ["brand", "cyan", "magenta", "yellow"]);
  const read = readFileSync("site/admin/labels-admin.js", "utf8") + readFileSync("site/admin/thermal-print-admin.js", "utf8");
  assert.match(read, /drawAccentBand/);
  assert.match(read, /colorType: "color"/);
  assert.match(read, /colorType: "blackwhite"/);
  const plain = labels.drawLabel(data);
  const accent = labels.drawLabel(data, 1, true);
  assert.ok(fills(accent) > fills(plain), "a versão colorida tem a faixa de cores a mais");
  assert.equal(fills(accent) - fills(plain), 4, "quatro blocos de cor no topo");
  const ticketPlain = window.DonaThermalPrint.drawTicket(orderData());
  const ticketAccent = window.DonaThermalPrint.drawTicket(orderData(), 1, true);
  assert.equal(fills(ticketAccent) - fills(ticketPlain), 4);
  void colors;
});

test("Impressão direta: unidade em polegadas, para a densidade (dpi) casar com o tamanho da imagem", () => {
  const thermal = readFileSync("site/admin/thermal-print-admin.js", "utf8");
  assert.match(thermal, /units: "in", size: \{ width: inches\(paper\.widthMm\), height: inches\(paper\.heightMm\) \}/);
  assert.doesNotMatch(thermal, /units: "mm"/);
  assert.match(thermal, /const inches = \(mm\) => Math\.round\(mm \/ 25\.4 \* 1000\) \/ 1000/);
});
