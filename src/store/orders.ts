import { randomBytes } from 'node:crypto';
import { transaction, type DB } from '../db.ts';
import { calculateTotals } from '../pricing.ts';
import { clearCart, getCart } from './cart.ts';
import { checkDiscount } from './discounts.ts';
import { getShippingMethod } from './shipping.ts';

export interface Order {
  id: number;
  number: string;
  token: string;
  email: string;
  name: string;
  phone: string;
  address: string;
  postal_code: string;
  city: string;
  country: string;
  shipping_method_id: number | null;
  shipping_name: string;
  shipping_amount: number;
  subtotal: number;
  discount_code: string | null;
  discount_amount: number;
  vat_amount: number;
  total: number;
  currency: string;
  payment_provider: string;
  payment_status: 'pending' | 'paid' | 'failed';
  payment_reference: string | null;
  payment_session: string | null;
  fulfillment_status: 'unfulfilled' | 'fulfilled';
  status: 'open' | 'cancelled';
  created_at: string;
  paid_at: string | null;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number | null;
  title: string;
  sku: string | null;
  unit_price: number;
  quantity: number;
  vat_rate: number;
  line_total: number;
}

export interface CustomerDetails {
  email: string;
  name: string;
  phone?: string;
  address: string;
  postalCode: string;
  city: string;
}

/** Thrown for problems the customer can fix; the message is shown to them (Swedish). */
export class CheckoutError extends Error {}

export function validateCustomer(c: CustomerDetails): string[] {
  const errors: string[] = [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim())) errors.push('Ange en giltig e-postadress.');
  if (!c.name.trim()) errors.push('Ange ditt namn.');
  if (!c.address.trim()) errors.push('Ange en adress.');
  if (!/^\d{3}\s?\d{2}$/.test(c.postalCode.trim())) errors.push('Ange ett postnummer med fem siffror.');
  if (!c.city.trim()) errors.push('Ange en ort.');
  return errors;
}

export interface PlaceOrderInput {
  cartId: string;
  customer: CustomerDetails;
  shippingMethodId: number;
  paymentProvider: string;
}

/**
 * Turns a cart into an order in one transaction: re-checks stock and the discount code,
 * stores prices as they are now, reserves stock and empties the cart.
 */
export function placeOrder(db: DB, input: PlaceOrderInput): Order {
  const errors = validateCustomer(input.customer);
  if (errors.length) throw new CheckoutError(errors.join(' '));

  return transaction(db, () => {
    const cart = getCart(db, input.cartId);
    if (cart.lines.length === 0) throw new CheckoutError('Varukorgen är tom.');

    for (const line of cart.lines) {
      if (line.stock != null && line.stock < line.quantity) {
        throw new CheckoutError(`Det finns bara ${line.stock} st kvar av ${line.title}.`);
      }
    }

    const shipping = getShippingMethod(db, input.shippingMethodId);
    if (!shipping) throw new CheckoutError('Välj ett leveranssätt.');

    const subtotal = cart.lines.reduce((s, l) => s + l.lineTotal, 0);
    let discount = null;
    if (cart.discountCode) {
      const check = checkDiscount(db, cart.discountCode, subtotal);
      if (!check.ok) throw new CheckoutError(check.reason);
      discount = check.discount;
    }

    const totals = calculateTotals(cart.lines, discount, { price: shipping.price, freeOver: shipping.free_over });
    const c = input.customer;
    const token = randomBytes(16).toString('hex');
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO orders (token, email, name, phone, address, postal_code, city, shipping_method_id, shipping_name,
           shipping_amount, subtotal, discount_code, discount_amount, vat_amount, total, payment_provider)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        token,
        c.email.trim(),
        c.name.trim(),
        c.phone?.trim() ?? '',
        c.address.trim(),
        c.postalCode.replace(/\s/g, ''),
        c.city.trim(),
        shipping.id,
        shipping.name,
        totals.shippingAmount,
        totals.subtotal,
        discount?.code ?? null,
        totals.discountAmount,
        totals.vatAmount,
        totals.total,
        input.paymentProvider,
      );
    const orderId = Number(lastInsertRowid);
    db.prepare('UPDATE orders SET number = ? WHERE id = ?').run(String(1000 + orderId), orderId);

    const insertItem = db.prepare(
      `INSERT INTO order_items (order_id, product_id, title, sku, unit_price, quantity, vat_rate, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const reserve = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL');
    for (const l of cart.lines) {
      insertItem.run(orderId, l.productId, l.title, l.sku, l.unitPrice, l.quantity, l.vatRate, l.lineTotal);
      reserve.run(l.quantity, l.productId);
    }
    if (discount) db.prepare('UPDATE discount_codes SET used_count = used_count + 1 WHERE id = ?').run(discount.id);
    clearCart(db, input.cartId);
    return getOrder(db, orderId)!;
  });
}

export function getOrder(db: DB, id: number): Order | undefined {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Order | undefined;
}

export function getOrderByToken(db: DB, token: string): Order | undefined {
  return db.prepare('SELECT * FROM orders WHERE token = ?').get(token) as Order | undefined;
}

export function getOrderItems(db: DB, orderId: number): OrderItem[] {
  return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId) as unknown as OrderItem[];
}

export function listOrders(db: DB, limit = 100): Order[] {
  return db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT ?').all(limit) as unknown as Order[];
}

/** Marks an order paid. Idempotent, so payment callbacks may safely arrive more than once. */
export function markOrderPaid(db: DB, orderId: number, reference: string | null): Order {
  db.prepare(
    `UPDATE orders SET payment_status = 'paid', payment_reference = COALESCE(?, payment_reference),
       paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP)
     WHERE id = ? AND payment_status != 'paid' AND status = 'open'`,
  ).run(reference, orderId);
  return getOrder(db, orderId)!;
}

/** Records a declined or aborted payment. The order stays open so the customer can try again. */
export function markPaymentFailed(db: DB, orderId: number): Order {
  db.prepare("UPDATE orders SET payment_status = 'failed' WHERE id = ? AND payment_status = 'pending'").run(orderId);
  return getOrder(db, orderId)!;
}

export function setPaymentProvider(db: DB, orderId: number, provider: string): void {
  db.prepare(
    "UPDATE orders SET payment_provider = ?, payment_status = 'pending' WHERE id = ? AND payment_status != 'paid'",
  ).run(provider, orderId);
}

export function fulfillOrder(db: DB, orderId: number): Order {
  const order = getOrder(db, orderId);
  if (!order) throw new Error('Order not found.');
  if (order.status === 'cancelled') throw new Error('A cancelled order cannot be fulfilled.');
  if (order.payment_status !== 'paid') throw new Error('Only paid orders can be fulfilled.');
  db.prepare("UPDATE orders SET fulfillment_status = 'fulfilled' WHERE id = ?").run(orderId);
  return getOrder(db, orderId)!;
}

/** Cancels an order and puts its items back in stock. Refunds of paid orders are handled in the payment provider. */
export function cancelOrder(db: DB, orderId: number): Order {
  return transaction(db, () => {
    const order = getOrder(db, orderId);
    if (!order) throw new Error('Order not found.');
    if (order.status === 'cancelled') return order;
    if (order.fulfillment_status === 'fulfilled') throw new Error('A fulfilled order cannot be cancelled.');
    const restock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL');
    for (const item of getOrderItems(db, orderId)) {
      if (item.product_id != null) restock.run(item.quantity, item.product_id);
    }
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(orderId);
    return getOrder(db, orderId)!;
  });
}

/** Remembers the provider's id for the current payment attempt (Swish instruction id, Klarna session id). */
export function setPaymentSession(db: DB, orderId: number, session: string): void {
  db.prepare('UPDATE orders SET payment_session = ? WHERE id = ?').run(session, orderId);
}

export function getOrderByNumber(db: DB, number: string): Order | undefined {
  return db.prepare('SELECT * FROM orders WHERE number = ?').get(number) as Order | undefined;
}

export function setPaymentReference(db: DB, orderId: number, reference: string): void {
  db.prepare('UPDATE orders SET payment_reference = ? WHERE id = ?').run(reference, orderId);
}
