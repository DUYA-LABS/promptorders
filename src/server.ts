import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { createApp } from './app.js';
import { createAiClient } from './ai/index.js';
import { startRunner } from './jobs/runner.js';
import { processDocument } from './pipeline/process.js';
import { postOrderJob } from './orders/post.js';
import { setStatus, getOrder } from './orders/repo.js';
import { startImapPoller } from './intake/imap.js';
import { pruneSessions } from './auth/sessions.js';

try {
  process.loadEnvFile();
} catch {
  // No .env file: use the real environment (Docker, systemd, ...).
}

const config = loadConfig(process.env);
const db = openDb(join(config.dataDir, 'promptorders.db'));
const ai = config.ai ? createAiClient(config.ai) : null;
const imap = config.imap ? startImapPoller(config.imap, db, config.dataDir) : null;

const runner = startRunner(
  db,
  {
    process_document: async (p) => void (await processDocument({ db, dataDir: config.dataDir, ai }, Number(p.documentId))),
    post_order: async (p) => postOrderJob({ db, config }, Number(p.orderId)),
  },
  {
    onDead: (job, err) => {
      const payload = JSON.parse(job.payload) as { documentId?: number; orderId?: number };
      if (job.type === 'process_document' && payload.documentId) {
        db.prepare("UPDATE documents SET status = 'failed', error = ? WHERE id = ?").run(
          `Gave up after several tries: ${err.message}. Press "Process again" once the problem is fixed.`,
          payload.documentId,
        );
      }
      if (job.type === 'post_order' && payload.orderId && getOrder(db, payload.orderId)?.status !== 'posted') {
        setStatus(db, payload.orderId, 'post_failed', { post_error: err.message });
      }
    },
  },
);

const webDir = fileURLToPath(new URL('../web/dist/', import.meta.url));
const indexHtml = existsSync(join(webDir, 'index.html')) ? readFileSync(join(webDir, 'index.html'), 'utf8') : null;
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

// First run: a one-time code for creating the owner from another computer (printed below, never stored).
const setupCode = (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n === 0 ? Array.from(randomBytes(12), (b) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 30]).join('') : null;
const app = createApp({ db, config, ai, imap: imap?.status ?? null, setupCode }, (app) => {
  if (!indexHtml) {
    app.get('/', (c) => c.text('PromptOrders API is running. Build the web app with "npm run build".'));
    return;
  }
  app.use('/assets/*', serveStatic({ root: relative(process.cwd(), webDir) }));
  app.use('/favicon.svg', serveStatic({ root: relative(process.cwd(), webDir) }));
  // Every other non-API path is a page of the single-page app.
  app.get('*', (c, next) => {
    if (c.req.path.startsWith('/api/')) return next();
    c.header('content-security-policy', CSP);
    return c.html(indexHtml);
  });
});

const sweep = setInterval(() => pruneSessions(db), 6 * 3600_000);
sweep.unref();

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`PromptOrders listening on http://localhost:${info.port}`);
  if (setupCode) console.log(`First run: open the page to create the owner account. From another computer you will need this setup code: ${setupCode}`);
  if (!ai) console.log('Note: no AI provider configured. Orders will wait until AI_PROVIDER and AI_API_KEY are set.');
  if (!indexHtml) console.log('Note: web app not built yet. Run "npm run build".');
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  imap?.stop();
  server.close();
  await runner.stop();
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
