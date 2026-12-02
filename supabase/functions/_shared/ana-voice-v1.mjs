// Resposta da ANA em áudio (mensagem de voz do WhatsApp).
//
// Regras:
// - só responde em áudio quem mandou áudio, e só se a chave ANA_VOICE permitir ('off' padrão, 'test' só números de teste, 'on' todos);
// - dado importante (valor, data, Pix, código, link) vai SEMPRE também por texto, para o cliente poder copiar/conferir;
// - qualquer falha na voz volta para o texto: a resposta nunca se perde.
//
// Modelo: gpt-audio-1.5 (voz masculina "cedar" por padrão, formato opus; a voz pode ser trocada no Admin). Datas de desligamento conferidas em 29/11/2026; ver docs/ana-modelos-openai.md.

export const DEFAULT_VOICE_MODEL = 'gpt-audio-1.5';
export const DEFAULT_VOICE_NAME = 'cedar';
// Vozes masculinas oferecidas no Admin (o sistema aceita também as femininas/neutras, mas aqui só estas).
export const MALE_VOICES = [
  { key: 'cedar', label: 'Cedar', hint: 'Natural e calorosa. A mais próxima de uma pessoa de verdade.' },
  { key: 'ash', label: 'Ash', hint: 'Calma e um pouco mais grave.' },
  { key: 'echo', label: 'Echo', hint: 'Clara e firme, tom de profissional.' },
  { key: 'verse', label: 'Verse', hint: 'Expressiva e mais animada.' },
  { key: 'ballad', label: 'Ballad', hint: 'Suave e mais lenta.' },
];
export const VOICE_SAMPLE_TEXT = 'Olá! Que bom falar com você. Para ver o catálogo e fazer o seu pedido, é só acessar o nosso site. Se precisar de ajuda, pode me chamar por aqui.';
export const MAX_SPOKEN_CHARS = 600;
export const MAX_VOICE_BYTES = 2 * 1024 * 1024;

const clean = (value, max = 120) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const VOICES = new Set(['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);

export function voiceName(value) {
  const name = String(value ?? '').trim().toLowerCase();
  return VOICES.has(name) ? name : DEFAULT_VOICE_NAME;
}

export function voiceMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}

const digitsOf = (value) => String(value ?? '').replace(/\D/g, '');

// Lista de números de teste (segredo ANA_VOICE_TEST_NUMBERS, separados por vírgula). Compara pelos 8 últimos dígitos,
// que independem do 55, do DDD e do nono dígito.
export function isTestNumber(phone, list) {
  const tail = digitsOf(phone).slice(-8);
  if (tail.length < 8) return false;
  return String(list ?? '').split(/[,;\s]+/).map((item) => digitsOf(item).slice(-8)).filter((item) => item.length === 8).includes(tail);
}

export function voiceAllowed({ mode, phone, testNumbers }) {
  const current = voiceMode(mode);
  if (current === 'on') return true;
  if (current === 'test') return isTestNumber(phone, testNumbers);
  return false;
}

// Texto curto, sem lista longa, cabe bem em áudio.
export function canSpeak(text) {
  const value = String(text ?? '').trim();
  return value.length >= 2 && value.length <= MAX_SPOKEN_CHARS;
}

// Dados que o cliente precisa ler/copiar: números, valores, links, Pix, e-mail.
export function needsTextCompanion(text) {
  const value = String(text ?? '');
  return /\d/.test(value) || /https?:\/\/|www\.|@/i.test(value) || /\bpix\b/i.test(value) || /R\$/.test(value);
}

export function narrationInput(text) {
  return 'Leia em voz alta, em português do Brasil, exatamente o texto abaixo, como um atendente brasileiro de verdade conversando pelo WhatsApp: '
    + 'tom descontraído, caloroso e simpático, ritmo normal de conversa com pequenas pausas naturais, sem voz de locutor e sem exagerar na animação. '
    + 'Não leia pontuação nem símbolos. Não acrescente nem remova nada e não responda ao conteúdo.\n\n<texto>\n' + String(text ?? '').trim() + '\n</texto>';
}

export function isOggOpus(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength > 64
    && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
}

function base64ToBytes(value) {
  const raw = atob(String(value ?? ''));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

export async function synthesizeVoice({ apiKey, text, model = DEFAULT_VOICE_MODEL, voice = DEFAULT_VOICE_NAME, fetchFn = fetch, timeoutMs = 30000 }) {
  if (!apiKey) return { ok: false, error: 'missing_openai_api_key' };
  if (!canSpeak(text)) return { ok: false, error: 'voice_text_not_speakable' };
  try {
    const response = await fetchFn('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        modalities: ['text', 'audio'],
        audio: { voice: voiceName(voice), format: 'opus' },
        messages: [{ role: 'user', content: narrationInput(text) }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: 'voice_http_error', status: response.status };
    const encoded = data?.choices?.[0]?.message?.audio?.data;
    if (!encoded) return { ok: false, error: 'voice_empty' };
    const bytes = base64ToBytes(encoded);
    if (!isOggOpus(bytes)) return { ok: false, error: 'voice_not_ogg' };
    if (bytes.byteLength > MAX_VOICE_BYTES) return { ok: false, error: 'voice_too_large' };
    return { ok: true, bytes, model, voice: voiceName(voice) };
  } catch (error) {
    return { ok: false, error: clean(error?.name || 'voice_request_error', 60) };
  }
}

// Exemplo de voz para o Admin (mp3 toca em qualquer navegador). Devolve o áudio em base64.
export async function synthesizeSample({ apiKey, voice, text = VOICE_SAMPLE_TEXT, model = DEFAULT_VOICE_MODEL, fetchFn = fetch, timeoutMs = 30000 }) {
  if (!apiKey) return { ok: false, error: 'missing_openai_api_key' };
  try {
    const response = await fetchFn('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, modalities: ['text', 'audio'], audio: { voice: voiceName(voice), format: 'mp3' }, messages: [{ role: 'user', content: narrationInput(text) }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: 'voice_http_error', status: response.status };
    const encoded = data?.choices?.[0]?.message?.audio?.data;
    if (!encoded) return { ok: false, error: 'voice_empty' };
    return { ok: true, audio_base64: String(encoded), voice: voiceName(voice) };
  } catch (error) {
    return { ok: false, error: clean(error?.name || 'voice_request_error', 60) };
  }
}
