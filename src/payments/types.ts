import type { Router } from 'express';
import type { DB } from '../db.ts';
import type { Order } from '../store/orders.ts';

export interface PaymentContext {
  /** Public base URL of the shop, e.g. https://shop.example.com, for return and callback URLs. */
  baseUrl: string;
}

/** What the checkout should do next to let the customer pay. */
export type PaymentStart = { kind: 'redirect'; url: string };

/**
 * A payment method such as Swish or Klarna. The checkout creates the order first and then
 * calls startPayment. The provider reports the result back with markOrderPaid or
 * markPaymentFailed, typically from a route in its own router (return URL or callback).
 */
export interface PaymentProvider {
  id: string;
  /** Name shown to customers at checkout. */
  name: string;
  /** Short customer-facing description. */
  description: string;
  startPayment(order: Order, ctx: PaymentContext): Promise<PaymentStart>;
  /** Optional routes, mounted at /payments/<id>, for return URLs, callbacks and webhooks. */
  createRouter?(db: DB): Router;
}
