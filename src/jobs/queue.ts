import type { Db } from '../db/index.js';

export type JobType = 'process_document' | 'post_order';

export function enqueue(db: Db, type: JobType, payload: Record<string, unknown>, runAfter?: Date): number {
  const r = db
    .prepare('INSERT INTO jobs (type, payload, run_after) VALUES (?, ?, ?)')
    .run(type, JSON.stringify(payload), (runAfter ?? new Date()).toISOString());
  return Number(r.lastInsertRowid);
}

/** Queues a send unless one is already waiting or running, so double clicks or retries cannot send twice. */
export function enqueuePostOnce(db: Db, orderId: number): boolean {
  const pending = db
    .prepare("SELECT 1 FROM jobs WHERE type = 'post_order' AND status IN ('queued', 'running') AND json_extract(payload, '$.orderId') = ?")
    .get(orderId);
  if (pending) return false;
  enqueue(db, 'post_order', { orderId });
  return true;
}
