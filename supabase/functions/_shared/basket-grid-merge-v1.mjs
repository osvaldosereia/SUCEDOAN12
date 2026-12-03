// Mescla por sessão da grade de cestas.
//
// O Admin carrega a grade com uma "versão" de cada sessão e de cada preço. Ao salvar,
// ele envia a grade inteira junto com essas versões. O servidor compara três estados:
// o que o operador carregou (base), o que está no banco agora (atual) e o que ele enviou.
//
// - Sessão que só o operador mudou: vale a do operador.
// - Sessão que só outra pessoa mudou: vale a do banco (a edição alheia é preservada).
// - Sessão que os dois mudaram de jeitos diferentes: conflito, nada é gravado.
//
// Assim duas pessoas podem editar sessões diferentes ao mesmo tempo sem uma apagar a outra.

function fnv1a(text, seed) {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function hashText(text) {
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01234567);
}

function lowerId(value) {
  return String(value ?? "").trim().toLowerCase();
}

function quantityOf(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

// A versão ignora cestas com quantidade zero: criar uma cesta nova não muda a versão
// das sessões em que ela ainda não tem nada. O corredor da sessão e o papel de cada
// produto no site ("leve" ou "oculto"; "troca" é o padrão) e o substituto de cada produto também entram na versão.
export function basketGridTypeVersion(type) {
  const title = String(type?.title ?? "").trim();
  const options = (Array.isArray(type?.options) ? type.options : []).map((option) => {
    const quantities = Object.entries(option?.quantities || {})
      .map(([basketId, quantity]) => [lowerId(basketId), quantityOf(quantity)])
      .filter(([, quantity]) => quantity !== 0)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([basketId, quantity]) => basketId + "=" + quantity)
      .join(",");
    const role = String(option?.metadata?.site_role || "");
    const substitute = lowerId(option?.metadata?.substitute_product_id);
    return lowerId(option?.product_id) + ":" + quantities + (role && role !== "troca" ? "#" + role : "") + (substitute ? ">" + substitute : "");
  });
  const aisle = String(type?.aisle_key ?? "").trim();
  return hashText(title + "|" + options.join(";") + (aisle ? "|aisle=" + aisle : ""));
}

export function basketGridPriceVersion(priceCents) {
  return String(Math.round(quantityOf(priceCents)));
}

// current: { types: [{ id, title, options: [{ product_id, metadata, quantities }] }], baskets: [{ id, name, default_price_cents }] }
// submitted: { types: [...mesma forma, id pode faltar em sessão nova], basket_prices: { basketId: cents } }
// base: { type_versions: { typeId: versão }, basket_price_versions: { basketId: versão } }
export function mergeBasketGrid(current, submitted, base) {
  const currentTypes = Array.isArray(current?.types) ? current.types : [];
  const submittedTypes = Array.isArray(submitted?.types) ? submitted.types : [];
  const baseTypeVersions = new Map(Object.entries(base?.type_versions || {}).map(([id, version]) => [lowerId(id), String(version)]));
  const basePriceVersions = new Map(Object.entries(base?.basket_price_versions || {}).map(([id, version]) => [lowerId(id), String(version)]));
  const currentById = new Map(currentTypes.map((type) => [lowerId(type.id), type]));
  const currentBaskets = Array.isArray(current?.baskets) ? current.baskets : [];

  const conflicts = [];
  const changedTitles = [];
  const types = [];
  const submittedIds = new Set();
  let keptRemote = 0;

  const fillQuantities = (type, fallbackType) => ({
    ...type,
    options: (type.options || []).map((option) => {
      const fallback = (fallbackType?.options || []).find((item) => lowerId(item.product_id) === lowerId(option.product_id));
      const quantities = {};
      for (const basket of currentBaskets) {
        const basketId = String(basket.id);
        const raw = option.quantities || {};
        const own = raw[basketId] ?? raw[lowerId(basketId)];
        quantities[basketId] = own ?? fallback?.quantities?.[basketId] ?? fallback?.quantities?.[lowerId(basketId)] ?? 0;
      }
      return { product_id: option.product_id, metadata: option.metadata || {}, quantities };
    }),
  });
  const plain = (type) => ({ id: type.id, session_id: type.session_id || type.id, title: type.title, aisle_key: type.aisle_key, options: type.options || [] });

  for (const type of submittedTypes) {
    const id = lowerId(type?.id);
    if (!id) {
      types.push(fillQuantities(plain(type), null));
      changedTitles.push(String(type?.title || "Nova sessão"));
      continue;
    }
    submittedIds.add(id);
    const remote = currentById.get(id);
    const baseVersion = baseTypeVersions.get(id);
    const mineVersion = basketGridTypeVersion(type);
    if (!remote) {
      if (baseVersion != null && mineVersion === baseVersion) continue; // outra pessoa excluiu e eu não mexi
      if (baseVersion != null) {
        conflicts.push({ kind: "session", id: type.id, title: String(type.title || "sem título"), reason: "removed_remotely" });
        continue;
      }
      types.push(fillQuantities(plain(type), null)); // sessão restaurada do histórico
      changedTitles.push(String(type.title || "sessão"));
      continue;
    }
    const remoteVersion = basketGridTypeVersion(remote);
    if (baseVersion == null || remoteVersion === baseVersion || mineVersion === remoteVersion) {
      if (mineVersion !== remoteVersion) changedTitles.push(String(type.title || remote.title || "sessão"));
      types.push(fillQuantities(plain({ ...type, session_id: type.session_id || remote.session_id }), remote));
      continue;
    }
    if (mineVersion === baseVersion) {
      keptRemote += 1;
      types.push(fillQuantities(plain(remote), remote));
      continue;
    }
    conflicts.push({ kind: "session", id: type.id, title: String(type.title || remote.title || "sem título"), reason: "changed_remotely" });
  }

  for (const remote of currentTypes) {
    const id = lowerId(remote.id);
    if (submittedIds.has(id)) continue;
    const baseVersion = baseTypeVersions.get(id);
    if (baseVersion == null) {
      keptRemote += 1;
      types.push(fillQuantities(plain(remote), remote)); // sessão criada por outra pessoa
      continue;
    }
    if (basketGridTypeVersion(remote) === baseVersion) {
      changedTitles.push(String(remote.title || "sessão") + " (excluída)");
      continue; // eu excluí e ninguém mexeu
    }
    conflicts.push({ kind: "session", id: remote.id, title: String(remote.title || "sem título"), reason: "deleted_but_changed_remotely" });
  }

  const submittedPrices = submitted?.basket_prices && typeof submitted.basket_prices === "object" ? submitted.basket_prices : {};
  const basketPrices = {};
  for (const basket of currentBaskets) {
    const basketId = String(basket.id);
    const remotePrice = Math.round(quantityOf(basket.default_price_cents));
    const rawMine = submittedPrices[basketId] ?? submittedPrices[lowerId(basketId)];
    if (rawMine == null) { basketPrices[basketId] = remotePrice; continue; }
    const baseVersion = basePriceVersions.get(lowerId(basketId));
    const mineVersion = basketGridPriceVersion(rawMine);
    const remoteVersion = basketGridPriceVersion(remotePrice);
    if (baseVersion == null || remoteVersion === baseVersion || mineVersion === remoteVersion) {
      basketPrices[basketId] = rawMine;
    } else if (mineVersion === baseVersion) {
      basketPrices[basketId] = remotePrice;
      keptRemote += 1;
    } else {
      conflicts.push({ kind: "price", id: basketId, title: String(basket.name || "cesta"), reason: "changed_remotely" });
    }
  }

  return { types, basket_prices: basketPrices, conflicts, kept_remote: keptRemote, changed_titles: changedTitles };
}

// Lista o que mudou entre duas grades, para o histórico.
export function basketGridChangedTitles(before, after) {
  const beforeById = new Map((before?.types || []).map((type) => [lowerId(type.id), type]));
  const afterIds = new Set();
  const titles = [];
  for (const type of after?.types || []) {
    const id = lowerId(type.id);
    afterIds.add(id);
    const previous = beforeById.get(id);
    if (!previous) titles.push(String(type.title || "sessão") + " (nova)");
    else if (basketGridTypeVersion(previous) !== basketGridTypeVersion(type)) titles.push(String(type.title || "sessão"));
  }
  for (const type of before?.types || []) {
    if (!afterIds.has(lowerId(type.id))) titles.push(String(type.title || "sessão") + " (excluída)");
  }
  return titles;
}
