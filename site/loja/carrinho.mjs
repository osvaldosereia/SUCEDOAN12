// Regras do carrinho, sem tela: a cesta, as mudanças da pessoa, os produtos a mais e o que vai para o servidor.
// O preço que vale é sempre o do servidor (basket_mold_quote). A conta daqui só mostra o valor na hora do toque.

export const MINIMO_CENTAVOS = 7500;
export const MAXIMO_POR_PRODUTO = 30;
export const MAXIMO_DE_CESTAS = 10;
export const CHAVE_CARRINHO = "dona-antonia:storefront-cart:v1";
export const CHAVE_ULTIMO = "dona-antonia:ultimo-pedido:v1";
const VALIDADE_CARRINHO = 7 * 24 * 60 * 60 * 1000;

const inteiro = (valor, maximo = 1000) => Math.max(0, Math.min(maximo, Math.trunc(Number(valor || 0)) || 0));

export function produtoDe(linha) {
  return {
    id: String(linha.product_id || linha.id || ""),
    nome: String(linha.name || "Produto"),
    foto: String(linha.image_url || ""),
    preco: Number(linha.price_cents || 0),
    antes: Number(linha.regular_price_cents || 0),
    estoque: linha.stock_quantity == null ? MAXIMO_POR_PRODUTO : inteiro(linha.stock_quantity, 9999)
  };
}

function escolhas(item) {
  const linhas = (Array.isArray(item.selected_options) ? item.selected_options : [])
    .filter((opcao) => opcao && opcao.product_id && inteiro(opcao.quantity) > 0)
    .map((opcao) => ({ id: String(opcao.product_id), q: inteiro(opcao.quantity) }));
  if (linhas.length) return linhas;
  const q = inteiro(item.quantity);
  return q && item.product_id ? [{ id: String(item.product_id), q }] : [];
}

// Transforma a resposta do servidor em posições da cesta. `produtos` guarda nome, foto e preço de cada um.
export function lerCesta(dados, produtos) {
  const cesta = dados.basket;
  const posicoes = (dados.items || []).map((item) => {
    [item, ...(item.selected_options || [])].forEach((linha) => {
      if (linha && linha.product_id) produtos.set(String(linha.product_id), produtoDe(linha));
    });
    return { pos: String(item.position_id), grupo: String(item.label || ""), modelo: String(item.product_id || ""), vem: escolhas(item), tem: escolhas(item) };
  });
  return {
    id: cesta.id, composicao: cesta.composition_number || 1, nome: String(cesta.name || "Cesta"),
    preco: Number(cesta.display_price_cents || 0), total: Number(cesta.display_price_cents || 0),
    aVenda: Number(cesta.stock_quantity || 0) > 0, posicoes
  };
}

// Código da cesta compartilhada: 2 letras e 2 números. Aceita minúsculas, espaço e traço.
export function codigoDaCesta(valor) {
  const c = String(valor || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]{2}\d{2}$/.test(c) ? c : "";
}

export const unidades = (cesta) => cesta.posicoes.reduce((soma, p) => soma + p.vem.reduce((s, o) => s + o.q, 0), 0);

export function posicoesParaServidor(posicoes) {
  return posicoes.map((p) => ({
    position_id: p.pos,
    product_id: p.tem[0]?.id || p.modelo,
    quantity: p.tem.reduce((soma, o) => soma + o.q, 0),
    options: p.tem.map((o) => ({ product_id: o.id, quantity: o.q }))
  }));
}

export function estimativa(cesta, produtos) {
  const soma = (lista) => lista.reduce((total, o) => total + o.q * (produtos.get(o.id)?.preco || 0), 0);
  return Math.max(0, cesta.preco + cesta.posicoes.reduce((total, p) => total + soma(p.tem) - soma(p.vem), 0));
}

// Muda uma posição e devolve uma cópia; a cesta original só é trocada depois que o servidor aceita.
export function mudar(posicoes, pos, id, quantidade, noLugarDe) {
  return posicoes.map((p) => {
    if (p.pos !== pos) return p;
    const tem = p.tem.map((o) => ({ ...o }));
    const alvo = noLugarDe && noLugarDe !== id ? tem.find((o) => o.id === noLugarDe) : null;
    const mesmo = tem.find((o) => o.id === id);
    if (alvo) {
      if (mesmo) { mesmo.q = inteiro(mesmo.q + quantidade); tem.splice(tem.indexOf(alvo), 1); }
      else { alvo.id = id; alvo.q = inteiro(quantidade); }
    } else if (mesmo) mesmo.q = inteiro(quantidade);
    else tem.push({ id, q: inteiro(quantidade) });
    return { ...p, tem: tem.filter((o) => o.q > 0) };
  });
}

// O que mudou em cada posição: produto que saiu, entrou, foi trocado ou mudou de quantidade.
export function mudancas(posicoes) {
  const lista = [];
  posicoes.forEach((p) => {
    const saiu = p.vem.filter((o) => !p.tem.some((t) => t.id === o.id));
    p.tem.forEach((o) => {
      const vinha = p.vem.find((v) => v.id === o.id);
      if (!vinha) {
        const lugar = saiu.shift();
        lista.push(lugar ? { tipo: "trocou", pos: p.pos, id: o.id, q: o.q, antes: lugar.id, qAntes: lugar.q } : { tipo: "colocou", pos: p.pos, id: o.id, q: o.q });
      } else if (vinha.q !== o.q) lista.push({ tipo: "quantidade", pos: p.pos, id: o.id, q: o.q, qAntes: vinha.q });
    });
    saiu.forEach((o) => lista.push({ tipo: "tirou", pos: p.pos, id: o.id, q: 0, qAntes: o.q }));
  });
  return lista;
}

export const somaExtras = (extras) => [...extras.values()].reduce((total, e) => total + e.q * e.preco, 0);
export const contaExtras = (extras) => [...extras.values()].reduce((total, e) => total + e.q, 0);

export function itensDoPedido(cesta, extras, vezes = 1) {
  const avulsos = [...extras.values()].filter((e) => e.q > 0).map((e) => ({ type: "product", id: e.id, qty: e.q }));
  if (!cesta) return avulsos;
  return [{
    type: "basket_mold", id: cesta.id, qty: vezes, ...(cesta.codigo ? { share_code: cesta.codigo } : {}), composition_number: cesta.composicao,
    components: posicoesParaServidor(cesta.posicoes)
  }, ...avulsos];
}

// O que fica guardado no aparelho: só produtos e quantidades. Nunca telefone, nome, CPF ou endereço.
export function paraGuardar(tamanho, cesta, extras, vezes = 1) {
  if (!cesta && !extras.size) return null;
  return {
    version: 2, saved_at: Date.now(), size_key: cesta ? tamanho : "", custom: !cesta,
    basket_quantity: cesta ? vezes : 1, share_code: cesta?.codigo || "",
    items: cesta ? posicoesParaServidor(cesta.posicoes) : [],
    extras: [...extras.values()].map((e) => ({ id: e.id, quantity: e.q, name: e.nome, image_url: e.foto, price_cents: e.preco, stock_quantity: e.estoque })),
    home_extras: []
  };
}

export function lerGuardado(cru, agora = Date.now(), validade = VALIDADE_CARRINHO) {
  let salvo = null;
  try { salvo = JSON.parse(cru || "null"); } catch (_) { return null; }
  const quando = Number(salvo && salvo.saved_at || 0);
  if (!salvo || ![1, 2].includes(Number(salvo.version)) || !(quando > 0) || agora - quando > validade || quando > agora + 60000) return null;
  const extras = new Map();
  [...(Array.isArray(salvo.extras) ? salvo.extras : []), ...(Array.isArray(salvo.home_extras) ? salvo.home_extras : [])].slice(0, 200).forEach((linha) => {
    const produto = produtoDe(linha || {});
    const q = inteiro(linha && linha.quantity, MAXIMO_POR_PRODUTO);
    if (produto.id && q && !extras.has(produto.id)) extras.set(produto.id, { ...produto, q });
  });
  // Versão 1 guardava a cesta num formato que o servidor não usa mais: ficam os produtos avulsos.
  const tamanho = Number(salvo.version) === 2 && salvo.custom !== true ? String(salvo.size_key || "").slice(0, 40) : "";
  const itens = (Array.isArray(salvo.items) ? salvo.items : []).slice(0, 200).map((linha) => ({
    pos: String(linha && linha.position_id || ""),
    tem: escolhas({ selected_options: linha && linha.options, quantity: linha && linha.quantity, product_id: linha && linha.product_id })
  })).filter((linha) => linha.pos);
  const vezes = tamanho ? Math.max(1, inteiro(salvo.basket_quantity, MAXIMO_DE_CESTAS)) : 1;
  return tamanho || extras.size ? { tamanho, itens, extras, vezes, codigo: tamanho ? codigoDaCesta(salvo.share_code) : "" } : null;
}

// Junta o que estava guardado com a cesta de hoje. Só mexe nas posições que a pessoa mudou.
export function diferentesDoGuardado(cesta, itens) {
  const chave = (lista) => lista.map((o) => o.id + "x" + o.q).sort().join(",");
  return itens.map((item) => ({ item, atual: cesta.posicoes.find((p) => p.pos === item.pos) }))
    .filter(({ item, atual }) => atual && chave(item.tem) !== chave(atual.vem))
    .map(({ item }) => item);
}

export function telefone(valor) {
  let d = String(valor || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.length === 8 || d.length === 9) d = "65" + d;
  if (d.length === 10 && /[6-9]/.test(d.charAt(2))) d = d.slice(0, 2) + "9" + d.slice(2);
  return d.length === 10 || d.length === 11 ? "+55" + d : "";
}

export function documentoValido(valor) {
  const d = String(valor || "").replace(/\D/g, "");
  if (/^(\d)\1+$/.test(d)) return false;
  const digito = (base, pesos) => { const resto = [...base].reduce((s, n, i) => s + Number(n) * pesos[i], 0) % 11; return resto < 2 ? 0 : 11 - resto; };
  if (d.length === 11) return digito(d.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[9] && digito(d.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[10];
  if (d.length === 14) return digito(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[12] && digito(d.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[13];
  return false;
}

// Nome do dia do jeito que a pessoa fala: Hoje, Amanhã ou o dia da semana.
export function nomeDoDia(data, agora = new Date()) {
  const dia = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Cuiaba" }).format(d);
  const alvo = new Date(data + "T12:00:00Z");
  const semana = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long" }).format(alvo);
  const numero = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "numeric", month: "long" }).format(alvo);
  const perto = data === dia(agora) ? "Hoje" : data === dia(new Date(agora.getTime() + 86400000)) ? "Amanhã" : "";
  return perto ? [perto, semana + ", " + numero] : [semana.charAt(0).toUpperCase() + semana.slice(1), numero];
}
