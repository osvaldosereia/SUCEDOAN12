// Dicas do endereço (texto e áudio curto) escritas pelo entregador.
export const NOTE_MAX_CHARS = 300;
export const AUDIO_MAX_SECONDS = 30;
export const AUDIO_MAX_BYTES = 700 * 1024;        // 30 s a 32 kbps pesa ~120 KB; sobra folga para iPhone
export const AUDIO_KEEP_PER_ADDRESS = 3;
export const TEXT_KEEP_PER_ADDRESS = 5;
const AUDIO_TYPES = new Map([
  ["audio/webm", "webm"], ["audio/ogg", "ogg"], ["audio/mp4", "m4a"], ["audio/aac", "aac"], ["audio/mpeg", "mp3"], ["audio/x-m4a", "m4a"],
]);

export function validateNoteText(value) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) throw new Error("note_text_required");
  if (text.length > NOTE_MAX_CHARS) throw new Error("note_text_too_long");
  return text;
}

export function validateNoteAudio(file, durationSeconds) {
  const base = String(file?.type ?? "").split(";")[0].trim().toLowerCase();
  const extension = AUDIO_TYPES.get(base);
  if (!extension) throw new Error("note_audio_type_invalid");
  const sizeBytes = Number(file?.size);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) throw new Error("note_audio_empty");
  if (sizeBytes > AUDIO_MAX_BYTES) throw new Error("note_audio_too_large");
  const duration = Math.round(Number(durationSeconds));
  if (!Number.isFinite(duration) || duration < 1) throw new Error("note_audio_duration_invalid");
  return { contentType: base, extension, sizeBytes, durationSeconds: Math.min(duration, AUDIO_MAX_SECONDS + 5) };
}

// Linhas de um endereço, da mais nova para a mais antiga: quais passam do limite e devem ser apagadas.
export function notesToPrune(rows, { audioKeep = AUDIO_KEEP_PER_ADDRESS, textKeep = TEXT_KEEP_PER_ADDRESS } = {}) {
  const sorted = [...(Array.isArray(rows) ? rows : [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const counts = { audio: 0, text: 0 };
  const drop = [];
  for (const row of sorted) {
    const kind = row.kind === "audio" ? "audio" : "text";
    counts[kind] += 1;
    if (counts[kind] > (kind === "audio" ? audioKeep : textKeep)) drop.push(row);
  }
  return drop;
}
