-- A send that failed with an unknown outcome (timeout, outage): the order may already exist in the
-- business system, so it must not be edited until someone checks.
ALTER TABLE orders ADD COLUMN post_uncertain INTEGER NOT NULL DEFAULT 0;
-- When the order was included in a "new orders" CSV download.
ALTER TABLE orders ADD COLUMN exported_at TEXT;
-- 1 when the product on this line was chosen or confirmed by a person (directly or via a confirmed alias).
ALTER TABLE order_lines ADD COLUMN match_confirmed INTEGER NOT NULL DEFAULT 0;
-- 'manual' = a person picked the product; 'approved_ai' = a person approved an AI suggestion once.
ALTER TABLE customer_aliases ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE users ADD COLUMN disabled_at TEXT;
ALTER TABLE login_attempts ADD COLUMN ip TEXT;
CREATE INDEX login_attempts_ip ON login_attempts (email, ip, at);
