// Adds a few sample cleaners if there are none yet.
import { openDb } from '../src/db';
import { addCleaner, listCleaners } from '../src/services/orders';

const db = openDb();
if (listCleaners(db).length > 0) {
  console.log('Cleaners already exist, nothing to do.');
} else {
  addCleaner(db, 'Anna Petrosyan', '+37491000001');
  addCleaner(db, 'Mariam Hakobyan', '+37491000002');
  addCleaner(db, 'Lusine Sargsyan', '+37491000003');
  console.table(listCleaners(db));
}
