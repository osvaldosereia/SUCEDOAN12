// Ao salvar a grade de cestas no Admin, as posições da cesta são recriadas com ids novos.
// Um pedido antigo guarda os ids da época; aqui os mesmos produtos são encaixados nas posições de hoje.

const text = (value) => String(value ?? "").trim().toLowerCase();

function chosenProducts(component) {
  const options = Array.isArray(component?.options) && component.options.length ? component.options : [component];
  return options
    .map((option) => ({ product_id: text(option?.product_id), quantity: Math.round(Number(option?.quantity || 0)) }))
    .filter((option) => option.product_id && option.quantity > 0);
}

/**
 * row: linha "basket_mold" do pedido antigo.
 * positions: posições atuais, em ordem, [{ id, options: [product_id, ...] }] (options em ordem).
 * Retorna { row, loose }: a linha adaptada e os produtos que saíram da cesta, como itens avulsos.
 */
export function remapBasketRow(row, positions) {
  const components = Array.isArray(row?.components) ? row.components : [];
  const current = (positions || []).map((position) => ({ id: text(position.id), options: (position.options || []).map(text) }));
  if (!components.length || !current.length || current.some((position) => !position.options.length)) return { row, loose: [] };

  const ids = new Set(current.map((position) => position.id));
  const used = new Set(components.map((component) => text(component?.position_id)));
  const unchanged = components.length === current.length && used.size === current.length
    && [...used].every((id) => ids.has(id));
  if (unchanged) return { row, loose: [] };

  const selected = new Map(current.map((position) => [position.id, new Map()]));
  const loose = new Map();
  for (const component of components) {
    for (const { product_id, quantity } of chosenProducts(component)) {
      const accepts = current.filter((position) => position.options.includes(product_id));
      const target = accepts.find((position) => position.id === text(component?.position_id)) || accepts[0];
      const bucket = target ? selected.get(target.id) : loose;
      bucket.set(product_id, (bucket.get(product_id) || 0) + quantity);
    }
  }
  const nextComponents = current.map((position) => {
    const options = [...selected.get(position.id)].map(([product_id, quantity]) => ({ product_id, quantity }));
    // Posição que o cliente não levou: entra com zero, para não acrescentar produto ao pedido.
    if (!options.length) options.push({ product_id: position.options[0], quantity: 0 });
    return {
      position_id: position.id,
      product_id: options[0].product_id,
      quantity: options.reduce((sum, option) => sum + option.quantity, 0),
      options,
    };
  });
  const rowQuantity = Math.max(1, Math.round(Number(row.qty || 1)));
  return {
    row: { ...row, components: nextComponents },
    loose: [...loose].map(([id, quantity]) => ({ id, qty: quantity * rowQuantity, type: "product" })),
  };
}
