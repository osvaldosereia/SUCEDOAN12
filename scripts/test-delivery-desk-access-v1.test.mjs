import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { DESK_DEFAULT_NAME, evaluateDeskUser } from "../supabase/functions/_shared/delivery-desk-access-v1.mjs";
import { evaluateAdminRequest } from "../supabase/functions/_shared/admin-access-core-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const USER = "7f6e1c52-0d3a-4c1e-9a11-111111111111";

function deps({ users = { "tok-entregador": USER }, desk = { [USER]: { is_active: true, display_name: "Jovenil" } }, failUser = false, failDesk = false } = {}) {
  const logs = [];
  return {
    logs,
    log: (message) => logs.push(message),
    async getUser(token) { if (failUser) throw new Error("auth fora do ar"); return users[token] ? { id: users[token] } : null; },
    async getDeskUser(userId) { if (failDesk) throw new Error("banco fora do ar"); return desk[userId] || null; },
  };
}

test("entregador cadastrado e ativo entra, com o nome que o dono cadastrou", async () => {
  assert.deepEqual(await evaluateDeskUser("tok-entregador", deps()), { status: "valid", kind: "desk", userId: USER, name: "Jovenil" });
  assert.deepEqual(await evaluateDeskUser("  tok-entregador  ", deps()), { status: "valid", kind: "desk", userId: USER, name: "Jovenil" });
});

test("sem nome cadastrado vira Entregador; nome comprido ou com espaços sobrando é arrumado", async () => {
  const none = deps({ desk: { [USER]: { is_active: true, display_name: "   " } } });
  assert.equal((await evaluateDeskUser("tok-entregador", none)).name, DESK_DEFAULT_NAME);
  const messy = deps({ desk: { [USER]: { is_active: true, display_name: "  João   da   Silva " + "x".repeat(200) } } });
  const name = (await evaluateDeskUser("tok-entregador", messy)).name;
  assert.ok(name.startsWith("João da Silva x"));
  assert.ok(name.length <= 80);
});

test("conta que existe mas não é de entregador, ou foi desligada, é recusada", async () => {
  assert.deepEqual(await evaluateDeskUser("tok-entregador", deps({ desk: {} })), { status: "forbidden" });
  assert.deepEqual(await evaluateDeskUser("tok-entregador", deps({ desk: { [USER]: { is_active: false, display_name: "Jovenil" } } })), { status: "forbidden" });
  assert.deepEqual(await evaluateDeskUser("tok-entregador", deps({ desk: { [USER]: { is_active: "true", display_name: "Jovenil" } } })), { status: "forbidden" }, "só true de verdade vale");
});

test("token vazio, inventado ou vencido é inválido e nem consulta o cadastro", async () => {
  const d = deps();
  let looked = 0;
  d.getDeskUser = async () => { looked += 1; return null; };
  for (const token of ["", "   ", null, undefined, "tok-inventado"]) assert.deepEqual(await evaluateDeskUser(token, d), { status: "invalid" }, String(token));
  assert.equal(looked, 0);
});

test("se o login ou o banco estiverem fora do ar, responde indisponível (não derruba a sessão de ninguém)", async () => {
  const a = deps({ failUser: true });
  assert.deepEqual(await evaluateDeskUser("tok-entregador", a), { status: "unavailable" });
  assert.deepEqual(a.logs, ["desk_access_user_lookup_failed"]);
  const b = deps({ failDesk: true });
  assert.deepEqual(await evaluateDeskUser("tok-entregador", b), { status: "unavailable" });
  assert.deepEqual(b.logs, ["desk_access_row_lookup_failed"]);
});

test("o login de entregador não passa pela conferência do Admin: todas as outras funções o recusam", async () => {
  // O entregador não está em admin_users: a regra única do Admin responde "forbidden", igual a qualquer conta sem acesso.
  const req = new Request("https://x.test/fn", { method: "POST", headers: { authorization: "Bearer tok-entregador" } });
  const adminDeps = {
    verifyCode: () => "invalid", originKey: async () => "o", tooManyFailures: async () => false, recordFailure: async () => {}, log() {},
    getUser: async () => ({ id: USER }),
    getAdminUser: async () => null,
  };
  assert.deepEqual(await evaluateAdminRequest(req, adminDeps), { status: "forbidden" });
});

test("servidor: a mesa aceita o Admin e o login de entregador; o resto do Admin continua só para o Admin", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  assert.match(edge, /import \{ evaluateDeskUser \} from "\.\.\/_shared\/delivery-desk-access-v1\.mjs"/);
  const start = edge.indexOf("async function deskCaller(req: Request)");
  const body = edge.slice(start, edge.indexOf("function deskRpcError", start));
  assert.match(body, /const access = await verifyAdminRequest\(req\)/);
  assert.match(body, /if \(access\.status === "valid"\) return \{ kind: "admin", label: clean\(access\.name, 80\) \|\| "Admin" \}/);
  assert.match(body, /access\.status === "forbidden" && !req\.headers\.get\("x-admin-code"\)/);
  assert.match(body, /if \(desk\.status === "valid"\) return \{ kind: "desk", label: desk\.name, userId: desk\.userId \}/);
  assert.match(body, /if \(desk\.status === "unavailable"\) throw new ApiFailure\("desk_access_unavailable", 503\)/);
  assert.match(body, /throw new ApiFailure\("admin_code_invalid", 401\)/);
  assert.ok(!/requireDriver/.test(body), "o link pessoal do entregador não abre mais a mesa");
  // só a mesa (ações desk_*) usa o login de entregador
  assert.equal((edge.match(/evaluateDeskUser\(/g) || []).length, 1);
  assert.equal((edge.match(/await deskCaller\(req\)/g) || []).length, 1);
  assert.match(edge, /if \(action\.startsWith\("desk_"\)\) \{\s+const caller = await deskCaller\(req\)/);
  // a lista de entregadores só é lida pelo servidor, e o erro do serviço de login não vira "login inválido"
  assert.match(edge, /db\.from\("delivery_desk_users_v1"\)\.select\("display_name,is_active"\)\.eq\("user_id", userId\)\.maybeSingle\(\)/);
  assert.match(edge, /if \(status === 0 \|\| status >= 500\) throw result\.error/);
  // quem fez a entrega aparece pelo nome do login
  assert.match(edge, /p_operator: caller\.label/);
  assert.match(edge, /if \(action === "desk_me"\) \{/);
  assert.match(edge, /update\(\{ last_login_at: new Date\(\)\.toISOString\(\) \}\)\.eq\("user_id", caller\.userId\)/);
  // os endereços e ações que abrem o Admin continuam exigindo o Admin de verdade
  assert.match(edge, /await requireAdmin\(req\);\n    if \(action === "admin_dashboard"/);
});

test("nenhuma outra função do Admin passou a aceitar o login de entregador", () => {
  const uses = [];
  for (const dir of ["site-admin-v1", "admin-products-live-v1", "site-card-admin-v1", "site-maintenance-v1", "site-order-message-admin-v1", "site-order-separation-message-admin-v1",
    "site-product-taxonomy-v1", "instagram-automation-manager-v1", "daily-offer-status-images-v1", "admin-whatsapp-templates-v1", "admin-marketing-campaign-report-v1", "whatsapp-papoai-guard-v1"]) {
    const file = `supabase/functions/${dir}/index.ts`;
    if (existsSync(new URL("../" + file, import.meta.url)) && /delivery-desk-access|delivery_desk_users_v1/.test(read(file))) uses.push(file);
  }
  assert.deepEqual(uses, []);
  assert.ok(!/delivery_desk_users_v1/.test(read("supabase/functions/_shared/admin-access-v1.ts")));
  assert.ok(!/delivery_desk_users_v1/.test(read("supabase/functions/_shared/admin-access-core-v1.mjs")));
});

test("migração: lista própria dos entregadores, fechada para o público, e os links antigos encerrados", () => {
  const sql = read("supabase/migrations/20261204140000_delivery_desk_users_v1.sql");
  assert.match(sql, /create table if not exists public\.delivery_desk_users_v1/);
  assert.match(sql, /user_id uuid primary key references auth\.users \(id\) on delete cascade/);
  assert.match(sql, /display_name text not null check \(char_length\(btrim\(display_name\)\) between 1 and 80\)/);
  assert.match(sql, /is_active boolean not null default true/);
  assert.match(sql, /alter table public\.delivery_desk_users_v1 enable row level security;/);
  assert.match(sql, /revoke all on public\.delivery_desk_users_v1 from public, anon, authenticated;/);
  assert.match(sql, /grant select, insert, update, delete on public\.delivery_desk_users_v1 to service_role;/);
  assert.ok(!/create policy/i.test(sql), "sem política: ninguém lê pela API pública");
  assert.ok(!/admin_users/.test(sql.replace(/--.*$/gm, "")), "não mexe na lista do Admin");
  assert.match(sql, /update public\.delivery_driver_access_v1\s+set revoked_at = now\(\)\s+where revoked_at is null;/);
});

test("consulta sem login: só o cartão, só pelo código, sem ações e com limite por aparelho", () => {
  const edge = read("supabase/functions/delivery-ops-v1/index.ts");
  const at = edge.indexOf('action === "desk_public_find"');
  assert.ok(at > 0 && at < edge.indexOf('if (action.startsWith("desk_"))'), "antes da conferência de login da mesa");
  assert.match(edge, /if \(deskPublicTooMany\(req\)\) return respond\(req, \{ ok: false, error: "too_many_requests" \}, 429\)/);
  const fn = edge.slice(edge.indexOf("async function deskPublicFind"), edge.indexOf("async function deskPhoto"));
  assert.match(fn, /deskResolveOrder\(\{ code: input\.code \}\)/, "nunca pelo id interno");
  assert.match(fn, /can_act: false/);
  assert.equal((edge.match(/"desk_public_find"/g) || []).length, 1);
  const js = read("site/admin/delivery-admin.js");
  assert.match(js, /action !== "desk_find"\) return Promise\.reject/);
  assert.match(js, /readOnly: true/);
  const desk = read("site/entregador/order-desk.js");
  const ro = desk.slice(desk.indexOf("if (readOnly) {"), desk.indexOf("host.innerHTML = `<article class=\"odesk-card\">"));
  for (const gone of ["data-act=\"deliver\"", "data-act=\"fail\"", "data-photo", "data-act=\"save-location\"", "data-act=\"ask-location\"", "data-act=\"note\"", "tel:"]) assert.ok(!ro.includes(gone), gone);
  assert.match(read("site/admin/entregas.html"), /id="public-desk-root"/);
});
