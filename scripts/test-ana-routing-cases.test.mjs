import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { routeAnaMessage, validateAnaConfiguration } from "../supabase/functions/_shared/ana-admin-config-v1.mjs";

// Configuração da ANA (cópia do que está publicada no Admin) + frases reais dos clientes.
// Aqui só se confere o ROTEAMENTO fixo (gatilhos e regras de dado dinâmico). O que cai em "ai" é decidido pelo modelo
// com o conhecimento publicado, e é verificado no teste do Admin (até 20 casos).
const config = JSON.parse(readFileSync(new URL("./fixtures/ana-config-ativa.json", import.meta.url), "utf8"));
const route = (text, context = {}) => routeAnaMessage(config, text, "all", { humanMode: false, customerLinked: false, hasCustomerOrders: false, ...context });

const cases = [
  // equipe / humano
  ["Quero falar com a Dona Antônia", "handoff", "humano"],
  ["Preciso falar com o dono", "handoff", "humano"],
  ["gostaria de falar com a dona antônia", "handoff", "humano"],
  ["Me chama um atendente por favor", "handoff", "humano"],
  ["Quero atendimento humano", "handoff", "humano"],
  // cancelar / alterar pedido: só gente resolve
  ["Quero cancelar meu pedido", "handoff", "alterar-pedido"],
  ["Preciso alterar meu pedido", "handoff", "alterar-pedido"],
  ["Esqueci de colocar um item no pedido", "handoff", "alterar-pedido"],
  ["Quero mudar o endereço da entrega", "handoff", "alterar-pedido"],
  // problema com pedido
  ["Meu pedido não chegou", "handoff", "reclamacao"],
  ["Veio produto errado", "handoff", "reclamacao"],
  ["Meu pedido atrasou muito", "handoff", "reclamacao"],
  ["Quero fazer uma reclamação", "handoff", "reclamacao"],
  // preço e estoque: a ANA não confirma
  ["Qual o preço da cesta?", "handoff", null],
  ["Quanto custa a cesta grande", "handoff", null],
  ["Tem estoque de arroz?", "handoff", null],
  ["qual o valor da cesta básica", "handoff", null],
  // respostas fixas
  ["Qual a chave pix?", "fixed_reply", "chave-pix"],
  ["Me passa o pix", "fixed_reply", "chave-pix"],
  ["Aceita cartão de crédito?", "fixed_reply", "pagamento"],
  ["Aceita vale alimentação?", "fixed_reply", "pagamento"],
  ["Como pagar?", "fixed_reply", "pagamento"],
  ["Posso pagar o Pix antes?", "fixed_reply", "pagamento"],
  ["Tem pix antecipado?", "fixed_reply", "pagamento"],
  ["Vocês entregam no Coxipó?", "fixed_reply", "area-entrega"],
  ["Vocês cobram taxa de entrega?", "fixed_reply", "taxa-entrega"],
  ["Qual o valor do frete?", "fixed_reply", "taxa-entrega"],
  ["Tem frete grátis?", "fixed_reply", "taxa-entrega"],
  ["Entrega hoje?", "fixed_reply", "entrega-hoje"],
  ["Se eu pedir agora chega amanhã?", "fixed_reply", "entrega-hoje"],
  ["Entregam domingo?", "fixed_reply", "entrega-domingo"],
  ["Qual o pedido mínimo?", "fixed_reply", "pedido-minimo"],
  ["Tem valor mínimo de compra?", "fixed_reply", "pedido-minimo"],
  // troca e devolução: política fixa; produto danificado e troca de item vão para a equipe
  ["Posso devolver se não gostar?", "fixed_reply", "devolucao"],
  ["Quero devolver um produto", "fixed_reply", "devolucao"],
  ["Vocês aceitam devolução?", "fixed_reply", "devolucao"],
  ["Qual a política de troca?", "fixed_reply", "devolucao"],
  ["Veio um produto danificado, posso trocar?", "handoff", "reclamacao"],
  ["O produto veio estragado", "handoff", "reclamacao"],
  ["Quero trocar um item do pedido", "handoff", "alterar-pedido"],
  // quer pedir: vai para o catálogo
  ["Quero fazer um pedido", "fixed_reply", "fazer-pedido"],
  ["Como faço para comprar?", "fixed_reply", "fazer-pedido"],
  ["Queria fazer um pedido", "fixed_reply", "fazer-pedido"],
  ["Gostaria de pedir uma cesta", "fixed_reply", "fazer-pedido"],
  ["Quero pedir uma cesta básica", "fixed_reply", "fazer-pedido"],
  // deixa para o modelo (conhecimento publicado)
  ["Oi", "ai", null],
  ["Boa tarde", "ai", null],
  ["Bom dia, tudo bem?", "ai", null],
  ["Obrigado!", "ai", null],
  ["Olá! Posso ter mais informações sobre isso?", "ai", null],
  ["Vocês têm loja física?", "ai", null],
  ["Qual o horário que vocês chegam?", "ai", null],
];

for (const [text, path, key] of cases) {
  test(`roteamento: "${text}" → ${path}${key ? " (" + key + ")" : ""}`, () => {
    const result = route(text);
    assert.equal(result.path, path, JSON.stringify(result));
    if (key) assert.equal(result.triggerKey, key);
  });
}

test("com pedido do próprio cliente no contexto, 'cadê meu pedido?' vai para a ANA responder", () => {
  assert.equal(route("Cadê meu pedido?", { hasCustomerOrders: true }).path, "ai");
  assert.equal(route("Qual o valor do meu pedido?", { hasCustomerOrders: true }).path, "ai");
  assert.equal(route("Qual o valor do meu pedido?", { hasCustomerOrders: false }).path, "handoff");
});

test("a configuração do teste é válida para o Admin (limites de gatilhos, frases e casos)", () => {
  const validation = validateAnaConfiguration(config);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  assert.ok(config.test_cases.length <= 20);
  for (const trigger of config.triggers) assert.ok(trigger.phrases.length <= 20, trigger.key);
});
