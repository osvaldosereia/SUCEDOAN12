import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildWazeHref, driverRouteSummary, pickFocusStop } from "../site/admin/delivery-domain.mjs";
import { encodeUnderTarget, photoTargetSize } from "../site/entregador/driver-photo.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("photos are scaled down to at most 1280 px on the longest side", () => {
  assert.deepEqual(photoTargetSize(4000, 3000), { width: 1280, height: 960 });
  assert.deepEqual(photoTargetSize(3000, 4000), { width: 960, height: 1280 });
  assert.deepEqual(photoTargetSize(800, 600), { width: 800, height: 600 });
  assert.throws(() => photoTargetSize(0, 100), /address_photo_decode_failed/);
});

test("photo encoding lowers quality until the file is light", async () => {
  const sizes = { 0.72: 600_000, 0.62: 420_000, 0.52: 280_000, 0.42: 200_000 };
  const tried = [];
  const blob = await encodeUnderTarget(async (q) => { tried.push(q); return { size: sizes[q], q }; });
  assert.equal(blob.q, 0.52);
  assert.deepEqual(tried, [0.72, 0.62, 0.52]);
  const fallback = await encodeUnderTarget(async (q) => ({ size: 900_000 - q * 100, q }));
  assert.equal(fallback.q, 0.72, "keeps the smallest result when none reaches the target");
  await assert.rejects(encodeUnderTarget(async () => null), /address_photo_compression_failed/);
});

test("waze link prefers confirmed coordinates and falls back to the address", () => {
  assert.equal(
    buildWazeHref({ destination_confidence: "confirmed", destination_latitude: -15.6, destination_longitude: -56.1 }),
    "https://waze.com/ul?ll=-15.6%2C-56.1&navigate=yes",
  );
  assert.match(buildWazeHref({ address: { street: "Rua A", number: "10", city: "Cuiabá" } }), /^https:\/\/waze\.com\/ul\?q=Rua%20A%2C%2010%2C%20Cuiab%C3%A1&navigate=yes$/);
  assert.equal(buildWazeHref({}), "");
});

test("the focused stop is the driver's pick while open, otherwise the first open stop", () => {
  const run = { status: "dispatched", stops: [
    { id: "c", sequence: 3, status: "out_for_delivery" },
    { id: "a", sequence: 1, status: "delivered" },
    { id: "b", sequence: 2, status: "out_for_delivery" },
  ] };
  assert.equal(pickFocusStop(run).id, "b");
  assert.equal(pickFocusStop(run, "c").id, "c");
  assert.equal(pickFocusStop(run, "a").id, "b");
  assert.equal(pickFocusStop({ ...run, status: "planned" }), null);
});

test("route summary counts stops and the cash still to collect", () => {
  const summary = driverRouteSummary([{ stops: [
    { status: "delivered", order: { total_cents: 1000 } },
    { status: "failed", order: { total_cents: 1000 } },
    { status: "out_for_delivery", order: { total_cents: 18990 } },
    { status: "out_for_delivery", order: { total_cents: 5000, delivery_paid_ahead: true } },
    { status: "cancelled", order: { total_cents: 999 } },
  ] }]);
  assert.deepEqual(summary, { total: 4, delivered: 1, failed: 1, pending: 2, toCollectCents: 18990 });
});

test("delivery-ops exposes the driver start, failure and proof actions", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  for (const action of ["driver_start_run", "driver_fail", "driver_upload_proof_photo"]) {
    assert.match(edge, new RegExp(`const driverActions = new Set\\(\\[[^\\]]*"${action}"`));
  }
  assert.match(edge, /"revoke_driver_access"\) return respond/);
  assert.match(edge, /async function activeDriverStop\(/);
  assert.doesNotMatch(edge, /nextDriverStop/, "drivers may serve open stops in any order");
  assert.match(edge, /customer_absent: "Cliente ausente"/);
  const failure = read("site/entregador/index.html");
  for (const code of ["customer_absent", "address_not_found", "reschedule", "payment_failed", "customer_refused", "vehicle_route", "other"]) {
    assert.match(failure, new RegExp(`name="driver-reason" value="${code}"`));
  }
});

test("admin can issue and revoke the driver app link", () => {
  const admin = read("site/admin/delivery-admin.js");
  assert.match(admin, /api\("issue_driver_access", "POST"/);
  assert.match(admin, /api\("revoke_driver_access", "POST"/);
  assert.match(admin, /link\.hash = "token=" \+ result\.token/);
});
