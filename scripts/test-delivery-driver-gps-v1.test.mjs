import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  GPS_FAR_FROM_SAVED_M, GPS_GOOD_ACCURACY_M, GPS_MAX_ACCURACY_M, GPS_STOP_ACCURACY_M, distanceLabel, distanceMeters, judgeFix, watchBestPosition,
} from "../site/entregador/driver-gps.mjs";
import { FAR_FROM_SAVED_M, GPS_GOOD_ACCURACY_M as SERVER_GOOD, GPS_MAX_ACCURACY_M as SERVER_MAX } from "../supabase/functions/_shared/delivery-location-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// GPS de mentira: cada evento é [atraso em ms, leitura { latitude, longitude, accuracy } ou { error: { code } }].
function fakeGeolocation(events) {
  const calls = { watch: 0, options: null, cleared: [] };
  return {
    calls,
    watchPosition(onFix, onError, options) {
      calls.watch += 1;
      calls.options = options;
      for (const [delay, item] of events) setTimeout(() => (item.error ? onError(item.error) : onFix({ coords: item })), delay);
      return 7;
    },
    clearWatch(id) { calls.cleared.push(id); },
  };
}
const fix = (accuracy, latitude = -15.6, longitude = -56.1) => ({ latitude, longitude, accuracy });

test("GPS do entregador: para cedo quando a precisão chega a 25 m e fica com a melhor leitura", async () => {
  const geo = fakeGeolocation([[5, fix(300)], [10, fix(40)], [15, fix(20, -15.61, -56.11)], [20, fix(5)]]);
  const seen = [];
  const started = Date.now();
  const best = await watchBestPosition({ geolocation: geo, maxWaitMs: 2000, onUpdate: ({ accuracy }) => seen.push(accuracy) }).promise;
  assert.deepEqual(best, { latitude: -15.61, longitude: -56.11, accuracy: 20 });
  assert.ok(Date.now() - started < 1000, "não espera o tempo todo quando a leitura já é boa");
  assert.deepEqual(seen, [300, 40, 20]);
  assert.deepEqual(geo.calls.cleared, [7], "solta o GPS ao terminar");
  assert.equal(geo.calls.options.enableHighAccuracy, true);
  assert.equal(geo.calls.options.maximumAge, 0, "nunca usa posição guardada");
});

test("GPS do entregador: sem chegar a 25 m, espera o tempo e entrega a melhor leitura (não a última)", async () => {
  const geo = fakeGeolocation([[5, fix(300)], [10, fix(80, -15.7, -56.2)], [15, fix(120)]]);
  const best = await watchBestPosition({ geolocation: geo, maxWaitMs: 80 }).promise;
  assert.equal(best.accuracy, 80);
  assert.equal(best.latitude, -15.7);
  assert.deepEqual(geo.calls.cleared, [7]);
});

test("GPS do entregador: erros em palavras que o app sabe explicar", async () => {
  await assert.rejects(watchBestPosition({ geolocation: fakeGeolocation([[5, { error: { code: 1 } }]]), maxWaitMs: 300 }).promise, /^Error: gps_denied$/);
  await assert.rejects(watchBestPosition({ geolocation: fakeGeolocation([[5, { error: { code: 3 } }]]), maxWaitMs: 40 }).promise, /^Error: gps_timeout$/);
  await assert.rejects(watchBestPosition({ geolocation: fakeGeolocation([[5, { error: { code: 2 } }]]), maxWaitMs: 40 }).promise, /^Error: gps_unavailable$/);
  await assert.rejects(watchBestPosition({ geolocation: fakeGeolocation([]), maxWaitMs: 30 }).promise, /^Error: gps_timeout$/);
  await assert.rejects(watchBestPosition({ geolocation: null }).promise, /^Error: gps_unsupported$/);
  await assert.rejects(watchBestPosition({ geolocation: {} }).promise, /^Error: gps_unsupported$/);
  // erro passageiro e depois leitura boa: vale a leitura
  const best = await watchBestPosition({ geolocation: fakeGeolocation([[5, { error: { code: 2 } }], [15, fix(18)]]), maxWaitMs: 300 }).promise;
  assert.equal(best.accuracy, 18);
});

test("GPS do entregador: fechar a janela cancela a leitura e solta o GPS", async () => {
  const geo = fakeGeolocation([[500, fix(10)]]);
  const watch = watchBestPosition({ geolocation: geo, maxWaitMs: 2000 });
  await wait(10);
  watch.stop();
  await assert.rejects(watch.promise, (error) => error.cancelled === true && error.message === "gps_cancelled");
  assert.deepEqual(geo.calls.cleared, [7]);
  await wait(20);
  assert.equal(geo.calls.cleared.length, 1, "não solta duas vezes");
});

test("GPS do entregador: navegador que responde antes de devolver o número da leitura também é solto", async () => {
  const cleared = [];
  const geo = { watchPosition(onFix) { onFix({ coords: fix(9) }); return 11; }, clearWatch: (id) => cleared.push(id) };
  const best = await watchBestPosition({ geolocation: geo, maxWaitMs: 500 }).promise;
  assert.equal(best.accuracy, 9);
  assert.deepEqual(cleared, [11]);
});

test("GPS do entregador: leitura inválida é ignorada", async () => {
  const geo = fakeGeolocation([[5, { latitude: "x", longitude: -56.1, accuracy: 5 }], [10, fix(30)]]);
  const best = await watchBestPosition({ geolocation: geo, maxWaitMs: 40 }).promise;
  assert.equal(best.accuracy, 30);
});

test("decisão do app sobre a leitura: salvar, pedir mais precisão ou perguntar se ficou longe", () => {
  const saved = { latitude: -15.6, longitude: -56.1 };
  const near = fix(12, -15.6005, -56.1005);
  assert.deepEqual(judgeFix(near, null), { action: "save", accuracy_m: 12 });
  assert.deepEqual(judgeFix(near, saved), { action: "save", accuracy_m: 12 });
  const farFix = fix(12, -15.62, -56.1);
  const far = judgeFix(farFix, saved);
  assert.equal(far.action, "far");
  assert.ok(far.distance_m > GPS_FAR_FROM_SAVED_M, String(far.distance_m));
  assert.equal(judgeFix(farFix, null).action, "save", "sem ponto salvo não há com o que comparar");
  // GPS fraco: sem ponto salvo ainda dá para salvar mesmo assim; com ponto salvo só se troca por ponto bom
  assert.deepEqual(judgeFix(fix(61), null), { action: "weak", can_force: true, accuracy_m: 61 });
  assert.deepEqual(judgeFix(fix(61), saved), { action: "weak", can_force: false, accuracy_m: 61 });
  assert.equal(judgeFix(fix(GPS_GOOD_ACCURACY_M), saved).action, "save");
  assert.deepEqual(judgeFix(fix(GPS_MAX_ACCURACY_M), null).can_force, true);
  assert.deepEqual(judgeFix(fix(GPS_MAX_ACCURACY_M + 1), null), { action: "weak", can_force: false, accuracy_m: GPS_MAX_ACCURACY_M + 1 });
  assert.equal(judgeFix({ latitude: 1, longitude: 1 }, null).action, "weak");
  assert.equal(GPS_STOP_ACCURACY_M < GPS_GOOD_ACCURACY_M, true);
});

test("distâncias para o entregador entender", () => {
  const meters = distanceMeters({ latitude: -15.6, longitude: -56.1 }, { latitude: -15.6, longitude: -56.0 });
  assert.ok(meters > 10500 && meters < 10900, String(meters));
  assert.equal(distanceMeters({ latitude: -15.6, longitude: -56.1 }, { latitude: -15.6, longitude: -56.1 }), 0);
  assert.equal(distanceMeters({ latitude: "x" }, { latitude: 1, longitude: 1 }), null);
  assert.equal(distanceLabel(5), "10 m");
  assert.equal(distanceLabel(123), "120 m");
  assert.equal(distanceLabel(949), "950 m");
  assert.equal(distanceLabel(1499), "1,5 km");
  assert.equal(distanceLabel(3210), "3,2 km");
  assert.equal(distanceLabel(NaN), "");
});

test("os limites do app são os mesmos do servidor", () => {
  assert.equal(GPS_GOOD_ACCURACY_M, SERVER_GOOD);
  assert.equal(GPS_MAX_ACCURACY_M, SERVER_MAX);
  assert.equal(GPS_FAR_FROM_SAVED_M, FAR_FROM_SAVED_M);
});

test("botão Atualizar o localizador: só em celular/tablet, na aba Entregas do Admin e na página de Entregas do entregador", () => {
  const desk = read("site/entregador/order-desk.js");
  const admin = read("site/admin/delivery-admin.js");
  assert.match(desk, /canSaveLocation = false/);
  assert.match(desk, /canSaveLocation && \["ready", "out_for_delivery", "delivered"\]\.includes\(o\.status\)/);
  assert.match(desk, /data-act="save-location"/);
  assert.match(desk, /Atualizar o localizador/);
  assert.match(desk, /Toque quando estiver na porta do cliente/);
  assert.match(desk, /call\("desk_save_location", \{ order_id: state\.card\.order\.id, latitude: fix\.latitude, longitude: fix\.longitude, accuracy_m:/);
  assert.match(desk, /data-act="ask-location"/, "continua pedindo o localizador ao cliente quando o pedido não tem");
  assert.match(desk, /card\.location && card\.location\.label/, "mostra de onde veio o ponto do Maps");
  assert.match(desk, /dialog\.addEventListener\("close", \(\) => \{ stopRecording\(true\); stopGps\(\); \}\)/, "fechar a janela solta o GPS");
  for (const code of ["gps_denied", "gps_timeout", "gps_unsupported", "location_accuracy_too_low", "location_outside_service_area", "location_save_failed"]) {
    assert.match(desk, new RegExp(`${code}: "`), code);
  }
  assert.doesNotMatch(desk, /location_driver_only/, "o servidor não recusa mais quem entra pelo Admin");
  // Admin e página de Entregas montam a mesma mesa; o botão (GPS) só aparece em aparelho de toque, não no computador do escritório.
  assert.match(admin, /const touchDevice = \(\) => typeof window\.matchMedia === "function" && window\.matchMedia\("\(pointer: coarse\)"\)\.matches/);
  assert.match(admin, /mountOrderDesk\(\$\("delivery-desk-root"\), \{ call, upload, canSaveLocation: touchDevice\(\) \}\)/);
  assert.ok(!existsSync(new URL("../site/entregador/driver.js", import.meta.url)), "o app do entregador por link acabou");
  // o mesmo número de versão nas duas páginas que carregam a mesa, para o navegador não ficar com arquivo velho
  const cssVersion = (path) => read(path).match(/order-desk\.css\?v=(\d+)/)?.[1];
  assert.ok(cssVersion("site/admin/index.html"));
  assert.equal(cssVersion("site/admin/entregas.html"), cssVersion("site/admin/index.html"));
});

test("servidor: GPS do entregador vira o localizador e o ciclo automático pede ao cliente só nos pedidos do site", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  assert.match(edge, /case "desk_save_location": return await deskSaveLocation\(caller, input\)/);
  assert.doesNotMatch(edge, /location_driver_only/, "quem usa a mesa (Admin ou login de entregador) pode gravar o ponto");
  assert.match(edge, /source: "driver", direction: "internal"/);
  assert.match(edge, /confidence: "confirmed", confirmation_source: "delivery_desk"/);
  assert.match(edge, /confirmLocation\(\{ order_id: order\.id, location_evidence_id: evidenceId \}, "delivery_desk"\)/);
  assert.match(edge, /if \(action === "location_sweep"\) \{/);
  assert.match(edge, /keysMatch\(req\.headers\.get\("x-alert-key"\), Deno\.env\.get\("ORDER_ALERT_KEY"\)\)/);
  assert.match(edge, /const SITE_SOURCES = \["vitrine", "storefront_v2"\]/);
  assert.match(edge, /!SITE_SOURCES\.includes\(String\(item\.order\.source\)\)/);
  // pede uma vez, agradece uma vez: a linha do pedido é reservada antes de enviar
  assert.match(edge, /insert\(\{ order_id: order\.id, kind: "location_auto", status: "sending" \}\)/);
  assert.match(edge, /insert\(\{ order_id: order\.id, kind: "location_ack", status: "sending" \}\)/);
  assert.match(edge, /locationRequestTemplateName\(whatsapp\.channel\)/);
});

test("migração: tipos de aviso novos e ciclo de 5 em 5 minutos com a chave interna do cofre", () => {
  const sql = read("supabase/migrations/20261204130000_delivery_location_sweep_v1.sql");
  assert.match(sql, /check \(kind in \('next_notice', 'thanks', 'location_request', 'location_auto', 'location_ack'\)\)/);
  assert.match(sql, /cron\.unschedule\('delivery-location-sweep-v1'\)/);
  assert.match(sql, /cron\.schedule\('delivery-location-sweep-v1', '\*\/5 \* \* \* \*'/);
  assert.match(sql, /functions\/v1\/delivery-ops-v1\?action=location_sweep/);
  assert.match(sql, /'x-alert-key',\(select decrypted_secret from vault\.decrypted_secrets where name='order_alert_key_v1'\)/);
});
