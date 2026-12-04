// Leitura de comprovante de Pix enviado pelo cliente no WhatsApp.
// A função whatsapp-pix-receipt-v1 manda a imagem/PDF para a OpenAI, recebe os dados em JSON e grava um aviso interno
// na conversa (só a equipe vê; nada é enviado ao cliente). Este arquivo tem só a parte pura: instruções, formato da resposta,
// normalização, texto do aviso e comparação com os pedidos do cliente.

export const RECEIPT_WINDOW_MINUTES = 180;
export const RECEIPT_MAX_ATTEMPTS = 3;
export const RECEIPT_BATCH = 6;
export const ORDER_RECENT_DAYS = 7;
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const PDF_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

export const RECEIPT_INSTRUCTIONS = [
  "Você lê imagens e PDFs que clientes de um mercado de cestas básicas enviam pelo WhatsApp.",
  "Decida se o arquivo é um COMPROVANTE de Pix (ou de transferência bancária instantânea) e, se for, copie os dados exatamente como aparecem.",
  "Só marque is_pix_receipt como true se for mesmo um comprovante de pagamento/transferência (tela de banco, recibo, PDF do banco).",
  "Fotos de produtos, prints de conversa, listas, boletos a pagar e qualquer outra coisa: is_pix_receipt false.",
  "Nunca invente: se um dado não estiver visível, devolva null. amount_brl é o valor em reais como número (ex.: 240.5).",
  "payer_name é quem PAGOU (origem, 'Quem pagou', 'De'); receiver_name é quem RECEBEU (destino, 'Para', 'Quem recebeu').",
  "paid_at: data e hora como aparecem no comprovante. transaction_id: o ID/código da transação (E2E) se houver.",
  "is_scheduled é true se o comprovante diz que o Pix está AGENDADO ou ainda não foi efetivado.",
  "legible é false se a imagem estiver cortada, borrada ou ilegível a ponto de o valor não ser confiável.",
].join("\n");

const nullable = (type) => ({ type: [type, "null"] });
export const RECEIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["is_pix_receipt", "legible", "is_scheduled", "amount_brl", "payer_name", "payer_bank", "receiver_name", "receiver_bank", "paid_at", "transaction_id"],
  properties: {
    is_pix_receipt: { type: "boolean" },
    legible: { type: "boolean" },
    is_scheduled: { type: "boolean" },
    amount_brl: nullable("number"),
    payer_name: nullable("string"),
    payer_bank: nullable("string"),
    receiver_name: nullable("string"),
    receiver_bank: nullable("string"),
    paid_at: nullable("string"),
    transaction_id: nullable("string"),
  },
};

const text = (value, max = 120) => {
  const out = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return out || null;
};

export function normalizeReceipt(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const amount = Number(value.amount_brl);
  return {
    is_pix_receipt: value.is_pix_receipt === true,
    legible: value.legible !== false,
    is_scheduled: value.is_scheduled === true,
    amount_cents: Number.isFinite(amount) && amount > 0 && amount < 10000000 ? Math.round(amount * 100) : null,
    payer_name: text(value.payer_name),
    payer_bank: text(value.payer_bank, 80),
    receiver_name: text(value.receiver_name),
    receiver_bank: text(value.receiver_bank, 80),
    paid_at: text(value.paid_at, 60),
    transaction_id: text(value.transaction_id, 80),
  };
}

export const brl = (cents) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(cents) / 100);

// Procura, entre os pedidos do cliente, o que tem exatamente o valor pago. `orders`: [{order_number,total,status,created_at}].
export function matchOrders(amountCents, orders) {
  const list = (Array.isArray(orders) ? orders : []).filter((order) => order && Number.isFinite(Number(order.total)) && String(order.status || "") !== "cancelled");
  const cents = (order) => Math.round(Number(order.total) * 100);
  const exact = list.filter((order) => amountCents != null && cents(order) === amountCents);
  return { exact, latest: list[0] || null };
}

export function receiptNote(receipt, match) {
  const lines = ["🧾 Comprovante de Pix lido pela ANA"];
  lines.push("Valor: " + (receipt.amount_cents != null ? brl(receipt.amount_cents) : "não consegui ler"));
  lines.push("Pagador: " + (receipt.payer_name ? receipt.payer_name + (receipt.payer_bank ? " · " + receipt.payer_bank : "") : "não consegui ler"));
  if (receipt.receiver_name) lines.push("Recebedor: " + receipt.receiver_name + (receipt.receiver_bank ? " · " + receipt.receiver_bank : ""));
  if (receipt.paid_at) lines.push("Data: " + receipt.paid_at);
  if (receipt.transaction_id) lines.push("ID: " + receipt.transaction_id);
  if (receipt.is_scheduled) lines.push("⚠️ O comprovante diz que o Pix está AGENDADO (ainda não foi pago).");
  if (!receipt.legible) lines.push("⚠️ A imagem está difícil de ler. Confira o valor no seu banco.");
  if (match) {
    if (match.exact.length) lines.push("✅ Bate com o pedido " + match.exact.map((order) => order.order_number).join(", ") + " (" + brl(Math.round(Number(match.exact[0].total) * 100)) + ").");
    else if (match.latest) lines.push("⚠️ Valor diferente do último pedido do cliente: " + match.latest.order_number + " (" + brl(Math.round(Number(match.latest.total) * 100)) + ").");
    else lines.push("Não achei pedido deste cliente para comparar.");
  }
  lines.push("A ANA pode errar: confirme no extrato do banco antes de liberar.");
  return lines.join("\n");
}

// Mensagens que ainda faltam ler: imagem ou PDF recebidos, ainda sem registro de leitura.
export function pendingCandidates(messages, reads, { now = Date.now(), windowMinutes = RECEIPT_WINDOW_MINUTES } = {}) {
  const done = new Map((Array.isArray(reads) ? reads : []).map((row) => [String(row.message_id), row]));
  return (Array.isArray(messages) ? messages : []).filter((message) => {
    if (message?.direction !== "inbound" || !["image", "document"].includes(String(message.message_type))) return false;
    const age = now - new Date(message.created_at).getTime();
    if (!(age >= 0 && age <= windowMinutes * 60000)) return false;
    const read = done.get(String(message.id));
    return !read || (read.status === "pending" && Number(read.attempts || 0) < RECEIPT_MAX_ATTEMPTS);
  });
}

export function mediaKind(mime) {
  const type = String(mime || "").toLowerCase().split(";")[0].trim();
  if (IMAGE_MIMES.has(type)) return { kind: "image", mime: type, max: IMAGE_MAX_BYTES };
  if (type === "application/pdf") return { kind: "pdf", mime: type, max: PDF_MAX_BYTES };
  return null;
}

// Só vale ler a imagem de quem tem pedido recente (comprovante só faz sentido de quem comprou): evita gastar leitura em foto de produto, portão etc.
export function hasRecentOrder(orders, { now = Date.now(), days = ORDER_RECENT_DAYS } = {}) {
  return (Array.isArray(orders) ? orders : []).some((order) => {
    const at = new Date(order?.created_at).getTime();
    return Number.isFinite(at) && now - at <= days * 86400000 && String(order?.status || "") !== "cancelled";
  });
}
