import express from 'express';
import { formatSek } from '../money.ts';
import { calculateTotals } from '../pricing.ts';
import {
  getActiveProductBySlug,
  getCollectionBySlug,
  isInStock,
  listCollectionProducts,
  listCollections,
  listProducts,
  type Product,
} from '../store/catalog.ts';
import { addToCart, getCart, setCartDiscount, updateCartQuantity, type Cart } from '../store/cart.ts';
import { checkDiscount, describeDiscount, type DiscountCode } from '../store/discounts.ts';
import {
  CheckoutError,
  getOrderByToken,
  getOrderItems,
  markPaymentFailed,
  placeOrder,
  setPaymentProvider,
  type Order,
} from '../store/orders.ts';
import type { PaymentProvider } from '../payments/types.ts';
import { listShippingMethods } from '../store/shipping.ts';
import { baseUrlFor, ensureCartId, existingCartId, setFlash, takeFlash, toInt, type AppDeps } from './context.ts';
import { html, page, type SafeHtml } from './html.ts';

function productImage(p: { title: string; image_url?: string | null; imageUrl?: string | null }, cls = 'thumb') {
  const url = p.image_url ?? p.imageUrl;
  return url
    ? html`<img class="${cls}" src="${url}" alt="${p.title}" loading="lazy">`
    : html`<div class="${cls} placeholder" aria-hidden="true">${p.title.slice(0, 1)}</div>`;
}

function priceTag(p: Product): SafeHtml {
  return html`<span class="price">${formatSek(p.price)}</span>${
    p.compare_at_price && p.compare_at_price > p.price
      ? html` <s class="compare">${formatSek(p.compare_at_price)}</s>`
      : ''
  }`;
}

function productGrid(products: Product[]): SafeHtml {
  if (products.length === 0) return html`<p class="muted">Inga produkter hittades.</p>`;
  return html`<ul class="grid">
    ${products.map(
      (p) => html`<li class="product-card">
        <a href="/products/${p.slug}">
          ${productImage(p)}
          <h3>${p.title}</h3>
        </a>
        <p>${priceTag(p)}${isInStock(p) ? '' : html` <span class="badge muted">Slutsåld</span>`}</p>
      </li>`,
    )}
  </ul>`;
}

/** Discount from the cart's code, if it is still valid for the cart. */
function cartDiscount(deps: AppDeps, cart: Cart): { discount: DiscountCode | null; problem: string | null } {
  if (!cart.discountCode) return { discount: null, problem: null };
  const subtotal = cart.lines.reduce((s, l) => s + l.lineTotal, 0);
  const check = checkDiscount(deps.db, cart.discountCode, subtotal);
  return check.ok ? { discount: check.discount, problem: null } : { discount: null, problem: check.reason };
}

function totalsTable(t: ReturnType<typeof calculateTotals>, discountCode: string | null, showShipping: boolean) {
  return html`<table class="totals">
    <tr><th>Delsumma</th><td>${formatSek(t.subtotal)}</td></tr>
    ${t.discountAmount ? html`<tr><th>Rabatt (${discountCode})</th><td>−${formatSek(t.discountAmount)}</td></tr>` : ''}
    ${showShipping ? html`<tr><th>Frakt</th><td>${t.shippingAmount ? formatSek(t.shippingAmount) : 'Fri frakt'}</td></tr>` : ''}
    <tr class="grand"><th>Totalt</th><td>${formatSek(t.total)}</td></tr>
    ${t.vatBreakdown.map((v) => html`<tr class="muted"><th>varav moms ${v.rate}%</th><td>${formatSek(v.amount)}</td></tr>`)}
  </table>`;
}

const PAYMENT_STATUS: Record<Order['payment_status'], string> = {
  pending: 'Väntar på betalning',
  paid: 'Betald',
  failed: 'Betalningen misslyckades',
};

export function shopRoutes(deps: AppDeps): express.Router {
  const { db, config } = deps;
  const router = express.Router();

  const render = (req: express.Request, res: express.Response, title: string, body: SafeHtml, status = 200) => {
    const cartId = existingCartId(db, req);
    res.status(status).send(
      page({
        title,
        body,
        shopName: config.shopName,
        cartCount: cartId ? getCart(db, cartId).itemCount : 0,
        flash: takeFlash(req, res),
      }),
    );
  };

  router.get('/', (req, res) => {
    const collections = listCollections(db);
    render(
      req,
      res,
      'Start',
      html`
        <section class="hero">
          <h1>${config.shopName}</h1>
          <p>Välkommen! Fri frakt till ombud över 499 kr.</p>
        </section>
        ${collections.length
          ? html`<nav class="collections">${collections.map((c) => html`<a href="/collections/${c.slug}">${c.title}</a>`)}</nav>`
          : ''}
        <h2>Nyheter</h2>
        ${productGrid(listProducts(db, { limit: 12 }))}
      `,
    );
  });

  router.get('/collections/:slug', (req, res) => {
    const collection = getCollectionBySlug(db, req.params.slug);
    if (!collection) {
      render(req, res, 'Hittades inte', html`<h1>Kategorin finns inte</h1>`, 404);
      return;
    }
    render(
      req,
      res,
      collection.title,
      html`<h1>${collection.title}</h1>
        ${collection.description ? html`<p class="lead">${collection.description}</p>` : ''}
        ${productGrid(listCollectionProducts(db, collection.id))}`,
    );
  });

  router.get('/search', (req, res) => {
    const q = String(req.query.q ?? '').slice(0, 100);
    render(
      req,
      res,
      'Sök',
      html`<h1>Sök</h1>
        <form action="/search" class="row"><input type="search" name="q" value="${q}" placeholder="Sök produkter" aria-label="Sök produkter"><button class="button">Sök</button></form>
        ${q ? productGrid(listProducts(db, { search: q })) : ''}`,
    );
  });

  router.get('/products/:slug', (req, res) => {
    const p = getActiveProductBySlug(db, req.params.slug);
    if (!p) {
      render(req, res, 'Hittades inte', html`<h1>Produkten finns inte</h1>`, 404);
      return;
    }
    const inStock = isInStock(p);
    render(
      req,
      res,
      p.title,
      html`<article class="product">
        ${productImage(p, 'hero-image')}
        <div>
          <h1>${p.title}</h1>
          <p class="big">${priceTag(p)}</p>
          ${p.description ? html`<p>${p.description}</p>` : ''}
          ${p.stock != null && p.stock > 0 && p.stock <= 5 ? html`<p class="muted">Endast ${p.stock} kvar i lager</p>` : ''}
          ${inStock
            ? html`<form method="post" action="/cart/add" class="row">
                <input type="hidden" name="productId" value="${p.id}">
                <label>Antal <input type="number" name="quantity" value="1" min="1" max="${p.stock ?? 99}"></label>
                <button class="button">Lägg i varukorgen</button>
              </form>`
            : html`<p class="badge muted">Slutsåld</p>`}
          ${p.sku ? html`<p class="muted small">Art.nr ${p.sku}</p>` : ''}
        </div>
      </article>`,
    );
  });

  router.post('/cart/add', (req, res) => {
    const cartId = ensureCartId(deps, req, res);
    const productId = toInt(req.body.productId);
    const requested = Math.max(1, toInt(req.body.quantity, 1));
    try {
      const before = getCart(db, cartId).lines.find((l) => l.productId === productId)?.quantity ?? 0;
      const after = addToCart(db, cartId, productId, requested);
      setFlash(deps, res, after - before < requested ? 'Vi har inte fler i lager än så.' : 'Lagd i varukorgen.');
    } catch (err) {
      setFlash(deps, res, (err as Error).message);
    }
    res.redirect(303, '/cart');
  });

  router.post('/cart/update', (req, res) => {
    const cartId = existingCartId(db, req);
    if (cartId) {
      const quantities = (req.body.quantity ?? {}) as Record<string, string>;
      for (const [productId, qty] of Object.entries(quantities)) {
        updateCartQuantity(db, cartId, toInt(productId), Math.max(0, toInt(qty)));
      }
      if (req.body.remove) updateCartQuantity(db, cartId, toInt(req.body.remove), 0);
    }
    res.redirect(303, '/cart');
  });

  router.post('/cart/discount', (req, res) => {
    const cartId = ensureCartId(deps, req, res);
    const code = String(req.body.code ?? '').trim();
    if (req.body.action === 'remove' || !code) {
      setCartDiscount(db, cartId, null);
    } else {
      const cart = getCart(db, cartId);
      const check = checkDiscount(db, code, cart.lines.reduce((s, l) => s + l.lineTotal, 0));
      if (check.ok) {
        setCartDiscount(db, cartId, check.discount.code);
        setFlash(deps, res, `Rabattkoden ${check.discount.code} (${describeDiscount(check.discount)}) är tillagd.`);
      } else {
        setFlash(deps, res, check.reason);
      }
    }
    res.redirect(303, '/cart');
  });

  router.get('/cart', (req, res) => {
    const cartId = existingCartId(db, req);
    const cart = cartId ? getCart(db, cartId) : null;
    if (!cart || cart.lines.length === 0) {
      render(req, res, 'Varukorg', html`<h1>Varukorg</h1><p>Varukorgen är tom. <a href="/">Fortsätt handla</a></p>`);
      return;
    }
    const { discount, problem } = cartDiscount(deps, cart);
    const totals = calculateTotals(cart.lines, discount, null);
    render(
      req,
      res,
      'Varukorg',
      html`<h1>Varukorg</h1>
        <form method="post" action="/cart/update">
          <table class="cart">
            <thead><tr><th>Produkt</th><th>Pris</th><th>Antal</th><th>Summa</th><th></th></tr></thead>
            <tbody>
              ${cart.lines.map(
                (l) => html`<tr>
                  <td><a href="/products/${l.slug}">${l.title}</a></td>
                  <td>${formatSek(l.unitPrice)}</td>
                  <td><input type="number" name="quantity[${l.productId}]" value="${l.quantity}" min="0" max="${l.stock ?? 99}" aria-label="Antal ${l.title}"></td>
                  <td>${formatSek(l.lineTotal)}</td>
                  <td><button name="remove" value="${l.productId}" class="link">Ta bort</button></td>
                </tr>`,
              )}
            </tbody>
          </table>
          <button class="button secondary">Uppdatera varukorgen</button>
        </form>
        <form method="post" action="/cart/discount" class="row discount">
          ${cart.discountCode && !problem
            ? html`<span>Rabattkod: <strong>${cart.discountCode}</strong></span>
                <button name="action" value="remove" class="link">Ta bort</button>`
            : html`<input name="code" placeholder="Rabattkod" aria-label="Rabattkod"><button class="button secondary">Använd</button>`}
        </form>
        ${problem ? html`<p class="flash">${problem}</p>` : ''}
        ${totalsTable(totals, discount?.code ?? null, false)}
        <p class="muted">Frakt beräknas i kassan.</p>
        <a href="/checkout" class="button">Till kassan</a>`,
    );
  });

  const checkoutForm = (req: express.Request, res: express.Response, error: string | null, values: Record<string, string>) => {
    const cartId = existingCartId(db, req);
    const cart = cartId ? getCart(db, cartId) : null;
    if (!cart || cart.lines.length === 0) {
      res.redirect(303, '/cart');
      return;
    }
    const shippingMethods = listShippingMethods(db);
    const providers = config.payments.list();
    const { discount } = cartDiscount(deps, cart);
    const selectedShipping = toInt(values.shippingMethodId, shippingMethods[0]?.id ?? 0);
    const shipping = shippingMethods.find((m) => m.id === selectedShipping) ?? shippingMethods[0];
    const totals = calculateTotals(
      cart.lines,
      discount,
      shipping ? { price: shipping.price, freeOver: shipping.free_over } : null,
    );
    const v = (k: string) => values[k] ?? '';
    const afterDiscount = totals.subtotal - totals.discountAmount;
    render(
      req,
      res,
      'Kassa',
      html`<h1>Kassa</h1>
        ${error ? html`<p class="flash error">${error}</p>` : ''}
        <div class="checkout">
          <form method="post" action="/checkout" class="stack">
            <fieldset>
              <legend>Kontaktuppgifter</legend>
              <label>E-post <input type="email" name="email" value="${v('email')}" required autocomplete="email"></label>
              <label>Telefon <input type="tel" name="phone" value="${v('phone')}" autocomplete="tel"></label>
            </fieldset>
            <fieldset>
              <legend>Leveransadress</legend>
              <label>Namn <input name="name" value="${v('name')}" required autocomplete="name"></label>
              <label>Adress <input name="address" value="${v('address')}" required autocomplete="street-address"></label>
              <div class="row">
                <label>Postnummer <input name="postalCode" value="${v('postalCode')}" required inputmode="numeric" autocomplete="postal-code"></label>
                <label>Ort <input name="city" value="${v('city')}" required autocomplete="address-level2"></label>
              </div>
            </fieldset>
            <fieldset>
              <legend>Leverans</legend>
              ${shippingMethods.map((m) => {
                const free = m.free_over != null && afterDiscount >= m.free_over;
                return html`<label class="choice"><input type="radio" name="shippingMethodId" value="${m.id}" ${
                  m.id === shipping?.id ? 'checked' : ''
                } required> ${m.name} · ${free || m.price === 0 ? 'Gratis' : formatSek(m.price)}${
                  m.free_over != null && !free ? html` <span class="muted">(fri frakt över ${formatSek(m.free_over)})</span>` : ''
                }</label>`;
              })}
            </fieldset>
            <fieldset>
              <legend>Betalning</legend>
              ${providers.map(
                (p, i) => html`<label class="choice"><input type="radio" name="paymentProvider" value="${p.id}" ${
                  (v('paymentProvider') || (i === 0 ? p.id : '')) === p.id ? 'checked' : ''
                } required> ${p.name} <span class="muted">${p.description}</span></label>`,
              )}
            </fieldset>
            <button class="button">Slutför köp</button>
          </form>
          <aside class="summary">
            <h2>Din order</h2>
            <ul class="plain">${cart.lines.map((l) => html`<li>${l.quantity} × ${l.title} <span>${formatSek(l.lineTotal)}</span></li>`)}</ul>
            ${totalsTable(totals, discount?.code ?? null, true)}
          </aside>
        </div>`,
      error ? 422 : 200,
    );
  };

  /** Starts the payment. If the provider fails, the order stays open so the customer can retry. */
  const redirectToPayment = async (req: express.Request, res: express.Response, provider: PaymentProvider, order: Order) => {
    try {
      const start = await provider.startPayment(order, { db, baseUrl: baseUrlFor(deps, req) });
      res.redirect(303, start.url);
    } catch (err) {
      console.error(`Could not start ${provider.id} payment for order ${order.number}:`, err);
      markPaymentFailed(db, order.id);
      setFlash(deps, res, `Det gick inte att starta betalningen med ${provider.name}. Försök igen eller välj ett annat betalsätt.`);
      res.redirect(303, `/order/${order.token}`);
    }
  };

  router.get('/checkout', (req, res) => checkoutForm(req, res, null, {}));

  router.post('/checkout', async (req, res) => {
    const body = req.body as Record<string, string>;
    const cartId = existingCartId(db, req);
    if (!cartId) {
      res.redirect(303, '/cart');
      return;
    }
    const provider = config.payments.get(body.paymentProvider ?? '');
    if (!provider) {
      checkoutForm(req, res, 'Välj ett betalsätt.', body);
      return;
    }
    let order: Order;
    try {
      order = placeOrder(db, {
        cartId,
        shippingMethodId: toInt(body.shippingMethodId),
        paymentProvider: provider.id,
        customer: {
          email: body.email ?? '',
          name: body.name ?? '',
          phone: body.phone ?? '',
          address: body.address ?? '',
          postalCode: body.postalCode ?? '',
          city: body.city ?? '',
        },
      });
    } catch (err) {
      if (err instanceof CheckoutError) {
        checkoutForm(req, res, err.message, body);
        return;
      }
      throw err;
    }
    await redirectToPayment(req, res, provider, order);
  });

  router.get('/order/:token', (req, res) => {
    const order = getOrderByToken(db, req.params.token);
    if (!order) {
      render(req, res, 'Hittades inte', html`<h1>Ordern finns inte</h1>`, 404);
      return;
    }
    const items = getOrderItems(db, order.id);
    const canPay = order.status === 'open' && order.payment_status !== 'paid';
    render(
      req,
      res,
      `Order ${order.number}`,
      html`<section class="narrow">
        <h1>${order.payment_status === 'paid' ? 'Tack för din beställning!' : `Order ${order.number}`}</h1>
        <p>Ordernummer <strong>${order.number}</strong> ·
          ${order.status === 'cancelled' ? 'Avbruten' : PAYMENT_STATUS[order.payment_status]}</p>
        ${order.payment_status === 'paid'
          ? html`<p>En bekräftelse skickas till ${order.email}.</p>`
          : ''}
        ${canPay
          ? html`<form method="post" action="/order/${order.token}/pay" class="row">
              <select name="paymentProvider" aria-label="Betalsätt">
                ${config.payments.list().map(
                  (p) => html`<option value="${p.id}" ${p.id === order.payment_provider ? 'selected' : ''}>${p.name}</option>`,
                )}
              </select>
              <button class="button">${order.payment_status === 'failed' ? 'Försök igen' : 'Betala'}</button>
            </form>`
          : ''}
        <table class="cart">
          ${items.map((i) => html`<tr><td>${i.quantity} × ${i.title}</td><td>${formatSek(i.line_total)}</td></tr>`)}
          ${order.discount_amount ? html`<tr><td>Rabatt (${order.discount_code})</td><td>−${formatSek(order.discount_amount)}</td></tr>` : ''}
          <tr><td>Frakt: ${order.shipping_name}</td><td>${order.shipping_amount ? formatSek(order.shipping_amount) : 'Gratis'}</td></tr>
          <tr class="grand"><td>Totalt</td><td>${formatSek(order.total)}</td></tr>
          <tr class="muted"><td>varav moms</td><td>${formatSek(order.vat_amount)}</td></tr>
        </table>
        <p class="muted">Levereras till ${order.name}, ${order.address}, ${order.postal_code} ${order.city}</p>
      </section>`,
    );
  });

  router.post('/order/:token/pay', async (req, res) => {
    const order = getOrderByToken(db, req.params.token);
    const provider = config.payments.get(String(req.body.paymentProvider ?? order?.payment_provider ?? ''));
    if (!order || !provider || order.status !== 'open' || order.payment_status === 'paid') {
      res.redirect(303, order ? `/order/${order.token}` : '/');
      return;
    }
    setPaymentProvider(db, order.id, provider.id);
    await redirectToPayment(req, res, provider, getOrderByToken(db, order.token)!);
  });

  return router;
}
