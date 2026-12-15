// Conferência entre o que o Admin configurou (grade) e o que o site público mostra (molde publicado).
// O molde pode ficar diferente da grade quando o sistema tira um produto sem estoque da cesta.

// Quantidade que o site público leva de cada produto, por sessão: "idDaSessao:idDoProduto" -> quantidade.
export function publicQuantitiesFromMold(positions, options) {
  const positionById = new Map((positions || []).map((position) => [String(position.id), position]));
  const quantities = new Map();
  for (const option of options || []) {
    const position = positionById.get(String(option.position_id));
    if (!position) continue;
    const typeId = String(position.metadata?.site_basket_product_type_id || "");
    if (!typeId) continue;
    const stored = option.metadata?.base_quantity;
    const raw = stored != null && stored !== "" ? Number(stored) : (Number(option.sort_order) === 0 ? Number(position.quantity) : 0);
    const quantity = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    quantities.set(typeId + ":" + String(option.product_id), quantity);
  }
  return quantities;
}

// Diferenças entre a grade (types[].options[].quantities[basketId]) e o site, só nos produtos com quantidade.
export function comparePublicComposition(types, basketId, publicQuantities) {
  const differences = [];
  const seen = new Set();
  for (const type of types || []) {
    for (const option of type.options || []) {
      const key = String(type.id) + ":" + String(option.product_id);
      seen.add(key);
      const grid = Math.max(0, Number(option.quantities?.[basketId] || 0));
      const site = publicQuantities.has(key) ? publicQuantities.get(key) : 0;
      if (grid === site) continue;
      differences.push({
        session: String(type.title || ""),
        product_id: String(option.product_id),
        name: String(option.product?.name || "Produto"),
        grid_quantity: grid,
        site_quantity: site,
      });
    }
  }
  return differences;
}
