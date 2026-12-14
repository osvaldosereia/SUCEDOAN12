// Itens padrão de uma posição da cesta, já com a troca automática quando o padrão não tem estoque.
// É a MESMA regra da página da cesta (moldDetail): se o padrão não cobre a quantidade, entra o
// substituto escolhido no Admin (metadata.substitute_product_id), desde que ligado à posição e com estoque.
// Usado pelo preço do cartão da vitrine para não divergir do preço da página da cesta.
export function baselineRows(position, linked, stockOf, toId = (v) => String(v || "")) {
  const rows = new Map();
  linked.forEach((option, index) => {
    const raw = option?.metadata?.base_quantity;
    const parsed = raw == null ? null : Number(raw);
    const requested = parsed != null && Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= 0 && parsed <= 999
      ? parsed
      : (index === 0 ? Math.max(0, Math.trunc(Number(position?.quantity || 0))) : 0);
    if (requested <= 0) return;
    let productId = String(option.product_id);
    if (stockOf(productId) < requested) {
      const substituteId = toId(option?.metadata?.substitute_product_id);
      const linkedSubstitute = substituteId && linked.some((o) => String(o.product_id) === substituteId);
      if (linkedSubstitute && stockOf(substituteId) >= requested) productId = substituteId;
    }
    rows.set(productId, (rows.get(productId) || 0) + requested);
  });
  return [...rows].map(([product_id, requested]) => ({ product_id, requested }));
}
