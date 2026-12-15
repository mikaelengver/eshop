import { randomUUID } from 'node:crypto';
import https from 'node:https';
import express from 'express';
import type { DB } from '../db.ts';
import { formatSek } from '../money.ts';
import {
  getOrder,
  getOrderByNumber,
  getOrderByToken,
  markOrderPaid,
  markPaymentFailed,
  setPaymentSession,
  type Order,
} from '../store/orders.ts';
import { html, page, raw } from '../web/html.ts';
import { httpsRequest } from './http.ts';
import type { PaymentProvider } from './types.ts';

/**
 * Swish via the Swish Commerce API (m-commerce flow): we create a payment request, the
 * customer scans a QR code or opens the Swish app, and Swish calls our callback URL.
 * Callbacks are not signed, so we never trust their body: on a callback, and while the
 * payment page polls, we fetch the payment request from Swish over mutual TLS instead.
 */

export type SwishStatus = 'CREATED' | 'PAID' | 'DECLINED' | 'ERROR' | 'CANCELLED';

export interface SwishPaymentRequest {
  id: string;
  status: SwishStatus;
  amount: number;
  currency: string;
  payeePaymentReference?: string;
  paymentReference?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface SwishCreateRequest {
  payeePaymentReference: string;
  callbackUrl: string;
  payeeAlias: string;
  amount: string;
  currency: 'SEK';
  message: string;
}

export interface SwishClient {
  /** Creates a payment request and returns the token the Swish app and QR code need. */
  createPaymentRequest(instructionId: string, request: SwishCreateRequest): Promise<{ token: string }>;
  getPaymentRequest(instructionId: string): Promise<SwishPaymentRequest>;
  /** QR code as SVG markup, or null if it could not be generated. */
  qrCode(token: string): Promise<string | null>;
}

export class SwishError extends Error {}

const BASE_URLS = {
  test: 'https://mss.cpc.getswish.net/swish-cpcapi',
  production: 'https://cpc.getswish.net/swish-cpcapi',
} as const;
const QR_URL = 'https://mpc.getswish.net/qrg-swish/api/v1/commerce';

export interface SwishClientConfig {
  environment: keyof typeof BASE_URLS;
  /** Client certificate as PKCS#12 (.p12/.pfx). */
  certificate: Buffer;
  passphrase?: string;
  /** Swish root CA, if the system trust store does not include it. */
  ca?: Buffer;
}

export function createSwishClient(config: SwishClientConfig): SwishClient {
  const base = BASE_URLS[config.environment];
  const agent = new https.Agent({ pfx: config.certificate, passphrase: config.passphrase, ca: config.ca, keepAlive: true });

  const describeErrors = (body: string) => {
    try {
      const errors = JSON.parse(body) as { errorCode: string; errorMessage: string }[];
      return errors.map((e) => `${e.errorCode}: ${e.errorMessage}`).join('; ');
    } catch {
      return body.slice(0, 200);
    }
  };

  return {
    async createPaymentRequest(instructionId, request) {
      const res = await httpsRequest({
        method: 'PUT',
        url: `${base}/api/v2/paymentrequests/${instructionId}`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
        agent,
      });
      if (res.status !== 201) throw new SwishError(`Swish refused the payment request (${res.status}): ${describeErrors(res.body)}`);
      const token = res.headers['paymentrequesttoken'];
      if (typeof token !== 'string') throw new SwishError('Swish did not return a payment request token.');
      return { token };
    },

    async getPaymentRequest(instructionId) {
      const res = await httpsRequest({ method: 'GET', url: `${base}/api/v1/paymentrequests/${instructionId}`, agent });
      if (res.status !== 200) throw new SwishError(`Could not fetch Swish payment ${instructionId} (${res.status}).`);
      return JSON.parse(res.body) as SwishPaymentRequest;
    },

    async qrCode(token) {
      try {
        const res = await fetch(QR_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, format: 'svg', size: 300 }),
          signal: AbortSignal.timeout(5000),
        });
        return res.ok ? await res.text() : null;
      } catch {
        return null;
      }
    },
  };
}

/** Swish amounts are decimal strings with at most two decimals, e.g. "149.00". */
export function swishAmount(ore: number): string {
  return (ore / 100).toFixed(2);
}

/** A new instruction id: 32 uppercase hex characters, as the Swish v2 API requires. */
export function newInstructionId(): string {
  return randomUUID().replace(/-/g, '').toUpperCase();
}

interface SwishSession {
  id: string;
  token: string;
}

function readSession(order: Order): SwishSession | null {
  if (order.payment_provider !== 'swish' || !order.payment_session) return null;
  try {
    return JSON.parse(order.payment_session) as SwishSession;
  } catch {
    return null;
  }
}

export interface SwishProviderOptions {
  client: SwishClient;
  /** The shop's Swish number (Swish för handel), e.g. 1231181189. */
  payeeAlias: string;
  /**
   * Base URL Swish calls back to. Must be https. Defaults to the shop's base URL. In local
   * development any https URL works, since the payment page also polls Swish for the status.
   */
  callbackBaseUrl?: string;
}

export function createSwishProvider(options: SwishProviderOptions): PaymentProvider {
  const { client } = options;

  /** Fetches the payment request from Swish and updates the order to match. */
  async function sync(db: DB, order: Order): Promise<Order> {
    const session = readSession(order);
    if (!session || order.payment_status !== 'pending' || order.status !== 'open') return order;
    const request = await client.getPaymentRequest(session.id);
    if (request.status === 'PAID') {
      if (Math.round(request.amount * 100) !== order.total || request.currency !== 'SEK') {
        console.error(`Swish payment ${session.id} for order ${order.number} has the wrong amount; not marking it paid.`);
        return order;
      }
      return markOrderPaid(db, order.id, request.paymentReference ?? session.id);
    }
    if (request.status === 'DECLINED' || request.status === 'ERROR' || request.status === 'CANCELLED') {
      return markPaymentFailed(db, order.id);
    }
    return order;
  }

  return {
    id: 'swish',
    name: 'Swish',
    description: 'Betala direkt med Swish-appen.',

    async startPayment(order, ctx) {
      const callbackBase = (options.callbackBaseUrl ?? ctx.baseUrl).replace(/\/$/, '');
      if (!callbackBase.startsWith('https://')) {
        throw new SwishError('Swish needs an https callback URL. Set BASE_URL or SWISH_CALLBACK_BASE_URL.');
      }
      const instructionId = newInstructionId();
      const { token } = await client.createPaymentRequest(instructionId, {
        payeePaymentReference: order.number,
        callbackUrl: `${callbackBase}/payments/swish/callback`,
        payeeAlias: options.payeeAlias,
        amount: swishAmount(order.total),
        currency: 'SEK',
        message: `Order ${order.number}`,
      });
      setPaymentSession(ctx.db, order.id, JSON.stringify({ id: instructionId, token } satisfies SwishSession));
      return { kind: 'redirect', url: `${ctx.baseUrl}/payments/swish/pay/${order.token}` };
    },

    createRouter(db) {
      const router = express.Router();

      router.get('/pay/:token', async (req, res) => {
        const order = getOrderByToken(db, req.params.token);
        const session = order && readSession(order);
        if (!order || !session || order.payment_status !== 'pending' || order.status !== 'open') {
          res.redirect(order ? `/order/${order.token}` : '/');
          return;
        }
        const svg = await client.qrCode(session.token);
        const returnUrl = `${req.protocol}://${req.get('host')}/order/${order.token}`;
        const appLink = `swish://paymentrequest?token=${encodeURIComponent(session.token)}&callbackurl=${encodeURIComponent(returnUrl)}`;
        res.send(
          page({
            title: 'Betala med Swish',
            body: html`
              <section class="narrow card swish" data-status-url="/payments/swish/status/${order.token}" data-done-url="/order/${order.token}">
                <h1>Betala med Swish</h1>
                <p>Order ${order.number} · <strong>${formatSek(order.total)}</strong></p>
                ${svg
                  ? html`<img class="qr" alt="QR-kod för Swish" width="240" height="240"
                      src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">
                    <p class="muted">Skanna QR-koden med Swish-appen.</p>`
                  : ''}
                <p><a class="button" href="${appLink}">Öppna Swish på den här enheten</a></p>
                <p class="muted" id="swish-status">Väntar på betalning…</p>
                <p><a href="/order/${order.token}">Avbryt</a></p>
              </section>
              <script>${raw(POLL_SCRIPT)}</script>
            `,
          }),
        );
      });

      router.get('/status/:token', async (req, res) => {
        let order = getOrderByToken(db, req.params.token);
        if (!order) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        try {
          order = await sync(db, order);
        } catch (err) {
          console.error(err);
        }
        res.json({ status: order.status === 'cancelled' ? 'cancelled' : order.payment_status });
      });

      // Swish posts the payment request here when it changes. The body is only used to find the order.
      router.post('/callback', express.json({ limit: '20kb' }), async (req, res) => {
        const body = (req.body ?? {}) as Partial<SwishPaymentRequest>;
        const order = body.payeePaymentReference ? getOrderByNumber(db, String(body.payeePaymentReference)) : undefined;
        const session = order && readSession(order);
        if (order && session && session.id === body.id) {
          try {
            await sync(db, getOrder(db, order.id)!);
          } catch (err) {
            console.error(err);
            res.status(500).end();
            return;
          }
        }
        res.status(200).end();
      });

      return router;
    },
  };
}

const POLL_SCRIPT = `
(() => {
  const box = document.querySelector('.swish');
  const statusText = document.getElementById('swish-status');
  const poll = async () => {
    try {
      const res = await fetch(box.dataset.statusUrl, { headers: { accept: 'application/json' } });
      const { status } = await res.json();
      if (status !== 'pending') { location.href = box.dataset.doneUrl; return; }
    } catch { statusText.textContent = 'Kunde inte hämta status, försöker igen…'; }
    setTimeout(poll, 2500);
  };
  setTimeout(poll, 2500);
})();
`;
