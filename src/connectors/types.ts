import type { CatalogueItem } from '../catalogue/repo.js';
import type { Customer } from '../customers/repo.js';
import type { LineRow, OrderRow } from '../orders/repo.js';

export type PostableOrder = {
  order: OrderRow;
  customer: Customer;
  lines: (LineRow & { item: CatalogueItem })[];
};

export type PostResult = { externalId: string; externalUrl?: string };

export interface Connector {
  readonly id: 'csv' | 'qbo';
  readonly label: string;
  status(): Promise<{ connected: boolean; detail?: string }>;
  syncCatalogue?(): Promise<{ inserted: number; updated: number }>;
  syncCustomers?(): Promise<{ inserted: number; updated: number }>;
  postOrder(order: PostableOrder, idempotencyKey: string): Promise<PostResult>;
}

/** A posting problem a person must fix (missing link, expired connection). Retrying will not help. */
export class ConnectorError extends Error {}
