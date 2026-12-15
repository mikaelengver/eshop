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
- **Payments:** a pluggable `PaymentProvider` interface (`src/payments/types.ts`) with three providers:
  - **Swish** (Swish Commerce API v2, m-commerce): QR code on desktop, "Open Swish" on mobile. Callbacks are verified by fetching the payment from Swish over mutual TLS.
  - **Klarna** (Klarna Payments via the Hosted Payment Page): the amount is authorized at checkout, captured when the order is marked as shipped and released if the order is cancelled.
  - **Test payment**: a fake payment page for development and the demo.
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
| `BASE_URL` | `RENDER_EXTERNAL_URL`, else from the request | Public URL, used for payment return URLs |
| `ADMIN_PASSWORD` | `admin` (dev only) | Required when `NODE_ENV=production` |
| `SESSION_SECRET` | random per start | Signs the admin session cookie |
| `SEED_DEMO` | `true` | Set to `false` to start with an empty shop |
| `ENABLE_TEST_PAYMENTS` | off in production | Enables the fake payment provider in production |
| `SWISH_PAYEE_ALIAS` | – | Your Swish number. Swish is enabled when this and `SWISH_CERT_PATH` are set |
| `SWISH_CERT_PATH` | – | Swish client certificate (.p12/.pfx) |
| `SWISH_CERT_PASSPHRASE` | – | Passphrase for the certificate |
| `SWISH_CA_PATH` | – | Swish root CA (.pem), if your system does not trust it |
| `SWISH_ENV` | `test` | `test` (Merchant Swish Simulator) or `production` |
| `SWISH_CALLBACK_BASE_URL` | `BASE_URL` | https URL Swish posts callbacks to |
| `KLARNA_USERNAME` / `KLARNA_PASSWORD` | – | Klarna API credentials. Klarna is enabled when both are set |
| `KLARNA_ENV` | `playground` | `playground` or `production` (Europe) |

### Trying Swish and Klarna in test mode

**Swish:** download the Merchant Swish Simulator test certificates from Swish's developer site
and set `SWISH_PAYEE_ALIAS` to the test number that comes with them, `SWISH_CERT_PATH` and
`SWISH_CERT_PASSPHRASE` to the test certificate. The simulator needs an https callback URL but does
not have to reach it, because the payment page also polls Swish; locally you can set
`SWISH_CALLBACK_BASE_URL` to any https URL or a tunnel such as ngrok.

**Klarna:** create a free playground account in the Klarna Merchant Portal, generate API
credentials and set `KLARNA_USERNAME` and `KLARNA_PASSWORD`. Klarna's test persons and cards work
on the hosted payment page.

## Public demo on Render

`render.yaml` is a [Render Blueprint](https://render.com/docs/infrastructure-as-code) that runs the
demo shop on Render's free plan with the test payment provider enabled, so the whole checkout can be
clicked through without Swish or Klarna credentials.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/mikaelengver/eshop)

1. Click the button and sign in to Render (a GitHub sign-in works, no card needed).
2. Approve the Blueprint. Render builds the shop and gives it a `https://<name>.onrender.com` URL.
3. The admin password is generated: find `ADMIN_PASSWORD` under the service's **Environment** tab.

Good to know about the free plan: the service sleeps after 15 idle minutes and the first visit after
that takes about a minute. It has no persistent disk, so orders and admin changes are reset to the demo
shop on every restart or deploy. To try real Swish or Klarna test payments there, add their variables
from the table above in the Environment tab.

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
or callback and calls `markOrderPaid` or `markPaymentFailed`. Providers that authorize first can
implement `capture` (called when an order is marked as shipped) and `release` (called when it is
cancelled). See `src/payments/test-provider.ts` for the smallest example, and `swish.ts` and
`klarna.ts` for real ones. API clients are injected, so tests use in-memory fakes.
