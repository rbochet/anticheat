import { openDb } from './db.ts';
import { buildApp } from './app.ts';

const adminPassword = process.env.ADMIN_PASSWORD ?? '';
if (adminPassword.length < 10) {
  console.error('ADMIN_PASSWORD est obligatoire et doit contenir au moins 10 caractères.');
  process.exit(1);
}
const production = process.env.NODE_ENV === 'production';
const db = openDb(process.env.DATA_DIR ?? './data');
const app = await buildApp({ db, adminPassword, secureCookies: production, trustProxy: production, logger: false });

app.sweep();
const timer = setInterval(() => {
  try { app.sweep(); } catch (e) { console.error('Nettoyage impossible', e); }
}, 10_000);

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: '0.0.0.0' });
console.log(`anticheat : http://localhost:${port}/admin`);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    clearInterval(timer);
    await app.close();
    db.close();
    process.exit(0);
  });
}
