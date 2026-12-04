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

const orderData = (items, extra = {}) => ({
  number: "DC077", createdAt: "04/12/2026 14:32", name: "Maiara Andressa Moraes Goncalves", phone: "(65) 99907-1719",
  address: "Cuiabá Mt, 81 · Quadra 14 · Osmar Cabral · Cuiabá - MT · CEP 78093670", reference: "Ref.: portão azul ao lado da padaria",
  delivery: "sex., 05/12/2026", payment: "Pix", notes: "", items,
  totals: [["Produtos", "R$ 100,00"], ["Entrega", "R$ 8,00"], ["TOTAL", "R$ 108,00"]], ...extra,
});
const products = (count) => Array.from({ length: count }, (_, index) => ({ name: `Produto de teste número ${index + 1} com nome comprido para quebrar a linha`, quantity: 1 + (index % 3), total: 10 + index }));

test("etiqueta 10x15: sem total de volumes, com VOLUMES e 6 quadros numerados de 1 a 6", () => {
  const { window } = loadAdminPrinting();
  const canvas = window.DonaOrderLabels.drawLabel({ number: "DC077", name: "Maiara Moraes", phone: "(65) 99907-1719", address: "Rua A, 10 · Centro", reference: "Ref.: portão azul", basket: "Pequena Completa" });
  assert.equal(canvas.width, 800);
  assert.equal(canvas.height, 1200);
  const written = texts(canvas.calls).map((call) => call.text);
  assert.ok(written.includes("VOLUMES"));
  assert.deepEqual(written.filter((text) => /^[1-6]$/.test(text)), ["1", "2", "3", "4", "5", "6"]);
  assert.ok(!written.some((text) => /\d\s*\/\s*\d/.test(text)), "a etiqueta não pode dizer quantos volumes são (1/2)");
  assert.ok(!written.some((text) => /^volume\b/i.test(text) && text !== "VOLUMES"), "nada de 'VOLUME 1'");
  const boxes = canvas.calls.filter((call) => call.kind === "strokeRect" && call.h === 104);
  assert.equal(boxes.length, 6, "seis quadros para a expedição marcar com X");
  const caption = texts(canvas.calls).find((call) => call.text === "VOLUMES");
  assert.ok(caption.y < boxes[0].y, "VOLUMES fica logo acima dos quadros");
  assert.ok(boxes.every((box) => box.y > 900 && box.y + box.h < 1200), "quadros na parte inferior");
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

test("pedido 10x15: pedido curto cabe em uma folha, sem página 'de'", () => {
  const { window } = loadAdminPrinting();
  const pages = window.DonaThermalPrint.drawTicketPages(orderData(products(3)));
  assert.equal(pages.length, 1);
  assert.equal(pages[0].width, 800);
  assert.equal(pages[0].height, 1200);
  const written = texts(pages[0].calls).map((call) => call.text);
  assert.ok(!written.some((text) => /^Página/.test(text)));
  assert.equal(written.filter((text) => text === "TOTAL").length, 1, "total só no quadro do topo (sem repetir)");
  assert.ok(written.includes("DC077"));
  assert.ok(written.includes("PRODUTOS"));
  assert.equal(written.filter((text) => /^\d+x Produto/.test(text)).length, 3);
});

test("pedido 10x15: lista longa continua em outras folhas 10x15, todas com o código do pedido e a página", () => {
  const { window } = loadAdminPrinting();
  const pages = window.DonaThermalPrint.drawTicketPages(orderData(products(40), { notes: "Ligar antes de chegar." }));
  assert.ok(pages.length >= 3, "40 produtos não cabem em uma ou duas folhas");
  pages.forEach((page, index) => {
    assert.equal(page.width, 800);
    assert.equal(page.height, 1200);
    const written = texts(page.calls).map((call) => call.text);
    assert.ok(written.includes("DC077"), `folha ${index + 1} sem o código do pedido`);
    assert.ok(written.includes(`Página ${index + 1} de ${pages.length}`));
    assert.equal(written.includes("continua na próxima folha"), index < pages.length - 1);
  });
  const all = pages.flatMap((page) => texts(page.calls).map((call) => call.text));
  assert.equal(all.filter((text) => /^\d+x Produto/.test(text)).length, 40, "nenhum produto some entre as folhas");
  const last = texts(pages[pages.length - 1].calls).map((call) => call.text);
  assert.ok(last.includes("Pagamento: Pix"), "a última folha fecha com pagamento");
  assert.ok(last.includes("TOTAL"));
  assert.ok(last.some((text) => /Ligar antes de chegar/.test(text)), "observações na última folha");
  assert.equal(all.filter((text) => text === "PRODUTOS").length, 1);
});

test("pedido 10x15: nada é desenhado em cima do rodapé nem para fora das margens", () => {
  const { window } = loadAdminPrinting();
  const probe = makeCanvas();
  const pages = window.DonaThermalPrint.layoutTicket(probe.ctx, orderData(products(33), { notes: "Observação longa ".repeat(30), payment: "Cartão de crédito na entrega (maquininha)" }));
  assert.ok(pages.length >= 3);
  for (const ops of pages) {
    for (const op of ops) {
      if (op.type === "text") {
        assert.ok(op.y + sizeOf(op.font) <= 1200 - 78 + 1, `texto invade o rodapé: ${op.text}`);
        probe.ctx.font = op.font;
        assert.ok(probe.ctx.measureText(op.text).width <= 680 + 1, `texto passa da margem: ${op.text}`);
        const edge = op.align === "right" ? op.x : op.x + probe.ctx.measureText(op.text).width;
        assert.ok(edge <= 740 + 1, `texto passa da margem direita: ${op.text}`);
      } else if (op.type === "rect" || op.type === "box") {
        assert.ok(op.y + (op.h || 0) <= 1200 - 78, "linha ou quadro invade o rodapé");
      }
    }
  }
  const same = pages.flatMap((ops) => ops.filter((op) => op.type === "text"));
  for (const left of same.filter((op) => op.align === "left")) {
    for (const right of same.filter((op) => op.align === "right" && op.y === left.y && op.font === left.font)) {
      probe.ctx.font = left.font; const lw = probe.ctx.measureText(left.text).width;
      probe.ctx.font = right.font; const rw = probe.ctx.measureText(right.text).width;
      assert.ok(lw + rw + 18 <= 680 + 1, `nome e preço colados: ${left.text}`);
    }
  }
});

test("pedido 10x15: datas 'não informada' não são impressas e os valores vêm do pedido", () => {
  const { window } = loadAdminPrinting();
  const detail = {
    order: { order_number: "dc077", subtotal: 120, delivery_fee: 8, total: 128, customer_snapshot: { display_name: "Ana Lima" }, phone_e164: "+5565999071719", delivery_address: { street: "Rua A", number: "10" } },
    items: [{ name: "Arroz 5kg", quantity: 2, line_total: 40 }],
  };
  const data = window.DonaThermalPrint.ticketData(detail, { createdAt: "Data não informada", delivery: "Data não informada", payment: "Pix" });
  assert.equal(data.delivery, "");
  assert.equal(data.createdAt, "");
  assert.equal(data.number, "DC077");
  assert.equal(data.name, "Ana Lima");
  assert.equal(data.payment, "Pix");
  assert.deepEqual(Array.from(data.totals, ([label]) => label), ["Produtos", "Entrega", "TOTAL"]);
  assert.deepEqual(Array.from(data.items, (item) => [item.name, item.quantity, item.total]), [["Arroz 5kg", 2, 40]]);
  const withDates = window.DonaThermalPrint.ticketData(detail, { createdAt: "04/12/2026 14:32", delivery: "sex., 05/12/2026", payment: "Pix" });
  assert.equal(withDates.delivery, "sex., 05/12/2026");
  assert.equal(withDates.createdAt, "04/12/2026 14:32");
});

test("Admin: pedido e etiqueta são 10x15 em todos os textos e impressoras", () => {
  const thermal = readFileSync("site/admin/thermal-print-admin.js", "utf8");
  const html = readFileSync("site/admin/index.html", "utf8");
  const orders = readFileSync("site/admin/orders-admin.js", "utf8");
  assert.doesNotMatch(thermal + html + orders, /80 mm|80mm|TICKET_W/);
  assert.match(thermal, /Pedido \(10x15 cm\)/);
  assert.match(thermal, /printCanvases\("ticket", pages, \{ widthMm: 100, heightMm: 150 \}\)/);
  assert.match(thermal, /printCanvases\("label", canvases, \{ widthMm: 100, heightMm: 150 \}\)/);
  assert.match(html, /Imprimir pedido 10x15/);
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
