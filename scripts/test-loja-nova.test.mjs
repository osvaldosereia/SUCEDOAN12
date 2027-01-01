import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import * as C from "../site/loja/carrinho.mjs";
import { FICHA, TELAS as telas, descricao, tipoDoGrupo } from "../site/loja/telas.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const dados = () => ({
  basket: { id: "cesta-1", name: "Cesta Mini", display_price_cents: 18500, stock_quantity: 5, composition_number: 2 },
  items: [
    { position_id: "p-arroz", product_id: "arroz", label: "Arroz", quantity: 1, price_cents: 2500, name: "Arroz", selected_options: [{ product_id: "arroz", quantity: 2, price_cents: 2500, name: "Arroz" }] },
    { position_id: "p-sal", product_id: "sal", label: "Sal", quantity: 1, price_cents: 300, name: "Sal" },
  ],
});
const nova = () => { const produtos = new Map(); const cesta = C.lerCesta(dados(), produtos); produtos.set("arroz2", { id: "arroz2", preco: 2700 }); return { cesta, produtos }; };

test("a cesta sem mudança mostra o valor do cadastro e manda todas as posições", () => {
  const { cesta, produtos } = nova();
  assert.equal(C.estimativa(cesta, produtos), 18500);
  assert.equal(C.unidades(cesta), 3);
  assert.deepEqual(C.mudancas(cesta.posicoes), []);
  const [item, extra] = C.itensDoPedido(cesta, new Map([["ovo", { id: "ovo", q: 2, preco: 950 }]]));
  assert.equal(item.type, "basket_mold");
  assert.equal(item.composition_number, 2);
  assert.deepEqual(item.components[0], { position_id: "p-arroz", product_id: "arroz", quantity: 2, options: [{ product_id: "arroz", quantity: 2 }] });
  assert.deepEqual(extra, { type: "product", id: "ovo", qty: 2 });
});

test("trocar, tirar e aumentar mudam o valor só pela diferença", () => {
  const { cesta, produtos } = nova();
  const com = (posicoes) => ({ ...cesta, posicoes });
  const trocou = C.mudar(cesta.posicoes, "p-arroz", "arroz2", 2, "arroz");
  assert.equal(C.estimativa(com(trocou), produtos), 18500 + 400);
  assert.equal(C.mudancas(trocou)[0].tipo, "trocou");
  const tirou = C.mudar(cesta.posicoes, "p-sal", "sal", 0);
  assert.equal(C.estimativa(com(tirou), produtos), 18200);
  assert.equal(C.mudancas(tirou)[0].tipo, "tirou");
  assert.deepEqual(C.posicoesParaServidor(tirou)[1], { position_id: "p-sal", product_id: "sal", quantity: 0, options: [] });
  assert.equal(C.mudancas(C.mudar(cesta.posicoes, "p-sal", "sal", 3))[0].tipo, "quantidade");
  assert.equal(cesta.posicoes[1].tem[0].q, 1, "a cesta original não muda");
});

test("o carrinho guardado volta igual, vence em sete dias e não tem dado pessoal", () => {
  const { cesta } = nova();
  cesta.posicoes = C.mudar(cesta.posicoes, "p-sal", "sal", 2);
  const guardado = C.paraGuardar("mini", cesta, new Map([["ovo", { id: "ovo", nome: "Ovo", foto: "", preco: 950, estoque: 9, q: 1 }]]));
  const volta = C.lerGuardado(JSON.stringify(guardado));
  assert.equal(volta.tamanho, "mini");
  assert.equal(volta.extras.get("ovo").q, 1);
  assert.deepEqual(C.diferentesDoGuardado(nova().cesta, volta.itens).map((i) => i.pos), ["p-sal"]);
  assert.equal(C.lerGuardado(JSON.stringify(guardado), Date.now() + 8 * 86400000), null);
  assert.equal(C.lerGuardado("{quebrado"), null);
  assert.doesNotMatch(JSON.stringify(guardado), /phone|document|address|customer/);
});

test("telefone, documento e dia do jeito que a pessoa escreve", () => {
  assert.equal(C.telefone("(65) 99999-8888"), "+5565999998888");
  assert.equal(C.telefone("99998888"), "+5565999998888");
  assert.equal(C.telefone("123"), "");
  assert.equal(C.documentoValido("529.982.247-25"), true);
  assert.equal(C.documentoValido("11.222.333/0001-81"), true);
  assert.equal(C.documentoValido("111.111.111-11"), false);
  const agora = new Date("2026-12-29T12:00:00Z");
  assert.equal(C.nomeDoDia("2026-12-29", agora)[0], "Hoje");
  assert.equal(C.nomeDoDia("2026-12-30", agora)[0], "Amanhã");
  assert.equal(C.nomeDoDia("2026-12-31", agora)[0], "Quinta-feira");
});

test("a página pública usa a loja nova, com uma versão só dos arquivos", () => {
  const html = read("site/index.html");
  const versoes = new Set();
  for (const arquivo of ["site/index.html", ...readdirSync(new URL("../site/loja/", import.meta.url)).filter((n) => n.endsWith(".mjs")).map((n) => "site/loja/" + n)]) {
    for (const m of read(arquivo).matchAll(/(?:loja\/|"\.\/)(\w+\.(?:mjs|css))\?v=(\d+)/g)) {
      assert.ok(existsSync(new URL("../site/loja/" + m[1], import.meta.url)), m[1]);
      versoes.add(m[2]);
    }
    assert.doesNotMatch(read(arquivo), /from "\.\/\w+\.mjs"/, "import sem versão em " + arquivo);
  }
  assert.equal(versoes.size, 1);
  for (const nome of ["maintenance.js", "track.js", "my-orders.js", "order-edit.js"]) assert.ok(html.includes(nome), nome);
});

test("a loja nova mantém as funções da anterior", () => {
  const loja = read("site/loja/loja.mjs") + read("site/loja/telas.mjs");
  for (const parte of ["basket_mold_quote", "submit_order", "customer_register", "customer_address_add", "resolve_identity_code", "catalog_code", "birthday_month", "checkout_price_changed", "marketing", "viacep"]) assert.ok(loja.includes(parte), parte);
  assert.match(loja, /A partir de/, "o preço das cestas é a partir de");
  // Formas de pagamento aceitas pelo servidor.
  for (const valor of ["PIX", "Dinheiro", "Cartão de crédito", "Cartão alimentação/refeição"]) assert.ok(loja.includes(`"${valor}"`), valor);
  // A versão anterior continua no ar, fora do Google, para voltar se precisar.
  assert.match(read("site/loja-classica.html"), /<meta name="robots" content="noindex">/);
});

test("tela do produto: descrição limpa, sem código de barras nem texto só em maiúsculas", () => {
  assert.equal(descricao({ description: "Erva Doce 10g, marca Itapero, EAN 7895639000100. Sem glúten." }), "Erva Doce 10g, marca Itapero. Sem glúten.");
  assert.equal(descricao({ description: "LIMP PERF LIMP UP CONC 120ML LAVANDA FAB" }), "");
  assert.equal(descricao({ description: "Arroz 5 kg" }, "Arroz 5 kg"), "");
  assert.equal(descricao(null), "");
});

test("troca mostra o preço de cada produto e a conferência leva para Ver produtos", () => {
  const telas = read("site/loja/telas.mjs");
  assert.doesNotMatch(telas, /"mais" : "menos"/);
  assert.match(read("site/index.html"), /<dialog id="ficha"/);
});

test("Informações e Ajuda ficam no topo e dizem o que a loja confirma", () => {
  const pagina = read("site/index.html");
  assert.match(pagina, /id="pedir-ajuda"/);
  assert.match(pagina, /<nav id="barra"[\s\S]*data-a="ajuda"/);
  const vazio = { cesta: null, extras: new Map(), vezes: 1 };
  const ajuda = telas.ajuda(vazio)[0], informacoes = ajuda;
  for (const parte of ["51.385.335/0001-06", "Várzea Grande", "8h às 18h", "R$\u00a075,00", "99815-0975", "instagram.com/super.cestas.dona.antonia", "privacidade.html"]) assert.ok(informacoes.includes(parte), parte);
  assert.match(ajuda, /Editar pedido/);
  assert.match(ajuda, /mais de uma cesta igual/);
});

test("lista da cesta: separada por tipo, com a quantidade escrita e sem descrição na foto", () => {
  assert.equal(tipoDoGrupo("Arroz"), "Alimentos");
  assert.equal(tipoDoGrupo("Bolo, Creme de Leite, Leite Condensado..."), "Alimentos");
  for (const g of ["Sabonete", "Papel higiênico", "Creme dental, Escova, Enxaquante bucal..."]) assert.equal(tipoDoGrupo(g), "Higiene", g);
  for (const g of ["Lava-Roupa em Pó", "Sabão em Barra", "Amaciante", "Água Sanitária, Pedra Sanitária...", "Desinfetante, Essencia...", "Detergente, Cif, Veja...", "Palha de Aço, Pano, Balde, Vassora, Rodo"]) assert.equal(tipoDoGrupo(g), "Limpeza", g);
  const { cesta, produtos } = nova();
  const S = { produtos, detalhes: new Map([["arroz", { description: "Arroz branco tipo 1" }]]), extras: new Map(), vendo: cesta, chaveVendo: "mini", vezes: 1, ajuste: 0, ficha: { id: "arroz", pos: "p-arroz" } };
  const html = telas.cesta(S)[0];
  assert.match(html, /<h2 class="tipo">Alimentos<\/h2>/);
  assert.doesNotMatch(html, /Higiene/);
  assert.match(html, /Quantidade: <b>2<\/b>/);
  assert.doesNotMatch(FICHA.texto(S), /Arroz branco/);
  assert.match(FICHA.texto({ ...S, ficha: { id: "arroz", pos: "" } }), /Arroz branco/);
});

test("dá para montar a compra sem cesta e adicionar produtos a um pedido começado", () => {
  const { cesta, produtos } = nova();
  const vazio = { produtos, cesta: null, extras: new Map(), form: {}, contas: {}, vezes: 1, ajuste: 0, busca: "" };
  const comCesta = { ...vazio, cesta: { ...cesta, titulo: "Cesta Mini" } };
  const inicio = telas.inicio(vazio)[0];
  assert.ok(inicio.indexOf("Montar minha compra") > 0 && inicio.indexOf("Montar minha compra") < inicio.indexOf('class="cestas"'), "antes das cestas");
  assert.ok(read("site/index.html").includes(inicio), "o index.html traz a mesma tela inicial de telas.mjs");
  assert.match(telas.inicio(comCesta)[0], /data-a="avulso">.*Adicionar mais produtos/);
  assert.match(telas.inicio(comCesta)[1], /Ver pedido/);
  assert.match(telas.pedidos(comCesta)[0], /data-a="esvaziar"/);
  assert.doesNotMatch(telas.inicio(comCesta)[0], /Montar minha compra/);
  const categorias = [{ chave: "mercearia", titulo: "Mercearia" }];
  for (const S of [vazio, comCesta]) {
    const html = telas.produtos({ ...S, categorias, vitrine: { ofertas: [], destaques: [], andares: [] } })[0];
    assert.match(html, /categoria:mercearia/);
    assert.match(html, /data-v="mais-vendidos"/);
  }
});

test("a aba Pedido mostra cada produto e a quantidade, e o fim do pedido cabe numa tela", () => {
  const { cesta, produtos } = nova();
  const ovo = { id: "ovo", nome: "Ovo caipira", foto: "", preco: 950, estoque: 9, q: 3 };
  const S = { produtos, cesta: { ...cesta, titulo: "Cesta Mini" }, chave: "mini", extras: new Map([["ovo", ovo]]), form: {}, vezes: 1, ajuste: 0, conflitos: [], cestaAberta: true };
  const [corpo, pe] = telas.pedidos(S);
  assert.match(corpo, /Ovo caipira/);
  assert.match(corpo, /<b aria-live="polite">3<\/b>/);
  assert.match(corpo, /<b>2×<\/b> Arroz/);
  assert.match(pe, /data-a="continuar"/);
  const pouco = telas.pedidos({ ...S, cesta: null, chave: "" })[1];
  assert.match(pouco, /Faltam R\$\s46,50/);
  assert.match(pouco, /data-a="avulso"/);
  assert.doesNotMatch(pouco, /disabled/);
  const fim = telas.conferir({ ...S, fone: "+5565999998888", dias: ["2027-01-04"], dia: "2027-01-04", pag: "PIX", endereco: { street: "Rua A", number: "1", city: "Cuiabá" } })[0];
  for (const parte of ['data-a="dia"', 'data-a="pag"', "Rua A", 'data-v="pedidos"']) assert.ok(fim.includes(parte), parte);
  for (const tela of ["dia", "pagamento", "informacoes"]) assert.equal(telas[tela], undefined, tela);
});
