import type { Db } from '../db/index.js';
import { tx } from '../db/index.js';
import { audit } from '../audit.js';
import { getItemBySku } from '../catalogue/repo.js';
import { saveAlias } from '../pipeline/match.js';
import { recomputeFlags } from '../pipeline/checks.js';
import { getLines, getOrder, setStatus } from './repo.js';

export class ActionRefused extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const EDITABLE = new Set(['review', 'post_failed']);

function editableOrder(db: Db, orderId: number) {
  const order = getOrder(db, orderId);
  if (!order) throw new ActionRefused(404, 'Order not found');
  if (!EDITABLE.has(order.status)) throw new ActionRefused(409, `This order is ${order.status.replace('_', ' ')} and can no longer be changed`);
  return order;
}

export type LinePatch = { sku?: string | null; qty?: number; unit?: string | null; unitPriceCents?: number | null; rawText?: string };

/** A reviewer fixes a line. Choosing a product teaches PromptOrders what this customer means. */
export function updateLine(db: Db, userId: number, orderId: number, lineId: number, patch: LinePatch) {
  return tx(db, () => {
    const order = editableOrder(db, orderId);
    const line = getLines(db, orderId).find((l) => l.id === lineId);
    if (!line) throw new ActionRefused(404, 'Line not found');
    let sku = line.sku;
    let source = line.match_source;
    if (patch.sku !== undefined && patch.sku !== line.sku) {
      if (patch.sku !== null && !getItemBySku(db, patch.sku)) throw new ActionRefused(400, `${patch.sku} is not in the catalogue`);
      sku = patch.sku === null ? null : getItemBySku(db, patch.sku)!.sku;
      source = sku ? 'manual' : null;
      if (sku && order.customer_id) saveAlias(db, order.customer_id, line, sku);
    }
    db.prepare(
      'UPDATE order_lines SET sku = ?, match_source = ?, qty = ?, unit = ?, unit_price_cents = ?, raw_text = ? WHERE id = ?',
    ).run(
      sku,
      source,
      patch.qty ?? line.qty,
      patch.unit !== undefined ? patch.unit : line.unit,
      patch.unitPriceCents !== undefined ? patch.unitPriceCents : line.unit_price_cents,
      patch.rawText ?? line.raw_text,
      lineId,
    );
    audit(db, userId, 'order.line_update', 'order', orderId, { lineId, ...patch });
    return recomputeFlags(db, orderId);
  });
}

export function addLine(db: Db, userId: number, orderId: number, input: { sku: string; qty: number; unit?: string | null }) {
  return tx(db, () => {
    editableOrder(db, orderId);
    const item = getItemBySku(db, input.sku);
    if (!item) throw new ActionRefused(400, `${input.sku} is not in the catalogue`);
    const next = (db.prepare('SELECT coalesce(max(line_no), 0) + 1 AS n FROM order_lines WHERE order_id = ?').get(orderId) as { n: number }).n;
    db.prepare(
      "INSERT INTO order_lines (order_id, line_no, raw_text, qty, unit, sku, match_source) VALUES (?, ?, ?, ?, ?, ?, 'manual')",
    ).run(orderId, next, `${item.sku} ${item.name}`, input.qty, input.unit ?? item.unit, item.sku);
    audit(db, userId, 'order.line_add', 'order', orderId, { sku: item.sku, qty: input.qty });
    return recomputeFlags(db, orderId);
  });
}

export function deleteLine(db: Db, userId: number, orderId: number, lineId: number) {
  return tx(db, () => {
    editableOrder(db, orderId);
    const r = db.prepare('DELETE FROM order_lines WHERE id = ? AND order_id = ?').run(lineId, orderId);
    if (!r.changes) throw new ActionRefused(404, 'Line not found');
    audit(db, userId, 'order.line_delete', 'order', orderId, { lineId });
    return recomputeFlags(db, orderId);
  });
}

export type OrderPatch = { customerId?: number | null; poNumber?: string | null; shipDate?: string | null; shipTo?: string | null };

export function updateOrder(db: Db, userId: number, orderId: number, patch: OrderPatch) {
  return tx(db, () => {
    const order = editableOrder(db, orderId);
    if (patch.customerId != null && !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(patch.customerId)) throw new ActionRefused(400, 'Customer not found');
    db.prepare('UPDATE orders SET customer_id = ?, po_number = ?, ship_date = ?, ship_to = ? WHERE id = ?').run(
      patch.customerId !== undefined ? patch.customerId : order.customer_id,
      patch.poNumber !== undefined ? patch.poNumber : order.po_number,
      patch.shipDate !== undefined ? patch.shipDate : order.ship_date,
      patch.shipTo !== undefined ? patch.shipTo : order.ship_to,
      orderId,
    );
    audit(db, userId, 'order.update', 'order', orderId, patch);
    return recomputeFlags(db, orderId);
  });
}

/**
 * Approving confirms the order as it stands: blocking problems must be fixed first, unless the owner
 * overrides with a reason. Products the AI matched become remembered aliases for this customer.
 */
export function approveOrder(db: Db, user: { id: number; role: string }, orderId: number, override?: { reason: string }) {
  return tx(db, () => {
    const order = editableOrder(db, orderId);
    const { order: fresh, lines } = recomputeFlags(db, orderId);
    const errors = [...fresh.flags, ...lines.flatMap((l) => l.flags)].filter((f) => f.severity === 'error');
    if (errors.length) {
      if (!override) throw new ActionRefused(409, `Fix these first: ${errors.map((e) => e.message).join('; ')}`);
      if (user.role !== 'owner') throw new ActionRefused(409, 'Only the owner can approve an order that still has problems');
      if (errors.some((e) => e.code === 'unknown_product' || e.code === 'unknown_customer' || e.code === 'no_lines' || e.code === 'unreadable')) {
        throw new ActionRefused(409, 'Every line needs a catalogue product and the order needs a customer before it can be approved');
      }
    }
    if (order.customer_id) for (const l of lines) if (l.match_source === 'ai' && l.sku) saveAlias(db, order.customer_id, l, l.sku);
    setStatus(db, orderId, 'approved');
    audit(db, user.id, override ? 'order.approve_override' : 'order.approve', 'order', orderId, override ? { reason: override.reason, errors } : {});
    return getOrder(db, orderId)!;
  });
}

export function rejectOrder(db: Db, userId: number, orderId: number, reason?: string) {
  return tx(db, () => {
    editableOrder(db, orderId);
    setStatus(db, orderId, 'rejected');
    audit(db, userId, 'order.reject', 'order', orderId, { reason });
    return getOrder(db, orderId)!;
  });
}
