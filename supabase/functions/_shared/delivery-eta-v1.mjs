// Tempo até a entrega sem plataforma paga: OpenRouteService (chave grátis, opcional), depois OSRM público,
// e por último distância em linha reta com fator de rua e velocidade média da cidade.

export const ETA_ROAD_FACTOR = 1.4;       // rua x linha reta
export const ETA_CITY_SPEED_KMH = 22;     // velocidade média de entrega em Cuiabá
const validPoint = (p) => Number.isFinite(Number(p?.latitude)) && Number.isFinite(Number(p?.longitude))
  && Math.abs(Number(p.latitude)) <= 90 && Math.abs(Number(p.longitude)) <= 180 && !(Number(p.latitude) === 0 && Number(p.longitude) === 0);

export function straightLineMeters(a, b) {
  const rad = (v) => (Number(v) * Math.PI) / 180;
  const dLat = rad(b.latitude) - rad(a.latitude), dLon = rad(b.longitude) - rad(a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function estimateSeconds(meters) {
  const road = meters * ETA_ROAD_FACTOR;
  return Math.round(road / ((ETA_CITY_SPEED_KMH * 1000) / 3600));
}

// Sempre para cima, de 5 em 5 minutos (o cliente prefere "até 15 minutos" a "13"). Mínimo 5, máximo 120.
export function roundEtaMinutes(seconds) {
  const minutes = Math.ceil(Math.max(0, Number(seconds) || 0) / 60);
  return Math.min(120, Math.max(5, Math.ceil(minutes / 5) * 5));
}

async function timedJson(fetchImpl, url, init, ms = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!response.ok) return null;
    return await response.json().catch(() => null);
  } catch (_) { return null; } finally { clearTimeout(timer); }
}

export async function routeEta({ from, to, orsKey = "", fetchImpl = globalThis.fetch } = {}) {
  if (!validPoint(from) || !validPoint(to)) throw new Error("invalid_points");
  const meters = straightLineMeters(from, to);
  if (orsKey) {
    const data = await timedJson(fetchImpl, "https://api.openrouteservice.org/v2/directions/driving-car", {
      method: "POST",
      headers: { Authorization: orsKey, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ coordinates: [[Number(from.longitude), Number(from.latitude)], [Number(to.longitude), Number(to.latitude)]] }),
    });
    const summary = data?.routes?.[0]?.summary;
    if (Number.isFinite(summary?.duration) && summary.duration > 0) return { seconds: summary.duration, meters: summary.distance ?? meters, source: "openrouteservice" };
  }
  const osrm = await timedJson(fetchImpl,
    `https://router.project-osrm.org/route/v1/driving/${Number(from.longitude)},${Number(from.latitude)};${Number(to.longitude)},${Number(to.latitude)}?overview=false`,
    { method: "GET", headers: { Accept: "application/json" } });
  const route = osrm?.routes?.[0];
  if (osrm?.code === "Ok" && Number.isFinite(route?.duration) && route.duration > 0) return { seconds: route.duration, meters: route.distance ?? meters, source: "osrm" };
  return { seconds: estimateSeconds(meters), meters, source: "estimate" };
}
