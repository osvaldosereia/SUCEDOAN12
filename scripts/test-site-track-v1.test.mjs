import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildRows, cleanPath, cleanProps, cleanUtm, referrerHost, cleanUuid } from "../supabase/functions/_shared/site-track-v1.mjs";
import { ADMIN_TASKS } from "../supabase/functions/_shared/admin-tasks-v1.mjs";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const VISITOR = "0b8c1f3e-3b64-4a8e-9a54-4f7b6d4d0a11";

test("rastreio: caminho sem consulta nem #, referência só de fora do site, UTM limitado", () => {
  assert.equal(cleanPath("/cestas?t=segredo#abc"), "/cestas");
  assert.equal(cleanPath("https://donaantonia.com.br/p/?k=0123456789abcdef"), "/p/");
  assert.equal(referrerHost("https://l.instagram.com/?u=1"), "l.instagram.com");
  assert.equal(referrerHost("https://www.donaantonia.com.br/x"), "");
  assert.deepEqual(cleanUtm({ source: "whatsapp", medium: "x".repeat(200), outro: "no" }), { source: "whatsapp", medium: "x".repeat(60) });
  assert.equal(cleanUuid("não é uuid"), "");
});

test("rastreio: só eventos conhecidos e só propriedades permitidas (sem dados pessoais)", () => {
  const rows = buildRows({
    visitor_id: VISITOR, session_id: VISITOR, referrer: "https://google.com/", utm: { source: "ig" },
    events: [
      { event: "click", path: "/?cpf=123", label: "  Adicionar   ao pedido ", props: { section: "cestas", cpf: "12345678900", telefone: "65999999999", target: "x" } },
      { event: "evento_estranho", path: "/" },
      { event: "page_view", path: "/" },
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, "Adicionar ao pedido");
  assert.equal(rows[0].path, "/");
  assert.deepEqual(rows[0].props, { section: "cestas", target: "x" });
  assert.equal(rows[0].referrer_host, "google.com");
  assert.deepEqual(buildRows({ visitor_id: "x", events: [{ event: "page_view" }] }), []);
  assert.deepEqual(cleanProps({ seconds: 12.345, product_id: "abc", nome: "Maria" }), { seconds: 12.35, product_id: "abc" });
});

test("rastreio: no máximo 20 eventos por envio", () => {
  const events = Array.from({ length: 50 }, () => ({ event: "page_view", path: "/" }));
  assert.equal(buildRows({ visitor_id: VISITOR, events }).length, 20);
});

test("função site-track-v1: limites, teto diário e entrada no config", () => {
  const fn = read("supabase/functions/site-track-v1/index.ts");
  assert.match(fn, /consume_public_rate_limit/);
  assert.match(fn, /MAX_EVENTS_PER_VISITOR_PER_DAY/);
  assert.match(fn, /site_events_purge_v1/);
  assert.match(read("supabase/config.toml"), /\[functions\.site-track-v1\]\s+verify_jwt = false/);
});

test("site: script de rastreio, respeito ao 'não rastrear' e aviso de privacidade", () => {
  const js = read("site/storefront/track.js");
  assert.match(js, /doNotTrack/);
  assert.match(js, /dona-track-off/);
  assert.match(js, /privacidade\.html/);
  assert.match(js, /#customer-registration/);
  assert.match(read("site/index.html"), /storefront\/track\.js/);
  assert.match(read("site/privacidade.html"), /13 meses/);
});

test("servidor liga o visitante ao cliente no cadastro e no pedido", () => {
  const sf = read("supabase/functions/storefront-v2/index.ts");
  assert.match(sf, /"order_completed"/);
  assert.match(sf, /"registration_completed"/);
  assert.match(read("site/storefront/checkout.js"), /visitor_id: window\.DonaTrack/);
});

test("cadastro simplificado: sem nome do endereço, complemento e referência juntos, mês de aniversário", () => {
  const html = read("site/loja-classica.html");
  assert.doesNotMatch(html, /Nome do endereço \*/);
  assert.match(html, /Complemento ou ponto de referência/);
  assert.match(html, /id="customer-birthday-month"/);
  const js = read("site/storefront/checkout.js");
  assert.match(js, /function autoAddressLabel/);
  assert.match(js, /birthday_month:/);
  assert.match(read("supabase/functions/storefront-v2/index.ts"), /birthday_month:birthdayMonth/);
});

test("migração: tabelas fechadas ao público, perfil do cliente e limpeza", () => {
  const sql = read("supabase/migrations/20261205180000_site_events_and_customer_profile_v1.sql");
  assert.match(sql, /alter table public\.site_events_v1 enable row level security/);
  assert.match(sql, /revoke all on public\.site_events_v1, public\.site_visitor_links_v1 from public, anon, authenticated/);
  assert.match(sql, /create or replace view public\.customer_profile_v1/);
  assert.match(sql, /site_events_purge_v1/);
  assert.match(sql, /site_events_forget_customer_v1/);
});

test("tarefas do Admin: chaves únicas, passo a passo e links seguros", () => {
  const keys = ADMIN_TASKS.map((task) => task.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const task of ADMIN_TASKS) {
    assert.ok(task.title && task.why.length <= 600 && task.steps.length >= 2, task.key);
    for (const link of task.links || []) assert.match(link.url, /^https:\/\//, task.key);
  }
  const server = read("supabase/functions/delivery-ops-v1/index.ts");
  assert.match(server, /ignoreDuplicates: true/);
  assert.match(server, /update\.neq\("kind", "task"\)/);
  const ui = read("site/admin/alerts-admin.js");
  assert.match(ui, /data-alert-act="copytext"/);
  assert.match(read("site/admin/index.html"), /data-alert-kind="task"/);
});
