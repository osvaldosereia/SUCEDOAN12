// O desenho de cada tela da loja. Aqui não tem regra nem envio: só recebe o estado (S) e devolve o HTML.
import { texto as E, reais as R } from "./api.mjs?v=10";
import { MAXIMO_DE_CESTAS, MINIMO_CENTAVOS, contaExtras, mudancas, nomeDoDia, somaExtras, unidades } from "./carrinho.mjs?v=10";
import { dataBr } from "./partilha.mjs?v=10";

export const CESTAS = [["economica", "Cesta Econômica"], ["mini", "Cesta Mini"], ["pequena", "Cesta Pequena"], ["media", "Cesta Média"], ["grande", "Cesta Grande"]];
export const nomeCesta = (chave) => (CESTAS.find(([c]) => c === chave) || ["", "Cesta"])[1];
// O valor é o nome que o sistema já conhece; o que aparece na tela é mais simples.
export const PAGAMENTOS = [
  ["PIX", "Pix", "Você recebe a chave no WhatsApp"],
  ["Cartão de crédito", "Cartão de crédito ou débito", "No crédito, em até 3 vezes sem juros"],
  ["Cartão alimentação/refeição", "Vale-alimentação", "Alelo, Sodexo, Pluxee, Caju, Flash, iFood, Atacadão e Assaí"],
  ["Dinheiro", "Dinheiro", ""]
];
const HORARIO = ["segunda a sexta, das 8h às 18h", "sábado, das 8h às 12h"];
const DUVIDAS = [
  ["Como faço o pedido?", "<ol><li>Escolha a cesta e toque em <b>Quero esta cesta</b>.</li><li>Se quiser, leve mais algum produto.</li><li>Coloque o seu WhatsApp e o endereço.</li><li>Escolha o dia da entrega e como vai pagar.</li><li>Confira tudo e toque em <b>Fazer o pedido</b>.</li></ol>"],
  ["Posso comprar sem cesta?", "<p>Pode. No início do site, toque em <b>Montar minha compra</b> e escolha os produtos. O pedido mínimo é " + R(MINIMO_CENTAVOS) + ".</p>"],
  ["Como coloco mais produtos no pedido?", "<p>No início do site, toque em <b>+ Produtos</b>. O que você já escolheu continua no pedido.</p>"],
  ["Posso trocar produtos da cesta?", "<p>Pode. Abra a cesta e toque em <b>Quero trocar algum produto</b>. Dá para trocar, tirar ou mudar a quantidade. O valor novo aparece na hora.</p>"],
  ["Quero mais de uma cesta igual", "<p>Na última tela, em <b>Quantas cestas iguais?</b>, toque no <b>+</b>. Vai até 10 cestas. Para mais, fale com a gente no WhatsApp.</p>"],
  ["Recebi uma cesta com código", "<p>No início do site, toque em <b>Tenho o código de uma cesta</b> e digite o código que está na imagem, com 2 letras e 2 números. A cesta abre com os mesmos produtos e o mesmo preço, até o dia escrito na imagem.</p>"],
  ["Quando e como eu pago?", "<p>No site você não paga nada. No Pix, a chave chega no WhatsApp. Dinheiro, cartão e vale-alimentação são na entrega.</p>"],
  ["Quanto custa a entrega?", "<p>Nada. A entrega é <b>grátis</b> em Cuiabá e Várzea Grande.</p>"],
  ["Meu pedido chegou na loja?", "<p>A confirmação chega no seu WhatsApp em alguns minutos. Se não chegar, toque em <b>Falar no WhatsApp</b>, aqui embaixo.</p>"],
  ["Quero mudar ou cancelar o pedido", "<p>Abra o link do pedido que chegou no WhatsApp e toque em <b>Editar pedido</b>. Dá para mudar até a loja começar a separar. Para cancelar, fale com a gente.</p>"],
  ["Veio produto errado ou com defeito", "<p>Mande uma foto no WhatsApp com o número do pedido. A equipe resolve com você.</p>"]
];
export const nomePagamento = (valor) => (PAGAMENTOS.find(([v]) => v === valor) || ["", ""])[1];
const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const SUGESTOES = 8;

const h1 = (t) => `<h1 id="h" tabindex="-1">${t}</h1>`;
const minuscula = (nome) => /^.[A-ZÀ-Ý]/.test(nome) ? nome : nome.charAt(0).toLowerCase() + nome.slice(1);
const telefoneBonito = (fone) => fone.replace(/^\+55(\d\d)(\d{4,5})(\d{4})$/, "($1) $2-$3");
const plural = (n, um, muitos) => n + " " + (n === 1 ? um : muitos);
export const foto = (p, lado = 58) => p && p.foto
  ? `<img class="im" src="${E(p.foto)}" alt="" width="${lado}" height="${lado}" loading="lazy" decoding="async">`
  : '<span class="im sem"></span>';
const erro = (S) => S.erro ? `<p class="erro" role="alert">${E(S.erro.texto)}</p>` : "";
const espera = (t) => `<p class="espera" role="status">${t}</p>`;
const campo = (S, id, rotulo, atributos = "", dica = "") =>
  `<label for="${id}">${rotulo}</label><input id="${id}" value="${E(S.form[id] || "")}" ${S.erro && S.erro.campo === id ? 'aria-invalid="true"' : ""} ${atributos}>${dica ? `<p class="dica" id="${id}-dica">${dica}</p>` : ""}${S.erro && S.erro.campo === id ? erro(S) : ""}`;
const erroSolto = (S) => S.erro && !S.erro.campo ? erro(S) : "";

// Lembrete de quem compartilhou. Depois de mandar a cesta, sobe para o começo da tela.
const lembrete = (S, p) => !p.lembra ? "" : p.lembrado ? `<p class="aviso" role="status">Pronto. No dia ${dataBr(p.lembrado)} mandamos o lembrete no seu WhatsApp.</p>`
  : `<section class="lembrete" aria-label="Lembrete"><h2>Quer um lembrete desta cesta?</h2><p>No dia ${dataBr(p.lembra)} mandamos uma mensagem no seu WhatsApp, antes de o preço vencer.</p>
${campo(S, "lembrar", "Seu WhatsApp com DDD (se quiser)", 'type="tel" inputmode="tel" autocomplete="tel-national" placeholder="65 99999-9999" maxlength="20"')}<button type="button" class="sec" data-a="lembrar"${p.lembrando ? " disabled" : ""}>${p.lembrando ? "Marcando…" : "Quero o lembrete"}</button></section>`;

// O ajuste só existe quando o servidor avisou, no envio, que o total é outro; some na próxima mudança do pedido.
export const vezes = (S, cesta = S.cesta) => cesta && cesta === S.cesta ? S.vezes : 1;
export const total = (S, cesta = S.cesta) => (cesta ? cesta.total * vezes(S, cesta) : 0) + somaExtras(S.extras) + (cesta === S.cesta ? S.ajuste : 0);
export const falta = (S, cesta = S.cesta) => Math.max(0, MINIMO_CENTAVOS - total(S, cesta));
const linhaTotal = (valor, rotulo = "Total") => `<div class="tot"><span>${rotulo}</span><span class="big" id="total">${R(valor)}</span></div>`;
const rotuloTotal = (S, c) => vezes(S, c) > 1 ? `Total (${S.vezes} cestas)` : S.extras.size ? "Total do pedido" : "Total da cesta";
const botao = (rotulo, acao, extra = "") => `<button type="button" class="pri" data-a="${acao}" ${extra}>${rotulo}</button>`;
const segundo = (rotulo, acao) => `<button type="button" class="sec" data-a="${acao}">${rotulo}</button>`;

export function acaoExtra(S, p) {
  const q = S.extras.get(p.id)?.q || 0;
  if (!q) return `<button type="button" class="add" data-a="mais1" data-v="${p.id}" aria-label="Colocar ${E(p.nome)}">Colocar</button>`;
  const cheio = q >= Math.min(30, p.estoque);
  return `<span class="qt"><button type="button" data-a="menos1" data-v="${p.id}" aria-label="Diminuir ${E(p.nome)}">−</button><b aria-live="polite">${q}</b><button type="button" data-a="mais1" data-v="${p.id}" aria-label="Aumentar ${E(p.nome)}" ${cheio ? "disabled" : ""}>+</button></span>`;
}
const precoLinha = (p) => `${p.antes > p.preco ? `<s>${R(p.antes)}</s> ` : ""}<b>${R(p.preco)}</b>`;
// A lupa avisa que tocar na foto abre a tela do produto.
const fotoVer = (p, lado = 68) => `<span class="lupa">${foto(p, lado)}</span>`;
export const linhaProduto = (S, p) => `<div class="lin" data-product-row="${p.id}"><button type="button" class="ver" data-a="ficha" data-v="${p.id}" aria-haspopup="dialog">${fotoVer(p)}<span class="t">${E(p.nome)}<small>${precoLinha(p)}</small></span></button><span class="ac">${acaoExtra(S, p)}</span></div>`;
const linhas = (S, lista) => `<div class="cartoes">${lista.map((p) => linhaProduto(S, p)).join("")}</div>`;

const PERGUNTAS = ["telefone", "documento", "nome", "endereco", "dia", "pagamento"];
export function perguntas(S) {
  return PERGUNTAS.filter((p) => p === "nome" ? S.novo : p === "documento" ? Boolean(S.pedeDocumento) : true);
}
function passo(S, tela) {
  const lista = perguntas(S), n = lista.indexOf(tela);
  return `<p class="passo">Pergunta ${n + 1} de ${lista.length}<i>${lista.map((_, k) => `<b class="${k <= n ? "on" : ""}"></b>`).join("")}</i></p>`;
}

export function fraseMudanca(S, m) {
  const nome = (id) => E(S.produtos.get(id)?.nome || "produto");
  if (m.tipo === "tirou") return "Sem " + minuscula(nome(m.id));
  if (m.tipo === "trocou") return `${m.q} ${nome(m.id)}, no lugar de ${minuscula(nome(m.antes))}`;
  if (m.tipo === "quantidade") return `${m.q} ${nome(m.id)} (vinham ${m.qAntes})`;
  return `${m.q} ${nome(m.id)}, a mais na cesta`;
}

export const enderecoTexto = (e) => e ? [[e.street, e.number].filter(Boolean).join(", "), e.complement, e.neighborhood || e.district, e.city, e.reference].filter(Boolean).join(". ") : "";
const enderecoLinhas = (e) => `${E([e.street, e.number].filter(Boolean).join(", "))}<br>${E([e.neighborhood || e.district, e.city].filter(Boolean).join(", "))}`;

// Destaques escolhidos no Admin. O que já vem na cesta não aparece; primeiro o que esta cesta não tem.
export function sugestoes(S) {
  const cesta = S.cesta, lista = (S.vitrine?.destaques || []).map((id) => S.produtos.get(id)).filter(Boolean);
  if (!cesta) return { falta: [], leve: S.verMais ? lista : lista.slice(0, SUGESTOES), resta: S.verMais ? 0 : Math.max(0, lista.length - SUGESTOES) };
  const vem = new Set(cesta.posicoes.flatMap((p) => [...p.vem, ...p.tem]).map((o) => o.id));
  const vazias = new Set(cesta.posicoes.filter((p) => !p.vem.length).map((p) => p.modelo));
  const uteis = lista.filter((p) => !vem.has(p.id));
  const semNaCesta = uteis.filter((p) => vazias.has(p.id)), resto = uteis.filter((p) => !vazias.has(p.id));
  if (S.verMais) return { falta: semNaCesta, leve: resto, resta: 0 };
  return { falta: semNaCesta.slice(0, SUGESTOES), leve: resto.slice(0, Math.max(0, SUGESTOES - semNaCesta.length)), resta: Math.max(0, uteis.length - SUGESTOES) };
}

const botoesTipo = (itens) => itens.map(([id, titulo, p, classe]) => `<button type="button" class="${classe}" data-a="tipo" data-v="${E(id)}">${p ? foto(p, 76) : `<i>${icone(DESENHO_TIPO[id] || "mercearia", 28)}</i>`}<b>${E(titulo)}</b></button>`).join("");
function tipos(S) {
  const v = S.vitrine, itens = [];
  if (v?.ofertas.length) itens.push(["ofertas", "Ofertas de hoje", S.produtos.get(v.ofertas[0]), "ofe"]);
  // O mercado inteiro (arroz, feijão…) aparece com ou sem cesta. Com cesta, os andares de complementos vêm antes.
  const mercado = [["mais-vendidos", "Mais vendidos", null, "so"], ...(S.categorias || []).map((c) => ["categoria:" + c.chave, c.titulo, null, "so"])];
  if (!S.cesta) return `<div class="tip">${botoesTipo(itens.concat(mercado))}</div>`;
  v?.andares.forEach((a) => itens.push(["andar:" + a.chave, a.titulo, S.produtos.get(a.secoes[0].ids[0]), ""]));
  return `${itens.length ? `<div class="tip">${botoesTipo(itens)}</div>` : ""}<h2>Todos os produtos</h2><div class="tip">${botoesTipo(mercado)}</div>`;
}

export function resultadoBusca(S) {
  if (S.busca.trim().length < 2) return "";
  if (!S.achados) return espera("Procurando…");
  if (S.achados.falhou) return `<p class="erro">Não deu para procurar agora. Confira a internet e tente de novo.</p>`;
  if (!S.achados.lista.length) return `<p class="aviso">Não achamos “${E(S.busca.trim())}”. Tente outro nome ou toque em Ajuda.</p>`;
  return `<p class="conta">${S.achados.mais ? `Mostrando os ${S.achados.lista.length} primeiros` : plural(S.achados.lista.length, "produto", "produtos")}</p>${linhas(S, S.achados.lista)}`;
}

// A lista da cesta vem separada por tipo, para a pessoa conferir uma parte de cada vez.
export function tipoDoGrupo(grupo) {
  if (/sabonete|papel hig|creme dental|escova|shampoo|desodorante|fralda|absorvente/i.test(grupo)) return "Higiene";
  if (/lava-?roupa|sab[aã]o|amaciante|sanit[aá]ria|desinfetante|detergente|palha de a[cç]o|limpeza|inseticida/i.test(grupo)) return "Limpeza";
  return "Alimentos";
}
// "85 g" não pode quebrar no meio da linha.
const medidaJunta = (nome) => nome.replace(/(\d) (kg|g|ml|l|m|un|rolos)\b/gi, "$1\u00a0$2");
function listaDaCesta(S, c) {
  return ["Alimentos", "Higiene", "Limpeza"].map((tipo) => {
    const posicoes = c.posicoes.filter((p) => tipoDoGrupo(p.grupo) === tipo), html = linhasDaCesta(S, c, posicoes);
    return html ? `<h2 class="tipo">${tipo}</h2><div class="grade vem">${html}</div>` : "";
  }).join("");
}
function linhasDaCesta(S, c, posicoes) {
  const muda = S.mudando, marca = new Map();
  mudancas(c.posicoes).forEach((m) => marca.set(m.pos + "|" + m.id, m));
  return posicoes.flatMap((p) => {
    const ids = p.tem.map((o) => ({ ...o }));
    p.vem.forEach((o) => { if (!ids.some((t) => t.id === o.id) && marca.get(p.pos + "|" + o.id)?.tipo === "tirou") ids.push({ id: o.id, q: 0, vinha: o.q }); });
    return ids.map((o) => {
      const m = marca.get(p.pos + "|" + o.id), produto = S.produtos.get(o.id), fora = !o.q;
      const aviso = !m ? "" : m.tipo === "tirou" ? "Você tirou" : m.tipo === "trocou" ? "Você trocou" : m.tipo === "colocou" ? "Você colocou" : `Vinham ${m.qAntes}`;
      const dentro = `${muda ? foto(produto, 84) : fotoVer(produto, 84)}<span class="t"><span>${medidaJunta(E(produto?.nome || "Produto"))}</span>${fora ? "" : `<span class="quanto">Quantidade: <b>${o.q}</b></span>`}${aviso ? `<em>${aviso}</em>` : ""}</span>`;
      return muda
        ? `<button type="button" class="lin ${fora ? "fora" : ""}" data-a="item" data-v="${p.pos}|${o.id}">${dentro}<span class="m">Mudar</span></button>`
        : `<button type="button" class="lin ${fora ? "fora" : ""}" data-a="ficha" data-v="${p.pos}|${o.id}" aria-haspopup="dialog">${dentro}</button>`;
    });
  }).join("");
}

// O valor da cesta como ela vem: trocas e produtos a mais mudam o total, por isso "A partir de".
export const precoCesta = (preco) => typeof preco === "number" ? `<small>A partir de</small> ${R(preco)}` : preco === null ? "Veja o preço" : "Carregando…";
export const contaCesta = (n) => n ? n + " produtos" : "Ver produtos";
export function cartaoCesta(chave, nome, preco, conta) {
  const valor = `<span class="big${typeof preco === "number" ? "" : " carregando"}">${precoCesta(preco)}</span>`;
  return `<button class="cesta" type="button" data-a="abrir" data-v="${chave}"><img src="assets/cestas/cesta-${chave}.webp" alt="" width="400" height="400" decoding="async">${chave === "pequena" ? "<em>Mais pedida</em>" : ""}<span><b>${nome}</b>${valor}<u>${contaCesta(conta)}</u></span></button>`;
}
const DESENHOS = {
  lupa: '<circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4.5 4.5"/>',
  entrega: '<path d="M2 6h12v11H2zM14 10h4l4 4v3h-8z"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
  compra: '<path d="M2 3h3l2.5 12h11L21 7H6"/><circle cx="9" cy="20" r="1.5"/><circle cx="17" cy="20" r="1.5"/>',
  repetir: '<path d="M4 12a8 8 0 0 1 14-5l2 2M20 4v5h-5M20 12a8 8 0 0 1-14 5l-2-2M4 20v-5h5"/>',
  oferta: '<path d="M3 3h9l9 9-9 9-9-9z"/><circle cx="8" cy="8" r="1.5"/>',
  estrela: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.2l-5.6 3 1.1-6.2L3 9.600l6.200-.9z"/>',
  mercearia: '<path d="M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2"/>',
  limpeza: '<path d="M9 9h6l2 4v8H7v-8zM10 9V4h5l3 2M10 6h4"/>',
  casa: '<path d="m3 11 9-8 9 8M5 9.5V21h14V9.5"/>',
  dia: '<path d="M4 6h16v15H4zM4 11h16M8 3v5M16 3v5"/>',
  local: '<path d="M12 21s7-6.5 7-11.5a7 7 0 0 0-14 0C5 14.5 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  pix: '<path d="m12 3 9 9-9 9-9-9zM8 8l4 4 4-4M8 16l4-4 4 4"/>',
  cartao: '<path d="M3 5h18v14H3zM3 10h18M7 15h4"/>',
  vale: '<path d="M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21V3c-3 1-4 5-4 9h4"/>',
  dinheiro: '<path d="M2 6h20v12H2z"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  higiene: '<path d="M12 3s7 7 7 11.5a7 7 0 0 1-14 0C5 10 12 3 12 3z"/>'
};
const DESENHO_TIPO = { ofertas: "oferta", "mais-vendidos": "estrela", "categoria:mercearia": "mercearia", "categoria:limpeza_lavanderia": "limpeza", "categoria:higiene_beleza": "higiene", "categoria:casa_pet": "casa" };
const DESENHO_PAGAMENTO = { "PIX": "pix", "Cartão de crédito": "cartao", "Cartão alimentação/refeição": "vale", "Dinheiro": "dinheiro" };
const icone = (nome, lado = 24) => `<svg viewBox="0 0 24 24" width="${lado}" height="${lado}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DESENHOS[nome]}</svg>`;
const ATALHOS = [["ofertas", "Ofertas", "oferta"], ["mais-vendidos", "Mais vendidos", "estrela"], ["categoria:mercearia", "Mercearia", "mercearia"], ["categoria:limpeza_lavanderia", "Limpeza", "limpeza"], ["categoria:higiene_beleza", "Higiene", "higiene"]];
const seuPedido = (S) => `<section class="seu" aria-label="Seu pedido"><p><b>${[S.cesta ? (S.vezes > 1 ? S.vezes + " × " : "") + S.cesta.titulo : "", S.extras.size ? plural(contaExtras(S.extras), "produto", "produtos") : ""].filter(Boolean).join(" + ")}</b><b class="big">${R(total(S))}</b></p><div><button type="button" class="sec" data-a="avulso">+ Produtos</button><button type="button" class="pri" data-a="continuar" id="sidebar-checkout">Continuar</button></div></section>`;

const doCodigo = (c) => c.codigo ? `<div class="aviso"><b>Cesta do código ${c.codigo}</b><br>Preço válido até ${dataBr(c.vale)}.${c.trocas.map((t) => `<br>${E(t.from)} acabou. No lugar vai ${E(t.to)}, pelo mesmo preço.`).join("")}${c.saiu.map((t) => `<br>${E(t.name)} acabou e saiu da cesta. O valor já foi descontado.`).join("")}</div>` : "";
const ICONE_MANDAR = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12v8h14v-8"/></svg>';

export const TELAS = {
  // Início com cara de aplicativo: pouco texto, foto grande e tudo a um toque. O index.html já vem com esta tela pronta (um teste confere).
  inicio(S) {
    const tem = S.cesta || S.extras.size;
    return [`<h1 id="h" class="oculto" tabindex="-1">Cestas básicas Dona Antônia</h1>
<button type="button" class="procura" data-a="procurar">${icone("lupa")}Procurar um produto</button>
<p class="frete">${icone("entrega")}Entrega grátis em Cuiabá e Várzea Grande</p>
${tem ? seuPedido(S) : `<button type="button" class="monta" data-a="avulso">${icone("compra", 30)}<b>Montar minha compra</b><span aria-hidden="true">›</span></button>`}
${!tem && S.ultimo ? `<button class="repete" type="button" data-a="repetir">${icone("repetir")}<b>Repetir meu último pedido</b></button>` : ""}
<div class="atalhos">${ATALHOS.map(([id, nome, desenho]) => `<button type="button" data-a="tipo" data-v="${id}"><i>${icone(desenho, 28)}</i>${nome}</button>`).join("")}</div>
<h2>Cestas</h2>
<div class="cestas">${CESTAS.map(([chave, nome]) => cartaoCesta(chave, nome, S.precos ? S.precos[chave] ?? null : undefined, S.contas[chave])).join("")}</div>
<button type="button" class="link" data-a="codigo">Tenho o código de uma cesta</button>`, ""];
  },

  // Aba Pedidos: o que está em andamento, o último para repetir e os já feitos neste aparelho.
  pedidos(S) {
    const tem = S.cesta || S.extras.size;
    return [`${h1("Pedidos")}${tem ? seuPedido(S) + '<button type="button" class="link" data-a="esvaziar">Esvaziar o pedido</button>' : '<p class="soft">Nenhum pedido começado.</p><button type="button" class="pri" data-a="inicio">Ver as cestas</button><button type="button" class="sec" data-a="avulso">Montar minha compra</button>'}
${!tem && S.ultimo ? `<button class="repete" type="button" data-a="repetir">${icone("repetir")}<b>Repetir meu último pedido</b></button>` : ""}
<section id="my-orders" class="meus" hidden></section>`, ""];
  },

  cesta(S) {
    const c = S.vendo;
    if (!c) return [`${h1(nomeCesta(S.chaveVendo))}${S.falhouCesta ? '<p class="erro" role="alert">Não deu para abrir esta cesta agora.</p>' : espera("Carregando os produtos…")}`, S.falhouCesta ? botao("Tentar de novo", "tentar") : ""];
    const mudou = mudancas(c.posicoes).length, vazia = !c.posicoes.some((p) => p.tem.length);
    const troca = S.cesta && S.chave !== S.chaveVendo && !S.mudando;
    const rodape = (rotulo, acao, mais = "") => linhaTotal(total(S, c)) + botao(rotulo, acao, vazia || !c.aVenda ? "disabled" : "") + mais;
    return [`${S.mudando ? h1("Toque no que você quer mudar") : `<div class="capa"><img class="foto" src="assets/cestas/cesta-${S.chaveVendo}.webp" alt="Foto da ${c.titulo}" width="400" height="400">${h1(S.repetindo ? "Seu último pedido" : c.titulo)}<p>${S.repetindo ? c.titulo + ". " : ""}${mudou ? "Confira a lista:" : unidades(c) + " produtos"}</p>${troca ? `<p class="aviso">Ela entra no lugar da ${S.cesta.titulo}.</p>` : ""}${doCodigo(c)}${c.aVenda ? vazia ? "" : `<button type="button" class="mais manda" data-a="compartilhar">${ICONE_MANDAR}Compartilhar</button>` : '<p class="erro">Esta cesta não está disponível agora. Escolha outra ou toque em Ajuda.</p>'}</div>`}
${erroSolto(S)}${listaDaCesta(S, c)}${vazia ? '<p class="erro">Você tirou todos os produtos. Deixe pelo menos um.</p>' : ""}
${S.mudando ? '<button type="button" class="mais" data-a="outros">Colocar outro produto</button>' + (mudou ? '<button type="button" class="mais fraco" data-a="original">Deixar a cesta como ela vem</button>' : "") : ""}`,
      S.mudando ? rodape("Pronto", "fimmudar") : rodape(S.voltar ? "Voltar para o pedido" : S.repetindo ? "Pedir igual" : mudou || c.codigo ? "Continuar" : "Quero esta cesta", "quero", segundo(mudou ? "Mudar mais algum produto" : "Quero trocar algum produto", "mudar"))];
  },

  // Quem recebeu um código digita aqui. O link da mensagem já chega com ele escrito.
  codigo(S) {
    return [`${h1("Abrir cesta com código")}<p>O código tem 2 letras e 2 números. Ele está na imagem que você recebeu.</p>${S.ocupado ? espera("Procurando a cesta…") : campo(S, "codigo", "Código", 'type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="6" placeholder="Ex.: AB27"')}`,
      S.ocupado ? "" : botao("Abrir a cesta", "abrecodigo")];
  },

  compartilhar(S) {
    const p = S.partilha;
    if (p.falhou) return [`${h1("Compartilhar esta cesta")}<p class="erro" role="alert">Não deu para preparar a imagem agora. Confira a internet e tente de novo.</p>`, botao("Tentar de novo", "compartilhar")];
    if (!p.url) return [`${h1("Compartilhar esta cesta")}${espera("Preparando a imagem…")}`, ""];
    return [`${h1("Compartilhar esta cesta")}<p>Quem receber pode pedir com o código <b class="nq">${p.codigo}</b> até <b class="nq">${dataBr(p.vale)}</b>, por <b class="nq">${R(p.centavos)}</b>.</p>${p.direto ? "" : '<p class="aviso">A mensagem vai com o link e o código. Para mandar a imagem também, toque em “Salvar a imagem” e coloque na conversa.</p>'}${p.mandou ? lembrete(S, p) : ""}
<img class="previa" src="${p.url}" alt="Imagem da ${E(p.titulo)} com os produtos, o preço e o código ${p.codigo}">${p.mandou ? "" : lembrete(S, p)}`,
      botao("Mandar no WhatsApp", "manda") + `<a class="sec" href="${p.url}" download="dona-antonia-${p.codigo}.jpg">Salvar a imagem</a>`];
  },

  produto(S) {
    const c = S.vendo, pos = c.posicoes.find((p) => p.pos === S.item.pos), id = S.item.id, produto = S.produtos.get(id);
    const q = pos.tem.find((o) => o.id === id)?.q || 0, vinha = pos.vem.find((o) => o.id === id), ops = S.opcoes.get(pos.pos);
    const mudou = mudancas([pos]).length > 0;
    const lista = ops?.lista.map((o) => S.produtos.get(o)).filter(Boolean) || [];
    const opcoes = S.mistura
      ? `<h2>Escolha quantos de cada</h2>${lista.map((o) => { const n = pos.tem.find((t) => t.id === o.id)?.q || 0; return `<div class="lin">${foto(o)}<span class="t">${E(o.nome)}<small><b>${R(o.preco)}</b> cada</small></span><span class="qt"><button type="button" data-a="menosmix" data-v="${o.id}" aria-label="Diminuir ${E(o.nome)}" ${n ? "" : "disabled"}>−</button><b aria-live="polite">${n}</b><button type="button" data-a="maismix" data-v="${o.id}" aria-label="Aumentar ${E(o.nome)}">+</button></span></div>`; }).join("")}`
      : `<h2>Ou troque por outro</h2>${lista.map((o) => `<button type="button" class="op ${o.id === id ? "on" : ""}" data-a="trocar" data-v="${o.id}" aria-pressed="${o.id === id}">${foto(o)}<span class="t">${E(o.nome)}<small><b>${R(o.preco)}</b> cada</small></span></button>`).join("")}`;
    return [`<div class="pf">${foto(produto, 112)}${h1(E(produto?.nome || "Produto"))}</div>${erroSolto(S)}
${S.mistura ? "" : `<h2>Quantos você quer?</h2><div class="qt gr"><button type="button" data-a="menos" aria-label="Diminuir" ${q < 1 ? "disabled" : ""}>−</button><b aria-live="polite">${q}</b><button type="button" data-a="mais" aria-label="Aumentar">+</button></div>
${q ? '<button type="button" class="op meio" data-a="tirar">Não quero este produto</button>' : `<p class="erro">${vinha ? "Este produto vai sair da cesta." : "Este produto não está na cesta."}</p>`}`}
${mudou ? '<button type="button" class="op meio" data-a="volta">Deixar como vem na cesta</button>' : ""}
${!ops || ops.carregando && !lista.length ? espera("Carregando as opções de troca…") : ops.falhou && !lista.length ? '<p class="aviso">Não deu para carregar as trocas.</p><button type="button" class="mais" data-a="opcoes">Tentar de novo</button>' : lista.length > 1 && (q || S.mistura) ? opcoes + (ops.proxima != null ? `<button type="button" class="mais" data-a="opcoes" ${ops.carregando ? "disabled" : ""}>${ops.carregando ? "Carregando…" : "Ver mais opções"}</button>` : "") + (S.mistura ? "" : '<button type="button" class="link" data-a="misturar">Quero levar de mais de um tipo</button>') : ""}`,
      linhaTotal(total(S, c), rotuloTotal(S, S.vendo)) + botao("Pronto", "fimitem")];
  },

  produtos(S) {
    const { falta: semNaCesta, leve, resta } = sugestoes(S), n = contaExtras(S.extras), minimo = falta(S);
    const ja = (S.jaTem || []).map((id) => S.extras.get(id) || S.produtos.get(id)).filter(Boolean), escondidos = new Set(ja.map((p) => p.id));
    const parte = (titulo, lista) => { const l = lista.filter((p) => !escondidos.has(p.id)); return l.length ? `<h2>${titulo}</h2>${linhas(S, l)}` : ""; };
    const procurando = S.busca.trim().length > 1;
    return [`${h1(S.cesta ? "Quer levar mais?" : "Produtos")}${S.cesta ? "" : `<p class="soft">Pedido mínimo: ${R(MINIMO_CENTAVOS)}</p>`}${erroSolto(S)}
<label for="busca" class="oculto">Procurar um produto</label><div class="bus">${icone("lupa")}<input id="busca" type="text" inputmode="search" enterkeyhint="search" value="${E(S.busca)}" autocomplete="off" placeholder="Procurar um produto"><button type="button" data-a="limpa" id="limpa" ${S.busca ? "" : "hidden"}>Limpar</button></div>
<div id="res" aria-live="polite">${resultadoBusca(S)}</div><div id="resto" ${procurando ? "hidden" : ""}>${ja.length ? `<h2>Você já colocou</h2>${linhas(S, ja)}` : ""}
${S.cesta ? "" : tipos(S)}${!S.vitrine ? S.falhouVitrine ? '<p class="aviso">Não deu para carregar as sugestões. Você pode procurar pelo nome ou continuar.</p><button type="button" class="mais" data-a="vitrine">Tentar de novo</button>' : espera("Carregando sugestões…") : `${parte("Esta cesta não vem com", semNaCesta)}${parte(S.cesta ? "Leve também" : "Os mais procurados", leve)}${resta ? `<button type="button" class="mais" data-a="vermais">Ver mais ${plural(resta, "sugestão", "sugestões")}</button>` : ""}`}
${S.cesta ? "<h2>Mais produtos</h2>" + tipos(S) : ""}</div>`,
      `${n ? `<p class="nx">Você colocou ${plural(n, S.cesta ? "produto a mais" : "produto", S.cesta ? "produtos a mais" : "produtos")}</p>` : ""}${linhaTotal(total(S))}${minimo && total(S) ? `<p class="fal">Faltam ${R(minimo)} para o pedido mínimo</p>` : ""}${botao(n || !S.cesta ? "Continuar" : "Não, continuar", "fimprodutos", 'id="checkout-continuar"')}`];
  },

  tipo(S) {
    const t = S.tipo, n = contaExtras(S.extras);
    return [`${h1(E(t.titulo))}${t.secoes.length > 1 ? `<div class="chips" role="group" aria-label="Escolha uma parte">${t.secoes.map((s, k) => `<button type="button" data-a="secao" data-v="${k}" aria-pressed="${k === t.secao}">${E(s.titulo)}</button>`).join("")}</div>` : ""}
${t.lista.length ? linhas(S, t.lista) : t.carregando ? espera("Carregando os produtos…") : t.falhou ? '<p class="erro">Não deu para carregar os produtos.</p>' : '<p class="aviso">Nenhum produto aqui agora.</p>'}
${t.falhou || t.proxima != null ? `<button type="button" class="mais" data-a="maistipo" ${t.carregando ? "disabled" : ""}>${t.carregando ? "Carregando…" : t.falhou ? "Tentar de novo" : "Ver mais produtos"}</button>` : ""}`,
      `${n ? `<p class="nx">Você colocou ${plural(n, S.cesta ? "produto a mais" : "produto", S.cesta ? "produtos a mais" : "produtos")}</p>` : ""}${linhaTotal(total(S))}${botao("Pronto", "fimtipo")}`];
  },

  telefone(S) {
    return [`<div id="customer-card">${passo(S, "telefone")}${h1("Qual é o seu WhatsApp?")}<p>Vamos mandar a confirmação do pedido para ele.</p>${campo(S, "tel", "Número com DDD", 'type="tel" inputmode="tel" autocomplete="tel-national" placeholder="65 9…" maxlength="22"')}${erroSolto(S)}</div>`,
      linhaTotal(total(S)) + botao(S.ocupado ? "Procurando seu cadastro…" : "Continuar", "fimtelefone", S.ocupado ? "disabled" : "")];
  },

  documento(S) {
    const incompleto = S.pedeDocumento === "falta";
    return [`<div id="customer-document-verification">${passo(S, "documento")}${h1(incompleto ? "Falta o seu CPF ou CNPJ" : "Confirme que é você")}<p>${incompleto ? "Precisamos dele para emitir a nota fiscal. É só desta vez." : "Para proteger o seu endereço, escreva os 4 últimos números do CPF ou CNPJ do cadastro."}</p>${campo(S, "doc", incompleto ? "CPF ou CNPJ" : "4 últimos números", 'inputmode="numeric" autocomplete="off" maxlength="18"')}${erroSolto(S)}</div>`,
      linhaTotal(total(S)) + botao(S.ocupado ? "Conferindo…" : "Continuar", "fimdocumento", S.ocupado ? "disabled" : "")];
  },

  nome(S) {
    return [`<div id="customer-registration">${passo(S, "nome")}${h1("Qual é o seu nome?")}${campo(S, "nome", "Nome e sobrenome", 'autocomplete="name" maxlength="120"')}${campo(S, "cpf", "CPF ou CNPJ", 'inputmode="numeric" autocomplete="off" maxlength="18"', "Precisamos dele para emitir a nota fiscal.")}
<label for="mes">Mês do seu aniversário (se quiser)</label><select id="mes"><option value="">Escolha o mês (tem desconto)</option>${MESES.map((m, k) => `<option value="${k + 1}" ${Number(S.form.mes) === k + 1 ? "selected" : ""}>${m}</option>`).join("")}</select>
<label class="marca"><input type="checkbox" id="ofertas-zap" ${S.form.ofertas ? "checked" : ""}><span>Aceito receber ofertas e novidades da Dona Antônia pelo WhatsApp no número informado. Posso cancelar quando quiser.</span></label>${erroSolto(S)}</div>`, linhaTotal(total(S)) + botao("Continuar", "fimnome")];
  },

  endereco(S) {
    const lista = S.cli?.addresses || [];
    if (lista.length && !S.outro) {
      const unico = lista.length === 1, a = S.endereco || lista[0];
      return [`<div class="customer-address-book">${passo(S, "endereco")}${h1(unico ? "Entregar no endereço de sempre?" : "Em qual endereço vamos entregar?")}
${unico ? `<p class="casa">${enderecoLinhas(a)}</p>` : lista.map((e) => `<button type="button" class="op ${S.endereco?.id === e.id ? "on" : ""}" data-a="casa" data-v="${E(e.id)}" aria-pressed="${S.endereco?.id === e.id}"><i>${icone("local")}</i><span class="t">${enderecoLinhas(e)}</span></button>`).join("")}${S.cli.masked ? '<p class="soft">Uma parte fica escondida para proteger você.</p>' : ""}${erroSolto(S)}</div>`,
        unico ? linhaTotal(total(S)) + botao("Sim, entregar aqui", "enderecosim") + segundo("Não, é outro endereço", "outroendereco") : linhaTotal(total(S)) + segundo("É outro endereço", "outroendereco")];
    }
    return [`<div id="customer-registration">${passo(S, "endereco")}${h1("Qual é o endereço da entrega?")}
${campo(S, "cep", "CEP (se souber)", 'inputmode="numeric" autocomplete="postal-code" maxlength="9"', S.dicaCep || "Com o CEP, a rua já aparece escrita.")}
${campo(S, "rua", "Rua ou avenida", 'autocomplete="address-line1" maxlength="180"')}${campo(S, "num", "Número da casa", 'autocomplete="off" maxlength="40"', "Se não tiver, escreva S/N.")}${campo(S, "bairro", "Bairro", 'autocomplete="address-level3" maxlength="120"')}
<fieldset><legend>Cidade</legend>${["Cuiabá", "Várzea Grande"].map((c) => `<button type="button" class="op ${S.form.cidade === c ? "on" : ""}" data-a="cidade" data-v="${c}" aria-pressed="${S.form.cidade === c}"><span class="t">${c}</span></button>`).join("")}</fieldset>${S.erro?.campo === "cidade" ? erro(S) : ""}
${campo(S, "ref", "Complemento ou ponto de referência (se quiser)", 'autocomplete="off" maxlength="180" placeholder="Ex.: perto da padaria"')}${erroSolto(S)}</div>`,
      linhaTotal(total(S)) + botao(S.ocupado ? "Salvando…" : "Continuar", "fimendereco", S.ocupado ? "disabled" : "")];
  },

  dia(S) {
    const lista = S.dias;
    return [`${passo(S, "dia")}${h1("Que dia podemos entregar?")}${erroSolto(S)}${!lista ? S.falhouDias ? '<p class="erro">Não deu para carregar os dias de entrega.</p><button type="button" class="mais" data-a="dias">Tentar de novo</button>' : espera("Carregando os dias…") : !lista.length ? '<p class="aviso">Não há dia de entrega disponível agora. Toque em Ajuda para falar com a loja.</p>' : lista.map((d) => { const [grande, pequeno] = nomeDoDia(d); return `<button type="button" class="op ${S.dia === d ? "on" : ""}" data-a="dia" data-v="${d}" aria-pressed="${S.dia === d}"><i>${icone("dia")}</i><span class="t"><b>${grande}</b><small>${pequeno}</small></span></button>`; }).join("")}<p class="soft">Avisamos no WhatsApp quando sair para entrega.</p>`,
      S.dia ? linhaTotal(total(S)) + botao("Continuar", "fimdia") : ""];
  },

  pagamento(S) {
    return [`${passo(S, "pagamento")}${h1("Como você quer pagar?")}<p>Você não paga nada agora.</p>${PAGAMENTOS.map(([valor, nome, dica]) => `<button type="button" class="op ${S.pag === valor ? "on" : ""}" data-a="pag" data-v="${valor}" aria-pressed="${S.pag === valor}"><i>${icone(DESENHO_PAGAMENTO[valor])}</i><span class="t"><b>${nome}</b>${dica ? `<small>${dica}</small>` : ""}</span></button>`).join("")}${erroSolto(S)}`,
      S.pag ? linhaTotal(total(S)) + botao("Continuar", "fimpagamento") : ""];
  },

  conferir(S) {
    const extras = [...S.extras.values()], m = S.cesta ? mudancas(S.cesta.posicoes) : [], minimo = falta(S);
    const bloco = (titulo, valor, alvo, acao = "Mudar") => `<div class="bl"><div><b>${titulo}</b><small>${valor}</small></div><button type="button" data-a="editar" data-v="${alvo}" aria-label="${acao}: ${titulo}">${acao}</button></div>`;
    const conflito = S.conflitos.length ? `<div class="conf">${S.conflitos.map((c) => `<div class="bl"><div><b>${E(c.name || "Produto")}</b><small>${Number(c.available) > 0 ? `Você pediu ${Number(c.requested)}. Temos só ${Math.trunc(Number(c.available))}.` : "Acabou agora há pouco."}</small></div>${S.extras.has(String(c.id)) ? `<button type="button" data-a="tiraconflito" data-v="${E(c.id)}">Tirar</button>` : ""}</div>`).join("")}</div>` : "";
    const envia = S.edicao ? "Salvar alterações" : "Fazer o pedido";
    return [`${h1(S.edicao ? "Salvar o pedido assim?" : "Está tudo certo?")}${erroSolto(S)}${conflito}
${S.cesta ? bloco(`${S.vezes > 1 ? S.vezes + " cestas iguais: " : ""}${S.cesta.titulo}${S.vezes > 1 ? "" : ": " + R(S.cesta.total)}`, m.length ? m.map((x) => fraseMudanca(S, x)).join("<br>") : "Do jeito que ela vem", "cesta", "Ver produtos") + `<div class="bl quantas"><div><b>Quantas cestas iguais?</b><small>${S.vezes > 1 ? `${S.vezes} × ${R(S.cesta.total)} = <b class="nq">${R(S.cesta.total * S.vezes)}</b>` : "Todas com os mesmos produtos"}${S.vezes === MAXIMO_DE_CESTAS ? "<br>Para mais de 10, toque em Ajuda." : ""}</small></div><span class="qt"><button type="button" data-a="menoscesta" aria-label="Diminuir cestas" ${S.vezes < 2 ? "disabled" : ""}>−</button><b aria-live="polite">${S.vezes}</b><button type="button" data-a="maiscesta" aria-label="Aumentar cestas" ${S.vezes === MAXIMO_DE_CESTAS ? "disabled" : ""}>+</button></span></div>` : ""}
${bloco(extras.length ? `${S.cesta ? "Produtos a mais" : "Produtos"}: ${R(somaExtras(S.extras))}` : "Produtos a mais", extras.length ? extras.map((e) => `${e.q} ${E(e.nome)}`).join("<br>") + (S.vezes > 1 ? "<br>Vão uma vez só, não multiplicam." : "") : "Nenhum", "produtos", "Ver produtos")}
<div class="customer-address-book">${bloco("Entregar em", E(enderecoTexto(S.endereco)), "endereco")}</div>${bloco("Dia da entrega", S.dia ? nomeDoDia(S.dia).join(", ") : "", "dia")}${bloco("Pagamento", nomePagamento(S.pag), "pagamento")}
<div id="customer-card">${bloco("Seu WhatsApp", `${telefoneBonito(S.fone)}${S.cli?.display_name ? "<br>" + E(S.cli.display_name) : ""}`, "telefone")}</div>
<p class="gratis">Entrega: <b>grátis</b></p>${S.falhas > 0 ? '<button type="button" class="mais" data-a="zap">Mandar o pedido pelo WhatsApp</button>' : ""}`,
      linhaTotal(total(S)) + (minimo ? `<p class="fal">Faltam ${R(minimo)} para o pedido mínimo de ${R(MINIMO_CENTAVOS)}</p>` : "") + botao(S.enviando ? "Enviando o pedido…" : envia, "fazer", `id="confirm-order" ${S.enviando || minimo ? "disabled" : ""}`)];
  },

  pronto(S) {
    const f = S.feito;
    return [`<div class="feito"><div class="ok"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5 10 18 20 6.5"/></svg></div>${h1(f.editado ? "Pedido alterado!" : "Pedido feito!")}
<p class="recibo">${f.codigo ? `Número do pedido: <b>${E(f.codigo)}</b><br>` : ""}${f.cestas ? `<b>${E(f.cestas)}</b><br>` : ""}Entrega: <b>${E(f.dia)}</b><br>Pagamento: <b>${E(f.pag)}</b><br>Total: <b class="nq">${R(f.total)}</b></p>
<p>A confirmação chega no seu WhatsApp em alguns minutos.</p></div>${f.link ? `<a class="mais" href="${E(f.link)}">Acompanhar o meu pedido</a>` : ""}<button type="button" class="mais fraco" data-a="zap">Falar com a loja no WhatsApp</button>`, botao("Voltar para o início", "inicio")];
  },

  // Dúvidas abertas uma por vez: a tela fica curta e a pessoa acha rápido o que procura.
  ajuda(S) {
    const tem = S.cesta || S.extras.size;
    return [`${h1("Como podemos ajudar?")}
<div class="duvidas">${DUVIDAS.map(([p, r]) => `<details name="duvida"><summary>${p}</summary><div>${r}</div></details>`).join("")}</div>
<div class="gente"><h2>Prefere falar com uma pessoa?</h2><p>A equipe da Dona Antônia continua o pedido com você pelo WhatsApp <b class="nq">(65) 99815-0975</b>.</p>${tem ? "<p><b>O que você já escolheu vai escrito na mensagem.</b> Você não perde nada.</p>" : ""}<p class="soft">Atendemos ${HORARIO.join("; ")}.</p></div>`,
      botao("Falar no WhatsApp", "zap")];
  },

  informacoes() {
    const bloco = (titulo, texto) => `<section class="inf"><h2>${titulo}</h2>${texto}</section>`;
    return [`${h1("Informações da loja")}<p>A Dona Antônia vende cestas básicas e produtos de mercado pela internet, com entrega na sua casa.</p>
<div class="infs">${bloco("Entrega", "<p><b>Grátis</b> em Cuiabá e Várzea Grande.</p><p>Você escolhe o dia na hora do pedido, e avisamos no WhatsApp quando sair para entrega.</p>")}
${bloco("Pagamento", `<p><b>Você não paga nada no site.</b></p><ul>${PAGAMENTOS.map(([, nome, dica]) => `<li><b>${nome}</b>${dica ? `<small>${dica}</small>` : ""}</li>`).join("")}</ul>`)}
${bloco("Atendimento", `<ul>${HORARIO.map((h) => `<li>${h.charAt(0).toUpperCase() + h.slice(1)}</li>`).join("")}<li>Domingo e feriado: fechado</li></ul><p>Pelo site você pode pedir a qualquer hora.</p>`)}
${bloco("Pedido mínimo", `<p>${R(MINIMO_CENTAVOS)}, com cesta ou só com produtos.</p><p>Mais de 10 cestas, para empresa ou doação? Combine pelo WhatsApp.</p>`)}
${bloco("Onde ficamos", "<p>Bairro Nossa Senhora Aparecida, região do Coxipó, em Cuiabá, Mato Grosso.</p>")}
${bloco("Fale com a gente", `<p><a href="https://wa.me/5565998150975" target="_blank" rel="noopener">WhatsApp (65) 99815-0975</a></p><p><a href="https://www.instagram.com/super.cestas.dona.antonia/" target="_blank" rel="noopener">Instagram @super.cestas.dona.antonia</a></p>`)}
${bloco("Dados da empresa", '<p>Super Cestas Dona Antonia LTDA<br>CNPJ <span class="nq">51.385.335/0001-06</span></p>')}
${bloco("Seus dados", '<p>Usamos os seus dados para entregar o pedido e emitir a nota fiscal. Não vendemos nem repassamos.</p><p><a href="privacidade.html">Ler sobre privacidade</a></p>')}</div>`,
      botao("Falar no WhatsApp", "zap")];
  }
};
// Texto do cadastro sem o que não ajuda quem compra: código de barras e textos só com abreviações em maiúsculas.
export function descricao(detalhe, nome = "") {
  const t = String(detalhe?.description || "").replace(/[,;]?\s*\bEAN:?\s*\d{8,14}/gi, "").trim();
  return /[a-zà-ÿ]/.test(t) && t.toLowerCase() !== nome.toLowerCase() ? t : "";
}
// Tela do produto: sobe de baixo no celular e abre no meio no computador.
export const FICHA = {
  texto(S) {
    const { id, pos } = S.ficha, p = S.produtos.get(id), d = S.detalhes.get(id), t = descricao(d, p.nome);
    // Na cesta basta a foto grande e o nome; a descrição fica para os produtos a mais.
    if (pos) return `<h2 id="ficha-nome" tabindex="-1">${E(p.nome)}</h2>`;
    const dados = (d?.characteristics || []).filter((c) => ["Marca", "Embalagem"].includes(c.label)).map((c) => `${E(c.label)}: <b>${E(c.value)}</b>`).join("<br>");
    return `<h2 id="ficha-nome" tabindex="-1">${E(p.nome)}</h2><p class="big">${precoLinha(p)}</p>${t ? `<p class="desc">${E(t)}</p>` : ""}${dados ? `<p class="soft">${dados}</p>` : ""}${d === undefined ? espera("Carregando a descrição…") : ""}`;
  },
  acoes(S) {
    const { id, pos } = S.ficha, p = S.produtos.get(id);
    const seletor = (q, menos, mais, cheio) => `<div class="qt gr"><button type="button" data-a="${menos}" data-v="${id}" aria-label="Diminuir" ${q ? "" : "disabled"}>−</button><b aria-live="polite">${q}</b><button type="button" data-a="${mais}" data-v="${id}" aria-label="Aumentar" ${cheio ? "disabled" : ""}>+</button></div>`;
    if (pos) {
      const linha = S.vendo.posicoes.find((x) => x.pos === pos), q = linha.tem.find((o) => o.id === id)?.q || 0;
      return `${erroSolto(S)}<p class="quantos">${q ? "Quantos na cesta" : "Este produto vai sair da cesta"}</p>${seletor(q, "menosmix", "maismix", false)}${linhaTotal(total(S, S.vendo), rotuloTotal(S, S.vendo))}${botao("Pronto", "fechaficha")}${q ? segundo("Trocar por outro", "trocaficha") : ""}`;
    }
    const q = S.extras.get(id)?.q || 0;
    return q ? `<p class="quantos">Quantos você quer?</p>${seletor(q, "menos1", "mais1", q >= Math.min(30, p.estoque))}${linhaTotal(q * p.preco, `${q} × ${R(p.preco)}`)}${botao("Pronto", "fechaficha")}` : `<button type="button" class="pri" data-a="mais1" data-v="${id}">Colocar no pedido</button>`;
  }
};
export const LARGAS = new Set(["inicio", "cesta", "produtos", "tipo"]);
