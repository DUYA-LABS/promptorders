import { describe, it, expect } from 'vitest';
import { testApp, testConfig, withOwner } from './helpers.js';
import { loadConfig } from '../src/config.js';

describe('DNS rebinding and password spraying', () => {
  it('refuses requests addressed to an unknown host name, even with a matching Origin', async () => {
    const t = testApp();
    const r = await t.app.request('http://evil.example/api/setup', {
      method: 'POST',
      headers: { host: 'evil.example', origin: 'http://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'x@evil.example', name: 'X', password: 'correct horse battery' }),
    });
    expect(r.status).toBe(421);
    expect((t.db.prepare('select count(*) n from users').get() as { n: number }).n).toBe(0);
  });

  it('accepts localhost, IP addresses, and names in ALLOWED_HOSTS or PUBLIC_URL', async () => {
    const t = testApp({ config: testConfig({ allowedHosts: ['app.lan'] }) });
    for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', '10.0.0.5', 'app.lan']) {
      expect((await t.app.request(`http://${host}/api/health`, { headers: { host } })).status, host).toBe(200);
    }
    const base = { ...process.env, SECRET_KEY: 'c'.repeat(64), DATA_DIR: 'unused' };
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://app.example.com' }).allowedHosts).toContain('app.example.com');
  });

  it('limits failed sign-ins from one address across many emails', async () => {
    const t = await withOwner(testApp());
    await t.call('POST', '/api/logout');
    t.setCookie('');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await t.call('POST', '/api/login', { email: `user${i}@example.com`, password: 'wrong password here' })).status;
    expect(last).toBe(429);
  });
});
