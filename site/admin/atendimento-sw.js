// Aviso no celular quando chega mensagem de cliente (atendimento). Roda mesmo com a tela fechada.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) { data = {}; }
  const title = String(data.title || "Atendimento Dona Antônia").slice(0, 100);
  const options = {
    body: String(data.body || "").slice(0, 200),
    tag: String(data.tag || "atendimento"),
    renotify: true,
    data: { url: typeof data.url === "string" && data.url.startsWith("/site/admin/") ? data.url : "/site/admin/atendimento.html" },
  };
  event.waitUntil((async () => {
    // Se o atendimento já está aberto e à vista, a própria página avisa (som); não repete.
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.some((client) => client.visibilityState === "visible" && client.focused)) return;
    await self.registration.showNotification(title, options);
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/site/admin/atendimento.html", self.location.origin);
  const conversation = target.searchParams.get("c") || "";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).pathname === "/site/admin/atendimento.html");
    if (existing) {
      await existing.focus();
      if (conversation) existing.postMessage({ type: "open-conversation", id: conversation });
      return;
    }
    await self.clients.openWindow(target.href);
  })());
});
