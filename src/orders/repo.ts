import { randomUUID } from 'node:crypto';
import type { Db } from '../db/index.js';
import type { Flag } from '../pipeline/flags.js';

export type OrderStatus = 'review' | 'approved' | 'posting' | 'posted' | 'post_failed' | 'rejected';

export type OrderRow = {
  id: number;
  document_id: number;
  customer_id: number | null;
  customer_name_raw: string | null;
  po_number: string | null;
  ship_date: string | null;
  ship_to: string | null;
  notes: string | null;
  status: OrderStatus;
  flags: Flag[];
  idempotency_key: string;
  external_id: string | null;
  external_url: string | null;
  post_error: string | null;
  extraction_error: string | null;
  post_uncertain: number;
  exported_at: string | null;
  created_at: string;
  updated_at: string;
};

export type LineRow = {
  id: number;
  order_id: number;
  line_no: number;
  raw_text: string;
  raw_code: string | null;
  qty: number;
  unit: string | null;
  unit_price_cents: number | null;
  sku: string | null;
  match_source: 'sku' | 'alias' | 'ai' | 'manual' | null;
  match_confirmed: number;
  candidates: string[];
  flags: Flag[];
};

type RawOrder = Omit<OrderRow, 'flags'> & { flags: string };
type RawLine = Omit<LineRow, 'flags' | 'candidates'> & { flags: string; candidates: string };

const parseOrder = (r: RawOrder): OrderRow => ({ ...r, flags: JSON.parse(r.flags) as Flag[] });
const parseLine = (r: RawLine): LineRow => ({ ...r, flags: JSON.parse(r.flags) as Flag[], candidates: JSON.parse(r.candidates) as string[] });

export type NewOrder = {
  documentId: number;
  customerId: number | null;
  customerNameRaw?: string | null;
  poNumber?: string | null;
  shipDate?: string | null;
  shipTo?: string | null;
  notes?: string | null;
  extractionError?: string | null;
};

export type NewLine = {
  rawText: string;
  rawCode?: string | null;
  qty: number;
  unit?: string | null;
  unitPriceCents?: number | null;
  sku: string | null;
  matchSource: LineRow['match_source'];
  matchConfirmed?: boolean;
  candidates?: string[];
};

export function insertOrder(db: Db, o: NewOrder, lines: NewLine[]): number {
  const r = db
    .prepare(
      `INSERT INTO orders (document_id, customer_id, customer_name_raw, po_number, ship_date, ship_to, notes, extraction_error, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(o.documentId, o.customerId, o.customerNameRaw ?? null, o.poNumber ?? null, o.shipDate ?? null, o.shipTo ?? null, o.notes ?? null,
      o.extractionError ?? null, randomUUID());
  const orderId = Number(r.lastInsertRowid);
  lines.forEach((l, i) => insertLine(db, orderId, i + 1, l));
  return orderId;
}

export function insertLine(db: Db, orderId: number, lineNo: number, l: NewLine): number {
  const r = db
    .prepare(
      `INSERT INTO order_lines (order_id, line_no, raw_text, raw_code, qty, unit, unit_price_cents, sku, match_source, match_confirmed, candidates)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(orderId, lineNo, l.rawText, l.rawCode ?? null, l.qty, l.unit ?? null, l.unitPriceCents ?? null, l.sku, l.matchSource,
      l.matchConfirmed ? 1 : 0, JSON.stringify(l.candidates ?? []));
  return Number(r.lastInsertRowid);
}

export function getOrder(db: Db, id: number): OrderRow | null {
  const r = db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as RawOrder | undefined;
  return r ? parseOrder({ ...r }) : null;
}

export function getLines(db: Db, orderId: number): LineRow[] {
  return (db.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY line_no').all(orderId) as RawLine[]).map((r) => parseLine({ ...r }));
}

export function setStatus(db: Db, id: number, status: OrderStatus, extra: { post_error?: string | null } = {}): void {
  db.prepare(
    `UPDATE orders SET status = ?, post_error = coalesce(?, post_error), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  ).run(status, extra.post_error ?? null, id);
}

export const allFlags = (order: OrderRow, lines: LineRow[]): Flag[] => [...order.flags, ...lines.flatMap((l) => l.flags)];
