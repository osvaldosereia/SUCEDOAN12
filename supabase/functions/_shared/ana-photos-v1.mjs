// Fotos das cestas enviadas pela ANA.
//
// As fotos são as MESMAS que o site mostra (JPEG leve em /site/assets/cestas/). O WhatsApp só aceita foto JPEG ou PNG
// (não aceita WebP nem AVIF), por isso usamos esses arquivos e não as imagens do cadastro do catálogo.
// Liberação: ANA_PHOTOS = off (padrão) | test (só ANA_PHOTOS_TEST_NUMBERS) | on.

import { isTestNumber } from './ana-voice-v1.mjs';

export const PHOTO_BASE_URL = 'https://donaantonia.com.br/site/assets/cestas-wa/';
export const PHOTO_KEYS = ['economica', 'mini', 'pequena', 'media', 'grande'];
export const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;
const CACHE_MS = 10 * 60_000;
const cache = new Map();

export function photosMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}

export function photosAllowed({ mode, phone, testNumbers }) {
  const current = photosMode(mode);
  if (current === 'on') return true;
  if (current === 'test') return isTestNumber(phone, testNumbers);
  return false;
}

export function basketPhotoUrl(key) {
  const safe = String(key ?? '').toLowerCase();
  return PHOTO_KEYS.includes(safe) ? `${PHOTO_BASE_URL}cesta-${safe}.jpg` : '';
}

const norm = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// "me manda a foto da cesta grande" → { wants: true, key: 'grande' }; "tem foto das cestas?" → { wants: true, key: null }
export function photoRequest(text) {
  const value = norm(text);
  if (!/\b(foto|fotos|imagem|imagens|fotografia|figura)\b/.test(value)) return { wants: false, key: null };
  if (!/\b(cesta|cestas|basica|basicas|kit|kits|economica|mini|pequena|media|grande)\b/.test(value)) return { wants: false, key: null };
  const key = PHOTO_KEYS.find((candidate) => new RegExp(`\\b${candidate}\\b`).test(value)) || null;
  return { wants: true, key };
}

// "qual o valor das cestas?", "tem kits promocionais?", "quanto custa a cesta grande" → { wants: true, key } e a ANA abre a lista
// de cestas com preço (em vez de só mandar o link). Perguntas de pedido, entrega, pagamento ou cancelamento ficam de fora:
// essas seguem para as respostas prontas e para a equipe.
export function basketBrowseRequest(text) {
  const value = norm(text).replace(/[^a-z0-9 ]+/g, ' ');
  if (!/\b(cesta|cestas|basica|basicas|kit|kits|economica|mini|pequena|media|grande)\b/.test(value)) return { wants: false, key: null };
  if (/\b(pedido|pedidos|pedir|comprar|compra|entrega|entregar|entregue|entregador|horario|atras\w*|cancel\w*|alterar|trocar|pix|pagar|pagamento|pago|paguei|cartao|boleto|reclam\w*|errad\w*|faltou|devol\w*)\b/.test(value)) return { wants: false, key: null };
  if (!/\b(valor|valores|preco|precos|quanto|custa|custam|sai|fica|tabela|promocao|promocoes|promocional|promocionais|oferta|ofertas|catalogo|link|site|quais|vende|vendem|modelo|modelos|opcao|opcoes|tem)\b/.test(value)) return { wants: false, key: null };
  const key = PHOTO_KEYS.find((candidate) => new RegExp(`\\b${candidate}\\b`).test(value)) || null;
  return { wants: true, key };
}

export async function fetchBasketPhoto({ key, fetchFn = fetch, now = Date.now(), timeoutMs = 8000 } = {}) {
  const url = basketPhotoUrl(key);
  if (!url) return null;
  const hit = cache.get(url);
  if (hit && now - hit.at < CACHE_MS) return hit.bytes;
  try {
    const response = await fetchFn(url, { headers: { Accept: 'image/jpeg' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || !String(response.headers?.get?.('content-type') || '').toLowerCase().startsWith('image/jpeg')) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    // JPEG de verdade (começa com FF D8 FF) e dentro do limite
    if (bytes.byteLength < 100 || bytes.byteLength > MAX_PHOTO_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
    cache.set(url, { at: now, bytes });
    return bytes;
  } catch (_) {
    return null;
  }
}

export function resetPhotoCache() {
  cache.clear();
}

export function photoCaption(basket) {
  const name = String(basket?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const price = String(basket?.price ?? '').replace(/\s+/g, ' ').trim().slice(0, 20);
  return [name ? `Cesta ${name}` : '', price].filter(Boolean).join(' – ');
}
