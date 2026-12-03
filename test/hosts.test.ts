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

describe('client address behind a proxy', () => {
  it('uses the proxy-added X-Forwarded-For entry only when TRUST_PROXY is on', async () => {
    const tries = async (trustProxy: boolean) => {
      const t = await withOwner(testApp({ config: testConfig({ trustProxy }) }));
      await t.call('POST', '/api/logout');
      t.setCookie('');
      for (let i = 0; i < 11; i++) {
        // Each visitor behind the proxy has its own address; a forged first entry must be ignored.
        await t.call('POST', '/api/login', { email: `user${i}@example.com`, password: 'wrong password here' }, { 'x-forwarded-for': `6.6.6.6, 203.0.113.${i}` });
      }
      return (await t.call('POST', '/api/login', { email: 'owner@example.com', password: 'correct horse battery' }, { 'x-forwarded-for': '6.6.6.6, 203.0.113.99' })).status;
    };
    expect(await tries(true)).toBe(200);
    expect(await tries(false)).toBe(429);
  });
});

describe('first-run setup code', () => {
  it('creating the owner from another computer needs the code printed in the log', async () => {
    const t = testApp({ setupCode: 'AB12CD34' });
    // app.request has no socket, so it counts as "another computer".
    expect(await (await t.call('GET', '/api/setup/status')).json()).toEqual({ needsOwner: true, needsCode: true });
    const owner = { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' };
    expect((await t.call('POST', '/api/setup', owner)).status).toBe(403);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'WRONG000' })).status).toBe(403);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'ab12cd34' })).status).toBe(201);
  });
});

describe('setup code hardening', () => {
  it('a local reverse proxy (forwarding headers, other Host) does not get the local exemption, and 10 wrong codes pause that address only', async () => {
    const t = testApp({ setupCode: 'ABCDEFGHJKMN' });
    const status = await (await t.call('GET', '/api/setup/status', undefined, { 'x-forwarded-for': '203.0.113.9' })).json();
    expect(status).toMatchObject({ needsCode: true });
    const owner = { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' };
    for (let i = 0; i < 10; i++) expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'WRONGWRONG00' })).status).toBe(403);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'WRONGWRONG00' })).status).toBe(429);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'ABCDEFGHJKMN' })).status).toBe(429); // this address is paused
    const other = testApp({ db: t.db, setupCode: 'ABCDEFGHJKMN' });
    // Another address (here: another app instance, so a fresh count) can still use the right code.
    expect((await other.call('POST', '/api/setup', { ...owner, setupCode: 'ABCDEFGHJKMN' })).status).toBe(201);
  });
});
