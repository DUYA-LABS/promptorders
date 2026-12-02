import '../../src/quiet-warnings.js';
import { readFileSync } from 'node:fs';
import { openDb } from '../../src/db/index.js';
import { loadConfig } from '../../src/config.js';
import { createAiClient, type AiClient } from '../../src/ai/index.js';
import { importCatalogueCsv } from '../../src/catalogue/repo.js';
import { matchLine } from '../../src/pipeline/match.js';
process.loadEnvFile();
const cfg = loadConfig(process.env);
const real = createAiClient(cfg.ai!);
const spy: AiClient = { models: real.models, async json(req) { try { const r = await real.json(req); console.log('   AI ->', JSON.stringify(r)); return r; } catch (e) { console.log('   AI threw', (e as Error).message); throw e; } } };
const db = openDb(':memory:');
importCatalogueCsv(db, readFileSync('samples/catalogue.csv', 'utf8'));
for (const l of [{ rawText: '4 cases of the 16oz hot cups', unit: 'cases' }, { rawText: 'butter (salted) 1 case', unit: 'case' }, { rawText: '3 cases - Nitrile gloves Medium', unit: 'cases' }]) {
  console.log(l.rawText);
  console.log('  =>', JSON.stringify(await matchLine(db, spy, null, l)));
}
