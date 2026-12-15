import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { klarnaOrderData, createKlarnaProvider, type KlarnaClient } from '../src/payments/klarna.ts';
import { createSwishProvider, newInstructionId, swishAmount, type SwishClient, type SwishPaymentRequest } from '../src/payments/swish.ts';
import { testPaymentProvider } from '../src/payments/test-provider.ts';
import { getOrderByToken, getOrderItems, type Order } from '../src/store/orders.ts';
import { Browser, demoDb, productId, startServer, type TestServer } from './helpers.ts';

/** In-memory stand-in for the Swish API. */
class FakeSwish implements SwishClient {
  requests = new Map<string, SwishPaymentRequest & { callbackUrl: string; payeeAlias: string; message: string }>();
  async createPaymentRequest(id: string, r: Parameters<SwishClient['createPaymentRequest']>[1]) {
    this.requests.set(id, { ...r, id, status: 'CREATED', amount: Number(r.amount) });
    return { token: `tok-${id}` };
  }
  async getPaymentRequest(id: string) {
    const r = this.requests.get(id);
    if (!r) throw new Error('unknown');
    return r;
  }
  async qrCode() {
    return '<svg xmlns="http://www.w3.org/2000/svg"/>';
  }
  last() {
    return [...this.requests.values()].at(-1)!;
  }
}

/** In-memory stand-in for the Klarna API that records calls. */
class FakeKlarna implements KlarnaClient {
  baseUrl = 'https://api.playground.klarna.com';
  calls: { method: string; path: string; body: any }[] = [];
  fraudStatus: 'ACCEPTED' | 'PENDING' | 'REJECTED' = 'ACCEPTED';
  failAuthorization = false;
  async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    this.calls.push({ method, path, body });
    if (path === '/payments/v1/sessions') return { session_id: 'kp-1', client_token: 'ct' } as T;
    if (path === '/hpp/v1/sessions') return { session_id: 'hpp-1', redirect_url: 'https://pay.playground.klarna.com/hpp-1' } as T;
    if (path.startsWith('/payments/v1/authorizations/')) {
      if (this.failAuthorization) throw new Error('declined');
      return { order_id: 'klarna-order-1', fraud_status: this.fraudStatus } as T;
    }
    return {} as T;
  }
  find(prefix: string) {
    return this.calls.filter((c) => c.path.startsWith(prefix));
  }
}

const customer = {
  email: 'sara@example.com',
  name: 'Sara Lind',
  phone: '0701112233',
  address: 'Kyrkgatan 5',
  postalCode: '83134',
  city: 'Östersund',
};

async function checkout(server: TestServer, b: Browser, provider: string, items: [string, number][], code?: string) {
  for (const [sku, qty] of items) {
    await b.post('/cart/add', { productId: String(productId(server.db, sku)), quantity: String(qty) });
  }
  if (code) await b.post('/cart/discount', { code });
  const page = await (await b.get('/checkout')).text();
  const shippingId = /name="shippingMethodId" value="(\d+)"/.exec(page)![1];
  return b.post('/checkout', { ...customer, shippingMethodId: shippingId, paymentProvider: provider });
}

const tokenFrom = (location: string) => /([a-f0-9]{32})/.exec(location)![1];

test('Swish amounts and instruction ids use the Swish formats', () => {
  assert.equal(swishAmount(14900), '149.00');
  assert.equal(swishAmount(5), '0.05');
  assert.match(newInstructionId(), /^[0-9A-F]{32}$/);
});

test('Klarna order lines add up to the order total, with discounts and shipping', () => {
  const db = demoDb();
  const order = {
    number: '1001',
    name: 'Sara Lind',
    email: 'sara@example.com',
    phone: '',
    address: 'Kyrkgatan 5',
    postal_code: '83134',
    city: 'Östersund',
    shipping_name: 'Hemleverans',
    shipping_amount: 9900,
    discount_amount: 3337,
    total: 14900 * 2 + 22900 - 3337 + 9900,
  } as Order;
  const items = [
    { id: 1, product_id: 1, title: 'Kaffe', sku: 'KAF-001', unit_price: 14900, quantity: 2, vat_rate: 12, line_total: 29800 },
    { id: 2, product_id: 2, title: 'Mugg', sku: 'TIL-003', unit_price: 22900, quantity: 1, vat_rate: 25, line_total: 22900 },
  ] as never;
  const data = klarnaOrderData(order, items);
  assert.equal(data.order_amount, order.total);
  assert.equal(data.order_tax_amount, data.order_lines.reduce((s, l) => s + l.total_tax_amount, 0));
  for (const line of data.order_lines) {
    assert.equal(line.total_amount, line.unit_price * line.quantity - line.total_discount_amount);
  }
  assert.deepEqual(data.order_lines.map((l) => l.tax_rate), [1200, 2500, 2500]);
  assert.equal(data.order_lines[2].type, 'shipping_fee');
  assert.equal(data.billing_address.given_name, 'Sara');
  assert.equal(data.billing_address.family_name, 'Lind');
  db.close();
});

describe('Swish', () => {
  let server: TestServer;
  const swish = new FakeSwish();
  before(async () => {
    server = await startServer(demoDb(), [
      createSwishProvider({ client: swish, payeeAlias: '1234679304', callbackBaseUrl: 'https://shop.example' }),
      testPaymentProvider,
    ]);
  });
  after(() => server.close());

  test('checkout creates a payment request and shows the QR page', async () => {
    const b = new Browser(server.url);
    const res = await checkout(server, b, 'swish', [['KAF-001', 1]]);
    const token = tokenFrom(res.headers.get('location')!);
    const order = getOrderByToken(server.db, token)!;
    const request = swish.last();
    assert.equal(request.amount, order.total / 100);
    assert.equal(request.payeeAlias, '1234679304');
    assert.equal(request.payeePaymentReference, order.number);
    assert.equal(request.callbackUrl, 'https://shop.example/payments/swish/callback');

    const page = await (await b.get(`/payments/swish/pay/${token}`)).text();
    assert.match(page, /data:image\/svg\+xml;base64,/);
    assert.match(page, /swish:\/\/paymentrequest\?token=tok-/);
    assert.deepEqual(await (await b.get(`/payments/swish/status/${token}`)).json(), { status: 'pending' });
  });

  test('a callback marks the order paid only after confirming with Swish', async () => {
    const b = new Browser(server.url);
    const token = tokenFrom((await checkout(server, b, 'swish', [['KAF-002', 1]])).headers.get('location')!);
    const order = getOrderByToken(server.db, token)!;
    const request = swish.last();

    // A forged callback claiming PAID is ignored, because Swish still says CREATED.
    const forged = { id: request.id, payeePaymentReference: order.number, status: 'PAID', amount: request.amount };
    await fetch(`${server.url}/payments/swish/callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(forged),
    });
    assert.equal(getOrderByToken(server.db, token)!.payment_status, 'pending');

    request.status = 'PAID';
    request.paymentReference = 'SWISH-REF-1';
    const res = await fetch(`${server.url}/payments/swish/callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(forged),
    });
    assert.equal(res.status, 200);
    const paid = getOrderByToken(server.db, token)!;
    assert.equal(paid.payment_status, 'paid');
    assert.equal(paid.payment_reference, 'SWISH-REF-1');
  });

  test('polling picks up a declined payment and the customer can retry', async () => {
    const b = new Browser(server.url);
    const token = tokenFrom((await checkout(server, b, 'swish', [['TE-001', 1]])).headers.get('location')!);
    swish.last().status = 'DECLINED';
    assert.deepEqual(await (await b.get(`/payments/swish/status/${token}`)).json(), { status: 'failed' });

    const retry = await b.post(`/order/${token}/pay`, { paymentProvider: 'swish' });
    assert.match(retry.headers.get('location')!, /\/payments\/swish\/pay\//);
    const retried = swish.last();
    assert.equal(getOrderByToken(server.db, token)!.payment_status, 'pending');
    retried.status = 'PAID';
    assert.deepEqual(await (await b.get(`/payments/swish/status/${token}`)).json(), { status: 'paid' });
  });

  test('a paid amount that does not match the order is not accepted', async () => {
    const b = new Browser(server.url);
    const token = tokenFrom((await checkout(server, b, 'swish', [['TIL-002', 1]])).headers.get('location')!);
    Object.assign(swish.last(), { status: 'PAID', amount: 1 });
    assert.deepEqual(await (await b.get(`/payments/swish/status/${token}`)).json(), { status: 'pending' });
  });

  test('if Swish refuses the request the order stays open for another payment method', async () => {
    const original = swish.createPaymentRequest;
    swish.createPaymentRequest = async () => {
      throw new Error('RP03');
    };
    try {
      const b = new Browser(server.url);
      const res = await checkout(server, b, 'swish', [['TIL-001', 1]]);
      const location = res.headers.get('location')!;
      assert.match(location, /^\/order\//);
      const token = tokenFrom(location);
      assert.equal(getOrderByToken(server.db, token)!.payment_status, 'failed');
      assert.match(await (await b.get(location)).text(), /Försök igen/);
    } finally {
      swish.createPaymentRequest = original;
    }
  });
});

describe('Klarna', () => {
  let server: TestServer;
  const klarna = new FakeKlarna();
  before(async () => {
    server = await startServer(demoDb(), [createKlarnaProvider({ client: klarna }), testPaymentProvider]);
  });
  after(() => server.close());

  test('checkout creates a session and redirects to the hosted payment page', async () => {
    const b = new Browser(server.url);
    const res = await checkout(server, b, 'klarna', [['KAF-001', 2], ['TIL-003', 1]], 'VALKOMMEN10');
    assert.equal(res.headers.get('location'), 'https://pay.playground.klarna.com/hpp-1');

    const session = klarna.find('/payments/v1/sessions').at(-1)!.body;
    assert.equal(session.intent, 'buy');
    assert.equal(session.purchase_country, 'SE');
    const order = getOrderByToken(server.db, tokenOf(server, session.merchant_reference1))!;
    assert.equal(session.order_amount, order.total);

    const hpp = klarna.find('/hpp/v1/sessions').at(-1)!.body;
    assert.equal(hpp.payment_session_url, 'https://api.playground.klarna.com/payments/v1/sessions/kp-1');
    assert.equal(
      hpp.merchant_urls.success,
      `${server.url}/payments/klarna/return/${order.token}?authorization_token={{authorization_token}}`,
    );
  });

  test('returning with an authorization token creates the Klarna order', async () => {
    const b = new Browser(server.url);
    await checkout(server, b, 'klarna', [['KAF-004', 1]]);
    const order = latestOrder(server);
    const res = await b.get(`/payments/klarna/return/${order.token}?authorization_token=auth-123`);
    assert.equal(res.headers.get('location'), `/order/${order.token}`);
    const call = klarna.find('/payments/v1/authorizations/auth-123/order').at(-1)!;
    assert.equal(call.body.order_amount, order.total);
    const paid = getOrderByToken(server.db, order.token)!;
    assert.equal(paid.payment_status, 'paid');
    assert.equal(paid.payment_reference, 'klarna-order-1');
  });

  test('a rejected or failed authorization leaves the order unpaid', async () => {
    const b = new Browser(server.url);
    await checkout(server, b, 'klarna', [['TE-001', 1]]);
    const order = latestOrder(server);
    klarna.fraudStatus = 'REJECTED';
    await b.get(`/payments/klarna/return/${order.token}?authorization_token=auth-2`);
    klarna.fraudStatus = 'ACCEPTED';
    assert.equal(getOrderByToken(server.db, order.token)!.payment_status, 'failed');

    await b.post(`/order/${order.token}/pay`, { paymentProvider: 'klarna' });
    klarna.failAuthorization = true;
    await b.get(`/payments/klarna/return/${order.token}?authorization_token=auth-3`);
    klarna.failAuthorization = false;
    assert.equal(getOrderByToken(server.db, order.token)!.payment_status, 'failed');
  });

  test('shipping an order captures it and cancelling releases it', async () => {
    const shopper = new Browser(server.url);
    await checkout(server, shopper, 'klarna', [['KAF-002', 1]]);
    const shipped = latestOrder(server);
    await shopper.get(`/payments/klarna/return/${shipped.token}?authorization_token=a`);
    await checkout(server, shopper, 'klarna', [['KAF-002', 1]]);
    const cancelled = latestOrder(server);
    await shopper.get(`/payments/klarna/return/${cancelled.token}?authorization_token=b`);

    const admin = new Browser(server.url);
    await admin.post('/admin/login', { password: 'secret' });
    await admin.post(`/admin/orders/${shipped.id}/fulfill`);
    const capture = klarna.find('/ordermanagement/v1/orders/klarna-order-1/captures').at(-1)!;
    assert.equal(capture.body.captured_amount, shipped.total);
    assert.equal(getOrderByToken(server.db, shipped.token)!.fulfillment_status, 'fulfilled');

    await admin.post(`/admin/orders/${cancelled.id}/cancel`);
    assert.equal(klarna.find('/ordermanagement/v1/orders/klarna-order-1/cancel').length, 1);
    assert.equal(getOrderByToken(server.db, cancelled.token)!.status, 'cancelled');
  });

  test('the order is not shipped if the capture fails', async () => {
    const shopper = new Browser(server.url);
    await checkout(server, shopper, 'klarna', [['TIL-002', 1]]);
    const order = latestOrder(server);
    await shopper.get(`/payments/klarna/return/${order.token}?authorization_token=c`);
    const original = klarna.request.bind(klarna);
    klarna.request = async (method, path, body) => {
      if (path.endsWith('/captures')) throw new Error('capture refused');
      return original(method, path, body);
    };
    const admin = new Browser(server.url);
    await admin.post('/admin/login', { password: 'secret' });
    await admin.post(`/admin/orders/${order.id}/fulfill`);
    klarna.request = original;
    assert.equal(getOrderByToken(server.db, order.token)!.fulfillment_status, 'unfulfilled');
    assert.ok(getOrderItems(server.db, order.id).length > 0);
  });
});

function latestOrder(server: TestServer): Order {
  return server.db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 1').get() as unknown as Order;
}

function tokenOf(server: TestServer, number: string): string {
  return (server.db.prepare('SELECT token FROM orders WHERE number = ?').get(number) as { token: string }).token;
}
