import type { Db } from '../db/index.js';
import { tx } from '../db/index.js';
import { csvRecords } from '../csv.js';
import { normaliseUnit, UNIT_CODES } from '../units.js';

export type CatalogueItem = {
  id: number;
  sku: string;
  name: string;
  description: string;
  unit: string;
  price_cents: number;
  external_id: string | null;
  active: number;
};

export type ImportResult = { inserted: number; updated: number; errors: { row: number; message: string }[] };

/** "$1,234.5" → 123450 cents; null when it is not a valid amount. */
export function parseMoney(raw: string): number | null {
  const s = raw.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,4})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function importCatalogueCsv(db: Db, text: string): ImportResult {
  const records = csvRecords(text, ['sku', 'name', 'unit', 'price']);
  const res: ImportResult = { inserted: 0, updated: 0, errors: [] };
  const find = db.prepare('SELECT id FROM catalogue_items WHERE sku = ?');
  const insert = db.prepare('INSERT INTO catalogue_items (sku, name, description, unit, price_cents, external_id) VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare(
    'UPDATE catalogue_items SET name = ?, description = ?, unit = ?, price_cents = ?, external_id = coalesce(?, external_id), active = 1 WHERE id = ?',
  );

  tx(db, () => {
    for (const { line, record: r } of records) {
      const sku = r.sku ?? '';
      if (!sku) {
        res.errors.push({ row: line, message: 'sku is empty' });
        continue;
      }
      if (!r.name) {
        res.errors.push({ row: line, message: 'name is empty' });
        continue;
      }
      const unit = normaliseUnit(r.unit);
      if (!unit) {
        res.errors.push({ row: line, message: `unit "${r.unit}" is not recognised (use one of: ${UNIT_CODES.join(', ')})` });
        continue;
      }
      const price = parseMoney(r.price ?? '');
      if (price === null) {
        res.errors.push({ row: line, message: `price "${r.price}" is not a number` });
        continue;
      }
      const existing = find.get(sku) as { id: number } | undefined;
      if (existing) {
        update.run(r.name, r.description ?? '', unit, price, r.external_id || null, existing.id);
        res.updated++;
      } else {
        insert.run(sku, r.name, r.description ?? '', unit, price, r.external_id || null);
        res.inserted++;
      }
    }
  });
  return res;
}

export function getItemBySku(db: Db, sku: string): CatalogueItem | null {
  const row = db.prepare('SELECT * FROM catalogue_items WHERE sku = ? AND active = 1').get(sku.trim()) as CatalogueItem | undefined;
  return row ? { ...row } : null;
}

/** Turns free text into a safe FTS5 query: each word becomes a quoted prefix term, OR-ed for recall. */
export function ftsQuery(text: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = [...new Set(words)].slice(0, 12).map((w) => `"${w}"*`);
  return terms.length ? terms.join(' OR ') : null;
}

export function searchCatalogue(db: Db, query: string, limit = 8): CatalogueItem[] {
  const q = ftsQuery(query);
  if (!q) return [];
  const rows = db
    .prepare(
      `SELECT c.* FROM catalogue_fts f JOIN catalogue_items c ON c.id = f.rowid
       WHERE catalogue_fts MATCH ? AND c.active = 1 ORDER BY bm25(catalogue_fts, 5.0, 2.0, 1.0) LIMIT ?`,
    )
    .all(q, limit) as CatalogueItem[];
  return rows.map((r) => ({ ...r }));
}

export function listCatalogue(db: Db, limit = 50, offset = 0): { items: CatalogueItem[]; total: number } {
  const items = db.prepare('SELECT * FROM catalogue_items WHERE active = 1 ORDER BY sku LIMIT ? OFFSET ?').all(limit, offset) as CatalogueItem[];
  const total = (db.prepare('SELECT count(*) AS n FROM catalogue_items WHERE active = 1').get() as { n: number }).n;
  return { items: items.map((r) => ({ ...r })), total };
}
