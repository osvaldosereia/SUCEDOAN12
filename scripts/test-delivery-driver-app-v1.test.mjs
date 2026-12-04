import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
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

test("delivery-ops exposes the delivery desk actions and the driver link actions", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  for (const action of ["desk_find", "desk_deliver", "desk_fail", "desk_next_day", "desk_photo", "desk_notice_next", "desk_ask_location"]) {
    assert.match(edge, new RegExp(`"${action}"|case "${action}"`));
  }
  assert.match(edge, /"revoke_driver_access"\) return respond/);
  assert.match(edge, /"issue_driver_access"\) return respond/);
  assert.match(edge, /"admin_team" && req\.method === "GET"/);
  assert.match(edge, /customer_absent: "Cliente ausente"/);
});

test("o Admin não mostra mais o cadastro de entregadores; o servidor segue sabendo emitir e encerrar o link do app", () => {
  const admin = read("site/admin/delivery-admin.js");
  assert.ok(!/issue_driver_access|revoke_driver_access|admin_team|driver_save/.test(admin));
  assert.ok(!read("site/admin/index.html").includes("delivery-team-section"));
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  assert.match(edge, /"issue_driver_access"\) return respond/);
  assert.match(edge, /"revoke_driver_access"\) return respond/);
});
