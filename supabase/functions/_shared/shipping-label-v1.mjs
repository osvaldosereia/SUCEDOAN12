// Volumes da etiqueta (10x15): Econômica 1, Mini 2, Pequena 2, Média e Grande 3 (por cesta);
// compras com 4 ou mais produtos fora da cesta ganham mais 1 volume.
export function shippingLabelInfo(allItems) {
  const volumesBySize = { economica: 1, mini: 2, pequena: 2, media: 3, grande: 3 };
  const normalize = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  let baskets = 0;
  let basketVolumes = 0;
  const basketNames = [];
  let extraProducts = 0;
  for (const item of allItems) {
    const kind = String(item.metadata?.history_kind || "");
    if (kind === "basket_mold" || kind === "basket") {
      const name = normalize(item.name_snapshot);
      const size = Object.keys(volumesBySize).find((key) => name.includes(key));
      const quantity = Math.max(1, Math.round(Number(item.quantity) || 1));
      baskets += quantity;
      basketVolumes += (size ? volumesBySize[size] : 1) * quantity;
      basketNames.push((quantity > 1 ? quantity + "x " : "") + String(item.name_snapshot || "Cesta"));
    } else if (kind !== "basket_component" && kind !== "basket_mold_component") {
      extraProducts += 1;
    }
  }
  const extraVolume = baskets > 0 && extraProducts >= 4 ? 1 : 0;
  const volumes = baskets > 0 ? basketVolumes + extraVolume : 1;
  return { volumes, baskets, basket_names: basketNames, extra_products: extraProducts, extra_volume: extraVolume };
}
