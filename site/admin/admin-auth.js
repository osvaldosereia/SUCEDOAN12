(() => {
  "use strict";

  const config = window.DONA_SITE_CONFIG || {};
  const supabaseUrl = String(config.supabaseUrl || "").replace(/\/$/, "");
  const publishableKey = config.publishableKey || "";
  const functionsPrefix = supabaseUrl + "/functions/v1/";
  const REMEMBERED_ACCESS_KEY = "dona-antonia-admin-access-v1";
  const USER_SESSION_KEY = "dona-antonia-admin-user-session-v1";
  const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const SESSION_RENEW_MS = 12 * 60 * 60 * 1000;
  const REFRESH_MARGIN_MS = 60 * 1000;
  const USER_SESSION_MARKER = "user-session";
  const nativeFetch = window.fetch.bind(window);
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------------------
  // Código de acesso (jeito antigo, mantido durante a transição)
  // ---------------------------------------------------------------------------

  function readRememberedAccess() {
    try {
      const raw = window.localStorage.getItem(REMEMBERED_ACCESS_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      const expiresAt = Number(saved && saved.expiresAt);
      if (!saved || typeof saved.accessCode !== "string" || !saved.accessCode ||
          !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        window.localStorage.removeItem(REMEMBERED_ACCESS_KEY);
        return null;
      }
      return { code: saved.accessCode, savedAt: Number(saved.savedAt) || 0 };
    } catch (_) {
      return null;
    }
  }

  function saveRememberedAccess(code) {
    const now = Date.now();
    try {
      window.localStorage.setItem(REMEMBERED_ACCESS_KEY, JSON.stringify({
        accessCode: code,
        savedAt: now,
        expiresAt: now + SESSION_TTL_MS,
      }));
      savedAt = now;
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearRememberedAccess() {
    try {
      window.localStorage.removeItem(REMEMBERED_ACCESS_KEY);
    } catch (_) {
      // The current tab can still be signed out if browser storage is unavailable.
    }
  }

  const rememberedAccess = readRememberedAccess();
  let activeCode = rememberedAccess ? rememberedAccess.code : "";
  let rememberAccess = Boolean(rememberedAccess);
  let savedAt = rememberedAccess ? rememberedAccess.savedAt : 0;

  async function verifyAccessCode(code) {
    if (!supabaseUrl || !publishableKey) throw new Error("A configuração do admin está incompleta.");
    const url = new URL(supabaseUrl + "/functions/v1/site-admin-v1");
    url.searchParams.set("action", "admin_auth_check");
    const response = await nativeFetch(url.toString(), {
      headers: { apikey: publishableKey, "x-admin-code": code },
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (data.error === "admin_auth_not_configured") {
      throw new Error("O código de acesso ainda não foi configurado no servidor.");
    }
    if (response.status === 401 || data.error === "admin_code_invalid") {
      throw new Error("Código de acesso inválido.");
    }
    if (!response.ok || data.ok === false) throw new Error("Não foi possível validar o código agora.");
  }

  // ---------------------------------------------------------------------------
  // Login individual (e-mail e senha pelo Supabase Auth)
  // ---------------------------------------------------------------------------

  let session = readUserSession();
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

  async function verifyUserToken(token) {
    const url = new URL(supabaseUrl + "/functions/v1/site-admin-v1");
    url.searchParams.set("action", "admin_auth_check");
    const response = await nativeFetch(url.toString(), {
      headers: { apikey: publishableKey, Authorization: "Bearer " + token },
      cache: "no-store",
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error("Esta conta não tem permissão para acessar o admin.");
    }
    if (!response.ok) throw new Error("Não foi possível confirmar o acesso agora. Tente novamente.");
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
    const headers = new Headers(source);
    headers.delete("x-admin-code");
    headers.set("authorization", "Bearer " + token);
    if (typeof Request !== "undefined" && input instanceof Request) {
      return nativeFetch(new Request(input, { ...(init || {}), headers }));
    }
    return nativeFetch(input, { ...(init || {}), headers });
  };

  window.DonaAdminAuth = {
    getCode: () => {
      if (session) return USER_SESSION_MARKER;
      if (rememberAccess && activeCode && Date.now() - savedAt >= SESSION_RENEW_MS) {
        rememberAccess = saveRememberedAccess(activeCode);
      }
      return activeCode;
    },
    isUserSession: () => Boolean(session),
    userEmail: () => (session ? session.email : ""),
  };

  // ---------------------------------------------------------------------------
  // Tela de entrada
  // ---------------------------------------------------------------------------

  function showApp() {
    $("admin-login").hidden = true;
    $("admin-app").hidden = false;
  }

  function showForm(which) {
    $("admin-user-login-form").hidden = which !== "user";
    $("admin-login-form").hidden = which !== "code";
    const focusTarget = $(which === "user" ? "admin-email" : "admin-access-code");
    if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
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
      await verifyUserToken(token);
      session.rememberUntil = Date.now() + SESSION_TTL_MS;
      persistUserSession();
      showApp();
    } catch (error) {
      const text = error instanceof Error ? error.message : "";
      if (text === "Esta conta não tem permissão para acessar o admin." || text === "expired") {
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

  async function restoreRememberedAccess() {
    if (!activeCode) return;
    const button = $("admin-login-button");
    const message = $("admin-login-message");
    button.disabled = true;
    button.textContent = "Restaurando…";
    message.textContent = "Conferindo o acesso salvo…";
    try {
      await verifyAccessCode(activeCode);
      saveRememberedAccess(activeCode);
      showApp();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "";
      if (errorMessage === "Código de acesso inválido.") {
        activeCode = "";
        rememberAccess = false;
        clearRememberedAccess();
        message.textContent = "O acesso salvo expirou. Digite o código novamente.";
      } else {
        message.textContent = "Não foi possível confirmar o acesso salvo. Confira a conexão e tente novamente.";
      }
    } finally {
      button.disabled = false;
      button.textContent = "Acessar admin";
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
      await verifyUserToken(candidate.accessToken);
      clearRememberedAccess();
      activeCode = "";
      rememberAccess = false;
      session = candidate;
      persistUserSession();
      $("admin-password").value = "";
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

  $("admin-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("admin-access-code");
    const button = $("admin-login-button");
    const message = $("admin-login-message");
    const rememberCheckbox = $("admin-remember-login");
    const code = input.value;
    const shouldRemember = Boolean(rememberCheckbox && rememberCheckbox.checked);
    button.disabled = true;
    button.textContent = "Validando…";
    message.textContent = "";
    activeCode = "";
    rememberAccess = false;
    try {
      await verifyAccessCode(code);
      activeCode = code;
      rememberAccess = shouldRemember;
      if (shouldRemember) {
        if (!saveRememberedAccess(code)) {
          rememberAccess = false;
          rememberCheckbox.checked = false;
        }
      } else {
        clearRememberedAccess();
      }
      input.value = "";
      showApp();
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : "Não foi possível validar o código agora.";
      input.focus();
      input.select();
    } finally {
      button.disabled = false;
      button.textContent = "Acessar admin";
    }
  });

  $("admin-use-code").addEventListener("click", () => showForm("code"));
  $("admin-use-password").addEventListener("click", () => showForm("user"));

  $("admin-logout").addEventListener("click", async () => {
    const token = session ? session.accessToken : "";
    activeCode = "";
    rememberAccess = false;
    clearRememberedAccess();
    clearUserSession();
    if (token) {
      try {
        await nativeFetch(supabaseUrl + "/auth/v1/logout", {
          method: "POST",
          headers: { apikey: publishableKey, Authorization: "Bearer " + token },
        });
      } catch (_) {
        // Sair no aparelho já foi feito; encerrar no servidor é um extra.
      }
    }
    window.location.reload();
  });

  if (session) {
    restoreUserSession();
  } else if (activeCode) {
    showForm("code");
    restoreRememberedAccess();
  }
})();
