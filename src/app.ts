import { Hono } from 'hono';
import type { Config } from './config.js';
import type { Db } from './db/index.js';

export type AppDeps = {
  db: Db;
  config: Config;
};

export type AppEnv = { Variables: { deps: AppDeps } };

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
  });
  app.get('/api/health', (c) => c.json({ ok: true }));
  return app;
}
