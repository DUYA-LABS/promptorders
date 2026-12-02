// Accuracy benchmark: runs every sample order through the real pipeline with your configured AI
// and compares the result with the expected answer in samples/manifest.json.
// Usage: npm run bench            (uses the AI settings in .env)
//        npm run bench -- --only 07,09
import '../src/quiet-warnings.js';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createAiClient } from '../src/ai/index.js';
import { importCatalogueCsv } from '../src/catalogue/repo.js';
import { importCustomersCsv, getCustomer } from '../src/customers/repo.js';
import { ingestEmail } from '../src/intake/email.js';
import { processDocument } from '../src/pipeline/process.js';
import { getLines, getOrder } from '../src/orders/repo.js';

type Expected = { isOrder: boolean; customer: string | null; poNumber?: string; shipDate?: string; lines: { sku: string | null; qty: number }[]; flags: string[] };
type Manifest = { today: string; orders: { id: string; file: string; title: string; expected: Expected }[] };

try {
  process.loadEnvFile();
} catch {
  // Use the real environment.
}
const config = loadConfig(process.env);
if (!config.ai) {
  console.error('Set AI_PROVIDER, AI_API_KEY and the model names in .env first.');
  process.exit(2);
}
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1]!.split(',') : null;
const manifest = JSON.parse(readFileSync('samples/manifest.json', 'utf8')) as Manifest;
const dir = mkdtempSync(join(tmpdir(), 'po-bench-'));
const db = openDb(join(dir, 'bench.db'));
importCatalogueCsv(db, readFileSync('samples/catalogue.csv', 'utf8'));
importCustomersCsv(db, readFileSync('samples/customers.csv', 'utf8'));
const ai = createAiClient(config.ai);

let expectedLines = 0;
let correctLines = 0;
let silentErrors = 0;
let flagsExpected = 0;
let flagsFound = 0;
let customersRight = 0;
let ordersChecked = 0;
let headerRight = 0;
let headerChecked = 0;
const rows: Record<string, unknown>[] = [];

console.log(`Benchmark: text model ${config.ai.textModel}, vision model ${config.ai.visionModel}\n`);

for (const s of manifest.orders) {
  if (only && !only.some((o) => s.id.startsWith(o))) continue;
  const t0 = Date.now();
  const docs = await ingestEmail(db, dir, readFileSync(join('samples', s.file)));
  const orderIds: number[] = [];
  let failure: string | null = null;
  for (const d of docs) {
    // Like the job runner: a temporary AI outage is retried later, up to 3 tries here.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        orderIds.push(...(await processDocument({ db, dataDir: dir, ai, today: () => manifest.today }, d.document.id)));
        failure = null;
        break;
      } catch (e) {
        failure = (e as Error).message;
        if (attempt < 3) await new Promise((r) => setTimeout(r, 30_000));
      }
    }
    const doc = db.prepare('SELECT status, error FROM documents WHERE id = ?').get(d.document.id) as { status: string; error: string | null };
    if (doc.status === 'failed') failure = doc.error;
  }
  const seconds = (Date.now() - t0) / 1000;
  const e = s.expected;
  const problems: string[] = [];

  if (!e.isOrder) {
    ordersChecked++;
    const ok = orderIds.length === 0;
    if (ok) customersRight++;
    else problems.push('created an order from a non-order');
    rows.push({ id: s.id, lines: '-', customer: ok ? 'ok' : 'WRONG', flags: '-', silent: 0, seconds, problems });
    continue;
  }

  const order = orderIds[0] ? getOrder(db, orderIds[0]) : null;
  const lines = order ? getLines(db, order.id) : [];
  if (!order) problems.push(failure ? `failed: ${failure}` : 'no order created');
  if (orderIds.length > 1) problems.push(`split into ${orderIds.length} orders`);

  ordersChecked++;
  const custName = order?.customer_id ? getCustomer(db, order.customer_id)?.name ?? null : null;
  if (custName === e.customer) customersRight++;
  else problems.push(`customer ${custName ?? 'none'} (expected ${e.customer ?? 'none'})`);

  if (e.poNumber) {
    headerChecked++;
    if (order?.po_number === e.poNumber) headerRight++;
    else problems.push(`PO ${order?.po_number ?? 'none'} (expected ${e.poNumber})`);
  }
  if (e.shipDate) {
    headerChecked++;
    if (order?.ship_date === e.shipDate) headerRight++;
    else problems.push(`ship date ${order?.ship_date ?? 'none'} (expected ${e.shipDate})`);
  }

  // Pair each expected line with the actual line for the same product (or an unmatched line).
  const unused = [...lines];
  let correct = 0;
  for (const want of e.lines) {
    expectedLines++;
    const i = unused.findIndex((l) => (want.sku ? l.sku === want.sku : l.sku === null));
    if (i === -1) {
      problems.push(`missing line ${want.sku ?? '(unmatched)'} x${want.qty}`);
      continue;
    }
    const got = unused.splice(i, 1)[0]!;
    if (!want.sku || got.qty === want.qty) correct++;
    else problems.push(`${want.sku}: qty ${got.qty} (expected ${want.qty})${got.flags.length ? '' : ' SILENT'}`);
    if (want.sku && got.qty !== want.qty && got.flags.length === 0) silentErrors++;
  }
  correctLines += correct;
  // Lines we did not expect at all: harmless only if they carry a flag a person will see.
  for (const extra of unused) {
    const flagged = extra.flags.length > 0;
    problems.push(`extra line "${extra.raw_text}" -> ${extra.sku ?? 'unmatched'}${flagged ? '' : ' SILENT'}`);
    if (!flagged) silentErrors++;
  }

  const allFlags = new Set<string>([...(order?.flags ?? []), ...lines.flatMap((l) => l.flags)].map((f) => f.code));
  const missingFlags = e.flags.filter((f) => !allFlags.has(f));
  flagsExpected += e.flags.length;
  flagsFound += e.flags.length - missingFlags.length;
  if (missingFlags.length) problems.push(`missing flags: ${missingFlags.join(', ')}`);

  rows.push({ id: s.id, lines: `${correct}/${e.lines.length}`, customer: custName === e.customer ? 'ok' : 'WRONG', flags: `${e.flags.length - missingFlags.length}/${e.flags.length}`, seconds, problems });
}

for (const r of rows) {
  console.log(`${String(r.id).padEnd(22)} lines ${String(r.lines).padEnd(6)} customer ${String(r.customer).padEnd(6)} flags ${String(r.flags).padEnd(5)} ${Number(r.seconds).toFixed(1)}s`);
  for (const p of r.problems as string[]) console.log(`    - ${p}`);
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
const summary = {
  textModel: config.ai.textModel,
  visionModel: config.ai.visionModel,
  lineAccuracy: pct(correctLines, expectedLines),
  customerAccuracy: pct(customersRight, ordersChecked),
  headerAccuracy: pct(headerRight, headerChecked),
  flagRecall: pct(flagsFound, flagsExpected),
  silentErrors,
  totalSeconds: Number(rows.reduce((s, r) => s + Number(r.seconds), 0).toFixed(1)),
};
console.log('\n' + JSON.stringify(summary, null, 2));
mkdirSync('bench-results', { recursive: true });
writeFileSync(join('bench-results', `${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ summary, rows }, null, 2));
process.exit(silentErrors > 0 ? 1 : 0);
