import { ImapFlow } from 'imapflow';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { ingestEmail } from './email.js';
import { storeRejectedEmail, UploadRejected } from './store.js';

/** The few IMAP operations we need, so polling can be tested without a mail server. */
export interface ImapLike {
  search(): Promise<number[]>;
  /** Must finish the whole fetch before returning: no other IMAP command may run during a fetch. */
  fetchAll(uids: number[]): Promise<{ uid: number; source: Uint8Array }[]>;
  markSeen(uid: number): Promise<void>;
}

export type ImapStatus = { configured: boolean; lastPollAt: string | null; lastError: string | null; processed: number };

/** Messages per poll, so a full mailbox is worked through in steps without loading it all into memory. */
const BATCH = 20;

/**
 * Reads unseen messages. A message is marked seen only after it was stored. A message we can never use
 * (for example only a .docx attachment) is stored as a failed document a person can see, then marked
 * seen, so it is neither lost nor retried forever.
 */
export async function pollOnce(db: Db, dataDir: string, client: ImapLike): Promise<number> {
  const uids = (await client.search()).slice(0, BATCH);
  if (!uids.length) return 0;
  const messages = await client.fetchAll(uids);
  let n = 0;
  for (const msg of messages) {
    try {
      await ingestEmail(db, dataDir, msg.source, 'imap');
    } catch (e) {
      if (!(e instanceof UploadRejected)) {
        // Unexpected (disk full, database busy): leave it unseen and try again next poll.
        console.error(`IMAP: could not store message uid ${msg.uid}: ${(e as Error).message}`);
        continue;
      }
      storeRejectedEmail(db, dataDir, msg.source, e.message);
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
          fetchAll: async (uids) =>
            (await client.fetchAll(uids, { uid: true, source: true }, { uid: true }))
              .filter((m) => m.source)
              .map((m) => ({ uid: m.uid, source: m.source! })),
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
