import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { hashToken, openDb, type DB } from '../src/db';
import { submitOwnApplication } from '../src/services/cleanerSelf';
import { REMINDER_AFTER_MS, sendDraftReminders } from '../src/services/draftReminders';
import { pushIdle, registerToken, setPushTransport, type PushMessage, type PushTransport } from '../src/services/push';

const HOUR = 3_600_000;
// 2026-03-02 06:00 UTC = 10:00 in Yerevan: inside the hours reminders may go out.
const START = Date.parse('2026-03-02T06:00:00Z');

let db: DB;
let sent: PushMessage[];

const transport: PushTransport = {
  send: async (messages) => {
    sent.push(...messages);
    return messages.map((_, i) => ({ status: 'ok' as const, id: `t${sent.length}-${i}` }));
  },
  receipts: async () => ({}),
};

/** A draft applicant who applied at START, with a phone registered in `language`. */
function draft(language: 'hy' | 'ru' | 'en' = 'en', { selfie = false } = {}) {
  const user = db.prepare("INSERT INTO users (phone, name, password_hash) VALUES ('+37491000001', 'Anna', '')").run();
  const userId = Number(user.lastInsertRowid);
  db.prepare('INSERT INTO sessions (token_hash, user_id) VALUES (?, ?)').run(hashToken('s'), userId);
  registerToken(db, userId, hashToken('s'), 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]', language);
  const c = db
    .prepare(
      `INSERT INTO cleaners (name, phone, districts, about, user_id, status, active, applied_at, home_lat, home_lng)
       VALUES ('Anna', '+37491000001', '["kentron"]', '', ?, 'pending', 0, ?, 40.18, 44.51)`,
    )
    .run(userId, new Date(START).toISOString());
  const id = Number(c.lastInsertRowid);
  if (selfie) {
    db.prepare("INSERT INTO cleaner_documents (cleaner_id, kind, storage_key) VALUES (?, 'selfie', 'k')").run(id);
  }
  return { id, userId };
}

const run = async (at: number) => {
  const n = sendDraftReminders(db, at);
  await pushIdle(db);
  return n;
};

beforeEach(() => {
  db = openDb(':memory:');
  sent = [];
  setPushTransport(db, transport);
});

describe('draft applicant reminders', () => {
  it('sends after 2 hours, 2 days and 7 days, and never a fourth', async () => {
    draft();
    assert.equal(await run(START + HOUR), 0);
    assert.equal(await run(START + 2 * HOUR), 1);
    assert.equal(await run(START + 2 * HOUR + 5 * 60_000), 0);
    assert.equal(await run(START + 24 * HOUR), 0);
    assert.equal(await run(START + 48 * HOUR), 1);
    assert.equal(await run(START + 7 * 24 * HOUR), 1);
    assert.equal(await run(START + 8 * 24 * HOUR), 0);
    assert.equal(await run(START + 13 * 24 * HOUR), 0);
    assert.equal(sent.length, 3);
    assert.equal(REMINDER_AFTER_MS.length, 3);
  });

  it('counts the steps left, in her language', async () => {
    draft('ru');
    await run(START + 2 * HOUR);
    assert.match(sent[0].body, /осталось 3 шага/);
    sent = [];
    db.prepare('DELETE FROM cleaners').run();
    db.prepare('DELETE FROM users').run();
    draft('en', { selfie: true });
    await run(START + 2 * HOUR);
    assert.equal(sent[0].body, 'You are 2 steps from starting to earn with AnYclean. Finish your application.');
  });

  it('skips the night, and a catch-up run does not send two at once', async () => {
    draft();
    // 20:00 UTC = 00:00 in Yerevan.
    assert.equal(await run(Date.parse('2026-03-02T20:00:00Z')), 0);
    // The scheduler was down for 3 days: one reminder now, the next not before the gap has passed.
    assert.equal(await run(START + 3 * 24 * HOUR), 1);
    assert.equal(await run(START + 3 * 24 * HOUR + 5 * 60_000), 0);
  });

  it('stops once the application is submitted, and ignores drafts older than 14 days', async () => {
    const { id, userId } = draft();
    db.prepare(
      "INSERT INTO cleaner_documents (cleaner_id, kind, storage_key) VALUES (?, 'selfie', 'a'), (?, 'id_front', 'b')",
    ).run(id, id);
    submitOwnApplication(db, userId);
    assert.equal(await run(START + 3 * HOUR), 0);
    db.prepare('UPDATE cleaners SET submitted_at = NULL WHERE id = ?').run(id);
    assert.equal(await run(START + 15 * 24 * HOUR), 0);
    assert.equal(sent.length, 0);
  });

  it('does not remind a rejected applicant', async () => {
    const { id } = draft();
    db.prepare("UPDATE cleaners SET status = 'rejected' WHERE id = ?").run(id);
    assert.equal(await run(START + 3 * 24 * HOUR), 0);
  });
});
