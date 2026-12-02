import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import type { Db } from '../db/index.js';
import { tx } from '../db/index.js';
import { requireUser } from '../auth/middleware.js';
import { audit } from '../audit.js';
import { body, HttpError, idParam } from '../http.js';
import { enqueue, enqueuePostOnce } from '../jobs/queue.js';
import { getItemBySku, type CatalogueItem } from '../catalogue/repo.js';
import { getCustomer } from '../customers/repo.js';
import { getDocument } from '../intake/store.js';
import { exportNewOrdersCsv, exportOrdersCsv } from '../connectors/csv.js';
import { getLines, getOrder } from './repo.js';
import { ActionRefused, addLine, approveOrder, deleteLine, rejectOrder, updateLine, updateOrder } from './actions.js';

export const orderRoutes = new Hono<AppEnv>();

const STATUSES = ['review', 'approved', 'posting', 'posted', 'post_failed', 'rejected'] as const;
const PAGE = 25;

function refused<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ActionRefused) throw new HttpError(e.status, e.message);
    throw e;
  }
}

function orderDetail(db: Db, id: number) {
  const order = getOrder(db, id);
  if (!order) throw new HttpError(404, 'Order not found');
  const itemCache = new Map<string, CatalogueItem | null>();
  const item = (sku: string | null) => {
    if (!sku) return null;
    if (!itemCache.has(sku)) itemCache.set(sku, getItemBySku(db, sku));
    return itemCache.get(sku) ?? null;
  };
  const lines = getLines(db, id).map((l) => ({
    ...l,
    item: item(l.sku),
    candidateItems: l.candidates.map(item).filter(Boolean),
  }));
  const doc = getDocument(db, order.document_id);
  return {
    order,
    lines,
    customer: order.customer_id ? getCustomer(db, order.customer_id) : null,
    document: doc && { id: doc.id, filename: doc.filename, mime: doc.mime, sender: doc.sender, subject: doc.subject, source: doc.source, created_at: doc.created_at },
  };
}

orderRoutes.get('/orders', requireUser(), (c) => {
  const { db } = c.var.deps;
  const status = c.req.query('status');
  const q = c.req.query('q')?.trim();
  const page = Math.max(1, Number(c.req.query('page')) || 1);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (status) {
    const list = status.split(',').filter((s): s is (typeof STATUSES)[number] => (STATUSES as readonly string[]).includes(s));
    if (!list.length) throw new HttpError(400, 'Unknown status');
    where.push(`o.status IN (${list.map(() => '?').join(',')})`);
    params.push(...list);
  }
  if (q) {
    where.push("(o.po_number LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR o.customer_name_raw LIKE ? ESCAPE '\\')");
    const like = `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT o.id, o.status, o.po_number, o.ship_date, o.created_at, o.updated_at, o.flags, o.post_error, o.external_url,
              coalesce(c.name, o.customer_name_raw) AS customer, d.filename, d.sender,
              (SELECT count(*) FROM order_lines l WHERE l.order_id = o.id) AS line_count,
              (SELECT group_concat(l.flags, '|') FROM order_lines l WHERE l.order_id = o.id) AS line_flags
       FROM orders o LEFT JOIN customers c ON c.id = o.customer_id JOIN documents d ON d.id = o.document_id
       ${whereSql} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, PAGE, (page - 1) * PAGE) as Record<string, unknown>[];
  const total = (db.prepare(`SELECT count(*) AS n FROM orders o LEFT JOIN customers c ON c.id = o.customer_id ${whereSql}`).get(...params) as { n: number }).n;
  const counts = Object.fromEntries(
    (db.prepare('SELECT status, count(*) AS n FROM orders GROUP BY status').all() as { status: string; n: number }[]).map((r) => [r.status, r.n]),
  );
  const orders = rows.map((r) => {
    const flags = [
      ...(JSON.parse(String(r.flags)) as { severity: string }[]),
      ...String(r.line_flags ?? '')
        .split('|')
        .filter(Boolean)
        .flatMap((f) => JSON.parse(f) as { severity: string }[]),
    ];
    const { flags: _f, line_flags: _l, ...rest } = r;
    return { ...rest, errors: flags.filter((f) => f.severity === 'error').length, warnings: flags.filter((f) => f.severity === 'warning').length };
  });
  return c.json({ orders, total, page, pageSize: PAGE, counts });
});

orderRoutes.get('/orders/:id', requireUser(), (c) => c.json(orderDetail(c.var.deps.db, idParam(c.req.param('id')))));

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(v + 'T00:00:00Z')), 'not a real date');
const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === '' ? null : v));

orderRoutes.patch('/orders/:id', requireUser(), async (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const p = await body(
    c,
    z.object({ customerId: z.number().int().positive().nullable().optional(), poNumber: optStr(60), shipDate: isoDate.nullable().optional(), shipTo: optStr(500) }),
  );
  refused(() => updateOrder(db, c.var.user.id, id, p));
  return c.json(orderDetail(db, id));
});

const linePatch = z.object({
  sku: z.string().trim().min(1).max(100).nullable().optional(),
  qty: z.number().positive().max(1_000_000).optional(),
  unit: optStr(20),
  unitPriceCents: z.number().int().nonnegative().nullable().optional(),
});

orderRoutes.patch('/orders/:id/lines/:lineId', requireUser(), async (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const p = await body(c, linePatch);
  refused(() => updateLine(db, c.var.user.id, id, idParam(c.req.param('lineId')), p));
  return c.json(orderDetail(db, id));
});

orderRoutes.post('/orders/:id/lines', requireUser(), async (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const p = await body(c, z.object({ sku: z.string().trim().min(1).max(100), qty: z.number().positive().max(1_000_000), unit: optStr(20) }));
  refused(() => addLine(db, c.var.user.id, id, p));
  return c.json(orderDetail(db, id), 201);
});

orderRoutes.delete('/orders/:id/lines/:lineId', requireUser(), (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  refused(() => deleteLine(db, c.var.user.id, id, idParam(c.req.param('lineId'))));
  return c.json(orderDetail(db, id));
});

orderRoutes.post('/orders/:id/approve', requireUser(), async (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const p = await body(c, z.object({ override: z.object({ reason: z.string().trim().min(3).max(500) }).optional() }));
  refused(() => approveOrder(db, c.var.user, id, p.override));
  enqueuePostOnce(db, id);
  return c.json(orderDetail(db, id));
});

orderRoutes.post('/orders/:id/reject', requireUser(), async (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const p = await body(c, z.object({ reason: z.string().trim().max(500).optional() }));
  refused(() => rejectOrder(db, c.var.user.id, id, p.reason));
  return c.json(orderDetail(db, id));
});

orderRoutes.post('/orders/:id/post', requireUser(), (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const order = getOrder(db, id);
  if (!order) throw new HttpError(404, 'Order not found');
  if (order.status !== 'approved' && order.status !== 'post_failed') throw new HttpError(409, 'Only approved orders, or orders that failed to send, can be sent');
  const queued = enqueuePostOnce(db, id);
  audit(db, c.var.user.id, 'order.post_requested', 'order', id, { queued });
  return c.json({ queued });
});

orderRoutes.get('/documents', requireUser(), (c) => {
  const { db } = c.var.deps;
  const status = c.req.query('status') ?? 'queued,processing,failed,not_order,duplicate';
  const list = status.split(',').filter((s) => ['queued', 'processing', 'done', 'failed', 'duplicate', 'not_order'].includes(s));
  if (!list.length) throw new HttpError(400, 'Unknown status');
  const docs = db
    .prepare(
      `SELECT id, source, sender, subject, filename, mime, status, error, duplicate_of, created_at FROM documents
       WHERE status IN (${list.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 50`,
    )
    .all(...list);
  return c.json({ documents: docs });
});

orderRoutes.post('/documents/:id/reprocess', requireUser(), (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  tx(db, () => {
    const doc = getDocument(db, id);
    if (!doc) throw new HttpError(404, 'Document not found');
    if (doc.status === 'queued' || doc.status === 'processing') throw new HttpError(409, 'This document is already being read');
    const locked = db.prepare("SELECT 1 FROM orders WHERE document_id = ? AND status NOT IN ('review', 'rejected')").get(id);
    if (locked) throw new HttpError(409, 'An order from this document was already approved, so it cannot be read again');
    db.prepare('DELETE FROM orders WHERE document_id = ?').run(id);
    // "Read anyway" on a skipped duplicate turns it into a document of its own.
    db.prepare("UPDATE documents SET status = 'queued', error = NULL, duplicate_of = NULL WHERE id = ?").run(id);
    enqueue(db, 'process_document', { documentId: id });
  });
  audit(db, c.var.user.id, 'document.reprocess', 'document', id);
  return c.json({ ok: true });
});

const isoInstant = z.iso.datetime({ offset: true });

/** Re-download any period (does not change what counts as "new"). from/to are exact times, so the
 * browser can send the start and end of the user's local day. */
orderRoutes.get('/exports/orders.csv', requireUser(), (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  for (const d of [from, to]) if (d && !isoInstant.safeParse(d).success) throw new HttpError(400, 'from/to must be ISO date-times');
  const csv = exportOrdersCsv(c.var.deps.db, { from, to });
  audit(c.var.deps.db, c.var.user.id, 'orders.export', 'order', null, { from, to });
  return c.body(csv, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="promptorders-${new Date().toISOString().slice(0, 10)}.csv"`,
  });
});

/** Orders approved since the last "new orders" download; marks them so they are not downloaded twice. */
orderRoutes.post('/exports/new', requireUser(), (c) => {
  const { csv, count } = exportNewOrdersCsv(c.var.deps.db);
  audit(c.var.deps.db, c.var.user.id, 'orders.export_new', 'order', null, { count });
  return c.body(csv, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="promptorders-new-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.csv"`,
    'x-order-count': String(count),
  });
});

orderRoutes.get('/exports/pending', requireUser(), (c) => {
  const n = c.var.deps.db.prepare("SELECT count(*) AS n FROM orders WHERE status IN ('approved', 'posting', 'posted') AND exported_at IS NULL").get() as { n: number };
  return c.json({ count: n.n });
});
