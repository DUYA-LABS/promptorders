import { tx, type Db } from '../db/index.js';
import { toCsv } from '../csv.js';
import type { Connector } from './types.js';

export const EXPORT_COLUMNS = [
  'order_id', 'po_number', 'customer', 'customer_external_id', 'ship_date', 'ship_to',
  'line_no', 'sku', 'item_external_id', 'description', 'quantity', 'unit', 'unit_price', 'line_total',
] as const;

/** CSV "posting" just marks the order ready; the rows are fetched from the export download. */
export function csvConnector(): Connector {
  return {
    id: 'csv',
    label: 'CSV export',
    async status() {
      return { connected: true, detail: 'Approved orders appear in the CSV export' };
    },
    async postOrder(o) {
      return { externalId: `csv-${o.order.id}` };
    },
  };
}

export function exportOrdersCsv(db: Db, opts: { from?: string; to?: string; orderIds?: number[] } = {}): string {
  const where = ["o.status IN ('approved', 'posting', 'posted')"];
  const params: (string | number)[] = [];
  if (opts.from) {
    where.push('o.updated_at >= ?');
    params.push(opts.from);
  }
  if (opts.to) {
    where.push('o.updated_at < ?');
    params.push(opts.to);
  }
  if (opts.orderIds?.length) {
    where.push(`o.id IN (${opts.orderIds.map(() => '?').join(',')})`);
    params.push(...opts.orderIds);
  }
  const rows = db
    .prepare(
      `SELECT o.id, o.po_number, c.name AS customer, c.external_id AS cext, o.ship_date, coalesce(o.ship_to, c.ship_to) AS ship_to,
              l.line_no, l.sku, i.external_id AS iext, i.name AS description, l.qty, coalesce(l.unit, i.unit) AS unit, i.price_cents
       FROM orders o JOIN order_lines l ON l.order_id = o.id LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN catalogue_items i ON i.sku = l.sku
       WHERE ${where.join(' AND ')} ORDER BY o.id, l.line_no`,
    )
    .all(...params) as {
    id: number; po_number: string | null; customer: string | null; cext: string | null; ship_date: string | null; ship_to: string | null;
    line_no: number; sku: string; iext: string | null; description: string; qty: number; unit: string; price_cents: number;
  }[];
  const money = (c: number) => (c / 100).toFixed(2);
  return toCsv([
    [...EXPORT_COLUMNS],
    ...rows.map((r) => [
      r.id, r.po_number, r.customer, r.cext, r.ship_date, r.ship_to, r.line_no, r.sku, r.iext, r.description, r.qty, r.unit,
      money(r.price_cents), money(Math.round(r.price_cents * r.qty)),
    ]),
  ]);
}

/**
 * Downloads approved orders not downloaded before and marks them, in one transaction, so a distributor
 * importing the file every day never imports the same order twice.
 */
export function exportNewOrdersCsv(db: Db): { csv: string; count: number } {
  return tx(db, () => {
    const ids = (db.prepare("SELECT id FROM orders WHERE status IN ('approved', 'posting', 'posted') AND exported_at IS NULL").all() as { id: number }[]).map((r) => r.id);
    if (!ids.length) return { csv: exportOrdersCsv(db, { orderIds: [-1] }), count: 0 };
    const out = exportOrdersCsv(db, { orderIds: ids });
    const mark = db.prepare("UPDATE orders SET exported_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?");
    for (const id of ids) mark.run(id);
    return { csv: out, count: ids.length };
  });
}
