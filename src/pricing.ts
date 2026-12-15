import { vatFromGross } from './money.ts';

export interface PriceLine {
  productId: number;
  title: string;
  sku: string | null;
  unitPrice: number;
  quantity: number;
  vatRate: number;
}

export interface DiscountRule {
  kind: 'percent' | 'fixed';
  value: number;
}

export interface ShippingRule {
  price: number;
  freeOver: number | null;
}

export interface Totals {
  subtotal: number;
  discountAmount: number;
  shippingAmount: number;
  vatAmount: number;
  vatBreakdown: { rate: number; amount: number }[];
  total: number;
}

/** Swedish VAT on shipping follows the main goods; the demo uses the standard 25% rate. */
export const SHIPPING_VAT_RATE = 25;

export function discountAmountFor(subtotal: number, discount: DiscountRule | null): number {
  if (!discount || subtotal <= 0) return 0;
  const amount =
    discount.kind === 'percent'
      ? Math.round((subtotal * Math.min(discount.value, 100)) / 100)
      : discount.value;
  return Math.min(amount, subtotal);
}

/**
 * Spreads a discount over line totals in proportion to their value. The rounding
 * remainder goes to the largest line, so the allocations always sum to the discount.
 */
export function allocateDiscount(lineTotals: number[], discountAmount: number): number[] {
  const subtotal = lineTotals.reduce((a, b) => a + b, 0);
  const allocations = lineTotals.map((t) => (subtotal > 0 ? Math.floor((discountAmount * t) / subtotal) : 0));
  const remainder = discountAmount - allocations.reduce((a, b) => a + b, 0);
  if (remainder > 0 && lineTotals.length > 0) {
    allocations[lineTotals.indexOf(Math.max(...lineTotals))] += remainder;
  }
  return allocations;
}

/**
 * Calculates order totals. Prices include VAT. The discount is spread over the lines
 * in proportion to their value so the VAT for each rate stays correct.
 */
export function calculateTotals(
  lines: PriceLine[],
  discount: DiscountRule | null,
  shipping: ShippingRule | null,
): Totals {
  const lineTotals = lines.map((l) => l.unitPrice * l.quantity);
  const subtotal = lineTotals.reduce((a, b) => a + b, 0);
  const discountAmount = discountAmountFor(subtotal, discount);

  const allocations = allocateDiscount(lineTotals, discountAmount);

  const afterDiscount = subtotal - discountAmount;
  let shippingAmount = 0;
  if (shipping && lines.length > 0) {
    const free = shipping.freeOver != null && afterDiscount >= shipping.freeOver;
    shippingAmount = free ? 0 : shipping.price;
  }

  const byRate = new Map<number, number>();
  lines.forEach((line, i) => {
    const net = lineTotals[i] - allocations[i];
    byRate.set(line.vatRate, (byRate.get(line.vatRate) ?? 0) + net);
  });
  if (shippingAmount > 0) {
    byRate.set(SHIPPING_VAT_RATE, (byRate.get(SHIPPING_VAT_RATE) ?? 0) + shippingAmount);
  }
  const vatBreakdown = [...byRate.entries()]
    .filter(([rate]) => rate > 0)
    .sort(([a], [b]) => b - a)
    .map(([rate, gross]) => ({ rate, amount: vatFromGross(gross, rate) }));
  const vatAmount = vatBreakdown.reduce((a, b) => a + b.amount, 0);

  return {
    subtotal,
    discountAmount,
    shippingAmount,
    vatAmount,
    vatBreakdown,
    total: afterDiscount + shippingAmount,
  };
}
