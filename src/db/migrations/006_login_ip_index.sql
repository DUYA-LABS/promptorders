-- Counting failed sign-ins per address across all emails needs this lookup.
CREATE INDEX IF NOT EXISTS login_attempts_ip_at ON login_attempts (ip, at);
