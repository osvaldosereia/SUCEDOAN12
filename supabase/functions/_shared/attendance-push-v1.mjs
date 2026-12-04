// Aviso no celular quando chega mensagem de cliente no WhatsApp (atendimento).
// Lógica pura: o que vira notificação, em que ordem e com que texto. O envio e o banco ficam na função.

export const PUSH_BODY_MAX = 110;
export const SWEEP_BATCH = 200;
export const SUBSCRIPTION_MAX_FAILURES = 5;

const TYPE_LABEL = {
  image: "📷 Foto",
  audio: "🎤 Áudio",
  video: "🎥 Vídeo",
  document: "📄 Documento",
  location: "📍 Localização",
  sticker: "Figurinha",
  interactive: "Resposta a um botão",
  button: "Resposta a um botão",
  reaction: "Reação",
};

const oneLine = (value) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();

export function previewText(message) {
  const type = String(message?.message_type || "").toLowerCase();
  const text = oneLine(message?.text_body);
  const label = TYPE_LABEL[type] || "";
  const joined = label && text && type !== "reaction" ? label + " " + text : (text || label || "Nova mensagem");
  return joined.length > PUSH_BODY_MAX ? joined.slice(0, PUSH_BODY_MAX - 1).trimEnd() + "…" : joined;
}

// rows: mensagens recebidas, da mais antiga para a mais nova. info: Map(conversation_id → { name, channel, humanRequired }).
// Devolve uma notificação por conversa (a última mensagem; com "(+N)" se chegaram várias) e o ponto até onde foi lido.
export function buildNotifications(rows, info) {
  const byConversation = new Map();
  let cursor = null;
  for (const row of rows || []) {
    const id = String(row?.conversation_id || "");
    if (!id) continue;
    if (!cursor || String(row.created_at) > cursor) cursor = String(row.created_at);
    const entry = byConversation.get(id) || { id, count: 0, last: null };
    entry.count += 1;
    entry.last = row;
    byConversation.set(id, entry);
  }
  const notifications = [];
  for (const entry of byConversation.values()) {
    const meta = info?.get?.(entry.id) || {};
    const name = oneLine(meta.name) || "Contato";
    const title = meta.channel ? name + " · " + oneLine(meta.channel) : name;
    const body = previewText(entry.last) + (entry.count > 1 ? " (+" + (entry.count - 1) + ")" : "");
    notifications.push({
      conversation_id: entry.id,
      title: title.slice(0, 80),
      body,
      tag: "conv-" + entry.id,
      human_required: meta.humanRequired === true,
      count: entry.count,
      at: String(entry.last.created_at || ""),
    });
  }
  notifications.sort((a, b) => a.at.localeCompare(b.at));
  return { notifications, cursor };
}

// Quem recebe o quê: assinatura "só quando precisa de atendente" ignora o resto.
export function notificationsFor(subscription, notifications) {
  return subscription?.only_human === true ? notifications.filter((n) => n.human_required) : notifications;
}

export function payloadFor(notification) {
  return JSON.stringify({
    title: notification.title,
    body: notification.body,
    tag: notification.tag,
    url: "/site/admin/atendimento.html?c=" + encodeURIComponent(notification.conversation_id),
    count: notification.count,
  });
}

// Resultado do envio a um aparelho: 404/410 = o aparelho cancelou (apagar); falhas seguidas também apagam.
export function subscriptionOutcome(statusCode, failuresSoFar = 0) {
  const status = Number(statusCode) || 0;
  if (status >= 200 && status < 300) return { keep: true, failures: 0 };
  if (status === 404 || status === 410) return { keep: false, failures: failuresSoFar + 1, reason: "gone" };
  const failures = failuresSoFar + 1;
  return { keep: failures < SUBSCRIPTION_MAX_FAILURES, failures, reason: "error" };
}

export function validSubscription(value) {
  const sub = value && typeof value === "object" ? value : {};
  const endpoint = String(sub.endpoint || "");
  const keys = sub.keys && typeof sub.keys === "object" ? sub.keys : {};
  const p256dh = String(keys.p256dh || "");
  const auth = String(keys.auth || "");
  if (!/^https:\/\/[^\s]{10,1000}$/.test(endpoint)) return null;
  if (!/^[A-Za-z0-9_-]{60,120}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,40}$/.test(auth)) return null;
  return { endpoint, p256dh, auth };
}
