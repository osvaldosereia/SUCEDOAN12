(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const supabaseUrl = String(config.supabaseUrl || "").replace(/\/$/, "");
  const publishableKey = config.publishableKey || "";
  const functionsPrefix = supabaseUrl + "/functions/v1/";
  const REMEMBERED_ACCESS_KEY = "dona-antonia-admin-access-v1";
  const USER_SESSION_KEY = "dona-antonia-admin-user-session-v1";
  const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const REFRESH_MARGIN_MS = 60 * 1000;
  const USER_SESSION_MARKER = "user-session";
  // Entregador não usa o Admin inteiro: tem login próprio e só a página de Entregas (entregas.html).
  // data-admin-scope="desk" marca essa página; no Admin completo o login de entregador leva até ela.
  const DESK_PAGE = "entregas.html";
  const HANDOFF_KEY = "dona-antonia-admin-handoff-v1";
  const LEGACY_DRIVER_TOKEN_KEY = "dona-antonia-delivery-driver-token";
  const scope = (document.body && document.body.dataset && document.body.dataset.adminScope) === "desk" ? "desk" : "admin";
  const nativeFetch = window.fetch.bind(window);
  const $ = (id) => document.getElementById(id);

  // O código de acesso compartilhado foi desligado em 28/11/2026. Quem ainda tem o código salvo
  // neste aparelho é avisado e precisa entrar com e-mail e senha.
  let legacyCodeWasSaved = false;
  try {
    legacyCodeWasSaved = Boolean(window.localStorage.getItem(REMEMBERED_ACCESS_KEY));
    window.localStorage.removeItem(REMEMBERED_ACCESS_KEY);
    // O app do entregador por link acabou: o link antigo guardado neste aparelho não vale mais.
    window.localStorage.removeItem(LEGACY_DRIVER_TOKEN_KEY);
  } catch (_) {
    // Sem armazenamento, não há código salvo para remover.
  }

  // ---------------------------------------------------------------------------
  // Login individual (e-mail e senha pelo Supabase Auth)
  // ---------------------------------------------------------------------------

  let session = readUserSession() || takeHandoff();
  let refreshing = null;

  function readUserSession() {
    try {
      const raw = window.localStorage.getItem(USER_SESSION_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved.accessToken !== "string" || typeof saved.refreshToken !== "string" ||
          !Number.isFinite(Number(saved.rememberUntil)) || Number(saved.rememberUntil) <= Date.now()) {
        window.localStorage.removeItem(USER_SESSION_KEY);
        return null;
      }
      return { ...saved, expiresAt: Number(saved.expiresAt) || 0, remember: true };
    } catch (_) {
      return null;
    }
  }

  // Quem não marcou "manter conectado" e é levado do Admin para a página de Entregas leva a sessão só até lá,
  // pela memória da aba (sessionStorage), sem guardar nada no aparelho.
  function takeHandoff() {
    try {
      const raw = window.sessionStorage.getItem(HANDOFF_KEY);
      if (!raw) return null;
      window.sessionStorage.removeItem(HANDOFF_KEY);
      const saved = JSON.parse(raw);
      if (!saved || typeof saved.accessToken !== "string" || typeof saved.refreshToken !== "string") return null;
      return { ...saved, expiresAt: Number(saved.expiresAt) || 0, rememberUntil: Date.now() + SESSION_TTL_MS, remember: false };
    } catch (_) {
      return null;
    }
  }

  function goToDeskPage() {
    if (session && !session.remember) {
      try {
        window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({
          accessToken: session.accessToken, refreshToken: session.refreshToken, expiresAt: session.expiresAt, email: session.email,
        }));
      } catch (_) {
        // Sem a passagem, a página de Entregas apenas pede o login de novo.
      }
    }
    window.location.replace(DESK_PAGE);
  }

  function persistUserSession() {
    if (!session) return;
    try {
      if (session.remember) {
        window.localStorage.setItem(USER_SESSION_KEY, JSON.stringify({
          accessToken: session.accessToken,
          refreshToken: session.refreshToken,
          expiresAt: session.expiresAt,
          rememberUntil: session.rememberUntil,
          email: session.email,
        }));
      } else {
        window.localStorage.removeItem(USER_SESSION_KEY);
      }
    } catch (_) {
      session.remember = false;
    }
  }

  function clearUserSession() {
    session = null;
    refreshing = null;
    try {
      window.localStorage.removeItem(USER_SESSION_KEY);
    } catch (_) {
      // Sem armazenamento, a sessão em memória já foi descartada.
    }
  }

  function buildSession(data, email, remember, previous) {
    const lifetime = Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : 55 * 60 * 1000;
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || (previous && previous.refreshToken) || "",
      expiresAt: Date.now() + lifetime,
      rememberUntil: Date.now() + SESSION_TTL_MS,
      email: email || (data.user && data.user.email) || (previous && previous.email) || "",
      remember: Boolean(remember),
    };
  }

  async function authRequest(grant, body) {
    const response = await nativeFetch(supabaseUrl + "/auth/v1/token?grant_type=" + grant, {
      method: "POST",
      headers: { apikey: publishableKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  }

  async function passwordLogin(email, password, remember) {
    if (!supabaseUrl || !publishableKey) throw new Error("A configuração do admin está incompleta.");
    const { response, data } = await authRequest("password", { email, password });
    if (!response.ok || !data.access_token) {
      if (response.status === 429) throw new Error("Muitas tentativas. Aguarde alguns minutos e tente de novo.");
      if (response.status === 400 || response.status === 401 || response.status === 422) {
        throw new Error("E-mail ou senha incorretos.");
      }
      throw new Error("Não foi possível entrar agora. Tente novamente.");
    }
    return buildSession(data, email, remember, null);
  }

  async function checkAccess(path, action, token) {
    const url = new URL(supabaseUrl + "/functions/v1/" + path);
    url.searchParams.set("action", action);
    return nativeFetch(url.toString(), {
      headers: { apikey: publishableKey, Authorization: "Bearer " + token },
      cache: "no-store",
    });
  }

  // Devolve "admin" (conta do Admin completo) ou "desk" (conta de entregador: só a mesa de entregas).
  async function verifyUserToken(token) {
    if (scope === "admin") {
      const admin = await checkAccess("site-admin-v1", "admin_auth_check", token);
      if (admin.ok) return "admin";
      if (admin.status !== 401 && admin.status !== 403) throw new Error("Não foi possível confirmar o acesso agora. Tente novamente.");
    }
    // Página de Entregas: aceita o dono/equipe do Admin e o entregador. No Admin completo, só chega aqui quem não é do Admin.
    const desk = await checkAccess("delivery-ops-v1", "desk_me", token);
    if (desk.ok) return "desk";
    if (desk.status === 401 || desk.status === 403) {
      throw new Error(scope === "desk" ? "Esta conta não tem permissão para acessar as entregas." : "Esta conta não tem permissão para acessar o admin.");
    }
    throw new Error("Não foi possível confirmar o acesso agora. Tente novamente.");
  }

  // Devolve um token válido, renovando a sessão quando falta pouco para vencer.
  async function freshAccessToken() {
    if (!session) return "";
    if (session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session.accessToken;
    if (!refreshing) {
      const current = session;
      refreshing = (async () => {
        const { response, data } = await authRequest("refresh_token", { refresh_token: current.refreshToken });
        if (!response.ok || !data.access_token) {
          if (response.status >= 500 || response.status === 0) throw new Error("refresh_unavailable");
          clearUserSession();
          return "";
        }
        session = buildSession(data, current.email, current.remember, current);
        persistUserSession();
        return session.accessToken;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  // Com login individual, troca o código pelo token do usuário em toda chamada às funções do admin.
  window.fetch = async function adminAwareFetch(input, init) {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input && input.url) || "";
    if (!session || !url.startsWith(functionsPrefix)) return nativeFetch(input, init);
    let token = "";
    try {
      token = await freshAccessToken();
    } catch (_) {
      return nativeFetch(input, init);
    }
    if (!token) {
      window.location.reload();
      return nativeFetch(input, init);
    }
    const source = init && init.headers ? init.headers : (input && input.headers) || undefined;
    const send = (accessToken) => {
      const headers = new Headers(source);
      headers.delete("x-admin-code");
      headers.set("authorization", "Bearer " + accessToken);
      if (typeof Request !== "undefined" && input instanceof Request) {
        return nativeFetch(new Request(input, { ...(init || {}), headers }));
      }
      return nativeFetch(input, { ...(init || {}), headers });
    };
    const response = await send(token);
    if (response.status !== 401 || !session) return response;
    // 401 com sessão salva: renova o token uma vez e repete. Se a sessão foi encerrada
    // (por exemplo, ao sair em outro aparelho), volta para a tela de entrada em vez de falhar em cada botão.
    try {
      session.expiresAt = 0;
      const renewed = await freshAccessToken();
      if (!renewed) { window.location.reload(); return response; }
      const retry = await send(renewed);
      if (retry.status === 401) { clearUserSession(); window.location.reload(); }
      return retry;
    } catch (_) {
      return response;
    }
  };

  window.DonaAdminAuth = {
    getCode: () => (session ? USER_SESSION_MARKER : ""),
    isUserSession: () => Boolean(session),
    userEmail: () => (session ? session.email : ""),
  };

  // ---------------------------------------------------------------------------
  // Tela de entrada
  // ---------------------------------------------------------------------------

  function showApp() {
    $("admin-login").hidden = true;
    $("admin-app").hidden = false;
    // Avisa os módulos (ex.: alerta das Cestas no menu) que o painel está liberado.
    try {
      if (typeof CustomEvent === "function" && typeof document.dispatchEvent === "function") document.dispatchEvent(new CustomEvent("dona-admin-ready"));
    } catch (_) { /* sem ouvintes: nada a fazer */ }
  }

  async function restoreUserSession() {
    const button = $("admin-user-login-button");
    const message = $("admin-user-login-message");
    button.disabled = true;
    button.textContent = "Restaurando…";
    message.textContent = "Conferindo o acesso salvo…";
    try {
      const token = await freshAccessToken();
      if (!token) throw new Error("expired");
      const kind = await verifyUserToken(token);
      session.rememberUntil = Date.now() + SESSION_TTL_MS;
      persistUserSession();
      if (scope === "admin" && kind === "desk") { goToDeskPage(); return; }
      showApp();
    } catch (error) {
      const text = error instanceof Error ? error.message : "";
      if (text === "Esta conta não tem permissão para acessar o admin." || text === "Esta conta não tem permissão para acessar as entregas." || text === "expired") {
        clearUserSession();
        message.textContent = "O acesso salvo expirou. Entre novamente.";
      } else {
        message.textContent = "Não foi possível confirmar o acesso salvo. Confira a conexão e tente novamente.";
      }
    } finally {
      button.disabled = false;
      button.textContent = "Entrar";
    }
  }

  $("admin-user-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = String($("admin-email").value || "").trim();
    const password = String($("admin-password").value || "");
    const button = $("admin-user-login-button");
    const message = $("admin-user-login-message");
    const remember = Boolean($("admin-user-remember") && $("admin-user-remember").checked);
    button.disabled = true;
    button.textContent = "Entrando…";
    message.textContent = "";
    try {
      const candidate = await passwordLogin(email, password, remember);
      const kind = await verifyUserToken(candidate.accessToken);
      session = candidate;
      persistUserSession();
      $("admin-password").value = "";
      if (scope === "admin" && kind === "desk") { goToDeskPage(); return; }
      showApp();
    } catch (error) {
      clearUserSession();
      message.textContent = error instanceof Error ? error.message : "Não foi possível entrar agora.";
      $("admin-password").value = "";
      $("admin-password").focus();
    } finally {
      button.disabled = false;
      button.textContent = "Entrar";
    }
  });

  $("admin-logout").addEventListener("click", async () => {
    const token = session ? session.accessToken : "";
    clearUserSession();
    if (token) {
      try {
        await nativeFetch(supabaseUrl + "/auth/v1/logout?scope=local", {
          method: "POST",
          headers: { apikey: publishableKey, Authorization: "Bearer " + token },
        });
      } catch (_) {
        // Sair no aparelho já foi feito; encerrar no servidor é um extra.
        // scope=local: sair aqui não derruba o login dos outros aparelhos da mesma conta.
      }
    }
    window.location.reload();
  });

  if (session) {
    restoreUserSession();
  } else if (legacyCodeWasSaved) {
    $("admin-user-login-message").textContent =
      "O acesso por código foi encerrado. Entre com seu e-mail e senha.";
  }
})();
