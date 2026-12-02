// Loads the fictional sample distributor into an empty PromptOrders: catalogue, customers, an owner
// account and all sample order emails (they are read as soon as the server starts).
// Usage: npm run demo  (or in Docker: node dist/cli.js demo)
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { hashPassword } from './auth/passwords.js';
import { importCatalogueCsv } from './catalogue/repo.js';
import { importCustomersCsv } from './customers/repo.js';
import { ingestEmail } from './intake/email.js';

if (process.argv[2] !== 'demo') {
  console.log('Usage: node dist/cli.js demo   Load the fictional sample distributor into an empty install');
  process.exit(process.argv[2] ? 1 : 0);
}

try {
  process.loadEnvFile();
} catch {
  // Use the real environment.
}
const config = loadConfig(process.env);
const db = openDb(join(config.dataDir, 'promptorders.db'));

const users = (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n;
if (users > 0) {
  console.error(`${config.dataDir} already has accounts. The demo only loads into an empty install.`);
  console.error('Use a separate folder, for example:  DATA_DIR=./data-demo npm run demo');
  process.exit(1);
}

const password = randomBytes(9).toString('base64url');
db.prepare("INSERT INTO users (email, name, password_hash, role) VALUES ('demo@example.com', 'Demo Owner', ?, 'owner')").run(await hashPassword(password));
const cat = importCatalogueCsv(db, readFileSync('samples/catalogue.csv', 'utf8'));
const cus = importCustomersCsv(db, readFileSync('samples/customers.csv', 'utf8'));
let docs = 0;
for (const f of readdirSync('samples/orders').sort()) docs += (await ingestEmail(db, config.dataDir, readFileSync(join('samples/orders', f)))).length;
db.close();

console.log(`Loaded ${cat.inserted} products, ${cus.inserted} customers and ${docs} order documents into ${config.dataDir}.`);
console.log('\nSign in with:');
console.log('  email:    demo@example.com');
console.log(`  password: ${password}   (shown only once)`);
console.log(`\nStart PromptOrders (npm start, or restart the container) and open http://localhost:${config.port}`);
