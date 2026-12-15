import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { PaymentRegistry } from './payments/registry.ts';
import { testPaymentProvider } from './payments/test-provider.ts';
import { isEmpty, seedDemoShop } from './seed.ts';

const production = process.env.NODE_ENV === 'production';
const dataDir = process.env.DATA_DIR ?? 'data';
mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'eshop.db'));

if (isEmpty(db) && process.env.SEED_DEMO !== 'false') {
  seedDemoShop(db);
  console.log('Seeded the demo shop.');
}

let adminPassword = process.env.ADMIN_PASSWORD;
if (!adminPassword) {
  if (production) throw new Error('Set ADMIN_PASSWORD in production.');
  adminPassword = 'admin';
  console.warn('ADMIN_PASSWORD is not set; using "admin" for local development.');
}

const payments = new PaymentRegistry();
if (!production || process.env.ENABLE_TEST_PAYMENTS === 'true') payments.register(testPaymentProvider);

const app = createApp(db, {
  shopName: process.env.SHOP_NAME ?? 'Fjällrost',
  baseUrl: process.env.BASE_URL,
  adminPassword,
  sessionSecret: process.env.SESSION_SECRET ?? randomBytes(32).toString('hex'),
  secureCookies: production,
  payments,
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Shop running at http://localhost:${port} (admin at /admin)`));
