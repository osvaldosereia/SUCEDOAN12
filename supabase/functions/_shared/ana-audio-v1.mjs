// Transcrição dos áudios que o cliente manda para a ANA.
//
// O áudio é baixado da Meta com o token da loja, enviado à OpenAI só para virar texto e não é guardado aqui.
// Se algo der errado (arquivo grande, sem fala, erro do serviço), a ANA não responde sozinha: encaminha para humano.

import { fetchMetaMediaInfo, fetchMetaMediaResponse } from './whatsapp-meta-media-v1.mjs';

export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
// gpt-transcribe é o modelo atual. Os antigos (gpt-4o-mini-transcribe e whisper-1) saem do ar em 26/02/2027;
// o primeiro fica só como reserva enquanto existir. Datas conferidas em 29/11/2026 na lista de modelos da conta.
export const DEFAULT_TRANSCRIBE_MODEL = 'gpt-transcribe';
export const FALLBACK_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';
export const AUDIO_MIN_CONFIDENCE = 0.9;

const TRANSCRIBE_HINT = 'Conversa de WhatsApp com a Dona Antônia, loja de cestas básicas em Cuiabá e Várzea Grande. Assuntos comuns: pedido, cesta, entrega, pagamento, Pix, endereço, produtos.';

const clean = (value, max = 1500) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function cleanTranscript(value) {
  const text = clean(value, 1500);
  // Sem letras (só reticências, ruídos, símbolos) não é fala aproveitável.
  return /\p{L}{2,}/u.test(text) ? text : '';
}

export function audioMediaId(message) {
  const id = String(message?.metadata?.media?.provider_media_id || '').trim();
  return /^[A-Za-z0-9._:-]{3,240}$/.test(id) ? id : '';
}

async function readBounded(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { error: 'audio_too_large' };
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength > maxBytes ? { error: 'audio_too_large' } : { bytes };
}

export async function transcribeBytes({ apiKey, bytes, model, fetchFn = fetch, timeoutMs = 25000 }) {
  if (!apiKey) return { ok: false, error: 'missing_openai_api_key' };
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'audio/ogg' }), 'audio.ogg');
  form.append('model', model);
  form.append('language', 'pt');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('prompt', TRANSCRIBE_HINT);
  try {
    const response = await fetchFn('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: 'transcription_http_error', status: response.status };
    const text = cleanTranscript(data?.text);
    return text ? { ok: true, text, model } : { ok: false, error: 'transcription_empty' };
  } catch (error) {
    return { ok: false, error: clean(error?.name || 'transcription_request_error', 60) };
  }
}

export async function transcribeInboundAudio({
  message, apiKey, accessToken, graphVersion, model = DEFAULT_TRANSCRIBE_MODEL,
  fetchFn = fetch, mediaInfoFn = fetchMetaMediaInfo, mediaResponseFn = fetchMetaMediaResponse,
}) {
  const mediaId = audioMediaId(message);
  if (!mediaId) return { ok: false, error: 'audio_without_media_id' };
  let bytes;
  try {
    const info = await mediaInfoFn({ accessToken, graphVersion, mediaId, fetchFn });
    if (info.fileSize != null && info.fileSize > MAX_AUDIO_BYTES) return { ok: false, error: 'audio_too_large' };
    const response = await mediaResponseFn({ accessToken, url: info.url, fetchFn });
    const read = await readBounded(response, MAX_AUDIO_BYTES);
    if (read.error) return { ok: false, error: read.error };
    bytes = read.bytes;
  } catch (error) {
    return { ok: false, error: clean(error?.message || 'audio_download_failed', 80) };
  }
  if (!bytes.byteLength) return { ok: false, error: 'audio_empty' };
  let result = await transcribeBytes({ apiKey, bytes, model, fetchFn });
  // Se o modelo escolhido não existir ou não estiver liberado na conta, tenta o modelo clássico.
  if (!result.ok && [400, 403, 404].includes(result.status) && model !== FALLBACK_TRANSCRIBE_MODEL) {
    result = await transcribeBytes({ apiKey, bytes, model: FALLBACK_TRANSCRIBE_MODEL, fetchFn });
  }
  return result;
}
