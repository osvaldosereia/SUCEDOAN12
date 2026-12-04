// Volumes da etiqueta (10x15): cada tipo de cesta tem o seu número de volumes (editável no Admin);
// compras com 4 ou mais produtos fora da cesta ganham mais 1 volume.
// Sem configuração no banco valem os números de sempre: Econômica 1, Mini 2, Pequena 2, Média 3, Grande 3.
export const DEFAULT_LABEL_VOLUMES = Object.freeze({ economica: 1, mini: 2, pequena: 2, media: 3, grande: 3 });

const normalize = (value) => String(value || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// "Média" -> "media"; "Cesta Família" -> "cestafamilia".
export const labelSizeKey = (name) => normalize(name).replace(/[^a-z0-9]/g, "");

export function shippingLabelInfo(allItems, volumesBySize = DEFAULT_LABEL_VOLUMES) {
  const volumes = volumesBySize && Object.keys(volumesBySize).length ? volumesBySize : DEFAULT_LABEL_VOLUMES;
  const sizes = Object.keys(volumes);
  let baskets = 0;
  let basketVolumes = 0;
  const basketNames = [];
  let extraProducts = 0;
  for (const item of allItems) {
    const kind = String(item.metadata?.history_kind || "");
    if (kind === "basket_mold" || kind === "basket") {
      const name = normalize(item.name_snapshot);
      const size = sizes.find((key) => name.includes(key));
      const quantity = Math.max(1, Math.round(Number(item.quantity) || 1));
      const perBasket = size ? Math.min(6, Math.max(1, Math.round(Number(volumes[size]) || 1))) : 1;
      baskets += quantity;
      basketVolumes += perBasket * quantity;
      basketNames.push((quantity > 1 ? quantity + "x " : "") + String(item.name_snapshot || "Cesta"));
    } else if (kind !== "basket_component" && kind !== "basket_mold_component") {
      extraProducts += 1;
    }
  }
  const extraVolume = baskets > 0 && extraProducts >= 4 ? 1 : 0;
  const total = baskets > 0 ? basketVolumes + extraVolume : 1;
  return { volumes: total, baskets, basket_names: basketNames, extra_products: extraProducts, extra_volume: extraVolume };
}
