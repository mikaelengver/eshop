import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatSek, parseSek, vatFromGross } from '../src/money.ts';
import { calculateTotals, type PriceLine } from '../src/pricing.ts';

const line = (unitPrice: number, quantity: number, vatRate: number, productId = 1): PriceLine => ({
  productId,
  title: 'x',
  sku: null,
  unitPrice,
  quantity,
  vatRate,
});

test('parseSek accepts Swedish and English formats', () => {
  assert.equal(parseSek('199'), 19900);
  assert.equal(parseSek('199,50'), 19950);
  assert.equal(parseSek('199.5'), 19950);
  assert.equal(parseSek('1 299 kr'), 129900);
  assert.equal(parseSek('-5'), null);
  assert.equal(parseSek('abc'), null);
  assert.equal(parseSek('1,234'), null);
});

test('formatSek formats öre as kronor', () => {
  assert.match(formatSek(14900).replace(/\s/g, ' '), /^149,00 kr$/);
});

test('vatFromGross extracts VAT from inclusive prices', () => {
  assert.equal(vatFromGross(12500, 25), 2500);
  assert.equal(vatFromGross(11200, 12), 1200);
  assert.equal(vatFromGross(10600, 6), 600);
});

test('totals without discount or shipping', () => {
  const t = calculateTotals([line(12500, 2, 25)], null, null);
  assert.equal(t.subtotal, 25000);
  assert.equal(t.total, 25000);
  assert.equal(t.vatAmount, 5000);
});

test('percent discount is spread across VAT rates', () => {
  // 100 kr at 25% + 100 kr at 12%, 10% off -> each line 90 kr
  const t = calculateTotals([line(10000, 1, 25, 1), line(10000, 1, 12, 2)], { kind: 'percent', value: 10 }, null);
  assert.equal(t.discountAmount, 2000);
  assert.equal(t.total, 18000);
  assert.deepEqual(t.vatBreakdown, [
    { rate: 25, amount: 1800 },
    { rate: 12, amount: vatFromGross(9000, 12) },
  ]);
});

test('fixed discount never exceeds the subtotal', () => {
  const t = calculateTotals([line(3000, 1, 25)], { kind: 'fixed', value: 5000 }, null);
  assert.equal(t.discountAmount, 3000);
  assert.equal(t.total, 0);
  assert.equal(t.vatAmount, 0);
});

test('discount rounding remainder is fully allocated', () => {
  const t = calculateTotals(
    [line(3333, 1, 25, 1), line(3333, 1, 12, 2), line(3334, 1, 6, 3)],
    { kind: 'fixed', value: 1001 },
    null,
  );
  assert.equal(t.total, 10000 - 1001);
});

test('shipping is charged with 25% VAT and is free above the threshold', () => {
  const shipping = { price: 4900, freeOver: 49900 };
  const below = calculateTotals([line(20000, 1, 12)], null, shipping);
  assert.equal(below.shippingAmount, 4900);
  assert.equal(below.total, 24900);
  assert.equal(below.vatAmount, vatFromGross(20000, 12) + vatFromGross(4900, 25));

  const above = calculateTotals([line(50000, 1, 12)], null, shipping);
  assert.equal(above.shippingAmount, 0);

  // The threshold is checked after the discount.
  const discounted = calculateTotals([line(50000, 1, 12)], { kind: 'percent', value: 10 }, shipping);
  assert.equal(discounted.shippingAmount, 4900);
});

test('an empty cart has no shipping cost', () => {
  assert.equal(calculateTotals([], null, { price: 4900, freeOver: null }).total, 0);
});
