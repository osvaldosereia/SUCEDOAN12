import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../site/admin/admin-auth.js", import.meta.url), "utf8");
const BASE = "https://fixture.supabase.test";
const FUNCTION_URL = BASE + "/functions/v1/site-admin-v1?action=baskets";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function load({ stored = {}, handoff = {}, allowUser = true, allowDesk = false, scope = "admin" } = {}) {
  const clock = { now: 1_800_000_000_000 };
  class FakeDate extends Date { static now() { return clock.now; } }
  const state = { calls: [], refreshes: 0, allowUser, allowDesk, reloads: 0, replaced: [] };
  const storage = new Map(Object.entries(stored));
  const tabStorage = new Map(Object.entries(handoff));
  const elements = new Map();
  const el = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, hidden: id === "admin-app", value: "", checked: true, disabled: false,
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
      return auth.startsWith("Bearer tok-") && state.allowUser ? json({ ok: true }) : json({ ok: false }, 401);
    }
    if (url.includes("/functions/v1/delivery-ops-v1") && url.includes("action=desk_me")) {
      const auth = headers.get("authorization") || "";
      return auth.startsWith("Bearer tok-") && (state.allowDesk || state.allowUser) ? json({ ok: true, who: "Jovenil", kind: state.allowUser ? "admin" : "desk" }) : json({ ok: false }, 401);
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
    sessionStorage: {
      getItem: (key) => (tabStorage.has(key) ? tabStorage.get(key) : null),
      setItem: (key, value) => tabStorage.set(key, String(value)),
      removeItem: (key) => tabStorage.delete(key),
    },
    location: { reload() { state.reloads += 1; }, replace(target) { state.replaced.push(target); } },
    fetch: backend,
  };
  const document = { getElementById: el, body: scope === "desk" ? { dataset: { adminScope: "desk" } } : { dataset: {} } };
  const sandbox = {
    window, document, Headers, Request, Response, URL, JSON, Promise, Date: FakeDate, console,
  };
  runInNewContext(source, sandbox);
  return { window, el, state, storage, tabStorage, clock };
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
  assert.ok(env.state.calls.some((c) => c.url.endsWith("/auth/v1/logout?scope=local")));
  assert.equal(env.state.reloads, 1);
});

test("aba com o código antigo salvo recebe o aviso e o código é apagado do aparelho", async () => {
  const env = load({ stored: { "dona-antonia-admin-access-v1": JSON.stringify({ accessCode: "codigo-antigo", expiresAt: Date.now() + 1e9 }) } });
  assert.equal(env.storage.has("dona-antonia-admin-access-v1"), false);
  assert.equal(env.el("admin-user-login-message").textContent, "O acesso por código foi encerrado. Entre com seu e-mail e senha.");
  assert.equal(env.el("admin-app").hidden, true);
  assert.equal(env.window.DonaAdminAuth.getCode(), "");
});

test("sem login individual, getCode devolve vazio", () => {
  assert.equal(load().window.DonaAdminAuth.getCode(), "");
});

// ---------------------------------------------------------------------------
// Entregador: login próprio, só a página de Entregas
// ---------------------------------------------------------------------------

const SESSION_KEY = "dona-antonia-admin-user-session-v1";
const HANDOFF_KEY = "dona-antonia-admin-handoff-v1";

test("entregador que entra no Admin completo é levado à página de Entregas, sem abrir o painel", async () => {
  const env = load({ allowUser: false, allowDesk: true });
  await signIn(env, { remember: true });
  assert.deepEqual(env.state.replaced, ["entregas.html"]);
  assert.equal(env.el("admin-app").hidden, true, "o painel do Admin não chega a abrir");
  assert.ok(env.storage.has(SESSION_KEY), "manter conectado: a sessão fica para a próxima página");
  assert.equal(env.tabStorage.has(HANDOFF_KEY), false);
  const asked = env.state.calls.map((c) => c.url);
  assert.ok(asked.some((u) => u.includes("site-admin-v1") && u.includes("action=admin_auth_check")));
  assert.ok(asked.some((u) => u.includes("delivery-ops-v1") && u.includes("action=desk_me")));
});

test("entregador que não marcou manter conectado leva a sessão só pela memória da aba", async () => {
  const env = load({ allowUser: false, allowDesk: true });
  await signIn(env, { remember: false });
  assert.deepEqual(env.state.replaced, ["entregas.html"]);
  assert.equal(env.storage.has(SESSION_KEY), false, "nada fica guardado no aparelho");
  const passed = JSON.parse(env.tabStorage.get(HANDOFF_KEY));
  assert.equal(passed.accessToken, "tok-1");
  assert.equal(passed.refreshToken, "ref-1");

  // a página de Entregas recebe a sessão, apaga a passagem e entra sem pedir a senha de novo
  const next = load({ allowUser: false, allowDesk: true, scope: "desk", handoff: Object.fromEntries(env.tabStorage) });
  await settle(); await settle();
  assert.equal(next.tabStorage.has(HANDOFF_KEY), false);
  assert.equal(next.el("admin-app").hidden, false);
  assert.equal(next.storage.has(SESSION_KEY), false, "continua sem guardar nada no aparelho");
  assert.deepEqual(next.state.replaced, []);
});

test("dono do Admin entra normalmente no Admin completo, sem ser levado a outra página", async () => {
  const env = load({ allowUser: true, allowDesk: false });
  await signIn(env);
  assert.deepEqual(env.state.replaced, []);
  assert.equal(env.el("admin-app").hidden, false);
  assert.equal(env.state.calls.some((c) => c.url.includes("delivery-ops-v1")), false, "quem é do Admin nem consulta a conta de entregador");
});

test("página de Entregas: entregador entra e vê a mesa; só consulta a mesa, nunca o Admin", async () => {
  const env = load({ allowUser: false, allowDesk: true, scope: "desk" });
  await signIn(env);
  assert.equal(env.el("admin-app").hidden, false);
  assert.equal(env.el("admin-login").hidden, true);
  assert.deepEqual(env.state.replaced, []);
  const asked = env.state.calls.map((c) => c.url);
  assert.equal(asked.some((u) => u.includes("site-admin-v1")), false);
  assert.ok(asked.some((u) => u.includes("delivery-ops-v1") && u.includes("action=desk_me")));
});

test("página de Entregas: o dono do Admin também pode entrar", async () => {
  const env = load({ allowUser: true, allowDesk: false, scope: "desk" });
  await signIn(env);
  assert.equal(env.el("admin-app").hidden, false);
});

test("página de Entregas: conta sem permissão é recusada com aviso próprio e não fica salva", async () => {
  const env = load({ allowUser: false, allowDesk: false, scope: "desk" });
  await signIn(env);
  assert.equal(env.el("admin-user-login-message").textContent, "Esta conta não tem permissão para acessar as entregas.");
  assert.equal(env.el("admin-app").hidden, true);
  assert.equal(env.storage.size, 0);
  assert.equal(env.tabStorage.size, 0);
});

test("acesso salvo de entregador: ao reabrir o Admin completo vai direto para a página de Entregas", async () => {
  const first = load({ allowUser: false, allowDesk: true });
  await signIn(first, { remember: true });
  const saved = Object.fromEntries(first.storage);
  const second = load({ allowUser: false, allowDesk: true, stored: saved });
  await settle(); await settle();
  assert.deepEqual(second.state.replaced, ["entregas.html"]);
  assert.equal(second.el("admin-app").hidden, true);
});

test("entregador desligado pelo dono: o acesso salvo é descartado e volta a pedir o login", async () => {
  const first = load({ allowUser: false, allowDesk: true, scope: "desk" });
  await signIn(first, { remember: true });
  const saved = Object.fromEntries(first.storage);
  const second = load({ allowUser: false, allowDesk: false, scope: "desk", stored: saved });
  await settle(); await settle();
  assert.equal(second.el("admin-app").hidden, true);
  assert.equal(second.storage.has(SESSION_KEY), false);
  assert.equal(second.el("admin-user-login-message").textContent, "O acesso salvo expirou. Entre novamente.");
});

test("o link antigo do app do entregador guardado no aparelho é apagado", () => {
  const env = load({ stored: { "dona-antonia-delivery-driver-token": "T".repeat(48) } });
  assert.equal(env.storage.has("dona-antonia-delivery-driver-token"), false);
});
