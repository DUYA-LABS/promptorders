import type { Db } from '../db/index.js';
import { tx } from '../db/index.js';
import { csvRecords } from '../csv.js';
import type { ImportResult } from '../catalogue/repo.js';

export type Customer = { id: number; name: string; ship_to: string | null; external_id: string | null };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function importCustomersCsv(db: Db, text: string): ImportResult {
  const records = csvRecords(text, ['name']);
  const res: ImportResult = { inserted: 0, updated: 0, errors: [] };
  const find = db.prepare('SELECT id FROM customers WHERE lower(trim(name)) = lower(trim(?))');
  const insert = db.prepare('INSERT INTO customers (name, ship_to, external_id) VALUES (?, ?, ?)');
  const update = db.prepare('UPDATE customers SET ship_to = coalesce(?, ship_to), external_id = coalesce(?, external_id) WHERE id = ?');
  const contact = db.prepare('INSERT INTO customer_contacts (customer_id, email) VALUES (?, ?) ON CONFLICT (email) DO UPDATE SET customer_id = excluded.customer_id');

  tx(db, () => {
    for (const { line, record: r } of records) {
      if (!r.name) {
        res.errors.push({ row: line, message: 'name is empty' });
        continue;
      }
      const emails = (r.email ?? '').split(/[;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
      const bad = emails.find((e) => !EMAIL.test(e));
      if (bad) {
        res.errors.push({ row: line, message: `email "${bad}" is not valid` });
        continue;
      }
      const existing = find.get(r.name) as { id: number } | undefined;
      let id: number;
      if (existing) {
        update.run(r.ship_to || null, r.external_id || null, existing.id);
        id = existing.id;
        res.updated++;
      } else {
        id = Number(insert.run(r.name, r.ship_to || null, r.external_id || null).lastInsertRowid);
        res.inserted++;
      }
      for (const e of emails) contact.run(id, e);
    }
  });
  return res;
}

export function findCustomerByEmail(db: Db, email: string): Customer | null {
  const row = db
    .prepare('SELECT c.id, c.name, c.ship_to, c.external_id FROM customer_contacts k JOIN customers c ON c.id = k.customer_id WHERE k.email = ?')
    .get(email.trim().toLowerCase()) as Customer | undefined;
  return row ? { ...row } : null;
}

export function findCustomerByName(db: Db, name: string): Customer | null {
  const row = db
    .prepare('SELECT id, name, ship_to, external_id FROM customers WHERE lower(trim(name)) = lower(trim(?))')
    .get(name) as Customer | undefined;
  return row ? { ...row } : null;
}

export function getCustomer(db: Db, id: number): Customer | null {
  const row = db.prepare('SELECT id, name, ship_to, external_id FROM customers WHERE id = ?').get(id) as Customer | undefined;
  return row ? { ...row } : null;
}

export function listCustomers(db: Db): (Customer & { emails: string })[] {
  return (
    db
      .prepare(
        `SELECT c.id, c.name, c.ship_to, c.external_id, coalesce(group_concat(k.email, '; '), '') AS emails
         FROM customers c LEFT JOIN customer_contacts k ON k.customer_id = c.id GROUP BY c.id ORDER BY c.name`,
      )
      .all() as (Customer & { emails: string })[]
  ).map((r) => ({ ...r }));
}
