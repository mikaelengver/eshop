import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProduct, getActiveProductBySlug, slugify } from '../src/store/catalog.ts';
import { addToCart, createCart, getCart } from '../src/store/cart.ts';
import { checkDiscount, createDiscount } from '../src/store/discounts.ts';
import {
  cancelOrder,
  CheckoutError,
  fulfillOrder,
  getOrderItems,
  markOrderPaid,
  markPaymentFailed,
  placeOrder,
} from '../src/store/orders.ts';
import { listShippingMethods } from '../src/store/shipping.ts';
import { demoDb, productId, stockOf } from './helpers.ts';

const customer = {
  email: 'anna@example.com',
  name: 'Anna Andersson',
  address: 'Storgatan 1',
  postalCode: '831 30',
  city: 'Östersund',
};

test('slugify handles Swedish characters', () => {
  assert.equal(slugify('Kaffe & Te – Åre Ö'), 'kaffe-te-are-o');
});

test('product slugs are made unique', () => {
  const db = demoDb();
  const a = createProduct(db, { title: 'Ny mugg', price: 10000 });
  const b = createProduct(db, { title: 'Ny mugg', price: 10000 });
  assert.equal(a.slug, 'ny-mugg');
  assert.equal(b.slug, 'ny-mugg-2');
});

test('draft products are hidden from the shop', () => {
  const db = demoDb();
  createProduct(db, { title: 'Hemlig', price: 100, status: 'draft' });
  assert.equal(getActiveProductBySlug(db, 'hemlig'), undefined);
});

test('the cart never holds more than is in stock', () => {
  const db = demoDb();
  const cart = createCart(db);
  const id = productId(db, 'KAF-003'); // 4 in stock
  assert.equal(addToCart(db, cart, id, 3), 3);
  assert.equal(addToCart(db, cart, id, 3), 4);
  assert.throws(() => addToCart(db, cart, 99999, 1));
});

test('placing an order reserves stock, stores prices and empties the cart', () => {
  const db = demoDb();
  const cart = createCart(db);
  addToCart(db, cart, productId(db, 'KAF-001'), 2);
  addToCart(db, cart, productId(db, 'TIL-002'), 1); // stock not tracked
  const shipping = listShippingMethods(db)[0];
  const order = placeOrder(db, { cartId: cart, customer, shippingMethodId: shipping.id, paymentProvider: 'test' });

  assert.equal(order.number, String(1000 + order.id));
  assert.equal(order.subtotal, 2 * 14900 + 34900);
  assert.equal(order.shipping_amount, 0); // over the free-shipping threshold
  assert.equal(order.total, order.subtotal);
  assert.equal(order.postal_code, '83130');
  assert.equal(order.payment_status, 'pending');
  assert.equal(getOrderItems(db, order.id).length, 2);
  assert.equal(stockOf(db, 'KAF-001'), 38);
  assert.equal(stockOf(db, 'TIL-002'), null);
  assert.equal(getCart(db, cart).lines.length, 0);
});

test('placing an order fails if stock ran out in the meantime', () => {
  const db = demoDb();
  const cart = createCart(db);
  addToCart(db, cart, productId(db, 'KAF-003'), 2);
  db.prepare("UPDATE products SET stock = 1 WHERE sku = 'KAF-003'").run();
  const shipping = listShippingMethods(db)[0];
  assert.throws(
    () => placeOrder(db, { cartId: cart, customer, shippingMethodId: shipping.id, paymentProvider: 'test' }),
    CheckoutError,
  );
  assert.equal(stockOf(db, 'KAF-003'), 1);
});

test('placing an order validates customer details and an empty cart', () => {
  const db = demoDb();
  const cart = createCart(db);
  const shippingMethodId = listShippingMethods(db)[0].id;
  assert.throws(
    () => placeOrder(db, { cartId: cart, customer: { ...customer, email: 'nope' }, shippingMethodId, paymentProvider: 'test' }),
    /e-postadress/,
  );
  assert.throws(() => placeOrder(db, { cartId: cart, customer, shippingMethodId, paymentProvider: 'test' }), /tom/);
});

test('discount codes check expiry, usage limit and minimum order', () => {
  const db = demoDb();
  createDiscount(db, { code: 'old', kind: 'percent', value: 10, expiresAt: '2020-01-01T00:00:00' });
  createDiscount(db, { code: 'once', kind: 'percent', value: 10, usageLimit: 1 });
  assert.equal(checkDiscount(db, 'OLD', 10000).ok, false);
  assert.equal(checkDiscount(db, 'nonexistent', 10000).ok, false);
  assert.equal(checkDiscount(db, 'FIKA50', 10000).ok, false); // minimum 300 kr
  assert.equal(checkDiscount(db, 'fika50', 30000).ok, true); // case-insensitive

  const cart = createCart(db);
  addToCart(db, cart, productId(db, 'KAF-001'), 1);
  db.prepare("UPDATE carts SET discount_code = 'ONCE' WHERE id = ?").run(cart);
  const shippingMethodId = listShippingMethods(db)[0].id;
  const order = placeOrder(db, { cartId: cart, customer, shippingMethodId, paymentProvider: 'test' });
  assert.equal(order.discount_amount, 1490);
  assert.equal(checkDiscount(db, 'ONCE', 10000).ok, false);
});

test('creating discount codes validates input', () => {
  const db = demoDb();
  assert.throws(() => createDiscount(db, { code: 'x', kind: 'percent', value: 10 }));
  assert.throws(() => createDiscount(db, { code: 'BIG', kind: 'percent', value: 150 }));
  assert.throws(() => createDiscount(db, { code: 'valkommen10', kind: 'percent', value: 5 }));
});

test('payment status changes and cancelling restocks', () => {
  const db = demoDb();
  const cart = createCart(db);
  addToCart(db, cart, productId(db, 'KAF-002'), 5);
  const shippingMethodId = listShippingMethods(db)[0].id;
  const order = placeOrder(db, { cartId: cart, customer, shippingMethodId, paymentProvider: 'test' });
  assert.equal(stockOf(db, 'KAF-002'), 20);

  assert.throws(() => fulfillOrder(db, order.id), /paid/);
  assert.equal(markPaymentFailed(db, order.id).payment_status, 'failed');
  const paid = markOrderPaid(db, order.id, 'REF1');
  assert.equal(paid.payment_status, 'paid');
  assert.equal(markOrderPaid(db, order.id, 'REF2').payment_reference, 'REF1'); // idempotent

  assert.equal(cancelOrder(db, order.id).status, 'cancelled');
  assert.equal(stockOf(db, 'KAF-002'), 25);
  cancelOrder(db, order.id); // cancelling twice does not restock twice
  assert.equal(stockOf(db, 'KAF-002'), 25);
});

test('fulfilled orders cannot be cancelled', () => {
  const db = demoDb();
  const cart = createCart(db);
  addToCart(db, cart, productId(db, 'KAF-002'), 1);
  const order = placeOrder(db, { cartId: cart, customer, shippingMethodId: listShippingMethods(db)[0].id, paymentProvider: 'test' });
  markOrderPaid(db, order.id, null);
  fulfillOrder(db, order.id);
  assert.throws(() => cancelOrder(db, order.id), /fulfilled/);
});
