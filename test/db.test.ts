import { describe, it, expect } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDb } from '../src/db/index.js';

const tables = ['users', 'sessions', 'settings', 'customers', 'customer_contacts', 'catalogue_items', 'catalogue_fts',
  'customer_aliases', 'documents', 'orders', 'order_lines', 'jobs', 'audit_log', 'connector_tokens', 'login_attempts'];

describe('openDb', () => {
  it('creates every table', () => {
    const db = openDb(':memory:');
    const names = (db.prepare("select name from sqlite_master where type in ('table')").all() as { name: string }[]).map((r) => r.name);
    for (const t of tables) expect(names).toContain(t);
  });

  it('applies migrations once when reopened', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'po-')), 'x.db');
    openDb(file).close();
    const db = openDb(file);
    const n = db.prepare('select count(*) as n from schema_migrations').get() as { n: number };
    expect(n.n).toBe(readdirSync('src/db/migrations').filter((f) => f.endsWith('.sql')).length);
    db.close();
  });

  it('keeps the catalogue search index in sync with items', () => {
    const db = openDb(':memory:');
    db.prepare("insert into catalogue_items (sku, name, description, unit, price_cents) values ('HLF-1','Nitrile gloves L','Powder-free','bx',899)").run();
    const hits = db.prepare("select rowid from catalogue_fts where catalogue_fts match 'glove*'").all();
    expect(hits).toHaveLength(1);
    db.prepare("update catalogue_items set name='Vinyl mitts' where sku='HLF-1'").run();
    expect(db.prepare("select rowid from catalogue_fts where catalogue_fts match 'glove*'").all()).toHaveLength(0);
  });
});
