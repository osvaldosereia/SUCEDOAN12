// Aviso ao cliente quando ele altera o pedido pelo site (antes da separação).
// Funções puras: comparam o "antes" e o "depois" gravados em order_edit_history_v1
// e montam o texto e os componentes do modelo de WhatsApp.
const PUBLIC_TOKEN_RE = /^[a-f0-9]{16}$/i;
const CHANNELS = ["0975", "1018"];
const EXAMPLE_TOKEN = "0123456789abcdef";

export function orderEditTemplateName(channel) {
  if (!CHANNELS.includes(String(channel))) throw new Error("invalid_channel");
  return "pedidoalterado" + channel + "v1";
}

export function buildOrderEditedTemplate(channel) {
  return {
    name: orderEditTemplateName(channel),
    language: "pt_BR",
    category: "UTILITY",
    components: [
      {
        type: "BODY",
        text: "✏️ Pedido {{1}} atualizado\n\nRecebemos a sua alteração:\n{{2}}\n\n💰 Total anterior: {{3}}\nNovo total: {{4}}\n\nConfira o pedido atualizado pelo botão abaixo.",
        example: { body_text: [["AB123", "Retirado: 1x Produto de exemplo", "R$ 211,56", "R$ 199,77"]] },
      },
      {
        type: "BUTTONS",
        buttons: [{ type: "URL", text: "Conferir pedido", url: "https://donaantonia.com.br/p/?k={{1}}", example: [EXAMPLE_TOKEN] }],
      },
    ],
  };
}

const clean = (v, n = 160) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

function lines(state) {
  const map = new Map();
  for (const raw of Array.isArray(state?.items) ? state.items : []) {
    const name = clean(raw?.name, 160) || "Produto";
    const key = String(raw?.product_id || "") + "|" + name;
    const prev = map.get(key);
    map.set(key, { name, quantity: (prev?.quantity || 0) + num(raw?.quantity) });
  }
  return map;
}

// { removed:[{name,quantity}], added:[...], changed:[{name,from,to}], old_total, new_total }
export function diffOrderEdit(before, after) {
  const b = lines(before), a = lines(after);
  const removed = [], added = [], changed = [];
  for (const [key, row] of b) {
    const next = a.get(key);
    if (!next || next.quantity <= 0) removed.push({ name: row.name, quantity: row.quantity });
    else if (next.quantity !== row.quantity) changed.push({ name: row.name, from: row.quantity, to: next.quantity });
  }
  for (const [key, row] of a) if (!b.has(key) && row.quantity > 0) added.push({ name: row.name, quantity: row.quantity });
  return { removed, added, changed, old_total: num(before?.total), new_total: num(after?.total) };
}

export function hasVisibleChange(diff) {
  return diff.removed.length > 0 || diff.added.length > 0 || diff.changed.length > 0 ||
    Math.round(diff.old_total * 100) !== Math.round(diff.new_total * 100);
}

const qty = (n) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 }).format(n);

// Uma única linha (a Meta não aceita quebra de linha em variável de modelo), com limite de tamanho.
export function changesText(diff, maxLength = 700) {
  const groups = [];
  const list = (label, rows) => {
    if (!rows.length) return;
    groups.push({ label, rows });
  };
  list("Retirado", diff.removed.map((r) => `${qty(r.quantity)}x ${r.name}`));
  list("Adicionado", diff.added.map((r) => `${qty(r.quantity)}x ${r.name}`));
  list("Quantidade alterada", diff.changed.map((r) => `${r.name} (de ${qty(r.from)} para ${qty(r.to)})`));
  if (!groups.length) return "Valores do pedido atualizados.";
  const parts = [];
  let used = 0;
  for (const g of groups) {
    const head = `${g.label}: `;
    const kept = [];
    for (const row of g.rows) {
      const cost = head.length + kept.join(", ").length + row.length + 4;
      if (used + cost > maxLength) break;
      kept.push(row);
    }
    const omitted = g.rows.length - kept.length;
    if (omitted > 0) kept.push(`mais ${omitted} item(ns)`);
    const piece = head + kept.join(", ");
    parts.push(piece);
    used += piece.length + 3;
  }
  return parts.join(" • ");
}

export function buildOrderEditComponents(bodyValues, publicToken, templateComponents) {
  if (!Array.isArray(bodyValues) || bodyValues.length !== 4 || !PUBLIC_TOKEN_RE.test(String(publicToken || ""))) return null;
  const comps = Array.isArray(templateComponents) ? templateComponents : [];
  const body = comps.find((c) => String(c?.type || "").toUpperCase() === "BODY");
  const buttons = comps.find((c) => String(c?.type || "").toUpperCase() === "BUTTONS");
  if (!body || !buttons || comps.length !== 2) return null;
  const vars = [...String(body.text || "").matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])).sort((x, y) => x - y);
  if (vars.join(",") !== "1,2,3,4") return null;
  const btn = Array.isArray(buttons.buttons) ? buttons.buttons : [];
  if (btn.length !== 1 || String(btn[0]?.type || "").toUpperCase() !== "URL" || btn[0]?.url !== "https://donaantonia.com.br/p/?k={{1}}") return null;
  return [
    { type: "body", parameters: bodyValues.map((t) => ({ type: "text", text: String(t) })) },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: String(publicToken) }] },
  ];
}
