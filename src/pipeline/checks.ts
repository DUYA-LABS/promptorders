import type { Db } from '../db/index.js';
import { getItemBySku } from '../catalogue/repo.js';
import { getCustomer } from '../customers/repo.js';
import { normaliseUnit } from '../units.js';
import { getLines, getOrder, type LineRow, type OrderRow } from '../orders/repo.js';
import { flag, type Flag } from './flags.js';

const MAX_QTY = 1000;
const QTY_MULTIPLE = 3;
const MIN_HISTORY = 3;
const PRICE_TOLERANCE = 0.01;

/** Works out every flag for an order from what is stored now, and saves them. Runs after every change. */
export function recomputeFlags(db: Db, orderId: number): { order: OrderRow; lines: LineRow[] } {
  const order = getOrder(db, orderId);
  if (!order) throw new Error(`order ${orderId} not found`);
  const lines = getLines(db, orderId);
  const orderFlags: Flag[] = [];

  if (order.extraction_error && lines.length === 0) orderFlags.push(flag('unreadable', `The order could not be read automatically: ${order.extraction_error}. Enter the lines by hand.`));
  else if (lines.length === 0) orderFlags.push(flag('no_lines', 'The order has no lines'));

  const customer = order.customer_id ? getCustomer(db, order.customer_id) : null;
  if (!customer) orderFlags.push(flag('unknown_customer', order.customer_name_raw ? `Customer "${order.customer_name_raw}" is not in your customer list` : 'Could not tell which customer sent this order'));
  if (!order.ship_to && !customer?.ship_to) orderFlags.push(flag('missing_ship_to', 'No delivery address on the order or the customer record'));
  if (!order.ship_date) orderFlags.push(flag('missing_ship_date', 'No delivery date given'));

  if (customer && order.po_number) {
    const dup = db
      .prepare("SELECT id FROM orders WHERE customer_id = ? AND po_number = ? AND id != ? AND status != 'rejected' LIMIT 1")
      .get(customer.id, order.po_number, order.id) as { id: number } | undefined;
    if (dup) orderFlags.push(flag('duplicate_po', `PO ${order.po_number} from this customer was already received (order #${dup.id})`));
  }

  const update = db.prepare('UPDATE order_lines SET flags = ? WHERE id = ?');
  for (const line of lines) {
    const lf: Flag[] = [];
    const item = line.sku ? getItemBySku(db, line.sku) : null;
    if (!item) {
      lf.push(flag('unknown_product', line.sku ? `${line.sku} is not in the catalogue` : `Could not match "${line.raw_text}" to a catalogue item`, line.line_no));
    } else {
      if (line.match_source === 'ai') lf.push(flag('ai_match', `Matched "${line.raw_text}" to ${item.sku} ${item.name}. Check it is right.`, line.line_no));
      if (line.unit) {
        const unit = normaliseUnit(line.unit);
        if (unit !== item.unit) lf.push(flag('unit_mismatch', `Ordered in "${line.unit}" but ${item.sku} is sold per ${item.unit}`, line.line_no));
      }
      if (line.unit_price_cents != null && item.price_cents > 0 && Math.abs(line.unit_price_cents - item.price_cents) / item.price_cents > PRICE_TOLERANCE) {
        lf.push(flag('price_mismatch', `Order says $${(line.unit_price_cents / 100).toFixed(2)}, catalogue price is $${(item.price_cents / 100).toFixed(2)}`, line.line_no));
      }
      const unusual = unusualQuantity(db, customer?.id ?? null, item.sku, line.qty, order.id);
      if (unusual) lf.push(flag('unusual_quantity', unusual, line.line_no));
    }
    update.run(JSON.stringify(lf), line.id);
    line.flags = lf;
  }

  db.prepare("UPDATE orders SET flags = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(JSON.stringify(orderFlags), order.id);
  order.flags = orderFlags;
  return { order, lines };
}

function unusualQuantity(db: Db, customerId: number | null, sku: string, qty: number, orderId: number): string | null {
  if (qty > MAX_QTY) return `Quantity ${qty} is unusually large`;
  if (!customerId) return null;
  const h = db
    .prepare(
      `SELECT count(DISTINCT o.id) AS n, max(l.qty) AS maxQty FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE o.customer_id = ? AND l.sku = ? AND o.status IN ('approved', 'posted') AND o.id != ?`,
    )
    .get(customerId, sku, orderId) as { n: number; maxQty: number | null };
  if (h.n >= MIN_HISTORY && h.maxQty && qty > h.maxQty * QTY_MULTIPLE) return `Quantity ${qty} is much more than this customer usually orders (most so far: ${h.maxQty})`;
  return null;
}
