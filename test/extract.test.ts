import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { extractOrders, ExtractedSchema } from '../src/pipeline/extract.js';
import { identifyCustomer } from '../src/pipeline/customer.js';
import { importCustomersCsv } from '../src/customers/repo.js';
import type { AiClient, AiRequest } from '../src/ai/index.js';

/** A fake AI that returns a fixed answer, validated with the real schema like the real client does. */
function fakeAi(answer: unknown) {
  const requests: AiRequest<unknown>[] = [];
  const ai: AiClient = {
    models: { text: 't', vision: 'v' },
    async json<T>(req: AiRequest<T>): Promise<T> {
      requests.push(req as AiRequest<unknown>);
      return req.schema.parse(answer);
    },
  };
  return { ai, requests };
}

const ctx = { today: '2026-12-02', sender: 'dana@bistro21.test', subject: 'PO 7781' };

describe('ExtractedSchema', () => {
  it('turns nulls from the model into missing values', () => {
    const v = ExtractedSchema.parse({ isOrder: true, orders: [{ poNumber: null, shipDate: null, lines: [{ rawText: 'x', quantity: 2, unit: null, unitPrice: null }] }] });
    expect(v.orders[0]!.poNumber).toBeUndefined();
    expect(v.orders[0]!.lines[0]!.unit).toBeUndefined();
  });

  it('rejects zero or negative quantities and impossible dates', () => {
    expect(() => ExtractedSchema.parse({ isOrder: true, orders: [{ lines: [{ rawText: 'x', quantity: 0 }] }] })).toThrow();
    expect(() => ExtractedSchema.parse({ isOrder: true, orders: [{ shipDate: '2026-13-40', lines: [{ rawText: 'x', quantity: 1 }] }] })).toThrow();
  });

  it('accepts quantities written as strings like "3"', () => {
    const v = ExtractedSchema.parse({ isOrder: true, orders: [{ lines: [{ rawText: 'x', quantity: '3', unitPrice: '$8.99' }] }] });
    expect(v.orders[0]!.lines[0]).toMatchObject({ quantity: 3, unitPrice: 8.99 });
  });
});

describe('extractOrders', () => {
  it('returns isOrder=false for a non-order', async () => {
    const { ai } = fakeAi({ isOrder: false, orders: [] });
    const out = await extractOrders(ai, { kind: 'text', text: 'Thanks for lunch!', images: [] }, ctx);
    expect(out.isOrder).toBe(false);
  });

  it('returns several orders from one document', async () => {
    const { ai } = fakeAi({ isOrder: true, orders: [{ poNumber: 'A', lines: [{ rawText: 'x', quantity: 1 }] }, { poNumber: 'B', lines: [{ rawText: 'y', quantity: 2 }] }] });
    const out = await extractOrders(ai, { kind: 'text', text: '...', images: [] }, ctx);
    expect(out.orders.map((o) => o.poNumber)).toEqual(['A', 'B']);
  });

  it('uses the vision model only when there are images, and gives the model today and the sender', async () => {
    const { ai, requests } = fakeAi({ isOrder: true, orders: [] });
    await extractOrders(ai, { kind: 'pdf_scan', text: '', images: [{ mime: 'image/jpeg', base64: 'AA' }] }, ctx);
    await extractOrders(ai, { kind: 'text', text: 'hi', images: [] }, ctx);
    expect(requests[0]!.vision).toBe(true);
    expect(requests[1]!.vision).toBe(false);
    expect(requests[1]!.text).toContain('2026-12-02');
    expect(requests[1]!.text).toContain('dana@bistro21.test');
  });
});

describe('identifyCustomer', () => {
  const db = openDb(':memory:');
  importCustomersCsv(db, 'name,email,ship_to\nBistro 21,dana@bistro21.test,12 Main St\nHarbor Grill,orders@harborgrill.test,\n');

  it('matches by sender email first', () => {
    expect(identifyCustomer(db, { sender: 'Dana@Bistro21.test', customerName: 'Harbor Grill' })).toMatchObject({ source: 'email' });
  });

  it('falls back to an exact name, then to the sender domain', () => {
    expect(identifyCustomer(db, { sender: 'x@other.test', customerName: 'harbor grill' })).toMatchObject({ source: 'name' });
    expect(identifyCustomer(db, { sender: 'newbuyer@harborgrill.test' })).toMatchObject({ source: 'domain' });
  });

  it('does not guess from free-mail domains or unknown names', () => {
    expect(identifyCustomer(db, { sender: 'someone@gmail.com', customerName: 'Unknown Cafe' })).toEqual({ customerId: null, source: null });
  });
});
