import assert from "node:assert/strict";
import test from "node:test";
import { notesToPrune, validateNoteAudio, validateNoteText } from "../supabase/functions/_shared/delivery-address-notes-v1.mjs";

test("texto da dica: limpa espaços, exige conteúdo e limita a 300 caracteres", () => {
  assert.equal(validateNoteText("  Portão   azul \n ao lado da padaria "), "Portão azul ao lado da padaria");
  assert.throws(() => validateNoteText("   "), /note_text_required/);
  assert.throws(() => validateNoteText("a".repeat(301)), /note_text_too_long/);
});

test("áudio da dica: tipos de celular aceitos, até 700 KB e duração informada", () => {
  const file = (type, size) => ({ type, size });
  assert.deepEqual(validateNoteAudio(file("audio/webm;codecs=opus", 90000), 22.4), { contentType: "audio/webm", extension: "webm", sizeBytes: 90000, durationSeconds: 22 });
  assert.equal(validateNoteAudio(file("audio/mp4", 120000), 30).extension, "m4a");
  assert.throws(() => validateNoteAudio(file("video/mp4", 1000), 5), /note_audio_type_invalid/);
  assert.throws(() => validateNoteAudio(file("audio/webm", 0), 5), /note_audio_empty/);
  assert.throws(() => validateNoteAudio(file("audio/webm", 800 * 1024), 5), /note_audio_too_large/);
  assert.throws(() => validateNoteAudio(file("audio/webm", 1000), 0), /note_audio_duration_invalid/);
});

test("guarda os 3 áudios e as 5 dicas escritas mais recentes por endereço", () => {
  const at = (n) => new Date(Date.UTC(2026, 11, 1, 12, n)).toISOString();
  const rows = [
    ...[1, 2, 3, 4, 5].map((n) => ({ id: "a" + n, kind: "audio", created_at: at(n) })),
    ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: "t" + n, kind: "text", created_at: at(n) })),
  ];
  const dropped = notesToPrune(rows).map((row) => row.id).sort();
  assert.deepEqual(dropped, ["a1", "a2", "t1", "t2"]);
});

import { readFileSync } from "node:fs";
test("servidor e app: dicas do endereço (texto e áudio) ligadas ao endereço do cliente", () => {
  const server = readFileSync("supabase/functions/delivery-ops-v1/index.ts", "utf8");
  const app = readFileSync("site/entregador/driver.js", "utf8");
  for (const action of ["driver_note_save", "driver_note_audio", "driver_note_delete"]) {
    assert.match(server, new RegExp(`action === "${action}"`));
    assert.match(server, new RegExp(`"${action}"`));
  }
  assert.match(server, /"driver_note_audio"\]\.includes\(clean\(input\.action, 48\)\)/);
  assert.match(server, /address_notes: notesByAddress\.get\(addressId\)/);
  assert.match(app, /Dicas do endereço/);
  assert.match(app, /audioBitsPerSecond: 32000/);
  assert.match(app, /AUDIO_MAX_SECONDS = 30/);
  assert.match(readFileSync("site/admin/delivery-admin.js", "utf8"), /Dicas do entregador/);
});
