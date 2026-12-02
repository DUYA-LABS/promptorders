import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { audit } from '../audit.js';
import { requireUser } from '../auth/middleware.js';
import { body, HttpError } from '../http.js';
import { importCatalogueCsv, listCatalogue, searchCatalogue } from './repo.js';
import { importCustomersCsv, listCustomers } from '../customers/repo.js';

const csvBody = z.object({ csv: z.string().min(1).max(20_000_000) });

export const catalogueRoutes = new Hono<AppEnv>();

catalogueRoutes.get('/catalogue', requireUser(), (c) => {
  const q = c.req.query('q')?.trim();
  if (q) return c.json({ items: searchCatalogue(c.var.deps.db, q, 20), total: null });
  const page = Math.max(1, Number(c.req.query('page')) || 1);
  return c.json(listCatalogue(c.var.deps.db, 50, (page - 1) * 50));
});

catalogueRoutes.post('/catalogue/import', requireUser('owner'), async (c) => {
  const { csv } = await body(c, csvBody);
  try {
    const res = importCatalogueCsv(c.var.deps.db, csv);
    audit(c.var.deps.db, c.var.user.id, 'catalogue.import', 'catalogue', null, { inserted: res.inserted, updated: res.updated, errors: res.errors.length });
    return c.json(res);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

catalogueRoutes.get('/customers', requireUser(), (c) => c.json({ customers: listCustomers(c.var.deps.db) }));

catalogueRoutes.post('/customers/import', requireUser('owner'), async (c) => {
  const { csv } = await body(c, csvBody);
  try {
    const res = importCustomersCsv(c.var.deps.db, csv);
    audit(c.var.deps.db, c.var.user.id, 'customers.import', 'customer', null, { inserted: res.inserted, updated: res.updated, errors: res.errors.length });
    return c.json(res);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});
