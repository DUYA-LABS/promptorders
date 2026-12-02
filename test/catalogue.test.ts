import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { parseCsv, toCsv } from '../src/csv.js';
import { importCatalogueCsv, searchCatalogue, getItemBySku } from '../src/catalogue/repo.js';
import { importCustomersCsv, findCustomerByEmail, findCustomerByName } from '../src/customers/repo.js';
import { normaliseUnit } from '../src/units.js';
import { testApp, withOwner } from './helpers.js';

const CATALOGUE = `sku,name,description,unit,price
HLF-1001,Nitrile gloves L,"Powder-free, blue, 100/box",bx,8.99
HLF-1002,Vinyl gloves M,Clear vinyl,bx,5.49
HLF-2001,Paper towel roll,"8"" x 600ft, case of 12",cs,42.00
`;

describe('csv', () => {
  it('parses quotes, escaped quotes, commas and CRLF', () => {
    const rows = parseCsv('a,b\r\n"x, y","say ""hi"""\r\n');
    expect(rows).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
  });

  it('round-trips through toCsv', () => {
    const rows = [['a', 'b, c', 'd "e"']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });

  it('neutralises spreadsheet formulas in output', () => {
    expect(toCsv([['=HYPERLINK("x")']])).toBe(`"'=HYPERLINK(""x"")"\r\n`);
  });
});

describe('units', () => {
  it('maps common spellings to one code', () => {
    expect(normaliseUnit('Cases')).toBe('cs');
    expect(normaliseUnit('EACH')).toBe('ea');
    expect(normaliseUnit('bx')).toBe('bx');
    expect(normaliseUnit('furlong')).toBeNull();
  });
});

describe('catalogue import', () => {
  it('imports rows, then updates instead of duplicating', () => {
    const db = openDb(':memory:');
    expect(importCatalogueCsv(db, CATALOGUE)).toMatchObject({ inserted: 3, updated: 0, errors: [] });
    const again = importCatalogueCsv(db, CATALOGUE.replace('8.99', '9.25'));
    expect(again).toMatchObject({ inserted: 0, updated: 3 });
    expect(getItemBySku(db, 'hlf-1001')?.price_cents).toBe(925);
    expect(getItemBySku(db, 'HLF-2001')?.description).toBe('8" x 600ft, case of 12');
  });

  it('reports bad rows by line number and still imports the good ones', () => {
    const db = openDb(':memory:');
    const res = importCatalogueCsv(db, CATALOGUE + 'HLF-9,Bad price,,ea,abc\nHLF-10,Bad unit,,furlong,1\n');
    expect(res.inserted).toBe(3);
    expect(res.errors).toEqual([
      { row: 5, message: expect.stringMatching(/price/i) },
      { row: 6, message: expect.stringMatching(/unit/i) },
    ]);
  });

  it('rejects a file without the required columns', () => {
    const db = openDb(':memory:');
    expect(() => importCatalogueCsv(db, 'foo,bar\n1,2\n')).toThrow(/sku/);
  });

  it('searches with typos-by-prefix and survives special characters', () => {
    const db = openDb(':memory:');
    importCatalogueCsv(db, CATALOGUE);
    expect(searchCatalogue(db, 'nitril glov')[0]?.sku).toBe('HLF-1001');
    expect(searchCatalogue(db, 'HLF-2001')[0]?.sku).toBe('HLF-2001');
    expect(() => searchCatalogue(db, '"*-( OR NEAR')).not.toThrow();
    expect(searchCatalogue(db, '   ')).toEqual([]);
  });
});

describe('customers', () => {
  it('imports customers with several contact emails and finds them', () => {
    const db = openDb(':memory:');
    const res = importCustomersCsv(db, 'name,email,ship_to,external_id\n"Bistro 21","buyer@bistro21.test; chef@bistro21.test","12 Main St, Portland OR",QB-7\n');
    expect(res).toMatchObject({ inserted: 1, errors: [] });
    expect(findCustomerByEmail(db, 'CHEF@bistro21.test')?.name).toBe('Bistro 21');
    expect(findCustomerByName(db, '  bistro 21 ')?.external_id).toBe('QB-7');
    expect(findCustomerByEmail(db, 'nobody@x.test')).toBeNull();
  });
});

describe('catalogue routes', () => {
  it('imports via the API and searches', async () => {
    const t = await withOwner(testApp());
    const res = await t.call('POST', '/api/catalogue/import', { csv: CATALOGUE });
    expect(await res.json()).toMatchObject({ inserted: 3 });
    const found = await (await t.call('GET', '/api/catalogue?q=towel')).json();
    expect(found.items[0].sku).toBe('HLF-2001');
  });
});
