import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildOptimizeToursRequest, nearestNeighborOrder, parseDepot, parseOptimizeToursResponse, planLocal } from "../supabase/functions/_shared/delivery-route-plan-v1.mjs";

const stop = (id, lat, lng) => ({ order_id: id, latitude: lat, longitude: lng });
// Dois grupos: norte e sul da cidade.
const stops = [stop("n1", -15.55, -56.10), stop("s1", -15.65, -56.10), stop("n2", -15.54, -56.11), stop("s2", -15.66, -56.09), stop("n3", -15.53, -56.10), stop("s3", -15.67, -56.10)];

test("depot setting accepts 'lat,lng' only", () => {
  assert.deepEqual(parseDepot("-15.6, -56.1"), { latitude: -15.6, longitude: -56.1 });
  assert.equal(parseDepot(""), null);
  assert.equal(parseDepot("0,0"), null);
  assert.equal(parseDepot("rua tal"), null);
});

test("nearest neighbor visits close stops in sequence", () => {
  const order = nearestNeighborOrder(stops, { latitude: -15.5, longitude: -56.1 }).map((s) => s.order_id);
  assert.deepEqual(order.slice(0, 3), ["n3", "n2", "n1"]);
});

test("local plan splits stops into balanced sectors, one per driver", () => {
  const routes = planLocal({ stops, driverIds: ["d1", "d2"] });
  assert.equal(routes.length, 2);
  assert.deepEqual(routes.map((r) => r.order_ids.length), [3, 3]);
  const groups = routes.map((r) => new Set(r.order_ids.map((id) => id[0])));
  assert.ok(groups.every((g) => g.size === 1), "each driver stays on one side of town");
  assert.throws(() => planLocal({ stops, driverIds: [] }), /no_active_drivers/);
});

test("google request carries every stop, a load limit per driver and the depot", () => {
  const body = buildOptimizeToursRequest({ stops, driverIds: ["d1", "d2"], depot: { latitude: -15.6, longitude: -56.1 }, serviceDate: "2026-12-01" });
  assert.equal(body.model.shipments.length, 6);
  assert.equal(body.model.shipments[0].label, "n1");
  assert.equal(body.model.vehicles[1].label, "d2");
  assert.equal(body.model.vehicles[0].loadLimits.paradas.maxLoad, "4");
  assert.deepEqual(body.model.vehicles[0].startLocation, { latitude: -15.6, longitude: -56.1 });
  assert.equal(body.model.globalStartTime, "2026-12-01T07:00:00-04:00");
});

test("google response becomes driver routes in visit order", () => {
  const parsed = parseOptimizeToursResponse({
    routes: [
      { vehicleLabel: "d1", visits: [{ shipmentLabel: "n3" }, { shipmentIndex: 0 }], metrics: { travelDistanceMeters: 5200, totalDuration: "1800s" } },
      { vehicleIndex: 1, visits: [] },
    ],
    skippedShipments: [{ index: 1, label: "s1" }],
  }, stops, ["d1", "d2"]);
  assert.deepEqual(parsed.routes, [{ driver_id: "d1", order_ids: ["n3", "n1"], distance_m: 5200, duration_s: 1800 }]);
  assert.deepEqual(parsed.skipped, ["s1"]);
});

test("delivery-ops exposes suggest and apply, and admin wires the button", () => {
  const edge = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
  assert.match(edge, /"suggest_routes"\) return respond/);
  assert.match(edge, /"apply_route_plan"\) return respond/);
  assert.match(edge, /Deno\.env\.get\("GOOGLE_ROUTE_OPTIMIZATION_SA"\)/);
  const admin = readFileSync(new URL("../site/admin/delivery-admin.js", import.meta.url), "utf8");
  assert.match(admin, /api\("suggest_routes", "POST"/);
  assert.match(admin, /api\("apply_route_plan", "POST"/);
  assert.match(readFileSync(new URL("../site/admin/index.html", import.meta.url), "utf8"), /id="delivery-suggest-routes"/);
});
