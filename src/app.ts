import { Hono } from 'hono';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import type { SessionUser } from './auth/sessions.js';
import { HttpError } from './http.js';
import { sameOrigin } from './auth/middleware.js';
import { authRoutes } from './auth/routes.js';
import { catalogueRoutes } from './catalogue/routes.js';
import { intakeRoutes } from './intake/routes.js';

export type AppDeps = {
  db: Db;
  config: Config;
};

export type AppEnv = { Variables: { deps: AppDeps; user: SessionUser } };

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
  });
  app.use('/api/*', sameOrigin);

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api', authRoutes);
  app.route('/api', catalogueRoutes);
  app.route('/api', intakeRoutes);

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status);
    console.error('Unhandled error', c.req.method, c.req.path, err);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });
  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'Not found' }, 404) : c.text('Not found', 404)));
  return app;
}
