// Lembrete da cesta compartilhada: modelo da Meta e os valores de cada envio.
export const REMINDER_TEMPLATE = "lembretecesta0975v1";
export const REMINDER_URL = "https://donaantonia.com.br/site/?cesta={{1}}";
const CODE = /^[A-HJKMNPR-Z]{2}[0-9]{2}$/;
const NAMES = { economica: "Cesta Econômica", mini: "Cesta Mini", pequena: "Cesta Pequena", media: "Cesta Média", grande: "Cesta Grande" };

export function buildReminderTemplate() {
  return {
    name: REMINDER_TEMPLATE,
    language: "pt_BR",
    category: "MARKETING",
    components: [
      {
        type: "BODY",
        text: "🧺 Olá! Você pediu para a gente lembrar da {{1}} que você compartilhou.\n\nCódigo: {{2}}\nPreço: {{3}}\nVálido até: {{4}}\n\nToque no botão para fazer o seu pedido. A entrega é grátis em Cuiabá e Várzea Grande.",
        example: { body_text: [["Cesta Média", "AB27", "R$ 354,90", "31/12/2026"]] },
      },
      { type: "FOOTER", text: "Para não receber promoções, responda SAIR." },
      { type: "BUTTONS", buttons: [{ type: "URL", text: "Fazer o pedido", url: REMINDER_URL, example: ["AB27"] }] },
    ],
  };
}

export function buildReminderComponents({ code, size_key: size, price_cents: cents, valid_on: validOn }) {
  if (!CODE.test(String(code || "")) || !(Number(cents) > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(validOn || ""))) return null;
  const price = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(cents) / 100).replace("\u00a0", " ");
  const values = [NAMES[size] || "cesta", code, price, String(validOn).split("-").reverse().join("/")];
  return [
    { type: "body", parameters: values.map((text) => ({ type: "text", text })) },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
  ];
}
