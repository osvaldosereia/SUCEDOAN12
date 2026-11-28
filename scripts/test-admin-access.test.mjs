import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAdminRequest, FAILURE_LIMIT } from "../supabase/functions/_shared/admin-access-core-v1.mjs";

const SECRET = "codigo-secreto-de-teste-123";

function fakeDeps(overrides = {}) {
  const state = { failures: 0, recorded: 0, logs: [] };
  const deps = {
    verifyCode: (supplied) => (supplied === SECRET ? "valid" : "invalid"),
    log: (message) => state.logs.push(message),
    originKey: async () => "origem",
    tooManyFailures: async () => state.failures >= FAILURE_LIMIT,
    recordFailure: async () => { state.recorded += 1; state.failures += 1; },
    getUser: async (token) => (token === "token-dono" ? { id: "u-dono" }
      : token === "token-sem-papel" ? { id: "u-estranho" }
      : token === "token-leitor" ? { id: "u-leitor" }
      : token === "token-inativo" ? { id: "u-inativo" } : null),
    getAdminUser: async (id) => ({
      "u-dono": { role: "owner", is_active: true, display_name: "Osvaldo" },
      "u-leitor": { role: "viewer", is_active: true, display_name: "Leitor" },
      "u-inativo": { role: "owner", is_active: false, display_name: "Inativo" },
    })[id] || null,
    ...overrides,
  };
  return { deps, state };
}

const request = (headers, method = "POST") => new Request("https://fixture.test/", { method, headers });

test("o código de acesso correto continua entrando", async () => {
  const { deps } = fakeDeps();
  const result = await evaluateAdminRequest(request({ "x-admin-code": SECRET }), deps);
  assert.deepEqual(result, { status: "valid", kind: "code", role: "owner", userId: null });
});

test("código errado é recusado e registrado como tentativa", async () => {
  const { deps, state } = fakeDeps();
  const result = await evaluateAdminRequest(request({ "x-admin-code": "errado" }), deps);
  assert.equal(result.status, "invalid");
  assert.equal(state.recorded, 1);
});

test("depois de 10 erros a origem é bloqueada, mesmo com o código certo", async () => {
  const { deps } = fakeDeps();
  for (let i = 0; i < FAILURE_LIMIT; i += 1) {
    await evaluateAdminRequest(request({ "x-admin-code": "errado" }), deps);
  }
  const result = await evaluateAdminRequest(request({ "x-admin-code": SECRET }), deps);
  assert.equal(result.status, "rate_limited");
});

test("sem segredo configurado no servidor o código responde not_configured", async () => {
  const { deps } = fakeDeps({ verifyCode: () => "not_configured" });
  const result = await evaluateAdminRequest(request({ "x-admin-code": SECRET }), deps);
  assert.equal(result.status, "not_configured");
});

test("o dono entra com o login individual", async () => {
  const { deps } = fakeDeps();
  const result = await evaluateAdminRequest(request({ authorization: "Bearer token-dono" }), deps);
  assert.deepEqual(result, { status: "valid", kind: "user", role: "owner", userId: "u-dono", name: "Osvaldo" });
});

test("cabeçalho x-admin-code vazio não atrapalha o login individual", async () => {
  const { deps } = fakeDeps();
  const result = await evaluateAdminRequest(request({ "x-admin-code": "", authorization: "Bearer token-dono" }), deps);
  assert.equal(result.status, "valid");
  assert.equal(result.kind, "user");
});

test("o login individual não passa pelo limite de tentativas do código", async () => {
  const { deps, state } = fakeDeps();
  state.failures = FAILURE_LIMIT + 5;
  const result = await evaluateAdminRequest(request({ authorization: "Bearer token-dono" }), deps);
  assert.equal(result.status, "valid");
});

test("conta que não é administradora é barrada", async () => {
  const { deps } = fakeDeps();
  const result = await evaluateAdminRequest(request({ authorization: "Bearer token-sem-papel" }), deps);
  assert.equal(result.status, "forbidden");
});

test("administrador desativado é barrado", async () => {
  const { deps } = fakeDeps();
  const result = await evaluateAdminRequest(request({ authorization: "Bearer token-inativo" }), deps);
  assert.equal(result.status, "forbidden");
});

test("leitor só consegue ler", async () => {
  const { deps } = fakeDeps();
  const leitura = await evaluateAdminRequest(request({ authorization: "Bearer token-leitor" }, "GET"), deps);
  const escrita = await evaluateAdminRequest(request({ authorization: "Bearer token-leitor" }, "POST"), deps);
  assert.equal(leitura.status, "valid");
  assert.equal(escrita.status, "forbidden");
});

test("token inválido, chave pública e falta de credencial são recusados", async () => {
  const { deps } = fakeDeps();
  assert.equal((await evaluateAdminRequest(request({ authorization: "Bearer sb_publishable_qualquer" }), deps)).status, "invalid");
  assert.equal((await evaluateAdminRequest(request({}), deps)).status, "invalid");
});

test("falha ao consultar o banco nunca libera o acesso", async () => {
  const { deps, state } = fakeDeps({
    getAdminUser: async () => { throw new Error("banco fora do ar"); },
  });
  const result = await evaluateAdminRequest(request({ authorization: "Bearer token-dono" }), deps);
  assert.equal(result.status, "invalid");
  assert.ok(state.logs.includes("admin_access_admin_lookup_failed"));
});

test("falha na tabela de tentativas não bloqueia o dono com o código certo", async () => {
  const { deps } = fakeDeps({
    tooManyFailures: async () => { throw new Error("tabela ausente"); },
    recordFailure: async () => { throw new Error("tabela ausente"); },
  });
  assert.equal((await evaluateAdminRequest(request({ "x-admin-code": SECRET }), deps)).status, "valid");
  assert.equal((await evaluateAdminRequest(request({ "x-admin-code": "errado" }), deps)).status, "invalid");
});
