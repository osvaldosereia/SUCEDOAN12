// Preço e disponibilidade das cestas para a ANA responder "quanto custa a cesta grande?" sem inventar nada.
//
// Fonte: a mesma consulta pública que monta a vitrine do site (storefront-v2, ação home_catalog_cards), ou seja,
// o valor digitado no Admin e a disponibilidade que o cliente enxerga no site.
// Só entram nome, preço e se há disponibilidade (a quantidade em estoque não sai). Qualquer erro devolve lista vazia:
// a ANA então volta a encaminhar perguntas de preço para a equipe.

const clean = (value, max = 60) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const CACHE_MS = 60_000;
const MAX_BASKETS = 8;
let cache = { at: 0, key: '', data: [] };

export function formatBrl(cents) {
  const value = Number(cents);
  if (!Number.isSafeInteger(value) || value <= 0) return '';
  return (value / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function summarizeBasketCatalog(payload) {
  const rows = Array.isArray(payload?.baskets) ? payload.baskets : [];
  return rows.slice(0, MAX_BASKETS).map((row) => ({
    id: /^[0-9a-f-]{36}$/i.test(String(row?.id ?? '')) ? String(row.id) : '',
    key: /^[a-z0-9_-]{2,30}$/.test(String(row?.size_key ?? '')) ? String(row.size_key) : '',
    name: clean(row?.name, 40),
    price: formatBrl(row?.display_price_cents),
    price_cents: Number.isSafeInteger(row?.display_price_cents) ? row.display_price_cents : 0,
    available: Number(row?.stock_quantity) > 0,
  })).filter((row) => row.name && row.price);
}

const norm = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Só vale a pena consultar o catálogo quando a conversa fala de preço, cesta ou disponibilidade.
export function mentionsBasketOrPrice(text) {
  return /\b(preco|precos|valor|valores|quanto|custa|custam|estoque|disponivel|disponibilidade|cesta|cestas|economica|mini|pequena|media|grande|kit|kits)\b/.test(norm(text));
}

export async function fetchBasketCatalog({ baseUrl, fetchFn = fetch, now = Date.now(), timeoutMs = 5000 } = {}) {
  const origin = String(baseUrl ?? '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin)) return [];
  if (cache.key === origin && now - cache.at < CACHE_MS && cache.data.length) return cache.data;
  try {
    const response = await fetchFn(`${origin}/functions/v1/storefront-v2?action=home_catalog_cards`, {
      method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return [];
    const data = summarizeBasketCatalog(await response.json());
    if (data.length) cache = { at: now, key: origin, data };
    return data;
  } catch (_) {
    return [];
  }
}

export function resetBasketCatalogCache() {
  cache = { at: 0, key: '', data: [] };
}
