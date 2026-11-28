// Service worker minimal : rend l'appli installable (PWA / APK via PWABuilder).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
