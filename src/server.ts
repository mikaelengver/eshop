import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './app.ts';
import { openDb } from './db.ts';
import { createKlarnaClient, createKlarnaProvider } from './payments/klarna.ts';
import { PaymentRegistry } from './payments/registry.ts';
import { createSwishClient, createSwishProvider } from './payments/swish.ts';
import { testPaymentProvider } from './payments/test-provider.ts';
import { isEmpty, seedDemoShop } from './seed.ts';

const env = process.env;
const production = env.NODE_ENV === 'production';
const dataDir = env.DATA_DIR ?? 'data';
mkdirSync(dataDir, { recursive: true });
const db = openDb(path.join(dataDir, 'eshop.db'));

if (isEmpty(db) && env.SEED_DEMO !== 'false') {
  seedDemoShop(db);
  console.log('Seeded the demo shop.');
}

let adminPassword = env.ADMIN_PASSWORD;
if (!adminPassword) {
  if (production) throw new Error('Set ADMIN_PASSWORD in production.');
  adminPassword = 'admin';
  console.warn('ADMIN_PASSWORD is not set; using "admin" for local development.');
}

// Payment providers are enabled by their settings. The order here is the order at checkout.
const payments = new PaymentRegistry();

if (env.SWISH_PAYEE_ALIAS && env.SWISH_CERT_PATH) {
  payments.register(
    createSwishProvider({
      payeeAlias: env.SWISH_PAYEE_ALIAS,
      callbackBaseUrl: env.SWISH_CALLBACK_BASE_URL,
      client: createSwishClient({
        environment: env.SWISH_ENV === 'production' ? 'production' : 'test',
        certificate: readFileSync(env.SWISH_CERT_PATH),
        passphrase: env.SWISH_CERT_PASSPHRASE,
        ca: env.SWISH_CA_PATH ? readFileSync(env.SWISH_CA_PATH) : undefined,
      }),
    }),
  );
  console.log(`Swish enabled (${env.SWISH_ENV === 'production' ? 'production' : 'test'}).`);
}

if (env.KLARNA_USERNAME && env.KLARNA_PASSWORD) {
  payments.register(
    createKlarnaProvider({
      client: createKlarnaClient({
        environment: env.KLARNA_ENV === 'production' ? 'production' : 'playground',
        username: env.KLARNA_USERNAME,
        password: env.KLARNA_PASSWORD,
      }),
    }),
  );
  console.log(`Klarna enabled (${env.KLARNA_ENV === 'production' ? 'production' : 'playground'}).`);
}

if (!production || env.ENABLE_TEST_PAYMENTS === 'true') payments.register(testPaymentProvider);
if (payments.list().length === 0) console.warn('No payment providers are enabled; checkout will not work.');

const app = createApp(db, {
  shopName: env.SHOP_NAME ?? 'Fjällrost',
  // Render sets RENDER_EXTERNAL_URL to the service's public https URL.
  baseUrl: env.BASE_URL ?? env.RENDER_EXTERNAL_URL,
  adminPassword,
  sessionSecret: env.SESSION_SECRET ?? randomBytes(32).toString('hex'),
  secureCookies: production,
  payments,
});

const port = Number(env.PORT ?? 3000);
app.listen(port, () => console.log(`Shop running at http://localhost:${port} (admin at /admin)`));
