// The client's saved card. The PUT body holds the card number and CVC: it is read once, handed to the provider's
// tokenizer and dropped. Nothing here logs the body (the request logger prints only the method and path).
import { Hono } from 'hono';
import { z } from 'zod';

import { type AppEnv, clientAddress, requireUser } from '../auth';
import { HttpError } from '../errors';
import { hourlyCounter } from '../rateLimit';
import { getCard, removeCard, saveCard } from '../services/cards';
import type { PaymentProvider } from '../services/payments';

/** Card tries per account and per address in an hour (guessing card numbers is what this stops). */
export const CARD_TRIES_PER_USER_PER_HOUR = 10;
export const CARD_TRIES_PER_IP_PER_HOUR = 30;

// Loose on purpose: the checks (and their error codes) are in checkCard. Values are not echoed back in errors.
const cardSchema = z.object({
  number: z.string().max(30),
  expMonth: z.number(),
  expYear: z.number(),
  cvc: z.string().max(8),
});

export const cardRoutes = (payments: PaymentProvider | null, { trustProxy = false }: { trustProxy?: boolean } = {}) => {
  const byUser = hourlyCounter(CARD_TRIES_PER_USER_PER_HOUR);
  const byIp = hourlyCounter(CARD_TRIES_PER_IP_PER_HOUR);
  return new Hono<AppEnv>()
    .use(requireUser)
    .get('/', (c) => c.json({ card: getCard(c.var.db, c.var.user.id) }))
    .put('/', async (c) => {
      if (!payments?.tokenizeCard) throw new HttpError(400, 'card_unavailable');
      const user = `user:${c.var.user.id}`;
      const ip = clientAddress(c, trustProxy);
      if (byUser.full(user) || byIp.full(ip)) throw new HttpError(429, 'too_many_card_tries');
      byUser.add(user);
      byIp.add(ip);
      const parsed = cardSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) throw new HttpError(400, 'invalid_card');
      const tokenized = await payments.tokenizeCard(parsed.data);
      return c.json(saveCard(c.var.db, c.var.user.id, tokenized));
    })
    .delete('/', (c) => {
      removeCard(c.var.db, c.var.user.id);
      return c.body(null, 204);
    });
};
