import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { DB } from './db.ts';
import { adminRoutes } from './web/admin-routes.ts';
import type { AppConfig } from './web/context.ts';
import { html, page } from './web/html.ts';
import { shopRoutes } from './web/shop-routes.ts';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(db: DB, config: AppConfig): express.Express {
  const app = express();
  const deps = { db, config };

  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  app.use('/static', express.static(publicDir, { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  for (const provider of config.payments.list()) {
    if (provider.createRouter) app.use(`/payments/${provider.id}`, provider.createRouter(db));
  }
  app.use('/admin', adminRoutes(deps));
  app.use('/', shopRoutes(deps));

  app.use((_req, res) => {
    res.status(404).send(page({ title: 'Hittades inte', shopName: config.shopName, body: html`<h1>Sidan finns inte</h1>` }));
  });
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).send(page({ title: 'Fel', shopName: config.shopName, body: html`<h1>Något gick fel</h1>` }));
  });
  return app;
}
