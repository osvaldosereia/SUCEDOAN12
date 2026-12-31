// Loja da Dona Antônia: uma pergunta por tela, letra fácil de ler e preço sempre à vista.
// Aqui ficam o estado, os toques e as conversas com o servidor. O desenho está em telas.mjs e as contas em carrinho.mjs.
import { digitos, linkWhatsapp, pedir, reais, texto } from "./api.mjs?v=10";
import {
  CHAVE_CARRINHO, CHAVE_ULTIMO, MAXIMO_DE_CESTAS, MAXIMO_POR_PRODUTO, MINIMO_CENTAVOS, codigoDaCesta, contaExtras, diferentesDoGuardado, documentoValido, estimativa,
  itensDoPedido, lerCesta, lerGuardado, mudancas, mudar, nomeDoDia, paraGuardar, posicoesParaServidor, produtoDe, telefone, unidades
} from "./carrinho.mjs?v=10";
import { fazImagem, mensagem } from "./partilha.mjs?v=10";
import { CESTAS, FICHA, LARGAS, TELAS, acaoExtra, contaCesta, enderecoTexto, falta, fraseMudanca, nomeCesta, nomePagamento, resultadoBusca, total, precoCesta } from "./telas.mjs?v=10";

const $ = (id) => document.getElementById(id);
const memoria = {
  ler(chave) { try { return localStorage.getItem(chave); } catch (_) { return null; } },
  gravar(chave, valor) { try { valor == null ? localStorage.removeItem(chave) : localStorage.setItem(chave, valor); } catch (_) { /* navegador sem armazenamento */ } }
};
const UM_ANO = 400 * 24 * 60 * 60 * 1000;
const visitante = () => window.DonaTrack?.visitorId ? window.DonaTrack.visitorId() : "";
const codigoDoErro = (e) => e && e.dados && e.dados.error ? String(e.dados.error) : "";

const S = {
  produtos: new Map(), extras: new Map(), opcoes: new Map(), cestas: {}, precos: null, contas: {},
  chave: "", cesta: null, chaveVendo: "", vendo: null, falhouCesta: false, mudando: false, repetindo: false, item: null, mistura: false,
  vitrine: null, categorias: null, falhouVitrine: false, verMais: false, jaTem: [], tipo: null, busca: "", achados: null,
  form: {}, fone: "", cli: null, novo: false, nomeOk: false, pedeDocumento: "", docOk: false, doc4: "", endereco: null, outro: false, dicaCep: "",
  dias: null, falhouDias: false, dia: "", pag: "", voltar: false, erro: null, conflitos: [], ajuste: 0, falhas: 0,
  ocupado: false, enviando: false, feito: null, edicao: null, ultimo: null, ficha: null, detalhes: new Map(), vezes: 1, partilha: null
};

/* ---------- navegação ---------- */
let atual = "", restaurando = null;
const rolagem = {};

function rota() {
  let h = "";
  try { h = decodeURIComponent(location.hash.slice(1)); } catch (_) { h = ""; }
  h = h.toLowerCase().replace("mais_vendidos", "mais-vendidos");
  if (h.startsWith("cesta/")) return ["cesta", h.slice(6)];
  if (h.startsWith("codigo/")) return ["codigo", h.slice(7)];
  if (h === "monte-sua-cesta") return ["produtos"];
  if (h === "categoria/mais-vendidos") return ["tipo", "mais-vendidos"];
  if (h === "ofertas" || h === "mais-vendidos") return ["tipo", h];
  if (h.startsWith("categoria/") || h.startsWith("andar/")) return ["tipo", h.replace("/", ":")];
  return [TELAS[h] && h !== "tipo" ? h : "inicio"];
}
const identificado = () => Boolean(S.cli || S.novo);
function proxima() {
  if (!identificado()) return "telefone";
  if (S.pedeDocumento && !S.docOk) return "documento";
  if (S.novo && !S.cli && !S.nomeOk) return "nome";
  if (!S.endereco) return "endereco";
  if (!S.dia) return "dia";
  if (!S.pag) return "pagamento";
  return "conferir";
}
const ORDEM = ["telefone", "documento", "nome", "endereco", "dia", "pagamento", "conferir"];

// Se a pessoa chega numa tela que ainda não pode abrir (recarregou a página, usou um link), vai para a certa.
function permitida(tela) {
  if (tela === "pronto") return S.feito ? tela : "inicio";
  if (tela === "produto") return S.item && S.vendo ? tela : S.chaveVendo ? "cesta/" + S.chaveVendo : "inicio";
  if (tela === "compartilhar") return S.partilha ? tela : S.chaveVendo ? "cesta/" + S.chaveVendo : "inicio";
  if (!ORDEM.includes(tela)) return tela;
  if (!S.cesta && !S.extras.size) return "inicio";
  if (tela === "nome" && (!S.novo || S.cli)) return proxima();
  if (tela === "documento" && !S.pedeDocumento) return proxima();
  return ORDEM.indexOf(tela) > ORDEM.indexOf(proxima()) ? proxima() : tela;
}
function endereca(alvo, troca) {
  const n = Number(history.state?.n || 0);
  history[troca ? "replaceState" : "pushState"]({ n: troca ? n : n + 1 }, "", location.pathname + location.search + "#" + alvo);
}
function ir(alvo, troca) {
  if (location.hash !== "#" + alvo) {
    if (atual) rolagem[atual] = scrollY;
    endereca(alvo, troca);
    window.DonaTrack?.event("page_view", { section: alvo.replace(/[^a-z0-9_-]/gi, "-").slice(0, 40) });
  }
  S.erro = null;
  ver();
}
const segue = () => { S.voltar = false; ir(proxima()); };

function pinta() {
  const [tela] = rota(), [corpo, pe] = TELAS[tela](S);
  $("tela").innerHTML = corpo;
  $("pe").innerHTML = pe ? `<div>${pe}</div>` : "";
  if (tela === "tipo") mostraParte();
  if (tela === "pedidos") { window.DonaMyOrders?.render(); $("my-orders").querySelector("details")?.setAttribute("open", ""); }
  const n = (S.cesta ? S.vezes : 0) + contaExtras(S.extras);
  $("barra-conta").textContent = n || ""; $("barra-conta").hidden = !n;
  document.querySelectorAll("#barra [data-tela]").forEach((b) => b.dataset.tela === tela ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  pintaFicha();
}
function ver() {
  let [tela, arg] = rota();
  // Atualizou a página ou voltou para uma cesta aberta por código: abre o código de novo.
  const codigo = tela === "cesta" && history.state?.codigo;
  if (codigo && S.vendo?.codigo !== codigo && !restaurando) {
    if (S.cesta?.codigo === codigo) Object.assign(S, { chaveVendo: S.chave, vendo: S.cesta });
    else { endereca("codigo/" + codigo, true); [tela, arg] = rota(); }
  }
  const certa = restaurando && ORDEM.includes(tela) ? tela : permitida(tela);
  if (certa !== tela) { endereca(certa, true); [tela, arg] = rota(); }
  if (restaurando && ORDEM.includes(tela)) { endereca("inicio", true); tela = "inicio"; }
  if (tela === "cesta") abreCesta(CESTAS.some(([c]) => c === arg) ? arg : "economica");
  if (tela === "produtos" && atual !== "produtos" && !atual.startsWith("tipo")) { S.jaTem = [...S.extras.keys()]; S.busca = ""; S.achados = null; S.verMais = false; }
  if (tela === "tipo") abreTipo(arg);
  if (tela === "codigo" && arg) abreCodigo(arg);
  if (["cesta", "produtos", "tipo"].includes(tela)) carregaVitrine();
  if (tela === "produtos") carregaCategorias();
  if (tela === "produto") carregaOpcoes();
  if (tela === "telefone") usaCodigoDoLink();
  if (tela === "dia" || tela === "conferir") carregaDias();
  const casa = tela === "inicio" || tela === "pronto";
  document.body.dataset.tela = tela;
  document.body.classList.toggle("larga", LARGAS.has(tela));
  $("voltar").hidden = casa; $("marca").hidden = !casa; $("pedir-ajuda").hidden = tela === "ajuda"; $("ver-informacoes").hidden = tela === "informacoes";
  pinta();
  const nome = tela + (arg ? "/" + arg : "");
  if (nome !== atual) {
    // Com pedido começado, o início abre no alto: é lá que estão "Continuar" e "+ Produtos".
    const y = history.state?.volta === true && !(tela === "inicio" && (S.cesta || S.extras.size)) ? rolagem[nome] || 0 : 0;
    scrollTo(0, y);
    if (atual) $("h")?.focus({ preventScroll: true });
    atual = nome;
  }
}
function falha(texto, campo) {
  S.erro = { texto, campo };
  pinta();
  const alvo = campo && $(campo);
  if (alvo) alvo.focus({ preventScroll: true });
  document.querySelector(".erro")?.scrollIntoView({ block: "center" });
}

/* ---------- tela do produto ---------- */
function pintaFicha() {
  if (!S.ficha) return;
  const caixa = $("ficha-acoes"), foco = caixa.contains(document.activeElement) ? document.activeElement.dataset.a : "";
  caixa.innerHTML = FICHA.acoes(S);
  if (foco) (caixa.querySelector(`[data-a="${foco}"]:not(:disabled)`) || caixa.querySelector(".pri")).focus({ preventScroll: true });
}
function abreFicha(v) {
  const [pos, id] = v.includes("|") ? v.split("|") : ["", v], produto = S.produtos.get(id) || S.extras.get(id);
  if (!produto || S.ficha) return;
  S.produtos.set(id, produto);
  S.erro = null;
  S.ficha = { id, pos, v };
  // A seta de voltar do celular fecha a tela do produto em vez de sair da lista.
  history.pushState({ n: Number(history.state?.n || 0) + 1, ficha: true }, "");
  $("ficha-foto").innerHTML = produto.foto ? `<img src="${texto(produto.foto)}" alt="Foto de ${texto(produto.nome)}">` : "";
  $("ficha-foto").hidden = !produto.foto;
  $("ficha-texto").innerHTML = FICHA.texto(S);
  $("ficha-acoes").innerHTML = "";
  pintaFicha();
  $("ficha").showModal();
  $("ficha-rolar").scrollTop = 0;
  $("ficha-nome").focus({ preventScroll: true });
  if (pos || S.detalhes.has(id)) return;
  pedir("product", { params: { product_id: id } }).then((d) => S.detalhes.set(id, d.product), (e) => { if (codigoDoErro(e)) S.detalhes.set(id, null); return true; })
    .then((falhou) => { if (S.ficha?.id !== id) return; $("ficha-texto").innerHTML = falhou === true ? FICHA.texto({ ...S, detalhes: new Map([[id, null]]) }) : FICHA.texto(S); });
}
function fechaFicha() {
  const { v } = S.ficha;
  S.ficha = null;
  $("ficha").close();
  if (naTela("cesta")) pinta();
  document.querySelector(`[data-a="ficha"][data-v="${CSS.escape(v)}"]`)?.focus({ preventScroll: true });
}

const naTela = (...nomes) => nomes.includes(rota()[0]);

/* ---------- carrinho ---------- */
function salva() {
  S.ajuste = 0;
  if (restaurando) return;
  const dados = paraGuardar(S.chave, S.cesta, S.extras, S.vezes);
  memoria.gravar(CHAVE_CARRINHO, dados ? JSON.stringify(dados) : null);
}
function carregaCesta(chave) {
  if (S.cestas[chave]) return Promise.resolve(S.cestas[chave]);
  const guardadas = carregaCesta.pedidos ||= {};
  return guardadas[chave] ||= pedir("basket_by_size", { params: { size_key: chave, lightweight: 1 } }).then((dados) => {
    const cesta = lerCesta(dados, S.produtos);
    cesta.titulo = nomeCesta(chave);
    cesta.aceitas = cesta.posicoes;
    S.cestas[chave] = cesta;
    S.contas[chave] = unidades(cesta);
    (S.precos ||= {})[chave] = cesta.preco;
    pintaCartao(chave);
    return cesta;
  }).finally(() => { delete guardadas[chave]; });
}
function abreCesta(chave) {
  if (S.chaveVendo === chave && (S.vendo || S.carregandoCesta)) return;
  Object.assign(S, { chaveVendo: chave, vendo: S.chave === chave && S.cesta || S.cestas[chave] || null, falhouCesta: false });
  if (S.vendo) return;
  S.carregandoCesta = true;
  carregaCesta(chave).then((cesta) => { if (S.chaveVendo === chave) S.vendo = cesta; }, () => { if (S.chaveVendo === chave) S.falhouCesta = true; })
    .finally(() => { S.carregandoCesta = false; if (naTela("cesta") && S.chaveVendo === chave) pinta(); });
}
const cota = (cesta, posicoes) => pedir("basket_mold_quote", { leitura: true, corpo: { basket_id: cesta.id, composition_number: cesta.composicao, lightweight: true, items: posicoesParaServidor(posicoes), ...(cesta.codigo ? { share_code: cesta.codigo, share_editing: Boolean(S.edicao) } : {}) } });

/* ---------- cesta compartilhada por código ---------- */
const doCodigo = (e) => codigoDoErro(e).startsWith("shared_basket_");
async function buscaCodigo(codigo) {
  const dados = await pedir("shared_basket", { params: { code: codigo, editing: S.edicao ? 1 : 0 } });
  const cesta = lerCesta(dados, S.produtos), chave = String(dados.size_key);
  Object.assign(cesta, { titulo: nomeCesta(chave), aceitas: cesta.posicoes, chave, codigo: dados.share_code, vale: dados.valid_on, trocas: dados.swaps || [], saiu: dados.removed || [] });
  return cesta;
}
async function abreCodigo(valor) {
  const codigo = codigoDaCesta(valor);
  if (S.ocupado || abreCodigo.ultimo === valor) return;
  abreCodigo.ultimo = valor;
  S.form.codigo = String(valor).toUpperCase().slice(0, 6);
  let aviso = "O código tem 2 letras e 2 números, como AB27. Confira na imagem.";
  if (codigo) {
    S.ocupado = true;
    try {
      const cesta = await buscaCodigo(codigo);
      S.ocupado = false; S.form.codigo = ""; abreCodigo.ultimo = "";
      Object.assign(S, { chaveVendo: cesta.chave, vendo: cesta, falhouCesta: false, mudando: false, repetindo: false, voltar: false });
      window.DonaTrack?.event("page_view", { section: "cesta-compartilhada" });
      if (naTela("codigo")) { ir("cesta/" + cesta.chave, true); history.replaceState({ ...history.state, codigo }, ""); }
      return;
    } catch (e) {
      S.ocupado = false;
      const vencida = e.dados?.valid_on;
      aviso = codigoDoErro(e) === "shared_basket_expired" ? `O prazo desta cesta terminou${vencida ? " em " + vencida.split("-").reverse().join("/") : ""}. Escolha uma cesta na página inicial para ver o preço de hoje.`
        : codigoDoErro(e) === "shared_basket_not_found" ? "Não achamos este código. Confira as letras e os números na imagem."
        : codigoDoErro(e) === "rate_limited" ? LIMITE : codigoDoErro(e) ? "Esta cesta não está disponível agora. Toque em Ajuda para falar com a loja." : "Não deu para procurar agora. Confira a internet e tente de novo.";
    }
  }
  if (naTela("codigo")) falha(aviso, "codigo");
}
// O prazo terminou com a cesta já no pedido: ficam os mesmos produtos, com o preço de hoje.
async function semCodigo() {
  const { codigo } = S.cesta, vista = S.vendo === S.cesta;
  zera(S.cestas[S.chave]);
  await monta({ tamanho: S.chave, itens: S.cesta.posicoes.map(({ pos, tem }) => ({ pos, tem })), extras: S.extras, vezes: S.vezes, codigo: "" });
  if (vista) S.vendo = S.cesta;
  salva();
  return `O prazo do código ${codigo} terminou. O valor agora é o de hoje: ${reais(total(S))}. Confira e toque de novo.`;
}
function preparaPartilha() {
  const cesta = S.vendo, produtos = cesta.posicoes.flatMap((p) => p.tem).map((o) => ({ q: o.q, nome: S.produtos.get(o.id)?.nome || "Produto", foto: S.produtos.get(o.id)?.foto || "" }));
  if (S.partilha?.url) URL.revokeObjectURL(S.partilha.url);
  const p = S.partilha = { titulo: cesta.titulo };
  (async () => {
    const r = await pedir("share_basket", { leitura: true, corpo: { basket_id: cesta.id, composition_number: cesta.composicao, items: posicoesParaServidor(cesta.posicoes), ...(cesta.codigo ? { share_code: cesta.codigo } : {}) } });
    Object.assign(p, { codigo: r.code, vale: r.valid_on, centavos: r.total_cents, lembra: r.remind_on || "" });
    p.arquivo = await fazImagem({ ...p, produtos });
    p.url = URL.createObjectURL(p.arquivo);
    try { p.direto = matchMedia("(pointer: coarse)").matches && Boolean(navigator.canShare?.({ files: [p.arquivo] })); } catch (_) { p.direto = false; }
  })().catch(() => { p.falhou = true; }).finally(() => { if (S.partilha === p && naTela("compartilhar")) pinta(); });
}
async function manda() {
  const p = S.partilha, texto = mensagem(p.titulo, p.centavos, p.codigo, p.vale);
  window.DonaTrack?.event("page_view", { section: "compartilhou-cesta" });
  const mandou = () => { p.mandou = true; if (S.partilha === p && naTela("compartilhar")) { pinta(); scrollTo(0, 0); } };
  if (p.direto) {
    try { await navigator.share({ files: [p.arquivo], text: texto }); return mandou(); }
    catch (e) { if (e?.name === "AbortError") return; p.direto = false; pinta(); }
  }
  const link = "https://wa.me/?text=" + encodeURIComponent(texto);
  if (!window.open(link, "_blank")) location.href = link; else mandou();
}
async function lembrar() {
  const p = S.partilha, fone = telefone(S.form.lembrar);
  if (p.lembrando) return;
  if (!fone) return falha("Falta o número. Escreva o seu WhatsApp com DDD.", "lembrar");
  S.erro = null; p.lembrando = true; pinta();
  let aviso = "";
  try { p.lembrado = (await pedir("shared_basket_remind", { leitura: true, corpo: { code: p.codigo, phone: fone } })).send_on; }
  catch (e) { aviso = codigoDoErro(e) === "rate_limited" ? LIMITE : codigoDoErro(e) === "invalid_phone" ? "Confira o número. Escreva o DDD e o WhatsApp." : "Não deu para marcar o lembrete agora. Confira a internet e tente de novo."; }
  p.lembrando = false;
  if (S.partilha !== p || !naTela("compartilhar")) return;
  if (aviso) falha(aviso, "lembrar"); else pinta();
}

// Toque numa troca: o valor muda na hora e o servidor confere logo em seguida. Se ele não aceitar, a cesta volta como estava.
function mexe(posicoes) {
  const cesta = S.vendo;
  cesta.posicoes = posicoes;
  cesta.total = estimativa(cesta, S.produtos);
  cesta.vez = (cesta.vez || 0) + 1;
  if (!S.chave) { S.chave = S.chaveVendo; S.cesta = cesta; }
  salva();
  S.erro = null;
  pinta();
  clearTimeout(cesta.relogio);
  cesta.pendente = true;
  cesta.relogio = setTimeout(() => confere(cesta), 450);
}
async function confere(cesta) {
  clearTimeout(cesta.relogio);
  const vez = cesta.vez, posicoes = cesta.posicoes;
  try {
    const dados = await cota(cesta, posicoes);
    if (vez !== cesta.vez) return;
    lerCesta(dados, S.produtos);
    cesta.total = Number(dados.total_cents);
    cesta.aceitas = posicoes;
    cesta.pendente = false;
  } catch (e) {
    if (vez !== cesta.vez) return;
    if (doCodigo(e) && cesta === S.cesta) S.erro = { texto: await semCodigo() };
    else if (codigoDoErro(e)) {
      cesta.posicoes = cesta.aceitas;
      cesta.total = estimativa(cesta, S.produtos);
      cesta.pendente = false;
      S.erro = { texto: "Essa mudança não está disponível agora. Deixamos como estava." };
      salva();
    } // sem internet: fica o valor calculado aqui e o servidor confere de novo antes de enviar o pedido
  }
  if (naTela("cesta", "produto", "conferir")) pinta();
}

// A cesta que está na tela passa a ser a do pedido. Cesta nova sempre começa com 1.
function poe() {
  if (S.cesta !== S.vendo) S.vezes = 1;
  Object.assign(S, { chave: S.chaveVendo, cesta: S.vendo, mudando: false });
  salva();
}
function mudaVezes(passo) {
  S.vezes = Math.max(1, Math.min(MAXIMO_DE_CESTAS, S.vezes + passo));
  S.erro = null;
  salva(); pinta();
  (document.querySelector(`[data-a="${passo < 0 ? "menoscesta" : "maiscesta"}"]:not(:disabled)`) || document.querySelector(".quantas button:not(:disabled)"))?.focus({ preventScroll: true });
}
function mudaExtra(id, passo) {
  const produto = S.extras.get(id) || S.produtos.get(id);
  if (!produto) return;
  const q = Math.max(0, Math.min(MAXIMO_POR_PRODUTO, produto.estoque, (S.extras.get(id)?.q || 0) + passo));
  if (q) S.extras.set(id, { ...produto, q }); else S.extras.delete(id);
  S.erro = null;
  salva();
  const foco = document.activeElement?.closest?.("[data-product-row]")?.dataset.productRow === id;
  document.querySelectorAll(`[data-product-row="${CSS.escape(id)}"] .ac`).forEach((e) => { e.innerHTML = acaoExtra(S, produto); });
  if (foco) document.querySelector(`[data-product-row="${CSS.escape(id)}"] [data-a="${passo < 0 && q ? "menos1" : "mais1"}"]:not(:disabled)`)?.focus({ preventScroll: true });
  const pe = TELAS[rota()[0]](S)[1];
  $("pe").innerHTML = pe ? `<div>${pe}</div>` : "";
  pintaFicha();
}

// Produtos avulsos guardados há dias: confere preço e estoque de cada um antes de mostrar o total.
async function atualizaExtras() {
  const sumiram = [];
  await Promise.all([...S.extras.values()].map(async (extra) => {
    try {
      const novo = produtoDe((await pedir("product", { params: { product_id: extra.id } })).product);
      S.produtos.set(novo.id, novo);
      const q = Math.min(S.extras.get(extra.id)?.q || 0, novo.estoque);
      if (q) S.extras.set(extra.id, { ...novo, q }); else if (S.extras.delete(extra.id)) sumiram.push(extra.nome);
    } catch (e) {
      if (codigoDoErro(e) === "product_not_found" && S.extras.delete(extra.id)) sumiram.push(extra.nome);
    }
  }));
  return sumiram;
}

async function monta(guardado) {
  S.extras = new Map(guardado.extras);
  guardado.extras.forEach((e, id) => { if (!S.produtos.has(id)) S.produtos.set(id, e); });
  const avisos = [];
  if (guardado.tamanho) {
    let cesta = null;
    if (guardado.codigo) {
      try { cesta = await buscaCodigo(guardado.codigo); } catch (e) {
        if (!doCodigo(e)) throw e;
        avisos.push(`O prazo do código ${guardado.codigo} terminou. O valor agora é o de hoje.`);
      }
    }
    cesta ||= await carregaCesta(guardado.tamanho);
    // Produto que acabou já foi trocado pelo servidor: a posição dele fica como veio agora.
    const acabou = new Set([...(cesta.trocas || []), ...(cesta.saiu || [])].map((t) => t.from_id));
    const diferentes = diferentesDoGuardado(cesta, guardado.itens).filter((i) => !i.tem.some((o) => acabou.has(o.id)));
    if (diferentes.length) {
      const novas = cesta.posicoes.map((p) => { const d = diferentes.find((i) => i.pos === p.pos); return d ? { ...p, tem: d.tem } : p; });
      try {
        const dados = await cota(cesta, novas);
        lerCesta(dados, S.produtos);
        Object.assign(cesta, { posicoes: novas, aceitas: novas, total: Number(dados.total_cents) });
      } catch (e) {
        if (!codigoDoErro(e)) throw e;
        avisos.push("Uma troca que você tinha feito não está mais disponível. Confira a lista.");
      }
    }
    Object.assign(S, { chave: guardado.tamanho, cesta, vezes: guardado.vezes });
  }
  const sumiram = await atualizaExtras();
  if (sumiram.length) avisos.push("Acabou e saiu do pedido: " + sumiram.join(", ") + ".");
  return avisos.join(" ");
}
function zera(c) {
  if (!c) return;
  clearTimeout(c.relogio);
  Object.assign(c, { vez: (c.vez || 0) + 1, posicoes: c.posicoes.map((p) => ({ ...p, tem: p.vem })), total: c.preco, pendente: false });
  c.aceitas = c.posicoes;
}
function limpaCarrinho() {
  Object.values(S.cestas).forEach(zera);
  if (S.vendo?.codigo) Object.assign(S, { vendo: null, chaveVendo: "" });
  S.extras.clear();
  Object.assign(S, { chave: "", cesta: null, vezes: 1, repetindo: false, mudando: false, voltar: false, conflitos: [], falhas: 0, jaTem: [] });
  salva();
}

/* ---------- vitrine, busca e tipos ---------- */
// Quem já está escrevendo na busca não perde o teclado: só a parte de baixo da tela é refeita.
function pintaProdutos() {
  if (document.activeElement?.id !== "busca") return pinta();
  const nova = document.createElement("div");
  nova.innerHTML = TELAS.produtos(S)[0];
  $("resto").replaceWith(nova.querySelector("#resto"));
}
function carregaVitrine() {
  if (S.vitrine || carregaVitrine.indo) return;
  carregaVitrine.indo = true;
  S.falhouVitrine = false;
  pedir("extra_shelves").then((dados) => {
    Object.values(dados.products || {}).forEach((p) => S.produtos.set(String(p.id), produtoDe(p)));
    const existe = (id) => S.produtos.has(String(id));
    S.vitrine = {
      ofertas: (dados.offers || []).filter(existe), destaques: (dados.featured || []).filter(existe),
      andares: (dados.floors || []).map((a) => ({ chave: String(a.key), titulo: String(a.title), secoes: a.shelves.map((s) => ({ titulo: String(s.title), ids: s.product_ids.filter(existe) })).filter((s) => s.ids.length) })).filter((a) => a.secoes.length)
    };
  }).catch(() => { S.falhouVitrine = true; }).finally(() => {
    carregaVitrine.indo = false;
    if (naTela("tipo")) { S.tipo = null; ver(); } else if (naTela("produtos")) pintaProdutos();
  });
}
function carregaCategorias() {
  if (S.categorias || carregaCategorias.indo) return;
  carregaCategorias.indo = true;
  pedir("builder_categories").then((d) => { S.categorias = (d.categories || []).map((c) => ({ chave: String(c.category_key), titulo: String(c.label) })); })
    .catch(() => {}).finally(() => { carregaCategorias.indo = false; if (naTela("produtos")) pintaProdutos(); if (naTela("tipo") && S.tipo && !S.tipo.titulo) { S.tipo = null; ver(); } });
}
function abreTipo(id) {
  if (S.tipo?.id === id) return;
  const [grupo, chave] = id.split(":");
  const t = S.tipo = { id, titulo: "", secoes: [], secao: 0, lista: [], proxima: null, carregando: false, falhou: false };
  if (id === "ofertas") {
    t.titulo = "Ofertas de hoje";
    if (S.vitrine) t.secoes = [{ titulo: "", ids: S.vitrine.ofertas }];
  } else if (id === "mais-vendidos") {
    t.titulo = "Mais vendidos";
    t.secoes = [{ titulo: "", params: { category: "mais-vendidos" } }];
  } else if (grupo === "categoria") {
    t.titulo = S.categorias?.find((c) => c.chave === chave)?.titulo || "";
    if (!S.categorias) carregaCategorias();
    t.secoes = [{ titulo: "Tudo", params: { category: chave } }];
    pedir("subcategories", { params: { category: chave } }).then((d) => {
      if (S.tipo !== t) return;
      t.secoes = t.secoes.concat((d.subcategories || []).filter((s) => s.count > 1).slice(0, 16).map((s) => ({ titulo: String(s.name), params: { category: chave, subcategory: s.name } })));
      if (naTela("tipo")) pinta();
    }).catch(() => {});
  } else {
    const andar = S.vitrine?.andares.find((a) => a.chave === chave);
    if (andar) Object.assign(t, { titulo: andar.titulo, secoes: andar.secoes });
  }
  if (t.secoes.length) maisDoTipo(); else if (S.falhouVitrine) t.falhou = true; else if (S.vitrine) t.titulo ||= "Produtos"; else t.carregando = true;
}
// A faixa de partes rola para o lado: a escolhida fica sempre à vista.
function mostraParte() {
  const b = document.querySelector('.chips [aria-pressed="true"]');
  if (b) b.parentElement.scrollLeft = b.offsetLeft - (b.parentElement.clientWidth - b.offsetWidth) / 2;
  return b;
}
function maisDoTipo() {
  const t = S.tipo, s = t.secoes[t.secao], inicio = t.lista.length;
  if (!s) { S.tipo = null; S.falhouVitrine = false; return ver(); }
  if (s.ids) {
    t.lista = s.ids.slice(0, inicio + 24).map((id) => S.produtos.get(id));
    t.proxima = t.lista.length < s.ids.length ? t.lista.length : null;
    return;
  }
  Object.assign(t, { carregando: true, falhou: false });
  pedir("products", { params: { ...s.params, limit: 24, offset: t.proxima || 0 } }).then((d) => {
    if (S.tipo !== t || t.secoes[t.secao] !== s) return;
    const novos = (d.products || []).map(produtoDe);
    novos.forEach((p) => S.produtos.set(p.id, p));
    Object.assign(t, { lista: t.lista.concat(novos), proxima: d.next_offset ?? null, carregando: false });
    if (naTela("tipo")) pinta();
  }).catch(() => { if (S.tipo === t && t.secoes[t.secao] === s) { Object.assign(t, { carregando: false, falhou: true }); if (naTela("tipo")) pinta(); } });
}

const sem = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
// Do jeito que a pessoa fala: se a busca não achar, tenta o nome que está no cadastro.
const APELIDOS = { bolacha: "biscoito", candida: "agua sanitaria", cloro: "agua sanitaria", bombril: "palha de aco", pasta: "creme dental", nescau: "achocolatado", toddy: "achocolatado", maizena: "amido", miojo: "macarrao instantaneo", fralda: "fralda", rodinho: "rodo", sabao: "sabao" };
export function termos(frase) {
  return sem(frase).split(" ").filter((p) => p.length > 1 && !["de", "da", "do", "em", "para", "com", "um", "uma"].includes(p)).map((p) => p.length > 3 && p.endsWith("s") ? p.slice(0, -1) : p);
}
let relogioBusca = 0;
function procura() {
  clearTimeout(relogioBusca);
  const frase = S.busca.trim();
  S.achados = null;
  $("res").innerHTML = resultadoBusca(S);
  $("resto").hidden = frase.length > 1;
  $("limpa").hidden = !S.busca;
  if (frase.length < 2) return;
  relogioBusca = setTimeout(async () => {
    const palavras = termos(frase), busca = (lista) => pedir("products", { params: { q: lista.join(" "), limit: 24 } });
    let achados;
    try {
      let dados = palavras.length ? await busca(palavras) : { products: [] };
      const outras = palavras.map((p) => APELIDOS[p] || p);
      if (!dados.products.length && outras.join() !== palavras.join()) dados = await busca(outras.flatMap(termos));
      const lista = dados.products.map(produtoDe);
      lista.forEach((p) => S.produtos.set(p.id, p));
      // Quem procura "sal" quer sal, não salgadinho: palavra inteira vem primeiro.
      const nota = (p) => { const n = " " + sem(p.nome) + " "; return palavras.reduce((s, t) => s + (n.includes(" " + t + " ") || n.includes(" " + t + "s ") ? 0 : n.includes(" " + t) ? 1 : 2), 0); };
      achados = { lista: lista.map((p, k) => [nota(p), k, p]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]), mais: dados.next_offset != null };
    } catch (_) { achados = { lista: [], falhou: true }; }
    if (S.busca.trim() !== frase) return;
    S.achados = achados;
    if ($("res")) $("res").innerHTML = resultadoBusca(S);
  }, 350);
}

/* ---------- trocas de um produto da cesta ---------- */
function carregaOpcoes(mais) {
  const cesta = S.vendo, { pos } = S.item, p = cesta.posicoes.find((x) => x.pos === pos);
  const o = S.opcoes.get(pos) || { lista: [...new Set([...p.vem, ...p.tem].map((x) => x.id))], proxima: 0, carregando: false, falhou: false };
  if (S.opcoes.has(pos) && !mais && !o.falhou || o.carregando) return;
  S.opcoes.set(pos, o);
  Object.assign(o, { carregando: true, falhou: false });
  const ids = p.tem.map((x) => x.id), quantidade = p.tem.reduce((s, x) => s + x.q, 0);
  const vem = o.proxima === 0
    ? pedir("basket_mold_options_batch", { leitura: true, corpo: { basket_id: cesta.id, composition_number: cesta.composicao, positions: [{ position_id: pos, selected_product_id: ids[0] || p.modelo, selected_product_ids: ids, quantity: quantidade }] } }).then((d) => { const l = d.positions[0]; return { linhas: l.alternatives, total: Number(l.alternative_count || 0) }; })
    : pedir("basket_mold_options", { params: { basket_id: cesta.id, composition_number: cesta.composicao, position_id: pos, selected_product_id: ids[0] || p.modelo, selected_product_ids: ids.join(","), quantity: quantidade, offset: o.proxima } }).then((d) => ({ linhas: d.alternatives, total: Number(d.alternative_count ?? o.total), proxima: d.next_offset }));
  vem.then(({ linhas = [], total: quantas, proxima: seguinte }) => {
    linhas.filter((l) => l.is_active !== false).forEach((l) => { const x = produtoDe(l); S.produtos.set(x.id, x); if (!o.lista.includes(x.id)) o.lista.push(x.id); });
    const fim = seguinte === undefined ? o.proxima + linhas.length : seguinte;
    Object.assign(o, { total: quantas, proxima: linhas.length && fim != null && fim < quantas ? fim : null });
  }).catch(() => { o.falhou = true; }).finally(() => { o.carregando = false; if (naTela("produto") && S.item?.pos === pos) pinta(); });
}
function mudaItem(quantidade, id = S.item.id, noLugarDe) {
  const p = S.vendo.posicoes.find((x) => x.pos === S.item.pos), soma = p.tem.reduce((s, x) => s + x.q, 0), antes = p.tem.find((x) => x.id === id)?.q || 0;
  if (quantidade > antes && soma - antes + quantidade > 30 && !noLugarDe) return;
  mexe(mudar(S.vendo.posicoes, S.item.pos, id, quantidade, noLugarDe));
}
const qItem = (id = S.item.id) => S.vendo.posicoes.find((p) => p.pos === S.item.pos).tem.find((o) => o.id === id)?.q || 0;

/* ---------- cadastro, endereço e datas ---------- */
const LIMITE = "Muitas tentativas seguidas. Espere alguns minutos e tente de novo.";
const ERROS_CADASTRO = {
  document_required: ["Falta o CPF ou CNPJ.", "cpf"], invalid_document: ["Este CPF ou CNPJ não existe. Confira os números.", "cpf"],
  document_already_in_use: ["Este CPF ou CNPJ já está em outro cadastro. Confira o seu WhatsApp ou toque em Ajuda."],
  document_mismatch: ["O CPF ou CNPJ não confere com este WhatsApp. Confira os números."],
  document_missing: ["Este CPF ou CNPJ não existe. Confira os números."],
  identity_mismatch: ["O nome é diferente do que está no cadastro. Confira o nome ou o WhatsApp."],
  existing_customer_requires_verification: ["Este WhatsApp já tem cadastro. Volte e escreva o número de novo."],
  customer_not_found: ["Não achamos o cadastro com esses números. Confira."],
  ambiguous_phone: ["Mais de um cadastro usa este número. Volte e escreva com o DDD."],
  invalid_phone: ["O número do WhatsApp não está certo. Volte e escreva com o DDD."],
  rate_limited: [LIMITE], unsupported_city: ["Entregamos só em Cuiabá e Várzea Grande.", "cidade"],
  address_already_exists: ["Este endereço já está no seu cadastro. Volte e escolha ele na lista."],
  registration_incomplete: ["Não conseguimos confirmar o endereço. Confira o que você escreveu."]
};
const falhaCadastro = (e) => falha(...(ERROS_CADASTRO[codigoDoErro(e) || e.message] || ["Não deu para salvar agora. O que você escreveu continua aqui. Tente de novo."]));
const enderecoBom = (a) => a && a.id && a.street && a.number && (a.neighborhood || a.district) && a.city;
function recebeCliente(cliente, idEndereco) {
  const lista = (cliente.addresses || []).filter(enderecoBom);
  S.cli = { ...cliente, addresses: lista };
  S.endereco = idEndereco ? lista.find((a) => String(a.id) === String(idEndereco)) || null : null;
  S.outro = !lista.length;
}
async function ocupa(fazer, erro) {
  if (S.ocupado) return;
  S.ocupado = true; S.erro = null; pinta();
  let falhou = null;
  try { await fazer(); } catch (e) { falhou = e; }
  S.ocupado = false;
  if (falhou) erro(falhou); else segue();
}
async function usaCodigoDoLink() {
  const url = new URL(location.href), codigo = url.searchParams.get("catalog_code");
  if (!codigo || usaCodigoDoLink.feito || S.form.tel) return;
  usaCodigoDoLink.feito = true;
  try {
    const { phone_e164: numero } = await pedir("resolve_identity_code", { params: { code: codigo } });
    url.searchParams.delete("catalog_code");
    history.replaceState(history.state, "", url.pathname + url.search + location.hash);
    if (!telefone(numero) || S.form.tel) return;
    S.form.tel = digitos(numero).replace(/^55(?=\d{10,11}$)/, "");
    if (naTela("telefone")) A.fimtelefone();
  } catch (_) { /* código vencido: a pessoa escreve o número */ }
}
function carregaDias() {
  if (carregaDias.indo || S.dias && Date.now() - carregaDias.em < 5 * 60 * 1000) return carregaDias.indo;
  S.falhouDias = false;
  return carregaDias.indo = pedir("delivery_options").then((d) => {
    carregaDias.em = Date.now();
    S.dias = (d.options || []).map((o) => String(o.date || "")).filter((o) => /^\d{4}-\d{2}-\d{2}$/.test(o)).slice(0, 10);
    if (S.dia && !S.dias.includes(S.dia)) { S.dia = ""; if (naTela("conferir")) { ir("dia"); falha("O dia que você tinha escolhido não está mais disponível. Escolha outro."); } }
  }).catch(() => { S.falhouDias = !S.dias; }).finally(() => { carregaDias.indo = null; if (naTela("dia")) pinta(); });
}
let vezCep = 0;
async function procuraCep() {
  const cep = digitos(S.form.cep), vez = ++vezCep;
  if (cep.length !== 8) return;
  const corta = new AbortController(), relogio = setTimeout(() => corta.abort(), 4000);
  try {
    const d = await (await fetch("https://viacep.com.br/ws/" + cep + "/json/", { signal: corta.signal })).json();
    if (vez !== vezCep || !naTela("endereco")) return;
    const cidade = d.erro ? "" : ["Cuiabá", "Várzea Grande"].find((c) => sem(c) === sem(d.localidade)) || "";
    if (d.erro) S.dicaCep = "Não achamos este CEP. Escreva o endereço abaixo.";
    else if (!cidade || d.uf !== "MT") S.dicaCep = "Este CEP é de outra cidade. Entregamos só em Cuiabá e Várzea Grande.";
    else {
      S.form.cidade = cidade;
      if (!S.form.rua?.trim() && d.logradouro) S.form.rua = String(d.logradouro).slice(0, 180);
      if (!S.form.bairro?.trim() && d.bairro) S.form.bairro = String(d.bairro).slice(0, 120);
      S.dicaCep = "Pronto. Confira a rua e escreva o número da casa.";
    }
    const foco = document.activeElement?.id;
    pinta();
    if (cidade && !S.form.num) $("num").focus(); else if (foco) $(foco)?.focus({ preventScroll: true });
  } catch (_) { /* sem internet ou serviço fora do ar: a pessoa escreve à mão */ } finally { clearTimeout(relogio); }
}

/* ---------- envio ---------- */
const LOJA = " Toque em “Mandar o pedido pelo WhatsApp” para falar com a loja.";
const ERROS_PEDIDO = {
  separation_started: "Este pedido já está sendo separado e não pode mais mudar." + LOJA, order_status_closed: "Este pedido não pode mais mudar." + LOJA,
  order_already_confirmed: "Este pedido já foi confirmado e não pode mais mudar." + LOJA, bling_sync_started: "Este pedido já foi encaminhado e não pode mais mudar." + LOJA,
  order_edit_version_changed: "Este pedido foi mudado em outro aparelho. Abra o link do pedido de novo.", edit_phone_mismatch: "Use o mesmo WhatsApp do pedido para salvar.",
  edit_not_found: "Não achamos o pedido para mudar. Abra o link do pedido de novo.", rate_limited: LIMITE,
  too_many_items: "O pedido tem mais de 80 produtos diferentes. Tire alguns ou toque em Ajuda.", invalid_quantity: "O limite é 30 de cada produto. Confira os produtos a mais.",
  minimum_order: "O pedido mínimo é R$ 75,00. Coloque mais algum produto.", invalid_payment: "Escolha de novo a forma de pagamento.",
  delivery_details_required: "Falta uma parte do endereço. Toque em Mudar no endereço.", customer_name_required: "Falta o nome no seu cadastro. Toque em Ajuda.",
  delivery_address_invalid: "Escolha de novo o endereço da entrega.", delivery_address_required: "Escolha de novo o endereço da entrega.",
  invalid_whatsapp_phone: "O número do WhatsApp não está certo. Toque em Mudar.", invalid_item_id: "Um produto não está mais disponível. Confira o pedido.",
  basket_unavailable: "Esta cesta não está mais disponível. Escolha outra.", basket_mold_unavailable: "Esta cesta não está mais disponível. Escolha outra."
};
const ESTOQUE = ["checkout_stock_changed", "product_unavailable", "insufficient_stock", "stock_conflict", "all_items_unavailable", "basket_mold_composition_invalid", "basket_mold_component_invalid", "basket_mold_option_invalid"];

function mensagemLoja() {
  if (S.feito && naTela("pronto")) return "Olá! Quero falar sobre o meu pedido" + (S.feito.codigo ? " " + S.feito.codigo : "") + ".";
  if (!S.cesta && !S.extras.size) return "Olá! Estou no site e quero ajuda para fazer um pedido.";
  const linhas = ["Olá! Estou no site e quero ajuda com este pedido:", ""];
  const limpa = (html) => html.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  if (S.cesta) linhas.push("*" + (S.vezes > 1 ? S.vezes + " cestas iguais: " : "") + S.cesta.titulo + "*" + (S.cesta.codigo ? " (código " + S.cesta.codigo + ")" : ""), ...mudancas(S.cesta.posicoes).map((m) => "• " + limpa(fraseMudanca(S, m))));
  S.extras.forEach((e) => linhas.push("+ " + e.q + " " + e.nome));
  linhas.push("", "Total: " + reais(total(S)).replace("\u00a0", " "));
  if (S.dia) linhas.push("Entrega: " + nomeDoDia(S.dia).join(", "));
  if (S.pag) linhas.push("Pagamento: " + nomePagamento(S.pag));
  const quem = [S.cli?.display_name || S.form.nome, S.fone.replace("+55", "")].filter(Boolean).join(", ");
  if (quem) linhas.push("Cliente: " + quem);
  if (S.endereco) linhas.push("Endereço: " + enderecoTexto(S.endereco));
  return linhas.join("\n").slice(0, 1800);
}

async function envia() {
  if (S.enviando || falta(S)) return;
  Object.assign(S, { enviando: true, erro: null, conflitos: [] });
  pinta();
  const mostra = (texto) => { S.enviando = false; falha(texto); };
  if (S.cesta?.pendente) {
    const antes = total(S);
    await confere(S.cesta);
    if (S.erro) return mostra(S.erro.texto);
    if (total(S) !== antes) return mostra("O total mudou para " + reais(total(S)) + ". Confira e toque de novo.");
  }
  const esperado = total(S), itens = itensDoPedido(S.cesta, S.extras, S.vezes), a = S.endereco;
  try {
    const r = await pedir("submit_order", { corpo: {
      whatsapp_phone: S.cli.phone || S.fone, delivery_date: S.dia, payment_method: S.pag, expected_total_cents: esperado, visitor_id: visitante(),
      ...(S.edicao ? { edit_token: S.edicao.token, edit_version: S.edicao.version } : {}),
      customer_details: {
        name: S.cli.masked === true ? "" : S.cli.display_name || "", address_id: a.id,
        address: { id: a.id, label: a.label || "", street: a.street || "", number: a.number || "", district: a.district || a.neighborhood || "", city: a.city || "", state: a.state || "", postal_code: a.postal_code || "", complement: a.complement || "", reference: a.reference || "" }
      },
      items: itens
    } });
    const pago = Number.isFinite(Number(r.total_cents ?? NaN)) ? Number(r.total_cents) : esperado, codigo = String(r.order_number || S.edicao?.orderNumber || "").slice(0, 24);
    const link = window.DonaMyOrders?.safeTrackingUrl(r.order_public_url) || "";
    if (link) window.DonaMyOrders.save({ code: codigo, url: link, totalCents: pago });
    S.feito = { cestas: S.cesta && S.vezes > 1 ? S.vezes + " cestas iguais: " + S.cesta.titulo : "", codigo, link, total: pago, dia: nomeDoDia(S.dia).join(", "), pag: nomePagamento(S.pag), editado: Boolean(S.edicao) };
    memoria.gravar(CHAVE_ULTIMO, JSON.stringify(paraGuardar(S.chave, S.cesta, S.extras)));
    if (S.edicao) { window.DonaOrderEdit?.clear(); S.edicao = null; }
    limpaCarrinho();
    Object.assign(S, { enviando: false, ultimo: lerGuardado(memoria.ler(CHAVE_ULTIMO), Date.now(), UM_ANO), dia: "", pag: "" });
    ir("pronto", true);
  } catch (e) {
    const codigo = codigoDoErro(e), dados = e.dados || {};
    if (codigo === "checkout_price_changed" && Number.isSafeInteger(dados.actual_total_cents)) {
      await Promise.all([atualizaExtras(), S.cesta ? confere(S.cesta) : null]);
      S.ajuste = 0;
      S.ajuste = dados.actual_total_cents - total(S);
      return mostra(`O total mudou de ${reais(esperado)} para ${reais(dados.actual_total_cents)}. O pedido ainda não foi feito. Confira e toque de novo.`);
    }
    if (doCodigo(e) && S.cesta?.codigo) return mostra(await semCodigo());
    if (codigo === "delivery_date_unavailable") {
      Object.assign(S, { enviando: false, dia: "", dias: null });
      ir("dia");
      return falha("O dia que você tinha escolhido não está mais disponível. Escolha outro.");
    }
    if (ESTOQUE.includes(codigo)) {
      S.conflitos = dados.stock_conflict_items || dados.adjusted_items || [];
      if (S.cesta) await confere(S.cesta);
      S.falhas += 1;
      return mostra(S.conflitos.length ? "Um produto acabou agora há pouco. O resto do pedido continua aqui." : "Um produto do pedido mudou agora há pouco. Confira a lista e o total e toque de novo.");
    }
    S.falhas += 1;
    if (codigo.startsWith("delivery_address")) S.endereco = null;
    mostra(ERROS_PEDIDO[codigo] || "Não recebemos a confirmação e o pedido pode ter entrado. Antes de tentar de novo, fale com a loja para não repetir o pedido." + LOJA);
  }
}

/* ---------- toques ---------- */
const A = {
  inicio: () => ir("inicio"),
  tras: () => {
    const [tela] = rota();
    if (tela === "cesta" && S.mudando) { S.mudando = false; return ver(); }
    if (tela === "produto" && S.mistura) { S.mistura = false; return ver(); }
    if (tela === "endereco" && S.outro && S.cli?.addresses.length) { S.outro = false; S.erro = null; return ver(); }
    S.voltar = false;
    Number(history.state?.n || 0) > 0 ? history.back() : ir("inicio");
  },
  ajuda: () => ir("ajuda"),
  informacoes: () => ir("informacoes"),
  zap: () => { const link = linkWhatsapp(mensagemLoja()); if (!window.open(link, "_blank")) location.href = link; },

  // Cesta de um código que a pessoa só olhou não toma o lugar da cesta normal.
  abrir: (v) => { if (S.vendo?.codigo && S.vendo !== S.cesta) S.chaveVendo = ""; Object.assign(S, { mudando: false, repetindo: false, voltar: false }); ir("cesta/" + v); },
  tentar: () => { S.chaveVendo = ""; ver(); },
  // O que já foi escolhido não é perguntado de novo. Só volta quando a cesta não pode ir assim ou falta para o mínimo.
  continuar: () => {
    if (S.cesta && (!S.cesta.aVenda || !S.cesta.posicoes.some((p) => p.tem.length))) return A.abrir(S.chave);
    if (falta(S)) { S.voltar = false; return ir("produtos"); }
    segue();
  },
  esvaziar: () => { if (window.confirm("Tirar tudo do pedido e começar de novo?")) { limpaCarrinho(); ver(); } },
  procurar: () => { A.avulso(); $("busca").focus(); },
  codigo: () => ir("codigo"),
  pedidos: () => ir("pedidos"),
  avulso: () => { S.voltar = false; ir("produtos"); },
  repetir: async () => {
    if (S.ocupado) return;
    S.ocupado = true;
    const botao = document.querySelector('[data-a="repetir"]');
    if (botao) { botao.disabled = true; botao.lastChild.textContent = "Carregando…"; }
    try {
      const aviso = await monta({ ...S.ultimo, vezes: 1, codigo: "" });
      salva();
      S.repetindo = Boolean(S.cesta);
      ir(S.cesta ? "cesta/" + S.chave : "produtos");
      if (aviso) falha(aviso);
    } catch (_) { limpaCarrinho(); pinta(); } finally { S.ocupado = false; }
  },

  quero: () => {
    poe();
    // Quem veio pelo código já escolheu: vai direto para o telefone.
    if (S.voltar || S.cesta.codigo) return segue();
    ir("produtos");
  },
  mudar: () => { S.mudando = true; S.erro = null; ver(); scrollTo(0, 0); $("h")?.focus({ preventScroll: true }); },
  fimmudar: () => { S.mudando = false; if (S.voltar) return segue(); S.erro = null; ver(); scrollTo(0, 0); $("h")?.focus({ preventScroll: true }); },
  original: () => mexe(S.vendo.posicoes.map((p) => ({ ...p, tem: p.vem }))),
  outros: () => { poe(); ir("produtos"); },
  item: (v) => {
    const [pos, id] = v.split("|");
    Object.assign(S, { item: { pos, id }, mistura: S.vendo.posicoes.find((p) => p.pos === pos).tem.length > 1 });
    ir("produto");
  },
  menos: () => mudaItem(Math.max(0, qItem() - 1)), mais: () => mudaItem(qItem() + 1), tirar: () => mudaItem(0),
  trocar: (v) => { if (v === S.item.id) return; const de = S.item.id, q = qItem(de) || 1; S.item = { ...S.item, id: v }; mudaItem(q, v, de); },
  ficha: (v) => {
    const [pos, id] = v.split("|");
    if (id) Object.assign(S, { item: { pos, id }, mistura: false });
    abreFicha(v);
  },
  fechaficha: () => history.back(),
  trocaficha: () => {
    const { pos, id } = S.ficha;
    fechaFicha();
    Object.assign(S, { item: { pos, id }, mistura: S.vendo.posicoes.find((p) => p.pos === pos).tem.length > 1 });
    ir("produto", true);
  },
  menosmix: (v) => mudaItem(Math.max(0, qItem(v) - 1), v), maismix: (v) => mudaItem(qItem(v) + 1, v), misturar: () => { S.mistura = true; pinta(); },
  volta: () => {
    const p = S.vendo.posicoes.find((x) => x.pos === S.item.pos);
    S.item = { pos: p.pos, id: p.vem[0]?.id || S.item.id };
    S.mistura = p.vem.length > 1;
    mexe(S.vendo.posicoes.map((x) => x === p ? { ...x, tem: x.vem } : x));
  },
  opcoes: () => { carregaOpcoes(true); pinta(); },
  fimitem: () => history.back(),

  abrecodigo: () => { const v = String(S.form.codigo || "").trim(); if (!codigoDaCesta(v)) return falha("O código tem 2 letras e 2 números, como AB27. Confira na imagem.", "codigo"); abreCodigo.ultimo = ""; ir("codigo/" + codigoDaCesta(v)); },
  compartilhar: () => { preparaPartilha(); naTela("compartilhar") ? pinta() : ir("compartilhar"); },
  manda, lembrar,
  menoscesta: () => mudaVezes(-1), maiscesta: () => mudaVezes(1),

  mais1: (v) => mudaExtra(v, 1), menos1: (v) => mudaExtra(v, -1),
  limpa: () => { S.busca = ""; $("busca").value = ""; procura(); $("busca").focus(); },
  vermais: () => { S.verMais = true; pinta(); }, vitrine: () => { carregaVitrine(); pinta(); },
  tipo: (v) => ir(v.replace(":", "/")),
  secao: (v) => { Object.assign(S.tipo, { secao: Number(v), lista: [], proxima: null, falhou: false }); maisDoTipo(); pinta(); mostraParte()?.focus({ preventScroll: true }); },
  maistipo: () => { maisDoTipo(); if (naTela("tipo")) pinta(); },
  fimtipo: () => Number(history.state?.n || 0) > 0 ? history.back() : ir("produtos"),
  fimprodutos: () => {
    if (!S.cesta && !S.extras.size) return falha("Escolha pelo menos um produto.");
    if (falta(S)) return falha("O pedido mínimo é " + reais(MINIMO_CENTAVOS) + ". Faltam " + reais(falta(S)) + ".");
    segue();
  },

  fimtelefone: () => {
    const fone = telefone(S.form.tel);
    if (!fone) return falha("Falta o número. Escreva o seu WhatsApp com DDD.", "tel");
    if (fone === S.fone && identificado()) return segue();
    ocupa(async () => {
      const r = await pedir("customer_lookup", { params: { phone: fone } });
      if (r.ambiguous) throw Object.assign(new Error("ambiguous_phone"), { ambiguo: true });
      Object.assign(S, { fone, cli: null, novo: false, nomeOk: false, pedeDocumento: "", docOk: false, doc4: "", endereco: null, outro: false });
      const c = r.found ? r.customer : null;
      if (!c) { S.novo = true; S.outro = true; }
      else if (c.document_missing === true || c.requires_document_verification !== false) { S.pedeDocumento = c.document_missing === true ? "falta" : "confirma"; S.cli = { addresses: [] }; }
      else recebeCliente(c);
    }, (e) => falha(e.ambiguo ? "Mais de um cadastro usa este número. Escreva também o DDD." : codigoDoErro(e) === "rate_limited" ? LIMITE : "Não deu para procurar o seu cadastro agora. Confira a internet e tente de novo.", "tel"));
  },
  fimdocumento: () => {
    const doc = digitos(S.form.doc);
    if (S.pedeDocumento === "falta" ? !documentoValido(doc) : doc.length !== 4 && !documentoValido(doc)) return falha(S.pedeDocumento === "falta" ? "Este CPF ou CNPJ não existe. Confira os números." : "Escreva os 4 últimos números do CPF ou CNPJ.", "doc");
    ocupa(async () => {
      const r = await pedir("customer_address_lookup", { corpo: { phone: S.fone, ...(doc.length === 4 ? { document_last4: doc } : { document: doc }) }, leitura: true });
      if (!r.found || !r.customer) throw new Error("customer_not_found");
      S.doc4 = doc.slice(-4); S.docOk = true;
      recebeCliente(r.customer);
    }, falhaCadastro);
  },
  fimnome: () => {
    if (!/\S+\s+\S+/.test(S.form.nome || "")) return falha("Escreva o seu nome e o sobrenome.", "nome");
    if (!documentoValido(S.form.cpf)) return falha(digitos(S.form.cpf) ? "Este CPF ou CNPJ não existe. Confira os números." : "Falta o CPF ou CNPJ.", "cpf");
    S.nomeOk = true;
    segue();
  },
  enderecosim: () => { S.endereco = S.endereco || S.cli.addresses[0]; segue(); },
  casa: (v) => { S.endereco = S.cli.addresses.find((e) => String(e.id) === v); segue(); },
  outroendereco: () => { S.outro = true; ["cep", "rua", "num", "bairro", "cidade", "ref"].forEach((k) => delete S.form[k]); S.dicaCep = ""; S.erro = null; ver(); scrollTo(0, 0); $("h")?.focus({ preventScroll: true }); },
  cidade: (v) => { S.form.cidade = v; if (S.erro?.campo === "cidade") S.erro = null; const y = scrollY; pinta(); scrollTo(0, y); document.querySelector(`[data-a="cidade"][data-v="${v}"]`)?.focus({ preventScroll: true }); },
  fimendereco: () => {
    const f = S.form, vazio = [["rua", "Falta a rua."], ["num", "Falta o número da casa."], ["bairro", "Falta o bairro."], ["cidade", "Escolha a cidade."]].find(([k]) => !f[k]?.trim());
    if (vazio) return falha(vazio[1], vazio[0]);
    const endereco = { street: f.rua.trim(), number: f.num.trim(), neighborhood: f.bairro.trim(), city: f.cidade, complement: (f.ref || "").trim(), postal_code: (f.cep || "").trim(), reference: "" };
    ocupa(async () => {
      const r = S.cli
        ? await pedir("customer_address_add", { corpo: { phone: S.fone, document_last4: S.doc4, label: (endereco.street + ", " + endereco.number).slice(0, 60), ...endereco } })
        : await pedir("customer_register", { corpo: { phone: S.fone, name: f.nome.trim(), document: f.cpf.trim(), label: "Casa", ...endereco, visitor_id: visitante(), birthday_month: Number(f.mes) || null, marketing_opt_in: f.ofertas ? true : null, source: "checkout" } });
      const c = r.customer;
      if (!c || c.registration_complete !== true) throw new Error("registration_incomplete");
      recebeCliente(c, r.address_id || c.address?.id);
      if (!S.endereco) throw new Error("registration_incomplete");
    }, falhaCadastro);
  },
  dias: () => { carregaDias(); pinta(); },
  dia: (v) => { S.dia = v; segue(); }, fimdia: segue,
  pag: (v) => { S.pag = v; segue(); }, fimpagamento: segue,
  editar: (v) => {
    S.voltar = true; S.conflitos = [];
    if (v === "cesta") { Object.assign(S, { mudando: false, chaveVendo: S.chave, vendo: S.cesta }); return ir("cesta/" + S.chave); }
    if (v === "endereco") S.outro = !S.cli.addresses.length;
    ir(v);
  },
  tiraconflito: (v) => { S.extras.delete(v); S.conflitos = S.conflitos.filter((c) => String(c.id) !== v); S.erro = null; salva(); pinta(); },
  fazer: envia
};

/* ---------- começo ---------- */
function pintaCartao(chave) {
  const cartao = document.querySelector(`.cesta[data-v="${chave}"]`);
  if (!cartao) return;
  const preco = S.precos?.[chave], valor = cartao.querySelector(".big");
  valor.innerHTML = precoCesta(typeof preco === "number" ? preco : S.precos ? null : undefined);
  valor.classList.toggle("carregando", typeof preco !== "number");
  if (S.contas[chave]) cartao.querySelector("u").textContent = contaCesta(S.contas[chave]);
}
async function vitrineInicial() {
  try {
    const dados = await pedir("home_catalog_cards"), precos = {};
    (dados.baskets || []).forEach((b) => { if (Number.isSafeInteger(b.display_price_cents)) precos[b.size_key] = b.display_price_cents; });
    S.precos = { ...precos, ...Object.fromEntries(Object.entries(S.cestas).map(([k, c]) => [k, c.preco])) };
  } catch (_) { S.precos ||= {}; }
  CESTAS.forEach(([c]) => pintaCartao(c));
  await Promise.allSettled(CESTAS.map(([c]) => carregaCesta(c)));
  carregaVitrine();
}

document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-a]");
  if (!b || b.disabled) return;
  e.preventDefault();
  A[b.dataset.a]?.(b.dataset.v);
});
document.addEventListener("input", (e) => {
  const { id, value } = e.target;
  if (id === "busca") { S.busca = value; return procura(); }
  if (id === "ofertas-zap") S.form.ofertas = e.target.checked; else if (id) S.form[id] = value;
  if (S.erro?.campo === id) { S.erro = null; e.target.removeAttribute("aria-invalid"); document.querySelector(".erro")?.remove(); }
  if (id === "cep") procuraCep();
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.target.tagName !== "INPUT" || e.target.type === "checkbox") return;
  e.preventDefault();
  if (e.target.id === "busca") return e.target.blur();
  if (e.target.id === "codigo") return A.abrecodigo();
  if (e.target.id === "lembrar") return lembrar();
  $("pe").querySelector(".pri")?.click();
});
$("ficha").addEventListener("cancel", (e) => { e.preventDefault(); A.fechaficha(); });
// Tocar fora da tela do produto também fecha.
$("ficha").addEventListener("click", (e) => { if (e.target === $("ficha")) A.fechaficha(); });
addEventListener("popstate", () => { S.erro = null; if (S.ficha) return fechaFicha(); history.replaceState({ ...history.state, volta: true }, ""); ver(); });

function comeca() {
  history.scrollRestoration = "manual";
  document.body.classList.add("viva");
  // Botão do lembrete no WhatsApp: /site/?cesta=AB27 abre a cesta do código.
  const doLembrete = codigoDaCesta(new URL(location.href).searchParams.get("cesta") || "");
  if (doLembrete) history.replaceState(history.state, "", location.pathname + "#codigo/" + doLembrete);
  S.edicao = window.DonaOrderEdit?.read() || null;
  if (S.edicao?.phone) S.form.tel = digitos(S.edicao.phone).replace(/^55(?=\d{10,11}$)/, "");
  S.ultimo = lerGuardado(memoria.ler(CHAVE_ULTIMO), Date.now(), UM_ANO);
  const guardado = lerGuardado(memoria.ler(CHAVE_CARRINHO));
  if (guardado) {
    restaurando = monta(guardado).then((aviso) => {
      restaurando = null;
      salva();
      if (S.edicao && naTela("inicio")) ir(S.cesta ? "cesta/" + S.chave : "produtos", true); else ver();
      if (aviso) falha(aviso);
    }, () => { restaurando = null; ver(); });
  }
  ver();
  vitrineInicial();
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", comeca); else comeca();
