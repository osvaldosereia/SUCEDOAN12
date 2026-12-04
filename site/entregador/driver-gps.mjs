// GPS do celular do entregador: "Atualizar o localizador" na porta do cliente.
// Lê a posição por alguns segundos e fica com a leitura mais precisa (a primeira costuma ser grosseira).
// Os limites abaixo valem o mesmo que os de supabase/functions/_shared/delivery-location-v1.mjs (um teste confere).

export const GPS_GOOD_ACCURACY_M = 60;     // até aqui o app salva direto
export const GPS_MAX_ACCURACY_M = 500;     // pior que isso o servidor recusa
export const GPS_FAR_FROM_SAVED_M = 1500;  // ponto novo muito longe do que estava salvo: o app pergunta antes
export const GPS_STOP_ACCURACY_M = 25;     // com esta precisão não precisa esperar mais
export const GPS_MAX_WAIT_MS = 12000;      // tempo máximo lendo o GPS

// Distância em metros entre dois pontos (haversine).
export function distanceMeters(a, b) {
  const lat1 = Number(a?.latitude), lng1 = Number(a?.longitude), lat2 = Number(b?.latitude), lng2 = Number(b?.longitude);
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return null;
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

// "850 m" ou "3,2 km", para o entregador entender a distância.
export function distanceLabel(meters) {
  const value = Number(meters);
  if (!Number.isFinite(value) || value < 0) return "";
  if (value < 950) return `${Math.max(10, Math.round(value / 10) * 10)} m`;
  return `${(value / 1000).toFixed(1).replace(".", ",")} km`;
}

// O que fazer com a leitura: salvar direto, pedir mais precisão, ou perguntar porque o ponto ficou longe do salvo.
export function judgeFix(fix, saved = null) {
  const accuracy = Number(fix?.accuracy);
  if (!Number.isFinite(accuracy) || accuracy > GPS_MAX_ACCURACY_M) return { action: "weak", can_force: false, accuracy_m: Math.round(accuracy) || null };
  const hasSaved = saved && Number.isFinite(Number(saved.latitude)) && Number.isFinite(Number(saved.longitude));
  if (accuracy > GPS_GOOD_ACCURACY_M) {
    // Já existe ponto salvo: só troca por um ponto bom. Sem ponto salvo, um ponto aproximado ainda ajuda.
    return { action: "weak", can_force: !hasSaved, accuracy_m: Math.round(accuracy) };
  }
  if (hasSaved) {
    const far = distanceMeters(fix, saved);
    if (far != null && far > GPS_FAR_FROM_SAVED_M) return { action: "far", distance_m: far, accuracy_m: Math.round(accuracy) };
  }
  return { action: "save", accuracy_m: Math.round(accuracy) };
}

// Lê o GPS até a precisão ficar boa ou o tempo acabar. onUpdate({ accuracy }) avisa cada leitura nova.
// Devolve { latitude, longitude, accuracy } da melhor leitura. Erros: gps_unsupported, gps_denied, gps_timeout, gps_unavailable.
// stop() (no retorno de watch) cancela a leitura sem erro, por exemplo quando a janela é fechada.
export function watchBestPosition({ geolocation = globalThis.navigator?.geolocation, maxWaitMs = GPS_MAX_WAIT_MS, stopAccuracyM = GPS_STOP_ACCURACY_M, onUpdate = null } = {}) {
  let cancel = () => {};
  const promise = new Promise((resolve, reject) => {
    if (!geolocation || typeof geolocation.watchPosition !== "function") { reject(new Error("gps_unsupported")); return; }
    let best = null;
    let lastError = "";
    let watchId = null;
    let timer = null;
    let done = false;
    const finish = (action) => {
      if (done) return;
      done = true;
      if (timer != null) clearTimeout(timer);
      if (watchId != null) { try { geolocation.clearWatch(watchId); } catch (_) { /* nada a limpar */ } }
      action();
    };
    cancel = () => finish(() => reject(Object.assign(new Error("gps_cancelled"), { cancelled: true })));
    const end = () => finish(() => {
      if (best) resolve(best);
      else reject(new Error(lastError || "gps_timeout"));
    });
    timer = setTimeout(end, maxWaitMs);
    try {
      watchId = geolocation.watchPosition(
        (position) => {
          const coords = position?.coords || {};
          const latitude = Number(coords.latitude), longitude = Number(coords.longitude), accuracy = Number(coords.accuracy);
          if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy)) return;
          if (!best || accuracy < best.accuracy) best = { latitude, longitude, accuracy };
          if (typeof onUpdate === "function") { try { onUpdate({ accuracy: best.accuracy }); } catch (_) { /* aviso de progresso nunca atrapalha a leitura */ } }
          if (best.accuracy <= stopAccuracyM) end();
        },
        (error) => {
          const code = Number(error?.code);
          if (code === 1) finish(() => reject(new Error("gps_denied")));
          else lastError = code === 3 ? "gps_timeout" : "gps_unavailable";
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs },
      );
    } catch (_) {
      finish(() => reject(new Error("gps_unsupported")));
      return;
    }
    // watchPosition pode chamar o callback antes de devolver o id (testes e alguns navegadores).
    if (done && watchId != null) { try { geolocation.clearWatch(watchId); } catch (_) { /* nada a limpar */ } }
  });
  return { promise, stop: () => cancel() };
}
