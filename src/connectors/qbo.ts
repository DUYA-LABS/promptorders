import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { getSetting, tx } from '../db/index.js';
import { decrypt, encrypt } from './crypto.js';
import { ConnectorError, type Connector, type PostableOrder } from './types.js';

type QboConfig = NonNullable<Config['qbo']>;
type Tokens = { accessToken: string; refreshToken: string; expiresAt: number; realmId: string };

const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
const MINOR_VERSION = '75';
const TIMEOUT_MS = 30_000;

export const apiBase = (env: QboConfig['environment']) =>
  env === 'production' ? 'https://quickbooks.api.intuit.com' : 'https://sandbox-quickbooks.api.intuit.com';
const appBase = (env: QboConfig['environment']) => (env === 'production' ? 'https://app.qbo.intuit.com' : 'https://app.sandbox.qbo.intuit.com');

export function authorizeUrl(cfg: QboConfig, state: string): string {
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    scope: 'com.intuit.quickbooks.accounting',
    redirect_uri: cfg.redirectUri,
    state,
  });
  return `${AUTH_URL}?${q}`;
}

function saveTokens(db: Db, secretKey: string, t: Tokens): void {
  db.prepare(
    `INSERT INTO connector_tokens (connector, ciphertext) VALUES ('qbo', ?)
     ON CONFLICT (connector) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).run(encrypt(secretKey, JSON.stringify(t)));
}

function loadTokens(db: Db, secretKey: string): Tokens | null {
  const row = db.prepare("SELECT ciphertext FROM connector_tokens WHERE connector = 'qbo'").get() as { ciphertext: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(decrypt(secretKey, row.ciphertext)) as Tokens;
  } catch {
    // SECRET_KEY changed or the row was altered: the stored connection is unusable.
    return null;
  }
}

async function tokenRequest(cfg: QboConfig, doFetch: typeof fetch, form: Record<string, string>) {
  const res = await doFetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new ConnectorError(`QuickBooks sign-in failed (HTTP ${res.status}). Reconnect QuickBooks in Settings.`);
  return (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
}

export async function exchangeCode(db: Db, config: Config, code: string, realmId: string, doFetch: typeof fetch = fetch): Promise<void> {
  if (!config.qbo) throw new ConnectorError('QuickBooks is not configured');
  const t = await tokenRequest(config.qbo, doFetch, { grant_type: 'authorization_code', code, redirect_uri: config.qbo.redirectUri });
  saveTokens(db, config.secretKey, { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000, realmId });
}

export async function disconnect(db: Db, config: Config, doFetch: typeof fetch = fetch): Promise<void> {
  const tokens = loadTokens(db, config.secretKey);
  db.prepare("DELETE FROM connector_tokens WHERE connector = 'qbo'").run();
  if (tokens && config.qbo) {
    await doFetch(REVOKE_URL, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${config.qbo.clientId}:${config.qbo.clientSecret}`).toString('base64')}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ token: tokens.refreshToken }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => {});
  }
}

type QboItem = { Id: string; Name: string; Sku?: string; UnitPrice?: number; Description?: string; Type?: string; Active?: boolean };
type QboCustomer = { Id: string; DisplayName: string; PrimaryEmailAddr?: { Address?: string }; ShipAddr?: Record<string, string> };

export function qboConnector(db: Db, config: Config, doFetch: typeof fetch = fetch): Connector {
  const cfg = config.qbo;

  async function tokens(force = false): Promise<Tokens> {
    if (!cfg) throw new ConnectorError('QuickBooks is not configured. Add QBO_CLIENT_ID and QBO_CLIENT_SECRET to .env.');
    const t = loadTokens(db, config.secretKey);
    if (!t) throw new ConnectorError('QuickBooks is not connected. Connect it in Settings.');
    if (!force && t.expiresAt - Date.now() > 5 * 60_000) return t;
    const r = await tokenRequest(cfg, doFetch, { grant_type: 'refresh_token', refresh_token: t.refreshToken }).catch((e) => {
      throw e instanceof ConnectorError ? new ConnectorError('The QuickBooks connection has expired. Reconnect QuickBooks in Settings.') : e;
    });
    const next = { ...t, accessToken: r.access_token, refreshToken: r.refresh_token, expiresAt: Date.now() + r.expires_in * 1000 };
    saveTokens(db, config.secretKey, next);
    return next;
  }

  /** Calls the QuickBooks API, refreshing the access token once if it was rejected. */
  async function api<T>(method: 'GET' | 'POST', path: string, query: Record<string, string>, body?: unknown): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const t = await tokens(attempt > 0);
      const url = `${apiBase(cfg!.environment)}/v3/company/${encodeURIComponent(t.realmId)}/${path}?${new URLSearchParams({ ...query, minorversion: MINOR_VERSION })}`;
      const res = await doFetch(url, {
        method,
        headers: { authorization: `Bearer ${t.accessToken}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 401 && attempt === 0) continue;
      if (res.ok) return (await res.json()) as T;
      const text = (await res.text().catch(() => '')).slice(0, 500);
      const detail = text.match(/"Detail"\s*:\s*"([^"]+)"/)?.[1] ?? text.match(/"Message"\s*:\s*"([^"]+)"/)?.[1] ?? `HTTP ${res.status}`;
      // 400s are problems with the data (fix and retry by hand); 429/5xx are temporary.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new ConnectorError(`QuickBooks refused the request: ${detail}`);
      throw new Error(`QuickBooks is unavailable (${detail})`);
    }
    throw new ConnectorError('The QuickBooks connection has expired. Reconnect QuickBooks in Settings.');
  }

  async function queryAll<T>(entity: 'Item' | 'Customer'): Promise<T[]> {
    const out: T[] = [];
    for (let start = 1; ; start += 1000) {
      const r = await api<{ QueryResponse: Record<string, T[] | undefined> }>('GET', 'query', {
        query: `select * from ${entity} where Active = true startposition ${start} maxresults 1000`,
      });
      const page = r.QueryResponse[entity] ?? [];
      out.push(...page);
      if (page.length < 1000) return out;
    }
  }

  return {
    id: 'qbo',
    label: 'QuickBooks Online',
    async status() {
      if (!cfg) return { connected: false, detail: 'Not configured (QBO_CLIENT_ID / QBO_CLIENT_SECRET missing)' };
      const t = loadTokens(db, config.secretKey);
      return t ? { connected: true, detail: `Company ${t.realmId} (${cfg.environment})` } : { connected: false, detail: 'Not connected' };
    },

    async syncCatalogue() {
      const items = (await queryAll<QboItem>('Item')).filter((i) => i.Type !== 'Category');
      let inserted = 0;
      let updated = 0;
      tx(db, () => {
        for (const i of items) {
          const sku = (i.Sku || i.Name).trim();
          // Items priced per customer have no UnitPrice: keep any price we already have rather than writing $0.
          const price = i.UnitPrice != null ? Math.round(i.UnitPrice * 100) : null;
          const existing = db.prepare('SELECT id FROM catalogue_items WHERE sku = ? OR external_id = ?').get(sku, i.Id) as { id: number } | undefined;
          if (existing) {
            db.prepare('UPDATE catalogue_items SET external_id = ?, name = ?, price_cents = coalesce(?, price_cents), active = 1 WHERE id = ?').run(i.Id, i.Name, price, existing.id);
            updated++;
          } else {
            // QuickBooks has no selling unit; leave it empty so orders are not flagged against a made-up unit.
            db.prepare("INSERT INTO catalogue_items (sku, name, description, unit, price_cents, external_id) VALUES (?, ?, ?, '', ?, ?)").run(
              sku, i.Name, i.Description ?? '', price ?? 0, i.Id);
            inserted++;
          }
        }
      });
      return { inserted, updated };
    },

    async syncCustomers() {
      const customers = await queryAll<QboCustomer>('Customer');
      let inserted = 0;
      let updated = 0;
      tx(db, () => {
        for (const c of customers) {
          const shipTo = c.ShipAddr ? [c.ShipAddr.Line1, c.ShipAddr.Line2, c.ShipAddr.City, c.ShipAddr.CountrySubDivisionCode, c.ShipAddr.PostalCode].filter(Boolean).join(', ') : null;
          const existing = db.prepare('SELECT id FROM customers WHERE external_id = ? OR lower(trim(name)) = lower(trim(?))').get(c.Id, c.DisplayName) as { id: number } | undefined;
          let id: number;
          if (existing) {
            db.prepare('UPDATE customers SET external_id = ?, ship_to = coalesce(?, ship_to) WHERE id = ?').run(c.Id, shipTo, existing.id);
            id = existing.id;
            updated++;
          } else {
            id = Number(db.prepare('INSERT INTO customers (name, ship_to, external_id) VALUES (?, ?, ?)').run(c.DisplayName, shipTo, c.Id).lastInsertRowid);
            inserted++;
          }
          const email = c.PrimaryEmailAddr?.Address?.trim().toLowerCase();
          if (email) db.prepare('INSERT INTO customer_contacts (customer_id, email) VALUES (?, ?) ON CONFLICT (email) DO NOTHING').run(id, email);
        }
      });
      return { inserted, updated };
    },

    async postOrder(o: PostableOrder, idempotencyKey: string) {
      if (!o.customer.external_id) throw new ConnectorError(`Customer "${o.customer.name}" is not linked to QuickBooks. Run "Sync from QuickBooks" or add its QuickBooks id.`);
      const unlinked = o.lines.filter((l) => !l.item.external_id).map((l) => l.item.sku);
      if (unlinked.length) throw new ConnectorError(`These items are not linked to QuickBooks: ${unlinked.join(', ')}. Run "Sync from QuickBooks".`);

      const unpriced = o.lines.filter((l) => l.item.price_cents === 0).map((l) => l.item.sku);
      if (unpriced.length) throw new ConnectorError(`These items have no price in your catalogue: ${unpriced.join(', ')}. Add prices, then send again.`);
      const record = getSetting(db, 'qbo_record') === 'invoice' ? 'Invoice' : 'Estimate';
      const payload = {
        CustomerRef: { value: o.customer.external_id },
        ...(o.order.ship_date ? { ShipDate: o.order.ship_date } : {}),
        ...((o.order.ship_to ?? o.customer.ship_to) ? { ShipAddr: { Line1: (o.order.ship_to ?? o.customer.ship_to)!.slice(0, 500) } } : {}),
        PrivateNote: [`Created by PromptOrders from order #${o.order.id}`, o.order.po_number ? `Customer PO: ${o.order.po_number}` : ''].filter(Boolean).join('. ').slice(0, 4000),
        ...(o.order.po_number ? { CustomerMemo: { value: `PO ${o.order.po_number}`.slice(0, 1000) } } : {}),
        Line: o.lines.map((l) => ({
          DetailType: 'SalesItemLineDetail',
          Amount: Math.round(l.item.price_cents * l.qty) / 100,
          Description: l.item.name,
          SalesItemLineDetail: { ItemRef: { value: l.item.external_id }, Qty: l.qty, UnitPrice: l.item.price_cents / 100 },
        })),
      };
      // requestid makes QuickBooks return the first result if this exact request arrives again (retries after a timeout).
      const r = await api<Record<string, { Id: string }>>('POST', record.toLowerCase(), { requestid: idempotencyKey }, payload);
      const id = r[record]?.Id;
      if (!id) throw new Error('QuickBooks did not return a record id');
      return { externalId: id, externalUrl: `${appBase(cfg!.environment)}/app/${record.toLowerCase()}?txnId=${id}` };
    },
  };
}
