// Service worker do Zerncrm: só recebe notificações push e trata o clique. Não guarda páginas nem dados.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Safari (iPhone, iPad e Mac): depois de três avisos recebidos sem mostrar notificação, a Apple apaga o cadastro
// do aparelho. Lá a notificação aparece sempre, mesmo com o CRM aberto na frente.
const MUST_ALWAYS_SHOW =
  /AppleWebKit/.test(self.navigator.userAgent) && !/Chrome|Chromium|Edg|Android/.test(self.navigator.userAgent);

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || 'Zerncrm';
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    // Mesma conversa substitui a notificação anterior em vez de empilhar.
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    data: { url: data.url || '/' },
  };
  event.waitUntil(
    (async () => {
      // Com o CRM aberto e à frente, a própria página já avisa: não duplica.
      if (!data.force && !MUST_ALWAYS_SHOW) {
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (clients.some((c) => c.visibilityState === 'visible' && c.focused)) return;
      }
      await self.registration.showNotification(title, options);
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of clients) {
        if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
          await c.focus();
          if ('navigate' in c) await c.navigate(url).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
