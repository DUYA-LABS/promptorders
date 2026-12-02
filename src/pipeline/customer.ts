import type { Db } from '../db/index.js';
import { findCustomerByEmail, findCustomerByName } from '../customers/repo.js';

// Many people share these domains, so a domain match there says nothing about the business.
const SHARED_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com',
  'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'comcast.net', 'att.net', 'verizon.net',
]);

export type CustomerMatch = { customerId: number | null; source: 'email' | 'name' | 'domain' | null };

/**
 * Finds who sent the order: the exact sender address first, then the business name on the document,
 * then a colleague's address at the same company domain. Anything less certain is left for a person.
 */
export function identifyCustomer(db: Db, input: { sender?: string | null; customerName?: string | null }): CustomerMatch {
  const sender = input.sender?.trim().toLowerCase();
  if (sender) {
    const byEmail = findCustomerByEmail(db, sender);
    if (byEmail) return { customerId: byEmail.id, source: 'email' };
  }
  if (input.customerName) {
    const byName = findCustomerByName(db, input.customerName);
    if (byName) return { customerId: byName.id, source: 'name' };
  }
  const domain = sender?.split('@')[1];
  if (domain && !SHARED_DOMAINS.has(domain)) {
    const rows = db
      .prepare("SELECT DISTINCT customer_id FROM customer_contacts WHERE email LIKE ? ESCAPE '\\'")
      .all('%@' + domain.replace(/[\\%_]/g, (m) => '\\' + m)) as { customer_id: number }[];
    if (rows.length === 1) return { customerId: rows[0]!.customer_id, source: 'domain' };
  }
  return { customerId: null, source: null };
}
