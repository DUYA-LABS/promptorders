-- Browsers that signed in successfully before. They may keep trying when an email's shared
-- sign-in limit is reached, so a stranger cannot lock the real person out.
CREATE TABLE known_devices (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
