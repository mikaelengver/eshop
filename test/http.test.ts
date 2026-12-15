import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { getOrderByToken } from '../src/store/orders.ts';
import { Browser, productId, startServer, stockOf, type TestServer } from './helpers.ts';

let server: TestServer;
before(async () => {
  server = await startServer();
});
after(() => server.close());

const checkoutForm = {
  email: 'erik@example.com',
  name: 'Erik Eriksson',
  phone: '0701234567',
  address: 'Fjällvägen 2',
  postalCode: '83245',
  city: 'Frösön',
  paymentProvider: 'test',
};

async function placeOrder(b: Browser, sku: string, quantity: number, extra: Record<string, string> = {}) {
  await b.post('/cart/add', { productId: String(productId(server.db, sku)), quantity: String(quantity) });
  const checkout = await b.get('/checkout');
  const shippingId = /name="shippingMethodId" value="(\d+)"/.exec(await checkout.text())![1];
  const res = await b.post('/checkout', { ...checkoutForm, shippingMethodId: shippingId, ...extra });
  assert.equal(res.status, 303);
  const location = res.headers.get('location')!;
  const token = /\/payments\/test\/pay\/([a-f0-9]+)$/.exec(location)![1];
  return token;
}

test('storefront pages render', async () => {
  const b = new Browser(server.url);
  const home = await b.get('/');
  assert.equal(home.status, 200);
  const body = await home.text();
  assert.match(body, /Fjällbryggd Mellanrost/);
  assert.match(body, /href="\/collections\/kaffe"/);
  assert.equal((await b.get('/collections/kaffe')).status, 200);
  assert.equal((await b.get('/products/kaffekvarn-manuell')).status, 200);
  assert.equal((await b.get('/products/does-not-exist')).status, 404);
  assert.match(await (await b.get('/search?q=presskanna')).text(), /Presskanna 1 liter/);
});

test('search input is escaped', async () => {
  const body = await (await new Browser(server.url).get('/search?q=%3Cscript%3Ealert(1)%3C/script%3E')).text();
  assert.doesNotMatch(body, /<script>alert/);
  assert.match(body, /&lt;script&gt;/);
});

test('full checkout with an approved test payment', async () => {
  const b = new Browser(server.url);
  const before = stockOf(server.db, 'TIL-003')!;
  await b.post('/cart/add', { productId: String(productId(server.db, 'TIL-003')), quantity: '1' });
  const discount = await b.post('/cart/discount', { code: 'valkommen10' });
  assert.equal(discount.status, 303);
  const cart = await (await b.get('/cart')).text();
  assert.match(cart, /Rabatt \(VALKOMMEN10\)/);

  const checkout = await b.get('/checkout');
  const shippingId = /name="shippingMethodId" value="(\d+)"/.exec(await checkout.text())![1];
  const res = await b.post('/checkout', { ...checkoutForm, shippingMethodId: shippingId });
  assert.equal(res.status, 303);
  const token = /\/payments\/test\/pay\/([a-f0-9]+)$/.exec(res.headers.get('location')!)![1];

  const order = getOrderByToken(server.db, token)!;
  assert.equal(order.discount_amount, 2290);
  assert.equal(order.shipping_amount, 4900);
  assert.equal(order.total, 22900 - 2290 + 4900);
  assert.equal(stockOf(server.db, 'TIL-003'), before - 1);

  assert.equal((await b.get(`/payments/test/pay/${token}`)).status, 200);
  const paid = await b.post(`/payments/test/pay/${token}`, { outcome: 'approve' });
  assert.equal(paid.headers.get('location'), `/order/${token}`);
  assert.equal(getOrderByToken(server.db, token)!.payment_status, 'paid');
  assert.match(await (await b.get(`/order/${token}`)).text(), /Tack för din beställning/);
});

test('a declined payment can be retried', async () => {
  const b = new Browser(server.url);
  const token = await placeOrder(b, 'KAF-004', 1);
  await b.post(`/payments/test/pay/${token}`, { outcome: 'decline' });
  assert.equal(getOrderByToken(server.db, token)!.payment_status, 'failed');
  assert.match(await (await b.get(`/order/${token}`)).text(), /Försök igen/);

  const retry = await b.post(`/order/${token}/pay`, { paymentProvider: 'test' });
  assert.equal(retry.headers.get('location'), `${server.url}/payments/test/pay/${token}`);
  await b.post(`/payments/test/pay/${token}`, { outcome: 'approve' });
  assert.equal(getOrderByToken(server.db, token)!.payment_status, 'paid');
});

test('checkout shows errors for invalid details and keeps the cart', async () => {
  const b = new Browser(server.url);
  await b.post('/cart/add', { productId: String(productId(server.db, 'TE-001')), quantity: '1' });
  const res = await b.post('/checkout', { ...checkoutForm, email: 'bad', shippingMethodId: '1' });
  assert.equal(res.status, 422);
  assert.match(await res.text(), /giltig e-postadress/);
  assert.match(await (await b.get('/cart')).text(), /Earl Grey/);
});

test('sold-out products cannot be added', async () => {
  const b = new Browser(server.url);
  await b.post('/cart/add', { productId: String(productId(server.db, 'TE-002')), quantity: '1' });
  assert.match(await (await b.get('/cart')).text(), /Varukorgen är tom/);
});

test('admin requires login', async () => {
  const b = new Browser(server.url);
  const res = await b.get('/admin/orders');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/admin/login');
  assert.equal((await b.post('/admin/orders/1/cancel')).status, 401);

  await b.post('/admin/login', { password: 'wrong' });
  assert.equal((await b.get('/admin')).status, 302);

  // A forged session cookie is rejected.
  b.cookies.set('admin_session', `admin:${Date.now() + 1e9}.forged`);
  assert.equal((await b.get('/admin')).status, 302);
});

test('admin can manage products, discounts and orders', async () => {
  const shopper = new Browser(server.url);
  const token = await placeOrder(shopper, 'KAF-001', 1);
  await shopper.post(`/payments/test/pay/${token}`, { outcome: 'approve' });
  const order = getOrderByToken(server.db, token)!;

  const admin = new Browser(server.url);
  const login = await admin.post('/admin/login', { password: 'secret' });
  assert.equal(login.headers.get('location'), '/admin');
  assert.match(await (await admin.get('/admin')).text(), /Paid revenue/);
  assert.match(await (await admin.get('/admin/orders')).text(), new RegExp(`#${order.number}`));

  await admin.post(`/admin/orders/${order.id}/fulfill`);
  assert.equal(getOrderByToken(server.db, token)!.fulfillment_status, 'fulfilled');

  const created = await admin.post('/admin/products', {
    title: 'Kaffefilter 100 st',
    price: '39,90',
    vatRate: '25',
    stock: '50',
    status: 'active',
    collectionIds: '3',
  });
  assert.equal(created.status, 303);
  const product = server.db.prepare("SELECT * FROM products WHERE slug = 'kaffefilter-100-st'").get() as {
    price: number;
    stock: number;
  };
  assert.equal(product.price, 3990);
  assert.equal(product.stock, 50);
  assert.match(await (await admin.get('/collections/tillbehor')).text(), /Kaffefilter 100 st/);

  const invalid = await admin.post('/admin/products', { title: 'Utan pris', price: 'gratis' });
  assert.equal(invalid.status, 422);

  await admin.post('/admin/discounts', { code: 'jul25', kind: 'percent', value: '25' });
  assert.match(await (await admin.get('/admin/discounts')).text(), /JUL25/);
});
