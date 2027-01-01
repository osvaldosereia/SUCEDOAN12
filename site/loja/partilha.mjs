// Imagem da cesta para mandar no WhatsApp: nome, preço com validade, produtos com foto e o código.
// JPG de propósito: WebP pode virar figurinha no WhatsApp. A altura fica perto de 1600 porque o WhatsApp encolhe imagens mais compridas.
import { reais } from "./api.mjs?v=12";

const LARGURA = 1200, TOPO = 166, RODAPE = 148, LETRA = '"Atkinson Hyperlegible", Verdana, sans-serif';
const COR = { vinho: "#7e3029", tinta: "#2b1c18", claro: "#fbf3ee", verde: "#176c3f" };

export const dataBr = (iso) => String(iso).split("-").reverse().join("/");
export const linkDoCodigo = (codigo) => "https://donaantonia.com.br/site/#codigo/" + codigo;
export const mensagem = (titulo, centavos, codigo, vale) =>
  `Olha esta cesta da Dona Antônia: *${titulo}* por *${reais(centavos).replace("\u00a0", " ")}*.\nPreço válido até ${dataBr(vale)}.\n\nPara pedir, abra ${linkDoCodigo(codigo)}\nou digite o código *${codigo}* no site donaantonia.com.br`;

// Quantas colunas e que altura para a lista caber legível.
export function medidas(quantos) {
  const colunas = quantos <= 9 ? 3 : quantos <= 16 ? 4 : quantos <= 35 ? 5 : 6, linhas = Math.max(1, Math.ceil(quantos / colunas));
  const alturaLinha = Math.max(212, Math.min(400, Math.floor((1600 - TOPO - RODAPE - 24) / linhas)));
  return { colunas, linhas, alturaLinha, altura: TOPO + RODAPE + 24 + linhas * alturaLinha };
}
// Parte o nome em até 3 linhas; se ainda sobrar, termina com reticências.
export function quebra(texto, cabe, maximo = 3) {
  const linhas = [""];
  for (const palavra of String(texto).split(/\s+/)) {
    const junto = (linhas[linhas.length - 1] + " " + palavra).trim();
    if (cabe(junto) || !linhas[linhas.length - 1]) linhas[linhas.length - 1] = junto;
    else if (linhas.length < maximo) linhas.push(palavra);
    else { linhas[maximo - 1] += "…"; break; }
  }
  return linhas;
}
const carrega = (url) => new Promise((certo) => {
  if (!url) return certo(null);
  const img = new Image(), relogio = setTimeout(() => certo(null), 12000), fim = (v) => { clearTimeout(relogio); certo(v); };
  img.crossOrigin = "anonymous";
  img.onload = () => fim(img); img.onerror = () => fim(null);
  img.src = url;
});
function encaixa(c, img, x, y, l, a) {
  const k = Math.min(l / img.naturalWidth, a / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
  c.drawImage(img, x + (l - w) / 2, y + (a - h) / 2, w, h);
}

export async function fazImagem({ titulo, centavos, vale, codigo, produtos }) {
  const m = medidas(produtos.length), tela = document.createElement("canvas"), c = tela.getContext("2d");
  const [logo, ...fotos] = await Promise.all([carrega("/img/logoantonia5.png"), ...produtos.map((p) => carrega(p.foto)),
    document.fonts?.load(`700 20px ${LETRA}`), document.fonts?.load(`400 20px ${LETRA}`)]);
  tela.width = LARGURA; tela.height = m.altura;
  const letra = (px, forte) => { c.font = `${forte ? 700 : 400} ${px}px ${LETRA}`; };
  const cor = (v) => { c.fillStyle = v; };
  cor("#fff"); c.fillRect(0, 0, LARGURA, m.altura);
  cor(COR.vinho); c.fillRect(0, 0, LARGURA, TOPO);
  cor("#fff"); c.textBaseline = "alphabetic";
  c.textAlign = "right"; letra(80, true); c.fillText(reais(centavos), LARGURA - 36, 92);
  letra(28); c.fillText("Preço válido até " + dataBr(vale), LARGURA - 36, 134);
  c.textAlign = "left"; letra(62, true); c.fillText(titulo, 36, 104, 620);

  const passo = (LARGURA - 40) / m.colunas, px = m.colunas === 3 ? 27 : m.colunas === 4 ? 24 : 20, texto = px * 3.5, fotoA = m.alturaLinha - texto - 14;
  produtos.forEach((p, i) => {
    const x = 20 + (i % m.colunas) * passo, y = TOPO + 16 + Math.floor(i / m.colunas) * m.alturaLinha;
    if (fotos[i]) encaixa(c, fotos[i], x + 14, y, passo - 28, fotoA); else { cor(COR.claro); c.fillRect(x + 40, y, passo - 80, fotoA); }
    cor(COR.verde); c.beginPath(); c.arc(x + 30, y + 24, 23, 0, 7); c.fill();
    cor("#fff"); c.textAlign = "center"; letra(p.q > 99 ? 22 : 30, true); c.fillText(String(p.q), x + 30, y + 35);
    cor(COR.tinta); letra(px);
    quebra(p.nome, (t) => c.measureText(t).width <= passo - 12).forEach((linha, k) => c.fillText(linha, x + passo / 2, y + fotoA + px * (1.1 + k * 1.12), passo - 8));
  });

  const base = m.altura - RODAPE;
  cor(COR.claro); c.fillRect(0, base, LARGURA, RODAPE); cor(COR.vinho); c.fillRect(0, base, LARGURA, 4);
  if (logo) encaixa(c, logo, 36, base + 44, 262, 60);
  c.textAlign = "left"; cor(COR.tinta); letra(29);
  c.fillText("Quer esta cesta? Digite o código em", 326, base + 66, 580); letra(31, true); c.fillText("donaantonia.com.br", 326, base + 106);
  cor("#fff"); c.fillRect(926, base + 28, 238, 94);
  c.strokeStyle = COR.vinho; c.lineWidth = 4; c.setLineDash([12, 8]); c.strokeRect(926, base + 28, 238, 94);
  cor(COR.vinho); c.textAlign = "center"; letra(68, true); c.fillText(codigo, 1045, base + 99);
  const blob = await new Promise((certo) => tela.toBlob(certo, "image/jpeg", 0.82));
  if (!blob) throw new Error("imagem");
  return new File([blob], `dona-antonia-${codigo}.jpg`, { type: "image/jpeg" });
}
