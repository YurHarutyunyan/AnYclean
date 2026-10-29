import { Hono } from 'hono';

import { type AppEnv, requireUser } from '../auth';
import { positiveId } from '../ids';
import { addFavourite, listFavourites, removeFavourite } from '../services/favourites';

/** The signed-in client's favourite cleaners. */
export const favouriteRoutes = () =>
  new Hono<AppEnv>()
    .use(requireUser)
    .get('/', (c) => c.json({ favourites: listFavourites(c.var.db, c.var.user.id) }))
    .put('/:cleanerId', (c) => {
      addFavourite(c.var.db, c.var.user.id, positiveId(c.req.param('cleanerId')));
      return c.json({ favourites: listFavourites(c.var.db, c.var.user.id) });
    })
    .delete('/:cleanerId', (c) => {
      removeFavourite(c.var.db, c.var.user.id, positiveId(c.req.param('cleanerId')));
      return c.json({ favourites: listFavourites(c.var.db, c.var.user.id) });
    });
