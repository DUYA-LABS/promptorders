CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'reviewer')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE login_attempts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX login_attempts_email_at ON login_attempts (email, at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  ship_to TEXT,
  external_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX customers_name ON customers (lower(trim(name)));

CREATE TABLE customer_contacts (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE catalogue_items (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  external_id TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE VIRTUAL TABLE catalogue_fts USING fts5 (
  sku, name, description,
  content = 'catalogue_items', content_rowid = 'id',
  tokenize = 'porter unicode61'
);
CREATE TRIGGER catalogue_ai AFTER INSERT ON catalogue_items BEGIN
  INSERT INTO catalogue_fts (rowid, sku, name, description) VALUES (new.id, new.sku, new.name, new.description);
END;
CREATE TRIGGER catalogue_ad AFTER DELETE ON catalogue_items BEGIN
  INSERT INTO catalogue_fts (catalogue_fts, rowid, sku, name, description) VALUES ('delete', old.id, old.sku, old.name, old.description);
END;
CREATE TRIGGER catalogue_au AFTER UPDATE ON catalogue_items BEGIN
  INSERT INTO catalogue_fts (catalogue_fts, rowid, sku, name, description) VALUES ('delete', old.id, old.sku, old.name, old.description);
  INSERT INTO catalogue_fts (rowid, sku, name, description) VALUES (new.id, new.sku, new.name, new.description);
END;

-- What a customer calls a product (their own code, or their normalised wording), learned from corrections.
CREATE TABLE customer_aliases (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('code', 'text')),
  value TEXT NOT NULL,
  sku TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (customer_id, kind, value)
);

CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('upload', 'imap')),
  message_id TEXT,
  sender TEXT,
  subject TEXT,
  sha256 TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'done', 'failed', 'duplicate', 'not_order')),
  duplicate_of INTEGER REFERENCES documents(id),
  error TEXT,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX documents_sha ON documents (sha256);
CREATE INDEX documents_message ON documents (message_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id),
  customer_id INTEGER REFERENCES customers(id),
  customer_name_raw TEXT,
  po_number TEXT,
  ship_date TEXT,
  ship_to TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'review'
    CHECK (status IN ('review', 'approved', 'posting', 'posted', 'post_failed', 'rejected')),
  flags TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT NOT NULL UNIQUE,
  external_id TEXT,
  external_url TEXT,
  post_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX orders_status ON orders (status, created_at);
CREATE INDEX orders_po ON orders (customer_id, po_number);

CREATE TABLE order_lines (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  raw_text TEXT NOT NULL,
  raw_code TEXT,
  qty REAL NOT NULL,
  unit TEXT,
  unit_price_cents INTEGER,
  sku TEXT,
  match_source TEXT CHECK (match_source IN ('sku', 'alias', 'ai', 'manual')),
  candidates TEXT NOT NULL DEFAULT '[]',
  flags TEXT NOT NULL DEFAULT '[]',
  UNIQUE (order_id, line_no)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  run_after TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  locked_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX jobs_ready ON jobs (status, run_after);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  detail TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE connector_tokens (
  connector TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
