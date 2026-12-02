import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb, setSetting, type Db } from '../src/db/index.js';
import type { AiClient, AiRequest } from '../src/ai/index.js';
import { AiOutputError, AiUnavailableError } from '../src/ai/index.js';
import { importCatalogueCsv } from '../src/catalogue/repo.js';
import { importCustomersCsv } from '../src/customers/repo.js';
import { storeDocument } from '../src/intake/store.js';
import { processDocument } from '../src/pipeline/process.js';
import { matchLine, normaliseText, isVague } from '../src/pipeline/match.js';
import { getLines, getOrder } from '../src/orders/repo.js';
import { approveOrder, updateLine, ActionRefused } from '../src/orders/actions.js';

const CATALOGUE = `sku,name,description,unit,price
HLF-1001,Nitrile gloves L,Powder-free blue 100/box,bx,8.99
HLF-1002,Nitrile gloves M,Powder-free blue 100/box,bx,8.99
HLF-2001,Paper towel roll,8in x 600ft,cs,42.00
HLF-3001,Fryer oil,Soybean 35 lb jug,ea,38.50
`;

type Script = { extract?: unknown | Error; choose?: (req: AiRequest<unknown>) => unknown };

function scriptedAi(s: Script) {
  const calls: string[] = [];
  const ai: AiClient = {
    models: { text: 't', vision: 'v' },
    async json<T>(req: AiRequest<T>): Promise<T> {
      calls.push(req.schemaName);
      if (req.schemaName === 'ExtractedOrders') {
        if (s.extract instanceof Error) throw s.extract;
        return req.schema.parse(s.extract);
      }
      return req.schema.parse(s.choose ? s.choose(req as AiRequest<unknown>) : { sku: null });
    },
  };
  return { ai, calls };
}

let db: Db;
let dir: string;
const today = () => '2026-12-02';

function doc(text = 'order text', sender = 'dana@bistro21.test') {
  return storeDocument(db, dir, { source: 'imap', filename: 'email.txt', bytes: Buffer.from(text + Math.random()), sender, type: { mime: 'text/plain', ext: '.txt' } }).document.id;
}

beforeEach(() => {
  db = openDb(':memory:');
  dir = mkdtempSync(join(tmpdir(), 'po-pipe-'));
  importCatalogueCsv(db, CATALOGUE);
  importCustomersCsv(db, 'name,email,ship_to\nBistro 21,dana@bistro21.test,12 Main St Portland OR\n');
  db.exec("insert into users (id, email, name, password_hash, role) values (1, 'o@x.test', 'O', 'x', 'owner'), (2, 'r@x.test', 'R', 'x', 'reviewer')");
});

const order = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ isOrder: true, orders: [{ poNumber: '7781', shipDate: '2026-12-05', lines, ...extra }] });

describe('matchLine', () => {
  it('matches a SKU regardless of case, spaces and dashes', async () => {
    expect(await matchLine(db, null, null, { rawText: 'gloves', sku: ' hlf1001 ' })).toMatchObject({ sku: 'HLF-1001', source: 'sku' });
  });

  it('rejects an AI answer that is not on the shortlist', async () => {
    const { ai } = scriptedAi({ choose: () => ({ sku: 'HLF-9999' }) });
    const m = await matchLine(db, ai, null, { rawText: 'nitrile gloves large' });
    expect(m.sku).toBeNull();
    expect(m.candidates).toContain('HLF-1001');
  });

  it('accepts an AI answer from the shortlist', async () => {
    const { ai } = scriptedAi({ choose: () => ({ sku: 'HLF-1001' }) });
    expect(await matchLine(db, ai, null, { rawText: 'nitrile gloves large' })).toMatchObject({ sku: 'HLF-1001', source: 'ai' });
  });

  it('strips a leading quantity when remembering wording', () => {
    expect(normaliseText('2 cs Paper Towels!')).toBe('paper towels');
  });
});

describe('processDocument', () => {
  it('creates a clean order that waits for review when auto-post is off', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'HLF-1001 gloves L', sku: 'HLF-1001', quantity: 3, unit: 'bx', unitPrice: 8.99 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    const o = getOrder(db, id!)!;
    expect(o).toMatchObject({ status: 'review', po_number: '7781', ship_to: '12 Main St Portland OR', flags: [] });
    expect(getLines(db, id!)[0]).toMatchObject({ sku: 'HLF-1001', match_source: 'sku', flags: [] });
    expect((db.prepare("select count(*) n from jobs where type='post_order'").get() as { n: number }).n).toBe(0);
  });

  it('auto-approves and queues posting for a clean order when auto-post is on', async () => {
    setSetting(db, 'auto_post', 'true');
    const { ai } = scriptedAi({ extract: order([{ rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 3 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getOrder(db, id!)!.status).toBe('approved');
    expect((db.prepare("select count(*) n from jobs where type='post_order'").get() as { n: number }).n).toBe(1);
  });

  it('never auto-posts a flagged order (an AI match needs a person the first time)', async () => {
    setSetting(db, 'auto_post', 'true');
    const { ai } = scriptedAi({ extract: order([{ rawText: 'gloves large nitrile', quantity: 3 }]), choose: () => ({ sku: 'HLF-1001' }) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getOrder(db, id!)!.status).toBe('review');
    expect(getLines(db, id!)[0]!.flags.map((f) => f.code)).toEqual(['ai_match']);
  });

  it('flags price, unit and unknown product problems', async () => {
    const { ai } = scriptedAi({
      extract: order([
        { rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 2, unit: 'cs' },
        { rawText: 'HLF-2001', sku: 'HLF-2001', quantity: 1, unitPrice: 50 },
        { rawText: 'same as last week', quantity: 1 },
      ]),
    });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getLines(db, id!).map((l) => l.flags.map((f) => f.code))).toEqual([['unit_mismatch'], ['price_mismatch'], ['unknown_product']]);
  });

  it('flags a PO number this customer already sent', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 1 }]) });
    await processDocument({ db, dataDir: dir, ai, today }, doc('first'));
    const [second] = await processDocument({ db, dataDir: dir, ai, today }, doc('second'));
    expect(getOrder(db, second!)!.flags.map((f) => f.code)).toContain('duplicate_po');
  });

  it('marks unknown senders and missing details', async () => {
    const { ai } = scriptedAi({ extract: { isOrder: true, orders: [{ lines: [{ rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 1 }] }] } });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc('x', 'stranger@gmail.com'));
    expect(getOrder(db, id!)!.flags.map((f) => f.code)).toEqual(['unknown_customer', 'missing_ship_to', 'missing_ship_date']);
  });

  it('marks a non-order as not_order and creates nothing', async () => {
    const { ai } = scriptedAi({ extract: { isOrder: false, orders: [] } });
    const id = doc();
    expect(await processDocument({ db, dataDir: dir, ai, today }, id)).toEqual([]);
    expect((db.prepare('select status from documents where id=?').get(id) as { status: string }).status).toBe('not_order');
  });

  it('creates an empty "unreadable" order when the AI reply is unusable', async () => {
    const { ai } = scriptedAi({ extract: new AiOutputError('bad') });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getOrder(db, id!)!.flags.map((f) => f.code)).toContain('unreadable');
  });

  it('rethrows an AI outage so the job is retried, and does not duplicate orders on retry', async () => {
    const id = doc();
    const down = scriptedAi({ extract: new AiUnavailableError('down') });
    await expect(processDocument({ db, dataDir: dir, ai: down.ai, today }, id)).rejects.toBeInstanceOf(AiUnavailableError);
    const up = scriptedAi({ extract: order([{ rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 1 }]) });
    const first = await processDocument({ db, dataDir: dir, ai: up.ai, today }, id);
    const again = await processDocument({ db, dataDir: dir, ai: up.ai, today }, id);
    expect(again).toEqual(first);
    expect((db.prepare('select count(*) n from orders').get() as { n: number }).n).toBe(1);
  });

  it('fails the document with a clear message when no AI is configured', async () => {
    const id = doc();
    await processDocument({ db, dataDir: dir, ai: null, today }, id);
    expect((db.prepare('select status, error from documents where id=?').get(id) as { status: string; error: string })).toMatchObject({ status: 'failed', error: expect.stringMatching(/AI provider/) });
  });
});

describe('learning from people', () => {
  it('remembers a correction, so the next order from that customer matches without the AI', async () => {
    const first = scriptedAi({ extract: order([{ rawText: 'blue gloves big', quantity: 2 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai: first.ai, today }, doc('one'));
    const line = getLines(db, id!)[0]!;
    updateLine(db, 1, id!, line.id, { sku: 'HLF-1001' });

    const second = scriptedAi({ extract: order([{ rawText: '5 blue gloves big', quantity: 5 }], { poNumber: '7790' }), choose: () => ({ sku: 'HLF-1002' }) });
    const [id2] = await processDocument({ db, dataDir: dir, ai: second.ai, today }, doc('two'));
    expect(getLines(db, id2!)[0]).toMatchObject({ sku: 'HLF-1001', match_source: 'alias' });
    expect(second.calls).not.toContain('Choice');
  });

  it('approving an AI match saves it as an alias', async () => {
    const first = scriptedAi({ extract: order([{ rawText: 'towels 600ft', quantity: 1, unit: 'cs' }]), choose: () => ({ sku: 'HLF-2001' }) });
    const [id] = await processDocument({ db, dataDir: dir, ai: first.ai, today }, doc('one'));
    approveOrder(db, { id: 1, role: 'reviewer' }, id!);
    const n = db.prepare("select count(*) n from customer_aliases where sku='HLF-2001'").get() as { n: number };
    expect(n.n).toBe(1);
  });

  it('will not approve while a line has no product, even for the owner', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'mystery item', quantity: 1 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(() => approveOrder(db, { id: 1, role: 'reviewer' }, id!)).toThrow(ActionRefused);
    expect(() => approveOrder(db, { id: 1, role: 'owner' }, id!, { reason: 'trust me' })).toThrow(/catalogue product/);
  });

  it('lets the owner override a price problem with a reason', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 1, unit: 'cs' }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(() => approveOrder(db, { id: 2, role: 'reviewer' }, id!, { reason: 'ok' })).toThrow(/owner/);
    expect(approveOrder(db, { id: 1, role: 'owner' }, id!, { reason: 'customer confirmed by phone' }).status).toBe('approved');
  });
});

describe('AI outages during matching', () => {
  it('retries the document instead of turning an outage into "unknown product"', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'gloves large nitrile', quantity: 3 }]), choose: () => { throw new AiUnavailableError('429'); } });
    const id = doc();
    await expect(processDocument({ db, dataDir: dir, ai, today }, id)).rejects.toBeInstanceOf(AiUnavailableError);
    expect((db.prepare('select count(*) n from orders').get() as { n: number }).n).toBe(0);
    expect((db.prepare('select status from documents where id=?').get(id) as { status: string }).status).toBe('queued');
  });

  it('still treats an unusable chooser answer as "no match"', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'gloves large nitrile', quantity: 3 }]), choose: () => { throw new AiOutputError('bad'); } });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getLines(db, id!)[0]!.flags.map((f) => f.code)).toEqual(['unknown_product']);
  });
});

describe('documents with several orders', () => {
  it('saves nothing if the AI fails part-way, then saves every order on retry', async () => {
    const two = { isOrder: true, orders: [
      { poNumber: 'A1', shipDate: '2026-12-05', lines: [{ rawText: 'HLF-1001', sku: 'HLF-1001', quantity: 1 }] },
      { poNumber: 'B2', shipDate: '2026-12-05', lines: [{ rawText: 'towels 600ft', quantity: 2 }] },
    ] };
    const id = doc();
    const flaky = scriptedAi({ extract: two, choose: () => { throw new AiUnavailableError('429'); } });
    await expect(processDocument({ db, dataDir: dir, ai: flaky.ai, today }, id)).rejects.toBeInstanceOf(AiUnavailableError);
    expect((db.prepare('select count(*) n from orders').get() as { n: number }).n).toBe(0);
    const ok = scriptedAi({ extract: two, choose: () => ({ sku: 'HLF-2001' }) });
    const ids = await processDocument({ db, dataDir: dir, ai: ok.ai, today }, id);
    expect(ids.map((i) => getOrder(db, i)!.po_number)).toEqual(['A1', 'B2']);
    expect((db.prepare('select status from documents where id=?').get(id) as { status: string }).status).toBe('done');
  });

  it('finishes a run that was cut off after saving (flags worked out, document done)', async () => {
    const id = doc();
    const { ai } = scriptedAi({ extract: order([{ rawText: 'mystery', quantity: 1 }]) });
    await processDocument({ db, dataDir: dir, ai, today }, id);
    db.prepare("update orders set flags='[]'").run();
    db.prepare("update order_lines set flags='[]'").run();
    db.prepare("update documents set status='queued' where id=?").run(id);
    const [oid] = await processDocument({ db, dataDir: dir, ai, today }, id);
    expect(getLines(db, oid!)[0]!.flags.map((f) => f.code)).toEqual(['unknown_product']);
    expect((db.prepare('select status from documents where id=?').get(id) as { status: string }).status).toBe('done');
  });
});

describe('what gets learned', () => {
  it('never learns vague wording like "same as last week" or a single word', () => {
    expect(isVague('same as last week')).toBe(true);
    expect(isVague('the usual')).toBe(true);
    expect(isVague('gloves')).toBe(true);
    expect(isVague('towels 600ft')).toBe(false);
    expect(isVague('blue gloves big')).toBe(false);
  });

  it('a correction of "same as last week" does not make next week match silently', async () => {
    const first = scriptedAi({ extract: order([{ rawText: 'same as last week', quantity: 1 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai: first.ai, today }, doc('one'));
    updateLine(db, 1, id!, getLines(db, id!)[0]!.id, { sku: 'HLF-1001' });
    const second = scriptedAi({ extract: order([{ rawText: 'same as last week', quantity: 1 }], { poNumber: '9' }) });
    const [id2] = await processDocument({ db, dataDir: dir, ai: second.ai, today }, doc('two'));
    expect(getLines(db, id2!)[0]!.sku).toBeNull();
  });

  it('an approved AI guess is remembered but still flagged until a person confirms it again', async () => {
    setSetting(db, 'auto_post', 'true');
    const first = scriptedAi({ extract: order([{ rawText: 'towels 600ft', quantity: 1, unit: 'cs' }]), choose: () => ({ sku: 'HLF-2001' }) });
    const [id] = await processDocument({ db, dataDir: dir, ai: first.ai, today }, doc('one'));
    approveOrder(db, { id: 1, role: 'reviewer' }, id!);
    const second = scriptedAi({ extract: order([{ rawText: 'towels 600ft', quantity: 2, unit: 'cs' }], { poNumber: '9' }) });
    const [id2] = await processDocument({ db, dataDir: dir, ai: second.ai, today }, doc('two'));
    expect(getLines(db, id2!)[0]!.flags.map((f) => f.code)).toEqual(['learned_match']);
    expect(getOrder(db, id2!)!.status).toBe('review');
    approveOrder(db, { id: 1, role: 'reviewer' }, id2!);
    const third = scriptedAi({ extract: order([{ rawText: 'towels 600ft', quantity: 3, unit: 'cs' }], { poNumber: '10' }) });
    const [id3] = await processDocument({ db, dataDir: dir, ai: third.ai, today }, doc('three'));
    expect(getLines(db, id3!)[0]!.flags).toEqual([]);
  });
});

describe('catalogue data problems', () => {
  it('warns when a SKU matches but the description is about something else', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: '1001 cocktail napkins white', sku: 'HLF-1001', quantity: 2 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getLines(db, id!)[0]!.flags.map((f) => f.code)).toEqual(['sku_description']);
  });

  it('does not warn when the description agrees with the SKU', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'HLF-1001 Nitrile gloves L, powder-free blue', sku: 'HLF-1001', quantity: 2 }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getLines(db, id!)[0]!.flags).toEqual([]);
  });

  it('warns about a product with no catalogue price, and skips the unit check when the unit is unknown', async () => {
    db.prepare("update catalogue_items set price_cents = 0, unit = '' where sku = 'HLF-3001'").run();
    const { ai } = scriptedAi({ extract: order([{ rawText: 'HLF-3001 fryer oil', sku: 'HLF-3001', quantity: 2, unit: 'cs' }]) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    expect(getLines(db, id!)[0]!.flags.map((f) => f.code)).toEqual(['no_price']);
  });
});

describe('confirming a suggestion', () => {
  it('picking the product the AI already suggested confirms it', async () => {
    const { ai } = scriptedAi({ extract: order([{ rawText: 'gloves large nitrile', quantity: 3, unit: 'bx' }]), choose: () => ({ sku: 'HLF-1001' }) });
    const [id] = await processDocument({ db, dataDir: dir, ai, today }, doc());
    const line = getLines(db, id!)[0]!;
    expect(line.flags.map((f) => f.code)).toEqual(['ai_match']);
    updateLine(db, 1, id!, line.id, { sku: 'HLF-1001' });
    expect(getLines(db, id!)[0]).toMatchObject({ match_source: 'manual', match_confirmed: 1, flags: [] });
  });
});
