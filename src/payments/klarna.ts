import express from 'express';
import type { DB } from '../db.ts';
import { vatFromGross } from '../money.ts';
import { allocateDiscount, SHIPPING_VAT_RATE } from '../pricing.ts';
import {
  getOrderByToken,
  getOrderItems,
  markOrderPaid,
  markPaymentFailed,
  setPaymentReference,
  setPaymentSession,
  type Order,
  type OrderItem,
} from '../store/orders.ts';
import type { PaymentProvider } from './types.ts';

/**
 * Klarna Payments through Klarna's Hosted Payment Page (HPP):
 * 1. create a Klarna Payments session with the order lines,
 * 2. create an HPP session for it and send the customer to Klarna,
 * 3. Klarna sends the customer back with an authorization token, which we turn into a
 *    Klarna order (the amount is authorized, not yet charged),
 * 4. the amount is captured when the merchant marks the order as shipped.
 */

export const KLARNA_BASE_URLS = {
  playground: 'https://api.playground.klarna.com',
  production: 'https://api.klarna.com',
} as const;

export interface KlarnaOrderLine {
  type: 'physical' | 'shipping_fee';
  reference: string;
  name: string;
  quantity: number;
  unit_price: number;
  tax_rate: number;
  total_amount: number;
  total_discount_amount: number;
  total_tax_amount: number;
}

export interface KlarnaOrderData {
  purchase_country: 'SE';
  purchase_currency: 'SEK';
  locale: 'sv-SE';
  order_amount: number;
  order_tax_amount: number;
  order_lines: KlarnaOrderLine[];
  merchant_reference1: string;
  billing_address: Record<string, string>;
}

/** Klarna's view of an order. Amounts are in öre and tax rates in basis points (25% = 2500). */
export function klarnaOrderData(order: Order, items: OrderItem[]): KlarnaOrderData {
  const discounts = allocateDiscount(
    items.map((i) => i.line_total),
    order.discount_amount,
  );
  const lines: KlarnaOrderLine[] = items.map((item, i) => {
    const total = item.line_total - discounts[i];
    return {
      type: 'physical',
      reference: item.sku ?? `product-${item.product_id ?? item.id}`,
      name: item.title,
      quantity: item.quantity,
      unit_price: item.unit_price,
      tax_rate: item.vat_rate * 100,
      total_amount: total,
      total_discount_amount: discounts[i],
      total_tax_amount: vatFromGross(total, item.vat_rate),
    };
  });
  if (order.shipping_amount > 0) {
    lines.push({
      type: 'shipping_fee',
      reference: 'shipping',
      name: order.shipping_name,
      quantity: 1,
      unit_price: order.shipping_amount,
      tax_rate: SHIPPING_VAT_RATE * 100,
      total_amount: order.shipping_amount,
      total_discount_amount: 0,
      total_tax_amount: vatFromGross(order.shipping_amount, SHIPPING_VAT_RATE),
    });
  }
  const space = order.name.trim().lastIndexOf(' ');
  const billing: Record<string, string> = {
    email: order.email,
    street_address: order.address,
    postal_code: order.postal_code,
    city: order.city,
    country: 'SE',
  };
  if (order.phone) billing.phone = order.phone;
  if (space > 0) {
    billing.given_name = order.name.slice(0, space).trim();
    billing.family_name = order.name.slice(space + 1).trim();
  }
  return {
    purchase_country: 'SE',
    purchase_currency: 'SEK',
    locale: 'sv-SE',
    order_amount: lines.reduce((s, l) => s + l.total_amount, 0),
    order_tax_amount: lines.reduce((s, l) => s + l.total_tax_amount, 0),
    order_lines: lines,
    merchant_reference1: order.number,
    billing_address: billing,
  };
}

export class KlarnaError extends Error {}

export interface KlarnaClient {
  baseUrl: string;
  request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T>;
}

export function createKlarnaClient(config: {
  environment: keyof typeof KLARNA_BASE_URLS;
  username: string;
  password: string;
}): KlarnaClient {
  const baseUrl = KLARNA_BASE_URLS[config.environment];
  const auth = 'Basic ' + Buffer.from(`${config.username}:${config.password}`).toString('base64');
  return {
    baseUrl,
    async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
      const res = await fetch(baseUrl + path, {
        method,
        headers: { authorization: auth, 'content-type': 'application/json', 'user-agent': 'eshop/0.1' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (!res.ok) {
        let detail = text.slice(0, 300);
        try {
          const e = JSON.parse(text) as { error_code?: string; error_messages?: string[]; correlation_id?: string };
          detail = `${e.error_code}: ${(e.error_messages ?? []).join('; ')} (correlation id ${e.correlation_id})`;
        } catch {
          // keep the raw text
        }
        throw new KlarnaError(`Klarna ${method} ${path} failed with ${res.status}: ${detail}`);
      }
      return (text ? JSON.parse(text) : {}) as T;
    },
  };
}

export function createKlarnaProvider(options: { client: KlarnaClient }): PaymentProvider {
  const { client } = options;

  return {
    id: 'klarna',
    name: 'Klarna',
    description: 'Betala nu, faktura eller delbetalning med Klarna.',

    async startPayment(order, ctx) {
      const data = klarnaOrderData(order, getOrderItems(ctx.db, order.id));
      const kp = await client.request<{ session_id: string }>('POST', '/payments/v1/sessions', { ...data, intent: 'buy' });
      const back = `${ctx.baseUrl}/payments/klarna`;
      const hpp = await client.request<{ session_id: string; redirect_url: string }>('POST', '/hpp/v1/sessions', {
        payment_session_url: `${client.baseUrl}/payments/v1/sessions/${kp.session_id}`,
        merchant_urls: {
          success: `${back}/return/${order.token}?authorization_token={{authorization_token}}`,
          cancel: `${back}/cancel/${order.token}`,
          back: `${back}/cancel/${order.token}`,
          failure: `${back}/failure/${order.token}`,
          error: `${back}/failure/${order.token}`,
        },
        options: { place_order_mode: 'NONE' },
      });
      setPaymentSession(ctx.db, order.id, kp.session_id);
      return { kind: 'redirect', url: hpp.redirect_url };
    },

    async capture(order) {
      if (!order.payment_reference) throw new KlarnaError('The order has no Klarna order id to capture.');
      await client.request('POST', `/ordermanagement/v1/orders/${encodeURIComponent(order.payment_reference)}/captures`, {
        captured_amount: order.total,
        description: `Order ${order.number}`,
      });
    },

    async release(order) {
      if (!order.payment_reference) return;
      await client.request('POST', `/ordermanagement/v1/orders/${encodeURIComponent(order.payment_reference)}/cancel`);
    },

    createRouter(db: DB) {
      const router = express.Router();

      const openKlarnaOrder = (token: string) => {
        const order = getOrderByToken(db, token);
        return order && order.payment_provider === 'klarna' && order.status === 'open' ? order : undefined;
      };

      router.get('/return/:token', async (req, res) => {
        const order = openKlarnaOrder(req.params.token);
        const authorizationToken = String(req.query.authorization_token ?? '');
        if (!order || order.payment_status !== 'pending' || !authorizationToken) {
          res.redirect(303, order ? `/order/${order.token}` : '/');
          return;
        }
        try {
          const result = await client.request<{ order_id: string; fraud_status: 'ACCEPTED' | 'PENDING' | 'REJECTED' }>(
            'POST',
            `/payments/v1/authorizations/${encodeURIComponent(authorizationToken)}/order`,
            {
              ...klarnaOrderData(order, getOrderItems(db, order.id)),
              merchant_urls: { confirmation: `${req.protocol}://${req.get('host')}/order/${order.token}` },
            },
          );
          if (result.fraud_status === 'ACCEPTED') {
            markOrderPaid(db, order.id, result.order_id);
          } else if (result.fraud_status === 'PENDING') {
            // Klarna is reviewing the purchase. The merchant sees the Klarna order id in admin.
            setPaymentReference(db, order.id, result.order_id);
          } else {
            markPaymentFailed(db, order.id);
          }
        } catch (err) {
          console.error(`Klarna authorization failed for order ${order.number}:`, err);
          markPaymentFailed(db, order.id);
        }
        res.redirect(303, `/order/${order.token}`);
      });

      router.get('/cancel/:token', (req, res) => {
        const order = getOrderByToken(db, req.params.token);
        res.redirect(303, order ? `/order/${order.token}` : '/');
      });

      router.get('/failure/:token', (req, res) => {
        const order = openKlarnaOrder(req.params.token);
        if (order) markPaymentFailed(db, order.id);
        res.redirect(303, order ? `/order/${order.token}` : '/');
      });

      return router;
    },
  };
}
