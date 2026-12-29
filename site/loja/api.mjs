// Conversa com o servidor da loja (storefront-v2) e pequenos ajudantes de texto.
const config = globalThis.window?.DONA_SITE_CONFIG || {};
const RAIZ = String(config.supabaseUrl || "").replace(/\/$/, "") + "/functions/v1/" + (config.storefrontFunction || "storefront-v2");

export const WHATSAPP_LOJA = "5565998150975";
export const texto = (valor) => String(valor == null ? "" : valor).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const reais = (centavos) => "R$\u00a0" + (Number(centavos || 0) / 100).toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+,)/g, ".");
export const digitos = (valor) => String(valor || "").replace(/\D/g, "");
export const linkWhatsapp = (mensagem) => "https://wa.me/" + WHATSAPP_LOJA + "?text=" + encodeURIComponent(mensagem);

// Leituras desistem depois de um tempo. O envio do pedido nunca é cortado no meio, para não gerar pedido repetido.
export async function pedir(acao, { params, corpo, leitura } = {}) {
  const url = new URL(RAIZ);
  url.searchParams.set("action", acao);
  Object.entries(params || {}).forEach(([nome, valor]) => url.searchParams.set(nome, String(valor ?? "")));
  const opcoes = { method: corpo === undefined ? "GET" : "POST", headers: { apikey: config.publishableKey || "" } };
  if (corpo !== undefined) {
    opcoes.headers["Content-Type"] = "application/json";
    opcoes.body = JSON.stringify(corpo);
  }
  const corta = corpo === undefined || leitura === true ? new AbortController() : null;
  const relogio = corta ? setTimeout(() => corta.abort(), 22000) : 0;
  if (corta) opcoes.signal = corta.signal;
  try {
    const resposta = await fetch(url, opcoes);
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || dados.ok === false) {
      const falha = new Error(dados.error || "sem_resposta");
      falha.dados = dados;
      throw falha;
    }
    return dados;
  } finally {
    clearTimeout(relogio);
  }
}
