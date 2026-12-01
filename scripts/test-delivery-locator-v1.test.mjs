import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addressQuery, decideLocator, haversineMeters, pickLocatorEvidence, streetMentioned } from "../supabase/functions/_shared/delivery-locator-v1.mjs";

const order = { id: "o1", customer_id: "c1", conversation_id: "v1", created_at: "2026-11-30T12:00:00Z",
  delivery_address: { street: "Rua das Flores", number: "102", neighborhood: "Jardim Cuiabá", city: "Cuiabá", state: "MT" } };
const now = new Date("2026-11-30T15:00:00Z");

test("distance between two points in meters", () => {
  assert.equal(haversineMeters({ latitude: -15.6, longitude: -56.1 }, { latitude: -15.6, longitude: -56.1 }), 0);
  const d = haversineMeters({ latitude: -15.6, longitude: -56.1 }, { latitude: -15.601, longitude: -56.1 });
  assert.ok(d > 100 && d < 120, String(d));
  assert.equal(haversineMeters({ latitude: 0, longitude: 0 }, { latitude: -15.6, longitude: -56.1 }), null);
});

test("address query for geocoding", () => {
  assert.equal(addressQuery(order.delivery_address), "Rua das Flores, 102, Jardim Cuiabá, Cuiabá - MT, Brasil");
  assert.equal(addressQuery({ city: "Cuiabá" }), "");
});

test("picks the latest customer pin from the same conversation or customer", () => {
  const pins = [
    { id: "old", conversation_id: "v1", direction: "inbound", latitude: -15.6, longitude: -56.1, captured_at: "2026-09-01T00:00:00Z" },
    { id: "store", conversation_id: "v1", direction: "outbound", latitude: -15.6, longitude: -56.1, captured_at: "2026-11-30T13:00:00Z" },
    { id: "other", conversation_id: "v9", customer_id: "c9", direction: "inbound", latitude: -15.6, longitude: -56.1, captured_at: "2026-11-30T13:00:00Z" },
    { id: "used", customer_id: "c1", order_id: "o0", direction: "inbound", latitude: -15.6, longitude: -56.1, captured_at: "2026-11-30T13:30:00Z" },
    { id: "good", customer_id: "c1", direction: "inbound", latitude: -15.6, longitude: -56.1, captured_at: "2026-11-29T10:00:00Z" },
    { id: "after", conversation_id: "v1", direction: "inbound", latitude: -15.61, longitude: -56.1, captured_at: "2026-11-30T14:00:00Z" },
  ];
  assert.equal(pickLocatorEvidence(order, pins, now).id, "after");
  assert.equal(pickLocatorEvidence(order, pins.filter((p) => p.id !== "after"), now).id, "good");
  assert.equal(pickLocatorEvidence(order, pins.filter((p) => ["old", "store", "other", "used"].includes(p.id)), now), null);
});

test("street mentioned in the pin text", () => {
  assert.equal(streetMentioned({ address_text: "R. das Flores, 102 - Jardim Cuiabá" }, order.delivery_address), true);
  assert.equal(streetMentioned({ address_text: "Av. Fernando Corrêa" }, order.delivery_address), false);
  assert.equal(streetMentioned({}, order.delivery_address), false);
});

test("o pin do cliente vale mais que o endereço digitado; só pin muito longe vai para conferência", () => {
  assert.deepEqual(decideLocator({ distanceM: 120 }), { action: "confirm", reason: "near_address", distance_m: 120 });
  assert.equal(decideLocator({ distanceM: 900 }).action, "confirm");
  assert.equal(decideLocator({ distanceM: 900, streetMatch: true }).action, "confirm");
  assert.equal(decideLocator({ streetMatch: true }).action, "confirm");
  assert.deepEqual(decideLocator({}), { action: "confirm", reason: "customer_pin", distance_m: null });
  assert.deepEqual(decideLocator({ distanceM: 45000 }), { action: "review", reason: "far_from_address", distance_m: 45000 });
});

test("delivery-ops restores location confirmation and adds automatic locating", () => {
  const edge = readFileSync(new URL("../supabase/functions/delivery-ops-v1/index.ts", import.meta.url), "utf8");
  assert.match(edge, /async function confirmLocation\(/);
  assert.match(edge, /"auto_locate_orders"\) return respond/);
  assert.match(edge, /Deno\.env\.get\("GOOGLE_MAPS_API_KEY"\)/);
  assert.doesNotMatch(edge, /key=" \+|GOOGLE_MAPS_API_KEY\s*\)\s*;?\s*console/);
  const admin = readFileSync(new URL("../site/admin/delivery-admin.js", import.meta.url), "utf8");
  assert.match(admin, /api\("auto_locate_orders", "POST"/);
});
