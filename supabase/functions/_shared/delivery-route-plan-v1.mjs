// Sugestão de divisão das entregas do dia entre os entregadores e da ordem de
// cada rota. Usa a Route Optimization API do Google quando configurada; senão,
// uma divisão local por setores (varredura de ângulo) e vizinho mais próximo.

const toRad = (deg) => (Number(deg) * Math.PI) / 180;

export function distanceMeters(a, b) {
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function parseDepot(value) {
  const match = String(value || "").trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180 || (latitude === 0 && longitude === 0)) return null;
  return { latitude, longitude };
}

export function centroid(points) {
  const list = Array.isArray(points) ? points : [];
  if (!list.length) return null;
  return {
    latitude: list.reduce((sum, p) => sum + Number(p.latitude), 0) / list.length,
    longitude: list.reduce((sum, p) => sum + Number(p.longitude), 0) / list.length,
  };
}

export function nearestNeighborOrder(stops, start) {
  const remaining = [...(Array.isArray(stops) ? stops : [])];
  if (!remaining.length) return [];
  let current = start || centroid(remaining);
  if (!start) {
    // Sem a loja como ponto de partida, começa pela parada mais afastada do centro,
    // para a rota não ir e voltar pelo meio.
    remaining.sort((a, b) => distanceMeters(current, b) - distanceMeters(current, a));
    current = remaining[0];
  }
  const ordered = [];
  while (remaining.length) {
    let best = 0;
    for (let i = 1; i < remaining.length; i += 1) {
      if (distanceMeters(current, remaining[i]) < distanceMeters(current, remaining[best])) best = i;
    }
    const [next] = remaining.splice(best, 1);
    ordered.push(next);
    current = next;
  }
  return ordered;
}

export function routeLengthMeters(ordered, start = null) {
  let total = 0;
  let current = start;
  for (const stop of ordered) {
    if (current) total += distanceMeters(current, stop);
    current = stop;
  }
  return Math.round(total);
}

// Divide em setores contíguos ao redor do centro, com número parecido de paradas.
export function planLocal({ stops, driverIds, depot = null }) {
  const list = Array.isArray(stops) ? stops : [];
  const drivers = Array.isArray(driverIds) ? driverIds.filter(Boolean) : [];
  if (!drivers.length) throw new Error("no_active_drivers");
  const center = depot || centroid(list);
  const sorted = [...list].sort((a, b) =>
    Math.atan2(a.latitude - center.latitude, a.longitude - center.longitude) -
    Math.atan2(b.latitude - center.latitude, b.longitude - center.longitude));
  const groups = drivers.map(() => []);
  const size = Math.ceil(sorted.length / drivers.length) || 1;
  sorted.forEach((stop, index) => groups[Math.min(drivers.length - 1, Math.floor(index / size))].push(stop));
  return drivers.map((driverId, index) => {
    const ordered = nearestNeighborOrder(groups[index], depot);
    return { driver_id: driverId, order_ids: ordered.map((stop) => stop.order_id), distance_m: routeLengthMeters(ordered, depot) };
  }).filter((route) => route.order_ids.length);
}

export function buildOptimizeToursRequest({ stops, driverIds, depot = null, serviceDate, serviceSeconds = 240 }) {
  const drivers = Array.isArray(driverIds) ? driverIds.filter(Boolean) : [];
  const maxLoad = Math.ceil(stops.length / Math.max(1, drivers.length)) + 1;
  const point = (p) => ({ latitude: Number(p.latitude), longitude: Number(p.longitude) });
  return {
    model: {
      globalStartTime: `${serviceDate}T07:00:00-04:00`,
      globalEndTime: `${serviceDate}T20:00:00-04:00`,
      shipments: stops.map((stop) => ({
        label: stop.order_id,
        deliveries: [{ arrivalLocation: point(stop), duration: `${serviceSeconds}s` }],
        loadDemands: { paradas: { amount: "1" } },
      })),
      vehicles: drivers.map((driverId) => ({
        label: driverId,
        ...(depot ? { startLocation: point(depot), endLocation: point(depot) } : {}),
        costPerKilometer: 1,
        costPerHour: 20,
        loadLimits: { paradas: { maxLoad: String(maxLoad) } },
      })),
    },
    considerRoadTraffic: true,
  };
}

export function parseOptimizeToursResponse(response, stops, driverIds) {
  const routes = [];
  for (const route of Array.isArray(response?.routes) ? response.routes : []) {
    const driverId = route.vehicleLabel || driverIds[Number(route.vehicleIndex || 0)];
    const orderIds = (Array.isArray(route.visits) ? route.visits : [])
      .map((visit) => visit.shipmentLabel || stops[Number(visit.shipmentIndex || 0)]?.order_id)
      .filter(Boolean);
    if (!driverId || !orderIds.length) continue;
    routes.push({
      driver_id: driverId,
      order_ids: orderIds,
      distance_m: Number(route.metrics?.travelDistanceMeters || 0) || null,
      duration_s: Number(String(route.metrics?.totalDuration || "").replace(/s$/, "")) || null,
    });
  }
  const skipped = (Array.isArray(response?.skippedShipments) ? response.skippedShipments : [])
    .map((item) => item.label || stops[Number(item.index || 0)]?.order_id).filter(Boolean);
  return { routes, skipped };
}

// Aceita "lat, lng" ou um link do Google Maps (…/@lat,lng,…, ?q=lat,lng, !3dlat!4dlng).
export function parseCoordinateText(value) {
  const text = decodeURIComponentSafe(String(value || "").trim());
  if (!text) return null;
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return parseDepot(match[1] + "," + match[2]);
  }
  return null;
}

function decodeURIComponentSafe(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}
