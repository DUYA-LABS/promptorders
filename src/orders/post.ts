import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { getSetting } from '../db/index.js';
import { audit } from '../audit.js';
import { getItemBySku } from '../catalogue/repo.js';
import { getCustomer } from '../customers/repo.js';
import { PermanentJobError } from '../jobs/runner.js';
import { csvConnector } from '../connectors/csv.js';
import { qboConnector } from '../connectors/qbo.js';
import { ConnectorError, type Connector, type PostableOrder } from '../connectors/types.js';
import { getLines, getOrder, setStatus } from './repo.js';

export type PostDeps = { db: Db; config: Config; fetch?: typeof fetch };

export function activeConnector(deps: PostDeps): Connector {
  return getSetting(deps.db, 'connector') === 'qbo' ? qboConnector(deps.db, deps.config, deps.fetch) : csvConnector();
}

const POSTABLE = new Set(['approved', 'posting', 'post_failed']);

/**
 * Sends one approved order to the business system. Uses the order's fixed idempotency key, so a retry
 * after a timeout cannot create a second record. Problems a person must fix stop retrying at once.
 */
export async function postOrderJob(deps: PostDeps, orderId: number): Promise<void> {
  const { db } = deps;
  const order = getOrder(db, orderId);
  if (!order || order.status === 'posted' || !POSTABLE.has(order.status)) return;

  // uncertain: the request may have reached the business system. Stays set until a send succeeds.
  const fail = (message: string, uncertain = false) => {
    setStatus(db, orderId, 'post_failed', { post_error: message });
    if (uncertain) db.prepare('UPDATE orders SET post_uncertain = 1 WHERE id = ?').run(orderId);
    audit(db, null, 'order.post_failed', 'order', orderId, { message });
  };

  const customer = order.customer_id ? getCustomer(db, order.customer_id) : null;
  const lines = getLines(db, orderId).map((l) => ({ ...l, item: l.sku ? getItemBySku(db, l.sku) : null }));
  if (!customer || lines.length === 0 || lines.some((l) => !l.item)) {
    fail('The order needs a customer and a catalogue product on every line before it can be sent');
    throw new PermanentJobError('order incomplete');
  }

  setStatus(db, orderId, 'posting');
  const connector = activeConnector(deps);
  try {
    const result = await connector.postOrder({ order, customer, lines: lines as PostableOrder['lines'] }, order.idempotency_key);
    db.prepare(
      `UPDATE orders SET status = 'posted', external_id = ?, external_url = ?, post_error = NULL, post_uncertain = 0,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
    ).run(result.externalId, result.externalUrl ?? null, orderId);
    audit(db, null, 'order.posted', 'order', orderId, { connector: connector.id, externalId: result.externalId });
  } catch (e) {
    const message = (e as Error).message;
    if (e instanceof ConnectorError) {
      fail(message);
      throw new PermanentJobError(message);
    }
    // Temporary (timeout, outage): record it and let the job runner try again with the same key.
    fail(`${message}. Retrying automatically.`, true);
    throw e;
  }
}
