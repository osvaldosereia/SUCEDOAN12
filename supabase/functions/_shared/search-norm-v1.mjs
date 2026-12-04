// Busca do Admin sem diferenciar maiúscula, minúscula nem acento.
// A regra é a mesma da função norm_search do banco: o texto digitado é normalizado aqui e comparado
// com a coluna search_norm (gerada pelo banco já normalizada) usando ilike.

export function normalizeSearchText(value) {
  return String(value == null ? "" : value)
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/\s+/g, " ").trim();
}

// Palavras da busca, sem os caracteres que têm sentido especial no filtro do PostgREST/LIKE.
export function searchTerms(value, max = 6) {
  return normalizeSearchText(value)
    .replace(/[,%()*"'\\_:;]/g, " ")
    .split(" ")
    .filter(Boolean)
    .slice(0, max);
}

// Cada palavra precisa aparecer em algum lugar do cadastro (e, não importa a ordem em que foram digitadas).
export function applyNormalizedSearch(query, value, column = "search_norm") {
  let next = query;
  for (const term of searchTerms(value)) next = next.ilike(column, "%" + term + "%");
  return next;
}
