import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';
import { openDb, type DB } from '../src/db.ts';
import { PaymentRegistry } from '../src/payments/registry.ts';
import { testPaymentProvider } from '../src/payments/test-provider.ts';
import type { PaymentProvider } from '../src/payments/types.ts';
import { seedDemoShop } from '../src/seed.ts';

export function demoDb(): DB {
  const db = openDb();
  seedDemoShop(db);
  return db;
}

export interface TestServer {
  db: DB;
  url: string;
  close(): Promise<void>;
}

export async function startServer(db = demoDb(), providers: PaymentProvider[] = [testPaymentProvider]): Promise<TestServer> {
  const app = createApp(db, {
    shopName: 'Testbutiken',
    adminPassword: 'secret',
    sessionSecret: 'test-secret',
    secureCookies: false,
    payments: new PaymentRegistry(providers),
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    db,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** A tiny browser: keeps cookies between requests and does not follow redirects. */
export class Browser {
  cookies = new Map<string, string>();
  base: string;
  constructor(base: string) {
    this.base = base;
  }

  async request(method: string, path: string, form?: Record<string, string>): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    let body: string | undefined;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(this.base + path, { method, headers, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (value === '' || /Expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  get(path: string) {
    return this.request('GET', path);
  }

  post(path: string, form: Record<string, string> = {}) {
    return this.request('POST', path, form);
  }
}

export function productId(db: DB, sku: string): number {
  return (db.prepare('SELECT id FROM products WHERE sku = ?').get(sku) as { id: number }).id;
}

export function stockOf(db: DB, sku: string): number | null {
  return (db.prepare('SELECT stock FROM products WHERE sku = ?').get(sku) as { stock: number | null }).stock;
}
