export type Role = 'owner' | 'reviewer';
export type User = { id: number; email: string; name: string; role: Role; disabled_at?: string | null };

export type OrderStatus = 'review' | 'approved' | 'posting' | 'posted' | 'post_failed' | 'rejected';

export type Flag = { code: string; severity: 'error' | 'warning'; message: string; line?: number };

export type Item = { id: number; sku: string; name: string; description: string; unit: string; price_cents: number; external_id: string | null };

export type Customer = { id: number; name: string; ship_to: string | null; external_id: string | null; emails?: string };

export type OrderSummary = {
  id: number;
  status: OrderStatus;
  po_number: string | null;
  ship_date: string | null;
  created_at: string;
  customer: string | null;
  filename: string;
  sender: string | null;
  line_count: number;
  errors: number;
  warnings: number;
  post_error: string | null;
  external_url: string | null;
};

export type OrderList = { orders: OrderSummary[]; total: number; page: number; pageSize: number; counts: Partial<Record<OrderStatus, number>> };

export type Line = {
  id: number;
  line_no: number;
  raw_text: string;
  raw_code: string | null;
  qty: number;
  unit: string | null;
  unit_price_cents: number | null;
  sku: string | null;
  match_source: 'sku' | 'alias' | 'ai' | 'manual' | null;
  flags: Flag[];
  item: Item | null;
  candidateItems: Item[];
};

export type OrderDetail = {
  order: {
    id: number;
    document_id: number;
    customer_id: number | null;
    customer_name_raw: string | null;
    po_number: string | null;
    ship_date: string | null;
    ship_to: string | null;
    notes: string | null;
    status: OrderStatus;
    flags: Flag[];
    external_id: string | null;
    external_url: string | null;
    post_error: string | null;
    post_uncertain: number;
    exported_at: string | null;
    created_at: string;
  };
  lines: Line[];
  customer: Customer | null;
  document: { id: number; filename: string; mime: string; sender: string | null; subject: string | null; source: string; created_at: string } | null;
};

export type DocumentRow = {
  id: number;
  source: string;
  sender: string | null;
  subject: string | null;
  filename: string;
  status: 'queued' | 'processing' | 'done' | 'failed' | 'duplicate' | 'not_order';
  error: string | null;
  created_at: string;
};

export type Status = {
  ai: { configured: boolean; provider?: string; textModel?: string; visionModel?: string; baseUrl?: string };
  imap: { configured: boolean; lastPollAt?: string | null; lastError?: string | null; processed?: number };
  connector: { id: 'csv' | 'qbo'; label: string; connected: boolean; detail?: string };
  qbo: { configured: boolean; environment: string | null; connected: boolean; detail?: string };
  jobs: Record<string, number>;
  currency: string;
  maxUploadMb: number;
};

export type Settings = { autoPost: boolean; connector: 'csv' | 'qbo'; qboRecord: 'estimate' | 'invoice' };
