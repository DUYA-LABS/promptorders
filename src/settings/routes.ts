import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { getSetting, setSetting } from '../db/index.js';
import { requireUser } from '../auth/middleware.js';
import { audit } from '../audit.js';
import { body, HttpError } from '../http.js';
import { authorizeUrl, disconnect, exchangeCode, qboConnector } from '../connectors/qbo.js';
import { ConnectorError } from '../connectors/types.js';
import { activeConnector } from '../orders/post.js';

export const settingsRoutes = new Hono<AppEnv>();

function readSettings(db: AppEnv['Variables']['deps']['db']) {
  return {
    autoPost: getSetting(db, 'auto_post') === 'true',
    connector: (getSetting(db, 'connector') ?? 'csv') as 'csv' | 'qbo',
    qboRecord: (getSetting(db, 'qbo_record') ?? 'estimate') as 'estimate' | 'invoice',
  };
}

settingsRoutes.get('/settings', requireUser(), (c) => c.json(readSettings(c.var.deps.db)));

settingsRoutes.put('/settings', requireUser('owner'), async (c) => {
  const { db } = c.var.deps;
  const p = await body(c, z.object({ autoPost: z.boolean().optional(), connector: z.enum(['csv', 'qbo']).optional(), qboRecord: z.enum(['estimate', 'invoice']).optional() }));
  if (p.autoPost !== undefined) setSetting(db, 'auto_post', String(p.autoPost));
  if (p.connector) setSetting(db, 'connector', p.connector);
  if (p.qboRecord) setSetting(db, 'qbo_record', p.qboRecord);
  audit(db, c.var.user.id, 'settings.update', 'settings', null, p);
  return c.json(readSettings(db));
});

settingsRoutes.get('/status', requireUser(), async (c) => {
  const { db, config, ai, imap } = c.var.deps;
  const jobs = Object.fromEntries(
    (db.prepare("SELECT type || ':' || status AS k, count(*) AS n FROM jobs WHERE status IN ('queued', 'running', 'dead') GROUP BY k").all() as { k: string; n: number }[]).map((r) => [r.k, r.n]),
  );
  const connector = activeConnector({ db, config });
  return c.json({
    ai: config.ai ? { configured: Boolean(ai), provider: config.ai.provider, textModel: config.ai.textModel, visionModel: config.ai.visionModel, baseUrl: config.ai.baseUrl } : { configured: false },
    imap: imap ?? { configured: false },
    connector: { id: connector.id, label: connector.label, ...(await connector.status()) },
    qbo: { configured: Boolean(config.qbo), environment: config.qbo?.environment ?? null, ...(await qboConnector(db, config).status()) },
    jobs,
    currency: config.currency,
    maxUploadMb: config.maxUploadMb,
  });
});

const STATE_COOKIE = 'po_qbo_state';

settingsRoutes.get('/connectors/qbo/connect', requireUser('owner'), (c) => {
  const { config } = c.var.deps;
  if (!config.qbo) throw new HttpError(400, 'QuickBooks is not configured. Add QBO_CLIENT_ID, QBO_CLIENT_SECRET and QBO_REDIRECT_URI to .env.');
  const state = randomBytes(24).toString('base64url');
  setCookie(c, STATE_COOKIE, state, { httpOnly: true, sameSite: 'Lax', path: '/api/connectors/qbo', maxAge: 600, secure: config.publicUrl?.startsWith('https:') ?? false });
  return c.redirect(authorizeUrl(config.qbo, state));
});

settingsRoutes.get('/connectors/qbo/callback', requireUser('owner'), async (c) => {
  const { db, config, fetch: doFetch } = c.var.deps;
  const expected = getCookie(c, STATE_COOKIE) ?? '';
  const state = c.req.query('state') ?? '';
  deleteCookie(c, STATE_COOKIE, { path: '/api/connectors/qbo' });
  const ok = expected.length > 0 && expected.length === state.length && timingSafeEqual(Buffer.from(expected), Buffer.from(state));
  if (!ok) return c.redirect('/settings?qbo=error&reason=state');
  const code = c.req.query('code');
  const realmId = c.req.query('realmId');
  if (!code || !realmId) return c.redirect('/settings?qbo=error&reason=denied');
  try {
    await exchangeCode(db, config, code, realmId, doFetch);
  } catch (e) {
    console.error('QuickBooks connect failed:', (e as Error).message);
    return c.redirect('/settings?qbo=error&reason=exchange');
  }
  audit(db, c.var.user.id, 'connector.qbo_connect', 'settings', null, { realmId });
  return c.redirect('/settings?qbo=connected');
});

settingsRoutes.post('/connectors/qbo/sync', requireUser('owner'), async (c) => {
  const { db, config, fetch: doFetch } = c.var.deps;
  const qbo = qboConnector(db, config, doFetch);
  try {
    const items = await qbo.syncCatalogue!();
    const customers = await qbo.syncCustomers!();
    audit(db, c.var.user.id, 'connector.qbo_sync', 'settings', null, { items, customers });
    return c.json({ items, customers });
  } catch (e) {
    if (e instanceof ConnectorError) throw new HttpError(400, e.message);
    throw new HttpError(502, `Could not reach QuickBooks: ${(e as Error).message}`);
  }
});

settingsRoutes.post('/connectors/qbo/disconnect', requireUser('owner'), async (c) => {
  const { db, config, fetch: doFetch } = c.var.deps;
  await disconnect(db, config, doFetch);
  if (getSetting(db, 'connector') === 'qbo') setSetting(db, 'connector', 'csv');
  audit(db, c.var.user.id, 'connector.qbo_disconnect', 'settings', null);
  return c.json({ ok: true });
});
