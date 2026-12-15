import express from 'express';
import type { DB } from '../db.ts';
import { formatSek } from '../money.ts';
import { getOrderByToken, markOrderPaid, markPaymentFailed } from '../store/orders.ts';
import { html, page } from '../web/html.ts';
import type { PaymentProvider } from './types.ts';

/**
 * A fake payment page for development and the demo shop. It behaves like a redirect-based
 * provider: the customer is sent to a payment page and returns to the order page afterwards.
 * Never enable it in a real shop.
 */
export const testPaymentProvider: PaymentProvider = {
  id: 'test',
  name: 'Testbetalning',
  description: 'Simulerad betalning för demo och utveckling. Inga pengar dras.',

  async startPayment(order, ctx) {
    return { kind: 'redirect', url: `${ctx.baseUrl}/payments/test/pay/${order.token}` };
  },

  createRouter(db: DB) {
    const router = express.Router();

    router.get('/pay/:token', (req, res) => {
      const order = getOrderByToken(db, req.params.token);
      if (!order || order.status !== 'open' || order.payment_status === 'paid') {
        res.redirect(order ? `/order/${order.token}` : '/');
        return;
      }
      res.send(
        page({
          title: 'Testbetalning',
          body: html`
            <section class="narrow card">
              <p class="badge">Testläge</p>
              <h1>Testbetalning</h1>
              <p>Order ${order.number} · <strong>${formatSek(order.total)}</strong></p>
              <p class="muted">Det här är en simulerad betalning. Välj hur betalningen ska sluta.</p>
              <form method="post" class="row">
                <button name="outcome" value="approve" class="button">Godkänn betalning</button>
                <button name="outcome" value="decline" class="button secondary">Neka betalning</button>
              </form>
            </section>
          `,
        }),
      );
    });

    router.post('/pay/:token', (req, res) => {
      const order = getOrderByToken(db, req.params.token);
      if (!order) {
        res.status(404).send('Order not found');
        return;
      }
      if (req.body?.outcome === 'approve') {
        markOrderPaid(db, order.id, `TEST-${Date.now()}`);
      } else {
        markPaymentFailed(db, order.id);
      }
      res.redirect(303, `/order/${order.token}`);
    });

    return router;
  },
};
