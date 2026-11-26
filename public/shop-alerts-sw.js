self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('Your UniLink shop report is ready', {
    body: 'Check your email for weekly sales, stock and delivery insights.',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: 'shop-weekly-report',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL('/shop/dashboard?tab=analytics', self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const shop = windows.find(client => new URL(client.url).pathname.startsWith('/shop/'));
    if (shop) {
      const navigated = await shop.navigate(target);
      if (navigated) {
        await navigated.focus();
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
