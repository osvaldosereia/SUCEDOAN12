// Regra única de acesso ao Admin.
//
// Aceita dois jeitos de entrar:
//   1. Login individual: cabeçalho `Authorization: Bearer <token do usuário>`. O usuário precisa
//      existir em `admin_users` e estar ativo. Quem tem o papel `viewer` só faz leitura.
//   2. Código de acesso antigo: cabeçalho `x-admin-code`. Fica ativo durante a transição e
//      bloqueia a origem depois de muitas tentativas erradas.
//
// A lógica fica separada das chamadas ao Supabase (`deps`) para ser testada sem rede.

export const FAILURE_LIMIT = 10;
export const FAILURE_WINDOW_MINUTES = 15;

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function bearerToken(req) {
  return (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
}

export async function evaluateAdminRequest(req, deps) {
  const code = req.headers.get("x-admin-code");

  if (code) {
    const origin = await deps.originKey(req);
    try {
      if (await deps.tooManyFailures(origin)) return { status: "rate_limited" };
    } catch (error) {
      deps.log("admin_access_rate_check_failed", error);
    }
    const result = deps.verifyCode(code);
    if (result === "valid") return { status: "valid", kind: "code", role: "owner", userId: null };
    if (result === "not_configured") return { status: "not_configured" };
    try {
      await deps.recordFailure(origin);
    } catch (error) {
      deps.log("admin_access_record_failure_failed", error);
    }
    return { status: "invalid" };
  }

  const token = bearerToken(req);
  if (!token) return { status: "invalid" };

  let user;
  try {
    user = await deps.getUser(token);
  } catch (error) {
    deps.log("admin_access_user_lookup_failed", error);
    return { status: "invalid" };
  }
  if (!user || !user.id) return { status: "invalid" };

  let row;
  try {
    row = await deps.getAdminUser(user.id);
  } catch (error) {
    deps.log("admin_access_admin_lookup_failed", error);
    return { status: "invalid" };
  }
  if (!row || row.is_active !== true) return { status: "forbidden" };

  const role = String(row.role || "viewer");
  if (role === "viewer" && !READ_METHODS.has(String(req.method || "GET").toUpperCase())) {
    return { status: "forbidden" };
  }
  return { status: "valid", kind: "user", role, userId: user.id, name: row.display_name || null };
}
