import { describe, it, expect } from 'vitest';
import { testApp, withOwner } from './helpers.js';
import { importCatalogueCsv } from '../src/catalogue/repo.js';
import { importCustomersCsv } from '../src/customers/repo.js';
import { insertOrder } from '../src/orders/repo.js';
import { recomputeFlags } from '../src/pipeline/checks.js';
import { runOnce } from '../src/jobs/runner.js';
import { postOrderJob } from '../src/orders/post.js';

async function setup() {
  const t = await withOwner(testApp());
  const { db } = t;
  importCatalogueCsv(db, 'sku,name,unit,price\nHLF-1001,Nitrile gloves L,bx,8.99\nHLF-1002,Nitrile gloves M,bx,8.99\n');
  importCustomersCsv(db, 'name,email,ship_to\nBistro 21,dana@bistro21.test,12 Main St\n');
  db.exec("insert into documents (source, sha256, filename, mime, size, path, status) values ('upload','x','a.pdf','application/pdf',1,'docs/1.pdf','done')");
  const id = insertOrder(db, { documentId: 1, customerId: 1, poNumber: '7781', shipDate: '2026-12-05' }, [
    { rawText: 'mystery gloves', qty: 2, sku: null, matchSource: null, candidates: ['HLF-1001', 'HLF-1002'] },
  ]);
  recomputeFlags(db, id);
  return { t, id };
}

describe('orders API', () => {
  it('lists orders with status counts and problem counts', async () => {
    const { t } = await setup();
    const res = await (await t.call('GET', '/api/orders?status=review')).json();
    expect(res.counts).toEqual({ review: 1 });
    expect(res.orders[0]).toMatchObject({ customer: 'Bistro 21', line_count: 1, errors: 1 });
  });

  it('shows candidate items for an unmatched line', async () => {
    const { t, id } = await setup();
    const res = await (await t.call('GET', `/api/orders/${id}`)).json();
    expect(res.lines[0].candidateItems.map((i: { sku: string }) => i.sku)).toEqual(['HLF-1001', 'HLF-1002']);
    expect(res.document.filename).toBe('a.pdf');
  });

  it('blocks approval while a line has no product, and allows it after the fix', async () => {
    const { t, id } = await setup();
    expect((await t.call('POST', `/api/orders/${id}/approve`, {})).status).toBe(409);
    const detail = await (await t.call('GET', `/api/orders/${id}`)).json();
    const fixed = await t.call('PATCH', `/api/orders/${id}/lines/${detail.lines[0].id}`, { sku: 'HLF-1001' });
    expect((await fixed.json()).lines[0].flags).toEqual([]);
    const approved = await t.call('POST', `/api/orders/${id}/approve`, {});
    expect((await approved.json()).order.status).toBe('approved');
  });

  it('queues exactly one send even if approve and send are clicked repeatedly', async () => {
    const { t, id } = await setup();
    const detail = await (await t.call('GET', `/api/orders/${id}`)).json();
    await t.call('PATCH', `/api/orders/${id}/lines/${detail.lines[0].id}`, { sku: 'HLF-1001' });
    await t.call('POST', `/api/orders/${id}/approve`, {});
    await t.call('POST', `/api/orders/${id}/post`);
    await t.call('POST', `/api/orders/${id}/post`);
    expect((t.db.prepare("select count(*) n from jobs where type='post_order'").get() as { n: number }).n).toBe(1);
    await runOnce(t.db, { post_order: async (p) => postOrderJob({ db: t.db, config: t.deps.config }, Number(p.orderId)) });
    expect((await (await t.call('GET', `/api/orders/${id}`)).json()).order.status).toBe('posted');
  });

  it('refuses edits once an order is approved', async () => {
    const { t, id } = await setup();
    const detail = await (await t.call('GET', `/api/orders/${id}`)).json();
    await t.call('PATCH', `/api/orders/${id}/lines/${detail.lines[0].id}`, { sku: 'HLF-1001' });
    await t.call('POST', `/api/orders/${id}/approve`, {});
    expect((await t.call('PATCH', `/api/orders/${id}`, { poNumber: 'X' })).status).toBe(409);
  });

  it('rejects a product that is not in the catalogue and a bad date', async () => {
    const { t, id } = await setup();
    const detail = await (await t.call('GET', `/api/orders/${id}`)).json();
    expect((await t.call('PATCH', `/api/orders/${id}/lines/${detail.lines[0].id}`, { sku: 'NOPE' })).status).toBe(400);
    expect((await t.call('PATCH', `/api/orders/${id}`, { shipDate: '12/05/2026' })).status).toBe(400);
  });

  it('only lets the owner change settings', async () => {
    const { t } = await setup();
    await t.call('POST', '/api/users', { email: 'rev@example.com', name: 'Rev', password: 'reviewer password 1', role: 'reviewer' });
    expect((await (await t.call('PUT', '/api/settings', { autoPost: true })).json()).autoPost).toBe(true);
    t.setCookie('');
    await t.call('POST', '/api/login', { email: 'rev@example.com', password: 'reviewer password 1' });
    expect((await t.call('PUT', '/api/settings', { autoPost: false })).status).toBe(403);
  });

  it('downloads approved orders as CSV', async () => {
    const { t, id } = await setup();
    const detail = await (await t.call('GET', `/api/orders/${id}`)).json();
    await t.call('PATCH', `/api/orders/${id}/lines/${detail.lines[0].id}`, { sku: 'HLF-1002' });
    await t.call('POST', `/api/orders/${id}/approve`, {});
    const res = await t.call('GET', '/api/exports/orders.csv');
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(await res.text()).toContain('HLF-1002');
  });

  it('reprocesses a document only while its orders are still in review', async () => {
    const { t, id } = await setup();
    expect((await t.call('POST', '/api/documents/1/reprocess')).status).toBe(200);
    expect(t.db.prepare('select 1 from orders where id=?').get(id)).toBeUndefined();
    expect((await t.call('POST', '/api/documents/1/reprocess')).status).toBe(409);
  });

  it('reports status without exposing the AI key', async () => {
    const { t } = await setup();
    const s = await (await t.call('GET', '/api/status')).json();
    expect(s.ai.configured).toBe(false);
    expect(s.connector.id).toBe('csv');
    expect(JSON.stringify(s)).not.toContain(t.deps.config.secretKey);
    expect(JSON.stringify(s)).not.toMatch(/apiKey/);
  });
});

describe('CSV downloads', () => {
  it('"new orders" includes each approved order once, then marks it', async () => {
    const { t, id } = await setup();
    const detail = await (await t.call('GET', `/api/orders/${id}`)).json();
    await t.call('PATCH', `/api/orders/${id}/lines/${detail.lines[0].id}`, { sku: 'HLF-1001' });
    await t.call('POST', `/api/orders/${id}/approve`, {});
    expect(await (await t.call('GET', '/api/exports/pending')).json()).toEqual({ count: 1 });
    const first = await t.call('POST', '/api/exports/new');
    expect(first.headers.get('x-order-count')).toBe('1');
    expect(await first.text()).toContain('HLF-1001');
    const second = await t.call('POST', '/api/exports/new');
    expect(second.headers.get('x-order-count')).toBe('0');
    expect((await second.text()).trim().split('\n')).toHaveLength(1);
    // A re-download of a period still works and does not change anything.
    const range = await t.call('GET', `/api/exports/orders.csv?from=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}`);
    expect(await range.text()).toContain('HLF-1001');
  });

  it('rejects a date-only range (it would be read as UTC, not the user’s day)', async () => {
    const { t } = await setup();
    expect((await t.call('GET', '/api/exports/orders.csv?from=2026-12-01')).status).toBe(400);
  });
});

describe('managing people', () => {
  it('turning someone off signs them out at once and blocks sign-in', async () => {
    const { t } = await setup();
    await t.call('POST', '/api/users', { email: 'rev@example.com', name: 'Rev', password: 'reviewer password 1', role: 'reviewer' });
    const ownerCookie = t.getCookie();
    t.setCookie('');
    await t.call('POST', '/api/login', { email: 'rev@example.com', password: 'reviewer password 1' });
    const reviewerCookie = t.getCookie();
    t.setCookie(ownerCookie);
    const users = await (await t.call('GET', '/api/users')).json();
    const rev = users.find((u: { email: string }) => u.email === 'rev@example.com');
    expect((await t.call('PATCH', `/api/users/${rev.id}`, { disabled: true })).status).toBe(200);
    t.setCookie(reviewerCookie);
    expect((await t.call('GET', '/api/me')).status).toBe(401);
    t.setCookie('');
    expect((await t.call('POST', '/api/login', { email: 'rev@example.com', password: 'reviewer password 1' })).status).toBe(401);
  });

  it('keeps at least one active owner and refuses changes to yourself', async () => {
    const { t } = await setup();
    const me = await (await t.call('GET', '/api/me')).json();
    expect((await t.call('PATCH', `/api/users/${me.id}`, { disabled: true })).status).toBe(409);
    await t.call('POST', '/api/users', { email: 'o2@example.com', name: 'O2', password: 'owner two password', role: 'owner' });
    const users = await (await t.call('GET', '/api/users')).json();
    const o2 = users.find((u: { email: string }) => u.email === 'o2@example.com');
    expect((await t.call('PATCH', `/api/users/${o2.id}`, { role: 'reviewer' })).status).toBe(200);
  });

  it('resets a password', async () => {
    const { t } = await setup();
    await t.call('POST', '/api/users', { email: 'rev@example.com', name: 'Rev', password: 'reviewer password 1', role: 'reviewer' });
    const users = await (await t.call('GET', '/api/users')).json();
    const rev = users.find((u: { email: string }) => u.email === 'rev@example.com');
    await t.call('PATCH', `/api/users/${rev.id}`, { password: 'a new temporary pass' });
    t.setCookie('');
    expect((await t.call('POST', '/api/login', { email: 'rev@example.com', password: 'a new temporary pass' })).status).toBe(200);
  });
});

describe('owner self-service guard', () => {
  it('will not set the owner’s own password without the current one', async () => {
    const { t } = await setup();
    const me = await (await t.call('GET', '/api/me')).json();
    expect((await t.call('PATCH', `/api/users/${me.id}`, { password: 'attacker chosen pass' })).status).toBe(409);
  });
});
