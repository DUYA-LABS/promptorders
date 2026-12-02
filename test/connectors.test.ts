import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, setSetting, type Db } from '../src/db/index.js';
import { encrypt, decrypt } from '../src/connectors/crypto.js';
import { exportOrdersCsv } from '../src/connectors/csv.js';
import { exchangeCode, qboConnector } from '../src/connectors/qbo.js';
import { postOrderJob } from '../src/orders/post.js';
import { getOrder, insertOrder } from '../src/orders/repo.js';
import { rejectOrder, updateOrder } from '../src/orders/actions.js';
import { importCatalogueCsv } from '../src/catalogue/repo.js';
import { importCustomersCsv } from '../src/customers/repo.js';
import { parseCsv } from '../src/csv.js';
import { PermanentJobError } from '../src/jobs/runner.js';
import { testConfig } from './helpers.js';

const KEY = 'ab'.repeat(32);
const config = testConfig({
  secretKey: KEY,
  qbo: { clientId: 'cid', clientSecret: 'csecret', redirectUri: 'http://localhost/cb', environment: 'sandbox' },
});

let db: Db;
function seed(linked = true) {
  importCatalogueCsv(db, `sku,name,unit,price,external_id\nHLF-1001,Nitrile gloves L,bx,8.99,${linked ? '11' : ''}\nHLF-2001,"Towel, roll",cs,42.00,${linked ? '12' : ''}\n`);
  importCustomersCsv(db, `name,email,ship_to,external_id\nBistro 21,dana@bistro21.test,12 Main St,${linked ? '58' : ''}\n`);
  db.exec("insert into documents (source, sha256, filename, mime, size, path) values ('upload','x','a.pdf','application/pdf',1,'docs/1.pdf')");
  const id = insertOrder(db, { documentId: 1, customerId: 1, poNumber: '7781', shipDate: '2026-12-05' }, [
    { rawText: 'gloves', qty: 3, sku: 'HLF-1001', matchSource: 'sku' },
    { rawText: '=cmd|calc', qty: 1, sku: 'HLF-2001', matchSource: 'sku' },
  ]);
  db.prepare("update orders set status='approved' where id=?").run(id);
  return id;
}

type Reply = { status: number; body?: unknown } | Error;
function qboFetch(replies: Reply[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = replies.shift();
    if (!r) throw new Error('unexpected call ' + String(url));
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  };
  return { fn: fn as typeof fetch, calls };
}

const tokenReply = { status: 200, body: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 } };
async function connect(f: ReturnType<typeof qboFetch>) {
  await exchangeCode(db, config, 'code', '4620816365', f.fn);
}

beforeEach(() => {
  db = openDb(':memory:');
});

describe('token encryption', () => {
  it('round-trips and detects tampering', () => {
    const c = encrypt(KEY, 'secret');
    expect(decrypt(KEY, c)).toBe('secret');
    const b = Buffer.from(c, 'base64');
    b.writeUInt8(b.readUInt8(b.length - 1) ^ 1, b.length - 1);
    expect(() => decrypt(KEY, b.toString('base64'))).toThrow();
  });

  it('never stores tokens in plain text', async () => {
    const f = qboFetch([tokenReply]);
    await connect(f);
    const row = db.prepare("select ciphertext from connector_tokens").get() as { ciphertext: string };
    expect(row.ciphertext).not.toContain('rt-1');
  });
});

describe('CSV export', () => {
  it('writes one row per line with catalogue prices and neutralised formulas', () => {
    const id = seed();
    const rows = parseCsv(exportOrdersCsv(db));
    expect(rows[0]).toContain('sku');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual([String(id), '7781', 'Bistro 21', '58', '2026-12-05', '12 Main St', '1', 'HLF-1001', '11', 'Nitrile gloves L', '3', 'bx', '8.99', '26.97']);
    expect(rows[2]![9]).toBe('Towel, roll');
  });

  it('posts through the CSV connector by default', async () => {
    const id = seed();
    await postOrderJob({ db, config }, id);
    expect(getOrder(db, id)).toMatchObject({ status: 'posted', external_id: `csv-${id}` });
  });
});

describe('QuickBooks Online', () => {
  it('creates an Estimate with requestid = the order idempotency key', async () => {
    const id = seed();
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply, { status: 200, body: { Estimate: { Id: '145' } } }]);
    await connect(f);
    await postOrderJob({ db, config, fetch: f.fn }, id);
    const order = getOrder(db, id)!;
    expect(order).toMatchObject({ status: 'posted', external_id: '145' });
    expect(order.external_url).toContain('sandbox.qbo.intuit.com/app/estimate?txnId=145');
    const post = f.calls[1]!;
    expect(post.url).toContain('/v3/company/4620816365/estimate?');
    expect(post.url).toContain(`requestid=${order.idempotency_key}`);
    const body = JSON.parse(String(post.init.body));
    expect(body.CustomerRef).toEqual({ value: '58' });
    expect(body.Line[0].SalesItemLineDetail).toEqual({ ItemRef: { value: '11' }, Qty: 3, UnitPrice: 8.99 });
    expect((post.init.headers as Record<string, string>).authorization).toBe('Bearer at-1');
  });

  it('creates an Invoice when that is the chosen record', async () => {
    const id = seed();
    setSetting(db, 'connector', 'qbo');
    setSetting(db, 'qbo_record', 'invoice');
    const f = qboFetch([tokenReply, { status: 200, body: { Invoice: { Id: '9' } } }]);
    await connect(f);
    await postOrderJob({ db, config, fetch: f.fn }, id);
    expect(f.calls[1]!.url).toContain('/invoice?');
  });

  it('retries after a timeout with the same requestid', async () => {
    const id = seed();
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply, new DOMException('timeout', 'TimeoutError') as unknown as Error, { status: 200, body: { Estimate: { Id: '7' } } }]);
    await connect(f);
    await expect(postOrderJob({ db, config, fetch: f.fn }, id)).rejects.toThrow();
    expect(getOrder(db, id)!.status).toBe('post_failed');
    await postOrderJob({ db, config, fetch: f.fn }, id);
    const ids = f.calls.slice(1).map((c) => new URL(c.url).searchParams.get('requestid'));
    expect(ids[0]).toBe(ids[1]);
    expect(getOrder(db, id)!.status).toBe('posted');
  });

  it('refreshes an expired access token once', async () => {
    const id = seed();
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply, { status: 401 }, { status: 200, body: { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 } }, { status: 200, body: { Estimate: { Id: '3' } } }]);
    await connect(f);
    await postOrderJob({ db, config, fetch: f.fn }, id);
    expect((f.calls[3]!.init.headers as Record<string, string>).authorization).toBe('Bearer at-2');
  });

  it('stops with a clear message when the connection has expired', async () => {
    const id = seed();
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply, { status: 401 }, { status: 400, body: { error: 'invalid_grant' } }]);
    await connect(f);
    await expect(postOrderJob({ db, config, fetch: f.fn }, id)).rejects.toBeInstanceOf(PermanentJobError);
    expect(getOrder(db, id)).toMatchObject({ status: 'post_failed', post_error: expect.stringMatching(/Reconnect QuickBooks/) });
  });

  it('refuses to post items that are not linked to QuickBooks', async () => {
    const id = seed(false);
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply]);
    await connect(f);
    await expect(postOrderJob({ db, config, fetch: f.fn }, id)).rejects.toBeInstanceOf(PermanentJobError);
    expect(getOrder(db, id)!.post_error).toMatch(/not linked to QuickBooks/);
    expect(f.calls).toHaveLength(1);
  });

  it('does nothing for an order that is already posted', async () => {
    const id = seed();
    db.prepare("update orders set status='posted' where id=?").run(id);
    const f = qboFetch([]);
    await postOrderJob({ db, config, fetch: f.fn }, id);
    expect(f.calls).toHaveLength(0);
  });

  it('syncs items and customers, linking existing ones', async () => {
    importCatalogueCsv(db, 'sku,name,unit,price\nHLF-1001,Nitrile gloves L,bx,8.99\n');
    const f = qboFetch([
      tokenReply,
      { status: 200, body: { QueryResponse: { Item: [{ Id: '11', Name: 'Nitrile gloves L', Sku: 'HLF-1001', UnitPrice: 9.1 }, { Id: '20', Name: 'Ice scoop', UnitPrice: 4 }] } } },
      { status: 200, body: { QueryResponse: { Customer: [{ Id: '58', DisplayName: 'Bistro 21', PrimaryEmailAddr: { Address: 'Dana@Bistro21.test' } }] } } },
    ]);
    await connect(f);
    const qbo = qboConnector(db, config, f.fn);
    expect(await qbo.syncCatalogue!()).toEqual({ inserted: 1, updated: 1 });
    expect(await qbo.syncCustomers!()).toEqual({ inserted: 1, updated: 0 });
    expect(db.prepare("select external_id, price_cents from catalogue_items where sku='HLF-1001'").get()).toMatchObject({ external_id: '11', price_cents: 910 });
    expect(db.prepare("select customer_id from customer_contacts where email='dana@bistro21.test'").get()).toBeTruthy();
  });
});

describe('after a failed send', () => {
  it('a definitely refused send can be edited, which sends it back for approval with a new send key', async () => {
    const id = seed(false);
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply]);
    await connect(f);
    await expect(postOrderJob({ db, config, fetch: f.fn }, id)).rejects.toBeInstanceOf(PermanentJobError);
    const before = getOrder(db, id)!;
    expect(before).toMatchObject({ status: 'post_failed', post_uncertain: 0 });
    db.exec("insert into users (id, email, name, password_hash, role) values (1, 'r@x.test', 'R', 'x', 'reviewer')");
    updateOrder(db, 1, id, { poNumber: '4471-B' });
    const after = getOrder(db, id)!;
    expect(after.status).toBe('review');
    expect(after.idempotency_key).not.toBe(before.idempotency_key);
  });

  it('a send with an unknown outcome cannot be edited, only re-sent or rejected', async () => {
    const id = seed();
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply, new DOMException('timeout', 'TimeoutError') as unknown as Error]);
    await connect(f);
    await expect(postOrderJob({ db, config, fetch: f.fn }, id)).rejects.toThrow();
    expect(getOrder(db, id)).toMatchObject({ status: 'post_failed', post_uncertain: 1 });
    db.exec("insert into users (id, email, name, password_hash, role) values (1, 'r@x.test', 'R', 'x', 'reviewer')");
    expect(() => updateOrder(db, 1, id, { poNumber: 'X' })).toThrow(/may have reached/);
    expect(rejectOrder(db, 1, id, 'handled in QuickBooks').status).toBe('rejected');
  });
});

describe('QuickBooks catalogue data', () => {
  it('does not overwrite a price with $0 when QuickBooks has none, and leaves new units empty', async () => {
    importCatalogueCsv(db, 'sku,name,unit,price\nHLF-1001,Nitrile gloves L,bx,8.99\n');
    const f = qboFetch([tokenReply, { status: 200, body: { QueryResponse: { Item: [{ Id: '11', Name: 'Nitrile gloves L', Sku: 'HLF-1001' }, { Id: '30', Name: 'Ice', Sku: 'ICE-1' }] } } }]);
    await connect(f);
    await qboConnector(db, config, f.fn).syncCatalogue!();
    expect(db.prepare("select price_cents, unit from catalogue_items where sku='HLF-1001'").get()).toMatchObject({ price_cents: 899, unit: 'bx' });
    expect(db.prepare("select price_cents, unit from catalogue_items where sku='ICE-1'").get()).toMatchObject({ price_cents: 0, unit: '' });
  });

  it('refuses to send a line with no price instead of posting $0', async () => {
    const id = seed();
    db.prepare("update catalogue_items set price_cents = 0 where sku = 'HLF-2001'").run();
    setSetting(db, 'connector', 'qbo');
    const f = qboFetch([tokenReply]);
    await connect(f);
    await expect(postOrderJob({ db, config, fetch: f.fn }, id)).rejects.toBeInstanceOf(PermanentJobError);
    expect(getOrder(db, id)!.post_error).toMatch(/no price/);
    expect(f.calls).toHaveLength(1);
  });
});
