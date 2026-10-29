// Terminal version of the dispatcher panel (/admin).
// Usage: npm run dispatch -- <command> [args]
import { normalizePhone } from '../../shared/validation';
import { openDb } from '../src/db';
import { HttpError } from '../src/errors';
import { addDispatcher, setDispatcherPassword } from '../src/services/dispatchers';
import { addCleaner, assignCleaner, listAllOrders, listCleaners, setStatus } from '../src/services/orders';
import { readPassword } from './readPassword';
import { expoTransport, pushIdle, setPushTransport } from '../src/services/push';

const USAGE = `Commands:
  orders                              list all orders
  cleaners                            list cleaners
  add-cleaner <name> <phone>          add a cleaner
  assign <orderId> <cleanerId>        assign a cleaner (status → assigned)
  status <orderId> <status>           on_the_way | in_progress | done | cancelled
  set-password <login>                panel login: set a dispatcher's password (adds the login if new); the
                                      password is asked for, or read from stdin: echo "..." | npm run dispatch -- set-password <login>`;

const STATUSES = ['on_the_way', 'in_progress', 'done', 'cancelled'] as const;

const db = openDb();
// Assigning and status changes notify the client, as in the panel.
setPushTransport(db, expoTransport({ accessToken: process.env.EXPO_ACCESS_TOKEN || undefined }));
const [command, ...args] = process.argv.slice(2);

try {
  switch (command) {
    case 'orders':
      console.table(
        listAllOrders(db).map((o) => ({
          id: o.id,
          status: o.status,
          client: `${o.clientName} ${o.clientPhone}`,
          address: o.address,
          when: o.scheduledAt ?? 'ASAP',
          hours: o.hours,
          total: o.total,
          cleaner: o.cleanerId ?? '',
        })),
      );
      break;
    case 'cleaners':
      console.table(listCleaners(db));
      break;
    case 'add-cleaner': {
      const [name, rawPhone] = args;
      if (!name || !rawPhone) throw new Error(USAGE);
      // Stored as +374XXXXXXXX, the form SMS replies are matched against.
      const phone = normalizePhone(rawPhone);
      if (!phone) throw new Error(`Not an Armenian mobile number: ${rawPhone}`);
      console.log(`Cleaner #${addCleaner(db, name, phone)} added`);
      break;
    }
    case 'assign': {
      const [orderId, cleanerId] = args.map(Number);
      assignCleaner(db, orderId, cleanerId);
      console.log(`Order #${orderId} assigned to cleaner #${cleanerId}`);
      break;
    }
    case 'status': {
      const orderId = Number(args[0]);
      const status = STATUSES.find((s) => s === args[1]);
      if (!status) throw new Error(USAGE);
      setStatus(db, orderId, status);
      console.log(`Order #${orderId} → ${status}`);
      break;
    }
    case 'set-password': {
      // For when every panel password is forgotten (ADMIN_PASSWORD only works while no dispatcher exists).
      const [username, argvPassword] = args;
      if (!username) throw new Error(USAGE);
      if (argvPassword !== undefined) {
        console.error('Warning: a password in the command line stays in the shell history and shows in the process list. Leave it out to be asked.');
      }
      const password = argvPassword ?? (await readPassword());
      if (!password) throw new Error('No password given');
      const existing = db
        .prepare('SELECT id FROM dispatchers WHERE username = ? AND removed_at IS NULL')
        .get(username) as { id: number } | undefined;
      if (existing) await setDispatcherPassword(db, existing.id, password);
      else await addDispatcher(db, username, password);
      console.log(`Panel login "${username}" ${existing ? 'has a new password (signed out everywhere)' : 'added'}`);
      break;
    }
    default:
      console.log(USAGE);
  }
} catch (err) {
  console.error(err instanceof HttpError ? `Error: ${err.code}` : (err as Error).message);
  process.exitCode = 1;
}
await pushIdle(db);
