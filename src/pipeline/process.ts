import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db/index.js';
import { getSetting, tx } from '../db/index.js';
import type { AiClient } from '../ai/index.js';
import { AiOutputError } from '../ai/index.js';
import { audit } from '../audit.js';
import { getDocument } from '../intake/store.js';
import { prepareDocument, PrepareError } from '../prepare/index.js';
import { enqueue } from '../jobs/queue.js';
import { getCustomer } from '../customers/repo.js';
import { insertOrder, setStatus, type NewLine } from '../orders/repo.js';
import { extractOrders } from './extract.js';
import { identifyCustomer } from './customer.js';
import { matchLine } from './match.js';
import { recomputeFlags } from './checks.js';

export type PipelineDeps = { db: Db; dataDir: string; ai: AiClient | null; today?: () => string };

/** A document problem a person must fix (bad file, AI not set up). Retrying will not help. */
export class DocumentFailed extends Error {}

function setDocStatus(db: Db, id: number, status: string, error: string | null = null): void {
  db.prepare('UPDATE documents SET status = ?, error = ? WHERE id = ?').run(status, error, id);
}

/**
 * Reads a stored document and turns it into orders waiting for review.
 * Transient AI outages are thrown so the job runner retries later.
 */
export async function processDocument(deps: PipelineDeps, documentId: number): Promise<number[]> {
  const { db } = deps;
  const doc = getDocument(db, documentId);
  if (!doc || doc.status === 'duplicate') return [];
  const existing = db.prepare('SELECT id FROM orders WHERE document_id = ?').all(documentId) as { id: number }[];
  if (existing.length) return existing.map((o) => o.id); // Already processed (a retried job): do not create twice.

  setDocStatus(db, documentId, 'processing');
  try {
    if (!deps.ai) throw new DocumentFailed('No AI provider is configured. Set AI_PROVIDER and AI_API_KEY in .env and press "Process again".');
    const prepared = await prepareDocument(doc.mime, readFileSync(join(deps.dataDir, doc.path)));
    const today = deps.today?.() ?? new Date().toISOString().slice(0, 10);

    let extracted;
    try {
      extracted = await extractOrders(deps.ai, prepared, { today, sender: doc.sender, subject: doc.subject });
    } catch (e) {
      if (!(e instanceof AiOutputError)) throw e;
      // The model answered but not usably: keep the document and let a person enter the order.
      const customer = identifyCustomer(db, { sender: doc.sender });
      const id = tx(db, () => insertOrder(db, { documentId, customerId: customer.customerId, extractionError: 'the AI reply was not usable' }, []));
      recomputeFlags(db, id);
      setDocStatus(db, documentId, 'done');
      return [id];
    }

    if (!extracted.isOrder || extracted.orders.length === 0) {
      setDocStatus(db, documentId, 'not_order');
      return [];
    }

    const ids: number[] = [];
    for (const o of extracted.orders) {
      const customer = identifyCustomer(db, { sender: doc.sender, customerName: o.customerName });
      const lines: NewLine[] = [];
      for (const l of o.lines) {
        const m = await matchLine(db, deps.ai, customer.customerId, l);
        lines.push({
          rawText: l.rawText,
          rawCode: l.customerCode ?? l.sku ?? null,
          qty: l.quantity,
          unit: l.unit ?? null,
          unitPriceCents: l.unitPrice != null ? Math.round(l.unitPrice * 100) : null,
          sku: m.sku,
          matchSource: m.source,
          candidates: m.candidates,
        });
      }
      const shipTo = o.shipTo ?? (customer.customerId ? getCustomer(db, customer.customerId)?.ship_to : null) ?? null;
      const id = tx(db, () =>
        insertOrder(
          db,
          { documentId, customerId: customer.customerId, customerNameRaw: o.customerName, poNumber: o.poNumber, shipDate: o.shipDate, shipTo, notes: o.notes },
          lines,
        ),
      );
      ids.push(id);
    }

    for (const id of ids) {
      const { order, lines } = recomputeFlags(db, id);
      const clean = order.flags.length === 0 && lines.every((l) => l.flags.length === 0);
      audit(db, null, 'order.created', 'order', id, { documentId, clean });
      if (clean && getSetting(db, 'auto_post') === 'true') {
        setStatus(db, id, 'approved');
        audit(db, null, 'order.auto_approved', 'order', id);
        enqueue(db, 'post_order', { orderId: id });
      }
    }
    setDocStatus(db, documentId, 'done');
    return ids;
  } catch (e) {
    if (e instanceof DocumentFailed || e instanceof PrepareError) {
      setDocStatus(db, documentId, 'failed', e.message);
      return [];
    }
    setDocStatus(db, documentId, 'queued', `Waiting to retry: ${(e as Error).message}`);
    throw e;
  }
}

