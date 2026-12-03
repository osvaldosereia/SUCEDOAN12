// Alerta ao dono quando um produto padrão de cesta está no fim e já tem substituto escolhido no Admin.
// O banco evita avisos repetidos (basket_stock_alert_claim_v1); aqui ficam a regra de "no fim" e os parâmetros do modelo da Meta.

export const STOCK_ALERT_TEMPLATE_NAME = 'alertaestoquecesta0975v1';
export const STOCK_ALERT_TEMPLATE_LANGUAGE = 'pt_BR';
export const STOCK_ALERT_BASKETS_LEFT = 5; // avisa quando o estoque dá para menos de 5 cestas
export const STOCK_ALERT_MAX_PER_RUN = 5;

// Mesma regra de estoque vendável do site (storefront-v2 / orderableProductStockMap).
export function sellableStock(eanRow, websiteRow, today) {
  if (!eanRow || eanRow.is_active !== true) return 0;
  let stock;
  if (eanRow.stock_authority === 'bling') stock = eanRow.loose_sellable_stock;
  else if (eanRow.stock_authority === 'supabase') {
    const expiry = websiteRow?.validity_date ? String(websiteRow.validity_date).slice(0, 10) : '';
    const eligible = websiteRow?.is_active === true && Number(websiteRow.price || 0) > 0 && (!expiry || expiry >= today);
    stock = eligible ? Math.floor(Number(websiteRow.sellable_stock || 0)) : 0;
  } else stock = eanRow.ean_sellable_stock ?? eanRow.loose_sellable_stock;
  return Math.max(0, Math.floor(Number(stock || 0)));
}

// Quantidade mínima para considerar "no fim": quantas unidades o produto leva por cesta × STOCK_ALERT_BASKETS_LEFT (mínimo 5).
export function lowStockThreshold(perBasketQuantity) {
  const perBasket = Math.max(1, Math.trunc(Number(perBasketQuantity) || 1));
  return Math.max(5, perBasket * STOCK_ALERT_BASKETS_LEFT);
}

export function isLowStock(stock, perBasketQuantity) {
  return Math.max(0, Number(stock) || 0) < lowStockThreshold(perBasketQuantity);
}

export function stockAlertComponents({ productName, stock, substituteName }) {
  const safe = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || '-';
  return [{ type: 'body', parameters: [
    { type: 'text', text: safe(productName) },
    { type: 'text', text: safe(Math.max(0, Math.trunc(Number(stock) || 0))) },
    { type: 'text', text: safe(substituteName) },
  ] }];
}
