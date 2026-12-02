import { ImapFlow } from 'imapflow';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { ingestEmail } from './email.js';

/** The few IMAP operations we need, so polling can be tested without a mail server. */
export interface ImapLike {
  search(): Promise<number[]>;
  fetch(uids: number[]): AsyncIterable<{ uid: number; source: Uint8Array }>;
  markSeen(uid: number): Promise<void>;
}

export type ImapStatus = { configured: boolean; lastPollAt: string | null; lastError: string | null; processed: number };

/** Reads every unseen message once. A message is only marked seen after it was stored. */
export async function pollOnce(db: Db, dataDir: string, client: ImapLike): Promise<number> {
  const uids = await client.search();
  if (!uids.length) return 0;
  let n = 0;
  for await (const msg of client.fetch(uids)) {
    try {
      await ingestEmail(db, dataDir, msg.source, 'imap');
    } catch (e) {
      // A message we cannot store stays unseen so it can be retried or handled by hand.
      console.error(`IMAP: could not store message uid ${msg.uid}: ${(e as Error).message}`);
      continue;
    }
    await client.markSeen(msg.uid);
    n++;
  }
  return n;
}

export function startImapPoller(cfg: NonNullable<Config['imap']>, db: Db, dataDir: string, intervalMs = 60_000) {
  const status: ImapStatus = { configured: true, lastPollAt: null, lastError: null, processed: 0 };
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let failures = 0;

  async function tick(): Promise<void> {
    const client = new ImapFlow({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: { user: cfg.user, pass: cfg.password },
      logger: false,
    });
    try {
      await client.connect();
      const lock = await client.getMailboxLock(cfg.mailbox);
      try {
        const adapter: ImapLike = {
          search: async () => (await client.search({ seen: false }, { uid: true })) || [],
          fetch: async function* (uids) {
            for await (const m of client.fetch(uids, { uid: true, source: true }, { uid: true })) {
              if (m.source) yield { uid: m.uid, source: m.source };
            }
          },
          markSeen: async (uid) => {
            await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
          },
        };
        status.processed += await pollOnce(db, dataDir, adapter);
      } finally {
        lock.release();
      }
      await client.logout();
      status.lastError = null;
      failures = 0;
    } catch (e) {
      failures++;
      status.lastError = (e as Error).message.replace(cfg.password, '***');
      console.error(`IMAP poll failed: ${status.lastError}`);
      client.close();
    } finally {
      status.lastPollAt = new Date().toISOString();
      if (!stopped) {
        // Back off after repeated failures (bad password, server down) up to 15 minutes.
        const delay = Math.min(intervalMs * 2 ** Math.min(failures, 4), 15 * 60_000);
        timer = setTimeout(() => void tick(), delay);
      }
    }
  }

  timer = setTimeout(() => void tick(), 1000);
  return {
    status,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
