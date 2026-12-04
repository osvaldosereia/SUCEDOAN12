import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  RECEIPT_SCHEMA, hasRecentOrder, matchOrders, mediaKind, normalizeReceipt, pendingCandidates, receiptNote,
} from "../supabase/functions/_shared/pix-receipt-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("comprovante: normaliza os dados lidos (valor em centavos, textos limpos, tudo opcional)", () => {
  const r = normalizeReceipt({ is_pix_receipt: true, amount_brl: 240.5, payer_name: "  MARIA   DE SOUZA ", payer_bank: "Nubank", legible: true, transaction_id: "E123" });
  assert.equal(r.amount_cents, 24050);
  assert.equal(r.payer_name, "MARIA DE SOUZA");
  assert.equal(r.is_pix_receipt, true);
  assert.equal(normalizeReceipt({ is_pix_receipt: true, amount_brl: -3 }).amount_cents, null);
  assert.equal(normalizeReceipt({ is_pix_receipt: true, amount_brl: "abc" }).amount_cents, null);
  assert.equal(normalizeReceipt(null).is_pix_receipt, false);
  assert.equal(normalizeReceipt({ is_pix_receipt: "true" }).is_pix_receipt, false, "só booleano verdadeiro vale");
});

test("comprovante: formato da resposta é estrito e todos os campos são obrigatórios", () => {
  assert.equal(RECEIPT_SCHEMA.additionalProperties, false);
  assert.deepEqual([...RECEIPT_SCHEMA.required].sort(), Object.keys(RECEIPT_SCHEMA.properties).sort());
});

test("comprovante: aviso mostra valor e pagador e compara com os pedidos do cliente", () => {
  const receipt = normalizeReceipt({ is_pix_receipt: true, legible: true, amount_brl: 240, payer_name: "Maria Souza", payer_bank: "Nubank", receiver_name: "Dona Antonia", paid_at: "04/12/2026 11:40" });
  const orders = [{ order_number: "DC079", total: "240.00", status: "ready" }, { order_number: "DC070", total: 99, status: "cancelled" }];
  const note = receiptNote(receipt, matchOrders(receipt.amount_cents, orders));
  assert.match(note, /^🧾 Comprovante de Pix lido pela ANA/);
  assert.match(note, /Valor: R\$\s240,00/);
  assert.match(note, /Pagador: Maria Souza · Nubank/);
  assert.match(note, /Bate com o pedido DC079/);
  const diff = receiptNote(receipt, matchOrders(22000, [{ order_number: "DC080", total: 240, status: "new" }]));
  assert.match(diff, /Valor diferente do último pedido do cliente: DC080/);
  const none = receiptNote(receipt, matchOrders(24000, []));
  assert.match(none, /Não achei pedido/);
  const odd = receiptNote(normalizeReceipt({ is_pix_receipt: true, legible: false, is_scheduled: true }), null);
  assert.match(odd, /Valor: não consegui ler/);
  assert.match(odd, /Pagador: não consegui ler/);
  assert.match(odd, /AGENDADO/);
  assert.match(odd, /difícil de ler/);
});

test("comprovante: só lê imagem/PDF novos de cliente ainda sem leitura (e tenta de novo só os pendentes)", () => {
  const now = Date.parse("2026-12-04T15:00:00Z");
  const at = (min) => new Date(now - min * 60000).toISOString();
  const messages = [
    { id: "a", direction: "inbound", message_type: "image", created_at: at(5) },
    { id: "b", direction: "inbound", message_type: "text", created_at: at(5) },
    { id: "c", direction: "outbound", message_type: "image", created_at: at(5) },
    { id: "d", direction: "inbound", message_type: "document", created_at: at(500) },
    { id: "e", direction: "inbound", message_type: "image", created_at: at(5) },
    { id: "f", direction: "inbound", message_type: "image", created_at: at(5) },
    { id: "g", direction: "inbound", message_type: "image", created_at: at(5) },
  ];
  const reads = [{ message_id: "e", status: "not_receipt", attempts: 1 }, { message_id: "f", status: "pending", attempts: 1 }, { message_id: "g", status: "pending", attempts: 3 }];
  assert.deepEqual(pendingCandidates(messages, reads, { now }).map((m) => m.id), ["a", "f"]);
});

test("comprovante: aceita fotos e PDF, ignora o resto", () => {
  assert.equal(mediaKind("image/jpeg").kind, "image");
  assert.equal(mediaKind("application/pdf").kind, "pdf");
  assert.equal(mediaKind("video/mp4"), null);
  assert.equal(mediaKind("image/gif"), null);
});

test("comprovante: função só com a chave interna, não tem login de pessoa e não manda nada ao cliente", () => {
  const fn = read("supabase/functions/whatsapp-pix-receipt-v1/index.ts");
  assert.match(fn, /keysMatch\(req\.headers\.get\("x-alert-key"\), Deno\.env\.get\("ORDER_ALERT_KEY"\)\)/);
  assert.match(fn, /attendance_notes_v1/);
  assert.match(fn, /"input_image"|input_image/);
  assert.match(fn, /input_file/);
  assert.doesNotMatch(fn, /graph\.facebook\.com|sendWhatsApp|whatsapp_outbox/i);
  assert.match(read("supabase/config.toml"), /\[functions\.whatsapp-pix-receipt-v1\]\nverify_jwt = false/);
});

test("comprovante: tabelas só do servidor, agenda por minuto e mensagens antigas não viram aviso", () => {
  const sql = read("supabase/migrations/20261204200000_pix_receipts_v1.sql");
  assert.match(sql, /enable row level security/g);
  assert.match(sql, /revoke all on public\.attendance_notes_v1 from public, anon, authenticated/);
  assert.match(sql, /revoke all on public\.pix_receipt_reads_v1 from public, anon, authenticated/);
  assert.match(sql, /cron\.schedule\('pix-receipt-sweep-v1', '\* \* \* \* \*'/);
  assert.match(sql, /'skipped'/);
  assert.match(sql, /\(related_message_id, kind\);/);
});

test("comprovante: conversa mostra o aviso interno (cartão amarelo) e a API só o devolve a quem pede", () => {
  const admin = read("supabase/functions/site-admin-v1/index.ts");
  assert.match(admin, /input\.include_notes === true/);
  assert.match(admin, /direction: "internal"/);
  const js = read("site/admin/atendimento.js");
  assert.match(js, /include_notes: true/);
  assert.match(js, /if \(message\.direction === "internal"\) return noteHtml\(message\)/);
  assert.match(js, /Só a equipe vê/);
  assert.match(read("site/admin/atendimento.css"), /\.note-card \{/);
});

test("comprovante: só lê imagem de cliente com pedido recente (economiza a leitura) e tem chave no Admin", () => {
  const now = Date.parse("2026-12-04T15:00:00Z");
  const day = 86400000;
  assert.equal(hasRecentOrder([{ created_at: new Date(now - 2 * day).toISOString(), status: "new" }], { now }), true);
  assert.equal(hasRecentOrder([{ created_at: new Date(now - 9 * day).toISOString(), status: "new" }], { now }), false);
  assert.equal(hasRecentOrder([{ created_at: new Date(now - 1 * day).toISOString(), status: "cancelled" }], { now }), false);
  assert.equal(hasRecentOrder([], { now }), false);
  assert.equal(hasRecentOrder(null, { now }), false);
  const fn = read("supabase/functions/whatsapp-pix-receipt-v1/index.ts");
  assert.match(fn, /no_recent_order/);
  assert.match(fn, /feature", "ANA_PIX_RECEIPT"/);
  assert.match(fn, /switch_off/);
  assert.match(read("supabase/functions/_shared/ana-switches-v1.mjs"), /key: 'ANA_PIX_RECEIPT'/);
  const sql = read("supabase/migrations/20261204200000_pix_receipts_v1.sql");
  assert.match(sql, /'ANA_PIX_RECEIPT'\)\);/);
  assert.match(sql, /values \('ANA_PIX_RECEIPT', 'on'\)/);
});
