import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/admin/admin-auth.js", import.meta.url), "utf8");
const BASE = "https://fixture.supabase.test";
const FUNCTION_URL = BASE + "/functions/v1/site-admin-v1?action=baskets";
const LEGACY_CODE = "codigo-antigo-valido-123";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function load({ stored = {}, allowUser = true } = {}) {
  const clock = { now: 1_800_000_000_000 };
  class FakeDate extends Date { static now() { return clock.now; } }
  const state = { calls: [], refreshes: 0, allowUser, reloads: 0 };
  const storage = new Map(Object.entries(stored));
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, hidden: id === "admin-app" || id === "admin-login-form", value: "", checked: true, disabled: false,
        textContent: "", handlers: {},
        addEventListener(type, handler) { this.handlers[type] = handler; },
        focus() {}, select() {},
      });
    }
    return elements.get(id);
  };
  const backend = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const headers = new Headers(init.headers || (input && input.headers));
    state.calls.push({ url, headers, method: init.method || "GET" });
    if (url.includes("grant_type=password")) {
      const body = JSON.parse(init.body);
      return body.password === "senha-certa-123456"
        ? json({ access_token: "tok-1", refresh_token: "ref-1", expires_in: 3600 })
        : json({ error: "invalid_grant" }, 400);
    }
    if (url.includes("grant_type=refresh_token")) {
      state.refreshes += 1;
      return json({ access_token: "tok-novo-" + state.refreshes, refresh_token: "ref-2", expires_in: 3600 });
    }
    if (url.includes("/auth/v1/logout")) return new Response(null, { status: 204 });
    if (url.includes("action=admin_auth_check")) {
      const auth = headers.get("authorization") || "";
      const code = headers.get("x-admin-code");
      if (code) return code === LEGACY_CODE ? json({ ok: true }) : json({ ok: false, error: "admin_code_invalid" }, 401);
      return auth.startsWith("Bearer tok-") && state.allowUser ? json({ ok: true }) : json({ ok: false }, 401);
    }
    return json({ ok: true });
  };
  const window = {
    DONA_SITE_CONFIG: { supabaseUrl: BASE, publishableKey: "chave-publica-de-teste" },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    location: { reload() { state.reloads += 1; } },
    fetch: backend,
  };
  const sandbox = {
    window, document: { getElementById: el }, Headers, Request, Response, URL, JSON, Promise, Date: FakeDate, console,
  };
  runInNewContext(source, sandbox);
  return { window, el, state, storage, clock };
}

const submit = (target) => target.handlers.submit({ preventDefault() {} });
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function signIn(env, { remember = true, password = "senha-certa-123456" } = {}) {
  env.el("admin-email").value = "dono@donaantonia.test";
  env.el("admin-password").value = password;
  env.el("admin-user-remember").checked = remember;
  await submit(env.el("admin-user-login-form"));
}

test("sem login individual, as chamadas seguem com o código sem alteração", async () => {
  const env = load();
  await env.window.fetch(FUNCTION_URL, { headers: { apikey: "k", "x-admin-code": "abc" } });
  const call = env.state.calls.at(-1);
  assert.equal(call.headers.get("x-admin-code"), "abc");
  assert.equal(call.headers.get("authorization"), null);
});

test("entrar com e-mail e senha mostra o painel e troca o código pelo token", async () => {
  const env = load();
  await signIn(env);
  assert.equal(env.el("admin-app").hidden, false);
  assert.equal(env.el("admin-login").hidden, true);
  assert.equal(env.window.DonaAdminAuth.getCode(), "user-session");
  assert.equal(env.window.DonaAdminAuth.userEmail(), "dono@donaantonia.test");

  await env.window.fetch(FUNCTION_URL, { headers: { apikey: "k", "x-admin-code": env.window.DonaAdminAuth.getCode() } });
  const call = env.state.calls.at(-1);
  assert.equal(call.headers.get("authorization"), "Bearer tok-1");
  assert.equal(call.headers.get("x-admin-code"), null);
  assert.equal(call.headers.get("apikey"), "k");

  await env.window.fetch("https://outro-site.test/x", { headers: { "x-admin-code": "abc" } });
  assert.equal(env.state.calls.at(-1).headers.get("authorization"), null);
});

test("senha errada mostra o aviso e não guarda nada", async () => {
  const env = load();
  await signIn(env, { password: "errada" });
  assert.equal(env.el("admin-user-login-message").textContent, "E-mail ou senha incorretos.");
  assert.equal(env.el("admin-app").hidden, true);
  assert.equal(env.storage.size, 0);
  assert.equal(env.window.DonaAdminAuth.getCode(), "");
});

test("conta que não é administradora é recusada e não fica salva", async () => {
  const env = load({ allowUser: false });
  await signIn(env);
  assert.equal(env.el("admin-user-login-message").textContent, "Esta conta não tem permissão para acessar o admin.");
  assert.equal(env.el("admin-app").hidden, true);
  assert.equal(env.storage.size, 0);
});

test("perto de vencer, o token é renovado uma única vez mesmo com várias chamadas juntas", async () => {
  const env = load();
  await signIn(env);
  env.clock.now += 3600_000 - 30_000;
  await Promise.all([1, 2, 3].map(() => env.window.fetch(FUNCTION_URL, { headers: { "x-admin-code": "user-session" } })));
  assert.equal(env.state.refreshes, 1);
  const tokens = env.state.calls.filter((c) => c.url.startsWith(FUNCTION_URL)).map((c) => c.headers.get("authorization"));
  assert.deepEqual(tokens, ["Bearer tok-novo-1", "Bearer tok-novo-1", "Bearer tok-novo-1"]);
});

test("manter conectado guarda a sessão e o próximo carregamento entra sem pedir senha", async () => {
  const first = load();
  await signIn(first, { remember: true });
  const saved = Object.fromEntries(first.storage);
  assert.ok(saved["dona-antonia-admin-user-session-v1"]);

  const second = load({ stored: saved });
  await settle();
  await settle();
  assert.equal(second.el("admin-app").hidden, false);
  assert.equal(second.window.DonaAdminAuth.getCode(), "user-session");
});

test("sem marcar manter conectado, nada fica guardado no aparelho", async () => {
  const env = load();
  await signIn(env, { remember: false });
  assert.equal(env.el("admin-app").hidden, false);
  assert.equal(env.storage.has("dona-antonia-admin-user-session-v1"), false);
});

test("sair apaga a sessão, avisa o servidor e recarrega a página", async () => {
  const env = load();
  await signIn(env);
  await env.el("admin-logout").handlers.click();
  assert.equal(env.storage.has("dona-antonia-admin-user-session-v1"), false);
  assert.ok(env.state.calls.some((c) => c.url.endsWith("/auth/v1/logout")));
  assert.equal(env.state.reloads, 1);
});

test("o código de acesso antigo continua funcionando pelo link da tela", async () => {
  const env = load();
  env.el("admin-use-code").handlers.click();
  assert.equal(env.el("admin-login-form").hidden, false);
  assert.equal(env.el("admin-user-login-form").hidden, true);

  env.el("admin-access-code").value = LEGACY_CODE;
  await submit(env.el("admin-login-form"));
  assert.equal(env.el("admin-app").hidden, false);
  assert.equal(env.window.DonaAdminAuth.getCode(), LEGACY_CODE);

  await env.window.fetch(FUNCTION_URL, { headers: { "x-admin-code": LEGACY_CODE } });
  assert.equal(env.state.calls.at(-1).headers.get("x-admin-code"), LEGACY_CODE);
});

test("código antigo errado mostra o aviso", async () => {
  const env = load();
  env.el("admin-access-code").value = "errado-errado-12345";
  await submit(env.el("admin-login-form"));
  assert.equal(env.el("admin-login-message").textContent, "Código de acesso inválido.");
  assert.equal(env.el("admin-app").hidden, true);
});
