import assert from "node:assert/strict";
import test from "node:test";
import { estimateSeconds, roundEtaMinutes, routeEta, straightLineMeters } from "../supabase/functions/_shared/delivery-eta-v1.mjs";

const from = { latitude: -15.6014, longitude: -56.0969 };
const to = { latitude: -15.5961, longitude: -56.0794 };
const ok = (body) => async () => new Response(JSON.stringify(body), { status: 200 });

test("tempo arredondado para cima de 5 em 5, de 5 a 120 minutos", () => {
  assert.equal(roundEtaMinutes(60), 5);
  assert.equal(roundEtaMinutes(0), 5);
  assert.equal(roundEtaMinutes(5 * 60), 5);
  assert.equal(roundEtaMinutes(5 * 60 + 1), 10);
  assert.equal(roundEtaMinutes(13 * 60), 15);
  assert.equal(roundEtaMinutes(999 * 60), 120);
});

test("usa o OpenRouteService quando há chave e o OSRM quando não há", async () => {
  const ors = await routeEta({ from, to, orsKey: "k", fetchImpl: ok({ routes: [{ summary: { duration: 600, distance: 3000 } }] }) });
  assert.deepEqual([ors.source, ors.seconds], ["openrouteservice", 600]);
  const osrm = await routeEta({ from, to, fetchImpl: ok({ code: "Ok", routes: [{ duration: 420, distance: 2500 }] }) });
  assert.deepEqual([osrm.source, osrm.seconds], ["osrm", 420]);
});

test("se os serviços falham, estima pela linha reta", async () => {
  const failing = async () => { throw new Error("offline"); };
  const result = await routeEta({ from, to, orsKey: "k", fetchImpl: failing });
  assert.equal(result.source, "estimate");
  assert.equal(result.seconds, estimateSeconds(straightLineMeters(from, to)));
  assert.ok(result.seconds > 60 && result.seconds < 1800);
});

test("pontos inválidos são recusados", async () => {
  await assert.rejects(routeEta({ from: { latitude: 0, longitude: 0 }, to }));
});
