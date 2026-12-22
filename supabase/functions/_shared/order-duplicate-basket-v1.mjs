// Ao salvar a grade de cestas no Admin, as posições da cesta são recriadas com ids novos.
// Um pedido antigo guarda os ids da época; aqui os mesmos produtos são encaixados nas posições de hoje.

const text = (value) => String(value ?? "").trim().toLowerCase();

function chosenProducts(component) {
  const options = Array.isArray(component?.options) && component.options.length ? component.options : [component];
  return options
    .map((option) => ({ product_id: text(option?.product_id), quantity: Math.round(Number(option?.quantity || 0)) }))
    .filter((option) => option.product_id && option.quantity > 0);
}

// Só há troca automática entre produtos do mesmo tipo. O que não está aqui fica para o operador substituir.
const TYPES = [
  ["molho_salada", /^(oruam )?molho (para )?salada/],
  ["molho_tomate", /^molho de tomate/],
  ["extrato_tomate", /^extrato de tomate/],
  ["miojo", /^mac\w* (inst|lamen)/],
  ["lasanha", /^lasanha/],
  ["macarrao", /^macarrao/],
  ["arroz", /^arroz/],
  ["feijao_preto", /^feijao preto/],
  ["feijao_carioca", /^feijao carioca/],
  ["oleo_soja", /^oleo de soja/],
  ["azeite", /^azeite/],
  ["acucar", /^acucar/],
  ["cafe", /^cafe(?!.*capsula)/],
  ["leite_po", /^leite em po/],
  ["leite_condensado", /^leite condensado/],
  ["farinha_trigo", /^farinha de trigo/],
  ["flocao", /^(flocao|farinha de milho floca)/],
  ["mistura_bolo", /^mist\w* (para )?bolo/],
  ["biscoito_salgado", /^(biscoito|bolacha).*(agua e sal|cream cracker|salt)/],
  ["biscoito_wafer", /^biscoito wafer/],
  ["biscoito_recheado", /^biscoito recheado/],
  ["biscoito_doce", /^(biscoito(?! salgado)|rosquinha|bolacha)/],
  ["suco_po", /^(suco|refresco) em po/],
  ["milho_verde", /^milho verde/],
  ["sardinha", /^sardinha/],
  ["sal", /^sal (cristal|refinado|iodado)/],
  ["tempero_completo", /^tempero completo/],
  ["ovo", /^ovo/],
  ["sabonete_barra", /^sabonete(?!.*(liquido|refil))/],
  ["creme_dental", /^creme dental/],
  ["papel_higienico", /^papel higienico/],
  ["sabao_po", /^(sabao|lava.roupas?) em po/],
  ["sabao_barra", /^(minuano )?sabao (em )?barra/],
  ["amaciante", /^amaciante/],
  ["agua_sanitaria", /^agua sanit/],
  ["desinfetante", /^desinfetante/],
  ["detergente", /^detergente/],
  ["esponja_aco", /^esponja de aco/],
];
// Diferenças que o cliente percebe: integral, sem glúten, infantil... precisam ser iguais nos dois produtos.
const TRAITS = [/integral/, /gluten|arroz e /, /infantil|baby|kids/, /parboilizado/, /concentrado/, /folha dupla/, /sensitive/];

const plain = (value) => text(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");

export function productType(name) {
  const value = plain(name);
  return TYPES.find(([, pattern]) => pattern.test(value))?.[0] || "";
}

function productSize(name) {
  const value = plain(name);
  if (/^papel higienico/.test(value)) {
    const rolls = value.match(/(\d+) ?(rolos|un\b)/);
    return rolls ? { kind: "rolls", amount: Number(rolls[1]) } : null;
  }
  const found = value.match(/(\d+(?:[.,]\d+)?) ?(kg|g|ml|litros?|l)\b/);
  if (!found) return null;
  const amount = Number(found[1].replace(",", "."));
  const big = found[2] === "kg" || found[2].startsWith("l");
  return { kind: found[2].endsWith("g") ? "g" : "ml", amount: big ? amount * 1000 : amount };
}

export function compatibleProducts(oldProduct, candidate) {
  const type = productType(oldProduct?.name);
  if (!type || type !== productType(candidate?.name)) return false;
  const before = plain(oldProduct.name);
  const after = plain(candidate.name);
  if (TRAITS.some((trait) => trait.test(before) !== trait.test(after))) return false;
  const oldSize = productSize(oldProduct.name);
  const newSize = productSize(candidate.name);
  if (oldSize && newSize) {
    const ratio = newSize.amount / oldSize.amount;
    if (oldSize.kind !== newSize.kind || ratio < 0.7 || ratio > 1.4) return false;
  }
  const oldPrice = Number(oldProduct.effective_price_cents || 0);
  const newPrice = Number(candidate.effective_price_cents || 0);
  return newPrice > 0 && (!oldPrice || newPrice <= oldPrice * 1.5);
}

function similarity(a, b) {
  const words = new Set(plain(a).split(/[^a-z0-9]+/).filter((word) => word.length > 2));
  return plain(b).split(/[^a-z0-9]+/).filter((word) => words.has(word)).length;
}

/**
 * row: linha "basket_mold" do pedido antigo.
 * positions: posições atuais, em ordem, [{ id, options: [{ product_id, base }] }] (options em ordem; base = quantidade padrão).
 * products: Map(product_id -> { name, sellable_stock, effective_price_cents }).
 * demand: Map(product_id -> quantidade já usada no pedido novo); é atualizado aqui.
 * Retorna { row, loose, swaps }: a linha adaptada, os produtos que ficaram fora da cesta (como avulsos)
 * e as trocas feitas por produto compatível.
 */
export function remapBasketRow(row, positions, products = new Map(), demand = new Map()) {
  const components = Array.isArray(row?.components) ? row.components : [];
  const current = (positions || []).map((position) => ({
    id: text(position.id),
    options: (position.options || []).map((option) => ({ product_id: text(option.product_id), base: Number(option.base || 0) })),
  }));
  if (!components.length || !current.length || current.some((position) => !position.options.length)) return { row, loose: [], swaps: [] };

  const rowQuantity = Math.max(1, Math.round(Number(row.qty || 1)));
  const selected = new Map(current.map((position) => [position.id, new Map()]));
  const loose = new Map();
  const swaps = [];
  const add = (bucket, id, quantity) => bucket.set(id, (bucket.get(id) || 0) + quantity);
  const available = (id, quantity) => Number(products.get(id)?.sellable_stock || 0) >= (demand.get(id) || 0) + quantity * rowQuantity;
  const missing = [];

  // Primeiro os produtos que continuam disponíveis; as trocas usam só o estoque que sobrar.
  for (const component of components) {
    for (const { product_id, quantity } of chosenProducts(component)) {
      if (!available(product_id, quantity)) { missing.push({ product_id, quantity }); continue; }
      const accepts = current.filter((position) => position.options.some((option) => option.product_id === product_id));
      const target = accepts.find((position) => position.id === text(component?.position_id)) || accepts[0];
      add(target ? selected.get(target.id) : loose, product_id, quantity);
      add(demand, product_id, quantity * rowQuantity);
    }
  }
  for (const { product_id, quantity } of missing) {
    const old = products.get(product_id);
    const best = !old ? null : current
      .flatMap((position) => position.options.map((option) => ({ ...option, position_id: position.id, product: products.get(option.product_id) })))
      .filter((option) => option.product_id !== product_id && option.product
        && available(option.product_id, quantity) && compatibleProducts(old, option.product))
      .sort((a, b) => Number(b.base > 0) - Number(a.base > 0)
        || similarity(old.name, b.product.name) - similarity(old.name, a.product.name))[0];
    if (!best) { add(loose, product_id, quantity); continue; }
    add(selected.get(best.position_id), best.product_id, quantity);
    add(demand, best.product_id, quantity * rowQuantity);
    swaps.push({ replaced: old.name, by: best.product.name, quantity: quantity * rowQuantity });
  }

  const nextComponents = current.map((position) => {
    const options = [...selected.get(position.id)].map(([product_id, quantity]) => ({ product_id, quantity }));
    // Posição que o cliente não levou: entra com zero, para não acrescentar produto ao pedido.
    if (!options.length) options.push({ product_id: position.options[0].product_id, quantity: 0 });
    return {
      position_id: position.id,
      product_id: options[0].product_id,
      quantity: options.reduce((sum, option) => sum + option.quantity, 0),
      options,
    };
  });
  return {
    row: { ...row, components: nextComponents },
    loose: [...loose].map(([id, quantity]) => ({ id, qty: quantity * rowQuantity, type: "product" })),
    swaps,
  };
}

/**
 * Pedido editado no Admin: a lista original do checkout ficou velha. Monta a lista a partir dos itens gravados,
 * para que duplicar repita o que foi vendido de fato. O encaixe nas posições atuais fica com remapBasketRow.
 */
export function cartFromOrderItems(cart, items) {
  const kind = (item) => String(item?.metadata?.history_kind || "product");
  const rows = [];
  const loose = new Map();
  const addLoose = (id, qty) => { if (id && qty > 0) loose.set(id, (loose.get(id) || 0) + qty); };
  const baskets = new Map();
  for (const row of cart) if (row?.type === "basket_mold") {
    const id = text(row.id);
    const known = baskets.get(id);
    baskets.set(id, { row: known?.row || row, qty: (known?.qty || 0) + Math.max(1, Math.round(Number(row.qty || 1))) });
  }
  const byBasket = new Map();
  for (const item of items) {
    const quantity = Math.round(Number(item?.quantity || 0));
    const id = text(item?.product_id);
    if (kind(item) === "product") addLoose(id, quantity);
    if (kind(item) !== "basket_mold_component" || !id || quantity < 1) continue;
    const basketId = text(item.metadata?.basket_id);
    const basket = baskets.get(basketId);
    if (!basket) { addLoose(id, quantity); continue; }
    // Quantidade que não divide igual entre as cestas: a sobra vira produto avulso.
    const each = Math.floor(quantity / basket.qty);
    addLoose(id, quantity - each * basket.qty);
    if (!each) continue;
    const list = byBasket.get(basketId) || [];
    list.push({ position_id: item.metadata?.position_id, product_id: id, quantity: each, options: [{ product_id: id, quantity: each }] });
    byBasket.set(basketId, list);
  }
  for (const [id, basket] of baskets) {
    const components = byBasket.get(id);
    if (components?.length) rows.push({ ...basket.row, qty: basket.qty, components });
  }
  return [...rows, ...[...loose].map(([id, qty]) => ({ id, qty, type: "product" }))];
}
