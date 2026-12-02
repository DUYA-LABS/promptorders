import { openDb, type Db } from '../src/db/index.js';
import { loadConfig, type Config } from '../src/config.js';
import { createApp, type AppDeps } from '../src/app.js';

export function testConfig(over: Partial<Config> = {}): Config {
  return { ...loadConfig({ SECRET_KEY: 'c'.repeat(64), DATA_DIR: 'unused' }), ...over };
}

export function testApp(over: Partial<AppDeps> = {}) {
  const db: Db = over.db ?? openDb(':memory:');
  const deps: AppDeps = { db, config: testConfig(), ...over } as AppDeps;
  const app = createApp(deps);
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const init: RequestInit = { method, headers: { ...headers } };
    if (cookie) (init.headers as Record<string, string>).cookie = cookie;
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)['content-type'] = 'application/json';
    }
    const res = await app.request(path, init);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return res;
  };
  return { app, db, deps, call, setCookie: (c: string) => (cookie = c), getCookie: () => cookie };
}

export async function withOwner(t: ReturnType<typeof testApp>) {
  const res = await t.call('POST', '/api/setup', { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' });
  if (res.status !== 201) throw new Error(`setup failed ${res.status}`);
  return t;
}
