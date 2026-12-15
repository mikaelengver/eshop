import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { formatSek, parseSek } from '../money.ts';
import {
  createProduct,
  getProduct,
  listCollections,
  listProducts,
  productCollectionIds,
  updateProduct,
  VAT_RATES,
  type Product,
  type ProductInput,
} from '../store/catalog.ts';
import { createDiscount, describeDiscount, listDiscounts, setDiscountActive } from '../store/discounts.ts';
import { cancelOrder, fulfillOrder, getOrder, getOrderItems, listOrders, type Order } from '../store/orders.ts';
import { readCookies, setCookie, sign, verify } from './cookies.ts';
import { setFlash, takeFlash, toInt, type AppDeps } from './context.ts';
import { html, page, type SafeHtml } from './html.ts';

const SESSION_COOKIE = 'admin_session';
const SESSION_HOURS = 12;

function passwordMatches(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function orderBadge(o: Order): SafeHtml {
  if (o.status === 'cancelled') return html`<span class="badge muted">Cancelled</span>`;
  const pay = { pending: 'Payment pending', paid: 'Paid', failed: 'Payment failed' }[o.payment_status];
  return html`<span class="badge ${o.payment_status}">${pay}</span>${
    o.fulfillment_status === 'fulfilled' ? html` <span class="badge">Fulfilled</span>` : ''
  }`;
}

export function adminRoutes(deps: AppDeps): express.Router {
  const { db, config } = deps;
  const router = express.Router();

  const nav = html`<nav>
    <a href="/admin">Dashboard</a><a href="/admin/orders">Orders</a><a href="/admin/products">Products</a>
    <a href="/admin/discounts">Discounts</a><a href="/" target="_blank">View shop</a>
    <form method="post" action="/admin/logout" class="inline"><button class="link">Log out</button></form>
  </nav>`;

  const render = (req: express.Request, res: express.Response, title: string, body: SafeHtml, status = 200) => {
    res.status(status).send(
      page({ title, body, shopName: `${config.shopName} Admin`, nav, flash: takeFlash(req, res) }),
    );
  };

  router.get('/login', (req, res) => {
    res.send(
      page({
        title: 'Log in',
        shopName: `${config.shopName} Admin`,
        nav: html``,
        flash: takeFlash(req, res),
        body: html`<form method="post" action="/admin/login" class="narrow card stack">
          <h1>Admin login</h1>
          <label>Password <input type="password" name="password" required autofocus></label>
          <button class="button">Log in</button>
        </form>`,
      }),
    );
  });

  router.post('/login', (req, res) => {
    if (!passwordMatches(String(req.body.password ?? ''), config.adminPassword)) {
      setFlash(deps, res, 'Wrong password.');
      res.redirect(303, '/admin/login');
      return;
    }
    const expires = Date.now() + SESSION_HOURS * 3600_000;
    setCookie(res, SESSION_COOKIE, sign(`admin:${expires}`, config.sessionSecret), SESSION_HOURS * 3600, config.secureCookies);
    res.redirect(303, '/admin');
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.redirect(303, '/admin/login');
  });

  // Everything below requires a valid admin session.
  router.use((req, res, next) => {
    const value = verify(readCookies(req)[SESSION_COOKIE], config.sessionSecret);
    const expires = value?.startsWith('admin:') ? Number(value.slice(6)) : 0;
    if (expires > Date.now()) {
      next();
      return;
    }
    if (req.method === 'GET') res.redirect('/admin/login');
    else res.status(401).send('Unauthorized');
  });

  router.get('/', (req, res) => {
    const stats = db
      .prepare(
        `SELECT COUNT(*) AS orders,
           COALESCE(SUM(CASE WHEN payment_status = 'paid' AND status = 'open' THEN total END), 0) AS revenue,
           COALESCE(SUM(payment_status = 'paid' AND fulfillment_status = 'unfulfilled' AND status = 'open'), 0) AS to_ship
         FROM orders`,
      )
      .get() as { orders: number; revenue: number; to_ship: number };
    const lowStock = db
      .prepare("SELECT * FROM products WHERE stock IS NOT NULL AND stock <= 5 AND status = 'active' ORDER BY stock")
      .all() as unknown as Product[];
    render(
      req,
      res,
      'Dashboard',
      html`<h1>Dashboard</h1>
        <div class="stats">
          <div class="card"><span class="muted">Orders</span><strong>${stats.orders}</strong></div>
          <div class="card"><span class="muted">Paid revenue</span><strong>${formatSek(stats.revenue)}</strong></div>
          <div class="card"><span class="muted">To ship</span><strong>${stats.to_ship}</strong></div>
        </div>
        <h2>Low stock</h2>
        ${lowStock.length
          ? html`<ul>${lowStock.map((p) => html`<li><a href="/admin/products/${p.id}">${p.title}</a>: ${p.stock} left</li>`)}</ul>`
          : html`<p class="muted">Nothing is running low.</p>`}`,
    );
  });

  // Orders
  router.get('/orders', (req, res) => {
    const orders = listOrders(db);
    render(
      req,
      res,
      'Orders',
      html`<h1>Orders</h1>
        ${orders.length === 0
          ? html`<p class="muted">No orders yet.</p>`
          : html`<table class="admin">
              <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Status</th><th>Total</th></tr></thead>
              <tbody>${orders.map(
                (o) => html`<tr>
                  <td><a href="/admin/orders/${o.id}">#${o.number}</a></td>
                  <td>${o.created_at}</td><td>${o.name}</td><td>${orderBadge(o)}</td><td>${formatSek(o.total)}</td>
                </tr>`,
              )}</tbody>
            </table>`}`,
    );
  });

  router.get('/orders/:id', (req, res) => {
    const order = getOrder(db, toInt(req.params.id));
    if (!order) {
      render(req, res, 'Not found', html`<h1>Order not found</h1>`, 404);
      return;
    }
    const items = getOrderItems(db, order.id);
    const canFulfill = order.status === 'open' && order.payment_status === 'paid' && order.fulfillment_status === 'unfulfilled';
    const canCancel = order.status === 'open' && order.fulfillment_status === 'unfulfilled';
    render(
      req,
      res,
      `Order ${order.number}`,
      html`<h1>Order #${order.number} ${orderBadge(order)}</h1>
        <div class="row actions">
          ${canFulfill ? html`<form method="post" action="/admin/orders/${order.id}/fulfill"><button class="button">Mark as shipped</button></form>` : ''}
          ${canCancel
            ? html`<form method="post" action="/admin/orders/${order.id}/cancel"><button class="button secondary">Cancel and restock</button></form>`
            : ''}
        </div>
        ${order.status === 'cancelled' && order.payment_status === 'paid'
          ? html`<p class="flash">This order was paid. If it was charged, refund it in the ${order.payment_provider} portal.</p>`
          : ''}
        <table class="admin">
          <thead><tr><th>Item</th><th>SKU</th><th>Qty</th><th>Price</th><th>VAT</th><th>Total</th></tr></thead>
          <tbody>
            ${items.map(
              (i) => html`<tr><td>${i.title}</td><td>${i.sku ?? ''}</td><td>${i.quantity}</td><td>${formatSek(i.unit_price)}</td><td>${i.vat_rate}%</td><td>${formatSek(i.line_total)}</td></tr>`,
            )}
          </tbody>
        </table>
        <table class="totals">
          <tr><th>Subtotal</th><td>${formatSek(order.subtotal)}</td></tr>
          ${order.discount_amount ? html`<tr><th>Discount (${order.discount_code})</th><td>−${formatSek(order.discount_amount)}</td></tr>` : ''}
          <tr><th>Shipping (${order.shipping_name})</th><td>${formatSek(order.shipping_amount)}</td></tr>
          <tr class="grand"><th>Total</th><td>${formatSek(order.total)}</td></tr>
          <tr class="muted"><th>incl. VAT</th><td>${formatSek(order.vat_amount)}</td></tr>
        </table>
        <h2>Customer</h2>
        <p>${order.name}<br>${order.address}<br>${order.postal_code} ${order.city}<br>${order.email}${order.phone ? html`<br>${order.phone}` : ''}</p>
        <h2>Payment</h2>
        <p>${order.payment_provider}${order.payment_reference ? html` · ref ${order.payment_reference}` : ''}${order.paid_at ? html` · paid ${order.paid_at}` : ''}</p>`,
    );
  });

  router.post('/orders/:id/fulfill', async (req, res) => {
    const id = toInt(req.params.id);
    const order = getOrder(db, id);
    try {
      if (!order) throw new Error('Order not found.');
      if (order.status !== 'open' || order.payment_status !== 'paid' || order.fulfillment_status !== 'unfulfilled') {
        throw new Error('Only open, paid and unshipped orders can be marked as shipped.');
      }
      // Providers that authorize at checkout (Klarna) charge the customer now.
      await config.payments.get(order.payment_provider)?.capture?.(order, db);
      fulfillOrder(db, id);
      setFlash(deps, res, 'Order marked as shipped.');
    } catch (err) {
      setFlash(deps, res, (err as Error).message);
    }
    res.redirect(303, `/admin/orders/${id}`);
  });
  router.post('/orders/:id/cancel', async (req, res) => {
    const id = toInt(req.params.id);
    const order = getOrder(db, id);
    try {
      if (!order) throw new Error('Order not found.');
      if (order.status === 'open' && order.fulfillment_status === 'unfulfilled') {
        // Release authorized payments (Klarna) so the customer is not charged.
        await config.payments.get(order.payment_provider)?.release?.(order, db);
      }
      cancelOrder(db, id);
      setFlash(deps, res, 'Order cancelled and items restocked.');
    } catch (err) {
      setFlash(deps, res, (err as Error).message);
    }
    res.redirect(303, `/admin/orders/${id}`);
  });

  // Products
  router.get('/products', (req, res) => {
    const products = listProducts(db, { includeDrafts: true });
    render(
      req,
      res,
      'Products',
      html`<div class="row spread"><h1>Products</h1><a href="/admin/products/new" class="button">Add product</a></div>
        <table class="admin">
          <thead><tr><th>Title</th><th>Status</th><th>Price</th><th>Stock</th></tr></thead>
          <tbody>${products.map(
            (p) => html`<tr>
              <td><a href="/admin/products/${p.id}">${p.title}</a></td>
              <td>${p.status === 'active' ? 'Active' : html`<span class="badge muted">Draft</span>`}</td>
              <td>${formatSek(p.price)}</td>
              <td>${p.stock ?? '∞'}</td>
            </tr>`,
          )}</tbody>
        </table>`,
    );
  });

  const productForm = (
    req: express.Request,
    res: express.Response,
    product: Partial<Product> | null,
    selectedCollections: number[],
    error: string | null,
  ) => {
    const collections = listCollections(db);
    const action = product?.id ? `/admin/products/${product.id}` : '/admin/products';
    const money = (v: number | null | undefined) => (v == null ? '' : (v / 100).toFixed(2).replace('.', ','));
    render(
      req,
      res,
      product?.id ? `Edit ${product.title}` : 'New product',
      html`<h1>${product?.id ? product.title : 'New product'}</h1>
        ${error ? html`<p class="flash error">${error}</p>` : ''}
        <form method="post" action="${action}" class="stack narrow">
          <label>Title <input name="title" value="${product?.title ?? ''}" required></label>
          <label>URL handle <input name="slug" value="${product?.slug ?? ''}" placeholder="Generated from the title"></label>
          <label>Description <textarea name="description" rows="5">${product?.description ?? ''}</textarea></label>
          <div class="row">
            <label>Price (kr, incl. VAT) <input name="price" value="${money(product?.price)}" required inputmode="decimal"></label>
            <label>Compare-at price <input name="compareAtPrice" value="${money(product?.compare_at_price)}" inputmode="decimal"></label>
            <label>VAT
              <select name="vatRate">${VAT_RATES.map(
                (r) => html`<option value="${r}" ${(product?.vat_rate ?? 25) === r ? 'selected' : ''}>${r}%</option>`,
              )}</select>
            </label>
          </div>
          <div class="row">
            <label>SKU <input name="sku" value="${product?.sku ?? ''}"></label>
            <label>Stock <input name="stock" value="${product?.stock ?? ''}" inputmode="numeric" placeholder="Empty = not tracked"></label>
          </div>
          <label>Image URL <input name="imageUrl" value="${product?.image_url ?? ''}" type="url"></label>
          <fieldset><legend>Collections</legend>
            ${collections.map(
              (c) => html`<label class="choice"><input type="checkbox" name="collectionIds" value="${c.id}" ${
                selectedCollections.includes(c.id) ? 'checked' : ''
              }> ${c.title}</label>`,
            )}
          </fieldset>
          <label>Status
            <select name="status">
              <option value="active" ${product?.status !== 'draft' ? 'selected' : ''}>Active</option>
              <option value="draft" ${product?.status === 'draft' ? 'selected' : ''}>Draft</option>
            </select>
          </label>
          <button class="button">Save</button>
        </form>`,
      error ? 422 : 200,
    );
  };

  function parseProductForm(body: Record<string, unknown>): { input: ProductInput | null; error: string | null } {
    const s = (k: string) => String(body[k] ?? '').trim();
    const price = parseSek(s('price'));
    if (price == null) return { input: null, error: 'Price must be a valid amount, e.g. 199 or 199,50.' };
    const compare = s('compareAtPrice') ? parseSek(s('compareAtPrice')) : null;
    if (s('compareAtPrice') && compare == null) return { input: null, error: 'Compare-at price must be a valid amount.' };
    const stock = s('stock') === '' ? null : Number(s('stock'));
    const ids = ([] as unknown[]).concat(body.collectionIds ?? []).map((v) => toInt(v)).filter((n) => n > 0);
    return {
      error: null,
      input: {
        title: s('title'),
        slug: s('slug') || undefined,
        description: s('description'),
        price,
        compareAtPrice: compare,
        vatRate: toInt(body.vatRate, 25),
        sku: s('sku') || null,
        stock,
        imageUrl: s('imageUrl') || null,
        status: s('status') === 'draft' ? 'draft' : 'active',
        collectionIds: ids,
      },
    };
  }

  const formValues = (input: ProductInput | null, body: Record<string, unknown>): Partial<Product> => ({
    title: String(body.title ?? ''),
    slug: String(body.slug ?? ''),
    description: String(body.description ?? ''),
    price: input?.price,
    compare_at_price: input?.compareAtPrice ?? null,
    vat_rate: input?.vatRate ?? 25,
    sku: String(body.sku ?? ''),
    stock: input?.stock ?? null,
    image_url: String(body.imageUrl ?? ''),
    status: body.status === 'draft' ? 'draft' : 'active',
  });

  router.get('/products/new', (req, res) => productForm(req, res, null, [], null));

  router.post('/products', (req, res) => {
    const { input, error } = parseProductForm(req.body);
    try {
      if (!input) throw new Error(error ?? 'Invalid input.');
      const product = createProduct(db, input);
      setFlash(deps, res, 'Product created.');
      res.redirect(303, `/admin/products/${product.id}`);
    } catch (err) {
      productForm(req, res, formValues(input, req.body), input?.collectionIds ?? [], (err as Error).message);
    }
  });

  router.get('/products/:id', (req, res) => {
    const product = getProduct(db, toInt(req.params.id));
    if (!product) {
      render(req, res, 'Not found', html`<h1>Product not found</h1>`, 404);
      return;
    }
    productForm(req, res, product, productCollectionIds(db, product.id), null);
  });

  router.post('/products/:id', (req, res) => {
    const id = toInt(req.params.id);
    if (!getProduct(db, id)) {
      res.status(404).send('Not found');
      return;
    }
    const { input, error } = parseProductForm(req.body);
    try {
      if (!input) throw new Error(error ?? 'Invalid input.');
      updateProduct(db, id, input);
      setFlash(deps, res, 'Product saved.');
      res.redirect(303, `/admin/products/${id}`);
    } catch (err) {
      productForm(req, res, { ...formValues(input, req.body), id }, input?.collectionIds ?? [], (err as Error).message);
    }
  });

  // Discount codes
  router.get('/discounts', (req, res) => {
    const discounts = listDiscounts(db);
    render(
      req,
      res,
      'Discounts',
      html`<h1>Discount codes</h1>
        <table class="admin">
          <thead><tr><th>Code</th><th>Discount</th><th>Min. order</th><th>Used</th><th>Expires</th><th></th></tr></thead>
          <tbody>${discounts.map(
            (d) => html`<tr class="${d.active ? '' : 'muted'}">
              <td><strong>${d.code}</strong></td>
              <td>${describeDiscount(d)}</td>
              <td>${d.min_subtotal ? formatSek(d.min_subtotal) : '–'}</td>
              <td>${d.used_count}${d.usage_limit != null ? ` / ${d.usage_limit}` : ''}</td>
              <td>${d.expires_at ?? '–'}</td>
              <td><form method="post" action="/admin/discounts/${d.id}/toggle"><button class="link">${d.active ? 'Deactivate' : 'Activate'}</button></form></td>
            </tr>`,
          )}</tbody>
        </table>
        <h2>New code</h2>
        <form method="post" action="/admin/discounts" class="row wrap">
          <label>Code <input name="code" required pattern="[A-Za-z0-9_\\-]{3,32}"></label>
          <label>Type <select name="kind"><option value="percent">Percent</option><option value="fixed">Fixed amount (kr)</option></select></label>
          <label>Value <input name="value" required inputmode="decimal"></label>
          <label>Min. order (kr) <input name="minSubtotal" inputmode="decimal"></label>
          <label>Usage limit <input name="usageLimit" inputmode="numeric"></label>
          <label>Expires <input name="expiresAt" type="date"></label>
          <button class="button">Create</button>
        </form>`,
    );
  });

  router.post('/discounts', (req, res) => {
    const b = req.body as Record<string, string>;
    const kind = b.kind === 'fixed' ? 'fixed' : 'percent';
    try {
      const value = kind === 'fixed' ? parseSek(b.value ?? '') : toInt(b.value, NaN);
      if (value == null || !Number.isFinite(value)) throw new Error('Value must be a number.');
      const minSubtotal = b.minSubtotal ? parseSek(b.minSubtotal) : 0;
      if (minSubtotal == null) throw new Error('Minimum order must be an amount.');
      createDiscount(db, {
        code: b.code ?? '',
        kind,
        value,
        minSubtotal,
        usageLimit: b.usageLimit ? toInt(b.usageLimit) : null,
        expiresAt: b.expiresAt ? `${b.expiresAt}T23:59:59` : null,
      });
      setFlash(deps, res, 'Discount code created.');
    } catch (err) {
      setFlash(deps, res, (err as Error).message);
    }
    res.redirect(303, '/admin/discounts');
  });

  router.post('/discounts/:id/toggle', (req, res) => {
    const id = toInt(req.params.id);
    const current = listDiscounts(db).find((d) => d.id === id);
    if (current) setDiscountActive(db, id, !current.active);
    res.redirect(303, '/admin/discounts');
  });

  return router;
}
