# Eshop

A small Shopify-style e-commerce platform for the Swedish market, with a demo shop
("Fjällrost", a fictional coffee roaster).

## Features

- **Catalog:** products with SKU, stock tracking, compare-at ("was") prices, draft/active status, collections and search.
- **Cart:** cookie-based cart that never holds more than is in stock.
- **Discount codes:** percent or fixed amount, minimum order, usage limit and expiry (like Shopify and WooCommerce coupons).
- **Swedish VAT:** prices include VAT (25/12/6/0%). Totals show VAT per rate, and discounts are spread across lines so the VAT stays correct.
- **Shipping methods:** fixed price with an optional free-shipping threshold.
- **Checkout and orders:** stock is reserved when the order is placed, prices are stored on the order, declined payments can be retried.
- **Payments:** a pluggable `PaymentProvider` interface (`src/payments/types.ts`). A test provider simulates a redirect-based payment. Swish and Klarna will be added as providers.
- **Admin** at `/admin`: dashboard, orders (mark as shipped, cancel and restock), products and discount codes.

## Getting started

Requires Node.js 22.18 or later (TypeScript runs directly, no build step).

```sh
npm install
npm start        # http://localhost:3000, admin at /admin (password "admin" locally)
npm test
npm run typecheck
```

The first start creates `data/eshop.db` (SQLite) and fills it with the demo shop.
Demo discount codes: `VALKOMMEN10` (10%) and `FIKA50` (50 kr off orders over 300 kr).

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `data` | Where the SQLite database is stored |
| `SHOP_NAME` | `Fjällrost` | Shop name in the header |
| `BASE_URL` | from the request | Public URL, used for payment return URLs |
| `ADMIN_PASSWORD` | `admin` (dev only) | Required when `NODE_ENV=production` |
| `SESSION_SECRET` | random per start | Signs the admin session cookie |
| `SEED_DEMO` | `true` | Set to `false` to start with an empty shop |
| `ENABLE_TEST_PAYMENTS` | off in production | Enables the fake payment provider in production |

## Project layout

```
src/
  server.ts            entry point and configuration
  app.ts               Express app
  db.ts                SQLite schema (node:sqlite)
  money.ts, pricing.ts amounts in öre, VAT and totals
  store/               catalog, cart, discounts, shipping, orders
  payments/            provider interface, registry, test provider
  web/                 storefront and admin routes, HTML templating
public/style.css
test/                  node:test unit and HTTP tests
```

## Adding a payment provider

Implement `PaymentProvider` and register it in `src/server.ts`. `startPayment` returns where to
send the customer; the provider's own router (mounted at `/payments/<id>`) receives the return
or callback and calls `markOrderPaid` or `markPaymentFailed`. See `src/payments/test-provider.ts`.
