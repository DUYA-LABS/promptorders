import '../../src/quiet-warnings.js';
import { readFileSync } from 'node:fs';
import { openDb } from '../../src/db/index.js';
import { importCatalogueCsv, searchCatalogue, ftsQuery } from '../../src/catalogue/repo.js';
const db = openDb(':memory:');
importCatalogueCsv(db, readFileSync('samples/catalogue.csv', 'utf8'));
for (const q of ['4 cases of the 16oz hot cups', '4 cases of lids for them (the 12-20 oz ones)', 'butter (salted) 1 case', '3 cases - Nitrile gloves Medium']) {
  console.log(q, '=>', ftsQuery(q));
  console.log('   ', searchCatalogue(db, q).map((i) => i.name).join(' | '));
}
