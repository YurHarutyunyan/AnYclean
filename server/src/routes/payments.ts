// Where the client lands after paying, provider notices, and the test provider's payment page.
import { Hono } from 'hono';
import { html } from 'hono/html';

import { formatAMD } from '../../../shared/pricing';
import type { AppEnv } from '../auth';
import { findPayment, type PaymentProvider, refreshPayment, type TestProvider } from '../services/payments';

export function paymentRoutes(provider: PaymentProvider) {
  const routes = new Hono<AppEnv>()
    // The provider sends the client here after the payment page. Check the real status, then go back to the app.
    .get('/return/:paymentId', async (c) => {
      const payment = findPayment(c.var.db, c.req.param('paymentId'));
      if (!payment) return c.text('Unknown payment', 404);
      await refreshPayment(c.var.db, provider, payment.orderId, payment.paymentId).catch((err) => console.error(err));
      return payment.returnUrl ? c.redirect(payment.returnUrl) : c.text('You can return to the app.');
    })
    // Server-to-server notice from the provider. Only a hint: the status is re-checked with the provider.
    .post('/notify', async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as { paymentId?: string };
      const payment = body.paymentId ? findPayment(c.var.db, body.paymentId) : null;
      if (payment) await refreshPayment(c.var.db, provider, payment.orderId, payment.paymentId);
      return c.json({ ok: true });
    });

  if (provider.name !== 'test') return routes;
  const test = provider as TestProvider;
  return routes
    .get('/test/:paymentId', (c) => {
      const id = c.req.param('paymentId');
      const p = test.get(id);
      if (!p) return c.text('Unknown payment', 404);
      return c.html(html`<!doctype html>
        <html lang="en">
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1" />
            <title>Test payment</title>
            <style>
              body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f6f9;
                font: 16px/1.5 system-ui, sans-serif; color: #1a1c36; }
              main { width: min(360px, calc(100% - 32px)); background: #fff; border: 1px solid #e0e2eb;
                border-radius: 20px; padding: 24px; }
              .amount { font-size: 32px; font-weight: 700; margin: 4px 0 16px; }
              .note { color: #5e6179; font-size: 14px; }
              button { width: 100%; font: inherit; font-weight: 600; padding: 14px; border-radius: 12px;
                border: 0; margin-top: 10px; cursor: pointer; }
              .pay { background: #262a55; color: #fff; }
              .cancel { background: #e8e9f4; color: #262a55; }
            </style>
          </head>
          <body>
            <main>
              <div class="note">Test payment, no money is charged</div>
              <div class="amount">${formatAMD(p.amount)}</div>
              ${p.status === 'pending'
                ? html`<form method="post">
                    <button class="pay" name="result" value="paid">Pay</button>
                    <button class="cancel" name="result" value="failed">Cancel</button>
                  </form>`
                : html`<p>This payment is already ${p.status}.</p>`}
            </main>
          </body>
        </html>`);
    })
    .post('/test/:paymentId', async (c) => {
      const id = c.req.param('paymentId');
      const p = test.get(id);
      if (!p) return c.text('Unknown payment', 404);
      const { result } = await c.req.parseBody();
      test.complete(id, result === 'paid');
      // Like a real provider: back to the return address this server gave when creating the payment.
      return c.redirect(p.returnUrl, 303);
    });
}
